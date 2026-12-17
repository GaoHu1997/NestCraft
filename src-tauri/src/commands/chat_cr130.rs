use super::validate_permission;
use crate::models::ModelCandidate;
use rusqlite::{Connection, OptionalExtension};

const LAST_MODEL: &str = "chat.lastModel";
const MODEL_EFFORTS: &str = "chat.modelEfforts.v1";
const INVALID_PLATFORM: &str = "platform:invalid";
const INVALID_CLI: &str = "";

#[derive(Clone, Debug, PartialEq, Eq, serde::Serialize, serde::Deserialize)]
#[serde(rename_all = "camelCase")]
pub(super) struct ModelChoice {
    pub provider_id: String,
    pub model_id: String,
    #[serde(default)]
    pub effort: Option<String>,
}

#[derive(Default, serde::Serialize, serde::Deserialize)]
#[serde(rename_all = "camelCase")]
struct ModelEffortMemory {
    version: u32,
    entries: Vec<ModelChoice>,
}

/// 仅路由组的协议后缀属于派发细节。普通供应商的真实模型名不可改写。
fn stable_model_id<'a>(provider_id: &str, model_id: &'a str) -> &'a str {
    if provider_id == "__route_groups__" {
        model_id
            .strip_suffix("::openai")
            .or_else(|| model_id.strip_suffix("::anthropic"))
            .unwrap_or(model_id)
    } else {
        model_id
    }
}

pub(super) fn same_model(left: &ModelChoice, right: &ModelChoice) -> bool {
    left.provider_id == right.provider_id
        && stable_model_id(&left.provider_id, &left.model_id)
            == stable_model_id(&right.provider_id, &right.model_id)
}

fn effort_memory(conn: &Connection) -> Result<ModelEffortMemory, String> {
    let Some(raw) = setting(conn, MODEL_EFFORTS)? else {
        return Ok(ModelEffortMemory {
            version: 1,
            entries: Vec::new(),
        });
    };
    let memory: ModelEffortMemory =
        serde_json::from_str(&raw).map_err(|_| "模型思考记忆格式无效，选择未保存".to_string())?;
    if memory.version != 1 || memory.entries.len() > 2048 {
        return Err("模型思考记忆版本或数量无效，选择未保存".into());
    }
    Ok(memory)
}

/// 查询不会改写偏好。旧版本只有 lastModel 时可读其同模型档位，不覆盖其它模型。
pub(super) fn remembered_model(
    conn: &Connection,
    choice: &ModelChoice,
) -> Result<Option<ModelChoice>, String> {
    let legacy_only = setting(conn, MODEL_EFFORTS)?.is_none();
    let memory = effort_memory(conn)?;
    let remembered = memory
        .entries
        .into_iter()
        .find(|entry| same_model(entry, choice));
    if remembered.is_some() || !legacy_only {
        return Ok(remembered);
    }
    Ok(last_model(conn)?.filter(|entry| same_model(entry, choice)))
}

fn setting(conn: &Connection, key: &str) -> Result<Option<String>, String> {
    conn.query_row(
        "SELECT value FROM setting_default WHERE scope='global' AND key=?1",
        [key],
        |row| row.get(0),
    )
    .optional()
    .map_err(|e| e.to_string())
}

pub(super) fn last_model(conn: &Connection) -> Result<Option<ModelChoice>, String> {
    Ok(setting(conn, LAST_MODEL)?
        .and_then(|raw| serde_json::from_str::<ModelChoice>(&raw).ok())
        .filter(|choice| !choice.provider_id.is_empty() && !choice.model_id.is_empty()))
}

pub(super) fn remember_model(conn: &Connection, choice: &ModelChoice) -> Result<(), String> {
    remember_selection(conn, choice, true)
}

