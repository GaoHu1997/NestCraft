//! CR-055: proof that an indexed body still matches the protected original.
//! Callers materialize versioned DB rows first, drop the DB transaction, then hash.
use super::files;
use crate::commands::kb_index::ChunkView;
use rusqlite::{params, Connection, OptionalExtension};
use sha2::{Digest, Sha256};
use std::{
    collections::{HashMap, HashSet},
    fs::File,
    io::Read,
    path::Path,
    sync::{
        atomic::{AtomicUsize, Ordering},
        Mutex, OnceLock,
    },
    time::{Duration, Instant},
};

#[derive(Clone)]
pub(super) struct Reference {
    pub library_id: String,
    pub note_id: String,
    pub relative_uri: String,
    pub source_ref: String,
    pub source_hash: String,
    pub expected_sha256: String,
    pub byte_size: Option<u64>,
}
pub(super) struct Proof {
    root: files::SafeRoot,
    _file: File,
    pub reference: Reference,
}
static ACTIVE: AtomicUsize = AtomicUsize::new(0);
static GATEWAY_ACTIVE: AtomicUsize = AtomicUsize::new(0);
pub(super) struct GatewayPermit;
impl Drop for GatewayPermit {
    fn drop(&mut self) {
        GATEWAY_ACTIVE.fetch_sub(1, Ordering::AcqRel);
    }
}
pub(super) fn gateway_permit() -> Result<GatewayPermit, String> {
    GATEWAY_ACTIVE
        .compare_exchange(0, 1, Ordering::AcqRel, Ordering::Acquire)
        .map(|_| GatewayPermit)
        .map_err(|_| "BUSY_RETRY: 正在核验另一知识请求".into())
}
struct Permit;
impl Drop for Permit {
    fn drop(&mut self) {
        ACTIVE.fetch_sub(1, Ordering::AcqRel);
    }
}
fn admit() -> Result<Permit, String> {
    ACTIVE
        .try_update(Ordering::AcqRel, Ordering::Acquire, |n| {
            if n < 2 {
                Some(n + 1)
            } else {
                None
            }
        })
        .map(|_| Permit)
        .map_err(|_| "BUSY_RETRY: 原件核验繁忙".into())
}
fn hex(bytes: &[u8]) -> String {
    bytes.iter().map(|b| format!("{b:02x}")).collect()
}

/// Must be called in the same SQLite read transaction as the ChunkView.
/// Legacy P0 indexed raw UTF-8, so contiguous chunks can prove the original SHA.
pub(super) fn legacy_reference(conn: &Connection, view: &ChunkView) -> Result<Reference, String> {
    let source_ref = super::performance::source_ref(conn, &view.library_id)?;
    let relative_uri:String=conn.query_row("SELECT relativeUri FROM kb_chunk WHERE libraryId=?1 AND noteId=?2 AND parseGeneration=?3 AND chunkKey=?4 AND sourceHash=?5",params![view.library_id,view.note_id,view.parse_generation,view.chunk_key,view.source_hash],|r|r.get(0))
        .map_err(|_|"SOURCE_CHANGED: 选定切片身份已失效")?;
    files::relative(&relative_uri)?;
    let mut sha = Sha256::new();
    let mut position = 0u64;
    let mut ordinal = 0i64;
    let mut stmt=conn.prepare("SELECT ordinal,startByte,endByte,text,kind,sourceHash,relativeUri FROM kb_chunk WHERE libraryId=?1 AND noteId=?2 AND parseGeneration=?3 ORDER BY ordinal").map_err(|e|e.to_string())?;
    let mut rows = stmt
        .query(params![
            view.library_id,
            view.note_id,
            view.parse_generation
        ])
        .map_err(|e| e.to_string())?;
    while let Some(row) = rows.next().map_err(|e| e.to_string())? {
        let actual: i64 = row.get(0).map_err(|e| e.to_string())?;
        let start: i64 = row.get(1).map_err(|e| e.to_string())?;
        let end: i64 = row.get(2).map_err(|e| e.to_string())?;
        let text: String = row.get(3).map_err(|e| e.to_string())?;
        let kind: String = row.get(4).map_err(|e| e.to_string())?;
        let hash: String = row.get(5).map_err(|e| e.to_string())?;
        let path: String = row.get(6).map_err(|e| e.to_string())?;
        if actual != ordinal
            || start < 0
            || end < start
            || start as u64 != position
            || end as u64 - position != text.len() as u64
            || kind != "body"
            || hash != view.source_hash
            || path != relative_uri
            || text.len() > 4096
        {
            return Err("INDEX_COVERAGE_INVALID: 旧代正文范围不连续或身份不一致".into());
        }
        position = end as u64;
        if position > files::TEXT_LIMIT {
            return Err("INDEX_COVERAGE_INVALID: 旧P0范围超过既有容量，不能当新快照核验".into());
        }
        sha.update(text.as_bytes());
        ordinal += 1;
    }
    if ordinal == 0 {
        return Err("INDEX_PENDING".into());
    }
    Ok(Reference {
        library_id: view.library_id.clone(),
        note_id: view.note_id.clone(),
        relative_uri,
        source_ref,
        source_hash: view.source_hash.clone(),
        expected_sha256: hex(&sha.finalize()),
        byte_size: Some(position),
    })
}
fn snapshot_reference(
    conn: &Connection,
    view: &ChunkView,
    generation: i64,
) -> Result<Reference, String> {
    let reference =
        super::snapshot::hit_reference(conn, &view.library_id, generation, view.chunk_key)?;
    let source_ref = super::performance::source_ref(conn, &view.library_id)?;
    let expected_sha256 = reference
        .source_hash
        .strip_prefix("sha256:")
        .ok_or("INDEX_HASH_INVALID")?
        .to_string();
    let byte_size:Option<u64>=conn.query_row("SELECT sourceSize FROM kb_snap_member WHERE libraryId=?1 AND generation=?2 AND noteId=?3",params![view.library_id,generation,view.note_id],|r|r.get::<_,String>(0)).optional().map_err(|e|e.to_string())?.and_then(|v|v.parse().ok());
    Ok(Reference {
        library_id: view.library_id.clone(),
        note_id: view.note_id.clone(),
        relative_uri: reference.relative_uri,
        source_ref,
        source_hash: reference.source_hash,
        expected_sha256,
        byte_size,
    })
}
impl Proof {
    pub fn recheck(&self, conn: &Connection, project_id: Option<&str>) -> Result<(), String> {
        self.root.verify()?;
        if super::performance::source_ref(conn, &self.reference.library_id)?
            != self.reference.source_ref
        {
            return Err("SOURCE_CHANGED: 库根已改变".into());
        }
        if !super::authorized(conn, project_id)?.contains(&self.reference.library_id) {
            return Err("KNOWLEDGE_DENIED: 知识授权已撤销".into());
        }
        Ok(())
    }
}

#[cfg(test)]
thread_local! {pub(super) static DURING_HASH:std::cell::RefCell<Option<Box<dyn FnOnce(&Reference)>>> = std::cell::RefCell::new(None);}

pub(super) fn verify(reference: Reference) -> Result<Proof, String> {
    #[cfg(not(windows))]
    {
        let _ = reference;
        return Err("SNAPSHOT_UNAVAILABLE: 本平台尚未验证原件读保护".into());
    }
    #[cfg(windows)]
    {
        let permit = admit()?;
        let mut root = files::SafeRoot::new(Path::new(&reference.source_ref))?;
        let mut file = files::open_snapshot(&mut root, &reference.relative_uri)?;
        let size = file.metadata().map_err(|_| "SOURCE_UNAVAILABLE")?.len();
        if reference.byte_size.map(|n| n != size).unwrap_or(false) {
            return Err("SOURCE_CHANGED: 原件大小与索引不同".into());
        }
        if reference.expected_sha256.len() != 64
            || !reference
                .expected_sha256
                .bytes()
                .all(|b| b.is_ascii_hexdigit())
        {
            return Err("INDEX_HASH_INVALID".into());
        }
        let mut sha = Sha256::new();
        let mut fnv = 0xcbf29ce484222325u64;
        let mut count = 0u64;
        let mut buffer = [0u8; 65536];
        loop {
            let n = file
                .read(&mut buffer)
                .map_err(|_| "SOURCE_UNAVAILABLE: 原件无法核验")?;
            if n == 0 {
                break;
            }
            #[cfg(test)]
            {
                let hook = DURING_HASH.with(|h| h.borrow_mut().take());
                if let Some(hook) = hook {
                    hook(&reference);
                }
            }
            count += n as u64;
            sha.update(&buffer[..n]);
            for b in &buffer[..n] {
                fnv = (fnv ^ u64::from(*b)).wrapping_mul(0x100000001b3);
            }
        }
        if count != size || hex(&sha.finalize()) != reference.expected_sha256.to_lowercase() {
            return Err("SOURCE_CHANGED: 原件完整SHA-256不匹配，拒绝将旧正文发送AI".into());
        }
        if let Some(hash) = reference.source_hash.strip_prefix("fnv1a64:") {
            if hash != format!("{fnv:016x}") {
                return Err("SOURCE_CHANGED: 旧索引指纹不一致".into());
            }
        } else if reference.source_hash
            != format!("sha256:{}", reference.expected_sha256.to_lowercase())
        {
            return Err("INDEX_HASH_INVALID".into());
        }
        root.verify()?;
        drop(permit);
        Ok(Proof {
            root,
            _file: file,
            reference,
        })
    }
}

