//! Run-scoped layered memory. Nodes and CLIs exchange only the memory index and
//! artifact paths; bodies stay on disk and are read on demand.
use std::{
    path::{Path, PathBuf},
    sync::{Mutex, MutexGuard},
};

// A process-wide lock serializes each complete index read/modify/replace and
// artifact publication. This host is the only memory writer; CLIs get copies.
static MEMORY_WRITER: Mutex<()> = Mutex::new(());
fn writer() -> Result<MutexGuard<'static, ()>, String> {
    MEMORY_WRITER
        .lock()
        .map_err(|_| "memory_index_lock_poisoned".into())
}
fn component(value: &str) -> Result<(), String> {
    if value.is_empty()
        || value.len() > 180
        || !value
            .bytes()
            .all(|b| b.is_ascii_alphanumeric() || matches!(b, b'-' | b'_' | b'.'))
        || value == "."
        || value == ".."
    {
        return Err("memory_path_invalid".into());
    }
    Ok(())
}

use serde_json::{json, Value};

use super::{store, types::*};

const ROOT: &str = ".nestcraft/orchestration-runs";
const INDEX: &str = "index.json";

pub(super) fn layer_for(node: &NodeRun) -> &'static str {
    let id = node.node_id.as_str();
    if id == "scan" || id == "plan" {
        "00-scan"
    } else if node.kind == "review" || id.contains("review") {
        "20-review"
    } else if id == "extract" || id.contains("requirements") {
        "10-requirements"
    } else if matches!(id, "prd" | "lld" | "db" | "ui") || id.contains("documents") {
        "30-designs"
    } else if id.contains("accept") {
        "40-acceptance"
    } else {
        "90-handoffs"
    }
}

pub(super) fn memory_dir(root: &Path, run_id: &str) -> PathBuf {
    root.join(ROOT).join(run_id).join("memory")
}

pub(super) fn ensure(root: &Path, run_id: &str) -> Result<PathBuf, String> {
    let _writer = writer()?;
    ensure_locked(root, run_id)
}
fn ensure_locked(root: &Path, run_id: &str) -> Result<PathBuf, String> {
    component(run_id)?;
    let dir = memory_dir(root, run_id);
    for layer in [
        "00-scan",
        "10-requirements",
        "20-review",
        "30-designs",
        "40-acceptance",
        "90-handoffs",
    ] {
        std::fs::create_dir_all(dir.join(layer)).map_err(|error| error.to_string())?;
    }
    let index = dir.join(INDEX);
    if !index.exists() {
        write_atomic(&index, &json!({"runId":run_id,"layers":{}}).to_string())?;
    }
    std::fs::canonicalize(dir).map_err(|error| error.to_string())
}

pub(super) fn write_atomic(path: &Path, text: &str) -> Result<(), String> {
    if let Some(parent) = path.parent() {
        std::fs::create_dir_all(parent).map_err(|error| error.to_string())?;
    }
    let tmp = path.with_extension(format!("{}.tmp", uuid::Uuid::new_v4().simple()));
    let result = (|| {
        use std::io::Write;
        let mut file = std::fs::OpenOptions::new()
            .create_new(true)
            .write(true)
            .open(&tmp)
            .map_err(|e| e.to_string())?;
        file.write_all(text.as_bytes()).map_err(|e| e.to_string())?;
        file.sync_all().map_err(|e| e.to_string())?;
        drop(file);
        std::fs::rename(&tmp, path).map_err(|error| error.to_string())
    })();
    if result.is_err() {
        let _ = std::fs::remove_file(&tmp);
    }
    result
}

fn index_value(root: &Path, run_id: &str) -> Result<Value, String> {
    let path = ensure_locked(root, run_id)?.join(INDEX);
    let text = std::fs::read_to_string(&path).map_err(|error| error.to_string())?;
    serde_json::from_str(&text).map_err(|error| error.to_string())
}

