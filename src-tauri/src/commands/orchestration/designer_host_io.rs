//! CR-233：宿主专用节点完成校验、写盘、登记或评分后发布的不可变运行投影。
//!
//! 投影是独立文件，原始模型正文、报告、资料、登记回执和评分台账保持原位。
//! 下游只使用投影中带路径、hash 和 receipt 的端口；同一尝试重发不会覆盖旧文件。
use super::{files, store, types::NodeRun};
use serde_json::{json, Map, Value};
use std::io::Write;
use std::path::{Path, PathBuf};

const PROJECTION_LIMIT: u64 = 32 * 1024 * 1024;

pub(super) fn output_mode(node: &NodeRun) -> &str {
    node.config["io"]["outputMode"].as_str().unwrap_or("model")
}

pub(super) fn input_mode(node: &NodeRun) -> &str {
    node.config["io"]["inputMode"]
        .as_str()
        .unwrap_or("declared")
}

pub(super) fn is_host_output(node: &NodeRun) -> bool {
    node.config["io"]["version"] == 1 && output_mode(node) == "host"
}

fn component(value: &str) -> String {
    let mut out = String::new();
    for byte in value.bytes() {
        if byte.is_ascii_alphanumeric() || matches!(byte, b'-' | b'_' | b'.') {
            out.push(byte as char);
        } else {
            out.push('_');
        }
    }
    if out.is_empty() || out == "." || out == ".." {
        "item".into()
    } else {
        out
    }
}

fn projection_relative(run_id: &str, node: &NodeRun) -> PathBuf {
    Path::new(".nestcraft/orchestration-runs")
        .join(component(run_id))
        .join("io-projections")
        .join(component(&node.id))
        .join(node.attempt.to_string())
        .join("projection.json")
}

fn value_type_matches(value: &Value, kind: &str) -> bool {
    match kind {
        "string" => value.is_string(),
        "boolean" => value.is_boolean(),
        "number" => value.is_number(),
        "object" => value.is_object(),
        "array" => value.is_array(),
        _ => false,
    }
}

fn object_from(value: &Value) -> Option<&Map<String, Value>> {
    value.as_object()
}

fn array_count(value: &Value) -> usize {
    value.as_array().map_or(0, Vec::len)
}

fn derived_projection(alias: &str, body: &Value, receipt: &Value) -> Option<Value> {
    match alias {
        "surface_projection" => {
            let surface_count = body["surfaces"]
                .as_array()
                .map(Vec::len)
                .or_else(|| body["surfaceCount"].as_u64().map(|value| value as usize))
                .unwrap_or(0);
            let unresolved_count = body["pathUpdates"].as_array().map_or(0, |updates| {
                updates
                    .iter()
                    .filter(|update| update["status"].as_str() == Some("unresolved"))
                    .count()
            });
            let status = body["status"]
                .as_str()
                .map(str::to_owned)
                .or_else(|| {
                    (body["kind"].as_str() == Some("surface_inventory"))
                        .then(|| "completed".to_owned())
                })
                .unwrap_or_else(|| "verified".to_owned());
            Some(json!({
                "status":status,
                "surfaceCount":surface_count,
                "unresolvedCount":unresolved_count
            }))
        }
        "capability_projection" => {
            let unresolved_count = body["dispositions"].as_array().map_or(0, |items| {
                items
                    .iter()
                    .filter(|item| item["status"].as_str() == Some("unresolved"))
                    .count()
            });
            Some(json!({
                "status":if body["kind"].as_str() == Some("capability_shard") {"completed"} else {"verified"},
                "facet":body["facet"].as_str().unwrap_or("unknown"),
                "capabilityCount":array_count(&body["capabilities"]),
                "unresolvedCount":unresolved_count
            }))
        }
        "registration_projection" => {
            let requirements = &body["requirements"];
            let created_count = requirements.as_array().map_or(0, |items| {
                items
                    .iter()
                    .filter(|item| matches!(item["mode"].as_str(), Some("created" | "reconciled")))
                    .count()
            });
            let updated_count = requirements.as_array().map_or(0, |items| {
                items
                    .iter()
                    .filter(|item| item["mode"].as_str() == Some("updated"))
                    .count()
            });
            let conflict_count = body["receipt"]["suggestionCount"]
                .as_u64()
                .map(|value| value as usize)
                .or_else(|| {
                    body["augmentation"]["needsReview"]
                        .as_u64()
                        .map(|value| value as usize)
                })
                .unwrap_or_else(|| {
                    requirements.as_array().map_or(0, |items| {
                        items
                            .iter()
                            .filter(|item| item["mode"].as_str() == Some("needs_review"))
                            .count()
                    })
                });
            let status = if body["resultAction"].as_str() == Some("register-requirements") {
                "completed".to_owned()
            } else {
                receipt["host"]["registrationState"]
                    .as_str()
                    .or_else(|| receipt["registrationState"].as_str())
                    .unwrap_or("verified")
                    .to_owned()
            };
            Some(json!({
                "status":status,
                "createdCount":created_count,
                "updatedCount":updated_count,
                "conflictCount":conflict_count
            }))
        }
        "document_projection" => {
            let documents = receipt["host"]["materialization"]["documents"]
                .as_array()
                .cloned()
                .unwrap_or_else(|| body["documents"].as_array().cloned().unwrap_or_default());
            let read_back = body["receipt"]["readBack"]
                .as_bool()
                .or_else(|| receipt["host"]["materialization"]["receipt"]["readBack"].as_bool())
                .unwrap_or(false);
            Some(json!({
                "documentKind":body["documentKind"]
                    .as_str()
                    .or_else(|| receipt["host"]["materialization"]["documentKind"].as_str())
                    .unwrap_or("unknown"),
                "documentCount":documents.len(),
                "readBack":read_back,
                "documents":documents
            }))
        }
        _ => None,
    }
}

