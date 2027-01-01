//! CR-232：类型化出线条件。旧 true/false 与受限退回边保持原解释。
use super::{normal_reachable, FlowDefinition, FlowEdge, FlowNode, NodeRun};
use serde::Deserialize;
use serde_json::{Number, Value};
use std::cmp::Ordering;

#[derive(Debug, Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
struct Source {
    node_id: String,
    port_id: String,
    field_id: String,
}
#[derive(Debug, Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
struct Condition {
    version: u32,
    #[serde(default)]
    fallback: bool,
    source: Option<Source>,
    expected_type: Option<String>,
    op: Option<String>,
    value: Option<String>,
}

/// 任一结构化出线即启用新版合同，混入旧 true/false 必须显式修正。
pub(crate) fn uses_edge_conditions(def: &FlowDefinition, node: &FlowNode) -> bool {
    node.kind == "branch"
        && !node.is_parallel_branch()
        && (node.config["conditionMode"] == "edges"
            || def.edges.iter().any(|edge| {
                edge.from == node.id
                    && edge
                        .condition
                        .as_deref()
                        .is_some_and(|text| text.trim_start().starts_with('{'))
            }))
}
fn parse(edge: &FlowEdge) -> Result<Condition, String> {
    let text = edge
        .condition
        .as_deref()
        .ok_or("出线缺少条件，请配置条件或默认路径")?;
    if text.len() > 16 * 1024 {
        return Err("出线条件超出大小上限".into());
    }
    let condition: Condition =
        serde_json::from_str(text).map_err(|_| "出线条件格式无效，请重新配置")?;
    if condition.version != 1 {
        return Err("出线条件版本不受支持，请保留原配置并核对版本".into());
    }
    Ok(condition)
}
struct Field<'a> {
    source: &'a FlowNode,
    alias: &'a str,
    name: &'a str,
    kind: &'a str,
}
fn field<'a>(
    def: &'a FlowDefinition,
    branch: &FlowNode,
    source: &Source,
) -> Result<Field<'a>, String> {
    if source.node_id.is_empty()
        || source.port_id.is_empty()
        || source.field_id.is_empty()
        || source.node_id == branch.id
        || !normal_reachable(def, &source.node_id, &branch.id)
    {
        return Err("条件必须引用可达上游的 JSON 标量字段".into());
    }
    let node = def
        .nodes
        .iter()
        .find(|node| node.id == source.node_id)
        .ok_or("条件来源节点已移除，请重新绑定")?;
    if node.config["coordinationRole"] == "planner" {
        return Err("计划提案不能用作业务分支条件".into());
    }
    if node.config["io"]["version"] != 1 {
        return Err("条件来源没有受支持的输出声明，请重新绑定".into());
    }
    let ports = node.config["io"]["outputs"]
        .as_array()
        .ok_or("条件来源缺少输出声明")?;
    let port = ports
        .iter()
        .find(|port| port["id"].as_str() == Some(source.port_id.as_str()))
        .ok_or("条件来源输出已移除，请重新绑定")?;
    if port["kind"] != "json" {
        return Err("条件只能使用 JSON 标量字段，不能比较文档或记忆正文".into());
    }
    let alias = port["alias"]
        .as_str()
        .filter(|alias| !alias.is_empty())
        .ok_or("条件来源输出缺少引用名")?;
    let fields = port["fields"]
        .as_array()
        .ok_or("条件来源缺少 JSON 字段声明")?;
    let declared = fields
        .iter()
        .find(|field| field["id"].as_str() == Some(source.field_id.as_str()))
        .ok_or("条件来源字段已移除，请重新绑定")?;
    let name = declared["name"]
        .as_str()
        .filter(|name| !name.is_empty())
        .ok_or("条件来源字段缺少名称")?;
    let kind = declared["type"].as_str().ok_or("条件来源字段缺少类型")?;
    if !matches!(kind, "boolean" | "number" | "string") {
        return Err("条件只能引用布尔、数值或字符串字段".into());
    }
    Ok(Field {
        source: node,
        alias,
        name,
        kind,
    })
}
fn wanted(condition: &Condition, kind: &str) -> Result<Value, String> {
    if condition.expected_type.as_deref() != Some(kind) {
        return Err("条件字段类型已变化，请按新类型重设条件".into());
    }
    let op = condition.op.as_deref().ok_or("请选择条件比较方式")?;
    if !matches!(op, "eq" | "ne" | "gte" | "contains")
        || (op == "gte" && kind != "number")
        || (op == "contains" && kind != "string")
    {
        return Err("比较方式不支持当前字段类型".into());
    }
    let value = condition.value.as_deref().ok_or("请填写条件比较值")?;
    let parsed = match kind {
        "string" => Value::String(value.to_string()),
        "number" | "boolean" => {
            serde_json::from_str(value.trim()).map_err(|_| "条件值与字段类型不匹配")?
        }
        _ => return Err("条件字段类型不受支持".into()),
    };
    if !matches!(
        (kind, &parsed),
        ("string", Value::String(_)) | ("boolean", Value::Bool(_)) | ("number", Value::Number(_))
    ) {
        return Err("条件值与字段类型不匹配".into());
    }
    Ok(parsed)
}

