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

const MODEL_DOCUMENT_INSTRUCTION: &str = r#"宿主 reverse@6 DB 权威输出合同：本说明取代已保存节点提示词中的旧 DB JSON 示例，不修改已保存流程定义。设计模型不再写入项目 docs/DB 文件，而是存入应用数据库：一个模型就是一张数据表，每个模型必须是独立的一条记录并挂在对应 Feature 下。最终仅输出纯 JSON：{"documents":[{"modelKey":"稳定模型键","tableName":"物理表名","chineseName":"中文名","description":"用途说明（可省略）","content":"字段表格","featureIds":["FEAT-实际登记编号"]}],"notApplicable":null}。每项仅允许 modelKey/tableName/chineseName/description/content/featureIds；modelKey、tableName、chineseName、content、featureIds 必填。tableName 必须是合法表名（字母或下划线开头，仅字母、数字、下划线，可带一级 schema.表名），同项目唯一，一表只能对应一个模型；多张表必须拆成多个文档，每个文档只描述一张表。chineseName 是不超过80字的简短中文名；模型展示名为「中文名（表名）」。modelKey 是稳定业务模型身份，不使用 run/node/attempt；不超过80字符且完整匹配 [A-Za-z0-9]+(?:-[A-Za-z0-9]+)* 的键直接用于 DB 编号，其余键由宿主基于原键计算 SHA-256，不替换字符或压缩键。content 只描述当前这一张表的持久化字段：必须且只能包含一个 Markdown 表格，表头固定为 | 序号 | 字段名 | 中文名 | 类型 | 是否必填 | 备注 |（六列，顺序不变），序号为正整数且不重复，字段名唯一且为合法标识符，类型非空，是否必填只能填「是」或「否」；缺表格、表头不一致、多个表格、重名列或非法必填值均视为无效；content 不含 YAML front matter 或一级标题（#），可含简短说明段落或二级标题。featureIds 必须非空、不重复，逐字引用实际自动登记需求树及回读回执中已存在且唯一的真实 Feature ID，不能使用候选 key/ID、不按名称猜测映射；一个模型可关联多个 Feature，一个 Feature 可关联多个模型，不复制模型记录，关联保存在数据库的 design_model_feature 中，不再改写 Feature 文档。无法映射须明确报告阻断，不伪造 Feature、不用不适用掩盖缺映射；仅确认无持久数据设计时允许 documents=[] 且 notApplicable 为非空具体依据。宿主在一个数据库事务内写入模型、字段与关联并回读校验：同键同内容复用并补齐关联，同键异内容、同表名被其他模型占用、歧义或校验失败整体回滚，不覆盖数据库中的已有模型。不直接写需求或 DB 文件，不生成测试资料。"#;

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
            let mut envelope: Value = super::model_output_json::parse_model_json::<Value>(output)
                .map_err(|e| format!("reverse_result_invalid: {e}"))?;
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
            if node.config["documentKind"] == "db" {
                write_design_models(pid, run_id, node, root, output, before_write)
            } else {
                write_documents(run_id, node, root, output, before_write, v6_frontend)
            }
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
    let batch: Requirements = super::model_output_json::parse_model_json(output)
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
fn write_design_models(
    pid: &str,
    run: &str,
    node: &NodeRun,
    root: &Path,
    output: &str,
    before: &mut dyn FnMut() -> Result<(), String>,
) -> Result<String, String> {
    use crate::commands::design_model::{prepare_models, store_models, PreparedModels};
    let prepared = prepare_models(output, root, run, &node.node_id, node.attempt)?;
    let models = match prepared {
        PreparedModels::NotApplicable(reason) => {
            return Ok(json!({"resultAction":"write-design-documents","documentKind":"db","documents":[],"notApplicable":reason,"storage":"sqlite"}).to_string());
        }
        PreparedModels::Ready(models) => models,
    };
    // CR-216：模型、字段与 Feature 关联在同一 SQLite 事务写入；授权/运行状态检查在事务前完成。
    before()?;
    let receipt = with_conn(|conn| store_models(conn, pid, run, &models))?;
    Ok(receipt.to_string())
}
fn write_documents(
    run: &str,
    node: &NodeRun,
    root: &Path,
    output: &str,
    before: &mut dyn FnMut() -> Result<(), String>,
    v6_frontend: Option<bool>,
) -> Result<String, String> {
    let batch: Documents = super::model_output_json::parse_model_json(output)
        .map_err(|e| format!("reverse_document_invalid：文档JSON：{e}"))?;
    let kind = node.config["documentKind"]
        .as_str()
        .ok_or("reverse_document_invalid：缺documentKind")?;
    let directory = match kind {
        "prd" => "PRD",
        "lld" => "LLD",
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
        if kind == "ui"
            && batch
                .not_applicable
                .as_deref()
                .is_some_and(|s| !s.trim().is_empty())
        {
            return Ok(json!({"resultAction":"write-design-documents","documentKind":kind,"documents":[],"notApplicable":batch.not_applicable}).to_string());
        }
        return Err("reverse_document_invalid：文档不能为空；仅UI允许说明不适用".into());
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
mod cr216_model_contract_tests {
    use super::*;

    #[test]
    fn cr216_db_contract_requires_one_table_per_model_and_no_file_metadata() {
        let instruction = model_document_instruction(
            &serde_json::from_value(json!({"id":"n","nodeId":"db","title":"DB资料","type":"exec","status":"running","attempt":1,"consumed":[],"usage":{},"config":{"resultAction":"write-design-documents","documentKind":"db"}})).unwrap(),
        )
        .unwrap();
        for text in [
            "一个模型就是一张数据表",
            "tableName",
            "chineseName",
            "必须且只能包含一个 Markdown 表格",
            "| 序号 | 字段名 | 中文名 | 类型 | 是否必填 | 备注 |",
            "是否必填只能填「是」或「否」",
            "不再写入项目 docs/DB 文件",
            "design_model_feature",
            "不再改写 Feature 文档",
            "同键异内容",
        ] {
            assert!(instruction.contains(text), "{text}");
        }
        assert!(!instruction.contains("model_link_patch"));
    }

    #[test]
    fn cr216_db_kind_is_never_written_as_a_file_document() {
        // DB 类型统一走 design_model 的数据库路径；旧文档格式缺少模型元数据时在校验阶段拒绝。
        let root = std::env::temp_dir();
        let node: NodeRun = serde_json::from_value(json!({"id":"nr","nodeId":"db","title":"资料","type":"execute","status":"running","attempt":1,"reason":null,"failureClass":null,"startedAt":null,"endedAt":null,"executionTaskId":null,"executionAttemptId":null,"output":null,"input":null,"consumed":{},"usage":{},"config":{"documentKind":"db"},"artifact":null,"review":null})).unwrap();
        let legacy = json!({"documents":[{"name":"model.md","content":"Legacy"}]}).to_string();
        let error = write_design_models("p", "run", &node, &root, &legacy, &mut || {
            panic!("legacy model doc must not write")
        })
        .unwrap_err();
        assert!(error.contains("unknown field `name`"), "{error}");
        let missing = json!({"documents":[{"modelKey":"account"}]}).to_string();
        let error = write_design_models("p", "run", &node, &root, &missing, &mut || {
            panic!("missing fields must not write")
        })
        .unwrap_err();
        assert!(error.contains("missing field"), "{error}");
    }

    #[test]
    fn cr216_not_applicable_db_models_skip_database_and_files() {
        let root = std::env::temp_dir();
        let node: NodeRun = serde_json::from_value(json!({"id":"nr","nodeId":"db","title":"资料","type":"execute","status":"running","attempt":1,"reason":null,"failureClass":null,"startedAt":null,"endedAt":null,"executionTaskId":null,"executionAttemptId":null,"output":null,"input":null,"consumed":{},"usage":{},"config":{"documentKind":"db"},"artifact":null,"review":null})).unwrap();
        let output = json!({"documents":[],"notApplicable":"无持久数据设计"}).to_string();
        let receipt = write_design_models("p", "run", &node, &root, &output, &mut || {
            panic!("not applicable writes nothing")
        })
        .unwrap();
        let value: Value = serde_json::from_str(&receipt).unwrap();
        assert_eq!(value["documentKind"], "db");
        assert_eq!(value["storage"], "sqlite");
        assert_eq!(value["notApplicable"], "无持久数据设计");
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
