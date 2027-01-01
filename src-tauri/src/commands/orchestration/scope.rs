//! CR-136：逆向源码范围盘点。只返回路径元信息；内容哈希由服务端流式计算，
//! 不把正文写入数据库、事件、前端或规划模型请求。
use super::{files, store, types::*};
use sha2::{Digest, Sha256};
use std::io::Read;
use std::path::{Path, PathBuf};
use std::time::UNIX_EPOCH;

const MAX_FILES: usize = 3000;
const MAX_SCAN_CANDIDATES: usize = 50_000;
const MAX_BYTES: u64 = 128 * 1024 * 1024;
const HASH_CHUNK: usize = 64 * 1024;

const COMMON_EXCLUDED: &[&str] = &[
    ".git",
    ".hg",
    ".svn",
    "node_modules",
    "target",
    "dist",
    "dist-release",
    "managed-runner-release",
    "build",
    "coverage",
    ".cache",
    ".nestcraft",
    ".vscode",
    ".idea",
    ".tmp",
    ".tmp-cr",
    "mockbin",
    "__pycache__",
    ".pytest_cache",
    ".next",
    ".nuxt",
];
const REVERSE_EXCLUDED: &[&str] = &[
    "docs",
    "test",
    "tests",
    "fixtures",
    "fixture",
    "__tests__",
    "spec",
    "specs",
    "screenshots",
];
const REVERSE_SENSITIVE_DIRS: &[&str] = &[".ssh", "secrets", "credentials", ".git-credentials"];
const CODE_EXTENSIONS: &[&str] = &[
    "rs", "ts", "tsx", "js", "jsx", "mjs", "cjs", "vue", "svelte", "go", "py", "java", "kt", "kts",
    "swift", "c", "h", "cc", "cpp", "hpp", "cs", "rb", "php", "sql", "sh", "ps1", "bat", "cmd",
    "toml", "yaml", "yml", "json", "jsonc", "css", "scss", "sass", "html", "htm", "xml", "gradle",
    "proto", "graphql", "gql", "md", "txt",
];
const SKIPPED_FILES: &[&str] = &[
    "package-lock.json",
    "pnpm-lock.yaml",
    "yarn.lock",
    "cargo.lock",
    "poetry.lock",
    "go.sum",
    "composer.lock",
    "bun.lockb",
    ".ds_store",
];
const SCRIPT_VALIDATION_PREFIXES: &[&str] = &["verify", "diagnose", "probe", "shot", "sim"];
const SCRIPT_VALIDATION_TOKENS: &[&str] = &[
    "benchmark",
    "fixture",
    "fixtures",
    "harness",
    "regression",
    "test",
    "tests",
];

fn excluded_dir(name: &str, reverse: bool) -> bool {
    let lower = name.to_ascii_lowercase();
    COMMON_EXCLUDED
        .iter()
        .any(|item| lower == *item || lower.starts_with(&format!("{item}-")))
        || (reverse && REVERSE_EXCLUDED.iter().any(|item| lower == *item))
        || (reverse
            && (REVERSE_SENSITIVE_DIRS.iter().any(|item| lower == *item)
                || lower.starts_with(".env")))
}

fn sensitive(path: &Path, name_lower: &str) -> bool {
    if name_lower.starts_with(".env")
        || name_lower == "secrets.json"
        || name_lower == "credentials"
        || name_lower == "credentials.json"
        || name_lower == "id_rsa"
        || name_lower == "id_ed25519"
        || name_lower == ".npmrc"
        || name_lower == ".pypirc"
    {
        return true;
    }
    matches!(
        path.extension()
            .and_then(|value| value.to_str())
            .unwrap_or("")
            .to_ascii_lowercase()
            .as_str(),
        "pem" | "key" | "p12" | "pfx" | "jks" | "keystore" | "der"
    )
}

