use super::{SessionMeta, StreamOutcome};
use crate::commands::{
    ai_tools::ToolContext,
    child_dispatch_stdio::URL_ENV,
    codex_child_dispatch::{write_private_config, CodexChildDispatch, TOKEN_ENV},
    dispatch::DispatchConfig,
};
use serde_json::{json, Value};
use std::path::{Path, PathBuf};
use tauri::ipc::Channel;
use tokio::sync::watch;

pub(super) fn prepare(
    cli: &str,
    user_text: &str,
    session: &SessionMeta,
    turn: &str,
    permission: Option<&str>,
    config: &mut Option<DispatchConfig>,
    channel: &Channel<Value>,
    abort: &watch::Receiver<bool>,
    app: &tauri::AppHandle,
) -> Result<Option<CodexChildDispatch>, String> {
    if !matches!(cli, "codex" | "claude" | "grok") {
        return Ok(None);
    }
    let Some(intent) = crate::commands::codex_child_dispatch::dispatch_intent(user_text) else {
        return Ok(None);
    };
    let context = ToolContext {
        project_id: session.project_id.clone(),
        data_dir: crate::storage_layout::root()?,
        execution_feature_id: session.feature_id.clone(),
        session_id: Some(session.id.clone()),
    };
    let mut bridge = match intent {
        crate::commands::codex_child_dispatch::DispatchIntent::Named(allowed) => {
            if allowed.is_empty() {
                return Err("指定的子智能体不属于平台已适配的 CLI，未改用原生子线程；请在 SDK 与 CLI 中核对".into());
            }
            CodexChildDispatch::start(
                context,
                turn,
                &allowed,
                permission,
                channel.clone(),
                abort.clone(),
                Some(app.clone()),
            )?
        }
        crate::commands::codex_child_dispatch::DispatchIntent::Automatic => {
            let allowed = crate::commands::subagent::available_cli_targets(
                &context,
                &session.id,
                user_text,
                permission,
            )?;
            if allowed.is_empty() {
                return Err(
                    "平台没有已安装、启用且模型／权限配置有效的子智能体 CLI，未改用原生子线程"
                        .into(),
                );
            }
            CodexChildDispatch::start_automatic(
                context,
                turn,
                &allowed,
                permission,
                channel.clone(),
                abort.clone(),
                Some(app.clone()),
            )?
        }
    };
    let config = config.get_or_insert_with(crate::commands::dispatch::empty_config);
    let grok = if cli == "grok" {
        let profile = match &config.profile_dir {
            Some(profile) => profile.clone(),
            None => crate::commands::dispatch::stable_profile_dir(app, cli, &session.id)?,
        };
        let exe = std::env::current_exe().map_err(|_| "无法确定 Grok 派发 MCP 程序位置")?;
        Some((profile, exe))
    } else {
        None
    };
    inject_private_dispatch(cli, config, &mut bridge, grok)?;
    Ok(Some(bridge))
}

const CLAUDE_DISPATCH_TOOL: &str = "mcp__nestcraft_dispatch__dispatch_cli";
const CLAUDE_WAIT_TOOL: &str = "mcp__nestcraft_dispatch__wait_cli";

pub(super) fn has_private_dispatch(config: &DispatchConfig) -> bool {
    config
        .mcp_allowed_tools
        .iter()
        .any(|tool| tool == CLAUDE_DISPATCH_TOOL)
}

