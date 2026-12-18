use super::super::preview;
use super::{files, VERSION};
use sha2::{Digest, Sha256};
use std::{
    cell::RefCell,
    collections::HashMap,
    fs::{self, File},
    io::{Read, Seek, SeekFrom, Write},
    path::{Path, PathBuf},
    sync::{
        atomic::{AtomicBool, Ordering},
        Arc, Mutex, OnceLock, Weak,
    },
    time::{Duration, Instant},
};

pub(super) const OPEN_LIMIT: Duration = Duration::from_secs(180);
const MAX_REQUESTS: usize = 24;
const MAX_CACHE_ENTRIES: usize = 8;
const MAX_CACHE_BYTES: u64 = 256 * 1024 * 1024;

pub(super) struct OpenTask {
    started: Instant,
    cancelled: AtomicBool,
}

impl OpenTask {
    pub(super) fn check(&self) -> Result<(), String> {
        if self.cancelled.load(Ordering::Acquire) {
            return Err("OFFICE_OPEN_CANCELLED".into());
        }
        if self.started.elapsed() >= OPEN_LIMIT {
            return Err("OFFICE_OPEN_TIMEOUT: 文档未能在规定时间内就绪，请重新打开。".into());
        }
        Ok(())
    }
    pub(super) fn started(&self) -> Instant {
        self.started
    }
}

enum Request {
    Running(Arc<OpenTask>),
    Cancelled(Instant),
}
type Requests = HashMap<(String, String), Request>;
fn requests() -> &'static Mutex<Requests> {
    static REQUESTS: OnceLock<Mutex<Requests>> = OnceLock::new();
    REQUESTS.get_or_init(Default::default)
}

fn prune(requests: &mut Requests) {
    requests.retain(
        |_, request| !matches!(request, Request::Cancelled(at) if at.elapsed() > OPEN_LIMIT),
    );
}

pub(super) struct Admission {
    key: (String, String),
    pub(super) task: Arc<OpenTask>,
}
impl Admission {
    pub(super) fn begin(owner: String, id: String) -> Result<Self, String> {
        check_id(&id)?;
        let key = (owner, id);
        let mut all = requests().lock().map_err(|_| "Office打开任务状态不可用")?;
        prune(&mut all);
        match all.get(&key) {
            Some(Request::Cancelled(_)) => return Err("OFFICE_OPEN_CANCELLED".into()),
            Some(Request::Running(_)) => return Err("OFFICE_REQUEST_REUSED".into()),
            None => {}
        }
        if all
            .values()
            .filter(|v| matches!(v, Request::Running(_)))
            .count()
            >= MAX_REQUESTS
        {
            return Err("Office打开请求过多，请稍后重试".into());
        }
        let task = Arc::new(OpenTask {
            started: Instant::now(),
            cancelled: AtomicBool::new(false),
        });
        all.insert(key.clone(), Request::Running(task.clone()));
        Ok(Self { key, task })
    }
}
impl Drop for Admission {
    fn drop(&mut self) {
        if let Ok(mut all) = requests().lock() {
            all.remove(&self.key);
        }
    }
}

fn check_id(id: &str) -> Result<(), String> {
    if uuid::Uuid::parse_str(id).is_ok() {
        Ok(())
    } else {
        Err("Office请求标识无效".into())
    }
}

pub(super) fn cancel(owner: &str, id: String) -> Result<(), String> {
    check_id(&id)?;
    let mut all = requests().lock().map_err(|_| "Office打开任务状态不可用")?;
    prune(&mut all);
    let key = (owner.to_owned(), id);
    if let Some(Request::Running(task)) = all.get(&key) {
        task.cancelled.store(true, Ordering::Release);
    } else if all.len() < 512 {
        all.insert(key, Request::Cancelled(Instant::now()));
    }
    Ok(())
}

pub(super) fn cancel_window(owner: &str) {
    if let Ok(all) = requests().lock() {
        for ((window, _), request) in all.iter() {
            if window == owner {
                if let Request::Running(task) = request {
                    task.cancelled.store(true, Ordering::Release);
                }
            }
        }
    }
}

