use super::*;

fn database() -> Connection {
    let db = Connection::open_in_memory().unwrap();
    db.execute_batch(r#"
        CREATE TABLE setting_default(scope TEXT,key TEXT,value TEXT,updatedAt INTEGER,PRIMARY KEY(scope,key));
        CREATE TABLE cli_sdk(id TEXT PRIMARY KEY,package TEXT,enabled INTEGER,installState TEXT,version TEXT,path TEXT,updatedAt INTEGER);
        CREATE TABLE provider(id TEXT PRIMARY KEY,name TEXT,protocol TEXT,disabled INTEGER,headersJson TEXT,fingerprintJson TEXT,createdAt INTEGER,updatedAt INTEGER,apiMode TEXT,sortOrder INTEGER);
        CREATE TABLE provider_key(id TEXT PRIMARY KEY,providerId TEXT,alias TEXT,secretRef TEXT,masked TEXT,enabled INTEGER,createdAt INTEGER,protocol TEXT,modelsJson TEXT,scopeSource TEXT,probedAt INTEGER);
        CREATE TABLE provider_endpoint(id TEXT PRIMARY KEY,providerId TEXT,protocol TEXT,baseUrl TEXT,enabled INTEGER,createdAt INTEGER);
        CREATE TABLE model(id TEXT PRIMARY KEY,providerId TEXT,modelId TEXT,displayName TEXT,text INTEGER,vision INTEGER,imageGen INTEGER,effortsJson TEXT,defaultEffort TEXT,contextWindow INTEGER,maxTokens INTEGER,sortOrder INTEGER,createdAt INTEGER);
        INSERT INTO provider VALUES('p','演示供应商','openai',0,NULL,NULL,1,1,'Chat',0);
        INSERT INTO provider_key VALUES('responses','p',NULL,'fixture-responses','masked',1,1,'Responses',NULL,NULL,NULL);
        INSERT INTO provider_key VALUES('universal','p',NULL,'fixture-universal','masked',1,2,'','["model/a"]',NULL,NULL);
        INSERT INTO provider_endpoint VALUES('e','p','openai','https://example.invalid/v1',1,1);
        INSERT INTO provider_endpoint VALUES('a','p','anthropic','https://example.invalid/anthropic',1,2);
        INSERT INTO model VALUES('r','p','model/a','同名模型',1,0,0,'{"low":"low","high":"high","off":null}',NULL,10000,1000,0,1);
        INSERT INTO model VALUES('r2','p','model/b','同名模型',1,0,0,'{}',NULL,10000,1000,0,2);
        INSERT INTO cli_sdk VALUES('mimo','',1,'not-installed',NULL,NULL,1),('kimi','',1,'not-installed',NULL,NULL,1),('dsh','',1,'not-installed',NULL,NULL,1);
        "#).unwrap();
    db
}

fn stamp(id: &str) -> InstanceStamp {
    InstanceStamp {
        executor_id: id.into(),
        instance_id: format!("{id}:fixture"),
        revision: 2,
        entry_hash: "fixture-entry".into(),
        version: "0.0.0-fixture".into(),
        path: "C:/workspace/fixture/cli.exe".into(),
        profile: "acp".into(),
        configuration_scope: "fixture-scope".into(),
        configuration_fingerprint: "fixture-config".into(),
        account_fingerprint: "fixture-account".into(),
    }
}

fn layer() -> CapabilityLayer {
    CapabilityLayer {
        evidence_revision: "offline-fixture-v1".into(),
        features: CAPABILITIES
            .into_iter()
            .map(|feature| (feature, Support::Supported))
            .collect(),
        model_apis: [
            ModelApi::OpenaiChatCompletions,
            ModelApi::OpenaiResponses,
            ModelApi::AnthropicMessages,
        ]
        .into(),
        permissions: vec![PermissionOption {
            id: "default".into(),
            native_id: "default".into(),
            name: "默认模式".into(),
            description: "需要时逐次审批".into(),
        }],
    }
}

fn mapping() -> ModelMapping {
    ModelMapping {
        provider_id: "p".into(),
        model_ref: "model/a".into(),
        native_provider_id: "native-provider".into(),
        native_model_id: "native-provider/model-a".into(),
        model_api: ModelApi::OpenaiChatCompletions,
        native_efforts: BTreeMap::from([
            ("low".into(), Some("native-low".into())),
            ("off".into(), None),
        ]),
    }
}

#[test]
fn protocol_and_capabilities_are_intersections_and_unknown_closes() {
    let mut handshake = layer();
    handshake.features.remove(&Capability::McpHttp);
    handshake.model_apis.remove(&ModelApi::OpenaiResponses);
    let mut host = layer();
    host.features
        .insert(Capability::Skills, Support::Unsupported);
    host.model_apis.remove(&ModelApi::AnthropicMessages);
    let current = intersect_capabilities(stamp("dsh"), &handshake, &host).unwrap();
    assert_eq!(current.control_protocol, ControlProtocol::Acp);
    assert_eq!(current.features[&Capability::McpHttp], Support::Unverified);
    for closed in [
        Capability::Skills,
        Capability::McpSse,
        Capability::PermissionModes,
        Capability::Questions,
        Capability::ClientFilesystem,
        Capability::ClientTerminal,
        Capability::Subagents,
    ] {
        assert_eq!(current.features[&closed], Support::Unsupported);
    }
    assert_eq!(current.model_apis, [ModelApi::OpenaiChatCompletions].into());
    assert!(current.permissions.is_empty());
    assert!(intersect_capabilities(stamp("unknown"), &handshake, &host).is_err());
    assert!(intersect_capabilities(stamp("zcode"), &handshake, &host).is_err());
    let mut invalid = handshake;
    invalid.evidence_revision.clear();
    let current = intersect_capabilities(stamp("kimi"), &invalid, &host).unwrap();
    assert_eq!(current.control_protocol, ControlProtocol::Acp);
    assert!(current.model_apis.is_empty());
}

#[test]
fn exact_api_checks_provider_format_key_protocol_and_model_scope() {
    let db = database();
    let catalog = providers::load_providers_inner(&db).unwrap();
    let chat = model_route::resolve_for_model_api(
        &catalog,
        "p",
        ModelApi::OpenaiChatCompletions,
        "model/a",
    )
    .unwrap();
    assert_eq!(chat.key.id, "universal");
    assert!(model_route::resolve_for_model_api(
        &catalog,
        "p",
        ModelApi::OpenaiResponses,
        "model/a"
    )
    .unwrap_err()
    .contains("modelApiMismatch"));
    assert!(model_route::resolve_for_model_api(
        &catalog,
        "p",
        ModelApi::OpenaiChatCompletions,
        "model/b"
    )
    .unwrap_err()
    .contains("modelApiKeyMismatch"));
    let messages =
        model_route::resolve_for_model_api(&catalog, "p", ModelApi::AnthropicMessages, "model/a")
            .unwrap();
    assert_eq!(messages.endpoint.id, "a");
    assert_eq!(messages.key.id, "universal");
    // 原 CLI 的协议族行为与已存默认选择保持兼容。
    assert_eq!(
        model_route::resolve_for_cli(&catalog, "p", "codex", "model/a")
            .unwrap()
            .key
            .id,
        "responses"
    );
    assert_eq!(
        model_route::resolve_for_cli(&catalog, "p", "grok", "model/a")
            .unwrap()
            .key
            .id,
        "responses"
    );
    assert_eq!(
        model_route::resolve_for_cli(&catalog, "p", "claude", "model/a")
            .unwrap()
            .key
            .id,
        "universal"
    );
    assert!(model_route::resolve_for_cli(&catalog, "p", "dsh", "model/a").is_err());
}

#[test]
fn options_and_stale_native_configuration_do_not_admit_prompt() {
    let db = database();
    let source = layer();
    let effective = intersect_capabilities(stamp("kimi"), &source, &source).unwrap();
    let model = mapping();
    let requested = BTreeSet::from([Capability::McpStdio]);
    let scope = LaunchScope {
        session_id: "session".into(),
        turn_id: "turn".into(),
        attempt_id: "attempt".into(),
        generation: 3,
    };
    let current = build_launch(
        &db,
        &effective,
        &model,
        scope.clone(),
        Some("low"),
        Some("default"),
        requested.clone(),
    )
    .unwrap();
    assert_eq!(
        current.model.secret_ref.as_deref(),
        Some("fixture-universal")
    );
    assert_eq!(current.model.native_effort.as_deref(), Some("native-low"));
    assert_eq!(current.native_permission_id.as_deref(), Some("default"));
    assert!(build_launch(
        &db,
        &effective,
        &model,
        scope.clone(),
        Some("high"),
        Some("default"),
        requested.clone()
    )
    .unwrap_err()
    .contains("nativeEffortUnavailable"));
    assert!(build_launch(
        &db,
        &effective,
        &model,
        scope.clone(),
        Some("low"),
        Some("full"),
        requested.clone()
    )
    .is_err());
    assert!(build_launch(
        &db,
        &effective,
        &model,
        scope.clone(),
        Some("low"),
        Some("default"),
        BTreeSet::from([Capability::Subagents])
    )
    .is_err());
    let ack = NativeConfigurationAck {
        scope: Some(scope.clone()),
        confirmed: true,
        transport_ready: true,
        provider_authenticated: true,
        account_fingerprint: current.stamp.account_fingerprint.clone(),
        configuration_fingerprint: current.model.configuration_fingerprint.clone(),
        native_provider_id: current.model.native_provider_id.clone(),
        native_model_id: current.model.native_model_id.clone(),
        native_effort: current.model.native_effort.clone(),
        native_permission_id: current.native_permission_id.clone(),
    };
    assert!(current.confirm_before_prompt(&current, &ack).is_ok());
    let stale = NativeConfigurationAck {
        scope: Some(LaunchScope {
            generation: 2,
            ..scope.clone()
        }),
        ..ack.clone()
    };
    assert!(current.confirm_before_prompt(&current, &stale).is_err());
    let fallback = NativeConfigurationAck {
        native_model_id: "model/a".into(),
        ..ack.clone()
    };
    assert!(current.confirm_before_prompt(&current, &fallback).is_err());
    let failed_auth = NativeConfigurationAck {
        provider_authenticated: false,
        ..ack.clone()
    };
    assert!(current
        .confirm_before_prompt(&current, &failed_auth)
        .is_err());
    db.execute(
        "UPDATE provider_endpoint SET baseUrl='https://second.invalid/v1' WHERE id='e'",
        [],
    )
    .unwrap();
    let changed = build_launch(
        &db,
        &effective,
        &model,
        scope.clone(),
        Some("low"),
        Some("default"),
        requested,
    )
    .unwrap();
    assert!(current
        .confirm_before_prompt(&changed, &ack)
        .unwrap_err()
        .contains("launchSnapshotStale"));
}

#[test]
fn cache_is_scoped_and_misses_after_instance_configuration_or_account_changes() {
    let db = database();
    let source = layer();
    let current = intersect_capabilities(stamp("dsh"), &source, &source).unwrap();
    save_capability_hint(&db, &current).unwrap();
    assert!(load_capability_hint(&db, &current.stamp).unwrap().is_some());
    for changed in [
        InstanceStamp {
            revision: 3,
            ..current.stamp.clone()
        },
        InstanceStamp {
            version: "99.99.0".into(),
            ..current.stamp.clone()
        },
        InstanceStamp {
            configuration_fingerprint: "changed".into(),
            ..current.stamp.clone()
        },
        InstanceStamp {
            account_fingerprint: "changed".into(),
            ..current.stamp.clone()
        },
    ] {
        assert!(load_capability_hint(&db, &changed).unwrap().is_none());
    }
    db.execute("UPDATE setting_default SET value='{\"schemaVersion\":2}' WHERE scope='executor-capability'", []).unwrap();
    assert!(load_capability_hint(&db, &current.stamp).unwrap().is_none());
    for id in ["mimo", "kimi", "dsh", "antigravity"] {
        // 退役/取消的执行器在静态能力 ceilings 处 fail-closed 拒绝投影；
        // 其余普通会话执行器即使投影成功，也不得获得 chat 能力。
        if let Ok(projection) = capability_projection(&db, id) {
            assert!(!projection.available_for_chat);
            assert!(projection.model_apis.is_empty());
            assert!(projection.permissions.is_empty());
        }
        assert!(ensure_external_chat_release(&db, id).is_err());
        for surface in [
            sdk::ExecutorSurface::Task,
            sdk::ExecutorSurface::Orchestration,
            sdk::ExecutorSurface::Review,
        ] {
            assert!(sdk::ensure_executor_surface(id, surface).is_err());
        }
    }
    for id in ["mimo", "kimi", "dsh"] {
        assert!(sdk::ensure_executor_surface(id, sdk::ExecutorSurface::Subagent).is_ok());
    }
}

#[test]
fn configuration_uses_exact_api_without_claiming_runtime_readiness() {
    let db = database();
    let mimo = configuration_models(&db, "mimo").unwrap();
    assert_eq!(mimo.len(), 1);
    assert_eq!(mimo[0].model_id, "model/a");
    assert_eq!(mimo[0].protocol, "openai");
    let selection = resolve_provider_selection(&db, "mimo", "p", "model/a", Some("low")).unwrap();
    assert_eq!(selection.model_id, "model/a");
    assert_eq!(selection.native_provider_id, "nestcraft");
    assert_eq!(selection.native_effort.as_deref(), Some("low"));
    assert_eq!(selection.secret_ref.as_deref(), Some("fixture-universal"));
    let projection = capability_projection(&db, "mimo").unwrap();
    assert!(!projection.available_for_chat);
    assert!(projection.permissions.is_empty());
    assert_eq!(projection.configuration_models.len(), 1);
    assert_eq!(projection.configuration_permissions[0].id, "default");
    assert!(validate_configuration_permission("dsh", Some("default"))
        .unwrap()
        .is_none());
    for id in ["mimo", "kimi", "dsh"] {
        let ids: Vec<_> = configuration_permissions(id)
            .unwrap()
            .into_iter()
            .map(|p| p.id)
            .collect();
        assert_eq!(ids, vec!["default", "agent", "full"]);
        assert!(validate_configuration_permission(id, Some("full")).is_ok());
        assert!(validate_configuration_permission(id, Some("plan")).is_err());
    }
    assert_eq!(
        validate_configuration_permission("kimi", Some("agent")).unwrap(),
        Some("yolo".into())
    );
    for id in ["antigravity"] {
        assert!(validate_configuration_permission(id, Some("full")).is_err());
        assert!(resolve_provider_selection(&db, id, "p", "model/a", Some("typo")).is_err());
    }
    db.execute("UPDATE provider SET apiMode='Responses' WHERE id='p'", [])
        .unwrap();
    assert!(configuration_models(&db, "mimo").unwrap().is_empty());
    assert!(resolve_provider_selection(&db, "mimo", "p", "model/a", None).is_err());
    let dsh = resolve_provider_selection(&db, "dsh", "p", "model/a", None).unwrap();
    assert_eq!(dsh.model_api, ModelApi::OpenaiResponses);
    assert_eq!(dsh.secret_ref.as_deref(), Some("fixture-responses"));
}

#[test]
fn configuration_refuses_missing_secret_and_preserves_effort_wire_spelling() {
    let db = database();
    db.execute(
        "UPDATE model SET effortsJson=?1 WHERE modelId='model/a'",
        [r#"{"high":"ultra","off":null,"typo":"x","max":"max"}"#],
    )
    .unwrap();
    let rows = configuration_models(&db, "dsh").unwrap();
    let current = rows
        .iter()
        .find(|row| row.model_id == "model/a" && row.protocol == "openai")
        .unwrap();
    assert_eq!(current.efforts.get("high"), Some(&Some("ultra".into())));
    assert!(!current.efforts.contains_key("typo"));
    assert_eq!(current.efforts.get("max"), Some(&Some("max".into())));
    let selected = resolve_provider_selection(&db, "dsh", "p", "model/a", Some("high")).unwrap();
    assert_eq!(selected.native_effort.as_deref(), Some("ultra"));
    db.execute(
        "UPDATE provider_key SET secretRef=NULL WHERE id='universal'",
        [],
    )
    .unwrap();
    assert!(
        matches!(resolve_provider_selection(&db, "mimo", "p", "model/a", None), Err(error) if error.contains("providerAuthenticationRequired"))
    );
}
