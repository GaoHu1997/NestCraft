//! FEAT-007: bounded directory snapshots and cooperative, streamed literal search.
use super::{guard, resources};
use serde::{Deserialize, Serialize};
use std::{
    collections::{HashMap, VecDeque},
    fs::{self, File, OpenOptions},
    io::{BufRead, BufReader, BufWriter, Seek, SeekFrom, Write},
    path::{Path, PathBuf},
    sync::{
        atomic::{AtomicBool, Ordering},
        Arc, Mutex, OnceLock,
    },
    time::{Duration, Instant},
};
use tauri::WebviewWindow;
const PAGE_BYTES: usize = 256 * 1024;
const SNAPSHOT_BYTES: usize = 32 * 1024 * 1024;
const SNAPSHOT_CACHE_BYTES: usize = 64 * 1024 * 1024;
const MERGE_FAN_IN: usize = 32;
const TTL: Duration = Duration::from_secs(60);
const HIDDEN: &[&str] = &["node_modules", ".git", "target", "dist"];
const TEXT_EXT: &[&str] = &[
    "md", "txt", "rs", "ts", "tsx", "js", "jsx", "json", "toml", "yaml", "yml", "css", "html",
    "py", "java", "go", "c", "h", "cpp", "sql", "sh", "vue", "xml",
];

pub(super) fn checked_path(root: &str, target: &str) -> Result<(PathBuf, PathBuf), String> {
    if !Path::new(root).is_absolute() {
        return Err("ROOT_INVALID: 项目根必须是绝对目录".into());
    }
    let root_path = fs::canonicalize(root).map_err(|e| format!("ROOT_UNAVAILABLE: {e}"))?;
    if Path::new(target)
        .components()
        .any(|p| matches!(p, std::path::Component::ParentDir))
    {
        return Err("PATH_ESCAPE: 不允许父路径穿越".into());
    }
    let requested = if Path::new(target).is_absolute() {
        PathBuf::from(target)
    } else {
        Path::new(root).join(target)
    };
    let target_path =
        fs::canonicalize(&requested).map_err(|e| format!("SOURCE_UNAVAILABLE: {e}"))?;
    if !target_path.starts_with(&root_path) {
        return Err("PATH_ESCAPE: 文件不在项目根内".into());
    }
    if reparse(&fs::symlink_metadata(&requested).map_err(|e| e.to_string())?) {
        return Err("PATH_LINK: 不读取链接或重解析点".into());
    }
    let mut p = target_path.clone();
    loop {
        if reparse(&fs::symlink_metadata(&p).map_err(|e| e.to_string())?) {
            return Err("PATH_LINK: 不读取重解析路径".into());
        }
        if p == root_path {
            break;
        }
        if !p.pop() {
            return Err("PATH_ESCAPE".into());
        }
    }
    Ok((root_path, target_path))
}
pub(super) fn reparse(meta: &fs::Metadata) -> bool {
    #[cfg(windows)]
    {
        use std::os::windows::fs::MetadataExt;
        meta.file_attributes() & 0x400 != 0
    }
    #[cfg(not(windows))]
    {
        meta.file_type().is_symlink()
    }
}
pub(super) fn fingerprint(meta: &fs::Metadata) -> String {
    format!(
        "{}:{:?}:{:?}",
        meta.len(),
        meta.modified().ok(),
        meta.created().ok()
    )
}
fn scope(window: &WebviewWindow, root: &Path) -> String {
    format!("{}\n{}", window.label(), root.display())
}

