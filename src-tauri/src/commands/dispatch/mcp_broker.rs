//! FEAT-011 DSH ordinary-chat MCP broker catalogue.
//! Only tool definitions and stable server/tool identities cross into the DSH child.
use serde::{Deserialize, Serialize};
use serde_json::{json, Value};
use sha2::Digest;
use std::collections::BTreeMap;

#[derive(Clone, Debug, Serialize, Deserialize, PartialEq)]
#[serde(rename_all = "camelCase")]
pub(crate) struct BrokerTool {
    pub server_id: String,
    pub configuration_fingerprint: String,
    pub server_name: String,
    pub name: String,
    pub description: String,
    pub input_schema: Value,
}

pub(crate) fn snapshot(conn: &rusqlite::Connection) -> Result<Vec<BrokerTool>, String> {
    let mut result = Vec::new();
    let mut unique = std::collections::HashSet::new();
    // Unlike the general UI cache helper, a broker must not silently swallow SQL or JSON errors.
    let mut statement = conn
        .prepare("SELECT id,name,toolsJson FROM mcp_server WHERE enabled=1 ORDER BY name,id")
        .map_err(|_| "DSH MCP broker 目录不可读取")?;
    let rows = statement
        .query_map([], |row| {
            Ok((
                row.get::<_, String>(0)?,
                row.get::<_, String>(1)?,
                row.get::<_, Option<String>>(2)?,
            ))
        })
        .map_err(|_| "DSH MCP broker 目录不可读取")?;
    for row in rows {
        let (server_id, server_name, raw) = row.map_err(|_| "DSH MCP broker 目录项不可读取")?;
        let tools: Vec<crate::models::McpToolInfo> =
            serde_json::from_str(raw.as_deref().ok_or("DSH MCP 工具尚未发现")?)
                .map_err(|_| "DSH MCP 工具缓存无效，须重新发现")?;
        for cached in tools {
            let tool = crate::commands::capabilities::McpCachedTool {
                server_id: server_id.clone(),
                server_name: server_name.clone(),
                name: cached.name,
                description: cached.description,
                input_schema: cached.input_schema,
            };
            if tool.server_name.trim().is_empty()
                || tool.server_name.len() > 48
                || tool.server_name.contains("__")
                || tool.name.trim().is_empty()
                || tool.name.len() > 128
                || !tool
                    .name
                    .bytes()
                    .all(|byte| byte.is_ascii_alphanumeric() || matches!(byte, b'_' | b'-' | b'.'))
            {
                return Err("DSH MCP broker 工具身份无效".into());
            }
            let server_name = format!("nc-{}", tool.server_name);
            if !server_name
                .bytes()
                .all(|byte| byte.is_ascii_alphanumeric() || matches!(byte, b'_' | b'-' | b'.'))
            {
                return Err("DSH MCP broker 服务器身份无效".into());
            }
            let name = format!("mcp__{server_name}__{}", tool.name);
            if !unique.insert(name.clone()) {
                return Err("DSH MCP broker 工具名冲突".into());
            }
            let schema = tool
                .input_schema
                .filter(|schema| schema.is_object() && schema["type"] == "object")
                .ok_or("DSH MCP broker 缺少可审阅的对象参数 schema")?;
            schema_supported(&schema, 0)?;
            let server_identity: (String, String, Option<String>, Option<String>, Option<String>, Option<String>, String, i64, i64, String, Option<String>, Option<String>) = conn.query_row(
            "SELECT name,transport,command,argsJson,url,envJson,COALESCE(authMode,'oauth'),COALESCE(authRevision,0),COALESCE(allowInsecureLocalTls,0),COALESCE(toolsJson,''),authStatus,authCredentialRef FROM mcp_server WHERE id=?1 AND enabled=1",
            [&tool.server_id],
            |row| Ok((row.get(0)?,row.get(1)?,row.get(2)?,row.get(3)?,row.get(4)?,row.get(5)?,row.get(6)?,row.get(7)?,row.get(8)?,row.get(9)?,row.get(10)?,row.get(11)?)),
        ).map_err(|_| "DSH MCP broker 服务器已停用或配置不可读".to_string())?;
            if !matches!(server_identity.1.as_str(), "stdio" | "http")
                || (server_identity.1 == "http"
                    && server_identity.6 != "none"
                    && server_identity.10.as_deref() != Some("authenticated"))
            {
                return Err("DSH MCP broker 传输未支持或尚未授权".into());
            }
            if server_identity.1 == "stdio" {
                if server_identity
                    .2
                    .as_deref()
                    .is_none_or(|command| command.trim().is_empty())
                    || serde_json::from_str::<Vec<String>>(
                        server_identity.3.as_deref().unwrap_or("[]"),
                    )
                    .is_err()
                    || serde_json::from_str::<BTreeMap<String, String>>(
                        server_identity.5.as_deref().unwrap_or("{}"),
                    )
                    .is_err()
                {
                    return Err("DSH MCP stdio 启动配置无效；未发布工具".into());
                }
            }
            let configuration_fingerprint = format!(
                "{:x}",
                sha2::Sha256::digest(
                    serde_json::to_vec(&server_identity).map_err(|_| "DSH MCP 配置摘要失败")?
                )
            );
            result.push(BrokerTool {
                server_id: tool.server_id,
                configuration_fingerprint,
                server_name,
                name,
                description: tool
                    .description
                    .unwrap_or_default()
                    .chars()
                    .take(1024)
                    .collect(),
                input_schema: schema,
            });
            if result.len() > 512 {
                return Err("DSH MCP broker 工具数量超过上限".into());
            }
        }
    }
    Ok(result)
}

