//! CR-136：真实规划模型生成可编辑编排草稿。规划阶段只发送项目元数据、
//! CLI/模型能力与源码路径摘要，不发送源码正文；失败时不回退为规则草稿。
use super::{scope, store, types::*};
use crate::commands::knowledge::compile::http::{HttpModel, Protocol};
use crate::commands::knowledge::compile::{Completion, Model};
use crate::commands::{model_route, providers};
use rusqlite::{params, Connection};
use serde_json::{json, Value};
use std::collections::{BTreeMap, BTreeSet};
use std::sync::atomic::AtomicBool;

const MAX_OUTPUT_TOKENS: usize = 8192;

fn text(value: &Value, key: &str) -> String {
    value
        .get(key)
        .and_then(Value::as_str)
        .unwrap_or("")
        .trim()
        .to_string()
}

fn key_list(value: &Value, key: &str) -> Vec<String> {
    value
        .get(key)
        .and_then(Value::as_array)
        .map(|rows| {
            rows.iter()
                .filter_map(Value::as_str)
                .map(str::trim)
                .filter(|item| !item.is_empty())
                .map(str::to_string)
                .collect()
        })
        .unwrap_or_default()
}

fn sanitize_key(raw: &str, ordinal: usize) -> String {
    let mut out = String::new();
    for ch in raw.chars() {
        if ch.is_ascii_alphanumeric() || ch == '-' || ch == '_' {
            out.push(ch.to_ascii_lowercase());
        } else if !out.ends_with('-') {
            out.push('-');
        }
        if out.len() >= 40 {
            break;
        }
    }
    let trimmed = out.trim_matches('-');
    if trimmed.is_empty() {
        format!("node-{ordinal}")
    } else {
        trimmed.to_string()
    }
}

fn permission(raw: &str, reverse: bool) -> Result<String, String> {
    let lower = raw.trim().to_ascii_lowercase();
    let mapped = match lower.as_str() {
        "" | "plan" | "read" | "readonly" | "read-only" | "只读" | "调研" => "plan",
        "default" | "workspace" | "write" | "edit" | "工作区写入" => "default",
        "agent" | "代理" => "agent",
        "auto" | "自动审核" => "auto",
        "full" | "完全访问" => "full",
        _ => return Err(format!("AI 返回了不支持的权限挡位：{raw}")),
    };
    if reverse && mapped != "plan" {
        return Ok("plan".into());
    }
    if mapped == "full" {
        return Err("AI_PLAN_PERMISSION：编排草稿不允许使用完全访问权限".into());
    }
    Ok(mapped.into())
}

fn extract_json(raw: &str) -> Result<Value, String> {
    let start = raw
        .find('{')
        .ok_or("AI_PLAN_INVALID：规划结果没有 JSON 对象")?;
    let end = raw
        .rfind('}')
        .ok_or("AI_PLAN_INVALID：规划结果 JSON 未闭合")?;
    if end <= start {
        return Err("AI_PLAN_INVALID：规划结果 JSON 范围无效".into());
    }
    serde_json::from_str(&raw[start..=end])
        .map_err(|error| format!("AI_PLAN_INVALID：规划结果不是合法 JSON：{error}"))
}

fn directory_summary(scope: &SourceScope) -> Value {
    let mut groups: BTreeMap<String, Vec<String>> = BTreeMap::new();
    for file in &scope.files {
        let parts = file.path.split('/').collect::<Vec<_>>();
        let group = if parts.len() > 2 {
            format!("{}/{}", parts[0], parts[1])
        } else if parts.len() == 2 {
            parts[0].to_string()
        } else {
            ".".into()
        };
        groups.entry(group).or_default().push(file.path.clone());
    }
    let mut rows = groups
        .into_iter()
        .map(|(path, files)| {
            json!({
                "path": path,
                "files": files.len(),
                "samples": files.into_iter().take(5).collect::<Vec<_>>()
            })
        })
        .collect::<Vec<_>>();
    rows.sort_by(|a, b| {
        b["files"]
            .as_u64()
            .unwrap_or(0)
            .cmp(&a["files"].as_u64().unwrap_or(0))
    });
    rows.truncate(48);
    json!({
        "fileCount": scope.file_count,
        "totalBytes": scope.total_bytes,
        "truncated": scope.truncated,
        "excludedDirs": scope.excluded_dirs,
        "directories": rows,
        "samplePaths": scope.paths.iter().take(40).collect::<Vec<_>>()
    })
}

