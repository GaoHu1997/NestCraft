//! FEAT-005 / CR-107: bounded product-source evidence -> review-only recovery proposal.
//! The generator accepts a frozen value, not a DB/network/tool handle. It never reads old docs.
//! This lexical baseline is deliberately partial; it is not a semantic fidelity certification.

use super::{content_fingerprint, CreateSyncBatchInput, StageTargetInput};
use crate::models::{new_id, now_ms};
use regex::Regex;
use rusqlite::{params, Connection, OptionalExtension};
use serde::{Deserialize, Serialize};
use std::collections::BTreeSet;
use std::io::Write;
use std::path::{Path, PathBuf};

pub const ALGORITHM_VERSION: &str = "CR107-F005-lexical-v1";
const MAX_FILES: usize = 512;
const MAX_FILE_BYTES: u64 = 128 * 1024;
const MAX_TOTAL_BYTES: usize = 4 * 1024 * 1024;
const MAX_FACTS: usize = 32;
const MAX_SKIPS: usize = 256;

#[derive(Debug, Serialize, Deserialize, Clone)]
#[serde(rename_all = "camelCase")]
pub struct SourceFileRef {
    pub path: String,
    pub hash: String,
    pub language: String,
    pub byte_size: usize,
    pub line_count: usize,
}

#[derive(Debug, Serialize, Deserialize, Clone)]
#[serde(rename_all = "camelCase")]
pub struct SkippedSource {
    pub path: String,
    pub reason: String,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub fingerprint: Option<String>,
}

#[derive(Debug, Serialize, Deserialize, Clone)]
#[serde(rename_all = "camelCase")]
pub struct SourceManifest {
    pub hash: String,
    pub algorithm_version: String,
    pub input_kind: String,
    pub coverage: String,
    pub files: Vec<SourceFileRef>,
    pub skipped: Vec<SkippedSource>,
    pub diagnostics: Vec<String>,
}

#[derive(Debug, Serialize, Deserialize, Clone)]
#[serde(rename_all = "camelCase")]
struct FrozenFile {
    source: SourceFileRef,
    // Comments, literals, test blocks are blanked while preserving all line positions.
    code: String,
}

#[derive(Debug, Serialize, Deserialize, Clone)]
#[serde(rename_all = "camelCase")]
struct FrozenSnapshot {
    manifest: SourceManifest,
    files: Vec<FrozenFile>,
}

#[derive(Debug, Serialize, Deserialize, Clone)]
#[serde(rename_all = "camelCase")]
pub struct SourceFact {
    pub id: String,
    pub path: String,
    pub source_hash: String,
    pub symbol: String,
    pub start_line: usize,
    pub end_line: usize,
    pub kind: String,
    pub provenance: String,
    pub signature: String,
    pub signals: Vec<String>,
}

#[derive(Debug, Serialize, Deserialize, Clone)]
#[serde(rename_all = "camelCase")]
pub struct CandidateNode {
    pub id: String,
    pub kind: String,
    pub parent_id: Option<String>,
    pub title: String,
    pub provenance: String,
    pub fact_ids: Vec<String>,
    pub scenario_ids: Vec<String>,
    pub acceptance_ids: Vec<String>,
}

#[derive(Debug, Serialize, Deserialize, Clone)]
#[serde(rename_all = "camelCase")]
struct GeneratedDocument {
    target_id: String,
    path: String,
    kind: String,
    content: String,
    hash: String,
}

#[derive(Debug, Serialize, Deserialize, Clone)]
#[serde(rename_all = "camelCase")]
struct DraftPayload {
    algorithm_version: String,
    manifest: SourceManifest,
    facts: Vec<SourceFact>,
    candidates: Vec<CandidateNode>,
    unknowns: Vec<String>,
    documents: Vec<GeneratedDocument>,
}

#[derive(Debug, Serialize, Clone)]
#[serde(rename_all = "camelCase")]
pub struct DraftDocumentRef {
    pub target_id: String,
    pub path: String,
    pub kind: String,
    pub hash: String,
}

#[derive(Debug, Serialize, Clone)]
#[serde(rename_all = "camelCase")]
pub struct ReverseDraftView {
    pub id: String,
    pub project_id: String,
    pub batch_id: String,
    pub state: String,
    pub sync_state: String,
    pub revision: i64,
    pub manifest: SourceManifest,
    pub proposal_hash: String,
    pub facts: Vec<SourceFact>,
    pub candidates: Vec<CandidateNode>,
    pub documents: Vec<DraftDocumentRef>,
    pub unknowns: Vec<String>,
    pub created_at: i64,
}

#[derive(Debug, Serialize, Clone)]
#[serde(rename_all = "camelCase")]
pub struct ReverseDraftSummary {
    pub id: String,
    pub batch_id: String,
    pub manifest_hash: String,
    pub state: String,
    pub revision: i64,
    pub fact_count: usize,
    pub document_count: usize,
    pub created_at: i64,
}

#[derive(Debug, Serialize, Clone)]
#[serde(rename_all = "camelCase")]
pub struct ReverseDocumentView {
    pub draft_id: String,
    pub target_id: String,
    pub path: String,
    pub content: String,
    pub hash: String,
    pub status: String,
}

pub fn ensure_schema(conn: &Connection) -> Result<(), String> {
    conn.execute_batch(
        "CREATE TABLE IF NOT EXISTS reverse_draft (
            id TEXT PRIMARY KEY,
            projectId TEXT NOT NULL,
            batchId TEXT NOT NULL UNIQUE,
            manifestHash TEXT NOT NULL,
            algorithmVersion TEXT NOT NULL,
            snapshotJson TEXT NOT NULL,
            draftJson TEXT NOT NULL,
            draftHash TEXT NOT NULL,
            createdAt INTEGER NOT NULL,
            UNIQUE(projectId,manifestHash,algorithmVersion)
        );
        CREATE INDEX IF NOT EXISTS idx_reverse_draft_project ON reverse_draft(projectId,createdAt DESC);",
    ).map_err(|e| e.to_string())
}

pub(super) fn project_root(conn: &Connection, project_id: &str) -> Result<PathBuf, String> {
    let row: Option<(String, String)> = conn
        .query_row(
            "SELECT rootUri,type FROM project WHERE id=?1",
            [project_id],
            |r| Ok((r.get(0)?, r.get(1)?)),
        )
        .optional()
        .map_err(|e| e.to_string())?;
    let (root, kind) = row.ok_or("项目不存在")?;
    if kind != "code" {
        return Err("逆向草稿仅适用于 code 项目".into());
    }
    if root.trim().is_empty() {
        return Err("项目尚未绑定源码目录".into());
    }
    let path = PathBuf::from(root);
    let meta = std::fs::symlink_metadata(&path).map_err(|e| format!("项目根不可访问：{e}"))?;
    if is_link(&meta) || !meta.is_dir() {
        return Err("项目根必须为普通目录，不能是链接/重解析目标".into());
    }
    std::fs::canonicalize(path).map_err(|e| format!("项目根不可访问：{e}"))
}

fn is_link(meta: &std::fs::Metadata) -> bool {
    #[cfg(windows)]
    {
        use std::os::windows::fs::MetadataExt;
        meta.file_type().is_symlink() || (meta.file_attributes() & 0x400 != 0)
    }
    #[cfg(not(windows))]
    {
        meta.file_type().is_symlink()
    }
}

pub(super) fn forbidden_component(name: &str, is_dir: bool) -> bool {
    let name = name.to_ascii_lowercase();
    if name.starts_with('.') {
        return true;
    }
    if is_dir
        && [
            "docs",
            "doc",
            "test",
            "tests",
            "__tests__",
            "fixture",
            "fixtures",
            "schema",
            "schemas",
            "migration",
            "migrations",
            "config",
            "configs",
            "node_modules",
            "target",
            "dist",
            "build",
            "out",
            "coverage",
            "vendor",
            "packages-cache",
            "cache",
            "history",
            "archive",
            "archives",
            "bin",
            "obj",
            "generated",
            "gen",
            "__pycache__",
            "venv",
            "env",
            "tmp",
            "temp",
        ]
        .contains(&name.as_str())
    {
        return true;
    }
    name.contains("secret")
        || name.contains("credential")
        || name.contains("private_key")
        || name.contains("password")
}

pub(super) fn language(path: &Path) -> Option<&'static str> {
    match path.extension()?.to_str()?.to_ascii_lowercase().as_str() {
        "rs" => Some("rust"),
        "ts" | "tsx" | "js" | "jsx" | "mjs" | "cjs" => Some("javascript-typescript"),
        "py" => Some("python"),
        _ => None,
    }
}

pub(super) fn filename_excluded(name: &str) -> bool {
    let n = name.to_ascii_lowercase();
    n.starts_with("test_")
        || n.ends_with("_test.rs")
        || n.ends_with("_tests.rs")
        || n.ends_with("_test.py")
        || n.ends_with("_tests.py")
        || n.contains(".test.")
        || n.contains(".spec.")
        || n.ends_with(".d.ts")
        || n.starts_with("vite.config.")
        || n.starts_with("webpack.config.")
        || n.starts_with("vitest.config.")
        || n.starts_with("jest.config.")
        || n == "build.rs"
        || n == "conftest.py"
}

fn push_skip(skips: &mut Vec<SkippedSource>, path: String, reason: &str) {
    if skips.len() < MAX_SKIPS {
        skips.push(SkippedSource {
            path,
            reason: reason.into(),
            fingerprint: None,
        });
    }
}

