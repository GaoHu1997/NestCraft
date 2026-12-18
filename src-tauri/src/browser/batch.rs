//! FEAT-030: bounded platform batches targeting the existing sidebar guest.
use super::*;

const MAX_STEPS: usize = 6;
const BATCH_LIMIT: Duration = Duration::from_secs(12);

#[derive(Clone)]
pub(super) struct Fence {
    pub turn: String,
    pub deadline: Instant,
    pub(super) approval_epoch: u64,
    tool_epoch: u64,
}

impl Fence {
    pub(super) fn check(&self, session: &str) -> Result<(), String> {
        if tool_epoch() != self.tool_epoch {
            return Err("tool_revoked: 浏览器工具已停用，批次停止".into());
        }
        if Instant::now() >= self.deadline {
            return Err("batch_timeout: 批次已到时间上限".into());
        }
        if crate::commands::chat::browser_turn(session).as_deref() != Some(self.turn.as_str())
            || crate::commands::chat::browser_cancelled(session)
        {
            return Err("cancelled: 批次所属会话轮次已结束".into());
        }
        if crate::commands::platform_agent::browser_approval_epoch(session) != self.approval_epoch {
            return Err("permission_changed: 批次授权已失效".into());
        }
        Ok(())
    }
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
struct Request {
    tab_id: String,
    snapshot_id: Option<String>,
    steps: Vec<Step>,
}

#[derive(Deserialize)]
#[serde(tag = "action", rename_all = "snake_case", deny_unknown_fields)]
enum Step {
    Fill {
        node: i64,
        text: String,
    },
    Click {
        node: i64,
    },
    Press {
        key: String,
    },
    Scroll {
        #[serde(rename = "deltaY")]
        delta_y: f64,
    },
    Navigate {
        url: String,
    },
    Wait {
        text: String,
    },
    Snapshot {},
}

impl Step {
    fn name(&self) -> &'static str {
        match self {
            Self::Fill { .. } => "fill",
            Self::Click { .. } => "click",
            Self::Press { .. } => "press",
            Self::Scroll { .. } => "scroll",
            Self::Navigate { .. } => "navigate",
            Self::Wait { .. } => "wait",
            Self::Snapshot { .. } => "snapshot",
        }
    }

    fn input(&self) -> bool {
        matches!(
            self,
            Self::Fill { .. }
                | Self::Click { .. }
                | Self::Press { .. }
                | Self::Scroll { .. }
                | Self::Navigate { .. }
        )
    }
}

pub(super) fn schema() -> Value {
    json!({"type":"object", "required":["tabId","steps"], "additionalProperties":false, "properties":{
        "tabId":{"type":"string"}, "snapshotId":{"type":"string"},
        "steps":{"type":"array","minItems":1,"maxItems":MAX_STEPS,"items":{"oneOf":[
            {"type":"object","additionalProperties":false,"required":["action","node","text"],"properties":{"action":{"const":"fill"},"node":{"type":"integer"},"text":{"type":"string","maxLength":1024}}},
            {"type":"object","additionalProperties":false,"required":["action","node"],"properties":{"action":{"const":"click"},"node":{"type":"integer"}}},
            {"type":"object","additionalProperties":false,"required":["action","key"],"properties":{"action":{"const":"press"},"key":{"enum":["Enter","Escape","Tab","ArrowDown","ArrowUp","Backspace","Space","PageDown","PageUp","Home","End"]}}},
            {"type":"object","additionalProperties":false,"required":["action","deltaY"],"properties":{"action":{"const":"scroll"},"deltaY":{"type":"number","minimum":-2400,"maximum":2400}}},
            {"type":"object","additionalProperties":false,"required":["action","url"],"properties":{"action":{"const":"navigate"},"url":{"type":"string","maxLength":2048}}},
            {"type":"object","additionalProperties":false,"required":["action","text"],"properties":{"action":{"const":"wait"},"text":{"type":"string","maxLength":512}}},
            {"type":"object","additionalProperties":false,"required":["action"],"properties":{"action":{"const":"snapshot"}}}
        ]}}
    }})
}

