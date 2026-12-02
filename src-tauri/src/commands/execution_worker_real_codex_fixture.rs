//! Windows test host's deterministic Responses peer; no product authority.
use base64::{engine::general_purpose::STANDARD, Engine};
use serde_json::{json, Value};
use sha2::{Digest, Sha256};
use std::{
    fs::{self, OpenOptions},
    io::{ErrorKind, Read, Write},
    net::{TcpListener, TcpStream},
    path::{Path, PathBuf},
    sync::{
        atomic::{AtomicBool, Ordering},
        Arc, Mutex,
    },
    thread::{self, JoinHandle},
    time::{Duration, Instant},
};

pub(super) const TOOLS: [&str; 3] = [
    "artifact_publication_list",
    "artifact_publication_detail",
    "artifact_publication_read",
];
const MAX_BYTES: usize = 128;
const CHUNK: usize = 5;
const MAX_TURNS: usize = 3 + MAX_BYTES.div_ceil(CHUNK);
const MAX_HEADER: usize = 16 * 1024;
const MAX_BODY: usize = 256 * 1024;
const DEADLINE: Duration = Duration::from_secs(50);
const IO_DEADLINE: Duration = Duration::from_secs(5);
const MCP_NAMESPACE: &str = "mcp__nestcraft_consumer";

fn need(ok: bool, label: &'static str) -> Result<(), &'static str> {
    if ok {
        Ok(())
    } else {
        Err(label)
    }
}
fn text<'a>(v: &'a Value, key: &str) -> Result<&'a str, &'static str> {
    v[key]
        .as_str()
        .filter(|s| !s.is_empty())
        .ok_or("WH6_EXPECTED_STRING")
}
fn hash(v: &[u8]) -> String {
    format!("sha256:{:x}", Sha256::digest(v))
}

pub(super) fn sha256_file(path: &Path) -> std::io::Result<String> {
    let mut digest = Sha256::new();
    let mut f = fs::File::open(path)?;
    let mut buf = [0; 64 * 1024];
    loop {
        let n = f.read(&mut buf)?;
        if n == 0 {
            return Ok(format!("{:x}", digest.finalize()));
        }
        digest.update(&buf[..n]);
    }
}

pub(super) fn verify_cli_events(path: &Path, proof: &Value) -> Result<usize, String> {
    let mut bytes = String::new();
    fs::File::open(path)
        .and_then(|f| f.take(512 * 1024 + 1).read_to_string(&mut bytes))
        .map_err(|_| "WH6_CLI_LOG_UNREADABLE")?;
    need(bytes.len() <= 512 * 1024, "WH6_CLI_LOG_LIMIT")?;
    let mut expected = proof["requests"]
        .as_array()
        .unwrap()
        .iter()
        .filter(|t| t["final"] != true);
    let mut finished = false;
    let mut count = 0;
    for line in bytes.lines() {
        let event: Value = serde_json::from_str(line).map_err(|_| "WH6_CLI_LOG_NOT_JSONL")?;
        let item = &event["item"];
        need(
            !matches!(event["type"].as_str(), Some("error" | "turn.failed")),
            "WH6_CLI_TURN_ERROR",
        )?;
        need(
            !matches!(
                item["type"].as_str(),
                Some("command_execution" | "web_search" | "file_change")
            ),
            "WH6_FORBIDDEN_CLI_ACTION",
        )?;
        if event["type"] == "turn.completed" {
            finished = true;
        }
        if event["type"] != "item.completed" || item["type"] != "mcp_tool_call" {
            continue;
        }
        let call = expected.next().ok_or("WH6_EXTRA_CLI_MCP_CALL")?;
        need(
            !finished
                && item["server"] == "nestcraft_consumer"
                && item["tool"] == call["name"]
                && item["status"] == "completed"
                && item.get("error") == Some(&Value::Null)
                && item["result"]["content"].is_array()
                && item["arguments"]["offset"] == call["offset"]
                && item["arguments"]["length"] == call["length"],
            "WH6_CLI_MCP_EVENT_MISMATCH",
        )?;
        count += 1;
    }
    need(
        finished && expected.next().is_none(),
        "WH6_CLI_EVENTS_INCOMPLETE",
    )?;
    Ok(count)
}

