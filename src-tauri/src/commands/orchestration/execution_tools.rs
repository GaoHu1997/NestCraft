//! 受限编排执行节点的文件工具。
//!
//! 该模块只提供业务工具和能力目录；调用方负责在每次调用前核对当前
//! run/attempt、取消、撤权与租约。模块不读取数据库，也不保存 authority。
//! 所有路径均以 `ExecutionFiles::root` 为边界，工具不提供 shell、网络或
//! 任意 MCP 转发。外部 CLI 通过已有 review artifact stdio 传输调用这些工具。

use globset::GlobBuilder;
use regex::Regex;
use serde_json::{json, Map, Value};
use std::fs::{self, File, OpenOptions};
use std::io::{Read, Write};
use std::path::{Component, Path, PathBuf};
use std::sync::Arc;
use walkdir::{DirEntry, WalkDir};

const MAX_RESPONSE_BYTES: usize = 256 * 1024;
const MAX_FILE_BYTES: u64 = 16 * 1024 * 1024;
// review_artifact_transport 当前单请求上限为64KiB；给请求JSON和MCP包留余量。
const MAX_REQUEST_TEXT_BYTES: usize = 48 * 1024;
const MAX_GLOB_PATHS: usize = 2000;
const MAX_GREP_MATCHES: usize = 2000;
const MAX_SCAN_FILES: usize = 10_000;
const MAX_CALL_ARGS_BYTES: usize = 56 * 1024;
const DEFAULT_READ_LINES: usize = 1000;
const MAX_READ_LINES: usize = 20_000;
const MAX_PATTERN_BYTES: usize = 64 * 1024;

const TOOL_NAMES: [&str; 5] = ["fs_read", "fs_glob", "fs_grep", "fs_write", "fs_edit"];
pub(super) type ScopeCheck = Arc<dyn Fn() -> Result<(), String> + Send + Sync>;

#[derive(Clone)]
pub(super) struct ExecutionFiles {
    root: PathBuf,
    read_only: bool,
    output_only: bool,
    /// Optional exact read exception for one upstream orchestration run.
    /// This never grants write access and is absent by default.
    read_prefix: Option<String>,
    authorization: Option<ScopeCheck>,
}

impl ExecutionFiles {
    pub(super) fn new(root: &Path, read_only: bool, output_only: bool) -> Result<Self, String> {
        Self::new_with_read_prefix(root, read_only, output_only, None)
    }

    /// Construct a file scope with an optional explicit read-only projection of one run.
    /// `read_prefix` must be exactly `.nestcraft/orchestration-runs/<run-id>`; reads may
    /// access files beneath it, but writes always use the normal protected-path policy.
    /// Callers must derive this prefix from trusted run identity, never tool input.
    pub(super) fn new_with_read_prefix(
        root: &Path,
        read_only: bool,
        output_only: bool,
        read_prefix: Option<&str>,
    ) -> Result<Self, String> {
        Self::new_with_scope(
            root,
            read_only,
            output_only,
            read_prefix,
            Arc::new(|| -> Result<(), String> { Ok(()) }),
        )
    }

    /// Construct a scope whose check is consulted before every tool call and again
    /// immediately before a write is committed. This narrows (but cannot eliminate)
    /// the race between an external revocation and the filesystem rename.
    pub(super) fn new_with_scope(
        root: &Path,
        read_only: bool,
        output_only: bool,
        read_prefix: Option<&str>,
        check: ScopeCheck,
    ) -> Result<Self, String> {
        if !root.is_absolute() {
            return Err("permission_denied：执行节点根目录必须是绝对路径".into());
        }
        let metadata = fs::symlink_metadata(root)
            .map_err(|_| "permission_denied：执行节点根目录不可读取".to_string())?;
        if crate::commands::fs::guard::reparse(&metadata) || !metadata.is_dir() {
            return Err("permission_denied：执行节点根目录不能是链接或非目录".into());
        }
        let canonical = fs::canonicalize(root)
            .map_err(|_| "permission_denied：执行节点根目录无法解析".to_string())?;
        if crate::commands::fs::guard::reparse(
            &fs::symlink_metadata(&canonical)
                .map_err(|_| "permission_denied：执行节点根目录无法复核".to_string())?,
        ) {
            return Err("permission_denied：执行节点根目录不能是重解析点".into());
        }
        let read_prefix = read_prefix.map(validate_run_read_prefix).transpose()?;
        Ok(Self {
            root: canonical,
            read_only,
            output_only,
            read_prefix,
            authorization: Some(check),
        })
    }

    pub(super) fn catalog(&self) -> Value {
        let mut tools = vec![
                tool_schema("fs_read", "path 为执行节点根目录相对路径。读取 UTF-8 文本；offset 从 1 开始，响应按行分页，单次响应不超过256KiB。", json!({
                    "type":"object","additionalProperties":false,
                    "properties":{"path":{"type":"string"},"offset":{"type":"integer","minimum":1},"limit":{"type":"integer","minimum":1,"maximum":MAX_READ_LINES}},
                    "required":["path"]
                })),
                tool_schema("fs_glob", "pattern 相对执行节点根目录。最多返回2000条；truncated=true 表示需要缩小 pattern 或分片。", json!({
                    "type":"object","additionalProperties":false,
                    "properties":{"pattern":{"type":"string","maxLength":MAX_PATTERN_BYTES}},
                    "required":["pattern"]
                })),
                tool_schema("fs_grep", "path 和返回的匹配路径均相对执行节点根目录。用正则检索 UTF-8 文本，结果按响应上限截取并标记 truncated。", json!({
                    "type":"object","additionalProperties":false,
                    "properties":{"pattern":{"type":"string","maxLength":MAX_PATTERN_BYTES},"path":{"type":"string"}},
                    "required":["pattern"]
                })),
                tool_schema("fs_write", "完整写入一个相对执行节点根目录的 UTF-8 文件；单次 content 不超过48KiB，整次请求JSON不超过56KiB。大于48KiB的结果请拆成多个有序输出文件。output_only 节点只能写 .nestcraft-output/。", json!({
                    "type":"object","additionalProperties":false,
                    "properties":{"path":{"type":"string"},"content":{"type":"string","maxLength":MAX_REQUEST_TEXT_BYTES}},
                    "required":["path","content"]
                })),
                tool_schema("fs_edit", "将 oldText 在一个 UTF-8 文件中精确替换一次；oldText/newText 单次各不超过48KiB且整次请求JSON不超过56KiB，使用 CAS 防止覆盖并发修改。", json!({
                    "type":"object","additionalProperties":false,
                    "properties":{"path":{"type":"string"},"oldText":{"type":"string","minLength":1,"maxLength":MAX_REQUEST_TEXT_BYTES},"newText":{"type":"string","maxLength":MAX_REQUEST_TEXT_BYTES}},
                    "required":["path","oldText","newText"]
                }))
        ];
        if self.read_only {
            tools.retain(|tool| !matches!(tool["name"].as_str(), Some("fs_write" | "fs_edit")));
        }
        Value::Array(tools)
    }

