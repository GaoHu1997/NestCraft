//! CR-119：仅宿主可调用的 WebView2 CDP，不暴露通用调试端口。
use serde_json::Value;
use tauri::Manager;

#[cfg(windows)]
pub fn cdp(
    app: &tauri::AppHandle,
    label: &str,
    method: &str,
    params: Value,
) -> Result<Value, String> {
    let guarded = method.starts_with("Input.")
        || matches!(
            method,
            "DOM.focus"
                | "DOM.scrollIntoViewIfNeeded"
                | "Page.navigate"
                | "Page.reload"
                | "Page.navigateToHistoryEntry"
        );
    let guard = super::command_guard(label, guarded)?;
    let deadline = guard.as_ref().and_then(|guard| guard.deadline());
    let timeout = std::time::Duration::from_secs(8).min(
        deadline
            .map(|end| end.saturating_duration_since(std::time::Instant::now()))
            .unwrap_or(std::time::Duration::MAX),
    );
    use webview2_com::CallDevToolsProtocolMethodCompletedHandler;
    use windows::core::{HSTRING, PCWSTR};
    let view = app.get_webview(label).ok_or("target_closed: 页面已关闭")?;
    use std::sync::atomic::{AtomicBool, Ordering};
    use std::sync::Arc;
    use std::time::{Duration, Instant};

    let deadline = Instant::now() + timeout;
    let expired = Arc::new(AtomicBool::new(false));
    let expired_on_ui = expired.clone();
    let guard_on_ui = guard.clone();
    let method = method.to_owned();
    let params = params.to_string();
    let (tx, rx) = std::sync::mpsc::channel();
    view.with_webview(move |platform| {
        if expired_on_ui.load(Ordering::Acquire) || Instant::now() >= deadline {
            return;
        }
        if let Some(guard) = guard_on_ui {
            if let Err(error) = guard.check() {
                let _ = tx.send(Err(error));
                return;
            }
        }
        let result = (|| -> windows::core::Result<()> {
            let core = unsafe { platform.controller().CoreWebView2()? };
            let method = HSTRING::from(method);
            let params = HSTRING::from(params.to_string());
            let error_tx = tx.clone();
            unsafe {
                core.CallDevToolsProtocolMethod(
                    PCWSTR(method.as_ptr()),
                    PCWSTR(params.as_ptr()),
                    &CallDevToolsProtocolMethodCompletedHandler::create(Box::new(
                        move |error, result| {
                            let value = if error.is_err() {
                                Err(format!("execution_error: {error:?}"))
                            } else {
                                Ok(result)
                            };
                            let _ = error_tx.send(value);
                            Ok(())
                        },
                    )),
                )?;
            }
            Ok(())
        })();
        if let Err(error) = result {
            let _ = tx.send(Err(format!("execution_error: {error}")));
        }
    })
    .map_err(|e| e.to_string())?;
    let value = match rx.recv_timeout(deadline.saturating_duration_since(Instant::now())) {
        Ok(value) => value?,
        Err(_) => {
            expired.store(true, Ordering::Release);
            return Err("unknown: 页面命令未确认，先观察状态，不要重复提交".into());
        }
    };
    if !guarded {
        if let Some(guard) = guard {
            guard.check()?;
        }
    }
    let value: Value =
        serde_json::from_str(&value).map_err(|e| format!("invalid_response: {e}"))?;
    if let Some(error) = value.get("error") {
        return Err(format!("execution_error: {error}"));
    }
    Ok(value)
}

#[cfg(not(windows))]
pub fn cdp(_: &tauri::AppHandle, _: &str, _: &str, _: Value) -> Result<Value, String> {
    Err("unsupported_capability: 浏览器原生控制目前仅支持 Windows".into())
}

/// 宿主内部只读查询。表达式只能来自本模块代码，不接受模型 JS。
pub fn read(app: &tauri::AppHandle, label: &str, expression: &str) -> Result<Value, String> {
    let v = cdp(
        app,
        label,
        "Runtime.evaluate",
        serde_json::json!({"expression":expression,"returnByValue":true}),
    )?;
    if v.get("exceptionDetails").is_some() {
        return Err("execution_error: 页面观察失败".into());
    }
    Ok(v.pointer("/result/value").cloned().unwrap_or(Value::Null))
}

