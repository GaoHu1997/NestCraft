//! 编码区文件操作命令：新建文件/目录、改名/移动、删除、存在性校验。
//!
//! 路径安全：全部限制在传入的 root_uri 之下，复用 `fs::ensure_under` 的越界校验语义
//! （canonicalize + 前缀匹配），拒绝 traversal 逃逸与符号链接目标。所有错误字符串使用
//! 中文，可直接展示给用户。

use std::path::{Path, PathBuf};

use super::ensure_under;

/// 解析并校验相对路径：非空、目标非符号链接、且位于 root 之下。
/// 返回 canonicalize 后的目标路径（目标不存在时返回其父目录下的词法拼接结果）。
fn resolve(root_uri: &str, rel: &str) -> Result<PathBuf, String> {
    if rel.trim().is_empty() {
        return Err("路径不能为空".into());
    }
    let root = Path::new(root_uri);
    // 目标本身若是符号链接（含断链），拒绝，避免借链接改写 root 之外的内容。
    let raw = if Path::new(rel).is_absolute() {
        PathBuf::from(rel)
    } else {
        root.join(rel)
    };
    if let Ok(meta) = std::fs::symlink_metadata(&raw) {
        if meta.file_type().is_symlink() {
            return Err("目标为符号链接，已拒绝".into());
        }
    }
    ensure_under(root, Path::new(rel))
}

/// 新建空文件。父目录必须存在；目标已存在报错；用 create_new 防竞态。
#[tauri::command]
pub async fn fs_create_file(root_uri: String, rel_path: String) -> Result<(), String> {
    tauri::async_runtime::spawn_blocking(move || create_file_sync(root_uri, rel_path))
        .await
        .map_err(|e| e.to_string())?
}

fn create_file_sync(root_uri: String, rel_path: String) -> Result<(), String> {
    let target = resolve(&root_uri, &rel_path)?;
    let parent = target.parent().ok_or("路径无效")?;
    if !parent.is_dir() {
        return Err("父目录不存在".into());
    }
    if target.exists() {
        return Err("已存在同名文件".into());
    }
    std::fs::OpenOptions::new()
        .write(true)
        .create_new(true)
        .open(&target)
        .map_err(|e| {
            if e.kind() == std::io::ErrorKind::AlreadyExists {
                "已存在同名文件".to_string()
            } else {
                format!("创建文件失败：{}", e)
            }
        })?;
    Ok(())
}

/// 新建目录（只建一层，不递归）；父目录必须存在；已存在报错。
#[tauri::command]
pub async fn fs_create_dir(root_uri: String, rel_path: String) -> Result<(), String> {
    tauri::async_runtime::spawn_blocking(move || create_dir_sync(root_uri, rel_path))
        .await
        .map_err(|e| e.to_string())?
}

fn create_dir_sync(root_uri: String, rel_path: String) -> Result<(), String> {
    let target = resolve(&root_uri, &rel_path)?;
    if target.exists() {
        return Err("已存在同名目录或文件".into());
    }
    let parent = target.parent().ok_or("路径无效")?;
    if !parent.is_dir() {
        return Err("父目录不存在".into());
    }
    std::fs::create_dir(&target).map_err(|e| format!("创建目录失败：{}", e))
}

/// 同根内改名/移动。源必须存在，目标不得已存在，目标父目录必须存在。
#[tauri::command]
pub async fn fs_rename(root_uri: String, from_rel: String, to_rel: String) -> Result<(), String> {
    tauri::async_runtime::spawn_blocking(move || rename_sync(root_uri, from_rel, to_rel))
        .await
        .map_err(|e| e.to_string())?
}

fn rename_sync(root_uri: String, from_rel: String, to_rel: String) -> Result<(), String> {
    let from = resolve(&root_uri, &from_rel)?;
    let to = resolve(&root_uri, &to_rel)?;
    if !from.exists() {
        return Err("源路径不存在".into());
    }
    if to.exists() {
        return Err("目标已存在同名文件或目录".into());
    }
    let to_parent = to.parent().ok_or("路径无效")?;
    if !to_parent.is_dir() {
        return Err("目标父目录不存在".into());
    }
    std::fs::rename(&from, &to).map_err(|e| format!("重命名失败：{}", e))
}

/// 删除文件，或删除空目录（非空目录报错）；不允许删除根目录本身。
#[tauri::command]
pub async fn fs_delete_path(root_uri: String, rel_path: String) -> Result<(), String> {
    tauri::async_runtime::spawn_blocking(move || delete_path_sync(root_uri, rel_path))
        .await
        .map_err(|e| e.to_string())?
}

