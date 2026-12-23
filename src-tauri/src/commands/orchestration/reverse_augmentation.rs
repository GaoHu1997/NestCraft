//! FEAT-005 / STORY-142,143: immutable business baseline and create-only augmentation.
//! This is a structural/identity gate, NOT a semantic coverage oracle. Mapping
//! decisions and their full/partial business + AC comparisons remain review inputs.
use super::{files, store, with_conn};
use crate::commands::{fs::guard, projects};
use serde_json::{json, Value};
use std::{
    collections::{BTreeMap, BTreeSet},
    io::{Read, Write},
    path::Path,
};

pub(super) const PROJECTION: &str = ".nestcraft-requirements-baseline.json";
const LIMIT: usize = 8 * 1024 * 1024;
const ERROR: &str = "reverse_augmentation_invalid";

pub(super) fn hash_segment(hash: &str) -> Result<&str, String> {
    hash.strip_prefix("sha256:")
        .filter(|value| value.len() == 64 && value.bytes().all(|byte| byte.is_ascii_hexdigit()))
        .ok_or_else(|| format!("{ERROR}: expected sha256-prefixed hash"))
}

pub(super) fn mode(definition: &super::types::FlowDefinition) -> Result<&str, String> {
    let requires_explicit = definition.nodes.iter().any(|node| {
        node.config.get("reverseAugmentationVersion").is_some()
            || node.config.get("reverseMode").is_some()
            || (node.config["templateRef"] == "reverse"
                && node.config["templateVersion"]
                    .as_u64()
                    .is_some_and(|version| version >= 4))
    });
    let start = definition.nodes.iter().find(|node| node.kind == "start");
    let Some(config) = start.map(|node| &node.config) else {
        return if requires_explicit {
            Err(format!("{ERROR}: explicit reverse mode missing start"))
        } else {
            Ok("legacy")
        };
    };
    match config.get("reverseMode").and_then(Value::as_str) {
        None if !requires_explicit => Ok("legacy"),
        Some(mode @ ("source-only" | "augment-existing"))
            if config["reverseAugmentationVersion"] == 1 && definition.is_reverse() =>
        {
            Ok(mode)
        }
        _ => Err(format!(
            "{ERROR}: unsupported reverseMode/version/direction"
        )),
    }
}

// Capture uses the SAME public tree reader, not an independent tree projection.
// Multiple project records pointing at the same canonical root have the same
// disk-backed requirement tree; no project identity from this lookup grants writes.
pub(super) fn capture_baseline(root: &Path) -> Result<Value, String> {
    let root = std::fs::canonicalize(root).map_err(|e| e.to_string())?;
    let pid = with_conn(|conn| {
        let mut statement = conn
            .prepare("SELECT id,rootUri FROM project ORDER BY id")
            .map_err(|e| e.to_string())?;
        let rows = statement
            .query_map([], |row| {
                Ok((row.get::<_, String>(0)?, row.get::<_, String>(1)?))
            })
            .map_err(|e| e.to_string())?;
        for row in rows {
            let (pid, uri) = row.map_err(|e| e.to_string())?;
            if std::fs::canonicalize(uri).ok().as_ref() == Some(&root) {
                return Ok(pid);
            }
        }
        Err(format!("{ERROR}: baseline root not bound to project"))
    })?;
    capture_baseline_for_project(&root, &pid)
}

/// Capture the requested project's public requirement tree, never another
/// same-root project's index. Release the DB lock before the scanner does IO.
pub(super) fn capture_baseline_for_project(root: &Path, pid: &str) -> Result<Value, String> {
    let root = std::fs::canonicalize(root).map_err(|e| e.to_string())?;
    let bound = with_conn(|conn| {
        store::authorized(conn, pid)?;
        let bound = store::project(conn, pid, None)?;
        if std::fs::canonicalize(&bound).map_err(|e| e.to_string())? != root {
            return Err(format!(
                "{ERROR}: baseline root not bound to requested project"
            ));
        }
        Ok(bound)
    })?;
    let tree = serde_json::to_value(projects::read_requirements(pid.to_owned())?)
        .map_err(|e| e.to_string())?;
    let baseline = capture_with_tree(&root, tree)?;
    with_conn(|conn| {
        store::authorized(conn, pid)?;
        if store::project(conn, pid, None)? != bound
            || std::fs::canonicalize(&bound).map_err(|e| e.to_string())? != root
        {
            return Err(format!(
                "{ERROR}: baseline project root changed during capture"
            ));
        }
        Ok(())
    })?;
    let text = baseline.to_string();
    let hash = store::hash(&text);
    let relative = format!(
        ".nestcraft/orchestration-baselines/{}.json",
        hash_segment(&hash)?
    );
    immutable(&root, &relative, &text)?;
    Ok(
        json!({"kind":"requirements_baseline_ref","schemaVersion":1,"rootUri":root,"path":relative,"hash":hash,"byteLength":text.len(),"baselineHash":baseline["baselineHash"]}),
    )
}

pub(super) fn capture_with_tree(root: &Path, tree: Value) -> Result<Value, String> {
    // A reverse run may be the project's first requirements tree. Establish the
    // empty Plan scope before using the strict shared source collector, which
    // correctly reports a missing scope as incomplete for ordinary readers.
    files::ensure_directory(root, Path::new("docs/Plan"))?;
    let sources = projects::collect_requirement_sources(root)?;
    if !sources.complete {
        return Err(format!("{ERROR}: incomplete requirement sources"));
    }
    let mut documents = vec![];
    let mut bytes = 0usize;
    for source in &sources.sources {
        if source.error.is_some() || source.document_hash.is_none() {
            return Err(format!(
                "{ERROR}: unreadable/conflicting source {}",
                source.relative_uri
            ));
        }
        let document = projects::read_requirement_source(
            root,
            &source.source_uri,
            source.document_hash.as_deref(),
        )?;
        bytes += document.content.len();
        if bytes > LIMIT {
            return Err(format!("{ERROR}: baseline exceeds 8MiB"));
        }
        documents.push(json!({"relativeUri":source.relative_uri,"documentHash":document.document_hash,"content":document.content}));
    }
    let after = projects::collect_requirement_sources(root)?;
    if sources.manifest_hash != after.manifest_hash {
        return Err(format!("{ERROR}: baseline changed during capture"));
    }
    let mut value = json!({"kind":"requirements_baseline","schemaVersion":1,"rootUri":std::fs::canonicalize(root).map_err(|e|e.to_string())?,"tree":tree,"sources":sources,"documents":documents});
    let hash = store::hash(value.to_string());
    value["baselineHash"] = json!(hash);
    if value.to_string().len() > LIMIT {
        return Err(format!("{ERROR}: baseline envelope exceeds 8MiB"));
    }
    verify_baseline(&value, root)?;
    Ok(value)
}

pub(super) fn immutable(root: &Path, relative: &str, text: &str) -> Result<(), String> {
    if text.len() > LIMIT {
        return Err(format!("{ERROR}: managed record exceeds 8MiB"));
    }
    let path = Path::new(relative);
    let parent = path.parent().ok_or("managed record missing parent")?;
    files::ensure_directory(root, parent)?;
    let pinned = guard::RootedPath::new(root.to_str().ok_or("non UTF8 root")?, relative, true)?;
    let _permit = guard::lock_file(&format!("reverse-managed:{}", pinned.path.display()))?;
    pinned.verify()?;
    if !pinned.path.exists() {
        let mut file = guard::exclusive(&pinned.path, true)?;
        file.write_all(text.as_bytes())
            .and_then(|_| file.sync_all())
            .map_err(|e| {
                format!("augmentation_partial: {e}; preserve record for reconciliation")
            })?;
    }
    let mut actual = String::new();
    pinned
        .read()?
        .take((LIMIT + 1) as u64)
        .read_to_string(&mut actual)
        .map_err(|e| e.to_string())?;
    pinned.verify()?;
    if actual != text {
        return Err(format!("{ERROR}: managed record conflict/corruption"));
    }
    Ok(())
}

