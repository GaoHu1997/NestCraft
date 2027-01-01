//! BUG-023：需求文件读取不持数据库锁，投影完整校验后原子发布。
use super::{now_ms, parse_front_matter, RequirementNode};
use crate::commands::fs::{guard, resources};
use std::{
    collections::{HashMap, HashSet},
    io::Read,
    path::Path,
    sync::{Mutex, OnceLock},
};

pub(super) const MAX_FILES: usize = 5000;
pub(super) const MAX_VISITED: usize = 20_000;
const RESERVED_BYTES: usize = 16 * 1024 * 1024;
pub(super) const MAX_RESPONSE: usize = 2 * 1024 * 1024;
static SCANNING: OnceLock<Mutex<HashSet<String>>> = OnceLock::new();
pub(super) struct ScanPermit(String);
impl Drop for ScanPermit {
    fn drop(&mut self) {
        if let Ok(mut scans) = SCANNING.get_or_init(Default::default).lock() {
            scans.remove(&self.0);
        }
    }
}
fn project_slot(project: &str) -> Result<ScanPermit, String> {
    let mut scans = SCANNING
        .get_or_init(Default::default)
        .lock()
        .map_err(|_| "REQUIREMENTS_BUSY")?;
    if scans.len() >= 128 || !scans.insert(project.to_owned()) {
        return Err("BUSY_RETRY: 本项目需求扫描尚未完成，请稍后重试".into());
    }
    Ok(ScanPermit(project.to_owned()))
}
pub(super) fn admission() -> Result<resources::WorkPermit, String> {
    resources::admit(RESERVED_BYTES)
}
pub(super) fn root_snapshot(project: &str) -> Result<String, String> {
    let guard = crate::db::conn()?;
    let conn = guard.as_ref().ok_or("db not initialized")?;
    stored_root(conn, project)
}
fn stored_root(conn: &rusqlite::Connection, project: &str) -> Result<String, String> {
    conn.query_row("SELECT rootUri FROM project WHERE id=?1", [project], |r| {
        r.get(0)
    })
    .map_err(|e| format!("项目不可读取：{e}"))
}
pub(super) fn verify_root(project: &str, expected: &str) -> Result<(), String> {
    if root_snapshot(project)? != expected {
        return Err("PROJECT_ROOT_CHANGED: 项目目录已改变，请重新读取".into());
    }
    Ok(())
}

pub(super) fn plan_scope(root: &Path) -> Result<Option<guard::RootedPath>, String> {
    let root_arg = root.to_str().ok_or("ROOT_INVALID")?;
    let mut pinned = guard::RootedPath::new(root_arg, "", false)?;
    for relative in ["docs", "docs/Plan"] {
        pinned.verify()?;
        let meta = match std::fs::symlink_metadata(pinned.root.join(relative)) {
            Ok(meta) => meta,
            Err(e) if e.kind() == std::io::ErrorKind::NotFound => {
                pinned.verify()?;
                return Ok(None);
            }
            Err(e) => return Err(format!("REQUIREMENTS_UNREADABLE: {e}")),
        };
        if guard::reparse(&meta) || !meta.is_dir() {
            return Err("REQUIREMENTS_PATH_INVALID: 需求资料域必须为非链接目录".into());
        }
        pinned = guard::RootedPath::new(root_arg, relative, false)?;
    }
    Ok(Some(pinned))
}
/// CR-190：目录级句柄钉扎。扫描时对每个目录建立一次祖先句柄并保持打开
/// （目录句柄不带删除共享，读取期间无法被改名/替换），目录内多篇文件复用该钉扎，
/// 文件本身仍以 `guard::read_file`（拒绝重解析点 + 普通文件校验）打开。
/// 打开后与读取结束后各 `verify()` 一次，等价于原来每篇文件的父目录身份校验。
pub(super) struct PinnedDir {
    pin: guard::RootedPath,
}
impl PinnedDir {
    pub(super) fn open(root: &Path, dir: &Path) -> Result<Self, String> {
        let relative = dir.strip_prefix(root).map_err(|_| "PATH_ESCAPE")?;
        let pin = guard::RootedPath::new(
            root.to_str().ok_or("ROOT_INVALID")?,
            &relative.to_string_lossy(),
            false,
        )?;
        Ok(Self { pin })
    }
    pub(super) fn read(&self, file: &Path) -> Result<String, String> {
        let relative = file
            .strip_prefix(&self.pin.path)
            .map_err(|_| "PATH_ESCAPE")?;
        let mut components = relative.components();
        if !matches!(components.next(), Some(std::path::Component::Normal(_)))
            || components.next().is_some()
        {
            return Err("PATH_ESCAPE".into());
        }
        let mut file = guard::read_file(file)?;
        if file.metadata().map_err(|e| e.to_string())?.len() > 1024 * 1024 {
            return Err("REQUIREMENT_FILE_LIMIT: 需求源超过1MiB".into());
        }
        let mut text = String::new();
        (&mut file)
            .take(1024 * 1024 + 1)
            .read_to_string(&mut text)
            .map_err(|e| format!("REQUIREMENT_UNREADABLE: {e}"))?;
        if text.len() > 1024 * 1024 {
            return Err("REQUIREMENT_FILE_LIMIT: 需求源超过1MiB".into());
        }
        Ok(text)
    }
    pub(super) fn verify(&self) -> Result<(), String> {
        self.pin.verify()
    }
}

