//! FEAT005: immutable safe product-source snapshots. No provider/history/requirements reader.
use super::reverse_contract::*;
use rusqlite::{params, Connection, OptionalExtension};
use serde::{Deserialize, Serialize};
use std::{
    collections::BTreeSet,
    io::Read,
    path::{Path, PathBuf},
};

const MAX_FILES: usize = 512;
const MAX_FILE_BYTES: usize = 128 * 1024;
const MAX_TOTAL_BYTES: usize = 4 * 1024 * 1024;
const MAX_OMISSIONS: usize = 4096;

fn error(code: &str) -> AnalysisError {
    AnalysisError::safe(code, AnalysisPhase::Read)
}
#[derive(Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct FrozenSourceFile {
    pub summary: SourceFileSummary,
    pub view_hash: String,
    pub language: String,
    pub byte_length: u64,
    pub redactions: Vec<SourceRedaction>,
    content: String,
}
#[derive(Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct FrozenSourceSnapshot {
    identity: SourceSnapshotIdentity,
    files: Vec<FrozenSourceFile>,
    omissions: Vec<SourceOmission>,
    pub partial: bool,
    // Internal storage proof only. Legacy snapshots retain their original manifest scope.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    root_scope_hash: Option<String>,
}
impl FrozenSourceSnapshot {
    pub fn files(&self) -> &[FrozenSourceFile] {
        &self.files
    }
    pub fn omissions(&self) -> &[SourceOmission] {
        &self.omissions
    }
    pub(super) fn excerpt(
        &self,
        file_id: &str,
        start: u32,
        end: u32,
    ) -> Result<String, AnalysisError> {
        let file = self
            .files
            .iter()
            .find(|f| f.summary.file_id == file_id)
            .ok_or_else(|| error("ANALYSIS_SOURCE_RANGE"))?;
        if start == 0 || end < start || end > file.summary.line_count {
            return Err(error("ANALYSIS_SOURCE_RANGE"));
        }
        Ok(file
            .content
            .split_inclusive('\n')
            .skip((start - 1) as usize)
            .take((end - start + 1) as usize)
            .collect())
    }
    pub(super) fn verify_live(&self, root: &Path) -> Result<(), AnalysisError> {
        let now = freeze(root, &self.identity.project_id)?;
        // Do not silently upgrade a legacy identity, or fabricate its historical root proof.
        if (self.root_scope_hash.is_some() && now.root_scope_hash != self.root_scope_hash)
            || identity(
                &self.identity.project_id,
                &now.files,
                &now.omissions,
                self.root_scope_hash.as_deref(),
            )? != self.identity
        {
            return Err(error("ANALYSIS_SCOPE_CHANGED"));
        }
        Ok(())
    }
    pub(super) fn verify_query_root(
        &self,
        root: &crate::commands::fs::guard::RootedPath,
    ) -> Result<(), AnalysisError> {
        let expected = root_scope_hash(root)?;
        if self
            .root_scope_hash
            .as_ref()
            .is_some_and(|bound| bound != &expected)
        {
            return Err(error("ANALYSIS_SCOPE_CHANGED"));
        }
        self.verify_live(&root.root)?;
        root.verify().map_err(|_| error("ANALYSIS_SCOPE_CHANGED"))
    }
    pub(super) fn validate_storage(&self) -> Result<(), AnalysisError> {
        if self.identity.policy_version != SOURCE_POLICY_VERSION
            || self.identity.normalizer_version != NORMALIZER_VERSION
            || self.files.len() > MAX_FILES
            || self.omissions.len() > MAX_OMISSIONS
        {
            return Err(error("ANALYSIS_SCOPE_CHANGED"));
        }
        let mut ids = BTreeSet::new();
        let mut total = 0usize;
        for file in &self.files {
            if !ids.insert(&file.summary.file_id)
                || !safe_relative(&file.summary.relative_path)
                || !valid_hash(&file.summary.source_hash)
                || bytes_hash(file.content.as_bytes()) != file.view_hash
                || file.summary.line_count != file.content.split_inclusive('\n').count() as u32
                || file.content.len() > MAX_FILE_BYTES
                || file.summary.redaction_count != file.redactions.len() as u32
            {
                return Err(error("ANALYSIS_SCOPE_CHANGED"));
            }
            total = total
                .checked_add(file.content.len())
                .ok_or_else(|| error("ANALYSIS_BUDGET_EXCEEDED"))?;
        }
        if total > MAX_TOTAL_BYTES
            || self
                .root_scope_hash
                .as_ref()
                .is_some_and(|h| !valid_hash(h))
            || identity(
                &self.identity.project_id,
                &self.files,
                &self.omissions,
                self.root_scope_hash.as_deref(),
            )? != self.identity
        {
            return Err(error("ANALYSIS_SCOPE_CHANGED"));
        }
        Ok(())
    }
}
impl FrozenSourceReader for FrozenSourceSnapshot {
    fn identity(&self) -> SourceSnapshotIdentity {
        self.identity.clone()
    }
    fn manifest_page(
        &self,
        cursor: Option<&str>,
        limit: u32,
    ) -> Result<ManifestPage, AnalysisError> {
        if limit == 0 || limit > 100 {
            return Err(error("ANALYSIS_SOURCE_RANGE"));
        }
        let offset = match cursor {
            None => 0,
            Some(value) => {
                let (bound, index) = value
                    .rsplit_once(':')
                    .ok_or_else(|| error("ANALYSIS_SOURCE_RANGE"))?;
                if bound != self.identity.manifest_hash {
                    return Err(error("ANALYSIS_SCOPE_CHANGED"));
                }
                let index: usize = index.parse().map_err(|_| error("ANALYSIS_SOURCE_RANGE"))?;
                if index == 0 || index >= self.files.len() {
                    return Err(error("ANALYSIS_SOURCE_RANGE"));
                }
                index
            }
        };
        let end = offset.saturating_add(limit as usize).min(self.files.len());
        Ok(ManifestPage {
            snapshot: self.identity.clone(),
            files: self.files[offset..end]
                .iter()
                .map(|f| f.summary.clone())
                .collect(),
            excluded_summary: if offset == 0 {
                self.omissions.clone()
            } else {
                vec![]
            },
            next_cursor: (end < self.files.len())
                .then(|| format!("{}:{end}", self.identity.manifest_hash)),
        })
    }
    fn source_lines(
        &self,
        file_id: &str,
        start_line: u32,
        end_line: u32,
    ) -> Result<SourceLines, AnalysisError> {
        let file = self
            .files
            .iter()
            .find(|f| f.summary.file_id == file_id)
            .ok_or_else(|| error("ANALYSIS_SOURCE_RANGE"))?;
        if start_line == 0
            || end_line < start_line
            || end_line > file.summary.line_count
            || end_line - start_line >= MAX_SOURCE_PAGE_LINES
        {
            return Err(error("ANALYSIS_SOURCE_RANGE"));
        }
        let mut content = String::new();
        let mut actual_end = start_line - 1;
        for (index, line) in file
            .content
            .split_inclusive('\n')
            .enumerate()
            .skip((start_line - 1) as usize)
            .take((end_line - start_line + 1) as usize)
        {
            if content.len().saturating_add(line.len()) > MAX_SOURCE_PAGE_BYTES {
                if content.is_empty() {
                    return Err(error("ANALYSIS_SOURCE_RANGE"));
                }
                break;
            }
            content.push_str(line);
            actual_end = index as u32 + 1;
        }
        if content.is_empty() || actual_end < start_line {
            return Err(error("ANALYSIS_SOURCE_RANGE"));
        }
        Ok(SourceLines {
            snapshot: self.identity.clone(),
            file_id: file_id.into(),
            source_hash: file.summary.source_hash.clone(),
            start_line,
            end_line: actual_end,
            excerpt_hash: bytes_hash(content.as_bytes()),
            content,
            redactions: file
                .redactions
                .iter()
                .filter(|r| r.end_line >= start_line && r.start_line <= actual_end)
                .cloned()
                .collect(),
            next_start_line: (actual_end < file.summary.line_count).then_some(actual_end + 1),
        })
    }
}

