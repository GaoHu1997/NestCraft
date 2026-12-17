//! CR-111 / FEAT-023: tools route to the single owner of each business operation.
use super::{project_kind, req_str, schema_obj, validate_context, ToolBoundary, ToolContext};
use crate::commands::{
    execution::worker::consumer_scope,
    execution_artifact_publications::{ai_read as publications, consumer_read},
    servers::{approvals, deployment},
    sync::{reverse_contract, reverse_host, reverse_review, reverse_semantic},
};
use rusqlite::{Connection, OptionalExtension};
use serde::{de::DeserializeOwned, Serialize};
use serde_json::{json, Value};

pub(super) const SNAPSHOT: &str = "reverse_source_snapshot";
pub(super) const SOURCE: &str = "reverse_source_read";
pub(super) const PROPOSE: &str = "reverse_propose_assisted";
pub(super) const REVISION: &str = "reverse_revision_read";
pub(super) const DEPLOY_PLAN: &str = "server_deployment_plan";
pub(super) const DEPLOY_STATUS: &str = "server_deployment_status";
pub(super) const DEPLOY_PREPARE: &str = "server_prepare_software_deployment";
pub(super) const DEPLOY_APPROVAL: &str = "server_request_deployment_approval";
pub(super) const DEPLOY_RECONCILE: &str = "server_reconcile_deployment";
pub(super) const DEPLOY_CANCEL: &str = "server_cancel_deployment";
pub(super) const PUB_LIST: &str = "artifact_publication_list";
pub(super) const PUB_DETAIL: &str = "artifact_publication_detail";
pub(super) const PUB_READ: &str = "artifact_publication_read";
const PUBLICATION_DENIED: &str = "PUBLICATION_NOT_FOUND_OR_NOT_AUTHORIZED";

fn publication_tool(name: &str) -> bool {
    matches!(name, PUB_LIST | PUB_DETAIL | PUB_READ)
}

/// CR-095 修订：普通会话与平台通道同源，享受全量已启用工具目录。
/// 执行会话（绑定 Feature）、受管 consumer 以及非 ordinary 角色仍按工具组
/// 默认目录裁剪，避免借普通会话的放行越界到 Feature/执行边界。
pub(crate) fn is_ordinary_session(c: &Connection, ctx: &ToolContext) -> bool {
    if ctx.execution_feature_id.is_some() || consumer_scope::is_managed_session(ctx) {
        return false;
    }
    let Some(session) = ctx.session_id.as_deref().filter(|id| !id.trim().is_empty()) else {
        return false;
    };
    c.query_row(
        "SELECT COALESCE(COALESCE(runner,'cli') IN ('cli','platform')
            AND sessionRole='ordinary' AND featureId IS NULL,0)
         FROM session WHERE id=?1",
        [session],
        |row| row.get::<_, bool>(0),
    )
    .unwrap_or(false)
}

fn artifacts_group() -> Option<&'static crate::commands::tool_groups::ToolGroup> {
    crate::commands::tool_groups::TOOL_GROUPS
        .iter()
        .find(|group| group.id == "artifacts")
}

/// The host's verified execution lease acts as a transient artifacts group.
/// Never load the group into SQLite: managed stdio uses a read-only connection.
pub(crate) fn managed_publication_names(
    c: &Connection,
    ctx: &ToolContext,
) -> Result<Option<std::collections::HashSet<&'static str>>, String> {
    if !consumer_scope::is_managed_session(ctx) {
        return Ok(None);
    }
    ctx.execution_scope(c)?.ok_or(PUBLICATION_DENIED)?;
    managed_publication_group_names().map(Some)
}

pub(super) fn managed_publication_group_names(
) -> Result<std::collections::HashSet<&'static str>, String> {
    let group = artifacts_group().ok_or("tool_group_not_loaded")?;
    Ok(group
        .tools
        .iter()
        .copied()
        .filter(|name| publication_tool(name) && consumer_scope::allows_managed_tool(name))
        .collect())
}

