//! 通用工具。

use std::path::{Path, PathBuf};

/// CR-162：Windows `std::fs::canonicalize` 返回 `\\?\C:\...`（或 `\\?\UNC\...`）的
/// verbatim 扩展前缀；部分路径经规范化/转义后又呈现为 `//?/...`。用于展示和持久化
/// 的路径必须剥掉这个前缀，统一成普通可读的绝对路径。
pub fn normalize_display_path_str(raw: &str) -> String {
    let trimmed = raw.trim();
    if trimmed.is_empty() {
        return String::new();
    }
    let lower = trimmed.to_ascii_lowercase();
    if lower.starts_with("\\\\?\\unc\\") {
        return format!("\\\\{}", &trimmed[8..]);
    }
    if lower.starts_with("//?/unc/") {
        return format!("\\\\{}", trimmed[8..].replace('/', "\\"));
    }
    if lower.starts_with("\\\\?\\") {
        return trimmed[4..].replace('/', "\\");
    }
    if lower.starts_with("//?/") {
        return trimmed[4..].replace('/', "\\");
    }
    trimmed.to_string()
}

/// 同 `normalize_display_path_str`，接受 Path 并返回清洗后的 String。
pub fn display_path(path: &Path) -> String {
    normalize_display_path_str(&path.to_string_lossy())
}

/// 路径比较用的规范化：剥除 verbatim 前缀（`\\?\UNC\` 还原为 `\\`）、统一正斜杠、
/// 去掉尾斜杠并转小写。
///
/// CR-163：此前 `chat_recovery` 与 `chat_work_timing` 各自写 `trim_start_matches(r"\\?\")`，
/// 会把 `\\?\UNC\server\share` 截成 `UNC\server\share`，与另一侧的 `\\server\share`
/// 永远比对不上，网络共享路径的会话续接因此判定失败。
pub fn normalize_comparable_path(raw: &str) -> String {
    normalize_display_path_str(raw)
        .replace('\\', "/")
        .trim_end_matches('/')
        .to_lowercase()
}

/// 在 Windows 上解析裸命令名（PATH × PATHEXT），返回显式路径。
/// Rust std 对显式 .bat/.cmd 路径会经 cmd.exe 安全执行（BatBadBut 加固）；
/// 但对不含扩展名的裸名不会自动尝试 .cmd/.bat，因此这里自行解析。
pub fn resolve_command(name: &str) -> String {
    let p = Path::new(name);
    if p.is_absolute() {
        return name.to_string();
    }
    if name.contains('.') && p.extension().is_some() {
        // 带扩展名：按 PATH 逐目录查找
        if let Some(found) = find_in_path(name) {
            return found.to_string_lossy().to_string();
        }
        return name.to_string();
    }
    let pathext = std::env::var("PATHEXT").unwrap_or_else(|_| ".COM;.EXE;.BAT;.CMD".to_string());
    for dir in path_dirs() {
        for ext in pathext.split(';') {
            let cand: PathBuf = dir.join(format!("{}{}", name, ext.to_ascii_lowercase()));
            if cand.is_file() {
                return cand.to_string_lossy().to_string();
            }
        }
    }
    // 未找到：原样返回，让 spawn 报出明确错误
    name.to_string()
}

fn path_dirs() -> Vec<PathBuf> {
    std::env::var_os("PATH")
        .map(|v| std::env::split_paths(&v).collect())
        .unwrap_or_default()
}

fn find_in_path(name: &str) -> Option<PathBuf> {
    for dir in path_dirs() {
        let cand = dir.join(name);
        if cand.is_file() {
            return Some(cand);
        }
    }
    None
}

#[cfg(test)]
mod tests {
    use super::{normalize_comparable_path, normalize_display_path_str};

    #[test]
    fn normalize_display_path_strips_windows_verbatim_prefixes() {
        assert_eq!(
            normalize_display_path_str(r"\\?\C:\Users\alice\AppData\Roaming\npm\mimo.cmd"),
            r"C:\Users\alice\AppData\Roaming\npm\mimo.cmd"
        );
        assert_eq!(
            normalize_display_path_str("//?/D:/node/npm/kimi.cmd"),
            r"D:\node\npm\kimi.cmd"
        );
        assert_eq!(
            normalize_display_path_str(r"\\?\UNC\filesrv\tools\dsh.cmd"),
            r"\\filesrv\tools\dsh.cmd"
        );
        assert_eq!(
            normalize_display_path_str("//?/UNC/filesrv/tools/dsh.cmd"),
            r"\\filesrv\tools\dsh.cmd"
        );
        assert_eq!(
            normalize_display_path_str(r"C:\Users\alice\AppData\Roaming\npm\codex.cmd"),
            r"C:\Users\alice\AppData\Roaming\npm\codex.cmd"
        );
        assert_eq!(normalize_display_path_str(""), "");
    }

    #[test]
    fn normalize_comparable_path_keeps_unc_server_and_share() {
        // verbatim 与非 verbatim 的同一个 UNC 路径必须归一为相同比较键。
        assert_eq!(
            normalize_comparable_path(r"\\?\UNC\filesrv\tools\dsh.cmd"),
            normalize_comparable_path(r"\\filesrv\tools\dsh.cmd"),
        );
        assert_eq!(
            normalize_comparable_path("//?/UNC/filesrv/tools/dsh.cmd"),
            normalize_comparable_path(r"\\filesrv\tools\dsh.cmd"),
        );
        assert_eq!(
            normalize_comparable_path(r"\\?\D:\repo\Project\"),
            normalize_comparable_path(r"D:\repo\Project"),
        );
        assert_eq!(normalize_comparable_path(""), "");
    }
}
