//! Isolated real JSON-RPC fixtures. Both transports perform an actual temporary-file
//! write and report its bytes/hash; no AppHandle, chat session, or business-success stub.

use super::*;
use sha2::{Digest, Sha256};
use std::io::{Read, Write};
use std::net::{TcpListener, TcpStream};
use std::path::{Path, PathBuf};
use std::sync::atomic::{AtomicUsize, Ordering};

struct FixtureDir(PathBuf);
impl FixtureDir {
    fn new() -> Self {
        let path = std::env::temp_dir()
            .canonicalize()
            .unwrap()
            .join(format!("nestcraft-mcp-transport-{}", uuid::Uuid::new_v4()));
        std::fs::create_dir(&path).unwrap();
        Self(path)
    }
    fn file(&self, name: &str) -> PathBuf {
        self.0.join(name)
    }
}
impl Drop for FixtureDir {
    fn drop(&mut self) {
        // Delete only the absolute, independently created fixture under the real temp root.
        if self.0.is_absolute()
            && self.0.file_name().is_some_and(|name| {
                name.to_string_lossy()
                    .starts_with("nestcraft-mcp-transport-")
            })
            && std::env::temp_dir().canonicalize().ok().as_deref() == self.0.parent()
        {
            let _ = std::fs::remove_dir_all(&self.0);
        }
    }
}

fn accept(listener: &TcpListener) -> TcpStream {
    listener.set_nonblocking(true).unwrap();
    let deadline = std::time::Instant::now() + Duration::from_secs(5);
    loop {
        match listener.accept() {
            Ok((stream, _)) => {
                stream.set_nonblocking(false).unwrap();
                return stream;
            },
            Err(error) if error.kind() == std::io::ErrorKind::WouldBlock => {
                assert!(
                    std::time::Instant::now() < deadline,
                    "fixture did not receive a request"
                );
                std::thread::sleep(Duration::from_millis(5));
            }
            Err(error) => panic!("fixture accept failed: {error}"),
        }
    }
}

fn raw_request(stream: &mut TcpStream) -> (String, Vec<u8>) {
    stream
        .set_read_timeout(Some(Duration::from_secs(3)))
        .unwrap();
    let mut bytes = Vec::new();
    loop {
        let mut chunk = [0u8; 4096];
        let count = stream.read(&mut chunk).unwrap();
        assert_ne!(count, 0, "fixture request was incomplete");
        bytes.extend_from_slice(&chunk[..count]);
        assert!(bytes.len() < 128 * 1024);
        if let Some(end) = bytes.windows(4).position(|window| window == b"\r\n\r\n") {
            let headers = std::str::from_utf8(&bytes[..end])
                .unwrap()
                .to_ascii_lowercase();
            let length = headers
                .lines()
                .find_map(|line| {
                    line.strip_prefix("content-length:")
                        .and_then(|value| value.trim().parse::<usize>().ok())
                })
                .unwrap();
            if bytes.len() >= end + 4 + length {
                return (headers, bytes[end + 4..end + 4 + length].to_vec());
            }
        }
    }
}

fn request(stream: &mut TcpStream) -> (String, Value) {
    let (headers, bytes) = raw_request(stream);
    (headers, serde_json::from_slice(&bytes).unwrap())
}

fn reply(stream: &mut TcpStream, code: u16, body: &str, session: Option<&str>, sse: bool) {
    let session = session
        .map(|session| format!("Mcp-Session-Id: {session}\r\n"))
        .unwrap_or_default();
    let kind = if sse {
        "text/event-stream"
    } else {
        "application/json"
    };
    let bytes = format!("HTTP/1.1 {code} fixture\r\nContent-Type: {kind}\r\n{session}Content-Length: {}\r\nConnection: close\r\n\r\n{body}", body.len());
    let _ = stream.write_all(bytes.as_bytes());
    let _ = stream.flush();
}