fn special_value(alias: &str, body: &Value, receipt: &Value) -> Option<Value> {
    match alias {
        "score_projection" => {
            let source = body
                .get("scoreObservation")
                .or_else(|| body.get("score"))
                .unwrap_or(body);
            let mut projected = source.as_object().cloned().unwrap_or_default();
            if let Some(value) = body.get("continue") {
                projected.insert("continue".into(), value.clone());
            }
            if let Some(value) = body.get("supplementRequests") {
                projected.insert("supplementRequests".into(), value.clone());
            }
            projected
                .entry("status")
                .or_insert_with(|| json!("not_scored"));
            Some(Value::Object(projected))
        }
        "report_projection" | "report_receipt" => receipt
            .get("report")
            .cloned()
            .or_else(|| body.get("report").cloned())
            .or_else(|| body.get("score").cloned())
            .or_else(|| receipt.get("score").cloned()),
        alias if alias.ends_with("_receipt") => {
            derived_projection("document_projection", body, receipt)
        }
        _ => derived_projection(alias, body, receipt),
    }
}

fn memory_value(
    port: &Value,
    body: &Value,
    receipt: &Value,
    source_output_hash: &str,
) -> Result<Value, String> {
    let layers = port["layers"]
        .as_array()
        .filter(|layers| !layers.is_empty())
        .ok_or("config_missing：宿主记忆输出端口没有声明记忆层")?;
    let source_path = receipt["handoff"]["path"]
        .as_str()
        .or_else(|| receipt["path"].as_str())
        .or_else(|| receipt["host"]["handoff"]["path"].as_str())
        .or_else(|| receipt["host"]["path"].as_str());
    let mut projected_layers = Map::new();
    for layer in layers {
        let layer = layer
            .as_str()
            .filter(|value| !value.is_empty())
            .ok_or("config_missing：宿主记忆输出的层标识无效")?;
        // 记忆正文只从当前尝试已解析且由宿主封存的结果派生。随文保留摘要、
        // 原件位置与完整回执，下游无需把模型自述当作已核事实。
        let content = serde_json::to_string_pretty(&json!({
            "contract":"designer-host-memory-v1",
            "layer":layer,
            "sourceOutputHash":source_output_hash,
            "sourcePath":source_path,
            "receipt":receipt,
            "value":body
        }))
        .map_err(|_| "exec_failed：宿主记忆投影无法序列化")?;
        projected_layers.insert(layer.to_string(), json!(content));
    }
    Ok(json!({
        "layers":projected_layers,
        "sourceOutputHash":source_output_hash,
        "sourcePath":source_path
    }))
}

