//! 文件系统命令（编码区）：目录树、读/写文件、文本搜索。
//!
//! 路径安全：所有操作限制在传入的 rootUri 之下，拒绝 traversal 与符号链接逃逸
//! （ADR-001 / DB-FEAT-001 一致性要求）。

use crate::models::FileNode;
use std::io::{BufRead, BufReader};
use std::path::{Path, PathBuf};
use walkdir::WalkDir;

#[path = "fs_document.rs"]
pub mod document;
#[path = "fs_guard.rs"]
pub mod guard;
#[path = "fs_ops.rs"]
pub mod ops;
#[path = "fs_performance.rs"]
pub mod performance;
#[path = "fs_resources.rs"]
pub mod resources;
#[path = "fs_tree.rs"]
mod tree;

/// 校验 target 必须位于 root 之下（canonicalize 后前缀匹配）。
/// 相对路径按 root 解析；target 或其父目录不存在时按词法解析（不逃逸即可）。
pub(crate) fn ensure_under(root: &Path, target: &Path) -> Result<PathBuf, String> {
    let root_c = std::fs::canonicalize(root).map_err(|e| format!("目录不可访问：{}", e))?;
    let target_abs = if target.is_absolute() {
        target.to_path_buf()
    } else {
        root.join(target)
    };
    let target_c = match std::fs::canonicalize(&target_abs) {
        Ok(p) => p,
        Err(_) => {
            // 文件尚不存在：校验其父目录（必须存在且在 root 内）
            let parent = target_abs.parent().ok_or("路径无效")?;
            let parent_c =
                std::fs::canonicalize(parent).map_err(|e| format!("路径不可访问：{}", e))?;
            if !parent_c.starts_with(&root_c) {
                return Err("路径越界：目标不在项目目录内".into());
            }
            return Ok(parent_c.join(target_abs.file_name().ok_or("路径无效")?));
        }
    };
    if !target_c.starts_with(&root_c) {
        return Err("路径越界：目标不在项目目录内".into());
    }
    Ok(target_c)
}

/// 列出目录的一层内容（懒加载树）。
#[tauri::command]
pub async fn fs_list_dir(root_uri: String, rel_path: String) -> Result<Vec<FileNode>, String> {
    tauri::async_runtime::spawn_blocking(move || fs_list_dir_sync(&root_uri, &rel_path))
        .await
        .map_err(|e| e.to_string())?
}

fn fs_list_dir_sync(root_uri: &str, rel_path: &str) -> Result<Vec<FileNode>, String> {
    let root = Path::new(&root_uri);
    let target = if rel_path.is_empty() {
        root.to_path_buf()
    } else {
        root.join(&rel_path)
    };
    let dir = ensure_under(root, &target)?;
    let mut out: Vec<FileNode> = Vec::new();
    for ent in std::fs::read_dir(&dir)
        .map_err(|e| e.to_string())?
        .flatten()
    {
        let path = ent.path();
        let meta = match ent.metadata() {
            Ok(m) => m,
            Err(_) => continue,
        };
        // 跳过符号链接，防逃逸
        if meta.file_type().is_symlink() {
            continue;
        }
        out.push(FileNode {
            name: ent.file_name().to_string_lossy().to_string(),
            path: crate::commands::lsp::external::strip_windows_verbatim(&path)
                .to_string_lossy()
                .to_string(),
            is_dir: meta.is_dir(),
            size: if meta.is_file() {
                Some(meta.len())
            } else {
                None
            },
        });
    }
    out.sort_by(|a, b| {
        b.is_dir
            .cmp(&a.is_dir)
            .then_with(|| a.name.to_lowercase().cmp(&b.name.to_lowercase()))
    });
    Ok(out)
}

/// 有界后台目录树；rel_path 只缩小资料域，授权根始终为原项目根。
#[tauri::command]
pub async fn fs_list_tree(
    root_uri: String,
    max_depth: Option<u32>,
    rel_path: Option<String>,
) -> Result<Vec<FileNode>, String> {
    tree::background(move || tree::list(&root_uri, max_depth, rel_path.as_deref())).await
}

