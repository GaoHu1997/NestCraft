//! CR-141：正式平台父循环的受管图片读取、模型核验与终态落库。
//! 只使用完整迁移的隔离数据库、合成 PNG 和本机模型协议夹具。

use super::*;
use base64::Engine;
use rusqlite::params;
use std::{
    path::PathBuf,
    sync::{Arc, Mutex},
    time::Duration,
};
use tauri::ipc::{Channel, InvokeResponseBody};

const ARTIFACT_REF: &str = "image-89abcdef0123456789abcdef01234567";
const PNG: &str =
    "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAIAAACQd1PeAAAADElEQVR4nGPgLjgPAAHUAUv3HjZaAAAAAElFTkSuQmCC";
const FINAL: &str = "已核验本轮合成图片，实际尺寸为1×1，受管来源可追溯。";

struct LoopModel {
    base: String,
    requests: Arc<Mutex<Vec<Value>>>,
    worker: Option<std::thread::JoinHandle<()>>,
}

impl LoopModel {
    fn new(protocol: &'static str) -> Self {
        let server = tiny_http::Server::http("127.0.0.1:0").unwrap();
        let base = format!("http://{}", server.server_addr());
        let requests = Arc::new(Mutex::new(Vec::new()));
        let captured = requests.clone();
        let worker = std::thread::spawn(move || {
            for index in 0..2 {
                let mut request = server
                    .recv_timeout(Duration::from_secs(15))
                    .unwrap()
                    .expect("平台父循环应发出两次本机模型请求");
                assert!(request.url().starts_with(if protocol == "anthropic" {
                    "/v1/messages"
                } else {
                    "/v1/chat/completions"
                }));
                let mut raw = String::new();
                request.as_reader().read_to_string(&mut raw).unwrap();
                let payload: Value = serde_json::from_str(&raw).unwrap();
                let image_tool = payload["tools"].as_array().unwrap().iter().find(|tool| {
                    let name = if protocol == "anthropic" {
                        &tool["name"]
                    } else {
                        &tool["function"]["name"]
                    };
                    name == "image_artifact_read"
                });
                assert!(image_tool.is_some(), "真实平台工具目录应公开受管图片读取");
                captured.lock().unwrap().push(payload);
                let response = if index == 0 {
                    tool_response(protocol)
                } else {
                    final_response(protocol)
                };
                request
                    .respond(tiny_http::Response::from_string(response).with_header(
                        tiny_http::Header::from_bytes("Content-Type", "text/event-stream").unwrap(),
                    ))
                    .unwrap();
            }
        });
        Self {
            base,
            requests,
            worker: Some(worker),
        }
    }

    fn join(&mut self) {
        self.worker.take().unwrap().join().unwrap();
    }
}

impl Drop for LoopModel {
    fn drop(&mut self) {
        if let Some(worker) = self.worker.take() {
            let _ = worker.join();
        }
    }
}

fn frame(value: Value) -> String {
    format!("data: {value}\n\n")
}

fn tool_response(protocol: &str) -> String {
    let args = json!({"artifactRef":ARTIFACT_REF});
    if protocol == "anthropic" {
        frame(json!({"type":"message_start","message":{"usage":{"input_tokens":3}}}))
            + &frame(
                json!({"type":"content_block_start","index":0,"content_block":{
                "type":"tool_use","id":"current-image-read","name":"image_artifact_read","input":{}}}),
            )
            + &frame(json!({"type":"content_block_delta","index":0,"delta":{
                "type":"input_json_delta","partial_json":args.to_string()}}))
            + &frame(json!({"type":"content_block_stop","index":0}))
            + &frame(
                json!({"type":"message_delta","delta":{"stop_reason":"tool_use"},"usage":{"output_tokens":2}}),
            )
            + &frame(json!({"type":"message_stop"}))
    } else {
        frame(json!({"choices":[{"delta":{"tool_calls":[{"index":0,
            "id":"current-image-read","type":"function","function":{
                "name":"image_artifact_read","arguments":args.to_string()}}]},"finish_reason":"tool_calls"}],
            "usage":{"prompt_tokens":3,"completion_tokens":2}}))
            + "data: [DONE]\n\n"
    }
}

