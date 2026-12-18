use serde_json::{json, Value};
use std::collections::HashSet;

const MAX_NODES: usize = 300;
const MAX_NODE_BYTES: usize = 13 * 1024;

fn compact_whitespace(raw: &str) -> String {
    if !raw.chars().any(|c| c == '\n' || c == '\r' || c == '\t') && !raw.contains("  ") {
        return raw.to_string();
    }
    raw.split_whitespace().collect::<Vec<_>>().join(" ")
}

pub(super) fn project(tree: &Value) -> Result<(Vec<Value>, HashSet<i64>, bool), String> {
    let source = tree["nodes"].as_array().ok_or("snapshot_unavailable")?;
    let mut nodes = Vec::new();
    let mut ids = HashSet::new();
    let mut bytes = 2;
    let mut truncated = false;
    for node in source.iter().filter(|node| node["ignored"] != true) {
        let role = node
            .pointer("/role/value")
            .and_then(Value::as_str)
            .unwrap_or("");
        let raw_name = node
            .pointer("/name/value")
            .and_then(Value::as_str)
            .unwrap_or("");
        let name = compact_whitespace(raw_name);
        let id = node["backendDOMNodeId"].as_i64();
        let is_interactive = matches!(
            role,
            "textbox"
                | "searchbox"
                | "button"
                | "link"
                | "checkbox"
                | "combobox"
                | "radio"
                | "switch"
                | "tab"
                | "menuitem"
                | "slider"
                | "spinbutton"
        );
        if name.is_empty() && !is_interactive {
            continue;
        }
        let mut row = json!({"role":role.chars().take(40).collect::<String>(),"name":name.chars().take(120).collect::<String>()});
        if let Some(id) = id {
            row["ref"] = json!(id);
        }
        // 非密码输入控件附带紧凑当前值摘要，减少 Agent 盲填与重复确认轮次
        if matches!(role, "textbox" | "searchbox" | "combobox" | "spinbutton") {
            let is_password = node["properties"]
                .as_array()
                .is_some_and(|props| {
                    props.iter().any(|p| {
                        (p["name"] == "protected" && p["value"]["value"] == true)
                            || (p["name"] == "inputType" && p["value"]["value"] == "password")
                    })
                });
            if !is_password {
                if let Some(val) = node
                    .pointer("/value/value")
                    .and_then(Value::as_str)
                    .filter(|s| !s.is_empty())
                {
                    row["value"] = json!(compact_whitespace(val).chars().take(64).collect::<String>());
                }
            }
        }
        let mut states = Vec::new();
        if let Some(properties) = node["properties"].as_array() {
            for property in properties {
                if let Some(
                    key @ ("disabled" | "checked" | "expanded" | "selected" | "readonly"
                    | "required"),
                ) = property["name"].as_str()
                {
                    let value = &property["value"]["value"];
                    if value.is_boolean()
                        || matches!(value.as_str(), Some("true" | "false" | "mixed"))
                    {
                        states.push(json!({"name":key,"value":{"value":value}}));
                    }
                }
            }
        }
        if !states.is_empty() {
            row["properties"] = json!(states);
        }
        let cost = row.to_string().len() + 1;
        if nodes.len() == MAX_NODES || bytes + cost > MAX_NODE_BYTES {
            truncated = true;
            break;
        }
        if let Some(id) = id {
            ids.insert(id);
        }
        bytes += cost;
        nodes.push(row);
    }
    Ok((nodes, ids, truncated))
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn sidebar_snapshot_caps_payload_and_does_not_issue_hidden_refs() {
        let source: Vec<_> = (1..=500).map(|id| json!({"backendDOMNodeId":id,"role":{"value":"button"},
            "name":{"value":"测".repeat(200)},"properties":[{"name":"disabled","value":{"value":true}},
                {"name":"description","value":{"value":"not included"}}]})).collect();
        let (nodes, refs, truncated) = project(&json!({"nodes":source})).unwrap();
        assert!(truncated);
        assert!(json!(nodes).to_string().len() <= MAX_NODE_BYTES);
        assert_eq!(nodes.len(), refs.len());
        assert!(!refs.contains(&500));
        assert_eq!(nodes[0]["properties"][0]["name"], "disabled");
        assert_eq!(nodes[0]["properties"][0]["value"]["value"], true);
        assert_eq!(nodes[0]["properties"].as_array().unwrap().len(), 1);
    }
}
