use super::super::{build_platform_body, EffortMap};
use super::*;
use std::io::Read;

const ARTIFACT_REF: &str = "image-0123456789abcdef0123456789abcdef";

fn exchange(name: &str) -> (ToolCall, Vec<ChatMsg>, String) {
    let call = ToolCall {
        id: "read-current".into(),
        name: name.into(),
        arguments: json!({"artifactRef":ARTIFACT_REF}).to_string(),
    };
    let result =
        json!({"artifactRef":ARTIFACT_REF,"verified":true,"filePath":"not-an-authority.png"})
            .to_string();
    let messages = vec![
        ChatMsg::User("核验本次图片".into()),
        ChatMsg::Assistant {
            text: String::new(),
            tool_calls: vec![call.clone()],
            raw_blocks: Vec::new(),
        },
        ChatMsg::Tool {
            call_id: call.id.clone(),
            content: result.clone(),
            is_error: false,
        },
    ];
    (call, messages, result)
}
fn body(protocol: &str, messages: &[ChatMsg]) -> Value {
    build_platform_body(
        protocol,
        "fixture",
        None,
        &EffortMap::new(),
        messages,
        &[],
        false,
    )
    .unwrap()
}
fn content() -> Vec<Value> {
    vec![json!({"type":"image","mimeType":"image/png","data":"trusted-test-pixels"})]
}
fn budget() -> ContextBudget {
    ContextBudget::from_model(Some(32768), None)
}

#[test]
fn cr141_current_managed_image_is_native_in_both_protocols_and_not_persisted() {
    let (call, messages, result) = exchange("image_artifact_read");
    let persisted = serde_json::to_string(&messages).unwrap();
    let mut reads = CurrentImageReads::default();
    reads.remember(&call, &result, false);
    for protocol in ["openai", "anthropic"] {
        let mut payload = body(protocol, &messages);
        let mut resolutions = 0;
        reads.attach(
            &mut payload,
            &messages,
            protocol,
            true,
            true,
            &budget(),
            |reference| {
                resolutions += 1;
                assert_eq!(reference, ARTIFACT_REF);
                Ok(content())
            },
        );
        assert_eq!(resolutions, 1);
        if protocol == "openai" {
            assert_eq!(payload["messages"][2]["role"], "tool");
            assert_eq!(payload["messages"][3]["content"][1]["type"], "image_url");
            assert_eq!(
                payload["messages"][3]["content"][1]["image_url"]["url"],
                "data:image/png;base64,trusted-test-pixels"
            );
        } else {
            let image = &payload["messages"][2]["content"][0]["content"][1];
            assert_eq!(image["type"], "image");
            assert_eq!(image["source"]["media_type"], "image/png");
            assert_eq!(image["source"]["data"], "trusted-test-pixels");
        }
    }
    assert_eq!(serde_json::to_string(&messages).unwrap(), persisted);
    assert!(!persisted.contains("trusted-test-pixels"));
}