    pub(super) fn call(&self, name: &str, args: &Value) -> Result<Value, String> {
        self.check_authorization()?;
        if serde_json::to_vec(args)
            .map(|bytes| bytes.len() > MAX_CALL_ARGS_BYTES)
            .unwrap_or(true)
        {
            return Err("config_missing：工具请求参数总量超过56KiB，请缩小或分片".into());
        }
        let output = match name {
            "fs_read" => self.read(args)?,
            "fs_glob" => self.glob(args)?,
            "fs_grep" => self.grep(args)?,
            "fs_write" => self.write(args)?,
            "fs_edit" => self.edit(args)?,
            other => return Err(format!("unknown_tool：不支持文件工具 {other}")),
        };
        mcp_result(output)
    }

    fn read(&self, args: &Value) -> Result<Value, String> {
        let object = object_args(args, &["path", "offset", "limit"])?;
        let relative = required_string(object, "path")?;
        // MAX_READ_LINES limits returned rows only. A capped offset made every file
        // beyond that line count impossible to page through.
        let offset = optional_usize(object, "offset", 1, usize::MAX)?;
        let limit = optional_usize(object, "limit", DEFAULT_READ_LINES, MAX_READ_LINES)?;
        let target = self.existing_file_for_read(&relative)?;
        let bytes = self.read_existing_bytes_for_read(&relative, &target)?;
        let text = String::from_utf8(bytes)
            .map_err(|_| "config_missing：fs_read 只接受有效 UTF-8 文本".to_string())?;
        let all_lines: Vec<&str> = text.lines().collect();
        let start = offset.saturating_sub(1).min(all_lines.len());
        let mut selected = Vec::new();
        let mut truncated = false;
        for (index, line) in all_lines.iter().enumerate().skip(start).take(limit) {
            let candidate = json!({"line":index + 1,"text":line});
            selected.push(candidate);
            let payload = json!({"path":relative,"offset":offset,"limit":limit,"totalLines":all_lines.len(),"lines":selected,"truncated":false});
            if mcp_response_size(&payload)? > MAX_RESPONSE_BYTES {
                selected.pop();
                truncated = true;
                break;
            }
        }
        truncated |= start + selected.len() < all_lines.len();
        if selected.is_empty() && start < all_lines.len() {
            return Err(
                "config_missing：单行超过256KiB响应上限，请将输入格式化为多行后分页".into(),
            );
        }
        Ok(json!({
            "path":relative,
            "offset":offset,
            "limit":limit,
            "totalLines":all_lines.len(),
            "lines":selected,
            "truncated":truncated,
            "nextOffset": if start + selected.len() < all_lines.len() { Some(start + selected.len() + 1) } else { None }
        }))
    }

    fn glob(&self, args: &Value) -> Result<Value, String> {
        let object = object_args(args, &["pattern"])?;
        let pattern = required_string(object, "pattern")?;
        validate_pattern(&pattern, self.read_prefix.as_deref())?;
        let matcher = GlobBuilder::new(&pattern)
            .literal_separator(true)
            .backslash_escape(false)
            .build()
            .map_err(|error| format!("config_missing：glob pattern 无效：{error}"))?
            .compile_matcher();
        let mut paths = Vec::new();
        let mut truncated = false;
        let mut scanned = 0usize;
        for entry in self.walk_entries() {
            let entry = match entry {
                Ok(entry) => entry,
                Err(_) => continue,
            };
            if !self.allowed_entry(&entry) {
                continue;
            }
            scanned += 1;
            if scanned > MAX_SCAN_FILES {
                truncated = true;
                break;
            }
            let Some(relative) = self.relative(&entry.path()) else {
                continue;
            };
            if matcher.is_match(&relative) {
                if paths.len() >= MAX_GLOB_PATHS {
                    truncated = true;
                    break;
                }
                paths.push(relative);
            }
        }
        paths.sort();
        let mut result = json!({"pattern":pattern,"paths":paths,"truncated":truncated});
        while mcp_response_size(&result)? > MAX_RESPONSE_BYTES {
            let Some(rows) = result["paths"].as_array_mut() else {
                break;
            };
            if rows.pop().is_none() {
                return Err("exec_failed：fs_glob 响应超过256KiB，请缩小 pattern".into());
            }
            result["truncated"] = json!(true);
        }
        Ok(result)
    }

    fn grep(&self, args: &Value) -> Result<Value, String> {
        let object = object_args(args, &["pattern", "path"])?;
        let pattern = required_string(object, "pattern")?;
        if pattern.len() > MAX_PATTERN_BYTES || pattern.contains('\0') {
            return Err("config_missing：grep pattern 过长或包含控制字符".into());
        }
        let regex = Regex::new(&pattern)
            .map_err(|error| format!("config_missing：grep 正则无效：{error}"))?;
        let scope = match object.get("path") {
            Some(Value::String(path)) => self.existing_path_for_read(path)?,
            Some(_) => return Err("config_missing：grep.path 必须是字符串".into()),
            None => self.root.clone(),
        };
        let mut matches = Vec::new();
        let mut truncated = false;
        let mut scanned = 0usize;
        let entries: Box<dyn Iterator<Item = Result<DirEntry, walkdir::Error>>> = if scope.is_dir()
        {
            Box::new(WalkDir::new(scope).follow_links(false).into_iter())
        } else {
            let entry = WalkDir::new(scope).max_depth(0).into_iter();
            Box::new(entry)
        };
        for entry in entries {
            let entry = match entry {
                Ok(entry) => entry,
                Err(_) => continue,
            };
            if !self.allowed_entry(&entry) || !entry.file_type().is_file() {
                continue;
            }
            scanned += 1;
            if scanned > MAX_SCAN_FILES {
                truncated = true;
                break;
            }
            let Some(relative) = self.relative(entry.path()) else {
                continue;
            };
            let bytes = match self.read_existing_bytes_for_read(&relative, entry.path()) {
                Ok(bytes) => bytes,
                Err(_) => continue,
            };
            let Ok(text) = String::from_utf8(bytes) else {
                continue;
            };
            for (line_index, line) in text.lines().enumerate() {
                if !regex.is_match(line) {
                    continue;
                }
                if matches.len() >= MAX_GREP_MATCHES {
                    truncated = true;
                    break;
                }
                let line_text = if line.len() > 16 * 1024 {
                    format!("{}…", &line[..safe_utf8_boundary(line, 16 * 1024)])
                } else {
                    line.to_string()
                };
                matches.push(json!({"path":relative,"line":line_index + 1,"text":line_text}));
                let payload = json!({"pattern":pattern,"matches":matches,"truncated":false});
                if mcp_response_size(&payload)? > MAX_RESPONSE_BYTES {
                    matches.pop();
                    truncated = true;
                    break;
                }
            }
            if truncated {
                break;
            }
        }
        Ok(json!({"pattern":pattern,"matches":matches,"truncated":truncated}))
    }