fn lookup(name: &str) -> Option<(&'static str, bool)> {
    Some(match name {
        SNAPSHOT => ("workbench.reverse_source_snapshot", true),
        SOURCE => ("workbench.reverse_source_read", false),
        PROPOSE => ("workbench.reverse_propose_assisted", true),
        REVISION => ("workbench.reverse_revision_read", false),
        DEPLOY_PLAN => ("workbench.server_deployment_plan", false),
        DEPLOY_STATUS => ("workbench.server_deployment_status", false),
        DEPLOY_PREPARE => ("workbench.server_prepare_software_deployment", true),
        DEPLOY_APPROVAL => ("workbench.server_request_deployment_approval", true),
        DEPLOY_RECONCILE => ("workbench.server_reconcile_deployment", true),
        DEPLOY_CANCEL => ("workbench.server_cancel_deployment", true),
        PUB_LIST => ("workbench.artifact_publication_list", false),
        PUB_DETAIL => ("workbench.artifact_publication_detail", false),
        PUB_READ => ("workbench.artifact_publication_read", false),
        _ => return None,
    })
}

fn gate(
    c: &Connection,
    ctx: &ToolContext,
    name: &str,
) -> Result<Option<consumer_read::ExecutionScope>, String> {
    gate_with_publication_scope(c, ctx, name, || ctx.execution_scope(c))
}

fn gate_with_publication_scope(
    c: &Connection,
    ctx: &ToolContext,
    name: &str,
    resolve_scope: impl FnOnce() -> Result<Option<consumer_read::ExecutionScope>, String>,
) -> Result<Option<consumer_read::ExecutionScope>, String> {
    let managed = consumer_scope::is_managed_session(ctx);
    if managed && !publication_tool(name) {
        return Err("EXECUTION_SCOPE_TOOL_DENIED".into());
    }
    let Some((registry, mutates)) = lookup(name) else {
        return Ok(None);
    };
    let project = ctx
        .project_id
        .as_deref()
        .filter(|id| !id.trim().is_empty())
        .ok_or("permission_denied")?;
    let session = ctx
        .session_id
        .as_deref()
        .filter(|id| !id.trim().is_empty())
        .ok_or("permission_denied")?;
    let (bound, mode, current_feature, role): (
        Option<String>,
        Option<String>,
        Option<String>,
        Option<String>,
    ) = c
        .query_row(
            "SELECT projectId,permissionMode,featureId,sessionRole FROM session WHERE id=?1",
            [session],
            |r| Ok((r.get(0)?, r.get(1)?, r.get(2)?, r.get(3)?)),
        )
        .map_err(|_| "permission_denied")?;
    if bound.as_deref() != Some(project)
        || mutates && matches!(mode.as_deref(), Some("readonly" | "plan"))
    {
        return Err("permission_denied".into());
    }
    // CR-130：平台会话把权限档位存为 platform:<mode>，需与普通会话档位一并在白名单内。
    if !matches!(
        mode.as_deref(),
        None | Some("default" | "readonly" | "plan" | "limited" | "agent" | "auto" | "full")
            | Some("platform:readonly" | "platform:limited" | "platform:full")
    ) {
        return Err("permission_denied".into());
    }
    let deploy = matches!(
        name,
        DEPLOY_PLAN
            | DEPLOY_STATUS
            | DEPLOY_PREPARE
            | DEPLOY_APPROVAL
            | DEPLOY_RECONCILE
            | DEPLOY_CANCEL
    );
    if deploy && role.as_deref() != Some("ordinary") {
        return Err("permission_denied".into());
    }
    if deploy && mutates && (ctx.execution_feature_id.is_some() || current_feature.is_some()) {
        return Err("permission_denied".into());
    }
    let kind = project_kind(c, Some(project));
    if kind.is_empty() || !deploy && kind != "code" {
        return Err("permission_denied".into());
    }
    // Only a verified current executor can use narrow reads. No other
    // Feature/session can borrow ordinary project publication authority.
    let scope = if publication_tool(name) {
        let scope = resolve_scope()?;
        match (&scope, managed, role.as_deref()) {
            (Some(_), true, Some("executor")) => {}
            (None, false, Some("ordinary"))
                if ctx.execution_feature_id.is_none() && current_feature.is_none() => {}
            _ => return Err(PUBLICATION_DENIED.into()),
        }
        scope
    } else {
        None
    };
    let master: Option<Option<String>> = c
        .query_row(
            "SELECT value FROM setting_default WHERE scope='global' AND key='aiTools.enabled'",
            [],
            |r| r.get(0),
        )
        .optional()
        .map_err(|e| e.to_string())?;
    if master.flatten().as_deref() == Some("0") {
        return Err("tool_disabled".into());
    }
    for id in std::iter::once(registry).chain(deploy.then_some("workbench.server_operation_status"))
    {
        let value: Option<i64> = c
            .query_row(
                "SELECT enabled FROM capability WHERE kind='tool' AND name=?1",
                [id],
                |r| r.get(0),
            )
            .optional()
            .map_err(|e| e.to_string())?;
        if value.is_some_and(|v| v != 1) {
            return Err("tool_disabled".into());
        }
    }
    Ok(scope)
}

