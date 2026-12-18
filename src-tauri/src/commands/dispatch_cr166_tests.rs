use super::*;

fn server(name: &str, transport: &str) -> McpRow {
    McpRow {
        id: name.into(), builtin: false, name: name.into(), transport: transport.into(),
        command: Some(std::env::current_exe().unwrap().to_string_lossy().into()), args: vec![], env: BTreeMap::new(),
        url: Some("https://example.invalid/mcp".into()), auth_mode: "oauth".into(), auth_status: "unauthenticated".into(),
    }
}

#[test]
fn cr166_mcp_default_skips_expected_qualification_and_explicit_fails() {
    let workbench = built_in_workbench_row(std::path::Path::new("D:/fixture"), None, None, None);
    let rows = vec![workbench, server("stdio", "stdio"), server("unauthorized", "http")];
    let (selected, skipped) = select_subagent_mcp_servers("claude", rows.clone(), None, &|_| Ok(None)).unwrap();
    assert_eq!(selected.iter().map(|s| s.name.as_str()).collect::<Vec<_>>(), ["workbench", "stdio"]);
    assert_eq!(skipped[0].reason_code, "unauthorized");
    let snapshot = subagent_mcp_snapshot(&selected,&skipped,"claude");
    assert_eq!(snapshot["selected"],serde_json::json!(["workbench","stdio","unauthorized"]));
    assert_eq!(snapshot["injected"],serde_json::json!(["workbench","stdio"]));
    assert_eq!(snapshot["pending"],snapshot["injected"]);
    assert_eq!(snapshot["confirmedConnected"],serde_json::json!([]));
    assert_eq!(snapshot["confirmation"],"pending");
    assert_eq!(subagent_mcp_snapshot(&[],&[],"claude")["confirmation"],"unknown");
    assert_eq!(subagent_mcp_snapshot(&selected,&skipped,"codex")["confirmation"],"unavailable");
    assert_eq!(subagent_mcp_snapshot(&selected,&skipped,"grok")["confirmation"],"unavailable");
    assert!(select_subagent_mcp_servers("claude", rows.clone(), Some(&["unauthorized".into()]), &|_| Ok(None)).is_err());
    let (only_builtin, _) = select_subagent_mcp_servers("codex", rows.clone(), Some(&[]), &|_| Ok(None)).unwrap();
    assert_eq!(only_builtin.len(), 1);
    assert!(select_subagent_mcp_servers("codex", rows, Some(&["disabled".into()]), &|_| Ok(None)).is_err());
}

#[test]
fn cr166_enabled_mcp_catalog_fails_closed_on_bad_rows_and_json() {
    let conn = rusqlite::Connection::open_in_memory().unwrap();
    conn.execute_batch("CREATE TABLE mcp_server(
        id TEXT,name TEXT,transport TEXT,command TEXT,argsJson TEXT,envJson TEXT,url TEXT,
        authMode TEXT,authStatus TEXT,enabled INTEGER
    );
    INSERT INTO mcp_server VALUES('mcp-1','valid','stdio','node','[\"--serve\"]','{\"MODE\":\"safe\"}',NULL,'none','unauthenticated',1);").unwrap();
    let rows = enabled_subagent_mcp_servers_on(&conn).unwrap();
    assert_eq!(rows.len(),1);
    assert_eq!(rows[0].args,vec!["--serve".to_string()]);
    assert_eq!(rows[0].env.get("MODE").map(String::as_str),Some("safe"));

    conn.execute("UPDATE mcp_server SET argsJson='{}'",[]).unwrap();
    assert!(enabled_subagent_mcp_servers_on(&conn).err().unwrap().starts_with("MCP_CATALOG_DECODE_ERROR"));
    conn.execute("UPDATE mcp_server SET argsJson='[]',envJson='[]'",[]).unwrap();
    assert!(enabled_subagent_mcp_servers_on(&conn).err().unwrap().starts_with("MCP_CATALOG_DECODE_ERROR"));
    conn.execute("UPDATE mcp_server SET envJson='{}',transport='unknown'",[]).unwrap();
    assert!(enabled_subagent_mcp_servers_on(&conn).err().unwrap().starts_with("MCP_CATALOG_SCHEMA_ERROR"));
    conn.execute("UPDATE mcp_server SET transport='stdio',command=NULL",[]).unwrap();
    assert!(enabled_subagent_mcp_servers_on(&conn).err().unwrap().starts_with("MCP_CATALOG_SCHEMA_ERROR"));
    conn.execute("UPDATE mcp_server SET command='node',id=CAST(X'FF' AS TEXT)",[]).unwrap();
    assert!(enabled_subagent_mcp_servers_on(&conn).err().unwrap().starts_with("MCP_CATALOG_DB_ERROR"));
}

