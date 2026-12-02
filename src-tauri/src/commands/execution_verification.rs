//! FEAT020 trusted main-window connection for independent verification.
//! The verifier owns durable facts; this module only keeps live cancellation handles.
use super::execution::{delivery, worker};
use delivery::verifier::{self, TrustedMain, VerificationStore};
use rusqlite::Connection;
use serde::Deserialize;
use serde_json::{json, Value};
use std::{
    collections::BTreeMap,
    path::Path,
    sync::{
        atomic::{AtomicBool, Ordering},
        Arc, Mutex, OnceLock,
    },
};

struct ActiveRun {
    plan: String,
    authorization: String,
    cancel: Arc<AtomicBool>,
}
type TaskKey = (String, String);
static ACTIVE: OnceLock<Mutex<BTreeMap<TaskKey, ActiveRun>>> = OnceLock::new();
static HOST_INITIALIZED: AtomicBool = AtomicBool::new(false);
fn active() -> &'static Mutex<BTreeMap<TaskKey, ActiveRun>> {
    ACTIVE.get_or_init(|| Mutex::new(BTreeMap::new()))
}
fn with_conn<T>(operation: impl FnOnce(&Connection) -> Result<T, String>) -> Result<T, String> {
    let guard = crate::db::conn()?;
    operation(guard.as_ref().ok_or("db not initialized")?)
}
fn with_independent_conn<T>(
    operation: impl FnOnce(&Connection) -> Result<T, String>,
) -> Result<T, String> {
    let conn = crate::db::knowledge_connection()?;
    operation(&conn)
}
async fn blocking<T: Send + 'static>(
    operation: impl FnOnce() -> Result<T, String> + Send + 'static,
) -> Result<T, String> {
    tauri::async_runtime::spawn_blocking(operation)
        .await
        .map_err(|e| format!("VERIFICATION_HOST_RESPONSE_UNKNOWN:{e}"))?
}

/// Called once from the real desktop setup, after the single execution host lock.
/// Stdio helpers never enter this setup and cannot mark a live launch as restarted.
pub(crate) fn initialize_host() -> Result<(), String> {
    if HOST_INITIALIZED.swap(true, Ordering::AcqRel) {
        return Ok(());
    }
    let result = with_conn(|conn| {
        verifier::ensure_schema(conn)?;
        verifier::recover_started(conn)?;
        Ok(())
    });
    if result.is_err() {
        HOST_INITIALIZED.store(false, Ordering::Release);
    }
    result
}

fn owned_plan(conn: &Connection, project: &str, task: &str, plan: &str) -> Result<Value, String> {
    let preview = verifier::preview_plan(conn, plan)?;
    if preview["context"]["projectId"].as_str() != Some(project)
        || preview["context"]["taskId"].as_str() != Some(task)
    {
        return Err("VERIFICATION_PLAN_SCOPE_MISMATCH".into());
    }
    Ok(preview)
}
fn owned_authorization(
    conn: &Connection,
    project: &str,
    task: &str,
    plan: &str,
    authorization: &str,
) -> Result<(), String> {
    verifier::validate_task_authorization_binding(conn, project, task, plan, authorization)
}
fn programs() -> Vec<Value> {
    let mut result = Vec::new();
    if let Some(system) = std::env::var_os("SystemRoot") {
        let program = Path::new(&system).join("System32/WindowsPowerShell/v1.0/powershell.exe");
        if program.is_absolute() && program.is_file() {
            result.push(json!({"label":"系统 PowerShell","program":program.to_string_lossy()}));
        }
    }
    if let Ok(executable) = std::env::current_exe() {
        if let Some(root) = executable.parent() {
            if let Ok(entries) = std::fs::read_dir(root.join("verification-tools")) {
                for item in entries.flatten().take(64) {
                    let path = item.path();
                    if path
                        .extension()
                        .is_some_and(|ext| ext.to_string_lossy().eq_ignore_ascii_case("exe"))
                        && std::fs::symlink_metadata(&path)
                            .is_ok_and(|m| m.is_file() && !m.file_type().is_symlink())
                    {
                        result.push(json!({"label":format!("应用受管验证工具 · {}",item.file_name().to_string_lossy()),"program":path.to_string_lossy()}));
                    }
                }
            }
        }
    }
    result
}