/// 恢复后的有效默认值只更新最近选择，不覆盖用户曾经明确选定但暂时失效的档位。
pub(super) fn remember_selection(
    conn: &Connection,
    choice: &ModelChoice,
    explicit_effort: bool,
) -> Result<(), String> {
    let legacy_only = setting(conn, MODEL_EFFORTS)?.is_none();
    let mut memory = effort_memory(conn)?;
    // 首次升级时保留旧全局指针的档位，再写入本次选择；否则首次切到B会丢失旧A。
    if let Some(previous) = last_model(conn)?.filter(|_| legacy_only) {
        if !memory
            .entries
            .iter()
            .any(|entry| same_model(entry, &previous))
        {
            memory.entries.push(ModelChoice {
                model_id: stable_model_id(&previous.provider_id, &previous.model_id).to_string(),
                ..previous
            });
        }
    }
    if explicit_effort {
        memory.entries.retain(|entry| !same_model(entry, choice));
        memory.entries.push(ModelChoice {
            provider_id: choice.provider_id.clone(),
            model_id: stable_model_id(&choice.provider_id, &choice.model_id).to_string(),
            effort: choice.effort.clone(),
        });
    }
    if memory.entries.len() > 2048 {
        return Err("已记忆的模型数量超过上限，选择未保存".into());
    }
    let remembered = serde_json::to_string(&memory).map_err(|e| e.to_string())?;
    conn.execute("INSERT INTO setting_default (scope, key, value, updatedAt) VALUES ('global', ?1, ?2, ?3)
                  ON CONFLICT(scope, key) DO UPDATE SET value=excluded.value, updatedAt=excluded.updatedAt", rusqlite::params![MODEL_EFFORTS, remembered, crate::models::now_ms()])
        .map_err(|e| e.to_string())?;
    // 最近身份仍更新；从未手动选过的自动默认不伪装成永久档位偏好。
    // 失效记忆回退到配置默认时也不把回退值反向写成用户选择。
    let remembered_effort = memory
        .entries
        .iter()
        .find(|entry| same_model(entry, choice))
        .filter(|entry| entry.effort == choice.effort)
        .and_then(|entry| entry.effort.clone());
    let recent = ModelChoice {
        effort: remembered_effort,
        ..choice.clone()
    };
    let value = serde_json::to_string(&recent).map_err(|e| e.to_string())?;
    conn.execute("INSERT INTO setting_default (scope, key, value, updatedAt) VALUES ('global', ?1, ?2, ?3)
                  ON CONFLICT(scope, key) DO UPDATE SET value=excluded.value, updatedAt=excluded.updatedAt", rusqlite::params![LAST_MODEL, value, crate::models::now_ms()])
        .map_err(|e| e.to_string())?;
    Ok(())
}

pub(super) fn platform_snapshot(value: &str) -> Result<&'static str, String> {
    match value {
        "readonly" => Ok("platform:readonly"),
        "limited" => Ok("platform:limited"),
        "full" => Ok("platform:full"),
        _ => Err("请选择平台会话权限，草稿已保留".into()),
    }
}

pub(crate) fn stored_platform_permission(
    snapshot: Option<&str>,
) -> Result<Option<&'static str>, String> {
    match snapshot {
        Some("readonly" | "platform:readonly") => Ok(Some("readonly")),
        Some("limited" | "platform:limited") => Ok(Some("limited")),
        Some("platform:full") => Ok(Some("full")),
        // 旧版切换平台时可能保留一个 CLI 档位，不能把历史的 CLI full 解释为平台授权。
        None | Some("default" | "plan" | "agent" | "auto" | "full") => Ok(None),
        _ => Err("请选择平台会话权限，草稿已保留".into()),
    }
}

pub(super) fn default_permission(
    conn: &Connection,
    runner: &str,
    cli: Option<&str>,
) -> Result<String, String> {
    if runner == "platform" {
        let saved = setting(conn, "chat.defaultPlatformPermission")?;
        return Ok(platform_snapshot(saved.as_deref().unwrap_or("limited"))
            .unwrap_or(INVALID_PLATFORM)
            .into());
    }
    let Some(cli) = cli else {
        return Ok(INVALID_CLI.into());
    };
    let raw = setting(conn, &format!("cli.preferences.{cli}"))?;
    let value = match raw
        .as_deref()
        .map(serde_json::from_str::<serde_json::Value>)
    {
        None => Some("default".to_string()),
        Some(Ok(value)) if value.is_object() => match value.get("permission") {
            None => Some("default".to_string()), // 旧版本只保存路由
            Some(field) => field.as_str().map(String::from),
        },
        _ => None,
    };
    Ok(value
        .filter(|mode| validate_permission(cli, Some(mode)).is_ok())
        .unwrap_or_default())
}

pub(super) fn candidates(conn: &Connection) -> Result<Vec<ModelCandidate>, String> {
    let providers = crate::commands::providers::load_providers_inner(conn)?;
    let mut rows = crate::commands::model_route::model_candidates_from(&providers);
    if let Ok(routes) = crate::commands::model_routing::candidates(conn, &rows) {
        rows.extend(routes);
    }
    Ok(rows)
}

