//! CR-232：流程设计器的输入、输出和受管本地文件合同。
//!
//! 本模块只校验声明和执行产物，不改变旧节点协议；没有 `config.io` 的历史节点
//! 继续沿用原交接路径。
use super::{files, store, types::*};
use serde::Serialize;
use serde_json::Value;
use std::collections::BTreeSet;
use std::io::{Read, Write};
use std::path::{Path, PathBuf};
use tauri_plugin_dialog::DialogExt;

const KINDS: [&str; 4] = ["json", "document", "text", "memory"];
const FIELD_TYPES: [&str; 5] = ["string", "boolean", "number", "object", "array"];
const LAYERS: [&str; 6] = [
    "00-scan",
    "10-requirements",
    "20-review",
    "30-designs",
    "40-acceptance",
    "90-handoffs",
];
const FORMATS: [(&str, &str); 4] = [
    ("Markdown", ".md"),
    ("DOCX", ".docx"),
    ("PDF", ".pdf"),
    ("HTML", ".html"),
];

fn review_json_field_type(name: &str) -> Option<&'static str> {
    match name {
        "verdict" | "decision" | "rule" | "summary" => Some("string"),
        "passed" | "approved" | "ok" => Some("boolean"),
        "issues" | "dissent" | "votes" | "absentMembers" => Some("array"),
        "passCount" | "failCount" | "abstainCount" | "absentCount" | "validCount"
        | "memberCount" => Some("number"),
        _ => None,
    }
}

#[derive(Clone, Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct ImportedFile {
    pub path: String,
    pub name: String,
    pub size: u64,
}

fn valid_alias(text: &str) -> bool {
    let mut chars = text.chars();
    chars
        .next()
        .is_some_and(|first| first == '_' || first.is_ascii_alphabetic())
        && chars.all(|item| item == '_' || item.is_ascii_alphanumeric())
}

fn text_extension(path: &Path) -> bool {
    matches!(
        path.extension()
            .and_then(|value| value.to_str())
            .unwrap_or_default()
            .to_ascii_lowercase()
            .as_str(),
        "md" | "txt" | "json" | "csv" | "tsv" | "log" | "yaml" | "yml"
    )
}

fn reachable(definition: &FlowDefinition, from: &str, to: &str) -> bool {
    if from == to {
        return false;
    }
    let mut seen = BTreeSet::new();
    let mut pending = vec![from];
    while let Some(current) = pending.pop() {
        if !seen.insert(current) {
            continue;
        }
        for edge in definition
            .edges
            .iter()
            .filter(|edge| edge.from == current && edge.kind.as_deref() != Some("return"))
        {
            if edge.to == to {
                return true;
            }
            pending.push(&edge.to);
        }
    }
    false
}

fn outputs(node: &FlowNode) -> Option<&Vec<Value>> {
    node.config.get("io")?.get("outputs")?.as_array()
}

fn resolve_source<'a>(
    definition: &'a FlowDefinition,
    source: &'a Value,
) -> Result<(&'a FlowNode, &'a Value, Option<&'a Value>, &'a str), String> {
    let node_id = source
        .get("nodeId")
        .and_then(Value::as_str)
        .filter(|value| !value.is_empty())
        .ok_or("输入来源缺少节点身份")?;
    let port_id = source
        .get("portId")
        .and_then(Value::as_str)
        .filter(|value| !value.is_empty())
        .ok_or("输入来源缺少输出端口身份")?;
    let node = definition
        .nodes
        .iter()
        .find(|node| node.id == node_id)
        .ok_or("输入来源节点已移除")?;
    let port = outputs(node)
        .and_then(|items| items.iter().find(|port| port["id"] == port_id))
        .ok_or("输入来源输出端口已移除")?;
    let field_id = source.get("fieldId").and_then(Value::as_str);
    let field = match field_id {
        Some(field_id) if !field_id.is_empty() => Some(
            port.get("fields")
                .and_then(Value::as_array)
                .and_then(|items| items.iter().find(|field| field["id"] == field_id))
                .ok_or("输入来源字段已移除")?,
        ),
        _ => None,
    };
    let kind = field
        .and_then(|field| field.get("type"))
        .or_else(|| port.get("kind"))
        .and_then(Value::as_str)
        .ok_or("输入来源缺少类型声明")?;
    Ok((node, port, field, kind))
}

