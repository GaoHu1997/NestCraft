use serde::Deserialize;
use serde_json::{json, Value};
use std::collections::HashSet;
use std::fs;
use std::path::{Component, Path, PathBuf};
use std::sync::mpsc;
use std::time::Duration;
use tauri::Manager;

#[derive(Debug, Deserialize)]
struct RequestEnvelope {
    #[serde(rename = "requestId")]
    request_id: String,
    command: String,
    #[serde(default)]
    args: Value,
}

fn allowed_commands() -> HashSet<&'static str> {
    [
        "model_candidates",
        "sdk_list",
        "create_project",
        "chat_session_create",
        "orchestration_authorize",
        "orchestration_flow_save",
        "orchestration_flow_validate",
        "orchestration_flow_publish",
        "orchestration_plan_prepare",
        "orchestration_run_now",
        "orchestration_run_get",
        "orchestration_run_retry",
        "orchestration_run_cancel",
        "orchestration_node_messages",
        "orchestration_reverse_candidates",
        "orchestration_reverse_candidates_page",
        "orchestration_reverse_reconcile_compare",
        "orchestration_reverse_reconcile_save",
        "orchestration_reverse_reconcile_prepare",
        "orchestration_reverse_reconcile_apply",
        "orchestration_reverse_reconcile_reconcile",
        "read_requirements",
        "read_doc",
    ]
    .into_iter()
    .collect()
}

fn safe_request_id(value: &str) -> bool {
    !value.is_empty()
        && value.len() <= 128
        && value
            .bytes()
            .all(|byte| byte.is_ascii_alphanumeric() || matches!(byte, b'-' | b'_'))
}

fn normalize(path: &Path) -> PathBuf {
    let mut normalized = PathBuf::new();
    for component in path.components() {
        match component {
            Component::CurDir => {}
            Component::ParentDir => {
                if !matches!(
                    normalized.components().next_back(),
                    Some(Component::RootDir | Component::Prefix(_))
                ) {
                    normalized.pop();
                }
            }
            other => normalized.push(other.as_os_str()),
        }
    }
    normalized
}

fn under(root: &Path, candidate: &str) -> bool {
    let path = PathBuf::from(candidate);
    let Ok(root) = fs::canonicalize(root) else {
        return false;
    };
    let absolute = normalize(&if path.is_absolute() {
        path
    } else {
        root.join(path)
    });

    let mut existing = absolute.as_path();
    while !existing.exists() {
        let Some(parent) = existing.parent() else {
            return false;
        };
        existing = parent;
    }
    let Ok(canonical_existing) = fs::canonicalize(existing) else {
        return false;
    };
    canonical_existing.starts_with(root)
}

fn validate_args(root: &Path, value: &Value) -> Result<(), String> {
    match value {
        Value::Object(map) => {
            for (key, item) in map {
                if matches!(
                    key.as_str(),
                    "rootUri" | "projectRoot" | "sourceRoot" | "sourceUri"
                ) {
                    if let Some(path) = item.as_str() {
                        if !under(root, path) {
                            return Err(format!("验证桥拒绝工作区外路径：{key}"));
                        }
                    }
                }
                validate_args(root, item)?;
            }
            Ok(())
        }
        Value::Array(items) => items.iter().try_for_each(|item| validate_args(root, item)),
        _ => Ok(()),
    }
}

fn invoke(window: &tauri::WebviewWindow, command: &str, args: Value) -> Result<Value, Value> {
    let request = tauri::webview::InvokeRequest {
        cmd: command.to_string(),
        callback: tauri::ipc::CallbackFn(0),
        error: tauri::ipc::CallbackFn(1),
        url: "http://tauri.localhost"
            .parse()
            .expect("验证桥固定 URL 无效"),
        body: tauri::ipc::InvokeBody::Json(args),
        headers: Default::default(),
        invoke_key: window.app_handle().invoke_key().to_string(),
    };
    let (sender, receiver) = mpsc::sync_channel(1);
    window.as_ref().clone().on_message(
        request,
        Box::new(move |_, _, response, _, _| {
            let _ = sender.send(response);
        }),
    );
    match receiver.recv_timeout(Duration::from_secs(300)) {
        Ok(tauri::ipc::InvokeResponse::Ok(body)) => body
            .deserialize::<Value>()
            .map_err(|error| json!(error.to_string())),
        Ok(tauri::ipc::InvokeResponse::Err(error)) => Err(error.0),
        Err(error) => Err(json!(format!("验证桥 IPC 超时：{error}"))),
    }
}

