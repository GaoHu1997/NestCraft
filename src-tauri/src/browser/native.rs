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
    let input_guard = if method.starts_with("Input.")
        || matches!(
            method,
            "DOM.focus" | "Page.navigate" | "Page.reload" | "Page.navigateToHistoryEntry"
        ) {
        super::input_guard(label)?
    } else {
        None
    };
    use webview2_com::CallDevToolsProtocolMethodCompletedHandler;
    use windows::core::{HSTRING, PCWSTR};
    let view = app.get_webview(label).ok_or("target_closed: 页面已关闭")?;
    let method = method.to_owned();
    let (tx, rx) = std::sync::mpsc::channel();
    view.with_webview(move |platform| {
        // 主线程真正执行前再核对，覆盖排队期间接管、关闭或取消的竞态。
        if let Some(guard) = input_guard {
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
                                serde_json::from_str::<Value>(&result)
                                    .map_err(|e| format!("invalid_response: {e}"))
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
    let value = rx
        .recv_timeout(std::time::Duration::from_secs(8))
        .map_err(|_| "unknown: 页面命令未确认，先观察状态，不要重复提交".to_string())??;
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
