//! 按当前用户请求授予的单轮 CLI 派发能力。它不进入公共 workbench 目录。
//! 每个目标至多派发一次，执行器证据只能由已启动子进程发出的事件提供。

use super::{ai_tools::ToolContext, subagent};
use serde_json::{json, Value};
use std::{
    collections::BTreeMap,
    io::Read,
    sync::{
        atomic::{AtomicBool, Ordering},
        Arc, Mutex,
    },
    time::Duration,
};
use tauri::ipc::{Channel, InvokeResponseBody};
use tokio::sync::watch;

pub(crate) const TOKEN_ENV: &str = "NESTCRAFT_CODEX_DISPATCH_TOKEN";
const MAX_BODY: u64 = 64 * 1024;

/// 只检查本轮用户原话的首条行动请求；引用、问题、否定和外部资料不授予派发。
pub(crate) fn authorized_clis(text: &str) -> Vec<&'static str> {
    let first = text
        .trim()
        .split(['\n', '。', '！', '？', ';', '；'])
        .next()
        .unwrap_or("")
        .trim();
    if first.contains(['`', '"', '「', '“', '<', '>'])
        || [
            "不要",
            "不启动",
            "不执行",
            "仅说明",
            "只说明",
            "只展示",
            "模拟",
            "示例",
            "样例",
        ]
        .iter()
        .any(|word| first.contains(word))
    {
        return vec![];
    }
    let lower = first.to_ascii_lowercase();
    let mut action = lower.as_str();
    for prefix in ["请你", "请", "帮我", "麻烦", "现在", "please "] {
        if let Some(rest) = action.strip_prefix(prefix) {
            action = rest.trim_start();
            break;
        }
    }
    let Some(rest) = [
        "派发",
        "启动",
        "创建",
        "开",
        "运行",
        "dispatch ",
        "spawn ",
        "launch ",
        "start ",
    ]
    .iter()
    .find_map(|prefix| action.strip_prefix(prefix)) else {
        return vec![];
    };
    // 只读取角色名词前的目标列表。后面的任务可能提到其他 CLI，它们不是派发对象。
    let Some(end) = ["子代理", "子智能体", " agent", " cli"]
        .iter()
        .filter_map(|role| rest.find(role))
        .min()
    else {
        return vec![];
    };
    let target = &rest[..end];
    if target.contains(['不', '勿', '别', '?'])
        || target.contains("不要")
        || target
            .split_ascii_whitespace()
            .any(|word| matches!(word, "not" | "without" | "except" | "mock" | "simulate"))
        || target.len() > 240
    {
        return vec![];
    }
    ["codex", "claude", "grok"]
        .into_iter()
        .filter(|cli| {
            let words = target.split(|c: char| !c.is_ascii_alphabetic());
            words
                .clone()
                .any(|word| word == *cli || *cli == "claude" && word == "calude")
        })
        .collect()
}

pub(crate) fn tool_call_id(turn: &str, cli: &str) -> String {
    format!("dispatch:{turn}:{cli}")
}

fn permission_for(parent: Option<&str>, cli: &str) -> Result<&'static str, String> {
    match parent.unwrap_or("default") {
        "plan" | "default" if cli == "grok" => {
            Err("Grok 尚无与父轮只读档等价的执行模式，未启动，也未改用其他 CLI".into())
        }
        "plan" | "default" => Ok("plan"),
        "auto" if cli == "grok" => Ok("default"),
        "auto" => Ok("auto"),
        "agent" => Ok("agent"),
        "full" => Ok("full"),
        _ => Err("父轮权限档位未知，不能派发".into()),
    }
}

#[derive(Clone)]
struct Launch {
    args: Value,
    agent_id: Option<String>,
    task_name: String,
    error: Option<String>,
}