fn endpoint_url(base: &str, suffix: &str) -> String {
    let base = base.trim_end_matches('/');
    if base.ends_with(suffix) {
        base.to_string()
    } else if base.ends_with("/v1") {
        format!("{base}{suffix}")
    } else {
        format!("{base}/v1{suffix}")
    }
}

fn http_model(
    app: &tauri::AppHandle,
    conn: &Connection,
    input: &AiDraftInput,
) -> Result<(HttpModel, usize), String> {
    let providers = providers::load_providers_inner(conn)?;
    let route = model_route::resolve_for_protocol(
        &providers,
        &input.provider_id,
        &input.protocol,
        &input.model_id,
        None,
    )?;
    let provider = providers
        .iter()
        .find(|provider| provider.id == input.provider_id)
        .ok_or("AI_PLAN_ROUTE：供应商不存在")?;
    let secret_ref: String = conn
        .query_row(
            "SELECT secretRef FROM provider_key WHERE id=?1 AND providerId=?2",
            params![route.key.id, input.provider_id],
            |row| row.get(0),
        )
        .map_err(|_| "AI_PLAN_SECRET：密钥引用不可用")?;
    let secret = providers::secrets_read(app)?
        .remove(&secret_ref)
        .filter(|value| !value.trim().is_empty())
        .ok_or("AI_PLAN_SECRET：供应商密钥不可用")?;
    let protocol = if input.protocol == "anthropic" {
        Protocol::Anthropic
    } else if route.key.protocol == "Responses"
        || (route.key.protocol.is_empty() && provider.api_mode == "Responses")
    {
        Protocol::Responses
    } else {
        Protocol::Chat
    };
    let suffix = match protocol {
        Protocol::Anthropic => "/messages",
        Protocol::Responses => "/responses",
        Protocol::Chat => "/chat/completions",
    };
    let url = endpoint_url(&route.endpoint.base_url, suffix);
    let parsed = tauri::Url::parse(&url).map_err(|_| "AI_PLAN_ROUTE：端点地址无效")?;
    if !parsed.username().is_empty() || parsed.password().is_some() || parsed.fragment().is_some() {
        return Err("AI_PLAN_ROUTE：端点地址不能包含凭据或片段".into());
    }
    let headers: BTreeMap<String, String> = provider
        .headers_json
        .as_deref()
        .map(|raw| serde_json::from_str(raw).map_err(|_| "AI_PLAN_HEADER：供应商请求头无效".to_string()))
        .transpose()?
        .unwrap_or_default();
    let max_tokens = provider
        .models
        .iter()
        .find(|model| model.model_id == input.model_id)
        .and_then(|model| model.max_tokens)
        .and_then(|value| usize::try_from(value).ok())
        .unwrap_or(MAX_OUTPUT_TOKENS)
        .clamp(1200, 16_384)
        .min(MAX_OUTPUT_TOKENS);
    Ok((
        HttpModel::new(
            url,
            input.model_id.clone(),
            secret,
            protocol,
            headers.into_iter().collect(),
        )?,
        max_tokens,
    ))
}