fn stable_hex(bytes: &[u8]) -> String {
    bytes.iter().map(|b| format!("{b:02x}")).collect()
}
fn stable_field(digest: &mut Sha256, value: &[u8]) {
    digest.update((value.len() as u64).to_le_bytes());
    digest.update(value);
}
fn stable_source_id(library: &str, note: &str, ordinal: usize) -> String {
    format!(
        "csrc1:{}:{}:{ordinal}",
        stable_hex(library.as_bytes()),
        stable_hex(note.as_bytes())
    )
}
fn stable_parse_revision(
    conn: &Connection,
    view: &ChunkView,
    location: &serde_json::Value,
) -> Result<String, String> {
    let generation = super::snapshot::active_snapshot(conn, &view.library_id)?
        .filter(|s| s.generation > 0)
        .ok_or("INDEX_PENDING")?
        .generation;
    let versions:(String,String,String,String,String)=conn.query_row("SELECT parserVersion,chunkerVersion,encodingVersion,contextVersion,optionsHash FROM kb_snap_member WHERE libraryId=?1 AND generation=?2 AND noteId=?3 AND parseGeneration=?4 AND sourceHash=?5",params![view.library_id,generation,view.note_id,view.parse_generation,view.source_hash],|r|Ok((r.get(0)?,r.get(1)?,r.get(2)?,r.get(3)?,r.get(4)?))).map_err(|_|"COMPILE_SOURCE_IDENTITY")?;
    let locator = serde_json::to_vec(location).map_err(|_| "COMPILE_LOCATOR_SERIALIZE")?;
    let mut digest = Sha256::new();
    stable_field(&mut digest, b"nestcraft-canonical-source-v1");
    for field in [
        &view.library_id,
        &view.note_id,
        &view.source_hash,
        &versions.0,
        &versions.1,
        &versions.2,
        &versions.3,
        &versions.4,
    ] {
        stable_field(&mut digest, field.as_bytes());
    }
    stable_field(&mut digest, view.ordinal.to_string().as_bytes());
    stable_field(&mut digest, view.content.as_bytes());
    stable_field(&mut digest, &locator);
    Ok(format!("canonical-v1:{:x}", digest.finalize()))
}
/// Resolve only a body chunk in the current active snapshot; physical keys never escape as stable identity.
pub(super) fn canonical_chunk_key_by_ordinal(
    conn: &Connection,
    library: &str,
    note: &str,
    ordinal: usize,
) -> Result<i64, String> {
    let ordinal = i64::try_from(ordinal).map_err(|_| "COMPILE_SOURCE_IDENTITY")?;
    let tx = conn.unchecked_transaction().map_err(|e| e.to_string())?;
    let active = super::snapshot::active_snapshot(&tx, library)?.ok_or("INDEX_PENDING")?;
    let (key,parse,source_hash):(i64,String,String)=tx.query_row("SELECT c.chunkKey,c.parseGeneration,m.sourceHash FROM kb_snap_member m JOIN kb_snap_chunk c ON c.libraryId=m.libraryId AND c.noteId=m.noteId AND c.parseGeneration=m.parseGeneration WHERE m.libraryId=?1 AND m.generation=?2 AND m.noteId=?3 AND c.ordinal=?4 AND c.kind='body'",params![library,active.generation,note,ordinal],|r|Ok((r.get(0)?,r.get(1)?,r.get(2)?))).map_err(|_|"COMPILE_SOURCE_IDENTITY")?;
    if key <= 0 || !source_hash.starts_with("sha256:") || source_hash.len() != 71 {
        return Err("COMPILE_SOURCE_IDENTITY".into());
    }
    let hit = super::snapshot::hit_reference(&tx, library, active.generation, key)?;
    if hit.note_id != note
        || hit.parse_generation != parse
        || hit.source_hash != source_hash
        || hit.metadata_only
    {
        return Err("COMPILE_SOURCE_IDENTITY".into());
    }
    let current = super::snapshot::active_snapshot(&tx, library)?.ok_or("INDEX_CHANGED")?;
    if current.generation != active.generation || current.epoch != active.epoch {
        return Err("INDEX_CHANGED".into());
    }
    tx.commit().map_err(|e| e.to_string())?;
    Ok(key)
}
/// Trusted owner callers pass None; AI callers must pass their host-bound project.
/// The zero grant revision means owner access and is never accepted for a project.
pub(super) fn canonical_source_input(
    conn: &Connection,
    project: Option<&str>,
    library: &str,
    note: &str,
    key: i64,
) -> Result<super::compile::SourceInput, String> {
    let tx = conn.unchecked_transaction().map_err(|e| e.to_string())?;
    let grant = canonical_authorize(&tx, project, library)?;
    let active = super::snapshot::active_snapshot(&tx, library)?.ok_or("INDEX_PENDING")?;
    let reference = super::snapshot::hit_reference(&tx, library, active.generation, key)?;
    if reference.note_id != note || reference.metadata_only {
        return Err("COMPILE_SOURCE_IDENTITY".into());
    }
    if reference
        .relative_uri
        .split('/')
        .next()
        .is_some_and(|s| s.eq_ignore_ascii_case("generated"))
    {
        return Err("COMPILE_GENERATED_SOURCE_DENIED".into());
    }
    let ordinal:i64=tx.query_row("SELECT ordinal FROM kb_snap_chunk WHERE libraryId=?1 AND noteId=?2 AND parseGeneration=?3 AND chunkKey=?4",params![library,note,reference.parse_generation,key],|r|r.get(0)).map_err(|_|"COMPILE_SOURCE_IDENTITY")?;
    let view = super::snapshot::read_chunk_conn(
        &tx,
        library,
        note,
        Some(active.generation),
        ordinal as usize,
        None,
    )?
    .ok_or("COMPILE_SOURCE_IDENTITY")?;
    if view.chunk_key != key || view.truncated {
        return Err("COMPILE_SOURCE_CHUNK_INCOMPLETE".into());
    }
    let location = super::snapshot::canonical_locator(&tx, &view)?;
    if location["coverage"] != "text_ready" {
        return Err("COMPILE_SOURCE_COVERAGE".into());
    }
    let parse_revision = stable_parse_revision(&tx, &view, &location)?;
    let protected = snapshot_reference(&tx, &view, active.generation)?;
    tx.commit().map_err(|e| e.to_string())?;
    let proof = verify(protected)?;
    canonical_recheck(
        conn,
        project,
        library,
        grant,
        active.generation,
        active.epoch,
        &proof,
    )?;
    let quote = view.content.chars().take(400).collect::<String>();
    if quote.is_empty() {
        return Err("COMPILE_SOURCE_EMPTY".into());
    }
    Ok(super::compile::SourceInput {
        reference: super::compile::SourceRef {
            id: stable_source_id(library, note, view.ordinal),
            library_id: library.into(),
            note_id: note.into(),
            chunk_id: view.ordinal.to_string(),
            source_hash: view.source_hash,
            parse_generation: parse_revision,
            locator: location["locator"].clone(),
            quote,
            grant_revision: grant,
        },
        text: view.content,
        generated: false,
    })
}
fn canonical_authorize(
    conn: &Connection,
    project: Option<&str>,
    library: &str,
) -> Result<i64, String> {
    if project.is_some() {
        grant_revision(conn, project, library)
    } else {
        super::enabled_root(conn, library)?.verify()?;
        Ok(0)
    }
}
fn canonical_recheck(
    conn: &Connection,
    project: Option<&str>,
    library: &str,
    grant: i64,
    generation: i64,
    epoch: i64,
    proof: &Proof,
) -> Result<(), String> {
    proof.root.verify()?;
    if canonical_authorize(conn, project, library)? != grant {
        return Err("KNOWLEDGE_DENIED: 授权已改变".into());
    }
    if super::performance::source_ref(conn, library)? != proof.reference.source_ref {
        return Err("SOURCE_CHANGED".into());
    }
    let active = super::snapshot::active_snapshot(conn, library)?.ok_or("INDEX_CHANGED")?;
    if active.generation != generation || active.epoch != epoch {
        return Err("INDEX_CHANGED".into());
    }
    Ok(())
}
pub(super) fn verify_canonical_source(
    conn: &Connection,
    project: Option<&str>,
    source: &super::compile::SourceRef,
) -> Result<(), String> {
    let ordinal = source
        .chunk_id
        .parse::<usize>()
        .map_err(|_| "COMPILE_SOURCE_IDENTITY")?;
    if source.chunk_id != ordinal.to_string()
        || source.id != stable_source_id(&source.library_id, &source.note_id, ordinal)
    {
        return Err("COMPILE_SOURCE_IDENTITY".into());
    }
    let key = canonical_chunk_key_by_ordinal(conn, &source.library_id, &source.note_id, ordinal)?;
    let actual = canonical_source_input(conn, project, &source.library_id, &source.note_id, key)?;
    let mut expected = actual.reference;
    // A citation may select a shorter exact quote from this canonical chunk.
    if source.quote.is_empty()
        || source.quote.chars().count() > 400
        || !actual.text.contains(&source.quote)
    {
        return Err("COMPILE_SOURCE_QUOTE_MISMATCH".into());
    }
    expected.quote = source.quote.clone();
    if &expected != source {
        return Err("COMPILE_SOURCE_CHANGED".into());
    }
    Ok(())
}
pub(super) struct CanonicalSourceManifest {
    pub sources: Vec<super::compile::SourceInput>,
    pub next_cursor: Option<String>,
}
fn hex_bytes(bytes: &[u8]) -> String {
    bytes.iter().map(|b| format!("{b:02x}")).collect()
}
fn unhex(s: &str) -> Result<Vec<u8>, String> {
    if s.len() % 2 != 0 || !s.bytes().all(|b| b.is_ascii_hexdigit()) {
        return Err("COMPILE_CURSOR_INVALID".into());
    }
    (0..s.len())
        .step_by(2)
        .map(|i| u8::from_str_radix(&s[i..i + 2], 16).map_err(|_| "COMPILE_CURSOR_INVALID".into()))
        .collect()
}
pub(super) fn canonical_source_manifest(
    conn: &Connection,
    project: Option<&str>,
    library: &str,
    cursor: Option<&str>,
    limit: usize,
) -> Result<CanonicalSourceManifest, String> {
    if !(1..=8).contains(&limit) {
        return Err("COMPILE_MANIFEST_LIMIT".into());
    }
    let (after_note, after_ord) = if let Some(cursor) = cursor {
        let mut fields = cursor.split(':');
        if fields.next() != Some("csrc1") {
            return Err("COMPILE_CURSOR_INVALID".into());
        }
        let lib = String::from_utf8(unhex(fields.next().ok_or("COMPILE_CURSOR_INVALID")?)?)
            .map_err(|_| "COMPILE_CURSOR_INVALID")?;
        if lib != library {
            return Err("COMPILE_CURSOR_SCOPE".into());
        }
        let note = String::from_utf8(unhex(fields.next().ok_or("COMPILE_CURSOR_INVALID")?)?)
            .map_err(|_| "COMPILE_CURSOR_INVALID")?;
        let ord = fields
            .next()
            .ok_or("COMPILE_CURSOR_INVALID")?
            .parse::<i64>()
            .map_err(|_| "COMPILE_CURSOR_INVALID")?;
        if fields.next().is_some() || ord < 0 {
            return Err("COMPILE_CURSOR_INVALID".into());
        }
        (Some(note), ord)
    } else {
        (None, -1)
    };
    canonical_authorize(conn, project, library)?;
    let active = super::snapshot::active_snapshot(conn, library)?.ok_or("INDEX_PENDING")?;
    let rows = {
        let mut stmt=conn.prepare("SELECT c.noteId,c.chunkKey,c.ordinal,m.relativeUri FROM kb_snap_chunk c JOIN kb_snap_member m ON m.libraryId=c.libraryId AND m.noteId=c.noteId AND m.parseGeneration=c.parseGeneration AND m.generation=?2 WHERE c.libraryId=?1 AND c.kind='body' AND lower(m.relativeUri) NOT LIKE 'generated/%' AND (m.noteId>?3 OR (m.noteId=?3 AND c.ordinal>?4)) ORDER BY m.noteId,c.ordinal LIMIT ?5").map_err(|e|e.to_string())?;
        let iter = stmt
            .query_map(
                params![
                    library,
                    active.generation,
                    after_note.as_deref().unwrap_or(""),
                    after_ord,
                    (limit + 1) as i64
                ],
                |r| {
                    Ok((
                        r.get::<_, String>(0)?,
                        r.get::<_, i64>(1)?,
                        r.get::<_, i64>(2)?,
                        r.get::<_, String>(3)?,
                    ))
                },
            )
            .map_err(|e| e.to_string())?;
        iter.collect::<Result<Vec<_>, _>>()
            .map_err(|e| e.to_string())?
    };
    let has_more = rows.len() > limit;
    let rows = rows
        .into_iter()
        .filter(|r| {
            !r.3.split('/')
                .next()
                .is_some_and(|s| s.eq_ignore_ascii_case("generated"))
        })
        .take(limit)
        .collect::<Vec<_>>();
    let mut sources = Vec::with_capacity(rows.len());
    for (note, key, _, _) in &rows {
        sources.push(canonical_source_input(conn, project, library, note, *key)?);
    }
    let next_cursor = if has_more {
        rows.last().map(|(note, _, ord, _)| {
            format!(
                "csrc1:{}:{}:{ord}",
                hex_bytes(library.as_bytes()),
                hex_bytes(note.as_bytes())
            )
        })
    } else {
        None
    };
    let current = super::snapshot::active_snapshot(conn, library)?.ok_or("INDEX_CHANGED")?;
    if current.generation != active.generation || current.epoch != active.epoch {
        return Err("INDEX_CHANGED".into());
    }
    Ok(CanonicalSourceManifest {
        sources,
        next_cursor,
    })
}
#[derive(Clone)]
pub(super) struct Prepared {
    pub view: ChunkView,
    pub reference: Reference,
    pub grant_revision: i64,
    pub index_epoch: i64,
    pub snapshot_generation: Option<i64>,
    previous_cr: bool,
}
#[derive(Clone)]
struct Cached {
    project: String,
    library: String,
    prepared: Prepared,
    created: Instant,
}
static REFERENCES: OnceLock<Mutex<HashMap<String, Cached>>> = OnceLock::new();
fn references() -> &'static Mutex<HashMap<String, Cached>> {
    REFERENCES.get_or_init(|| Mutex::new(HashMap::new()))
}
fn grant_revision(conn: &Connection, project: Option<&str>, library: &str) -> Result<i64, String> {
    let project = project.ok_or("KNOWLEDGE_DENIED")?;
    conn.query_row("SELECT g.revision FROM project_library_grant g JOIN knowledge_library l ON l.id=g.libraryId WHERE g.projectId=?1 AND g.libraryId=?2 AND g.readAllowed=1 AND l.enabled=1",params![project,library],|r|r.get(0))
        .map_err(|_|"KNOWLEDGE_DENIED: 知识库已撤权或停用".into())
}
fn index_epoch(conn: &Connection, library: &str) -> Result<i64, String> {
    conn.query_row(
        "SELECT indexEpoch FROM kb_library_state WHERE libraryId=?1",
        [library],
        |r| r.get(0),
    )
    .map_err(|_| "INDEX_PENDING".into())
}
fn stash(project: Option<&str>, prepared: Prepared) -> Result<String, String> {
    let project = project.ok_or("KNOWLEDGE_DENIED")?;
    let mut entries = references().lock().map_err(|_| "引用锁不可用")?;
    entries.retain(|_, v| v.created.elapsed() < Duration::from_secs(60));
    if entries.len() >= 128 {
        if let Some(key) = entries
            .iter()
            .min_by_key(|(_, v)| v.created)
            .map(|(key, _)| key.clone())
        {
            entries.remove(&key);
        }
    }
    let id = crate::models::new_id("kbhit");
    entries.insert(
        id.clone(),
        Cached {
            project: project.into(),
            library: prepared.view.library_id.clone(),
            prepared,
            created: Instant::now(),
        },
    );
    Ok(format!("kbref:{id}"))
}
fn cached(project: Option<&str>, library: &str, id: &str) -> Result<Prepared, String> {
    let key = id.strip_prefix("kbref:").ok_or("REFERENCE_INVALID")?;
    let mut entries = references().lock().map_err(|_| "引用锁不可用")?;
    entries.retain(|_, v| v.created.elapsed() < Duration::from_secs(60));
    let entry = entries.get(key).ok_or("REFERENCE_EXPIRED: 请重新检索")?;
    if Some(entry.project.as_str()) != project || entry.library != library {
        return Err("REFERENCE_SCOPE_MISMATCH".into());
    }
    Ok(entry.prepared.clone())
}
fn from_view(
    conn: &Connection,
    project: Option<&str>,
    view: ChunkView,
) -> Result<Prepared, String> {
    let grant_revision = grant_revision(conn, project, &view.library_id)?;
    if let Some(active) = super::snapshot::active_snapshot(conn, &view.library_id)? {
        let matches:bool=conn.query_row("SELECT EXISTS(SELECT 1 FROM kb_snap_member m JOIN kb_snap_chunk c ON c.libraryId=m.libraryId AND c.noteId=m.noteId AND c.parseGeneration=m.parseGeneration WHERE m.libraryId=?1 AND m.generation=?2 AND m.noteId=?3 AND m.parseGeneration=?4 AND m.sourceHash=?5 AND c.chunkKey=?6)",params![view.library_id,active.generation,view.note_id,view.parse_generation,view.source_hash,view.chunk_key],|r|r.get(0)).map_err(|e|e.to_string())?;
        if matches {
            return from_snapshot(conn, project, view, active.generation);
        }
        return Err("INDEX_CHANGED: 游标不是当前快照成员，禁止猜最新代".into());
    }
    let index_epoch = index_epoch(conn, &view.library_id)?;
    let reference = legacy_reference(conn, &view)?;
    Ok(Prepared {
        view,
        reference,
        grant_revision,
        index_epoch,
        snapshot_generation: None,
        previous_cr: false,
    })
}
fn from_snapshot(
    conn: &Connection,
    project: Option<&str>,
    view: ChunkView,
    generation: i64,
) -> Result<Prepared, String> {
    let grant_revision = grant_revision(conn, project, &view.library_id)?;
    let epoch = super::snapshot::active_snapshot(conn, &view.library_id)?
        .filter(|s| s.generation == generation)
        .ok_or("INDEX_CHANGED: 所选快照已不再活动")?
        .epoch;
    let reference = snapshot_reference(conn, &view, generation)?;
    let previous_cr = super::snapshot::preceding_cr(conn, &view, generation)?;
    Ok(Prepared {
        view,
        reference,
        grant_revision,
        index_epoch: epoch,
        snapshot_generation: Some(generation),
        previous_cr,
    })
}
fn prepare(
    conn: &Connection,
    project: Option<&str>,
    library: &str,
    note: Option<&str>,
    cursor: Option<&str>,
) -> Result<Prepared, String> {
    if let Some(cursor) = cursor {
        if cursor.starts_with("kbref:") {
            let p = cached(project, library, cursor)?;
            recheck(conn, project, &p)?;
            return Ok(p);
        }
    }
    if let Some(cursor) = cursor {
        if cursor.starts_with("kbsnapcursor") {
            super::snapshot::check_cursor_scope(conn, cursor, project)?;
        }
    }
    let view = if let Some(cursor) = cursor {
        crate::commands::kb_index::gateway_read_cursor_conn(conn, project, library, cursor, None)?
    } else {
        crate::commands::kb_index::gateway_read_chunk_conn(
            conn,
            project,
            library,
            note.ok_or("缺少noteId或cursor")?,
            None,
        )?
    };
    from_view(conn, project, view)
}
fn recheck(conn: &Connection, project: Option<&str>, prepared: &Prepared) -> Result<(), String> {
    if grant_revision(conn, project, &prepared.view.library_id)? != prepared.grant_revision {
        return Err("KNOWLEDGE_DENIED: 授权版本已变化".into());
    }
    if super::performance::source_ref(conn, &prepared.reference.library_id)?
        != prepared.reference.source_ref
    {
        return Err("SOURCE_CHANGED: 库根已改变".into());
    }
    if let Some(generation) = prepared.snapshot_generation {
        let active = super::snapshot::active_snapshot(conn, &prepared.view.library_id)?
            .ok_or("INDEX_CHANGED: 快照已失效")?;
        if active.generation != generation || active.epoch != prepared.index_epoch {
            return Err("INDEX_CHANGED: 所选索引代已改变，请重新选择".into());
        }
        super::snapshot::hit_reference(
            conn,
            &prepared.view.library_id,
            generation,
            prepared.view.chunk_key,
        )?;
        return Ok(());
    }
    if index_epoch(conn, &prepared.view.library_id)? != prepared.index_epoch {
        return Err("INDEX_CHANGED: 所选索引代已改变，请重新选择".into());
    }
    let matches:i64=conn.query_row("SELECT COUNT(*) FROM kb_chunk WHERE libraryId=?1 AND noteId=?2 AND parseGeneration=?3 AND chunkKey=?4 AND sourceHash=?5",params![prepared.view.library_id,prepared.view.note_id,prepared.view.parse_generation,prepared.view.chunk_key,prepared.view.source_hash],|r|r.get(0)).map_err(|e|e.to_string())?;
    if matches != 1 {
        return Err("SOURCE_CHANGED: 所选片段已失效".into());
    }
    Ok(())
}
fn bounded_view(
    conn: &Connection,
    project: Option<&str>,
    prepared: &Prepared,
    max_bytes: Option<usize>,
) -> Result<ChunkView, String> {
    let mut view = prepared.view.clone();
    if let Some(max) = max_bytes {
        let mut end = max.min(view.content.len());
        while !view.content.is_char_boundary(end) {
            end -= 1;
        }
        view.content.truncate(end);
    }
    view = crate::commands::kb_index::fit_response(view)?;
    let consumed = view.content.len();
    if consumed == 0 && !prepared.view.content.is_empty() {
        return Err("BUDGET_EXCEEDED: 预算不足以推进正文游标".into());
    }
    if consumed < prepared.view.content.len() {
        let mut remainder = prepared.clone();
        remainder.view.content = prepared.view.content[consumed..].to_string();
        remainder.view.start_byte += consumed;
        remainder.view.start_line = super::snapshot::advance_lines(
            &view.content,
            prepared.view.start_line,
            prepared.previous_cr,
        )
        .0;
        remainder.previous_cr = view.content.ends_with('\r');
        view.next_cursor = Some(stash(project, remainder)?);
        view.truncated = true;
        view.eof = false;
    }
    view.end_byte = view.start_byte + consumed;
    if !view.content.is_empty() {
        view.end_line =
            super::snapshot::advance_lines(&view.content, view.start_line, prepared.previous_cr).0;
    }
    if let Some(c) = view.next_cursor.as_deref() {
        if c.starts_with("kbsnapcursor") {
            super::snapshot::bind_cursor(conn, c, project)?;
        }
    }
    if serde_json::to_vec(&view).map_err(|e| e.to_string())?.len()
        > crate::commands::kb_index::RESPONSE_BUDGET_BYTES
    {
        return Err("BUDGET_EXCEEDED: 完整引用超出响应预算".into());
    }
    Ok(view)
}
/// Returns the proof too, allowing read_many to hold all original protections until final envelope materialization.
pub(super) fn read(
    conn: &Connection,
    project: Option<&str>,
    library: &str,
    note: Option<&str>,
    cursor: Option<&str>,
    max_bytes: Option<usize>,
) -> Result<(ChunkView, Proof, Prepared), String> {
    read_range(conn, project, library, note, cursor, max_bytes, 0)
}
fn read_range(
    conn: &Connection,
    project: Option<&str>,
    library: &str,
    note: Option<&str>,
    cursor: Option<&str>,
    max_bytes: Option<usize>,
    offset: usize,
) -> Result<(ChunkView, Proof, Prepared), String> {
    let tx = conn.unchecked_transaction().map_err(|e| e.to_string())?;
    let mut prepared = prepare(&tx, project, library, note, cursor)?;
    tx.commit().map_err(|e| e.to_string())?;
    let proof = verify(prepared.reference.clone())?;
    if offset > prepared.view.content.len() || !prepared.view.content.is_char_boundary(offset) {
        return Err("INVALID_OFFSET: 偏移须为选定片段内的UTF-8边界".into());
    }
    let start = offset;
    if start > 0 {
        let prefix = prepared.view.content[..start].to_string();
        prepared.view.content = prepared.view.content[start..].to_string();
        prepared.view.start_byte += start;
        let (line, cr) =
            super::snapshot::advance_lines(&prefix, prepared.view.start_line, prepared.previous_cr);
        prepared.view.start_line = line;
        prepared.previous_cr = cr;
    }
    let view = bounded_view(conn, project, &prepared, max_bytes)?;
    proof.recheck(conn, project)?;
    recheck(conn, project, &prepared)?;
    Ok((view, proof, prepared))
}
fn request_parts(
    args: &serde_json::Value,
) -> Result<(&str, Option<&str>, Option<&str>, Option<usize>, usize), String> {
    let library = args
        .get("libraryId")
        .or_else(|| args.get("libId"))
        .and_then(|v| v.as_str())
        .filter(|s| !s.is_empty())
        .ok_or("缺少libraryId/libId")?;
    let note = args.get("noteId").and_then(|v| v.as_str());
    let cursor = args
        .get("hitRef")
        .or_else(|| args.get("cursor"))
        .and_then(|v| v.as_str());
    let number = |key: &str| -> Result<Option<usize>, String> {
        args.get(key)
            .map(|v| {
                v.as_u64()
                    .filter(|n| *n <= 8192)
                    .map(|n| n as usize)
                    .ok_or_else(|| format!("INVALID_SELECTOR: {key}须为0..8192整数"))
            })
            .transpose()
    };
    let max = number("maxBytes")?.or(number("length")?);
    let offset = number("offset")?.unwrap_or(0);
    Ok((library, note, cursor, max, offset))
}
pub(super) fn read_request(
    conn: &Connection,
    project: Option<&str>,
    args: &serde_json::Value,
) -> Result<serde_json::Value, String> {
    let (library, note, cursor, max, offset) = request_parts(args)?;
    let (view, proof, prepared) = read_range(
        conn,
        project,
        library,
        note,
        cursor,
        Some(max.unwrap_or(4096).min(6144)),
        offset,
    )?;
    let result = read_value(conn, view, &prepared, cursor.is_some())?;
    if serde_json::to_vec(&result)
        .map_err(|e| e.to_string())?
        .len()
        > crate::commands::kb_index::RESPONSE_BUDGET_BYTES
    {
        return Err("BUDGET_EXCEEDED".into());
    }
    proof.recheck(conn, project)?;
    recheck(conn, project, &prepared)?;
    Ok(result)
}
fn read_value(
    conn: &Connection,
    view: ChunkView,
    prepared: &Prepared,
    versioned: bool,
) -> Result<serde_json::Value, String> {
    let mut result = serde_json::to_value(view).map_err(|e| e.to_string())?;
    result["compatMode"] = serde_json::json!(if versioned {
        "versioned-cursor"
    } else {
        "legacy-note-first-chunk"
    });
    result["sourceVerified"] = serde_json::json!(true);
    result["sourceRevision"] = serde_json::json!(prepared.reference.source_hash);
    let location = super::snapshot::canonical_locator(conn, &prepared.view)?;
    result["locator"] = location["locator"].clone();
    result["coverage"] = location["coverage"].clone();
    result["warning"] = location["warning"].clone();
    super::ai::with_edit_hash(conn, result)
}
type MetadataIdentity = (String, String, String, String, String);
struct MetadataGuard {
    library: String,
    key: i64,
    generation: Option<i64>,
    epoch: i64,
    grant: i64,
    identity: MetadataIdentity,
    source: String,
    root: files::SafeRoot,
}
fn metadata_identity(
    conn: &Connection,
    library: &str,
    key: i64,
    generation: Option<i64>,
) -> Result<MetadataIdentity, String> {
    let sql = if generation.is_some() {
        "SELECT m.noteId,m.relativeUri,m.title,m.parseGeneration,m.sourceHash FROM kb_snap_member m JOIN kb_snap_chunk c ON c.libraryId=m.libraryId AND c.noteId=m.noteId AND c.parseGeneration=m.parseGeneration WHERE m.libraryId=?1 AND c.chunkKey=?2 AND m.generation=?3 AND c.kind='metadata'"
    } else {
        "SELECT noteId,relativeUri,title,parseGeneration,sourceHash FROM kb_chunk WHERE libraryId=?1 AND chunkKey=?2 AND ?3 IS NULL AND kind='metadata'"
    };
    conn.query_row(sql, params![library, key, generation], |r| {
        Ok((r.get(0)?, r.get(1)?, r.get(2)?, r.get(3)?, r.get(4)?))
    })
    .map_err(|_| "INDEX_CHANGED: 元数据成员已失效".into())
}
impl MetadataGuard {
    fn prepare(
        conn: &Connection,
        project: Option<&str>,
        library: &str,
        raw: &crate::commands::kb_index::RawHit,
        grant: i64,
    ) -> Result<Self, String> {
        let epoch = if let Some(g) = raw.snapshot_generation {
            super::snapshot::active_snapshot(conn, library)?
                .filter(|s| s.generation == g)
                .ok_or("INDEX_CHANGED")?
                .epoch
        } else {
            if super::snapshot::active_snapshot(conn, library)?.is_some() {
                return Err("INDEX_CHANGED".into());
            }
            index_epoch(conn, library)?
        };
        let source = super::performance::source_ref(conn, library)?;
        let root = files::SafeRoot::new(Path::new(&source))?;
        let identity = metadata_identity(conn, library, raw.chunk_key, raw.snapshot_generation)?;
        if identity.0 != raw.note_id || identity.1 != raw.relative_uri || identity.2 != raw.title {
            return Err("INDEX_CHANGED".into());
        }
        let _ = project;
        Ok(Self {
            library: library.into(),
            key: raw.chunk_key,
            generation: raw.snapshot_generation,
            epoch,
            grant,
            identity,
            source,
            root,
        })
    }
    fn recheck(&self, conn: &Connection, project: Option<&str>) -> Result<(), String> {
        self.root.verify()?;
        if grant_revision(conn, project, &self.library)? != self.grant {
            return Err("KNOWLEDGE_DENIED: 元数据授权版本已变化".into());
        }
        if super::performance::source_ref(conn, &self.library)? != self.source {
            return Err("SOURCE_CHANGED: 元数据库根已改变".into());
        }
        let active = super::snapshot::active_snapshot(conn, &self.library)?;
        if let Some(g) = self.generation {
            if !active.is_some_and(|s| s.generation == g && s.epoch == self.epoch) {
                return Err("INDEX_CHANGED: 元数据快照已变化".into());
            }
            super::snapshot::hit_reference(conn, &self.library, g, self.key)?;
        } else {
            if active.is_some() || index_epoch(conn, &self.library)? != self.epoch {
                return Err("INDEX_CHANGED: 元数据索引已变化".into());
            }
        }
        if metadata_identity(conn, &self.library, self.key, self.generation)? != self.identity {
            return Err("INDEX_CHANGED: 元数据成员已变化".into());
        }
        Ok(())
    }
}