fn inject_private_dispatch(
    cli: &str,
    config: &mut DispatchConfig,
    bridge: &mut CodexChildDispatch,
    grok: Option<(PathBuf, PathBuf)>,
) -> Result<(), String> {
    match cli {
        "codex" => {
            config.codex_overrides.extend([
                bridge.codex_override()?,
                "agents.enabled=false".into(),
                "features.multi_agent_v2=false".into(),
                "features.multi_agent=false".into(),
            ]);
            config.env.insert(TOKEN_ENV.into(), bridge.token().into());
            config.env.insert(URL_ENV.into(), bridge.url().into());
        }
        "claude" => install_claude_config(config, bridge.url(), bridge.token())?,
        "grok" => {
            let (profile, exe) = grok.ok_or("Grok 会话派发缺少工作目录或本机程序")?;
            let path = bridge.install_grok_config(&profile, &exe)?;
            config.grok_mcp_file = Some(path);
            config
                .env
                .insert("GROK_HOME".into(), profile.to_string_lossy().into_owned());
            config.profile_dir = Some(profile);
            // 已配置的平台 MCP 已在本轮 profile 中。不要从其他 CLI 的私有配置导入同名工具或代理。
            for vendor in ["CLAUDE", "CURSOR", "CODEX"] {
                for surface in ["AGENTS", "MCPS"] {
                    config
                        .env
                        .insert(format!("GROK_{vendor}_{surface}_ENABLED"), "false".into());
                }
            }
        }
        _ => return Err("此 CLI 没有平台派发配置适配".into()),
    }
    config
        .strip_prefixes
        .extend([TOKEN_ENV.into(), URL_ENV.into()]);
    Ok(())
}

fn install_claude_config(
    config: &mut DispatchConfig,
    url: &str,
    token: &str,
) -> Result<(), String> {
    let mut payload = match &config.mcp_config_file {
        Some(path) => {
            let bytes = std::fs::read(path).map_err(|_| "无法读取 Claude 会话 MCP 配置")?;
            serde_json::from_slice::<Value>(&bytes).map_err(|_| "Claude 会话 MCP 配置无效")?
        }
        None => json!({"mcpServers":{}}),
    };
    let servers = payload
        .get_mut("mcpServers")
        .and_then(Value::as_object_mut)
        .ok_or("Claude 会话 MCP 清单无效")?;
    if servers.contains_key("nestcraft_dispatch") {
        return Err("Claude 会话已有同名派发 MCP 配置，未覆盖已有能力".into());
    }
    servers.insert(
        "nestcraft_dispatch".into(),
        json!({
            "type":"http", "url": url,
            "headers":{"Authorization":format!("Bearer {token}")},
        }),
    );
    let path = match &config.mcp_config_file {
        Some(path) => path.clone(),
        None => claude_dispatch_config_path(&mut config.temp_dir)?,
    };
    let bytes = serde_json::to_vec(&payload).map_err(|_| "无法生成本轮 Claude 派发 MCP 配置")?;
    write_private_config(&path, &bytes).map_err(|_| "无法注入本轮 Claude 派发 MCP 配置")?;
    config.mcp_config_file = Some(path);
    config
        .mcp_allowed_tools
        .extend([CLAUDE_DISPATCH_TOOL.into(), CLAUDE_WAIT_TOOL.into()]);
    Ok(())
}

fn claude_dispatch_config_path(temp_dir: &mut Option<PathBuf>) -> Result<PathBuf, String> {
    if let Some(directory) = temp_dir.as_deref() {
        return Ok(Path::new(directory).join("dispatch-mcp-config.json"));
    }
    let directory = std::env::temp_dir().join(format!(
        "agent-workbench-mcp-{}",
        uuid::Uuid::new_v4().simple()
    ));
    std::fs::create_dir(&directory).map_err(|_| "无法创建本轮 Claude 派发 MCP 配置目录")?;
    let path = directory.join("dispatch-mcp-config.json");
    *temp_dir = Some(directory);
    Ok(path)
}

pub(super) fn dispatch_prompt(prompt: &str) -> String {
    format!("<nestcraft_dispatch>当前用户要求使用平台子智能体。只用 nestcraft_dispatch 的 dispatch_cli 派发自包含任务；明确指定的 CLI 必须分别真实派发，不可用则如实说明，不用原生子线程或改名代替。未指定 CLI 时从工具枚举的合格平台目录按任务选择，每个目标至多一次。用 wait_cli 收齐终态、检查任务结果与实际产物后，在主会话交付用户所需的最终结果。实际执行器只以宿主 actualCli 为准。需要生图时使用子任务实际目录中的平台 generate_image，不能改用 CLI 原生生图技能。</nestcraft_dispatch>\n\n{prompt}")
}