#[test]
fn cr166_mcp_host_failures_are_not_misreported_as_unauthorized() {
    let mut http = server("remote", "http");
    http.auth_status = "authenticated".into();
    for reason in ["sqlite error private-token", "MCP令牌刷新失败", "MCP端点已变化，旧令牌已失效，请重新授权"] {
        let error = select_subagent_mcp_servers("codex", vec![http.clone()], None, &|_| Err(reason.into())).err().unwrap();
        assert!(error.starts_with("MCP_CREDENTIAL_HOST_ERROR"));
        assert!(!error.contains("private-token"));
    }
    let (_, skipped) = select_subagent_mcp_servers("grok", vec![http], None, &|_| panic!("unsupported transport must not read secrets")).unwrap();
    assert_eq!(skipped[0].reason_code, "unsupported_transport");
}

#[test]
fn cr166_skill_catalog_requires_enabled_database_rows_and_bounds_inline() {
    let root = make_temp_dir("cr166-skill-test").unwrap();
    let conn = rusqlite::Connection::open_in_memory().unwrap();
    conn.execute_batch("CREATE TABLE capability(kind TEXT,name TEXT,enabled INTEGER,description TEXT,sourceRef TEXT);
        INSERT INTO capability VALUES('skill','enabled',1,'purpose',NULL),('skill','disabled',0,'hidden',NULL);").unwrap();
    for name in ["enabled", "disabled", "unregistered"] {
        std::fs::create_dir_all(root.join(name).join("resources")).unwrap();
        std::fs::write(root.join(name).join("SKILL.md"), "Use resources/a.txt").unwrap();
        std::fs::write(root.join(name).join("resources/a.txt"), "resource").unwrap();
    }
    let (skills, _) = load_enabled_skills_on(&conn, &root, &SubagentCapabilityRequest::default()).unwrap();
    assert_eq!(skills.iter().map(|s| s.name.as_str()).collect::<Vec<_>>(), ["enabled"]);
    let mut request = SubagentCapabilityRequest { skills: vec!["disabled".into()], ..Default::default() };
    assert!(load_enabled_skills_on(&conn, &root, &request).is_err());
    request.skills = vec!["enabled".into()];
    std::fs::write(root.join("enabled/SKILL.md"), "x".repeat(MAX_INLINE_SKILL_BYTES + 1)).unwrap();
    assert!(load_enabled_skills_on(&conn, &root, &request).is_err());
    conn.execute("UPDATE capability SET enabled=0", []).unwrap();
    assert!(load_enabled_skills_on(&conn, &root, &request).is_err(), "continuation must recheck disabled skill");
    drop(conn);
    std::fs::remove_dir_all(root).unwrap();
}

#[test]
fn cr166_claude_skill_view_keeps_relative_resources_and_drop_cleans() {
    let source = make_temp_dir("cr166-skill-resources").unwrap();
    std::fs::create_dir_all(source.join("resources")).unwrap();
    std::fs::write(source.join("SKILL.md"), "resources/a.txt").unwrap();
    std::fs::write(source.join("resources/a.txt"), "resource").unwrap();
    for cli in ["claude"] {
        let mut config = empty_config();
        prepare_enabled_skill_view(&mut config, cli, &[SkillInfo {name: "fixture".into(), description: String::new(), source: source.join("SKILL.md")}]).unwrap();
        let root = config.add_dirs[0].clone();
        assert_eq!(std::fs::read_to_string(root.join("fixture/resources/a.txt")).unwrap(), "resource");
        drop(config);
        assert!(!root.exists());
    }
    std::fs::remove_dir_all(source).unwrap();

    let root = make_temp_dir("cr166-skill-hardlink").unwrap();
    let skill = root.join("skill");
    std::fs::create_dir_all(skill.join("resources")).unwrap();
    std::fs::write(skill.join("SKILL.md"), "private resource").unwrap();
    std::fs::write(root.join("outside-private.txt"), "private resource").unwrap();
    std::fs::hard_link(root.join("outside-private.txt"), skill.join("resources/private.txt")).unwrap();
    let mut config = empty_config();
    let error = prepare_enabled_skill_view(
        &mut config,
        "claude",
        &[SkillInfo {name:"fixture".into(),description:String::new(),source:skill.join("SKILL.md")}],
    ).err().unwrap();
    assert!(error.starts_with("FILE_HARDLINK_ALIAS_DENIED"));
    drop(config);
    std::fs::remove_dir_all(root).unwrap();
}

#[test]
fn cr166_explicit_skill_cannot_lose_resource_tool_through_group_pruning() {
    let conn = rusqlite::Connection::open_in_memory().unwrap();
    let request = SubagentCapabilityRequest {skills: vec!["fixture".into()], tool_groups: Some(vec!["search".into()]), ..Default::default()};
    let error = load_enabled_skills_on(&conn,std::path::Path::new("D:/unused"),&request).err().unwrap();
    assert!(error.starts_with("SKILL_RESOURCES_NOT_AVAILABLE"));
}