#[derive(Clone, Deserialize, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Entry {
    pub name: String,
    pub path: String,
    pub is_dir: bool,
    pub size: Option<u64>,
}
struct DiskSnapshot {
    path: PathBuf,
    root: PathBuf,
}
impl Drop for DiskSnapshot {
    fn drop(&mut self) {
        let _ = fs::remove_dir_all(&self.root);
    }
}
enum DirectoryEntries {
    Memory(Vec<Entry>),
    Disk(DiskSnapshot),
}
struct Directory {
    owner: String,
    instance_nonce: String,
    path: PathBuf,
    revision: String,
    entries: DirectoryEntries,
    touched: Instant,
    bytes: usize,
}
static DIRECTORIES: OnceLock<Mutex<HashMap<String, Directory>>> = OnceLock::new();
#[cfg(test)]
static DIRECTORY_TEST_LOCK: Mutex<()> = Mutex::new(());
#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub struct DirectoryPage {
    pub items: Vec<Entry>,
    pub next_cursor: Option<String>,
    pub directory_revision: String,
    pub complete: bool,
}
fn directory_page(
    owner: String,
    root: String,
    relative: String,
    cursor: Option<String>,
    limit: usize,
) -> Result<DirectoryPage, String> {
    directory_page_with_missing(owner, root, relative, cursor, limit, false)
}
struct TemporarySpool {
    root: PathBuf,
    retained: bool,
}
impl TemporarySpool {
    fn create() -> Result<Self, String> {
        let root = std::env::temp_dir().join(format!(
            "nestcraft-directory-pages-{}",
            uuid::Uuid::new_v4()
        ));
        fs::create_dir(&root).map_err(|e| format!("DIRECTORY_SPOOL_UNAVAILABLE: {e}"))?;
        Ok(Self {
            root,
            retained: false,
        })
    }
    fn retain(mut self) -> PathBuf {
        self.retained = true;
        self.root.clone()
    }
}
impl Drop for TemporarySpool {
    fn drop(&mut self) {
        if !self.retained {
            let _ = fs::remove_dir_all(&self.root);
        }
    }
}
fn cleanup_directory(directory: Option<Directory>) {
    drop(directory);
}
fn entry_order(left: &Entry, right: &Entry) -> std::cmp::Ordering {
    right
        .is_dir
        .cmp(&left.is_dir)
        .then_with(|| left.name.to_lowercase().cmp(&right.name.to_lowercase()))
        .then_with(|| left.path.cmp(&right.path))
}
fn write_sorted_chunk(
    root: &Path,
    index: usize,
    entries: &mut Vec<Entry>,
) -> Result<PathBuf, String> {
    entries.sort_by_cached_key(|e| (!e.is_dir, e.name.to_lowercase(), e.path.clone()));
    let path = root.join(format!("chunk-{index:05}.jsonl"));
    let file = OpenOptions::new()
        .write(true)
        .create_new(true)
        .open(&path)
        .map_err(|e| format!("DIRECTORY_SPOOL_UNAVAILABLE: {e}"))?;
    let mut writer = BufWriter::new(file);
    for entry in entries.iter() {
        serde_json::to_writer(&mut writer, entry)
            .map_err(|e| format!("DIRECTORY_SPOOL_UNAVAILABLE: {e}"))?;
        writer
            .write_all(b"\n")
            .map_err(|e| format!("DIRECTORY_SPOOL_UNAVAILABLE: {e}"))?;
    }
    writer
        .flush()
        .map_err(|e| format!("DIRECTORY_SPOOL_UNAVAILABLE: {e}"))?;
    entries.clear();
    Ok(path)
}
fn read_spool_entry(reader: &mut BufReader<File>) -> Result<Option<Entry>, String> {
    let mut line = Vec::new();
    let count = reader
        .read_until(b'\n', &mut line)
        .map_err(|e| format!("DIRECTORY_SPOOL_UNAVAILABLE: {e}"))?;
    if count == 0 {
        return Ok(None);
    }
    if line.last() == Some(&b'\n') {
        line.pop();
    }
    serde_json::from_slice(&line)
        .map(Some)
        .map_err(|e| format!("DIRECTORY_SPOOL_CORRUPT: {e}"))
}
fn merge_chunks(chunks: &[PathBuf], output: &Path) -> Result<(), String> {
    let mut readers = Vec::with_capacity(chunks.len());
    for path in chunks {
        let file = File::open(path).map_err(|e| format!("DIRECTORY_SPOOL_UNAVAILABLE: {e}"))?;
        let mut reader = BufReader::new(file);
        let first = read_spool_entry(&mut reader)?;
        readers.push((reader, first));
    }
    let file = OpenOptions::new()
        .write(true)
        .create_new(true)
        .open(output)
        .map_err(|e| format!("DIRECTORY_SPOOL_UNAVAILABLE: {e}"))?;
    let mut writer = BufWriter::new(file);
    loop {
        let next = readers
            .iter()
            .enumerate()
            .filter_map(|(index, (_, entry))| entry.as_ref().map(|entry| (index, entry)))
            .min_by(|(_, left), (_, right)| entry_order(left, right))
            .map(|(index, _)| index);
        let Some(index) = next else {
            break;
        };
        let entry = readers[index].1.take().ok_or("DIRECTORY_SPOOL_CORRUPT")?;
        serde_json::to_writer(&mut writer, &entry)
            .map_err(|e| format!("DIRECTORY_SPOOL_UNAVAILABLE: {e}"))?;
        writer
            .write_all(b"\n")
            .map_err(|e| format!("DIRECTORY_SPOOL_UNAVAILABLE: {e}"))?;
        readers[index].1 = read_spool_entry(&mut readers[index].0)?;
    }
    writer
        .flush()
        .map_err(|e| format!("DIRECTORY_SPOOL_UNAVAILABLE: {e}"))?;
    Ok(())
}
struct DirectorySnapshotBuilder {
    snapshot_bytes: usize,
    buffer: Vec<Entry>,
    buffer_bytes: usize,
    spool: Option<TemporarySpool>,
    chunks: Vec<PathBuf>,
}
impl DirectorySnapshotBuilder {
    fn new(snapshot_bytes: usize) -> Self {
        Self {
            snapshot_bytes,
            buffer: Vec::new(),
            buffer_bytes: 0,
            spool: None,
            chunks: Vec::new(),
        }
    }
    fn spill(&mut self) -> Result<(), String> {
        if self.spool.is_none() {
            self.spool = Some(TemporarySpool::create()?);
        }
        let temp = self.spool.as_ref().ok_or("DIRECTORY_SPOOL_UNAVAILABLE")?;
        let index = self.chunks.len();
        self.chunks
            .push(write_sorted_chunk(&temp.root, index, &mut self.buffer)?);
        self.buffer_bytes = 0;
        Ok(())
    }
    fn push(&mut self, entry: Entry) -> Result<(), String> {
        let cost = entry
            .name
            .len()
            .saturating_add(entry.path.len())
            .saturating_add(128);
        if !self.buffer.is_empty() && self.buffer_bytes.saturating_add(cost) > self.snapshot_bytes {
            self.spill()?;
        }
        if self.spool.is_none() && self.buffer_bytes.saturating_add(cost) > self.snapshot_bytes {
            self.spool = Some(TemporarySpool::create()?);
        }
        self.buffer.push(entry);
        self.buffer_bytes = self.buffer_bytes.saturating_add(cost);
        if self.spool.is_some() && self.buffer_bytes >= self.snapshot_bytes {
            self.spill()?;
        }
        Ok(())
    }
    fn finish(mut self) -> Result<(DirectoryEntries, usize), String> {
        let Some(workspace) = self.spool.take() else {
            self.buffer
                .sort_by_cached_key(|e| (!e.is_dir, e.name.to_lowercase(), e.path.clone()));
            let bytes = self
                .buffer
                .iter()
                .map(|entry| entry.name.len() + entry.path.len() + 128)
                .sum();
            return Ok((DirectoryEntries::Memory(self.buffer), bytes));
        };
        if !self.buffer.is_empty() {
            let index = self.chunks.len();
            self.chunks.push(write_sorted_chunk(
                &workspace.root,
                index,
                &mut self.buffer,
            )?);
        }
        let mut pass = 0usize;
        while self.chunks.len() > 1 {
            let mut next = Vec::new();
            for (group_index, group) in self.chunks.chunks(MERGE_FAN_IN).enumerate() {
                let output = workspace
                    .root
                    .join(format!("merge-{pass}-{group_index:05}.jsonl"));
                merge_chunks(group, &output)?;
                for input in group {
                    fs::remove_file(input)
                        .map_err(|e| format!("DIRECTORY_SPOOL_UNAVAILABLE: {e}"))?;
                }
                next.push(output);
            }
            self.chunks = next;
            pass += 1;
        }
        let path = self.chunks.pop().ok_or("DIRECTORY_SPOOL_CORRUPT")?;
        let root = workspace.retain();
        Ok((DirectoryEntries::Disk(DiskSnapshot { path, root }), 0))
    }
}
fn purge_expired(map: &mut HashMap<String, Directory>) {
    map.retain(|_, directory| directory.touched.elapsed() < TTL);
}
fn directory_page_with_missing(
    owner: String,
    root: String,
    relative: String,
    cursor: Option<String>,
    limit: usize,
    allow_missing: bool,
) -> Result<DirectoryPage, String> {
    directory_page_with_missing_scoped(owner, root, relative, cursor, limit, allow_missing, None)
}
fn directory_page_with_missing_scoped(
    owner: String,
    root: String,
    relative: String,
    cursor: Option<String>,
    limit: usize,
    allow_missing: bool,
    instance: Option<Arc<guard::Instance>>,
) -> Result<DirectoryPage, String> {
    let ensure_live = || -> Result<(), String> {
        if let Some(instance) = instance.as_ref() {
            guard::live(instance)?;
        }
        Ok(())
    };
    ensure_live()?;
    let rooted = guard::RootedPath::new(&root, &relative, allow_missing)?;
    rooted.verify()?;
    let target = rooted.path.clone();
    if allow_missing {
        match fs::metadata(&target) {
            Ok(meta) if !meta.is_dir() => return Err("SOURCE_UNAVAILABLE: 目标不是目录".into()),
            Ok(_) => {}
            Err(error) if error.kind() == std::io::ErrorKind::NotFound => {
                return Ok(DirectoryPage {
                    items: Vec::new(),
                    next_cursor: None,
                    directory_revision: "missing".into(),
                    complete: true,
                });
            }
            Err(error) => return Err(format!("DIRECTORY_UNREADABLE: {error}")),
        }
    }
    let revision = fingerprint(&fs::metadata(&target).map_err(|e| e.to_string())?);
    let cache = DIRECTORIES.get_or_init(Default::default);
    let (id, mut position) = if let Some(cursor) = cursor {
        let (id, offset) = cursor.rsplit_once(':').ok_or("CURSOR_INVALID")?;
        (
            id.to_string(),
            offset.parse::<usize>().map_err(|_| "CURSOR_INVALID")?,
        )
    } else {
        let mut builder = DirectorySnapshotBuilder::new(SNAPSHOT_BYTES);
        for item in fs::read_dir(&target).map_err(|e| format!("DIRECTORY_UNREADABLE: {e}"))? {
            ensure_live()?;
            let item = item.map_err(|e| format!("DIRECTORY_INCOMPLETE: {e}"))?;
            let name = item.file_name().to_string_lossy().into_owned();
            if HIDDEN.contains(&name.as_str()) || name.starts_with(".nestcraft-editor-") {
                continue;
            }
            // DirEntry metadata does not follow links; Windows reuses read_dir metadata.
            let meta = item
                .metadata()
                .map_err(|e| format!("DIRECTORY_CHANGED: {e}"))?;
            if reparse(&meta) {
                continue;
            }
            let path = crate::commands::lsp::external::strip_windows_verbatim(&item.path())
                .to_string_lossy()
                .into_owned();
            builder.push(Entry {
                name,
                path,
                is_dir: meta.is_dir(),
                size: meta.is_file().then_some(meta.len()),
            })?;
        }
        if fingerprint(&fs::metadata(&target).map_err(|e| e.to_string())?) != revision {
            return Err("DIRECTORY_CHANGED: 枚举期间目录已改变，请重试".into());
        }
        let (entries, bytes) = builder.finish()?;
        if fingerprint(&fs::metadata(&target).map_err(|e| e.to_string())?) != revision {
            cleanup_directory(Some(Directory {
                owner: owner.clone(),
                instance_nonce: instance
                    .as_ref()
                    .map(|value| value.nonce.clone())
                    .unwrap_or_default(),
                path: target.clone(),
                revision: revision.clone(),
                entries,
                touched: Instant::now(),
                bytes,
            }));
            return Err("DIRECTORY_CHANGED: 枚举期间目录已改变，请重试".into());
        }
        let mut map = cache.lock().map_err(|_| "DIRECTORY_BUSY")?;
        ensure_live()?;
        purge_expired(&mut map);
        let cached_bytes = map
            .values()
            .filter_map(|directory| match &directory.entries {
                DirectoryEntries::Memory(_) => Some(directory.bytes),
                DirectoryEntries::Disk(_) => None,
            })
            .sum::<usize>();
        if map.len() >= 32 || cached_bytes.saturating_add(bytes) > SNAPSHOT_CACHE_BYTES {
            drop(map);
            cleanup_directory(Some(Directory {
                owner: owner.clone(),
                instance_nonce: instance
                    .as_ref()
                    .map(|value| value.nonce.clone())
                    .unwrap_or_default(),
                path: target.clone(),
                revision: revision.clone(),
                entries,
                touched: Instant::now(),
                bytes,
            }));
            return Err("BUSY_RETRY: 目录快照预算已满，请稍后刷新".into());
        }
        let id = uuid::Uuid::new_v4().to_string();
        map.insert(
            id.clone(),
            Directory {
                owner: owner.clone(),
                instance_nonce: instance
                    .as_ref()
                    .map(|value| value.nonce.clone())
                    .unwrap_or_default(),
                path: target.clone(),
                revision: revision.clone(),
                entries,
                touched: Instant::now(),
                bytes,
            },
        );
        (id, 0)
    };
    ensure_live()?;
    let mut map = cache.lock().map_err(|_| "DIRECTORY_BUSY")?;
    let d = map
        .get_mut(&id)
        .ok_or("CURSOR_EXPIRED: 目录游标已过期，请刷新")?;
    if d.owner != owner || d.path != target {
        return Err("CURSOR_SCOPE: 游标不属于当前窗口/目录".into());
    }
    if d.touched.elapsed() >= TTL || d.revision != revision {
        let removed = map.remove(&id);
        drop(map);
        cleanup_directory(removed);
        return Err("DIRECTORY_CHANGED: 目录已变更或游标过期，请刷新".into());
    }
    let mut items = Vec::new();
    let mut bytes = 256;
    let max_items = limit.clamp(1, 200);
    let complete;
    match &mut d.entries {
        DirectoryEntries::Memory(entries) => {
            if position > entries.len() {
                return Err("CURSOR_INVALID".into());
            }
            while position < entries.len() && items.len() < max_items {
                let item = &entries[position];
                let cost = serde_json::to_vec(item).map_err(|e| e.to_string())?.len();
                if cost + 256 > PAGE_BYTES {
                    return Err("FIELD_TOO_LARGE: 目录项超出响应预算".into());
                }
                if bytes + cost > PAGE_BYTES {
                    break;
                }
                items.push(item.clone());
                bytes += cost;
                position += 1;
            }
            complete = position == entries.len();
        }
        DirectoryEntries::Disk(snapshot) => {
            let length = fs::metadata(&snapshot.path)
                .map_err(|e| format!("DIRECTORY_SPOOL_UNAVAILABLE: {e}"))?
                .len();
            if position as u64 > length {
                return Err("CURSOR_INVALID".into());
            }
            let file = File::open(&snapshot.path)
                .map_err(|e| format!("DIRECTORY_SPOOL_UNAVAILABLE: {e}"))?;
            let mut reader = BufReader::new(file);
            reader
                .seek(SeekFrom::Start(position as u64))
                .map_err(|e| format!("DIRECTORY_SPOOL_UNAVAILABLE: {e}"))?;
            let mut next = position as u64;
            while items.len() < max_items {
                let record_start = next;
                let mut line = Vec::new();
                let count = reader
                    .read_until(b'\n', &mut line)
                    .map_err(|e| format!("DIRECTORY_SPOOL_UNAVAILABLE: {e}"))?;
                if count == 0 {
                    break;
                }
                next = next.saturating_add(count as u64);
                if line.last() == Some(&b'\n') {
                    line.pop();
                }
                let item: Entry = serde_json::from_slice(&line)
                    .map_err(|e| format!("DIRECTORY_SPOOL_CORRUPT: {e}"))?;
                let cost = serde_json::to_vec(&item).map_err(|e| e.to_string())?.len();
                if cost + 256 > PAGE_BYTES {
                    return Err("FIELD_TOO_LARGE: 目录项超出响应预算".into());
                }
                if bytes + cost > PAGE_BYTES {
                    next = record_start;
                    break;
                }
                items.push(item);
                bytes += cost;
            }
            position = next as usize;
            complete = next >= length;
        }
    }
    let next_position = position;
    d.touched = Instant::now();
    let revision = d.revision.clone();
    let cleanup = if complete { map.remove(&id) } else { None };
    drop(map);
    cleanup_directory(cleanup);
    let out = DirectoryPage {
        items,
        next_cursor: (!complete).then(|| format!("{id}:{next_position}")),
        directory_revision: revision,
        complete,
    };
    Ok(out)
}
#[tauri::command]
pub async fn fs_perf_dir_page(
    window: WebviewWindow,
    root_uri: String,
    rel_path: String,
    cursor: Option<String>,
    limit: Option<usize>,
    allow_missing: Option<bool>,
) -> Result<DirectoryPage, String> {
    let root = fs::canonicalize(&root_uri).map_err(|e| e.to_string())?;
    let instance = guard::instance(window.label())?;
    guard::live(&instance)?;
    let owner = format!("{}\n{}", scope(&window, &root), instance.nonce);
    let permit = resources::admit(32 * 1024 * 1024)?;
    tauri::async_runtime::spawn_blocking(move || {
        let _permit = permit;
        directory_page_with_missing_scoped(
            owner,
            root_uri,
            rel_path,
            cursor,
            limit.unwrap_or(200),
            allow_missing.unwrap_or(false),
            Some(instance),
        )
    })
    .await
    .map_err(|e| e.to_string())?
}
pub(super) fn destroy_instance(instance: &guard::Instance) {
    if let Some(cache) = DIRECTORIES.get() {
        if let Ok(mut map) = cache.lock() {
            map.retain(|_, directory| directory.instance_nonce != instance.nonce);
        }
    }
}