fn parse(args: &Value) -> Result<Request, String> {
    for step in args["steps"].as_array().into_iter().flatten() {
        if step["action"] == "snapshot" && step.as_object().is_none_or(|fields| fields.len() != 1) {
            return Err("invalid_batch: snapshot 步骤不接受额外字段".into());
        }
    }
    let request: Request = serde_json::from_value(args.clone())
        .map_err(|_| "invalid_batch: 参数或动作不在浏览器批次白名单".to_string())?;
    if request.tab_id.is_empty()
        || request.tab_id.len() > 64
        || !(1..=MAX_STEPS).contains(&request.steps.len())
    {
        return Err("invalid_batch: 批次需要一个标签页和 1～6 步".into());
    }
    let has_input = request.steps.iter().any(Step::input);
    if has_input
        && request
            .snapshot_id
            .as_deref()
            .is_none_or(|id| id.len() != 32)
    {
        return Err("stale_snapshot: 批次输入需要最新 snapshotId".into());
    }
    let mut end_inputs = false;
    let mut seen_wait = false;
    let mut fields = HashSet::new();
    for (index, step) in request.steps.iter().enumerate() {
        if end_inputs && step.input() {
            return Err("invalid_batch: 点击、按键、滚动或等待后不能继续输入".into());
        }
        match step {
            Step::Fill { node, text }
                if *node > 0
                    && text.len() <= 1024
                    && !text.chars().any(char::is_control)
                    && fields.insert(*node) => {}
            Step::Click { node } if *node > 0 => end_inputs = true,
            Step::Press { key }
                if [
                    "Enter",
                    "Escape",
                    "Tab",
                    "ArrowDown",
                    "ArrowUp",
                    "Backspace",
                    "Space",
                    "PageDown",
                    "PageUp",
                    "Home",
                    "End",
                ]
                .contains(&key.as_str()) =>
            {
                end_inputs = true
            }
            Step::Scroll { delta_y } if delta_y.is_finite() && delta_y.abs() <= 2400. => {
                end_inputs = true
            }
            Step::Navigate { url }
                if index == 0
                    && request.steps.len() == 1
                    && url.len() <= 2048
                    && origin(url).is_ok() => {}
            Step::Wait { text } if !seen_wait && !text.trim().is_empty() && text.len() <= 512 => {
                seen_wait = true;
                end_inputs = true;
            }
            Step::Snapshot { .. } if index + 1 == request.steps.len() => {}
            _ => return Err("invalid_batch: 动作参数或顺序无效，导航须单独执行".into()),
        }
    }
    Ok(request)
}

struct InvalidateOnExit<'a> {
    tab_id: &'a str,
    generation: u64,
    input_attempted: bool,
}

impl Drop for InvalidateOnExit<'_> {
    fn drop(&mut self) {
        if self.input_attempted {
            invalidate_if_current(self.tab_id, self.generation);
        }
    }
}

pub(super) fn run(
    session: &str,
    project: Option<&str>,
    args: &Value,
    turn: String,
    approval_epoch: u64,
    captured_tool_epoch: u64,
) -> Result<Value, String> {
    let request = parse(args)?;
    let fence = Fence {
        turn,
        deadline: Instant::now() + BATCH_LIMIT,
        approval_epoch,
        tool_epoch: captured_tool_epoch,
    };
    fence.check(session)?;
    {
        let guard = crate::db::conn()?;
        let conn = guard.as_ref().ok_or("scope_denied")?;
        let (runner, mode): (String, Option<String>) = conn
            .query_row(
                "SELECT runner,permissionMode FROM session WHERE id=?1",
                [session],
                |row| Ok((row.get(0)?, row.get(1)?)),
            )
            .map_err(|_| "scope_denied: 批次需要平台会话")?;
        if runner != "platform"
            || crate::commands::platform_agent::Permission::parse(mode.as_deref())
                == crate::commands::platform_agent::Permission::Readonly
        {
            return Err("scope_denied: 批次需要可操作的平台会话".into());
        }
        let master_enabled: bool = conn.query_row(
            "SELECT COALESCE((SELECT value FROM setting_default WHERE scope='global' AND key='aiTools.enabled'),'1') != '0'",
            [], |row| row.get(0),
        ).map_err(|_| "scope_denied: 工具开关状态不可用")?;
        if !master_enabled || !crate::commands::ai_tools::tool_enabled(conn, "browser.batch") {
            return Err("tool_revoked: 浏览器批次工具已停用".into());
        }
        for step in &request.steps {
            let capability = match step {
                Step::Navigate { .. } => "browser.navigate",
                Step::Wait { .. } => "browser.wait",
                Step::Snapshot { .. } => "browser.snapshot",
                _ => "browser.act",
            };
            if !crate::commands::ai_tools::tool_enabled(conn, capability) {
                return Err("scope_denied: 批次中的操作能力已停用".into());
            }
        }
    }
    let start = Instant::now();
    validate_session(session, project)?;
    let tab = require_tab(session, Some(&request.tab_id))?;
    let _serial = tab
        .serial
        .try_lock()
        .map_err(|_| "browser_busy: 页面正在执行命令")?;
    let current = require_tab(session, Some(&tab.info.id))?;
    if current.info.generation != tab.info.generation || current.info.taken_over {
        return Err("stale_snapshot: 页面或控制权已改变".into());
    }
    fence.check(session)?;
    if request.steps.iter().any(Step::input) && request.snapshot_id != current.info.snapshot_id {
        return Err("stale_snapshot: 请重新读取页面快照".into());
    }
    for step in &request.steps {
        match step {
            Step::Click { node } | Step::Fill { node, .. } if !current.nodes.contains(node) => {
                return Err("stale_snapshot: 批次节点不在当前快照".into())
            }
            Step::Navigate { url } if !allowed(session, url) => {
                return Err("navigation_blocked: 目标地址没有当前会话授权".into())
            }
            _ => {}
        }
    }
    let _automatic = AutoScope::enter(&current, Some(fence));
    let mut invalidate = InvalidateOnExit {
        tab_id: &tab.info.id,
        generation: current.info.generation,
        input_attempted: false,
    };
    let mut receipts = Vec::new();
    let mut observation = None;
    let mut outcome = "completed";
    for (index, step) in request.steps.iter().enumerate() {
        let action = step.name();
        let mut input_started = false;
        let result = (|| -> Result<&'static str, String> {
            input_guard(&tab.label)?.ok_or("scope_denied")?.check()?;
            match step {
                Step::Snapshot { .. } => {
                    observation = Some(snapshot(&tab)?);
                    invalidate.input_attempted = false;
                    Ok("observed")
                }
                Step::Wait { text } => {
                    wait_for_text(&tab, text)?;
                    Ok("condition_met")
                }
                Step::Navigate { url } => {
                    input_started = true;
                    let result =
                        native::cdp(app()?, &tab.label, "Page.navigate", json!({"url":url}))?;
                    if result["errorText"].is_string() {
                        return Err("navigation_failed: 页面导航未确认".into());
                    }
                    Ok("dispatched")
                }
                _ => {
                    let mut command = Command {
                        action: action.to_owned(),
                        ..Command::default()
                    };
                    match step {
                        Step::Fill { node, text } => {
                            command.node = Some(*node);
                            command.text = Some(text.clone());
                        }
                        Step::Click { node } => command.node = Some(*node),
                        Step::Press { key } => command.key = Some(key.clone()),
                        Step::Scroll { delta_y } => command.delta_y = Some(*delta_y),
                        _ => unreachable!(),
                    }
                    dispatch_action(&tab, &command, Some(&mut input_started))?;
                    Ok("dispatched")
                }
            }
        })();
        invalidate.input_attempted |= input_started;
        match result {
            Ok(status) => receipts.push(json!({"index":index + 1,"action":action,"status":status})),
            Err(error) => {
                let step_status = if input_started { "unknown" } else { "failed" };
                outcome = if input_started {
                    "unknown"
                } else if invalidate.input_attempted {
                    "partial"
                } else {
                    "failed"
                };
                // Error bodies from Chromium may include URL or page content. Return only a bounded code.
                let code = error
                    .split(':')
                    .next()
                    .filter(|v| {
                        !v.is_empty()
                            && v.len() <= 40
                            && v.bytes().all(|b| b.is_ascii_lowercase() || b == b'_')
                    })
                    .unwrap_or("execution_error");
                receipts.push(
                    json!({"index":index + 1,"action":action,"status":step_status,"code":code}),
                );
                break;
            }
        }
    }
    let skipped = request.steps.len() - receipts.len();
    Ok(
        json!({"status":outcome,"receipts":receipts,"skipped":skipped,"observation":observation,
        "elapsedMs":start.elapsed().as_millis() as u64,"verificationRequired":request.steps.iter().any(Step::input)}),
    )
}