fn delete_path_sync(root_uri: String, rel_path: String) -> Result<(), String> {
    let target = resolve(&root_uri, &rel_path)?;
    let root_c = std::fs::canonicalize(&root_uri).map_err(|e| format!("目录不可访问：{}", e))?;
    if target == root_c {
        return Err("不允许删除根目录".into());
    }
    let meta = std::fs::symlink_metadata(&target).map_err(|e| format!("路径不存在：{}", e))?;
    if meta.is_dir() {
        let mut rd = std::fs::read_dir(&target).map_err(|e| format!("读取目录失败：{}", e))?;
        if rd.next().is_some() {
            return Err("目录非空".into());
        }
        std::fs::remove_dir(&target).map_err(|e| format!("删除目录失败：{}", e))
    } else if meta.is_file() {
        std::fs::remove_file(&target).map_err(|e| format!("删除失败：{}", e))
    } else {
        Err("不支持删除该类型的路径".into())
    }
}

/// 供前端做重名校验；路径逃逸或为空时返回错误，仅供存在判断。
#[tauri::command]
pub async fn fs_path_exists(root_uri: String, rel_path: String) -> Result<bool, String> {
    tauri::async_runtime::spawn_blocking(move || path_exists_sync(root_uri, rel_path))
        .await
        .map_err(|e| e.to_string())?
}

/// 复制文件或目录到同根下的新路径；目标不得已存在，目标父目录必须存在。
#[tauri::command]
pub async fn fs_copy_path(
    root_uri: String,
    from_rel: String,
    to_rel: String,
) -> Result<(), String> {
    tauri::async_runtime::spawn_blocking(move || copy_path_sync(&root_uri, &from_rel, &to_rel))
        .await
        .map_err(|e| e.to_string())?
}

/// 在系统文件管理器中定位并选中指定路径（Windows 资源管理器 / macOS Finder / Linux 默认文件管理器）。
#[tauri::command]
pub async fn fs_reveal_path(root_uri: String, rel_path: String) -> Result<(), String> {
    tauri::async_runtime::spawn_blocking(move || reveal_path_sync(&root_uri, &rel_path))
        .await
        .map_err(|e| e.to_string())?
}

const COPY_MAX_ENTRIES: usize = 50_000;

fn copy_path_sync(root_uri: &str, from_rel: &str, to_rel: &str) -> Result<(), String> {
    let from = resolve(root_uri, from_rel)?;
    let to = resolve(root_uri, to_rel)?;
    if !from.exists() {
        return Err("源路径不存在".into());
    }
    if to.exists() {
        return Err("目标已存在同名文件或目录".into());
    }
    let meta = std::fs::symlink_metadata(&from).map_err(|e| format!("读取源路径失败：{}", e))?;
    if meta.file_type().is_symlink() {
        return Err("源路径为符号链接，已拒绝复制".into());
    }
    let to_parent = to.parent().ok_or("路径无效")?;
    if !to_parent.is_dir() {
        return Err("目标父目录不存在".into());
    }
    if meta.is_dir() {
        let from_c = std::fs::canonicalize(&from).map_err(|e| format!("读取源路径失败：{}", e))?;
        let parent_c =
            std::fs::canonicalize(to_parent).map_err(|e| format!("目标目录不可访问：{}", e))?;
        if parent_c.starts_with(&from_c) {
            return Err("不能将目录复制到其自身或子目录中".into());
        }
        if let Err(err) = copy_dir_tree(&from, &to) {
            let _ = std::fs::remove_dir_all(&to);
            return Err(err);
        }
        Ok(())
    } else if meta.is_file() {
        std::fs::copy(&from, &to).map_err(|e| format!("复制失败：{}", e))?;
        Ok(())
    } else {
        Err("不支持复制该类型的路径".into())
    }
}

/// 迭代式递归复制目录；拒绝符号链接，限制目录项总数，失败由调用方清理半成品。
fn copy_dir_tree(src: &Path, dst: &Path) -> Result<(), String> {
    use std::collections::VecDeque;
    let mut queue: VecDeque<(PathBuf, PathBuf)> = VecDeque::new();
    queue.push_back((src.to_path_buf(), dst.to_path_buf()));
    let mut entries = 0usize;
    while let Some((from_dir, to_dir)) = queue.pop_front() {
        std::fs::create_dir(&to_dir).map_err(|e| format!("创建目录失败：{}", e))?;
        let rd = std::fs::read_dir(&from_dir).map_err(|e| format!("读取目录失败：{}", e))?;
        for ent in rd {
            let ent = ent.map_err(|e| format!("读取目录项失败：{}", e))?;
            let path = ent.path();
            let meta =
                std::fs::symlink_metadata(&path).map_err(|e| format!("读取目录项失败：{}", e))?;
            if meta.file_type().is_symlink() {
                return Err("目录内含符号链接，已拒绝复制".into());
            }
            entries += 1;
            if entries > COPY_MAX_ENTRIES {
                return Err("目录项过多，已拒绝复制".into());
            }
            let target = to_dir.join(ent.file_name());
            if meta.is_dir() {
                queue.push_back((path, target));
            } else if meta.is_file() {
                std::fs::copy(&path, &target).map_err(|e| format!("复制失败：{}", e))?;
            }
        }
    }
    Ok(())
}