fn unsupported_source_extension(path: &Path) -> bool {
    matches!(
        path.extension()
            .and_then(|e| e.to_str())
            .unwrap_or_default()
            .to_ascii_lowercase()
            .as_str(),
        "go" | "java"
            | "kt"
            | "kts"
            | "cs"
            | "c"
            | "h"
            | "cc"
            | "cpp"
            | "cxx"
            | "hpp"
            | "php"
            | "rb"
            | "swift"
            | "vue"
            | "svelte"
            | "scala"
            | "ex"
            | "exs"
            | "dart"
            | "lua"
            | "r"
            | "m"
            | "mm"
            | "elm"
            | "clj"
            | "cljs"
            | "hs"
            | "lhs"
            | "erl"
            | "hrl"
            | "fs"
            | "fsx"
            | "vb"
            | "pl"
            | "pm"
    )
}

fn relative(root: &Path, path: &Path) -> String {
    path.strip_prefix(root)
        .unwrap_or(path)
        .to_string_lossy()
        .replace('\\', "/")
}

/// This collector may inspect candidate bytes to apply the source policy. Only the masked,
/// accepted product-source values reach `derive_payload`; no old docs/index/history are read.
fn freeze(root: &Path) -> Result<FrozenSnapshot, String> {
    let mut accepted = Vec::new();
    let mut skips = Vec::new();
    let mut diagnostics = Vec::new();
    let mut total = 0usize;
    let mut collected_files = 0usize;
    let mut unsupported_bindings = Vec::new();
    let mut budget_exceeded = false;
    let walker = walkdir::WalkDir::new(root)
        .follow_links(false)
        .sort_by_file_name()
        .max_depth(40)
        .into_iter()
        .filter_entry(|entry| {
            if entry.depth() == 0 {
                return true;
            }
            let metadata = match std::fs::symlink_metadata(entry.path()) {
                Ok(metadata) => metadata,
                Err(_) => return false,
            };
            if is_link(&metadata) {
                return false;
            }
            !metadata.is_dir() || !forbidden_component(&entry.file_name().to_string_lossy(), true)
        });
    for item in walker {
        let entry = match item {
            Ok(entry) => entry,
            Err(error) => {
                diagnostics.push(format!("不可读目录项：{error}"));
                continue;
            }
        };
        if entry.depth() == 0 {
            continue;
        }
        let rel = relative(root, entry.path());
        let meta = match std::fs::symlink_metadata(entry.path()) {
            Ok(meta) => meta,
            Err(error) => {
                push_skip(&mut skips, rel, &format!("metadata_error:{error}"));
                continue;
            }
        };
        if is_link(&meta) {
            push_skip(&mut skips, rel, "link_or_reparse_point");
            continue;
        }
        if !meta.is_file() {
            continue;
        }
        let name = entry.file_name().to_string_lossy();
        if forbidden_component(&name, false) || filename_excluded(&name) {
            push_skip(&mut skips, rel, "non_product_or_sensitive_name");
            continue;
        }
        let Some(lang) = language(entry.path()) else {
            if unsupported_source_extension(entry.path()) {
                if meta.len() > MAX_FILE_BYTES
                    || collected_files >= MAX_FILES
                    || total.saturating_add(meta.len() as usize) > MAX_TOTAL_BYTES
                {
                    push_skip(
                        &mut skips,
                        rel,
                        "unsupported_language_or_snapshot_budget_exceeded",
                    );
                    budget_exceeded = true;
                    continue;
                }
                let canonical = std::fs::canonicalize(entry.path())
                    .map_err(|e| format!("源码路径不可核验：{e}"))?;
                if !canonical.starts_with(root) {
                    push_skip(&mut skips, rel, "outside_project");
                    continue;
                }
                let bytes = match std::fs::read(&canonical) {
                    Ok(bytes)
                        if bytes.len() as u64 <= MAX_FILE_BYTES
                            && total.saturating_add(bytes.len()) <= MAX_TOTAL_BYTES =>
                    {
                        bytes
                    }
                    Ok(_) => {
                        push_skip(&mut skips, rel, "file_changed_over_budget");
                        budget_exceeded = true;
                        continue;
                    }
                    Err(error) => {
                        push_skip(
                            &mut skips,
                            rel,
                            &format!("unsupported_source_read_error:{error}"),
                        );
                        continue;
                    }
                };
                let fingerprint = std::str::from_utf8(&bytes)
                    .map(content_fingerprint)
                    .unwrap_or_else(|_| {
                        use sha2::Digest;
                        format!("sha256:{:x}", sha2::Sha256::digest(&bytes))
                    });
                unsupported_bindings.push(format!("{}\0{}\n", rel, fingerprint));
                if skips.len() < MAX_SKIPS {
                    skips.push(SkippedSource {
                        path: rel,
                        reason: "unsupported_product_language_not_analyzed".into(),
                        fingerprint: Some(fingerprint),
                    });
                }
                total += bytes.len();
                collected_files += 1;
                continue;
            }
            continue;
        };
        if meta.len() > MAX_FILE_BYTES {
            push_skip(&mut skips, rel, "file_budget_exceeded");
            budget_exceeded = true;
            continue;
        }
        if collected_files >= MAX_FILES
            || total.saturating_add(meta.len() as usize) > MAX_TOTAL_BYTES
        {
            push_skip(&mut skips, rel, "snapshot_budget_exceeded");
            budget_exceeded = true;
            continue;
        }
        let canonical =
            std::fs::canonicalize(entry.path()).map_err(|e| format!("源码路径不可核验：{e}"))?;
        if !canonical.starts_with(root) {
            push_skip(&mut skips, rel, "outside_project");
            continue;
        }
        let bytes = match std::fs::read(&canonical) {
            Ok(bytes)
                if bytes.len() as u64 <= MAX_FILE_BYTES
                    && total.saturating_add(bytes.len()) <= MAX_TOTAL_BYTES =>
            {
                bytes
            }
            Ok(_) => {
                push_skip(&mut skips, rel, "file_changed_over_budget");
                continue;
            }
            Err(error) => {
                push_skip(&mut skips, rel, &format!("read_error:{error}"));
                continue;
            }
        };
        let text = match std::str::from_utf8(&bytes) {
            Ok(text) if !bytes.contains(&0) => text,
            _ => {
                push_skip(&mut skips, rel, "not_utf8_product_text");
                continue;
            }
        };
        let mut code = mask_non_code(text, lang);
        if lang == "rust" {
            mask_rust_test_items(&mut code);
        }
        if has_test_driver(text, &code, lang) {
            push_skip(&mut skips, rel, "test_driver_in_source");
            continue;
        }
        if !has_product_tokens(&code, lang) {
            push_skip(&mut skips, rel, "no_supported_product_declaration");
            continue;
        }
        total += bytes.len();
        collected_files += 1;
        let source = SourceFileRef {
            path: rel,
            hash: content_fingerprint(text),
            language: lang.into(),
            byte_size: bytes.len(),
            line_count: text.lines().count(),
        };
        accepted.push(FrozenFile { source, code });
    }
    accepted.sort_by(|a, b| a.source.path.cmp(&b.source.path));
    let mut binding = accepted
        .iter()
        .map(|f| format!("{}\0{}\n", f.source.path, f.source.hash))
        .collect::<String>();
    for item in unsupported_bindings {
        binding.push_str(&item);
    }
    diagnostics.push("词法保守抽取，仅支持 Rust / JavaScript / TypeScript / Python；目录与扩展名并非完整职责证明".into());
    diagnostics
        .push("注释/字符串/已识别测试块已遮罩；未检测到不等于证明没有所有恶意伪装辅助输入".into());
    if budget_exceeded {
        diagnostics.push("源码预算达到上限，未进入快照的源码不得计为已分析".into());
    }
    let manifest = SourceManifest {
        hash: content_fingerprint(&binding),
        algorithm_version: ALGORITHM_VERSION.into(),
        input_kind: "product-source-only".into(),
        coverage: "partial".into(),
        files: accepted.iter().map(|f| f.source.clone()).collect(),
        skipped: skips,
        diagnostics,
    };
    Ok(FrozenSnapshot {
        manifest,
        files: accepted,
    })
}

fn blank(bytes: &mut [u8], start: usize, end: usize) {
    for c in &mut bytes[start..end] {
        if *c != b'\n' && *c != b'\r' {
            *c = b' ';
        }
    }
}

// The mask intentionally treats template interpolation as a literal, losing some supported
// behavior rather than feeding arbitrary literal payloads to the generator.
pub(super) fn mask_non_code(text: &str, lang: &str) -> String {
    let input = text.as_bytes();
    let mut out = input.to_vec();
    let mut i = 0;
    while i < input.len() {
        if (input[i] == b'/' && input.get(i + 1) == Some(&b'/'))
            || (lang == "python" && input[i] == b'#')
        {
            let start = i;
            while i < input.len() && input[i] != b'\n' {
                i += 1;
            }
            blank(&mut out, start, i);
            continue;
        }
        if input[i] == b'/' && input.get(i + 1) == Some(&b'*') {
            let start = i;
            i += 2;
            let mut depth = 1usize;
            while i < input.len() && depth > 0 {
                if input[i] == b'/' && input.get(i + 1) == Some(&b'*') {
                    depth += 1;
                    i += 2;
                } else if input[i] == b'*' && input.get(i + 1) == Some(&b'/') {
                    depth -= 1;
                    i += 2;
                } else {
                    i += 1;
                }
            }
            blank(&mut out, start, i);
            continue;
        }
        // Rust raw strings, including r###"..."### and br###"..."###.
        if lang == "rust"
            && (input[i] == b'r' || (input[i] == b'b' && input.get(i + 1) == Some(&b'r')))
        {
            let start = i;
            let r = if input[i] == b'b' { i + 1 } else { i };
            let mut q = r + 1;
            while input.get(q) == Some(&b'#') {
                q += 1;
            }
            if input.get(q) == Some(&b'"') {
                let hashes = q - r - 1;
                i = q + 1;
                while i < input.len() {
                    if input[i] == b'"'
                        && input
                            .get(i + 1..i + 1 + hashes)
                            .map(|s| s.iter().all(|x| *x == b'#'))
                            .unwrap_or(false)
                    {
                        i += 1 + hashes;
                        break;
                    }
                    i += 1;
                }
                blank(&mut out, start, i);
                continue;
            }
        }
        let quote = input[i];
        let rust_char = lang != "rust" || quote != b'\'' || {
            let end = (i + 7).min(input.len());
            input[i + 1..end].iter().position(|x| *x == b'\'').is_some()
        };
        if quote == b'"' || quote == b'`' || (quote == b'\'' && rust_char) {
            let start = i;
            let triple = lang == "python"
                && input.get(i + 1) == Some(&quote)
                && input.get(i + 2) == Some(&quote);
            i += if triple { 3 } else { 1 };
            while i < input.len() {
                if input[i] == b'\\' {
                    i = (i + 2).min(input.len());
                    continue;
                }
                if input[i] == quote
                    && (!triple
                        || (input.get(i + 1) == Some(&quote) && input.get(i + 2) == Some(&quote)))
                {
                    i += if triple { 3 } else { 1 };
                    break;
                }
                i += 1;
            }
            blank(&mut out, start, i);
            continue;
        }
        i += 1;
    }
    String::from_utf8(out).unwrap_or_default()
}

