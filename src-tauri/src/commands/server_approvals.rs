//! CR-107 / FEAT-017：服务器命令审批账本。
//!
//! pending→executing 是唯一执行认领点。批准决策与远程执行结果分开记账；
//! 进程在 executing 中退出后只收敛为 unknown，旧请求绝不重新执行。

use rusqlite::{params, Connection, OptionalExtension};
use serde_json::{json, Value};

#[path = "server_approval_deployment.rs"]
pub(crate) mod deployment;
pub(crate) use deployment::DeploymentDispatchTicket;
#[path = "server_approval_wait.rs"]
pub(crate) mod waiter;

pub(crate) fn is_software_deployment(frozen: &FrozenRequest) -> bool {
    deployment::is_software(frozen.operation.as_ref())
}
pub(crate) fn issue_deployment_ticket(
    conn: &Connection,
    id: &str,
    epoch: &str,
    frozen: FrozenRequest,
    connection: std::sync::Arc<crate::ssh::SshConnection>,
    now: i64,
) -> Result<DeploymentDispatchTicket, String> {
    deployment::issue(conn, id, epoch, frozen, connection, now)
}
pub(crate) fn settle_deployment(
    conn: &Connection,
    id: &str,
    epoch: &str,
    receipt: &Value,
    now: i64,
) -> Result<(), String> {
    deployment::settle(conn, id, epoch, receipt, now)
}
pub(crate) fn deployment_unknown(
    conn: &Connection,
    id: &str,
    epoch: &str,
    now: i64,
) -> Result<(), String> {
    deployment::close_unknown(conn, id, epoch, now)
}

const APPROVAL_TTL_MS: i64 = 10 * 60 * 1000;
const EXECUTION_DEADLINE_MS: i64 = 60 * 1000;
// 来源字段与提案同事务写入，旧CLI和独立运维继续使用原面板。
const CHAT_APPROVAL_ROUTE: &str =
    "(a.operationJson IS NULL AND (a.sourceTurnId IS NOT NULL OR a.sourceToolCallId IS NOT NULL))";

#[derive(Debug, Clone)]
pub(crate) struct FrozenRequest {
    pub(crate) host_id: String,
    pub(crate) command: String,
    pub(crate) target: Value,
    pub(crate) target_hash: String,
    command_hash: String,
    pub(crate) operation: Option<Value>,
}

fn sha256(bytes: &[u8]) -> String {
    use sha2::{Digest, Sha256};
    format!("{:x}", Sha256::digest(bytes))
}

fn canonical_hash(value: &Value) -> String {
    // Constructed snapshots use a fixed key order through serde_json::Map's ordered map.
    sha256(serde_json::to_string(value).unwrap_or_default().as_bytes())
}

/// Idempotent additive migration. Existing approvals remain historical records; legacy
/// pending rows have no trusted target snapshot and intentionally cannot execute.
pub fn migrate(conn: &Connection) -> Result<(), String> {
    if let Ok(mut stmt) = conn.prepare_cached(
        "SELECT
           (SELECT count(*) FROM pragma_table_info('tool_approval') WHERE name IN ('targetJson','targetHash','commandHash','decision','executorEpoch','startedAt','deadlineAt','completedAt','dispatchedAt','operationJson','projectId','sessionId','sourceTurnId','sourceToolCallId')) = 14
           AND (SELECT count(*) FROM sqlite_master WHERE name IN ('server_operation_epoch','idx_tool_approval_deadline','server_deployment_approval_dispatch','idx_deployment_pending_once','idx_deployment_approval_scope','idx_deployment_approval_deadline','trg_deployment_approval_session_revoke_v3','trg_deployment_approval_session_delete')) = 8
           AND (NOT EXISTS(SELECT 1 FROM sqlite_master WHERE type='table' AND name='capability')
                OR (SELECT count(*) FROM sqlite_master WHERE type='trigger' AND name IN ('trg_deployment_software_tool_insert','trg_deployment_software_tool_update','trg_deployment_software_tool_delete')) = 3)
           AND (NOT EXISTS(SELECT 1 FROM pragma_table_info('session') WHERE name='featureId')
                OR EXISTS(SELECT 1 FROM sqlite_master WHERE type='trigger' AND name='trg_deployment_approval_feature_revoke'))",
    ) {
        if let Ok(true) = stmt.query_row([], |r| r.get::<_, bool>(0)) {
            return Ok(());
        }
    }
    if conn.query_row("SELECT count(*) FROM pragma_table_info('tool_approval') WHERE name IN ('targetJson','targetHash','commandHash','decision','executorEpoch','startedAt','deadlineAt','completedAt','dispatchedAt','operationJson','projectId','sessionId','sourceTurnId','sourceToolCallId')",[],|r|r.get::<_,i64>(0)).map_err(|e|e.to_string())?==14
        && conn.query_row("SELECT count(*) FROM sqlite_master WHERE name IN ('server_operation_epoch','idx_tool_approval_deadline')",[],|r|r.get::<_,i64>(0)).map_err(|e|e.to_string())?==2 { return migrate_deployment(conn); }
    let tx = rusqlite::Transaction::new_unchecked(conn, rusqlite::TransactionBehavior::Immediate)
        .map_err(|e| e.to_string())?;
    migrate_inner(&tx)?;
    migrate_deployment(&tx)?;
    tx.commit().map_err(|e| e.to_string())
}

// Changing a Feature revokes the authority of an ordinary deployment session.
// Persist that transition even if the Feature is cleared before the next claim.
const DEPLOYMENT_FEATURE_REVOKE_SQL: &str = r#"
CREATE TRIGGER IF NOT EXISTS trg_deployment_approval_feature_revoke
AFTER UPDATE OF featureId ON session
WHEN NEW.featureId IS NOT OLD.featureId
BEGIN
 UPDATE tool_approval SET status=CASE WHEN dispatchedAt IS NULL THEN 'invalidated' ELSE 'unknown' END,
  completedAt=CAST(unixepoch('subsec')*1000 AS INTEGER),
  note=CASE WHEN dispatchedAt IS NULL
    THEN '{"state":"invalidated","executed":false,"replayAllowed":false,"message":"部署授权已失效，原申请不能恢复"}'
    ELSE '{"state":"unknown","executed":null,"replayAllowed":false,"message":"部署授权已变化，请核查已有派发结果"}' END
  WHERE sessionId=OLD.id AND status IN ('pending','executing') AND
   (CASE WHEN json_valid(operationJson) THEN json_extract(operationJson,'$.manifest.spec.kind') END)='software-deployment';
 UPDATE server_deployment_approval_dispatch SET phase='unknown',revision=revision+1,
  handoffCompletedAt=CAST(unixepoch('subsec')*1000 AS INTEGER)
  WHERE sessionId=OLD.id AND phase IN ('claimed','reserved');
END;"#;

fn migrate_deployment(conn: &Connection) -> Result<(), String> {
    deployment::migrate(conn)?;
    // Legacy fixtures or migrations may initialize approvals before the session column.
    let has_feature: bool = conn
        .query_row(
            "SELECT EXISTS(SELECT 1 FROM pragma_table_info('session') WHERE name='featureId')",
            [],
            |row| row.get(0),
        )
        .map_err(|e| e.to_string())?;
    if has_feature {
        conn.execute_batch(DEPLOYMENT_FEATURE_REVOKE_SQL)
            .map_err(|e| e.to_string())?;
    }
    Ok(())
}

fn migrate_inner(conn: &Connection) -> Result<(), String> {
    let mut stmt = conn
        .prepare("PRAGMA table_info(tool_approval)")
        .map_err(|e| e.to_string())?;
    let columns = stmt
        .query_map([], |row| row.get::<_, String>(1))
        .map_err(|e| e.to_string())?
        .collect::<Result<std::collections::HashSet<_>, _>>()
        .map_err(|e| e.to_string())?;
    if columns.is_empty() {
        conn.execute_batch(
            "CREATE TABLE tool_approval (
               id TEXT PRIMARY KEY, hostId TEXT NOT NULL, command TEXT NOT NULL,
               risk TEXT NOT NULL DEFAULT 'high', status TEXT NOT NULL DEFAULT 'pending',
               origin TEXT NOT NULL DEFAULT 'builtin-tool', createdAt INTEGER NOT NULL,
               decidedAt INTEGER, note TEXT
             );",
        )
        .map_err(|e| e.to_string())?;
    }
    let mut stmt = conn
        .prepare("PRAGMA table_info(tool_approval)")
        .map_err(|e| e.to_string())?;
    let columns = stmt
        .query_map([], |row| row.get::<_, String>(1))
        .map_err(|e| e.to_string())?
        .collect::<Result<std::collections::HashSet<_>, _>>()
        .map_err(|e| e.to_string())?;
    let additions = [
        ("targetJson", "TEXT"),
        ("targetHash", "TEXT"),
        ("commandHash", "TEXT"),
        ("decision", "TEXT"),
        ("executorEpoch", "TEXT"),
        ("startedAt", "INTEGER"),
        ("deadlineAt", "INTEGER"),
        ("completedAt", "INTEGER"),
        ("dispatchedAt", "INTEGER"),
        ("operationJson", "TEXT"),
        ("projectId", "TEXT"),
        ("sessionId", "TEXT"),
        ("sourceTurnId", "TEXT"),
        ("sourceToolCallId", "TEXT"),
    ];
    for (name, ty) in additions {
        if !columns.contains(name) {
            conn.execute_batch(&format!(
                "ALTER TABLE tool_approval ADD COLUMN {name} {ty};"
            ))
            .map_err(|e| e.to_string())?;
        }
    }
    conn.execute_batch("CREATE INDEX IF NOT EXISTS idx_tool_approval_deadline ON tool_approval(status, deadlineAt);
        CREATE TABLE IF NOT EXISTS server_operation_epoch(hostId TEXT PRIMARY KEY, epoch INTEGER NOT NULL DEFAULT 0);")
        .map_err(|e| e.to_string())
}