// A semantic block is not a canonical source chunk. Recall is document-scoped;
// only the first canonical fragment of the matching original can be handed off.
fn prepare_semantic(
    conn: &Connection,
    project: Option<&str>,
    library: &str,
    candidate: super::semantic::VerifiedCandidate,
) -> Result<Prepared, String> {
    files::relative(&candidate.source_path)?;
    let prepared = prepare(conn, project, library, Some(&candidate.note_id), None)?;
    if prepared.reference.relative_uri != candidate.source_path
        || format!("sha256:{}", prepared.reference.expected_sha256) != candidate.revision
    {
        return Err("SEMANTIC_REVISION_MISMATCH: 语义候选与当前索引原件不匹配".into());
    }
    Ok(prepared)
}

pub(super) fn search(
    conn: &Connection,
    project: Option<&str>,
    query: &str,
) -> Result<serde_json::Value, String> {
    search_scoped(conn, project, query, None)
}
fn finalize_degradations(
    mut general: Vec<String>,
    mut semantic: Vec<String>,
    semantic_available: bool,
) -> (&'static str, Vec<String>) {
    semantic.sort();
    semantic.dedup();
    let state = if semantic_available {
        if semantic.is_empty() {
            "available"
        } else {
            "degraded"
        }
    } else {
        "unavailable"
    };
    general.extend(semantic);
    general.sort();
    general.dedup();
    general.truncate(8);
    (state, general)
}
/// Restrict candidate lookup before touching any library outside the requested
/// subset. Explicit ungranted identifiers fail closed without revealing names.
pub(super) fn search_scoped(
    conn: &Connection,
    project: Option<&str>,
    query: &str,
    requested: Option<&[String]>,
) -> Result<serde_json::Value, String> {
    let tx = conn.unchecked_transaction().map_err(|e| e.to_string())?;
    let authorized = super::authorized(&tx, project)?;
    let libraries = if let Some(requested) = requested {
        let mut set = HashSet::new();
        for library in requested {
            if !authorized.iter().any(|id| id == library) {
                return Err("KNOWLEDGE_DENIED: 指定库未授权或已停用".into());
            }
            set.insert(library.as_str());
        }
        set.clear();
        requested
            .iter()
            .filter(|id| set.insert(id.as_str()))
            .cloned()
            .collect::<Vec<_>>()
    } else {
        authorized.clone()
    };
    if libraries.is_empty() {
        return Ok(
            serde_json::json!({"hits":[],"denied":true,"semantic":"unavailable","degraded":["KNOWLEDGE_DENIED"]}),
        );
    }
    let mut usable = Vec::new();
    let mut excluded = Vec::new();
    for library in libraries {
        if super::snapshot::active_snapshot(&tx, &library)?.is_some()
            || index_epoch(&tx, &library).unwrap_or(0) > 0
        {
            usable.push(library);
        } else {
            excluded.push(library);
        }
    }
    let (hits, mut incomplete) = super::search_candidates_bounded(&tx, &usable, query, 20)?;
    let mut prepared_hits = Vec::new();
    for (rank, (hit, metadata, raw)) in hits.into_iter().enumerate() {
        let grant = grant_revision(&tx, project, &hit.library_id)?;
        let score = 1.0 / (61 + rank) as f64;
        if metadata {
            let guard = MetadataGuard::prepare(&tx, project, &hit.library_id, &raw, grant)?;
            prepared_hits.push((hit, None, grant, Some(guard), score, "keyword"));
            continue;
        }
        let prepared = if let Some(generation) = raw.snapshot_generation {
            let view = super::snapshot::read_hit_conn(
                &tx,
                &hit.library_id,
                generation,
                raw.chunk_key,
                None,
            )?;
            if view.chunk_key != raw.chunk_key {
                return Err("INDEX_CHANGED".into());
            }
            Some(from_snapshot(&tx, project, view, generation)?)
        } else {
            let (hash,generation):(String,String)=tx.query_row("SELECT sourceHash,parseGeneration FROM kb_chunk WHERE libraryId=?1 AND noteId=?2 AND chunkKey=?3",params![hit.library_id,raw.note_id,raw.chunk_key],|r|Ok((r.get(0)?,r.get(1)?))).map_err(|_|"SOURCE_CHANGED")?;
            let cursor = format!("{}:{}:{}", raw.note_id, raw.ordinal, hash);
            let view = crate::commands::kb_index::gateway_read_cursor_conn(
                &tx,
                project,
                &hit.library_id,
                &cursor,
                None,
            )?;
            if view.chunk_key != raw.chunk_key || view.parse_generation != generation {
                return Err("INDEX_CHANGED".into());
            }
            Some(from_view(&tx, project, view)?)
        };
        prepared_hits.push((hit, prepared, grant, None, score, "keyword"));
    }
    let mut degraded = Vec::<String>::new();
    if crate::commands::kb_index::parse_query(query)?.keyword_limited {
        degraded.push("KEYWORD_QUERY_LIMIT: 超出全文词项预算，使用有界语义召回".into());
    }
    let mut semantic_degraded = Vec::<String>::new();
    let mut semantic_available = false;
    for library in &usable {
        match super::semantic::verified_candidates(&tx, library, query, 20) {
            Ok(candidates) => {
                let mut accepted = 0;
                if candidates.rejected_rows {
                    semantic_degraded
                        .push("SEMANTIC_STALE_ROWS: 旧修订或模型向量未参与召回".into());
                }
                for (rank, candidate) in candidates.hits.into_iter().enumerate() {
                    let prepared = match prepare_semantic(&tx, project, library, candidate) {
                        Ok(prepared) => prepared,
                        Err(_) => {
                            semantic_degraded
                                .push("SEMANTIC_INDEX_MISMATCH: 候选无法绑定当前索引原件".into());
                            continue;
                        }
                    };
                    accepted += 1;
                    let score = 1.0 / (61 + rank) as f64;
                    if let Some(existing) = prepared_hits.iter_mut().find(|item| {
                        item.0.library_id == *library && item.0.note_id == prepared.view.note_id
                    }) {
                        existing.4 += score;
                        existing.5 = "both";
                    } else {
                        let name: String = tx
                            .query_row(
                                "SELECT name FROM knowledge_library WHERE id=?1 AND enabled=1",
                                [library],
                                |r| r.get(0),
                            )
                            .map_err(|e| e.to_string())?;
                        let title:String=if let Some(generation)=prepared.snapshot_generation {
                            tx.query_row("SELECT title FROM kb_snap_member WHERE libraryId=?1 AND generation=?2 AND noteId=?3",params![library,generation,prepared.view.note_id],|r|r.get(0))
                        }else{
                            tx.query_row("SELECT title FROM kb_chunk WHERE libraryId=?1 AND chunkKey=?2",params![library,prepared.view.chunk_key],|r|r.get(0))
                        }.map_err(|_|"INDEX_CHANGED: 规范片段标题已失效")?;
                        let hit = crate::models::KnowledgeHit {
                            library_id: library.clone(),
                            library_name: name,
                            note_id: prepared.view.note_id.clone(),
                            title,
                            relative_uri: prepared.reference.relative_uri.clone(),
                            snippet: prepared.view.content.chars().take(200).collect(),
                        };
                        let grant = prepared.grant_revision;
                        prepared_hits.push((hit, Some(prepared), grant, None, score, "semantic"));
                    }
                }
                semantic_available |= accepted > 0;
                if accepted == 0 && !query.trim().is_empty() {
                    semantic_degraded
                        .push("SEMANTIC_INDEX_PENDING: 暂无匹配当前原件的语义候选".into());
                }
            }
            Err(error) => {
                // Stable public codes only: paths from model discovery are not
                // needed by an AI consumer and can inflate the response envelope.
                let code = if error.starts_with(super::semantic::ERR_MODEL_UNAVAILABLE) {
                    "SEMANTIC_MODEL_UNAVAILABLE"
                } else if error.starts_with(super::semantic::ERR_INFER_FAILED) {
                    "SEMANTIC_INFER_FAILED"
                } else {
                    "SEMANTIC_INDEX_UNAVAILABLE"
                };
                semantic_degraded.push(code.into());
            }
        }
    }
    let (semantic, degraded) =
        finalize_degradations(degraded, semantic_degraded, semantic_available);
    prepared_hits.sort_by(|a, b| {
        b.4.total_cmp(&a.4)
            .then(a.0.library_id.cmp(&b.0.library_id))
            .then(a.0.note_id.cmp(&b.0.note_id))
    });
    if prepared_hits.len() > 5 {
        prepared_hits.truncate(5);
        incomplete = true;
    }
    tx.commit().map_err(|e| e.to_string())?;
    let mut values = Vec::new();
    let mut protections = Vec::new();
    let mut metadata_protections = Vec::new();
    incomplete |= !excluded.is_empty();
    for (hit, prepared, grant, metadata_guard, _score, source) in prepared_hits {
        let mut protection = None;
        if grant_revision(conn, project, &hit.library_id)? != grant {
            return Err("KNOWLEDGE_DENIED".into());
        }
        let mut value = serde_json::to_value(&hit).map_err(|e| e.to_string())?;
        value["source"] = serde_json::json!(source);
        if source != "keyword" {
            value["semanticScope"] = serde_json::json!("document");
        }
        if let Some(prepared) = prepared {
            let proof = verify(prepared.reference.clone())?;
            proof.recheck(conn, project)?;
            recheck(conn, project, &prepared)?;
            value["sourceHash"] = serde_json::json!(prepared.view.source_hash);
            value["parseGeneration"] = serde_json::json!(prepared.view.parse_generation);
            value["startByte"] = serde_json::json!(prepared.view.start_byte);
            value["endByte"] = serde_json::json!(prepared.view.end_byte);
            value["hitRef"] = serde_json::json!(stash(project, prepared.clone())?);
            value["sourceVerified"] = serde_json::json!(true);
            let location = super::snapshot::canonical_locator(conn, &prepared.view)?;
            value["locator"] = location["locator"].clone();
            value["coverage"] = location["coverage"].clone();
            value["warning"] = location["warning"].clone();
            value["sourceRevision"] = serde_json::json!(prepared.reference.source_hash);
            protection = Some((proof, prepared));
        } else {
            value["contentUnavailable"] = serde_json::json!(true);
        }
        values.push(value);
        let proposed = serde_json::json!({"hits":values,"denied":false,"incomplete":incomplete,"excludedLibraries":excluded,"semantic":semantic,"degraded":degraded});
        if serde_json::to_vec(&proposed)
            .map_err(|e| e.to_string())?
            .len()
            > crate::commands::kb_index::RESPONSE_BUDGET_BYTES
        {
            values.pop();
            incomplete = true;
            break;
        }
        if let Some(p) = protection {
            protections.push(p);
        }
        if let Some(g) = metadata_guard {
            metadata_protections.push(g);
        }
    }
    let final_tx = conn.unchecked_transaction().map_err(|e| e.to_string())?;
    for guard in &metadata_protections {
        guard.recheck(&final_tx, project)?;
    }
    for (proof, prepared) in &protections {
        proof.recheck(&final_tx, project)?;
        recheck(&final_tx, project, prepared)?;
    }
    let out = serde_json::json!({"hits":values,"denied":false,"incomplete":incomplete,"excludedLibraries":excluded,"semantic":semantic,"degraded":degraded});
    if serde_json::to_vec(&out).map_err(|e| e.to_string())?.len()
        > crate::commands::kb_index::RESPONSE_BUDGET_BYTES
    {
        return Err("BUDGET_EXCEEDED".into());
    }
    final_tx.commit().map_err(|e| e.to_string())?;
    Ok(out)
}