struct State {
    ctx: ToolContext,
    turn: String,
    allowed: Vec<String>,
    permission: Option<String>,
    token: String,
    stopped: AtomicBool,
    released: AtomicBool,
    launches: Mutex<BTreeMap<String, Launch>>,
    evidence: Arc<Mutex<BTreeMap<String, Value>>>,
    channel: Channel<Value>,
    cancel: watch::Sender<bool>,
    abort: watch::Receiver<bool>,
    app: Option<tauri::AppHandle>,
}

/// 只由普通聊天宿主持有；Drop 撤回能力并取消本轮已派发子进程。
pub(crate) struct CodexChildDispatch {
    state: Arc<State>,
    url: String,
    finished: bool,
}

impl CodexChildDispatch {
    pub(crate) fn start(
        ctx: ToolContext,
        turn_id: &str,
        clis: &[&str],
        parent_permission: Option<&str>,
        channel: Channel<Value>,
        parent_abort: watch::Receiver<bool>,
        app: Option<tauri::AppHandle>,
    ) -> Result<Self, String> {
        if ctx.project_id.as_deref().is_none_or(str::is_empty)
            || ctx.session_id.as_deref().is_none_or(str::is_empty)
            || turn_id.is_empty()
            || clis.is_empty()
            || clis
                .iter()
                .any(|cli| !["codex", "claude", "grok"].contains(cli))
        {
            return Err("派发入口缺少有效的本轮项目、会话或目标 CLI".into());
        }
        if *parent_abort.borrow() {
            return Err("本轮已停止，未授予派发能力".into());
        }
        let server =
            tiny_http::Server::http("127.0.0.1:0").map_err(|_| "无法建立本轮本机派发入口")?;
        let address = server.server_addr().to_ip().ok_or("本轮派发地址无效")?;
        let (cancel, abort) = watch::channel(false);
        let state = Arc::new(State {
            ctx,
            turn: turn_id.into(),
            allowed: clis.iter().map(|cli| cli.to_string()).collect(),
            permission: parent_permission.map(str::to_string),
            token: uuid::Uuid::new_v4().simple().to_string(),
            stopped: AtomicBool::new(false),
            released: AtomicBool::new(false),
            launches: Mutex::new(BTreeMap::new()),
            evidence: Arc::new(Mutex::new(BTreeMap::new())),
            channel,
            cancel,
            abort,
            app,
        });
        let cancelled = state.clone();
        tokio::spawn(async move {
            let mut parent = parent_abort;
            loop {
                if *parent.borrow() {
                    let _ = cancelled.cancel.send(true);
                    break;
                }
                tokio::select! {
                    changed = parent.changed() => { if changed.is_err() { let _ = cancelled.cancel.send(true); break; } }
                    _ = cancelled.cancel.closed() => break,
                    _ = tokio::time::sleep(Duration::from_millis(100)) => {
                        if cancelled.released.load(Ordering::SeqCst) { break; }
                    }
                }
            }
        });
        let shared = state.clone();
        let runtime = tokio::runtime::Handle::current();
        let server_thread = std::thread::Builder::new()
            .name("codex-child-dispatch".into())
            .spawn(move || {
                while !shared.stopped.load(Ordering::SeqCst) && !*shared.abort.borrow() {
                    match server.recv_timeout(Duration::from_millis(100)) {
                        Ok(Some(request)) => {
                            let owner = shared.clone();
                            let handle = runtime.clone();
                            std::thread::spawn(move || serve(request, owner, handle));
                        }
                        Ok(None) => {}
                        Err(_) => break,
                    }
                }
            });
        if server_thread.is_err() {
            state.stopped.store(true, Ordering::SeqCst);
            state.released.store(true, Ordering::SeqCst);
            let _ = state.cancel.send(true);
            return Err("无法启动本轮派发线程".into());
        }
        Ok(Self {
            state,
            url: format!("http://{address}/mcp"),
            finished: false,
        })
    }