pub fn migrate_global() -> Result<(), String> {
    let guard = crate::db::conn()?;
    migrate(guard.as_ref().ok_or("db not initialized")?)
}

pub fn recover_stale(conn: &Connection, now: i64) -> Result<(), String> {
    migrate(conn)?;
    expire_pending(conn, now)
}

/// Shared hook for trusted disconnect/revoke commands. FEAT016 must call this before
/// disconnecting so another process cannot reconnect and execute an old pending approval.
pub fn invalidate_host_pending(
    conn: &Connection,
    host_id: &str,
    reason: &str,
    now: i64,
) -> Result<usize, String> {
    migrate(conn)?;
    let tx = conn.unchecked_transaction().map_err(|e| e.to_string())?;
    tx.execute(
        "INSERT INTO server_operation_epoch(hostId,epoch) VALUES(?1,1)
        ON CONFLICT(hostId) DO UPDATE SET epoch=epoch+1",
        [host_id],
    )
    .map_err(|e| e.to_string())?;
    let changed = tx.execute(
        "UPDATE tool_approval SET status=CASE WHEN dispatchedAt IS NULL THEN 'invalidated' ELSE 'unknown' END,
         completedAt=?2, note=CASE WHEN dispatchedAt IS NULL THEN ?3 ELSE ?4 END
         WHERE hostId=?1 AND status IN ('pending','executing')",
        params![host_id, now, json!({"state":"invalidated","message":reason,"executed":false}).to_string(),
            json!({"state":"unknown","message":reason,"executed":Value::Null,"replayAllowed":false}).to_string()],
    ).map_err(|e| e.to_string())?;
    tx.commit().map_err(|e| e.to_string())?;
    Ok(changed)
}

/// Call on the same transaction that disables a tool, so turning it back on cannot
/// resurrect an approval issued before the user disabled it.
pub(crate) fn invalidate_tool_requests(
    conn: &Connection,
    registry_id: &str,
    now: i64,
) -> Result<(), String> {
    let kind = match registry_id {
        "ssh-exec" => None,
        "workbench.server_prepare_upload" => Some("upload"),
        "workbench.server_prepare_download" => Some("download"),
        "workbench.server_prepare_deploy" => Some("static-site-release"),
        "workbench.server_prepare_software_deployment"
        | "workbench.server_request_deployment_approval"
        | "workbench.server_operation_status" => Some("software-deployment"),
        _ => return Ok(()),
    };
    conn.execute("UPDATE tool_approval SET status=CASE WHEN dispatchedAt IS NULL THEN 'invalidated' ELSE 'unknown' END,
        completedAt=?2,note=CASE WHEN dispatchedAt IS NULL THEN ?3 ELSE ?4 END
        WHERE origin IN ('builtin-tool','server-ai') AND status IN ('pending','executing')
          AND ((?1 IS NULL AND operationJson IS NULL) OR (CASE WHEN json_valid(operationJson) THEN json_extract(operationJson,'$.manifest.kind') END)=?1 OR (?1 IN ('static-site-release','software-deployment') AND (CASE WHEN json_valid(operationJson) THEN json_extract(operationJson,'$.manifest.spec.kind') END)='software-deployment'))",
        params![kind,now,json!({"state":"invalidated","message":"相关服务器工具已停用，旧审批失效","executed":false}).to_string(),
            json!({"state":"unknown","message":"工具停用时操作已可能发出，需核查结果","executed":Value::Null,"replayAllowed":false}).to_string()])
        .map_err(|e|e.to_string())?;
    Ok(())
}

fn freeze_target(conn: &Connection, host_id: &str) -> Result<Value, String> {
    let host: (String, i64, String, String, String) = conn
        .query_row(
            "SELECT host, port, username, authType, name FROM server_host WHERE id=?1",
            [host_id],
            |r| Ok((r.get(0)?, r.get(1)?, r.get(2)?, r.get(3)?, r.get(4)?)),
        )
        .optional()
        .map_err(|e| e.to_string())?
        .ok_or_else(|| format!("主机不存在：{host_id}"))?;

    // Never store credential material. Hash only the current managed credential revision so
    // changing the password/key-path between request and approval invalidates the request.
    let auth = if host.3 == "none" {
        super::HostAuth::None
    } else {
        let saved = super::ai_host_from(conn, host_id)?;
        super::host_auth_at_dir(&crate::storage_layout::root()?, &saved)?
    };
    let credential_material = match auth {
        super::HostAuth::Password { password } => format!("password\0{password}"),
        super::HostAuth::Key {
            key_path,
            passphrase,
        } => {
            let bytes = std::fs::read(&key_path).map_err(|_| "无法核对受管私钥修订")?;
            format!(
                "key\0{key_path}\0{}\0{}",
                passphrase.unwrap_or_default(),
                sha256(&bytes)
            )
        }
        super::HostAuth::None => "none".to_string(),
    };
    let credential_hash = sha256(credential_material.as_bytes());
    let port = u16::try_from(host.1).map_err(|_| "主机端口无效")?;
    let trusted_target = crate::ssh::trust::HostKeyTarget::new(&host.0, port, &host.2)?;
    let trust = crate::ssh::trust::required(conn, &trusted_target)?;
    let operation_epoch: i64 = conn
        .query_row(
            "SELECT epoch FROM server_operation_epoch WHERE hostId=?1",
            [host_id],
            |r| r.get(0),
        )
        .optional()
        .map_err(|e| e.to_string())?
        .unwrap_or(0);

    Ok(json!({
        "hostId": host_id,
        "host": trusted_target.host,
        "port": trusted_target.port,
        "username": trusted_target.username,
        "authType": host.3,
        "name": host.4,
        "credentialRevision": credential_hash,
        "fingerprint": trust.fingerprint,
        "trustRevision": trust.revision,
        "operationEpoch": operation_epoch,
    }))
}

fn managed_operation(
    conn: &Connection,
    host_id: &str,
    command: &str,
    target: &Value,
) -> Result<Option<Value>, String> {
    if let Some(body) = command.strip_prefix("nestcraft-software:") {
        let (id, hash) = body.split_once(':').ok_or("软件部署标识无效")?;
        if id.is_empty()
            || id.contains(':')
            || hash.len() != 64
            || !hash
                .bytes()
                .all(|b| b.is_ascii_digit() || (b'a'..=b'f').contains(&b))
        {
            return Err("软件部署标识或SHA256无效".into());
        }
        // FEAT016 facade: local frozen bytes only; never SSH/probe.
        return crate::commands::servers::deployment::approval_snapshot(
            conn, host_id, id, hash, target,
        )
        .map(Some);
    }
    if command.starts_with("nestcraft-software") {
        return Err("无效的内部部署标识".into());
    }
    if !command.starts_with("nestcraft-managed:") {
        return Ok(None);
    }
    let body = command
        .strip_prefix("nestcraft-managed:")
        .ok_or("受管标识无效")?;
    let (id, hash) = body.split_once(':').ok_or("受管审批标识无效")?;
    if id.is_empty()
        || hash.len() != 64
        || !hash
            .bytes()
            .all(|v| v.is_ascii_digit() || (b'a'..=b'f').contains(&v))
    {
        return Err("受管审批标识或SHA256无效".into());
    }
    let (text, stored_hash, status): (String,String,String) = conn.query_row(
        "SELECT manifestJson,manifestHash,status FROM server_managed_plan WHERE id=?1 AND hostId=?2",
        params![id,host_id], |r| Ok((r.get(0)?,r.get(1)?,r.get(2)?)))
        .map_err(|_| "受管计划不存在或不属于冻结主机".to_string())?;
    if status != "prepared" || stored_hash != hash || sha256(text.as_bytes()) != hash {
        return Err("受管计划状态或制品清单校验失败".into());
    }
    let manifest: Value = serde_json::from_str(&text).map_err(|_| "受管清单格式无效")?;
    for key in [
        "hostId",
        "host",
        "port",
        "username",
        "authType",
        "fingerprint",
        "trustRevision",
    ] {
        if manifest["target"][key] != target[key] {
            return Err("受管计划冻结目标已变化，请重新准备计划".into());
        }
    }
    Ok(Some(
        json!({"planId":id,"manifestHash":hash,"manifest":manifest}),
    ))
}