pub(super) async fn slot(task: &OpenTask) -> Result<tokio::sync::SemaphorePermit<'static>, String> {
    static SLOTS: tokio::sync::Semaphore = tokio::sync::Semaphore::const_new(2);
    let permit = SLOTS.acquire();
    tokio::pin!(permit);
    loop {
        task.check()?;
        tokio::select! {
            result = &mut permit => return result.map_err(|_| "Office准备队列不可用".into()),
            _ = tokio::time::sleep(Duration::from_millis(35)) => {}
        }
    }
}

thread_local! { static CURRENT: RefCell<Option<Arc<OpenTask>>> = const { RefCell::new(None) }; }

pub(super) fn checked<T>(task: Arc<OpenTask>, run: impl FnOnce() -> T) -> T {
    struct Reset;
    impl Drop for Reset {
        fn drop(&mut self) {
            CURRENT.with(|v| {
                v.take();
            });
        }
    }
    CURRENT.with(|v| {
        v.replace(Some(task));
    });
    let _reset = Reset;
    run()
}

pub(in super::super) fn checkpoint() -> Result<(), String> {
    CURRENT.with(|v| v.borrow().as_ref().map_or(Ok(()), |task| task.check()))
}

pub(in super::super) fn copy_checked(
    reader: &mut impl Read,
    writer: &mut impl Write,
) -> Result<u64, String> {
    let mut bytes = [0; 64 * 1024];
    let mut total = 0;
    loop {
        checkpoint()?;
        let len = reader.read(&mut bytes).map_err(|e| e.to_string())?;
        if len == 0 {
            return Ok(total);
        }
        writer.write_all(&bytes[..len]).map_err(|e| e.to_string())?;
        total += len as u64;
    }
}

pub(in super::super) struct WorkDir {
    pub(in super::super) path: PathBuf,
    retain: bool,
}
impl WorkDir {
    pub(in super::super) fn new(parent: &Path) -> Result<Self, String> {
        fs::create_dir_all(parent).map_err(|e| e.to_string())?;
        let _pins = files::SnapshotPins::new(parent)?;
        let path = parent.join(uuid::Uuid::new_v4().to_string());
        fs::create_dir(&path).map_err(|e| e.to_string())?;
        Ok(Self {
            path,
            retain: false,
        })
    }
    pub(in super::super) fn keep(&mut self) {
        self.retain = true;
    }
}
impl Drop for WorkDir {
    fn drop(&mut self) {
        if self.retain {
            return;
        }
        let Some(parent) = self.path.parent() else {
            return;
        };
        if let (Ok(boundary), Ok(path)) = (fs::canonicalize(parent), fs::canonicalize(&self.path)) {
            if path.parent() == Some(boundary.as_path())
                && path.file_name() == self.path.file_name()
            {
                let _ = super::super::plugins::remove_tree(&self.path, &boundary, 0);
            }
        }
    }
}

pub(super) struct Prepared {
    _dir: WorkDir,
    pub(super) input: PathBuf,
    pub(super) hash: String,
    pub(super) revision: String,
    pub(super) charts: preview::chart_links::OfflineCharts,
    bytes: u64,
}
struct Entry {
    prepared: Arc<Prepared>,
    used: Instant,
}
#[derive(Default)]
struct Cache {
    entries: HashMap<String, Entry>,
    preparing: HashMap<String, Weak<Mutex<()>>>,
}
fn cache() -> &'static Mutex<Cache> {
    static CACHE: OnceLock<Mutex<Cache>> = OnceLock::new();
    CACHE.get_or_init(Default::default)
}

