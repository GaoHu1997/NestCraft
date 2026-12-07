//! CR-118：模型路由组配置与虚拟模型候选。
//! 组只保存真实 provider/model 引用；不复制端点、凭证、上下文或模型配置。

use crate::{
    db,
    models::{EffortMap, ModelCandidate, Provider},
};
use serde::{Deserialize, Serialize};

pub(crate) const ROUTE_PROVIDER_ID: &str = "__route_groups__";
const ROUTE_SETTINGS_KEY: &str = "model.routing.v1";
const MAX_GROUPS: usize = 64;
const MAX_MEMBERS: usize = 32;

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub(crate) struct RouteMember {
    pub provider_id: String,
    pub model_id: String,
}

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub(crate) struct RouteGroup {
    pub id: String,
    pub name: String,
    pub enabled: bool,
    pub strategy: String,
    pub members: Vec<RouteMember>,
}

#[derive(Debug, Clone, Serialize, Deserialize, Default)]
#[serde(rename_all = "camelCase")]
pub(crate) struct RouteConfig {
    pub version: u32,
    pub groups: Vec<RouteGroup>,
}

fn read_config(conn: &rusqlite::Connection) -> Result<RouteConfig, String> {
    let raw: Option<Option<String>> = conn
        .query_row(
            "SELECT value FROM setting_default WHERE scope='global' AND key=?1",
            [ROUTE_SETTINGS_KEY],
            |r| r.get(0),
        )
        .optional()
        .map_err(|e| e.to_string())?;
    let Some(Some(raw)) = raw else {
        return Ok(RouteConfig {
            version: 1,
            groups: Vec::new(),
        });
    };
    let config: RouteConfig =
        serde_json::from_str(&raw).map_err(|_| "模型路由配置格式损坏，请修复后重试".to_string())?;
    if config.version != 1 || config.groups.len() > MAX_GROUPS {
        return Err("模型路由配置版本或数量无效".into());
    }
    validate_config_shape(&config)?;
    Ok(config)
}

fn validate_config_shape(config: &RouteConfig) -> Result<(), String> {
    if config.version != 1 || config.groups.len() > MAX_GROUPS {
        return Err("路由组最多可配置 64 个且版本必须为 1".into());
    }
    let mut ids = std::collections::HashSet::new();
    let mut names = std::collections::HashSet::new();
    for group in &config.groups {
        if !group.id.starts_with("route-")
            || group.id.len() > 80
            || !group
                .id
                .bytes()
                .all(|c| c.is_ascii_alphanumeric() || c == b'-')
            || !ids.insert(group.id.as_str())
        {
            return Err("路由组编号无效或重复".into());
        }
        let name = group.name.trim();
        if name.is_empty() || name.chars().count() > 80 || !names.insert(name.to_lowercase()) {
            return Err("路由组名称为空、过长或重复".into());
        }
        if !matches!(group.strategy.as_str(), "order" | "rotate" | "speed") {
            return Err("路由组规则无效".into());
        }
        if group.members.is_empty() || group.members.len() > MAX_MEMBERS {
            return Err(format!("路由组「{name}」成员数量须为 1～{MAX_MEMBERS}"));
        }
        let mut members = std::collections::HashSet::new();
        for member in &group.members {
            if member.provider_id.trim().is_empty() || member.model_id.trim().is_empty() {
                return Err("路由成员缺少供应商或模型 ID".into());
            }
            if !members.insert((member.provider_id.as_str(), member.model_id.as_str())) {
                return Err(format!("路由组「{name}」含有重复模型"));
            }
            if member.provider_id == ROUTE_PROVIDER_ID {
                return Err("路由组不能嵌套".into());
            }
        }
    }
    Ok(())
}