#[tauri::command]
pub async fn fs_read_file(root_uri: String, path: String) -> Result<String, String> {
    tauri::async_runtime::spawn_blocking(move || fs_read_file_sync(&root_uri, &path))
        .await
        .map_err(|e| e.to_string())?
}

fn fs_read_file_sync(root_uri: &str, path: &str) -> Result<String, String> {
    let p = ensure_under(Path::new(&root_uri), Path::new(&path))?;
    let meta = std::fs::metadata(&p).map_err(|e| format!("读取失败：{}", e))?;
    if meta.len() > 1024 * 1024 {
        return Err("LEGACY_FILE_TOO_LARGE: 请使用窗口读取接口".into());
    }
    let file = guard::read_file(&p)?;
    let mut reader = std::io::BufReader::with_capacity(64 * 1024, file);
    let mut text = String::new();
    use std::io::Read;
    reader
        .read_to_string(&mut text)
        .map_err(|e| format!("读取失败：{}", e))?;
    Ok(text)
}

#[tauri::command]
pub async fn fs_write_file(root_uri: String, path: String, content: String) -> Result<(), String> {
    tauri::async_runtime::spawn_blocking(move || fs_write_file_sync(&root_uri, &path, &content))
        .await
        .map_err(|e| e.to_string())?
}

fn fs_write_file_sync(root_uri: &str, path: &str, content: &str) -> Result<(), String> {
    if content.len() > 1024 * 1024 {
        return Err("LEGACY_FILE_TOO_LARGE: 请使用分块保存接口".into());
    }
    let p = ensure_under(Path::new(&root_uri), Path::new(&path))?;
    if let Ok(file) = guard::read_file(&p) {
        let file_id = guard::identity(&file)?;
        if guard::managed(&file_id) || guard::file_busy(&file_id) {
            return Err("BASELINE_REQUIRED: 文件由受管编辑器或保存任务占用".into());
        }
    }
    let tmp = p.with_file_name(format!(".nestcraft-legacy-{}.tmp", uuid::Uuid::new_v4()));
    let mut temp = guard::exclusive(&tmp, true)?;
    use std::io::Write;
    temp.write_all(content.as_bytes())
        .map_err(|e| e.to_string())?;
    temp.sync_all().map_err(|e| e.to_string())?;
    drop(temp);
    std::fs::rename(&tmp, &p).map_err(|e| format!("写入失败：{}", e))
}

/// 删除文件（仅限 rootUri 之内；需求文档删除用）。
#[tauri::command]
pub async fn fs_delete_file(root_uri: String, path: String) -> Result<(), String> {
    tauri::async_runtime::spawn_blocking(move || fs_delete_file_sync(&root_uri, &path))
        .await
        .map_err(|e| e.to_string())?
}

fn fs_delete_file_sync(root_uri: &str, path: &str) -> Result<(), String> {
    let p = ensure_under(Path::new(&root_uri), Path::new(&path))?;
    if !p.is_file() {
        return Err("目标不是文件".into());
    }
    std::fs::remove_file(&p).map_err(|e| format!("删除失败：{}", e))
}

#[derive(serde::Serialize)]
#[serde(rename_all = "camelCase")]
pub struct SearchHit {
    pub path: String,
    pub line_no: i64,
    pub line_text: String,
}

/// 简单文本搜索（逐行 LIKE），限制返回条数避免大仓库卡顿。
#[tauri::command]
pub async fn fs_search(
    root_uri: String,
    query: String,
    limit: Option<i64>,
) -> Result<Vec<SearchHit>, String> {
    tauri::async_runtime::spawn_blocking(move || fs_search_sync(root_uri, query, limit))
        .await
        .map_err(|e| e.to_string())?
}