pub(crate) fn validate_edge_conditions(
    def: &FlowDefinition,
    branch: &FlowNode,
) -> Vec<(String, String)> {
    let edges: Vec<_> = def
        .edges
        .iter()
        .filter(|edge| edge.from == branch.id)
        .collect();
    let mut issues = Vec::new();
    if edges.len() < 2 {
        issues.push((branch.id.clone(), "条件网关至少需要两条出线".into()));
    }
    let mut fallbacks = 0;
    let mut returns = 0;
    let has_return = edges.iter().any(|edge| edge.is_return());
    for edge in edges {
        let result = (|| {
            let condition = parse(edge)?;
            if edge.is_return() {
                returns += 1;
                if condition.fallback {
                    return Err("退回线不能设为默认分支".into());
                }
                if returns > 1 {
                    return Err("同一条件网关最多只能配置一条退回线".into());
                }
            }
            if condition.fallback {
                fallbacks += 1;
                return Ok(());
            }
            let source = condition.source.as_ref().ok_or("请选择条件来源字段")?;
            let declared = field(def, branch, source)?;
            wanted(&condition, declared.kind)?;
            Ok::<(), String>(())
        })();
        if let Err(error) = result {
            issues.push((edge.id.clone(), error));
        }
    }
    if fallbacks != 1 {
        issues.push((branch.id.clone(), "条件网关必须有且仅有一条默认分支".into()));
    }
    if has_return && returns == 0 {
        issues.push((branch.id.clone(), "退回线条件无效，请重新配置".into()));
    }
    issues
}

/// 不通过 f64 比较整数，避免 2^53 以上的不同整数被错误视作相等。
fn decimal(number: &Number) -> (bool, String, i32) {
    let text = number.to_string();
    let negative = text.starts_with('-');
    let unsigned = text.trim_start_matches('-');
    let (mantissa, exp) = unsigned
        .split_once(['e', 'E'])
        .map_or((unsigned, 0), |(m, e)| (m, e.parse::<i32>().unwrap_or(0)));
    let fraction = mantissa
        .split_once('.')
        .map_or(0, |(_, fraction)| fraction.len()) as i32;
    let digits = mantissa
        .replace('.', "")
        .trim_start_matches('0')
        .to_string();
    if digits.is_empty() {
        return (false, "0".into(), 0);
    }
    let count = digits.len() - digits.trim_end_matches('0').len();
    (
        negative,
        digits.trim_end_matches('0').to_string(),
        exp - fraction + count as i32,
    )
}
fn numeric_cmp(a: &Number, b: &Number) -> Ordering {
    let (negative_a, a, exp_a) = decimal(a);
    let (negative_b, b, exp_b) = decimal(b);
    if negative_a != negative_b {
        return if negative_a {
            Ordering::Less
        } else {
            Ordering::Greater
        };
    }
    if a == "0" || b == "0" {
        return if a == b {
            Ordering::Equal
        } else if a == "0" {
            Ordering::Less
        } else {
            Ordering::Greater
        };
    }
    let magnitude = (a.len() as i32 + exp_a).cmp(&(b.len() as i32 + exp_b));
    let ordering = if magnitude != Ordering::Equal {
        magnitude
    } else {
        a.bytes()
            .chain(std::iter::repeat(b'0'))
            .take(a.len().max(b.len()))
            .cmp(
                b.bytes()
                    .chain(std::iter::repeat(b'0'))
                    .take(a.len().max(b.len())),
            )
    };
    if negative_a {
        ordering.reverse()
    } else {
        ordering
    }
}
fn compare(actual: &Value, expected: &Value, op: &str) -> Result<bool, String> {
    let equal = match (actual, expected) {
        (Value::Number(a), Value::Number(b)) => numeric_cmp(a, b) == Ordering::Equal,
        (Value::Bool(a), Value::Bool(b)) => a == b,
        (Value::String(a), Value::String(b)) => a == b,
        _ => return Err("条件实际值与声明类型不符，暂停判断".into()),
    };
    match op {
        "eq" => Ok(equal),
        "ne" => Ok(!equal),
        "gte" => match (actual, expected) {
            (Value::Number(a), Value::Number(b)) => Ok(numeric_cmp(a, b) != Ordering::Less),
            _ => Err("数值比较需要数值字段".into()),
        },
        "contains" => match (actual, expected) {
            (Value::String(a), Value::String(b)) => Ok(a.contains(b)),
            _ => Err("包含比较需要字符串字段".into()),
        },
        _ => Err("条件比较方式不受支持".into()),
    }
}