fn push_issue(
    issues: &mut Vec<ValidationIssue>,
    code: &str,
    focus: Option<String>,
    message: impl Into<String>,
) {
    issues.push(ValidationIssue {
        code: code.into(),
        message: message.into(),
        focus,
    });
}

/// 校验定义合同。只有显式携带 `config.io` 的节点进入新版规则，保证历史流程
/// 的自由文本交接和旧评审协议不受影响。
pub(crate) fn validate(definition: &FlowDefinition) -> Vec<ValidationIssue> {
    let mut issues = Vec::new();
    let planner_enabled = definition
        .nodes
        .iter()
        .find(|node| node.kind == "start")
        .and_then(|node| node.config.get("collaboration"))
        .and_then(|value| value.get("dynamic"))
        .and_then(Value::as_bool)
        == Some(true);

    for node in &definition.nodes {
        let Some(raw) = node.config.get("io") else {
            if node.config["coordinationRole"] == "planner" {
                push_issue(
                    &mut issues,
                    "PLANNER_IO",
                    Some(node.id.clone()),
                    "协调节点只能提交计划提案，不能声明业务输入输出",
                );
            }
            continue;
        };
        if !raw.is_object() || raw["version"] != 1 {
            push_issue(
                &mut issues,
                "IO_VERSION",
                Some(node.id.clone()),
                format!("节点「{}」的输入输出声明版本不受支持", node.title),
            );
            continue;
        }
        if !raw["inputs"].is_array() || !raw["outputs"].is_array() {
            push_issue(
                &mut issues,
                "IO_SHAPE",
                Some(node.id.clone()),
                format!("节点「{}」的 inputs 和 outputs 必须是数组", node.title),
            );
            continue;
        }
        let input_mode = raw["inputMode"].as_str().unwrap_or("declared");
        let output_mode = raw["outputMode"].as_str().unwrap_or("model");
        if !matches!(
            (input_mode, output_mode),
            ("declared", "model") | ("host", "host")
        ) {
            push_issue(
                &mut issues,
                "IO_MODE",
                Some(node.id.clone()),
                format!(
                    "节点「{}」的输入输出模式必须成对为 declared/model 或 host/host",
                    node.title
                ),
            );
        }

        let input_items = raw["inputs"].as_array().expect("checked array");
        let output_items = raw["outputs"].as_array().expect("checked array");
        let mut input_aliases = BTreeSet::new();
        let mut input_ids = BTreeSet::new();
        for input in input_items {
            let input_id = input["id"].as_str().unwrap_or_default();
            if input_id.trim().is_empty() || !input_ids.insert(input_id.to_string()) {
                push_issue(
                    &mut issues,
                    "IO_INPUT_ID",
                    Some(node.id.clone()),
                    format!("节点「{}」存在缺失或重复的输入身份", node.title),
                );
            }
            let alias = input["alias"].as_str().unwrap_or_default();
            if !valid_alias(alias) || !input_aliases.insert(alias.to_string()) {
                push_issue(
                    &mut issues,
                    "IO_INPUT_ALIAS",
                    Some(node.id.clone()),
                    format!("节点「{}」存在无效或重复的输入变量名", node.title),
                );
            }
            let kind = input["kind"].as_str().unwrap_or_default();
            if !KINDS.contains(&kind) {
                push_issue(
                    &mut issues,
                    "IO_INPUT_KIND",
                    Some(node.id.clone()),
                    format!("输入「{alias}」的类型不受支持"),
                );
            }
            let aggregation = input["aggregation"].as_str().unwrap_or_default();
            if !matches!(aggregation, "single" | "collect" | "first") {
                push_issue(
                    &mut issues,
                    "IO_INPUT_AGGREGATION",
                    Some(node.id.clone()),
                    format!("输入「{alias}」的聚合规则不受支持"),
                );
            }
            let sources = input["sources"].as_array().cloned().unwrap_or_default();
            if sources.is_empty() {
                push_issue(
                    &mut issues,
                    "IO_INPUT_SOURCE",
                    Some(node.id.clone()),
                    format!("输入「{alias}」尚未绑定上游来源"),
                );
            }
            if aggregation == "single" && sources.len() != 1 {
                push_issue(
                    &mut issues,
                    "IO_INPUT_SINGLE",
                    Some(node.id.clone()),
                    format!("单来源输入「{alias}」只能绑定一个来源"),
                );
            }
            let expected = input["expectedTypes"]
                .as_array()
                .cloned()
                .unwrap_or_default();
            if !sources.is_empty() && expected.len() != sources.len() {
                push_issue(
                    &mut issues,
                    "IO_INPUT_EXPECTED_SHAPE",
                    Some(node.id.clone()),
                    format!("输入「{alias}」的期望类型数量与来源数量不一致"),
                );
            }
            for (index, source) in sources.iter().enumerate() {
                let Ok((source_node, port, _field, source_kind)) =
                    resolve_source(definition, source)
                else {
                    push_issue(
                        &mut issues,
                        "IO_INPUT_SOURCE_INVALID",
                        Some(node.id.clone()),
                        format!("输入「{alias}」引用了已失效的来源"),
                    );
                    continue;
                };
                if !reachable(definition, &source_node.id, &node.id) {
                    push_issue(
                        &mut issues,
                        "IO_INPUT_SOURCE_SCOPE",
                        Some(node.id.clone()),
                        format!("输入「{alias}」的来源不是当前节点的可达上游"),
                    );
                }
                if source_node.config["coordinationRole"] == "planner"
                    || source.get("fieldId").and_then(Value::as_str).is_some()
                        && port["kind"] != "json"
                {
                    push_issue(
                        &mut issues,
                        "IO_INPUT_SOURCE_KIND",
                        Some(node.id.clone()),
                        format!("输入「{alias}」不能读取计划提案或非 JSON 字段"),
                    );
                }
                if port["kind"] != kind {
                    push_issue(
                        &mut issues,
                        "IO_INPUT_KIND_MISMATCH",
                        Some(node.id.clone()),
                        format!("输入「{alias}」的类型与上游输出不一致"),
                    );
                }
                if expected
                    .get(index)
                    .and_then(Value::as_str)
                    .is_some_and(|value| value != source_kind)
                {
                    push_issue(
                        &mut issues,
                        "IO_INPUT_TYPE_CHANGED",
                        Some(node.id.clone()),
                        format!("输入「{alias}」引用的字段类型已变化，请重新确认"),
                    );
                }
                if kind == "memory" {
                    let selected = input["layers"].as_array().cloned().unwrap_or_default();
                    let declared = port["layers"].as_array().cloned().unwrap_or_default();
                    let mut seen_layers = BTreeSet::new();
                    if selected.is_empty()
                        || selected.iter().any(|layer| {
                            !layer
                                .as_str()
                                .is_some_and(|layer| seen_layers.insert(layer.to_string()))
                        })
                        || selected.iter().any(|layer| {
                            !layer
                                .as_str()
                                .is_some_and(|layer| declared.iter().any(|value| value == layer))
                        })
                    {
                        push_issue(
                            &mut issues,
                            "IO_INPUT_MEMORY",
                            Some(node.id.clone()),
                            format!("输入「{alias}」选择了未声明或为空记忆层"),
                        );
                    }
                }
            }
        }

        let mut output_aliases = BTreeSet::new();
        let mut output_ids = BTreeSet::new();
        for port in output_items {
            let port_id = port["id"].as_str().unwrap_or_default();
            if port_id.trim().is_empty() || !output_ids.insert(port_id.to_string()) {
                push_issue(
                    &mut issues,
                    "IO_OUTPUT_ID",
                    Some(node.id.clone()),
                    format!("节点「{}」存在缺失或重复的输出端口身份", node.title),
                );
            }
            let alias = port["alias"].as_str().unwrap_or_default();
            if !valid_alias(alias) || !output_aliases.insert(alias.to_string()) {
                push_issue(
                    &mut issues,
                    "IO_OUTPUT_ALIAS",
                    Some(node.id.clone()),
                    format!("节点「{}」存在无效或重复的输出引用名", node.title),
                );
            }
            let name = port["name"].as_str().unwrap_or_default();
            if name.trim().is_empty() {
                push_issue(
                    &mut issues,
                    "IO_OUTPUT_NAME",
                    Some(node.id.clone()),
                    format!("节点「{}」存在未命名输出", node.title),
                );
            }
            let kind = port["kind"].as_str().unwrap_or_default();
            if !KINDS.contains(&kind) {
                push_issue(
                    &mut issues,
                    "IO_OUTPUT_KIND",
                    Some(node.id.clone()),
                    format!("输出「{name}」的类型不受支持"),
                );
            }
            let purpose = port["purpose"].as_str().unwrap_or_default();
            if kind == "memory" {
                let selected = port["layers"].as_array().cloned().unwrap_or_default();
                if purpose != "handoff"
                    || selected.is_empty()
                    || selected
                        .iter()
                        .any(|layer| !layer.as_str().is_some_and(|layer| LAYERS.contains(&layer)))
                {
                    push_issue(
                        &mut issues,
                        "IO_OUTPUT_MEMORY",
                        Some(node.id.clone()),
                        format!("运行记忆输出「{name}」必须是本次运行交接并选择有效层级"),
                    );
                }
            } else if !matches!(purpose, "intermediate" | "final") {
                push_issue(
                    &mut issues,
                    "IO_OUTPUT_PURPOSE",
                    Some(node.id.clone()),
                    format!("输出「{name}」必须声明中间产物或最终交付"),
                );
            }
            if kind == "json" {
                let fields = port["fields"].as_array().cloned().unwrap_or_default();
                if fields.is_empty() {
                    push_issue(
                        &mut issues,
                        "IO_OUTPUT_JSON",
                        Some(node.id.clone()),
                        format!("JSON 输出「{name}」至少需要一个字段"),
                    );
                }
                let mut seen = BTreeSet::new();
                let mut seen_ids = BTreeSet::new();
                for field in fields {
                    let field_id = field["id"].as_str().unwrap_or_default();
                    let field_name = field["name"].as_str().unwrap_or_default();
                    let field_type = field["type"].as_str().unwrap_or_default();
                    if field_id.trim().is_empty()
                        || !seen_ids.insert(field_id.to_string())
                        || !valid_alias(field_name)
                        || !seen.insert(field_name.to_string())
                        || !FIELD_TYPES.contains(&field_type)
                    {
                        push_issue(
                            &mut issues,
                            "IO_OUTPUT_FIELD",
                            Some(node.id.clone()),
                            format!("JSON 输出「{name}」存在无效、重复或类型不受支持的字段"),
                        );
                    }
                    if node.kind == "review"
                        && review_json_field_type(field_name) != Some(field_type)
                    {
                        push_issue(
                            &mut issues,
                            "IO_REVIEW_FIELD",
                            Some(node.id.clone()),
                            format!(
                                "评审节点 JSON 输出「{name}」的字段 {field_name} 不是宿主可汇总的评审字段，或类型不匹配"
                            ),
                        );
                    }
                }
            }
            if kind == "document" {
                let format = port["format"].as_str().unwrap_or("Markdown");
                let suffix = FORMATS
                    .iter()
                    .find(|(name, _)| *name == format)
                    .map(|(_, suffix)| *suffix);
                let raw_path = port["path"].as_str().unwrap_or_default();
                let normalized = raw_path.replace('\\', "/");
                let safe = !normalized.trim().is_empty()
                    && !normalized.starts_with('/')
                    && !normalized.contains(':')
                    && normalized
                        .split('/')
                        .all(|part| !part.is_empty() && part != "." && part != "..");
                if !safe
                    || suffix
                        .is_none_or(|suffix| !normalized.to_ascii_lowercase().ends_with(suffix))
                {
                    push_issue(
                        &mut issues,
                        "IO_OUTPUT_PATH",
                        Some(node.id.clone()),
                        format!("文档输出「{name}」需要安全的相对路径和匹配扩展名"),
                    );
                }
                if port
                    .get("location")
                    .and_then(Value::as_str)
                    .is_some_and(|location| !matches!(location, "run" | "project"))
                {
                    push_issue(
                        &mut issues,
                        "IO_OUTPUT_LOCATION",
                        Some(node.id.clone()),
                        format!("文档输出「{name}」的保存范围必须是本次运行或项目"),
                    );
                }
                if node.kind == "review" && !matches!(format, "Markdown" | "HTML") {
                    push_issue(
                        &mut issues,
                        "IO_REVIEW_FORMAT",
                        Some(node.id.clone()),
                        format!(
                            "评审节点由宿主汇总成员意见，文档输出「{name}」仅支持 Markdown 或 HTML"
                        ),
                    );
                }
            }
        }

        if output_mode != "host"
            && !output_items.is_empty()
            && (node.config.get("resultAction").is_some()
                || node
                    .config
                    .get("reverseContract")
                    .is_some_and(|value| value.as_str().is_some_and(|value| !value.is_empty())))
        {
            push_issue(
                &mut issues,
                "IO_LEGACY_OUTPUT_CONFLICT",
                Some(node.id.clone()),
                format!(
                    "节点「{}」的专用结果动作会重写输出正文；必须显式使用 host/host 投影，不能套用普通模型输出端口",
                    node.title
                ),
            );
        }
        if node
            .config
            .get("inputFiles")
            .is_some_and(|value| !value.is_array())
        {
            push_issue(
                &mut issues,
                "IO_LOCAL_FILES",
                Some(node.id.clone()),
                format!("节点「{}」的本地文件引用必须是数组", node.title),
            );
        }

        if node.config["coordinationRole"] == "planner" {
            if !planner_enabled || node.kind != "exec" || !output_items.is_empty() {
                push_issue(
                    &mut issues,
                    "PLANNER_OUTPUT",
                    Some(node.id.clone()),
                    "协调节点只能用于已授权的 AI 执行，并且不能声明业务输出",
                );
            }
        }
    }
    issues
}

