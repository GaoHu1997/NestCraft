//! One mutation lease per plugin, shared by installation and removal.
use std::path::{Path, PathBuf};
use std::sync::atomic::{AtomicBool, Ordering};
static MODEL_BUSY: AtomicBool = AtomicBool::new(false);
static ONLYOFFICE_BUSY: AtomicBool = AtomicBool::new(false);
pub struct Lease(&'static AtomicBool);
impl Drop for Lease {
    fn drop(&mut self) {
        self.0.store(false, Ordering::Release);
    }
}
pub fn lease(kind: &str) -> Result<Lease, String> {
    let flag = match kind {
        "model" => &MODEL_BUSY,
        "onlyoffice" => &ONLYOFFICE_BUSY,
        _ => return Err("未知插件".into()),
    };
    flag.compare_exchange(false, true, Ordering::AcqRel, Ordering::Acquire)
        .map_err(|_| "插件正在安装、使用或卸载，请稍后重试")?;
    Ok(Lease(flag))
}
fn managed_path(kind: &str) -> Result<PathBuf, String> {
    match kind {
        "model" => Ok(super::semantic::install::installed_root()),
        _ => Err("未知插件".into()),
    }
}
// Refuse junctions/symlinks. Each removal remains confined to its fixed data category.
pub(super) fn remove_tree(path: &Path, boundary: &Path, depth: usize) -> Result<(), String> {
    if depth > 32 {
        return Err("插件目录超过遍历深度，未卸载".into());
    }
    let meta = match std::fs::symlink_metadata(path) {
        Ok(meta) => meta,
        Err(error) if error.kind() == std::io::ErrorKind::NotFound => return Ok(()),
        Err(error) => return Err(error.to_string()),
    };
    #[cfg(windows)]
    {
        use std::os::windows::fs::MetadataExt;
        if meta.file_attributes() & 0x400 != 0 {
            return Err("插件目录含重解析链接，拒绝卸载".into());
        }
    }
    if meta.file_type().is_symlink() {
        return Err("插件目录含符号链接，拒绝卸载".into());
    }
    let resolved = std::fs::canonicalize(path).map_err(|e| e.to_string())?;
    if !resolved.starts_with(boundary) || resolved == boundary {
        return Err("插件路径越界".into());
    }
    if meta.is_dir() {
        let pins = super::files::SnapshotPins::new(path)?;
        for child in std::fs::read_dir(path).map_err(|e| e.to_string())? {
            remove_tree(
                &child.map_err(|e| e.to_string())?.path(),
                boundary,
                depth + 1,
            )?;
        }
        pins.verify()?;
        drop(pins);
        std::fs::remove_dir(path)
            .map_err(|e| format!("插件仍被占用，卸载未完成：{e}；关闭相关编辑器或重启后重试"))
    } else {
        std::fs::remove_file(path).map_err(|e| format!("插件仍被占用，卸载未完成：{e}；重启后重试"))
    }
}
#[tauri::command]
pub async fn kb_plugin_remove(kind: String) -> Result<(), String> {
    tauri::async_runtime::spawn_blocking(move || {
        let _lease = lease(&kind)?;
        if kind == "model" {
            super::semantic::release_engine()?;
        }
        let path = managed_path(&kind)?;
        let root =
            std::fs::canonicalize(crate::storage_layout::root()?).map_err(|e| e.to_string())?;
        // Pin all managed ancestors, refusing reparse points before touching files.
        let parent = super::files::SnapshotPins::parent(&path, false)?;
        parent.verify()?;
        let resolved = std::fs::canonicalize(path.parent().ok_or("插件父目录不可用")?)
            .map_err(|e| e.to_string())?;
        if !resolved.starts_with(&root) {
            return Err("插件位置不在受管分类目录".into());
        }
        let target = resolved.join(path.file_name().ok_or("插件目录不可用")?);
        if kind == "model" {
            // Model itself is a data category; do not delete its pinned directory.
            let pins = super::files::SnapshotPins::new(&path)?;
            for child in std::fs::read_dir(&path).map_err(|e| e.to_string())? {
                remove_tree(&child.map_err(|e| e.to_string())?.path(), &target, 0)?;
            }
            pins.verify()?;
            std::fs::write(path.join(".disabled"), b"uninstalled by owner")
                .map_err(|e| e.to_string())?;
        } else {
            remove_tree(&target, &resolved, 0)?;
        }
        Ok(())
    })
    .await
    .map_err(|e| e.to_string())?
}
#[tauri::command]
pub fn kb_plugin_reveal(kind: String) -> Result<(), String> {
    let path = if kind == "model" {
        super::semantic::ensure_model()?
    } else {
        return Err("未知插件".into());
    };
    let path = std::fs::canonicalize(path).map_err(|_| "安装位置不可访问")?;
    #[cfg(windows)]
    {
        std::process::Command::new("explorer.exe")
            .arg(&path)
            .spawn()
            .map_err(|e| e.to_string())?;
    }
    Ok(())
}
