// Included by ai_tools::tests. This fixed merged contract is independent of
// workbench_tools()/group projection: equal counts with substituted names fail.
const CB_UNBOUND_TOOLS: [&str; 74] = [
    "get_context",
    "discover_tools",
    "enable_tool_group",
    "list_projects",
    "create_project",
    "update_project",
    "get_requirements",
    "requirement_sources",
    "requirement_manifest",
    "reverse_generate",
    "reverse_list",
    "reverse_read",
    "reverse_document",
    "execution_task_list",
    "execution_event_list",
    "execution_status",
    "execution_start",
    "execution_stop",
    "server_prepare_upload",
    "server_prepare_download",
    "server_prepare_deploy",
    "server_operation_status",
    "read_requirement_doc",
    "write_requirement_doc",
    "list_kbs",
    "create_kb",
    "knowledge_write",
    "knowledge_publish",
    "knowledge_delete",
    "knowledge_entities",
    "knowledge_cards",
    "browser_tabs",
    "browser_navigate",
    "browser_snapshot",
    "browser_act",
    "browser_wait",
    "browser_screenshot",
    "browser_diagnostics",
    "list_servers",
    "save_server",
    "generate_image",
    "read_skill",
    "fs_read",
    "knowledge_list",
    "knowledge_search",
    "knowledge_read",
    "knowledge_read_many",
    "knowledge_create",
    "knowledge_update",
    "knowledge_recycle",
    "knowledge_restore",
    "knowledge_operation_status",
    "ssh_exec",
    "ssh_connect",
    "ssh_disconnect",
    "ssh_exec_status",
    "open_panel",
    "orchestration_template_draft",
    "knowledge_links",
    "knowledge_graph",
    "dispatch_work",
    "fs_grep",
    "fs_glob",
    "web_search",
    "web_fetch",
    "advanced_search", "multi_search", "platform_search", "video_search",
    "memory_search",
    "memory_save",
    "memory_list",
    "memory_forget",
    "profile_get",
];

fn cb_rpc_tools(ctx: &ToolContext) -> Vec<Value> {
    cr111_rpc(ctx, "tools/list", json!({}))["tools"]
        .as_array()
        .unwrap()
        .clone()
}
fn cb_rpc_names(ctx: &ToolContext) -> std::collections::BTreeSet<String> {
    cb_rpc_tools(ctx)
        .iter()
        .map(|d| d["name"].as_str().unwrap().to_owned())
        .collect::<std::collections::BTreeSet<_>>()
}
fn cb_group<'a>(discovery: &'a Value, id: &str) -> &'a Value {
    discovery["groups"]
        .as_array()
        .unwrap()
        .iter()
        .find(|g| g["id"] == id)
        .unwrap()
}
fn cb_load(ctx: &ToolContext, group: &str) -> Value {
    let result = cr111_ok(ctx, "enable_tool_group", json!({"groupId":group}));
    assert_eq!(result["loaded"], group);
    assert_eq!(result["authorizationChanged"], false);
    result
}
fn cb_switch(registry: &str, enabled: bool) {
    crate::commands::capabilities::tool_set_enabled(registry.into(), enabled).unwrap();
}
fn cb_authority(ctx: &ToolContext) -> Vec<String> {
    let g = db::conn().unwrap();
    let c = g.as_ref().unwrap();
    let mut result = Vec::new();
    // All rows in authority-bearing tables, not just row counts. Loading may
    // write only its existing setting key; it cannot alter any of these values.
    for table in [
        "session",
        "project",
        "knowledge_library",
        "project_library_grant",
        "kb_project_write_grant",
        "search_root_grant",
        "capability",
    ] {
        let exists: bool = c
            .query_row(
                "SELECT EXISTS(SELECT 1 FROM sqlite_master WHERE type='table' AND name=?1)",
                [table],
                |r| r.get(0),
            )
            .unwrap();
        if !exists {
            continue;
        }
        let mut stmt = c.prepare(&format!("SELECT * FROM {table}")).unwrap();
        let columns = stmt.column_count();
        let rows = stmt
            .query_map([], |row| {
                Ok((0..columns)
                    .map(|i| format!("{:?}", row.get_ref(i).unwrap()))
                    .collect::<Vec<_>>())
            })
            .unwrap();
        let mut rows = rows.map(Result::unwrap).collect::<Vec<_>>();
        rows.sort();
        result.push(format!("{table}:{rows:?}"));
    }
    // The trusted context itself is also unchanged by model-controlled loads.
    result.push(format!(
        "{:?}:{:?}:{:?}",
        ctx.project_id, ctx.session_id, ctx.execution_feature_id
    ));
    result
}
fn cb_new_context(db: &TestDb) -> ToolContext {
    let project = "cb-project";
    let session = "cb-session";
    let root = db.dir.join("cb-project");
    std::fs::create_dir_all(root.join("src")).unwrap();
    std::fs::write(
        root.join("src/catalog.rs"),
        "pub fn catalog_canary() -> bool { true }\n",
    )
    .unwrap();
    let g = db::conn().unwrap();
    let c = g.as_ref().unwrap();
    c.execute("INSERT INTO project(id,name,type,rootUri,createdAt,updatedAt) VALUES(?1,'合成目录预算','code',?2,1,1)",
        rusqlite::params![project,root.to_str().unwrap()]).unwrap();
    c.execute("INSERT INTO session(id,projectId,permissionMode,createdAt,updatedAt) VALUES(?1,?2,'full',1,1),('cb-sibling',?2,'full',1,1)",
        rusqlite::params![session,project]).unwrap();
    crate::commands::knowledge::ai::migrate(c).unwrap();
    ToolContext {
        project_id: Some(project.into()),
        session_id: Some(session.into()),
        execution_feature_id: None,
        data_dir: db.dir.join("ai-data"),
    }
}