fn matching_brace(code: &[u8], open: usize) -> usize {
    let mut depth = 0usize;
    for (offset, b) in code[open..].iter().enumerate() {
        if *b == b'{' {
            depth += 1;
        } else if *b == b'}' {
            depth = depth.saturating_sub(1);
            if depth == 0 {
                return open + offset + 1;
            }
        }
    }
    code.len()
}

pub(super) fn mask_rust_test_items(code: &mut String) {
    use std::sync::LazyLock;
    static TEST_CFG: LazyLock<Regex> =
        LazyLock::new(|| Regex::new(r"#\s*\[\s*cfg\s*\(\s*test\s*\)\s*\]").unwrap());
    let positions = TEST_CFG
        .find_iter(code)
        .map(|m| (m.start(), m.end()))
        .collect::<Vec<_>>();
    let mut bytes = code.as_bytes().to_vec();
    for (start, after_attr) in positions {
        if let Some(open) = bytes[after_attr..]
            .iter()
            .position(|b| *b == b'{')
            .map(|v| v + after_attr)
        {
            let end = matching_brace(&bytes, open);
            blank(&mut bytes, start, end);
        } else {
            let end = bytes.len();
            blank(&mut bytes, start, end);
        }
    }
    *code = String::from_utf8(bytes).unwrap_or_default();
}

