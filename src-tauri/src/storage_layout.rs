//! 项目数据统一放在数据目录下，按类别分文件夹。
//! 默认是安装目录的 data；设置里改位置后写入 storage-root.txt，下次启动和后续写入都走新位置。

use std::fs;
use std::io::Write;
use std::path::{Path, PathBuf};
use std::sync::OnceLock;

/// CR-201：系统默认项目的独立存储分类（`<数据根>/default-project`）。
pub const DEFAULT_PROJECT_CATEGORY: &str = "default-project";

pub const CATEGORIES: &[&str] = &[
    "db",
    "knowledge",
    "recycle",
    "index",
    "examples",
    "chat",
    "skills",
    "mcp",
    "secrets",
    "avatar",
    "logs",
    "editor",
    "git",
    "office",
    "semantic-model",
    "generated-images",
    "browser",
    DEFAULT_PROJECT_CATEGORY,
];

/// 启动前一次性确定现有测试模式；不在解析旧迁移来源后才决定隔离。
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub(crate) enum StartupMode {
    Product,
    Smoke { keep_db: bool },
}

impl StartupMode {
    pub(crate) fn from_env() -> Self {
        Self::from_values(
            std::env::var("TAURI_SMOKE").ok().as_deref(),
            std::env::var("SMOKE_KEEP_DB").ok().as_deref(),
        )
    }

    fn from_values(smoke: Option<&str>, keep_db: Option<&str>) -> Self {
        // 保持原 is_ok() 语义：任何有效字符串（含空串、0）均开启 smoke。
        if smoke.is_some() {
            Self::Smoke {
                keep_db: keep_db == Some("1"),
            }
        } else {
            Self::Product
        }
    }

    pub(crate) fn is_smoke(self) -> bool {
        matches!(self, Self::Smoke { .. })
    }

    /// 只选择并按既有规则清理测试库；调用方仍负责分类建目录及 db::init。
    pub(crate) fn prepare_database(self, root: &Path) -> PathBuf {
        let db_file = if self.is_smoke() {
            "workbench-smoke.db"
        } else {
            "workbench.db"
        };
        let path = root.join("db").join(db_file);
        if matches!(self, Self::Smoke { keep_db: false }) {
            // 删除顺序及忽略错误与旧 setup 一致，不触碰产品库或其它文件。
            let _ = fs::remove_file(&path);
            let _ = fs::remove_file(root.join("db").join("workbench-smoke.db-shm"));
            let _ = fs::remove_file(root.join("db").join("workbench-smoke.db-wal"));
        }
        path
    }
}

/// 来源必须惰性传入：smoke 在读取 previous 指针／系统 Known Folder 前返回。
/// 产品模式保持原 previous > legacy 次序，并复用同步核心迁移与后台清单。
pub(crate) fn migrate_startup_sources<P, L>(
    mode: StartupMode,
    root: &Path,
    previous: P,
    legacy: L,
) -> Vec<(PathBuf, PathBuf)>
where
    P: FnOnce() -> Option<PathBuf>,
    L: FnOnce() -> Option<PathBuf>,
{
    if mode.is_smoke() {
        return Vec::new();
    }
    let mut deferred = Vec::new();
    if let Some(previous) = previous() {
        if previous.as_path() != root {
            deferred.extend(migrate_on_startup(&previous, root));
        }
    }
    if let Some(legacy) = legacy() {
        if legacy.as_path() != root {
            if let Some(fingerprint) = legacy_source_fingerprint(&legacy, root) {
                if !legacy_migration_already_done(root, &fingerprint) {
                    let legacy_pending = migrate_on_startup(&legacy, root);
                    if legacy_pending.is_empty() {
                        record_legacy_migration_done(root, &fingerprint);
                    }
                    deferred.extend(legacy_pending);
                }
            }
        }
    }
    deferred
}

/// CR-165：计算旧应用数据目录的轻量顶层时间戳指纹（仅 `stat` 根目录与 17 个分类目录，不递归子树）。
/// 若目录不存在或与 `root` 相同则返回 `None`，绝不在目标 `root` 留下额外文件。
fn legacy_source_fingerprint(legacy: &Path, root: &Path) -> Option<String> {
    let canon_legacy = legacy.canonicalize().ok()?;
    let canon_root = root.canonicalize().ok()?;
    if canon_legacy == canon_root {
        return None;
    }
    let stamp_of = |p: &Path| -> u64 {
        fs::symlink_metadata(p)
            .ok()
            .and_then(|m| m.modified().ok())
            .and_then(|t| t.duration_since(std::time::UNIX_EPOCH).ok())
            .map(|d| d.as_secs())
            .unwrap_or(0)
    };
    let mut acc = format!(
        "v1|{}|root={}",
        canon_legacy.display(),
        stamp_of(&canon_legacy)
    );
    for &cat in CATEGORIES {
        let sub = canon_legacy.join(cat);
        let st = stamp_of(&sub);
        if st > 0 {
            acc.push_str(&format!("|{cat}={st}"));
        }
    }
    Some(acc)
}

fn legacy_migration_marker_path(root: &Path) -> PathBuf {
    root.join("logs").join(".legacy-migrated-v1")
}

fn legacy_migration_already_done(root: &Path, fingerprint: &str) -> bool {
    fs::read_to_string(legacy_migration_marker_path(root))
        .map(|saved| saved.lines().any(|line| line == fingerprint))
        .unwrap_or(false)
}

fn record_legacy_migration_done(root: &Path, fingerprint: &str) {
    let marker = legacy_migration_marker_path(root);
    if let Some(parent) = marker.parent() {
        let _ = fs::create_dir_all(parent);
    }
    let mut existing = fs::read_to_string(&marker).unwrap_or_default();
    if !existing.lines().any(|line| line == fingerprint) {
        if !existing.is_empty() && !existing.ends_with('\n') {
            existing.push('\n');
        }
        existing.push_str(fingerprint);
        existing.push('\n');
        let _ = fs::write(&marker, existing);
    }
}

/// 本次进程实际使用的数据根：启动时确定一次，运行期间切换位置只在下次启动生效，
/// 避免数据库连接仍指向旧库、新写入却落到新根的分叉状态。
static ACTIVE: OnceLock<PathBuf> = OnceLock::new();

