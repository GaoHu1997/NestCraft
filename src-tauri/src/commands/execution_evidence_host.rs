//! FEAT-020 desktop IPC for independent, evidence-only stages.
//! This surface never starts a CLI or changes Task/Attempt/Story acceptance.
use super::execution::{
    authority,
    evidence::{
        self, EvidenceAssessment, EvidenceStore, PrepareRequest, PreparedPlan, ProofInput,
        RequestProjection, RunView, TrustedEvidenceActor, TrustedEvidenceReader,
    },
};
use rusqlite::Connection;
use serde::{de::DeserializeOwned, Deserialize};
use serde_json::Value;
use std::{
    path::{Path, PathBuf},
    sync::Mutex,
};
use tauri::ipc::{InvokeBody, Request};

static INITIALIZED: Mutex<bool> = Mutex::new(false);

async fn blocking<T: Send + 'static>(
    f: impl FnOnce() -> Result<T, String> + Send + 'static,
) -> Result<T, String> {
    tauri::async_runtime::spawn_blocking(f)
        .await
        .map_err(|e| format!("EVIDENCE_HOST_RESPONSE_UNKNOWN:{e}"))?
}
fn restrict_query(c: &Connection) -> Result<(), String> {
    c.execute_batch("PRAGMA query_only=ON;")
        .map_err(|e| e.to_string())
}
fn connect(write: bool) -> Result<Connection, String> {
    let c = crate::db::knowledge_connection()?;
    if !write {
        restrict_query(&c)?;
    }
    Ok(c)
}
fn evidence_root() -> Result<PathBuf, String> {
    Ok(crate::storage_layout::active_root()?
        .join("execution")
        .join("evidence-only"))
}
fn existing_store(c: &Connection, project: &str) -> Result<EvidenceStore, String> {
    EvidenceStore::open_read_only(&evidence_root()?, &authority::project_root(c, project)?)
}
fn task_exists(c: &Connection, project: &str, task: &str) -> Result<(), String> {
    let found: bool = c
        .query_row(
            "SELECT EXISTS(SELECT 1 FROM execution_task WHERE projectId=?1 AND id=?2)",
            rusqlite::params![project, task],
            |r| r.get(0),
        )
        .map_err(|e| e.to_string())?;
    if found {
        Ok(())
    } else {
        Err("EVIDENCE_TASK_NOT_IN_PROJECT".into())
    }
}
fn store_for_task_query(
    c: &Connection,
    root: &Path,
    project: &str,
) -> Result<Option<EvidenceStore>, String> {
    match std::fs::symlink_metadata(root) {
        Ok(_) => {
            EvidenceStore::open_read_only(root, &authority::project_root(c, project)?).map(Some)
        }
        Err(e) if e.kind() == std::io::ErrorKind::NotFound => Ok(None),
        Err(_) => Err("EVIDENCE_ONLY_STORE_UNAVAILABLE".into()),
    }
}
fn initialize_once(
    state: &Mutex<bool>,
    open: impl FnOnce() -> Result<Connection, String>,
) -> Result<(), String> {
    let mut initialized = state
        .lock()
        .map_err(|_| "EVIDENCE_HOST_INIT_LOCK_UNAVAILABLE")?;
    if *initialized {
        return Ok(());
    }
    let c = open()?;
    evidence::ensure_schema(&c)?;
    evidence::recover_interrupted_evidence(&c)?;
    *initialized = true;
    Ok(())
}

/// Called once after the worker acquires the real desktop host lock. Queries
/// and stdio helpers never run recovery or change an in-flight stage.
pub(crate) fn initialize_host() -> Result<(), String> {
    initialize_once(&INITIALIZED, || connect(true))
}

fn input<T: DeserializeOwned>(body: &InvokeBody) -> Result<T, String> {
    let InvokeBody::Json(value) = body else {
        return Err("EVIDENCE_HOST_INVALID_INPUT".into());
    };
    T::deserialize(value).map_err(|_| "EVIDENCE_HOST_INVALID_INPUT".into())
}

