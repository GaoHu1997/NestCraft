//! CR-109: persistent, content-addressed derivatives, independent of reader leases.
use super::*;
use serde::{Deserialize, Serialize};
use std::sync::{Condvar, Weak};
use std::time::SystemTime;

const POLICY: &str = "cr109-preview-v1-calamine038-csv14-safe1";
const SOFT: u64 = 1024 * 1024 * 1024;
const HARD: u64 = 2 * SOFT;
static CATALOG: Mutex<()> = Mutex::new(());
static KEYS: OnceLock<Mutex<HashMap<String, Weak<Mutex<()>>>>> = OnceLock::new();
static GATE: (Mutex<(usize, usize)>, Condvar) = (Mutex::new((0, 0)), Condvar::new());
static ACTIVE: OnceLock<Mutex<HashMap<String, usize>>> = OnceLock::new();
static ACCESSED: OnceLock<Mutex<HashMap<String, SystemTime>>> = OnceLock::new();
pub(super) struct Lease(String);
impl Drop for Lease { fn drop(&mut self) { if let Ok(mut active) = ACTIVE.get_or_init(Default::default).lock() { if let Some(n) = active.get_mut(&self.0) { *n -= 1; if *n == 0 { active.remove(&self.0); } } } } }

#[derive(Serialize, Deserialize)]
struct Manifest { policy: String, key: String, output: String, size: u64, digest: String, total: u64 }
pub(super) struct Cached { pub root: files::SafeRoot, pub output: File, pub name: String, pub hit: bool, pub lease: Lease }
struct Permit;
impl Drop for Permit { fn drop(&mut self) { if let Ok(mut n) = GATE.0.lock() { n.0 -= 1; GATE.1.notify_all(); } } }
fn permit(slot: &Slot, background: bool) -> Result<Permit, String> {
    let mut n = GATE.0.lock().map_err(|_| "PREVIEW_BUSY")?;
    if !background { n.1 += 1; }
    while n.0 >= 2 || (background && n.1 > 0) {
        if let Err(e) = cancelled(slot) { if !background { n.1 -= 1; } return Err(e); }
        n = GATE.1.wait_timeout(n, Duration::from_millis(100)).map_err(|_| "PREVIEW_BUSY")?.0;
    }
    if !background { n.1 -= 1; } n.0 += 1; Ok(Permit)
}
fn digest(file: &mut File) -> Result<(String, u64), String> {
    file.seek(SeekFrom::Start(0)).map_err(|_| "CACHE_INVALID")?;
    let mut hash = Sha256::new(); let mut total = 0; let mut buf = [0; BLOCK];
    loop { let n = file.read(&mut buf).map_err(|_| "CACHE_INVALID")?; if n == 0 { break; }
        total += n as u64; if total > MAX_BYTES { return Err("CACHE_BUDGET: 单预览超过512MiB".into()); } hash.update(&buf[..n]); }
    file.seek(SeekFrom::Start(0)).map_err(|_| "CACHE_INVALID")?;
    Ok((format!("{:x}", hash.finalize()), total))
}
pub(super) fn hash_bytes(bytes: &[u8]) -> String { format!("{:x}", Sha256::digest(bytes)) }
fn load(base: &Path, cache_key: &str) -> Result<Cached, String> {
    let mut root = files::SafeRoot::new(&base.join(cache_key))?;
    if root.path.join("invalid").exists() { return Err("CACHE_INVALID".into()); }
    let mut meta = files::open_snapshot(&mut root, "manifest.json")?;
    if meta.metadata().map_err(|_| "CACHE_INVALID")?.len() > 4096 { return Err("CACHE_INVALID".into()); }
    let m: Manifest = serde_json::from_reader(&mut meta).map_err(|_| "CACHE_INVALID")?;
    if m.policy != POLICY || m.key != cache_key || !matches!(m.output.as_str(), "source.pdf" | "book.json") || m.total > MAX_BYTES { return Err("CACHE_INVALID".into()); }
    let mut output = files::open_snapshot(&mut root, &m.output)?;
    let (hash, bytes) = digest(&mut output)?;
    if hash != m.digest || bytes != m.size { return Err("CACHE_INVALID".into()); }
    // Keep recency in process; after restart use safe directory metadata as a fallback.
    root.verify()?;
    if let Ok(mut access) = ACCESSED.get_or_init(Default::default).lock() {
        if access.len() >= 10000 { if let Some(oldest) = access.iter().min_by_key(|(_, t)| *t).map(|(k, _)| k.clone()) { access.remove(&oldest); } }
        access.insert(cache_key.into(), SystemTime::now());
    }
    *ACTIVE.get_or_init(Default::default).lock().map_err(|_| "PREVIEW_BUSY")?.entry(cache_key.into()).or_default() += 1;
    Ok(Cached { root, output, name: m.output, hit: true, lease: Lease(cache_key.into()) })
}
fn tree_size(path: &Path) -> Result<u64, String> {
    let pins = files::SnapshotPins::new(path)?;
    let mut total = 0u64;
    for item in fs::read_dir(path).map_err(|_| "CACHE_INVALID")?.take(20001) {
        let entry = item.map_err(|_| "CACHE_INVALID")?;
        let meta = fs::symlink_metadata(entry.path()).map_err(|_| "CACHE_INVALID")?;
        #[cfg(windows)] { use std::os::windows::fs::MetadataExt; if meta.file_attributes() & 0x400 != 0 { return Err("CACHE_INVALID".into()); } }
        if !meta.is_file() || meta.file_type().is_symlink() { return Err("CACHE_INVALID".into()); }
        total = total.checked_add(meta.len()).ok_or("CACHE_INVALID")?;
    }
    drop(pins); Ok(total)
}
fn prune(base: &Path, required: u64, keep: &str) -> Result<(), String> {
    let mut entries = vec![]; let mut total = 0u64;
    for entry in fs::read_dir(base).map_err(|_| "CACHE_UNAVAILABLE")?.take(10001) {
        let entry = entry.map_err(|_| "CACHE_UNAVAILABLE")?; let name = entry.file_name().to_string_lossy().to_string();
        if name.len() != 64 || !name.bytes().all(|c| c.is_ascii_hexdigit()) { continue; }
        let Ok(size) = tree_size(&entry.path()) else { continue; }; total += size;
        let access = ACCESSED.get_or_init(Default::default).lock().ok().and_then(|a| a.get(&name).copied())
            .or_else(|| entry.metadata().and_then(|m| m.modified()).ok());
        entries.push((access, name, entry.path(), size));
    }
    entries.sort_by_key(|e| e.0);
    for (_, name, path, size) in entries {
        if total + required <= SOFT { break; }
        if name == keep { continue; }
        if ACTIVE.get_or_init(Default::default).lock().map_err(|_| "PREVIEW_BUSY")?.contains_key(&name) { continue; }
        // Active SafeRoot/file pins refuse deletion on Windows. Per-key locks protect preparing readers.
        let held = KEYS.get_or_init(Default::default).lock().map_err(|_| "PREVIEW_BUSY")?.get(&name).and_then(Weak::upgrade);
        if held.as_ref().map(|v| v.try_lock().is_err()).unwrap_or(false) { continue; }
        if let Ok(entity) = files::snapshot_directory_identity(&path) {
            if let Ok(delete) = files::SnapshotDelete::open(&path, &entity) { if delete.remove_children().is_ok() { let _ = delete.finish(); } }
        }
        if !path.exists() { total = total.saturating_sub(size); }
    }
    if total + required > HARD { return Err("CACHE_BUDGET: 活动预览占满2GiB缓存，请关闭其他文档后重试".into()); } Ok(())
}
pub(super) fn get(conn: &Connection, reader: &Arc<Slot>, source: &mut Source, format: &str, resource: Option<&Path>, base: &Path, background: bool) -> Result<Cached, String> {
    let table = matches!(format, "xlsx" | "csv");
    if !table && !matches!(format, "docx" | "pptx" | "rtf") { check_office(&mut source.file, format)?; }
    let executable = if table { None } else { Some(soffice(resource)?) };
    let converter = match executable.as_ref() { Some(path) => {
        let mut fingerprint = digest(&mut File::open(path).map_err(|_| "CONVERTER_UNAVAILABLE")?)?.0;
        for part in [path.with_extension("bin"), path.with_file_name("version.ini")] {
            if part.is_file() { fingerprint.push_str(&digest(&mut File::open(part).map_err(|_| "CONVERTER_UNAVAILABLE")?)?.0); }
        } fingerprint
    }, None => "table".into() };
    let root_entity = files::snapshot_directory_identity(&source.root.path)?;
    let cache_key = hash_bytes(format!("{POLICY}\0{}\0{}\0{root_entity}\0{}\0{}\0{format}\0{converter}", reader.library, source.source_ref, source.entity, source.revision).as_bytes());
    let lock = {
        let mut keys = KEYS.get_or_init(Default::default).lock().map_err(|_| "PREVIEW_BUSY")?;
        keys.retain(|_, v| v.strong_count() > 0);
        if let Some(lock) = keys.get(&cache_key).and_then(Weak::upgrade) { lock } else { let lock = Arc::new(Mutex::new(())); keys.insert(cache_key.clone(), Arc::downgrade(&lock)); lock }
    };
    let _key_guard = loop { cancelled(reader)?; if let Ok(held) = lock.try_lock() { break held; } std::thread::sleep(Duration::from_millis(15)); };
    let _base_pins = files::SnapshotPins::parent(&base.join("placeholder"), true)?;
    {
        let _catalog = CATALOG.lock().map_err(|_| "PREVIEW_BUSY")?;
        if let Ok(hit) = load(base, &cache_key) { return Ok(hit); }
        if ACTIVE.get_or_init(Default::default).lock().map_err(|_| "PREVIEW_BUSY")?.contains_key(&cache_key) { return Err("CACHE_INVALID: 损坏缓存仍在使用，请关闭后重试".into()); }
    }
    let _permit = permit(reader, background)?;
    // Shared preparation owns its process; closing one reader cannot kill another's work.
    let task_slot = Arc::new(Slot { owner: "prepare".into(), library: reader.library.clone(), request: cache_key.clone(), preview_id: String::new(),
        cancel: AtomicBool::new(false), active: AtomicBool::new(true), created: Instant::now(), child: Mutex::new(None), document: Mutex::new(None) });
    let work_base = base.parent().ok_or("CACHE_UNAVAILABLE")?.join("preview-work");
    let task = TaskDirectory::create(&work_base)?;
    let _task_pins = files::SafeRoot::new(&task.path)?;
    let name = if table { "book.json" } else { "source.pdf" };
    if table {
        tables::build(&mut source.file, format, &task.path)?;
    } else {
        check_office(&mut source.file, format)?;
        let input = task.path.join(format!("source.{format}")); copy_source(source, &input, &task_slot)?;
        let profile = task.path.join("profile"); office_profile(&profile)?;
        convert(&task_slot, executable.as_ref().unwrap(), &input, &profile, &task.path)?;
        pdf_valid(&mut File::open(task.path.join(name)).map_err(|_| "CONVERSION_FAILED")?)?;
    }
    recheck(conn, &reader.library, source)?;
    // Publish only verified derivatives, never the source copy or converter profile.
    let stage = TaskDirectory::create(base)?; let stage_pins = files::SafeRoot::new(&stage.path)?; let mut total = 0u64;
    for entry in fs::read_dir(&task.path).map_err(|_| "CACHE_UNAVAILABLE")? {
        let entry = entry.map_err(|_| "CACHE_UNAVAILABLE")?; let n = entry.file_name().to_string_lossy().to_string();
        if n != name && !(table && n.starts_with("block-") && n.ends_with(".json")) { continue; }
        let mut file = File::open(entry.path()).map_err(|_| "CACHE_UNAVAILABLE")?;
        let size = file.metadata().map_err(|_| "CACHE_UNAVAILABLE")?.len(); total += size;
        if total > MAX_BYTES { return Err("CACHE_BUDGET: 单预览超过512MiB".into()); }
        let mut out = OpenOptions::new().write(true).create_new(true).open(stage.path.join(&n)).map_err(|_| "CACHE_UNAVAILABLE")?;
        std::io::copy(&mut file, &mut out).map_err(|_| "CACHE_UNAVAILABLE")?; out.sync_all().map_err(|_| "CACHE_UNAVAILABLE")?;
    }
    let (hash, size) = digest(&mut File::open(stage.path.join(name)).map_err(|_| "CACHE_UNAVAILABLE")?)?;
    let manifest = Manifest { policy: POLICY.into(), key: cache_key.clone(), output: name.into(), size, digest: hash, total };
    let mut out = OpenOptions::new().write(true).create_new(true).open(stage.path.join("manifest.json")).map_err(|_| "CACHE_UNAVAILABLE")?;
    serde_json::to_writer(&mut out, &manifest).map_err(|_| "CACHE_UNAVAILABLE")?; out.sync_all().map_err(|_| "CACHE_UNAVAILABLE")?; drop(out);
    let _catalog = CATALOG.lock().map_err(|_| "PREVIEW_BUSY")?;
    let destination = base.join(&cache_key);
    if destination.exists() {
        if let Ok(hit) = load(base, &cache_key) { return Ok(hit); }
        let entity = files::snapshot_directory_identity(&destination)?;
        let delete = files::SnapshotDelete::open(&destination, &entity)?; delete.remove_children()?; delete.finish()?;
        if destination.exists() { return Err("CACHE_INVALID: 损坏缓存仍在使用，请关闭后重试".into()); }
    }
    prune(base, total, &cache_key)?;
    stage_pins.verify()?; drop(stage_pins);
    let mut publish = files::SnapshotDelete::open(&stage.path, &stage.entity)?;
    publish.rename(&destination).map_err(|_| "CACHE_UNAVAILABLE: 无法原子发布预览缓存")?; drop(publish);
    let mut result = load(base, &cache_key)?; result.hit = false; Ok(result)
}
pub(super) fn invalidate(root: &files::SafeRoot) { if root.verify().is_ok() { let _ = OpenOptions::new().write(true).create_new(true).open(root.path.join("invalid")); } }