fn document_value(port: &Value, receipt: &Value) -> Result<Value, String> {
    let materialization = &receipt["host"]["materialization"];
    let read_back = materialization["receipt"]["readBack"]
        .as_bool()
        .unwrap_or(false);
    let mut documents = materialization["documents"]
        .as_array()
        .cloned()
        .unwrap_or_default();
    if documents.is_empty() {
        let report = &receipt["report"];
        if report["status"] == "generated" && report["readBack"] == true {
            if let (Some(path), Some(hash)) = (
                report["relativePath"].as_str(),
                report["contentHash"].as_str(),
            ) {
                documents.push(json!({
                    "path":path,
                    "hash":hash,
                    "mediaType":"text/markdown",
                    "state":"generated"
                }));
            }
        }
    }
    let documents = documents
        .into_iter()
        .filter(|document| {
            document["path"]
                .as_str()
                .is_some_and(|path| !path.trim().is_empty())
                && document["hash"]
                    .as_str()
                    .is_some_and(|hash| !hash.trim().is_empty())
        })
        .collect::<Vec<_>>();
    let report_read_back = receipt["report"]["readBack"].as_bool().unwrap_or(false);
    if documents.is_empty() || !(read_back || report_read_back) {
        return Err(format!(
            "exec_failed：宿主文档端口 {} 没有已完成写入与回读的产物",
            port["alias"].as_str().unwrap_or("unknown")
        ));
    }
    Ok(json!({
        "documents":documents,
        "readBack":true,
        "documentKind":materialization["documentKind"]
            .as_str()
            .or_else(|| receipt["report"]["documentKind"].as_str())
            .unwrap_or("document")
    }))
}

fn port_value(
    port: &Value,
    body: &Value,
    receipt: &Value,
    source_output_hash: &str,
) -> Result<Value, String> {
    let alias = port["alias"]
        .as_str()
        .filter(|value| !value.is_empty())
        .ok_or("config_missing：宿主输出端口缺少引用名")?;
    if port["kind"] == "memory" {
        return memory_value(port, body, receipt, source_output_hash);
    }
    if port["kind"] == "document" {
        return document_value(port, receipt);
    }
    let direct = body
        .get("outputs")
        .and_then(|outputs| outputs.get(alias))
        .or_else(|| body.get(alias))
        .cloned();
    if let Some(value) = direct.or_else(|| special_value(alias, body, receipt)) {
        return Ok(value);
    }
    // 宿主合同没有独立命名值时，整个已校验宿主结果就是该端口的对象。
    if port["kind"] == "json" {
        Ok(body.clone())
    } else {
        Err(format!("config_missing：宿主未能派生输出端口 {alias}"))
    }
}

fn validate_fields(port: &Value, value: &Value) -> Result<(), String> {
    if port["kind"] != "json" {
        return Ok(());
    }
    let object = object_from(value)
        .ok_or_else(|| format!("exec_failed：宿主 JSON 端口 {} 不是对象", port["alias"]))?;
    for field in port["fields"].as_array().into_iter().flatten() {
        let name = field["name"].as_str().unwrap_or_default();
        let required = field["required"].as_bool().unwrap_or(false);
        match object.get(name) {
            Some(actual) if value_type_matches(actual, field["type"].as_str().unwrap_or("")) => {}
            None if !required => {}
            _ => {
                return Err(format!(
                    "exec_failed：宿主 JSON 端口 {} 缺少字段 {name} 或类型与声明不符",
                    port["alias"]
                ))
            }
        }
    }
    Ok(())
}