fn safe_relative(path: &str) -> bool {
    !path.is_empty()
        && path.len() <= 4096
        && !path.contains(['\\', ':', '\0'])
        && !path.chars().any(char::is_control)
        && path
            .split('/')
            .all(|p| !p.is_empty() && p != "." && p != ".." && !p.ends_with(['.', ' ']))
}
fn identity(
    project: &str,
    files: &[FrozenSourceFile],
    omissions: &[SourceOmission],
    root_scope: Option<&str>,
) -> Result<SourceSnapshotIdentity, AnalysisError> {
    let mut manifest = serde_json::json!({"policyVersion":SOURCE_POLICY_VERSION,"normalizerVersion":NORMALIZER_VERSION,
        "files":files.iter().map(|f| serde_json::json!({"file":f.summary,"viewHash":f.view_hash,"language":f.language,"byteLength":f.byte_length,"redactions":f.redactions})).collect::<Vec<_>>(),"omitted":omissions});
    if let Some(scope) = root_scope {
        manifest["rootScopeHash"] = serde_json::Value::String(scope.into());
    }
    let manifest_hash = domain_hash("nestcraft/reverse-source-manifest/v1", &manifest)?;
    let source_view_hash = domain_hash(
        "nestcraft/reverse-source-view/v1",
        &files
            .iter()
            .map(|f| (&f.summary.file_id, &f.view_hash))
            .collect::<Vec<_>>(),
    )?;
    let snapshot_id = domain_hash(
        "nestcraft/reverse-source-snapshot/v1",
        &serde_json::json!({"projectId":project,"manifestHash":manifest_hash}),
    )?;
    Ok(SourceSnapshotIdentity {
        project_id: project.into(),
        snapshot_id,
        manifest_hash,
        policy_version: SOURCE_POLICY_VERSION.into(),
        normalizer_version: NORMALIZER_VERSION.into(),
        source_view_hash,
    })
}
fn root_scope_hash(root: &crate::commands::fs::guard::RootedPath) -> Result<String, AnalysisError> {
    domain_hash(
        "nestcraft/reverse-source-root/v1",
        &serde_json::json!({
            "root":root.root.to_str().ok_or_else(|| error("ANALYSIS_SCOPE_CHANGED"))?,
            "entity":root.root_id,
        }),
    )
}
fn hardlinks(file: &std::fs::File) -> Result<(), AnalysisError> {
    #[cfg(windows)]
    {
        use std::os::windows::io::AsRawHandle;
        #[repr(C)]
        struct Info {
            attributes: u32,
            created: [u32; 2],
            accessed: [u32; 2],
            written: [u32; 2],
            volume: u32,
            size_hi: u32,
            size_lo: u32,
            links: u32,
            index_hi: u32,
            index_lo: u32,
        }
        #[link(name = "kernel32")]
        extern "system" {
            fn GetFileInformationByHandle(handle: *mut std::ffi::c_void, info: *mut Info) -> i32;
        }
        let mut info: Info = unsafe { std::mem::zeroed() };
        if unsafe { GetFileInformationByHandle(file.as_raw_handle(), &mut info) } == 0
            || info.links != 1
        {
            return Err(error("ANALYSIS_SCOPE_CHANGED"));
        }
    }
    #[cfg(unix)]
    {
        use std::os::unix::fs::MetadataExt;
        if file
            .metadata()
            .map_err(|_| error("ANALYSIS_SCOPE_CHANGED"))?
            .nlink()
            != 1
        {
            return Err(error("ANALYSIS_SCOPE_CHANGED"));
        }
    }
    Ok(())
}
fn read_pinned(root: &Path, relative: &str) -> Result<Vec<u8>, AnalysisError> {
    if !safe_relative(relative) {
        return Err(error("ANALYSIS_SCOPE_CHANGED"));
    }
    let guard = crate::commands::fs::guard::RootedPath::new(
        root.to_str()
            .ok_or_else(|| error("ANALYSIS_SCOPE_CHANGED"))?,
        relative,
        false,
    )
    .map_err(|_| error("ANALYSIS_SCOPE_CHANGED"))?;
    let mut file = guard.read().map_err(|_| error("ANALYSIS_SCOPE_CHANGED"))?;
    hardlinks(&file)?;
    let before = file
        .metadata()
        .map_err(|_| error("ANALYSIS_SCOPE_CHANGED"))?;
    if before.len() > MAX_FILE_BYTES as u64 {
        return Err(error("ANALYSIS_BUDGET_EXCEEDED"));
    }
    let mut bytes = Vec::new();
    file.by_ref()
        .take(MAX_FILE_BYTES as u64 + 1)
        .read_to_end(&mut bytes)
        .map_err(|_| error("ANALYSIS_SCOPE_CHANGED"))?;
    let after = file
        .metadata()
        .map_err(|_| error("ANALYSIS_SCOPE_CHANGED"))?;
    guard
        .verify()
        .map_err(|_| error("ANALYSIS_SCOPE_CHANGED"))?;
    if bytes.len() > MAX_FILE_BYTES
        || before.len() != after.len()
        || before.modified().ok() != after.modified().ok()
        || bytes.len() as u64 != after.len()
    {
        return Err(error("ANALYSIS_SCOPE_CHANGED"));
    }
    Ok(bytes)
}
fn mask_range(bytes: &mut [u8], start: usize, end: usize) {
    for value in &mut bytes[start..end] {
        if *value != b'\n' && *value != b'\r' {
            *value = b' ';
        }
    }
}
/// Conservative sensitive/auxiliary literal screening; behavior literals remain data.
/// It never claims complete secret detection or intent recovery.
fn safe_view(text: &str, language: &str) -> (String, Vec<SourceRedaction>) {
    let text = text.replace("\r\n", "\n").replace('\r', "\n");
    let input = text.as_bytes();
    let mut output = input.to_vec();
    let mut redactions = Vec::new();
    let sensitive = regex::Regex::new(r"(?i)(?:api[_-]?key|password|passwd|secret|private[_-]?key|access[_-]?token|refresh[_-]?token|authorization)\s*[:=]").unwrap();
    let payload = regex::Regex::new(r"(?i)(?:sk-[A-Za-z0-9_-]{12,}|ghp_[A-Za-z0-9]{12,}|github_pat_|AKIA[A-Z0-9]{12,}|-----BEGIN [A-Z ]*PRIVATE KEY|Bearer\s+[A-Za-z0-9._-]{8,}|AC-STORY-\d|EPIC-\d{3}|<\s*/?\s*(?:system|assistant|user)\b)").unwrap();
    let mut offset = 0;
    for line in text.split_inclusive('\n') {
        if sensitive.is_match(line) || payload.is_match(line) {
            mask_range(&mut output, offset, offset + line.len());
            let number = text[..offset].bytes().filter(|b| *b == b'\n').count() as u32 + 1;
            redactions.push(SourceRedaction {
                start_line: number,
                end_line: number,
                reason: "sensitive_or_auxiliary_payload_line".into(),
            });
        }
        offset += line.len();
    }
    // Long literals and embedded test/prompt documents are not source-only evidence.
    // Match complete literal boundaries, preserving source line positions when blanking.
    let mut i = 0;
    while i < input.len() {
        let start = i;
        let mut raw_hashes = None;
        if language == "rust"
            && (input[i] == b'r' || (input[i] == b'b' && input.get(i + 1) == Some(&b'r')))
        {
            let r = if input[i] == b'b' { i + 1 } else { i };
            let mut q = r + 1;
            while input.get(q) == Some(&b'#') {
                q += 1;
            }
            if input.get(q) == Some(&b'"') {
                raw_hashes = Some(q - r - 1);
                i = q;
            }
        }
        let quote = input[i];
        let rust_char = language != "rust"
            || quote != b'\''
            || input
                .get(i + 1..(i + 8).min(input.len()))
                .map(|b| b.contains(&b'\''))
                .unwrap_or(false);
        if ![b'"', b'\'', b'`'].contains(&quote) || !rust_char {
            i += 1;
            continue;
        }
        let triple = language == "python"
            && input.get(i + 1) == Some(&quote)
            && input.get(i + 2) == Some(&quote);
        i += if triple { 3 } else { 1 };
        while i < input.len() {
            if raw_hashes.is_none() && input[i] == b'\\' {
                i = (i + 2).min(input.len());
                continue;
            }
            if input[i] == quote {
                if let Some(hashes) = raw_hashes {
                    if input
                        .get(i + 1..i + 1 + hashes)
                        .map(|v| v.iter().all(|b| *b == b'#'))
                        .unwrap_or(false)
                    {
                        i += 1 + hashes;
                        break;
                    }
                } else if !triple
                    || (input.get(i + 1) == Some(&quote) && input.get(i + 2) == Some(&quote))
                {
                    i += if triple { 3 } else { 1 };
                    break;
                }
            }
            i += 1;
        }
        let literal = &text[start..i];
        if literal.len() > 512
            || payload.is_match(literal)
            || literal.lines().any(|l| l.trim_start().starts_with("# "))
        {
            mask_range(&mut output, start, i);
            redactions.push(SourceRedaction {
                start_line: text[..start].bytes().filter(|b| *b == b'\n').count() as u32 + 1,
                end_line: text[..i].bytes().filter(|b| *b == b'\n').count() as u32 + 1,
                reason: "auxiliary_or_oversized_literal".into(),
            });
        }
    }
    let mut view = String::from_utf8(output).expect("whole UTF8 ranges blanked");
    if language == "rust" {
        let before = view.clone();
        super::reverse::mask_rust_test_items(&mut view);
        for (index, (a, b)) in before
            .split_inclusive('\n')
            .zip(view.split_inclusive('\n'))
            .enumerate()
        {
            if a != b {
                redactions.push(SourceRedaction {
                    start_line: index as u32 + 1,
                    end_line: index as u32 + 1,
                    reason: "embedded_test_item".into(),
                });
            }
        }
    }
    redactions.sort_by_key(|r| (r.start_line, r.end_line, r.reason.clone()));
    redactions.dedup();
    (view, redactions)
}

