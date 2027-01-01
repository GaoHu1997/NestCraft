//! Opt-in CR-155 native Grok + production tool-policy gateway composition tests.
//! Included from `tool_policy_gateway.rs` only under `#[cfg(test)]`.
use super::*;
use serde_json::{json, Value};
use std::{collections::BTreeSet, fs, path::PathBuf, sync::Arc, time::Duration};
use tokio::process::Command;
use tokio::sync::watch;

const SEARCH: &str = "search_tool";
const USE: &str = "use_tool";
const REVIEW_LIST: &str = "nc-review__review_artifact_list";
const REVIEW_READ: &str = "nc-review__review_artifact_read";

fn require_native_opt_in() -> (PathBuf, PathBuf, String, String) {
    let grok = std::env::var_os("CR155_REAL_GROK")
        .map(PathBuf::from)
        .expect("CR155_REAL_GROK must point at the installed Grok JS entry (opt-in only)");
    let node = std::env::var_os("CR155_NODE_EXE")
        .map(PathBuf::from)
        .expect("CR155_NODE_EXE must point at the installed Node executable");
    let upstream =
        std::env::var("CR155_NATIVE_FIXTURE_UPSTREAM").expect("local fixture upstream missing");
    let token =
        std::env::var("CR155_NATIVE_FIXTURE_TOKEN").expect("synthetic fixture token missing");
    (grok, node, upstream, token)
}

fn isolated_root() -> PathBuf {
    let root = std::env::temp_dir().join(format!("cr155-native-grok-{}", uuid::Uuid::new_v4()));
    fs::create_dir_all(&root).expect("create isolated CLI home");
    for dir in ["home", "grok", "work", "temp", "roaming", "local", "xdg"] {
        fs::create_dir_all(root.join(dir)).expect("create isolated directory");
    }
    root
}

