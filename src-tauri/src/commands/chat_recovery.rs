//! BUG-024：只恢复可证明属于当前会话的遗留首轮停止线程，不重新执行任务。
use super::chat_binding::{
    compatibility_key, fingerprint_ref, grant_revision_snapshot, provider_fingerprint,
};
use rusqlite::{Connection, OptionalExtension};
use serde_json::Value;
use std::{
    fs::File,
    io::{BufRead, BufReader},
    path::{Path, PathBuf},
};

struct LegacyStop {
    project: String,
    provider: String,
    model: String,
    created: i64,
    stopped: i64,
    revision: i64,
    grant: i64,
    user: String,
    user_at: i64,
}

fn normalized(path: &str) -> String {
    crate::util::normalize_comparable_path(path)
}

fn matching_rollout(
    path: &Path,
    reference: &str,
    cwd: &str,
    version: &str,
    stop: &LegacyStop,
) -> bool {
    let Ok(file) = File::open(path) else {
        return false;
    };
    if file
        .metadata()
        .map(|m| m.len() > 32 * 1024 * 1024)
        .unwrap_or(true)
    {
        return false;
    }
    let mut meta = false;
    let mut context = false;
    let mut user = false;
    let mut aborted = false;
    let mut bytes = 0usize;
    for (index, line) in BufReader::new(file).lines().enumerate() {
        let Ok(line) = line else { return false };
        bytes += line.len();
        if bytes > 32 * 1024 * 1024 || index > 100_000 {
            return false;
        }
        let Ok(obj) = serde_json::from_str::<Value>(&line) else {
            return false;
        };
        let payload = &obj["payload"];
        match obj["type"].as_str() {
            Some("session_meta") => {
                if meta {
                    return false;
                }
                let timestamp = payload["timestamp"]
                    .as_str()
                    .and_then(|s| chrono::DateTime::parse_from_rfc3339(s).ok())
                    .map(|d| d.timestamp_millis());
                if payload["id"].as_str() != Some(reference)
                    || payload["cli_version"].as_str() != Some(version)
                    || payload["model_provider"].as_str() != Some("agent_workbench")
                    || payload["source"].as_str() != Some("exec")
                    || payload["cwd"].as_str().map(normalized).as_deref()
                        != Some(normalized(cwd).as_str())
                    || !timestamp.is_some_and(|t| {
                        t >= stop.created && t >= stop.user_at - 2000 && t <= stop.stopped
                    })
                {
                    return false;
                }
                meta = true;
            }
            Some("turn_context") => {
                if payload["model"].as_str() != Some(stop.model.as_str())
                    || payload["cwd"].as_str().map(normalized).as_deref()
                        != Some(normalized(cwd).as_str())
                {
                    return false;
                }
                context = true;
            }
            Some("response_item") if payload["role"] == "user" => {
                let text = payload["content"]
                    .as_array()
                    .map(|a| {
                        a.iter()
                            .filter_map(|v| v["text"].as_str())
                            .collect::<String>()
                    })
                    .unwrap_or_default();
                if text.contains("<environment_context>") || text.starts_with("<turn_aborted>") {
                    continue;
                }
                // 首轮 prompt 可包含经授权引用前缀，正文必须与库中唯一用户消息完全对应。
                if user || text.trim() != stop.user.trim() {
                    return false;
                }
                user = true;
            }
            Some("event_msg") if payload["type"] == "turn_aborted" => aborted = true,
            _ => {}
        }
    }
    meta && context && user && aborted
}

fn grant_recoverable(conn: &Connection, stop: &LegacyStop, current: i64) -> Result<bool, String> {
    if current == stop.grant {
        return Ok(true);
    }
    // 唯一可证明安全的扩权：原轮快照为零，当前所有授权都是该轮后首次新增。
    // 既有授权修订/撤权、无法证明的旧历史一律不恢复。
    if stop.grant != 0 {
        return Ok(false);
    }
    let bad: i64 = conn.query_row(
        "SELECT COUNT(*) FROM project_library_grant WHERE projectId=?1 AND (revision<>1 OR updatedAt<=?2)",
        rusqlite::params![stop.project, stop.stopped], |r| r.get(0),
    ).map_err(|e| e.to_string())?;
    Ok(bad == 0)
}

