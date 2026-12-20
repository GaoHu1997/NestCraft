//! FEAT019 / STORY124 source proposal. NOT installed, built or runtime verified.
//! PUB-CONTRACT-2 types belong to FEAT020. The import path below must be
//! acknowledged by that owner before integration; do not define local copies.
use super::delivery::{ArtifactEntry, VerifiedArtifactRevision};
use super::execution_artifact_publications::{
    ArchiveEntry, ArchiveRole, FrozenPublishedInput, PublishedInputSelection, VerifiedChunk,
};
use base64::Engine;
use serde::{Deserialize, Serialize};
use sha2::{Digest, Sha256};
use std::{
    collections::{BTreeMap, BTreeSet},
    fs::{self, File, OpenOptions},
    io::{Read, Seek, SeekFrom, Write},
    path::{Path, PathBuf},
};

const SINGLE: u64 = 64 * 1024 * 1024;
const TOTAL: u64 = 256 * 1024 * 1024;
const FILES: usize = 2048;
const CHUNK: u64 = 512 * 1024;
const MANIFEST_BYTES: usize = 4 * 1024 * 1024;
pub type Result<T> = std::result::Result<T, String>;
fn hash(bytes: &[u8]) -> String {
    format!("sha256:{:x}", Sha256::digest(bytes))
}
fn same<T: Serialize>(a: &T, b: &T) -> Result<bool> {
    Ok(serde_json::to_vec(a).map_err(|e| e.to_string())?
        == serde_json::to_vec(b).map_err(|e| e.to_string())?)
}
pub fn valid_hash(h: &str) -> bool {
    h.strip_prefix("sha256:").is_some_and(|v| {
        v.len() == 64
            && v.bytes()
                .all(|b| b.is_ascii_digit() || (b'a'..=b'f').contains(&b))
    })
}

/// Construct ONLY from the complete authoritative source manifest, never IPC.
/// Resolved producer ownership/output count is checked before this projection.
#[derive(Debug, Clone, Serialize, Deserialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct RequiredInput {
    pub successor_story: String,
    pub predecessor_story: String,
    pub artifact_key: String,
    pub producer_feature: String,
    pub expected_revision: Option<String>,
    pub declaration_hash: String,
    pub live_in_this_batch: bool,
}
/// Trusted owner adapter: validates project, entire identity, archive integrity,
/// current consumer permissions and historical acknowledgement via FEAT020.
/// This is a host seam, not an alternative publication DTO/service.
pub trait PublicationHost {
    fn check_selection(
        &self,
        project: &str,
        input: &RequiredInput,
        selection: &PublishedInputSelection,
    ) -> Result<()>;
    fn validate_frozen(&self, binding: &RunBinding, input: &FrozenPublishedInput) -> Result<()>;
    fn read_chunk(
        &self,
        binding: &RunBinding,
        input: &FrozenPublishedInput,
        file_id: &str,
        offset: u64,
        length: u64,
    ) -> Result<VerifiedChunk>;
}

