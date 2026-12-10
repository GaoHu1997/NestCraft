//! CR-107: trusted requirements dispatch creates a reviewable package, never a Run.
use super::execution_artifact_publications::{
    self as publications, PublicationFilter, PublishedInputSelection,
};
use super::published_inputs::{self, PublicationHost, RequiredInput, RunBinding};
use super::*;
use crate::commands::projects::{self, RequirementFeatureManifest};
#[cfg(test)]
use serde_json::Value;
use std::{
    collections::{BTreeMap, BTreeSet},
    io::Read,
    path::Path,
    process::{Command, Stdio},
    time::{Duration, Instant},
};

pub(super) const DIGEST_PREFIX: &str = "managed-dispatch-v2:";
const LEGACY_DIGEST_PREFIX: &str = "managed-dispatch-v1:";
pub(super) const PUBLISHED_DIGEST_PREFIX: &str = "managed-dispatch-v3:";
pub(super) const REQUEST_PREFIX: &str = "managed-dispatch:";

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct PrepareDispatchInput {
    project_id: String,
    feature_id: String,
    expected_source_hash: String,
    expected_baseline: String,
    request_id: String,
    scope_story_id: Option<String>,
    stories: Vec<StoryDecision>,
    #[serde(default)]
    published_inputs: Vec<PublishedInputSelection>,
    #[serde(default)]
    expected_input_preview_hash: Option<String>,
}
#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
struct StoryDecision {
    story_id: String,
    disposition: String,
    reason: Option<String>,
}
#[derive(Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct DispatchPrepared {
    pub(super) batch: BatchView,
    pub(super) package: PackageView,
    pub(super) published_input_binding: Option<PublishedInputBinding>,
}
#[derive(Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct PublishedInputBinding {
    schema_version: u8,
    request_id: String,
    project_id: String,
    feature_id: String,
    source_manifest_hash: String,
    baseline: String,
    input_preview_hash: String,
    published_inputs: Vec<PublishedInputSelection>,
}
#[derive(Debug, Serialize)]
#[serde(tag = "state", rename_all = "camelCase")]
pub enum DispatchLookup {
    Recorded { prepared: DispatchPrepared },
    NotFound,
}

fn validate_lookup_input(input: &PrepareDispatchInput) -> Result<(), String> {
    if input.request_id.trim().is_empty()
        || input.request_id.trim() != input.request_id
        || input.request_id.chars().any(char::is_control)
        || input.request_id.len() > 160
        || input.project_id.is_empty()
        || input.feature_id.is_empty()
        || input.stories.is_empty()
        || input.stories.len() > 500
        || input.published_inputs.len() > 2048
        || serde_json::to_vec(input).map_err(|e| e.to_string())?.len() > 4 * 1024 * 1024
    {
        return Err("DISPATCH_INPUT_INVALID".into());
    }
    Ok(())
}
fn request_payload_hash(input: &PrepareDispatchInput) -> Result<String, String> {
    let mut input = input.clone();
    input.stories.sort_by(|a, b| a.story_id.cmp(&b.story_id));
    input.published_inputs.sort_by(|a, b| {
        (
            &a.successor_story_id,
            &a.predecessor_story_id,
            &a.artifact_key,
            &a.publication_id,
        )
            .cmp(&(
                &b.successor_story_id,
                &b.predecessor_story_id,
                &b.artifact_key,
                &b.publication_id,
            ))
    });
    let mut bytes = b"nestcraft/dispatch-request-payload/v1\0".to_vec();
    bytes.extend(serde_json::to_vec(&input).map_err(|e| e.to_string())?);
    Ok(format!("sha256:{}", sha256_hex(&bytes)))
}
fn request_bound_digest(digest: &str, payload: &str) -> Result<String, String> {
    let (prefix, _) = digest
        .split_once(':')
        .ok_or("DISPATCH_RECORDED_REQUEST_INVALID")?;
    let mut bytes = b"nestcraft/dispatch-request-bound/v1\0".to_vec();
    bytes.extend(serde_json::to_vec(&(digest, payload)).map_err(|e| e.to_string())?);
    Ok(format!("{prefix}:{}", sha256_hex(&bytes)))
}
pub(super) fn lookup(
    conn: &Connection,
    input: &PrepareDispatchInput,
) -> Result<DispatchLookup, String> {
    validate_lookup_input(input)?;
    if !published_inputs::valid_hash(&input.expected_source_hash)
        || input.expected_baseline.len() != 40
        || !input
            .expected_baseline
            .bytes()
            .all(|b| b.is_ascii_hexdigit())
        || input
            .expected_input_preview_hash
            .as_deref()
            .is_some_and(|h| !published_inputs::valid_hash(h))
    {
        return Err("DISPATCH_INPUT_INVALID".into());
    }
    let mut seen = BTreeSet::new();
    for d in &input.stories {
        if d.story_id.is_empty()
            || !seen.insert(&d.story_id)
            || !matches!(
                d.disposition.as_str(),
                "execute" | "deferred" | "cancelled" | "notReady"
            )
            || (d.disposition == "execute" && d.reason.is_some())
            || (d.disposition != "execute"
                && d.reason.as_deref().is_none_or(|r| r.trim().is_empty()))
        {
            return Err("DISPATCH_INPUT_INVALID".into());
        }
    }
    let mut keys = BTreeSet::new();
    for s in &input.published_inputs {
        if !published_inputs::valid_hash(&s.expected_publication_hash)
            || !published_inputs::valid_hash(&s.expected_revision)
            || s.publication_id.is_empty()
            || !keys.insert((
                &s.successor_story_id,
                &s.predecessor_story_id,
                &s.artifact_key,
            ))
        {
            return Err("DISPATCH_INPUT_INVALID".into());
        }
    }
    Ok(match recorded_dispatch(conn, input)? {
        Some(prepared) => DispatchLookup::Recorded { prepared },
        None => DispatchLookup::NotFound,
    })
}
#[tauri::command]
pub async fn execution_requirements_dispatch_lookup(
    window: tauri::Window,
    input: PrepareDispatchInput,
) -> Result<DispatchLookup, String> {
    require_main(&window)?;
    tauri::async_runtime::spawn_blocking(move || {
        let conn = super::published_input_queries::read_connection()?;
        let _bound = publications::host::from_window(&conn, &window, &input.project_id)?;
        lookup(&conn, &input)
    })
    .await
    .map_err(|e| e.to_string())?
}
#[derive(Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct DispatchPreview {
    baseline: Option<String>,
    baseline_blocker: Option<String>,
    manifest: RequirementFeatureManifest,
    methods: Vec<MethodPreview>,
    required_published_inputs: Vec<RequiredInput>,
    publication_candidates: Vec<publications::PublicationSummary>,
    input_preview_hash: String,
}
#[derive(Debug, Serialize)]
#[serde(rename_all = "camelCase")]
struct MethodPreview {
    obligation_id: String,
    method_ref: Option<String>,
    blocker: Option<&'static str>,
}

fn require_main(window: &tauri::Window) -> Result<(), String> {
    if window.label() == "main" {
        Ok(())
    } else {
        Err("TRUSTED_MAIN_WINDOW_REQUIRED".into())
    }
}

#[tauri::command]
pub async fn execution_requirements_dispatch_preview(
    window: tauri::Window,
    project_id: String,
    feature_id: String,
) -> Result<DispatchPreview, String> {
    require_main(&window)?;
    tauri::async_runtime::spawn_blocking(move || {
        with_conn(|conn| {
            let bound = publications::host::from_window(conn, &window, &project_id)?;
            preview_bound(conn, &project_id, &feature_id, Some(&bound))
        })
    })
    .await
    .map_err(|e| e.to_string())?
}

#[tauri::command]
pub async fn execution_requirements_dispatch_prepare(
    window: tauri::Window,
    input: PrepareDispatchInput,
) -> Result<DispatchPrepared, String> {
    require_main(&window)?;
    tauri::async_runtime::spawn_blocking(move || {
        with_conn(|conn| {
            let bound = publications::host::from_window(conn, &window, &input.project_id)?;
            prepare_bound(conn, &input, Some(&bound))
        })
    })
    .await
    .map_err(|e| e.to_string())?
}

fn preview(conn: &Connection, project: &str, feature: &str) -> Result<DispatchPreview, String> {
    preview_bound(conn, project, feature, None)
}

fn preview_bound(
    conn: &Connection,
    project: &str,
    feature: &str,
    bound: Option<&publications::BoundProject>,
) -> Result<DispatchPreview, String> {
    let store_root = crate::storage_layout::active_root()?.join("execution-artifacts");
    preview_bound_at(conn, project, feature, bound, &store_root)
}

fn preview_bound_at(
    conn: &Connection,
    project: &str,
    feature: &str,
    bound: Option<&publications::BoundProject>,
    store_root: &Path,
) -> Result<DispatchPreview, String> {
    let root = authority::project_root(conn, project)?;
    let manifest = projects::compile_feature_manifest(&root, feature)?;
    let (baseline, blocker) = match clean_baseline(&root).and_then(|baseline| {
        require_committed_sources(&root, &baseline, &manifest)?;
        Ok(baseline)
    }) {
        Ok(baseline) => (Some(baseline), None),
        Err(error) => (None, Some(error)),
    };
    let methods = derive_methods(&manifest);
    let stories: BTreeSet<_> = manifest
        .stories
        .iter()
        .filter_map(|s| s.node.as_ref().map(|n| n.entity_id.clone()))
        .collect();
    let required = if bound.is_none() || !manifest.complete || !manifest.ready {
        Vec::new()
    } else {
        super::published_input_sources::resolve(&root, &manifest, &stories)?
    };
    // Preview has not selected the execute set. Include publication options
    // for a same-Feature producer too: it may be deferred in the final scope.
    let published = required;
    let mut candidates = Vec::new();
    if let Some(bound) = bound.filter(|_| !published.is_empty()) {
        let Some(store) = publication_store_optional_at(store_root)? else {
            let input_preview_hash =
                published_input_preview_hash(&manifest.manifest_hash, &published, &candidates)?;
            return Ok(DispatchPreview {
                baseline,
                baseline_blocker: blocker,
                manifest,
                methods,
                required_published_inputs: published,
                publication_candidates: candidates,
                input_preview_hash,
            });
        };
        let mut seen = BTreeSet::new();
        for input in &published {
            if !seen.insert((&input.predecessor_story, &input.artifact_key)) {
                continue;
            }
            let mut cursor = None;
            loop {
                let page = publications::list_artifact_publications(
                    conn,
                    Some(&store),
                    bound,
                    &PublicationFilter {
                        producer_story_id: Some(input.predecessor_story.clone()),
                        artifact_key: Some(input.artifact_key.clone()),
                        cursor,
                        limit: Some(100),
                    },
                )?;
                let done = page.next_cursor.is_none();
                cursor = page.next_cursor;
                candidates.extend(page.items);
                if candidates.len() > 2048 {
                    return Err("PUBLICATION_RESOURCE_BUDGET".into());
                }
                if done {
                    break;
                }
            }
        }
    }
    candidates.sort_by(|a, b| {
        (&a.producer_story_id, &a.artifact_key, &a.publication_id).cmp(&(
            &b.producer_story_id,
            &b.artifact_key,
            &b.publication_id,
        ))
    });
    let input_preview_hash =
        published_input_preview_hash(&manifest.manifest_hash, &published, &candidates)?;
    Ok(DispatchPreview {
        baseline,
        baseline_blocker: blocker,
        manifest,
        methods,
        required_published_inputs: published,
        publication_candidates: candidates,
        input_preview_hash,
    })
}

fn publication_store_at(root: &Path) -> Result<publications::PublicationStore, String> {
    publications::PublicationStore::open(root, false)
}
fn publication_store_optional_at(
    root: &Path,
) -> Result<Option<publications::PublicationStore>, String> {
    if !root.exists() {
        return Ok(None);
    }
    publications::PublicationStore::open(root, false).map(Some)
}

fn published_input_preview_hash(
    manifest: &str,
    required: &[RequiredInput],
    candidates: &[publications::PublicationSummary],
) -> Result<String, String> {
    Ok(format!(
        "sha256:{}",
        sha256_hex(
            &serde_json::to_vec(&(
                "nestcraft/dispatch-input-preview/v2",
                manifest,
                required,
                candidates
            ))
            .map_err(|e| e.to_string())?
        )
    ))
}

struct DispatchPublicationHost<'a> {
    conn: &'a Connection,
    store: &'a publications::PublicationStore,
    bound: &'a publications::BoundProject,
    project: &'a str,
}
impl PublicationHost for DispatchPublicationHost<'_> {
    fn check_selection(
        &self,
        project: &str,
        input: &RequiredInput,
        selection: &PublishedInputSelection,
    ) -> Result<(), String> {
        if selection.successor_story_id != input.successor_story
            || selection.predecessor_story_id != input.predecessor_story
            || selection.artifact_key != input.artifact_key
        {
            return Err("PUBLISHED_SELECTION_EXTRA".into());
        }
        if self.project != project {
            return Err("PUBLICATION_NOT_FOUND_OR_NOT_AUTHORIZED".into());
        }
        let summary = publications::check_publication_selection(
            self.conn, self.store, self.bound, selection,
        )?;
        if summary.producer_feature_id != input.producer_feature
            || summary.declaration_hash != input.declaration_hash
        {
            return Err("CONSUMER_SOURCE_CHANGED".into());
        }
        Ok(())
    }
    fn validate_frozen(
        &self,
        _: &RunBinding,
        _: &publications::FrozenPublishedInput,
    ) -> Result<(), String> {
        Err("PUBLICATION_RUNTIME_ADAPTER_REQUIRED".into())
    }
    fn read_chunk(
        &self,
        _: &RunBinding,
        _: &publications::FrozenPublishedInput,
        _: &str,
        _: u64,
        _: u64,
    ) -> Result<publications::VerifiedChunk, String> {
        Err("PUBLICATION_RUNTIME_ADAPTER_REQUIRED".into())
    }
}