/// expected_key 在发送路径来自实际 dispatch；读取路径从同一资格 resolver 导出，不读凭证。
pub(crate) fn recover_codex_binding(
    conn: &Connection,
    session_id: &str,
    data_root: &Path,
    expected_key: Option<&str>,
) -> Result<bool, String> {
    if !(session_id.starts_with("sess-") || session_id.starts_with("user-"))
        || !session_id
            .chars()
            .all(|c| c.is_ascii_alphanumeric() || c == '-')
    {
        return Ok(false);
    }
    let stop = conn.query_row(
        "SELECT s.projectId,s.providerId,s.modelId,s.createdAt,t.settledAt,s.nativeBindingRevision,t.grantRevision,
                m.content,m.createdAt
         FROM session s JOIN execution_session_turn t ON t.sessionId=s.id
         JOIN message m ON m.sessionId=s.id AND m.role='user'
         WHERE s.id=?1 AND s.sessionRole='ordinary' AND s.runner='cli' AND s.cliId='codex'
           AND s.nativeThreadRef IS NULL AND s.nativeConfirmedTurnId IS NULL AND s.nativeBindingRevision=0
           AND s.projectId IS NOT NULL AND s.providerId IS NOT NULL AND s.modelId IS NOT NULL
           AND t.mode='create' AND t.outcome='archived' AND t.reasonCode='STOPPED'
           AND (SELECT COUNT(*) FROM execution_session_turn WHERE sessionId=s.id)=1
           AND (SELECT COUNT(*) FROM message WHERE sessionId=s.id AND role='user')=1",
        [session_id], |r| Ok(LegacyStop { project:r.get(0)?,provider:r.get(1)?,model:r.get(2)?,created:r.get(3)?,stopped:r.get(4)?,revision:r.get(5)?,grant:r.get(6)?,user:r.get(7)?,user_at:r.get(8)? }),
    ).optional().map_err(|e| e.to_string())?;
    let Some(stop) = stop else { return Ok(false) };
    if stop.user.trim().is_empty() {
        return Ok(false);
    }
    let cwd: String = conn
        .query_row(
            "SELECT rootUri FROM project WHERE id=?1",
            [&stop.project],
            |r| r.get(0),
        )
        .map_err(|e| e.to_string())?;
    let version: String = conn.query_row("SELECT version FROM cli_sdk WHERE id='codex' AND enabled=1 AND installState='installed'", [], |r| r.get(0)).map_err(|e| e.to_string())?;
    let provider_updated: i64 = conn
        .query_row(
            "SELECT updatedAt FROM provider WHERE id=?1 AND disabled=0",
            [&stop.provider],
            |r| r.get(0),
        )
        .map_err(|e| e.to_string())?;
    if provider_updated > stop.stopped {
        return Ok(false);
    }
    let providers = super::providers::load_providers_inner(conn)?;
    let route =
        super::model_route::resolve_for_cli(&providers, &stop.provider, "codex", &stop.model)?;
    let endpoint_created: i64 = conn
        .query_row(
            "SELECT createdAt FROM provider_endpoint WHERE id=?1",
            [&route.endpoint.id],
            |r| r.get(0),
        )
        .map_err(|e| e.to_string())?;
    if endpoint_created > stop.stopped {
        return Ok(false);
    }
    let host = route
        .endpoint
        .base_url
        .split("://")
        .nth(1)
        .unwrap_or(&route.endpoint.base_url)
        .split('/')
        .next()
        .unwrap_or("");
    let key = compatibility_key(
        "codex",
        &version,
        "headless",
        &provider_fingerprint(route.protocol, host, &stop.provider),
        &format!("project:{}", stop.project),
    );
    if expected_key.is_some_and(|k| k != key) {
        return Ok(false);
    }
    let current_grant = grant_revision_snapshot(conn, Some(&stop.project))?;
    if !grant_recoverable(conn, &stop, current_grant)? {
        return Ok(false);
    }
    let Ok(profile_root) = data_root.join("chat/codex-profiles").canonicalize() else {
        return Ok(false);
    };
    let profile = profile_root.join(session_id);
    let Ok(profile) = profile.canonicalize() else {
        return Ok(false);
    };
    if profile.parent() != Some(profile_root.as_path()) {
        return Ok(false);
    }
    let state = profile.join("state_5.sqlite");
    if !state.is_file()
        || !state
            .canonicalize()
            .map(|p| p.starts_with(&profile))
            .unwrap_or(false)
    {
        return Ok(false);
    }
    let native = Connection::open_with_flags(&state, rusqlite::OpenFlags::SQLITE_OPEN_READ_ONLY)
        .map_err(|_| "本地会话索引暂时不可用".to_string())?;
    native
        .busy_timeout(std::time::Duration::from_millis(250))
        .map_err(|e| e.to_string())?;
    let candidates: Vec<(String, String)> = native
        .prepare("SELECT id,rollout_path FROM threads WHERE archived=0 ORDER BY created_at LIMIT 2")
        .and_then(|mut s| s.query_map([], |r| Ok((r.get(0)?, r.get(1)?)))?.collect())
        .map_err(|_| "本地会话索引暂时不可用".to_string())?;
    if candidates.len() != 1 {
        return Ok(false);
    }
    let (reference, rollout) = &candidates[0];
    if uuid::Uuid::parse_str(reference).is_err() {
        return Ok(false);
    }
    let Ok(rollout) = PathBuf::from(rollout).canonicalize() else {
        return Ok(false);
    };
    let Ok(sessions_root) = profile.join("sessions").canonicalize() else {
        return Ok(false);
    };
    if !sessions_root.starts_with(&profile)
        || !rollout.starts_with(&sessions_root)
        || !matching_rollout(&rollout, reference, &cwd, &version, &stop)
    {
        return Ok(false);
    }
    let tx = conn.unchecked_transaction().map_err(|e| e.to_string())?;
    if grant_revision_snapshot(&tx, Some(&stop.project))? != current_grant {
        return Ok(false);
    }
    let restored = crate::models::new_id("restored");
    let updated = tx.execute(
        "UPDATE session SET nativeThreadRef=?2,nativeCompatibilityKey=?3,nativeGrantRevision=?4,
            nativeBindingRevision=nativeBindingRevision+1,nativeConfirmedTurnId=?5
         WHERE id=?1 AND sessionRole='ordinary' AND runner='cli' AND cliId='codex'
           AND nativeThreadRef IS NULL AND nativeConfirmedTurnId IS NULL AND nativeBindingRevision=?6
           AND (SELECT COUNT(*) FROM execution_session_turn WHERE sessionId=?1)=1",
        rusqlite::params![session_id,reference,key,current_grant,restored,stop.revision],
    ).map_err(|e|e.to_string())?;
    if updated != 1 {
        return Ok(false);
    }
    tx.execute(
        "INSERT INTO execution_session_turn(id,sessionId,turnSeq,mode,outcome,reasonCode,refFingerprint,expectedBindingRevision,grantRevision,createdAt,settledAt)
         VALUES(?1,?2,2,'resume','archived','LOCAL_THREAD_VERIFIED',?3,?4,?5,?6,?6)",
        rusqlite::params![restored,session_id,fingerprint_ref(reference),stop.revision,current_grant,crate::models::now_ms()],
    ).map_err(|e|e.to_string())?;
    tx.commit().map_err(|e| e.to_string())?;
    Ok(true)
}

