//! 轻量确定性跨文件符号骨架图（RepoMap）：
//! 多语言定义提取 + 跨前后端 Tauri IPC 语义桥接 + 阻尼 PageRank + 有界凝聚聚类 + 预算内 Markdown 渲染。
//! 纯 Rust 标准库 + `regex` + `walkdir` 实现，零原生 C 编译依赖。

use regex::Regex;
use std::{
    collections::{BTreeMap, BTreeSet, HashMap, HashSet},
    io::Read,
    path::{Path, PathBuf},
    sync::OnceLock,
    time::{Duration, Instant},
};

pub const DEFAULT_MAX_FILES: usize = 800;
pub const DEFAULT_MAX_FILE_BYTES: u64 = 256 * 1024;
pub const DEFAULT_MAX_MAP_BYTES: usize = 12 * 1024;
pub const DEFAULT_BUILD_TIMEOUT_MS: u64 = 1500;
const PAGERANK_ITERATIONS: usize = 20;
const PAGERANK_DAMPING: f64 = 0.85;
const DEFAULT_MAX_CLUSTER_SIZE: usize = 12;

#[derive(Clone, Copy, Debug, PartialEq, Eq, PartialOrd, Ord, Hash)]
pub enum SymbolKind {
    TauriCommand,
    Function,
    Struct,
    Enum,
    Trait,
    Class,
    Interface,
    TypeAlias,
    Const,
    Table,
}

impl SymbolKind {
    pub fn label(self) -> &'static str {
        match self {
            Self::TauriCommand => "ipc_cmd",
            Self::Function => "fn",
            Self::Struct => "struct",
            Self::Enum => "enum",
            Self::Trait => "trait",
            Self::Class => "class",
            Self::Interface => "interface",
            Self::TypeAlias => "type",
            Self::Const => "const",
            Self::Table => "table",
        }
    }
}

#[derive(Clone, Debug, PartialEq, Eq)]
pub struct SymbolDef {
    pub name: String,
    pub kind: SymbolKind,
    pub line: usize,
    pub signature: String,
}

#[derive(Clone, Copy, Debug, PartialEq, Eq, PartialOrd, Ord, Hash)]
pub enum EdgeKind {
    IpcInvoke,
    ImportAndCall,
    Import,
    SymbolRef,
}

impl EdgeKind {
    pub fn label(self) -> &'static str {
        match self {
            Self::IpcInvoke => "ipc",
            Self::ImportAndCall => "import+call",
            Self::Import => "import",
            Self::SymbolRef => "ref",
        }
    }
}

#[derive(Clone, Debug, PartialEq)]
pub struct RepoEdge {
    pub from: String,
    pub to: String,
    pub weight: f64,
    pub kind: EdgeKind,
    pub symbols: Vec<String>,
}

#[derive(Clone, Debug)]
pub struct FileNode {
    pub path: String,
    pub language: &'static str,
    pub definitions: Vec<SymbolDef>,
    pub ipc_invokes: Vec<String>,
    pub pagerank_score: f64,
    pub cluster_id: usize,
    pub in_degree: usize,
    pub out_degree: usize,
}

#[derive(Clone, Debug)]
pub struct RepoMap {
    /// 按 `pagerank_score` 降序（同分按 `path` 升序）排列的文件节点。
    pub files: Vec<FileNode>,
    pub edges: Vec<RepoEdge>,
    pub clusters: Vec<Vec<String>>,
    pub truncated: bool,
    pub scanned_files: usize,
}

#[derive(Clone, Debug)]
pub struct BuildOptions {
    pub max_files: usize,
    pub max_file_bytes: u64,
    pub max_cluster_size: usize,
    pub timeout: Duration,
}

impl Default for BuildOptions {
    fn default() -> Self {
        Self {
            max_files: DEFAULT_MAX_FILES,
            max_file_bytes: DEFAULT_MAX_FILE_BYTES,
            max_cluster_size: DEFAULT_MAX_CLUSTER_SIZE,
            timeout: Duration::from_millis(DEFAULT_BUILD_TIMEOUT_MS),
        }
    }
}

struct Matchers {
    rs_tauri_attr: Regex,
    rs_fn: Regex,
    rs_type: Regex,
    rs_use: Regex,
    ts_fn: Regex,
    ts_class_iface: Regex,
    ts_type_const: Regex,
    ts_import: Regex,
    ipc_invoke: Regex,
    py_def: Regex,
    py_import: Regex,
    jvm_cs_type: Regex,
    jvm_cs_method: Regex,
    go_def: Regex,
    go_import: Regex,
    sql_table: Regex,
    ident: Regex,
}

fn matchers() -> &'static Matchers {
    static MATCHERS: OnceLock<Matchers> = OnceLock::new();
    MATCHERS.get_or_init(|| Matchers {
        rs_tauri_attr: Regex::new(r"#\[\s*(?:tauri::)?command\b").unwrap(),
        rs_fn: Regex::new(
            r"^\s*(pub(?:\([^)]*\))?\s+)?(?:async\s+)?(?:unsafe\s+)?(?:const\s+)?fn\s+([A-Za-z_]\w*)",
        )
        .unwrap(),
        rs_type: Regex::new(
            r"^\s*pub(?:\([^)]*\))?\s+(struct|enum|trait|type|const|static)\s+([A-Za-z_]\w*)",
        )
        .unwrap(),
        rs_use: Regex::new(r"^\s*(?:pub\s+)?use\s+([^;]+);").unwrap(),
        ts_fn: Regex::new(
            r"^\s*export\s+(?:default\s+)?(?:async\s+)?function\s+([A-Za-z_$][\w$]*)",
        )
        .unwrap(),
        ts_class_iface: Regex::new(
            r"^\s*export\s+(?:default\s+)?(?:abstract\s+)?(class|interface|enum)\s+([A-Za-z_$][\w$]*)",
        )
        .unwrap(),
        ts_type_const: Regex::new(
            r"^\s*export\s+(type|const|let)\s+([A-Za-z_$][\w$]*)",
        )
        .unwrap(),
        ts_import: Regex::new(
            r#"(?:from\s+|import\s*\(\s*|import\s+)["']([^"']+)["']"#,
        )
        .unwrap(),
        ipc_invoke: Regex::new(
            r#"\binvoke\s*(?:<[^>]{1,120}>)?\s*\(\s*["'`]([A-Za-z_]\w*)["'`]"#,
        )
        .unwrap(),
        py_def: Regex::new(r"^\s*(?:async\s+)?(def|class)\s+([A-Za-z_]\w*)").unwrap(),
        py_import: Regex::new(r"^\s*(?:from\s+([A-Za-z0-9_.]+)\s+import|import\s+([A-Za-z0-9_.]+))")
            .unwrap(),
        jvm_cs_type: Regex::new(
            r"^\s*(?:public|internal|protected|abstract|final|sealed|data|open|\s)*\b(class|interface|enum|record|object)\s+([A-Za-z_]\w*)",
        )
        .unwrap(),
        jvm_cs_method: Regex::new(
            r"^\s*(?:(?:public|internal|protected|static|async|virtual|override|suspend)\s+)+(?:fun\s+([A-Za-z_]\w*)|[A-Za-z0-9_<>,?\[\]]+\s+([A-Za-z_]\w*)\s*\()",
        )
        .unwrap(),
        go_def: Regex::new(
            r"^\s*(?:func\s+(?:\([^)]*\)\s*)?([A-Za-z_]\w*)|type\s+([A-Za-z_]\w*)\s+(struct|interface))",
        )
        .unwrap(),
        go_import: Regex::new(r#"^\s*(?:import\s+)?["']([^"']+)["']"#).unwrap(),
        sql_table: Regex::new(
            r#"(?i)\bCREATE\s+TABLE(?:\s+IF\s+NOT\s+EXISTS)?\s+[`"'\[]?([A-Za-z_]\w*)"#,
        )
        .unwrap(),
        ident: Regex::new(r"\b[A-Za-z_][A-Za-z0-9_]{2,63}\b").unwrap(),
    })
}