pub(crate) fn bind_stdio_root(data_dir: &Path) -> Result<(), String> {
    if !data_dir.is_absolute() {
        return Err("MCP 工作台数据目录必须使用绝对路径".into());
    }
    if ACTIVE.get_or_init(|| data_dir.to_path_buf()) != data_dir {
        return Err("MCP 工作台数据目录与已绑定目录不同".into());
    }
    Ok(())
}

pub fn root() -> Result<PathBuf, String> {
    let chosen = active_root()?;
    fs::create_dir_all(&chosen)
        .map_err(|e| format!("无法创建数据存储目录 {}：{e}", chosen.display()))?;
    Ok(chosen)
}

/// 只解析本进程根，不要求目录已创建或可写；设置页不能因为创建失败丢失路径。
pub fn active_root() -> Result<PathBuf, String> {
    if let Some(path) = ACTIVE.get() {
        return Ok(path.clone());
    }
    let dir = configured_root()?;
    // 并发首调用时以先写入者为准，保持全进程同一根。
    Ok(ACTIVE.get_or_init(|| dir).clone())
}

fn default_root_from_exe(exe: &Path) -> Result<PathBuf, String> {
    if !exe.is_absolute() {
        return Err("应用程序位置不是绝对路径".into());
    }
    Ok(exe.parent().ok_or("应用程序目录不可用")?.join("data"))
}

/// 安装版和免安装版都以实际可执行文件所在目录为准，不在读取时创建目录。
pub fn default_root() -> Result<PathBuf, String> {
    let exe = std::env::current_exe().map_err(|e| format!("无法定位应用程序目录：{e}"))?;
    default_root_from_exe(&exe)
}

/// 配置指向的数据根（偏好值）；下次启动才成为实际根。
pub fn configured_root() -> Result<PathBuf, String> {
    if let Some(custom) = read_pointer()? {
        return Ok(custom);
    }
    default_root()
}

pub fn category(name: &str) -> Result<PathBuf, String> {
    let dir = root()?.join(name);
    fs::create_dir_all(&dir).map_err(|e| format!("无法创建数据目录 {}：{e}", dir.display()))?;
    Ok(dir)
}

pub fn write_pointer(path: Option<&Path>) -> Result<(), String> {
    let exe = std::env::current_exe().map_err(|e| format!("无法定位安装目录：{e}"))?;
    let pointer = exe
        .parent()
        .ok_or("安装目录不可用")?
        .join("storage-root.txt");
    match path {
        None => {
            // 回到默认根：把当前自定义根记为迁移来源，重启时搬到默认位置。
            if let Some(current) = read_pointer()? {
                let _ = fs::write(
                    pointer.with_extension("prev.txt"),
                    current.to_string_lossy().as_bytes(),
                );
            } else {
                let _ = fs::remove_file(pointer.with_extension("prev.txt"));
            }
            let _ = fs::remove_file(pointer);
            Ok(())
        }
        Some(path) => {
            // 换根时旧根记入 prev.txt；实际搬移与生效在下次启动（数据库未打开）时执行。
            if let Ok(current) = active_root() {
                if current != path {
                    let _ = fs::write(
                        pointer.with_extension("prev.txt"),
                        current.to_string_lossy().as_bytes(),
                    );
                }
            }
            fs::write(pointer, path.to_string_lossy().as_bytes())
                .map_err(|e| format!("无法记录数据存储位置：{e}"))
        }
    }
}

/// 配置已改，但本次进程仍在旧根上运行（需要重启才迁到新位置）。
pub fn restart_required() -> bool {
    match (ACTIVE.get(), read_pointer()) {
        (Some(active), Ok(Some(wanted))) => *active != wanted,
        (Some(_), Ok(None)) => configured_root()
            .map(|dir| ACTIVE.get() != Some(&dir))
            .unwrap_or(false),
        _ => false,
    }
}

/// 上一次使用的数据根（切换位置后由启动流程迁往新根）。
pub fn previous_root() -> Option<PathBuf> {
    let exe = std::env::current_exe().ok()?;
    let prev = exe.parent()?.join("storage-root.prev.txt");
    let text = fs::read_to_string(prev).ok()?;
    let path = PathBuf::from(text.trim());
    if path.as_os_str().is_empty() || !path.is_absolute() {
        return None;
    }
    Some(path)
}

fn read_pointer() -> Result<Option<PathBuf>, String> {
    let exe = std::env::current_exe().map_err(|e| format!("无法定位安装目录：{e}"))?;
    let pointer = exe
        .parent()
        .ok_or("安装目录不可用")?
        .join("storage-root.txt");
    let text = match fs::read_to_string(&pointer) {
        Ok(text) => text,
        Err(e) if e.kind() == std::io::ErrorKind::NotFound => return Ok(None),
        Err(e) => return Err(format!("无法读取数据存储位置 {}：{e}", pointer.display())),
    };
    let path = PathBuf::from(text.trim());
    if path.as_os_str().is_empty() || !path.is_absolute() {
        return Ok(None);
    }
    Ok(Some(path))
}

/// 启动时同步迁移的核心类别（体量小，数据库必须在其中完成）。
/// 大类 `chat/<cli>-profiles`（可达数 GB）不在这里搬，交给后台续传。
fn migrate_core(legacy: &Path, root: &Path) {
    if legacy == root {
        return;
    }
    let _ = fs::create_dir_all(root);
    merge_path(&legacy.join("skills"), &root.join("skills"));
    merge_path(&legacy.join("avatar"), &root.join("avatar"));
    merge_path(&legacy.join("examples"), &root.join("examples"));
    merge_path(&legacy.join("editor-operations"), &root.join("editor"));
    merge_path(&legacy.join("kb-recycle"), &root.join("recycle"));
    merge_path(&legacy.join("kb-index"), &root.join("index"));
    for (source, category, target) in [
        ("smoke", "logs", "smoke"),
        ("secrets.json", "secrets", "secrets.json"),
        ("server-secrets.json", "secrets", "server-secrets.json"),
        ("git-credentials", "git", "git-credentials"),
        ("office-demo", "office", "office-demo"),
    ] {
        let dir = root.join(category);
        if plain_directory_or_missing(&dir) {
            merge_path(&legacy.join(source), &dir.join(target));
        }
    }
    merge_path(
        &legacy.join("generated-images"),
        &root.join("generated-images"),
    );
    let db = root.join("db");
    if plain_directory_or_missing(&db) {
        for name in [
            "workbench.db",
            "workbench.db-wal",
            "workbench.db-shm",
            "workbench-smoke.db",
            "workbench-smoke.db-wal",
            "workbench-smoke.db-shm",
        ] {
            merge_path(&legacy.join(name), &db.join(name));
        }
    }
}