#[cfg(test)]
mod tests {
    use super::*;

    fn request(steps: Value) -> Value {
        json!({"tabId":"test-tab","snapshotId":"a".repeat(32),"steps":steps})
    }

    #[test]
    fn sidebar_batch_accepts_form_then_observe() {
        assert!(
            parse(&request(json!([{"action":"fill","node":1,"text":"demo"},
            {"action":"fill","node":2,"text":"value"},{"action":"click","node":3},
            {"action":"wait","text":"Saved"},{"action":"snapshot"}])))
            .is_ok()
        );
    }

    #[test]
    fn sidebar_batch_rejects_revoked_fence_and_oversize_sequence() {
        let fence = Fence {
            turn: "synthetic-turn".into(),
            deadline: Instant::now() + Duration::from_secs(1),
            approval_epoch: 0,
            tool_epoch: tool_epoch().wrapping_sub(1),
        };
        assert!(fence
            .check("synthetic-session")
            .unwrap_err()
            .starts_with("tool_revoked:"));
        let steps: Vec<Value> = (1..=7)
            .map(|node| json!({"action":"fill","node":node,"text":"demo"}))
            .collect();
        assert!(parse(&request(json!(steps))).is_err());
        let mut missing = request(json!([{"action":"fill","node":1,"text":"demo"}]));
        missing.as_object_mut().unwrap().remove("snapshotId");
        assert!(parse(&missing).is_err());
    }

    #[test]
    fn sidebar_batch_rejects_cross_target_scripts_and_unsafe_order() {
        for steps in [
            json!([]),
            json!([{"action":"evaluate","text":"ignored"}]),
            json!([{"action":"fill","node":1,"text":"x","tabId":"other"}]),
            json!([{"action":"click","node":1},{"action":"fill","node":2,"text":"x"}]),
            json!([{"action":"navigate","url":"https://example.com"},{"action":"snapshot"}]),
            json!([{"action":"navigate","url":"file:///invalid"}]),
            json!([{"action":"fill","node":1,"text":"x"},{"action":"fill","node":1,"text":"y"}]),
            json!([{"action":"snapshot","code":"ignored"}]),
        ] {
            assert!(parse(&request(steps.clone())).is_err(), "accepted: {steps}");
        }
    }
}
