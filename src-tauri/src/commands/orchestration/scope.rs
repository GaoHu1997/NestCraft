//! CR-136：逆向源码范围盘点。只返回路径元信息；内容哈希由服务端流式计算，
//! 不把正文写入数据库、事件、前端或规划模型请求。
use super::{files, store, types::*};
use sha2::{Digest, Sha256};
use std::io::Read;
use std::path::Path;
use std::time::UNIX_EPOCH;

const MAX_FILES: usize = 3000;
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
const CODE_EXTENSIONS: &[&str] = &[
    "rs", "ts", "tsx", "js", "jsx", "mjs", "cjs", "vue", "svelte", "go", "py", "java", "kt",
    "kts", "swift", "c", "h", "cc", "cpp", "hpp", "cs", "rb", "php", "sql", "sh", "ps1", "bat",
    "cmd", "toml", "yaml", "yml", "json", "jsonc", "css", "scss", "sass", "html", "htm", "xml",
    "gradle", "proto", "graphql", "gql", "md", "txt",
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

fn excluded_dir(name: &str, reverse: bool) -> bool {
    let lower = name.to_ascii_lowercase();
    COMMON_EXCLUDED.iter().any(|item| lower == *item || lower.starts_with(&format!("{item}-")))
        || (reverse && REVERSE_EXCLUDED.iter().any(|item| lower == *item))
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

/// 盘点项目源码。`hash_content` 为 true 时流式计算文件内容哈希，供运行前复核。
pub fn inventory(root_path: &str, direction: &str, hash_content: bool) -> Result<SourceScope, String> {
    let root = files::root(root_path)?;
    let reverse = direction == "reverse";
    let mut rows: Vec<(SourceFile, Option<String>)> = vec![];
    let mut excluded_dirs = COMMON_EXCLUDED
        .iter()
        .chain(REVERSE_EXCLUDED.iter().filter(|_| reverse))
        .map(|value| value.to_string())
        .collect::<Vec<_>>();
    excluded_dirs.sort();
    excluded_dirs.dedup();
    let mut total_bytes = 0u64;
    let mut truncated = false;
    for entry in walkdir::WalkDir::new(&root)
        .max_depth(24)
        .follow_links(false)
        .into_iter()
        .filter_entry(|entry| {
            if entry.depth() == 0 {
                return true;
            }
            let name = entry.file_name().to_string_lossy();
            if entry.file_type().is_dir() {
                return !excluded_dir(&name, reverse);
            }
            true
        })
    {
        let entry = match entry {
            Ok(value) => value,
            Err(_) => {
                truncated = true;
                continue;
            }
        };
        if !entry.file_type().is_file() || !included(entry.path(), reverse) {
            continue;
        }
        let meta = match std::fs::symlink_metadata(entry.path()) {
            Ok(value) if value.is_file() => value,
            _ => {
                truncated = true;
                continue;
            }
        };
        if rows.len() >= MAX_FILES || total_bytes.saturating_add(meta.len()) > MAX_BYTES {
            truncated = true;
            break;
        }
        let relative = match entry.path().strip_prefix(&root) {
            Ok(value) => value.to_string_lossy().replace('\\', "/"),
            Err(_) => continue,
        };
        let content_hash = if hash_content {
            match sha256_file(entry.path()) {
                Ok(value) => Some(value),
                Err(error) if error == "binary" => continue,
                Err(error) => return Err(error),
            }
        } else {
            None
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
        generated_at: crate::models::now_ms(),
        note: "仅盘点路径、大小与修改时间；复核哈希由服务端流式计算，不返回源码正文".into(),
    })
}

/// 运行前复核：范围变化、截断或没有任何源码时拒绝逆向启动。
pub fn confirm_reverse(root_path: &str, expected: &str) -> Result<SourceScope, String> {
    let scope = inventory(root_path, "reverse", true)?;
    if scope.truncated {
        return Err("SOURCE_SCOPE_TRUNCATED：源码范围超过上限或部分文件不可读，已拒绝逆向启动".into());
    }
    if scope.file_count == 0 {
        return Err("SOURCE_SCOPE_EMPTY：没有可复核的源码文件，已拒绝逆向启动".into());
    }
    if scope.manifest_hash != expected {
        return Err("SOURCE_SCOPE_CHANGED：源码范围已变化，请回到编排页重新确认并勾选发送".into());
    }
    Ok(scope)
}

#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn reverse_scope_excludes_docs_tests_secrets_and_returns_hash_only() {
        let dir = std::env::temp_dir().join(format!("cr136-scope-{}", uuid::Uuid::new_v4()));
        std::fs::create_dir_all(dir.join("src")).unwrap();
        std::fs::create_dir_all(dir.join("docs")).unwrap();
        std::fs::create_dir_all(dir.join("tests")).unwrap();
        std::fs::write(dir.join("src/main.rs"), "fn main() {}").unwrap();
        std::fs::write(dir.join("docs/spec.md"), "# 文档").unwrap();
        std::fs::write(dir.join("tests/a.rs"), "#[test] fn a() {}").unwrap();
        std::fs::write(dir.join(".env"), "TOKEN=x").unwrap();
        let scope = inventory(dir.to_str().unwrap(), "reverse", true).unwrap();
        assert_eq!(scope.file_count, 1);
        assert_eq!(scope.paths, vec!["src/main.rs"]);
        assert!(scope.manifest_hash.starts_with("sha256:"));
        let confirmed = confirm_reverse(dir.to_str().unwrap(), &scope.manifest_hash).unwrap();
        assert_eq!(confirmed.manifest_hash, scope.manifest_hash);
        std::fs::write(dir.join("src/main.rs"), "fn main() { println!(\"x\"); }").unwrap();
        assert!(confirm_reverse(dir.to_str().unwrap(), &scope.manifest_hash).is_err());
        std::fs::remove_dir_all(dir).unwrap();
    }
}