pub(super) fn read_source(root: &Path, path: &Path) -> Result<String, String> {
    let relative = path.strip_prefix(root).map_err(|_| "PATH_ESCAPE")?;
    let pin = guard::RootedPath::new(
        root.to_str().ok_or("ROOT_INVALID")?,
        &relative.to_string_lossy(),
        false,
    )?;
    let mut file = pin.read()?;
    if file.metadata().map_err(|e| e.to_string())?.len() > 1024 * 1024 {
        return Err("REQUIREMENT_FILE_LIMIT: 需求源超过1MiB".into());
    }
    let mut text = String::new();
    (&mut file)
        .take(1024 * 1024 + 1)
        .read_to_string(&mut text)
        .map_err(|e| format!("REQUIREMENT_UNREADABLE: {e}"))?;
    if text.len() > 1024 * 1024 {
        return Err("REQUIREMENT_FILE_LIMIT: 需求源超过1MiB".into());
    }
    pin.verify()?;
    Ok(text)
}
pub(super) fn response_bytes<T: serde::Serialize>(value: &T) -> Result<usize, String> {
    struct Budget(usize);
    impl std::io::Write for Budget {
        fn write(&mut self, value: &[u8]) -> std::io::Result<usize> {
            self.0 = self
                .0
                .checked_add(value.len())
                .filter(|n| *n <= MAX_RESPONSE)
                .ok_or_else(|| {
                    std::io::Error::new(std::io::ErrorKind::Other, "REQUIREMENTS_RESPONSE_LIMIT")
                })?;
            Ok(value.len())
        }
        fn flush(&mut self) -> std::io::Result<()> {
            Ok(())
        }
    }
    let mut budget = Budget(0);
    serde_json::to_writer(&mut budget, value)
        .map_err(|e| format!("REQUIREMENTS_RESPONSE_LIMIT: {e}"))?;
    Ok(budget.0)
}
pub(super) fn response_budget<T: serde::Serialize>(value: &T) -> Result<(), String> {
    response_bytes(value).map(|_| ())
}

struct Entry {
    node: RequirementNode,
    hash: String,
}
// 维持现有派生索引指纹格式；受管文档CAS继续使用projects::document_hash。
fn index_hash(text: &str) -> String {
    let mut hash: u64 = 0xcbf29ce484222325;
    for byte in text.as_bytes() {
        hash ^= *byte as u64;
        hash = hash.wrapping_mul(0x100000001b3);
    }
    format!("{hash:x}")
}
/// 一次扫描的文件指纹：相对路径 + 修改时间（纳秒）+ 字节数。
/// 采集成本仅为 `symlink_metadata`，与全文读取/解析相比可忽略。
pub(super) type Fingerprint = Vec<(String, u64, u64)>;

/// CR-163：需求扫描结果缓存。原实现每次打开需求页都全量读 300+ 篇 Markdown、重算哈希、
/// 重解析 front-matter，并无条件 `DELETE + INSERT` 重写 `requirement_index`。现在先用指纹
/// 判断磁盘是否真的变了：未变化直接复用上次的树，零文件读取、零解析、零 SQLite 写事务。
struct ScanCache {
    fingerprint: Fingerprint,
    tree: Vec<RequirementNode>,
}
static SCAN_CACHE: OnceLock<Mutex<HashMap<String, ScanCache>>> = OnceLock::new();

