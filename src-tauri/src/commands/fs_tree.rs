//! BUG-023／FEAT-007：资料域限定、有界后台目录遍历。
use super::{guard, resources};
use crate::models::FileNode;
use std::{
    fs, io,
    path::{Component, Path, PathBuf},
};

const RESERVED_BYTES: usize = 32 * 1024 * 1024;
const MAX_DEPTH: usize = 64;
const MAX_NODES: usize = 50_000;
const MAX_VISITED: usize = 100_000;
const MAX_RESPONSE: usize = 8 * 1024 * 1024;
const MAX_PIN_BYTES: usize = 4 * 1024 * 1024;
const HIDDEN: &[&str] = &["node_modules", ".git", "target", "dist"];

/// 准入在派工前完成；路径解析、目录枚举与排序均只在 worker 内运行。
pub(super) async fn background<T, F>(job: F) -> Result<T, String>
where
    T: Send + 'static,
    F: FnOnce() -> Result<T, String> + Send + 'static,
{
    dispatch(resources::admit(RESERVED_BYTES), job).await
}

async fn dispatch<T, F, P>(admission: Result<P, String>, job: F) -> Result<T, String>
where
    T: Send + 'static,
    F: FnOnce() -> Result<T, String> + Send + 'static,
    P: Send + 'static,
{
    let permit = admission?;
    tauri::async_runtime::spawn_blocking(move || {
        let _permit = permit;
        job()
    })
    .await
    .map_err(|e| format!("TREE_WORKER_FAILED: 目录扫描任务中断：{e}"))?
}

#[derive(Clone, Copy)]
struct Limits {
    nodes: usize,
    visited: usize,
    response: usize,
}
const LIMITS: Limits = Limits {
    nodes: MAX_NODES,
    visited: MAX_VISITED,
    response: MAX_RESPONSE,
};

/// 资料域只能是相对路径，不能把子目录提升为新的授权根。
fn relative_scope(value: Option<&str>) -> Result<PathBuf, String> {
    let value = value.unwrap_or("");
    if value.len() > 32768 {
        return Err("PATH_INVALID: 资料域路径过长".into());
    }
    let path = Path::new(value);
    if path.components().any(|p| {
        matches!(
            p,
            Component::ParentDir | Component::RootDir | Component::Prefix(_)
        )
    }) {
        return Err("PATH_ESCAPE: 资料域必须为项目根内的相对路径".into());
    }
    Ok(path
        .components()
        .filter_map(|p| match p {
            Component::Normal(v) => Some(v),
            _ => None,
        })
        .collect())
}

/// RootedPath 会持有祖先路径与句柄；派生前估算并限制，避免深长路径耗尽预留。
fn pin_bytes(path: &Path) -> Result<usize, String> {
    let mut bytes = 0usize;
    for (index, ancestor) in path.ancestors().enumerate() {
        if index > 128 {
            return Err("TREE_PATH_LIMIT: 目录祖先层数超过保护预算".into());
        }
        bytes = bytes
            .checked_add(ancestor.as_os_str().len().saturating_mul(4) + 512)
            .filter(|v| *v <= MAX_PIN_BYTES / 2)
            .ok_or("TREE_PATH_LIMIT: 目录路径句柄超过保护预算")?;
    }
    Ok(bytes)
}

/// 每个现有祖先先固定句柄，再检查下一层；缺失域为空，权限与类型错误失败。
fn scoped_directory(root_arg: &str, scope: &Path) -> Result<Option<guard::RootedPath>, String> {
    pin_bytes(Path::new(root_arg))?;
    let mut pinned = guard::RootedPath::new(root_arg, "", false)?;
    let mut relative = PathBuf::new();
    for part in scope.components() {
        relative.push(part.as_os_str());
        pinned.verify()?;
        let target = pinned.root.join(&relative);
        pin_bytes(&target)?;
        let metadata = match fs::symlink_metadata(&target) {
            Ok(value) => value,
            Err(error) if error.kind() == io::ErrorKind::NotFound => {
                pinned.verify()?;
                return Ok(None);
            }
            Err(error) => return Err(format!("DIRECTORY_UNREADABLE: 无法检查资料域：{error}")),
        };
        if guard::reparse(&metadata) {
            return Err("PATH_LINK: 不读取链接或重解析资料域".into());
        }
        if !metadata.is_dir() {
            return Err("NOT_DIRECTORY: 资料域不是目录".into());
        }
        pinned = guard::RootedPath::new(root_arg, &relative.to_string_lossy(), false)?;
    }
    Ok(Some(pinned))
}

