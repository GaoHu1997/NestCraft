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
async fn subagent_frame_limit_accepts_large_updates_but_keeps_bound() {
    use super::super::transport::ReadError;
    use crate::commands::subagent::MAX_PROTOCOL_FRAME_BYTES;
    let fixture = Fixture::new();
    let (_cancel, abort) = watch::channel(false);
    let observed = Arc::new(Mutex::new(Vec::<Value>::new()));
    let mut driver = PreparedDriver::prepare_with_limit(
        fixture.spec("large-update"),
        None,
        abort.clone(),
        sink(&observed),
        accept(),
        MAX_PROTOCOL_FRAME_BYTES,
    )
    .await
    .unwrap();
    let result = driver.prompt("large result", abort).await.unwrap();
    assert!(result.completed && result.quiescent);
    assert!(observed.lock().unwrap().iter().any(|event| {
        event["sessionUpdate"] == "agent_message_chunk"
            && event
                .pointer("/content/text")
                .and_then(Value::as_str)
                .map(str::len)
                == Some(3 * 1024 * 1024)
    }));
    let mut bounded = FrameReader::with_limit(
        WireProtocol::Acp,
        BufReader::new(&b"{\"jsonrpc\":\"2.0\",\"method\":\"x\"}\n"[..]),
        8,
    );
    assert_eq!(
        bounded.read(Instant::now() + Duration::from_secs(1)).await,
        Err(ReadError::FrameTooLarge)
    );
}