pub(super) fn file_stats(meta: &std::fs::Metadata) -> (u64, u64) {
    let mtime = meta
        .modified()
        .ok()
        .and_then(|time| time.duration_since(std::time::UNIX_EPOCH).ok())
        .map(|delta| delta.as_nanos() as u64)
        .unwrap_or(0);
    (mtime, meta.len())
}

/// 阶段一：只枚举并采集指纹，不做任何文件内容读取。
/// 安全校验（`plan_scope`、`RootedPath` 句柄钉扎、重解析点拒绝、目录 `verify`）与原实现一致。
fn enumerate(root: &Path) -> Result<Fingerprint, String> {
    let Some(plan) = plan_scope(root)? else {
        return Ok(vec![]);
    };
    let mut fingerprint = Vec::new();
    let mut visited = 0;
    for relative in [
        "docs/Plan/Vision",
        "docs/Plan/Epic",
        "docs/Plan/Feature",
        "docs/Plan/Story",
        "docs/Plan",
    ] {
        plan.verify()?;
        let target = plan.root.join(relative);
        match std::fs::symlink_metadata(&target) {
            Err(e) if e.kind() == std::io::ErrorKind::NotFound => continue,
            Err(e) => return Err(format!("REQUIREMENTS_UNREADABLE: {e}")),
            Ok(meta) if guard::reparse(&meta) || !meta.is_dir() => {
                return Err("REQUIREMENTS_PATH_INVALID: 需求分区必须为非链接目录".into())
            }
            Ok(_) => (),
        }
        let directory =
            guard::RootedPath::new(root.to_str().ok_or("ROOT_INVALID")?, relative, false)?;
        for item in std::fs::read_dir(&directory.path)
            .map_err(|e| format!("REQUIREMENTS_UNREADABLE: {e}"))?
        {
            let item = item.map_err(|e| format!("REQUIREMENTS_UNREADABLE: {e}"))?;
            visited += 1;
            if visited > MAX_VISITED {
                return Err("REQUIREMENTS_ENTRY_LIMIT: 需求目录条目过多".into());
            }
            let path = item.path();
            let meta = std::fs::symlink_metadata(&path).map_err(|e| e.to_string())?;
            if guard::reparse(&meta) {
                return Err("REQUIREMENTS_PATH_LINK: 需求域含链接或重解析点".into());
            }
            if !meta.is_file() || path.extension().and_then(|e| e.to_str()) != Some("md") {
                continue;
            }
            if fingerprint.len() >= MAX_FILES {
                return Err("REQUIREMENTS_FILE_LIMIT: 需求源文件超过5000".into());
            }
            let (mtime, size) = file_stats(&meta);
            fingerprint.push((path.to_string_lossy().to_string(), mtime, size));
        }
        directory.verify()?;
    }
    plan.verify()?;
    Ok(fingerprint)
}

/// 阶段二：读取已枚举文件并解析为索引条目。
fn read_entries(root: &Path, fingerprint: &Fingerprint) -> Result<Vec<Entry>, String> {
    let Some(plan) = plan_scope(root)? else {
        return Ok(vec![]);
    };
    let mut entries = Vec::with_capacity(fingerprint.len());
    let mut response_bytes_used = 2usize;
    // CR-190：按目录复用句柄钉扎，不再为每篇文件重开全部祖先目录。
    let mut pinned_dir: Option<(std::path::PathBuf, PinnedDir)> = None;
    for (path, _, _) in fingerprint {
        let path = Path::new(path);
        let parent = path
            .parent()
            .ok_or("REQUIREMENTS_PATH_INVALID")?
            .to_path_buf();
        if pinned_dir
            .as_ref()
            .map(|(dir, _)| dir != &parent)
            .unwrap_or(true)
        {
            if let Some((_, previous)) = pinned_dir.take() {
                previous.verify()?;
            }
            pinned_dir = Some((parent.clone(), PinnedDir::open(&plan.root, &parent)?));
        }
        let text = pinned_dir.as_ref().unwrap().1.read(path)?;
        let fm = parse_front_matter(&text);
        let Some(id) = fm.get("id").filter(|id| !id.is_empty()) else {
            continue;
        };
        entries.push(Entry {
            node: RequirementNode {
                entity_id: id.clone(),
                kind: fm
                    .get("type")
                    .or_else(|| fm.get("kind"))
                    .cloned()
                    .unwrap_or_else(|| "story".into()),
                parent_id: fm.get("parent").filter(|v| !v.is_empty()).cloned(),
                title: fm.get("title").cloned().unwrap_or_else(|| {
                    path.file_stem()
                        .unwrap_or_default()
                        .to_string_lossy()
                        .to_string()
                }),
                status: fm.get("status").cloned(),
                owner: fm.get("owner").cloned(),
                source_uri: path.to_string_lossy().to_string(),
                children: vec![],
            },
            hash: index_hash(&text),
        });
        // 检查累计元数据，避免先分配所有文件后才检查响应。
        response_bytes_used += response_bytes(&entries.last().unwrap().node)? + 1;
        if response_bytes_used > MAX_RESPONSE {
            return Err("REQUIREMENTS_RESPONSE_LIMIT: 需求索引响应过大".into());
        }
    }
    if let Some((_, previous)) = pinned_dir.take() {
        previous.verify()?;
    }
    plan.verify()?;
    Ok(entries)
}