pub(crate) fn wire_catalog(tools: &[BrokerTool]) -> Result<String, String> {
    let raw = serde_json::to_string(tools).map_err(|_| "DSH MCP broker 工具清单无法编码")?;
    // Windows environment values are bounded; never truncate a schema to fit.
    if raw.encode_utf16().count() > 30_000 {
        return Err("DSH MCP broker 清单超过环境容量；未启动工具".into());
    }
    Ok(raw)
}

pub(crate) fn wire_definitions(raw: &str) -> Result<Vec<Value>, String> {
    let tools: Vec<BrokerTool> =
        serde_json::from_str(raw).map_err(|_| "DSH MCP broker 工具清单格式无效".to_string())?;
    if tools.len() > 512 {
        return Err("DSH MCP broker 工具清单超过上限".into());
    }
    let mut seen = std::collections::HashSet::new();
    tools
        .into_iter()
        .map(|tool| {
            if tool.server_id.is_empty()
                || tool.configuration_fingerprint.len() != 64
                || !tool.configuration_fingerprint.bytes().all(|byte| byte.is_ascii_hexdigit())
                || tool.name.len() > 256
                || !tool.name.starts_with("mcp__nc-")
                || !tool.input_schema.is_object()
                || tool.input_schema["type"] != "object"
                || !seen.insert(tool.name.clone())
            {
                return Err("DSH MCP broker 清单身份或 schema 无效".into());
            }
            schema_supported(&tool.input_schema, 0)?;
            Ok(json!({"name":tool.name,"description":tool.description,"inputSchema":tool.input_schema}))
        })
        .collect()
}

pub(crate) fn resolve<'a>(tools: &'a [BrokerTool], name: &str) -> Option<&'a BrokerTool> {
    tools.iter().find(|tool| tool.name == name)
}

/// Revalidate cached server/tool/schema identity after human approval and immediately before
/// upstream transport. A changed or disabled MCP never receives the call.
pub(crate) fn unchanged(conn: &rusqlite::Connection, frozen: &BrokerTool) -> Result<(), String> {
    let now = snapshot(conn)?;
    if resolve(&now, &frozen.name) == Some(frozen) {
        Ok(())
    } else {
        Err("DSH_MCP_CONFIGURATION_CHANGED：工具配置已变化，未执行上游调用".into())
    }
}