fn pick_source(app: &tauri::AppHandle) -> Result<Option<PathBuf>, String> {
    let picked = app
        .dialog()
        .file()
        .set_title("选择要导入流程的本机文本文件")
        .add_filter(
            "文本资料",
            &["md", "txt", "json", "csv", "tsv", "log", "yaml", "yml"],
        )
        .blocking_pick_file();
    match picked {
        None => Ok(None),
        Some(file) => file
            .into_path()
            .map(Some)
            .map_err(|_| "无法读取所选文件路径".to_string()),
    }
}

/// 将用户明确选择的本机 UTF-8 文本复制到项目受管目录。目标采用内容前缀且
/// `create_new` 写入，不覆盖已有文件；返回值是项目相对路径。
pub(crate) fn import_file(
    app: &tauri::AppHandle,
    project_id: &str,
) -> Result<Option<ImportedFile>, String> {
    let root_path = super::with_conn(|conn| store::project(conn, project_id, None))?;
    let Some(source) = pick_source(app)? else {
        return Ok(None);
    };
    if !text_extension(&source) {
        return Err(
            "config_missing：请选择 Markdown、纯文本、JSON、CSV、YAML 等 UTF-8 文本文件".into(),
        );
    }
    let metadata =
        std::fs::metadata(&source).map_err(|_| "permission_denied：无法读取所选本机文件")?;
    if !metadata.is_file() || metadata.len() > 512 * 1024 {
        return Err("config_missing：单个本机文件须为不超过 512 KiB 的 UTF-8 文本".into());
    }
    let mut bytes = Vec::new();
    std::fs::File::open(&source)
        .map_err(|_| "permission_denied：无法读取所选本机文件")?
        .take(512 * 1024 + 1)
        .read_to_end(&mut bytes)
        .map_err(|_| "permission_denied：读取本机文件失败")?;
    if bytes.len() > 512 * 1024 {
        return Err("config_missing：本机文件读取期间超过 512 KiB".into());
    }
    let text = String::from_utf8(bytes.clone())
        .map_err(|_| "config_missing：本机文件不是有效的 UTF-8 文本")?;
    let name = source
        .file_name()
        .and_then(|name| name.to_str())
        .filter(|name| !name.trim().is_empty())
        .ok_or("config_missing：无法识别文件名")?
        .to_string();
    let root = files::root(&root_path)?;
    let directory = files::ensure_directory(&root, Path::new(".nestcraft/orchestration-inputs"))?;
    let prefix: String = store::hash(&text).chars().take(16).collect();
    let target = directory.join(format!("{prefix}-{name}"));
    if target.exists() {
        let metadata = std::fs::symlink_metadata(&target)
            .map_err(|_| "permission_denied：无法核对受管附件")?;
        if !metadata.is_file() || files::is_link_metadata(&metadata) {
            return Err("permission_denied：受管附件路径不是普通文件".into());
        }
    } else {
        let mut output = std::fs::OpenOptions::new()
            .write(true)
            .create_new(true)
            .open(&target)
            .map_err(|_| "permission_denied：无法写入项目受管附件")?;
        output
            .write_all(&bytes)
            .and_then(|_| output.flush())
            .map_err(|_| "permission_denied：写入项目受管附件失败")?;
    }
    let relative = target
        .strip_prefix(&root)
        .map_err(|_| "permission_denied：受管附件越界")?
        .to_string_lossy()
        .replace('\\', "/");
    Ok(Some(ImportedFile {
        path: relative,
        name,
        size: bytes.len() as u64,
    }))
}

