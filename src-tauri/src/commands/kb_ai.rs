//! CR-107 FEAT-008: trusted project grants, verified reads and managed mutations.
//! AI arguments never confer authority. Operation facts are persisted before I/O;
//! an interrupted executing record is unknown and cannot be silently replayed.
use super::{files, performance, verified};
use crate::{db, models::now_ms};
use rusqlite::{params, Connection, OptionalExtension};
use serde_json::{json, Value};
use sha2::{Digest, Sha256};
use std::path::Path;

pub fn migrate(conn: &Connection) -> Result<(), String> {
    conn.execute_batch("CREATE TABLE IF NOT EXISTS kb_project_write_grant (
      projectId TEXT NOT NULL, libraryId TEXT NOT NULL,
      writeAllowed INTEGER NOT NULL DEFAULT 0, recycleAllowed INTEGER NOT NULL DEFAULT 0,
      updatedAt INTEGER NOT NULL, PRIMARY KEY(projectId,libraryId));
    CREATE TABLE IF NOT EXISTS kb_ai_operation (
      projectId TEXT NOT NULL, libraryId TEXT NOT NULL, requestId TEXT NOT NULL,
      operation TEXT NOT NULL, requestHash TEXT NOT NULL, status TEXT NOT NULL,
      resultJson TEXT, createdAt INTEGER NOT NULL, updatedAt INTEGER NOT NULL,
      PRIMARY KEY(projectId,libraryId,requestId));
    CREATE TABLE IF NOT EXISTS kb_ai_reconciliation (
      projectId TEXT NOT NULL,libraryId TEXT NOT NULL,requestId TEXT NOT NULL,
      decision TEXT NOT NULL CHECK(decision IN ('verified-no-effect','verified-result')),
      actor TEXT NOT NULL CHECK(actor='owner'),reviewedAt INTEGER NOT NULL,
      originalResultJson TEXT,PRIMARY KEY(projectId,libraryId,requestId));
    CREATE INDEX IF NOT EXISTS kb_ai_operation_status ON kb_ai_operation(libraryId,projectId,status);")
        .map_err(|e| e.to_string())
}

fn validate_project(conn: &Connection, project: &str) -> Result<(), String> {
    if project.trim().is_empty() {
        return Err("KNOWLEDGE_DENIED: 缺少可信项目绑定".into());
    }
    let exists: bool = conn
        .query_row(
            "SELECT EXISTS(SELECT 1 FROM project WHERE id=?1)",
            [project],
            |r| r.get(0),
        )
        .map_err(|e| e.to_string())?;
    if !exists {
        return Err("KNOWLEDGE_DENIED: 项目不可访问".into());
    }
    Ok(())
}

pub(crate) fn set_grant_conn(
    conn: &Connection,
    project: &str,
    library: &str,
    read: bool,
    write: bool,
    recycle: bool,
) -> Result<(), String> {
    super::permissions::set(conn, project, library, read, Some(write), Some(recycle))
}

fn authorized_mutation(
    conn: &Connection,
    project: &str,
    library: &str,
    operation: &str,
) -> Result<(), String> {
    validate_project(conn, project)?;
    let permissions: Option<(bool,bool)> = conn.query_row("SELECT g.writeAllowed,g.deleteAllowed
       FROM project_library_grant g JOIN knowledge_library l ON l.id=g.libraryId
       WHERE g.projectId=?1 AND g.libraryId=?2 AND l.enabled=1 AND l.sourceKind='managed-directory'",
       params![project,library], |r| Ok((r.get(0)?,r.get(1)?))).optional().map_err(|e| e.to_string())?;
    let allowed = permissions.is_some_and(|(write, recycle)| match operation {
        "create" | "update" => write,
        "recycle" => recycle,
        "restore" => write && recycle,
        "status" => write || recycle,
        _ => false,
    });
    if !allowed {
        return Err("KNOWLEDGE_DENIED: 未获得本项目所需知识写入/回收授权或库已停用".into());
    }
    Ok(())
}

fn req<'a>(args: &'a Value, field: &str) -> Result<&'a str, String> {
    args.get(field)
        .and_then(Value::as_str)
        .filter(|s| !s.trim().is_empty())
        .ok_or_else(|| format!("缺少{field}"))
}
fn library(args: &Value) -> Result<&str, String> {
    args.get("libraryId")
        .or_else(|| args.get("libId"))
        .and_then(Value::as_str)
        .filter(|s| !s.is_empty())
        .ok_or_else(|| "缺少libraryId".into())
}
fn request_key(value: &str) -> Result<(), String> {
    if value.len() > 128 || value.is_empty() || value.chars().any(|c| c.is_control()) {
        return Err("INVALID_REQUEST_ID: 需要1至128字节稳定请求标识".into());
    }
    Ok(())
}

/// Canonical argument map ordering makes semantically identical object keys stable.
fn canonical(value: &Value) -> Value {
    match value {
        Value::Object(obj) => {
            let sorted: std::collections::BTreeMap<_, _> =
                obj.iter().map(|(k, v)| (k.clone(), canonical(v))).collect();
            json!(sorted)
        }
        Value::Array(v) => Value::Array(v.iter().map(canonical).collect()),
        _ => value.clone(),
    }
}
pub(super) fn request_hash(operation: &str, args: &Value) -> Result<String, String> {
    let bytes = serde_json::to_vec(&json!({"operation":operation,"args":canonical(args)}))
        .map_err(|e| e.to_string())?;
    Ok(format!("sha256:{:x}", Sha256::digest(bytes)))
}

fn status_conn(
    conn: &Connection,
    project: &str,
    lib: &str,
    request: &str,
) -> Result<Value, String> {
    request_key(request)?;
    authorized_mutation(conn, project, lib, "status")?;
    let row: Option<(String,String,Option<String>)> = conn.query_row("SELECT operation,status,resultJson FROM kb_ai_operation WHERE projectId=?1 AND libraryId=?2 AND requestId=?3",
        params![project,lib,request], |r|Ok((r.get(0)?,r.get(1)?,r.get(2)?))).optional().map_err(|e|e.to_string())?;
    let Some((operation, status, raw)) = row else {
        return Ok(json!({"status":"missing","requestId":request}));
    };
    let mut result: Value = if status == "executing" {
        json!({"status":"unknown","operation":operation,"requestId":request,"replayAllowed":false,"note":"操作曾开始，尚无持久终态；请核对原件/回收站，不可自动重放"})
    } else {
        raw.as_deref()
            .map(serde_json::from_str)
            .transpose()
            .map_err(|_| "操作结果记录损坏，禁止重放")?
            .unwrap_or_else(|| json!({"status":status}))
    };
    let review:Option<(String,i64)>=conn.query_row("SELECT decision,reviewedAt FROM kb_ai_reconciliation WHERE projectId=?1 AND libraryId=?2 AND requestId=?3",params![project,lib,request],|r|Ok((r.get(0)?,r.get(1)?))).optional().map_err(|e|e.to_string())?;
    if let Some((decision, at)) = review {
        result["reconciliation"] = json!({"decision":decision,"reviewedAt":at});
        result["replayAllowed"] = json!(false);
    }
    Ok(result)
}