#[derive(Default)]
struct State {
    root: Option<PathBuf>,
    armed: Option<Instant>,
    identity: Option<Value>,
    entry: Option<Value>,
    manifest_hash: Option<String>,
    turns: Vec<Value>,
    bytes: Vec<u8>,
    last_call: Option<String>,
    complete: bool,
    error: Option<&'static str>,
}

impl State {
    fn checked_catalog<'a>(&self, body: &'a Value) -> Result<[&'a Value; 3], &'static str> {
        let tools = body["tools"].as_array().ok_or("WH6_NO_TOOL_SCHEMA")?;
        let mut namespaces = tools
            .iter()
            .filter(|t| t["name"].as_str().is_some_and(|s| s.starts_with("mcp__")));
        let namespace = namespaces.next().ok_or("WH6_NO_MCP_NAMESPACE")?;
        need(
            namespace["type"] == "namespace"
                && namespace["name"] == MCP_NAMESPACE
                && namespaces.next().is_none(),
            "WH6_UNEXPECTED_MCP_NAMESPACE",
        )?;
        let mcp = namespace["tools"]
            .as_array()
            .ok_or("WH6_NO_MCP_NAMESPACE_TOOLS")?;
        need(mcp.len() == TOOLS.len(), "WH6_NOT_EXACTLY_THREE_MCP_TOOLS")?;
        let mut found = [&Value::Null; 3];
        for (i, tool) in TOOLS.iter().enumerate() {
            found[i] = mcp
                .iter()
                .find(|t| t["type"] == "function" && t["name"] == *tool)
                .ok_or("WH6_UNEXPECTED_MCP_CATALOG")?;
            need(
                found[i]["parameters"]["type"] == "object",
                "WH6_EXPECTED_OBJECT_SCHEMA",
            )?;
        }
        Ok(found)
    }

    fn answer(&mut self, body: &Value) -> Result<String, &'static str> {
        need(
            self.root.is_some() && self.error.is_none() && !self.complete,
            "WH6_OUT_OF_ORDER_REQUEST",
        )?;
        let seq = self.turns.len();
        need(
            seq < MAX_TURNS && body["model"] == "fixture" && body["stream"] == true,
            "WH6_UNEXPECTED_MODEL_REQUEST",
        )?;
        let catalog = self.checked_catalog(body)?;
        let input = body["input"].as_array().ok_or("WH6_NO_INPUT")?;
        let outputs: Vec<_> = input
            .iter()
            .filter(|item| item["type"] == "function_call_output")
            .collect();
        let mut args = json!({});
        let mut complete = false;
        let index = match seq {
            0 => {
                need(outputs.is_empty(), "WH6_PRESEEDED_OUTPUT")?;
                0
            }
            1 => {
                let page = tool_output(&outputs, self.last_call.as_deref().unwrap())?;
                let items = page["items"].as_array().ok_or("WH6_LIST_ITEMS")?;
                need(
                    items.len() == 1 && page.get("nextCursor") == Some(&Value::Null),
                    "WH6_LIST_NOT_SINGLE_FROZEN_ITEM",
                )?;
                let row = &items[0];
                need(
                    row["producerFeatureId"] == "FEAT-001"
                        && row["producerStoryId"] == "STORY-001"
                        && row["artifactKey"] == "report.final"
                        && row["status"] == "historical"
                        && row["archiveIntegrity"] == "verified",
                    "WH6_LIST_NOT_VERIFIED_HISTORICAL_PRODUCER",
                )?;
                args = json!({"publicationId":text(row,"publicationId")?,
                    "expectedPublicationHash":text(row,"publicationHash")?, "expectedRevision":text(row,"revisionId")?});
                self.identity = Some(args.clone());
                1
            }
            _ => {
                let value = tool_output(&outputs, self.last_call.as_deref().unwrap())?;
                let identity = self.identity.as_ref().unwrap();
                if seq == 2 {
                    let summary = &value["summary"];
                    require_identity(summary, identity)?;
                    let entries = value["entries"].as_array().ok_or("WH6_DETAIL_ENTRIES")?;
                    need(
                        value["readAllowed"] == true
                            && entries.len() == 1
                            && value.get("nextCursor") == Some(&Value::Null),
                        "WH6_NOT_EXACTLY_ONE_EXPORTED_FILE",
                    )?;
                    let entry = &entries[0];
                    need(
                        entry["relativeUri"] == "outputs/report.txt"
                            && entry["role"] == "artifact"
                            && entry["bytes"]
                                .as_u64()
                                .is_some_and(|n| n > CHUNK as u64 && n <= MAX_BYTES as u64),
                        "WH6_UNEXPECTED_ARCHIVE_ENTRY",
                    )?;
                    text(entry, "fileId")?;
                    text(entry, "sha256")?;
                    self.entry = Some(entry.clone());
                } else {
                    let entry = self.entry.as_ref().unwrap();
                    require_identity(&value, identity)?;
                    need(
                        value["fileId"] == entry["fileId"]
                            && value["fileSha256"] == entry["sha256"]
                            && value["fileBytes"] == entry["bytes"]
                            && value["offset"] == self.bytes.len(),
                        "WH6_CHUNK_IDENTITY_OR_OFFSET",
                    )?;
                    let manifest_hash = text(&value, "archiveManifestHash")?;
                    if let Some(previous) = &self.manifest_hash {
                        need(previous == manifest_hash, "WH6_MANIFEST_HASH_CHANGED")?;
                    } else {
                        self.manifest_hash = Some(manifest_hash.into());
                    }
                    let content = value["content"].as_str().ok_or("WH6_MISSING_CONTENT")?;
                    let chunk = match value["encoding"].as_str() {
                        Some("utf8") => content.as_bytes().to_vec(),
                        Some("base64") => STANDARD.decode(content).map_err(|_| "WH6_BAD_BASE64")?,
                        _ => return Err("WH6_BAD_ENCODING"),
                    };
                    need(
                        !chunk.is_empty() && chunk.len() <= CHUNK,
                        "WH6_CHUNK_LENGTH",
                    )?;
                    self.bytes.extend(chunk);
                    let total = entry["bytes"].as_u64().unwrap() as usize;
                    need(self.bytes.len() <= total, "WH6_CHUNK_OVERRUN")?;
                    complete = self.bytes.len() == total;
                    if complete {
                        need(
                            value.get("nextOffset") == Some(&Value::Null)
                                && entry["sha256"] == hash(&self.bytes),
                            "WH6_EOF_OR_HASH",
                        )?;
                    } else {
                        need(
                            value["nextOffset"] == self.bytes.len(),
                            "WH6_NONCONTIGUOUS_CURSOR",
                        )?;
                    }
                }
                args = identity.clone();
                args["fileId"] = self.entry.as_ref().unwrap()["fileId"].clone();
                args["offset"] = json!(self.bytes.len());
                args["length"] = json!(CHUNK);
                2
            }
        };
        let response_id = format!("resp_wh6_{}", seq + 1);
        if complete {
            let output = self.root.as_ref().unwrap().join("consumed-output.txt");
            // Input to the existing host assertion comes exclusively from
            // Responses function_call_output. No archive or install is opened by the peer.
            OpenOptions::new()
                .create_new(true)
                .write(true)
                .open(output)
                .and_then(|mut f| f.write_all(&self.bytes))
                .map_err(|_| "WH6_CAPTURE_WRITE_FAILED")?;
            self.turns
                .push(json!({"response":response_id,"final":true}));
            return Ok(sse(
                &response_id,
                json!({"id":"msg_wh6","type":"message","role":"assistant","status":"completed",
                "content":[{"type":"output_text","text":"Local fixture finished.","annotations":[]}]}),
            ));
        }
        check_schema(catalog[index], &args)?;
        let name = text(catalog[index], "name")?;
        let call_id = format!("call_wh6_{}", seq + 1);
        let item = json!({"id":format!("fc_wh6_{}",seq+1),"type":"function_call","status":"completed",
            "call_id":call_id,"namespace":MCP_NAMESPACE,"name":name,"arguments":args.to_string()});
        self.turns.push(
            json!({"response":response_id,"callId":call_id,"namespace":MCP_NAMESPACE,"name":name,
            "offset":args.get("offset"),"length":args.get("length")}),
        );
        self.last_call = Some(call_id);
        Ok(sse(&response_id, item))
    }
}