pub(crate) fn catalog_allows(c: &Connection, ctx: &ToolContext, name: &str) -> bool {
    gate(c, ctx, name).is_ok()
}

/// Only the stdio list handler reuses the lease verified at this point in the request.
pub(super) fn scoped_catalog_allows(
    conn: &Connection,
    ctx: &ToolContext,
    name: &str,
    scope: &consumer_read::ExecutionScope,
) -> bool {
    publication_tool(name)
        && consumer_scope::allows_managed_tool(name)
        && gate_with_publication_scope(conn, ctx, name, || Ok(Some(scope.clone()))).is_ok()
}

fn authorize(
    c: &Connection,
    ctx: &ToolContext,
    name: &str,
    boundary: ToolBoundary,
) -> Result<Option<consumer_read::ExecutionScope>, String> {
    let scope = gate(c, ctx, name)?;
    let session = ctx.session_id.as_deref().ok_or("permission_denied")?;
    validate_context(c, ctx, session)?;
    let allowed = if scope.is_some() {
        consumer_scope::allows_managed_tool(name)
            && artifacts_group().is_some_and(|group| group.tools.contains(&name))
    } else if boundary == ToolBoundary::Trusted && ctx.execution_feature_id.is_none()
        && c.query_row(
            "SELECT COALESCE(runner='platform' AND sessionRole='ordinary' AND featureId IS NULL,0) FROM session WHERE id=?1",
            [session], |row| row.get::<_, bool>(0),
        ).map_err(|_| "permission_denied")?
    {
        // Ordinary platform calls already passed host approval/journaling;
        // authorization is checked by the business gate above.
        true
    } else if boundary == ToolBoundary::Stdio && is_ordinary_session(c, ctx) {
        // CR-095 修订：普通 stdio/CLI 会话与平台通道同源，已启用工具全部可见；
        // `gate` 已在前面核验总闸、单项开关、项目、权限和业务边界。
        crate::commands::tool_groups::all_tool_names().contains(name)
    } else {
        crate::commands::tool_groups::allowed_tool_names_for_session(
            c,
            &project_kind(c, ctx.project_id.as_deref()),
            Some(session),
        )?.contains(name)
    };
    if !allowed {
        return Err("tool_group_not_loaded".into());
    }
    Ok(scope)
}

/// For the transport's final result fence, after domain I/O is complete.
pub(crate) fn recheck_managed_publication(
    c: &Connection,
    ctx: &ToolContext,
    name: &str,
) -> Result<(), String> {
    if !publication_tool(name) || authorize(c, ctx, name, ToolBoundary::Stdio)?.is_none() {
        return Err(PUBLICATION_DENIED.into());
    }
    Ok(())
}