    fn write(&self, args: &Value) -> Result<Value, String> {
        let object = object_args(args, &["path", "content"])?;
        let relative = required_string(object, "path")?;
        let content = required_text(object, "content")?;
        self.ensure_writable(&relative)?;
        if content.len() > MAX_REQUEST_TEXT_BYTES {
            return Err("config_missing：fs_write 单次 content 上限为48KiB，请由调用方分片".into());
        }
        let target = self.writable_target(&relative)?;
        let _permit = file_permit(&target)?;
        #[cfg(windows)]
        let parent_guard = Some(self.rooted_parent(&relative)?);
        #[cfg(not(windows))]
        let parent_guard: Option<crate::commands::fs::guard::RootedPath> = None;
        let replaced = target.exists();
        atomic_write(
            &target,
            content.as_bytes(),
            parent_guard.as_ref(),
            self.authorization.as_ref(),
        )?;
        Ok(json!({"path":relative,"bytes":content.len(),"complete":true,"replaced":replaced}))
    }

    fn edit(&self, args: &Value) -> Result<Value, String> {
        let object = object_args(args, &["path", "oldText", "newText"])?;
        let relative = required_string(object, "path")?;
        let old_text = required_text(object, "oldText")?;
        let new_text = required_text(object, "newText")?;
        self.ensure_writable(&relative)?;
        if old_text.is_empty() {
            return Err("config_missing：fs_edit.oldText 不能为空".into());
        }
        if new_text.len() > MAX_REQUEST_TEXT_BYTES || old_text.len() > MAX_REQUEST_TEXT_BYTES {
            return Err("config_missing：fs_edit 单次 oldText 与 newText 各限48KiB且请求总量限56KiB，请缩小匹配范围".into());
        }
        let target = self.existing_file(&relative)?;
        let _permit = file_permit(&target)?;
        #[cfg(windows)]
        let parent_guard = Some(self.rooted_parent(&relative)?);
        #[cfg(not(windows))]
        let parent_guard: Option<crate::commands::fs::guard::RootedPath> = None;
        let before = self.read_existing_bytes(&relative, &target)?;
        let before_text = String::from_utf8(before.clone())
            .map_err(|_| "config_missing：fs_edit 只接受有效 UTF-8 文本".to_string())?;
        let occurrences = count_overlapping(&before_text, &old_text);
        if occurrences != 1 {
            return Err(format!(
                "config_missing：fs_edit 要求 oldText 精确出现一次，实际 {occurrences} 次"
            ));
        }
        let after = before_text.replacen(&old_text, &new_text, 1);
        if after.len() as u64 > MAX_FILE_BYTES {
            return Err("config_missing：编辑结果超过16MiB文件上限".into());
        }
        let current = self.read_existing_bytes(&relative, &target)?;
        if current != before {
            return Err("conflict：编辑期间文件已变化，未覆盖原件".into());
        }
        atomic_write(
            &target,
            after.as_bytes(),
            parent_guard.as_ref(),
            self.authorization.as_ref(),
        )?;
        Ok(json!({"path":relative,"bytes":after.len(),"complete":true,"replaced":true}))
    }

    fn existing_path(&self, relative: &str) -> Result<PathBuf, String> {
        validate_relative(relative)?;
        let path = super::files::checked_path(&self.root, relative)?;
        self.validate_existing(&path, false)?;
        Ok(path)
    }

    fn existing_path_for_read(&self, relative: &str) -> Result<PathBuf, String> {
        validate_relative_with_prefix(relative, self.read_prefix.as_deref())?;
        let path = super::files::checked_path(&self.root, relative)?;
        self.validate_existing(&path, false)?;
        Ok(path)
    }

    fn existing_file(&self, relative: &str) -> Result<PathBuf, String> {
        let path = self.existing_path(relative)?;
        let metadata =
            fs::metadata(&path).map_err(|_| "config_missing：文件不存在或不可读取".to_string())?;
        if !metadata.is_file() {
            return Err("config_missing：目标不是普通文件".into());
        }
        reject_hardlink(&path, &metadata)?;
        Ok(path)
    }

    fn existing_file_for_read(&self, relative: &str) -> Result<PathBuf, String> {
        let path = self.existing_path_for_read(relative)?;
        let metadata =
            fs::metadata(&path).map_err(|_| "config_missing：文件不存在或不可读取".to_string())?;
        if !metadata.is_file() {
            return Err("config_missing：目标不是普通文件".into());
        }
        reject_hardlink(&path, &metadata)?;
        Ok(path)
    }

    fn writable_target(&self, relative: &str) -> Result<PathBuf, String> {
        validate_relative(relative)?;
        let target = self.root.join(relative);
        if target.exists() {
            self.validate_existing(&super::files::checked_path(&self.root, relative)?, true)?;
        } else {
            let parent = target
                .parent()
                .ok_or("permission_denied：目标父目录不存在")?;
            self.ensure_parent(parent)?;
        }
        Ok(target)
    }

    fn ensure_parent(&self, parent: &Path) -> Result<(), String> {
        let relative = parent
            .strip_prefix(&self.root)
            .map_err(|_| "permission_denied：目标父目录越界".to_string())?;
        for component in relative.components() {
            if !matches!(component, Component::Normal(_)) {
                return Err("permission_denied：目标父目录路径无效".into());
            }
        }
        if !relative.as_os_str().is_empty() {
            super::files::ensure_directory(&self.root, relative)?;
        }
        let metadata = fs::symlink_metadata(parent)
            .map_err(|_| "permission_denied：目标父目录不可读取".to_string())?;
        if crate::commands::fs::guard::reparse(&metadata) || !metadata.is_dir() {
            return Err("permission_denied：目标父目录不能是链接或非目录".into());
        }
        Ok(())
    }

    #[cfg(windows)]
    fn rooted(
        &self,
        relative: &str,
        missing: bool,
    ) -> Result<crate::commands::fs::guard::RootedPath, String> {
        let root = self
            .root
            .to_str()
            .ok_or("permission_denied：根目录不是有效路径")?;
        crate::commands::fs::guard::RootedPath::new(root, relative, missing)
            .map_err(|error| format!("permission_denied：路径固定失败：{error}"))
    }

