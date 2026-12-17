//! CR-160：通用异步 stdio JSON-RPC 2.0 传输层（支持 LSP Content-Length 帧、并发请求关联、超时取消与 $/progress 回调）。

use serde_json::{json, Value};
use std::collections::HashMap;
use std::process::Stdio;
use std::sync::atomic::{AtomicI64, Ordering};
use std::sync::Arc;
use std::time::Duration;
use tokio::io::{AsyncBufReadExt, AsyncReadExt, AsyncWriteExt, BufReader};
use tokio::process::{Child, ChildStdin, Command};
use tokio::sync::{oneshot, Mutex};

pub type ProgressCallback = Arc<dyn Fn(String, Option<u32>) + Send + Sync>;

pub struct LspTransport {
    next_id: AtomicI64,
    stdin: Arc<Mutex<ChildStdin>>,
    pending: Arc<Mutex<HashMap<i64, oneshot::Sender<Result<Value, String>>>>>,
    child: Mutex<Option<Child>>,
    alive: Arc<std::sync::atomic::AtomicBool>,
}

impl LspTransport {
    pub fn spawn(
        program: &str,
        args: &[String],
        cwd: &std::path::Path,
        extra_env: &[(String, String)],
        on_progress: Option<ProgressCallback>,
    ) -> Result<Arc<Self>, String> {
        let mut cmd = Command::new(program);
        cmd.args(args)
            .current_dir(cwd)
            .stdin(Stdio::piped())
            .stdout(Stdio::piped())
            .stderr(Stdio::null());
        for (k, v) in extra_env {
            cmd.env(k, v);
        }
        #[cfg(windows)]
        {
            const CREATE_NO_WINDOW: u32 = 0x0800_0000;
            cmd.creation_flags(CREATE_NO_WINDOW);
        }
        let mut child = cmd
            .spawn()
            .map_err(|e| format!("启动语言分析进程失败（{program}）：{e}"))?;
        let stdin = child
            .stdin
            .take()
            .ok_or_else(|| "无法打开语言分析进程 stdin".to_string())?;
        let stdout = child
            .stdout
            .take()
            .ok_or_else(|| "无法打开语言分析进程 stdout".to_string())?;

        let pending: Arc<Mutex<HashMap<i64, oneshot::Sender<Result<Value, String>>>>> =
            Arc::new(Mutex::new(HashMap::new()));
        let alive = Arc::new(std::sync::atomic::AtomicBool::new(true));
        let stdin_arc = Arc::new(Mutex::new(stdin));

        let pending_reader = Arc::clone(&pending);
        let alive_reader = Arc::clone(&alive);
        let stdin_responder = Arc::clone(&stdin_arc);
        tokio::spawn(async move {
            let mut reader = BufReader::new(stdout);
            while let Ok(Some(msg)) = read_lsp_message(&mut reader).await {
                // 服务端发来的反向请求（如 window/workDoneProgress/create、client/registerCapability）
                if msg.get("id").is_some() && msg.get("method").is_some() {
                    let resp = json!({
                        "jsonrpc": "2.0",
                        "id": msg["id"],
                        "result": Value::Null
                    });
                    let _ = write_lsp_message(&stdin_responder, &resp).await;
                    continue;
                }
                // 普通响应
                if let Some(id) = msg.get("id").and_then(|v| v.as_i64()) {
                    let tx = { pending_reader.lock().await.remove(&id) };
                    if let Some(tx) = tx {
                        if let Some(err) = msg.get("error") {
                            let m = err
                                .get("message")
                                .and_then(|v| v.as_str())
                                .unwrap_or("LSP 请求返回错误");
                            let _ = tx.send(Err(m.to_string()));
                        } else {
                            let _ = tx.send(Ok(msg.get("result").cloned().unwrap_or(Value::Null)));
                        }
                    }
                    continue;
                }
                // 进度通知 $/progress
                if msg.get("method").and_then(|v| v.as_str()) == Some("$/progress") {
                    if let Some(cb) = &on_progress {
                        let val = &msg["params"]["value"];
                        let title = val
                            .get("title")
                            .or_else(|| val.get("message"))
                            .and_then(|v| v.as_str())
                            .unwrap_or("")
                            .to_string();
                        let pct = val
                            .get("percentage")
                            .and_then(|v| v.as_u64())
                            .map(|p| p.min(100) as u32);
                        if !title.is_empty() || pct.is_some() {
                            cb(title, pct);
                        }
                    }
                }
            }
            alive_reader.store(false, Ordering::Release);
            let mut map = pending_reader.lock().await;
            for (_, tx) in map.drain() {
                let _ = tx.send(Err("语言分析进程已退出".into()));
            }
        });

        Ok(Arc::new(Self {
            next_id: AtomicI64::new(1),
            stdin: stdin_arc,
            pending,
            child: Mutex::new(Some(child)),
            alive,
        }))
    }