#[test]
fn cr111_catalog_budget_real_mcp_discover_enable_persistence_gates_and_unbound_67() {
    const CHILD: &str = "NESTCRAFT_CATALOG_BUDGET_V2_CHILD";
    if std::env::var_os(CHILD).is_none() {
        // Real handlers use the process-global application DB. Isolate this test
        // from other modules' global fixtures even with the default test runner.
        let dir = std::env::temp_dir().join(crate::models::new_id("f023cb"));
        std::fs::create_dir(&dir).unwrap();
        let executable = dir.join(if cfg!(windows) { "tests.exe" } else { "tests" });
        std::fs::copy(std::env::current_exe().unwrap(), &executable).unwrap();
        let result=std::process::Command::new(executable).args(["--exact",
            "commands::ai_tools::tests::cr111_catalog_budget_real_mcp_discover_enable_persistence_gates_and_unbound_67","--nocapture"])
            .env(CHILD,"1").output().unwrap();
        assert!(
            result.status.success(),
            "{}\n{}",
            String::from_utf8_lossy(&result.stdout),
            String::from_utf8_lossy(&result.stderr)
        );
        print!("{}", String::from_utf8_lossy(&result.stdout));
        return;
    }
    let db = TestDb::new("catalog-budget-v2");
    let legacy = ctx(&db, None);
    let historical = CB_UNBOUND_TOOLS
        .into_iter()
        .map(str::to_owned)
        .collect::<std::collections::BTreeSet<_>>();
    assert_eq!(historical.len(), 74);
    assert_eq!(cb_rpc_names(&legacy), historical);
    let canonical = workbench_tools();
    assert_eq!(canonical.len(), 90);
    assert_eq!(crate::commands::capabilities::BUILTIN_TOOLS.len(), 90);
    assert_eq!(TOOL_LABELS.len(), 90);
    let registered = canonical
        .iter()
        .map(|d| d.name)
        .collect::<std::collections::BTreeSet<_>>();
    let registries = canonical
        .iter()
        .map(|d| d.registry_id)
        .collect::<std::collections::BTreeSet<_>>();
    assert_eq!(registered.len(), 90);
    assert_eq!(registries.len(), 90);
    assert_eq!(
        registries,
        crate::commands::capabilities::BUILTIN_TOOLS
            .iter()
            .map(|t| t.0)
            .collect::<std::collections::BTreeSet<_>>()
    );
    assert_eq!(
        registered,
        crate::commands::tool_groups::TOOL_GROUPS
            .iter()
            .flat_map(|g| g.tools.iter().copied())
            .collect::<std::collections::BTreeSet<_>>()
    );
    for item in cb_rpc_tools(&legacy) {
        let def = canonical.iter().find(|d| item["name"] == d.name).unwrap();
        assert_eq!(item["inputSchema"], def.schema);
        assert_eq!(item["description"], def.description);
    }
    assert!(
        cr111_raw(&legacy, "enable_tool_group", json!({"groupId":"server"})).0,
        "no trusted session cannot persist"
    );

    let context = cb_new_context(&db);
    let sibling = ToolContext {
        session_id: Some("cb-sibling".into()),
        ..context.clone()
    };
    let defaults = cb_rpc_names(&context);
    assert_eq!(
        defaults,
        crate::commands::tool_groups::all_tool_names()
            .into_iter()
            .filter(|name| *name != "browser_batch") // browser_batch 由平台会话提供，不在 stdio tools/list 发布
            .map(str::to_owned)
            .collect::<std::collections::BTreeSet<_>>()
    );
    for name in [
        "discover_tools",
        "enable_tool_group",
        "list_projects",
        "reverse_source_snapshot",
        "server_deployment_status",
    ] {
        assert!(defaults.contains(name));
    }
    assert!(
        !cr111_raw(&context, "list_projects", json!({})).0,
        "all enabled tools must be callable without loading a group"
    );
    let discovery = cr111_ok(&context, "discover_tools", json!({}));
    assert_eq!(discovery["authorizationChanged"], false);
    assert_eq!(
        discovery["groups"].as_array().unwrap().len(),
        crate::commands::tool_groups::TOOL_GROUPS.len()
    );
    for group in crate::commands::tool_groups::TOOL_GROUPS {
        let found = cb_group(&discovery, group.id);
        assert_eq!(found["loaded"], true, "all groups are schema-visible: {}", group.id);
        assert_eq!(
            found["tools"],
            json!(group.tools),
            "all full-permission tools must remain discoverable: {}",
            group.id
        );
    }
    let authority = cb_authority(&context);
    cb_load(&context, "project");
    cb_load(&context, "server");
    cb_load(&context, "project");
    assert_eq!(cb_authority(&context), authority);
    assert_eq!(cb_rpc_names(&sibling), defaults);
    let independent = rusqlite::Connection::open(db.dir.join("workbench.db")).unwrap();
    assert_eq!(
        crate::commands::tool_groups::loaded_group_ids(&independent, context.session_id.as_deref())
            .unwrap(),
        vec!["project", "server"]
    );
    assert!(crate::commands::tool_groups::loaded_group_ids(
        &independent,
        sibling.session_id.as_deref()
    )
    .unwrap()
    .is_empty());
    // A fresh ToolContext and independent connection prove persisted recovery,
    // not a process-only cache or mutated caller object.
    let recovered = ToolContext {
        session_id: Some("cb-session".into()),
        ..context.clone()
    };
    for name in [
        "list_projects",
        "reverse_source_snapshot",
        "server_deployment_status",
    ] {
        assert!(cb_rpc_names(&recovered).contains(name));
    }
    assert!(!cr111_raw(&recovered, "list_projects", json!({})).0);
    let snapshot = cr111_ok(&recovered, "reverse_source_snapshot", json!({}));
    assert_eq!(snapshot["files"].as_array().unwrap().len(), 1);
    let file = &snapshot["files"][0];
    let read_args = cr111_source_args(&snapshot, file);
    let source = cr111_ok(&recovered, "reverse_source_read", read_args.clone());
    assert!(source["content"]
        .as_str()
        .unwrap()
        .contains("catalog_canary"));
    {
        let g = db::conn().unwrap();
        let c = g.as_ref().unwrap();
        crate::commands::servers::deployment::migrate(c).unwrap();
        cr111_trusted_fixture_host(c, "cb-host");
    }
    assert_eq!(
        cr111_raw(
            &context,
            "server_deployment_status",
            json!({"hostId":"cb-host","planId":"missing"})
        ),
        (true, "job_not_found".into()),
        "the real deployment handler must be reached"
    );

    // Load every existing group through its real schema/handler. This is an
    // intentional over-budget state; loading does not silently remove schemas.
    let authority = cb_authority(&context);
    for group in crate::commands::tool_groups::TOOL_GROUPS {
        cb_load(&context, group.id);
    }
    assert_eq!(cb_authority(&context), authority);
    let all = cb_rpc_tools(&context);
    assert_eq!(all.len(), 89);
    assert!(
        !all.iter().any(|d| d["name"] == "browser_batch"),
        "stdio tools/list must not publish browser_batch"
    );
    for def in canonical.iter().filter(|def| def.name != "browser_batch") {
        assert!(all.iter().any(|d| d["name"] == def.name
            && d["inputSchema"] == def.schema
            && d["description"] == def.description));
    }
    assert_eq!(
        cb_rpc_names(&legacy),
        historical,
        "session loads must not change no-session compatibility"
    );
    assert_eq!(cb_rpc_names(&sibling), defaults);
    let before =
        crate::commands::tool_groups::loaded_group_ids(&independent, context.session_id.as_deref())
            .unwrap();
    assert!(cr111_raw(&context, "enable_tool_group", json!({"groupId":"unknown"})).0);
    assert!(
        cr111_raw(
            &context,
            "enable_tool_group",
            json!({"groupId":"server","sessionId":"cb-sibling"})
        )
        .0
    );
    assert_eq!(
        before,
        crate::commands::tool_groups::loaded_group_ids(&independent, context.session_id.as_deref())
            .unwrap()
    );

    for (name, args) in [
        ("list_projects", json!({})),
        ("discover_tools", json!({})),
        ("enable_tool_group", json!({"groupId":"server"})),
    ] {
        cb_switch(&format!("workbench.{name}"), false);
        assert!(!cb_rpc_names(&context).contains(name));
        assert!(cr111_raw(&context, name, args).0);
        cb_switch(&format!("workbench.{name}"), true);
        assert!(cb_rpc_names(&context).contains(name));
    }
    cb_switch("workbench.reverse_source_read", false);
    assert!(
        !cb_group(&cr111_ok(&context, "discover_tools", json!({})), "project")["tools"]
            .as_array()
            .unwrap()
            .contains(&json!("reverse_source_read"))
    );
    assert!(cr111_raw(&context, "reverse_source_read", read_args.clone()).0);
    cb_switch("workbench.reverse_source_read", true);
    cr111_mode(&context, "readonly");
    assert!(cr111_raw(&context, "reverse_source_snapshot", json!({})).0);
    assert!(
        !cr111_raw(&context, "reverse_source_read", read_args).0,
        "loading never removes the original readonly route"
    );
    cr111_mode(&context, "full");
    {
        let g = db::conn().unwrap();
        g.as_ref().unwrap().execute("INSERT INTO setting_default(scope,key,value,updatedAt) VALUES('global','aiTools.enabled','0',1)
            ON CONFLICT(scope,key) DO UPDATE SET value='0'",[]).unwrap();
    }
    assert!(cb_rpc_tools(&context).is_empty());
    for (name, args) in [
        ("list_projects", json!({})),
        ("discover_tools", json!({})),
        ("enable_tool_group", json!({"groupId":"server"})),
    ] {
        assert!(cr111_raw(&context, name, args).0);
    }
    assert_eq!(
        before,
        crate::commands::tool_groups::loaded_group_ids(&independent, context.session_id.as_deref())
            .unwrap()
    );
    independent
        .execute(
            "UPDATE setting_default SET value='1' WHERE scope='global' AND key='aiTools.enabled'",
            [],
        )
        .unwrap();
    assert_eq!(cb_rpc_names(&context).len(), 89);
    assert_eq!(cb_rpc_names(&legacy), historical);
    println!("CB_MCP real handlers, exact unbound74/registered90, union/reopen/isolation, schema equality and switches exercised");
}
