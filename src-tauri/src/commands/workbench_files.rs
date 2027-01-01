//! CR-195 / STORY-249：AI 工作台侧栏文件管理的只读文件命令。
//!
//! 与编码区 `fs_*` 命令分开，专为侧栏提供有界目录列举与只读预览；不写文件、不改权限。
//! 安全边界：仅允许项目根目录内、现有读取权限允许的路径；拒绝 traversal、绝对路径与
//! 指向根目录外的符号链接；错误消息不包含绝对路径或文件内容。

use base64::{engine::general_purpose::STANDARD as B64, Engine as _};
use serde::Serialize;
use std::io::ErrorKind;
use std::path::{Path, PathBuf};

/// 单层目录最多返回的条目数（CR-195 Q4 推荐值，超出置 `truncated`）。
pub const WORKBENCH_DIR_LIMIT: usize = 200;
/// 侧栏只读预览的单文件字节上限（CR-195 Q4 推荐值，超过不加载正文）。
pub const WORKBENCH_PREVIEW_LIMIT: u64 = 2 * 1024 * 1024;

#[derive(Debug, Serialize, Clone, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub struct WorkbenchDirEntry {
    pub name: String,
    /// 相对项目根目录的 POSIX 风格路径；根目录下直接子项为文件名/目录名本身。
    pub path: String,
    pub is_dir: bool,
    pub size: Option<u64>,
}

#[derive(Debug, Serialize, Clone, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub struct WorkbenchDirListing {
    pub entries: Vec<WorkbenchDirEntry>,
    pub truncated: bool,
}

#[derive(Debug, Serialize, Clone, PartialEq, Eq)]
#[serde(tag = "kind", rename_all = "camelCase")]
pub enum WorkbenchPreview {
    Text {
        text: String,
        bytes: u64,
    },
    Image {
        #[serde(rename = "dataUrl")]
        data_url: String,
        mime: String,
        bytes: u64,
    },
    Empty {
        bytes: u64,
    },
    TooLarge {
        bytes: u64,
        limit: u64,
    },
    Unsupported {
        bytes: u64,
    },
}

#[derive(Clone, Copy)]
enum TargetKind {
    Directory,
    File,
}

fn io_message(kind: TargetKind, error: &std::io::Error) -> String {
    match (kind, error.kind()) {
        (TargetKind::Directory, ErrorKind::NotFound) => "目录不存在或已被移动（ENOENT）".into(),
        (TargetKind::File, ErrorKind::NotFound) => "文件不存在或已被移动（ENOENT）".into(),
        (TargetKind::Directory, ErrorKind::PermissionDenied) => {
            "没有读取该目录的权限（EACCES）".into()
        }
        (TargetKind::File, ErrorKind::PermissionDenied) => "没有读取该文件的权限（EACCES）".into(),
        (TargetKind::Directory, _) => "无法读取目录，请稍后重试".into(),
        (TargetKind::File, _) => "无法读取文件，请稍后重试".into(),
    }
}

/// 规范化调用方传入的相对路径：拒绝 `..`、绝对路径、盘符与 NUL；空段与 `.` 忽略。
fn normalize_relative(rel: &str) -> Result<String, String> {
    let normalized = rel.replace('\\', "/");
    if normalized.contains('\0') || normalized.starts_with('/') {
        return Err("路径越界：目标不在项目目录内".into());
    }
    let mut parts: Vec<&str> = Vec::new();
    for part in normalized.split('/') {
        if part.is_empty() || part == "." {
            continue;
        }
        if part == ".." || part.contains(':') {
            return Err("路径越界：目标不在项目目录内".into());
        }
        parts.push(part);
    }
    Ok(parts.join("/"))
}

fn canonical_root(root_uri: &str) -> Result<PathBuf, String> {
    if root_uri.trim().is_empty() {
        return Err("当前项目没有可浏览的本地目录".into());
    }
    let root = Path::new(root_uri);
    let canonical = std::fs::canonicalize(root).map_err(|error| match error.kind() {
        ErrorKind::NotFound => "项目根目录不存在或不可用（ENOENT）".to_string(),
        ErrorKind::PermissionDenied => "没有读取项目目录的权限（EACCES）".to_string(),
        _ => "项目根目录不可用".to_string(),
    })?;
    let meta =
        std::fs::metadata(&canonical).map_err(|error| io_message(TargetKind::Directory, &error))?;
    if !meta.is_dir() {
        return Err("项目根目录不存在或不可用（ENOENT）".into());
    }
    Ok(canonical)
}