pub(super) fn freeze(root: &Path, project_id: &str) -> Result<FrozenSourceSnapshot, AnalysisError> {
    if project_id.is_empty() {
        return Err(error("ANALYSIS_TARGET_INVALID"));
    }
    let meta = std::fs::symlink_metadata(root).map_err(|_| error("ANALYSIS_SCOPE_CHANGED"))?;
    if crate::commands::fs::guard::reparse(&meta) || !meta.is_dir() {
        return Err(error("ANALYSIS_SCOPE_CHANGED"));
    }
    let root = root
        .canonicalize()
        .map_err(|_| error("ANALYSIS_SCOPE_CHANGED"))?;
    let root_guard = crate::commands::fs::guard::RootedPath::new(
        root.to_str()
            .ok_or_else(|| error("ANALYSIS_SCOPE_CHANGED"))?,
        "",
        false,
    )
    .map_err(|_| error("ANALYSIS_SCOPE_CHANGED"))?;
    let mut files = Vec::new();
    let mut omissions = Vec::new();
    let mut total = 0;
    let walker = walkdir::WalkDir::new(&root)
        .follow_links(false)
        .sort_by_file_name()
        .max_depth(40)
        .into_iter()
        .filter_entry(|entry| {
            entry.depth() == 0
                || !entry.file_type().is_dir()
                || !super::reverse::forbidden_component(&entry.file_name().to_string_lossy(), true)
        });
    for entry in walker {
        let entry = entry.map_err(|_| error("ANALYSIS_SCOPE_CHANGED"))?;
        if entry.depth() == 0 {
            continue;
        }
        let relative = entry
            .path()
            .strip_prefix(&root)
            .map_err(|_| error("ANALYSIS_SCOPE_CHANGED"))?
            .to_string_lossy()
            .replace('\\', "/");
        if omissions.len() >= MAX_OMISSIONS {
            return Err(error("ANALYSIS_BUDGET_EXCEEDED"));
        }
        let metadata =
            std::fs::symlink_metadata(entry.path()).map_err(|_| error("ANALYSIS_SCOPE_CHANGED"))?;
        if crate::commands::fs::guard::reparse(&metadata) {
            omissions.push(SourceOmission {
                path: relative,
                reason: "link_or_reparse_point".into(),
            });
            continue;
        }
        if entry.depth() == 40 && metadata.is_dir() {
            omissions.push(SourceOmission {
                path: relative,
                reason: "depth_limit".into(),
            });
            continue;
        }
        if !metadata.is_file() {
            continue;
        }
        let name = entry.file_name().to_string_lossy();
        if !safe_relative(&relative)
            || super::reverse::forbidden_component(&name, false)
            || super::reverse::filename_excluded(&name)
        {
            omissions.push(SourceOmission {
                path: relative,
                reason: "non_product_or_sensitive_name".into(),
            });
            continue;
        }
        let Some(language) = super::reverse::language(entry.path()) else {
            continue;
        };
        if metadata.len() > MAX_FILE_BYTES as u64
            || files.len() >= MAX_FILES
            || total + metadata.len() as usize > MAX_TOTAL_BYTES
        {
            omissions.push(SourceOmission {
                path: relative,
                reason: "snapshot_budget_exceeded".into(),
            });
            continue;
        }
        let bytes = read_pinned(&root, &relative)?;
        let text = match std::str::from_utf8(&bytes) {
            Ok(text) if !bytes.contains(&0) => text,
            _ => {
                omissions.push(SourceOmission {
                    path: relative,
                    reason: "not_utf8_product_source".into(),
                });
                continue;
            }
        };
        let mut code = super::reverse::mask_non_code(text, language);
        if language == "rust" {
            super::reverse::mask_rust_test_items(&mut code);
        }
        if super::reverse::has_test_driver(text, &code, language)
            || !super::reverse::has_product_tokens(&code, language)
        {
            omissions.push(SourceOmission {
                path: relative,
                reason: "test_or_no_product_declaration".into(),
            });
            continue;
        }
        let (content, redactions) = safe_view(text, language);
        total += bytes.len();
        let source_hash = bytes_hash(&bytes);
        let file_id = domain_hash(
            "nestcraft/reverse-source-file/v1",
            &serde_json::json!({"path":relative,"hash":source_hash}),
        )?;
        files.push(FrozenSourceFile {
            summary: SourceFileSummary {
                file_id,
                relative_path: relative,
                source_hash,
                line_count: content.split_inclusive('\n').count() as u32,
                redaction_count: redactions.len() as u32,
            },
            view_hash: bytes_hash(content.as_bytes()),
            language: language.into(),
            byte_length: bytes.len() as u64,
            redactions,
            content,
        });
    }
    files.sort_by(|a, b| a.summary.relative_path.cmp(&b.summary.relative_path));
    omissions.sort_by(|a, b| (&a.path, &a.reason).cmp(&(&b.path, &b.reason)));
    root_guard
        .verify()
        .map_err(|_| error("ANALYSIS_SCOPE_CHANGED"))?;
    if files.is_empty() {
        return Err(error("ANALYSIS_SOURCE_RANGE"));
    }
    let root_scope_hash = Some(root_scope_hash(&root_guard)?);
    let identity = identity(project_id, &files, &omissions, root_scope_hash.as_deref())?;
    // Redaction/incomplete semantics is always explicit; even unredacted source cannot prove all hidden behavior.
    let snapshot = FrozenSourceSnapshot {
        identity,
        files,
        omissions,
        partial: true,
        root_scope_hash,
    };
    snapshot.validate_storage()?;
    Ok(snapshot)
}