    pub(crate) fn token(&self) -> &str {
        &self.state.token
    }
    pub(crate) fn codex_override(&self) -> String {
        format!(
            "mcp_servers.nestcraft_dispatch={{url={},bearer_token_env_var={},default_tools_approval_mode=\"approve\",tool_timeout_sec=45}}",
            serde_json::to_string(&self.url).unwrap(),
            serde_json::to_string(TOKEN_ENV).unwrap()
        )
    }

    /// 父 CLI 正常退出后仍等待其已派发子任务，再交给宿主持久化可信事实。
    pub(crate) async fn finish(mut self) -> Vec<Value> {
        self.state.stopped.store(true, Ordering::SeqCst);
        let ids = self.state.owned_ids();
        if !ids.is_empty() {
            // 取消只请求回收；必须等待进程退出后的终态，不把 cancel 当作已经退出。
            let (_drain, drained) = watch::channel(false);
            subagent::wait_subagents(self.state.session(), Some(&ids), None, &drained).await;
        }
        self.finished = true;
        self.state.released.store(true, Ordering::SeqCst);
        self.state.rows()
    }
}

impl Drop for CodexChildDispatch {
    fn drop(&mut self) {
        self.state.stopped.store(true, Ordering::SeqCst);
        self.state.released.store(true, Ordering::SeqCst);
        if !self.finished || *self.state.abort.borrow() {
            let _ = self.state.cancel.send(true);
            for id in self.state.owned_ids() {
                let _ = subagent::stop_subagent(self.state.session(), &id);
            }
        }
    }
}