pub(super) fn is_tool_inventory_question(text: &str) -> bool {
    static REQUEST: std::sync::LazyLock<regex::Regex> = std::sync::LazyLock::new(|| {
        regex::Regex::new(concat!(
            r"(?ix)",
            r"(?:有哪些|有什么|哪些).{0,12}(?:工具|技能|能力|MCP\b)",
            r"|(?:工具|技能|能力|MCP\b).{0,12}(?:有哪些|有什么|有哪几(?:个|项|种))",
            r"|(?:列出|盘点|查看|核对).{0,12}(?:可用|已启用|已安装|工具清单|工具目录|全部工具)",
            r"|(?:列出|盘点).{0,12}(?:MCP\s+(?:tools|工具)|工作台工具|(?:当前|所有|全部)(?:的)?(?:工具|技能|能力))",
            r"|(?:工具|技能|能力).{0,5}(?:清单|列表|目录|一览)",
            r"|\b(?:what|which|list|show)\b.{0,30}\b(?:tools|skills|capabilities|mcp\s+servers)\b",
            r"|\b(?:available|enabled|installed)\s+(?:tools|skills|capabilities)\b"
        )).expect("有效的工具清单匹配式")
    });
    let lower = text.trim().to_ascii_lowercase();
    let negated = [
        "不要",
        "不需要",
        "无需",
        "别列",
        "不用列",
        "do not",
        "don't",
    ]
    .iter()
    .any(|term| lower.contains(term));
    !negated && REQUEST.is_match(&lower)
}

pub(super) fn codex_user_prompt(
    user_text: &str,
    prepared_prompt: &str,
    sources: &[String],
) -> Result<String, String> {
    let body = prepared_prompt;
    if !is_tool_inventory_question(user_text) {
        return Ok(format!("<nestcraft_conversation>回答当前用户任务。不要主动调用 list_mcp_resources、工具盘点或罗列工具；只有用户明确询问可用工具/技能时才进行对应核对。除非用户要求，不在答复中附加工具清单。</nestcraft_conversation>\n\n{body}"));
    }
    let guide = include_str!("codex_tool_inventory.txt").trim();
    let sources = serde_json::to_string(sources).map_err(|error| error.to_string())?;
    Ok(format!("<nestcraft_tool_inventory>仅因本轮用户明确询问工具/能力：{guide}\nNestCraft 本轮配置的 MCP 来源名（仅供核对）：{sources}</nestcraft_tool_inventory>\n\n{body}"))
}

