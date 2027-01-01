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

/// CR-227：供同模块冻结目录校验复用的符号链接／目录联接判断。
pub(super) fn is_link_metadata(meta: &std::fs::Metadata) -> bool {
    link(meta)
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
        for (key, usage) in [("inputFiles", "input"), ("referenceFiles", "reference")] {
            if let Some(files) = node.config.get(key).and_then(Value::as_array) {
                if files.len() > 32 {
                    return Err(format!(
                        "config_missing：节点「{}」每类资料最多32个文件",
                        node.title
                    ));
                }
                for file in files {
                    let relative = file
                        .as_str()
                        .ok_or("config_missing：文件引用须是路径字符串")?;
                    let path = checked_path(&root, relative)?;
                    if !text_extension(&path) {
                        return Err("not_connected：原生 Office／PDF 正文转换尚未接入此流程输入，请选择文本或Markdown资料".into());
                    }
                    let meta =
                        std::fs::metadata(&path).map_err(|_| "permission_denied：输入不可读")?;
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
                    let content = String::from_utf8(bytes)
                        .map_err(|_| "config_missing：输入须使用UTF-8文本")?;
                    rows.push(json!({"path":relative,"content":content,"hash":store::hash(&content),"capturedAt":crate::models::now_ms(),"source":"project-file","usage":usage}));
                }
            } else if node.config.get(key).is_some_and(|value| !value.is_null()) {
                return Err(format!(
                    "config_missing：节点「{}」的资料须为路径数组",
                    node.title
                ));
            }
        }
        snapshot.insert(node.id.clone(), json!(rows));
    }
    Ok(Value::Object(snapshot))
}
pub(super) fn ensure_directory(root: &Path, relative: &Path) -> Result<PathBuf, String> {
    if relative
        .components()
        .any(|part| !matches!(part, Component::Normal(_)))
    {
        return Err("permission_denied：编排产物目录须为授权根下的相对路径".into());
    }
    // Windows 的 canonicalize 会返回带 \\?\ 前缀的路径，根和子目录必须使用同一表示。
    let root = std::fs::canonicalize(root).map_err(|_| "编排产物根目录无法解析")?;
    let mut target = root.clone();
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
    if !directory.starts_with(&root) {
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
    if run_id.is_empty()
        || !run_id
            .bytes()
            .all(|byte| byte.is_ascii_alphanumeric() || byte == b'-')
    {
        return Err("config_missing：运行标识无效".into());
    }
    Ok(PathBuf::from(".nestcraft/orchestration-runs").join(run_id))
}

fn create_result(root: &Path, relative: &Path, name: &str, text: &str) -> Result<Handoff, String> {
    let directory = ensure_directory(root, relative)?;
    let file = directory.join(name);
    let mut writer = std::fs::OpenOptions::new()
        .write(true)
        .create_new(true)
        .open(&file)
        .map_err(|_| "permission_denied：无法新建编排产物，原件未更改")?;
    if writer
        .write_all(text.as_bytes())
        .and_then(|_| writer.sync_all())
        .is_err()
    {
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
    let extension = if serde_json::from_str::<Value>(text).is_ok() {
        "json"
    } else {
        "md"
    };
    let name = format!("{}.{}", uuid::Uuid::new_v4(), extension);
    create_result(root, &handoff_directory(run_id)?, &name, text)
}

/// 读取约定产物文件。布局冲突不在读取阶段直接失败，让调用方先封存原件、
/// 汇总精确诊断并交给同一节点修正；只有目录为空、读取失败或超过硬上限时才返回错误。
pub(super) fn read_node_results(
    root: &Path,
    directory: &str,
) -> Result<Vec<(String, String)>, String> {
    const LIMIT: u64 = 16 * 1024 * 1024;
    let dir = checked_path(root, directory)?;
    let mut names = Vec::new();
    for entry in
        std::fs::read_dir(dir).map_err(|_| "reverse_artifact_missing：节点未写入产物目录")?
    {
        let entry = entry.map_err(|_| "reverse_artifact_invalid：产物目录无法完整读取")?;
        let name = entry.file_name().to_string_lossy().into_owned();
        let page = name
            .strip_prefix("page-")
            .and_then(|name| name.strip_suffix(".json"));
        let acceptance = name
            .strip_prefix("acceptance-")
            .and_then(|name| name.strip_suffix(".json"));
        if name == "result.json"
            || page
                .is_some_and(|value| value.len() == 3 && value.bytes().all(|b| b.is_ascii_digit()))
            || acceptance
                .is_some_and(|value| value.len() == 3 && value.bytes().all(|b| b.is_ascii_digit()))
        {
            names.push(name);
        }
    }
    names.sort_unstable();
    if names.is_empty() {
        return Err("reverse_artifact_missing：CLI 未写入约定的节点产物".into());
    }
    if names.len() > 100 {
        return Err("reverse_artifact_invalid：节点产物文件数超过 100".into());
    }
    let mut remaining = LIMIT;
    let mut results = Vec::with_capacity(names.len());
    for name in names {
        let path = checked_path(root, &format!("{directory}/{name}"))?;
        let file =
            std::fs::File::open(path).map_err(|_| "reverse_artifact_invalid：节点产物无法读取")?;
        let metadata = file
            .metadata()
            .map_err(|_| "reverse_artifact_invalid：节点产物信息无法读取")?;
        if !metadata.is_file() || metadata.len() > remaining {
            return Err("reverse_artifact_invalid：节点产物超过 16 MiB 或不是普通文件".into());
        }
        let mut content = String::new();
        file.take(remaining + 1)
            .read_to_string(&mut content)
            .map_err(|_| "reverse_artifact_invalid：节点产物不是有效 UTF-8 文本")?;
        remaining = remaining
            .checked_sub(content.len() as u64)
            .ok_or("reverse_artifact_invalid：节点产物超过 16 MiB")?;
        results.push((name, content));
    }
    Ok(results)
}

pub(super) const SOURCE_INDEX_FILE: &str = ".nestcraft-source-index.json";
const SOURCE_INDEX_CONTENT_LIMIT: u64 = 128 * 1024;

fn hash_file(path: &Path) -> Result<String, String> {
    use sha2::{Digest, Sha256};
    let mut file =
        std::fs::File::open(path).map_err(|_| "permission_denied：无法读取冻结工作区源码")?;
    let mut hasher = Sha256::new();
    let mut buffer = [0u8; 64 * 1024];
    loop {
        let size = file
            .read(&mut buffer)
            .map_err(|_| "permission_denied：读取冻结工作区源码失败")?;
        if size == 0 {
            break;
        }
        hasher.update(&buffer[..size]);
    }
    Ok(format!("sha256:{:x}", hasher.finalize()))
}

/// 向节点工作区写入宿主冻结的源码索引。CLI 只能读取；索引来自运行创建时冻结的
/// 清单（路径、准确总行数、哈希与 snapshotId），不重新扫描项目。
pub(super) fn write_source_index(root: &Path, snapshots: &Value) -> Result<String, String> {
    let scope = &snapshots["__sourceScope"];
    let snapshot_id = scope["snapshotId"]
        .as_str()
        .ok_or("config_missing：缺少冻结源码代")?;
    let ledger = snapshots["__reverseSources"]
        .as_object()
        .or_else(|| scope["evidenceFiles"].as_object())
        .ok_or("config_missing：缺少宿主冻结源码索引")?;
    let mut paths: Vec<&String> = ledger.keys().collect();
    paths.sort();
    let snapshot_size = paths.iter().try_fold(0u64, |total, path| {
        let size = ledger[*path]["size"]
            .as_u64()
            .ok_or("config_missing：冻结源码大小缺失")?;
        total
            .checked_add(size)
            .ok_or_else(|| String::from("config_missing：冻结源码快照大小溢出"))
    })?;
    let include_content = snapshot_size <= SOURCE_INDEX_CONTENT_LIMIT;
    let mut files = Vec::with_capacity(paths.len());
    for path in paths {
        let proof = &ledger[path];
        let mut row = json!({
            "path":path,
            "totalLines":proof["totalLines"],
            "hash":proof["hash"],
            "size":proof["size"]
        });
        if include_content {
            let bytes = super::scope::read_frozen_source(snapshot_id, path, proof)?;
            let content = std::str::from_utf8(&bytes)
                .map_err(|_| "config_missing：冻结源码正文不是有效 UTF-8")?;
            let expected_lines = proof["totalLines"]
                .as_u64()
                .ok_or("config_missing：冻结源码行数缺失")?;
            if content.lines().count() as u64 != expected_lines {
                return Err(format!(
                    "SOURCE_SCOPE_CHANGED：冻结源码行数与承诺不符：{path}"
                ));
            }
            row["content"] = json!(content);
        }
        files.push(row);
    }
    let index = json!({
        "kind":"frozen_source_index",
        "schemaVersion":1,
        "snapshotId":snapshot_id,
        "generatedBy":"host",
        "lineNumberRule":"行号从 1 起且含端点；totalLines 为源文件实际行数，末尾换行不额外增加一行。",
        "referenceRule":"证据路径必须逐字来自 files[].path；startLine/endLine 必须落在 1..totalLines 内。禁止自动截行、改写行号或引用清单外路径。",
        "files":files
    });
    let path = root.join(SOURCE_INDEX_FILE);
    let bytes = serde_json::to_vec_pretty(&index).map_err(|error| error.to_string())?;
    let mut output = std::fs::OpenOptions::new()
        .write(true)
        .create_new(true)
        .open(&path)
        .map_err(|_| "permission_denied：无法写入宿主源码索引")?;
    output
        .write_all(&bytes)
        .and_then(|_| output.sync_all())
        .map_err(|_| "permission_denied：无法写入宿主源码索引")?;
    let mut permissions = output
        .metadata()
        .map_err(|_| "permission_denied：无法读取宿主源码索引属性")?
        .permissions();
    permissions.set_readonly(true);
    std::fs::set_permissions(&path, permissions)
        .map_err(|_| "permission_denied：无法保护宿主源码索引")?;
    Ok(SOURCE_INDEX_FILE.into())
}

pub(super) const SOURCE_NAVIGATION_FILE: &str = ".nestcraft-source-navigation.json";
const NAVIGATION_LIMIT: usize = 1024 * 1024;
const NAVIGATION_ANCHORS_PER_PATH: usize = 24;
const NAVIGATION_QUOTE_BYTES: usize = 256;

/// Static candidate locations only. Always read the immutable host snapshot,
/// never the working tree, baseline requirements, docs or scoring material.
pub(super) fn write_source_navigation(root: &Path, snapshots: &Value) -> Result<String, String> {
    let scope = &snapshots["__sourceScope"];
    let snapshot_id = scope["snapshotId"]
        .as_str()
        .ok_or("config_missing：缺少冻结源码代")?;
    let ledger = scope["evidenceFiles"]
        .as_object()
        .or_else(|| snapshots["__reverseSources"].as_object())
        .filter(|rows| !rows.is_empty())
        .ok_or("config_missing：缺少冻结源码导航清单")?;
    if scope["fileCount"].as_u64() != Some(ledger.len() as u64) {
        return Err("config_missing：源码导航清单数量不匹配".into());
    }
    let mut paths = ledger.keys().collect::<Vec<_>>();
    paths.sort();
    let mut rows = Vec::with_capacity(paths.len());
    for path in &paths {
        let source = Path::new(path.as_str());
        if path.contains('\\')
            || source
                .components()
                .any(|c| !matches!(c, Component::Normal(_)))
            || path.split('/').any(|part| {
                part.is_empty()
                    || matches!(
                        part.to_ascii_lowercase().as_str(),
                        "docs" | ".nestcraft" | ".git" | "secrets" | ".ssh" | "t0"
                    )
                    || part.to_ascii_lowercase().starts_with(".env")
                    || matches!(
                        part.to_ascii_lowercase().as_str(),
                        "secrets.json"
                            | "credentials"
                            | "credentials.json"
                            | "id_rsa"
                            | "id_ed25519"
                            | ".npmrc"
                            | ".pypirc"
                    )
            })
            || matches!(
                source
                    .extension()
                    .and_then(|e| e.to_str())
                    .unwrap_or("")
                    .to_ascii_lowercase()
                    .as_str(),
                "pem" | "key" | "p12" | "pfx" | "jks" | "keystore" | "der" | "md" | "txt"
            )
        {
            return Err("permission_denied：导航只允许已冻结的非敏感源码路径".into());
        }
        let proof = &ledger[*path];
        if proof["hash"].as_str().is_none()
            || proof["totalLines"].as_u64().is_none()
            || proof["size"].as_u64().is_none()
        {
            return Err("config_missing：源码导航proof不完整".into());
        }
        rows.push(json!({"path":path,"hash":proof["hash"],"totalLines":proof["totalLines"],"size":proof["size"],"facets":proof["facets"],
            "anchors":[],"truncated":false,"fullSourcePath":path}));
    }
    let mut index = json!({"kind":"frozen_source_navigation","schemaVersion":1,"snapshotId":snapshot_id,"manifestHash":scope["manifestHash"],
        "generatedBy":"host","candidateOnly":true,"rule":"仅静态候选定位，不是业务证据；命中须回完整冻结源码确认，无命中不能排除path。truncated表示候选锚点或quote省略，不表示源码被截断。",
        "maxAnchorsPerPath":NAVIGATION_ANCHORS_PER_PATH,"maxQuoteBytes":NAVIGATION_QUOTE_BYTES,"maxBytes":NAVIGATION_LIMIT,"files":rows});
    let mut used = serde_json::to_vec_pretty(&index)
        .map_err(|e| e.to_string())?
        .len();
    if used > NAVIGATION_LIMIT {
        return Err("config_missing：完整导航路径元信息超过1MiB，不截断清单".into());
    }
    let matcher = regex::Regex::new(
        r"(?x)
        \bpub(?:\([^)]*\))?\s+(?:async\s+)?fn\s+
        |\bexport\s+
        |tauri::(?:command|generate_handler\s*!)
        |\binvoke\s*(?:<[^>]*>)?\s*\(
        |(?i:\bCREATE\s+TABLE(?:\s+IF\s+NOT\s+EXISTS)?\s+)
        |<Route\b
        |\bcreateBrowserRouter\s*\(
        |@(?:app|router|bp|blueprint)\.(?:get|post|put|delete|patch|route)\s*\(
        |@(?:GetMapping|PostMapping|PutMapping|DeleteMapping|PatchMapping|RequestMapping)\b
        |\bRouter::new\s*\(
        |\.(?:route|route_service|HandleFunc|GET|POST|PUT|DELETE|PATCH)\s*\(
        |\broute\s*\(
        |\b(?:path|route)\s*[:=]
        |\bonClick\b
        ",
    )
    .map_err(|e| e.to_string())?;
    for (i, path) in paths.iter().enumerate() {
        let proof = &ledger[*path];
        let bytes = super::scope::read_frozen_source(snapshot_id, path, proof)?;
        // Lossy decoding would produce quotes that never existed in the source.
        let text =
            std::str::from_utf8(&bytes).map_err(|_| "config_missing：源码导航要求UTF-8原文")?;
        if text.lines().count() as u64 != proof["totalLines"].as_u64().unwrap() {
            return Err("SOURCE_SCOPE_CHANGED：源码导航行数与冻结proof不符".into());
        }
        let row = &mut index["files"][i];
        let mut count = 0;
        for (line_number, line) in text.lines().enumerate() {
            let Some(found) = matcher.find(line) else {
                continue;
            };
            if count >= NAVIGATION_ANCHORS_PER_PATH {
                row["truncated"] = json!(true);
                continue;
            }
            // Start at the actual matched UTF-8 boundary, including on minified
            // long lines; the exact bounded quote is independently hash-bound.
            let quote = &line[found.start()..];
            let mut end = quote.len().min(NAVIGATION_QUOTE_BYTES);
            while !quote.is_char_boundary(end) {
                end -= 1;
            }
            let quote = &quote[..end];
            let anchor = json!({"line":line_number+1,"startLine":line_number+1,"endLine":line_number+1,
                "hash":proof["hash"],"quote":quote,"quoteHash":store::hash(quote),"quoteTruncated":found.start()+end<line.len()});
            // Pretty anchor is nested six spaces deeper than its standalone
            // form; this conservative reserve includes indentation and commas.
            let extra = serde_json::to_vec_pretty(&anchor)
                .map_err(|e| e.to_string())?
                .len()
                + 256;
            if used + extra > NAVIGATION_LIMIT {
                row["truncated"] = json!(true);
                continue;
            }
            used += extra;
            row["anchors"].as_array_mut().unwrap().push(anchor);
            count += 1;
            if found.start() + end < line.len() {
                row["truncated"] = json!(true);
            }
        }
    }
    // Final exact serialization is the authority, not an estimated byte count.
    let body = serde_json::to_vec_pretty(&index).map_err(|e| e.to_string())?;
    if body.len() > NAVIGATION_LIMIT {
        return Err("config_missing：源码导航超过1MiB，不输出不完整索引".into());
    }
    let target = root.join(SOURCE_NAVIGATION_FILE);
    let mut output = std::fs::OpenOptions::new()
        .write(true)
        .create_new(true)
        .open(&target)
        .map_err(|_| "permission_denied：无法新建冻结源码导航")?;
    output
        .write_all(&body)
        .and_then(|_| output.sync_all())
        .map_err(|_| "permission_denied：无法写入冻结源码导航")?;
    let mut permissions = output.metadata().map_err(|e| e.to_string())?.permissions();
    permissions.set_readonly(true);
    std::fs::set_permissions(target, permissions).map_err(|e| e.to_string())?;
    Ok(SOURCE_NAVIGATION_FILE.into())
}

/// 修正循环开始前复核当前工作区源码仍与冻结代逐字节一致。CLI 不得通过改动
/// 工作区源码让证据“变对”；发现漂移立即停止，不进入内容修正。
pub(super) fn verify_projected_sources(root: &Path, ledger: &Value) -> Result<(), String> {
    let entries = ledger
        .as_object()
        .ok_or("config_missing：冻结源码索引缺失")?;
    if entries.is_empty() {
        return Err("SOURCE_SCOPE_CHANGED：冻结源码索引为空".into());
    }
    for (relative, proof) in entries {
        let path = checked_path(root, relative)?;
        let metadata = std::fs::symlink_metadata(&path)
            .map_err(|_| format!("SOURCE_SCOPE_CHANGED：修正工作区源码不可读：{relative}"))?;
        if !metadata.is_file() {
            return Err(format!(
                "SOURCE_SCOPE_CHANGED：修正工作区源码不是普通文件：{relative}"
            ));
        }
        let size = proof["size"]
            .as_u64()
            .ok_or("config_missing：冻结源码大小缺失")?;
        if metadata.len() != size {
            return Err(format!(
                "SOURCE_SCOPE_CHANGED：修正工作区源码大小变化：{relative}"
            ));
        }
        let expected = proof["hash"]
            .as_str()
            .ok_or("config_missing：冻结源码哈希缺失")?;
        if hash_file(&path)? != expected {
            return Err(format!(
                "SOURCE_SCOPE_CHANGED：修正工作区源码已变化：{relative}"
            ));
        }
    }
    Ok(())
}

/// 每次校验前把本次原件复制到工作区只读位置，供同一节点下轮修正读取，
/// 同时避免新产物覆盖旧原件。真正的跨运行封存由 handoff 完成。
pub(super) fn stage_repair_originals(
    root: &Path,
    attempt: u64,
    files: &[(String, String)],
) -> Result<Value, String> {
    let relative = PathBuf::from(".nestcraft-repair").join(format!("attempt-{attempt:03}"));
    let directory = ensure_directory(root, &relative)?;
    let mut rows = Vec::with_capacity(files.len());
    for (name, body) in files {
        let path = Path::new(name);
        if path.as_os_str().is_empty()
            || path
                .components()
                .any(|component| !matches!(component, Component::Normal(_)))
        {
            return Err("permission_denied：产物文件名不能包含目录或父路径".into());
        }
        let target = directory.join(name);
        std::fs::OpenOptions::new()
            .write(true)
            .create_new(true)
            .open(&target)
            .and_then(|mut file| file.write_all(body.as_bytes()))
            .map_err(|_| "permission_denied：无法封存本次产物原件")?;
        rows.push(json!({
            "name":name,
            "path":relative.join(name).to_string_lossy().replace('\\', "/"),
            "hash":store::hash(body),
            "byteLength":body.len()
        }));
    }
    Ok(json!({
        "directory":relative.to_string_lossy().replace('\\', "/"),
        "files":rows
    }))
}

/// 已封存原件后清空本节点产物目录，确保下轮修正从干净输出开始，不会把旧页
/// 与新页混合后误判为通过。只接受普通文件；出现符号链接或子目录即拒绝。
pub(super) fn clear_node_results(root: &Path, directory: &str) -> Result<(), String> {
    let dir = checked_path(root, directory)?;
    for entry in
        std::fs::read_dir(&dir).map_err(|_| "permission_denied：无法读取节点产物目录以准备修正")?
    {
        let entry = entry.map_err(|_| "permission_denied：节点产物目录无法完整读取")?;
        let metadata = std::fs::symlink_metadata(entry.path())
            .map_err(|_| "permission_denied：无法检查待清理的节点产物")?;
        if !metadata.is_file() || link(&metadata) {
            return Err("permission_denied：节点产物目录包含非普通文件，已停止修正".into());
        }
        std::fs::remove_file(entry.path())
            .map_err(|_| "permission_denied：无法清理旧产物，已停止修正")?;
    }
    Ok(())
}

pub(super) fn write_repair_diagnostics(
    root: &Path,
    attempt: u64,
    value: &Value,
) -> Result<String, String> {
    let directory = ensure_directory(root, Path::new(".nestcraft-repair"))?;
    let name = format!("diagnostics-{attempt:03}.json");
    let relative = format!(".nestcraft-repair/{name}");
    let bytes = serde_json::to_vec_pretty(value).map_err(|error| error.to_string())?;
    std::fs::OpenOptions::new()
        .write(true)
        .create_new(true)
        .open(directory.join(&name))
        .and_then(|mut file| file.write_all(&bytes))
        .map_err(|_| "permission_denied：无法写入修正诊断")?;
    Ok(relative)
}

pub fn verify_handoff(
    root: &Path,
    run_id: &str,
    handoff: &Handoff,
    expected: &str,
) -> Result<(), String> {
    if Path::new(&handoff.path).parent() != Some(handoff_directory(run_id)?.as_path()) {
        return Err("permission_denied：产物引用不属于本次运行".into());
    }
    let path = checked_path(root, &handoff.path)?;
    let metadata = std::fs::metadata(&path).map_err(|_| "config_missing：引用的产物不可读")?;
    if !metadata.is_file()
        || metadata.len() != expected.len() as u64
        || handoff.hash != store::hash(expected)
    {
        return Err("config_missing：引用的产物与已保存版本不一致".into());
    }
    let mut file = std::fs::File::open(path).map_err(|_| "config_missing：引用的产物不可读")?;
    let mut position = 0;
    let mut chunk = [0; 8192];
    loop {
        let size = file
            .read(&mut chunk)
            .map_err(|_| "config_missing：引用的产物不可读")?;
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

pub(super) fn project_handoff(
    source: &Path,
    destination: &Path,
    run_id: &str,
    handoff: &Handoff,
    text: &str,
) -> Result<(), String> {
    verify_handoff(source, run_id, handoff, text)?;
    let relative = Path::new(&handoff.path);
    let name = relative
        .file_name()
        .and_then(|name| name.to_str())
        .ok_or("产物文件名无效")?;
    create_result(destination, &handoff_directory(run_id)?, name, text)?;
    Ok(())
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
    fn remove_source_index(root: &Path) {
        let path = root.join(SOURCE_INDEX_FILE);
        if path.exists() {
            let mut permissions = std::fs::metadata(&path).unwrap().permissions();
            permissions.set_readonly(false);
            std::fs::set_permissions(&path, permissions).unwrap();
        }
        std::fs::remove_dir_all(root).unwrap();
    }

    #[test]
    fn source_index_embeds_verified_frozen_contents_for_small_snapshot() {
        let source = "fn main() { println!(\"冻结快照\"); }\n";
        let (root, _frozen, snapshots) = navigation_fixture(&[("src/main.rs", source.to_string())]);
        std::fs::write(root.join("src/main.rs"), "工作区已变化").unwrap();
        let destination = root.join("scratch");
        std::fs::create_dir(&destination).unwrap();

        assert_eq!(
            write_source_index(&destination, &snapshots).unwrap(),
            SOURCE_INDEX_FILE
        );
        let index: Value =
            serde_json::from_slice(&std::fs::read(destination.join(SOURCE_INDEX_FILE)).unwrap())
                .unwrap();
        let row = &index["files"][0];
        assert_eq!(row["content"], source);
        assert_eq!(row["size"], source.len() as u64);
        assert_eq!(row["hash"], store::hash(source));
        assert_eq!(row["totalLines"], source.lines().count() as u64);
        assert!(std::fs::metadata(destination.join(SOURCE_INDEX_FILE))
            .unwrap()
            .permissions()
            .readonly());
        remove_source_index(&destination);
        std::fs::remove_dir_all(root).unwrap();
    }

    #[test]
    fn source_index_keeps_metadata_only_when_snapshot_exceeds_content_limit() {
        let exact_source = "x".repeat(SOURCE_INDEX_CONTENT_LIMIT as usize);
        let (exact_root, _frozen, exact_snapshots) =
            navigation_fixture(&[("src/exact.rs", exact_source.clone())]);
        let exact_destination = exact_root.join("scratch");
        std::fs::create_dir(&exact_destination).unwrap();

        write_source_index(&exact_destination, &exact_snapshots).unwrap();
        let exact_index: Value = serde_json::from_slice(
            &std::fs::read(exact_destination.join(SOURCE_INDEX_FILE)).unwrap(),
        )
        .unwrap();
        assert_eq!(exact_index["files"][0]["content"], exact_source);
        remove_source_index(&exact_destination);
        std::fs::remove_dir_all(exact_root).unwrap();

        let source = "x".repeat(SOURCE_INDEX_CONTENT_LIMIT as usize + 1);
        let (root, _frozen, snapshots) = navigation_fixture(&[("src/large.rs", source)]);
        let destination = root.join("scratch");
        std::fs::create_dir(&destination).unwrap();

        write_source_index(&destination, &snapshots).unwrap();
        let index: Value =
            serde_json::from_slice(&std::fs::read(destination.join(SOURCE_INDEX_FILE)).unwrap())
                .unwrap();
        let row = &index["files"][0];
        assert_eq!(row.as_object().unwrap().len(), 4);
        assert_eq!(row["size"], SOURCE_INDEX_CONTENT_LIMIT + 1);
        assert!(row.get("content").is_none());
        remove_source_index(&destination);
        std::fs::remove_dir_all(root).unwrap();
    }

    fn navigation_fixture(
        contents: &[(&str, String)],
    ) -> (PathBuf, super::super::scope::FrozenScope, Value) {
        let root = std::env::temp_dir().join(format!("scan-navigation-{}", uuid::Uuid::new_v4()));
        std::fs::create_dir_all(&root).unwrap();
        for (path, body) in contents {
            let target = root.join(path);
            std::fs::create_dir_all(target.parent().unwrap()).unwrap();
            std::fs::write(target, body).unwrap();
        }
        let inventory =
            super::super::scope::inventory(root.to_str().unwrap(), "reverse", true).unwrap();
        let frozen = super::super::scope::freeze(root.to_str().unwrap(), &inventory).unwrap();
        let mut scope = serde_json::to_value(inventory).unwrap();
        scope["snapshotId"] = json!(frozen.id);
        scope["evidenceFiles"] = frozen.evidence_files.clone();
        let snapshots = json!({"__sourceScope":scope,"__reverseSources":frozen.evidence_files});
        (root, frozen, snapshots)
    }
    fn remove_navigation(root: &Path) {
        let path = root.join(SOURCE_NAVIGATION_FILE);
        if path.exists() {
            let mut p = std::fs::metadata(&path).unwrap().permissions();
            p.set_readonly(false);
            std::fs::set_permissions(&path, p).unwrap();
        }
        std::fs::remove_dir_all(root).unwrap();
    }
    #[test]
    fn navigation_reads_frozen_not_worktree_and_retains_all_proofs() {
        let source="#[tauri::command]\npub async fn save() {}\nconst a = invoke('save');\nexport const Button = () => <button onClick={save}/>;\n";
        let (root, _frozen, s) = navigation_fixture(&[
            ("src/a.tsx", source.into()),
            ("src/b.rs", "const VALUE: u32 = 1;\n".into()),
        ]);
        std::fs::write(root.join("src/a.tsx"), "WORKTREE ONLY SECRET").unwrap();
        let dest = root.join("scratch");
        std::fs::create_dir(&dest).unwrap();
        assert_eq!(
            write_source_navigation(&dest, &s).unwrap(),
            SOURCE_NAVIGATION_FILE
        );
        let body = std::fs::read(dest.join(SOURCE_NAVIGATION_FILE)).unwrap();
        assert!(body.len() <= NAVIGATION_LIMIT);
        let v: Value = serde_json::from_slice(&body).unwrap();
        assert_eq!(v["files"].as_array().unwrap().len(), 2);
        assert_eq!(v["candidateOnly"], true);
        assert_eq!(v["snapshotId"], s["__sourceScope"]["snapshotId"]);
        for row in v["files"].as_array().unwrap() {
            let path = row["path"].as_str().unwrap();
            let proof = &s["__reverseSources"][path];
            for field in ["hash", "size", "totalLines", "facets"] {
                assert_eq!(row[field], proof[field]);
            }
            for a in row["anchors"].as_array().unwrap() {
                let line = source
                    .lines()
                    .nth(a["line"].as_u64().unwrap() as usize - 1)
                    .unwrap();
                let quote = a["quote"].as_str().unwrap();
                assert!(line.contains(quote));
                assert_eq!(a["hash"], proof["hash"]);
                assert_eq!(a["quoteHash"], store::hash(quote));
            }
        }
        assert_eq!(v["files"][0]["anchors"].as_array().unwrap().len(), 4);
        assert_eq!(v["files"][1]["anchors"], json!([]));
        assert_eq!(v["files"][1]["truncated"], false);
        assert!(std::fs::metadata(dest.join(SOURCE_NAVIGATION_FILE))
            .unwrap()
            .permissions()
            .readonly());
        assert!(write_source_navigation(&dest, &s).is_err());
        remove_navigation(&dest);
        std::fs::remove_dir_all(root).unwrap();
    }
    #[test]
    fn navigation_bounds_utf8_quotes_and_marks_omitted_anchors() {
        let text = format!("{}\n", format!("export const x = '{}';", "界".repeat(300)))
            .repeat(NAVIGATION_ANCHORS_PER_PATH + 8);
        let (root, _frozen, s) = navigation_fixture(&[("src/long.ts", text.clone())]);
        let dest = root.join("scratch");
        std::fs::create_dir(&dest).unwrap();
        write_source_navigation(&dest, &s).unwrap();
        let v: Value =
            serde_json::from_slice(&std::fs::read(dest.join(SOURCE_NAVIGATION_FILE)).unwrap())
                .unwrap();
        let row = &v["files"][0];
        assert_eq!(row["truncated"], true);
        assert_eq!(
            row["anchors"].as_array().unwrap().len(),
            NAVIGATION_ANCHORS_PER_PATH
        );
        for a in row["anchors"].as_array().unwrap() {
            let quote = a["quote"].as_str().unwrap();
            assert!(quote.len() <= NAVIGATION_QUOTE_BYTES);
            assert!(text
                .lines()
                .nth(a["line"].as_u64().unwrap() as usize - 1)
                .unwrap()
                .contains(quote));
            assert_eq!(a["quoteTruncated"], true);
            assert_eq!(a["quoteHash"], store::hash(quote));
        }
        remove_navigation(&dest);
        std::fs::remove_dir_all(root).unwrap();
    }
    #[test]
    fn navigation_rejects_drift_sensitive_and_oversize_metadata_without_output() {
        let (root, _frozen, s) = navigation_fixture(&[("src/a.rs", "pub fn a() {}\n".into())]);
        let dest = root.join("scratch");
        std::fs::create_dir(&dest).unwrap();
        let mut drift = s.clone();
        drift["__sourceScope"]["evidenceFiles"]["src/a.rs"]["hash"] = json!("sha256:wrong");
        assert!(write_source_navigation(&dest, &drift)
            .unwrap_err()
            .contains("SOURCE_SCOPE_CHANGED"));
        let proof = s["__reverseSources"]["src/a.rs"].clone();
        for path in [
            "docs/spec.rs",
            ".env",
            "src/secrets.json",
            "src/key.pem",
            "../src/a.rs",
        ] {
            let mut bad = s.clone();
            bad["__sourceScope"]["evidenceFiles"] = json!({path:proof});
            assert!(write_source_navigation(&dest, &bad).is_err());
            assert!(!dest.join(SOURCE_NAVIGATION_FILE).exists());
        }
        let mut big = s.clone();
        big["__sourceScope"]["evidenceFiles"]["src/a.rs"]["facets"] =
            json!(["x".repeat(NAVIGATION_LIMIT)]);
        assert!(write_source_navigation(&dest, &big)
            .unwrap_err()
            .contains("不截断清单"));
        assert!(!dest.join(SOURCE_NAVIGATION_FILE).exists());
        std::fs::remove_dir_all(root).unwrap();
    }
    #[test]
    fn navigation_total_budget_keeps_complete_path_list() {
        let text = format!("export const x = '{}';\n", "界".repeat(100))
            .repeat(NAVIGATION_ANCHORS_PER_PATH + 4);
        let contents = (0..400)
            .map(|i| (format!("src/f{i:03}.ts"), text.clone()))
            .collect::<Vec<_>>();
        let borrowed = contents
            .iter()
            .map(|(p, t)| (p.as_str(), t.clone()))
            .collect::<Vec<_>>();
        let (root, _frozen, s) = navigation_fixture(&borrowed);
        let dest = root.join("scratch");
        std::fs::create_dir(&dest).unwrap();
        write_source_navigation(&dest, &s).unwrap();
        let body = std::fs::read(dest.join(SOURCE_NAVIGATION_FILE)).unwrap();
        assert!(body.len() <= NAVIGATION_LIMIT);
        let v: Value = serde_json::from_slice(&body).unwrap();
        assert_eq!(v["files"].as_array().unwrap().len(), 400);
        assert!(v["files"].as_array().unwrap().iter().any(|r| r["anchors"]
            .as_array()
            .unwrap()
            .len()
            < NAVIGATION_ANCHORS_PER_PATH));
        for row in v["files"].as_array().unwrap() {
            assert!(s["__reverseSources"]
                .get(row["path"].as_str().unwrap())
                .is_some());
            if row["anchors"].as_array().unwrap().len() < NAVIGATION_ANCHORS_PER_PATH {
                assert_eq!(row["truncated"], true);
            }
        }
        remove_navigation(&dest);
        std::fs::remove_dir_all(root).unwrap();
    }
    #[test]
    fn navigation_extracts_ipc_routes_sql_tables_and_http_decorators() {
        let rust_src = "tauri::generate_handler![cmd_one, cmd_two]\nlet app = Router::new().route(\"/api/items\", get(list));\nCREATE TABLE IF NOT EXISTS task_item (id TEXT PRIMARY KEY);\n";
        let web_src = "const router = createBrowserRouter([{ path: '/home' }]);\nconst view = <Route path=\"/detail\" />;\n";
        let api_src =
            "@app.post(\"/v1/orders\")\ndef create_order(): pass\n@GetMapping(\"/v1/orders\")\n";
        let (root, _frozen, s) = navigation_fixture(&[
            ("src-tauri/src/lib.rs", rust_src.into()),
            ("src/router.tsx", web_src.into()),
            ("server/orders.py", api_src.into()),
        ]);
        let dest = root.join("scratch");
        std::fs::create_dir(&dest).unwrap();
        write_source_navigation(&dest, &s).unwrap();
        let v: Value =
            serde_json::from_slice(&std::fs::read(dest.join(SOURCE_NAVIGATION_FILE)).unwrap())
                .unwrap();
        let files = v["files"].as_array().unwrap();
        assert_eq!(files.len(), 3);
        for row in files {
            assert!(!row["anchors"].as_array().unwrap().is_empty(), "{row}");
        }
        remove_navigation(&dest);
        std::fs::remove_dir_all(root).unwrap();
    }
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