/// 测试用兼容入口：等价于「枚举 + 读取」两步，保持既有安全边界回归的调用形态。
#[cfg(test)]
fn collect(root: &Path) -> Result<Vec<Entry>, String> {
    let fingerprint = enumerate(root)?;
    read_entries(root, &fingerprint)
}
fn tree(entries: &[Entry]) -> Result<Vec<RequirementNode>, String> {
    let mut index = HashMap::new();
    for (i, entry) in entries.iter().enumerate() {
        if index.insert(entry.node.entity_id.as_str(), i).is_some() {
            return Err(format!(
                "REQUIREMENT_DUPLICATE: 需求编号冲突：{}",
                entry.node.entity_id
            ));
        }
    }
    let mut children = vec![vec![]; entries.len()];
    let mut roots = vec![];
    for (i, entry) in entries.iter().enumerate() {
        let mut seen = HashSet::new();
        let mut next = Some(i);
        while let Some(current) = next {
            if !seen.insert(current) {
                return Err("REQUIREMENT_CYCLE: 需求父项关系成环".into());
            }
            if seen.len() > 128 {
                return Err("REQUIREMENT_DEPTH_LIMIT: 需求父项链超过128层".into());
            }
            next = entries[current]
                .node
                .parent_id
                .as_deref()
                .and_then(|parent| index.get(parent).copied());
        }
        if let Some(parent) = entry
            .node
            .parent_id
            .as_deref()
            .and_then(|parent| index.get(parent).copied())
        {
            children[parent].push(i);
        } else {
            roots.push(i);
        }
    }
    fn build(i: usize, entries: &[Entry], children: &[Vec<usize>]) -> RequirementNode {
        let mut node = entries[i].node.clone();
        node.children = children[i]
            .iter()
            .map(|&child| build(child, entries, children))
            .collect();
        node.children.sort_by(|a, b| a.entity_id.cmp(&b.entity_id));
        node
    }
    let mut result: Vec<_> = roots
        .into_iter()
        .map(|i| build(i, entries, &children))
        .collect();
    result.sort_by(|a, b| a.entity_id.cmp(&b.entity_id));
    response_budget(&result)?;
    Ok(result)
}
fn publish(
    conn: &rusqlite::Connection,
    project: &str,
    expected_root: &str,
    entries: &[Entry],
) -> Result<(), String> {
    let tx = conn.unchecked_transaction().map_err(|e| e.to_string())?;
    if stored_root(&tx, project)? != expected_root {
        return Err("PROJECT_ROOT_CHANGED: 项目目录已改变，请重新读取".into());
    }
    tx.execute(
        "DELETE FROM requirement_index WHERE projectId=?1",
        [project],
    )
    .map_err(|e| e.to_string())?;
    {
        let mut statement = tx.prepare("INSERT INTO requirement_index (projectId,entityId,type,parentId,title,status,owner,sourceUri,contentHash,indexedAt) VALUES (?1,?2,?3,?4,?5,?6,?7,?8,?9,?10)").map_err(|e| e.to_string())?;
        let now = now_ms();
        for entry in entries {
            let n = &entry.node;
            statement
                .execute(rusqlite::params![
                    project,
                    n.entity_id,
                    n.kind,
                    n.parent_id,
                    n.title,
                    n.status,
                    n.owner,
                    n.source_uri,
                    entry.hash,
                    now
                ])
                .map_err(|e| e.to_string())?;
        }
    }
    tx.commit().map_err(|e| e.to_string())
}
fn scan_inner(root: Option<&Path>, project: &str) -> Result<Vec<RequirementNode>, String> {
    let expected = root_snapshot(project)?;
    let root = root.unwrap_or_else(|| Path::new(&expected));
    // 根比较与文件验证在锁外，最终发布只比较当初读取的绑定字符串。
    if std::fs::canonicalize(root).map_err(|e| e.to_string())?
        != std::fs::canonicalize(&expected).map_err(|e| e.to_string())?
    {
        return Err("PROJECT_ROOT_CHANGED: 需求扫描根与当前绑定不一致".into());
    }
    let fingerprint = enumerate(root)?;
    // 缓存键包含绑定根：用户更换项目目录后旧缓存不再命中。
    let cache_key = format!("{project}\u{0}{expected}");
    if let Ok(guard) = SCAN_CACHE.get_or_init(Default::default).lock() {
        if let Some(hit) = guard.get(&cache_key) {
            if hit.fingerprint == fingerprint {
                return Ok(hit.tree.clone());
            }
        }
    }
    let entries = read_entries(root, &fingerprint)?;
    let result = tree(&entries)?;
    let guard = crate::db::conn()?;
    publish(
        guard.as_ref().ok_or("db not initialized")?,
        project,
        &expected,
        &entries,
    )?;
    drop(guard);
    if let Ok(mut cache) = SCAN_CACHE.get_or_init(Default::default).lock() {
        cache.insert(
            cache_key,
            ScanCache {
                fingerprint,
                tree: result.clone(),
            },
        );
    }
    Ok(result)
}
pub(super) fn scan(root: Option<&Path>, project: &str) -> Result<Vec<RequirementNode>, String> {
    let _permit = admission()?;
    let _project = project_slot(project)?;
    scan_inner(root, project)
}
pub(super) async fn background_scan(project: String) -> Result<Vec<RequirementNode>, String> {
    let permit = admission()?;
    let project_permit = project_slot(&project)?;
    tauri::async_runtime::spawn_blocking(move || {
        let (_permit, _project) = (permit, project_permit);
        scan_inner(None, &project)
    })
    .await
    .map_err(|e| format!("REQUIREMENTS_WORKER_FAILED: {e}"))?
}