fn fs_search_sync(
    root_uri: String,
    query: String,
    limit: Option<i64>,
) -> Result<Vec<SearchHit>, String> {
    if query.is_empty() {
        return Ok(vec![]);
    }
    let rooted = guard::RootedPath::new(&root_uri, "", false)?;
    rooted.verify()?;
    let root = rooted.root.clone();
    let cap = limit.unwrap_or(200);
    let mut hits: Vec<SearchHit> = Vec::new();
    let q_lower = query.to_lowercase();
    for ent in WalkDir::new(&root)
        .max_depth(10)
        .follow_links(false)
        .into_iter()
        .filter_entry(|e| {
            let name = e.file_name().to_string_lossy().to_lowercase();
            !(name == "node_modules" || name == ".git" || name == "target" || name == "dist")
        })
        .flatten()
    {
        if hits.len() >= cap as usize {
            break;
        }
        let path = ent.path();
        if !path.is_file() {
            continue;
        }
        // 只搜文本类扩展名，跳过二进制
        let ext = path
            .extension()
            .and_then(|e| e.to_str())
            .unwrap_or("")
            .to_lowercase();
        const TEXT_EXT: &[&str] = &[
            "md", "txt", "rs", "ts", "tsx", "js", "jsx", "json", "toml", "yaml", "yml", "css",
            "html", "py", "java", "go", "c", "h", "cpp", "sql", "sh", "vue", "xml",
        ];
        if !TEXT_EXT.contains(&ext.as_str()) {
            continue;
        }
        let relative = match path.strip_prefix(&root) {
            Ok(v) => v.to_string_lossy().replace('\\', "/"),
            Err(_) => continue,
        };
        let file_pin = match guard::RootedPath::new(&root_uri, &relative, false) {
            Ok(v) => v,
            Err(_) => continue,
        };
        if file_pin.verify().is_err() {
            continue;
        }
        let file = match guard::read_file(&file_pin.path) {
            Ok(v) => v,
            Err(_) => continue,
        };
        let reader = BufReader::with_capacity(64 * 1024, file);
        for (i, line) in reader.lines().enumerate() {
            let line = match line {
                Ok(v) => v,
                Err(_) => continue,
            };
            if line.to_lowercase().contains(&q_lower) {
                hits.push(SearchHit {
                    path: crate::commands::lsp::external::strip_windows_verbatim(&path)
                        .to_string_lossy()
                        .to_string(),
                    line_no: (i + 1) as i64,
                    line_text: line.chars().take(200).collect(),
                });
                if hits.len() >= cap as usize {
                    break;
                }
            }
        }
    }
    Ok(hits)
}

/// 系统目录选择器，仅返回用户所选路径；取消返回 null，不创建或删除目录。
#[tauri::command]
pub async fn pick_project_directory() -> Result<Option<String>, String> {
    #[cfg(windows)]
    {
        use base64::Engine;
        let script = r#"
$ErrorActionPreference = 'Stop'
[Console]::OutputEncoding = New-Object System.Text.UTF8Encoding($false)
Add-Type -AssemblyName System.Windows.Forms
$dialog = New-Object System.Windows.Forms.FolderBrowserDialog
$dialog.Description = '选择项目目录'
$dialog.ShowNewFolderButton = $false
try {
    if ($dialog.ShowDialog() -eq [System.Windows.Forms.DialogResult]::OK) {
        ConvertTo-Json -InputObject $dialog.SelectedPath -Compress
    } else {
        [Console]::WriteLine('null')
    }
} finally { $dialog.Dispose() }
"#;
        let bytes: Vec<u8> = script.encode_utf16().flat_map(u16::to_le_bytes).collect();
        let encoded = base64::engine::general_purpose::STANDARD.encode(bytes);
        let windows = std::env::var_os("SystemRoot").ok_or("Windows 系统目录不可用")?;
        let exe = Path::new(&windows).join("System32/WindowsPowerShell/v1.0/powershell.exe");
        let mut command = tokio::process::Command::new(exe);
        command
            .args([
                "-NoProfile",
                "-STA",
                "-NonInteractive",
                "-EncodedCommand",
                &encoded,
            ])
            .stdin(std::process::Stdio::null())
            .kill_on_drop(true);
        // 不通过 cmd/shell 解释路径，也不落盘脚本或加载 profile。
        command.creation_flags(0x08000000);
        let output = tokio::time::timeout(std::time::Duration::from_secs(600), command.output())
            .await
            .map_err(|_| "目录选择超时，请重试".to_string())?
            .map_err(|_| "无法打开系统目录选择器".to_string())?;
        if !output.status.success() {
            return Err("系统目录选择器执行失败".into());
        }
        parse_directory_choice(&output.stdout)
    }
    #[cfg(not(windows))]
    {
        Err("当前平台未接入系统目录选择器".into())
    }
}

