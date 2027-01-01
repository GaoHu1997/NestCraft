//! FEAT-009 / CR-112: window-owned bounded PDF and file ranges; package guards shared with ONLYOFFICE.
//! No AI index/grant changes; the original is pinned read-only until the lease closes.
//! Unsafe package features fail closed.
use super::{files, performance};
use base64::Engine;
use rusqlite::Connection;
use serde::Serialize;
use sha2::{Digest, Sha256};
use std::{
    collections::{HashMap, HashSet},
    fs::File,
    io::{Read, Seek, SeekFrom},
    path::Path,
    sync::{
        atomic::{AtomicBool, Ordering},
        Arc, Mutex, Once, OnceLock,
    },
    time::{Duration, Instant},
};

const MAX_RANGE: usize = 256 * 1024;
const BLOCK: usize = 64 * 1024;
const OPEN_TIMEOUT: Duration = Duration::from_secs(120);
const LEASE_TTL: Duration = Duration::from_secs(300);
const MAX_SLOTS: usize = 32;

#[path = "kb_office_chart_links.rs"]
pub(super) mod chart_links;
#[cfg(test)]
#[path = "kb_openxml_embedded_tests.rs"]
mod embedded_tests;
#[path = "kb_openxml_parts.rs"]
mod openxml_parts;

#[derive(Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Preview {
    pub request_id: String,
    pub preview_id: String,
    pub source_revision: String,
    pub size_bytes: String,
    pub format: String,
    pub converted: bool,
}
#[derive(Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct PreviewRange {
    pub base64: String,
    pub offset: String,
    pub eof: bool,
}

struct Source {
    root: files::SafeRoot,
    file: File,
    source_ref: String,
    note_id: String,
    relative_uri: String,
    entity: String,
    revision: String,
    bytes: u64,
}
struct Document {
    source: Source,
    output: File,
    bytes: u64,
    touched: Instant,
}
struct Slot {
    owner: String,
    library: String,
    request: String,
    preview_id: String,
    cancel: AtomicBool,
    active: AtomicBool,
    created: Instant,
    document: Mutex<Option<Document>>,
}
static SLOTS: OnceLock<Mutex<HashMap<String, Arc<Slot>>>> = OnceLock::new();
fn slots() -> &'static Mutex<HashMap<String, Arc<Slot>>> {
    SLOTS.get_or_init(Default::default)
}
fn key(owner: &str, library: &str, request: &str) -> String {
    format!("{owner}\0{library}\0{request}")
}
fn checked_id(value: &str) -> Result<(), String> {
    if value.is_empty() || value.len() > 128 || value.chars().any(char::is_control) {
        return Err("REQUEST_ID_INVALID: 请求标识无效".into());
    }
    Ok(())
}
fn cancelled(slot: &Slot) -> Result<(), String> {
    if slot.cancel.load(Ordering::Acquire) {
        Err("CANCELLED: 已取消预览".into())
    } else {
        Ok(())
    }
}
fn terminate(slot: &Slot) {
    slot.cancel.store(true, Ordering::Release);
}
fn expire() {
    let expired: Vec<Arc<Slot>> = if let Ok(mut all) = slots().lock() {
        let keys: Vec<String> = all
            .iter()
            .filter_map(|(k, s)| {
                let old = if s.active.load(Ordering::Acquire) {
                    s.created.elapsed() > OPEN_TIMEOUT + Duration::from_secs(30)
                } else {
                    s.document
                        .try_lock()
                        .map(|d| {
                            d.as_ref()
                                .map(|d| d.touched.elapsed() > LEASE_TTL)
                                .unwrap_or(s.created.elapsed() > Duration::from_secs(60))
                        })
                        .unwrap_or(false)
                };
                old.then(|| k.clone())
            })
            .collect();
        keys.iter().filter_map(|k| all.remove(k)).collect()
    } else {
        vec![]
    };
    for slot in expired {
        terminate(&slot);
    }
}
fn start_expiry() {
    static START: Once = Once::new();
    START.call_once(|| {
        let _ = std::thread::Builder::new()
            .name("kb-preview-expiry".into())
            .spawn(|| loop {
                std::thread::sleep(Duration::from_secs(10));
                expire();
            });
    });
}
pub fn close_window(owner: &str) {
    let removed: Vec<Arc<Slot>> = if let Ok(mut all) = slots().lock() {
        let keys: Vec<String> = all
            .iter()
            .filter(|(_, s)| s.owner == owner)
            .map(|(k, _)| k.clone())
            .collect();
        keys.iter().filter_map(|k| all.remove(k)).collect()
    } else {
        vec![]
    };
    for slot in removed {
        terminate(&slot);
    }
}
fn begin(owner: &str, library: &str, request: &str) -> Result<Arc<Slot>, String> {
    checked_id(request)?;
    checked_id(library)?;
    expire();
    let mut all = slots().lock().map_err(|_| "PREVIEW_BUSY")?;
    if let Some(previous) = all.get(&key(owner, library, request)) {
        return Err(if previous.cancel.load(Ordering::Acquire) {
            "CANCELLED"
        } else {
            "REQUEST_ID_REUSED"
        }
        .into());
    }
    if all.len() >= MAX_SLOTS
        || all.values().filter(|s| s.owner == owner).count() >= 16
        || all
            .values()
            .filter(|s| s.active.load(Ordering::Acquire))
            .count()
            >= 4
    {
        return Err("BUSY_RETRY: 预览任务繁忙，请关闭其他预览后重试".into());
    }
    let slot = Arc::new(Slot {
        owner: owner.into(),
        library: library.into(),
        request: request.into(),
        preview_id: crate::models::new_id("kbpreview"),
        cancel: AtomicBool::new(false),
        active: AtomicBool::new(true),
        created: Instant::now(),
        document: Mutex::new(None),
    });
    all.insert(key(owner, library, request), slot.clone());
    start_expiry();
    Ok(slot)
}
fn finish_failed(slot: &Arc<Slot>) {
    slot.active.store(false, Ordering::Release);
    if let Ok(mut all) = slots().lock() {
        let k = key(&slot.owner, &slot.library, &slot.request);
        if all.get(&k).map(|s| Arc::ptr_eq(s, slot)).unwrap_or(false)
            && !slot.cancel.load(Ordering::Acquire)
        {
            all.remove(&k);
        }
    }
}
fn close(owner: &str, library: &str, request: &str) -> Result<(), String> {
    checked_id(request)?;
    checked_id(library)?;
    let slot = {
        let mut all = slots().lock().map_err(|_| "PREVIEW_BUSY")?;
        let k = key(owner, library, request);
        if let Some(slot) = all.remove(&k) {
            slot
        } else {
            // A close arriving before queued open is a bounded cancellation tombstone.
            if all.len() >= MAX_SLOTS {
                return Err("BUSY_RETRY".into());
            }
            let s = Arc::new(Slot {
                owner: owner.into(),
                library: library.into(),
                request: request.into(),
                preview_id: crate::models::new_id("kbpreview"),
                cancel: AtomicBool::new(true),
                active: AtomicBool::new(false),
                created: Instant::now(),
                document: Mutex::new(None),
            });
            all.insert(k, s.clone());
            s
        }
    };
    terminate(&slot);
    slot.active.store(false, Ordering::Release);
    if let Ok(mut document) = slot.document.lock() {
        *document = None;
    }
    Ok(())
}

static PREVIEW_SHA_CACHE: std::sync::LazyLock<
    Mutex<std::collections::HashMap<(String, u64, u128), String>>,
> = std::sync::LazyLock::new(|| Mutex::new(std::collections::HashMap::new()));

fn sha_file(file: &mut File, slot: &Slot) -> Result<(String, u64), String> {
    file.seek(SeekFrom::Start(0)).map_err(|_| "READ_FAILED")?;
    let mut digest = Sha256::new();
    let mut bytes = 0u64;
    let mut buf = [0; BLOCK];
    loop {
        cancelled(slot)?;
        let n = file.read(&mut buf).map_err(|_| "READ_FAILED")?;
        if n == 0 {
            break;
        }
        bytes += n as u64;
        digest.update(&buf[..n]);
    }
    file.seek(SeekFrom::Start(0)).map_err(|_| "READ_FAILED")?;
    Ok((format!("sha256:{:x}", digest.finalize()), bytes))
}
fn load_source(
    conn: &Connection,
    library: &str,
    note: &str,
    slot: &Slot,
) -> Result<Source, String> {
    #[cfg(not(windows))]
    {
        let _ = (conn, library, note, slot);
        return Err("SNAPSHOT_UNAVAILABLE: 尚未验证本平台受保护源句柄".into());
    }
    #[cfg(windows)]
    {
        cancelled(slot)?;
        let source_ref = performance::source_ref(conn, library)?;
        let mut root = files::SafeRoot::new(Path::new(&source_ref))?;
        let (relative_uri, _) = super::resolve(conn, &mut root, library, note)?;
        let mut file = files::open_snapshot(&mut root, &relative_uri)?;
        let meta = file.metadata().map_err(|_| "READ_FAILED")?;
        let bytes = meta.len();
        if bytes == 0 {
            return Err("EMPTY_FILE: 原件为空".into());
        }
        let entity = files::snapshot_entity_id(&file)?;
        let mtime_ns = meta
            .modified()
            .ok()
            .and_then(|t| t.duration_since(std::time::UNIX_EPOCH).ok())
            .map(|d| d.as_nanos())
            .unwrap_or(0);
        let cache_key = (entity.clone(), bytes, mtime_ns);
        let cached_rev = if mtime_ns > 0 {
            PREVIEW_SHA_CACHE
                .lock()
                .ok()
                .and_then(|map| map.get(&cache_key).cloned())
        } else {
            None
        };
        let (revision, read_bytes) = match cached_rev {
            Some(rev) => (rev, bytes),
            None => {
                let (rev, read_b) = sha_file(&mut file, slot)?;
                if read_b == bytes && mtime_ns > 0 {
                    if let Ok(mut map) = PREVIEW_SHA_CACHE.lock() {
                        if map.len() >= 256 {
                            map.clear();
                        }
                        map.insert(cache_key, rev.clone());
                    }
                }
                (rev, read_b)
            }
        };
        if read_bytes != bytes {
            return Err("SOURCE_CHANGED".into());
        }
        root.verify()?;
        if performance::source_ref(conn, library)? != source_ref {
            return Err("SOURCE_CHANGED".into());
        }
        Ok(Source {
            root,
            file,
            source_ref,
            note_id: note.into(),
            relative_uri,
            entity,
            revision,
            bytes,
        })
    }
}
fn recheck(conn: &Connection, library: &str, source: &mut Source) -> Result<(), String> {
    if performance::source_ref(conn, library)? != source.source_ref {
        return Err("SOURCE_CHANGED: 知识库根已变化".into());
    }
    let (rel, _) = super::resolve(conn, &mut source.root, library, &source.note_id)?;
    if rel != source.relative_uri {
        return Err("SOURCE_CHANGED: 稳定文件标识已重新指向其他源".into());
    }
    // New READ_DATA checks current access rights; entity must match the pinned source.
    let fresh = files::open_snapshot(&mut source.root, &rel)?;
    if files::snapshot_entity_id(&fresh)? != source.entity
        || fresh.metadata().map_err(|_| "READ_FAILED")?.len() != source.bytes
    {
        return Err("SOURCE_CHANGED: 原件实体已变化".into());
    }
    source.root.verify()
}
fn pdf_valid(file: &mut File) -> Result<u64, String> {
    let len = file.metadata().map_err(|_| "READ_FAILED")?.len();
    if len == 0 {
        return Err("EMPTY_FILE: 文档没有页面".into());
    }
    file.seek(SeekFrom::Start(0)).map_err(|_| "READ_FAILED")?;
    let mut header = [0u8; 1024];
    let prefix_len = len.min(header.len() as u64) as usize;
    file.read_exact(&mut header[..prefix_len])
        .map_err(|_| "CORRUPT: PDF文件头不完整")?;
    if !header[..prefix_len].windows(8).any(|x| {
        &x[..5] == b"%PDF-" && matches!(x[5], b'1' | b'2') && x[6] == b'.' && x[7].is_ascii_digit()
    }) {
        return Err("CORRUPT: 文件前1024字节内无有效PDF签名".into());
    }
    let tail_len = len.min(64 * 1024) as usize;
    let mut tail = vec![0; tail_len];
    file.seek(SeekFrom::End(-(tail_len as i64)))
        .map_err(|_| "READ_FAILED")?;
    file.read_exact(&mut tail).map_err(|_| "READ_FAILED")?;
    if !tail.windows(5).any(|w| w == b"%%EOF") {
        return Err("CORRUPT: PDF缺少文件结束标记".into());
    }
    // Structural/password verification is performed by PDF.js, not a fake parser here.
    file.seek(SeekFrom::Start(0)).map_err(|_| "READ_FAILED")?;
    Ok(len)
}