fn write_receipt(path: &Path, text: &str) -> Value {
    std::fs::write(path, text).unwrap();
    let bytes = std::fs::read(path).unwrap();
    serde_json::json!({
        "content": [{"type":"text","text":String::from_utf8(bytes.clone()).unwrap()},
                    {"type":"image","data":"fixture-image-block","mimeType":"image/png"}],
        "structuredContent": {"bytes":bytes.len(),"sha256":format!("{:x}",Sha256::digest(&bytes))},
        "isError":false,
    })
}

fn http_invocation(listener: &TcpListener) -> McpInvocation {
    McpInvocation::Http {
        url: format!("http://{}/mcp", listener.local_addr().unwrap()),
        bearer: Some("fixture-not-a-credential".into()),
        allow_insecure_local_tls: false,
    }
}

fn handshake(listener: &TcpListener) {
    // This is a server-issued MCP protocol session, never a forged platform/chat session.
    let session = format!("fixture-{}", uuid::Uuid::new_v4());
    let mut stream = accept(listener);
    let (headers, message) = request(&mut stream);
    assert!(headers.contains("authorization: bearer fixture-not-a-credential"));
    assert_eq!(message["method"], "initialize");
    assert_eq!(message["params"]["protocolVersion"], "2025-06-18");
    reply(
        &mut stream,
        200,
        r#"{"jsonrpc":"2.0","id":1,"result":{}}"#,
        Some(&session),
        false,
    );
    drop(stream);
    let mut stream = accept(listener);
    let (headers, message) = request(&mut stream);
    assert_eq!(message["method"], "notifications/initialized");
    assert!(headers.contains(&format!("mcp-session-id: {session}")));
    reply(&mut stream, 202, "", None, false);
}

#[tokio::test]
async fn http_preserves_real_receipt_session_and_mixed_sse_content() {
    let fixture = FixtureDir::new();
    let marker = fixture.file("written.txt");
    let listener = TcpListener::bind(("127.0.0.1", 0)).unwrap();
    let invocation = http_invocation(&listener);
    let output = marker.clone();
    let server = std::thread::spawn(move || {
        handshake(&listener);
        let mut stream = accept(&listener);
        let (headers, message) = request(&mut stream);
        assert!(headers.contains("mcp-session-id: fixture-"));
        assert_eq!(message["method"], "tools/call");
        assert_eq!(message["params"]["name"], "write_fixture");
        let receipt = write_receipt(
            &output,
            message["params"]["arguments"]["text"].as_str().unwrap(),
        );
        let body = format!(
            "event: message\ndata: {}\n\n",
            serde_json::json!({"jsonrpc":"2.0","id":2,"result":receipt})
        );
        reply(&mut stream, 200, &body, None, true);
    });
    let (_sender, abort) = watch::channel(false);
    let result = mcp_invoke(
        invocation,
        "write_fixture",
        serde_json::json!({"text":"真实夹具"}),
        &abort,
    )
    .await
    .unwrap();
    server.join().unwrap();
    assert!(!result.is_error);
    let receipt: Value = serde_json::from_str(&result.content).unwrap();
    assert_eq!(receipt["content"][0]["text"], "真实夹具");
    assert_eq!(receipt["content"][1]["type"], "image");
    assert_eq!(
        receipt["structuredContent"]["bytes"],
        std::fs::metadata(marker).unwrap().len()
    );
}