fn record(
    root: &Path,
    run_id: &str,
    layer: &str,
    node_id: &str,
    attempt: i64,
    relative: &str,
    schema: &str,
    hash: &str,
) -> Result<(), String> {
    let dir = ensure_locked(root, run_id)?;
    let mut index = index_value(root, run_id)?;
    let layers = index["layers"]
        .as_object_mut()
        .ok_or("memory_index_invalid：layers 必须是对象")?;
    let rows = layers.entry(layer.to_string()).or_insert_with(|| json!([]));
    let rows = rows
        .as_array_mut()
        .ok_or("memory_index_invalid：层必须是数组")?;
    rows.retain(|row| {
        !(row["node"] == json!(node_id)
            && row["attempt"] == json!(attempt)
            && row["path"] == json!(relative))
    });
    rows.push(json!({
        "node":node_id,"attempt":attempt,"path":relative,"schema":schema,"hash":hash
    }));
    write_atomic(&dir.join(INDEX), &index.to_string())
}

/// Persist a node output below its layer and index it. The editor/viewer reads
/// the returned path; callers only need to pass the relative path downstream.
pub(super) fn record_output(
    root: &Path,
    run_id: &str,
    node: &NodeRun,
    text: &str,
) -> Result<String, String> {
    let _writer = writer()?;
    component(&node.node_id)?;
    let layer = layer_for(node);
    let jsonish = serde_json::from_str::<Value>(text).is_ok();
    let extension = if jsonish { "json" } else { "md" };
    let name = format!("{}-{}.{}", node.node_id, node.attempt, extension);
    let relative = format!("{layer}/{name}");
    let dir = ensure_locked(root, run_id)?;
    write_atomic(&dir.join(&relative), text)?;
    record(
        root,
        run_id,
        layer,
        &node.node_id,
        node.attempt,
        &relative,
        "node-output:v1",
        &store::hash(text),
    )?;
    Ok(format!("memory/{relative}"))
}

/// Persist one explicitly declared memory port below the selected layer.
///
/// The caller validates the layer against the frozen flow definition. This
/// function owns the filename and index mutation so a model can never choose a
/// path outside the run memory directory. A fresh filename keeps retries and
/// multiple ports from overwriting one another.
pub(super) fn record_named_output(
    root: &Path,
    run_id: &str,
    node: &NodeRun,
    layer: &str,
    port_id: &str,
    alias: &str,
    text: &str,
) -> Result<String, String> {
    if !matches!(
        layer,
        "00-scan"
            | "10-requirements"
            | "20-review"
            | "30-designs"
            | "40-acceptance"
            | "90-handoffs"
    ) {
        return Err("memory_path_invalid：运行记忆层不受支持".into());
    }
    component(&node.node_id)?;
    component(port_id)?;
    component(alias)?;
    let _writer = writer()?;
    let dir = ensure_locked(root, run_id)?;
    let name = format!(
        "{}-{}-{}-{}-{}.md",
        node.node_id,
        node.attempt,
        alias,
        port_id,
        uuid::Uuid::new_v4().simple()
    );
    let relative = format!("{layer}/{name}");
    write_atomic(&dir.join(&relative), text)?;
    let hash = store::hash(text);
    let mut index = index_value(root, run_id)?;
    let layers = index["layers"]
        .as_object_mut()
        .ok_or("memory_index_invalid：layers 必须是对象")?;
    let rows = layers
        .entry(layer.to_string())
        .or_insert_with(|| json!([]))
        .as_array_mut()
        .ok_or("memory_index_invalid：层必须是数组")?;
    rows.push(json!({
        "node":node.node_id,
        "nodeRunId":node.id,
        "attempt":node.attempt,
        "path":relative,
        "schema":"declared-memory-output:v1",
        "hash":hash,
        "layer":layer,
        "portId":port_id,
        "alias":alias
    }));
    write_atomic(&dir.join(INDEX), &index.to_string())?;
    Ok(format!("{ROOT}/{run_id}/memory/{relative}"))
}

