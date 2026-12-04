//! 项目内输入冻结与不覆盖草稿；文件操作均在数据库锁外。
use super::{store, types::*};
use serde::{Deserialize, Serialize};
use serde_json::{json, Value};
use std::io::{Read, Write};
use std::path::{Component, Path, PathBuf};
fn link(meta: &std::fs::Metadata) -> bool {
    #[cfg(windows)]
    {
        use std::os::windows::fs::MetadataExt;
        meta.file_attributes() & 0x400 != 0
    }
    #[cfg(not(windows))]
    {
        meta.file_type().is_symlink()
    }
}

pub fn root(path: &str) -> Result<PathBuf, String> {
    let path = Path::new(path);
    if !path.is_dir() {
        return Err("config_missing：项目目录不存在".into());
    }
    std::fs::canonicalize(path).map_err(|_| "permission_denied：无法读取项目目录".into())
}
pub fn checked_path(root: &Path, relative: &str) -> Result<PathBuf, String> {
    let path = Path::new(relative);
    if path.as_os_str().is_empty()
        || path
            .components()
            .any(|c| !matches!(c, Component::Normal(_)))
    {
        return Err("permission_denied：输入必须是项目内相对路径，不接受绝对路径或父目录".into());
    }
    let mut joined = root.to_path_buf();
    for component in path.components() {
        joined.push(component);
        let meta = std::fs::symlink_metadata(&joined)
            .map_err(|_| format!("config_missing：文件不存在：{relative}"))?;
        if link(&meta) {
            return Err("permission_denied：输入不能经过符号链接或目录联接".into());
        }
    }
    let canonical =
        std::fs::canonicalize(joined).map_err(|_| "permission_denied：文件路径无法解析")?;
    if !canonical.starts_with(root) {
        return Err("permission_denied：文件不属于项目授权目录".into());
    }
    Ok(canonical)
}
fn text_extension(path: &Path) -> bool {
    matches!(
        path.extension()
            .and_then(|s| s.to_str())
            .unwrap_or("")
            .to_ascii_lowercase()
            .as_str(),
        "md" | "txt" | "json" | "csv" | "tsv" | "log" | "yaml" | "yml"
    )
}
pub fn list(root_path: &str) -> Result<Value, String> {
    let root = root(root_path)?;
    let mut out = vec![];
    for item in walkdir::WalkDir::new(&root)
        .max_depth(8)
        .follow_links(false)
        .into_iter()
        .filter_entry(|e| {
            !matches!(
                e.file_name().to_str().unwrap_or(""),
                ".git" | "node_modules" | "target" | ".env" | ".ssh" | ".nestcraft"
            ) && !std::fs::symlink_metadata(e.path())
                .map(|m| link(&m))
                .unwrap_or(true)
        })
    {
        let item = item.map_err(|_| "permission_denied：部分项目文件不可读取")?;
        if item.file_type().is_file() && text_extension(item.path()) {
            let rel = item
                .path()
                .strip_prefix(&root)
                .map_err(|_| "文件越界")?
                .to_string_lossy()
                .replace('\\', "/");
            out.push(json!({"path":rel,"name":item.file_name().to_string_lossy()}));
            if out.len() >= 500 {
                break;
            }
        }
    }
    out.sort_by_key(|v| v["path"].as_str().unwrap_or("").to_string());
    Ok(json!(out))
}
pub fn snapshots(root_path: &str, definition: &FlowDefinition) -> Result<Value, String> {
    let root = root(root_path)?;
    let mut snapshot = serde_json::Map::new();
    let mut total = 0usize;
    for node in &definition.nodes {
        let mut rows = vec![];
        if let Some(files) = node.config.get("inputFiles").and_then(Value::as_array) {
            if files.len() > 32 {
                return Err("config_missing：每节点最多32个输入文件".into());
            }
            for file in files {
                let relative = file
                    .as_str()
                    .ok_or("config_missing：文件引用须是路径字符串")?;
                let path = checked_path(&root, relative)?;
                if !text_extension(&path) {
                    return Err("not_connected：原生 Office／PDF 正文转换尚未接入此流程输入，请选择文本或Markdown资料".into());
                }
                let meta = std::fs::metadata(&path).map_err(|_| "permission_denied：输入不可读")?;
                if !meta.is_file() || meta.len() > 512 * 1024 {
                    return Err("config_missing：单个输入须为不超过512KiB的文本文件".into());
                }
                let mut bytes = vec![];
                std::fs::File::open(&path)
                    .map_err(|_| "permission_denied：读取输入失败")?
                    .take(512 * 1024 + 1)
                    .read_to_end(&mut bytes)
                    .map_err(|_| "permission_denied：读取输入失败")?;
                if bytes.len() > 512 * 1024 {
                    return Err("config_missing：输入读取期间超出512KiB".into());
                }
                total += bytes.len();
                if total > 2 * 1024 * 1024 {
                    return Err("config_missing：流程输入快照超过2MiB".into());
                }
                let content =
                    String::from_utf8(bytes).map_err(|_| "config_missing：输入须使用UTF-8文本")?;
                rows.push(json!({"path":relative,"content":content,"hash":store::hash(&content),"capturedAt":crate::models::now_ms(),"source":"project-file"}));
            }
        }
        snapshot.insert(node.id.clone(), json!(rows));
    }
    Ok(Value::Object(snapshot))
}
fn ensure_directory(root: &Path, relative: &Path) -> Result<PathBuf, String> {
    let mut target = root.to_path_buf();
    for part in relative.components() {
        target.push(part);
        match std::fs::create_dir(&target) {
            Ok(()) => {}
            Err(error) if error.kind() == std::io::ErrorKind::AlreadyExists => {}
            Err(_) => return Err("permission_denied：无法创建编排产物目录".into()),
        }
        let metadata = std::fs::symlink_metadata(&target).map_err(|_| "编排产物目录不可读")?;
        if !metadata.is_dir() || link(&metadata) {
            return Err("permission_denied：编排产物目录不能为符号链接或目录联接".into());
        }
    }
    let directory = std::fs::canonicalize(&target).map_err(|_| "编排产物目录无法解析")?;
    if !directory.starts_with(root) {
        return Err("permission_denied：编排产物目录越界".into());
    }
    Ok(directory)
}

