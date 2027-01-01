//! CR-155：编排执行器候选与普通会话共用资格校验。
//!
//! 本模块只提供目录投影和发送前资格检查。运行驱动仍由调用方使用共享会话适配器，
//! 不在这里复制 CLI 启动、凭证处理或发行版本合同。

use crate::{
    commands::{chat, executor_capabilities, model_route, model_routing, providers, sdk},
    models::ModelCandidate,
};
use rusqlite::Connection;
use serde::Serialize;
use serde_json::Value;

#[derive(Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub(super) struct ExecutorChoice {
    pub id: String,
    pub display_name: String,
    pub available: bool,
    pub reason: Option<String>,
    pub models: Vec<ModelCandidate>,
    pub permissions: Vec<PermissionChoice>,
    pub default_permission: String,
}

#[derive(Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub(super) struct PermissionChoice {
    pub id: String,
    pub name: String,
    pub description: String,
}

/// 权限枚举候选值；实际支持项始终由普通会话的 validate_permission 决定。
const LEGACY_PERMISSION_IDS: [&str; 5] = ["default", "plan", "agent", "auto", "full"];

pub(super) fn permission(config: &Value) -> Option<&str> {
    config.get("permission").and_then(Value::as_str)
}

pub(super) fn known(id: &str) -> bool {
    sdk::executor_descriptor(id).is_some()
}

fn permission_label(id: &str) -> (&'static str, &'static str) {
    match id {
        "default" => ("默认模式", "使用执行器原生默认权限策略。"),
        "plan" => ("规划模式", "只读执行边界，不落盘修改。"),
        "agent" => ("代理模式", "使用执行器支持的代理权限策略。"),
        "auto" => ("自动审核", "使用执行器原生审核通道判定权限请求。"),
        "full" => ("完全访问", "跳过执行器权限限制；仅在已核验隔离环境使用。"),
        _ => ("未知权限", "执行器未声明此权限。"),
    }
}

fn permission_choices(id: &str) -> Result<Vec<PermissionChoice>, String> {
    if executor_capabilities::is_external_executor(id) {
        return Ok(executor_capabilities::configuration_permissions(id)?
            .into_iter()
            .map(|option| PermissionChoice {
                id: option.id,
                name: option.name,
                description: option.description,
            })
            .collect());
    }
    LEGACY_PERMISSION_IDS
        .into_iter()
        .filter_map(|permission_id| {
            match chat::validate_permission(id, Some(permission_id)) {
                Ok(()) => {
                    let (name, description) = permission_label(permission_id);
                    Some(Ok(PermissionChoice {
                        id: permission_id.into(),
                        name: name.into(),
                        description: description.into(),
                    }))
                }
                Err(error) if error.contains("未知 CLI") => Some(Err(error)),
                // 该枚举值对当前执行器不适用，由共享会话校验器决定，而非品牌名单。
                Err(_) => None,
            }
        })
        .collect()
}

/// 验证执行器是否有当前普通会话可发送资格。
pub(super) fn ensure_available(conn: &Connection, id: &str) -> Result<(), String> {
    let descriptor =
        sdk::executor_descriptor(id).ok_or_else(|| format!("unknownExecutor：{id}"))?;
    if descriptor.legacy {
        let readiness = sdk::executor_readiness(conn, id)?;
        if readiness.enabled && readiness.install == "detected" {
            return Ok(());
        }
        let reason = readiness.reason_codes.join("、");
        return Err(if reason.is_empty() {
            format!("executorNotReady：{id} 未启用或未检测安装")
        } else {
            format!("executorNotReady：{id} {reason}")
        });
    }
    // 配置配方不等于当前可发送资格；发行版、实例与普通会话驱动签发必须通过。
    executor_capabilities::ensure_external_chat_release(conn, id)
}