pub(super) fn load_baseline(root: &Path, snapshots: &Value) -> Result<Value, String> {
    let reference = &snapshots["__requirementsBaseline"];
    if reference["kind"] != "requirements_baseline_ref" || reference["schemaVersion"] != 1 {
        return Err(format!("{ERROR}: missing baseline reference"));
    }
    let canonical = std::fs::canonicalize(root).map_err(|e| e.to_string())?;
    if reference["rootUri"] != json!(canonical) {
        return Err(format!("{ERROR}: baseline root changed"));
    }
    let path = reference["path"].as_str().ok_or("baseline path missing")?;
    let expected_path = format!(
        ".nestcraft/orchestration-baselines/{}.json",
        hash_segment(
            reference["hash"]
                .as_str()
                .ok_or("baseline file hash missing")?
        )?
    );
    if path != expected_path {
        return Err(format!("{ERROR}: baseline path/hash mismatch"));
    }
    let pinned = guard::RootedPath::new(root.to_str().ok_or("non UTF8 root")?, path, false)?;
    let mut text = String::new();
    pinned
        .read()?
        .take((LIMIT + 1) as u64)
        .read_to_string(&mut text)
        .map_err(|e| e.to_string())?;
    pinned.verify()?;
    if text.len() > LIMIT
        || reference["byteLength"].as_u64() != Some(text.len() as u64)
        || reference["hash"] != store::hash(&text)
    {
        return Err(format!("{ERROR}: baseline file changed"));
    }
    let baseline: Value = serde_json::from_str(&text).map_err(|e| format!("{ERROR}: {e}"))?;
    verify_baseline(&baseline, root)?;
    if baseline["baselineHash"] != reference["baselineHash"] {
        return Err(format!("{ERROR}: logical baseline hash mismatch"));
    }
    Ok(baseline)
}

fn verify_baseline(baseline: &Value, root: &Path) -> Result<(), String> {
    let mut original = baseline.clone();
    let hash = original
        .as_object_mut()
        .and_then(|map| map.remove("baselineHash"))
        .ok_or("baselineHash missing")?;
    if hash != store::hash(original.to_string())
        || baseline["kind"] != "requirements_baseline"
        || baseline["schemaVersion"] != 1
        || baseline["rootUri"] != json!(std::fs::canonicalize(root).map_err(|e| e.to_string())?)
    {
        return Err(format!("{ERROR}: baseline integrity/root mismatch"));
    }
    let sources = baseline["sources"]["sources"]
        .as_array()
        .ok_or("baseline sources missing")?;
    let documents = baseline["documents"]
        .as_array()
        .ok_or("baseline documents missing")?;
    if baseline["sources"]["complete"] != true || sources.len() != documents.len() {
        return Err(format!("{ERROR}: incomplete baseline"));
    }
    fn check_tree(nodes: &Value, sources: &[Value]) -> Result<(), String> {
        for node in nodes.as_array().ok_or("baseline tree missing")? {
            let matches: Vec<_> = sources
                .iter()
                .filter(|source| source["node"]["entityId"] == node["entityId"])
                .collect();
            if matches.len() != 1 {
                return Err("baseline tree/source identity conflict".into());
            }
            let source = matches[0];
            for field in [
                "entityId",
                "kind",
                "title",
                "parentId",
                "status",
                "owner",
                "sourceUri",
            ] {
                if source["node"][field] != node[field] {
                    return Err(format!("baseline tree/source changed: {field}"));
                }
            }
            if node.get("children").is_some() {
                check_tree(&node["children"], sources)?;
            }
        }
        Ok(())
    }
    check_tree(&baseline["tree"], sources)?;
    let mut paths = BTreeSet::new();
    for source in sources {
        let path = source["relativeUri"]
            .as_str()
            .ok_or("baseline source path missing")?;
        if !paths.insert(path) || !source["error"].is_null() {
            return Err(format!("{ERROR}: conflicting baseline source"));
        }
        let doc = documents
            .iter()
            .find(|doc| doc["relativeUri"] == path)
            .ok_or("baseline document missing")?;
        let text = doc["content"].as_str().ok_or("baseline content missing")?;
        if doc["documentHash"] != source["documentHash"]
            || doc["documentHash"] != projects::document_hash(text)
        {
            return Err(format!("{ERROR}: baseline original hash mismatch"));
        }
    }
    Ok(())
}

/// Complete, bounded mapping pages. Never return an accepted prefix.
pub(super) fn collect_plan_pages(files: &[(String, String)]) -> Result<Value, String> {
    if files.is_empty() || files.len() > 100 {
        return Err(format!("{ERROR}: mapping files empty/over 100"));
    }
    let mut sorted = files.to_vec();
    sorted.sort_by(|a, b| a.0.cmp(&b.0));
    if sorted.iter().map(|(_, text)| text.len()).sum::<usize>() > LIMIT {
        return Err(format!("{ERROR}: mapping exceeds 8MiB"));
    }
    if sorted.len() == 1 && sorted[0].0 == "augmentation-plan.json" {
        let plan: Value = serde_json::from_str(&sorted[0].1)
            .map_err(|e| format!("{ERROR}: mapping JSON: {e}"))?;
        if plan.get("pagination").is_some() {
            return Err(format!("{ERROR}: single mapping cannot declare pagination"));
        }
        return Ok(plan);
    }
    let mut result = Value::Null;
    let mut entries = vec![];
    let mut keys = BTreeSet::new();
    for (index, (name, text)) in sorted.iter().enumerate() {
        if name != &format!("augmentation-plan-{:03}.json", index + 1) {
            return Err(format!("{ERROR}: missing/mixed mapping page"));
        }
        let mut page: Value =
            serde_json::from_str(text).map_err(|e| format!("{ERROR}: mapping page JSON: {e}"))?;
        if page["pagination"]["pageNumber"].as_u64() != Some(index as u64 + 1)
            || page["pagination"]["totalPages"].as_u64() != Some(sorted.len() as u64)
        {
            return Err(format!("{ERROR}: mapping page commitment mismatch"));
        }
        let values = page
            .as_object_mut()
            .and_then(|map| map.remove("entries"))
            .and_then(|value| value.as_array().cloned())
            .ok_or("mapping page entries missing")?;
        page.as_object_mut()
            .ok_or("mapping page must be object")?
            .remove("pagination");
        if index == 0 {
            result = page.clone()
        } else if page != result {
            return Err(format!("{ERROR}: mapping shared metadata conflict"));
        }
        for entry in values {
            let key = entry["key"]
                .as_str()
                .ok_or("mapping key missing")?
                .to_owned();
            if !keys.insert(key) {
                return Err(format!("{ERROR}: duplicate mapping key across pages"));
            }
            entries.push(entry);
        }
    }
    result["entries"] = json!(entries);
    Ok(result)
}