fn git_bytes(root: &Path, args: &[&str]) -> Result<Vec<u8>, String> {
    const MAX_GIT_BYTES: u64 = 8 * 1024 * 1024;
    let mut child = Command::new("git")
        .args([
            "--no-replace-objects",
            "--no-lazy-fetch",
            "-c",
            "core.fsmonitor=false",
        ])
        .arg("-C")
        .arg(root)
        .args(args)
        .env_remove("GIT_DIR")
        .env_remove("GIT_COMMON_DIR")
        .env_remove("GIT_WORK_TREE")
        .env_remove("GIT_INDEX_FILE")
        .env_remove("GIT_OBJECT_DIRECTORY")
        .env_remove("GIT_ALTERNATE_OBJECT_DIRECTORIES")
        .env("GIT_OPTIONAL_LOCKS", "0")
        .stdin(Stdio::null())
        .stdout(Stdio::piped())
        .stderr(Stdio::null())
        .spawn()
        .map_err(|e| format!("DISPATCH_GIT_UNAVAILABLE：{e}"))?;
    let stdout = child.stdout.take().ok_or("DISPATCH_GIT_OUTPUT_MISSING")?;
    let reader = std::thread::spawn(move || {
        let mut bytes = Vec::new();
        stdout
            .take(MAX_GIT_BYTES + 1)
            .read_to_end(&mut bytes)
            .map(|_| bytes)
    });
    let started = Instant::now();
    let status = loop {
        match child.try_wait() {
            Ok(Some(status)) => break Ok(status),
            Ok(None) if started.elapsed() < Duration::from_secs(10) => {
                std::thread::sleep(Duration::from_millis(10));
            }
            _ => {
                let _ = child.kill();
                let _ = child.wait();
                break Err("DISPATCH_GIT_TIMEOUT_OR_WAIT_FAILED");
            }
        }
    };
    let bytes = reader
        .join()
        .map_err(|_| "DISPATCH_GIT_OUTPUT_FAILED")?
        .map_err(|_| "DISPATCH_GIT_OUTPUT_FAILED")?;
    if bytes.len() > MAX_GIT_BYTES as usize {
        return Err("DISPATCH_GIT_OUTPUT_LIMIT".into());
    }
    if !status.map_err(str::to_string)?.success() {
        return Err("DISPATCH_GIT_UNAVAILABLE：需要具有正式提交的 Git 项目".into());
    }
    Ok(bytes)
}

fn git(root: &Path, args: &[&str]) -> Result<String, String> {
    String::from_utf8(git_bytes(root, args)?).map_err(|e| e.to_string())
}

fn clean_baseline(root: &Path) -> Result<String, String> {
    if !root.join(".git").try_exists().map_err(|e| e.to_string())? {
        return Err("DISPATCH_GIT_ROOT_REQUIRED".into());
    }
    let git_root = std::fs::canonicalize(git(root, &["rev-parse", "--show-toplevel"])?.trim())
        .map_err(|e| e.to_string())?;
    if git_root != root {
        return Err("DISPATCH_GIT_ROOT_MISMATCH".into());
    }
    let first = git(root, &["rev-parse", "--verify", "HEAD^{commit}"])?
        .trim()
        .to_owned();
    if ![40, 64].contains(&first.len()) || !first.bytes().all(|b| b.is_ascii_hexdigit()) {
        return Err("DISPATCH_GIT_BASELINE_INVALID".into());
    }
    if !git(
        root,
        &[
            "status",
            "--porcelain=v1",
            "--untracked-files=all",
            "--ignore-submodules=none",
        ],
    )?
    .is_empty()
    {
        return Err("DISPATCH_BASELINE_DIRTY：请先提交本次正式需求和实现基线".into());
    }
    let second = git(root, &["rev-parse", "--verify", "HEAD^{commit}"])?;
    if first != second.trim() {
        return Err("DISPATCH_BASELINE_CHANGED".into());
    }
    Ok(first)
}

fn require_committed_sources(
    root: &Path,
    baseline: &str,
    manifest: &RequirementFeatureManifest,
) -> Result<(), String> {
    // Disk enumeration alone cannot see tracked files omitted by sparse checkout
    // or skip-worktree. Prove the whole Plan denominator against the commit tree.
    let tree = git_bytes(
        root,
        &[
            "ls-tree",
            "-r",
            "-z",
            "--full-tree",
            baseline,
            "--",
            "docs/Plan",
        ],
    )?;
    let mut committed = BTreeSet::new();
    for record in tree
        .split(|byte| *byte == 0)
        .filter(|record| !record.is_empty())
    {
        let separator = record
            .iter()
            .position(|byte| *byte == b'\t')
            .ok_or("DISPATCH_PLAN_TREE_INVALID")?;
        let header =
            std::str::from_utf8(&record[..separator]).map_err(|_| "DISPATCH_PLAN_TREE_INVALID")?;
        let path = std::str::from_utf8(&record[separator + 1..])
            .map_err(|_| "DISPATCH_PLAN_PATH_INVALID")?;
        let fields: Vec<_> = header.split(' ').collect();
        if fields.len() != 3 {
            return Err("DISPATCH_PLAN_TREE_INVALID".into());
        }
        if !path.starts_with("docs/Plan/")
            || path.contains('\\')
            || path.contains(':')
            || path.chars().any(char::is_control)
            || path
                .split('/')
                .any(|part| part.is_empty() || matches!(part, "." | ".."))
        {
            return Err("DISPATCH_PLAN_PATH_INVALID".into());
        }
        if !Path::new(path)
            .extension()
            .and_then(|s| s.to_str())
            .is_some_and(|ext| {
                ext.eq_ignore_ascii_case("md") || ext.eq_ignore_ascii_case("markdown")
            })
        {
            continue;
        }
        if fields[1] != "blob" || !matches!(fields[0], "100644" | "100755") {
            return Err("DISPATCH_PLAN_NON_REGULAR_SOURCE".into());
        }
        if !committed.insert(path.to_string()) || committed.len() > 5000 {
            return Err("DISPATCH_PLAN_TREE_LIMIT_OR_DUPLICATE".into());
        }
    }
    let sources = projects::collect_requirement_sources(root)?;
    if !sources.complete {
        return Err("DISPATCH_PLAN_ENUMERATION_INCOMPLETE".into());
    }
    let observed: BTreeSet<_> = sources
        .sources
        .iter()
        .map(|source| source.relative_uri.clone())
        .collect();
    if committed != observed {
        return Err("DISPATCH_PLAN_SOURCE_SET_MISMATCH：正式需求原件未完整检出或不属于基线".into());
    }
    for source in &sources.sources {
        let hash = source
            .document_hash
            .as_deref()
            .ok_or("DISPATCH_PLAN_SOURCE_UNREADABLE")?;
        let text = std::fs::read_to_string(&source.source_uri)
            .map_err(|_| "DISPATCH_PLAN_SOURCE_UNREADABLE")?;
        let blob = git(
            root,
            &[
                "cat-file",
                "blob",
                &format!("{baseline}:{}", source.relative_uri),
            ],
        )?;
        if projects::document_hash(&text) != hash
            || text != blob && text.replace("\r\n", "\n") != blob.replace("\r\n", "\n")
        {
            return Err(format!(
                "DISPATCH_PLAN_SOURCE_NOT_AT_BASELINE：{}",
                source.relative_uri
            ));
        }
    }
    if projects::compile_feature_manifest(root, &manifest.feature_id)?.manifest_hash
        != manifest.manifest_hash
    {
        return Err("SOURCE_CHANGED_DURING_VALIDATION".into());
    }
    for source in &manifest.frozen_sources {
        let text = std::fs::read_to_string(&source.source_uri)
            .map_err(|_| format!("FROZEN_SOURCE_UNREADABLE：{}", source.relative_uri))?;
        if projects::document_hash(&text) != source.source_hash {
            return Err(format!("SOURCE_MANIFEST_CHANGED：{}", source.relative_uri));
        }
        let spec = format!("{baseline}:{}", source.relative_uri);
        let blob = git(root, &["cat-file", "blob", &spec])
            .map_err(|_| format!("DISPATCH_SOURCE_NOT_COMMITTED：{}", source.relative_uri))?;
        // Git can normalize checkout line endings; the raw worktree hash is still frozen.
        if text != blob && text.replace("\r\n", "\n") != blob.replace("\r\n", "\n") {
            return Err(format!(
                "DISPATCH_SOURCE_NOT_AT_BASELINE：{}",
                source.relative_uri
            ));
        }
    }
    Ok(())
}

fn registered_method(method: &str, requires_dynamic_visual: bool) -> Option<&'static str> {
    let Some((kind, detail)) = method.split_once(':') else {
        return Some("VERIFICATION_METHOD_REQUIRES_TYPED_REF");
    };
    if detail.trim().is_empty()
        || detail.trim() != detail
        || method.len() > 256
        || method.chars().any(char::is_control)
    {
        return Some("VERIFICATION_METHOD_REF_INVALID");
    }
    if requires_dynamic_visual && kind != "dynamicVisual" {
        return Some("DYNAMIC_VISUAL_METHOD_REQUIRED");
    }
    match kind {
        "manual" | "review" | "visual" | "dynamicVisual" => None,
        "command"
            if detail.strip_prefix("sha256:").is_some_and(|hash| {
                hash.len() == 64
                    && hash
                        .bytes()
                        .all(|b| b.is_ascii_digit() || (b'a'..=b'f').contains(&b))
            }) =>
        {
            None
        }
        _ => Some("VERIFICATION_METHOD_REF_INVALID"),
    }
}

fn derive_methods(manifest: &RequirementFeatureManifest) -> Vec<MethodPreview> {
    let source: BTreeMap<_, _> = manifest
        .stories
        .iter()
        .filter_map(|s| Some((s.node.as_ref()?.entity_id.as_str(), s)))
        .collect();
    let scroll_criteria: std::collections::BTreeSet<_> = manifest
        .obligations
        .iter()
        .filter(|item| {
            item.kind == "ac"
                && (item.obligation_id == "UI-SCROLL-001" || item.text.contains("UI-SCROLL-001"))
        })
        .map(|item| item.obligation_id.as_str())
        .collect();
    manifest
        .obligations
        .iter()
        .map(|item| {
            let scenarios: Vec<_> = source
                .get(item.owner_story_id.as_str())
                .into_iter()
                .flat_map(|s| &s.scenarios)
                .filter(|scenario| {
                    if item.kind == "scenario" {
                        scenario.id == item.obligation_id
                    } else {
                        scenario.acceptance_criteria.contains(&item.obligation_id)
                    }
                })
                .collect();
            let requires_dynamic_visual = scroll_criteria.contains(item.obligation_id.as_str())
                || item.text.contains("UI-SCROLL-001")
                || scenarios.iter().any(|s| {
                    s.acceptance_criteria
                        .iter()
                        .any(|id| scroll_criteria.contains(id.as_str()))
                        || s.design
                            .ui
                            .refs
                            .iter()
                            .any(|r| r.contains("UI-CR049-滚动条按需显示.md"))
                });
            let (method_ref, blocker) = match scenarios.first() {
                None => (None, Some("VERIFICATION_METHOD_MISSING")),
                Some(first)
                    if scenarios
                        .iter()
                        .any(|s| s.verification.method != first.verification.method) =>
                {
                    (None, Some("VERIFICATION_METHOD_AMBIGUOUS"))
                }
                Some(first) => {
                    match registered_method(&first.verification.method, requires_dynamic_visual) {
                        Some(reason) => (None, Some(reason)),
                        None => (Some(first.verification.method.clone()), None),
                    }
                }
            };
            MethodPreview {
                obligation_id: item.obligation_id.clone(),
                method_ref,
                blocker,
            }
        })
        .collect()
}

/// Compile all requirement-declared dependencies from the host-owned manifest.
#[derive(Debug, Clone, Serialize, Deserialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
struct DeclaredDependency {
    successor_story_id: String,
    predecessor_story_id: String,
    required_artifact_key: String,
    expected_revision: Option<String>,
}

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
struct DispatchDependencyManifest {
    schema_version: u8,
    live_dependencies: Vec<DeclaredDependency>,
    published_inputs: Vec<PublishedInputSelection>,
    input_selection_hash: String,
    input_preview_hash: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    request_payload_hash: Option<String>,
}

pub(super) fn bound_package_hash(
    content_hash: &str,
    selection_hash: &str,
) -> Result<String, String> {
    Ok(format!(
        "sha256:{}",
        sha256_hex(
            &serde_json::to_vec(&(
                "nestcraft/package-published-inputs/v2",
                content_hash,
                selection_hash
            ))
            .map_err(|e| e.to_string())?
        )
    ))
}

struct NoPublishedInputs;
impl PublicationHost for NoPublishedInputs {
    fn check_selection(
        &self,
        _: &str,
        _: &RequiredInput,
        _: &PublishedInputSelection,
    ) -> Result<(), String> {
        Err("PUBLICATION_RUNTIME_ADAPTER_REQUIRED".into())
    }
    fn validate_frozen(
        &self,
        _: &RunBinding,
        _: &publications::FrozenPublishedInput,
    ) -> Result<(), String> {
        Err("PUBLICATION_RUNTIME_ADAPTER_REQUIRED".into())
    }
    fn read_chunk(
        &self,
        _: &RunBinding,
        _: &publications::FrozenPublishedInput,
        _: &str,
        _: u64,
        _: u64,
    ) -> Result<publications::VerifiedChunk, String> {
        Err("PUBLICATION_RUNTIME_ADAPTER_REQUIRED".into())
    }
}