/// 校验相对路径解析后的真实路径必须位于项目根目录内（canonicalize 可识别符号链接逃逸）。
fn resolve_under(
    root_canonical: &Path,
    rel_path: &str,
    kind: TargetKind,
) -> Result<(String, PathBuf), String> {
    let normalized = normalize_relative(rel_path)?;
    let candidate = if normalized.is_empty() {
        root_canonical.to_path_buf()
    } else {
        let mut path = root_canonical.to_path_buf();
        for part in normalized.split('/') {
            path.push(part);
        }
        path
    };
    let canonical = std::fs::canonicalize(&candidate).map_err(|error| io_message(kind, &error))?;
    if !canonical.starts_with(root_canonical) {
        return Err("路径越界：目标不在项目目录内".into());
    }
    Ok((normalized, canonical))
}

fn list_dir_sync(root_uri: &str, rel_path: &str) -> Result<WorkbenchDirListing, String> {
    let root_canonical = canonical_root(root_uri)?;
    let (rel_norm, dir) = resolve_under(&root_canonical, rel_path, TargetKind::Directory)?;
    let meta =
        std::fs::metadata(&dir).map_err(|error| io_message(TargetKind::Directory, &error))?;
    if !meta.is_dir() {
        return Err("目标不是目录".into());
    }
    let read =
        std::fs::read_dir(&dir).map_err(|error| io_message(TargetKind::Directory, &error))?;
    let mut entries: Vec<WorkbenchDirEntry> = Vec::new();
    for item in read {
        let Ok(entry) = item else { continue };
        let name = entry.file_name().to_string_lossy().to_string();
        if name.is_empty() {
            continue;
        }
        let path = entry.path();
        let Ok(meta) = std::fs::symlink_metadata(&path) else {
            continue;
        };
        // 符号链接不进入目录树，避免越界与环；隐藏条目与普通文件保持显示。
        if meta.file_type().is_symlink() {
            continue;
        }
        let is_dir = meta.is_dir();
        if !is_dir && !meta.is_file() {
            continue;
        }
        let child_rel = if rel_norm.is_empty() {
            name.clone()
        } else {
            format!("{}/{}", rel_norm, name)
        };
        entries.push(WorkbenchDirEntry {
            name,
            path: child_rel,
            is_dir,
            size: if is_dir { None } else { Some(meta.len()) },
        });
    }
    entries.sort_by(|a, b| {
        b.is_dir
            .cmp(&a.is_dir)
            .then_with(|| a.name.to_lowercase().cmp(&b.name.to_lowercase()))
            .then_with(|| a.name.cmp(&b.name))
    });
    let truncated = entries.len() > WORKBENCH_DIR_LIMIT;
    if truncated {
        entries.truncate(WORKBENCH_DIR_LIMIT);
    }
    Ok(WorkbenchDirListing { entries, truncated })
}

const TEXT_EXTENSIONS: &[&str] = &[
    "md",
    "markdown",
    "mdx",
    "txt",
    "text",
    "log",
    "rst",
    "adoc",
    "ts",
    "tsx",
    "mts",
    "cts",
    "js",
    "jsx",
    "mjs",
    "cjs",
    "json",
    "jsonc",
    "json5",
    "css",
    "scss",
    "sass",
    "less",
    "html",
    "htm",
    "xml",
    "svg",
    "vue",
    "svelte",
    "astro",
    "py",
    "pyi",
    "rb",
    "go",
    "rs",
    "java",
    "kt",
    "kts",
    "scala",
    "groovy",
    "gradle",
    "c",
    "h",
    "cc",
    "cpp",
    "cxx",
    "hpp",
    "hh",
    "cs",
    "fs",
    "php",
    "sh",
    "bash",
    "zsh",
    "fish",
    "ps1",
    "psm1",
    "bat",
    "cmd",
    "sql",
    "graphql",
    "gql",
    "proto",
    "yaml",
    "yml",
    "toml",
    "ini",
    "cfg",
    "conf",
    "properties",
    "env",
    "gitignore",
    "gitattributes",
    "dockerignore",
    "editorconfig",
    "lock",
    "csv",
    "tsv",
];

