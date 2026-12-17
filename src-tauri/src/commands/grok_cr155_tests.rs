use super::*;
use std::{
    path::PathBuf,
    process::Stdio,
    sync::{
        atomic::{AtomicUsize, Ordering},
        Arc, Mutex,
    },
    time::{Duration, SystemTime, UNIX_EPOCH},
};
use tokio::{
    process::{Child, Command},
    sync::watch,
};

fn node_executable() -> PathBuf {
    if let Some(path) = std::env::var_os("CR139_TEST_NODE").map(PathBuf::from) {
        return path;
    }
    let executable = if cfg!(windows) { "node.exe" } else { "node" };
    std::env::var_os("PATH")
        .map(|paths| {
            std::env::split_paths(&paths)
                .map(|directory| directory.join(executable))
                .find(|candidate| candidate.is_file())
        })
        .flatten()
        .unwrap_or_else(|| PathBuf::from(executable))
}

struct Fixture(PathBuf);

impl Fixture {
    fn new() -> Self {
        let nonce = SystemTime::now()
            .duration_since(UNIX_EPOCH)
            .expect("system clock before Unix epoch")
            .as_nanos();
        let root = std::env::temp_dir().join(format!(
            "nestcraft-cr155-grok-{}-{nonce}",
            std::process::id()
        ));
        std::fs::create_dir(&root).expect("create isolated Grok fixture directory");
        std::fs::write(root.join("fake.cjs"), FAKE_ACP).expect("write fake ACP server");
        Self(root)
    }

    fn spawn(&self, case: &str) -> Child {
        let node = node_executable();
        assert!(
            node.is_absolute() && node.is_file(),
            "set CR139_TEST_NODE to an isolated Node executable"
        );
        Command::new(node)
            .arg(self.0.join("fake.cjs"))
            .current_dir(&self.0)
            .env("FAKE_CASE", case)
            .env("FAKE_LOG", self.0.join("calls.jsonl"))
            .stdin(Stdio::piped())
            .stdout(Stdio::piped())
            .stderr(Stdio::piped())
            .kill_on_drop(true)
            .spawn()
            .expect("start fake Grok ACP server")
    }

    fn calls(&self) -> Vec<Value> {
        std::fs::read_to_string(self.0.join("calls.jsonl"))
            .unwrap_or_default()
            .lines()
            .map(|line| serde_json::from_str(line).expect("fixture request is JSON"))
            .collect()
    }
}

impl Drop for Fixture {
    fn drop(&mut self) {
        let temp = std::env::temp_dir().canonicalize().unwrap();
        if self.0.canonicalize().is_ok_and(|path| {
            path.starts_with(temp)
                && path
                    .file_name()
                    .is_some_and(|name| name.to_string_lossy().starts_with("nestcraft-cr155-grok-"))
        }) {
            let _ = std::fs::remove_dir_all(&self.0);
        }
    }
}

fn approval(allow: bool) -> super::super::external_chat::driver::ApprovalSink {
    Arc::new(move |_| Box::pin(async move { allow }))
}

#[tokio::test]
async fn scoped_stream_passes_mcp_and_confirms_exact_selected_model() {
    let fixture = Fixture::new();
    let (_stop, mut abort) = watch::channel(false);
    let mut child = fixture.spawn("normal");
    let mcp_servers = vec![json!({
        "name":"nestcraft_review",
        "command":"C:\\fixture\\nestcraft.exe",
        "args":["--app-review-mcp-stdio"],
        "env":[{"name":"SCOPE","value":"attempt-a"}]
    })];
    let frames: Arc<Mutex<Vec<Value>>> = Arc::default();
    let captured = frames.clone();
    let result = stream_scoped(
        &mut child,
        &mut abort,
        &fixture.0,
        "review this frozen input",
        "fixture-model",
        &mcp_servers,
        approval(true),
        tokio::time::Instant::now() + Duration::from_secs(5),
        move |event| {
            captured.lock().unwrap().push(event);
            Ok(())
        },
    )
    .await;
    assert_eq!(result.unwrap(), false);

    let calls = fixture.calls();
    let session = calls
        .iter()
        .find(|call| call["method"] == "session/new")
        .expect("session/new request");
    assert_eq!(session["params"]["mcpServers"], json!(mcp_servers));
    assert!(calls.iter().any(|call| {
        call["method"] == "session/set_config_option"
            && call["params"]["configId"] == "model"
            && call["params"]["value"] == "fixture-model"
    }));
    assert!(calls.iter().any(|call| {
        call["method"] == "session/prompt"
            && call["params"]["prompt"][0]["text"] == "review this frozen input"
    }));
    let frames = frames.lock().unwrap();
    assert!(frames
        .iter()
        .any(|event| event["type"] == "text" && event["data"] == "fixture answer"));
    assert!(frames.iter().any(|event| {
        event["type"] == "tool_call" && event["rawInput"] == json!({"path":"frozen/brief.md"})
    }));
}