fn derive_dependencies(
    manifest: &RequirementFeatureManifest,
    decisions: &BTreeMap<&str, &StoryDecision>,
) -> Result<Vec<DeclaredDependency>, String> {
    if !manifest.complete || !manifest.ready {
        return Err("DISPATCH_DEPENDENCY_MANIFEST_NOT_READY：无法证明完整依赖图".into());
    }
    let stories: BTreeMap<_, _> = manifest
        .stories
        .iter()
        .map(|source| {
            let node = source.node.as_ref().ok_or("STORY_SOURCE_INVALID")?;
            Ok((node.entity_id.as_str(), source))
        })
        .collect::<Result<_, &str>>()?;

    // Edges are (predecessor, successor); all declarations are checked even
    // when one of the Stories is deferred so malformed graphs cannot be hidden
    // by a narrower dispatch selection.
    let mut graph = BTreeMap::<&str, BTreeSet<&str>>::new();
    let mut declared = BTreeSet::<(&str, &str, &str)>::new();
    for (successor, source) in &stories {
        graph.entry(successor).or_default();
        for scenario in &source.scenarios {
            for dependency in &scenario.artifact_dependencies {
                let predecessor = dependency.predecessor_story_id.as_str();
                if !stories.contains_key(predecessor) {
                    return Err(format!(
                        "DISPATCH_DEPENDENCY_OUTSIDE_FEATURE：{} 依赖 {}，该 Story 不在当前 Feature 的权威清单中",
                        successor, predecessor
                    ));
                }
                let key = dependency.artifact_key.as_str();
                let outputs = stories[predecessor]
                    .scenarios
                    .iter()
                    .flat_map(|s| &s.artifact_outputs)
                    .filter(|output| output.artifact_key == key)
                    .count();
                if outputs != 1 {
                    return Err(format!("DISPATCH_DEPENDENCY_OUTPUT_NOT_DECLARED：{successor} 依赖 {predecessor} 的 {key}，必须存在唯一正式输出声明"));
                }
                if !declared.insert((successor, predecessor, key)) {
                    return Err(format!(
                        "DISPATCH_DEPENDENCY_DUPLICATE：{} 重复依赖 {} 的逻辑产物 {}",
                        successor, predecessor, key
                    ));
                }
                graph.entry(predecessor).or_default().insert(successor);
            }
        }
    }

    // Reject cycles in the complete source graph, not just the selected batch.
    fn visit<'a>(
        story: &'a str,
        graph: &BTreeMap<&'a str, BTreeSet<&'a str>>,
        colors: &mut BTreeMap<&'a str, u8>,
    ) -> bool {
        match colors.get(story).copied().unwrap_or(0) {
            1 => return true,
            2 => return false,
            _ => {}
        }
        colors.insert(story, 1);
        if graph
            .get(story)
            .is_some_and(|next| next.iter().any(|target| visit(target, graph, colors)))
        {
            return true;
        }
        colors.insert(story, 2);
        false
    }
    let mut colors = BTreeMap::new();
    if stories
        .keys()
        .any(|story| visit(story, &graph, &mut colors))
    {
        return Err("DISPATCH_DEPENDENCY_CYCLE：正式 Story 依赖图包含循环".into());
    }

    let mut edges = Vec::new();
    for (successor, source) in &stories {
        let Some(successor_decision) = decisions.get(successor) else {
            return Err("STORY_OUTSIDE_FEATURE_OR_MISSING".into());
        };
        if successor_decision.disposition != "execute" {
            continue;
        }
        for scenario in &source.scenarios {
            for dependency in &scenario.artifact_dependencies {
                let predecessor = dependency.predecessor_story_id.as_str();
                let predecessor_decision = decisions
                    .get(predecessor)
                    .ok_or("STORY_OUTSIDE_FEATURE_OR_MISSING")?;
                if predecessor_decision.disposition != "execute" {
                    return Err(format!(
                        "DISPATCH_DEPENDENCY_PREDECESSOR_NOT_EXECUTED：{} 依赖前置 {}，但其处置为 {}",
                        successor, predecessor, predecessor_decision.disposition
                    ));
                }
                edges.push(DeclaredDependency {
                    successor_story_id: (*successor).to_string(),
                    predecessor_story_id: predecessor.to_string(),
                    required_artifact_key: dependency.artifact_key.clone(),
                    expected_revision: dependency.expected_revision.clone(),
                });
            }
        }
    }
    edges.sort_by(|a, b| {
        (
            &a.successor_story_id,
            &a.predecessor_story_id,
            &a.required_artifact_key,
        )
            .cmp(&(
                &b.successor_story_id,
                &b.predecessor_story_id,
                &b.required_artifact_key,
            ))
    });
    Ok(edges)
}

/// Reconcile a saved request without consulting current disk sources. The receipt
/// proves past persistence only; task/plan preflight still checks current sources.
fn recorded_dispatch(
    conn: &Connection,
    input: &PrepareDispatchInput,
) -> Result<Option<DispatchPrepared>, String> {
    let tx = conn.unchecked_transaction().map_err(|e| e.to_string())?;
    let key = format!("{REQUEST_PREFIX}{}", input.request_id);
    let existing: Option<(String, String)> = tx
        .query_row(
            "SELECT id,requestDigest FROM execution_batch WHERE projectId=?1 AND idempotencyKey=?2",
            rusqlite::params![input.project_id, key],
            |r| Ok((r.get(0)?, r.get(1)?)),
        )
        .optional()
        .map_err(|e| e.to_string())?;
    let Some((batch_id, digest)) = existing else {
        return Ok(None);
    };
    if !is_managed_digest(&digest) {
        return Err("DISPATCH_RECORDED_REQUEST_INVALID".into());
    }
    let mut statement = tx.prepare(
        "SELECT id,revision,featureId,workLevel,sourceManifestHash,packageHash FROM execution_work_package WHERE projectId=?1 AND batchId=?2",
    ).map_err(|e| e.to_string())?;
    let packages = statement
        .query_map(rusqlite::params![input.project_id, batch_id], |r| {
            Ok((
                r.get::<_, String>(0)?,
                r.get::<_, i64>(1)?,
                r.get::<_, String>(2)?,
                r.get::<_, String>(3)?,
                r.get::<_, String>(4)?,
                r.get::<_, String>(5)?,
            ))
        })
        .map_err(|e| e.to_string())?
        .collect::<Result<Vec<_>, _>>()
        .map_err(|e| e.to_string())?;
    drop(statement);
    if packages.len() != 1 {
        return Err("DISPATCH_RECORDED_PACKAGE_MISSING_OR_AMBIGUOUS".into());
    }
    let (id, revision, feature, level, source, hash) = &packages[0];
    let batch = read_batch(&tx, &input.project_id, &batch_id)?;
    let mut statement = tx
        .prepare(
            "SELECT DISTINCT baselineHash FROM execution_task WHERE projectId=?1 AND batchId=?2",
        )
        .map_err(|e| e.to_string())?;
    let baselines = statement
        .query_map(rusqlite::params![input.project_id, batch_id], |r| {
            r.get::<_, String>(0)
        })
        .map_err(|e| e.to_string())?
        .collect::<Result<Vec<_>, _>>()
        .map_err(|e| e.to_string())?;
    drop(statement);
    if baselines.len() != 1
        || baselines[0] != input.expected_baseline
        || feature != &input.feature_id
        || source != &input.expected_source_hash
        || level
            != if input.scope_story_id.is_some() {
                "story"
            } else {
                "feature"
            }
        || batch.scope_kind != *level
    {
        return Err("同一幂等键的请求摘要不一致，拒绝覆盖原批次".into());
    }
    let mut statement = tx.prepare("SELECT storyId,featureId,sourceHash,disposition,reasonRef FROM execution_work_package_story WHERE projectId=?1 AND packageId=?2 AND packageRevision=?3 ORDER BY storyId")
        .map_err(|e| e.to_string())?;
    let stories = statement
        .query_map(rusqlite::params![input.project_id, id, revision], |r| {
            Ok(PackageStoryInput {
                story_id: r.get(0)?,
                feature_id: r.get(1)?,
                source_hash: r.get(2)?,
                disposition: r.get(3)?,
                reason_ref: r.get(4)?,
            })
        })
        .map_err(|e| e.to_string())?
        .collect::<Result<Vec<_>, _>>()
        .map_err(|e| e.to_string())?;
    drop(statement);
    let decisions: BTreeMap<_, _> = input
        .stories
        .iter()
        .map(|s| (s.story_id.as_str(), s))
        .collect();
    if decisions.len() != input.stories.len() || decisions.len() != stories.len() {
        return Err("同一幂等键的请求摘要不一致，拒绝覆盖原批次".into());
    }
    for story in &stories {
        let decision = decisions
            .get(story.story_id.as_str())
            .ok_or("DISPATCH_RECORDED_REQUEST_CONFLICT")?;
        let reason = if decision.disposition == "execute" {
            if decision.reason.is_some() {
                return Err("DISPATCH_RECORDED_REQUEST_CONFLICT".into());
            }
            None
        } else {
            Some(format!(
                "用户预检：{}",
                decision
                    .reason
                    .as_deref()
                    .ok_or("DISPATCH_RECORDED_REQUEST_CONFLICT")?
                    .trim()
            ))
        };
        if story.feature_id != input.feature_id
            || story.disposition != decision.disposition
            || story.reason_ref != reason
        {
            return Err("同一幂等键的请求摘要不一致，拒绝覆盖原批次".into());
        }
    }
    if input.scope_story_id.as_ref().is_some_and(|scope| {
        let executed: Vec<_> = stories
            .iter()
            .filter(|s| s.disposition == "execute")
            .collect();
        executed.len() != 1 || executed[0].story_id != *scope
    }) {
        return Err("DISPATCH_RECORDED_REQUEST_CONFLICT".into());
    }
    let mut statement = tx.prepare("SELECT obligationId,ownerStoryId,kind,sourceLocator,sourceHash,applicability,applicabilityBasisRef,methodRef,manifestItemHash FROM execution_obligation WHERE projectId=?1 AND packageId=?2 AND packageRevision=?3 ORDER BY obligationId")
        .map_err(|e| e.to_string())?;
    let obligations = statement
        .query_map(rusqlite::params![input.project_id, id, revision], |r| {
            Ok(ObligationInput {
                obligation_id: r.get(0)?,
                owner_story_id: r.get(1)?,
                kind: r.get(2)?,
                source_locator: r.get(3)?,
                source_hash: r.get(4)?,
                applicability: r.get(5)?,
                applicability_basis_ref: r.get(6)?,
                method_ref: r.get(7)?,
                manifest_item_hash: r.get(8)?,
            })
        })
        .map_err(|e| e.to_string())?
        .collect::<Result<Vec<_>, _>>()
        .map_err(|e| e.to_string())?;
    drop(statement);
    let saved = CreatePackageInput {
        project_id: input.project_id.clone(),
        batch_id: Some(batch_id),
        feature_id: feature.clone(),
        work_level: level.clone(),
        source_manifest_hash: source.clone(),
        package_hash: hash.clone(),
        stories,
        obligations,
    };
    let content_hash = authority::package_hash(&saved)?;
    let package_binding =
        published_input_ledger::package_binding(&tx, &input.project_id, id, *revision)?;
    let expected_package_hash = if let Some((selection, content)) = &package_binding {
        if content != &content_hash {
            return Err("DISPATCH_RECORDED_PACKAGE_HASH_MISMATCH".into());
        }
        bound_package_hash(content, selection)?
    } else {
        content_hash.clone()
    };
    if expected_package_hash != *hash {
        return Err("DISPATCH_RECORDED_PACKAGE_HASH_MISMATCH".into());
    }
    validate_managed_mappings(&tx, &saved, id, *revision)?;
    let mut saved = saved;
    saved.batch_id = None;
    saved.package_hash.clear();
    let dependency_manifest = saved_dispatch_manifest(&tx, &input.project_id, &batch.id)?;
    if let Some(hash) = &dependency_manifest.request_payload_hash {
        if *hash != request_payload_hash(input)? {
            return Err("DISPATCH_RECORDED_REQUEST_CONFLICT".into());
        }
    } else if dependency_manifest.published_inputs.is_empty()
        && input.expected_input_preview_hash.is_some()
    {
        return Err("DISPATCH_RECORDED_REQUEST_CONFLICT".into());
    }
    let dependencies = &dependency_manifest.live_dependencies;
    let expected_digest = if digest.starts_with(LEGACY_DIGEST_PREFIX) {
        format!(
            "{LEGACY_DIGEST_PREFIX}{}",
            sha256_hex(
                serde_json::to_vec(&(&saved, &baselines[0]))
                    .map_err(|e| e.to_string())?
                    .as_slice()
            )
        )
    } else if digest.starts_with(PUBLISHED_DIGEST_PREFIX) {
        dispatch_digest(
            &saved,
            &baselines[0],
            dependencies,
            &dependency_manifest.input_selection_hash,
            &dependency_manifest.published_inputs,
            dependency_manifest
                .input_preview_hash
                .as_deref()
                .ok_or("DISPATCH_INPUT_PREVIEW_HASH_MISSING")?,
        )?
    } else {
        legacy_dispatch_digest(&saved, &baselines[0], dependencies)?
    };
    let expected_digest = if let Some(payload) = &dependency_manifest.request_payload_hash {
        request_bound_digest(&expected_digest, payload)?
    } else {
        expected_digest
    };
    if expected_digest != digest {
        return Err("DISPATCH_RECORDED_REQUEST_DIGEST_MISMATCH".into());
    }
    let persisted = published_input_ledger::batch_selections(&tx, &input.project_id, &batch.id)?;
    let mut requested = input.published_inputs.clone();
    let mut saved_selection = persisted
        .as_ref()
        .map(|(_, v)| v.clone())
        .unwrap_or_default();
    requested.sort_by(|a, b| {
        (
            &a.successor_story_id,
            &a.predecessor_story_id,
            &a.artifact_key,
            &a.publication_id,
        )
            .cmp(&(
                &b.successor_story_id,
                &b.predecessor_story_id,
                &b.artifact_key,
                &b.publication_id,
            ))
    });
    saved_selection.sort_by(|a, b| {
        (
            &a.successor_story_id,
            &a.predecessor_story_id,
            &a.artifact_key,
            &a.publication_id,
        )
            .cmp(&(
                &b.successor_story_id,
                &b.predecessor_story_id,
                &b.artifact_key,
                &b.publication_id,
            ))
    });
    if requested != saved_selection
        || (digest.starts_with(PUBLISHED_DIGEST_PREFIX) != persisted.is_some())
        || persisted.is_some()
            && input.expected_input_preview_hash != dependency_manifest.input_preview_hash
    {
        return Err("DISPATCH_RECORDED_REQUEST_CONFLICT".into());
    }
    let package = read_package(&tx, &input.project_id, id, *revision)?;
    let published_input_binding = recorded_binding(&tx, &batch, &package)?;
    tx.commit().map_err(|e| e.to_string())?;
    Ok(Some(DispatchPrepared {
        batch,
        package,
        published_input_binding,
    }))
}