fn write_new(root: &Path, relative: &Path, bytes: &[u8]) -> Result<(), String> {
    let parent = relative
        .parent()
        .ok_or("permission_denied：投影路径缺少父目录")?;
    let directory = files::ensure_directory(root, parent)?;
    let name = relative
        .file_name()
        .and_then(|name| name.to_str())
        .ok_or("permission_denied：投影文件名无效")?;
    let target = directory.join(name);
    match std::fs::symlink_metadata(&target) {
        Ok(metadata) => {
            if !metadata.is_file() || files::is_link_metadata(&metadata) {
                return Err("permission_denied：已有投影不是普通文件".into());
            }
            let existing =
                std::fs::read(&target).map_err(|_| "permission_denied：已有投影不可回读")?;
            if existing == bytes {
                return Ok(());
            }
            return Err(
                "projection_immutable：同一节点尝试的投影已存在且内容不同，禁止覆盖".into(),
            );
        }
        Err(error) if error.kind() == std::io::ErrorKind::NotFound => {}
        Err(_) => return Err("permission_denied：无法核对投影路径".into()),
    }
    let mut output = std::fs::OpenOptions::new()
        .write(true)
        .create_new(true)
        .open(&target)
        .map_err(|_| "permission_denied：无法新建宿主投影，原件未更改")?;
    if output
        .write_all(bytes)
        .and_then(|_| output.sync_all())
        .is_err()
    {
        drop(output);
        let _ = std::fs::remove_file(&target);
        return Err("exec_failed：宿主投影写入未完成".into());
    }
    Ok(())
}

/// 发布当前节点尝试的只读投影，并返回写入 `artifact.io` 的投影引用。
pub(super) fn publish(
    root: &Path,
    run_id: &str,
    node: &NodeRun,
    source_output: &str,
    host_receipt: Value,
) -> Result<Value, String> {
    if !is_host_output(node) {
        return Err("config_missing：当前节点不是宿主输出模式".into());
    }
    if input_mode(node) != "host" {
        return Err("config_missing：宿主输出必须与宿主输入成对配置".into());
    }
    let body: Value = serde_json::from_str(source_output)
        .map_err(|_| "exec_failed：宿主投影来源不是 JSON 对象")?;
    if !body.is_object() {
        return Err("exec_failed：宿主投影来源必须是 JSON 对象".into());
    }
    publish_projection(root, run_id, node, source_output, &body, host_receipt)
}

/// 宿主原始交付可以是 Markdown／分页文件／评分文本；只有当模板声明了 host 输出时才派生。
/// 原始正文始终保留在 outputText 与原受管文件中，投影文件只保存标注过的可消费视图。
pub(super) fn publish_envelope(
    root: &Path,
    run_id: &str,
    node: &NodeRun,
    source_output: &str,
    host_receipt: Value,
) -> Result<Value, String> {
    if !is_host_output(node) {
        return Err("config_missing：当前节点不是宿主输出模式".into());
    }
    if input_mode(node) != "host" {
        return Err("config_missing：宿主输出必须与宿主输入成对配置".into());
    }
    let trimmed = source_output.trim_start();
    let body = if trimmed.starts_with('{') {
        serde_json::from_str(source_output).unwrap_or_else(|_| json!({"rawText":source_output}))
    } else {
        json!({"rawText":source_output})
    };
    let body = if body.is_object() {
        body
    } else {
        json!({"value":body})
    };
    publish_projection(root, run_id, node, source_output, &body, host_receipt)
}

/// 从已封存 artifact 读取宿主专用回执与受管文档摘要；不复制正文或改动原件。
pub(super) fn source_projection(root: &Path, artifact: &Value) -> Value {
    let mut receipt = Map::new();
    for key in [
        "kind",
        "path",
        "hash",
        "port",
        "report",
        "score",
        "registrationState",
        "candidateState",
        "candidateAttempt",
        "registrationAttempt",
        "snapshotId",
        "outputRepair",
        "materialization",
        "handoff",
        "originals",
        "port",
    ] {
        if let Some(value) = artifact.get(key) {
            receipt.insert(key.to_string(), value.clone());
        }
    }
    if let Some(path) = artifact["path"].as_str() {
        receipt.insert(
            "exists".into(),
            json!(files::checked_path(root, path).is_ok()),
        );
    }
    Value::Object(receipt)
}