fn final_response(protocol: &str) -> String {
    if protocol == "anthropic" {
        frame(json!({"type":"message_start","message":{"usage":{"input_tokens":4}}}))
            + &frame(
                json!({"type":"content_block_start","index":0,"content_block":{"type":"text","text":""}}),
            )
            + &frame(
                json!({"type":"content_block_delta","index":0,"delta":{"type":"text_delta","text":FINAL}}),
            )
            + &frame(json!({"type":"content_block_stop","index":0}))
            + &frame(
                json!({"type":"message_delta","delta":{"stop_reason":"end_turn"},"usage":{"output_tokens":3}}),
            )
            + &frame(json!({"type":"message_stop"}))
    } else {
        frame(
            json!({"choices":[{"delta":{"content":FINAL},"finish_reason":"stop"}],
            "usage":{"prompt_tokens":4,"completion_tokens":3}}),
        ) + "data: [DONE]\n\n"
    }
}

struct LoopFixture {
    root: PathBuf,
    database: PathBuf,
    turn: PlatformTurn,
    context: crate::commands::ai_tools::ToolContext,
    prepared: context_runtime::Prepared,
    png: Vec<u8>,
}

impl LoopFixture {
    fn new(protocol: &str, endpoint: &str, abort: &tokio::sync::watch::Receiver<bool>) -> Self {
        let root = std::env::temp_dir()
            .canonicalize()
            .unwrap()
            .join(crate::models::new_id("cr141-platform-image-loop"));
        for relative in ["db", "project", "generated-images"] {
            std::fs::create_dir_all(root.join(relative)).unwrap();
        }
        let database = root.join("db/workbench.db");
        crate::db::init(&database).unwrap();
        let png = base64::engine::general_purpose::STANDARD
            .decode(PNG)
            .unwrap();
        let source = root.join("generated-images/actual.png");
        std::fs::write(&source, &png).unwrap();
        let artifact = crate::commands::image_gen::inspect_artifact(&source).unwrap();
        let identity =
            crate::commands::fs::guard::identity(&std::fs::File::open(&source).unwrap()).unwrap();
        let now = crate::models::now_ms();
        let session_id = crate::models::new_id("cr141-image-parent");
        let context = crate::commands::ai_tools::ToolContext {
            project_id: Some("fixture-project".into()),
            data_dir: root.clone(),
            execution_feature_id: None,
            session_id: Some(session_id.clone()),
        };
        let turn = PlatformTurn {
            session_id: session_id.clone(),
            project_id: context.project_id.clone(),
            protocol: protocol.into(),
            base_url: platform_chat_url(endpoint, protocol).unwrap(),
            api_key: "isolated-protocol-only".into(),
            model_id: "fixture-image-model".into(),
            effort: None,
            efforts: EffortMap::new(),
            extra_headers: Vec::new(),
            client_identity: None,
        };
        let prepared = {
            let guard = crate::db::conn().unwrap();
            let conn = guard.as_ref().unwrap();
            conn.execute_batch(
                "INSERT INTO setting_default(scope,key,value,updatedAt) VALUES
                ('global','aiTools.enabled','1',1),('global','memory.extract.enabled','0',1),
                ('global','memory.inject.enabled','0',1);",
            )
            .unwrap();
            conn.execute(
                "INSERT INTO project(id,name,type,rootUri,createdAt,updatedAt)
                VALUES('fixture-project','合成图片隔离项目','code',?1,?2,?2)",
                params![root.join("project").to_string_lossy(), now],
            )
            .unwrap();
            conn.execute(
                "INSERT INTO provider(id,name,protocol,createdAt,updatedAt)
                VALUES('fixture-provider','本机模型协议夹具',?1,?2,?2)",
                params![protocol, now],
            )
            .unwrap();
            conn.execute(
                "INSERT INTO provider_endpoint(id,providerId,protocol,baseUrl,enabled,createdAt)
                VALUES('fixture-endpoint','fixture-provider',?1,?2,1,?3)",
                params![protocol, endpoint, now],
            )
            .unwrap();
            conn.execute("INSERT INTO model(id,providerId,modelId,displayName,text,vision,imageGen,contextWindow,maxTokens,createdAt)
                VALUES('fixture-model','fixture-provider','fixture-image-model','合成视觉模型',1,1,0,262144,8192,?1)",[now]).unwrap();
            conn.execute("INSERT INTO session(id,projectId,providerId,modelId,runner,sessionRole,permissionMode,createdAt,updatedAt)
                VALUES(?1,'fixture-project','fixture-provider','fixture-image-model','platform','ordinary','platform:full',?2,?2)",
                params![session_id,now]).unwrap();
            let session = serde_json::from_value(json!({
                "id":session_id,"projectId":"fixture-project","serverId":null,"title":"合成受管图片任务",
                "cliId":null,"providerId":"fixture-provider","modelId":"fixture-image-model","effort":null,
                "draft":"","unread":null,"createdAt":now,"updatedAt":now,"messageCount":0,
                "runner":"platform","sessionRole":"ordinary","permissionMode":"platform:full"
            })).unwrap();
            let input = SendPayload {
                session_id: session_id.clone(),
                content: "请核验本轮合成图片并交付实际结果。".into(),
                refs: Vec::new(),
                attachments: Vec::new(),
                permission_id: None,
            };
            let mut prepared =
                context_runtime::Prepared::load(conn, session, input.content.clone()).unwrap();
            prepared.accept(conn, &input, abort).unwrap();
            crate::commands::image_artifacts::ensure_schema(conn).unwrap();
            conn.execute("INSERT INTO generated_image_artifact(artifactRef,parentSessionId,turnId,projectId,filePath,fileIdentity,sha256,byteSize,mime,width,height,createdAt,expiresAt)
                VALUES(?1,?2,?3,'fixture-project',?4,?5,?6,?7,?8,?9,?10,?11,?12)",
                params![ARTIFACT_REF,session_id,prepared.user_id,source.to_string_lossy(),identity,artifact.sha256,
                    artifact.byte_size as i64,artifact.mime,artifact.width,artifact.height,now,now+60000]).unwrap();
            assert!(platform_image_model(conn, &turn).unwrap());
            prepared
        };
        Self {
            root,
            database,
            turn,
            context,
            prepared,
            png,
        }
    }
}

fn actual_image<'a>(payload: &'a Value, protocol: &str) -> &'a str {
    for message in payload["messages"].as_array().unwrap() {
        let Some(blocks) = message["content"].as_array() else {
            continue;
        };
        for block in blocks {
            if protocol == "anthropic" && block["type"] == "tool_result" {
                for image in block["content"].as_array().unwrap() {
                    if image["type"] == "image" {
                        assert_eq!(image["source"]["type"], "base64");
                        assert_eq!(image["source"]["media_type"], "image/png");
                        return image["source"]["data"].as_str().unwrap();
                    }
                }
            } else if protocol == "openai" && block["type"] == "image_url" {
                assert_eq!(message["role"], "user");
                return block["image_url"]["url"]
                    .as_str()
                    .unwrap()
                    .strip_prefix("data:image/png;base64,")
                    .unwrap();
            }
        }
    }
    panic!("父轮第二次模型请求缺少实际 PNG 内容");
}

