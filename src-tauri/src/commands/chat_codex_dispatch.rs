use super::{SessionMeta, StreamOutcome};
use crate::commands::{ai_tools::ToolContext, codex_child_dispatch::{CodexChildDispatch, TOKEN_ENV}, dispatch::DispatchConfig};
use serde_json::{json, Value};
use tauri::ipc::Channel;
use tokio::sync::watch;

pub(super) fn prepare(
    cli: &str, user_text: &str, session: &SessionMeta, turn: &str, permission: Option<&str>,
    config: &mut Option<DispatchConfig>, channel: &Channel<Value>, abort: &watch::Receiver<bool>, app: &tauri::AppHandle,
) -> Result<Option<CodexChildDispatch>, String> {
    if cli != "codex" { return Ok(None); }
    let allowed = crate::commands::codex_child_dispatch::authorized_clis(user_text);
    if allowed.is_empty() { return Ok(None); }
    let context = ToolContext { project_id: session.project_id.clone(), data_dir: crate::storage_layout::root()?,
        execution_feature_id: session.feature_id.clone(), session_id: Some(session.id.clone()) };
    let bridge = CodexChildDispatch::start(context, turn, &allowed, permission, channel.clone(), abort.clone(), Some(app.clone()))?;
    let config = config.get_or_insert_with(crate::commands::dispatch::empty_config);
    config.env.insert(TOKEN_ENV.into(), bridge.token().into());
    config.codex_overrides.extend([bridge.codex_override(), "agents.enabled=false".into(), "features.multi_agent_v2=false".into(), "features.multi_agent=false".into()]);
    Ok(Some(bridge))
}

pub(super) fn dispatch_prompt(prompt: &str) -> String {
    format!("<nestcraft_dispatch>当前用户明确指定了真实 CLI。只用 nestcraft_dispatch 的 dispatch_cli 为本轮授权清单中每种 CLI 派发一次自包含任务，再用 wait_cli 查询真实终态。实际执行器只以宿主返回的 actualCli 为准。未启动、未派发或执行失败时如实汇报，不作替代。只回答用户请求的任务结果。</nestcraft_dispatch>\n\n{prompt}")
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
    let negated = ["不要", "不需要", "无需", "别列", "不用列", "do not", "don't"]
        .iter().any(|term| lower.contains(term));
    !negated && REQUEST.is_match(&lower)
}

pub(super) fn codex_user_prompt(user_text: &str, prepared_prompt: &str, sources: &[String]) -> Result<String, String> {
    let body = prepared_prompt;
    if !is_tool_inventory_question(user_text) {
        return Ok(format!("<nestcraft_conversation>回答当前用户任务。不要主动调用 list_mcp_resources、工具盘点或罗列工具；只有用户明确询问可用工具/技能时才进行对应核对。除非用户要求，不在答复中附加工具清单。</nestcraft_conversation>\n\n{body}"));
    }
    let guide = include_str!("codex_tool_inventory.txt").trim();
    let sources = serde_json::to_string(sources).map_err(|error| error.to_string())?;
    Ok(format!("<nestcraft_tool_inventory>仅因本轮用户明确询问工具/能力：{guide}\nNestCraft 本轮配置的 MCP 来源名（仅供核对）：{sources}</nestcraft_tool_inventory>\n\n{body}"))
}