pub(super) fn require_batch_hit(
    app: &tauri::AppHandle,
    label: &str,
    target: i64,
    hit: i64,
) -> Result<(), String> {
    if target == hit {
        return Ok(());
    }
    let context = observation_world(app, label)?;
    let result = (|| -> Result<(), String> {
        let mut objects = Vec::new();
        for node in [target, hit] {
            let resolved = cdp(
                app,
                label,
                "DOM.resolveNode",
                serde_json::json!({
                    "backendNodeId": node, "executionContextId": context,
                    "objectGroup": "nestcraft_sidebar_hit"
                }),
            )?;
            objects.push(
                resolved
                    .pointer("/object/objectId")
                    .and_then(Value::as_str)
                    .ok_or("target_changed")?
                    .to_owned(),
            );
        }
        let check = cdp(
            app,
            label,
            "Runtime.callFunctionOn",
            serde_json::json!({
                "objectId": objects[0], "arguments": [{"objectId": objects[1]}],
                "returnByValue": true,
                "functionDeclaration": "function(hit) { return this.isConnected && hit.isConnected && this.ownerDocument === document && hit.ownerDocument === document && this.contains(hit); }"
            }),
        )?;
        if check.pointer("/result/value").and_then(Value::as_bool) != Some(true) {
            return Err("target_changed: 点击点未命中原控件或其子元素".into());
        }
        Ok(())
    })();
    let _ = cdp(
        app,
        label,
        "Runtime.releaseObjectGroup",
        serde_json::json!({
            "objectGroup": "nestcraft_sidebar_hit"
        }),
    );
    result
}

pub(super) fn require_batch_focus(
    app: &tauri::AppHandle,
    label: &str,
    node: i64,
) -> Result<(), String> {
    let world = observation_world(app, label)?;
    let resolved = cdp(
        app,
        label,
        "DOM.resolveNode",
        serde_json::json!({
            "backendNodeId": node, "executionContextId": world, "objectGroup": "nestcraft_sidebar_focus"
        }),
    )?;
    let object = resolved
        .pointer("/object/objectId")
        .and_then(Value::as_str)
        .ok_or("target_changed")?;
    let check = cdp(
        app,
        label,
        "Runtime.callFunctionOn",
        serde_json::json!({
            "objectId": object, "returnByValue": true,
            "functionDeclaration": "function () { return this.isConnected && this.ownerDocument === document && document.activeElement === this && !this.matches(':disabled') && !this.readOnly && (this instanceof HTMLTextAreaElement || this instanceof HTMLInputElement && ['text','search','email','tel','url'].includes(this.type)); }"
        }),
    );
    let _ = cdp(
        app,
        label,
        "Runtime.releaseObject",
        serde_json::json!({"objectId": object}),
    );
    if check?.pointer("/result/value").and_then(Value::as_bool) != Some(true) {
        return Err("target_changed: 当前焦点已离开原表单字段".into());
    }
    Ok(())
}

fn observation_world(app: &tauri::AppHandle, label: &str) -> Result<u64, String> {
    let frame = cdp(app, label, "Page.getFrameTree", serde_json::json!({}))?;
    let frame_id = frame
        .pointer("/frameTree/frame/id")
        .and_then(Value::as_str)
        .ok_or("wait_unavailable")?;
    let world = cdp(
        app,
        label,
        "Page.createIsolatedWorld",
        serde_json::json!({
            "frameId":frame_id,"worldName":"nestcraft_sidebar_observation"
        }),
    )?;
    world["executionContextId"]
        .as_u64()
        .ok_or_else(|| "wait_unavailable".into())
}

pub(super) fn wait_for_text(app: &tauri::AppHandle, label: &str, text: &str) -> Result<(), String> {
    let context = observation_world(app, label)?;
    // Page code supplies neither the program nor its execution context. Only the text literal is passed in.
    let result = cdp(
        app,
        label,
        "Runtime.callFunctionOn",
        serde_json::json!({
            "executionContextId":context,"awaitPromise":true,"returnByValue":true,
            "arguments":[{"value":text}],"functionDeclaration":r#"function (text) {
            return new Promise(resolve => {
                const present = () => (document.body?.innerText ?? '').includes(text);
                if (present()) { resolve(true); return; }
                const finish = found => { observer.disconnect(); clearTimeout(timer); resolve(found); };
                const observer = new MutationObserver(() => { if (present()) finish(true); });
                const timer = setTimeout(() => finish(present()), 3500);
                observer.observe(document, {subtree: true, childList: true, characterData: true, attributes: true});
            });
        }"#
        }),
    )?;
    match result.pointer("/result/value").and_then(Value::as_bool) {
        Some(true) => Ok(()),
        Some(false) => Err("timeout: 页面未出现目标文字，先重新观察".into()),
        None => Err("wait_unavailable: 页面发生变化或无法读取".into()),
    }
}