fn reveal_path_sync(root_uri: &str, rel_path: &str) -> Result<(), String> {
    let target = resolve(root_uri, rel_path)?;
    if !target.exists() {
        return Err("路径不存在".into());
    }
    let clean = strip_windows_verbatim(&target);
    #[cfg(target_os = "windows")]
    {
        use std::os::windows::process::CommandExt;
        // explorer 使用自有命令行解析，必须直接传 `/select,"路径"`，不能依赖标准参数加外层引号。
        let arg = format!("/select,\"{}\"", clean.to_string_lossy());
        std::process::Command::new("explorer.exe")
            .raw_arg(arg)
            .spawn()
            .map_err(|e| format!("无法打开资源管理器：{}", e))?;
        Ok(())
    }
    #[cfg(target_os = "macos")]
    {
        std::process::Command::new("open")
            .arg("-R")
            .arg(&clean)
            .spawn()
            .map_err(|e| format!("无法打开访达：{}", e))?;
        Ok(())
    }
    #[cfg(all(unix, not(target_os = "macos")))]
    {
        let dir = if clean.is_dir() {
            clean
        } else {
            clean.parent().map(|p| p.to_path_buf()).unwrap_or(clean)
        };
        std::process::Command::new("xdg-open")
            .arg(&dir)
            .spawn()
            .map_err(|e| format!("无法打开文件管理器：{}", e))?;
        Ok(())
    }
}

fn strip_windows_verbatim(path: &Path) -> PathBuf {
    let text = path.to_string_lossy();
    if let Some(rest) = text.strip_prefix(r"\\?\UNC\") {
        return PathBuf::from(format!(r"\\{}", rest));
    }
    if let Some(rest) = text.strip_prefix(r"\\?\") {
        if rest.len() >= 2 && rest.as_bytes()[1] == b':' {
            return PathBuf::from(rest);
        }
    }
    path.to_path_buf()
}