#[cfg(test)]
mod tests {
    use super::*;
    struct Temp(PathBuf);
    impl Drop for Temp {
        fn drop(&mut self) {
            let _ = std::fs::remove_dir_all(&self.0);
        }
    }
    fn fixture() -> (Temp, PathBuf, LegacyStop) {
        let root =
            Temp(std::env::temp_dir().join(format!("nestcraft-bug024-{}", uuid::Uuid::new_v4())));
        std::fs::create_dir_all(&root.0).unwrap();
        let path = root.0.join("rollout.jsonl");
        let stop = LegacyStop {
            project: "p".into(),
            provider: "prov".into(),
            model: "test-model".into(),
            created: 1000,
            stopped: 5000,
            revision: 0,
            grant: 0,
            user: "整理需求".into(),
            user_at: 1100,
        };
        let events = vec![
            serde_json::json!({"type":"session_meta","payload":{"id":"t1","timestamp":"1970-01-01T00:00:02Z","cli_version":"1.0","model_provider":"agent_workbench","source":"exec","cwd":"D:/project"}}),
            serde_json::json!({"type":"turn_context","payload":{"model":"test-model","cwd":"D:/project"}}),
            serde_json::json!({"type":"response_item","payload":{"role":"user","content":[{"text":"整理需求"}]}}),
            serde_json::json!({"type":"event_msg","payload":{"type":"turn_aborted"}}),
        ];
        std::fs::write(
            &path,
            events
                .iter()
                .map(|v| v.to_string())
                .collect::<Vec<_>>()
                .join("\n"),
        )
        .unwrap();
        (root, path, stop)
    }
    #[test]
    fn bug024_rollout_requires_same_thread_project_model_version_and_input() {
        let (_root, path, mut stop) = fixture();
        assert!(matching_rollout(
            &path,
            "t1",
            r"\\?\D:\project",
            "1.0",
            &stop
        ));
        assert!(!matching_rollout(
            &path,
            "other",
            "D:/project",
            "1.0",
            &stop
        ));
        assert!(!matching_rollout(&path, "t1", "D:/other", "1.0", &stop));
        assert!(!matching_rollout(&path, "t1", "D:/project", "2.0", &stop));
        stop.model = "other".into();
        assert!(!matching_rollout(&path, "t1", "D:/project", "1.0", &stop));
        stop.model = "test-model".into();
        stop.user = "不同的任务".into();
        assert!(!matching_rollout(&path, "t1", "D:/project", "1.0", &stop));
    }
    #[test]
    fn bug024_rollout_rejects_duplicate_users_unstopped_and_invalid_json() {
        let (_root, path, stop) = fixture();
        let original = std::fs::read_to_string(&path).unwrap();
        std::fs::write(&path, original.replace("turn_aborted", "task_complete")).unwrap();
        assert!(!matching_rollout(&path, "t1", "D:/project", "1.0", &stop));
        let user = serde_json::json!({"type":"response_item","payload":{"role":"user","content":[{"text":"整理需求"}]}});
        std::fs::write(&path, format!("{original}\n{user}")).unwrap();
        assert!(!matching_rollout(&path, "t1", "D:/project", "1.0", &stop));
        std::fs::write(&path, "bad-json").unwrap();
        assert!(!matching_rollout(&path, "t1", "D:/project", "1.0", &stop));
    }
    #[test]
    fn bug024_grants_only_allow_proven_additions_from_zero() {
        let (_root, _path, mut stop) = fixture();
        let c = Connection::open_in_memory().unwrap();
        c.execute_batch("CREATE TABLE project_library_grant(projectId TEXT,revision INTEGER,updatedAt INTEGER);INSERT INTO project_library_grant VALUES('p',1,6000)").unwrap();
        assert!(grant_recoverable(&c, &stop, 1).unwrap());
        c.execute("UPDATE project_library_grant SET revision=2", [])
            .unwrap();
        assert!(!grant_recoverable(&c, &stop, 2).unwrap());
        c.execute(
            "UPDATE project_library_grant SET revision=1,updatedAt=4000",
            [],
        )
        .unwrap();
        assert!(!grant_recoverable(&c, &stop, 1).unwrap());
        stop.grant = 1;
        assert!(!grant_recoverable(&c, &stop, 2).unwrap());
        assert!(grant_recoverable(&c, &stop, 1).unwrap());
    }