fn write_response(path: &Path, value: &Value) -> Result<(), String> {
    let temp = path.with_extension("json.tmp");
    let body = serde_json::to_vec_pretty(value).map_err(|error| error.to_string())?;
    fs::write(&temp, body).map_err(|error| error.to_string())?;
    fs::rename(temp, path).map_err(|error| error.to_string())
}

/// 启动仅供 CR-151 隔离真实验证使用的原生 IPC 文件桥。
/// 仅 debug 构建、显式环境开关和临时目录标记同时满足时工作。
pub(crate) fn start(app: &tauri::AppHandle) -> Result<(), String> {
    if !cfg!(debug_assertions)
        || std::env::var("TAURI_SMOKE").ok().as_deref() != Some("1")
        || std::env::var("CR151_NATIVE_VALIDATION").ok().as_deref() != Some("1")
    {
        return Ok(());
    }
    let executable_root = std::env::current_exe()
        .map_err(|error| error.to_string())?
        .parent()
        .ok_or("验证桥无法定位可执行文件目录")?
        .to_path_buf();
    if !executable_root.join(".cr151-native-validation").is_file() {
        return Ok(());
    }
    if !executable_root
        .file_name()
        .and_then(|value| value.to_str())
        .is_some_and(|value| value.starts_with("cr151-v5-live-"))
        || !executable_root.join("project/.cr151-fixture").is_file()
    {
        return Err("验证桥只允许带 CR-151 夹具标记的独立验证目录".into());
    }
    let requests = executable_root.join("native-ipc").join("requests");
    let responses = executable_root.join("native-ipc").join("responses");
    fs::create_dir_all(&requests).map_err(|error| error.to_string())?;
    fs::create_dir_all(&responses).map_err(|error| error.to_string())?;
    let window = app
        .get_webview_window("main")
        .ok_or("验证桥找不到 main 窗口")?;
    let allowed = allowed_commands();
    std::thread::spawn(move || loop {
        let mut entries = match fs::read_dir(&requests) {
            Ok(entries) => entries.filter_map(Result::ok).collect::<Vec<_>>(),
            Err(_) => Vec::new(),
        };
        entries.sort_by_key(|entry| entry.file_name());
        for entry in entries {
            let path = entry.path();
            if path.extension().and_then(|value| value.to_str()) != Some("json") {
                continue;
            }
            let Some(stem) = path.file_stem().and_then(|value| value.to_str()) else {
                continue;
            };
            if !safe_request_id(stem) {
                let _ = fs::remove_file(path);
                continue;
            }
            let processing = path.with_extension("processing");
            if fs::rename(&path, &processing).is_err() {
                continue;
            }
            let result = (|| -> Result<Value, String> {
                let body = fs::read_to_string(&processing).map_err(|error| error.to_string())?;
                let request: RequestEnvelope =
                    serde_json::from_str(&body).map_err(|error| error.to_string())?;
                if request.request_id != stem || !allowed.contains(request.command.as_str()) {
                    return Err("验证桥拒绝未授权或不一致的命令".into());
                }
                validate_args(&executable_root.join("project"), &request.args)?;
                invoke(&window, &request.command, request.args).map_err(|error| error.to_string())
            })();
            let response = match result {
                Ok(value) => json!({ "ok": true, "value": value }),
                Err(error) => json!({ "ok": false, "error": error }),
            };
            let _ = write_response(&responses.join(format!("{stem}.json")), &response);
            let _ = fs::remove_file(processing);
        }
        std::thread::sleep(Duration::from_millis(100));
    });
    Ok(())
}