#[cfg(test)]
mod semantic_contract_tests {
    use super::finalize_degradations;

    #[test]
    fn keyword_limit_does_not_degrade_semantics_but_model_failure_is_reported() {
        let keyword = "KEYWORD_QUERY_LIMIT: 超出全文词项预算，使用有界语义召回".to_string();
        let model = "SEMANTIC_MODEL_UNAVAILABLE".to_string();

        let (state, reasons) = finalize_degradations(vec![keyword.clone()], vec![], true);
        assert_eq!(state, "available");
        assert_eq!(reasons, vec![keyword.clone()]);

        // A long natural-language query with no semantic model must keep both
        // independent degradation reasons visible to the caller.
        let (state, reasons) =
            finalize_degradations(vec![keyword.clone()], vec![model.clone()], false);
        assert_eq!(state, "unavailable");
        assert!(reasons.contains(&keyword));
        assert!(reasons.contains(&model));

        let stale = "SEMANTIC_STALE_ROWS: 旧修订或模型向量未参与召回".to_string();
        let (state, reasons) = finalize_degradations(vec![], vec![stale.clone()], true);
        assert_eq!(state, "degraded");
        assert!(reasons.contains(&stale));
    }
}

pub(super) fn read_many(
    conn: &Connection,
    project: Option<&str>,
    items: &[serde_json::Value],
) -> Result<serde_json::Value, String> {
    if items.len() > 20 {
        return Err("单次最多选择20篇笔记".into());
    }
    let mut notes = Vec::new();
    let mut errors = Vec::new();
    let mut proofs = Vec::new();
    let mut next = None;
    for (index, item) in items.iter().enumerate() {
        let before_notes = notes.len();
        let before_errors = errors.len();
        let before_proofs = proofs.len();
        let attempt = (|| {
            let (library, note, cursor, max, offset) = request_parts(item)?;
            let (view, proof, prepared) = read_range(
                conn,
                project,
                library,
                note,
                cursor,
                Some(max.unwrap_or(4096).min(6144)),
                offset,
            )?;
            let value = read_value(conn, view, &prepared, cursor.is_some())?;
            Ok::<_, String>((value, proof, prepared))
        })();
        match attempt {
            Ok((value, proof, prepared)) => {
                let has_more = value.get("truncated").and_then(serde_json::Value::as_bool)
                    == Some(true)
                    || value.get("eof").and_then(serde_json::Value::as_bool) == Some(false);
                notes.push(value);
                proofs.push((proof, prepared));
                if has_more {
                    next.get_or_insert(index);
                }
            }
            Err(error) => errors
                .push(serde_json::json!({"index":index,"noteId":item.get("noteId"),"error":error})),
        }
        let out = serde_json::json!({"notes":notes,"errors":errors,"incomplete":true,"nextIndex":index+1});
        if serde_json::to_vec(&out).map_err(|e| e.to_string())?.len()
            > crate::commands::kb_index::RESPONSE_BUDGET_BYTES
        {
            notes.truncate(before_notes);
            errors.truncate(before_errors);
            proofs.truncate(before_proofs);
            next = Some(next.map_or(index, |n: usize| n.min(index)));
            break;
        }
    }
    for (proof, prepared) in &proofs {
        proof.recheck(conn, project)?;
        recheck(conn, project, prepared)?;
    }
    let out = serde_json::json!({"notes":notes,"errors":errors,"incomplete":next.is_some(),"nextIndex":next});
    if serde_json::to_vec(&out).map_err(|e| e.to_string())?.len()
        > crate::commands::kb_index::RESPONSE_BUDGET_BYTES
    {
        return Err("BUDGET_EXCEEDED".into());
    }
    Ok(out)
}