fn available_capabilities(
    conn: &Connection,
    providers: &[crate::models::Provider],
) -> Result<Value, String> {
    let mut statement = conn
        .prepare("SELECT id FROM cli_sdk WHERE enabled=1 AND installState='installed' ORDER BY id")
        .map_err(|error| error.to_string())?;
    let clis = statement
        .query_map([], |row| row.get::<_, String>(0))
        .map_err(|error| error.to_string())?
        .collect::<Result<Vec<_>, _>>()
        .map_err(|error| error.to_string())?;
    let mut rows = vec![];
    for cli in &clis {
        let protocol = model_route::cli_protocol(cli)?;
        for provider in providers.iter().filter(|provider| !provider.disabled) {
            for model in provider
                .models
                .iter()
                .filter(|model| model.text && !model.image_gen)
            {
                if model_route::resolve_for_cli(providers, &provider.id, cli, &model.model_id).is_ok() {
                    rows.push(json!({
                        "cli": cli,
                        "providerId": provider.id,
                        "model": model.model_id,
                        "displayName": model.display_name,
                        "protocol": protocol,
                        "effort": model.default_effort,
                        "executionEfforts": model.efforts.keys().filter(|effort| super::runtime::supports_native_effort(cli, effort)).collect::<Vec<_>>(),
                        "reviewEligible": matches!(cli.as_str(), "claude" | "codex")
                    }));
                }
            }
        }
    }
    rows.sort_by(|a, b| {
        format!(
            "{}{}{}",
            a["cli"].as_str().unwrap_or(""),
            a["providerId"].as_str().unwrap_or(""),
            a["model"].as_str().unwrap_or("")
        )
        .cmp(&format!(
            "{}{}{}",
            b["cli"].as_str().unwrap_or(""),
            b["providerId"].as_str().unwrap_or(""),
            b["model"].as_str().unwrap_or("")
        ))
    });
    rows.truncate(64);
    Ok(json!({"clis": clis, "routes": rows}))
}

fn validate_target(
    candidate: &Value,
    capabilities: &[Value],
    review: bool,
) -> Result<(), String> {
    let cli = text(candidate, "cli");
    let provider = text(candidate, "providerId");
    let model = text(candidate, "model");
    if cli.is_empty() || provider.is_empty() || model.is_empty() {
        return Err("AI_PLAN_ROUTE：执行节点缺少 CLI、供应商或模型".into());
    }
    if review && !matches!(cli.as_str(), "claude" | "codex") {
        return Err(format!(
            "AI_PLAN_REVIEW_ROUTE：评审节点只能使用 Claude 或 Codex，收到 {cli}"
        ));
    }
    let found = capabilities.iter().any(|row| {
        row["cli"].as_str() == Some(&cli)
            && row["providerId"].as_str() == Some(&provider)
            && row["model"].as_str() == Some(&model)
            && (!review || row["reviewEligible"].as_bool() == Some(true))
    });
    if !found {
        return Err(format!(
            "AI_PLAN_ROUTE：{cli} / {provider} / {model} 不在当前可用能力清单"
        ));
    }
    Ok(())
}

fn candidate_default_effort(capabilities: &[Value], target: &Value) -> String {
    capabilities
        .iter()
        .find(|row| {
            row["cli"] == target["cli"]
                && row["providerId"] == target["providerId"]
                && row["model"] == target["model"]
        })
        .and_then(|row| row["effort"].as_str())
        .unwrap_or("")
        .to_string()
}

fn candidate_execution_effort(capabilities: &[Value], target: &Value) -> Result<String, String> {
    let row = capabilities.iter().find(|row| row["cli"] == target["cli"] && row["providerId"] == target["providerId"] && row["model"] == target["model"]);
    let supports = |level: &str| row.and_then(|row| row["executionEfforts"].as_array())
        .is_some_and(|levels| levels.iter().any(|allowed| allowed.as_str() == Some(level)));
    if let Some(effort) = target.get("effort") {
        return match effort.as_str() {
            Some(level) if level.is_empty() || supports(level) => Ok(level.into()),
            _ => Err("AI_PLAN_ROUTE：编排草稿使用了当前 CLI 或模型不支持的思考等级".into()),
        };
    }
    let default = candidate_default_effort(capabilities, target);
    Ok(if supports(&default) { default } else { String::new() })
}