pub(crate) fn current_target_hash(host_id: &str) -> Result<String, String> {
    let guard = crate::db::conn()?;
    let conn = guard.as_ref().ok_or("db not initialized")?;
    Ok(canonical_hash(&freeze_target(conn, host_id)?))
}

pub(crate) fn current_target(host_id: &str) -> Result<Value, String> {
    let guard = crate::db::conn()?;
    let conn = guard.as_ref().ok_or("db not initialized")?;
    let mut value = freeze_target(conn, host_id)?;
    value
        .as_object_mut()
        .ok_or("目标快照格式无效")?
        .remove("credentialRevision");
    Ok(value)
}

fn load_pending(conn: &Connection, request_id: &str) -> Result<FrozenRequest, String> {
    let row: Option<(String, String, Option<String>, Option<String>, Option<String>, Option<String>)> = conn.query_row(
        "SELECT hostId, command, targetJson, targetHash, commandHash,operationJson FROM tool_approval WHERE id=?1 AND status='pending'",
        [request_id],
        |r| Ok((r.get(0)?, r.get(1)?, r.get(2)?, r.get(3)?, r.get(4)?,r.get(5)?)),
    ).optional().map_err(|e| e.to_string())?;
    let Some((host_id, command, target_json, target_hash, command_hash, operation_json)) = row
    else {
        return Err("审批请求不存在、已处理或已失效；请重新发起".into());
    };
    let target_json = target_json.ok_or("旧审批缺少冻结主机目标，已阻止执行；请重新发起")?;
    let target: Value = serde_json::from_str(&target_json).map_err(|_| "审批目标快照无效")?;
    let target_hash = target_hash.ok_or("审批缺少目标校验值，已阻止执行")?;
    let command_hash = command_hash.ok_or("审批缺少命令校验值，已阻止执行")?;
    if canonical_hash(&target) != target_hash || sha256(command.as_bytes()) != command_hash {
        return Err("审批命令或冻结目标校验失败".into());
    }
    let operation = operation_json
        .map(|text| serde_json::from_str(&text).map_err(|_| "审批清单快照无效".to_string()))
        .transpose()?;
    if managed_operation(conn, &host_id, &command, &target)? != operation {
        return Err("受管清单快照已变化，旧审批失效".into());
    }
    Ok(FrozenRequest {
        host_id,
        command,
        target,
        target_hash,
        command_hash,
        operation,
    })
}

pub fn create(
    conn: &Connection,
    host_id: &str,
    command: &str,
    origin: &str,
    now: i64,
) -> Result<String, String> {
    create_with_scope(conn, host_id, command, origin, None, now)
}

fn validate_scope(
    conn: &Connection,
    project_id: Option<&str>,
    session_id: &str,
    host_id: Option<&str>,
) -> Result<(), String> {
    let current: Option<(Option<String>, Option<String>)> = conn
        .query_row(
            "SELECT projectId,serverId FROM session WHERE id=?1",
            [session_id],
            |r| Ok((r.get(0)?, r.get(1)?)),
        )
        .optional()
        .map_err(|e| e.to_string())?;
    let Some((project, host)) = current else {
        return Err("审批会话不存在或已删除".into());
    };
    if project.as_deref() != project_id
        || (host_id.is_some() && host.is_some() && host.as_deref() != host_id)
    {
        return Err("审批会话不属于当前项目或主机".into());
    }
    Ok(())
}

fn validate_request_scope(conn: &Connection, request_id: &str) -> Result<(), String> {
    let (project, session, host): (Option<String>, Option<String>, String) = conn
        .query_row(
            "SELECT projectId,sessionId,hostId FROM tool_approval WHERE id=?1",
            [request_id],
            |r| Ok((r.get(0)?, r.get(1)?, r.get(2)?)),
        )
        .map_err(|e| e.to_string())?;
    if let Some(session) = session {
        validate_scope(conn, project.as_deref(), &session, Some(&host))?;
    }
    Ok(())
}

fn require_software_claim_scope(conn: &Connection, request_id: &str) -> Result<(), String> {
    deployment::require_write_scope(conn, request_id)?;
    let feature: Option<String> = conn.query_row(
        "SELECT s.featureId FROM tool_approval a JOIN session s ON s.id=a.sessionId WHERE a.id=?1",
        [request_id], |row| row.get(0),
    ).map_err(|_| "deployment_scope_denied")?;
    if feature.is_some() {
        return Err("deployment_scope_denied".into());
    }
    Ok(())
}

fn tool_for_operation(operation: Option<&Value>) -> Result<&'static str, String> {
    if deployment::is_software(operation) {
        return Ok("workbench.server_prepare_deploy");
    }
    match operation.map(|value| value["manifest"]["kind"].as_str()) {
        None => Ok("ssh-exec"),
        Some(Some("upload")) => Ok("workbench.server_prepare_upload"),
        Some(Some("download")) => Ok("workbench.server_prepare_download"),
        Some(Some("static-site-release")) => Ok("workbench.server_prepare_deploy"),
        _ => Err("冻结计划操作类型无效".into()),
    }
}

fn check_tool_enabled(
    conn: &Connection,
    origin: &str,
    operation: Option<&Value>,
) -> Result<(), String> {
    // Software authority is shared by GUI and AI paths. Recheck here so claim,
    // ticket issue and each I/O cannot rely on the tool handler's earlier read.
    if deployment::is_software(operation) {
        return deployment::require_software_tools(conn);
    }
    if matches!(origin, "builtin-tool" | "server-ai")
        && !crate::commands::ai_tools::tool_enabled(conn, tool_for_operation(operation)?)
    {
        return Err("相关服务器工具已停用，旧审批失效".into());
    }
    Ok(())
}

// Exact SQL is exercised by the SQLite cross-connection concurrency harness.
const DEPLOYMENT_CONSUMED_SQL:&str="SELECT EXISTS(SELECT 1 FROM server_deployment_approval_dispatch WHERE planId=?1)
 OR EXISTS(SELECT 1 FROM tool_approval WHERE json_valid(operationJson)
 AND json_extract(operationJson,'$.manifest.spec.kind')='software-deployment'
 AND json_extract(operationJson,'$.planId')=?1 AND (status='executing' OR executorEpoch IS NOT NULL OR startedAt IS NOT NULL OR dispatchedAt IS NOT NULL))";
const DEPLOYMENT_EXPIRE_SQL:&str="UPDATE tool_approval SET status='expired',decision='expired',decidedAt=?1,completedAt=?1
 WHERE status='pending' AND createdAt<=?2 AND projectId=?3 AND sessionId=?4 AND hostId=?5
 AND json_valid(operationJson) AND json_extract(operationJson,'$.manifest.spec.kind')='software-deployment'
 AND json_extract(operationJson,'$.planId')=?6";
const DEPLOYMENT_PENDING_INSERT_SQL:&str="INSERT INTO tool_approval
 (id,hostId,command,risk,status,origin,createdAt,targetJson,targetHash,commandHash,decision,operationJson,projectId,sessionId)
 VALUES(?1,?2,?3,'high','pending',?4,?5,?6,?7,?8,NULL,?9,?10,?11) ON CONFLICT DO NOTHING";
const DEPLOYMENT_PENDING_SELECT_SQL: &str = "SELECT id FROM tool_approval WHERE status='pending'
 AND projectId=?1 AND sessionId=?2 AND hostId=?3 AND json_valid(operationJson)
 AND json_extract(operationJson,'$.manifest.spec.kind')='software-deployment'
 AND json_extract(operationJson,'$.planId')=?4 AND json_extract(operationJson,'$.manifestHash')=?5
 AND targetHash=?6 AND operationJson=?7 AND commandHash=?8";