fn unknown_rows(
    conn: &Connection,
    project: Option<&str>,
    lib: &str,
    exclude: Option<&str>,
) -> Result<Vec<Value>, String> {
    let mut stmt=conn.prepare("SELECT o.projectId,o.requestId,o.operation,o.requestHash,o.status,o.resultJson,COALESCE(p.name,o.projectId) FROM kb_ai_operation o LEFT JOIN project p ON p.id=o.projectId LEFT JOIN kb_ai_reconciliation r ON r.projectId=o.projectId AND r.libraryId=o.libraryId AND r.requestId=o.requestId WHERE o.libraryId=?1 AND (?2 IS NULL OR o.projectId=?2) AND (?3 IS NULL OR o.requestId<>?3) AND r.requestId IS NULL AND o.status IN ('executing','partial') ORDER BY o.createdAt").map_err(|e|e.to_string())?;
    let rows = stmt
        .query_map(params![lib, project, exclude], |r| {
            Ok((
                r.get::<_, String>(0)?,
                r.get::<_, String>(1)?,
                r.get::<_, String>(2)?,
                r.get::<_, String>(3)?,
                r.get::<_, String>(4)?,
                r.get::<_, Option<String>>(5)?,
                r.get::<_, String>(6)?,
            ))
        })
        .map_err(|e| e.to_string())?;
    let mut pending = Vec::new();
    for row in rows {
        let (project, request, operation, hash, status, raw, name) =
            row.map_err(|e| e.to_string())?;
        let result = raw
            .as_deref()
            .and_then(|text| serde_json::from_str::<Value>(text).ok());
        if status != "executing"
            && result.as_ref().is_some_and(|r| {
                matches!(
                    r["status"].as_str(),
                    Some("succeeded" | "partial" | "failed")
                )
            })
        {
            continue;
        }
        let revision = format!(
            "sha256:{:x}",
            Sha256::digest(
                serde_json::to_vec(&json!([hash, status, raw])).map_err(|e| e.to_string())?
            )
        );
        pending.push(json!({"projectId":project,"projectName":name,"libraryId":lib,"requestId":request,"operation":operation,"expectedRevision":revision,"relativeUri":result.as_ref().and_then(|r|r.get("relativeUri")).cloned(),"note":result.as_ref().and_then(|r|r.get("error")).and_then(Value::as_str).unwrap_or("操作曾开始，尚无可核对的持久终态；请核对原件与回收站") }));
    }
    Ok(pending)
}

pub(super) fn ensure_reconciled(
    conn: &Connection,
    project: &str,
    lib: &str,
    exclude: Option<&str>,
) -> Result<(), String> {
    if !unknown_rows(conn, Some(project), lib, exclude)?.is_empty() {
        return Err("OPERATION_UNKNOWN: 此项目在本库有待核对操作；请由用户在知识库授权界面核对，不能更换requestId重复写入".into());
    }
    Ok(())
}

/// Trusted owner UI only; never register the reconciliation service as an AI tool.
pub(crate) fn pending_operations(library: &str) -> Result<Value, String> {
    let guard = db::conn()?;
    let conn = guard.as_ref().ok_or("db not initialized")?;
    migrate(conn)?;
    let mut rows = unknown_rows(conn, None, library, None)?;
    let total = rows.len();
    rows.truncate(100);
    Ok(json!({"items":rows,"total":total}))
}

fn reconcile_conn(
    conn: &Connection,
    project: &str,
    library: &str,
    request: &str,
    expected: &str,
    decision: &str,
) -> Result<(), String> {
    if !matches!(decision, "verified-no-effect" | "verified-result") {
        return Err("无效核对决定".into());
    }
    migrate(conn)?;
    validate_project(conn, project)?;
    let tx = rusqlite::Transaction::new_unchecked(conn, rusqlite::TransactionBehavior::Immediate)
        .map_err(|e| e.to_string())?;
    let current = unknown_rows(&tx, Some(project), library, None)?
        .into_iter()
        .find(|r| r["requestId"] == request)
        .ok_or("操作已改变、已核对或不属于此项目知识库，请刷新")?;
    if current["expectedRevision"] != expected {
        return Err("操作终态已变化，请刷新后重新核对".into());
    }
    tx.execute("INSERT INTO kb_ai_reconciliation(projectId,libraryId,requestId,decision,actor,reviewedAt,originalResultJson) SELECT projectId,libraryId,requestId,?4,'owner',?5,resultJson FROM kb_ai_operation WHERE projectId=?1 AND libraryId=?2 AND requestId=?3",params![project,library,request,decision,now_ms()]).map_err(|e|e.to_string())?;
    tx.commit().map_err(|e| e.to_string())
}

pub(crate) fn reconcile(
    project: &str,
    library: &str,
    request: &str,
    expected: &str,
    decision: &str,
) -> Result<(), String> {
    let _mutation = files::MUTATION.lock().map_err(|_| "知识操作锁不可用")?;
    let guard = db::conn()?;
    reconcile_conn(
        guard.as_ref().ok_or("db not initialized")?,
        project,
        library,
        request,
        expected,
        decision,
    )
}

pub(crate) fn operation_status(project: &str, lib: &str, request: &str) -> Result<Value, String> {
    let guard = db::conn()?;
    let conn = guard.as_ref().ok_or("db not initialized")?;
    migrate(conn)?;
    status_conn(conn, project, lib, request)
}

fn mutation_result(
    operation: &str,
    lib: &str,
    request: &str,
    rel: &str,
    note: &str,
    hash: Option<&str>,
) -> Value {
    json!({"operation":operation,"libraryId":lib,"requestId":request,"relativeUri":rel,"noteId":note,"hash":hash,
        "status":"succeeded","fileStatus":if operation=="recycle"{"recycled"}else{"saved"},"indexStatus":"pending"})
}

#[derive(Debug, Clone, PartialEq, Eq)]
struct PreflightReject {
    code: &'static str,
    detail: String,
}
impl PreflightReject {
    fn new(code: &'static str, detail: impl Into<String>) -> Self {
        Self {
            code,
            detail: detail.into(),
        }
    }
}
impl From<String> for PreflightReject {
    fn from(detail: String) -> Self {
        Self::new("ARGUMENT_INVALID", detail)
    }
}

enum PreparedMutation {
    Create,
    Update { rel: String },
    Recycle { rel: String },
    Restore,
}

enum EffectOutcome {
    Applied(Value),
    PreflightFailed(Value),
    Reviewed,
}

fn failed_before_effect(
    operation: &str,
    lib: &str,
    request: &str,
    reject: &PreflightReject,
) -> Value {
    json!({"operation":operation,"libraryId":lib,"requestId":request,
        "status":"failed","fileStatus":"unchanged","indexStatus":"unchanged",
        "sideEffect":"none","failureCode":reject.code,"error":reject.detail,
        "replayAllowed":false,"newRequestAllowed":true})
}