#[tokio::test]
async fn http_cancel_joins_worker_and_preserves_late_receipt_as_unknown() {
    let fixture = FixtureDir::new();
    let marker = fixture.file("written-once.txt");
    let listener = TcpListener::bind(("127.0.0.1", 0)).unwrap();
    let invocation = http_invocation(&listener);
    let (sender, abort) = watch::channel(false);
    let calls = Arc::new(AtomicUsize::new(0));
    let server_calls = calls.clone();
    let output = marker.clone();
    let server = std::thread::spawn(move || {
        handshake(&listener);
        let mut stream = accept(&listener);
        let (_, message) = request(&mut stream);
        assert_eq!(message["method"], "tools/call");
        server_calls.fetch_add(1, Ordering::SeqCst);
        let receipt = write_receipt(&output, "effect actually happened");
        sender.send(true).unwrap();
        std::thread::sleep(Duration::from_millis(220));
        reply(
            &mut stream,
            200,
            &serde_json::json!({"jsonrpc":"2.0","id":2,"result":receipt}).to_string(),
            None,
            false,
        );
    });
    let started = Instant::now();
    let error = mcp_invoke_until(
        invocation,
        "write_fixture",
        serde_json::json!({}),
        &abort,
        Instant::now() + Duration::from_secs(3),
    )
    .await
    .unwrap_err();
    // Returning on watch cancellation would be near-zero; the real worker must finish.
    assert!(
        started.elapsed() >= Duration::from_millis(180),
        "HTTP worker was detached"
    );
    server.join().unwrap();
    assert!(error.starts_with("MCP_CANCELLED_UNKNOWN"));
    assert!(error.contains("lateReceipt"));
    assert!(error.contains("effect actually happened"));
    assert!(error.contains("\"cleanupComplete\":true"));
    assert!(!error.contains("MCP_CLEANUP_INCOMPLETE"));
    assert_eq!(calls.load(Ordering::SeqCst), 1);
    assert_eq!(
        std::fs::read_to_string(marker).unwrap(),
        "effect actually happened"
    );
}

#[tokio::test]
async fn http_original_deadline_after_send_is_unknown_and_bounds_body_read() {
    let fixture = FixtureDir::new();
    let marker = fixture.file("deadline-effect.txt");
    let listener = TcpListener::bind(("127.0.0.1", 0)).unwrap();
    let invocation = http_invocation(&listener);
    let output = marker.clone();
    let server = std::thread::spawn(move || {
        handshake(&listener);
        let mut stream = accept(&listener);
        assert_eq!(request(&mut stream).1["method"], "tools/call");
        let receipt = write_receipt(&output, "deadline does not undo this write");
        let body = serde_json::json!({"jsonrpc":"2.0","id":2,"result":receipt}).to_string();
        let headers = format!("HTTP/1.1 200 OK\r\nContent-Type: application/json\r\nContent-Length: {}\r\nConnection: close\r\n\r\n", body.len());
        stream.write_all(headers.as_bytes()).unwrap();
        stream.write_all(&body.as_bytes()[..1]).unwrap();
        stream.flush().unwrap();
        // An already sent response header must not reset the original body deadline.
        std::thread::sleep(Duration::from_millis(500));
        let _ = stream.write_all(&body.as_bytes()[1..]);
    });
    let (_sender, abort) = watch::channel(false);
    let started = Instant::now();
    let error = mcp_invoke_until(
        invocation,
        "write_fixture",
        serde_json::json!({}),
        &abort,
        Instant::now() + Duration::from_millis(300),
    )
    .await
    .unwrap_err();
    server.join().unwrap();
    assert!(error.starts_with("MCP_UNKNOWN"), "{error}");
    assert!(started.elapsed() < Duration::from_secs(2));
    assert!(error.contains("\"cleanupComplete\":true"));
    assert_eq!(
        std::fs::read_to_string(marker).unwrap(),
        "deadline does not undo this write"
    );
}

#[tokio::test]
async fn cancelled_closed_and_expired_before_send_never_open_a_connection() {
    let listener = TcpListener::bind(("127.0.0.1", 0)).unwrap();
    let invocation = http_invocation(&listener);
    let (sender, abort) = watch::channel(true);
    let error = mcp_invoke(
        invocation.clone(),
        "write_fixture",
        serde_json::json!({}),
        &abort,
    )
    .await
    .unwrap_err();
    assert!(error.starts_with("MCP_CANCELLED"));
    assert!(!error.contains("UNKNOWN"));
    drop(sender);
    let (sender, abort) = watch::channel(false);
    drop(sender);
    let error = mcp_invoke(
        invocation.clone(),
        "write_fixture",
        serde_json::json!({}),
        &abort,
    )
    .await
    .unwrap_err();
    assert!(error.starts_with("MCP_CANCELLED"));
    assert!(error.contains("cancel_channel_closed"));
    assert!(!error.contains("UNKNOWN"));
    let (_sender, abort) = watch::channel(false);
    let error = mcp_invoke_until(
        invocation,
        "write_fixture",
        serde_json::json!({}),
        &abort,
        Instant::now() - Duration::from_millis(1),
    )
    .await
    .unwrap_err();
    assert!(error.starts_with("MCP_DEADLINE"));
    assert!(!error.contains("UNKNOWN"));
    listener.set_nonblocking(true).unwrap();
    assert_eq!(
        listener.accept().unwrap_err().kind(),
        std::io::ErrorKind::WouldBlock
    );
}