fn auditable_exclusion(path: &Path) -> Option<(&'static str, &'static str)> {
    let name = path
        .file_name()
        .and_then(|value| value.to_str())
        .unwrap_or("");
    let lower = name.to_ascii_lowercase();
    if sensitive(path, &lower) {
        return Some((
            "reverse-sensitive-file-v1",
            "敏感文件，仅登记路径，不读取内容",
        ));
    }
    let extension = path
        .extension()
        .and_then(|value| value.to_str())
        .unwrap_or("")
        .to_ascii_lowercase();
    if lower.ends_with(".min.js") || lower.ends_with(".map") {
        return Some((
            "reverse-generated-asset-v1",
            "压缩或映射生成文件不单独作为产品行为证据",
        ));
    }
    if extension.is_empty() || !CODE_EXTENSIONS.contains(&extension.as_str()) {
        return None;
    }
    if lower.contains(".test.")
        || lower.contains(".spec.")
        || lower.starts_with("test_")
        || lower.contains("_test.")
        || lower.contains("_tests.")
    {
        return Some((
            "reverse-test-file-name-v1",
            "测试源码不作为产品行为证据；测试断言可用于验证，但需回到实现源码",
        ));
    }
    if lower.ends_with(".schema.json") {
        return Some((
            "reverse-generated-schema-v1",
            "生成的序列化 schema 不单独视为用户可观察能力",
        ));
    }
    if matches!(extension.as_str(), "md" | "txt") {
        return None;
    }
    let normalized = path
        .to_string_lossy()
        .replace('\\', "/")
        .to_ascii_lowercase();
    let stem = lower.rsplit_once('.')?.0;
    if normalized.starts_with("src/smoke/") && stem.ends_with("-suite") {
        return Some(("reverse-smoke-suite-v1", "冒烟测试套件不作为产品行为证据"));
    }
    if normalized.starts_with("scripts/") {
        if normalized
            .split('/')
            .any(|part| part.ends_with("-evidence"))
        {
            return Some((
                "reverse-script-evidence-v1",
                "验证证据目录中的归档文件不参与产品取证",
            ));
        }
        let mut tokens = stem.split(['-', '_', '.']);
        let prefix = tokens.next().unwrap_or_default();
        if SCRIPT_VALIDATION_PREFIXES.contains(&prefix)
            || SCRIPT_VALIDATION_TOKENS.contains(&prefix)
            || tokens.any(|token| SCRIPT_VALIDATION_TOKENS.contains(&token))
        {
            return Some((
                "reverse-script-validation-v1",
                "scripts 中命名明确的验证、夹具、取证或生成检查脚本不作为产品行为",
            ));
        }
    }
    if normalized.contains("/licenses/") && lower.contains("copyright") && extension == "html" {
        return Some((
            "reverse-license-notice-v1",
            "第三方版权声明页面不作为产品行为证据",
        ));
    }
    None
}

fn included(path: &Path, reverse: bool) -> bool {
    let name = path
        .file_name()
        .and_then(|value| value.to_str())
        .unwrap_or("");
    let lower = name.to_ascii_lowercase();
    if SKIPPED_FILES.iter().any(|item| lower == *item) || sensitive(path, &lower) {
        return false;
    }
    let extension = path
        .extension()
        .and_then(|value| value.to_str())
        .unwrap_or("")
        .to_ascii_lowercase();
    if extension.is_empty() || !CODE_EXTENSIONS.contains(&extension.as_str()) {
        return false;
    }
    if reverse && matches!(extension.as_str(), "md" | "txt") {
        return false;
    }
    !lower.ends_with(".min.js") && !lower.ends_with(".map")
}

fn modified_ms(meta: &std::fs::Metadata) -> i64 {
    meta.modified()
        .ok()
        .and_then(|time| time.duration_since(UNIX_EPOCH).ok())
        .and_then(|value| i64::try_from(value.as_millis()).ok())
        .unwrap_or(0)
}

fn source_dir_priority(relative: &str) -> u8 {
    let lower = relative.to_ascii_lowercase();
    if lower.starts_with("src/")
        || lower.starts_with("src-tauri/src/")
        || lower.starts_with("app/")
        || lower.starts_with("packages/")
        || lower.starts_with("server/")
        || lower.starts_with("pkg/")
        || lower.starts_with("cmd/")
        || lower.starts_with("internal/")
        || lower.starts_with("crates/")
        || lower.starts_with("lib/")
    {
        0
    } else if lower.starts_with("scripts/")
        || lower.starts_with("examples/")
        || lower.starts_with("example/")
        || lower.starts_with("tools/")
        || lower.starts_with("bench/")
        || lower.starts_with("benches/")
        || lower.starts_with("test/")
        || lower.starts_with("tests/")
    {
        2
    } else {
        1
    }
}

fn sha256_file(path: &Path) -> Result<String, String> {
    let mut file = std::fs::File::open(path).map_err(|_| "permission_denied：源码文件不可读取")?;
    let mut hasher = Sha256::new();
    let mut buffer = vec![0u8; HASH_CHUNK];
    let mut first = true;
    loop {
        let read = file
            .read(&mut buffer)
            .map_err(|_| "permission_denied：源码文件读取中断")?;
        if read == 0 {
            break;
        }
        if first {
            first = false;
            if buffer[..read.min(8192)].contains(&0) {
                return Err("binary".into());
            }
        }
        hasher.update(&buffer[..read]);
    }
    Ok(format!("{:x}", hasher.finalize()))
}

