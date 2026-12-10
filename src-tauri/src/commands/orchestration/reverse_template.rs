//! FEAT-031 / STORY-170: host-side materialization, never model tool injection.
//! Call outside the global DB lock. Frozen evidence is checked before any writes.
//! `before_write` is a point-in-time check, not a lease held through tool/file I/O:
//! cancellation can race with the following side effect. Runtime activation must
//! supply an appropriate host write permit; this module does not promise atomic cancellation.
use super::{files, run, scope, store, types::NodeRun, with_conn};
use crate::commands::{
    ai_tools,
    fs::{guard, resources},
};
use serde::Deserialize;
use serde_json::{json, Value};
use std::{
    collections::{BTreeMap, BTreeSet},
    io::{Read, Write},
    path::{Path, PathBuf},
};

const MARKER: &str = "<!-- nestcraft-reverse:";
const LIMIT: usize = 8 * 1024 * 1024;
type Tool<'a> = dyn FnMut(&str, &Value) -> Result<Value, String> + 'a;

#[derive(Clone, Debug, Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
struct Requirement {
    key: String,
    kind: String,
    parent_key: Option<String>,
    title: String,
    content: String,
    evidence_ids: Vec<String>,
}
#[derive(Clone, Debug, Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
struct EvidenceRef {
    id: String,
    path: String,
    start_line: u64,
    end_line: u64,
}
#[derive(Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
struct Requirements {
    requirements: Vec<Requirement>,
    evidence_refs: Vec<EvidenceRef>,
    coverage: Vec<Value>,
}
#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
struct Document {
    name: String,
    content: String,
}
#[derive(Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
struct Documents {
    documents: Vec<Document>,
    not_applicable: Option<String>,
}

pub(super) fn materialize_checked(
    pid: &str,
    run_id: &str,
    node: &NodeRun,
    root: &Path,
    output: &str,
    before_write: &mut dyn FnMut() -> Result<(), String>,
) -> Result<String, String> {
    let Some(action) = node.config.get("resultAction") else {
        return Ok(output.to_owned());
    };
    if output.len() > LIMIT {
        return Err("reverse_result_invalid：产物超过8MiB".into());
    }
    let _budget = resources::admit(output.len().saturating_mul(3))?;
    match action.as_str() {
        Some("register-requirements") => {
            let batch = parse_requirements(output)?;
            // The lock ends before filesystem reads, guards or tool calls begin.
            let snapshots = with_conn(|conn| {
                store::run_access(conn, pid, run_id)?;
                let detail = run::get(conn, pid, run_id)?;
                if files::root(&store::project(conn, pid, None)?)?
                    != std::fs::canonicalize(root).map_err(|e| e.to_string())?
                {
                    return Err("reverse_project_changed：项目根已改变".into());
                }
                run::input_snapshots(conn, &detail)
            })?;
            verify_evidence(
                &batch.evidence_refs,
                &snapshots,
                &mut |snapshot, path, proof| scope::read_frozen_source(snapshot, path, proof),
            )?;
            let context = ai_tools::ToolContext {
                project_id: Some(pid.to_owned()),
                data_dir: crate::storage_layout::root()?,
                execution_feature_id: None,
                session_id: None,
            };
            let _writer = guard::lock_file(&format!("reverse-requirements:{pid}:{run_id}"))?;
            // Prepare each required directory under its own write guard, so the existing
            // tool need not create any directories inside its dispatch boundary.
            for (kind, directory) in [("epic", "Epic"), ("feature", "Feature"), ("story", "Story")]
            {
                if batch.requirements.iter().any(|row| row.kind == kind) {
                    mkdir(
                        root,
                        &PathBuf::from("docs/Plan").join(directory),
                        before_write,
                    )?;
                }
            }
            register(
                run_id,
                &batch,
                &mut |name, args| ai_tools::run_tool(&context, name, args),
                before_write,
            )
        }
        Some("write-design-documents") => write_documents(run_id, node, root, output, before_write),
        _ => Err("reverse_result_invalid：未知或无效resultAction".into()),
    }
}