fn publish_projection(
    root: &Path,
    run_id: &str,
    node: &NodeRun,
    source_output: &str,
    body: &Value,
    host_receipt: Value,
) -> Result<Value, String> {
    let ports = node.config["io"]["outputs"]
        .as_array()
        .ok_or("config_missing：宿主节点 outputs 不是数组")?;
    let source_output_hash = store::hash(source_output);
    let mut projected_ports = Vec::new();
    for port in ports {
        let value = port_value(port, body, &host_receipt, &source_output_hash)?;
        validate_fields(port, &value)?;
        projected_ports.push(json!({
            "portId":port["id"],
            "name":port["name"],
            "alias":port["alias"],
            "kind":port["kind"],
            "purpose":port["purpose"],
            "required":port["required"],
            "fields":port.get("fields").cloned().unwrap_or(json!([])),
            "layers":port.get("layers").cloned().unwrap_or(json!([])),
            "valueHash":store::hash(value.to_string()),
            "value":value
        }));
    }
    let projection = json!({
        "schemaVersion":1,
        "contract":"designer-host-projection-v1",
        "runId":run_id,
        "nodeId":node.node_id,
        "nodeRunId":node.id,
        "attempt":node.attempt,
        "sourceOutputHash":source_output_hash,
        "ports":projected_ports,
        "receipt":host_receipt,
        "publishedAt":crate::models::now_ms()
    });
    let bytes = serde_json::to_vec(&projection).map_err(|error| error.to_string())?;
    if bytes.len() as u64 > PROJECTION_LIMIT {
        return Err("exec_failed：宿主投影超过32MiB，不截断端口".into());
    }
    let relative = projection_relative(run_id, node);
    write_new(root, &relative, &bytes)?;
    let checked = files::checked_path(root, &relative.to_string_lossy().replace('\\', "/"))?;
    let persisted = std::fs::read(checked).map_err(|_| "exec_failed：宿主投影无法回读")?;
    if persisted != bytes {
        return Err("exec_failed：宿主投影回读与发布内容不一致".into());
    }
    Ok(json!({
        "version":1,
        "inputMode":"host",
        "outputMode":"host",
        "sourceOutputHash":source_output_hash,
        "projectionPath":relative.to_string_lossy().replace('\\', "/"),
        "projectionHash":store::hash(&bytes),
        "ports":projection["ports"].as_array().into_iter().flatten().map(|port|json!({
            "portId":port["portId"],
            "valueHash":port["valueHash"]
        })).collect::<Vec<_>>(),
        "receipt":projection["receipt"]
    }))
}

/// 读取并校验宿主投影中指定端口。调用方必须同时使用返回的投影 hash 写消费记录。
pub(super) fn read_port(
    root: &Path,
    artifact: &Value,
    port_id: &str,
) -> Result<(Value, String, String), String> {
    let relative = artifact["io"]["projectionPath"]
        .as_str()
        .ok_or("config_missing：宿主投影缺少路径")?;
    let expected = artifact["io"]["projectionHash"]
        .as_str()
        .ok_or("config_missing：宿主投影缺少摘要")?;
    let checked = files::checked_path(root, relative)?;
    let metadata = std::fs::metadata(&checked).map_err(|_| "config_missing：宿主投影不可读")?;
    if !metadata.is_file() || metadata.len() > PROJECTION_LIMIT {
        return Err("config_missing：宿主投影不是普通文件或超过32MiB".into());
    }
    let bytes = std::fs::read(checked).map_err(|_| "config_missing：宿主投影不可读")?;
    if store::hash(&bytes) != expected {
        return Err("config_missing：宿主投影与冻结摘要不一致".into());
    }
    let projection: Value =
        serde_json::from_slice(&bytes).map_err(|_| "config_missing：宿主投影 JSON 损坏")?;
    if projection["schemaVersion"] != 1 || projection["contract"] != "designer-host-projection-v1" {
        return Err("config_missing：宿主投影合同不受支持".into());
    }
    let port = projection["ports"]
        .as_array()
        .and_then(|ports| {
            ports
                .iter()
                .find(|port| port["portId"].as_str() == Some(port_id))
        })
        .ok_or("config_missing：宿主投影缺少输入来源端口")?;
    if port["valueHash"].as_str() != Some(store::hash(port["value"].to_string()).as_str()) {
        return Err("config_missing：宿主投影端口值与端口摘要不一致".into());
    }
    Ok((
        port["value"].clone(),
        relative.to_string(),
        expected.to_string(),
    ))
}

#[cfg(test)]
mod tests {
    use super::*;
    use serde_json::json;

    fn temp_root() -> PathBuf {
        let path = std::env::temp_dir().join(format!("nestcraft-cr233-{}", uuid::Uuid::new_v4()));
        std::fs::create_dir_all(&path).unwrap();
        std::fs::canonicalize(path).unwrap()
    }