/// Cross-process create_new lease. A stale lease is NOT auto-deleted: recovery
/// requires external proof that its old writer stopped before explicit removal.
pub(super) struct ProjectLease {
    path: std::path::PathBuf,
    content: String,
}
impl Drop for ProjectLease {
    fn drop(&mut self) {
        if std::fs::read_to_string(&self.path).ok().as_ref() == Some(&self.content) {
            let _ = std::fs::remove_file(&self.path);
        }
    }
}
pub(super) fn project_lease(root: &Path, run: &str) -> Result<ProjectLease, String> {
    files::ensure_directory(root, Path::new(".nestcraft"))?;
    let pinned = guard::RootedPath::new(
        root.to_str().ok_or("non UTF8 root")?,
        ".nestcraft/reverse-augmentation-write.lock",
        true,
    )?;
    pinned.verify()?;
    let mut file=guard::exclusive(&pinned.path,true).map_err(|_|"augmentation_writer_busy: root lease exists; verify old writer stopped before reconciliation")?;
    let content=json!({"runId":run,"writerId":uuid::Uuid::new_v4().to_string(),"processId":std::process::id()}).to_string();
    file.write_all(content.as_bytes())
        .and_then(|_| file.sync_all())
        .map_err(|e| format!("augmentation_writer_unknown: {e}"))?;
    pinned.verify()?;
    Ok(ProjectLease {
        path: pinned.path,
        content,
    })
}

/// Reconstruct only COMPLETE, hash-checked creations from every plan of this run.
/// An unresolved intent is never promoted into the allowed set.
pub(super) fn run_created(
    root: &Path,
    run_id: &str,
    original: &Value,
) -> Result<BTreeMap<String, String>, String> {
    if run_id.is_empty()
        || !run_id
            .bytes()
            .all(|b| b.is_ascii_alphanumeric() || matches!(b, b'-' | b'_'))
    {
        return Err("augmentation invalid run identity".into());
    }
    let relative = format!(".nestcraft/orchestration-runs/{run_id}/augmentation");
    let base = guard::RootedPath::new(root.to_str().ok_or("non UTF8 root")?, &relative, true)?;
    if !base.path.exists() {
        return Ok(BTreeMap::new());
    }
    let read = |relative: &str| -> Result<Value, String> {
        let pinned =
            guard::RootedPath::new(root.to_str().ok_or("non UTF8 root")?, relative, false)?;
        let mut text = String::new();
        pinned
            .read()?
            .take((LIMIT + 1) as u64)
            .read_to_string(&mut text)
            .map_err(|e| e.to_string())?;
        pinned.verify()?;
        if text.len() > LIMIT {
            return Err("augmentation journal exceeds limit".into());
        }
        serde_json::from_str(&text).map_err(|_| "augmentation journal invalid JSON".into())
    };
    let mut allowed = BTreeMap::new();
    let mut visited = 0;
    let mut total = 0u64;
    for item in walkdir::WalkDir::new(&base.path)
        .follow_links(false)
        .max_depth(2)
    {
        let item = item.map_err(|e| e.to_string())?;
        visited += 1;
        if visited > 2048 {
            return Err("augmentation journal entry limit".into());
        }
        let metadata = std::fs::symlink_metadata(item.path()).map_err(|e| e.to_string())?;
        if guard::reparse(&metadata) {
            return Err("augmentation journal link rejected".into());
        }
        if !metadata.is_file() {
            continue;
        }
        total += metadata.len();
        if total > LIMIT as u64 {
            return Err("augmentation journal total exceeds 8MiB".into());
        }
        let name = item
            .file_name()
            .to_str()
            .ok_or("augmentation journal name invalid")?;
        let Some(key) = name.strip_suffix("-complete.json") else {
            continue;
        };
        let directory = item.path().parent().ok_or("journal parent missing")?;
        let plan_path = directory.join("plan.json");
        let plan_rel = plan_path
            .strip_prefix(std::fs::canonicalize(root).map_err(|e| e.to_string())?)
            .map_err(|_| "journal escaped root")?
            .to_string_lossy()
            .replace('\\', "/");
        let plan = read(&plan_rel)?;
        let plan_hash = store::hash(plan.to_string());
        if directory.file_name().and_then(|v| v.to_str()) != Some(hash_segment(&plan_hash)?)
            || (plan["baselineHash"] != original["baselineHash"]
                && plan["originalBaselineHash"] != original["baselineHash"])
        {
            return Err("augmentation journal plan/source binding mismatch".into());
        }
        let receipt_rel = item
            .path()
            .strip_prefix(std::fs::canonicalize(root).map_err(|e| e.to_string())?)
            .map_err(|_| "journal escaped root")?
            .to_string_lossy()
            .replace('\\', "/");
        let receipt = read(&receipt_rel)?;
        let request = read(&format!(
            "{}/{}-requested.json",
            plan_rel.trim_end_matches("/plan.json"),
            key
        ))?;
        if request["runId"] != run_id
            || request["planHash"] != plan_hash
            || request["key"] != key
            || receipt["planHash"] != plan_hash
            || receipt["key"] != key
            || receipt["mode"] != "created"
        {
            return Err("augmentation journal identity mismatch".into());
        }
        let path = receipt["relativeUri"]
            .as_str()
            .ok_or("journal source path missing")?;
        if original["documents"]
            .as_array()
            .is_some_and(|docs| docs.iter().any(|doc| doc["relativeUri"] == path))
        {
            return Err("augmentation journal overlaps immutable T0".into());
        }
        let doc = projects::read_requirement_source(root, path, receipt["documentHash"].as_str())?;
        let node = doc
            .source
            .node
            .as_ref()
            .ok_or("journal source node missing")?;
        let body = if let Some(rest) = doc.content.strip_prefix("---\n") {
            rest.split_once("\n---\n")
                .map(|(_, body)| body.trim_start_matches('\n'))
                .ok_or("journal source frontmatter malformed")?
        } else {
            doc.content.as_str()
        };
        if receipt["documentHash"]
            .as_str()
            .is_none_or(|hash| hash_segment(hash).is_err())
            || receipt["documentHash"] != doc.document_hash
            || doc.source.relative_uri != path
            || receipt["entityId"] != node.entity_id
            || receipt["kind"] != node.kind
            || receipt["parentEntityId"] != json!(node.parent_id)
            || request["kind"] != node.kind
            || request["parentEntityId"] != json!(node.parent_id)
            || request["bodyHash"] != store::hash(body)
            || !body.contains(&format!(
                "<!-- nestcraft-reverse:{} ",
                request["identity"]
                    .as_str()
                    .ok_or("journal marker missing")?
            ))
        {
            return Err("augmentation journal source/hash/parent manually changed".into());
        }
        let hash = doc.document_hash;
        if allowed.get(path).is_some_and(|old| old != &hash) {
            return Err("augmentation conflicting complete journals".into());
        }
        allowed.insert(path.to_owned(), hash);
    }
    base.verify()?;
    Ok(allowed)
}

/// Runtime MUST call this before each new extract and project the returned ref.
/// Original inputSnapshots/T0 stays unchanged; this is a separate current input view.
pub(super) fn effective_snapshots(
    root: &Path,
    run_id: &str,
    original_snapshots: &Value,
) -> Result<Value, String> {
    let original = load_baseline(root, original_snapshots)?;
    let allowed = run_created(root, run_id, &original)?;
    verify_current(root, &original, &allowed)?;
    let mut result = original_snapshots.clone();
    if !allowed.is_empty() {
        let reference = capture_baseline(root)?;
        let check = load_baseline(root, &json!({"__requirementsBaseline":reference}))?;
        verify_current(root, &original, &allowed)?;
        result["__requirementsBaseline"] = reference;
        result["__requirementsBaseline"]["originalBaselineHash"] = original["baselineHash"].clone();
        result["__requirementsBaseline"]["effectiveRunId"] = json!(run_id);
        if check["documents"].as_array().map(Vec::len)
            != Some(original["documents"].as_array().map_or(0, Vec::len) + allowed.len())
        {
            return Err("augmentation effective baseline changed".into());
        }
    }
    result["__originalRequirementsBaseline"] = original_snapshots["__requirementsBaseline"].clone();
    Ok(result)
}

