//! Real localhost HTTP/SSE fixtures for the production source-only entry point.
//! Consent is minted only by FEAT005's cfg(test) factory.
use super::*;
use std::{
    io::{Read, Write},
    net::{TcpListener, TcpStream},
    sync::atomic::{AtomicBool, Ordering},
    thread,
};

struct Step {
    status: u16,
    body: String,
    delay_ms: u64,
}
impl Step {
    fn ok(body: String) -> Self {
        Self {
            status: 200,
            body,
            delay_ms: 0,
        }
    }
}
struct Wire {
    url: String,
    bodies: Arc<Mutex<Vec<Value>>>,
    headers: Arc<Mutex<Vec<String>>>,
    stop: Arc<AtomicBool>,
    worker: Option<thread::JoinHandle<()>>,
}
fn read_request(stream: &mut TcpStream) -> Option<(String, Value)> {
    // Windows may inherit FIONBIO from the polling listener. A read timeout
    // does not undo that mode: explicitly restore blocking accepted streams.
    stream.set_nonblocking(false).unwrap();
    stream
        .set_read_timeout(Some(Duration::from_secs(3)))
        .unwrap();
    let mut bytes = Vec::new();
    let mut byte = [0; 1];
    while !bytes.ends_with(b"\r\n\r\n") {
        match stream.read(&mut byte) {
            Ok(0) if bytes.is_empty() => return None, // cancelled before HTTP began
            Ok(1) => (),
            Ok(_) => panic!("localhost request ended inside its header"),
            Err(e)
                if bytes.is_empty()
                    && matches!(
                        e.kind(),
                        std::io::ErrorKind::ConnectionReset | std::io::ErrorKind::ConnectionAborted
                    ) =>
            {
                return None
            }
            Err(e) => panic!("localhost request header ({} bytes): {e}", bytes.len()),
        }
        bytes.push(byte[0]);
        assert!(bytes.len() < 64 * 1024);
    }
    let header = String::from_utf8(bytes).unwrap();
    let len: usize = header
        .lines()
        .find_map(|line| {
            line.split_once(':')
                .filter(|(k, _)| k.eq_ignore_ascii_case("content-length"))
                .map(|(_, v)| v.trim().parse().unwrap())
        })
        .expect("actual ureq content length");
    assert!(len <= 2 * 1024 * 1024);
    let mut body = vec![0; len];
    stream.read_exact(&mut body).unwrap();
    Some((header, serde_json::from_slice(&body).unwrap()))
}
impl Wire {
    fn new(steps: Vec<Step>) -> Self {
        let listener = TcpListener::bind("127.0.0.1:0").unwrap();
        listener.set_nonblocking(true).unwrap();
        let url = format!("http://{}/v1", listener.local_addr().unwrap());
        let bodies = Arc::new(Mutex::new(vec![]));
        let headers = Arc::new(Mutex::new(vec![]));
        let stop = Arc::new(AtomicBool::new(false));
        let (captured, captured_headers, stopped) = (bodies.clone(), headers.clone(), stop.clone());
        let worker = thread::spawn(move || {
            for step in steps {
                let start = Instant::now();
                let (mut stream, head, body) = loop {
                    if stopped.load(Ordering::SeqCst) {
                        return;
                    }
                    match listener.accept() {
                        Ok((mut stream, address)) => {
                            assert!(address.ip().is_loopback());
                            if let Some((head, body)) = read_request(&mut stream) {
                                break (stream, head, body);
                            }
                            // Empty cancelled connections do not consume a scripted response.
                        }
                        Err(e) if e.kind() == std::io::ErrorKind::WouldBlock => {
                            assert!(
                                start.elapsed() < Duration::from_secs(6),
                                "expected localhost wire request"
                            );
                            thread::sleep(Duration::from_millis(5));
                        }
                        Err(e) => panic!("localhost accept: {e}"),
                    }
                };
                captured_headers.lock().unwrap().push(head);
                captured.lock().unwrap().push(body);
                thread::sleep(Duration::from_millis(step.delay_ms));
                let header = format!("HTTP/1.1 {} Fixture\r\nContent-Type: text/event-stream\r\nContent-Length: {}\r\nConnection: close\r\n\r\n", step.status, step.body.len());
                stream
                    .set_write_timeout(Some(Duration::from_secs(3)))
                    .unwrap();
                if let Err(e) = stream
                    .write_all(header.as_bytes())
                    .and_then(|_| stream.write_all(step.body.as_bytes()))
                {
                    // A cancelled client may close while a deliberately delayed response
                    // is in flight. Other fixture errors still fail the owning test.
                    assert!(
                        matches!(
                            e.kind(),
                            std::io::ErrorKind::BrokenPipe
                                | std::io::ErrorKind::ConnectionReset
                                | std::io::ErrorKind::ConnectionAborted
                        ),
                        "localhost response write: {e}"
                    );
                }
            }
        });
        Self {
            url,
            bodies,
            headers,
            stop,
            worker: Some(worker),
        }
    }
    fn count(&self) -> usize {
        self.bodies.lock().unwrap().len()
    }
}
impl Drop for Wire {
    fn drop(&mut self) {
        self.stop.store(true, Ordering::SeqCst);
        if let Some(worker) = self.worker.take() {
            if let Err(failure) = worker.join() {
                if thread::panicking() {
                    // Preserve the first test assertion; a second panic in Drop
                    // aborts the process and hides all remaining test results.
                    eprintln!("localhost worker also failed during test unwinding (see original worker panic)");
                } else {
                    std::panic::resume_unwind(failure);
                }
            }
        }
    }
}

fn sse(protocol: &str, calls: Vec<(&str, &str, Value)>) -> String {
    if protocol == "openai" {
        let calls: Vec<_> = calls.into_iter().enumerate().map(|(i, (id, name, args))|
            json!({"index":i,"id":id,"type":"function","function":{"name":name,"arguments":args.to_string()}})).collect();
        format!(
            "data: {}\n\ndata: {}\n\ndata: [DONE]\n\n",
            json!({"choices":[{"delta":{"tool_calls":calls},"finish_reason":null}]}),
            json!({"choices":[{"delta":{},"finish_reason":"tool_calls"}],"usage":{"prompt_tokens":12,"completion_tokens":7}})
        )
    } else {
        let mut frames = format!(
            "data: {}\n\n",
            json!({"type":"message_start","message":{"usage":{"input_tokens":12}}})
        );
        // Real signed thinking block must survive protocol continuation but must
        // never become an ordinary event or source-only output field.
        frames.push_str(&format!("data: {}\n\ndata: {}\n\ndata: {}\n\n",
            json!({"type":"content_block_start","index":0,"content_block":{"type":"thinking","thinking":"","signature":""}}),
            json!({"type":"content_block_delta","index":0,"delta":{"type":"thinking_delta","thinking":"fixture reasoning"}}),
            json!({"type":"content_block_delta","index":0,"delta":{"type":"signature_delta","signature":"fixture-signature"}})));
        for (i, (id, name, args)) in calls.into_iter().enumerate() {
            frames.push_str(&format!("data: {}\n\ndata: {}\n\ndata: {}\n\n",
                json!({"type":"content_block_start","index":i+1,"content_block":{"type":"tool_use","id":id,"name":name,"input":{}}}),
                json!({"type":"content_block_delta","index":i+1,"delta":{"type":"input_json_delta","partial_json":args.to_string()}}),
                json!({"type":"content_block_stop","index":i+1})));
        }
        frames.push_str(&format!("data: {}\n\ndata: {}\n\n",
            json!({"type":"message_delta","delta":{"stop_reason":"tool_use"},"usage":{"output_tokens":7}}),
            json!({"type":"message_stop"})));
        frames
    }
}