fn recorded_binding(
    conn: &Connection,
    batch: &BatchView,
    package: &PackageView,
) -> Result<Option<PublishedInputBinding>, String> {
    let m = saved_dispatch_manifest(conn, &batch.project_id, &batch.id)?;
    if m.published_inputs.is_empty() {
        return Ok(None);
    }
    let (key, source): (String,String) = conn.query_row("SELECT b.idempotencyKey,w.sourceManifestHash FROM execution_batch b JOIN execution_work_package w ON w.batchId=b.id AND w.projectId=b.projectId WHERE b.projectId=?1 AND b.id=?2 AND w.id=?3 AND w.revision=?4",rusqlite::params![batch.project_id,batch.id,package.id,package.revision],|r| Ok((r.get(0)?,r.get(1)?))).map_err(|e| e.to_string())?;
    let baseline: String = conn
        .query_row(
            "SELECT baselineHash FROM execution_task WHERE projectId=?1 AND batchId=?2 LIMIT 1",
            rusqlite::params![batch.project_id, batch.id],
            |r| r.get(0),
        )
        .map_err(|e| e.to_string())?;
    Ok(Some(PublishedInputBinding {
        schema_version: 2,
        request_id: key
            .strip_prefix(REQUEST_PREFIX)
            .ok_or("DISPATCH_RECORDED_REQUEST_INVALID")?
            .into(),
        project_id: batch.project_id.clone(),
        feature_id: package.feature_id.clone(),
        source_manifest_hash: source,
        baseline,
        input_preview_hash: m
            .input_preview_hash
            .ok_or("DISPATCH_INPUT_PREVIEW_HASH_MISSING")?,
        published_inputs: m.published_inputs,
    }))
}

fn prepare(conn: &Connection, input: &PrepareDispatchInput) -> Result<DispatchPrepared, String> {
    prepare_bound(conn, input, None)
}

fn prepare_bound(
    conn: &Connection,
    input: &PrepareDispatchInput,
    bound: Option<&publications::BoundProject>,
) -> Result<DispatchPrepared, String> {
    let store_root = crate::storage_layout::active_root()?.join("execution-artifacts");
    prepare_bound_at(conn, input, bound, &store_root)
}

fn prepare_bound_at(
    conn: &Connection,
    input: &PrepareDispatchInput,
    bound: Option<&publications::BoundProject>,
    store_root: &Path,
) -> Result<DispatchPrepared, String> {
    const MAX_STORIES: usize = 500;
    validate_lookup_input(input)?;
    if input.request_id.trim().is_empty()
        || input.request_id.trim() != input.request_id
        || input.request_id.chars().any(char::is_control)
        || input.request_id.len() > 160
        || input.stories.is_empty()
        || input.stories.len() > MAX_STORIES
    {
        return Err("DISPATCH_INPUT_INVALID".into());
    }
    if let Some(recorded) = recorded_dispatch(conn, input)? {
        return Ok(recorded);
    }
    let root = authority::project_root(conn, &input.project_id)?;
    let baseline = clean_baseline(&root)?;
    if baseline != input.expected_baseline {
        return Err("DISPATCH_BASELINE_CHANGED".into());
    }
    let manifest = projects::compile_feature_manifest(&root, &input.feature_id)?;
    if !manifest.complete || !manifest.ready {
        return Err(format!(
            "SOURCE_MANIFEST_NOT_READY：{}",
            manifest.blocking_issues.join("；")
        ));
    }
    if manifest.manifest_hash != input.expected_source_hash {
        return Err("SOURCE_MANIFEST_CHANGED：需重新预览完整权威源".into());
    }
    require_committed_sources(&root, &baseline, &manifest)?;
    let mut decisions = BTreeMap::new();
    for decision in &input.stories {
        if decisions
            .insert(decision.story_id.as_str(), decision)
            .is_some()
        {
            return Err("STORY_DISPOSITION_DUPLICATE".into());
        }
    }
    if decisions.len() != manifest.stories.len() {
        return Err("STORY_DENOMINATOR_MISMATCH".into());
    }
    let mut executions = Vec::new();
    let mut stories = Vec::new();
    for source in &manifest.stories {
        let node = source.node.as_ref().ok_or("STORY_SOURCE_INVALID")?;
        let decision = decisions
            .get(node.entity_id.as_str())
            .ok_or("STORY_OUTSIDE_FEATURE_OR_MISSING")?;
        let reason_ref = match decision.disposition.as_str() {
            "execute" => {
                if input
                    .scope_story_id
                    .as_ref()
                    .is_some_and(|scope| scope != &node.entity_id)
                {
                    return Err("STORY_OUTSIDE_SELECTED_SCOPE".into());
                }
                if !matches!(node.status.as_deref(), Some("已就绪" | "ready")) {
                    return Err(format!(
                        "STORY_NOT_READY：{} · {}",
                        node.entity_id,
                        node.status.as_deref().unwrap_or("未登记状态")
                    ));
                }
                if decision.reason.is_some() {
                    return Err("EXECUTE_DISPOSITION_HAS_REASON".into());
                }
                executions.push(node.entity_id.clone());
                None
            }
            "deferred" | "cancelled" | "notReady" => {
                let reason = decision
                    .reason
                    .as_deref()
                    .map(str::trim)
                    .filter(|s| {
                        !s.is_empty() && s.len() <= 2000 && !s.chars().any(char::is_control)
                    })
                    .ok_or("STORY_DISPOSITION_REQUIRES_REASON")?;
                Some(format!("用户预检：{reason}"))
            }
            _ => return Err("STORY_DISPOSITION_INVALID".into()),
        };
        stories.push(PackageStoryInput {
            story_id: node.entity_id.clone(),
            feature_id: input.feature_id.clone(),
            source_hash: source.document_hash.clone().ok_or("STORY_SOURCE_INVALID")?,
            disposition: decision.disposition.clone(),
            reason_ref,
        });
    }
    if executions.is_empty() || input.scope_story_id.is_some() && executions.len() != 1 {
        return Err("NO_EXECUTABLE_STORY".into());
    }
    let all_stories: BTreeSet<_> = manifest
        .stories
        .iter()
        .filter_map(|s| s.node.as_ref().map(|n| n.entity_id.clone()))
        .collect();
    let preview_required_all =
        super::published_input_sources::resolve(&root, &manifest, &all_stories)?;
    let preview_required = preview_required_all;
    let execute_set: BTreeSet<_> = executions.iter().cloned().collect();
    let required_inputs = super::published_input_sources::resolve(&root, &manifest, &execute_set)?;
    let dependencies: Vec<_> = required_inputs
        .iter()
        .filter(|r| r.live_in_this_batch)
        .map(|r| DeclaredDependency {
            successor_story_id: r.successor_story.clone(),
            predecessor_story_id: r.predecessor_story.clone(),
            required_artifact_key: r.artifact_key.clone(),
            expected_revision: r.expected_revision.clone(),
        })
        .collect();
    let published_required: Vec<_> = required_inputs
        .iter()
        .filter(|r| !r.live_in_this_batch)
        .cloned()
        .collect();
    if !published_required.is_empty() && input.published_inputs.is_empty() {
        return Err("PUBLISHED_SELECTION_MISSING".into());
    }
    let store = if published_required.is_empty() {
        None
    } else {
        Some(publication_store_at(store_root)?)
    };
    let bound = if published_required.is_empty() {
        bound
    } else {
        Some(bound.ok_or("TRUSTED_MAIN_WINDOW_REQUIRED")?)
    };
    let publication_host = store
        .as_ref()
        .zip(bound)
        .map(|(s, b)| DispatchPublicationHost {
            conn,
            store: s,
            bound: b,
            project: &input.project_id,
        });
    if !published_required.is_empty() {
        // The 020 initializer owns its transaction; initialize before the
        // batch transaction so schema setup cannot become a nested BEGIN.
        publications::ensure_schema(conn)?;
        published_input_ledger::ensure_schema(conn)?;
    }
    let mut candidates = Vec::new();
    if let Some(bound) = bound {
        if !preview_required.is_empty() {
            if !published_required.is_empty() && store.is_none() {
                return Err("PUBLICATION_STORE_UNAVAILABLE".into());
            }
            if let Some(store) = store.as_ref() {
                let mut seen = BTreeSet::new();
                for required in &preview_required {
                    if !seen.insert((&required.predecessor_story, &required.artifact_key)) {
                        continue;
                    }
                    let mut cursor = None;
                    loop {
                        let page = publications::list_artifact_publications(
                            conn,
                            Some(store),
                            bound,
                            &PublicationFilter {
                                producer_story_id: Some(required.predecessor_story.clone()),
                                artifact_key: Some(required.artifact_key.clone()),
                                cursor,
                                limit: Some(100),
                            },
                        )?;
                        cursor = page.next_cursor;
                        candidates.extend(page.items);
                        if candidates.len() > 2048 {
                            return Err("PUBLICATION_RESOURCE_BUDGET".into());
                        }
                        if cursor.is_none() {
                            break;
                        }
                    }
                }
            }
        }
    }
    candidates.sort_by(|a, b| {
        (&a.producer_story_id, &a.artifact_key, &a.publication_id).cmp(&(
            &b.producer_story_id,
            &b.artifact_key,
            &b.publication_id,
        ))
    });
    if !published_required.is_empty()
        && input.expected_input_preview_hash.as_deref()
            != Some(
                published_input_preview_hash(
                    &manifest.manifest_hash,
                    &preview_required,
                    &candidates,
                )?
                .as_str(),
            )
    {
        return Err("DISPATCH_INPUT_PREVIEW_CHANGED".into());
    }
    let selection_hash = if let Some(host) = publication_host.as_ref() {
        published_inputs::validate_selections(
            host,
            &input.project_id,
            &required_inputs,
            &input.published_inputs,
        )?
    } else if input.published_inputs.is_empty() {
        published_inputs::validate_selections(
            &NoPublishedInputs,
            &input.project_id,
            &required_inputs,
            &input.published_inputs,
        )?
    } else {
        return Err("PUBLISHED_SELECTION_EXTRA".into());
    };
    if published_required.is_empty() && !input.published_inputs.is_empty() {
        return Err("PUBLISHED_SELECTION_EXTRA".into());
    }
    stories.sort_by(|a, b| a.story_id.cmp(&b.story_id));
    executions.sort();
    let derived = derive_methods(&manifest);
    let methods: BTreeMap<_, _> = derived
        .iter()
        .map(|m| (m.obligation_id.as_str(), m))
        .collect();
    let owner: BTreeMap<_, _> = stories.iter().map(|s| (s.story_id.as_str(), s)).collect();
    let mut obligations = Vec::new();
    for item in &manifest.obligations {
        let story = owner
            .get(item.owner_story_id.as_str())
            .ok_or("OBLIGATION_OWNER_MISSING")?;
        let required = story.disposition == "execute";
        let method = &methods[item.obligation_id.as_str()];
        if required && method.method_ref.is_none() {
            return Err(format!(
                "{}：{}",
                method.blocker.unwrap_or("VERIFICATION_METHOD_MISSING"),
                item.obligation_id
            ));
        }
        obligations.push(ObligationInput {
            obligation_id: item.obligation_id.clone(),
            owner_story_id: item.owner_story_id.clone(),
            kind: if item.kind == "scenario" {
                "rule".into()
            } else {
                item.kind.clone()
            },
            source_locator: format!("{}#L{}", item.source_uri, item.line),
            source_hash: item.source_hash.clone(),
            applicability: if required {
                "required"
            } else {
                "notApplicable"
            }
            .into(),
            applicability_basis_ref: if required {
                None
            } else {
                story.reason_ref.clone()
            },
            method_ref: if required {
                method.method_ref.clone()
            } else {
                None
            },
            manifest_item_hash: item.item_hash.clone(),
        });
    }
    obligations.sort_by(|a, b| a.obligation_id.cmp(&b.obligation_id));
    let work_level = if input.scope_story_id.is_some() {
        "story"
    } else {
        "feature"
    };
    let mut package_input = CreatePackageInput {
        project_id: input.project_id.clone(),
        batch_id: None,
        feature_id: input.feature_id.clone(),
        work_level: work_level.into(),
        source_manifest_hash: manifest.manifest_hash,
        package_hash: String::new(),
        stories,
        obligations,
    };
    let input_preview_hash = input
        .expected_input_preview_hash
        .clone()
        .unwrap_or_default();
    let request_digest = if published_required.is_empty() {
        legacy_dispatch_digest(&package_input, &baseline, &dependencies)?
    } else {
        dispatch_digest(
            &package_input,
            &baseline,
            &dependencies,
            &selection_hash,
            &input.published_inputs,
            &input_preview_hash,
        )?
    };
    let request_digest = request_bound_digest(&request_digest, &request_payload_hash(input)?)?;
    let tx = rusqlite::Transaction::new_unchecked(conn, rusqlite::TransactionBehavior::Immediate)
        .map_err(|e| e.to_string())?;
    let request_key = format!("{REQUEST_PREFIX}{}", input.request_id);
    let replay = tx
        .query_row(
            "SELECT EXISTS(SELECT 1 FROM execution_batch WHERE projectId=?1 AND idempotencyKey=?2)",
            rusqlite::params![input.project_id, request_key],
            |row| row.get::<_, bool>(0),
        )
        .map_err(|e| e.to_string())?;
    if !replay {
        for story in &executions {
            let active = tx.query_row(
                "SELECT EXISTS(SELECT 1 FROM execution_task WHERE projectId=?1 AND storyId=?2 AND activeKeyHeld=1)",
                rusqlite::params![input.project_id, story], |row| row.get::<_, bool>(0),
            ).map_err(|e| e.to_string())?;
            if active {
                return Err(format!("DISPATCH_STORY_ALREADY_ACTIVE：{story}"));
            }
        }
    }
    let batch = create_batch_record(
        &tx,
        &CreateBatchInput {
            project_id: input.project_id.clone(),
            scope_kind: work_level.into(),
            story_ids: executions,
            feature_id: Some(input.feature_id.clone()),
            baseline_hash: baseline.clone(),
            idempotency_key: request_key,
            request_digest,
            dependencies: dependencies
                .iter()
                .map(|edge| DependencyInput {
                    successor_story_id: edge.successor_story_id.clone(),
                    predecessor_story_id: edge.predecessor_story_id.clone(),
                    required_artifact_key: edge.required_artifact_key.clone(),
                })
                .collect(),
        },
    )?;
    if !replay {
        let batch_manifest = DispatchDependencyManifest {
            schema_version: 2,
            live_dependencies: dependencies.clone(),
            published_inputs: input.published_inputs.clone(),
            input_selection_hash: selection_hash.clone(),
            input_preview_hash: input.expected_input_preview_hash.clone(),
            request_payload_hash: Some(request_payload_hash(input)?),
        };
        tx.execute(
            "UPDATE execution_batch SET dependencyManifestJson=?1 WHERE id=?2 AND projectId=?3",
            rusqlite::params![
                serde_json::to_string(&batch_manifest).map_err(|e| e.to_string())?,
                batch.id,
                input.project_id
            ],
        )
        .map_err(|e| e.to_string())?;
        for edge in &dependencies {
            tx.execute("UPDATE execution_dependency SET expectedRevision=?1 WHERE projectId=?2 AND predecessorTaskId=(SELECT id FROM execution_task WHERE batchId=?3 AND storyId=?4) AND successorTaskId=(SELECT id FROM execution_task WHERE batchId=?3 AND storyId=?5) AND requiredArtifactKey=?6",
                rusqlite::params![edge.expected_revision,input.project_id,batch.id,edge.predecessor_story_id,edge.successor_story_id,edge.required_artifact_key]).map_err(|e|e.to_string())?;
        }
        if !published_required.is_empty() {
            let host = publication_host
                .as_ref()
                .ok_or("PUBLICATION_STORE_UNAVAILABLE")?;
            published_input_ledger::save_prepared(
                &tx,
                &input.project_id,
                &batch.id,
                &required_inputs,
                &input.published_inputs,
                host,
            )?;
            published_input_ledger::save_batch_binding(
                &tx,
                &input.project_id,
                &batch.id,
                &selection_hash,
                &input.published_inputs,
            )?;
        }
    }
    package_input.batch_id = Some(batch.id.clone());
    let content_package_hash = authority::package_hash(&package_input)?;
    package_input.package_hash = if published_required.is_empty() {
        content_package_hash.clone()
    } else {
        bound_package_hash(&content_package_hash, &selection_hash)?
    };
    let (package_id, revision) = if replay {
        tx.query_row(
            "SELECT id,revision FROM execution_work_package WHERE projectId=?1 AND batchId=?2 AND packageHash=?3",
            rusqlite::params![input.project_id, batch.id, package_input.package_hash],
            |row| Ok((row.get::<_, String>(0)?, row.get::<_, i64>(1)?)),
        ).map_err(|e| match e {
            rusqlite::Error::QueryReturnedNoRows => "DISPATCH_RECORDED_PACKAGE_MISSING".into(),
            _ => e.to_string(),
        })?
    } else {
        let mut validate = package_input.clone();
        validate.package_hash = content_package_hash.clone();
        authority::validate_input(&tx, &validate)?;
        let package = create_package_record(&tx, &package_input)?;
        for mapping in expected_mappings(&batch, &package_input, &package.id, package.revision)? {
            tx.execute(
                "INSERT INTO execution_obligation_mapping
                (projectId,packageId,packageRevision,obligationId,taskId,validationItemId,mappingHash)
                VALUES(?1,?2,?3,?4,?5,?6,?7)",
                rusqlite::params![input.project_id,package.id,package.revision,mapping.0,mapping.1,mapping.2,mapping.3],
            ).map_err(|e| e.to_string())?;
        }
        (package.id, package.revision)
    };
    if !replay && !published_required.is_empty() {
        published_input_ledger::bind_package(
            &tx,
            &input.project_id,
            &batch.id,
            &package_id,
            revision,
            &content_package_hash,
        )?;
    }
    let package = read_package(&tx, &input.project_id, &package_id, revision)?;
    if !package.coverage.ready {
        return Err("DISPATCH_COVERAGE_INCOMPLETE".into());
    }
    if clean_baseline(&root)? != baseline {
        return Err("DISPATCH_BASELINE_CHANGED".into());
    }
    let current =
        authority::validate_package(&tx, &input.project_id, &package.id, package.revision)?;
    require_committed_sources(&root, &baseline, &current)?;
    tx.commit().map_err(|e| e.to_string())?;
    let batch = read_batch(conn, &input.project_id, &batch.id)?;
    let published_input_binding = recorded_binding(conn, &batch, &package)?;
    Ok(DispatchPrepared {
        batch,
        package,
        published_input_binding,
    })
}