/// 纯转换：把模型 JSON 转为宿主可校验的流程定义。无网络，可单测。
pub fn build_definition(
    plan: &Value,
    direction: &str,
    capabilities: &[Value],
    max_nodes: usize,
) -> Result<(FlowDefinition, String), String> {
    let reverse = direction == "reverse";
    let raw_nodes = plan
        .get("nodes")
        .and_then(Value::as_array)
        .ok_or("AI_PLAN_INVALID：缺少 nodes 数组")?;
    if raw_nodes.is_empty() || raw_nodes.len() > max_nodes.clamp(1, 12) {
        return Err(format!(
            "AI_PLAN_INVALID：节点数须为 1～{}，收到 {}",
            max_nodes.clamp(1, 12),
            raw_nodes.len()
        ));
    }
    let mut raw_keys = BTreeSet::new();
    let mut mapped_keys = BTreeMap::new();
    for (index, raw) in raw_nodes.iter().enumerate() {
        let raw_key = text(raw, "key");
        if raw_key.is_empty() || !raw_keys.insert(raw_key.clone()) {
            return Err("AI_PLAN_INVALID：节点 key 为空或重复".into());
        }
        let mapped = sanitize_key(&raw_key, index + 1);
        if ["start", "end"].contains(&mapped.as_str()) || mapped_keys.values().any(|value| value == &mapped) {
            return Err(format!("AI_PLAN_INVALID：节点 key「{raw_key}」与保留标识冲突"));
        }
        mapped_keys.insert(raw_key, mapped);
    }
    let mut nodes = vec![FlowNode {
        id: "start".into(),
        kind: "start".into(),
        title: if reverse { "源码范围与证据冻结" } else { "需求快照冻结" }.into(),
        x: 120.,
        y: 20.,
        config: json!({
            "trigger":"manual","catchUp":"skip","overlap":"skip","queueLimit":1,
            "maxRunMinutes":120,"parallelism":2
        }),
    }];
    let mut edges = vec![];
    let mut node_targets = BTreeMap::new();
    for (index, raw) in raw_nodes.iter().enumerate() {
        let kind = text(raw, "kind");
        if !matches!(kind.as_str(), "exec" | "review") {
            return Err(format!(
                "AI_PLAN_INVALID：节点「{}」类型只能是 exec 或 review",
                text(raw, "title")
            ));
        }
        let title = text(raw, "title");
        if title.is_empty() || title.chars().count() > 100 {
            return Err("AI_PLAN_INVALID：节点标题须为 1～100 字".into());
        }
        let prompt = text(raw, "prompt");
        if prompt.is_empty() || prompt.chars().count() > 16_000 {
            return Err(format!("AI_PLAN_INVALID：节点「{title}」提示词为空或超过 16000 字"));
        }
        validate_target(raw, capabilities, kind == "review")?;
        let id = mapped_keys
            .get(&text(raw, "key"))
            .cloned()
            .ok_or("AI_PLAN_INVALID：节点 key 映射失败")?;
        let rationale = text(raw, "rationale");
        let config = if kind == "exec" {
            json!({
                "cli": text(raw, "cli"),
                "providerId": text(raw, "providerId"),
                "model": text(raw, "model"),
                "effort": candidate_execution_effort(capabilities, raw)?,
                "permission": permission(&text(raw, "permission"), reverse)?,
                "prompt": prompt,
                "rationale": rationale,
                "timeoutSec": 1800,
                "retries": 0,
                "inputFiles": []
            })
        } else {
            let role = text(raw, "role");
            let first_role = if role.is_empty() { prompt.clone() } else { role };
            let second_role = format!("从风险、完整性与证据覆盖角度复核：{prompt}");
            let second_role = second_role.chars().take(16_000).collect::<String>();
            json!({
                "members": [
                    {"id":uuid::Uuid::new_v4().to_string(),"cli":text(raw,"cli"),"providerId":text(raw,"providerId"),"model":text(raw,"model"),"effort":candidate_default_effort(capabilities, raw),"role":first_role},
                    {"id":uuid::Uuid::new_v4().to_string(),"cli":text(raw,"cli"),"providerId":text(raw,"providerId"),"model":text(raw,"model"),"effort":candidate_default_effort(capabilities, raw),"role":second_role}
                ],
                "rounds":1,
                "rule":"all_pass",
                "timeoutSec":300,
                "inputFiles":[],
                "rationale": rationale
            })
        };
        let depends = key_list(raw, "depends")
            .into_iter()
            .collect::<BTreeSet<_>>()
            .into_iter()
            .collect::<Vec<_>>();
        nodes.push(FlowNode {
            id: id.clone(),
            kind: kind.clone(),
            title,
            x: 120. + (index % 2) as f64 * 230.,
            y: 150. + index as f64 * 135.,
            config,
        });
        node_targets.insert(text(raw, "key"), (id, depends));
    }
    for (raw_key, (id, depends)) in &node_targets {
        if depends.is_empty() {
            edges.push(FlowEdge {
                id: format!("e-start-{id}"),
                from: "start".into(),
                to: id.clone(),
                condition: None,
            });
        }
        for dependency in depends {
            let Some((from, _)) = node_targets.get(dependency) else {
                return Err(format!(
                    "AI_PLAN_INVALID：节点「{raw_key}」前置「{dependency}」不存在"
                ));
            };
            if from == id {
                return Err("AI_PLAN_INVALID：节点不能依赖自身".into());
            }
            edges.push(FlowEdge {
                id: format!("e-{from}-{id}"),
                from: from.clone(),
                to: id.clone(),
                condition: None,
            });
        }
    }
    let sinks = node_targets
        .values()
        .map(|(id, _)| id.clone())
        .filter(|id| !edges.iter().any(|edge| edge.from == *id))
        .collect::<Vec<_>>();
    if sinks.is_empty() {
        return Err("AI_PLAN_INVALID：没有可连接到结束节点的末端节点".into());
    }
    nodes.push(FlowNode {
        id: "end".into(),
        kind: "end".into(),
        title: if reverse { "人工确认接入" } else { "完成" }.into(),
        x: 120.,
        y: 150. + (raw_nodes.len() + 1) as f64 * 135.,
        config: json!({"status": if reverse {"waiting_human"} else {"succeeded"}}),
    });
    for sink in sinks {
        edges.push(FlowEdge {
            id: format!("e-{sink}-end"),
            from: sink,
            to: "end".into(),
            condition: None,
        });
    }
    let summary = text(plan, "summary");
    let definition = FlowDefinition {
        schema_version: 1,
        direction: direction.into(),
        origin: "ai".into(),
        nodes,
        edges,
    };
    let issues = super::flow::validate(&definition);
    if !issues.is_empty() {
        return Err(format!(
            "AI_PLAN_INVALID：生成的流程未通过校验：{}",
            serde_json::to_string(&issues).unwrap_or_default()
        ));
    }
    Ok((
        definition,
        if summary.is_empty() {
            format!("AI 生成 {} 个执行节点", raw_nodes.len())
        } else {
            summary
        },
    ))
}