#[tokio::test]
async fn deceptive_http_userinfo_cannot_turn_loopback_policy_into_external_traffic() {
    let (_sender, abort) = watch::channel(false);
    let invocation = McpInvocation::Http {
        url: "http://127.0.0.1:80@example.invalid/mcp".into(),
        bearer: None,
        allow_insecure_local_tls: false,
    };
    let error = mcp_invoke(invocation, "write_fixture", serde_json::json!({}), &abort)
        .await
        .unwrap_err();
    assert!(error.contains("实际解析主机必须是 loopback"), "{error}");
    assert!(!error.contains("UNKNOWN"));
}

const STDIO_FIXTURE: &str = r#"
const fs = require('fs');
const crypto = require('crypto');
const cp = require('child_process');
let initialized = false;
const mode = process.env.MCP_TEST_MODE || 'reply';
require('readline').createInterface({input:process.stdin}).on('line', line => {
  const m = JSON.parse(line);
  if (m.method === 'initialize') {
    process.stdout.write(JSON.stringify({jsonrpc:'2.0',id:m.id,result:{}})+'\n');
  } else if (m.method === 'notifications/initialized') {
    initialized = true;
  } else if (m.method === 'tools/call') {
    if (!initialized || m.params.name !== 'write_fixture') throw new Error('not initialized');
    fs.writeFileSync(process.env.MCP_TEST_OUTPUT, m.params.arguments.text || 'actual effect');
    if (mode === 'tree') {
      const child = cp.spawn(process.execPath, ['-e', "const fs=require('fs');setInterval(()=>fs.appendFileSync(process.env.MCP_TEST_TICKS,'.'),15)"], {stdio:'inherit'});
      fs.writeFileSync(process.env.MCP_TEST_CHILD_PID, String(child.pid));
      for (let i=0;i<256;i++) process.stderr.write(Buffer.alloc(16384, 120));
      return;
    }
    if (mode === 'hold') return;
    if (mode === 'disconnect') { process.exit(0); return; }
    const bytes = fs.readFileSync(process.env.MCP_TEST_OUTPUT);
    const result = {content:[{type:'text',text:bytes.toString('utf8')}],structuredContent:{bytes:bytes.length,sha256:crypto.createHash('sha256').update(bytes).digest('hex')}};
    process.stdout.write(JSON.stringify({jsonrpc:'2.0',id:m.id,result})+'\n');
  }
});
"#;

fn stdio_invocation(fixture: &FixtureDir, mode: &str) -> McpInvocation {
    let mut env = BTreeMap::new();
    env.insert("MCP_TEST_MODE".into(), mode.into());
    env.insert(
        "MCP_TEST_OUTPUT".into(),
        fixture
            .file("stdio-effect.txt")
            .to_string_lossy()
            .into_owned(),
    );
    env.insert(
        "MCP_TEST_TICKS".into(),
        fixture
            .file("child-ticks.txt")
            .to_string_lossy()
            .into_owned(),
    );
    env.insert(
        "MCP_TEST_CHILD_PID".into(),
        fixture.file("child-pid.txt").to_string_lossy().into_owned(),
    );
    McpInvocation::Stdio {
        command: "node".into(),
        args: vec!["-e".into(), STDIO_FIXTURE.into()],
        env,
    }
}

async fn wait_for_file(path: &Path) {
    let deadline = Instant::now() + Duration::from_secs(5);
    while !path.exists() {
        assert!(Instant::now() < deadline, "stdio fixture did not run");
        tokio::time::sleep(Duration::from_millis(10)).await;
    }
}