#[tokio::test]
async fn scoped_stream_rejects_denied_approval_and_unknown_reverse_without_auto_approval() {
    let fixture = Fixture::new();
    let (_stop, mut abort) = watch::channel(false);
    let mut child = fixture.spawn("approval");
    let calls = Arc::new(AtomicUsize::new(0));
    let observed = calls.clone();
    let deny: super::super::external_chat::driver::ApprovalSink = Arc::new(move |_| {
        observed.fetch_add(1, Ordering::SeqCst);
        Box::pin(async { false })
    });
    let result = stream_scoped(
        &mut child,
        &mut abort,
        &fixture.0,
        "review input",
        "fixture-model",
        &[],
        deny,
        tokio::time::Instant::now() + Duration::from_secs(5),
        |_| Ok(()),
    )
    .await;
    assert!(result.unwrap_err().contains("未获批准"));
    assert_eq!(calls.load(Ordering::SeqCst), 1);
    assert!(fixture.calls().iter().any(|call| {
        call["id"] == "fixture-approval" && call["result"]["outcome"]["optionId"] == "reject-1"
    }));

    let unknown = Fixture::new();
    let (_stop, mut abort) = watch::channel(false);
    let mut child = unknown.spawn("unknown");
    let calls = Arc::new(AtomicUsize::new(0));
    let observed = calls.clone();
    let must_not_approve: super::super::external_chat::driver::ApprovalSink = Arc::new(move |_| {
        observed.fetch_add(1, Ordering::SeqCst);
        Box::pin(async { true })
    });
    assert!(stream_scoped(
        &mut child,
        &mut abort,
        &unknown.0,
        "review input",
        "fixture-model",
        &[],
        must_not_approve,
        tokio::time::Instant::now() + Duration::from_secs(5),
        |_| Ok(()),
    )
    .await
    .is_err());
    assert_eq!(calls.load(Ordering::SeqCst), 0);
    assert!(unknown.calls().iter().any(|call| {
        call["id"] == "fixture-unknown"
            && call["error"]["code"] == -32601
            && call["error"]["message"] == "Client method not supported"
    }));
}

#[tokio::test]
async fn scoped_stream_deadline_and_cancel_kill_child() {
    let deadline_fixture = Fixture::new();
    let (_stop, mut abort) = watch::channel(false);
    let mut child = deadline_fixture.spawn("hang");
    let error = stream_scoped(
        &mut child,
        &mut abort,
        &deadline_fixture.0,
        "wait forever",
        "fixture-model",
        &[],
        approval(true),
        tokio::time::Instant::now() + Duration::from_millis(100),
        |_| Ok(()),
    )
    .await
    .unwrap_err();
    assert!(error.contains("截止时间"));
    assert!(child.try_wait().unwrap().is_some());

    let cancel_fixture = Fixture::new();
    let (stop, abort) = watch::channel(false);
    let mut child = cancel_fixture.spawn("hang");
    let work = tokio::spawn(async move {
        let mut abort = abort;
        let result = stream_scoped(
            &mut child,
            &mut abort,
            &cancel_fixture.0,
            "wait for cancellation",
            "fixture-model",
            &[],
            approval(true),
            tokio::time::Instant::now() + Duration::from_secs(5),
            |_| Ok(()),
        )
        .await;
        (result, child)
    });
    tokio::time::sleep(Duration::from_millis(100)).await;
    stop.send(true).unwrap();
    let (result, mut child) = work.await.unwrap();
    assert_eq!(result.unwrap(), true);
    assert!(child.try_wait().unwrap().is_some());
}

const FAKE_ACP: &str = r#"
const fs = require('node:fs');
const readline = require('node:readline');
const mode = process.env.FAKE_CASE;
const log = process.env.FAKE_LOG;
let promptId;
const emit = value => process.stdout.write(JSON.stringify({jsonrpc:'2.0', ...value}) + '\n');
const reply = (id, result) => emit({id, result});
const record = value => fs.appendFileSync(log, JSON.stringify(value) + '\n');
const options = currentValue => [{
  id:'model', category:'model', type:'select', currentValue,
  options:[{value:'grok-default'}, {value:'fixture-model'}]
}];
readline.createInterface({input:process.stdin}).on('line', line => {
  const frame = JSON.parse(line);
  const params = frame.params || {};
  record(frame);
  if (frame.method === 'initialize') return reply(frame.id, {protocolVersion:1});
  if (frame.method === 'session/new') return reply(frame.id, {
    sessionId:'grok-native', configOptions:options('grok-default'),
    models:{currentModelId:'grok-default', availableModels:['grok-default','fixture-model']}
  });
  if (frame.method === 'session/set_config_option') return reply(frame.id, {
    configOptions:options(params.value)
  });
  if (frame.method === 'session/prompt') {
    promptId = frame.id;
    if (mode === 'hang') return;
    if (mode === 'approval') return emit({id:'fixture-approval', method:'session/request_permission', params:{
      sessionId:'grok-native', toolCall:{toolCallId:'tool-1', kind:'execute', rawInput:{command:'blocked'}},
      options:[{kind:'allow_once',optionId:'allow-1'},{kind:'reject_once',optionId:'reject-1'}]
    }});
    if (mode === 'unknown') return emit({id:'fixture-unknown', method:'session/request_user_question', params:{sessionId:'grok-native'}});
    emit({method:'session/update',params:{sessionId:'grok-native',update:{
      sessionUpdate:'tool_call', toolCallId:'tool-read', title:'Read frozen material',
      rawInput:{path:'frozen/brief.md'}
    }}});
    emit({method:'session/update',params:{sessionId:'grok-native',update:{
      sessionUpdate:'agent_message_chunk', content:{type:'text',text:'fixture answer'}
    }}});
    reply(promptId, {stopReason:'end_turn'});
    setTimeout(() => process.exit(0), 5);
    return;
  }
  if (frame.id === 'fixture-approval') {
    reply(promptId, {stopReason:'end_turn'});
    setTimeout(() => process.exit(0), 5);
    return;
  }
  if (frame.id === 'fixture-unknown') process.exit(0);
});
"#;