// Deserialize the entire IPC payload, so unrecognized top-level fields are
// rejected as well as extra fields inside PrepareRequest or ProofInput.
macro_rules! ipc_input {
    ($name:ident { $($field:ident: $ty:ty),* $(,)? }) => {
        #[derive(Deserialize)]
        #[serde(rename_all = "camelCase", deny_unknown_fields)]
        struct $name { $($field: $ty),* }
    };
}
ipc_input!(TaskInput {
    project_id: String,
    task_id: String
});
ipc_input!(PrepareInput {
    request: PrepareRequest
});
ipc_input!(ConfirmInput {
    request: PrepareRequest,
    expected_plan_hash: String,
    expected_binding: String,
    expected_fence: i64,
    decision: String,
});
ipc_input!(StartInput {
    project_id: String,
    task_id: String,
    plan_hash: String,
    authorization_id: String,
    request_id: String,
    expected_binding: String,
});
ipc_input!(AppendInput {
    project_id: String,
    task_id: String,
    run_id: String,
    expected_revision: i64,
    input: ProofInput,
});
ipc_input!(ImportInput {
    project_id: String,
    task_id: String,
    run_id: String,
    expected_revision: i64,
    check_id: String,
});
ipc_input!(SettleInput {
    project_id: String,
    task_id: String,
    run_id: String,
    expected_revision: i64,
    expected_input_binding: String,
});
ipc_input!(PlanInput {
    project_id: String,
    task_id: String,
    plan_hash: String,
    include_history: bool,
});
ipc_input!(RunInput {
    project_id: String,
    task_id: String,
    run_id: String
});
ipc_input!(RequestInput {
    project_id: String,
    task_id: String,
    plan_hash: String,
    authorization_id: String,
    request_id: String,
});
ipc_input!(RevokeInput {
    project_id: String,
    task_id: String,
    plan_hash: String,
    authorization_id: String,
    decision: String,
});
ipc_input!(SourceInput {
    project_id: String,
    task_id: String,
    plan_hash: String,
    authorization_id: String,
    relative_uri: String,
    expected_byte_hash: String,
});

#[tauri::command]
pub async fn execution_evidence_get(
    window: tauri::Window,
    request: Request<'_>,
) -> Result<Value, String> {
    let i: TaskInput = input(request.body())?;
    let reader = TrustedEvidenceReader::from_window(&window)?;
    blocking(move || {
        let c = connect(false)?;
        task_exists(&c, &i.project_id, &i.task_id)?;
        let store = store_for_task_query(&c, &evidence_root()?, &i.project_id)?;
        // The list includes current plan details and the latest run per plan.
        // Load a bounded full run history only when explicitly requested below.
        evidence::query_evidence_only_task(
            &c,
            store.as_ref(),
            &reader,
            &i.project_id,
            &i.task_id,
            true,
        )
    })
    .await
}

#[tauri::command]
pub(crate) async fn execution_evidence_prepare(
    window: tauri::Window,
    request: Request<'_>,
) -> Result<PreparedPlan, String> {
    let i: PrepareInput = input(request.body())?;
    let _actor = TrustedEvidenceActor::from_window(&window)?;
    blocking(move || evidence::prepare_evidence_only_plan(&connect(false)?, &i.request)).await
}

#[tauri::command]
pub async fn execution_evidence_confirm(
    window: tauri::Window,
    request: Request<'_>,
) -> Result<String, String> {
    let i: ConfirmInput = input(request.body())?;
    let actor = TrustedEvidenceActor::from_window(&window)?;
    blocking(move || {
        let c = connect(true)?;
        task_exists(&c, &i.request.project_id, &i.request.task_id)?;
        let project_root = authority::project_root(&c, &i.request.project_id)?;
        let store = EvidenceStore::open(&evidence_root()?, &project_root)?;
        evidence::confirm_evidence_only_plan(
            &c,
            &store,
            &actor,
            &i.request,
            &i.expected_plan_hash,
            &i.expected_binding,
            i.expected_fence,
            &i.decision,
        )
    })
    .await
}

#[tauri::command]
pub(crate) async fn execution_evidence_start(
    window: tauri::Window,
    request: Request<'_>,
) -> Result<RunView, String> {
    let i: StartInput = input(request.body())?;
    let actor = TrustedEvidenceActor::from_window(&window)?;
    blocking(move || {
        let c = connect(true)?;
        evidence::validate_evidence_authorization_task(
            &c,
            &i.project_id,
            &i.task_id,
            &i.plan_hash,
            &i.authorization_id,
        )?;
        let store = existing_store(&c, &i.project_id)?;
        evidence::start_evidence_only_run(
            &c,
            &store,
            &actor,
            &i.project_id,
            &i.plan_hash,
            &i.authorization_id,
            &i.request_id,
            &i.expected_binding,
        )
    })
    .await
}