/// CR-227：有界并发映射，保持输入顺序返回结果；线程数不超过 `max_workers`，空输入或单元素直接串行。
fn bounded_map<T: Sync, R: Send>(
    items: &[T],
    max_workers: usize,
    work: impl Fn(&T) -> R + Sync,
) -> Vec<R> {
    if items.len() < 2 || max_workers < 2 {
        return items.iter().map(work).collect();
    }
    let workers = max_workers
        .min(
            std::thread::available_parallelism()
                .map(|n| n.get())
                .unwrap_or(1),
        )
        .min(items.len())
        .max(1);
    if workers < 2 {
        return items.iter().map(work).collect();
    }
    let next = std::sync::atomic::AtomicUsize::new(0);
    let slots: Vec<std::sync::Mutex<Option<R>>> = (0..items.len())
        .map(|_| std::sync::Mutex::new(None))
        .collect();
    std::thread::scope(|scope| {
        for _ in 0..workers {
            scope.spawn(|| loop {
                let index = next.fetch_add(1, std::sync::atomic::Ordering::Relaxed);
                if index >= items.len() {
                    break;
                }
                let value = work(&items[index]);
                if let Ok(mut slot) = slots[index].lock() {
                    *slot = Some(value);
                }
            });
        }
    });
    slots
        .into_iter()
        .map(|slot| {
            slot.into_inner()
                .ok()
                .flatten()
                .expect("有界并发任务应写入结果")
        })
        .collect()
}

/// 盘点项目源码。`hash_content` 为 true 时流式计算文件内容哈希，供运行前复核。
pub fn inventory(
    root_path: &str,
    direction: &str,
    hash_content: bool,
) -> Result<SourceScope, String> {
    let root = files::root(root_path)?;
    let reverse = direction == "reverse";
    let mut rows: Vec<(SourceFile, Option<String>)> = vec![];
    let mut excluded_dirs = COMMON_EXCLUDED
        .iter()
        .chain(REVERSE_EXCLUDED.iter().filter(|_| reverse))
        .chain(REVERSE_SENSITIVE_DIRS.iter().filter(|_| reverse))
        .map(|value| value.to_string())
        .collect::<Vec<_>>();
    if reverse {
        excluded_dirs.push(".env*".into());
    }
    excluded_dirs.sort();
    excluded_dirs.dedup();
    let mut excluded_sources = Vec::new();
    let mut sensitive_dirs = Vec::new();
    let mut total_bytes = 0u64;
    let mut truncated = false;
    let mut candidates: Vec<(String, PathBuf, std::fs::Metadata)> = Vec::new();
    for entry in walkdir::WalkDir::new(&root)
        .max_depth(24)
        .follow_links(false)
        .into_iter()
        .filter_entry(|entry| {
            if entry.depth() == 0 {
                return true;
            }
            let name = entry.file_name().to_string_lossy();
            if !entry.file_type().is_dir() || !excluded_dir(&name, reverse) {
                return true;
            }
            let lower = name.to_ascii_lowercase();
            if reverse
                && (REVERSE_SENSITIVE_DIRS.contains(&lower.as_str()) || lower.starts_with(".env"))
            {
                if let Ok(relative) = entry.path().strip_prefix(&root) {
                    sensitive_dirs.push(SourceExclusion {
                        path: relative.to_string_lossy().replace('\\', "/"),
                        rule: "reverse-sensitive-directory-v1".into(),
                        reason: "敏感目录，仅登记路径，不遍历内容".into(),
                    });
                }
            }
            false
        })
    {
        let entry = match entry {
            Ok(value) => value,
            Err(_) => {
                truncated = true;
                continue;
            }
        };
        if !entry.file_type().is_file() {
            continue;
        }
        let relative_path = entry
            .path()
            .strip_prefix(&root)
            .map_err(|_| "源码路径不在项目内")?;
        let relative = relative_path.to_string_lossy().replace('\\', "/");
        if reverse {
            if let Some((rule, reason)) = auditable_exclusion(relative_path) {
                excluded_sources.push(SourceExclusion {
                    path: relative,
                    rule: rule.into(),
                    reason: reason.into(),
                });
                continue;
            }
        }
        if !included(entry.path(), reverse) {
            continue;
        }
        let meta = match std::fs::symlink_metadata(entry.path()) {
            Ok(value) if value.is_file() => value,
            _ => {
                truncated = true;
                continue;
            }
        };
        if candidates.len() >= MAX_SCAN_CANDIDATES {
            truncated = true;
            break;
        }
        candidates.push((relative, entry.path().to_path_buf(), meta));
    }
    candidates.sort_by(|left, right| {
        source_dir_priority(&left.0)
            .cmp(&source_dir_priority(&right.0))
            .then_with(|| left.0.cmp(&right.0))
    });
    // CR-227：需要内容哈希时按候选顺序做有界并发（最多 8 线程）；结果按原候选顺序收集，
    // 截断判定、binary 跳过、错误返回与串行实现逐字一致。
    let hashes: Vec<Option<Result<String, String>>> = if hash_content {
        bounded_map(&candidates, 8, |(_, entry_path, _)| {
            Some(sha256_file(entry_path))
        })
    } else {
        vec![None; candidates.len()]
    };
    for ((relative, _entry_path, meta), hash) in candidates.into_iter().zip(hashes) {
        if rows.len() >= MAX_FILES || total_bytes.saturating_add(meta.len()) > MAX_BYTES {
            truncated = true;
            break;
        }
        let content_hash = match hash {
            Some(Ok(value)) => Some(value),
            Some(Err(error)) if error == "binary" => continue,
            Some(Err(error)) => return Err(error),
            None => None,
        };
        total_bytes = total_bytes.saturating_add(meta.len());
        rows.push((
            SourceFile {
                path: relative,
                size: meta.len(),
                modified_at: modified_ms(&meta),
            },
            content_hash,
        ));
    }
    rows.sort_by(|a, b| a.0.path.cmp(&b.0.path));
    excluded_sources.extend(sensitive_dirs);
    excluded_sources.sort_by(|left, right| left.path.cmp(&right.path));
    let manifest = serde_json::to_string(
        &rows
            .iter()
            .map(|(file, hash)| {
                serde_json::json!({
                    "path": file.path,
                    "size": file.size,
                    "identity": hash.clone().unwrap_or_else(|| file.modified_at.to_string())
                })
            })
            .collect::<Vec<_>>(),
    )
    .map_err(|error| error.to_string())?;
    let files = rows.into_iter().map(|(file, _)| file).collect::<Vec<_>>();
    Ok(SourceScope {
        manifest_hash: store::hash(&manifest),
        file_count: files.len(),
        total_bytes,
        paths: files.iter().map(|file| file.path.clone()).collect(),
        files,
        truncated,
        excluded_dirs,
        excluded_sources,
        generated_at: crate::models::now_ms(),
        note: "仅盘点路径、大小与修改时间；复核哈希由服务端流式计算，不返回源码正文".into(),
    })
}