/// Write a review input body to the run memory and return its relative path.
pub(super) fn write_review_input(
    root: &Path,
    run_id: &str,
    node: &NodeRun,
    name: &str,
    text: &str,
) -> Result<String, String> {
    let _writer = writer()?;
    component(&node.node_id)?;
    component(name)?;
    let relative = format!("20-review/input/{}-{}-{name}", node.node_id, node.attempt);
    let dir = ensure_locked(root, run_id)?;
    write_atomic(&dir.join(&relative), text)?;
    record(
        root,
        run_id,
        "20-review",
        &node.node_id,
        node.attempt,
        &relative,
        "review-input:v1",
        &store::hash(text),
    )?;
    Ok(format!("{ROOT}/{run_id}/memory/{relative}"))
}

/// A complete, derived JSON reading view. The source handoff remains authoritative.
/// Never rewrite the source or publish a truncated/summary fallback.
pub(super) fn verified_json_read_view(
    root: &Path,
    run_id: &str,
    source: &super::files::Handoff,
    expected: &str,
) -> Result<Option<(super::files::Handoff, String)>, String> {
    use std::io::Write;
    const SOURCE_LIMIT: usize = 8 * 1024 * 1024;
    const VIEW_LIMIT: usize = 16 * 1024 * 1024;
    let _writer = writer()?;
    let root = std::fs::canonicalize(root).map_err(|_| "json_read_view_root_invalid")?;
    super::files::verify_handoff(&root, run_id, source, expected)?;
    if expected.len() > SOURCE_LIMIT {
        return Err("json_read_view_source_limit：原始输入超过8MiB，不截断正文".into());
    }
    let value: Value = match serde_json::from_str(expected) {
        Ok(value) => value,
        Err(_) => return Ok(None),
    };
    struct BoundedView(Vec<u8>);
    impl Write for BoundedView {
        fn write(&mut self, bytes: &[u8]) -> std::io::Result<usize> {
            if bytes.len() > VIEW_LIMIT.saturating_sub(self.0.len()) {
                return Err(std::io::Error::other(
                    "json_read_view_limit：完整视图超过16MiB",
                ));
            }
            self.0.extend_from_slice(bytes);
            Ok(bytes.len())
        }
        fn flush(&mut self) -> std::io::Result<()> {
            Ok(())
        }
    }
    let mut bytes = BoundedView(Vec::new());
    serde_json::to_writer_pretty(&mut bytes, &value).map_err(|error| error.to_string())?;
    let text = String::from_utf8(bytes.0).map_err(|_| "json_read_view_utf8_invalid")?;
    let reparsed: Value = serde_json::from_str(&text).map_err(|_| "json_read_view_parse_failed")?;
    if reparsed != value {
        return Err("json_read_view_semantic_mismatch".into());
    }
    let hash = store::hash(&text);
    let name = format!(
        "{}-json-readable-v1.json",
        hash.trim_start_matches("sha256:")
    );
    let parent = Path::new(&source.path)
        .parent()
        .ok_or("json_read_view_source_invalid")?;
    let directory = super::files::ensure_directory(&root, parent)?;
    let handoff = super::files::Handoff {
        path: parent.join(&name).to_string_lossy().replace('\\', "/"),
        hash,
    };
    // create_new plus checked verification makes retries idempotent, without
    // overwriting an existing view (including a planted file/link).
    match std::fs::OpenOptions::new()
        .write(true)
        .create_new(true)
        .open(directory.join(&name))
    {
        Ok(mut file) => {
            if let Err(error) = file
                .write_all(text.as_bytes())
                .and_then(|_| file.sync_all())
            {
                drop(file);
                let _ = std::fs::remove_file(directory.join(&name));
                return Err(format!("json_read_view_write_failed：{error}"));
            }
        }
        Err(error) if error.kind() == std::io::ErrorKind::AlreadyExists => {}
        Err(_) => return Err("json_read_view_write_failed".into()),
    }
    super::files::verify_handoff(&root, run_id, &handoff, &text)?;
    super::files::verify_handoff(&root, run_id, source, expected)?;
    Ok(Some((handoff, text)))
}

pub(super) fn index_text(root: &Path, run_id: &str) -> Result<String, String> {
    let _writer = writer()?;
    let dir = ensure_locked(root, run_id)?;
    let text = std::fs::read_to_string(dir.join(INDEX)).map_err(|error| error.to_string())?;
    Ok(format!(
        "运行记忆索引（相对项目根）：{ROOT}/{run_id}/memory/{INDEX}\n{text}"
    ))
}