#[test]
fn cr141_external_error_old_or_mismatched_image_results_never_resolve() {
    for (name, is_error, remember) in [
        ("mcp_external_image_artifact_read", false, true),
        ("image_artifact_read", true, true),
        ("image_artifact_read", false, false),
    ] {
        let (call, messages, result) = exchange(name);
        let mut reads = CurrentImageReads::default();
        if remember {
            reads.remember(&call, &result, is_error);
        }
        let mut payload = body("openai", &messages);
        reads.attach(
            &mut payload,
            &messages,
            "openai",
            true,
            true,
            &budget(),
            |_| panic!("无宿主成功调用，不得访问图片"),
        );
        assert!(!payload.to_string().contains("image_url"));
    }
    let (call, messages, _) = exchange("image_artifact_read");
    let mut reads = CurrentImageReads::default();
    reads.remember(&call, r#"{"artifactRef":"other"}"#, false);
    reads.attach(
        &mut body("openai", &messages),
        &messages,
        "openai",
        true,
        true,
        &budget(),
        |_| panic!("引用不一致"),
    );
}

#[test]
fn cr141_image_rechecks_every_request_and_reports_revocation_instead_of_stale_pixels() {
    let (call, messages, result) = exchange("image_artifact_read");
    let mut reads = CurrentImageReads::default();
    reads.remember(&call, &result, false);
    for protocol in ["openai", "anthropic"] {
        let mut first = body(protocol, &messages);
        reads.attach(
            &mut first,
            &messages,
            protocol,
            true,
            true,
            &budget(),
            |_| Ok(content()),
        );
        assert!(first.to_string().contains("trusted-test-pixels"));
        let mut retry = body(protocol, &messages);
        reads.attach(
            &mut retry,
            &messages,
            protocol,
            true,
            true,
            &budget(),
            |_| Err("IMAGE_ARTIFACT_DENIED".into()),
        );
        assert!(!retry.to_string().contains("trusted-test-pixels"));
        assert!(retry.to_string().contains("未向模型发送图片"));
    }
}

#[test]
fn cr141_image_budget_capability_and_tool_switch_keep_metadata_without_sending_pixels() {
    let (call, messages, result) = exchange("image_artifact_read");
    let mut reads = CurrentImageReads::default();
    reads.remember(&call, &result, false);
    for (visible, vision, budget) in [
        (false, true, budget()),
        (true, false, budget()),
        (true, true, ContextBudget::from_model(Some(5000), None)),
    ] {
        for protocol in ["openai", "anthropic"] {
            let mut payload = body(protocol, &messages);
            reads.attach(
                &mut payload,
                &messages,
                protocol,
                visible,
                vision,
                &budget,
                |_| panic!("不应调用图片解析"),
            );
            assert!(payload.to_string().contains("未向模型发送"));
            assert!(payload.to_string().contains(ARTIFACT_REF));
            assert!(!payload.to_string().contains("trusted-test-pixels"));
        }
    }
}

#[test]
fn cr141_openai_images_follow_all_parallel_tool_results() {
    let (call, mut messages, result) = exchange("image_artifact_read");
    if let ChatMsg::Assistant { tool_calls, .. } = &mut messages[1] {
        tool_calls.push(ToolCall {
            id: "other-tool".into(),
            name: "project_list".into(),
            arguments: "{}".into(),
        });
    }
    messages.push(ChatMsg::Tool {
        call_id: "other-tool".into(),
        content: "{}".into(),
        is_error: false,
    });
    messages.push(ChatMsg::Assistant {
        text: "核验结果".into(),
        tool_calls: Vec::new(),
        raw_blocks: Vec::new(),
    });
    let mut reads = CurrentImageReads::default();
    reads.remember(&call, &result, false);
    let mut payload = body("openai", &messages);
    reads.attach(
        &mut payload,
        &messages,
        "openai",
        true,
        true,
        &budget(),
        |_| Ok(content()),
    );
    assert_eq!(payload["messages"][2]["role"], "tool");
    assert_eq!(payload["messages"][3]["role"], "tool");
    assert_eq!(payload["messages"][4]["content"][1]["type"], "image_url");
    assert_eq!(payload["messages"][5]["role"], "assistant");
}

#[test]
fn cr141_only_four_current_images_can_be_sent_in_one_request() {
    let mut reads = CurrentImageReads::default();
    let mut messages = vec![ChatMsg::User("核验本轮五个合成产物".into())];
    for index in 0..5 {
        let reference = format!("image-{index}");
        let call = ToolCall {
            id: format!("read-{index}"),
            name: "image_artifact_read".into(),
            arguments: json!({"artifactRef":reference}).to_string(),
        };
        let result = json!({"artifactRef":reference}).to_string();
        reads.remember(&call, &result, false);
        messages.push(ChatMsg::Assistant {
            text: String::new(),
            tool_calls: vec![call.clone()],
            raw_blocks: Vec::new(),
        });
        messages.push(ChatMsg::Tool {
            call_id: call.id,
            content: result,
            is_error: false,
        });
    }
    let mut payload = body("openai", &messages);
    let mut selected = Vec::new();
    reads.attach(
        &mut payload,
        &messages,
        "openai",
        true,
        true,
        &ContextBudget::from_model(Some(262144), None),
        |reference| {
            selected.push(reference.to_owned());
            Ok(content())
        },
    );
    assert_eq!(selected, ["image-4", "image-3", "image-2", "image-1"]);
    assert_eq!(
        payload["messages"]
            .as_array()
            .unwrap()
            .iter()
            .filter(|message| message["content"].is_array())
            .count(),
        4
    );
    assert!(payload.to_string().contains("本轮图片数量或上下文预算不足"));
}

#[test]
fn cr141_repeat_image_reads_do_not_consume_another_preview_slot() {
    let (call, mut messages, result) = exchange("image_artifact_read");
    let mut reads = CurrentImageReads::default();
    reads.remember(&call, &result, false);
    let repeated = ToolCall {
        id: "repeat".into(),
        ..call
    };
    reads.remember(&repeated, &result, false);
    messages.push(ChatMsg::Assistant {
        text: String::new(),
        tool_calls: vec![repeated],
        raw_blocks: Vec::new(),
    });
    messages.push(ChatMsg::Tool {
        call_id: "repeat".into(),
        content: result,
        is_error: false,
    });
    let mut payload = body("openai", &messages);
    let mut count = 0;
    reads.attach(
        &mut payload,
        &messages,
        "openai",
        true,
        true,
        &budget(),
        |_| {
            count += 1;
            Ok(content())
        },
    );
    assert_eq!(count, 1);
    assert_eq!(payload["messages"][5]["content"][1]["type"], "image_url");
    assert!(payload["messages"][2]["content"]
        .as_str()
        .unwrap()
        .contains("无需重复发送"));
}

#[cfg(windows)]
fn registered_fixture() -> (
    rusqlite::Connection,
    crate::commands::ai_tools::ToolContext,
    Value,
    Vec<u8>,
) {
    use base64::Engine;
    let conn = rusqlite::Connection::open_in_memory().unwrap();
    conn.execute_batch("CREATE TABLE session(id TEXT PRIMARY KEY,projectId TEXT,featureId TEXT,permissionMode TEXT,runner TEXT);
        CREATE TABLE platform_turn_lifecycle(sessionId TEXT,turnId TEXT,state TEXT,createdAt INTEGER,ownerEpoch TEXT);
        CREATE TABLE capability(id TEXT,kind TEXT,name TEXT,enabled INTEGER);
        CREATE TABLE setting_default(scope TEXT,key TEXT,value TEXT,PRIMARY KEY(scope,key));
        CREATE TABLE image_gen_config(id TEXT PRIMARY KEY,enabled INTEGER);
        INSERT INTO image_gen_config VALUES('default',1);
        INSERT INTO session VALUES('parent','project',NULL,'platform:full','platform');").unwrap();
    conn.execute(
        "INSERT INTO platform_turn_lifecycle VALUES('parent','turn','accepted',1,?1)",
        [crate::commands::platform_turn_lifecycle::owner_epoch()],
    )
    .unwrap();
    crate::commands::image_artifacts::ensure_schema(&conn).unwrap();
    let root = std::env::temp_dir().join(crate::models::new_id("cr141-platform-image"));
    std::fs::create_dir_all(root.join("generated-images")).unwrap();
    let source = root.join("generated-images/actual.png");
    let bytes=base64::engine::general_purpose::STANDARD.decode("iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAIAAACQd1PeAAAADElEQVR4nGPgLjgPAAHUAUv3HjZaAAAAAElFTkSuQmCC").unwrap();
    std::fs::write(&source, &bytes).unwrap();
    let properties = crate::commands::image_gen::inspect_artifact(&source).unwrap();
    let identity =
        crate::commands::fs::guard::identity(&std::fs::File::open(&source).unwrap()).unwrap();
    let now = crate::models::now_ms();
    // 隔离登记表示宿主已生成的合成产物，不读取真实数据或调用供应商。
    conn.execute("INSERT INTO generated_image_artifact(artifactRef,parentSessionId,turnId,projectId,filePath,fileIdentity,sha256,byteSize,mime,width,height,createdAt,expiresAt)
        VALUES(?1,'parent','turn','project',?2,?3,?4,?5,?6,?7,?8,?9,?10)",
        rusqlite::params![ARTIFACT_REF,source.to_string_lossy(),identity,properties.sha256,properties.byte_size as i64,
            properties.mime,properties.width,properties.height,now,now+60000]).unwrap();
    let ctx = crate::commands::ai_tools::ToolContext {
        project_id: Some("project".into()),
        data_dir: root,
        execution_feature_id: None,
        session_id: Some("parent".into()),
    };
    let metadata = crate::commands::image_artifacts::mcp_content_on(
        &conn,
        &ctx,
        &json!({"artifactRef":ARTIFACT_REF}),
        None,
        now,
    )
    .unwrap();
    let value = serde_json::from_str(metadata[0]["text"].as_str().unwrap()).unwrap();
    (conn, ctx, value, bytes)
}

#[cfg(windows)]
#[tokio::test]
async fn cr141_actual_artifact_pixels_reach_both_native_http_protocols_and_retry_rechecks_scope() {
    use super::super::{request_model_prepared_guarded, PlatformTurn};
    use base64::Engine;
    use std::sync::{Arc, Mutex};
    for protocol in ["openai", "anthropic"] {
        let (conn, ctx, metadata, bytes) = registered_fixture();
        let conn = Arc::new(Mutex::new(conn));
        let server = tiny_http::Server::http("127.0.0.1:0").unwrap();
        let address = format!("http://{}/", server.server_addr());
        let collected = Arc::new(Mutex::new(Vec::<Value>::new()));
        let received = collected.clone();
        let database = conn.clone();
        let reply = if protocol == "anthropic" {
            "data: {\"type\":\"message_start\",\"message\":{\"usage\":{\"input_tokens\":1}}}\n\ndata: {\"type\":\"content_block_delta\",\"index\":0,\"delta\":{\"type\":\"text_delta\",\"text\":\"已核验合成图片\"}}\n\ndata: {\"type\":\"message_delta\",\"delta\":{\"stop_reason\":\"end_turn\"},\"usage\":{\"output_tokens\":1}}\n\ndata: {\"type\":\"message_stop\"}\n\n"
        } else {
            "data: {\"choices\":[{\"delta\":{\"content\":\"已核验合成图片\"},\"finish_reason\":\"stop\"}]}\n\ndata: [DONE]\n\n"
        };
        let worker = std::thread::spawn(move || {
            for index in 0..2 {
                let mut request = server
                    .recv_timeout(std::time::Duration::from_secs(10))
                    .unwrap()
                    .expect("本机协议请求");
                let mut raw = String::new();
                request.as_reader().read_to_string(&mut raw).unwrap();
                received
                    .lock()
                    .unwrap()
                    .push(serde_json::from_str(&raw).unwrap());
                if index == 0 {
                    database
                        .lock()
                        .unwrap()
                        .execute("UPDATE platform_turn_lifecycle SET state='completed'", [])
                        .unwrap();
                    request
                        .respond(
                            tiny_http::Response::from_string("temporary fixture failure")
                                .with_status_code(503),
                        )
                        .unwrap();
                } else {
                    request
                        .respond(
                            tiny_http::Response::from_string(reply).with_header(
                                tiny_http::Header::from_bytes("Content-Type", "text/event-stream")
                                    .unwrap(),
                            ),
                        )
                        .unwrap();
                }
            }
        });
        let (call, mut messages, _) = exchange("image_artifact_read");
        let original = metadata.to_string();
        if let ChatMsg::Tool { content, .. } = &mut messages[2] {
            *content = original.clone();
        }
        let audit = serde_json::to_string(&messages).unwrap();
        let mut reads = CurrentImageReads::default();
        reads.remember(&call, &original, false);
        let turn = PlatformTurn {
            session_id: "parent".into(),
            project_id: Some("project".into()),
            protocol: protocol.into(),
            base_url: address,
            api_key: "isolated-only".into(),
            model_id: "fixture".into(),
            effort: None,
            efforts: EffortMap::new(),
            extra_headers: Vec::new(),
            client_identity: None,
        };
        let (_stop, abort) = tokio::sync::watch::channel(false);
        let result = request_model_prepared_guarded(
            &turn,
            || {
                let mut payload = body(protocol, &messages);
                reads.attach(
                    &mut payload,
                    &messages,
                    protocol,
                    true,
                    true,
                    &budget(),
                    |reference| {
                        crate::commands::image_artifacts::mcp_content_on(
                            &conn.lock().unwrap(),
                            &ctx,
                            &json!({"artifactRef":reference}),
                            None,
                            crate::models::now_ms(),
                        )
                    },
                );
                Ok(payload)
            },
            None,
            &abort,
            None,
        )
        .await
        .map_err(|failure| failure.message)
        .unwrap();
        worker.join().unwrap();
        assert_eq!(result.text, "已核验合成图片");
        let received = collected.lock().unwrap();
        assert_eq!(
            received.len(),
            2,
            "仅503握手失败重试，没有重新生图或执行工具"
        );
        let encoded = base64::engine::general_purpose::STANDARD.encode(bytes);
        assert!(received[0].to_string().contains(&encoded));
        assert!(!received[1].to_string().contains(&encoded));
        assert!(received[1].to_string().contains("未向模型发送图片"));
        assert_eq!(serde_json::to_string(&messages).unwrap(), audit);
        assert!(
            !audit.contains(&encoded),
            "持久 transcript 只保留引用和实测属性"
        );
        drop(received);
        drop(conn);
        let cleanup = ctx.data_dir.canonicalize().unwrap();
        let temporary = std::env::temp_dir().canonicalize().unwrap();
        assert!(cleanup.starts_with(&temporary) && cleanup != temporary);
        assert!(cleanup
            .file_name()
            .unwrap()
            .to_string_lossy()
            .starts_with("cr141-platform-image"));
        std::fs::remove_dir_all(cleanup).unwrap();
    }
}

#[test]
fn cr141_image_model_rechecks_live_capability_and_frozen_endpoint() {
    use super::super::{platform_image_model, PlatformTurn};
    let conn = rusqlite::Connection::open_in_memory().unwrap();
    conn.execute_batch("CREATE TABLE session(id TEXT,providerId TEXT,modelId TEXT);
        CREATE TABLE provider(id TEXT,protocol TEXT,disabled INTEGER);
        CREATE TABLE provider_endpoint(id TEXT,providerId TEXT,protocol TEXT,baseUrl TEXT,enabled INTEGER,createdAt INTEGER);
        CREATE TABLE model(providerId TEXT,modelId TEXT,vision INTEGER);
        INSERT INTO session VALUES('parent','fixture-provider','fixture');
        INSERT INTO provider VALUES('fixture-provider','openai',0);
        INSERT INTO provider_endpoint VALUES('endpoint','fixture-provider','openai','http://127.0.0.1:9191/v1',1,1);
        INSERT INTO model VALUES('fixture-provider','fixture',1);").unwrap();
    let turn = PlatformTurn {
        session_id: "parent".into(),
        project_id: None,
        protocol: "openai".into(),
        base_url: "http://127.0.0.1:9191/v1/chat/completions".into(),
        api_key: "fixture".into(),
        model_id: "fixture".into(),
        effort: None,
        efforts: EffortMap::new(),
        extra_headers: Vec::new(),
        client_identity: None,
    };
    assert!(platform_image_model(&conn, &turn).unwrap());
    conn.execute("UPDATE model SET vision=0", []).unwrap();
    assert!(!platform_image_model(&conn, &turn).unwrap());
    conn.execute("UPDATE model SET vision=1", []).unwrap();
    conn.execute(
        "UPDATE provider_endpoint SET baseUrl='http://127.0.0.1:9192/v1'",
        [],
    )
    .unwrap();
    assert!(
        !platform_image_model(&conn, &turn).unwrap(),
        "新的能力不能使图片发往旧冻结端点"
    );
    conn.execute(
        "UPDATE provider_endpoint SET baseUrl='http://127.0.0.1:9191/v1'",
        [],
    )
    .unwrap();
    conn.execute("UPDATE provider SET disabled=1", []).unwrap();
    assert!(!platform_image_model(&conn, &turn).unwrap());
}