pub(super) fn has_test_driver(text: &str, code: &str, lang: &str) -> bool {
    use std::sync::LazyLock;
    static JS_CALL: LazyLock<Regex> = LazyLock::new(|| {
        Regex::new(r"(?m)(?:^|[;{}])\s*(?P<name>describe|test|it)(?:\s*\.\s*(?:only|skip|each|todo|concurrent|fails|skipIf|runIf))*\s*\(").unwrap()
    });
    static JS_NAMESPACED_CALL: LazyLock<Regex> = LazyLock::new(|| {
        Regex::new(r"\b(?:vitest|jest)\s*\.\s*(?:describe|test|it)(?:\s*\.\s*(?:only|skip|each|todo|concurrent|fails|skipIf|runIf))*\s*\(").unwrap()
    });
    static JS_IMPORT: LazyLock<Regex> = LazyLock::new(|| {
        Regex::new(r#"(?m)(?:^|;)\s*(?P<binding>import\s+(?:[^;\x22'`]+?\s+from\s*)?|(?:const|let|var)\s+[^=;\n]+?=\s*require\s*\(\s*)['"](?:vitest|jest|@jest/globals|mocha|ava|tap|node:test|bun:test|@playwright/test|@testing-library/(?:react|vue|dom|svelte|jest-dom))['"]"#).unwrap()
    });
    static JS_METHOD_BODY: LazyLock<Regex> =
        LazyLock::new(|| Regex::new(r"^\s*(?:\:[^\r\n;{}=]+)?\{").unwrap());
    static RUST_TEST: LazyLock<Regex> = LazyLock::new(|| {
        Regex::new(r"(?m)#\s*\[\s*(?:(?:tokio|async_std)\s*::\s*)?test\b").unwrap()
    });
    static PYTHON_TEST: LazyLock<Regex> = LazyLock::new(|| {
        Regex::new(r"(?m)^\s*(?:def\s+test_|class\s+Test\w*\s*\(|import\s+(?:pytest|unittest)\b|from\s+(?:pytest|unittest)\b)").unwrap()
    });
    match lang {
        "rust" => RUST_TEST.is_match(code),
        "python" => PYTHON_TEST.is_match(code),
        "javascript-typescript" => {
            // The mask preserves byte offsets. An import in a comment or
            // template string is not a module binding.
            if JS_IMPORT.captures_iter(text).any(|entry| {
                let binding = entry.name("binding").unwrap();
                let keyword = binding.as_str().split_whitespace().next().unwrap();
                code.get(binding.start()..binding.start() + keyword.len()) == Some(keyword)
            }) || JS_NAMESPACED_CALL
                .find_iter(code)
                .any(|call| !code[..call.start()].trim_end().ends_with('.'))
            {
                return true;
            }
            let bytes = code.as_bytes();
            return JS_CALL.captures_iter(code).any(|entry| {
                let name = entry.name("name").unwrap();
                // `object.\n test(value)` is still a member call.
                if code[..name.start()].trim_end().ends_with('.') {
                    return false;
                }
                let start = entry.get(0).unwrap().end();
                let mut nested = 0usize;
                for (offset, byte) in bytes[start..].iter().enumerate() {
                    match byte {
                        b'(' => nested += 1,
                        b')' if nested == 0 => {
                            // A class or object declaration has a method body
                            // after its parameter list, optionally with a TS type.
                            return !JS_METHOD_BODY.is_match(&code[start + offset + 1..]);
                        }
                        b')' => nested -= 1,
                        _ => {}
                    }
                }
                true
            });
        }
        _ => return false,
    }
}

pub(super) fn has_product_tokens(code: &str, lang: &str) -> bool {
    use std::sync::LazyLock;
    static RUST_TOKENS: LazyLock<Regex> =
        LazyLock::new(|| Regex::new(r"\b(?:fn|struct|enum|impl|trait)\s+[A-Za-z_]").unwrap());
    static PYTHON_TOKENS: LazyLock<Regex> =
        LazyLock::new(|| Regex::new(r"(?m)^\s*(?:async\s+)?(?:def|class)\s+[A-Za-z_]").unwrap());
    static JS_TOKENS: LazyLock<Regex> = LazyLock::new(|| {
        Regex::new(r"\b(?:function|class|interface|type|const|let|export)\b").unwrap()
    });
    let re = match lang {
        "rust" => &*RUST_TOKENS,
        "python" => &*PYTHON_TOKENS,
        _ => &*JS_TOKENS,
    };
    re.is_match(code)
}

fn line_at(code: &str, offset: usize) -> usize {
    code.as_bytes()[..offset]
        .iter()
        .filter(|b| **b == b'\n')
        .count()
        + 1
}

fn extract_facts(snapshot: &FrozenSnapshot) -> (Vec<SourceFact>, bool) {
    use std::sync::LazyLock;
    static RUST_FN: LazyLock<Regex> = LazyLock::new(|| {
        Regex::new(
            r"(?m)\bpub(?:\s*\([^\n)]*\))?\s+(?:async\s+)?(?:unsafe\s+)?fn\s+([A-Za-z_][A-Za-z0-9_]*)",
        )
        .unwrap()
    });
    static JS_FN: LazyLock<Regex> = LazyLock::new(|| {
        Regex::new(r"(?m)\bexport\s+(?:default\s+)?(?:async\s+)?function\s+([A-Za-z_$][A-Za-z0-9_$]*)|\bexport\s+(?:const|let)\s+([A-Za-z_$][A-Za-z0-9_$]*)\s*=\s*(?:async\s*)?\([^;\n]*\)\s*(?::[^=\n]+)?=>").unwrap()
    });
    static PY_FN: LazyLock<Regex> = LazyLock::new(|| {
        Regex::new(r"(?m)^(?:async\s+)?def\s+([A-Za-z][A-Za-z0-9_]*)\s*\(").unwrap()
    });
    static SIGNAL_RULES: LazyLock<[(Regex, &'static str); 3]> = LazyLock::new(|| {
        [
            (
                Regex::new(r"\b(?:if|match|switch|elif)\b").unwrap(),
                "conditional_branch_present",
            ),
            (
                Regex::new(r"\b(?:Err|raise|throw|except)\b").unwrap(),
                "explicit_error_construct_present",
            ),
            (
                Regex::new(r"\b(?:Result|Option|Promise)\b").unwrap(),
                "fallible_or_optional_signature_present",
            ),
        ]
    });
    let mut facts = Vec::new();
    let mut limited = false;
    for file in &snapshot.files {
        let re = match file.source.language.as_str() {
            "rust" => &*RUST_FN,
            "python" => &*PY_FN,
            _ => &*JS_FN,
        };
        for captures in re.captures_iter(&file.code) {
            if facts.len() >= MAX_FACTS {
                limited = true;
                break;
            }
            let whole = captures.get(0).unwrap();
            let symbol = captures
                .get(1)
                .or_else(|| captures.get(2))
                .unwrap()
                .as_str();
            if symbol.starts_with("test_") || symbol.starts_with('_') {
                continue;
            }
            let start = whole.start();
            let mut end = file.code[start..]
                .find('\n')
                .map(|p| p + start)
                .unwrap_or(file.code.len());
            if file.source.language != "python" {
                if let Some(open) = file.code[whole.end()..].find('{').map(|p| p + whole.end()) {
                    if open.saturating_sub(whole.end()) < 2048 {
                        end = matching_brace(file.code.as_bytes(), open);
                    }
                }
            } else {
                let mut pos = end;
                while pos < file.code.len() {
                    let rest = &file.code[pos..];
                    let next = rest
                        .find('\n')
                        .map(|p| pos + p + 1)
                        .unwrap_or(file.code.len());
                    let line = &file.code[pos..next];
                    if pos > end
                        && !line.trim().is_empty()
                        && !line.starts_with([' ', '\t', '\n', '\r'])
                    {
                        break;
                    }
                    pos = next;
                }
                end = pos;
            }
            let body = &file.code[start..end];
            let mut signals = Vec::new();
            for (regex, signal) in SIGNAL_RULES.iter() {
                if regex.is_match(body) {
                    signals.push((*signal).into());
                }
            }
            let mut sig_end = body.find(['{', '\n']).unwrap_or(body.len()).min(240);
            while !body.is_char_boundary(sig_end) {
                sig_end -= 1;
            }
            let signature = body[..sig_end]
                .split_whitespace()
                .collect::<Vec<_>>()
                .join(" ");
            facts.push(SourceFact {
                id: format!("FACT-{:03}", facts.len() + 1),
                path: file.source.path.clone(),
                source_hash: file.source.hash.clone(),
                symbol: symbol.into(),
                start_line: line_at(&file.code, start),
                end_line: line_at(&file.code, end.saturating_sub(1).max(start)),
                kind: "public_named_entry".into(),
                provenance: "observed".into(),
                signature,
                signals,
            });
        }
    }
    (facts, limited)
}

fn generated_id_seed(hash: &str) -> u64 {
    let hex = hash.strip_prefix("sha256:").unwrap_or(hash);
    700_000_000 + u64::from_str_radix(&hex[..hex.len().min(8)], 16).unwrap_or(0) % 200_000_000
}

fn document(target_id: String, kind: &str, content: String) -> GeneratedDocument {
    let folder = match kind {
        "Epic" => "Epic",
        "Feature" => "Feature",
        _ => "Story",
    };
    let hash = content_fingerprint(&content);
    GeneratedDocument {
        path: format!("docs/Plan/{folder}/{target_id}-逆向候选.md"),
        target_id,
        kind: kind.into(),
        content,
        hash,
    }
}

/// Pure, bounded transform. No Connection, filesystem path, network or model/tool access.
fn derive_payload(snapshot: &FrozenSnapshot) -> DraftPayload {
    let (facts, fact_limited) = extract_facts(snapshot);
    let mut unknowns = vec![
        "原始业务目标、用户角色与动机不能由词法入口唯一证明".into(),
        "原始需求编号、历史确认/编码授权/验收记录未知；本轮编号是新候选号".into(),
        "动态配置、反射、跨服务、未实现需求、实际部署及运行结果未知".into(),
        "未抽取源码可证数据库约束，不能据空模型断言产品无需数据库".into(),
        "本轮没有真实模型语义保真评分、往返盲评或OS级独立生成身份隔离证据".into(),
    ];
    if fact_limited {
        unknowns.push(format!(
            "入口事实达到本轮 {MAX_FACTS} 项预算，其余入口未分析"
        ));
    }
    if facts.is_empty() {
        unknowns.push("允许快照中未识别支持的具名公开入口；没有臆造层级或AC".into());
    }
    let mut candidates = Vec::new();
    let mut documents = Vec::new();
    if !facts.is_empty() {
        let seed = generated_id_seed(&snapshot.manifest.hash);
        let epic_id = format!("EPIC-{seed}");
        let feature_id = format!("FEAT-{seed}");
        let all_facts = facts.iter().map(|f| f.id.clone()).collect::<Vec<_>>();
        candidates.push(CandidateNode {
            id: epic_id.clone(),
            kind: "Epic".into(),
            parent_id: None,
            title: "已观察产品入口的成果分组（待确认）".into(),
            provenance: "inferred".into(),
            fact_ids: all_facts.clone(),
            scenario_ids: vec![],
            acceptance_ids: vec![],
        });
        candidates.push(CandidateNode {
            id: feature_id.clone(),
            kind: "Feature".into(),
            parent_id: Some(epic_id.clone()),
            title: "入口调用与可见分支（待确认）".into(),
            provenance: "inferred".into(),
            fact_ids: all_facts,
            scenario_ids: vec![],
            acceptance_ids: vec![],
        });
        let mut story_links = String::new();
        for (index, fact) in facts.iter().enumerate() {
            let number = seed + index as u64;
            let story_id = format!("STORY-{number}");
            let sc = format!("SC-STORY-{number}-01");
            let ac = format!("AC-STORY-{number}-01");
            candidates.push(CandidateNode {
                id: story_id.clone(),
                kind: "Story".into(),
                parent_id: Some(feature_id.clone()),
                title: format!("入口 {} 的行为候选", fact.symbol),
                provenance: "inferred".into(),
                fact_ids: vec![fact.id.clone()],
                scenario_ids: vec![sc.clone()],
                acceptance_ids: vec![ac.clone()],
            });
            story_links.push_str(&format!(
                "- [{story_id}：入口 {}](../Story/{story_id}-逆向候选.md)\n",
                fact.symbol
            ));
            let source = format!(
                "`{}`:{}–{}；符号 `{}`；原字节 {}",
                fact.path, fact.start_line, fact.end_line, fact.symbol, fact.source_hash
            );
            let body = format!("---\nid: {story_id}\ntype: Story\nparent: {feature_id}\nstatus: 待澄清\n---\n# {story_id}：入口 {} 的行为候选\n\n- 来源类型：推断；这是本轮新候选号，不是恢复的原编号。\n- 唯一所属：[{}](../Feature/{}-逆向候选.md)。\n- 观察事实：{}，类型 `observed`；{}。\n- 目标用户/原始业务价值：未知，待人工补充。\n- 本次源码证据只证明存在该具名入口，不证明历史需求或运行成功。\n\n## 场景与候选AC\n\n### {}\n\n- 来源类型：推断；证据 {}。\n- Given：入口调用所需前置条件未知，需按源码依赖核验。\n- When：调用入口 `{}`。\n- Then：应依据该入口当前分支观察结果；具体业务断言尚待确认，不据函数名臆造输出。\n- 异常/权限/边界：词法信号 {:?}；信号不是行为证明，未覆盖部分未知。\n- 关联验收：{}；候选、未验证。\n- 实现定位：{}。\n- 验证方法：独立审阅源码分支并补充可观察断言；未执行。\n\n## {}\n\n给定上述前置条件得到确认，当执行上述调用，则结果与人工核定的源码行为一致；本条是待细化候选，不能直接作为开发/验收放行依据。\n\n## 版本与边界\n\n源码manifest：{}；算法 {}。未知原ID、原分组、历史授权、完整DB约束与未实现意图。状态待澄清，需求/设计未确认、无编码授权、无用户验收。\n",
                fact.symbol, feature_id, feature_id, fact.id, source, sc, fact.id, fact.symbol,
                fact.signals, ac, source, ac, snapshot.manifest.hash, ALGORITHM_VERSION);
            documents.push(document(story_id, "Story", body));
        }
        let feature_body = format!("---\nid: {feature_id}\ntype: Feature\nparent: {epic_id}\nstatus: 待澄清\n---\n# {feature_id}：入口调用与可见分支（候选）\n\n- 来源类型：推断；本轮新候选号，不是原分组。\n- 唯一所属：[{}](../Epic/{}-逆向候选.md)。\n- 目标用户/完整业务价值/范围与非目标：未知；当前只聚合可取证入口，需人工按用户成果重分组，不能按技术目录当作业务结论。\n- 状态：待澄清，无确认/验收依据。\n\n## 子项\n\n{}\n## 版本与局限\n\n源码manifest：{}；{}，coverage=partial。源码没有证明历史批准或需求完整性。\n", epic_id, epic_id, story_links, snapshot.manifest.hash, ALGORITHM_VERSION);
        let epic_body = format!("---\nid: {epic_id}\ntype: Epic\nstatus: 待澄清\n---\n# {epic_id}：已观察产品入口的成果分组（候选）\n\n- 来源类型：推断；本轮新候选号，不是原史诗。\n- 用户与业务目标、原愿景、成功指标：未知；需人工确认成果分组，不能用源码目录代替业务目标。\n- 状态：待澄清，无历史授权/验收依据。\n\n## 子项\n\n- [{}：入口调用与可见分支](../Feature/{}-逆向候选.md)\n\n## 版本与限制\n\n源码manifest：{}；{}，coverage=partial。本草稿不保证高保真恢复，未知与未恢复类别必须保留。\n", feature_id, feature_id, snapshot.manifest.hash, ALGORITHM_VERSION);
        documents.insert(0, document(feature_id, "Feature", feature_body));
        documents.insert(0, document(epic_id, "Epic", epic_body));
    }
    DraftPayload {
        algorithm_version: ALGORITHM_VERSION.into(),
        manifest: snapshot.manifest.clone(),
        facts,
        candidates,
        unknowns,
        documents,
    }
}

pub fn generate_draft(conn: &Connection, project_id: &str) -> Result<ReverseDraftView, String> {
    ensure_schema(conn)?;
    let root = project_root(conn, project_id)?;
    let snapshot = freeze(&root)?;
    // Derive before querying prior attachments. Prior output is never generation input.
    let payload = derive_payload(&snapshot);
    let existing: Option<String> = conn.query_row(
        "SELECT id FROM reverse_draft WHERE projectId=?1 AND manifestHash=?2 AND algorithmVersion=?3",
        params![project_id, snapshot.manifest.hash, ALGORITHM_VERSION], |r| r.get(0),
    ).optional().map_err(|e| e.to_string())?;
    if let Some(id) = existing {
        return read_draft(conn, project_id, &id);
    }
    let id = new_id("reverse");
    let json = serde_json::to_string(&payload).map_err(|e| e.to_string())?;
    let hash = content_fingerprint(&json);
    let snapshot_json = serde_json::to_string(&snapshot).map_err(|e| e.to_string())?;
    let batch = super::create_sync_batch(
        conn,
        &CreateSyncBatchInput {
            project_id: project_id.into(),
            origin: "recovery".into(),
            causation_id: None,
            idempotency_key: format!("reverse:{}:{}", ALGORITHM_VERSION, snapshot.manifest.hash),
            base_id: None,
            input_manifest_hash: snapshot.manifest.hash.clone(),
            proposal_ref: format!("reverse-draft:{id}"),
            proposal_hash: hash.clone(),
            requirement_decision_ref: None,
            coding_grant_ref: None,
        },
    )?;
    for doc in &payload.documents {
        super::stage_target(
            conn,
            &StageTargetInput {
                batch_id: batch.id.clone(),
                target_id: doc.target_id.clone(),
                kind: "document".into(),
                base_hash: "missing".into(),
                new_hash: doc.hash.clone(),
                base_revision: None,
                new_revision: None,
                staging_ref: None,
                target_uri: Some(root.join(&doc.path).to_string_lossy().into_owned()),
                content: None,
            },
        )?;
    }
    conn.execute("INSERT INTO reverse_draft(id,projectId,batchId,manifestHash,algorithmVersion,snapshotJson,draftJson,draftHash,createdAt)
        VALUES(?1,?2,?3,?4,?5,?6,?7,?8,?9)", params![id, project_id, batch.id, snapshot.manifest.hash,
            ALGORITHM_VERSION, snapshot_json, json, hash, now_ms()]).map_err(|e| e.to_string())?;
    read_draft(conn, project_id, &id)
}