/// Project only the exact input records consumed by this node. This is a copy,
/// not an OS read-only guarantee. Unrelated outputs and reviews stay private.
pub(super) fn project_into(
    root: &Path,
    run_id: &str,
    destination: &Path,
    consumed: &Value,
) -> Result<(), String> {
    const READ_VIEW_LIMIT: u64 = 128 * 1024;
    let _writer = writer()?;
    let source = ensure_locked(root, run_id)?;
    let index = index_value(root, run_id)?;
    let inputs = consumed
        .as_array()
        .ok_or("memory_projection_inputs_invalid")?;
    let mut layers = serde_json::Map::new();
    let mut read_view = Vec::new();
    let mut read_view_body_bytes = 0u64;
    let mut read_view_complete = true;
    for (layer, rows) in index["layers"].as_object().ok_or("memory_index_invalid")? {
        let mut selected = Vec::new();
        for row in rows.as_array().ok_or("memory_index_invalid")? {
            if !inputs.iter().any(|input| {
                input["nodeId"] == row["node"]
                    && input["attempt"] == row["attempt"]
                    && input["hash"] == row["hash"]
            }) {
                continue;
            }
            let relative = row["path"].as_str().ok_or("memory_index_invalid")?;
            let path = super::files::checked_path(&source, relative)?;
            let is_node_output = row["schema"] == "node-output:v1";
            if is_node_output {
                let size = std::fs::metadata(&path).map_err(|e| e.to_string())?.len();
                if size > READ_VIEW_LIMIT
                    || read_view_body_bytes.saturating_add(size) > READ_VIEW_LIMIT
                {
                    read_view_complete = false;
                } else {
                    read_view_body_bytes += size;
                }
            }
            let bytes = std::fs::read(path).map_err(|e| e.to_string())?;
            if row["hash"].as_str() != Some(store::hash(&bytes).as_str()) {
                return Err("memory_projection_hash_mismatch".into());
            }
            if is_node_output && read_view_complete {
                let body = String::from_utf8(bytes.clone())
                    .map_err(|_| "memory_projection_utf8_invalid")?;
                read_view.push(json!({
                    "nodeId":row["node"],
                    "attempt":row["attempt"],
                    "path":relative,
                    "hash":row["hash"],
                    "body":body
                }));
            }
            let target = destination.join("memory").join(relative);
            if let Some(parent) = target.parent() {
                std::fs::create_dir_all(parent).map_err(|e| e.to_string())?;
            }
            std::fs::write(target, bytes).map_err(|e| e.to_string())?;
            let mut projected = row.clone();
            projected["path"] = json!(format!("memory/{relative}"));
            selected.push(projected);
        }
        if !selected.is_empty() {
            layers.insert(layer.clone(), json!(selected));
        }
    }
    write_atomic(
        &destination.join("memory").join(INDEX),
        &json!({"runId":run_id,"layers":layers}).to_string(),
    )?;
    if read_view_complete && !read_view.is_empty() {
        let view = json!({"schema":"memory-read-view:v1","runId":run_id,"artifacts":read_view});
        let text = serde_json::to_string(&view).map_err(|e| e.to_string())?;
        if text.len() as u64 <= READ_VIEW_LIMIT {
            write_atomic(&destination.join("memory").join("read-view.json"), &text)?;
        }
    }
    Ok(())
}