/// 运行前复核：范围变化、截断或没有任何源码时拒绝逆向启动。
pub fn confirm_reverse(root_path: &str, expected: &str) -> Result<SourceScope, String> {
    let scope = inventory(root_path, "reverse", true)?;
    if scope.truncated {
        return Err(
            "SOURCE_SCOPE_TRUNCATED：源码范围超过上限或部分文件不可读，已拒绝逆向启动".into(),
        );
    }
    if scope.file_count == 0 {
        return Err("SOURCE_SCOPE_EMPTY：没有可复核的源码文件，已拒绝逆向启动".into());
    }
    if scope.manifest_hash != expected {
        return Err("SOURCE_SCOPE_CHANGED：源码范围已变化，请回到编排页重新确认并勾选发送".into());
    }
    Ok(scope)
}

/// 保存经过同一次用户确认的只读源码代。运行记录只持有文件清单、证据索引与内容摘要。
pub struct FrozenScope {
    directory: Option<PathBuf>,
    pub id: String,
    pub evidence_files: serde_json::Value,
}

impl FrozenScope {
    pub fn retain(mut self) {
        self.directory.take();
    }
}

impl Drop for FrozenScope {
    fn drop(&mut self) {
        if let Some(directory) = self.directory.take() {
            let _ = std::fs::remove_dir_all(directory);
        }
    }
}

fn snapshot_path(id: &str) -> Result<PathBuf, String> {
    if uuid::Uuid::parse_str(id).map(|u| u.to_string()).as_deref() != Ok(id) {
        return Err("config_missing：源码快照标识无效".into());
    }
    let root = files::root(&crate::storage_layout::root()?.to_string_lossy())?;
    let parent = files::ensure_directory(&root, Path::new("reverse-run-sources"))?;
    Ok(parent.join(id))
}