    #[cfg(windows)]
    fn rooted_parent(
        &self,
        relative: &str,
    ) -> Result<crate::commands::fs::guard::RootedPath, String> {
        let parent = Path::new(relative)
            .parent()
            .unwrap_or_else(|| Path::new(""));
        let parent = parent.to_string_lossy().replace('\\', "/");
        self.rooted(&parent, false)
    }

    fn read_existing_bytes(&self, relative: &str, path: &Path) -> Result<Vec<u8>, String> {
        #[cfg(windows)]
        {
            let rooted = self.rooted(relative, false)?;
            let file = rooted.read()?;
            return read_file_handle_limited(file, path, MAX_FILE_BYTES);
        }
        #[cfg(not(windows))]
        {
            let _ = relative;
            read_file_limited(path, MAX_FILE_BYTES)
        }
    }

    fn validate_existing(&self, path: &Path, for_write: bool) -> Result<(), String> {
        if !path.starts_with(&self.root) {
            return Err("permission_denied：路径越过执行节点根目录".into());
        }
        let mut current = path.to_path_buf();
        loop {
            let metadata = fs::symlink_metadata(&current)
                .map_err(|_| "config_missing：路径不存在或不可读取".to_string())?;
            if crate::commands::fs::guard::reparse(&metadata) {
                return Err("permission_denied：路径不能经过符号链接或重解析点".into());
            }
            if !current.starts_with(&self.root) {
                return Err("permission_denied：路径越过执行节点根目录".into());
            }
            if current == self.root {
                break;
            }
            current = current
                .parent()
                .ok_or("permission_denied：路径父级不存在")?
                .to_path_buf();
        }
        if let Ok(metadata) = fs::metadata(path) {
            if metadata.is_file() {
                reject_hardlink(path, &metadata)?;
            }
            if for_write && !metadata.is_file() {
                return Err("config_missing：写入目标必须是普通文件".into());
            }
        }
        Ok(())
    }

    fn ensure_writable(&self, relative: &str) -> Result<(), String> {
        if self.read_only {
            return Err("permission_denied：当前执行节点为只读模式".into());
        }
        if self.output_only && !is_output_path(relative) {
            return Err("permission_denied：当前节点只允许写入 .nestcraft-output/".into());
        }
        Ok(())
    }

    fn walk_entries(&self) -> impl Iterator<Item = Result<DirEntry, walkdir::Error>> + '_ {
        WalkDir::new(&self.root)
            .follow_links(false)
            .into_iter()
            .filter_entry(|entry| entry.path() == self.root || self.allowed_entry(entry))
    }

    fn allowed_entry(&self, entry: &DirEntry) -> bool {
        if entry.path() == self.root {
            return true;
        }
        let Some(relative) = self.relative(entry.path()) else {
            return false;
        };
        if blocked_relative(&relative)
            && !self.allowed_read_prefix_path(&relative)
            && !self.is_read_prefix_ancestor(&relative)
        {
            return false;
        }
        let metadata = match fs::symlink_metadata(entry.path()) {
            Ok(metadata) => metadata,
            Err(_) => return false,
        };
        if crate::commands::fs::guard::reparse(&metadata) {
            return false;
        }
        if metadata.is_file() && reject_hardlink(entry.path(), &metadata).is_err() {
            return false;
        }
        true
    }

    fn relative(&self, path: &Path) -> Option<String> {
        path.strip_prefix(&self.root)
            .ok()
            .map(|relative| relative.to_string_lossy().replace('\\', "/"))
            .filter(|relative| !relative.is_empty())
    }

    fn allowed_read_prefix_path(&self, relative: &str) -> bool {
        self.read_prefix
            .as_deref()
            .is_some_and(|prefix| path_has_prefix(relative, prefix))
    }

    fn is_read_prefix_ancestor(&self, relative: &str) -> bool {
        self.read_prefix.as_deref().is_some_and(|prefix| {
            prefix
                .strip_prefix(relative)
                .is_some_and(|suffix| suffix.starts_with('/'))
        })
    }

    fn check_authorization(&self) -> Result<(), String> {
        if let Some(check) = &self.authorization {
            check()?;
        }
        Ok(())
    }

    fn read_existing_bytes_for_read(&self, relative: &str, path: &Path) -> Result<Vec<u8>, String> {
        #[cfg(windows)]
        {
            let rooted = self.rooted(relative, false)?;
            let file = rooted.read()?;
            return read_file_handle_limited(file, path, MAX_FILE_BYTES);
        }
        #[cfg(not(windows))]
        {
            let _ = relative;
            read_file_limited(path, MAX_FILE_BYTES)
        }
    }
}

fn tool_schema(name: &str, description: &str, input_schema: Value) -> Value {
    json!({"name":name,"description":description,"inputSchema":input_schema})
}

fn mcp_result(payload: Value) -> Result<Value, String> {
    let text = serde_json::to_string(&payload).map_err(|error| error.to_string())?;
    let result = json!({"content":[{"type":"text","text":text}],"isError":false});
    if serde_json::to_vec(&result)
        .map(|bytes| bytes.len() > MAX_RESPONSE_BYTES)
        .unwrap_or(true)
    {
        return Err("exec_failed：文件工具响应超过256KiB，请使用分页或缩小范围".into());
    }
    Ok(result)
}

fn mcp_response_size(payload: &Value) -> Result<usize, String> {
    let text = serde_json::to_string(payload).map_err(|error| error.to_string())?;
    let response = json!({"content":[{"type":"text","text":text}],"isError":false});
    serde_json::to_vec(&response)
        .map(|bytes| bytes.len())
        .map_err(|error| error.to_string())
}

fn object_args<'a>(args: &'a Value, allowed: &[&str]) -> Result<&'a Map<String, Value>, String> {
    let object = args
        .as_object()
        .ok_or("config_missing：工具参数必须是JSON对象".to_string())?;
    if object.keys().any(|key| !allowed.contains(&key.as_str())) {
        let unknown = object
            .keys()
            .find(|key| !allowed.contains(&key.as_str()))
            .cloned()
            .unwrap_or_default();
        return Err(format!("config_missing：工具参数包含未知字段 {unknown}"));
    }
    Ok(object)
}

fn required_string(object: &Map<String, Value>, key: &str) -> Result<String, String> {
    let value = object
        .get(key)
        .ok_or_else(|| format!("config_missing：缺少工具参数 {key}"))?;
    let value = value
        .as_str()
        .ok_or_else(|| format!("config_missing：工具参数 {key} 必须是字符串"))?;
    if value.contains('\0') || value.chars().any(char::is_control) {
        return Err(format!("config_missing：工具参数 {key} 包含控制字符"));
    }
    Ok(value.to_string())
}

