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

const MODEL_DOCUMENT_INSTRUCTION: &str = r#"宿主 reverse@6 DB 权威输出合同：本说明取代已保存节点提示词中的旧 DB JSON 示例，不修改已保存流程定义。最终仅输出纯 JSON：{"documents":[{"name":"模型.md","content":"完整模型正文","modelKey":"稳定模型键","title":"简短模型名称","featureIds":["FEAT-实际登记编号"]}],"notApplicable":null}。每项仅允许 name/content/modelKey/title/featureIds，均必填；content 不含 YAML front matter 或任何一级标题（#），宿主添加真实 DB 编号与标题。content 必须用 Markdown 表格描述持久化字段：每个实体一个表格，表格前可用二级标题（##）标注实体名，表头固定为 | 序号 | 字段名 | 中文名 | 类型 | 是否必填 | 备注 |（六列，顺序不变）；宿主按此表头校验，缺表格或表头不一致视为无效。modelKey 是稳定业务模型身份，不使用 run/node/attempt；不超过80字符且完整匹配 [A-Za-z0-9]+(?:-[A-Za-z0-9]+)* 的键直接用于 DB 编号，其余键由宿主基于原键计算 SHA-256，不替换字符或压缩键。title 为简短单行名称；name 不作为身份，宿主固定安全文件名。featureIds 必须非空、不重复，逐字引用实际自动登记需求树及回读回执中已存在且唯一的真实 Feature ID，不能使用候选 key/ID、不按名称猜测映射。一个模型可关联多个 Feature，一个 Feature 可关联多个模型，不复制模型实体。无法映射须明确报告阻断，不伪造 Feature、不用不适用掩盖缺映射；仅确认无持久数据设计时允许 documents=[] 且 notApplicable 为非空具体依据。宿主 create-new 或完全相同复用 DB，回读后通过 CAS 向 Feature 的“相关文档”补 ../../DB/<实际文件名.md> 显式 Markdown 链接；同键异内容、人工修改、歧义、哈希漂移、停止与失败保留原件，区分文件已写和关联待完成，不保证跨文件原子性。不直接写需求/DB 文件，不生成测试资料。"#;

pub(super) fn model_document_instruction(node: &NodeRun) -> Option<&'static str> {
    (node.config["resultAction"] == "write-design-documents" && node.config["documentKind"] == "db")
        .then_some(MODEL_DOCUMENT_INSTRUCTION)
}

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
#[derive(Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
struct ModelDocument {
    name: String,
    content: String,
    model_key: String,
    title: String,
    feature_ids: Vec<String>,
}
#[derive(Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
struct ModelDocuments {
    documents: Vec<ModelDocument>,
    not_applicable: Option<String>,
}
struct ModelFeature {
    relative: String,
    content: String,
    hash: String,
}

pub(super) fn materialize_checked(
    pid: &str,
    run_id: &str,
    node: &NodeRun,
    root: &Path,
    output: &str,
    before_write: &mut dyn FnMut() -> Result<(), String>,
    v6_frontend: Option<bool>,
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
            let mut envelope: Value =
                serde_json::from_str(output).map_err(|e| format!("reverse_result_invalid: {e}"))?;
            let augmentation = envelope
                .as_object_mut()
                .and_then(|map| map.remove("augmentationPlan"));
            let candidate_hash = envelope
                .as_object_mut()
                .and_then(|map| map.remove("candidateHash"));
            let batch = parse_requirements(&envelope.to_string())?;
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
            let canonical_root = std::fs::canonicalize(root).map_err(|e| e.to_string())?;
            let _writer = guard::lock_file(&format!(
                "reverse-requirements:{}",
                canonical_root.display()
            ))?;
            if snapshots.get("__requirementsBaseline").is_some() {
                let plan = augmentation
                    .ok_or("reverse_augmentation_invalid: augment run requires mapping plan")?;
                if candidate_hash.as_ref() != Some(&plan["candidateHash"]) {
                    return Err("reverse_augmentation_invalid: candidate binding mismatch".into());
                }
                let _lease = super::reverse_augmentation::project_lease(root, run_id)?;
                let original = super::reverse_augmentation::load_baseline(root, &snapshots)?;
                let allowed = super::reverse_augmentation::run_created(root, run_id, &original)?;
                // The model may map a separately sealed effective baseline, but it
                // may never replace the original T0 authority or add unrelated files.
                let baseline = if let Some(reference) = plan.get("effectiveBaselineRef") {
                    if plan["originalBaselineHash"] != original["baselineHash"]
                        || (reference["baselineHash"] != original["baselineHash"]
                            && reference["effectiveRunId"] != run_id)
                    {
                        return Err("augmentation effective baseline/run mismatch".into());
                    }
                    let effective = super::reverse_augmentation::load_baseline(
                        root,
                        &json!({"__requirementsBaseline":reference}),
                    )?;
                    let effective_docs = effective["documents"]
                        .as_array()
                        .ok_or("effective documents missing")?;
                    for doc in original["documents"]
                        .as_array()
                        .ok_or("original documents missing")?
                    {
                        if !effective_docs.iter().any(|item| {
                            item["relativeUri"] == doc["relativeUri"]
                                && item["documentHash"] == doc["documentHash"]
                        }) {
                            return Err("effective baseline altered original T0".into());
                        }
                    }
                    for doc in effective_docs {
                        if original["documents"].as_array().is_some_and(|docs| {
                            docs.iter()
                                .any(|item| item["relativeUri"] == doc["relativeUri"])
                        }) {
                            continue;
                        }
                        let path = doc["relativeUri"]
                            .as_str()
                            .ok_or("effective path missing")?;
                        if allowed.get(path).map(String::as_str) != doc["documentHash"].as_str() {
                            return Err(
                                "effective baseline contains unverified own addition".into()
                            );
                        }
                    }
                    // Actual source drift is checked after explicit same-plan intent
                    // reconciliation below, so a crash-after-write may be reconciled
                    // rather than mistaken for an unrelated effective-baseline edit.
                    effective
                } else {
                    original.clone()
                };
                let entries =
                    super::reverse_augmentation::validate_plan(&envelope, &plan, &baseline)?;
                return register_augmentation(
                    run_id,
                    root,
                    &batch,
                    &plan,
                    &original,
                    &entries,
                    &mut |name, args| ai_tools::run_tool(&context, name, args),
                    before_write,
                );
            }
            if augmentation.is_some() || candidate_hash.is_some() {
                return Err(
                    "reverse_augmentation_invalid: plan provided without frozen baseline".into(),
                );
            }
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
            let registered = register(
                run_id,
                &batch,
                &mut |name, args| ai_tools::run_tool(&context, name, args),
                before_write,
            )?;
            // CR-208：登记回执落盘后按回执写入 Feature 来源台账（台账失败不影响登记回执）。
            super::reverse_score::record_reverse_origins_from_receipts(pid, run_id, &registered);
            Ok(registered)
        }
        Some("write-design-documents") => {
            write_documents(run_id, node, root, output, before_write, v6_frontend)
        }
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