/// CR-227：在已规范化根 `canonical_root` 下逐级创建并校验目录；已校验目录记入 `verified`，后续跳过。
fn ensure_checked_directory(
    canonical_root: &Path,
    relative: &Path,
    verified: &mut std::collections::BTreeSet<PathBuf>,
) -> Result<(), String> {
    let mut current = canonical_root.to_path_buf();
    for part in relative.components() {
        current.push(part);
        if verified.contains(&current) {
            continue;
        }
        match std::fs::create_dir(&current) {
            Ok(()) => {}
            Err(error) if error.kind() == std::io::ErrorKind::AlreadyExists => {}
            Err(_) => return Err("permission_denied：无法创建编排产物目录".into()),
        }
        let metadata = std::fs::symlink_metadata(&current).map_err(|_| "编排产物目录不可读")?;
        if !metadata.is_dir() || files::is_link_metadata(&metadata) {
            return Err("permission_denied：编排产物目录不能为符号链接或目录联接".into());
        }
        let canonical = std::fs::canonicalize(&current).map_err(|_| "编排产物目录无法解析")?;
        if !canonical.starts_with(canonical_root) {
            return Err("permission_denied：编排产物目录越界".into());
        }
        verified.insert(canonical);
    }
    Ok(())
}

/// 读取并复制一个已盘点文件到冻结目录：校验路径、按预期大小读取、计算哈希与 facets、写入快照。
/// 父目录创建策略由 `ensure_parent` 决定（冻结用已校验目录缓存；每次执行复制沿用 `files::ensure_directory`）。
fn copy_checked(
    root: &Path,
    target: &Path,
    relative: &str,
    expected_size: u64,
    ensure_parent: &(dyn Fn(&Path) -> Result<(), String> + Sync),
) -> Result<(String, usize, serde_json::Value), String> {
    let source = files::checked_path(root, relative)?;
    let file = std::fs::File::open(source).map_err(|_| "permission_denied：读取快照文件失败")?;
    let mut bytes = Vec::new();
    file.take(expected_size + 1)
        .read_to_end(&mut bytes)
        .map_err(|_| "permission_denied：读取快照文件失败")?;
    if bytes.len() as u64 != expected_size {
        return Err(format!("SOURCE_SCOPE_CHANGED：文件大小变化：{relative}"));
    }
    let sha = store::hash(&bytes);
    let text = String::from_utf8_lossy(&bytes);
    let line_count = text.lines().count();
    let facets = super::reverse_default::source_facets(relative, &text);
    let path = target.join(relative);
    if let Some(parent) = Path::new(relative).parent() {
        if !parent.as_os_str().is_empty() {
            ensure_parent(parent)?;
        }
    }
    use std::io::Write;
    std::fs::OpenOptions::new()
        .create_new(true)
        .write(true)
        .open(path)
        .and_then(|mut output| output.write_all(&bytes))
        .map_err(|_| "permission_denied：保存冻结快照失败")?;
    Ok((sha, line_count, facets))
}

pub fn freeze(root: &str, scope: &SourceScope) -> Result<FrozenScope, String> {
    let workers = std::thread::available_parallelism()
        .map(|n| n.get())
        .unwrap_or(1)
        .min(8);
    freeze_with_workers(root, scope, workers)
}