#[cfg(test)]
mod tests {
    use super::*;
    use serde_json::json;

    fn json_port() -> Value {
        json!({
            "id":"decision-port",
            "name":"决策",
            "alias":"decision",
            "kind":"json",
            "purpose":"intermediate",
            "required":true,
            "fields":[
                {"id":"review-field","name":"needs_review","type":"boolean","required":true}
            ]
        })
    }

    fn definition(consumer_input: Value) -> FlowDefinition {
        FlowDefinition {
            schema_version: 1,
            direction: "forward".into(),
            origin: "manual".into(),
            nodes: vec![
                FlowNode {
                    id: "producer".into(),
                    kind: "exec".into(),
                    title: "分析".into(),
                    x: 0.0,
                    y: 0.0,
                    config: json!({"io":{"version":1,"inputs":[],"outputs":[json_port()]}}),
                },
                FlowNode {
                    id: "consumer".into(),
                    kind: "exec".into(),
                    title: "消费".into(),
                    x: 0.0,
                    y: 100.0,
                    config: json!({"io":{
                        "version":1,
                        "inputs":[consumer_input],
                        "outputs":[]
                    }}),
                },
            ],
            edges: vec![FlowEdge {
                id: "edge-1".into(),
                from: "producer".into(),
                to: "consumer".into(),
                condition: None,
                kind: None,
            }],
        }
    }