// Trusted in-process adapters only. The persisted origin label still serves
// the existing approval queue; it never grants software approval authority.
enum SoftwareOrigin<'a> {
    Ai(&'a crate::commands::ai_tools::ToolContext),
    Gui(&'a super::deployment::gui::LeaseFence),
}

fn require_ai_approval_enabled(conn: &Connection) -> Result<(), String> {
    let value: Option<Option<String>> = conn
        .query_row(
            "SELECT value FROM setting_default WHERE scope='global' AND key='aiTools.enabled'",
            [],
            |row| row.get(0),
        )
        .optional()
        .map_err(|_| "deployment_ai_gate_unavailable")?;
    if !crate::commands::dispatch::ai_tools_enabled_from_setting(value.flatten()) {
        return Err("tool_disabled".into());
    }
    Ok(())
}

fn create_with_scope(
    conn: &Connection,
    host_id: &str,
    command: &str,
    origin: &str,
    scope: Option<(Option<&str>, &str)>,
    now: i64,
) -> Result<String, String> {
    if command.trim_start().starts_with("nestcraft-software") {
        return Err("deployment_typed_approval_required".into());
    }
    insert_pending(conn, host_id, command, origin, scope, None, None, now)
}

fn insert_pending(
    conn: &Connection,
    host_id: &str,
    command: &str,
    origin: &str,
    scope: Option<(Option<&str>, &str)>,
    software: Option<SoftwareOrigin<'_>>,
    source: Option<(&str, &str)>,
    now: i64,
) -> Result<String, String> {
    migrate(conn)?;
    if command.trim().is_empty() || command.len() > 64 * 1024 || command.contains('\0') {
        return Err("命令不能为空、含NUL或超过64KiB".into());
    }
    let tx = rusqlite::Transaction::new_unchecked(conn, rusqlite::TransactionBehavior::Immediate)
        .map_err(|e| e.to_string())?;
    let (project_id, session_id) = scope
        .map(|(project, session)| (project, Some(session)))
        .unwrap_or_default();
    if let Some((turn_id, tool_id)) = source {
        if session_id.is_none()
            || software.is_some()
            || !waiter::valid_id(turn_id)
            || !waiter::valid_id(tool_id)
        {
            return Err("会话审批来源不完整".into());
        }
    }
    if matches!(&software, Some(SoftwareOrigin::Ai(_)))
        || software.is_none() && matches!(origin, "builtin-tool" | "server-ai")
    {
        require_ai_approval_enabled(&tx)?;
    }
    if let Some(session) = session_id {
        validate_scope(&tx, project_id, session, Some(host_id))?;
    }
    // Under the same write lock as the deduplication and insert. No target or
    // frozen plan is read before the current authority has been checked.
    if let Some(source) = &software {
        let project = project_id.ok_or("deployment_project_missing")?;
        let session = session_id.ok_or("deployment_session_missing")?;
        match source {
            SoftwareOrigin::Ai(ctx) => {
                if ctx.execution_feature_id.is_some() {
                    return Err("deployment_scope_denied".into());
                }
            }
            SoftwareOrigin::Gui(lease) => {
                super::deployment::gui::check_lease_scope(&tx, lease, project, session, host_id)?
            }
        }
        let feature: Option<String> = tx
            .query_row(
                "SELECT featureId FROM session WHERE id=?1",
                [session],
                |row| row.get(0),
            )
            .map_err(|_| "deployment_scope_denied")?;
        if feature.is_some() {
            return Err("deployment_scope_denied".into());
        }
        deployment::require_software_scope(&tx, project, session, host_id)?;
    }
    let target = freeze_target(&tx, host_id)?;
    let operation = managed_operation(&tx, host_id, command, &target)?;
    if source.is_some() && operation.is_some() {
        return Err("会话命令审批不接受受管计划".into());
    }
    // A legacy managed plan must not acquire authority via a nested spec.kind.
    if deployment::is_software(operation.as_ref()) != software.is_some() {
        return Err("deployment_typed_approval_required".into());
    }
    check_tool_enabled(&tx, origin, operation.as_ref())?;
    if let (Some(operation), Some(_)) = (&operation, session_id) {
        if project_id.is_none() || operation["manifest"]["projectId"].as_str() != project_id {
            return Err("受管计划不属于当前项目".into());
        }
    }
    if deployment::is_software(operation.as_ref()) {
        if project_id.is_none() || session_id.is_none() {
            return Err("部署审批需要可信项目及会话绑定".into());
        }
        if operation
            .as_ref()
            .and_then(|v| v["manifest"]["sessionId"].as_str())
            != session_id
            || operation
                .as_ref()
                .and_then(|v| v["manifest"]["hostId"].as_str())
                != Some(host_id)
        {
            return Err("deployment_scope_denied".into());
        }
        let op = operation.as_ref().ok_or("deployment_operation_missing")?;
        let valid:bool=tx.query_row("SELECT EXISTS(SELECT 1 FROM server_managed_plan WHERE id=?1 AND projectId=?2 AND hostId=?3 AND manifestHash=?4 AND status='prepared')",
            params![op["planId"].as_str(),project_id,host_id,op["manifestHash"].as_str()],|r|r.get(0)).map_err(|e|e.to_string())?;
        if !valid {
            return Err("deployment_plan_scope_or_status_mismatch".into());
        }
    }
    let target_json = serde_json::to_string(&target).map_err(|e| e.to_string())?;
    let target_hash = canonical_hash(&target);
    let command_hash = sha256(command.as_bytes());
    let id = crate::models::new_id("appr");
    if deployment::is_software(operation.as_ref()) {
        let op = operation.as_ref().ok_or("deployment_operation_missing")?;
        let operation_json = op.to_string();
        let plan = op["planId"].as_str().ok_or("deployment_plan_missing")?;
        // The same plan cannot obtain another request once a claimant exists or
        // any dispatch gate has been consumed, including unknown outcomes.
        let consumed: bool = tx
            .query_row(DEPLOYMENT_CONSUMED_SQL, [plan], |r| r.get(0))
            .map_err(|e| e.to_string())?;
        if consumed {
            return Err("deployment_already_claimed_or_dispatched".into());
        }
        tx.execute(
            DEPLOYMENT_EXPIRE_SQL,
            params![
                now,
                now - APPROVAL_TTL_MS,
                project_id,
                session_id,
                host_id,
                plan
            ],
        )
        .map_err(|e| e.to_string())?;
        tx.execute(
            DEPLOYMENT_PENDING_INSERT_SQL,
            params![
                id,
                host_id,
                command,
                origin,
                now,
                target_json,
                target_hash,
                command_hash,
                operation_json,
                project_id,
                session_id
            ],
        )
        .map_err(|e| e.to_string())?;
        let original: String = tx
            .query_row(
                DEPLOYMENT_PENDING_SELECT_SQL,
                params![
                    project_id,
                    session_id,
                    host_id,
                    plan,
                    op["manifestHash"].as_str(),
                    target_hash,
                    operation_json,
                    command_hash
                ],
                |r| r.get(0),
            )
            .map_err(|_| "deployment_pending_conflict".to_string())?;
        tx.commit().map_err(|e| e.to_string())?;
        return Ok(original);
    }
    let (source_turn_id, source_tool_id) = source
        .map(|(turn, tool)| (Some(turn), Some(tool)))
        .unwrap_or_default();
    tx.execute(
        "INSERT INTO tool_approval (id,hostId,command,risk,status,origin,createdAt,targetJson,targetHash,commandHash,decision,operationJson,projectId,sessionId,sourceTurnId,sourceToolCallId)
         VALUES (?1,?2,?3,'high','pending',?4,?5,?6,?7,?8,NULL,?9,?10,?11,?12,?13)",
        params![id, host_id, command, origin, now, target_json, target_hash, command_hash,
            operation.map(|v|v.to_string()),project_id,session_id,source_turn_id,source_tool_id],
    ).map_err(|e| e.to_string())?;
    tx.commit().map_err(|e| e.to_string())?;
    Ok(id)
}

pub fn create_global(host_id: &str, command: &str, origin: &str) -> Result<String, String> {
    let guard = crate::db::conn()?;
    let conn = guard.as_ref().ok_or("db not initialized")?;
    create(conn, host_id, command, origin, crate::models::now_ms())
}

pub(crate) fn create_scoped_global(
    host_id: &str,
    command: &str,
    project_id: Option<&str>,
    session_id: &str,
) -> Result<String, String> {
    let guard = crate::db::conn()?;
    let conn = guard.as_ref().ok_or("db not initialized")?;
    create_with_scope(
        conn,
        host_id,
        command,
        "builtin-tool",
        Some((project_id, session_id)),
        crate::models::now_ms(),
    )
}

pub(crate) fn create_chat_scoped(
    conn: &Connection,
    host_id: &str,
    command: &str,
    project_id: Option<&str>,
    session_id: &str,
    turn_id: &str,
    tool_id: &str,
    now: i64,
) -> Result<String, String> {
    let normalized = command.trim_start();
    if normalized.starts_with("nestcraft-software") || normalized.starts_with("nestcraft-managed:")
    {
        return Err("会话命令审批不接受受管计划标识".into());
    }
    insert_pending(
        conn,
        host_id,
        command,
        "builtin-tool",
        Some((project_id, session_id)),
        None,
        Some((turn_id, tool_id)),
        now,
    )
}

/// FEAT023 passes the host-owned context, never fields from tool arguments.
/// Ok is the committed pending receipt. Later authorization changes cannot turn
/// it into an error indicating that no approval was submitted.
pub(crate) fn request_software_deployment_approval_scoped(
    conn: &Connection,
    host_id: &str,
    plan_id: &str,
    manifest_hash: &str,
    ctx: &crate::commands::ai_tools::ToolContext,
) -> Result<String, String> {
    let project = ctx
        .project_id
        .as_deref()
        .ok_or("deployment_project_missing")?;
    let session = ctx
        .session_id
        .as_deref()
        .ok_or("deployment_session_missing")?;
    request_software_approval(
        conn,
        host_id,
        plan_id,
        manifest_hash,
        (project, session),
        SoftwareOrigin::Ai(ctx),
        crate::models::now_ms(),
    )
}

/// Only the FEAT016 GUI bridge calls this, with the lease and scope taken from
/// the same BoundDeployment. The lease is minted by the host, never by IPC JSON.
pub(crate) fn request_software_deployment_approval_gui(
    conn: &Connection,
    host_id: &str,
    plan_id: &str,
    manifest_hash: &str,
    project_id: &str,
    session_id: &str,
    lease: &super::deployment::gui::LeaseFence,
) -> Result<String, String> {
    request_software_approval(
        conn,
        host_id,
        plan_id,
        manifest_hash,
        (project_id, session_id),
        SoftwareOrigin::Gui(lease),
        crate::models::now_ms(),
    )
}

fn request_software_approval(
    conn: &Connection,
    host_id: &str,
    plan_id: &str,
    manifest_hash: &str,
    (project, session): (&str, &str),
    source: SoftwareOrigin<'_>,
    now: i64,
) -> Result<String, String> {
    if [host_id, plan_id, project, session]
        .iter()
        .any(|s| s.trim().is_empty() || s.len() > 128 || s.chars().any(char::is_control))
        || plan_id.contains(':')
        || manifest_hash.len() != 64
        || !manifest_hash
            .bytes()
            .all(|b| b.is_ascii_digit() || (b'a'..=b'f').contains(&b))
    {
        return Err("deployment_request_identity_invalid".into());
    }
    let marker = format!("nestcraft-software:{plan_id}:{manifest_hash}");
    insert_pending(
        conn,
        host_id,
        &marker,
        "builtin-tool",
        Some((Some(project), session)),
        Some(source),
        None,
        now,
    )
}

/// Read the original recorded decision without migrating, refreshing TTL,
/// applying policy transitions, allocating a job or connecting. Intended for
/// trusted callers reconciling a known request ID, not as a new MCP tool.
pub(crate) fn read_software_approval_scoped(
    conn: &Connection,
    request_id: &str,
    project_id: &str,
    session_id: &str,
) -> Result<Value, String> {
    let recorded: Option<(String, Option<String>)> = conn.query_row(
        "SELECT a.status,a.decision FROM tool_approval a
         JOIN session s ON s.id=a.sessionId AND s.projectId=a.projectId
         JOIN project p ON p.id=s.projectId
         WHERE a.id=?1 AND a.projectId=?2 AND a.sessionId=?3
           AND s.sessionRole='ordinary' AND s.featureId IS NULL
           AND (s.serverId IS NULL OR s.serverId=a.hostId)
           AND (CASE WHEN json_valid(a.operationJson) THEN json_extract(a.operationJson,'$.manifest.spec.kind') END)='software-deployment'",
        params![request_id, project_id, session_id], |row| Ok((row.get(0)?, row.get(1)?)),
    ).optional().map_err(|_| "deployment_approval_read_unavailable")?;
    Ok(match recorded {
        Some((status, decision)) => {
            json!({"requestId":request_id,"status":status,"decision":decision})
        }
        None => json!({"requestId":request_id,"status":"missing"}),
    })
}

/// Unconditionally invalidates this still-pending request. Terminal and executing rows
/// cannot be rewritten into a new command or reset to pending.
pub fn cancel(conn: &Connection, request_id: &str, reason: &str, now: i64) -> Result<bool, String> {
    migrate(conn)?;
    let changed = conn.execute(
        "UPDATE tool_approval SET status='cancelled', decision='cancelled', decidedAt=?2, completedAt=?2, note=?3
         WHERE id=?1 AND status='pending'",
        params![request_id, now, json!({"state":"cancelled","reason":reason}).to_string()],
    ).map_err(|e| e.to_string())?;
    Ok(changed == 1)
}

pub fn reject(conn: &Connection, request_id: &str, now: i64) -> Result<bool, String> {
    migrate(conn)?;
    let changed = conn.execute(
        "UPDATE tool_approval SET status='rejected', decision='rejected', decidedAt=?2, completedAt=?2,
           note=?3 WHERE id=?1 AND status='pending'",
        params![request_id, now, json!({"state":"rejected","message":"用户拒绝执行"}).to_string()],
    ).map_err(|e| e.to_string())?;
    Ok(changed == 1)
}

fn expire_pending(conn: &Connection, now: i64) -> Result<(), String> {
    let cutoff = now - APPROVAL_TTL_MS;
    if let Ok(mut stmt) = conn.prepare_cached(
        "SELECT
           EXISTS(SELECT 1 FROM tool_approval WHERE (status='pending' AND createdAt<=?2) OR (status='executing' AND deadlineAt<=?1))
           OR EXISTS(SELECT 1 FROM server_deployment_approval_dispatch d
                     WHERE (d.phase IN ('claimed','reserved') AND (d.deadlineAt<=?1 OR NOT EXISTS(
                              SELECT 1 FROM tool_approval a WHERE a.id=d.approvalId AND a.status='executing' AND a.executorEpoch=d.executorEpoch)))
                        OR (d.phase='unknown' AND EXISTS(
                              SELECT 1 FROM tool_approval a WHERE a.id=d.approvalId AND a.status='executing')))",
    ) {
        if let Ok(false) = stmt.query_row(params![now, cutoff], |r| r.get::<_, bool>(0)) {
            return Ok(());
        }
    }
    deployment::recover_expired(conn, now)?;
    conn.execute(
        "UPDATE tool_approval SET status='expired', decision='expired', decidedAt=?1, completedAt=?1,
           note=?2 WHERE status='pending' AND createdAt<=?3",
        params![now, json!({"state":"expired","message":"审批已过期，请重新申请"}).to_string(), cutoff],
    ).map_err(|e| e.to_string())?;
    // A process can die after the remote side effect began. Never make the command retryable.
    conn.execute(
        "UPDATE tool_approval SET status='unknown', completedAt=?1, note=?2
         WHERE status='executing' AND deadlineAt<=?1",
        params![now, json!({"state":"unknown","message":"执行期间失去进程状态，结果未知；为避免重复副作用不能重试此申请"}).to_string()],
    ).map_err(|e| e.to_string())?;
    Ok(())
}

pub fn pending(conn: &Connection) -> Result<Vec<Value>, String> {
    migrate(conn)?;
    let now = crate::models::now_ms();
    expire_pending(conn, now)?;
    let mut stmt = conn.prepare(&format!(
        "SELECT id,hostId,command,risk,createdAt,targetJson,operationJson,status,{CHAT_APPROVAL_ROUTE} FROM tool_approval AS a
         WHERE origin IN ('builtin-tool','server-ai') AND (status='pending' OR
          (CASE WHEN json_valid(operationJson) THEN json_extract(operationJson,'$.manifest.spec.kind') END)='software-deployment')
         ORDER BY CASE WHEN status IN ('pending','executing') THEN 0 ELSE 1 END,createdAt DESC LIMIT 20",
    )).map_err(|e| e.to_string())?;
    let rows = stmt
        .query_map([], |r| {
            let mut target = r
                .get::<_, Option<String>>(5)?
                .and_then(|v| serde_json::from_str::<Value>(&v).ok());
            if let Some(object) = target.as_mut().and_then(Value::as_object_mut) {
                object.remove("credentialRevision");
                object.remove("operationEpoch");
            }
            let operation = r
                .get::<_, Option<String>>(6)?
                .and_then(|v| serde_json::from_str::<Value>(&v).ok());
            Ok(json!({
                "id": r.get::<_, String>(0)?, "hostId": r.get::<_, String>(1)?,
                "command": r.get::<_, String>(2)?, "risk": r.get::<_, String>(3)?,
                "createdAt": r.get::<_, i64>(4)?,
                "target": target, "operation":operation, "status":r.get::<_,String>(7)?,
                "approvalRoute": if r.get::<_,bool>(8)? { "chat" } else { "operations" }
            }))
        })
        .map_err(|e| e.to_string())?;
    let mut values = rows
        .collect::<Result<Vec<_>, _>>()
        .map_err(|e| e.to_string())?;
    for value in &mut values {
        if deployment::is_software(value.get("operation").filter(|v| !v.is_null())) {
            let id = value["id"].as_str().ok_or("审批id无效")?.to_string();
            if let Some(view) = deployment::view(conn, &id)? {
                value["deployment"] = view;
            }
            if let Some(target) = value["operation"]["manifest"]["target"].as_object_mut() {
                target.remove("credentialRevision");
                target.remove("operationEpoch");
            }
        }
    }
    Ok(values)
}

pub fn claim_and_freeze(
    conn: &Connection,
    request_id: &str,
    now: i64,
    epoch: &str,
) -> Result<FrozenRequest, String> {
    migrate(conn)?;
    expire_pending(conn, now)?;
    let tx = conn.unchecked_transaction().map_err(|e| e.to_string())?;
    let conn = &tx;
    let result = (|| -> Result<FrozenRequest, String> {
        let frozen = match load_pending(conn, request_id).and_then(|frozen| {
            validate_request_scope(conn, request_id)?;
            Ok(frozen)
        }) {
            Ok(frozen) => frozen,
            Err(error) => {
                conn.execute("UPDATE tool_approval SET status='invalidated', completedAt=?2, note=?3 WHERE id=?1 AND status='pending'",
                params![request_id, now, json!({"message":error,"executed":false}).to_string()]).map_err(|e| e.to_string())?;
                return Err(error);
            }
        };
        if deployment::is_software(frozen.operation.as_ref()) {
            if let Err(error) = require_software_claim_scope(conn, request_id) {
                conn.execute("UPDATE tool_approval SET status='invalidated',completedAt=?2,note=?3 WHERE id=?1 AND status='pending'",
                    params![request_id,now,json!({"message":"部署授权已失效，原申请不能恢复","executed":false}).to_string()]).map_err(|e|e.to_string())?;
                return Err(error);
            }
        }
        let origin: String = conn
            .query_row(
                "SELECT origin FROM tool_approval WHERE id=?1",
                [request_id],
                |r| r.get(0),
            )
            .map_err(|e| e.to_string())?;
        if let Err(error) = check_tool_enabled(conn, &origin, frozen.operation.as_ref()) {
            conn.execute("UPDATE tool_approval SET status='invalidated', completedAt=?2, note=?3 WHERE id=?1 AND status='pending'",
            params![request_id, now, json!({"message":"服务器命令工具已停用，请重新申请"}).to_string()]).map_err(|e| e.to_string())?;
            return Err(error);
        }
        let current = match freeze_target(conn, &frozen.host_id) {
            Ok(target) => target,
            Err(error) => {
                conn.execute("UPDATE tool_approval SET status='invalidated', completedAt=?2, note=?3 WHERE id=?1 AND status='pending'",
                params![request_id, now, json!({"message":"主机或信任/凭据不可用，旧审批失效"}).to_string()]).map_err(|e| e.to_string())?;
                return Err(error);
            }
        };
        let current_hash = canonical_hash(&current);
        if current_hash != frozen.target_hash {
            let _ = conn.execute(
            "UPDATE tool_approval SET status='invalidated', decision='approved', decidedAt=?2, completedAt=?2,
             note=?3 WHERE id=?1 AND status='pending'",
            params![request_id, now, json!({"state":"invalidated","message":"主机或凭据已变化；请重新申请"}).to_string()],
        );
            return Err("主机目标、信任或凭据已变化，旧审批失效；请重新申请".into());
        }
        let changed = conn.execute(
        "UPDATE tool_approval SET status='executing', decision='approved', decidedAt=?2, startedAt=?2,
           executorEpoch=?3, deadlineAt=?4, note=?5
         WHERE id=?1 AND status='pending' AND targetHash=?6 AND commandHash=?7 AND createdAt>?8",
        params![request_id, now, epoch, now + EXECUTION_DEADLINE_MS,
            json!({"state":"executing","message":"批准已记录，远程结果尚未返回"}).to_string(),
            frozen.target_hash, frozen.command_hash, now - APPROVAL_TTL_MS],
    ).map_err(|e| e.to_string())?;
        if changed != 1 {
            return Err("审批已过期或已被其他操作处理，未重复执行".into());
        }
        Ok(frozen)
    })();
    tx.commit().map_err(|e| e.to_string())?;
    result
}

pub(crate) fn recheck_claim(
    request_id: &str,
    epoch: &str,
    target_hash: &str,
) -> Result<(), String> {
    let guard = crate::db::conn()?;
    let conn = guard.as_ref().ok_or("db not initialized")?;
    recheck_claim_conn(conn, request_id, epoch, target_hash)
}

fn recheck_claim_conn(
    conn: &Connection,
    request_id: &str,
    epoch: &str,
    target_hash: &str,
) -> Result<(), String> {
    recheck_claim_conn_at(
        conn,
        request_id,
        epoch,
        target_hash,
        crate::models::now_ms(),
    )
}
fn recheck_claim_conn_at(
    conn: &Connection,
    request_id: &str,
    epoch: &str,
    target_hash: &str,
    now: i64,
) -> Result<(), String> {
    let row: Option<(String, String, String, i64, String,Option<String>)> = conn.query_row(
        "SELECT hostId,status,origin,deadlineAt,targetHash,operationJson FROM tool_approval WHERE id=?1 AND executorEpoch=?2",
        params![request_id, epoch], |r| Ok((r.get(0)?,r.get(1)?,r.get(2)?,r.get(3)?,r.get(4)?,r.get(5)?)),
    ).optional().map_err(|e| e.to_string())?;
    let Some((host_id, status, origin, deadline, stored_hash, operation)) = row else {
        return Err("审批执行权已失效".into());
    };
    if status != "executing" || deadline <= now || stored_hash != target_hash {
        return Err("审批执行权已失效，未发出命令".into());
    }
    validate_request_scope(conn, request_id)?;
    let operation = operation
        .map(|text| {
            serde_json::from_str::<Value>(&text).map_err(|_| "冻结计划操作类型无效".to_string())
        })
        .transpose()?;
    check_tool_enabled(conn, &origin, operation.as_ref())?;
    if deployment::is_software(operation.as_ref()) {
        require_software_claim_scope(conn, request_id)?;
    }
    if canonical_hash(&freeze_target(conn, &host_id)?) != target_hash {
        return Err("主机目标、信任或凭据变化，未发出命令".into());
    }
    Ok(())
}

/// Last trusted gate before handing a possibly mutating operation to the remote transport.
/// A subsequent disconnect keeps an unknown fact instead of permitting this request to replay.
pub(crate) fn mark_dispatch(
    request_id: &str,
    epoch: &str,
    target_hash: &str,
) -> Result<(), String> {
    let guard = crate::db::conn()?;
    let conn = guard.as_ref().ok_or("db not initialized")?;
    mark_dispatch_conn(conn, request_id, epoch, target_hash)
}

fn mark_dispatch_conn(
    conn: &Connection,
    request_id: &str,
    epoch: &str,
    target_hash: &str,
) -> Result<(), String> {
    let tx = rusqlite::Transaction::new_unchecked(conn, rusqlite::TransactionBehavior::Immediate)
        .map_err(|e| e.to_string())?;
    recheck_claim_conn(&tx, request_id, epoch, target_hash)?;
    // 同一 conn 当前处于上面的写事务；闭包消费 tx，使取消守卫覆盖 COMMIT。
    waiter::with_live(conn, request_id, || {
        if tx.execute("UPDATE tool_approval SET dispatchedAt=?3 WHERE id=?1 AND executorEpoch=?2 AND status='executing' AND dispatchedAt IS NULL",
            params![request_id,epoch,crate::models::now_ms()]).map_err(|e|e.to_string())?!=1 {
            return Err("审批已发出或执行权失效，未重复发送".into());
        }
        tx.commit().map_err(|e| e.to_string())
    })
}

pub fn finish(
    conn: &Connection,
    request_id: &str,
    epoch: &str,
    outcome: Value,
    state: &str,
    now: i64,
) -> Result<(), String> {
    let operation: Option<String> = conn
        .query_row(
            "SELECT operationJson FROM tool_approval WHERE id=?1",
            [request_id],
            |r| r.get(0),
        )
        .map_err(|e| e.to_string())?;
    if operation
        .as_ref()
        .and_then(|s| serde_json::from_str::<Value>(s).ok())
        .as_ref()
        .is_some_and(|v| deployment::is_software(Some(v)))
    {
        let dispatched: Option<i64> = conn
            .query_row(
                "SELECT dispatchedAt FROM tool_approval WHERE id=?1",
                [request_id],
                |r| r.get(0),
            )
            .map_err(|e| e.to_string())?;
        if state != "failed" || dispatched.is_some() {
            return Err("部署必须通过独立派发账本结算，不能按退出码结算".into());
        }
    }
    if !matches!(state, "succeeded" | "failed" | "unknown") {
        return Err("无效的审批执行终态".into());
    }
    let note = json!({"state":state,"result":outcome}).to_string();
    let changed = conn
        .execute(
            "UPDATE tool_approval SET status=?3, completedAt=?4, note=?5
         WHERE id=?1 AND executorEpoch=?2 AND status='executing'",
            params![request_id, epoch, state, now, note],
        )
        .map_err(|e| e.to_string())?;
    if changed != 1 {
        return Err("审批执行权已失效；结果不会覆盖新状态".into());
    }
    Ok(())
}

pub fn read_status(conn: &Connection, request_id: &str) -> Result<String, String> {
    migrate(conn)?;
    expire_pending(conn, crate::models::now_ms())?;
    conn.query_row(
        "SELECT status FROM tool_approval WHERE id=?1",
        [request_id],
        |r| r.get(0),
    )
    .optional()
    .map_err(|e| e.to_string())
    .map(|v| v.unwrap_or_else(|| "missing".into()))
}

pub fn read_note(conn: &Connection, request_id: &str) -> Result<Option<String>, String> {
    conn.query_row(
        "SELECT note FROM tool_approval WHERE id=?1",
        [request_id],
        |r| r.get(0),
    )
    .optional()
    .map_err(|e| e.to_string())
    .map(Option::flatten)
}

pub fn status_view(conn: &Connection, request_id: &str) -> Result<Value, String> {
    let status = read_status(conn, request_id)?;
    let decision: Option<String> = conn
        .query_row(
            "SELECT decision FROM tool_approval WHERE id=?1",
            [request_id],
            |r| r.get(0),
        )
        .optional()
        .map_err(|e| e.to_string())?
        .flatten();
    let result =
        read_note(conn, request_id)?.and_then(|note| serde_json::from_str::<Value>(&note).ok());
    let dispatched: Option<i64> = conn
        .query_row(
            "SELECT dispatchedAt FROM tool_approval WHERE id=?1",
            [request_id],
            |row| row.get(0),
        )
        .optional()
        .map_err(|error| error.to_string())?
        .flatten();
    let executed = match status.as_str() {
        "unknown" | "approved" | "dispatched" => Value::Null,
        "executing" if dispatched.is_some() => Value::Null,
        "succeeded" => json!(true),
        "failed"
            if result
                .as_ref()
                .is_some_and(|v| v["result"]["exitCode"].is_number()) =>
        {
            json!(true)
        }
        _ => json!(false),
    };
    Ok(
        json!({"requestId":request_id,"status":status,"decision":decision,"executed":executed,"result":result,
          "deployment":deployment::view(conn,request_id)?}),
    )
}

pub(crate) fn status_view_scoped(
    conn: &Connection,
    request_id: &str,
    project_id: Option<&str>,
    session_id: &str,
) -> Result<Value, String> {
    migrate(conn)?;
    validate_scope(conn, project_id, session_id, None)?;
    let host: Option<String> = conn
        .query_row(
            "SELECT hostId FROM tool_approval WHERE id=?1 AND sessionId=?2 AND projectId IS ?3",
            params![request_id, session_id, project_id],
            |r| r.get(0),
        )
        .optional()
        .map_err(|e| e.to_string())?;
    let Some(host) = host else {
        return Ok(json!({"requestId":request_id,"status":"missing"}));
    };
    if validate_scope(conn, project_id, session_id, Some(&host)).is_err() {
        return Ok(json!({"requestId":request_id,"status":"missing"}));
    }
    status_view(conn, request_id)
}

#[cfg(test)]
mod tests {
    use super::*;

    pub(super) fn fixture() -> Connection {
        let conn = Connection::open_in_memory().unwrap();
        conn.execute_batch(
            "CREATE TABLE session(id TEXT PRIMARY KEY,projectId TEXT,serverId TEXT,permissionMode TEXT,sessionRole TEXT NOT NULL DEFAULT 'ordinary');
             CREATE TABLE setting_default(scope TEXT,key TEXT,value TEXT,PRIMARY KEY(scope,key));
             CREATE TABLE server_host(id TEXT PRIMARY KEY,name TEXT,host TEXT,port INTEGER,username TEXT,authType TEXT);
             CREATE TABLE tool_approval(id TEXT PRIMARY KEY,hostId TEXT NOT NULL,command TEXT NOT NULL,risk TEXT NOT NULL DEFAULT 'high',
              status TEXT NOT NULL DEFAULT 'pending',origin TEXT NOT NULL DEFAULT 'builtin-tool',createdAt INTEGER NOT NULL,decidedAt INTEGER,note TEXT);
             CREATE TABLE ssh_host_trust(targetKey TEXT PRIMARY KEY, host TEXT NOT NULL, port INTEGER NOT NULL,
              username TEXT NOT NULL, fingerprint TEXT NOT NULL, trustedAt INTEGER NOT NULL, revision TEXT NOT NULL);
             INSERT INTO server_host VALUES('h','host','127.0.0.1',2222,'tester','none');
             INSERT INTO ssh_host_trust VALUES('[\"127.0.0.1\",2222,\"tester\"]','127.0.0.1',2222,'tester',
              'SHA256:aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa',1,'trust-r1');"
        ).unwrap();
        conn
    }

    #[test]
    fn migration_is_additive_and_idempotent() {
        let conn = fixture();
        migrate(&conn).unwrap();
        migrate(&conn).unwrap();
        assert_eq!(
            conn.query_row(
                "SELECT count(*) FROM pragma_table_info('tool_approval') WHERE name='targetHash'",
                [],
                |r| r.get::<_, i64>(0)
            )
            .unwrap(),
            1
        );
    }

    #[test]
    fn concurrent_or_replayed_claim_can_only_be_won_once() {
        let conn = fixture();
        let now = crate::models::now_ms();
        let id = create(&conn, "h", "systemctl restart app", "test", now).unwrap();
        claim_and_freeze(&conn, &id, now + 1, "epoch-a").unwrap();
        assert!(claim_and_freeze(&conn, &id, now + 2, "epoch-b").is_err());
        assert_eq!(read_status(&conn, &id).unwrap(), "executing");
        assert!(finish(
            &conn,
            &id,
            "epoch-b",
            json!({"exitCode":0}),
            "succeeded",
            now + 3
        )
        .is_err());
        finish(
            &conn,
            &id,
            "epoch-a",
            json!({"exitCode":0}),
            "succeeded",
            now + 3,
        )
        .unwrap();
        assert_eq!(read_status(&conn, &id).unwrap(), "succeeded");
        assert!(claim_and_freeze(&conn, &id, now + 4, "epoch-c").is_err());
    }

    #[test]
    fn host_or_command_changes_invalidate_and_terminal_outcomes_are_distinct() {
        let conn = fixture();
        let now = crate::models::now_ms();
        let id = create(&conn, "h", "echo test", "test", now).unwrap();
        conn.execute("UPDATE server_host SET host='127.0.0.2' WHERE id='h'", [])
            .unwrap();
        assert!(claim_and_freeze(&conn, &id, now + 1, "epoch").is_err());
        assert_eq!(read_status(&conn, &id).unwrap(), "invalidated");
        conn.execute("UPDATE server_host SET host='127.0.0.1' WHERE id='h'", [])
            .unwrap();

        let failed = create(&conn, "h", "false", "test", now + 2).unwrap();
        claim_and_freeze(&conn, &failed, now + 3, "epoch-f").unwrap();
        finish(
            &conn,
            &failed,
            "epoch-f",
            json!({"exitCode":2}),
            "failed",
            now + 4,
        )
        .unwrap();
        assert_eq!(read_status(&conn, &failed).unwrap(), "failed");

        let unknown = create(&conn, "h", "reboot", "test", now + 5).unwrap();
        claim_and_freeze(&conn, &unknown, now + 6, "epoch-u").unwrap();
        finish(
            &conn,
            &unknown,
            "epoch-u",
            json!({"message":"channel closed"}),
            "unknown",
            now + 7,
        )
        .unwrap();
        assert_eq!(read_status(&conn, &unknown).unwrap(), "unknown");
        assert!(claim_and_freeze(&conn, &unknown, now + 8, "epoch-r").is_err());
    }

    #[test]
    fn reject_expire_and_stale_execution_never_return_to_pending() {
        let conn = fixture();
        let now = crate::models::now_ms();
        let rejected = create(&conn, "h", "reboot", "test", now).unwrap();
        assert!(reject(&conn, &rejected, now + 1).unwrap());
        assert_eq!(read_status(&conn, &rejected).unwrap(), "rejected");

        let expired = create(&conn, "h", "reboot", "test", now - APPROVAL_TTL_MS - 1).unwrap();
        assert!(claim_and_freeze(&conn, &expired, now, "epoch").is_err());
        assert_eq!(read_status(&conn, &expired).unwrap(), "expired");

        let stale = create(&conn, "h", "reboot", "test", now).unwrap();
        claim_and_freeze(&conn, &stale, now + 1, "dead-executor").unwrap();
        expire_pending(&conn, now + EXECUTION_DEADLINE_MS + 2).unwrap();
        assert_eq!(read_status(&conn, &stale).unwrap(), "unknown");
    }

    #[test]
    fn disconnect_invalidates_claim_before_dispatch_and_keeps_dispatched_unknown() {
        let conn = fixture();
        let now = crate::models::now_ms();
        let first = create(&conn, "h", "touch /tmp/demo", "test", now).unwrap();
        let claim = claim_and_freeze(&conn, &first, now + 1, "before").unwrap();
        invalidate_host_pending(&conn, "h", "用户断开", now + 2).unwrap();
        assert_eq!(read_status(&conn, &first).unwrap(), "invalidated");
        assert!(mark_dispatch_conn(&conn, &first, "before", &claim.target_hash).is_err());

        let second = create(&conn, "h", "touch /tmp/demo", "test", now + 3).unwrap();
        let claim = claim_and_freeze(&conn, &second, now + 4, "after").unwrap();
        mark_dispatch_conn(&conn, &second, "after", &claim.target_hash).unwrap();
        assert!(mark_dispatch_conn(&conn, &second, "after", &claim.target_hash).is_err());
        invalidate_host_pending(&conn, "h", "用户断开", now + 5).unwrap();
        assert_eq!(read_status(&conn, &second).unwrap(), "unknown");
        assert!(finish(
            &conn,
            &second,
            "after",
            json!({"exitCode":0}),
            "succeeded",
            now + 6
        )
        .is_err());
        assert_eq!(
            status_view(&conn, &second).unwrap()["executed"],
            Value::Null
        );
    }

    #[test]
    fn managed_marker_freezes_reviewable_manifest_and_rejects_tampering() {
        let conn = fixture();
        migrate(&conn).unwrap();
        let now = crate::models::now_ms();
        conn.execute_batch("CREATE TABLE server_managed_plan(id TEXT PRIMARY KEY,hostId TEXT,manifestJson TEXT,manifestHash TEXT,status TEXT);").unwrap();
        let mut target = freeze_target(&conn, "h").unwrap();
        target.as_object_mut().unwrap().remove("credentialRevision");
        target.as_object_mut().unwrap().remove("operationEpoch");
        target.as_object_mut().unwrap().remove("name");
        let manifest = json!({"kind":"upload","target":target,"localRelative":"dist/app.tar","remoteRoot":"/srv/demo","remoteRelative":"app.tar","sha256":"a".repeat(64)});
        let text = manifest.to_string();
        let hash = sha256(text.as_bytes());
        let marker = format!("nestcraft-managed:p1:{hash}");
        conn.execute(
            "INSERT INTO server_managed_plan VALUES('p1','h',?1,?2,'prepared')",
            params![text, hash],
        )
        .unwrap();
        let id = create(&conn, "h", &marker, "test", now).unwrap();
        let rows = pending(&conn).unwrap();
        assert!(!rows
            .iter()
            .any(|v| v["target"].get("credentialRevision").is_some()));
        let frozen = claim_and_freeze(&conn, &id, now + 1, "m1").unwrap();
        assert_eq!(
            frozen.operation.unwrap()["manifest"]["remoteRoot"],
            "/srv/demo"
        );
        let next = create(&conn, "h", &marker, "test", now + 2).unwrap();
        conn.execute(
            "UPDATE server_managed_plan SET manifestJson='{}' WHERE id='p1'",
            [],
        )
        .unwrap();
        assert!(claim_and_freeze(&conn, &next, now + 3, "m2").is_err());
        assert_eq!(read_status(&conn, &next).unwrap(), "invalidated");
        assert!(create(&conn, "h", "nestcraft-managed:unknown:bad", "test", now + 4).is_err());
    }

    #[test]
    fn simultaneous_database_claims_have_one_winner() {
        let root = std::env::temp_dir().join(crate::models::new_id("approval-cas"));
        std::fs::create_dir(&root).unwrap();
        let path = root.join("db.sqlite");
        let source = fixture();
        let conn = Connection::open(&path).unwrap();
        for name in ["session", "server_host", "tool_approval", "ssh_host_trust"] {
            let sql: String = source
                .query_row("SELECT sql FROM sqlite_master WHERE name=?1", [name], |r| {
                    r.get(0)
                })
                .unwrap();
            conn.execute_batch(&sql).unwrap();
        }
        conn.execute_batch("INSERT INTO server_host VALUES('h','host','127.0.0.1',2222,'tester','none');INSERT INTO ssh_host_trust VALUES('[\"127.0.0.1\",2222,\"tester\"]','127.0.0.1',2222,'tester','SHA256:aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa',1,'trust-r1');").unwrap();
        let now = crate::models::now_ms();
        let id = create(&conn, "h", "echo test", "test", now).unwrap();
        drop(conn);
        let gate = std::sync::Arc::new(std::sync::Barrier::new(2));
        let handles: Vec<_> = (0..2)
            .map(|i| {
                let path = path.clone();
                let id = id.clone();
                let gate = gate.clone();
                std::thread::spawn(move || {
                    let conn = Connection::open(path).unwrap();
                    conn.busy_timeout(std::time::Duration::from_secs(2))
                        .unwrap();
                    migrate(&conn).unwrap();
                    gate.wait();
                    claim_and_freeze(&conn, &id, now + 1, &format!("epoch-{i}")).is_ok()
                })
            })
            .collect();
        let count = handles
            .into_iter()
            .map(|h| h.join().unwrap())
            .filter(|v| *v)
            .count();
        assert_eq!(count, 1);
        std::fs::remove_file(path).unwrap();
        std::fs::remove_dir(root).unwrap();
    }

    #[test]
    fn approval_scope_isolated_and_rebinding_blocks_old_claim() {
        let conn = fixture();
        let now = crate::models::now_ms();
        conn.execute_batch("INSERT INTO session(id,projectId,serverId,permissionMode) VALUES('s1','p1',NULL,'limited'),('s2','p1',NULL,'limited'),('s3',NULL,'another-host','limited');").unwrap();
        let id = create_with_scope(
            &conn,
            "h",
            "echo test",
            "test",
            Some((Some("p1"), "s1")),
            now,
        )
        .unwrap();
        assert_eq!(
            status_view_scoped(&conn, &id, Some("p1"), "s1").unwrap()["status"],
            "pending"
        );
        assert_eq!(
            status_view_scoped(&conn, &id, Some("p1"), "s2").unwrap()["status"],
            "missing"
        );
        assert_eq!(
            status_view_scoped(&conn, &id, None, "s3").unwrap()["status"],
            "missing"
        );
        assert!(status_view_scoped(&conn, &id, Some("p2"), "s1").is_err());
        assert!(create_with_scope(
            &conn,
            "h",
            "echo test",
            "test",
            Some((Some("p2"), "s1")),
            now
        )
        .is_err());
        assert!(
            create_with_scope(&conn, "h", "echo test", "test", Some((None, "s3")), now).is_err()
        );
        conn.execute("UPDATE session SET projectId='p2' WHERE id='s1'", [])
            .unwrap();
        assert!(claim_and_freeze(&conn, &id, now + 1, "scope-off").is_err());
        assert_eq!(read_status(&conn, &id).unwrap(), "invalidated");
    }

    #[test]
    fn disable_invalidate_cannot_be_undone_by_reenable() {
        let conn = fixture();
        let now = crate::models::now_ms();
        conn.execute_batch("CREATE TABLE capability(kind TEXT,name TEXT,enabled INTEGER);INSERT INTO capability VALUES('tool','ssh-exec',1);").unwrap();
        let id = create(&conn, "h", "echo test", "builtin-tool", now).unwrap();
        let user = create(&conn, "h", "echo test", "gui-command", now).unwrap();
        let tx = conn.unchecked_transaction().unwrap();
        tx.execute("UPDATE capability SET enabled=0", []).unwrap();
        invalidate_tool_requests(&tx, "ssh-exec", now + 1).unwrap();
        tx.commit().unwrap();
        conn.execute("UPDATE capability SET enabled=1", []).unwrap();
        assert!(claim_and_freeze(&conn, &id, now + 2, "old").is_err());
        assert_eq!(read_status(&conn, &id).unwrap(), "invalidated");
        assert_eq!(read_status(&conn, &user).unwrap(), "pending");
    }
}
