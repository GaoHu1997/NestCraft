use super::*;

fn provider(api: &str) -> crate::models::Provider {
    serde_json::from_value(serde_json::json!({
        "id":"fixture-provider", "name":"合成供应商", "protocol":"openai", "apiMode":api,
        "disabled":false, "headersJson":null, "fingerprintJson":null,
        "keys":[{"id":"fixture-key", "masked":"placeholder", "enabled":true, "protocol":"", "models":[]}],
        "endpoints":[{"id":"fixture-endpoint", "protocol":"openai", "baseUrl":"http://127.0.0.1:12345/v1", "enabled":true}],
        "models":[{"id":"fixture-row", "providerId":"fixture-provider", "modelId":"vendor/custom-model", "displayName":"自定义模型",
            "text":true, "vision":false, "imageGen":false, "efforts":{}, "defaultEffort":null,
            "contextWindow":131072, "maxTokens":8192}]
    })).unwrap()
}

#[test]
fn cr144_grok_ordinary_model_declares_exact_id_capacity_and_saved_api() {
    for (api, backend) in [("Chat", "chat_completions"), ("Responses", "responses")] {
        let providers = [provider(api)];
        let (candidate, actual) =
            grok_provider_model(&providers, "fixture-provider", "vendor/custom-model").unwrap();
        assert_eq!(actual, backend);
        let config = grok_model_config(&candidate, "http://127.0.0.1:12345/v1", actual);
        assert!(config.contains("[model.\"vendor/custom-model\"]"));
        assert!(config.contains("model = \"vendor/custom-model\""));
        assert!(config.contains(&format!("api_backend = \"{backend}\"")));
        assert!(config.contains("context_window = 131072\nmax_completion_tokens = 8192"));
        assert!(config.contains("env_key = \"XAI_API_KEY\""));
        assert!(!config.contains("api_key ="));
        assert!(!config.contains("fixture-key"));
    }
}

#[test]
fn cr144_grok_ordinary_model_rejects_unavailable_provider_key_and_model() {
    let mut source = provider("Responses");
    source.disabled = true;
    assert!(
        grok_provider_model(&[source.clone()], "fixture-provider", "vendor/custom-model").is_err()
    );
    source.disabled = false;
    source.keys[0].enabled = false;
    assert!(
        grok_provider_model(&[source.clone()], "fixture-provider", "vendor/custom-model").is_err()
    );
    source.keys[0].enabled = true;
    source.keys[0].models = vec!["other-model".into()];
    assert!(
        grok_provider_model(&[source.clone()], "fixture-provider", "vendor/custom-model").is_err()
    );
    source.keys[0].models.clear();
    assert!(grok_provider_model(&[source.clone()], "fixture-provider", "missing-model").is_err());
    source.models[0].image_gen = true;
    assert!(grok_provider_model(&[source], "fixture-provider", "vendor/custom-model").is_err());
}

#[test]
fn cr144_grok_model_rewrite_preserves_mcp_and_replaces_previous_selection() {
    let root = make_temp_dir("cr144-grok-model-test").unwrap();
    let (mut candidate, backend) = grok_provider_model(
        &[provider("Responses")],
        "fixture-provider",
        "vendor/custom-model",
    )
    .unwrap();
    let declaration = grok_model_config(&candidate, "http://127.0.0.1:12345/v1", backend);
    let row = McpRow {
        id: "fixture-mcp".into(),
        builtin: false,
        name: "fixture".into(),
        transport: "stdio".into(),
        command: Some("fixture-only.exe".into()),
        args: vec![],
        env: Default::default(),
        url: None,
        auth_mode: "none".into(),
        auth_status: "unauthenticated".into(),
    };
    write_grok_config(&root, &[], Some(&declaration)).unwrap();
    write_grok_config(&root, std::slice::from_ref(&row), Some(&declaration)).unwrap();
    let before = std::fs::read_to_string(root.join("config.toml")).unwrap();
    assert!(before.contains("[mcp_servers.fixture]") && before.contains("vendor/custom-model"));
    candidate.model_id = "route-fixture::openai".into();
    let next = grok_route_model_config(&candidate, "http://127.0.0.1:12346/v1");
    write_grok_config(&root, &[row], Some(&next)).unwrap();
    let after = std::fs::read_to_string(root.join("config.toml")).unwrap();
    assert!(!after.contains("vendor/custom-model") && !after.contains("12345"));
    assert!(
        after.contains("route-fixture::openai")
            && after.contains("api_backend = \"chat_completions\"")
    );
    assert!(after.contains("[mcp_servers.fixture]"));
    assert_eq!(
        std::fs::read_to_string(root.join("config.toml")).unwrap(),
        after
    );
}

#[test]
fn cr144_grok_model_declares_quoted_ids_and_uses_safe_capacity_defaults() {
    let (mut candidate, backend) = grok_provider_model(
        &[provider("Chat")],
        "fixture-provider",
        "vendor/custom-model",
    )
    .unwrap();
    candidate.model_id = "vendor/model\"name".into();
    candidate.display_name = "名称\n第二行\t".into();
    candidate.context_window = Some(0);
    candidate.max_tokens = Some(-1);
    let content = grok_model_config(&candidate, "http://127.0.0.1:12345/v1", backend);
    assert!(content.contains("model = \"vendor/model\\\"name\""));
    assert!(content.contains("context_window = 32768"));
    assert!(content.contains("name = \"名称 第二行 \""));
    assert!(!content.contains("max_completion_tokens"));
}