fn path_exists_sync(root_uri: String, rel_path: String) -> Result<bool, String> {
    let target = resolve(&root_uri, &rel_path)?;
    Ok(target.exists())
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::path::PathBuf;

    struct Fixture {
        root: PathBuf,
    }

    impl Fixture {
        fn new() -> Self {
            let root = std::env::temp_dir().join(crate::models::new_id("fs-ops-test"));
            std::fs::create_dir_all(&root).unwrap();
            Fixture { root }
        }
        fn uri(&self) -> String {
            self.root.to_string_lossy().into_owned()
        }
        fn join(&self, rel: &str) -> PathBuf {
            self.root.join(rel)
        }
    }

    impl Drop for Fixture {
        fn drop(&mut self) {
            let _ = std::fs::remove_dir_all(&self.root);
        }
    }

    #[test]
    fn create_file_succeeds_and_rejects_existing_and_missing_parent() {
        let f = Fixture::new();
        create_file_sync(f.uri(), "a.txt".into()).unwrap();
        assert!(f.join("a.txt").is_file());
        // 已存在同名文件
        let err = create_file_sync(f.uri(), "a.txt".into()).unwrap_err();
        assert!(err.contains("已存在"), "{}", err);
        // 父目录不存在
        let err = create_file_sync(f.uri(), "no_dir/b.txt".into()).unwrap_err();
        assert!(!err.is_empty());
        assert!(!f.join("no_dir").exists());
    }

    #[test]
    fn create_dir_succeeds_and_rejects_existing_and_multi_level() {
        let f = Fixture::new();
        create_dir_sync(f.uri(), "d".into()).unwrap();
        assert!(f.join("d").is_dir());
        // 已存在
        let err = create_dir_sync(f.uri(), "d".into()).unwrap_err();
        assert!(err.contains("已存在"), "{}", err);
        // 不递归：多层路径应失败
        let err = create_dir_sync(f.uri(), "x/y/z".into()).unwrap_err();
        assert!(!err.is_empty());
        assert!(!f.join("x").exists());
    }

    #[test]
    fn rename_succeeds_and_rejects_existing_and_out_of_root() {
        let f = Fixture::new();
        create_file_sync(f.uri(), "old.txt".into()).unwrap();
        rename_sync(f.uri(), "old.txt".into(), "new.txt".into()).unwrap();
        assert!(!f.join("old.txt").exists());
        assert!(f.join("new.txt").is_file());
        // 目标已存在
        create_file_sync(f.uri(), "other.txt".into()).unwrap();
        let err = rename_sync(f.uri(), "new.txt".into(), "other.txt".into()).unwrap_err();
        assert!(err.contains("已存在"), "{}", err);
        // 源不存在
        assert!(rename_sync(f.uri(), "ghost.txt".into(), "x.txt".into()).is_err());
        // 跨根越界
        let other = Fixture::new();
        let outside = other.join("moved.txt").to_string_lossy().into_owned();
        let err = rename_sync(f.uri(), "new.txt".into(), outside).unwrap_err();
        assert!(err.contains("越界"), "{}", err);
        assert!(f.join("new.txt").is_file());
    }

    #[test]
    fn delete_handles_file_empty_dir_non_empty_dir_and_root() {
        let f = Fixture::new();
        // 删除文件
        create_file_sync(f.uri(), "file.txt".into()).unwrap();
        delete_path_sync(f.uri(), "file.txt".into()).unwrap();
        assert!(!f.join("file.txt").exists());
        // 删除空目录
        create_dir_sync(f.uri(), "empty".into()).unwrap();
        delete_path_sync(f.uri(), "empty".into()).unwrap();
        assert!(!f.join("empty").exists());
        // 删除非空目录应失败
        create_dir_sync(f.uri(), "full".into()).unwrap();
        create_file_sync(f.uri(), "full/inner.txt".into()).unwrap();
        let err = delete_path_sync(f.uri(), "full".into()).unwrap_err();
        assert!(err.contains("目录非空"), "{}", err);
        assert!(f.join("full/inner.txt").is_file());
        // 删除根目录应失败
        let err = delete_path_sync(f.uri(), ".".into()).unwrap_err();
        assert!(!err.is_empty());
        assert!(f.root.is_dir());
    }

    #[test]
    fn path_exists_reports_state_and_rejects_escape() {
        let f = Fixture::new();
        assert!(!path_exists_sync(f.uri(), "nope.txt".into()).unwrap());
        create_file_sync(f.uri(), "here.txt".into()).unwrap();
        assert!(path_exists_sync(f.uri(), "here.txt".into()).unwrap());
        // 空路径拒绝
        assert!(path_exists_sync(f.uri(), "".into()).is_err());
        // .. 逃逸
        let escape = format!("../{}", crate::models::new_id("escape"));
        assert!(path_exists_sync(f.uri(), escape).is_err());
    }

    #[test]
    fn traversal_escape_is_rejected_across_commands() {
        let f = Fixture::new();
        let escape = format!("../{}", crate::models::new_id("escape"));
        assert!(create_file_sync(f.uri(), escape.clone()).is_err());
        assert!(create_dir_sync(f.uri(), escape.clone()).is_err());
        assert!(delete_path_sync(f.uri(), escape).is_err());
    }

    #[test]
    fn copy_file_and_directory_tree_succeeds() {
        let f = Fixture::new();
        std::fs::write(f.join("a.txt"), "hello").unwrap();
        copy_path_sync(&f.uri(), "a.txt", "b.txt").unwrap();
        assert_eq!(std::fs::read_to_string(f.join("b.txt")).unwrap(), "hello");
        assert_eq!(std::fs::read_to_string(f.join("a.txt")).unwrap(), "hello");

        create_dir_sync(f.uri(), "src".into()).unwrap();
        create_dir_sync(f.uri(), "src/nested".into()).unwrap();
        std::fs::write(f.join("src/nested/x.txt"), "x").unwrap();
        copy_path_sync(&f.uri(), "src", "src-copy").unwrap();
        assert_eq!(
            std::fs::read_to_string(f.join("src-copy/nested/x.txt")).unwrap(),
            "x"
        );
        assert!(f.join("src/nested/x.txt").is_file());
    }

    #[test]
    fn copy_path_rejects_existing_descendant_and_escape() {
        let f = Fixture::new();
        std::fs::write(f.join("a.txt"), "hello").unwrap();
        std::fs::write(f.join("b.txt"), "other").unwrap();
        let err = copy_path_sync(&f.uri(), "a.txt", "b.txt").unwrap_err();
        assert!(err.contains("已存在"), "{}", err);
        // 目标父目录不存在
        assert!(copy_path_sync(&f.uri(), "a.txt", "no_dir/b.txt").is_err());
        // 源不存在
        assert!(copy_path_sync(&f.uri(), "ghost.txt", "g.txt").is_err());
        // 目录不能复制进自身或子目录
        create_dir_sync(f.uri(), "d".into()).unwrap();
        let err = copy_path_sync(&f.uri(), "d", "d/inner").unwrap_err();
        assert!(err.contains("自身") || err.contains("子目录"), "{}", err);
        assert!(!f.join("d/inner").exists());
        // 跨根越界
        let escape = format!("../{}", crate::models::new_id("escape"));
        assert!(copy_path_sync(&f.uri(), "a.txt", escape.as_str()).is_err());
        assert!(copy_path_sync(&f.uri(), escape.as_str(), "x.txt").is_err());
    }
}
