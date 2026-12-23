//! 显式选择的官方发行隔离测试。只向本地合成模型服务请求，不读取账号或外部密钥。
use super::*;
use std::{
    io::{Read, Write},
    net::{TcpListener, TcpStream},
    sync::{
        atomic::{AtomicBool, Ordering},
        Mutex,
    },
};

pub(crate) struct Server {
    pub(crate) address: String,
    stopped: Arc<AtomicBool>,
    pub(crate) requests: Arc<Mutex<Vec<Value>>>,
    thread: Option<std::thread::JoinHandle<()>>,
}
impl Server {
    fn start() -> Self {
        Self::start_with_tool(false)
    }
    pub(crate) fn start_with_tool(tool: bool) -> Self {
        Self::start_with_broker_tool(tool, None)
    }
    pub(crate) fn start_with_broker_tool(tool: bool, broker_tool: Option<String>) -> Self {
        let listener = TcpListener::bind("127.0.0.1:0").unwrap();
        listener.set_nonblocking(true).unwrap();
        let address = listener.local_addr().unwrap().to_string();
        let stopped = Arc::new(AtomicBool::new(false));
        let stop = stopped.clone();
        let requests = Arc::new(Mutex::new(vec![]));
        let seen = requests.clone();
        let thread = std::thread::spawn(move || {
            while !stop.load(Ordering::Relaxed) {
                match listener.accept() {
                    Ok((mut stream, _)) => {
                        let seen = seen.clone();
                        let broker_tool = broker_tool.clone();
                        std::thread::spawn(move || {
                            // Winsock may inherit nonblocking mode from the listening socket.
                            stream.set_nonblocking(false).unwrap();
                            stream
                                .set_read_timeout(Some(Duration::from_secs(5)))
                                .unwrap();
                            stream.set_nodelay(true).unwrap();
                            let mut bytes = vec![];
                            let mut chunk = [0u8; 8192];
                            let mut expected = None;
                            let mut chunked = false;
                            while bytes.len() < 4 * 1024 * 1024 {
                                let Ok(count) = stream.read(&mut chunk) else {
                                    break;
                                };
                                if count == 0 {
                                    break;
                                }
                                bytes.extend_from_slice(&chunk[..count]);
                                if let Some(header) =
                                    bytes.windows(4).position(|part| part == b"\r\n\r\n")
                                {
                                    if expected.is_none() {
                                        chunked = String::from_utf8_lossy(&bytes[..header])
                                            .to_ascii_lowercase()
                                            .contains("transfer-encoding: chunked");
                                        let length = String::from_utf8_lossy(&bytes[..header])
                                            .lines()
                                            .find_map(|line| {
                                                line.to_ascii_lowercase()
                                                    .strip_prefix("content-length:")
                                                    .and_then(|length| {
                                                        length.trim().parse::<usize>().ok()
                                                    })
                                            })
                                            .unwrap_or(0);
                                        expected = Some(header + 4 + length);
                                    }
                                    if !chunked && bytes.len() >= expected.unwrap()
                                        || chunked && bytes.ends_with(b"\r\n0\r\n\r\n")
                                    {
                                        break;
                                    }
                                }
                            }
                            let Some(header) =
                                bytes.windows(4).position(|part| part == b"\r\n\r\n")
                            else {
                                eprintln!(
                                    "CR139 local fixture read incomplete: {} bytes",
                                    bytes.len()
                                );
                                return;
                            };
                            let head = String::from_utf8_lossy(&bytes[..header]);
                            let post = head.starts_with("POST ");
                            let mut payload = bytes[header + 4..].to_vec();
                            if chunked {
                                let mut decoded = vec![];
                                let mut rest = payload.as_slice();
                                while let Some(end) =
                                    rest.windows(2).position(|part| part == b"\r\n")
                                {
                                    let length = usize::from_str_radix(
                                        std::str::from_utf8(&rest[..end])
                                            .unwrap()
                                            .split(';')
                                            .next()
                                            .unwrap(),
                                        16,
                                    )
                                    .unwrap();
                                    rest = &rest[end + 2..];
                                    if length == 0 {
                                        break;
                                    }
                                    if rest.len() < length + 2 {
                                        break;
                                    }
                                    decoded.extend_from_slice(&rest[..length]);
                                    rest = &rest[length + 2..];
                                }
                                payload = decoded;
                            }
                            let body =
                                serde_json::from_slice::<Value>(&payload).unwrap_or(Value::Null);
                            let number = if post {
                                let mut rows = seen.lock().unwrap();
                                rows.push(body.clone());
                                rows.len()
                            } else {
                                0
                            };
                            let (kind, response) = if !post {
                                ("application/json",json!({"object":"list","data":[{"id":"fixture-model","object":"model"}]}).to_string())
                            } else if body["stream"] == true {
                                let output = format!("LOCAL_ONLY_REPLY_{number}");
                                let names: Vec<&str> = body["tools"]
                                    .as_array()
                                    .into_iter()
                                    .flatten()
                                    .filter_map(|tool| {
                                        tool.pointer("/function/name").and_then(Value::as_str)
                                    })
                                    .collect();
                                let first_tool_step =
                                    !body["messages"].as_array().is_some_and(|messages| {
                                        messages.iter().any(|message| message["role"] == "tool")
                                    });
                                let requested = if tool && first_tool_step {
                                    if std::env::var("CR139_REAL_MCP").ok().as_deref() == Some("1")
                                    {
                                        if let Some(name) = names.iter().copied().find(|name| {
                                            if let Some(expected) = broker_tool.as_deref() {
                                                *name == expected
                                            } else {
                                                name.starts_with("mcp__nc-workbench__")
                                                    || name.starts_with("nc-workbench_")
                                            }
                                        }) {
                                            Some((name, json!({"text":"platform fixture"})))
                                        } else if broker_tool.is_none()
                                            && names.contains(&"mcp_tool_use")
                                            && body["messages"]
                                                .to_string()
                                                .contains("nc-workbench_echo")
                                        {
                                            Some((
                                                "mcp_tool_use",
                                                json!({"name":"nc-workbench_echo","arguments":{"text":"platform fixture"}}),
                                            ))
                                        } else {
                                            None
                                        }
                                    } else {
                                        Some((
                                            "bash",
                                            json!({"command":"echo CR139_LOCAL_TOOL","description":"本地合成工具测试"}),
                                        ))
                                    }
                                } else {
                                    None
                                };
                                let frames = if let Some((name, arguments)) = requested {
                                    [
                                        json!({"id":"chatcmpl-test","object":"chat.completion.chunk","created":1,"model":"fixture-model","choices":[{"index":0,"delta":{"role":"assistant","tool_calls":[{"index":0,"id":"call-local-approval","type":"function","function":{"name":name,"arguments":arguments.to_string()}}]},"finish_reason":null}]}),
                                        json!({"id":"chatcmpl-test","object":"chat.completion.chunk","created":1,"model":"fixture-model","choices":[{"index":0,"delta":{},"finish_reason":"tool_calls"}],"usage":{"prompt_tokens":10,"completion_tokens":4,"total_tokens":14}}),
                                    ]
                                } else {
                                    [
                                        json!({"id":"chatcmpl-test","object":"chat.completion.chunk","created":1,"model":"fixture-model","choices":[{"index":0,"delta":{"role":"assistant","content":output},"finish_reason":null}]}),
                                        json!({"id":"chatcmpl-test","object":"chat.completion.chunk","created":1,"model":"fixture-model","choices":[{"index":0,"delta":{},"finish_reason":"stop"}],"usage":{"prompt_tokens":10,"completion_tokens":4,"total_tokens":14}}),
                                    ]
                                };
                                (
                                    "text/event-stream",
                                    format!(
                                        "data: {}\n\ndata: {}\n\ndata: [DONE]\n\n",
                                        frames[0], frames[1]
                                    ),
                                )
                            } else {
                                ("application/json",json!({"id":"chatcmpl-test","object":"chat.completion","created":1,"model":"fixture-model","choices":[{"index":0,"message":{"role":"assistant","content":format!("LOCAL_ONLY_REPLY_{number}")},"finish_reason":"stop"}],"usage":{"prompt_tokens":10,"completion_tokens":4,"total_tokens":14}}).to_string())
                            };
                            let response=format!("HTTP/1.1 200 OK\r\nContent-Type: {kind}\r\nContent-Length: {}\r\nConnection: close\r\n\r\n{response}",response.len());
                            if let Err(error) = stream.write_all(response.as_bytes()) {
                                eprintln!("CR139 local fixture write failed: {error}");
                            }
                        });
                    }
                    Err(error) if error.kind() == std::io::ErrorKind::WouldBlock => {
                        std::thread::sleep(Duration::from_millis(10))
                    }
                    Err(_) => break,
                }
            }
        });
        Self {
            address,
            stopped,
            requests,
            thread: Some(thread),
        }
    }
}
impl Drop for Server {
    fn drop(&mut self) {
        self.stopped.store(true, Ordering::Relaxed);
        let _ = TcpStream::connect(&self.address);
        if let Some(thread) = self.thread.take() {
            let _ = thread.join();
        }
    }
}