type MappingIdentity = (String, String, String, String);

fn expected_mappings(
    batch: &BatchView,
    package: &CreatePackageInput,
    id: &str,
    revision: i64,
) -> Result<Vec<MappingIdentity>, String> {
    let tasks: BTreeMap<_, _> = batch
        .tasks
        .iter()
        .map(|task| (task.story_id.as_str(), task))
        .collect();
    let executes: Vec<_> = package
        .stories
        .iter()
        .filter(|s| s.disposition == "execute")
        .collect();
    if tasks.len() != executes.len()
        || tasks.len() != batch.tasks.len()
        || executes.iter().any(|s| {
            tasks
                .get(s.story_id.as_str())
                .is_none_or(|task| task.feature_id.as_deref() != Some(&package.feature_id))
        })
    {
        return Err("DISPATCH_TASK_SCOPE_MISMATCH".into());
    }
    let mut mappings = Vec::new();
    for o in package
        .obligations
        .iter()
        .filter(|o| o.applicability == "required")
    {
        let task = tasks
            .get(o.owner_story_id.as_str())
            .ok_or("OBLIGATION_TASK_MISSING")?;
        let validation = format!("source:{}", o.manifest_item_hash);
        let hash = format!(
            "sha256:{}",
            sha256_hex(
                format!(
                    "{id}|{revision}|{}|{}|{validation}",
                    o.obligation_id, task.id
                )
                .as_bytes()
            )
        );
        mappings.push((o.obligation_id.clone(), task.id.clone(), validation, hash));
    }
    mappings.sort_unstable();
    Ok(mappings)
}

pub(super) fn is_managed_digest(digest: &str) -> bool {
    digest.starts_with(DIGEST_PREFIX)
        || digest.starts_with(LEGACY_DIGEST_PREFIX)
        || digest.starts_with(PUBLISHED_DIGEST_PREFIX)
}

fn dispatch_digest(
    package: &CreatePackageInput,
    baseline: &str,
    dependencies: &[DeclaredDependency],
    selection_hash: &str,
    selections: &[PublishedInputSelection],
    preview_hash: &str,
) -> Result<String, String> {
    Ok(format!(
        "{PUBLISHED_DIGEST_PREFIX}{}",
        sha256_hex(
            &serde_json::to_vec(&(
                package,
                baseline,
                dependencies,
                selection_hash,
                selections,
                preview_hash
            ))
            .map_err(|e| e.to_string())?
        )
    ))
}

fn legacy_dispatch_digest(
    package: &CreatePackageInput,
    baseline: &str,
    dependencies: &[DeclaredDependency],
) -> Result<String, String> {
    Ok(format!(
        "{DIGEST_PREFIX}{}",
        sha256_hex(
            &serde_json::to_vec(&(package, baseline, dependencies)).map_err(|e| e.to_string())?
        )
    ))
}

fn saved_dispatch_manifest(
    conn: &Connection,
    project: &str,
    batch: &str,
) -> Result<DispatchDependencyManifest, String> {
    let (digest, saved): (String,Option<String>) = conn.query_row("SELECT requestDigest,dependencyManifestJson FROM execution_batch WHERE projectId=?1 AND id=?2", rusqlite::params![project,batch], |r|Ok((r.get(0)?,r.get(1)?))).map_err(|e|e.to_string())?;
    if digest.starts_with(LEGACY_DIGEST_PREFIX) {
        if saved.as_deref().is_some_and(|s| s != "[]") {
            return Err("DISPATCH_DEPENDENCIES_CHANGED".into());
        }
        return Ok(DispatchDependencyManifest {
            schema_version: 1,
            live_dependencies: vec![],
            published_inputs: vec![],
            input_selection_hash: String::new(),
            input_preview_hash: None,
            request_payload_hash: None,
        });
    }
    let text = saved
        .as_deref()
        .ok_or("DISPATCH_DEPENDENCY_MANIFEST_MISSING")?;
    if digest.starts_with(PUBLISHED_DIGEST_PREFIX) || text.trim_start().starts_with('{') {
        let manifest: DispatchDependencyManifest =
            serde_json::from_str(text).map_err(|_| "DISPATCH_DEPENDENCY_MANIFEST_INVALID")?;
        if manifest.schema_version != 2
            || (digest.starts_with(PUBLISHED_DIGEST_PREFIX) && manifest.published_inputs.is_empty())
            || !published_inputs::valid_hash(&manifest.input_selection_hash)
            || (digest.starts_with(PUBLISHED_DIGEST_PREFIX)
                && manifest.input_preview_hash.is_none())
            || manifest
                .input_preview_hash
                .as_deref()
                .is_some_and(|h| !published_inputs::valid_hash(h))
            || manifest
                .request_payload_hash
                .as_deref()
                .is_some_and(|h| !published_inputs::valid_hash(h))
        {
            return Err("DISPATCH_DEPENDENCY_MANIFEST_INVALID".into());
        }
        let bound = published_input_ledger::batch_selections(conn, project, batch)?;
        if !manifest.published_inputs.is_empty()
            && bound.as_ref()
                != Some(&(
                    manifest.input_selection_hash.clone(),
                    manifest.published_inputs.clone(),
                ))
        {
            return Err("PUBLISHED_SELECTION_SET_CHANGED".into());
        }
        return Ok(manifest);
    }
    let live_dependencies: Vec<DeclaredDependency> =
        serde_json::from_str(text).map_err(|_| "DISPATCH_DEPENDENCY_MANIFEST_INVALID")?;
    Ok(DispatchDependencyManifest {
        schema_version: 1,
        live_dependencies,
        published_inputs: vec![],
        input_selection_hash: String::new(),
        input_preview_hash: None,
        request_payload_hash: None,
    })
}

pub(super) fn task_has_published_manifest(
    conn: &Connection,
    project: &str,
    task: &str,
) -> Result<bool, String> {
    let row: Option<(String, String, String)> = conn.query_row(
        "SELECT t.batchId,t.storyId,b.requestDigest FROM execution_task t JOIN execution_batch b ON b.id=t.batchId AND b.projectId=t.projectId WHERE t.projectId=?1 AND t.id=?2",
        rusqlite::params![project,task], |r| Ok((r.get(0)?,r.get(1)?,r.get(2)?)),
    ).optional().map_err(|e|e.to_string())?;
    let Some((batch, story, digest)) = row else {
        return Ok(false);
    };
    if !digest.starts_with(PUBLISHED_DIGEST_PREFIX) {
        return Ok(false);
    }
    Ok(saved_dispatch_manifest(conn, project, &batch)?
        .published_inputs
        .iter()
        .any(|v| v.successor_story_id == story))
}

fn saved_dependency_manifest(
    conn: &Connection,
    project: &str,
    batch: &str,
) -> Result<Vec<DeclaredDependency>, String> {
    Ok(saved_dispatch_manifest(conn, project, batch)?.live_dependencies)
}

pub(super) fn is_managed_batch(
    conn: &Connection,
    project: &str,
    batch: &str,
) -> Result<bool, String> {
    let digest = conn
        .query_row(
            "SELECT requestDigest FROM execution_batch WHERE projectId=?1 AND id=?2",
            rusqlite::params![project, batch],
            |row| row.get::<_, String>(0),
        )
        .optional()
        .map_err(|e| e.to_string())?;
    Ok(digest.is_some_and(|digest| is_managed_digest(&digest)))
}

