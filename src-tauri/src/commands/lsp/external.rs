//! CR-160：LSP 外部依赖包源码与虚拟反编译文档的受控只读通道。
//! 安全铁律：
//! 1. 仅允许读取「当前项目活跃 LSP 刚签发返回过的规范化 URI」；
//! 2. 严禁写入（现有 fs_write_file 仍严格受 rootUri 限制）；
//! 3. 拒绝敏感目录（.ssh / .gnupg / 凭证目录等），拒绝 > 2MB 单文件。

use serde::Serialize;
use std::collections::{HashMap, HashSet};
use std::io::Read;
use std::path::{Path, PathBuf};
use std::sync::Mutex;

const MAX_READONLY_BYTES: u64 = 2 * 1024 * 1024;

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct ReadonlyDocPayload {
    pub uri: String,
    pub display_name: String,
    pub display_path: String,
    pub package_label: String,
    pub language_id: String,
    pub source_kind: String, // "external-file" | "jar-source" | "decompiled"
    pub content: String,
    pub read_only: bool,
}

#[derive(Default)]
pub struct ReadonlyAllowlist {
    by_root: Mutex<HashMap<String, HashSet<String>>>,
}

impl ReadonlyAllowlist {
    pub fn issue(&self, root_key: &str, uri: &str) {
        if let Ok(mut guard) = self.by_root.lock() {
            let set = guard.entry(root_key.to_string()).or_default();
            if set.len() > 2048 {
                set.clear();
            }
            set.insert(normalize_uri_key(uri));
        }
    }

    pub fn is_allowed(&self, root_key: &str, uri: &str) -> bool {
        self.by_root
            .lock()
            .ok()
            .and_then(|g| g.get(root_key).map(|s| s.contains(&normalize_uri_key(uri))))
            .unwrap_or(false)
    }

    pub fn clear_root(&self, root_key: &str) {
        if let Ok(mut guard) = self.by_root.lock() {
            guard.remove(root_key);
        }
    }
}

pub fn normalize_uri_key(uri: &str) -> String {
    let trimmed = uri.trim();
    if cfg!(windows) && trimmed.to_ascii_lowercase().starts_with("file:") {
        if let Some(p) = file_uri_to_path(trimmed) {
            return path_to_file_uri(&strip_windows_verbatim(&p)).to_ascii_lowercase();
        }
        trimmed.to_ascii_lowercase()
    } else {
        trimmed.to_string()
    }
}

/// 剥离 Windows `std::fs::canonicalize` 产生的 `\\?\` / `\\?\UNC\` 前缀，确保前后端路径一致。
pub fn strip_windows_verbatim(path: &Path) -> PathBuf {
    let raw = path.to_string_lossy();
    if let Some(rest) = raw.strip_prefix(r"\\?\UNC\") {
        return PathBuf::from(format!(r"\\{rest}"));
    }
    if let Some(rest) = raw.strip_prefix(r"\\?\") {
        return PathBuf::from(rest);
    }
    if let Some(rest) = raw.strip_prefix("//?/UNC/") {
        return PathBuf::from(format!(r"\\{}", rest.replace('/', "\\")));
    }
    if let Some(rest) = raw.strip_prefix("//?/") {
        return PathBuf::from(rest);
    }
    path.to_path_buf()
}

pub fn path_to_file_uri(path: &Path) -> String {
    let clean = strip_windows_verbatim(path);
    let raw = clean.to_string_lossy().replace('\\', "/");
    let stripped = raw.strip_prefix("//?/").unwrap_or(&raw);
    let encoded = percent_encode_path(stripped);
    if encoded.starts_with('/') {
        format!("file://{encoded}")
    } else {
        format!("file:///{encoded}")
    }
}

