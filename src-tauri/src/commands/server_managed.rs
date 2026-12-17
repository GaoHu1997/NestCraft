//! Immutable managed transfer/release plans. No direct Tauri/AI execution endpoint.
use rusqlite::{params, Connection, OptionalExtension};
use serde_json::{json, Value};
use sha2::{Digest, Sha256};
use std::path::Path;
#[path = "server_local.rs"]
mod local;

pub fn sha(bytes: &[u8]) -> String {
    format!("{:x}", Sha256::digest(bytes))
}
fn valid_hash(hash: &str) -> bool {
    hash.len() == 64
        && hash
            .bytes()
            .all(|b| b.is_ascii_hexdigit() && !b.is_ascii_uppercase())
}
pub fn migrate(conn: &Connection) -> Result<(), String> {
    conn.execute_batch(
        "CREATE TABLE IF NOT EXISTS server_managed_plan(
        id TEXT PRIMARY KEY,projectId TEXT NOT NULL,operationId TEXT NOT NULL,hostId TEXT NOT NULL,
        manifestJson TEXT NOT NULL,manifestHash TEXT NOT NULL,artifact BLOB,status TEXT NOT NULL,
        createdAt INTEGER NOT NULL,resultJson TEXT,UNIQUE(projectId,operationId));",
    )
    .map_err(|e| e.to_string())
}
fn read_artifact(root: &Path, relative: &str, expected: &str) -> Result<Vec<u8>, String> {
    if !valid_hash(expected) {
        return Err("必须给出小写SHA256制品摘要".into());
    }
    let scoped = local::ScopedParent::open(root, relative)?;
    let bytes = scoped.read(crate::ssh::managed::MAX_BYTES)?;
    if bytes.len() > crate::ssh::managed::MAX_BYTES || sha(&bytes) != expected {
        return Err("制品大小超限或SHA256不一致".into());
    }
    Ok(bytes)
}
fn prepare(
    project: &str,
    operation: &str,
    host: &str,
    mut manifest: Value,
    artifact: Option<Vec<u8>>,
) -> Result<Value, String> {
    if project.is_empty()
        || operation.is_empty()
        || operation.len() > 128
        || operation.chars().any(|c| c.is_control())
    {
        return Err("项目与幂等操作标识不能为空或含控制字符".into());
    }
    manifest["target"] = super::trusted_target_snapshot(host)?;
    manifest["hostId"] = json!(host);
    manifest["projectId"] = json!(project);
    let text = manifest.to_string();
    let hash = sha(text.as_bytes());
    let guard = crate::db::conn()?;
    let conn = guard.as_ref().ok_or("db not initialized")?;
    migrate(conn)?;
    let old: Option<(String, String)> = conn
        .query_row(
            "SELECT id,manifestHash FROM server_managed_plan WHERE projectId=?1 AND operationId=?2",
            params![project, operation],
            |r| Ok((r.get(0)?, r.get(1)?)),
        )
        .optional()
        .map_err(|e| e.to_string())?;
    if let Some((id, old_hash)) = old {
        if old_hash != hash {
            return Err("同一operationId不能绑定不同制品或目标".into());
        }
        return read_conn(conn, project, &id);
    }
    let id = crate::models::new_id("mplan");
    conn.execute("INSERT INTO server_managed_plan(id,projectId,operationId,hostId,manifestJson,manifestHash,artifact,status,createdAt) VALUES(?1,?2,?3,?4,?5,?6,?7,'prepared',?8)",params![id,project,operation,host,text,hash,artifact,crate::models::now_ms()]).map_err(|e|e.to_string())?;
    read_conn(conn, project, &id)
}
fn read_conn(conn: &Connection, project: &str, id: &str) -> Result<Value, String> {
    let (text,hash,status,result):(String,String,String,Option<String>)=conn.query_row("SELECT manifestJson,manifestHash,status,resultJson FROM server_managed_plan WHERE id=?1 AND projectId=?2",params![id,project],|r|Ok((r.get(0)?,r.get(1)?,r.get(2)?,r.get(3)?))).map_err(|_|"计划不存在或不属于当前项目")?;
    Ok(
        json!({"planId":id,"manifestHash":hash,"status":status,"manifest":serde_json::from_str::<Value>(&text).map_err(|e|e.to_string())?,"result":result.and_then(|r|serde_json::from_str::<Value>(&r).ok()),"approvalMarker":format!("nestcraft-managed:{id}:{hash}")}),
    )
}
pub fn read_plan(project: &str, id: &str) -> Result<Value, String> {
    let guard = crate::db::conn()?;
    read_conn(guard.as_ref().ok_or("db not initialized")?, project, id)
}