/// 为当前 SDK 目录中的已知执行器生成候选；ID 来自受管目录行，不复制品牌清单。
pub(super) fn snapshot(conn: &Connection) -> Result<Vec<ExecutorChoice>, String> {
    let ids = {
        let mut statement = conn
            .prepare("SELECT id FROM cli_sdk ORDER BY id")
            .map_err(|error| error.to_string())?;
        let rows = statement
            .query_map([], |row| row.get::<_, String>(0))
            .map_err(|error| error.to_string())?;
        rows.collect::<Result<Vec<_>, _>>()
            .map_err(|error| error.to_string())?
    };

    let mut choices = Vec::new();
    for id in ids {
        let Some(descriptor) = sdk::executor_descriptor(&id) else {
            continue;
        };
        let readiness = ensure_available(conn, &id);
        let mut models = chat::execution_models(conn, &id)?;
        if readiness.is_err() {
            // 保留源错误；不可发送的模型配方不投影成可选模型。
            models.clear();
        }

        let mut reason = readiness.err();
        let available = reason.is_none() && !models.is_empty();
        if reason.is_none() && models.is_empty() {
            reason = Some("modelUnavailable：没有该执行器可发送的已配置模型".into());
        }
        choices.push(ExecutorChoice {
            id: id.clone(),
            display_name: descriptor.display_name.into(),
            available,
            reason,
            models,
            permissions: permission_choices(&id)?,
            default_permission: chat::execution_default_permission(conn, &id)?,
        });
    }
    Ok(choices)
}

/// 校验保存或启动时的 CLI、模型、思考等级与显式权限。
pub(super) fn validate_selection(conn: &Connection, config: &Value) -> Result<(), String> {
    let cli = config
        .get("cli")
        .and_then(Value::as_str)
        .ok_or("executorMissing：缺少 CLI")?;
    if !known(cli) {
        return Err(format!("unknownExecutor：{cli}"));
    }
    if config
        .get("effort")
        .is_some_and(|value| !value.is_null() && !value.is_string())
    {
        return Err("effortInvalid：思考等级必须是字符串".into());
    }
    ensure_available(conn, cli)?;

    let provider_id = config
        .get("providerId")
        .and_then(Value::as_str)
        .filter(|value| !value.is_empty())
        .ok_or("providerMissing：缺少供应商")?;
    let model_id = config
        .get("model")
        .and_then(Value::as_str)
        .filter(|value| !value.is_empty())
        .ok_or("modelMissing：缺少模型")?;
    let effort = match config.get("effort") {
        None | Some(Value::Null) => None,
        Some(Value::String(value)) => Some(value.as_str()),
        Some(_) => return Err("effortInvalid：思考等级必须是字符串".into()),
    };
    let selected_effort = effort.filter(|value| !value.is_empty());

    let candidates = chat::execution_models(conn, cli)?;
    let candidate = candidates
        .iter()
        .find(|candidate| candidate.provider_id == provider_id && candidate.model_id == model_id)
        .ok_or("modelUnavailable：所选供应商／模型不在当前执行器的会话候选中")?;
    chat::validate_execution_effort(candidate, selected_effort)?;

    let descriptor = sdk::executor_descriptor(cli).ok_or("unknownExecutor")?;
    if descriptor.legacy {
        let protocol = model_route::cli_protocol(cli)?;
        if provider_id == model_routing::ROUTE_PROVIDER_ID {
            model_routing::validate_selection(conn, model_id, protocol, selected_effort)?;
        } else {
            let all_providers = providers::load_providers_inner(conn)?;
            model_route::resolve_for_cli(&all_providers, provider_id, cli, model_id)?;
        }
    } else {
        executor_capabilities::resolve_provider_selection(
            conn,
            cli,
            provider_id,
            model_id,
            selected_effort,
        )?;
    }

    match config.get("permission") {
        None | Some(Value::Null) => {}
        Some(Value::String(permission)) => chat::validate_permission(cli, Some(permission))?,
        Some(_) => return Err("permissionInvalid：权限模式必须是字符串".into()),
    }
    Ok(())
}