fn token(text: &str) -> bool {
    !text.is_empty()
        && text.len() <= 120
        && text
            .bytes()
            .all(|b| b.is_ascii_alphanumeric() || matches!(b, b'-' | b'_'))
}
fn safe_relative(path: &str) -> bool {
    !path.is_empty()
        && !path.contains(['\\', ':', '\0'])
        && !path.starts_with('/')
        && path
            .split('/')
            .all(|p| !p.is_empty() && p != "." && p != "..")
}
fn parse_requirements(output: &str) -> Result<Requirements, String> {
    let batch: Requirements = serde_json::from_str(output)
        .map_err(|e| format!("reverse_result_invalid：需求JSON：{e}"))?;
    if batch.requirements.is_empty() || batch.evidence_refs.is_empty() {
        return Err("reverse_result_invalid：需求及冻结证据不能为空".into());
    }
    let mut refs = BTreeSet::new();
    for evidence in &batch.evidence_refs {
        if !token(&evidence.id)
            || !refs.insert(evidence.id.as_str())
            || !safe_relative(&evidence.path)
            || evidence.start_line == 0
            || evidence.end_line < evidence.start_line
        {
            return Err("reverse_evidence_invalid：证据编号、路径或行范围无效".into());
        }
    }
    let mut rows = BTreeMap::new();
    for row in &batch.requirements {
        if !token(&row.key)
            || rows.insert(row.key.as_str(), row).is_some()
            || row.title.trim().is_empty()
            || row.title.trim() != row.title
            || row.title.contains(['\r', '\n'])
            || row.content.trim().is_empty()
            || row.content.trim_start().starts_with("---")
            || row.content.contains("nestcraft-reverse:")
            || row.title.contains("nestcraft-reverse:")
            || row.evidence_ids.is_empty()
            || row
                .evidence_ids
                .iter()
                .any(|id| !refs.contains(id.as_str()))
        {
            return Err(
                "reverse_result_invalid：key重复、正文/frontmatter/marker或证据引用无效".into(),
            );
        }
    }
    for row in &batch.requirements {
        let expected = match row.kind.as_str() {
            "epic" => None,
            "feature" => Some("epic"),
            "story" => Some("feature"),
            _ => return Err("reverse_result_invalid：kind须为epic/feature/story".into()),
        };
        match (expected, row.parent_key.as_deref()) {
            (None, None) => (),
            (Some(kind), Some(parent)) if rows.get(parent).is_some_and(|r| r.kind == kind) => (),
            _ => {
                return Err(format!(
                    "reverse_result_invalid：{}父链缺失或类型错误",
                    row.key
                ))
            }
        }
        let mut seen = BTreeSet::new();
        let mut cursor = Some(row.key.as_str());
        while let Some(key) = cursor {
            if !seen.insert(key) {
                return Err("reverse_result_invalid：需求父链成环".into());
            }
            cursor = rows
                .get(key)
                .ok_or("reverse_result_invalid：未知父key")?
                .parent_key
                .as_deref();
        }
    }
    Ok(batch)
}

fn verify_evidence(
    refs: &[EvidenceRef],
    snapshots: &Value,
    read: &mut dyn FnMut(&str, &str, &Value) -> Result<Vec<u8>, String>,
) -> Result<(), String> {
    let snapshot = snapshots["__sourceScope"]["snapshotId"]
        .as_str()
        .filter(|s| !s.is_empty())
        .ok_or("reverse_evidence_invalid：当前run无冻结源码代")?;
    let sources = snapshots["__reverseSources"]
        .as_object()
        .ok_or("reverse_evidence_invalid：当前run无冻结源码清单")?;
    let mut lines = BTreeMap::new();
    for evidence in refs {
        let proof = sources
            .get(&evidence.path)
            .ok_or("reverse_evidence_invalid：证据不属于本run冻结清单")?;
        let count = if let Some(count) = lines.get(&evidence.path) {
            *count
        } else {
            let bytes = read(snapshot, &evidence.path, proof)?;
            let text = std::str::from_utf8(&bytes)
                .map_err(|_| "reverse_evidence_invalid：冻结源码不是UTF-8")?;
            let count = text.lines().count() as u64;
            lines.insert(evidence.path.clone(), count);
            count
        };
        if evidence.start_line == 0
            || evidence.end_line < evidence.start_line
            || evidence.end_line > count
        {
            return Err("reverse_evidence_invalid：证据超出冻结源码行范围".into());
        }
    }
    Ok(())
}