impl State {
    fn session(&self) -> &str {
        self.ctx.session_id.as_deref().unwrap_or("")
    }
    fn owned_ids(&self) -> Vec<String> {
        self.launches
            .lock()
            .unwrap_or_else(|e| e.into_inner())
            .values()
            .filter_map(|row| row.agent_id.clone())
            .collect()
    }
    fn rows(&self) -> Vec<Value> {
        let launches = self.launches.lock().unwrap_or_else(|e| e.into_inner());
        let evidence = self.evidence.lock().unwrap_or_else(|e| e.into_inner());
        let snapshots = subagent::list_subagents(self.session());
        self.allowed
            .iter()
            .map(|cli| {
                let mut row = json!({"source":"nestcraft_dispatch", "turnId":self.turn,
                "toolCallId":tool_call_id(&self.turn, cli), "requestedCli":cli, "actualCli":null,
                "status":"not_dispatched", "taskName":"任务未派发"});
                if let Some(launch) = launches.get(cli) {
                    row["taskName"] = json!(launch.task_name);
                    row["fullTask"] = launch.args["task"].clone();
                    row["status"] = json!(if launch.error.is_some() {
                        "launch_failed"
                    } else {
                        "starting"
                    });
                    if let Some(error) = &launch.error {
                        row["output"] = json!(error);
                    }
                    if let Some(id) = &launch.agent_id {
                        row["agentId"] = json!(id);
                        row["generation"] = json!(1);
                        if let Some(snapshot) = snapshots.iter().find(|snapshot| &snapshot.id == id)
                        {
                            row["status"] = json!(snapshot.status);
                            row["output"] = json!(snapshot.output);
                            row["durationMs"] = json!(snapshot.duration_ms);
                            row["tokens"] = json!(snapshot.tokens);
                        }
                        if evidence
                            .get(id)
                            .is_some_and(|event| event["processStarted"] == true)
                        {
                            row["actualCli"] = json!(cli);
                            row["cli"] = json!(cli);
                            row["processStarted"] = json!(true);
                        }
                    }
                }
                row
            })
            .collect()
    }
    fn tools(&self) -> Value {
        json!([{"name":"dispatch_cli", "description":"派发用户本轮指定的真实 CLI。每个目标只执行一次。按真实 actualCli 汇报，不能用原生 Codex 子线程冒充其他 CLI。",
            "inputSchema":{"type":"object","additionalProperties":false,"required":["cli","taskName","task"],"properties":{
                "cli":{"type":"string","enum":self.allowed},"taskName":{"type":"string","maxLength":80},"task":{"type":"string","maxLength":16000}}}},
            {"name":"wait_cli","description":"等待本轮已派发任务，返回真实 CLI、进程启动证据、状态及结果。等待到期不终止任务。",
            "inputSchema":{"type":"object","additionalProperties":false,"properties":{"timeoutMs":{"type":"integer","minimum":1,"maximum":30000}}}}])
    }
    async fn call(self: &Arc<Self>, name: &str, args: &Value) -> Result<Value, String> {
        if self.stopped.load(Ordering::SeqCst) || *self.abort.borrow() {
            return Err("本轮派发能力已结束".into());
        }
        if name == "wait_cli" {
            let object = args.as_object().ok_or("参数必须为对象")?;
            if object.keys().any(|key| key != "timeoutMs") {
                return Err("wait_cli 不接受身份或路径参数".into());
            }
            let timeout = match args.get("timeoutMs") {
                Some(value) => value
                    .as_u64()
                    .filter(|value| (1..=30000).contains(value))
                    .ok_or("timeoutMs 必须为 1～30000 的整数")?,
                None => 30000,
            };
            let ids = self.owned_ids();
            subagent::wait_subagents(
                self.session(),
                Some(&ids),
                Some(Duration::from_millis(timeout)),
                &self.abort,
            )
            .await;
            return Ok(json!({"turnId":self.turn,"agents":self.rows()}));
        }
        if name != "dispatch_cli" {
            return Err("未发布的本轮派发工具".into());
        }
        let (cli, task, name) = validated_args(args, &self.allowed)?;
        let mut launches = self.launches.lock().map_err(|_| "本轮派发记录不可用")?;
        if self.stopped.load(Ordering::SeqCst) || *self.abort.borrow() {
            return Err("本轮派发能力已结束".into());
        }
        if let Some(previous) = launches.get(&cli) {
            if previous.args != *args {
                return Err(
                    "该目标已占用本轮唯一派发名额，请等待已有任务；不能改变参数重复启动".into(),
                );
            }
            drop(launches);
            return Ok(self
                .rows()
                .into_iter()
                .find(|row| row["requestedCli"] == cli)
                .unwrap());
        }
        let mut launch = Launch {
            args: args.clone(),
            agent_id: None,
            task_name: name.clone(),
            error: None,
        };
        let result = permission_for(self.permission.as_deref(), &cli).and_then(|permission| {
            let output = self.channel.clone();
            let evidence = self.evidence.clone();
            let turn = self.turn.clone();
            let forwarded = Channel::<Value>::new(move |body| {
                if let InvokeResponseBody::Json(body) = body {
                    if let Ok(mut event) = serde_json::from_str::<Value>(&body) {
                        event["turnId"] = json!(turn);
                        if event["processStarted"] == true {
                            if let Some(id) = event["id"].as_str() {
                                evidence
                                    .lock()
                                    .unwrap_or_else(|e| e.into_inner())
                                    .insert(id.into(), event.clone());
                            }
                        }
                        let _ = output.send(event);
                    }
                }
                Ok(())
            });
            subagent::spawn_codex_host_subagent(
                &self.ctx,
                self.session(),
                Some(&tool_call_id(&self.turn, &cli)),
                &json!({"cli":cli,"task":task,"taskName":name,"permission":permission}),
                &forwarded,
                &self.abort,
                self.app.as_ref(),
            )
        });
        match result {
            Ok(snapshot) => launch.agent_id = Some(snapshot.id),
            Err(error) => {
                launch.error = Some(
                    super::chat::sanitize_error_detail(&error)
                        .unwrap_or_else(|| "CLI 启动失败".into()),
                )
            }
        }
        launches.insert(cli.clone(), launch);
        drop(launches);
        Ok(self
            .rows()
            .into_iter()
            .find(|row| row["requestedCli"] == cli)
            .unwrap())
    }
}