#[cfg(test)]
mod tests {
    use super::*;
    use serde_json::json;

    fn legacy_conn() -> Connection {
        let conn = Connection::open_in_memory().unwrap();
        conn.execute_batch(
            "CREATE TABLE cli_sdk(id TEXT PRIMARY KEY, enabled INTEGER, installState TEXT);
             INSERT INTO cli_sdk VALUES('grok',1,'installed'),('codex',1,'installed');",
        )
        .unwrap();
        conn
    }

    fn selection_conn() -> Connection {
        let conn = Connection::open_in_memory().unwrap();
        conn.execute_batch(
            r#"
            CREATE TABLE cli_sdk(id TEXT PRIMARY KEY, enabled INTEGER, installState TEXT);
            INSERT INTO cli_sdk VALUES('grok',1,'installed');
            CREATE TABLE setting_default(scope TEXT, key TEXT, value TEXT, updatedAt INTEGER,
                                        PRIMARY KEY(scope,key));
            CREATE TABLE provider(
                id TEXT PRIMARY KEY, name TEXT, protocol TEXT, disabled INTEGER,
                headersJson TEXT, fingerprintJson TEXT, apiMode TEXT,
                sortOrder INTEGER, createdAt INTEGER
            );
            CREATE TABLE provider_key(
                id TEXT PRIMARY KEY, providerId TEXT, alias TEXT, secretRef TEXT,
                masked TEXT, enabled INTEGER, protocol TEXT, modelsJson TEXT,
                scopeSource TEXT, probedAt INTEGER, createdAt INTEGER
            );
            CREATE TABLE provider_endpoint(
                id TEXT PRIMARY KEY, providerId TEXT, protocol TEXT,
                baseUrl TEXT, enabled INTEGER, createdAt INTEGER
            );
            CREATE TABLE model(
                id TEXT PRIMARY KEY, providerId TEXT, modelId TEXT, displayName TEXT,
                text INTEGER, vision INTEGER, imageGen INTEGER, effortsJson TEXT,
                defaultEffort TEXT, contextWindow INTEGER, maxTokens INTEGER,
                sortOrder INTEGER, createdAt INTEGER
            );
            INSERT INTO provider VALUES('p','Fixture','openai',0,NULL,NULL,'Chat',0,0);
            INSERT INTO provider_key VALUES('k','p','Fixture',NULL,'fixture',1,'',NULL,NULL,NULL,0);
            INSERT INTO provider_endpoint VALUES('ep','p','openai','https://example.invalid/v1',1,0);
            INSERT INTO model VALUES(
                'row-m','p','fixture-model','Fixture model',1,0,0,
                '{"low":"low","high":"high"}','low',32768,4096,0,0
            );
            "#,
        )
        .unwrap();
        conn
    }

    #[test]
    fn grok_and_codex_use_the_same_instance_availability_check() {
        let conn = legacy_conn();
        assert!(ensure_available(&conn, "grok").is_ok());
        assert!(ensure_available(&conn, "codex").is_ok());

        conn.execute("UPDATE cli_sdk SET enabled=0 WHERE id='grok'", [])
            .unwrap();
        assert!(ensure_available(&conn, "grok")
            .unwrap_err()
            .contains("executorNotReady"));
    }

    #[test]
    fn external_configuration_does_not_bypass_release_gate() {
        let conn = Connection::open_in_memory().unwrap();
        conn.execute_batch(
            "CREATE TABLE cli_sdk(id TEXT PRIMARY KEY, enabled INTEGER, installState TEXT);
             CREATE TABLE setting_default(scope TEXT, key TEXT, value TEXT, updatedAt INTEGER,
                                         PRIMARY KEY(scope,key));
             INSERT INTO cli_sdk VALUES('dsh',1,'installed');",
        )
        .unwrap();
        let error = ensure_available(&conn, "dsh").unwrap_err();
        assert!(error.contains("executorNotReady") || error.contains("adapterUnverified"));
    }