const TEXT_FILE_NAMES: &[&str] = &[
    "dockerfile",
    "makefile",
    "license",
    "licence",
    "notice",
    "authors",
    "readme",
    "changelog",
    "procfile",
    "gemfile",
    "rakefile",
    ".gitignore",
    ".gitattributes",
    ".editorconfig",
    ".npmrc",
    ".prettierrc",
    ".eslintrc",
    ".babelrc",
    ".env",
    ".env.example",
];

fn is_text_file(name: &str) -> bool {
    let lower = name.to_ascii_lowercase();
    if TEXT_FILE_NAMES.contains(&lower.as_str()) {
        return true;
    }
    match lower.rsplit_once('.') {
        Some((_, ext)) => TEXT_EXTENSIONS.contains(&ext),
        None => false,
    }
}

fn image_mime(name: &str) -> Option<&'static str> {
    let lower = name.to_ascii_lowercase();
    let ext = lower.rsplit_once('.').map(|(_, ext)| ext)?;
    match ext {
        "png" => Some("image/png"),
        "jpg" | "jpeg" => Some("image/jpeg"),
        "gif" => Some("image/gif"),
        "webp" => Some("image/webp"),
        "bmp" => Some("image/bmp"),
        _ => None,
    }
}

fn image_magic_matches(mime: &str, bytes: &[u8]) -> bool {
    match mime {
        "image/png" => bytes.starts_with(&[0x89, 0x50, 0x4E, 0x47, 0x0D, 0x0A, 0x1A, 0x0A]),
        "image/jpeg" => bytes.starts_with(&[0xFF, 0xD8, 0xFF]),
        "image/gif" => bytes.starts_with(b"GIF87a") || bytes.starts_with(b"GIF89a"),
        "image/webp" => bytes.len() >= 12 && &bytes[0..4] == b"RIFF" && &bytes[8..12] == b"WEBP",
        "image/bmp" => bytes.starts_with(b"BM"),
        _ => false,
    }
}

fn read_limited(file: &Path, expected_len: u64) -> Result<Vec<u8>, String> {
    if expected_len > WORKBENCH_PREVIEW_LIMIT {
        return Err("TOO_LARGE".into());
    }
    let bytes = std::fs::read(file).map_err(|error| io_message(TargetKind::File, &error))?;
    if bytes.len() as u64 > WORKBENCH_PREVIEW_LIMIT {
        return Err("TOO_LARGE".into());
    }
    Ok(bytes)
}

fn read_preview_sync(root_uri: &str, rel_path: &str) -> Result<WorkbenchPreview, String> {
    let root_canonical = canonical_root(root_uri)?;
    let (_, file) = resolve_under(&root_canonical, rel_path, TargetKind::File)?;
    let meta = std::fs::metadata(&file).map_err(|error| io_message(TargetKind::File, &error))?;
    if !meta.is_file() {
        return Err("目标不是文件".into());
    }
    let bytes_len = meta.len();
    if bytes_len == 0 {
        return Ok(WorkbenchPreview::Empty { bytes: 0 });
    }
    if bytes_len > WORKBENCH_PREVIEW_LIMIT {
        return Ok(WorkbenchPreview::TooLarge {
            bytes: bytes_len,
            limit: WORKBENCH_PREVIEW_LIMIT,
        });
    }
    let name = file
        .file_name()
        .and_then(|name| name.to_str())
        .unwrap_or("")
        .to_string();
    if let Some(mime) = image_mime(&name) {
        let bytes = match read_limited(&file, bytes_len) {
            Ok(bytes) => bytes,
            Err(code) if code == "TOO_LARGE" => {
                return Ok(WorkbenchPreview::TooLarge {
                    bytes: std::fs::metadata(&file)
                        .map(|m| m.len())
                        .unwrap_or(bytes_len),
                    limit: WORKBENCH_PREVIEW_LIMIT,
                });
            }
            Err(error) => return Err(error),
        };
        if !image_magic_matches(mime, &bytes) {
            return Err("文件内容与扩展名不匹配，无法预览（EINVAL）".into());
        }
        let encoded = B64.encode(&bytes);
        return Ok(WorkbenchPreview::Image {
            data_url: format!("data:{};base64,{}", mime, encoded),
            mime: mime.to_string(),
            bytes: bytes.len() as u64,
        });
    }
    if is_text_file(&name) {
        let bytes = match read_limited(&file, bytes_len) {
            Ok(bytes) => bytes,
            Err(code) if code == "TOO_LARGE" => {
                return Ok(WorkbenchPreview::TooLarge {
                    bytes: std::fs::metadata(&file)
                        .map(|m| m.len())
                        .unwrap_or(bytes_len),
                    limit: WORKBENCH_PREVIEW_LIMIT,
                });
            }
            Err(error) => return Err(error),
        };
        if bytes.contains(&0) {
            return Err("文件内容不是有效的文本，无法预览".into());
        }
        let read_len = bytes.len() as u64;
        let text =
            String::from_utf8(bytes).map_err(|_| "文件内容不是有效的文本，无法预览".to_string())?;
        return Ok(WorkbenchPreview::Text {
            text,
            bytes: read_len,
        });
    }
    Ok(WorkbenchPreview::Unsupported { bytes: bytes_len })
}

