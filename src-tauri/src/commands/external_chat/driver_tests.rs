use super::*;
use std::sync::{
    atomic::{AtomicU64, Ordering},
    Mutex,
};

/// 解析测试用 Node：优先显式环境变量，其次本地隔离探针，最后回退到 PATH 上的 node。
/// CI runner 上没有本地探针目录，但 setup-node 已把 node 放进 PATH。
fn test_node_executable() -> PathBuf {
    if let Some(p) = std::env::var_os("CR139_TEST_NODE").map(PathBuf::from) {
        return p;
    }
    let local = PathBuf::from(env!("CARGO_MANIFEST_DIR"))
        .join("../cr139-sdk-probes/node-v24.22.3-win-x64/node.exe");
    if local.is_file() {
        return local;
    }
    let exe = if cfg!(windows) { "node.exe" } else { "node" };
    let dirs: Vec<PathBuf> = std::env::var_os("PATH")
        .map(|paths| std::env::split_paths(&paths).collect())
        .unwrap_or_default();
    dirs.into_iter()
        .map(|dir| dir.join(exe))
        .find(|candidate| candidate.is_file())
        .unwrap_or_else(|| PathBuf::from(exe))
}

static SERIAL: AtomicU64 = AtomicU64::new(0);
struct Fixture(PathBuf);
impl Fixture {
    fn new() -> Self {
        let path = std::env::temp_dir().join(format!(
            "nestcraft-cr139-driver-{}-{}-{}",
            std::process::id(),
            std::time::SystemTime::now()
                .duration_since(std::time::UNIX_EPOCH)
                .unwrap()
                .as_nanos(),
            SERIAL.fetch_add(1, Ordering::Relaxed)
        ));
        std::fs::create_dir(&path).unwrap();
        std::fs::write(path.join("fake.cjs"), FAKE).unwrap();
        Self(path)
    }
    fn spec(&self, case: &str) -> DriverSpec {
        let program = test_node_executable();
        assert!(
            program.is_absolute() && program.is_file(),
            "set CR139_TEST_NODE to an isolated Node executable"
        );
        DriverSpec {
            executor_id: "dsh".into(),
            program,
            args: vec![self.0.join("fake.cjs").to_string_lossy().into_owned()],
            cwd: self.0.clone(),
            env: BTreeMap::from([
                ("FAKE_CASE".into(), case.into()),
                (
                    "FAKE_MARKER".into(),
                    self.0.join("prompt.txt").to_string_lossy().into_owned(),
                ),
            ]),
            exact_model: "[\"nestcraft\",\"model-with/slash\"]".into(),
            effort: Some("high".into()),
            mode: None,
            strip_prefixes: vec![],
            mcp_servers: vec![],
        }
    }
}
impl Drop for Fixture {
    fn drop(&mut self) {
        let root = std::env::temp_dir().canonicalize().unwrap();
        if self.0.canonicalize().is_ok_and(|path| {
            path.starts_with(root)
                && path.file_name().is_some_and(|name| {
                    name.to_string_lossy()
                        .starts_with("nestcraft-cr139-driver-")
                })
        }) {
            let _ = std::fs::remove_dir_all(&self.0);
        }
    }
}

fn accept() -> ApprovalSink {
    Arc::new(|_| Box::pin(async { true }))
}
fn sink(events: &Arc<Mutex<Vec<Value>>>) -> EventSink {
    let events = events.clone();
    Arc::new(move |event| {
        events.lock().unwrap().push(event);
        Ok(())
    })
}

#[tokio::test]
async fn owned_process_confirms_exact_settings_drains_stderr_and_completes() {
    let fixture = Fixture::new();
    let (_cancel, abort) = watch::channel(false);
    let events = Arc::new(Mutex::new(vec![]));
    let mut driver = PreparedDriver::prepare(
        fixture.spec("normal"),
        None,
        abort.clone(),
        sink(&events),
        accept(),
    )
    .await
    .unwrap();
    assert_eq!(driver.native_session(), "native-test");
    let result = driver
        .prompt("one exact input", abort.clone())
        .await
        .unwrap();
    assert!(result.completed && result.quiescent && !result.cancelled);
    assert_eq!(
        std::fs::read_to_string(fixture.0.join("prompt.txt")).unwrap(),
        "one exact input"
    );
    assert_eq!(
        events
            .lock()
            .unwrap()
            .iter()
            .filter(|e| e["sessionUpdate"] == "agent_message_chunk")
            .count(),
        2
    );
    assert!(
        driver
            .prompt("must not repeat", abort)
            .await
            .unwrap_err()
            .prompt_written
    );
}