/// 原根及DFS所有祖先的句柄持续持有且不共享删除；不重复重开整条祖先路径。
struct DirectoryPin {
    path: PathBuf,
    handle: fs::File,
}
impl DirectoryPin {
    fn open(path: PathBuf) -> Result<Self, String> {
        let handle = guard::directory(&path)?;
        Ok(Self { path, handle })
    }
    fn verify(&self) -> Result<(), String> {
        let metadata = self
            .handle
            .metadata()
            .map_err(|e| format!("DIRECTORY_CHANGED: {e}"))?;
        if guard::reparse(&metadata) || !metadata.is_dir() {
            return Err("PATH_LINK: 目录句柄不再指向普通目录".into());
        }
        Ok(())
    }
    fn memory(&self) -> usize {
        self.path.as_os_str().len().saturating_mul(4) + 512
    }
}
struct Frame {
    directory: fs::ReadDir,
    pinned: DirectoryPin,
    depth: usize,
}
fn frame(path: PathBuf, depth: usize) -> Result<Frame, String> {
    let pinned = DirectoryPin::open(path)?;
    let directory = fs::read_dir(&pinned.path)
        .map_err(|e| format!("DIRECTORY_UNREADABLE: 目录读取失败：{e}"))?;
    pinned.verify()?;
    Ok(Frame {
        directory,
        pinned,
        depth,
    })
}

/// 直接计数序列化字节，避免为预算检查再分配完整 JSON 缓冲。
struct JsonBytes {
    bytes: usize,
    limit: usize,
}
impl io::Write for JsonBytes {
    fn write(&mut self, value: &[u8]) -> io::Result<usize> {
        self.bytes = self
            .bytes
            .checked_add(value.len())
            .filter(|n| *n <= self.limit)
            .ok_or_else(|| io::Error::new(io::ErrorKind::Other, "TREE_RESPONSE_TOO_LARGE"))?;
        Ok(value.len())
    }
    fn flush(&mut self) -> io::Result<()> {
        Ok(())
    }
}

pub(super) fn list(
    root_arg: &str,
    max_depth: Option<u32>,
    scope: Option<&str>,
) -> Result<Vec<FileNode>, String> {
    list_with_limits(root_arg, max_depth, scope, LIMITS)
}

