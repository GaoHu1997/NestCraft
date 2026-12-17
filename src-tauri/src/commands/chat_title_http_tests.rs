use super::*;
use std::{
    io::{BufRead, BufReader, Write},
    net::TcpListener,
    sync::mpsc,
};

fn roundtrip(protocol: Protocol, response: Value) -> (Value, Result<Completion, String>) {
    let listener = TcpListener::bind("127.0.0.1:0").unwrap();
    let url = format!("http://{}/fixture", listener.local_addr().unwrap());
    let (sender, receiver) = mpsc::channel();
    let server = std::thread::spawn(move || {
        let (mut stream, _) = listener.accept().unwrap();
        stream
            .set_read_timeout(Some(Duration::from_secs(5)))
            .unwrap();
        let mut reader = BufReader::new(stream.try_clone().unwrap());
        let mut size = 0;
        loop {
            let mut line = String::new();
            reader.read_line(&mut line).unwrap();
            if line == "\r\n" {
                break;
            }
            if let Some((name, value)) = line.split_once(':') {
                if name.eq_ignore_ascii_case("Content-Length") {
                    size = value.trim().parse().unwrap();
                }
            }
        }
        let mut body = vec![0; size];
        reader.read_exact(&mut body).unwrap();
        sender
            .send(serde_json::from_slice::<Value>(&body).unwrap())
            .unwrap();
        let bytes = response.to_string();
        write!(stream,"HTTP/1.1 200 OK\r\nContent-Type: application/json\r\nContent-Length: {}\r\nConnection: close\r\n\r\n{}",bytes.len(),bytes).unwrap();
    });
    let mut model = HttpModel::new(
        url,
        "fixture-model".into(),
        "fixture-secret".into(),
        protocol,
        vec![],
    )
    .unwrap();
    let result = model.complete_bounded(
        "只生成标题",
        "合成输入",
        256,
        &AtomicBool::new(false),
        Duration::from_secs(5),
        64 * 1024,
    );
    let request = receiver.recv_timeout(Duration::from_secs(5)).unwrap();
    server.join().unwrap();
    (request, result)
}

#[test]
fn title_http_chat_responses_anthropic_are_bounded_text_only_requests() {
    for (protocol, response) in [
        (
            Protocol::Chat,
            json!({"choices":[{"finish_reason":"stop","message":{"content":"{\"title\":\"修复登录\"}"}}],"usage":{"completion_tokens":12}}),
        ),
        (
            Protocol::Responses,
            json!({"status":"completed","output":[{"type":"message","content":[{"type":"output_text","text":"{\"title\":\"修复登录\"}"}]}],"usage":{"output_tokens":12}}),
        ),
        (
            Protocol::Anthropic,
            json!({"stop_reason":"end_turn","content":[{"type":"text","text":"{\"title\":\"修复登录\"}"}],"usage":{"output_tokens":12}}),
        ),
    ] {
        let (request, result) = roundtrip(protocol, response);
        let result = result.unwrap();
        assert_eq!(result.text, "{\"title\":\"修复登录\"}");
        assert_eq!(result.output_tokens, 12);
        assert!(request.get("tools").is_none());
        assert!(request.get("tool_choice").is_none());
        match protocol {
            Protocol::Responses => {
                assert_eq!(request["max_output_tokens"], 256);
                assert_eq!(request["store"], false);
                assert_eq!(request["instructions"], "只生成标题");
            }
            _ => {
                assert_eq!(request["max_tokens"], 256);
                assert_eq!(
                    request["messages"].as_array().unwrap().last().unwrap()["content"],
                    "合成输入"
                );
            }
        }
    }
}

#[test]
fn title_http_rejects_incomplete_over_budget_and_tool_output() {
    for response in [
        json!({"choices":[{"finish_reason":"length","message":{"content":"{}"}}]}),
        json!({"choices":[{"finish_reason":"stop","message":{"content":"{}"}}],"usage":{"completion_tokens":300}}),
        json!({"choices":[{"finish_reason":"stop","message":{"content":"{}","tool_calls":[{}]}}]}),
    ] {
        assert!(roundtrip(Protocol::Chat, response).1.is_err());
    }
    assert!(parse_response(
        Protocol::Responses,
        &json!({"status":"completed","output":[{"type":"function_call"}]}),
        256
    )
    .is_err());
    assert!(parse_response(
        Protocol::Anthropic,
        &json!({"stop_reason":"end_turn","content":[{"type":"tool_use"}]}),
        256
    )
    .is_err());
}