fn image_relative(document: &str, source: &str) -> Result<String, String> {
    if source.len() > 2048
        || source.contains([':', '\\', '?', '#', '\0'])
        || source.starts_with('/')
    {
        return Err("IMAGE_SOURCE_RESTRICTED: 仅允许库内相对光栅图片".into());
    }
    let mut bytes = Vec::with_capacity(source.len());
    let mut cursor = 0;
    let raw = source.as_bytes();
    while cursor < raw.len() {
        if raw[cursor] == b'%' {
            let pair = raw
                .get(cursor + 1..cursor + 3)
                .ok_or("IMAGE_SOURCE_RESTRICTED")?;
            let digit = |b: u8| {
                (b as char)
                    .to_digit(16)
                    .map(|v| v as u8)
                    .ok_or("IMAGE_SOURCE_RESTRICTED")
            };
            bytes.push(digit(pair[0])? * 16 + digit(pair[1])?);
            cursor += 3;
        } else {
            bytes.push(raw[cursor]);
            cursor += 1;
        }
    }
    let decoded = String::from_utf8(bytes).map_err(|_| "IMAGE_SOURCE_RESTRICTED")?;
    if decoded.contains([':', '\\', '?', '#', '\0']) || decoded.starts_with('/') {
        return Err("IMAGE_SOURCE_RESTRICTED".into());
    }
    let mut parts: Vec<&str> = document
        .rsplit_once('/')
        .map(|(parent, _)| parent.split('/').collect())
        .unwrap_or_default();
    for part in decoded.split('/') {
        match part {
            "" | "." => {}
            ".." => {
                if parts.pop().is_none() {
                    return Err("IMAGE_SOURCE_RESTRICTED: 路径越出知识库".into());
                }
            }
            value => {
                files::validate_name(value)?;
                parts.push(value);
            }
        }
    }
    let relative = parts.join("/");
    if !matches!(
        Path::new(&relative)
            .extension()
            .and_then(|e| e.to_str())
            .map(str::to_ascii_lowercase)
            .as_deref(),
        Some("png" | "jpg" | "jpeg" | "gif" | "webp")
    ) {
        return Err("IMAGE_SOURCE_RESTRICTED: 仅允许光栅图片".into());
    }
    Ok(relative)
}
#[tauri::command]
pub async fn kb_preview_image(
    library_id: String,
    note_id: String,
    source: String,
) -> Result<files::KnowledgeFileData, String> {
    performance::blocking(move |conn| {
        let mut root = super::enabled_root(&conn, &library_id)?;
        let (document, _) = super::resolve(&conn, &mut root, &library_id, &note_id)?;
        let relative = image_relative(&document, &source)?;
        let id = files::file_id(&relative);
        if files::info(&mut root, &relative, &id, &relative)?.size_bytes > 2 * 1024 * 1024 {
            return Err("IMAGE_TOO_LARGE: 正文图片超过 2 MiB".into());
        }
        files::data(&mut root, &relative, &id, &relative)
    })
    .await
}

#[tauri::command]
pub async fn kb_preview_open(
    window: tauri::WebviewWindow,
    library_id: String,
    note_id: String,
    request_id: String,
) -> Result<Preview, String> {
    let owner = window.label().to_string();
    let slot = begin(&owner, &library_id, &request_id)?;
    let held = slot.clone();
    let result = tokio::task::spawn_blocking(move || {
        let conn = crate::db::knowledge_connection()?;
        prepare(&conn, &held, &note_id)
    })
    .await
    .map_err(|_| "PREVIEW_INTERRUPTED: 预览任务被中断".to_string())
    .and_then(|r| r);
    if result.is_err() {
        finish_failed(&slot);
    }
    result
}
fn prepare(conn: &Connection, slot: &Arc<Slot>, note: &str) -> Result<Preview, String> {
    let mut source = load_source(conn, &slot.library, note, slot)?;
    if !source.relative_uri.to_ascii_lowercase().ends_with(".pdf") {
        return Err("FORMAT_UNSUPPORTED: 此查看器仅支持 PDF 原件".into());
    }
    let format = "pdf".to_string();
    let converted = false;
    let mut output = source.file.try_clone().map_err(|_| "READ_FAILED")?;
    let bytes = pdf_valid(&mut output)?;
    recheck(conn, &slot.library, &mut source)?;
    cancelled(slot)?;
    let preview_id = slot.preview_id.clone();
    let result = Preview {
        request_id: slot.request.clone(),
        preview_id: preview_id.clone(),
        source_revision: source.revision.clone(),
        size_bytes: bytes.to_string(),
        format,
        converted,
    };
    let doc = Document {
        source,
        output,
        bytes,
        touched: Instant::now(),
    };
    // Registration and cancellation have a final linearization fence.
    let all = slots().lock().map_err(|_| "PREVIEW_BUSY")?;
    if !all
        .get(&key(&slot.owner, &slot.library, &slot.request))
        .map(|s| Arc::ptr_eq(s, slot))
        .unwrap_or(false)
    {
        return Err("CANCELLED".into());
    }
    cancelled(slot)?;
    *slot.document.lock().map_err(|_| "PREVIEW_BUSY")? = Some(doc);
    slot.active.store(false, Ordering::Release);
    drop(all);
    Ok(result)
}
fn read_range(
    conn: &Connection,
    owner: &str,
    library: &str,
    id: &str,
    revision: &str,
    offset: &str,
    length: usize,
) -> Result<PreviewRange, String> {
    if length == 0 || length > MAX_RANGE {
        return Err("INVALID_BUDGET: 每次读取必须为1～262144字节".into());
    }
    if offset.is_empty() || offset.len() > 20 || !offset.bytes().all(|b| b.is_ascii_digit()) {
        return Err("INVALID_OFFSET".into());
    }
    let offset = offset.parse::<u64>().map_err(|_| "INVALID_OFFSET")?;
    let slot = {
        let all = slots().lock().map_err(|_| "PREVIEW_BUSY")?;
        all.values()
            .find(|s| s.owner == owner && s.library == library && s.preview_id == id)
            .cloned()
            .ok_or("PREVIEW_SCOPE_MISMATCH: 预览已关闭或不属于此窗口和知识库")?
    };
    cancelled(&slot)?;
    let mut held = slot.document.lock().map_err(|_| "PREVIEW_BUSY")?;
    let doc = held.as_mut().ok_or("PREVIEW_CLOSED")?;
    if doc.source.revision != revision {
        return Err("SOURCE_CHANGED: 源修订不一致".into());
    }
    if doc.touched.elapsed() > LEASE_TTL {
        return Err("PREVIEW_EXPIRED".into());
    }
    recheck(conn, library, &mut doc.source)?;
    if offset > doc.bytes {
        return Err("INVALID_OFFSET: 偏移超过PDF末尾".into());
    }

    let len = (doc.bytes - offset).min(length as u64) as usize;
    doc.output
        .seek(SeekFrom::Start(offset))
        .map_err(|_| "READ_FAILED")?;
    let mut bytes = vec![0; len];
    doc.output
        .read_exact(&mut bytes)
        .map_err(|_| "READ_FAILED")?;
    recheck(conn, library, &mut doc.source)?;
    cancelled(&slot)?;
    doc.touched = Instant::now();
    Ok(PreviewRange {
        base64: base64::engine::general_purpose::STANDARD.encode(&bytes),
        offset: offset.to_string(),
        eof: offset + len as u64 == doc.bytes,
    })
}
#[tauri::command]
pub async fn kb_preview_read(
    window: tauri::WebviewWindow,
    library_id: String,
    preview_id: String,
    source_revision: String,
    offset: String,
    length: usize,
) -> Result<PreviewRange, String> {
    let owner = window.label().to_string();
    // PDF.js may request several ranges while metadata or search occupies the foreground pool.
    // Queue a bounded number of range reads independently; capacity is scheduling, not PDF validity.
    let permit = range_permit(&owner, &library_id, &preview_id).await?;
    tokio::task::spawn_blocking(move || {
        let _permit = permit;
        let conn = crate::db::knowledge_connection()?;
        read_range(
            &conn,
            &owner,
            &library_id,
            &preview_id,
            &source_revision,
            &offset,
            length,
        )
    })
    .await
    .map_err(|_| "PREVIEW_INTERRUPTED: PDF读取任务被中断".to_string())?
}