fn list_with_limits(
    root_arg: &str,
    max_depth: Option<u32>,
    scope: Option<&str>,
    limits: Limits,
) -> Result<Vec<FileNode>, String> {
    let scope = relative_scope(scope)?;
    let depth = max_depth.unwrap_or(6) as usize;
    if depth > MAX_DEPTH {
        return Err("TREE_DEPTH_LIMIT: 目录深度上限为64，请缩小资料域".into());
    }
    let Some(pinned) = scoped_directory(root_arg, &scope)? else {
        return Ok(Vec::new());
    };
    if depth == 0 {
        return Ok(Vec::new());
    }
    // pinned固定scope到卷根的全部祖先，直到结果验证完成才释放。
    let root = pinned.root.clone();
    let base_pin_bytes = pin_bytes(&pinned.path)?;
    let mut stack = vec![frame(pinned.path.clone(), 0)?];
    let mut result: Vec<FileNode> = Vec::new();
    // 固定节点容量，避免 Vec 扩容瞬时翻倍超出本任务预留。
    result
        .try_reserve_exact(limits.nodes)
        .map_err(|_| "TREE_MEMORY_LIMIT: 无法预留目录结果容量".to_string())?;
    let mut json = JsonBytes {
        bytes: 2,
        limit: limits.response,
    }; // JSON 数组括号
    let mut visited = 0usize;
    while let Some(current) = stack.last_mut() {
        let entry = match current.directory.next() {
            Some(value) => value
                .map_err(|e| format!("DIRECTORY_INCOMPLETE: 目录枚举失败，未发布部分结果：{e}"))?,
            None => {
                current.pinned.verify()?;
                stack.pop();
                continue;
            }
        };
        visited += 1;
        if visited > limits.visited {
            return Err("TREE_VISIT_LIMIT: 目录枚举超过预算，请缩小资料域".into());
        }
        let name = entry.file_name();
        if HIDDEN.contains(&name.to_string_lossy().to_lowercase().as_str()) {
            continue;
        }
        let path = entry.path();
        // DirEntry::metadata不跟随链接；Windows复用枚举元数据，避免逐文件重新查路径。
        let metadata = entry
            .metadata()
            .map_err(|e| format!("DIRECTORY_CHANGED: 目录项无法读取，未发布部分结果：{e}"))?;
        if guard::reparse(&metadata) {
            continue;
        }
        if result.len() >= limits.nodes {
            return Err("TREE_NODE_LIMIT: 目录条目超过预算，请缩小资料域".into());
        }
        let node = FileNode {
            name: name.to_string_lossy().into_owned(),
            path: crate::commands::lsp::external::strip_windows_verbatim(&path)
                .to_string_lossy()
                .into_owned(),
            is_dir: metadata.is_dir(),
            size: metadata.is_file().then_some(metadata.len()),
        };
        if !result.is_empty() {
            io::Write::write_all(&mut json, b",").map_err(|_| {
                "TREE_RESPONSE_TOO_LARGE: 目录响应超过8MiB，请缩小资料域".to_string()
            })?;
        }
        serde_json::to_writer(&mut json, &node)
            .map_err(|_| "TREE_RESPONSE_TOO_LARGE: 目录响应超过8MiB，请缩小资料域".to_string())?;
        result.push(node);
        let child_depth = current.depth + 1;
        if metadata.is_dir() && child_depth < depth {
            let pins = path.as_os_str().len().saturating_mul(4) + 512;
            if base_pin_bytes + stack.iter().map(|v| v.pinned.memory()).sum::<usize>() + pins
                > MAX_PIN_BYTES
            {
                return Err("TREE_PATH_LIMIT: 目录路径句柄超过保护预算，请缩小资料域".into());
            }
            path.strip_prefix(&root)
                .map_err(|_| "PATH_ESCAPE: 目录项越界".to_string())?;
            stack.last().ok_or("DIRECTORY_CHANGED")?.pinned.verify()?;
            stack.push(frame(path, child_depth)?);
        }
    }
    pinned.verify()?;
    // 不创建临时排序缓冲，排序结果与旧接口一致。
    result.sort_unstable_by(|a, b| a.path.cmp(&b.path));
    Ok(result)
}

#[cfg(all(test, windows))]
mod tests {
    use super::*;
    use std::{
        sync::{
            atomic::{AtomicBool, Ordering},
            Arc, Mutex,
        },
        time::{Duration, Instant},
    };
    static RESOURCE_TEST: Mutex<()> = Mutex::new(());

    struct Fixture {
        path: PathBuf,
    }
    impl Fixture {
        fn new() -> Self {
            let path =
                std::env::temp_dir().join(format!("nestcraft-bug023-f7-{}", uuid::Uuid::new_v4()));
            fs::create_dir_all(path.join("docs/DB")).unwrap();
            fs::create_dir_all(path.join("tools/large")).unwrap();
            fs::create_dir_all(path.join("node_modules/ignored")).unwrap();
            fs::write(path.join("docs/a.md"), b"abc").unwrap();
            fs::write(path.join("docs/DB/model.md"), b"model").unwrap();
            fs::write(path.join("tools/large/private.txt"), b"outside scope").unwrap();
            Self { path }
        }
        fn root(&self) -> &str {
            self.path.to_str().unwrap()
        }
    }
    impl Drop for Fixture {
        fn drop(&mut self) {
            let intended = fs::canonicalize(std::env::temp_dir()).unwrap();
            if let Ok(target) = fs::canonicalize(&self.path) {
                if target.parent() == Some(intended.as_path())
                    && target
                        .file_name()
                        .unwrap()
                        .to_string_lossy()
                        .starts_with("nestcraft-bug023-f7-")
                {
                    let _ = fs::remove_dir_all(target);
                }
            }
        }
    }