#[derive(Clone, Debug, Deserialize, Serialize)]
pub struct Handoff {
    pub path: String,
    pub hash: String,
}

fn handoff_directory(run_id: &str) -> Result<PathBuf, String> {
    if run_id.is_empty() || !run_id.bytes().all(|byte| byte.is_ascii_alphanumeric() || byte == b'-') {
        return Err("config_missing：运行标识无效".into());
    }
    Ok(PathBuf::from(".nestcraft/orchestration-runs").join(run_id))
}

fn create_result(root: &Path, relative: &Path, name: &str, text: &str) -> Result<Handoff, String> {
    let directory = ensure_directory(root, relative)?;
    let file = directory.join(name);
    let mut writer = std::fs::OpenOptions::new().write(true).create_new(true).open(&file)
        .map_err(|_| "permission_denied：无法新建编排产物，原件未更改")?;
    if writer.write_all(text.as_bytes()).and_then(|_| writer.sync_all()).is_err() {
        drop(writer);
        let _ = std::fs::remove_file(file);
        return Err("exec_failed：编排产物写入未完成".into());
    }
    Ok(Handoff {
        path: relative.join(name).to_string_lossy().replace('\\', "/"),
        hash: store::hash(text),
    })
}

pub fn handoff(root: &Path, run_id: &str, text: &str) -> Result<Handoff, String> {
    let extension = if serde_json::from_str::<Value>(text).is_ok() { "json" } else { "md" };
    let name = format!("{}.{}", uuid::Uuid::new_v4(), extension);
    create_result(root, &handoff_directory(run_id)?, &name, text)
}

pub fn verify_handoff(root: &Path, run_id: &str, handoff: &Handoff, expected: &str) -> Result<(), String> {
    if Path::new(&handoff.path).parent() != Some(handoff_directory(run_id)?.as_path()) {
        return Err("permission_denied：产物引用不属于本次运行".into());
    }
    let path = checked_path(root, &handoff.path)?;
    let metadata = std::fs::metadata(&path).map_err(|_| "config_missing：引用的产物不可读")?;
    if !metadata.is_file() || metadata.len() != expected.len() as u64 || handoff.hash != store::hash(expected) {
        return Err("config_missing：引用的产物与已保存版本不一致".into());
    }
    let mut file = std::fs::File::open(path).map_err(|_| "config_missing：引用的产物不可读")?;
    let mut position = 0;
    let mut chunk = [0; 8192];
    loop {
        let size = file.read(&mut chunk).map_err(|_| "config_missing：引用的产物不可读")?;
        if size == 0 {
            if position == expected.len() {
                return Ok(());
            }
            break;
        }
        if expected.as_bytes().get(position..position + size) != Some(&chunk[..size]) {
            break;
        }
        position += size;
    }
    Err("config_missing：引用的产物与已保存版本不一致".into())
}

pub fn draft(root_path: &str, run_id: &str, node_id: &str, output: &str) -> Result<Value, String> {
    let root = root(root_path)?;
    let relative = PathBuf::from(".nestcraft").join("orchestration-drafts");
    let name = format!("{}-{}-{}.md", run_id, node_id, uuid::Uuid::new_v4());
    let result = create_result(&root, &relative, &name, output)?;
    Ok(
        json!({"path":result.path,"kind":"draft","hash":result.hash,"createdAt":crate::models::now_ms(),"note":"新草稿，未覆盖原件；原生Office导出未接入"}),
    )
}

#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn frozen_input_and_new_drafts_never_overwrite() {
        let dir = std::env::temp_dir().join(format!("cr121-files-{}", uuid::Uuid::new_v4()));
        std::fs::create_dir(&dir).unwrap();
        std::fs::write(dir.join("a.md"), "第一版").unwrap();
        let def = FlowDefinition {
            schema_version: 1,
            direction: "forward".into(),
            origin: "manual".into(),
            nodes: vec![FlowNode {
                id: "n".into(),
                kind: "exec".into(),
                title: "n".into(),
                x: 0.,
                y: 0.,
                config: json!({"inputFiles":["a.md"]}),
            }],
            edges: vec![],
        };
        let snap = snapshots(dir.to_str().unwrap(), &def).unwrap();
        std::fs::write(dir.join("a.md"), "第二版").unwrap();
        assert_eq!(snap["n"][0]["content"], "第一版");
        assert!(checked_path(&root(dir.to_str().unwrap()).unwrap(), "../a.md").is_err());
        let a = draft(dir.to_str().unwrap(), "r", "n", "结果").unwrap();
        let b = draft(dir.to_str().unwrap(), "r", "n", "结果2").unwrap();
        assert_ne!(a["path"], b["path"]);
        assert_eq!(std::fs::read_to_string(dir.join("a.md")).unwrap(), "第二版");
        std::fs::remove_dir_all(dir).unwrap();
    }
}
