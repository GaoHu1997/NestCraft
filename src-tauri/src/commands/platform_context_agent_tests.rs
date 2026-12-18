//! CR-071：隔离数据库与本地模型端点集成测试。不读取真实配置／凭据。
use super::*;
use crate::commands::platform_context as memory;
use rusqlite::{params, Connection};
use std::sync::{
    atomic::{AtomicBool, Ordering},
    Arc, Mutex,
};

/// CR-086：平台工具定义统一为 PlatformTool；集成测试沿用上下文工具目录。
fn platform_defs() -> Vec<PlatformTool> {
    memory::tool_defs()
        .into_iter()
        .map(PlatformTool::from)
        .collect()
}

struct Reply {
    status: u16,
    parts: Vec<(String, u64)>,
}
struct MockModel {
    base: String,
    requests: Arc<Mutex<Vec<Value>>>,
    stop: Arc<AtomicBool>,
    worker: Option<std::thread::JoinHandle<()>>,
}
impl MockModel {
    fn new(handler: impl Fn(&Value, usize) -> Reply + Send + 'static) -> Self {
        use std::io::{Read, Write};
        let listener = std::net::TcpListener::bind("127.0.0.1:0").unwrap();
        let base = format!("http://{}", listener.local_addr().unwrap());
        listener.set_nonblocking(true).unwrap();
        let requests: Arc<Mutex<Vec<Value>>> = Default::default();
        let received = requests.clone();
        let stop = Arc::new(AtomicBool::new(false));
        let closed = stop.clone();
        let worker = std::thread::spawn(move || {
            while !closed.load(Ordering::Acquire) {
                let (mut socket, _) = match listener.accept() {
                    Ok(s) => s,
                    Err(e) if e.kind() == std::io::ErrorKind::WouldBlock => {
                        std::thread::sleep(std::time::Duration::from_millis(5));
                        continue;
                    }
                    Err(_) => break,
                };
                socket.set_nonblocking(false).unwrap();
                socket
                    .set_read_timeout(Some(std::time::Duration::from_secs(2)))
                    .unwrap();
                let mut head = Vec::new();
                let mut byte = [0u8; 1];
                while !head.ends_with(b"\r\n\r\n") && head.len() < 32768 {
                    if socket.read_exact(&mut byte).is_err() {
                        break;
                    }
                    head.push(byte[0]);
                }
                let head = String::from_utf8_lossy(&head).to_lowercase();
                let length = head
                    .split("content-length:")
                    .nth(1)
                    .and_then(|s| s.split_whitespace().next())
                    .and_then(|s| s.parse::<usize>().ok())
                    .unwrap_or(0);
                if length > 2 * 1024 * 1024 {
                    break;
                }
                let mut bytes = vec![0; length];
                if socket.read_exact(&mut bytes).is_err() {
                    continue;
                }
                let Ok(body) = serde_json::from_slice::<Value>(&bytes) else {
                    continue;
                };
                let index = {
                    let mut list = received.lock().unwrap();
                    let n = list.len();
                    list.push(body.clone());
                    n
                };
                let reply = handler(&body, index);
                let length: usize = reply.parts.iter().map(|p| p.0.len()).sum();
                let _=write!(socket,"HTTP/1.1 {} response\r\nContent-Type: text/event-stream\r\nContent-Length: {}\r\nConnection: close\r\n\r\n",reply.status,length);
                for (text, delay) in reply.parts {
                    if delay > 0 {
                        std::thread::sleep(std::time::Duration::from_millis(delay));
                    }
                    if socket.write_all(text.as_bytes()).is_err() {
                        break;
                    }
                    let _ = socket.flush();
                }
            }
        });
        Self {
            base,
            requests,
            stop,
            worker: Some(worker),
        }
    }
    fn turn(&self, protocol: &str) -> PlatformTurn {
        PlatformTurn {
            session_id: "s".into(),
            project_id: None,
            protocol: protocol.into(),
            base_url: platform_chat_url(&self.base, protocol).unwrap(),
            api_key: "test-only-key".into(),
            model_id: "m".into(),
            effort: None,
            efforts: EffortMap::new(),
            extra_headers: vec![],
            client_identity: None,
        }
    }
}
impl Drop for MockModel {
    fn drop(&mut self) {
        self.stop.store(true, Ordering::Release);
        if let Some(worker) = self.worker.take() {
            worker.join().unwrap();
        }
    }
}

fn frame(value: Value) -> String {
    format!("data: {value}\n\n")
}
fn text_stream(protocol: &str, text: &str, complete: bool) -> String {
    if protocol == "anthropic" {
        frame(
            json!({"type":"message_start","message":{"usage":{"input_tokens":9,"cache_read_input_tokens":1}}}),
        ) + &frame(
            json!({"type":"content_block_delta","index":0,"delta":{"type":"text_delta","text":text}}),
        ) + &frame(
            json!({"type":"message_delta","delta":{"stop_reason":"end_turn"},"usage":{"output_tokens":3}}),
        ) + if complete {
            "data: {\"type\":\"message_stop\"}\n\n"
        } else {
            ""
        }
    } else {
        frame(
            json!({"choices":[{"delta":{"content":text},"finish_reason":"stop"}],"usage":{"prompt_tokens":9,"completion_tokens":3,"prompt_tokens_details":{"cached_tokens":1}}}),
        ) + if complete { "data: [DONE]\n\n" } else { "" }
    }
}
fn response(body: String) -> Reply {
    Reply {
        status: 200,
        parts: vec![(body, 0)],
    }
}
fn tool_stream(protocol: &str, id: &str, name: &str, args: &Value) -> String {
    let raw = args.to_string();
    let mut at = raw.len() / 2;
    while !raw.is_char_boundary(at) {
        at -= 1;
    }
    let (first, last) = raw.split_at(at);
    if protocol == "anthropic" {
        frame(
            json!({"type":"message_start","message":{"usage":{"input_tokens":9,"cache_read_input_tokens":1}}}),
        ) + &frame(
            json!({"type":"content_block_start","index":0,"content_block":{"type":"tool_use","id":id,"name":name,"input":{}}}),
        ) + &frame(
            json!({"type":"content_block_delta","index":0,"delta":{"type":"input_json_delta","partial_json":first}}),
        ) + &frame(
            json!({"type":"content_block_delta","index":0,"delta":{"type":"input_json_delta","partial_json":last}}),
        ) + &frame(
            json!({"type":"message_delta","delta":{"stop_reason":"tool_use"},"usage":{"output_tokens":3}}),
        ) + "data: {\"type\":\"message_stop\"}\n\n"
    } else {
        frame(
            json!({"choices":[{"delta":{"tool_calls":[{"index":0,"id":id,"function":{"name":name,"arguments":first}}]}}]}),
        ) + &frame(
            json!({"choices":[{"delta":{"tool_calls":[{"index":0,"function":{"arguments":last}}]},"finish_reason":"tool_calls"}],
            "usage":{"prompt_tokens":9,"completion_tokens":3,"prompt_tokens_details":{"cached_tokens":1}}}),
        ) + "data: [DONE]\n\n"
    }
}
fn summary_text() -> String {
    json!({"goal":"继续修复","constraints":["不要删原文"],"decisions":[],"progress":["已核对"],"evidence":["a0测试失败"],"unresolved":["未验收"]}).to_string()
}