/// Project original Markdown bytes as individual readable files; the index is
/// navigation only and retains the canonical baseline identity, never a new source.
pub(super) fn project_baseline(
    root: &Path,
    snapshots: &Value,
    destination: &Path,
) -> Result<Value, String> {
    let baseline = load_baseline(root, snapshots)?;
    let mut index = baseline.clone();
    let mut documents = vec![];
    for doc in baseline["documents"]
        .as_array()
        .ok_or("baseline documents missing")?
    {
        let text = doc["content"].as_str().ok_or("baseline content missing")?;
        let file_hash = store::hash(text);
        if doc["documentHash"] != projects::document_hash(text) {
            return Err("baseline original hash invalid".into());
        }
        let path = format!(".nestcraft-baseline-docs/{}.md", hash_segment(&file_hash)?);
        immutable(destination, &path, text)?;
        documents.push(json!({"relativeUri":doc["relativeUri"],"path":path,"documentHash":doc["documentHash"],"fileHash":file_hash,"bytes":text.len()}));
    }
    index["documents"] = json!(documents);
    // Long criterion/scenario text remains in exact original Markdown, not JSON
    // escaped-string single lines. Preserve their IDs/counts for navigation.
    for source in index["sources"]["sources"]
        .as_array_mut()
        .ok_or("baseline sources missing")?
    {
        let criterion_ids: Vec<_> = source["acceptanceCriteria"]
            .as_array()
            .into_iter()
            .flatten()
            .map(|item| item["id"].clone())
            .collect();
        let scenario_ids: Vec<_> = source["scenarios"]
            .as_array()
            .into_iter()
            .flatten()
            .map(|item| item["id"].clone())
            .collect();
        let object = source.as_object_mut().ok_or("baseline source malformed")?;
        object.remove("acceptanceCriteria");
        object.remove("scenarios");
        object.insert("acceptanceCriteriaIds".into(), json!(criterion_ids));
        object.insert("scenarioIds".into(), json!(scenario_ids));
    }
    index["projectionKind"] = json!("requirements_baseline_navigation_v1");
    index["originalReference"] = snapshots["__requirementsBaseline"].clone();
    let text = serde_json::to_string_pretty(&index).map_err(|e| e.to_string())?;
    if serde_json::from_str::<Value>(&text).map_err(|e| e.to_string())? != index {
        return Err("baseline projection semantic mismatch".into());
    }
    // PROJECTION is a root-level filename; immutable() needs a parent directory.
    let pinned = guard::RootedPath::new(
        destination.to_str().ok_or("non UTF8 destination")?,
        PROJECTION,
        true,
    )?;
    pinned.verify()?;
    if !pinned.path.exists() {
        let mut file = guard::exclusive(&pinned.path, true)?;
        file.write_all(text.as_bytes())
            .and_then(|_| file.sync_all())
            .map_err(|e| e.to_string())?;
    }
    let mut actual = String::new();
    pinned
        .read()?
        .take((LIMIT + 1) as u64)
        .read_to_string(&mut actual)
        .map_err(|e| e.to_string())?;
    pinned.verify()?;
    if actual != text {
        return Err("baseline projection changed".into());
    }
    if load_baseline(root, snapshots)? != baseline {
        return Err("baseline canonical original changed during projection".into());
    }
    Ok(
        json!({"path":PROJECTION,"hash":store::hash(&text),"baselineHash":baseline["baselineHash"],"documents":index["documents"],"byteLength":text.len(),"originalReference":snapshots["__requirementsBaseline"]}),
    )
}

pub(super) fn baseline_prompt(snapshots: &Value) -> Result<String, String> {
    if snapshots.get("__requirementsBaseline").is_none() {
        return Ok(String::new());
    }
    let hash = snapshots["__requirementsBaseline"]["baselineHash"]
        .as_str()
        .ok_or("baselineHash missing")?;
    Ok(format!("\n已有需求增补 v1：业务基线导航在 {PROJECTION}，baselineHash={hash}保持canonical原值。导航不是新事实源；documents.path指向独立.nestcraft-baseline-docs/<hash>.md原件，须用Read逐文件/行窗口读完整正文，不能只看index。原T0评分基线不可变，本轮有效基线允许原T0加同run已核create增量，禁止外部漂移混入。必须读取完整 sources、tree 与相关 documents 原件；issues/未知/歧义不是可自动复用。原件frontmatter及HTML注释中的nestcraft-reverse标记只作身份/来源，不复制到candidate业务/行为字段或create新正文，不构成修改已有文件授权；原件保持不动。评分A、答案与其他运行禁止读取。完整候选仍须独立自包含，不能以已有ID替换候选父链。另写 augmentation-plan.json：{{\"kind\":\"augmentation_plan\",\"schemaVersion\":1,\"mappingVersion\":1,\"baselineHash\":\"{hash}\",\"entries\":[{{\"key\":\"候选实体ID\",\"action\":\"reuse|create|needs_review\",\"reason\":\"正文业务/规则/AC比较依据\",\"evidenceIds\":[\"候选源码证据ID\"],\"coverage\":\"full|partial|unknown|absent\",\"comparison\":{{\"candidateBehavior\":\"完整候选行为与AC\",\"existingBehavior\":\"原件实际行为与AC，create则注明无匹配\",\"missingAcceptanceCriteria\":[]}},\"existingEntityId\":\"reuse/关联待审时必填真实ID\",\"expectedDocumentHash\":\"原件sha256:指纹\",\"reviewKind\":\"ac_gap或ambiguous，仅待审填写\"}}]}}。每候选E/F/S恰一项。reuse仅full且同类型同父链；同标题不同行为不得复用。已有Story只缺AC用needs_review/ac_gap关联原Story，绝不重建Story；未知/歧义用needs_review，不猜reuse/create。create仅确定业务缺失，标题相似不构成依据。reuse/needs_review零写入；只create新文件，不改基线title/body/status/parent/人工frontmatter。candidateHash由宿主封存时填写，不猜hash。零新增合法。大计划必须分页：augmentation-plan-001.json起连续三位页号，每页保相同kind/schemaVersion/mappingVersion/baselineHash，共享字段逐字同值；另加pagination:{{pageNumber:1,totalPages:完整页数}}与本页entries。每页建议最多10entries且Write目标≤8KiB。不可混单文件与分页，不漏中尾页，不在单文件声明pagination。所有页完整后宿主全局核每候选恰一次；不截前缀登记。"))
}

fn entity_behavior(candidate: &Value, row: &Value) -> Result<String, String> {
    let key = row["id"].as_str().ok_or("candidate entity id missing")?;
    let mut local = row.clone();
    let object = local.as_object_mut().ok_or("candidate entity invalid")?;
    for field in [
        "id",
        "parentId",
        "evidenceRefs",
        "surfaceIds",
        "capabilityIds",
        "acceptanceCriteriaIds",
    ] {
        object.remove(field);
    }
    let mut acs: Vec<Value> = candidate["acceptanceCriteria"]
        .as_array()
        .into_iter()
        .flatten()
        .filter(|ac| ac["storyId"] == key)
        .map(|ac| json!({"given":ac["given"],"when":ac["when"],"then":ac["then"]}))
        .collect();
    acs.sort_by_key(Value::to_string);
    Ok(json!({"entity":local,"acceptanceCriteria":acs}).to_string())
}