fn is_noise_token(token: &str) -> bool {
    if token.len() < 3 {
        return true;
    }
    static STOPWORDS: OnceLock<HashSet<&'static str>> = OnceLock::new();
    let set = STOPWORDS.get_or_init(|| {
        [
            // Rust
            "fn",
            "pub",
            "mod",
            "use",
            "let",
            "mut",
            "const",
            "static",
            "struct",
            "enum",
            "trait",
            "impl",
            "for",
            "in",
            "if",
            "else",
            "match",
            "while",
            "loop",
            "break",
            "continue",
            "return",
            "async",
            "await",
            "move",
            "ref",
            "where",
            "type",
            "crate",
            "super",
            "self",
            "Self",
            "true",
            "false",
            "Some",
            "None",
            "Ok",
            "Err",
            "Result",
            "Option",
            "String",
            "Vec",
            "Box",
            "Arc",
            "Mutex",
            "HashMap",
            "HashSet",
            "BTreeMap",
            "BTreeSet",
            "Path",
            "PathBuf",
            "Value",
            "Default",
            "Clone",
            "Copy",
            "Debug",
            "Serialize",
            "Deserialize",
            "into",
            "from",
            "clone",
            "unwrap",
            "expect",
            "map",
            "and_then",
            "unwrap_or",
            "is_some",
            "is_none",
            "as_str",
            "as_ref",
            "to_string",
            "to_owned",
            "format",
            "vec",
            "json",
            "params",
            // TS / JS / React / Vue
            "export",
            "import",
            "default",
            "function",
            "class",
            "interface",
            "extends",
            "implements",
            "var",
            "void",
            "null",
            "undefined",
            "boolean",
            "number",
            "string",
            "object",
            "any",
            "unknown",
            "never",
            "readonly",
            "private",
            "protected",
            "public",
            "new",
            "this",
            "try",
            "catch",
            "finally",
            "throw",
            "typeof",
            "instanceof",
            "keyof",
            "Promise",
            "Array",
            "Record",
            "Partial",
            "useState",
            "useEffect",
            "useMemo",
            "useCallback",
            "useRef",
            "useContext",
            "React",
            "props",
            "state",
            "window",
            "document",
            "console",
            "invoke",
            // Python / Go / Java / C# / SQL
            "def",
            "elif",
            "except",
            "raise",
            "with",
            "pass",
            "lambda",
            "yield",
            "global",
            "nonlocal",
            "assert",
            "del",
            "not",
            "and",
            "or",
            "is",
            "cls",
            "func",
            "package",
            "defer",
            "chan",
            "go",
            "select",
            "case",
            "switch",
            "fallthrough",
            "range",
            "nil",
            "final",
            "abstract",
            "override",
            "virtual",
            "namespace",
            "using",
            "internal",
            "sealed",
            "suspend",
            "fun",
            "val",
            "create",
            "table",
            "exists",
            "primary",
            "key",
            "integer",
            "text",
            "real",
            "blob",
            "select",
            "insert",
            "update",
            "delete",
            "where",
            // Common generic identifiers
            "get",
            "set",
            "run",
            "add",
            "remove",
            "list",
            "item",
            "items",
            "data",
            "info",
            "name",
            "path",
            "file",
            "files",
            "root",
            "node",
            "nodes",
            "error",
            "errors",
            "result",
            "value",
            "values",
            "config",
            "status",
            "title",
            "kind",
            "mode",
            "test",
            "tests",
            "index",
            "main",
            "init",
            "open",
            "close",
            "read",
            "write",
            "check",
        ]
        .into_iter()
        .collect()
    });
    set.contains(token)
}

const EXCLUDED_DIRS: &[&str] = &[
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
    "docs",
    "secrets",
    "credentials",
    ".ssh",
    ".git-credentials",
    "screenshots",
    "fixtures",
    "fixture",
];

fn detect_language(path: &str) -> Option<&'static str> {
    let name = path.rsplit('/').next().unwrap_or(path);
    let lower = name.to_ascii_lowercase();
    if lower.ends_with(".min.js") || lower.ends_with(".d.ts") || lower.ends_with(".map") {
        return None;
    }
    let ext = lower.rsplit_once('.')?.1;
    match ext {
        "rs" => Some("rust"),
        "ts" | "tsx" | "js" | "jsx" | "mjs" | "cjs" | "vue" | "svelte" => Some("ts"),
        "py" => Some("python"),
        "java" | "kt" | "kts" | "cs" => Some("jvm_cs"),
        "go" => Some("go"),
        "sql" => Some("sql"),
        _ => None,
    }
}

fn is_sensitive_or_excluded_file(path: &Path) -> bool {
    let name = path
        .file_name()
        .and_then(|v| v.to_str())
        .unwrap_or("")
        .to_ascii_lowercase();
    if name.starts_with(".env")
        || matches!(
            name.as_str(),
            "secrets.json"
                | "credentials"
                | "credentials.json"
                | "id_rsa"
                | "id_ed25519"
                | ".npmrc"
                | ".pypirc"
                | "package-lock.json"
                | "pnpm-lock.yaml"
                | "yarn.lock"
                | "cargo.lock"
        )
    {
        return true;
    }
    detect_language(&name).is_none()
}

fn is_low_priority_or_test_path(path: &str) -> bool {
    let lower = path.to_ascii_lowercase();
    let name = lower.rsplit('/').next().unwrap_or(lower.as_str());
    lower.starts_with("tests/")
        || lower.starts_with("test/")
        || lower.starts_with("__tests__/")
        || lower.starts_with("scripts/")
        || lower.starts_with("examples/")
        || lower.starts_with("benches/")
        || lower.contains("/__tests__/")
        || lower.contains("/tests/")
        || lower.contains("/smoke/")
        || name.contains(".test.")
        || name.contains(".spec.")
        || name.starts_with("test_")
        || name.ends_with("_test.rs")
        || name.ends_with("_tests.rs")
        || name.ends_with("_test.go")
        || name.ends_with("_test.py")
}

fn discovery_priority(relative: &str) -> u8 {
    if is_low_priority_or_test_path(relative) {
        return 3;
    }
    let lower = relative.to_ascii_lowercase();
    if lower.starts_with("src-tauri/src/") || lower.starts_with("src/") {
        0
    } else if lower.starts_with("app/")
        || lower.starts_with("packages/")
        || lower.starts_with("server/")
        || lower.starts_with("crates/")
        || lower.starts_with("cmd/")
        || lower.starts_with("internal/")
        || lower.starts_with("pkg/")
    {
        1
    } else {
        2
    }
}

#[derive(Default)]
struct ExtractedFile {
    path: String,
    language: &'static str,
    definitions: Vec<SymbolDef>,
    import_specs: Vec<String>,
    ipc_invokes: Vec<String>,
    tokens: HashSet<String>,
}

fn compact_signature(line: &str, max_chars: usize) -> String {
    let trimmed = line.trim();
    let head = trimmed
        .split('{')
        .next()
        .unwrap_or(trimmed)
        .trim_end_matches(|c: char| c.is_whitespace() || c == ';');
    let collapsed = head.split_whitespace().collect::<Vec<_>>().join(" ");
    if collapsed.chars().count() <= max_chars {
        collapsed
    } else {
        let mut s: String = collapsed
            .chars()
            .take(max_chars.saturating_sub(1))
            .collect();
        s.push('…');
        s
    }
}

fn push_def(
    defs: &mut Vec<SymbolDef>,
    seen: &mut HashSet<(String, SymbolKind)>,
    name: &str,
    kind: SymbolKind,
    line: usize,
    raw_line: &str,
) {
    if name.len() < 2 || !seen.insert((name.to_owned(), kind)) {
        return;
    }
    defs.push(SymbolDef {
        name: name.to_owned(),
        kind,
        line,
        signature: compact_signature(raw_line, 92),
    });
}