fn load_payload(
    conn: &Connection,
    project_id: &str,
    draft_id: &str,
) -> Result<(String, DraftPayload, String, i64), String> {
    let row: Option<(String, String, String, i64)> = conn.query_row(
        "SELECT batchId,draftJson,draftHash,createdAt FROM reverse_draft WHERE id=?1 AND projectId=?2",
        params![draft_id, project_id], |r| Ok((r.get(0)?, r.get(1)?, r.get(2)?, r.get(3)?)),
    ).optional().map_err(|e| e.to_string())?;
    let (batch, json, hash, created) = row.ok_or("逆向草稿不存在或不属于该项目")?;
    if content_fingerprint(&json) != hash {
        return Err("REVERSE_DRAFT_CORRUPT：草稿内容hash不符".into());
    }
    let payload: DraftPayload =
        serde_json::from_str(&json).map_err(|e| format!("草稿不可解析：{e}"))?;
    for doc in &payload.documents {
        if content_fingerprint(&doc.content) != doc.hash {
            return Err("REVERSE_DRAFT_CORRUPT：候选文档hash不符".into());
        }
    }
    Ok((batch, payload, hash, created))
}

fn review_state(sync_state: &str) -> String {
    match sync_state {
        "prepared" => "pending_review",
        "reconciled" => "accepted_candidate",
        other => other,
    }
    .into()
}

pub fn read_draft(
    conn: &Connection,
    project_id: &str,
    draft_id: &str,
) -> Result<ReverseDraftView, String> {
    ensure_schema(conn)?;
    let (batch_id, payload, proposal_hash, created_at) = load_payload(conn, project_id, draft_id)?;
    let batch = super::read_sync_batch(conn, project_id, &batch_id)?;
    Ok(ReverseDraftView {
        id: draft_id.into(),
        project_id: project_id.into(),
        batch_id,
        state: review_state(&batch.state),
        sync_state: batch.state,
        revision: batch.revision,
        manifest: payload.manifest,
        proposal_hash,
        facts: payload.facts,
        candidates: payload.candidates,
        documents: payload
            .documents
            .iter()
            .map(|d| DraftDocumentRef {
                target_id: d.target_id.clone(),
                path: d.path.clone(),
                kind: d.kind.clone(),
                hash: d.hash.clone(),
            })
            .collect(),
        unknowns: payload.unknowns,
        created_at,
    })
}

pub fn list_drafts(
    conn: &Connection,
    project_id: &str,
) -> Result<Vec<ReverseDraftSummary>, String> {
    ensure_schema(conn)?;
    let ids: Vec<String> = {
        let mut stmt = conn.prepare("SELECT id FROM reverse_draft WHERE projectId=?1 ORDER BY createdAt DESC,id DESC LIMIT 50").map_err(|e| e.to_string())?;
        let rows = stmt
            .query_map([project_id], |r| r.get(0))
            .map_err(|e| e.to_string())?;
        rows.collect::<Result<_, _>>().map_err(|e| e.to_string())?
    };
    ids.iter()
        .map(|id| {
            let view = read_draft(conn, project_id, id)?;
            Ok(ReverseDraftSummary {
                id: view.id,
                batch_id: view.batch_id,
                manifest_hash: view.manifest.hash,
                state: view.state,
                revision: view.revision,
                fact_count: view.facts.len(),
                document_count: view.documents.len(),
                created_at: view.created_at,
            })
        })
        .collect()
}

pub fn read_document(
    conn: &Connection,
    project_id: &str,
    draft_id: &str,
    target_id: &str,
) -> Result<ReverseDocumentView, String> {
    let (_, payload, _, _) = load_payload(conn, project_id, draft_id)?;
    let doc = payload
        .documents
        .into_iter()
        .find(|d| d.target_id == target_id)
        .ok_or("该草稿没有指定文档")?;
    Ok(ReverseDocumentView {
        draft_id: draft_id.into(),
        target_id: doc.target_id,
        path: doc.path,
        content: doc.content,
        hash: doc.hash,
        status: "candidate_unverified".into(),
    })
}

/// The generic sync command wrappers must not bypass reverse source/revision/target checks.
pub(super) fn ensure_generic_mutation_allowed(
    conn: &Connection,
    batch_id: &str,
) -> Result<(), String> {
    let proposal: String = conn
        .query_row(
            "SELECT proposalRef FROM sync_batch WHERE id=?1",
            [batch_id],
            |r| r.get(0),
        )
        .map_err(|_| "同步批次不存在")?;
    if proposal.starts_with("reverse-draft:") || proposal.starts_with("reverse-semantic:") {
        return Err("逆向草稿必须经专用可信接纳/拒绝命令处理，不能绕过源码和目标复检".into());
    }
    Ok(())
}

/// Trusted host command, not an AI capability. Reject never changes source/document files.
pub fn reject_draft(
    conn: &Connection,
    project_id: &str,
    draft_id: &str,
    expected_revision: i64,
    decision_ref: &str,
) -> Result<ReverseDraftView, String> {
    if decision_ref.trim().is_empty() {
        return Err("拒绝逆向草稿必须提供可信决定引用".into());
    }
    let (batch_id, _, _, _) = load_payload(conn, project_id, draft_id)?;
    let batch = super::read_sync_batch(conn, project_id, &batch_id)?;
    if batch.state != "prepared" || batch.revision != expected_revision {
        return Err("逆向草稿状态或revision已变化，不能拒绝旧版本".into());
    }
    conn.execute("UPDATE sync_batch SET requirementDecisionRef=?1 WHERE id=?2 AND projectId=?3 AND state='prepared' AND revision=?4",
        params![decision_ref, batch_id, project_id, expected_revision]).map_err(|e| e.to_string())?;
    super::decide_sync_batch(conn, project_id, &batch_id, expected_revision, "reject")?;
    read_draft(conn, project_id, draft_id)
}

fn checked_target(root: &Path, relative_path: &str, create_dirs: bool) -> Result<PathBuf, String> {
    let parts = relative_path.split('/').collect::<Vec<_>>();
    if parts.len() != 4
        || parts[0] != "docs"
        || parts[1] != "Plan"
        || !["Epic", "Feature", "Story"].contains(&parts[2])
        || parts[3].contains(['\\', ':'])
        || parts[3].starts_with('.')
        || !parts[3].ends_with("-逆向候选.md")
    {
        return Err("逆向目标必须是固定 Plan 子目录中的候选文件".into());
    }
    let mut dir = root.to_path_buf();
    for part in &parts[..3] {
        dir.push(part);
        match std::fs::symlink_metadata(&dir) {
            Ok(meta) if !is_link(&meta) && meta.is_dir() => (),
            Ok(_) => return Err("逆向目标目录是链接或不是普通目录".into()),
            Err(error) if error.kind() == std::io::ErrorKind::NotFound => {
                if create_dirs {
                    std::fs::create_dir(&dir).map_err(|e| format!("创建候选目录失败：{e}"))?;
                }
            }
            Err(error) => return Err(format!("候选目录不可核验：{error}")),
        }
    }
    Ok(root.join(relative_path))
}