pub fn prepare_upload(
    _data_dir: &Path,
    project: &str,
    project_root: &Path,
    host: &str,
    local: &str,
    remote_root: &str,
    remote: &str,
    expected: &str,
    operation: &str,
) -> Result<Value, String> {
    crate::ssh::managed::root(remote_root)?;
    crate::ssh::managed::relative(remote)?;
    let artifact = read_artifact(project_root, local, expected)?;
    prepare(
        project,
        operation,
        host,
        json!({"kind":"upload","localRelative":local,"remoteRoot":remote_root,"remoteRelative":remote,"sha256":expected,"bytes":artifact.len()}),
        Some(artifact),
    )
}
pub fn prepare_download(
    _data_dir: &Path,
    project: &str,
    project_root: &Path,
    host: &str,
    remote_root: &str,
    remote: &str,
    local: &str,
    expected: &str,
    operation: &str,
) -> Result<Value, String> {
    crate::ssh::managed::root(remote_root)?;
    crate::ssh::managed::relative(remote)?;
    if !valid_hash(expected) {
        return Err("下载必须给出预期SHA256".into());
    }
    let scoped = local::ScopedParent::open(project_root, local)?;
    scoped.check_new()?;
    prepare(
        project,
        operation,
        host,
        json!({"kind":"download","projectRoot":project_root.canonicalize().map_err(|e|e.to_string())?,"localRelative":local,"remoteRoot":remote_root,"remoteRelative":remote,"sha256":expected,"maxBytes":crate::ssh::managed::MAX_BYTES}),
        None,
    )
}
pub fn prepare_deploy(
    _data_dir: &Path,
    project: &str,
    project_root: &Path,
    host: &str,
    local: &str,
    remote_root: &str,
    release: &str,
    expected: &str,
    health: &str,
    operation: &str,
) -> Result<Value, String> {
    crate::ssh::managed::root(remote_root)?;
    crate::ssh::managed::relative(release)?;
    crate::ssh::managed::health_url(health)?;
    if release.contains('/')
        || release.starts_with('.')
        || release == "current"
        || !release
            .bytes()
            .all(|b| b.is_ascii_alphanumeric() || b"_-".contains(&b))
    {
        return Err("版本名仅允许字母、数字、横线和下划线".into());
    }
    let artifact = read_artifact(project_root, local, expected)?;
    prepare(
        project,
        operation,
        host,
        json!({"kind":"static-site-release","localRelative":local,"remoteRoot":remote_root,"releaseId":release,"sha256":expected,"bytes":artifact.len(),"healthUrl":health,"rollback":"restore previous current symlink on health failure"}),
        Some(artifact),
    )
}

pub fn validate_approval_marker(host: &str, marker: &str) -> Result<Value, String> {
    let body = marker
        .strip_prefix("nestcraft-managed:")
        .ok_or("不是受管操作审批")?;
    let (id, hash) = body.split_once(':').ok_or("受管审批格式无效")?;
    if !valid_hash(hash) || id.is_empty() {
        return Err("受管审批标识无效".into());
    }
    let guard = crate::db::conn()?;
    let conn = guard.as_ref().ok_or("db not initialized")?;
    migrate(conn)?;
    let project:String=conn.query_row("SELECT projectId FROM server_managed_plan WHERE id=?1 AND hostId=?2 AND manifestHash=?3",params![id,host,hash],|r|r.get(0)).map_err(|_|"受管计划与目标/hash不匹配")?;
    let plan = read_conn(conn, &project, id)?;
    if plan["status"] != "prepared" {
        return Err("计划已执行或结果未知，不能重复申请执行".into());
    }
    Ok(plan)
}

