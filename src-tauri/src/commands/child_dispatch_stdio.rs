//! Grok 的私有 MCP stdio 适配器。所有派发决定仍由同一父轮的宿主 HTTP 服务处理。

use serde_json::{json, Value};
use std::{
    io::{BufRead, Read, Write},
    time::Duration,
};

pub(crate) const MODE: &str = "--app-dispatch-mcp-stdio";
pub(crate) const TOKEN_ENV: &str = "NESTCRAFT_CODEX_DISPATCH_TOKEN";
pub(crate) const URL_ENV: &str = "NESTCRAFT_DISPATCH_URL";
pub(crate) const MAX_BODY: u64 = 64 * 1024;
const MAX_RESPONSE: u64 = 2 * 1024 * 1024;

/// 仅由主程序命令行入口调用。地址和凭证取自宿主启动的本轮环境，不读命令或请求参数。
pub fn run() -> Result<(), String> {
    let url = std::env::var(URL_ENV).map_err(|_| "缺少本轮派发地址")?;
    let token = std::env::var(TOKEN_ENV).map_err(|_| "缺少本轮派发凭证")?;
    run_stream(
        &url,
        &token,
        std::io::stdin().lock(),
        std::io::stdout().lock(),
    )
}

fn endpoint_valid(url: &str) -> bool {
    let Some(port) = url
        .strip_prefix("http://127.0.0.1:")
        .and_then(|rest| rest.strip_suffix("/mcp"))
    else {
        return false;
    };
    !port.is_empty()
        && port.bytes().all(|byte| byte.is_ascii_digit())
        && port.parse::<u16>().is_ok_and(|port| port != 0)
}

pub(crate) fn run_stream(
    url: &str,
    token: &str,
    mut input: impl BufRead,
    mut output: impl Write,
) -> Result<(), String> {
    if !endpoint_valid(url)
        || token.len() != 32
        || !token.bytes().all(|byte| byte.is_ascii_hexdigit())
    {
        return Err("本轮派发配置无效".into());
    }
    let http = ureq::AgentBuilder::new()
        .redirects(0)
        .try_proxy_from_env(false)
        .timeout_connect(Duration::from_secs(2))
        .timeout(Duration::from_secs(45))
        .build();
    let authorization = format!("Bearer {token}");
    let mut frame = Vec::new();
    loop {
        frame.clear();
        if (&mut input)
            .take(MAX_BODY + 3)
            .read_until(b'\n', &mut frame)
            .map_err(|_| "读取派发 stdio 失败")?
            == 0
        {
            return Ok(());
        }
        if frame.ends_with(b"\n") {
            frame.pop();
        }
        if frame.ends_with(b"\r") {
            frame.pop();
        }
        if frame.len() as u64 > MAX_BODY {
            return Err("派发请求超过大小限制".into());
        }
        let request: Value = match serde_json::from_slice(&frame) {
            Ok(request) => request,
            Err(_) => {
                send(
                    &mut output,
                    &rpc_error(&Value::Null, -32700, "派发请求不是有效的 JSON"),
                )?;
                continue;
            }
        };
        let id = request
            .get("id")
            .filter(|id| id.is_string() || id.is_i64() || id.is_u64());
        let method = request.get("method").and_then(Value::as_str);
        if request.get("jsonrpc").and_then(Value::as_str) != Some("2.0")
            || method.is_none()
            || request.get("id").is_some() && id.is_none()
        {
            send(
                &mut output,
                &rpc_error(&Value::Null, -32600, "派发请求格式无效"),
            )?;
            continue;
        }
        let Some(id) = id else {
            // 本地服务无初始化后的可变状态，stdio 通知无需产生 HTTP 往返。
            continue;
        };
        if !matches!(
            method,
            Some("initialize" | "ping" | "tools/list" | "tools/call")
        ) {
            send(&mut output, &rpc_error(id, -32601, "未支持的派发 MCP 方法"))?;
            continue;
        }
        let response = http
            .post(url)
            .set("Authorization", &authorization)
            .set("Content-Type", "application/json")
            .set("Accept", "application/json, text/event-stream")
            .send_bytes(&frame);
        let reply = match response {
            Ok(response) if response.status() == 200 => {
                let mut bytes = Vec::new();
                let received = response
                    .into_reader()
                    .take(MAX_RESPONSE + 1)
                    .read_to_end(&mut bytes);
                if received.is_ok() && bytes.len() as u64 <= MAX_RESPONSE {
                    serde_json::from_slice::<Value>(&bytes)
                        .ok()
                        .filter(|reply| reply["jsonrpc"] == "2.0" && &reply["id"] == id)
                } else {
                    None
                }
            }
            _ => None,
        };
        let reply = reply
            .unwrap_or_else(|| rpc_error(id, -32000, "本轮派发入口不可用或响应无效，未重放请求"));
        send(&mut output, &reply)?;
    }
}

fn rpc_error(id: &Value, code: i32, message: &str) -> Value {
    json!({"jsonrpc":"2.0","id":id,"error":{"code":code,"message":message}})
}

fn send(output: &mut impl Write, reply: &Value) -> Result<(), String> {
    serde_json::to_writer(&mut *output, reply).map_err(|_| "写入派发响应失败")?;
    output
        .write_all(b"\n")
        .and_then(|()| output.flush())
        .map_err(|_| "写入派发响应失败".into())
}

