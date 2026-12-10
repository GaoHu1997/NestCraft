// Included by platform_agent::tests. All production schemas and system text come
// from their real Rust constructors, never copied JSON or byte-count constants.
fn cb_platform_fixture(
    kind: &str,
    window: Option<i64>,
) -> (rusqlite::Connection, crate::models::SessionMeta) {
    let c = rusqlite::Connection::open_in_memory().unwrap();
    c.execute_batch("PRAGMA foreign_keys=ON;
        CREATE TABLE project(id TEXT PRIMARY KEY,type TEXT,rootUri TEXT);
        CREATE TABLE session(id TEXT PRIMARY KEY,projectId TEXT,serverId TEXT,featureId TEXT,featureSourceHash TEXT,
            sessionRole TEXT NOT NULL DEFAULT 'ordinary',permissionMode TEXT,runner TEXT,updatedAt INTEGER);
        CREATE TABLE message(id TEXT PRIMARY KEY,sessionId TEXT,role TEXT,content TEXT,metaJson TEXT,refsJson TEXT,createdAt INTEGER);
        CREATE TABLE knowledge_library(id TEXT PRIMARY KEY,sourceRef TEXT,revision INTEGER,enabled INTEGER);
        CREATE TABLE project_library_grant(projectId TEXT,libraryId TEXT,revision INTEGER,readAllowed INTEGER);
        CREATE TABLE capability(id TEXT PRIMARY KEY,kind TEXT,name TEXT,enabled INTEGER,description TEXT,sourceRef TEXT);
        CREATE TABLE setting_default(scope TEXT,key TEXT,value TEXT,updatedAt INTEGER,PRIMARY KEY(scope,key));
        CREATE TABLE model(providerId TEXT,modelId TEXT,contextWindow INTEGER,maxTokens INTEGER);
        CREATE TABLE mcp_server(id TEXT,name TEXT,enabled INTEGER,toolsJson TEXT);
        CREATE TABLE image_gen_config(id TEXT PRIMARY KEY, enabled INTEGER NOT NULL DEFAULT 1, orderJson TEXT NOT NULL DEFAULT '[]', defaultsJson TEXT NOT NULL DEFAULT '{}', outputDir TEXT NOT NULL DEFAULT 'generated-images', updatedAt INTEGER NOT NULL);
        INSERT OR IGNORE INTO image_gen_config(id,enabled,orderJson,defaultsJson,outputDir,updatedAt) VALUES('default',1,'[]','{}','generated-images',1);
        INSERT INTO capability VALUES('skill','skill','fixture-skill',1,'合成技能摘要，不读取正文',NULL);").unwrap();
    let project = (!kind.is_empty()).then_some("budget-project");
    if let Some(id) = project {
        c.execute(
            "INSERT INTO project VALUES(?1,?2,'C:/synthetic/catalog-budget')",
            rusqlite::params![id, kind],
        )
        .unwrap();
    }
    c.execute("INSERT INTO session(id,projectId,permissionMode,runner,updatedAt) VALUES('budget-session',?1,'full','platform',1)", [project]).unwrap();
    c.execute(
        "INSERT INTO model VALUES('budget-provider','budget-model',?1,8192)",
        [window],
    )
    .unwrap();
    crate::commands::platform_context::migrate(&c).unwrap();
    crate::commands::memory_store::ensure_schema(&c).unwrap();
    crate::commands::memory_store::upsert_profile(
        &c,
        "global",
        r#"{"preferences":["合成画像，仅用于预算回归"]}"#,
        "合成画像",
    )
    .unwrap();
    let session = serde_json::from_value(json!({"id":"budget-session","projectId":project,"serverId":null,
        "title":"合成预算回归","cliId":null,"providerId":"budget-provider","modelId":"budget-model",
        "effort":null,"draft":"","unread":null,"createdAt":1,"updatedAt":1,"messageCount":0,"runner":"platform"})).unwrap();
    (c, session)
}

fn cb_platform_context(
    session: &crate::models::SessionMeta,
) -> crate::commands::ai_tools::ToolContext {
    crate::commands::ai_tools::ToolContext {
        project_id: session.project_id.clone(),
        session_id: Some(session.id.clone()),
        execution_feature_id: None,
        data_dir: Default::default(),
    }
}

fn cb_platform_turn(
    session: &crate::models::SessionMeta,
    protocol: &str,
    model: &str,
) -> PlatformTurn {
    PlatformTurn {
        session_id: session.id.clone(),
        project_id: session.project_id.clone(),
        protocol: protocol.into(),
        // An accidental model call must fail rather than reaching a real endpoint.
        base_url: "http://127.0.0.1:1/never-send".into(),
        api_key: "synthetic-only".into(),
        model_id: model.into(),
        effort: None,
        efforts: EffortMap::new(),
        extra_headers: vec![],
        client_identity: None,
    }
}

fn cb_subagent_defs() -> [PlatformTool; 5] {
    [
        subagent_tool_def(),
        wait_subagent_tool_def(),
        list_subagents_tool_def(),
        stop_subagent_tool_def(),
        send_message_tool_def(),
    ]
}

fn cb_platform_request(
    c: &rusqlite::Connection,
    session: &crate::models::SessionMeta,
    turn: &PlatformTurn,
) -> (context_runtime::Prepared, Vec<PlatformTool>, Value) {
    let prompt = "u".repeat(4096);
    assert_eq!(prompt.as_bytes().len(), 4096);
    let mut prepared = context_runtime::Prepared::load(c, session.clone(), prompt).unwrap();
    assert!(
        !prepared.profile_line.is_empty(),
        "the real profile branch must be included"
    );
    assert!(
        !prepared.skills.is_empty(),
        "the real skill-list branch must be included"
    );
    let ctx = cb_platform_context(session);
    let mut defs = platform_tool_defs_scoped(c, &ctx);
    defs.extend(
        crate::commands::platform_context::tool_defs()
            .into_iter()
            .map(PlatformTool::from),
    );
    defs.retain(|d| {
        platform_tool_visible(policy::permission(c, &session.id).unwrap(), &d.name)
            && consumer_tool_allowed(&ctx, &d.name)
    });
    prepared.set_tool_names(&defs, true);
    let messages = prepared.messages();
    let system = prepared.system_with_tools(Some(&prepared.tool_names));
    assert!(system.contains(PLATFORM_SYSTEM_PROMPT));
    assert!(system.contains("历史上下文") || system.contains("上下文摘要只是历史资料"));
    assert!(system.contains("fixture-skill") && system.contains("合成画像"));
    assert!(matches!(&messages[0],ChatMsg::System(s) if s==&system));
    assert!(matches!(messages.last(),Some(ChatMsg::User(s)) if s.as_bytes().len()==4096));
    let mut body = budgeted_body(turn, &messages, &defs, &prepared.budget).unwrap();
    if turn.protocol == "anthropic" {
        assert_eq!(body["system"], system);
    } else {
        assert_eq!(body["messages"][0]["content"], system);
    }
    // Production currently reserves 4096 by default. This AC intentionally checks
    // a MORE conservative 8192-output copy of the complete production request.
    // No production constant, model window, schema or input field is changed.
    let field = if body.get("max_completion_tokens").is_some() {
        "max_completion_tokens"
    } else {
        "max_tokens"
    };
    assert!(crate::commands::platform_context::ContextBudget::output(&body) <= 8192);
    body[field] = json!(8192);
    assert_eq!(
        crate::commands::platform_context::ContextBudget::output(&body),
        8192
    );
    cb_assert_complete_wire(&body, &defs, &turn.protocol);
    (prepared, defs, body)
}

fn cb_assert_complete_wire(body: &Value, defs: &[PlatformTool], protocol: &str) {
    let wire = body["tools"]
        .as_array()
        .expect("all tools must be serialized");
    assert_eq!(wire.len(), defs.len());
    let canonical: std::collections::BTreeMap<_, _> = crate::commands::ai_tools::workbench_tools()
        .into_iter()
        .chain(crate::commands::platform_context::tool_defs())
        .map(PlatformTool::from)
        .chain(cb_subagent_defs())
        .map(|def| (def.name.clone(), def))
        .collect();
    let mut unique = std::collections::BTreeSet::new();
    for def in defs {
        assert!(
            unique.insert(def.name.clone()),
            "duplicate tool {}",
            def.name
        );
        let item = wire
            .iter()
            .find(|t| {
                if protocol == "anthropic" {
                    t["name"] == def.name
                } else {
                    t["function"]["name"] == def.name
                }
            })
            .unwrap();
        let (description, schema) = if protocol == "anthropic" {
            (&item["description"], &item["input_schema"])
        } else {
            assert_eq!(item["type"], "function");
            (
                &item["function"]["description"],
                &item["function"]["parameters"],
            )
        };
        assert_eq!(description, &json!(def.description));
        assert_eq!(
            schema, &def.schema,
            "schema must remain complete: {}",
            def.name
        );
        let canonical = canonical
            .get(&def.name)
            .unwrap_or_else(|| panic!("missing canonical registration for {}", def.name));
        assert_eq!(
            def.schema, canonical.schema,
            "runtime truncation: {}",
            def.name
        );
        assert_eq!(def.description, canonical.description);
    }
    for name in crate::commands::platform_context::CONTEXT_TOOLS {
        assert!(unique.contains(&name.to_owned()));
    }
}

#[test]
fn cr111_catalog_budget_real_prepared_full_catalog_fits_declared_128k_with_8192_output_and_4k_user() {
    use crate::commands::platform_context::ContextBudget;
    use sha2::{Digest, Sha256};
    // Bind later executable evidence to the actual compiled catalog, schemas,
    // system/preflight, gates and regression source. A stale binary cannot be
    // paired with this package just because it has a similarly named test.
    let pins: &[(&str, &[u8])] = &[
        ("tool_groups.rs", include_bytes!("tool_groups.rs")),
        ("ai_tools.rs", include_bytes!("ai_tools.rs")),
        (
            "ai_business_cr111.rs",
            include_bytes!("ai_business_cr111.rs"),
        ),
        ("capabilities.rs", include_bytes!("capabilities.rs")),
        ("platform_agent.rs", include_bytes!("platform_agent.rs")),
        ("platform_context.rs", include_bytes!("platform_context.rs")),
        (
            "platform_context_runtime.rs",
            include_bytes!("platform_context_runtime.rs"),
        ),
        ("platform_policy.rs", include_bytes!("platform_policy.rs")),
        (
            "ai_business_cr111_tests.rs",
            include_bytes!("ai_business_cr111_tests.rs"),
        ),
        (
            "ai_business_cr111_platform_tests.rs",
            include_bytes!("ai_business_cr111_platform_tests.rs"),
        ),
        (
            "ai_catalog_budget_cr111_tests.rs",
            include_bytes!("ai_catalog_budget_cr111_tests.rs"),
        ),
        (
            "platform_catalog_budget_cr111_tests.rs",
            include_bytes!("platform_catalog_budget_cr111_tests.rs"),
        ),
    ];
    for (file, bytes) in pins {
        println!(
            "CB_SOURCE {}",
            json!({"file":file,"sha256":format!("{:x}",Sha256::digest(bytes))})
        );
    }
    let runtime = tokio::runtime::Runtime::new().unwrap();
    let (_sender, abort) = tokio::sync::watch::channel(false);
    for kind in ["code", "work", ""] {
        for (protocol, model) in [
            ("openai", "budget-model"),
            ("openai", "gpt-5"),
            ("anthropic", "budget-model"),
        ] {
            let (c, session) = cb_platform_fixture(kind, Some(131072));
            let turn = cb_platform_turn(&session, protocol, model);
            let (mut prepared, defs, body) = cb_platform_request(&c, &session, &turn);
            assert!(!prepared.budget.unknown);
            assert_eq!(prepared.budget.window, 131072);
            let expected: std::collections::BTreeSet<String> = crate::commands::ai_tools::workbench_tools()
                .into_iter()
                // 无项目会话下 image_artifact_read/export 按设计不可见（需 project+session 作用域）
                .filter(|def| !kind.is_empty() || !matches!(def.name, "image_artifact_read" | "image_artifact_export"))
                .map(|def| def.name.to_owned())
                .chain(crate::commands::platform_context::CONTEXT_TOOLS.into_iter().map(str::to_owned))
                .chain(cb_subagent_defs().into_iter().map(|def| def.name))
                .collect();
            assert_eq!(
                defs.iter()
                    .map(|d| d.name.clone())
                    .collect::<std::collections::BTreeSet<_>>(),
                expected
            );
            for name in ["open_panel", "generate_image"] {
                assert!(defs.iter().any(|d| d.name == name), "{kind}/{protocol} missing {name}");
            }
            if !kind.is_empty() {
                for name in ["image_artifact_read", "image_artifact_export"] {
                    assert!(defs.iter().any(|d| d.name == name), "{kind}/{protocol} missing {name}");
                }
            }
            let input = ContextBudget::estimated_input(&body);
            assert_eq!(input, body.to_string().as_bytes().len() + 256);
            prepared.budget.check(&body).unwrap_or_else(|e| {
                panic!("{kind}/{protocol}/{model}: {e}; input={input}, output=8192")
            });
            assert!(input + 8192 <= 131072);
            runtime
                .block_on(context_runtime::prepare_guarded(
                    &turn,
                    &mut prepared,
                    &defs,
                    &abort,
                    None,
                ))
                .unwrap();
            assert_eq!(prepared.summary_requests, 0);
            assert_eq!(
                c.query_row("SELECT count(*) FROM message", [], |r| r.get::<_, i64>(0))
                    .unwrap(),
                0
            );
            println!(
                "CB_BUDGET {}",
                json!({"kind":kind,"protocol":protocol,"model":model,"window":131072,
                "tools":defs.len(),"wireBytes":body.to_string().len(),"inputEstimate":input,"outputReserve":8192,
                "userBytes":4096,"totalEstimate":input+8192,"remaining":131072-input-8192})
            );
        }
    }
}

#[test]
fn cr111_catalog_budget_full_catalog_is_never_trimmed_and_32k_refuses_before_accept() {
    let runtime = tokio::runtime::Runtime::new().unwrap();
    let (_sender, abort) = tokio::sync::watch::channel(false);
    for kind in ["code", "work", ""] {
        for protocol in ["openai", "anthropic"] {
            let (c, session) = cb_platform_fixture(kind, None);
            for group in crate::commands::tool_groups::TOOL_GROUPS {
                crate::commands::tool_groups::enable_group(&c, &session.id, group.id).unwrap();
            }
            let loaded =
                crate::commands::tool_groups::loaded_group_ids(&c, Some(&session.id)).unwrap();
            let turn = cb_platform_turn(&session, protocol, "budget-model");
            let (mut prepared, defs, body) = cb_platform_request(&c, &session, &turn);
            // Platform groups are a prompt organization aid; all enabled
            // internal definitions remain present, including code-specific
            // operations whose dispatch still performs its own authorization.
            let expected: std::collections::BTreeSet<_> = crate::commands::ai_tools::workbench_tools()
                .into_iter()
                // 无项目会话下 image_artifact_read/export 按设计不可见（需 project+session 作用域）
                .filter(|def| !kind.is_empty() || !matches!(def.name, "image_artifact_read" | "image_artifact_export"))
                .map(|def| def.name.to_owned())
                .chain(crate::commands::platform_context::CONTEXT_TOOLS.into_iter().map(str::to_owned))
                .chain(cb_subagent_defs().into_iter().map(|def| def.name))
                .collect();
            assert_eq!(
                defs.iter()
                    .map(|d| d.name.clone())
                    .collect::<std::collections::BTreeSet<_>>(),
                expected
            );
            assert_eq!(prepared.budget.window, 32768);
            for def in crate::commands::ai_tools::workbench_tools() {
                // 无项目会话下 image_artifact_read/export 按设计不可见
                if kind.is_empty() && matches!(def.name, "image_artifact_read" | "image_artifact_export") {
                    continue;
                }
                assert!(defs
                    .iter()
                    .any(|d| d.name == def.name && d.schema == def.schema));
            }
            assert!(prepared
                .budget
                .check(&body)
                .unwrap_err()
                .starts_with("CONTEXT_BUDGET_EXCEEDED"));
            assert!(runtime
                .block_on(context_runtime::prepare_guarded(
                    &turn,
                    &mut prepared,
                    &defs,
                    &abort,
                    None
                ))
                .unwrap_err()
                .starts_with("CONTEXT_BUDGET_EXCEEDED"));
            assert_eq!(
                loaded,
                crate::commands::tool_groups::loaded_group_ids(&c, Some(&session.id)).unwrap()
            );
            assert_eq!(prepared.summary_requests, 0);
            assert_eq!(
                c.query_row("SELECT count(*) FROM message", [], |r| r.get::<_, i64>(0))
                    .unwrap(),
                0
            );
            cb_assert_complete_wire(&body, &defs, protocol);
        }
    }
}

#[test]
fn cr111_catalog_budget_configured_small_window_still_refuses_before_accept() {
    let runtime = tokio::runtime::Runtime::new().unwrap();
    let (_sender, abort) = tokio::sync::watch::channel(false);
    for kind in ["code", "work", ""] {
        for protocol in ["openai", "anthropic"] {
            let (c, session) = cb_platform_fixture(kind, Some(8192));
            let turn = cb_platform_turn(&session, protocol, "budget-model");
            let (mut prepared, defs, body) = cb_platform_request(&c, &session, &turn);
            assert!(!prepared.budget.unknown);
            assert_eq!(prepared.budget.window, 8192);
            assert!(prepared
                .budget
                .check(&body)
                .unwrap_err()
                .starts_with("CONTEXT_BUDGET_EXCEEDED"));
            assert!(runtime
                .block_on(context_runtime::prepare_guarded(
                    &turn,
                    &mut prepared,
                    &defs,
                    &abort,
                    None
                ))
                .unwrap_err()
                .starts_with("CONTEXT_BUDGET_EXCEEDED"));
            assert_eq!(prepared.summary_requests, 0);
            assert!(
                crate::commands::tool_groups::loaded_group_ids(&c, Some(&session.id))
                    .unwrap()
                    .is_empty()
            );
            assert_eq!(
                c.query_row("SELECT count(*) FROM message", [], |r| r.get::<_, i64>(0))
                    .unwrap(),
                0
            );
        }
    }
}

#[test]
fn cr111_catalog_budget_platform_switches_and_readonly_still_filter_loaded_groups() {
    let (c, session) = cb_platform_fixture("code", None);
    let ctx = cb_platform_context(&session);
    for group in ["project", "server"] {
        crate::commands::tool_groups::enable_group(&c, &session.id, group).unwrap();
    }
    assert!(platform_tool_defs_scoped(&c, &ctx)
        .iter()
        .any(|d| d.name == "server_prepare_software_deployment"));
    c.execute("INSERT INTO capability VALUES('off','tool','workbench.server_prepare_software_deployment',0,NULL,NULL)",[]).unwrap();
    assert!(!platform_tool_defs_scoped(&c, &ctx)
        .iter()
        .any(|d| d.name == "server_prepare_software_deployment"));
    c.execute("UPDATE capability SET enabled=1 WHERE id='off'", [])
        .unwrap();
    c.execute(
        "UPDATE session SET permissionMode='readonly' WHERE id=?1",
        [&session.id],
    )
    .unwrap();
    let mode = policy::permission(&c, &session.id).unwrap();
    let visible: Vec<_> = platform_tool_defs_scoped(&c, &ctx)
        .into_iter()
        .filter(|d| policy::visible(mode, &d.name))
        .collect();
    assert!(visible.iter().any(|d| d.name == "server_deployment_status"));
    assert!(!visible
        .iter()
        .any(|d| d.name == "server_prepare_software_deployment"
            || d.name == "reverse_propose_assisted"
            || d.name == "create_project"));
    c.execute(
        "INSERT INTO setting_default VALUES('global','aiTools.enabled','0',1)",
        [],
    )
    .unwrap();
    assert!(platform_tool_defs_scoped(&c, &ctx).is_empty());
    assert_eq!(
        crate::commands::tool_groups::loaded_group_ids(&c, Some(&session.id)).unwrap(),
        vec!["project", "server"]
    );
    c.execute(
        "UPDATE setting_default SET value='1' WHERE key='aiTools.enabled'",
        [],
    )
    .unwrap();
    c.execute(
        "UPDATE session SET permissionMode='full' WHERE id=?1",
        [&session.id],
    )
    .unwrap();
    assert!(platform_tool_defs_scoped(&c, &ctx)
        .iter()
        .any(|d| d.name == "server_prepare_software_deployment"));
}