/// Must be invoked after FEAT017 claimed an approval. Independently verifies the persisted
/// executing decision, exact marker and host. No model-provided approval boolean is accepted.
pub fn execute_approved(
    request_id: &str,
    host: &str,
    marker: &str,
    connection: std::sync::Arc<crate::ssh::SshConnection>,
) -> Result<Value, String> {
    let plan = validate_approval_marker(host, marker)?;
    if plan["manifest"]["target"] != super::trusted_target_snapshot(host)? {
        return Err("受管计划目标信任已变化".into());
    }
    require_connection(&connection, &plan["manifest"])?;
    let id = plan["planId"].as_str().ok_or("计划标识无效")?;
    let artifact: Option<Vec<u8>> = {
        let guard = crate::db::conn()?;
        let conn = guard.as_ref().ok_or("db not initialized")?;
        claim_plan(conn, request_id, host, marker, id)?
    };
    let result = execute_inner(&connection, &plan["manifest"], artifact);
    let (status, value) = match result {
        Ok(value) => {
            let status = if value["exitCode"] == 0 {
                "succeeded"
            } else {
                "failed"
            };
            (status, value)
        }
        Err(error) => (
            "unknown",
            json!({"exitCode":Value::Null,"message":error,"replayAllowed":false}),
        ),
    };
    let guard = crate::db::conn()?;
    let conn = guard.as_ref().ok_or("db not initialized")?;
    conn.execute("UPDATE server_managed_plan SET status=?2,resultJson=?3,artifact=NULL WHERE id=?1 AND status='executing'",params![id,status,value.to_string()]).map_err(|e|e.to_string())?;
    Ok(json!({"planId":id,"status":status,"result":value,"exitCode":value["exitCode"]}))
}
fn claim_plan(
    conn: &Connection,
    request_id: &str,
    host: &str,
    marker: &str,
    id: &str,
) -> Result<Option<Vec<u8>>, String> {
    let approved:bool=conn.query_row("SELECT EXISTS(SELECT 1 FROM tool_approval WHERE id=?1 AND hostId=?2 AND command=?3 AND status='executing' AND decision='approved' AND deadlineAt>?4)",params![request_id,host,marker,crate::models::now_ms()],|r|r.get(0)).map_err(|e|e.to_string())?;
    if !approved {
        return Err("缺少已认领且未超时的可信审批".into());
    }
    if conn
        .execute(
            "UPDATE server_managed_plan SET status='executing' WHERE id=?1 AND status='prepared'",
            [id],
        )
        .map_err(|e| e.to_string())?
        != 1
    {
        return Err("计划已被执行认领".into());
    }
    conn.query_row(
        "SELECT artifact FROM server_managed_plan WHERE id=?1",
        [id],
        |r| r.get(0),
    )
    .map_err(|e| e.to_string())
}
fn field<'a>(manifest: &'a Value, key: &str) -> Result<&'a str, String> {
    manifest[key]
        .as_str()
        .ok_or_else(|| format!("计划缺少{key}"))
}
fn require_connection(connection: &crate::ssh::SshConnection, m: &Value) -> Result<(), String> {
    let target = &m["target"];
    let port = target["port"]
        .as_u64()
        .and_then(|p| u16::try_from(p).ok())
        .ok_or("冻结端口无效")?;
    connection.require_identity(
        field(target, "username")?,
        field(target, "host")?,
        port,
        field(target, "fingerprint")?,
        field(target, "trustRevision")?,
    )
}
fn execute_inner(
    connection: &crate::ssh::SshConnection,
    m: &Value,
    artifact: Option<Vec<u8>>,
) -> Result<Value, String> {
    require_connection(connection, m)?;
    let base = field(m, "remoteRoot")?;
    let expected = field(m, "sha256")?;
    if let Some(ref bytes) = artifact {
        if sha(bytes) != expected {
            return Err("冻结制品损坏，已拒绝".into());
        }
    }
    super::ai_ssh_runtime()?.block_on(async {
        tokio::time::timeout(std::time::Duration::from_secs(40),async {
            match field(m,"kind")? {
                "upload"=>{crate::ssh::managed::upload(connection,base,field(m,"remoteRelative")?,artifact.as_deref().ok_or("缺少制品")?).await?;Ok(json!({"exitCode":0,"sha256":expected,"uploaded":true}))},
                "download"=>{let scoped=local::ScopedParent::open(Path::new(field(m,"projectRoot")?),field(m,"localRelative")?)?;scoped.check_new()?;let bytes=crate::ssh::managed::download(connection,base,field(m,"remoteRelative")?).await?;if sha(&bytes)!=expected{return Err("下载SHA256不匹配，未写入项目".into());}scoped.write_new(&bytes)?;Ok(json!({"exitCode":0,"sha256":expected,"bytes":bytes.len()}))},
                "static-site-release"=>{let (output,code)=crate::ssh::managed::deploy(connection,base,field(m,"releaseId")?,artifact.as_deref().ok_or("缺少制品")?,field(m,"healthUrl")?).await?;Ok(json!({"exitCode":code,"output":output,"healthPassed":code==0,"restoredPrevious":code==23}))},
                _=>Err("未知受管计划类型".into()),
            }
        }).await.map_err(|_|"受管操作超时，远程结果未知；不能重放".to_string())?
    })
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::ssh;
    use std::{sync::Arc, time::Duration};

    fn manifest(target: Value, kind: &str, local_root: &Path, tag: &str) -> Value {
        let bytes = if kind == "download" {
            b"fixture body".as_slice()
        } else {
            b"frozen payload".as_slice()
        };
        json!({"target":target,"kind":kind,"remoteRoot":"/srv/site","remoteRelative":if kind=="download"{"readme.txt"}else{"original-upload.txt"},
            "sha256":sha(bytes),"projectRoot":local_root,"localRelative":format!("{tag}.txt"),"releaseId":tag,"healthUrl":"http://127.0.0.1:8080/health"})
    }

    #[test]
    fn cr107_managed_pinned_connection_replacement_and_revoke_never_retarget() {
        let runtime = tokio::runtime::Builder::new_multi_thread()
            .worker_threads(2)
            .enable_all()
            .build()
            .unwrap();
        let (a, _, a_view) = runtime.block_on(ssh::sftp_fixture::start_observed(Duration::ZERO));
        let (b, _, b_view) = runtime.block_on(ssh::sftp_fixture::start_observed(Duration::ZERO));
        let key_a = runtime
            .block_on(ssh::probe_host_key("127.0.0.1", a))
            .unwrap();
        let key_b = runtime
            .block_on(ssh::probe_host_key("127.0.0.1", b))
            .unwrap();
        let auth = super::super::HostAuth::Password {
            password: "smoke-pass".into(),
        };
        let host = crate::models::new_id("managed-pinned");
        runtime
            .block_on(ssh::connect(
                &host,
                "127.0.0.1",
                a,
                "smoke",
                &auth,
                &key_a,
                "r-a",
            ))
            .unwrap();
        let pinned = ssh::get_connection(&host, "smoke", "127.0.0.1", a, &key_a, "r-a").unwrap();
        let target = json!({"hostId":host,"username":"smoke","host":"127.0.0.1","port":a,"fingerprint":key_a,"trustRevision":"r-a"});
        let local = std::env::temp_dir().join(crate::models::new_id("managed-pinned-files"));
        std::fs::create_dir(&local).unwrap();
        let kinds = ["upload", "download", "static-site-release"];
        let manifests: Vec<_> = kinds
            .iter()
            .enumerate()
            .map(|(i, k)| manifest(target.clone(), k, &local, &format!("release-{i}")))
            .collect();
        // Positive control: real SFTP bytes and release SSH exec reach only A.
        for (kind, m) in kinds.iter().zip(&manifests) {
            let result = execute_inner(
                &pinned,
                m,
                if *kind == "download" {
                    None
                } else {
                    Some(b"frozen payload".to_vec())
                },
            )
            .unwrap();
            assert_eq!(result["exitCode"], 0, "{kind}: {result}");
        }
        assert_eq!(
            std::fs::read(local.join("release-1.txt")).unwrap(),
            b"fixture body"
        );
        let a_before = a_view.snapshot();
        let b_before = b_view.snapshot();
        assert_eq!(
            a_before.files["/srv/site/original-upload.txt"],
            b"frozen payload"
        );
        assert_eq!(
            a_before.files["/srv/site/release-2/index.html"],
            b"frozen payload"
        );
        assert_eq!(a_before.execs.len(), 1);
        assert!(a_before.reads > 0 && a_before.writes > 0);
        // Pause at the dispatch boundary by retaining the original Arc. Replacing the
        // same hostId publishes B and revokes A before the old call is allowed through.
        runtime
            .block_on(ssh::connect(
                &host,
                "127.0.0.1",
                b,
                "smoke",
                &auth,
                &key_b,
                "r-b",
            ))
            .unwrap();
        let replacement =
            ssh::get_connection(&host, "smoke", "127.0.0.1", b, &key_b, "r-b").unwrap();
        assert!(!Arc::ptr_eq(&pinned, &replacement));
        for (index, m) in manifests.iter().enumerate() {
            let mut m = m.clone();
            m["localRelative"] = json!(format!("after-replacement-{index}.txt"));
            let artifact = if kinds[index] == "download" {
                None
            } else {
                Some(b"frozen payload".to_vec())
            };
            assert!(execute_inner(&pinned, &m, artifact.clone())
                .unwrap_err()
                .contains("断开或撤销"));
            assert!(execute_inner(&replacement, &m, artifact)
                .unwrap_err()
                .contains("冻结目标身份"));
            assert!(!local
                .join(format!("after-replacement-{index}.txt"))
                .exists());
        }
        assert_eq!(a_view.snapshot(), a_before);
        assert_eq!(
            b_view.snapshot(),
            b_before,
            "new target must receive no read/write/exec"
        );
        let mut revoked = manifests[0].clone();
        revoked["target"]["port"] = json!(b);
        revoked["target"]["fingerprint"] = json!(key_b);
        revoked["target"]["trustRevision"] = json!("r-b");
        runtime.block_on(ssh::disconnect(&host));
        assert!(
            execute_inner(&replacement, &revoked, Some(b"frozen payload".to_vec()))
                .unwrap_err()
                .contains("断开或撤销")
        );
        assert_eq!(b_view.snapshot(), b_before);
        // The scoped temporary directory is created by this test and contains only its files.
        std::fs::remove_file(local.join("release-1.txt")).unwrap();
        std::fs::remove_dir(local).unwrap();
    }

    #[test]
    fn cr107_managed_claim_keeps_approval_target_revoke_and_single_execution_gates() {
        let conn = Connection::open_in_memory().unwrap();
        // Production creates these tables before approval revocation triggers.
        conn.execute_batch("CREATE TABLE session(id TEXT PRIMARY KEY,projectId TEXT,serverId TEXT,permissionMode TEXT,sessionRole TEXT NOT NULL DEFAULT 'ordinary');
            CREATE TABLE capability(kind TEXT NOT NULL,name TEXT NOT NULL,enabled INTEGER NOT NULL DEFAULT 1);").unwrap();
        conn.execute_batch("CREATE TABLE server_host(id TEXT PRIMARY KEY,name TEXT,host TEXT,port INTEGER,username TEXT,authType TEXT); INSERT INTO server_host VALUES('h','fixture','127.0.0.1',2222,'smoke','none');").unwrap();
        super::super::approvals::migrate(&conn).unwrap();
        migrate(&conn).unwrap();
        let target = ssh::trust::HostKeyTarget::new("127.0.0.1", 2222, "smoke").unwrap();
        let key = "SHA256:aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa";
        let now = crate::models::now_ms();
        let challenge = ssh::trust::record_probe(&conn, &target, key, now).unwrap();
        let trust = ssh::trust::confirm(&conn, &challenge.challenge_id, key, now).unwrap();
        let add_plan = |id: &str| {
            let manifest = json!({"target":{"hostId":"h","host":"127.0.0.1","port":2222,"username":"smoke","authType":"none","fingerprint":key,"trustRevision":trust.revision},"kind":"upload"});
            let text = manifest.to_string();
            let hash = sha(text.as_bytes());
            conn.execute("INSERT INTO server_managed_plan(id,projectId,operationId,hostId,manifestJson,manifestHash,artifact,status,createdAt) VALUES(?1,'p',?1,'h',?2,?3,?4,'prepared',?5)",params![id,text,hash,b"frozen".as_slice(),now]).unwrap();
            format!("nestcraft-managed:{id}:{hash}")
        };
        let marker = add_plan("once");
        let request = super::super::approvals::create(&conn, "h", &marker, "test", now).unwrap();
        assert!(
            claim_plan(&conn, &request, "h", &marker, "once").is_err(),
            "pending approval cannot execute"
        );
        super::super::approvals::claim_and_freeze(&conn, &request, now, "e1").unwrap();
        assert!(super::super::approvals::claim_and_freeze(&conn, &request, now, "e2").is_err());
        assert_eq!(
            claim_plan(&conn, &request, "h", &marker, "once").unwrap(),
            Some(b"frozen".to_vec())
        );
        assert!(claim_plan(&conn, &request, "h", &marker, "once").is_err());
        let marker = add_plan("revoked");
        let request = super::super::approvals::create(&conn, "h", &marker, "test", now).unwrap();
        super::super::approvals::claim_and_freeze(&conn, &request, now, "revoked").unwrap();
        super::super::approvals::invalidate_host_pending(&conn, "h", "fixture revoke", now)
            .unwrap();
        assert!(claim_plan(&conn, &request, "h", &marker, "revoked").is_err());
        let marker = add_plan("changed");
        let request = super::super::approvals::create(&conn, "h", &marker, "test", now).unwrap();
        conn.execute("UPDATE server_host SET port=2223 WHERE id='h'", [])
            .unwrap();
        assert!(
            super::super::approvals::claim_and_freeze(&conn, &request, now, "changed").is_err()
        );
        assert!(claim_plan(&conn, &request, "h", &marker, "changed").is_err());
    }
    #[test]
    fn immutable_plan_hash_and_local_scope_are_enforced() {
        let root = std::env::temp_dir().join(crate::models::new_id("managed-test"));
        std::fs::create_dir(&root).unwrap();
        std::fs::write(root.join("a"), b"payload").unwrap();
        assert_eq!(
            read_artifact(&root, "a", &sha(b"payload")).unwrap(),
            b"payload"
        );
        assert!(read_artifact(&root, "a", &sha(b"other")).is_err());
        assert!(local::ScopedParent::open(&root, "../outside").is_err());
        assert!(local::ScopedParent::open(&root, "a")
            .unwrap()
            .check_new()
            .is_err());
        let conn = Connection::open_in_memory().unwrap();
        migrate(&conn).unwrap();
        migrate(&conn).unwrap();
        std::fs::remove_file(root.join("a")).unwrap();
        std::fs::remove_dir(root).unwrap();
    }
}