/// Candidate IDs are newly derived but may still collide with existing hand-authored IDs.
/// This read happens only at review/accept time, never in the pure-source generator.
fn find_id_conflict(root: &Path, doc: &GeneratedDocument) -> Result<Option<String>, String> {
    let plan = root.join("docs/Plan");
    match std::fs::symlink_metadata(&plan) {
        Ok(meta) if is_link(&meta) || !meta.is_dir() => return Err("Plan目录是链接或非目录".into()),
        Ok(_) => (),
        Err(error) if error.kind() == std::io::ErrorKind::NotFound => return Ok(None),
        Err(error) => return Err(format!("Plan目录不可核验：{error}")),
    };
    // Review uses the same complete source/identity semantics as normal requirement reads:
    // front matter first, otherwise filename ID; Markdown extension and enumeration limits
    // also come from that single service. A partial inventory cannot prove ID availability.
    let sources = crate::commands::projects::collect_requirement_sources(root)
        .map_err(|error| format!("REVERSE_REQUIREMENTS_INCOMPLETE: {error}"))?;
    if !sources.complete {
        return Err("REVERSE_REQUIREMENTS_INCOMPLETE：现有需求源无法完整读取，接纳停止".into());
    }
    let expected_path = root.join(&doc.path);
    for source in sources.sources {
        if source.node.as_ref().map(|node| node.entity_id.as_str()) != Some(doc.target_id.as_str())
        {
            continue;
        }
        let source_path = Path::new(&source.source_uri);
        if source_path == expected_path
            && source.document_hash.as_deref() == Some(doc.hash.as_str())
        {
            continue;
        }
        return Ok(Some(source.relative_uri));
    }
    Ok(None)
}

fn conflict(
    conn: &Connection,
    project_id: &str,
    batch_id: &str,
    revision: i64,
    message: &str,
) -> Result<ReverseDraftView, String> {
    let _ = super::transition_sync_batch(conn, project_id, batch_id, revision, "conflict");
    Err(format!("REVERSE_CONFLICT：{message}；未覆盖人工文件"))
}

/// Trusted user command only. DO NOT expose this through AI tools. A decision reference records
/// the host decision; it is not a substitute for authenticating the caller at the host boundary.
pub fn accept_draft(
    conn: &Connection,
    project_id: &str,
    draft_id: &str,
    expected_revision: i64,
    expected_manifest_hash: &str,
    decision_ref: &str,
) -> Result<ReverseDraftView, String> {
    if decision_ref.trim().is_empty() {
        return Err("可信用户接纳必须提供本次决定引用".into());
    }
    let root = project_root(conn, project_id)?;
    let (batch_id, payload, _, _) = load_payload(conn, project_id, draft_id)?;
    let mut batch = super::read_sync_batch(conn, project_id, &batch_id)?;
    if batch.revision != expected_revision {
        return Err("STALE_REVISION：逆向草稿revision已变化".into());
    }
    if !matches!(
        batch.state.as_str(),
        "prepared" | "applied_pending_reconcile"
    ) {
        return Err(format!("草稿状态 {} 不可接纳", batch.state));
    }
    if payload.documents.is_empty() {
        return Err("草稿没有可接纳的候选资料；请补充支持的源码或人工分析".into());
    }
    if expected_manifest_hash != payload.manifest.hash
        || freeze(&root)?.manifest.hash != payload.manifest.hash
    {
        return Err("REVERSE_SOURCE_CHANGED：源码快照已改变，请重新生成和审阅".into());
    }
    let mut seen_ids = BTreeSet::new();
    for doc in &payload.documents {
        if !seen_ids.insert(&doc.target_id) {
            return Err("逆向候选编号重复".into());
        }
        // Validate every ancestor before even reading Plan for duplicate IDs.
        let target = checked_target(&root, &doc.path, false)?;
        if let Some(existing) = find_id_conflict(&root, doc)? {
            return conflict(
                conn,
                project_id,
                &batch_id,
                batch.revision,
                &format!("候选编号 {} 已由 {} 使用", doc.target_id, existing),
            );
        }
        match std::fs::symlink_metadata(&target) {
            Ok(meta) => {
                if is_link(&meta) || !meta.is_file() {
                    return conflict(
                        conn,
                        project_id,
                        &batch_id,
                        batch.revision,
                        "目标存在链接/非文件",
                    );
                }
                let actual = std::fs::read_to_string(&target)
                    .map(|v| content_fingerprint(&v))
                    .map_err(|e| e.to_string())?;
                // On crash recovery, matching new bytes can be acknowledged, never rewritten.
                if batch.state == "prepared" || actual != doc.hash {
                    return conflict(
                        conn,
                        project_id,
                        &batch_id,
                        batch.revision,
                        "已有候选/人工目标文件",
                    );
                }
            }
            Err(error) if error.kind() == std::io::ErrorKind::NotFound => (),
            Err(error) => return Err(format!("候选目标不可访问：{error}")),
        }
    }
    if batch.state == "prepared" {
        conn.execute("UPDATE sync_batch SET requirementDecisionRef=?1 WHERE id=?2 AND projectId=?3 AND state='prepared' AND revision=?4",
            params![decision_ref, batch_id, project_id, expected_revision]).map_err(|e| e.to_string())?;
        batch = super::decide_sync_batch(conn, project_id, &batch_id, batch.revision, "accept")?;
    }
    for doc in &payload.documents {
        let target = checked_target(&root, &doc.path, true)?;
        if !target.exists() {
            if let Some(existing) = find_id_conflict(&root, doc)? {
                return conflict(
                    conn,
                    project_id,
                    &batch_id,
                    batch.revision,
                    &format!("候选编号 {} 已由 {} 使用", doc.target_id, existing),
                );
            }
            // create_new closes the preflight race without overwriting a third-party file.
            let mut file = match std::fs::OpenOptions::new()
                .write(true)
                .create_new(true)
                .open(&target)
            {
                Ok(file) => file,
                Err(error) if error.kind() == std::io::ErrorKind::AlreadyExists => {
                    return conflict(
                        conn,
                        project_id,
                        &batch_id,
                        batch.revision,
                        "接纳期间目标被创建",
                    );
                }
                Err(error) => {
                    return Err(format!("候选文件未全部写入：{error}；已写目标保留待对账"))
                }
            };
            file.write_all(doc.content.as_bytes())
                .and_then(|_| file.sync_all())
                .map_err(|e| format!("候选文件写入未完成：{e}；保留待对账，不自动覆盖重试"))?;
        }
        let actual = std::fs::read_to_string(&target).map_err(|e| e.to_string())?;
        if content_fingerprint(&actual) != doc.hash {
            return conflict(
                conn,
                project_id,
                &batch_id,
                batch.revision,
                "写入后hash不符",
            );
        }
        batch = super::apply_target(
            conn,
            &super::ApplyTargetInput {
                batch_id: batch_id.clone(),
                target_id: doc.target_id.clone(),
                actual_hash: doc.hash.clone(),
            },
        )?;
    }
    super::mark_reconciled(conn, project_id, &batch_id, batch.revision)?;
    read_draft(conn, project_id, draft_id)
}

#[cfg(test)]
mod tests {
    use super::*;

    struct Fixture {
        root: PathBuf,
        conn: Connection,
    }
    impl Fixture {
        fn new() -> Self {
            let root = std::env::temp_dir().join(new_id("reverse-fixture"));
            std::fs::create_dir_all(root.join("src")).unwrap();
            let conn = Connection::open_in_memory().unwrap();
            conn.execute_batch("CREATE TABLE project(id TEXT PRIMARY KEY,type TEXT,rootUri TEXT);")
                .unwrap();
            conn.execute(
                "INSERT INTO project VALUES('p','code',?1)",
                [root.to_string_lossy().as_ref()],
            )
            .unwrap();
            super::super::ensure_schema(&conn).unwrap();
            Self { root, conn }
        }
        fn write(&self, path: &str, text: &str) {
            let file = self.root.join(path);
            std::fs::create_dir_all(file.parent().unwrap()).unwrap();
            std::fs::write(file, text).unwrap();
        }
    }
    impl Drop for Fixture {
        fn drop(&mut self) {
            let _ = std::fs::remove_dir_all(&self.root);
        }
    }

    #[test]
    fn freeze_excludes_non_product_and_masks_literals_comments_and_nested_tests() {
        let f = Fixture::new();
        f.write("docs/old.rs", "pub fn forbidden_old_docs() {}\n");
        f.write("tests/hidden.rs", "pub fn forbidden_test() {}\n");
        f.write("schema/tables.rs", "pub fn forbidden_schema() {}\n");
        f.write(".git/history.rs", "pub fn forbidden_history() {}\n");
        f.write("src/config/old.rs", "pub fn forbidden_config() {}\n");
        f.write("src/hidden.rs", "#[test]\npub fn disguised_test() {}\n");
        f.write("src/main.rs", "// pub fn fake_comment() {}\npub fn useful() -> Result<(), ()> {\nlet payload = r###\"pub fn fake_literal() {} AC-STORY-019\"###;\nif true { return Err(()); }\nOk(())\n}\n#[cfg(test)]\nmod tests { pub fn disguised() {} }\n");
        let snapshot = freeze(&std::fs::canonicalize(&f.root).unwrap()).unwrap();
        assert_eq!(snapshot.files.len(), 1);
        assert_eq!(snapshot.files[0].source.path, "src/main.rs");
        assert!(!snapshot.files[0].code.contains("fake_literal"));
        assert!(!snapshot.files[0].code.contains("fake_comment"));
        assert!(!snapshot.files[0].code.contains("AC-STORY"));
        assert!(!snapshot.files[0].code.contains("disguised"));
        let p = derive_payload(&snapshot);
        assert_eq!(p.facts.len(), 1);
        assert_eq!(p.facts[0].symbol, "useful");
        assert_eq!(p.facts[0].start_line, 2);
        assert!(p.facts[0].end_line >= 6);
        assert!(p.facts[0]
            .signals
            .contains(&"explicit_error_construct_present".into()));
        assert_eq!(p.manifest.coverage, "partial");
    }

