use super::*;
use std::io::Write;
use std::net::{TcpListener, TcpStream};
use std::sync::{atomic::AtomicBool, Arc, Mutex};

struct Fixture {
    url: String,
    requests: Arc<Mutex<Vec<(String, String, Value)>>>,
    stop: std::sync::mpsc::Sender<()>,
    thread: Option<std::thread::JoinHandle<()>>,
}

impl Fixture {
    fn start(handler: impl Fn(&str, &Value, usize) -> Reply + Send + 'static) -> Self {
        let listener = TcpListener::bind("127.0.0.1:0").unwrap();
        listener.set_nonblocking(true).unwrap();
        let url = format!("http://{}/v1", listener.local_addr().unwrap());
        let (stop, done) = std::sync::mpsc::channel();
        let requests = Arc::new(Mutex::new(Vec::new()));
        let captured = requests.clone();
        let thread = std::thread::spawn(move || loop {
            if done.try_recv().is_ok() {
                break;
            }
            match listener.accept() {
                Ok((mut socket, _)) => {
                    let (path, headers, body) = read_request(&mut socket);
                    let index = {
                        let mut requests = captured.lock().unwrap();
                        let index = requests.len();
                        requests.push((path.clone(), headers, body.clone()));
                        index
                    };
                    handler(&path, &body, index).send(&mut socket);
                }
                Err(e) if e.kind() == std::io::ErrorKind::WouldBlock => {
                    std::thread::sleep(Duration::from_millis(1))
                }
                Err(e) => panic!("loopback accept: {e}"),
            }
        });
        Self {
            url,
            requests,
            stop,
            thread: Some(thread),
        }
    }

    fn captured(&self) -> Vec<(String, String, Value)> {
        self.requests.lock().unwrap().clone()
    }
}

impl Drop for Fixture {
    fn drop(&mut self) {
        let _ = self.stop.send(());
        let result = self.thread.take().unwrap().join();
        if !std::thread::panicking() {
            result.unwrap();
        }
    }
}

fn read_request(socket: &mut TcpStream) -> (String, String, Value) {
    socket.set_nonblocking(false).unwrap();
    socket
        .set_read_timeout(Some(Duration::from_secs(2)))
        .unwrap();
    let mut reader = BufReader::new(socket);
    let mut head = String::new();
    loop {
        let mut line = String::new();
        assert!(reader.read_line(&mut line).unwrap() > 0);
        if line == "\r\n" {
            break;
        }
        head.push_str(&line);
    }
    let path = head.split_whitespace().nth(1).unwrap().to_owned();
    let size: usize = head
        .lines()
        .filter_map(|l| l.split_once(':'))
        .find(|(name, _)| name.eq_ignore_ascii_case("content-length"))
        .unwrap()
        .1
        .trim()
        .parse()
        .unwrap();
    let mut bytes = vec![0; size];
    reader.read_exact(&mut bytes).unwrap();
    (
        path,
        head.to_ascii_lowercase(),
        serde_json::from_slice(&bytes).unwrap(),
    )
}

struct Reply {
    status: u16,
    content_type: &'static str,
    retry: &'static str,
    body: String,
}

impl Reply {
    fn json(status: u16, body: Value) -> Self {
        Self {
            status,
            content_type: "application/json",
            retry: "",
            body: body.to_string(),
        }
    }

    fn limited(code: &str, retry: &'static str) -> Self {
        Self {
            retry,
            ..Self::json(
                429,
                json!({"error":{"code":code,"message":"fixture message"}}),
            )
        }
    }

    fn sse(response: Value, text: &str) -> Self {
        let status = if response["status"] == "incomplete" {
            "response.incomplete"
        } else {
            "response.completed"
        };
        let mut body = String::new();
        if !text.is_empty() {
            body.push_str(&format!(
                "data: {}\n\n",
                json!({"type":"response.output_text.delta","delta":text})
            ));
        }
        body.push_str(&format!(
            "data: {}\n\n",
            json!({"type": status, "response": response})
        ));
        Self {
            status: 200,
            content_type: "text/event-stream",
            retry: "",
            body,
        }
    }

    fn send(self, stream: &mut TcpStream) {
        let retry = if self.retry.is_empty() {
            String::new()
        } else {
            format!("Retry-After: {}\r\n", self.retry)
        };
        write!(stream, "HTTP/1.1 {} Fixture\r\nContent-Type: {}\r\n{retry}Content-Length: {}\r\nConnection: close\r\n\r\n{}",
            self.status, self.content_type, self.body.len(), self.body).unwrap();
    }
}