fn required_text(object: &Map<String, Value>, key: &str) -> Result<String, String> {
    let value = object
        .get(key)
        .ok_or_else(|| format!("config_missing：缺少工具参数 {key}"))?;
    let value = value
        .as_str()
        .ok_or_else(|| format!("config_missing：工具参数 {key} 必须是字符串"))?;
    if value.contains('\0')
        || value
            .chars()
            .any(|character| character.is_control() && !matches!(character, '\n' | '\r' | '\t'))
    {
        return Err(format!(
            "config_missing：工具参数 {key} 包含不支持的控制字符"
        ));
    }
    Ok(value.to_string())
}

fn optional_usize(
    object: &Map<String, Value>,
    key: &str,
    default: usize,
    maximum: usize,
) -> Result<usize, String> {
    let Some(value) = object.get(key) else {
        return Ok(default);
    };
    let value = value
        .as_u64()
        .ok_or_else(|| format!("config_missing：工具参数 {key} 必须是正整数"))?;
    let value =
        usize::try_from(value).map_err(|_| format!("config_missing：工具参数 {key} 过大"))?;
    if value == 0 || value > maximum {
        return Err(format!(
            "config_missing：工具参数 {key} 必须在1..={maximum}"
        ));
    }
    Ok(value)
}

fn validate_relative(relative: &str) -> Result<(), String> {
    validate_relative_with_prefix(relative, None)
}

fn validate_relative_with_prefix(relative: &str, read_prefix: Option<&str>) -> Result<(), String> {
    if relative.is_empty()
        || relative.len() > 32_768
        || relative.contains('\0')
        || relative.contains('\\')
        || Path::new(relative).is_absolute()
        || relative
            .split('/')
            .any(|part| part.is_empty() || part == "." || part == "..")
    {
        return Err(
            "permission_denied：路径必须是根目录内相对路径，不接受绝对路径、反斜杠或父目录".into(),
        );
    }
    if Path::new(relative)
        .components()
        .any(|component| !matches!(component, Component::Normal(_)))
    {
        return Err("permission_denied：路径包含无效组件".into());
    }
    if blocked_relative(relative)
        && !read_prefix.is_some_and(|prefix| path_has_prefix(relative, prefix))
    {
        return Err("permission_denied：路径属于受保护目录或凭据文件".into());
    }
    Ok(())
}

fn validate_run_read_prefix(prefix: &str) -> Result<String, String> {
    let parts: Vec<_> = prefix.split('/').collect();
    if parts.len() != 3
        || parts[0] != ".nestcraft"
        || parts[1] != "orchestration-runs"
        || parts[2].is_empty()
        || !parts[2]
            .bytes()
            .all(|byte| byte.is_ascii_alphanumeric() || matches!(byte, b'-' | b'_'))
    {
        return Err(
            "permission_denied：受限读取前缀必须是单一 run 的 .nestcraft/orchestration-runs/<rid>"
                .into(),
        );
    }
    Ok(prefix.to_owned())
}

fn path_has_prefix(path: &str, prefix: &str) -> bool {
    path == prefix
        || path
            .strip_prefix(prefix)
            .is_some_and(|suffix| suffix.starts_with('/'))
}

fn validate_pattern(pattern: &str, read_prefix: Option<&str>) -> Result<(), String> {
    if pattern.is_empty()
        || pattern.len() > MAX_PATTERN_BYTES
        || pattern.contains('\0')
        || pattern.contains('\\')
        || Path::new(pattern).is_absolute()
        || pattern.split('/').any(|part| part == ".." || part == ".")
    {
        return Err("permission_denied：glob pattern 必须是根目录内相对模式".into());
    }
    if blocked_pattern(pattern)
        && !read_prefix.is_some_and(|prefix| path_has_prefix(pattern, prefix))
    {
        return Err("permission_denied：glob pattern 命中受保护目录或凭据文件".into());
    }
    Ok(())
}

fn blocked_pattern(pattern: &str) -> bool {
    pattern.split('/').any(|part| {
        let lower = part.to_ascii_lowercase();
        lower == ".git"
            || lower == ".nestcraft"
            || lower == ".ssh"
            || lower == ".aws"
            || lower == ".azure"
            || lower == ".kube"
            || lower == ".gnupg"
            || lower == "secrets"
            || lower == "secret"
            || lower.starts_with(".env")
            || lower.starts_with("credential")
            || (cfg!(windows) && (part.contains(':') || reserved_windows_name(&lower)))
            || matches!(
                lower.as_str(),
                "id_rsa" | "id_ed25519" | ".npmrc" | ".pypirc" | ".netrc" | ".git-credentials"
            )
    })
}

fn blocked_relative(relative: &str) -> bool {
    relative.split('/').any(|part| {
        let lower = part.to_ascii_lowercase();
        lower == ".git"
            || lower == ".nestcraft"
            || lower == ".ssh"
            || lower == ".aws"
            || lower == ".azure"
            || lower == ".kube"
            || lower == ".gnupg"
            || lower == "secrets"
            || lower == "secret"
            || lower.starts_with(".env")
            || lower.starts_with("credential")
            || matches!(
                lower.as_str(),
                "id_rsa" | "id_ed25519" | ".npmrc" | ".pypirc"
            )
            || (cfg!(windows) && (part.contains(':') || reserved_windows_name(&lower)))
    }) || Path::new(relative)
        .extension()
        .and_then(|extension| extension.to_str())
        .is_some_and(|extension| {
            matches!(
                extension.to_ascii_lowercase().as_str(),
                "pem" | "key" | "p12" | "pfx" | "jks" | "keystore" | "der"
            )
        })
}

fn is_output_path(relative: &str) -> bool {
    let lower = relative.to_ascii_lowercase();
    lower == ".nestcraft-output" || lower.starts_with(".nestcraft-output/")
}

fn reserved_windows_name(component: &str) -> bool {
    let stem = component
        .split('.')
        .next()
        .unwrap_or(component)
        .trim_end_matches(|character| character == ' ' || character == '.')
        .to_ascii_uppercase();
    matches!(
        stem.as_str(),
        "CON"
            | "PRN"
            | "AUX"
            | "NUL"
            | "COM1"
            | "COM2"
            | "COM3"
            | "COM4"
            | "COM5"
            | "COM6"
            | "COM7"
            | "COM8"
            | "COM9"
            | "LPT1"
            | "LPT2"
            | "LPT3"
            | "LPT4"
            | "LPT5"
            | "LPT6"
            | "LPT7"
            | "LPT8"
            | "LPT9"
    )
}

