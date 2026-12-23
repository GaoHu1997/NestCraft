//! 仅测试：真实子进程、stdin EOF、工作目录、三种协议、原生续接参数与进程树。
use std::{
    io::{BufRead, Read, Write},
    time::Duration,
};
fn q(s: &str) -> String {
    format!(
        "\"{}\"",
        s.replace('\\', "\\\\")
            .replace('"', "\\\"")
            .replace('\n', "\\n")
            .replace('\r', "\\r")
    )
}

fn grok_prompt(stdin: &mut impl BufRead, model: &str) -> String {
    let mut line = String::new();
    let session = format!(r#"{{"sessionId":"fixture-grok","models":{{"availableModels":[{{"modelId":{}}}]}}}}"#, q(model));
    for (id, method, result) in [
        (1, "initialize", r#"{"protocolVersion":1}"#),
        (2, "session/new", session.as_str()),
        (3, "session/set_model", "{}"),
    ] {
        line.clear();
        assert!(stdin.read_line(&mut line).unwrap() > 0 && line.contains(method));
        if method == "session/set_model" {
            assert!(line.contains(&format!("\"modelId\":{}", q(model))));
        }
        println!(r#"{{"jsonrpc":"2.0","id":{id},"result":{result}}}"#);
        std::io::stdout().flush().unwrap();
    }
    line.clear();
    assert!(stdin.read_line(&mut line).unwrap() > 0 && line.contains("session/prompt"));
    let value = line.split_once("\"text\":\"").unwrap().1;
    let mut prompt = String::new();
    let mut chars = value.chars();
    while let Some(ch) = chars.next() {
        match ch {
            '"' => break,
            '\\' => prompt.push(match chars.next().unwrap() { 'n' => '\n', 'r' => '\r', 't' => '\t', ch => ch }),
            ch => prompt.push(ch),
        }
    }
    prompt
}
fn main() {
    let args: Vec<String> = std::env::args().skip(1).collect();
    if args.iter().any(|arg| arg == "--version") {
        println!("9.9.9-cr115-fixture");
        return;
    }
    if args.first().map(String::as_str) == Some("--held-child") {
        std::thread::sleep(Duration::from_millis(1800));
        std::fs::write(&args[1], "orphan survived").unwrap();
        return;
    }
    let cli = if args.first().map(String::as_str) == Some("exec") {
        "codex"
    } else if args.iter().any(|s| s == "-p") {
        "claude"
    } else {
        "grok"
    };
    let resume = args
        .windows(2)
        .find(|w| w[0] == "--resume" || w[0] == "resume")
        .map(|w| w[1].clone());
    let model = args
        .windows(2)
        .find(|w| w[0] == "--model" || w[0] == "-m")
        .map(|w| w[1].as_str())
        .unwrap_or("");
    let (endpoint, key, home) = match cli {
        "claude" => (
            "ANTHROPIC_BASE_URL",
            "ANTHROPIC_AUTH_TOKEN",
            "CLAUDE_CONFIG_DIR",
        ),
        "codex" => (
            "OPENAI_BASE_URL",
            "AGENT_WORKBENCH_PROVIDER_KEY",
            "CODEX_HOME",
        ),
        _ => ("GROK_XAI_API_BASE_URL", "XAI_API_KEY", "GROK_HOME"),
    };
    let secret = std::env::var(key).unwrap_or_default();
    let endpoint = std::env::var(endpoint).unwrap_or_default();
    let home = std::env::var(home).unwrap_or_default();
    // 不回显凭证；缺注入直接使真实子进程失败，避免测试只验证 argv 字符串。
    assert!(
        !secret.is_empty() && !endpoint.is_empty() && !model.is_empty() && !home.is_empty(),
        "缺少平台模型注入"
    );
    if cli == "claude" {
        let settings = args.windows(2).find(|w| w[0] == "--settings").unwrap();
        let text = std::fs::read_to_string(&settings[1]).unwrap();
        assert!(
            text.contains(&secret) && text.contains(model) && text.contains(&endpoint),
            "Claude 受管配置没有到达子进程"
        );
    }
    if cli == "codex" && resume.is_some() && args.iter().any(|a| a == "--sandbox") {
        std::process::exit(9);
    }
    if model == "cr115-early-exit" {
        eprintln!("PRIVATE_STDERR {} invalid argument", secret);
        std::process::exit(9);
    }
    let mut stdin = std::io::stdin().lock();
    let prompt = if cli == "grok" {
        assert_eq!(args.last().map(String::as_str), Some("stdio"));
        grok_prompt(&mut stdin, model)
    } else {
        let mut prompt = String::new();
        stdin.read_to_string(&mut prompt).unwrap();
        prompt
    };
    let field = |key: &str| {
        prompt
            .lines()
            .find_map(|l| l.strip_prefix(&format!("{key}=")))
            .unwrap_or("")
            .to_string()
    };
    if !field("childMarker").is_empty() {
        std::process::Command::new(std::env::current_exe().unwrap())
            .args(["--held-child", &field("childMarker")])
            .spawn()
            .unwrap();
    }
    if field("status") == "startup-exit" {
        eprintln!("PRIVATE_STDERR {} {}", secret, "私有正文".repeat(6000));
        eprintln!("error: unknown option --private-example");
        std::process::exit(7);
    }
    eprintln!("CR115_PRIVATE_STDERR_MUST_NEVER_BE_FORWARDED");
    if cli == "claude" {
        println!("{{\"type\":\"system\",\"session_id\":\"fixture-claude\"}}");
    }
    if cli == "codex" {
        println!("{{\"type\":\"thread.started\",\"thread_id\":\"fixture-codex\"}}");
    }
    std::io::stdout().flush().unwrap();
    let delay = field("delay").parse().unwrap_or(20);
    std::thread::sleep(Duration::from_millis(delay));
    let status = field("status");
    if status == "exit" {
        std::process::exit(4);
    }
    let result = format!(
        "label={};cwd={};resume={};injectedModel={};endpoint={};profile={};args={}",
        field("label"),
        std::env::current_dir().unwrap().display(),
        resume.unwrap_or_default(),
        model,
        endpoint,
        home,
        args.join(" ")
    );
    let text = if status == "long" {
        format!("{result}\n{}", "这是一段用于检查滚动的合成输出。\n".repeat(1300))
    } else {
        result
    };
    if status == "wide" {
        match cli {
            "claude" => println!(
                "{{\"type\":\"user\",\"message\":{{\"content\":[{{\"type\":\"tool_result\",\"tool_use_id\":\"t-wide\",\"content\":\"{}\"}}]}}}}",
                "x".repeat(300 * 1024)
            ),
            "codex" => println!(
                "{{\"type\":\"item.completed\",\"item\":{{\"id\":\"t-wide\",\"type\":\"command_execution\",\"command\":\"fixture wide\",\"aggregated_output\":\"{}\",\"exit_code\":0}}}}",
                "x".repeat(300 * 1024)
            ),
            _ => println!(
                r#"{{"jsonrpc":"2.0","method":"session/update","params":{{"sessionId":"fixture-grok","update":{{"sessionUpdate":"agent_thought_chunk","content":{{"type":"text","text":"{}"}}}}}}}}"#,
                "x".repeat(3 * 1024 * 1024)
            ),
        }
    }
    match cli {
        "claude" => {
            println!("{{\"type\":\"assistant\",\"message\":{{\"content\":[{{\"type\":\"text\",\"text\":{}}},{{\"type\":\"tool_use\",\"id\":\"t1\",\"name\":\"Read\",\"input\":{{\"path\":\"fixture.txt\"}}}}]}}}}",q(&text));
            println!("{{\"type\":\"user\",\"message\":{{\"content\":[{{\"type\":\"tool_result\",\"tool_use_id\":\"t1\",\"content\":\"fixture only\"}}]}}}}");
            println!("{{\"type\":\"result\",\"session_id\":\"fixture-claude\",\"is_error\":{},\"result\":{},\"usage\":{{\"input_tokens\":12,\"output_tokens\":3}}}}",status=="error",q(&text));
        }
        "codex" => {
            println!("{{\"type\":\"item.completed\",\"item\":{{\"id\":\"t1\",\"type\":\"command_execution\",\"command\":\"fixture read\",\"aggregated_output\":\"fixture only\",\"exit_code\":0}}}}");
            println!("{{\"type\":\"item.completed\",\"item\":{{\"type\":\"agent_message\",\"text\":{}}}}}",q(&text));
            if status == "error" {
                println!(
                    "{{\"type\":\"turn.failed\",\"error\":{{\"message\":\"fixture failure\"}}}}"
                );
            } else {
                println!("{{\"type\":\"turn.completed\",\"usage\":{{\"input_tokens\":12,\"output_tokens\":3}}}}");
            }
        }
        _ => {
            if status == "approval" {
                println!(r#"{{"jsonrpc":"2.0","id":0,"method":"session/request_permission","params":{{"sessionId":"fixture-grok","toolCall":{{"toolCallId":"fixture-tool","title":"Fixture command","kind":"execute","rawInput":{{"command":"diagnostic"}}}},"options":[{{"kind":"allow_always","optionId":"permanent"}},{{"kind":"allow_once","optionId":"one"}},{{"kind":"reject_once","optionId":"no"}}]}}}}"#);
                std::io::stdout().flush().unwrap();
                let mut decision = String::new();
                stdin.read_line(&mut decision).unwrap();
                if !decision.contains("\"optionId\":\"one\"") {
                    assert!(decision.contains("\"optionId\":\"no\""));
                    println!(r#"{{"jsonrpc":"2.0","id":4,"result":{{"stopReason":"cancelled"}}}}"#);
                    return;
                }
            }
            println!(r#"{{"jsonrpc":"2.0","method":"session/update","params":{{"sessionId":"fixture-grok","update":{{"sessionUpdate":"agent_message_chunk","content":{{"type":"text","text":{}}}}}}}}}"#, q(&text));
            if status == "error" {
                println!(r#"{{"jsonrpc":"2.0","id":4,"error":{{"code":-32603,"message":"fixture failure"}}}}"#);
            } else {
                println!(r#"{{"jsonrpc":"2.0","id":4,"result":{{"stopReason":"end_turn"}}}}"#);
            }
        }
    }
}