#[derive(Clone, Serialize, Debug)]
#[serde(rename_all = "camelCase")]
pub struct Hit {
    pub path: String,
    pub line_no: u64,
    pub line_text: String,
}
#[derive(Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Batch {
    pub seq: u64,
    pub hits: Vec<Hit>,
}
struct SearchState {
    batches: VecDeque<Batch>,
    next_seq: u64,
    status: String,
    error: Option<String>,
    files: u64,
    bytes: u64,
    skipped: u64,
    limited: bool,
    touched: Instant,
}
struct Search {
    owner: String,
    cancel: AtomicBool,
    state: Mutex<SearchState>,
}
static SEARCHES: OnceLock<Mutex<HashMap<String, Arc<Search>>>> = OnceLock::new();
fn searches() -> &'static Mutex<HashMap<String, Arc<Search>>> {
    SEARCHES.get_or_init(Default::default)
}
#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub struct SearchPoll {
    pub batches: Vec<Batch>,
    pub status: String,
    pub error: Option<String>,
    pub files: u64,
    pub bytes: u64,
    pub skipped: u64,
    pub limited: bool,
}
fn push(search: &Search, hits: Vec<Hit>) -> bool {
    loop {
        if search.cancel.load(Ordering::Relaxed) {
            return false;
        }
        let mut s = match search.state.lock() {
            Ok(s) => s,
            Err(_) => return false,
        };
        if s.touched.elapsed() > Duration::from_secs(5) {
            search.cancel.store(true, Ordering::Relaxed);
            return false;
        }
        if s.batches.len() < 4 {
            let seq = s.next_seq;
            s.next_seq += 1;
            s.batches.push_back(Batch { seq, hits });
            return true;
        }
        drop(s);
        std::thread::sleep(Duration::from_millis(10));
    }
}
/// Streaming UTF-8 decoder/search: at most 64KiB raw bytes + a query-sized suffix.
fn scan_file(path: &Path, query: &str, search: &Search, found: &mut usize) -> Result<(), String> {
    let mut options = fs::OpenOptions::new();
    options.read(true);
    #[cfg(windows)]
    {
        use std::os::windows::fs::OpenOptionsExt;
        options.share_mode(1);
    }
    let file = options.open(path).map_err(|e| e.to_string())?;
    let before = fingerprint(&file.metadata().map_err(|e| e.to_string())?);
    let mut reader = BufReader::with_capacity(64 * 1024, file);
    let mut pending = Vec::<u8>::new();
    let mut line = 1u64;
    let mut suffix = String::new();
    let mut prefix = String::new();
    let mut line_hit = false;
    let mut batch = Vec::new();
    let mut batch_bytes = 0usize;
    loop {
        if search.cancel.load(Ordering::Relaxed) {
            return Ok(());
        }
        if search
            .state
            .lock()
            .map_err(|_| "SEARCH_LOCK")?
            .touched
            .elapsed()
            > Duration::from_secs(5)
        {
            search.cancel.store(true, Ordering::Relaxed);
            return Ok(());
        }
        let raw = reader.fill_buf().map_err(|e| e.to_string())?;
        let n = raw.len();
        if n == 0 {
            break;
        }
        pending.extend_from_slice(raw);
        reader.consume(n);
        {
            let mut s = search.state.lock().map_err(|_| "SEARCH_LOCK")?;
            s.bytes += n as u64;
        }
        let valid = match std::str::from_utf8(&pending) {
            Ok(_) => pending.len(),
            Err(e) => {
                if e.error_len().is_some() {
                    return Err("ENCODING_UNSUPPORTED".into());
                }
                e.valid_up_to()
            }
        };
        let text = std::str::from_utf8(&pending[..valid]).map_err(|e| e.to_string())?;
        if text.contains('\0') {
            return Err("BINARY_CONTENT".into());
        }
        for piece in text.split_inclusive('\n') {
            if search.cancel.load(Ordering::Relaxed) {
                return Ok(());
            }
            let newline = piece.ends_with('\n');
            let segment = piece.trim_end_matches('\n');
            if prefix.chars().count() < 200 {
                prefix.extend(segment.chars().take(200 - prefix.chars().count()));
            }
            if !line_hit {
                let folded = segment.to_lowercase();
                let joined = format!("{suffix}{folded}");
                if joined.contains(query) {
                    line_hit = true;
                }
                // Keep complete scalars across block boundaries, enough for a split match.
                let keep = query.len().saturating_sub(1);
                let mut start = joined.len().saturating_sub(keep);
                while start < joined.len() && !joined.is_char_boundary(start) {
                    start += 1;
                }
                suffix = joined[start..].to_string();
            }
            if newline {
                if line_hit {
                    let hit = Hit {
                        path: crate::commands::lsp::external::strip_windows_verbatim(path)
                            .to_string_lossy()
                            .into_owned(),
                        line_no: line,
                        line_text: prefix.clone(),
                    };
                    batch_bytes += hit.path.len() * 6 + hit.line_text.len() * 6 + 128;
                    batch.push(hit);
                    *found += 1;
                }
                line += 1;
                prefix.clear();
                suffix.clear();
                line_hit = false;
                if batch.len() >= 20 || batch_bytes >= 32000 {
                    if !push(search, std::mem::take(&mut batch)) {
                        return Ok(());
                    }
                    batch_bytes = 0;
                }
                if *found >= 100 {
                    search.state.lock().map_err(|_| "SEARCH_LOCK")?.limited = true;
                    break;
                }
            }
        }
        pending.drain(..valid);
        if *found >= 100 {
            break;
        }
    }
    if !pending.is_empty() && *found < 100 {
        return Err("INVALID_UTF8".into());
    }
    if line_hit && *found < 100 {
        batch.push(Hit {
            path: crate::commands::lsp::external::strip_windows_verbatim(path)
                .to_string_lossy()
                .into_owned(),
            line_no: line,
            line_text: prefix,
        });
        *found += 1;
    }
    if before != fingerprint(&reader.get_ref().metadata().map_err(|e| e.to_string())?) {
        return Err("SOURCE_CHANGED".into());
    }
    if !batch.is_empty() {
        push(search, batch);
    }
    Ok(())
}
fn run_search(root: PathBuf, query: String, search: Arc<Search>) {
    let root_text = root.to_string_lossy().into_owned();
    let root_pin = match guard::RootedPath::new(&root_text, "", false) {
        Ok(v) => v,
        Err(e) => {
            if let Ok(mut s) = search.state.lock() {
                s.status = "failed".into();
                s.error = Some(e);
            }
            return;
        }
    };
    if root_pin.verify().is_err() {
        if let Ok(mut s) = search.state.lock() {
            s.status = "failed".into();
            s.error = Some("ROOT_CHANGED".into());
        }
        return;
    }
    let mut found = 0usize;
    for entry in walkdir::WalkDir::new(&root)
        .max_depth(10)
        .follow_links(false)
        .into_iter()
        .filter_entry(|e| {
            !HIDDEN
                .iter()
                .any(|n| e.file_name().to_string_lossy().eq_ignore_ascii_case(n))
        })
    {
        if search.cancel.load(Ordering::Relaxed) {
            break;
        }
        let entry = match entry {
            Ok(e) => e,
            Err(_) => {
                if let Ok(mut s) = search.state.lock() {
                    s.skipped += 1;
                }
                continue;
            }
        };
        if entry.file_type().is_symlink() {
            continue;
        }
        if entry.file_type().is_dir() {
            if entry.depth() == 10 {
                if let Ok(mut s) = search.state.lock() {
                    s.limited = true;
                }
            }
            continue;
        }
        if !entry.file_type().is_file() {
            continue;
        }
        let ext = entry
            .path()
            .extension()
            .and_then(|s| s.to_str())
            .unwrap_or("")
            .to_lowercase();
        if !TEXT_EXT.contains(&ext.as_str()) {
            continue;
        }
        let relative = match entry.path().strip_prefix(&root) {
            Ok(v) => v.to_string_lossy().replace('\\', "/"),
            Err(_) => {
                if let Ok(mut s) = search.state.lock() {
                    s.skipped += 1;
                }
                continue;
            }
        };
        let file_pin = match guard::RootedPath::new(&root_text, &relative, false) {
            Ok(v) => v,
            Err(_) => {
                if let Ok(mut s) = search.state.lock() {
                    s.skipped += 1;
                }
                continue;
            }
        };
        if file_pin.verify().is_err() {
            if let Ok(mut s) = search.state.lock() {
                s.skipped += 1;
            }
            continue;
        }
        if scan_file(&file_pin.path, &query, &search, &mut found).is_err() {
            if let Ok(mut s) = search.state.lock() {
                s.skipped += 1;
            }
        }
        if let Ok(mut s) = search.state.lock() {
            s.files += 1;
        }
        if found >= 100 {
            if let Ok(mut s) = search.state.lock() {
                s.limited = true;
            }
            break;
        }
    }
    if let Ok(mut s) = search.state.lock() {
        s.status = if search.cancel.load(Ordering::Relaxed) {
            "cancelled"
        } else {
            "done"
        }
        .into();
    }
}
#[tauri::command]
pub async fn fs_perf_search_start(
    window: WebviewWindow,
    root_uri: String,
    query: String,
    request_id: String,
) -> Result<(), String> {
    uuid::Uuid::parse_str(&request_id).map_err(|_| "REQUEST_ID_INVALID")?;
    if query.trim().is_empty() || query.chars().count() > 128 || query.contains(['\r', '\n']) {
        return Err("QUERY_INVALID: 输入1～128字符的单行关键词".into());
    }
    let root = fs::canonicalize(&root_uri).map_err(|e| e.to_string())?;
    let owner = scope(&window, &root);
    let search = Arc::new(Search {
        owner: owner.clone(),
        cancel: AtomicBool::new(false),
        state: Mutex::new(SearchState {
            batches: VecDeque::new(),
            next_seq: 0,
            status: "running".into(),
            error: None,
            files: 0,
            bytes: 0,
            skipped: 0,
            limited: false,
            touched: Instant::now(),
        }),
    });
    {
        let mut map = searches().lock().map_err(|_| "SEARCH_BUSY")?;
        map.retain(|_, task| {
            task.state
                .lock()
                .map(|s| s.touched.elapsed() < TTL || s.status == "running")
                .unwrap_or(false)
        });
        if map.contains_key(&request_id) {
            return Err("REQUEST_ID_REUSED".into());
        }
        for task in map.values().filter(|s| s.owner == owner) {
            task.cancel.store(true, Ordering::Relaxed);
        }
        if map.len() >= 32
            || map
                .values()
                .filter(|s| {
                    s.state
                        .lock()
                        .map(|v| v.status == "running")
                        .unwrap_or(false)
                })
                .count()
                >= 2
        {
            return Err("BUSY_RETRY: 后台搜索槽位已满".into());
        }
        map.insert(request_id, search.clone());
    }
    let permit = resources::admit(64 * 1024)?;
    let slot = resources::search_slot()?;
    tauri::async_runtime::spawn_blocking(move || {
        let _permit = permit;
        let _slot = slot;
        run_search(root, query.to_lowercase(), search)
    });
    Ok(())
}
#[tauri::command]
pub fn fs_perf_search_poll(
    window: WebviewWindow,
    root_uri: String,
    request_id: String,
    ack_seq: Option<u64>,
) -> Result<SearchPoll, String> {
    let root = fs::canonicalize(root_uri).map_err(|e| e.to_string())?;
    let owner = scope(&window, &root);
    let task = searches()
        .lock()
        .map_err(|_| "SEARCH_BUSY")?
        .get(&request_id)
        .cloned()
        .ok_or("REQUEST_EXPIRED")?;
    if task.owner != owner {
        return Err("REQUEST_SCOPE".into());
    }
    let mut s = task.state.lock().map_err(|_| "SEARCH_BUSY")?;
    if let Some(ack) = ack_seq {
        if ack >= s.next_seq {
            return Err("ACK_INVALID".into());
        }
        while s.batches.front().map(|b| b.seq <= ack).unwrap_or(false) {
            s.batches.pop_front();
        }
    }
    s.touched = Instant::now();
    Ok(SearchPoll {
        batches: s.batches.iter().cloned().collect(),
        status: s.status.clone(),
        error: s.error.clone(),
        files: s.files,
        bytes: s.bytes,
        skipped: s.skipped,
        limited: s.limited,
    })
}
#[tauri::command]
pub fn fs_perf_cancel(
    window: WebviewWindow,
    root_uri: String,
    request_id: String,
) -> Result<bool, String> {
    let root = fs::canonicalize(root_uri).map_err(|e| e.to_string())?;
    let owner = scope(&window, &root);
    let task = searches()
        .lock()
        .map_err(|_| "SEARCH_BUSY")?
        .get(&request_id)
        .cloned();
    if let Some(task) = task {
        if task.owner != owner {
            return Err("REQUEST_SCOPE".into());
        }
        task.cancel.store(true, Ordering::Relaxed);
        Ok(true)
    } else {
        Ok(false)
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn directory_pages_are_bounded_and_scoped() {
        let _serial = DIRECTORY_TEST_LOCK.lock().unwrap();
        let root = std::env::temp_dir().join(uuid::Uuid::new_v4().to_string());
        fs::create_dir(&root).unwrap();
        for i in 0..405 {
            fs::write(root.join(format!("item-{i:04}.ts")), "x").unwrap();
        }
        let r = root.to_string_lossy().into_owned();
        let first = directory_page("one".into(), r.clone(), "".into(), None, 200).unwrap();
        assert_eq!(first.items.len(), 200);
        assert!(directory_page(
            "two".into(),
            r.clone(),
            "".into(),
            first.next_cursor.clone(),
            200
        )
        .is_err());
        let second =
            directory_page("one".into(), r.clone(), "".into(), first.next_cursor, 200).unwrap();
        let last = directory_page("one".into(), r, "".into(), second.next_cursor, 200).unwrap();
        assert_eq!(last.items.len(), 5);
        assert!(last.complete);
        fs::remove_dir_all(&root).unwrap();
    }
    #[test]
    fn streamed_search_matches_across_buffer_and_long_lines() {
        let root = std::env::temp_dir().join(uuid::Uuid::new_v4().to_string());
        fs::create_dir(&root).unwrap();
        let path = root.join("long.ts");
        fs::write(&path, format!("{}跨块命中\nnext\n", "a".repeat(65534))).unwrap();
        let search = Search {
            owner: "test".into(),
            cancel: AtomicBool::new(false),
            state: Mutex::new(SearchState {
                batches: VecDeque::new(),
                next_seq: 0,
                status: "running".into(),
                error: None,
                files: 0,
                bytes: 0,
                skipped: 0,
                limited: false,
                touched: Instant::now(),
            }),
        };
        let mut count = 0;
        scan_file(&path, "跨块命中", &search, &mut count).unwrap();
        assert_eq!(count, 1);
        assert_eq!(search.state.lock().unwrap().batches[0].hits[0].line_no, 1);
        fs::remove_dir_all(root).unwrap();
    }
}

#[cfg(test)]
mod cr125_directory_tests {
    use super::*;

    struct Fixture {
        root: PathBuf,
        owner: String,
    }
    impl Fixture {
        fn new() -> Self {
            let name = format!("cr125-native-{}", uuid::Uuid::new_v4());
            let root = std::env::temp_dir().join(&name);
            fs::create_dir(&root).unwrap();
            Self { root, owner: name }
        }
        fn text(&self) -> String {
            self.root.to_string_lossy().into_owned()
        }
        fn page(&self, cursor: Option<String>, limit: usize) -> Result<DirectoryPage, String> {
            directory_page(self.owner.clone(), self.text(), "".into(), cursor, limit)
        }
        fn files(&self, n: usize) {
            for i in 0..n {
                fs::write(self.root.join(format!("item-{i:05}.ts")), b"sample\n").unwrap();
            }
        }
        fn snapshot(&self, entries: Vec<Entry>, bytes: usize, touched: Instant) -> String {
            self.insert(DirectoryEntries::Memory(entries), bytes, touched)
        }
        fn insert(&self, entries: DirectoryEntries, bytes: usize, touched: Instant) -> String {
            let id = uuid::Uuid::new_v4().to_string();
            let target = fs::canonicalize(&self.root).unwrap();
            let revision = fingerprint(&fs::metadata(&target).unwrap());
            DIRECTORIES
                .get_or_init(Default::default)
                .lock()
                .unwrap()
                .insert(
                    id.clone(),
                    Directory {
                        owner: self.owner.clone(),
                        instance_nonce: String::new(),
                        path: target,
                        revision,
                        entries,
                        touched,
                        bytes,
                    },
                );
            format!("{id}:0")
        }
    }
    impl Drop for Fixture {
        fn drop(&mut self) {
            if let Ok(mut map) = DIRECTORIES.get_or_init(Default::default).lock() {
                map.retain(|_, d| d.owner != self.owner);
            }
            // Test cleanup is restricted to the exact freshly created temp child.
            if let (Ok(root), Ok(base)) = (
                fs::canonicalize(&self.root),
                fs::canonicalize(std::env::temp_dir()),
            ) {
                assert_eq!(root.parent(), Some(base.as_path()));
                assert_eq!(root.file_name().unwrap().to_string_lossy(), self.owner);
                fs::remove_dir_all(root).unwrap();
            }
        }
    }
    fn failure(result: Result<DirectoryPage, String>, prefix: &str) {
        match result {
            Err(error) => assert!(error.starts_with(prefix), "{error}"),
            Ok(_) => panic!("expected {prefix}"),
        }
    }
    fn entry(path: String) -> Entry {
        Entry {
            name: "fixture.ts".into(),
            path,
            is_dir: false,
            size: Some(7),
        }
    }

    #[test]
    fn pages_200_201_10000_have_no_loss_or_duplicates() {
        let _serial = DIRECTORY_TEST_LOCK.lock().unwrap();
        for size in [200, 201, 10000] {
            let f = Fixture::new();
            f.files(size);
            let mut cursor = None;
            let mut paths = std::collections::HashSet::new();
            let mut pages = 0;
            loop {
                let page = f.page(cursor, 200).unwrap();
                assert!(page.items.len() <= 200);
                pages += 1;
                for item in page.items {
                    assert!(paths.insert(item.path));
                    assert_eq!(item.size, Some(7));
                }
                assert_eq!(page.complete, page.next_cursor.is_none());
                if page.complete {
                    break;
                }
                cursor = page.next_cursor;
            }
            assert_eq!(paths.len(), size);
            assert_eq!(pages, (size + 199) / 200);
            assert!(!DIRECTORIES
                .get()
                .unwrap()
                .lock()
                .unwrap()
                .values()
                .any(|d| d.owner == f.owner));
        }
    }

    #[test]
    fn sorting_hidden_entries_and_sizes_match_contract() {
        let _serial = DIRECTORY_TEST_LOCK.lock().unwrap();
        let f = Fixture::new();
        for name in [
            "z-folder",
            "A-folder",
            "node_modules",
            ".git",
            "target",
            "dist",
        ] {
            fs::create_dir(f.root.join(name)).unwrap();
        }
        for name in ["b.ts", "A.ts", ".nestcraft-editor-fixture"] {
            fs::write(f.root.join(name), b"sample\n").unwrap();
        }
        let page = f.page(None, 999).unwrap();
        assert!(page.complete);
        assert_eq!(
            page.items
                .iter()
                .map(|e| e.name.as_str())
                .collect::<Vec<_>>(),
            vec!["A-folder", "z-folder", "A.ts", "b.ts"]
        );
        assert!(page.items[..2].iter().all(|e| e.is_dir && e.size.is_none()));
        assert!(page.items[2..]
            .iter()
            .all(|e| !e.is_dir && e.size == Some(7)));
    }

    #[test]
    fn owner_path_and_invalid_cursor_remain_rejected() {
        let _serial = DIRECTORY_TEST_LOCK.lock().unwrap();
        let f = Fixture::new();
        f.files(201);
        let first = f.page(None, 200).unwrap();
        let cursor = first.next_cursor.unwrap();
        failure(
            directory_page(
                "different-window".into(),
                f.text(),
                "".into(),
                Some(cursor.clone()),
                200,
            ),
            "CURSOR_SCOPE",
        );
        fs::create_dir(f.root.join("child")).unwrap();
        failure(
            directory_page(
                f.owner.clone(),
                f.text(),
                "child".into(),
                Some(cursor.clone()),
                200,
            ),
            "CURSOR_SCOPE",
        );
        failure(f.page(Some("invalid".into()), 200), "CURSOR_INVALID");
        let id = cursor.rsplit_once(':').unwrap().0;
        failure(
            f.page(Some(format!("{id}:99999")), 200),
            "DIRECTORY_CHANGED",
        );
        let cursor = f.page(None, 200).unwrap().next_cursor.unwrap();
        let id = cursor.rsplit_once(':').unwrap().0;
        failure(f.page(Some(format!("{id}:99999")), 200), "CURSOR_INVALID");
        failure(f.page(Some("absent:0".into()), 200), "CURSOR_EXPIRED");
    }

    #[test]
    fn expired_and_changed_snapshots_are_not_successful_pages() {
        let _serial = DIRECTORY_TEST_LOCK.lock().unwrap();
        let f = Fixture::new();
        let expired = f.snapshot(
            vec![entry("fixture.ts".into())],
            200,
            Instant::now() - TTL - Duration::from_secs(1),
        );
        failure(f.page(Some(expired), 200), "DIRECTORY_CHANGED");
        let cursor = f.snapshot(vec![entry("fixture.ts".into())], 200, Instant::now());
        {
            let id = cursor.rsplit_once(':').unwrap().0.to_owned();
            DIRECTORIES
                .get()
                .unwrap()
                .lock()
                .unwrap()
                .get_mut(&id)
                .unwrap()
                .revision = "old".into();
        }
        failure(f.page(Some(cursor), 200), "DIRECTORY_CHANGED");
    }

    #[test]
    fn snapshot_count_and_total_memory_limits_remain_enforced() {
        let _serial = DIRECTORY_TEST_LOCK.lock().unwrap();
        let f = Fixture::new();
        for _ in 0..32 {
            f.snapshot(Vec::new(), 1, Instant::now());
        }
        failure(f.page(None, 200), "BUSY_RETRY");
        DIRECTORIES
            .get()
            .unwrap()
            .lock()
            .unwrap()
            .retain(|_, d| d.owner != f.owner);
        f.snapshot(Vec::new(), 64 * 1024 * 1024, Instant::now());
        fs::write(f.root.join("one.ts"), b"x").unwrap();
        failure(f.page(None, 200), "BUSY_RETRY");
        assert_eq!(SNAPSHOT_BYTES, 32 * 1024 * 1024);
        assert_eq!(TTL, Duration::from_secs(60));
    }

    #[test]
    fn response_bytes_and_page_size_stay_bounded() {
        let _serial = DIRECTORY_TEST_LOCK.lock().unwrap();
        let f = Fixture::new();
        let rows = (0..8)
            .map(|i| entry(format!("{i}{}", "x".repeat(60000))))
            .collect();
        let cursor = f.snapshot(rows, 480000, Instant::now());
        let page = f.page(Some(cursor), 200).unwrap();
        assert!(!page.complete);
        assert!(page.items.len() < 8);
        assert!(
            page.items
                .iter()
                .map(|item| serde_json::to_vec(item).unwrap().len())
                .sum::<usize>()
                + 256
                <= PAGE_BYTES
        );
        let cursor = f.snapshot(
            vec![entry("x".repeat(PAGE_BYTES))],
            PAGE_BYTES,
            Instant::now(),
        );
        failure(f.page(Some(cursor), 200), "FIELD_TOO_LARGE");
        let cursor = f.snapshot(
            vec![entry("a".into()), entry("b".into())],
            300,
            Instant::now(),
        );
        assert_eq!(f.page(Some(cursor), 0).unwrap().items.len(), 1);
    }

    #[test]
    fn disk_snapshot_pages_more_than_32_mib_without_loss_and_releases_spool() {
        let _serial = DIRECTORY_TEST_LOCK.lock().unwrap();
        let f = Fixture::new();
        let rows = (0..600)
            .map(|i| Entry {
                name: "fixture.md".into(),
                path: format!("{i:04}-{}", "x".repeat(60000)),
                is_dir: false,
                size: Some(7),
            })
            .collect::<Vec<_>>();
        let total_fixture_bytes = rows
            .iter()
            .map(|entry| entry.name.len() + entry.path.len() + 128)
            .sum::<usize>();
        assert!(total_fixture_bytes > SNAPSHOT_BYTES);
        let mut builder = DirectorySnapshotBuilder::new(SNAPSHOT_BYTES);
        for row in rows {
            builder.push(row).unwrap();
        }
        let (entries, memory_bytes) = builder.finish().unwrap();
        assert_eq!(memory_bytes, 0);
        let spool_root = match &entries {
            DirectoryEntries::Disk(snapshot) => snapshot.root.clone(),
            DirectoryEntries::Memory(_) => panic!("expected disk snapshot"),
        };
        assert!(spool_root.is_dir());
        let mut cursor = f.insert(entries, memory_bytes, Instant::now());
        let mut paths = std::collections::HashSet::new();
        let mut previous_path: Option<String> = None;
        let mut pages = 0;
        loop {
            let page = f.page(Some(cursor.clone()), 200).unwrap();
            pages += 1;
            assert!(page.items.len() <= 200);
            for item in page.items {
                let value = item.path.clone();
                if let Some(previous) = previous_path.as_ref() {
                    assert!(
                        previous.as_str() < item.path.as_str(),
                        "out of order on page {pages}: {previous} before {value}"
                    );
                }
                previous_path = Some(item.path.clone());
                assert!(
                    paths.insert(item.path),
                    "duplicate {value} on page {pages} for cursor {cursor}"
                );
                assert_eq!(item.size, Some(7));
            }
            assert_eq!(page.complete, page.next_cursor.is_none());
            if page.complete {
                break;
            }
            cursor = page.next_cursor.unwrap();
        }
        assert_eq!(paths.len(), 600);
        assert!(pages > 100);
        assert!(!spool_root.exists());
    }

    #[test]
    fn root_escape_and_parent_traversal_are_rejected() {
        let _serial = DIRECTORY_TEST_LOCK.lock().unwrap();
        let f = Fixture::new();
        let other = Fixture::new();
        failure(
            directory_page(f.owner.clone(), f.text(), "../outside".into(), None, 200),
            "PATH_ESCAPE",
        );
        failure(
            directory_page(f.owner.clone(), f.text(), other.text(), None, 200),
            "PATH_ESCAPE",
        );
    }

    #[test]
    fn missing_domain_is_opt_in_only() {
        let _serial = DIRECTORY_TEST_LOCK.lock().unwrap();
        let f = Fixture::new();
        fs::create_dir(f.root.join("docs")).unwrap();
        failure(
            directory_page(f.owner.clone(), f.text(), "docs/PRD".into(), None, 200),
            "SOURCE_UNAVAILABLE",
        );
        let page = directory_page_with_missing(
            f.owner.clone(),
            f.text(),
            "docs/PRD".into(),
            None,
            200,
            true,
        )
        .unwrap();
        assert!(page.items.is_empty());
        assert!(page.complete);
        assert_eq!(page.directory_revision, "missing");
        fs::create_dir(f.root.join("docs/PRD")).unwrap();
        fs::write(f.root.join("docs/PRD/PRD-001.md"), b"fixture").unwrap();
        let page = directory_page_with_missing(
            f.owner.clone(),
            f.text(),
            "docs/PRD".into(),
            None,
            200,
            true,
        )
        .unwrap();
        assert_eq!(page.items.len(), 1);
        assert_eq!(page.items[0].name, "PRD-001.md");
    }

    #[cfg(windows)]
    #[test]
    fn junction_entries_and_traversal_remain_rejected() {
        use std::process::Command;
        let _serial = DIRECTORY_TEST_LOCK.lock().unwrap();
        let f = Fixture::new();
        let target = Fixture::new();
        fs::write(target.root.join("secret.ts"), b"fixture").unwrap();
        let link = f.root.join("junction");
        let output=Command::new("powershell").args(["-NoProfile","-NonInteractive","-Command","& { param($link,$target) New-Item -ItemType Junction -Path $link -Target $target -ErrorAction Stop | Out-Null }",&link.to_string_lossy(),&target.root.to_string_lossy()]).output().unwrap();
        assert!(
            output.status.success(),
            "junction fixture creation failed: {}",
            String::from_utf8_lossy(&output.stderr)
        );
        let meta = fs::read_dir(&f.root)
            .unwrap()
            .next()
            .unwrap()
            .unwrap()
            .metadata()
            .unwrap();
        assert!(reparse(&meta));
        let page = f.page(None, 200).unwrap();
        assert!(page.items.is_empty());
        failure(
            directory_page(f.owner.clone(), f.text(), "junction".into(), None, 200),
            "PATH_LINK",
        );
        // Remove only the junction itself; the target fixture must still exist.
        fs::remove_dir(&link).unwrap();
        assert!(target.root.join("secret.ts").is_file());
    }
}
