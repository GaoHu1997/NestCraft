#[test]
fn cr111_platform_tool_definitions_follow_enabled_group_and_permission_mode() {
    let c = rusqlite::Connection::open_in_memory().unwrap();
    c.execute_batch("CREATE TABLE project(id TEXT PRIMARY KEY,type TEXT);INSERT INTO project VALUES('p','code');
        CREATE TABLE session(id TEXT PRIMARY KEY,projectId TEXT,serverId TEXT,featureId TEXT,permissionMode TEXT,sessionRole TEXT);
        INSERT INTO session VALUES('ordinary','p',NULL,NULL,'readonly','ordinary'),('feature','p',NULL,'FEAT-001','full','ordinary'),('consumer-session-absent','p',NULL,'FEAT-001','readonly','executor');
        CREATE TABLE setting_default(scope TEXT,key TEXT,value TEXT,updatedAt INTEGER,PRIMARY KEY(scope,key));
        CREATE TABLE capability(id TEXT PRIMARY KEY,kind TEXT,name TEXT,enabled INTEGER,risk TEXT,builtin INTEGER,createdAt INTEGER);
        INSERT INTO capability VALUES('off','tool','workbench.artifact_publication_read',0,'low',1,1);").unwrap();
    let context = |session: &str, feature: Option<&str>| crate::commands::ai_tools::ToolContext {
        project_id: Some("p".into()), session_id: Some(session.into()),
        execution_feature_id: feature.map(str::to_owned), data_dir: Default::default(),
    };
    let ordinary_ctx = context("ordinary", None);
    let ordinary_all = platform_tool_defs_scoped(&c, &ordinary_ctx);
    assert!(!ordinary_all
        .iter()
        .any(|d| d.name == "reverse_source_snapshot"));
    assert!(!ordinary_all
        .iter()
        .any(|d| d.name == "artifact_publication_list"));
    crate::commands::tool_groups::enable_group(&c, "ordinary", "artifacts").unwrap();
    let ordinary = platform_tool_defs_scoped(&c, &ordinary_ctx);
    assert!(ordinary
        .iter()
        .any(|d| d.name == "artifact_publication_list"));
    assert!(ordinary
        .iter()
        .any(|d| d.name == "artifact_publication_detail"));
    assert!(!ordinary
        .iter()
        .any(|d| d.name == "artifact_publication_read"));
    assert!(!ordinary.iter().any(|d| d.name == "reverse_source_snapshot"));
    assert!(policy::visible(
        policy::Permission::Readonly,
        "server_deployment_status"
    ));
    crate::commands::tool_groups::enable_group(&c, "feature", "artifacts").unwrap();
    crate::commands::tool_groups::enable_group(&c, "feature", "server").unwrap();
    let feature = platform_tool_defs_scoped(&c, &context("feature", Some("FEAT-001")));
    assert!(!feature
        .iter()
        .any(|d| d.name.starts_with("artifact_publication_")));
    assert!(feature.iter().any(|d| d.name == "server_deployment_plan"));
    assert!(feature.iter().any(|d| d.name == "server_deployment_status"));
    // Persisting a group alone cannot substitute for the current worker's lease.
    crate::commands::tool_groups::enable_group(&c, "consumer-session-absent", "artifacts").unwrap();
    let unverified = context("consumer-session-absent", Some("FEAT-001"));
    assert!(platform_tool_defs_scoped(&c, &unverified).is_empty());
    assert!(platform_tool_defs_scoped(&c, &context("consumer-session-absent", None)).is_empty());
}

#[test]
fn cr111_v4_deployment_job_state_contract_is_scoped_to_its_typed_writes() {
    use crate::commands::servers::deployment::contract::{known_state, terminal};
    for (states, completed, expected) in [
        (&["succeeded"][..], true, ("succeeded", false)),
        (&["failed", "failed-restored", "failed-partial", "recovery-failed", "cancelled"][..], true, ("failed", true)),
        (&["starting", "waiting-lock", "preflight", "staging", "installing", "configuring", "activating", "checking", "compensating", "cancelling"][..], false, ("unknown", false)),
        (&["unknown"][..], false, ("unknown", true)),
    ] {
        for state in states {
            assert!(known_state(state));
            assert_eq!(terminal(state), completed);
            let value = json!({"job":{"state":state,"completed":completed,"receipt":{"state":state}}});
            let outcome = ToolOutcome::delivered(value.to_string(), false);
            for name in ["server_reconcile_deployment", "server_cancel_deployment"] {
                assert_eq!(outcome.journal_result(name), expected, "{name}: {state}");
            }
            assert_eq!(outcome.journal_result("mcp__other__tool"), ("succeeded", false));
        }
    }
    for value in [json!({"job":{"state":"future","completed":true}}),
        json!({"job":{"state":"succeeded","completed":true}}),
        json!({"job":{"state":"succeeded","completed":false,"receipt":{"state":"succeeded"}}})] {
        assert_eq!(ToolOutcome::delivered(value.to_string(), false).journal_result("server_reconcile_deployment"), ("unknown", true));
    }
    assert_eq!(ToolOutcome::transport_error("revision_or_terminal_conflict".into()).journal_result("server_cancel_deployment"), ("failed", true));
    assert_eq!(ToolOutcome::transport_error("OPERATION_UNKNOWN：tool_disabled".into()).journal_result("server_cancel_deployment"), ("unknown", true));
    let mut committed_cancel = json!({"status":"unknown","outcomeReason":"cancel_peer_result_unknown",
        "job":{"state":"cancelling","completed":false,"revision":4,"planId":"plan-a","jobId":"job-a","remoteRunId":"run-a"}});
    let delivered = ToolOutcome::delivered(committed_cancel.to_string(), false);
    assert_eq!(delivered.journal_result("server_cancel_deployment"), ("unknown", false));
    assert_eq!(delivered.journal_result("server_reconcile_deployment"), ("unknown", true));
    assert_eq!(ToolOutcome::delivered(committed_cancel.to_string(), true).journal_result("server_cancel_deployment"), ("unknown", true));
    committed_cancel["job"]["remoteRunId"] = Value::Null;
    assert_eq!(ToolOutcome::delivered(committed_cancel.to_string(), false).journal_result("server_cancel_deployment"), ("unknown", true));
}

#[test]
fn cr111_v4_platform_loop_journals_real_typed_deployment_receipts_without_replay() {
    use crate::commands::servers::{approvals, deployment, HostAuth};
    use rusqlite::params;
    const CHILD: &str = "NESTCRAFT_FEAT023_V4_JOURNAL_CHILD";
    if std::env::var_os(CHILD).is_none() {
        // The production business path uses a global DB, data root and SSH
        // registry. A separate executable location keeps its data root isolated.
        let child_dir = std::env::temp_dir().join(crate::models::new_id("f023j"));
        std::fs::create_dir(&child_dir).unwrap();
        let executable = child_dir.join(if cfg!(windows) { "tests.exe" } else { "tests" });
        std::fs::copy(std::env::current_exe().unwrap(), &executable).unwrap();
        let result = std::process::Command::new(executable)
            .args(["--exact", "commands::platform_agent::tests::cr111_v4_platform_loop_journals_real_typed_deployment_receipts_without_replay", "--nocapture"])
            .env(CHILD, "1").output().unwrap();
        assert!(result.status.success(), "{}\n{}", String::from_utf8_lossy(&result.stdout), String::from_utf8_lossy(&result.stderr));
        print!("{}", String::from_utf8_lossy(&result.stdout));
        eprint!("{}", String::from_utf8_lossy(&result.stderr));
        return;
    }

    let executable = std::env::current_exe().unwrap();
    let root = executable.parent().unwrap().join("fixture");
    std::fs::create_dir_all(root.join("dist")).unwrap();
    std::fs::write(root.join("dist/app"), b"synthetic application bytes").unwrap();
    // Use the same pinned release loader as the product, with no synthetic registration.
    deployment::release::initialize_host(crate::storage_layout::StartupMode::Product);
    crate::db::init(&root.join("workbench.db")).unwrap();
    let rt = tokio::runtime::Runtime::new().unwrap();
    let host = "feat023-v4-loopback";
    let project = "feat023-v4-project";
    let provider = "feat023-v4-local-provider";
    let model = "mock-model";
    let (port, connections, observation) = rt.block_on(crate::ssh::sftp_fixture::start_observed(std::time::Duration::ZERO));
    let fingerprint = rt.block_on(crate::ssh::probe_host_key("127.0.0.1", port)).unwrap();
    {
        let g = crate::db::conn().unwrap(); let c = g.as_ref().unwrap();
        crate::ssh::trust::migrate(c).unwrap();
        c.execute("INSERT INTO project(id,name,type,rootUri,createdAt,updatedAt) VALUES(?1,?1,'code',?2,1,1)", params![project, root.to_str().unwrap()]).unwrap();
        c.execute("INSERT INTO provider(id,name,protocol,createdAt,updatedAt) VALUES(?1,?1,'openai',1,1)", [provider]).unwrap();
        c.execute("INSERT INTO model(id,providerId,modelId,displayName,contextWindow,maxTokens,createdAt)
            VALUES('feat023-v4-local-model',?1,?2,?2,131072,4096,1)", params![provider,model]).unwrap();
        c.execute("INSERT INTO server_host(id,name,host,port,username,authType,createdAt) VALUES(?1,?1,'127.0.0.1',?2,'smoke','none',1)",params![host,port]).unwrap();
        c.execute("INSERT INTO ssh_host_trust(targetKey,host,port,username,fingerprint,trustedAt,revision) VALUES(?1,'127.0.0.1',?2,'smoke',?3,1,'r1')",params![json!(["127.0.0.1",port,"smoke"]).to_string(),port,fingerprint]).unwrap();
    }
    // Existing in-memory test peer accepts only these fixed fixture values;
    // the saved host auth stays 'none', and the peer exposes no machine files.
    rt.block_on(crate::ssh::connect(host, "127.0.0.1", port, "smoke", &HostAuth::Password{password:"smoke-pass".into()}, &fingerprint, "r1")).unwrap();
    let connection = crate::ssh::get_connection(host, "smoke", "127.0.0.1", port, &fingerprint, "r1").unwrap();
    let channel = tauri::ipc::Channel::<Value>::new(|_| Ok(()));
    let (_send, abort) = tokio::sync::watch::channel(false);
    let mut spec: Value = serde_json::from_str(include_str!("testdata/server-deployment-spec.json")).unwrap();
    spec["targetRequirements"]["architectures"] = json!(["x86_64"]);

    for (index, (tool, job_state, journal, is_error)) in [
        ("server_reconcile_deployment", "unknown", "unknown", true),
        ("server_cancel_deployment", "cancelling", "unknown", false),
        ("server_reconcile_deployment", "failed", "failed", true),
    ].into_iter().enumerate() {
        let session = format!("feat023-v4-session-{index}");
        // An unknown or cancelling run retains its target-root lock. Each
        // independent fixture uses a different canonical memory-only directory.
        let remote = format!("/srv/vector/case-{index}");
        spec["remoteRoot"] = json!(&remote);
        observation.seed_file(&format!("{remote}/fixture-root"), vec![]);
        let ctx = crate::commands::ai_tools::ToolContext {
            project_id: Some(project.into()), session_id: Some(session.clone()), data_dir: root.join("data"), execution_feature_id: None,
        };
        crate::db::conn().unwrap().as_ref().unwrap().execute(
            "INSERT INTO session(id,projectId,serverId,providerId,modelId,runner,permissionMode,createdAt,updatedAt)
             VALUES(?1,?2,?3,?4,?5,'platform','platform:full',1,1)", params![session,project,host,provider,model]).unwrap();
        // Typed deployment coverage explicitly loads the original full server group.
        {
            let g = crate::db::conn().unwrap();
            crate::commands::tool_groups::enable_group(g.as_ref().unwrap(), &session, "server").unwrap();
        }
        let run = |calls: &[(&str, Value)]| {
            let responses = calls.iter().map(|(tool,args)| {
                let id = crate::models::new_id("f023");
                sse(openai_tool_call_sse(&[openai_tool_call(0, &id, tool, &args.to_string())]))
            }).chain([sse(openai_text_sse(&["已读取原回执"]))]).collect();
            let (base, log) = spawn_mock_model(responses);
            let turn = PlatformTurn { session_id:session.clone(),project_id:Some(project.into()),protocol:"openai".into(),
                base_url:platform_chat_url(&base,"openai").unwrap(),api_key:"fixture-only".into(),model_id:model.into(),
                effort:None,efforts:EffortMap::new(),extra_headers:vec![],client_identity:None };
            let session_meta = crate::commands::chat::chat_session_get(session.clone()).unwrap();
            let payload = SendPayload {session_id:session.clone(),content:"核对合成任务".into(),refs:vec![],attachments:vec![],permission_id:None};
            let (mut prepared, defs) = {
                let g = crate::db::conn().unwrap(); let c = g.as_ref().unwrap();
                let prepared = context_runtime::Prepared::load(c,session_meta,payload.content.clone()).unwrap();
                let mut defs = platform_tool_defs_scoped(c,&ctx);
                defs.extend(crate::commands::platform_context::tool_defs().into_iter().map(PlatformTool::from));
                defs.retain(|def| policy::visible(policy::permission(c,&session).unwrap(), &def.name));
                (prepared, defs)
            };
            assert!(!prepared.budget.unknown);
            assert_eq!(prepared.budget.window, 131072);
            assert!(calls.iter().all(|(name,_)| defs.iter().any(|def| def.name == *name)));
            prepared.set_tool_names(&defs,true);
            if index == 0 && calls.first().is_some_and(|(name,_)| *name == "server_prepare_software_deployment") {
                // A configured window consumed by the output reserve must fail
                // preflight before a model request or any business write.
                let sufficient = std::mem::replace(&mut prepared.budget,
                    crate::commands::platform_context::ContextBudget::from_model(Some(4096),Some(4096)));
                let refused = rt.block_on(context_runtime::prepare_guarded(&turn,&mut prepared,&defs,&abort,None));
                prepared.budget = sufficient;
                assert!(refused.unwrap_err().starts_with("CONTEXT_BUDGET_EXCEEDED"));
                assert!(log.lock().unwrap().is_empty());
                let g = crate::db::conn().unwrap(); let c = g.as_ref().unwrap();
                assert_eq!(c.query_row("SELECT count(*) FROM message WHERE sessionId=?1",[&session],|row| row.get::<_,i64>(0)).unwrap(),0);
                assert_eq!(c.query_row("SELECT count(*) FROM server_deployment_job WHERE session_id=?1",[&session],|row| row.get::<_,i64>(0)).unwrap(),0);
            }
            rt.block_on(context_runtime::prepare_guarded(&turn,&mut prepared,&defs,&abort,None)).unwrap();
            {
                let g = crate::db::conn().unwrap();
                prepared.accept(g.as_ref().unwrap(),&payload,&abort).unwrap();
            }
            let mut messages = prepared.messages();
            prepared.base_len = messages.len();
            let mut outcome = StreamOutcome::default();
            rt.block_on(run_tool_loop_context(&turn,&ctx,&mut messages,&channel,&abort,&mut outcome,Some(&mut prepared),None,permission::Policy::Legacy)).unwrap();
            {
                let g = crate::db::conn().unwrap();
                prepared.persist(g.as_ref().unwrap(),&outcome,&messages[prepared.base_len-1..]).unwrap();
            }
            assert_eq!(outcome.tool_results.len(), calls.len());
            assert_eq!(log.lock().unwrap().len(), calls.len()+1);
            (outcome, log, prepared.pending_results)
        };
        let (prepared, _, _) = run(&[("server_prepare_software_deployment",json!({"hostId":host,"operationId":format!("op-{index}"),"spec":spec}))]);
        assert!(!prepared.tool_results[0].2, "{:?}", prepared.tool_results);
        let plan: Value = serde_json::from_str(&prepared.tool_results[0].1).unwrap();
        assert_eq!(plan["status"], "prepared");
        let plan_id = plan["planId"].as_str().unwrap();
        let (pending, _, _) = run(&[("server_request_deployment_approval",json!({"hostId":host,"planId":plan_id,"manifestHash":plan["manifestHash"]}))]);
        assert!(!pending.tool_results[0].2, "{:?}", pending.tool_results);
        let approval: Value = serde_json::from_str(&pending.tool_results[0].1).unwrap();
        assert_eq!(approval["state"], "pending");
        assert_eq!(approval.as_object().unwrap().len(), 2);
        let request_id = approval["requestId"].as_str().unwrap();
        let epoch = format!("fixture-journal-approval-{index}");
        let ticket = {
            let g = crate::db::conn().unwrap(); let c = g.as_ref().unwrap();
            assert_eq!(c.query_row("SELECT status FROM tool_approval WHERE id=?1",[request_id],|r|r.get::<_,String>(0)).unwrap(),"pending");
            assert_eq!(c.query_row("SELECT count(*) FROM server_deployment_job WHERE plan_id=?1",[plan_id],|r|r.get::<_,i64>(0)).unwrap(),0);
            // Explicit host-side approval; the model only requested pending.
            let now = crate::models::now_ms();
            let frozen = approvals::claim_and_freeze(c, request_id, now, &epoch).unwrap();
            approvals::issue_deployment_ticket(c, request_id, &epoch, frozen, connection.clone(), now).unwrap()
        };
        let sftp_before_dispatch = observation.snapshot().sftp_sessions;
        let dispatch = deployment::dispatch_frozen_deployment(ticket, connection.clone()).unwrap();
        assert_eq!(dispatch.plan_id, plan_id);
        // The memory peer has no setstat or real runner, so this dispatch must
        // reserve just one job, enter SFTP and report an unconfirmed outcome.
        assert_eq!(observation.snapshot().sftp_sessions, sftp_before_dispatch + 1);
        assert_eq!(dispatch.status, "unknown");
        assert!(!dispatch.ack_verified);
        let (binding_bytes, expected_revision) = {
            let g = crate::db::conn().unwrap(); let c = g.as_ref().unwrap();
            approvals::settle_deployment(c, request_id, &epoch, &serde_json::to_value(&dispatch).unwrap(), crate::models::now_ms()).unwrap();
            c.query_row("SELECT binding_json,revision FROM server_deployment_job WHERE job_id=?1 AND plan_id=?2 AND remote_run_id=?3 AND state='unknown'",
                params![dispatch.job_id,plan_id,dispatch.remote_run_id], |r| Ok((r.get::<_,String>(0)?,r.get::<_,u64>(1)?))).unwrap()
        };
        let dir = format!("{remote}/.nestcraft-deploy/runs/{}", dispatch.remote_run_id);
        // Model only observes the remote vectors. Seed the stored identity in
        // the isolated peer after dispatch; this cannot create/pin a local Arc.
        observation.seed_file(&format!("{dir}/instance.json"), binding_bytes.as_bytes().to_vec());
        if job_state == "failed" {
            // Deliver a failure vector through the real SFTP, identity and receipt
            // validators. No perfect success or health pass is injected.
            let mut receipt: Value = serde_json::from_str(include_str!("testdata/server-deployment-receipt.json")).unwrap();
            receipt["binding"] = serde_json::from_str(&binding_bytes).unwrap();
            receipt["state"] = json!("failed");
            receipt["reasonCode"] = json!("fixture_install_failed");
            receipt["installResult"] = json!({"state":"failed","stepId":null,"exitCode":1,"reasonCode":"fixture_install_failed","verifiedReleaseId":null});
            for key in ["serviceResult", "healthResult"] { receipt[key] = receipt["compensationResult"].clone(); }
            receipt["service"] = Value::Null;
            receipt["healthAttempts"] = json!(0);
            receipt["healthObservations"] = json!([]);
            receipt["healthCheckResults"] = json!({});
            observation.seed_file(&format!("{dir}/receipt.json"), serde_json::to_vec(&receipt).unwrap());
        }
        let before_observe = observation.snapshot().sftp_sessions;
        let args = json!({"hostId":host,"planId":plan_id,"expectedRevision":expected_revision});
        let (outcome, log, pending_results) = run(&[(tool,args.clone())]);
        assert_eq!(observation.snapshot().sftp_sessions, before_observe + 1);
        let raw = &outcome.tool_results[0].1;
        let value: Value = serde_json::from_str(raw).expect(raw);
        assert_eq!(value["job"]["state"], job_state, "{raw}");
        assert_eq!(value["job"]["completed"], job_state == "failed");
        assert_eq!(value["job"]["jobId"], dispatch.job_id);
        assert_eq!(value["job"]["remoteRunId"], dispatch.remote_run_id);
        assert_eq!(value["job"]["revision"], expected_revision + 1);
        assert_eq!(outcome.tool_results[0].2, is_error);
        let sent: Value = serde_json::from_str(&log.lock().unwrap()[1]).unwrap();
        let wire = sent["messages"].as_array().unwrap().iter().find(|m|
            m["role"]=="tool" && m["tool_call_id"]==outcome.tool_results[0].0).unwrap()["content"].as_str().unwrap();
        if raw.len() <= crate::commands::platform_context::MAX_PAGE_BYTES {
            assert_eq!(wire, raw);
        } else {
            let page: Value = serde_json::from_str(wire).unwrap();
            assert_eq!(page["stored"], true);
            assert_eq!(page["bytes"], raw.len());
            assert_eq!(page["untrusted"], true);
            assert_eq!(page["preview"], crate::commands::platform_context::byte_page(raw,0,256).unwrap()["content"]);
            assert_eq!(pending_results.get(page["id"].as_str().unwrap()), Some(raw));
        }
        let read_args = json!({"hostId":host,"planId":plan_id});
        let count = |sql: &str| crate::db::conn().unwrap().as_ref().unwrap().query_row(sql,[&session],|r|r.get::<_,i64>(0)).unwrap();
        let state = crate::db::conn().unwrap().as_ref().unwrap().query_row("SELECT state FROM platform_operation WHERE sessionId=?1 AND tool=?2",params![session,tool],|r|r.get::<_,String>(0)).unwrap();
        assert_eq!(state, journal);
        if journal == "unknown" {
            let snapshot = observation.snapshot();
            let (retry, _, _) = run(&[(tool,json!({"hostId":host,"planId":plan_id,"expectedRevision":value["job"]["revision"]})),("server_deployment_status",read_args)]);
            assert!(retry.tool_results[0].2 && retry.tool_results[0].1.contains("已阻止自动重放"));
            assert!(!retry.tool_results[1].2);
            let queried: Value = serde_json::from_str(&retry.tool_results[1].1).unwrap();
            let mut domain_status = value.clone();
            if job_state == "cancelling" {
                // These two fields only describe this cancel call. The same
                // persisted plan/job/timeline must be returned by plain status.
                let object = domain_status.as_object_mut().unwrap();
                assert_eq!(object.remove("status"), Some(json!("unknown")));
                assert_eq!(object.remove("outcomeReason"), Some(json!("cancel_peer_result_unknown")));
                assert!(value["job"]["cancelNonce"].as_str().is_some_and(deployment::contract::hex));
            }
            assert_eq!(queried, domain_status);
            assert_eq!(observation.snapshot(), snapshot);
        }
        assert_eq!(count("SELECT count(*) FROM platform_operation WHERE sessionId=?1"),3);
        assert_eq!(count("SELECT count(*) FROM server_deployment_job WHERE session_id=?1"),1);
        eprintln!("typed job state={job_state}, journal={journal}, isError={is_error}; original IDs and body preserved");
    }
    assert_eq!(connections.load(std::sync::atomic::Ordering::SeqCst), 1);
    assert!(observation.snapshot().execs.is_empty());
    rt.block_on(crate::ssh::disconnect(host));
}