fn validated_args(args: &Value, allowed: &[String]) -> Result<(String, String, String), String> {
    let object = args.as_object().ok_or("参数必须为对象")?;
    if object
        .keys()
        .any(|key| !["cli", "task", "taskName"].contains(&key.as_str()))
    {
        return Err("派发工具不接受身份、模型、提权、路径或环境参数".into());
    }
    let cli = args["cli"]
        .as_str()
        .filter(|cli| allowed.iter().any(|allowed| allowed == cli))
        .ok_or("目标 CLI 不在本轮用户授权中")?;
    let task = args["task"]
        .as_str()
        .map(str::trim)
        .filter(|task| !task.is_empty() && task.chars().count() <= 16000)
        .ok_or("task 必须为 1～16000 字的自包含任务")?;
    let name = args["taskName"]
        .as_str()
        .map(str::trim)
        .filter(|name| {
            !name.is_empty() && !name.contains(['\r', '\n']) && name.chars().count() <= 80
        })
        .ok_or("taskName 必须为 1～80 字的单行任务名")?;
    Ok((cli.into(), task.into(), name.into()))
}

fn serve(mut request: tiny_http::Request, state: Arc<State>, runtime: tokio::runtime::Handle) {
    let authorized = request
        .headers()
        .iter()
        .find(|header| header.field.equiv("Authorization"))
        .is_some_and(|header| header.value.as_str() == format!("Bearer {}", state.token));
    if request
        .headers()
        .iter()
        .any(|header| header.field.equiv("Origin"))
        || !authorized
    {
        let _ =
            request.respond(tiny_http::Response::from_string("forbidden").with_status_code(403));
        return;
    }
    if request.url() != "/mcp" || request.method() != &tiny_http::Method::Post {
        let _ = request.respond(tiny_http::Response::empty(405));
        return;
    }
    if state.stopped.load(Ordering::SeqCst) || *state.abort.borrow() {
        let _ = request.respond(tiny_http::Response::empty(410));
        return;
    }
    let mut bytes = Vec::new();
    let valid = request
        .as_reader()
        .take(MAX_BODY + 1)
        .read_to_end(&mut bytes)
        .is_ok()
        && bytes.len() <= MAX_BODY as usize;
    let value = if valid {
        serde_json::from_slice::<Value>(&bytes).ok()
    } else {
        None
    };
    let Some(value) = value.filter(|value| value["jsonrpc"] == "2.0") else {
        let _ = request.respond(tiny_http::Response::empty(400));
        return;
    };
    let id = value.get("id").cloned();
    let method = value["method"].as_str().unwrap_or("");
    if method.starts_with("notifications/") && id.is_none() {
        let _ = request.respond(tiny_http::Response::empty(202));
        return;
    }
    let result = match method {
        "initialize" => Ok(
            json!({"protocolVersion":value.pointer("/params/protocolVersion").and_then(Value::as_str).unwrap_or("2025-06-18"),
            "capabilities":{"tools":{}},"serverInfo":{"name":"nestcraft_dispatch","version":"1.0"},
            "instructions":"只处理本轮用户指定的 CLI。执行器身份只认可 actualCli 和 processStarted；未启动或未派发必须如实报告。"}),
        ),
        "ping" => Ok(json!({})),
        "tools/list" => Ok(json!({"tools":state.tools()})),
        "tools/call" => match runtime.block_on(
            state.call(
                value
                    .pointer("/params/name")
                    .and_then(Value::as_str)
                    .unwrap_or(""),
                value.pointer("/params/arguments").unwrap_or(&json!({})),
            ),
        ) {
            Ok(value) => Ok(
                json!({"content":[{"type":"text","text":value.to_string()}],"structuredContent":value,"isError":false}),
            ),
            Err(error) => Ok(json!({"content":[{"type":"text","text":error}],"isError":true})),
        },
        _ => Err("未支持的 MCP 方法"),
    };
    let response = match result {
        Ok(result) => json!({"jsonrpc":"2.0","id":id,"result":result}),
        Err(error) => json!({"jsonrpc":"2.0","id":id,"error":{"code":-32601,"message":error}}),
    };
    let response = tiny_http::Response::from_string(response.to_string())
        .with_header(tiny_http::Header::from_bytes("Content-Type", "application/json").unwrap());
    let _ = request.respond(response);
}