pub(super) fn trim_cache() {
    // Remove files after releasing the metadata mutex.
    let mut evicted = Vec::new();
    if let Ok(mut cache) = cache().lock() {
        let mut inactive: Vec<_> = cache
            .entries
            .iter()
            .filter(|(_, e)| Arc::strong_count(&e.prepared) == 1)
            .map(|(k, e)| (e.used, k.clone(), e.prepared.bytes))
            .collect();
        inactive.sort_unstable();
        let mut bytes = inactive.iter().fold(0u64, |n, row| n.saturating_add(row.2));
        let mut count = inactive.len();
        for (_, key, size) in inactive {
            if count <= MAX_CACHE_ENTRIES && bytes <= MAX_CACHE_BYTES {
                break;
            }
            if let Some(entry) = cache.entries.remove(&key) {
                evicted.push(entry);
            }
            count -= 1;
            bytes -= size;
        }
    }
    drop(evicted);
}

fn digest(file: &mut File) -> Result<String, String> {
    file.seek(SeekFrom::Start(0)).map_err(|e| e.to_string())?;
    let mut sha = Sha256::new();
    let mut buffer = [0u8; 128 * 1024];
    loop {
        checkpoint()?;
        let len = file.read(&mut buffer).map_err(|e| e.to_string())?;
        if len == 0 {
            return Ok(format!("{:x}", sha.finalize()));
        }
        sha.update(&buffer[..len]);
    }
}

static SOURCE_DIGEST_CACHE: std::sync::LazyLock<
    Mutex<std::collections::HashMap<(String, u64, u128), String>>,
> = std::sync::LazyLock::new(|| Mutex::new(std::collections::HashMap::new()));

pub(super) fn prepare(
    source: &mut File,
    format: &str,
    trace: &str,
) -> Result<Arc<Prepared>, String> {
    let started = Instant::now();
    let meta = source.metadata().map_err(|e| e.to_string())?;
    let size = meta.len();
    let mtime_ns = meta
        .modified()
        .ok()
        .and_then(|t| t.duration_since(std::time::UNIX_EPOCH).ok())
        .map(|d| d.as_nanos())
        .unwrap_or(0);
    let entity = files::snapshot_entity_id(source).ok();
    let sha = if let (Some(ref eid), true) = (&entity, mtime_ns > 0) {
        let cache_key = (eid.clone(), size, mtime_ns);
        let cached = SOURCE_DIGEST_CACHE
            .lock()
            .ok()
            .and_then(|m| m.get(&cache_key).cloned());
        match cached {
            Some(s) => s,
            None => {
                let computed = digest(source)?;
                if let Ok(mut m) = SOURCE_DIGEST_CACHE.lock() {
                    if m.len() >= 256 {
                        m.clear();
                    }
                    m.insert(cache_key, computed.clone());
                }
                computed
            }
        }
    } else {
        digest(source)?
    };
    eprintln!(
        "office_open {trace} source_digest ms={} bytes={size}",
        started.elapsed().as_millis()
    );
    let key = format!("{VERSION}/openxml-v1/{format}/{sha}");
    let gate = {
        let mut state = cache().lock().map_err(|_| "Office准备缓存不可用")?;
        state.preparing.retain(|_, v| v.strong_count() > 0);
        if let Some(gate) = state.preparing.get(&key).and_then(Weak::upgrade) {
            gate
        } else {
            let gate = Arc::new(Mutex::new(()));
            state.preparing.insert(key.clone(), Arc::downgrade(&gate));
            gate
        }
    };
    let _work = loop {
        checkpoint()?;
        match gate.try_lock() {
            Ok(guard) => break guard,
            Err(std::sync::TryLockError::WouldBlock) => {
                std::thread::sleep(Duration::from_millis(20))
            }
            Err(_) => return Err("Office准备任务不可用".into()),
        }
    };
    if let Some(entry) = cache()
        .lock()
        .map_err(|_| "Office准备缓存不可用")?
        .entries
        .get_mut(&key)
    {
        entry.used = Instant::now();
        eprintln!(
            "office_open {trace} prepared_cache_hit ms={}",
            started.elapsed().as_millis()
        );
        return Ok(entry.prepared.clone());
    }

    let dir = WorkDir::new(&crate::storage_layout::category("office")?.join("prepared-v1"))?;
    let original = dir.path.join(format!("source.{format}"));
    let offline = dir.path.join(format!("offline.{format}"));
    let copy_started = Instant::now();
    let mut output = fs::OpenOptions::new()
        .read(true)
        .write(true)
        .create_new(true)
        .open(&original)
        .map_err(|e| e.to_string())?;
    source.seek(SeekFrom::Start(0)).map_err(|e| e.to_string())?;
    let (hash, copied_sha) = files::office_stream::copy_hash_revision(source, &mut output)?;
    if copied_sha != sha {
        return Err("Office原件在读取期间已变化，请重新打开".into());
    }
    drop(output);
    eprintln!(
        "office_open {trace} snapshot ms={}",
        copy_started.elapsed().as_millis()
    );
    let check_started = Instant::now();
    let charts = preview::chart_links::prepare(&original, &offline, format)?;
    checkpoint()?;
    eprintln!(
        "office_open {trace} validation_and_charts ms={}",
        check_started.elapsed().as_millis()
    );
    let input = if charts.is_empty() { original } else { offline };
    let bytes = size.saturating_add(if charts.is_empty() {
        0
    } else {
        fs::metadata(&input).map_err(|e| e.to_string())?.len()
    });
    let prepared = Arc::new(Prepared {
        _dir: dir,
        input,
        hash,
        revision: sha,
        charts,
        bytes,
    });
    cache()
        .lock()
        .map_err(|_| "Office准备缓存不可用")?
        .entries
        .insert(
            key,
            Entry {
                prepared: prepared.clone(),
                used: Instant::now(),
            },
        );
    trim_cache();
    Ok(prepared)
}