// Link rows are candidates, never proof of current Markdown. Keep every original
// protected until the complete response and the final source/grant/index recheck.
#[derive(Clone, Debug, PartialEq)]
struct LinkRow {
    source_note: String,
    source_path: String,
    source_revision: String,
    ordinal: usize,
    raw: String,
    name: String,
    target_path: Option<String>,
    target_note: Option<String>,
    heading: Option<String>,
    state: String,
}
struct LinkDocument {
    proof: Proof,
    prepared: Prepared,
    parsed: Vec<super::links::ParsedLink>,
    revision: String,
    title: String,
}
const LINK_READ_BUDGET: u64 = 4 * files::TEXT_LIMIT;
#[cfg(test)]
thread_local! {static BEFORE_LINKS_HANDOFF:std::cell::RefCell<Option<Box<dyn FnOnce()>>> = std::cell::RefCell::new(None);}
fn link_rows(
    conn: &Connection,
    library: &str,
    note: &str,
    incoming: bool,
) -> Result<(Vec<LinkRow>, i64), String> {
    let filter = if incoming {
        "targetNoteId"
    } else {
        "sourceNoteId"
    };
    let total = conn
        .query_row(
            &format!("SELECT COUNT(*) FROM kb_link WHERE libraryId=?1 AND {filter}=?2"),
            params![library, note],
            |r| r.get(0),
        )
        .map_err(|_| "INDEX_PENDING: 链接派生索引不可用")?;
    let mut stmt=conn.prepare(&format!("SELECT sourceNoteId,sourcePath,sourceRevision,ordinal,rawTarget,name,targetPath,targetNoteId,heading,state FROM kb_link WHERE libraryId=?1 AND {filter}=?2 ORDER BY sourcePath,ordinal LIMIT 20")).map_err(|_|"INDEX_PENDING: 链接派生索引不可用")?;
    let rows = stmt
        .query_map(params![library, note], |r| {
            Ok(LinkRow {
                source_note: r.get(0)?,
                source_path: r.get(1)?,
                source_revision: r.get(2)?,
                ordinal: r
                    .get::<_, i64>(3)?
                    .try_into()
                    .map_err(|_| rusqlite::Error::InvalidQuery)?,
                raw: r.get(4)?,
                name: r.get(5)?,
                target_path: r.get(6)?,
                target_note: r.get(7)?,
                heading: r.get(8)?,
                state: r.get(9)?,
            })
        })
        .map_err(|e| e.to_string())?
        .collect::<Result<Vec<_>, _>>()
        .map_err(|_| "INDEX_CHANGED: 链接候选身份无效")?;
    Ok((rows, total))
}
fn link_document(
    conn: &Connection,
    project: Option<&str>,
    library: &str,
    note: &str,
    total_bytes: &mut u64,
) -> Result<LinkDocument, String> {
    use std::io::{Seek, SeekFrom};
    let tx = conn.unchecked_transaction().map_err(|e| e.to_string())?;
    let prepared = prepare(&tx, project, library, Some(note), None)?;
    tx.commit().map_err(|e| e.to_string())?;
    if !files::markdown(Path::new(&prepared.reference.relative_uri)) {
        return Err("LINK_SOURCE_UNSUPPORTED: 链接来源必须是普通Markdown原件".into());
    }
    if prepared
        .reference
        .byte_size
        .is_some_and(|n| n > files::TEXT_LIMIT)
    {
        return Err("BUDGET_EXCEEDED: 链接原件超过受管Markdown容量".into());
    }
    // Each source is read once for full SHA verification and once for parsing.
    // Reserve both passes before opening/hashing, not after doing unbudgeted I/O.
    let expected_size = prepared
        .reference
        .byte_size
        .ok_or("INDEX_COVERAGE_INVALID: 链接原件缺少完整容量身份")?;
    let cost = expected_size.checked_mul(2).ok_or("BUDGET_EXCEEDED")?;
    if total_bytes.saturating_add(cost) > LINK_READ_BUDGET {
        return Err("BUDGET_EXCEEDED: 反链请求原件总读取容量已满".into());
    }
    *total_bytes += cost;
    let mut proof = verify(prepared.reference.clone())?;
    let size = proof
        ._file
        .metadata()
        .map_err(|_| "SOURCE_UNAVAILABLE")?
        .len();
    if size > files::TEXT_LIMIT || size != expected_size {
        return Err("SOURCE_CHANGED: 链接原件容量与冻结身份不一致".into());
    }
    proof
        ._file
        .seek(SeekFrom::Start(0))
        .map_err(|_| "SOURCE_UNAVAILABLE")?;
    let mut bytes = Vec::with_capacity(size as usize);
    (&mut proof._file)
        .take(files::TEXT_LIMIT + 1)
        .read_to_end(&mut bytes)
        .map_err(|_| "SOURCE_UNAVAILABLE")?;
    if bytes.len() as u64 != size
        || hex(&Sha256::digest(&bytes)) != prepared.reference.expected_sha256.to_lowercase()
    {
        return Err("SOURCE_CHANGED: 链接原件在核验期间变化".into());
    }
    let revision = files::hash(&bytes);
    let content =
        String::from_utf8(bytes).map_err(|_| "LINK_SOURCE_UNSUPPORTED: Markdown原件不是UTF-8")?;
    let parsed = super::links::extract_links(&content);
    let title = super::title(&prepared.reference.relative_uri, &content);
    proof.recheck(conn, project)?;
    recheck(conn, project, &prepared)?;
    Ok(LinkDocument {
        proof,
        prepared,
        parsed,
        revision,
        title,
    })
}
fn current_link<'a>(
    document: &'a LinkDocument,
    row: &LinkRow,
) -> Result<&'a super::links::ParsedLink, String> {
    if document.prepared.reference.note_id != row.source_note
        || document.prepared.reference.relative_uri != row.source_path
        || document.revision != row.source_revision
    {
        return Err("SOURCE_CHANGED: 链接来源修订不属于当前原件".into());
    }
    document
        .parsed
        .get(row.ordinal)
        .filter(|link| {
            link.ordinal == row.ordinal
                && link.raw == row.raw
                && link.name == row.name
                && link.heading == row.heading
        })
        .ok_or_else(|| "INDEX_CHANGED: 链接行与当前原件中的链接不匹配".into())
}
fn links_envelope(
    library: &str,
    note: &str,
    source_hash: &str,
    outgoing: &[serde_json::Value],
    backlinks: &[serde_json::Value],
    outgoing_count: i64,
    backlink_count: i64,
    incomplete: bool,
) -> serde_json::Value {
    serde_json::json!({"libraryId":library,"noteId":note,"sourceHash":source_hash,"sourceVerified":true,
        "outgoing":outgoing,"backlinks":backlinks,"outgoingCount":outgoing_count,"backlinkCount":backlink_count,
        "truncated":incomplete,"incomplete":incomplete,"resolutionSource":"derived-index","resolutionVerified":false})
}
pub(super) fn links(
    conn: &Connection,
    project: Option<&str>,
    args: &serde_json::Value,
) -> Result<serde_json::Value, String> {
    let note = args
        .get("noteId")
        .and_then(|v| v.as_str())
        .filter(|s| !s.trim().is_empty())
        .ok_or("缺少noteId")?;
    let allowed = super::authorized(conn, project)?;
    let libraries = if let Some(hint) = args
        .get("libraryId")
        .or_else(|| args.get("libId"))
        .and_then(|v| v.as_str())
    {
        if !allowed.iter().any(|id| id == hint) {
            return Err("KNOWLEDGE_DENIED: 知识库未授权或已停用".into());
        }
        vec![hint.to_string()]
    } else {
        allowed
    };
    let mut matches = Vec::new();
    for library in libraries {
        let found:bool=conn.query_row("SELECT EXISTS(SELECT 1 FROM knowledge_note_index WHERE libraryId=?1 AND noteId=?2)",params![library,note],|r|r.get(0)).map_err(|e|e.to_string())?;
        if found {
            matches.push(library);
        }
    }
    if matches.len() != 1 {
        return Err("KNOWLEDGE_NOTE_UNAVAILABLE: 笔记不在唯一已授权启用库中".into());
    }
    let library = &matches[0];
    let mut total_bytes = 0;
    let selected = link_document(conn, project, library, note, &mut total_bytes)?;
    let tx = conn.unchecked_transaction().map_err(|e| e.to_string())?;
    let outgoing_rows = link_rows(&tx, library, note, false)?;
    let backlink_rows = link_rows(&tx, library, note, true)?;
    tx.commit().map_err(|e| e.to_string())?;
    if outgoing_rows.1 != selected.parsed.len() as i64 {
        return Err("INDEX_CHANGED: 链接索引没有覆盖当前原件全部链接".into());
    }
    let selected_path = selected.prepared.reference.relative_uri.clone();
    let source_hash = format!(
        "sha256:{}",
        selected.prepared.reference.expected_sha256.to_lowercase()
    );
    let mut documents = HashMap::from([(note.to_string(), selected)]);
    let mut outgoing = Vec::new();
    let mut backlinks = Vec::new();
    let mut incomplete = outgoing_rows.1 > 20 || backlink_rows.1 > 20;
    for row in &outgoing_rows.0 {
        let actual = current_link(&documents[note], row)?;
        outgoing.push(
            serde_json::json!({"rawTarget":actual.raw,"name":actual.name,"heading":actual.heading,
            "state":row.state,"targetPath":row.target_path,"targetNoteId":row.target_note,
            "sourceVerified":true,"sourceHash":source_hash,"resolutionVerified":false}),
        );
        let out = links_envelope(
            library,
            note,
            &source_hash,
            &outgoing,
            &backlinks,
            outgoing_rows.1,
            backlink_rows.1,
            true,
        );
        if serde_json::to_vec(&out).map_err(|e| e.to_string())?.len()
            > crate::commands::kb_index::RESPONSE_BUDGET_BYTES
        {
            outgoing.pop();
            incomplete = true;
            break;
        }
    }
    for row in &backlink_rows.0 {
        if row.target_path.as_deref() != Some(&selected_path)
            || row.target_note.as_deref() != Some(note)
            || row.state != "resolved"
        {
            return Err("INDEX_CHANGED: 反链目标身份无效".into());
        }
        if !documents.contains_key(&row.source_note) {
            let document =
                link_document(conn, project, library, &row.source_note, &mut total_bytes)?;
            documents.insert(row.source_note.clone(), document);
        }
        let document = &documents[&row.source_note];
        let actual = current_link(document, row)?;
        backlinks.push(serde_json::json!({"sourceNoteId":row.source_note,"sourcePath":document.prepared.reference.relative_uri,
            "sourceTitle":document.title,"rawTarget":actual.raw,"heading":actual.heading,"snippet":actual.snippet,
            "sourceVerified":true,"sourceHash":format!("sha256:{}",document.prepared.reference.expected_sha256.to_lowercase()),"resolutionVerified":false}));
        let out = links_envelope(
            library,
            note,
            &source_hash,
            &outgoing,
            &backlinks,
            outgoing_rows.1,
            backlink_rows.1,
            true,
        );
        if serde_json::to_vec(&out).map_err(|e| e.to_string())?.len()
            > crate::commands::kb_index::RESPONSE_BUDGET_BYTES
        {
            backlinks.pop();
            incomplete = true;
            break;
        }
    }
    #[cfg(test)]
    {
        let hook = BEFORE_LINKS_HANDOFF.with(|h| h.borrow_mut().take());
        if let Some(hook) = hook {
            hook();
        }
    }
    let tx = conn.unchecked_transaction().map_err(|e| e.to_string())?;
    for document in documents.values() {
        document.proof.recheck(&tx, project)?;
        recheck(&tx, project, &document.prepared)?;
    }
    if link_rows(&tx, library, note, false)? != outgoing_rows
        || link_rows(&tx, library, note, true)? != backlink_rows
    {
        return Err("INDEX_CHANGED: 链接候选在核验期间变化".into());
    }
    let out = links_envelope(
        library,
        note,
        &source_hash,
        &outgoing,
        &backlinks,
        outgoing_rows.1,
        backlink_rows.1,
        incomplete,
    );
    if serde_json::to_vec(&out).map_err(|e| e.to_string())?.len()
        > crate::commands::kb_index::RESPONSE_BUDGET_BYTES
    {
        return Err("BUDGET_EXCEEDED: 完整反链响应超出预算".into());
    }
    tx.commit().map_err(|e| e.to_string())?;
    Ok(out)
}