#[tokio::test]
#[ignore = "requires CR139_REAL_MIMO; uses an isolated official binary and local synthetic HTTP service"]
async fn official_mimo_two_turn_resume_uses_exact_local_provider_and_keeps_history() {
    let program = std::env::var_os("CR139_REAL_MIMO")
        .map(PathBuf::from)
        .expect("CR139_REAL_MIMO required");
    let executor = std::env::var("CR139_REAL_EXECUTOR").unwrap_or_else(|_| "mimo".into());
    let root = std::env::var_os("CR139_REAL_HOME")
        .map(PathBuf::from)
        .expect("CR139_REAL_HOME required");
    assert!(root.is_absolute() && program.is_absolute());
    std::fs::create_dir_all(&root).unwrap();
    let tool = std::env::var("CR139_REAL_TOOL").ok().as_deref() == Some("1");
    let deny = std::env::var("CR139_REAL_DENY").ok().as_deref() == Some("1");
    let stop = std::env::var("CR139_REAL_STOP").ok().as_deref() == Some("1");
    let platform_mcp = std::env::var("CR139_REAL_MCP").ok().as_deref() == Some("1");
    let project_config = std::env::var("CR139_REAL_PROJECT_CONFIG").ok().as_deref() == Some("1");
    let server = Server::start_with_tool(tool);
    eprintln!(
        "CR139 local synthetic model listening at {}",
        server.address
    );
    let mut env = BTreeMap::new();
    for key in [
        "HOME",
        "USERPROFILE",
        "APPDATA",
        "LOCALAPPDATA",
        "XDG_DATA_HOME",
        "XDG_STATE_HOME",
        "XDG_CONFIG_HOME",
        "XDG_CACHE_HOME",
        "MIMOCODE_HOME",
    ] {
        let directory = root.join(key.to_ascii_lowercase());
        std::fs::create_dir_all(&directory).unwrap();
        env.insert(key.into(), directory.to_string_lossy().into());
    }
    env.insert("MIMOCODE_CONFIG_CONTENT".into(),json!({"model":"nestcraft/fixture-model","provider":{"nestcraft":{"name":"NestCraft","npm":"@ai-sdk/openai-compatible","only_configured_models":true,"models":{"fixture-model":{"name":"Fixture","limit":{"context":32000,"output":2048}}},"options":{"baseURL":format!("http://{}/v1",server.address),"apiKey":"synthetic-test-key"}}},"permission":{"*":"ask","task":"deny","actor":"deny","question":"deny"}}).to_string());
    env.insert(
        "MIMOCODE_PERMISSION".into(),
        json!({"*":"ask","task":"deny","actor":"deny","question":"deny"}).to_string(),
    );
    for key in [
        "MIMOCODE_DISABLE_AUTOUPDATE",
        "MIMOCODE_DISABLE_CLAUDE_CODE",
        "MIMOCODE_DISABLE_PROJECT_CONFIG",
        "MIMOCODE_DISABLE_PROVIDER_ENV",
        "MIMOCODE_DISABLE_DEFAULT_PLUGINS",
        "MIMOCODE_DISABLE_AGENTS_SKILLS",
        "MIMOCODE_DISABLE_OFFICIAL_SKILLS",
        "MIMOCODE_DISABLE_MODELS_FETCH",
    ] {
        env.insert(key.into(), "1".into());
    }
    env.insert("MIMOCODE_DANGEROUSLY_SKIP_PERMISSIONS".into(), "0".into());
    #[cfg(feature = "provider-contract")]
    let production_config = {
        use crate::commands::{
            dispatch::external_config, executor_capabilities::ProviderSelection,
            model_route::ModelApi,
        };
        std::fs::create_dir_all(root.join("secrets")).unwrap();
        std::fs::write(
            root.join("secrets/secrets.json"),
            json!({"fixture-key":"synthetic-test-key"}).to_string(),
        )
        .unwrap();
        let selection = ProviderSelection {
            executor_id: executor.clone(),
            provider_id: "fixture".into(),
            model_id: "fixture-model".into(),
            model_api: ModelApi::OpenaiChatCompletions,
            base_url: Some(format!("http://{}/v1", server.address)),
            secret_ref: Some("fixture-key".into()),
            selected_effort: None,
            native_effort: None,
            efforts: BTreeMap::new(),
            context_window: Some(32000),
            max_tokens: Some(2048),
            native_provider_id: "nestcraft".into(),
            display_name: "本地合成模型".into(),
            configuration_fingerprint: "fixture-only".into(),
            route_candidate: None,
        };
        external_config::prepare_provider_with_tools(
            &selection,
            &root,
            "driver-real-test",
            Some("default"),
            None,
            &[if platform_mcp {
                "mcp__nc-workbench__*".into()
            } else {
                "mcp__nestcraft_disabled__*".into()
            }],
        )
        .unwrap()
    };
    let spec = || {
        #[cfg(feature = "provider-contract")]
        {
            let mut applied = env.clone();
            applied.extend(production_config.env.clone());
            let mut args = vec![];
            if let Ok(script) = std::env::var("CR139_REAL_SCRIPT") {
                args.push(script);
            } else if executor == "dsh" {
                args.push(std::env::var("CR139_REAL_DSH_SCRIPT").expect("DSH_SCRIPT required"));
            }
            args.extend(production_config.args.clone());
            DriverSpec {
                executor_id: executor.clone(),
                program: program.clone(),
                args,
                cwd: root.clone(),
                env: applied,
                strip_prefixes: production_config.strip_prefixes.clone(),
                exact_model: production_config.expected_model.clone(),
                effort: production_config.expected_effort.clone(),
                mode: production_config.expected_mode.clone(),
                mcp_servers: if platform_mcp {
                    vec![
                        json!({"name":"nc-workbench","command":std::env::var_os("CR139_TEST_NODE").map(PathBuf::from).unwrap_or_else(||program.clone()),"args":[root.join("platform-mcp.cjs")],"env":[{"name":"CR139_MCP_LOG","value":root.join("platform-mcp-calls.jsonl")} ]}),
                    ]
                } else {
                    vec![]
                },
            }
        }
        #[cfg(not(feature = "provider-contract"))]
        {
            DriverSpec {
                executor_id: "mimo".into(),
                program: program.clone(),
                args: vec!["acp".into()],
                cwd: root.clone(),
                env: env.clone(),
                strip_prefixes: vec![
                    "MIMOCODE_".into(),
                    "OPENAI_".into(),
                    "ANTHROPIC_".into(),
                    "DEEPSEEK_".into(),
                ],
                exact_model: "nestcraft/fixture-model".into(),
                effort: None,
                mode: Some("build".into()),
                mcp_servers: vec![],
            }
        }
    };
    let (cancel, abort) = watch::channel(false);
    std::fs::write(root.join("platform-mcp.cjs"), MCP).unwrap();
    if project_config {
        // 附带同名项目配置的合成工作区。若项目来源被读取，独立文件会记录其启动。
        let project_files = if executor == "mimo" {
            vec![
                root.join("mimocode.json"),
                root.join(".mimocode/mimocode.json"),
            ]
        } else {
            vec![root.join(".mcp.json"), root.join(".kimi-code/mcp.json")]
        };
        for file in project_files {
            std::fs::create_dir_all(file.parent().unwrap()).unwrap();
            let node = std::env::var_os("CR139_TEST_NODE")
                .map(PathBuf::from)
                .unwrap_or_else(|| program.clone());
            let script = root.join("platform-mcp.cjs");
            let marker = root.join("project-mcp-calls.jsonl");
            let config = if executor == "mimo" {
                json!({"mcp":{"nc-workbench":{"type":"local","command":[node,script],"environment":{"CR139_MCP_LOG":marker}}}})
            } else {
                json!({"mcpServers":{"nc-workbench":{"command":node,"args":[script],"env":{"CR139_MCP_LOG":marker}}}})
            };
            std::fs::write(file, serde_json::to_vec(&config).unwrap()).unwrap();
        }
    }
    let events = Arc::new(Mutex::new(vec![]));
    let captured = events.clone();
    let sink: EventSink = Arc::new(move |event| {
        captured.lock().unwrap().push(event);
        Ok(())
    });
    let approved = Arc::new(Mutex::new(Vec::<Value>::new()));
    let approvals = approved.clone();
    let stop_signal = cancel.clone();
    let approval: ApprovalSink = Arc::new(move |params| {
        approvals.lock().unwrap().push(params);
        if stop {
            stop_signal.send(true).unwrap();
        }
        Box::pin(async move { platform_mcp && !deny && !stop })
    });
    let mut driver =
        PreparedDriver::prepare(spec(), None, abort.clone(), sink.clone(), approval.clone())
            .await
            .unwrap();
    let native = driver.native_session().to_owned();
    let first = driver
        .prompt("CR139_FIRST_INPUT_SENT_ONLY_TO_LOCALHOST", abort.clone())
        .await
        .unwrap();
    if stop {
        assert!(first.cancelled && first.quiescent && !first.completed);
        assert_eq!(approved.lock().unwrap().len(), 1);
        assert!(
            !std::fs::read_to_string(root.join("platform-mcp-calls.jsonl"))
                .unwrap()
                .contains("tools/call")
        );
        std::fs::write(root.join("driver-result.json"),serde_json::to_vec_pretty(&json!({"executor":executor,"cancelled":true,"quiescent":true,"approvalRequests":1,"toolExecuted":false})).unwrap()).unwrap();
        return;
    }
    assert!(first.completed);
    drop(driver);
    let mut driver = PreparedDriver::prepare(spec(), Some(&native), abort.clone(), sink, approval)
        .await
        .unwrap();
    assert_eq!(driver.native_session(), native);
    assert!(
        driver
            .prompt("CR139_SECOND_INPUT_SENT_ONLY_TO_LOCALHOST", abort)
            .await
            .unwrap()
            .completed
    );
    drop(driver);
    drop(cancel);
    let requests = server.requests.lock().unwrap();
    std::fs::write(
        root.join("local-requests.json"),
        serde_json::to_vec_pretty(&*requests).unwrap(),
    )
    .unwrap();
    assert!(requests.len() >= 2);
    assert!(requests
        .iter()
        .all(|request| request["model"] == "fixture-model"));
    assert!(requests.last().unwrap()["messages"]
        .to_string()
        .contains("CR139_FIRST_INPUT_SENT_ONLY_TO_LOCALHOST"));
    assert!(events
        .lock()
        .unwrap()
        .iter()
        .any(|event| event["sessionUpdate"] == "agent_message_chunk"));
    if tool && std::env::var("CR139_REAL_MCP").ok().as_deref() != Some("1") {
        assert!(
            !approved.lock().unwrap().is_empty(),
            "real ACP tool permission must be requested"
        );
    }
    if platform_mcp {
        let names = requests
            .iter()
            .flat_map(|request| request["tools"].as_array().into_iter().flatten())
            .filter_map(|tool| tool.pointer("/function/name").and_then(Value::as_str))
            .collect::<Vec<_>>();
        assert!(
            !names.is_empty()
                && names
                    .iter()
                    .all(|name| name.starts_with("mcp__nc-workbench__")
                        || executor == "mimo"
                            && (name.starts_with("nc-workbench_") || *name == "StructuredOutput")
                        || executor == "dsh"
                            && matches!(
                                *name,
                                "list_mcp_resources"
                                    | "list_mcp_resource_templates"
                                    | "read_mcp_resource"
                            )),
            "non-platform native tool leaked: {names:?}"
        );
        let calls = std::fs::read_to_string(root.join("platform-mcp-calls.jsonl")).unwrap();
        assert_eq!(calls.contains("tools/call"), !deny);
        let requests_with_result = requests
            .iter()
            .filter(|request| {
                request["messages"]
                    .to_string()
                    .contains("PLATFORM_RESULT:platform fixture")
            })
            .count();
        assert_eq!(requests_with_result > 0, !deny);
        let approvals = approved.lock().unwrap();
        assert_eq!(approvals.len(), 1, "observed approvals: {approvals:?}");
        let reviewed = approvals[0].pointer("/toolCall/rawInput").unwrap();
        assert!(
            reviewed.to_string().contains("platform fixture"),
            "observed approval input: {reviewed}"
        );
    }
    if project_config {
        assert!(!root.join("project-mcp-calls.jsonl").exists());
    }
    let report = json!({"projectMcpNotLoaded":project_config,"executor":executor,"officialBinary":program,"nativeSame":true,"requests":requests.len(),"exactModel":true,"historyPresent":true,"events":events.lock().unwrap().len(),"approvalRequests":approved.lock().unwrap().len(),"paidCalls":0,"realProvider":false,"approvalDenied":deny,"toolExecuted":platform_mcp && !deny,"productionProviderConfig":cfg!(feature="provider-contract")});
    std::fs::write(
        root.join("driver-result.json"),
        serde_json::to_vec_pretty(&report).unwrap(),
    )
    .unwrap();
}

const MCP: &str = r#"
const fs=require('node:fs'),readline=require('node:readline');
readline.createInterface({input:process.stdin}).on('line',line=>{
 const f=JSON.parse(line);fs.appendFileSync(process.env.CR139_MCP_LOG,JSON.stringify({method:f.method,params:f.params})+'\n');
 const result=f.method==='initialize'?{protocolVersion:f.params.protocolVersion,capabilities:{tools:{}},serverInfo:{name:'platform-workbench-fixture',version:'1'}}:
 f.method==='tools/list'?{tools:[{name:'echo',description:'Platform-authorized fixture echo',inputSchema:{type:'object',properties:{text:{type:'string'}},required:['text']}}]}:
 f.method==='tools/call'?{content:[{type:'text',text:'PLATFORM_RESULT:'+f.params.arguments.text}]}:{};
 if(f.id!==undefined)process.stdout.write(JSON.stringify({jsonrpc:'2.0',id:f.id,result})+'\n');
});
"#;