#[cfg(test)]
mod tests {
    use super::*;
    struct Fixture(std::path::PathBuf);
    impl Fixture {
        fn new() -> Self {
            let path =
                std::env::temp_dir().join(format!("nestcraft-bug023-{}", uuid::Uuid::new_v4()));
            std::fs::create_dir_all(path.join("docs/Plan/Story")).unwrap();
            Self(path)
        }
        fn write(&self, file: &str, body: &str) {
            std::fs::write(self.0.join("docs/Plan/Story").join(file), body).unwrap();
        }
        fn connection(&self) -> rusqlite::Connection {
            let conn = rusqlite::Connection::open_in_memory().unwrap();
            conn.execute_batch("CREATE TABLE project(id TEXT PRIMARY KEY, rootUri TEXT);
                CREATE TABLE requirement_index(projectId TEXT,entityId TEXT,type TEXT,parentId TEXT,title TEXT,status TEXT,owner TEXT,sourceUri TEXT,contentHash TEXT,indexedAt INTEGER, PRIMARY KEY(projectId,entityId));
                INSERT INTO requirement_index VALUES('p','OLD','story',NULL,'old',NULL,NULL,'old','old',0);").unwrap();
            conn.execute(
                "INSERT INTO project VALUES('p',?1)",
                [self.0.to_string_lossy().as_ref()],
            )
            .unwrap();
            conn
        }
    }
    impl Drop for Fixture {
        fn drop(&mut self) {
            let _ = std::fs::remove_dir_all(&self.0);
        }
    }
    fn count_old(conn: &rusqlite::Connection) -> i64 {
        conn.query_row(
            "SELECT COUNT(*) FROM requirement_index WHERE entityId='OLD'",
            [],
            |r| r.get(0),
        )
        .unwrap()
    }