fn wire<T: Serialize>(value: T) -> Result<Value, String> {
    serde_json::to_value(value).map_err(|e| e.to_string())
}
fn input<T: DeserializeOwned>(args: Value) -> Result<T, String> {
    serde_json::from_value(args).map_err(|e| e.to_string())
}
fn analysis_error(e: reverse_contract::AnalysisError) -> String {
    // The domain defines the safe serialization; preserve every field in the MCP
    // text body and the platform tool error, including diagnosticId and phase.
    serde_json::to_string(&e).unwrap_or_else(|_| e.to_string())
}
fn source_error(code: &str) -> String {
    analysis_error(reverse_contract::AnalysisError::safe(
        code,
        reverse_contract::AnalysisPhase::Preflight,
    ))
}
fn hash(args: &Value, key: &str) -> Result<String, String> {
    let v = req_str(args, key)?;
    if !reverse_contract::valid_hash(&v) {
        return Err(source_error("ANALYSIS_SCOPE_CHANGED"));
    }
    Ok(v)
}
fn u32_value(args: &Value, key: &str, default: u32) -> Result<u32, String> {
    match args.get(key) {
        None => Ok(default),
        Some(v) => v
            .as_u64()
            .and_then(|v| u32::try_from(v).ok())
            .ok_or_else(|| format!("参数 {key} 超出范围")),
    }
}
fn u64_value(args: &Value, key: &str, default: u64) -> Result<u64, String> {
    args.get(key).map_or(Ok(default), |v| {
        v.as_u64().ok_or_else(|| format!("参数 {key} 超出范围"))
    })
}