#[cfg(test)]
mod tests {
    use super::*;

    const TEST_TOKEN: &str = "0123456789abcdef0123456789abcdef";

    #[test]
    fn cr141_stdio_preserves_rpc_ids_and_only_forwards_allowed_methods() {
        let server = tiny_http::Server::http("127.0.0.1:0").unwrap();
        let url = format!("http://{}/mcp", server.server_addr());
        let fixture = std::thread::spawn(move || {
            for (id, method) in [
                (json!(1), "initialize"),
                (json!("list"), "tools/list"),
                (json!(3), "tools/call"),
            ] {
                let mut request = server
                    .recv_timeout(Duration::from_secs(4))
                    .unwrap()
                    .expect("缺少 localhost 请求");
                assert_eq!(request.method(), &tiny_http::Method::Post);
                assert_eq!(request.url(), "/mcp");
                assert!(request
                    .headers()
                    .iter()
                    .any(|header| header.field.equiv("Authorization")
                        && header.value.as_str() == format!("Bearer {TEST_TOKEN}")));
                let mut body = String::new();
                request.as_reader().read_to_string(&mut body).unwrap();
                let value: Value = serde_json::from_str(&body).unwrap();
                assert_eq!(
                    (value["id"].clone(), value["method"].as_str()),
                    (id.clone(), Some(method))
                );
                request
                    .respond(tiny_http::Response::from_string(
                        json!({"jsonrpc":"2.0","id":id,"result":{"method":method}}).to_string(),
                    ))
                    .unwrap();
            }
        });
        let requests = concat!(
            "{\"jsonrpc\":\"2.0\",\"id\":1,\"method\":\"initialize\"}\r\n",
            "{\"jsonrpc\":\"2.0\",\"method\":\"notifications/initialized\"}\n",
            "{\"jsonrpc\":\"2.0\",\"id\":\"list\",\"method\":\"tools/list\"}\n",
            "{\"jsonrpc\":\"2.0\",\"id\":99,\"method\":\"resources/read\"}\n",
            "{\"jsonrpc\":\"2.0\",\"id\":3,\"method\":\"tools/call\",\"params\":{\"name\":\"wait_cli\"}}\n",
        );
        let mut output = Vec::new();
        run_stream(&url, TEST_TOKEN, requests.as_bytes(), &mut output).unwrap();
        fixture.join().unwrap();
        let replies = String::from_utf8(output).unwrap();
        assert!(!replies.contains(TEST_TOKEN));
        let replies: Vec<Value> = replies
            .lines()
            .map(|line| serde_json::from_str(line).unwrap())
            .collect();
        assert_eq!(replies.len(), 4);
        assert_eq!(replies[0]["result"]["method"], "initialize");
        assert_eq!(replies[1]["id"], "list");
        assert_eq!(replies[2]["error"]["code"], -32601);
        assert_eq!(replies[3]["result"]["method"], "tools/call");
    }

    #[test]
    fn cr141_stdio_rejects_invalid_endpoint_token_and_oversize_frame() {
        let localhost = "http://127.0.0.1:23/mcp";
        for url in [
            "https://127.0.0.1:23/mcp",
            "http://localhost:23/mcp",
            "http://127.0.0.1:23@203.0.113.1/mcp",
            "http://127.0.0.1:23/mcp?extra=1",
            "http://127.0.0.1:0/mcp",
            "http://127.0.0.1:65536/mcp",
        ] {
            assert!(
                run_stream(url, TEST_TOKEN, &[][..], Vec::new()).is_err(),
                "{url}"
            );
        }
        assert!(run_stream(localhost, "invalid", &[][..], Vec::new()).is_err());
        let oversized = vec![b'x'; MAX_BODY as usize + 1];
        assert_eq!(
            run_stream(localhost, TEST_TOKEN, oversized.as_slice(), Vec::new()).unwrap_err(),
            "派发请求超过大小限制"
        );
    }

    #[test]
    fn cr141_stdio_handles_revoked_or_redirected_endpoint_without_replay() {
        for code in [302, 410] {
            let server = tiny_http::Server::http("127.0.0.1:0").unwrap();
            let url = format!("http://{}/mcp", server.server_addr());
            let redirect_target = format!("http://{}/forbidden", server.server_addr());
            let fixture = std::thread::spawn(move || {
                let request = server
                    .recv_timeout(Duration::from_secs(4))
                    .unwrap()
                    .unwrap();
                request
                    .respond(tiny_http::Response::empty(code).with_header(
                        tiny_http::Header::from_bytes("Location", redirect_target).unwrap(),
                    ))
                    .unwrap();
                assert!(server
                    .recv_timeout(Duration::from_millis(250))
                    .unwrap()
                    .is_none());
            });
            let input = b"{\"jsonrpc\":\"2.0\",\"id\":2,\"method\":\"tools/call\",\"params\":{\"name\":\"dispatch_cli\"}}\n";
            let mut output = Vec::new();
            run_stream(&url, TEST_TOKEN, input.as_slice(), &mut output).unwrap();
            fixture.join().unwrap();
            let reply: Value = serde_json::from_slice(&output).unwrap();
            assert_eq!(reply["id"], 2);
            assert_eq!(reply["error"]["code"], -32000);
        }
    }
}