fn register_augmentation(
    run_id: &str,
    root: &Path,
    batch: &Requirements,
    plan: &Value,
    baseline: &Value,
    entries: &BTreeMap<String, Value>,
    tool: &mut Tool<'_>,
    before: &mut dyn FnMut() -> Result<(), String>,
) -> Result<String, String> {
    use super::reverse_augmentation as augmentation;
    if !token(run_id) {
        return Err("reverse_augmentation_invalid: invalid run identity".into());
    }
    let plan_hash = store::hash(plan.to_string());
    let journal = format!(
        ".nestcraft/orchestration-runs/{run_id}/augmentation/{}",
        augmentation::hash_segment(&plan_hash)?
    );
    augmentation::immutable(root, &format!("{journal}/plan.json"), &plan.to_string())?;
    let mut progress = vec![];
    let mut allowed = augmentation::run_created(root, run_id, baseline)?;
    let result = (|| {
        before()?;
        let mut ids = BTreeMap::<String, String>::new();
        for (key, entry) in entries {
            if entry["action"] == "reuse" {
                ids.insert(
                    key.clone(),
                    entry["existingEntityId"]
                        .as_str()
                        .ok_or("reuse id missing")?
                        .to_owned(),
                );
            }
        }
        // Reconcile the entire prior created set before checking baseline drift.
        let current = crate::commands::projects::collect_requirement_sources(root)?;
        for kind in ["epic", "feature", "story"] {
            for row in batch
                .requirements
                .iter()
                .filter(|row| row.kind == kind && entries[&row.key]["action"] == "create")
            {
                let parent = row
                    .parent_key
                    .as_ref()
                    .and_then(|key| ids.get(key).cloned());
                if row.parent_key.is_some() && parent.is_none() {
                    continue;
                }
                let local = entries[&row.key]
                    .get("hostEntityHash")
                    .cloned()
                    .unwrap_or_else(|| json!(content_body(&row.content)));
                let stable_key =
                    store::hash(json!([row.kind, parent, row.title, local]).to_string());
                let mut stable_row = row.clone();
                stable_row.key = stable_key.clone();
                let request_path = format!("{journal}/{}-requested.json", row.key);
                let intent = guard::RootedPath::new(
                    root.to_str().ok_or("non UTF8 root")?,
                    &request_path,
                    true,
                )?;
                if !intent.path.exists() {
                    continue;
                }
                let desired = marked_body("augmentation-v1", &stable_row, parent.as_deref());
                let request = json!({"runId":run_id,"planHash":plan_hash,"key":row.key,"identity":identity("augmentation-v1",&stable_key),"kind":kind,"parentEntityId":parent,"bodyHash":store::hash(&desired)});
                augmentation::immutable(root, &request_path, &request.to_string())?;
                for source in &current.sources {
                    let doc = crate::commands::projects::read_requirement_source(
                        root,
                        &source.source_uri,
                        source.document_hash.as_deref(),
                    )?;
                    if doc.content.contains(&format!(
                        "{MARKER}{} ",
                        identity("augmentation-v1", &stable_key)
                    )) {
                        let node = source
                            .node
                            .as_ref()
                            .ok_or("augmentation recovery missing node")?;
                        if node.kind != kind
                            || node.parent_id != parent
                            || node.title != row.title
                            || body(&doc.content)? != desired
                            || allowed
                                .get(&source.relative_uri)
                                .is_some_and(|hash| hash != &doc.document_hash)
                        {
                            return Err("augmentation recovery collision/changed original".into());
                        }
                        allowed.insert(source.relative_uri.clone(), doc.document_hash.clone());
                        let complete_path = format!("{journal}/{}-complete.json", row.key);
                        let complete = guard::RootedPath::new(
                            root.to_str().ok_or("non UTF8 root")?,
                            &complete_path,
                            true,
                        )?;
                        if complete.path.exists() {
                            let mut text = String::new();
                            complete
                                .read()?
                                .take((LIMIT + 1) as u64)
                                .read_to_string(&mut text)
                                .map_err(|e| e.to_string())?;
                            complete.verify()?;
                            let previous: Value = serde_json::from_str(&text)
                                .map_err(|_| "augmentation journal corrupt")?;
                            if previous["documentHash"] != doc.document_hash
                                || previous["entityId"] != node.entity_id
                                || previous["planHash"] != plan_hash
                            {
                                return Err("augmentation_conflict: previously created file was manually edited".into());
                            }
                        } else if node.status.as_deref() != Some("待澄清") {
                            return Err(
                                "augmentation_conflict: unacknowledged creation metadata edited"
                                    .into(),
                            );
                        }
                        ids.insert(row.key.clone(), node.entity_id.clone());
                    }
                }
            }
        }
        augmentation::verify_current(root, baseline, &allowed)?;
        let mut receipts = vec![];
        for kind in ["epic", "feature", "story"] {
            for row in batch.requirements.iter().filter(|row| row.kind == kind) {
                let entry = &entries[&row.key];
                let action = entry["action"].as_str().ok_or("mapping action missing")?;
                if action != "create" {
                    receipts.push(json!({"key":row.key,"kind":kind,"entityId":entry["existingEntityId"],"mode":action,"reason":entry["reason"],"comparison":entry["comparison"],"expectedDocumentHash":entry["expectedDocumentHash"]}));
                    continue;
                }
                let parent = row
                    .parent_key
                    .as_ref()
                    .map(|key| {
                        ids.get(key)
                            .cloned()
                            .ok_or("augmentation parent unresolved")
                    })
                    .transpose()?;
                // Stable across runs, and based on the FULL body, type and actual parent.
                // This is only exact host-owned duplicate detection, not semantic matching.
                let local = entries[&row.key]
                    .get("hostEntityHash")
                    .cloned()
                    .unwrap_or_else(|| json!(content_body(&row.content)));
                let stable_key =
                    store::hash(json!([row.kind, parent, row.title, local]).to_string());
                let mut stable_row = row.clone();
                stable_row.key = stable_key.clone();
                let desired = marked_body("augmentation-v1", &stable_row, parent.as_deref());
                let request_path = format!("{journal}/{}-requested.json", row.key);
                let complete_path = format!("{journal}/{}-complete.json", row.key);
                let request = json!({"runId":run_id,"planHash":plan_hash,"key":row.key,"identity":identity("augmentation-v1",&stable_key),"kind":kind,"parentEntityId":parent,"bodyHash":store::hash(&desired)});
                let requested = guard::RootedPath::new(
                    root.to_str().ok_or("non UTF8 root")?,
                    &request_path,
                    true,
                )?
                .path
                .exists();
                let current = crate::commands::projects::collect_requirement_sources(root)?;
                let mut recovered = None;
                for source in &current.sources {
                    let doc = crate::commands::projects::read_requirement_source(
                        root,
                        &source.source_uri,
                        source.document_hash.as_deref(),
                    )?;
                    let exact_identity = doc.content.contains(&format!(
                        "{MARKER}{} ",
                        identity("augmentation-v1", &stable_key)
                    ));
                    if !exact_identity
                        && source.node.as_ref().is_some_and(|node| {
                            node.kind == row.kind
                                && node.parent_id == parent
                                && node.title == row.title
                        })
                    {
                        // Same title is NOT identity. Both exact legacy duplicates and
                        // different-body homonyms require an explicit review mapping.
                        return Err("augmentation_duplicate_or_ambiguous: same parent/type/title already exists; compare original business and AC, map reuse or needs_review".into());
                    }
                    if exact_identity {
                        if !requested
                            || baseline["documents"].as_array().is_some_and(|docs| {
                                docs.iter()
                                    .any(|doc| doc["relativeUri"] == source.relative_uri)
                            })
                        {
                            return Err("augmentation_duplicate: exact existing host-owned business entity; map reuse/needs_review, do not create".into());
                        }
                        let node = source
                            .node
                            .as_ref()
                            .ok_or("augmentation recovery source identity missing")?;
                        if recovered.is_some()
                            || node.kind != row.kind
                            || node.parent_id != parent
                            || node.title != row.title
                            || body(&doc.content)? != desired
                        {
                            return Err(
                                "augmentation_conflict: recovery identity/body/parent mismatch"
                                    .into(),
                            );
                        }
                        recovered = Some((node.entity_id.clone(), doc));
                    }
                }
                if let Some((_, doc)) = &recovered {
                    allowed.insert(doc.source.relative_uri.clone(), doc.document_hash.clone());
                }
                augmentation::verify_current(root, baseline, &allowed)?;
                // Persist intent before calling a non-transactional write tool. A failed
                // response is UNKNOWN, never an automatic retry. Explicit retries may
                // reconcile a complete matching marker but may not blindly re-create.
                if requested && recovered.is_none() {
                    return Err("augmentation_unknown: prior write intent without provable completed file; reconcile explicitly".into());
                }
                augmentation::immutable(root, &request_path, &request.to_string())?;
                let (id, doc, mode) = if let Some((id, doc)) = recovered {
                    (
                        id,
                        serde_json::to_value(doc).map_err(|e| e.to_string())?,
                        "reconciled",
                    )
                } else {
                    mkdir(
                        root,
                        &PathBuf::from("docs/Plan").join(match kind {
                            "epic" => "Epic",
                            "feature" => "Feature",
                            _ => "Story",
                        }),
                        before,
                    )?;
                    before()?;
                    augmentation::verify_current(root, baseline, &allowed)?;
                    let mut args =
                        json!({"kind":kind,"title":row.title,"content":desired,"status":"待澄清"});
                    if let Some(parent) = &parent {
                        args["parentEntityId"] = json!(parent);
                    }
                    progress.push(
                        json!({"key":row.key,"phase":"write-requested","planHash":plan_hash}),
                    );
                    let response = tool("write_requirement_doc", &args)?;
                    let id = response["entityId"]
                        .as_str()
                        .filter(|s| !s.is_empty())
                        .ok_or("augmentation_unknown: tool returned no real ID")?
                        .to_owned();
                    let doc = tool("read_requirement_doc", &json!({"entityId":id}))?;
                    (id, doc, "created")
                };
                before()?;
                let content = doc["content"]
                    .as_str()
                    .ok_or("augmentation readback missing body")?;
                if body(content)? != desired
                    || doc["documentHash"] != crate::commands::projects::document_hash(content)
                {
                    return Err("augmentation_conflict: complete readback/hash mismatch".into());
                }
                let visible = tree(tool)?
                    .into_iter()
                    .find(|node| node["entityId"] == id)
                    .ok_or("augmentation tree readback missing ID")?;
                if visible["kind"] != row.kind
                    || visible["title"] != row.title
                    || visible["parentId"] != json!(parent)
                {
                    return Err("augmentation_conflict: tree identity/parent mismatch".into());
                }
                let source_uri = doc["sourceUri"]
                    .as_str()
                    .or_else(|| doc["source"]["sourceUri"].as_str())
                    .ok_or("augmentation readback missing sourceUri")?;
                let checked = std::fs::canonicalize(source_uri).map_err(|e| e.to_string())?;
                let canonical = std::fs::canonicalize(root).map_err(|e| e.to_string())?;
                let relative = checked
                    .strip_prefix(canonical)
                    .map_err(|_| "augmentation path escaped root")?
                    .to_string_lossy()
                    .replace('\\', "/");
                allowed.insert(
                    relative.clone(),
                    doc["documentHash"]
                        .as_str()
                        .ok_or("augmentation documentHash missing")?
                        .to_owned(),
                );
                let receipt = json!({"key":row.key,"entityId":id,"kind":kind,"parentEntityId":parent,"sourceUri":source_uri,"relativeUri":relative,"documentHash":doc["documentHash"],"mode":mode,"planHash":plan_hash});
                let mut durable_receipt = receipt.clone();
                durable_receipt["mode"] = json!("created");
                augmentation::immutable(root, &complete_path, &durable_receipt.to_string())?;
                ids.insert(row.key.clone(), id);
                progress.push(receipt.clone());
                receipts.push(receipt);
                augmentation::verify_current(root, baseline, &allowed)?;
            }
        }
        before()?;
        augmentation::verify_current(root, baseline, &allowed)?;
        let final_tree = tree(tool)?;
        for receipt in &receipts {
            if receipt["mode"] == "reuse"
                && !final_tree.iter().any(|node| {
                    node["entityId"] == receipt["entityId"] && node["kind"] == receipt["kind"]
                })
            {
                return Err("augmentation final reuse not visible".into());
            }
        }
        let created = receipts
            .iter()
            .filter(|r| matches!(r["mode"].as_str(), Some("created" | "reconciled")))
            .count();
        let reused = receipts.iter().filter(|r| r["mode"] == "reuse").count();
        let suggestions = receipts
            .iter()
            .filter(|r| r["mode"] == "needs_review")
            .count();
        let visible = created + reused;
        Ok(json!({"resultAction":"register-requirements","runId":run_id,"augmentation":{"schemaVersion":1,"planHash":plan_hash,"candidateHash":plan["candidateHash"],"baselineHash":baseline["baselineHash"],"plan":plan,"created":created,"reused":reused,"needsReview":suggestions,"semanticCoverage":"unverified"},"requirements":receipts,"coverage":batch.coverage,"receipt":{"visible":visible>0,"count":visible,"suggestionCount":suggestions,"allCandidatesVisible":suggestions==0,"processed":true,"readBack":true,"atomic":false}}).to_string())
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
fn model_field_table(content: &str) -> bool {
    const HEADER: [&str; 6] = ["序号", "字段名", "中文名", "类型", "是否必填", "备注"];
    content.lines().any(|line| {
        let cells: Vec<&str> = line.split('|').map(str::trim).collect();
        cells.len() == 8 && cells[1..7] == HEADER
    })
}

fn model_id(key: &str) -> Result<String, String> {
    if key.trim() != key || key.is_empty() || key.len() > 512 || key.chars().any(char::is_control) {
        return Err("reverse_model_invalid：稳定模型键无效".into());
    }
    let segment = if key.len() <= 80
        && key.split('-').all(|part| {
            !part.is_empty()
                && part
                    .bytes()
                    .all(|character| character.is_ascii_alphanumeric())
        }) {
        key.to_ascii_lowercase()
    } else {
        format!("h-{}", store::hash(key).trim_start_matches("sha256:"))
    };
    Ok(format!("DB-{segment}"))
}
fn feature_id(id: &str) -> bool {
    id.strip_prefix("FEAT-")
        .is_some_and(|number| !number.is_empty() && number.bytes().all(|b| b.is_ascii_digit()))
}
fn model_features(
    root: &Path,
    ids: &BTreeSet<String>,
) -> Result<BTreeMap<String, ModelFeature>, String> {
    let sources = crate::commands::projects::collect_requirement_sources(root)?;
    if !sources.complete {
        return Err("reverse_model_feature_invalid：需求源清单不完整，无法核验唯一Feature".into());
    }
    let mut features = BTreeMap::new();
    for id in ids {
        let matches: Vec<_> = sources
            .sources
            .iter()
            .filter(|source| {
                source
                    .node
                    .as_ref()
                    .is_some_and(|node| node.entity_id == *id)
            })
            .collect();
        if matches.len() != 1 {
            return Err(format!(
                "reverse_model_feature_invalid：{id}缺失或存在歧义（{}个源），不猜测关联",
                matches.len()
            ));
        }
        let source = matches[0];
        if source
            .node
            .as_ref()
            .is_none_or(|node| node.kind != "feature")
            || source.error.is_some()
            || !source.relative_uri.starts_with("docs/Plan/Feature/")
            || !safe_relative(&source.relative_uri)
            || !source.relative_uri.ends_with(".md")
        {
            return Err(format!(
                "reverse_model_feature_invalid：{id}不是有效Feature原件"
            ));
        }
        let pinned = guard::RootedPath::new(
            root.to_str().ok_or("项目路径不是UTF-8")?,
            &source.relative_uri,
            false,
        )?;
        let content = read_document(&pinned)?;
        let hash = crate::commands::projects::document_hash(&content);
        if source.document_hash.as_deref() != Some(hash.as_str()) {
            return Err(format!("reverse_model_feature_changed：{id}源哈希漂移"));
        }
        features.insert(
            id.clone(),
            ModelFeature {
                relative: source.relative_uri.clone(),
                content,
                hash,
            },
        );
    }
    Ok(features)
}
fn check_model_features(
    root: &Path,
    expected: &BTreeMap<String, ModelFeature>,
    ids: &BTreeSet<String>,
) -> Result<(), String> {
    let actual = model_features(root, ids)?;
    for id in ids {
        if actual[id].relative != expected[id].relative || actual[id].hash != expected[id].hash {
            return Err(format!(
                "reverse_model_feature_changed：{id}人工编辑或CAS哈希漂移，原件保留"
            ));
        }
    }
    Ok(())
}
fn model_link_patch(content: &str, id: &str, title: &str, name: &str) -> Result<String, String> {
    let newline = if content.contains("\r\n") {
        "\r\n"
    } else {
        "\n"
    };
    let target = format!("../../DB/{name}");
    let mut section = None;
    let mut end = content.len();
    let mut offset = 0;
    let mut frontmatter = content.starts_with("---\n") || content.starts_with("---\r\n");
    let mut fence: Option<(char, usize)> = None;
    let mut linked = false;
    for line in content.split_inclusive('\n') {
        let trimmed = line.trim();
        if frontmatter {
            if offset > 0 && trimmed == "---" {
                frontmatter = false;
            }
            offset += line.len();
            continue;
        }
        let unindented = line.trim_start_matches(' ');
        let structural = line.len() - unindented.len() <= 3 && !unindented.starts_with('\t');
        if structural && (trimmed.starts_with("```") || trimmed.starts_with("~~~")) {
            let marker = trimmed.chars().next().unwrap();
            let count = trimmed
                .chars()
                .take_while(|character| *character == marker)
                .count();
            match fence {
                Some((opening, length))
                    if opening == marker
                        && count >= length
                        && trimmed[count..].trim().is_empty() =>
                {
                    fence = None
                }
                None => fence = Some((marker, count)),
                _ => (),
            }
            offset += line.len();
            continue;
        }
        if fence.is_none() && structural {
            if trimmed == "## 相关文档" {
                if section.is_some() {
                    return Err("reverse_model_feature_conflict：相关文档章节重复，原件保留".into());
                }
                section = Some(offset + line.len());
            } else if section.is_some()
                && end == content.len()
                && (trimmed.starts_with("## ") || trimmed.starts_with("# "))
            {
                end = offset;
            }
            if section.is_some() && offset < end && line.contains(&format!("]({target})")) {
                linked = true;
            }
        }
        offset += line.len();
    }
    if frontmatter || fence.is_some() {
        return Err("reverse_model_feature_conflict：原件YAML或代码围栏未闭合，保留待核验".into());
    }
    if linked {
        return Ok(content.to_owned());
    }
    let label = title
        .replace('\\', "\\\\")
        .replace('[', "\\[")
        .replace(']', "\\]");
    let link = format!("- [{id}：{label}]({target}){newline}");
    let addition = if section.is_some() {
        format!(
            "{}{link}{newline}",
            if content[..end].ends_with('\n') {
                ""
            } else {
                newline
            }
        )
    } else {
        format!("{newline}{newline}## 相关文档{newline}{newline}{link}")
    };
    let mut result = content.to_owned();
    result.insert_str(end, &addition);
    if result.len() > LIMIT {
        return Err("reverse_model_feature_conflict：补链后原件超过8MiB".into());
    }
    Ok(result)
}
fn model_feature_cas(
    root: &Path,
    id: &str,
    target: &ModelFeature,
    desired: &str,
    before: &mut dyn FnMut() -> Result<(), String>,
) -> Result<(), String> {
    let root_text = root.to_str().ok_or("项目路径不是UTF-8")?;
    let pinned = guard::RootedPath::new(root_text, &target.relative, false)?;
    let _writer = guard::lock_file(&format!("reverse-model-feature:{}", pinned.path.display()))?;
    let temporary_relative = format!(
        "{}.reverse-{}.tmp",
        target.relative,
        uuid::Uuid::new_v4().simple()
    );
    let temporary = guard::RootedPath::new(root_text, &temporary_relative, true)?;
    let result = (|| {
        before()?;
        // The native lock file is shared with automatic reconciliation, regardless of the permit label.
        let _lease =
            crate::commands::sync::reverse_fields::project_write_lease(root, "reverse-model-db")?;
        let current = model_features(root, &BTreeSet::from([id.to_owned()]))?;
        if current[id].relative != target.relative
            || current[id].hash != target.hash
            || crate::commands::projects::document_hash(&read_document(&pinned)?) != target.hash
        {
            return Err("reverse_model_feature_changed：CAS哈希漂移，原件保留".into());
        }
        temporary.verify()?;
        let mut file = guard::exclusive(&temporary.path, true)?;
        file.write_all(desired.as_bytes())
            .and_then(|_| file.sync_all())
            .map_err(|e| format!("reverse_model_feature_stage：{e}"))?;
        drop(file);
        if read_document(&temporary)? != desired {
            return Err("reverse_model_feature_stage：暂存回读不一致".into());
        }
        before()?;
        pinned.verify()?;
        temporary.verify()?;
        let current = model_features(root, &BTreeSet::from([id.to_owned()]))?;
        if current[id].relative != target.relative
            || current[id].hash != target.hash
            || crate::commands::projects::document_hash(&read_document(&pinned)?) != target.hash
        {
            return Err("reverse_model_feature_changed：CAS哈希漂移，原件保留".into());
        }
        // The last hash check is point-in-time; this is not a cross-process atomic CAS.
        std::fs::rename(&temporary.path, &pinned.path)
            .map_err(|e| format!("reverse_model_feature_replace：{e}"))?;
        if read_document(&pinned)? != desired {
            return Err("reverse_model_feature_changed：写后回读不一致".into());
        }
        Ok(())
    })();
    result.map_err(|error: String| {
        format!("{error}；Feature关联未确认；若存在暂存件则保留于{temporary_relative}")
    })
}
fn write_model_documents(
    run: &str,
    node: &NodeRun,
    root: &Path,
    output: &str,
    before: &mut dyn FnMut() -> Result<(), String>,
) -> Result<String, String> {
    let batch: ModelDocuments = serde_json::from_str(output)
        .map_err(|e| format!("reverse_model_invalid：文档JSON：{e}"))?;
    if batch.documents.is_empty() {
        if batch
            .not_applicable
            .as_deref()
            .is_some_and(|reason| !reason.trim().is_empty())
        {
            return Ok(json!({"resultAction":"write-design-documents","documentKind":"db","documents":[],"notApplicable":batch.not_applicable}).to_string());
        }
        return Err("reverse_model_invalid：DB模型不能为空；无持久数据设计须给出不适用依据".into());
    }
    if batch.not_applicable.is_some() || !token(run) || !token(&node.node_id) || node.attempt < 1 {
        return Err("reverse_model_invalid：不适用与文档同时提交或运行身份无效".into());
    }
    let mut keys = BTreeSet::new();
    let mut feature_ids = BTreeSet::new();
    let mut prepared = vec![];
    for mut doc in batch.documents {
        let id = model_id(&doc.model_key)?;
        let name = format!("{id}.md");
        let ids: BTreeSet<_> = doc.feature_ids.iter().cloned().collect();
        if !safe_name(&doc.name, "md")
            || !safe_name(&name, "md")
            || !keys.insert(id.clone())
            || doc.content.trim().is_empty()
            || doc.content.trim_start().starts_with("---")
            || doc.content.trim_start().starts_with("# ")
            || !model_field_table(&doc.content)
            || doc.title.trim() != doc.title
            || doc.title.is_empty()
            || doc.title.chars().count() > 80
            || doc.title.chars().any(char::is_control)
            || ids.is_empty()
            || ids.len() != doc.feature_ids.len()
            || ids.iter().any(|id| !feature_id(id))
        {
            return Err(
                "reverse_model_invalid：模型文件名、正文、字段表格、标题、重复模型键或Feature ID清单无效"
                    .into(),
            );
        }
        doc.feature_ids = ids.into_iter().collect();
        feature_ids.extend(doc.feature_ids.iter().cloned());
        let content = format!("---\nid: {id}\ntype: db\nmodelKey: {}\ntitle: {}\nfeatureIds: {}\n---\n# {id}：{}\n\n{}\n", json!(doc.model_key), json!(doc.title), json!(doc.feature_ids), doc.title, doc.content.trim_end_matches('\n'));
        if content.len() > LIMIT {
            return Err("reverse_model_invalid：模型文档超过8MiB".into());
        }
        prepared.push((id, name, content, doc.title, doc.feature_ids));
    }
    let mut features = model_features(root, &feature_ids)?;
    let mut progress = vec![];
    let result = (|| {
        mkdir(root, Path::new("docs/DB"), before)?;
        for (id, name, content, title, ids) in prepared {
            let relative = format!("docs/DB/{name}");
            let pinned =
                guard::RootedPath::new(root.to_str().ok_or("项目路径不是UTF-8")?, &relative, true)?;
            let _writer = guard::lock_file(&format!("reverse-document:{}", pinned.path.display()))?;
            let mut reused = pinned.path.exists();
            let index = progress.len();
            progress.push(json!({"modelId":id,"path":relative,"fileState":"not-written","associationState":"pending","featureIds":ids,"associations":[]}));
            if !reused {
                before()?;
                pinned.verify()?;
                check_model_features(root, &features, &feature_ids)?;
                reused = pinned.path.exists();
                if !reused {
                    progress[index]["fileState"] = json!("write-requested");
                    let mut file = guard::exclusive(&pinned.path, true)?;
                    file.write_all(content.as_bytes())
                        .and_then(|_| file.sync_all())
                        .map_err(|e| format!("reverse_model_partial：{e}；保留残件供对账"))?;
                    drop(file);
                    progress[index]["fileState"] = json!("written");
                }
            }
            let actual = read_document(&pinned)?;
            if actual != content {
                progress[index]["fileState"] = json!(if reused {
                    "existing-conflict"
                } else {
                    "readback-conflict"
                });
                return Err(format!(
                    "reverse_model_conflict：{id}同键异内容或原件人工修改，文件保留"
                ));
            }
            progress[index]["fileState"] = json!("read-back");
            progress[index]["mode"] = json!(if reused { "reused" } else { "created" });
            progress[index]["sourceUri"] = json!(pinned.path);
            progress[index]["hash"] = json!(store::hash(&actual));
            progress[index]["content"] = json!(actual);
            for feature_id in ids {
                check_model_features(root, &features, &feature_ids)?;
                let target = &features[&feature_id];
                let desired = model_link_patch(&target.content, &id, &title, &name)?;
                let associations = progress[index]["associations"].as_array_mut().unwrap();
                let association = associations.len();
                associations
                    .push(json!({"featureId":feature_id,"path":target.relative,"state":"pending"}));
                let mode = if desired == target.content {
                    "reused"
                } else {
                    progress[index]["associations"][association]["state"] =
                        json!("write-requested");
                    model_feature_cas(root, &feature_id, target, &desired, &mut || {
                        before()?;
                        if read_document(&pinned)? != content {
                            return Err(
                                "reverse_model_conflict：DB原件在关联前漂移，关联未完成".into()
                            );
                        }
                        Ok(())
                    })?;
                    "updated"
                };
                let pinned = guard::RootedPath::new(
                    root.to_str().ok_or("项目路径不是UTF-8")?,
                    &target.relative,
                    false,
                )?;
                let actual = read_document(&pinned)?;
                if actual != desired {
                    return Err("reverse_model_feature_changed：关联回读不一致".into());
                }
                let hash = crate::commands::projects::document_hash(&actual);
                progress[index]["associations"][association] = json!({"featureId":feature_id,"path":target.relative,"state":"read-back","mode":mode,"documentHash":hash});
                let relative = target.relative.clone();
                features.insert(
                    feature_id,
                    ModelFeature {
                        relative,
                        content: actual,
                        hash,
                    },
                );
            }
            progress[index]["associationState"] = json!("complete");
        }
        check_model_features(root, &features, &feature_ids)?;
        for receipt in &mut progress {
            let pinned = guard::RootedPath::new(
                root.to_str().ok_or("项目路径不是UTF-8")?,
                receipt["path"].as_str().ok_or("缺模型路径")?,
                false,
            )?;
            if read_document(&pinned)? != receipt["content"].as_str().ok_or("缺模型回读")? {
                receipt["fileState"] = json!("readback-conflict");
                return Err(
                    "reverse_model_conflict：最终模型原件漂移，保留已写关联，需重新对账".into(),
                );
            }
        }
        Ok(json!({"resultAction":"write-design-documents","documentKind":"db","runId":run,"documents":progress,"receipt":{"readBack":true,"associationsComplete":true,"atomic":false}}).to_string())
    })();
    result.map_err(|error| json!({"error":error,"partial":true,"progress":progress,"receipt":{"atomic":false,"associationsComplete":false},"note":"文件与Feature关联分别回执；已写文件与暂存件保留，未确认关联需重试对账，不保证原子性"}).to_string())
}
fn write_documents(
    run: &str,
    node: &NodeRun,
    root: &Path,
    output: &str,
    before: &mut dyn FnMut() -> Result<(), String>,
    v6_frontend: Option<bool>,
) -> Result<String, String> {
    if v6_frontend.is_some() && node.config["documentKind"] == "db" {
        return write_model_documents(run, node, root, output, before);
    }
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
        if kind == "ui" && v6_frontend == Some(true) {
            return Err(
                "reverse_document_invalid：项目存在前端，UI资料为必交，不能用不适用代替".into(),
            );
        }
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
mod cr207_model_tests {
    use super::*;

    fn node(kind: &str, attempt: i64) -> NodeRun {
        serde_json::from_value(json!({"id":"nr","nodeId":kind,"title":"资料","type":"execute","status":"running","attempt":attempt,"reason":null,"failureClass":null,"startedAt":null,"endedAt":null,"executionTaskId":null,"executionAttemptId":null,"output":null,"input":null,"consumed":{},"usage":{},"config":{"documentKind":kind},"artifact":null,"review":null})).unwrap()
    }
    fn model(key: &str, ids: &[&str]) -> Value {
        json!({"name":"模型.md","content":"## 账户\n\n| 序号 | 字段名 | 中文名 | 类型 | 是否必填 | 备注 |\n| --- | --- | --- | --- | --- | --- |\n| 1 | principal | 本金 | DECIMAL | 是 | 开户金额 |\n","modelKey":key,"title":"账户模型","featureIds":ids})
    }
    #[test]
    fn cr207_model_metadata_is_v6_db_only() {
        let output = json!({"documents":[model("account", &["FEAT-001"])]}).to_string();
        for (kind, version) in [
            ("db", None),
            ("prd", Some(false)),
            ("lld", Some(true)),
            ("ui", Some(true)),
        ] {
            let error = write_documents(
                "run",
                &node(kind, 1),
                Path::new("."),
                &output,
                &mut || panic!("metadata leaked into writes"),
                version,
            )
            .unwrap_err();
            assert!(error.contains("unknown field"), "{error}");
        }
        let legacy = json!({"documents":[{"name":"model.md","content":"Legacy"}]}).to_string();
        let error = write_documents(
            "run",
            &node("db", 1),
            Path::new("."),
            &legacy,
            &mut || panic!("missing v6 metadata"),
            Some(false),
        )
        .unwrap_err();
        assert!(error.contains("missing field"));
        let mut unknown = model("account", &["FEAT-001"]);
        unknown["guessedFeature"] = json!("利息计算");
        assert!(serde_json::from_value::<ModelDocuments>(json!({"documents":[unknown]})).is_err());
    }
    #[test]
    fn cr207_model_content_requires_fixed_field_table() {
        let table = "| 序号 | 字段名 | 中文名 | 类型 | 是否必填 | 备注 |\n| --- | --- | --- | --- | --- | --- |\n| 1 | principal | 本金 | DECIMAL | 是 | 开户金额 |\n";
        for valid in [
            table,
            &format!("## 账户\n\n{table}"),
            &format!("|序号|字段名|中文名|类型|是否必填|备注|\n{table}"),
        ] {
            assert!(model_field_table(valid), "{valid}");
        }
        for invalid in [
            "",
            "## 账户\n\n本金与收益明细。\n",
            "| 序号 | 字段名 | 名称 | 类型 | 是否必填 | 备注 |\n",
            "| 序号 | 字段名 | 中文名 | 类型 | 是否必填 |  |\n",
            "| 序号 | 字段名 | 中文名 | 类型 | 是否必填 | 备注 | 额外 |\n",
        ] {
            assert!(!model_field_table(invalid), "{invalid}");
        }
        let mut missing = model("account", &["FEAT-001"]);
        missing["content"] = json!("## 账户\n\n本金与收益明细。\n");
        let error = write_documents(
            "run",
            &node("db", 1),
            Path::new("."),
            &json!({"documents":[missing]}).to_string(),
            &mut || panic!("missing table must not write"),
            Some(false),
        )
        .unwrap_err();
        assert!(error.contains("字段表格"), "{error}");
    }
    #[test]
    fn cr207_model_keys_are_stable_safe_and_not_run_scoped() {
        assert_eq!(model_id("Account-01").unwrap(), "DB-account-01");
        let hashed = model_id("共享账户/模型").unwrap();
        assert_eq!(hashed, model_id("共享账户/模型").unwrap());
        assert!(hashed.starts_with("DB-h-"));
        assert!(safe_name(&format!("{hashed}.md"), "md"));
        for key in ["", " account", "account\nother"] {
            assert!(model_id(key).is_err());
        }
    }
    #[test]
    fn cr207_underscore_model_keys_keep_distinct_full_consumer_identities() {
        let first = model_id("account_01").unwrap();
        let second = model_id("account_02").unwrap();
        assert_ne!(first, second);
        assert_ne!(first, model_id("account-01").unwrap());
        assert_eq!(
            first,
            format!(
                "DB-h-{}",
                store::hash("account_01").trim_start_matches("sha256:")
            )
        );
        assert_eq!(
            second,
            format!(
                "DB-h-{}",
                store::hash("account_02").trim_start_matches("sha256:")
            )
        );
        let consumer = regex::Regex::new(r"DB-[A-Za-z0-9]+(?:-[A-Za-z0-9]+)*").unwrap();
        for id in [
            first,
            second,
            model_id("account--01").unwrap(),
            model_id("-account").unwrap(),
            model_id("account-").unwrap(),
        ] {
            assert_eq!(consumer.find(&id).unwrap().as_str(), id);
            assert!(safe_name(&format!("{id}.md"), "md"));
        }
    }
    #[test]
    fn cr207_host_model_contract_upgrades_saved_v6_db_prompt_without_mutation() {
        let mut saved = node("db", 1);
        saved.config["resultAction"] = json!("write-design-documents");
        saved.config["prompt"] = json!(
            r##"最终仅输出纯JSON：{"documents":[{"name":"model.md","content":"# 数据模型"}],"notApplicable":null}"##
        );
        let original = saved.config.clone();
        let instruction = model_document_instruction(&saved).unwrap();
        for text in [
            "modelKey",
            "title",
            "featureIds",
            "实际自动登记需求树及回读回执",
            "唯一",
            "不按名称猜测",
            "content 不含 YAML front matter 或任何一级标题",
            "| 序号 | 字段名 | 中文名 | 类型 | 是否必填 | 备注 |",
            "缺表格或表头不一致视为无效",
            "[A-Za-z0-9]+(?:-[A-Za-z0-9]+)*",
            "不替换字符",
            "旧 DB JSON 示例",
        ] {
            assert!(instruction.contains(text), "{text}");
        }
        assert_eq!(saved.config, original);
        for kind in ["prd", "lld", "ui"] {
            saved.config["documentKind"] = json!(kind);
            assert!(model_document_instruction(&saved).is_none());
        }
        saved.config["documentKind"] = json!("db");
        saved.config["resultAction"] = json!("register-requirements");
        assert!(model_document_instruction(&saved).is_none());
        assert!(model_document_instruction(&node("db", 1)).is_none());
    }
    #[test]
    fn cr207_model_link_patch_preserves_manual_metadata_and_is_idempotent() {
        let original = "---\r\nid: FEAT-001\r\ntype: feature\r\nstatus: 已完成\r\ncustom: {keep: true}\r\n---\r\n# FEAT-001：账户\r\n\r\n## 业务说明\r\n手工规则。\r\n\r\n## 相关文档\r\n- [人工资料](../../LLD/manual.md)\r\n\r\n## 验证结果\r\n人工验收记录。\r\n";
        let patched =
            model_link_patch(original, "DB-account", "账户模型", "DB-account.md").unwrap();
        let insertion = "- [DB-account：账户模型](../../DB/DB-account.md)\r\n\r\n";
        assert_eq!(patched.replace(insertion, ""), original);
        assert_eq!(
            model_link_patch(&patched, "DB-account", "账户模型", "DB-account.md").unwrap(),
            patched
        );
        assert!(patched.find(insertion).unwrap() < patched.find("## 验证结果").unwrap());
        let absent = model_link_patch(
            "# Feature\n手工正文。",
            "DB-account",
            "账户",
            "DB-account.md",
        )
        .unwrap();
        assert!(absent.starts_with("# Feature\n手工正文。"));
        assert!(absent.contains("## 相关文档\n"));
        let fenced = "# Feature\n```md\n## 相关文档\n- [例子](../../DB/DB-account.md)\n```\n";
        assert_eq!(
            model_link_patch(fenced, "DB-account", "账户", "DB-account.md")
                .unwrap()
                .matches("../../DB/DB-account.md")
                .count(),
            2
        );
        assert!(model_link_patch(
            "## 相关文档\n## 相关文档\n",
            "DB-account",
            "账户",
            "DB-account.md"
        )
        .is_err());
    }
    #[cfg(windows)]
    struct Fixture {
        root: PathBuf,
    }
    #[cfg(windows)]
    impl Fixture {
        fn new() -> Self {
            let root = std::env::temp_dir().join(format!("cr207-model-{}", uuid::Uuid::new_v4()));
            for directory in ["docs/Plan/Epic", "docs/Plan/Feature", "docs/DB"] {
                std::fs::create_dir_all(root.join(directory)).unwrap();
            }
            std::fs::write(
                root.join("docs/Plan/Epic/EPIC-001-收益核算.md"),
                "---\nid: EPIC-001\ntype: epic\ntitle: 收益核算\n---\n# EPIC-001：收益核算\n",
            )
            .unwrap();
            Self { root }
        }
        fn feature(&self, id: &str) -> PathBuf {
            let path = self
                .root
                .join(format!("docs/Plan/Feature/{id}-账户能力.md"));
            std::fs::write(&path, format!("---\nid: {id}\ntype: feature\nparent: EPIC-001\ntitle: 账户能力\nstatus: 已完成\nowner: 人工维护者\ncustom: keep-me\n---\n# {id}：账户能力\n\n## 业务说明\n人工业务规则。\n\n## 相关文档\n- [人工资料](../../LLD/manual.md)\n\n## 验证结果\n已有人工作业记录。\n")).unwrap();
            path
        }
        fn execute(
            &self,
            run: &str,
            attempt: i64,
            docs: Vec<Value>,
            before: &mut dyn FnMut() -> Result<(), String>,
        ) -> Result<Value, String> {
            write_documents(
                run,
                &node("db", attempt),
                &self.root,
                &json!({"documents":docs,"notApplicable":null}).to_string(),
                before,
                Some(false),
            )
            .map(|text| serde_json::from_str(&text).unwrap())
        }
    }
    #[cfg(windows)]
    impl Drop for Fixture {
        fn drop(&mut self) {
            let _ = std::fs::remove_dir_all(&self.root);
        }
    }

    #[cfg(windows)]
    #[test]
    fn cr207_shared_model_and_multiple_models_link_real_features_once() {
        let fixture = Fixture::new();
        let first = fixture.feature("FEAT-001");
        let second = fixture.feature("FEAT-002");
        let first_original = std::fs::read_to_string(&first).unwrap();
        let docs = vec![
            model("account", &["FEAT-002", "FEAT-001"]),
            model("interest", &["FEAT-001"]),
        ];
        let receipt = fixture
            .execute("run-one", 1, docs.clone(), &mut || Ok(()))
            .unwrap();
        assert_eq!(receipt["receipt"]["atomic"], false);
        assert_eq!(receipt["receipt"]["associationsComplete"], true);
        assert_eq!(receipt["documents"][0]["path"], "docs/DB/DB-account.md");
        let first_after = std::fs::read_to_string(&first).unwrap();
        let second_after = std::fs::read_to_string(&second).unwrap();
        assert_eq!(first_after.matches("](../../DB/DB-account.md)").count(), 1);
        assert_eq!(first_after.matches("](../../DB/DB-interest.md)").count(), 1);
        assert_eq!(second_after.matches("](../../DB/DB-account.md)").count(), 1);
        assert!(!second_after.contains("DB-interest"));
        assert_eq!(
            first_after
                .replace("- [DB-account：账户模型](../../DB/DB-account.md)\n\n", "")
                .replace("- [DB-interest：账户模型](../../DB/DB-interest.md)\n\n", ""),
            first_original
        );
        let mut reordered = docs;
        reordered[0]["featureIds"] = json!(["FEAT-001", "FEAT-002"]);
        reordered[0]["name"] = json!("忽略运行文件名.md");
        let retry = fixture
            .execute("run-two", 7, reordered, &mut || {
                panic!("idempotent retry must not write")
            })
            .unwrap();
        assert_eq!(retry["documents"][0]["mode"], "reused");
        assert_eq!(std::fs::read_to_string(first).unwrap(), first_after);
        assert_eq!(std::fs::read_to_string(second).unwrap(), second_after);
        assert_eq!(
            std::fs::read_dir(fixture.root.join("docs/DB"))
                .unwrap()
                .count(),
            2
        );
        let model_text =
            std::fs::read_to_string(fixture.root.join("docs/DB/DB-account.md")).unwrap();
        assert!(model_text.contains("id: DB-account\n"));
        assert!(model_text.contains("# DB-account：账户模型\n"));
        assert!(!model_text.contains("run-one"));
    }
    #[cfg(windows)]
    #[test]
    fn cr207_underscore_models_write_distinct_files_and_feature_links() {
        let fixture = Fixture::new();
        let first = fixture.feature("FEAT-001");
        let second = fixture.feature("FEAT-002");
        let receipt = fixture
            .execute(
                "run",
                1,
                vec![
                    model("account_01", &["FEAT-001"]),
                    model("account_02", &["FEAT-002"]),
                ],
                &mut || Ok(()),
            )
            .unwrap();
        let first_id = model_id("account_01").unwrap();
        let second_id = model_id("account_02").unwrap();
        assert_ne!(
            receipt["documents"][0]["path"],
            receipt["documents"][1]["path"]
        );
        for (feature, own, other) in [
            (first, &first_id, &second_id),
            (second, &second_id, &first_id),
        ] {
            let text = std::fs::read_to_string(feature).unwrap();
            assert!(text.contains(&format!("../../DB/{own}.md")));
            assert!(!text.contains(&format!("../../DB/{other}.md")));
            assert!(fixture.root.join(format!("docs/DB/{own}.md")).is_file());
        }
        assert_eq!(
            std::fs::read_dir(fixture.root.join("docs/DB"))
                .unwrap()
                .count(),
            2
        );
    }
    #[cfg(windows)]
    #[test]
    fn cr207_missing_ambiguous_and_invalid_feature_ids_do_not_write() {
        let fixture = Fixture::new();
        fixture.feature("FEAT-001");
        for ids in [
            &["FEAT-999"][..],
            &["candidate-feature"][..],
            &["FEAT-001", "FEAT-001"][..],
            &[][..],
        ] {
            assert!(fixture
                .execute("run", 1, vec![model("account", ids)], &mut || panic!(
                    "invalid mapping must not write"
                ))
                .is_err());
        }
        std::fs::copy(
            fixture.root.join("docs/Plan/Feature/FEAT-001-账户能力.md"),
            fixture.root.join("docs/Plan/Feature/FEAT-001-重名.md"),
        )
        .unwrap();
        let error = fixture
            .execute("run", 1, vec![model("account", &["FEAT-001"])], &mut || {
                panic!("ambiguous mapping must not write")
            })
            .unwrap_err();
        assert!(error.contains("歧义"), "{error}");
        assert_eq!(
            std::fs::read_dir(fixture.root.join("docs/DB"))
                .unwrap()
                .count(),
            0
        );
    }
    #[cfg(windows)]
    #[test]
    fn cr207_same_key_changed_content_preserves_existing_model_and_feature() {
        let fixture = Fixture::new();
        let feature = fixture.feature("FEAT-001");
        fixture
            .execute("run", 1, vec![model("account", &["FEAT-001"])], &mut || {
                Ok(())
            })
            .unwrap();
        let original = std::fs::read_to_string(fixture.root.join("docs/DB/DB-account.md")).unwrap();
        let feature_original = std::fs::read_to_string(&feature).unwrap();
        let mut changed = model("account", &["FEAT-001"]);
        changed["content"] = json!("## 账户\n\n| 序号 | 字段名 | 中文名 | 类型 | 是否必填 | 备注 |\n| --- | --- | --- | --- | --- | --- |\n| 1 | balance | 余额 | DECIMAL | 是 | 当前余额 |\n");
        let error = fixture
            .execute("retry", 2, vec![changed], &mut || {
                panic!("existing conflict must not write")
            })
            .unwrap_err();
        let partial: Value = serde_json::from_str(&error).unwrap();
        assert_eq!(partial["progress"][0]["fileState"], "existing-conflict");
        assert_eq!(
            std::fs::read_to_string(fixture.root.join("docs/DB/DB-account.md")).unwrap(),
            original
        );
        assert_eq!(std::fs::read_to_string(feature).unwrap(), feature_original);
    }
    #[cfg(windows)]
    #[test]
    fn cr207_feature_cas_drift_preserves_manual_edit_and_written_db() {
        for change_at in [2, 3] {
            let fixture = Fixture::new();
            let feature = fixture.feature("FEAT-001");
            let original = std::fs::read_to_string(&feature).unwrap();
            let manual = format!("{original}\n手工并发编辑。\n");
            let mut calls = 0;
            let error = fixture
                .execute("run", 1, vec![model("account", &["FEAT-001"])], &mut || {
                    calls += 1;
                    if calls == change_at {
                        std::fs::write(&feature, &manual).unwrap();
                    }
                    Ok(())
                })
                .unwrap_err();
            let partial: Value = serde_json::from_str(&error).unwrap();
            assert!(error.contains("CAS"), "{error}");
            assert_eq!(partial["progress"][0]["fileState"], "read-back");
            assert_eq!(partial["progress"][0]["associationState"], "pending");
            assert_eq!(std::fs::read_to_string(&feature).unwrap(), manual);
            assert!(fixture.root.join("docs/DB/DB-account.md").exists());
        }
    }
    #[cfg(windows)]
    #[test]
    fn cr207_feature_cas_respects_automatic_reconcile_project_lease() {
        let fixture = Fixture::new();
        let feature = fixture.feature("FEAT-001");
        let original = std::fs::read_to_string(&feature).unwrap();
        let lease = crate::commands::sync::reverse_fields::project_write_lease(
            &fixture.root,
            "automatic-reconcile-project",
        )
        .unwrap();
        let error = fixture
            .execute("run", 1, vec![model("account", &["FEAT-001"])], &mut || {
                Ok(())
            })
            .unwrap_err();
        assert!(error.contains("Feature关联未确认"), "{error}");
        let partial: Value = serde_json::from_str(&error).unwrap();
        assert_eq!(partial["progress"][0]["associationState"], "pending");
        assert!(fixture.root.join("docs/DB/DB-account.md").exists());
        assert_eq!(std::fs::read_to_string(feature).unwrap(), original);
        drop(lease);
        let retry = fixture
            .execute(
                "retry",
                2,
                vec![model("account", &["FEAT-001"])],
                &mut || Ok(()),
            )
            .unwrap();
        assert_eq!(retry["receipt"]["associationsComplete"], true);
    }
    #[cfg(windows)]
    #[test]
    fn cr207_stop_before_db_and_during_feature_cas_reports_actual_progress() {
        for stop_at in [1, 2, 3] {
            let fixture = Fixture::new();
            let feature = fixture.feature("FEAT-001");
            let original = std::fs::read_to_string(&feature).unwrap();
            let mut calls = 0;
            let error = fixture
                .execute("run", 1, vec![model("account", &["FEAT-001"])], &mut || {
                    calls += 1;
                    if calls == stop_at {
                        Err("cancelled".into())
                    } else {
                        Ok(())
                    }
                })
                .unwrap_err();
            let partial: Value = serde_json::from_str(&error).unwrap();
            assert!(error.contains("cancelled"));
            assert_eq!(partial["receipt"]["atomic"], false);
            assert_eq!(partial["progress"][0]["associationState"], "pending");
            assert_eq!(
                fixture.root.join("docs/DB/DB-account.md").exists(),
                stop_at != 1
            );
            assert_eq!(std::fs::read_to_string(&feature).unwrap(), original);
            if stop_at != 1 {
                let retry = fixture
                    .execute(
                        "retry",
                        2,
                        vec![model("account", &["FEAT-001"])],
                        &mut || Ok(()),
                    )
                    .unwrap();
                assert_eq!(retry["documents"][0]["mode"], "reused");
                assert_eq!(retry["receipt"]["associationsComplete"], true);
            }
        }
    }
    #[cfg(windows)]
    #[test]
    fn cr207_db_drift_during_link_and_manual_related_section_conflict_are_retained() {
        let fixture = Fixture::new();
        let feature = fixture.feature("FEAT-001");
        let original = std::fs::read_to_string(&feature).unwrap();
        let mut calls = 0;
        let error = fixture
            .execute("run", 1, vec![model("account", &["FEAT-001"])], &mut || {
                calls += 1;
                if calls == 2 {
                    std::fs::write(fixture.root.join("docs/DB/DB-account.md"), "人工模型修改")
                        .unwrap();
                }
                Ok(())
            })
            .unwrap_err();
        assert!(error.contains("DB原件"));
        assert_eq!(std::fs::read_to_string(&feature).unwrap(), original);
        assert_eq!(
            std::fs::read_to_string(fixture.root.join("docs/DB/DB-account.md")).unwrap(),
            "人工模型修改"
        );
        let fixture = Fixture::new();
        let feature = fixture.feature("FEAT-001");
        let manual = format!(
            "{}\n## 相关文档\n人工重复章节。\n",
            std::fs::read_to_string(&feature).unwrap()
        );
        std::fs::write(&feature, &manual).unwrap();
        let error = fixture
            .execute("run", 1, vec![model("account", &["FEAT-001"])], &mut || {
                Ok(())
            })
            .unwrap_err();
        assert!(error.contains("章节重复"));
        assert!(fixture.root.join("docs/DB/DB-account.md").exists());
        assert_eq!(std::fs::read_to_string(feature).unwrap(), manual);
    }
}

#[cfg(test)]
mod augmentation_tests {
    use super::super::reverse_augmentation as augmentation;
    use super::*;
    struct Disk {
        root: PathBuf,
        writes: usize,
        crash: bool,
    }
    impl Disk {
        fn new() -> Self {
            let root =
                std::env::temp_dir().join(format!("augmentation-disk-{}", uuid::Uuid::new_v4()));
            std::fs::create_dir_all(root.join("docs/Plan")).unwrap();
            Self {
                root,
                writes: 0,
                crash: false,
            }
        }
        fn source(
            &self,
            id: &str,
            kind: &str,
            parent: Option<&str>,
            title: &str,
            content: &str,
        ) -> String {
            let dir = self.root.join("docs/Plan").join(match kind {
                "epic" => "Epic",
                "feature" => "Feature",
                _ => "Story",
            });
            std::fs::create_dir_all(&dir).unwrap();
            let path = dir.join(format!("{id}.md"));
            let parent = parent.map(|p| format!("parent: {p}\n")).unwrap_or_default();
            std::fs::write(&path,format!("---\nid: {id}\ntype: {kind}\ntitle: {title}\n{parent}status: 待澄清\ncustom: preserve\n---\n\n{content}")).unwrap();
            path.to_string_lossy().into_owned()
        }
        fn call(&mut self, name: &str, args: &Value) -> Result<Value, String> {
            match name {
                "get_requirements" => {
                    let sources =
                        crate::commands::projects::collect_requirement_sources(&self.root)?;
                    Ok(
                        json!({"requirements":sources.sources.into_iter().filter_map(|source|source.node).collect::<Vec<_>>()}),
                    )
                }
                "read_requirement_doc" => {
                    let sources =
                        crate::commands::projects::collect_requirement_sources(&self.root)?;
                    let source = sources
                        .sources
                        .iter()
                        .find(|source| {
                            source.node.as_ref().is_some_and(|node| {
                                Some(node.entity_id.as_str()) == args["entityId"].as_str()
                            }) || source.source_uri == args["sourceUri"].as_str().unwrap_or("")
                        })
                        .ok_or("missing source")?;
                    let doc = crate::commands::projects::read_requirement_source(
                        &self.root,
                        &source.source_uri,
                        source.document_hash.as_deref(),
                    )?;
                    Ok(
                        json!({"sourceUri":doc.source.source_uri,"content":doc.content,"documentHash":doc.document_hash}),
                    )
                }
                "write_requirement_doc" => {
                    assert!(
                        args.get("entityId").is_none(),
                        "must NEVER update an existing entity"
                    );
                    assert_eq!(args["status"], "待澄清");
                    let kind = args["kind"].as_str().unwrap();
                    let id = format!(
                        "{}-{:03}",
                        match kind {
                            "epic" => "EPIC",
                            "feature" => "FEAT",
                            _ => "STORY",
                        },
                        100 + self.writes
                    );
                    self.source(
                        &id,
                        kind,
                        args["parentEntityId"].as_str(),
                        args["title"].as_str().unwrap(),
                        args["content"].as_str().unwrap(),
                    );
                    self.writes += 1;
                    if self.crash {
                        self.crash = false;
                        Err("crash after durable create".into())
                    } else {
                        Ok(json!({"entityId":id}))
                    }
                }
                _ => panic!("unexpected tool {name}"),
            }
        }
    }
    impl Drop for Disk {
        fn drop(&mut self) {
            let _ = std::fs::remove_dir_all(&self.root);
        }
    }
    fn setup(disk: &Disk, reuse: bool) -> (Requirements, Value, Value, BTreeMap<String, Value>) {
        let raw = json!({"requirements":[{"key":"e","kind":"epic","title":"Business outcome","content":"Full outcome","evidenceIds":["ev"]},{"key":"f","kind":"feature","parentKey":"e","title":"Complete ability","content":"Full ability","evidenceIds":["ev"]},{"key":"s","kind":"story","parentKey":"f","title":"User behavior","content":"Full behavior and AC","evidenceIds":["ev"]}],"evidenceRefs":[{"id":"ev","path":"src/main.rs","startLine":1,"endLine":1}],"coverage":[]});
        let baseline = augmentation::capture_with_tree(&disk.root, json!([])).unwrap();
        let entries:Vec<_>=raw["requirements"].as_array().unwrap().iter().enumerate().map(|(i,row)|{let mut entry=json!({"key":row["key"],"action":if reuse{"reuse"}else{"create"},"coverage":if reuse{"full"}else{"absent"},"reason":"Compared complete business body and AC","evidenceIds":["ev"],"comparison":{"candidateBehavior":"full candidate behavior","existingBehavior":if reuse{"same full behavior"}else{"no matching business entity"},"missingAcceptanceCriteria":[]}});if reuse{let id=["EPIC-001","FEAT-001","STORY-001"][i];let source=baseline["sources"]["sources"].as_array().unwrap().iter().find(|source|source["node"]["entityId"]==id).unwrap();entry["existingEntityId"]=json!(id);entry["expectedDocumentHash"]=source["documentHash"].clone();}entry}).collect();
        let hash = store::hash(raw.to_string());
        let plan = json!({"kind":"augmentation_plan","schemaVersion":1,"mappingVersion":1,"baselineHash":baseline["baselineHash"],"candidateHash":hash,"hostBoundCandidateHash":hash,"entries":entries});
        let entries = augmentation::validate_plan(&raw, &plan, &baseline).unwrap();
        (
            parse_requirements(&raw.to_string()).unwrap(),
            plan,
            baseline,
            entries,
        )
    }
    #[test]
    fn augmentation_only_creates_preserves_originals_and_reconciles_cross_run_duplicates() {
        let mut disk = Disk::new();
        let original = disk.source(
            "EPIC-001",
            "epic",
            None,
            "Unrelated human outcome",
            "Human authored body\n",
        );
        let bytes = std::fs::read(&original).unwrap();
        let (batch, plan, baseline, entries) = setup(&disk, false);
        let root = disk.root.clone();
        let result = register_augmentation(
            "run-1",
            &root,
            &batch,
            &plan,
            &baseline,
            &entries,
            &mut |n, a| disk.call(n, a),
            &mut || Ok(()),
        )
        .unwrap();
        assert_eq!(disk.writes, 3);
        assert_eq!(
            serde_json::from_str::<Value>(&result).unwrap()["augmentation"]["created"],
            3
        );
        assert_eq!(std::fs::read(&original).unwrap(), bytes);
        register_augmentation(
            "run-1",
            &root,
            &batch,
            &plan,
            &baseline,
            &entries,
            &mut |n, a| disk.call(n, a),
            &mut || Ok(()),
        )
        .unwrap();
        assert_eq!(disk.writes, 3);
        let (batch, plan, baseline, entries) = setup(&disk, false);
        assert!(register_augmentation(
            "run-2",
            &root,
            &batch,
            &plan,
            &baseline,
            &entries,
            &mut |n, a| disk.call(n, a),
            &mut || Ok(())
        )
        .unwrap_err()
        .contains("augmentation_duplicate"));
        assert_eq!(disk.writes, 3);
    }
    #[test]
    fn augmentation_cross_plan_original_baseline_currently_blocks_own_new_story() {
        let mut disk = Disk::new();
        let (mut batch, plan, baseline, entries) = setup(&disk, false);
        let root = disk.root.clone();
        register_augmentation(
            "run-rounds",
            &root,
            &batch,
            &plan,
            &baseline,
            &entries,
            &mut |n, a| disk.call(n, a),
            &mut || Ok(()),
        )
        .unwrap();
        let mut next = plan.clone();
        next["candidateHash"] = json!(store::hash("round2 candidate with an added Story"));
        next["hostBoundCandidateHash"] = next["candidateHash"].clone();
        let mut added = batch.requirements[2].clone();
        added.key = "s2".into();
        added.title = "Another user behavior".into();
        added.content = "Another full behavior and AC".into();
        batch.requirements.push(added);
        let mut entry = next["entries"][2].clone();
        entry["key"] = json!("s2");
        next["entries"].as_array_mut().unwrap().push(entry);
        let entries: BTreeMap<_, _> = next["entries"]
            .as_array()
            .unwrap()
            .iter()
            .map(|entry| (entry["key"].as_str().unwrap().to_owned(), entry.clone()))
            .collect();
        assert_ne!(store::hash(plan.to_string()), store::hash(next.to_string()));
        let error = register_augmentation(
            "run-rounds",
            &root,
            &batch,
            &next,
            &baseline,
            &entries,
            &mut |n, a| disk.call(n, a),
            &mut || Ok(()),
        )
        .unwrap_err();
        println!("stale cross-plan create mapping blocked: {error}");
        assert!(error.contains("augmentation_duplicate"));
        assert_eq!(disk.writes, 3);
        // A new plan must read the trusted effective baseline and reuse the already
        // created entities, then may create just the genuinely missing Story.
        let effective = augmentation::capture_with_tree(&root, json!([])).unwrap();
        next["originalBaselineHash"] = baseline["baselineHash"].clone();
        next["baselineHash"] = effective["baselineHash"].clone();
        for (index, key) in [(0, "e"), (1, "f"), (2, "s")] {
            let source = effective["sources"]["sources"]
                .as_array()
                .unwrap()
                .iter()
                .find(|source| source["node"]["title"] == batch.requirements[index].title)
                .unwrap();
            next["entries"][index]["key"] = json!(key);
            next["entries"][index]["action"] = json!("reuse");
            next["entries"][index]["coverage"] = json!("full");
            next["entries"][index]["existingEntityId"] = source["node"]["entityId"].clone();
            next["entries"][index]["expectedDocumentHash"] = source["documentHash"].clone();
        }
        let raw=serde_json::to_value(json!({"requirements":batch.requirements.iter().map(|row|json!({"key":row.key,"kind":row.kind,"parentKey":row.parent_key,"evidenceIds":row.evidence_ids})).collect::<Vec<_>>()})).unwrap();
        let entries = augmentation::validate_plan(&raw, &next, &effective).unwrap();
        let preserved: Vec<_> = effective["documents"]
            .as_array()
            .unwrap()
            .iter()
            .map(|doc| {
                (
                    doc["relativeUri"].as_str().unwrap().to_owned(),
                    doc["documentHash"].clone(),
                )
            })
            .collect();
        register_augmentation(
            "run-rounds",
            &root,
            &batch,
            &next,
            &baseline,
            &entries,
            &mut |n, a| disk.call(n, a),
            &mut || Ok(()),
        )
        .unwrap();
        assert_eq!(disk.writes, 4);
        let allowed = augmentation::run_created(&root, "run-rounds", &baseline).unwrap();
        assert_eq!(allowed.len(), 4);
        augmentation::verify_current(&root, &baseline, &allowed).unwrap();
        for (path, hash) in preserved {
            assert_eq!(
                crate::commands::projects::document_hash(
                    &std::fs::read_to_string(root.join(path)).unwrap()
                ),
                hash.as_str().unwrap()
            );
        }
        let third = next.clone();
        register_augmentation(
            "run-rounds",
            &root,
            &batch,
            &third,
            &baseline,
            &entries,
            &mut |n, a| disk.call(n, a),
            &mut || Ok(()),
        )
        .unwrap();
        assert_eq!(disk.writes, 4);
        let mut changed = batch.requirements[0].clone();
        changed
            .content
            .push_str("\nrequirements_candidate:v1@changed-global-hash#/validation/gaps\n");
        assert_ne!(
            store::hash(
                json!([
                    changed.kind,
                    Option::<String>::None,
                    changed.title,
                    content_body(&changed.content)
                ])
                .to_string()
            ),
            store::hash(
                json!([
                    batch.requirements[0].kind,
                    Option::<String>::None,
                    batch.requirements[0].title,
                    content_body(&batch.requirements[0].content)
                ])
                .to_string()
            )
        );
    }
    #[test]
    fn augmentation_crash_after_create_reconciles_without_duplicate_or_update() {
        let mut disk = Disk::new();
        let (batch, plan, baseline, entries) = setup(&disk, false);
        let root = disk.root.clone();
        disk.crash = true;
        assert!(register_augmentation(
            "run",
            &root,
            &batch,
            &plan,
            &baseline,
            &entries,
            &mut |n, a| disk.call(n, a),
            &mut || Ok(())
        )
        .unwrap_err()
        .contains("write-requested"));
        assert_eq!(disk.writes, 1);
        register_augmentation(
            "run",
            &root,
            &batch,
            &plan,
            &baseline,
            &entries,
            &mut |n, a| disk.call(n, a),
            &mut || Ok(()),
        )
        .unwrap();
        assert_eq!(disk.writes, 3);
    }
    #[test]
    fn augmentation_all_existing_and_ac_suggestion_never_write_originals() {
        let mut disk = Disk::new();
        disk.source(
            "EPIC-001",
            "epic",
            None,
            "Business outcome",
            "Human outcome\n",
        );
        disk.source(
            "FEAT-001",
            "feature",
            Some("EPIC-001"),
            "Complete ability",
            "Human feature\n",
        );
        disk.source(
            "STORY-001",
            "story",
            Some("FEAT-001"),
            "User behavior",
            "Human story with partial AC\n",
        );
        let (batch, mut plan, baseline, mut entries) = setup(&disk, true);
        let root = disk.root.clone();
        let all_reuse = register_augmentation(
            "run-zero",
            &root,
            &batch,
            &plan,
            &baseline,
            &entries,
            &mut |n, a| disk.call(n, a),
            &mut || Ok(()),
        )
        .unwrap();
        assert_eq!(disk.writes, 0);
        let all_reuse: Value = serde_json::from_str(&all_reuse).unwrap();
        assert_eq!(all_reuse["receipt"]["count"], 3);
        assert_eq!(all_reuse["receipt"]["visible"], true);
        assert_eq!(all_reuse["receipt"]["allCandidatesVisible"], true);
        plan["entries"][2]["action"] = json!("needs_review");
        plan["entries"][2]["coverage"] = json!("partial");
        plan["entries"][2]["reviewKind"] = json!("ac_gap");
        plan["entries"][2]["comparison"]["missingAcceptanceCriteria"] =
            json!(["missing failure recovery"]);
        entries.insert("s".into(), plan["entries"][2].clone());
        let output = register_augmentation(
            "run-ac",
            &root,
            &batch,
            &plan,
            &baseline,
            &entries,
            &mut |n, a| disk.call(n, a),
            &mut || Ok(()),
        )
        .unwrap();
        assert_eq!(disk.writes, 0);
        assert_eq!(
            serde_json::from_str::<Value>(&output).unwrap()["augmentation"]["needsReview"],
            1
        );
        let mixed: Value = serde_json::from_str(&output).unwrap();
        assert_eq!(mixed["receipt"]["count"], 2);
        assert_eq!(mixed["receipt"]["suggestionCount"], 1);
        assert_eq!(mixed["receipt"]["allCandidatesVisible"], false);
        for entry in plan["entries"].as_array_mut().unwrap() {
            entry["action"] = json!("needs_review");
            entry["coverage"] = json!("unknown");
            entry["reviewKind"] = json!("ambiguous");
            entry.as_object_mut().unwrap().remove("existingEntityId");
            entry
                .as_object_mut()
                .unwrap()
                .remove("expectedDocumentHash");
        }
        let pending: BTreeMap<_, _> = plan["entries"]
            .as_array()
            .unwrap()
            .iter()
            .map(|entry| (entry["key"].as_str().unwrap().to_owned(), entry.clone()))
            .collect();
        let out = register_augmentation(
            "run-pending",
            &root,
            &batch,
            &plan,
            &baseline,
            &pending,
            &mut |n, a| disk.call(n, a),
            &mut || Ok(()),
        )
        .unwrap();
        let out: Value = serde_json::from_str(&out).unwrap();
        assert_eq!(out["receipt"]["visible"], false);
        assert_eq!(out["receipt"]["count"], 0);
        assert_eq!(out["receipt"]["suggestionCount"], 3);
        assert_eq!(out["receipt"]["processed"], true);
        assert_eq!(disk.writes, 0);
        augmentation::verify_current(&root, &baseline, &BTreeMap::new()).unwrap();
    }
    #[test]
    fn augmentation_missing_story_reuses_epic_feature_without_editing_them() {
        let mut disk = Disk::new();
        let epic = disk.source("EPIC-001", "epic", None, "Business outcome", "Human epic\n");
        let feature = disk.source(
            "FEAT-001",
            "feature",
            Some("EPIC-001"),
            "Complete ability",
            "Human feature\n",
        );
        let originals = [
            std::fs::read(&epic).unwrap(),
            std::fs::read(&feature).unwrap(),
        ];
        let (batch, mut plan, baseline, _) = setup(&disk, false);
        for (i, id) in [(0, "EPIC-001"), (1, "FEAT-001")] {
            let source = baseline["sources"]["sources"]
                .as_array()
                .unwrap()
                .iter()
                .find(|source| source["node"]["entityId"] == id)
                .unwrap();
            plan["entries"][i]["action"] = json!("reuse");
            plan["entries"][i]["coverage"] = json!("full");
            plan["entries"][i]["existingEntityId"] = json!(id);
            plan["entries"][i]["expectedDocumentHash"] = source["documentHash"].clone();
        }
        let entries: BTreeMap<_, _> = plan["entries"]
            .as_array()
            .unwrap()
            .iter()
            .map(|entry| (entry["key"].as_str().unwrap().to_owned(), entry.clone()))
            .collect();
        let root = disk.root.clone();
        let out = register_augmentation(
            "run-missing",
            &root,
            &batch,
            &plan,
            &baseline,
            &entries,
            &mut |n, a| disk.call(n, a),
            &mut || Ok(()),
        )
        .unwrap();
        let out: Value = serde_json::from_str(&out).unwrap();
        assert_eq!(disk.writes, 1);
        assert_eq!(out["augmentation"]["created"], 1);
        assert_eq!(out["augmentation"]["reused"], 2);
        assert_eq!(std::fs::read(&epic).unwrap(), originals[0]);
        assert_eq!(std::fs::read(&feature).unwrap(), originals[1]);
    }
    #[test]
    fn augmentation_cancellation_and_external_drift_stop_new_writes() {
        let mut disk = Disk::new();
        let (batch, plan, baseline, entries) = setup(&disk, false);
        let root = disk.root.clone();
        assert!(register_augmentation(
            "run-cancel",
            &root,
            &batch,
            &plan,
            &baseline,
            &entries,
            &mut |n, a| disk.call(n, a),
            &mut || Err("cancelled".into())
        )
        .is_err());
        assert_eq!(disk.writes, 0);
        disk.source(
            "EPIC-999",
            "epic",
            None,
            "External concurrent edit",
            "Manual\n",
        );
        assert!(register_augmentation(
            "run-drift",
            &root,
            &batch,
            &plan,
            &baseline,
            &entries,
            &mut |n, a| disk.call(n, a),
            &mut || Ok(())
        )
        .unwrap_err()
        .contains("augmentation_baseline_changed"));
        assert_eq!(disk.writes, 0);
    }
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
    #[test]
    fn v6_ui_not_applicable_is_rejected_when_frontend_exists() {
        let node: NodeRun=serde_json::from_value(json!({"id":"nr","nodeId":"ui","title":"UI资料","type":"execute","status":"running","attempt":1,"reason":null,"failureClass":null,"startedAt":null,"endedAt":null,"executionTaskId":null,"executionAttemptId":null,"output":null,"input":null,"consumed":{},"usage":{},"config":{"documentKind":"ui"},"artifact":null,"review":null})).unwrap();
        let output = json!({"documents":[],"notApplicable":"项目没有前端界面"}).to_string();
        let error = write_documents(
            "run",
            &node,
            Path::new("."),
            &output,
            &mut || Ok(()),
            Some(true),
        )
        .unwrap_err();
        assert!(error.contains("项目存在前端"), "{error}");
        let ok = write_documents(
            "run",
            &node,
            Path::new("."),
            &output,
            &mut || Ok(()),
            Some(false),
        )
        .unwrap();
        assert!(ok.contains("notApplicable"));
        assert!(
            write_documents("run", &node, Path::new("."), &output, &mut || Ok(()), None).is_ok()
        );
    }
    #[cfg(windows)]
    #[test]
    fn create_only_documents_retry_and_conflict() {
        let root = std::env::temp_dir().join(format!("reverse-template-{}", uuid::Uuid::new_v4()));
        std::fs::create_dir(&root).unwrap();
        let node: NodeRun=serde_json::from_value(json!({"id":"nr","nodeId":"node","title":"docs","type":"execute","status":"running","attempt":1,"reason":null,"failureClass":null,"startedAt":null,"endedAt":null,"executionTaskId":null,"executionAttemptId":null,"output":null,"input":null,"consumed":{},"usage":{},"config":{"documentKind":"prd"},"artifact":null,"review":null})).unwrap();
        let output = json!({"documents":[{"name":"draft.md","content":"Full design"}]}).to_string();
        let first = write_documents("run", &node, &root, &output, &mut || Ok(()), None).unwrap();
        assert!(first.contains("docs/PRD/reverse-run-node-1-draft.md"));
        write_documents(
            "run",
            &node,
            &root,
            &output,
            &mut || panic!("retry writes"),
            None,
        )
        .unwrap();
        assert!(write_documents(
            "run",
            &node,
            &root,
            &output.replace("Full design", "Different"),
            &mut || panic!("conflict writes"),
            None
        )
        .is_err());
        assert_eq!(
            std::fs::read_to_string(root.join("docs/PRD/reverse-run-node-1-draft.md")).unwrap(),
            "Full design"
        );
        std::fs::remove_dir_all(root).unwrap();
    }
}