/// Exact set matching, including extra/duplicate selections; no latest fallback.
/// Sorting is fixed and historicalAcknowledged is part of the request digest.
pub fn validate_selections(
    host: &dyn PublicationHost,
    project: &str,
    required: &[RequiredInput],
    selected: &[PublishedInputSelection],
) -> Result<String> {
    let key = |s: &PublishedInputSelection| {
        (
            s.successor_story_id.clone(),
            s.predecessor_story_id.clone(),
            s.artifact_key.clone(),
        )
    };
    let mut expected = BTreeSet::new();
    for r in required {
        if !valid_hash(&r.declaration_hash) {
            return Err("CONSUMER_SOURCE_CHANGED".into());
        }
        if !r.live_in_this_batch
            && !expected.insert((
                r.successor_story.clone(),
                r.predecessor_story.clone(),
                r.artifact_key.clone(),
            ))
        {
            return Err("DISPATCH_DEPENDENCY_DUPLICATE".into());
        }
    }
    let mut actual = BTreeSet::new();
    for s in selected {
        if !actual.insert(key(s)) {
            return Err("PUBLISHED_SELECTION_DUPLICATE".into());
        }
        if !valid_hash(&s.expected_publication_hash) || !valid_hash(&s.expected_revision) {
            return Err("PUBLICATION_IDENTITY_INVALID".into());
        }
        let r = required
            .iter()
            .find(|r| {
                !r.live_in_this_batch
                    && (
                        r.successor_story.clone(),
                        r.predecessor_story.clone(),
                        r.artifact_key.clone(),
                    ) == key(s)
            })
            .ok_or("PUBLISHED_SELECTION_EXTRA")?;
        if r.expected_revision
            .as_ref()
            .is_some_and(|v| v != &s.expected_revision)
        {
            return Err("PUBLICATION_PREVIEW_CHANGED".into());
        }
        host.check_selection(project, r, s)?;
    }
    if expected != actual {
        return Err("PUBLISHED_SELECTION_MISSING".into());
    }
    selection_hash(project, selected)
}

pub(super) fn selection_hash(
    project: &str,
    selected: &[PublishedInputSelection],
) -> Result<String> {
    let key = |s: &PublishedInputSelection| {
        (
            s.successor_story_id.clone(),
            s.predecessor_story_id.clone(),
            s.artifact_key.clone(),
        )
    };
    let mut sorted: Vec<_> = selected.iter().collect();
    sorted.sort_by_key(|s| key(s));
    // Struct serialization follows a fixed field order. No string normalization.
    let mut bytes = b"nestcraft/published-input-selection/v2\0".to_vec();
    bytes.extend(serde_json::to_vec(&(project, sorted)).map_err(|e| e.to_string())?);
    Ok(hash(&bytes))
}

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct RunBinding {
    pub project_id: String,
    pub task_id: String,
    pub attempt_id: String,
    pub task_fence: i64,
    pub plan_hash: String,
    pub authorization_id: String,
    pub selection_hash: String,
    pub source_manifest_hash: String,
}
#[derive(Clone, Serialize, Deserialize)]
#[serde(tag = "inputKind", rename_all = "camelCase", deny_unknown_fields)]
pub enum InstalledInput {
    #[serde(rename = "liveTask")]
    Live {
        revision: VerifiedArtifactRevision,
        #[serde(rename = "relativeUri")]
        relative_uri: String,
    },
    #[serde(rename = "publishedRevision")]
    Published {
        frozen: FrozenPublishedInput,
        entry: ArchiveEntry,
        #[serde(rename = "relativeUri")]
        relative_uri: String,
    },
}
impl InstalledInput {
    pub fn relative(&self) -> &str {
        match self {
            Self::Live { relative_uri, .. } | Self::Published { relative_uri, .. } => relative_uri,
        }
    }
    fn expected(&self) -> ArtifactEntry {
        match self {
            Self::Live { revision, .. } => revision.file.clone(),
            Self::Published { entry, .. } => ArtifactEntry {
                relative_uri: entry.relative_uri.clone(),
                sha256: entry.sha256.clone(),
                bytes: entry.bytes,
            },
        }
    }
}
#[derive(Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct Installation {
    pub schema_version: u8,
    pub binding: RunBinding,
    pub files: Vec<InstalledInput>,
    pub manifest_hash: String,
}

/// Existing live resolution/freezing remains authoritative; no source root is
/// accepted from frontend or publication metadata.
pub trait LiveHost {
    fn validate(&self, binding: &RunBinding, revision: &VerifiedArtifactRevision) -> Result<()>;
    fn read(&self, binding: &RunBinding, revision: &VerifiedArtifactRevision) -> Result<Vec<u8>>;
}
/// Must compare CURRENT source/package/plan/authorization/attempt/fence, and the
/// EXACT persistent frozen set. A missing set is not an empty successful set.
pub trait RunGate {
    fn check(&self, binding: &RunBinding, installation: &Installation) -> Result<()>;
}