/// CR-227：冻结复制按文件有界并发（`workers` 上限，性能上限 8）；目录预先一次性创建并校验，
/// 结果按 `scope.files` 原顺序汇总，`evidence_files` 与 `manifest` 哈希与串行完全一致。
pub(crate) fn freeze_with_workers(
    root: &str,
    scope: &SourceScope,
    workers: usize,
) -> Result<FrozenScope, String> {
    const MAX_FREEZE_WORKERS: usize = 8;
    let root = files::root(root)?;
    let id = uuid::Uuid::new_v4().to_string();
    let directory = snapshot_path(&id)?;
    std::fs::create_dir(&directory).map_err(|_| "permission_denied：创建源码快照失败")?;
    let mut frozen = FrozenScope {
        directory: Some(directory.clone()),
        id,
        evidence_files: serde_json::json!({}),
    };
    let canonical_target = files::root(&directory.to_string_lossy())?;
    let mut verified = std::collections::BTreeSet::new();
    verified.insert(canonical_target.clone());
    for file in &scope.files {
        if let Some(parent) = Path::new(&file.path).parent() {
            if parent.as_os_str().is_empty() {
                continue;
            }
            ensure_checked_directory(&canonical_target, parent, &mut verified)?;
        }
    }
    let verified_shared = std::sync::Mutex::new(verified);
    let ensure_parent = |parent: &Path| -> Result<(), String> {
        let mut set = verified_shared
            .lock()
            .map_err(|_| "permission_denied：保存冻结快照失败".to_string())?;
        ensure_checked_directory(&canonical_target, parent, &mut set)
    };
    let workers = workers.min(MAX_FREEZE_WORKERS);
    let run_one =
        |file: &SourceFile| copy_checked(&root, &directory, &file.path, file.size, &ensure_parent);
    let results: Vec<Result<(String, usize, serde_json::Value), String>> =
        if scope.files.len() < 2 || workers < 2 {
            scope.files.iter().map(run_one).collect()
        } else {
            let next = std::sync::atomic::AtomicUsize::new(0);
            let slots: Vec<
                std::sync::Mutex<Option<Result<(String, usize, serde_json::Value), String>>>,
            > = (0..scope.files.len())
                .map(|_| std::sync::Mutex::new(None))
                .collect();
            std::thread::scope(|spawner| {
                for _ in 0..workers.min(scope.files.len()) {
                    spawner.spawn(|| loop {
                        let index = next.fetch_add(1, std::sync::atomic::Ordering::Relaxed);
                        if index >= scope.files.len() {
                            break;
                        }
                        let outcome = run_one(&scope.files[index]);
                        if let Ok(mut slot) = slots[index].lock() {
                            *slot = Some(outcome);
                        }
                    });
                }
            });
            slots
                .into_iter()
                .map(|slot| {
                    slot.into_inner()
                        .ok()
                        .flatten()
                        .unwrap_or_else(|| Err("permission_denied：保存冻结快照失败".into()))
                })
                .collect()
        };
    let mut manifest = Vec::with_capacity(scope.files.len());
    for (file, outcome) in scope.files.iter().zip(results) {
        let (sha, line_count, mut proof) = outcome?;
        proof["totalLines"] = serde_json::json!(line_count);
        proof["hash"] = serde_json::json!(sha);
        proof["size"] = serde_json::json!(file.size);
        frozen.evidence_files[&file.path] = proof;
        manifest.push(serde_json::json!({
            "path":file.path,"size":file.size,"identity":sha.trim_start_matches("sha256:")
        }));
    }
    if store::hash(serde_json::to_vec(&manifest).map_err(|e| e.to_string())?) != scope.manifest_hash
    {
        return Err("SOURCE_SCOPE_CHANGED：复制的快照字节与已确认清单不符".into());
    }
    Ok(frozen)
}

/// 每次执行从同一代复制，CLI 对其工作目录的变化无法污染其他尝试或原始项目。
pub fn project_snapshot(
    scope: &serde_json::Value,
    ledger: &serde_json::Value,
    target: &Path,
) -> Result<(), String> {
    let id = scope["snapshotId"]
        .as_str()
        .ok_or("config_missing：缺少冻结的源码代")?;
    let directory = snapshot_path(id)?;
    let parent = directory
        .parent()
        .ok_or("config_missing：源码目录无父路径")?;
    let directory = files::checked_path(parent, id)?;
    let entries = ledger.as_object().ok_or("config_missing：证据索引缺失")?;
    if entries.len() as u64 != scope["fileCount"].as_u64().unwrap_or(0) || entries.is_empty() {
        return Err("config_missing：证据索引和冻结清单不匹配".into());
    }
    for (relative, proof) in entries {
        let size = proof["size"]
            .as_u64()
            .ok_or("config_missing：源码大小缺失")?;
        let ensure_parent = |parent: &Path| files::ensure_directory(target, parent).map(|_| ());
        let (sha, lines, _) = copy_checked(&directory, target, relative, size, &ensure_parent)?;
        if proof["hash"].as_str() != Some(sha.as_str())
            || proof["totalLines"].as_u64() != Some(lines as u64)
        {
            return Err(format!(
                "SOURCE_SCOPE_CHANGED：冻结内容与承诺不符：{relative}"
            ));
        }
    }
    Ok(())
}

pub(super) fn read_frozen_source(
    snapshot_id: &str,
    relative: &str,
    proof: &serde_json::Value,
) -> Result<Vec<u8>, String> {
    let directory = snapshot_path(snapshot_id)?;
    let parent = directory
        .parent()
        .ok_or("config_missing：源码目录无父路径")?;
    let directory = files::checked_path(parent, snapshot_id)?;
    let source = files::checked_path(&directory, relative)?;
    let size = proof["size"]
        .as_u64()
        .ok_or("config_missing：缺少源码大小")?;
    if size > MAX_BYTES {
        return Err("config_missing：冻结的源码大小超限".into());
    }
    let mut bytes = Vec::new();
    std::fs::File::open(source)
        .map_err(|_| "permission_denied：冻结的源码不可读")?
        .take(size + 1)
        .read_to_end(&mut bytes)
        .map_err(|_| "permission_denied：冻结的源码读取失败")?;
    if bytes.len() as u64 != size || proof["hash"].as_str() != Some(store::hash(&bytes).as_str()) {
        return Err(format!(
            "SOURCE_SCOPE_CHANGED：冻结内容与承诺不符：{relative}"
        ));
    }
    Ok(bytes)
}