#[cfg(all(test, windows))]
#[path = "kb_verified_semantic_tests.rs"]
mod semantic_tests;

#[cfg(all(test, windows))]
#[path = "kb_verified_links_tests.rs"]
mod links_tests;

#[cfg(test)]
mod tests {
    use super::*;
    #[cfg(windows)]
    static VERIFY_TESTS: Mutex<()> = Mutex::new(());
    #[cfg(windows)]
    struct Fixture {
        conn: Connection,
        path: std::path::PathBuf,
        note: String,
    }
    #[cfg(windows)]
    impl Fixture {
        fn new(body: &str) -> Self {
            let base = std::fs::canonicalize(std::env::temp_dir()).unwrap();
            let path = base.join(crate::models::new_id("kb-ai-test"));
            std::fs::create_dir(&path).unwrap();
            std::fs::write(path.join("note.md"), body).unwrap();
            let conn = Connection::open_in_memory().unwrap();
            conn.execute_batch("CREATE TABLE knowledge_library(id TEXT PRIMARY KEY,name TEXT,sourceKind TEXT,sourceRef TEXT,revision INTEGER,enabled INTEGER,createdAt INTEGER); CREATE TABLE knowledge_note_index(libraryId TEXT,noteId TEXT,title TEXT,relativeUri TEXT,contentHash TEXT,updatedAt INTEGER,PRIMARY KEY(libraryId,noteId),UNIQUE(libraryId,relativeUri)); CREATE TABLE project_library_grant(projectId TEXT,libraryId TEXT,readAllowed INTEGER,revision INTEGER); CREATE TABLE schema_version(version INTEGER PRIMARY KEY,appliedAt INTEGER);").unwrap();
            crate::commands::kb_index::migrate_cr030_knowledge_index(&conn).unwrap();
            conn.execute(
                "INSERT INTO knowledge_library VALUES('kb','Test','managed-directory',?1,0,1,0)",
                [path.to_string_lossy().as_ref()],
            )
            .unwrap();
            conn.execute("INSERT INTO project_library_grant VALUES('p','kb',1,1)", [])
                .unwrap();
            let note = super::super::publish_note(&conn, "kb", "note.md", body).unwrap();
            Self { conn, path, note }
        }
    }
    #[cfg(windows)]
    impl Drop for Fixture {
        fn drop(&mut self) {
            let _ = std::fs::remove_dir_all(&self.path);
        }
    }
    #[cfg(windows)]
    #[test]
    fn ai_search_snippet_and_read_reject_external_change_and_deletion() {
        let _serial = VERIFY_TESTS.lock().unwrap_or_else(|p| p.into_inner());
        let f = Fixture::new("# original\nneedle secret source");
        let response = search(&f.conn, Some("p"), "needle").unwrap();
        assert_eq!(response["hits"].as_array().unwrap().len(), 1);
        assert_eq!(response["hits"][0]["sourceVerified"], true);
        let hit = response["hits"][0]["hitRef"].as_str().unwrap();
        let (view, proof, _) = read(&f.conn, Some("p"), "kb", None, Some(hit), None).unwrap();
        assert!(view.content.contains("needle"));
        drop(proof);
        std::fs::write(
            f.path.join("note.md"),
            "# external\nchanged but not indexed",
        )
        .unwrap();
        assert!(search(&f.conn, Some("p"), "needle").is_err());
        assert!(read(&f.conn, Some("p"), "kb", Some(&f.note), None, None).is_err());
        std::fs::remove_file(f.path.join("note.md")).unwrap();
        assert!(search(&f.conn, Some("p"), "needle").is_err());
        assert!(read(&f.conn, Some("p"), "kb", None, Some(hit), None).is_err());
    }
    #[cfg(windows)]
    #[test]
    fn ai_fragment_cursor_has_no_skips_and_rechecks_revocation() {
        let _serial = VERIFY_TESTS.lock().unwrap_or_else(|p| p.into_inner());
        let body = format!("needle {}", "中文😀 ".repeat(300));
        let f = Fixture::new(&body);
        let mut cursor = None;
        let mut collected = String::new();
        for _ in 0..500 {
            let (view, proof, prepared) = read(
                &f.conn,
                Some("p"),
                "kb",
                Some(&f.note),
                cursor.as_deref(),
                Some(37),
            )
            .unwrap();
            assert_eq!(view.end_byte - view.start_byte, view.content.len());
            collected.push_str(&view.content);
            cursor = view.next_cursor.clone();
            proof.recheck(&f.conn, Some("p")).unwrap();
            recheck(&f.conn, Some("p"), &prepared).unwrap();
            drop(proof);
            if cursor.is_none() {
                break;
            }
        }
        assert_eq!(collected, body);
        let (_, proof, prepared) =
            read(&f.conn, Some("p"), "kb", Some(&f.note), None, None).unwrap();
        f.conn
            .execute(
                "UPDATE project_library_grant SET readAllowed=0,revision=revision+1",
                [],
            )
            .unwrap();
        assert!(proof.recheck(&f.conn, Some("p")).is_err());
        assert!(recheck(&f.conn, Some("p"), &prepared).is_err());
        drop(proof);
    }
    #[cfg(windows)]
    #[test]
    fn ai_read_many_budgets_complete_envelope() {
        let _serial = VERIFY_TESTS.lock().unwrap_or_else(|p| p.into_inner());
        let f = Fixture::new(&format!("needle {}", "文".repeat(2000)));
        let items = (0..20)
            .map(|_| serde_json::json!({"libraryId":"kb","noteId":f.note}))
            .collect::<Vec<_>>();
        let response = read_many(&f.conn, Some("p"), &items).unwrap();
        assert!(serde_json::to_vec(&response).unwrap().len() <= 8192);
        assert_eq!(response["incomplete"], true);
        assert!(response["nextIndex"].as_u64().unwrap() < 20);
    }
    #[test]
    fn legacy_sha_requires_one_complete_contiguous_generation() {
        let conn = Connection::open_in_memory().unwrap();
        conn.execute_batch("CREATE TABLE knowledge_library(id TEXT,sourceRef TEXT,enabled INTEGER,sourceKind TEXT); INSERT INTO knowledge_library VALUES('lib','unused',1,'managed-directory'); CREATE TABLE kb_chunk(libraryId TEXT,noteId TEXT,parseGeneration TEXT,chunkKey INTEGER,sourceHash TEXT,relativeUri TEXT,ordinal INTEGER,startByte INTEGER,endByte INTEGER,text TEXT,kind TEXT);").unwrap();
        let hash = files::hash(b"hello");
        conn.execute(
            "INSERT INTO kb_chunk VALUES('lib','n','g',1,?1,'a.txt',0,0,5,'hello','body')",
            [&hash],
        )
        .unwrap();
        let view = ChunkView {
            library_id: "lib".into(),
            note_id: "n".into(),
            source_hash: hash,
            parse_generation: "g".into(),
            chunk_key: 1,
            ordinal: 0,
            start_byte: 0,
            end_byte: 5,
            start_line: 1,
            end_line: 1,
            heading: String::new(),
            content: "hello".into(),
            truncated: false,
            eof: true,
            next_cursor: None,
        };
        let reference = legacy_reference(&conn, &view).unwrap();
        assert_eq!(reference.byte_size, Some(5));
        assert_eq!(reference.expected_sha256, hex(&Sha256::digest(b"hello")));
        conn.execute("UPDATE kb_chunk SET startByte=1", []).unwrap();
        assert!(legacy_reference(&conn, &view).is_err());
        conn.execute("UPDATE kb_chunk SET startByte=0,kind='metadata'", [])
            .unwrap();
        assert!(legacy_reference(&conn, &view).is_err());
    }
    #[cfg(windows)]
    #[test]
    fn originals_are_pinned_and_changes_or_missing_sources_are_rejected() {
        let base = std::fs::canonicalize(std::env::temp_dir()).unwrap();
        let path = base.join(crate::models::new_id("kb-proof"));
        std::fs::create_dir(&path).unwrap();
        std::fs::write(path.join("a.txt"), b"original").unwrap();
        let reference = || Reference {
            library_id: "lib".into(),
            note_id: "n".into(),
            relative_uri: "a.txt".into(),
            source_ref: path.to_string_lossy().into_owned(),
            source_hash: files::hash(b"original"),
            expected_sha256: hex(&Sha256::digest(b"original")),
            byte_size: Some(8),
        };
        let proof = verify(reference()).unwrap();
        assert!(std::fs::write(path.join("a.txt"), b"external").is_err());
        drop(proof);
        std::fs::write(path.join("a.txt"), b"external").unwrap();
        assert!(verify(reference()).is_err());
        std::fs::remove_file(path.join("a.txt")).unwrap();
        assert!(verify(reference()).is_err());
        std::fs::remove_dir(path).unwrap();
    }
}