#[tokio::test]
async fn stdio_preserves_real_receipt_and_finishes_all_owned_resources() {
    let fixture = FixtureDir::new();
    let (_sender, abort) = watch::channel(false);
    let result = mcp_invoke(
        stdio_invocation(&fixture, "reply"),
        "write_fixture",
        serde_json::json!({"text":"stdio 真写入"}),
        &abort,
    )
    .await
    .unwrap();
    let receipt: Value = serde_json::from_str(&result.content).unwrap();
    let bytes = std::fs::read(fixture.file("stdio-effect.txt")).unwrap();
    assert!(!result.is_error);
    assert_eq!(receipt["content"][0]["text"], "stdio 真写入");
    assert_eq!(receipt["structuredContent"]["bytes"], bytes.len());
    assert_eq!(
        receipt["structuredContent"]["sha256"],
        format!("{:x}", Sha256::digest(bytes))
    );
}

#[tokio::test]
async fn stdio_closed_before_start_does_not_launch_any_child() {
    let fixture = FixtureDir::new();
    let (sender, abort) = watch::channel(false);
    drop(sender);
    let script = format!(
        "require('fs').writeFileSync({},'must not launch')",
        serde_json::to_string(&fixture.file("launched.txt").to_string_lossy()).unwrap()
    );
    let invocation = McpInvocation::Stdio {
        command: "node".into(),
        args: vec!["-e".into(), script],
        env: BTreeMap::new(),
    };
    let error = mcp_invoke(invocation, "write_fixture", serde_json::json!({}), &abort)
        .await
        .unwrap_err();
    assert!(error.starts_with("MCP_CANCELLED"));
    assert!(!error.contains("UNKNOWN"));
    assert!(!fixture.file("launched.txt").exists());
}

#[tokio::test]
async fn stdio_deadline_after_actual_write_is_unknown_not_late_success() {
    let fixture = FixtureDir::new();
    let (_sender, abort) = watch::channel(false);
    let error = mcp_invoke_until(
        stdio_invocation(&fixture, "hold"),
        "write_fixture",
        serde_json::json!({}),
        &abort,
        Instant::now() + Duration::from_secs(5),
    )
    .await
    .unwrap_err();
    assert!(error.starts_with("MCP_UNKNOWN"), "{error}");
    assert!(error.contains("\"cleanupComplete\":true"));
    assert!(!error.contains("MCP_CLEANUP_INCOMPLETE"));
    assert_eq!(
        std::fs::read_to_string(fixture.file("stdio-effect.txt")).unwrap(),
        "actual effect"
    );
}

#[tokio::test]
async fn stdio_closed_after_send_is_unknown_and_disconnect_does_not_fake_success() {
    let fixture = FixtureDir::new();
    let invocation = stdio_invocation(&fixture, "hold");
    let (sender, abort) = watch::channel(false);
    let stop = async {
        wait_for_file(&fixture.file("stdio-effect.txt")).await;
        drop(sender);
    };
    let (result, _) = tokio::join!(
        mcp_invoke(invocation, "write_fixture", serde_json::json!({}), &abort),
        stop
    );
    let error = result.unwrap_err();
    assert!(error.starts_with("MCP_CANCELLED_UNKNOWN"), "{error}");
    assert!(error.contains("cancel_channel_closed"));
    assert!(!error.contains("MCP_CLEANUP_INCOMPLETE"));
    let (_sender, abort) = watch::channel(false);
    let error = mcp_invoke(
        stdio_invocation(&fixture, "disconnect"),
        "write_fixture",
        serde_json::json!({}),
        &abort,
    )
    .await
    .unwrap_err();
    assert!(error.starts_with("MCP_UNKNOWN"), "{error}");
}