pub(super) fn validate_batch_field(
    app: &tauri::AppHandle,
    label: &str,
    node: i64,
) -> Result<(), String> {
    let result = cdp(
        app,
        label,
        "DOM.describeNode",
        serde_json::json!({"backendNodeId":node}),
    )?;
    let info = &result["node"];
    let attributes = info["attributes"].as_array().ok_or("target_changed")?;
    let attribute = |name| {
        attributes.chunks_exact(2).find_map(|pair| {
            (pair[0].as_str() == Some(name))
                .then(|| pair[1].as_str())
                .flatten()
        })
    };
    let editable = match info["localName"].as_str() {
        Some("textarea") => true,
        Some("input") => matches!(
            attribute("type")
                .unwrap_or("text")
                .to_ascii_lowercase()
                .as_str(),
            "text" | "search" | "email" | "tel" | "url"
        ),
        _ => false,
    };
    let sensitive = ["autocomplete", "name", "id"]
        .into_iter()
        .filter_map(attribute)
        .any(|value| {
            let value = value.to_ascii_lowercase();
            [
                "password",
                "passcode",
                "one-time-code",
                "otp",
                "cc-",
                "secret",
                "token",
            ]
            .iter()
            .any(|marker| value.contains(marker))
        });
    if !editable || sensitive || attribute("readonly").is_some() || attribute("disabled").is_some()
    {
        return Err("manual_required: 批量填充仅支持普通可编辑字段，敏感字段应人工处理".into());
    }
    Ok(())
}
#[cfg(windows)]
pub fn protect(app: &tauri::AppHandle, label: &str, session: &str) -> Result<(), String> {
    use webview2_com::Microsoft::Web::WebView2::Win32::*;
    use webview2_com::{
        take_pwstr, DownloadStartingEventHandler, PermissionRequestedEventHandler,
        WebResourceRequestedEventHandler,
    };
    use windows::core::{Interface, HSTRING, PCWSTR, PWSTR};
    let view = app.get_webview(label).ok_or("target_closed")?;
    let session = session.to_owned();
    let (tx, rx) = std::sync::mpsc::channel();
    view.with_webview(move |platform| {
        let result = (|| -> windows::core::Result<()> {
            unsafe {
                let core = platform.controller().CoreWebView2()?;
                let env = platform.environment();
                let mut token = 0i64;
                // 远程 guest 不能向 Tauri IPC 投递 web message，主窗口保持原配置。
                core.Settings()?.SetIsWebMessageEnabled(false)?;
                core.Settings()?.SetAreHostObjectsAllowed(false)?;
                core.AddWebResourceRequestedFilter(
                    PCWSTR(HSTRING::from("*").as_ptr()),
                    COREWEBVIEW2_WEB_RESOURCE_CONTEXT_ALL,
                )?;
                core.add_WebResourceRequested(
                    &WebResourceRequestedEventHandler::create(Box::new(move |_, args| {
                        if let Some(args) = args {
                            let req = args.Request()?;
                            let mut ptr = PWSTR::null();
                            req.Uri(&mut ptr)?;
                            let url = take_pwstr(ptr);
                            if !super::allowed(&session, &url) {
                                let reason = HSTRING::from("Blocked by session browser policy");
                                let headers = HSTRING::from("Content-Type: text/plain\r\n");
                                let response = env.CreateWebResourceResponse(
                                    None,
                                    403,
                                    PCWSTR(reason.as_ptr()),
                                    PCWSTR(headers.as_ptr()),
                                )?;
                                args.SetResponse(&response)?;
                            }
                        }
                        Ok(())
                    })),
                    &mut token,
                )?;
                core.add_PermissionRequested(
                    &PermissionRequestedEventHandler::create(Box::new(|_, args| {
                        if let Some(args) = args {
                            args.SetState(COREWEBVIEW2_PERMISSION_STATE_DENY)?;
                        }
                        Ok(())
                    })),
                    &mut token,
                )?;
                if let Ok(v) = core.cast::<ICoreWebView2_4>() {
                    v.add_DownloadStarting(
                        &DownloadStartingEventHandler::create(Box::new(|_, args| {
                            if let Some(args) = args {
                                args.SetCancel(true)?;
                            }
                            Ok(())
                        })),
                        &mut token,
                    )?;
                }
                Ok(())
            }
        })();
        let _ = tx.send(result.map_err(|e| e.to_string()));
    })
    .map_err(|e| e.to_string())?;
    rx.recv_timeout(std::time::Duration::from_secs(8))
        .map_err(|_| "native_policy_timeout".to_string())?
}
#[cfg(not(windows))]
pub fn protect(_: &tauri::AppHandle, _: &str, _: &str) -> Result<(), String> {
    Err("unsupported_capability".into())
}