fn responses(content: &str, id: usize) -> Value {
    json!({"id":format!("resp_{id}"), "model":"deepseek-v4-pro", "status":"completed", "usage":{"input_tokens":22,"output_tokens":3},
        "output":[{"type":"message","role":"assistant","content":[{"type":"output_text","text":content}]}]})
}

fn responds_on_selected_wire(path: &str, request: &Value, id: usize) -> Reply {
    if path != "/v1/responses" {
        return Reply::limited("insufficient_quota", "");
    }
    if request["stream"] != true {
        return Reply::json(400, json!({"error":{"message":"stream must be true"}}));
    }
    let prompt = request
        .pointer("/input/0/content")
        .and_then(Value::as_str)
        .unwrap_or("");
    let mut text = "正常 OK".to_string();
    let mut result = responses(&text, id);
    if prompt.contains("from 1 through 355") || prompt.contains("个1到355之间的整数") {
        let replay: Value = serde_json::from_str(include_str!(
            "../../../tests/fixtures/cr120-reference-replay.json"
        ))
        .unwrap();
        text = replay[0]["outputs"][id % 3]["text"]
            .as_str()
            .unwrap()
            .to_owned();
        result = responses(&text, id);
    } else if request["tools"].is_array() {
        result["output"] = json!([{"type":"function_call","name":"verify_gateway_route","arguments":"{\"region\":\"cn-north\",\"protocol\":\"https\"}"}]);
        text.clear();
    } else if request.pointer("/text/format/type").is_some() {
        text = r#"{"code":200,"protocol_ok":true}"#.into();
        result = responses(&text, id);
    } else if prompt.len() > 1000 {
        result["usage"]["input_tokens_details"] = json!({"cached_tokens":1024});
    }
    Reply::sse(result, &text)
}

fn context(target: Target, is_reasoning: bool) -> RunContext {
    RunContext {
        client_identity: "default",
        target,
        responses_check: None,
        provider_id: "p".into(),
        provider_name: "fixture".into(),
        model_id: "deepseek-v4-pro".into(),
        model_display: "fixture".into(),
        model_vision: false,
        reasoning: is_reasoning,
        canary: "canary".into(),
        anchor: "anchor".into(),
        puzzle: build_puzzle(0),
    }
}