async fn full_image_loop(protocol: &'static str) {
    let mut model = LoopModel::new(protocol);
    let (_stop, abort) = tokio::sync::watch::channel(false);
    let mut fixture = LoopFixture::new(protocol, &model.base, &abort);
    let events = Arc::new(Mutex::new(Vec::<Value>::new()));
    let captured = events.clone();
    let channel = Channel::new(move |body| {
        if let InvokeResponseBody::Json(raw) = body {
            captured
                .lock()
                .unwrap()
                .push(serde_json::from_str(&raw).unwrap());
        }
        Ok(())
    });
    let mut messages = fixture.prepared.messages();
    fixture.prepared.base_len = messages.len();
    let mut outcome = StreamOutcome::default();
    let started = std::time::Instant::now();
    let parent = ParentPermissionSnapshot::from_values(
        &fixture.prepared.session.runner,
        fixture.prepared.session.permission_mode.as_deref(),
        Some("full"),
    )
    .unwrap();
    tokio::time::timeout(
        Duration::from_secs(20),
        run_tool_loop_context_frozen(
            &fixture.turn,
            &fixture.context,
            &mut messages,
            &channel,
            &abort,
            &mut outcome,
            Some(&mut fixture.prepared),
            None,
            permission::Policy::Full,
            true,
            Some(&parent),
        ),
    )
    .await
    .expect("合成图片主循环超时")
    .unwrap();
    model.join();

    let requests = model.requests.lock().unwrap();
    assert_eq!(
        requests.len(),
        2,
        "真实读取结果进入下一次模型请求后结束父轮"
    );
    assert!(!requests[0].to_string().contains(PNG));
    let pixels = actual_image(&requests[1], protocol);
    assert_eq!(
        base64::engine::general_purpose::STANDARD
            .decode(pixels)
            .unwrap(),
        fixture.png
    );
    assert_eq!(pixels, PNG);
    assert_eq!(outcome.assistant_text, FINAL);
    assert_eq!(outcome.tool_uses.len(), 1);
    assert_eq!(outcome.tool_uses[0].1, "image_artifact_read");
    assert_eq!(outcome.tool_results.len(), 1);
    assert!(!outcome.tool_results[0].2, "真实受管图片读取应成功");
    let actual: Value = serde_json::from_str(&outcome.tool_results[0].1).unwrap();
    assert_eq!(actual["artifactRef"], ARTIFACT_REF);
    assert_eq!(actual["verified"], true);
    assert_eq!(actual["width"], 1);
    assert_eq!(actual["height"], 1);
    assert_eq!(final_model_answer(&messages), Some(FINAL));
    assert!(!outcome.aborted && !outcome.is_error);
    assert!(!serde_json::to_string(&messages).unwrap().contains(PNG));
    assert!(!format!("{:?}{:?}", outcome.tool_uses, outcome.tool_results).contains(PNG));
    assert!(!serde_json::to_string(&*events.lock().unwrap())
        .unwrap()
        .contains(PNG));
    drop(requests);

    outcome.set_work_timing(
        &fixture.prepared.user_id,
        &fixture.prepared.user_id,
        started.elapsed().as_millis().max(1) as u64,
    );
    let transcript = persistable_transcript(
        messages
            .get(fixture.prepared.base_len.saturating_sub(1)..)
            .unwrap(),
    );
    {
        let guard = crate::db::conn().unwrap();
        fixture
            .prepared
            .persist_terminal(guard.as_ref().unwrap(), &outcome, &transcript, None)
            .unwrap();
    }
    // 独立打开同一磁盘库证明回放不是依赖本轮内存；不重新初始化或重放任何工具。
    let reopened = rusqlite::Connection::open(&fixture.database).unwrap();
    let state: String = reopened
        .query_row(
            "SELECT state FROM platform_turn_lifecycle WHERE sessionId=?1 AND turnId=?2",
            params![fixture.turn.session_id, fixture.prepared.user_id],
            |row| row.get(0),
        )
        .unwrap();
    assert_eq!(state, "completed");
    let stored: String = reopened
        .query_row(
            "SELECT transcriptJson FROM session_context_turn WHERE userMessageId=?1",
            [&fixture.prepared.user_id],
            |row| row.get(0),
        )
        .unwrap();
    assert!(!stored.contains(PNG));
    assert!(stored.contains(ARTIFACT_REF) && stored.contains(FINAL));
    let rows: Vec<(String, String, Option<String>)> = reopened
        .prepare(
            "SELECT role,content,metaJson FROM message WHERE sessionId=?1 ORDER BY createdAt,rowid",
        )
        .unwrap()
        .query_map([&fixture.turn.session_id], |row| {
            Ok((row.get(0)?, row.get(1)?, row.get(2)?))
        })
        .unwrap()
        .map(Result::unwrap)
        .collect();
    assert!(rows
        .iter()
        .any(|row| row.0 == "assistant" && row.1 == FINAL));
    assert_eq!(rows.iter().filter(|row| row.0 == "tool_use").count(), 1);
    assert_eq!(rows.iter().filter(|row| row.0 == "tool_result").count(), 1);
    assert!(!serde_json::to_string(&rows).unwrap().contains(PNG));
    let history =
        crate::commands::platform_context::load_history(&reopened, &fixture.prepared.scope)
            .unwrap();
    assert_eq!(history.len(), 1);
    assert!(history[0]
        .messages
        .iter()
        .any(|message| matches!(message,ChatMsg::Assistant{text,..} if text==FINAL)));
    assert!(!serde_json::to_string(&history[0].messages)
        .unwrap()
        .contains(PNG));
    eprintln!(
        "CR141 {protocol} 完整图片父轮及重开证据：{}",
        fixture.root.display()
    );
    // 全局数据库仍持有文件，临时根保留供复核，不尝试删除打开中的数据库或用户资料。
}

#[cfg(windows)]
#[tokio::test]
async fn cr141_openai_parent_reads_managed_image_and_persists_final_answer_without_pixels() {
    full_image_loop("openai").await;
}

#[cfg(windows)]
#[tokio::test]
async fn cr141_anthropic_parent_reads_managed_image_and_persists_final_answer_without_pixels() {
    full_image_loop("anthropic").await;
}