fn flatten(value: &Value, out: &mut Vec<Value>) -> Result<(), String> {
    let rows = value
        .as_array()
        .ok_or("reverse_registration_invalid：需求树不是数组")?;
    for row in rows {
        if row["entityId"].as_str().filter(|s| !s.is_empty()).is_none()
            || row["sourceUri"]
                .as_str()
                .filter(|s| !s.is_empty())
                .is_none()
        {
            return Err("reverse_registration_invalid：需求树缺少真实id/sourceUri".into());
        }
        out.push(row.clone());
        if let Some(children) = row.get("children") {
            flatten(children, out)?;
        }
    }
    Ok(())
}
fn tree(tool: &mut Tool<'_>) -> Result<Vec<Value>, String> {
    let response = tool("get_requirements", &json!({}))?;
    let mut rows = vec![];
    flatten(&response["requirements"], &mut rows)?;
    let mut ids = BTreeSet::new();
    if rows
        .iter()
        .any(|row| !ids.insert(row["entityId"].as_str().unwrap_or("")))
    {
        return Err("reverse_registration_invalid：需求树id重复".into());
    }
    Ok(rows)
}
fn body(doc: &str) -> Result<&str, String> {
    if let Some(rest) = doc.strip_prefix("---\n") {
        return rest
            .split_once("\n---\n")
            .map(|(_, text)| text.trim_start_matches('\n'))
            .ok_or_else(|| "reverse_registration_conflict：frontmatter无效".into());
    }
    Ok(doc)
}
fn identity(run: &str, key: &str) -> String {
    store::hash(json!([run, key]).to_string())
}
fn digest(row: &Requirement, parent: Option<&str>, content: &str) -> String {
    store::hash(json!([row.kind, row.title, parent, content]).to_string())
}
fn content_body(content: &str) -> String {
    format!(
        "{}\n",
        content.trim_start_matches('\n').trim_end_matches('\n')
    )
}
fn marked_body(run: &str, row: &Requirement, parent: Option<&str>) -> String {
    let content = content_body(&row.content);
    format!(
        "{content}{MARKER}{} {} -->\n",
        identity(run, &row.key),
        digest(row, parent, &content)
    )
}
fn check_owned(run: &str, row: &Requirement, node: &Value, doc: &Value) -> Result<(), String> {
    let content = doc["content"]
        .as_str()
        .ok_or("reverse_registration_invalid：读取结果缺正文")?;
    let body = body(content)?;
    let (original, marker) = body
        .rsplit_once(MARKER)
        .ok_or("reverse_registration_conflict：marker丢失")?;
    // Validate the old host-owned version independently of the desired revision.
    // A requested rename/reparent is valid; a manual old-metadata edit breaks its digest.
    let old_kind = node["kind"]
        .as_str()
        .ok_or("reverse_registration_conflict：旧类型缺失")?;
    let old_title = node["title"]
        .as_str()
        .ok_or("reverse_registration_conflict：旧标题缺失")?;
    if !node["parentId"].is_null() && !node["parentId"].is_string() {
        return Err("reverse_registration_conflict：旧父链无效".into());
    }
    let old_digest =
        store::hash(json!([old_kind, old_title, node["parentId"].as_str(), original]).to_string());
    let expected = format!("{} {} -->\n", identity(run, &row.key), old_digest);
    if marker != expected
        || original.contains(MARKER)
        || old_kind != row.kind
        || doc["documentHash"]
            .as_str()
            .filter(|s| !s.is_empty())
            .is_none()
    {
        return Err(format!(
            "reverse_registration_conflict：{}已有人工修改或身份/父链冲突，保留原文与状态",
            row.key
        ));
    }
    Ok(())
}
fn partial(error: String, progress: &[Value]) -> String {
    json!({"error":error,"partial":true,"progress":progress,"note":"已写入部分保留；重试按run/key marker对账，不保证原子性"}).to_string()
}
fn register(
    run: &str,
    batch: &Requirements,
    tool: &mut Tool<'_>,
    before: &mut dyn FnMut() -> Result<(), String>,
) -> Result<String, String> {
    let mut progress = vec![];
    let result = (|| {
        let existing = tree(tool)?;
        let mut owned = BTreeMap::<String, (Value, Value)>::new();
        // Read every visible source: a crash can occur after write succeeds but before its id is returned.
        for node in existing {
            let doc = tool(
                "read_requirement_doc",
                &json!({"sourceUri":node["sourceUri"]}),
            )?;
            let text = doc["content"]
                .as_str()
                .ok_or("reverse_registration_invalid：缺少需求正文")?;
            for row in &batch.requirements {
                if text.contains(&format!("{MARKER}{} ", identity(run, &row.key))) {
                    if owned
                        .insert(row.key.clone(), (node.clone(), doc.clone()))
                        .is_some()
                    {
                        return Err("reverse_registration_conflict：同run/key存在多个marker".into());
                    }
                }
            }
        }
        let mut ids = BTreeMap::<String, String>::new();
        for (key, (node, _)) in &owned {
            ids.insert(
                key.clone(),
                node["entityId"].as_str().ok_or("缺真实需求id")?.to_owned(),
            );
        }
        // Detect all existing-content conflicts before the first tool write.
        for row in &batch.requirements {
            if let Some((node, doc)) = owned.get(&row.key) {
                check_owned(run, row, node, doc)?;
            }
        }
        let mut receipts = vec![];
        for kind in ["epic", "feature", "story"] {
            for row in batch.requirements.iter().filter(|row| row.kind == kind) {
                let parent = row
                    .parent_key
                    .as_ref()
                    .map(|key| {
                        ids.get(key)
                            .cloned()
                            .ok_or("reverse_registration_invalid：父项尚未登记")
                    })
                    .transpose()?;
                let desired = marked_body(run, row, parent.as_deref());
                let mut args = json!({"kind":row.kind,"title":row.title,"content":desired});
                if let Some(parent) = &parent {
                    args["parentEntityId"] = json!(parent);
                }
                let mode;
                let id;
                if let Some((node, doc)) = owned.get(&row.key) {
                    id = node["entityId"].as_str().ok_or("缺真实需求id")?.to_owned();
                    if body(doc["content"].as_str().ok_or("缺正文")?)? == desired {
                        mode = "reused";
                    } else {
                        args["entityId"] = json!(id);
                        args["expectedDocumentHash"] = doc["documentHash"].clone();
                        progress
                            .push(json!({"key":row.key,"entityId":id,"phase":"update-requested"}));
                        before()?;
                        tool("write_requirement_doc", &args)?;
                        mode = "updated";
                    }
                } else {
                    args["status"] = json!("待确认");
                    progress.push(json!({"key":row.key,"entityId":null,"phase":"write-requested"}));
                    before()?;
                    let response = tool("write_requirement_doc", &args)?;
                    id = response["entityId"]
                        .as_str()
                        .filter(|s| !s.is_empty())
                        .ok_or("reverse_registration_invalid：写工具未返回真实id")?
                        .to_owned();
                    mode = "created";
                }
                ids.insert(row.key.clone(), id.clone());
                progress.push(json!({"key":row.key,"entityId":id,"mode":mode}));
                let doc = tool("read_requirement_doc", &json!({"entityId":id}))?;
                if body(
                    doc["content"]
                        .as_str()
                        .ok_or("reverse_registration_invalid：缺完整正文")?,
                )? != desired
                {
                    return Err("reverse_registration_conflict：写后回读正文不一致".into());
                }
                receipts.push(json!({"key":row.key,"entityId":id,"kind":kind,"parentEntityId":parent,"mode":mode,"sourceUri":doc["sourceUri"],"documentHash":doc["documentHash"],"content":doc["content"]}));
            }
        }
        let final_tree = tree(tool)?;
        for receipt in &receipts {
            let node = final_tree
                .iter()
                .find(|node| node["entityId"] == receipt["entityId"])
                .ok_or("reverse_registration_invalid：最终需求树不可见")?;
            if node["kind"] != receipt["kind"]
                || node["parentId"] != receipt["parentEntityId"]
                || node["sourceUri"] != receipt["sourceUri"]
            {
                return Err("reverse_registration_invalid：最终需求树身份/父链不一致".into());
            }
        }
        Ok(json!({"resultAction":"register-requirements","runId":run,"requirements":receipts,"coverage":batch.coverage,"evidenceRefs":batch.evidence_refs.iter().map(|e|json!({"id":e.id,"path":e.path,"startLine":e.start_line,"endLine":e.end_line})).collect::<Vec<_>>(),"receipt":{"visible":true,"count":receipts.len(),"atomic":false}}).to_string())
    })();
    result.map_err(|error| partial(error, &progress))
}