pub fn draft(app: &tauri::AppHandle, input: &AiDraftInput) -> Result<AiDraftResult, String> {
    let started = crate::models::now_ms();
    if !matches!(input.direction.as_str(), "forward" | "reverse") {
        return Err("编排方向必须是 forward 或 reverse".into());
    }
    if input.objective.chars().count() > 4000 {
        return Err("编排目标不能超过 4000 字".into());
    }
    let max_nodes = input.max_nodes.unwrap_or(9).clamp(1, 12) as usize;
    let (root, project_name, project_kind, scope) = super::with_conn(|conn| {
        let root = store::project(conn, &input.project_id, None)?;
        let (name, kind): (String, String) = conn
            .query_row(
                "SELECT name,type FROM project WHERE id=?1",
                [&input.project_id],
                |row| Ok((row.get(0)?, row.get(1)?)),
            )
            .map_err(|error| error.to_string())?;
        let scope = scope::inventory(&root, &input.direction, input.direction == "reverse")?;
        Ok((root, name, kind, scope))
    })?;
    let _ = root;
    let (providers, capabilities) = super::with_conn(|conn| {
        let providers = providers::load_providers_inner(conn)?;
        let capabilities = available_capabilities(conn, &providers)?;
        Ok((providers, capabilities))
    })?;
    let routes = capabilities["routes"]
        .as_array()
        .cloned()
        .unwrap_or_default();
    if routes.is_empty() {
        return Err("AI_PLAN_UNAVAILABLE：没有已安装、已启用且模型路由可用的 CLI".into());
    }
    let available_for_planner = providers.iter().any(|provider| {
        provider.id == input.provider_id
            && provider.models.iter().any(|model| model.model_id == input.model_id)
    });
    if !available_for_planner {
        return Err("AI_PLAN_ROUTE：规划模型不在当前供应商配置中".into());
    }
    let (mut model, output_tokens) = super::with_conn(|conn| http_model(app, conn, input))?;
    let instruction = if input.direction == "reverse" {
        r#"你是源码逆向编排规划器。只输出一个 JSON 对象，不要 Markdown、解释或代码围栏。
目标是把只读源码调研拆成可编辑的 CLI 执行节点。只能使用输入 capabilities.routes 中完全匹配的 cli/providerId/model。
节点类型只能是 exec（CLI 执行）或 review（双人交叉评审，仅 claude/codex）。
逆向所有 exec 必须使用 plan 只读权限；不得生成 full/agent/default 权限。不得生成定时触发。
至少一个 review 节点；并行分析节点可共享同一 depends 表示并行，随后用合并节点收敛。
JSON 结构：
{"summary":"一句话说明","nodes":[{"key":"唯一小写标识","kind":"exec|review","title":"节点标题","cli":"codex","providerId":"供应商id","model":"模型id","effort":"空或能力清单 executionEfforts 中的档位","permission":"plan","prompt":"可直接执行的完整提示词","rationale":"选择该 CLI/模型与拆分的理由","depends":["上游key"],"role":"review 节点可选角色"}]}
规则：1..=maxNodes 个节点；depends 只能引用本数组中的 key；不要引用 start/end；不要编造文件路径；在提示词中保留“只读、不修改文件、保留证据路径与未知项”的要求。
只根据路径摘要和目录分布拆业务域，不按文件数量拆节点。"# 
    } else {
        r#"你是正向开发编排规划器。只输出一个 JSON 对象，不要 Markdown、解释或代码围栏。
目标是把已确认需求拆成可编辑的 CLI 执行节点，必须包含实现、验证、文档同步和交叉评审。
只能使用输入 capabilities.routes 中完全匹配的 cli/providerId/model。节点类型只能是 exec 或 review（claude/codex）。
不得使用 full 权限；默认 plan 或 default。不得生成定时触发。
JSON 结构：
{"summary":"一句话说明","nodes":[{"key":"唯一小写标识","kind":"exec|review","title":"节点标题","cli":"codex","providerId":"供应商id","model":"模型id","effort":"空或能力清单 executionEfforts 中的档位","permission":"plan|default","prompt":"可直接执行的完整提示词","rationale":"选择理由","depends":["上游key"],"role":"review 节点可选角色"}]}
规则：1..=maxNodes 个节点；depends 只能引用本数组中的 key；不要引用 start/end；不要编造需求事实；验证失败不得写成通过。"#
    };
    let data = json!({
        "project": {"name": project_name, "kind": project_kind},
        "direction": input.direction,
        "objective": input.objective,
        "maxNodes": max_nodes,
        "capabilities": capabilities,
        "sourceScope": directory_summary(&scope),
        "boundary": "规划阶段只提供路径摘要，不提供源码正文；不得声称已读取文件内容"
    })
    .to_string();
    let cancel = AtomicBool::new(false);
    let Completion { text: response, .. } =
        model.complete("orchestration-plan", instruction, &data, output_tokens, &cancel)?;
    let plan = extract_json(&response)?;
    let (definition, summary) =
        build_definition(&plan, &input.direction, &routes, max_nodes)?;
    Ok(AiDraftResult {
        definition,
        summary,
        provider_id: input.provider_id.clone(),
        model_id: input.model_id.clone(),
        elapsed_ms: crate::models::now_ms().saturating_sub(started),
        source_scope: scope,
    })
}