fn require_identity(v: &Value, id: &Value) -> Result<(), &'static str> {
    need(
        v["publicationId"] == id["publicationId"]
            && v["publicationHash"] == id["expectedPublicationHash"]
            && v["revisionId"] == id["expectedRevision"],
        "WH6_PUBLICATION_IDENTITY_CHANGED",
    )
}

fn tool_output(outputs: &[&Value], call: &str) -> Result<Value, &'static str> {
    let last = outputs.last().ok_or("WH6_MISSING_FUNCTION_OUTPUT")?;
    need(
        last["call_id"] == call && outputs.iter().filter(|v| v["call_id"] == call).count() == 1,
        "WH6_OUT_OF_ORDER_FUNCTION_OUTPUT",
    )?;
    let wire = &last["output"];
    let decoded;
    let result = if let Some(s) = wire.as_str() {
        decoded = serde_json::from_str::<Value>(s).map_err(|_| "WH6_MCP_OUTPUT_NOT_JSON")?;
        &decoded
    } else {
        wire
    };
    // Codex may wrap an MCP content array as Responses input_text parts,
    // or serialize the MCP CallToolResult into a single Responses string.
    let item = if let Some(parts) = result.as_array() {
        match parts.as_slice() {
            [payload] => payload,
            [meta, payload]
                if meta["type"] == "input_text"
                    && meta["text"]
                        .as_str()
                        .is_some_and(|s| s.starts_with("Wall time: ") && s.len() < 100) =>
            {
                payload
            }
            _ => return Err("WH6_MCP_CONTENT_COUNT"),
        }
    } else if let Some(parts) = result["content"].as_array() {
        need(
            result["isError"] != true && parts.len() == 1,
            "WH6_MCP_TOOL_ERROR",
        )?;
        &parts[0]
    } else {
        return Err("WH6_UNKNOWN_MCP_OUTPUT_SHAPE");
    };
    need(
        item["type"] == "text" || item["type"] == "input_text",
        "WH6_MCP_OUTPUT_NOT_TEXT",
    )?;
    let text = text(item, "text")?;
    let parsed: Value = serde_json::from_str(text).map_err(|_| "WH6_MCP_CONTENT_NOT_JSON")?;
    if parsed.get("content").is_some_and(Value::is_array) {
        let inner = parsed["content"].as_array().unwrap();
        need(
            parsed["isError"] != true && inner.len() == 1 && inner[0]["type"] == "text",
            "WH6_MCP_NESTED_TOOL_ERROR",
        )?;
        serde_json::from_str(inner[0]["text"].as_str().ok_or("WH6_MCP_NESTED_NO_TEXT")?)
            .map_err(|_| "WH6_MCP_CONTENT_NOT_JSON")
    } else if parsed["type"] == "text" {
        serde_json::from_str(self::text(&parsed, "text")?).map_err(|_| "WH6_MCP_CONTENT_NOT_JSON")
    } else {
        Ok(parsed)
    }
}