fn range_slots() -> &'static Arc<tokio::sync::Semaphore> {
    static RANGE_SLOTS: OnceLock<Arc<tokio::sync::Semaphore>> = OnceLock::new();
    RANGE_SLOTS.get_or_init(|| Arc::new(tokio::sync::Semaphore::new(4)))
}
static RANGE_WAITING: std::sync::atomic::AtomicUsize = std::sync::atomic::AtomicUsize::new(0);
struct RangeWaiting;
impl Drop for RangeWaiting {
    fn drop(&mut self) {
        RANGE_WAITING.fetch_sub(1, Ordering::Release);
    }
}
async fn range_permit(
    owner: &str,
    library: &str,
    preview: &str,
) -> Result<tokio::sync::OwnedSemaphorePermit, String> {
    if RANGE_WAITING.fetch_add(1, Ordering::AcqRel) >= 64 {
        RANGE_WAITING.fetch_sub(1, Ordering::Release);
        return Err("PREVIEW_QUEUE_FULL: PDF读取排队已满，请重试".into());
    }
    let _waiting = RangeWaiting;
    let slot = slots()
        .lock()
        .map_err(|_| "PREVIEW_BUSY")?
        .values()
        .find(|s| s.owner == owner && s.library == library && s.preview_id == preview)
        .cloned()
        .ok_or("PREVIEW_CLOSED: PDF预览已关闭")?;
    let acquire = range_slots().clone().acquire_owned();
    tokio::pin!(acquire);
    let deadline = Instant::now();
    loop {
        cancelled(&slot)?;
        tokio::select! {
            permit = &mut acquire => { cancelled(&slot)?; return permit.map_err(|_| "PREVIEW_INTERRUPTED".into()); }
            _ = tokio::time::sleep(Duration::from_millis(50)) => {
                if deadline.elapsed() > Duration::from_secs(30) { return Err("TIMEOUT: PDF读取排队超时，请重试".into()); }
            }
        }
    }
}
#[tauri::command]
pub fn kb_preview_close(
    window: tauri::WebviewWindow,
    library_id: String,
    request_id: String,
) -> Result<(), String> {
    close(window.label(), &library_id, &request_id)
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::{fs, io::Write, path::PathBuf};
    struct Fixture {
        root: PathBuf,
        conn: Connection,
        owner: String,
    }
    impl Fixture {
        fn new() -> Self {
            let base = fs::canonicalize(std::env::temp_dir()).unwrap();
            let root = base.join(crate::models::new_id("cr084-fixture"));
            fs::create_dir(&root).unwrap();
            let conn = Connection::open_in_memory().unwrap();
            conn.execute_batch("CREATE TABLE knowledge_library(id TEXT PRIMARY KEY,enabled INTEGER,sourceKind TEXT,sourceRef TEXT); CREATE TABLE knowledge_note_index(libraryId TEXT,noteId TEXT,relativeUri TEXT,title TEXT);").unwrap();
            conn.execute(
                "INSERT INTO knowledge_library VALUES('lib',1,'managed-directory',?1)",
                [root.to_str().unwrap()],
            )
            .unwrap();
            Self {
                root,
                conn,
                owner: crate::models::new_id("cr084-owner"),
            }
        }
        fn write(&self, rel: &str, data: &[u8]) -> String {
            fs::write(self.root.join(rel), data).unwrap();
            let id = files::file_id(rel);
            self.conn
                .execute(
                    "INSERT INTO knowledge_note_index VALUES('lib',?1,?2,?2)",
                    rusqlite::params![id, rel],
                )
                .unwrap();
            id
        }
        fn slot(&self) -> Arc<Slot> {
            begin(&self.owner, "lib", &crate::models::new_id("request")).unwrap()
        }
    }
    impl Drop for Fixture {
        fn drop(&mut self) {
            close_window(&self.owner);
            let _ = fs::remove_dir_all(&self.root);
        }
    }
    #[tokio::test]
    async fn pdf_ranges_queue_independently_and_cancel_while_waiting() {
        let f = Fixture::new();
        let slot = f.slot();
        // Saturate the old admission pool: PDF IO must remain available.
        let first = performance::foreground_permit().unwrap();
        let second = performance::foreground_permit().unwrap();
        let mut permits = Vec::new();
        for _ in 0..4 {
            permits.push(
                range_permit(&f.owner, "lib", &slot.preview_id)
                    .await
                    .unwrap(),
            );
        }
        let pending = range_permit(&f.owner, "lib", &slot.preview_id);
        let cancel = async {
            tokio::time::sleep(Duration::from_millis(80)).await;
            close(&f.owner, "lib", &slot.request).unwrap();
        };
        let (result, _) = tokio::join!(pending, cancel);
        assert!(result.unwrap_err().contains("CANCELLED"));
        drop(permits);
        drop(first);
        drop(second);
        assert_eq!(RANGE_WAITING.load(Ordering::Acquire), 0);
        // Capacity is reusable after cancellation, without recreating the application.
        let next = f.slot();
        assert!(range_permit(&f.owner, "lib", &next.preview_id)
            .await
            .is_ok());
    }
    #[test]
    fn pdf_tolerates_bounded_preamble_and_trailing_whitespace() {
        let f = Fixture::new();
        let mut bytes = b"Preamble\r\n".to_vec();
        bytes.extend(pdf_bytes());
        bytes.extend(vec![b' '; 4500]);
        let note = f.write("compatible.pdf", &bytes);
        let slot = f.slot();
        let preview =
            prepare(&f.conn, &slot, &note).expect("PDF.js accepts this bounded-preamble fixture");
        assert_eq!(preview.size_bytes, bytes.len().to_string());
    }
    #[test]
    fn markdown_images_stay_within_library() {
        assert_eq!(
            image_relative("notes/doc.md", "../images/a%20b.png").unwrap(),
            "images/a b.png"
        );
        for source in [
            "../../a.png",
            "https://example.invalid/a.png",
            "file:///a.png",
            "/a.png",
            "C:/a.png",
            "%2e%2e/%2e%2e/a.png",
            "a.svg",
            "a.png?x=1",
            "a%5cb.png",
        ] {
            assert!(image_relative("notes/doc.md", source).is_err(), "{source}");
        }
    }
    fn pdf_bytes() -> Vec<u8> {
        let mut bytes = b"%PDF-1.4\n".to_vec();
        bytes.extend(vec![b'x'; 300_000]);
        bytes.extend_from_slice(b"\n%%EOF\n");
        bytes
    }
    #[test]
    fn pdf_ranges_scope_revision_and_source_fence() {
        let f = Fixture::new();
        let original = pdf_bytes();
        let id = f.write("file.pdf", &original);
        let slot = f.slot();
        let p = prepare(&f.conn, &slot, &id).unwrap();
        assert!(!p.converted);
        assert_eq!(
            p.source_revision,
            format!("sha256:{:x}", Sha256::digest(&original))
        );
        assert!(read_range(
            &f.conn,
            "other",
            "lib",
            &p.preview_id,
            &p.source_revision,
            "0",
            MAX_RANGE
        )
        .unwrap_err()
        .contains("SCOPE"));
        assert!(read_range(
            &f.conn,
            &f.owner,
            "other",
            &p.preview_id,
            &p.source_revision,
            "0",
            MAX_RANGE
        )
        .is_err());
        assert!(read_range(
            &f.conn,
            &f.owner,
            "lib",
            &p.preview_id,
            "wrong",
            "0",
            MAX_RANGE
        )
        .unwrap_err()
        .contains("SOURCE_CHANGED"));
        assert!(read_range(
            &f.conn,
            &f.owner,
            "lib",
            &p.preview_id,
            &p.source_revision,
            "0",
            MAX_RANGE + 1
        )
        .is_err());
        assert!(read_range(
            &f.conn,
            &f.owner,
            "lib",
            &p.preview_id,
            &p.source_revision,
            "-1",
            10
        )
        .is_err());
        let a = read_range(
            &f.conn,
            &f.owner,
            "lib",
            &p.preview_id,
            &p.source_revision,
            "0",
            MAX_RANGE,
        )
        .unwrap();
        assert!(!a.eof);
        let mut bytes = base64::engine::general_purpose::STANDARD
            .decode(a.base64)
            .unwrap();
        let b = read_range(
            &f.conn,
            &f.owner,
            "lib",
            &p.preview_id,
            &p.source_revision,
            &MAX_RANGE.to_string(),
            MAX_RANGE,
        )
        .unwrap();
        assert!(b.eof);
        bytes.extend(
            base64::engine::general_purpose::STANDARD
                .decode(b.base64)
                .unwrap(),
        );
        assert_eq!(bytes, original);
        let eof = read_range(
            &f.conn,
            &f.owner,
            "lib",
            &p.preview_id,
            &p.source_revision,
            &original.len().to_string(),
            1,
        )
        .unwrap();
        assert!(eof.eof && eof.base64.is_empty());
        #[cfg(windows)]
        {
            assert!(fs::write(f.root.join("file.pdf"), "replace").is_err());
            assert!(fs::rename(f.root.join("file.pdf"), f.root.join("other.pdf")).is_err());
        }
        f.conn
            .execute("UPDATE knowledge_library SET enabled=0", [])
            .unwrap();
        assert!(read_range(
            &f.conn,
            &f.owner,
            "lib",
            &p.preview_id,
            &p.source_revision,
            "0",
            10
        )
        .unwrap_err()
        .contains("LIBRARY_UNAVAILABLE"));
        close(&f.owner, "lib", &slot.request).unwrap();
        assert!(read_range(
            &f.conn,
            &f.owner,
            "lib",
            &p.preview_id,
            &p.source_revision,
            "0",
            10
        )
        .is_err());
        fs::write(f.root.join("file.pdf"), "now unlocked").unwrap();
    }
    #[test]
    fn corrupt_empty_pdf_and_bad_identity_fail_closed() {
        let f = Fixture::new();
        let bad = f.write("bad.pdf", b"%PDF-1.4 missing EOF");
        let slot = f.slot();
        assert!(prepare(&f.conn, &slot, &bad)
            .unwrap_err()
            .contains("CORRUPT"));
        finish_failed(&slot);
        let empty = f.write("empty.pdf", b"");
        let slot = f.slot();
        assert!(prepare(&f.conn, &slot, &empty)
            .unwrap_err()
            .contains("EMPTY_FILE"));
        finish_failed(&slot);
        f.conn
            .execute(
                "INSERT INTO knowledge_note_index VALUES('lib','unsafe','../outside.pdf','unsafe')",
                [],
            )
            .unwrap();
        let slot = f.slot();
        assert!(load_source(&f.conn, "lib", "unsafe", &slot).is_err());
        finish_failed(&slot);
    }
    #[test]
    fn close_before_open_and_request_reuse_are_isolated() {
        let f = Fixture::new();
        close(&f.owner, "lib", "future").unwrap();
        assert!(begin(&f.owner, "lib", "future")
            .err()
            .unwrap()
            .contains("CANCELLED"));
        let other = begin(&f.owner, "another-lib", "future").unwrap();
        assert!(!other.cancel.load(Ordering::Acquire));
        let slot = f.slot();
        assert!(begin(&f.owner, "lib", &slot.request).is_err());
        close(&f.owner, "another-lib", &slot.request).unwrap();
        assert!(!slot.cancel.load(Ordering::Acquire));
        close(&f.owner, "lib", &slot.request).unwrap();
        assert!(cancelled(&slot).is_err());
    }
    #[test]
    fn closing_active_slots_releases_capacity() {
        let f = Fixture::new();
        for _ in 0..8 {
            let slot = f.slot();
            close(&f.owner, "lib", &slot.request).unwrap();
            assert!(cancelled(&slot).is_err());
        }
    }
    #[test]
    fn unused_ole_default_is_inert_but_real_binary_parts_stay_restricted() {
        let declaration = br#"<Types><Default Extension="bin" ContentType="application/vnd.openxmlformats-officedocument.oleObject"/></Types>"#;
        let mut names = HashSet::from(["word/document.xml".to_string()]);
        check_xml("[Content_Types].xml", declaration, &names).unwrap();
        names.insert("word/embeddings/object.bin".to_string());
        check_xml("[Content_Types].xml", declaration, &names).unwrap();
        let mut types = openxml_parts::ContentTypes::default();
        types.record("Default Extension=\"bin\" ContentType=\"application/vnd.openxmlformats-officedocument.oleObject\"").unwrap();
        // 类型层仅识别受支持的容器声明；声明不是CFB/关系/位置层的安全放行证据。
        types.validate(&names, &HashSet::new()).unwrap();
        let mut disguised = openxml_parts::ContentTypes::default();
        disguised
            .record("Default Extension=\"bin\" ContentType=\"image/png\"")
            .unwrap();
        assert!(disguised.validate(&names, &HashSet::new()).is_err());
        let mut wrong_use = names.clone();
        wrong_use.insert("word/media/unknown.bin".into());
        assert!(types.validate(&wrong_use, &HashSet::new()).is_err());
        let f = Fixture::new();
        let path = f.root.join("declared-unsafe.docx");
        let declarations=br#"<Types><Default Extension="bin" ContentType="application/vnd.openxmlformats-officedocument.oleObject"/></Types>"#;
        fs::write(
            &path,
            stored_zip(&[
                ("[Content_Types].xml", declarations),
                ("_rels/.rels", b"<Relationships/>"),
                ("word/document.xml", b"<document/>"),
                ("word/embeddings/object.bin", b"unsafe"),
            ]),
        )
        .unwrap();
        let error = check_office(&mut File::open(&path).unwrap(), "docx").unwrap_err();
        assert!(
            error.contains("UNSUPPORTED_RESTRICTED")
                && error.contains("嵌入对象")
                && error.contains("OLE")
                && error.contains("word/embeddings/object.bin"),
            "{error}"
        );
        assert!(check_xml("word/document.xml", b"<w:oleObject/>", &HashSet::new()).is_err());
    }
    #[test]
    fn relationships_external_entities_and_legacy_are_restricted() {
        let names = HashSet::from([
            "word/document.xml".to_string(),
            "word/styles.xml".to_string(),
            "xl/worksheets/sheet1.xml".to_string(),
        ]);
        check_xml("word/_rels/document.xml.rels", br#"<Relationships><Relationship Id="r1" Type="style" Target="styles.xml"/></Relationships>"#, &names).unwrap();
        check_xml("word/_rels/document.xml.rels", br#"<Relationships><Relationship Id="r1" Type="style" Target="../word/styles.xml"/></Relationships>"#, &names).unwrap();
        check_xml("xl/_rels/workbook.xml.rels", br#"<Relationships><Relationship Id="r1" Type="worksheet" Target="/xl/worksheets/sheet1.xml"/></Relationships>"#, &names).unwrap();
        assert!(check_xml(
            "word/_rels/document.xml.rels",
            br#"<Relationships><Relationship Id="r1" Target="../../outside.xml"/></Relationships>"#,
            &names
        )
        .unwrap_err()
        .contains("RESTRICTED"));
        assert!(check_xml("word/_rels/document.xml.rels", br#"<Relationships><Relationship Id="r1" Target="https://example.invalid" TargetMode="&#69;xternal"/></Relationships>"#, &names).unwrap_err().contains("RESTRICTED"));
        assert!(check_xml(
            "word/document.xml",
            b"<!DOCTYPE a [<!ENTITY x SYSTEM 'file:///private'>]><a/>",
            &names
        )
        .is_err());
        let f = Fixture::new();
        f.write("legacy.doc", b"opaque");
        let mut file = File::open(f.root.join("legacy.doc")).unwrap();
        assert!(check_office(&mut file, "doc")
            .unwrap_err()
            .contains("CORRUPT"));
    }
    #[test]
    fn legacy_containers_are_classified_without_blanket_rejection() {
        let f = Fixture::new();
        for (ext, stream) in [
            ("doc", "WordDocument"),
            ("dot", "WordDocument"),
            ("xls", "Workbook"),
            ("ppt", "PowerPoint Document"),
            ("pps", "PowerPoint Document"),
            ("pot", "PowerPoint Document"),
        ] {
            let path = f.root.join(format!("sample.{ext}"));
            let mut compound = cfb::create(&path).unwrap();
            compound
                .create_stream(format!("/{stream}"))
                .unwrap()
                .write_all(&[0; 32])
                .unwrap();
            drop(compound);
            check_office(&mut File::open(&path).unwrap(), ext).unwrap();
            // This tests container classification only. Real files are converted in the IPC suite.
        }
        let path = f.root.join("encrypted.doc");
        let mut compound = cfb::create(&path).unwrap();
        let mut header = [0u8; 32];
        header[11] = 1;
        compound
            .create_stream("/WordDocument")
            .unwrap()
            .write_all(&header)
            .unwrap();
        drop(compound);
        assert!(check_office(&mut File::open(&path).unwrap(), "doc")
            .unwrap_err()
            .contains("PASSWORD"));
        let path = f.root.join("macro.xls");
        let mut compound = cfb::create(&path).unwrap();
        compound.create_stream("/Workbook").unwrap();
        compound.create_storage("/VBA").unwrap();
        drop(compound);
        assert!(check_office(&mut File::open(&path).unwrap(), "xls")
            .unwrap_err()
            .contains("RESTRICTED"));
    }
    #[test]
    fn zip_members_cannot_escape_the_archive() {
        use std::io::Cursor;
        let mut zip = zip::ZipWriter::new(Cursor::new(Vec::new()));
        for name in [
            "正常/中文.txt",
            "../outside.txt",
            "C:/outside.txt",
            "a\\outside.txt",
        ] {
            zip.start_file(name, zip::write::SimpleFileOptions::default())
                .unwrap();
            zip.write_all(b"data").unwrap();
        }
        let bytes = zip.finish().unwrap();
        let mut zip = zip::ZipArchive::new(bytes).unwrap();
        assert!(zip_name(&zip.by_index_raw(0).unwrap()).is_ok());
        for index in 1..4 {
            assert!(zip_name(&zip.by_index_raw(index).unwrap()).is_err());
        }
    }

    #[test]
    fn bound_source_and_note_retarget_are_rejected() {
        let f = Fixture::new();
        let note = f.write("a.pdf", &pdf_bytes());
        f.write("b.pdf", &pdf_bytes());
        let slot = f.slot();
        let p = prepare(&f.conn, &slot, &note).unwrap();
        f.conn
            .execute(
                "UPDATE knowledge_note_index SET relativeUri='b.pdf' WHERE noteId=?1",
                [&note],
            )
            .unwrap();
        assert!(read_range(
            &f.conn,
            &f.owner,
            "lib",
            &p.preview_id,
            &p.source_revision,
            "0",
            10
        )
        .unwrap_err()
        .contains("SOURCE_CHANGED"));
        f.conn
            .execute(
                "UPDATE knowledge_note_index SET relativeUri='a.pdf' WHERE noteId=?1",
                [&note],
            )
            .unwrap();
        f.conn
            .execute("UPDATE knowledge_library SET sourceRef='changed-root'", [])
            .unwrap();
        assert!(read_range(
            &f.conn,
            &f.owner,
            "lib",
            &p.preview_id,
            &p.source_revision,
            "0",
            10
        )
        .unwrap_err()
        .contains("SOURCE_CHANGED"));
    }
    fn stored_zip(entries: &[(&str, &[u8])]) -> Vec<u8> {
        let mut data = Vec::new();
        let mut central = Vec::new();
        for (name, payload) in entries {
            let offset = data.len() as u32;
            let checksum = crc32(payload);
            let size = payload.len() as u32;
            data.extend_from_slice(b"PK\x03\x04");
            data.extend_from_slice(&20u16.to_le_bytes());
            for _ in 0..4 {
                data.extend_from_slice(&0u16.to_le_bytes());
            }
            data.extend_from_slice(&checksum.to_le_bytes());
            data.extend_from_slice(&size.to_le_bytes());
            data.extend_from_slice(&size.to_le_bytes());
            data.extend_from_slice(&(name.len() as u16).to_le_bytes());
            data.extend_from_slice(&0u16.to_le_bytes());
            data.extend_from_slice(name.as_bytes());
            data.extend_from_slice(payload);
            central.extend_from_slice(b"PK\x01\x02");
            central.extend_from_slice(&20u16.to_le_bytes());
            central.extend_from_slice(&20u16.to_le_bytes());
            for _ in 0..4 {
                central.extend_from_slice(&0u16.to_le_bytes());
            }
            central.extend_from_slice(&checksum.to_le_bytes());
            central.extend_from_slice(&size.to_le_bytes());
            central.extend_from_slice(&size.to_le_bytes());
            central.extend_from_slice(&(name.len() as u16).to_le_bytes());
            for _ in 0..4 {
                central.extend_from_slice(&0u16.to_le_bytes());
            }
            central.extend_from_slice(&0u32.to_le_bytes());
            central.extend_from_slice(&offset.to_le_bytes());
            central.extend_from_slice(name.as_bytes());
        }
        let offset = data.len() as u32;
        data.extend_from_slice(&central);
        data.extend_from_slice(b"PK\x05\x06");
        data.extend_from_slice(&[0u8; 4]);
        data.extend_from_slice(&(entries.len() as u16).to_le_bytes());
        data.extend_from_slice(&(entries.len() as u16).to_le_bytes());
        data.extend_from_slice(&(central.len() as u32).to_le_bytes());
        data.extend_from_slice(&offset.to_le_bytes());
        data.extend_from_slice(&[0u8; 2]);
        data
    }
    #[test]
    fn large_xml_and_rtf_are_streamed_without_size_ceiling() {
        let f = Fixture::new();
        let body = format!(
            "<document><p>{}</p></document>",
            "ordinary text ".repeat(400_000)
        );
        let package = stored_zip(&[
            ("[Content_Types].xml", b"<Types/>"),
            ("_rels/.rels", b"<Relationships/>"),
            ("word/document.xml", body.as_bytes()),
        ]);
        let path = f.root.join("large-xml.docx");
        fs::write(&path, package).unwrap();
        check_openxml(&mut File::open(path).unwrap(), "docx").unwrap();
        let rtf = f.root.join("large.rtf");
        let mut file = File::create(&rtf).unwrap();
        use std::io::Write;
        file.write_all(b"{\\rtf1 ").unwrap();
        for _ in 0..300 {
            file.write_all(&[b'a'; 65536]).unwrap();
        }
        file.write_all(b"}").unwrap();
        drop(file);
        check_office(&mut File::open(&rtf).unwrap(), "rtf").unwrap();
        let mut file = fs::OpenOptions::new().append(true).open(&rtf).unwrap();
        file.write_all(b"\\objdata malicious").unwrap();
        drop(file);
        assert!(check_office(&mut File::open(rtf).unwrap(), "rtf").is_err());
    }
    #[test]
    fn malformed_bomb_and_macro_packages_are_rejected() {
        let f = Fixture::new();
        let base = [
            ("[Content_Types].xml", b"<Types/>" as &[u8]),
            ("_rels/.rels", b"<Relationships/>" as &[u8]),
            ("word/document.xml", b"<document/>" as &[u8]),
        ];
        for (suffix, extra) in [
            ("macro", "word/vbaProject.bin"),
            ("embedded", "word/embeddings/oleObject.bin"),
            ("script", "word/media/active.svg"),
            ("traversal", "../outside.xml"),
        ] {
            let mut entries = base.to_vec();
            entries.push((extra, b"unsafe"));
            let path = f.root.join(format!("{suffix}.docx"));
            fs::write(&path, stored_zip(&entries)).unwrap();
            assert!(check_openxml(&mut File::open(&path).unwrap(), "docx")
                .unwrap_err()
                .contains("RESTRICTED"));
        }
        let mut bomb = stored_zip(&base);
        let index = bomb.windows(4).position(|w| w == b"PK\x01\x02").unwrap();
        bomb[index + 24..index + 28].copy_from_slice(&(300 * 1024 * 1024u32).to_le_bytes());
        let path = f.root.join("bomb.docx");
        fs::write(&path, bomb).unwrap();
        assert!(check_openxml(&mut File::open(&path).unwrap(), "docx").is_err());
        let path = f.root.join("valid.docx");
        fs::write(&path, stored_zip(&base)).unwrap();
        check_openxml(&mut File::open(&path).unwrap(), "docx").unwrap();
        let names = HashSet::from(["word/styles.xml".to_string()]);
        assert!(check_xml("word/_rels/document.xml.rels", br#"<Relationships><Relationship Target="styles.xml" TargetMode="Maybe"/></Relationships>"#, &names).is_err());
    }

    #[test]
    fn bug022_static_svg_and_vml_packages_are_readable() {
        let f = Fixture::new();
        for (ext, main, part, kind, graphic) in [
            (
                "docx",
                "word/document.xml",
                "word/media/image1.svg",
                "image/svg+xml",
                r##"<svg xmlns="http://www.w3.org/2000/svg"><defs><linearGradient id="g"><stop offset="0" stop-color="red"/></linearGradient></defs><rect width="100" height="80" fill="url(#g)"/><text x="4" y="20">SVG ordinary text</text></svg>"##,
            ),
            (
                "pptx",
                "ppt/presentation.xml",
                "ppt/media/image1.svg",
                "image/svg+xml",
                r#"<svg xmlns="http://www.w3.org/2000/svg"><path d="M0 0 L10 10"/></svg>"#,
            ),
            (
                "xlsx",
                "xl/workbook.xml",
                "xl/drawings/commentsDrawing1.vml",
                "application/vnd.openxmlformats-officedocument.vmlDrawing",
                r#"<xml xmlns:v="urn:schemas-microsoft-com:vml" xmlns:x="urn:schemas-microsoft-com:office:excel"><v:shape id="note" style="position:absolute"><v:textbox><div>ordinary comment</div></v:textbox><x:ClientData ObjectType="Note"><x:MoveWithCells/><x:Row>0</x:Row></x:ClientData></v:shape></xml>"#,
            ),
        ] {
            let content =
                format!(r#"<Types><Override PartName="/{part}" ContentType="{kind}"/></Types>"#);
            let data = stored_zip(&[
                ("[Content_Types].xml", content.as_bytes()),
                ("_rels/.rels", b"<Relationships/>"),
                (main, b"<document/>"),
                (part, graphic.as_bytes()),
            ]);
            let path = f.root.join(format!("graphic.{ext}"));
            fs::write(&path, data).unwrap();
            check_office(&mut File::open(&path).unwrap(), ext).unwrap();
        }
    }

    #[test]
    fn bug022_printer_parts_require_type_and_relationship_for_all_formats() {
        let f = Fixture::new();
        for (ext, root, main) in [
            ("docx", "word", "document.xml"),
            ("xlsx", "xl", "workbook.xml"),
            ("pptx", "ppt", "presentation.xml"),
        ] {
            let part = format!("{root}/printerSettings/printerSettings1.bin");
            let main = format!("{root}/{main}");
            let rel = format!("{root}/_rels/main.xml.rels");
            let kind = openxml_parts::printer_type(&part).unwrap();
            let types = format!(
                r#"<Types><Override PartName="/{part}" ContentType="{kind}"/><Default Extension="bin" ContentType="application/vnd.openxmlformats-officedocument.oleObject"/></Types>"#
            );
            let relationship=br#"<Relationships><Relationship Id="r1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/printerSettings" Target="printerSettings/printerSettings1.bin"/></Relationships>"#;
            let path = f.root.join(format!("printer.{ext}"));
            for (types, rels, pass) in [
                (types.as_bytes(), relationship.as_slice(), true),
                (b"<Types/>", relationship.as_slice(), false),
                (types.as_bytes(), b"<Relationships/>", false),
            ] {
                fs::write(
                    &path,
                    stored_zip(&[
                        ("[Content_Types].xml", types),
                        ("_rels/.rels", b"<Relationships/>"),
                        (&main, b"<document/>"),
                        (&rel, rels),
                        (&part, &[0; 220]),
                    ]),
                )
                .unwrap();
                assert_eq!(
                    check_office(&mut File::open(&path).unwrap(), ext).is_ok(),
                    pass,
                    "{ext}"
                );
            }
        }
    }

    #[test]
    fn bug022_graphic_scripts_external_resources_and_controls_stay_restricted() {
        for graphic in [
            r#"<svg><script>alert(1)</script></svg>"#,
            r#"<svg onload="alert(1)"/>"#,
            r#"<svg><image href="https://example.invalid/x"/></svg>"#,
            r#"<svg><image href="&#104;ttps://example.invalid/x"/></svg>"#,
            r#"<svg><foreignObject><div>html</div></foreignObject></svg>"#,
            r#"<svg><style>rect{fill:url(&#104;ttps://example.invalid/x)}</style></svg>"#,
            r#"<svg><rect style="fill:u\72l(//example.invalid/x)"/></svg>"#,
            r#"<!DOCTYPE svg [<!ENTITY x SYSTEM 'file:///private'>]><svg/>"#,
            r#"<svg><use href="file:///private"/></svg>"#,
            r#"<svg><animate attributeName="href"/></svg>"#,
            r#"<svg/><svg/>"#,
            r#"<svg><rect>"#,
        ] {
            assert!(
                openxml_parts::check_graphic(
                    std::io::Cursor::new(graphic),
                    "word/media/image1.svg"
                )
                .is_err(),
                "{graphic}"
            );
        }
        for graphic in [
            r#"<xml><ClientData ObjectType="Button"/></xml>"#,
            r#"<xml><OLEObject/></xml>"#,
            r#"<xml><imagedata src="https://example.invalid/x"/></xml>"#,
        ] {
            assert!(openxml_parts::check_graphic(
                std::io::Cursor::new(graphic),
                "xl/drawings/a.vml"
            )
            .is_err());
        }
    }

    #[test]
    fn bug022_actual_macro_types_cannot_hide_in_graphics_or_printer_parts() {
        for (name, kind) in [
            (
                "word/media/image.svg",
                "application/vnd.ms-office.vbaProject",
            ),
            (
                "word/printerSettings/printerSettings1.bin",
                "application/vnd.openxmlformats-officedocument.oleObject",
            ),
            ("word/media/image.svg", "image/png"),
        ] {
            let mut types = openxml_parts::ContentTypes::default();
            types
                .record(&format!(
                    r#"Override PartName="/{name}" ContentType="{kind}""#
                ))
                .unwrap();
            assert!(types
                .validate(
                    &HashSet::from([name.to_string()]),
                    &HashSet::from([name.to_string()])
                )
                .is_err());
        }
    }

    #[test]
    fn bug022_normal_body_keywords_are_not_external_fields() {
        let f = Fixture::new();
        let path = f.root.join("words.docx");
        for (body, pass) in [
            (
                "<document><t>DDE and INCLUDETEXT are documentation words.</t></document>",
                true,
            ),
            (
                "<document><instrText>DDEAUTO secret</instrText></document>",
                false,
            ),
        ] {
            fs::write(
                &path,
                stored_zip(&[
                    ("[Content_Types].xml", b"<Types/>"),
                    ("_rels/.rels", b"<Relationships/>"),
                    ("word/document.xml", body.as_bytes()),
                ]),
            )
            .unwrap();
            assert_eq!(
                check_office(&mut File::open(&path).unwrap(), "docx").is_ok(),
                pass
            );
        }
    }

    #[test]
    fn bug022_restricted_errors_identify_the_actual_part() {
        let f = Fixture::new();
        let path = f.root.join("object.docx");
        fs::write(
            &path,
            stored_zip(&[
                ("[Content_Types].xml", b"<Types/>"),
                ("_rels/.rels", b"<Relationships/>"),
                ("word/document.xml", b"<document/>"),
                ("word/embeddings/oleObject1.bin", b"unsafe"),
            ]),
        )
        .unwrap();
        let error = check_office(&mut File::open(&path).unwrap(), "docx").unwrap_err();
        assert!(
            error.contains("嵌入对象")
                && error.contains("word/embeddings/oleObject1.bin")
                && !error.contains("文档含宏")
        );
    }

    #[test]
    fn cr168_office_settings_rels_and_hyperlink_are_not_restricted() {
        let f = Fixture::new();
        let template = f.root.join("cr168-template.docx");
        fs::write(
            &template,
            stored_zip(&[
                ("[Content_Types].xml", b"<Types/>"),
                ("_rels/.rels", b"<Relationships/>"),
                ("word/document.xml", b"<document/>"),
                (
                    "word/settings.xml",
                    b"<w:settings><w:attachedTemplate r:id=\"rId1\"/></w:settings>",
                ),
                (
                    "word/_rels/settings.xml.rels",
                    b"<Relationships><Relationship Id=\"rId1\" Type=\"http://schemas.openxmlformats.org/officeDocument/2006/relationships/attachedTemplate\" Target=\"file:///C:/Users/demo/AppData/Roaming/Microsoft/Templates/Normal.dotm\" TargetMode=\"External\"/></Relationships>",
                ),
            ]),
        )
        .unwrap();
        check_office(&mut File::open(&template).unwrap(), "docx").unwrap();

        for (ext, main, rels) in [
            ("docx", "word/document.xml", "word/_rels/document.xml.rels"),
            ("xlsx", "xl/workbook.xml", "xl/_rels/workbook.xml.rels"),
            (
                "pptx",
                "ppt/presentation.xml",
                "ppt/_rels/presentation.xml.rels",
            ),
        ] {
            let path = f.root.join(format!("cr168-hyperlink.{ext}"));
            fs::write(
                &path,
                stored_zip(&[
                    ("[Content_Types].xml", b"<Types/>"),
                    ("_rels/.rels", b"<Relationships/>"),
                    (main, b"<document/>"),
                    (
                        rels,
                        b"<Relationships><Relationship Id=\"rId1\" Type=\"http://schemas.openxmlformats.org/officeDocument/2006/relationships/hyperlink\" Target=\"https://example.com/doc\" TargetMode=\"External\"/></Relationships>",
                    ),
                ]),
            )
            .unwrap();
            check_office(&mut File::open(&path).unwrap(), ext).unwrap();
        }

        let unknown = f.root.join("cr168-unknown-relation.docx");
        fs::write(
            &unknown,
            stored_zip(&[
                ("[Content_Types].xml", b"<Types/>"),
                ("_rels/.rels", b"<Relationships/>"),
                ("word/document.xml", b"<document/>"),
                (
                    "word/_rels/document.xml.rels",
                    b"<Relationships><Relationship Id=\"rId1\" Type=\"http://example.invalid/unknown\" Target=\"https://example.com/\" TargetMode=\"External\"/></Relationships>",
                ),
            ]),
        )
        .unwrap();
        assert!(check_office(&mut File::open(&unknown).unwrap(), "docx")
            .unwrap_err()
            .contains("RESTRICTED"));

        let macro_doc = f.root.join("cr168-macro.docx");
        fs::write(
            &macro_doc,
            stored_zip(&[
                ("[Content_Types].xml", b"<Types/>"),
                ("_rels/.rels", b"<Relationships/>"),
                ("word/document.xml", b"<document/>"),
                ("word/vbaProject.bin", b"unsafe"),
            ]),
        )
        .unwrap();
        assert!(check_office(&mut File::open(&macro_doc).unwrap(), "docx")
            .unwrap_err()
            .contains("宏"));

        let field_doc = f.root.join("cr168-field.docx");
        fs::write(
            &field_doc,
            stored_zip(&[
                ("[Content_Types].xml", b"<Types/>"),
                ("_rels/.rels", b"<Relationships/>"),
                (
                    "word/document.xml",
                    b"<document><instrText>DDEAUTO secret</instrText></document>",
                ),
            ]),
        )
        .unwrap();
        assert!(check_office(&mut File::open(&field_doc).unwrap(), "docx").is_err());
    }
}

fn le16(bytes: &[u8], at: usize) -> Result<u16, String> {
    bytes
        .get(at..at + 2)
        .map(|b| u16::from_le_bytes([b[0], b[1]]))
        .ok_or("CORRUPT: ZIP结构不完整".into())
}
fn le32(bytes: &[u8], at: usize) -> Result<u32, String> {
    bytes
        .get(at..at + 4)
        .map(|b| u32::from_le_bytes([b[0], b[1], b[2], b[3]]))
        .ok_or("CORRUPT: ZIP结构不完整".into())
}
fn xml_unescape(text: &str) -> Result<String, String> {
    let mut out = String::with_capacity(text.len());
    let mut remaining = text;
    while let Some(at) = remaining.find('&') {
        out.push_str(&remaining[..at]);
        let rest = &remaining[at + 1..];
        let end = rest
            .find(';')
            .filter(|v| *v <= 12)
            .ok_or("UNSUPPORTED_RESTRICTED: 不支持的XML实体")?;
        let name = &rest[..end];
        let c = match name {
            "amp" => '&',
            "lt" => '<',
            "gt" => '>',
            "quot" => '"',
            "apos" => '\'',
            _ => {
                let number = if let Some(hex) = name.strip_prefix("#x") {
                    u32::from_str_radix(hex, 16).ok()
                } else {
                    name.strip_prefix('#').and_then(|s| s.parse::<u32>().ok())
                };
                number
                    .and_then(char::from_u32)
                    .ok_or("UNSUPPORTED_RESTRICTED: 拒绝自定义XML实体")?
            }
        };
        out.push(c);
        remaining = &rest[end + 1..];
    }
    out.push_str(remaining);
    Ok(out)
}
fn xml_attributes(tag: &str) -> Result<HashMap<String, String>, String> {
    let bytes = tag.as_bytes();
    let mut i = 0;
    let mut attrs = HashMap::new();
    // Skip element name, then parse only quoted attributes; malformed XML fails closed.
    while i < bytes.len() && !bytes[i].is_ascii_whitespace() {
        i += 1;
    }
    while i < bytes.len() {
        while i < bytes.len() && bytes[i].is_ascii_whitespace() {
            i += 1;
        }
        if i == bytes.len() || bytes[i] == b'/' || bytes[i] == b'?' {
            break;
        }
        let start = i;
        while i < bytes.len() && !bytes[i].is_ascii_whitespace() && bytes[i] != b'=' {
            i += 1;
        }
        let name = &tag[start..i];
        while i < bytes.len() && bytes[i].is_ascii_whitespace() {
            i += 1;
        }
        if name.is_empty() || bytes.get(i) != Some(&b'=') {
            return Err("CORRUPT: XML属性无效".into());
        }
        i += 1;
        while i < bytes.len() && bytes[i].is_ascii_whitespace() {
            i += 1;
        }
        let quote = *bytes.get(i).ok_or("CORRUPT")?;
        if quote != b'\'' && quote != b'"' {
            return Err("CORRUPT: XML属性必须加引号".into());
        }
        i += 1;
        let start = i;
        while i < bytes.len() && bytes[i] != quote {
            i += 1;
        }
        if i == bytes.len() {
            return Err("CORRUPT: XML属性未结束".into());
        }
        if attrs
            .insert(name.to_ascii_lowercase(), xml_unescape(&tag[start..i])?)
            .is_some()
        {
            return Err("CORRUPT: XML重复属性".into());
        }
        i += 1;
    }
    Ok(attrs)
}
fn check_xml(name: &str, bytes: &[u8], names: &HashSet<String>) -> Result<(), String> {
    let text = std::str::from_utf8(bytes)
        .map_err(|_| "UNSUPPORTED_RESTRICTED: 只接受UTF-8 OpenXML部件")?;
    let lower = text.to_ascii_lowercase();
    if lower.contains("<!doctype") || lower.contains("<!entity") || lower.contains('\0') {
        return Err("UNSUPPORTED_RESTRICTED: 拒绝XML外部实体或DOCTYPE".into());
    }
    // Declarations describe possible types, not necessarily present parts.
    // Validate the resolved type of actual parts after loading all declarations.
    if name == "[Content_Types].xml" {
        return Ok(());
    }
    let decoded = xml_unescape(text)?.to_ascii_lowercase();
    for feature in [
        "vnd.ms-office.vbaproject",
        "macroenabled",
        "activex",
        "ddeauto",
        "dde ",
        "includepicture ",
        "includetext ",
        " altchunk",
        ":altchunk",
    ] {
        if decoded.contains(feature) {
            return Err(openxml_parts::restricted(
                name,
                "部件包含宏、活动对象或外部更新字段",
            ));
        }
    }
    if !name.ends_with(".rels") {
        openxml_parts::embedded_reference(
            name,
            text.trim_start_matches('<').trim_end_matches('>'),
        )?;
        return Ok(());
    }
    let mut rest = text;
    while let Some(at) = rest.find('<') {
        rest = &rest[at + 1..];
        let end = rest.find('>').ok_or("CORRUPT: XML标签未结束")?;
        let tag = &rest[..end];
        rest = &rest[end + 1..];
        let element = tag
            .split_ascii_whitespace()
            .next()
            .unwrap_or("")
            .trim_end_matches('/')
            .rsplit(':')
            .next()
            .unwrap_or("");
        if element != "Relationship" {
            continue;
        }
        let attrs = xml_attributes(tag)?;
        if let Some(mode) = attrs.get("targetmode") {
            if !mode.eq_ignore_ascii_case("Internal") {
                if openxml_parts::cached_external_relation(name, &attrs)
                    || openxml_parts::workbook_link_relation(name, &attrs)
                    || openxml_parts::inert_external_relation(name, &attrs)
                {
                    continue;
                }
                return Err(openxml_parts::restricted(
                    name,
                    "文档包含外部或未知关系模式，未联网打开",
                ));
            }
        }
        let target = attrs.get("target").ok_or("CORRUPT: 关系缺少Target")?;
        openxml_parts::relationship_target(name, target, names)?;
    }
    Ok(())
}
#[cfg(test)]
fn crc32(bytes: &[u8]) -> u32 {
    let mut crc = !0u32;
    for &b in bytes {
        crc ^= b as u32;
        for _ in 0..8 {
            crc = (crc >> 1) ^ (0xedb88320u32 & (0u32.wrapping_sub(crc & 1)));
        }
    }
    !crc
}
fn check_openxml(file: &mut File, format: &str) -> Result<(), String> {
    // 累计展开预算与实际源大小成比例，不恢复曾移除的Office文件大小上限。
    let source_bytes = file.metadata().map_err(|_| "READ_FAILED")?.len();
    let mut budget = source_bytes.saturating_mul(1000).max(1024 * 1024);
    check_openxml_package(file, format, 0, &mut budget)
}

fn openxml_io_error(error: String, fallback: &str) -> String {
    if error.starts_with("OFFICE_OPEN_") {
        error
    } else {
        fallback.into()
    }
}

fn check_openxml_package(
    file: &mut File,
    format: &str,
    depth: usize,
    budget: &mut u64,
) -> Result<(), String> {
    use super::onlyoffice::open_task::{checkpoint, copy_checked};
    checkpoint()?;
    if depth > 8 {
        return Err("UNSUPPORTED_RESTRICTED: OpenXML嵌套层数异常".into());
    }
    file.seek(SeekFrom::Start(0)).map_err(|_| "READ_FAILED")?;
    let mut archive = zip::ZipArchive::new(std::io::BufReader::new(&mut *file))
        .map_err(|_| "CORRUPT: OpenXML包目录无效")?;
    let directory = archive.central_directory_start();
    let mut ranges = Vec::new();
    let mut names = HashSet::new();
    let mut entries = HashSet::new();
    for index in 0..archive.len() {
        checkpoint()?;
        let part = archive
            .by_index_raw(index)
            .map_err(|_| "CORRUPT: OpenXML部件无效")?;
        // OpenXML 包内路径越界/符号链接按“受限包”处理，与宏/嵌入对象同一契约；
        // 通用压缩包浏览仍沿用 CORRUPT 文案，避免改变既有用户体验。
        zip_name(&part)
            .map_err(|_| "UNSUPPORTED_RESTRICTED: OpenXML包含越界路径或链接".to_string())?;
        if part.encrypted() {
            return Err("PASSWORD: OpenXML已加密".into());
        }
        let start = part.header_start();
        let end = part
            .data_start()
            .checked_add(part.compressed_size())
            .ok_or("CORRUPT: OpenXML部件越界")?;
        if start >= directory || end > directory {
            return Err("CORRUPT: OpenXML部件与目录重叠".into());
        }
        ranges.push((start, end));
        let name = part.name().to_string();
        if !entries.insert(name.clone()) {
            return Err("CORRUPT: OpenXML路径重复".into());
        }
        if part.is_dir() {
            if part.size() != 0 {
                return Err("CORRUPT: OpenXML目录包含非空数据".into());
            }
            continue;
        }
        names.insert(name.clone());
        *budget = budget
            .checked_sub(part.size())
            .ok_or("UNSUPPORTED_RESTRICTED: OpenXML压缩膨胀率异常")?;
        let lower = name.to_ascii_lowercase();
        let reason = if lower.contains("vbaproject") {
            Some("文档包含宏，当前不支持打开")
        } else if lower.contains("/embeddings/")
            && openxml_parts::embedded_format(&name).is_none()
            && openxml_parts::embedded_relationship_source(&name).is_none()
            && !openxml_parts::ole_part(&name)
        {
            Some("文档包含嵌入对象，当前不支持打开")
        } else if lower.contains("/activex/") {
            Some("文档包含活动控件，当前不支持打开")
        } else if lower.contains("/externallinks/")
            && !(depth > 0
                && format == "xlsx"
                && (openxml_parts::workbook_link_part(&name)
                    || openxml_parts::relationship_source(&name)
                        .is_some_and(|source| openxml_parts::workbook_link_part(&source))))
        {
            Some("文档包含外部更新关系，当前不支持打开")
        } else if lower.ends_with(".bin")
            && openxml_parts::printer_type(&name).is_none()
            && !openxml_parts::ole_part(&name)
        {
            Some("文档包含未支持的二进制部件")
        } else if lower.contains("encryptedpackage") {
            Some("文档包含加密部件")
        } else if [".html", ".htm", ".js", ".exe", ".dll"]
            .iter()
            .any(|suffix| lower.ends_with(suffix))
        {
            Some("文档包含未支持的活动部件")
        } else {
            None
        };
        if let Some(reason) = reason {
            return Err(openxml_parts::restricted(&name, reason));
        }
        // Expansion ratio is a package integrity/resource constraint, never a source file-size ceiling.
        if part.size() > 1024 * 1024
            && part.size() > part.compressed_size().max(1).saturating_mul(1000)
        {
            return Err("UNSUPPORTED_RESTRICTED: OpenXML压缩膨胀率异常".into());
        }
    }
    ranges.sort_unstable();
    if ranges.windows(2).any(|pair| pair[0].1 > pair[1].0) {
        return Err("CORRUPT: OpenXML部件重叠".into());
    }
    let main = match format {
        "docx" => "word/document.xml",
        "pptx" => "ppt/presentation.xml",
        "xlsx" => "xl/workbook.xml",
        _ => return Err("UNSUPPORTED".into()),
    };
    if !names.contains("[Content_Types].xml")
        || !names.contains("_rels/.rels")
        || !names.contains(main)
    {
        return Err("CORRUPT: OpenXML主部件缺失".into());
    }
    let mut content_types = openxml_parts::ContentTypes::default();
    let mut printers = HashSet::new();
    let mut embedded_links = openxml_parts::EmbeddedLinks::default();
    for index in 0..archive.len() {
        checkpoint()?;
        let mut part = archive
            .by_index(index)
            .map_err(|_| "CORRUPT: OpenXML无法解压")?;
        let name = part.name().to_string();
        let lower = name.to_ascii_lowercase();
        if part.is_dir() {
            // 空目录仍读至EOF，以校验压缩流／CRC；不能仅相信目录声明。
            if copy_checked(&mut part, &mut std::io::sink())
                .map_err(|error| openxml_io_error(error, "CORRUPT: OpenXML目录CRC无效"))?
                != 0
            {
                return Err("CORRUPT: OpenXML目录包含非空数据".into());
            }
            continue;
        }
        if let Some(embedded_format) = openxml_parts::embedded_format(&name) {
            let mut temporary = openxml_parts::EmbeddedTemp::new()?;
            let size = part.size();
            let copied = copy_checked(&mut part, temporary.file()).map_err(|error| {
                openxml_io_error(
                    error,
                    &openxml_parts::restricted(&name, "嵌入文档内容或CRC无效"),
                )
            })?;
            if copied != size {
                return Err(openxml_parts::restricted(&name, "嵌入文档内容或CRC无效"));
            }
            check_openxml_package(temporary.file(), embedded_format, depth + 1, budget).map_err(
                |error| openxml_io_error(error.clone(), &openxml_parts::restricted(&name, &error)),
            )?;
            continue;
        }
        if openxml_parts::ole_part(&name) {
            // CR-142 第 3 条：只放行受检惰性 CFB；交给内核前替换为格式合法的静态文本或形状占位。
            let mut bytes = Vec::new();
            copy_checked(&mut part, &mut bytes)
                .map_err(|error| openxml_io_error(error, "CORRUPT: OLE部件无法读取或CRC无效"))?;
            if bytes.len() as u64 != part.size() {
                return Err(openxml_parts::restricted(&name, "OLE部件长度不一致"));
            }
            openxml_parts::validate_ole(&bytes).map_err(|reason| {
                openxml_parts::restricted(&name, &format!("嵌入对象受限：{reason}"))
            })?;
            continue;
        }
        if openxml_parts::printer_type(&name).is_some() {
            let mut prefix = [0u8; 8];
            let read = part
                .read(&mut prefix)
                .map_err(|_| "CORRUPT: 打印设置无法读取")?;
            if read == 0
                || prefix.starts_with(b"MZ")
                || prefix.starts_with(b"PK\x03\x04")
                || prefix == [0xd0, 0xcf, 0x11, 0xe0, 0xa1, 0xb1, 0x1a, 0xe1]
            {
                return Err(openxml_parts::restricted(
                    &name,
                    "打印设置实际包含活动容器或无效内容",
                ));
            }
            copy_checked(&mut part, &mut std::io::sink())
                .map_err(|error| openxml_io_error(error, "CORRUPT: 打印设置CRC无效"))?;
            continue;
        }
        if lower.ends_with(".svg") || lower.ends_with(".vml") {
            openxml_parts::check_graphic(std::io::BufReader::with_capacity(65536, part), &name)?;
            continue;
        }
        if !name.ends_with(".xml") && !name.ends_with(".rels") {
            continue;
        }
        let mut reader =
            quick_xml::Reader::from_reader(std::io::BufReader::with_capacity(65536, part));
        let mut buffer = Vec::new();
        let mut trailing = String::new();
        let mut field = false;
        let mut chart_cache = openxml_parts::ChartCache::default();
        let is_chart = openxml_parts::chart_part(&name);
        loop {
            checkpoint()?;
            use quick_xml::events::Event;
            let event = reader
                .read_event_into(&mut buffer)
                .map_err(|_| "CORRUPT: XML结构或CRC无效")?;
            if is_chart {
                chart_cache.event(&event)?;
            }
            match event {
                Event::Eof => break,
                Event::DocType(_) => {
                    return Err("UNSUPPORTED_RESTRICTED: 拒绝XML外部实体或DOCTYPE".into())
                }
                Event::Start(tag) | Event::Empty(tag) => {
                    trailing.clear();
                    let mut bytes = Vec::with_capacity(tag.len() + 2);
                    bytes.push(b'<');
                    bytes.extend_from_slice(&tag);
                    bytes.push(b'>');
                    check_xml(&name, &bytes, &names)?;
                    let tag = std::str::from_utf8(&tag).map_err(|_| "CORRUPT: XML文本编码无效")?;
                    let element = tag
                        .split_ascii_whitespace()
                        .next()
                        .unwrap_or("")
                        .trim_end_matches('/')
                        .rsplit(':')
                        .next()
                        .unwrap_or("");
                    field = element.eq_ignore_ascii_case("instrText");
                    if name == "[Content_Types].xml" {
                        content_types.record(tag)?;
                    }
                    embedded_links.record(&name, tag, &names)?;
                    if name.ends_with(".rels") {
                        let attrs = xml_attributes(tag)?;
                        if attrs.get("type").is_some_and(|v|v=="http://schemas.openxmlformats.org/officeDocument/2006/relationships/printerSettings"||v=="http://purl.oclc.org/ooxml/officeDocument/relationships/printerSettings") {
                            if let Some(target)=attrs.get("target") {
                                let parent=if name=="_rels/.rels" {""}else{name.rsplit_once("/_rels/").map(|v|v.0).unwrap_or("")};
                                let mut path:Vec<&str>=if target.starts_with('/') {Vec::new()}else{parent.split('/').filter(|v|!v.is_empty()).collect()};
                                for part in target.trim_start_matches('/').split('/') {match part {""|"."=>{},".."=>{path.pop();},_=>path.push(part)}}
                                printers.insert(path.join("/"));
                            }
                        }
                    }
                }
                Event::Text(text) => {
                    if text.contains(&0) {
                        return Err("CORRUPT: XML含无效字符".into());
                    }
                    if field {
                        scan_office_fields(
                            &mut trailing,
                            std::str::from_utf8(&text).map_err(|_| "CORRUPT: XML文本编码无效")?,
                        )
                        .map_err(|_| openxml_parts::restricted(&name, "文档包含外部更新字段"))?;
                    }
                }
                Event::CData(text) => {
                    if text.contains(&0) {
                        return Err("CORRUPT: XML含无效字符".into());
                    }
                    if field {
                        scan_office_fields(
                            &mut trailing,
                            std::str::from_utf8(&text).map_err(|_| "CORRUPT: XML文本编码无效")?,
                        )
                        .map_err(|_| openxml_parts::restricted(&name, "文档包含外部更新字段"))?;
                    }
                }
                Event::GeneralRef(reference) => {
                    let reference =
                        std::str::from_utf8(&reference).map_err(|_| "CORRUPT: XML实体编码无效")?;
                    let value = xml_unescape(&format!("&{reference};"))?;
                    if field {
                        scan_office_fields(&mut trailing, &value).map_err(|_| {
                            openxml_parts::restricted(&name, "文档包含外部更新字段")
                        })?;
                    }
                }
                Event::End(_) => {
                    trailing.clear();
                    field = false;
                }
                _ => {}
            }
            buffer.clear();
        }
        if is_chart {
            embedded_links.cache(&name, &chart_cache);
        }
    }
    content_types.validate(&names, &printers)?;
    if depth > 0 {
        content_types.validate_embedded_main(main, format)?;
    }
    embedded_links.validate()?;
    let count = archive.len();
    drop(archive);
    file.seek(SeekFrom::Start(directory))
        .map_err(|_| "READ_FAILED")?;
    // zip's name table deduplicates entries. Reject any extra record it omitted.
    for _ in 0..count {
        let mut header = [0u8; 46];
        file.read_exact(&mut header)
            .map_err(|_| "CORRUPT: OpenXML目录不完整")?;
        if &header[..4] != b"PK\x01\x02" {
            return Err("CORRUPT: OpenXML目录结构无效".into());
        }
        let skip = i64::from(le16(&header, 28)?)
            + i64::from(le16(&header, 30)?)
            + i64::from(le16(&header, 32)?);
        file.seek(SeekFrom::Current(skip))
            .map_err(|_| "READ_FAILED")?;
    }
    let mut marker = [0u8; 4];
    file.read_exact(&mut marker)
        .map_err(|_| "CORRUPT: OpenXML目录未结束")?;
    if !matches!(&marker, b"PK\x05\x06" | b"PK\x06\x06") {
        return Err("CORRUPT: OpenXML包目录含重复或额外记录".into());
    }
    Ok(())
}

fn scan_office_fields(trailing: &mut String, text: &str) -> Result<(), String> {
    let combined = std::mem::take(trailing) + &text.to_ascii_lowercase();
    if combined.contains('\0')
        || ["ddeauto", "dde ", "includepicture ", "includetext "]
            .iter()
            .any(|feature| combined.contains(feature))
    {
        return Err("UNSUPPORTED_RESTRICTED: 文档含外部更新字段或无效字符".into());
    }
    let start = combined
        .char_indices()
        .rev()
        .nth(31)
        .map(|(index, _)| index)
        .unwrap_or(0);
    trailing.push_str(&combined[start..]);
    Ok(())
}

pub(super) fn check_office(file: &mut File, format: &str) -> Result<(), String> {
    file.seek(SeekFrom::Start(0)).map_err(|_| "READ_FAILED")?;
    match format {
        "docx" | "pptx" | "xlsx" => check_openxml(file, format),
        "rtf" => {
            let mut prefix = [0u8; 5];
            file.read_exact(&mut prefix)
                .map_err(|_| "CORRUPT: RTF签名不完整")?;
            if &prefix != b"{\\rtf" {
                return Err("CORRUPT: RTF签名无效".into());
            }
            let mut buffer = [0u8; 65536];
            let mut carry = String::new();
            loop {
                let n = file.read(&mut buffer).map_err(|_| "READ_FAILED")?;
                if n == 0 {
                    break;
                }
                let text = carry + &String::from_utf8_lossy(&buffer[..n]).to_ascii_lowercase();
                for feature in [
                    "\\object",
                    "\\objdata",
                    "\\field",
                    "\\filetbl",
                    "\\bin",
                    "\\datafield",
                ] {
                    if text.contains(feature) {
                        return Err("UNSUPPORTED_RESTRICTED: RTF包含未支持的对象或外部字段".into());
                    }
                }
                carry = text
                    .chars()
                    .rev()
                    .take(64)
                    .collect::<Vec<_>>()
                    .into_iter()
                    .rev()
                    .collect();
            }
            Ok(())
        }
        "doc" | "dot" | "ppt" | "pps" | "pot" | "xls" => check_compound_office(file, format),
        _ => Err("UNSUPPORTED".into()),
    }
}

fn check_compound_office(file: &mut File, format: &str) -> Result<(), String> {
    let mut compound =
        cfb::CompoundFile::open(file).map_err(|_| "CORRUPT: 旧版Office容器损坏或格式不符")?;
    let entries: Vec<_> = compound
        .walk()
        .take(8193)
        .map(|entry| (entry.path().to_path_buf(), entry.len()))
        .collect();
    if entries.len() > 8192 {
        return Err("SOURCE_TOO_LARGE: Office容器目录超限".into());
    }
    for (path, _) in &entries {
        let name = path.to_string_lossy().to_ascii_lowercase();
        if name.contains("encryptedpackage")
            || name.contains("encryptioninfo")
            || name.contains("encryptedsummary")
        {
            return Err("PASSWORD: 文件已加密".into());
        }
        if [
            "/vba",
            "_vba_project",
            "macros",
            "objectpool",
            "ole10native",
            "activex",
        ]
        .iter()
        .any(|part| name.contains(part))
        {
            return Err("UNSUPPORTED_RESTRICTED: 文档含宏或嵌入对象，原件保留".into());
        }
    }
    let main = match format {
        "doc" | "dot" => "/WordDocument",
        "xls" if compound.is_stream("/Workbook") => "/Workbook",
        "xls" => "/Book",
        _ => "/PowerPoint Document",
    };
    if !compound.is_stream(main) {
        return Err("CORRUPT: Office文件缺少正文流".into());
    }
    let mut stream = compound
        .open_stream(main)
        .map_err(|_| "CORRUPT: 无法读取Office正文流")?;
    let mut head = vec![0; stream.len().min(65536) as usize];
    stream
        .read_exact(&mut head)
        .map_err(|_| "CORRUPT: Office正文流损坏")?;
    if matches!(format, "doc" | "dot")
        && head.len() >= 12
        && u16::from_le_bytes([head[10], head[11]]) & 0x0100 != 0
    {
        return Err("PASSWORD: 文件已加密".into());
    }
    if format == "xls" {
        let mut at = 0;
        while at + 4 <= head.len() {
            let record = u16::from_le_bytes([head[at], head[at + 1]]);
            let size = u16::from_le_bytes([head[at + 2], head[at + 3]]) as usize;
            if record == 0x002f {
                return Err("PASSWORD: 文件已加密".into());
            }
            at += 4 + size;
        }
    }
    Ok(())
}

/// All local files share the same source snapshot and byte-range lease, regardless of import path.
#[tauri::command]
pub async fn kb_file_view_open(
    window: tauri::WebviewWindow,
    library_id: String,
    note_id: String,
    request_id: String,
) -> Result<Preview, String> {
    let owner = window.label().to_string();
    let slot = begin(&owner, &library_id, &request_id)?;
    let held = slot.clone();
    let result = tokio::task::spawn_blocking(move || {
        let conn = crate::db::knowledge_connection()?;
        let mut source = load_source(&conn, &held.library, &note_id, &held)?;
        let format = Path::new(&source.relative_uri)
            .extension()
            .and_then(|v| v.to_str())
            .unwrap_or("")
            .to_ascii_lowercase();
        let output = source.file.try_clone().map_err(|_| "READ_FAILED")?;
        let bytes = source.bytes;
        recheck(&conn, &held.library, &mut source)?;
        cancelled(&held)?;
        let result = Preview {
            request_id: held.request.clone(),
            preview_id: held.preview_id.clone(),
            source_revision: source.revision.clone(),
            size_bytes: bytes.to_string(),
            format,
            converted: false,
        };
        let doc = Document {
            source,
            output,
            bytes,
            touched: Instant::now(),
        };
        let all = slots().lock().map_err(|_| "PREVIEW_BUSY")?;
        if !all
            .get(&key(&held.owner, &held.library, &held.request))
            .map(|s| Arc::ptr_eq(s, &held))
            .unwrap_or(false)
        {
            return Err("CANCELLED".into());
        }
        cancelled(&held)?;
        *held.document.lock().map_err(|_| "PREVIEW_BUSY")? = Some(doc);
        held.active.store(false, Ordering::Release);
        Ok(result)
    })
    .await
    .map_err(|e| e.to_string())
    .and_then(|value| value);
    if result.is_err() {
        finish_failed(&slot);
    }
    result
}

#[derive(Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct ArchiveEntry {
    pub index: usize,
    pub name: String,
    pub size_bytes: String,
    pub is_dir: bool,
    pub encrypted: bool,
}
#[derive(Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct ArchivePage {
    pub items: Vec<ArchiveEntry>,
    pub total: usize,
    pub next: Option<usize>,
}
#[derive(Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct ArchiveContent {
    pub name: String,
    pub base64: String,
    pub size_bytes: String,
}

fn with_zip<T>(
    conn: &Connection,
    owner: &str,
    library: &str,
    id: &str,
    revision: &str,
    action: impl FnOnce(&mut zip::ZipArchive<&mut File>) -> Result<T, String>,
) -> Result<T, String> {
    let slot = {
        let all = slots().lock().map_err(|_| "PREVIEW_BUSY")?;
        all.values()
            .find(|s| s.owner == owner && s.library == library && s.preview_id == id)
            .cloned()
            .ok_or("PREVIEW_SCOPE_MISMATCH")?
    };
    cancelled(&slot)?;
    let mut held = slot.document.lock().map_err(|_| "PREVIEW_BUSY")?;
    let doc = held.as_mut().ok_or("PREVIEW_CLOSED")?;
    if doc.source.revision != revision || doc.touched.elapsed() > LEASE_TTL {
        return Err("SOURCE_CHANGED".into());
    }
    if !doc
        .source
        .relative_uri
        .to_ascii_lowercase()
        .ends_with(".zip")
    {
        return Err("FORMAT_UNSUPPORTED".into());
    }
    recheck(conn, library, &mut doc.source)?;
    let result = {
        let mut archive =
            zip::ZipArchive::new(&mut doc.output).map_err(|_| "CORRUPT: ZIP目录损坏")?;
        if archive.len() > 10000 {
            return Err("SOURCE_TOO_LARGE: 压缩包目录超过10000项".into());
        }
        action(&mut archive)?
    };
    recheck(conn, library, &mut doc.source)?;
    cancelled(&slot)?;
    doc.touched = Instant::now();
    Ok(result)
}
fn zip_name<R: Read>(file: &zip::read::ZipFile<'_, R>) -> Result<(), String> {
    if file.enclosed_name().is_none()
        || file.name().contains('\\')
        || file.name().len() > 4096
        || file
            .unix_mode()
            .map(|m| m & 0o170000 == 0o120000)
            .unwrap_or(false)
    {
        return Err("CORRUPT: ZIP包含越界路径或链接".into());
    }
    Ok(())
}
#[tauri::command]
pub async fn kb_archive_list(
    window: tauri::WebviewWindow,
    library_id: String,
    preview_id: String,
    source_revision: String,
    offset: usize,
) -> Result<ArchivePage, String> {
    let owner = window.label().to_string();
    performance::blocking(move |conn| {
        with_zip(
            &conn,
            &owner,
            &library_id,
            &preview_id,
            &source_revision,
            |zip| {
                if offset > zip.len() {
                    return Err("INVALID_OFFSET".into());
                }
                let total = zip.len();
                let end = (offset + 100).min(total);
                let mut items = Vec::new();
                for index in offset..end {
                    let file = zip
                        .by_index_raw(index)
                        .map_err(|_| "CORRUPT: ZIP项目不可读")?;
                    zip_name(&file)?;
                    items.push(ArchiveEntry {
                        index,
                        name: file.name().to_string(),
                        size_bytes: file.size().to_string(),
                        is_dir: file.is_dir(),
                        encrypted: file.encrypted(),
                    });
                }
                Ok(ArchivePage {
                    items,
                    total,
                    next: (end < total).then_some(end),
                })
            },
        )
    })
    .await
}
#[tauri::command]
pub async fn kb_archive_read(
    window: tauri::WebviewWindow,
    library_id: String,
    preview_id: String,
    source_revision: String,
    index: usize,
) -> Result<ArchiveContent, String> {
    let owner = window.label().to_string();
    performance::blocking(move |conn| {
        with_zip(
            &conn,
            &owner,
            &library_id,
            &preview_id,
            &source_revision,
            |zip| {
                {
                    let raw = zip.by_index_raw(index).map_err(|_| "INVALID_OFFSET")?;
                    zip_name(&raw)?;
                    if raw.encrypted() {
                        return Err("PASSWORD: 压缩包项目已加密".into());
                    }
                    if raw.is_dir() {
                        return Err("IS_DIRECTORY".into());
                    }
                    if raw.size() > files::FILE_LIMIT
                        || raw.size() > raw.compressed_size().max(1) * 1000
                    {
                        return Err("SOURCE_TOO_LARGE: 项目超过25MiB或膨胀预算".into());
                    }
                }
                let mut file = zip
                    .by_index(index)
                    .map_err(|_| "CORRUPT: ZIP项目无法解码")?;
                let name = file.name().to_string();
                let expected = file.size();
                let mut bytes = Vec::new();
                file.by_ref()
                    .take(files::FILE_LIMIT + 1)
                    .read_to_end(&mut bytes)
                    .map_err(|_| "CORRUPT: ZIP项目校验失败")?;
                if bytes.len() as u64 != expected || bytes.len() as u64 > files::FILE_LIMIT {
                    return Err("CORRUPT: ZIP项目大小不符".into());
                }
                Ok(ArchiveContent {
                    name,
                    base64: base64::engine::general_purpose::STANDARD.encode(&bytes),
                    size_bytes: bytes.len().to_string(),
                })
            },
        )
    })
    .await
}