#[derive(Clone)]
struct Frozen {
    snapshot: SourceSnapshotIdentity,
    files: Vec<(SourceFileSummary, String)>,
    redactions: Vec<SourceRedaction>,
}
impl Frozen {
    fn new(count: usize) -> Self {
        Self {
            snapshot: SourceSnapshotIdentity {
                project_id: "p".into(),
                snapshot_id: bytes_hash(b"snapshot"),
                manifest_hash: bytes_hash(b"manifest"),
                source_view_hash: bytes_hash(b"safe-view"),
                policy_version: SOURCE_POLICY_VERSION.into(),
                normalizer_version: NORMALIZER_VERSION.into(),
            },
            files: (0..count)
                .map(|i| {
                    let source = format!(
                        "// POSITIVE_SOURCE_{i}\npub fn valid(n: u32) -> bool {{ n > 0 }}\n"
                    );
                    (
                        SourceFileSummary {
                            file_id: bytes_hash(format!("file-{i}").as_bytes()),
                            relative_path: format!("src/entry{i}.rs"),
                            source_hash: bytes_hash(source.as_bytes()),
                            line_count: 2,
                            redaction_count: 0,
                        },
                        source,
                    )
                })
                .collect(),
            redactions: Vec::new(),
        }
    }
    fn file(&self) -> &SourceFileSummary {
        &self.files[0].0
    }
}
impl FrozenSourceReader for Frozen {
    fn identity(&self) -> SourceSnapshotIdentity {
        self.snapshot.clone()
    }
    fn manifest_page(
        &self,
        cursor: Option<&str>,
        limit: u32,
    ) -> Result<ManifestPage, AnalysisError> {
        let start = cursor
            .map(|s| {
                s.strip_prefix("page:")
                    .and_then(|v| v.parse::<usize>().ok())
            })
            .unwrap_or(Some(0))
            .ok_or_else(|| error("ANALYSIS_SOURCE_RANGE", AnalysisPhase::Read))?;
        if start > self.files.len() || limit == 0 || limit > 100 {
            return Err(error("ANALYSIS_SOURCE_RANGE", AnalysisPhase::Read));
        }
        let end = (start + limit as usize).min(self.files.len());
        Ok(ManifestPage {
            snapshot: self.identity(),
            files: self.files[start..end]
                .iter()
                .map(|(f, _)| f.clone())
                .collect(),
            excluded_summary: vec![],
            next_cursor: (end < self.files.len()).then(|| format!("page:{end}")),
        })
    }
    fn analysis_source_lines(
        &self,
        id: &str,
        start: u32,
        end: u32,
        max_bytes: usize,
    ) -> Result<SourceLines, AnalysisError> {
        let (file, text) = self
            .files
            .iter()
            .find(|(f, _)| f.file_id == id)
            .ok_or_else(|| error("ANALYSIS_SOURCE_RANGE", AnalysisPhase::Read))?;
        if start == 0 || end < start || end > file.line_count {
            return Err(error("ANALYSIS_SOURCE_RANGE", AnalysisPhase::Read));
        }
        let mut content = String::new();
        let mut actual_end = start - 1;
        for (index, line) in text
            .split_inclusive('\n')
            .enumerate()
            .skip(start as usize - 1)
            .take((end - start + 1) as usize)
        {
            if content.len() + line.len() > max_bytes.min(MAX_SOURCE_PAGE_BYTES) {
                break;
            }
            content.push_str(line);
            actual_end = index as u32 + 1;
        }
        if content.is_empty() {
            return Err(error("ANALYSIS_SOURCE_LINE_TOO_LARGE", AnalysisPhase::Read));
        }
        Ok(SourceLines {
            snapshot: self.identity(),
            file_id: id.into(),
            source_hash: file.source_hash.clone(),
            start_line: start,
            end_line: actual_end,
            excerpt_hash: bytes_hash(content.as_bytes()),
            content,
            redactions: self
                .redactions
                .iter()
                .filter(|redaction| {
                    redaction.start_line <= actual_end && redaction.end_line >= start
                })
                .cloned()
                .collect(),
            next_start_line: (actual_end < file.line_count).then_some(actual_end + 1),
        })
    }
}
#[derive(Default)]
struct Gate {
    stale: AtomicBool,
}
impl AnalysisRunGate for Gate {
    fn check(
        &self,
        _run: &AnalysisRunFence,
        _snapshot: &SourceSnapshotIdentity,
        _hash: &str,
    ) -> Result<(), AnalysisError> {
        if self.stale.load(Ordering::SeqCst) {
            Err(error("ANALYSIS_STALE_RESULT", AnalysisPhase::Finalize))
        } else {
            Ok(())
        }
    }
    fn is_current(&self, _run: &AnalysisRunFence) -> bool {
        !self.stale.load(Ordering::SeqCst)
    }
}
#[derive(Default)]
struct Sink {
    reads: Mutex<Vec<AnalysisReadReceipt>>,
    requests: Mutex<Vec<AnalysisRequestReceipt>>,
    events: Mutex<Vec<AnalysisEvent>>,
    fail_read: AtomicBool,
    fail_started: AtomicBool,
    fail_event_once: AtomicBool,
}
impl AnalysisEventSink for Sink {
    fn emit(&self, _run: &AnalysisRunFence, event: &AnalysisEvent) -> Result<(), AnalysisError> {
        if self.fail_event_once.swap(false, Ordering::SeqCst) {
            return Err(error("ANALYSIS_UNKNOWN", AnalysisPhase::Preflight));
        }
        let mut events = self.events.lock().unwrap();
        assert_eq!(event.sequence, events.len() as u64 + 1);
        events.push(event.clone());
        Ok(())
    }
    fn append_read(
        &self,
        _run: &AnalysisRunFence,
        read: &AnalysisReadReceipt,
    ) -> Result<(), AnalysisError> {
        if self.fail_read.load(Ordering::SeqCst) {
            return Err(error("ANALYSIS_UNKNOWN", AnalysisPhase::Read));
        }
        let mut reads = self.reads.lock().unwrap();
        assert_eq!(read.sequence, reads.len() as u64 + 1);
        assert_eq!(read.sent_bytes, 0);
        assert!(!reads.iter().any(|r| r.tool_call_id == read.tool_call_id));
        reads.push(read.clone());
        Ok(())
    }
    fn append_request(
        &self,
        _run: &AnalysisRunFence,
        receipt: &AnalysisRequestReceipt,
    ) -> Result<(), AnalysisError> {
        if receipt.phase == RequestReceiptPhase::Started && self.fail_started.load(Ordering::SeqCst)
        {
            return Err(error("ANALYSIS_UNKNOWN", AnalysisPhase::Request));
        }
        let mut requests = self.requests.lock().unwrap();
        assert!(!requests
            .iter()
            .any(|r| r.request_ordinal == receipt.request_ordinal
                && r.attempt == receipt.attempt
                && r.phase == receipt.phase));
        if receipt.phase != RequestReceiptPhase::Prepared {
            let previous = if receipt.phase == RequestReceiptPhase::Started {
                RequestReceiptPhase::Prepared
            } else {
                RequestReceiptPhase::Started
            };
            let old = requests
                .iter()
                .find(|r| {
                    r.request_ordinal == receipt.request_ordinal
                        && r.attempt == receipt.attempt
                        && r.phase == previous
                })
                .expect("audit ordering");
            assert_eq!(old.source_sends, receipt.source_sends);
            assert_eq!(old.body_bytes, receipt.body_bytes);
            assert_eq!(old.request_digest, receipt.request_digest);
        }
        requests.push(receipt.clone());
        Ok(())
    }
}