    #[test]
    fn scoped_tree_preserves_absolute_paths_depth_sort_and_file_size() {
        let f = Fixture::new();
        let docs = list(f.root(), Some(20), Some("docs")).unwrap();
        assert_eq!(docs.len(), 3);
        assert!(docs.iter().all(
            |v| Path::new(&v.path).starts_with(fs::canonicalize(f.path.join("docs")).unwrap())
        ));
        assert!(docs.windows(2).all(|v| v[0].path <= v[1].path));
        assert_eq!(
            docs.iter().find(|v| v.name == "a.md").unwrap().size,
            Some(3)
        );
        assert_eq!(list(f.root(), Some(1), Some("docs")).unwrap().len(), 2);
        assert_eq!(list(f.root(), Some(20), Some("docs/DB")).unwrap().len(), 1);
        let all = list(f.root(), None, None).unwrap();
        assert!(all.iter().any(|v| v.name == "private.txt"));
        assert!(all.iter().all(|v| v.name != "node_modules"));
        assert!(list(f.root(), Some(0), Some("docs")).unwrap().is_empty());
    }

    #[test]
    fn missing_scope_is_empty_but_invalid_root_scope_type_and_depth_fail() {
        let f = Fixture::new();
        assert!(list(f.root(), Some(20), Some("missing/DB"))
            .unwrap()
            .is_empty());
        assert!(list(f.root(), Some(20), Some("docs/missing/child"))
            .unwrap()
            .is_empty());
        assert!(list(f.root(), None, Some("../docs"))
            .err()
            .unwrap()
            .starts_with("PATH_ESCAPE"));
        assert!(list(f.root(), None, Some(f.root()))
            .err()
            .unwrap()
            .starts_with("PATH_ESCAPE"));
        assert!(list(f.root(), None, Some("docs/a.md"))
            .err()
            .unwrap()
            .starts_with("NOT_DIRECTORY"));
        assert!(list(f.root(), Some(65), None)
            .err()
            .unwrap()
            .starts_with("TREE_DEPTH_LIMIT"));
        assert!(list(
            &f.path.join("missing-root").to_string_lossy(),
            None,
            Some("docs")
        )
        .is_err());
    }

    #[test]
    fn node_visit_and_exact_json_budgets_fail_instead_of_truncating() {
        let f = Fixture::new();
        let small = Limits { nodes: 1, ..LIMITS };
        assert!(list_with_limits(f.root(), None, Some("docs"), small)
            .err()
            .unwrap()
            .starts_with("TREE_NODE_LIMIT"));
        let small = Limits {
            visited: 1,
            ..LIMITS
        };
        assert!(list_with_limits(f.root(), None, Some("docs"), small)
            .err()
            .unwrap()
            .starts_with("TREE_VISIT_LIMIT"));
        let baseline = list(f.root(), None, Some("docs/DB")).unwrap();
        let bytes = serde_json::to_vec(&baseline).unwrap().len();
        assert!(list_with_limits(
            f.root(),
            None,
            Some("docs/DB"),
            Limits {
                response: bytes,
                ..LIMITS
            }
        )
        .is_ok());
        assert!(list_with_limits(
            f.root(),
            None,
            Some("docs/DB"),
            Limits {
                response: bytes - 1,
                ..LIMITS
            }
        )
        .err()
        .unwrap()
        .starts_with("TREE_RESPONSE_TOO_LARGE"));
    }