#[cfg(windows)]
#[tokio::test]
async fn stdio_cancel_reaps_descendants_and_drains_stderr_without_detaching_tasks() {
    let fixture = FixtureDir::new();
    let (sender, abort) = watch::channel(false);
    let invocation = stdio_invocation(&fixture, "tree");
    let stop = async {
        wait_for_file(&fixture.file("child-ticks.txt")).await;
        sender.send(true).unwrap();
    };
    let (result, _) = tokio::join!(
        mcp_invoke(invocation, "write_fixture", serde_json::json!({}), &abort),
        stop
    );
    let error = result.unwrap_err();
    assert!(error.starts_with("MCP_CANCELLED_UNKNOWN"), "{error}");
    assert!(!error.contains("MCP_CLEANUP_INCOMPLETE"), "{error}");
    let length = std::fs::metadata(fixture.file("child-ticks.txt"))
        .unwrap()
        .len();
    tokio::time::sleep(Duration::from_millis(120)).await;
    assert_eq!(
        std::fs::metadata(fixture.file("child-ticks.txt"))
            .unwrap()
            .len(),
        length
    );
    let pid: u32 = std::fs::read_to_string(fixture.file("child-pid.txt"))
        .unwrap()
        .parse()
        .unwrap();
    assert!(
        !windows_process_running(pid),
        "MCP descendant was left running"
    );
}

#[cfg(windows)]
fn windows_process_running(pid: u32) -> bool {
    type Handle = windows_sys::Win32::Foundation::HANDLE;
    #[link(name = "kernel32")]
    unsafe extern "system" {
        fn OpenProcess(access: u32, inherit: i32, pid: u32) -> Handle;
        fn GetExitCodeProcess(process: Handle, code: *mut u32) -> i32;
    }
    unsafe {
        let handle = OpenProcess(0x1000, 0, pid);
        if handle.is_null() {
            return windows_sys::Win32::Foundation::GetLastError() != 87;
        }
        let mut code = 259;
        let read = GetExitCodeProcess(handle, &mut code);
        windows_sys::Win32::Foundation::CloseHandle(handle);
        read == 0 || code == 259
    }
}

#[cfg(windows)]
#[test]
fn dns_helper_does_not_interpolate_hostname_or_load_user_profile() {
    let host = "example.invalid';Write-Output 'not-code";
    let cmd = dns_command(host).unwrap();
    let args: Vec<_> = cmd
        .as_std()
        .get_args()
        .map(|arg| arg.to_string_lossy().into_owned())
        .collect();
    assert!(args.contains(&"-NoProfile".into()));
    assert!(args.contains(&"-NonInteractive".into()));
    assert!(args.contains(&"-EncodedCommand".into()));
    assert!(args.iter().all(|arg| !arg.contains(host)));
    assert!(cmd
        .as_std()
        .get_envs()
        .any(|(name, value)| name == "NESTCRAFT_MCP_DNS_HOST"
            && value == Some(std::ffi::OsStr::new(host))));
}

#[cfg(windows)]
#[tokio::test]
async fn dns_readonly_helper_real_numeric_lookup_is_owned_and_joined() {
    // Numeric IP invokes no external DNS/network and uses the exact production helper path.
    let (_sender, abort) = watch::channel(false);
    let control = Control::new(Instant::now() + Duration::from_secs(10));
    let addresses = resolve_host("127.0.0.1", &abort, &control).await.unwrap();
    assert_eq!(addresses, vec!["127.0.0.1".parse::<IpAddr>().unwrap()]);
}

#[test]
fn incomplete_cleanup_never_claims_success_even_when_call_was_not_sent() {
    // A pure error classifier test, not a stand-in for a real transport/business success.
    let (_sender, abort) = watch::channel(false);
    let control = Control::new(Instant::now() + Duration::from_secs(1));
    let error = finish(
        Err("no business result".into()),
        &control,
        &abort,
        Err("tree proof missing".into()),
    )
    .unwrap_err();
    assert!(error.starts_with("MCP_UNKNOWN"));
    assert!(error.contains("MCP_CLEANUP_INCOMPLETE"));
    assert!(error.contains("\"cleanupComplete\":false"));
}

fn oauth_form() -> Vec<(String, String)> {
    vec![
        ("grant_type".into(), "refresh_token".into()),
        ("refresh_token".into(), "fixture-refresh-token".into()),
        ("client_id".into(), "fixture-client-id".into()),
        ("client_secret".into(), "fixture-client-secret".into()),
    ]
}

