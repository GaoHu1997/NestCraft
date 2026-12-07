use super::validate_permission;
use crate::models::ModelCandidate;
use rusqlite::{Connection, OptionalExtension};

const LAST_MODEL: &str = "chat.lastModel";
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

fn setting(conn: &Connection, key: &str) -> Result<Option<String>, String> {
    conn.query_row("SELECT value FROM setting_default WHERE scope='global' AND key=?1", [key], |row| row.get(0))
        .optional().map_err(|e| e.to_string())
}

pub(super) fn last_model(conn: &Connection) -> Result<Option<ModelChoice>, String> {
    Ok(setting(conn, LAST_MODEL)?
        .and_then(|raw| serde_json::from_str::<ModelChoice>(&raw).ok())
        .filter(|choice| !choice.provider_id.is_empty() && !choice.model_id.is_empty()))
}

pub(super) fn remember_model(conn: &Connection, choice: &ModelChoice) -> Result<(), String> {
    let value = serde_json::to_string(choice).map_err(|e| e.to_string())?;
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

pub(crate) fn stored_platform_permission(snapshot: Option<&str>) -> Result<Option<&'static str>, String> {
    match snapshot {
        Some("platform:readonly") => Ok(Some("readonly")),
        Some("platform:limited") => Ok(Some("limited")),
        Some("platform:full") => Ok(Some("full")),
        // 旧版切换平台时可能保留一个 CLI 档位，不能把历史的 CLI full 解释为平台授权。
        None | Some("default" | "plan" | "agent" | "auto" | "full") => Ok(None),
        _ => Err("请选择平台会话权限，草稿已保留".into()),
    }
}

pub(super) fn default_permission(conn: &Connection, runner: &str, cli: Option<&str>) -> Result<String, String> {
    if runner == "platform" {
        let saved = setting(conn, "chat.defaultPlatformPermission")?;
        return Ok(platform_snapshot(saved.as_deref().unwrap_or("limited")).unwrap_or(INVALID_PLATFORM).into());
    }
    let Some(cli) = cli else { return Ok(INVALID_CLI.into()); };
    let raw = setting(conn, &format!("cli.preferences.{cli}"))?;
    let value = match raw.as_deref().map(serde_json::from_str::<serde_json::Value>) {
        None => Some("default".to_string()),
        Some(Ok(value)) if value.is_object() => match value.get("permission") {
            None => Some("default".to_string()), // 旧版本只保存路由
            Some(field) => field.as_str().map(String::from),
        },
        _ => None,
    };
    Ok(value.filter(|mode| validate_permission(cli, Some(mode)).is_ok()).unwrap_or_default())
}

pub(super) fn candidates(conn: &Connection) -> Result<Vec<ModelCandidate>, String> {
    let providers = crate::commands::providers::load_providers_inner(conn)?;
    let mut rows = crate::commands::model_route::model_candidates_from(&providers);
    if let Ok(routes) = crate::commands::model_routing::candidates(conn, &rows) { rows.extend(routes); }
    Ok(rows)
}

pub(super) fn allowed_model(candidate: &ModelCandidate, runner: &str, cli: Option<&str>) -> bool {
    if runner == "platform" { return matches!(candidate.protocol.as_str(), "openai" | "anthropic"); }
    cli.and_then(|id| crate::commands::model_route::cli_protocol(id).ok()) == Some(candidate.protocol.as_str())
}

pub(super) fn match_model<'a>(rows: &'a [ModelCandidate], runner: &str, cli: Option<&str>, choice: &ModelChoice) -> Option<&'a ModelCandidate> {
    rows.iter().find(|m| allowed_model(m, runner, cli) && m.provider_id == choice.provider_id && m.model_id == choice.model_id)
}

pub(super) fn supports_effort(candidate: &ModelCandidate, effort: &str) -> bool {
    !effort.is_empty() && candidate.efforts.get(effort).is_some_and(|value| value.as_ref().is_none_or(|wire| !wire.trim().is_empty()))
}

pub(super) fn normalize_effort(candidate: &ModelCandidate, effort: Option<String>) -> Option<String> {
    effort.filter(|value| supports_effort(candidate, value))
        .or_else(|| candidate.default_effort.clone().filter(|value| supports_effort(candidate, value)))
}

pub(super) fn initialize_model(rows: &[ModelCandidate], runner: &str, cli: Option<&str>, choice: Option<ModelChoice>) -> Option<ModelChoice> {
    if let Some(mut choice) = choice {
        // 保留失效身份供 UI 引导重选。派发必须拒绝已失效的显式模型。
        if let Some(candidate) = match_model(rows, runner, cli, &choice) {
            choice.effort = normalize_effort(candidate, choice.effort);
        }
        return Some(choice);
    }
    let candidate = rows.iter().find(|m| allowed_model(m, runner, cli))?;
    Some(ModelChoice { provider_id: candidate.provider_id.clone(), model_id: candidate.model_id.clone(), effort: normalize_effort(candidate, None) })
}