/// 列出项目内某一层的目录内容（只读、最多 200 条、跳过符号链接、返回相对路径）。
#[tauri::command]
pub async fn workbench_list_files(
    root_uri: String,
    rel_path: String,
) -> Result<WorkbenchDirListing, String> {
    tauri::async_runtime::spawn_blocking(move || list_dir_sync(&root_uri, &rel_path))
        .await
        .map_err(|error| error.to_string())?
}

/// 只读预览项目内单个文件：文本/位图图片/空文件/过大/不支持的类型；不做任何写入。
#[tauri::command]
pub async fn workbench_read_file(
    root_uri: String,
    path: String,
) -> Result<WorkbenchPreview, String> {
    tauri::async_runtime::spawn_blocking(move || read_preview_sync(&root_uri, &path))
        .await
        .map_err(|error| error.to_string())?
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::fs;

    struct TempRoot(PathBuf);
    impl TempRoot {
        fn new(tag: &str) -> Self {
            let dir = std::env::temp_dir().join(format!(
                "nestcraft-wbfiles-{}-{}",
                tag,
                uuid::Uuid::new_v4()
            ));
            fs::create_dir_all(&dir).unwrap();
            Self(dir)
        }
        fn root(&self) -> String {
            self.0.to_string_lossy().to_string()
        }
        fn write(&self, rel: &str, content: &[u8]) {
            let path = self.0.join(rel);
            if let Some(parent) = path.parent() {
                fs::create_dir_all(parent).unwrap();
            }
            fs::write(path, content).unwrap();
        }
        fn mkdir(&self, rel: &str) {
            fs::create_dir_all(self.0.join(rel)).unwrap();
        }
    }
    impl Drop for TempRoot {
        fn drop(&mut self) {
            let _ = fs::remove_dir_all(&self.0);
        }
    }

    #[test]
    fn lists_dirs_first_with_relative_paths() {
        let root = TempRoot::new("list");
        root.write("b.txt", b"b");
        root.write("a.txt", b"aa");
        root.write("src/main.ts", b"export {};");
        root.mkdir("docs");
        let listing = list_dir_sync(&root.root(), "").unwrap();
        let pairs: Vec<(String, bool)> = listing
            .entries
            .iter()
            .map(|e| (e.path.clone(), e.is_dir))
            .collect();
        assert_eq!(
            pairs,
            vec![
                ("docs".to_string(), true),
                ("src".to_string(), true),
                ("a.txt".to_string(), false),
                ("b.txt".to_string(), false)
            ]
        );
        assert!(listing.entries[2].size == Some(2));
        assert!(!listing.truncated);
        let nested = list_dir_sync(&root.root(), "src").unwrap();
        assert_eq!(nested.entries[0].path, "src/main.ts");
        assert!(nested.entries[0].size == Some(10));
    }

    #[test]
    fn truncates_at_200_entries() {
        let root = TempRoot::new("trunc");
        for index in 0..205 {
            root.write(&format!("f{:03}.txt", index), b"x");
        }
        let listing = list_dir_sync(&root.root(), "").unwrap();
        assert_eq!(listing.entries.len(), WORKBENCH_DIR_LIMIT);
        assert!(listing.truncated);
    }

    #[test]
    fn rejects_traversal_absolute_and_missing() {
        let root = TempRoot::new("safe");
        root.write("inside.txt", b"ok");
        for bad in [
            "..",
            "../secret.txt",
            "sub/../../secret.txt",
            "/etc/passwd",
            "C:/Windows/win.ini",
            "a\0b",
        ] {
            assert!(
                list_dir_sync(&root.root(), bad).is_err(),
                "list must reject {bad}"
            );
            assert!(
                read_preview_sync(&root.root(), bad).is_err(),
                "read must reject {bad}"
            );
        }
        let err = read_preview_sync(&root.root(), "missing.txt").unwrap_err();
        assert!(err.contains("ENOENT"), "err={err}");
        assert!(list_dir_sync(&root.root(), "missing-dir").is_err());
        assert!(read_preview_sync("", "inside.txt").is_err());
        assert!(read_preview_sync(&root.root(), "").is_err());
    }

    #[test]
    fn rejects_symlink_escape() {
        let root = TempRoot::new("link");
        let outside = TempRoot::new("outside");
        outside.write("secret.txt", b"secret");
        root.write("inside.txt", b"ok");
        let link = root.0.join("escape");
        #[cfg(windows)]
        let created = std::os::windows::fs::symlink_dir(&outside.0, &link).is_ok();
        #[cfg(unix)]
        let created = std::os::unix::fs::symlink(&outside.0, &link).is_ok();
        #[cfg(not(any(windows, unix)))]
        let created = false;
        if created {
            assert!(list_dir_sync(&root.root(), "")
                .unwrap()
                .entries
                .iter()
                .all(|e| e.name != "escape"));
            assert!(read_preview_sync(&root.root(), "escape/secret.txt").is_err());
            assert!(list_dir_sync(&root.root(), "escape").is_err());
        }
    }

    #[test]
    fn preview_cases_text_empty_unsupported_too_large_invalid() {
        let root = TempRoot::new("preview");
        root.write("note.md", "# 标题\n正文\n".as_bytes());
        root.write("empty.txt", b"");
        root.write("report.pdf", b"%PDF-1.7 demo");
        root.write("binary.txt", &[0xff, 0xfe, 0xfd, 0x80]);
        root.write("nul.txt", b"abc\0def");
        root.write(
            "big.txt",
            &vec![b'a'; (WORKBENCH_PREVIEW_LIMIT as usize) + 1],
        );
        match read_preview_sync(&root.root(), "note.md").unwrap() {
            WorkbenchPreview::Text { text, bytes } => {
                assert!(text.contains("标题"));
                assert_eq!(bytes, "# 标题\n正文\n".len() as u64);
            }
            other => panic!("unexpected {other:?}"),
        }
        assert_eq!(
            read_preview_sync(&root.root(), "empty.txt").unwrap(),
            WorkbenchPreview::Empty { bytes: 0 }
        );
        assert_eq!(
            read_preview_sync(&root.root(), "report.pdf").unwrap(),
            WorkbenchPreview::Unsupported { bytes: 13 }
        );
        assert!(read_preview_sync(&root.root(), "binary.txt")
            .unwrap_err()
            .contains("不是有效的文本"));
        assert!(read_preview_sync(&root.root(), "nul.txt")
            .unwrap_err()
            .contains("不是有效的文本"));
        match read_preview_sync(&root.root(), "big.txt").unwrap() {
            WorkbenchPreview::TooLarge { bytes, limit } => {
                assert_eq!(bytes, WORKBENCH_PREVIEW_LIMIT + 1);
                assert_eq!(limit, WORKBENCH_PREVIEW_LIMIT);
            }
            other => panic!("expected TooLarge, got {other:?}"),
        }
    }

    #[test]
    fn preview_image_checks_magic() {
        let root = TempRoot::new("image");
        let png = B64.decode("iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+jB1kAAAAASUVORK5CYII=").unwrap();
        root.write("ok.png", &png);
        root.write("fake.png", b"not a png");
        root.write(
            "vector.svg",
            b"<svg xmlns=\"http://www.w3.org/2000/svg\"></svg>",
        );
        match read_preview_sync(&root.root(), "ok.png").unwrap() {
            WorkbenchPreview::Image {
                data_url,
                mime,
                bytes,
            } => {
                assert_eq!(mime, "image/png");
                assert!(data_url.starts_with("data:image/png;base64,"));
                assert_eq!(bytes, png.len() as u64);
            }
            other => panic!("unexpected {other:?}"),
        }
        assert!(read_preview_sync(&root.root(), "fake.png")
            .unwrap_err()
            .contains("不匹配"));
        match read_preview_sync(&root.root(), "vector.svg").unwrap() {
            WorkbenchPreview::Text { text, .. } => assert!(text.starts_with("<svg")),
            other => panic!("svg should stay text source, got {other:?}"),
        }
    }
}