    #[test]
    fn unknown_executor_is_rejected_without_fallback() {
        let conn = legacy_conn();
        assert!(!known("unknown"));
        assert!(ensure_available(&conn, "unknown")
            .unwrap_err()
            .contains("unknownExecutor"));
        assert!(validate_selection(&conn, &json!({"cli":"unknown"}))
            .unwrap_err()
            .contains("unknownExecutor"));
    }

    #[test]
    fn permission_values_are_discovered_through_the_shared_session_validator() {
        let grok: Vec<_> = permission_choices("grok")
            .unwrap()
            .into_iter()
            .map(|option| option.id)
            .collect();
        assert_eq!(grok, ["default", "agent", "full"]);
        let codex: Vec<_> = permission_choices("codex")
            .unwrap()
            .into_iter()
            .map(|option| option.id)
            .collect();
        assert_eq!(codex, ["default", "plan", "agent", "auto", "full"]);
    }

    #[test]
    fn permission_helper_preserves_explicit_value_and_native_default() {
        assert_eq!(permission(&json!({"cli":"grok"})), None);
        assert_eq!(permission(&json!({"permission":null})), None);
        assert_eq!(permission(&json!({"permission":"auto"})), Some("auto"));
        assert_eq!(
            permission(&json!({"permission":"invalid"})),
            Some("invalid")
        );
    }

    #[test]
    fn selected_model_effort_and_explicit_permission_are_validated_without_replacement() {
        let conn = selection_conn();
        let base = json!({
            "cli":"grok",
            "providerId":"p",
            "model":"fixture-model",
            "effort":"high"
        });
        assert!(validate_selection(&conn, &base).is_ok());
        assert!(validate_selection(
            &conn,
            &json!({"cli":"grok","providerId":"p","model":"missing","effort":"high"})
        )
        .unwrap_err()
        .contains("modelUnavailable"));
        assert!(validate_selection(
            &conn,
            &json!({"cli":"grok","providerId":"p","model":"fixture-model","effort":"turbo"})
        )
        .unwrap_err()
        .contains("思考档位"));
        assert!(validate_selection(
            &conn,
            &json!({"cli":"grok","providerId":"p","model":"fixture-model","effort":"high","permission":"plan"})
        )
        .unwrap_err()
        .contains("权限模式"));
        assert!(validate_selection(
            &conn,
            &json!({"cli":"grok","providerId":"p","model":"fixture-model","effort":"high","permission":17})
        )
        .unwrap_err()
        .contains("permissionInvalid"));
    }

    #[test]
    fn route_group_selection_rechecks_cli_protocol_and_shared_effort() {
        let conn = selection_conn();
        conn.execute(
            "INSERT INTO setting_default(scope,key,value,updatedAt) VALUES('global','model.routing.v1',?1,1)",
            [r#"{"version":1,"groups":[{"id":"route-test","name":"Fixture route","enabled":true,"strategy":"order","members":[{"providerId":"p","modelId":"fixture-model"}]}]}"#],
        )
        .unwrap();

        let openai = json!({
            "cli":"grok",
            "providerId":"__route_groups__",
            "model":"route-test::openai",
            "effort":"high"
        });
        assert!(validate_selection(&conn, &openai).is_ok());
        let wrong_protocol = json!({
            "cli":"grok",
            "providerId":"__route_groups__",
            "model":"route-test::anthropic",
            "effort":"high"
        });
        assert!(validate_selection(&conn, &wrong_protocol)
            .unwrap_err()
            .contains("modelUnavailable"));
        let wrong_effort = json!({
            "cli":"grok",
            "providerId":"__route_groups__",
            "model":"route-test::openai",
            "effort":"medium"
        });
        assert!(validate_selection(&conn, &wrong_effort)
            .unwrap_err()
            .contains("思考档位"));
    }
}