    #[test]
    fn bug023_projection_is_atomic_on_insert_failure_and_rejects_changed_root() {
        let fixture = Fixture::new();
        fixture.write(
            "STORY-001.md",
            "---\nid: STORY-001\ntype: story\n---\n# test",
        );
        let entries = collect(&fixture.0).unwrap();
        let conn = fixture.connection();
        conn.execute_batch("CREATE TRIGGER reject_insert BEFORE INSERT ON requirement_index BEGIN SELECT RAISE(ABORT,'injected write failure'); END;").unwrap();
        assert!(publish(&conn, "p", fixture.0.to_str().unwrap(), &entries).is_err());
        assert_eq!(count_old(&conn), 1, "DELETE与INSERT必须一起回滚");
        conn.execute_batch(
            "DROP TRIGGER reject_insert; UPDATE project SET rootUri='changed' WHERE id='p';",
        )
        .unwrap();
        assert!(publish(&conn, "p", fixture.0.to_str().unwrap(), &entries)
            .unwrap_err()
            .starts_with("PROJECT_ROOT_CHANGED"));
        assert_eq!(count_old(&conn), 1);
        conn.execute(
            "UPDATE project SET rootUri=?1 WHERE id='p'",
            [fixture.0.to_str().unwrap()],
        )
        .unwrap();
        publish(&conn, "p", fixture.0.to_str().unwrap(), &entries).unwrap();
        assert_eq!(count_old(&conn), 0);
        assert_eq!(
            conn.query_row(
                "SELECT COUNT(*) FROM requirement_index WHERE entityId='STORY-001'",
                [],
                |r| r.get::<_, i64>(0)
            )
            .unwrap(),
            1
        );
    }
    #[test]
    fn bug023_invalid_sources_never_replace_old_projection() {
        let fixture = Fixture::new();
        let conn = fixture.connection();
        fixture.write("a.md", "---\nid: STORY-001\nparent: STORY-002\n---\nA");
        fixture.write("b.md", "---\nid: STORY-002\nparent: STORY-001\n---\nB");
        assert!(tree(&collect(&fixture.0).unwrap())
            .unwrap_err()
            .starts_with("REQUIREMENT_CYCLE"));
        assert_eq!(count_old(&conn), 1);
        fixture.write("b.md", "---\nid: STORY-001\n---\nB");
        assert!(tree(&collect(&fixture.0).unwrap())
            .unwrap_err()
            .starts_with("REQUIREMENT_DUPLICATE"));
        assert_eq!(count_old(&conn), 1);
        fixture.write("a.md", "---\nid: STORY-001\n---\nA");
        fixture.write("b.md", &"x".repeat(1024 * 1024 + 1));
        assert!(collect(&fixture.0)
            .err()
            .unwrap()
            .starts_with("REQUIREMENT_FILE_LIMIT"));
        assert_eq!(count_old(&conn), 1);
    }
    #[test]
    fn bug023_scope_missing_and_errors_are_distinct_and_budget_is_explicit() {
        let fixture = Fixture::new();
        let missing = fixture.0.join("missing");
        std::fs::create_dir(&missing).unwrap();
        assert!(collect(&missing).unwrap().is_empty());
        std::fs::write(missing.join("docs"), "not directory").unwrap();
        assert!(collect(&missing)
            .err()
            .unwrap()
            .starts_with("REQUIREMENTS_PATH_INVALID"));
        assert!(response_budget(&"x".repeat(MAX_RESPONSE + 1))
            .unwrap_err()
            .starts_with("REQUIREMENTS_RESPONSE_LIMIT"));
    }
    #[test]
    fn bug023_same_project_scan_is_rejected_and_permit_is_released() {
        let id = format!("bug023-{}", uuid::Uuid::new_v4());
        let permit = project_slot(&id).unwrap();
        assert!(project_slot(&id).err().unwrap().starts_with("BUSY_RETRY"));
        drop(permit);
        assert!(project_slot(&id).is_ok());
    }
    #[cfg(windows)]
    #[test]
    fn bug023_junction_is_rejected_before_source_read() {
        let fixture = Fixture::new();
        let outside = Fixture::new();
        outside.write("STORY-999.md", "---\nid: STORY-999\n---\noutside");
        let link = fixture.0.join("docs/Plan/linked");
        let status = std::process::Command::new("cmd")
            .args(["/C", "mklink", "/J"])
            .arg(link.to_string_lossy().replace('/', "\\"))
            .arg(
                outside
                    .0
                    .join("docs/Plan/Story")
                    .to_string_lossy()
                    .replace('/', "\\"),
            )
            .output()
            .unwrap();
        assert!(status.status.success(), "测试夹具junction建立失败");
        assert!(collect(&fixture.0)
            .err()
            .unwrap()
            .starts_with("REQUIREMENTS_PATH_LINK"));
        std::fs::remove_dir(&link).unwrap();
    }
}