fn extract_file(path: &str, language: &'static str, content: &str) -> ExtractedFile {
    let m = matchers();
    let mut definitions = Vec::new();
    let mut seen_defs = HashSet::new();
    let mut import_specs = Vec::new();
    let mut ipc_invokes_set = BTreeSet::new();
    let mut tokens = HashSet::new();

    let mut pending_tauri_cmd = false;
    let mut in_rust_test_mod = false;

    for (idx, line) in content.lines().enumerate() {
        let line_no = idx + 1;
        let trimmed = line.trim();
        if trimmed.is_empty()
            || trimmed.starts_with("//")
            || trimmed.starts_with('#') && language == "python"
            || trimmed.starts_with("--") && language == "sql"
        {
            continue;
        }

        match language {
            "rust" => {
                if trimmed.starts_with("#[cfg(test)]") {
                    in_rust_test_mod = true;
                }
                if m.rs_tauri_attr.is_match(trimmed) {
                    pending_tauri_cmd = true;
                }
                if let Some(cap) = m.rs_fn.captures(line) {
                    let is_pub = cap.get(1).is_some();
                    let fn_name = &cap[2];
                    if pending_tauri_cmd {
                        push_def(
                            &mut definitions,
                            &mut seen_defs,
                            fn_name,
                            SymbolKind::TauriCommand,
                            line_no,
                            line,
                        );
                        pending_tauri_cmd = false;
                    } else if is_pub && !in_rust_test_mod {
                        push_def(
                            &mut definitions,
                            &mut seen_defs,
                            fn_name,
                            SymbolKind::Function,
                            line_no,
                            line,
                        );
                    }
                } else if !trimmed.starts_with("#[") {
                    pending_tauri_cmd = false;
                }
                if !in_rust_test_mod {
                    if let Some(cap) = m.rs_type.captures(line) {
                        let kind = match &cap[1] {
                            "struct" => SymbolKind::Struct,
                            "enum" => SymbolKind::Enum,
                            "trait" => SymbolKind::Trait,
                            "type" => SymbolKind::TypeAlias,
                            _ => SymbolKind::Const,
                        };
                        push_def(
                            &mut definitions,
                            &mut seen_defs,
                            &cap[2],
                            kind,
                            line_no,
                            line,
                        );
                    }
                }
                if let Some(cap) = m.rs_use.captures(line) {
                    import_specs.push(cap[1].trim().to_owned());
                }
                for cap in m.sql_table.captures_iter(line) {
                    push_def(
                        &mut definitions,
                        &mut seen_defs,
                        &cap[1],
                        SymbolKind::Table,
                        line_no,
                        line,
                    );
                }
            }
            "ts" => {
                if let Some(cap) = m.ts_fn.captures(line) {
                    push_def(
                        &mut definitions,
                        &mut seen_defs,
                        &cap[1],
                        SymbolKind::Function,
                        line_no,
                        line,
                    );
                } else if let Some(cap) = m.ts_class_iface.captures(line) {
                    let kind = match &cap[1] {
                        "class" => SymbolKind::Class,
                        "interface" => SymbolKind::Interface,
                        _ => SymbolKind::Enum,
                    };
                    push_def(
                        &mut definitions,
                        &mut seen_defs,
                        &cap[2],
                        kind,
                        line_no,
                        line,
                    );
                } else if let Some(cap) = m.ts_type_const.captures(line) {
                    let kind = if &cap[1] == "type" {
                        SymbolKind::TypeAlias
                    } else {
                        SymbolKind::Const
                    };
                    push_def(
                        &mut definitions,
                        &mut seen_defs,
                        &cap[2],
                        kind,
                        line_no,
                        line,
                    );
                }
                for cap in m.ts_import.captures_iter(line) {
                    import_specs.push(cap[1].to_owned());
                }
                for cap in m.ipc_invoke.captures_iter(line) {
                    ipc_invokes_set.insert(cap[1].to_owned());
                }
            }
            "python" => {
                if let Some(cap) = m.py_def.captures(line) {
                    let name = &cap[2];
                    if !name.starts_with('_') || name == "__init__" {
                        let kind = if &cap[1] == "class" {
                            SymbolKind::Class
                        } else {
                            SymbolKind::Function
                        };
                        if name != "__init__" {
                            push_def(&mut definitions, &mut seen_defs, name, kind, line_no, line);
                        }
                    }
                }
                if let Some(cap) = m.py_import.captures(line) {
                    if let Some(spec) = cap.get(1).or_else(|| cap.get(2)) {
                        import_specs.push(spec.as_str().to_owned());
                    }
                }
            }
            "jvm_cs" => {
                if let Some(cap) = m.jvm_cs_type.captures(line) {
                    let kind = match &cap[1] {
                        "interface" => SymbolKind::Interface,
                        "enum" => SymbolKind::Enum,
                        _ => SymbolKind::Class,
                    };
                    push_def(
                        &mut definitions,
                        &mut seen_defs,
                        &cap[2],
                        kind,
                        line_no,
                        line,
                    );
                } else if let Some(cap) = m.jvm_cs_method.captures(line) {
                    if let Some(name) = cap.get(1).or_else(|| cap.get(2)) {
                        push_def(
                            &mut definitions,
                            &mut seen_defs,
                            name.as_str(),
                            SymbolKind::Function,
                            line_no,
                            line,
                        );
                    }
                }
            }
            "go" => {
                if let Some(cap) = m.go_def.captures(line) {
                    if let Some(fn_name) = cap.get(1) {
                        if fn_name
                            .as_str()
                            .chars()
                            .next()
                            .is_some_and(|c| c.is_ascii_uppercase())
                        {
                            push_def(
                                &mut definitions,
                                &mut seen_defs,
                                fn_name.as_str(),
                                SymbolKind::Function,
                                line_no,
                                line,
                            );
                        }
                    } else if let (Some(type_name), Some(kind_str)) = (cap.get(2), cap.get(3)) {
                        let kind = if kind_str.as_str() == "interface" {
                            SymbolKind::Interface
                        } else {
                            SymbolKind::Struct
                        };
                        push_def(
                            &mut definitions,
                            &mut seen_defs,
                            type_name.as_str(),
                            kind,
                            line_no,
                            line,
                        );
                    }
                }
                if let Some(cap) = m.go_import.captures(line) {
                    import_specs.push(cap[1].to_owned());
                }
            }
            "sql" => {
                for cap in m.sql_table.captures_iter(line) {
                    push_def(
                        &mut definitions,
                        &mut seen_defs,
                        &cap[1],
                        SymbolKind::Table,
                        line_no,
                        line,
                    );
                }
            }
            _ => {}
        }

        for mat in m.ident.find_iter(line) {
            let tok = mat.as_str();
            if !is_noise_token(tok) {
                tokens.insert(tok.to_owned());
            }
        }
    }

    ExtractedFile {
        path: path.to_owned(),
        language,
        definitions,
        import_specs,
        ipc_invokes: ipc_invokes_set.into_iter().collect(),
        tokens,
    }
}

fn normalize_posix_path(base_dir: &str, rel: &str) -> String {
    let mut stack: Vec<&str> = if base_dir.is_empty() {
        Vec::new()
    } else {
        base_dir.split('/').filter(|s| !s.is_empty()).collect()
    };
    for part in rel.split('/') {
        match part {
            "" | "." => {}
            ".." => {
                stack.pop();
            }
            other => stack.push(other),
        }
    }
    stack.join("/")
}