pub fn file_uri_to_path(uri: &str) -> Option<PathBuf> {
    // 兼容标准 file:///、file://localhost/ 以及 Java / Eclipse JDT.LS 单斜杠 file:/D:/...
    let rest = uri
        .strip_prefix("file://localhost/")
        .or_else(|| uri.strip_prefix("file:///"))
        .or_else(|| uri.strip_prefix("file://"))
        .or_else(|| uri.strip_prefix("file:/"))?;
    let decoded = percent_decode(rest);
    #[cfg(windows)]
    {
        // file:///C:/foo -> C:\foo ; file:///c%3A/foo -> C:\foo ; file:/d:/foo -> D:\foo
        let s = decoded.trim_start_matches('/');
        if s.len() >= 2 && s.as_bytes()[1] == b':' {
            let mut chars = s.chars();
            let drive = chars.next().unwrap().to_ascii_uppercase();
            let tail: String = chars.collect();
            return Some(strip_windows_verbatim(Path::new(&format!(
                "{drive}{}",
                tail.replace('/', "\\")
            ))));
        }
        Some(strip_windows_verbatim(Path::new(
            &decoded.replace('/', "\\"),
        )))
    }
    #[cfg(not(windows))]
    {
        if decoded.starts_with('/') {
            Some(PathBuf::from(decoded))
        } else {
            Some(PathBuf::from(format!("/{decoded}")))
        }
    }
}

fn percent_encode_path(s: &str) -> String {
    let mut out = String::with_capacity(s.len());
    for b in s.bytes() {
        match b {
            b'A'..=b'Z' | b'a'..=b'z' | b'0'..=b'9' | b'-' | b'_' | b'.' | b'~' | b'/' | b':' => {
                out.push(b as char);
            }
            _ => out.push_str(&format!("%{b:02X}")),
        }
    }
    out
}

fn percent_decode(s: &str) -> String {
    let bytes = s.as_bytes();
    let mut out = Vec::with_capacity(bytes.len());
    let mut i = 0;
    while i < bytes.len() {
        if bytes[i] == b'%' && i + 2 < bytes.len() {
            if let (Some(h), Some(l)) = (hex_val(bytes[i + 1]), hex_val(bytes[i + 2])) {
                out.push((h << 4) | l);
                i += 3;
                continue;
            }
        }
        out.push(bytes[i]);
        i += 1;
    }
    String::from_utf8_lossy(&out).into_owned()
}

fn hex_val(b: u8) -> Option<u8> {
    match b {
        b'0'..=b'9' => Some(b - b'0'),
        b'a'..=b'f' => Some(b - b'a' + 10),
        b'A'..=b'F' => Some(b - b'A' + 10),
        _ => None,
    }
}

/// 检查路径是否在项目 root 之外。
pub fn is_external_path(root: &Path, candidate: &Path) -> bool {
    let r = std::fs::canonicalize(root).unwrap_or_else(|_| root.to_path_buf());
    let c = std::fs::canonicalize(candidate).unwrap_or_else(|_| candidate.to_path_buf());
    !c.starts_with(&r)
}

/// 拒绝敏感凭证/私钥路径，防止外部只读通道被诱导读取私密文件。
pub fn is_forbidden_sensitive_path(path: &Path) -> bool {
    let lower = path
        .to_string_lossy()
        .replace('\\', "/")
        .to_ascii_lowercase();
    const DENIED_SEGMENTS: &[&str] = &[
        "/.ssh/",
        "/.gnupg/",
        "/.aws/",
        "/.kube/",
        "/credentials",
        "/.env",
        "/windows/system32/config/",
    ];
    if DENIED_SEGMENTS.iter().any(|seg| lower.contains(seg)) {
        return true;
    }
    if let Some(name) = path.file_name().and_then(|n| n.to_str()) {
        let n = name.to_ascii_lowercase();
        if n == "id_rsa" || n == "id_ed25519" || n == ".netrc" || n == ".npmrc" {
            return true;
        }
    }
    false
}

/// 推断外部依赖包来源标签（用于界面状态条和选择器徽章）。
pub fn infer_package_label(uri: &str) -> String {
    let clean = percent_decode(uri).replace('\\', "/");
    if let Some(idx) = clean.find("node_modules/") {
        let rest = &clean[idx + "node_modules/".len()..];
        let mut parts = rest.split('/');
        if let Some(first) = parts.next() {
            if first.starts_with('@') {
                if let Some(second) = parts.next() {
                    return format!("npm: {first}/{second}");
                }
            }
            return format!("npm: {first}");
        }
    }
    if let Some(idx) = clean.find("site-packages/") {
        let rest = &clean[idx + "site-packages/".len()..];
        if let Some(pkg) = rest.split('/').next() {
            return format!("PyPI: {pkg}");
        }
    }
    if let Some(jar_idx) = clean.to_ascii_lowercase().find(".jar") {
        let up_to_jar = &clean[..jar_idx + 4];
        let jar_name = up_to_jar.rsplit('/').next().unwrap_or(up_to_jar);
        return format!("JAR: {jar_name}");
    }
    if clean.starts_with("jdt://contents/java.")
        || clean.starts_with("jdt://contents/jdk.")
        || clean.starts_with("jrt:/")
        || clean.to_ascii_lowercase().contains("/src.zip!/")
    {
        return "JDK 标准库".into();
    }
    if let Some(idx) = clean.to_ascii_lowercase().find(".nuget/packages/") {
        let rest = &clean[idx + ".nuget/packages/".len()..];
        let parts: Vec<&str> = rest.split('/').take(2).collect();
        if !parts.is_empty() {
            return format!("NuGet: {}", parts.join(" "));
        }
    }
    if clean.starts_with("csharp-meta://") || clean.starts_with("csharp:/") {
        return ".NET 元数据 / 反编译".into();
    }
    if clean.contains("/include/") || clean.ends_with(".h") || clean.ends_with(".hpp") {
        return "系统 / 第三方头文件".into();
    }
    "外部依赖源码（只读）".into()
}