pub(crate) fn permissions(tools: &[BrokerTool]) -> BTreeMap<String, String> {
    tools
        .iter()
        .map(|tool| (tool.name.clone(), "ask".into()))
        .collect()
}

pub(crate) fn reviewable_arguments(args: &Value) -> Result<(), String> {
    if !args.is_object()
        || serde_json::to_vec_pretty(args)
            .map_err(|_| "MCP 参数无法编码")?
            .len()
            > 16 * 1024
    {
        return Err("MCP 参数必须为可完整审阅的对象（最大 16 KiB）；上游未调用".into());
    }
    Ok(())
}

/// Deliberately bounded JSON-schema subset. Unsupported assertions / references are rejected,
/// never ignored or fetched from a network. Full-schema support is not claimed by this broker.
/// Numeric equality in const/enum/uniqueItems is intentionally unsupported: serde_json
/// representation equality is not JSON Schema numeric equality (1 equals 1.0).
fn contains_number(value: &Value) -> bool {
    match value {
        Value::Number(_) => true,
        Value::Array(items) => items.iter().any(contains_number),
        Value::Object(fields) => fields.values().any(contains_number),
        _ => false,
    }
}

fn equality_assertion(schema: &Value) -> bool {
    match schema {
        Value::Object(fields) => fields.iter().any(|(key, value)| {
            matches!(key.as_str(), "const" | "enum" | "uniqueItems") || equality_assertion(value)
        }),
        Value::Array(items) => items.iter().any(equality_assertion),
        _ => false,
    }
}

fn numeric_type(schema: &Value) -> bool {
    match schema {
        Value::Object(fields) => fields.iter().any(|(key, value)| {
            (key == "type"
                && (value == "number"
                    || value == "integer"
                    || value.as_array().is_some_and(|types| {
                        types.iter().any(|v| v == "number" || v == "integer")
                    })))
                || numeric_type(value)
        }),
        Value::Array(items) => items.iter().any(numeric_type),
        _ => false,
    }
}

fn schema_supported(schema: &Value, depth: usize) -> Result<(), String> {
    let fail = || "DSH MCP schema 未支持或格式无效；工具不可用".to_string();
    // Conservative by design: also reject numeric samples/annotations in a schema
    // with equality assertions, rather than silently approximate their semantics.
    if depth == 0 && equality_assertion(schema) && (contains_number(schema) || numeric_type(schema))
    {
        return Err("DSH MCP schema 数值相等断言未支持；工具不可用".into());
    }
    if depth > 24 {
        return Err(fail());
    }
    let object = schema.as_object().ok_or_else(fail)?;
    for (key, value) in object {
        match key.as_str() {
            "title" | "description" | "$schema" => {
                value.as_str().ok_or_else(fail)?;
            }
            "default" | "examples" | "deprecated" | "readOnly" | "writeOnly" | "const" => {}
            "type" => {
                let valid = |v: &Value| {
                    v.as_str().is_some_and(|t| {
                        matches!(
                            t,
                            "object"
                                | "array"
                                | "string"
                                | "integer"
                                | "number"
                                | "boolean"
                                | "null"
                        )
                    })
                };
                if !(valid(value)
                    || value
                        .as_array()
                        .is_some_and(|v| !v.is_empty() && v.iter().all(valid)))
                {
                    return Err(fail());
                }
            }
            "properties" => {
                for child in value.as_object().ok_or_else(fail)?.values() {
                    schema_supported(child, depth + 1)?;
                }
            }
            "required" => {
                if !value
                    .as_array()
                    .is_some_and(|v| v.iter().all(Value::is_string))
                {
                    return Err(fail());
                }
            }
            "additionalProperties" => {
                if !value.is_boolean() {
                    schema_supported(value, depth + 1)?;
                }
            }
            "items" | "not" => schema_supported(value, depth + 1)?,
            "allOf" | "anyOf" | "oneOf" => {
                let children = value
                    .as_array()
                    .filter(|v| !v.is_empty())
                    .ok_or_else(fail)?;
                for child in children {
                    schema_supported(child, depth + 1)?;
                }
            }
            "enum" => {
                value
                    .as_array()
                    .filter(|v| !v.is_empty())
                    .ok_or_else(fail)?;
            }
            "minLength" | "maxLength" | "minItems" | "maxItems" | "minProperties"
            | "maxProperties" => {
                value.as_u64().ok_or_else(fail)?;
            }
            "minimum" | "maximum" | "exclusiveMinimum" | "exclusiveMaximum" => {
                // This bounded evaluator does not approximate large integer boundaries as f64.
                if value
                    .as_f64()
                    .is_none_or(|n| n.abs() > 9_007_199_254_740_991.0)
                {
                    return Err(fail());
                }
            }
            "uniqueItems" => {
                value.as_bool().ok_or_else(fail)?;
            }
            _ => return Err(fail()),
        }
    }
    Ok(())
}

