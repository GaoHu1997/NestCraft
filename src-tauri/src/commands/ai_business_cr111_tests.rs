// Included by ai_tools::tests; uses its serialized real application DB fixture.
fn cr111_pair(db: &TestDb, suffix: &str) -> ToolContext {
    let project = format!("cr111-p-{suffix}");
    let session = format!("cr111-s-{suffix}");
    let root = db.dir.join(&project);
    std::fs::create_dir_all(root.join("src")).unwrap();
    std::fs::create_dir_all(root.join("docs/Plan/Story")).unwrap();
    std::fs::write(
        root.join("src/approval.rs"),
        "pub fn can_review(allowed: bool) -> bool {\n    allowed\n}\n",
    )
    .unwrap();
    std::fs::write(root.join("src/secondary.rs"), "pub fn fixture_only() {}\n").unwrap();
    std::fs::write(
        root.join("docs/Plan/Story/STORY-001-Existing.md"),
        "原有正文\n",
    )
    .unwrap();
    let g = db::conn().unwrap();
    let c = g.as_ref().unwrap();
    c.execute(
        "INSERT INTO project(id,name,type,rootUri,createdAt,updatedAt) VALUES(?1,?1,'code',?2,1,1)",
        rusqlite::params![project, root.to_str().unwrap()],
    )
    .unwrap();
    c.execute("INSERT INTO session(id,projectId,permissionMode,createdAt,updatedAt) VALUES(?1,?2,'full',1,1)",
        rusqlite::params![session,project]).unwrap();
    // This is the existing all-business fixture, not a new-session default.
    for group in ["project", "server"] {
        crate::commands::tool_groups::enable_group(c, &session, group).unwrap();
    }
    ToolContext {
        project_id: Some(project),
        session_id: Some(session),
        execution_feature_id: None,
        data_dir: db.dir.join("ai-data"),
    }
}
fn cr111_trusted_fixture_host(c: &rusqlite::Connection, id: &str) {
    crate::ssh::trust::migrate(c).unwrap();
    c.execute("INSERT INTO server_host(id,name,host,port,username,authType,createdAt) VALUES(?1,'仅本地账本夹具','192.0.2.15',22,'fixture','none',1)",[id]).unwrap();
    c.execute("INSERT OR IGNORE INTO ssh_host_trust(targetKey,host,port,username,fingerprint,trustedAt,revision) VALUES(?1,'192.0.2.15',22,'fixture',?2,1,'fixture-trust')",
        rusqlite::params![r#"["192.0.2.15",22,"fixture"]"#,format!("SHA256:{}","a".repeat(43))]).unwrap();
}

fn cr111_rpc(ctx: &ToolContext, method: &str, params: Value) -> Value {
    handle_line(
        ctx,
        &json!({"jsonrpc":"2.0","id":911,"method":method,"params":params}).to_string(),
    )
    .unwrap()["result"]
        .clone()
}
fn cr111_raw(ctx: &ToolContext, tool: &str, arguments: Value) -> (bool, String) {
    let result = cr111_rpc(
        ctx,
        "tools/call",
        json!({"name":tool,"arguments":arguments}),
    );
    (
        result["isError"].as_bool().unwrap(),
        result["content"][0]["text"].as_str().unwrap().to_owned(),
    )
}
fn cr111_ok(ctx: &ToolContext, tool: &str, arguments: Value) -> Value {
    let (error, raw) = cr111_raw(ctx, tool, arguments);
    assert!(!error, "{tool}: {raw}");
    serde_json::from_str(&raw).unwrap()
}
fn cr111_visible(ctx: &ToolContext, tool: &str) -> bool {
    cr111_rpc(ctx, "tools/list", json!({}))["tools"]
        .as_array()
        .unwrap()
        .iter()
        .any(|def| def["name"] == tool)
}
fn cr111_mode(ctx: &ToolContext, mode: &str) {
    db::conn()
        .unwrap()
        .as_ref()
        .unwrap()
        .execute(
            "UPDATE session SET permissionMode=?2 WHERE id=?1",
            rusqlite::params![ctx.session_id.as_deref().unwrap(), mode],
        )
        .unwrap();
}
fn cr111_source_args(page: &Value, file: &Value) -> Value {
    json!({"snapshotId":page["snapshot"]["snapshotId"],"manifestHash":page["snapshot"]["manifestHash"],
        "fileId":file["fileId"],"sourceHash":file["sourceHash"],"startLine":1,"endLine":file["lineCount"]})
}
fn cr111_error_code(ctx: &ToolContext, tool: &str, args: Value, code: &str) {
    let (is_error, text) = cr111_raw(ctx, tool, args);
    assert!(is_error, "unexpected success: {text}");
    let err: Value = serde_json::from_str(&text).unwrap();
    assert_eq!(err["code"], code);
    assert!(err["diagnosticId"].as_str().is_some_and(|s| !s.is_empty()));
    assert_eq!(err["remoteState"], "notSent");
}

#[test]
fn cr111_mcp_real_safe_source_to_assisted_revision_never_writes_formal_documents() {
    let db = TestDb::new("cr111-reverse");
    let ctx = cr111_pair(&db, "one");
    let other = cr111_pair(&db, "other");
    let root = db.dir.join(ctx.project_id.as_deref().unwrap());
    let formal = root.join("docs/Plan/Story/STORY-001-Existing.md");
    let before = std::fs::read(&formal).unwrap();
    let init = cr111_rpc(&ctx, "initialize", json!({"protocolVersion":"2024-11-05"}));
    assert_eq!(init["serverInfo"]["name"], "workbench");
    assert!(cr111_visible(&ctx, "reverse_document"));
    assert!(cr111_visible(&ctx, "reverse_source_snapshot"));
    let first = cr111_ok(&ctx, "reverse_source_snapshot", json!({"limit":1}));
    let second = cr111_ok(
        &ctx,
        "reverse_source_snapshot",
        json!({"limit":1,"cursor":first["nextCursor"],"snapshotId":first["snapshot"]["snapshotId"],"manifestHash":first["snapshot"]["manifestHash"]}),
    );
    assert_eq!(first["snapshot"], second["snapshot"]);
    assert_ne!(first["files"][0]["fileId"], second["files"][0]["fileId"]);
    let args = cr111_source_args(&first, &first["files"][0]);
    let source = cr111_ok(&ctx, "reverse_source_read", args.clone());
    assert!(source["content"].as_str().unwrap().contains("can_review"));
    cr111_error_code(
        &other,
        "reverse_source_read",
        args.clone(),
        "ANALYSIS_SCOPE_CHANGED",
    );
    for key in ["fileId", "sourceHash", "manifestHash"] {
        let mut bad = args.clone();
        bad[key] = if key == "fileId" {
            json!("C:/not-a-fixture/approval.rs")
        } else {
            json!(format!("sha256:{}", "a".repeat(64)))
        };
        cr111_error_code(&ctx, "reverse_source_read", bad, "ANALYSIS_SCOPE_CHANGED");
    }
    let ids = json!(["claim-permission"]);
    let node = |id: &str, kind: &str, parent: Value, scenarios: Value| {
        json!({"localId":id,"kind":kind,"parentLocalId":parent,"title":id,
        "value":"审核权限","scope":["审批"],"excluded":["业务意图"],"provenance":"inferred","claimIds":ids,"scenarios":scenarios})
    };
    let story = node(
        "story",
        "Story",
        json!("feature"),
        json!([{"localId":"scenario","title":"无权限","given":"allowed=false","when":"调用检查","then":"返回false","branch":"permission","claimIds":ids,"acceptance":[{"localId":"ac","text":"禁止继续审批","claimIds":ids}]}]),
    );
    let proposal = json!({"requestId":"proposal-cr111","expectedRevision":0,"selection":["epic","feature","story"],"proposal":{
      "schemaVersion":1,"snapshotId":first["snapshot"]["snapshotId"],"manifestHash":first["snapshot"]["manifestHash"],
      "claims":[{"id":"claim-permission","kind":"permission","text":"无权限返回false","provenance":"inferred","limitations":["意图待核对"],"evidence":[{
        "fileId":source["fileId"],"sourceHash":source["sourceHash"],"startLine":source["startLine"],"endLine":source["endLine"],"excerptHash":source["excerptHash"]}]}],
      "nodes":[node("epic","Epic",Value::Null,json!([])),node("feature","Feature",json!("epic"),json!([])),story],
      "unknowns":["未观察到持久化"],"coverage":{"analyzedFileIds":[source["fileId"]],"omitted":[{"fileId":second["files"][0]["fileId"],"reason":"与本次权限主题无关"}]}}});
    for key in ["sessionId", "approved", "target", "ticket", "sendConfirmed"] {
        let mut bad = proposal.clone();
        bad[key] = json!("model-value");
        let (failed, error) = cr111_raw(&ctx, "reverse_propose_assisted", bad);
        assert!(failed && error.contains(key), "{error}");
    }
    // The schema must not expose any host identity, even though the domain
    // request has its own project field. Identity comes only from ToolContext.
    let mut spoofed = proposal.clone();
    spoofed["projectId"] = json!("foreign-project");
    assert!(cr111_raw(&ctx, "reverse_propose_assisted", spoofed).0);
    let mut nested = proposal.clone();
    nested["proposal"]["claims"][0]["approved"] = json!(true);
    assert!(cr111_raw(&ctx, "reverse_propose_assisted", nested).0);
    for mode in ["readonly", "plan"] {
        cr111_mode(&ctx, mode);
        assert!(!cr111_visible(&ctx, "reverse_source_snapshot"));
        assert!(!cr111_visible(&ctx, "reverse_propose_assisted"));
        assert!(cr111_raw(&ctx, "reverse_propose_assisted", proposal.clone()).0);
        assert!(!cr111_raw(&ctx, "reverse_source_read", args.clone()).0);
    }
    cr111_mode(&ctx, "full");
    let revision = cr111_ok(&ctx, "reverse_propose_assisted", proposal.clone());
    assert_eq!(revision["analysisContext"], "assisted");
    assert_eq!(revision["revision"], 1);
    assert_eq!(
        revision,
        cr111_ok(&ctx, "reverse_propose_assisted", proposal)
    );
    let read = cr111_ok(
        &ctx,
        "reverse_revision_read",
        json!({"draftId":revision["draftId"],"revision":revision["revision"]}),
    );
    assert_eq!(read, revision);
    assert_eq!(std::fs::read(&formal).unwrap(), before);
    assert_eq!(
        std::fs::read_dir(formal.parent().unwrap()).unwrap().count(),
        1
    );
    assert!(!root.join("docs/Plan/Epic").exists() && !root.join("docs/Plan/Feature").exists());
}

#[test]
fn cr111_v3_all_thirteen_routes_are_real_typed_routes_and_four_writes_use_typed_adapters() {
    use std::collections::BTreeSet;

    let expected = [
        ("reverse_source_snapshot", "workbench.reverse_source_snapshot", "项目与需求", "工作台·获取安全源码快照", &["cursor", "limit", "snapshotId", "manifestHash"][..]),
        ("reverse_source_read", "workbench.reverse_source_read", "项目与需求", "工作台·分页读取安全源码", &["snapshotId", "manifestHash", "fileId", "sourceHash", "startLine", "endLine"][..]),
        ("reverse_propose_assisted", "workbench.reverse_propose_assisted", "项目与需求", "工作台·提交辅助逆向候选", &["draftId", "expectedRevision", "requestId", "proposal", "selection"][..]),
        ("reverse_revision_read", "workbench.reverse_revision_read", "项目与需求", "工作台·读取逆向修订", &["draftId", "revision"][..]),
        ("server_deployment_plan", "workbench.server_deployment_plan", "服务器", "工作台·读取软件部署计划", &["hostId", "planId"][..]),
        ("server_deployment_status", "workbench.server_deployment_status", "服务器", "工作台·查询软件部署任务", &["hostId", "planId", "afterSequence", "limit"][..]),
        ("server_prepare_software_deployment", "workbench.server_prepare_software_deployment", "服务器", "工作台·准备软件部署", &["hostId", "operationId", "spec"][..]),
        ("server_request_deployment_approval", "workbench.server_request_deployment_approval", "服务器", "工作台·申请软件部署审批", &["hostId", "planId", "manifestHash"][..]),
        ("server_reconcile_deployment", "workbench.server_reconcile_deployment", "服务器", "工作台·对账原部署任务", &["hostId", "planId", "expectedRevision"][..]),
        ("server_cancel_deployment", "workbench.server_cancel_deployment", "服务器", "工作台·请求取消部署任务", &["hostId", "planId", "expectedRevision"][..]),
        ("artifact_publication_list", "workbench.artifact_publication_list", "其他", "工作台·列出已发布产物", &["producerStoryId", "artifactKey", "cursor", "limit"][..]),
        ("artifact_publication_detail", "workbench.artifact_publication_detail", "其他", "工作台·读取发布产物详情", &["publicationId", "expectedPublicationHash", "expectedRevision", "cursor"][..]),
        ("artifact_publication_read", "workbench.artifact_publication_read", "其他", "工作台·分块读取发布原件", &["publicationId", "expectedPublicationHash", "expectedRevision", "fileId", "offset", "length"][..]),
    ];
    let definitions = workbench_tools();
    assert_eq!(definitions.len(), TOOL_COUNT, "保留完整的 67 + 13 已注册工具分母");
    let protected = ["sessionId", "featureId", "data_dir", "dataDir", "approved", "target", "credentials", "password", "privateKey"];
    for (name, registry, group, label, keys) in expected {
        let definition = definitions.iter().find(|tool| tool.name == name).unwrap_or_else(|| panic!("{name} 未连接真实 handler"));
        assert_eq!(definition.registry_id, registry);
        assert_eq!(
            definition.schema["additionalProperties"],
            json!(false),
            "{name} 必须拒绝未登记属性"
        );
        let actual = definition.schema["properties"].as_object().unwrap().keys().map(String::as_str).collect::<BTreeSet<_>>();
        assert_eq!(actual, keys.iter().copied().collect(), "{name} 参数必须精确闭合");
        assert!(protected.iter().all(|key| !definition.schema["properties"].get(key).is_some()), "{name} 泄漏了宿主身份／批准／凭据字段");
        let registry_entry = crate::commands::capabilities::BUILTIN_TOOLS.iter().find(|entry| entry.0 == registry).unwrap();
        assert_eq!(registry_entry.1, definition.description, "{name} 路由描述需和能力行一致");
        let execution_group = if group == "其他" { "已发布产物" } else { group };
        assert!(crate::commands::tool_groups::TOOL_GROUPS.iter().any(|item| item.label == execution_group && item.tools.contains(&name)), "{name} 未进入既定执行工具组 {execution_group}");
        assert!(crate::commands::ai_tools::TOOL_LABELS.iter().any(|(tool, text)| *tool == name && *text == label), "{name} 侧栏中文标签与UI不一致");
    }
    // One legacy alias still appeared in the CR-111 compatibility schema. A
    // model cannot use it to inject or select the real project identity.
    let proposal = definitions.iter().find(|tool| tool.name == "reverse_propose_assisted").unwrap();
    assert!(proposal.schema["properties"].get("projectId").is_none());
}

#[test]
fn cr111_v3_four_write_handlers_freeze_request_pending_and_never_connect_or_replay_unknown() {
    use crate::commands::servers::deployment::{self, contract::canonical};
    let db = TestDb::new("cr111-write-chain");
    let ctx = cr111_pair(&db, "writes");
    let project = ctx.project_id.as_deref().unwrap();
    let session = ctx.session_id.as_deref().unwrap();
    let root = db.dir.join(project);
    std::fs::create_dir_all(root.join("dist")).unwrap();
    std::fs::write(root.join("dist/app"), b"synthetic frozen artifact").unwrap();
    {
     // Use the same pinned release loader as the product, with no synthetic registration.
    deployment::release::initialize_host(crate::storage_layout::StartupMode::Product);
       let g = db::conn().unwrap(); let c = g.as_ref().unwrap();
        deployment::migrate(c).unwrap();
        cr111_trusted_fixture_host(c, "write-fixture-host");
        c.execute("UPDATE session SET serverId='write-fixture-host' WHERE id=?1", [session]).unwrap();
    }
    let mut spec: Value = serde_json::from_str(include_str!("testdata/server-deployment-spec.json")).unwrap();
    spec["targetRequirements"]["architectures"] = json!(["x86_64"]);
    let prepare_args = json!({"hostId":"write-fixture-host","operationId":"f023-freeze","spec":spec});
    for name in ["server_prepare_software_deployment","server_request_deployment_approval","server_reconcile_deployment","server_cancel_deployment"] {
        assert!(cr111_visible(&ctx, name));
    }
    let plan = cr111_ok(&ctx, "server_prepare_software_deployment", prepare_args.clone());
    assert_eq!(plan["status"], "prepared");
    assert_eq!(plan["needsApproval"], true);
    assert_eq!(cr111_ok(&ctx, "server_prepare_software_deployment", prepare_args)["planId"], plan["planId"]);
    let approval_args = json!({"hostId":"write-fixture-host","planId":plan["planId"],"manifestHash":plan["manifestHash"]});
    let request = cr111_ok(&ctx, "server_request_deployment_approval", approval_args.clone());
    assert_eq!(request["state"], "pending");
    assert_eq!(cr111_ok(&ctx, "server_request_deployment_approval", approval_args), request);
    let plan_id = plan["planId"].as_str().unwrap();
    {
        let g=db::conn().unwrap(); let c=g.as_ref().unwrap();
        assert_eq!(c.query_row("SELECT status FROM tool_approval WHERE id=?1", [request["requestId"].as_str().unwrap()], |r|r.get::<_,String>(0)).unwrap(), "pending");
        assert_eq!(c.query_row("SELECT count(*) FROM server_managed_plan", [], |r|r.get::<_,i64>(0)).unwrap(), 1);
        assert_eq!(c.query_row("SELECT count(*) FROM server_deployment_job", [], |r|r.get::<_,i64>(0)).unwrap(), 0);
        let binding=json!({"schemaVersion":1,"jobId":"original-write-job","planId":plan_id,"remoteRunId":"original-write-run","releaseId":spec["releaseId"],
            "manifestHash":plan["manifestHash"],"targetHash":plan["manifest"]["targetHash"],"runnerHash":plan["manifest"]["runnerHash"],"instanceNonce":"a".repeat(64)});
        // Historical unknown job fixture, not an approval or dispatched runtime.
        c.execute("INSERT INTO server_deployment_job(job_id,plan_id,approval_id,project_id,session_id,host_id,target_hash,manifest_hash,runner_hash,remote_run_id,instance_nonce,canonical_root,binding_json,state,observation,revision,started_at) VALUES('original-write-job',?1,?2,?3,?4,'write-fixture-host',?5,?6,?7,'original-write-run',?8,?9,?10,'unknown','lost',3,1)",
            rusqlite::params![plan_id,request["requestId"].as_str().unwrap(),project,session,plan["manifest"]["targetHash"].as_str().unwrap(),plan["manifestHash"].as_str().unwrap(),plan["manifest"]["runnerHash"].as_str().unwrap(),"a".repeat(64),spec["remoteRoot"].as_str().unwrap(),binding.to_string()]).unwrap();
        // A historical dispatched job cannot exist under a prepared plan. Set
        // that persisted transition without inventing an original connection.
        assert_eq!(c.execute("UPDATE server_managed_plan SET status='dispatched' WHERE id=?1 AND status='prepared'",[plan_id]).unwrap(),1);
    }
    let original=json!({"hostId":"write-fixture-host","planId":plan_id,"expectedRevision":3});
    for name in ["server_reconcile_deployment", "server_cancel_deployment"] {
        let unavailable = if name == "server_reconcile_deployment" {
            "reconcile_connection_unavailable"
        } else {
            "original_connection_unavailable"
        };
        assert_eq!(cr111_raw(&ctx,name,original.clone()),(true,unavailable.into()));
        assert_eq!(cr111_raw(&ctx,name,original.clone()),(true,unavailable.into()));
        let mut wrong=original.clone();wrong["expectedRevision"]=json!(2);
        assert_eq!(cr111_raw(&ctx,name,wrong),(true,"revision_or_terminal_conflict".into()));
    }
    assert!(!crate::ssh::is_connected("write-fixture-host"));
    let g=db::conn().unwrap();let c=g.as_ref().unwrap();
    assert_eq!(c.query_row("SELECT state,revision FROM server_deployment_job WHERE job_id='original-write-job'",[],|r|Ok((r.get::<_,String>(0)?,r.get::<_,i64>(1)?))).unwrap(),("unknown".into(),3));
    assert_eq!(c.query_row("SELECT count(*) FROM server_deployment_event",[],|r|r.get::<_,i64>(0)).unwrap(),0);
    assert!(!canonical(&plan).unwrap().is_empty());
}

#[test]
fn cr111_v3_write_modes_scope_switches_and_typed_schema_reject_before_side_effects() {
    let db = TestDb::new("cr111-write-gates");
    let ctx = cr111_pair(&db, "write-gates");
    let names=["server_prepare_software_deployment","server_request_deployment_approval","server_reconcile_deployment","server_cancel_deployment"];
    let spec:Value=serde_json::from_str(include_str!("testdata/server-deployment-spec.json")).unwrap();
    let args=json!({"hostId":"gate-fixture-host","operationId":"never-freeze","spec":spec});
    {
        let g=db::conn().unwrap();let c=g.as_ref().unwrap();
        crate::commands::servers::deployment::migrate(c).unwrap();
        cr111_trusted_fixture_host(c,"gate-fixture-host");
    }
    for mode in ["readonly","plan","unknown"] {
        cr111_mode(&ctx,mode);
        for name in names { assert!(!cr111_visible(&ctx,name),"{mode} exposed {name}"); }
        assert!(cr111_raw(&ctx,"server_prepare_software_deployment",args.clone()).0);
    }
    cr111_mode(&ctx,"full");
    let feature=ToolContext{execution_feature_id:Some("FEAT-001".into()),project_id:ctx.project_id.clone(),session_id:ctx.session_id.clone(),data_dir:ctx.data_dir.clone()};
    for name in names {assert!(!cr111_visible(&feature,name));}
    assert!(cr111_raw(&feature,"server_prepare_software_deployment",args.clone()).0);
    for key in ["projectId","sessionId","featureId","data_dir","approved","target","credentials"] {
        let mut bad=args.clone();bad[key]=json!("forged");assert!(cr111_raw(&ctx,"server_prepare_software_deployment",bad).0);
        let mut bad=args.clone();bad["spec"][key]=json!("forged");assert!(cr111_raw(&ctx,"server_prepare_software_deployment",bad).0);
    }
    crate::commands::capabilities::tool_set_enabled("workbench.server_prepare_software_deployment".into(),false).unwrap();
    assert!(!cr111_visible(&ctx,"server_prepare_software_deployment"));
    assert!(cr111_visible(&ctx,"server_cancel_deployment"));
    assert_eq!(run_tool(&ctx,"server_prepare_software_deployment",&args).unwrap_err(),"tool_disabled");
    assert_eq!(cr111_raw(&ctx,"server_prepare_software_deployment",args),(true,"工具 server_prepare_software_deployment 已在设置中停用".into()));
    let g=db::conn().unwrap();let c=g.as_ref().unwrap();
    assert_eq!(c.query_row("SELECT count(*) FROM server_managed_plan",[],|r|r.get::<_,i64>(0)).unwrap(),0);
    assert_eq!(c.query_row("SELECT count(*) FROM tool_approval",[],|r|r.get::<_,i64>(0)).unwrap(),0);
}

#[test]
fn cr111_mcp_read_gate_controls_group_registry_binding_and_no_implicit_side_effects() {
    let db = TestDb::new("cr111-gates");
    let ctx = cr111_pair(&db, "auth");
    let other = cr111_pair(&db, "different");
    cr111_mode(&ctx, "readonly");
    assert!(cr111_visible(&ctx, "artifact_publication_list"));
    {
        let guard = db::conn().unwrap();
        let conn = guard.as_ref().unwrap();
        crate::commands::execution_artifact_publications::ensure_schema(conn).unwrap();
    }
    assert!(!cr111_raw(&ctx, "artifact_publication_list", json!({})).0);
    // Ordinary stdio and platform sessions share the same enabled catalog;
    // business authorization and execution scope are still checked separately.
    {
        let guard = db::conn().unwrap();
        let conn = guard.as_ref().unwrap();
        conn.execute("UPDATE session SET runner='platform' WHERE id=?1", [ctx.session_id.as_deref().unwrap()]).unwrap();
    }
    assert!(cr111_visible(&ctx, "artifact_publication_list"));
    assert!(!cr111_raw(&ctx, "artifact_publication_list", json!({})).0);
    assert_eq!(run_tool(&ctx, "artifact_publication_list", &json!({})).unwrap()["items"], json!([]));
    assert!(!ctx.data_dir.join("execution-artifacts").exists());
    {
        let guard = db::conn().unwrap();
        let conn = guard.as_ref().unwrap();
        assert!(crate::commands::tool_groups::loaded_group_ids(conn, ctx.session_id.as_deref()).unwrap().iter().all(|group| group != "artifacts"));
        conn.execute("UPDATE session SET runner='cli' WHERE id=?1", [ctx.session_id.as_deref().unwrap()]).unwrap();
    }
    assert!(!cr111_raw(&ctx, "artifact_publication_list", json!({})).0);
    {
        let guard = db::conn().unwrap();
        let conn = guard.as_ref().unwrap();
        conn.execute("UPDATE session SET runner='platform',featureId='FEAT-001' WHERE id=?1", [ctx.session_id.as_deref().unwrap()]).unwrap();
    }
    let mut feature_ctx = ctx.clone();
    feature_ctx.execution_feature_id = Some("FEAT-001".into());
    assert!(run_tool(&feature_ctx, "artifact_publication_list", &json!({})).is_err());
    {
        let guard = db::conn().unwrap();
        let conn = guard.as_ref().unwrap();
        conn.execute("UPDATE session SET featureId=NULL,sessionRole='executor' WHERE id=?1", [ctx.session_id.as_deref().unwrap()]).unwrap();
    }
    assert!(run_tool(&ctx, "artifact_publication_list", &json!({})).is_err());
    let executor_discovery = cr111_ok(&ctx, "discover_tools", json!({}));
    assert_eq!(executor_discovery["allEnabledVisible"], false);
    {
        let guard = db::conn().unwrap();
        let conn = guard.as_ref().unwrap();
        assert!(!crate::commands::tool_groups::loaded_group_ids(conn, ctx.session_id.as_deref())
            .unwrap().iter().any(|group| group == "artifacts"));
    }
    {
        let guard = db::conn().unwrap();
        let conn = guard.as_ref().unwrap();
        conn.execute("UPDATE session SET sessionRole='ordinary' WHERE id=?1", [ctx.session_id.as_deref().unwrap()]).unwrap();
    }
    let mut forged_ctx = ctx.clone();
    forged_ctx.project_id = other.project_id.clone();
    assert!(run_tool(&forged_ctx, "artifact_publication_list", &json!({})).is_err());
    crate::commands::capabilities::tool_set_enabled("workbench.artifact_publication_list".into(), false).unwrap();
    assert_eq!(run_tool(&ctx, "artifact_publication_list", &json!({})).unwrap_err(), "tool_disabled");
    crate::commands::capabilities::tool_set_enabled("workbench.artifact_publication_list".into(), true).unwrap();
    {
        let guard = db::conn().unwrap();
        let conn = guard.as_ref().unwrap();
        conn.execute("INSERT INTO setting_default(scope,key,value,updatedAt) VALUES('global','aiTools.enabled','0',1) ON CONFLICT(scope,key) DO UPDATE SET value='0'", []).unwrap();
    }
    assert_eq!(run_tool(&ctx, "artifact_publication_list", &json!({})).unwrap_err(), "tool_disabled");
    {
        let guard = db::conn().unwrap();
        let conn = guard.as_ref().unwrap();
        conn.execute("UPDATE setting_default SET value='1' WHERE scope='global' AND key='aiTools.enabled'", []).unwrap();
    }
    assert_eq!(run_tool(&ctx, "artifact_publication_list", &json!({})).unwrap()["items"], json!([]));
    assert_eq!(
        cr111_ok(&ctx, "enable_tool_group", json!({"groupId":"artifacts"}))["authorizationChanged"],
        false
    );
    assert!(cr111_visible(&ctx, "artifact_publication_list"));
    assert!(cr111_visible(&other, "artifact_publication_list"));
    assert_eq!(cr111_ok(&ctx, "discover_tools", json!({}))["allEnabledVisible"], true);
    crate::commands::execution_artifact_publications::ensure_schema(
        db::conn().unwrap().as_ref().unwrap(),
    )
    .unwrap();
    let list = cr111_ok(&ctx, "artifact_publication_list", json!({}));
    assert_eq!(list["items"], json!([]));
    assert!(!ctx.data_dir.join("execution-artifacts").exists());
    for key in [
        "projectId",
        "sessionId",
        "actorRef",
        "approved",
        "taskId",
        "root",
        "decision",
    ] {
        let mut bad = json!({});
        bad[key] = json!("forged");
        let (error, raw) = cr111_raw(&ctx, "artifact_publication_list", bad);
        assert!(error && raw.contains(key), "{raw}");
    }
    let digest = format!("sha256:{}", "a".repeat(64));
    let denied = cr111_raw(
        &ctx,
        "artifact_publication_read",
        json!({"publicationId":"missing","expectedPublicationHash":digest,"expectedRevision":digest,"fileId":"f","offset":0}),
    );
    assert_eq!(
        denied,
        (true, "PUBLICATION_NOT_FOUND_OR_NOT_AUTHORIZED".into())
    );
    {
        let g = db::conn().unwrap();
        let c = g.as_ref().unwrap();
        c.execute("INSERT INTO setting_default(scope,key,value,updatedAt) VALUES('global','aiTools.enabled','0',1) ON CONFLICT(scope,key) DO UPDATE SET value='0'",[]).unwrap();
    }
    assert!(!cr111_visible(&ctx, "artifact_publication_list"));
    assert!(run_tool(&ctx, "artifact_publication_list", &json!({})).is_err());
    db::conn()
        .unwrap()
        .as_ref()
        .unwrap()
        .execute(
            "UPDATE setting_default SET value='1' WHERE scope='global' AND key='aiTools.enabled'",
            [],
        )
        .unwrap();
    cr111_mode(&ctx, "unknown-mode");
    assert!(!cr111_visible(&ctx, "artifact_publication_list"));
    assert!(run_tool(&ctx, "artifact_publication_list", &json!({})).is_err());
    cr111_mode(&ctx, "readonly");
    crate::commands::capabilities::tool_set_enabled(
        "workbench.artifact_publication_list".into(),
        false,
    )
    .unwrap();
    assert!(!cr111_visible(&ctx, "artifact_publication_list"));
    assert!(run_tool(&ctx, "artifact_publication_list", &json!({})).is_err());
    crate::commands::capabilities::tool_set_enabled(
        "workbench.artifact_publication_list".into(),
        true,
    )
    .unwrap();
    assert!(cr111_visible(&ctx, "artifact_publication_list"));
    let mut rebound = ToolContext {
        project_id: other.project_id,
        session_id: ctx.session_id.clone(),
        execution_feature_id: None,
        data_dir: ctx.data_dir.clone(),
    };
    assert!(cr111_raw(&rebound, "artifact_publication_list", json!({})).0);
    rebound.project_id = ctx.project_id.clone();
    rebound.execution_feature_id = Some("FEAT-001".into());
    assert!(!cr111_visible(&rebound, "artifact_publication_list"));
    assert!(run_tool(&rebound, "artifact_publication_list", &json!({})).is_err());
    {
        let g = db::conn().unwrap();
        let c = g.as_ref().unwrap();
        c.execute(
            "UPDATE session SET sessionRole='executor' WHERE id=?1",
            [ctx.session_id.as_deref().unwrap()],
        )
        .unwrap();
    }
    assert!(!cr111_visible(&ctx, "artifact_publication_list"));
    assert!(run_tool(&ctx, "artifact_publication_list", &json!({})).is_err());
    db::conn()
        .unwrap()
        .as_ref()
        .unwrap()
        .execute(
            "UPDATE session SET sessionRole='ordinary' WHERE id=?1",
            [ctx.session_id.as_deref().unwrap()],
        )
        .unwrap();

    // Read operations keep the original deployment gate and exact missing job error.
    // Neither reading nor unknown/missing status can create a job or open SSH.
    {
        let g = db::conn().unwrap();
        let c = g.as_ref().unwrap();
        crate::commands::servers::deployment::migrate(c).unwrap();
        cr111_trusted_fixture_host(c, "unconnected-fixture");
    }
    let call = json!({"hostId":"unconnected-fixture","planId":"missing"});
    assert_eq!(
        cr111_raw(&ctx, "server_deployment_status", call.clone()),
        (true, "job_not_found".into())
    );
    assert_eq!(
        cr111_raw(&ctx, "server_deployment_plan", call.clone()),
        (true, "plan_not_found".into())
    );
    assert!(cr111_visible(&ctx, "server_prepare_deploy"));
    cr111_mode(&ctx, "full");
    crate::commands::capabilities::tool_set_enabled(
        "workbench.server_operation_status".into(),
        false,
    )
    .unwrap();
    assert!(!cr111_visible(&ctx, "server_deployment_status"));
    assert!(cr111_raw(&ctx, "server_deployment_status", call).0);
    let g = db::conn().unwrap();
    let c = g.as_ref().unwrap();
    assert_eq!(
        c.query_row("SELECT count(*) FROM server_deployment_job", [], |r| r
            .get::<_, i64>(0))
            .unwrap(),
        0
    );
}

#[test]
fn cr111_mcp_deployment_unknown_reads_the_original_bound_record_without_replay() {
    use crate::commands::servers::deployment::{
        self,
        contract::{canonical, sha},
    };
    let db = TestDb::new("cr111-deploy-read");
    let ctx = cr111_pair(&db, "deploy");
    let project = ctx.project_id.as_deref().unwrap();
    let session = ctx.session_id.as_deref().unwrap();
    let spec: Value =
        serde_json::from_str(include_str!("testdata/server-deployment-spec.json")).unwrap();
    let target_hash = "a".repeat(64);
    let runner_hash = "b".repeat(64);
    let nonce = "c".repeat(64);
    let manifest=canonical(&json!({"schemaVersion":2,"projectId":project,"sessionId":session,"hostId":"fixture-host","operationId":"fixture-op","planRevision":1,"createdAt":1,
        "target":{"hostId":"fixture-host"},"targetHash":target_hash,"runnerHash":runner_hash,"spec":spec,"artifacts":[]})).unwrap();
    let manifest_hash = sha(&manifest);
    let binding = json!({"schemaVersion":1,"jobId":"fixture-job","planId":"fixture-plan","remoteRunId":"original-run","releaseId":spec["releaseId"],"manifestHash":manifest_hash,
        "targetHash":target_hash,"instanceNonce":nonce,"runnerHash":runner_hash});
    let receipt = Value::Null;
    {
        let g = db::conn().unwrap();
        let c = g.as_ref().unwrap();
        deployment::migrate(c).unwrap();
        cr111_trusted_fixture_host(c, "fixture-host");
        c.execute("INSERT INTO server_managed_plan(id,projectId,operationId,hostId,manifestJson,manifestHash,status,createdAt) VALUES('fixture-plan',?1,'fixture-op','fixture-host',?2,?3,'dispatched',1)",
          rusqlite::params![project,String::from_utf8(manifest).unwrap(),manifest_hash]).unwrap();
        // Historical fixture: add its foreign-key parent without issuing a trusted decision.
        c.execute("INSERT INTO tool_approval(id,hostId,command,createdAt) VALUES('historical-fixture','fixture-host','historical-timeline-fixture',1)",[]).unwrap();
        c.execute("INSERT INTO server_deployment_job(job_id,plan_id,approval_id,project_id,session_id,host_id,target_hash,manifest_hash,runner_hash,remote_run_id,instance_nonce,canonical_root,binding_json,state,observation,revision,started_at,receipt_json) VALUES('fixture-job','fixture-plan','historical-fixture',?1,?2,'fixture-host',?3,?4,?5,'original-run',?6,'/srv/fixture',?7,'unknown','lost',7,1,?8)",
          rusqlite::params![project,session,target_hash,manifest_hash,runner_hash,nonce,binding.to_string(),Option::<String>::None]).unwrap();
        c.execute("INSERT INTO server_deployment_event(job_id,sequence,receipt_revision,phase,state,stream,occurred_at,output,output_truncated,receipt_hash,source) VALUES('fixture-job',1,0,'probe','unknown','system',2,'original observation lost',0,'fixture-hash','local')",[]).unwrap();
    }
    let args = json!({"hostId":"fixture-host","planId":"fixture-plan"});
    for mode in ["readonly", "plan"] {
        cr111_mode(&ctx, mode);
        assert!(cr111_visible(&ctx, "server_deployment_status"));
        let view = cr111_ok(&ctx, "server_deployment_status", args.clone());
        assert_eq!(view["job"]["remoteRunId"], "original-run");
        assert_eq!(view["job"]["state"], "unknown");
        assert_eq!(view["job"]["completed"], false);
        assert_eq!(view["job"]["receipt"], receipt);
        assert_eq!(view["events"][0]["output"], "original observation lost");
        assert_eq!(
            view,
            cr111_ok(&ctx, "server_deployment_status", args.clone())
        );
        assert_eq!(
            cr111_ok(&ctx, "server_deployment_plan", args.clone()),
            view["plan"]
        );
    }
    for key in [
        "projectId",
        "sessionId",
        "approved",
        "target",
        "ticket",
        "jobId",
    ] {
        let mut bad = args.clone();
        bad[key] = json!("model-value");
        assert!(cr111_raw(&ctx, "server_deployment_status", bad).0);
    }
    // Permission/trust revocation is read from the original saved records.
    // No implicit probe or reconnection repairs a revoked target.
    {
        let g = db::conn().unwrap();
        let c = g.as_ref().unwrap();
        c.execute(
            "UPDATE session SET sessionRole='executor' WHERE id=?1",
            [session],
        )
        .unwrap();
    }
    assert!(!cr111_visible(&ctx, "server_deployment_status"));
    assert!(run_tool(&ctx, "server_deployment_status", &args).is_err());
    {
        let g = db::conn().unwrap();
        let c = g.as_ref().unwrap();
        c.execute(
            "UPDATE session SET sessionRole='ordinary' WHERE id=?1",
            [session],
        )
        .unwrap();
        c.execute("DELETE FROM ssh_host_trust WHERE host='192.0.2.15'", [])
            .unwrap();
    }
    assert_eq!(
        cr111_raw(&ctx, "server_deployment_status", args.clone()),
        (true, "host_untrusted".into())
    );
    {
        let g = db::conn().unwrap();
        let c = g.as_ref().unwrap();
        c.execute("INSERT INTO ssh_host_trust(targetKey,host,port,username,fingerprint,trustedAt,revision) VALUES(?1,'192.0.2.15',22,'fixture',?2,1,'restored-fixture-trust')",
            rusqlite::params![r#"["192.0.2.15",22,"fixture"]"#,format!("SHA256:{}","a".repeat(43))]).unwrap();
    }
    cr111_mode(&ctx, "full");
    let foreign = cr111_pair(&db, "other-deploy");
    assert_eq!(
        cr111_raw(&foreign, "server_deployment_status", args),
        (true, "job_not_found".into())
    );
    let g = db::conn().unwrap();
    let c = g.as_ref().unwrap();
    let state: (i64, i64) = c
        .query_row(
            "SELECT count(*),sum(revision) FROM server_deployment_job",
            [],
            |r| Ok((r.get(0)?, r.get(1)?)),
        )
        .unwrap();
    assert_eq!(state, (1, 7));
}

#[cfg(windows)]
#[test]
fn cr111_mcp_publication_reads_persistent_archive_then_rejects_revocation_and_wrong_identity() {
    use crate::commands::execution_artifact_publications as pubsvc;
    use pubsvc::{
        ArchiveEntry, ArchiveRole, ArtifactEntry, DeliveryContext, PreviewIdentity,
        PublicationIdentity, PublicationStore, VerifiedArtifactRevision,
    };
    use sha2::{Digest, Sha256};
    fn digest(bytes: &[u8]) -> String {
        format!("sha256:{:x}", Sha256::digest(bytes))
    }
    fn hash<T: serde::Serialize>(domain: &str, v: &T) -> String {
        digest(&serde_json::to_vec(&(domain, v)).unwrap())
    }
    let db = TestDb::new("cr111-publication-real-read");
    let ctx = cr111_pair(&db, "archive");
    let other = cr111_pair(&db, "foreign-archive");
    let project = ctx.project_id.as_deref().unwrap();
    let original = "a中🙂z".as_bytes();
    let files: Vec<(ArchiveEntry, Vec<u8>)> = [
        (ArchiveRole::Artifact, "output.txt", original),
        (
            ArchiveRole::SourceProof,
            "source.txt",
            b"synthetic source proof".as_slice(),
        ),
        (
            ArchiveRole::VerificationProof,
            "verify.txt",
            b"synthetic verification".as_slice(),
        ),
        (
            ArchiveRole::FinalReview,
            "review.txt",
            b"synthetic final review".as_slice(),
        ),
    ]
    .into_iter()
    .map(|(role, name, bytes)| {
        (
            ArchiveEntry {
                file_id: format!("fixture-{name}"),
                role,
                relative_uri: name.into(),
                sha256: digest(bytes),
                bytes: bytes.len() as u64,
                media_type: "text/plain".into(),
            },
            bytes.to_vec(),
        )
    })
    .collect();
    let entries: Vec<_> = files.iter().map(|(entry, _)| entry.clone()).collect();
    let store = PublicationStore::open(&ctx.data_dir.join("execution-artifacts"), true).unwrap();
    for (entry, bytes) in &files {
        store.seal(project, entry, bytes).unwrap();
    }
    let h = digest(b"synthetic revision binding");
    let context = DeliveryContext {
        project_id: project.into(),
        task_id: "historical-producer".into(),
        attempt_id: "attempt-fixture".into(),
        task_fence: 7,
        package_id: "package-fixture".into(),
        package_revision: 3,
        plan_hash: h.clone(),
        requirement_hash: h.clone(),
        source_manifest_hash: h.clone(),
        ac_hash: h.clone(),
        design_hash: h.clone(),
        consumed_baseline: "historical-commit".into(),
        environment_fingerprint: "fixture-only".into(),
    };
    let verified = VerifiedArtifactRevision {
        revision_id: h.clone(),
        producer_story_id: "STORY-001".into(),
        artifact_key: "output".into(),
        declaration_hash: h.clone(),
        file: ArtifactEntry {
            relative_uri: entries[0].relative_uri.clone(),
            sha256: entries[0].sha256.clone(),
            bytes: entries[0].bytes,
        },
        context,
        delivery_binding_hash: h.clone(),
    };
    let producer = PreviewIdentity {
        project_id: project.into(),
        producer_feature_id: "FEAT-001".into(),
        producer_batch_id: "batch-fixture".into(),
        producer_story_id: "STORY-001".into(),
        producer_task_id: "historical-producer".into(),
        artifact_key: "output".into(),
        revision_id: h.clone(),
        attempt_id: "attempt-fixture".into(),
        fencing_token: 7,
        package_hash: h.clone(),
        plan_hash: h.clone(),
        source_manifest_hash: h.clone(),
        declaration_hash: h.clone(),
        delivery_binding_hash: h.clone(),
        archive_manifest_hash: hash("nestcraft/artifact-archive/v1", &entries),
        verified_revision: verified,
        proof_set_hash: h.clone(),
        final_review_hash: h.clone(),
        source_snapshot_hash: h.clone(),
    };
    pubsvc::validate_identity(&producer).unwrap();
    let publication_hash = hash(
        "nestcraft/artifact-publication/v1",
        &(&producer, &entries, "合成历史封存", "1"),
    );
    let identity = PublicationIdentity {
        publication_id: "fixture-publication".into(),
        publication_hash: publication_hash.clone(),
        producer,
        published_at: "1".into(),
    };
    let saved =
        json!({"schemaVersion":1,"identity":identity,"entries":entries,"title":"合成历史封存"});
    {
        let g = db::conn().unwrap();
        let c = g.as_ref().unwrap();
        pubsvc::ensure_schema(c).unwrap();
        crate::commands::tool_groups::enable_group(
            c,
            ctx.session_id.as_deref().unwrap(),
            "artifacts",
        )
        .unwrap();
        crate::commands::tool_groups::enable_group(
            c,
            other.session_id.as_deref().unwrap(),
            "artifacts",
        )
        .unwrap();
        // Seed a valid historical archive, never issue a tool decision or fake worker authority.
        c.execute("INSERT INTO execution_artifact_publication VALUES('fixture-publication',?1,'FEAT-001','batch-fixture','STORY-001','historical-producer','output',?2,?3,?4,'fixture-seed','fixture-seed-digest',?5,1)",
            rusqlite::params![project,h,publication_hash,identity.producer.archive_manifest_hash,saved.to_string()]).unwrap();
        for entry in &entries {
            c.execute("INSERT INTO execution_artifact_publication_file VALUES('fixture-publication',?1,?2,?3,?4,?5,?6,?7,?8)",
            rusqlite::params![project,entry.file_id,serde_json::to_string(&entry.role).unwrap().trim_matches('"'),entry.relative_uri,entry.sha256,entry.bytes,entry.media_type,format!("objects/{}",entry.sha256.trim_start_matches("sha256:"))]).unwrap();
        }
    }
    cr111_mode(&ctx, "readonly");
    let page = cr111_ok(&ctx, "artifact_publication_list", json!({"limit":1}));
    assert_eq!(page["items"][0]["publicationId"], "fixture-publication");
    assert_eq!(page["items"][0]["archiveIntegrity"], "verified");
    assert_eq!(page["items"][0]["status"], "historical");
    let detail_args = json!({"publicationId":"fixture-publication","expectedPublicationHash":publication_hash,"expectedRevision":h});
    let detail = cr111_ok(&ctx, "artifact_publication_detail", detail_args.clone());
    assert_eq!(detail["entries"].as_array().unwrap().len(), 4);
    assert_eq!(detail["readAllowed"], true);
    let mut read_args = detail_args.clone();
    read_args["fileId"] = json!(entries[0].file_id);
    read_args["offset"] = json!(1);
    read_args["length"] = json!(4);
    let chunk = cr111_ok(&ctx, "artifact_publication_read", read_args.clone());
    assert_eq!(chunk["content"], "中");
    assert_eq!(chunk["nextOffset"], 4);
    assert_eq!(chunk["fileSha256"], entries[0].sha256);
    let mut complete = String::new();
    let mut offset = 0;
    loop {
        let mut page_args = read_args.clone();
        page_args["offset"] = json!(offset);
        let page = cr111_ok(&ctx, "artifact_publication_read", page_args);
        assert_eq!(page["publicationHash"], publication_hash);
        assert_eq!(page["revisionId"], h);
        complete.push_str(page["content"].as_str().unwrap());
        match page["nextOffset"].as_u64() {
            Some(next) => {
                assert!(next > offset);
                offset = next;
            }
            None => break,
        }
    }
    assert_eq!(complete.as_bytes(), original);
    for (entry, bytes) in &files {
        let mut original_args = detail_args.clone();
        original_args["fileId"] = json!(entry.file_id);
        original_args["offset"] = json!(0);
        original_args["length"] = json!(524288);
        let body = cr111_ok(&ctx, "artifact_publication_read", original_args);
        assert_eq!(body["encoding"], "utf8");
        assert_eq!(body["content"].as_str().unwrap().as_bytes(), bytes);
        assert!(body["nextOffset"].is_null());
    }
    assert_eq!(
        cr111_raw(&other, "artifact_publication_read", read_args.clone()),
        (true, "PUBLICATION_NOT_FOUND_OR_NOT_AUTHORIZED".into())
    );
    for key in ["expectedPublicationHash", "expectedRevision"] {
        let mut bad = read_args.clone();
        bad[key] = json!(digest(b"wrong identity"));
        assert_eq!(
            cr111_raw(&ctx, "artifact_publication_read", bad),
            (true, "PUBLICATION_PREVIEW_CHANGED".into())
        );
    }
    let mut bad = read_args.clone();
    bad["offset"] = json!(2);
    assert_eq!(
        cr111_raw(&ctx, "artifact_publication_read", bad),
        (true, "PUBLICATION_READ_RANGE".into())
    );
    {
        let g = db::conn().unwrap();
        let c = g.as_ref().unwrap();
        c.execute("INSERT INTO execution_artifact_publication_event VALUES('fixture-revocation',?1,'fixture-publication','revoked','fixture-user','fixture-history','fixture-decision','revoked in fixture',2)",[project]).unwrap();
    }
    assert_eq!(
        cr111_raw(&ctx, "artifact_publication_read", read_args),
        (true, "PUBLICATION_REVOKED".into())
    );
    let detail = cr111_ok(&ctx, "artifact_publication_detail", detail_args);
    assert_eq!(detail["summary"]["status"], "revoked");
    assert_eq!(detail["readAllowed"], false);
}

#[test]
fn cr111_unbound_consumer_cannot_borrow_the_ordinary_stdio_artifacts_group() {
    let db = TestDb::new("cr111-consumer-no-lease");
    let mut ctx = cr111_pair(&db, "executor-without-lease");
    let session = "consumer-session-without-current-lease";
    {
        let db = db::conn().unwrap();
        let c = db.as_ref().unwrap();
        c.execute(
            "INSERT INTO session(id,projectId,featureId,sessionRole,permissionMode,createdAt,updatedAt)
             VALUES(?1,?2,'FEAT-001','executor','readonly',1,1)",
            rusqlite::params![session,ctx.project_id],
        ).unwrap();
        crate::commands::tool_groups::enable_group(c, session, "artifacts").unwrap();
    }
    ctx.session_id = Some(session.into());
    ctx.execution_feature_id = Some("FEAT-001".into());
    for request in [
        json!({"id":1,"method":"tools/list"}),
        json!({"id":1,"method":"tools/call","params":{"name":"artifact_publication_list","arguments":{}}}),
        json!({"id":1,"method":"tools/call","params":{"name":"enable_tool_group","arguments":{"groupId":"artifacts"}}}),
    ] {
        let response = handle_scoped_line(&ctx, &request.to_string()).unwrap();
        assert_eq!(response["result"]["isError"], true);
        assert!(response["result"].get("tools").is_none());
    }
    assert!(run_tool(&ctx, "artifact_publication_list", &json!({})).is_err());
    assert!(run_tool(&ctx, "enable_tool_group", &json!({"groupId":"artifacts"})).is_err());
}