pub(super) fn validate_managed_mappings(
    conn: &Connection,
    input: &CreatePackageInput,
    package: &str,
    revision: i64,
) -> Result<(), String> {
    let Some(batch) = input.batch_id.as_deref() else {
        return Ok(());
    };
    if !is_managed_batch(conn, &input.project_id, batch)? {
        return Ok(());
    }
    let dispatch_manifest = saved_dispatch_manifest(conn, &input.project_id, batch)?;
    let saved = dispatch_manifest.live_dependencies.clone();
    // Read every touching row, including foreign project labels and malformed
    // endpoints; read_batch's display projection must not hide a broken edge.
    let mut stmt = conn.prepare("SELECT d.projectId,p.projectId,p.batchId,p.storyId,s.projectId,s.batchId,s.storyId,d.requiredArtifactKey,d.expectedRevision FROM execution_dependency d LEFT JOIN execution_task p ON p.id=d.predecessorTaskId LEFT JOIN execution_task s ON s.id=d.successorTaskId WHERE d.successorTaskId IN (SELECT id FROM execution_task WHERE batchId=?1) OR d.predecessorTaskId IN (SELECT id FROM execution_task WHERE batchId=?1)").map_err(|e|e.to_string())?;
    let mut actual = Vec::new();
    let mut rows = stmt.query([batch]).map_err(|e| e.to_string())?;
    while let Some(row) = rows.next().map_err(|e| e.to_string())? {
        for index in [0, 1, 4] {
            if row
                .get::<_, Option<String>>(index)
                .map_err(|_| "DISPATCH_DEPENDENCIES_CHANGED")?
                .as_deref()
                != Some(&input.project_id)
            {
                return Err("DISPATCH_DEPENDENCIES_CHANGED".into());
            }
        }
        for index in [2, 5] {
            if row
                .get::<_, Option<String>>(index)
                .map_err(|_| "DISPATCH_DEPENDENCIES_CHANGED")?
                .as_deref()
                != Some(batch)
            {
                return Err("DISPATCH_DEPENDENCIES_CHANGED".into());
            }
        }
        actual.push(DeclaredDependency {
            predecessor_story_id: row.get(3).map_err(|_| "DISPATCH_DEPENDENCIES_CHANGED")?,
            successor_story_id: row.get(6).map_err(|_| "DISPATCH_DEPENDENCIES_CHANGED")?,
            required_artifact_key: row.get(7).map_err(|_| "DISPATCH_DEPENDENCIES_CHANGED")?,
            expected_revision: row.get(8).map_err(|_| "DISPATCH_DEPENDENCIES_CHANGED")?,
        });
    }
    actual.sort_by(|a, b| {
        (
            &a.successor_story_id,
            &a.predecessor_story_id,
            &a.required_artifact_key,
        )
            .cmp(&(
                &b.successor_story_id,
                &b.predecessor_story_id,
                &b.required_artifact_key,
            ))
    });
    if actual != saved {
        return Err("DISPATCH_DEPENDENCIES_CHANGED".into());
    }
    let (digest, baseline): (String, String) = conn
        .query_row(
            "SELECT b.requestDigest,t.baselineHash FROM execution_batch b JOIN execution_task t ON t.projectId=b.projectId AND t.batchId=b.id WHERE b.projectId=?1 AND b.id=?2 LIMIT 1",
            rusqlite::params![input.project_id, batch],
            |r| Ok((r.get(0)?, r.get(1)?)),
        )
        .map_err(|e| e.to_string())?;
    let root = authority::project_root(conn, &input.project_id)?;
    let live = projects::compile_feature_manifest(&root, &input.feature_id)?;
    // Historical receipt reconciliation survives source drift. Whenever these
    // are the current exact sources, their declarations must equal the ledger.
    if live.manifest_hash == input.source_manifest_hash
        && !digest.starts_with(PUBLISHED_DIGEST_PREFIX)
    {
        let decisions: Vec<_> = input
            .stories
            .iter()
            .map(|s| StoryDecision {
                story_id: s.story_id.clone(),
                disposition: s.disposition.clone(),
                reason: s.reason_ref.clone(),
            })
            .collect();
        let decisions = decisions.iter().map(|s| (s.story_id.as_str(), s)).collect();
        if derive_dependencies(&live, &decisions)? != saved {
            return Err("DISPATCH_DEPENDENCY_SOURCE_GRAPH_CHANGED".into());
        }
    } else if live.manifest_hash == input.source_manifest_hash {
        let execute: BTreeSet<_> = input
            .stories
            .iter()
            .filter(|s| s.disposition == "execute")
            .map(|s| s.story_id.clone())
            .collect();
        let required = super::published_input_sources::resolve(&root, &live, &execute)?;
        let mut current_live: Vec<_> = required
            .iter()
            .filter(|r| r.live_in_this_batch)
            .map(|r| DeclaredDependency {
                predecessor_story_id: r.predecessor_story.clone(),
                successor_story_id: r.successor_story.clone(),
                required_artifact_key: r.artifact_key.clone(),
                expected_revision: r.expected_revision.clone(),
            })
            .collect();
        current_live.sort_by(|a, b| {
            (
                &a.successor_story_id,
                &a.predecessor_story_id,
                &a.required_artifact_key,
            )
                .cmp(&(
                    &b.successor_story_id,
                    &b.predecessor_story_id,
                    &b.required_artifact_key,
                ))
        });
        if current_live != saved {
            return Err("DISPATCH_DEPENDENCY_SOURCE_GRAPH_CHANGED".into());
        }
        let published_selection_hash = published_input_ledger::validate_current_source_binding(
            conn,
            &input.project_id,
            batch,
            &required,
        )?;
        if digest.starts_with(PUBLISHED_DIGEST_PREFIX) {
            if published_selection_hash.as_deref()
                != Some(dispatch_manifest.input_selection_hash.as_str())
            {
                return Err("PUBLISHED_SELECTION_SET_CHANGED".into());
            }
        }
    }
    if digest.starts_with(DIGEST_PREFIX) || digest.starts_with(PUBLISHED_DIGEST_PREFIX) {
        let mut original = input.clone();
        original.batch_id = None;
        original.package_hash.clear();
        let actual = if digest.starts_with(PUBLISHED_DIGEST_PREFIX) {
            dispatch_digest(
                &original,
                &baseline,
                &saved,
                &dispatch_manifest.input_selection_hash,
                &dispatch_manifest.published_inputs,
                dispatch_manifest
                    .input_preview_hash
                    .as_deref()
                    .ok_or("DISPATCH_INPUT_PREVIEW_HASH_MISSING")?,
            )?
        } else {
            legacy_dispatch_digest(&original, &baseline, &saved)?
        };
        let actual = if let Some(payload) = &dispatch_manifest.request_payload_hash {
            request_bound_digest(&actual, payload)?
        } else {
            actual
        };
        if actual != digest {
            return Err("DISPATCH_RECORDED_REQUEST_DIGEST_MISMATCH".into());
        }
    }
    let batch = read_batch(conn, &input.project_id, batch)?;
    let expected = expected_mappings(&batch, input, package, revision)?;
    let mut stmt = conn.prepare("SELECT obligationId,taskId,validationItemId,mappingHash FROM execution_obligation_mapping WHERE projectId=?1 AND packageId=?2 AND packageRevision=?3 ORDER BY obligationId,taskId,validationItemId,mappingHash").map_err(|e| e.to_string())?;
    let actual = stmt
        .query_map(
            rusqlite::params![input.project_id, package, revision],
            |row| Ok((row.get(0)?, row.get(1)?, row.get(2)?, row.get(3)?)),
        )
        .map_err(|e| e.to_string())?
        .collect::<Result<Vec<MappingIdentity>, _>>()
        .map_err(|e| e.to_string())?;
    if actual != expected {
        return Err("DISPATCH_MAPPINGS_CHANGED".into());
    }
    Ok(())
}

pub(super) fn require_frozen_baseline(
    conn: &Connection,
    task: &TaskView,
    baseline: &str,
) -> Result<(), String> {
    let (digest, expected): (String, String) = conn.query_row(
        "SELECT b.requestDigest,t.baselineHash FROM execution_task t JOIN execution_batch b ON b.projectId=t.projectId AND b.id=t.batchId WHERE t.projectId=?1 AND t.id=?2",
        rusqlite::params![task.project_id,task.id], |r| Ok((r.get(0)?, r.get(1)?)),
    ).map_err(|e| e.to_string())?;
    if is_managed_digest(&digest) && expected != baseline {
        return Err("DISPATCH_BASELINE_CHANGED：任务的需求派发绑定旧 Git 基线".into());
    }
    Ok(())
}

#[cfg(test)]
pub(crate) mod tests {
    #[test]
    fn query_lookup_notfound_late_record_conflict_is_strictly_readonly() {
        let f = Fixture::new("review:fixture");
        let input = f.input();
        let before = f.conn.total_changes();
        f.conn.execute_batch("PRAGMA query_only=ON").unwrap();
        assert!(matches!(
            lookup(&f.conn, &input).unwrap(),
            DispatchLookup::NotFound
        ));
        assert_eq!(f.conn.total_changes(), before);
        f.assert_empty();
        let mut invalid = input.clone();
        invalid.stories[0].disposition = "invalid".into();
        assert!(lookup(&f.conn, &invalid).is_err());
        f.conn.execute_batch("PRAGMA query_only=OFF").unwrap();
        let prepared = prepare(&f.conn, &input).unwrap();
        let disk = std::env::temp_dir()
            .join(new_id("query-restart-db"))
            .with_extension("sqlite");
        f.conn
            .execute("VACUUM INTO ?1", [disk.to_string_lossy().as_ref()])
            .unwrap();
        let reopened =
            Connection::open_with_flags(&disk, rusqlite::OpenFlags::SQLITE_OPEN_READ_ONLY).unwrap();
        reopened.execute_batch("PRAGMA query_only=ON").unwrap();
        assert!(matches!(
            lookup(&reopened, &input).unwrap(),
            DispatchLookup::Recorded { .. }
        ));
        assert_eq!(reopened.total_changes(), 0);
        drop(reopened);
        std::fs::remove_file(disk).unwrap();
        let tx = f.conn.unchecked_transaction().unwrap();
        let mut m = saved_dispatch_manifest(&tx, "p", &prepared.batch.id).unwrap();
        m.request_payload_hash = Some(format!("sha256:{}", "f".repeat(64)));
        tx.execute(
            "UPDATE execution_batch SET dependencyManifestJson=?1 WHERE id=?2",
            rusqlite::params![serde_json::to_string(&m).unwrap(), prepared.batch.id],
        )
        .unwrap();
        assert!(lookup(&tx, &input).is_err());
        tx.rollback().unwrap();
        let before = f.conn.total_changes();
        f.conn.execute_batch("PRAGMA query_only=ON").unwrap();
        let DispatchLookup::Recorded { prepared: got } = lookup(&f.conn, &input).unwrap() else {
            panic!("late persistence must reconcile")
        };
        assert_eq!(got.batch.id, prepared.batch.id);
        assert_eq!(got.package.package_hash, prepared.package.package_hash);
        assert!(got.published_input_binding.is_none());
        for changed in ["reason", "preview", "baseline", "scope"] {
            let mut other = input.clone();
            match changed {
                "reason" => other.stories[1].reason = Some("changed".into()),
                "preview" => {
                    other.expected_input_preview_hash = Some(format!("sha256:{}", "a".repeat(64)))
                }
                "baseline" => other.expected_baseline = "a".repeat(40),
                "scope" => other.scope_story_id = None,
                _ => unreachable!(),
            }
            assert!(lookup(&f.conn, &other).is_err(), "{changed}");
        }
        assert_eq!(f.conn.total_changes(), before);
    }
    use super::*;
    use std::{fs, path::PathBuf};

    const STORY: &str = "docs/Plan/Story/STORY-001-test.md";
    const DESIGN: &str = "docs/LLD/fixture.md";

    struct Fixture {
        conn: Connection,
        root: PathBuf,
    }

    impl Fixture {
        fn new(method: &str) -> Self {
            let (conn, root, _) = authority::tests::fixture();
            let story = fs::read_to_string(root.join(STORY)).unwrap().replace(
                "\"method\":\"fixture\"",
                &format!("\"method\":\"{method}\""),
            );
            fs::write(root.join(STORY), &story).unwrap();
            fs::write(
                root.join("docs/Plan/Story/STORY-002-test.md"),
                story.replace("STORY-001", "STORY-002"),
            )
            .unwrap();
            let fixture = Self { conn, root };
            fixture.git(&["init", "-q"]);
            fixture.commit();
            fixture
        }

        fn git(&self, args: &[&str]) -> String {
            let mut normalized = vec![
                "-c",
                "core.autocrlf=false",
                "-c",
                "user.name=CR107 Fixture",
                "-c",
                "user.email=fixture@example.invalid",
                "-c",
                "commit.gpgsign=false",
                "-c",
                "core.hooksPath=.git/disabled-hooks",
            ];
            normalized.extend_from_slice(args);
            git(&self.root, &normalized).unwrap()
        }

        fn commit(&self) {
            self.git(&["add", "."]);
            self.git(&["commit", "-qm", "Freeze managed dispatch fixture"]);
        }

        fn set_dependency(
            &self,
            consumer_story: &str,
            predecessor_story: &str,
            artifact_key: &str,
            expected_revision: Option<&str>,
        ) {
            let filename = format!("docs/Plan/Story/{consumer_story}-test.md");
            let path = self.root.join(filename);
            let source = fs::read_to_string(&path).unwrap();
            let scenario_line = source.lines().find(|line| line.starts_with("[{")).unwrap();
            let mut scenarios: Vec<serde_json::Value> =
                serde_json::from_str(scenario_line).unwrap();
            scenarios[0]["artifactDependencies"] = serde_json::json!([{
                "predecessorStoryId": predecessor_story,
                "artifactKey": artifact_key,
            }]);
            if let Some(revision) = expected_revision {
                scenarios[0]["artifactDependencies"][0]["expectedRevision"] = revision.into();
            }
            fs::write(
                path,
                source.replace(scenario_line, &serde_json::to_string(&scenarios).unwrap()),
            )
            .unwrap();
            let producer = self
                .root
                .join(format!("docs/Plan/Story/{predecessor_story}-test.md"));
            if producer.exists() {
                let source = fs::read_to_string(&producer).unwrap();
                let line = source.lines().find(|line| line.starts_with("[{")).unwrap();
                let mut scenarios: Vec<Value> = serde_json::from_str(line).unwrap();
                scenarios[0]["artifactOutputs"] = serde_json::json!([{"artifactKey":artifact_key,"relativeUri":"outputs/result.txt"}]);
                fs::write(
                    producer,
                    source.replace(line, &serde_json::to_string(&scenarios).unwrap()),
                )
                .unwrap();
            }
            self.commit();
        }

        fn preview(&self) -> DispatchPreview {
            preview(&self.conn, "p", "FEAT-001").unwrap()
        }

        fn input(&self) -> PrepareDispatchInput {
            let preview = self.preview();
            assert!(
                preview.manifest.ready,
                "{:?}",
                preview.manifest.blocking_issues
            );
            PrepareDispatchInput {
                project_id: "p".into(),
                feature_id: "FEAT-001".into(),
                expected_source_hash: preview.manifest.manifest_hash,
                expected_baseline: preview.baseline.unwrap(),
                request_id: "request-1".into(),
                scope_story_id: Some("STORY-001".into()),
                stories: vec![
                    StoryDecision {
                        story_id: "STORY-001".into(),
                        disposition: "execute".into(),
                        reason: None,
                    },
                    StoryDecision {
                        story_id: "STORY-002".into(),
                        disposition: "deferred".into(),
                        reason: Some("本次只选当前 Story".into()),
                    },
                ],
                published_inputs: vec![],
                expected_input_preview_hash: None,
            }
        }

        fn count(&self, table: &str) -> i64 {
            self.conn
                .query_row(&format!("SELECT count(*) FROM {table}"), [], |r| r.get(0))
                .unwrap()
        }

        fn assert_empty(&self) {
            for table in [
                "execution_batch",
                "execution_task",
                "execution_work_package",
                "execution_obligation_mapping",
                "execution_plan",
                "execution_plan_authorization",
                "execution_attempt",
                "execution_event",
            ] {
                assert_eq!(self.count(table), 0, "unexpected rows in {table}");
            }
        }
    }