pub(super) fn review_plan(
    baseline: &Value,
    candidate: &Value,
    snapshots: &Value,
) -> Result<Value, String> {
    let reference = &snapshots["__requirementsBaseline"];
    let root = reference["rootUri"]
        .as_str()
        .ok_or("baseline root missing")?;
    verify_baseline(baseline, Path::new(root))?;
    if reference["baselineHash"] != baseline["baselineHash"]
        || candidate["kind"] != "requirements_candidate"
        || candidate["schemaVersion"] != 1
        || ["snapshotId", "manifestHash"].iter().any(|field| {
            !candidate[*field].is_string()
                || candidate[*field] != snapshots["__sourceScope"][*field]
        })
    {
        return Err(format!(
            "{ERROR}: review candidate or baseline binding mismatch"
        ));
    }
    let empty = baseline["tree"].as_array().is_some_and(Vec::is_empty)
        && baseline["sources"]["sources"]
            .as_array()
            .is_some_and(Vec::is_empty);
    let mut entries = Vec::new();
    let mut keys = BTreeSet::new();
    for field in ["epics", "features", "stories"] {
        for row in candidate[field]
            .as_array()
            .ok_or("candidate list missing")?
        {
            let key = row["id"].as_str().ok_or("candidate entity id missing")?;
            if key.is_empty()
                || !keys.insert(key)
                || row["evidenceRefs"].as_array().is_none_or(Vec::is_empty)
            {
                return Err(format!(
                    "{ERROR}: review requires unique keys with evidence"
                ));
            }
            let mut entry = json!({
                "key":key,
                "evidenceIds":row["evidenceRefs"],
                "action":if empty { "create" } else { "needs_review" },
                "coverage":if empty { "absent" } else { "unknown" },
                "reason":if empty { "已核实本地需求树和原件清单均为空，待确认新增。" } else { "保留本地原件，待审核时逐项比对正文、验收条件和已确认关联。" },
                "comparison":{
                    "candidateBehavior":entity_behavior(candidate, row)?,
                    "existingBehavior":if empty { "本地无需求条目。" } else { "待逐项核对，尚未关联本地条目。" },
                    "missingAcceptanceCriteria":[]
                }
            });
            if !empty {
                entry["reviewKind"] = json!("ambiguous");
            }
            entries.push(entry);
        }
    }
    Ok(
        json!({"kind":"augmentation_plan","schemaVersion":1,"mappingVersion":1,"baselineHash":baseline["baselineHash"],"entries":entries}),
    )
}

/// Binds the mapping to the host-normalized, independently validated candidate.
/// The original mapping artifact must be sealed separately by runtime.
pub(super) fn registration_input(
    candidate: &Value,
    batch: &Value,
    plan: &Value,
    snapshots: &Value,
) -> Result<String, String> {
    let candidate_hash = store::hash(candidate.to_string());
    let mut plan = plan.clone();
    if plan
        .get("candidateHash")
        .is_some_and(|hash| hash != &json!(candidate_hash))
    {
        return Err(format!("{ERROR}: candidateHash mismatch"));
    }
    let raw_plan_hash = store::hash(plan.to_string());
    plan["candidateHash"] = json!(candidate_hash);
    plan["hostBoundCandidateHash"] = plan["candidateHash"].clone();
    plan["rawPlanHash"] = json!(raw_plan_hash);
    plan["effectiveBaselineRef"] = snapshots["__requirementsBaseline"].clone();
    plan["originalBaselineHash"] = snapshots["__originalRequirementsBaseline"]["baselineHash"]
        .as_str()
        .map(|hash| json!(hash))
        .unwrap_or_else(|| snapshots["__requirementsBaseline"]["baselineHash"].clone());
    for entry in plan["entries"]
        .as_array_mut()
        .ok_or("augmentation entries missing")?
    {
        let key = entry["key"].as_str().ok_or("augmentation key missing")?;
        let row = ["epics", "features", "stories"]
            .iter()
            .flat_map(|field| candidate[field].as_array().into_iter().flatten())
            .find(|row| row["id"] == key)
            .ok_or("augmentation candidate entity missing")?;
        entry["hostEntityHash"] = json!(store::hash(entity_behavior(candidate, row)?));
    }
    if plan["baselineHash"] != snapshots["__requirementsBaseline"]["baselineHash"] {
        return Err(format!("{ERROR}: baselineHash mismatch"));
    }
    let mut envelope = batch.clone();
    envelope["augmentationPlan"] = plan;
    envelope["candidateHash"] = json!(candidate_hash);
    Ok(envelope.to_string())
}

pub(super) fn validate_plan(
    batch: &Value,
    plan: &Value,
    baseline: &Value,
) -> Result<BTreeMap<String, Value>, String> {
    if plan["kind"] != "augmentation_plan"
        || plan["schemaVersion"] != 1
        || plan["mappingVersion"] != 1
        || plan["baselineHash"] != baseline["baselineHash"]
        || plan["candidateHash"]
            .as_str()
            .is_none_or(|h| hash_segment(h).is_err())
        || plan["hostBoundCandidateHash"] != plan["candidateHash"]
    {
        return Err(format!("{ERROR}: mapping identity/version mismatch"));
    }
    let rows = batch["requirements"]
        .as_array()
        .ok_or("requirements missing")?;
    let entries = plan["entries"]
        .as_array()
        .ok_or("mapping entries missing")?;
    let sources = baseline["sources"]["sources"]
        .as_array()
        .ok_or("baseline sources missing")?;
    let mut out = BTreeMap::new();
    let mut existing_ids = BTreeSet::new();
    for entry in entries {
        let key = entry["key"].as_str().ok_or("mapping key missing")?;
        let row = rows
            .iter()
            .find(|row| row["key"] == key)
            .ok_or("mapping unknown candidate key")?;
        if out.insert(key.to_owned(), entry.clone()).is_some()
            || entry["reason"].as_str().is_none_or(|s| s.trim().is_empty())
            || entry["evidenceIds"].as_array().is_none_or(|ids| {
                ids.is_empty()
                    || ids.iter().any(|id| {
                        !row["evidenceIds"]
                            .as_array()
                            .is_some_and(|all| all.contains(id))
                    })
            })
            || ["candidateBehavior", "existingBehavior"]
                .iter()
                .any(|field| {
                    entry["comparison"][field]
                        .as_str()
                        .is_none_or(|s| s.trim().is_empty())
                })
            || !entry["comparison"]["missingAcceptanceCriteria"].is_array()
        {
            return Err(format!("{ERROR}: mapping requires unique key, full comparison, reason and candidate evidence"));
        }
        let action = entry["action"].as_str().ok_or("mapping action missing")?;
        match action {
            "reuse" | "needs_review" => {
                if action == "reuse"
                    && (entry["coverage"] != "full"
                        || entry["comparison"]["missingAcceptanceCriteria"]
                            .as_array()
                            .is_some_and(|items| !items.is_empty()))
                {
                    return Err(format!("{ERROR}: partial/unknown coverage cannot reuse"));
                }
                if action == "needs_review"
                    && !matches!(entry["coverage"].as_str(), Some("partial" | "unknown"))
                {
                    return Err(format!("{ERROR}: needs_review requires partial/unknown"));
                }
                if let Some(id) = entry["existingEntityId"].as_str() {
                    if !existing_ids.insert(id.to_owned()) {
                        return Err(format!(
                            "{ERROR}: duplicate existing entity mapping; review merge first"
                        ));
                    }
                    let matches: Vec<_> = sources
                        .iter()
                        .filter(|source| source["node"]["entityId"] == id)
                        .collect();
                    if matches.len() != 1 {
                        return Err(format!("{ERROR}: ambiguous/missing existing entity"));
                    }
                    let source = matches[0];
                    if source["node"]["kind"] != row["kind"]
                        || source["documentHash"] != entry["expectedDocumentHash"]
                        || !source["error"].is_null()
                        || (action == "reuse"
                            && source["issues"]
                                .as_array()
                                .is_some_and(|issues| !issues.is_empty()))
                    {
                        return Err(format!("{ERROR}: existing type/hash/issues mismatch"));
                    }
                } else if action == "reuse" || entry["reviewKind"] == "ac_gap" {
                    return Err(format!("{ERROR}: reuse/AC gap requires existing entity"));
                }
                if action == "needs_review"
                    && !matches!(entry["reviewKind"].as_str(), Some("ac_gap" | "ambiguous"))
                {
                    return Err(format!("{ERROR}: missing reviewKind"));
                }
                if entry["reviewKind"] == "ac_gap" && row["kind"] != "story" {
                    return Err(format!(
                        "{ERROR}: AC suggestion must reference existing Story"
                    ));
                }
            }
            "create"
                if entry["coverage"] == "absent"
                    && entry.get("existingEntityId").is_none_or(Value::is_null)
                    && entry["comparison"]["missingAcceptanceCriteria"]
                        .as_array()
                        .is_some_and(Vec::is_empty) =>
            {
                ()
            }
            _ => {
                return Err(format!(
                    "{ERROR}: unknown/ambiguous mapping cannot auto create/reuse"
                ))
            }
        }
    }
    if out.len() != rows.len() {
        return Err(format!("{ERROR}: mapping missing candidate entities"));
    }
    // A reused child must retain its real existing parent. Never attach it beneath
    // a newly created or merely ambiguous parent; Epic's preexisting Vision is retained.
    for row in rows {
        let entry = &out[row["key"].as_str().ok_or("candidate key missing")?];
        if let Some(parent_key) = row["parentKey"].as_str() {
            let parent = out.get(parent_key).ok_or("mapping parent missing")?;
            if entry["action"] == "reuse"
                || (entry["action"] == "needs_review" && entry["existingEntityId"].is_string())
            {
                let source = sources
                    .iter()
                    .find(|source| source["node"]["entityId"] == entry["existingEntityId"])
                    .ok_or("existing source missing")?;
                if parent["action"] != "reuse"
                    || source["node"]["parentId"] != parent["existingEntityId"]
                {
                    return Err(format!("{ERROR}: existing parent chain mismatch"));
                }
            } else if entry["action"] == "create" && parent["action"] == "needs_review" {
                return Err(format!("{ERROR}: create has unresolved parent"));
            }
        }
    }
    Ok(out)
}