fn resolve_import_targets(
    from_path: &str,
    language: &str,
    spec: &str,
    known_paths: &HashSet<String>,
    stem_index: &HashMap<String, Vec<String>>,
) -> Vec<String> {
    let mut targets = Vec::new();
    let parent_dir = from_path.rsplit_once('/').map_or("", |(dir, _)| dir);

    if language == "ts" {
        let candidate_base = if spec.starts_with("./") || spec.starts_with("../") {
            Some(normalize_posix_path(parent_dir, spec))
        } else if let Some(rest) = spec.strip_prefix("@/") {
            Some(format!("src/{rest}"))
        } else if let Some(rest) = spec.strip_prefix("~/") {
            Some(format!("src/{rest}"))
        } else {
            None
        };
        if let Some(base) = candidate_base {
            for cand in [
                base.clone(),
                format!("{base}.ts"),
                format!("{base}.tsx"),
                format!("{base}.js"),
                format!("{base}.jsx"),
                format!("{base}.vue"),
                format!("{base}/index.ts"),
                format!("{base}/index.tsx"),
                format!("{base}/index.js"),
            ] {
                if cand != from_path && known_paths.contains(&cand) {
                    targets.push(cand);
                }
            }
        }
    } else if language == "rust" {
        let rust_root = if from_path.starts_with("src-tauri/src/") {
            "src-tauri/src"
        } else if from_path.starts_with("src/") {
            "src"
        } else {
            ""
        };
        let cleaned = spec.replace(['{', '}', ' '], "");
        for branch in cleaned.split(',') {
            let segs: Vec<&str> = branch
                .split("::")
                .filter(|s| !s.is_empty() && *s != "*" && *s != "self")
                .collect();
            if segs.is_empty() {
                continue;
            }
            let mut bases = Vec::new();
            if segs[0] == "crate" && !rust_root.is_empty() {
                for depth in 1..=segs.len().min(4) {
                    bases.push(format!("{rust_root}/{}", segs[1..depth].join("/")));
                }
            } else if segs[0] == "super" {
                let mut cur_dir = parent_dir;
                // In Rust, `super::` inside `foo.rs` (not `mod.rs`) already refers to `parent_dir` or its parent depending on module nesting; check both safely.
                bases.push(normalize_posix_path(
                    cur_dir,
                    segs.get(1).copied().unwrap_or(""),
                ));
                if let Some((up, _)) = cur_dir.rsplit_once('/') {
                    cur_dir = up;
                    bases.push(normalize_posix_path(
                        cur_dir,
                        segs.get(1).copied().unwrap_or(""),
                    ));
                }
            } else {
                for seg in segs.iter().take(2) {
                    if seg.chars().all(|c| c.is_ascii_lowercase() || c == '_') && seg.len() >= 3 {
                        if let Some(matches) = stem_index.get(*seg) {
                            if matches.len() <= 3 {
                                for m in matches {
                                    if m != from_path {
                                        targets.push(m.clone());
                                    }
                                }
                            }
                        }
                    }
                }
            }
            for base in bases {
                if base.is_empty() {
                    continue;
                }
                for cand in [format!("{base}.rs"), format!("{base}/mod.rs")] {
                    if cand != from_path && known_paths.contains(&cand) {
                        targets.push(cand);
                    }
                }
            }
        }
    } else if language == "python" {
        let rel = spec.trim_start_matches('.').replace('.', "/");
        if !rel.is_empty() {
            for cand in [
                format!("{rel}.py"),
                format!("{rel}/__init__.py"),
                normalize_posix_path(parent_dir, &format!("{rel}.py")),
            ] {
                if cand != from_path && known_paths.contains(&cand) {
                    targets.push(cand);
                }
            }
        }
    }

    targets.sort();
    targets.dedup();
    targets
}

/// 从内存 `(相对路径, UTF-8 源码)` 集合构建确定性 `RepoMap`。
pub fn build_from_entries(entries: &[(String, String)]) -> RepoMap {
    build_from_entries_with_cluster_cap(entries, DEFAULT_MAX_CLUSTER_SIZE, false)
}