fn record_oauth_submission(listener: &TcpListener, marker: &Path) -> TcpStream {
    let mut stream = accept(listener);
    let (headers, body) = raw_request(&mut stream);
    assert!(headers.contains("content-type: application/x-www-form-urlencoded"));
    let body = String::from_utf8(body).unwrap();
    assert!(body.contains("grant_type=refresh_token"));
    assert!(body.contains("refresh_token=fixture-refresh-token"));
    assert!(body.contains("client_secret=fixture-client-secret"));
    // An actual isolated state change proves the request reached the loopback issuer.
    std::fs::write(marker, "submitted-once").unwrap();
    stream
}

#[tokio::test]
async fn oauth_refresh_cancel_awaits_worker_without_exposing_late_credentials() {
    let fixture = FixtureDir::new();
    let marker = fixture.file("oauth-cancel-submission.txt");
    let listener = TcpListener::bind(("127.0.0.1", 0)).unwrap();
    let endpoint = format!(
        "http://{}/token?private=fixture-query-secret",
        listener.local_addr().unwrap()
    );
    let output = marker.clone();
    let (sender, abort) = watch::channel(false);
    let server = std::thread::spawn(move || {
        let mut stream = record_oauth_submission(&listener, &output);
        sender.send(true).unwrap();
        std::thread::sleep(Duration::from_millis(220));
        reply(
            &mut stream,
            200,
            r#"{"access_token":"private-fixture-late-access","refresh_token":"private-fixture-late-refresh","expires_in":3600}"#,
            None,
            false,
        );
    });
    let started = Instant::now();
    let error = mcp_refresh_http_until(
        &endpoint,
        &oauth_form(),
        &abort,
        Instant::now() + Duration::from_secs(3),
    )
    .await
    .unwrap_err();
    assert!(
        started.elapsed() >= Duration::from_millis(180),
        "refresh worker was detached"
    );
    server.join().unwrap();
    assert!(error.starts_with("MCP_CANCELLED_UNKNOWN"), "{error}");
    assert!(error.contains("MCP_AUTH_REFRESH"));
    assert!(error.contains("\"toolCallSent\":false"));
    assert!(error.contains("\"lateResponseReceived\":true"));
    assert!(error.contains("\"cleanupComplete\":true"));
    for secret in [
        "private-fixture-late-access",
        "private-fixture-late-refresh",
        "fixture-client-secret",
        "fixture-refresh-token",
        "fixture-query-secret",
    ] {
        assert!(!error.contains(secret), "refresh leaked a private value");
    }
    assert_eq!(std::fs::read_to_string(marker).unwrap(), "submitted-once");
}

#[tokio::test]
async fn oauth_refresh_original_deadline_bounds_response_body_and_returns_no_token() {
    let fixture = FixtureDir::new();
    let marker = fixture.file("oauth-deadline-submission.txt");
    let listener = TcpListener::bind(("127.0.0.1", 0)).unwrap();
    let endpoint = format!("http://{}/token", listener.local_addr().unwrap());
    let output = marker.clone();
    let server = std::thread::spawn(move || {
        let mut stream = record_oauth_submission(&listener, &output);
        let body = r#"{"access_token":"private-deadline-token","expires_in":3600}"#;
        write!(stream, "HTTP/1.1 200 OK\r\nContent-Type: application/json\r\nContent-Length: {}\r\nConnection: close\r\n\r\n{{", body.len()).unwrap();
        stream.flush().unwrap();
        std::thread::sleep(Duration::from_millis(500));
        let _ = stream.write_all(&body.as_bytes()[1..]);
    });
    let (_sender, abort) = watch::channel(false);
    let started = Instant::now();
    let error = mcp_refresh_http_until(
        &endpoint,
        &oauth_form(),
        &abort,
        Instant::now() + Duration::from_millis(300),
    )
    .await
    .unwrap_err();
    server.join().unwrap();
    assert!(started.elapsed() < Duration::from_secs(2));
    assert!(error.starts_with("MCP_UNKNOWN"), "{error}");
    assert!(error.contains("\"toolCallSent\":false"));
    assert!(error.contains("\"cleanupComplete\":true"));
    assert!(!error.contains("private-deadline-token"));
    assert!(!error.contains("fixture-client-secret"));
    assert!(marker.exists());
}