pub(super) fn verify_current(
    root: &Path,
    baseline: &Value,
    allowed: &BTreeMap<String, String>,
) -> Result<(), String> {
    let current = projects::collect_requirement_sources(root)?;
    if !current.complete {
        return Err("augmentation_baseline_changed: incomplete current sources".into());
    }
    let mut expected: BTreeMap<String, String> = baseline["documents"]
        .as_array()
        .ok_or("baseline documents missing")?
        .iter()
        .map(|doc| {
            Ok((
                doc["relativeUri"]
                    .as_str()
                    .ok_or("baseline path missing")?
                    .to_owned(),
                doc["documentHash"]
                    .as_str()
                    .ok_or("baseline hash missing")?
                    .to_owned(),
            ))
        })
        .collect::<Result<_, String>>()?;
    for (path, hash) in allowed {
        if expected.insert(path.clone(), hash.clone()).is_some() {
            return Err("augmentation_baseline_changed: allowed creation overlaps baseline".into());
        }
    }
    let actual: BTreeMap<_, _> = current
        .sources
        .iter()
        .map(|source| {
            (
                source.relative_uri.clone(),
                source.document_hash.clone().unwrap_or_default(),
            )
        })
        .collect();
    if actual != expected || current.sources.iter().any(|source| source.error.is_some()) {
        return Err("augmentation_baseline_changed: originals or source set changed; preserve files and reconcile".into());
    }
    Ok(())
}

#[cfg(test)]
mod tests {
    use super::*;
    struct Temp(std::path::PathBuf);
    impl Temp {
        fn new() -> Self {
            let path = std::env::temp_dir().join(format!("augmentation-{}", uuid::Uuid::new_v4()));
            std::fs::create_dir_all(path.join("docs/Plan/Epic")).unwrap();
            Self(path)
        }
    }
    impl Drop for Temp {
        fn drop(&mut self) {
            let _ = std::fs::remove_dir_all(&self.0);
        }
    }
    fn fixture() -> (Value, Value, Value) {
        let rows = json!({"requirements":[{"key":"e","kind":"epic","evidenceIds":["ev"]},{"key":"f","kind":"feature","parentKey":"e","evidenceIds":["ev"]},{"key":"s","kind":"story","parentKey":"f","evidenceIds":["ev"]}]});
        let sources:Vec<_>=[("EPIC-001","epic",None),("FEAT-001","feature",Some("EPIC-001")),("STORY-001","story",Some("FEAT-001"))].iter().map(|(id,kind,parent)|json!({"node":{"entityId":id,"kind":kind,"parentId":parent},"documentHash":format!("sha256:{id}"),"error":null,"issues":[]})).collect();
        let entries:Vec<_>=[("e","EPIC-001"),("f","FEAT-001"),("s","STORY-001")].iter().map(|(key,id)|json!({"key":key,"action":"reuse","coverage":"full","existingEntityId":id,"expectedDocumentHash":format!("sha256:{id}"),"reason":"Full body behavior and AC compared","evidenceIds":["ev"],"comparison":{"candidateBehavior":"actor performs action with permission and AC","existingBehavior":"same complete behavior, rules and all AC","missingAcceptanceCriteria":[]}})).collect();
        let baseline = json!({"baselineHash":"baseline","sources":{"sources":sources}});
        let hash = store::hash("real normalized candidate");
        let plan = json!({"kind":"augmentation_plan","schemaVersion":1,"mappingVersion":1,"candidateHash":hash,"hostBoundCandidateHash":hash,"baselineHash":"baseline","entries":entries});
        (rows, plan, baseline)
    }

    fn review_fixture(baseline: &Value) -> (Value, Value) {
        let candidate = json!({
            "kind":"requirements_candidate","schemaVersion":1,"snapshotId":"frozen","manifestHash":"manifest",
            "epics":[{"id":"e","title":"任务成果","outcome":"保存结果","evidenceRefs":["ev"]}],
            "features":[{"id":"f","title":"执行任务","parentId":"e","evidenceRefs":["ev"]}],
            "stories":[{"id":"s","parentId":"f","behavior":"完成后可查看结果","evidenceRefs":["ev"],"acceptanceCriteriaIds":["ac"]}],
            "acceptanceCriteria":[{"id":"ac","storyId":"s","given":"任务有效","when":"执行任务","then":"保存结果"}]
        });
        let snapshots = json!({
            "__requirementsBaseline":{"rootUri":baseline["rootUri"],"baselineHash":baseline["baselineHash"]},
            "__sourceScope":{"snapshotId":"frozen","manifestHash":"manifest"}
        });
        (candidate, snapshots)
    }