    fn node() -> NodeRun {
        serde_json::from_value(json!({
            "id":"run-node-1",
            "nodeId":"score",
            "title":"评分",
            "type":"exec",
            "status":"running",
            "attempt":1,
            "consumed":[],
            "usage":{},
            "config":{"io":{
                "version":1,
                "inputMode":"host",
                "outputMode":"host",
                "inputs":[],
                "outputs":[{
                    "id":"score-port",
                    "name":"评分投影",
                    "alias":"score_projection",
                    "kind":"json",
                    "purpose":"intermediate",
                    "required":true,
                    "fields":[
                        {"id":"status","name":"status","type":"string","required":true},
                        {"id":"continue","name":"continue","type":"boolean","required":true}
                    ]
                }]
            }}
        }))
        .unwrap()
    }

    #[test]
    fn publishes_reads_and_rejects_projection_tampering() {
        let root = temp_root();
        let node = node();
        let io = publish(
            &root,
            "run-1",
            &node,
            &json!({"scoreObservation":{"status":"completed","continue":false}}).to_string(),
            json!({"verified":true}),
        )
        .unwrap();
        let artifact = json!({"io":io});
        let (value, path, hash) = read_port(&root, &artifact, "score-port").unwrap();
        assert_eq!(value["continue"], false);
        assert!(path.ends_with("projection.json"));
        let file = files::checked_path(&root, &path).unwrap();
        std::fs::write(file, "{}").unwrap();
        assert!(read_port(&root, &artifact, "score-port")
            .unwrap_err()
            .contains("摘要不一致"));
        assert!(!hash.is_empty());
    }

    #[test]
    fn same_attempt_cannot_overwrite_projection() {
        let root = temp_root();
        let node = node();
        publish(
            &root,
            "run-1",
            &node,
            &json!({"scoreObservation":{"status":"completed","continue":false}}).to_string(),
            json!({}),
        )
        .unwrap();
        let error = publish(
            &root,
            "run-1",
            &node,
            &json!({"scoreObservation":{"status":"completed","continue":true}}).to_string(),
            json!({}),
        )
        .unwrap_err();
        assert!(error.contains("禁止覆盖"));
    }

    #[test]
    fn projects_declared_memory_layers_from_verified_host_result() {
        let root = temp_root();
        let mut node = node();
        node.config["io"]["outputs"] = json!([{
            "id":"scan-memory",
            "name":"扫描与资料记忆",
            "alias":"scan_memory",
            "kind":"memory",
            "purpose":"handoff",
            "required":true,
            "layers":["00-scan"]
        }]);
        let receipt = json!({
            "sha256":"sha256:source",
            "handoff":{"path":".nestcraft/handoffs/source.json","hash":"sha256:handoff"}
        });
        let output = json!({"status":"completed","surfaceCount":2}).to_string();
        let io = publish(&root, "run-memory", &node, &output, receipt).unwrap();
        let artifact = json!({"io":io});
        let (value, _, _) = read_port(&root, &artifact, "scan-memory").unwrap();
        assert_eq!(value["sourceOutputHash"], store::hash(&output));
        assert_eq!(value["sourcePath"], ".nestcraft/handoffs/source.json");
        let body: Value =
            serde_json::from_str(value["layers"]["00-scan"].as_str().unwrap()).unwrap();
        assert_eq!(body["contract"], "designer-host-memory-v1");
        assert_eq!(body["value"]["surfaceCount"], 2);
        assert_eq!(body["receipt"]["handoff"]["hash"], "sha256:handoff");
    }

    #[test]
    fn memory_port_hashes_the_source_without_trusting_receipt_digests() {
        let root = temp_root();
        let mut node = node();
        node.config["io"]["outputs"] = json!([{
            "id":"scan-memory",
            "name":"扫描与资料记忆",
            "alias":"scan_memory",
            "kind":"memory",
            "purpose":"handoff",
            "required":true,
            "layers":["00-scan"]
        }]);
        let output = json!({"status":"completed"}).to_string();
        let io = publish(&root, "run-memory", &node, &output, json!({})).unwrap();
        let artifact = json!({"io":io});
        let (value, _, _) = read_port(&root, &artifact, "scan-memory").unwrap();
        assert_eq!(value["sourceOutputHash"], store::hash(&output));
        let body: Value =
            serde_json::from_str(value["layers"]["00-scan"].as_str().unwrap()).unwrap();
        assert_eq!(body["sourceOutputHash"], store::hash(&output));
    }