pub(super) fn execute(
    ctx: &ToolContext,
    name: &str,
    args: &Value,
    boundary: ToolBoundary,
) -> Result<Value, String> {
    let guard = crate::db::conn()?;
    let c = guard.as_ref().ok_or("db not initialized")?;
    let scope = authorize(c, ctx, name, boundary)?;
    let project = ctx.project_id.as_deref().ok_or("permission_denied")?;
    let session = ctx.session_id.as_deref().ok_or("permission_denied")?;
    if matches!(
        name,
        DEPLOY_PLAN
            | DEPLOY_STATUS
            | DEPLOY_PREPARE
            | DEPLOY_APPROVAL
            | DEPLOY_RECONCILE
            | DEPLOY_CANCEL
    ) {
        // The deployment owner acquires the database lock and rechecks the
        // original status capability and bound plan/job scope itself.
        drop(guard);
        let host = req_str(args, "hostId")?;
        let plan = if name == DEPLOY_PREPARE {
            String::new()
        } else {
            req_str(args, "planId")?
        };
        let bound = if matches!(name, DEPLOY_PREPARE | DEPLOY_RECONCILE | DEPLOY_CANCEL) {
            deployment::BoundDeployment::from_ai_host_binding(ctx, &host)?
        } else {
            deployment::BoundDeployment::from_host_binding(project, session, &host)?
        };
        let result = match name {
            DEPLOY_PLAN => deployment::deployment_plan(&bound, &plan),
            DEPLOY_STATUS => deployment::deployment_status(
                &bound,
                &plan,
                u64_value(args, "afterSequence", 0)?,
                u32_value(args, "limit", 50)?,
            ),
            DEPLOY_PREPARE => {
                let operation = req_str(args, "operationId")?;
                let spec: deployment::contract::DeploymentSpecV2 =
                    input(args.get("spec").cloned().ok_or("缺少参数：spec")?)?;
                deployment::prepare_software_deployment_for_ai(&bound, &operation, spec)
            }
            DEPLOY_RECONCILE => deployment::reconcile_bound_ai_readonly(
                &bound,
                &plan,
                u64_value(args, "expectedRevision", 0)?,
            ),
            DEPLOY_CANCEL => deployment::cancel_bound_original(
                &bound,
                &plan,
                u64_value(args, "expectedRevision", 0)?,
            ),
            DEPLOY_APPROVAL => {
                let manifest_hash = req_str(args, "manifestHash")?;
                let guard = crate::db::conn()?;
                let c = guard.as_ref().ok_or("db not initialized")?;
                approvals::request_software_deployment_approval_scoped(
                    c,
                    &host,
                    &plan,
                    &manifest_hash,
                    ctx,
                )
                .map(|request_id| json!({"requestId": request_id, "state": "pending"}))
            }
            _ => unreachable!(),
        };
        // Preserve the domain error verbatim; only successful data needs a final fence.
        let value = result?;
        let final_fence = (|| {
            let guard = crate::db::conn()?;
            authorize(
                guard.as_ref().ok_or("db not initialized")?,
                ctx,
                name,
                boundary,
            )
        })();
        // A successful domain write may already be durable. Keep its record in
        // the domain without disclosing the body to a now-unauthorized caller.
        final_fence.map_err(|error| match name {
            DEPLOY_PREPARE | DEPLOY_APPROVAL | DEPLOY_RECONCILE | DEPLOY_CANCEL => {
                format!("OPERATION_UNKNOWN：{error}")
            }
            _ => error,
        })?;
        return Ok(value);
    }
    let result = match name {
        SNAPSHOT => {
            let cursor = args["cursor"].as_str();
            let (expected_id, expected_hash) =
                match (cursor, args.get("snapshotId"), args.get("manifestHash")) {
                    (None, None, None) => (None, None),
                    (Some(cursor), Some(_), Some(_)) => {
                        let id = hash(args, "snapshotId")?;
                        let digest = hash(args, "manifestHash")?;
                        if cursor.rsplit_once(':').map(|(prefix, _)| prefix)
                            != Some(digest.as_str())
                        {
                            return Err(source_error("ANALYSIS_SCOPE_CHANGED"));
                        }
                        (Some(id), Some(digest))
                    }
                    _ => return Err(source_error("ANALYSIS_SOURCE_RANGE")),
                };
            let page = reverse_host::ai_snapshot(c, project, cursor, u32_value(args, "limit", 50)?)
                .map_err(analysis_error)?;
            if expected_id.is_some_and(|v| v != page.snapshot.snapshot_id)
                || expected_hash.is_some_and(|v| v != page.snapshot.manifest_hash)
            {
                return Err(source_error("ANALYSIS_SCOPE_CHANGED"));
            }
            wire(page)
        }
        SOURCE => {
            let expected = hash(args, "sourceHash")?;
            let file = hash(args, "fileId")?; // opaque domain hash, not a path
            let page = reverse_host::ai_source(
                c,
                project,
                &hash(args, "snapshotId")?,
                &hash(args, "manifestHash")?,
                &file,
                u32_value(args, "startLine", 0)?,
                u32_value(args, "endLine", 0)?,
            )
            .map_err(analysis_error)?;
            if page.source_hash != expected || page.file_id != file {
                return Err(source_error("ANALYSIS_SCOPE_CHANGED"));
            }
            wire(page)
        }
        PROPOSE => {
            let mut owned = args.clone();
            owned["projectId"] = json!(project);
            let proposal: reverse_review::SaveReview = input(owned)?;
            wire(reverse_host::ai_propose(c, project, proposal).map_err(analysis_error)?)
        }
        REVISION => {
            let revision = args
                .get("revision")
                .map(|_| u64_value(args, "revision", 0))
                .transpose()?;
            reverse_host::ai_revision(c, project, &req_str(args, "draftId")?, revision)
                .map_err(analysis_error)
        }
        PUB_LIST => {
            let request = input(args.clone())?;
            wire(match &scope {
                Some(scope) => consumer_read::list(c, ctx, scope, &request)?,
                None => publications::list(c, ctx, &request)?,
            })
        }
        PUB_DETAIL => {
            let mut owned = args.clone();
            let revision = req_str(args, "expectedRevision")?;
            owned
                .as_object_mut()
                .ok_or("工具参数必须是对象")?
                .remove("expectedRevision");
            let request = input(owned)?;
            let detail = match &scope {
                Some(scope) => consumer_read::detail(c, ctx, scope, &request)?,
                None => publications::detail(c, ctx, &request)?,
            };
            if detail.summary.identity.producer.revision_id != revision {
                return Err(if scope.is_some() {
                    PUBLICATION_DENIED
                } else {
                    "PUBLICATION_PREVIEW_CHANGED"
                }
                .into());
            }
            wire(detail)
        }
        PUB_READ => {
            let request = input(args.clone())?;
            wire(match &scope {
                Some(scope) => consumer_read::read(c, ctx, scope, &request)?,
                None => publications::read(c, ctx, &request)?,
            })
        }
        _ => Err(format!("未知工具：{name}")),
    };
    // Domain I/O may overlap changes made by another SQLite connection. Do not
    // return a successful body after the host binding, mode, group or switch changed.
    let value = result?;
    authorize(c, ctx, name, boundary)?;
    Ok(value)
}