pub(crate) fn validate_arguments(tool: &BrokerTool, args: &Value) -> Result<(), String> {
    reviewable_arguments(args)?;
    schema_supported(&tool.input_schema, 0)?;
    // An open schema can admit numbers without declaring a numeric type. Reject
    // those actual inputs too, including numbers nested in arrays/objects.
    if equality_assertion(&tool.input_schema) && contains_number(args) {
        return Err("DSH MCP schema 数值相等断言未支持；上游未调用".into());
    }
    if schema_matches(&tool.input_schema, args) {
        Ok(())
    } else {
        Err("MCP 参数不符合启动时冻结 schema；上游未调用".into())
    }
}

fn schema_matches(schema: &Value, value: &Value) -> bool {
    let typed = |t: &str| match t {
        "object" => value.is_object(),
        "array" => value.is_array(),
        "string" => value.is_string(),
        "integer" => {
            value.is_i64() || value.is_u64() || value.as_f64().is_some_and(|n| n.fract() == 0.0)
        }
        "number" => value.is_number(),
        "boolean" => value.is_boolean(),
        "null" => value.is_null(),
        _ => false,
    };
    if let Some(t) = schema.get("type") {
        if !t.as_str().is_some_and(typed)
            && !t
                .as_array()
                .is_some_and(|a| a.iter().any(|t| t.as_str().is_some_and(typed)))
        {
            return false;
        }
    }
    if schema.get("const").is_some_and(|v| v != value)
        || schema
            .get("enum")
            .is_some_and(|v| !v.as_array().unwrap().contains(value))
    {
        return false;
    }
    for key in ["allOf", "anyOf", "oneOf"] {
        if let Some(choices) = schema.get(key).and_then(Value::as_array) {
            let matched = choices.iter().filter(|s| schema_matches(s, value)).count();
            if match key {
                "allOf" => matched != choices.len(),
                "anyOf" => matched == 0,
                _ => matched != 1,
            } {
                return false;
            }
        }
    }
    if schema.get("not").is_some_and(|s| schema_matches(s, value)) {
        return false;
    }
    let bounded = |min: &str, max: &str, n: usize| {
        !schema[min].as_u64().is_some_and(|m| (n as u64) < m)
            && !schema[max].as_u64().is_some_and(|m| (n as u64) > m)
    };
    if let Some(object) = value.as_object() {
        if !bounded("minProperties", "maxProperties", object.len()) {
            return false;
        }
        if schema["required"]
            .as_array()
            .is_some_and(|a| a.iter().any(|v| !object.contains_key(v.as_str().unwrap())))
        {
            return false;
        }
        for (key, v) in object {
            if let Some(child) = schema.get("properties").and_then(|p| p.get(key)) {
                if !schema_matches(child, v) {
                    return false;
                }
            } else if let Some(extra) = schema.get("additionalProperties") {
                if extra == false || (extra.is_object() && !schema_matches(extra, v)) {
                    return false;
                }
            }
        }
    }
    if let Some(array) = value.as_array() {
        if !bounded("minItems", "maxItems", array.len()) {
            return false;
        }
        if schema
            .get("items")
            .is_some_and(|s| array.iter().any(|v| !schema_matches(s, v)))
        {
            return false;
        }
        if schema["uniqueItems"] == true
            && array
                .iter()
                .enumerate()
                .any(|(i, v)| array[..i].contains(v))
        {
            return false;
        }
    }
    if let Some(s) = value.as_str() {
        if !bounded("minLength", "maxLength", s.chars().count()) {
            return false;
        }
    }
    if let Some(n) = value.as_f64() {
        if n.abs() > 9_007_199_254_740_991.0 {
            return false;
        }
        if schema["minimum"].as_f64().is_some_and(|m| n < m)
            || schema["maximum"].as_f64().is_some_and(|m| n > m)
            || schema["exclusiveMinimum"].as_f64().is_some_and(|m| n <= m)
            || schema["exclusiveMaximum"].as_f64().is_some_and(|m| n >= m)
        {
            return false;
        }
    }
    true
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn broker_wire_exports_only_names_schema_and_description() {
        let tool = BrokerTool {
            server_id: "opaque-db-id".into(),
            configuration_fingerprint: "a".repeat(64),
            server_name: "nc-files".into(),
            name: "mcp__nc-files__read_file".into(),
            description: "read file".into(),
            input_schema: json!({"type":"object","properties":{"path":{"type":"string"}},"required":["path"]}),
        };
        let raw = wire_catalog(&[tool]).unwrap();
        assert!(!raw.contains("command"));
        assert!(!raw.contains("env"));
        assert!(!raw.contains("url"));
        assert!(!raw.contains("token"));
        assert_eq!(
            wire_definitions(&raw).unwrap()[0]["name"],
            "mcp__nc-files__read_file"
        );
    }

    #[test]
    fn wire_catalog_rejects_malformed_and_duplicate_identity() {
        let tool = json!({"serverId":"s","configurationFingerprint":"a".repeat(64),"serverName":"nc-s","name":"mcp__nc-s__x","description":"","inputSchema":{"type":"object"}});
        assert_eq!(
            wire_definitions(&json!([tool.clone()]).to_string())
                .unwrap()
                .len(),
            1
        );
        assert!(wire_definitions(&json!([tool.clone(), tool]).to_string())
            .unwrap_err()
            .contains("身份或 schema"));
        assert!(wire_definitions("[] junk").is_err());
    }

    #[test]
    fn broker_arguments_enforce_reviewable_schema_without_fetching_refs() {
        let mut tool = BrokerTool {
            server_id: "s".into(),
            configuration_fingerprint: "a".repeat(64),
            server_name: "nc-s".into(),
            name: "mcp__nc-s__x".into(),
            description: "".into(),
            input_schema: json!({"type":"object","properties":{"path":{"type":"string","minLength":1},"count":{"type":"integer","minimum":1,"maximum":3}},"required":["path"],"additionalProperties":false}),
        };
        assert!(validate_arguments(&tool, &json!({"path":"fixture","count":2})).is_ok());
        for args in [
            json!({}),
            json!({"path":""}),
            json!({"path":true}),
            json!({"path":"ok","count":4}),
            json!({"path":"ok","extra":true}),
            json!([]),
            json!({"path":"x".repeat(16*1024)}),
        ] {
            assert!(validate_arguments(&tool, &args).is_err(), "{args}");
        }
        for schema in [
            json!({"type":"object","$ref":"https://example.invalid/schema"}),
            json!({"type":"object","properties":{"x":{"format":"uri"}}}),
            json!({"type":"object","properties":{"x":{"type":"string","pattern":".*"}}}),
        ] {
            tool.input_schema = schema;
            assert!(validate_arguments(&tool, &json!({})).is_err());
        }
    }

    #[test]
    fn broker_numeric_equality_assertions_fail_closed_for_all_representations() {
        let mut tool = BrokerTool {
            server_id: "s".into(),
            configuration_fingerprint: "a".repeat(64),
            server_name: "nc-s".into(),
            name: "mcp__nc-s__x".into(),
            description: "".into(),
            input_schema: json!({"type":"object"}),
        };
        for schema in [
            json!({"type":"object","properties":{"x":{"not":{"const":1}}}}),
            json!({"type":"object","properties":{"x":{"enum":[0,-0.0]}}}),
            json!({"type":"object","properties":{"x":{"type":"array","uniqueItems":true,"items":{"type":"integer"}}}}),
            json!({"type":"object","const":{"nested":[1.0]}}),
            json!({"type":"object","properties":{"x":{"enum":["safe"],"examples":[1]}}}),
        ] {
            tool.input_schema = schema;
            assert!(schema_supported(&tool.input_schema, 0).is_err());
            assert!(wire_definitions(&wire_catalog(&[tool.clone()]).unwrap()).is_err());
        }
        tool.input_schema = json!({"type":"object","properties":{"x":{"type":"array","uniqueItems":true,"items":{}}}});
        assert!(schema_supported(&tool.input_schema, 0).is_ok());
        for args in [
            json!({"x":[1,1.0]}),
            json!({"x":[0,-0.0]}),
            json!({"x":[{"nested":[1]},{"nested":[1.0]}]}),
        ] {
            assert!(validate_arguments(&tool, &args)
                .unwrap_err()
                .contains("数值相等"));
        }
        assert!(validate_arguments(&tool, &json!({"x":["a","b"]})).is_ok());
        assert!(validate_arguments(&tool, &json!({"x":["a","a"]})).is_err());
    }

    #[test]
    fn snapshot_freezes_mcp_configuration_and_rejects_changed_identity() {
        let conn = rusqlite::Connection::open_in_memory().unwrap();
        conn.execute_batch("CREATE TABLE mcp_server(id TEXT PRIMARY KEY,name TEXT,transport TEXT,command TEXT,argsJson TEXT,envJson TEXT,url TEXT,authMode TEXT,authRevision INTEGER,allowInsecureLocalTls INTEGER,toolsJson TEXT,enabled INTEGER,authStatus TEXT,authCredentialRef TEXT);")
            .unwrap();
        conn.execute("INSERT INTO mcp_server VALUES('s','files','stdio','C:/fixture/server.exe','[]','{}',NULL,'none',1,0,?1,1,'ready',NULL)", [r#"[{"name":"read_file","description":"read","inputSchema":{"type":"object","properties":{"path":{"type":"string"}},"required":["path"]}}]"#]).unwrap();
        let frozen = snapshot(&conn).unwrap();
        assert_eq!(frozen.len(), 1);
        assert_eq!(frozen[0].name, "mcp__nc-files__read_file");
        assert!(!wire_catalog(&frozen)
            .unwrap()
            .contains("C:/fixture/server.exe"));
        unchanged(&conn, &frozen[0]).unwrap();
        for change in [
            "command='C:/other/server.exe'",
            "envJson='{} changed'",
            "url='https://example.invalid/changed'",
            "authRevision=2",
            "authStatus='unauthenticated'",
            "authCredentialRef='other-secret-ref'",
            "toolsJson='[]'",
            "enabled=0",
            "id='replacement-id'",
        ] {
            conn.execute_batch("SAVEPOINT changed").unwrap();
            conn.execute(&format!("UPDATE mcp_server SET {change} WHERE id='s'"), [])
                .unwrap();
            assert!(unchanged(&conn, &frozen[0]).is_err(), "{change}");
            conn.execute_batch("ROLLBACK TO changed; RELEASE changed")
                .unwrap();
        }
        conn.execute("UPDATE mcp_server SET toolsJson='not-json'", [])
            .unwrap();
        assert!(snapshot(&conn).is_err());
    }
}