#[tokio::test]
async fn model_fallback_is_rejected_before_prompt_and_keeps_input_unwritten() {
    let fixture = Fixture::new();
    let (_cancel, abort) = watch::channel(false);
    let error = PreparedDriver::prepare(
        fixture.spec("wrong-model"),
        None,
        abort,
        Arc::new(|_| Ok(())),
        accept(),
    )
    .await
    .err()
    .unwrap();
    assert!(!error.prompt_written);
    assert!(!fixture.0.join("prompt.txt").exists());
}

#[tokio::test]
async fn dsh_resume_keeps_requested_identity_without_requiring_response_id() {
    let fixture = Fixture::new();
    let (_cancel, abort) = watch::channel(false);
    let driver = PreparedDriver::prepare(
        fixture.spec("normal"),
        Some("native-test"),
        abort,
        Arc::new(|_| Ok(())),
        accept(),
    )
    .await
    .unwrap();
    assert_eq!(driver.native_session(), "native-test");
}

#[tokio::test]
async fn approval_uses_complete_cached_tool_parameters_and_original_scope() {
    let fixture = Fixture::new();
    let (_cancel, abort) = watch::channel(false);
    let observed = Arc::new(Mutex::new(Value::Null));
    let capture = observed.clone();
    let approval: ApprovalSink = Arc::new(move |params| {
        *capture.lock().unwrap() = params;
        Box::pin(async { true })
    });
    let mut driver = PreparedDriver::prepare(
        fixture.spec("approval"),
        None,
        abort.clone(),
        Arc::new(|_| Ok(())),
        approval,
    )
    .await
    .unwrap();
    assert!(driver.prompt("approval", abort).await.unwrap().completed);
    let params = observed.lock().unwrap();
    assert_eq!(params["sessionId"], "native-test");
    assert_eq!(
        params
            .pointer("/toolCall/rawInput/command")
            .and_then(Value::as_str),
        Some("echo demo")
    );
}

#[tokio::test]
async fn cancellation_drains_original_prompt_and_close_before_confirming_quiescence() {
    let fixture = Fixture::new();
    let (cancel, abort) = watch::channel(false);
    let sink: EventSink = Arc::new(move |event| {
        if event["sessionUpdate"] == "agent_message_chunk" {
            cancel.send(true).unwrap();
        }
        Ok(())
    });
    let mut driver =
        PreparedDriver::prepare(fixture.spec("cancel"), None, abort.clone(), sink, accept())
            .await
            .unwrap();
    let result = driver.prompt("stop", abort).await.unwrap();
    assert!(result.cancelled && result.quiescent && !result.completed);
}

#[tokio::test]
async fn foreign_session_cannot_publish_a_message_or_become_successful() {
    let fixture = Fixture::new();
    let (_cancel, abort) = watch::channel(false);
    let events = Arc::new(Mutex::new(vec![]));
    let mut driver = PreparedDriver::prepare(
        fixture.spec("foreign"),
        None,
        abort.clone(),
        sink(&events),
        accept(),
    )
    .await
    .unwrap();
    let error = driver.prompt("do not cross", abort).await.err().unwrap();
    assert!(error.prompt_written);
    assert!(events.lock().unwrap().is_empty());
}

#[tokio::test]
async fn unknown_reverse_method_is_rejected_and_never_answered_automatically() {
    let fixture = Fixture::new();
    let (_cancel, abort) = watch::channel(false);
    let called = Arc::new(Mutex::new(false));
    let flag = called.clone();
    let approval: ApprovalSink = Arc::new(move |_| {
        *flag.lock().unwrap() = true;
        Box::pin(async { true })
    });
    let mut driver = PreparedDriver::prepare(
        fixture.spec("unknown"),
        None,
        abort.clone(),
        Arc::new(|_| Ok(())),
        approval,
    )
    .await
    .unwrap();
    assert!(
        driver
            .prompt("question", abort)
            .await
            .err()
            .unwrap()
            .prompt_written
    );
    assert!(!*called.lock().unwrap());
}