pub fn display_name_for_uri(uri: &str) -> String {
    let clean = percent_decode(uri.split('?').next().unwrap_or(uri)).replace('\\', "/");
    clean
        .rsplit(['/', '!'])
        .find(|s| !s.is_empty())
        .unwrap_or("ExternalSource")
        .to_string()
}

/// 读取白名单内的本地只读外部源码文件（不落盘、不修改）。
pub fn read_external_file(uri: &str, language_id: &str) -> Result<ReadonlyDocPayload, String> {
    let path = file_uri_to_path(uri).ok_or_else(|| format!("无法解析外部文件地址：{uri}"))?;
    let canonical = std::fs::canonicalize(&path)
        .map_err(|e| format!("外部依赖文件不可读取：{}（{e}）", path.display()))?;
    if is_forbidden_sensitive_path(&canonical) {
        return Err("安全策略拒绝读取敏感系统或凭证路径".into());
    }
    let meta = std::fs::metadata(&canonical).map_err(|e| format!("读取元数据失败：{e}"))?;
    if !meta.is_file() {
        return Err("目标不是可读文件".into());
    }
    if meta.len() > MAX_READONLY_BYTES {
        return Err("外部依赖文件超过 2MB 只读上限".into());
    }
    let bytes = std::fs::read(&canonical).map_err(|e| format!("读取外部文件失败：{e}"))?;
    let content = String::from_utf8(bytes)
        .unwrap_or_else(|e| String::from_utf8_lossy(&e.into_bytes()).into_owned());
    Ok(ReadonlyDocPayload {
        uri: uri.to_string(),
        display_name: display_name_for_uri(uri),
        display_path: canonical.to_string_lossy().to_string(),
        package_label: infer_package_label(uri),
        language_id: language_id.to_string(),
        source_kind: "external-file".into(),
        content,
        read_only: true,
    })
}