pub(super) fn schema(name: &str) -> Value {
    let text = || json!({"type":"string","minLength":1});
    let hash = || json!({"type":"string","pattern":"^sha256:[a-f0-9]{64}$"});
    let n = |min: u64, max: u64| json!({"type":"integer","minimum":min,"maximum":max});
    let page = || n(1, 100);
    let u32_max = u32::MAX as u64;
    let u64_schema = |minimum| json!({"type":"integer","minimum":minimum});
    let nullable_string = || json!({"type":["string","null"],"minLength":1});
    match name {
        SNAPSHOT => {
            let mut def = schema_obj(
                json!({"cursor":text(),"limit":page(),"snapshotId":hash(),"manifestHash":hash()}),
                &[],
            );
            def["dependentRequired"] = json!({"cursor":["snapshotId","manifestHash"],"snapshotId":["cursor","manifestHash"],"manifestHash":["cursor","snapshotId"]});
            def
        }
        SOURCE => schema_obj(
            json!({"snapshotId":hash(),"manifestHash":hash(),"fileId":hash(),"sourceHash":hash(),"startLine":n(1,u32_max),"endLine":n(1,u32_max)}),
            &[
                "snapshotId",
                "manifestHash",
                "fileId",
                "sourceHash",
                "startLine",
                "endLine",
            ],
        ),
        PROPOSE => assisted_schema(),
        REVISION => schema_obj(
            json!({"draftId":text(),"revision":u64_schema(1)}),
            &["draftId"],
        ),
        DEPLOY_PLAN => schema_obj(
            json!({"hostId":text(),"planId":text()}),
            &["hostId", "planId"],
        ),
        DEPLOY_STATUS => schema_obj(
            json!({"hostId":text(),"planId":text(),"afterSequence":u64_schema(0),"limit":page()}),
            &["hostId", "planId"],
        ),
        DEPLOY_PREPARE => schema_obj(
            json!({"hostId":text(),"operationId":text(),"spec":deployment_spec_schema()}),
            &["hostId", "operationId", "spec"],
        ),
        DEPLOY_APPROVAL => schema_obj(
            json!({"hostId":text(),"planId":text(),"manifestHash":{"type":"string","pattern":"^[a-f0-9]{64}$"}}),
            &["hostId", "planId", "manifestHash"],
        ),
        DEPLOY_RECONCILE | DEPLOY_CANCEL => schema_obj(
            json!({"hostId":text(),"planId":text(),"expectedRevision":u64_schema(0)}),
            &["hostId", "planId", "expectedRevision"],
        ),
        PUB_LIST => schema_obj(
            json!({"producerStoryId":nullable_string(),"artifactKey":nullable_string(),"cursor":nullable_string(),"limit":{"type":["integer","null"],"minimum":1,"maximum":100}}),
            &[],
        ),
        PUB_DETAIL => schema_obj(
            json!({"publicationId":text(),"expectedPublicationHash":hash(),"expectedRevision":hash(),"cursor":nullable_string()}),
            &[
                "publicationId",
                "expectedPublicationHash",
                "expectedRevision",
            ],
        ),
        PUB_READ => schema_obj(
            json!({"publicationId":text(),"expectedPublicationHash":hash(),"expectedRevision":hash(),"fileId":text(),"offset":u64_schema(0),"length":{"type":["integer","null"],"minimum":1,"maximum":524288}}),
            &[
                "publicationId",
                "expectedPublicationHash",
                "expectedRevision",
                "fileId",
                "offset",
            ],
        ),
        _ => unreachable!("not a CR-111 business tool"),
    }
}