/// 待后台续传的 CLI 会话线程存储：`<legacy>/<cli>-profiles` → `<root>/chat/<cli>-profiles`。
/// 单目录可达数 GB，跨盘复制耗时以分钟计，不能放在启动同步路径上。
pub fn deferred_profile_pairs(legacy: &Path, root: &Path) -> Vec<(PathBuf, PathBuf)> {
    let chat = root.join("chat");
    if legacy == root || !plain_directory_or_missing(&chat) {
        return Vec::new();
    }
    let mut pairs = Vec::new();
    if let Ok(entries) = fs::read_dir(legacy) {
        for entry in entries.flatten() {
            let name = entry.file_name().to_string_lossy().to_string();
            let from = entry.path();
            let to = chat.join(&name);
            if name.ends_with("-profiles")
                && safe_merge_pair(&from, &to).is_some_and(|meta| meta.is_dir())
            {
                pairs.push((from, to));
            }
        }
    }
    pairs
}

/// 启动迁移兼容已分类的数据根，以及旧系统应用数据目录的扁平布局。
/// 数据库在打开连接前迁入；两种来源的会话存储均留给后台，避免 BUG-001 阻塞窗口。
pub fn migrate_on_startup(source: &Path, root: &Path) -> Vec<(PathBuf, PathBuf)> {
    let Ok(source) = source.canonicalize() else {
        return Vec::new();
    };
    let Ok(root) = root.canonicalize() else {
        return Vec::new();
    };
    if source == root {
        return Vec::new();
    }
    let started = std::time::Instant::now();
    let mut pending = Vec::new();
    // 已分类数据保留相对路径；旧布局按历史映射补缺，不覆盖已落位的文件。
    for &category in CATEGORIES {
        let from = source.join(category);
        let to = root.join(category);
        if !safe_merge_pair(&from, &to).is_some_and(|meta| meta.is_dir()) {
            continue;
        }
        if category == "chat" {
            pending.push((from, to));
        } else {
            merge_path(&from, &to);
        }
    }
    migrate_core(&source, &root);
    pending.extend(deferred_profile_pairs(&source, &root));
    log_startup(
        &root,
        &format!(
            "sync migrate from {} finished in {} ms; deferred chat dirs: {}",
            source.display(),
            started.elapsed().as_millis(),
            pending.len()
        ),
    );
    pending
}

/// 启动全量同步迁移（含会话存储）。启动路径已改为 `migrate_on_startup` + 后台续传，
/// 本函数保留给测试与需要一次做完的调用方。
pub fn migrate_legacy(legacy: &Path, root: &Path) {
    if legacy == root {
        return;
    }
    migrate_core(legacy, root);
    for (from, to) in deferred_profile_pairs(legacy, root) {
        merge_path(&from, &to);
    }
}

/// 后台续传会话存储：不阻塞窗口；中途退出后，下次启动会继续补齐未复制完的文件。
pub fn spawn_deferred_migration(root: PathBuf, pending: Vec<(PathBuf, PathBuf)>) {
    if pending.is_empty() {
        return;
    }
    std::thread::spawn(move || {
        let started = std::time::Instant::now();
        for (from, to) in &pending {
            let one = std::time::Instant::now();
            merge_path(from, to);
            log_startup(
                &root,
                &format!(
                    "deferred migrate {} -> {} finished in {} ms",
                    from.display(),
                    to.display(),
                    one.elapsed().as_millis()
                ),
            );
        }
        log_startup(
            &root,
            &format!(
                "deferred migrate all finished in {} ms ({} dirs)",
                started.elapsed().as_millis(),
                pending.len()
            ),
        );
    });
}

fn is_reparse_point(meta: &fs::Metadata) -> bool {
    #[cfg(windows)]
    {
        use std::os::windows::fs::MetadataExt;
        // Windows junction 不是普通目录，也不可被迁移遍历。
        if meta.file_attributes() & 0x400 != 0 {
            return true;
        }
    }
    meta.file_type().is_symlink()
}

fn plain_directory_or_missing(path: &Path) -> bool {
    match fs::symlink_metadata(path) {
        Ok(meta) => meta.is_dir() && !is_reparse_point(&meta),
        Err(e) => e.kind() == std::io::ErrorKind::NotFound,
    }
}

fn safe_merge_pair(from: &Path, to: &Path) -> Option<fs::Metadata> {
    // 启动入口先解析两个根的真实路径，路径前缀检查防止源/目标重叠后递归进入自己。
    if from.starts_with(to) || to.starts_with(from) {
        return None;
    }
    let source = fs::symlink_metadata(from).ok()?;
    if is_reparse_point(&source) {
        return None;
    }
    match fs::symlink_metadata(to) {
        Ok(target) if is_reparse_point(&target) => None,
        Ok(_) => Some(source),
        Err(error) if error.kind() == std::io::ErrorKind::NotFound => Some(source),
        Err(_) => None,
    }
}

/// 合并式迁移：源不存在跳过；目标已存在跳过（不覆盖）；目录递归逐项合并。
/// 与「目标目录存在就整目录跳过」不同，中断后再执行会补齐缺失文件（BUG-001 半份数据）。
pub fn merge_path(from: &Path, to: &Path) {
    let Some(source) = safe_merge_pair(from, to) else {
        return;
    };
    if source.is_file() {
        if to.exists() {
            return;
        }
        if let Some(parent) = to.parent() {
            let _ = fs::create_dir_all(parent);
        }
        if fs::rename(from, to).is_err() {
            let _ = fs::copy(from, to);
        }
        return;
    }
    if !source.is_dir() {
        return;
    }
    if let Some(parent) = to.parent() {
        let _ = fs::create_dir_all(parent);
    }
    if fs::create_dir_all(to).is_err() {
        return;
    }
    let Ok(entries) = fs::read_dir(from) else {
        return;
    };
    for entry in entries.flatten() {
        merge_path(&entry.path(), &to.join(entry.file_name()));
    }
}

