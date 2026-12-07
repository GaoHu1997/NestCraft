//! GUI command adapters under servers::deployment::gui; selectors are revalidated against DB;
//! these commands never accept approved/trusted/ticket/connection or arbitrary host.
use super as domain;
use domain::{contract::DeploymentSpecV2, BoundDeployment, DeploymentSelection};
use rusqlite::Connection;
use serde::{Deserialize, Serialize};
use serde_json::{json, Value};
use std::collections::BTreeMap;
use std::sync::{Mutex, OnceLock};
#[derive(Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct DeploymentScope {
    project_id: String,
    session_id: String,
    host_id: String,
    binding_id: Option<String>,
    selection: Option<DeploymentSelection>,
}
// Only the backend can mint these values. They are not stored in localStorage.
#[derive(Clone)]
pub(crate) struct LeaseFence {
    window: String,
    host: String,
    token: String,
}
struct Lease {
    token: String,
    project: String,
    session: String,
    snapshot: Value,
    expires: i64,
}
struct Slot {
    selection: String,
    lease: Option<Lease>,
}
static SCOPES: OnceLock<Mutex<BTreeMap<(String, String), Slot>>> = OnceLock::new();
fn scopes() -> &'static Mutex<BTreeMap<(String, String), Slot>> {
    SCOPES.get_or_init(Default::default)
}
fn snapshot(c: &Connection, project: &str, session: &str, host: &str) -> Result<Value, String> {
    let row:(Option<String>,Option<String>,Option<String>,String,String,String)=c.query_row(
        "SELECT s.projectId,s.serverId,s.permissionMode,s.sessionRole,s.runner,p.rootUri FROM session s JOIN project p ON p.id=s.projectId WHERE s.id=?1", [session],
        |r|Ok((r.get(0)?,r.get(1)?,r.get(2)?,r.get(3)?,r.get(4)?,r.get(5)?))).map_err(|_|"scope_session_missing_or_foreign")?;
    if row.0.as_deref() != Some(project)
        || row.1.as_deref().is_some_and(|h| h != host)
        || row.3 != "ordinary"
    {
        return Err("scope_mismatch".into());
    }
    if !matches!(
        row.2.as_deref(),
        None | Some("default" | "agent" | "auto" | "full" | "limited")
    ) {
        return Err("scope_permission_denied".into());
    }
    if !crate::commands::ai_tools::tool_enabled(c, "workbench.server_prepare_deploy")
        || !crate::commands::ai_tools::tool_enabled(
            c,
            "workbench.server_prepare_software_deployment",
        )
        || !crate::commands::ai_tools::tool_enabled(c, "workbench.server_operation_status")
    {
        return Err("tool_disabled".into());
    }
    Ok(json!([row, domain::check_scope_host(c, host)?]))
}
pub(crate) fn check_lease(c: &Connection, fence: &LeaseFence) -> Result<(), String> {
    check_lease_in(c, fence, None)
}
/// Check the exact lease and request scope under one registry lock.
fn check_lease_in(
    c: &Connection,
    fence: &LeaseFence,
    scope: Option<(&str, &str, &str)>,
) -> Result<(), String> {
    let mut registry = scopes().lock().map_err(|_| "scope_registry")?;
    let slot = registry
        .get_mut(&(fence.window.clone(), fence.host.clone()))
        .ok_or("scope_revoked")?;
    let lease = slot.lease.as_ref().ok_or("scope_revoked")?;
    if lease.token != fence.token {
        return Err("scope_revoked".into());
    }
    if scope.is_some_and(|(project, session, host)| {
        lease.project != project || lease.session != session || fence.host != host
    }) {
        return Err("scope_mismatch".into());
    }
    let valid = lease.expires > domain::time()
        && snapshot(c, &lease.project, &lease.session, &fence.host)
            .map(|value| value == lease.snapshot)
            .unwrap_or(false);
    if !valid {
        slot.lease = None;
        return Err("scope_changed_or_expired".into());
    }
    Ok(())
}
/// Prove that the opaque lease and the BoundDeployment fields are the same
/// host/session/project before entering the typed GUI approval transaction.
pub(crate) fn check_lease_scope(
    c: &Connection,
    fence: &LeaseFence,
    project: &str,
    session: &str,
    host: &str,
) -> Result<(), String> {
    check_lease_in(c, fence, Some((project, session, host)))
}
impl DeploymentScope {
    fn bind(
        &self,
        window: &tauri::WebviewWindow,
        local_read: bool,
        plan: Option<&str>,
    ) -> Result<BoundDeployment, String> {
        let g = crate::db::conn()?;
        let c = g.as_ref().ok_or("db_not_initialized")?;
        self.bind_in(c, window.label(), local_read, plan)
    }
    fn bind_in(
        &self,
        c: &Connection,
        window: &str,
        local_read: bool,
        plan: Option<&str>,
    ) -> Result<BoundDeployment, String> {
        if let Some(selection) = &self.selection {
            if !local_read
                || self.binding_id.is_some()
                || plan != Some(selection.plan_id.as_str())
                || self.project_id != selection.project_id
                || self.session_id != selection.session_id
                || self.host_id != selection.host_id
            {
                return Err("readonly_selection".into());
            }
            return domain::selection_scope(c, selection);
        }
        let token = self.binding_id.as_ref().ok_or("scope_binding_required")?;
        let fence = LeaseFence {
            window: window.into(),
            host: self.host_id.clone(),
            token: token.clone(),
        };
        check_lease_scope(c, &fence, &self.project_id, &self.session_id, &self.host_id)?;
        Ok(BoundDeployment {
            project: self.project_id.clone(),
            session: self.session_id.clone(),
            host: self.host_id.clone(),
            origin: domain::DeploymentOrigin::Desktop(fence),
        })
    }
}
#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub struct ScopeCandidate {
    project_id: String,
    project_name: String,
    session_id: String,
    session_title: String,
    permission_mode: Option<String>,
    same_host: bool,
    can_write: bool,
}
const CANDIDATES_SQL:&str="SELECT p.id,p.name,s.id,s.title,s.permissionMode,s.serverId=?1 FROM session s JOIN project p ON p.id=s.projectId WHERE (s.serverId IS NULL OR s.serverId=?1) AND s.sessionRole='ordinary' ORDER BY (s.serverId=?1) DESC,s.updatedAt DESC,s.id DESC LIMIT 100";
#[tauri::command]
pub fn server_deployment_scope_candidates(host_id: String) -> Result<Vec<ScopeCandidate>, String> {
    let g = crate::db::conn()?;
    let c = g.as_ref().ok_or("db_not_initialized")?;
    domain::check_scope_host(c, &host_id)?;
    let enabled = crate::commands::ai_tools::tool_enabled(c, "workbench.server_prepare_deploy")
        && crate::commands::ai_tools::tool_enabled(
            c,
            "workbench.server_prepare_software_deployment",
        )
        && crate::commands::ai_tools::tool_enabled(c, "workbench.server_operation_status");
    let mut q = c.prepare(CANDIDATES_SQL).map_err(|e| e.to_string())?;
    let rows = q
        .query_map([host_id], |r| {
            let mode: Option<String> = r.get(4)?;
            Ok(ScopeCandidate {
                project_id: r.get(0)?,
                project_name: r.get(1)?,
                session_id: r.get(2)?,
                session_title: r.get(3)?,
                same_host: r.get::<_, Option<bool>>(5)?.unwrap_or(false),
                can_write: enabled
                    && matches!(
                        mode.as_deref(),
                        None | Some("default" | "agent" | "auto" | "full" | "limited")
                    ),
                permission_mode: mode,
            })
        })
        .map_err(|e| e.to_string())?;
    rows.collect::<Result<Vec<_>, _>>()
        .map_err(|e| e.to_string())
}
#[tauri::command]
pub fn server_deployment_scope_begin(
    window: tauri::WebviewWindow,
    host_id: String,
) -> Result<Value, String> {
    // Same lock order as each local operation: DB, then scope registry. A begin
    // cannot revoke halfway through an already authorized local commit.
    let guard = crate::db::conn()?;
    let _connection = guard.as_ref().ok_or("db_not_initialized")?;
    begin_scope(window.label(), &host_id)
}
fn begin_scope(window: &str, host_id: &str) -> Result<Value, String> {
    let selection = domain::nonce()?;
    scopes().lock().map_err(|_| "scope_registry")?.insert(
        (window.into(), host_id.into()),
        Slot {
            selection: selection.clone(),
            lease: None,
        },
    );
    Ok(json!({"selectionId":selection}))
}
#[tauri::command]
pub fn server_deployment_scope_bind(
    window: tauri::WebviewWindow,
    host_id: String,
    selection_id: String,
    session_id: String,
) -> Result<Value, String> {
    let g = crate::db::conn()?;
    let c = g.as_ref().ok_or("db_not_initialized")?;
    bind_scope(c, window.label(), &host_id, &selection_id, &session_id)
}
fn bind_scope(
    c: &Connection,
    window: &str,
    host_id: &str,
    selection_id: &str,
    session_id: &str,
) -> Result<Value, String> {
    let project: String = c
        .query_row(
            "SELECT projectId FROM session WHERE id=?1",
            [&session_id],
            |r| r.get(0),
        )
        .map_err(|_| "scope_session_missing_or_foreign")?;
    let value = snapshot(c, &project, session_id, host_id)?;
    let mut registry = scopes().lock().map_err(|_| "scope_registry")?;
    let slot = registry
        .get_mut(&(window.into(), host_id.into()))
        .ok_or("scope_selection_expired")?;
    if slot.selection != selection_id || slot.lease.is_some() {
        return Err("scope_selection_expired".into());
    }
    let token = domain::nonce()?;
    let expires = domain::time() + 30 * 60 * 1000;
    slot.lease = Some(Lease {
        token: token.clone(),
        project: project.clone(),
        session: session_id.into(),
        snapshot: value,
        expires,
    });
    let (project_name, session_title): (String, String) = c
        .query_row(
            "SELECT p.name,s.title FROM session s JOIN project p ON p.id=s.projectId WHERE s.id=?1",
            [&session_id],
            |r| Ok((r.get(0)?, r.get(1)?)),
        )
        .map_err(|e| e.to_string())?;
    Ok(
        json!({"scope":{"projectId":project,"sessionId":session_id,"hostId":host_id,"bindingId":token},"projectName":project_name,"sessionTitle":session_title,"writeAllowed":true,"expiresAt":expires}),
    )
}
#[tauri::command]
pub fn server_deployment_selection(selection: DeploymentSelection) -> Result<Value, String> {
    domain::deployment_selection(&selection)
}
#[tauri::command]
pub fn server_deployment_list(
    window: tauri::WebviewWindow,
    scope: DeploymentScope,
) -> Result<Value, String> {
    {
        if scope.selection.is_some() {
            return Err("use_readonly_selection".into());
        }
        domain::list_deployments(&scope.bind(&window, true, None)?)
    }
}
#[tauri::command]
pub fn server_deployment_plan(
    window: tauri::WebviewWindow,
    scope: DeploymentScope,
    plan_id: String,
) -> Result<Value, String> {
    domain::deployment_plan(&scope.bind(&window, true, Some(&plan_id))?, &plan_id)
}
#[tauri::command]
pub fn server_deployment_prepare(
    window: tauri::WebviewWindow,
    scope: DeploymentScope,
    operation_id: String,
    deployment_spec: DeploymentSpecV2,
) -> Result<Value, String> {
    let bound = scope.bind(&window, false, None)?;
    domain::prepare_with_registered_runner(&bound, &operation_id, deployment_spec)
}
#[tauri::command]
pub fn server_deployment_request_approval(
    window: tauri::WebviewWindow,
    scope: DeploymentScope,
    plan_id: String,
) -> Result<Value, String> {
    let bound = scope.bind(&window, false, None)?;
    domain::request_bound_approval(&bound, &plan_id)
}
#[tauri::command]
pub fn server_deployment_status(
    window: tauri::WebviewWindow,
    scope: DeploymentScope,
    plan_id: String,
    after_sequence: u64,
    limit: u32,
) -> Result<Value, String> {
    domain::deployment_status(
        &scope.bind(&window, true, Some(&plan_id))?,
        &plan_id,
        after_sequence,
        limit,
    )
}
#[tauri::command]
pub async fn server_deployment_reconcile(
    window: tauri::WebviewWindow,
    scope: DeploymentScope,
    plan_id: String,
    expected_revision: u64,
) -> Result<Value, String> {
    let bound = scope.bind(&window, false, None)?;
    tauri::async_runtime::spawn_blocking(move || {
        domain::reconcile_bound_desktop(&bound, &plan_id, expected_revision)
    })
    .await
    .map_err(|e| e.to_string())?
}
#[tauri::command]
pub async fn server_deployment_cancel(
    window: tauri::WebviewWindow,
    scope: DeploymentScope,
    plan_id: String,
    expected_revision: u64,
) -> Result<Value, String> {
    let bound = scope.bind(&window, false, None)?;
    tauri::async_runtime::spawn_blocking(move || {
        domain::cancel_bound_original(&bound, &plan_id, expected_revision)
    })
    .await
    .map_err(|e| e.to_string())?
}

