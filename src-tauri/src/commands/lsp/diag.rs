//! 编码区导航阶段诊断日志（FEAT-007 / BUG-072）。
//! 只记录阶段、位置与目标形态，不记录源码正文、依赖内容或凭据；文件位于
//! `<data_root>/logs/lsp-navigation.jsonl`，超过 1 MiB 自动轮转一份。

use serde::Serialize;
use std::fs::{self, OpenOptions};
use std::io::Write;
use std::time::{SystemTime, UNIX_EPOCH};

const MAX_LOG_BYTES: u64 = 1024 * 1024;

#[derive(Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct NavDiag<'a> {
    pub ts_ms: u128,
    pub root_hash: &'a str,
    pub file: &'a str,
    pub plugin_id: &'a str,
    pub kind: &'a str,
    pub line: u32,
    pub character: u32,
    pub alt_line: Option<u32>,
    pub alt_character: Option<u32>,
    pub used_alt_anchor: bool,
    pub service_ready_before: bool,
    pub service_ready_after: bool,
    pub waited_ms: u64,
    pub rebound: bool,
    pub elapsed_ms: u64,
    pub status: &'a str,
    pub result_count: usize,
    pub target_schemes: Vec<&'a str>,
    pub server_alive: bool,
    pub message: Option<&'a str>,
}

pub fn record_nav(entry: &NavDiag<'_>) {
    let Ok(root) = crate::storage_layout::root() else {
        return;
    };
    let dir = root.join("logs");
    if fs::create_dir_all(&dir).is_err() {
        return;
    }
    let path = dir.join("lsp-navigation.jsonl");
    if fs::metadata(&path)
        .map(|m| m.len() > MAX_LOG_BYTES)
        .unwrap_or(false)
    {
        let rotated = dir.join("lsp-navigation.prev.jsonl");
        let _ = fs::remove_file(&rotated);
        let _ = fs::rename(&path, &rotated);
    }
    let Ok(line) = serde_json::to_string(entry) else {
        return;
    };
    if let Ok(mut file) = OpenOptions::new().create(true).append(true).open(&path) {
        let _ = writeln!(file, "{line}");
    }
}

pub fn now_ms() -> u128 {
    SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .map(|d| d.as_millis())
        .unwrap_or(0)
}

pub fn scheme_of(uri: &str) -> &'static str {
    if uri.starts_with("jdt://") {
        "jdt"
    } else if uri.starts_with("file:") {
        "file"
    } else if uri.starts_with("jar:") {
        "jar"
    } else if uri.starts_with("csharp-meta://") || uri.starts_with("csharp:/") {
        "csharp-meta"
    } else if uri.starts_with("jrt:") {
        "jrt"
    } else {
        "other"
    }
}