/// Read-only validation that runs inside the same writer transaction as the
/// authorization check, before any original/temporary/recycle path is created
/// or renamed. The action functions still perform their own atomic guard and
/// recheck; this stage is not a substitute for that CAS.
fn prepare_mutation(
    conn: &Connection,
    root: &mut files::SafeRoot,
    lib: &str,
    operation: &str,
    args: &Value,
    store: &Path,
) -> Result<PreparedMutation, PreflightReject> {
    match operation {
        "create" => Ok(PreparedMutation::Create),
        "update" => {
            let (rel, _) = super::resolve(conn, root, lib, req(args, "noteId")?)
                .map_err(|error| PreflightReject::new("TARGET_NOT_AVAILABLE", error))?;
            if !files::markdown(Path::new(&rel)) {
                return Err(PreflightReject::new(
                    "TARGET_NOT_MARKDOWN",
                    "AI更新仅允许单个Markdown文件",
                ));
            }
            let (_, actual) = files::read_text(root, &rel)
                .map_err(|error| PreflightReject::new("TARGET_UNREADABLE", error))?;
            let expected = req(args, "expectedHash")?;
            if actual != expected {
                return Err(PreflightReject::new("STALE_TARGET_HASH",format!("文件已被外部修改：hash冲突，未写入，请保留草稿并重新读取（期望 {expected}，实际 {actual}）")));
            }
            Ok(PreparedMutation::Update { rel })
        }
        "recycle" => {
            let (rel, _) = super::resolve(conn, root, lib, req(args, "noteId")?)
                .map_err(|error| PreflightReject::new("TARGET_NOT_AVAILABLE", error))?;
            if !files::markdown(Path::new(&rel)) {
                return Err(PreflightReject::new(
                    "TARGET_NOT_MARKDOWN",
                    "AI回收仅允许单个Markdown文件",
                ));
            }
            let (_, actual) = files::read_text(root, &rel)
                .map_err(|error| PreflightReject::new("TARGET_UNREADABLE", error))?;
            let expected = req(args, "expectedHash")?;
            if actual != expected {
                return Err(PreflightReject::new("STALE_TARGET_HASH",format!("文件已被外部修改：hash冲突，未回收，请重新读取（期望 {expected}，实际 {actual}）")));
            }
            Ok(PreparedMutation::Recycle { rel })
        }
        "restore" => {
            let recycle_id = req(args, "recycleId")?;
            match files::ai_recycle_preflight(store, lib, recycle_id) {
                Ok(()) => Ok(PreparedMutation::Restore),
                Err(files::AiRecyclePreflightError::InvalidLibrary) => Err(PreflightReject::new(
                    "RECYCLE_LIBRARY_INVALID",
                    "回收库标识无效",
                )),
                Err(files::AiRecyclePreflightError::InvalidId) => {
                    Err(PreflightReject::new("RECYCLE_ID_INVALID", "回收项标识无效"))
                }
                Err(files::AiRecyclePreflightError::Missing) => {
                    Err(PreflightReject::new("RECYCLE_NOT_FOUND", "回收项不存在"))
                }
                Err(files::AiRecyclePreflightError::Corrupt) => Err(PreflightReject::new(
                    "RECYCLE_RECORD_INVALID",
                    "回收记录损坏",
                )),
                Err(files::AiRecyclePreflightError::Unsupported) => Err(PreflightReject::new(
                    "RECYCLE_TARGET_INVALID",
                    "AI恢复仅允许单个Markdown文件",
                )),
            }
        }
        _ => Err(PreflightReject::new("OPERATION_INVALID", "未知知识写操作")),
    }
}

/// Claim is committed before I/O. A second process cannot reuse the same key.
fn mutate_conn(
    conn: &Connection,
    project: &str,
    operation: &str,
    args: &Value,
    store: &Path,
) -> Result<Value, String> {
    migrate(conn)?;
    if !args.is_object() {
        return Err("知识操作参数必须是对象".into());
    }
    let lib = library(args)?;
    let request = req(args, "requestId")?;
    request_key(request)?;
    if !["create", "update", "recycle", "restore"].contains(&operation) {
        return Err("未知知识写操作；不提供永久删除".into());
    }
    authorized_mutation(conn, project, lib, operation)?;
    let digest = request_hash(operation, args)?;
    let existing:Option<String>=conn.query_row("SELECT requestHash FROM kb_ai_operation WHERE projectId=?1 AND libraryId=?2 AND requestId=?3",params![project,lib,request],|r|r.get(0)).optional().map_err(|e|e.to_string())?;
    if let Some(hash) = existing {
        if hash != digest {
            return Err("IDEMPOTENCY_CONFLICT: 同一requestId已绑定不同参数".into());
        }
        return status_conn(conn, project, lib, request);
    }
    // Fail fast before claim when no effect is possible; never record a missing
    // mandatory argument as an unknown side effect.
    match operation {
        "create" => {
            req(args, "name")?;
            args.get("content")
                .and_then(Value::as_str)
                .ok_or("缺少content")?;
        }
        "update" => {
            req(args, "noteId")?;
            req(args, "expectedHash")?;
            args.get("content")
                .and_then(Value::as_str)
                .ok_or("缺少content")?;
        }
        "recycle" => {
            req(args, "noteId")?;
            req(args, "expectedHash")?;
        }
        "restore" => {
            req(args, "recycleId")?;
        }
        _ => unreachable!(),
    }
    ensure_reconciled(conn, project, lib, None)?;
    let claimed=conn.execute("INSERT OR IGNORE INTO kb_ai_operation(projectId,libraryId,requestId,operation,requestHash,status,createdAt,updatedAt) VALUES(?1,?2,?3,?4,?5,'executing',?6,?6)",params![project,lib,request,operation,digest,now_ms()]).map_err(|e|e.to_string())?;
    if claimed == 0 {
        return mutate_conn(conn, project, operation, args, store);
    }
    execute_claim(conn, project, lib, request, operation, args, store)
}