fn reject_hardlink(path: &Path, metadata: &fs::Metadata) -> Result<(), String> {
    if !metadata.is_file() {
        return Ok(());
    }
    #[cfg(windows)]
    {
        let file =
            File::open(path).map_err(|_| "permission_denied：无法核验文件硬链接".to_string())?;
        reject_hardlink_handle(&file)
    }
    #[cfg(not(windows))]
    {
        let _ = path;
        reject_hardlink_count(metadata)
    }
}

fn reject_hardlink_handle(file: &File) -> Result<(), String> {
    #[cfg(windows)]
    {
        use std::{ffi::c_void, os::windows::io::AsRawHandle};
        #[repr(C)]
        struct FileInformation {
            attributes: u32,
            creation_time: [u32; 2],
            last_access_time: [u32; 2],
            last_write_time: [u32; 2],
            volume_serial_number: u32,
            file_size_high: u32,
            file_size_low: u32,
            number_of_links: u32,
            file_index_high: u32,
            file_index_low: u32,
        }
        #[link(name = "kernel32")]
        extern "system" {
            fn GetFileInformationByHandle(handle: *mut c_void, info: *mut FileInformation) -> i32;
        }
        let mut info = FileInformation {
            attributes: 0,
            creation_time: [0; 2],
            last_access_time: [0; 2],
            last_write_time: [0; 2],
            volume_serial_number: 0,
            file_size_high: 0,
            file_size_low: 0,
            number_of_links: 0,
            file_index_high: 0,
            file_index_low: 0,
        };
        if unsafe { GetFileInformationByHandle(file.as_raw_handle(), &mut info) } == 0 {
            return Err("permission_denied：无法核验文件硬链接".into());
        }
        if info.number_of_links > 1 {
            return Err("permission_denied：硬链接文件不在执行节点允许范围内".into());
        }
        Ok(())
    }
    #[cfg(not(windows))]
    {
        reject_hardlink_count(
            &file
                .metadata()
                .map_err(|_| "permission_denied：无法核验文件硬链接".to_string())?,
        )
    }
}

fn reject_hardlink_count(metadata: &fs::Metadata) -> Result<(), String> {
    #[cfg(unix)]
    {
        use std::os::unix::fs::MetadataExt;
        if metadata.nlink() > 1 {
            return Err("permission_denied：硬链接文件不在执行节点允许范围内".into());
        }
        Ok(())
    }
    #[cfg(not(unix))]
    {
        let _ = metadata;
        Err("permission_denied：当前平台无法核验文件硬链接".into())
    }
}

fn read_file_limited(path: &Path, limit: u64) -> Result<Vec<u8>, String> {
    let metadata = fs::metadata(path).map_err(|_| "permission_denied：文件不可读取".to_string())?;
    if !metadata.is_file() {
        return Err("config_missing：目标不是普通文件".into());
    }
    reject_hardlink(path, &metadata)?;
    if metadata.len() > limit {
        return Err(format!(
            "config_missing：文件超过{}MiB上限",
            limit / (1024 * 1024)
        ));
    }
    let mut file = File::open(path).map_err(|_| "permission_denied：读取文件失败".to_string())?;
    let mut bytes = Vec::with_capacity(metadata.len().min(limit) as usize);
    file.take(limit + 1)
        .read_to_end(&mut bytes)
        .map_err(|_| "permission_denied：读取文件失败".to_string())?;
    if bytes.len() as u64 > limit {
        return Err("config_missing：文件读取期间超过大小上限".into());
    }
    Ok(bytes)
}

fn read_file_handle_limited(mut file: File, path: &Path, limit: u64) -> Result<Vec<u8>, String> {
    let metadata = file
        .metadata()
        .map_err(|_| "permission_denied：读取文件属性失败".to_string())?;
    if !metadata.is_file() {
        return Err("config_missing：目标不是普通文件".into());
    }
    let _ = path;
    reject_hardlink_handle(&file)?;
    if metadata.len() > limit {
        return Err(format!(
            "config_missing：文件超过{}MiB上限",
            limit / (1024 * 1024)
        ));
    }
    let mut bytes = Vec::with_capacity(metadata.len().min(limit) as usize);
    file.take(limit + 1)
        .read_to_end(&mut bytes)
        .map_err(|_| "permission_denied：读取文件失败".to_string())?;
    if bytes.len() as u64 > limit {
        return Err("config_missing：文件读取期间超过大小上限".into());
    }
    Ok(bytes)
}

fn safe_utf8_boundary(text: &str, limit: usize) -> usize {
    let mut end = text.len().min(limit);
    while end > 0 && !text.is_char_boundary(end) {
        end -= 1;
    }
    end
}

fn count_overlapping(text: &str, needle: &str) -> usize {
    if needle.is_empty() {
        return 0;
    }
    let mut count = 0;
    let mut offset = 0;
    while offset < text.len() {
        let Some(found) = text[offset..].find(needle) else {
            break;
        };
        count += 1;
        let start = offset + found;
        let step = text[start..]
            .chars()
            .next()
            .map(char::len_utf8)
            .unwrap_or(1);
        offset = start + step;
    }
    count
}

fn file_permit(path: &Path) -> Result<crate::commands::fs::guard::FilePermit, String> {
    let canonical = match fs::canonicalize(path) {
        Ok(path) => path,
        Err(_) => {
            let parent = path.parent().ok_or("permission_denied：目标父目录无效")?;
            let parent = fs::canonicalize(parent)
                .map_err(|_| "permission_denied：目标父目录无法固定".to_string())?;
            parent.join(
                path.file_name()
                    .ok_or("permission_denied：目标文件名无效")?,
            )
        }
    };
    let mut key = canonical.to_string_lossy().into_owned();
    #[cfg(windows)]
    {
        key = key.to_lowercase();
    }
    crate::commands::fs::guard::lock_file(&format!("execution-tools:{key}"))
}

fn atomic_write(
    target: &Path,
    content: &[u8],
    parent_guard: Option<&crate::commands::fs::guard::RootedPath>,
    authorization: Option<&ScopeCheck>,
) -> Result<(), String> {
    if content.len() as u64 > MAX_FILE_BYTES {
        return Err("config_missing：文件写入结果超过16MiB上限".into());
    }
    let parent = target
        .parent()
        .ok_or("permission_denied：目标父目录不存在")?;
    let temporary = parent.join(format!(".nestcraft-file-{}.tmp", uuid::Uuid::new_v4()));
    let result = (|| {
        let mut output = OpenOptions::new()
            .write(true)
            .create_new(true)
            .open(&temporary)
            .map_err(|_| "permission_denied：无法创建临时文件，原件未更改".to_string())?;
        output
            .write_all(content)
            .and_then(|_| output.sync_all())
            .map_err(|_| "exec_failed：临时文件写入未完成，原件未更改".to_string())?;
        let target_meta = fs::symlink_metadata(target);
        if let Ok(metadata) = target_meta {
            if crate::commands::fs::guard::reparse(&metadata) {
                return Err("permission_denied：不能覆盖符号链接或重解析点".into());
            }
            reject_hardlink(target, &metadata)?;
        }
        if let Some(guard) = parent_guard {
            guard
                .verify()
                .map_err(|_| "permission_denied：目标父目录已变化，未替换文件".to_string())?;
        }
        // Recheck at the last practical point before commit. A concurrent authority
        // revocation can still race the following OS rename; this is not a lock-backed
        // transaction with the gateway/database.
        if let Some(check) = authorization {
            check()?;
        }
        atomic_replace(&temporary, target)?;
        if let Some(guard) = parent_guard {
            guard
                .verify()
                .map_err(|_| "permission_denied：目标父目录在替换期间发生变化".to_string())?;
        }
        Ok(())
    })();
    if result.is_err() {
        let _ = fs::remove_file(&temporary);
    }
    result
}