fn validate_new_member(conn: &rusqlite::Connection, member: &RouteMember) -> Result<(), String> {
    let provider: Provider = crate::commands::providers::load_providers_inner(conn)?
        .into_iter()
        .find(|p| p.id == member.provider_id)
        .ok_or("路由成员供应商不存在")?;
    let model = provider
        .models
        .iter()
        .find(|m| m.model_id == member.model_id)
        .ok_or("路由成员模型不存在")?;
    if !model.text || model.image_gen {
        return Err("路由组只能添加可对话的文本模型".into());
    }
    Ok(())
}

#[tauri::command]
pub fn model_routing_list() -> Result<RouteConfig, String> {
    let guard = db::conn()?;
    read_config(guard.as_ref().ok_or("db not initialized")?)
}

#[tauri::command]
pub fn model_routing_save(route_group: RouteGroup) -> Result<RouteConfig, String> {
    let mut guard = db::conn()?;
    let conn = guard.as_mut().ok_or("db not initialized")?;
    save_group(conn, route_group)
}

fn save_group(
    conn: &mut rusqlite::Connection,
    route_group: RouteGroup,
) -> Result<RouteConfig, String> {
    let tx = conn.transaction().map_err(|e| e.to_string())?;
    let mut config = read_config(&tx)?;
    let previous = config.groups.iter().find(|g| g.id == route_group.id);
    for member in &route_group.members {
        if previous.is_none_or(|old| !old.members.contains(member)) {
            validate_new_member(&tx, member)?;
        }
    }
    let mut next = route_group;
    next.name = next.name.trim().to_string();
    let position = config.groups.iter().position(|g| g.id == next.id);
    if let Some(index) = position {
        config.groups[index] = next;
    } else {
        config.groups.push(next);
    }
    validate_config_shape(&config)?;
    tx.execute(
        "INSERT INTO setting_default(scope,key,value,updatedAt) VALUES('global',?1,?2,?3) ON CONFLICT(scope,key) DO UPDATE SET value=excluded.value,updatedAt=excluded.updatedAt",
        rusqlite::params![ROUTE_SETTINGS_KEY, serde_json::to_string(&config).map_err(|e| e.to_string())?, crate::models::now_ms()],
    ).map_err(|e| e.to_string())?;
    tx.commit().map_err(|e| e.to_string())?;
    Ok(config)
}

#[tauri::command]
pub fn model_routing_delete(id: String) -> Result<RouteConfig, String> {
    let mut guard = db::conn()?;
    let conn = guard.as_mut().ok_or("db not initialized")?;
    delete_group(conn, &id)
}

fn delete_group(conn: &mut rusqlite::Connection, id: &str) -> Result<RouteConfig, String> {
    let tx = conn.transaction().map_err(|e| e.to_string())?;
    let mut config = read_config(&tx)?;
    config.groups.retain(|g| g.id != id);
    tx.execute(
        "INSERT INTO setting_default(scope,key,value,updatedAt) VALUES('global',?1,?2,?3) ON CONFLICT(scope,key) DO UPDATE SET value=excluded.value,updatedAt=excluded.updatedAt",
        rusqlite::params![ROUTE_SETTINGS_KEY, serde_json::to_string(&config).map_err(|e| e.to_string())?, crate::models::now_ms()],
    ).map_err(|e| e.to_string())?;
    tx.commit().map_err(|e| e.to_string())?;
    Ok(config)
}

pub(crate) fn config_for(conn: &rusqlite::Connection) -> Result<RouteConfig, String> {
    read_config(conn)
}

pub(crate) fn parse_model_id(model: &str, protocol: &str) -> Result<String, String> {
    let (id, selected) = model
        .rsplit_once("::")
        .ok_or("路由模型标识无效，请重新选择路由组")?;
    if selected != protocol || !matches!(selected, "anthropic" | "openai") {
        return Err("路由组与当前请求协议不兼容".into());
    }
    Ok(id.to_string())
}

pub(crate) fn validate_selection(
    conn: &rusqlite::Connection,
    model: &str,
    protocol: &str,
    effort: Option<&str>,
) -> Result<ModelCandidate, String> {
    let providers = crate::commands::providers::load_providers_inner(conn)?;
    validate_selection_from(conn, &providers, model, protocol, effort)
}