    impl Drop for Fixture {
        fn drop(&mut self) {
            let _ = fs::remove_dir_all(&self.root);
        }
    }

    pub(crate) fn verified_consumption_fixture() -> (Connection, PathBuf, DispatchPrepared) {
        verified_consumption_fixture_mode(false)
    }

    pub(crate) fn verified_consumption_fixture_mode(
        collision: bool,
    ) -> (Connection, PathBuf, DispatchPrepared) {
        let mut f = Fixture::new("review:fixture");
        f.set_dependency("STORY-002", "STORY-001", "report.final", None);
        for (story, field, values) in [
            (
                "STORY-001",
                "artifactOutputs",
                serde_json::json!([{"artifactKey":"report.final","relativeUri":"outputs/report.txt"},{"artifactKey":"report.second","relativeUri":"outputs/second.txt"}]),
            ),
            (
                "STORY-002",
                "artifactDependencies",
                serde_json::json!([{"predecessorStoryId":"STORY-001","artifactKey":"report.final"},{"predecessorStoryId":"STORY-001","artifactKey":"report.second"}]),
            ),
        ] {
            let path = f.root.join(format!("docs/Plan/Story/{story}-test.md"));
            let source = fs::read_to_string(&path).unwrap();
            let line = source.lines().find(|line| line.starts_with("[{")).unwrap();
            let mut scenarios: Vec<Value> = serde_json::from_str(line).unwrap();
            scenarios[0][field] = values;
            fs::write(
                path,
                source.replace(line, &serde_json::to_string(&scenarios).unwrap()),
            )
            .unwrap();
        }
        if collision {
            fs::create_dir_all(f.root.join(".nestcraft-dependencies")).unwrap();
            fs::write(
                f.root.join(".nestcraft-dependencies/collision.txt"),
                "existing business baseline must not be overwritten",
            )
            .unwrap();
        }
        f.commit();
        let mut input = f.input();
        input.scope_story_id = None;
        input.stories[1].disposition = "execute".into();
        input.stories[1].reason = None;
        let saved = prepare(&f.conn, &input).unwrap();
        (
            std::mem::replace(&mut f.conn, Connection::open_in_memory().unwrap()),
            std::mem::take(&mut f.root),
            saved,
        )
    }

    /// Producer-only batch used by the cross-batch publication worker fixture.
    /// STORY-002 is declared to require this exact output, but is not created
    /// as a task in the producer batch.
    pub(crate) fn published_producer_fixture(
        cross_feature: bool,
    ) -> (Connection, PathBuf, DispatchPrepared) {
        let mut f = Fixture::new("review:fixture");
        f.set_dependency("STORY-002", "STORY-001", "report.final", None);
        let path = f.root.join(STORY);
        let source = fs::read_to_string(&path).unwrap();
        let line = source.lines().find(|line| line.starts_with("[{")).unwrap();
        let mut scenarios: Vec<Value> = serde_json::from_str(line).unwrap();
        scenarios[0]["artifactOutputs"] =
            serde_json::json!([{"artifactKey":"report.final","relativeUri":"outputs/report.txt"}]);
        fs::write(
            &path,
            source.replace(line, &serde_json::to_string(&scenarios).unwrap()),
        )
        .unwrap();
        if cross_feature {
            let features = f.root.join("docs/Plan/Feature");
            let feature = fs::read_dir(&features)
                .unwrap()
                .next()
                .unwrap()
                .unwrap()
                .path();
            let text = fs::read_to_string(feature)
                .unwrap()
                .replace("FEAT-001", "FEAT-002");
            fs::write(features.join("FEAT-002-test.md"), text).unwrap();
            let story = f.root.join("docs/Plan/Story/STORY-002-test.md");
            let text = fs::read_to_string(&story)
                .unwrap()
                .replace("parent: FEAT-001", "parent: FEAT-002");
            fs::write(story, text).unwrap();
        }
        f.commit();
        let mut input = f.input();
        if cross_feature {
            input.stories.retain(|s| s.story_id == "STORY-001");
        }
        let saved = prepare(&f.conn, &input).unwrap();
        let conn = std::mem::replace(&mut f.conn, Connection::open_in_memory().unwrap());
        let root = std::mem::replace(&mut f.root, PathBuf::new());
        (conn, root, saved)
    }

    /// Exercises the real source resolver, candidate preview, prepare
    /// transaction, package digest, and frozen selection ledger with only the
    /// CAS root redirected to the isolated test directory.
    pub(crate) fn prepare_published_consumer_for_test(
        conn: &Connection,
        project: &str,
        feature: &str,
        consumer_story: &str,
        selections: Vec<PublishedInputSelection>,
        bound: &publications::BoundProject,
        store_root: &Path,
    ) -> Result<DispatchPrepared, String> {
        let preview = preview_bound_at(conn, project, feature, Some(bound), store_root)?;
        let baseline = preview
            .baseline
            .clone()
            .ok_or("DISPATCH_BASELINE_UNAVAILABLE")?;
        let stories = preview
            .manifest
            .stories
            .iter()
            .filter_map(|story| story.node.as_ref().map(|node| node.entity_id.clone()))
            .map(|story_id| StoryDecision {
                disposition: if story_id == consumer_story {
                    "execute".into()
                } else {
                    "deferred".into()
                },
                reason: (story_id != consumer_story).then(|| "fixture defers nonconsumer".into()),
                story_id,
            })
            .collect();
        let input = PrepareDispatchInput {
            project_id: project.into(),
            feature_id: feature.into(),
            expected_source_hash: preview.manifest.manifest_hash.clone(),
            expected_baseline: baseline,
            request_id: new_id("published-consumer-fixture"),
            scope_story_id: Some(consumer_story.into()),
            stories,
            published_inputs: selections,
            expected_input_preview_hash: Some(preview.input_preview_hash),
        };
        let prepared = prepare_bound_at(conn, &input, Some(bound), store_root)?;
        let before = conn.total_changes();
        conn.execute_batch("PRAGMA query_only=ON").unwrap();
        let DispatchLookup::Recorded { prepared: recorded } = lookup(conn, &input).unwrap() else {
            panic!("missing persisted published receipt")
        };
        assert_eq!(
            serde_json::to_value(&recorded).unwrap(),
            serde_json::to_value(&prepared).unwrap()
        );
        let binding = recorded.published_input_binding.as_ref().unwrap();
        assert_eq!(binding.published_inputs, input.published_inputs);
        assert_eq!(binding.request_id, input.request_id);
        assert_eq!(binding.source_manifest_hash, input.expected_source_hash);
        let mut wrong = input.clone();
        wrong.published_inputs[0].historical_acknowledged =
            !wrong.published_inputs[0].historical_acknowledged;
        assert!(lookup(conn, &wrong).is_err());
        assert_eq!(conn.total_changes(), before);
        conn.execute_batch("PRAGMA query_only=OFF").unwrap();
        Ok(prepared)
    }

    #[test]
    fn undeclared_output_and_graph_tampering_are_rejected() {
        let f = Fixture::new("review:fixture");
        f.set_dependency("STORY-002", "STORY-001", "build.output", None);
        let path = f.root.join(STORY);
        let source = fs::read_to_string(&path).unwrap();
        let line = source.lines().find(|line| line.starts_with("[{")).unwrap();
        let mut scenarios: Vec<Value> = serde_json::from_str(line).unwrap();
        scenarios[0]["artifactOutputs"] = serde_json::json!([]);
        fs::write(
            path,
            source.replace(line, &serde_json::to_string(&scenarios).unwrap()),
        )
        .unwrap();
        f.commit();
        assert!(prepare(&f.conn, &f.input())
            .unwrap_err()
            .contains("DISPATCH_DEPENDENCY_OUTPUT_NOT_DECLARED"));
        f.assert_empty();
        let (conn, root, saved) = verified_consumption_fixture();
        conn.execute(
            "UPDATE execution_dependency SET expectedRevision=?1",
            [format!("sha256:{}", "b".repeat(64))],
        )
        .unwrap();
        assert!(super::super::confirm_task_package(
            &conn,
            "p",
            &saved.batch.tasks[0].id,
            &saved.package.id,
            saved.package.revision,
            &saved.package.package_hash
        )
        .is_err());
        fs::remove_dir_all(root).unwrap();
    }

    #[test]
    fn prepares_unconfirmed_full_package_once_and_replay_never_rewrites_mappings() {
        let f = Fixture::new("review:fixture");
        let p = f.preview();
        assert_eq!(p.methods.len(), 4);
        assert!(p
            .methods
            .iter()
            .all(|m| m.method_ref.as_deref() == Some("review:fixture") && m.blocker.is_none()));
        f.assert_empty();
        let mut input = f.input();
        let first = prepare(&f.conn, &input).unwrap();
        assert_eq!(first.package.state, "prepared");
        assert!(first.package.coverage.ready);
        assert_eq!(first.package.stories.len(), 2);
        assert_eq!(first.package.obligations.len(), 4);
        assert_eq!(first.batch.tasks.len(), 1);
        assert_eq!(first.batch.tasks[0].story_id, "STORY-001");
        assert_eq!(first.batch.tasks[0].status, "queued");
        assert_eq!(f.count("execution_obligation_mapping"), 2);
        for table in [
            "execution_plan",
            "execution_plan_authorization",
            "execution_attempt",
        ] {
            assert_eq!(f.count(table), 0);
        }
        let mut changed = input.clone();
        changed.stories[1].reason = Some("另一个处置依据".into());
        assert!(prepare(&f.conn, &changed)
            .unwrap_err()
            .contains("摘要不一致"));
        super::super::confirm_task_package(
            &f.conn,
            "p",
            &first.batch.tasks[0].id,
            &first.package.id,
            first.package.revision,
            &first.package.package_hash,
        )
        .unwrap();
        let before = f.count("execution_event");
        f.conn.execute_batch("CREATE TRIGGER nothing_rewrites BEFORE INSERT ON execution_obligation_mapping BEGIN SELECT RAISE(ABORT, 'mapping rewrite denied'); END;").unwrap();
        input.stories.reverse();
        let again = prepare(&f.conn, &input).unwrap();
        assert_eq!(first.batch.id, again.batch.id);
        assert_eq!(first.package.id, again.package.id);
        assert_eq!(again.package.state, "confirmed");
        assert_eq!(before, f.count("execution_event"));
        f.conn
            .execute(
                "UPDATE execution_obligation_mapping SET validationItemId='fake'",
                [],
            )
            .unwrap();
        assert!(prepare(&f.conn, &input)
            .unwrap_err()
            .contains("DISPATCH_MAPPINGS_CHANGED"));
    }

    #[test]
    fn rejects_missing_foreign_and_unready_stories_without_writes() {
        let f = Fixture::new("manual:fixture");
        let input = f.input();
        let mut changed = input.clone();
        changed.stories.pop();
        assert!(prepare(&f.conn, &changed)
            .unwrap_err()
            .contains("DENOMINATOR"));
        let mut changed = input.clone();
        changed.stories[1].story_id = "STORY-999".into();
        assert!(prepare(&f.conn, &changed)
            .unwrap_err()
            .contains("OUTSIDE_FEATURE"));
        let mut changed = input.clone();
        changed.project_id = "other".into();
        assert!(prepare(&f.conn, &changed)
            .unwrap_err()
            .contains("PROJECT_NOT_FOUND"));
        let mut changed = input;
        changed.stories[1].reason = None;
        assert!(prepare(&f.conn, &changed)
            .unwrap_err()
            .contains("REQUIRES_REASON"));
        let path = f.root.join(STORY);
        let unready = fs::read_to_string(&path)
            .unwrap()
            .replace("已就绪", "设计中");
        fs::write(path, unready).unwrap();
        f.commit();
        assert!(prepare(&f.conn, &f.input())
            .unwrap_err()
            .contains("STORY_NOT_READY"));
        f.assert_empty();
    }

    #[test]
    fn skipped_committed_plan_sources_cannot_shrink_the_denominator() {
        let f = Fixture::new("review:fixture");
        let original = f.input();
        let omitted = "docs/Plan/Story/STORY-002-test.md";
        let bytes = fs::read(f.root.join(omitted)).unwrap();
        f.git(&["update-index", "--skip-worktree", omitted]);
        fs::remove_file(f.root.join(omitted)).unwrap();
        assert_eq!(
            clean_baseline(&fs::canonicalize(&f.root).unwrap()).unwrap(),
            original.expected_baseline
        );
        let partial = f.preview();
        assert_eq!(partial.manifest.stories.len(), 1);
        assert!(partial
            .baseline_blocker
            .unwrap()
            .contains("SOURCE_SET_MISMATCH"));
        let mut forged = original.clone();
        forged.expected_source_hash = partial.manifest.manifest_hash;
        forged.stories.pop();
        assert!(prepare(&f.conn, &forged)
            .unwrap_err()
            .contains("SOURCE_SET_MISMATCH"));
        f.assert_empty();
        fs::write(f.root.join(omitted), bytes).unwrap();
        f.git(&["update-index", "--no-skip-worktree", omitted]);
        assert!(f.preview().baseline_blocker.is_none());
        let result = prepare(&f.conn, &original).unwrap();
        assert_eq!(result.package.stories.len(), 2);
    }

    #[test]
    fn hidden_nonexecuted_plan_bytes_are_checked_against_the_commit() {
        let f = Fixture::new("review:fixture");
        let original = f.input();
        let omitted = "docs/Plan/Story/STORY-002-test.md";
        f.git(&["update-index", "--assume-unchanged", omitted]);
        let changed = fs::read_to_string(f.root.join(omitted))
            .unwrap()
            .replace("FEAT-001", "FEAT-999");
        fs::write(f.root.join(omitted), changed).unwrap();
        assert_eq!(
            clean_baseline(&fs::canonicalize(&f.root).unwrap()).unwrap(),
            original.expected_baseline
        );
        let manifest = projects::compile_feature_manifest(&f.root, "FEAT-001").unwrap();
        assert_eq!(manifest.stories.len(), 1);
        let error =
            require_committed_sources(&f.root, &original.expected_baseline, &manifest).unwrap_err();
        assert!(error.contains("PLAN_SOURCE_NOT_AT_BASELINE"), "{error}");
        f.assert_empty();
    }