#[tauri::command]
pub async fn execution_verification_get(
    window: tauri::Window,
    project_id: String,
    task_id: String,
) -> Result<Value, String> {
    let can_operate = window.label() == "main";
    blocking(move || {
        let mut projection = with_independent_conn(|conn| {
            conn.execute_batch("PRAGMA query_only=ON;")
                .map_err(|e| e.to_string())?;
            let mut value = verifier::query_task_verification(conn, &project_id, &task_id)?;
            if let Some(plans) = value.get_mut("plans").and_then(Value::as_array_mut) {
                for plan in plans {
                    if let Some(hash) = plan["planHash"].as_str().map(str::to_owned) {
                        if let Ok(preview) = owned_plan(conn, &project_id, &task_id, &hash) {
                            // Authentic frozen files are display-only. Currentness is exclusively
                            // decided by the verifier's projection and rechecked on review.
                            plan["artifacts"] = preview["artifacts"].clone();
                        }
                    }
                }
            }
            Ok(value)
        })?;
        let cancel = active()
            .lock()
            .map_err(|_| "VERIFICATION_ACTIVE_LOCK_UNAVAILABLE")?
            .get(&(project_id.clone(), task_id.clone()))
            .is_some_and(|run| run.cancel.load(Ordering::Acquire));
        projection["canOperate"] = json!(can_operate);
        projection["cancelRequested"] = json!(cancel);
        projection["programCandidates"] = json!(programs());
        Ok(projection)
    })
    .await
}

#[tauri::command]
pub async fn execution_verification_register(
    window: tauri::Window,
    project_id: String,
    task_id: String,
    root: String,
) -> Result<String, String> {
    let actor = TrustedMain::from_window(&window)?;
    blocking(move || {
        with_conn(|conn| {
            verifier::query_task_verification(conn, &project_id, &task_id)?;
            verifier::register_installation(conn, &actor, Path::new(&root))
        })
    })
    .await
}
#[tauri::command]
pub async fn execution_verification_prepare(
    window: tauri::Window,
    project_id: String,
    task_id: String,
    installation_id: String,
    obligation_id: String,
    spec: delivery::CommandSpec,
    expires_at: i64,
) -> Result<String, String> {
    let actor = TrustedMain::from_window(&window)?;
    blocking(move || {
        with_conn(|conn| {
            verifier::freeze_plan(
                conn,
                &actor,
                &installation_id,
                &project_id,
                &task_id,
                &obligation_id,
                spec,
                expires_at,
            )
        })
    })
    .await
}
#[tauri::command]
pub async fn execution_verification_authorize(
    window: tauri::Window,
    project_id: String,
    task_id: String,
    plan_hash: String,
    expires_at: i64,
) -> Result<String, String> {
    let actor = TrustedMain::from_window(&window)?;
    blocking(move || {
        with_conn(|conn| {
            owned_plan(conn, &project_id, &task_id, &plan_hash)?;
            verifier::authorize_plan(conn, &actor, &plan_hash, expires_at)
        })
    })
    .await
}
#[tauri::command]
pub async fn execution_verification_revoke(
    window: tauri::Window,
    project_id: String,
    task_id: String,
    plan_hash: String,
    authorization_id: String,
) -> Result<(), String> {
    let actor = TrustedMain::from_window(&window)?;
    // The active handle was bound to this exact task/plan/authorization at launch.
    // Stop it before DB admission or any potentially slow currentness read.
    if let Some(run) = active()
        .lock()
        .map_err(|_| "VERIFICATION_ACTIVE_LOCK_UNAVAILABLE")?
        .get(&(project_id.clone(), task_id.clone()))
    {
        if run.plan == plan_hash && run.authorization == authorization_id {
            run.cancel.store(true, Ordering::Release);
        }
    }
    blocking(move || {
        with_independent_conn(|conn| {
            verifier::revoke_task_authorization(
                conn,
                &actor,
                &project_id,
                &task_id,
                &plan_hash,
                &authorization_id,
            )
        })
    })
    .await
}