fn validate_selection_from(
    conn: &rusqlite::Connection, providers: &[Provider], model: &str, protocol: &str, effort: Option<&str>,
) -> Result<ModelCandidate, String> {
    let group_id = parse_model_id(model, protocol)?;
    let group = read_config(conn)?.groups.into_iter().find(|g| g.id == group_id)
        .ok_or("路由组已删除，请重新选择模型")?;
    if !group.enabled { return Err(format!("路由组「{}」已停用", group.name)); }
    let real = crate::commands::model_route::model_candidates_from(&providers);
    let candidate = candidates(conn, &real)?
        .into_iter()
        .find(|c| c.model_id == model && c.protocol == protocol)
        .ok_or_else(|| {
            let cli = if protocol == "anthropic" { "claude" } else { "codex" };
            let reasons: Vec<_> = group.members.iter().filter_map(|member| {
                crate::commands::model_route::resolve_for_cli(&providers, &member.provider_id, cli, &member.model_id).err()
            }).take(4).collect();
            format!("路由组「{}」存在，但没有可用的 {} 成员；{}", group.name, protocol, reasons.join("；"))
        })?;
    if effort.is_some_and(|e| !e.is_empty() && !candidate.efforts.contains_key(e)) {
        return Err("路由组成员不共同支持当前思考档位，请重新选择档位".into());
    }
    Ok(candidate)
}

/// 仅供“跟随父路由组”：保留稳定组身份，按子 CLI 重新验证协议资格。
/// 显式子模型和已配置任务槽仍调用 validate_selection，不能自动纠正错误协议。
pub(crate) fn inherit_selection_for_cli(
    conn: &rusqlite::Connection,
    parent_model: &str,
    cli_id: &str,
    effort: Option<&str>,
) -> Result<String, String> {
    let selected = inherited_model_id(parent_model, cli_id)?;
    let protocol = crate::commands::model_route::cli_protocol(cli_id)?;
    validate_selection(conn, &selected, protocol, effort)?;
    Ok(selected)
}

fn inherited_model_id(parent_model: &str, cli_id: &str) -> Result<String, String> {
    let (_, parent_protocol) = parent_model.rsplit_once("::")
        .ok_or("父会话路由模型标识无效，请重新选择路由组")?;
    let id = parse_model_id(parent_model, parent_protocol)?;
    let protocol = crate::commands::model_route::cli_protocol(cli_id)?;
    Ok(format!("{id}::{protocol}"))
}

pub(crate) fn candidates(
    conn: &rusqlite::Connection,
    real: &[ModelCandidate],
) -> Result<Vec<ModelCandidate>, String> {
    let config = read_config(conn)?;
    let mut output = Vec::new();
    for group in config.groups.iter().filter(|g| g.enabled) {
        let members: Vec<&ModelCandidate> = group
            .members
            .iter()
            .flat_map(|member| {
                real.iter().filter(move |m| {
                    m.provider_id == member.provider_id && m.model_id == member.model_id
                })
            })
            .collect();
        // 保留组成员顺序及真实候选的上游协议偏好，不按协议名称排序。
        let mut protocols = Vec::new();
        for member in &members {
            if !protocols.contains(&member.protocol) {
                protocols.push(member.protocol.clone());
            }
        }
        if members.is_empty() {
            continue;
        }
        for protocol in protocols {
            let compatible: Vec<&&ModelCandidate> =
                members.iter().filter(|m| m.protocol == protocol).collect();
            if compatible.is_empty() {
                continue;
            }
            let compatible_refs: Vec<&ModelCandidate> = compatible.iter().map(|m| **m).collect();
            output.push(ModelCandidate {
                provider_id: ROUTE_PROVIDER_ID.into(),
                provider_name: "路由组".into(),
                protocol: protocol.clone(),
                model_row_id: format!("{}:{}:{}", ROUTE_PROVIDER_ID, group.id, protocol),
                model_id: format!("{}::{}", group.id, protocol),
                display_name: group.name.clone(),
                vision: compatible.iter().all(|m| m.vision),
                default_effort: common_default(&compatible),
                efforts: common_efforts(&compatible_refs),
                context_window: compatible
                    .iter()
                    .map(|m| m.context_window.filter(|n| *n > 0).unwrap_or(32768))
                    .min(),
                max_tokens: compatible.iter().filter_map(|m| m.max_tokens).min(),
            });
        }
    }
    Ok(output)
}