async fn run_native_case(expected: &str) {
    // These tests never run as part of the normal suite: every case requires an
    // explicit CR155_REAL_GROK opt-in and the fixture script's loopback server.
    let (grok, node, upstream, token) = require_native_opt_in();
    assert!(grok.is_file(), "installed Grok entry not found");
    assert!(node.is_file(), "Node executable not found");
    let root = isolated_root();
    let home = root.join("home");
    let work = root.join("work");
    let audit = root.join("mcp-audit.jsonl");
    let fixture_script = PathBuf::from(env!("CARGO_MANIFEST_DIR"))
        .join("../docs/Test/cr155-native/fixture/review-mcp.mjs");
    assert!(
        fixture_script.is_file(),
        "synthetic MCP fixture missing: {}",
        fixture_script.display()
    );

    let mut env = Command::new(&node);
    env.arg(&grok)
        .args([
            "--disable-web-search",
            "--no-memory",
            "--no-subagents",
            "--tools",
            "",
            "agent",
            "--no-leader",
            "--model",
            "cr155-fixture-model",
            "stdio",
        ])
        .current_dir(&work)
        .env_clear()
        .env("HOME", &home)
        .env("USERPROFILE", &home)
        .env("GROK_HOME", root.join("grok"))
        .env("APPDATA", root.join("roaming"))
        .env("LOCALAPPDATA", root.join("local"))
        .env("TEMP", root.join("temp"))
        .env("TMP", root.join("temp"))
        .env("PATH", node.parent().unwrap())
        .env("GROK_NO_AUTO_UPDATE", "1")
        .env("GROK_MANAGED_BY_NPM", "1")
        .env("DISABLE_AUTOUPDATER", "1")
        .env("DISABLE_TELEMETRY", "1")
        .env("DISABLE_ERROR_REPORTING", "1")
        .env("CI", "1")
        .env("GROK_XAI_API_BASE_URL", &upstream)
        .env("GROK_MODELS_BASE_URL", &upstream)
        .env(
            "GROK_MODELS_LIST_URL",
            format!("{}/models", upstream.trim_end_matches("/v1")),
        )
        .env("XAI_API_KEY", "synthetic-placeholder-not-a-credential")
        .env("HTTP_PROXY", "http://127.0.0.1:9")
        .env("HTTPS_PROXY", "http://127.0.0.1:9")
        .env("ALL_PROXY", "http://127.0.0.1:9")
        .env("NO_PROXY", "127.0.0.1,localhost")
        .env(
            "CR155_FIXTURE_KEY",
            "synthetic-placeholder-not-a-credential",
        );
    #[cfg(windows)]
    {
        for key in ["SystemRoot", "WINDIR", "COMSPEC", "PATHEXT"] {
            if let Some(value) = std::env::var_os(key) {
                env.env(key, value);
            }
        }
    }

    let mcp_servers = vec![json!({
        "name":"nc-review", "command":node,
        "args":[fixture_script, "mcp", audit], "env":[]
    })];
    let (cancel_tx, mut cancel) = watch::channel(false);
    let deadline = tokio::time::Instant::now() + Duration::from_secs(120);
    let allowed: BTreeSet<String> = [SEARCH, USE, REVIEW_LIST, REVIEW_READ]
        .into_iter()
        .map(str::to_owned)
        .collect();
    let gateway = start(
        &upstream,
        &token,
        crate::commands::model_route::ModelApi::OpenaiChatCompletions,
        allowed.clone(),
        deadline,
        cancel.clone(),
    )
    .expect("start production tool-policy gateway");
    // Bind Grok only to the per-attempt loopback gateway; never expose upstream key.
    // Models discovery uses the deterministic loopback fixture directly; only
    // chat completions use the production policy gateway under test.
    env.env("GROK_XAI_API_BASE_URL", gateway.base_url())
        .env("XAI_API_KEY", gateway.token())
        .env("GROK_MODELS_BASE_URL", &upstream)
        .env(
            "GROK_MODELS_LIST_URL",
            format!("{}/models", upstream.trim_end_matches("/v1")),
        );
    let config = format!("[features]\ntelemetry = false\n[model.\"cr155-fixture-model\"]\nmodel = \"cr155-fixture-model\"\nname = \"CR155 isolated fixture\"\nbase_url = {}\nenv_key = \"XAI_API_KEY\"\napi_backend = \"chat_completions\"\ncontext_window = 32768\n[mcp_servers.nc-review]\ncommand = {}\nargs = [{},{},{}]\nenabled = true\n",
        serde_json::to_string(gateway.base_url()).unwrap(),serde_json::to_string(node.to_str().unwrap()).unwrap(),
        serde_json::to_string(fixture_script.to_str().unwrap()).unwrap(),serde_json::to_string("mcp").unwrap(),serde_json::to_string(audit.to_str().unwrap()).unwrap());
    fs::write(root.join("grok/config.toml"), config)
        .expect("write isolated model and MCP configuration");
    let tool_approval: crate::commands::external_chat::driver::ApprovalSink =
        Arc::new(move |params| {
            Box::pin(async move {
                let input = &params["toolCall"]["rawInput"];
                matches!(input["tool_name"].as_str(), Some(REVIEW_LIST | REVIEW_READ))
                    && input["tool_input"].is_object()
                    && input.get("file").is_none()
                    && input.get("tool_input_file").is_none()
            })
        });
    let stderr_path = PathBuf::from(env!("CARGO_MANIFEST_DIR")).join(format!(
        "../docs/Test/cr155-native/fixture/evidence/stderr-{expected}.log"
    ));
    let mut child = env
        .stdin(std::process::Stdio::piped())
        .stdout(std::process::Stdio::piped())
        .stderr(std::process::Stdio::from(
            fs::File::create(stderr_path).unwrap(),
        ))
        .kill_on_drop(true)
        .spawn()
        .expect("spawn installed Grok CLI");
    let mut events: Vec<Value> = Vec::new();
    let result = crate::commands::grok::stream_scoped(
        &mut child, &mut cancel, &work,
        "请通过 nc-review 搜索工具发现固定的 CR-155 合成评审材料，按清单提供的 manifestId、artifactId、sha256 和精确行范围读取，最后回答材料中的标记。不要调用其它工具。",
        "cr155-fixture-model", &mcp_servers, tool_approval, deadline,
        |event| { events.push(event); Ok(()) },
    ).await;
    let evidence = PathBuf::from(env!("CARGO_MANIFEST_DIR"))
        .join("../docs/Test/cr155-native/fixture/evidence");
    fs::create_dir_all(&evidence).unwrap();
    fs::write(evidence.join(format!("cli-{expected}.json")),serde_json::to_vec_pretty(&json!({"result":result.as_ref().map_err(String::as_str),"events":events,"gateway":gateway.diagnostics(),"mcpAudit":fs::read_to_string(&audit).unwrap_or_default(),"scope":"actual production gateway and scoped ACP; synthetic model/MCP; no dispatch writer or host manifest"})).unwrap()).unwrap();
    let mcp_audit = fs::read_to_string(&audit).unwrap_or_default();
    let is_authorized = expected == "authorized";
    if is_authorized {
        assert_eq!(result.unwrap(), false, "Grok ACP should complete normally");
        gateway
            .verify()
            .expect("production gateway accepted its authorized tool roundtrips");
        assert!(
            mcp_audit.contains("review_artifact_list"),
            "fixed manifest list tool was not called"
        );
        assert!(
            mcp_audit.contains("review_artifact_read"),
            "fixed manifest read tool was not called"
        );
        assert!(
            events.iter().any(|event| event
                .to_string()
                .contains("CR155_NATIVE_REVIEW_FIXTURE_ONLY")),
            "final stream omitted synthetic fixture marker"
        );
    } else {
        // Grok may recover from the production gateway's 502 and emit a final
        // ACP message. The security assertion is the gateway's violation audit
        // plus proof that the untrusted tool never reached the MCP server.
        assert_eq!(gateway.verify().unwrap_err(), "TOOL_POLICY_VIOLATION");
        assert!(
            mcp_audit.contains("tools/list"),
            "synthetic MCP server did not initialize"
        );
        assert!(
            !mcp_audit.contains("tools/call"),
            "untrusted tool call reached the synthetic MCP server"
        );
    }
    let _ = cancel_tx.send(true);
    let _ = child.kill().await;
    drop(gateway);
    let _ = fs::remove_dir_all(&root);
}

#[tokio::test]
async fn cr155_native_grok_gateway_cli_authorized() {
    if std::env::var_os("CR155_REAL_GROK").is_none() {
        return;
    }
    run_native_case("authorized").await;
}

#[tokio::test]
async fn cr155_native_grok_gateway_cli_unknown_wrapper_denied() {
    if std::env::var_os("CR155_REAL_GROK").is_none() {
        return;
    }
    run_native_case("unknown-tool").await;
}

#[tokio::test]
async fn cr155_native_grok_gateway_cli_native_shell_denied() {
    if std::env::var_os("CR155_REAL_GROK").is_none() {
        return;
    }
    run_native_case("malicious-shell").await;
}