fn atomic_replace(source: &Path, target: &Path) -> Result<(), String> {
    #[cfg(windows)]
    {
        use std::os::windows::ffi::OsStrExt;
        let source_wide: Vec<u16> = source.as_os_str().encode_wide().chain(Some(0)).collect();
        let target_wide: Vec<u16> = target.as_os_str().encode_wide().chain(Some(0)).collect();
        const MOVEFILE_REPLACE_EXISTING: u32 = 0x0000_0001;
        const MOVEFILE_WRITE_THROUGH: u32 = 0x0000_0008;
        extern "system" {
            fn MoveFileExW(existing: *const u16, new: *const u16, flags: u32) -> i32;
        }
        if unsafe {
            MoveFileExW(
                source_wide.as_ptr(),
                target_wide.as_ptr(),
                MOVEFILE_REPLACE_EXISTING | MOVEFILE_WRITE_THROUGH,
            )
        } == 0
        {
            return Err("permission_denied：原子替换文件失败，原件未更改".into());
        }
        Ok(())
    }
    #[cfg(not(windows))]
    {
        fs::rename(source, target)
            .map_err(|_| "permission_denied：原子替换文件失败，原件未更改".to_string())
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::time::{SystemTime, UNIX_EPOCH};

    fn fixture() -> (ExecutionFiles, PathBuf) {
        let suffix = SystemTime::now()
            .duration_since(UNIX_EPOCH)
            .unwrap()
            .as_nanos();
        let root = std::env::temp_dir().join(format!("nestcraft-execution-tools-{suffix}"));
        fs::create_dir_all(&root).unwrap();
        fs::write(root.join("sample.txt"), "alpha\nbeta\n中文\n").unwrap();
        fs::create_dir_all(root.join("src")).unwrap();
        fs::write(
            root.join("src/main.rs"),
            "fn main() {\n  println!(\"ok\");\n}\n",
        )
        .unwrap();
        let tool = ExecutionFiles::new(&root, false, false).unwrap();
        (tool, root)
    }

    fn unwrap_text(value: Value) -> Value {
        let text = value["content"][0]["text"].as_str().unwrap();
        serde_json::from_str(text).unwrap()
    }

    #[test]
    fn catalog_has_strict_five_tools_and_write_limit() {
        let (tool, root) = fixture();
        let names: Vec<String> = tool
            .catalog()
            .as_array()
            .unwrap()
            .iter()
            .map(|tool| tool["name"].as_str().unwrap().to_string())
            .collect();
        assert_eq!(
            names,
            TOOL_NAMES
                .iter()
                .map(|name| String::from(*name))
                .collect::<Vec<_>>()
        );
        assert_eq!(
            tool.catalog()[3]["inputSchema"]["properties"]["content"]["maxLength"],
            json!(MAX_REQUEST_TEXT_BYTES)
        );
        assert!(tool.call("unknown", &json!({})).is_err());
        assert!(tool
            .call("fs_read", &json!({"path":"sample.txt","run":"secret-id"}))
            .is_err());
        let _ = fs::remove_dir_all(root);
    }

    #[test]
    fn read_window_unicode_and_unknown_fields() {
        let (tool, root) = fixture();
        let value = unwrap_text(
            tool.call(
                "fs_read",
                &json!({"path":"sample.txt","offset":2,"limit":2}),
            )
            .unwrap(),
        );
        assert_eq!(value["lines"][0]["line"], json!(2));
        assert_eq!(value["lines"][1]["text"], json!("中文"));
        assert!(tool
            .call("fs_read", &json!({"path":"sample.txt","unknown":true}))
            .is_err());
        let _ = fs::remove_dir_all(root);
    }

    #[test]
    fn read_offset_is_not_capped_by_the_page_limit() {
        let (tool, root) = fixture();
        let lines = (1..=20_005)
            .map(|line| format!("line-{line}\n"))
            .collect::<String>();
        fs::write(root.join("long.txt"), lines).unwrap();
        let result = unwrap_text(
            tool.call(
                "fs_read",
                &json!({"path":"long.txt","offset":20_001,"limit":2}),
            )
            .unwrap(),
        );
        assert_eq!(result["lines"][0]["line"], json!(20_001));
        assert_eq!(result["lines"][1]["line"], json!(20_002));
        assert_eq!(result["nextOffset"], json!(20_003));
        let _ = fs::remove_dir_all(root);
    }

    #[test]
    fn scoped_read_prefix_allows_only_one_run_and_never_writes_it() {
        let (_, root) = fixture();
        let run = root.join(".nestcraft/orchestration-runs/run-123");
        fs::create_dir_all(&run).unwrap();
        fs::write(run.join("source.md"), "upstream source").unwrap();
        fs::create_dir_all(root.join(".nestcraft/orchestration-runs/run-other")).unwrap();
        fs::write(
            root.join(".nestcraft/orchestration-runs/run-other/secret.md"),
            "other run",
        )
        .unwrap();
        fs::create_dir_all(root.join(".nestcraft/credentials")).unwrap();
        fs::write(root.join(".nestcraft/credentials/token"), "secret").unwrap();

        let tool = ExecutionFiles::new_with_read_prefix(
            &root,
            true,
            false,
            Some(".nestcraft/orchestration-runs/run-123"),
        )
        .unwrap();
        let read = unwrap_text(
            tool.call(
                "fs_read",
                &json!({"path":".nestcraft/orchestration-runs/run-123/source.md"}),
            )
            .unwrap(),
        );
        assert_eq!(read["lines"][0]["text"], json!("upstream source"));
        assert!(tool
            .call(
                "fs_read",
                &json!({"path":".nestcraft/orchestration-runs/run-other/secret.md"}),
            )
            .is_err());
        assert!(tool
            .call("fs_read", &json!({"path":".nestcraft/credentials/token"}))
            .is_err());
        assert!(tool
            .call(
                "fs_write",
                &json!({"path":".nestcraft/orchestration-runs/run-123/source.md","content":"overwrite"}),
            )
            .is_err());
        let catalog = tool.catalog();
        let names = catalog
            .as_array()
            .unwrap()
            .iter()
            .filter_map(|tool| tool["name"].as_str())
            .collect::<Vec<_>>();
        assert!(!names.contains(&"fs_write"));
        assert!(!names.contains(&"fs_edit"));
        assert!(ExecutionFiles::new_with_read_prefix(
            &root,
            true,
            false,
            Some(".nestcraft/credentials"),
        )
        .is_err());
        let _ = fs::remove_dir_all(root);
    }

    #[test]
    fn authorization_denied_at_commit_leaves_original_unchanged() {
        use std::sync::atomic::{AtomicUsize, Ordering};
        let (_, root) = fixture();
        let checks = Arc::new(AtomicUsize::new(0));
        let check_count = checks.clone();
        let tool = ExecutionFiles::new_with_scope(
            &root,
            false,
            false,
            None,
            Arc::new(move || {
                if check_count.fetch_add(1, Ordering::SeqCst) == 0 {
                    Ok(())
                } else {
                    Err("cancelled: scope revoked".into())
                }
            }),
        )
        .unwrap();
        let before = fs::read(root.join("sample.txt")).unwrap();
        let error = tool
            .call(
                "fs_write",
                &json!({"path":"sample.txt","content":"must not commit"}),
            )
            .unwrap_err();
        assert!(error.contains("scope revoked"));
        assert_eq!(fs::read(root.join("sample.txt")).unwrap(), before);
        let _ = fs::remove_dir_all(root);
    }

    #[test]
    fn glob_and_grep_skip_protected_paths() {
        let (tool, root) = fixture();
        fs::create_dir_all(root.join(".git")).unwrap();
        fs::write(root.join(".git/hidden.txt"), "secret").unwrap();
        let glob = unwrap_text(tool.call("fs_glob", &json!({"pattern":"**/*.rs"})).unwrap());
        assert_eq!(glob["paths"], json!(["src/main.rs"]));
        let grep = unwrap_text(tool.call("fs_grep", &json!({"pattern":"println"})).unwrap());
        assert_eq!(grep["matches"][0]["path"], json!("src/main.rs"));
        assert!(tool.call("fs_glob", &json!({"pattern":".git/**"})).is_err());
        let _ = fs::remove_dir_all(root);
    }

    #[test]
    fn reject_escape_ads_and_write_read_only_output_only() {
        let (tool, root) = fixture();
        assert!(tool
            .call("fs_read", &json!({"path":"../sample.txt"}))
            .is_err());
        assert!(tool
            .call("fs_read", &json!({"path":"C:/outside.txt"}))
            .is_err());
        assert!(tool
            .call("fs_read", &json!({"path":"sample.txt::$DATA"}))
            .is_err());
        let read_only = ExecutionFiles::new(&root, true, false).unwrap();
        assert!(read_only
            .call("fs_write", &json!({"path":"new.txt","content":"x"}))
            .is_err());
        let output = ExecutionFiles::new(&root, false, true).unwrap();
        assert!(output
            .call("fs_write", &json!({"path":"sample.txt","content":"x"}))
            .is_err());
        let written = unwrap_text(
            output
                .call(
                    "fs_write",
                    &json!({"path":".nestcraft-output/result.md","content":"first\nsecond\n中文"}),
                )
                .unwrap(),
        );
        assert_eq!(written["complete"], json!(true));
        assert_eq!(
            fs::read_to_string(root.join(".nestcraft-output/result.md")).unwrap(),
            "first\nsecond\n中文"
        );
        let _ = fs::remove_dir_all(root);
    }

    #[test]
    fn write_size_and_edit_exact_once_cas() {
        let (tool, root) = fixture();
        let too_large = "x".repeat(MAX_REQUEST_TEXT_BYTES + 1);
        assert!(tool
            .call(
                "fs_write",
                &json!({"path":"too-large.txt","content":too_large})
            )
            .is_err());
        let edited = unwrap_text(
            tool.call(
                "fs_edit",
                &json!({"path":"sample.txt","oldText":"beta","newText":"gamma"}),
            )
            .unwrap(),
        );
        assert_eq!(edited["complete"], json!(true));
        assert!(fs::read_to_string(root.join("sample.txt"))
            .unwrap()
            .contains("gamma"));
        assert!(tool
            .call(
                "fs_edit",
                &json!({"path":"sample.txt","oldText":"missing","newText":"x"})
            )
            .is_err());
        assert!(tool
            .call(
                "fs_edit",
                &json!({"path":"sample.txt","oldText":"a","newText":"x"})
            )
            .is_err());
        assert_eq!(
            fs::read_to_string(root.join("sample.txt")).unwrap(),
            "alpha\ngamma\n中文\n"
        );
        let _ = fs::remove_dir_all(root);
    }

    #[cfg(unix)]
    #[test]
    fn reject_symlink_and_hardlink() {
        use std::os::unix::fs::{symlink, MetadataExt};
        let (tool, root) = fixture();
        let outside = root.parent().unwrap().join(format!(
            "outside-{}",
            root.file_name().unwrap().to_string_lossy()
        ));
        fs::write(&outside, "outside").unwrap();
        symlink(&outside, root.join("link.txt")).unwrap();
        assert!(tool.call("fs_read", &json!({"path":"link.txt"})).is_err());
        fs::hard_link(root.join("sample.txt"), root.join("hard.txt")).unwrap();
        assert!(tool.call("fs_read", &json!({"path":"hard.txt"})).is_err());
        assert!(fs::metadata(root.join("hard.txt")).unwrap().nlink() > 1);
        let _ = fs::remove_file(&outside);
        let _ = fs::remove_dir_all(root);
    }

    #[cfg(windows)]
    #[test]
    fn reject_windows_symlink_and_hardlink() {
        use std::os::windows::fs::symlink_file;
        let (tool, root) = fixture();
        let outside = root.parent().unwrap().join(format!(
            "outside-{}",
            root.file_name().unwrap().to_string_lossy()
        ));
        fs::write(&outside, "outside").unwrap();
        let symlink_path = root.join("link.txt");
        if symlink_file(&outside, &symlink_path).is_ok() {
            assert!(tool.call("fs_read", &json!({"path":"link.txt"})).is_err());
        }
        fs::hard_link(root.join("sample.txt"), root.join("hard.txt")).unwrap();
        assert!(tool.call("fs_read", &json!({"path":"hard.txt"})).is_err());
        let _ = fs::remove_file(&outside);
        let _ = fs::remove_dir_all(root);
    }
}