fn common_efforts(members: &[&ModelCandidate]) -> EffortMap {
    let Some(first) = members.first() else {
        return EffortMap::new();
    };
    first
        .efforts
        .iter()
        .filter(|(key, wire)| members.iter().all(|m| m.efforts.get(*key) == Some(*wire)))
        .map(|(k, v)| (k.clone(), v.clone()))
        .collect()
}

fn common_default(members: &[&&ModelCandidate]) -> Option<String> {
    let Some(default) = members.first().and_then(|m| m.default_effort.clone()) else {
        return None;
    };
    members
        .iter()
        .all(|m| {
            m.default_effort.as_deref() == Some(default.as_str())
                && m.efforts.contains_key(&default)
        })
        .then_some(default)
}

use rusqlite::OptionalExtension;

#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn route_config_rejects_duplicate_and_nested_members() {
        let group = RouteGroup {
            id: "route-1".into(),
            name: "组".into(),
            enabled: true,
            strategy: "rotate".into(),
            members: vec![
                RouteMember {
                    provider_id: "p".into(),
                    model_id: "m".into(),
                },
                RouteMember {
                    provider_id: "p".into(),
                    model_id: "m".into(),
                },
            ],
        };
        assert!(validate_config_shape(&RouteConfig {
            version: 1,
            groups: vec![group]
        })
        .unwrap_err()
        .contains("重复"));
    }
    #[test]
    fn route_config_rejects_invalid_strategy() {
        let group = RouteGroup {
            id: "route-1".into(),
            name: "组".into(),
            enabled: true,
            strategy: "auto".into(),
            members: vec![RouteMember {
                provider_id: "p".into(),
                model_id: "m".into(),
            }],
        };
        assert!(validate_config_shape(&RouteConfig {
            version: 1,
            groups: vec![group]
        })
        .unwrap_err()
        .contains("规则"));
    }
}

