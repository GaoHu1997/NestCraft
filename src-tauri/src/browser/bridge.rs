//! 会话绑定的本机桥。地址／随机凭证只由受管 CLI 环境注入，不接受工具参数指定。
use super::*;
use std::collections::BTreeMap;
static PORT: OnceLock<u16> = OnceLock::new();
static TOKENS: OnceLock<Mutex<HashMap<String, String>>> = OnceLock::new();
fn tokens() -> &'static Mutex<HashMap<String, String>> {
    TOKENS.get_or_init(|| Mutex::new(HashMap::new()))
}
pub(super) fn is_bridge(url: &tauri::Url) -> bool {
    PORT.get()
        .is_some_and(|port| url.port_or_known_default() == Some(*port))
        && matches!(url.host_str(), Some("127.0.0.1" | "localhost" | "[::1]"))
}
pub fn start() {
    let server = match tiny_http::Server::http("127.0.0.1:0") {
        Ok(s) => s,
        Err(e) => {
            eprintln!("browser bridge: {e}");
            return;
        }
    };
    let Some(address) = server.server_addr().to_ip() else {
        return;
    };
    let _ = PORT.set(address.port());
    std::thread::spawn(move || {
        for mut request in server.incoming_requests() {
            let supplied = request
                .headers()
                .iter()
                .find(|h| h.field.equiv("Authorization"))
                .map(|h| {
                    h.value
                        .as_str()
                        .strip_prefix("Bearer ")
                        .unwrap_or("")
                        .to_owned()
                })
                .unwrap_or_default();
            let session = tokens().lock().ok().and_then(|m| m.get(&supplied).cloned());
            if request.method() != &tiny_http::Method::Post
                || request.url() != "/browser"
                || session.is_none()
            {
                let _ = request
                    .respond(tiny_http::Response::from_string("denied").with_status_code(403));
                continue;
            }
            let mut body = String::new();
            use std::io::Read;
            let read = request.as_reader().take(65537).read_to_string(&mut body);
            let result = if read.is_err() || body.len() > 65536 {
                Err("request_too_large".into())
            } else {
                serde_json::from_str::<Command>(&body)
                    .map_err(|e| e.to_string())
                    .and_then(|cmd| execute(session.as_deref().unwrap(), None, cmd, false))
            };
            let response = match result {
                Ok(value) => json!({"ok":true,"value":value}),
                Err(error) => json!({"ok":false,"error":error}),
            };
            let _ = request.respond(
                tiny_http::Response::from_string(response.to_string()).with_header(
                    tiny_http::Header::from_bytes("Content-Type", "application/json").unwrap(),
                ),
            );
        }
    });
}
pub fn environment(session: &str) -> BTreeMap<String, String> {
    let Some(port) = PORT.get() else {
        return BTreeMap::new();
    };
    let token = format!(
        "{}{}",
        uuid::Uuid::new_v4().simple(),
        uuid::Uuid::new_v4().simple()
    );
    if let Ok(mut m) = tokens().lock() {
        // 当前会话重新派发时撤销旧凭证，避免历史CLI继续访问。
        m.retain(|_, owner| owner != session);
        m.insert(token.clone(), session.to_owned());
    }
    BTreeMap::from([
        ("NESTCRAFT_BROWSER_PORT".into(), port.to_string()),
        ("NESTCRAFT_BROWSER_TOKEN".into(), token),
        ("NESTCRAFT_BROWSER_SESSION".into(), session.into()),
    ])
}
pub fn call(session: &str, command: Command) -> Result<Value, String> {
    if std::env::var("NESTCRAFT_BROWSER_SESSION").ok().as_deref() != Some(session) {
        return Err("scope_denied: 浏览器桥与当前会话不匹配".into());
    }
    let port = std::env::var("NESTCRAFT_BROWSER_PORT")
        .ok()
        .and_then(|p| p.parse::<u16>().ok())
        .ok_or("host_unavailable: 浏览器宿主未连接")?;
    let token = std::env::var("NESTCRAFT_BROWSER_TOKEN")
        .map_err(|_| "host_unavailable: 浏览器宿主未连接")?;
    let agent = ureq::AgentBuilder::new()
        .timeout(Duration::from_secs(20))
        .redirects(0)
        .build();
    let result: Value = agent
        .post(&format!("http://127.0.0.1:{port}/browser"))
        .set("Authorization", &format!("Bearer {token}"))
        .send_json(serde_json::to_value(command).map_err(|e| e.to_string())?)
        .map_err(|e| format!("unknown: 浏览器桥未确认结果，请先观察；{e}"))?
        .into_json()
        .map_err(|e| e.to_string())?;
    if result["ok"] == true {
        Ok(result["value"].clone())
    } else {
        Err(result["error"].as_str().unwrap_or("browser_error").into())
    }
}