    #[test]
    fn javascript_test_detection_keeps_product_methods_and_rejects_real_runner_entries() {
        const LANGUAGE: &str = "javascript-typescript";
        for source in [
            "export function validate(value) { return /x/.test(value); }",
            "export const result = service.it(1) + service.describe(2);",
            "export const result = expression.\n test(value);",
            "export const result = expression?.\n test(value);",
            "export const result = checks.jest.test(value);",
            "export const checks = { test(value: string): boolean { return !!value; } };",
            "export class Product {\n  describe(\n    value: string\n  ): string { return value; }\n}",
            "// import { test } from 'vitest'\nexport const run = () => true;",
            "/*\nimport { test } from 'vitest';\n*/\nexport const run = () => true;",
            "export const template = `\nimport { test } from 'vitest';\n`;",
        ] {
            assert!(
                !has_test_driver(source, &mask_non_code(source, LANGUAGE), LANGUAGE),
                "product source classified as test: {source}"
            );
        }
        for source in [
            "const fixture = 1; test('release', () => {});",
            "const fixture = 1; it('release', () => {});",
            "const fixture = 1; describe('release', () => { test('ok', () => {}); });",
            "test.only('release', () => {});",
            "describe.each(cases)('x', () => {});",
            "jest.test.each(cases)('x', () => {});",
            "class Product { test(value) { return value; } }\ntest('real suite case', () => {});",
            "import { test as verify } from 'vitest';\nverify('release', () => {});",
            "import {\n test as verify,\n} from 'node:test';\nverify('release', () => {});",
            "import '@testing-library/jest-dom';\nexport const fixture = 42;",
            "const { test: verify } = require('@jest/globals');\nverify('release', () => {});",
        ] {
            assert!(
                has_test_driver(source, &mask_non_code(source, LANGUAGE), LANGUAGE),
                "test source classified as product: {source}"
            );
        }
    }

    #[test]
    fn typescript_release_source_with_regexp_test_is_retained_by_freeze() {
        let f = Fixture::new();
        f.write(
            "src/releases.ts",
            "export interface Release { artifactHash: string }\nexport function valid(r: Release) { return /^sha256:/.test(r.artifactHash); }\n",
        );
        f.write("src/driver.ts", "import { test as verify } from 'vitest';\nexport const fixture = 1;\nverify('release', () => {});");
        f.write("src/release.test.ts", "export const fixture = 1;");
        f.write("tests/driver.ts", "export const fixture = 1;");
        let root = std::fs::canonicalize(&f.root).unwrap();
        let snapshot = freeze(&root).unwrap();
        assert_eq!(snapshot.files.len(), 1);
        assert_eq!(snapshot.files[0].source.path, "src/releases.ts");
        assert!(snapshot
            .manifest
            .skipped
            .iter()
            .any(|s| s.path == "src/driver.ts" && s.reason == "test_driver_in_source"));

        let semantic = super::super::reverse_source::freeze(&f.root, "p").unwrap();
        assert_eq!(semantic.files().len(), 1);
        assert_eq!(semantic.files()[0].summary.relative_path, "src/releases.ts");
        assert!(semantic
            .omissions()
            .iter()
            .any(|s| s.path == "src/driver.ts" && s.reason == "test_or_no_product_declaration"));
    }

    #[test]
    #[ignore = "requires the externally frozen four-lane synthetic input"]
    fn formal_blind_lanes_keep_all_sixteen_sources_in_both_freezers() {
        use super::super::reverse_contract::{bytes_hash, FrozenSourceReader};
        let input_root =
            PathBuf::from(std::env::var_os("NESTCRAFT_F005_SOURCE_TEST_LANES").unwrap());
        let paths = [
            "src/notes.ts",
            "src/releases.ts",
            "src/storage.ts",
            "src/types.ts",
        ];
        for lane in ["c0", "c1-business", "c1-refactor", "c1-delete"] {
            let root = input_root.join(lane);
            let lexical = freeze(&std::fs::canonicalize(&root).unwrap()).unwrap();
            let semantic = super::super::reverse_source::freeze(&root, lane).unwrap();
            assert!(lexical.manifest.skipped.is_empty());
            assert!(semantic.omissions().is_empty());
            assert_eq!(lexical.manifest.files.len(), paths.len());
            assert_eq!(semantic.files().len(), paths.len());
            for ((legacy, file), path) in lexical
                .manifest
                .files
                .iter()
                .zip(semantic.files())
                .zip(paths)
            {
                let bytes = std::fs::read(root.join(path)).unwrap();
                let hash = bytes_hash(&bytes);
                assert_eq!(legacy.path, path);
                assert_eq!(legacy.hash, hash);
                assert_eq!(file.summary.relative_path, path);
                assert_eq!(file.summary.source_hash, hash);
                assert_eq!(file.view_hash, hash);
                assert!(file.redactions.is_empty());
                let source = semantic
                    .source_lines(&file.summary.file_id, 1, file.summary.line_count)
                    .unwrap();
                assert_eq!(source.content.as_bytes(), bytes);
                println!("{lane} {path} {hash}");
            }
        }
    }

    #[test]
    fn generation_is_review_only_persistent_and_idempotent_with_unique_parent_scenarios() {
        let f = Fixture::new();
        f.write("src/lib.rs", "pub fn read_item() -> Option<u8> { None }\n");
        let one = generate_draft(&f.conn, "p").unwrap();
        let two = generate_draft(&f.conn, "p").unwrap();
        assert_eq!(one.id, two.id);
        assert_eq!(one.batch_id, two.batch_id);
        assert_eq!(one.state, "pending_review");
        assert!(!f.root.join("docs").exists());
        assert_eq!(one.candidates.len(), 3);
        assert_eq!(one.documents.len(), 3);
        let story = one.candidates.iter().find(|n| n.kind == "Story").unwrap();
        assert_eq!(
            story.parent_id.as_deref(),
            one.candidates
                .iter()
                .find(|n| n.kind == "Feature")
                .map(|n| n.id.as_str())
        );
        assert!(story.scenario_ids[0].starts_with("SC-STORY-"));
        let doc = read_document(&f.conn, "p", &one.id, &story.id).unwrap();
        assert!(doc.content.contains("status: 待澄清"));
        assert!(doc.content.contains("未验证"));
        assert!(doc.content.contains(&one.facts[0].source_hash));
        assert!(read_draft(&f.conn, "another", &one.id).is_err());
        assert_eq!(list_drafts(&f.conn, "p").unwrap().len(), 1);
    }

    #[test]
    fn source_change_and_stale_revision_block_acceptance_without_writes() {
        let f = Fixture::new();
        f.write("src/lib.rs", "pub fn first() {}\n");
        let draft = generate_draft(&f.conn, "p").unwrap();
        assert!(
            accept_draft(&f.conn, "p", &draft.id, 9, &draft.manifest.hash, "user:1")
                .unwrap_err()
                .contains("STALE_REVISION")
        );
        assert!(accept_draft(&f.conn, "p", &draft.id, 0, &draft.manifest.hash, " ").is_err());
        f.write("src/lib.rs", "pub fn changed() {}\n");
        assert!(
            accept_draft(&f.conn, "p", &draft.id, 0, &draft.manifest.hash, "user:1")
                .unwrap_err()
                .contains("REVERSE_SOURCE_CHANGED")
        );
        assert!(!f.root.join("docs").exists());
    }

    #[test]
    fn existing_human_target_conflicts_before_any_candidate_file_is_created() {
        let f = Fixture::new();
        f.write("src/lib.rs", "pub fn first() {}\n");
        let draft = generate_draft(&f.conn, "p").unwrap();
        f.write(&draft.documents[1].path, "human-draft\n");
        let result = accept_draft(&f.conn, "p", &draft.id, 0, &draft.manifest.hash, "user:1");
        assert!(result.unwrap_err().contains("REVERSE_CONFLICT"));
        assert_eq!(
            std::fs::read_to_string(f.root.join(&draft.documents[1].path)).unwrap(),
            "human-draft\n"
        );
        assert!(!f.root.join(&draft.documents[0].path).exists());
        assert_eq!(
            read_draft(&f.conn, "p", &draft.id).unwrap().state,
            "conflict"
        );
    }

    #[test]
    fn trusted_accept_creates_only_new_unconfirmed_candidate_docs_and_journals() {
        let f = Fixture::new();
        f.write("src/lib.rs", "pub fn first() {}\n");
        f.write("docs/Plan/Story/STORY-001-human.md", "keep-human\n");
        let draft = generate_draft(&f.conn, "p").unwrap();
        let result = accept_draft(
            &f.conn,
            "p",
            &draft.id,
            0,
            &draft.manifest.hash,
            "trusted-user-decision:1",
        )
        .unwrap();
        assert_eq!(result.state, "accepted_candidate");
        assert_eq!(
            std::fs::read_to_string(f.root.join("docs/Plan/Story/STORY-001-human.md")).unwrap(),
            "keep-human\n"
        );
        let batch = super::super::read_sync_batch(&f.conn, "p", &draft.batch_id).unwrap();
        assert!(batch.targets.iter().all(|t| t.apply_state == "applied"));
        assert!(super::super::publish_baseline_from_batch(&f.conn, "p", &draft.batch_id).is_err());
        for doc in result.documents {
            let content = std::fs::read_to_string(f.root.join(doc.path)).unwrap();
            assert!(content.contains("待澄清"));
            assert_eq!(content_fingerprint(&content), doc.hash);
        }
        assert!(accept_draft(
            &f.conn,
            "p",
            &draft.id,
            result.revision,
            &draft.manifest.hash,
            "user:2"
        )
        .is_err());
    }

    #[test]
    fn empty_or_unsupported_source_returns_honest_empty_draft() {
        let f = Fixture::new();
        f.write("src/mystery.go", "package main\nfunc main() {}\n");
        let draft = generate_draft(&f.conn, "p").unwrap();
        assert!(draft.facts.is_empty());
        assert!(draft.candidates.is_empty());
        assert!(draft.documents.is_empty());
        assert!(draft
            .manifest
            .skipped
            .iter()
            .any(|s| s.reason == "unsupported_product_language_not_analyzed"));
        assert!(draft.unknowns.iter().any(|u| u.contains("未识别")));
        assert!(accept_draft(&f.conn, "p", &draft.id, 0, &draft.manifest.hash, "user:1").is_err());
    }