pub(super) fn record_results(
    out: &mut StreamOutcome,
    turn: &str,
    rows: Vec<Value>,
    channel: &Channel<Value>,
) {
    if rows.is_empty() {
        return;
    }
    let parent_observed = rows.iter().all(|row| row["parentObservedTerminal"] == true);
    let final_answer = out.segments.iter().rev().find_map(|segment| match segment {
        super::TurnSegment::Text(text) if !text.trim().is_empty() => Some(true),
        super::TurnSegment::ToolUse(_) | super::TurnSegment::ToolResult(..) => Some(false),
        _ => None,
    }) == Some(true);
    let summary_reason = if out.aborted {
        Some("主会话已停止，下面是停止前取得的子任务结果。".to_owned())
    } else if let Some(error) = out
        .terminal_error
        .as_deref()
        .and_then(super::sanitize_error_detail)
    {
        Some(format!(
            "主会话收尾失败：{}",
            quote_result(&error.chars().take(400).collect::<String>())
        ))
    } else if out.is_error {
        Some("主会话执行失败，下面是已取得的子任务结果。".to_owned())
    } else if !parent_observed {
        Some("主会话结束前未取得全部子任务终态，下面是宿主记录的实际结果。".to_owned())
    } else if !final_answer {
        Some("主会话已取得子任务结果，但未生成最终答复。".to_owned())
    } else {
        None
    };
    let mut summary = summary_reason.map(|reason| format!("{reason}\n"));
    for row in rows {
        let Some(id) = row["toolCallId"].as_str() else {
            continue;
        };
        let requested = row["requestedCli"].as_str().unwrap_or("未知 CLI");
        let status = row["status"].as_str().unwrap_or("unknown");
        let state = match status {
            "done" | "completed" => "子任务已返回",
            "failed" if row["processStarted"] == true => "执行失败",
            "failed" | "launch_failed" => "启动失败",
            "stopped" => "已停止",
            "not_dispatched" => "未派发",
            _ => "状态未确认",
        };
        if let Some(summary) = summary.as_mut() {
            let result_text = row["output"].as_str().unwrap_or("").trim();
            let reported_output = result_text.chars().take(1000).collect::<String>();
            let label = match requested {
                "codex" => "Codex",
                "claude" => "Claude Code",
                "grok" => "Grok",
                _ => "未知 CLI",
            };
            summary.push_str(&format!("\n- **{label}** · {state}\n"));
            for line in reported_output.lines() {
                summary.push_str(&format!("  > {}\n", quote_result(line)));
            }
        }
        let input = json!({"source":"nestcraft_dispatch", "cli":requested, "taskName":row["taskName"], "task":row["fullTask"]}).to_string();
        let output = row.to_string();
        let error = !matches!(status, "done" | "completed" | "stopped");
        // BUG-052：这是既有调用的归档确认，不是主final之后的新工具执行。
        if let Some(agent) = row["agentId"].as_str().filter(|agent| {
            out.subagent_cards.contains_key(&format!(
                "subagent-{agent}-{}",
                row["generation"].as_u64().unwrap_or(1)
            ))
        }) {
            let event = json!({"type":"subagent","id":agent,"turnId":turn,"parentToolCallId":id,
                "generation":row["generation"].as_u64().unwrap_or(1),"task":row["fullTask"],"fullTask":row["fullTask"],
                "taskName":row["taskName"],"status":status,"requestedCli":requested,"actualCli":row["actualCli"],
                 "cli":row["actualCli"],"processStarted":row["processStarted"],"output":row["output"],"durationMs":row["durationMs"],"tokens":row["tokens"],
                 "activity":row["activity"],"capabilitiesSnapshot":row["capabilitiesSnapshot"]});
            let event = out.project_subagent(event);
            let _ = channel.send(event);
        }
        let _ = (input, output, error);
    }
    // 工具回执照常归档，只有主会话未形成最终答复时补发宿主摘要。
    if let Some(summary) = summary {
        out.push_host_summary(&summary);
        let event =
            out.decorate_event(json!({"type":"hostSummary", "turnId":turn, "content":summary}));
        let _ = channel.send(event);
    }
}

fn quote_result(text: &str) -> String {
    text.chars()
        .flat_map(|ch| {
            [ch.is_ascii_punctuation().then_some('\\'), Some(ch)]
                .into_iter()
                .flatten()
        })
        .collect()
}

#[cfg(test)]
mod tests {
    use super::*;
    fn test_directory(label: &str) -> PathBuf {
        let directory = std::env::temp_dir().join(format!(
            "nc-cr141-bridge-{label}-{}",
            uuid::Uuid::new_v4().simple()
        ));
        std::fs::create_dir(&directory).unwrap();
        directory
    }

    fn test_bridge() -> (CodexChildDispatch, watch::Sender<bool>) {
        let (abort, receiver) = watch::channel(false);
        let bridge = CodexChildDispatch::start(
            ToolContext {
                project_id: Some("fixture-project".into()),
                session_id: Some(format!("fixture-{}", uuid::Uuid::new_v4())),
                data_dir: std::env::temp_dir(),
                execution_feature_id: None,
            },
            "fixture-turn",
            &["codex", "claude", "grok"],
            Some("full"),
            Channel::new(|_| Ok(())),
            receiver,
            None,
        )
        .unwrap();
        (bridge, abort)
    }