fn config_db(url: &str) -> rusqlite::Connection {
    let db = rusqlite::Connection::open_in_memory().unwrap();
    db.execute_batch("CREATE TABLE project(id TEXT PRIMARY KEY);
        INSERT INTO project VALUES('p');
        CREATE TABLE provider(id TEXT PRIMARY KEY,name TEXT,protocol TEXT,disabled INTEGER,headersJson TEXT,fingerprintJson TEXT,apiMode TEXT,sortOrder INTEGER,createdAt INTEGER);
        CREATE TABLE provider_key(id TEXT PRIMARY KEY,providerId TEXT,alias TEXT,masked TEXT,enabled INTEGER,protocol TEXT,modelsJson TEXT,scopeSource TEXT,probedAt INTEGER,secretRef TEXT,createdAt INTEGER);
        CREATE TABLE provider_endpoint(id TEXT PRIMARY KEY,providerId TEXT,protocol TEXT,baseUrl TEXT,enabled INTEGER,createdAt INTEGER);
        CREATE TABLE model(id TEXT PRIMARY KEY,providerId TEXT,modelId TEXT,displayName TEXT,text INTEGER,vision INTEGER,imageGen INTEGER,effortsJson TEXT,defaultEffort TEXT,contextWindow INTEGER,maxTokens INTEGER,sortOrder INTEGER,createdAt INTEGER);
        CREATE TABLE setting_default(scope TEXT,key TEXT,value TEXT);
        INSERT INTO provider VALUES('provider','Local fixture','openai',0,NULL,NULL,'Chat',0,0);
        INSERT INTO provider_key VALUES('key','provider',NULL,'****',1,'Chat','[\"fixture-model\"]','manual',NULL,'test-ref',0);
        INSERT INTO model VALUES('row','provider','fixture-model','Fixture',1,0,0,'{}',NULL,262144,8192,0,0);
        CREATE TABLE session(content TEXT); INSERT INTO session VALUES('FORBIDDEN_HISTORY');
        CREATE TABLE message(content TEXT); INSERT INTO message VALUES('FORBIDDEN_MESSAGE');
        CREATE TABLE context(content TEXT); INSERT INTO context VALUES('FORBIDDEN_CONTEXT');
        CREATE TABLE knowledge(content TEXT); INSERT INTO knowledge VALUES('FORBIDDEN_KB');
        CREATE TABLE memory(content TEXT); INSERT INTO memory VALUES('FORBIDDEN_MEMORY');
        CREATE TABLE requirement(content TEXT); INSERT INTO requirement VALUES('FORBIDDEN_PRD');
        CREATE TABLE candidate(content TEXT); INSERT INTO candidate VALUES('FORBIDDEN_OLD_CANDIDATE');
        CREATE TABLE skills(content TEXT); INSERT INTO skills VALUES('FORBIDDEN_SKILLS');
        CREATE TABLE mcp(content TEXT); INSERT INTO mcp VALUES('FORBIDDEN_MCP');").unwrap();
    for protocol in ["openai", "anthropic"] {
        db.execute(
            "INSERT INTO provider_endpoint VALUES(?1,'provider',?1,?2,1,0)",
            rusqlite::params![protocol, url],
        )
        .unwrap();
    }
    db
}
fn selection(protocol: &str) -> AnalysisSelection {
    AnalysisSelection {
        provider_id: "provider".into(),
        model_row_id: "row".into(),
        model_id: "fixture-model".into(),
        protocol: protocol.into(),
        endpoint_id: protocol.into(),
        effort: None,
    }
}
fn fixture_target(db: Arc<Mutex<rusqlite::Connection>>, protocol: &str) -> ReadonlyAnalysisTarget {
    fixture_target_with_secret(
        db,
        protocol,
        Arc::new(Mutex::new("local-placeholder-key".into())),
    )
}
fn fixture_target_with_secret(
    db: Arc<Mutex<rusqlite::Connection>>,
    protocol: &str,
    secret: Arc<Mutex<String>>,
) -> ReadonlyAnalysisTarget {
    let selection = selection(protocol);
    if protocol == "anthropic" {
        db.lock()
            .unwrap()
            .execute("UPDATE provider_key SET protocol='Anthropic'", [])
            .unwrap();
    }
    let (view, turn) = resolve_config(&db.lock().unwrap(), "p", &selection, &|_| {
        Some(secret.lock().unwrap().clone())
    })
    .unwrap();
    let expected = view.clone();
    let key = turn.api_key.clone();
    let check_config = Arc::new(move || {
        let (current, turn) = resolve_config(&db.lock().unwrap(), "p", &selection, &|_| {
            Some(secret.lock().unwrap().clone())
        })
        .map_err(|_| error("ANALYSIS_CONFIG_CHANGED", AnalysisPhase::Preflight))?;
        if current != expected || turn.api_key != key {
            return Err(error("ANALYSIS_CONFIG_CHANGED", AnalysisPhase::Preflight));
        }
        Ok(())
    });
    ReadonlyAnalysisTarget {
        project_id: "p".into(),
        view,
        turn,
        check_config,
    }
}
fn intent_and_run(
    target: &ReadonlyAnalysisTarget,
    source: &Frozen,
) -> (AnalysisIntent, AnalysisRunFence, AnalysisConsent) {
    let intent = AnalysisIntent {
        schema_version: 1,
        project_id: "p".into(),
        request_id: "request".into(),
        snapshot: source.identity(),
        expected_proposal_revision: 0,
        target_config_hash: target.view.config_hash.clone(),
        output_contract_version: "semantic-v1".into(),
        output_schema_hash: schema_hash().unwrap(),
        analysis_policy_version: "source-only-v1".into(),
    };
    let run = AnalysisRunFence {
        run_id: "run".into(),
        project_id: "p".into(),
        request_id: "request".into(),
        intent_digest: intent_digest(&intent, &target.view.budget).unwrap(),
        attempt: 1,
        fence: 0,
        expected_proposal_revision: 0,
    };
    let consent = crate::commands::sync::reverse_contract::test_issue_analysis_consent(
        &intent,
        target.view.budget.clone(),
    );
    (intent, run, consent)
}
fn proposal(source: &Frozen) -> Value {
    let page = source.source_lines(&source.file().file_id, 1, 2).unwrap();
    json!({"schemaVersion":1,"snapshotId":source.snapshot.snapshot_id,"manifestHash":source.snapshot.manifest_hash,
        "claims":[{"id":"positive-input","kind":"validation","text":"The validation function accepts positive values.","provenance":"observed",
            "evidence":[{"fileId":page.file_id,"sourceHash":page.source_hash,"startLine":1,"endLine":2,"excerptHash":page.excerpt_hash}],"limitations":["Only local function behavior observed."]}],
        "nodes":[
            {"localId":"e","kind":"Epic","parentLocalId":null,"title":"Validate values","value":"Detect valid inputs","scope":["Positive numeric inputs"],"excluded":["Remote behavior"],"provenance":"inferred","claimIds":["positive-input"],"scenarios":[]},
            {"localId":"f","kind":"Feature","parentLocalId":"e","title":"Numeric validation","value":"Check numeric values","scope":["Local predicate"],"excluded":[],"provenance":"inferred","claimIds":["positive-input"],"scenarios":[]},
            {"localId":"s","kind":"Story","parentLocalId":"f","title":"Check a positive value","value":"Observe acceptance of positive values","scope":["Positive numeric inputs"],"excluded":[],"provenance":"inferred","claimIds":["positive-input"],
                "scenarios":[{"localId":"sc","title":"Positive input","given":"A positive value","when":"Validation is called","then":"The result is true","branch":"normal","claimIds":["positive-input"],"acceptance":[{"localId":"ac","text":"Positive input returns true","claimIds":["positive-input"]}]}]}],
        "unknowns":["Original business intent is not recoverable from this source alone."],
        "coverage":{"analyzedFileIds":[source.file().file_id],"omitted":[]}})
}
fn source_call(source: &Frozen) -> Value {
    json!({"fileId":source.file().file_id,"startLine":1,"endLine":2})
}
async fn execute(
    target: ReadonlyAnalysisTarget,
    source: Frozen,
    sink: Arc<Sink>,
    gate: Arc<Gate>,
    abort: watch::Receiver<bool>,
) -> Result<SourceOnlyAnalysisReply, AnalysisError> {
    let (intent, run, consent) = intent_and_run(&target, &source);
    request_source_only_analysis(
        target,
        consent,
        intent,
        run,
        Arc::new(source),
        gate,
        abort,
        sink,
    )
    .await
}

#[tokio::test]
async fn localhost_both_protocols_clean_wire_and_exact_audit() {
    for protocol in ["openai", "anthropic"] {
        let source = Frozen::new(1);
        let wire = Wire::new(vec![
            Step::ok(sse(
                protocol,
                vec![("read", TOOLS[1], source_call(&source))],
            )),
            Step::ok(sse(protocol, vec![("submit", TOOLS[2], proposal(&source))])),
        ]);
        // Empty connections cancelled before HTTP must not consume a response.
        let empty = TcpStream::connect(
            wire.url
                .strip_prefix("http://")
                .unwrap()
                .strip_suffix("/v1")
                .unwrap(),
        )
        .unwrap();
        empty.shutdown(std::net::Shutdown::Both).unwrap();
        drop(empty);
        let db = Arc::new(Mutex::new(config_db(&wire.url)));
        let target = fixture_target(db.clone(), protocol);
        let sink = Arc::new(Sink::default());
        let (_tx, abort) = watch::channel(false);
        let reply = execute(
            target,
            source.clone(),
            sink.clone(),
            Arc::new(Gate::default()),
            abort,
        )
        .await
        .unwrap();
        assert_eq!(wire.count(), 2);
        assert_eq!(reply.audit.request_count, 2);
        assert_eq!(reply.usage.input_tokens, Some(24));
        assert_eq!(reply.usage.output_tokens, Some(14));
        assert_eq!(reply.usage.cache_read_tokens, None);
        assert_eq!(reply.audit.requests.len(), 6);
        let bodies = wire.bodies.lock().unwrap();
        let wire_json = serde_json::to_string(&*bodies).unwrap();
        assert!(wire_json.contains("POSITIVE_SOURCE_0"));
        assert!(!wire_json.contains("FORBIDDEN_"));
        assert!(!wire_json.contains("PLATFORM_SYSTEM_PROMPT"));
        for body in bodies.iter() {
            let names: Vec<_> = body["tools"]
                .as_array()
                .unwrap()
                .iter()
                .map(|t| {
                    if protocol == "openai" {
                        t["function"]["name"].as_str().unwrap()
                    } else {
                        t["name"].as_str().unwrap()
                    }
                })
                .collect();
            assert_eq!(names, TOOLS);
            assert_eq!(body["model"], "fixture-model");
        }
        let headers = wire.headers.lock().unwrap();
        assert!(headers[0].starts_with(if protocol == "openai" {
            "POST /v1/chat/completions "
        } else {
            "POST /v1/messages "
        }));
        assert!(headers[0]
            .to_ascii_lowercase()
            .contains(if protocol == "openai" {
                "authorization: bearer local-placeholder-key"
            } else {
                "x-api-key: local-placeholder-key"
            }));
        if protocol == "anthropic" {
            assert!(wire_json.contains("fixture-signature"));
            assert!(bodies[0].get("system").is_some());
        }
        let materialized =
            materialize_reads(&sink.reads.lock().unwrap(), &sink.requests.lock().unwrap()).unwrap();
        let initial_json = encoded(&source.manifest_page(None, 100).unwrap()).unwrap();
        fn source_strings(value: &Value, file_id: &str, matches: &mut Vec<String>) {
            match value {
                Value::String(content) => {
                    if serde_json::from_str::<Value>(content)
                        .is_ok_and(|page| page["fileId"] == file_id && page["content"].is_string())
                    {
                        matches.push(content.clone());
                    }
                }
                Value::Array(values) => values
                    .iter()
                    .for_each(|value| source_strings(value, file_id, matches)),
                Value::Object(values) => values
                    .values()
                    .for_each(|value| source_strings(value, file_id, matches)),
                _ => (),
            }
        }
        let mut pages = Vec::new();
        source_strings(&bodies[1], &source.file().file_id, &mut pages);
        assert_eq!(pages.len(), 1);
        let source_json = pages.remove(0);
        let page: Value = serde_json::from_str(&source_json).unwrap();
        assert_eq!(page["evidenceRef"], "read:2");
        assert_eq!(
            page["excerptHash"],
            bytes_hash(source.files[0].1.as_bytes())
        );
        assert!(page["content"].as_str().unwrap().contains("2|pub fn valid"));
        for (index, body) in bodies.iter().enumerate() {
            let started = reply
                .audit
                .requests
                .iter()
                .find(|r| {
                    r.phase == RequestReceiptPhase::Started && r.request_ordinal == index as u32 + 1
                })
                .unwrap();
            assert_eq!(
                started.body_bytes,
                serde_json::to_vec(body).unwrap().len() as u64
            );
            for sent in &started.source_sends {
                let text = if sent.read_sequence == 1 {
                    &initial_json
                } else {
                    &source_json
                };
                let mut actual = 0;
                fn count_strings(value: &Value, expected: &str, count: &mut u64) {
                    match value {
                        Value::String(s) if s == expected => *count += 1,
                        Value::Array(a) => {
                            for v in a {
                                count_strings(v, expected, count);
                            }
                        }
                        Value::Object(m) => {
                            for v in m.values() {
                                count_strings(v, expected, count);
                            }
                        }
                        _ => (),
                    }
                }
                count_strings(body, text, &mut actual);
                assert_eq!(actual, 1);
                assert_eq!(
                    sent.serialized_bytes,
                    serde_json::to_vec(text).unwrap().len() as u64
                );
            }
        }
        assert_eq!(materialized, reply.audit.reads);
        assert_eq!(
            read_receipt_hash(&materialized).unwrap(),
            reply.audit.read_receipt_hash
        );
        let page_json = source_json;
        let source_receipt = materialized.iter().find(|r| r.file_id.is_some()).unwrap();
        assert_eq!(
            source_receipt.sent_bytes,
            serde_json::to_vec(&page_json).unwrap().len() as u64
        );
        assert_eq!(
            source_receipt.returned_bytes,
            source.files[0].1.len() as u64
        );
        assert!(reply.audit.coverage.partial_reasons.is_empty());
        assert_eq!(reply.audit.coverage.covered_ranges.len(), 1);
        let safe = serde_json::to_string(&sink.events.lock().unwrap().clone()).unwrap();
        for forbidden in [
            "local-placeholder-key",
            "POSITIVE_SOURCE",
            "fixture reasoning",
            "fixture-signature",
        ] {
            assert!(!safe.contains(forbidden));
        }
        for table in [
            "session",
            "message",
            "context",
            "knowledge",
            "memory",
            "requirement",
            "candidate",
            "skills",
            "mcp",
        ] {
            assert_eq!(
                db.lock()
                    .unwrap()
                    .query_row(&format!("SELECT COUNT(*) FROM {table}"), [], |r| r
                        .get::<_, i64>(0))
                    .unwrap(),
                1
            );
        }
    }
}

#[tokio::test]
async fn valid_submit_with_explanation_preserves_candidate() {
    let source = Frozen::new(1);
    let terminal = format!(
        "data: {}\n\n{}",
        json!({"choices":[{"delta":{"content":"The source has been read; here is the proposal."},"finish_reason":null}]}),
        sse("openai", vec![("submit", TOOLS[2], proposal(&source))])
    );
    let wire = Wire::new(vec![
        Step::ok(sse(
            "openai",
            vec![("read", TOOLS[1], source_call(&source))],
        )),
        Step::ok(terminal),
    ]);
    let target = fixture_target(Arc::new(Mutex::new(config_db(&wire.url))), "openai");
    let (_tx, abort) = watch::channel(false);
    let reply = execute(
        target,
        source,
        Arc::new(Sink::default()),
        Arc::new(Gate::default()),
        abort,
    )
    .await
    .unwrap();
    assert_eq!(reply.proposal.nodes.len(), 3);
    assert_eq!(wire.count(), 2);
}

#[tokio::test]
async fn missing_story_and_misplaced_scenarios_are_repaired_with_field_feedback() {
    for misplaced in [false, true] {
        let source = Frozen::new(1);
        let mut invalid = proposal(&source);
        if misplaced {
            invalid["nodes"][1]["scenarios"] = invalid["nodes"][2]["scenarios"].clone();
        }
        invalid["nodes"].as_array_mut().unwrap().pop();
        let wire = Wire::new(vec![
            Step::ok(sse(
                "openai",
                vec![("read", TOOLS[1], source_call(&source))],
            )),
            Step::ok(sse("openai", vec![("submit", TOOLS[2], invalid)])),
            Step::ok(sse("openai", vec![("submit", TOOLS[2], proposal(&source))])),
        ]);
        let target = fixture_target(Arc::new(Mutex::new(config_db(&wire.url))), "openai");
        let (_tx, abort) = watch::channel(false);
        let reply = execute(
            target,
            source,
            Arc::new(Sink::default()),
            Arc::new(Gate::default()),
            abort,
        )
        .await
        .unwrap();
        assert_eq!(reply.proposal.nodes.len(), 3);
        assert!(wire.bodies.lock().unwrap()[2]
            .to_string()
            .contains("needs_repair"));
        assert!(wire.bodies.lock().unwrap()[2].to_string().contains("Story"));
    }
}

#[test]
fn source_analysis_uses_declared_output_and_character_based_input_estimate() {
    let body =
        json!({"messages":[{"content":"仓库业务能力与权限边界".repeat(100)}],"max_tokens":16384});
    assert!(source_estimated_input(&body) < body.to_string().len());
    let ascii = json!({"messages":[{"content":"source paths and functions ".repeat(1000)}]});
    assert!(source_estimated_input(&ascii) < ascii.to_string().len() / 2);
    let errors = crate::commands::sync::reverse_semantic::structure_issues(
        &json!({"nodes":[{"kind":"Epic","localId":"e","parentLocalId":null,"provenance":"inferred","claimIds":["c"],"scenarios":[]}],"claims":[{"id":"c"}]}),
    );
    assert!(errors
        .iter()
        .any(|error| error.to_string().contains("Story")));
    let database = config_db("http://127.0.0.1:1");
    database
        .execute(
            "UPDATE model SET contextWindow=1048576,maxTokens=131072",
            [],
        )
        .unwrap();
    let (view, _) = resolve_config(&database, "p", &selection("openai"), &|_| {
        Some("key".into())
    })
    .unwrap();
    assert_eq!(view.budget.max_output_tokens, 65536);
}

#[tokio::test]
async fn observed_masked_evidence_is_repaired_before_the_owner_finalizes() {
    let mut source = Frozen::new(1);
    source.redactions.push(SourceRedaction {
        start_line: 1,
        end_line: 1,
        reason: "masked-test-line".into(),
    });
    source.files[0].0.redaction_count = 1;
    let wire = Wire::new(vec![
        Step::ok(sse(
            "openai",
            vec![("read", TOOLS[1], source_call(&source))],
        )),
        Step::ok(sse("openai", vec![("submit", TOOLS[2], proposal(&source))])),
        Step::ok(sse(
            "openai",
            vec![(
                "submit",
                TOOLS[2],
                json!({"patches":[{"op":"set","path":"/claims/0/provenance","value":"inferred"},{"op":"set","path":"/claims/0/limitations","value":["引用包含遮罩行，仅保留推断，不声明已直接观察"]}]}),
            )],
        )),
    ]);
    let target = fixture_target(Arc::new(Mutex::new(config_db(&wire.url))), "openai");
    let (_tx, abort) = watch::channel(false);
    let result = execute(
        target,
        source,
        Arc::new(Sink::default()),
        Arc::new(Gate::default()),
        abort,
    )
    .await
    .unwrap();
    assert_eq!(result.proposal.claims[0].provenance, Provenance::Inferred);
    assert_eq!(wire.count(), 3);
    assert!(wire.bodies.lock().unwrap()[2]
        .to_string()
        .contains("cannot cite masked lines"));
}

#[tokio::test]
async fn field_patches_repair_pending_proposals_without_repeating_the_tree() {
    for protocol in ["openai", "anthropic"] {
        let source = Frozen::new(1);
        let mut incomplete = proposal(&source);
        incomplete["nodes"][2]
            .as_object_mut()
            .unwrap()
            .remove("scope");
        incomplete["nodes"][2]["unregistered"] = json!("remove this field");
        let wire = Wire::new(vec![
            Step::ok(sse(
                protocol,
                vec![("read", TOOLS[1], source_call(&source))],
            )),
            Step::ok(sse(protocol, vec![("submit", TOOLS[2], incomplete)])),
            Step::ok(sse(
                protocol,
                vec![(
                    "submit",
                    TOOLS[2],
                    json!({"patches":[{"op":"set","path":"/nodes/2/scope","value":[]},{"op":"remove","path":"/nodes/2/unregistered"}]}),
                )],
            )),
        ]);
        let target = fixture_target(Arc::new(Mutex::new(config_db(&wire.url))), protocol);
        let (_tx, abort) = watch::channel(false);
        let result = execute(
            target,
            source,
            Arc::new(Sink::default()),
            Arc::new(Gate::default()),
            abort,
        )
        .await
        .unwrap();
        assert_eq!(result.proposal.nodes.len(), 3);
        assert!(result.proposal.nodes[2].scope.is_empty());
        assert_eq!(wire.count(), 3);
        assert!(wire.bodies.lock().unwrap()[2]
            .to_string()
            .contains("pending proposal"));
    }
    let mut pending = json!({"nodes":[{"scope":[]}]});
    assert!(apply_proposal_patches(
        &mut pending,
        &json!({"patches":[{"op":"set","path":"/nodes/999/scope","value":[]}]})
    )
    .is_err());
    assert!(apply_proposal_patches(
        &mut pending,
        &json!({"patches":[{"op":"execute","path":"/nodes/0/scope","value":[]}]})
    )
    .is_err());
}

#[tokio::test]
async fn evidence_references_resolve_only_sent_pages_and_invalid_hashes_are_repairable() {
    for protocol in ["openai", "anthropic"] {
        for bad_reference in [false, true] {
            let source = Frozen::new(1);
            let mut invalid = proposal(&source);
            if bad_reference {
                invalid["claims"][0]["evidence"] = json!(["read:999"]);
            } else {
                invalid["claims"][0]["evidence"][0]["excerptHash"] =
                    json!(bytes_hash(b"fabricated"));
            }
            let mut corrected = proposal(&source);
            corrected["claims"][0]["evidence"] = json!(["read:2"]);
            let wire = Wire::new(vec![
                Step::ok(sse(
                    protocol,
                    vec![("read", TOOLS[1], source_call(&source))],
                )),
                Step::ok(sse(protocol, vec![("submit", TOOLS[2], invalid)])),
                Step::ok(sse(protocol, vec![("submit", TOOLS[2], corrected)])),
            ]);
            let target = fixture_target(Arc::new(Mutex::new(config_db(&wire.url))), protocol);
            let (_tx, abort) = watch::channel(false);
            let result = execute(
                target,
                source.clone(),
                Arc::new(Sink::default()),
                Arc::new(Gate::default()),
                abort,
            )
            .await
            .unwrap();
            assert_eq!(
                result.proposal.claims[0].evidence[0].excerpt_hash,
                bytes_hash(source.files[0].1.as_bytes())
            );
            assert_eq!(wire.count(), 3);
            let bodies = wire.bodies.lock().unwrap();
            assert!(bodies[1].to_string().contains("evidenceRef"));
            assert!(bodies[2].to_string().contains("needs_repair"));
        }
    }
}

#[test]
fn evidence_references_cannot_reuse_another_shards_source_context() {
    let source = Frozen::new(1);
    let page = source
        .analysis_source_lines(&source.file().file_id, 1, 2, MAX_SOURCE_PAGE_BYTES)
        .unwrap();
    let mut state = State::new();
    state.attachments.push(Attachment {
        sequence: 1,
        content: String::new(),
        page: Some(page),
    });
    state.requests.lock().unwrap().push(AnalysisRequestReceipt {
        request_ordinal: 1,
        attempt: 1,
        phase: RequestReceiptPhase::Started,
        request_digest: bytes_hash(b"request"),
        remote_state: RemoteState::PossiblySent,
        started_at_ms: 1,
        ended_at_ms: None,
        body_bytes: 1,
        source_sends: vec![AnalysisSourceSend {
            read_sequence: 1,
            serialized_bytes: 1,
        }],
    });
    let mut value = json!({"claims":[{"evidence":["read:1"]}]});
    assert!(!expand_evidence_refs(&mut value, &state, 2)
        .unwrap()
        .is_empty());
    assert_eq!(value["claims"][0]["evidence"][0], "read:1");
    assert!(expand_evidence_refs(&mut value, &state, 1)
        .unwrap()
        .is_empty());
    assert_eq!(
        value["claims"][0]["evidence"][0]["fileId"],
        source.file().file_id
    );
}

#[test]
fn actual_config_resolver_qualifies_key_protocol_model_scope_and_row_identity() {
    let db = config_db("http://127.0.0.1:9/v1");
    let resolve =
        |s: &AnalysisSelection| resolve_config(&db, "p", s, &|_| Some("placeholder".into()));
    assert!(resolve(&selection("openai")).is_ok());
    assert!(resolve(&selection("anthropic")).is_err());
    for sql in [
        "UPDATE provider SET disabled=1",
        "UPDATE model SET text=0",
        "UPDATE model SET imageGen=1",
        "UPDATE provider_key SET enabled=0",
        "UPDATE provider_key SET modelsJson='[\"another-model\"]'",
        "UPDATE provider_key SET modelsJson='invalid'",
        "UPDATE provider_key SET protocol='Anthropic'",
        "UPDATE provider_endpoint SET enabled=0",
        "UPDATE provider_endpoint SET baseUrl='https://u:p@example.invalid/v1'",
        "UPDATE model SET effortsJson='invalid'",
    ] {
        db.execute_batch("SAVEPOINT qualification").unwrap();
        db.execute(sql, []).unwrap();
        assert!(resolve(&selection("openai")).is_err(), "{sql}");
        db.execute_batch("ROLLBACK TO qualification; RELEASE qualification")
            .unwrap();
    }
    let mut wrong = selection("openai");
    wrong.model_row_id = "other-row".into();
    assert!(resolve(&wrong).is_err());
    wrong = selection("openai");
    wrong.effort = Some("unregistered".into());
    assert!(resolve(&wrong).is_err());
    db.execute("UPDATE provider_key SET protocol=''", [])
        .unwrap();
    assert!(resolve(&selection("openai")).is_ok());
    db.execute("UPDATE provider SET protocol='anthropic'", [])
        .unwrap();
    // CR-122: the preferred protocol does not restrict a universal key.
    let (_, turn) = resolve(&selection("openai")).unwrap();
    assert_eq!(turn.protocol, "openai");
    let mut providers = crate::commands::providers::load_providers_inner(&db).unwrap();
    for endpoint in &mut providers[0].endpoints {
        endpoint.enabled = false;
    }
    let failure = crate::commands::model_route::resolve_for_cli(
        &providers,
        "provider",
        "codex",
        "fixture-model",
    )
    .err()
    .unwrap();
    assert_eq!(
        failure,
        "供应商「Local fixture」的 openai 端点已配置但全部停用；CLI「codex」需要该协议"
    );
    providers[0].disabled = true;
    let failure = crate::commands::model_route::resolve_for_cli(
        &providers,
        "provider",
        "unknown-cli",
        "fixture-model",
    )
    .err()
    .unwrap();
    assert!(failure.contains("已停用")); // preserve original provider-before-CLI validation order
}

#[tokio::test]
async fn forbidden_unknown_fields_duplicate_and_mixed_submit_fail_closed() {
    let source = Frozen::new(1);
    for protocol in ["openai", "anthropic"] {
        for calls in [
            vec![("bad", "fs_read", json!({"path":"../secret"}))],
            vec![("bad", "get_context", json!({}))],
            vec![("bad", "mcp__fake", json!({}))],
            vec![("bad", "reverse_propose", proposal(&source))],
            vec![("bad", "published_artifact_read", json!({}))],
            vec![(
                "bad",
                TOOLS[1],
                json!({"fileId":source.file().file_id,"startLine":1,"endLine":2,"path":"x"}),
            )],
            vec![
                ("same", TOOLS[0], json!({"cursor":null,"limit":1})),
                ("same", TOOLS[0], json!({"cursor":null,"limit":1})),
            ],
            vec![
                ("s1", TOOLS[2], proposal(&source)),
                ("s2", TOOLS[2], proposal(&source)),
            ],
            vec![
                ("s", TOOLS[2], proposal(&source)),
                ("r", TOOLS[1], source_call(&source)),
            ],
        ] {
            let wire = Wire::new(vec![Step::ok(sse(protocol, calls))]);
            let target = fixture_target(Arc::new(Mutex::new(config_db(&wire.url))), protocol);
            let (_tx, abort) = watch::channel(false);
            let sink = Arc::new(Sink::default());
            assert!(execute(
                target,
                source.clone(),
                sink.clone(),
                Arc::new(Gate::default()),
                abort
            )
            .await
            .is_err());
            assert_eq!(wire.count(), 1);
            assert!(!sink
                .events
                .lock()
                .unwrap()
                .iter()
                .any(|e| e.event_type == AnalysisEventType::Completed));
        }
    }
}

#[tokio::test]
async fn retry_uses_three_attempts_and_recounts_replayed_wire_bytes() {
    let source = Frozen::new(1);
    let wire = Wire::new(vec![
        Step {
            status: 429,
            body: "rate-limited".into(),
            delay_ms: 0,
        },
        Step {
            status: 503,
            body: "unavailable".into(),
            delay_ms: 0,
        },
        Step::ok(sse("openai", vec![("r", TOOLS[1], source_call(&source))])),
        Step::ok(sse("openai", vec![("s", TOOLS[2], proposal(&source))])),
    ]);
    let target = fixture_target(Arc::new(Mutex::new(config_db(&wire.url))), "openai");
    let sink = Arc::new(Sink::default());
    let (_tx, abort) = watch::channel(false);
    let start = Instant::now();
    let reply = execute(target, source, sink, Arc::new(Gate::default()), abort)
        .await
        .unwrap();
    assert_eq!(wire.count(), 4);
    assert!(start.elapsed() >= Duration::from_millis(1000));
    let attempts: Vec<_> = reply
        .audit
        .requests
        .iter()
        .filter(|r| r.phase == RequestReceiptPhase::Started && r.request_ordinal == 1)
        .map(|r| r.attempt)
        .collect();
    assert_eq!(attempts, vec![1, 2, 3]);
    assert_eq!(reply.audit.request_count, 4);
    let manifest = &reply.audit.reads[0];
    let expected: u64 = reply
        .audit
        .requests
        .iter()
        .filter(|r| r.phase == RequestReceiptPhase::Started)
        .flat_map(|r| &r.source_sends)
        .filter(|s| s.read_sequence == manifest.sequence)
        .map(|s| s.serialized_bytes)
        .sum();
    assert_eq!(manifest.sent_bytes, expected);
    assert!(expected > manifest.returned_bytes * 3);
}

#[tokio::test]
async fn schema_and_terminal_protocol_errors_never_retry_or_return_a_candidate() {
    let source = Frozen::new(1);
    for body in [
        "data: {broken\n\n".into(),
        sse("openai", vec![("s", TOOLS[2], proposal(&source))]).replace("data: [DONE]\n\n", ""),
        sse("openai", vec![("s", TOOLS[2], proposal(&source))])
            .replace("tool_calls\"}", "length\"}"),
        format!(
            "data: {}\n\ndata: [DONE]\n\n",
            json!({"choices":[{"delta":{"content":"plain text only"},"finish_reason":"stop"}]})
        ),
        format!(
            "data: {}\n\ndata: [DONE]\n\n",
            json!({"error":{"message":"FORBIDDEN_PROVIDER_ERROR local-placeholder-key POSITIVE_SOURCE"}})
        ),
        "x".repeat(2 * 1024 * 1024 + 1),
    ] {
        let wire = Wire::new(vec![Step::ok(body)]);
        let target = fixture_target(Arc::new(Mutex::new(config_db(&wire.url))), "openai");
        let (_tx, abort) = watch::channel(false);
        let failure = execute(
            target,
            source.clone(),
            Arc::new(Sink::default()),
            Arc::new(Gate::default()),
            abort,
        )
        .await
        .err()
        .unwrap();
        let safe = serde_json::to_string(&failure).unwrap();
        assert!(!safe.contains("FORBIDDEN_PROVIDER_ERROR"));
        assert!(!safe.contains("local-placeholder-key"));
        assert_eq!(wire.count(), 1);
    }
    let mut invalid = proposal(&source);
    invalid["nodes"][2]["scenarios"][0]["acceptance"][0]["approved"] = json!(true);
    assert!(validate_json(&proposal_schema(), &invalid).is_err());
}

#[tokio::test]
async fn rejected_event_does_not_skip_sequence_or_replace_the_original_error() {
    let wire = Wire::new(vec![]);
    let target = fixture_target(Arc::new(Mutex::new(config_db(&wire.url))), "openai");
    let sink = Arc::new(Sink::default());
    sink.fail_event_once.store(true, Ordering::SeqCst);
    let (_tx, abort) = watch::channel(false);
    let failure = execute(
        target,
        Frozen::new(1),
        sink.clone(),
        Arc::new(Gate::default()),
        abort,
    )
    .await
    .err()
    .unwrap();
    assert_eq!(failure.code, "ANALYSIS_UNKNOWN");
    assert_eq!(wire.count(), 0);
    let events = sink.events.lock().unwrap();
    assert_eq!(events.len(), 1);
    assert_eq!(events[0].sequence, 1);
    assert_eq!(events[0].error_code.as_deref(), Some("ANALYSIS_UNKNOWN"));
}

#[tokio::test]
async fn audit_failures_block_external_send_and_do_not_fabricate_started() {
    for fail_read in [true, false] {
        let wire = Wire::new(vec![]);
        let target = fixture_target(Arc::new(Mutex::new(config_db(&wire.url))), "openai");
        let sink = Arc::new(Sink::default());
        sink.fail_read.store(fail_read, Ordering::SeqCst);
        sink.fail_started.store(!fail_read, Ordering::SeqCst);
        let (_tx, abort) = watch::channel(false);
        assert!(execute(
            target,
            Frozen::new(1),
            sink.clone(),
            Arc::new(Gate::default()),
            abort
        )
        .await
        .is_err());
        assert_eq!(wire.count(), 0);
        assert!(!sink
            .requests
            .lock()
            .unwrap()
            .iter()
            .any(|r| r.phase != RequestReceiptPhase::Prepared));
    }
}

#[tokio::test]
async fn cancelled_or_stale_late_response_cannot_publish() {
    for invalidate in [false, true] {
        let source = Frozen::new(1);
        let wire = Wire::new(vec![Step {
            status: 200,
            body: sse("openai", vec![("s", TOOLS[2], proposal(&source))]),
            delay_ms: 250,
        }]);
        let target = fixture_target(Arc::new(Mutex::new(config_db(&wire.url))), "openai");
        let sink = Arc::new(Sink::default());
        let gate = Arc::new(Gate::default());
        let (tx, abort) = watch::channel(false);
        let calls = wire.bodies.clone();
        let stale = gate.clone();
        let stop = tokio::spawn(async move {
            while calls.lock().unwrap().is_empty() {
                tokio::time::sleep(Duration::from_millis(5)).await;
            }
            if invalidate {
                stale.stale.store(true, Ordering::SeqCst);
            } else {
                tx.send(true).unwrap();
            }
        });
        let failure = execute(target, source, sink.clone(), gate, abort)
            .await
            .err()
            .unwrap();
        stop.await.unwrap();
        assert!(matches!(
            failure.code.as_str(),
            "ANALYSIS_CANCELLED" | "ANALYSIS_STALE_RESULT"
        ));
        if !invalidate {
            assert_eq!(failure.remote_state, RemoteState::CancelledUnknown);
        }
        let events = sink.events.lock().unwrap().len();
        let reads = sink.reads.lock().unwrap().len();
        tokio::time::sleep(Duration::from_millis(350)).await;
        assert_eq!(wire.count(), 1);
        assert_eq!(sink.events.lock().unwrap().len(), events);
        assert_eq!(sink.reads.lock().unwrap().len(), reads);
        assert!(!sink
            .events
            .lock()
            .unwrap()
            .iter()
            .any(|e| e.event_type == AnalysisEventType::Completed));
    }
    // Also cancel while the last privileged send check is blocked. There must
    // be no late Started receipt, even though the blocking worker is still alive.
    for protocol in ["openai", "anthropic"] {
        let wire = Wire::new(vec![]);
        let mut target = fixture_target(Arc::new(Mutex::new(config_db(&wire.url))), protocol);
        let checks = Arc::new(std::sync::atomic::AtomicUsize::new(0));
        let in_guard = checks.clone();
        target.check_config = Arc::new(move || {
            if in_guard.fetch_add(1, Ordering::SeqCst) == 2 {
                thread::sleep(Duration::from_millis(150));
            }
            Ok(())
        });
        let (tx, abort) = watch::channel(false);
        let cancel = tokio::spawn(async move {
            let start = Instant::now();
            while checks.load(Ordering::SeqCst) < 3 {
                assert!(
                    start.elapsed() < Duration::from_secs(3),
                    "send guard was not entered"
                );
                tokio::time::sleep(Duration::from_millis(1)).await;
            }
            tx.send(true).unwrap();
        });
        let sink = Arc::new(Sink::default());
        let failed = execute(
            target,
            Frozen::new(1),
            sink.clone(),
            Arc::new(Gate::default()),
            abort,
        )
        .await
        .err()
        .unwrap();
        cancel.await.unwrap();
        assert_eq!(failed.code, "ANALYSIS_CANCELLED");
        assert_eq!(failed.remote_state, RemoteState::NotSent);
        let before = serde_json::to_string(&*sink.requests.lock().unwrap()).unwrap();
        let events = sink.events.lock().unwrap().len();
        tokio::time::sleep(Duration::from_millis(200)).await;
        assert_eq!(
            before,
            serde_json::to_string(&*sink.requests.lock().unwrap()).unwrap()
        );
        assert_eq!(events, sink.events.lock().unwrap().len());
        assert!(sink
            .requests
            .lock()
            .unwrap()
            .iter()
            .all(|r| r.phase == RequestReceiptPhase::Prepared));
        assert_eq!(wire.count(), 0);
        eprintln!(
            "cancel protocol={protocol} slow-send-guard code={} remote={:?} wire=0 Prepared-only",
            failed.code, failed.remote_state
        );
    }
}

#[tokio::test]
async fn config_changes_and_ledger_budget_reject_before_second_send() {
    let source = Frozen::new(1);
    for config_change in [false, true] {
        let wire = Wire::new(vec![Step {
            status: 200,
            body: sse("openai", vec![("r", TOOLS[1], source_call(&source))]),
            delay_ms: 100,
        }]);
        let db = Arc::new(Mutex::new(config_db(&wire.url)));
        let mut target = fixture_target(db.clone(), "openai");
        if !config_change {
            let initial = encoded(&source.manifest_page(None, 100).unwrap()).unwrap();
            let page =
                encoded(&source.source_lines(&source.file().file_id, 1, 2).unwrap()).unwrap();
            target.view.budget.max_source_bytes = (2 * serde_json::to_vec(&initial).unwrap().len()
                + serde_json::to_vec(&page).unwrap().len()
                - 1) as u64;
            target.check_config = Arc::new(|| Ok(())); // budgets are test-owned; production resolver stays exercised above
        }
        let changer = if config_change {
            let calls = wire.bodies.clone();
            let changed_db = db.clone();
            Some(tokio::spawn(async move {
                while calls.lock().unwrap().is_empty() {
                    tokio::time::sleep(Duration::from_millis(5)).await;
                }
                changed_db
                    .lock()
                    .unwrap()
                    .execute("UPDATE provider_endpoint SET enabled=0", [])
                    .unwrap();
            }))
        } else {
            None
        };
        let (_tx, abort) = watch::channel(false);
        let result = execute(
            target,
            source.clone(),
            Arc::new(Sink::default()),
            Arc::new(Gate::default()),
            abort,
        )
        .await;
        if let Some(changer) = changer {
            changer.await.unwrap();
        }
        let failure = result.err().unwrap();
        assert_eq!(
            failure.code,
            if config_change {
                "ANALYSIS_CONFIG_CHANGED"
            } else {
                "ANALYSIS_BUDGET_EXCEEDED"
            }
        );
        assert_eq!(wire.count(), 1);
    }
}

#[tokio::test]
async fn preflight_rejects_changed_consent_schema_budget_and_scope_without_network() {
    let wire = Wire::new(vec![]);
    for change in 0..4 {
        let mut target = fixture_target(Arc::new(Mutex::new(config_db(&wire.url))), "openai");
        let source = Frozen::new(1);
        let (mut intent, run, consent) = intent_and_run(&target, &source);
        match change {
            0 => target.view.budget.max_tool_calls += 1,
            1 => intent.output_schema_hash = bytes_hash(b"wrong-schema"),
            2 => intent.snapshot.source_view_hash = bytes_hash(b"wrong-view"),
            _ => intent.project_id = "other".into(),
        }
        let (_tx, abort) = watch::channel(false);
        assert!(request_source_only_analysis(
            target,
            consent,
            intent,
            run,
            Arc::new(source),
            Arc::new(Gate::default()),
            abort,
            Arc::new(Sink::default())
        )
        .await
        .is_err());
    }
    assert_eq!(wire.count(), 0);
}

#[test]
fn reader_pages_and_hash_checks_use_complete_lines_and_bounded_ranges() {
    let source = Frozen::new(101);
    let first = source.manifest_page(None, 100).unwrap();
    assert_eq!(first.files.len(), 100);
    let last = source
        .manifest_page(first.next_cursor.as_deref(), 100)
        .unwrap();
    assert_eq!(last.files.len(), 1);
    assert!(last.next_cursor.is_none());
    assert!(source.source_lines("../not-file-id", 1, 2).is_err());
    let page = source.source_lines(&source.file().file_id, 1, 1).unwrap();
    assert_eq!(page.content.split_inclusive('\n').count(), 1);
    assert_eq!(page.next_start_line, Some(2));
    assert_eq!(page.excerpt_hash, bytes_hash(page.content.as_bytes()));
    let mut big = Frozen::new(1);
    big.files[0].1 = "x".repeat(MAX_SOURCE_PAGE_BYTES + 1);
    big.files[0].0.line_count = 1;
    assert!(big.source_lines(&big.file().file_id, 1, 1).is_err());
}

#[tokio::test]
async fn source_stream_budget_allows_large_frames_while_regular_chat_keeps_its_limit() {
    let padding = format!(":{}\n\n", " ".repeat(3 * 1024 * 1024));
    let source = Frozen::new(1);
    let wire = Wire::new(vec![
        Step::ok(sse(
            "openai",
            vec![("read", TOOLS[1], source_call(&source))],
        )),
        Step::ok(format!(
            "{padding}{}",
            sse("openai", vec![("submit", TOOLS[2], proposal(&source))])
        )),
    ]);
    let target = fixture_target(Arc::new(Mutex::new(config_db(&wire.url))), "openai");
    let (_tx, abort) = watch::channel(false);
    let result = execute(
        target,
        source,
        Arc::new(Sink::default()),
        Arc::new(Gate::default()),
        abort.clone(),
    )
    .await
    .unwrap();
    assert_eq!(result.proposal.nodes.len(), 3);
    let regular = Wire::new(vec![Step::ok(format!("{padding}data: [DONE]\n\n"))]);
    let target = fixture_target(Arc::new(Mutex::new(config_db(&regular.url))), "openai");
    let failure = super::super::request_model_captured(
        &target.turn,
        &[ChatMsg::User("ordinary chat".into())],
        &[],
        None,
        &abort,
        &ContextBudget::from_model(Some(262144), Some(8192)),
    )
    .await
    .err()
    .unwrap();
    assert_eq!(failure.message, "模型响应超过流式字节上限");
    assert_eq!(regular.count(), 1);
}

#[tokio::test]
async fn shared_transport_keeps_regular_chat_history_and_text_behavior() {
    for protocol in ["openai", "anthropic"] {
        let text = if protocol == "openai" {
            format!(
                "data: {}\n\ndata: [DONE]\n\n",
                json!({"choices":[{"delta":{"content":"ordinary reply"},"finish_reason":"stop"}]})
            )
        } else {
            format!(
                "data: {}\n\ndata: {}\n\n",
                json!({"type":"content_block_delta","index":0,"delta":{"type":"text_delta","text":"ordinary reply"}}),
                json!({"type":"message_stop"})
            )
        };
        let wire = Wire::new(vec![Step::ok(text)]);
        let target = fixture_target(Arc::new(Mutex::new(config_db(&wire.url))), protocol);
        let messages = vec![
            ChatMsg::System("regular system".into()),
            ChatMsg::User("ordinary history sentinel".into()),
        ];
        let (_tx, abort) = watch::channel(false);
        let reply = match super::super::request_model_captured(
            &target.turn,
            &messages,
            &[],
            None,
            &abort,
            &ContextBudget::from_model(Some(262144), Some(8192)),
        )
        .await
        {
            Ok(reply) => reply,
            Err(e) => panic!("shared transport failed: {}", e.message),
        };
        assert_eq!(reply.text, "ordinary reply");
        assert!(wire.bodies.lock().unwrap()[0]
            .to_string()
            .contains("ordinary history sentinel"));
    }
}

#[tokio::test]
async fn unseen_manifest_files_remain_unread_and_host_inventory_is_never_sent() {
    let source = Frozen::new(101);
    let wire = Wire::new(vec![
        Step::ok(sse("openai", vec![("r", TOOLS[1], source_call(&source))])),
        Step::ok(sse("openai", vec![("s", TOOLS[2], proposal(&source))])),
    ]);
    let target = fixture_target(Arc::new(Mutex::new(config_db(&wire.url))), "openai");
    let (_tx, abort) = watch::channel(false);
    let reply = execute(
        target,
        source,
        Arc::new(Sink::default()),
        Arc::new(Gate::default()),
        abort,
    )
    .await
    .unwrap();
    assert_eq!(reply.audit.coverage.unread_file_ids.len(), 100);
    assert_eq!(reply.audit.coverage.read_file_ids.len(), 1);
    assert_eq!(reply.audit.reads.len(), 3);
    let inventory = &reply.audit.reads[2];
    assert_eq!(inventory.tool_call_id, "__audit_manifest_0");
    assert_eq!(inventory.sent_bytes, 0);
    assert!(!wire
        .bodies
        .lock()
        .unwrap()
        .iter()
        .any(|b| b.to_string().contains("entry100.rs")));
}

struct CorruptedReader {
    inner: Frozen,
    mode: u8,
}
impl FrozenSourceReader for CorruptedReader {
    fn identity(&self) -> SourceSnapshotIdentity {
        self.inner.identity()
    }
    fn manifest_page(
        &self,
        cursor: Option<&str>,
        limit: u32,
    ) -> Result<ManifestPage, AnalysisError> {
        self.inner.manifest_page(cursor, limit)
    }
    fn analysis_source_lines(
        &self,
        id: &str,
        start: u32,
        end: u32,
        max_bytes: usize,
    ) -> Result<SourceLines, AnalysisError> {
        let mut page = self
            .inner
            .analysis_source_lines(id, start, end, max_bytes)?;
        match self.mode {
            0 => page.source_hash = bytes_hash(b"wrong-source"),
            1 => page.excerpt_hash = bytes_hash(b"wrong-excerpt"),
            2 => page.next_start_line = Some(page.start_line),
            _ => page.content = "unterminated partial line".into(),
        }
        Ok(page)
    }
}
#[tokio::test]
async fn adapter_rejects_reader_hash_paging_or_complete_line_mismatch() {
    for mode in 0..4 {
        let source = Frozen::new(1);
        let wire = Wire::new(vec![Step::ok(sse(
            "openai",
            vec![("r", TOOLS[1], source_call(&source))],
        ))]);
        let target = fixture_target(Arc::new(Mutex::new(config_db(&wire.url))), "openai");
        let (intent, run, consent) = intent_and_run(&target, &source);
        let (_tx, abort) = watch::channel(false);
        let sink = Arc::new(Sink::default());
        let failure = request_source_only_analysis(
            target,
            consent,
            intent,
            run,
            Arc::new(CorruptedReader {
                inner: source,
                mode,
            }),
            Arc::new(Gate::default()),
            abort,
            sink.clone(),
        )
        .await
        .err()
        .unwrap();
        assert_eq!(failure.code, "ANALYSIS_SOURCE_RANGE");
        assert_eq!(wire.count(), 1);
        assert_eq!(sink.reads.lock().unwrap().len(), 1); // no fabricated valid source receipt
    }
}

#[tokio::test]
async fn private_secret_change_fails_even_when_public_config_hash_does_not_change() {
    let source = Frozen::new(1);
    let wire = Wire::new(vec![Step {
        status: 200,
        body: sse("openai", vec![("r", TOOLS[1], source_call(&source))]),
        delay_ms: 100,
    }]);
    let secret = Arc::new(Mutex::new("local-placeholder-key".into()));
    let target = fixture_target_with_secret(
        Arc::new(Mutex::new(config_db(&wire.url))),
        "openai",
        secret.clone(),
    );
    let calls = wire.bodies.clone();
    let change = tokio::spawn(async move {
        while calls.lock().unwrap().is_empty() {
            tokio::time::sleep(Duration::from_millis(5)).await;
        }
        *secret.lock().unwrap() = "rotated-local-placeholder".into();
    });
    let (_tx, abort) = watch::channel(false);
    let failure = execute(
        target,
        source,
        Arc::new(Sink::default()),
        Arc::new(Gate::default()),
        abort,
    )
    .await
    .err()
    .unwrap();
    change.await.unwrap();
    assert_eq!(failure.code, "ANALYSIS_CONFIG_CHANGED");
    assert_eq!(wire.count(), 1);
    assert!(!serde_json::to_string(&failure)
        .unwrap()
        .contains("rotated-local-placeholder"));
}

#[tokio::test]
async fn context_round_call_proposal_and_total_deadline_budgets_are_enforced() {
    for mode in 0..5 {
        let source = Frozen::new(1);
        let steps = if mode == 0 {
            vec![]
        } else if mode == 4 {
            vec![Step {
                status: 200,
                body: sse("openai", vec![("r", TOOLS[1], source_call(&source))]),
                delay_ms: 600,
            }]
        } else {
            let mut steps = vec![Step::ok(sse(
                "openai",
                vec![("r", TOOLS[1], source_call(&source))],
            ))];
            if mode != 1 {
                steps.push(Step::ok(sse(
                    "openai",
                    vec![("s", TOOLS[2], proposal(&source))],
                )));
            }
            steps
        };
        let wire = Wire::new(steps);
        let mut target = fixture_target(Arc::new(Mutex::new(config_db(&wire.url))), "openai");
        target.check_config = Arc::new(|| Ok(())); // test-owned budget overrides, all production protocol code is reused
        match mode {
            0 => {
                target.view.budget.context_window = 1024;
                target.view.budget.max_output_tokens = 512;
            }
            1 => target.view.budget.max_rounds = 1,
            2 => target.view.budget.max_tool_calls = 1,
            3 => target.view.budget.max_proposal_bytes = 256,
            _ => target.view.budget.total_timeout_ms = 300,
        }
        let (_tx, abort) = watch::channel(false);
        eprintln!("budget mode={mode} begin");
        let sink = Arc::new(Sink::default());
        let failure = execute(
            target,
            source,
            sink.clone(),
            Arc::new(Gate::default()),
            abort,
        )
        .await
        .err()
        .unwrap();
        eprintln!(
            "budget mode={mode} code={} phase={:?} remote={:?} wire={} receipts={}",
            failure.code,
            failure.phase,
            failure.remote_state,
            wire.count(),
            serde_json::to_string(&*sink.requests.lock().unwrap()).unwrap()
        );
        assert_eq!(
            failure.code,
            if mode == 4 {
                "ANALYSIS_DEADLINE"
            } else {
                "ANALYSIS_BUDGET_EXCEEDED"
            },
            "budget mode={mode}"
        );
        assert_eq!(
            wire.count(),
            match mode {
                0 => 0,
                1 | 4 => 1,
                _ => 2,
            }
        );
        if mode == 4 {
            assert_eq!(failure.remote_state, RemoteState::CancelledUnknown);
        }
        let requests = sink.requests.lock().unwrap().clone();
        let expected = match mode {
            0 => 0,
            1 | 4 => 1,
            _ => 2,
        };
        assert_eq!(requests.len(), expected * 3);
        for phase in [
            RequestReceiptPhase::Prepared,
            RequestReceiptPhase::Started,
            RequestReceiptPhase::Finished,
        ] {
            assert_eq!(
                requests.iter().filter(|r| r.phase == phase).count(),
                expected
            );
        }
        assert!(!sink
            .events
            .lock()
            .unwrap()
            .iter()
            .any(|e| e.event_type == AnalysisEventType::Completed));
    }
    for protocol in ["openai", "anthropic"] {
        // Genuine connection refusal remains transport, never a budget alias.
        let wire = Wire::new(vec![]);
        while !wire.worker.as_ref().unwrap().is_finished() {
            tokio::time::sleep(Duration::from_millis(1)).await;
        }
        let target = fixture_target(Arc::new(Mutex::new(config_db(&wire.url))), protocol);
        let sink = Arc::new(Sink::default());
        let (_tx, abort) = watch::channel(false);
        let failed = execute(
            target,
            Frozen::new(1),
            sink.clone(),
            Arc::new(Gate::default()),
            abort,
        )
        .await
        .err()
        .unwrap();
        assert_eq!(failed.code, "ANALYSIS_TRANSPORT_ERROR");
        assert_eq!(failed.remote_state, RemoteState::PossiblySent);
        assert_eq!(wire.count(), 0);
        assert_eq!(
            sink.requests
                .lock()
                .unwrap()
                .iter()
                .filter(|r| r.phase == RequestReceiptPhase::Started)
                .count(),
            3
        );
        eprintln!(
            "budget protocol={protocol} mode=5 refused-connection code={} started=3 wire=0",
            failed.code
        );

        // Total time spans both retry backoff and successive model rounds.
        for mode in [6, 7] {
            let source = Frozen::new(1);
            let steps = if mode == 6 {
                vec![Step {
                    status: 429,
                    body: "fixture rate limit".into(),
                    delay_ms: 400,
                }]
            } else {
                vec![
                    Step {
                        status: 200,
                        body: sse(protocol, vec![("r", TOOLS[1], source_call(&source))]),
                        delay_ms: 80,
                    },
                    Step {
                        status: 200,
                        body: sse(protocol, vec![("s", TOOLS[2], proposal(&source))]),
                        delay_ms: 900,
                    },
                ]
            };
            let wire = Wire::new(steps);
            let mut target = fixture_target(Arc::new(Mutex::new(config_db(&wire.url))), protocol);
            target.check_config = Arc::new(|| Ok(()));
            target.view.budget.total_timeout_ms = 600;
            let sink = Arc::new(Sink::default());
            let (_tx, abort) = watch::channel(false);
            let start = Instant::now();
            let failed = execute(
                target,
                source,
                sink.clone(),
                Arc::new(Gate::default()),
                abort,
            )
            .await
            .err()
            .unwrap();
            let elapsed = start.elapsed();
            assert_eq!(failed.code, "ANALYSIS_DEADLINE", "mode={mode}");
            assert!(
                elapsed < Duration::from_millis(1100),
                "deadline failed to preempt mode={mode}: {elapsed:?}"
            );
            assert_eq!(wire.count(), if mode == 6 { 1 } else { 2 }, "mode={mode}");
            let requests = sink.requests.lock().unwrap().clone();
            assert_eq!(
                requests
                    .iter()
                    .filter(|r| r.phase == RequestReceiptPhase::Started)
                    .count(),
                wire.count()
            );
            let before = serde_json::to_string(&requests).unwrap();
            tokio::time::sleep(Duration::from_millis(350)).await;
            assert_eq!(
                before,
                serde_json::to_string(&*sink.requests.lock().unwrap()).unwrap()
            );
            assert!(!sink
                .events
                .lock()
                .unwrap()
                .iter()
                .any(|e| e.event_type == AnalysisEventType::Completed));
            eprintln!(
                "budget protocol={protocol} mode={mode} code={} remote={:?} wire={} elapsedMs={}",
                failed.code,
                failed.remote_state,
                wire.count(),
                elapsed.as_millis()
            );
        }

        // A config callback can block the worker across the total deadline.
        // Closing the request must also close all later Started publication.
        let wire = Wire::new(vec![]);
        let mut target = fixture_target(Arc::new(Mutex::new(config_db(&wire.url))), protocol);
        target.view.budget.total_timeout_ms = 50;
        let checks = Arc::new(std::sync::atomic::AtomicUsize::new(0));
        let calls = checks.clone();
        target.check_config = Arc::new(move || {
            if calls.fetch_add(1, Ordering::SeqCst) == 2 {
                thread::sleep(Duration::from_millis(150));
            }
            Ok(())
        });
        let sink = Arc::new(Sink::default());
        let (_tx, abort) = watch::channel(false);
        let failed = execute(
            target,
            Frozen::new(1),
            sink.clone(),
            Arc::new(Gate::default()),
            abort,
        )
        .await
        .err()
        .unwrap();
        assert_eq!(failed.code, "ANALYSIS_DEADLINE");
        assert_eq!(failed.remote_state, RemoteState::NotSent);
        let before = serde_json::to_string(&*sink.requests.lock().unwrap()).unwrap();
        tokio::time::sleep(Duration::from_millis(200)).await;
        eprintln!("budget protocol={protocol} mode=8 slow-send-guard code={} checks={} wire={} receipts={}", failed.code, checks.load(Ordering::SeqCst), wire.count(), serde_json::to_string(&*sink.requests.lock().unwrap()).unwrap());
        assert_eq!(
            before,
            serde_json::to_string(&*sink.requests.lock().unwrap()).unwrap(),
            "mode=8 late Started after deadline"
        );
        assert!(sink
            .requests
            .lock()
            .unwrap()
            .iter()
            .all(|r| r.phase == RequestReceiptPhase::Prepared));
        assert_eq!(wire.count(), 0);
    }
}

#[tokio::test]
async fn too_many_bad_frames_and_invalid_tool_json_do_not_retry() {
    for body in [
        format!("{}data: [DONE]\n\n", "data: {bad\n\n".repeat(21)),
        format!(
            "data: {}\n\ndata: [DONE]\n\n",
            json!({"choices":[{"delta":{"tool_calls":[{"index":0,"id":"x","type":"function","function":{"name":TOOLS[1],"arguments":"{not JSON"}}]},"finish_reason":"tool_calls"}]})
        ),
    ] {
        let wire = Wire::new(vec![Step::ok(body)]);
        let target = fixture_target(Arc::new(Mutex::new(config_db(&wire.url))), "openai");
        let (_tx, abort) = watch::channel(false);
        assert!(execute(
            target,
            Frozen::new(1),
            Arc::new(Sink::default()),
            Arc::new(Gate::default()),
            abort
        )
        .await
        .is_err());
        assert_eq!(wire.count(), 1);
    }
}

#[tokio::test]
async fn repeated_source_pages_have_distinct_send_receipts_and_one_coverage_range() {
    let source = Frozen::new(1);
    let wire = Wire::new(vec![
        Step::ok(sse(
            "openai",
            vec![
                ("read-a", TOOLS[1], source_call(&source)),
                ("read-b", TOOLS[1], source_call(&source)),
            ],
        )),
        Step::ok(sse("openai", vec![("s", TOOLS[2], proposal(&source))])),
    ]);
    let target = fixture_target(Arc::new(Mutex::new(config_db(&wire.url))), "openai");
    let (_tx, abort) = watch::channel(false);
    let reply = execute(
        target,
        source,
        Arc::new(Sink::default()),
        Arc::new(Gate::default()),
        abort,
    )
    .await
    .unwrap();
    assert_eq!(wire.count(), 2);
    assert_eq!(reply.audit.reads.len(), 3);
    assert_eq!(reply.audit.coverage.covered_ranges.len(), 1);
    assert_eq!(reply.audit.coverage.read_file_ids.len(), 1);
    assert_eq!(
        reply.audit.reads[1].sent_bytes,
        reply.audit.reads[2].sent_bytes
    );
    assert!(reply.audit.reads[1].sent_bytes > reply.audit.reads[1].returned_bytes);
}

#[test]
fn strict_json_rejects_duplicate_names_at_every_object_level() {
    for raw in [
        r#"{"cursor":null,"cursor":"other","limit":1}"#,
        r#"{"nested":[{"approved":false,"approved":true}]}"#,
        r#"{"x":1} trailing"#,
    ] {
        assert!(serde_json::from_str::<StrictJson>(raw).is_err());
    }
    let parsed = serde_json::from_str::<StrictJson>(r#"{"cursor":null,"limit":1}"#)
        .ok()
        .unwrap()
        .0;
    assert!(validate_json(&tool_defs()[0].schema, &parsed).is_ok());
}

#[tokio::test]
async fn read_batch_recovers_bad_call_and_sends_all_400_lines_in_both_protocols() {
    for protocol in ["openai", "anthropic"] {
        let mut source = Frozen::new(1);
        let first_two = source.files[0].1.clone();
        let text = first_two + &"    observable_product_line();\n".repeat(1910);
        let meta = &mut source.files[0].0;
        meta.source_hash = bytes_hash(text.as_bytes());
        meta.line_count = text.split_inclusive('\n').count() as u32;
        source.files[0].1 = text;
        let file = source.file().file_id.clone();
        let wire = Wire::new(vec![
            Step::ok(sse(
                protocol,
                vec![
                    (
                        "wrong",
                        TOOLS[1],
                        json!({"fileId":file,"startLine":"not-integer","endLine":2}),
                    ),
                    (
                        "four-hundred",
                        TOOLS[1],
                        json!({"fileId":file,"startLine":1,"endLine":400}),
                    ),
                    (
                        "tail",
                        TOOLS[1],
                        json!({"fileId":file,"startLine":source.file().line_count,"endLine":u32::MAX}),
                    ),
                    (
                        "eof",
                        TOOLS[1],
                        json!({"fileId":file,"startLine":u32::MAX,"endLine":u32::MAX}),
                    ),
                ],
            )),
            Step::ok(sse(
                protocol,
                vec![("proposal", TOOLS[2], proposal(&source))],
            )),
        ]);
        let target = fixture_target(Arc::new(Mutex::new(config_db(&wire.url))), protocol);
        let (_tx, abort) = watch::channel(false);
        let sink = Arc::new(Sink::default());
        let result = execute(
            target,
            source,
            sink.clone(),
            Arc::new(Gate::default()),
            abort,
        )
        .await
        .unwrap();
        assert_eq!(wire.count(), 2);
        let reads = &result.audit.reads;
        assert_eq!(reads.len(), 3);
        assert_eq!(reads[1].tool_call_id, "round1:four-hundred");
        assert_eq!(reads[1].end_line, Some(400));
        assert!(reads[1].sent_bytes > 0);
        assert!(!reads[1].truncated);
        assert_eq!(reads[2].tool_call_id, "round1:tail");
        assert!(reads[2].sent_bytes > 0 && !reads[2].truncated);
        let body = wire.bodies.lock().unwrap()[1].to_string();
        assert!(body.contains("ANALYSIS_TOOL_ARGUMENTS"));
        assert!(body.contains("totalLines") && body.contains("nextStartLine"));
    }
}