    #[test]
    fn json_field_binding_keeps_the_port_kind_and_scalar_type() {
        let input = json!({
            "id":"review-input",
            "alias":"needs_review",
            "kind":"json",
            "required":true,
            "aggregation":"single",
            "sources":[{
                "nodeId":"producer",
                "portId":"decision-port",
                "fieldId":"review-field"
            }],
            "expectedTypes":["boolean"]
        });
        assert!(validate(&definition(input)).is_empty());
    }

    #[test]
    fn unreachable_source_and_type_drift_block_save() {
        let mut def = definition(json!({
            "id":"review-input",
            "alias":"needs_review",
            "kind":"json",
            "required":true,
            "aggregation":"single",
            "sources":[{
                "nodeId":"producer",
                "portId":"decision-port",
                "fieldId":"review-field"
            }],
            "expectedTypes":["string"]
        }));
        def.edges.clear();
        let codes: BTreeSet<_> = validate(&def).into_iter().map(|issue| issue.code).collect();
        assert!(codes.contains("IO_INPUT_SOURCE_SCOPE"));
        assert!(codes.contains("IO_INPUT_TYPE_CHANGED"));
    }

    #[test]
    fn duplicate_stable_ids_and_unsafe_document_paths_are_rejected() {
        let mut def = definition(json!({
            "id":"same",
            "alias":"one",
            "kind":"json",
            "required":true,
            "aggregation":"single",
            "sources":[{
                "nodeId":"producer",
                "portId":"decision-port",
                "fieldId":"review-field"
            }],
            "expectedTypes":["boolean"]
        }));
        def.nodes[1].config["io"]["inputs"]
            .as_array_mut()
            .unwrap()
            .push(json!({
                "id":"same",
                "alias":"two",
                "kind":"json",
                "required":true,
                "aggregation":"single",
                "sources":[{
                    "nodeId":"producer",
                    "portId":"decision-port",
                    "fieldId":"review-field"
                }],
                "expectedTypes":["boolean"]
            }));
        def.nodes[1].config["io"]["outputs"] = json!([{
            "id":"output-1",
            "name":"报告",
            "alias":"report",
            "kind":"document",
            "purpose":"final",
            "required":true,
            "format":"Markdown",
            "location":"run",
            "path":"../secret.md"
        }]);
        let codes: BTreeSet<_> = validate(&def).into_iter().map(|issue| issue.code).collect();
        assert!(codes.contains("IO_INPUT_ID"));
        assert!(codes.contains("IO_OUTPUT_PATH"));
    }