#[cfg(test)]
mod tests {
    use super::*;

    fn caps() -> Vec<Value> {
        vec![json!({
            "cli":"codex","providerId":"p","model":"m","displayName":"m",
            "protocol":"openai","reviewEligible":true,"effort":""
        })]
    }

    #[test]
    fn ai_plan_becomes_editable_reverse_draft_without_running() {
        let plan = json!({
            "summary":"两路只读调研后合并评审",
            "nodes":[
                {"key":"map","kind":"exec","title":"模块地图","cli":"codex","providerId":"p","model":"m","permission":"plan","prompt":"只读调研，不修改文件，保留路径与未知项。","rationale":"先建立目录地图","depends":[]},
                {"key":"space","kind":"exec","title":"空间分片","cli":"codex","providerId":"p","model":"m","permission":"plan","prompt":"只读调研空间相关目录，不修改文件，保留证据路径。","rationale":"按业务域拆分","depends":["map"]},
                {"key":"task","kind":"exec","title":"任务分片","cli":"codex","providerId":"p","model":"m","permission":"plan","prompt":"只读调研任务相关目录，不修改文件，保留证据路径。","rationale":"并行处理另一业务域","depends":["map"]},
                {"key":"merge","kind":"exec","title":"合并候选","cli":"codex","providerId":"p","model":"m","permission":"plan","prompt":"合并两路证据，保留冲突与未知项，不修改文件。","rationale":"收敛并行结果","depends":["space","task"]},
                {"key":"review","kind":"review","title":"证据评审","cli":"codex","providerId":"p","model":"m","permission":"plan","prompt":"评审证据覆盖、冲突与未知项。","rationale":"交叉校验","depends":["merge"]}
            ]
        });
        let (definition, _) = build_definition(&plan, "reverse", &caps(), 9).unwrap();
        assert_eq!(definition.direction, "reverse");
        assert_eq!(definition.origin, "ai");
        assert_eq!(definition.nodes.len(), 7);
        assert_eq!(definition.nodes[0].config["trigger"], "manual");
        assert_eq!(definition.nodes.last().unwrap().config["status"], "waiting_human");
        assert!(definition.nodes.iter().filter(|node| node.kind == "exec").all(|node| node.config["permission"] == "plan"));
        assert!(super::super::flow::validate(&definition).is_empty());
    }

    #[test]
    fn reverse_ai_cannot_escape_to_write_permission_or_unknown_route() {
        let plan = json!({"nodes":[{"key":"a","kind":"exec","title":"A","cli":"codex","providerId":"p","model":"m","permission":"full","prompt":"x","depends":[]}]});
        let (definition, _) = build_definition(&plan, "reverse", &caps(), 5).unwrap();
        assert_eq!(definition.nodes[1].config["permission"], "plan");
        let bad = json!({"nodes":[{"key":"a","kind":"exec","title":"A","cli":"claude","providerId":"p","model":"m","prompt":"x","depends":[]}]});
        assert!(build_definition(&bad, "forward", &caps(), 5).is_err());
    }
}