fn parts(relative: &str) -> Result<Vec<&str>> {
    if relative.is_empty()
        || relative.contains(['\\', ':'])
        || relative.chars().any(char::is_control)
    {
        return Err("DEPENDENCY_PATH_INVALID".into());
    }
    let p: Vec<_> = relative.split('/').collect();
    for s in &p {
        let stem = s.split('.').next().unwrap_or("").to_ascii_uppercase();
        if s.is_empty()
            || matches!(*s, "." | "..")
            || s.ends_with(['.', ' '])
            || s.contains(['<', '>', '"', '|', '?', '*'])
            || matches!(stem.as_str(), "CON" | "PRN" | "AUX" | "NUL")
            || (stem.len() == 4
                && (stem.starts_with("COM") || stem.starts_with("LPT"))
                && matches!(stem.as_bytes()[3], b'1'..=b'9'))
        {
            return Err("DEPENDENCY_PATH_INVALID".into());
        }
    }
    Ok(p)
}
fn ordinary(meta: &fs::Metadata, directory: bool) -> bool {
    if meta.file_type().is_symlink()
        || (directory && !meta.is_dir())
        || (!directory && !meta.is_file())
    {
        return false;
    }
    #[cfg(windows)]
    {
        use std::os::windows::fs::MetadataExt;
        if meta.file_attributes() & 0x400 != 0 {
            return false;
        }
    }
    true
}
fn checked_metadata(path: &Path, directory: bool) -> Result<fs::Metadata> {
    let m = fs::symlink_metadata(path).map_err(|e| format!("DEPENDENCY_PATH_UNAVAILABLE:{e}"))?;
    if !ordinary(&m, directory) {
        return Err("DEPENDENCY_PATH_NOT_ORDINARY".into());
    }
    Ok(m)
}
fn open_read(path: &Path, directory: bool) -> Result<File> {
    checked_metadata(path, directory)?;
    let mut o = OpenOptions::new();
    o.read(true);
    #[cfg(windows)]
    {
        use std::os::windows::fs::OpenOptionsExt;
        // Deny write/delete sharing. OPEN_REPARSE_POINT prevents final traversal;
        // BACKUP_SEMANTICS enables opening directory handles.
        o.share_mode(1)
            .custom_flags(0x00200000 | if directory { 0x02000000 } else { 0 });
    }
    let f = o
        .open(path)
        .map_err(|e| format!("DEPENDENCY_LOCK_FAILED:{e}"))?;
    if !ordinary(&f.metadata().map_err(|e| e.to_string())?, directory) {
        return Err("DEPENDENCY_HANDLE_NOT_ORDINARY".into());
    }
    checked_metadata(path, directory)?;
    Ok(f)
}
fn verify_file(root: &Path, relative: &str, expected: &ArtifactEntry) -> Result<File> {
    if expected.bytes > SINGLE || !valid_hash(&expected.sha256) {
        return Err("DEPENDENCY_FILE_BUDGET_OR_HASH".into());
    }
    let segments = parts(relative)?;
    checked_metadata(root, true)?;
    let mut p = root.to_path_buf();
    let mut guards = vec![open_read(root, true)?];
    for s in &segments[..segments.len() - 1] {
        p.push(s);
        guards.push(open_read(&p, true)?);
    }
    p.push(segments.last().unwrap());
    let mut f = open_read(&p, false)?;
    if f.metadata().map_err(|e| e.to_string())?.len() != expected.bytes {
        return Err("DEPENDENCY_FILE_CHANGED".into());
    }
    let mut digest = Sha256::new();
    let mut count = 0u64;
    let mut buf = [0u8; 64 * 1024];
    loop {
        let n = f.read(&mut buf).map_err(|e| e.to_string())?;
        if n == 0 {
            break;
        }
        count += n as u64;
        if count > expected.bytes {
            return Err("DEPENDENCY_FILE_CHANGED".into());
        }
        digest.update(&buf[..n]);
    }
    if count != expected.bytes || format!("sha256:{:x}", digest.finalize()) != expected.sha256 {
        return Err("DEPENDENCY_FILE_CHANGED".into());
    }
    f.seek(SeekFrom::Start(0)).map_err(|e| e.to_string())?;
    Ok(f)
}