    #[test]
    fn legacy_result_actions_cannot_be_silently_reinterpreted_as_io_outputs() {
        let mut def = definition(json!({
            "id":"input-1",
            "alias":"in",
            "kind":"json",
            "required":true,
            "aggregation":"single",
            "sources":[{
                "nodeId":"producer",
                "portId":"decision-port",
                "fieldId":"review-field"
            }],
            "expectedTypes":["boolean"]
        }));
        def.nodes[1].config["resultAction"] = json!("write-design-documents");
        def.nodes[1].config["io"]["outputs"] = json!([json_port()]);
        assert!(validate(&def)
            .iter()
            .any(|issue| issue.code == "IO_LEGACY_OUTPUT_CONFLICT"));
    }

    #[test]
    fn host_result_actions_require_paired_mode_and_do_not_trigger_model_conflict() {
        let mut def = definition(json!({
            "id":"input-1",
            "alias":"in",
            "kind":"json",
            "required":true,
            "aggregation":"single",
            "sources":[{
                "nodeId":"producer",
                "portId":"decision-port",
                "fieldId":"review-field"
            }],
            "expectedTypes":["boolean"]
        }));
        def.nodes[1].config["resultAction"] = json!("write-design-documents");
        def.nodes[1].config["io"] = json!({
            "version":1,
            "inputMode":"host",
            "outputMode":"host",
            "inputs":[],
            "outputs":[{
                "id":"host-doc",
                "name":"宿主文档",
                "alias":"document_projection",
                "kind":"document",
                "purpose":"final",
                "required":true,
                "format":"Markdown",
                "location":"run",
                "path":"host/document.md"
            }]
        });
        assert!(validate(&def).is_empty());
        def.nodes[1].config["io"]["outputMode"] = json!("model");
        assert!(validate(&def).iter().any(|issue| issue.code == "IO_MODE"));
    }
}
