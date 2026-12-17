//! Actual loopback captures; synthetic credentials, no real provider or app database.
use super::*;
use std::io::Write;
use std::net::TcpListener;

fn read_fixture_request(stream: &mut std::net::TcpStream) -> String {
    // Windows accepted sockets inherit the listener's nonblocking mode. The
    // accept poll stays nonblocking, but request reads must wait for wire data.
    stream
        .set_nonblocking(false)
        .expect("loopback request blocking mode");
    stream
        .set_read_timeout(Some(Duration::from_secs(3)))
        .expect("loopback request read timeout");
    let mut bytes = Vec::new();
    let mut chunk = [0; 4096];
    loop {
        let n = stream
            .read(&mut chunk)
            .unwrap_or_else(|e| panic!("loopback request read after {} bytes: {e}", bytes.len()));
        if n == 0 {
            break;
        }
        bytes.extend_from_slice(&chunk[..n]);
        if let Some(boundary) = bytes.windows(4).position(|w| w == b"\r\n\r\n") {
            let head = String::from_utf8_lossy(&bytes[..boundary]);
            let length: usize = head
                .lines()
                .find_map(|l| {
                    l.to_ascii_lowercase()
                        .strip_prefix("content-length:")
                        .and_then(|v| v.trim().parse().ok())
                })
                .unwrap_or(0);
            if bytes.len() >= boundary + 4 + length {
                break;
            }
        }
    }
    String::from_utf8(bytes).expect("loopback fixture request UTF-8")
}

fn settings() -> rusqlite::Connection {
    let conn = rusqlite::Connection::open_in_memory().unwrap();
    conn.execute_batch("CREATE TABLE setting_default(scope TEXT,key TEXT,value TEXT);")
        .unwrap();
    conn
}

fn set_identity(conn: &rusqlite::Connection, value: &str) {
    conn.execute("DELETE FROM setting_default", []).unwrap();
    conn.execute(
        "INSERT INTO setting_default VALUES('global','chat.clientIdentity',?1)",
        [value],
    )
    .unwrap();
}

#[test]
fn cr108_identity_snapshot_is_off_for_missing_disabled_or_invalid() {
    let conn = settings();
    let extra = vec![("X-Organization".into(), "fixture-org".into())];
    assert_eq!(identity_snapshot(&conn, &extra), (extra.clone(), "default"));
    for value in [
        "not-json",
        "null",
        r#"{"enabled":false,"preset":"codex"}"#,
        r#"{"enabled":true,"preset":"invalid"}"#,
    ] {
        set_identity(&conn, value);
        assert_eq!(identity_snapshot(&conn, &extra), (extra.clone(), "default"));
    }
}