#[cfg(test)]
mod persistence_tests {
    use super::*;
    fn group() -> RouteGroup {
        RouteGroup {
            id: "route-test".into(),
            name: "测试组".into(),
            enabled: true,
            strategy: "order".into(),
            members: vec![RouteMember {
                provider_id: "deleted-provider".into(),
                model_id: "removed-model".into(),
            }],
        }
    }
    fn fixture() -> rusqlite::Connection {
        let conn = rusqlite::Connection::open_in_memory().unwrap();
        conn.execute_batch("CREATE TABLE setting_default(scope TEXT,key TEXT,value TEXT,updatedAt INTEGER,PRIMARY KEY(scope,key));").unwrap();
        let config = RouteConfig {
            version: 1,
            groups: vec![group()],
        };
        conn.execute(
            "INSERT INTO setting_default VALUES('global',?1,?2,0)",
            rusqlite::params![ROUTE_SETTINGS_KEY, serde_json::to_string(&config).unwrap()],
        )
        .unwrap();
        conn
    }
    #[test]
    fn persists_edits_invalid_references_and_deletion() {
        let mut conn = fixture();
        let mut g = group();
        g.name = " 改名 ".into();
        g.enabled = false;
        g.strategy = "speed".into();
        let saved = save_group(&mut conn, g).unwrap();
        assert_eq!(saved.groups[0].name, "改名");
        assert_eq!(
            read_config(&conn).unwrap().groups[0].members,
            group().members
        );
        assert!(delete_group(&mut conn, "route-test")
            .unwrap()
            .groups
            .is_empty());
        assert!(read_config(&conn).unwrap().groups.is_empty());
    }
    #[test]
    fn failed_save_rolls_back_and_shape_limits_are_checked() {
        let mut conn = fixture();
        let mut g = group();
        g.name = "".into();
        assert!(save_group(&mut conn, g).is_err());
        assert_eq!(read_config(&conn).unwrap().groups[0].name, "测试组");
        let mut config = RouteConfig {
            version: 1,
            groups: (0..65)
                .map(|i| {
                    let mut g = group();
                    g.id = format!("route-{i}");
                    g.name = format!("组{i}");
                    g
                })
                .collect(),
        };
        assert!(validate_config_shape(&config).is_err());
        config.groups = vec![group()];
        config.groups[0].members[0].provider_id = ROUTE_PROVIDER_ID.into();
        assert!(validate_config_shape(&config).unwrap_err().contains("嵌套"));
    }
    #[test]
    fn damaged_and_unknown_version_configs_are_reported() {
        let conn = fixture();
        conn.execute("UPDATE setting_default SET value='broken'", [])
            .unwrap();
        assert!(read_config(&conn).is_err());
        conn.execute(
            r#"UPDATE setting_default SET value='{"version":2,"groups":[]}'"#,
            [],
        )
        .unwrap();
        assert!(read_config(&conn).is_err());
    }
    #[test]
    fn virtual_candidates_keep_protocol_and_conservative_capacity() {
        let conn = fixture();
        let mut first = ModelCandidate {
            provider_id: "deleted-provider".into(),
            provider_name: "提供者".into(),
            protocol: "openai".into(),
            model_row_id: "m".into(),
            model_id: "removed-model".into(),
            display_name: "模型".into(),
            vision: true,
            default_effort: None,
            efforts: Default::default(),
            context_window: None,
            max_tokens: Some(1000),
        };
        let mut second = first.clone();
        second.protocol = "anthropic".into();
        second.context_window = Some(200000);
        let rows = candidates(&conn, &[first.clone(), second.clone()]).unwrap();
        assert_eq!(rows.len(), 2);
        assert_eq!(rows[0].protocol, "openai", "遵循上游偏好，不按协议字母排序");
        assert!(rows.iter().all(|r| r.display_name == "测试组"));
        let reversed = candidates(&conn, &[second, first.clone()]).unwrap();
        assert_eq!(reversed[0].protocol, "anthropic");
        assert!(rows
            .iter()
            .any(|r| r.model_id == "route-test::openai" && r.context_window == Some(32768)));
        assert_eq!(
            parse_model_id("route-test::openai", "openai").unwrap(),
            "route-test"
        );
        assert!(parse_model_id("route-test::anthropic", "openai").is_err());
        first.provider_id = "other".into();
        assert!(candidates(&conn, &[first]).unwrap().is_empty());
    }