fn execute_claim(
    conn: &Connection,
    project: &str,
    lib: &str,
    request: &str,
    operation: &str,
    args: &Value,
    store: &Path,
) -> Result<Value, String> {
    // Ownership was recorded before I/O. A trusted reconciliation can commit
    // in that gap, so check this exact request under the same database writer
    // lock used for the authorization check and the file effect.
    let effect = (|| -> Result<EffectOutcome, String> {
        let tx =
            rusqlite::Transaction::new_unchecked(conn, rusqlite::TransactionBehavior::Immediate)
                .map_err(|e| e.to_string())?;
        let reviewed:bool=tx.query_row("SELECT EXISTS(SELECT 1 FROM kb_ai_reconciliation WHERE projectId=?1 AND libraryId=?2 AND requestId=?3)",params![project,lib,request],|r|r.get(0)).map_err(|e|e.to_string())?;
        if reviewed {
            return Ok(EffectOutcome::Reviewed);
        }
        authorized_mutation(&tx, project, lib, operation)?;
        ensure_reconciled(&tx, project, lib, Some(request))?;
        let mut root = super::enabled_root(&tx, lib)?;
        let prepared = match prepare_mutation(&tx, &mut root, lib, operation, args, store) {
            Ok(prepared) => prepared,
            Err(reject) => {
                let result = failed_before_effect(operation, lib, request, &reject);
                tx.execute("UPDATE kb_ai_operation SET status='failed',resultJson=?4,updatedAt=?5 WHERE projectId=?1 AND libraryId=?2 AND requestId=?3",params![project,lib,request,result.to_string(),now_ms()]).map_err(|e|e.to_string())?;
                tx.commit().map_err(|e| e.to_string())?;
                return Ok(EffectOutcome::PreflightFailed(result));
            }
        };
        let mut result = match (operation, prepared) {
            ("create", PreparedMutation::Create) => {
                let content = args["content"].as_str().ok_or("缺少content")?;
                let rel = files::create_markdown(
                    &mut root,
                    args.get("parentRelativeUri")
                        .and_then(Value::as_str)
                        .unwrap_or(""),
                    req(args, "name")?,
                    content,
                )?;
                mutation_result(
                    operation,
                    lib,
                    request,
                    &rel,
                    &files::file_id(&rel),
                    Some(&files::hash(content.as_bytes())),
                )
            }
            ("update", PreparedMutation::Update { rel }) => {
                let hash = files::save_markdown(
                    &mut root,
                    &rel,
                    req(args, "expectedHash")?,
                    args["content"].as_str().ok_or("缺少content")?,
                )?;
                mutation_result(
                    operation,
                    lib,
                    request,
                    &rel,
                    req(args, "noteId")?,
                    Some(&hash),
                )
            }
            ("recycle", PreparedMutation::Recycle { rel }) => {
                let note = req(args, "noteId")?;
                let item = files::recycle_markdown_checked(
                    store,
                    lib,
                    &mut root,
                    &rel,
                    req(args, "expectedHash")?,
                )?;
                // Semantic vectors are derived rows, not a source of truth.
                // Retire them in the same DB transaction as the source epoch
                // fence. An error after the file move stays unknown/fail-closed.
                let has_embeddings:bool=tx.query_row("SELECT EXISTS(SELECT 1 FROM sqlite_master WHERE type='table' AND name='kb_embed')",[],|r|r.get(0)).map_err(|e|e.to_string())?;
                if has_embeddings {
                    super::semantic::delete_embeddings(&tx, lib, note)?;
                }
                let mut out = mutation_result(operation, lib, request, &rel, note, None);
                out["recycleId"] = json!(item.id);
                out
            }
            ("restore", PreparedMutation::Restore) => {
                let recycle_id = req(args, "recycleId")?;
                let item = files::recycle_list(store, lib)?
                    .into_iter()
                    .find(|i| i.id == recycle_id)
                    .ok_or("回收项不存在")?;
                if item.is_dir || !files::markdown(Path::new(&item.relative_uri)) {
                    return Err("AI恢复仅允许单个Markdown文件".into());
                }
                let node = files::restore_markdown_checked(store, lib, &mut root, recycle_id)?;
                let (_, hash) = files::read_text(&mut root, &node.relative_uri)?;
                let mut out = mutation_result(
                    operation,
                    lib,
                    request,
                    &node.relative_uri,
                    &node.note_id,
                    Some(&hash),
                );
                out["recycleId"] = json!(recycle_id);
                out
            }
            _ => return Err("操作准备阶段与动作不一致".into()),
        };
        // Record effect before committing the authority fence. File+DB cannot be
        // an atomic transaction: any failure after I/O leaves executing/unknown.
        tx.execute(
            "UPDATE knowledge_library SET revision=revision+1 WHERE id=?1",
            [lib],
        )
        .map_err(|e| e.to_string())?;
        // An immutable snapshot containing the preceding note set can no longer
        // represent this source. Retire it; gateway falls back only to current
        // legacy index, which is rebuilt below and still undergoes original proof.
        tx.execute("UPDATE kb_snap_control SET activeGeneration=NULL,epoch=epoch+1,sourceFence=sourceFence+1 WHERE libraryId=?1",[lib]).map_err(|e|e.to_string())?;
        result["indexStatus"] = json!("pending");
        tx.execute("UPDATE kb_ai_operation SET status='partial',resultJson=?4,updatedAt=?5 WHERE projectId=?1 AND libraryId=?2 AND requestId=?3",params![project,lib,request,result.to_string(),now_ms()]).map_err(|e|e.to_string())?;
        tx.commit().map_err(|e| e.to_string())?;
        Ok(EffectOutcome::Applied(result))
    })();
    match effect {
        Ok(EffectOutcome::Reviewed) => status_conn(conn, project, lib, request),
        Ok(EffectOutcome::PreflightFailed(result)) => Ok(result),
        Ok(EffectOutcome::Applied(mut result)) => {
            // Legacy and active snapshots are different derived formats. Never
            // label updating only legacy rows as a successful active rebuild.
            let index = (|| -> Result<(), String> {
                let mut root = super::enabled_root(conn, lib)?;
                if operation == "create" || operation == "update" || operation == "restore" {
                    let rel = result["relativeUri"].as_str().ok_or("结果缺少原路径")?;
                    match files::read_text(&mut root, rel)
                        .and_then(|(body, _)| super::publish_note(conn, lib, rel, &body))
                    {
                        Ok(note) => {
                            result["noteId"] = json!(note);
                            Ok(())
                        }
                        Err(e) => Err(e),
                    }
                } else {
                    super::scan_notes(conn, lib, &mut root).map(|_| ())
                }
            })();
            match index {
                Ok(()) => {
                    result["indexStatus"] = json!("legacy-current-snapshot-rebuild-available");
                    result["status"] = json!("succeeded");
                    result["indexNote"] =
                        json!("当前核验兼容索引已更新；已退休旧不可变快照，可由所有者按需重建快照");
                }
                Err(e) => {
                    result["indexStatus"] = json!("pending");
                    result["indexError"] = json!(e);
                    result["status"] = json!("partial");
                }
            }
            conn.execute("UPDATE kb_ai_operation SET status=?4,resultJson=?5,updatedAt=?6 WHERE projectId=?1 AND libraryId=?2 AND requestId=?3",params![project,lib,request,result["status"].as_str(),result.to_string(),now_ms()]).map_err(|_|"UNKNOWN_RESULT: 原件操作已发生，结果持久化失败，禁止重放")?;
            Ok(result)
        }
        Err(error) => {
            // Some file helpers can fail after a move/commit. Conservatively
            // freeze as unknown rather than claim no effect and invite retry.
            let out = json!({"status":"unknown","operation":operation,"libraryId":lib,"requestId":request,"fileStatus":"unknown","indexStatus":"unknown","error":error,"replayAllowed":false});
            // A reconciliation might acquire the writer lock after a failed
            // effect transaction rolled back. Preserve its frozen operation.
            let changed=conn.execute("UPDATE kb_ai_operation SET status='partial',resultJson=?4,updatedAt=?5 WHERE projectId=?1 AND libraryId=?2 AND requestId=?3 AND NOT EXISTS(SELECT 1 FROM kb_ai_reconciliation WHERE projectId=?1 AND libraryId=?2 AND requestId=?3)",params![project,lib,request,out.to_string(),now_ms()]).map_err(|_|"UNKNOWN_RESULT: 操作终态无法记录，禁止重放")?;
            if changed == 0 {
                return status_conn(conn, project, lib, request);
            }
            Ok(out)
        }
    }
}