    #[test]
    fn review_plan_only_proposes_creation_for_verified_empty_sources_and_tree() {
        let temp = Temp::new();
        let (batch, _, _) = fixture();
        let path = temp.0.join("docs/Plan/Epic/EPIC-001-a.md");
        let original = "---\nid: EPIC-001\ntype: epic\ntitle: 任务成果\n---\n人工维护的正文\n";
        for has_source in [false, true] {
            if has_source {
                std::fs::write(&path, original).unwrap();
            }
            let baseline = capture_with_tree(&temp.0, json!([])).unwrap();
            let (candidate, snapshots) = review_fixture(&baseline);
            let plan = review_plan(&baseline, &candidate, &snapshots).unwrap();
            let envelope: Value = serde_json::from_str(
                &registration_input(&candidate, &batch, &plan, &snapshots).unwrap(),
            )
            .unwrap();
            let entries = validate_plan(&batch, &envelope["augmentationPlan"], &baseline).unwrap();
            assert_eq!(entries.len(), 3);
            for entry in entries.values() {
                assert_eq!(entry["evidenceIds"], json!(["ev"]));
                assert!(entry.get("existingEntityId").is_none());
                if has_source {
                    assert_eq!(entry["action"], "needs_review");
                    assert_eq!(entry["reviewKind"], "ambiguous");
                } else {
                    assert_eq!(entry["action"], "create");
                    assert_eq!(entry["coverage"], "absent");
                }
            }
            let story = entries["s"]["comparison"]["candidateBehavior"]
                .as_str()
                .unwrap();
            assert_eq!(entries["s"]["hostEntityHash"], store::hash(story));
            assert!(story.contains("保存结果"));
            if has_source {
                assert_eq!(std::fs::read_to_string(&path).unwrap(), original);
                assert!(!plan.to_string().contains("人工维护的正文"));
            } else {
                assert!(!path.exists());
            }
        }
    }

    #[test]
    fn review_plan_rejects_unreadable_or_unbound_inputs() {
        let temp = Temp::new();
        let baseline = capture_with_tree(&temp.0, json!([])).unwrap();
        let (candidate, mut snapshots) = review_fixture(&baseline);
        let mut damaged = baseline.clone();
        damaged["sources"]["complete"] = json!(false);
        assert!(review_plan(&damaged, &candidate, &snapshots).is_err());
        let mut broken = candidate.clone();
        broken["features"][0]["id"] = json!("e");
        assert!(review_plan(&baseline, &broken, &snapshots).is_err());
        broken = candidate.clone();
        broken["stories"][0]["evidenceRefs"] = json!([]);
        assert!(review_plan(&baseline, &broken, &snapshots).is_err());
        snapshots["__sourceScope"]["manifestHash"] = json!("changed");
        assert!(review_plan(&baseline, &candidate, &snapshots).is_err());
        snapshots["__sourceScope"]["manifestHash"] = json!("manifest");
        snapshots["__requirementsBaseline"]["baselineHash"] = json!("changed");
        assert!(review_plan(&baseline, &candidate, &snapshots).is_err());
    }