pub(super) fn ensure_schema(conn: &Connection) -> Result<(), AnalysisError> {
    conn.execute_batch("CREATE TABLE IF NOT EXISTS reverse_source_snapshot (
        id TEXT PRIMARY KEY,projectId TEXT NOT NULL,manifestHash TEXT NOT NULL,policyVersion TEXT NOT NULL,normalizerVersion TEXT NOT NULL,
        snapshotJson TEXT NOT NULL,createdAt INTEGER NOT NULL,expiresAt INTEGER,
        UNIQUE(projectId,manifestHash,policyVersion,normalizerVersion));
        CREATE INDEX IF NOT EXISTS idx_reverse_source_project ON reverse_source_snapshot(projectId,createdAt DESC);")
        .map_err(|_| error("ANALYSIS_UNKNOWN"))
}
pub(super) fn freeze_project(
    conn: &Connection,
    project_id: &str,
) -> Result<FrozenSourceSnapshot, AnalysisError> {
    // Called only after trusted host consent or the already-authorized source-read boundary.
    let root: PathBuf = super::reverse::project_root(conn, project_id)
        .map_err(|_| error("ANALYSIS_TARGET_INVALID"))?;
    let snapshot = freeze(&root, project_id)?;
    ensure_schema(conn)?;
    let json = serde_json::to_string(&snapshot).map_err(|_| error("ANALYSIS_OUTPUT_CONTRACT"))?;
    conn.execute("INSERT OR IGNORE INTO reverse_source_snapshot(id,projectId,manifestHash,policyVersion,normalizerVersion,snapshotJson,createdAt) VALUES(?1,?2,?3,?4,?5,?6,?7)",
        params![snapshot.identity.snapshot_id,project_id,snapshot.identity.manifest_hash,SOURCE_POLICY_VERSION,NORMALIZER_VERSION,json,crate::models::now_ms()]).map_err(|_| error("ANALYSIS_UNKNOWN"))?;
    read_snapshot(conn, project_id, &snapshot.identity.snapshot_id)
}
pub(super) fn read_snapshot(
    conn: &Connection,
    project_id: &str,
    snapshot_id: &str,
) -> Result<FrozenSourceSnapshot, AnalysisError> {
    ensure_schema(conn)?;
    read_snapshot_existing(conn, project_id, snapshot_id)
}
/// Query paths never create or repair storage, even when the database is incomplete.
pub(super) fn read_snapshot_existing(
    conn: &Connection,
    project_id: &str,
    snapshot_id: &str,
) -> Result<FrozenSourceSnapshot, AnalysisError> {
    let json: Option<String> = conn
        .query_row(
            "SELECT snapshotJson FROM reverse_source_snapshot WHERE id=?1 AND projectId=?2",
            params![snapshot_id, project_id],
            |r| r.get(0),
        )
        .optional()
        .map_err(|_| error("ANALYSIS_UNKNOWN"))?;
    let json = json.ok_or_else(|| error("ANALYSIS_SCOPE_CHANGED"))?;
    if json.len() > 8 * MAX_TOTAL_BYTES {
        return Err(error("ANALYSIS_BUDGET_EXCEEDED"));
    }
    let snapshot: FrozenSourceSnapshot =
        serde_json::from_str(&json).map_err(|_| error("ANALYSIS_SCOPE_CHANGED"))?;
    if snapshot.identity.project_id != project_id || snapshot.identity.snapshot_id != snapshot_id {
        return Err(error("ANALYSIS_SCOPE_CHANGED"));
    }
    snapshot.validate_storage()?;
    Ok(snapshot)
}