fn check_schema(tool: &Value, args: &Value) -> Result<(), &'static str> {
    let params = &tool["parameters"];
    let args = args.as_object().unwrap();
    let properties = params["properties"]
        .as_object()
        .ok_or("WH6_NO_SCHEMA_PROPERTIES")?;
    if let Some(required) = params["required"].as_array() {
        need(
            required
                .iter()
                .all(|v| v.as_str().is_some_and(|k| args.contains_key(k))),
            "WH6_MISSING_SCHEMA_ARGUMENT",
        )?;
    }
    for (key, arg) in args {
        let def = properties.get(key).ok_or("WH6_ARGUMENT_NOT_IN_SCHEMA")?;
        let kind = if arg.is_string() {
            "string"
        } else if arg.is_u64() {
            "integer"
        } else {
            return Err("WH6_BAD_ARGUMENT_TYPE");
        };
        need(
            def["type"] == kind
                || def["type"]
                    .as_array()
                    .is_some_and(|a| a.iter().any(|v| v == kind)),
            "WH6_SCHEMA_ARGUMENT_TYPE_CHANGED",
        )?;
        if let Some(n) = arg.as_u64() {
            need(
                def["minimum"].as_u64().is_none_or(|m| n >= m)
                    && def["maximum"].as_u64().is_none_or(|m| n <= m),
                "WH6_SCHEMA_ARGUMENT_BOUNDS_CHANGED",
            )?;
        }
    }
    Ok(())
}