    #[test]
    fn explicit_mode_requires_v1_and_never_silently_falls_back_for_new_templates() {
        let def = |config: Value| {
            serde_json::from_value::<super::super::types::FlowDefinition>(json!({"direction":"reverse","nodes":[{"id":"start","type":"start","title":"Start","x":0,"y":0,"config":config}],"edges":[]})).unwrap()
        };
        assert_eq!(
            mode(&def(json!({"templateRef":"reverse","templateVersion":3}))).unwrap(),
            "legacy"
        );
        assert_eq!(mode(&def(json!({}))).unwrap(), "legacy");
        for mode_name in ["source-only", "augment-existing"] {
            assert_eq!(mode(&def(json!({"reverseMode":mode_name,"reverseAugmentationVersion":1,"templateRef":"reverse","templateVersion":4}))).unwrap(),mode_name);
        }
        for config in [
            json!({"templateRef":"reverse","templateVersion":4}),
            json!({"reverseAugmentationVersion":1}),
            json!({"reverseMode":"unknown","reverseAugmentationVersion":1}),
            json!({"reverseMode":null}),
            json!({"reverseMode":"source-only","reverseAugmentationVersion":2}),
            json!({"reverseMode":"source-only"}),
        ] {
            assert!(mode(&def(config.clone())).is_err(), "{config}");
        }
    }
    #[test]
    fn mapping_zero_new_missing_story_and_ac_gap_are_explicit() {
        let (rows, mut plan, baseline) = fixture();
        assert_eq!(validate_plan(&rows, &plan, &baseline).unwrap().len(), 3);
        plan["entries"][2]["action"] = json!("create");
        plan["entries"][2]["coverage"] = json!("absent");
        plan["entries"][2]
            .as_object_mut()
            .unwrap()
            .remove("existingEntityId");
        assert!(validate_plan(&rows, &plan, &baseline).is_ok());
        let (_, mut plan, _) = fixture();
        plan["entries"][2]["action"] = json!("needs_review");
        plan["entries"][2]["coverage"] = json!("partial");
        plan["entries"][2]["reviewKind"] = json!("ac_gap");
        plan["entries"][2]["comparison"]["missingAcceptanceCriteria"] = json!(["new exception AC"]);
        assert!(validate_plan(&rows, &plan, &baseline).is_ok());
        plan["entries"][2]["action"] = json!("reuse");
        assert!(validate_plan(&rows, &plan, &baseline).is_err());
    }
    #[test]
    fn mapping_rejects_unknown_same_title_wrong_type_hash_and_parent() {
        let (rows, plan, baseline) = fixture();
        for fault in [
            "hash",
            "parent",
            "kind",
            "unknown",
            "reason",
            "comparison",
            "evidence",
            "duplicate",
            "missing",
            "issues",
        ] {
            let mut p = plan.clone();
            let mut b = baseline.clone();
            match fault {
                "hash" => p["entries"][2]["expectedDocumentHash"] = json!("stale"),
                "parent" => b["sources"]["sources"][2]["node"]["parentId"] = json!("FEAT-else"),
                "kind" => b["sources"]["sources"][2]["node"]["kind"] = json!("feature"),
                "unknown" => p["entries"][2]["coverage"] = json!("unknown"),
                "reason" => p["entries"][2]["reason"] = json!(""),
                "comparison" => p["entries"][2]["comparison"] = Value::Null,
                "evidence" => p["entries"][2]["evidenceIds"] = json!(["fake"]),
                "duplicate" => p["entries"][2]["key"] = json!("e"),
                "missing" => {
                    p["entries"].as_array_mut().unwrap().pop();
                }
                _ => b["sources"]["sources"][2]["issues"] = json!(["parent unknown"]),
            }
            assert!(validate_plan(&rows, &p, &b).is_err(), "{fault}");
        }
        let mut review = plan;
        review["entries"][2]["action"] = json!("needs_review");
        review["entries"][2]["coverage"] = json!("unknown");
        review["entries"][2]["reviewKind"] = json!("ambiguous");
        review["entries"][2]["comparison"]["existingBehavior"] =
            json!("same title but different business; do not reuse");
        assert!(validate_plan(&rows, &review, &baseline).is_ok());
    }
    #[test]
    fn mapping_pages_are_complete_and_never_accept_a_prefix() {
        let (_, plan, _) = fixture();
        let pages: Vec<_> = plan["entries"]
            .as_array()
            .unwrap()
            .iter()
            .enumerate()
            .map(|(i, entry)| {
                let mut p = plan.clone();
                p["entries"] = json!([entry]);
                p["pagination"] = json!({"pageNumber":i+1,"totalPages":3});
                (
                    format!("augmentation-plan-{:03}.json", i + 1),
                    p.to_string(),
                )
            })
            .collect();
        assert_eq!(collect_plan_pages(&pages).unwrap(), plan);
        assert!(collect_plan_pages(&pages[..2]).is_err());
        let mut bad = pages.clone();
        bad.remove(1);
        assert!(collect_plan_pages(&bad).is_err());
        let mut bad = pages.clone();
        bad.push(("augmentation-plan.json".into(), plan.to_string()));
        assert!(collect_plan_pages(&bad).is_err());
        let mut bad = pages.clone();
        let mut p: Value = serde_json::from_str(&bad[1].1).unwrap();
        p["baselineHash"] = json!("other");
        bad[1].1 = p.to_string();
        assert!(collect_plan_pages(&bad).is_err());
        assert_eq!(
            collect_plan_pages(&[("augmentation-plan.json".into(), plan.to_string())]).unwrap(),
            plan
        );
    }
    #[test]
    fn host_binds_candidate_without_requesting_model_hash() {
        let (batch, mut plan, _) = fixture();
        plan.as_object_mut().unwrap().remove("candidateHash");
        plan.as_object_mut()
            .unwrap()
            .remove("hostBoundCandidateHash");
        let snapshots = json!({"__requirementsBaseline":{"baselineHash":"baseline"}});
        let candidate = json!({"epics":[{"id":"e","title":"Outcome","outcome":"Full outcome"}],"features":[{"id":"f","title":"Ability","value":"Full value"}],"stories":[{"id":"s","title":"Behavior","behavior":"Full behavior"}],"acceptanceCriteria":[{"id":"ac","storyId":"s","given":"given","when":"when","then":"then"}]});
        let result: Value = serde_json::from_str(
            &registration_input(&candidate, &batch, &plan, &snapshots).unwrap(),
        )
        .unwrap();
        assert_eq!(result["candidateHash"], store::hash(candidate.to_string()));
        assert_eq!(
            result["augmentationPlan"]["rawPlanHash"],
            store::hash(plan.to_string())
        );
        let mut other = candidate.clone();
        other["validation"] = json!({"gaps":["unrelated new gap"]});
        other["stories"]
            .as_array_mut()
            .unwrap()
            .push(json!({"id":"s2","title":"Another"}));
        let next: Value =
            serde_json::from_str(&registration_input(&other, &batch, &plan, &snapshots).unwrap())
                .unwrap();
        assert_ne!(next["candidateHash"], result["candidateHash"]);
        assert_eq!(
            next["augmentationPlan"]["entries"][0]["hostEntityHash"],
            result["augmentationPlan"]["entries"][0]["hostEntityHash"]
        );
        assert_eq!(
            next["augmentationPlan"]["entries"][2]["hostEntityHash"],
            result["augmentationPlan"]["entries"][2]["hostEntityHash"]
        );
        plan["candidateHash"] = json!("wrong");
        assert!(registration_input(&json!({}), &batch, &plan, &snapshots).is_err());
        assert_eq!(baseline_prompt(&json!({})).unwrap(), "");
        assert!(!baseline_prompt(&snapshots)
            .unwrap()
            .contains("entire candidate"));
    }
    #[test]
    fn frozen_originals_hash_set_and_root_lease_are_guarded() {
        let temp = Temp::new();
        let path = temp.0.join("docs/Plan/Epic/EPIC-001-a.md");
        let text="---\nid: EPIC-001\ntype: epic\ntitle: Original\nstatus: 已确认\ncustom: protected\n---\nHuman body\n";
        std::fs::write(&path, text).unwrap();
        let baseline = capture_with_tree(&temp.0, json!([])).unwrap();
        verify_current(&temp.0, &baseline, &BTreeMap::new()).unwrap();
        let new = temp.0.join("docs/Plan/Epic/EPIC-002-new.md");
        std::fs::write(&new, "new unknown source").unwrap();
        assert!(verify_current(&temp.0, &baseline, &BTreeMap::new()).is_err());
        let allowed = BTreeMap::from([(
            "docs/Plan/Epic/EPIC-002-new.md".into(),
            projects::document_hash("new unknown source"),
        )]);
        verify_current(&temp.0, &baseline, &allowed).unwrap();
        std::fs::write(&path, text.replace("Original", "Changed")).unwrap();
        assert!(verify_current(&temp.0, &baseline, &allowed).is_err());
        let lease = project_lease(&temp.0, "run-1").unwrap();
        assert!(project_lease(&temp.0, "run-2").is_err());
        drop(lease);
        assert!(project_lease(&temp.0, "run-2").is_ok());
    }
    #[test]
    fn source_tree_metadata_must_be_same_generation() {
        let temp = Temp::new();
        let path = temp.0.join("docs/Plan/Epic/EPIC-001-a.md");
        std::fs::write(
            &path,
            "---\nid: EPIC-001\ntype: epic\ntitle: Current\n---\nBody\n",
        )
        .unwrap();
        let sources = projects::collect_requirement_sources(&temp.0).unwrap();
        let mut node = serde_json::to_value(sources.sources[0].node.as_ref().unwrap()).unwrap();
        assert!(capture_with_tree(&temp.0, json!([node.clone()])).is_ok());
        node["title"] = json!("Old tree title");
        assert!(capture_with_tree(&temp.0, json!([node])).is_err());
    }
    #[test]
    fn immutable_records_and_logical_hash_cannot_be_replaced() {
        let temp = Temp::new();
        immutable(&temp.0, ".nestcraft/test/record.json", "original").unwrap();
        immutable(&temp.0, ".nestcraft/test/record.json", "original").unwrap();
        assert!(immutable(&temp.0, ".nestcraft/test/record.json", "changed").is_err());
        let source = temp.0.join("docs/Plan/Epic/EPIC-001-real.md");
        let body = format!(
            "---\nid: EPIC-001\ntype: epic\ntitle: Real\n---\n{}",
            "Readable original line\n".repeat(300)
        );
        std::fs::write(source, &body).unwrap();
        let mut baseline = capture_with_tree(&temp.0, json!([])).unwrap();
        let text = baseline.to_string();
        let file_hash = store::hash(&text);
        let relative = format!(
            ".nestcraft/orchestration-baselines/{}.json",
            hash_segment(&file_hash).unwrap()
        );
        immutable(&temp.0, &relative, &text).unwrap();
        let mut snapshots = json!({"__requirementsBaseline":{"kind":"requirements_baseline_ref","schemaVersion":1,"rootUri":std::fs::canonicalize(&temp.0).unwrap(),"path":relative,"hash":file_hash,"byteLength":text.len(),"baselineHash":baseline["baselineHash"]}});
        assert_eq!(load_baseline(&temp.0, &snapshots).unwrap(), baseline);
        assert_ne!(baseline["baselineHash"], file_hash);
        let destination = Temp::new();
        let metadata = project_baseline(&temp.0, &snapshots, &destination.0).unwrap();
        let nav: Value =
            serde_json::from_str(&std::fs::read_to_string(destination.0.join(PROJECTION)).unwrap())
                .unwrap();
        assert!(nav["documents"][0].get("content").is_none());
        assert_eq!(nav["baselineHash"], baseline["baselineHash"]);
        let original = std::fs::read_to_string(
            destination
                .0
                .join(metadata["documents"][0]["path"].as_str().unwrap()),
        )
        .unwrap();
        assert_eq!(original, body);
        assert_eq!(
            projects::document_hash(&original),
            metadata["documents"][0]["documentHash"]
        );
        project_baseline(&temp.0, &snapshots, &destination.0).unwrap();
        snapshots["__requirementsBaseline"]["hash"] = json!("sha256:../escape");
        assert!(load_baseline(&temp.0, &snapshots).is_err());
        assert!(hash_segment(&"a".repeat(64)).is_err());
        assert!(hash_segment(&store::hash("data")).is_ok());
        baseline["baselineHash"] = json!("forged");
        assert!(verify_baseline(&baseline, &temp.0).is_err());
    }
}