fn assisted_schema() -> Value {
    schema_obj(
        json!({
            "draftId":{"type":["string","null"]},"expectedRevision":{"type":"integer","minimum":0},
            "requestId":{"type":"string","minLength":1,"maxLength":256},
            "proposal":reverse_semantic::proposal_schema(),
        "selection":{"type":"array","maxItems":256,"items":{"type":"string","minLength":1}},
        }),
        &["expectedRevision", "requestId", "proposal", "selection"],
    )
}

// Wire shape mirrors the pinned FEAT016 DeploymentSpecV2. FEAT016 remains the
// sole owner of semantic validation, path freezing and authorization.
fn deployment_spec_schema() -> Value {
    let text = || json!({"type":"string"});
    let integer = || json!({"type":"integer","minimum":0});
    let strings = || json!({"type":"array","items":{"type":"string"}});
    let object = |properties: Value| {
        let keys = properties
            .as_object()
            .unwrap()
            .keys()
            .map(String::as_str)
            .collect::<Vec<_>>();
        schema_obj(properties.clone(), &keys)
    };
    let artifact = object(
        json!({"sourcePath":text(),"relativePath":text(),"mode":{"type":"string","enum":["0600","0700"]}}),
    );
    let step = object(json!({
        "stepId":text(),"phase":text(),"script":text(),"cwd":text(),
        "env":{"type":"object","additionalProperties":{"type":"string"}},
        "timeoutMs":integer(),"expectedExitCodes":{"type":"array","items":{"type":"integer"}},
        "changes":text(),"reversibility":text(),"cancelPolicy":text()
    }));
    let health = schema_obj(
        json!({
            "checkId":text(),"kind":text(),"url":{"type":["string","null"]},
            "expectedStatus":{"type":["integer","null"],"minimum":0,"maximum":65535},
            "expectedBodySha256":{"type":["string","null"]},"identityProof":text(),
            "expectedRelease":text(),"script":{"type":["string","null"]},
            "attemptTimeoutMs":integer(),"totalTimeoutMs":integer(),"consecutiveSuccesses":integer()
        }),
        &[
            "checkId",
            "kind",
            "identityProof",
            "expectedRelease",
            "attemptTimeoutMs",
            "totalTimeoutMs",
            "consecutiveSuccesses",
        ],
    );
    object(json!({
        "schemaVersion":{"type":"integer","enum":[2]},"kind":{"type":"string","enum":["software-deployment"]},
        "name":text(),"remoteRoot":text(),"releaseId":text(),
        "targetRequirements":object(json!({"os":text(),"architectures":strings(),"requiredTools":strings(),
            "privilege":text(),"minimumFreeBytes":integer(),"supervisor":text()})),
        "artifacts":{"type":"array","minItems":1,"maxItems":64,"items":artifact},
        "steps":{"type":"array","minItems":1,"maxItems":16,"items":step},
        "service":object(json!({"kind":text(),"identity":text(),"definition":text(),"startScript":text(),
            "statusScript":text(),"stopScript":text(),"ownership":object(json!({"marker":text(),"expectedReleaseId":text()}))})),
        "healthChecks":{"type":"array","minItems":1,"maxItems":4,"items":health},
        "rollback":object(json!({"requireRollback":{"type":"boolean"},"script":text(),"timeoutMs":integer(),
            "residualChanges":strings(),"verifyPreviousHealth":{"type":"boolean"}})),
        "executionBudgetMs":integer(),"retentionDays":integer()
    }))
}