#[tokio::test]
async fn rpc_rejection_reports_request_stage_and_code_without_upstream_detail() {
    for (mode, method, code, prepare) in [
        ("reject-config", "session/set_config_option", "-32602", true),
        ("reject-prompt", "session/prompt", "-32000", false),
    ] {
        let fixture = Fixture::new();
        let (_cancel, abort) = watch::channel(false);
        let result = if prepare {
            PreparedDriver::prepare(
                fixture.spec(mode),
                None,
                abort.clone(),
                Arc::new(|_| Ok(())),
                accept(),
            )
            .await
            .err()
            .unwrap()
        } else {
            let mut driver = PreparedDriver::prepare(
                fixture.spec(mode),
                None,
                abort.clone(),
                Arc::new(|_| Ok(())),
                accept(),
            )
            .await
            .unwrap();
            driver.prompt("rejected", abort).await.err().unwrap()
        };
        assert!(result.message.contains(method), "{}", result.message);
        assert!(result.message.contains(code), "{}", result.message);
        assert!(!result.message.contains("PRIVATE_UPSTREAM_DETAIL"));
        assert_eq!(result.prompt_written, !prepare);
    }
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

/// Windows fake-process evidence only: not a claim about real DSH descendants or UI.
#[cfg(windows)]
fn lifecycle_spec(fixture: &Fixture, phase: &str) -> DriverSpec {
    let script = fixture.0.join("lifecycle.cjs");
    std::fs::write(&script, FAKE_LIFECYCLE).unwrap();
    let mut spec = fixture.spec("lifecycle");
    spec.args = vec![script.to_string_lossy().into_owned()];
    spec.env.insert(
        "LIFECYCLE_ROOT".into(),
        fixture.0.to_string_lossy().into_owned(),
    );
    spec.env.insert("LIFECYCLE_PHASE".into(), phase.into());
    spec
}

#[cfg(windows)]
fn lifecycle_lines(fixture: &Fixture) -> Vec<Value> {
    std::fs::read_to_string(fixture.0.join("lifecycle.jsonl"))
        .unwrap()
        .lines()
        .map(|line| serde_json::from_str(line).unwrap())
        .collect()
}

#[cfg(windows)]
fn assert_lifecycle_job_empty(driver: &PreparedDriver) {
    use windows_sys::Win32::System::JobObjects::*;
    let mut accounting: JOBOBJECT_BASIC_ACCOUNTING_INFORMATION = unsafe { std::mem::zeroed() };
    assert_ne!(
        unsafe {
            QueryInformationJobObject(
                driver.tree.0,
                JobObjectBasicAccountingInformation,
                &mut accounting as *mut _ as *mut _,
                std::mem::size_of_val(&accounting) as u32,
                std::ptr::null_mut(),
            )
        },
        0
    );
    assert_eq!(
        accounting.ActiveProcesses, 0,
        "quiescent must mean the owned Job is empty"
    );
}

#[cfg(windows)]
async fn assert_lifecycle_markers_stopped(fixture: &Fixture) {
    let before = std::fs::read(fixture.0.join("heartbeat.txt")).unwrap();
    assert!(
        !before.is_empty(),
        "child must really have started before cancellation"
    );
    tokio::time::sleep(Duration::from_millis(180)).await;
    assert_eq!(
        std::fs::read(fixture.0.join("heartbeat.txt")).unwrap(),
        before,
        "owned descendant continued writing after quiescent"
    );
}

#[cfg(windows)]
#[tokio::test]
async fn dsh_fake_cancel_drains_late_prompt_then_close_and_reaps_orphan_job() {
    for phase in ["stop-live-parent", "stop-orphan-parent"] {
        let fixture = Fixture::new();
        let (cancel, abort) = watch::channel(false);
        let observed = Arc::new(Mutex::new(Vec::<Value>::new()));
        let events = observed.clone();
        let event_sink: EventSink = Arc::new(move |event| {
            if event.pointer("/content/text").and_then(Value::as_str) == Some("child-ready") {
                cancel.send_replace(true);
            }
            events.lock().unwrap().push(event);
            Ok(())
        });
        let mut driver = PreparedDriver::prepare(
            lifecycle_spec(&fixture, phase),
            None,
            abort.clone(),
            event_sink,
            accept(),
        )
        .await
        .unwrap();
        let result = tokio::time::timeout(
            Duration::from_secs(15),
            driver.prompt("stop exact input", abort),
        )
        .await
        .expect("fake driver did not settle")
        .unwrap();
        assert!(result.cancelled && result.quiescent && !result.completed);
        assert_eq!(result.native_session, "native-lifecycle");
        assert_lifecycle_job_empty(&driver);
        assert!(driver.child.try_wait().unwrap().is_some());
        assert!(
            driver.stderr.is_none(),
            "prompt must join/take its stderr task before returning"
        );
        let lines = lifecycle_lines(&fixture);
        let position = |name: &str| lines.iter().position(|v| v["event"] == name).unwrap();
        assert!(position("child-ready") < position("cancel"));
        assert!(position("cancel") < position("late-marker"));
        assert!(position("late-marker") < position("stderr-flushed"));
        assert!(position("stderr-flushed") < position("terminal"));
        assert!(position("terminal") < position("close"));
        if phase == "stop-orphan-parent" {
            assert!(position("close") < position("orphan-close-ack"));
        }
        assert!(
            observed.lock().unwrap().iter().any(|v| {
                v.pointer("/content/text").and_then(Value::as_str) == Some("late-after-cancel")
            }),
            "original prompt must continue draining updates after cancellation"
        );
        assert_lifecycle_markers_stopped(&fixture).await;
    }
}

#[cfg(windows)]
#[tokio::test]
async fn dsh_fake_resume_after_stopped_driver_drop_keeps_same_native_binding() {
    let fixture = Fixture::new();
    let (cancel, abort) = watch::channel(false);
    let event_sink: EventSink = Arc::new(move |event| {
        if event.pointer("/content/text").and_then(Value::as_str) == Some("child-ready") {
            cancel.send_replace(true);
        }
        Ok(())
    });
    let mut first = PreparedDriver::prepare(
        lifecycle_spec(&fixture, "stop-orphan-parent"),
        None,
        abort.clone(),
        event_sink,
        accept(),
    )
    .await
    .unwrap();
    let stopped = tokio::time::timeout(Duration::from_secs(15), first.prompt("first input", abort))
        .await
        .unwrap()
        .unwrap();
    assert!(stopped.cancelled && stopped.quiescent);
    let native = stopped.native_session.clone();
    assert_lifecycle_job_empty(&first);
    drop(first);
    assert_lifecycle_markers_stopped(&fixture).await;
    let (_cancel, abort) = watch::channel(false);
    let mut reopened = PreparedDriver::prepare(
        lifecycle_spec(&fixture, "resume"),
        Some(&native),
        abort.clone(),
        Arc::new(|_| Ok(())),
        accept(),
    )
    .await
    .unwrap();
    assert_eq!(reopened.native_session(), native);
    let completed = tokio::time::timeout(
        Duration::from_secs(15),
        reopened.prompt("second input", abort),
    )
    .await
    .unwrap()
    .unwrap();
    assert!(completed.completed && completed.quiescent && !completed.cancelled);
    assert_eq!(completed.native_session, native);
    assert_lifecycle_job_empty(&reopened);
    let lines = lifecycle_lines(&fixture);
    let resume = lines.iter().find(|v| v["event"] == "resume").unwrap();
    assert_eq!(resume["sessionId"], native);
    assert_eq!(lines.iter().filter(|v| v["event"] == "new").count(), 1);
    assert_eq!(lines.iter().filter(|v| v["event"] == "close").count(), 2);
    let prompts = lines
        .iter()
        .filter(|v| v["event"] == "prompt")
        .collect::<Vec<_>>();
    assert_eq!(prompts.len(), 2);
    assert_eq!(prompts[0]["text"], "first input");
    assert_eq!(prompts[1]["text"], "second input");
    assert_lifecycle_markers_stopped(&fixture).await;
}

#[cfg(windows)]
const FAKE_LIFECYCLE: &str = r#"
const fs=require('node:fs'), path=require('node:path'), cp=require('node:child_process');
const root=process.env.LIFECYCLE_ROOT, phase=process.env.LIFECYCLE_PHASE;
const log=(event,extra={})=>fs.appendFileSync(path.join(root,'lifecycle.jsonl'),JSON.stringify({event,...extra})+'\n');
const emit=value=>process.stdout.write(JSON.stringify({jsonrpc:'2.0',...value})+'\n');
const reply=(id,result)=>emit({id,result});
const update=text=>emit({method:'session/update',params:{sessionId:'native-lifecycle',update:{sessionUpdate:'agent_message_chunk',content:{type:'text',text}}}});
const childCode=[
 "const fs=require('node:fs'),path=require('node:path');const root=process.env.LIFECYCLE_ROOT;",
 "const log=e=>fs.appendFileSync(path.join(root,'lifecycle.jsonl'),JSON.stringify({event:e})+'\\n');",
 "const tick=()=>fs.appendFileSync(path.join(root,'heartbeat.txt'),'.');tick();setInterval(tick,10);",
 "let closeId;process.on('message',m=>{if(m==='cancel'){log('late-marker');process.send('late-ready');}else if(m.close!==undefined){closeId=m.close;process.send('close-ready');}});",
 "process.on('disconnect',()=>{if(closeId!==undefined){log('orphan-close-ack');process.stdout.write(JSON.stringify({jsonrpc:'2.0',id:closeId,result:{}})+'\\n');}});",
 "process.send('ready');"
].join('\n');
let child,promptId,closeId;
require('node:readline').createInterface({input:process.stdin}).on('line',line=>{
 const f=JSON.parse(line),p=f.params||{};
 if(f.method==='initialize') return reply(f.id,{protocolVersion:1,agentCapabilities:{sessionCapabilities:{resume:{},close:{}}}});
 if(f.method==='session/new'){log('new');return reply(f.id,{sessionId:'native-lifecycle',configOptions:[]});}
 if(f.method==='session/resume'){log('resume',{sessionId:p.sessionId});if(p.sessionId!=='native-lifecycle')process.exit(9);return reply(f.id,{configOptions:[]});}
 if(f.method==='session/set_config_option')return reply(f.id,{configOptions:[{id:p.configId,type:'select',currentValue:p.value}]});
 if(f.method==='session/prompt'){
  promptId=f.id;log('prompt',{text:p.prompt[0].text});
  // Windows 下 detached 让模拟孤儿子进程在假父进程退出后仍可回写关闭回执；仍继承 stdout 并受外层 Job 管理。
  child=cp.spawn(process.execPath,['-e',childCode],{stdio:['ignore','inherit','inherit','ipc'],env:process.env,detached:true});
  child.on('message',m=>{
   if(m==='ready'){log('child-ready');update(phase==='resume'?'resumed-output':'child-ready');if(phase==='resume'){log('terminal');reply(promptId,{stopReason:'end_turn'});}}
   if(m==='late-ready'){update('late-after-cancel');process.stderr.write('diagnostic'.repeat(250000),()=>{log('stderr-flushed');log('terminal');reply(promptId,{stopReason:'cancelled'});});}
   if(m==='close-ready')process.exit(0);
  });return;
 }
 if(f.method==='session/cancel'){log('cancel');child.send('cancel');return;}
 if(f.method==='session/close'){
  log('close');if(phase==='stop-orphan-parent'){closeId=f.id;child.send({close:closeId});return;}
  return reply(f.id,{});
 }
});
"#;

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
 if(f.method==='session/set_config_option') return mode==='reject-config'
  ? emit({id:f.id,error:{code:-32602,message:'PRIVATE_UPSTREAM_DETAIL'}})
  : reply(f.id,{configOptions:[{id:p.configId,type:'select',currentValue:mode==='wrong-model'?'wrong':p.value}]});
 if(f.method==='session/close') return reply(f.id,{});
 if(f.method==='session/cancel') return reply(promptId,{stopReason:'cancelled'});
 if(f.method==='session/prompt') {
   promptId=f.id; fs.writeFileSync(process.env.FAKE_MARKER,p.prompt[0].text);
   if(mode==='empty') return terminal();
   if(mode==='reject-prompt') return emit({id:f.id,error:{code:-32000,message:'PRIVATE_UPSTREAM_DETAIL'}});
   if(mode==='large-update') update({sessionUpdate:'agent_message_chunk',content:{type:'text',text:'x'.repeat(3*1024*1024)}});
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