struct ActiveLease {
    key: TaskKey,
    cancel: Arc<AtomicBool>,
}
impl Drop for ActiveLease {
    fn drop(&mut self) {
        if let Ok(mut runs) = active().lock() {
            if runs
                .get(&self.key)
                .is_some_and(|run| Arc::ptr_eq(&run.cancel, &self.cancel))
            {
                runs.remove(&self.key);
            }
        }
    }
}
#[tauri::command]
pub async fn execution_verification_run(
    window: tauri::Window,
    project_id: String,
    task_id: String,
    plan_hash: String,
    authorization_id: String,
) -> Result<String, String> {
    let _actor = TrustedMain::from_window(&window)?;
    blocking(move || {
        with_independent_conn(|conn| {
            owned_authorization(conn, &project_id, &task_id, &plan_hash, &authorization_id)
        })?;
        let key = (project_id, task_id);
        let cancel = Arc::new(AtomicBool::new(false));
        {
            let mut runs = active()
                .lock()
                .map_err(|_| "VERIFICATION_ACTIVE_LOCK_UNAVAILABLE")?;
            if runs.contains_key(&key) {
                return Err("VERIFICATION_ALREADY_IN_PROGRESS".into());
            }
            runs.insert(
                key.clone(),
                ActiveRun {
                    plan: plan_hash.clone(),
                    authorization: authorization_id.clone(),
                    cancel: cancel.clone(),
                },
            );
        }
        let _lease = ActiveLease {
            key,
            cancel: cancel.clone(),
        };
        // No application connection guard survives into the real child process.
        // The production verifier durably claims and validates this original launch.
        verifier::run_authorized(
            &VerificationStore::application(),
            &plan_hash,
            &authorization_id,
            cancel,
        )
    })
    .await
}

#[derive(Debug, Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct ReviewSubmission {
    obligation_id: String,
    method_ref: String,
    outcome: String,
    summary: String,
    evidence_files: Vec<String>,
    design_files: Vec<String>,
    software_files: Vec<String>,
    design_conditions: Option<delivery::VisualConditions>,
    software_conditions: Option<delivery::VisualConditions>,
    open_differences: Vec<String>,
}
#[tauri::command]
pub async fn execution_verification_review(
    window: tauri::WebviewWindow,
    project_id: String,
    task_id: String,
    expected_binding_hash: String,
    input: ReviewSubmission,
) -> Result<String, String> {
    if window.label() != "main" {
        return Err("VERIFIER_TRUSTED_MAIN_REQUIRED".into());
    }
    let review = delivery::ReviewInput {
        obligation_id: input.obligation_id,
        method_ref: input.method_ref,
        outcome: input.outcome,
        summary: input.summary,
        decision_ref: crate::models::new_id("trusted-main-verification-review"),
        evidence_files: input.evidence_files,
        design_files: input.design_files,
        software_files: input.software_files,
        design_conditions: input.design_conditions,
        software_conditions: input.software_conditions,
        open_differences: input.open_differences,
    };
    blocking(move || {
        delivery::execution_delivery_review(
            window,
            project_id,
            task_id,
            expected_binding_hash,
            review,
        )
    })
    .await
}
#[tauri::command]
pub async fn execution_verification_settle(
    window: tauri::Window,
    input: worker::TechnicalSettlementInput,
) -> Result<Value, String> {
    let actor = TrustedMain::from_window(&window)?;
    blocking(move || {
        with_conn(|conn| {
            let task = worker::settle_verified_task(conn, &actor, &input)?;
            serde_json::to_value(task).map_err(|e| e.to_string())
        })
    })
    .await
}