#[tauri::command]
pub fn server_deployment_context(
    window: tauri::WebviewWindow,
    scope: DeploymentScope,
) -> Result<Value, String> {
    let bound = scope.bind(&window, false, None)?;
    let mut value = domain::deployment_context(&bound)?;
    value["scope"] = json!({"projectId":scope.project_id,"sessionId":scope.session_id,"hostId":scope.host_id,"bindingId":scope.binding_id});
    Ok(value)
}

#[cfg(test)]
pub(super) fn test_bound_desktop(c: &Connection, host: &str, session: &str) -> BoundDeployment {
    let window = crate::models::new_id("desktop-recovery-test");
    let selection = begin_scope(&window, host).unwrap();
    let binding = bind_scope(
        c,
        &window,
        host,
        selection["selectionId"].as_str().unwrap(),
        session,
    )
    .unwrap();
    let scope: DeploymentScope = serde_json::from_value(binding["scope"].clone()).unwrap();
    scope.bind_in(c, &window, false, None).unwrap()
}

#[cfg(test)]
mod scope_binding_tests {
    use super::*;
    fn fixture() -> (Connection, String) {
        let c = Connection::open_in_memory().unwrap();
        c.execute_batch(r#"
          CREATE TABLE project(id TEXT PRIMARY KEY,name TEXT,rootUri TEXT);
          INSERT INTO project VALUES('p','Project','C:/fixture/p'),('q','Other','C:/fixture/q');
          CREATE TABLE session(id TEXT PRIMARY KEY,projectId TEXT,serverId TEXT,title TEXT,permissionMode TEXT,sessionRole TEXT,runner TEXT,updatedAt INTEGER,featureId TEXT);
          INSERT INTO session(id,projectId,serverId,title,permissionMode,sessionRole,runner,updatedAt) VALUES('s','p','h','Deploy','limited','ordinary','platform',1),
          ('free','p',NULL,'Project chat','full','ordinary','platform',2),
          ('foreign','p','other','Foreign','full','ordinary','platform',3);
          CREATE TABLE server_host(id TEXT PRIMARY KEY,name TEXT,host TEXT,port INTEGER,username TEXT,authType TEXT);
          INSERT INTO server_host VALUES('h','Host','192.0.2.17',22,'deploy','none');
          CREATE TABLE server_operation_epoch(hostId TEXT PRIMARY KEY,epoch INTEGER);
          CREATE TABLE capability(kind TEXT,name TEXT,enabled INTEGER);
        "#).unwrap();
        crate::ssh::trust::migrate(&c).unwrap();
        c.execute("INSERT INTO ssh_host_trust VALUES(?1,'192.0.2.17',22,'deploy','fixture-fingerprint',1,'r1')",[r#"["192.0.2.17",22,"deploy"]"#]).unwrap();
        (c, crate::models::new_id("binding-test-window"))
    }
    fn select(c: &Connection, w: &str, s: &str) -> DeploymentScope {
        let id = begin_scope(w, "h").unwrap()["selectionId"]
            .as_str()
            .unwrap()
            .to_string();
        serde_json::from_value(bind_scope(c, w, "h", &id, s).unwrap()["scope"].clone()).unwrap()
    }
    #[test]
    fn mints_exact_scope_from_local_session_and_accepts_unbound_project_chat() {
        let (c, w) = fixture();
        let scope = select(&c, &w, "free");
        assert_eq!(scope.project_id, "p");
        assert_eq!(scope.host_id, "h");
        assert_eq!(scope.binding_id.as_ref().unwrap().len(), 64);
        assert!(scope.bind_in(&c, &w, false, None).is_ok());
        let host: Option<String> = c
            .query_row("SELECT serverId FROM session WHERE id='free'", [], |r| {
                r.get(0)
            })
            .unwrap();
        assert!(host.is_none());
    }
    #[test]
    fn foreign_missing_and_empty_session_are_denied() {
        let (c, w) = fixture();
        for session in ["foreign", "missing", ""] {
            let id = begin_scope(&w, "h").unwrap()["selectionId"]
                .as_str()
                .unwrap()
                .to_string();
            assert!(bind_scope(&c, &w, "h", &id, session).is_err());
        }
    }
    #[test]
    fn forged_token_project_session_host_or_window_is_denied() {
        let (c, w) = fixture();
        let raw =
            serde_json::json!({"projectId":"p","sessionId":"s","hostId":"h","bindingId":"fake"});
        assert!(serde_json::from_value::<DeploymentScope>(raw)
            .unwrap()
            .bind_in(&c, &w, false, None)
            .is_err());
        for field in ["projectId", "sessionId", "hostId", "bindingId"] {
            let scope = select(&c, &w, "s");
            let mut value =
                json!({"projectId":"p","sessionId":"s","hostId":"h","bindingId":scope.binding_id});
            value[field] = json!("foreign");
            assert!(serde_json::from_value::<DeploymentScope>(value)
                .unwrap()
                .bind_in(&c, &w, false, None)
                .is_err());
        }
        let scope = select(&c, &w, "s");
        assert!(scope.bind_in(&c, "other-window", false, None).is_err());
    }
    #[test]
    fn replacement_refresh_and_late_bind_revoke_old_capability() {
        let (c, w) = fixture();
        let first = begin_scope(&w, "h").unwrap()["selectionId"]
            .as_str()
            .unwrap()
            .to_string();
        let second = begin_scope(&w, "h").unwrap()["selectionId"]
            .as_str()
            .unwrap()
            .to_string();
        assert!(bind_scope(&c, &w, "h", &first, "s").is_err());
        let scope: DeploymentScope =
            serde_json::from_value(bind_scope(&c, &w, "h", &second, "s").unwrap()["scope"].clone())
                .unwrap();
        let bound = scope.bind_in(&c, &w, false, None).unwrap();
        begin_scope(&w, "h").unwrap();
        assert!(scope.bind_in(&c, &w, false, None).is_err());
        assert!(bound
            .check(&c, true, "workbench.server_prepare_deploy")
            .is_err());
    }
    #[test]
    fn permission_revoke_invalidates_existing_bound_operation() {
        for mode in ["readonly", "plan", "unknown"] {
            let (c, w) = fixture();
            let scope = select(&c, &w, "s");
            let bound = scope.bind_in(&c, &w, false, None).unwrap();
            c.execute("UPDATE session SET permissionMode=?1 WHERE id='s'", [mode])
                .unwrap();
            assert!(bound
                .check(&c, true, "workbench.server_prepare_deploy")
                .is_err());
            assert!(scope.bind_in(&c, &w, false, None).is_err());
        }
    }
    #[test]
    fn project_host_role_and_root_changes_are_denied() {
        for sql in [
            "UPDATE session SET projectId='q' WHERE id='s'",
            "UPDATE session SET serverId='other' WHERE id='s'",
            "UPDATE session SET sessionRole='executor' WHERE id='s'",
            "UPDATE project SET rootUri='C:/changed' WHERE id='p'",
            "DELETE FROM session WHERE id='s'",
            "DELETE FROM server_host WHERE id='h'",
        ] {
            let (c, w) = fixture();
            let scope = select(&c, &w, "s");
            c.execute_batch(sql).unwrap();
            assert!(scope.bind_in(&c, &w, false, None).is_err(), "{sql}");
        }
    }
    #[test]
    fn trust_key_epoch_and_tool_revocation_are_denied() {
        for sql in [
            "DELETE FROM ssh_host_trust",
            "UPDATE ssh_host_trust SET fingerprint='changed',revision='r2'",
            "INSERT INTO server_operation_epoch VALUES('h',1)",
            "INSERT INTO capability VALUES('tool','workbench.server_prepare_deploy',0)",
            "INSERT INTO capability VALUES('tool','workbench.server_operation_status',0)",
        ] {
            let (c, w) = fixture();
            let scope = select(&c, &w, "s");
            c.execute_batch(sql).unwrap();
            assert!(scope.bind_in(&c, &w, false, None).is_err(), "{sql}");
        }
    }
    #[test]
    fn software_prepare_and_approval_require_their_own_switches() {
        for tool in [
            "workbench.server_prepare_software_deployment",
            "workbench.server_request_deployment_approval",
        ] {
            let (c, w) = fixture();
            let scope = select(&c, &w, "s");
            let bound = scope.bind_in(&c, &w, false, None).unwrap();
            assert!(domain::check_software_prepare(&c, &bound).is_ok());
            assert!(bound
                .check(&c, true, "workbench.server_request_deployment_approval")
                .is_ok());
            c.execute("INSERT INTO capability VALUES('tool',?1,0)", [tool])
                .unwrap();
            assert!(
                domain::check_software_prepare(&c, &bound)
                    .and_then(|_| bound.check(
                        &c,
                        true,
                        "workbench.server_request_deployment_approval"
                    ))
                    .is_err(),
                "{tool}"
            );
        }
    }
    #[test]
    fn readonly_mode_rejects_reconcile_write_gate_before_any_original_arc_use() {
        let (c, w) = fixture();
        let scope = select(&c, &w, "s");
        let bound = scope.bind_in(&c, &w, false, None).unwrap();
        c.execute(
            "UPDATE session SET permissionMode='readonly' WHERE id='s'",
            [],
        )
        .unwrap();
        assert!(bound
            .check(&c, true, "workbench.server_reconcile_deployment")
            .is_err());
    }
    #[test]
    fn expired_lease_cannot_be_used_or_refreshed_by_context() {
        let (c, w) = fixture();
        let scope = select(&c, &w, "s");
        scopes()
            .lock()
            .unwrap()
            .get_mut(&(w.clone(), "h".into()))
            .unwrap()
            .lease
            .as_mut()
            .unwrap()
            .expires = 0;
        assert!(scope.bind_in(&c, &w, false, None).is_err());
        assert!(scope.bind_in(&c, &w, false, None).is_err());
    }
    #[test]
    fn approval_selection_cannot_be_promoted_into_write_or_remote_context() {
        let (c, w) = fixture();
        let scope:DeploymentScope=serde_json::from_value(json!({"projectId":"p","sessionId":"s","hostId":"h","selection":{"projectId":"p","sessionId":"s","hostId":"h","planId":"plan","jobId":"job","requestId":"a"}})).unwrap();
        assert!(scope.bind_in(&c, &w, false, None).is_err());
        assert!(scope.bind_in(&c, &w, true, Some("other-plan")).is_err());
    }
}