/// 读取 jar:// 或 zip:// 归档内的源码文件（例如 JDK src.zip 或 *-sources.jar），纯内存解压不落盘。
pub fn read_archive_entry(uri: &str, language_id: &str) -> Result<ReadonlyDocPayload, String> {
    let stripped = uri
        .strip_prefix("jar:")
        .or_else(|| uri.strip_prefix("zip:"))
        .unwrap_or(uri);
    let (archive_part, entry_part) = stripped
        .split_once("!/")
        .ok_or_else(|| format!("归档 URI 缺少条目分隔符 !/：{uri}"))?;
    let archive_path = file_uri_to_path(archive_part)
        .unwrap_or_else(|| PathBuf::from(percent_decode(archive_part)));
    let canonical = std::fs::canonicalize(&archive_path)
        .map_err(|e| format!("依赖归档不可读取：{}（{e}）", archive_path.display()))?;
    if is_forbidden_sensitive_path(&canonical) {
        return Err("安全策略拒绝读取敏感路径".into());
    }
    let file = std::fs::File::open(&canonical).map_err(|e| format!("打开归档失败：{e}"))?;
    let mut zip = zip::ZipArchive::new(file).map_err(|e| format!("解析 JAR/ZIP 失败：{e}"))?;
    let entry_name = percent_decode(entry_part)
        .trim_start_matches('/')
        .to_string();
    let mut entry = zip
        .by_name(&entry_name)
        .map_err(|e| format!("归档中未找到条目 {entry_name}：{e}"))?;
    if entry.size() > MAX_READONLY_BYTES {
        return Err("归档内源码超过 2MB 只读上限".into());
    }
    let mut buf = Vec::with_capacity(entry.size() as usize);
    entry
        .read_to_end(&mut buf)
        .map_err(|e| format!("读取归档条目失败：{e}"))?;
    let content = String::from_utf8(buf)
        .unwrap_or_else(|e| String::from_utf8_lossy(&e.into_bytes()).into_owned());
    let jar_name = canonical
        .file_name()
        .and_then(|n| n.to_str())
        .unwrap_or("archive.jar");
    Ok(ReadonlyDocPayload {
        uri: uri.to_string(),
        display_name: display_name_for_uri(&entry_name),
        display_path: format!("{jar_name}!/{entry_name}"),
        package_label: format!("JAR 源码: {jar_name}"),
        language_id: language_id.to_string(),
        source_kind: "jar-source".into(),
        content,
        read_only: true,
    })
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::io::Write;

    #[test]
    fn allowlist_enforces_root_scoped_issue_and_clear() {
        let allow = ReadonlyAllowlist::default();
        assert!(!allow.is_allowed("rootA", "jdt://contents/a.jar/Foo.class"));
        allow.issue("rootA", "jdt://contents/a.jar/Foo.class");
        assert!(allow.is_allowed("rootA", "jdt://contents/a.jar/Foo.class"));
        assert!(!allow.is_allowed("rootB", "jdt://contents/a.jar/Foo.class"));
        allow.clear_root("rootA");
        assert!(!allow.is_allowed("rootA", "jdt://contents/a.jar/Foo.class"));
    }

    #[test]
    fn blocks_sensitive_paths() {
        assert!(is_forbidden_sensitive_path(Path::new(
            "/home/u/.ssh/id_rsa"
        )));
        assert!(is_forbidden_sensitive_path(Path::new(
            "C:\\Users\\a\\.aws\\credentials"
        )));
        assert!(!is_forbidden_sensitive_path(Path::new(
            "C:\\Users\\a\\.m2\\repository\\org\\demo\\a.jar"
        )));
    }

    #[test]
    fn infers_package_labels_across_ecosystems() {
        assert_eq!(
            infer_package_label("file:///proj/node_modules/@tanstack/react-query/index.d.ts"),
            "npm: @tanstack/react-query"
        );
        assert_eq!(
            infer_package_label("file:///proj/.venv/lib/site-packages/httpx/_client.py"),
            "PyPI: httpx"
        );
        assert_eq!(
            infer_package_label(
                "jdt://contents/spring-web-6.1.3.jar/org/springframework/RestTemplate.class"
            ),
            "JAR: spring-web-6.1.3.jar"
        );
    }

    #[test]
    fn parses_eclipse_single_slash_and_encoded_windows_file_uris() {
        let p1 = file_uri_to_path("file:/d:/maven/repo/MyAnno.java").unwrap();
        let p2 = file_uri_to_path("file:///d%3A/maven/repo/MyAnno.java").unwrap();
        #[cfg(windows)]
        {
            assert_eq!(p1, PathBuf::from(r"D:\maven\repo\MyAnno.java"));
            assert_eq!(p2, PathBuf::from(r"D:\maven\repo\MyAnno.java"));
        }
        #[cfg(not(windows))]
        {
            let _ = (p1, p2);
        }
    }

    #[test]
    fn reads_sources_jar_entry_in_memory() {
        let dir = std::env::temp_dir().join(format!("cr160-jar-test-{}", uuid::Uuid::new_v4()));
        std::fs::create_dir_all(&dir).unwrap();
        let jar_path = dir.join("demo-sources.jar");
        {
            let f = std::fs::File::create(&jar_path).unwrap();
            let mut z = zip::ZipWriter::new(f);
            let opts = zip::write::SimpleFileOptions::default();
            z.start_file("com/demo/Foo.java", opts).unwrap();
            z.write_all(b"package com.demo;\npublic class Foo {}\n")
                .unwrap();
            z.finish().unwrap();
        }
        let uri = format!("jar:{}!/com/demo/Foo.java", path_to_file_uri(&jar_path));
        let payload = read_archive_entry(&uri, "java").unwrap();
        assert!(payload.read_only);
        assert_eq!(payload.source_kind, "jar-source");
        assert_eq!(payload.display_name, "Foo.java");
        assert!(payload.content.contains("public class Foo"));
        let _ = std::fs::remove_dir_all(&dir);
    }
}