    #[tokio::test]
    async fn cr141_private_dispatch_is_injected_into_all_three_real_cli_configuration_shapes() {
        let (mut bridge, _abort) = test_bridge();
        let mut codex = crate::commands::dispatch::empty_config();
        inject_private_dispatch("codex", &mut codex, &mut bridge, None).unwrap();
        assert!(codex
            .codex_overrides
            .iter()
            .any(|value| value.starts_with("mcp_servers.nestcraft_dispatch={")));
        assert!(codex
            .codex_overrides
            .iter()
            .all(|value| !value.contains(bridge.token())));
        let private = codex
            .codex_overrides
            .iter()
            .find(|value| value.starts_with("mcp_servers.nestcraft_dispatch={"))
            .unwrap();
        assert!(private.contains("command=") && private.contains("--app-dispatch-mcp-stdio"));
        assert!(
            private.contains("env_vars=")
                && private.contains(TOKEN_ENV)
                && private.contains(URL_ENV)
        );
        assert!(private.contains("required=true,startup_timeout_sec=10"));
        assert!(!private.contains("url=") && !private.contains("bearer_token_env_var"));
        assert_eq!(codex.env[TOKEN_ENV], bridge.token());
        assert_eq!(codex.env[URL_ENV], bridge.url());
        assert!(
            codex.strip_prefixes.contains(&TOKEN_ENV.into())
                && codex.strip_prefixes.contains(&URL_ENV.into())
        );
        assert!(codex
            .codex_overrides
            .contains(&"features.multi_agent=false".into()));

        let directory = test_directory("claude");
        let existing = directory.join("mcp-config.json");
        let original = json!({"mcpServers":{"workbench":{"command":"fixture.exe","args":["--app-mcp-stdio"]}}});
        std::fs::write(&existing, original.to_string()).unwrap();
        let mut claude = crate::commands::dispatch::empty_config();
        claude.mcp_config_file = Some(existing.clone());
        claude.mcp_allowed_tools.push("mcp__workbench".into());
        inject_private_dispatch("claude", &mut claude, &mut bridge, None).unwrap();
        let payload: Value = serde_json::from_slice(&std::fs::read(&existing).unwrap()).unwrap();
        assert_eq!(
            payload["mcpServers"]["workbench"],
            original["mcpServers"]["workbench"]
        );
        assert_eq!(payload["mcpServers"]["nestcraft_dispatch"]["type"], "http");
        assert_eq!(
            payload["mcpServers"]["nestcraft_dispatch"]["url"],
            bridge.url()
        );
        assert_eq!(
            payload["mcpServers"]["nestcraft_dispatch"]["headers"]["Authorization"],
            format!("Bearer {}", bridge.token())
        );
        assert!(!claude.env.contains_key(TOKEN_ENV) && !claude.env.contains_key(URL_ENV));
        assert!(has_private_dispatch(&claude));
        assert!(claude.mcp_allowed_tools.contains(&"mcp__workbench".into()));
        assert!(claude.mcp_allowed_tools.contains(&CLAUDE_WAIT_TOOL.into()));

        let home = test_directory("grok");
        let path = home.join("config.toml");
        let original = b"[model.\"fixture::openai\"]\nname = \"fixture\"\n[mcp_servers.workbench]\ncommand = \"fixture.exe\"\n";
        std::fs::write(&path, original).unwrap();
        let mut grok = crate::commands::dispatch::empty_config();
        inject_private_dispatch(
            "grok",
            &mut grok,
            &mut bridge,
            Some((home.clone(), PathBuf::from("C:/fixture/NestCraft.exe"))),
        )
        .unwrap();
        let installed = std::fs::read_to_string(&path).unwrap();
        assert!(installed.starts_with(std::str::from_utf8(original).unwrap()));
        assert!(
            installed.contains("[mcp_servers.nestcraft_dispatch]")
                && installed.contains("--app-dispatch-mcp-stdio")
        );
        assert!(installed.contains(&format!(
            "[mcp_servers.nestcraft_dispatch.env]\n{URL_ENV} = \"{}\"\n{TOKEN_ENV} = \"{}\"",
            bridge.url(),
            bridge.token()
        )));
        assert!(!grok.env.contains_key(TOKEN_ENV) && !grok.env.contains_key(URL_ENV));
        assert_eq!(grok.env["GROK_HOME"], home.to_string_lossy());
        bridge.finish().await;
        assert_eq!(std::fs::read(&path).unwrap(), original);
        drop(claude);
        std::fs::remove_file(path).unwrap();
        std::fs::remove_dir(home).unwrap();
        std::fs::remove_dir(directory).unwrap();
    }