/// Own all read/ancestor handles until the process tree has stopped AND final
/// validation has completed. readonly alone is not an OS sandbox guarantee.
pub struct InstalledGuard {
    pub installation: Installation,
    pub manifest: Vec<u8>,
    handles: Vec<File>,
    root: PathBuf,
}
fn write_new(root: &Path, relative: &str, bytes: &[u8], guards: &mut Vec<File>) -> Result<()> {
    let segments = parts(relative)?;
    let mut p = root.to_path_buf();
    for s in &segments[..segments.len() - 1] {
        p.push(s);
        match fs::create_dir(&p) {
            Ok(()) => {}
            Err(e) if e.kind() == std::io::ErrorKind::AlreadyExists => {}
            Err(e) => return Err(e.to_string()),
        }
        guards.push(open_read(&p, true)?);
    }
    p.push(segments.last().unwrap());
    let mut options = OpenOptions::new();
    options.write(true).create_new(true);
    #[cfg(windows)]
    {
        use std::os::windows::fs::OpenOptionsExt;
        options.share_mode(0).custom_flags(0x00200000);
    }
    let mut f = options
        .open(&p)
        .map_err(|e| format!("DEPENDENCY_CREATE_NEW_FAILED:{e}"))?;
    f.write_all(bytes)
        .and_then(|_| f.sync_all())
        .map_err(|e| e.to_string())?;
    let mut permissions = f.metadata().map_err(|e| e.to_string())?.permissions();
    permissions.set_readonly(true);
    f.set_permissions(permissions).map_err(|e| e.to_string())?;
    drop(f);
    guards.push(verify_file(
        root,
        relative,
        &ArtifactEntry {
            relative_uri: relative.into(),
            sha256: hash(bytes),
            bytes: bytes.len() as u64,
        },
    )?);
    Ok(())
}

fn destination(story: &str, key: &str, relative: &str) -> Result<String> {
    if story.is_empty()
        || !story
            .bytes()
            .all(|b| b.is_ascii_alphanumeric() || b == b'-')
        || key.contains('/')
    {
        return Err("DEPENDENCY_ID_SEGMENT_INVALID".into());
    }
    parts(key)?;
    parts(relative)?;
    Ok(format!(".nestcraft-dependencies/{story}/{key}/{relative}"))
}
fn read_published(
    host: &dyn PublicationHost,
    b: &RunBinding,
    frozen: &FrozenPublishedInput,
    entry: &ArchiveEntry,
) -> Result<Vec<u8>> {
    if entry.bytes > SINGLE {
        return Err("DEPENDENCY_FILE_BUDGET".into());
    }
    host.validate_frozen(b, frozen)?;
    let mut bytes = Vec::new();
    let mut offset = 0;
    // Even an empty file requires an authenticated read and whole-file check.
    loop {
        let c = host.read_chunk(
            b,
            frozen,
            &entry.file_id,
            offset,
            CHUNK.min(entry.bytes.saturating_sub(offset)).max(1),
        )?;
        if c.publication_id != frozen.publication.publication_id
            || c.publication_hash != frozen.publication.publication_hash
            || c.revision_id != frozen.publication.revision_id
            || c.archive_manifest_hash != frozen.publication.archive_manifest_hash
            || c.file_id != entry.file_id
            || c.file_sha256 != entry.sha256
            || c.file_bytes != entry.bytes
            || c.offset != offset
        {
            return Err("PUBLICATION_CHUNK_IDENTITY_CHANGED".into());
        }
        let part = match c.encoding.as_str() {
            "utf8" => c.content.into_bytes(),
            "base64" => base64::engine::general_purpose::STANDARD
                .decode(c.content)
                .map_err(|_| "PUBLICATION_CHUNK_INVALID")?,
            _ => return Err("PUBLICATION_CHUNK_INVALID".into()),
        };
        if part.len() as u64 > CHUNK
            || offset
                .checked_add(part.len() as u64)
                .is_none_or(|n| n > entry.bytes)
        {
            return Err("PUBLICATION_CHUNK_BUDGET".into());
        }
        offset += part.len() as u64;
        bytes.extend(part);
        match c.next_offset {
            None if offset == entry.bytes => break,
            Some(n) if n == offset && n < entry.bytes && !bytes.is_empty() => {}
            _ => return Err("PUBLICATION_CHUNK_CURSOR_INVALID".into()),
        }
        // Empty intermediate pages cannot loop forever.
        if c.next_offset == Some(c.offset) {
            return Err("PUBLICATION_CHUNK_CURSOR_INVALID".into());
        }
    }
    if bytes.len() as u64 != entry.bytes || hash(&bytes) != entry.sha256 {
        return Err("PUBLICATION_CORRUPT".into());
    }
    host.validate_frozen(b, frozen)?;
    Ok(bytes)
}