pub(super) fn shutdown_cache() {
    if let Ok(mut cache) = cache().lock() {
        let entries = std::mem::take(&mut cache.entries);
        drop(cache);
        drop(entries);
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn cancellation_before_admission_does_not_reopen_the_document() {
        let owner = format!("test-{}", uuid::Uuid::new_v4());
        let request = uuid::Uuid::new_v4().to_string();
        cancel(&owner, request.clone()).unwrap();
        assert!(Admission::begin(owner.clone(), request.clone())
            .err()
            .unwrap()
            .contains("CANCELLED"));
        requests().lock().unwrap().remove(&(owner, request));
    }

    #[test]
    fn cancellation_is_scoped_to_the_calling_webview() {
        let id = uuid::Uuid::new_v4().to_string();
        let owner = format!("test-{}", uuid::Uuid::new_v4());
        let admitted = Admission::begin(owner.clone(), id.clone()).unwrap();
        cancel("other-webview", id.clone()).unwrap();
        admitted.task.check().unwrap();
        cancel(&owner, id.clone()).unwrap();
        assert!(admitted.task.check().unwrap_err().contains("CANCELLED"));
        requests()
            .lock()
            .unwrap()
            .remove(&("other-webview".into(), id));
    }

    #[test]
    fn cancelled_stream_stops_before_reading_and_context_is_released() {
        let admitted =
            Admission::begin("stream-test".into(), uuid::Uuid::new_v4().to_string()).unwrap();
        admitted.task.cancelled.store(true, Ordering::Release);
        let mut source = std::io::Cursor::new(vec![9u8; 128 * 1024]);
        let mut target = Vec::new();
        let result = checked(admitted.task.clone(), || {
            copy_checked(&mut source, &mut target)
        });
        assert!(result.unwrap_err().contains("CANCELLED"));
        assert_eq!(source.position(), 0);
        assert!(target.is_empty());
        checkpoint().unwrap();
    }

    #[test]
    fn open_deadline_includes_preparation_time() {
        let task = OpenTask {
            started: Instant::now() - OPEN_LIMIT,
            cancelled: AtomicBool::new(false),
        };
        assert!(task.check().unwrap_err().starts_with("OFFICE_OPEN_TIMEOUT"));
    }
}