    #[test]
    fn junction_scope_is_rejected_and_descendant_junction_is_not_traversed() {
        let f = Fixture::new();
        let link = f.path.join("docs/link");
        // Junction 无需 Windows 开发者模式；参数单独传递，不构造 shell 删除命令。
        let status = std::process::Command::new("cmd")
            .args(["/C", "mklink", "/J"])
            .arg(link.to_string_lossy().replace('/', "\\"))
            .arg(f.path.join("tools").to_string_lossy().replace('/', "\\"))
            .output()
            .unwrap();
        assert!(
            status.status.success(),
            "{}",
            String::from_utf8_lossy(&status.stderr)
        );
        let outcome = (|| {
            assert!(list(f.root(), None, Some("docs/link"))
                .err()
                .unwrap()
                .starts_with("PATH_LINK"));
            let docs = list(f.root(), Some(20), Some("docs")).unwrap();
            assert!(docs
                .iter()
                .all(|v| v.name != "link" && v.name != "private.txt"));
        })();
        fs::remove_dir(&link).unwrap();
        outcome
    }

    #[test]
    fn locked_scope_errors_instead_of_returning_empty() {
        use std::os::windows::fs::OpenOptionsExt;
        let f = Fixture::new();
        let held = fs::OpenOptions::new()
            .read(true)
            .share_mode(0)
            .custom_flags(0x02000000)
            .open(f.path.join("docs"))
            .unwrap();
        assert!(list(f.root(), None, Some("docs")).is_err());
        drop(held);
        assert_eq!(list(f.root(), None, Some("docs")).unwrap().len(), 3);
    }

    #[test]
    fn retained_directory_pins_prevent_ancestor_rename_until_released() {
        let f = Fixture::new();
        let scope = scoped_directory(f.root(), Path::new("docs"))
            .unwrap()
            .unwrap();
        let child = frame(scope.path.join("DB"), 1).unwrap();
        assert!(fs::rename(f.path.join("docs"), f.path.join("moved-docs")).is_err());
        assert!(fs::rename(f.path.join("docs/DB"), f.path.join("docs/moved-db")).is_err());
        child.pinned.verify().unwrap();
        drop(child);
        fs::rename(f.path.join("docs/DB"), f.path.join("docs/moved-db")).unwrap();
        drop(scope);
        fs::rename(f.path.join("docs"), f.path.join("moved-docs")).unwrap();
    }

    #[tokio::test(flavor = "current_thread")]
    async fn slow_worker_keeps_async_probes_responsive_and_releases_permit() {
        let _serial = RESOURCE_TEST.lock().unwrap();
        let (started, running) = tokio::sync::oneshot::channel();
        let work = tokio::spawn(background(move || {
            started.send(std::thread::current().id()).unwrap();
            std::thread::sleep(Duration::from_millis(1500));
            Ok(())
        }));
        let worker = running.await.unwrap();
        assert_ne!(worker, std::thread::current().id());
        let begin = Instant::now();
        let probe = tokio::time::timeout(Duration::from_millis(500), async {
            tokio::task::yield_now().await;
            42
        })
        .await
        .unwrap();
        assert_eq!(probe, 42);
        assert!(begin.elapsed() < Duration::from_millis(500));
        work.await.unwrap().unwrap();
    }

    #[tokio::test(flavor = "current_thread")]
    async fn admission_rejects_before_dispatch_and_error_returns_credit() {
        let _serial = RESOURCE_TEST.lock().unwrap();
        let entered = Arc::new(AtomicBool::new(false));
        let marker = entered.clone();
        let error =
            dispatch::<_, _, ()>(Err("BUSY_RETRY: synthetic full budget".into()), move || {
                marker.store(true, Ordering::Release);
                Ok(())
            })
            .await
            .err()
            .unwrap();
        assert!(error.starts_with("BUSY_RETRY"));
        assert!(!entered.load(Ordering::Acquire));
        struct ReleaseCredit(Arc<AtomicBool>);
        impl Drop for ReleaseCredit {
            fn drop(&mut self) {
                self.0.store(true, Ordering::Release);
            }
        }
        let released = Arc::new(AtomicBool::new(false));
        let error = dispatch(Ok(ReleaseCredit(released.clone())), || {
            Err::<(), _>("synthetic scan failure".into())
        })
        .await
        .err()
        .unwrap();
        assert_eq!(error, "synthetic scan failure");
        assert!(released.load(Ordering::Acquire));
    }
}