    #[test]
    fn recorded_request_is_readable_after_source_and_head_changes_without_new_writes() {
        let f = Fixture::new("review:fixture");
        let input = f.input();
        let first = prepare(&f.conn, &input).unwrap();
        let events = f.count("execution_event");
        fs::write(
            f.root.join(DESIGN),
            "# source changed after saved receipt\n",
        )
        .unwrap();
        f.commit();
        assert_ne!(
            clean_baseline(&fs::canonicalize(&f.root).unwrap()).unwrap(),
            input.expected_baseline
        );
        let late = prepare(&f.conn, &input).unwrap();
        assert_eq!(late.batch.id, first.batch.id);
        assert_eq!(late.package.id, first.package.id);
        assert_eq!(late.package.package_hash, first.package.package_hash);
        assert_eq!(f.count("execution_batch"), 1);
        assert_eq!(f.count("execution_event"), events);
        assert!(authority::validate_package(
            &f.conn,
            "p",
            &first.package.id,
            first.package.revision
        )
        .is_err());
        let mut conflict = input.clone();
        conflict.expected_baseline = clean_baseline(&fs::canonicalize(&f.root).unwrap()).unwrap();
        assert!(prepare(&f.conn, &conflict)
            .unwrap_err()
            .contains("摘要不一致"));
        let mut conflict = input.clone();
        conflict.scope_story_id = Some("STORY-002".into());
        assert!(prepare(&f.conn, &conflict)
            .unwrap_err()
            .contains("REQUEST_CONFLICT"));
        f.conn
            .execute(
                "UPDATE execution_obligation SET methodRef='review:changed'",
                [],
            )
            .unwrap();
        assert!(prepare(&f.conn, &input)
            .unwrap_err()
            .contains("PACKAGE_HASH_MISMATCH"));
        assert_eq!(f.count("execution_event"), events);
    }

    #[test]
    fn source_and_git_drift_are_independent_and_hidden_bytes_do_not_pass() {
        let f = Fixture::new("review:fixture");
        let input = f.input();
        let mut changed = input.clone();
        changed.expected_source_hash.clear();
        assert!(prepare(&f.conn, &changed)
            .unwrap_err()
            .contains("SOURCE_MANIFEST_CHANGED"));
        f.git(&["update-index", "--assume-unchanged", DESIGN]);
        fs::write(f.root.join(DESIGN), "# new bytes masked from status").unwrap();
        let p = f.preview();
        assert!(p
            .baseline_blocker
            .unwrap()
            .contains("SOURCE_NOT_AT_BASELINE"));
        changed.expected_source_hash = p.manifest.manifest_hash;
        assert!(prepare(&f.conn, &changed)
            .unwrap_err()
            .contains("SOURCE_NOT_AT_BASELINE"));
        f.git(&["update-index", "--no-assume-unchanged", DESIGN]);
        f.commit();
        assert!(prepare(&f.conn, &input)
            .unwrap_err()
            .contains("BASELINE_CHANGED"));
        let valid = f.input();
        let prepared = prepare(&f.conn, &valid).unwrap();
        let task = &prepared.batch.tasks[0];
        assert!(require_frozen_baseline(&f.conn, task, &valid.expected_baseline).is_ok());
        assert!(
            require_frozen_baseline(&f.conn, task, &input.expected_baseline)
                .unwrap_err()
                .contains("BASELINE_CHANGED")
        );
        fs::write(f.root.join(DESIGN), "# another clean revision").unwrap();
        f.commit();
        let mut new_request = f.input();
        new_request.request_id = "different-baseline-request".into();
        assert!(prepare(&f.conn, &new_request)
            .unwrap_err()
            .contains("STORY_ALREADY_ACTIVE"));
        assert_eq!(f.count("execution_batch"), 1);
    }

    #[test]
    fn plain_or_ambiguous_source_method_cannot_be_promoted() {
        let f = Fixture::new("manual review without typed ref");
        assert!(f
            .preview()
            .methods
            .iter()
            .all(|m| m.blocker == Some("VERIFICATION_METHOD_REQUIRES_TYPED_REF")));
        assert!(prepare(&f.conn, &f.input())
            .unwrap_err()
            .contains("REQUIRES_TYPED_REF"));
        let path = f.root.join(STORY);
        let story = fs::read_to_string(&path).unwrap();
        let json = story.lines().find(|line| line.starts_with("[{")).unwrap();
        let mut scenarios: Vec<serde_json::Value> = serde_json::from_str(json).unwrap();
        scenarios[0]["verification"]["method"] = "review:first".into();
        let mut conflict = scenarios[0].clone();
        conflict["id"] = "SC-STORY-001-02".into();
        conflict["verification"]["method"] = "manual:second".into();
        scenarios.push(conflict);
        fs::write(
            &path,
            story.replace(json, &serde_json::to_string(&scenarios).unwrap()),
        )
        .unwrap();
        f.commit();
        assert!(prepare(&f.conn, &f.input())
            .unwrap_err()
            .contains("VERIFICATION_METHOD_AMBIGUOUS"));
        assert_eq!(
            registered_method("visual:fixture", true),
            Some("DYNAMIC_VISUAL_METHOD_REQUIRED")
        );
        scenarios.truncate(1);
        let source = story
            .replace(json, &serde_json::to_string(&scenarios).unwrap())
            .replace("可观察结果", "UI-SCROLL-001 可观察结果");
        fs::write(path, source).unwrap();
        f.commit();
        assert!(prepare(&f.conn, &f.input())
            .unwrap_err()
            .contains("DYNAMIC_VISUAL_METHOD_REQUIRED"));
        f.assert_empty();
    }

    #[test]
    fn failure_after_batch_and_package_insert_rolls_back_everything() {
        let f = Fixture::new("review:fixture");
        let input = f.input();
        f.conn.execute_batch("CREATE TRIGGER mapping_failure BEFORE INSERT ON execution_obligation_mapping BEGIN SELECT RAISE(ABORT, 'injected mapping failure'); END;").unwrap();
        assert!(prepare(&f.conn, &input)
            .unwrap_err()
            .contains("injected mapping failure"));
        f.assert_empty();
        f.conn
            .execute_batch("DROP TRIGGER mapping_failure;")
            .unwrap();
        assert!(prepare(&f.conn, &input).unwrap().package.coverage.ready);
    }

    #[test]
    fn source_dependencies_compile_to_exact_edges_and_preserve_receipt_graph() {
        let f = Fixture::new("review:fixture");
        f.set_dependency("STORY-002", "STORY-001", "build.output", None);
        let mut input = f.input();
        input.scope_story_id = None;
        input.stories[1].disposition = "execute".into();
        input.stories[1].reason = None;

        let manifest = projects::compile_feature_manifest(&f.root, "FEAT-001").unwrap();
        let decisions: BTreeMap<_, _> = input
            .stories
            .iter()
            .map(|decision| (decision.story_id.as_str(), decision))
            .collect();
        assert_eq!(
            serde_json::to_value(derive_dependencies(&manifest, &decisions).unwrap()).unwrap(),
            serde_json::json!([{
                "successorStoryId": "STORY-002",
                "predecessorStoryId": "STORY-001",
                "requiredArtifactKey": "build.output",
                "expectedRevision": null
            }])
        );
        let saved = prepare(&f.conn, &input).unwrap();
        assert_eq!(saved.batch.dependencies.len(), 1);
        assert_eq!(prepare(&f.conn, &input).unwrap().batch.id, saved.batch.id);
        f.conn
            .execute("DELETE FROM execution_dependency", [])
            .unwrap();
        assert!(prepare(&f.conn, &input)
            .unwrap_err()
            .contains("DISPATCH_DEPENDENCIES_CHANGED"));
    }

    #[test]
    fn dependencies_reject_missing_foreign_or_deferred_predecessors_and_cycles() {
        let f = Fixture::new("review:fixture");
        f.set_dependency("STORY-002", "STORY-999", "build.output", None);
        let mut input = f.input();
        input.scope_story_id = None;
        input.stories[1].disposition = "execute".into();
        input.stories[1].reason = None;
        let error = prepare(&f.conn, &input).unwrap_err();
        assert!(
            error.contains("DISPATCH_DEPENDENCY_PRODUCER_SOURCE_MISSING"),
            "{error}"
        );
        f.assert_empty();

        let f = Fixture::new("review:fixture");
        f.set_dependency("STORY-002", "STORY-001", "build.output", None);
        let mut input = f.input();
        input.scope_story_id = None;
        input.stories[0].disposition = "deferred".into();
        input.stories[0].reason = Some("前置任务本次不执行".into());
        input.stories[1].disposition = "execute".into();
        input.stories[1].reason = None;
        let error = prepare(&f.conn, &input).unwrap_err();
        assert!(error.contains("PUBLISHED_SELECTION_MISSING"), "{error}");
        f.assert_empty();

        let f = Fixture::new("review:fixture");
        f.set_dependency("STORY-002", "STORY-001", "build.output", None);
        f.set_dependency("STORY-001", "STORY-002", "build.output", None);
        let input = f.input();
        let error = prepare(&f.conn, &input).unwrap_err();
        assert!(error.contains("DISPATCH_DEPENDENCY_CYCLE"), "{error}");
        f.assert_empty();
    }

    #[test]
    fn explicit_expected_revision_is_preserved_but_unverified_predecessor_cannot_claim() {
        let f = Fixture::new("review:fixture");
        let mut input = f.input();
        let revision = format!("sha256:{}", "a".repeat(64));
        f.set_dependency("STORY-002", "STORY-001", "build.output", Some(&revision));
        input.scope_story_id = None;
        input.stories[1].disposition = "execute".into();
        input.stories[1].reason = None;
        let manifest = projects::compile_feature_manifest(&f.root, "FEAT-001").unwrap();
        assert!(manifest.ready);
        input.expected_source_hash = manifest.manifest_hash;
        input.expected_baseline = clean_baseline(&fs::canonicalize(&f.root).unwrap()).unwrap();
        let saved = prepare(&f.conn, &input).unwrap();
        assert_eq!(
            saved.batch.dependencies[0].expected_revision.as_deref(),
            Some(revision.as_str())
        );
        let consumer = saved
            .batch
            .tasks
            .iter()
            .find(|task| task.story_id == "STORY-002")
            .unwrap();
        assert!(claim_task(
            &f.conn,
            "p",
            &consumer.id,
            "fixture",
            consumer.revision,
            60000,
            "fixture"
        )
        .is_err());
    }

    #[test]
    fn managed_receipt_and_confirmation_reject_injected_dependencies_without_rewriting() {
        let f = Fixture::new("review:fixture");
        let mut input = f.input();
        input.scope_story_id = None;
        input.stories[1].disposition = "execute".into();
        input.stories[1].reason = None;
        let first = prepare(&f.conn, &input).unwrap();
        let events = f.count("execution_event");
        let task = &first.batch.tasks[0].id;
        let predecessor = &first.batch.tasks[1].id;
        f.conn.execute(
            "INSERT INTO execution_dependency (id,projectId,predecessorTaskId,successorTaskId,requiredArtifactKey,gateState,createdAt) VALUES('injected','p',?1,?2,'forged.output','waiting',1)",
            rusqlite::params![predecessor, task],
        ).unwrap();
        assert!(prepare(&f.conn, &input)
            .unwrap_err()
            .contains("DISPATCH_DEPENDENCIES_CHANGED"));
        assert!(super::super::confirm_task_package(
            &f.conn,
            "p",
            task,
            &first.package.id,
            first.package.revision,
            &first.package.package_hash,
        )
        .is_err());
        assert_eq!(f.count("execution_dependency"), 1);
        assert_eq!(f.count("execution_batch"), 1);
        assert_eq!(f.count("execution_event"), events);
        assert_eq!(
            read_package(&f.conn, "p", &first.package.id, first.package.revision)
                .unwrap()
                .state,
            "prepared"
        );
    }

    #[test]
    fn cross_scenario_duplicate_dependencies_are_rejected_even_for_deferred_stories() {
        let f = Fixture::new("review:fixture");
        f.set_dependency("STORY-002", "STORY-001", "build.output", None);
        let path = f.root.join("docs/Plan/Story/STORY-002-test.md");
        let source = fs::read_to_string(&path).unwrap();
        let scenario_line = source.lines().find(|line| line.starts_with("[{")).unwrap();
        let mut scenarios: Vec<serde_json::Value> = serde_json::from_str(scenario_line).unwrap();
        let mut second = scenarios[0].clone();
        second["id"] = "SC-STORY-002-02".into();
        scenarios.push(second);
        fs::write(
            path,
            source.replace(scenario_line, &serde_json::to_string(&scenarios).unwrap()),
        )
        .unwrap();
        f.commit();
        let error = prepare(&f.conn, &f.input()).unwrap_err();
        assert!(error.contains("DISPATCH_DEPENDENCY_DUPLICATE"), "{error}");
        f.assert_empty();
    }

    #[test]
    fn caller_cannot_supply_dependency_edges_and_authoritative_empty_graph_remains_valid() {
        let f = Fixture::new("review:fixture");
        let input = f.input();
        let mut forged = serde_json::to_value(&input).unwrap();
        forged["dependencies"] = serde_json::json!([]);
        assert!(serde_json::from_value::<PrepareDispatchInput>(forged).is_err());
        let mut manifest = projects::compile_feature_manifest(&f.root, "FEAT-001").unwrap();
        let decisions: BTreeMap<_, _> = input
            .stories
            .iter()
            .map(|s| (s.story_id.as_str(), s))
            .collect();
        assert!(derive_dependencies(&manifest, &decisions)
            .unwrap()
            .is_empty());
        manifest.ready = false;
        assert!(derive_dependencies(&manifest, &decisions)
            .unwrap_err()
            .contains("DISPATCH_DEPENDENCY_MANIFEST_NOT_READY"));
        assert!(prepare(&f.conn, &input)
            .unwrap()
            .batch
            .dependencies
            .is_empty());
    }
}