#[test]
fn cr108_actual_json_sse_and_responses_keep_one_snapshot_and_credentials() {
    for (protocol, preset) in ["openai", "anthropic"]
        .into_iter()
        .flat_map(|protocol| ["codex", "claude", "default"].map(|preset| (protocol, preset)))
    {
        let conn = settings();
        set_identity(&conn, &format!(r#"{{"enabled":true,"preset":"{preset}"}}"#));
        let mut extra = vec![
            ("User-Agent".into(), "vendor-client".into()),
            ("X-Organization".into(), "fixture-org".into()),
            ("x-trace".into(), "trace-fixture".into()),
        ];
        if preset != "default" {
            extra.push(("user-agent".into(), "vendor-client-other-case".into()));
        }
        let (headers, actual) = identity_snapshot(&conn, &extra);
        assert_eq!(actual, preset);
        // Changing the saved setting after the snapshot cannot affect any branch in this run.
        let next = if preset == "claude" {
            "codex"
        } else {
            "claude"
        };
        set_identity(&conn, &format!(r#"{{"enabled":true,"preset":"{next}"}}"#));
        assert_eq!(identity_snapshot(&conn, &extra).1, next);
        let listener = TcpListener::bind("127.0.0.1:0").unwrap();
        listener.set_nonblocking(true).unwrap();
        let address = listener.local_addr().unwrap();
        let request_count = if protocol == "openai" { 5 } else { 4 };
        let server = std::thread::spawn(move || {
            let mut requests = Vec::new();
            let deadline = Instant::now() + Duration::from_secs(12);
            while requests.len() < request_count && Instant::now() < deadline {
                let (mut stream, _) = match listener.accept() {
                    Ok(v) => v,
                    Err(e) if e.kind() == std::io::ErrorKind::WouldBlock => {
                        std::thread::sleep(Duration::from_millis(5));
                        continue;
                    }
                    Err(e) => panic!("loopback accept: {e}"),
                };
                let request = read_fixture_request(&mut stream);
                let sse = request.starts_with("POST /v1/responses")
                    || request
                        .split("\r\n\r\n")
                        .nth(1)
                        .is_some_and(|b| b.contains(r#""stream":true"#));
                let body = if request.starts_with("POST /v1/responses") {
                    "data: {\"type\":\"response.output_text.delta\",\"delta\":\"OK\"}\n\ndata: {\"type\":\"response.completed\"}\n\n"
                } else if sse {
                    "data: {\"choices\":[{\"delta\":{\"content\":\"OK\"}}]}\n\ndata: [DONE]\n\n"
                } else {
                    r#"{"id":"fixture","choices":[{"message":{"content":"OK"}}]}"#
                };
                let kind = if sse {
                    "text/event-stream"
                } else {
                    "application/json"
                };
                write!(stream, "HTTP/1.1 200 OK\r\nContent-Type: {kind}\r\nContent-Length: {}\r\nConnection: close\r\n\r\n{body}", body.len()).unwrap();
                requests.push(request);
            }
            assert_eq!(
                requests.len(),
                request_count,
                "all applicable wire branches must arrive"
            );
            requests
        });
        let route = if protocol == "openai" {
            "/v1/chat/completions"
        } else {
            "/v1/messages"
        };
        let api = if protocol == "openai" {
            ProbeApi::Chat
        } else {
            ProbeApi::Messages
        };
        let target = Target::new(
            format!("http://{address}{route}"),
            api,
            "fixture-not-a-secret".into(),
            headers,
            ProbeLimits::default(),
        );
        let result = send_json(
            &target,
            &json!({"model":"fixture","stream":false}),
            Duration::from_secs(3),
        );
        assert!(
            result.is_ok(),
            "{protocol}/{preset} JSON: {:?}",
            result.err()
        );
        let result = send_stream(
            &target,
            &json!({"model":"fixture","stream":true}),
            Duration::from_secs(3),
        );
        assert!(
            result.is_ok(),
            "{protocol}/{preset} SSE: {:?}",
            result.err()
        );
        let responses = (api == ProbeApi::Chat).then(|| {
            Target::new(
                ProbeApi::Responses.endpoint(&target.url).unwrap(),
                ProbeApi::Responses,
                target.key.clone(),
                target.extra_headers.clone(),
                target.limits,
            )
        });
        let outcome = probe_responses_api(responses.as_ref(), "fixture");
        assert!(
            matches!(
                (protocol, outcome.status),
                ("openai", Status::Pass) | ("anthropic", Status::Na)
            ),
            "{protocol}/{preset} Responses: {}",
            outcome.note
        );
        std::thread::scope(|scope| {
            for _ in 0..2 {
                let target = &target;
                scope.spawn(move || {
                    let result = send_json(
                        target,
                        &json!({"model":"fixture","parallel":true}),
                        Duration::from_secs(3),
                    );
                    assert!(
                        result.is_ok(),
                        "{protocol}/{preset} parallel JSON: {:?}",
                        result.err()
                    );
                });
            }
        });
        let requests = server.join().unwrap();
        for request in &requests {
            let head = request
                .split("\r\n\r\n")
                .next()
                .unwrap()
                .to_ascii_lowercase();
            if protocol == "openai" {
                assert!(head.contains("authorization: bearer fixture-not-a-secret"));
            } else {
                assert!(head.contains("x-api-key: fixture-not-a-secret"));
                assert!(!head.contains("authorization:"));
                assert!(head.contains("anthropic-version: 2023-06-01"));
            }
            assert!(head.contains("x-organization: fixture-org"));
            assert!(head.contains("x-trace: trace-fixture"));
            let user_agents: Vec<_> = head
                .lines()
                .filter(|l| l.starts_with("user-agent:"))
                .collect();
            assert_eq!(user_agents.len(), 1, "{preset} has duplicate User-Agent");
            match preset {
                "codex" => {
                    assert!(user_agents[0].contains("codex_cli_rs/"));
                    assert!(head.contains("originator: codex_cli_rs"));
                    assert!(!head.contains("x-app:"));
                }
                "claude" => {
                    assert!(user_agents[0].contains("claude-cli/"));
                    assert!(head.contains("x-app: cli"));
                    assert!(head.contains("anthropic-beta: claude-code-20250219"));
                }
                _ => {
                    assert!(user_agents[0].contains("vendor-client"));
                    assert!(!head.contains("originator:"));
                    assert!(!head.contains("x-app:"));
                }
            }
        }
        assert!(requests[0].starts_with(&format!("POST {route}")));
        assert!(requests[1].starts_with(&format!("POST {route}")));
        if protocol == "openai" {
            assert!(requests[2].starts_with("POST /v1/responses"));
        }
    }
}

#[test]
fn cr111_fixture_reads_delayed_and_fragmented_request_on_accepted_socket() {
    use std::net::TcpStream;
    use std::sync::mpsc;
    let listener = TcpListener::bind("127.0.0.1:0").unwrap();
    listener.set_nonblocking(true).unwrap();
    let address = listener.local_addr().unwrap();
    let (connected_tx, connected_rx) = mpsc::channel();
    let (release_tx, release_rx) = mpsc::channel();
    let body = r#"{"model":"fixture","stream":false}"#;
    let head = format!(
        "POST /v1/chat/completions HTTP/1.1\r\nContent-Length: {}\r\n\r\n",
        body.len()
    );
    let expected = format!("{head}{body}");
    let client = std::thread::spawn(move || {
        let mut stream = TcpStream::connect(address).unwrap();
        stream
            .set_read_timeout(Some(Duration::from_secs(3)))
            .unwrap();
        connected_tx.send(()).unwrap();
        release_rx.recv_timeout(Duration::from_secs(3)).unwrap();
        // Connection is accepted before any bytes arrive; header and body also
        // arrive separately. A nonblocking read fails on either gap.
        std::thread::sleep(Duration::from_millis(30));
        stream.write_all(head[..17].as_bytes()).unwrap();
        std::thread::sleep(Duration::from_millis(20));
        stream.write_all(head[17..].as_bytes()).unwrap();
        std::thread::sleep(Duration::from_millis(20));
        stream.write_all(body.as_bytes()).unwrap();
        let mut response = String::new();
        stream.read_to_string(&mut response).unwrap();
        assert_eq!(
            response,
            "HTTP/1.1 200 OK\r\nContent-Length: 2\r\nConnection: close\r\n\r\n{}"
        );
    });
    connected_rx.recv_timeout(Duration::from_secs(3)).unwrap();
    let (mut stream, _) = listener.accept().unwrap();
    // Explicitly exercise the inherited mode even on platforms whose accept
    // defaults differ, using the same reader as the identity wire fixture.
    stream.set_nonblocking(true).unwrap();
    release_tx.send(()).unwrap();
    assert_eq!(read_fixture_request(&mut stream), expected);
    stream
        .write_all(b"HTTP/1.1 200 OK\r\nContent-Length: 2\r\nConnection: close\r\n\r\n{}")
        .unwrap();
    drop(stream);
    client.join().unwrap();
}