pub(crate) fn mutate(project: &str, operation: &str, args: &Value) -> Result<Value, String> {
    let _mutation = files::MUTATION.lock().map_err(|_| "知识操作锁不可用")?;
    let result = {
        let guard = db::conn()?;
        let conn = guard.as_ref().ok_or("db not initialized")?;
        let _lib = library(args)?;
        let store = super::recycle_store(conn)?;
        let out = mutate_conn(conn, project, operation, args, &store)?;
        out
    };
    Ok(result)
}

pub(super) fn with_edit_hash(conn: &Connection, mut view: Value) -> Result<Value, String> {
    let lib = view["libraryId"].as_str().ok_or("响应缺少libraryId")?;
    let note = view["noteId"].as_str().ok_or("响应缺少noteId")?;
    let source = view["sourceHash"].as_str().ok_or("响应缺少sourceHash")?;
    let hash = if source.starts_with("fnv1a64:") {
        source.to_string()
    } else {
        conn.query_row("SELECT m.legacyHash FROM kb_snap_member m JOIN kb_snap_control c ON c.libraryId=m.libraryId AND c.activeGeneration=m.generation WHERE m.libraryId=?1 AND m.noteId=?2 AND m.sourceHash=?3",params![lib,note,source],|r|r.get::<_,String>(0)).map_err(|_|"INDEX_CHANGED: 写入版本令牌无法核对")?
    };
    view["hash"] = json!(hash);
    view["sourceVerified"] = json!(true);
    if serde_json::to_vec(&view).map_err(|e| e.to_string())?.len()
        > crate::commands::kb_index::RESPONSE_BUDGET_BYTES
    {
        return Err("BUDGET_EXCEEDED: 完整引用超出响应预算".into());
    }
    Ok(view)
}

pub(crate) fn gateway_conn(
    conn: &Connection,
    project: &str,
    tool: &str,
    args: &Value,
) -> Result<Value, String> {
    validate_project(conn, project)?;
    super::gateway_request_conn(conn, Some(project), tool, args)
}

pub(crate) fn gateway(project: &str, tool: &str, args: &Value) -> Result<Value, String> {
    let _ai = if tool == "knowledge.list" {
        None
    } else {
        Some(verified::gateway_permit()?)
    };
    let _permit = performance::foreground_permit()?;
    let conn = db::knowledge_connection()?;
    gateway_conn(&conn, project, tool, args)
}