#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn reverse_scope_excludes_docs_tests_secrets_and_returns_hash_only() {
        let dir = std::env::temp_dir().join(format!("cr136-scope-{}", uuid::Uuid::new_v4()));
        std::fs::create_dir_all(dir.join("src")).unwrap();
        std::fs::create_dir_all(dir.join("src/smoke")).unwrap();
        std::fs::create_dir_all(dir.join("docs")).unwrap();
        std::fs::create_dir_all(dir.join("tests")).unwrap();
        std::fs::create_dir_all(dir.join("scripts")).unwrap();
        std::fs::create_dir_all(dir.join("secrets")).unwrap();
        std::fs::create_dir_all(dir.join(".ssh")).unwrap();
        std::fs::create_dir_all(dir.join(".env.local")).unwrap();
        std::fs::write(dir.join("src/main.rs"), "fn main() {}").unwrap();
        std::fs::write(dir.join("src/main.test.rs"), "#[test] fn test_main() {} ").unwrap();
        std::fs::write(
            dir.join("scripts/product-tool.ts"),
            "export const run = true;",
        )
        .unwrap();
        std::fs::write(
            dir.join("scripts/verify-harness.mjs"),
            "export const verify = true;",
        )
        .unwrap();
        std::fs::write(dir.join("src/smoke/reverse-suite.rs"), "fn smoke() {} ").unwrap();
        std::fs::write(dir.join("secrets/source.ts"), "export const secret = true;").unwrap();
        std::fs::write(dir.join(".ssh/config.ts"), "export const secret = true;").unwrap();
        std::fs::write(
            dir.join(".env.local/config.ts"),
            "export const secret = true;",
        )
        .unwrap();
        std::fs::write(dir.join("docs/spec.md"), "# 文档").unwrap();
        std::fs::write(dir.join("tests/a.rs"), "#[test] fn a() {}").unwrap();
        std::fs::write(dir.join(".env"), "TOKEN=x").unwrap();
        let scope = inventory(dir.to_str().unwrap(), "reverse", true).unwrap();
        assert_eq!(scope.file_count, 2);
        assert_eq!(scope.paths, vec!["scripts/product-tool.ts", "src/main.rs"]);
        assert!(scope.excluded_dirs.iter().any(|value| value == "secrets"));
        assert!(scope.excluded_dirs.iter().any(|value| value == ".ssh"));
        assert!(scope.excluded_dirs.iter().any(|value| value == ".env*"));
        assert!(scope
            .excluded_sources
            .iter()
            .any(|file| file.path == "scripts/verify-harness.mjs"
                && file.rule == "reverse-script-validation-v1"
                && !file.reason.is_empty()));
        assert!(scope
            .excluded_sources
            .iter()
            .any(|file| file.path == "src/smoke/reverse-suite.rs"
                && file.rule == "reverse-smoke-suite-v1"));
        assert!(scope.excluded_sources.iter().any(
            |file| file.path == "src/main.test.rs" && file.rule == "reverse-test-file-name-v1"
        ));
        assert!(
            scope
                .excluded_sources
                .iter()
                .any(|file| file.path == ".env.local"
                    && file.rule == "reverse-sensitive-directory-v1")
        );
        assert!(scope
            .excluded_sources
            .iter()
            .any(|file| file.path == ".env" && file.rule == "reverse-sensitive-file-v1"));
        assert!(!serde_json::to_string(&scope).unwrap().contains("TOKEN="));
        assert!(scope.manifest_hash.starts_with("sha256:"));
        let confirmed = confirm_reverse(dir.to_str().unwrap(), &scope.manifest_hash).unwrap();
        assert_eq!(confirmed.manifest_hash, scope.manifest_hash);
        std::fs::write(dir.join("src/main.rs"), "fn main() { println!(\"x\"); }").unwrap();
        assert!(confirm_reverse(dir.to_str().unwrap(), &scope.manifest_hash).is_err());
        std::fs::remove_dir_all(dir).unwrap();
    }

    #[test]
    fn validation_rules_are_relative_and_do_not_remove_product_scripts_or_model_data() {
        for path in [
            "scripts/product-tool.ts",
            "scripts/render-invoice.ts",
            "scripts/credit-check.ts",
            "scripts/cr151-product.sh",
            "src/smoke/runner.ts",
            "src/verify-document.ts",
            "src-tauri/semantic/model/tokenizer.json",
            "src-tauri/managed-runner-release/runner.js",
        ] {
            assert!(auditable_exclusion(Path::new(path)).is_none(), "{path}");
        }
        for (path, rule) in [
            (
                "scripts/cr055-editor-evidence/browser.js",
                "reverse-script-evidence-v1",
            ),
            ("scripts/VERIFY-app.mjs", "reverse-script-validation-v1"),
            ("scripts/core-harness.tsx", "reverse-script-validation-v1"),
            ("src/smoke/ui-suite.ts", "reverse-smoke-suite-v1"),
            (
                "runner/licenses/Rust-COPYRIGHT-library.html",
                "reverse-license-notice-v1",
            ),
            ("src/order.test.ts", "reverse-test-file-name-v1"),
            ("src/out.min.js", "reverse-generated-asset-v1"),
        ] {
            assert_eq!(
                auditable_exclusion(Path::new(path)).unwrap().0,
                rule,
                "{path}"
            );
        }
    }

    /// CR-227：冻结的串行与有界并发结果必须逐字一致（evidence_files、manifest 哈希、文件内容）。
    #[test]
    fn freeze_with_workers_matches_serial_evidence_and_manifest() {
        let dir = std::env::temp_dir().join(format!("cr227-freeze-{}", uuid::Uuid::new_v4()));
        std::fs::create_dir_all(dir.join("src/deep")).unwrap();
        std::fs::create_dir_all(dir.join("lib")).unwrap();
        for index in 0..24 {
            std::fs::write(
                dir.join(format!("src/deep/module-{index}.rs")),
                format!("pub fn f{index}() -> u32 {{ {index} }}\n"),
            )
            .unwrap();
        }
        std::fs::write(dir.join("lib/util.ts"), "export const value = 1;\n").unwrap();
        let scope = inventory(dir.to_str().unwrap(), "reverse", true).unwrap();
        let serial = freeze_with_workers(dir.to_str().unwrap(), &scope, 1).unwrap();
        let parallel = freeze_with_workers(dir.to_str().unwrap(), &scope, 8).unwrap();
        assert_eq!(
            serial.evidence_files, parallel.evidence_files,
            "并发冻结的证据索引必须与串行一致"
        );
        let manifest = |frozen: &FrozenScope| {
            frozen
                .evidence_files
                .as_object()
                .unwrap()
                .iter()
                .map(|(path, proof)| {
                    serde_json::json!({
                        "path":path,
                        "size":proof["size"],
                        "identity":proof["hash"].as_str().unwrap().trim_start_matches("sha256:")
                    })
                })
                .collect::<Vec<_>>()
        };
        assert_eq!(manifest(&serial), manifest(&parallel));
        let mut expected = manifest(&serial);
        expected.sort_by_key(|item| item["path"].as_str().unwrap().to_string());
        let manifest_text = serde_json::to_string(
            &scope
                .files
                .iter()
                .map(|file| {
                    serde_json::json!({
                        "path":file.path,"size":file.size,
                        "identity":serial.evidence_files[&file.path]["hash"].as_str().unwrap().trim_start_matches("sha256:")
                    })
                })
                .collect::<Vec<_>>(),
        )
        .unwrap();
        assert_eq!(store::hash(manifest_text), scope.manifest_hash);
        serial.retain();
        parallel.retain();
        std::fs::remove_dir_all(dir).unwrap();
    }

    /// CR-227：内容哈希的并发盘点与串行盘点得到同一清单与顺序。
    #[test]
    fn inventory_bounded_hashing_matches_serial_result() {
        let dir = std::env::temp_dir().join(format!("cr227-inventory-{}", uuid::Uuid::new_v4()));
        std::fs::create_dir_all(dir.join("src")).unwrap();
        for index in 0..18 {
            std::fs::write(
                dir.join(format!("src/file-{index}.ts")),
                format!("export const item{index} = {index};\n"),
            )
            .unwrap();
        }
        let hashed = inventory(dir.to_str().unwrap(), "reverse", true).unwrap();
        let plain = inventory(dir.to_str().unwrap(), "reverse", false).unwrap();
        assert_eq!(hashed.paths, plain.paths, "并发哈希不得改变路径与顺序");
        assert_eq!(hashed.file_count, plain.file_count);
        assert_eq!(hashed.total_bytes, plain.total_bytes);
        let again = inventory(dir.to_str().unwrap(), "reverse", true).unwrap();
        assert_eq!(hashed.manifest_hash, again.manifest_hash);
        assert_ne!(
            hashed.manifest_hash, plain.manifest_hash,
            "复核哈希与修改时间身份应产生不同清单"
        );
        std::fs::remove_dir_all(dir).unwrap();
    }
}