fn db_fixture(url: &str) -> rusqlite::Connection {
    let conn = rusqlite::Connection::open_in_memory().unwrap();
    conn.execute_batch(r#"
        CREATE TABLE provider(id TEXT,name TEXT,protocol TEXT,disabled INTEGER,headersJson TEXT,fingerprintJson TEXT,apiMode TEXT,sortOrder INTEGER,createdAt INTEGER);
        CREATE TABLE provider_key(id TEXT,providerId TEXT,alias TEXT,masked TEXT,enabled INTEGER,protocol TEXT,modelsJson TEXT,scopeSource TEXT,probedAt INTEGER,createdAt INTEGER,secretRef TEXT);
        CREATE TABLE provider_endpoint(id TEXT,providerId TEXT,protocol TEXT,baseUrl TEXT,enabled INTEGER,createdAt INTEGER);
        CREATE TABLE model(id TEXT,providerId TEXT,modelId TEXT,displayName TEXT,text INTEGER,vision INTEGER,imageGen INTEGER,effortsJson TEXT,defaultEffort TEXT,contextWindow INTEGER,maxTokens INTEGER,sortOrder INTEGER,createdAt INTEGER);
        CREATE TABLE setting_default(scope TEXT,key TEXT,value TEXT);
        INSERT INTO provider VALUES('p','Provider','openai',0,NULL,NULL,'Responses',0,0);
        INSERT INTO provider_key VALUES('chat','p',NULL,'',1,'Chat','[]',NULL,NULL,1,'chat-key');
        INSERT INTO provider_key VALUES('out-of-scope','p',NULL,'',1,'Responses','["other"]',NULL,NULL,2,'other-key');
        INSERT INTO provider_key VALUES('responses','p',NULL,'',1,'Responses','["deepseek-v4-pro"]',NULL,NULL,3,'responses-key');
        INSERT INTO model VALUES('row','p','deepseek-v4-pro','DeepSeek',1,0,0,'{}',NULL,20000,710,0,0);
    "#).unwrap();
    conn.execute(
        "INSERT INTO provider_endpoint VALUES('endpoint','p','openai',?1,1,0)",
        [url],
    )
    .unwrap();
    conn
}

#[test]
fn saved_responses_format_and_key_scope_drive_the_full_detection() {
    let fixture = Fixture::start(responds_on_selected_wire);
    let db = db_fixture(&fixture.url);
    let selection = probe_selection(&db, "p", "deepseek-v4-pro").unwrap();
    assert_eq!(selection.secret_ref, "responses-key");
    assert_eq!(selection.limits.context_window, Some(20000));
    assert_eq!(selection.limits.max_output, Some(710));
    let ctx = context(
        Target::new(
            selection.url,
            selection.api,
            selection.secret_ref,
            selection.extra_headers,
            selection.limits,
        ),
        true,
    );
    let (probes, _, attr) = run_probes(&ctx, &AtomicBool::new(false), &|_| {});
    let attr = attr.unwrap();
    assert_eq!(probes.len(), 20);
    for i in [0, 2, 3, 10, 11, 15, 18] {
        assert_eq!(
            probes[i].status,
            Status::Pass,
            "{}: {}",
            PROBE_CODES[i],
            probes[i].note
        );
    }
    assert_eq!(probes[8].status, Status::Na);
    assert_eq!(probes[17].status, Status::Na);
    assert_eq!(attr["validSamples"], 3);
    assert!(attr["probabilityScope"].is_null());
    let requests = fixture.captured();
    assert!(requests
        .iter()
        .all(|(path, headers, body)| path == "/v1/responses"
            && headers.contains("authorization: bearer responses-key")
            && body.get("messages").is_none()
            && body["max_output_tokens"]
                .as_u64()
                .is_some_and(|n| (16..=710).contains(&n))));
    assert!(requests
        .iter()
        .rev()
        .take(3)
        .all(|(_, _, body)| body["max_output_tokens"] == 710 && body["stream"] == true));
}

#[test]
fn handshake_http_failures_make_no_additional_requests() {
    for (reply, hint) in [
        (Reply::limited("rate_limit_exceeded", "2"), "速率限制"),
        (
            Reply::json(401, json!({"error":{"message":"invalid key"}})),
            "401",
        ),
    ] {
        let fixture = Fixture::start(move |_, _, _| Reply {
            body: reply.body.clone(),
            ..reply
        });
        let target = Target::new(
            ProbeApi::Chat.endpoint(&fixture.url).unwrap(),
            ProbeApi::Chat,
            "fixture".into(),
            vec![],
            Default::default(),
        );
        let ctx = context(target, true);
        let (probes, _, attr) = run_probes(&ctx, &AtomicBool::new(false), &|_| {});
        assert_eq!(probes[0].status, Status::Fail);
        assert!(probes[1..].iter().all(|p| p.status == Status::Skip));
        assert_eq!(fixture.captured().len(), 1);
        assert!(attr.is_none());
        let (available, _, _, verdict, summary) = detection_result(&ctx, &probes);
        assert!(!available);
        assert_eq!(verdict, "无法判定");
        assert!(summary.contains(hint), "{summary}");
    }
}

#[test]
fn hard_quota_during_scored_probes_stops_sending_and_suppresses_rating() {
    let fixture = Fixture::start(|path, body, index| {
        if index == 1 {
            Reply::limited("insufficient_quota", "0")
        } else {
            responds_on_selected_wire(path, body, index)
        }
    });
    let target = Target::new(
        ProbeApi::Responses.endpoint(&fixture.url).unwrap(),
        ProbeApi::Responses,
        "fixture".into(),
        vec![],
        Default::default(),
    );
    let ctx = context(target, true);
    let (probes, _, attr) = run_probes(&ctx, &AtomicBool::new(false), &|_| {});
    assert_eq!(probes[0].status, Status::Pass);
    assert_eq!(probes[3].status, Status::Blocked);
    assert_eq!(fixture.captured().len(), 2);
    let attr = attr.unwrap();
    assert_eq!(attr["validSamples"], 0);
    assert_eq!(attr["restriction"]["upstreamCode"], "insufficient_quota");
    assert_eq!(attr["restriction"]["retryAfterSeconds"], 0);
    let (available, _, _, _, summary) = detection_result(&ctx, &probes);
    assert!(!available);
    assert!(summary.contains("检测证据不足"));
}

#[test]
fn hard_quota_only_on_fingerprint_preserves_the_scored_result() {
    let fixture = Fixture::start(|path, body, index| {
        let prompt = body
            .pointer("/input/0/content")
            .and_then(Value::as_str)
            .unwrap_or("");
        if prompt.contains("from 1 through 355") || prompt.contains("个1到355之间的整数") {
            Reply::limited("insufficient_quota", "0")
        } else {
            responds_on_selected_wire(path, body, index)
        }
    });
    let target = Target::new(
        ProbeApi::Responses.endpoint(&fixture.url).unwrap(),
        ProbeApi::Responses,
        "fixture".into(),
        vec![],
        Default::default(),
    );
    let ctx = context(target, true);
    let (probes, _, attr) = run_probes(&ctx, &AtomicBool::new(false), &|_| {});
    let samples = attr.unwrap()["samples"].as_array().unwrap().clone();
    assert_eq!(samples.len(), 1);
    let sample = &samples[0];
    assert_eq!(sample["attempts"], 1);
    assert_eq!(sample["reasonCode"], "QUOTA_EXCEEDED");
    let (available, score, grade, verdict, _) = detection_result(&ctx, &probes);
    assert!(available);
    let expected = aggregate(&probes, &ctx.model_id);
    assert_eq!(
        (score, grade, verdict),
        (expected.0, expected.1, expected.2)
    );
}

#[test]
fn fingerprint_retries_explicit_rate_once_and_keeps_the_first_valid_sample() {
    let fixture = Fixture::start(|p, body, id| match id {
        0 | 2 => Reply::limited("rate_limit_exceeded", "0"),
        _ => responds_on_selected_wire(p, body, id),
    });
    let target = Target::new(
        ProbeApi::Responses.endpoint(&fixture.url).unwrap(),
        ProbeApi::Responses,
        "fixture".into(),
        vec![],
        Default::default(),
    );
    let (_, attr) = fingerprint::probe(
        &target,
        "deepseek-v4-pro",
        true,
        &AtomicBool::new(false),
        &|_, _| {},
    );
    let requests = fixture.captured();
    assert_eq!(requests.len(), 3);
    assert_eq!(requests[0].2, requests[1].2);
    assert_eq!(attr["samples"][0]["attempts"], 2);
    assert_eq!(
        attr["samples"][0]["firstRestriction"]["retryAfterSeconds"],
        0
    );
    assert_eq!(attr["samples"][1]["attempts"], 1);
    assert_eq!(attr["executionState"], "partial");
    assert_eq!(attr["validSamples"], 1);
    assert!(attr["probabilityScope"].is_null());
    assert!(attr["note"].as_str().unwrap().contains("速率限制"));
}

#[test]
fn fingerprint_unknown_429_does_not_retry_and_drops_key_from_diagnostics() {
    let fixture = Fixture::start(|_, _, _| Reply::limited("fixture-key", "0"));
    let target = Target::new(
        ProbeApi::Responses.endpoint(&fixture.url).unwrap(),
        ProbeApi::Responses,
        "fixture-key".into(),
        vec![],
        Default::default(),
    );
    let (_, attr) = fingerprint::probe(
        &target,
        "deepseek-v4-pro",
        true,
        &AtomicBool::new(false),
        &|_, _| {},
    );
    assert_eq!(fixture.captured().len(), 1);
    assert_eq!(attr["samples"][0]["reasonCode"], "HTTP_429");
    assert_eq!(attr["validSamples"], 0);
    assert!(!attr.to_string().contains("fixture-key"));
}

#[test]
fn context_and_output_limits_apply_before_the_request_is_sent() {
    let fixture = Fixture::start(responds_on_selected_wire);
    let endpoint = ProbeApi::Responses.endpoint(&fixture.url).unwrap();
    let target = |window, cap| {
        Target::new(
            endpoint.clone(),
            ProbeApi::Responses,
            "fixture".into(),
            vec![],
            ProbeLimits::from_config(window, cap).unwrap(),
        )
    };
    let body = build_body(
        &target(None, None),
        "m",
        None,
        &[("user", "a short prompt")],
        1000,
        false,
        false,
        &Value::Null,
    );
    for (window, cap) in [(None, None), (Some(250), None), (None, Some(80))] {
        assert!(send_json(&target(window, cap), &body, Duration::from_secs(2)).is_ok());
    }
    let requests = fixture.captured();
    let observed: Vec<_> = requests
        .iter()
        .map(|(_, _, body)| body["max_output_tokens"].as_u64().unwrap())
        .collect();
    assert_eq!(observed[0], 1000);
    assert!(
        (16..250).contains(&observed[1]),
        "wire cap was {}",
        observed[1]
    );
    assert_eq!(observed[2], 80);
    assert!(send_json(&target(Some(50), None), &body, Duration::from_secs(2)).is_err());
    let (_, attr) = fingerprint::probe(
        &target(None, Some(80)),
        "deepseek-v4-pro",
        true,
        &AtomicBool::new(false),
        &|_, _| {},
    );
    assert_eq!(attr["samples"][0]["attempts"], 0);
    assert_eq!(attr["samples"][0]["reasonCode"], "CONTEXT_BUDGET_EXCEEDED");
    assert_eq!(fixture.captured().len(), 3);
}