fn safe_name(name: &str, extension: &str) -> bool {
    let stem = name
        .split('.')
        .next()
        .unwrap_or("")
        .trim_end_matches(' ')
        .to_ascii_uppercase();
    !name.is_empty()
        && name.len() <= 120
        && name.trim() == name
        && !name.ends_with(['.', ' '])
        && !name
            .chars()
            .any(|c| c.is_control() || "\\/:*?\"<>|".contains(c))
        && !matches!(name, "." | "..")
        && name.ends_with(&format!(".{extension}"))
        && !matches!(
            stem.as_str(),
            "CON"
                | "PRN"
                | "AUX"
                | "NUL"
                | "CONIN$"
                | "CONOUT$"
                | "COM¹"
                | "COM²"
                | "COM³"
                | "LPT¹"
                | "LPT²"
                | "LPT³"
        )
        && !(stem.len() == 4
            && (stem.starts_with("COM") || stem.starts_with("LPT"))
            && stem.as_bytes()[3].is_ascii_digit())
}
fn html(content: &str) -> Result<String, String> {
    let lower = content.to_ascii_lowercase();
    if !lower.contains("<html")
        || !lower.contains("<head>")
        || !lower.contains("<body")
        || !lower.contains("</html>")
    {
        return Err("reverse_document_invalid：UI须为完整自包含HTML（含head/body）".into());
    }
    // Restrict URL-bearing markup/CSS. Host CSP also confines inline scripts and navigation.
    static RE_URLS: std::sync::LazyLock<regex::Regex> = std::sync::LazyLock::new(|| {
        regex::Regex::new(
            r#"(?i)(?:src|href|action|poster|data)\s*=\s*(?:"([^"]*)"|'([^']*)'|([^\s>]+))"#,
        )
        .expect("valid html url regex")
    });
    for capture in RE_URLS.captures_iter(content) {
        let value = capture
            .get(1)
            .or_else(|| capture.get(2))
            .or_else(|| capture.get(3))
            .map(|v| v.as_str())
            .unwrap_or("");
        if !(value.starts_with('#') || value.starts_with("data:")) {
            return Err("reverse_document_invalid：UI不能引用外部资源或其他文件".into());
        }
    }
    if lower.contains("@import")
        || lower.contains("url(")
        || lower.contains("<iframe")
        || lower.contains("<base")
        || lower.contains("http-equiv")
        || lower.contains("srcset")
    {
        return Err("reverse_document_invalid：UI含外部依赖/重定向或嵌入文档".into());
    }
    let at = lower.find("<head>").ok_or("缺head")? + "<head>".len();
    let csp = "<meta http-equiv=\"Content-Security-Policy\" content=\"default-src 'none'; style-src 'unsafe-inline'; script-src 'unsafe-inline'; img-src data:; font-src data:; connect-src 'none'; base-uri 'none'; form-action 'none'; frame-src 'none'; object-src 'none'; sandbox allow-scripts\">";
    Ok(format!("{}{}{}", &content[..at], csp, &content[at..]))
}
fn mkdir(
    root: &Path,
    relative: &Path,
    before: &mut dyn FnMut() -> Result<(), String>,
) -> Result<PathBuf, String> {
    let root_text = root
        .to_str()
        .ok_or("reverse_document_invalid：项目路径不是UTF-8")?;
    let mut current = PathBuf::new();
    for part in relative.components() {
        if !matches!(part, std::path::Component::Normal(_)) {
            return Err("reverse_document_invalid：目录越界".into());
        }
        current.push(part);
        let pinned =
            guard::RootedPath::new(root_text, current.to_str().ok_or("目录不是UTF-8")?, true)?;
        if !pinned.path.exists() {
            before()?;
            pinned.verify()?;
            // One component per call: every actual directory operation has its own authorization check.
            files::ensure_directory(root, &current)?;
        }
        pinned.verify()?;
        if !pinned.path.is_dir() {
            return Err("reverse_document_conflict：目标目录不是目录".into());
        }
    }
    let canonical_root = std::fs::canonicalize(root).map_err(|e| e.to_string())?;
    files::checked_path(&canonical_root, relative.to_str().ok_or("目录不是UTF-8")?)
}
fn read_document(pinned: &guard::RootedPath) -> Result<String, String> {
    let mut text = String::new();
    pinned
        .read()?
        .take((LIMIT + 1) as u64)
        .read_to_string(&mut text)
        .map_err(|e| e.to_string())?;
    if text.len() > LIMIT {
        return Err("reverse_document_conflict：已有文档过大".into());
    }
    pinned.verify()?;
    Ok(text)
}
fn write_documents(
    run: &str,
    node: &NodeRun,
    root: &Path,
    output: &str,
    before: &mut dyn FnMut() -> Result<(), String>,
) -> Result<String, String> {
    let batch: Documents = serde_json::from_str(output)
        .map_err(|e| format!("reverse_document_invalid：文档JSON：{e}"))?;
    let kind = node.config["documentKind"]
        .as_str()
        .ok_or("reverse_document_invalid：缺documentKind")?;
    let directory = match kind {
        "prd" => "PRD",
        "lld" => "LLD",
        "db" => "DB",
        "ui" => "UI",
        "test" => "Test",
        _ => return Err("reverse_document_invalid：未知documentKind".into()),
    };
    if batch.documents.is_empty() {
        if matches!(kind, "db" | "ui")
            && batch
                .not_applicable
                .as_deref()
                .is_some_and(|s| !s.trim().is_empty())
        {
            return Ok(json!({"resultAction":"write-design-documents","documentKind":kind,"documents":[],"notApplicable":batch.not_applicable}).to_string());
        }
        return Err("reverse_document_invalid：文档不能为空；仅DB/UI允许说明不适用".into());
    }
    if batch.not_applicable.is_some() {
        return Err("reverse_document_invalid：不适用与文档不能同时提交".into());
    }
    if !token(run) || !token(&node.node_id) || node.attempt < 1 {
        return Err("reverse_document_invalid：run/node/attempt无效".into());
    }
    let extension = if kind == "ui" { "html" } else { "md" };
    let prefix = format!("reverse-{run}-{}-{}-", node.node_id, node.attempt);
    let mut names = BTreeSet::new();
    let mut prepared = vec![];
    for doc in batch.documents {
        if !safe_name(&doc.name, extension)
            || !names.insert(doc.name.to_ascii_lowercase())
            || doc.content.trim().is_empty()
        {
            return Err("reverse_document_invalid：文件名、扩展名、重名或正文无效".into());
        }
        let content = if kind == "ui" {
            html(&doc.content)?
        } else {
            doc.content
        };
        prepared.push((format!("{prefix}{}", doc.name), content));
    }
    let mut relative = PathBuf::from("docs").join(directory);
    if kind == "ui" {
        relative.push(format!("reverse-{run}"));
    }
    let mut progress = vec![];
    let result = (|| {
        mkdir(root, &relative, before)?;
        let root_text = root.to_str().ok_or("项目路径不是UTF-8")?;
        for (name, content) in prepared {
            let rel = relative.join(name);
            let path = rel.to_str().ok_or("路径不是UTF-8")?;
            let pinned = guard::RootedPath::new(root_text, path, true)?;
            let _writer = guard::lock_file(&format!("reverse-document:{}", pinned.path.display()))?;
            let reused = pinned.path.exists();
            if !reused {
                progress.push(json!({"path":path.replace('\\', "/"),"phase":"write-requested","hash":store::hash(&content)}));
                before()?;
                pinned.verify()?;
                let mut file = guard::exclusive(&pinned.path, true)?; // create_new, no overwrite
                file.write_all(content.as_bytes())
                    .and_then(|_| file.sync_all())
                    .map_err(|e| format!("reverse_document_partial：{e}；保留残件供对账"))?;
                drop(file);
            }
            let actual = read_document(&pinned)?;
            if actual != content || store::hash(&actual) != store::hash(&content) {
                return Err(format!(
                    "reverse_document_conflict：{path}内容不同，原件保留"
                ));
            }
            if !reused {
                progress.pop();
            }
            progress.push(json!({"path":path.replace('\\', "/"),"sourceUri":pinned.path,"hash":store::hash(&actual),"content":actual,"mode":if reused {"reused"} else {"created"}}));
        }
        Ok(json!({"resultAction":"write-design-documents","documentKind":kind,"runId":run,"documents":progress,"receipt":{"readBack":true,"atomic":false}}).to_string())
    })();
    result.map_err(|error| partial(error, &progress))
}