/// 启动期日志：追加到 `<root>/logs/startup.log`，记录迁移耗时与结果，失败不影响启动。
pub fn log_startup(root: &Path, line: &str) {
    let dir = root.join("logs");
    if !plain_directory_or_missing(&dir) {
        return;
    }
    let _ = fs::create_dir_all(&dir);
    let log = dir.join("startup.log");
    if fs::symlink_metadata(&log).is_ok_and(|meta| !meta.is_file() || is_reparse_point(&meta)) {
        return;
    }
    let stamp = chrono::Local::now().format("%Y-%m-%d %H:%M:%S%.3f");
    if let Ok(mut file) = fs::OpenOptions::new().create(true).append(true).open(log) {
        let _ = writeln!(file, "{stamp} {line}");
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    // V10-ISO-01: these tests exercise the production policy and migration code.
    // All newly introduced fixtures stay below the proposal's own write tree.
    struct IsolationFixture(PathBuf);

    impl IsolationFixture {
        fn new(tag: &str) -> Self {
            let workspace = Path::new(env!("CARGO_MANIFEST_DIR")).parent().unwrap();
            let dir = workspace
                .join("docs/tmp/CR111-feat001-smoke-isolation-source-proposal/test-runs")
                .join(format!("{tag}-{}", uuid::Uuid::new_v4()));
            fs::create_dir_all(&dir).unwrap();
            Self(dir.canonicalize().unwrap())
        }

        fn directory(&self, name: &str) -> PathBuf {
            let dir = self.0.join(name);
            fs::create_dir_all(&dir).unwrap();
            dir
        }
    }

    impl Drop for IsolationFixture {
        fn drop(&mut self) {
            // Only this test's freshly created UUID subtree is removed.
            let _ = fs::remove_dir_all(&self.0);
        }
    }

    fn isolation_write(root: &Path, relative: &str, text: &str) {
        let path = root.join(relative);
        fs::create_dir_all(path.parent().unwrap()).unwrap();
        fs::write(path, text).unwrap();
    }

    fn isolation_snapshot(root: &Path) -> Vec<(PathBuf, Vec<u8>)> {
        fn visit(root: &Path, dir: &Path, files: &mut Vec<(PathBuf, Vec<u8>)>) {
            for entry in fs::read_dir(dir).unwrap() {
                let path = entry.unwrap().path();
                let meta = fs::symlink_metadata(&path).unwrap();
                assert!(
                    !is_reparse_point(&meta),
                    "synthetic fixtures cannot contain links"
                );
                if meta.is_dir() {
                    visit(root, &path, files);
                } else {
                    files.push((
                        path.strip_prefix(root).unwrap().to_path_buf(),
                        fs::read(path).unwrap(),
                    ));
                }
            }
        }
        let mut files = Vec::new();
        visit(root, root, &mut files);
        files.sort();
        files
    }

    fn isolation_create_db(path: &Path, marker: &str) {
        fs::create_dir_all(path.parent().unwrap()).unwrap();
        let conn = rusqlite::Connection::open(path).unwrap();
        conn.execute_batch("CREATE TABLE isolation_marker (payload TEXT NOT NULL);")
            .unwrap();
        conn.execute("INSERT INTO isolation_marker VALUES (?1)", [marker])
            .unwrap();
        // Leave no open connection when startup selection may delete or migrate.
        conn.close().unwrap();
    }

    fn isolation_db_marker(path: &Path) -> String {
        let conn = rusqlite::Connection::open(path).unwrap();
        conn.query_row("SELECT payload FROM isolation_marker", [], |row| row.get(0))
            .unwrap()
    }

    #[test]
    fn v10_iso_smoke_never_resolves_or_migrates_either_forbidden_source() {
        use std::cell::Cell;
        let fixture = IsolationFixture::new("zero-resolvers");
        // Synthetic forbidden sources only; never a real user path or Known Folder.
        let previous = fixture.directory("forbidden-previous");
        let legacy = fixture.directory("forbidden-legacy");
        isolation_write(&previous, "db/workbench.db", "synthetic previous database");
        isolation_write(
            &previous,
            "chat/codex-profiles/session.json",
            "synthetic previous profile",
        );
        isolation_write(&legacy, "secrets.json", "synthetic-not-a-credential");
        isolation_write(
            &legacy,
            "codex-profiles/session.json",
            "synthetic legacy profile",
        );
        let before_previous = isolation_snapshot(&previous);
        let before_legacy = isolation_snapshot(&legacy);

        for keep_db in [false, true] {
            let root = fixture.directory(if keep_db { "smoke-keep" } else { "smoke-reset" });
            isolation_write(&root, "knowledge/keep.md", "isolated local content");
            let before_root = isolation_snapshot(&root);
            let previous_calls = Cell::new(0);
            let legacy_calls = Cell::new(0);
            let pending = migrate_startup_sources(
                StartupMode::Smoke { keep_db },
                &root,
                || {
                    previous_calls.set(previous_calls.get() + 1);
                    panic!("smoke must not resolve previous, even to inspect metadata");
                },
                || {
                    legacy_calls.set(legacy_calls.get() + 1);
                    panic!("smoke must not resolve legacy/Known Folder");
                },
            );
            assert_eq!(previous_calls.get(), 0);
            assert_eq!(legacy_calls.get(), 0);
            assert!(
                pending.is_empty(),
                "no old source can enter background migration"
            );
            assert_eq!(isolation_snapshot(&root), before_root);
        }
        // These reads are by the test of its own fixture, outside the guarded call.
        assert_eq!(isolation_snapshot(&previous), before_previous);
        assert_eq!(isolation_snapshot(&legacy), before_legacy);
    }

    #[test]
    fn v10_iso_product_resolves_and_migrates_in_original_priority_order() {
        use std::cell::RefCell;
        let fixture = IsolationFixture::new("product-order");
        let previous = fixture.directory("previous");
        let legacy = fixture.directory("legacy");
        let root = fixture.directory("root");
        isolation_create_db(&previous.join("db/workbench.db"), "previous");
        isolation_create_db(&legacy.join("workbench.db"), "legacy");
        isolation_write(&previous, "knowledge/priority.md", "previous");
        isolation_write(&legacy, "knowledge/priority.md", "legacy");
        isolation_write(&previous, "skills/keep/SKILL.md", "previous");
        isolation_write(&root, "skills/keep/SKILL.md", "target");
        isolation_write(
            &legacy,
            "editor-operations/recovery.json",
            "legacy recovery",
        );
        isolation_write(&legacy, "unmanaged.txt", "must remain outside migration");
        isolation_write(
            &previous,
            "chat/codex-profiles/session.json",
            "previous profile",
        );
        isolation_write(&legacy, "claude-profiles/session.json", "legacy profile");
        let calls = RefCell::new(Vec::new());
        let pending = migrate_startup_sources(
            StartupMode::Product,
            &root,
            || {
                calls.borrow_mut().push("previous");
                Some(previous.clone())
            },
            || {
                calls.borrow_mut().push("legacy");
                // Previous core migration must already be complete before legacy resolves.
                assert_eq!(
                    isolation_db_marker(&root.join("db/workbench.db")),
                    "previous"
                );
                assert_eq!(
                    fs::read_to_string(root.join("knowledge/priority.md")).unwrap(),
                    "previous"
                );
                Some(legacy.clone())
            },
        );
        assert_eq!(*calls.borrow(), vec!["previous", "legacy"]);
        assert_eq!(
            isolation_db_marker(&root.join("db/workbench.db")),
            "previous"
        );
        assert_eq!(
            fs::read_to_string(root.join("skills/keep/SKILL.md")).unwrap(),
            "target"
        );
        assert_eq!(
            fs::read_to_string(root.join("editor/recovery.json")).unwrap(),
            "legacy recovery"
        );
        assert!(legacy.join("unmanaged.txt").is_file());
        assert!(!root.join("unmanaged.txt").exists());
        assert_eq!(
            pending,
            vec![
                (previous.join("chat"), root.join("chat")),
                (
                    legacy.join("claude-profiles"),
                    root.join("chat/claude-profiles")
                ),
            ]
        );
        assert!(
            !root.join("chat").exists(),
            "core sync cannot transfer profiles"
        );
        // Execute the same merge operation used by the existing background worker.
        for (from, to) in pending {
            merge_path(&from, &to);
        }
        assert_eq!(
            fs::read_to_string(root.join("chat/codex-profiles/session.json")).unwrap(),
            "previous profile"
        );
        assert_eq!(
            fs::read_to_string(root.join("chat/claude-profiles/session.json")).unwrap(),
            "legacy profile"
        );
    }

    #[test]
    fn v10_iso_product_without_previous_migrates_legacy_before_opening_selected_db() {
        let fixture = IsolationFixture::new("legacy-fallback");
        let legacy = fixture.directory("legacy");
        let root = fixture.directory("root");
        isolation_create_db(&legacy.join("workbench.db"), "legacy fallback");
        isolation_write(&legacy, "secrets.json", "synthetic-not-a-credential");
        assert!(migrate_startup_sources(
            StartupMode::Product,
            &root,
            || None,
            || Some(legacy.clone())
        )
        .is_empty());
        // The product selection is made only after migration, as in setup.
        let selected = StartupMode::Product.prepare_database(&root);
        assert_eq!(isolation_db_marker(&selected), "legacy fallback");
        assert_eq!(
            fs::read_to_string(root.join("secrets/secrets.json")).unwrap(),
            "synthetic-not-a-credential"
        );
        assert!(
            !legacy.join("workbench.db").exists(),
            "same-volume move avoids two divergent databases"
        );
    }

    #[test]
    fn v10_iso_product_restart_resumes_profiles_without_overwriting() {
        let fixture = IsolationFixture::new("restart-resume");
        let previous = fixture.directory("previous");
        let root = fixture.directory("root");
        isolation_write(&previous, "chat/codex-profiles/keep.json", "source");
        isolation_write(&previous, "chat/codex-profiles/missing.json", "missing");
        let first = migrate_startup_sources(
            StartupMode::Product,
            &root,
            || Some(previous.clone()),
            || None,
        );
        assert_eq!(first, vec![(previous.join("chat"), root.join("chat"))]);
        // Simulate interruption after a partial copy, then another startup.
        isolation_write(&root, "chat/codex-profiles/keep.json", "target");
        for (from, to) in migrate_startup_sources(
            StartupMode::Product,
            &root,
            || Some(previous.clone()),
            || None,
        ) {
            merge_path(&from, &to);
        }
        assert_eq!(
            fs::read_to_string(root.join("chat/codex-profiles/keep.json")).unwrap(),
            "target"
        );
        assert_eq!(
            fs::read_to_string(root.join("chat/codex-profiles/missing.json")).unwrap(),
            "missing"
        );
        for (from, to) in migrate_startup_sources(
            StartupMode::Product,
            &root,
            || Some(previous.clone()),
            || None,
        ) {
            merge_path(&from, &to);
        }
        assert_eq!(
            fs::read_to_string(root.join("chat/codex-profiles/keep.json")).unwrap(),
            "target"
        );
    }

    #[test]
    fn v10_iso_product_handles_same_missing_and_unresolved_sources() {
        use std::cell::Cell;
        let fixture = IsolationFixture::new("product-empty");
        let root = fixture.directory("root");
        isolation_write(&root, "db/workbench.db", "same-root sentinel");
        let before = isolation_snapshot(&root);
        let legacy_calls = Cell::new(0);
        assert!(migrate_startup_sources(
            StartupMode::Product,
            &root,
            || Some(root.clone()),
            || {
                legacy_calls.set(legacy_calls.get() + 1);
                Some(fixture.0.join("missing"))
            }
        )
        .is_empty());
        assert_eq!(
            legacy_calls.get(),
            1,
            "same previous must not skip legacy resolution"
        );
        assert!(migrate_startup_sources(
            StartupMode::Product,
            &root,
            || None,
            || Some(root.clone())
        )
        .is_empty());
        assert!(migrate_startup_sources(StartupMode::Product, &root, || None, || None).is_empty());
        assert_eq!(isolation_snapshot(&root), before);
    }

    #[test]
    fn v10_iso_mode_preserves_existing_environment_value_semantics() {
        assert_eq!(
            StartupMode::from_values(None, Some("1")),
            StartupMode::Product
        );
        for smoke in ["", "0", "1", "false", "arbitrary"] {
            for keep in [None, Some(""), Some("0"), Some("true"), Some("1")] {
                assert_eq!(
                    StartupMode::from_values(Some(smoke), keep),
                    StartupMode::Smoke {
                        keep_db: keep == Some("1")
                    }
                );
            }
        }
        // No process-wide environment mutation: these tests remain parallel-safe.
    }

    #[test]
    fn v10_iso_smoke_reset_clears_only_smoke_database_and_sidecars() {
        let fixture = IsolationFixture::new("reset");
        let root = fixture.directory("root");
        isolation_create_db(&root.join("db/workbench-smoke.db"), "discard");
        isolation_create_db(&root.join("db/workbench.db"), "product");
        for name in [
            "workbench-smoke.db-shm",
            "workbench-smoke.db-wal",
            "workbench.db-shm",
            "workbench.db-wal",
            "unrelated.db",
        ] {
            isolation_write(&root, &format!("db/{name}"), "synthetic sidecar");
        }
        let path = StartupMode::Smoke { keep_db: false }.prepare_database(&root);
        assert_eq!(path, root.join("db/workbench-smoke.db"));
        for name in [
            "workbench-smoke.db",
            "workbench-smoke.db-shm",
            "workbench-smoke.db-wal",
        ] {
            assert!(!root.join("db").join(name).exists());
        }
        for name in [
            "workbench.db",
            "workbench.db-shm",
            "workbench.db-wal",
            "unrelated.db",
        ] {
            assert!(root.join("db").join(name).is_file());
        }
        // Delete synthetic product sidecars before using SQLite, not via production reset.
        fs::remove_file(root.join("db/workbench.db-shm")).unwrap();
        fs::remove_file(root.join("db/workbench.db-wal")).unwrap();
        assert_eq!(
            isolation_db_marker(&root.join("db/workbench.db")),
            "product"
        );
        let fresh = rusqlite::Connection::open(path).unwrap();
        let count: i64 = fresh
            .query_row(
                "SELECT count(*) FROM sqlite_master WHERE name='isolation_marker'",
                [],
                |row| row.get(0),
            )
            .unwrap();
        assert_eq!(count, 0, "reset must start a genuinely new SQLite database");
    }

    #[test]
    fn v10_iso_smoke_keep_preserves_sidecars_and_sqlite_across_reopen() {
        let fixture = IsolationFixture::new("keep");
        let root = fixture.directory("root");
        isolation_create_db(&root.join("db/workbench-smoke.db"), "resume");
        for name in ["workbench-smoke.db-shm", "workbench-smoke.db-wal"] {
            isolation_write(&root, &format!("db/{name}"), "synthetic sidecar");
        }
        let before = isolation_snapshot(&root);
        let mode = StartupMode::Smoke { keep_db: true };
        let path = mode.prepare_database(&root);
        assert_eq!(path, root.join("db/workbench-smoke.db"));
        assert_eq!(
            isolation_snapshot(&root),
            before,
            "keep cannot touch any database bytes"
        );
        // Synthetic sidecars are only sentinels; do not ask SQLite to parse them.
        fs::remove_file(root.join("db/workbench-smoke.db-shm")).unwrap();
        fs::remove_file(root.join("db/workbench-smoke.db-wal")).unwrap();
        assert_eq!(isolation_db_marker(&path), "resume");
        let conn = rusqlite::Connection::open(&path).unwrap();
        conn.execute("UPDATE isolation_marker SET payload='after restart'", [])
            .unwrap();
        conn.close().unwrap();
        assert_eq!(
            isolation_db_marker(&mode.prepare_database(&root)),
            "after restart"
        );
    }

    #[test]
    fn v10_iso_product_database_selection_does_not_clear_any_database() {
        let fixture = IsolationFixture::new("product-database");
        let root = fixture.directory("root");
        isolation_create_db(&root.join("db/workbench.db"), "product");
        isolation_create_db(&root.join("db/workbench-smoke.db"), "smoke");
        let before = isolation_snapshot(&root);
        let path = StartupMode::Product.prepare_database(&root);
        assert_eq!(path, root.join("db/workbench.db"));
        assert_eq!(isolation_snapshot(&root), before);
        assert_eq!(isolation_db_marker(&path), "product");
        assert_eq!(
            isolation_db_marker(&root.join("db/workbench-smoke.db")),
            "smoke"
        );
    }

    #[test]
    fn v10_iso_smoke_reset_with_absent_database_is_idempotent() {
        let fixture = IsolationFixture::new("absent-database");
        let root = fixture.directory("root");
        let mode = StartupMode::Smoke { keep_db: false };
        assert_eq!(
            mode.prepare_database(&root),
            root.join("db/workbench-smoke.db")
        );
        assert_eq!(
            mode.prepare_database(&root),
            root.join("db/workbench-smoke.db")
        );
        assert!(
            !root.join("db").exists(),
            "selection must not invent directory setup"
        );
    }

    #[test]
    fn cr108_default_path_is_known_before_creation_for_install_and_portable() {
        let base =
            std::env::temp_dir().join(format!("cr108-路径 with spaces-{}", uuid::Uuid::new_v4()));
        for folder in ["installed", "portable"] {
            let exe = base.join(folder).join("NestCraft.exe");
            let resolved = default_root_from_exe(&exe).unwrap();
            assert_eq!(resolved, base.join(folder).join("data"));
            assert!(resolved.is_absolute());
            assert!(!base.exists(), "解析路径不应创建目录");
        }
        assert!(default_root_from_exe(Path::new("NestCraft.exe")).is_err());
    }

    fn temp_dir(tag: &str) -> PathBuf {
        let base =
            std::fs::canonicalize(std::env::temp_dir()).unwrap_or_else(|_| std::env::temp_dir());
        let dir = base.join(format!("nc-storage-{tag}-{}", uuid::Uuid::new_v4()));
        fs::create_dir_all(&dir).unwrap();
        dir
    }

    #[test]
    fn cr108_categorized_root_switch_migrates_db_and_managed_files_before_deferring_chat() {
        let fixture = temp_dir("cr108-switch");
        let previous = fixture.join("original data");
        let root = fixture.join("自定义 data");
        fs::create_dir_all(previous.join("db")).unwrap();
        fs::create_dir_all(root.join("knowledge")).unwrap();
        let db = rusqlite::Connection::open(previous.join("db/workbench.db")).unwrap();
        db.execute_batch(
            "CREATE TABLE fixture (payload TEXT); INSERT INTO fixture VALUES ('original');",
        )
        .unwrap();
        drop(db);
        for (file, payload) in [
            ("knowledge/first.md", "existing copy"),
            ("knowledge/new.md", "previous data"),
            ("secrets/secrets.json", "synthetic secret"),
            ("logs/keep.log", "previous log"),
            ("chat/codex-profiles/session/partial.json", "session data"),
            ("chat/codex-profiles/session/missing.json", "deferred data"),
            ("unmanaged/archive.txt", "outside categories"),
        ] {
            let file = previous.join(file);
            fs::create_dir_all(file.parent().unwrap()).unwrap();
            fs::write(file, payload).unwrap();
        }
        fs::write(root.join("knowledge/first.md"), "target copy").unwrap();

        let pending = migrate_on_startup(&previous, &root);
        assert_eq!(pending, vec![(previous.join("chat"), root.join("chat"))]);
        assert!(!root.join("chat").exists(), "聊天大目录不在同步启动路径");
        let db = rusqlite::Connection::open(root.join("db/workbench.db")).unwrap();
        let payload: String = db
            .query_row("SELECT payload FROM fixture", [], |row| row.get(0))
            .unwrap();
        assert_eq!(payload, "original");
        drop(db);
        assert_eq!(
            fs::read_to_string(root.join("knowledge/first.md")).unwrap(),
            "target copy"
        );
        assert_eq!(
            fs::read_to_string(root.join("knowledge/new.md")).unwrap(),
            "previous data"
        );
        assert_eq!(
            fs::read_to_string(root.join("secrets/secrets.json")).unwrap(),
            "synthetic secret"
        );
        assert_eq!(
            fs::read_to_string(root.join("logs/keep.log")).unwrap(),
            "previous log"
        );
        assert!(previous.join("unmanaged/archive.txt").is_file());
        assert!(!root.join("unmanaged").exists());

        fs::create_dir_all(root.join("chat/codex-profiles/session")).unwrap();
        fs::write(
            root.join("chat/codex-profiles/session/partial.json"),
            "keep partial",
        )
        .unwrap();
        for (from, to) in migrate_on_startup(&previous, &root) {
            merge_path(&from, &to);
        }
        assert_eq!(
            fs::read_to_string(root.join("chat/codex-profiles/session/partial.json")).unwrap(),
            "keep partial"
        );
        assert_eq!(
            fs::read_to_string(root.join("chat/codex-profiles/session/missing.json")).unwrap(),
            "deferred data"
        );
        let _ = fs::remove_dir_all(&fixture);
    }

    #[test]
    fn cr108_categorized_switch_skips_self_and_recursive_category() {
        let previous = temp_dir("cr108-overlap");
        let root = previous.join("knowledge/new-root");
        fs::create_dir_all(&root).unwrap();
        fs::write(previous.join("knowledge/keep.md"), "do not traverse").unwrap();
        fs::create_dir_all(previous.join("skills")).unwrap();
        fs::write(previous.join("skills/SKILL.md"), "safe category").unwrap();
        assert!(migrate_on_startup(&previous, &previous.join("knowledge/..")).is_empty());
        assert!(previous.join("skills/SKILL.md").is_file());
        assert!(migrate_on_startup(&previous, &root).is_empty());
        assert!(!root.join("knowledge").exists());
        assert!(previous.join("knowledge/keep.md").is_file());
        assert!(root.join("skills/SKILL.md").is_file());
        let _ = fs::remove_dir_all(&previous);
    }

    #[test]
    fn migrate_legacy_sorts_categories_and_never_overwrites() {
        let legacy = temp_dir("legacy");
        let root = temp_dir("root");
        fs::create_dir_all(legacy.join("skills/demo")).unwrap();
        fs::write(legacy.join("skills/demo/SKILL.md"), "skill").unwrap();
        fs::write(legacy.join("secrets.json"), "{\"k\":\"v\"}").unwrap();
        fs::write(legacy.join("server-secrets.json"), "{}").unwrap();
        fs::write(legacy.join("workbench.db"), "db-bytes").unwrap();
        fs::create_dir_all(legacy.join("codex-profiles")).unwrap();
        fs::write(legacy.join("codex-profiles/thread.json"), "t").unwrap();
        fs::create_dir_all(legacy.join("kb-index")).unwrap();
        fs::write(legacy.join("kb-index/meta"), "i").unwrap();
        fs::create_dir_all(legacy.join("smoke")).unwrap();
        fs::write(legacy.join("smoke/report.md"), "r").unwrap();

        // 已有同名目标必须保留，不得被旧数据覆盖。
        fs::create_dir_all(root.join("skills/demo")).unwrap();
        fs::write(root.join("skills/demo/SKILL.md"), "newer").unwrap();

        migrate_legacy(&legacy, &root);

        assert_eq!(
            fs::read_to_string(root.join("skills/demo/SKILL.md")).unwrap(),
            "newer"
        );
        assert_eq!(
            fs::read_to_string(root.join("secrets/secrets.json")).unwrap(),
            "{\"k\":\"v\"}"
        );
        assert!(root.join("secrets/server-secrets.json").is_file());
        assert_eq!(
            fs::read_to_string(root.join("db/workbench.db")).unwrap(),
            "db-bytes"
        );
        assert!(root.join("chat/codex-profiles/thread.json").is_file());
        assert!(root.join("index/meta").is_file());
        assert!(root.join("logs/smoke/report.md").is_file());
        assert!(
            !legacy.join("workbench.db").exists(),
            "旧库已迁走，避免下次启动读到两个库"
        );

        // 二次执行幂等：目标已存在时不再改动。
        migrate_legacy(&legacy, &root);
        assert_eq!(
            fs::read_to_string(root.join("db/workbench.db")).unwrap(),
            "db-bytes"
        );
        let _ = fs::remove_dir_all(&legacy);
        let _ = fs::remove_dir_all(&root);
    }

    #[test]
    fn migrate_on_startup_defers_profiles_and_resumes_partial_copy() {
        let legacy = temp_dir("defer-legacy");
        let root = temp_dir("defer-root");
        fs::create_dir_all(legacy.join("skills/demo")).unwrap();
        fs::write(legacy.join("skills/demo/SKILL.md"), "skill").unwrap();
        fs::create_dir_all(legacy.join("codex-profiles/sess-a")).unwrap();
        fs::write(legacy.join("codex-profiles/sess-a/thread.json"), "a").unwrap();
        fs::write(legacy.join("codex-profiles/sess-b.json"), "b").unwrap();

        let pending = migrate_on_startup(&legacy, &root);
        assert_eq!(pending.len(), 1, "会话存储进后台待迁清单");
        assert!(
            root.join("skills/demo/SKILL.md").is_file(),
            "核心数据同步迁完"
        );
        assert!(
            !root.join("chat/codex-profiles").exists(),
            "会话存储不在启动同步路径"
        );

        // 模拟上次迁移中途退出：目标只落了部分文件。
        fs::create_dir_all(root.join("chat/codex-profiles/sess-a")).unwrap();
        fs::write(root.join("chat/codex-profiles/sess-a/thread.json"), "a").unwrap();
        for (from, to) in migrate_on_startup(&legacy, &root) {
            merge_path(&from, &to);
        }
        assert_eq!(
            fs::read_to_string(root.join("chat/codex-profiles/sess-a/thread.json")).unwrap(),
            "a"
        );
        assert!(
            root.join("chat/codex-profiles/sess-b.json").is_file(),
            "中断后缺失文件被续传补齐"
        );
        let _ = fs::remove_dir_all(&legacy);
        let _ = fs::remove_dir_all(&root);
    }

    #[test]
    fn merge_path_resumes_without_overwriting_existing_files() {
        let from = temp_dir("merge-from");
        let to = temp_dir("merge-to");
        fs::create_dir_all(from.join("d")).unwrap();
        fs::write(from.join("d/keep.txt"), "old").unwrap();
        fs::write(from.join("d/missing.txt"), "new").unwrap();
        fs::create_dir_all(to.join("d")).unwrap();
        fs::write(to.join("d/keep.txt"), "current").unwrap();

        merge_path(&from, &to);

        assert_eq!(
            fs::read_to_string(to.join("d/keep.txt")).unwrap(),
            "current",
            "已有文件不覆盖"
        );
        assert_eq!(
            fs::read_to_string(to.join("d/missing.txt")).unwrap(),
            "new",
            "缺失文件补齐"
        );
        let _ = fs::remove_dir_all(&from);
        let _ = fs::remove_dir_all(&to);
    }

    #[test]
    fn migrate_legacy_leaves_unrelated_files_and_same_root_alone() {
        let legacy = temp_dir("unrelated");
        let root = temp_dir("root2");
        fs::write(legacy.join("third-party.cfg"), "keep").unwrap();
        migrate_legacy(&legacy, &root);
        assert!(
            legacy.join("third-party.cfg").is_file(),
            "不认识的来源文件不搬"
        );
        assert!(!root.join("third-party.cfg").exists());

        let same = temp_dir("same");
        fs::write(same.join("workbench.db"), "x").unwrap();
        migrate_legacy(&same, &same);
        assert!(same.join("workbench.db").is_file());
        let _ = fs::remove_dir_all(&legacy);
        let _ = fs::remove_dir_all(&root);
        let _ = fs::remove_dir_all(&same);
    }

    #[test]
    fn cr201_default_project_is_a_managed_category() {
        assert_eq!(DEFAULT_PROJECT_CATEGORY, "default-project");
        assert!(CATEGORIES.contains(&DEFAULT_PROJECT_CATEGORY));
        // 保持既有分类不缺：至少同时包含 db/knowledge/chat/office 等。
        for existing in ["db", "knowledge", "chat", "office", "browser"] {
            assert!(
                CATEGORIES.contains(&existing),
                "missing category {existing}"
            );
        }
    }

    #[test]
    fn cr201_migrate_on_startup_merges_default_project_without_overwriting() {
        let legacy = temp_dir("cr201-legacy");
        let root = temp_dir("cr201-root");
        isolation_write(&legacy, "default-project/keep.txt", "old copy");
        isolation_write(&legacy, "default-project/nested/missing.txt", "missing");
        isolation_write(&root, "default-project/keep.txt", "current copy");

        // default-project 属核心同步分类：不进后台续传清单，随迁移逐文件合并且不覆盖。
        let pending = migrate_on_startup(&legacy, &root);
        assert!(pending.is_empty(), "default-project must not be deferred");
        assert_eq!(
            fs::read_to_string(root.join("default-project/keep.txt")).unwrap(),
            "current copy",
            "已有默认项目文件不被覆盖"
        );
        assert_eq!(
            fs::read_to_string(root.join("default-project/nested/missing.txt")).unwrap(),
            "missing",
            "缺失的默认项目文件被补齐"
        );

        // 二次执行幂等：目标仍保留原内容，再次运行不报错。
        let pending_again = migrate_on_startup(&legacy, &root);
        assert!(pending_again.is_empty());
        assert_eq!(
            fs::read_to_string(root.join("default-project/keep.txt")).unwrap(),
            "current copy"
        );
        assert_eq!(
            fs::read_to_string(root.join("default-project/nested/missing.txt")).unwrap(),
            "missing"
        );
        let _ = fs::remove_dir_all(&legacy);
        let _ = fs::remove_dir_all(&root);
    }
}