/// 全部条件先通过合同校验；来源缺失、未激活或类型不符都不能降为默认路径。
pub(crate) fn select_edge_condition(
    def: &FlowDefinition,
    branch: &FlowNode,
    nodes: &[NodeRun],
) -> Result<String, String> {
    select_edge_condition_at(std::path::Path::new("."), def, branch, nodes)
}

pub(crate) fn select_edge_condition_at(
    root: &std::path::Path,
    def: &FlowDefinition,
    branch: &FlowNode,
    nodes: &[NodeRun],
) -> Result<String, String> {
    if let Some((_, error)) = validate_edge_conditions(def, branch).into_iter().next() {
        return Err(error);
    }
    let mut fallback = None;
    for edge in def.edges.iter().filter(|edge| edge.from == branch.id) {
        let condition = parse(edge)?;
        if condition.fallback {
            fallback = Some(edge.id.clone());
            continue;
        }
        let source = condition.source.as_ref().ok_or("请选择条件来源字段")?;
        let declared = field(def, branch, source)?;
        let producer = nodes
            .iter()
            .filter(|node| node.node_id == declared.source.id)
            .max_by_key(|node| node.attempt)
            .ok_or("条件来源没有本次运行的有效生产尝试")?;
        if producer.status != "succeeded" {
            return Err("条件来源未成功或分支未激活，暂停判断".into());
        }
        let output_text = producer.output.as_deref().ok_or("条件来源尚未产出")?;
        let artifact = producer
            .artifact
            .as_ref()
            .ok_or("条件来源缺少冻结产物回执")?;
        let actual = if declared.source.config["io"]["outputMode"].as_str() == Some("host") {
            let (value, projection_path, projection_hash) =
                crate::commands::orchestration::designer_host_io::read_port(
                    root,
                    artifact,
                    &source.port_id,
                )?;
            if artifact["io"]["projectionPath"].as_str() != Some(projection_path.as_str())
                || artifact["io"]["projectionHash"].as_str() != Some(projection_hash.as_str())
                || artifact["io"]["sourceOutputHash"].as_str()
                    != Some(super::store::hash(output_text).as_str())
            {
                return Err("条件来源宿主投影回执不一致，暂停判断".into());
            }
            if !artifact["io"]["ports"].as_array().is_some_and(|ports| {
                ports
                    .iter()
                    .any(|port| port["portId"].as_str() == Some(source.port_id.as_str()))
            }) {
                return Err("条件来源缺少该端口的实际冻结回执，暂停判断".into());
            }
            value
                .get(declared.name)
                .cloned()
                .ok_or("条件来源缺少声明字段，暂停判断")?
        } else {
            if artifact["io"]["envelopeHash"].as_str()
                != Some(super::store::hash(output_text).as_str())
            {
                return Err("条件来源封套与冻结回执不一致，暂停判断".into());
            }
            if !artifact["io"]["ports"].as_array().is_some_and(|ports| {
                ports
                    .iter()
                    .any(|port| port["portId"].as_str() == Some(source.port_id.as_str()))
            }) {
                return Err("条件来源缺少该端口的实际冻结回执，暂停判断".into());
            }
            let body: Value =
                serde_json::from_str(output_text).map_err(|_| "条件来源没有结构化输出")?;
            body.get("outputs")
                .and_then(|outputs| outputs.get(declared.alias))
                .and_then(|port| port.get(declared.name))
                .cloned()
                .ok_or("条件来源缺少声明字段，暂停判断")?
        };
        let expected = wanted(&condition, declared.kind)?;
        if compare(
            &actual,
            &expected,
            condition.op.as_deref().ok_or("请选择条件比较方式")?,
        )? {
            return Ok(edge.id.clone());
        }
    }
    fallback.ok_or_else(|| "未找到默认分支".into())
}

#[cfg(test)]
mod tests {
    use super::*;
    use serde_json::json;