pub(super) fn allowed_model(candidate: &ModelCandidate, runner: &str, cli: Option<&str>) -> bool {
    if runner == "platform" {
        return matches!(candidate.protocol.as_str(), "openai" | "anthropic");
    }
    if let Some(id) =
        cli.filter(|id| crate::commands::executor_capabilities::is_external_executor(id))
    {
        return crate::commands::executor_capabilities::configuration_model_apis(id).is_ok_and(
            |apis| {
                apis.iter().any(|api| match api {
                    crate::commands::model_route::ModelApi::AnthropicMessages => {
                        candidate.protocol == "anthropic"
                    }
                    _ => candidate.protocol == "openai",
                })
            },
        );
    }
    cli.and_then(|id| crate::commands::model_route::cli_protocol(id).ok())
        == Some(candidate.protocol.as_str())
}

pub(super) fn match_model<'a>(
    rows: &'a [ModelCandidate],
    runner: &str,
    cli: Option<&str>,
    choice: &ModelChoice,
) -> Option<&'a ModelCandidate> {
    rows.iter().find(|m| {
        allowed_model(m, runner, cli)
            && m.provider_id == choice.provider_id
            && m.model_id == choice.model_id
    })
}

pub(super) fn supports_effort(candidate: &ModelCandidate, effort: &str) -> bool {
    !effort.is_empty()
        && candidate
            .efforts
            .get(effort)
            .is_some_and(|value| value.as_ref().is_none_or(|wire| !wire.trim().is_empty()))
}

/// 空映射表示未声明思考能力；非空却没有合法档位表示配置失效，不能当无参数模型发送。
pub(super) fn require_usable_efforts(candidate: &ModelCandidate) -> Result<(), String> {
    if !candidate.efforts.is_empty()
        && !candidate
            .efforts
            .keys()
            .any(|effort| supports_effort(candidate, effort))
    {
        return Err("该模型没有合法思考档位，请重新选择可用模型，草稿已保留".into());
    }
    Ok(())
}

pub(super) fn verify_expected_model(
    current: Option<&ModelChoice>,
    expected_provider_id: Option<&str>,
    expected_model_id: Option<&str>,
) -> Result<(), String> {
    match expected_provider_id.zip(expected_model_id) {
        Some((provider_id, model_id)) => {
            let expected = ModelChoice {
                provider_id: provider_id.into(),
                model_id: model_id.into(),
                effort: None,
            };
            if current.is_none_or(|current| !same_model(current, &expected)) {
                return Err("会话模型已变更，本次思考档位未保存，请重新选择".into());
            }
        }
        None if expected_provider_id.is_some() || expected_model_id.is_some() => {
            return Err("思考档位缺少完整模型身份，选择未保存".into());
        }
        None => {}
    }
    Ok(())
}

pub(super) fn normalize_effort(
    candidate: &ModelCandidate,
    effort: Option<String>,
) -> Option<String> {
    effort
        .filter(|value| supports_effort(candidate, value))
        .or_else(|| {
            candidate
                .default_effort
                .clone()
                .filter(|value| supports_effort(candidate, value))
        })
        .or_else(|| {
            ["off", "minimal", "low", "medium", "high", "xhigh", "max"]
                .into_iter()
                .find(|value| supports_effort(candidate, value))
                .map(String::from)
        })
        .or_else(|| {
            candidate
                .efforts
                .keys()
                .find(|value| supports_effort(candidate, value))
                .cloned()
        })
}

pub(super) fn initialize_model(
    rows: &[ModelCandidate],
    runner: &str,
    cli: Option<&str>,
    choice: Option<ModelChoice>,
) -> Option<ModelChoice> {
    if let Some(mut choice) = choice {
        // 保留失效身份供 UI 引导重选。派发必须拒绝已失效的显式模型。
        if let Some(candidate) = match_model(rows, runner, cli, &choice) {
            choice.effort = normalize_effort(candidate, choice.effort);
        }
        return Some(choice);
    }
    let candidate = rows.iter().find(|m| allowed_model(m, runner, cli))?;
    Some(ModelChoice {
        provider_id: candidate.provider_id.clone(),
        model_id: candidate.model_id.clone(),
        effort: normalize_effort(candidate, None),
    })
}