    pub fn is_alive(&self) -> bool {
        self.alive.load(Ordering::Acquire)
    }

    pub async fn notify(&self, method: &str, params: Value) -> Result<(), String> {
        if !self.is_alive() {
            return Err("语言分析进程未运行".into());
        }
        let msg = json!({
            "jsonrpc": "2.0",
            "method": method,
            "params": params
        });
        write_lsp_message(&self.stdin, &msg).await
    }

    pub async fn request(
        &self,
        method: &str,
        params: Value,
        timeout: Duration,
    ) -> Result<Value, String> {
        if !self.is_alive() {
            return Err("语言分析进程未运行".into());
        }
        let id = self.next_id.fetch_add(1, Ordering::Relaxed);
        let (tx, rx) = oneshot::channel();
        {
            self.pending.lock().await.insert(id, tx);
        }
        let msg = json!({
            "jsonrpc": "2.0",
            "id": id,
            "method": method,
            "params": params
        });
        if let Err(e) = write_lsp_message(&self.stdin, &msg).await {
            self.pending.lock().await.remove(&id);
            return Err(e);
        }
        match tokio::time::timeout(timeout, rx).await {
            Ok(Ok(res)) => res,
            Ok(Err(_)) => Err("语言分析请求通道关闭".into()),
            Err(_) => {
                self.pending.lock().await.remove(&id);
                let _ = self
                    .notify("$/cancelRequest", json!({ "id": id }))
                    .await;
                Err(format!("LSP 请求超时（{method}）"))
            }
        }
    }

    pub async fn shutdown(&self) {
        if self.is_alive() {
            let _ = self
                .request("shutdown", Value::Null, Duration::from_millis(1200))
                .await;
            let _ = self.notify("exit", Value::Null).await;
        }
        self.alive.store(false, Ordering::Release);
        if let Some(mut child) = self.child.lock().await.take() {
            let _ = tokio::time::timeout(Duration::from_millis(800), child.wait()).await;
            let _ = child.kill().await;
        }
    }
}

pub async fn write_lsp_message(
    stdin: &Arc<Mutex<ChildStdin>>,
    msg: &Value,
) -> Result<(), String> {
    let body = serde_json::to_vec(msg).map_err(|e| format!("序列化 LSP 消息失败：{e}"))?;
    let header = format!("Content-Length: {}\r\n\r\n", body.len());
    let mut guard = stdin.lock().await;
    guard
        .write_all(header.as_bytes())
        .await
        .map_err(|e| format!("写入 LSP 请求头失败：{e}"))?;
    guard
        .write_all(&body)
        .await
        .map_err(|e| format!("写入 LSP 请求体失败：{e}"))?;
    guard
        .flush()
        .await
        .map_err(|e| format!("刷新 LSP 流失败：{e}"))?;
    Ok(())
}

pub async fn read_lsp_message<R: AsyncBufReadExt + Unpin>(
    reader: &mut R,
) -> Result<Option<Value>, String> {
    let mut content_length: Option<usize> = None;
    let mut line = String::new();
    loop {
        line.clear();
        let n = reader
            .read_line(&mut line)
            .await
            .map_err(|e| format!("读取 LSP 头失败：{e}"))?;
        if n == 0 {
            return Ok(None);
        }
        let trimmed = line.trim();
        if trimmed.is_empty() {
            if content_length.is_some() {
                break;
            }
            continue;
        }
        if let Some(rest) = trimmed
            .strip_prefix("Content-Length:")
            .or_else(|| trimmed.strip_prefix("content-length:"))
        {
            content_length = rest.trim().parse::<usize>().ok();
        }
    }
    let len = content_length.ok_or_else(|| "缺少 Content-Length".to_string())?;
    if len > 64 * 1024 * 1024 {
        return Err("LSP 帧超过 64MB 安全上限".into());
    }
    let mut buf = vec![0u8; len];
    reader
        .read_exact(&mut buf)
        .await
        .map_err(|e| format!("读取 LSP 正文失败：{e}"))?;
    let val: Value =
        serde_json::from_slice(&buf).map_err(|e| format!("解析 LSP JSON 失败：{e}"))?;
    Ok(Some(val))
}

#[cfg(test)]
mod tests {
    use super::*;

    #[tokio::test]
    async fn parses_framed_lsp_jsonrpc_messages() {
        let payload = br#"{"jsonrpc":"2.0","id":1,"result":{"ok":true}}"#;
        let frame = format!("Content-Length: {}\r\n\r\n", payload.len());
        let mut raw = frame.into_bytes();
        raw.extend_from_slice(payload);
        let mut cursor = BufReader::new(std::io::Cursor::new(raw));
        let parsed = read_lsp_message(&mut cursor).await.unwrap().unwrap();
        assert_eq!(parsed["id"], 1);
        assert_eq!(parsed["result"]["ok"], true);
        assert!(read_lsp_message(&mut cursor).await.unwrap().is_none());
    }
}