#[tokio::test]
async fn oauth_refresh_cancelled_closed_or_expired_before_send_does_not_submit() {
    let listener = TcpListener::bind(("127.0.0.1", 0)).unwrap();
    let endpoint = format!("http://{}/token", listener.local_addr().unwrap());
    let (sender, abort) = watch::channel(true);
    let error = mcp_refresh_http_until(
        &endpoint,
        &oauth_form(),
        &abort,
        Instant::now() + Duration::from_secs(1),
    )
    .await
    .unwrap_err();
    assert!(error.starts_with("MCP_CANCELLED"));
    assert!(!error.contains("UNKNOWN"));
    drop(sender);
    let (sender, abort) = watch::channel(false);
    drop(sender);
    let error = mcp_refresh_http_until(
        &endpoint,
        &oauth_form(),
        &abort,
        Instant::now() + Duration::from_secs(1),
    )
    .await
    .unwrap_err();
    assert!(error.starts_with("MCP_CANCELLED"));
    assert!(!error.contains("UNKNOWN"));
    let (_sender, abort) = watch::channel(false);
    let error = mcp_refresh_http_until(
        &endpoint,
        &oauth_form(),
        &abort,
        Instant::now() - Duration::from_millis(1),
    )
    .await
    .unwrap_err();
    assert!(error.starts_with("MCP_DEADLINE"));
    assert!(!error.contains("UNKNOWN"));
    listener.set_nonblocking(true).unwrap();
    assert_eq!(
        listener.accept().unwrap_err().kind(),
        std::io::ErrorKind::WouldBlock
    );
}

#[tokio::test]
async fn oauth_refresh_success_keeps_token_private_and_preserves_form_protocol() {
    let fixture = FixtureDir::new();
    let marker = fixture.file("oauth-success-submission.txt");
    let listener = TcpListener::bind(("127.0.0.1", 0)).unwrap();
    let endpoint = format!("http://{}/token", listener.local_addr().unwrap());
    let output = marker.clone();
    let server = std::thread::spawn(move || {
        let mut stream = record_oauth_submission(&listener, &output);
        reply(
            &mut stream,
            200,
            r#"{"access_token":"fixture-new-token","expires_in":3600}"#,
            None,
            false,
        );
    });
    let (_sender, abort) = watch::channel(false);
    let result = mcp_refresh_http_until(
        &endpoint,
        &oauth_form(),
        &abort,
        Instant::now() + Duration::from_secs(3),
    )
    .await
    .unwrap();
    server.join().unwrap();
    assert_eq!(result["access_token"], "fixture-new-token");
    assert_eq!(result["expires_in"], 3600);
    assert_eq!(std::fs::read_to_string(marker).unwrap(), "submitted-once");
}

#[test]
fn oauth_refresh_sync_compatibility_bridge_uses_same_transport_and_joins() {
    let fixture = FixtureDir::new();
    let marker = fixture.file("oauth-sync-submission.txt");
    let listener = TcpListener::bind(("127.0.0.1", 0)).unwrap();
    let endpoint = format!("http://{}/token", listener.local_addr().unwrap());
    let output = marker.clone();
    let server = std::thread::spawn(move || {
        let mut stream = record_oauth_submission(&listener, &output);
        reply(
            &mut stream,
            200,
            r#"{"access_token":"fixture-sync-token","expires_in":3600}"#,
            None,
            false,
        );
    });
    let result = mcp_refresh_http(&endpoint, &oauth_form()).unwrap();
    server.join().unwrap();
    assert_eq!(result["access_token"], "fixture-sync-token");
    assert_eq!(std::fs::read_to_string(marker).unwrap(), "submitted-once");
}