fn sse(id: &str, item: Value) -> String {
    let mut events = String::new();
    for value in [
        json!({"type":"response.created","response":{"id":id,"status":"in_progress","output":[]}}),
        json!({"type":"response.output_item.added","output_index":0,"item":item}),
        json!({"type":"response.output_item.done","output_index":0,"item":item}),
        json!({"type":"response.completed","response":{"id":id,"status":"completed","output":[item],
            "usage":{"input_tokens":1,"input_tokens_details":{"cached_tokens":0},"output_tokens":1,
                "output_tokens_details":{"reasoning_tokens":0},"total_tokens":2}}}),
    ] {
        events.push_str(&format!(
            "event: {}\ndata: {value}\n\n",
            value["type"].as_str().unwrap()
        ));
    }
    events
}

pub(super) struct Peer {
    port: u16,
    state: Arc<Mutex<State>>,
    stop: Arc<AtomicBool>,
    thread: Option<JoinHandle<()>>,
}
impl Peer {
    pub(super) fn start() -> Self {
        let listener = TcpListener::bind((std::net::Ipv4Addr::LOCALHOST, 0)).unwrap();
        listener.set_nonblocking(true).unwrap();
        let port = listener.local_addr().unwrap().port();
        let state = Arc::new(Mutex::new(State::default()));
        let stop = Arc::new(AtomicBool::new(false));
        let shared = Arc::clone(&state);
        let ending = Arc::clone(&stop);
        let thread = thread::spawn(move || {
            while !ending.load(Ordering::Acquire) {
                match listener.accept() {
                    Ok((mut stream, addr)) if addr.ip().is_loopback() => {
                        let response = request(&mut stream)
                            .and_then(|body| shared.lock().unwrap().answer(&body));
                        match response {
                            Ok(body) => {
                                let final_item = shared
                                    .lock()
                                    .unwrap()
                                    .turns
                                    .last()
                                    .is_some_and(|v| v["final"] == true);
                                let written =
                                    reply(&mut stream, "200 OK", "text/event-stream", &body);
                                let mut state = shared.lock().unwrap();
                                if written.is_err() {
                                    state.error = Some("WH6_SSE_WRITE_FAILED");
                                } else if final_item {
                                    state.complete = true;
                                }
                            }
                            Err(label) => {
                                eprintln!("WH6_LOOPBACK_FAILURE {label}");
                                shared.lock().unwrap().error.get_or_insert(label);
                                let _ = reply(&mut stream, "400 Bad Request", "text/plain", label);
                            }
                        }
                    }
                    Ok(_) => {}
                    Err(e) if e.kind() == ErrorKind::WouldBlock => {
                        thread::sleep(Duration::from_millis(10))
                    }
                    Err(_) => {
                        shared.lock().unwrap().error = Some("WH6_ACCEPT_FAILED");
                        break;
                    }
                }
            }
        });
        Self {
            port,
            state,
            stop,
            thread: Some(thread),
        }
    }
    pub(super) fn endpoint(&self) -> String {
        format!("http://127.0.0.1:{}/v1", self.port)
    }
    pub(super) fn arm(&self, root: &Path) {
        let mut state = self.state.lock().unwrap();
        assert!(state.root.replace(root.to_path_buf()).is_none());
        state.armed = Some(Instant::now());
    }
    pub(super) fn expired(&self) -> bool {
        let state = self.state.lock().unwrap();
        state.armed.is_some_and(|t| t.elapsed() >= DEADLINE)
    }
    pub(super) fn proof(&self) -> Result<Value, String> {
        let state = self.state.lock().unwrap();
        if !state.complete || state.error.is_some() {
            return Err(format!(
                "{} (completed {} request turns)",
                state.error.unwrap_or("WH6_SEQUENCE_INCOMPLETE"),
                state.turns.len()
            ));
        }
        Ok(
            json!({"requests":state.turns,"identity":state.identity,"fileId":state.entry.as_ref().unwrap()["fileId"],
            "archiveManifestHash":state.manifest_hash,"fileBytes":state.bytes.len(),"fileSha256":hash(&state.bytes)}),
        )
    }
}
impl Drop for Peer {
    fn drop(&mut self) {
        self.stop.store(true, Ordering::Release);
        self.thread.take().unwrap().join().unwrap();
    }
}

