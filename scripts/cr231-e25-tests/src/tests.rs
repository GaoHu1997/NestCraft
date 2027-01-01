#![cfg(test)]
use super::collaboration::*;
use crate::commands::execution::collaboration as protocol;
use rusqlite::Connection;
use std::path::PathBuf;

struct Fixture {
    conn: Connection,
    root: PathBuf,
}
impl Fixture {
    fn new() -> Self {
        let root = std::env::temp_dir().join(crate::models::new_id("e25-test"));
        std::fs::create_dir_all(&root).unwrap();
        let conn = Connection::open_in_memory().unwrap();
        conn.execute_batch("PRAGMA foreign_keys=ON;
            CREATE TABLE project(id TEXT PRIMARY KEY,rootUri TEXT NOT NULL);
            CREATE TABLE execution_task(id TEXT PRIMARY KEY,projectId TEXT,status TEXT,currentAttemptId TEXT,fencingToken INTEGER,stopPending INTEGER,finalBlocked INTEGER,UNIQUE(id,projectId));
            CREATE TABLE execution_attempt(id TEXT PRIMARY KEY,projectId TEXT,taskId TEXT,taskFence INTEGER,status TEXT);
            CREATE TABLE execution_checkpoint(id TEXT PRIMARY KEY,projectId TEXT,taskId TEXT,attemptId TEXT,taskFence INTEGER,sourceManifestHash TEXT);").unwrap();
        conn.execute(
            "INSERT INTO project VALUES('p',?1)",
            [root.to_str().unwrap()],
        )
        .unwrap();
        protocol::ensure_schema(&conn).unwrap();
        Self { conn, root }
    }
    fn register(
        &self,
        turn: &str,
        call: &str,
        generation: u64,
        previous: Option<&Contract>,
        mode: Retention,
        private_input: &str,
    ) -> (Contract, bool) {
        let agent = previous
            .map(|previous| previous.source.agent_id.clone())
            .unwrap_or_else(|| agent_id("session", turn, call).unwrap());
        register(
            &self.conn,
            Attempt {
                project: "p",
                source: Source {
                    parent_session_id: "session".into(),
                    parent_turn_id: turn.into(),
                    agent_id: agent,
                    generation,
                    cli: "codex".into(),
                    permission: "agent".into(),
                },
                call_id: call,
                operation: if generation == 1 { "spawn" } else { "send" },
                feature: None,
                authorization_hash: digest(&"host-authority").unwrap(),
                input_hash: digest(&private_input).unwrap(),
                previous,
                retention: mode,
            },
        )
        .unwrap()
    }
    fn publish(&self, contract: &Contract) -> Result<protocol::Handoff, String> {
        let binding = protocol::get_binding(&self.conn, "p", &contract.binding_id)?;
        std::fs::write(self.root.join("result.txt"), "hello").unwrap();
        publish(
            &self.conn,
            "p",
            &self.root,
            &binding,
            1,
            vec![FileSelection {
                path: "result.txt".into(),
                sha256: protocol::hash("hello"),
                byte_length: 5,
                media_type: "text/plain".into(),
            }],
            |_| Ok(()),
        )
    }
}
impl Drop for Fixture {
    fn drop(&mut self) {
        let _ = std::fs::remove_dir_all(&self.root);
    }
}

#[test]
fn host_identity_is_stable_and_separates_turn_and_call() {
    assert_eq!(
        agent_id("s", "t", "c").unwrap(),
        agent_id("s", "t", "c").unwrap()
    );
    assert_ne!(
        agent_id("s", "t", "c").unwrap(),
        agent_id("s", "t2", "c").unwrap()
    );
    assert_ne!(
        agent_id("s", "t", "c").unwrap(),
        agent_id("s", "t", "c2").unwrap()
    );
    assert!(agent_id("s", "", "c").is_err());
}
#[test]
fn metadata_contains_no_task_parent_history_or_output_and_no_task_created() {
    let f = Fixture::new();
    let secret = "PRIVATE_TASK_AND_HISTORY_SENTINEL";
    let (contract, created) = f.register("turn", "call", 1, None, Retention::MetadataOnly, secret);
    assert!(created);
    claim(&f.conn, &contract).unwrap();
    started(&f.conn, &contract).unwrap();
    finished(&f.conn, &contract, "done").unwrap();
    for (table, column) in [
        ("collaboration_binding", "bindingJson"),
        ("collaboration_event", "dataJson"),
    ] {
        let mut statement = f
            .conn
            .prepare(&format!("SELECT {column} FROM {table}"))
            .unwrap();
        let rows = statement
            .query_map([], |row| row.get::<_, String>(0))
            .unwrap();
        for row in rows {
            assert!(!row.unwrap().contains(secret));
        }
    }
    assert_eq!(
        f.conn
            .query_row("SELECT count(*) FROM execution_task", [], |row| row
                .get::<_, i64>(0))
            .unwrap(),
        0
    );
    assert!(f.publish(&contract).unwrap_err().contains("METADATA_ONLY"));
}
#[test]
fn duplicate_request_and_query_never_get_second_launch_right() {
    let f = Fixture::new();
    let (first, _) = f.register("turn", "call", 1, None, Retention::MetadataOnly, "input");
    let (again, created) = f.register("turn", "call", 1, None, Retention::MetadataOnly, "input");
    assert!(!created);
    assert_eq!(first.binding_id, again.binding_id);
    claim(&f.conn, &first).unwrap();
    assert!(claim(&f.conn, &again).is_err());
    let observation = trace(&f.conn, "p", "session", &first.trace_id, None).unwrap();
    assert_eq!(observation["observations"][0]["automaticReplay"], false);
    assert_eq!(observation["observations"][0]["liveState"], "not_inferred");
    assert!(claim(&f.conn, &again).is_err());
    assert!(trace(&f.conn, "p", "other-session", &first.trace_id, None).is_err());
}
#[test]
fn same_request_different_task_is_rejected() {
    let f = Fixture::new();
    let (contract, _) = f.register("turn", "call", 1, None, Retention::MetadataOnly, "input");
    assert!(previous_call(
        &f.conn,
        "p",
        "session",
        "turn",
        "call",
        "spawn",
        &contract.source.agent_id,
        &digest(&"changed").unwrap(),
        &digest(&"host-authority").unwrap()
    )
    .is_err());
}
#[test]
fn continuation_has_own_parent_turn_and_generation_with_same_trace() {
    let f = Fixture::new();
    let (first, _) = f.register("t1", "c1", 1, None, Retention::MetadataOnly, "one");
    let (second, _) = f.register("t2", "c2", 2, Some(&first), Retention::MetadataOnly, "two");
    assert_eq!(first.trace_id, second.trace_id);
    assert_ne!(first.binding_id, second.binding_id);
    assert_eq!(second.source.parent_turn_id, "t2");
    assert_eq!(second.source.generation, 2);
    let receipt = previous_call(
        &f.conn,
        "p",
        "session",
        "t2",
        "c2",
        "send",
        &first.source.agent_id,
        &digest(&"two").unwrap(),
        &digest(&"host-authority").unwrap(),
    )
    .unwrap()
    .unwrap();
    assert_eq!(receipt.binding_id, second.binding_id);
}

#[test]
fn queued_generations_do_not_preempt_active_attempt_and_late_callbacks_cannot_replace_newer() {
    let f = Fixture::new();
    let (first, _) = f.register("t1", "c1", 1, None, Retention::AuthorizedArtifacts, "one");
    let (second, _) = f.register(
        "t2",
        "c2",
        2,
        Some(&first),
        Retention::AuthorizedArtifacts,
        "two",
    );
    let (third, _) = f.register(
        "t3",
        "c3",
        3,
        Some(&second),
        Retention::AuthorizedArtifacts,
        "three",
    );
    // 两条排队意图尚未claim，不能让首代在真正启动前被误清算。
    claim(&f.conn, &first).unwrap();
    started(&f.conn, &first).unwrap();
    assert!(claim(&f.conn, &second)
        .unwrap_err()
        .contains("PREVIOUS_GENERATION_NOT_FINISHED"));
    let old_handoff = f.publish(&first).unwrap();
    finished(&f.conn, &first, "done").unwrap();
    claim(&f.conn, &second).unwrap();
    started(&f.conn, &second).unwrap();
    assert_generation(&f.conn, "p", &second.trace_id, &second.source).unwrap();
    assert!(assert_generation(&f.conn, "p", &first.trace_id, &first.source).is_err());
    assert!(started(&f.conn, &first)
        .unwrap_err()
        .contains("GENERATION_SUPERSEDED"));
    assert!(f
        .publish(&first)
        .unwrap_err()
        .contains("GENERATION_SUPERSEDED"));
    let before =
        serde_json::to_value(protocol::events(&f.conn, "p", &second.binding_id, 0, 100).unwrap())
            .unwrap();
    // 旧完成回调仅写自己的不可变观测，不改第二代来源/终态。
    finished(&f.conn, &first, "done").unwrap();
    assert_eq!(
        before,
        serde_json::to_value(protocol::events(&f.conn, "p", &second.binding_id, 0, 100).unwrap())
            .unwrap()
    );
    // 旧文件依然存在也不能从适配路径回读旧generation的交接。
    assert_eq!(old_handoff.manifest.binding_id, first.binding_id);
    assert!(assert_generation(&f.conn, "p", &first.trace_id, &first.source).is_err());
    finished(&f.conn, &second, "done").unwrap();
    claim(&f.conn, &third).unwrap();
    assert!(claim(&f.conn, &second).is_err());
    assert!(f.publish(&second).is_err());
    started(&f.conn, &third).unwrap();
}

#[test]
fn generation_fence_is_unbounded_and_trace_pagination_keeps_latest_observation() {
    let f = Fixture::new();
    let (first, _) = f.register("t1", "c1", 1, None, Retention::MetadataOnly, "input");
    let mut previous = first.clone();
    for generation in 2..=260 {
        let (next, _) = f.register(
            &format!("t{generation}"),
            &format!("c{generation}"),
            generation,
            Some(&previous),
            Retention::MetadataOnly,
            "input",
        );
        previous = next;
    }
    claim(&f.conn, &previous).unwrap();
    assert!(claim(&f.conn, &first)
        .unwrap_err()
        .contains("GENERATION_SUPERSEDED"));
    for seq in 1..=260 {
        protocol::record_event(
            &f.conn,
            "p",
            &previous.binding_id,
            &format!("observed-{seq}"),
            &protocol::EventData {
                kind: protocol::EventKind::OutputAvailable,
                reason_code: Some("OBSERVED".into()),
                input_tokens: None,
                output_tokens: None,
                artifact_available: None,
            },
        )
        .unwrap();
    }
    let page1 = trace(&f.conn, "p", "session", &first.trace_id, None).unwrap();
    assert_eq!(page1["observations"].as_array().unwrap().len(), 256);
    assert_eq!(page1["hasMoreBindings"], true);
    let page2 = trace(
        &f.conn,
        "p",
        "session",
        &first.trace_id,
        page1["nextBindingCursor"].as_str(),
    )
    .unwrap();
    assert_eq!(page2["observations"].as_array().unwrap().len(), 4);
    assert_eq!(page2["hasMoreBindings"], false);
    let latest = page2["observations"]
        .as_array()
        .unwrap()
        .iter()
        .find(|entry| entry["bindingId"] == previous.binding_id)
        .unwrap();
    assert_eq!(latest["earlierEventsOmitted"], true);
    assert_eq!(latest["lastObserved"].as_array().unwrap().len(), 256);
    assert_eq!(
        latest["lastObserved"].as_array().unwrap().last().unwrap()["seq"],
        260
    );
}
#[test]
fn cancel_before_spawn_and_crash_after_claim_never_replay() {
    let f = Fixture::new();
    let (cancelled, _) = f.register("t", "c", 1, None, Retention::MetadataOnly, "input");
    finished(&f.conn, &cancelled, "stopped").unwrap();
    assert!(claim(&f.conn, &cancelled).is_err());
    let (crashed, _) = f.register("t", "c2", 1, None, Retention::MetadataOnly, "input");
    claim(&f.conn, &crashed).unwrap();
    assert!(claim(&f.conn, &crashed).is_err());
    // 没有started/终态观测也不推断失败或成功，更不自动再启。
    let observed = trace(&f.conn, "p", "session", &crashed.trace_id, None).unwrap();
    assert_eq!(
        observed["observations"][0]["lastObserved"]
            .as_array()
            .unwrap()
            .len(),
        0
    );
}
#[test]
fn result_before_notification_is_queryable_but_never_live_inferred() {
    let f = Fixture::new();
    let (contract, _) = f.register("t", "c", 1, None, Retention::MetadataOnly, "input");
    claim(&f.conn, &contract).unwrap();
    started(&f.conn, &contract).unwrap();
    finished(&f.conn, &contract, "done").unwrap();
    let observed = trace(&f.conn, "p", "session", &contract.trace_id, None).unwrap();
    assert_eq!(observed["observations"][0]["liveState"], "not_inferred");
    assert!(protocol::events(&f.conn, "p", &contract.binding_id, 0, 100)
        .unwrap()
        .iter()
        .any(|event| event.data.kind == protocol::EventKind::Succeeded));
}
#[test]
fn exact_artifact_hash_missing_file_revocation_and_permission_failure() {
    let f = Fixture::new();
    let (contract, _) = f.register("t", "c", 1, None, Retention::AuthorizedArtifacts, "input");
    let handoff = f.publish(&contract).unwrap();
    protocol::verify_handoff_files(&f.conn, "p", &f.root, &handoff.id).unwrap();
    std::fs::write(f.root.join("result.txt"), "changed").unwrap();
    assert!(protocol::verify_handoff_files(&f.conn, "p", &f.root, &handoff.id).is_err());
    std::fs::remove_file(f.root.join("result.txt")).unwrap();
    assert!(protocol::verify_handoff_files(&f.conn, "p", &f.root, &handoff.id).is_err());
    std::fs::write(f.root.join("result.txt"), "hello").unwrap();
    protocol::revoke(&f.conn, "p", &contract.binding_id, "user-revoked").unwrap();
    assert!(protocol::verify_handoff_files(&f.conn, "p", &f.root, &handoff.id).is_err());
}
#[test]
fn artifact_permission_callback_and_caller_identity_cannot_be_bypassed() {
    let f = Fixture::new();
    let (contract, _) = f.register("t", "c", 1, None, Retention::AuthorizedArtifacts, "input");
    let binding = protocol::get_binding(&f.conn, "p", &contract.binding_id).unwrap();
    let denied = publish(
        &f.conn,
        "p",
        &f.root,
        &binding,
        1,
        vec![FileSelection {
            path: "result.txt".into(),
            sha256: protocol::hash("hello"),
            byte_length: 5,
            media_type: "text/plain".into(),
        }],
        |_| Err("PARENT_SCOPE_REVOKED".into()),
    );
    assert_eq!(denied.unwrap_err(), "PARENT_SCOPE_REVOKED");
    assert!(owned_binding(&f.conn, "p", "other-session", &contract.binding_id).is_err());
    assert!(serde_json::from_value::<Options>(
        serde_json::json!({"retentionMode":"metadata_only","traceId":"forged"})
    )
    .is_err());
    assert!(serde_json::from_value::<Command>(
        serde_json::json!({"action":"revoke","bindingId":"x","authorizationRef":"forged"})
    )
    .is_err());
}

#[test]
#[cfg(windows)]
fn publication_uses_real_pinned_policy_to_deny_private_data_and_ungranted_knowledge() {
    use crate::commands::ai_tools::{file_scope::AccessPolicy, ToolContext};
    let f = Fixture::new();
    for directory in ["data", "knowledge"] {
        std::fs::create_dir_all(f.root.join(directory)).unwrap();
    }
    for path in ["data/private.txt", "knowledge/private.txt", "public.txt"] {
        std::fs::write(f.root.join(path), "secret").unwrap();
    }
    f.conn.execute_batch("CREATE TABLE session(id TEXT,projectId TEXT); INSERT INTO session VALUES('session','p');
        CREATE TABLE knowledge_library(id TEXT,sourceRef TEXT,enabled INTEGER);
        CREATE TABLE project_library_grant(projectId TEXT,libraryId TEXT,readAllowed INTEGER);").unwrap();
    f.conn
        .execute(
            "INSERT INTO knowledge_library VALUES('library',?1,1)",
            [f.root.join("knowledge").to_str().unwrap()],
        )
        .unwrap();
    let context = ToolContext {
        project_id: Some("p".into()),
        data_dir: f.root.join("data"),
        execution_feature_id: None,
        session_id: Some("session".into()),
    };
    let (contract, _) = f.register("t", "c", 1, None, Retention::AuthorizedArtifacts, "input");
    let binding = protocol::get_binding(&f.conn, "p", &contract.binding_id).unwrap();
    for path in ["data/private.txt", "knowledge/private.txt"] {
        let policy = AccessPolicy::load(&f.conn, &context, "p").unwrap();
        let result = publish(
            &f.conn,
            "p",
            &f.root,
            &binding,
            1,
            vec![FileSelection {
                path: path.into(),
                sha256: protocol::hash("secret"),
                byte_length: 6,
                media_type: "text/plain".into(),
            }],
            |selected| {
                let file = policy.open(&f.root, &f.root.join(&selected.path))?;
                let bytes = file.bytes(1024)?;
                file.proof_bytes(&bytes).verify(&policy)?;
                policy.ensure_current(&f.conn, &context)
            },
        );
        let error = result.unwrap_err();
        assert!(
            error.contains("PRIVATE_DATA_DENIED") || error.contains("KNOWLEDGE_DENIED"),
            "{error}"
        );
    }
    let policy = AccessPolicy::load(&f.conn, &context, "p").unwrap();
    assert_eq!(
        policy
            .open(&f.root, &f.root.join("public.txt"))
            .unwrap()
            .bytes(1024)
            .unwrap(),
        b"secret"
    );
    f.conn
        .execute(
            "INSERT INTO project_library_grant VALUES('p','library',1)",
            [],
        )
        .unwrap();
    let allowed = AccessPolicy::load(&f.conn, &context, "p").unwrap();
    let file = allowed
        .open(&f.root, &f.root.join("knowledge/private.txt"))
        .unwrap();
    let bytes = file.bytes(1024).unwrap();
    f.conn
        .execute("UPDATE project_library_grant SET readAllowed=0", [])
        .unwrap();
    assert!(allowed.ensure_current(&f.conn, &context).is_err());
    let revoked = AccessPolicy::load(&f.conn, &context, "p").unwrap();
    assert!(file.proof_bytes(&bytes).verify(&revoked).is_err());
}

#[test]
fn persisted_claim_survives_real_host_exit_without_replay() {
    let f = Fixture::new();
    let (contract, _) = f.register("t", "crash", 1, None, Retention::MetadataOnly, "input");
    let db = f.root.join("host-crash.db");
    f.conn
        .execute("VACUUM INTO ?1", [db.to_str().unwrap()])
        .unwrap();
    let result = std::process::Command::new(std::env::current_exe().unwrap())
        .args([
            "--exact",
            &format!(
                "{}::crash_process_fixture",
                module_path!().split_once("::").unwrap().1
            ),
            "--ignored",
        ])
        .env("CR231_E25_CRASH_DB", &db)
        .env("CR231_E25_CRASH_REQUEST", &contract.request_id)
        .status()
        .unwrap();
    assert_eq!(result.code(), Some(77));
    let restarted = Connection::open(db).unwrap();
    assert!(claim(&restarted, &contract).is_err());
    let observed = trace(&restarted, "p", "session", &contract.trace_id, None).unwrap();
    assert_eq!(observed["observations"][0]["liveState"], "not_inferred");
    assert_eq!(observed["observations"][0]["automaticReplay"], false);
}

#[test]
#[ignore = "仅供独立宿主崩溃窗口夹具调用"]
fn crash_process_fixture() {
    let conn = Connection::open(std::env::var("CR231_E25_CRASH_DB").unwrap()).unwrap();
    assert!(protocol::try_start(
        &conn,
        "p",
        &std::env::var("CR231_E25_CRASH_REQUEST").unwrap()
    )
    .unwrap());
    std::process::exit(77);
}