#[cfg(test)]
mod tests {
    use super::*;
    fn node(id: &str, kind: &str) -> NodeRun {
        serde_json::from_value(json!({"id":format!("nr-{id}"),"nodeId":id,"title":id,"type":kind,"status":"running","attempt":1,"config":{},"consumed":[],"usage":{}})).unwrap()
    }
    #[test]
    fn concurrent_index_updates_keep_every_input_and_are_reentrant() {
        let root = std::env::temp_dir().join(format!("nc-memory-test-{}", uuid::Uuid::new_v4()));
        std::fs::create_dir(&root).unwrap();
        std::thread::scope(|scope| {
            for i in 0..24 {
                let root = &root;
                scope.spawn(move || {
                    let n = node("requirements_review", "review");
                    write_review_input(
                        root,
                        "run1",
                        &n,
                        &format!("input-{i}"),
                        &format!("body-{i}"),
                    )
                    .unwrap();
                });
            }
        });
        let value: Value = serde_json::from_str(
            &std::fs::read_to_string(memory_dir(&root, "run1").join(INDEX)).unwrap(),
        )
        .unwrap();
        assert_eq!(value["layers"]["20-review"].as_array().unwrap().len(), 24);
        assert_eq!(
            layer_for(&node("requirements_review", "review")),
            "20-review"
        );
        write_review_input(
            &root,
            "run1",
            &node("requirements_review", "review"),
            "input-0",
            "body-0",
        )
        .unwrap();
        let value = index_value(&root, "run1").unwrap();
        assert_eq!(value["layers"]["20-review"].as_array().unwrap().len(), 24);
        std::fs::remove_dir_all(root).unwrap();
    }
    #[test]
    fn projection_contains_only_selected_version() {
        let root = std::env::temp_dir().join(format!("nc-memory-project-{}", uuid::Uuid::new_v4()));
        std::fs::create_dir(&root).unwrap();
        let target = root.join("scratch");
        let old = node("scan", "exec");
        let mut current = node("scan", "exec");
        current.attempt = 2;
        let unrelated = node("secret", "exec");
        record_output(&root, "run1", &old, "old attempt").unwrap();
        record_output(&root, "run1", &current, "selected").unwrap();
        record_output(&root, "run1", &unrelated, "not-selected").unwrap();
        project_into(
            &root,
            "run1",
            &target,
            &json!([{"nodeId":"scan","attempt":2,"hash":store::hash("selected")}]),
        )
        .unwrap();
        assert!(!target.join("memory/00-scan/scan-1.md").exists());
        assert!(target.join("memory/00-scan/scan-2.md").exists());
        assert!(!target.join("memory/90-handoffs/secret-1.md").exists());
        let value: Value = serde_json::from_str(
            &std::fs::read_to_string(target.join("memory/index.json")).unwrap(),
        )
        .unwrap();
        assert_eq!(value["layers"].as_object().unwrap().len(), 1);
        let indexed_path = value["layers"]["00-scan"][0]["path"].as_str().unwrap();
        assert_eq!(indexed_path, "memory/00-scan/scan-2.md");
        assert_eq!(
            std::fs::read_to_string(target.join(indexed_path)).unwrap(),
            "selected"
        );
        let view: Value = serde_json::from_str(
            &std::fs::read_to_string(target.join("memory/read-view.json")).unwrap(),
        )
        .unwrap();
        assert_eq!(view["schema"], "memory-read-view:v1");
        assert_eq!(view["artifacts"].as_array().unwrap().len(), 1);
        assert_eq!(view["artifacts"][0]["nodeId"], "scan");
        assert_eq!(view["artifacts"][0]["attempt"], 2);
        assert_eq!(view["artifacts"][0]["path"], "00-scan/scan-2.md");
        assert_eq!(view["artifacts"][0]["hash"], store::hash("selected"));
        assert_eq!(view["artifacts"][0]["body"], "selected");
        std::fs::remove_dir_all(root).unwrap();
    }

    #[test]
    fn projection_skips_read_view_when_complete_body_exceeds_limit() {
        let root =
            std::env::temp_dir().join(format!("nc-memory-large-project-{}", uuid::Uuid::new_v4()));
        std::fs::create_dir(&root).unwrap();
        let target = root.join("scratch");
        let body = "x".repeat(128 * 1024 + 1);
        let upstream = node("scan", "exec");
        record_output(&root, "run1", &upstream, &body).unwrap();
        project_into(
            &root,
            "run1",
            &target,
            &json!([{"nodeId":"scan","attempt":1,"hash":store::hash(&body)}]),
        )
        .unwrap();
        assert!(!target.join("memory/read-view.json").exists());
        assert_eq!(
            std::fs::read_to_string(target.join("memory/00-scan/scan-1.md")).unwrap(),
            body
        );
        std::fs::remove_dir_all(root).unwrap();
    }
}