    /// 只写经用户授权创建的隔离数据库副本；原生 profile 始终只读。不调用模型。
    #[test]
    #[ignore = "需要显式提供BUG024_SNAPSHOT和BUG024_DATA_ROOT的隔离快照"]
    fn bug024_portable_snapshot_recovery() {
        let db = std::env::var("BUG024_SNAPSHOT").unwrap();
        assert!(
            db.replace('\\', "/").contains("/docs/tmp/bug024-"),
            "只允许隔离快照，不写用户库"
        );
        let root = PathBuf::from(std::env::var("BUG024_DATA_ROOT").unwrap());
        let c = Connection::open(&db).unwrap();
        let sid = "sess-3073699b5e6c43b4ae3b078edb7981b2";
        assert!(recover_codex_binding(&c, sid, &root, None).unwrap());
        assert!(!recover_codex_binding(&c, sid, &root, None).unwrap());
        let snap = super::super::chat_binding::load_binding(&c, sid).unwrap();
        assert!(snap.thread_ref.is_some());
        assert_eq!(snap.binding_revision, 1);
        let outcome:String=c.query_row("SELECT outcome FROM execution_session_turn WHERE sessionId=?1 ORDER BY turnSeq LIMIT 1",[sid],|r|r.get(0)).unwrap();
        assert_eq!(outcome, "archived");
        println!("隔离便携版快照恢复成功；原STOPPED保留；恢复幂等；原生线程引用不输出");
    }
}