fn build_from_entries_with_cluster_cap(
    entries: &[(String, String)],
    max_cluster_size: usize,
    truncated: bool,
) -> RepoMap {
    let mut sorted_entries: Vec<(String, &'static str, &str)> = entries
        .iter()
        .filter_map(|(path, content)| {
            let norm = path.replace('\\', "/");
            let lang = detect_language(&norm)?;
            Some((norm, lang, content.as_str()))
        })
        .collect();
    sorted_entries.sort_by(|a, b| a.0.cmp(&b.0));
    sorted_entries.dedup_by(|a, b| a.0 == b.0);

    let n = sorted_entries.len();
    if n == 0 {
        return RepoMap {
            files: Vec::new(),
            edges: Vec::new(),
            clusters: Vec::new(),
            truncated,
            scanned_files: 0,
        };
    }

    let extracted: Vec<ExtractedFile> = sorted_entries
        .iter()
        .map(|(path, lang, content)| extract_file(path, lang, content))
        .collect();

    let path_to_idx: HashMap<String, usize> = extracted
        .iter()
        .enumerate()
        .map(|(i, f)| (f.path.clone(), i))
        .collect();
    let known_paths: HashSet<String> = path_to_idx.keys().cloned().collect();

    let mut stem_index: HashMap<String, Vec<String>> = HashMap::new();
    for f in &extracted {
        let file_name = f.path.rsplit('/').next().unwrap_or(&f.path);
        let stem = if file_name == "mod.rs" || file_name.starts_with("index.") {
            f.path
                .rsplit('/')
                .nth(1)
                .unwrap_or(file_name)
                .to_ascii_lowercase()
        } else {
            file_name
                .rsplit_once('.')
                .map_or(file_name, |(s, _)| s)
                .to_ascii_lowercase()
        };
        stem_index.entry(stem).or_default().push(f.path.clone());
    }

    // 符号索引：symbol_name -> 定义该符号的文件下标列表
    let mut symbol_definers: HashMap<String, Vec<usize>> = HashMap::new();
    let mut tauri_commands: HashMap<String, Vec<usize>> = HashMap::new();
    let mut file_defined_names: Vec<HashSet<String>> = Vec::with_capacity(n);

    for (idx, f) in extracted.iter().enumerate() {
        let mut names = HashSet::new();
        for def in &f.definitions {
            names.insert(def.name.clone());
            symbol_definers
                .entry(def.name.clone())
                .or_default()
                .push(idx);
            if def.kind == SymbolKind::TauriCommand
                || (f.language == "rust"
                    && def.kind == SymbolKind::Function
                    && f.path.contains("commands"))
            {
                tauri_commands
                    .entry(def.name.clone())
                    .or_default()
                    .push(idx);
            }
        }
        file_defined_names.push(names);
    }

    // 构建有向边 (from_idx, to_idx) -> (weight, best_kind, symbols)
    let mut edge_acc: BTreeMap<(usize, usize), (f64, EdgeKind, BTreeSet<String>)> = BTreeMap::new();
    let mut record_edge =
        |from: usize, to: usize, weight: f64, kind: EdgeKind, sym: Option<&str>| {
            if from == to {
                return;
            }
            let entry = edge_acc
                .entry((from, to))
                .or_insert_with(|| (0.0, kind, BTreeSet::new()));
            entry.0 += weight;
            // EdgeKind 定义顺序：IpcInvoke < ImportAndCall < Import < SymbolRef（越小优先级越高）
            if kind < entry.1 {
                entry.1 = kind;
            }
            if let Some(s) = sym {
                if entry.2.len() < 8 {
                    entry.2.insert(s.to_owned());
                }
            }
        };

    for (from_idx, f) in extracted.iter().enumerate() {
        // 1) 跨前后端 Tauri IPC 桥接边：前端 invoke("cmd") -> 后端 #[tauri::command] fn cmd
        for cmd in &f.ipc_invokes {
            if let Some(targets) = tauri_commands.get(cmd).or_else(|| symbol_definers.get(cmd)) {
                for &to_idx in targets {
                    if extracted[to_idx].language == "rust" {
                        record_edge(from_idx, to_idx, 6.0, EdgeKind::IpcInvoke, Some(cmd));
                    }
                }
            }
        }

        // 2) 显式 Import / Use 边（若同时调用了目标文件导出符号则升级为 ImportAndCall）
        let mut imported_targets = BTreeSet::new();
        for spec in &f.import_specs {
            for target_path in
                resolve_import_targets(&f.path, f.language, spec, &known_paths, &stem_index)
            {
                if let Some(&to_idx) = path_to_idx.get(&target_path) {
                    imported_targets.insert(to_idx);
                }
            }
        }
        for &to_idx in &imported_targets {
            let mut matched_syms = Vec::new();
            for def in &extracted[to_idx].definitions {
                if f.tokens.contains(&def.name) {
                    matched_syms.push(def.name.as_str());
                }
            }
            if matched_syms.is_empty() {
                record_edge(from_idx, to_idx, 2.0, EdgeKind::Import, None);
            } else {
                let bonus = (matched_syms.len().min(4) as f64) * 0.75;
                for (k, sym) in matched_syms.into_iter().enumerate() {
                    record_edge(
                        from_idx,
                        to_idx,
                        if k == 0 { 3.5 + bonus } else { 0.0 },
                        EdgeKind::ImportAndCall,
                        Some(sym),
                    );
                }
            }
        }

        // 3) 跨文件高区分度符号引用边（IDF 过滤：仅当全局定义该符号的文件数 <= 5）
        for tok in &f.tokens {
            if file_defined_names[from_idx].contains(tok) {
                continue;
            }
            let Some(definers) = symbol_definers.get(tok) else {
                continue;
            };
            if definers.is_empty() || definers.len() > 5 {
                continue;
            }
            let idf_weight = 1.6 / (definers.len() as f64);
            for &to_idx in definers {
                if imported_targets.contains(&to_idx) {
                    continue;
                }
                record_edge(from_idx, to_idx, idf_weight, EdgeKind::SymbolRef, Some(tok));
            }
        }
    }

    // 统计出入度与出边权重和
    let mut out_weight_sum = vec![0.0f64; n];
    let mut out_adj: Vec<Vec<(usize, f64)>> = vec![Vec::new(); n];
    let mut in_degree = vec![0usize; n];
    let mut out_degree = vec![0usize; n];

    for (&(u, v), &(w, _, _)) in &edge_acc {
        out_weight_sum[u] += w;
        out_adj[u].push((v, w));
        out_degree[u] += 1;
        in_degree[v] += 1;
    }

    // 阻尼 PageRank（20 轮幂迭代，d = 0.85）
    let inv_n = 1.0 / (n as f64);
    let mut rank = vec![inv_n; n];
    let mut next_rank = vec![0.0f64; n];

    for _ in 0..PAGERANK_ITERATIONS {
        let dangling_mass: f64 = (0..n)
            .filter(|&u| out_weight_sum[u] <= f64::EPSILON)
            .map(|u| rank[u])
            .sum();
        let base = (1.0 - PAGERANK_DAMPING) * inv_n + PAGERANK_DAMPING * dangling_mass * inv_n;
        next_rank.fill(base);

        for u in 0..n {
            let total_w = out_weight_sum[u];
            if total_w > f64::EPSILON {
                let factor = PAGERANK_DAMPING * rank[u] / total_w;
                for &(v, w) in &out_adj[u] {
                    next_rank[v] += factor * w;
                }
            }
        }
        std::mem::swap(&mut rank, &mut next_rank);
    }

    // 对测试/边缘脚本文件自然降权，并归一化使总分 = 1.0
    for (i, f) in extracted.iter().enumerate() {
        if is_low_priority_or_test_path(&f.path) {
            rank[i] *= 0.42;
        }
    }
    let rank_sum: f64 = rank.iter().sum();
    if rank_sum > f64::EPSILON {
        for r in &mut rank {
            *r /= rank_sum;
        }
    }

    // 无向加权贪心凝聚聚类（Union-Find + 单簇容量上限）
    let cluster_cap = max_cluster_size.max(2);
    let mut undirected: BTreeMap<(usize, usize), f64> = BTreeMap::new();
    for (&(u, v), &(w, kind, _)) in &edge_acc {
        let pair = if u < v { (u, v) } else { (v, u) };
        // IPC 与 ImportAndCall 赋予更高内聚吸引力，确保 前端 ↔ API ↔ Rust Command ↔ DB 聚入同簇
        let affinity = match kind {
            EdgeKind::IpcInvoke => w * 1.6,
            EdgeKind::ImportAndCall => w * 1.3,
            _ => w,
        };
        *undirected.entry(pair).or_insert(0.0) += affinity;
    }

    let mut weighted_pairs: Vec<(usize, usize, f64)> = undirected
        .into_iter()
        .map(|((u, v), w)| (u, v, w))
        .collect();
    weighted_pairs.sort_by(|a, b| {
        b.2.total_cmp(&a.2)
            .then_with(|| a.0.cmp(&b.0))
            .then_with(|| a.1.cmp(&b.1))
    });

    let mut parent: Vec<usize> = (0..n).collect();
    let mut comp_size: Vec<usize> = vec![1; n];
    fn find_root(parent: &mut [usize], mut x: usize) -> usize {
        while parent[x] != x {
            parent[x] = parent[parent[x]];
            x = parent[x];
        }
        x
    }
    for (u, v, w) in weighted_pairs {
        if w < 1.0 {
            continue;
        }
        let ru = find_root(&mut parent, u);
        let rv = find_root(&mut parent, v);
        if ru != rv && comp_size[ru] + comp_size[rv] <= cluster_cap {
            let (keep, attach) = if ru < rv { (ru, rv) } else { (rv, ru) };
            parent[attach] = keep;
            comp_size[keep] += comp_size[attach];
        }
    }

    let mut raw_clusters: BTreeMap<usize, Vec<usize>> = BTreeMap::new();
    for i in 0..n {
        let r = find_root(&mut parent, i);
        raw_clusters.entry(r).or_default().push(i);
    }
    let mut ordered_clusters: Vec<(f64, Vec<usize>)> = raw_clusters
        .into_values()
        .map(|mut members| {
            members.sort_by(|&a, &b| {
                rank[b]
                    .total_cmp(&rank[a])
                    .then_with(|| extracted[a].path.cmp(&extracted[b].path))
            });
            let score: f64 = members.iter().map(|&idx| rank[idx]).sum();
            (score, members)
        })
        .collect();
    ordered_clusters.sort_by(|a, b| {
        b.0.total_cmp(&a.0)
            .then_with(|| extracted[a.1[0]].path.cmp(&extracted[b.1[0]].path))
    });

    let mut cluster_id_of = vec![0usize; n];
    let mut clusters = Vec::with_capacity(ordered_clusters.len());
    for (cid, (_, members)) in ordered_clusters.into_iter().enumerate() {
        let mut paths = Vec::with_capacity(members.len());
        for idx in members {
            cluster_id_of[idx] = cid;
            paths.push(extracted[idx].path.clone());
        }
        clusters.push(paths);
    }

    let mut files: Vec<FileNode> = extracted
        .iter()
        .enumerate()
        .map(|(i, f)| FileNode {
            path: f.path.clone(),
            language: f.language,
            definitions: f.definitions.clone(),
            ipc_invokes: f.ipc_invokes.clone(),
            pagerank_score: rank[i],
            cluster_id: cluster_id_of[i],
            in_degree: in_degree[i],
            out_degree: out_degree[i],
        })
        .collect();
    files.sort_by(|a, b| {
        b.pagerank_score
            .total_cmp(&a.pagerank_score)
            .then_with(|| a.path.cmp(&b.path))
    });

    let mut edges: Vec<RepoEdge> = edge_acc
        .into_iter()
        .map(|((u, v), (weight, kind, syms))| RepoEdge {
            from: extracted[u].path.clone(),
            to: extracted[v].path.clone(),
            weight,
            kind,
            symbols: syms.into_iter().collect(),
        })
        .collect();
    edges.sort_by(|a, b| {
        b.weight
            .total_cmp(&a.weight)
            .then_with(|| a.from.cmp(&b.from))
            .then_with(|| a.to.cmp(&b.to))
    });

    RepoMap {
        scanned_files: files.len(),
        files,
        edges,
        clusters,
        truncated,
    }
}

/// 在项目根目录快速扫描（排除敏感/构建目录，限制文件数、字节与超时预算）构建 `RepoMap`。
pub fn build_from_root(root: &Path, options: &BuildOptions) -> Result<RepoMap, String> {
    if !root.is_dir() {
        return Err("项目目录不存在，无法构建 RepoMap".into());
    }
    let started = Instant::now();
    let mut candidates: Vec<(String, PathBuf, u64)> = Vec::new();
    let mut truncated = false;

    for entry in walkdir::WalkDir::new(root)
        .max_depth(18)
        .follow_links(false)
        .into_iter()
        .filter_entry(|entry| {
            if entry.depth() == 0 {
                return true;
            }
            if entry.file_type().is_dir() {
                let lower = entry.file_name().to_string_lossy().to_ascii_lowercase();
                if lower.starts_with(".env")
                    || EXCLUDED_DIRS
                        .iter()
                        .any(|d| lower == *d || lower.starts_with(&format!("{d}-")))
                {
                    return false;
                }
            }
            true
        })
    {
        if started.elapsed() >= options.timeout {
            truncated = true;
            break;
        }
        let Ok(entry) = entry else {
            continue;
        };
        if !entry.file_type().is_file() {
            continue;
        }
        let Ok(rel) = entry.path().strip_prefix(root) else {
            continue;
        };
        if is_sensitive_or_excluded_file(rel) {
            continue;
        }
        let Ok(meta) = entry.metadata() else {
            continue;
        };
        if meta.len() == 0 {
            continue;
        }
        let rel_str = rel.to_string_lossy().replace('\\', "/");
        candidates.push((rel_str, entry.path().to_path_buf(), meta.len()));
        if candidates.len() >= options.max_files.saturating_mul(6).max(2000) {
            truncated = true;
            break;
        }
    }

    candidates.sort_by(|a, b| {
        discovery_priority(&a.0)
            .cmp(&discovery_priority(&b.0))
            .then_with(|| a.0.cmp(&b.0))
    });
    if candidates.len() > options.max_files {
        candidates.truncate(options.max_files);
        truncated = true;
    }

    let mut entries = Vec::with_capacity(candidates.len());
    for (rel, full_path, _len) in candidates {
        if started.elapsed() >= options.timeout {
            truncated = true;
            break;
        }
        let Ok(file) = std::fs::File::open(&full_path) else {
            continue;
        };
        let mut buf = Vec::new();
        if file
            .take(options.max_file_bytes)
            .read_to_end(&mut buf)
            .is_err()
        {
            continue;
        }
        if buf[..buf.len().min(4096)].contains(&0) {
            continue;
        }
        let content = String::from_utf8_lossy(&buf).into_owned();
        entries.push((rel, content));
    }

    Ok(build_from_entries_with_cluster_cap(
        &entries,
        options.max_cluster_size,
        truncated,
    ))
}

/// 辅助逆向批次同组或相邻切片按跨文件 IPC/引用内聚性进行确定性重排：
/// 在保持 `source_file_weight` 第一优先级或同权重层内，使具有强调用边的文件相邻排列，
/// 且绝对不增删任何路径分母。
pub(super) fn order_paths_by_cohesion<F>(
    rows: Vec<(String, u64)>,
    repo_map: &RepoMap,
    weight_tier: F,
) -> Vec<(String, u64)>
where
    F: Fn(&str) -> u8,
{
    if rows.len() <= 2 || repo_map.edges.is_empty() {
        return rows;
    }
    let present: HashSet<&str> = rows.iter().map(|(p, _)| p.as_str()).collect();
    let mut adj: HashMap<&str, BTreeMap<&str, f64>> = HashMap::new();
    for edge in &repo_map.edges {
        if present.contains(edge.from.as_str()) && present.contains(edge.to.as_str()) {
            *adj.entry(edge.from.as_str())
                .or_default()
                .entry(edge.to.as_str())
                .or_insert(0.0) += edge.weight;
            *adj.entry(edge.to.as_str())
                .or_default()
                .entry(edge.from.as_str())
                .or_insert(0.0) += edge.weight;
        }
    }
    if adj.is_empty() {
        return rows;
    }
    let pr_map: HashMap<&str, f64> = repo_map
        .files
        .iter()
        .map(|f| (f.path.as_str(), f.pagerank_score))
        .collect();

    // 先按原有的 (业务入口权重层, PageRank 降序, 路径字典序) 建立确定性种子序列
    let mut remaining = rows;
    remaining.sort_by(|left, right| {
        weight_tier(&left.0)
            .cmp(&weight_tier(&right.0))
            .then_with(|| {
                let pr_l = pr_map.get(left.0.as_str()).copied().unwrap_or(0.0);
                let pr_r = pr_map.get(right.0.as_str()).copied().unwrap_or(0.0);
                pr_r.total_cmp(&pr_l)
            })
            .then_with(|| left.0.cmp(&right.0))
    });

    // 贪心最近邻成链：从当前最高优先级种子出发，若存在强关联同组邻居（关联度 >= 2.0 且权重层不劣于 +1），紧随其后排列
    let mut ordered = Vec::with_capacity(remaining.len());
    while !remaining.is_empty() {
        let current = remaining.remove(0);
        let base_tier = weight_tier(&current.0);
        let mut cursor_path = current.0.clone();
        ordered.push(current);

        loop {
            let Some(neighbors) = adj.get(cursor_path.as_str()) else {
                break;
            };
            let best = remaining
                .iter()
                .enumerate()
                .filter_map(|(idx, (cand_path, _))| {
                    if weight_tier(cand_path) > base_tier.saturating_add(1) {
                        return None;
                    }
                    let score = neighbors.get(cand_path.as_str()).copied().unwrap_or(0.0);
                    (score >= 2.0).then_some((idx, score, cand_path.as_str()))
                })
                .max_by(|a, b| a.1.total_cmp(&b.1).then_with(|| b.2.cmp(a.2)));

            if let Some((next_idx, _, _)) = best {
                let next_item = remaining.remove(next_idx);
                cursor_path = next_item.0.clone();
                ordered.push(next_item);
            } else {
                break;
            }
        }
    }
    ordered
}

/// 按 PageRank 降序渲染有界字节预算（如 `12 KiB`）的 Markdown 架构骨架地图。
/// 严格保证 `output.len() <= max_bytes` 且保持完整行与 UTF-8 边界。
pub fn render_markdown_map(repo_map: &RepoMap, max_bytes: usize) -> String {
    if max_bytes == 0 {
        return String::new();
    }
    const TRUNCATION_NOTE: &str = "\n> …（已达 RepoMap 预算上限，低权重边缘文件已省略）\n";
    let mut out = String::with_capacity(max_bytes.min(16 * 1024));

    let try_push = |buf: &mut String, chunk: &str, reserve: usize| -> bool {
        if buf.len() + chunk.len() + reserve <= max_bytes {
            buf.push_str(chunk);
            true
        } else {
            false
        }
    };

    let ipc_edges: Vec<&RepoEdge> = repo_map
        .edges
        .iter()
        .filter(|e| e.kind == EdgeKind::IpcInvoke)
        .collect();

    let header = format!(
        "# RepoMap 架构符号骨架索引\n- 扫描源码文件：{} 个 | 高内聚业务簇：{} 个 | 跨端 IPC 桥接：{} 条{}\n",
        repo_map.scanned_files,
        repo_map.clusters.len(),
        ipc_edges.len(),
        if repo_map.truncated { "（大仓有界采样）" } else { "" }
    );
    if !try_push(&mut out, &header, 0) {
        let mut cut = max_bytes.min(header.len());
        while !header.is_char_boundary(cut) {
            cut -= 1;
        }
        return header[..cut].to_owned();
    }

    let reserve = if max_bytes > TRUNCATION_NOTE.len() + 128 {
        TRUNCATION_NOTE.len()
    } else {
        0
    };
    let mut budget_hit = false;

    // 1) 跨前后端 Tauri IPC 桥接摘要（最有价值的跨层调用链路）
    if !ipc_edges.is_empty() {
        let mut cmd_line_lookup: HashMap<(&str, &str), usize> = HashMap::new();
        for f in &repo_map.files {
            for d in &f.definitions {
                cmd_line_lookup.insert((f.path.as_str(), d.name.as_str()), d.line);
            }
        }
        if try_push(&mut out, "\n## 跨前后端 IPC 桥接链路\n", reserve) {
            for edge in ipc_edges.iter().take(28) {
                let cmds = edge
                    .symbols
                    .iter()
                    .map(|sym| {
                        if let Some(&ln) = cmd_line_lookup.get(&(edge.to.as_str(), sym.as_str())) {
                            format!("`{sym}`(L{ln})")
                        } else {
                            format!("`{sym}`")
                        }
                    })
                    .collect::<Vec<_>>()
                    .join(", ");
                let line = format!("- `{}` ──invoke({})──▶ `{}`\n", edge.from, cmds, edge.to);
                if !try_push(&mut out, &line, reserve) {
                    budget_hit = true;
                    break;
                }
            }
        } else {
            budget_hit = true;
        }
    }

    // 2) 高内聚业务簇速览（仅输出 >=2 个文件的多模块协同簇前 8 个）
    let multi_clusters: Vec<(usize, &Vec<String>)> = repo_map
        .clusters
        .iter()
        .enumerate()
        .filter(|(_, c)| c.len() >= 2)
        .take(8)
        .collect();
    if !budget_hit && !multi_clusters.is_empty() {
        if try_push(&mut out, "\n## 高内聚业务模块簇\n", reserve) {
            for (cid, members) in multi_clusters {
                let preview = members
                    .iter()
                    .take(5)
                    .map(|p| format!("`{p}`"))
                    .collect::<Vec<_>>()
                    .join(" ↔ ");
                let suffix = if members.len() > 5 {
                    format!(" 等 {} 个文件", members.len())
                } else {
                    String::new()
                };
                let line = format!("- **Cluster #{cid}**：{preview}{suffix}\n");
                if !try_push(&mut out, &line, reserve) {
                    budget_hit = true;
                    break;
                }
            }
        } else {
            budget_hit = true;
        }
    }

    // 预索引每个文件的主要下游调用目标
    let mut outgoing_by_file: HashMap<&str, Vec<&RepoEdge>> = HashMap::new();
    for edge in &repo_map.edges {
        outgoing_by_file
            .entry(edge.from.as_str())
            .or_default()
            .push(edge);
    }

    // 3) 按 PageRank 核心度降序输出文件关键符号骨架与调用边
    if !budget_hit {
        if !try_push(&mut out, "\n## 核心模块骨架（按 PageRank 降序）\n", reserve) {
            budget_hit = true;
        }
    }

    if !budget_hit {
        for file in &repo_map.files {
            let mut block = format!(
                "\n### `{}` (PR {:.4} | cluster #{} | in:{} out:{})\n",
                file.path, file.pagerank_score, file.cluster_id, file.in_degree, file.out_degree
            );
            for def in file.definitions.iter().take(10) {
                block.push_str(&format!(
                    "- L{}: [{}] `{}` — `{}`\n",
                    def.line,
                    def.kind.label(),
                    def.name,
                    def.signature
                ));
            }
            if file.definitions.len() > 10 {
                block.push_str(&format!(
                    "- … 另有 {} 项导出定义\n",
                    file.definitions.len() - 10
                ));
            }
            if let Some(outs) = outgoing_by_file.get(file.path.as_str()) {
                let deps = outs
                    .iter()
                    .take(4)
                    .map(|e| {
                        if e.symbols.is_empty() {
                            format!("`{}`({})", e.to, e.kind.label())
                        } else {
                            let syms = e
                                .symbols
                                .iter()
                                .take(2)
                                .cloned()
                                .collect::<Vec<_>>()
                                .join(",");
                            format!("`{}`({}:{})", e.to, e.kind.label(), syms)
                        }
                    })
                    .collect::<Vec<_>>()
                    .join(", ");
                if !deps.is_empty() {
                    block.push_str(&format!("- 依赖: {deps}\n"));
                }
            }
            if !try_push(&mut out, &block, reserve) {
                budget_hit = true;
                break;
            }
        }
    }

    if budget_hit && out.len() + TRUNCATION_NOTE.len() <= max_bytes {
        out.push_str(TRUNCATION_NOTE);
    }
    debug_assert!(out.len() <= max_bytes);
    out
}

#[cfg(test)]
mod tests {
    use super::*;

    fn sample_fullstack_entries() -> Vec<(String, String)> {
        vec![
            (
                "src/modules/orders/OrderPage.tsx".into(),
                [
                    "import { createOrder, fetchOrderList } from '../../api/orders';",
                    "export function OrderPage() {",
                    "  const submit = async () => {",
                    "    await createOrder('item-1');",
                    "    return fetchOrderList();",
                    "  };",
                    "  return submit;",
                    "}",
                ]
                .join("\n"),
            ),
            (
                "src/api/orders.ts".into(),
                [
                    "import { invoke } from '@tauri-apps/api/core';",
                    "export interface OrderDto { id: string; title: string; }",
                    "export const createOrder = (title: string) => invoke<OrderDto>('order_create', { title });",
                    "export async function fetchOrderList() {",
                    "  return invoke('order_list');",
                    "}",
                ]
                .join("\n"),
            ),
            (
                "src-tauri/src/commands/orders.rs".into(),
                [
                    "use crate::db::OrderRepo;",
                    "#[tauri::command]",
                    "pub async fn order_create(title: String) -> Result<String, String> {",
                    "    OrderRepo::insert_order(&title)",
                    "}",
                    "#[tauri::command]",
                    "pub fn order_list() -> Vec<String> {",
                    "    OrderRepo::list_all()",
                    "}",
                ]
                .join("\n"),
            ),
            (
                "src-tauri/src/db.rs".into(),
                [
                    "pub struct OrderRepo;",
                    "impl OrderRepo {",
                    "    pub fn insert_order(title: &str) -> Result<String, String> {",
                    "        let _sql = \"CREATE TABLE IF NOT EXISTS customer_orders (id TEXT PRIMARY KEY)\";",
                    "        Ok(title.to_owned())",
                    "    }",
                    "    pub fn list_all() -> Vec<String> { vec![] }",
                    "}",
                ]
                .join("\n"),
            ),
            (
                "scripts/orphan_helper.py".into(),
                [
                    "class LocalDebugHelper:",
                    "    pass",
                    "def run_isolated_smoke():",
                    "    return 42",
                ]
                .join("\n"),
            ),
            (
                "tests/order_page.test.ts".into(),
                [
                    "import { OrderPage } from '../src/modules/orders/OrderPage';",
                    "export function testOrderRender() { return OrderPage(); }",
                ]
                .join("\n"),
            ),
        ]
    }

    #[test]
    fn extracts_multilang_symbols_and_builds_cross_stack_tauri_ipc_edges() {
        let map = build_from_entries(&sample_fullstack_entries());
        assert_eq!(map.scanned_files, 6);

        let ipc_edges: Vec<&RepoEdge> = map
            .edges
            .iter()
            .filter(|e| e.kind == EdgeKind::IpcInvoke)
            .collect();
        assert_eq!(ipc_edges.len(), 1);
        assert_eq!(ipc_edges[0].from, "src/api/orders.ts");
        assert_eq!(ipc_edges[0].to, "src-tauri/src/commands/orders.rs");
        assert!(ipc_edges[0].symbols.contains(&"order_create".to_string()));
        assert!(ipc_edges[0].symbols.contains(&"order_list".to_string()));
        assert!(ipc_edges[0].weight >= 6.0);

        // 验证多语言定义提取（Rust #[tauri::command] / struct / SQL table / TS interface & const & fn / Python class）
        let backend_cmd = map
            .files
            .iter()
            .find(|f| f.path == "src-tauri/src/commands/orders.rs")
            .unwrap();
        assert!(backend_cmd
            .definitions
            .iter()
            .any(|d| d.name == "order_create"
                && d.kind == SymbolKind::TauriCommand
                && d.line == 3));
        assert!(backend_cmd
            .definitions
            .iter()
            .any(|d| d.name == "order_list" && d.kind == SymbolKind::TauriCommand && d.line == 7));

        let db_file = map
            .files
            .iter()
            .find(|f| f.path == "src-tauri/src/db.rs")
            .unwrap();
        assert!(db_file
            .definitions
            .iter()
            .any(|d| d.name == "OrderRepo" && d.kind == SymbolKind::Struct));
        assert!(db_file
            .definitions
            .iter()
            .any(|d| d.name == "customer_orders" && d.kind == SymbolKind::Table));
    }

    #[test]
    fn pagerank_promotes_core_backend_and_demotes_tests_deterministically() {
        let entries = sample_fullstack_entries();
        let map1 = build_from_entries(&entries);
        let mut reversed = entries.clone();
        reversed.reverse();
        let map2 = build_from_entries(&reversed);

        // 输入顺序翻转后结果 100% 确定一致
        let order1: Vec<&str> = map1.files.iter().map(|f| f.path.as_str()).collect();
        let order2: Vec<&str> = map2.files.iter().map(|f| f.path.as_str()).collect();
        assert_eq!(order1, order2);

        let score_of = |path: &str| -> f64 {
            map1.files
                .iter()
                .find(|f| f.path == path)
                .unwrap()
                .pagerank_score
        };

        // 被调用链汇聚的核心服务与 DB 得分显著高于孤立脚本与测试文件
        assert!(score_of("src-tauri/src/db.rs") > score_of("scripts/orphan_helper.py"));
        assert!(
            score_of("src-tauri/src/commands/orders.rs") > score_of("tests/order_page.test.ts")
        );
        assert!(score_of("src/api/orders.ts") > score_of("scripts/orphan_helper.py"));

        let total_pr: f64 = map1.files.iter().map(|f| f.pagerank_score).sum();
        assert!((total_pr - 1.0).abs() < 1e-6);
    }

    #[test]
    fn clustering_groups_cohesive_fullstack_chain_and_caps_cluster_size() {
        let map = build_from_entries(&sample_fullstack_entries());
        let cluster_of = |path: &str| -> usize {
            map.files
                .iter()
                .find(|f| f.path == path)
                .unwrap()
                .cluster_id
        };

        // 前端页面 -> API 封装 -> Tauri Command -> DB 强关联业务链路归入同一内聚簇
        let c_page = cluster_of("src/modules/orders/OrderPage.tsx");
        let c_api = cluster_of("src/api/orders.ts");
        let c_cmd = cluster_of("src-tauri/src/commands/orders.rs");
        let c_db = cluster_of("src-tauri/src/db.rs");
        let c_orphan = cluster_of("scripts/orphan_helper.py");

        assert_eq!(c_page, c_api);
        assert_eq!(c_api, c_cmd);
        assert_eq!(c_cmd, c_db);
        assert_ne!(c_cmd, c_orphan);

        // 验证单簇大小上限约束
        let capped = build_from_entries_with_cluster_cap(&sample_fullstack_entries(), 2, false);
        assert!(capped.clusters.iter().all(|c| c.len() <= 2));
    }

    #[test]
    fn markdown_renderer_strictly_respects_byte_budget_and_utf8_boundaries() {
        let mut entries = sample_fullstack_entries();
        for i in 0..60 {
            entries.push((
                format!("src/modules/extra_{i:02}/中文模块_{i:02}.ts"),
                format!(
                    "export function handleBusinessAction{i:02}() {{ return invoke('order_create'); }}"
                ),
            ));
        }
        let map = build_from_entries(&entries);

        let full_12k = render_markdown_map(&map, DEFAULT_MAX_MAP_BYTES);
        assert!(full_12k.len() <= DEFAULT_MAX_MAP_BYTES);
        assert!(full_12k.contains("order_create"));
        assert!(full_12k.contains("src-tauri/src/commands/orders.rs"));

        for tight_budget in [64, 256, 512, 1024, 4096] {
            let rendered = render_markdown_map(&map, tight_budget);
            assert!(
                rendered.len() <= tight_budget,
                "budget {tight_budget} exceeded: {}",
                rendered.len()
            );
        }
    }

    #[test]
    fn build_from_root_excludes_secrets_and_orders_cohesive_paths_without_dropping_any() {
        let dir = std::env::temp_dir().join(format!("repomap-test-{}", uuid::Uuid::new_v4()));
        std::fs::create_dir_all(dir.join("src/api")).unwrap();
        std::fs::create_dir_all(dir.join("src-tauri/src/commands")).unwrap();
        std::fs::create_dir_all(dir.join("secrets")).unwrap();
        std::fs::create_dir_all(dir.join("node_modules/pkg")).unwrap();

        std::fs::write(
            dir.join("src/api/alpha.ts"),
            "export const callZeta = () => invoke('zeta_cmd');",
        )
        .unwrap();
        std::fs::write(
            dir.join("src/api/middle.ts"),
            "export const unrelated = () => 1;",
        )
        .unwrap();
        std::fs::write(
            dir.join("src-tauri/src/commands/zeta.rs"),
            "#[tauri::command]\npub fn zeta_cmd() {}",
        )
        .unwrap();
        std::fs::write(dir.join(".env"), "SECRET_KEY=do_not_read").unwrap();
        std::fs::write(dir.join("secrets/key.ts"), "export const secret = 1;").unwrap();
        std::fs::write(
            dir.join("node_modules/pkg/index.js"),
            "export function nm() {}",
        )
        .unwrap();

        let map = build_from_root(&dir, &BuildOptions::default()).unwrap();
        assert_eq!(map.scanned_files, 3);
        let rendered = render_markdown_map(&map, 4096);
        assert!(!rendered.contains("SECRET_KEY"));
        assert!(!rendered.contains("secrets/"));
        assert!(!rendered.contains("node_modules"));

        let input_rows = vec![
            ("src/api/alpha.ts".to_string(), 100),
            ("src/api/middle.ts".to_string(), 100),
            ("src-tauri/src/commands/zeta.rs".to_string(), 100),
        ];
        let ordered = order_paths_by_cohesion(input_rows, &map, |_| 1);
        assert_eq!(ordered.len(), 3);
        let pos_alpha = ordered
            .iter()
            .position(|(p, _)| p == "src/api/alpha.ts")
            .unwrap();
        let pos_zeta = ordered
            .iter()
            .position(|(p, _)| p == "src-tauri/src/commands/zeta.rs")
            .unwrap();
        assert_eq!(pos_alpha.abs_diff(pos_zeta), 1, "ordered: {ordered:?}");

        let _ = std::fs::remove_dir_all(dir);
    }
}