    #[test]
    fn reverse_score_memory_uses_the_host_output_hash_when_receipt_has_none() {
        let root = temp_root();
        let mut node = node();
        node.config["io"]["outputs"] = json!([{
            "id":"reverse-acceptance-memory",
            "name":"验收与证据记忆",
            "alias":"acceptance_memory",
            "kind":"memory",
            "purpose":"handoff",
            "required":true,
            "layers":["40-acceptance"]
        }]);
        let output = json!({
            "kind":"reverse_score_observation",
            "scoreObservation":{
                "kind":"reverse_score_observation",
                "status":"completed",
                "targetCount":2,
                "scoredCount":2
            },
            "host":{
                "kind":"reverse_score_observation"
            }
        })
        .to_string();
        let io = publish(&root, "run-reverse-score", &node, &output, json!({})).unwrap();
        let artifact = json!({"io":io});
        let (value, _, _) = read_port(&root, &artifact, "reverse-acceptance-memory").unwrap();
        assert_eq!(value["sourceOutputHash"], store::hash(&output));
        let body: Value =
            serde_json::from_str(value["layers"]["40-acceptance"].as_str().unwrap()).unwrap();
        assert_eq!(body["contract"], "designer-host-memory-v1");
        assert_eq!(body["layer"], "40-acceptance");
        assert_eq!(body["sourceOutputHash"], store::hash(&output));
        assert_eq!(body["value"]["scoreObservation"]["scoredCount"], 2);
    }

    #[test]
    fn document_port_requires_read_back_and_exposes_verified_originals() {
        let root = temp_root();
        let mut node = node();
        node.config["io"]["outputs"] = json!([
            {
                "id":"prd-document",
                "name":"PRD 资料",
                "alias":"prd_document",
                "kind":"document",
                "purpose":"final",
                "required":true,
                "format":"Markdown",
                "location":"project",
                "path":"docs/PRD/README.md"
            },
            {
                "id":"prd-receipt",
                "name":"PRD 封存回执",
                "alias":"prd_receipt",
                "kind":"json",
                "purpose":"intermediate",
                "required":true,
                "fields":[
                    {"id":"kind","name":"documentKind","type":"string","required":true},
                    {"id":"count","name":"documentCount","type":"number","required":true},
                    {"id":"read","name":"readBack","type":"boolean","required":true}
                ]
            }
        ]);
        let receipt = json!({
            "host":{
                "materialization":{
                    "documentKind":"prd",
                    "documents":[{
                        "path":"docs/PRD/README.md",
                        "hash":"sha256:readback",
                        "mode":"created"
                    }],
                    "receipt":{"readBack":true}
                }
            }
        });
        let io = publish(
            &root,
            "run-document",
            &node,
            &json!({"content":"# PRD"}).to_string(),
            receipt,
        )
        .unwrap();
        let artifact = json!({"io":io});
        let (value, _, _) = read_port(&root, &artifact, "prd-document").unwrap();
        assert_eq!(value["readBack"], true);
        assert_eq!(value["documents"][0]["path"], "docs/PRD/README.md");
        assert_eq!(value["documents"][0]["hash"], "sha256:readback");
        let (receipt, _, _) = read_port(&root, &artifact, "prd-receipt").unwrap();
        assert_eq!(receipt["documentKind"], "prd");
        assert_eq!(receipt["documentCount"], 1);
        assert_eq!(receipt["readBack"], true);
    }

    #[test]
    fn document_port_rejects_a_body_only_materialization() {
        let root = temp_root();
        let mut node = node();
        node.config["io"]["outputs"] = json!([{
            "id":"prd-document",
            "name":"PRD 资料",
            "alias":"prd_document",
            "kind":"document",
            "purpose":"final",
            "required":true,
            "format":"Markdown",
            "location":"project",
            "path":"docs/PRD/README.md"
        }]);
        let error = publish(
            &root,
            "run-document",
            &node,
            &json!({"content":"# PRD"}).to_string(),
            json!({"report":{"status":"body_only","readBack":false}}),
        )
        .unwrap_err();
        assert!(error.contains("没有已完成写入与回读"));
    }
}