    fn definition() -> FlowDefinition {
        let conditional = json!({
            "version":1,
            "source":{"nodeId":"producer","portId":"port-decision","fieldId":"field-needs-review"},
            "expectedType":"boolean",
            "op":"eq",
            "value":"true"
        });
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
                    config: json!({"io":{
                        "version":1,
                        "inputs":[],
                        "outputs":[{
                            "id":"port-decision",
                            "name":"决策",
                            "alias":"decision",
                            "kind":"json",
                            "purpose":"intermediate",
                            "required":true,
                            "fields":[
                                {"id":"field-needs-review","name":"needs_review","type":"boolean","required":true}
                            ]
                        }]
                    }}),
                },
                FlowNode {
                    id: "gateway".into(),
                    kind: "branch".into(),
                    title: "要复核吗".into(),
                    x: 0.0,
                    y: 100.0,
                    config: json!({"mode":"conditional","conditionMode":"edges"}),
                },
                FlowNode {
                    id: "review".into(),
                    kind: "exec".into(),
                    title: "复核".into(),
                    x: 0.0,
                    y: 200.0,
                    config: json!({}),
                },
                FlowNode {
                    id: "normal".into(),
                    kind: "exec".into(),
                    title: "常规".into(),
                    x: 200.0,
                    y: 200.0,
                    config: json!({}),
                },
            ],
            edges: vec![
                FlowEdge {
                    id: "edge-producer-gateway".into(),
                    from: "producer".into(),
                    to: "gateway".into(),
                    condition: None,
                    kind: None,
                },
                FlowEdge {
                    id: "edge-review".into(),
                    from: "gateway".into(),
                    to: "review".into(),
                    condition: Some(conditional.to_string()),
                    kind: None,
                },
                FlowEdge {
                    id: "edge-normal".into(),
                    from: "gateway".into(),
                    to: "normal".into(),
                    condition: Some(r#"{"version":1,"fallback":true}"#.into()),
                    kind: None,
                },
            ],
        }
    }

    fn producer(output: &str, status: &str) -> NodeRun {
        serde_json::from_value(json!({
            "id":"producer-run",
            "nodeId":"producer",
            "title":"分析",
            "type":"exec",
            "status":status,
            "attempt":2,
            "consumed":[],
            "usage":{},
            "output":output,
            "config":{},
            "artifact":{
                "kind":"handoff",
                "io":{
                    "version":1,
                    "envelopeHash":super::super::store::hash(output),
                    "ports":[{"portId":"port-decision"}]
                }
            }
        }))
        .unwrap()
    }

    #[test]
    fn typed_edge_uses_frozen_envelope_and_default_only_after_false() {
        let definition = definition();
        let branch = definition
            .nodes
            .iter()
            .find(|node| node.id == "gateway")
            .unwrap();
        let positive = producer(
            r#"{"outputs":{"decision":{"needs_review":true}}}"#,
            "succeeded",
        );
        assert_eq!(
            select_edge_condition(&definition, branch, &[positive]).unwrap(),
            "edge-review"
        );
        let negative = producer(
            r#"{"outputs":{"decision":{"needs_review":false}}}"#,
            "succeeded",
        );
        assert_eq!(
            select_edge_condition(&definition, branch, &[negative]).unwrap(),
            "edge-normal"
        );
    }

    #[test]
    fn missing_field_or_failed_source_never_silently_uses_default() {
        let definition = definition();
        let branch = definition
            .nodes
            .iter()
            .find(|node| node.id == "gateway")
            .unwrap();
        let missing = producer(
            r#"{"outputs":{"decision":{"summary":"missing field"}}}"#,
            "succeeded",
        );
        assert!(select_edge_condition(&definition, branch, &[missing])
            .unwrap_err()
            .contains("缺少声明字段"));
        let failed = producer(
            r#"{"outputs":{"decision":{"needs_review":false}}}"#,
            "failed",
        );
        assert!(select_edge_condition(&definition, branch, &[failed])
            .unwrap_err()
            .contains("未成功"));
    }

    #[test]
    fn envelope_hash_tampering_blocks_condition_evaluation() {
        let definition = definition();
        let branch = definition
            .nodes
            .iter()
            .find(|node| node.id == "gateway")
            .unwrap();
        let mut changed = producer(
            r#"{"outputs":{"decision":{"needs_review":false}}}"#,
            "succeeded",
        );
        changed.output = Some(r#"{"outputs":{"decision":{"needs_review":true}}}"#.into());
        assert!(select_edge_condition(&definition, branch, &[changed])
            .unwrap_err()
            .contains("回执不一致"));
    }

    #[test]
    fn legacy_true_false_edges_are_not_misinterpreted_as_typed_conditions() {
        let mut definition = definition();
        definition
            .nodes
            .iter_mut()
            .find(|node| node.id == "gateway")
            .unwrap()
            .config = json!({"mode":"conditional","source":"producer"});
        definition
            .edges
            .iter_mut()
            .find(|edge| edge.id == "edge-review")
            .unwrap()
            .condition = Some("true".into());
        definition
            .edges
            .iter_mut()
            .find(|edge| edge.id == "edge-normal")
            .unwrap()
            .condition = Some("false".into());
        let branch = definition
            .nodes
            .iter()
            .find(|node| node.id == "gateway")
            .unwrap();
        assert!(!uses_edge_conditions(&definition, branch));
    }
}