    #[tokio::test]
    async fn cr141_duplicate_cli_mcp_name_is_refused_and_late_config_changes_are_preserved() {
        let (mut bridge, _abort) = test_bridge();
        let home = test_directory("grok-drift");
        let path = home.join("config.toml");
        bridge
            .install_grok_config(&home, Path::new("fixture.exe"))
            .unwrap();
        let late = b"# another authorized writer\n";
        std::fs::write(&path, late).unwrap();
        bridge.finish().await;
        assert_eq!(std::fs::read(&path).unwrap(), late);
        let (mut bridge, _abort) = test_bridge();
        std::fs::write(
            &path,
            "[mcp_servers.nestcraft_dispatch]\ncommand = \"user.exe\"\n",
        )
        .unwrap();
        assert!(bridge
            .install_grok_config(&home, Path::new("fixture.exe"))
            .is_err());
        let mut config = crate::commands::dispatch::empty_config();
        let claude = home.join("mcp.json");
        let payload = json!({"mcpServers":{"nestcraft_dispatch":{"type":"http","url":"http://example.invalid"}}}).to_string();
        std::fs::write(&claude, &payload).unwrap();
        config.mcp_config_file = Some(claude.clone());
        assert!(inject_private_dispatch("claude", &mut config, &mut bridge, None).is_err());
        assert_eq!(std::fs::read_to_string(&claude).unwrap(), payload);
        drop(config);
        drop(bridge);
        std::fs::remove_file(path).unwrap();
        std::fs::remove_dir(home).unwrap();
    }

    #[test]
    fn cr131_tool_catalogue_is_provided_only_for_a_direct_question() {
        assert!(is_tool_inventory_question("看看你有哪些工具可以使用"));
        assert!(is_tool_inventory_question("列出当前的 MCP tools"));
        for text in [
            "选一个随机数，然后汇报",
            "帮我派发三个子代理",
            "不要列工具",
            "我用了 list 工具，得到结果",
            "核对工具调用结果",
            "告诉我工具执行到了哪一步",
        ] {
            assert!(!is_tool_inventory_question(text), "{text}");
            assert!(!codex_user_prompt(text, text, &[])
                .unwrap()
                .contains("在 NestCraft 中回答“有哪些工具"));
        }
        assert!(
            codex_user_prompt("实际有哪些工作台工具？", "prepared references", &[])
                .unwrap()
                .contains("在 NestCraft 中回答“有哪些工具")
        );
        assert!(codex_user_prompt("选个数字", "引用内容 preserved", &[])
            .unwrap()
            .ends_with("引用内容 preserved"));
    }
    #[test]
    fn cr131_receipts_keep_real_execution_and_failure_as_independent_facts() {
        let mut out = StreamOutcome::default();
        out.push_text("模型原有总结。");
        for (agent, cli) in [("a", "codex"), ("b", "claude"), ("c", "grok")] {
            out.project_subagent(json!({"type":"subagent","id":agent,"generation":1,"task":"检查输出","requestedCli":cli,"status":"pending"}));
        }
        let before = out.segments.len();
        record_results(
            &mut out,
            "t",
            vec![
                json!({"toolCallId":"dispatch:t:codex","requestedCli":"codex","actualCli":"codex","processStarted":true,"agentId":"a","taskName":"检查","fullTask":"检查输出","status":"done","output":"4","parentObservedTerminal":true}),
                json!({"toolCallId":"dispatch:t:claude","requestedCli":"claude","actualCli":null,"agentId":"b","generation":1,"status":"launch_failed","output":"模型配置不可用","parentObservedTerminal":true}),
                json!({"toolCallId":"dispatch:t:grok","requestedCli":"grok","actualCli":"grok","processStarted":true,"agentId":"c","generation":1,"status":"failed","output":"上游失败","parentObservedTerminal":true}),
            ],
            &Channel::new(|_| Ok(())),
        );
        assert_eq!(out.tool_uses.len(), 0, "收尾确认不得伪造三次新调用");
        assert_eq!(out.tool_results.len(), 0, "收尾确认不得伪造工具结果");
        assert_eq!(out.segments.len(), before, "回执在三个原位卡确认");
        assert_eq!(out.subagent_cards["subagent-a-1"]["status"], "done");
        assert_eq!(out.subagent_cards["subagent-a-1"]["actualCli"], "codex");
        assert_eq!(out.subagent_cards["subagent-a-1"]["output"], "4");
        assert_eq!(
            out.subagent_cards["subagent-b-1"]["status"],
            "launch_failed"
        );
        assert!(out.subagent_cards["subagent-b-1"]["actualCli"].is_null());
        assert_eq!(out.subagent_cards["subagent-c-1"]["status"], "failed");
        assert_eq!(out.subagent_cards["subagent-c-1"]["actualCli"], "grok");
        assert_eq!(out.subagent_cards["subagent-c-1"]["processStarted"], true);
        assert!(!out
            .segments
            .iter()
            .any(|segment| matches!(segment, super::super::TurnSegment::HostSummary(_))));
        assert_eq!(out.assistant_text, "模型原有总结。");
    }
    #[test]
    fn cr131_unlaunched_target_is_never_presented_as_completed() {
        let mut out = StreamOutcome::default();
        record_results(
            &mut out,
            "t",
            vec![
                json!({"toolCallId":"dispatch:t:codex","requestedCli":"codex","status":"not_dispatched"}),
            ],
            &Channel::new(|_| Ok(())),
        );
        assert!(
            out.tool_uses.is_empty() && out.tool_results.is_empty(),
            "未派发不能伪造调用回执"
        );
        assert!(
            matches!(out.segments.last(), Some(super::super::TurnSegment::HostSummary(text)) if text.contains("未派发") && !text.contains("已完成"))
        );
    }