#[cfg(all(test, windows))]
mod tests {
    use super::*;
    use std::{fs, path::PathBuf};
    struct TempWork(PathBuf);
    impl Drop for TempWork {
        fn drop(&mut self) {
            let _ = fs::remove_dir_all(&self.0);
        }
    }
    struct Fixture {
        conn: Connection,
        root: PathBuf,
        store: PathBuf,
        work: TempWork,
    }
    impl Fixture {
        fn new() -> Self {
            Self::with_persistent_db(false)
        }
        fn with_persistent_db(persistent: bool) -> Self {
            let work = fs::canonicalize(std::env::temp_dir())
                .unwrap()
                .join(crate::models::new_id("kb-cr107"));
            let root = work.join("library");
            let store = work.join("store");
            fs::create_dir_all(&root).unwrap();
            fs::create_dir_all(&store).unwrap();
            let conn = if persistent {
                Connection::open(work.join("fixture.db"))
            } else {
                Connection::open_in_memory()
            }
            .unwrap();
            conn.execute_batch("CREATE TABLE project(id TEXT PRIMARY KEY,name TEXT); INSERT INTO project VALUES('p','Project'),('other','Other');
              CREATE TABLE knowledge_library(id TEXT PRIMARY KEY,name TEXT,sourceKind TEXT,sourceRef TEXT,revision INTEGER,enabled INTEGER,createdAt INTEGER);
              CREATE TABLE knowledge_note_index(libraryId TEXT,noteId TEXT,title TEXT,relativeUri TEXT,contentHash TEXT,updatedAt INTEGER,PRIMARY KEY(libraryId,noteId),UNIQUE(libraryId,relativeUri));
              CREATE TABLE project_library_grant(projectId TEXT,libraryId TEXT,readAllowed INTEGER,revision INTEGER,updatedAt INTEGER,actor TEXT,PRIMARY KEY(projectId,libraryId));
              CREATE TABLE schema_version(version INTEGER PRIMARY KEY,appliedAt INTEGER NOT NULL);").unwrap();
            crate::commands::kb_index::migrate_cr030_knowledge_index(&conn).unwrap();
            super::super::snapshot::migrate(&conn).unwrap();
            super::super::permissions::migrate(&conn).unwrap();
            migrate(&conn).unwrap();
            conn.execute(
                "INSERT INTO knowledge_library VALUES('kb','Test','managed-directory',?1,0,1,0)",
                [root.to_string_lossy().as_ref()],
            )
            .unwrap();
            Self {
                conn,
                root,
                store,
                work: TempWork(work),
            }
        }
        fn grant(&self, read: bool, write: bool, recycle: bool) {
            set_grant_conn(&self.conn, "p", "kb", read, write, recycle).unwrap();
        }
        fn mutate(&self, op: &str, args: Value) -> Value {
            mutate_conn(&self.conn, "p", op, &args, &self.store).unwrap()
        }
        fn create(&self, id: &str) -> Value {
            self.mutate("create",json!({"libraryId":"kb","requestId":id,"name":"note.md","content":"# Note\nneedle alpha"}))
        }
        fn reconcile(&self, request: &str) {
            let row = unknown_rows(&self.conn, Some("p"), "kb", None)
                .unwrap()
                .into_iter()
                .find(|r| r["requestId"] == request)
                .unwrap();
            reconcile_conn(
                &self.conn,
                "p",
                "kb",
                request,
                row["expectedRevision"].as_str().unwrap(),
                "verified-result",
            )
            .unwrap();
        }
    }
    #[test]
    fn old_read_grant_cannot_write_and_new_write_requires_trusted_project() {
        let f = Fixture::new();
        f.conn.execute("INSERT INTO project_library_grant(projectId,libraryId,readAllowed,revision,updatedAt,actor) VALUES('p','kb',1,0,0,'legacy')",[]).unwrap();
        f.conn
            .execute(
                "INSERT INTO kb_project_write_grant VALUES('p','kb',1,1,0)",
                [],
            )
            .unwrap();
        let args = json!({"libraryId":"kb","requestId":"c","name":"note.md","content":"body"});
        assert!(mutate_conn(&f.conn, "p", "create", &args, &f.store)
            .unwrap_err()
            .contains("KNOWLEDGE_DENIED"));
        assert!(!f.root.join("note.md").exists());
        assert!(set_grant_conn(&f.conn, "missing", "kb", true, true, true).is_err());
        f.grant(false, true, false);
        assert_eq!(f.create("c")["status"], "succeeded");
        assert!(super::super::authorized(&f.conn, Some("p"))
            .unwrap()
            .is_empty());
        f.grant(false, false, true);
        assert!(authorized_mutation(&f.conn, "p", "kb", "recycle").is_ok());
        assert!(authorized_mutation(&f.conn, "p", "kb", "restore").is_err());
        assert!(authorized_mutation(&f.conn, "p", "kb", "update").is_err());
    }
    #[test]
    fn create_is_idempotent_and_request_key_binds_payload() {
        let f = Fixture::new();
        f.grant(true, true, false);
        let first = f.create("same");
        assert_eq!(first["fileStatus"], "saved");
        assert_eq!(first["status"], "succeeded");
        assert_eq!(first, f.create("same"));
        let conflict = mutate_conn(
            &f.conn,
            "p",
            "create",
            &json!({"libraryId":"kb","requestId":"same","name":"note.md","content":"different"}),
            &f.store,
        )
        .unwrap_err();
        assert!(conflict.contains("IDEMPOTENCY_CONFLICT"));
        assert!(fs::read_to_string(f.root.join("note.md"))
            .unwrap()
            .contains("needle alpha"));
    }
    #[test]
    fn interrupted_claim_never_replays() {
        let f = Fixture::new();
        f.grant(true, true, true);
        let args =
            json!({"libraryId":"kb","requestId":"interrupted","name":"note.md","content":"body"});
        let digest = request_hash("create", &args).unwrap();
        f.conn.execute("INSERT INTO kb_ai_operation VALUES('p','kb','interrupted','create',?1,'executing',NULL,0,0)",[digest]).unwrap();
        let out = f.mutate("create", args);
        assert_eq!(out["status"], "unknown");
        assert_eq!(out["replayAllowed"], false);
        assert!(!f.root.join("note.md").exists());
    }
    #[test]
    fn update_cas_conflict_preserves_external_file_and_current_hash_updates() {
        let f = Fixture::new();
        f.grant(true, true, false);
        let created = f.create("c");
        let note = created["noteId"].as_str().unwrap();
        fs::write(f.root.join("note.md"), "external").unwrap();
        let stale = json!({"libraryId":"kb","requestId":"u1","noteId":note,"expectedHash":created["hash"],"content":"overwrite"});
        let conflict = f.mutate("update", stale.clone());
        assert_eq!(conflict["status"], "failed");
        assert_eq!(conflict["fileStatus"], "unchanged");
        assert_eq!(conflict["indexStatus"], "unchanged");
        assert_eq!(conflict["sideEffect"], "none");
        assert!(conflict["error"].as_str().unwrap().contains("hash冲突"));
        assert_eq!(
            fs::read_to_string(f.root.join("note.md")).unwrap(),
            "external"
        );
        assert!(unknown_rows(&f.conn, Some("p"), "kb", None)
            .unwrap()
            .is_empty());
        assert_eq!(f.mutate("update", stale), conflict);
        let different=mutate_conn(&f.conn,"p","update",&json!({"libraryId":"kb","requestId":"u1","noteId":note,"expectedHash":created["hash"],"content":"other"}),&f.store).unwrap_err();
        assert!(different.contains("IDEMPOTENCY_CONFLICT"));
        let out=f.mutate("update",json!({"libraryId":"kb","requestId":"u2","noteId":note,"expectedHash":files::hash(b"external"),"content":"# new\nneedle bravo"}));
        assert_eq!(out["fileStatus"], "saved");
        assert_eq!(out["hash"], files::hash(b"# new\nneedle bravo"));
    }
    #[test]
    fn missing_note_is_definite_failure_and_a_new_request_continues() {
        let f = Fixture::new();
        f.grant(true, true, false);
        fs::write(f.root.join("keep.md"), "keep").unwrap();
        let names = || {
            let mut values = fs::read_dir(&f.root)
                .unwrap()
                .map(|entry| entry.unwrap().file_name())
                .collect::<Vec<_>>();
            values.sort();
            values
        };
        let before = names();
        let out=f.mutate("update",json!({"libraryId":"kb","requestId":"missing-note","noteId":"n-no-such-file","expectedHash":files::hash(b"none"),"content":"must not write"}));
        assert_eq!(out["status"], "failed");
        assert_eq!(out["fileStatus"], "unchanged");
        assert_eq!(out["indexStatus"], "unchanged");
        assert_eq!(out["sideEffect"], "none");
        assert_eq!(before, names());
        assert_eq!(fs::read_to_string(f.root.join("keep.md")).unwrap(), "keep");
        assert!(unknown_rows(&f.conn, Some("p"), "kb", None)
            .unwrap()
            .is_empty());
        assert_eq!(f.create("after-missing-note")["fileStatus"], "saved");
    }
    #[test]
    fn stale_recycle_is_definite_failure_and_current_hash_can_recycle() {
        let f = Fixture::new();
        f.grant(true, true, true);
        let created = f.create("c");
        fs::write(f.root.join("note.md"), "external").unwrap();
        let stale = json!({"libraryId":"kb","requestId":"recycle-stale","noteId":created["noteId"],"expectedHash":created["hash"]});
        let conflict = f.mutate("recycle", stale.clone());
        assert_eq!(conflict["status"], "failed");
        assert_eq!(conflict["fileStatus"], "unchanged");
        assert_eq!(conflict["indexStatus"], "unchanged");
        assert_eq!(conflict["sideEffect"], "none");
        assert_eq!(
            fs::read_to_string(f.root.join("note.md")).unwrap(),
            "external"
        );
        assert!(unknown_rows(&f.conn, Some("p"), "kb", None)
            .unwrap()
            .is_empty());
        assert_eq!(f.mutate("recycle", stale), conflict);
        let recycled=f.mutate("recycle",json!({"libraryId":"kb","requestId":"recycle-fresh","noteId":created["noteId"],"expectedHash":files::hash(b"external")}));
        assert_eq!(recycled["fileStatus"], "recycled");
        assert!(!f.root.join("note.md").exists());
    }
    #[test]
    fn missing_and_invalid_recycle_ids_are_definite_failures() {
        let f = Fixture::new();
        f.grant(true, true, true);
        let created = f.create("c");
        let recycled=f.mutate("recycle",json!({"libraryId":"kb","requestId":"recycle-original","noteId":created["noteId"],"expectedHash":created["hash"]}));
        let recycle_id = recycled["recycleId"].as_str().unwrap();
        let missing = "00000000-0000-0000-0000-000000000000";
        let out = f.mutate(
            "restore",
            json!({"libraryId":"kb","requestId":"restore-missing","recycleId":missing}),
        );
        assert_eq!(out["status"], "failed");
        assert_eq!(out["fileStatus"], "unchanged");
        assert_eq!(out["indexStatus"], "unchanged");
        assert_eq!(out["sideEffect"], "none");
        assert_eq!(out["failureCode"], "RECYCLE_NOT_FOUND");
        assert!(!f.root.join("note.md").exists());
        assert!(files::recycle_list(&f.store, "kb")
            .unwrap()
            .iter()
            .any(|item| item.id == recycle_id));
        let out = f.mutate(
            "restore",
            json!({"libraryId":"kb","requestId":"restore-invalid","recycleId":"not-a-recycle-id"}),
        );
        assert_eq!(out["status"], "failed");
        assert_eq!(out["failureCode"], "RECYCLE_ID_INVALID");
        assert!(!f.root.join("note.md").exists());
        assert!(files::recycle_list(&f.store, "kb")
            .unwrap()
            .iter()
            .any(|item| item.id == recycle_id));
        assert!(unknown_rows(&f.conn, Some("p"), "kb", None)
            .unwrap()
            .is_empty());
        let payload = f
            .store
            .join("kb-recycle")
            .join("kb")
            .join(recycle_id)
            .join("payload");
        assert_eq!(
            fs::read_to_string(&payload).unwrap(),
            "# Note\nneedle alpha"
        );
        let restored = f.mutate(
            "restore",
            json!({"libraryId":"kb","requestId":"restore-valid","recycleId":recycle_id}),
        );
        assert_eq!(restored["fileStatus"], "saved");
        assert!(fs::read_to_string(f.root.join("note.md"))
            .unwrap()
            .contains("needle alpha"));
    }
    #[test]
    fn file_action_failure_after_preflight_stays_unknown_and_blocks() {
        let f = Fixture::new();
        f.grant(true, true, false);
        let created = f.create("c");
        let target = f.root.join("note.md");
        let original = fs::read(&target).unwrap();
        let mut permissions = fs::metadata(&target).unwrap().permissions();
        permissions.set_readonly(true);
        fs::set_permissions(&target, permissions).unwrap();
        let out=f.mutate("update",json!({"libraryId":"kb","requestId":"post-preflight-action","noteId":created["noteId"],"expectedHash":created["hash"],"content":"must not land"}));
        assert_eq!(out["status"], "unknown");
        assert_eq!(fs::read(&target).unwrap(), original);
        assert!(!unknown_rows(&f.conn, Some("p"), "kb", None)
            .unwrap()
            .is_empty());
        let blocked=mutate_conn(&f.conn,"p","create",&json!({"libraryId":"kb","requestId":"post-preflight-blocked","name":"blocked.md","content":"blocked"}),&f.store).unwrap_err();
        assert!(blocked.contains("OPERATION_UNKNOWN"));
        let mut permissions = fs::metadata(&target).unwrap().permissions();
        permissions.set_readonly(false);
        fs::set_permissions(&target, permissions).unwrap();
        f.reconcile("post-preflight-action");
        let resumed=f.mutate("update",json!({"libraryId":"kb","requestId":"post-preflight-resumed","noteId":created["noteId"],"expectedHash":created["hash"],"content":"# resumed"}));
        assert_eq!(resumed["fileStatus"], "saved");
        assert_eq!(fs::read_to_string(&target).unwrap(), "# resumed");
    }
    #[test]
    fn recycle_and_restore_are_separate_permissions_and_restore_never_overwrites() {
        let f = Fixture::new();
        f.grant(true, true, false);
        let created = f.create("c");
        let args = json!({"libraryId":"kb","requestId":"r","noteId":created["noteId"],"expectedHash":created["hash"]});
        assert!(mutate_conn(&f.conn, "p", "recycle", &args, &f.store).is_err());
        f.grant(true, true, true);
        let recycled = f.mutate("recycle", args);
        assert_eq!(recycled["fileStatus"], "recycled");
        assert!(!f.root.join("note.md").exists());
        let search =
            gateway_conn(&f.conn, "p", "knowledge.search", &json!({"query":"needle"})).unwrap();
        assert!(search["hits"].as_array().unwrap().is_empty());
        assert!(gateway_conn(
            &f.conn,
            "p",
            "knowledge.read",
            &json!({"libraryId":"kb","noteId":created["noteId"]})
        )
        .is_err());
        let restore =
            json!({"libraryId":"kb","requestId":"restore","recycleId":recycled["recycleId"]});
        f.grant(true, false, true);
        assert!(mutate_conn(&f.conn, "p", "restore", &restore, &f.store).is_err());
        f.grant(true, true, true);
        fs::write(f.root.join("note.md"), "occupied").unwrap();
        let conflict = f.mutate("restore", restore);
        assert_eq!(conflict["status"], "unknown");
        assert_eq!(
            fs::read_to_string(f.root.join("note.md")).unwrap(),
            "occupied"
        );
        assert!(!unknown_rows(&f.conn, Some("p"), "kb", None)
            .unwrap()
            .is_empty());
        let blocked=mutate_conn(&f.conn,"p","create",&json!({"libraryId":"kb","requestId":"blocked-after-side-effect","name":"blocked.md","content":"blocked"}),&f.store).unwrap_err();
        assert!(blocked.contains("OPERATION_UNKNOWN"));
        f.reconcile("restore");
        fs::remove_file(f.root.join("note.md")).unwrap();
        let restored=f.mutate("restore",json!({"libraryId":"kb","requestId":"restore-after-review","recycleId":recycled["recycleId"]}));
        assert_eq!(restored["fileStatus"], "saved");
        assert!(fs::read_to_string(f.root.join("note.md"))
            .unwrap()
            .contains("needle alpha"));
    }
    #[test]
    fn recycle_removes_semantic_rows_in_the_source_transaction() {
        let f = Fixture::new();
        f.grant(true, true, true);
        f.conn.execute_batch("CREATE TABLE kb_embed(libraryId TEXT NOT NULL,noteId TEXT NOT NULL,chunkKey TEXT NOT NULL,sourcePath TEXT NOT NULL,revision TEXT NOT NULL,modelId TEXT NOT NULL,modelVersion TEXT NOT NULL,dim INTEGER NOT NULL,vector BLOB NOT NULL,preview TEXT NOT NULL,updatedAt INTEGER NOT NULL,PRIMARY KEY(libraryId,noteId,chunkKey));").unwrap();
        let created = f.create("semantic-recycle");
        let note = created["noteId"].as_str().unwrap();
        f.conn.execute("INSERT INTO kb_embed VALUES('kb',?1,'0','note.md','sha256:test','BAAI/bge-small-zh-v1.5','onnx-int8-v1',512,zeroblob(512),'derived preview',0)",[note]).unwrap();
        assert_eq!(
            f.conn
                .query_row(
                    "SELECT count(*) FROM kb_embed WHERE libraryId='kb' AND noteId=?1",
                    [note],
                    |r| r.get::<_, i64>(0)
                )
                .unwrap(),
            1
        );
        let recycled=f.mutate("recycle",json!({"libraryId":"kb","requestId":"semantic-recycle-run","noteId":note,"expectedHash":created["hash"]}));
        assert_eq!(recycled["status"], "succeeded");
        assert_eq!(recycled["fileStatus"], "recycled");
        assert_eq!(
            f.conn
                .query_row(
                    "SELECT count(*) FROM kb_embed WHERE libraryId='kb' AND noteId=?1",
                    [note],
                    |r| r.get::<_, i64>(0)
                )
                .unwrap(),
            0
        );
        assert!(!f.root.join("note.md").exists());
    }
    #[test]
    fn index_failure_preserves_saved_fact_and_does_not_repeat_write() {
        let f = Fixture::new();
        f.grant(true, true, false);
        f.conn.execute_batch("CREATE TRIGGER reject_index BEFORE INSERT ON knowledge_note_index BEGIN SELECT RAISE(ABORT,'injected index failure'); END;").unwrap();
        let out = f.create("index-error");
        assert_eq!(out["status"], "partial");
        assert_eq!(out["fileStatus"], "saved");
        assert_eq!(out["indexStatus"], "pending");
        assert!(out["indexError"].is_string());
        let second=f.mutate("create",json!({"libraryId":"kb","requestId":"index-error-2","name":"second.md","content":"second"}));
        assert_eq!(second["status"], "partial");
        assert_eq!(second["fileStatus"], "saved");
        assert!(unknown_rows(&f.conn, Some("p"), "kb", None)
            .unwrap()
            .is_empty());
        f.conn.execute_batch("DROP TRIGGER reject_index;").unwrap();
        assert_eq!(out, f.create("index-error"));
        assert!(f.root.join("note.md").exists());
        let resumed = f.mutate(
            "create",
            json!({"libraryId":"kb","requestId":"index-after","name":"after.md","content":"after"}),
        );
        assert_eq!(resumed["status"], "succeeded");
        assert_eq!(resumed["fileStatus"], "saved");
    }
    #[test]
    fn revoke_disable_and_forged_project_arguments_fail_closed() {
        let f = Fixture::new();
        f.grant(true, true, true);
        let created = f.create("c");
        let forged = json!({"projectId":"p","libraryId":"kb","requestId":"forged","name":"forged.md","content":"body"});
        assert!(mutate_conn(&f.conn, "other", "create", &forged, &f.store).is_err());
        assert!(gateway_conn(
            &f.conn,
            "other",
            "knowledge.search",
            &json!({"query":"needle","libraryIds":["kb"]})
        )
        .is_err());
        let read = json!({"libraryId":"kb","noteId":created["noteId"]});
        assert!(gateway_conn(&f.conn, "p", "knowledge.read", &read).unwrap()["hash"].is_string());
        let batch = gateway_conn(
            &f.conn,
            "p",
            "knowledge.read_many",
            &json!({"notes":[read.clone()]}),
        )
        .unwrap();
        assert_eq!(batch["notes"][0]["hash"], created["hash"]);
        f.grant(false, false, false);
        assert!(gateway_conn(&f.conn, "p", "knowledge.read", &read).is_err());
        assert!(mutate_conn(&f.conn, "p", "create", &forged, &f.store).is_err());
        f.grant(true, true, true);
        f.conn
            .execute("UPDATE knowledge_library SET enabled=0", [])
            .unwrap();
        assert!(gateway_conn(&f.conn, "p", "knowledge.read", &read).is_err());
        assert!(mutate_conn(&f.conn, "p", "create", &forged, &f.store).is_err());
    }
    #[test]
    fn unknown_cannot_be_replayed_with_a_new_key_and_trusted_review_preserves_fact() {
        let f = Fixture::new();
        f.grant(true, true, true);
        let old = json!({"libraryId":"kb","requestId":"old","name":"note.md","content":"body"});
        let hash = request_hash("create", &old).unwrap();
        f.conn.execute("INSERT INTO kb_ai_operation VALUES('p','kb','old','create',?1,'executing',NULL,0,0)",[hash]).unwrap();
        let new = json!({"libraryId":"kb","requestId":"new","name":"note.md","content":"body"});
        assert!(mutate_conn(&f.conn, "p", "create", &new, &f.store)
            .unwrap_err()
            .contains("OPERATION_UNKNOWN"));
        let pending = unknown_rows(&f.conn, Some("p"), "kb", None).unwrap();
        let revision = pending[0]["expectedRevision"].as_str().unwrap();
        assert!(
            reconcile_conn(&f.conn, "other", "kb", "old", revision, "verified-result").is_err()
        );
        assert!(reconcile_conn(&f.conn, "p", "kb", "old", "stale", "verified-result").is_err());
        assert!(reconcile_conn(&f.conn, "p", "kb", "old", revision, "approve").is_err());
        reconcile_conn(&f.conn, "p", "kb", "old", revision, "verified-no-effect").unwrap();
        assert!(reconcile_conn(&f.conn, "p", "kb", "old", revision, "verified-result").is_err());
        let original = f.mutate("create", old);
        assert_eq!(original["status"], "unknown");
        assert_eq!(original["replayAllowed"], false);
        assert!(original["reconciliation"].is_object());
        assert!(!f.root.join("note.md").exists());
        assert_eq!(f.mutate("create", new)["fileStatus"], "saved");
    }
    #[test]
    fn reconciled_claim_cannot_create_a_file_when_original_executor_resumes() {
        let f = Fixture::with_persistent_db(true);
        f.grant(true, true, true);
        let reviewer = Connection::open(f.work.0.join("fixture.db")).unwrap();
        for (request, decision) in [
            ("late-no-effect", "verified-no-effect"),
            ("late-result", "verified-result"),
        ] {
            let args = json!({"libraryId":"kb","requestId":request,"name":"note.md","content":"stale write"});
            let digest = request_hash("create", &args).unwrap();
            f.conn.execute("INSERT INTO kb_ai_operation VALUES('p','kb',?1,'create',?2,'executing',NULL,0,0)",params![request,digest]).unwrap();
            let pending = unknown_rows(&reviewer, Some("p"), "kb", None).unwrap();
            reconcile_conn(
                &reviewer,
                "p",
                "kb",
                request,
                pending[0]["expectedRevision"].as_str().unwrap(),
                decision,
            )
            .unwrap();
            let result =
                execute_claim(&f.conn, "p", "kb", request, "create", &args, &f.store).unwrap();
            assert_eq!(result["status"], "unknown");
            assert_eq!(result["replayAllowed"], false);
            assert_eq!(result["reconciliation"]["decision"], decision);
            assert!(!f.root.join("note.md").exists());
            let stored: (String, Option<String>) = reviewer
                .query_row(
                    "SELECT status,resultJson FROM kb_ai_operation WHERE requestId=?1",
                    [request],
                    |r| Ok((r.get(0)?, r.get(1)?)),
                )
                .unwrap();
            assert_eq!(stored, ("executing".into(), None));
            assert_eq!(f.mutate("create", args), result);
        }
        assert_eq!(f.create("new-after-review")["fileStatus"], "saved");
    }
}
