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
const MAX_LIVE_FILE_BYTES: usize = 32 * 1024 * 1024;

fn source_limits(policy: &str) -> Result<(usize, usize), AnalysisError> {
    match policy {
        SOURCE_POLICY_VERSION => Ok((MAX_FILE_BYTES, MAX_TOTAL_BYTES)),
        LIVE_SOURCE_POLICY_VERSION => Ok((MAX_LIVE_FILE_BYTES, 0)),
        _ => Err(error("ANALYSIS_SCOPE_CHANGED")),
    }
}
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
    pub(super) content: String,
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
    #[serde(skip)]
    live_root: Option<PathBuf>,
    #[serde(skip)]
    live_cache: std::sync::Arc<std::sync::Mutex<Option<FrozenSourceFile>>>,
}
impl FrozenSourceSnapshot {
    pub(super) fn is_live(&self) -> bool {
        self.identity.policy_version == LIVE_SOURCE_POLICY_VERSION
    }
    pub(super) fn file_view(
        &self,
        file_id: &str,
    ) -> Result<std::borrow::Cow<'_, FrozenSourceFile>, AnalysisError> {
        let file = self
            .files
            .iter()
            .find(|f| f.summary.file_id == file_id)
            .ok_or_else(|| error("ANALYSIS_SOURCE_RANGE"))?;
        if !self.is_live() {
            return Ok(std::borrow::Cow::Borrowed(file));
        }
        let root = self
            .live_root
            .as_deref()
            .ok_or_else(|| error("ANALYSIS_SCOPE_CHANGED"))?;
        self.verify_live(root)?;
        let bytes = read_pinned(root, &file.summary.relative_path, MAX_LIVE_FILE_BYTES)?;
        let source_hash = bytes_hash(&bytes);
        if let Some(cached) = self
            .live_cache
            .lock()
            .map_err(|_| error("ANALYSIS_UNKNOWN"))?
            .as_ref()
            .filter(|cached| {
                cached.summary.file_id == file_id && cached.summary.source_hash == source_hash
            })
            .cloned()
        {
            self.verify_live(root)?;
            return Ok(std::borrow::Cow::Owned(cached));
        }
        let view = product_view(
            &bytes,
            &file.summary.relative_path,
            &file.language,
            Some(file_id),
        )
        .map_err(|reason| error(reason))?;
        self.verify_live(root)?;
        *self
            .live_cache
            .lock()
            .map_err(|_| error("ANALYSIS_UNKNOWN"))? = Some(view.clone());
        Ok(std::borrow::Cow::Owned(view))
    }
    pub(super) fn verify_proposal_sources(
        &self,
        root: &Path,
        proposal: &SemanticProposal,
    ) -> Result<(), AnalysisError> {
        self.verify_live(root)?;
        if self.is_live() {
            let mut hashes = std::collections::BTreeMap::new();
            for e in proposal.claims.iter().flat_map(|c| &c.evidence) {
                if let Some(old) = hashes.insert(e.file_id.as_str(), e.source_hash.as_str()) {
                    if old != e.source_hash {
                        return Err(error("ANALYSIS_SCOPE_CHANGED"));
                    }
                }
            }
            for (id, hash) in hashes {
                if self.file_view(id)?.summary.source_hash != hash {
                    return Err(error("ANALYSIS_SCOPE_CHANGED"));
                }
            }
        }
        Ok(())
    }
    pub(super) fn review_page(
        &self,
        file: &FrozenSourceFile,
        start: u32,
        end: u32,
    ) -> Result<SourceLines, AnalysisError> {
        if start == 0 || end < start || end - start >= MAX_SOURCE_PAGE_LINES {
            return Err(error("ANALYSIS_SOURCE_RANGE"));
        }
        source_page(&self.identity, file, start, end, MAX_SOURCE_PAGE_BYTES).map_err(|e| {
            if e.code == "ANALYSIS_SOURCE_LINE_TOO_LARGE" {
                error("ANALYSIS_SOURCE_RANGE")
            } else {
                e
            }
        })
    }
    pub fn files(&self) -> &[FrozenSourceFile] {
        &self.files
    }
    pub fn omissions(&self) -> &[SourceOmission] {
        &self.omissions
    }
    pub(super) fn verify_live(&self, root: &Path) -> Result<(), AnalysisError> {
        if self.is_live() {
            let bound = rooted(root)?;
            if self.root_scope_hash.as_deref() != Some(root_scope_hash(&bound)?.as_str()) {
                return Err(error("ANALYSIS_SCOPE_CHANGED"));
            }
            return bound.verify().map_err(|_| error("ANALYSIS_SCOPE_CHANGED"));
        }
        let now = freeze_with_policy(
            root,
            &self.identity.project_id,
            &self.identity.policy_version,
        )?;
        // Do not silently upgrade a legacy identity, or fabricate its historical root proof.
        if (self.root_scope_hash.is_some() && now.root_scope_hash != self.root_scope_hash)
            || identity(
                &self.identity.project_id,
                &self.identity.policy_version,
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
        let (max_file, max_total) = source_limits(&self.identity.policy_version)?;
        if self.identity.normalizer_version != NORMALIZER_VERSION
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
                || (self.is_live()
                    && (!file.content.is_empty()
                        || file.byte_length != 0
                        || file.summary.line_count != 0
                        || !file.redactions.is_empty()
                        || file.summary.source_hash != file.view_hash))
                || file.content.len() > max_file
                || file.summary.redaction_count != file.redactions.len() as u32
            {
                return Err(error("ANALYSIS_SCOPE_CHANGED"));
            }
            total = total
                .checked_add(file.content.len())
                .ok_or_else(|| error("ANALYSIS_BUDGET_EXCEEDED"))?;
        }
        if total > max_total
            || self
                .root_scope_hash
                .as_ref()
                .is_some_and(|h| !valid_hash(h))
            || identity(
                &self.identity.project_id,
                &self.identity.policy_version,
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
    fn validate_candidate(&self, proposal: &SemanticProposal) -> Result<(), AnalysisError> {
        super::reverse_semantic::validate(proposal, self).map(|_| ())
    }
    fn suggested_ranges(&self, file: &SourceFileSummary) -> Result<Vec<(u32, u32)>, AnalysisError> {
        use std::sync::LazyLock;
        static MATCHER: LazyLock<regex::Regex> = LazyLock::new(|| {
            regex::Regex::new(r"^\s*(?:#\[tauri::command\]|pub(?:\([^)]*\))?\s+(?:async\s+)?fn\s|export\s+(?:async\s+)?(?:function|const|class)\s|CREATE TABLE)").unwrap()
        });
        let view = self.file_view(&file.file_id)?;
        let mut ranges = vec![(1, 12.min(view.summary.line_count))];
        let candidates: Vec<_> = view
            .content
            .lines()
            .enumerate()
            .filter(|(_, line)| MATCHER.is_match(line))
            .collect();
        let stride = (candidates.len() / 3).max(1);
        for (index, _) in candidates.into_iter().step_by(stride).take(3) {
            let start = (index as u32 + 1).saturating_sub(2).max(1);
            let end = (start + 14).min(view.summary.line_count);
            if ranges.iter().all(|&(low, high)| end < low || start > high) {
                ranges.push((start, end));
            }
        }
        ranges.retain(|(start, end)| end >= start);
        Ok(ranges)
    }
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
    fn file_for_path(&self, path: &str) -> Option<SourceFileSummary> {
        self.files
            .iter()
            .find(|file| file.summary.relative_path == path)
            .map(|file| file.summary.clone())
    }
    fn read_analysis_page(
        &self,
        summary: &SourceFileSummary,
        start: u32,
        end: u32,
        max_bytes: usize,
    ) -> Result<(SourceFileSummary, Option<SourceLines>), AnalysisError> {
        let file = self.file_view(&summary.file_id)?;
        let page = if start > file.summary.line_count {
            None
        } else {
            Some(source_page(
                &self.identity,
                &file,
                start,
                end.min(file.summary.line_count),
                max_bytes,
            )?)
        };
        Ok((file.summary.clone(), page))
    }
    fn analysis_source_lines(
        &self,
        file_id: &str,
        start_line: u32,
        end_line: u32,
        max_bytes: usize,
    ) -> Result<SourceLines, AnalysisError> {
        let file = self.file_view(file_id)?;
        source_page(&self.identity, &file, start_line, end_line, max_bytes)
    }
}

fn source_page(
    identity: &SourceSnapshotIdentity,
    file: &FrozenSourceFile,
    start_line: u32,
    end_line: u32,
    max_bytes: usize,
) -> Result<SourceLines, AnalysisError> {
    if start_line == 0 || end_line < start_line || end_line > file.summary.line_count {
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
        if content.len().saturating_add(line.len()) > max_bytes.min(MAX_SOURCE_PAGE_BYTES) {
            if content.is_empty() {
                return Err(error("ANALYSIS_SOURCE_LINE_TOO_LARGE"));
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
        snapshot: identity.clone(),
        file_id: file.summary.file_id.clone(),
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
    policy: &str,
    files: &[FrozenSourceFile],
    omissions: &[SourceOmission],
    root_scope: Option<&str>,
) -> Result<SourceSnapshotIdentity, AnalysisError> {
    let mut manifest = serde_json::json!({"policyVersion":policy,"normalizerVersion":NORMALIZER_VERSION,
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
        policy_version: policy.into(),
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
fn read_pinned(root: &Path, relative: &str, max_file: usize) -> Result<Vec<u8>, AnalysisError> {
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
    if before.len() > max_file as u64 {
        return Err(error("ANALYSIS_BUDGET_EXCEEDED"));
    }
    let mut bytes = Vec::new();
    file.by_ref()
        .take(max_file as u64 + 1)
        .read_to_end(&mut bytes)
        .map_err(|_| error("ANALYSIS_SCOPE_CHANGED"))?;
    let after = file
        .metadata()
        .map_err(|_| error("ANALYSIS_SCOPE_CHANGED"))?;
    guard
        .verify()
        .map_err(|_| error("ANALYSIS_SCOPE_CHANGED"))?;
    if bytes.len() > max_file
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
    use std::sync::LazyLock;
    static SENSITIVE: LazyLock<regex::Regex> = LazyLock::new(|| {
        regex::Regex::new(r"(?i)(?:api[_-]?key|password|passwd|secret|private[_-]?key|access[_-]?token|refresh[_-]?token|authorization)\s*[:=]").unwrap()
    });
    static PAYLOAD: LazyLock<regex::Regex> = LazyLock::new(|| {
        regex::Regex::new(r"(?i)(?:sk-[A-Za-z0-9_-]{12,}|ghp_[A-Za-z0-9]{12,}|github_pat_|AKIA[A-Z0-9]{12,}|-----BEGIN [A-Z ]*PRIVATE KEY|Bearer\s+[A-Za-z0-9._-]{8,}|AC-STORY-\d|EPIC-\d{3}|<\s*/?\s*(?:system|assistant|user)\b)").unwrap()
    });
    let text = text.replace("\r\n", "\n").replace('\r', "\n");
    let input = text.as_bytes();
    let mut output = input.to_vec();
    let mut redactions = Vec::new();
    let mut offset = 0;
    for (index, line) in text.split_inclusive('\n').enumerate() {
        if SENSITIVE.is_match(line) || PAYLOAD.is_match(line) {
            mask_range(&mut output, offset, offset + line.len());
            let number = index as u32 + 1;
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
            || PAYLOAD.is_match(literal)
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

fn product_view(
    bytes: &[u8],
    relative: &str,
    language: &str,
    live_id: Option<&str>,
) -> Result<FrozenSourceFile, &'static str> {
    let text = std::str::from_utf8(bytes)
        .ok()
        .filter(|_| !bytes.contains(&0))
        .ok_or("not_utf8_product_source")?;
    let mut code = super::reverse::mask_non_code(text, language);
    if language == "rust" {
        super::reverse::mask_rust_test_items(&mut code);
    }
    if !(live_id.is_some() && text.is_empty())
        && (super::reverse::has_test_driver(text, &code, language)
            || !super::reverse::has_product_tokens(&code, language))
    {
        return Err("test_or_no_product_declaration");
    }
    drop(code);
    let (content, redactions) = safe_view(text, language);
    let source_hash = bytes_hash(bytes);
    let file_id = match live_id {
        Some(id) => id.to_owned(),
        None => domain_hash(
            "nestcraft/reverse-source-file/v1",
            &serde_json::json!({"path":relative,"hash":source_hash}),
        )
        .map_err(|_| "ANALYSIS_OUTPUT_CONTRACT")?,
    };
    Ok(FrozenSourceFile {
        summary: SourceFileSummary {
            file_id,
            relative_path: relative.into(),
            source_hash,
            line_count: content.split_inclusive('\n').count() as u32,
            redaction_count: redactions.len() as u32,
        },
        view_hash: bytes_hash(content.as_bytes()),
        language: language.into(),
        byte_length: bytes.len() as u64,
        redactions,
        content,
    })
}

pub(super) fn freeze(root: &Path, project_id: &str) -> Result<FrozenSourceSnapshot, AnalysisError> {
    freeze_with_policy(root, project_id, SOURCE_POLICY_VERSION)
}

fn rooted(root: &Path) -> Result<crate::commands::fs::guard::RootedPath, AnalysisError> {
    let meta = std::fs::symlink_metadata(root).map_err(|_| error("ANALYSIS_SCOPE_CHANGED"))?;
    if crate::commands::fs::guard::reparse(&meta) || !meta.is_dir() {
        return Err(error("ANALYSIS_SCOPE_CHANGED"));
    }
    let root = root
        .canonicalize()
        .map_err(|_| error("ANALYSIS_SCOPE_CHANGED"))?;
    crate::commands::fs::guard::RootedPath::new(
        root.to_str()
            .ok_or_else(|| error("ANALYSIS_SCOPE_CHANGED"))?,
        "",
        false,
    )
    .map_err(|_| error("ANALYSIS_SCOPE_CHANGED"))
}

fn freeze_with_policy(
    root: &Path,
    project_id: &str,
    policy: &str,
) -> Result<FrozenSourceSnapshot, AnalysisError> {
    let (max_file, max_total) = source_limits(policy)?;
    if project_id.is_empty() {
        return Err(error("ANALYSIS_TARGET_INVALID"));
    }
    let root_guard = rooted(root)?;
    let root = &root_guard.root;
    let live = policy == LIVE_SOURCE_POLICY_VERSION;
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
        if metadata.len() > max_file as u64
            || files.len() >= MAX_FILES
            || (!live && total + metadata.len() as usize > max_total)
        {
            omissions.push(SourceOmission {
                path: relative,
                reason: "snapshot_budget_exceeded".into(),
            });
            continue;
        }
        if live {
            // A scope contains paths only. Never open a file while listing it.
            let empty = bytes_hash(b"");
            let file_id = domain_hash("nestcraft/reverse-source-live-path/v1", &relative)?;
            files.push(FrozenSourceFile {
                summary: SourceFileSummary {
                    file_id,
                    relative_path: relative,
                    source_hash: empty.clone(),
                    line_count: 0,
                    redaction_count: 0,
                },
                view_hash: empty,
                language: language.into(),
                byte_length: 0,
                redactions: vec![],
                content: String::new(),
            });
            continue;
        }
        let bytes = read_pinned(root, &relative, max_file)?;
        match product_view(&bytes, &relative, language, None) {
            Ok(file) => {
                total += bytes.len();
                files.push(file);
            }
            Err(reason) => omissions.push(SourceOmission {
                path: relative,
                reason: reason.into(),
            }),
        }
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
    let identity = identity(
        project_id,
        policy,
        &files,
        &omissions,
        root_scope_hash.as_deref(),
    )?;
    // Redaction/incomplete semantics is always explicit; even unredacted source cannot prove all hidden behavior.
    let snapshot = FrozenSourceSnapshot {
        identity,
        files,
        omissions,
        partial: true,
        root_scope_hash,
        live_root: live.then(|| root.to_path_buf()),
        live_cache: Default::default(),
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
    store_scope(conn, project_id, SOURCE_POLICY_VERSION)
}
pub(super) fn preview_live_project(
    conn: &Connection,
    project_id: &str,
) -> Result<FrozenSourceSnapshot, AnalysisError> {
    let root = super::reverse::project_root(conn, project_id)
        .map_err(|_| error("ANALYSIS_TARGET_INVALID"))?;
    freeze_with_policy(&root, project_id, LIVE_SOURCE_POLICY_VERSION)
}
fn store_scope(
    conn: &Connection,
    project_id: &str,
    policy: &str,
) -> Result<FrozenSourceSnapshot, AnalysisError> {
    // Called only after trusted host consent or the already-authorized source-read boundary.
    let root: PathBuf = super::reverse::project_root(conn, project_id)
        .map_err(|_| error("ANALYSIS_TARGET_INVALID"))?;
    let snapshot = freeze_with_policy(&root, project_id, policy)?;
    store_snapshot(conn, snapshot)
}
pub(super) fn store_snapshot(
    conn: &Connection,
    snapshot: FrozenSourceSnapshot,
) -> Result<FrozenSourceSnapshot, AnalysisError> {
    let project_id = &snapshot.identity.project_id;
    ensure_schema(conn)?;
    let json = serde_json::to_string(&snapshot).map_err(|_| error("ANALYSIS_OUTPUT_CONTRACT"))?;
    conn.execute("INSERT OR IGNORE INTO reverse_source_snapshot(id,projectId,manifestHash,policyVersion,normalizerVersion,snapshotJson,createdAt) VALUES(?1,?2,?3,?4,?5,?6,?7)",
        params![snapshot.identity.snapshot_id,project_id,snapshot.identity.manifest_hash,snapshot.identity.policy_version,NORMALIZER_VERSION,json,crate::models::now_ms()]).map_err(|_| error("ANALYSIS_UNKNOWN"))?;
    read_snapshot(conn, project_id, &snapshot.identity.snapshot_id)
}
#[cfg(test)]
pub(super) fn live_project(
    conn: &Connection,
    project_id: &str,
) -> Result<FrozenSourceSnapshot, AnalysisError> {
    store_snapshot(conn, preview_live_project(conn, project_id)?)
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
    let mut snapshot = read_snapshot_record(conn, project_id, snapshot_id)?;
    if snapshot.is_live() {
        snapshot.live_root = Some(
            super::reverse::project_root(conn, project_id)
                .map_err(|_| error("ANALYSIS_SCOPE_CHANGED"))?,
        );
    }
    Ok(snapshot)
}

pub(super) fn read_snapshot_record(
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