#[cfg(any(windows, test))]
fn parse_directory_choice(bytes: &[u8]) -> Result<Option<String>, String> {
    if bytes.len() > 32768 {
        return Err("目录选择结果过长".into());
    }
    let text = std::str::from_utf8(bytes).map_err(|_| "目录选择结果编码无效".to_string())?;
    let value: Option<String> = serde_json::from_str(text.trim_start_matches('\u{feff}').trim())
        .map_err(|_| "目录选择结果无效".to_string())?;
    match value {
        Some(path) if !path.trim().is_empty() && Path::new(&path).is_absolute() => {
            let canonical =
                std::fs::canonicalize(&path).map_err(|_| "选择的目录不可访问".to_string())?;
            if !canonical.is_dir() || std::fs::read_dir(&canonical).is_err() {
                return Err("选择的目录不可访问".into());
            }
            Ok(Some(canonical.to_string_lossy().to_string()))
        }
        Some(_) => Err("目录选择结果不是绝对目录".into()),
        None => Ok(None),
    }
}

/// 在统一数据根下确保子目录存在并返回规范绝对路径。
/// 仅限数据根之内（拒绝 traversal），用于办公演示项目的容器目录（CR-043 / AC-STORY-065-10）；
/// 树内容一律不落盘，此命令只创建空容器。
#[tauri::command]
pub fn app_data_ensure_dir(_app: tauri::AppHandle, rel: String) -> Result<String, String> {
    let base =
        crate::storage_layout::category("office").map_err(|e| format!("数据目录不可用：{}", e))?;
    let rel_trim = rel.trim().trim_start_matches(['/', '\\']).to_string();
    if rel_trim.is_empty() {
        return Err("子目录不能为空".into());
    }
    let parts: Vec<&str> = rel_trim.split(['/', '\\']).collect();
    if parts.iter().any(|p| *p == ".." || p.is_empty()) {
        return Err("子目录路径越界".into());
    }
    let full = base.join(rel_trim.replace('\\', "/"));
    std::fs::create_dir_all(&full).map_err(|e| format!("创建目录失败：{}", e))?;
    let canonical = std::fs::canonicalize(&full).map_err(|e| e.to_string())?;
    if !canonical.starts_with(&std::fs::canonicalize(&base).map_err(|e| e.to_string())?) {
        return Err("子目录路径越界".into());
    }
    Ok(canonical.to_string_lossy().to_string())
}