/// Count serialized metadata without allocating a second giant JSON buffer.
/// Full frozen identity is repeated per installed file; cap it BEFORE retaining
/// another clone so a many-entry publication cannot amplify metadata quadratically.
fn push_bounded(
    files: &mut Vec<InstalledInput>,
    item: InstalledInput,
    metadata: &mut usize,
) -> Result<()> {
    if files.len() >= FILES {
        return Err("DEPENDENCY_TOTAL_BUDGET".into());
    }
    struct Counter {
        used: usize,
    }
    impl Write for Counter {
        fn write(&mut self, b: &[u8]) -> std::io::Result<usize> {
            self.used = self
                .used
                .checked_add(b.len())
                .filter(|n| *n <= MANIFEST_BYTES)
                .ok_or_else(|| {
                    std::io::Error::new(
                        std::io::ErrorKind::InvalidData,
                        "DEPENDENCY_MANIFEST_BUDGET",
                    )
                })?;
            Ok(b.len())
        }
        fn flush(&mut self) -> std::io::Result<()> {
            Ok(())
        }
    }
    let mut counter = Counter {
        used: metadata.saturating_add(1),
    };
    serde_json::to_writer(&mut counter, &item).map_err(|_| "DEPENDENCY_MANIFEST_BUDGET")?;
    *metadata = counter.used;
    files.push(item);
    Ok(())
}