    #[test]
    fn cr122_route_candidates_follow_member_order_and_keep_original_name() {
        let conn = fixture();
        let mut config = read_config(&conn).unwrap();
        config.groups[0].name = "OpenAI 与 Anthropic 备用".into();
        config.groups[0].members.push(RouteMember {
            provider_id: "second-provider".into(), model_id: "second-model".into(),
        });
        let write_config = |config: &RouteConfig| {
            conn.execute("UPDATE setting_default SET value=?1", [serde_json::to_string(config).unwrap()]).unwrap();
        };
        write_config(&config);
        let first = ModelCandidate {
            provider_id: "deleted-provider".into(), provider_name: "上游A".into(),
            protocol: "openai".into(), model_row_id: "m1".into(), model_id: "removed-model".into(),
            display_name: "真实模型A".into(), vision: true, default_effort: Some("high".into()),
            efforts: [("high".into(), Some("high".into()))].into(),
            context_window: Some(128000), max_tokens: Some(8192),
        };
        let mut second = first.clone();
        second.provider_id = "second-provider".into();
        second.model_id = "second-model".into();
        second.model_row_id = "m2".into();
        second.protocol = "anthropic".into();
        second.context_window = Some(64000);
        second.vision = false;
        let mut first_anthropic = first.clone();
        first_anthropic.protocol = "anthropic".into();
        // 全部候选可按供应商顺序排列，组内首成员仍决定协议偏好。
        let real = vec![second, first, first_anthropic];
        let rows = candidates(&conn, &real).unwrap();
        assert_eq!(rows.iter().map(|r| r.protocol.as_str()).collect::<Vec<_>>(), ["openai", "anthropic"]);
        assert!(rows.iter().all(|r| r.display_name == "OpenAI 与 Anthropic 备用"));
        assert_eq!(rows[0].model_id, "route-test::openai");
        assert_eq!(rows[1].model_id, "route-test::anthropic");
        assert_eq!(rows[0].context_window, Some(128000));
        assert_eq!(rows[1].context_window, Some(64000));
        assert!(rows[0].vision);
        assert!(!rows[1].vision);
        assert_eq!(rows[1].default_effort.as_deref(), Some("high"));
        config.groups[0].members.swap(0, 1);
        write_config(&config);
        assert_eq!(candidates(&conn, &real).unwrap()[0].protocol, "anthropic");
        config.groups[0].enabled = false;
        write_config(&config);
        assert!(candidates(&conn, &real).unwrap().is_empty());
    }

    #[test]
    fn cr122_inheritance_reselects_protocol_and_revalidates_credentials() {
        let conn = fixture();
        let mut provider: Provider = serde_json::from_value(serde_json::json!({
            "id":"deleted-provider","name":"测试双协议","protocol":"openai","disabled":false,
            "headersJson":null,"fingerprintJson":null,"keys":[{"id":"k","alias":null,"masked":"placeholder","enabled":true,"protocol":"","models":[]}],
            "endpoints":[{"id":"eo","enabled":true,"protocol":"openai","baseUrl":"https://example.invalid/v1"},{"id":"ea","enabled":true,"protocol":"anthropic","baseUrl":"https://example.invalid"}],
            "models":[{"id":"r","providerId":"deleted-provider","modelId":"removed-model","displayName":"m","text":true,"vision":false,"imageGen":false,"efforts":{},"defaultEffort":null,"contextWindow":10000,"maxTokens":1000}]
        })).unwrap();
        let validate = |p: &Provider, cli: &str, effort: Option<&str>| {
            let selected = inherited_model_id("route-test::openai", cli)?;
            validate_selection_from(&conn, std::slice::from_ref(p), &selected, crate::commands::model_route::cli_protocol(cli)?, effort)
        };
        assert_eq!(validate(&provider, "codex", None).unwrap().model_id, "route-test::openai");
        assert_eq!(validate(&provider, "grok", None).unwrap().model_id, "route-test::openai");
        assert_eq!(validate(&provider, "claude", None).unwrap().model_id, "route-test::anthropic");
        assert_eq!(provider.keys.len(), 1, "同一条通用密钥满足两类端点，不复制凭证");
        provider.keys[0].protocol = "Responses".into();
        let error = validate(&provider, "claude", None).unwrap_err();
        assert!(error.contains("端点已启用") && error.contains("显式协议"), "{error}");
        assert_eq!(validate(&provider, "codex", None).unwrap().model_id, "route-test::openai");
        provider.keys[0].protocol.clear();
        assert!(validate_selection_from(&conn, std::slice::from_ref(&provider), "route-test::openai", "anthropic", None).unwrap_err().contains("不兼容"));
        assert!(validate(&provider, "claude", Some("high")).unwrap_err().contains("思考档位"));
        provider.keys[0].models = vec!["other".into()];
        assert!(validate(&provider, "claude", None).unwrap_err().contains("模型范围"));
        assert!(inherited_model_id("route-test::bad", "claude").is_err());
    }
}