/// 系统文件选择器（多选、任意类型），返回所选文件的绝对路径列表；取消返回空数组。
/// 只返回路径字符串，不读取、不复制、不上传文件内容——调用方按需把路径写入输入框。
#[tauri::command]
pub async fn pick_local_files() -> Result<Vec<String>, String> {
    #[cfg(windows)]
    {
        use base64::Engine;
        let script = r#"
$ErrorActionPreference = 'Stop'
[Console]::OutputEncoding = New-Object System.Text.UTF8Encoding($false)
Add-Type -AssemblyName System.Windows.Forms
$dialog = New-Object System.Windows.Forms.OpenFileDialog
$dialog.Title = '选择本地文件'
$dialog.Multiselect = $true
$dialog.CheckFileExists = $true
$dialog.RestoreDirectory = $true
try {
    if ($dialog.ShowDialog() -eq [System.Windows.Forms.DialogResult]::OK) {
        ConvertTo-Json -InputObject @($dialog.FileNames) -Compress
    } else {
        [Console]::WriteLine('[]')
    }
} finally { $dialog.Dispose() }
"#;
        let bytes: Vec<u8> = script.encode_utf16().flat_map(u16::to_le_bytes).collect();
        let encoded = base64::engine::general_purpose::STANDARD.encode(bytes);
        let windows = std::env::var_os("SystemRoot").ok_or("Windows 系统目录不可用")?;
        let exe = Path::new(&windows).join("System32/WindowsPowerShell/v1.0/powershell.exe");
        let mut command = tokio::process::Command::new(exe);
        command
            .args([
                "-NoProfile",
                "-STA",
                "-NonInteractive",
                "-EncodedCommand",
                &encoded,
            ])
            .stdin(std::process::Stdio::null())
            .kill_on_drop(true);
        command.creation_flags(0x08000000);
        let output = tokio::time::timeout(std::time::Duration::from_secs(600), command.output())
            .await
            .map_err(|_| "文件选择超时，请重试".to_string())?
            .map_err(|_| "无法打开系统文件选择器".to_string())?;
        if !output.status.success() {
            return Err("系统文件选择器执行失败".into());
        }
        parse_file_choices(&output.stdout)
    }
    #[cfg(not(windows))]
    {
        Err("当前平台未接入系统文件选择器".into())
    }
}

#[cfg(any(windows, test))]
fn parse_file_choices(bytes: &[u8]) -> Result<Vec<String>, String> {
    if bytes.len() > 1_048_576 {
        return Err("文件选择结果过长".into());
    }
    let text = std::str::from_utf8(bytes).map_err(|_| "文件选择结果编码无效".to_string())?;
    let value: Vec<String> = serde_json::from_str(text.trim_start_matches('\u{feff}').trim())
        .map_err(|_| "文件选择结果无效".to_string())?;
    let mut out = Vec::with_capacity(value.len());
    for path in value {
        let p = PathBuf::from(&path);
        if !p.is_absolute() {
            return Err("文件选择结果不是绝对路径".into());
        }
        if !p.is_file() {
            return Err("选择的文件不可访问".into());
        }
        out.push(path);
    }
    Ok(out)
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn file_choices_reject_relative_and_non_files_but_keep_existing() {
        assert_eq!(parse_file_choices(b"[]\r\n").unwrap(), Vec::<String>::new());
        assert!(parse_file_choices(br#"["relative/file.txt"]"#).is_err());
        assert!(parse_file_choices(br#"["C:/definitely/not/here.txt"]"#).is_err());
        assert!(parse_file_choices(b"not-json").is_err());
        let file = std::env::temp_dir().join(crate::models::new_id("picker-file"));
        std::fs::write(&file, b"x").unwrap();
        let bytes = serde_json::to_vec(&vec![file.to_string_lossy().to_string()]).unwrap();
        assert_eq!(parse_file_choices(&bytes).unwrap().len(), 1);
        std::fs::remove_file(file).unwrap();
    }

    #[test]
    fn directory_choice_handles_cancellation_and_rejects_invalid_output() {
        assert_eq!(parse_directory_choice(b"null\r\n").unwrap(), None);
        assert!(parse_directory_choice(br#""relative/path""#).is_err());
        assert!(parse_directory_choice(b"not-json").is_err());
        assert!(parse_directory_choice(&vec![b' '; 32769]).is_err());
    }

    #[test]
    fn directory_choice_uses_real_existing_directory_without_creating_any() {
        let directory = std::env::temp_dir().join(crate::models::new_id("picker-test"));
        std::fs::create_dir(&directory).unwrap();
        let bytes = serde_json::to_vec(&directory.to_string_lossy()).unwrap();
        let selected = parse_directory_choice(&bytes).unwrap().unwrap();
        assert_eq!(
            PathBuf::from(selected),
            std::fs::canonicalize(&directory).unwrap()
        );
        assert_eq!(std::fs::read_dir(&directory).unwrap().count(), 0);
        std::fs::remove_dir(directory).unwrap();
    }
}