#[tauri::command]
pub async fn execution_evidence_append(
    window: tauri::Window,
    request: Request<'_>,
) -> Result<(String, i64), String> {
    let i: AppendInput = input(request.body())?;
    let actor = TrustedEvidenceActor::from_window(&window)?;
    blocking(move || {
        let c = connect(true)?;
        evidence::validate_evidence_run_task(&c, &i.project_id, &i.task_id, &i.run_id)?;
        let store = existing_store(&c, &i.project_id)?;
        evidence::append_evidence_proof(
            &c,
            &store,
            &actor,
            &i.project_id,
            &i.run_id,
            i.expected_revision,
            &i.input,
        )
    })
    .await
}

#[tauri::command]
pub async fn execution_evidence_import(
    window: tauri::Window,
    request: Request<'_>,
) -> Result<(String, i64), String> {
    let i: ImportInput = input(request.body())?;
    let actor = TrustedEvidenceActor::from_window(&window)?;
    blocking(move || {
        let c = connect(true)?;
        evidence::validate_evidence_run_task(&c, &i.project_id, &i.task_id, &i.run_id)?;
        let store = existing_store(&c, &i.project_id)?;
        evidence::import_candidate_evidence(
            &c,
            &store,
            &actor,
            &i.project_id,
            &i.run_id,
            i.expected_revision,
            &i.check_id,
        )
    })
    .await
}

#[tauri::command]
pub(crate) async fn execution_evidence_settle(
    window: tauri::Window,
    request: Request<'_>,
) -> Result<EvidenceAssessment, String> {
    let i: SettleInput = input(request.body())?;
    let actor = TrustedEvidenceActor::from_window(&window)?;
    blocking(move || {
        let c = connect(true)?;
        evidence::validate_evidence_run_task(&c, &i.project_id, &i.task_id, &i.run_id)?;
        let store = existing_store(&c, &i.project_id)?;
        evidence::settle_evidence_only_run(
            &c,
            &store,
            &actor,
            &i.project_id,
            &i.run_id,
            i.expected_revision,
            &i.expected_input_binding,
        )
    })
    .await
}

#[tauri::command]
pub async fn execution_evidence_query_plan(
    window: tauri::Window,
    request: Request<'_>,
) -> Result<Value, String> {
    let i: PlanInput = input(request.body())?;
    let actor = TrustedEvidenceActor::from_window(&window)?;
    blocking(move || {
        let c = connect(false)?;
        evidence::validate_evidence_plan_task(&c, &i.project_id, &i.task_id, &i.plan_hash)?;
        let store = existing_store(&c, &i.project_id)?;
        evidence::query_evidence_only_plan(
            &c,
            &store,
            &actor,
            &i.project_id,
            &i.plan_hash,
            i.include_history,
        )
    })
    .await
}

#[tauri::command]
pub(crate) async fn execution_evidence_query_run(
    window: tauri::Window,
    request: Request<'_>,
) -> Result<EvidenceAssessment, String> {
    let i: RunInput = input(request.body())?;
    let actor = TrustedEvidenceActor::from_window(&window)?;
    blocking(move || {
        let c = connect(false)?;
        evidence::validate_evidence_run_task(&c, &i.project_id, &i.task_id, &i.run_id)?;
        let store = existing_store(&c, &i.project_id)?;
        evidence::query_evidence_only_assessment(&c, &store, &actor, &i.project_id, &i.run_id)
    })
    .await
}

#[tauri::command]
pub(crate) async fn execution_evidence_query_request(
    window: tauri::Window,
    request: Request<'_>,
) -> Result<RequestProjection, String> {
    let i: RequestInput = input(request.body())?;
    let reader = TrustedEvidenceReader::from_window(&window)?;
    blocking(move || {
        let c = connect(false)?;
        evidence::query_evidence_only_request(
            &c,
            &reader,
            &i.project_id,
            &i.task_id,
            &i.plan_hash,
            &i.authorization_id,
            &i.request_id,
        )
    })
    .await
}