fn request(stream: &mut TcpStream) -> Result<Value, &'static str> {
    let start = Instant::now();
    let mut wire = Vec::new();
    let (offset, length) = loop {
        if let Some(end) = wire.windows(4).position(|w| w == b"\r\n\r\n") {
            need(end <= MAX_HEADER, "WH6_HTTP_HEADER_LIMIT")?;
            let header = std::str::from_utf8(&wire[..end]).map_err(|_| "WH6_HTTP_HEADER_UTF8")?;
            let mut lines = header.split("\r\n");
            need(
                lines.next() == Some("POST /v1/responses HTTP/1.1"),
                "WH6_HTTP_ROUTE",
            )?;
            let mut length = None;
            for line in lines {
                let (key, value) = line.split_once(':').ok_or("WH6_HTTP_HEADER")?;
                need(
                    !key.eq_ignore_ascii_case("transfer-encoding"),
                    "WH6_HTTP_TRANSFER_ENCODING",
                )?;
                if key.eq_ignore_ascii_case("content-length") {
                    need(length.is_none(), "WH6_HTTP_DUPLICATE_LENGTH")?;
                    length = Some(
                        value
                            .trim()
                            .parse::<usize>()
                            .map_err(|_| "WH6_HTTP_LENGTH")?,
                    );
                }
            }
            let length = length.ok_or("WH6_HTTP_MISSING_LENGTH")?;
            need(length > 0 && length <= MAX_BODY, "WH6_HTTP_BODY_LIMIT")?;
            break (end + 4, length);
        }
        need(wire.len() <= MAX_HEADER, "WH6_HTTP_HEADER_LIMIT")?;
        read_more(stream, &mut wire, start)?;
    };
    while wire.len() < offset + length {
        read_more(stream, &mut wire, start)?;
    }
    need(wire.len() == offset + length, "WH6_HTTP_EXTRA_BYTES")?;
    serde_json::from_slice(&wire[offset..]).map_err(|_| "WH6_HTTP_JSON")
}
fn read_more(
    stream: &mut TcpStream,
    wire: &mut Vec<u8>,
    start: Instant,
) -> Result<(), &'static str> {
    let remaining = IO_DEADLINE.saturating_sub(start.elapsed());
    need(!remaining.is_zero(), "WH6_HTTP_READ_TIMEOUT")?;
    stream
        .set_read_timeout(Some(remaining))
        .map_err(|_| "WH6_HTTP_TIMEOUT_CONFIG")?;
    let mut scratch = [0; 4096];
    let n = stream.read(&mut scratch).map_err(|_| "WH6_HTTP_READ")?;
    need(n > 0, "WH6_HTTP_UNEXPECTED_EOF")?;
    wire.extend_from_slice(&scratch[..n]);
    Ok(())
}
fn reply(stream: &mut TcpStream, status: &str, kind: &str, body: &str) -> std::io::Result<()> {
    stream.set_write_timeout(Some(IO_DEADLINE))?;
    write!(stream, "HTTP/1.1 {status}\r\nContent-Type: {kind}\r\nContent-Length: {}\r\nConnection: close\r\nCache-Control: no-cache\r\n\r\n{body}", body.len())?;
    stream.flush()
}