#[tokio::test]
async fn kimi_uses_platform_mcp_exact_model_thinking_and_native_default_mode() {
    let fixture = Fixture::new();
    let (_cancel, abort) = watch::channel(false);
    let mut spec = fixture.spec("normal");
    spec.executor_id = "kimi".into();
    spec.mode = Some("default".into());
    spec.mcp_servers = vec![
        json!({"name":"workbench","command":"D:\\fixture\\host.exe","args":["--mcp-stdio"],"env":[{"name":"SCOPE","value":"platform-session"}]}),
    ];
    let mut driver =
        PreparedDriver::prepare(spec, None, abort.clone(), Arc::new(|_| Ok(())), accept())
            .await
            .unwrap();
    assert!(
        driver
            .prompt("platform only", abort)
            .await
            .unwrap()
            .completed
    );
    let requests = std::fs::read_to_string(fixture.0.join("calls.jsonl")).unwrap();
    let requests = requests
        .lines()
        .map(|line| serde_json::from_str::<Value>(line).unwrap())
        .collect::<Vec<_>>();
    let open = requests
        .iter()
        .find(|call| call["method"] == "session/new")
        .unwrap();
    assert_eq!(
        open.pointer("/params/mcpServers/0/name"),
        Some(&json!("workbench"))
    );
    assert!(requests.iter().any(|call| call.pointer("/params/configId")
        == Some(&json!("thinking"))
        && call.pointer("/params/value") == Some(&json!("high"))));
    assert!(requests.iter().any(
        |call| call.pointer("/params/configId") == Some(&json!("mode"))
            && call.pointer("/params/value") == Some(&json!("default"))
    ));
    assert!(!requests
        .iter()
        .any(|call| call.pointer("/params/configId") == Some(&json!("reasoning_effort"))));
    assert!(requests
        .iter()
        .any(|call| call["method"] == "session/close"));
}

#[tokio::test]
async fn empty_end_turn_is_not_success_and_unknown_native_tool_is_not_accepted() {
    let fixture = Fixture::new();
    let (_cancel, abort) = watch::channel(false);
    let mut driver = PreparedDriver::prepare(
        fixture.spec("empty"),
        None,
        abort.clone(),
        Arc::new(|_| Ok(())),
        accept(),
    )
    .await
    .unwrap();
    assert!(driver
        .prompt("empty", abort)
        .await
        .err()
        .unwrap()
        .message
        .contains("不能确认"));
}

const FAKE: &str = r#"
const readline=require('node:readline'), fs=require('node:fs');
const mode=process.env.FAKE_CASE; let promptId;
const emit=value=>process.stdout.write(JSON.stringify({jsonrpc:'2.0',...value})+'\n');
const reply=(id,result)=>emit({id,result});
const update=(value,sessionId='native-test')=>emit({method:'session/update',params:{sessionId,update:value}});
const terminal=()=>reply(promptId,{stopReason:'end_turn'});
readline.createInterface({input:process.stdin}).on('line',line=>{
 const f=JSON.parse(line), p=f.params||{};
 fs.appendFileSync(require('node:path').join(require('node:path').dirname(process.env.FAKE_MARKER),'calls.jsonl'),JSON.stringify(f)+'\n');
 if(f.method==='initialize') return reply(f.id,{protocolVersion:1,agentCapabilities:{sessionCapabilities:{resume:{},close:{}}}});
 if(f.method==='session/new') return reply(f.id,{sessionId:'native-test',configOptions:[]});
 if(f.method==='session/resume') return reply(f.id,{configOptions:[]});
 if(f.method==='session/set_config_option') return reply(f.id,{configOptions:[{id:p.configId,type:'select',currentValue:mode==='wrong-model'?'wrong':p.value}]});
 if(f.method==='session/close') return reply(f.id,{});
 if(f.method==='session/cancel') return reply(promptId,{stopReason:'cancelled'});
 if(f.method==='session/prompt') {
   promptId=f.id; fs.writeFileSync(process.env.FAKE_MARKER,p.prompt[0].text);
   if(mode==='empty') return terminal();
   if(mode==='foreign') return update({sessionUpdate:'agent_message_chunk',content:{type:'text',text:'foreign'}},'other-session');
   if(mode==='unknown') return emit({id:'reverse-unknown',method:'session/request_user_question',params:{sessionId:'native-test'}});
   if(mode==='approval') {
     update({sessionUpdate:'tool_call',toolCallId:'tool-1',title:'Shell',rawInput:{command:'echo demo'},status:'pending'});
     return emit({id:'reverse-approval',method:'session/request_permission',params:{sessionId:'native-test',toolCall:{toolCallId:'tool-1'},options:[{optionId:'allow-once',kind:'allow_once'},{optionId:'reject-once',kind:'reject_once'}]}});
   }
   update({sessionUpdate:'agent_message_chunk',content:{type:'text',text:'one'}});
   if(mode==='cancel') return;
   process.stderr.write('diagnostic'.repeat(250000));
   update({sessionUpdate:'agent_message_chunk',content:{type:'text',text:'two'}}); return terminal();
 }
 if(f.id==='reverse-approval') {
  update({sessionUpdate:'tool_call_update',toolCallId:'tool-1',status:'completed',rawOutput:'demo'});
  update({sessionUpdate:'agent_message_chunk',content:{type:'text',text:'approved'}}); terminal();
 }
});
"#;