pub(super) fn record_results(out: &mut StreamOutcome, turn: &str, rows: Vec<Value>, channel: &Channel<Value>) {
    if rows.is_empty() { return; }
    let mut summary = String::from("**NestCraft 执行记录**\n");
    for row in rows {
        let Some(id) = row["toolCallId"].as_str() else { continue; };
        let requested = row["requestedCli"].as_str().unwrap_or("未知 CLI");
        let status = row["status"].as_str().unwrap_or("unknown");
        let state = match status {
            "done" | "completed" => "已完成",
            "failed" if row["processStarted"] == true => "执行失败",
            "failed" | "launch_failed" => "启动失败",
            "stopped" => "已停止",
            "not_dispatched" => "未派发",
            _ => "状态未确认",
        };
        let result_text = row["output"].as_str().unwrap_or("").trim();
        let reported_output = result_text.chars().take(1000).collect::<String>();
        let label = match requested { "codex" => "Codex", "claude" => "Claude Code", "grok" => "Grok", other => other };
        summary.push_str(&format!("\n- **{label}** · {state}\n"));
        for line in reported_output.lines() { summary.push_str(&format!("  > {line}\n")); }
        let input = json!({"source":"nestcraft_dispatch", "cli":requested, "taskName":row["taskName"], "task":row["fullTask"]}).to_string();
        let output = row.to_string();
        let error = !matches!(status, "done" | "completed" | "stopped");
        out.push_tool_use(id.into(), "subagent".into(), input.clone());
        out.push_tool_result(id.into(), output.clone(), error, None);
        let _ = channel.send(json!({"type":"toolUse","toolId":id,"turnId":turn,"name":"subagent","inputJson":input}));
        let _ = channel.send(json!({"type":"toolResult","toolId":id,"turnId":turn,"content":output,"isError":error}));
    }
    // 始终交付宿主回执。用户无需从自由文本中判断某个 CLI 是否真正运行。
    out.push_host_summary(&summary);
    let _ = channel.send(json!({"type":"hostSummary", "turnId":turn, "content":summary}));
}

#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn cr131_tool_catalogue_is_provided_only_for_a_direct_question() {
        assert!(is_tool_inventory_question("看看你有哪些工具可以使用"));
        assert!(is_tool_inventory_question("列出当前的 MCP tools"));
        for text in ["选一个随机数，然后汇报", "帮我派发三个子代理", "不要列工具", "我用了 list 工具，得到结果", "核对工具调用结果", "告诉我工具执行到了哪一步"] {
            assert!(!is_tool_inventory_question(text), "{text}");
            assert!(!codex_user_prompt(text, text, &[]).unwrap().contains("在 NestCraft 中回答“有哪些工具"));
        }
        assert!(codex_user_prompt("实际有哪些工作台工具？", "prepared references", &[]).unwrap().contains("在 NestCraft 中回答“有哪些工具"));
        assert!(codex_user_prompt("选个数字", "引用内容 preserved", &[]).unwrap().ends_with("引用内容 preserved"));
    }
    #[test]
    fn cr131_receipts_keep_real_execution_and_failure_as_independent_facts() {
        let mut out = StreamOutcome::default();
        out.push_text("模型原有总结。");
        record_results(&mut out, "t", vec![
            json!({"toolCallId":"dispatch:t:codex","requestedCli":"codex","actualCli":"codex","processStarted":true,"agentId":"a","taskName":"检查","fullTask":"检查输出","status":"done","output":"4"}),
            json!({"toolCallId":"dispatch:t:claude","requestedCli":"claude","actualCli":null,"status":"launch_failed","output":"模型配置不可用"}),
            json!({"toolCallId":"dispatch:t:grok","requestedCli":"grok","actualCli":"grok","processStarted":true,"status":"failed","output":"上游失败"}),
        ], &Channel::new(|_| Ok(())));
        assert_eq!(out.tool_uses.len(), 3);
        assert_eq!(out.tool_results.len(), 3);
        assert!(!out.tool_results[0].2);
        assert!(out.tool_results[1].2 && out.tool_results[2].2);
        let failed: Value = serde_json::from_str(&out.tool_results[1].1).unwrap();
        assert!(failed["actualCli"].is_null());
        let started: Value = serde_json::from_str(&out.tool_results[2].1).unwrap();
        assert_eq!(started["actualCli"], "grok");
        assert_eq!(started["processStarted"], true);
        assert!(matches!(out.segments.last(), Some(super::super::TurnSegment::HostSummary(text)) if text.contains("Claude Code** · 启动失败") && text.contains("Grok** · 执行失败")));
        assert_eq!(out.assistant_text, "模型原有总结。");
    }
    #[test]
    fn cr131_unlaunched_target_is_never_presented_as_completed() {
        let mut out = StreamOutcome::default();
        record_results(&mut out, "t", vec![json!({"toolCallId":"dispatch:t:codex","requestedCli":"codex","status":"not_dispatched"})], &Channel::new(|_| Ok(())));
        assert!(out.tool_results[0].2);
        assert!(matches!(out.segments.last(), Some(super::super::TurnSegment::HostSummary(text)) if text.contains("未派发") && !text.contains("已完成")));
    }
}