    #[test]
    fn cr141_provisional_or_failed_parent_reply_uses_the_concrete_host_receipts() {
        let row = json!({"toolCallId":"dispatch:t:codex","requestedCli":"codex","status":"completed",
            "parentObservedTerminal":true,"output":"只引述 ![不可自动打开](https://example.invalid/)"});
        for (failure, stopped, expected) in [
            (None, false, "未生成最终答复"),
            (Some("末次响应超时"), false, "末次响应超时"),
            (None, true, "主会话已停止"),
        ] {
            let mut out = StreamOutcome::default();
            out.push_text("我先派发任务。");
            out.push_tool_use("wait".into(), "wait_cli".into(), "{}".into());
            out.push_tool_result("wait".into(), "已返回".into(), false, None);
            out.aborted = stopped;
            out.terminal_error = failure.map(str::to_owned);
            record_results(&mut out, "t", vec![row.clone()], &Channel::new(|_| Ok(())));
            assert!(
                matches!(out.segments.last(), Some(super::super::TurnSegment::HostSummary(text))
                if text.contains(expected) && text.contains("子任务已返回") && text.contains("\\!\\[不可自动打开\\]"))
            );
        }
    }

    #[test]
    fn cr166_receipts_and_native_metadata_keep_unique_capability_wire_fields() {
        let mut out = StreamOutcome::default();
        out.project_subagent(json!({"type":"subagent","id":"child","generation":1,"turnId":"t","status":"running"}));
        let snapshot = json!({"schemaVersion":1,"mcps":{"injected":["workbench"],"confirmedConnected":[],"confirmation":"pending"}});
        let activity = json!({"phase":"done","text":"已完成","toolCount":1,"updatedAt":1});
        record_results(&mut out,"t",vec![json!({"toolCallId":"call","agentId":"child","requestedCli":"codex","actualCli":"codex","status":"completed","activity":activity,"capabilitiesSnapshot":snapshot})],&Channel::new(|_|Ok(())));
        let card = &out.subagent_cards["subagent-child-1"];
        assert_eq!(card["activity"]["phase"],"done");
        assert_eq!(card["capabilitiesSnapshot"]["schemaVersion"],1);
        assert!(card.get("capabilities").is_none());
        assert_eq!(serde_json::from_str::<Value>(&card.to_string()).unwrap()["capabilitiesSnapshot"],snapshot);
        let mut old = StreamOutcome::default();
        old.project_subagent(json!({"type":"subagent","id":"old","generation":1,"status":"done"}));
        assert!(old.subagent_cards["subagent-old-1"].get("capabilitiesSnapshot").is_none());
    }
}