#[tauri::command]
pub async fn execution_evidence_revoke(
    window: tauri::Window,
    request: Request<'_>,
) -> Result<(), String> {
    let i: RevokeInput = input(request.body())?;
    let actor = TrustedEvidenceActor::from_window(&window)?;
    blocking(move || {
        let c = connect(true)?;
        // Scope check is index-only, even if source files are stale or absent.
        evidence::validate_evidence_authorization_task(
            &c,
            &i.project_id,
            &i.task_id,
            &i.plan_hash,
            &i.authorization_id,
        )?;
        evidence::revoke_evidence_only_authorization(
            &c,
            &actor,
            &i.project_id,
            &i.authorization_id,
            &i.plan_hash,
            &i.decision,
        )
    })
    .await
}

#[tauri::command]
pub async fn execution_evidence_read_source(
    window: tauri::Window,
    request: Request<'_>,
) -> Result<Vec<u8>, String> {
    let i: SourceInput = input(request.body())?;
    let actor = TrustedEvidenceActor::from_window(&window)?;
    blocking(move || {
        let c = connect(false)?;
        evidence::validate_evidence_authorization_task(
            &c,
            &i.project_id,
            &i.task_id,
            &i.plan_hash,
            &i.authorization_id,
        )?;
        let store = existing_store(&c, &i.project_id)?;
        evidence::read_frozen_evidence_source(
            &c,
            &store,
            &actor,
            &i.project_id,
            &i.plan_hash,
            &i.authorization_id,
            &i.relative_uri,
            &i.expected_byte_hash,
        )
    })
    .await
}

#[cfg(test)]
mod tests {
    use super::*;
    use serde_json::json;
    use std::sync::{
        atomic::{AtomicUsize, Ordering},
        Arc,
    };

    #[test]
    fn ipc_input_rejects_raw_and_unknown_fields() {
        let valid = InvokeBody::Json(json!({"projectId":"p","taskId":"t"}));
        let parsed: TaskInput = input(&valid).expect("valid task input");
        assert_eq!(
            (parsed.project_id, parsed.task_id),
            ("p".to_string(), "t".to_string())
        );
        let extra = InvokeBody::Json(json!({"projectId":"p","taskId":"t","actor":"forged"}));
        assert!(
            matches!(input::<TaskInput>(&extra), Err(error) if error == "EVIDENCE_HOST_INVALID_INPUT")
        );
        let raw = InvokeBody::Raw(vec![1, 2, 3]);
        assert!(
            matches!(input::<TaskInput>(&raw), Err(error) if error == "EVIDENCE_HOST_INVALID_INPUT")
        );
    }

    #[test]
    fn startup_initialization_runs_once_and_retries_after_failure() {
        let state = Mutex::new(false);
        let calls = Arc::new(AtomicUsize::new(0));
        let first = calls.clone();
        assert_eq!(
            initialize_once(&state, move || {
                first.fetch_add(1, Ordering::SeqCst);
                Err("temporary".into())
            }),
            Err("temporary".into())
        );
        let second = calls.clone();
        initialize_once(&state, move || {
            second.fetch_add(1, Ordering::SeqCst);
            Ok(rusqlite::Connection::open_in_memory().unwrap())
        })
        .expect("retry succeeds");
        let third = calls.clone();
        initialize_once(&state, move || {
            third.fetch_add(1, Ordering::SeqCst);
            Ok(rusqlite::Connection::open_in_memory().unwrap())
        })
        .expect("already initialized");
        assert_eq!(calls.load(Ordering::SeqCst), 2);
    }

    #[test]
    fn request_lookup_ipc_accepts_only_complete_original_identity() {
        let valid = json!({"projectId":"p","taskId":"t","planHash":"plan","authorizationId":"auth","requestId":"original"});
        let parsed: RequestInput = input(&InvokeBody::Json(valid.clone())).unwrap();
        assert_eq!(parsed.request_id, "original");
        assert_eq!(parsed.authorization_id, "auth");
        for forbidden in ["actor", "canOperate", "storeRoot", "recover", "state"] {
            let mut body = valid.clone();
            body[forbidden] = json!("forged");
            assert!(input::<RequestInput>(&InvokeBody::Json(body)).is_err());
        }
        for required in [
            "projectId",
            "taskId",
            "planHash",
            "authorizationId",
            "requestId",
        ] {
            let mut body = valid.clone();
            body.as_object_mut().unwrap().remove(required);
            assert!(input::<RequestInput>(&InvokeBody::Json(body)).is_err());
        }
        assert!(input::<RequestInput>(&InvokeBody::Raw(vec![1])).is_err());
    }
}