pub fn install(
    root: &Path,
    binding: RunBinding,
    live: Vec<VerifiedArtifactRevision>,
    published: Vec<FrozenPublishedInput>,
    lh: &dyn LiveHost,
    ph: &dyn PublicationHost,
    gate: &dyn RunGate,
) -> Result<InstalledGuard> {
    let mut files = Vec::new();
    let mut metadata = serde_json::to_vec(&binding)
        .map_err(|e| e.to_string())?
        .len()
        .checked_add(256)
        .ok_or("DEPENDENCY_MANIFEST_BUDGET")?;
    for revision in live {
        let relative_uri = destination(
            &revision.producer_story_id,
            &revision.artifact_key,
            &revision.file.relative_uri,
        )?;
        push_bounded(
            &mut files,
            InstalledInput::Live {
                revision,
                relative_uri,
            },
            &mut metadata,
        )?;
    }
    for frozen in published {
        if frozen.schema_version != 1
            || frozen.project_id != binding.project_id
            || frozen.consumer_task_id != binding.task_id
            || frozen.consumer_plan_hash != binding.plan_hash
            || frozen.artifact_entries.is_empty()
        {
            return Err("CONSUMPTION_BINDING_INVALID".into());
        }
        let mut ids = BTreeSet::new();
        for entry in &frozen.artifact_entries {
            if entry.role != ArchiveRole::Artifact || !ids.insert(&entry.file_id) {
                return Err("PUBLICATION_ARTIFACT_SET_INVALID".into());
            }
            let relative_uri = destination(
                &frozen.selection.predecessor_story_id,
                &frozen.selection.artifact_key,
                &entry.relative_uri,
            )?;
            push_bounded(
                &mut files,
                InstalledInput::Published {
                    frozen: frozen.clone(),
                    entry: entry.clone(),
                    relative_uri,
                },
                &mut metadata,
            )?;
        }
    }
    let manifest_hash = installation_hash(&binding, &files)?;
    let installation = Installation {
        schema_version: 2,
        binding,
        files,
        manifest_hash,
    };
    validate_shape(&installation)?;
    gate.check(&installation.binding, &installation)?;
    let manifest = serde_json::to_vec(&installation).map_err(|e| e.to_string())?;
    if manifest.len() > MANIFEST_BYTES {
        return Err("DEPENDENCY_MANIFEST_BUDGET".into());
    }
    let mut handles = vec![open_read(root, true)?];
    // Exclusive ownership of the dependency directory; never reuse a prior run.
    fs::create_dir(root.join(".nestcraft-dependencies"))
        .map_err(|e| format!("DEPENDENCY_DIRECTORY_COLLISION:{e}"))?;
    for item in &installation.files {
        let bytes = match item {
            InstalledInput::Live { revision, .. } => {
                lh.validate(&installation.binding, revision)?;
                lh.read(&installation.binding, revision)?
            }
            InstalledInput::Published { frozen, entry, .. } => {
                read_published(ph, &installation.binding, frozen, entry)?
            }
        };
        let expected = item.expected();
        if bytes.len() as u64 != expected.bytes || hash(&bytes) != expected.sha256 {
            return Err("DEPENDENCY_FILE_CHANGED".into());
        }
        write_new(root, item.relative(), &bytes, &mut handles)?;
    }
    write_new(
        root,
        ".nestcraft-dependencies/manifest.json",
        &manifest,
        &mut handles,
    )?;
    let guard = InstalledGuard {
        installation,
        manifest,
        handles,
        root: root.into(),
    };
    guard.recheck(lh, ph, gate)?;
    Ok(guard)
}
fn validate_shape(i: &Installation) -> Result<()> {
    if i.schema_version != 2
        || i.binding.project_id.is_empty()
        || i.binding.task_id.is_empty()
        || i.binding.attempt_id.is_empty()
        || i.binding.authorization_id.is_empty()
        || i.binding.task_fence < 0
        || !valid_hash(&i.binding.plan_hash)
        || !valid_hash(&i.binding.selection_hash)
        || !valid_hash(&i.binding.source_manifest_hash)
    {
        return Err("DEPENDENCY_INSTALLATION_INVALID".into());
    }
    if i.manifest_hash != installation_hash(&i.binding, &i.files)? {
        return Err("DEPENDENCY_MANIFEST_HASH_CHANGED".into());
    }
    if i.files.len() > FILES {
        return Err("DEPENDENCY_TOTAL_BUDGET".into());
    }
    let mut seen = BTreeSet::new();
    let mut total = 0u64;
    for f in &i.files {
        let e = f.expected();
        parts(f.relative())?;
        let exact = match f {
            InstalledInput::Live { revision, .. } => destination(
                &revision.producer_story_id,
                &revision.artifact_key,
                &e.relative_uri,
            )?,
            InstalledInput::Published { frozen, .. } => destination(
                &frozen.selection.predecessor_story_id,
                &frozen.selection.artifact_key,
                &e.relative_uri,
            )?,
        };
        if exact != f.relative() || !seen.insert(exact.to_lowercase()) {
            return Err("DEPENDENCY_INSTALLATION_DUPLICATE_OR_PATH_CHANGED".into());
        }
        total = total
            .checked_add(e.bytes)
            .ok_or("DEPENDENCY_TOTAL_BUDGET")?;
        if e.bytes > SINGLE || total > TOTAL || !valid_hash(&e.sha256) {
            return Err("DEPENDENCY_TOTAL_BUDGET".into());
        }
    }
    Ok(())
}
fn installation_hash(binding: &RunBinding, files: &[InstalledInput]) -> Result<String> {
    let mut bytes = b"nestcraft/dependency-installation/v2\0".to_vec();
    bytes.extend(serde_json::to_vec(&(2u8, binding, files)).map_err(|e| e.to_string())?);
    Ok(hash(&bytes))
}
impl InstalledGuard {
    /// Exact registered publication/file identity, never an IPC path. Caller
    /// retains the full run gate and performs domain checks before/after read.
    pub(super) fn read_copy(
        &self,
        publication: &str,
        file_id: &str,
        offset: u64,
        length: u64,
    ) -> Result<(VerifiedChunk, String)> {
        if length == 0 || length > CHUNK {
            return Err("DEPENDENCY_READ_RANGE_INVALID".into());
        }
        let matches: Vec<_> = self
            .installation
            .files
            .iter()
            .filter_map(|f| match f {
                InstalledInput::Published {
                    frozen,
                    entry,
                    relative_uri,
                } if frozen.publication.publication_id == publication
                    && entry.file_id == file_id =>
                {
                    Some((frozen, entry, relative_uri))
                }
                _ => None,
            })
            .collect();
        let [(frozen, entry, relative)] = matches.as_slice() else {
            return Err("DEPENDENCY_READ_IDENTITY_MISMATCH".into());
        };
        if offset > entry.bytes {
            return Err("DEPENDENCY_READ_RANGE_INVALID".into());
        }
        let mut file = verify_file(
            &self.root,
            relative,
            &ArtifactEntry {
                relative_uri: entry.relative_uri.clone(),
                sha256: entry.sha256.clone(),
                bytes: entry.bytes,
            },
        )?;
        if !file
            .metadata()
            .map_err(|e| e.to_string())?
            .permissions()
            .readonly()
        {
            return Err("DEPENDENCY_COPY_NOT_READONLY".into());
        }
        file.seek(SeekFrom::Start(offset))
            .map_err(|e| e.to_string())?;
        let mut bytes = vec![0; length.min(entry.bytes - offset) as usize];
        file.read_exact(&mut bytes).map_err(|e| e.to_string())?;
        let next = offset + bytes.len() as u64;
        Ok((
            VerifiedChunk {
                publication_id: frozen.publication.publication_id.clone(),
                publication_hash: frozen.publication.publication_hash.clone(),
                revision_id: frozen.publication.revision_id.clone(),
                archive_manifest_hash: frozen.publication.archive_manifest_hash.clone(),
                file_id: entry.file_id.clone(),
                file_sha256: entry.sha256.clone(),
                file_bytes: entry.bytes,
                offset,
                encoding: "base64".into(),
                content: base64::engine::general_purpose::STANDARD.encode(&bytes),
                next_offset: (next < entry.bytes).then_some(next),
            },
            (*relative).clone(),
        ))
    }
    pub(super) fn copies_readonly(&self) -> Result<bool> {
        if !open_read(
            &self.root.join(".nestcraft-dependencies/manifest.json"),
            false,
        )?
        .metadata()
        .map_err(|e| e.to_string())?
        .permissions()
        .readonly()
        {
            return Ok(false);
        }
        for f in &self.installation.files {
            if !verify_file(&self.root, f.relative(), &f.expected())?
                .metadata()
                .map_err(|e| e.to_string())?
                .permissions()
                .readonly()
            {
                return Ok(false);
            }
        }
        Ok(true)
    }
    /// Delivery/worker hook for an existing receipt. Never used to respawn after
    /// host restart: recover_host must first preserve unknown and active locks.
    pub fn load(
        root: &Path,
        text: &[u8],
        lh: &dyn LiveHost,
        ph: &dyn PublicationHost,
        gate: &dyn RunGate,
    ) -> Result<Self> {
        if text.len() > 4 * 1024 * 1024 {
            return Err("DEPENDENCY_MANIFEST_BUDGET".into());
        }
        let installation: Installation =
            serde_json::from_slice(text).map_err(|_| "DEPENDENCY_INSTALLATION_INVALID")?;
        validate_shape(&installation)?;
        let mut handles = vec![open_read(root, true)?];
        for item in &installation.files {
            let segments = parts(item.relative())?;
            let mut p = root.to_path_buf();
            for s in &segments[..segments.len() - 1] {
                p.push(s);
                handles.push(open_read(&p, true)?);
            }
            handles.push(verify_file(root, item.relative(), &item.expected())?);
        }
        handles.push(verify_file(
            root,
            ".nestcraft-dependencies/manifest.json",
            &ArtifactEntry {
                relative_uri: ".nestcraft-dependencies/manifest.json".into(),
                sha256: hash(text),
                bytes: text.len() as u64,
            },
        )?);
        let guard = Self {
            installation,
            manifest: text.into(),
            handles,
            root: root.into(),
        };
        guard.recheck(lh, ph, gate)?;
        Ok(guard)
    }
    pub fn recheck(
        &self,
        lh: &dyn LiveHost,
        ph: &dyn PublicationHost,
        gate: &dyn RunGate,
    ) -> Result<()> {
        validate_shape(&self.installation)?;
        gate.check(&self.installation.binding, &self.installation)?;
        if self.handles.is_empty() {
            return Err("DEPENDENCY_HANDLES_MISSING".into());
        }
        let mut manifest = Vec::new();
        open_read(
            &self.root.join(".nestcraft-dependencies/manifest.json"),
            false,
        )?
        .take(4 * 1024 * 1024 + 1)
        .read_to_end(&mut manifest)
        .map_err(|e| e.to_string())?;
        if manifest != self.manifest
            || !same(
                &self.installation,
                &serde_json::from_slice::<Installation>(&manifest).map_err(|e| e.to_string())?,
            )?
        {
            return Err("DEPENDENCY_MANIFEST_CHANGED".into());
        }
        let mut validated_frozen: BTreeMap<&str, &FrozenPublishedInput> = BTreeMap::new();
        for f in &self.installation.files {
            match f {
                InstalledInput::Live { revision, .. } => {
                    lh.validate(&self.installation.binding, revision)?
                }
                InstalledInput::Published { frozen, entry, .. } => {
                    match validated_frozen.get(frozen.frozen_input_hash.as_str()) {
                        Some(&previous) => {
                            if !same(previous, frozen)? {
                                return Err("PUBLICATION_CORRUPT".into());
                            }
                        }
                        None => {
                            ph.validate_frozen(&self.installation.binding, frozen)?;
                            validated_frozen.insert(frozen.frozen_input_hash.as_str(), frozen);
                        }
                    }
                    if !frozen
                        .artifact_entries
                        .iter()
                        .any(|e| same(e, entry).unwrap_or(false))
                    {
                        return Err("PUBLICATION_ENTRY_CHANGED".into());
                    }
                }
            }
            verify_file(&self.root, f.relative(), &f.expected())?;
        }
        gate.check(&self.installation.binding, &self.installation)
    }
}

/// Called from the existing 250ms loop and after process exit. The worker keeps
/// the original receipt/fence/locks; neither failure path creates a new run.
pub trait ProcessTree {
    fn terminate(&mut self) -> Result<()>;
    fn active(&self) -> Result<u32>;
}
#[derive(Debug, PartialEq, Eq)]
pub enum InputFailure {
    Blocked(String),
    Unknown(String),
}
pub fn stop_invalid_input(tree: &mut dyn ProcessTree, reason: String) -> InputFailure {
    if tree.terminate().is_err() || !matches!(tree.active(), Ok(0)) {
        InputFailure::Unknown(reason)
    } else {
        InputFailure::Blocked(reason)
    }
}

#[cfg(test)]
#[path = "execution_published_inputs_tests.rs"]
mod tests;