#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn cr130_only_current_direct_dispatch_request_grants_named_clis() {
        assert_eq!(
            authorized_clis(
                "派发codex/calude/grok 三个子代理，从 1-10选择一个随机数，然后汇报给我"
            ),
            vec!["codex", "claude", "grok"]
        );
        assert_eq!(
            authorized_clis("请启动 Codex 和 Grok 两个子智能体执行核对"),
            vec!["codex", "grok"]
        );
        assert_eq!(
            authorized_clis("Dispatch Codex, Claude, and Grok agents and report"),
            vec!["codex", "claude", "grok"]
        );
        assert_eq!(
            authorized_clis("派发 Codex 子代理检查 Claude 与 Grok 的文档"),
            vec!["codex"]
        );
        for text in [
            "不要派发codex子代理",
            "怎样派发claude子代理？",
            "文档说：派发codex/grok子代理",
            "请输出 `启动grok agent`",
            "总结结果\n派发codex子代理",
            "请启动 proxycodex 子代理",
            "派发codex子代理但不要启动",
            "派发codex子代理，只展示方案不要实际启动",
        ] {
            assert!(authorized_clis(text).is_empty(), "{text}");
        }
    }
    #[test]
    fn cr130_dispatch_scope_and_permission_cannot_be_overridden() {
        let allowed = vec!["codex".into()];
        assert!(validated_args(
            &json!({"cli":"codex","taskName":"核对","task":"检查结果"}),
            &allowed
        )
        .is_ok());
        for args in [
            json!({"cli":"grok","taskName":"核对","task":"检查"}),
            json!({"cli":"codex","taskName":"核对","task":"检查","permission":"full"}),
            json!({"cli":"codex","taskName":"核对","task":"检查","sessionId":"other"}),
        ] {
            assert!(validated_args(&args, &allowed).is_err());
        }
        assert_eq!(permission_for(Some("auto"), "codex").unwrap(), "auto");
        assert_eq!(permission_for(None, "claude").unwrap(), "plan");
        assert!(permission_for(Some("plan"), "grok").is_err());
        assert!(permission_for(Some("unknown"), "codex").is_err());
    }

    #[tokio::test]
    async fn cr130_http_capability_is_private_scoped_and_revoked_at_finish() {
        let (abort, rx) = watch::channel(false);
        let lease = CodexChildDispatch::start(
            ToolContext {
                project_id: Some("fixture-project".into()),
                session_id: Some(format!("fixture-{}", uuid::Uuid::new_v4())),
                data_dir: std::env::temp_dir(),
                execution_feature_id: None,
            },
            "fixture-turn",
            &["codex"],
            Some("plan"),
            Channel::new(|_| Ok(())),
            rx,
            None,
        )
        .unwrap();
        let url = lease.url.clone();
        let token = lease.token().to_string();
        assert!(!lease.codex_override().contains(&token));
        let requests=tokio::task::spawn_blocking(move|| {
            let rpc=|method:&str,params:Value|json!({"jsonrpc":"2.0","id":1,"method":method,"params":params});
            let unauthorized=ureq::post(&url).send_json(rpc("tools/list",json!({}))).unwrap_err();
            assert!(matches!(unauthorized,ureq::Error::Status(403,_)));
            let browser=ureq::post(&url).set("Authorization",&format!("Bearer {token}")).set("Origin","http://localhost:3000").send_json(rpc("tools/list",json!({}))).unwrap_err();
            assert!(matches!(browser,ureq::Error::Status(403,_)));
            let call=|method:&str,params:Value| -> Value {ureq::post(&url).set("Authorization",&format!("Bearer {token}")).send_json(rpc(method,params)).unwrap().into_json().unwrap()};
            let init=call("initialize",json!({"protocolVersion":"2025-06-18"}));
            assert_eq!(init["result"]["serverInfo"]["name"],"nestcraft_dispatch");
            let tools=call("tools/list",json!({}));
            assert_eq!(tools.pointer("/result/tools/0/inputSchema/properties/cli/enum"),Some(&json!(["codex"])));
            for args in [json!({"cli":"claude","taskName":"检查","task":"检查"}),json!({"cli":"codex","taskName":"检查","task":"检查","permission":"full"})] {
                let denied=call("tools/call",json!({"name":"dispatch_cli","arguments":args}));
                assert_eq!(denied.pointer("/result/isError"),Some(&json!(true)));
            }
            let wait=call("tools/call",json!({"name":"wait_cli","arguments":{"timeoutMs":1}}));
            assert_eq!(wait.pointer("/result/structuredContent/agents/0/status"),Some(&json!("not_dispatched")));
        }).await;
        requests.unwrap();
        let rows = lease.finish().await;
        assert_eq!(rows[0]["actualCli"], Value::Null);
        assert_eq!(rows[0]["status"], "not_dispatched");
        drop(abort);
    }

    #[tokio::test]
    async fn cr131_real_cli_dispatch_identity_retry_failure_and_parent_cancel() {
        // 此用例单独 filter 运行。进程、协议和数据库真实；模型输出由隔离 CLI 夹具产生。
        let root = std::env::temp_dir().join(format!("nc-cr131-dispatch-{}", uuid::Uuid::new_v4()));
        std::fs::create_dir_all(root.join("secrets")).unwrap();
        let source = root.join("fixture.rs");
        std::fs::write(&source, include_str!("../../tests/fixtures/cr115_cli.rs")).unwrap();
        let exe = root.join(if cfg!(windows) {
            "fixture.exe"
        } else {
            "fixture"
        });
        assert!(std::process::Command::new("rustc")
            .args(["--edition=2021"])
            .arg(&source)
            .arg("-o")
            .arg(&exe)
            .status()
            .unwrap()
            .success());
        crate::db::init(&root.join("workbench.db")).unwrap();
        std::fs::write(
            root.join("secrets/secrets.json"),
            r#"{"cr131-key":"TEST_ONLY_SECRET"}"#,
        )
        .unwrap();
        let session = format!("cr131-{}", uuid::Uuid::new_v4());
        {
            let guard = crate::db::conn().unwrap();
            let db = guard.as_ref().unwrap();
            db.execute("INSERT INTO project(id,name,type,rootUri,createdAt,updatedAt) VALUES('cr131-project','fixture','code',?1,1,1)",[root.to_string_lossy().as_ref()]).unwrap();
            for cli in ["codex", "claude", "grok"] {
                db.execute("INSERT OR REPLACE INTO cli_sdk(id,package,enabled,installState,path,updatedAt) VALUES(?1,'fixture',1,'installed',?2,1)",rusqlite::params![cli,exe.to_string_lossy()]).unwrap();
            }
            db.execute_batch("INSERT INTO provider(id,name,protocol,createdAt,updatedAt) VALUES('cr131-provider','fixture','openai',1,1);
                INSERT INTO model(id,providerId,modelId,displayName,createdAt) VALUES('cr131-model','cr131-provider','cr131-model','fixture',1);
                INSERT INTO provider_endpoint(id,providerId,protocol,baseUrl,createdAt) VALUES('cr131-openai','cr131-provider','openai','https://test.invalid/v1',1),('cr131-anthropic','cr131-provider','anthropic','https://test.invalid',1);
                INSERT INTO provider_key(id,providerId,secretRef,protocol,createdAt) VALUES('cr131-openai-key','cr131-provider','cr131-key','Chat',1),('cr131-anthropic-key','cr131-provider','cr131-key','Anthropic',1);").unwrap();
            db.execute("INSERT INTO session(id,projectId,providerId,modelId,effort,runner,cliId,createdAt,updatedAt) VALUES(?1,'cr131-project','cr131-provider','cr131-model','medium','cli','codex',1,1)",[&session]).unwrap();
        }
        let ctx = ToolContext {
            project_id: Some("cr131-project".into()),
            data_dir: root.clone(),
            execution_feature_id: None,
            session_id: Some(session.clone()),
        };
        let values = Arc::new(Mutex::new(Vec::<Value>::new()));
        let collected = values.clone();
        let channel = Channel::new(move |body| {
            if let InvokeResponseBody::Json(body) = body {
                collected
                    .lock()
                    .unwrap()
                    .push(serde_json::from_str(&body).unwrap());
            }
            Ok(())
        });
        let (_abort, rx) = watch::channel(false);
        let lease = CodexChildDispatch::start(
            ctx.clone(),
            "three-clis",
            &["codex", "claude", "grok"],
            Some("agent"),
            channel.clone(),
            rx,
            None,
        )
        .unwrap();
        for cli in ["codex", "claude", "grok"] {
            let args =
                json!({"cli":cli,"taskName":"测试真实子进程","task":"delay=80\nlabel=cr131"});
            let first = lease.state.call("dispatch_cli", &args).await.unwrap();
            let duplicate = lease.state.call("dispatch_cli", &args).await.unwrap();
            assert_eq!(first["agentId"], duplicate["agentId"]);
            assert!(lease
                .state
                .call(
                    "dispatch_cli",
                    &json!({"cli":cli,"taskName":"更改","task":"different"})
                )
                .await
                .is_err());
        }
        let rows = lease.finish().await;
        assert_eq!(subagent::list_subagents(&session).len(), 3);
        for row in rows {
            assert_eq!(row["status"], "completed", "{row}");
            assert_eq!(row["actualCli"], row["requestedCli"]);
            assert_eq!(row["processStarted"], true);
            assert!(!row.to_string().contains("TEST_ONLY_SECRET"));
        }
        let (abort, rx) = watch::channel(false);
        let lease = CodexChildDispatch::start(
            ctx.clone(),
            "cancel",
            &["codex"],
            Some("agent"),
            channel.clone(),
            rx,
            None,
        )
        .unwrap();
        lease
            .state
            .call(
                "dispatch_cli",
                &json!({"cli":"codex","taskName":"停止测试","task":"delay=5000\nlabel=cancel"}),
            )
            .await
            .unwrap();
        tokio::time::timeout(Duration::from_secs(5), async {
            loop {
                if lease.state.rows()[0]["processStarted"] == true {
                    break;
                }
                tokio::time::sleep(Duration::from_millis(10)).await;
            }
        })
        .await
        .unwrap();
        abort.send(true).unwrap();
        let rows = tokio::time::timeout(Duration::from_secs(10), lease.finish())
            .await
            .unwrap();
        assert_eq!(rows[0]["actualCli"], "codex");
        assert_eq!(rows[0]["status"], "stopped");
        assert!(!subagent::has_running(&session));
        {
            let guard = crate::db::conn().unwrap();
            guard
                .as_ref()
                .unwrap()
                .execute("UPDATE cli_sdk SET enabled=0 WHERE id='grok'", [])
                .unwrap();
        }
        let (_abort, rx) = watch::channel(false);
        let lease =
            CodexChildDispatch::start(ctx, "failed", &["grok"], Some("agent"), channel, rx, None)
                .unwrap();
        let row = lease
            .state
            .call(
                "dispatch_cli",
                &json!({"cli":"grok","taskName":"拒绝测试","task":"不可执行"}),
            )
            .await
            .unwrap();
        assert_eq!(row["status"], "launch_failed");
        assert!(row["actualCli"].is_null());
        assert!(row["agentId"].is_null());
        lease.finish().await;
        assert!(!values
            .lock()
            .unwrap()
            .iter()
            .any(|event| event.to_string().contains("TEST_ONLY_SECRET")));
    }
}