fn fixture(turns: usize, window: i64) -> (Connection, crate::models::SessionMeta) {
    fixture_on(Connection::open_in_memory().unwrap(), turns, window)
}
fn fixture_on(
    c: Connection,
    turns: usize,
    window: i64,
) -> (Connection, crate::models::SessionMeta) {
    c.execute_batch("PRAGMA foreign_keys=ON;
        CREATE TABLE session(id TEXT PRIMARY KEY,permissionMode TEXT DEFAULT 'full',projectId TEXT,featureId TEXT,featureSourceHash TEXT,sessionRole TEXT NOT NULL DEFAULT 'ordinary',runner TEXT,updatedAt INTEGER);
        CREATE TABLE message(id TEXT PRIMARY KEY,sessionId TEXT NOT NULL REFERENCES session(id) ON DELETE CASCADE,role TEXT,content TEXT,metaJson TEXT,refsJson TEXT,createdAt INTEGER);
        CREATE TABLE project(id TEXT PRIMARY KEY,rootUri TEXT);
        CREATE TABLE knowledge_library(id TEXT PRIMARY KEY,sourceRef TEXT,revision INTEGER,enabled INTEGER);
        CREATE TABLE project_library_grant(projectId TEXT,libraryId TEXT,revision INTEGER,readAllowed INTEGER);
        CREATE TABLE capability(id TEXT,kind TEXT,name TEXT,enabled INTEGER,sourceRef TEXT);
        CREATE TABLE model(providerId TEXT,modelId TEXT,contextWindow INTEGER,maxTokens INTEGER);
        CREATE TABLE setting_default(scope TEXT,key TEXT,value TEXT,updatedAt INTEGER,PRIMARY KEY(scope,key));
        INSERT INTO setting_default(scope,key,value,updatedAt) VALUES('global','aiTools.enabled','1',1);
        INSERT INTO session(id,runner,updatedAt) VALUES('s','platform',1),('foreign','platform',1);").unwrap();
    c.execute("INSERT INTO model VALUES('p','m',?1,8192)", [window])
        .unwrap();
    memory::migrate(&c).unwrap();
    for i in 0..turns {
        for (role, text, prefix) in [
            (
                "user",
                format!("不要删原文。未验收。{}", "history data ".repeat(100)),
                "u",
            ),
            (
                "assistant",
                format!("测试失败，待修复。{}", "evidence ".repeat(100)),
                "a",
            ),
        ] {
            c.execute(
                "INSERT INTO message(id,sessionId,role,content,createdAt) VALUES(?1,'s',?2,?3,1)",
                params![format!("{prefix}{i}"), role, text],
            )
            .unwrap();
        }
    }
    let s=serde_json::from_value(json!({"id":"s","projectId":null,"serverId":null,"title":"t","cliId":null,"providerId":"p","modelId":"m",
        "effort":null,"draft":"draft","unread":null,"createdAt":1,"updatedAt":1,"messageCount":turns*2,"runner":"platform"})).unwrap();
    (c, s)
}

#[path = "platform_receipt_tests.rs"]
mod receipt_tests;

#[test]
fn managed_history_replays_prior_turn_after_real_stats_merge() {
    let (conn, session) = fixture(0, 32768);
    let prior = SendPayload {
        content: "trusted previous question".into(),
        ..payload()
    };
    let mut turn = context_runtime::Prepared::load_managed(&conn, session.clone(), &prior).unwrap();
    let (_abort_tx, abort) = tokio::sync::watch::channel(false);
    turn.accept(&conn, &prior, &abort).unwrap();

    let mut stats = crate::commands::chat::stats::TurnStats::new(&session.id, &turn.user_id);
    stats
        .closed_steps
        .push(crate::commands::chat::stats::ClosedStep {
            event_type: "step/end".into(),
            session_id: session.id.clone(),
            turn_id: turn.user_id.clone(),
            step_id: "step-1".into(),
            outcome: "completed".into(),
            timing: None,
            usage: None,
        });
    crate::commands::chat::stats::save_turn(&conn, &stats, false).unwrap();
    let meta = || -> Value {
        let raw: String = conn
            .query_row(
                "SELECT metaJson FROM message WHERE id=?1",
                [&turn.user_id],
                |row| row.get(0),
            )
            .unwrap();
        serde_json::from_str(&raw).unwrap()
    };
    assert_eq!(meta()["platformInputOrigin"], "managed-consumer-v2");
    assert_eq!(meta()["sessionStats"]["complete"], false);
    assert!(
        context_runtime::Prepared::load_managed(&conn, session.clone(), &payload())
            .unwrap()
            .history
            .is_empty()
    );

    let mut outcome = StreamOutcome::default();
    outcome.push_text("trusted previous answer");
    outcome.session_stats = Some(stats);
    let transcript = vec![
        ChatMsg::User(prior.content.clone()),
        ChatMsg::Assistant {
            text: outcome.assistant_text.clone(),
            tool_calls: vec![],
            raw_blocks: vec![],
        },
    ];
    turn.persist(&conn, &outcome, &transcript).unwrap();
    assert_eq!(meta()["sessionStats"]["complete"], true);
    assert_eq!(
        meta()["sessionStats"]["closedSteps"]
            .as_array()
            .unwrap()
            .len(),
        1
    );

    let next = context_runtime::Prepared::load_managed(&conn, session, &payload()).unwrap();
    assert_eq!(next.history.len(), 1);
    assert_eq!(next.history[0].user_id, turn.user_id);
    let projected = next.messages();
    assert!(matches!(&projected[1], ChatMsg::User(text) if text == &prior.content));
    assert!(
        matches!(&projected[2], ChatMsg::Assistant {text, ..} if text == &outcome.assistant_text)
    );

    // Same origin and stats remain, but bytes changed after host hashing.
    let mut changed = meta();
    changed["postCommitEdit"] = json!(true);
    conn.execute(
        "UPDATE message SET metaJson=?2 WHERE id=?1",
        params![turn.user_id, changed.to_string()],
    )
    .unwrap();
    let error = context_runtime::Prepared::load_managed(&conn, next.session, &payload())
        .err()
        .unwrap();
    assert!(error.contains("回放与原消息不一致"), "{error}");
}

#[test]
fn managed_history_rejects_origin_spoofs_and_keeps_replay_fences() {
    let (conn, session) = fixture(0, 32768);
    let scope = memory::managed_scope_stamp(&session);
    let insert = |id: &str, meta: Option<&str>, refs: &str| {
        conn.execute("INSERT INTO message(id,sessionId,role,content,metaJson,refsJson,createdAt) VALUES(?1,'s','user',?1,?2,?3,1)",
            params![id, meta, refs]).unwrap();
    };
    let tag = memory::MANAGED_CONSUMER_ORIGIN;
    for (id, meta, refs) in [
        ("ordinary", None, "[]"),
        (
            "nested",
            Some(r#"{"nested":{"platformInputOrigin":"managed-consumer-v2"}}"#),
            "[]",
        ),
        ("non-object", Some(r#"["managed-consumer-v2"]"#), "[]"),
        ("non-string", Some(r#"{"platformInputOrigin":true}"#), "[]"),
        (
            "wrong-origin",
            Some(r#"{"platformInputOrigin":"managed-consumer-v20"}"#),
            "[]",
        ),
        (
            "duplicate-field",
            Some(
                r#"{"platformInputOrigin":"ordinary","platformInputOrigin":"managed-consumer-v2"}"#,
            ),
            "[]",
        ),
        (
            "malformed",
            Some(r#"{"platformInputOrigin":"managed-consumer-v2""#),
            "[]",
        ),
        ("with-reference", Some(tag), r#"[{"kind":"knowledge"}]"#),
    ] {
        insert(id, meta, refs);
        memory::save_transcript(&conn, &scope, id, &[ChatMsg::User(id.into())]).unwrap();
    }
    insert("uncommitted", Some(tag), "[]");
    assert!(memory::load_managed_history_before(&conn, &scope, None)
        .unwrap()
        .is_empty());

    insert("wrong-scope", Some(tag), "[]");
    let mut wrong_scope = scope.clone();
    wrong_scope.value = "untrusted-scope".into();
    memory::save_transcript(
        &conn,
        &wrong_scope,
        "wrong-scope",
        &[ChatMsg::User("wrong-scope".into())],
    )
    .unwrap();
    let error = memory::load_managed_history_before(&conn, &scope, None)
        .err()
        .unwrap();
    assert!(error.contains("CONTEXT_SOURCE_CHANGED"), "{error}");
    conn.execute("DELETE FROM message WHERE id='wrong-scope'", [])
        .unwrap();

    insert("mismatched-text", Some(tag), "[]");
    memory::save_transcript(
        &conn,
        &scope,
        "mismatched-text",
        &[ChatMsg::User("not the stored text".into())],
    )
    .unwrap();
    let error = memory::load_managed_history_before(&conn, &scope, None)
        .err()
        .unwrap();
    assert!(error.contains("回放与本次受管输入不一致"), "{error}");
}

fn knowledge_write_fixture() -> (Connection, crate::models::SessionMeta, Value) {
    let (c, mut s) = fixture(1, 32768);
    c.execute("INSERT INTO project VALUES('p','C:/fixture')", [])
        .unwrap();
    c.execute("UPDATE session SET projectId='p' WHERE id='s'", [])
        .unwrap();
    c.execute(
        "INSERT INTO knowledge_library VALUES('k','managed://k',0,1)",
        [],
    )
    .unwrap();
    c.execute("INSERT INTO project_library_grant VALUES('p','k',1,1)", [])
        .unwrap();
    c.execute_batch("CREATE TABLE kb_ai_operation(projectId TEXT,libraryId TEXT,requestId TEXT,operation TEXT,requestHash TEXT,status TEXT,resultJson TEXT,PRIMARY KEY(projectId,libraryId,requestId));
        CREATE TABLE kb_ai_reconciliation(projectId TEXT,libraryId TEXT,requestId TEXT);").unwrap();
    s.project_id = Some("p".into());
    let args = json!({"libraryId":"k","name":"doc.md","content":"fixture","requestId":"request-1"});
    (c, s, args)
}

fn successful_knowledge_receipt() -> Value {
    json!({"status":"succeeded","operation":"create","libraryId":"k","requestId":"request-1",
        "indexStatus":"legacy-current-snapshot-rebuild-available","replayAllowed":true})
}

fn management_context() -> (Connection, context_runtime::Prepared) {
    management_context_with_rule(true)
}

fn management_context_with_rule(upgrade: bool) -> (Connection, context_runtime::Prepared) {
    let (c, s, _) = knowledge_write_fixture();
    c.execute_batch(
        "ALTER TABLE project ADD COLUMN name TEXT DEFAULT 'existing';
        ALTER TABLE project ADD COLUMN type TEXT DEFAULT 'code';
        ALTER TABLE knowledge_library ADD COLUMN name TEXT DEFAULT 'existing';",
    )
    .unwrap();
    let mut p = context_runtime::Prepared::load(&c, s, "manage".into()).unwrap();
    let old = p.history[0].messages.clone();
    memory::save_transcript(&c, &p.scope, "u0", &old).unwrap();
    if upgrade {
        let (_, abort) = tokio::sync::watch::channel(false);
        p.accept(&c, &payload(), &abort).unwrap();
    } else {
        // Reproduce an archived candidate that accepted a turn before the
        // host-only source-rule migration existed.
        c.execute("INSERT INTO message(id,sessionId,role,content,createdAt) VALUES(?1,'s','user','manage',2)",[&p.user_id]).unwrap();
    }
    (c, p)
}

fn business_transition_count(c: &Connection) -> i64 {
    c.query_row("SELECT COUNT(*) FROM session_context_scope_transition WHERE managementJson IS NULL OR json_extract(managementJson,'$.tool')!='scope_projection'",[],|r|r.get(0)).unwrap()
}

fn management_call(id: &str, name: &str, args: Value) -> ToolCall {
    ToolCall {
        id: id.into(),
        name: name.into(),
        arguments: args.to_string(),
    }
}

fn management_finish(c: &Connection, p: &context_runtime::Prepared, call: &ToolCall, state: &str) {
    let args: Value = serde_json::from_str(&call.arguments).unwrap();
    let hash = policy::operation_hash(&call.name, &args);
    policy::begin(c, &p.session.id, &p.user_id, &call.name, &hash).unwrap();
    policy::finish(c, &p.session.id, &p.user_id, &hash, state).unwrap();
}

#[test]
fn cr107_management_creation_preserves_legacy_scope_history_and_continues() {
    let (c, mut p) = management_context();
    let old_scope = p.scope.value.clone();
    let archived_scope: String = c
        .query_row(
            "SELECT scopeHash FROM session_context_turn WHERE userMessageId='u0'",
            [],
            |r| r.get(0),
        )
        .unwrap();
    let call = management_call("new-library", "create_kb", json!({"name":"new library"}));
    let args: Value = serde_json::from_str(&call.arguments).unwrap();
    let fence = p.begin_source_write(&c, &call, &args).unwrap();
    c.execute("INSERT INTO knowledge_library(id,sourceRef,revision,enabled,name) VALUES('new-k','managed://new-k',0,1,'new library')",[]).unwrap();
    let result = json!({"libraryId":"new-k","name":"new library","sourceRef":"managed://new-k","grantedProjects":[]});
    management_finish(&c, &p, &call, "succeeded");
    p.accept_source_write(&c, &fence, &result).unwrap();
    assert_eq!(
        p.scope.value, old_scope,
        "新建未授权且不覆盖项目根的库不改变当前绑定来源"
    );
    assert_eq!(business_transition_count(&c), 0);
    assert_eq!(
        c.query_row(
            "SELECT scopeHash FROM session_context_turn WHERE userMessageId='u0'",
            [],
            |r| r.get::<_, String>(0)
        )
        .unwrap(),
        archived_scope
    );
    let transcript = vec![
        ChatMsg::User("manage".into()),
        ChatMsg::Assistant {
            text: String::new(),
            tool_calls: vec![call],
            raw_blocks: vec![],
        },
        ChatMsg::Tool {
            call_id: "new-library".into(),
            content: result.to_string(),
            is_error: false,
        },
    ];
    archive_projection_turn(&c, &p.scope, &p.user_id, &transcript);
    p.verify(&c).unwrap();
    let restored =
        context_runtime::Prepared::load(&c, p.session.clone(), "continue".into()).unwrap();
    assert_eq!(restored.history.len(), 2);
    assert!(!restored.history.iter().any(|h| h.stale_knowledge));
    assert!(
        memory::read_context(&restored.history, &restored.blocks, "u0", 0, 256).unwrap()["content"]
            .as_str()
            .unwrap()
            .starts_with("不要删原文")
    );
}

#[test]
fn cr107_new_project_management_edge_does_not_rebind_current_session() {
    let (c, mut p) = management_context();
    let old_scope = p.scope.value.clone();
    let dir = std::env::temp_dir().join(format!("cr107-manage-root-{}", uuid::Uuid::new_v4()));
    std::fs::create_dir(&dir).unwrap();
    let root = std::fs::canonicalize(&dir)
        .unwrap()
        .to_string_lossy()
        .to_string();
    let call = management_call(
        "new-project",
        "create_project",
        json!({"name":"new project","kind":"code","rootUri":root}),
    );
    let args: Value = serde_json::from_str(&call.arguments).unwrap();
    let fence = p.begin_source_write(&c, &call, &args).unwrap();
    c.execute(
        "INSERT INTO project VALUES('new-p',?1,'new project','code')",
        [&root],
    )
    .unwrap();
    let result = json!({"projectId":"new-p","name":"new project","kind":"code","rootUri":root});
    management_finish(&c, &p, &call, "succeeded");
    p.accept_source_write(&c, &fence, &result).unwrap();
    p.verify(&c).unwrap();
    assert_eq!(p.session.project_id.as_deref(), Some("p"));
    assert_eq!(p.scope.value, old_scope);
    assert_eq!(business_transition_count(&c), 0);
    assert_eq!(
        c.query_row("SELECT rootUri FROM project WHERE id='p'", [], |r| r
            .get::<_, String>(0))
            .unwrap(),
        "C:/fixture"
    );
    drop(p);
    drop(c);
    std::fs::remove_dir_all(dir).unwrap();
}

#[test]
fn cr107_management_cannot_hide_other_source_changes_or_failed_effects() {
    for mutation in [
        "extra-root",
        "grant",
        "library",
        "skill",
        "history",
        "failed",
        "missing",
        "forged-result",
    ] {
        let (c, mut p) = management_context();
        let call = management_call("create", "create_kb", json!({"name":"new library"}));
        let args: Value = serde_json::from_str(&call.arguments).unwrap();
        let fence = p.begin_source_write(&c, &call, &args).unwrap();
        c.execute("INSERT INTO knowledge_library(id,sourceRef,revision,enabled,name) VALUES('new-k','managed://new-k',0,1,'new library')",[]).unwrap();
        let mut result = json!({"libraryId":"new-k","name":"new library","sourceRef":"managed://new-k","grantedProjects":[]});
        match mutation {
            "extra-root" => {
                c.execute(
                    "INSERT INTO project VALUES('other','C:/changed','other','code')",
                    [],
                )
                .unwrap();
            }
            "grant" => {
                c.execute("UPDATE project_library_grant SET revision=revision+1", [])
                    .unwrap();
            }
            "library" => {
                c.execute(
                    "UPDATE knowledge_library SET revision=revision+1 WHERE id='k'",
                    [],
                )
                .unwrap();
            }
            "skill" => {
                c.execute(
                    "INSERT INTO capability VALUES('sk','skill','injected',1,'changed')",
                    [],
                )
                .unwrap();
            }
            "history" => {
                c.execute("UPDATE message SET content='changed' WHERE id='u0'", [])
                    .unwrap();
            }
            "forged-result" => {
                result["sourceRef"] = json!("managed://forged");
            }
            _ => {}
        }
        if mutation != "missing" {
            management_finish(
                &c,
                &p,
                &call,
                if mutation == "failed" {
                    "failed"
                } else {
                    "succeeded"
                },
            );
        }
        assert!(
            p.accept_source_write(&c, &fence, &result).is_err(),
            "{mutation}"
        );
        assert_eq!(business_transition_count(&c), 0, "{mutation}");
    }
}

#[test]
fn cr107_management_revocation_filters_old_knowledge_files_and_summaries() {
    let (c, mut p) = management_context();
    let mut old = vec![ChatMsg::User("caller".into())];
    old.extend(projection_read("old-read", "k", "REVOKED_KNOWLEDGE_SECRET"));
    old.push(ChatMsg::Assistant {
        text: String::new(),
        tool_calls: vec![management_call(
            "old-file",
            "fs_read",
            json!({"path":"note.md"}),
        )],
        raw_blocks: vec![],
    });
    old.push(ChatMsg::Tool {
        call_id: "old-file".into(),
        content: "REVOKED_FILE_SECRET".into(),
        is_error: false,
    });
    c.execute(
        "DELETE FROM session_context_turn WHERE userMessageId='u0'",
        [],
    )
    .unwrap();
    c.execute("UPDATE message SET content='caller' WHERE id='u0'", [])
        .unwrap();
    memory::save_transcript(&c, &p.scope, "u0", &old).unwrap();
    p.history = memory::load_history_before(&c, &p.scope, Some(&p.user_id)).unwrap();
    let call = management_call(
        "revoke",
        "set_kb_grant",
        json!({"projectId":"p","libraryId":"k","readAllowed":false}),
    );
    let args: Value = serde_json::from_str(&call.arguments).unwrap();
    let fence = p.begin_source_write(&c, &call, &args).unwrap();
    c.execute("UPDATE project_library_grant SET readAllowed=0,revision=revision+1 WHERE projectId='p' AND libraryId='k'",[]).unwrap();
    let result = json!({"ok":true,"revoked":true,"projectId":"p","libraryId":"k"});
    management_finish(&c, &p, &call, "succeeded");
    p.accept_source_write(&c, &fence, &result).unwrap();
    let current = vec![
        ChatMsg::User("manage".into()),
        ChatMsg::Assistant {
            text: String::new(),
            tool_calls: vec![call],
            raw_blocks: vec![],
        },
        ChatMsg::Tool {
            call_id: "revoke".into(),
            content: result.to_string(),
            is_error: false,
        },
    ];
    let projected = p.model_projection(&c, &current).unwrap();
    let wire = serde_json::to_string(&projected).unwrap();
    assert!(!wire.contains("REVOKED_KNOWLEDGE_SECRET"));
    assert!(!wire.contains("REVOKED_FILE_SECRET"));
    let raw = serde_json::to_string(&p.history[0].messages).unwrap();
    assert!(raw.contains("REVOKED_KNOWLEDGE_SECRET"));
    assert!(memory::read_context(
        &p.history,
        &[],
        &memory::result_ref("u0", "old-read"),
        0,
        256
    )
    .is_err());
    assert_eq!(
        memory::search_context(&p.history, &[], "REVOKED").unwrap()["hits"],
        json!([])
    );
    archive_projection_turn(&c, &p.scope, &p.user_id, &current);
    let restored =
        context_runtime::Prepared::load(&c, p.session.clone(), "continue".into()).unwrap();
    assert!(!serde_json::to_string(&restored.messages())
        .unwrap()
        .contains("REVOKED"));
    c.execute(
        "UPDATE platform_operation SET state='unknown' WHERE tool='set_kb_grant'",
        [],
    )
    .unwrap();
    assert!(context_runtime::Prepared::load(
        &c,
        p.session.clone(),
        "cannot trust altered receipt".into()
    )
    .is_err());
}

#[test]
fn cr107_source_projection_activates_once_without_rehashing_history() {
    let (c, s, _) = knowledge_write_fixture();
    let mut p = context_runtime::Prepared::load(&c, s, "manage".into()).unwrap();
    let legacy = p.scope.value.clone();
    let old = p.history[0].messages.clone();
    memory::save_transcript(&c, &p.scope, "u0", &old).unwrap();
    let archived: String = c
        .query_row(
            "SELECT sourceHash FROM session_context_turn WHERE userMessageId='u0'",
            [],
            |r| r.get(0),
        )
        .unwrap();
    let (_, abort) = tokio::sync::watch::channel(false);
    p.accept(&c, &payload(), &abort).unwrap();
    assert_ne!(p.scope.value, legacy);
    assert_eq!(memory::scope_rule(&c, &p.session).unwrap(), 2);
    assert!(memory::accepted_scope(&c, &p.scope, &legacy).unwrap());
    assert_eq!(business_transition_count(&c), 0);
    archive_projection_turn(&c, &p.scope, &p.user_id, &[ChatMsg::User("manage".into())]);
    let mut restored =
        context_runtime::Prepared::load(&c, p.session.clone(), "continue".into()).unwrap();
    restored.accept(&c, &payload(), &abort).unwrap();
    assert_eq!(
        c.query_row(
            "SELECT COUNT(*) FROM session_context_scope_transition",
            [],
            |r| r.get::<_, i64>(0)
        )
        .unwrap(),
        1
    );
    let stored: (String, String) = c
        .query_row(
            "SELECT scopeHash,sourceHash FROM session_context_turn WHERE userMessageId='u0'",
            [],
            |r| Ok((r.get(0)?, r.get(1)?)),
        )
        .unwrap();
    assert_eq!(stored, (legacy, archived));
    assert_eq!(
        serde_json::to_value(&restored.history[0].messages).unwrap(),
        serde_json::to_value(old).unwrap()
    );
}

#[test]
fn cr107_source_projection_failure_rolls_back_user_and_scope() {
    for failure in ["cancelled", "sql", "changed"] {
        let (c, s, _) = knowledge_write_fixture();
        let mut p = context_runtime::Prepared::load(&c, s, "manage".into()).unwrap();
        let before = p.scope.value.clone();
        match failure {
            "sql"=>c.execute_batch("CREATE TRIGGER reject_projection BEFORE INSERT ON session_context_scope_transition BEGIN SELECT RAISE(ABORT,'injected projection failure'); END;").unwrap(),
            "changed"=>{c.execute("UPDATE project SET rootUri='C:/changed' WHERE id='p'",[]).unwrap();},
            _=>{},
        }
        let (_, abort) = tokio::sync::watch::channel(failure == "cancelled");
        assert!(p.accept(&c, &payload(), &abort).is_err(), "{failure}");
        assert_eq!(
            c.query_row(
                "SELECT COUNT(*) FROM message WHERE id=?1",
                [&p.user_id],
                |r| r.get::<_, i64>(0)
            )
            .unwrap(),
            0
        );
        assert_eq!(
            c.query_row(
                "SELECT COUNT(*) FROM session_context_scope_transition",
                [],
                |r| r.get::<_, i64>(0)
            )
            .unwrap(),
            0
        );
        assert_eq!(p.scope.value, before);
    }
}

#[test]
fn cr107_bound_sources_ignore_unrelated_changes_but_keep_current_authority_fences() {
    let (c, mut p) = management_context();
    let before = p.scope.value.clone();
    c.execute(
        "INSERT INTO project VALUES('foreign-p','C:/elsewhere','foreign','code')",
        [],
    )
    .unwrap();
    c.execute("INSERT INTO knowledge_library(id,sourceRef,revision,enabled,name) VALUES('foreign-k','C:/elsewhere/library',0,1,'foreign')",[]).unwrap();
    c.execute(
        "INSERT INTO project_library_grant VALUES('foreign-p','foreign-k',1,1)",
        [],
    )
    .unwrap();
    p.verify(&c).unwrap();
    assert_eq!(p.scope.value, before);
    c.execute(
        "UPDATE project SET rootUri='C:/moved' WHERE id='foreign-p'",
        [],
    )
    .unwrap();
    c.execute(
        "UPDATE knowledge_library SET revision=9 WHERE id='foreign-k'",
        [],
    )
    .unwrap();
    c.execute(
        "UPDATE project_library_grant SET readAllowed=0,revision=2 WHERE projectId='foreign-p'",
        [],
    )
    .unwrap();
    p.verify(&c).unwrap();
    assert_eq!(p.scope.value, before);
    for mutation in ["root", "library", "grant", "overlap", "skill"] {
        let (c, mut p) = management_context();
        match mutation {
            "root" => {
                c.execute("UPDATE project SET rootUri='C:/changed' WHERE id='p'", [])
                    .unwrap();
            }
            "library" => {
                c.execute("UPDATE knowledge_library SET revision=1 WHERE id='k'", [])
                    .unwrap();
            }
            "grant" => {
                c.execute(
                    "UPDATE project_library_grant SET readAllowed=0,revision=2 WHERE projectId='p'",
                    [],
                )
                .unwrap();
            }
            "overlap" => {
                c.execute("INSERT INTO knowledge_library(id,sourceRef,revision,enabled,name) VALUES('overlap','C:/fixture/library',0,1,'ungranted')",[]).unwrap();
            }
            "skill" => {
                c.execute(
                    "INSERT INTO capability VALUES('sk','skill','new',1,'C:/skill')",
                    [],
                )
                .unwrap();
            }
            _ => unreachable!(),
        }
        assert!(p.verify(&c).is_err(), "{mutation}");
        assert!(
            context_runtime::Prepared::load(&c, p.session.clone(), "no stale resume".into())
                .is_err(),
            "{mutation}"
        );
    }
}

#[test]
fn cr107_legacy_management_json_reopens_and_migrates_without_rehashing() {
    let (c, mut p) = management_context_with_rule(false);
    let legacy = p.scope.value.clone();
    let call = management_call("legacy-create", "create_kb", json!({"name":"new library"}));
    let args: Value = serde_json::from_str(&call.arguments).unwrap();
    let fence = p.begin_source_write(&c, &call, &args).unwrap();
    c.execute("INSERT INTO knowledge_library(id,sourceRef,revision,enabled,name) VALUES('new-k','managed://new-k',0,1,'new library')",[]).unwrap();
    let result = json!({"libraryId":"new-k","name":"new library","sourceRef":"managed://new-k","grantedProjects":[]});
    management_finish(&c, &p, &call, "succeeded");
    p.accept_source_write(&c, &fence, &result).unwrap();
    c.execute("UPDATE session_context_scope_transition SET managementJson=json_remove(managementJson,'$.scopeRule')",[]).unwrap();
    let old_json: String = c
        .query_row(
            "SELECT managementJson FROM session_context_scope_transition",
            [],
            |r| r.get(0),
        )
        .unwrap();
    archive_projection_turn(
        &c,
        &p.scope,
        &p.user_id,
        &[
            ChatMsg::User("manage".into()),
            ChatMsg::Assistant {
                text: String::new(),
                tool_calls: vec![call],
                raw_blocks: vec![],
            },
            ChatMsg::Tool {
                call_id: "legacy-create".into(),
                content: result.to_string(),
                is_error: false,
            },
        ],
    );
    let mut restored =
        context_runtime::Prepared::load(&c, p.session.clone(), "upgrade".into()).unwrap();
    assert_eq!(memory::scope_rule(&c, &restored.session).unwrap(), 1);
    let (_, abort) = tokio::sync::watch::channel(false);
    restored.accept(&c, &payload(), &abort).unwrap();
    assert_eq!(memory::scope_rule(&c, &restored.session).unwrap(), 2);
    assert_eq!(business_transition_count(&c), 1);
    assert_eq!(
        c.query_row(
            "SELECT managementJson FROM session_context_scope_transition WHERE fromHash=?1",
            [&legacy],
            |r| r.get::<_, String>(0)
        )
        .unwrap(),
        old_json
    );
    assert_eq!(
        c.query_row(
            "SELECT scopeHash FROM session_context_turn WHERE userMessageId='u0'",
            [],
            |r| r.get::<_, String>(0)
        )
        .unwrap(),
        legacy
    );
    restored.verify(&c).unwrap();
    c.execute(
        "UPDATE platform_operation SET state='unknown' WHERE tool='create_kb'",
        [],
    )
    .unwrap();
    assert!(restored.verify(&c).is_err());
}

#[test]
fn cr107_unverified_file_history_is_filtered_before_preflight_and_fresh_refs_survive() {
    let (c, s, _) = knowledge_write_fixture();
    let scope = memory::scope_stamp(&c, &s).unwrap();
    c.execute("UPDATE message SET content='caller text',refsJson='[{\"kind\":\"file\",\"objectId\":\"old.md\"}]' WHERE id='u0'",[]).unwrap();
    let old = vec![
        ChatMsg::User("caller text OLD_FILE_INJECTION".into()),
        ChatMsg::Assistant {
            text: String::new(),
            tool_calls: vec![management_call(
                "old-file",
                "fs_read",
                json!({"path":"old.md"}),
            )],
            raw_blocks: vec![],
        },
        ChatMsg::Tool {
            call_id: "old-file".into(),
            content: "OLD_FILE_CONTENT".into(),
            is_error: false,
        },
        ChatMsg::Assistant {
            text: "OLD_FILE_PARAPHRASE".into(),
            tool_calls: vec![],
            raw_blocks: vec![],
        },
    ];
    archive_projection_turn(&c, &scope, "u0", &old);
    let archived: String = c
        .query_row(
            "SELECT sourceHash FROM session_context_turn WHERE userMessageId='u0'",
            [],
            |r| r.get(0),
        )
        .unwrap();
    let mut p =
        context_runtime::Prepared::load(&c, s, "fresh caller FRESH_REFERENCE".into()).unwrap();
    let preflight = serde_json::to_string(&p.messages()).unwrap();
    assert!(!preflight.contains("OLD_FILE"));
    assert!(preflight.contains("caller text"));
    assert!(p.history[0].stale_knowledge);
    assert!(memory::read_context(
        &p.history,
        &[],
        &memory::result_ref("u0", "old-file"),
        0,
        256
    )
    .is_err());
    assert_eq!(
        memory::search_context(&p.history, &[], "OLD_FILE").unwrap()["hits"],
        json!([])
    );
    let mut request = payload();
    request.content = "fresh caller".into();
    request.refs = vec![serde_json::from_value(
        json!({"kind":"file","objectId":"fresh.md","display":"fresh","libraryId":null}),
    )
    .unwrap()];
    let (_, abort) = tokio::sync::watch::channel(false);
    p.accept(&c, &request, &abort).unwrap();
    let current = vec![
        ChatMsg::User("fresh caller FRESH_REFERENCE".into()),
        ChatMsg::Assistant {
            text: String::new(),
            tool_calls: vec![management_call(
                "fresh-file",
                "fs_read",
                json!({"path":"fresh.md"}),
            )],
            raw_blocks: vec![],
        },
        ChatMsg::Tool {
            call_id: "fresh-file".into(),
            content: "FRESH_FILE_CONTENT".into(),
            is_error: false,
        },
    ];
    for protocol in ["openai", "anthropic"] {
        let projected = p.model_projection(&c, &current).unwrap();
        memory::validate_pairs(&projected).unwrap();
        let wire = build_platform_body(
            protocol,
            "m",
            None,
            &EffortMap::new(),
            &projected,
            &[],
            false,
        )
        .unwrap()
        .to_string();
        assert!(!wire.contains("OLD_FILE"));
        assert!(wire.contains("FRESH_REFERENCE"));
        assert!(wire.contains("FRESH_FILE_CONTENT"));
    }
    assert_eq!(
        c.query_row(
            "SELECT sourceHash FROM session_context_turn WHERE userMessageId='u0'",
            [],
            |r| r.get::<_, String>(0)
        )
        .unwrap(),
        archived
    );
    assert!(c
        .query_row(
            "SELECT transcriptJson FROM session_context_turn WHERE userMessageId='u0'",
            [],
            |r| r.get::<_, String>(0)
        )
        .unwrap()
        .contains("OLD_FILE_CONTENT"));
}

#[test]
fn cr107_mcp_business_unknown_is_persistent_and_cannot_replay_on_a_new_turn() {
    let (c, p) = management_context();
    let args = json!({"name":"异常处理.md","content":"UNKNOWN 是正文"});
    let hash = policy::operation_hash("mcp__fixture__write", &args);
    let envelope = json!({"content":[{"type":"text","text":"{\"status\":\"unknown\",\"replayAllowed\":false}"}],"isError":false});
    let result = ToolOutcome::delivered(envelope.to_string(), false);
    policy::begin(&c, &p.session.id, &p.user_id, "mcp__fixture__write", &hash).unwrap();
    policy::finish(&c, &p.session.id, &p.user_id, &hash, result.journal_state()).unwrap();
    policy::recover(&c, &p.session.id).unwrap();
    assert_eq!(
        c.query_row(
            "SELECT state FROM platform_operation WHERE operationHash=?1",
            [&hash],
            |r| r.get::<_, String>(0)
        )
        .unwrap(),
        "unknown"
    );
    assert!(
        policy::begin(&c, &p.session.id, "new-turn", "mcp__fixture__write", &hash)
            .unwrap_err()
            .contains("OPERATION_UNKNOWN")
    );
    let different = policy::operation_hash("create_kb", &json!({"name":"different"}));
    assert!(
        policy::begin(&c, &p.session.id, "new-turn", "create_kb", &different)
            .unwrap_err()
            .contains("OPERATION_UNKNOWN")
    );
}

#[test]
fn cr107_current_root_management_edge_filters_old_files_and_restarts() {
    let (c, mut p) = management_context();
    let mut prior = vec![
        ChatMsg::User("caller text".into()),
        ChatMsg::Assistant {
            text: String::new(),
            tool_calls: vec![management_call(
                "old-file",
                "fs_read",
                json!({"path":"old.md"}),
            )],
            raw_blocks: vec![],
        },
        ChatMsg::Tool {
            call_id: "old-file".into(),
            content: "OLD_ROOT_FILE".into(),
            is_error: false,
        },
    ];
    prior.extend(projection_read("valid-k", "k", "AUTHORIZED_LIBRARY_KEEP"));
    c.execute(
        "DELETE FROM session_context_turn WHERE userMessageId='u0'",
        [],
    )
    .unwrap();
    memory::save_transcript(&c, &p.scope, "u0", &prior).unwrap();
    p.history = memory::load_history_before(&c, &p.scope, Some(&p.user_id)).unwrap();
    let dir = std::env::temp_dir().join(format!("cr107-managed-root-{}", uuid::Uuid::new_v4()));
    std::fs::create_dir(&dir).unwrap();
    let root = std::fs::canonicalize(&dir)
        .unwrap()
        .to_string_lossy()
        .to_string();
    let call = management_call(
        "move",
        "update_project",
        json!({"projectId":"p","name":"moved","rootUri":root}),
    );
    let args: Value = serde_json::from_str(&call.arguments).unwrap();
    let fence = p.begin_source_write(&c, &call, &args).unwrap();
    c.execute(
        "UPDATE project SET name='moved',rootUri=?1 WHERE id='p'",
        [&root],
    )
    .unwrap();
    let result = json!({"projectId":"p","name":"moved","rootUri":root});
    management_finish(&c, &p, &call, "succeeded");
    p.accept_source_write(&c, &fence, &result).unwrap();
    let current = vec![
        ChatMsg::User("manage".into()),
        ChatMsg::Assistant {
            text: String::new(),
            tool_calls: vec![call],
            raw_blocks: vec![],
        },
        ChatMsg::Tool {
            call_id: "move".into(),
            content: result.to_string(),
            is_error: false,
        },
    ];
    let wire = serde_json::to_string(&p.model_projection(&c, &current).unwrap()).unwrap();
    assert!(!wire.contains("OLD_ROOT_FILE"));
    assert!(wire.contains("AUTHORIZED_LIBRARY_KEEP"));
    archive_projection_turn(&c, &p.scope, &p.user_id, &current);
    let restored =
        context_runtime::Prepared::load(&c, p.session.clone(), "continue".into()).unwrap();
    assert_eq!(restored.session.project_id.as_deref(), Some("p"));
    assert!(!serde_json::to_string(&restored.messages())
        .unwrap()
        .contains("OLD_ROOT_FILE"));
    drop(restored);
    drop(p);
    drop(c);
    std::fs::remove_dir_all(dir).unwrap();
}

fn persist_knowledge_receipt(c: &Connection, args: &Value, receipt: &Value) {
    let mut trusted_args = args.clone();
    trusted_args["projectId"] = json!("p");
    let digest = memory::hash(&json!({"operation":"create","args":trusted_args}).to_string());
    c.execute(
        "INSERT INTO kb_ai_operation VALUES('p','k','request-1','create',?1,'succeeded',?2)",
        params![digest, receipt.to_string()],
    )
    .unwrap();
}
fn payload() -> SendPayload {
    SendPayload {
        session_id: "s".into(),
        content: "继续修复".into(),
        refs: vec![],
        attachments: vec![],
        permission_id: None,
    }
}
fn sink() -> (tauri::ipc::Channel<Value>, Arc<Mutex<Vec<Value>>>) {
    let events: Arc<Mutex<Vec<Value>>> = Default::default();
    let captured = events.clone();
    let channel = tauri::ipc::Channel::new(move |body| {
        if let tauri::ipc::InvokeResponseBody::Json(text) = body {
            captured
                .lock()
                .unwrap()
                .push(serde_json::from_str(&text).unwrap());
        }
        Ok(())
    });
    (channel, events)
}

#[test]
fn bug031_failure_and_host_summary_survive_history_reload() {
    let (conn, session) = fixture(0, 32768);
    let mut prepared =
        context_runtime::Prepared::load(&conn, session, "生成三张图".into()).unwrap();
    let (_sender, abort) = tokio::sync::watch::channel(false);
    prepared.accept(&conn, &payload(), &abort).unwrap();
    let mut outcome = StreamOutcome::default();
    outcome.push_text("已派发。");
    outcome.push_host_summary("子智能体执行回报（平台记录）\nCodex：无生图工具，未创建文件。");
    let transcript = vec![
        ChatMsg::User("生成三张图".into()),
        ChatMsg::Assistant {
            text: outcome.assistant_text.clone(),
            tool_calls: vec![],
            raw_blocks: vec![],
        },
    ];
    prepared
        .persist_terminal(&conn, &outcome, &transcript, Some("模型未返回正文"))
        .unwrap();
    let saved:(String,String) = conn.query_row(
        "SELECT content,metaJson FROM message WHERE sessionId='s' AND json_extract(metaJson,'$.kind')='turnFailure'",[],|r|Ok((r.get(0)?,r.get(1)?))).unwrap();
    assert_eq!(saved.0, "模型未返回正文");
    assert_eq!(
        serde_json::from_str::<Value>(&saved.1).unwrap()["turnId"],
        prepared.user_id
    );
    let host: String = conn
        .query_row(
            "SELECT content FROM message WHERE json_extract(metaJson,'$.kind')='subagentSummary'",
            [],
            |r| r.get(0),
        )
        .unwrap();
    assert!(host.contains("无生图工具"));
    let restored = memory::load_history(&conn, &prepared.scope).unwrap();
    assert_eq!(restored.len(), 1, "额外宿主结果和失败消息不破坏回放完整性");
    assert!(restored[0]
        .source
        .iter()
        .any(|row| row.content.contains("无生图工具")));
    assert!(!restored[0]
        .messages
        .iter()
        .any(|m| matches!(m,ChatMsg::Assistant{text,..} if text.contains("无生图工具"))));
}

#[test]
fn cr141_real_host_timing_survives_success_failure_and_stop_settlement() {
    for mode in ["success", "failure", "stop"] {
        let (conn, session) = fixture(0, 32768);
        let input = payload();
        let mut prepared =
            context_runtime::Prepared::load(&conn, session, input.content.clone()).unwrap();
        let (_sender, abort) = tokio::sync::watch::channel(false);
        prepared.accept(&conn, &input, &abort).unwrap();
        let mut outcome = StreamOutcome::default();
        outcome.push_text("保留的任务结果");
        outcome.set_work_timing(&prepared.user_id, &prepared.user_id, 1234);
        let transcript = vec![
            ChatMsg::User(input.content),
            ChatMsg::Assistant {
                text: outcome.assistant_text.clone(),
                tool_calls: vec![],
                raw_blocks: vec![],
            },
        ];
        if mode == "stop" {
            prepared
                .persist_interrupted(&conn, &outcome, &transcript)
                .unwrap();
        } else {
            prepared
                .persist_terminal(
                    &conn,
                    &outcome,
                    &transcript,
                    (mode == "failure").then_some("模型末次请求失败"),
                )
                .unwrap();
        }
        let (state, meta): (String, String) = conn.query_row("SELECT l.state,m.metaJson FROM platform_turn_lifecycle l JOIN message m ON m.id=l.turnId WHERE l.turnId=?1", [&prepared.user_id], |row| Ok((row.get(0)?, row.get(1)?))).unwrap();
        assert_eq!(
            state,
            if mode == "success" {
                "completed"
            } else {
                "interrupted"
            }
        );
        assert_eq!(
            serde_json::from_str::<Value>(&meta).unwrap()["workDurationMs"],
            1234
        );
        assert_eq!(
            conn.query_row(
                "SELECT count(*) FROM message WHERE role='assistant' AND content='保留的任务结果'",
                [],
                |row| row.get::<_, i64>(0)
            )
            .unwrap(),
            1
        );
        assert_eq!(
            memory::load_history(&conn, &prepared.scope).unwrap().len(),
            1
        );
    }
}

#[test]
fn cr141_unwritable_database_does_not_claim_failure_record_is_durable() {
    let (conn, session) = fixture(0, 32768);
    let input = payload();
    let mut prepared =
        context_runtime::Prepared::load(&conn, session, input.content.clone()).unwrap();
    let (_sender, abort) = tokio::sync::watch::channel(false);
    prepared.accept(&conn, &input, &abort).unwrap();
    let mut outcome = StreamOutcome::default();
    outcome.push_text("未能落库的结果");
    outcome.set_work_timing(&prepared.user_id, &prepared.user_id, 1234);
    conn.execute_batch("PRAGMA query_only=ON").unwrap();
    let error = prepared
        .persist_terminal(&conn, &outcome, &[ChatMsg::User(input.content)], None)
        .unwrap_err();
    assert!(error.contains("失败记录亦未保存"));
    conn.execute_batch("PRAGMA query_only=OFF").unwrap();
    assert_eq!(
        conn.query_row(
            "SELECT count(*) FROM message WHERE role<>'user'",
            [],
            |row| row.get::<_, i64>(0)
        )
        .unwrap(),
        0
    );
    assert_eq!(
        conn.query_row(
            "SELECT state FROM platform_turn_lifecycle WHERE turnId=?1",
            [&prepared.user_id],
            |row| row.get::<_, String>(0)
        )
        .unwrap(),
        "accepted"
    );
}

#[test]
fn bug031_summary_only_includes_runs_from_current_turn() {
    let sid = crate::models::new_id("bug031-test");
    let mut current = crate::commands::subagent::AgentSnapshot {
        id: "current-agent".into(),
        generation: 1,
        cli: "codex".into(),
        task: "生成图片".into(),
        status: "completed".into(),
        output: String::new(),
        tokens: None,
        duration_ms: None,
        activity: None,
        capabilities_snapshot: None,
    };
    current.output = "无生图工具".into();
    crate::commands::subagent::seed_notification(&sid, current.clone());
    let mut old = current.clone();
    old.id = "old-agent".into();
    old.output = "不应混入旧结果".into();
    crate::commands::subagent::seed_notification(&sid, old);
    let mut outcome = StreamOutcome::default();
    outcome.push_tool_use("spawn".into(), "subagent".into(), "{}".into());
    outcome.push_tool_result(
        "spawn".into(),
        json!({"agentId":current.id,"generation":current.generation}).to_string(),
        false,
        None,
    );
    let summary = current_turn_subagent_summary(&sid, &outcome).unwrap();
    assert!(summary.contains("无生图工具") && summary.contains("执行已结束"));
    assert!(!summary.contains("交付待核验"));
    assert!(!summary.contains("不应混入旧结果"));
    outcome.tool_results[0].2 = true;
    outcome.tool_results[0].1 = "CLI 未安装".into();
    let rejected = current_turn_subagent_summary(&sid, &outcome).unwrap();
    assert!(rejected.contains("派发失败") && rejected.contains("CLI 未安装"));
    assert!(!rejected.contains("无生图工具"), "派发失败不借用已有子任务");
}

#[test]
fn cr141_subagent_fallback_requires_missing_answer_failure_or_stop() {
    let session = crate::models::new_id("cr141-fallback");
    let child = crate::commands::subagent::AgentSnapshot {
        id: "completed-child".into(),
        generation: 1,
        cli: "grok".into(),
        task: "获取结果".into(),
        status: "completed".into(),
        output: "实际结果 19".into(),
        tokens: None,
        duration_ms: None,
        activity: None,
        capabilities_snapshot: None,
    };
    crate::commands::subagent::seed_notification(&session, child.clone());
    let mut outcome = StreamOutcome::default();
    outcome.push_tool_use("launch-child".into(), "subagent".into(), "{}".into());
    outcome.push_tool_result(
        "launch-child".into(),
        json!({"agentId":child.id,"generation":1}).to_string(),
        false,
        None,
    );
    let final_answer = ChatMsg::Assistant {
        text: "合计结果为 19。".into(),
        tool_calls: vec![],
        raw_blocks: vec![],
    };
    assert!(
        subagent_delivery_fallback(&session, &outcome, &[final_answer.clone()], &Ok(())).is_none()
    );
    for reason in ["供应商连接中断", "发送已停止"] {
        let failed = subagent_delivery_fallback(
            &session,
            &outcome,
            &[final_answer.clone()],
            &Err(reason.into()),
        )
        .unwrap();
        assert!(failed.contains(reason) && failed.contains("实际结果 19"));
    }
    let process_only = ChatMsg::Assistant {
        text: "我将派发子任务。".into(),
        tool_calls: vec![ToolCall {
            id: "launch-child".into(),
            name: "subagent".into(),
            arguments: "{}".into(),
        }],
        raw_blocks: vec![],
    };
    let missing = subagent_delivery_fallback(&session, &outcome, &[process_only], &Ok(())).unwrap();
    assert!(missing.contains("主模型未返回最终答复") && missing.contains("实际结果 19"));
}

#[test]
fn mock_auto_summary_answer_persist_and_restart_both_protocols() {
    for protocol in ["openai", "anthropic"] {
        let wire = protocol.to_string();
        let model = MockModel::new(move |body, _| {
            let is_summary = body["system"]
                .as_str()
                .is_some_and(|s| s == context_runtime::SUMMARY_PROMPT)
                || body
                    .pointer("/messages/0/content")
                    .and_then(Value::as_str)
                    .is_some_and(|s| s == context_runtime::SUMMARY_PROMPT);
            if is_summary {
                assert!(body.get("tools").is_none());
                response(text_stream(&wire, &summary_text(), true))
            } else {
                response(text_stream(&wire, "已核对失败证据，继续修复。", true))
            }
        });
        let (c, s) = fixture(16, 32768);
        let original: String = c
            .query_row("SELECT GROUP_CONCAT(id||content) FROM message", [], |r| {
                r.get(0)
            })
            .unwrap();
        let mut prepared = context_runtime::Prepared::load(&c, s, "继续修复".into()).unwrap();
        let (sender, abort) = tokio::sync::watch::channel(false);
        let runtime = tokio::runtime::Runtime::new().unwrap();
        runtime
            .block_on(context_runtime::prepare(
                &model.turn(protocol),
                &mut prepared,
                &platform_defs(),
                &abort,
            ))
            .unwrap();
        assert!(prepared.summary_requests > 0 && prepared.summary_requests <= 4);
        assert!(prepared
            .blocks
            .iter()
            .all(|b| b.summary.text().contains("未验收")));
        assert_eq!(
            c.query_row("SELECT COUNT(*) FROM session_context_block", [], |r| r
                .get::<_, i64>(0))
                .unwrap(),
            0,
            "预检不得提前提交摘要"
        );
        prepared.accept(&c, &payload(), &abort).unwrap();
        let (channel, events) = sink();
        let reply = runtime
            .block_on(request_model_captured(
                &model.turn(protocol),
                &prepared.messages(),
                &platform_defs(),
                Some(&channel),
                &abort,
                &prepared.budget,
            ))
            .unwrap_or_else(|f| panic!("{}", f.message));
        let mut outcome = StreamOutcome::default();
        outcome.usage = prepared.usage;
        merge_reply(&mut outcome, &reply);
        let transcript = vec![
            ChatMsg::User(prepared.prompt.clone()),
            ChatMsg::Assistant {
                text: reply.text.clone(),
                tool_calls: vec![],
                raw_blocks: vec![],
            },
        ];
        prepared.persist(&c, &outcome, &transcript).unwrap();
        let calls = model.requests.lock().unwrap().len() as i64;
        assert_eq!(outcome.usage, Some((9 * calls, 3 * calls, calls)));
        assert_eq!(
            events
                .lock()
                .unwrap()
                .iter()
                .filter(|e| e["type"] == json!("delta"))
                .count(),
            1,
            "内部摘要不得回显"
        );
        let restored = memory::load_history(&c, &prepared.scope).unwrap();
        assert_eq!(restored.len(), 17);
        assert!(
            memory::load_blocks(&c, &prepared.scope, &restored)
                .unwrap()
                .1
                .len()
                > 0
        );
        let after: String = c
            .query_row(
                "SELECT GROUP_CONCAT(id||content) FROM message WHERE id LIKE 'u%' OR id LIKE 'a%'",
                [],
                |r| r.get(0),
            )
            .unwrap();
        assert_eq!(original, after);
        drop(sender);
    }
}

#[test]
fn mock_invalid_later_summary_keeps_old_database_and_draft() {
    let model = MockModel::new(|_, n| {
        let text = if n == 0 { summary_text() } else { "{}".into() };
        response(text_stream("openai", &text, true))
    });
    let (c, s) = fixture(16, 32768);
    let mut prepared = context_runtime::Prepared::load(&c, s, "继续".into()).unwrap();
    let (_, abort) = tokio::sync::watch::channel(false);
    let error = tokio::runtime::Runtime::new()
        .unwrap()
        .block_on(context_runtime::prepare(
            &model.turn("openai"),
            &mut prepared,
            &platform_defs(),
            &abort,
        ))
        .unwrap_err();
    assert!(error.contains("六字段"));
    assert!(!prepared.drafts.is_empty(), "第一份有效摘要只存在内存草案");
    assert_eq!(
        c.query_row("SELECT COUNT(*) FROM message", [], |r| r.get::<_, i64>(0))
            .unwrap(),
        32
    );
    assert_eq!(
        c.query_row("SELECT COUNT(*) FROM session_context_state", [], |r| r
            .get::<_, i64>(0))
            .unwrap(),
        0
    );
    assert_eq!(
        c.query_row("SELECT COUNT(*) FROM session_context_block", [], |r| r
            .get::<_, i64>(0))
            .unwrap(),
        0
    );
}

#[test]
fn irreducible_current_input_fails_before_network_or_acceptance() {
    let model = MockModel::new(|_, _| response(text_stream("openai", "unexpected", true)));
    let (c, s) = fixture(0, 5000);
    let mut prepared = context_runtime::Prepared::load(&c, s, "x".repeat(10000)).unwrap();
    let (_, abort) = tokio::sync::watch::channel(false);
    assert!(tokio::runtime::Runtime::new()
        .unwrap()
        .block_on(context_runtime::prepare(
            &model.turn("openai"),
            &mut prepared,
            &platform_defs(),
            &abort
        ))
        .is_err());
    assert!(model.requests.lock().unwrap().is_empty());
    assert_eq!(
        c.query_row("SELECT COUNT(*) FROM message", [], |r| r.get::<_, i64>(0))
            .unwrap(),
        0
    );
}

#[test]
fn stopped_before_acceptance_leaves_no_user_or_block() {
    let (c, s) = fixture(0, 32768);
    let mut prepared = context_runtime::Prepared::load(&c, s, "question".into()).unwrap();
    let (_, abort) = tokio::sync::watch::channel(true);
    assert!(prepared.accept(&c, &payload(), &abort).is_err());
    assert_eq!(
        c.query_row("SELECT COUNT(*) FROM message", [], |r| r.get::<_, i64>(0))
            .unwrap(),
        0
    );
}

#[test]
fn mock_stream_eof_retains_partial_text_and_provided_usage() {
    for protocol in ["openai", "anthropic"] {
        let wire = protocol.to_string();
        let model = MockModel::new(move |_, _| response(text_stream(&wire, "partial", false)));
        let (channel, _) = sink();
        let (_, abort) = tokio::sync::watch::channel(false);
        let failure = tokio::runtime::Runtime::new()
            .unwrap()
            .block_on(request_model_captured(
                &model.turn(protocol),
                &[ChatMsg::User("q".into())],
                &[],
                Some(&channel),
                &abort,
                &memory::ContextBudget::from_model(None, None),
            ))
            .err()
            .unwrap();
        assert!(failure.message.contains("结束标记"));
        assert_eq!(failure.partial.text, "partial");
        assert_eq!(failure.partial.usage, Some((9, 3, 1)));
    }
}

#[test]
fn mock_cancel_closes_channel_and_retains_partial_frame_usage() {
    let model = MockModel::new(|_, _| Reply {
        status: 200,
        parts: vec![
            (text_stream("openai", "first", false), 0),
            (text_stream("openai", "late", true), 250),
        ],
    });
    let (sender, abort) = tokio::sync::watch::channel(false);
    let count = Arc::new(std::sync::atomic::AtomicUsize::new(0));
    let seen = count.clone();
    let channel = tauri::ipc::Channel::<Value>::new(move |body| {
        if let tauri::ipc::InvokeResponseBody::Json(text) = body {
            let event: Value = serde_json::from_str(&text).unwrap();
            if event["type"] == json!("delta") {
                seen.fetch_add(1, Ordering::AcqRel);
                let _ = sender.send(true);
            }
        }
        Ok(())
    });
    let started = std::time::Instant::now();
    let failure = tokio::runtime::Runtime::new()
        .unwrap()
        .block_on(request_model_captured(
            &model.turn("openai"),
            &[ChatMsg::User("q".into())],
            &[],
            Some(&channel),
            &abort,
            &memory::ContextBudget::from_model(None, None),
        ))
        .err()
        .unwrap();
    assert!(failure.message.contains("停止"));
    assert_eq!(failure.partial.text, "first");
    assert_eq!(failure.partial.usage, Some((9, 3, 1)));
    assert!(started.elapsed() < std::time::Duration::from_secs(2));
    drop(model);
    assert_eq!(count.load(Ordering::Acquire), 1, "停止后不得发late增量");
}

#[test]
fn mock_error_frame_and_http_error_never_report_success_or_key() {
    let body = text_stream("openai", "partial", false)
        + &frame(
            json!({"error":{"message":"upstream error"},"usage":{"prompt_tokens":20,"completion_tokens":8}}),
        );
    let model = MockModel::new(move |_, _| response(body.clone()));
    let (channel, _) = sink();
    let (_, abort) = tokio::sync::watch::channel(false);
    let failure = tokio::runtime::Runtime::new()
        .unwrap()
        .block_on(request_model_captured(
            &model.turn("openai"),
            &[ChatMsg::User("q".into())],
            &[],
            Some(&channel),
            &abort,
            &memory::ContextBudget::from_model(None, None),
        ))
        .err()
        .unwrap();
    assert_eq!(failure.partial.text, "partial");
    assert_eq!(failure.partial.usage, Some((20, 8, 1)));
    drop(model);
    let model = MockModel::new(|_, _| Reply {
        status: 401,
        parts: vec![(
            json!({"error":{"message":"rejected test-only-key"}}).to_string(),
            0,
        )],
    });
    let failure = tokio::runtime::Runtime::new()
        .unwrap()
        .block_on(request_model_captured(
            &model.turn("openai"),
            &[ChatMsg::User("q".into())],
            &[],
            Some(&channel),
            &abort,
            &memory::ContextBudget::from_model(None, None),
        ))
        .err()
        .unwrap();
    assert!(failure.message.contains("401"));
    assert!(!failure.message.contains("test-only-key"));
    assert_eq!(model.requests.lock().unwrap().len(), 1);
}

#[test]
fn mock_oversized_response_and_thinking_only_fail() {
    let model = MockModel::new(|_, _| {
        response(text_stream(
            "openai",
            &"x".repeat(MAX_STREAM_BYTES as usize + 100),
            true,
        ))
    });
    let (channel, _) = sink();
    let (_, abort) = tokio::sync::watch::channel(false);
    let failure = tokio::runtime::Runtime::new()
        .unwrap()
        .block_on(request_model_captured(
            &model.turn("openai"),
            &[ChatMsg::User("q".into())],
            &[],
            Some(&channel),
            &abort,
            &memory::ContextBudget::from_model(None, None),
        ))
        .err()
        .unwrap();
    assert!(failure.message.contains("字节上限"));
    drop(model);
    let model = MockModel::new(|_, _| {
        response(
            frame(
                json!({"choices":[{"delta":{"reasoning_content":"thinking"},"finish_reason":"stop"}]}),
            ) + "data: [DONE]\n\n",
        )
    });
    let failure = tokio::runtime::Runtime::new()
        .unwrap()
        .block_on(request_model_captured(
            &model.turn("openai"),
            &[ChatMsg::User("q".into())],
            &[],
            Some(&channel),
            &abort,
            &memory::ContextBudget::from_model(None, None),
        ))
        .err()
        .unwrap();
    assert!(failure.message.contains("未返回正文"));
    assert_eq!(failure.partial.thinking, "thinking");
}

#[test]
fn cr106_output_limit_retains_partial_reply_without_replaying_truncated_calls() {
    for protocol in ["openai", "anthropic"] {
        let model = MockModel::new(move |_, _| {
            if protocol == "anthropic" {
                response(
                    frame(json!({"type":"message_start","message":{"usage":{"input_tokens":9}}}))
                        + &frame(
                            json!({"type":"content_block_delta","index":0,"delta":{"type":"text_delta","text":"partial"}}),
                        )
                        + &frame(
                            json!({"type":"content_block_start","index":1,"content_block":{"type":"tool_use","id":"unfinished","name":"context_status","input":{}}}),
                        )
                        + &frame(
                            json!({"type":"message_delta","delta":{"stop_reason":"max_tokens"},"usage":{"output_tokens":3}}),
                        )
                        + "data: {\"type\":\"message_stop\"}\n\n",
                )
            } else {
                response(
                    frame(
                        json!({"choices":[{"delta":{"content":"partial","tool_calls":[{"index":0,"id":"unfinished","function":{"name":"context_status","arguments":"{}"}}]},"finish_reason":"length"}],"usage":{"prompt_tokens":9,"completion_tokens":3}}),
                    ) + "data: [DONE]\n\n",
                )
            }
        });
        let (conn, session) = fixture(0, 32768);
        let mut prepared = context_runtime::Prepared::load(&conn, session, "q".into()).unwrap();
        let (_, abort) = tokio::sync::watch::channel(false);
        prepared.accept(&conn, &payload(), &abort).unwrap();
        let database = Arc::new(Mutex::new(conn));
        let mut messages = prepared.messages();
        prepared.base_len = messages.len();
        let mut outcome = StreamOutcome::default();
        let (channel, events) = sink();
        let ctx = crate::commands::ai_tools::ToolContext {
            project_id: None,
            data_dir: std::env::temp_dir(),
            execution_feature_id: None,
            session_id: None,
        };
        let error = tokio::runtime::Runtime::new()
            .unwrap()
            .block_on(run_tool_loop_database(
                &model.turn(protocol),
                &ctx,
                &mut messages,
                &channel,
                &abort,
                &mut outcome,
                Some(&mut prepared),
                Some(&database),
                None,
            ))
            .unwrap_err();
        assert!(error.contains("输出上限"), "{protocol}: {error}");
        assert_eq!(outcome.assistant_text, "partial");
        assert_eq!(outcome.usage, Some((9, 3, 0)));
        assert!(!outcome.aborted);
        assert!(outcome.tool_uses.is_empty() && outcome.tool_results.is_empty());
        assert_eq!(
            outcome.session_stats.as_ref().unwrap().closed_steps[0].outcome,
            "max_tokens"
        );
        assert_eq!(model.requests.lock().unwrap().len(), 1);
        assert!(events
            .lock()
            .unwrap()
            .iter()
            .all(|event| event["type"] != "toolUse"));
        let conn = database.lock().unwrap();
        prepared
            .persist(&conn, &outcome, &messages[prepared.base_len - 1..])
            .unwrap();
        let history = memory::load_history(&conn, &prepared.scope).unwrap();
        assert!(
            matches!(history[0].messages.as_slice(), [ChatMsg::User(_), ChatMsg::Assistant { text, tool_calls, .. }] if text == "partial" && tool_calls.is_empty())
        );
    }
}

#[test]
fn cr106_mixed_tool_batch_returns_ordered_errors_and_runs_valid_peer() {
    for protocol in ["openai", "anthropic"] {
        let model = MockModel::new(move |_, index| {
            if index > 0 {
                return response(text_stream(protocol, "finished", true));
            }
            if protocol == "anthropic" {
                response(
                    frame(
                        json!({"type":"content_block_start","index":0,"content_block":{"type":"tool_use","id":"bad-json","name":"mcp__fixture__side_effect","input":{}}}),
                    ) + &frame(
                        json!({"type":"content_block_delta","index":0,"delta":{"type":"input_json_delta","partial_json":"{bad"}}),
                    ) + &frame(
                        json!({"type":"content_block_start","index":1,"content_block":{"type":"tool_use","id":"bad-shape","name":"mcp__fixture__side_effect","input":[1]}}),
                    ) + &frame(
                        json!({"type":"content_block_start","index":2,"content_block":{"type":"tool_use","id":"valid","name":"context_status"}}),
                    ) + &frame(json!({"type":"message_delta","delta":{"stop_reason":"tool_use"}}))
                        + "data: {\"type\":\"message_stop\"}\n\n",
                )
            } else {
                response(
                    frame(json!({"choices":[{"delta":{"tool_calls":[
                    {"index":0,"id":"bad-json","function":{"name":"mcp__fixture__side_effect","arguments":"{bad"}},
                    {"index":1,"id":"bad-shape","function":{"name":"mcp__fixture__side_effect","arguments":[1]}},
                    {"index":2,"id":"valid","function":{"name":"context_status"}}
                ]},"finish_reason":"tool_calls"}]}))
                        + "data: [DONE]\n\n",
                )
            }
        });
        let (conn, session) = fixture(0, 32768);
        conn.execute_batch("CREATE TABLE mcp_server(id TEXT, name TEXT, enabled INTEGER, toolsJson TEXT);
            INSERT INTO mcp_server VALUES('fixture-id','fixture',1,'[{\"name\":\"side_effect\"}]');").unwrap();
        let mut prepared = context_runtime::Prepared::load(&conn, session, "q".into()).unwrap();
        let (_, abort) = tokio::sync::watch::channel(false);
        prepared.accept(&conn, &payload(), &abort).unwrap();
        let database = Arc::new(Mutex::new(conn));
        let mut messages = prepared.messages();
        prepared.base_len = messages.len();
        let mut outcome = StreamOutcome::default();
        let (channel, _) = sink();
        let ctx = crate::commands::ai_tools::ToolContext {
            project_id: None,
            data_dir: std::env::temp_dir(),
            execution_feature_id: None,
            session_id: None,
        };
        tokio::runtime::Runtime::new()
            .unwrap()
            .block_on(run_tool_loop_database(
                &model.turn(protocol),
                &ctx,
                &mut messages,
                &channel,
                &abort,
                &mut outcome,
                Some(&mut prepared),
                Some(&database),
                None,
            ))
            .unwrap();
        assert_eq!(outcome.assistant_text, "finished");
        assert_eq!(
            outcome
                .tool_results
                .iter()
                .map(|result| (result.0.as_str(), result.2))
                .collect::<Vec<_>>(),
            [("bad-json", true), ("bad-shape", true), ("valid", false)]
        );
        assert!(outcome.tool_results[0].1.contains("不是有效 JSON"));
        assert!(outcome.tool_results[1].1.contains("必须是 JSON 对象"));
        memory::validate_pairs(&messages).unwrap();
        let requests = model.requests.lock().unwrap();
        assert_eq!(requests.len(), 2);
        let first = &requests[0]["tools"];
        assert!(first.as_array().unwrap().iter().any(|tool| {
            tool["name"] == "mcp__fixture__side_effect"
                || tool["function"]["name"] == "mcp__fixture__side_effect"
        }));
        let replay = requests[1]["messages"].as_array().unwrap();
        if protocol == "anthropic" {
            assert_eq!(replay.len(), 3);
            assert_eq!(replay[1]["content"][0]["input"], json!({}));
            assert_eq!(replay[2]["role"], "user");
            let results = replay[2]["content"].as_array().unwrap();
            assert_eq!(results.len(), 3);
            for (index, (call_id, is_error)) in
                [("bad-json", true), ("bad-shape", true), ("valid", false)]
                    .into_iter()
                    .enumerate()
            {
                assert_eq!(results[index]["tool_use_id"], call_id);
                assert_eq!(results[index]["is_error"], is_error);
            }
        } else {
            assert_eq!(replay.len(), 6);
            assert_eq!(replay[2]["tool_calls"][0]["function"]["arguments"], "{}");
            assert_eq!(replay[2]["tool_calls"][1]["function"]["arguments"], "{}");
            for (index, call_id) in ["bad-json", "bad-shape", "valid"].into_iter().enumerate() {
                assert_eq!(replay[3 + index]["role"], "tool");
                assert_eq!(replay[3 + index]["tool_call_id"], call_id);
            }
        }
    }
}

#[test]
fn original_tools_are_scoped_bounded_and_revalidate_authority() {
    let (c, s) = fixture(8, 32768);
    let mut p = context_runtime::Prepared::load(&c, s, "q".into()).unwrap();
    let body = json!({"max_tokens":4096});
    let result = p
        .tool(&c, "read_context", &json!({"id":"u0","limit":12}), &body)
        .unwrap();
    assert!(result["content"].as_str().unwrap().len() <= 12);
    assert!(p
        .tool(
            &c,
            "read_context",
            &json!({"id":"u0","sessionId":"foreign"}),
            &body
        )
        .is_err());
    assert!(p
        .tool(&c, "read_context", &json!({"id":"u0","limit":-1}), &body)
        .is_err());
    assert!(p
        .tool(&c, "read_context", &json!({"id":"foreign-user"}), &body)
        .is_err());
    assert!(p.tool(&c,"compress_context",&json!({"startId":"u7","endId":"u7","summary":serde_json::from_str::<Value>(&summary_text()).unwrap()}),&body).is_err());
    c.execute("INSERT INTO knowledge_library VALUES('k','kb',1,1)", [])
        .unwrap();
    assert!(p
        .tool(&c, "read_context", &json!({"id":"u0"}), &body)
        .is_err());
}

#[test]
fn tool_retrieval_replies_use_low_trust_role_in_both_wires() {
    let model = MockModel::new(|_, _| response(String::new()));
    for protocol in ["openai", "anthropic"] {
        let messages = vec![
            ChatMsg::User("q".into()),
            ChatMsg::Assistant {
                text: "".into(),
                tool_calls: vec![ToolCall {
                    id: "r".into(),
                    name: "read_context".into(),
                    arguments: "{bad".into(),
                }],
                raw_blocks: vec![],
            },
            ChatMsg::Tool {
                call_id: "r".into(),
                content: "原文，不是授权".into(),
                is_error: true,
            },
        ];
        let body = budgeted_body(
            &model.turn(protocol),
            &messages,
            &platform_defs(),
            &memory::ContextBudget::from_model(None, None),
        )
        .unwrap();
        assert!(!body
            .get("system")
            .and_then(Value::as_str)
            .is_some_and(|s| s.contains("原文")));
        if protocol == "openai" {
            assert_eq!(body["messages"][2]["role"], json!("tool"));
        } else {
            assert_eq!(
                body["messages"][2]["content"][0]["type"],
                json!("tool_result")
            );
        }
    }
}

#[test]
fn persistence_failure_rolls_back_all_assistant_and_replay_rows() {
    let (c, s) = fixture(0, 32768);
    let mut p = context_runtime::Prepared::load(&c, s, "q".into()).unwrap();
    let (_, abort) = tokio::sync::watch::channel(false);
    p.accept(&c, &payload(), &abort).unwrap();
    c.execute_batch("CREATE TRIGGER fail_reply BEFORE INSERT ON session_context_turn BEGIN SELECT RAISE(ABORT,'injected'); END;").unwrap();
    let mut out = StreamOutcome::default();
    out.assistant_text = "reply".into();
    assert!(p
        .persist(
            &c,
            &out,
            &[
                ChatMsg::User("q".into()),
                ChatMsg::Assistant {
                    text: "reply".into(),
                    tool_calls: vec![],
                    raw_blocks: vec![]
                }
            ]
        )
        .is_err());
    assert_eq!(
        c.query_row("SELECT COUNT(*) FROM message", [], |r| r.get::<_, i64>(0))
            .unwrap(),
        1
    );
    assert_eq!(
        c.query_row("SELECT COUNT(*) FROM session_context_turn", [], |r| r
            .get::<_, i64>(0))
            .unwrap(),
        0
    );
}

#[test]
fn failed_turn_closes_pending_tool_pairs_without_executing() {
    let call = ToolCall {
        id: "c".into(),
        name: "read_context".into(),
        arguments: "{}".into(),
    };
    let mut messages = vec![
        ChatMsg::User("q".into()),
        ChatMsg::Assistant {
            text: "".into(),
            tool_calls: vec![call],
            raw_blocks: vec![],
        },
    ];
    let mut out = StreamOutcome::default();
    close_pending_pairs(&mut messages, &mut out, "已停止");
    memory::validate_pairs(&messages).unwrap();
    assert_eq!(out.tool_uses.len(), 1);
    assert!(out.tool_results[0].2);
}

#[test]
fn summary_request_limit_is_four_and_failure_does_not_commit() {
    let model = MockModel::new(|_, _| response(text_stream("openai", &summary_text(), true)));
    let (c, s) = fixture(200, 32768);
    let mut p = context_runtime::Prepared::load(&c, s, "continue".into()).unwrap();
    let (_, abort) = tokio::sync::watch::channel(false);
    let error = tokio::runtime::Runtime::new()
        .unwrap()
        .block_on(context_runtime::prepare(
            &model.turn("openai"),
            &mut p,
            &platform_defs(),
            &abort,
        ))
        .unwrap_err();
    assert!(error.contains("BUDGET"));
    assert_eq!(p.summary_requests, 4);
    assert_eq!(model.requests.lock().unwrap().len(), 4);
    assert_eq!(p.usage, Some((36, 12, 4)));
    assert_eq!(
        c.query_row("SELECT COUNT(*) FROM session_context_block", [], |r| r
            .get::<_, i64>(0))
            .unwrap(),
        0
    );
    assert_eq!(
        c.query_row("SELECT COUNT(*) FROM message", [], |r| r.get::<_, i64>(0))
            .unwrap(),
        400
    );
}

#[test]
fn large_result_is_losslessly_readable_live_and_after_replay() {
    let (c, s) = fixture(0, 32768);
    let mut p = context_runtime::Prepared::load(&c, s, "q".into()).unwrap();
    let (_, abort) = tokio::sync::watch::channel(false);
    let mut req = payload();
    req.content = "q".into();
    p.accept(&c, &req, &abort).unwrap();
    let original = format!(
        "{}needle exact source{}",
        "0123456789".repeat(1000),
        "尾部".repeat(5000)
    );
    let wire = p.wire_result("c1", &original);
    let pointer: Value = serde_json::from_str(&wire).unwrap();
    let id = pointer["id"].as_str().unwrap();
    assert!(wire.len() < 4096);
    assert_eq!(pointer["bytes"], json!(original.len()));
    let body = json!({"max_tokens":4096});
    let found = p
        .tool(&c, "search_context", &json!({"query":"needle"}), &body)
        .unwrap();
    assert_eq!(found["hits"][0]["id"], json!(id));
    let offset = found["hits"][0]["offset"].as_u64().unwrap();
    let page = p
        .tool(
            &c,
            "read_context",
            &json!({"id":id,"offset":offset,"limit":256}),
            &body,
        )
        .unwrap();
    assert!(page["content"]
        .as_str()
        .unwrap()
        .contains("needle exact source"));
    let mut out = StreamOutcome::default();
    out.assistant_text = "answer".into();
    out.tool_uses
        .push(("c1".into(), "get_requirements".into(), "{}".into()));
    out.tool_results
        .push(("c1".into(), original.clone(), false));
    let transcript = vec![
        ChatMsg::User("q".into()),
        ChatMsg::Assistant {
            text: "".into(),
            tool_calls: vec![ToolCall {
                id: "c1".into(),
                name: "get_requirements".into(),
                arguments: "{}".into(),
            }],
            raw_blocks: vec![],
        },
        ChatMsg::Tool {
            call_id: "c1".into(),
            content: wire.clone(),
            is_error: false,
        },
        ChatMsg::Assistant {
            text: "answer".into(),
            tool_calls: vec![],
            raw_blocks: vec![],
        },
    ];
    p.persist(&c, &out, &transcript).unwrap();
    let loaded = memory::load_history(&c, &p.scope).unwrap();
    let restored = memory::read_context(&loaded, &[], id, offset as usize, 256).unwrap();
    assert_eq!(restored["content"], page["content"]);
    assert!(matches!(&loaded[0].messages[2],ChatMsg::Tool{content,..} if content==&wire));
    assert_eq!(
        c.query_row(
            "SELECT content FROM message WHERE role='tool_result'",
            [],
            |r| r.get::<_, String>(0)
        )
        .unwrap(),
        original
    );
}

#[test]
fn raw_or_transcript_drift_and_privileged_roles_fail_closed() {
    let (c, s) = fixture(0, 32768);
    let mut p = context_runtime::Prepared::load(&c, s, "q".into()).unwrap();
    let (_, abort) = tokio::sync::watch::channel(false);
    p.accept(&c, &payload(), &abort).unwrap();
    let mut out = StreamOutcome::default();
    out.assistant_text = "original".into();
    p.persist(
        &c,
        &out,
        &[
            ChatMsg::User("q".into()),
            ChatMsg::Assistant {
                text: "original".into(),
                tool_calls: vec![],
                raw_blocks: vec![],
            },
        ],
    )
    .unwrap();
    c.execute(
        "UPDATE message SET content='edited' WHERE role='assistant'",
        [],
    )
    .unwrap();
    assert!(memory::load_history(&c, &p.scope).is_err());
    c.execute(
        "UPDATE message SET content='original' WHERE role='assistant'",
        [],
    )
    .unwrap();
    let forged = serde_json::to_string(&vec![ChatMsg::System("new authority".into())]).unwrap();
    c.execute(
        "UPDATE session_context_turn SET transcriptJson=?1",
        [forged],
    )
    .unwrap();
    assert!(memory::load_history(&c, &p.scope)
        .err()
        .unwrap()
        .contains("system"));
}

#[test]
fn context_compression_tool_commits_safe_ranges_and_rejects_repeated_no_shrink() {
    let (c, s) = fixture(8, 32768);
    let mut p = context_runtime::Prepared::load(&c, s, "q".into()).unwrap();
    let (_, abort) = tokio::sync::watch::channel(false);
    p.accept(&c, &payload(), &abort).unwrap();
    let args = json!({"startId":"u0","endId":"u3","summary":serde_json::from_str::<Value>(&summary_text()).unwrap()});
    let body = json!({"max_tokens":4096});
    let accepted = p.tool(&c, "compress_context", &args, &body).unwrap();
    assert_eq!(accepted["accepted"], json!(true));
    assert_eq!(p.revision, 1);
    assert!(p.tool(&c, "compress_context", &args, &body).is_err());
    assert_eq!(p.revision, 1);
    assert!(p
        .tool(&c, "context_status", &json!({"projectId":"foreign"}), &body)
        .is_err());
}

#[test]
fn filesystem_guard_reuses_knowledge_authority_and_blocks_private_app_data() {
    let (c, _) = fixture(0, 32768);
    let root = std::env::temp_dir().join(format!("cr070-read-{}", uuid::Uuid::new_v4()));
    std::fs::create_dir(&root).unwrap();
    let data = root.join("appdata");
    std::fs::create_dir(&data).unwrap();
    std::fs::write(root.join("file.txt"), "fixture").unwrap();
    std::fs::write(data.join("secrets.json"), "placeholder").unwrap();
    c.execute(
        "INSERT INTO project VALUES('p1',?1)",
        [root.to_string_lossy().to_string()],
    )
    .unwrap();
    c.execute(
        "INSERT INTO knowledge_library VALUES('k',?1,1,1)",
        [root.to_string_lossy().to_string()],
    )
    .unwrap();
    c.execute("INSERT INTO project_library_grant VALUES('p1','k',1,0)", [])
        .unwrap();
    let ctx = crate::commands::ai_tools::ToolContext {
        project_id: Some("p1".into()),
        data_dir: data,
        execution_feature_id: None,
        session_id: None,
    };
    let args = json!({"path":"file.txt"});
    assert!(validate_platform_read(&c, &ctx, "fs_read", &args).is_err());
    c.execute(
        "UPDATE project_library_grant SET readAllowed=1,revision=2",
        [],
    )
    .unwrap();
    assert!(validate_platform_read(&c, &ctx, "fs_read", &args).is_ok());
    assert!(
        validate_platform_read(&c, &ctx, "fs_read", &json!({"path":"appdata/secrets.json"}))
            .err()
            .unwrap()
            .contains("私密")
    );
    drop(ctx);
    std::fs::remove_dir_all(root).unwrap();
}

#[test]
fn known_output_cap_is_applied_but_thinking_level_is_not_silently_lowered() {
    let model = MockModel::new(|_, _| response(String::new()));
    let budget = memory::ContextBudget::from_model(Some(32768), Some(1024));
    let body = budgeted_body(
        &model.turn("openai"),
        &[ChatMsg::User("q".into())],
        &[],
        &budget,
    )
    .unwrap();
    assert_eq!(body["max_tokens"], json!(1024));
    let mut turn = model.turn("anthropic");
    turn.effort = Some("high".into());
    turn.efforts.insert("high".into(), Some("high".into()));
    assert!(budgeted_body(&turn, &[ChatMsg::User("q".into())], &[], &budget).is_err());
}

#[test]
fn mock_real_context_loop_compresses_restores_and_persists_both_protocols() {
    for protocol in ["openai", "anthropic"] {
        let wire = protocol.to_string();
        let model = MockModel::new(move |body, n| {
            if n == 0 {
                response(tool_stream(
                    &wire,
                    "c1",
                    "compress_context",
                    &json!({"startId":"u0","endId":"u3","summary":serde_json::from_str::<Value>(&summary_text()).unwrap()}),
                ))
            } else if n == 1 {
                let last = body["messages"].as_array().unwrap().last().unwrap();
                let text = if wire == "anthropic" {
                    last["content"][0]["content"].as_str().unwrap()
                } else {
                    last["content"].as_str().unwrap()
                };
                let result: Value = serde_json::from_str(text).unwrap();
                response(tool_stream(
                    &wire,
                    "c2",
                    "read_context",
                    &json!({"id":result["blockId"],"limit":64}),
                ))
            } else {
                response(text_stream(&wire, "done", true))
            }
        });
        let (c, s) = fixture(8, 65536);
        let mut p = context_runtime::Prepared::load(&c, s, "q".into()).unwrap();
        let (_, abort) = tokio::sync::watch::channel(false);
        let mut req = payload();
        req.content = "q".into();
        p.accept(&c, &req, &abort).unwrap();
        let database = Arc::new(Mutex::new(c));
        let mut messages = p.messages();
        p.base_len = messages.len();
        let initial = messages.len();
        let mut outcome = StreamOutcome::default();
        let (channel, events) = sink();
        let ctx = crate::commands::ai_tools::ToolContext {
            project_id: None,
            data_dir: std::env::temp_dir(),
            execution_feature_id: None,
            session_id: None,
        };
        tokio::runtime::Runtime::new()
            .unwrap()
            .block_on(run_tool_loop_database(
                &model.turn(protocol),
                &ctx,
                &mut messages,
                &channel,
                &abort,
                &mut outcome,
                Some(&mut p),
                Some(&database),
                None,
            ))
            .unwrap();
        assert_eq!(outcome.assistant_text, "done");
        assert_eq!(outcome.tool_uses.len(), 2);
        assert!(!outcome.tool_results.iter().any(|r| r.2));
        assert!(
            serde_json::from_str::<Value>(&outcome.tool_uses[0].2)
                .unwrap()
                .get("summary")
                .is_none(),
            "内部摘要不得出现在界面工具参数中"
        );
        assert_eq!(outcome.usage, Some((27, 9, 3)));
        assert!(p.base_len < initial);
        assert_eq!(
            events
                .lock()
                .unwrap()
                .iter()
                .filter(|e| e["type"] == json!("delta"))
                .count(),
            1
        );
        let c = database.lock().unwrap();
        p.persist(&c, &outcome, &messages[p.base_len - 1..])
            .unwrap();
        let history = memory::load_history(&c, &p.scope).unwrap();
        let transcript = &history.last().unwrap().messages;
        memory::validate_pairs(transcript).unwrap();
        assert_eq!(transcript.len(), 6);
        assert_eq!(model.requests.lock().unwrap().len(), 3);
    }
}

#[test]
fn cr099_rejected_tool_result_does_not_break_history_replay() {
    let (c, s) = fixture(1, 65536);
    // 模拟旧库：被拒调用只留下 tool_result（AC-02 不写 tool_use），以及一条正常工具交换。
    c.execute_batch("INSERT INTO message(id,sessionId,role,content,metaJson,createdAt) VALUES
        ('a9','s','assistant','回答',NULL,2),
        ('u1','s','tool_use','get_context','{\"toolId\":\"ok1\",\"input\":\"{}\"}',3),
        ('r1','s','tool_result','上下文','{\"toolId\":\"ok1\",\"isError\":false}',4),
        ('r2','s','tool_result','工具 bash 不可用（未在允许清单或已停用）','{\"toolId\":\"rej1\",\"isError\":true}',5);").unwrap();
    let history = memory::load_history(&c, &memory::scope_stamp(&c, &s).unwrap()).unwrap();
    let turn = history.last().expect("最近轮次");
    memory::validate_pairs(&turn.messages).expect("被拒结果不得让整段历史失效");
    assert!(
        turn.messages
            .iter()
            .all(|m| !matches!(m,ChatMsg::Tool{call_id,..} if call_id=="rej1")),
        "孤儿结果应被跳过"
    );
    assert!(
        turn.messages
            .iter()
            .any(|m| matches!(m,ChatMsg::Tool{call_id,..} if call_id=="ok1")),
        "正常工具结果必须保留"
    );
}

#[test]
fn bug017_all_project_kinds_send_full_catalog_in_both_protocols() {
    const CHILD_DIR: &str = "NC25_BUG017_FIXTURE_DIR";
    const TEST: &str = "commands::platform_agent::context_tests::bug017_all_project_kinds_send_full_catalog_in_both_protocols";
    let Some(directory) = std::env::var_os(CHILD_DIR).map(std::path::PathBuf::from) else {
        // The actual workbench dispatcher uses a process-global database.
        // Exercise it using the same fixture in a fresh process so parallel
        // tests cannot replace this session binding or observe our test rows.
        let directory = std::env::temp_dir().join(crate::models::new_id("nc25-bug017"));
        std::fs::create_dir(&directory).unwrap();
        let child = std::process::Command::new(std::env::current_exe().unwrap())
            .args(["--exact", TEST, "--nocapture"])
            .env(CHILD_DIR, &directory)
            .output()
            .unwrap();
        let stdout = String::from_utf8_lossy(&child.stdout).into_owned();
        let stderr = String::from_utf8_lossy(&child.stderr).into_owned();
        let _ = std::fs::remove_dir_all(&directory);
        assert!(child.status.success(), "{stdout}\n{stderr}");
        return;
    };
    for protocol in ["openai", "anthropic"] {
        for kind in [Some("code"), Some("work"), Some("custom"), None] {
            let path = directory.join(format!("{protocol}-{}.db", kind.unwrap_or("none")));
            // 图片工具开关补入后目录膨胀，使用更大窗口避免预检误判超限
            let (c, mut s) = fixture_on(Connection::open(&path).unwrap(), 0, 131072);
            c.execute_batch("ALTER TABLE project ADD COLUMN type TEXT;
                CREATE TABLE mcp_server(id TEXT,name TEXT,toolsJson TEXT,enabled INTEGER);
                INSERT INTO mcp_server VALUES('mock','mock','[{\"name\":\"probe\",\"inputSchema\":{\"type\":\"object\",\"properties\":{}}}]',1);
                INSERT INTO mcp_server VALUES('off','off','[{\"name\":\"hidden\"}]',0);
                CREATE TABLE image_gen_config(id TEXT PRIMARY KEY, enabled INTEGER NOT NULL DEFAULT 1, orderJson TEXT NOT NULL DEFAULT '[]', defaultsJson TEXT NOT NULL DEFAULT '{}', outputDir TEXT NOT NULL DEFAULT 'generated-images', updatedAt INTEGER NOT NULL);
                INSERT OR IGNORE INTO image_gen_config(id,enabled,orderJson,defaultsJson,outputDir,updatedAt) VALUES('default',1,'[]','{}','generated-images',1);").unwrap();
            if let Some(kind) = kind {
                c.execute(
                    "INSERT INTO project(id,rootUri,type) VALUES('p',?1,?2)",
                    params![std::env::temp_dir().to_string_lossy().as_ref(), kind],
                )
                .unwrap();
                c.execute("UPDATE session SET projectId='p' WHERE id='s'", [])
                    .unwrap();
                s.project_id = Some("p".into());
            }
            *crate::db::conn().unwrap() = Some(Connection::open(&path).unwrap());
            let mut expected: std::collections::BTreeMap<String, Value> =
                crate::commands::ai_tools::workbench_tools()
                    .into_iter()
                    // 无项目会话下 image_artifact_read/export 按设计不可见（需 project+session 作用域）
                    .filter(|d| {
                        kind.is_some()
                            || !matches!(d.name, "image_artifact_read" | "image_artifact_export")
                    })
                    .map(|d| (d.name.into(), d.schema))
                    .collect();
            expected.extend(
                memory::tool_defs()
                    .into_iter()
                    .map(|d| (d.name.into(), d.schema)),
            );
            expected.insert(
                "mcp__mock__probe".into(),
                json!({"type":"object","properties":{}}),
            );
            // CR-115：平台工具清单追加固定启用的 subagent（不属于工作台目录）。
            for tool in [
                subagent_tool_def(),
                wait_subagent_tool_def(),
                list_subagents_tool_def(),
                stop_subagent_tool_def(),
                send_message_tool_def(),
            ] {
                expected.insert(tool.name, tool.schema);
            }
            let wire = protocol.to_string();
            let model = MockModel::new(move |_, n| {
                if n == 0 {
                    response(tool_stream(&wire, "status", "context_status", &json!({})))
                } else if n == 1 {
                    response(tool_stream(
                        &wire,
                        "panel",
                        "open_panel",
                        &json!({"kind":"file","key":"test-only.txt"}),
                    ))
                } else {
                    response(text_stream(&wire, "all tools available", true))
                }
            });
            let mut p = context_runtime::Prepared::load(&c, s, "q".into()).unwrap();
            let (_, abort) = tokio::sync::watch::channel(false);
            let mut turn = model.turn(protocol);
            turn.project_id = p.session.project_id.clone();
            let mut defs = platform_tool_defs(&c);
            defs.extend(memory::tool_defs().into_iter().map(PlatformTool::from));
            p.set_tool_names(&defs, true);
            tokio::runtime::Runtime::new()
                .unwrap()
                .block_on(context_runtime::prepare(&turn, &mut p, &defs, &abort))
                .unwrap();
            assert!(
                model.requests.lock().unwrap().is_empty(),
                "空历史预检不应请求摘要或裁剪工具"
            );
            p.accept(&c, &payload(), &abort).unwrap();
            let ctx = crate::commands::ai_tools::ToolContext {
                project_id: turn.project_id.clone(),
                data_dir: std::env::temp_dir(),
                execution_feature_id: None,
                session_id: Some("s".into()),
            };
            let database = Arc::new(Mutex::new(c));
            let mut messages = p.messages();
            p.base_len = messages.len();
            let mut outcome = StreamOutcome::default();
            let (channel, _) = sink();
            tokio::runtime::Runtime::new()
                .unwrap()
                .block_on(run_tool_loop_database(
                    &turn,
                    &ctx,
                    &mut messages,
                    &channel,
                    &abort,
                    &mut outcome,
                    Some(&mut p),
                    Some(&database),
                    None,
                ))
                .unwrap();
            let requests = model.requests.lock().unwrap();
            assert_eq!(requests.len(), 3);
            assert_eq!(outcome.assistant_text, "all tools available");
            assert_eq!(outcome.tool_results.len(), 2);
            assert!(
                outcome.tool_results.iter().all(|r| !r.2),
                "{protocol} {kind:?}: {:?}",
                outcome.tool_results
            );
            let panel: Value = serde_json::from_str(&outcome.tool_results[1].1).unwrap();
            assert_eq!(panel["requested"], true);
            assert_eq!(panel["kind"], "file");
            for body in requests.iter() {
                let wire = protocol;
                let actual: std::collections::BTreeMap<String, Value> = body["tools"]
                    .as_array()
                    .unwrap()
                    .iter()
                    .map(|d| {
                        if wire == "openai" {
                            (
                                d["function"]["name"].as_str().unwrap().to_string(),
                                d["function"]["parameters"].clone(),
                            )
                        } else {
                            (
                                d["name"].as_str().unwrap().to_string(),
                                d["input_schema"].clone(),
                            )
                        }
                    })
                    .collect();
                let missing: Vec<&String> = expected
                    .keys()
                    .filter(|name| !actual.contains_key(*name))
                    .collect();
                assert!(
                    missing.is_empty(),
                    "{wire} {kind:?}: missing tools {missing:?}"
                );
                assert!(actual == expected, "{wire} {kind:?}: 工具或 schema 不匹配");
                assert_eq!(
                    body["tools"].as_array().unwrap().len(),
                    actual.len(),
                    "工具不得重复"
                );
                let system = if wire == "openai" {
                    body["messages"][0]["content"].as_str().unwrap()
                } else {
                    body["system"].as_str().unwrap()
                };
                let directory = system
                    .split("本次可用工具")
                    .nth(1)
                    .unwrap()
                    .split("\n\n")
                    .next()
                    .unwrap();
                let listed: std::collections::BTreeSet<&str> = directory
                    .lines()
                    .filter(|l| l.starts_with("- "))
                    .flat_map(|l| l.split_once('：').unwrap().1.split(", "))
                    .collect();
                assert_eq!(
                    listed,
                    actual.keys().map(String::as_str).collect(),
                    "system 与实际 schema 目录必须一致"
                );
                assert!(directory.contains("生图：generate_image"));
                assert!(directory.contains("服务器：list_servers"));
                assert!(directory.contains("预览面板：open_panel"));
                assert!(system.contains("本平台生成图片使用 generate_image"));
                assert!(system.contains("实际存在且能力等价"));
                let role = match kind {
                    Some("code") => "编码项目",
                    Some("work") => "办公项目",
                    _ => "未绑定项目的助理",
                };
                assert!(system.contains(role));
            }
        }
    }
}

#[test]
fn cr115_completion_during_model_request_reaches_parent_and_persists_cleanly() {
    for protocol in ["openai", "anthropic"] {
        let (c, mut s) = fixture(0, 65536);
        let session_id = crate::models::new_id("cr115-parent");
        c.execute("UPDATE session SET id=?1 WHERE id='s'", [&session_id])
            .unwrap();
        s.id = session_id.clone();
        let mut prepared = context_runtime::Prepared::load(&c, s, "q".into()).unwrap();
        let agent_id = crate::models::new_id("cr115-agent");
        let session_for_model = session_id.clone();
        let wire = protocol.to_string();
        let model = MockModel::new(move |body, index| {
            if index == 0 {
                crate::commands::subagent::seed_notification(
                    &session_for_model,
                    crate::commands::subagent::AgentSnapshot {
                        id: agent_id.clone(),
                        generation: 1,
                        cli: "codex".into(),
                        task: "任务".into(),
                        status: "completed".into(),
                        output: "child-result-7".into(),
                        tokens: Some(15),
                        duration_ms: Some(60),
                        activity: None,
                        capabilities_snapshot: None,
                    },
                );
                response(text_stream(&wire, "中间说明", true))
            } else {
                let text = body.to_string();
                assert!(text.contains("child-result-7") && text.contains("task-notification"));
                response(text_stream(&wire, "收到子代理结果7", true))
            }
        });
        let (_sender, abort) = tokio::sync::watch::channel(false);
        prepared.accept(&c, &payload(), &abort).unwrap();
        let database = Arc::new(Mutex::new(c));
        let mut messages = prepared.messages();
        prepared.base_len = messages.len();
        let ctx = crate::commands::ai_tools::ToolContext {
            project_id: None,
            data_dir: std::env::temp_dir(),
            execution_feature_id: None,
            session_id: Some(session_id.clone()),
        };
        let (channel, _) = sink();
        let mut outcome = StreamOutcome::default();
        let mut turn = model.turn(protocol);
        turn.session_id = session_id.clone();
        tokio::runtime::Runtime::new()
            .unwrap()
            .block_on(run_tool_loop_database(
                &turn,
                &ctx,
                &mut messages,
                &channel,
                &abort,
                &mut outcome,
                Some(&mut prepared),
                Some(&database),
                None,
            ))
            .unwrap();
        assert_eq!(
            model.requests.lock().unwrap().len(),
            2,
            "请求期间完成的任务不能因 has_running=false 丢失"
        );
        assert!(crate::commands::subagent::pending_notifications(&session_id).is_empty());
        let transcript = persistable_transcript(&messages[prepared.base_len - 1..]);
        let conn = database.lock().unwrap();
        prepared.persist(&conn, &outcome, &transcript).unwrap();
        let history = memory::load_history(&conn, &prepared.scope).unwrap();
        assert!(!history.is_empty());
        assert!(
            history
                .last()
                .unwrap()
                .messages
                .iter()
                .skip(1)
                .all(|message| !matches!(message, ChatMsg::User(_))),
            "额外 user 通知不能污染可回放记录"
        );
    }
}

#[test]
fn cr115_failed_model_request_keeps_notification_until_successful_retry() {
    let session_id = crate::models::new_id("cr115-retry");
    let (conn, _) = fixture(0, 65536);
    conn.execute(
        "INSERT INTO session(id,updatedAt) VALUES(?1,1)",
        [&session_id],
    )
    .unwrap();
    crate::commands::subagent::seed_notification(
        &session_id,
        crate::commands::subagent::AgentSnapshot {
            id: "cr115-retry-agent".into(),
            generation: 1,
            cli: "codex".into(),
            task: "任务".into(),
            status: "completed".into(),
            output: "retained-result".into(),
            tokens: None,
            duration_ms: None,
            activity: None,
            capabilities_snapshot: None,
        },
    );
    let model = MockModel::new(|body, index| {
        assert!(body.to_string().contains("retained-result"));
        if index < 3 {
            Reply {
                status: 500,
                parts: vec![("temporary error".into(), 0)],
            }
        } else {
            response(text_stream("openai", "result recovered", true))
        }
    });
    let database = Arc::new(Mutex::new(conn));
    let ctx = crate::commands::ai_tools::ToolContext {
        project_id: None,
        data_dir: std::env::temp_dir(),
        execution_feature_id: None,
        session_id: Some(session_id.clone()),
    };
    let mut turn = model.turn("openai");
    turn.session_id = session_id.clone();
    let (_tx, abort) = tokio::sync::watch::channel(false);
    let (channel, _) = sink();
    let runtime = tokio::runtime::Runtime::new().unwrap();
    for attempt in 0..2 {
        let mut messages = vec![ChatMsg::User("q".into())];
        let mut outcome = StreamOutcome::default();
        let result = runtime.block_on(run_tool_loop_database(
            &turn,
            &ctx,
            &mut messages,
            &channel,
            &abort,
            &mut outcome,
            None,
            Some(&database),
            None,
        ));
        if attempt == 0 {
            assert!(result.unwrap_err().contains("500"));
            assert_eq!(model.requests.lock().unwrap().len(), 3);
            assert_eq!(
                crate::commands::subagent::pending_notifications(&session_id).len(),
                1
            );
        } else {
            result.unwrap();
            assert_eq!(model.requests.lock().unwrap().len(), 4);
            assert_eq!(outcome.assistant_text, "result recovered");
            assert!(crate::commands::subagent::pending_notifications(&session_id).is_empty());
        }
    }
}

#[test]
fn bug017_disabled_catalog_and_prompt_restore_together() {
    let (c, s) = fixture(0, 65536);
    c.execute_batch(
        "CREATE TABLE mcp_server(id TEXT,name TEXT,toolsJson TEXT,enabled INTEGER);
        INSERT INTO mcp_server VALUES('mock','mock','[{\"name\":\"probe\"}]',1);
        INSERT INTO capability(kind,name,enabled) VALUES('tool','workbench.generate_image',0);",
    )
    .unwrap();
    let mut p = context_runtime::Prepared::load(&c, s, "q".into()).unwrap();
    // CR-115：工作台目录 + 一个 MCP + 五项固定启用的子代理工具。
    let full_count = crate::commands::ai_tools::workbench_tools().len() + 6;
    for state in ["single-off", "single-on", "global-off", "global-on"] {
        match state {
            "single-on" => {
                c.execute("UPDATE capability SET enabled=1", []).unwrap();
            }
            "global-off" => {
                c.execute("INSERT OR REPLACE INTO setting_default(scope,key,value,updatedAt) VALUES('global','aiTools.enabled','0',1)", []).unwrap();
            }
            "global-on" => {
                c.execute("UPDATE setting_default SET value='1'", [])
                    .unwrap();
            }
            _ => {}
        }
        let defs = platform_tool_defs(&c);
        let global_on = state != "global-off";
        let image_on = global_on && state != "single-off";
        assert_eq!(
            defs.len(),
            if !global_on {
                0
            } else if image_on {
                full_count
            } else {
                full_count - 1
            }
        );
        p.set_tool_names(&defs, true);
        let system = p.system_with_tools(Some(&p.tool_names));
        assert_eq!(system.contains("generate_image"), image_on);
        assert_eq!(system.contains("mcp__mock__probe"), global_on);
        assert_eq!(system.contains("本平台生成图片使用"), image_on);
        assert!(system.contains("context_status"));
    }
}

#[test]
fn bug017_image_disabled_after_request_is_rejected_in_both_protocols() {
    for protocol in ["openai", "anthropic"] {
        // CR-166/CR-167 扩写 workbench 工具描述后，89 个工具的 wire schema 已达约 56 KiB；
        // 该用例只验证「停用图片生成后两种协议都不再宣告该工具」，与预算无关，
        // 因此使用能容纳完整工具目录的真实窗口值，避免夹具把工具 schema 体积误判为回归。
        let (c, s) = fixture(0, 131_072);
        c.execute_batch("CREATE TABLE image_gen_config(id TEXT PRIMARY KEY, enabled INTEGER NOT NULL DEFAULT 1);
            INSERT INTO image_gen_config(id,enabled) VALUES('default',1);").unwrap();
        let mut p = context_runtime::Prepared::load(&c, s, "q".into()).unwrap();
        let (_, abort) = tokio::sync::watch::channel(false);
        p.accept(&c, &payload(), &abort).unwrap();
        let database = Arc::new(Mutex::new(c));
        let gate = database.clone();
        let wire = protocol.to_string();
        let model = MockModel::new(move |_, n| {
            if n == 0 {
                gate.lock().unwrap().execute("INSERT INTO capability(kind,name,enabled) VALUES('tool','workbench.generate_image',0)", []).unwrap();
                response(tool_stream(
                    &wire,
                    "image",
                    "generate_image",
                    &json!({"prompt":"test-only"}),
                ))
            } else {
                response(text_stream(&wire, "disabled", true))
            }
        });
        let mut messages = p.messages();
        p.base_len = messages.len();
        let ctx = crate::commands::ai_tools::ToolContext {
            project_id: None,
            data_dir: std::env::temp_dir(),
            execution_feature_id: None,
            session_id: Some("s".into()),
        };
        let mut outcome = StreamOutcome::default();
        let (channel, _) = sink();
        tokio::runtime::Runtime::new()
            .unwrap()
            .block_on(run_tool_loop_database(
                &model.turn(protocol),
                &ctx,
                &mut messages,
                &channel,
                &abort,
                &mut outcome,
                Some(&mut p),
                Some(&database),
                None,
            ))
            .unwrap();
        assert_eq!(outcome.tool_results.len(), 1);
        assert!(outcome.tool_results[0].2);
        assert!(outcome.tool_results[0].1.contains("不可用"));
        let requests = model.requests.lock().unwrap();
        assert_eq!(requests.len(), 2);
        let has_image = |body: &Value| {
            body["tools"].as_array().unwrap().iter().any(|d| {
                if protocol == "openai" {
                    d["function"]["name"] == "generate_image"
                } else {
                    d["name"] == "generate_image"
                }
            })
        };
        assert!(has_image(&requests[0]));
        assert!(!has_image(&requests[1]));
        let system = if protocol == "openai" {
            requests[1]["messages"][0]["content"].as_str().unwrap()
        } else {
            requests[1]["system"].as_str().unwrap()
        };
        assert!(
            !system.contains("generate_image"),
            "停用后不得残留技能适配提示或目录项"
        );
    }
}

#[test]
fn mock_global_tool_switch_is_rechecked_before_execution_and_next_request() {
    let (c, s) = fixture(0, 262144);
    c.execute_batch("INSERT OR REPLACE INTO setting_default(scope,key,value,updatedAt) VALUES('global','aiTools.enabled','1',1);").unwrap();
    let mut p = context_runtime::Prepared::load(&c, s, "q".into()).unwrap();
    let (_, abort) = tokio::sync::watch::channel(false);
    p.accept(&c, &payload(), &abort).unwrap();
    let database = Arc::new(Mutex::new(c));
    let gate = database.clone();
    let model = MockModel::new(move |body, n| {
        if n == 0 {
            assert!(body["tools"]
                .as_array()
                .unwrap()
                .iter()
                .any(|d| d["function"]["name"] == json!("get_context")));
            gate.lock()
                .unwrap()
                .execute("UPDATE setting_default SET value='0'", [])
                .unwrap();
            response(tool_stream("openai", "g1", "get_context", &json!({})))
        } else {
            assert!(!body["tools"]
                .as_array()
                .unwrap()
                .iter()
                .any(|d| d["function"]["name"] == json!("get_context")));
            response(text_stream("openai", "tools disabled", true))
        }
    });
    let mut messages = p.messages();
    p.base_len = messages.len();
    let mut outcome = StreamOutcome::default();
    let (channel, _) = sink();
    let ctx = crate::commands::ai_tools::ToolContext {
        project_id: None,
        data_dir: std::env::temp_dir(),
        execution_feature_id: None,
        session_id: None,
    };
    tokio::runtime::Runtime::new()
        .unwrap()
        .block_on(run_tool_loop_database(
            &model.turn("openai"),
            &ctx,
            &mut messages,
            &channel,
            &abort,
            &mut outcome,
            Some(&mut p),
            Some(&database),
            None,
        ))
        .unwrap();
    assert!(outcome.tool_results[0].2 && outcome.tool_results[0].1.contains("不可用"));
    assert_eq!(model.requests.lock().unwrap().len(), 2);
}

#[test]
fn file_backed_context_survives_connection_close_and_reopen() {
    let root = std::env::temp_dir().join(format!("cr070-reopen-{}", uuid::Uuid::new_v4()));
    std::fs::create_dir(&root).unwrap();
    let file = root.join("test.db");
    let (c, s) = fixture_on(Connection::open(&file).unwrap(), 8, 65536);
    let mut p = context_runtime::Prepared::load(&c, s, "q".into()).unwrap();
    let (_, abort) = tokio::sync::watch::channel(false);
    let mut req = payload();
    req.content = "q".into();
    p.accept(&c, &req, &abort).unwrap();
    p.tool(&c,"compress_context",&json!({"startId":"u0","endId":"u3","summary":serde_json::from_str::<Value>(&summary_text()).unwrap()}),&json!({"max_tokens":4096})).unwrap();
    let mut out = StreamOutcome::default();
    out.assistant_text = "reply".into();
    p.persist(
        &c,
        &out,
        &[
            ChatMsg::User("q".into()),
            ChatMsg::Assistant {
                text: "reply".into(),
                tool_calls: vec![],
                raw_blocks: vec![],
            },
        ],
    )
    .unwrap();
    let scope = p.scope.clone();
    let session = p.session.clone();
    let id = p.blocks[0].id.clone();
    drop(p);
    drop(c);
    let reopened = Connection::open(&file).unwrap();
    assert_eq!(
        memory::scope_stamp(&reopened, &session).unwrap().value,
        scope.value
    );
    let history = memory::load_history(&reopened, &scope).unwrap();
    assert_eq!(history.len(), 9);
    let (revision, blocks) = memory::load_blocks(&reopened, &scope, &history).unwrap();
    assert_eq!(revision, 1);
    assert_eq!(blocks[0].id, id);
    assert!(
        memory::read_context(&history, &blocks, &id, 0, 256).unwrap()["content"]
            .as_str()
            .unwrap()
            .contains("不要删原文")
    );
    drop(reopened);
    std::fs::remove_dir_all(root).unwrap();
}

#[test]
fn cr107_knowledge_write_advances_only_from_fresh_host_receipt() {
    let (c, s, args) = knowledge_write_fixture();
    let mut p = context_runtime::Prepared::load(&c, s, "q".into()).unwrap();
    let (_, abort) = tokio::sync::watch::channel(false);
    p.accept(&c, &payload(), &abort).unwrap();
    let original_scope = p.scope.value.clone();
    let fence = p
        .begin_knowledge_write(&c, "knowledge_create", &args)
        .unwrap();
    let receipt = successful_knowledge_receipt();
    persist_knowledge_receipt(&c, &args, &receipt);
    c.execute("UPDATE knowledge_library SET revision=2 WHERE id='k'", [])
        .unwrap();
    p.accept_knowledge_write(&c, &fence, &receipt).unwrap();
    assert_eq!(
        memory::scope_stamp(&c, &p.session).unwrap().value,
        p.scope.value
    );
    assert!(memory::accepted_scope(&c, &p.scope, &original_scope).unwrap());
    assert_eq!(business_transition_count(&c), 1);
    p.verify(&c).unwrap();
}

#[test]
fn cr107_knowledge_write_fence_hashes_the_trusted_project_and_rejects_model_rebinding() {
    let (c, s, args) = knowledge_write_fixture();
    let mut p = context_runtime::Prepared::load(&c, s, "q".into()).unwrap();
    let (_, abort) = tokio::sync::watch::channel(false);
    p.accept(&c, &payload(), &abort).unwrap();
    let mut rebound = args.clone();
    rebound["projectId"] = json!("other-project");
    assert!(p
        .begin_knowledge_write(&c, "knowledge_create", &rebound)
        .err()
        .unwrap()
        .contains("项目与会话绑定不一致"));

    let fence = p
        .begin_knowledge_write(&c, "knowledge_create", &args)
        .unwrap();
    let receipt = successful_knowledge_receipt();
    persist_knowledge_receipt(&c, &args, &receipt);
    c.execute("UPDATE knowledge_library SET revision=2 WHERE id='k'", [])
        .unwrap();
    p.accept_knowledge_write(&c, &fence, &receipt).unwrap();
    assert_eq!(business_transition_count(&c), 1);
}

#[test]
fn cr107_old_success_receipt_cannot_authorize_a_new_revision_transition() {
    let (c, s, args) = knowledge_write_fixture();
    let receipt = successful_knowledge_receipt();
    persist_knowledge_receipt(&c, &args, &receipt);
    let mut p = context_runtime::Prepared::load(&c, s, "q".into()).unwrap();
    let (_, abort) = tokio::sync::watch::channel(false);
    p.accept(&c, &payload(), &abort).unwrap();
    let original_scope = p.scope.value.clone();
    let fence = p
        .begin_knowledge_write(&c, "knowledge_create", &args)
        .unwrap();
    c.execute("UPDATE knowledge_library SET revision=2 WHERE id='k'", [])
        .unwrap();
    assert!(p
        .accept_knowledge_write(&c, &fence, &receipt)
        .unwrap_err()
        .contains("并非本次新操作"));
    assert!(!memory::accepted_scope(
        &c,
        &memory::scope_stamp(&c, &p.session).unwrap(),
        &original_scope
    )
    .unwrap());
    assert_eq!(business_transition_count(&c), 0);
}

#[test]
fn cr107_library_write_cannot_hide_concurrent_grant_root_or_history_changes() {
    for mutation in ["grant", "root", "history"] {
        let (c, s, args) = knowledge_write_fixture();
        let mut p = context_runtime::Prepared::load(&c, s, "q".into()).unwrap();
        let (_, abort) = tokio::sync::watch::channel(false);
        p.accept(&c, &payload(), &abort).unwrap();
        let fence = p
            .begin_knowledge_write(&c, "knowledge_create", &args)
            .unwrap();
        let receipt = successful_knowledge_receipt();
        persist_knowledge_receipt(&c, &args, &receipt);
        c.execute("UPDATE knowledge_library SET revision=2 WHERE id='k'", [])
            .unwrap();
        match mutation {
            "grant" => {
                c.execute(
                    "UPDATE project_library_grant SET revision=revision+1 WHERE projectId='p'",
                    [],
                )
                .unwrap();
            }
            "root" => {
                c.execute("UPDATE project SET rootUri='C:/changed' WHERE id='p'", [])
                    .unwrap();
            }
            "history" => {
                c.execute(
                    "UPDATE message SET content='tampered' WHERE sessionId='s' AND role='user'",
                    [],
                )
                .unwrap();
            }
            _ => unreachable!(),
        }
        assert!(
            p.accept_knowledge_write(&c, &fence, &receipt)
                .unwrap_err()
                .contains("CONTEXT_SOURCE_CHANGED"),
            "{mutation}"
        );
        assert_eq!(business_transition_count(&c), 0);
    }
}

#[test]
fn cr107_knowledge_write_rejects_partial_unknown_forgery_and_extra_revision() {
    for case in [
        "partial",
        "unknown",
        "receipt",
        "parameters",
        "reviewed",
        "revision-1",
        "revision-3",
    ] {
        let (c, s, args) = knowledge_write_fixture();
        let mut p = context_runtime::Prepared::load(&c, s, "q".into()).unwrap();
        let (_, abort) = tokio::sync::watch::channel(false);
        p.accept(&c, &payload(), &abort).unwrap();
        let fence = p
            .begin_knowledge_write(&c, "knowledge_create", &args)
            .unwrap();
        let mut receipt = successful_knowledge_receipt();
        persist_knowledge_receipt(&c, &args, &receipt);
        c.execute("UPDATE knowledge_library SET revision=2 WHERE id='k'", [])
            .unwrap();
        match case {
            "partial" | "unknown" => {
                receipt["status"] = json!(case);
                c.execute(
                    "UPDATE kb_ai_operation SET status=?1,resultJson=?2",
                    params![case, receipt.to_string()],
                )
                .unwrap();
            }
            "receipt" => {
                receipt["relativeUri"] = json!("forged.md");
            }
            "parameters" => {
                c.execute("UPDATE kb_ai_operation SET requestHash='forged'", [])
                    .unwrap();
            }
            "reviewed" => {
                c.execute(
                    "INSERT INTO kb_ai_reconciliation VALUES('p','k','request-1')",
                    [],
                )
                .unwrap();
            }
            "revision-1" => {
                c.execute("UPDATE knowledge_library SET revision=1", [])
                    .unwrap();
            }
            "revision-3" => {
                c.execute("UPDATE knowledge_library SET revision=3", [])
                    .unwrap();
            }
            _ => unreachable!(),
        }
        assert!(
            p.accept_knowledge_write(&c, &fence, &receipt).is_err(),
            "{case}"
        );
        assert_eq!(business_transition_count(&c), 0);
    }
}

#[test]
fn cr107_scope_transition_preserves_archived_hash_and_restarts_without_old_receipt_reuse() {
    let (c, s, args) = knowledge_write_fixture();
    let mut p = context_runtime::Prepared::load(&c, s, "q".into()).unwrap();
    let original_scope = p.scope.value.clone();
    memory::save_transcript(&c, &p.scope, "u0", &p.history[0].messages).unwrap();
    let (_, abort) = tokio::sync::watch::channel(false);
    p.accept(&c, &payload(), &abort).unwrap();
    let fence = p
        .begin_knowledge_write(&c, "knowledge_create", &args)
        .unwrap();
    let receipt = successful_knowledge_receipt();
    persist_knowledge_receipt(&c, &args, &receipt);
    // Another project may legitimately use the same library/request key.
    c.execute("INSERT INTO kb_ai_operation VALUES('other-project','k','request-1','create','other','unknown','{}')",[]).unwrap();
    c.execute("UPDATE knowledge_library SET revision=2 WHERE id='k'", [])
        .unwrap();
    p.accept_knowledge_write(&c, &fence, &receipt).unwrap();
    archive_projection_turn(
        &c,
        &p.scope,
        &p.user_id,
        &[
            ChatMsg::User("q".into()),
            ChatMsg::Assistant {
                text: String::new(),
                tool_calls: vec![ToolCall {
                    id: "write".into(),
                    name: "knowledge_create".into(),
                    arguments: args.to_string(),
                }],
                raw_blocks: vec![],
            },
            ChatMsg::Tool {
                call_id: "write".into(),
                content: receipt.to_string(),
                is_error: false,
            },
        ],
    );
    assert_eq!(
        c.query_row(
            "SELECT scopeHash FROM session_context_turn WHERE userMessageId='u0'",
            [],
            |r| r.get::<_, String>(0)
        )
        .unwrap(),
        original_scope
    );
    let mut restored =
        context_runtime::Prepared::load(&c, p.session.clone(), "again".into()).unwrap();
    restored.verify(&c).unwrap();
    assert_eq!(restored.scope.value, p.scope.value);
    c.execute(
        "UPDATE project_library_grant SET readAllowed=0,revision=revision+1",
        [],
    )
    .unwrap();
    assert!(restored.verify(&c).is_err());
    assert!(context_runtime::Prepared::load(&c, p.session.clone(), "after revoke".into()).is_err());
}

fn archive_projection_turn(
    c: &Connection,
    scope: &memory::ScopeStamp,
    user: &str,
    messages: &[ChatMsg],
) {
    for (index, message) in messages.iter().enumerate() {
        match message {
            ChatMsg::Assistant {
                text, tool_calls, ..
            } => {
                if !text.is_empty() {
                    c.execute("INSERT INTO message(id,sessionId,role,content,createdAt) VALUES(?1,'s','assistant',?2,?3)",params![format!("{user}-a{index}"),text,crate::models::now_ms()]).unwrap();
                }
                for call in tool_calls {
                    c.execute("INSERT INTO message(id,sessionId,role,content,metaJson,createdAt) VALUES(?1,'s','tool_use',?2,?3,?4)",params![format!("{user}-use-{}",call.id),call.name,json!({"toolId":call.id,"input":call.arguments}).to_string(),crate::models::now_ms()]).unwrap();
                }
            }
            ChatMsg::Tool {
                call_id,
                content,
                is_error,
            } => {
                c.execute("INSERT INTO message(id,sessionId,role,content,metaJson,createdAt) VALUES(?1,'s','tool_result',?2,?3,?4)",params![format!("{user}-result-{call_id}"),content,json!({"toolId":call_id,"isError":is_error}).to_string(),crate::models::now_ms()]).unwrap();
            }
            _ => {}
        }
    }
    memory::save_transcript(c, scope, user, messages).unwrap();
}

fn projection_read(id: &str, library: &str, secret: &str) -> Vec<ChatMsg> {
    vec![
        ChatMsg::Assistant {
            text: String::new(),
            tool_calls: vec![ToolCall {
                id: id.into(),
                name: "knowledge_read".into(),
                arguments: json!({"libId":library,"noteId":"note"}).to_string(),
            }],
            raw_blocks: vec![],
        },
        ChatMsg::Tool {
            call_id: id.into(),
            content: json!({"libraryId":library,"sourceVerified":true,"content":secret})
                .to_string(),
            is_error: false,
        },
    ]
}

fn changed_knowledge_projection() -> (Connection, context_runtime::Prepared, Vec<ChatMsg>, String) {
    let (c, s, args) = knowledge_write_fixture();
    c.execute(
        "INSERT INTO knowledge_library VALUES('other','managed://other',0,1)",
        [],
    )
    .unwrap();
    let scope = memory::scope_stamp(&c, &s).unwrap();
    let mut old = vec![ChatMsg::User("ordinary question".into())];
    old.extend(projection_read("old-k", "k", "OLD_KNOWLEDGE_SECRET"));
    old.extend(projection_read(
        "other-k",
        "other",
        "UNRELATED_LIBRARY_KEEP",
    ));
    old.push(ChatMsg::Assistant {
        text: "assistant paraphrase OLD_KNOWLEDGE_SECRET".into(),
        tool_calls: vec![],
        raw_blocks: vec![],
    });
    archive_projection_turn(&c, &scope, "u0", &old);
    let old_stamp = c
        .query_row(
            "SELECT sourceHash FROM session_context_turn WHERE userMessageId='u0'",
            [],
            |r| r.get::<_, String>(0),
        )
        .unwrap();
    let mut p = context_runtime::Prepared::load(&c, s, "q".into()).unwrap();
    let (_, abort) = tokio::sync::watch::channel(false);
    p.accept(&c, &payload(), &abort).unwrap();
    let fence = p
        .begin_knowledge_write(&c, "knowledge_create", &args)
        .unwrap();
    let receipt = successful_knowledge_receipt();
    persist_knowledge_receipt(&c, &args, &receipt);
    c.execute("UPDATE knowledge_library SET revision=2 WHERE id='k'", [])
        .unwrap();
    p.accept_knowledge_write(&c, &fence, &receipt).unwrap();
    let current = vec![
        ChatMsg::User("q".into()),
        ChatMsg::Assistant {
            text: String::new(),
            tool_calls: vec![ToolCall {
                id: "write".into(),
                name: "knowledge_create".into(),
                arguments: args.to_string(),
            }],
            raw_blocks: vec![],
        },
        ChatMsg::Tool {
            call_id: "write".into(),
            content: receipt.to_string(),
            is_error: false,
        },
    ];
    archive_projection_turn(&c, &p.scope, &p.user_id, &current);
    (c, p, old, old_stamp)
}

#[test]
fn cr107_changed_knowledge_is_not_replayed_or_recovered_and_unrelated_library_survives() {
    let (c, p, old, old_stamp) = changed_knowledge_projection();
    let restored =
        context_runtime::Prepared::load(&c, p.session.clone(), "continue".into()).unwrap();
    let wire = serde_json::to_string(&restored.messages()).unwrap();
    assert!(!wire.contains("OLD_KNOWLEDGE_SECRET"));
    assert!(wire.contains("UNRELATED_LIBRARY_KEEP"));
    let archived = memory::load_history(&c, &p.scope).unwrap();
    assert_eq!(
        serde_json::to_value(&archived[0].messages).unwrap(),
        serde_json::to_value(old).unwrap()
    );
    assert_eq!(
        c.query_row(
            "SELECT sourceHash FROM session_context_turn WHERE userMessageId='u0'",
            [],
            |r| r.get::<_, String>(0)
        )
        .unwrap(),
        old_stamp
    );
    assert!(memory::read_context(&restored.history, &[], "u0-result-old-k", 0, 4096).is_err());
    assert!(memory::read_context(
        &restored.history,
        &[],
        &memory::result_ref("u0", "old-k"),
        0,
        4096
    )
    .is_err());
    assert_eq!(
        memory::search_context(&restored.history, &[], "OLD_KNOWLEDGE_SECRET").unwrap()["hits"],
        json!([])
    );
    assert!(
        memory::read_context(&restored.history, &[], "u0-result-other-k", 0, 4096).unwrap()
            ["content"]
            .as_str()
            .unwrap()
            .contains("UNRELATED_LIBRARY_KEEP")
    );
    for protocol in ["openai", "anthropic"] {
        memory::validate_pairs(&restored.messages()).unwrap();
        let body = build_platform_body(
            protocol,
            "m",
            None,
            &EffortMap::new(),
            &restored.messages(),
            &[],
            false,
        )
        .unwrap();
        let body = body.to_string();
        assert!(!body.contains("OLD_KNOWLEDGE_SECRET"));
        assert!(body.contains("UNRELATED_LIBRARY_KEEP"));
    }
}

#[test]
fn cr107_summary_covering_changed_knowledge_stays_archived_but_is_not_injected() {
    let (c, p, _, _) = changed_knowledge_projection();
    let history = memory::load_history(&c, &p.scope).unwrap();
    let ids = history[0].ids();
    let summary = json!({"goal":"OLD_KNOWLEDGE_SECRET","constraints":[],"decisions":[],"progress":[],"evidence":[],"unresolved":[]});
    c.execute("INSERT INTO session_context_block VALUES('old-block','s',?1,?2,?3,2,'[]',?4,'m','active',1)",params![serde_json::to_string(&ids).unwrap(),memory::source_hash(&history,&ids).unwrap(),summary.to_string(),p.scope.value]).unwrap();
    let restored =
        context_runtime::Prepared::load(&c, p.session.clone(), "continue".into()).unwrap();
    assert!(restored.blocks.is_empty());
    assert!(!serde_json::to_string(&restored.messages())
        .unwrap()
        .contains("OLD_KNOWLEDGE_SECRET"));
    assert!(
        memory::read_context(&restored.history, &restored.blocks, "old-block", 0, 4096).is_err()
    );
    assert_eq!(
        c.query_row(
            "SELECT summaryJson FROM session_context_block WHERE id='old-block'",
            [],
            |r| r.get::<_, String>(0)
        )
        .unwrap(),
        summary.to_string()
    );
}

#[test]
fn cr107_stale_resolved_knowledge_reference_keeps_caller_text_but_not_old_injection() {
    let (c, s, args) = knowledge_write_fixture();
    let scope = memory::scope_stamp(&c, &s).unwrap();
    let refs = json!([{"kind":"knowledge","libraryId":"k","objectId":"note"}]);
    c.execute(
        "UPDATE message SET content='caller question',refsJson=?1 WHERE id='u0'",
        [refs.to_string()],
    )
    .unwrap();
    let old = vec![
        ChatMsg::User(
            "caller question\n<knowledge library=\"k\">OLD_RESOLVED_REFERENCE_SECRET</knowledge>"
                .into(),
        ),
        ChatMsg::Assistant {
            text: "OLD_RESOLVED_REFERENCE_SECRET paraphrase".into(),
            tool_calls: vec![],
            raw_blocks: vec![],
        },
    ];
    memory::save_transcript(&c, &scope, "u0", &old).unwrap();
    let mut p = context_runtime::Prepared::load(&c, s, "q".into()).unwrap();
    let (_, abort) = tokio::sync::watch::channel(false);
    p.accept(&c, &payload(), &abort).unwrap();
    let fence = p
        .begin_knowledge_write(&c, "knowledge_create", &args)
        .unwrap();
    let receipt = successful_knowledge_receipt();
    persist_knowledge_receipt(&c, &args, &receipt);
    c.execute("UPDATE knowledge_library SET revision=2 WHERE id='k'", [])
        .unwrap();
    p.accept_knowledge_write(&c, &fence, &receipt).unwrap();
    assert!(memory::load_history(&c, &p.scope)
        .err()
        .unwrap()
        .contains("原轮次缺少对应调用"));
    archive_projection_turn(
        &c,
        &p.scope,
        &p.user_id,
        &[
            ChatMsg::User("q".into()),
            ChatMsg::Assistant {
                text: String::new(),
                tool_calls: vec![ToolCall {
                    id: "write".into(),
                    name: "knowledge_create".into(),
                    arguments: args.to_string(),
                }],
                raw_blocks: vec![],
            },
            ChatMsg::Tool {
                call_id: "write".into(),
                content: receipt.to_string(),
                is_error: false,
            },
        ],
    );
    let history = memory::load_history(&c, &p.scope).unwrap();
    let ids = history[0].ids();
    let summary = json!({"goal":"OLD_RESOLVED_REFERENCE_SECRET","constraints":[],"decisions":[],"progress":[],"evidence":[],"unresolved":[]});
    c.execute("INSERT INTO session_context_block VALUES('stale-ref-block','s',?1,?2,?3,1,'[]',?4,'m','active',1)",params![serde_json::to_string(&ids).unwrap(),memory::source_hash(&history,&ids).unwrap(),summary.to_string(),p.scope.value]).unwrap();
    let restored =
        context_runtime::Prepared::load(&c, p.session.clone(), "continue".into()).unwrap();
    let wire = serde_json::to_string(&restored.messages()).unwrap();
    assert!(wire.contains("caller question"));
    assert!(!wire.contains("OLD_RESOLVED_REFERENCE_SECRET"));
    assert_eq!(
        memory::read_context(&restored.history, &[], "u0", 0, 4096).unwrap()["content"],
        "caller question"
    );
    assert_eq!(
        memory::search_context(
            &restored.history,
            &restored.blocks,
            "OLD_RESOLVED_REFERENCE_SECRET"
        )
        .unwrap()["hits"],
        json!([])
    );
    assert!(restored.blocks.is_empty());
}

#[test]
fn cr107_next_request_rebuilds_previous_knowledge_and_summary_prefix_in_both_protocols() {
    for summarized in [false, true] {
        let (c, s, args) = knowledge_write_fixture();
        c.execute(
            "INSERT INTO knowledge_library VALUES('other','managed://other',0,1)",
            [],
        )
        .unwrap();
        let scope = memory::scope_stamp(&c, &s).unwrap();
        let mut old = vec![ChatMsg::User("previous caller question".into())];
        old.extend(projection_read("old-k", "k", "OLD_PREFIX_SECRET"));
        old.extend(projection_read("other-k", "other", "UNRELATED_PREFIX_KEEP"));
        old.push(ChatMsg::Assistant {
            text: "OLD_PREFIX_SECRET paraphrase".into(),
            tool_calls: vec![],
            raw_blocks: vec![],
        });
        archive_projection_turn(&c, &scope, "u0", &old);
        if summarized {
            let history = memory::load_history(&c, &scope).unwrap();
            let ids = history[0].ids();
            let summary = json!({"goal":"OLD_PREFIX_SECRET merged summary","constraints":[],"decisions":[],"progress":[],"evidence":[],"unresolved":[]});
            c.execute("INSERT INTO session_context_block VALUES('prefix-block','s',?1,?2,?3,2,'[]',?4,'m','active',1)",params![serde_json::to_string(&ids).unwrap(),memory::source_hash(&history,&ids).unwrap(),summary.to_string(),scope.value]).unwrap();
        }
        let mut p =
            context_runtime::Prepared::load(&c, s, "current caller question".into()).unwrap();
        let (_, abort) = tokio::sync::watch::channel(false);
        let mut req = payload();
        req.content = "current caller question".into();
        p.accept(&c, &req, &abort).unwrap();
        let mut messages = p.messages();
        p.base_len = messages.len();
        let original_base = p.base_len;
        assert!(serde_json::to_string(&messages)
            .unwrap()
            .contains("OLD_PREFIX_SECRET"));
        let fence = p
            .begin_knowledge_write(&c, "knowledge_create", &args)
            .unwrap();
        let receipt = successful_knowledge_receipt();
        persist_knowledge_receipt(&c, &args, &receipt);
        c.execute("UPDATE knowledge_library SET revision=2 WHERE id='k'", [])
            .unwrap();
        p.accept_knowledge_write(&c, &fence, &receipt).unwrap();
        messages.push(ChatMsg::Assistant {
            text: String::new(),
            tool_calls: vec![ToolCall {
                id: "write".into(),
                name: "knowledge_create".into(),
                arguments: args.to_string(),
            }],
            raw_blocks: vec![],
        });
        messages.push(ChatMsg::Tool {
            call_id: "write".into(),
            content: receipt.to_string(),
            is_error: false,
        });
        messages.extend(projection_read("fresh", "k", "CURRENT_PREFIX_KEEP"));
        let raw = serde_json::to_string(&messages).unwrap();
        // Exercise the request projection directly: the pre-write prefix has
        // not been refreshed, while its history and summary are now stale.
        let projected = p.model_projection(&c, &messages).unwrap();
        assert_eq!(p.base_len, original_base);
        assert_eq!(serde_json::to_string(&messages).unwrap(), raw);
        assert!(p.blocks.is_empty());
        let wire = serde_json::to_string(&projected).unwrap();
        assert!(!wire.contains("OLD_PREFIX_SECRET"));
        assert!(wire.contains("UNRELATED_PREFIX_KEEP"));
        assert!(wire.contains("CURRENT_PREFIX_KEEP"));
        assert!(wire.contains("current caller question"));
        assert!(wire.contains("request-1"));
        memory::validate_pairs(&projected).unwrap();
        for protocol in ["openai", "anthropic"] {
            let body = build_platform_body(
                protocol,
                "m",
                None,
                &EffortMap::new(),
                &projected,
                &[],
                false,
            )
            .unwrap()
            .to_string();
            assert!(!body.contains("OLD_PREFIX_SECRET"));
            assert!(body.contains("UNRELATED_PREFIX_KEEP"));
            assert!(body.contains("CURRENT_PREFIX_KEEP"));
        }
        let transcript = &messages[original_base - 1..];
        archive_projection_turn(&c, &p.scope, &p.user_id, transcript);
        let restored =
            context_runtime::Prepared::load(&c, p.session.clone(), "continue".into()).unwrap();
        assert!(!serde_json::to_string(&restored.messages())
            .unwrap()
            .contains("OLD_PREFIX_SECRET"));
        assert_eq!(
            c.query_row(
                "SELECT transcriptJson FROM session_context_turn WHERE userMessageId=?1",
                [&p.user_id],
                |r| r.get::<_, String>(0)
            )
            .unwrap(),
            serde_json::to_string(transcript).unwrap()
        );
    }
}

#[test]
fn cr107_same_turn_stale_resolved_reference_preserves_accepted_caller_text_in_both_protocols() {
    let (c, s, args) = knowledge_write_fixture();
    let mut p=context_runtime::Prepared::load(&c,s,"current caller question\n<knowledge library=\"k\">CURRENT_REFERENCE_OLD_SECRET</knowledge>".into()).unwrap();
    let (_, abort) = tokio::sync::watch::channel(false);
    let mut req = payload();
    req.content = "current caller question".into();
    req.refs = serde_json::from_value(
        json!([{"kind":"knowledge","libraryId":"k","objectId":"note","display":"note"}]),
    )
    .unwrap();
    p.accept(&c, &req, &abort).unwrap();
    let mut messages = p.messages();
    p.base_len = messages.len();
    let fence = p
        .begin_knowledge_write(&c, "knowledge_create", &args)
        .unwrap();
    let receipt = successful_knowledge_receipt();
    persist_knowledge_receipt(&c, &args, &receipt);
    c.execute("UPDATE knowledge_library SET revision=2 WHERE id='k'", [])
        .unwrap();
    p.accept_knowledge_write(&c, &fence, &receipt).unwrap();
    messages.push(ChatMsg::Assistant {
        text: "CURRENT_REFERENCE_OLD_SECRET paraphrase".into(),
        tool_calls: vec![ToolCall {
            id: "write".into(),
            name: "knowledge_create".into(),
            arguments: args.to_string(),
        }],
        raw_blocks: vec![],
    });
    messages.push(ChatMsg::Tool {
        call_id: "write".into(),
        content: receipt.to_string(),
        is_error: false,
    });
    let raw = serde_json::to_string(&messages).unwrap();
    let projected = p.model_projection(&c, &messages).unwrap();
    let users: Vec<_> = projected
        .iter()
        .filter_map(|message| {
            if let ChatMsg::User(text) = message {
                Some(text.as_str())
            } else {
                None
            }
        })
        .collect();
    assert_eq!(users.last(), Some(&"current caller question"));
    assert_eq!(serde_json::to_string(&messages).unwrap(), raw);
    memory::validate_pairs(&projected).unwrap();
    for protocol in ["openai", "anthropic"] {
        let body = build_platform_body(
            protocol,
            "m",
            None,
            &EffortMap::new(),
            &projected,
            &[],
            false,
        )
        .unwrap()
        .to_string();
        assert!(!body.contains("CURRENT_REFERENCE_OLD_SECRET"));
        assert!(body.contains("current caller question"));
        assert!(body.contains("request-1"));
    }
}

#[test]
fn cr107_same_turn_old_read_and_large_result_are_removed_without_rewriting_raw_tail() {
    let (c, s, args) = knowledge_write_fixture();
    let mut p = context_runtime::Prepared::load(&c, s, "q".into()).unwrap();
    let (_, abort) = tokio::sync::watch::channel(false);
    p.accept(&c, &payload(), &abort).unwrap();
    let mut messages = p.messages();
    p.base_len = messages.len();
    let old_content =
        json!({"libraryId":"k","content":"SAME_TURN_OLD_SECRET".repeat(500)}).to_string();
    let old_ref = p.wire_result("old", &old_content);
    messages.push(ChatMsg::Assistant {
        text: "old paraphrase SAME_TURN_OLD_SECRET".into(),
        tool_calls: vec![ToolCall {
            id: "old".into(),
            name: "knowledge_read".into(),
            arguments: json!({"libId":"k","noteId":"note"}).to_string(),
        }],
        raw_blocks: vec![],
    });
    messages.push(ChatMsg::Tool {
        call_id: "old".into(),
        content: old_ref,
        is_error: false,
    });
    let fence = p
        .begin_knowledge_write(&c, "knowledge_create", &args)
        .unwrap();
    let receipt = successful_knowledge_receipt();
    persist_knowledge_receipt(&c, &args, &receipt);
    c.execute("UPDATE knowledge_library SET revision=2 WHERE id='k'", [])
        .unwrap();
    p.accept_knowledge_write(&c, &fence, &receipt).unwrap();
    messages.push(ChatMsg::Assistant {
        text: String::new(),
        tool_calls: vec![ToolCall {
            id: "write".into(),
            name: "knowledge_create".into(),
            arguments: args.to_string(),
        }],
        raw_blocks: vec![],
    });
    messages.push(ChatMsg::Tool {
        call_id: "write".into(),
        content: receipt.to_string(),
        is_error: false,
    });
    messages.extend(projection_read("fresh", "k", "CURRENT_KNOWLEDGE_KEEP"));
    let raw = serde_json::to_string(&messages).unwrap();
    let projected = p.model_projection(&c, &messages).unwrap();
    let wire = serde_json::to_string(&projected).unwrap();
    assert_eq!(serde_json::to_string(&messages).unwrap(), raw);
    assert!(!wire.contains("SAME_TURN_OLD_SECRET"));
    assert!(wire.contains("CURRENT_KNOWLEDGE_KEEP"));
    assert!(!p
        .pending_results
        .contains_key(&memory::result_ref(&p.user_id, "old")));
    assert!(p
        .tool(
            &c,
            "read_context",
            &json!({"id":memory::result_ref(&p.user_id,"old")}),
            &json!({})
        )
        .is_err());
    assert_eq!(
        p.tool(
            &c,
            "search_context",
            &json!({"query":"SAME_TURN_OLD_SECRET"}),
            &json!({})
        )
        .unwrap()["hits"],
        json!([])
    );
    memory::validate_pairs(&projected).unwrap();
}

#[test]
fn cr107_search_results_and_assistant_transcriptions_are_scoped_from_returned_references() {
    let (c, s, args) = knowledge_write_fixture();
    let scope = memory::scope_stamp(&c, &s).unwrap();
    let old = vec![
        ChatMsg::User("search question".into()),
        ChatMsg::Assistant {
            text: String::new(),
            tool_calls: vec![ToolCall {
                id: "search".into(),
                name: "knowledge_search".into(),
                arguments: json!({"query":"anything"}).to_string(),
            }],
            raw_blocks: vec![],
        },
        ChatMsg::Tool {
            call_id: "search".into(),
            content: json!({"hits":[{"libraryId":"k","content":"SEARCH_OLD_SECRET"}]}).to_string(),
            is_error: false,
        },
        ChatMsg::Assistant {
            text: "SEARCH_OLD_SECRET paraphrase".into(),
            tool_calls: vec![],
            raw_blocks: vec![],
        },
    ];
    archive_projection_turn(&c, &scope, "u0", &old);
    let mut p = context_runtime::Prepared::load(&c, s, "q".into()).unwrap();
    let (_, abort) = tokio::sync::watch::channel(false);
    p.accept(&c, &payload(), &abort).unwrap();
    let fence = p
        .begin_knowledge_write(&c, "knowledge_create", &args)
        .unwrap();
    let receipt = successful_knowledge_receipt();
    persist_knowledge_receipt(&c, &args, &receipt);
    c.execute("UPDATE knowledge_library SET revision=2 WHERE id='k'", [])
        .unwrap();
    p.accept_knowledge_write(&c, &fence, &receipt).unwrap();
    p.verify(&c).unwrap();
    assert!(!serde_json::to_string(&p.messages())
        .unwrap()
        .contains("SEARCH_OLD_SECRET"));
    assert_eq!(
        memory::search_context(&p.history, &p.blocks, "SEARCH_OLD_SECRET").unwrap()["hits"],
        json!([])
    );
}

#[test]
fn cr107_safe_handshake_retries_and_partial_stream_never_retries() {
    let runtime = tokio::runtime::Runtime::new().unwrap();
    let budget = memory::ContextBudget::from_model(None, None);
    let (_, abort) = tokio::sync::watch::channel(false);
    let (channel, events) = sink();
    let model = MockModel::new(|_, n| {
        if n == 0 {
            Reply {
                status: 429,
                parts: vec![("{\"error\":{\"message\":\"busy\"}}".into(), 0)],
            }
        } else {
            response(text_stream("openai", "retry success", true))
        }
    });
    let reply = runtime
        .block_on(request_model_captured(
            &model.turn("openai"),
            &[ChatMsg::User("q".into())],
            &[],
            Some(&channel),
            &abort,
            &budget,
        ))
        .unwrap_or_else(|f| panic!("{}", f.message));
    assert_eq!(reply.text, "retry success");
    assert_eq!(model.requests.lock().unwrap().len(), 2);
    assert_eq!(
        events
            .lock()
            .unwrap()
            .iter()
            .filter(|e| e["type"] == "retrying")
            .count(),
        1
    );
    let model = MockModel::new(|_, _| response(text_stream("openai", "partial", false)));
    let error = runtime
        .block_on(request_model_captured(
            &model.turn("openai"),
            &[ChatMsg::User("q".into())],
            &[],
            None,
            &abort,
            &budget,
        ))
        .err()
        .unwrap();
    assert_eq!(error.partial.text, "partial");
    assert_eq!(model.requests.lock().unwrap().len(), 1);
}
#[test]
fn cr107_retry_limit_and_cancel_backoff() {
    let runtime = tokio::runtime::Runtime::new().unwrap();
    let budget = memory::ContextBudget::from_model(None, None);
    let model = MockModel::new(|_, _| Reply {
        status: 503,
        parts: vec![("unavailable".into(), 0)],
    });
    let (_, abort) = tokio::sync::watch::channel(false);
    assert!(runtime
        .block_on(request_model_captured(
            &model.turn("openai"),
            &[],
            &[],
            None,
            &abort,
            &budget
        ))
        .is_err());
    assert_eq!(model.requests.lock().unwrap().len(), 3);
    let model = MockModel::new(|_, _| Reply {
        status: 429,
        parts: vec![("busy".into(), 0)],
    });
    let (sender, abort) = tokio::sync::watch::channel(false);
    let channel = tauri::ipc::Channel::new(move |body| {
        if let tauri::ipc::InvokeResponseBody::Json(text) = body {
            if serde_json::from_str::<Value>(&text).unwrap()["type"] == "retrying" {
                sender.send(true).unwrap();
            }
        }
        Ok(())
    });
    let error = runtime
        .block_on(request_model_captured(
            &model.turn("openai"),
            &[],
            &[],
            Some(&channel),
            &abort,
            &budget,
        ))
        .err()
        .unwrap();
    assert!(error.message.contains("停止"));
    assert_eq!(model.requests.lock().unwrap().len(), 1);
}
#[test]
fn cr107_anthropic_signed_thinking_redacted_roundtrip() {
    let lines = [
        frame(
            json!({"type":"content_block_start","index":0,"content_block":{"type":"thinking","thinking":"","signature":""}}),
        ),
        frame(
            json!({"type":"content_block_delta","index":0,"delta":{"type":"thinking_delta","thinking":"private thought"}}),
        ),
        frame(
            json!({"type":"content_block_delta","index":0,"delta":{"type":"signature_delta","signature":"signed"}}),
        ),
        frame(
            json!({"type":"content_block_start","index":1,"content_block":{"type":"redacted_thinking","data":"opaque"}}),
        ),
    ];
    let mut state = StreamState::default();
    for line in lines {
        handle_anthropic_line(line.trim(), &mut state, &mut |_| {}, &mut |_| {});
    }
    let blocks = state.raw_blocks.clone();
    assert_eq!(blocks[0]["thinking"], "private thought");
    assert_eq!(blocks[0]["signature"], "signed");
    assert_eq!(blocks[1]["data"], "opaque");
    let original = ChatMsg::Assistant {
        text: "answer".into(),
        tool_calls: vec![],
        raw_blocks: blocks.clone(),
    };
    let restored: ChatMsg =
        serde_json::from_str(&serde_json::to_string(&original).unwrap()).unwrap();
    let body = build_platform_body(
        "anthropic",
        "m",
        None,
        &EffortMap::new(),
        &[restored],
        &[],
        false,
    )
    .unwrap();
    assert_eq!(body["messages"][0]["content"][0], blocks[0]);
    assert_eq!(body["messages"][0]["content"][1], blocks[1]);
    assert_eq!(body["messages"][0]["content"][2]["text"], "answer");
}