    #[test]
    fn python_and_typescript_entries_keep_line_locations_but_not_docstring_payloads() {
        let f = Fixture::new();
        f.write("src/service.py", "\"\"\"def imaginary(): pass\"\"\"\ndef load_item(x):\n    if not x:\n        raise ValueError(\"secret\")\n    return x\n");
        f.write("src/api.ts", "export async function saveItem(input: string) {\n if (!input) throw new Error('hidden');\n return input;\n}\n");
        let draft = generate_draft(&f.conn, "p").unwrap();
        assert_eq!(draft.facts.len(), 2);
        let py = draft
            .facts
            .iter()
            .find(|f| f.symbol == "load_item")
            .unwrap();
        assert_eq!(py.start_line, 2);
        assert!(py.end_line >= 5);
        assert!(!serde_json::to_string(&draft).unwrap().contains("imaginary"));
        assert!(!serde_json::to_string(&draft).unwrap().contains("secret"));
    }

    #[test]
    fn existing_id_in_different_human_file_blocks_whole_acceptance() {
        let f = Fixture::new();
        f.write("src/lib.rs", "pub fn first() {}\n");
        let draft = generate_draft(&f.conn, "p").unwrap();
        let target_id = draft.documents[0].target_id.clone();
        f.write(
            "docs/Plan/Epic/human.md",
            &format!("---\nid: {target_id}\n---\nhuman\n"),
        );
        assert!(
            accept_draft(&f.conn, "p", &draft.id, 0, &draft.manifest.hash, "user:1")
                .unwrap_err()
                .contains("已由")
        );
        assert!(!f.root.join(&draft.documents[0].path).exists());
    }

    #[test]
    fn filename_ids_markdown_extensions_and_deep_sources_block_whole_acceptance() {
        for (extension, nested, explicit_id) in [
            ("md", "", false),
            ("MD", "", false),
            ("markdown", "", false),
            ("MARKDOWN", "", true),
            ("md", "a/b/c/d/e/f/g/h/", false),
        ] {
            let f = Fixture::new();
            f.write("src/lib.rs", "pub fn first() {}\n");
            let draft = generate_draft(&f.conn, "p").unwrap();
            let id = &draft.documents[0].target_id;
            let path = format!("docs/Plan/Epic/{nested}{id}-人工目标.{extension}");
            let content = if explicit_id {
                format!("---\nid: \"{id}\"\ntype: epic\n---\n# 人工目标\n")
            } else {
                format!("# {id}：人工目标\n\n保留文件名声明的稳定编号。\n")
            };
            f.write(&path, &content);
            let error = accept_draft(
                &f.conn,
                "p",
                &draft.id,
                0,
                &draft.manifest.hash,
                "trusted-review",
            )
            .unwrap_err();
            assert!(error.contains("REVERSE_CONFLICT"), "{path}: {error}");
            assert_eq!(
                std::fs::read_to_string(f.root.join(&path)).unwrap(),
                content
            );
            assert!(draft
                .documents
                .iter()
                .all(|doc| !f.root.join(&doc.path).exists()));
        }
    }

    #[test]
    fn unreadable_requirement_source_blocks_acceptance_before_any_write() {
        let f = Fixture::new();
        f.write("src/lib.rs", "pub fn first() {}\n");
        let draft = generate_draft(&f.conn, "p").unwrap();
        // The shared inventory refuses oversized input; its presence cannot be treated
        // as an absent ID simply because the duplicate scanner cannot read it.
        f.write("docs/Plan/Epic/unknown.md", &"x".repeat(1024 * 1024 + 1));
        let error = accept_draft(
            &f.conn,
            "p",
            &draft.id,
            0,
            &draft.manifest.hash,
            "trusted-review",
        )
        .unwrap_err();
        assert!(error.contains("REVERSE_REQUIREMENTS_INCOMPLETE"), "{error}");
        assert!(draft
            .documents
            .iter()
            .all(|doc| !f.root.join(&doc.path).exists()));
        assert_eq!(
            read_draft(&f.conn, "p", &draft.id).unwrap().state,
            "pending_review"
        );
    }

    #[test]
    fn truncated_requirement_inventory_blocks_acceptance_instead_of_missing_ids() {
        let f = Fixture::new();
        f.write("src/lib.rs", "pub fn first() {}\n");
        let draft = generate_draft(&f.conn, "p").unwrap();
        f.write(
            &format!(
                "docs/Plan/Epic/a/b/c/d/e/f/g/h/i/j/k/{}-人工目标.md",
                draft.documents[0].target_id
            ),
            "# 预算外仍是人工资料\n",
        );
        let error = accept_draft(
            &f.conn,
            "p",
            &draft.id,
            0,
            &draft.manifest.hash,
            "trusted-review",
        )
        .unwrap_err();
        assert!(error.contains("REVERSE_REQUIREMENTS_INCOMPLETE"), "{error}");
        assert!(draft
            .documents
            .iter()
            .all(|doc| !f.root.join(&doc.path).exists()));
    }

    #[test]
    fn matching_written_candidate_is_the_only_duplicate_scan_recovery_exception() {
        let f = Fixture::new();
        f.write("src/lib.rs", "pub fn first() {}\n");
        let draft = generate_draft(&f.conn, "p").unwrap();
        let (_, payload, _, _) = load_payload(&f.conn, "p", &draft.id).unwrap();
        let doc = &payload.documents[0];
        f.write(&doc.path, &doc.content);
        let root = std::fs::canonicalize(&f.root).unwrap();
        assert_eq!(find_id_conflict(&root, doc).unwrap(), None);
        f.write(
            &format!("docs/Plan/Epic/{}-人工目标.MD", doc.target_id),
            "# 人工目标\n",
        );
        assert!(find_id_conflict(&root, doc).unwrap().is_some());
    }

    #[test]
    fn unsupported_source_change_is_bound_and_forbidden_documents_are_not_inputs() {
        let f = Fixture::new();
        f.write("src/lib.rs", "pub fn first() {}\n");
        f.write("src/service.go", "package a\nfunc First() {}\n");
        let one = generate_draft(&f.conn, "p").unwrap();
        f.write("docs/old.md", "different business goals\n");
        f.write("tests/secret.rs", "pub fn unrelated_test() {}\n");
        let same = generate_draft(&f.conn, "p").unwrap();
        assert_eq!(one.manifest.hash, same.manifest.hash);
        f.write("src/service.go", "package a\nfunc Changed() {}\n");
        let changed = generate_draft(&f.conn, "p").unwrap();
        assert_ne!(one.manifest.hash, changed.manifest.hash);
        assert!(changed.facts.iter().all(|f| f.path.ends_with(".rs")));
    }

    #[test]
    fn attachment_tamper_and_generic_mutation_bypass_are_rejected() {
        let f = Fixture::new();
        f.write("src/lib.rs", "pub fn first() {}\n");
        let draft = generate_draft(&f.conn, "p").unwrap();
        assert!(ensure_generic_mutation_allowed(&f.conn, &draft.batch_id).is_err());
        f.conn
            .execute(
                "UPDATE reverse_draft SET draftJson='{}' WHERE id=?1",
                [&draft.id],
            )
            .unwrap();
        assert!(read_draft(&f.conn, "p", &draft.id)
            .unwrap_err()
            .contains("REVERSE_DRAFT_CORRUPT"));
        assert!(!f.root.join("docs").exists());
    }

    #[test]
    fn unsupported_hash_binding_survives_diagnostic_cap_and_respects_file_budget() {
        let f = Fixture::new();
        f.write("src/lib.rs", "pub fn first() {}\n");
        for index in 0..MAX_FILES + 1 {
            f.write(
                &format!("src/unsupported-{index:04}.go"),
                "package a\nfunc First() {}\n",
            );
        }
        let first = generate_draft(&f.conn, "p").unwrap();
        assert_eq!(first.manifest.skipped.len(), MAX_SKIPS);
        assert!(first
            .manifest
            .diagnostics
            .iter()
            .any(|d| d.contains("预算")));
        // This source is read within the budget, although its diagnostic was truncated.
        f.write("src/unsupported-0300.go", "package a\nfunc Changed() {}\n");
        let changed = generate_draft(&f.conn, "p").unwrap();
        assert_ne!(first.manifest.hash, changed.manifest.hash);
        // The tail is explicitly outside the bounded snapshot, never claimed analyzed.
        f.write(
            "src/unsupported-0512.go",
            "package a\nfunc OutsideBudget() {}\n",
        );
        let outside = generate_draft(&f.conn, "p").unwrap();
        assert_eq!(changed.manifest.hash, outside.manifest.hash);
        assert_eq!(outside.manifest.coverage, "partial");
    }

    #[test]
    fn trusted_reject_is_versioned_and_never_writes_candidate_docs() {
        let f = Fixture::new();
        f.write("src/lib.rs", "pub fn first() {}\n");
        let draft = generate_draft(&f.conn, "p").unwrap();
        assert!(reject_draft(&f.conn, "p", &draft.id, 5, "user:1").is_err());
        let rejected = reject_draft(&f.conn, "p", &draft.id, 0, "user:1").unwrap();
        assert_eq!(rejected.state, "rejected");
        assert!(!f.root.join("docs").exists());
        assert!(accept_draft(
            &f.conn,
            "p",
            &draft.id,
            rejected.revision,
            &draft.manifest.hash,
            "user:2"
        )
        .is_err());
    }
}