#[cfg(test)]
mod tests {
    use super::*;
    fn batch() -> Value {
        json!({"requirements":[
        {"key":"s","kind":"story","parentKey":"f","title":"Story","content":"Full story and AC","evidenceIds":["e"]},
        {"key":"e","kind":"epic","title":"Epic","content":"Full epic","evidenceIds":["e"]},
        {"key":"f","kind":"feature","parentKey":"e","title":"Feature","content":"Full feature","evidenceIds":["e"]}
    ],"evidenceRefs":[{"id":"e","path":"src/main.rs","startLine":1,"endLine":2}],"coverage":[]})
    }
    #[test]
    fn entire_batch_rejects_invalid_graph_body_and_evidence() {
        assert!(parse_requirements(&batch().to_string()).is_ok());
        for bad in [
            "duplicate",
            "parent",
            "cycle",
            "frontmatter",
            "marker",
            "evidence",
            "path",
            "empty",
        ] {
            let mut value = batch();
            match bad {
                "duplicate" => value["requirements"][0]["key"] = json!("e"),
                "parent" => value["requirements"][0]["parentKey"] = json!("missing"),
                "cycle" => value["requirements"][1]["parentKey"] = json!("s"),
                "frontmatter" => {
                    value["requirements"][0]["content"] = json!("---\nid: forged\n---\n")
                }
                "marker" => {
                    value["requirements"][0]["content"] = json!("<!-- nestcraft-reverse:forged -->")
                }
                "evidence" => value["requirements"][0]["evidenceIds"] = json!(["missing"]),
                "path" => value["evidenceRefs"][0]["path"] = json!("../secret"),
                _ => value["requirements"][0]["content"] = json!(" "),
            }
            assert!(parse_requirements(&value.to_string()).is_err(), "{bad}");
        }
    }
    #[test]
    fn frozen_evidence_uses_exact_run_proof_and_fails_closed() {
        let batch = parse_requirements(&batch().to_string()).unwrap();
        let frozen = json!({"__sourceScope":{"snapshotId":"snapshot"},"__reverseSources":{"src/main.rs":{"hash":"pinned"}}});
        let mut calls = 0;
        verify_evidence(&batch.evidence_refs, &frozen, &mut |id, path, proof| {
            calls += 1;
            assert_eq!(id, "snapshot");
            assert_eq!(path, "src/main.rs");
            assert_eq!(proof["hash"], "pinned");
            Ok(b"line1\nline2\n".to_vec())
        })
        .unwrap();
        assert_eq!(calls, 1);
        assert!(
            verify_evidence(&batch.evidence_refs, &json!({}), &mut |_, _, _| panic!(
                "no live-source fallback"
            ))
            .is_err()
        );
        assert!(
            verify_evidence(&batch.evidence_refs, &frozen, &mut |_, _, _| Ok(
                b"one line".to_vec()
            ))
            .is_err()
        );
        assert!(
            verify_evidence(&batch.evidence_refs, &frozen, &mut |_, _, _| Err(
                "hash mismatch".into()
            ))
            .is_err()
        );
    }
    #[derive(Default)]
    struct Fake {
        nodes: Vec<Value>,
        docs: BTreeMap<String, Value>,
        writes: usize,
        crash: bool,
    }
    impl Fake {
        fn call(&mut self, tool: &str, args: &Value) -> Result<Value, String> {
            match tool {
                "get_requirements" => Ok(json!({"requirements":self.nodes})),
                "read_requirement_doc" => {
                    let id = args["entityId"]
                        .as_str()
                        .map(str::to_owned)
                        .unwrap_or_else(|| {
                            args["sourceUri"]
                                .as_str()
                                .unwrap()
                                .trim_end_matches(".md")
                                .to_owned()
                        });
                    self.docs.get(&id).cloned().ok_or("missing".into())
                }
                "write_requirement_doc" => {
                    self.writes += 1;
                    let id = if let Some(id) = args["entityId"].as_str() {
                        assert_eq!(args["expectedDocumentHash"], self.docs[id]["documentHash"]);
                        assert!(args.get("status").is_none());
                        let node = self
                            .nodes
                            .iter_mut()
                            .find(|node| node["entityId"] == id)
                            .unwrap();
                        node["title"] = args["title"].clone();
                        if let Some(parent) = args.get("parentEntityId") {
                            node["parentId"] = parent.clone();
                        }
                        id.to_owned()
                    } else {
                        assert_eq!(args["status"], "待确认");
                        let id = format!(
                            "{}-{}",
                            args["kind"].as_str().unwrap(),
                            self.nodes.len() + 1
                        );
                        self.nodes.push(json!({"entityId":id,"kind":args["kind"],"title":args["title"],"parentId":args["parentEntityId"],"sourceUri":format!("{id}.md"),"children":[]}));
                        id
                    };
                    let text = format!(
                        "---\nid: {id}\nstatus: 待确认\n---\n\n{}",
                        args["content"].as_str().unwrap()
                    );
                    let doc = json!({"sourceUri":format!("{id}.md"),"documentHash":store::hash(&text),"content":text});
                    self.docs.insert(id.clone(), doc);
                    if self.crash {
                        self.crash = false;
                        return Err("crash after durable write".into());
                    }
                    Ok(json!({"entityId":id}))
                }
                _ => panic!("unexpected tool"),
            }
        }
    }
    #[test]
    fn real_ids_parent_chain_full_review_and_crash_retry() {
        let batch = parse_requirements(&batch().to_string()).unwrap();
        let mut fake = Fake {
            crash: true,
            ..Default::default()
        };
        let failure =
            register("run", &batch, &mut |n, a| fake.call(n, a), &mut || Ok(())).unwrap_err();
        assert!(failure.contains("write-requested"));
        assert_eq!(fake.nodes.len(), 1);
        let result: Value = serde_json::from_str(
            &register("run", &batch, &mut |n, a| fake.call(n, a), &mut || Ok(())).unwrap(),
        )
        .unwrap();
        assert_eq!(fake.nodes.len(), 3);
        assert_eq!(fake.writes, 3);
        assert_eq!(result["requirements"][2]["parentEntityId"], "feature-2");
        assert!(result["requirements"][2]["content"]
            .as_str()
            .unwrap()
            .contains("Full story and AC"));
        register("run", &batch, &mut |n, a| fake.call(n, a), &mut || {
            panic!("retry must not write")
        })
        .unwrap();
        assert_eq!(fake.writes, 3);
    }
    #[test]
    fn manual_content_is_never_overwritten_and_updates_use_read_hash() {
        let mut batch = parse_requirements(&batch().to_string()).unwrap();
        let mut fake = Fake::default();
        register("run", &batch, &mut |n, a| fake.call(n, a), &mut || Ok(())).unwrap();
        batch.requirements[0].content = "Revised complete story".into();
        register("run", &batch, &mut |n, a| fake.call(n, a), &mut || Ok(())).unwrap();
        assert_eq!(fake.writes, 4);
        // A same-key revision may rename/reparent without being mistaken for a manual edit.
        batch.requirements[0].title = "Revised story title".into();
        batch.requirements.push(Requirement {
            key: "f2".into(),
            kind: "feature".into(),
            parent_key: Some("e".into()),
            title: "Second feature".into(),
            content: "Full second feature".into(),
            evidence_ids: vec!["e".into()],
        });
        batch.requirements[0].parent_key = Some("f2".into());
        register("run", &batch, &mut |n, a| fake.call(n, a), &mut || Ok(())).unwrap();
        assert_eq!(fake.writes, 6);
        let story = fake
            .nodes
            .iter()
            .find(|node| node["entityId"] == "story-3")
            .unwrap();
        assert_eq!(story["title"], "Revised story title");
        assert_eq!(story["parentId"], "feature-4");
        register("run", &batch, &mut |n, a| fake.call(n, a), &mut || {
            panic!("revised retry writes")
        })
        .unwrap();
        // Human metadata edits must fail old-version verification before any writes.
        for (field, value) in [
            ("title", json!("Human title")),
            ("parentId", json!("feature-2")),
            ("kind", json!("feature")),
        ] {
            let index = fake
                .nodes
                .iter()
                .position(|node| node["entityId"] == "story-3")
                .unwrap();
            let old = fake.nodes[index][field].clone();
            fake.nodes[index][field] = value;
            assert!(
                register("run", &batch, &mut |n, a| fake.call(n, a), &mut || panic!(
                    "manual metadata write"
                ))
                .unwrap_err()
                .contains("人工修改")
            );
            fake.nodes[index][field] = old;
        }
        let old = fake.docs["epic-1"]["content"]
            .as_str()
            .unwrap()
            .replace("Full epic", "Manual content");
        fake.docs.get_mut("epic-1").unwrap()["content"] = json!(old);
        assert!(
            register("run", &batch, &mut |n, a| fake.call(n, a), &mut || panic!(
                "conflict must be preflighted"
            ))
            .unwrap_err()
            .contains("人工修改")
        );
        assert_eq!(fake.writes, 6);
    }
    #[test]
    fn guard_runs_before_tool_write_and_partial_ids_survive_failure() {
        let batch = parse_requirements(&batch().to_string()).unwrap();
        let mut fake = Fake::default();
        let mut checks = 0;
        let error = register("run", &batch, &mut |n, a| fake.call(n, a), &mut || {
            checks += 1;
            if checks == 2 {
                Err("cancelled".into())
            } else {
                Ok(())
            }
        })
        .unwrap_err();
        assert_eq!(fake.writes, 1);
        assert!(error.contains("epic-1"));
        assert!(error.contains("cancelled"));
    }
    #[test]
    fn filenames_and_html_reject_escape_and_external_resources() {
        for name in [
            "../x.md", "a/b.md", "C:x.md", "CON.md", "com1.md", "lpt9.md", "a.md ", "x.html",
            "a\\b.md",
        ] {
            assert!(!safe_name(name, "md"), "{name}");
        }
        assert!(safe_name("设计.md", "md"));
        assert!(html("<html><head></head><body>viewable</body></html>")
            .unwrap()
            .contains("sandbox allow-scripts"));
        for content in [
            "<html><head></head><body><img src='https://evil'></body></html>",
            "<html><head></head><body><iframe></iframe></body></html>",
        ] {
            assert!(html(content).is_err());
        }
    }
    #[cfg(windows)]
    #[test]
    fn create_only_documents_retry_and_conflict() {
        let root = std::env::temp_dir().join(format!("reverse-template-{}", uuid::Uuid::new_v4()));
        std::fs::create_dir(&root).unwrap();
        let node: NodeRun=serde_json::from_value(json!({"id":"nr","nodeId":"node","title":"docs","type":"execute","status":"running","attempt":1,"reason":null,"failureClass":null,"startedAt":null,"endedAt":null,"executionTaskId":null,"executionAttemptId":null,"output":null,"input":null,"consumed":{},"usage":{},"config":{"documentKind":"prd"},"artifact":null,"review":null})).unwrap();
        let output = json!({"documents":[{"name":"draft.md","content":"Full design"}]}).to_string();
        let first = write_documents("run", &node, &root, &output, &mut || Ok(())).unwrap();
        assert!(first.contains("docs/PRD/reverse-run-node-1-draft.md"));
        write_documents("run", &node, &root, &output, &mut || panic!("retry writes")).unwrap();
        assert!(write_documents(
            "run",
            &node,
            &root,
            &output.replace("Full design", "Different"),
            &mut || panic!("conflict writes")
        )
        .is_err());
        assert_eq!(
            std::fs::read_to_string(root.join("docs/PRD/reverse-run-node-1-draft.md")).unwrap(),
            "Full design"
        );
        std::fs::remove_dir_all(root).unwrap();
    }
}
