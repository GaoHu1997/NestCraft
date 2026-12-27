use serde::{Deserialize, Serialize};
use serde_json::{json, Value};
use sha2::{Digest, Sha256};
use std::{
    collections::{BTreeMap, BTreeSet},
    io::{Read, Seek, SeekFrom, Write},
    path::{Path, PathBuf},
};

const LEDGER_PATH: &str = ".nestcraft/reverse-reconcile/ledger-v1.jsonl";
const LEDGER_LIMIT: u64 = 8 * 1024 * 1024;

#[derive(Clone, Debug, Deserialize, Serialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct RequirementFields {
    pub title: String,
    pub content: String,
    #[serde(default)]
    pub acceptance_criteria: Vec<String>,
    #[serde(default)]
    pub acceptance_criteria_ids: Vec<String>,
}

#[derive(Clone, Debug, Deserialize, Serialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct CandidateRequirement {
    pub key: String,
    pub kind: String,
    pub parent_key: Option<String>,
    pub fields: RequirementFields,
    #[serde(default)]
    pub evidence_ids: Vec<String>,
}

#[derive(Clone, Debug, Deserialize, Serialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct LocalRequirement {
    pub entity_id: String,
    pub kind: String,
    pub parent_id: Option<String>,
    pub source_uri: String,
    pub document_hash: String,
    pub fields: RequirementFields,
}

#[derive(Clone, Debug, Deserialize, Serialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct ConfirmedRequirement {
    pub mapping_id: String,
    pub candidate_anchor: String,
    pub kind: String,
    pub entity_id: Option<String>,
    pub parent_entity_id: Option<String>,
    pub code_fields: RequirementFields,
    pub local_fields: RequirementFields,
    #[serde(default = "all_requirement_field_paths")]
    pub confirmed_paths: BTreeSet<String>,
    #[serde(default, skip_serializing_if = "BTreeMap::is_empty")]
    pub criterion_mappings: BTreeMap<String, Option<String>>,
}

pub(crate) fn all_requirement_field_paths() -> BTreeSet<String> {
    ["title", "content", "acceptanceCriteria"]
        .into_iter()
        .map(str::to_owned)
        .collect()
}

pub(crate) fn valid_requirement_path(path: &str) -> bool {
    all_requirement_field_paths().contains(path)
        || path
            .strip_prefix("acceptanceCriteria:")
            .and_then(|id| id.strip_prefix("local:").or(Some(id)))
            .is_some_and(valid_criterion_id)
}

fn valid_criterion_id(id: &str) -> bool {
    !id.trim().is_empty()
        && id
            .chars()
            .all(|character| character.is_ascii_alphanumeric() || matches!(character, '-' | '_'))
}

#[derive(Clone, Debug, Deserialize, Serialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct FieldComparison {
    pub path: String,
    pub baseline_code: Option<Value>,
    pub baseline_local: Option<Value>,
    pub local: Value,
    pub code: Value,
    pub state: String,
    pub difference_hash: String,
    pub decision: Option<String>,
}

#[derive(Clone, Debug, Deserialize, Serialize, PartialEq)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct RequirementComparison {
    pub candidate_key: String,
    pub candidate_anchor: String,
    pub mapping_id: Option<String>,
    pub identity_id: String,
    pub kind: String,
    pub parent_key: Option<String>,
    pub parent_entity_id: Option<String>,
    pub local_entity_id: Option<String>,
    pub local_source_uri: Option<String>,
    pub local_document_hash: Option<String>,
    pub match_state: String,
    pub match_reason: String,
    pub match_score: f64,
    pub candidate_difference_hash: String,
    pub candidate_decision: Option<String>,
    pub fields: Vec<FieldComparison>,
    pub evidence_ids: Vec<String>,
}

impl RequirementComparison {
    pub(crate) fn allows_decision(&self, decision: &ReconcileDecision) -> bool {
        if decision.path != "$candidate" {
            return self.match_state == MatchState::Exact.value();
        }
        self.match_state == MatchState::New.value()
            || (self.match_state != MatchState::Exact.value()
                && matches!(decision.choice.as_str(), "defer" | "reject_candidate"))
    }
}

#[derive(Clone, Debug, Deserialize, Serialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct ReconcileDecision {
    pub identity_id: String,
    pub path: String,
    pub difference_hash: String,
    pub choice: String,
    pub selected_value: Option<Value>,
    pub actor: String,
    pub decided_at: i64,
}

#[derive(Clone, Debug, Deserialize, Serialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
struct LedgerEvent {
    kind: String,
    schema_version: u64,
    root_uri: String,
    event_type: String,
    mapping: Option<ConfirmedRequirement>,
    decision: Option<ReconcileDecision>,
    event_hash: String,
}

#[derive(Clone, Debug, PartialEq, Eq)]
pub struct LedgerSnapshot {
    pub hash: String,
    pub mappings: Vec<ConfirmedRequirement>,
    pub decisions: Vec<ReconcileDecision>,
}

fn string_field<'a>(value: &'a Value, field: &str) -> Result<&'a str, String> {
    value
        .get(field)
        .and_then(Value::as_str)
        .map(str::trim)
        .filter(|text| !text.is_empty())
        .ok_or_else(|| format!("reverse_reconcile_candidate_invalid:{field}"))
}

fn id_list(value: &Value, field: &str) -> Result<Vec<String>, String> {
    let values = value
        .get(field)
        .and_then(Value::as_array)
        .ok_or_else(|| format!("reverse_reconcile_candidate_invalid:{field}"))?;
    let mut result = Vec::with_capacity(values.len());
    for value in values {
        let id = value
            .as_str()
            .map(str::trim)
            .filter(|id| !id.is_empty())
            .ok_or_else(|| format!("reverse_reconcile_candidate_invalid:{field}"))?;
        result.push(id.to_owned());
    }
    if result.iter().collect::<BTreeSet<_>>().len() != result.len() {
        return Err(format!(
            "reverse_reconcile_candidate_invalid:{field}_duplicate"
        ));
    }
    Ok(result)
}

fn evidence_catalog(candidate: &Value) -> Result<BTreeSet<String>, String> {
    let rows = candidate
        .get("evidenceRefs")
        .and_then(Value::as_array)
        .ok_or("reverse_reconcile_candidate_invalid:evidenceRefs")?;
    let mut ids = BTreeSet::new();
    for row in rows {
        let id = string_field(row, "id")?.to_owned();
        let path = string_field(row, "path")?;
        let start = row["startLine"]
            .as_u64()
            .ok_or("reverse_reconcile_candidate_invalid:evidence_start")?;
        let end = row["endLine"]
            .as_u64()
            .ok_or("reverse_reconcile_candidate_invalid:evidence_end")?;
        if path.starts_with('/')
            || path.contains('\\')
            || path
                .split('/')
                .any(|part| part.is_empty() || part == "." || part == "..")
            || start == 0
            || end < start
            || !ids.insert(id)
        {
            return Err("reverse_reconcile_candidate_invalid:evidence_ref".into());
        }
    }
    Ok(ids)
}

fn validated_evidence_ids(
    value: &Value,
    field: &str,
    catalog: &BTreeSet<String>,
) -> Result<Vec<String>, String> {
    let ids = id_list(value, field)?;
    if ids.is_empty() || ids.iter().any(|id| !catalog.contains(id)) {
        return Err(format!(
            "reverse_reconcile_candidate_invalid:{field}_unresolved"
        ));
    }
    Ok(ids)
}

fn projection_field_label(field: &str) -> &'static str {
    match field {
        "actor" => "目标角色",
        "outcome" => "业务成果",
        "scope" => "范围边界",
        "value" => "业务价值",
        "capabilityIds" => "关联能力",
        "goal" => "核心目标",
        "behavior" => "行为说明",
        "rules" => "业务规则",
        "states" => "状态流转",
        "errors" => "异常处理",
        "recovery" => "恢复策略",
        "sideEffects" => "副作用",
        "unknowns" => "待确认项",
        "claimType" => "证据类型",
        "confidence" => "置信度",
        _ => "补充说明",
    }
}

fn clean_inline_projection(text: &str) -> String {
    text.lines()
        .map(str::trim)
        .filter(|line| !line.is_empty())
        .collect::<Vec<_>>()
        .join("；")
}

fn content_projection(value: &Value, fields: &[&str]) -> String {
    let mut lines = Vec::with_capacity(fields.len());
    for &field in fields {
        let Some(item) = value.get(field) else {
            continue;
        };
        let body = match item {
            Value::Null => continue,
            Value::String(text) => clean_inline_projection(text),
            Value::Array(values) => {
                if values.is_empty() {
                    continue;
                }
                values
                    .iter()
                    .filter_map(|entry| match entry {
                        Value::String(s) => {
                            let clean = clean_inline_projection(s);
                            (!clean.is_empty()).then_some(clean)
                        }
                        Value::Null => None,
                        other => Some(clean_inline_projection(&other.to_string())),
                    })
                    .collect::<Vec<_>>()
                    .join("；")
            }
            other => clean_inline_projection(&other.to_string()),
        };
        if !body.is_empty() {
            lines.push(format!(
                "- {} ({field})：{body}",
                projection_field_label(field)
            ));
        }
    }
    lines.join("\n")
}

fn standard_text(text: &str) -> String {
    let text = text.trim().replace("\r\n", "\n").replace('\r', "\n");
    let mut lines = text.split('\n');
    let first = lines.next().unwrap_or("");
    let mut out = if first.starts_with('#') {
        format!("\\{first}")
    } else {
        first.to_owned()
    };
    for line in lines {
        out.push_str("\n    ");
        out.push_str(line);
    }
    out
}

fn standard_section(out: &mut String, heading: &str, value: &Value, fallback: &str) {
    out.push_str(&format!("### {heading}\n\n"));
    match value {
        Value::String(text) if !text.trim().is_empty() => {
            if text.trim_start().starts_with("```") || text.trim_start().starts_with("~~~") {
                out.push_str("- ");
            }
            out.push_str(&standard_text(text));
            out.push('\n');
        }
        Value::Array(items) if !items.is_empty() => {
            for item in items {
                if let Some(text) = item.as_str().filter(|text| !text.trim().is_empty()) {
                    out.push_str(&format!("- {}\n", standard_text(text)));
                }
            }
        }
        _ => out.push_str(&format!("待核验：{fallback}。\n")),
    }
    out.push('\n');
}

fn standard_projection(value: &Value, kind: &str) -> String {
    let mut out = String::new();
    match kind {
        "epic" => {
            standard_section(&mut out, "业务目标", &value["outcome"], "业务目标未提供");
            standard_section(
                &mut out,
                "目标用户与价值",
                &value["actor"],
                "目标角色未提供",
            );
            standard_section(
                &mut out,
                "范围与边界",
                &value["scope"],
                "包含与不包含范围未取证",
            );
            out.push_str("### 成功标准\n\n所属特性的用户故事验收标准满足后评估业务成果；实际验证未执行。\n\n");
        }
        "feature" => {
            standard_section(&mut out, "能力目标", &value["title"], "能力目标未提供");
            standard_section(&mut out, "用户价值", &value["value"], "用户价值未提供");
            standard_section(
                &mut out,
                "范围与边界",
                &value["scope"],
                "包含与不包含范围未取证",
            );
            standard_section(
                &mut out,
                "业务规则",
                &value["rules"],
                "业务规则未取证，请核对所属故事的逻辑设计",
            );
            standard_section(
                &mut out,
                "依赖与约束",
                &value["dependencies"],
                "依赖和约束未取证",
            );
        }
        "story" => {
            let actor = value["actor"].as_str().unwrap_or("待核验角色");
            let goal = value["goal"].as_str().unwrap_or("待核验目标");
            let benefit = value["value"].as_str().unwrap_or("待核验价值");
            standard_section(
                &mut out,
                "用户故事",
                &json!(format!("作为{actor}，我希望{goal}，以便{benefit}。")),
                "用户价值未提供",
            );
            standard_section(
                &mut out,
                "范围与边界",
                &value["scope"],
                "本故事包含与不包含范围未取证",
            );
            out.push_str("### 逻辑设计\n\n");
            for (field, label) in [
                ("inputs", "输入"),
                ("outputs", "输出"),
                ("calculations", "计算与规则"),
                ("steps", "处理流程"),
                ("branches", "分支与异常"),
                ("precision", "精度与边界"),
            ] {
                out.push_str(&format!("#### {label}\n\n"));
                if let Some(items) = value["logicalDesign"][field]
                    .as_array()
                    .filter(|items| !items.is_empty())
                {
                    for (index, item) in items.iter().enumerate() {
                        if let Some(text) = item.as_str() {
                            if field == "steps" {
                                out.push_str(&format!("{}. {}\n", index + 1, standard_text(text)));
                            } else {
                                out.push_str(&format!("- {}\n", standard_text(text)));
                            }
                        }
                    }
                } else {
                    out.push_str(&format!(
                        "待核验：{label}缺少源码依据，不采用通用默认规则。\n"
                    ));
                }
                out.push('\n');
            }
            for (field, label) in [
                ("behavior", "可观察行为"),
                ("rules", "业务规则"),
                ("states", "状态流转"),
                ("errors", "异常处理"),
                ("recovery", "恢复策略"),
                ("sideEffects", "副作用"),
                ("unknowns", "待核验项"),
            ] {
                standard_section(
                    &mut out,
                    label,
                    &value[field],
                    &format!("{label}尚未完整取证"),
                );
            }
        }
        _ => unreachable!(),
    }
    out.trim().to_owned()
}

pub fn candidate_requirements(candidate: &Value) -> Result<Vec<CandidateRequirement>, String> {
    if candidate["kind"] != "requirements_candidate"
        || candidate["schemaVersion"].as_u64() != Some(1)
    {
        return Err("reverse_reconcile_candidate_invalid:envelope".into());
    }
    let evidence = evidence_catalog(candidate)?;
    if candidate["standardVersion"] == 1 {
        super::reverse_coverage::validate_standard_business_texts(candidate)?;
    }
    let epics = candidate["epics"]
        .as_array()
        .ok_or("reverse_reconcile_candidate_invalid:epics")?;
    let features = candidate["features"]
        .as_array()
        .ok_or("reverse_reconcile_candidate_invalid:features")?;
    let stories = candidate["stories"]
        .as_array()
        .ok_or("reverse_reconcile_candidate_invalid:stories")?;
    let criteria = candidate["acceptanceCriteria"]
        .as_array()
        .ok_or("reverse_reconcile_candidate_invalid:acceptanceCriteria")?;

    let mut criteria_by_story = BTreeMap::<String, Vec<(String, String)>>::new();
    let mut criteria_ids = BTreeSet::new();
    let story_ids: BTreeSet<_> = stories
        .iter()
        .map(|story| string_field(story, "id").map(str::to_owned))
        .collect::<Result<_, _>>()?;
    for criterion in criteria {
        let id = string_field(criterion, "id")?.to_owned();
        let story_id = string_field(criterion, "storyId")?.to_owned();
        let given = string_field(criterion, "given")?;
        let when = string_field(criterion, "when")?;
        let then = string_field(criterion, "then")?;
        validated_evidence_ids(criterion, "evidenceRefs", &evidence)?;
        if !story_ids.contains(&story_id) || !criteria_ids.insert(id.clone()) {
            return Err("reverse_reconcile_candidate_invalid:acceptanceCriteria_duplicate".into());
        }
        criteria_by_story
            .entry(story_id)
            .or_default()
            .push((id, format!("Given {given}; When {when}; Then {then}")));
    }

    let mut result = Vec::with_capacity(epics.len() + features.len() + stories.len());
    for epic in epics {
        result.push(CandidateRequirement {
            key: string_field(epic, "id")?.to_owned(),
            kind: "epic".into(),
            parent_key: None,
            fields: RequirementFields {
                title: string_field(epic, "title")?.to_owned(),
                content: if candidate["standardVersion"] == 1 {
                    standard_projection(epic, "epic")
                } else {
                    content_projection(epic, &["actor", "outcome", "scope"])
                },
                acceptance_criteria: Vec::new(),
                acceptance_criteria_ids: Vec::new(),
            },
            evidence_ids: validated_evidence_ids(epic, "evidenceRefs", &evidence)?,
        });
    }
    for feature in features {
        result.push(CandidateRequirement {
            key: string_field(feature, "id")?.to_owned(),
            kind: "feature".into(),
            parent_key: Some(string_field(feature, "parentId")?.to_owned()),
            fields: RequirementFields {
                title: string_field(feature, "title")?.to_owned(),
                content: if candidate["standardVersion"] == 1 {
                    standard_projection(feature, "feature")
                } else {
                    content_projection(feature, &["value", "capabilityIds"])
                },
                acceptance_criteria: Vec::new(),
                acceptance_criteria_ids: Vec::new(),
            },
            evidence_ids: validated_evidence_ids(feature, "evidenceRefs", &evidence)?,
        });
    }
    let mut story_ids = BTreeSet::new();
    for story in stories {
        if candidate["standardVersion"] == 1 {
            super::reverse_coverage::normalize_standard_fields(&mut story.clone())?;
            let logic = story["logicalDesign"]
                .as_object()
                .ok_or("reverse_reconcile_candidate_invalid:logicalDesign")?;
            let fields = [
                "inputs",
                "outputs",
                "calculations",
                "steps",
                "branches",
                "precision",
            ];
            if logic.keys().any(|key| !fields.contains(&key.as_str())) {
                return Err(
                    "reverse_reconcile_candidate_invalid:logicalDesign_unknown_field".into(),
                );
            }
            for field in fields {
                let values = logic
                    .get(field)
                    .and_then(Value::as_array)
                    .filter(|values| !values.is_empty())
                    .ok_or_else(|| {
                        format!("reverse_reconcile_candidate_invalid:logicalDesign/{field}")
                    })?;
                if values
                    .iter()
                    .any(|value| value.as_str().is_none_or(|text| text.trim().is_empty()))
                {
                    return Err(format!(
                        "reverse_reconcile_candidate_invalid:logicalDesign/{field}_text"
                    ));
                }
            }
        }
        let key = string_field(story, "id")?.to_owned();
        let criteria_keys = id_list(story, "acceptanceCriteriaIds")?;
        let story_criteria = criteria_by_story.get(&key).cloned().unwrap_or_default();
        let criterion_ids: BTreeSet<_> = criteria
            .iter()
            .filter(|criterion| criterion["storyId"].as_str() == Some(key.as_str()))
            .filter_map(|criterion| criterion["id"].as_str())
            .map(str::to_owned)
            .collect();
        if !story_ids.insert(key.clone())
            || story_criteria.is_empty()
            || criteria_keys.iter().collect::<BTreeSet<_>>().len() != criteria_keys.len()
            || criteria_keys.iter().any(|id| !criterion_ids.contains(id))
            || criteria_keys.len() != criterion_ids.len()
        {
            return Err("reverse_reconcile_candidate_invalid:story_criteria".into());
        }
        let mut evidence_ids = validated_evidence_ids(story, "evidenceRefs", &evidence)?;
        for criterion in criteria
            .iter()
            .filter(|criterion| criterion["storyId"].as_str() == Some(key.as_str()))
        {
            evidence_ids.extend(validated_evidence_ids(
                criterion,
                "evidenceRefs",
                &evidence,
            )?);
        }
        evidence_ids.sort();
        evidence_ids.dedup();
        result.push(CandidateRequirement {
            key,
            kind: "story".into(),
            parent_key: Some(string_field(story, "parentId")?.to_owned()),
            fields: RequirementFields {
                title: string_field(story, "title")?.to_owned(),
                content: if candidate["standardVersion"] == 1 {
                    standard_projection(story, "story")
                } else {
                    content_projection(
                        story,
                        &[
                            "actor",
                            "goal",
                            "value",
                            "behavior",
                            "rules",
                            "states",
                            "errors",
                            "recovery",
                            "sideEffects",
                            "unknowns",
                            "claimType",
                            "confidence",
                        ],
                    )
                },
                acceptance_criteria: story_criteria
                    .iter()
                    .map(|(_, text)| text.clone())
                    .collect(),
                acceptance_criteria_ids: story_criteria.iter().map(|(id, _)| id.clone()).collect(),
            },
            evidence_ids,
        });
    }
    ordered_candidates(&result)?;
    Ok(result)
}

pub(super) fn is_standard_content(content: &str) -> bool {
    ["### 业务目标\n", "### 能力目标\n", "### 用户故事\n"]
        .iter()
        .any(|heading| content.starts_with(heading))
}

fn local_content(text: &str) -> String {
    let normalized = text.replace("\r\n", "\n");
    let body = normalized
        .strip_prefix("---\n")
        .and_then(|rest| rest.split_once("\n---\n").map(|(_, body)| body))
        .unwrap_or(&normalized);
    let mut in_section = false;
    let mut fence: Option<(char, usize)> = None;
    let mut section_lines = Vec::new();
    for line in body.lines() {
        let trimmed = line.trim();
        let structural =
            line.len() - line.trim_start_matches(' ').len() <= 3 && !line.starts_with('\t');
        if structural && (trimmed.starts_with("```") || trimmed.starts_with("~~~")) {
            let marker = trimmed.chars().next().unwrap();
            let length = trimmed
                .chars()
                .take_while(|character| *character == marker)
                .count();
            match fence {
                Some((opening, size))
                    if marker == opening
                        && length >= size
                        && trimmed[length..].trim().is_empty() =>
                {
                    fence = None
                }
                None => fence = Some((marker, length)),
                _ => (),
            }
        } else if fence.is_none() && line.starts_with("## ") {
            if in_section {
                break;
            }
            in_section = line == "## 业务说明";
            continue;
        }
        if in_section {
            section_lines.push(line);
        }
    }
    let body = section_lines.join("\n");
    if is_standard_content(body.trim()) {
        return body.trim().to_owned();
    }
    let mut lines = text.lines().peekable();
    if lines.peek().is_some_and(|line| line.trim() == "---") {
        lines.next();
        for line in lines.by_ref() {
            if line.trim() == "---" {
                break;
            }
        }
    }
    let mut section = String::new();
    let mut kept = Vec::new();
    for line in lines {
        let trimmed = line.trim();
        if trimmed.starts_with("## ") {
            section = trimmed.trim_start_matches('#').trim().to_lowercase();
            continue;
        }
        if trimmed.is_empty()
            || trimmed.starts_with('#')
            || trimmed.starts_with('>')
            || matches!(
                section.as_str(),
                "验收标准"
                    | "实现位置 / 产物"
                    | "实现位置/产物"
                    | "验证结果"
                    | "验收结论及依据"
                    | "阻塞、遗留事项和下一步"
                    | "方案"
                    | "子项"
                    | "关联与证据"
                    | "源码证据"
                    | "相关文档"
                    | "变更记录"
                    | "实现记录"
            )
        {
            continue;
        }
        if [
            "类型",
            "所属",
            "来源与确认依据",
            "负责人 / 优先级 / 状态 / 依赖",
            "负责人",
            "当前状态",
        ]
        .iter()
        .any(|label| {
            trimmed.starts_with(&format!("- {label}："))
                || trimmed.starts_with(&format!("- {label}:"))
        }) {
            continue;
        }
        kept.push(trimmed.to_owned());
    }
    kept.join("\n")
}

pub fn local_requirements(root: &Path) -> Result<Vec<LocalRequirement>, String> {
    let root = std::fs::canonicalize(root).map_err(|_| "reverse_reconcile_local_unreadable")?;
    if !root.is_dir() {
        return Err("reverse_reconcile_local_unreadable".into());
    }
    let plan = root.join("docs").join("Plan");
    match std::fs::symlink_metadata(&plan) {
        Err(error) if error.kind() == std::io::ErrorKind::NotFound => return Ok(Vec::new()),
        Err(_) => return Err("reverse_reconcile_local_unreadable".into()),
        Ok(metadata) if !metadata.is_dir() || crate::commands::fs::guard::reparse(&metadata) => {
            return Err("reverse_reconcile_local_invalid".into())
        }
        Ok(_) => {}
    }

    let sources = crate::commands::projects::collect_requirement_sources(&root)
        .map_err(|_| "reverse_reconcile_local_unreadable")?;
    if !sources.complete {
        return Err("reverse_reconcile_local_unreadable".into());
    }
    let mut raw_items = Vec::new();
    for source in sources.sources {
        let is_entity_dir = source.relative_uri.starts_with("docs/Plan/Epic/")
            || source.relative_uri.starts_with("docs/Plan/Feature/")
            || source.relative_uri.starts_with("docs/Plan/Story/");
        if source.error.is_none() && source.node.is_none() && !is_entity_dir {
            continue;
        }
        if source.error.is_some() || source.node.is_none() {
            // Isolate an individual malformed draft file so remaining valid
            // requirements can still be compared; ID scanner still inspects disk.
            continue;
        }
        let node = source.node.as_ref().unwrap();
        let kind = normalize(&node.kind);
        if !matches!(kind.as_str(), "epic" | "feature" | "story") {
            continue;
        }
        if node.entity_id.trim().is_empty() || node.title.trim().is_empty() {
            continue;
        }
        let document = crate::commands::projects::read_requirement_source(
            &root,
            &source.source_uri,
            source.document_hash.as_deref(),
        )
        .map_err(|_| "reverse_reconcile_local_changed")?;
        let criteria = crate::commands::projects::acceptance_criteria(&document.content);
        let acceptance_criteria: Vec<String> = criteria
            .iter()
            .map(|criterion| criterion.text.clone())
            .collect();
        let acceptance_criteria_ids: Vec<String> =
            criteria.into_iter().map(|criterion| criterion.id).collect();
        if acceptance_criteria.len() != acceptance_criteria_ids.len()
            || acceptance_criteria_ids
                .iter()
                .any(|id| !valid_criterion_id(id))
            || acceptance_criteria_ids
                .iter()
                .collect::<BTreeSet<_>>()
                .len()
                != acceptance_criteria_ids.len()
        {
            continue;
        }
        raw_items.push(LocalRequirement {
            entity_id: node.entity_id.clone(),
            kind,
            parent_id: node.parent_id.clone(),
            source_uri: source.relative_uri,
            document_hash: document.document_hash,
            fields: RequirementFields {
                title: node.title.clone(),
                content: local_content(&document.content),
                acceptance_criteria,
                acceptance_criteria_ids,
            },
        });
    }
    let mut id_counts = BTreeMap::<String, usize>::new();
    for item in &raw_items {
        *id_counts.entry(item.entity_id.clone()).or_default() += 1;
    }
    raw_items.retain(|item| id_counts.get(item.entity_id.as_str()).copied() == Some(1));
    let mut result = raw_items;
    loop {
        let kind_by_id: BTreeMap<String, String> = result
            .iter()
            .map(|item| (item.entity_id.clone(), item.kind.clone()))
            .collect();
        let before = result.len();
        result.retain(
            |item| match (item.kind.as_str(), item.parent_id.as_deref()) {
                ("epic", None) => true,
                ("feature", Some(parent)) => {
                    kind_by_id.get(parent).map(String::as_str) == Some("epic")
                }
                ("story", Some(parent)) => {
                    kind_by_id.get(parent).map(String::as_str) == Some("feature")
                }
                _ => false,
            },
        );
        if result.len() == before {
            break;
        }
    }
    valid_local_tree(&result)?;
    Ok(result)
}

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
enum MatchState {
    Exact,
    Similar,
    Ambiguous,
    MissingPrior,
    ParentUnresolved,
    New,
}

impl MatchState {
    fn value(self) -> &'static str {
        match self {
            Self::Exact => "matched",
            Self::Similar => "possible_rename",
            Self::Ambiguous => "ambiguous",
            Self::MissingPrior => "previously_linked_source_missing",
            Self::ParentUnresolved => "parent_unresolved",
            Self::New => "unmatched_candidate",
        }
    }
}

fn digest(bytes: &[u8]) -> String {
    format!("sha256:{:x}", Sha256::digest(bytes))
}

fn value_bytes(value: &Value) -> Result<Vec<u8>, String> {
    serde_json::to_vec(value).map_err(|_| "reverse_reconcile_value_invalid".into())
}

pub fn candidate_hash(candidate: &Value) -> Result<String, String> {
    Ok(digest(&value_bytes(candidate)?))
}

fn canonical_root(root: &Path) -> Result<(PathBuf, String), String> {
    let canonical = std::fs::canonicalize(root).map_err(|_| "reverse_reconcile_root_invalid")?;
    if !canonical.is_dir() {
        return Err("reverse_reconcile_root_invalid".into());
    }
    let uri = canonical
        .to_str()
        .ok_or("reverse_reconcile_root_invalid")?
        .to_owned();
    Ok((canonical, uri))
}

fn empty_ledger_hash() -> String {
    digest(b"")
}

fn event_payload(
    root_uri: &str,
    event_type: &str,
    mapping: Option<&ConfirmedRequirement>,
    decision: Option<&ReconcileDecision>,
) -> Value {
    json!({
        "kind":"reverse_reconcile_event",
        "schemaVersion":1,
        "rootUri":root_uri,
        "eventType":event_type,
        "mapping":mapping,
        "decision":decision
    })
}

fn ledger_event(
    root_uri: &str,
    event_type: &str,
    mapping: Option<ConfirmedRequirement>,
    decision: Option<ReconcileDecision>,
) -> Result<LedgerEvent, String> {
    let payload = event_payload(root_uri, event_type, mapping.as_ref(), decision.as_ref());
    let event_hash = digest(&value_bytes(&payload)?);
    Ok(LedgerEvent {
        kind: "reverse_reconcile_event".into(),
        schema_version: 1,
        root_uri: root_uri.to_owned(),
        event_type: event_type.to_owned(),
        mapping,
        decision,
        event_hash,
    })
}

fn verify_ledger_event(event: &LedgerEvent, root_uri: &str) -> Result<(), String> {
    let shape_valid = match event.event_type.as_str() {
        "mapping" => event.mapping.is_some() && event.decision.is_none(),
        "decision" => event.mapping.is_none() && event.decision.is_some(),
        _ => false,
    };
    let payload = event_payload(
        root_uri,
        &event.event_type,
        event.mapping.as_ref(),
        event.decision.as_ref(),
    );
    if event.kind != "reverse_reconcile_event"
        || event.schema_version != 1
        || event.root_uri != root_uri
        || !shape_valid
        || event.event_hash != digest(&value_bytes(&payload)?)
    {
        return Err("reverse_reconcile_ledger_corrupt".into());
    }
    if let Some(mapping) = &event.mapping {
        if mapping.mapping_id.trim().is_empty()
            || !valid_digest(&mapping.candidate_anchor)
            || !matches!(
                normalize(&mapping.kind).as_str(),
                "epic" | "feature" | "story"
            )
            || mapping.entity_id.as_deref().is_none_or(str::is_empty)
        {
            return Err("reverse_reconcile_ledger_corrupt".into());
        }
    }
    if let Some(decision) = &event.decision {
        validate_decisions(std::slice::from_ref(decision))
            .map_err(|_| "reverse_reconcile_ledger_corrupt")?;
    }
    Ok(())
}

fn decode_ledger(root_uri: &str, bytes: &[u8]) -> Result<LedgerSnapshot, String> {
    if bytes.len() as u64 > LEDGER_LIMIT || (bytes.len() > 0 && !bytes.ends_with(b"\n")) {
        return Err("reverse_reconcile_ledger_incomplete".into());
    }
    let text = std::str::from_utf8(&bytes).map_err(|_| "reverse_reconcile_ledger_corrupt")?;
    let mut mappings = BTreeMap::<String, ConfirmedRequirement>::new();
    let mut decisions = Vec::new();
    for line in text.lines() {
        let event: LedgerEvent =
            serde_json::from_str(line).map_err(|_| "reverse_reconcile_ledger_corrupt")?;
        verify_ledger_event(&event, &root_uri)?;
        if let Some(mapping) = event.mapping {
            mappings.insert(mapping.mapping_id.clone(), mapping);
        }
        if let Some(decision) = event.decision {
            decisions.push(decision);
        }
    }
    let mappings: Vec<_> = mappings.into_values().collect();
    let confirmed_by_key: BTreeSet<_> = mappings
        .iter()
        .map(|mapping| mapping.candidate_anchor.as_str())
        .collect();
    let confirmed_by_entity: BTreeSet<_> = mappings
        .iter()
        .filter_map(|mapping| mapping.entity_id.as_deref())
        .collect();
    if confirmed_by_key.len() != mappings.len()
        || confirmed_by_entity.len()
            != mappings
                .iter()
                .filter(|mapping| mapping.entity_id.is_some())
                .count()
    {
        return Err("reverse_reconcile_ledger_conflict".into());
    }
    Ok(LedgerSnapshot {
        hash: digest(&bytes),
        mappings,
        decisions,
    })
}

pub fn read_ledger(root: &Path) -> Result<LedgerSnapshot, String> {
    let (root, root_uri) = canonical_root(root)?;
    for relative in [".nestcraft", ".nestcraft/reverse-reconcile"] {
        let path = root.join(relative);
        match std::fs::symlink_metadata(&path) {
            Err(error) if error.kind() == std::io::ErrorKind::NotFound => {
                return Ok(LedgerSnapshot {
                    hash: empty_ledger_hash(),
                    mappings: Vec::new(),
                    decisions: Vec::new(),
                });
            }
            Err(_) => return Err("reverse_reconcile_ledger_unavailable".into()),
            Ok(metadata)
                if !metadata.is_dir() || crate::commands::fs::guard::reparse(&metadata) =>
            {
                return Err("reverse_reconcile_ledger_invalid".into())
            }
            Ok(_) => {}
        }
    }
    let pinned = crate::commands::fs::guard::RootedPath::new(&root_uri, LEDGER_PATH, true)
        .map_err(|_| "reverse_reconcile_ledger_unavailable")?;
    if !pinned.path.exists() {
        return Ok(LedgerSnapshot {
            hash: empty_ledger_hash(),
            mappings: Vec::new(),
            decisions: Vec::new(),
        });
    }
    let file = pinned
        .read()
        .map_err(|_| "reverse_reconcile_ledger_unavailable")?;
    let metadata = file
        .metadata()
        .map_err(|_| "reverse_reconcile_ledger_unavailable")?;
    if metadata.len() > LEDGER_LIMIT {
        return Err("reverse_reconcile_ledger_limit".into());
    }
    let mut bytes = Vec::with_capacity(metadata.len() as usize);
    file.take(LEDGER_LIMIT + 1)
        .read_to_end(&mut bytes)
        .map_err(|_| "reverse_reconcile_ledger_unavailable")?;
    pinned
        .verify()
        .map_err(|_| "reverse_reconcile_ledger_changed")?;
    decode_ledger(&root_uri, &bytes)
}

fn append_ledger_events(
    root: &Path,
    expected_ledger_hash: &str,
    events: &[LedgerEvent],
) -> Result<LedgerSnapshot, String> {
    if events.is_empty() {
        return read_ledger(root);
    }
    let (root, root_uri) = canonical_root(root)?;
    crate::commands::orchestration::files::ensure_directory(
        &root,
        Path::new(".nestcraft/reverse-reconcile"),
    )
    .map_err(|_| "reverse_reconcile_ledger_unavailable")?;
    let pinned = crate::commands::fs::guard::RootedPath::new(&root_uri, LEDGER_PATH, true)
        .map_err(|_| "reverse_reconcile_ledger_unavailable")?;
    let _permit = crate::commands::fs::guard::lock_file(&format!(
        "reverse-reconcile-ledger:{}",
        pinned.path.display()
    ))
    .map_err(|_| "reverse_reconcile_ledger_busy")?;
    for event in events {
        verify_ledger_event(event, &root_uri)?;
    }
    let mut file = if pinned.path.exists() {
        pinned
            .exclusive()
            .map_err(|_| "reverse_reconcile_ledger_busy")?
    } else {
        crate::commands::fs::guard::exclusive(&pinned.path, true)
            .map_err(|_| "reverse_reconcile_ledger_busy")?
    };
    let old_length = file
        .metadata()
        .map_err(|_| "reverse_reconcile_ledger_unavailable")?
        .len();
    if old_length > LEDGER_LIMIT {
        return Err("reverse_reconcile_ledger_limit".into());
    }
    file.seek(SeekFrom::Start(0))
        .map_err(|_| "reverse_reconcile_ledger_unavailable")?;
    let mut current_bytes = Vec::with_capacity(old_length as usize);
    std::io::Read::by_ref(&mut file)
        .take(LEDGER_LIMIT + 1)
        .read_to_end(&mut current_bytes)
        .map_err(|_| "reverse_reconcile_ledger_unavailable")?;
    let current = if old_length == 0 {
        LedgerSnapshot {
            hash: empty_ledger_hash(),
            mappings: Vec::new(),
            decisions: Vec::new(),
        }
    } else {
        decode_ledger(&root_uri, &current_bytes)?
    };
    if current.hash != expected_ledger_hash {
        return Err("reverse_reconcile_ledger_changed".into());
    }
    let addition = events
        .iter()
        .map(|event| serde_json::to_vec(event).map_err(|_| "reverse_reconcile_ledger_invalid"))
        .collect::<Result<Vec<_>, _>>()?;
    let add_length: usize = addition.iter().map(|line| line.len() + 1).sum();
    if old_length.saturating_add(add_length as u64) > LEDGER_LIMIT {
        return Err("reverse_reconcile_ledger_limit".into());
    }
    file.seek(SeekFrom::End(0))
        .map_err(|_| "reverse_reconcile_ledger_unavailable")?;
    for line in addition {
        file.write_all(&line)
            .and_then(|_| file.write_all(b"\n"))
            .map_err(|_| "reverse_reconcile_ledger_partial")?;
    }
    file.sync_all()
        .map_err(|_| "reverse_reconcile_ledger_partial")?;
    pinned
        .verify()
        .map_err(|_| "reverse_reconcile_ledger_changed")?;
    drop(file);
    read_ledger(&root)
}

pub fn persist_decisions(
    root: &Path,
    expected_ledger_hash: &str,
    comparisons: &[RequirementComparison],
    decisions: &[ReconcileDecision],
) -> Result<LedgerSnapshot, String> {
    validate_decisions(decisions)?;
    let mut by_field = BTreeMap::<(String, String), String>::new();
    let mut by_candidate = BTreeMap::<String, String>::new();
    for comparison in comparisons {
        by_candidate.insert(
            comparison.identity_id.clone(),
            comparison.candidate_difference_hash.clone(),
        );
        for field in &comparison.fields {
            by_field.insert(
                (comparison.identity_id.clone(), field.path.clone()),
                field.difference_hash.clone(),
            );
        }
    }
    let mut keys = BTreeSet::new();
    for decision in decisions {
        if !keys.insert((decision.identity_id.as_str(), decision.path.as_str())) {
            return Err("reverse_reconcile_decision_duplicate".into());
        }
        if comparisons
            .iter()
            .any(|item| item.identity_id == decision.identity_id && !item.allows_decision(decision))
        {
            return Err("reverse_reconcile_decision_invalid".into());
        }
        let current_hash = if decision.path == "$candidate" {
            by_candidate.get(&decision.identity_id)
        } else {
            by_field.get(&(decision.identity_id.clone(), decision.path.clone()))
        };
        if current_hash != Some(&decision.difference_hash) {
            return Err("reverse_reconcile_decision_stale".into());
        }
    }
    let (_, root_uri) = canonical_root(root)?;
    let events = decisions
        .iter()
        .cloned()
        .map(|decision| ledger_event(&root_uri, "decision", None, Some(decision)))
        .collect::<Result<Vec<_>, _>>()?;
    append_ledger_events(root, expected_ledger_hash, &events)
}

pub fn confirm_mapping(
    root: &Path,
    expected_ledger_hash: &str,
    candidate: &CandidateRequirement,
    parent_identity: Option<&str>,
    local_entity_id: &str,
) -> Result<LedgerSnapshot, String> {
    let (root, root_uri) = canonical_root(root)?;
    let local = local_requirements(&root)?;
    let ledger = read_ledger(&root)?;
    if ledger.hash != expected_ledger_hash {
        return Err("reverse_reconcile_ledger_changed".into());
    }
    let matched = local
        .iter()
        .find(|item| item.entity_id == local_entity_id)
        .ok_or("reverse_reconcile_mapping_source_missing")?;
    if normalize(&candidate.kind) != matched.kind
        || candidate.parent_key.is_some() != matched.parent_id.is_some()
        || candidate.fields.title.trim().is_empty()
    {
        return Err("reverse_reconcile_mapping_invalid".into());
    }
    match (
        candidate.parent_key.as_deref(),
        parent_identity,
        matched.parent_id.as_deref(),
    ) {
        (None, None, None) => {}
        (Some(_), Some(parent_identity), Some(parent_entity_id)) => {
            let expected_parent_kind = match normalize(&candidate.kind).as_str() {
                "feature" => "epic",
                "story" => "feature",
                _ => return Err("reverse_reconcile_mapping_invalid".into()),
            };
            if !ledger.mappings.iter().any(|mapping| {
                mapping.mapping_id == parent_identity
                    && mapping.entity_id.as_deref() == Some(parent_entity_id)
                    && normalize(&mapping.kind) == expected_parent_kind
            }) {
                return Err("reverse_reconcile_parent_mapping_mismatch".into());
            }
        }
        _ => return Err("reverse_reconcile_parent_mapping_mismatch".into()),
    }
    let anchor = candidate_anchor(&candidate.kind, parent_identity, &candidate.fields.title)?;
    let mapping_id =
        digest(format!("{root_uri}\n{}\n{}", matched.kind, matched.entity_id).as_bytes());
    let mapping = ConfirmedRequirement {
        mapping_id,
        candidate_anchor: anchor,
        kind: matched.kind.clone(),
        entity_id: Some(matched.entity_id.clone()),
        parent_entity_id: matched.parent_id.clone(),
        code_fields: candidate.fields.clone(),
        local_fields: matched.fields.clone(),
        confirmed_paths: BTreeSet::new(),
        criterion_mappings: BTreeMap::new(),
    };
    let (_, root_uri) = canonical_root(&root)?;
    let event = ledger_event(&root_uri, "mapping", Some(mapping), None)?;
    append_ledger_events(&root, expected_ledger_hash, &[event])
}

pub fn compare_candidate(
    root: &Path,
    candidate: &Value,
    expected_candidate_hash: &str,
) -> Result<
    (
        LedgerSnapshot,
        Vec<LocalRequirement>,
        Vec<RequirementComparison>,
    ),
    String,
> {
    if candidate_hash(candidate)? != expected_candidate_hash {
        return Err("reverse_reconcile_candidate_changed".into());
    }
    let candidates = candidate_requirements(candidate)?;
    let local = local_requirements(root)?;
    let ledger = read_ledger(root)?;
    let comparisons = compare_requirements_with_decisions(
        &candidates,
        &local,
        &ledger.mappings,
        &ledger.decisions,
    )?;
    Ok((ledger, local, comparisons))
}

pub fn candidate_anchor(kind: &str, parent: Option<&str>, title: &str) -> Result<String, String> {
    let normalized_kind = normalize(kind);
    if !matches!(normalized_kind.as_str(), "epic" | "feature" | "story") {
        return Err("reverse_reconcile_kind_invalid".into());
    }
    let normalized_title = normalize(title);
    if normalized_title.is_empty() {
        return Err("reverse_reconcile_title_invalid".into());
    }
    let identity = json!({
        "version": 1,
        "kind": normalized_kind,
        "parent": parent.map(normalize),
        "title": normalized_title
    });
    Ok(digest(&value_bytes(&identity)?))
}

fn normalize(value: &str) -> String {
    value
        .chars()
        .filter(|character| character.is_alphanumeric())
        .flat_map(char::to_lowercase)
        .collect()
}

fn comparable(value: &Value) -> Value {
    match value {
        Value::String(text) => Value::String(text.replace("\r\n", "\n").trim().to_owned()),
        Value::Array(values) => Value::Array(values.iter().map(comparable).collect()),
        Value::Object(values) => Value::Object(
            values
                .iter()
                .map(|(key, value)| (key.clone(), comparable(value)))
                .collect(),
        ),
        _ => value.clone(),
    }
}

fn state(
    baseline_code: Option<&Value>,
    baseline_local: Option<&Value>,
    local: &Value,
    code: &Value,
) -> &'static str {
    let local = comparable(local);
    let code = comparable(code);
    if local == code {
        return if baseline_code.is_some() {
            "converged"
        } else {
            "same"
        };
    }
    let (Some(baseline_code), Some(baseline_local)) = (baseline_code, baseline_local) else {
        return "no_baseline_conflict";
    };
    let code_changed = comparable(baseline_code) != code;
    let local_changed = comparable(baseline_local) != local;
    match (code_changed, local_changed) {
        (false, false) => "same",
        (true, false) => "code_only",
        (false, true) => "local_only",
        (true, true) => "conflict",
    }
}

fn fields_as_values(fields: &RequirementFields) -> BTreeMap<&'static str, Value> {
    BTreeMap::from([
        ("title", json!(fields.title)),
        ("content", json!(fields.content)),
    ])
}

fn acceptance_body(value: &str) -> String {
    let trimmed = value
        .trim()
        .trim_start_matches(['-', '*', '+'])
        .trim_start();
    if !trimmed.starts_with("AC-") {
        return normalize(trimmed);
    }
    let Some(separator) = trimmed.find(['：', ':', '|', '（', '(']) else {
        return normalize(trimmed);
    };
    normalize(trimmed[separator + trimmed[separator..].chars().next().unwrap().len_utf8()..].trim())
}

fn criterion_index(
    fields: &RequirementFields,
    id: &str,
    text: &str,
    mapped_local_id: Option<&Option<String>>,
) -> Option<usize> {
    if let Some(mapped_local_id) = mapped_local_id {
        let local_id = mapped_local_id.as_deref()?;
        let matches: Vec<_> = fields
            .acceptance_criteria_ids
            .iter()
            .enumerate()
            .filter(|(_, candidate)| candidate.as_str() == local_id)
            .map(|(index, _)| index)
            .collect();
        return (matches.len() == 1).then(|| matches[0]);
    }
    let matching_ids: Vec<_> = fields
        .acceptance_criteria_ids
        .iter()
        .enumerate()
        .filter(|(_, candidate)| candidate.as_str() == id)
        .map(|(index, _)| index)
        .collect();
    if matching_ids.len() == 1 {
        return matching_ids.first().copied();
    }
    if matching_ids.len() > 1 {
        return None;
    }
    let body = acceptance_body(text);
    let matches: Vec<_> = fields
        .acceptance_criteria
        .iter()
        .enumerate()
        .filter(|(_, candidate)| acceptance_body(candidate) == body)
        .map(|(index, _)| index)
        .collect();
    (matches.len() == 1).then(|| matches[0])
}

fn criterion_body_match_count(fields: &RequirementFields, text: &str) -> usize {
    let body = acceptance_body(text);
    fields
        .acceptance_criteria
        .iter()
        .filter(|candidate| acceptance_body(candidate) == body)
        .count()
}

pub(crate) fn resolve_criterion_mapping(
    id: &str,
    text: &str,
    local: &RequirementFields,
    baseline: Option<&ConfirmedRequirement>,
) -> Result<Option<String>, String> {
    let mapped = baseline.and_then(|item| item.criterion_mappings.get(id));
    if let Some(mapped) = mapped {
        let Some(local_id) = mapped else {
            return Ok(None);
        };
        return criterion_index(local, local_id, text, Some(&Some(local_id.clone())))
            .map(|_| Some(local_id.clone()))
            .ok_or_else(|| "reverse_reconcile_criterion_mapping_ambiguous".into());
    }
    if let Some(item) = baseline.filter(|item| {
        item.confirmed_paths.contains("acceptanceCriteria")
            || item
                .confirmed_paths
                .contains(&format!("acceptanceCriteria:{id}"))
    }) {
        if let Some(base_code_index) = criterion_index(&item.code_fields, id, text, None) {
            if let Some(base_text) = item.code_fields.acceptance_criteria.get(base_code_index) {
                if let Some(base_local_index) =
                    criterion_index(&item.local_fields, id, base_text, None)
                {
                    let local_id = &item.local_fields.acceptance_criteria_ids[base_local_index];
                    return criterion_index(
                        local,
                        local_id,
                        base_text,
                        Some(&Some(local_id.clone())),
                    )
                    .map(|_| Some(local_id.clone()))
                    .ok_or_else(|| "reverse_reconcile_criterion_mapping_ambiguous".into());
                }
                return Err("reverse_reconcile_criterion_mapping_ambiguous".into());
            }
        }
    }
    if let Some(index) = criterion_index(local, id, text, None) {
        return Ok(local.acceptance_criteria_ids.get(index).cloned());
    }
    if criterion_body_match_count(local, text) > 1 {
        return Err("reverse_reconcile_criterion_mapping_ambiguous".into());
    }
    Ok(None)
}

fn compare_fields(
    mapping_id: &str,
    code_fields: &RequirementFields,
    local_fields: &RequirementFields,
    baseline: Option<&ConfirmedRequirement>,
) -> Vec<FieldComparison> {
    let code = fields_as_values(code_fields);
    let local = fields_as_values(local_fields);
    let baseline_code = baseline.map(|item| fields_as_values(&item.code_fields));
    let baseline_local = baseline.map(|item| fields_as_values(&item.local_fields));
    let mut comparisons: Vec<_> = code
        .into_iter()
        .map(|(path, code_value)| {
            let local_value = local.get(path).cloned().unwrap_or(Value::Null);
            let confirmed_baseline = baseline.filter(|item| item.confirmed_paths.contains(path));
            let base_code = confirmed_baseline
                .and_then(|_| baseline_code.as_ref().and_then(|values| values.get(path)))
                .cloned();
            let base_local = confirmed_baseline
                .and_then(|_| baseline_local.as_ref().and_then(|values| values.get(path)));
            let field_state = state(base_code.as_ref(), base_local, &local_value, &code_value);
            let base_local = base_local.cloned();
            let difference = json!({
                "version": 1,
                "mappingId": mapping_id,
                "path": path,
                "baselineCode": &base_code,
                "baselineLocal": &base_local,
                "local": &local_value,
                "code": &code_value
            });
            let difference_hash = digest(difference.to_string().as_bytes());
            FieldComparison {
                path: path.to_owned(),
                baseline_code: base_code,
                baseline_local: base_local,
                local: local_value,
                code: code_value,
                state: field_state.to_owned(),
                difference_hash,
                decision: None,
            }
        })
        .collect();
    let mut matched_local = BTreeSet::new();
    let resolved_mappings: BTreeMap<_, _> = code_fields
        .acceptance_criteria_ids
        .iter()
        .zip(&code_fields.acceptance_criteria)
        .map(|(id, text)| {
            (
                id.as_str(),
                resolve_criterion_mapping(id, text, local_fields, baseline),
            )
        })
        .collect();
    let mut mapping_counts = BTreeMap::<&str, usize>::new();
    for local_id in resolved_mappings
        .values()
        .filter_map(|result| result.as_ref().ok())
        .flatten()
    {
        *mapping_counts.entry(local_id.as_str()).or_default() += 1;
    }
    for (id, text) in code_fields
        .acceptance_criteria_ids
        .iter()
        .zip(&code_fields.acceptance_criteria)
    {
        let path = format!("acceptanceCriteria:{id}");
        let resolved_mapping = resolved_mappings
            .get(id.as_str())
            .cloned()
            .unwrap_or_else(|| Ok(None))
            .and_then(|local_id| {
                if local_id
                    .as_ref()
                    .is_some_and(|id| mapping_counts.get(id.as_str()).copied().unwrap_or(0) > 1)
                {
                    Err("reverse_reconcile_criterion_mapping_ambiguous".into())
                } else {
                    Ok(local_id)
                }
            });
        let local_index = resolved_mapping
            .as_ref()
            .ok()
            .and_then(|local_id| local_id.as_deref())
            .and_then(|local_id| {
                criterion_index(
                    local_fields,
                    local_id,
                    text,
                    Some(&Some(local_id.to_owned())),
                )
            });
        if let Some(index) = local_index {
            matched_local.insert(index);
        }
        let local_value = local_index
            .and_then(|index| local_fields.acceptance_criteria.get(index))
            .cloned()
            .map(Value::String)
            .unwrap_or(Value::Null);
        let confirmed_baseline = baseline.filter(|item| {
            item.confirmed_paths.contains(&path)
                || item.confirmed_paths.contains("acceptanceCriteria")
        });
        let base_code_index =
            confirmed_baseline.and_then(|item| criterion_index(&item.code_fields, id, text, None));
        let base_local_index = confirmed_baseline.and_then(|item| {
            let base_code_text = base_code_index
                .and_then(|index| item.code_fields.acceptance_criteria.get(index))?;
            criterion_index(
                &item.local_fields,
                id,
                base_code_text,
                item.criterion_mappings.get(id),
            )
        });
        let base_code = base_code_index
            .and_then(|index| baseline?.code_fields.acceptance_criteria.get(index))
            .cloned()
            .map(Value::String);
        let base_local = base_local_index
            .and_then(|index| baseline?.local_fields.acceptance_criteria.get(index))
            .cloned()
            .map(Value::String)
            .or_else(|| {
                confirmed_baseline
                    .filter(|item| item.criterion_mappings.get(id) == Some(&None))
                    .map(|_| Value::Null)
            });
        let mut field_state = state(
            base_code.as_ref(),
            base_local.as_ref(),
            &local_value,
            &json!(text),
        )
        .to_owned();
        if resolved_mapping.is_err() {
            field_state = "ambiguous".into();
        } else if local_index.is_none() && base_code.is_none() {
            field_state = "code_only".into();
        } else if local_index.is_some_and(|index| {
            local_fields
                .acceptance_criteria
                .get(index)
                .is_some_and(|value| acceptance_body(value) == acceptance_body(text))
        }) {
            field_state = "same".into();
        }
        let difference = json!({
            "version": 1,
            "mappingId": mapping_id,
            "path": path,
            "baselineCode": &base_code,
            "baselineLocal": &base_local,
            "local": &local_value,
            "code": text
        });
        comparisons.push(FieldComparison {
            difference_hash: digest(difference.to_string().as_bytes()),
            path,
            baseline_code: base_code,
            baseline_local: base_local,
            local: local_value,
            code: json!(text),
            state: field_state,
            decision: None,
        });
    }
    for (index, (id, text)) in local_fields
        .acceptance_criteria_ids
        .iter()
        .zip(&local_fields.acceptance_criteria)
        .enumerate()
    {
        if matched_local.contains(&index) {
            continue;
        }
        let path = format!("acceptanceCriteria:local:{id}");
        let local_value = json!(text);
        let difference = json!({
            "version": 1,
            "mappingId": mapping_id,
            "path": path,
            "baselineCode": null,
            "baselineLocal": null,
            "local": &local_value,
            "code": null
        });
        comparisons.push(FieldComparison {
            path,
            baseline_code: None,
            baseline_local: None,
            local: local_value,
            code: Value::Null,
            state: "local_only".into(),
            difference_hash: digest(difference.to_string().as_bytes()),
            decision: None,
        });
    }
    comparisons
}

fn tokens(value: &str) -> BTreeSet<String> {
    let mut result = BTreeSet::new();
    let mut ascii = String::new();
    for character in value.chars() {
        if character.is_ascii_alphanumeric() {
            ascii.extend(character.to_lowercase());
        } else {
            if !ascii.is_empty() {
                result.insert(std::mem::take(&mut ascii));
            }
            if character.is_alphanumeric() {
                result.insert(character.to_lowercase().to_string());
            }
        }
    }
    if !ascii.is_empty() {
        result.insert(ascii);
    }
    result
}

fn similarity(left: &RequirementFields, right: &RequirementFields) -> f64 {
    let left_tokens = tokens(&format!(
        "{} {} {}",
        left.title,
        left.content,
        left.acceptance_criteria.join(" ")
    ));
    let right_tokens = tokens(&format!(
        "{} {} {}",
        right.title,
        right.content,
        right.acceptance_criteria.join(" ")
    ));
    if left_tokens.is_empty() || right_tokens.is_empty() {
        return 0.0;
    }
    let intersection = left_tokens.intersection(&right_tokens).count();
    let union = left_tokens.union(&right_tokens).count();
    intersection as f64 / union as f64
}

fn business_text(fields: &RequirementFields) -> String {
    let mut text = if let Ok(Value::Object(values)) = serde_json::from_str(&fields.content) {
        values
            .iter()
            .filter(|(key, _)| {
                !matches!(
                    key.as_str(),
                    "claimType" | "confidence" | "capabilityIds" | "unknowns"
                )
            })
            .flat_map(|(_, value)| match value {
                Value::Array(items) => items.iter().filter_map(Value::as_str).collect::<Vec<_>>(),
                _ => value.as_str().into_iter().collect(),
            })
            .collect::<Vec<_>>()
            .join(" ")
    } else {
        let mut section = String::new();
        fields
            .content
            .lines()
            .filter_map(|line| {
                let trimmed = line.trim();
                if trimmed.starts_with("## ") {
                    section = trimmed.trim_start_matches('#').trim().to_owned();
                    return None;
                }
                if section == "人工备注" || trimmed.starts_with('#') {
                    return None;
                }
                if ["所属史诗", "所属特性"]
                    .iter()
                    .any(|prefix| trimmed.starts_with(*prefix))
                {
                    return None;
                }
                if [
                    "(claimType)：",
                    "(confidence)：",
                    "(capabilityIds)：",
                    "(unknowns)：",
                ]
                .iter()
                .any(|meta| trimmed.contains(*meta))
                {
                    return None;
                }
                if trimmed.starts_with("- ") {
                    if let Some((_, body)) = trimmed.split_once(")：") {
                        return Some(body.trim());
                    }
                }
                Some(line)
            })
            .collect::<Vec<_>>()
            .join(" ")
    };
    for criterion in &fields.acceptance_criteria {
        text.push(' ');
        text.push_str(criterion);
    }
    text
}

fn phrases(text: &str) -> BTreeSet<(char, char)> {
    text.chars()
        .zip(text.chars().skip(1))
        .filter(|&(first, second)| {
            matches!(first, '\u{3400}'..='\u{9fff}') && matches!(second, '\u{3400}'..='\u{9fff}')
        })
        .collect()
}

fn phrase_similarity(left: &RequirementFields, right: &RequirementFields) -> f64 {
    let left_title = phrases(&left.title);
    let right_title = phrases(&right.title);
    let shorter = left_title.len().min(right_title.len());
    let common = left_title.intersection(&right_title).count();
    if shorter < 2 || common == 0 {
        return 0.0;
    }
    let mut left_text = phrases(&business_text(left));
    let mut right_text = phrases(&business_text(right));
    left_text.extend(&left_title);
    right_text.extend(&right_title);
    let left_coverage = left_title.intersection(&right_text).count();
    let right_coverage = right_title.intersection(&left_text).count();
    let cross = left_coverage.min(right_coverage);
    let shared = left_text.intersection(&right_text).count();
    if shared < 3 || (common < 2 && shared < 5) {
        return 0.0;
    }
    let title_coverage = cross as f64 / shorter as f64;
    if common == shared && title_coverage < 0.8 {
        return 0.0;
    }
    if (cross < 2 || title_coverage < 0.35)
        && !(shared >= 7 && right_coverage >= 3 && left_coverage >= 1)
    {
        return 0.0;
    }
    0.6 * title_coverage + 0.4 * (shared.min(8) as f64 / 8.0)
}

fn rule_value_hint(local: &RequirementFields, candidate: &RequirementFields) -> String {
    static QUANTITY: std::sync::LazyLock<regex::Regex> = std::sync::LazyLock::new(|| {
        regex::Regex::new(
            r"([+-]?\d+(?:\.\d+)?)\s*(毫秒|秒|分钟|小时|天|周|个月|年|次|条|人|元|%|％)",
        )
        .unwrap()
    });
    let quantities = |fields: &RequirementFields| {
        let mut by_unit = BTreeMap::<String, BTreeSet<String>>::new();
        for capture in QUANTITY.captures_iter(&business_text(fields)) {
            by_unit
                .entry(capture[2].to_owned())
                .or_default()
                .insert(capture[1].to_owned());
        }
        by_unit
    };
    let code = quantities(candidate);
    quantities(local)
        .into_iter()
        .filter_map(|(unit, values)| {
            let proposed = code.get(&unit)?;
            if values.len() != 1 || proposed.len() != 1 || &values == proposed {
                return None;
            }
            Some(format!(
                " 请核对数值（本地 {} {unit}，代码 {} {unit}）。",
                values.first()?,
                proposed.first()?
            ))
        })
        .take(3)
        .collect()
}

fn valid_candidate_tree(candidates: &[CandidateRequirement]) -> Result<(), String> {
    let mut by_key = BTreeMap::new();
    for candidate in candidates {
        let kind = normalize(&candidate.kind);
        if !matches!(kind.as_str(), "epic" | "feature" | "story")
            || candidate.key.trim().is_empty()
            || candidate.fields.title.trim().is_empty()
            || candidate.evidence_ids.is_empty()
            || candidate.evidence_ids.iter().any(|id| id.trim().is_empty())
            || candidate.evidence_ids.iter().collect::<BTreeSet<_>>().len()
                != candidate.evidence_ids.len()
            || candidate.fields.acceptance_criteria.len()
                != candidate.fields.acceptance_criteria_ids.len()
            || candidate
                .fields
                .acceptance_criteria_ids
                .iter()
                .any(|id| !valid_criterion_id(id))
            || candidate
                .fields
                .acceptance_criteria_ids
                .iter()
                .collect::<BTreeSet<_>>()
                .len()
                != candidate.fields.acceptance_criteria_ids.len()
            || by_key.insert(candidate.key.as_str(), candidate).is_some()
        {
            return Err("reverse_reconcile_candidate_invalid".into());
        }
    }
    for candidate in candidates {
        let kind = normalize(&candidate.kind);
        let expected_parent = match kind.as_str() {
            "epic" => None,
            "feature" => Some("epic"),
            "story" => Some("feature"),
            _ => unreachable!(),
        };
        match (expected_parent, candidate.parent_key.as_deref()) {
            (None, None) => (),
            (Some(expected), Some(parent))
                if by_key
                    .get(parent)
                    .is_some_and(|candidate| normalize(&candidate.kind) == expected) =>
            {
                ()
            }
            _ => return Err("reverse_reconcile_parent_invalid".into()),
        }
    }
    for candidate in candidates {
        let mut seen = BTreeSet::new();
        let mut cursor = Some(candidate.key.as_str());
        while let Some(key) = cursor {
            if !seen.insert(key) {
                return Err("reverse_reconcile_cycle".into());
            }
            cursor = by_key
                .get(key)
                .ok_or("reverse_reconcile_parent_missing")?
                .parent_key
                .as_deref();
        }
    }
    Ok(())
}

fn valid_local_tree(local: &[LocalRequirement]) -> Result<(), String> {
    let mut by_id = BTreeMap::new();
    for item in local {
        let kind = normalize(&item.kind);
        if item.entity_id.trim().is_empty()
            || !matches!(kind.as_str(), "epic" | "feature" | "story")
            || item.fields.title.trim().is_empty()
            || item.source_uri.trim().is_empty()
            || !valid_digest(&item.document_hash)
            || item.fields.acceptance_criteria.len() != item.fields.acceptance_criteria_ids.len()
            || item
                .fields
                .acceptance_criteria_ids
                .iter()
                .any(|id| !valid_criterion_id(id))
            || item
                .fields
                .acceptance_criteria_ids
                .iter()
                .collect::<BTreeSet<_>>()
                .len()
                != item.fields.acceptance_criteria_ids.len()
            || by_id.insert(item.entity_id.as_str(), item).is_some()
        {
            return Err("reverse_reconcile_local_invalid".into());
        }
    }
    for item in local {
        let expected_parent = match normalize(&item.kind).as_str() {
            "epic" => None,
            "feature" => Some("epic"),
            "story" => Some("feature"),
            _ => unreachable!(),
        };
        match (expected_parent, item.parent_id.as_deref()) {
            (None, None) => (),
            (Some(expected), Some(parent))
                if by_id
                    .get(parent)
                    .is_some_and(|parent| normalize(&parent.kind) == expected) =>
            {
                ()
            }
            _ => return Err("reverse_reconcile_local_parent_invalid".into()),
        }
    }
    Ok(())
}

fn ordered_candidates<'a>(
    candidates: &'a [CandidateRequirement],
) -> Result<Vec<&'a CandidateRequirement>, String> {
    valid_candidate_tree(candidates)?;
    let by_key: BTreeMap<_, _> = candidates
        .iter()
        .map(|candidate| (candidate.key.as_str(), candidate))
        .collect();
    let mut ordered = Vec::with_capacity(candidates.len());
    let mut included = BTreeSet::new();
    while ordered.len() < candidates.len() {
        let next: Vec<_> = candidates
            .iter()
            .filter(|candidate| {
                !included.contains(candidate.key.as_str())
                    && candidate
                        .parent_key
                        .as_deref()
                        .is_none_or(|parent| included.contains(parent))
            })
            .collect();
        if next.is_empty() {
            return Err("reverse_reconcile_cycle".into());
        }
        for candidate in next {
            included.insert(candidate.key.as_str());
            ordered.push(candidate);
        }
    }
    if ordered.len() != by_key.len() {
        return Err("reverse_reconcile_candidate_invalid".into());
    }
    Ok(ordered)
}

fn match_local<'a>(
    candidate: &CandidateRequirement,
    parent_entity_id: Option<&str>,
    local: &'a [LocalRequirement],
    previous: Option<&ConfirmedRequirement>,
) -> (MatchState, Option<&'a LocalRequirement>, f64, String) {
    let kind = normalize(&candidate.kind);
    if let Some(previous) = previous {
        if let Some(entity_id) = previous.entity_id.as_deref() {
            match local.iter().find(|item| item.entity_id == entity_id) {
                None => {
                    return (
                        MatchState::MissingPrior,
                        None,
                        1.0,
                        "previously linked requirement is absent; verify rename or deletion".into(),
                    )
                }
                Some(item)
                    if normalize(&item.kind) == kind
                        && item.parent_id.as_deref() == previous.parent_entity_id.as_deref() =>
                {
                    return (
                        MatchState::Exact,
                        Some(item),
                        1.0,
                        "previous user-confirmed entity mapping".into(),
                    )
                }
                Some(item) => {
                    return (
                        MatchState::Ambiguous,
                        Some(item),
                        1.0,
                        "previously linked entity changed kind or parent".into(),
                    )
                }
            }
        }
    }
    if candidate.parent_key.is_some() && parent_entity_id.is_none() {
        return (
            MatchState::ParentUnresolved,
            None,
            0.0,
            "parent has not been matched to an existing entity".into(),
        );
    }
    let candidates: Vec<_> = local
        .iter()
        .filter(|item| {
            normalize(&item.kind) == kind
                && (parent_entity_id.is_none() || item.parent_id.as_deref() == parent_entity_id)
        })
        .collect();
    let title = normalize(&candidate.fields.title);
    let exact: Vec<_> = candidates
        .iter()
        .copied()
        .filter(|item| normalize(&item.fields.title) == title)
        .collect();
    if exact.len() == 1 {
        return (
            MatchState::Exact,
            exact.first().copied(),
            1.0,
            "same requirement kind, title and parent".into(),
        );
    }
    if exact.len() > 1 {
        return (
            MatchState::Ambiguous,
            None,
            1.0,
            "multiple requirements have the same kind, title and parent".into(),
        );
    }
    let mut ranked: Vec<_> = candidates
        .into_iter()
        .map(|item| (similarity(&candidate.fields, &item.fields), item))
        .collect();
    ranked.sort_by(|left, right| right.0.total_cmp(&left.0));
    let Some((score, best)) = ranked.first().copied() else {
        return (
            MatchState::New,
            None,
            0.0,
            "no requirement with the same kind and parent".into(),
        );
    };
    if score >= 0.68 {
        if ranked.get(1).is_some_and(|second| score - second.0 < 0.12) {
            return (
                MatchState::Ambiguous,
                None,
                score,
                "similar requirements are not distinguishable".into(),
            );
        }
        return (
            MatchState::Similar,
            Some(best),
            score,
            "content similarity suggests a rename; user confirmation required".into(),
        );
    }
    for (similarity, item) in &mut ranked {
        *similarity = phrase_similarity(&candidate.fields, &item.fields);
    }
    ranked.sort_by(|left, right| right.0.total_cmp(&left.0));
    if let Some((best_score, best)) = ranked.first().copied().filter(|(score, _)| *score > 0.0) {
        if ranked
            .get(1)
            .is_some_and(|second| best_score - second.0 < 0.12)
        {
            return (
                MatchState::Ambiguous,
                None,
                best_score,
                "多条本地需求与候选的业务短语相近，请核实身份。".into(),
            );
        }
        return (
            MatchState::Similar,
            Some(best),
            best_score,
            "标题和业务描述中有多个相同短语，请核实是否为同一需求。".into(),
        );
    }
    (
        MatchState::New,
        None,
        score,
        "no sufficiently similar requirement with the same parent".into(),
    )
}

pub fn compare_requirements(
    candidates: &[CandidateRequirement],
    local: &[LocalRequirement],
    confirmed: &[ConfirmedRequirement],
) -> Result<Vec<RequirementComparison>, String> {
    compare_requirements_with_decisions(candidates, local, confirmed, &[])
}

pub fn compare_requirements_with_decisions(
    candidates: &[CandidateRequirement],
    local: &[LocalRequirement],
    confirmed: &[ConfirmedRequirement],
    decisions: &[ReconcileDecision],
) -> Result<Vec<RequirementComparison>, String> {
    validate_decisions(decisions)?;
    valid_local_tree(local)?;
    let mut latest_decisions = BTreeMap::<(String, String), &ReconcileDecision>::new();
    for decision in decisions {
        latest_decisions.insert(
            (decision.identity_id.clone(), decision.path.clone()),
            decision,
        );
    }
    let ordered = ordered_candidates(candidates)?;
    let confirmed_by_key: BTreeMap<_, _> = confirmed
        .iter()
        .map(|item| (item.candidate_anchor.as_str(), item))
        .collect();
    if confirmed_by_key.len() != confirmed.len() {
        return Err("reverse_reconcile_mapping_duplicate".into());
    }
    let mut mapping_ids = BTreeSet::new();
    let valid_confirmed_paths = all_requirement_field_paths();
    for item in confirmed {
        if item.mapping_id.trim().is_empty()
            || !valid_digest(&item.candidate_anchor)
            || !mapping_ids.insert(item.mapping_id.as_str())
            || !matches!(normalize(&item.kind).as_str(), "epic" | "feature" | "story")
            || item
                .confirmed_paths
                .iter()
                .any(|path| !valid_confirmed_paths.contains(path) && !valid_requirement_path(path))
            || item
                .criterion_mappings
                .iter()
                .any(|(candidate_id, local_id)| {
                    !valid_criterion_id(candidate_id)
                        || local_id
                            .as_ref()
                            .is_some_and(|local_id| !valid_criterion_id(local_id))
                })
            || item
                .criterion_mappings
                .values()
                .filter_map(Option::as_ref)
                .collect::<BTreeSet<_>>()
                .len()
                != item
                    .criterion_mappings
                    .values()
                    .filter(|value| value.is_some())
                    .count()
        {
            return Err("reverse_reconcile_mapping_invalid".into());
        }
    }
    let mut confirmed_by_entity = BTreeMap::<&str, &ConfirmedRequirement>::new();
    for item in confirmed {
        if let Some(entity_id) = item.entity_id.as_deref() {
            if confirmed_by_entity.insert(entity_id, item).is_some() {
                return Err("reverse_reconcile_mapping_duplicate".into());
            }
        }
    }
    let mut results = Vec::<RequirementComparison>::with_capacity(candidates.len());
    let mut used_local_entities = BTreeSet::<String>::new();
    let sibling_key = |candidate: &CandidateRequirement| {
        (
            candidate.parent_key.clone(),
            normalize(&candidate.kind),
            normalize(&candidate.fields.title),
        )
    };
    let mut siblings = BTreeMap::new();
    for candidate in &ordered {
        siblings
            .entry(sibling_key(candidate))
            .or_insert_with(Vec::new)
            .push(*candidate);
    }
    for candidate in ordered {
        let parent = candidate
            .parent_key
            .as_deref()
            .and_then(|key| results.iter().find(|item| item.candidate_key == key));
        let parent_entity_id = parent
            .filter(|item| item.match_state == MatchState::Exact.value())
            .and_then(|item| item.local_entity_id.clone());
        let suggested_parent = parent
            .filter(|item| item.match_state == MatchState::Similar.value())
            .and_then(|item| item.local_entity_id.as_deref());
        let parent_identity_id = parent.map(|item| item.identity_id.as_str());
        let candidate_anchor =
            candidate_anchor(&candidate.kind, parent_identity_id, &candidate.fields.title)?;
        let direct_baseline = confirmed_by_key.get(candidate_anchor.as_str()).copied();
        let (mut match_state, mut matched, mut score, mut reason) = match_local(
            candidate,
            parent_entity_id.as_deref().or(suggested_parent),
            local,
            direct_baseline,
        );
        let mut baseline = direct_baseline;
        if parent.is_some() && parent_entity_id.is_none() {
            if matches!(match_state, MatchState::Exact | MatchState::Similar) {
                match_state = MatchState::Similar;
                baseline = None;
                reason = "父项尚未核实，此处仅展示可能关联的本地需求。".into();
            } else if matches!(match_state, MatchState::New | MatchState::ParentUnresolved) {
                if parent.is_some_and(|item| item.match_state == MatchState::New.value())
                    && !local.iter().any(|item| {
                        normalize(&item.kind) == normalize(&candidate.kind)
                            && normalize(&item.fields.title) == normalize(&candidate.fields.title)
                    })
                {
                    match_state = MatchState::New;
                    reason = "父项为新增候选，预览时须同时接纳完整父链。".into();
                } else {
                    match_state = MatchState::ParentUnresolved;
                    reason = "待核实候选父项及本地归属后再决定。".into();
                }
            }
        }
        if direct_baseline.is_none() && match_state == MatchState::Exact {
            if let Some(entity_id) = matched.map(|item| item.entity_id.as_str()) {
                if let Some(previous) = confirmed_by_entity.get(entity_id).copied() {
                    if matched
                        .is_some_and(|item| normalize(&candidate.kind) != normalize(&item.kind))
                        || previous.parent_entity_id.as_deref() != parent_entity_id.as_deref()
                    {
                        match_state = MatchState::Ambiguous;
                        matched = None;
                        score = 1.0;
                        reason = "previously mapped requirement changed kind or parent".into();
                    } else {
                        baseline = Some(previous);
                        match_state = MatchState::Exact;
                        score = 1.0;
                        reason = "previously confirmed requirement identity still has the same kind and parent".into();
                    }
                }
            }
        }
        if baseline.is_none() && matches!(match_state, MatchState::New) {
            let mut missing_previous: Vec<_> = confirmed
                .iter()
                .filter(|previous| {
                    previous.entity_id.as_ref().is_some_and(|entity_id| {
                        !local.iter().any(|item| &item.entity_id == entity_id)
                    }) && normalize(&candidate.kind) == normalize(&previous.kind)
                        && previous.parent_entity_id.as_deref() == parent_entity_id.as_deref()
                })
                .map(|previous| {
                    (
                        similarity(&candidate.fields, &previous.code_fields),
                        previous,
                    )
                })
                .collect();
            missing_previous.sort_by(|left, right| right.0.total_cmp(&left.0));
            if let Some((best_score, previous)) = missing_previous.first().copied() {
                if best_score >= 0.68 {
                    baseline = Some(previous);
                    score = best_score;
                    if missing_previous
                        .get(1)
                        .is_some_and(|second| best_score - second.0 < 0.12)
                    {
                        match_state = MatchState::Ambiguous;
                        reason = "multiple previously mapped requirements resemble this candidate; verify identity before treating it as new".into();
                    } else {
                        match_state = MatchState::MissingPrior;
                        reason = "candidate resembles a previously mapped requirement whose local source is absent; verify rename or deletion".into();
                    }
                }
            }
        }
        if baseline.is_none() && matches!(match_state, MatchState::New) {
            let mut moved_previous: Vec<_> = confirmed
                .iter()
                .filter_map(|previous| {
                    let entity_id = previous.entity_id.as_deref()?;
                    let current = local.iter().find(|item| item.entity_id == entity_id)?;
                    if normalize(&candidate.kind) != normalize(&previous.kind)
                        || current.parent_id.as_deref() == parent_entity_id.as_deref()
                    {
                        return None;
                    }
                    Some((
                        similarity(&candidate.fields, &previous.code_fields),
                        previous,
                    ))
                })
                .collect();
            moved_previous.sort_by(|left, right| right.0.total_cmp(&left.0));
            if let Some((best_score, previous)) = moved_previous.first().copied() {
                if best_score >= 0.68 {
                    baseline = Some(previous);
                    match_state = MatchState::Ambiguous;
                    score = best_score;
                    reason = "candidate resembles a previously mapped requirement under a different parent; verify reparenting before creating another item".into();
                }
            }
        }
        let same_title = &siblings[&sibling_key(candidate)];
        let duplicated = same_title.len() > 1;
        if duplicated
            && (match_state == MatchState::New
                || (match_state == MatchState::Exact
                    && same_title
                        .iter()
                        .any(|item| item.fields != candidate.fields)))
        {
            match_state = MatchState::Ambiguous;
            matched = None;
            reason = "同一父项下存在同名候选，请先核实业务身份。".into();
        }
        if let Some(item) = matched.filter(|_| match_state == MatchState::Exact) {
            if !used_local_entities.insert(item.entity_id.clone()) {
                match_state = MatchState::Ambiguous;
                matched = None;
                reason = "multiple candidates resolve to the same local requirement".into();
            }
        }
        if let Some(item) = matched.filter(|_| match_state == MatchState::Similar) {
            reason.push_str(&format!(" 本地《{}》。", item.fields.title));
            reason.push_str(&rule_value_hint(&item.fields, &candidate.fields));
        }
        let separate_review = duplicated && match_state != MatchState::Exact;
        if separate_review {
            baseline = None;
        }
        let mapping_id = baseline.map(|item| item.mapping_id.clone());
        let identity_id = if separate_review {
            digest(format!("review\n{candidate_anchor}\n{}", candidate.key).as_bytes())
        } else {
            mapping_id
                .clone()
                .unwrap_or_else(|| candidate_anchor.clone())
        };
        let mut fields = matched
            .map(|matched| {
                compare_fields(&identity_id, &candidate.fields, &matched.fields, baseline)
            })
            .unwrap_or_default();
        for field in fields
            .iter_mut()
            .filter(|_| match_state == MatchState::Exact)
        {
            field.decision = matching_decision(
                &latest_decisions,
                &identity_id,
                &field.path,
                &field.difference_hash,
            );
        }
        let mut candidate_difference_hash =
            candidate_difference_hash(&identity_id, parent_identity_id, candidate);
        if let Some(item) = matched.filter(|_| match_state == MatchState::Similar) {
            candidate_difference_hash = digest(
                format!(
                    "proposal\n{candidate_difference_hash}\n{}\n{}",
                    item.entity_id, item.document_hash
                )
                .as_bytes(),
            );
        }
        let candidate_decision = matching_decision(
            &latest_decisions,
            &identity_id,
            "$candidate",
            &candidate_difference_hash,
        );
        let local_entity_id = if matches!(match_state, MatchState::Exact | MatchState::Similar) {
            matched.map(|matched| matched.entity_id.clone())
        } else {
            None
        };
        results.push(RequirementComparison {
            candidate_key: candidate.key.clone(),
            candidate_anchor,
            mapping_id,
            identity_id,
            kind: normalize(&candidate.kind),
            parent_key: candidate.parent_key.clone(),
            parent_entity_id,
            local_entity_id,
            local_source_uri: matched.map(|matched| matched.source_uri.clone()),
            local_document_hash: matched.map(|matched| matched.document_hash.clone()),
            match_state: match_state.value().into(),
            match_reason: reason,
            match_score: score,
            candidate_difference_hash,
            candidate_decision,
            fields,
            evidence_ids: candidate.evidence_ids.clone(),
        });
    }
    Ok(results)
}

fn candidate_difference_hash(
    mapping_id: &str,
    parent_mapping_id: Option<&str>,
    candidate: &CandidateRequirement,
) -> String {
    digest(
        json!({
            "version": 1,
            "mappingId": mapping_id,
            "parentMappingId": parent_mapping_id,
            "kind": normalize(&candidate.kind),
            "fields": &candidate.fields
        })
        .to_string()
        .as_bytes(),
    )
}

fn validate_decisions(decisions: &[ReconcileDecision]) -> Result<(), String> {
    for decision in decisions {
        if decision.identity_id.trim().is_empty()
            || !valid_digest(&decision.difference_hash)
            || decision.actor.trim().is_empty()
            || decision.decided_at <= 0
            || (!matches!(
                decision.path.as_str(),
                "$candidate" | "title" | "content" | "acceptanceCriteria"
            ) && !valid_requirement_path(&decision.path))
            || !matches!(
                decision.choice.as_str(),
                "keep_local" | "accept_code" | "manual_merge" | "defer" | "reject_candidate"
            )
            || (decision.choice == "manual_merge" && decision.selected_value.is_none())
            || (decision.choice != "manual_merge" && decision.selected_value.is_some())
            || (decision.path == "$candidate" && decision.choice == "manual_merge")
            || (decision.path == "$candidate"
                && !matches!(
                    decision.choice.as_str(),
                    "reject_candidate" | "defer" | "accept_code"
                ))
            || (decision.path != "$candidate" && decision.choice == "reject_candidate")
            || (decision.choice == "manual_merge"
                && !valid_selected_value(&decision.path, decision.selected_value.as_ref().unwrap()))
        {
            return Err("reverse_reconcile_decision_invalid".into());
        }
    }
    Ok(())
}

fn valid_digest(value: &str) -> bool {
    value
        .strip_prefix("sha256:")
        .is_some_and(|hex| hex.len() == 64 && hex.bytes().all(|byte| byte.is_ascii_hexdigit()))
}

fn valid_selected_value(path: &str, value: &Value) -> bool {
    match path {
        "title" | "content" => value.is_string(),
        "acceptanceCriteria" => value
            .as_array()
            .is_some_and(|values| values.iter().all(Value::is_string)),
        path if path.starts_with("acceptanceCriteria:") => value.is_string(),
        _ => false,
    }
}

fn matching_decision(
    decisions: &BTreeMap<(String, String), &ReconcileDecision>,
    mapping_id: &str,
    path: &str,
    difference_hash: &str,
) -> Option<String> {
    decisions
        .get(&(mapping_id.to_owned(), path.to_owned()))
        .filter(|decision| decision.difference_hash == difference_hash)
        .map(|decision| decision.choice.clone())
}

#[cfg(test)]
mod tests {
    use super::*;

    fn fields(title: &str, content: &str, criteria: &[&str]) -> RequirementFields {
        RequirementFields {
            title: title.into(),
            content: content.into(),
            acceptance_criteria: criteria.iter().map(|item| (*item).into()).collect(),
            acceptance_criteria_ids: (1..=criteria.len())
                .map(|index| format!("AC-TEST-{index:02}"))
                .collect(),
        }
    }

    fn candidate(key: &str, kind: &str, parent: Option<&str>, title: &str) -> CandidateRequirement {
        CandidateRequirement {
            key: key.into(),
            kind: kind.into(),
            parent_key: parent.map(str::to_owned),
            fields: fields(title, "user sees the result", &["AC-01 result appears"]),
            evidence_ids: vec!["ev-1".into()],
        }
    }

    fn local(entity_id: &str, kind: &str, parent: Option<&str>, title: &str) -> LocalRequirement {
        LocalRequirement {
            entity_id: entity_id.into(),
            kind: kind.into(),
            parent_id: parent.map(str::to_owned),
            source_uri: format!("docs/Plan/{entity_id}.md"),
            document_hash: digest(entity_id.as_bytes()),
            fields: fields(title, "user sees the result", &["AC-01 result appears"]),
        }
    }

    #[test]
    fn three_way_comparison_preserves_local_only_and_surfaces_real_conflicts() {
        let base = json!("24 hours");
        assert_eq!(
            state(
                Some(&base),
                Some(&base),
                &json!("24 hours"),
                &json!("6 hours")
            ),
            "code_only"
        );
        assert_eq!(
            state(
                Some(&base),
                Some(&base),
                &json!("12 hours"),
                &json!("24 hours")
            ),
            "local_only"
        );
        assert_eq!(
            state(
                Some(&base),
                Some(&base),
                &json!("12 hours"),
                &json!("6 hours")
            ),
            "conflict"
        );
        assert_eq!(
            state(
                Some(&base),
                Some(&base),
                &json!("6 hours"),
                &json!("6 hours")
            ),
            "converged"
        );
        assert_eq!(
            state(None, None, &json!("12 hours"), &json!("6 hours")),
            "no_baseline_conflict"
        );
    }

    #[test]
    fn field_baselines_apply_only_to_explicitly_confirmed_paths() {
        let baseline = fields("Manage bookings", "baseline content", &["AC-01 baseline"]);
        let confirmed = vec![ConfirmedRequirement {
            mapping_id: "mapping-epic-1".into(),
            candidate_anchor: candidate_anchor("epic", None, "Manage bookings").unwrap(),
            kind: "epic".into(),
            entity_id: Some("EPIC-001".into()),
            parent_entity_id: None,
            code_fields: baseline.clone(),
            local_fields: baseline,
            confirmed_paths: BTreeSet::from(["content".into()]),
            criterion_mappings: BTreeMap::new(),
        }];
        let mut candidate = candidate("e", "epic", None, "Manage bookings");
        candidate.fields.content = "code update".into();
        candidate.fields.acceptance_criteria = vec!["AC-01 from code".into()];
        candidate.fields.acceptance_criteria_ids = vec!["AC-TEST-01".into()];
        let mut local = local("EPIC-001", "epic", None, "Manage bookings");
        local.fields.content = "baseline content".into();
        local.fields.acceptance_criteria = vec!["AC-01 local update".into()];
        local.fields.acceptance_criteria_ids = vec!["AC-TEST-01".into()];

        let compared =
            compare_requirements(&[candidate.clone()], &[local.clone()], &confirmed).unwrap();
        let content = compared[0]
            .fields
            .iter()
            .find(|field| field.path == "content")
            .unwrap();
        let acceptance = compared[0]
            .fields
            .iter()
            .find(|field| field.path == "acceptanceCriteria:AC-TEST-01")
            .unwrap();
        assert_eq!(content.state, "code_only");
        assert!(content.baseline_code.is_some());
        assert_eq!(acceptance.state, "no_baseline_conflict");
        assert!(acceptance.baseline_code.is_none());
        assert!(acceptance.baseline_local.is_none());

        local.fields.content = "local update".into();
        let conflicted = compare_requirements(&[candidate], &[local], &confirmed).unwrap();
        assert_eq!(
            conflicted[0]
                .fields
                .iter()
                .find(|field| field.path == "content")
                .unwrap()
                .state,
            "conflict"
        );
    }

    #[test]
    fn criterion_mapping_preserves_rejected_addition_and_blocks_missing_local_condition() {
        let code = fields("Story", "Content", &["condition from code"]);
        let mut baseline = ConfirmedRequirement {
            mapping_id: "mapping-1".into(),
            candidate_anchor: candidate_anchor("story", None, "Story").unwrap(),
            kind: "story".into(),
            entity_id: Some("STORY-001".into()),
            parent_entity_id: Some("FEAT-001".into()),
            code_fields: code.clone(),
            local_fields: fields("Story", "Content", &[]),
            confirmed_paths: BTreeSet::from(["acceptanceCriteria:AC-TEST-01".into()]),
            criterion_mappings: BTreeMap::from([("AC-TEST-01".into(), None)]),
        };
        let comparisons =
            compare_fields("mapping-1", &code, &baseline.local_fields, Some(&baseline));
        let condition = comparisons
            .iter()
            .find(|field| field.path == "acceptanceCriteria:AC-TEST-01")
            .unwrap();
        assert_eq!(condition.state, "same");
        assert_eq!(condition.baseline_local, Some(Value::Null));

        let changed = fields("Story", "Content", &["updated condition from code"]);
        let changed_comparisons = compare_fields(
            "mapping-1",
            &changed,
            &baseline.local_fields,
            Some(&baseline),
        );
        assert_eq!(
            changed_comparisons
                .iter()
                .find(|field| field.path == "acceptanceCriteria:AC-TEST-01")
                .unwrap()
                .state,
            "code_only"
        );

        baseline
            .criterion_mappings
            .insert("AC-TEST-01".into(), Some("AC-STORY-001-01".into()));
        let missing_comparisons = compare_fields(
            "mapping-1",
            &changed,
            &baseline.local_fields,
            Some(&baseline),
        );
        assert_eq!(
            missing_comparisons
                .iter()
                .find(|field| field.path == "acceptanceCriteria:AC-TEST-01")
                .unwrap()
                .state,
            "ambiguous"
        );
    }

    #[test]
    fn legacy_group_baseline_matches_changed_criterion_through_original_local_id() {
        let code = fields("Story", "Content", &["old criterion"]);
        let mut baseline_local = fields("Story", "Content", &["AC-STORY-001-01：old criterion"]);
        baseline_local.acceptance_criteria_ids = vec!["AC-STORY-001-01".into()];
        let baseline = ConfirmedRequirement {
            mapping_id: "mapping-1".into(),
            candidate_anchor: candidate_anchor("story", None, "Story").unwrap(),
            kind: "story".into(),
            entity_id: Some("STORY-001".into()),
            parent_entity_id: Some("FEAT-001".into()),
            code_fields: code,
            local_fields: baseline_local.clone(),
            confirmed_paths: all_requirement_field_paths(),
            criterion_mappings: BTreeMap::new(),
        };
        let changed = fields("Story", "Content", &["new criterion"]);
        let comparisons = compare_fields("mapping-1", &changed, &baseline_local, Some(&baseline));
        let condition = comparisons
            .iter()
            .find(|field| field.path == "acceptanceCriteria:AC-TEST-01")
            .unwrap();
        assert_eq!(condition.state, "code_only");
        assert_eq!(condition.local, json!("AC-STORY-001-01：old criterion"));

        let missing_local = fields("Story", "Content", &[]);
        let missing_comparisons =
            compare_fields("mapping-1", &changed, &missing_local, Some(&baseline));
        let missing_condition = missing_comparisons
            .iter()
            .find(|field| field.path == "acceptanceCriteria:AC-TEST-01")
            .unwrap();
        assert_eq!(missing_condition.state, "ambiguous");
    }

    #[test]
    fn duplicate_candidate_mappings_are_ambiguous() {
        let mut code = fields("Story", "Content", &["first", "second"]);
        code.acceptance_criteria_ids = vec!["AC-CODE-01".into(), "AC-CODE-02".into()];
        let mut local = fields("Story", "Content", &["first"]);
        local.acceptance_criteria_ids = vec!["AC-STORY-001-01".into()];
        let baseline = ConfirmedRequirement {
            mapping_id: "mapping-1".into(),
            candidate_anchor: candidate_anchor("story", None, "Story").unwrap(),
            kind: "story".into(),
            entity_id: Some("STORY-001".into()),
            parent_entity_id: Some("FEAT-001".into()),
            code_fields: code.clone(),
            local_fields: local.clone(),
            confirmed_paths: BTreeSet::from(["acceptanceCriteria".into()]),
            criterion_mappings: BTreeMap::from([
                ("AC-CODE-01".into(), Some("AC-STORY-001-01".into())),
                ("AC-CODE-02".into(), Some("AC-STORY-001-01".into())),
            ]),
        };

        let comparisons = compare_fields("mapping-1", &code, &local, Some(&baseline));
        assert!(comparisons
            .iter()
            .filter(|field| field.path.starts_with("acceptanceCriteria:AC-CODE-"))
            .all(|field| field.state == "ambiguous"));
    }

    #[test]
    fn criterion_differences_are_isolated_and_repeated_runs_match_written_criteria() {
        let mut candidate_story = candidate("S1", "story", Some("F1"), "Pay balance");
        candidate_story.fields.acceptance_criteria = vec![
            "Given a balance; When paid; Then payment is recorded".into(),
            "Given an invalid card; When submitted; Then payment is rejected".into(),
        ];
        candidate_story.fields.acceptance_criteria_ids =
            vec!["AC-CODE-01".into(), "AC-CODE-02".into()];
        let mut local_story = local("STORY-001", "story", Some("FEAT-001"), "Pay balance");
        local_story.fields.acceptance_criteria = vec![
            "AC-STORY-001-01：Given a balance; When paid; Then payment is recorded".into(),
            "AC-STORY-001-02：Manual support exception remains visible".into(),
        ];
        local_story.fields.acceptance_criteria_ids =
            vec!["AC-STORY-001-01".into(), "AC-STORY-001-02".into()];

        let candidates = vec![
            candidate("E1", "epic", None, "Payments"),
            candidate("F1", "feature", Some("E1"), "Payment processing"),
            candidate_story.clone(),
        ];
        let locals = vec![
            local("EPIC-001", "epic", None, "Payments"),
            local(
                "FEAT-001",
                "feature",
                Some("EPIC-001"),
                "Payment processing",
            ),
            local_story.clone(),
        ];
        let compared = compare_requirements(&candidates, &locals, &[]).unwrap();
        let existing = compared[2]
            .fields
            .iter()
            .find(|field| field.path == "acceptanceCriteria:AC-CODE-01")
            .unwrap();
        let addition = compared[2]
            .fields
            .iter()
            .find(|field| field.path == "acceptanceCriteria:AC-CODE-02")
            .unwrap();
        let manual = compared[2]
            .fields
            .iter()
            .find(|field| field.path == "acceptanceCriteria:local:AC-STORY-001-02")
            .unwrap();
        assert_eq!(existing.state, "same");
        assert_eq!(addition.state, "code_only");
        assert_eq!(addition.local, Value::Null);
        assert_eq!(manual.state, "local_only");

        local_story.fields.acceptance_criteria.push(
            "AC-STORY-001-03：Given an invalid card; When submitted; Then payment is rejected"
                .into(),
        );
        local_story
            .fields
            .acceptance_criteria_ids
            .push("AC-STORY-001-03".into());
        let mut repeated_locals = locals;
        repeated_locals[2] = local_story;
        let repeated = compare_requirements(&candidates, &repeated_locals, &[]).unwrap();
        assert!(repeated[2]
            .fields
            .iter()
            .find(|field| field.path == "acceptanceCriteria:AC-CODE-02")
            .is_some_and(|field| field.state == "same"));
        assert_eq!(
            repeated[2]
                .fields
                .iter()
                .filter(|field| field.path == "acceptanceCriteria:AC-CODE-02")
                .count(),
            1
        );
    }

    #[test]
    fn legacy_mapping_without_confirmed_paths_keeps_its_existing_baseline() {
        let mut legacy = serde_json::to_value(ConfirmedRequirement {
            mapping_id: "mapping-epic-1".into(),
            candidate_anchor: candidate_anchor("epic", None, "Manage bookings").unwrap(),
            kind: "epic".into(),
            entity_id: Some("EPIC-001".into()),
            parent_entity_id: None,
            code_fields: fields("Manage bookings", "baseline content", &["AC-01 baseline"]),
            local_fields: fields("Manage bookings", "baseline content", &["AC-01 baseline"]),
            confirmed_paths: BTreeSet::new(),
            criterion_mappings: BTreeMap::new(),
        })
        .unwrap();
        legacy.as_object_mut().unwrap().remove("confirmedPaths");
        let loaded: ConfirmedRequirement = serde_json::from_value(legacy).unwrap();
        assert_eq!(loaded.confirmed_paths, all_requirement_field_paths());
    }

    #[test]
    fn same_title_parent_and_kind_reuses_the_existing_entity() {
        let candidates = vec![
            candidate("e", "epic", None, "Manage bookings"),
            candidate("f", "feature", Some("e"), "Change booking"),
            candidate("s", "story", Some("f"), "Reschedule booking"),
        ];
        let local = vec![
            local("EPIC-001", "epic", None, "Manage bookings"),
            local("FEAT-001", "feature", Some("EPIC-001"), "Change booking"),
            local("STORY-001", "story", Some("FEAT-001"), "Reschedule booking"),
        ];
        let compared = compare_requirements(&candidates, &local, &[]).unwrap();
        assert_eq!(compared.len(), 3);
        assert_eq!(compared[2].local_entity_id.as_deref(), Some("STORY-001"));
        assert_eq!(compared[2].match_state, "matched");
        assert!(compared[2].fields.iter().all(|field| field.state == "same"));
    }

    #[test]
    fn possible_rename_is_not_automatically_created_or_reused() {
        let candidates = vec![candidate("e", "epic", None, "Manage scheduled bookings")];
        let local = vec![local("EPIC-001", "epic", None, "Manage bookings")];
        let compared = compare_requirements(&candidates, &local, &[]).unwrap();
        assert_eq!(compared[0].match_state, "possible_rename");
        assert_eq!(compared[0].local_entity_id.as_deref(), Some("EPIC-001"));
    }

    #[test]
    fn phrases_suggest_a_read_only_chain_and_expose_rule_differences() {
        let mut candidates = vec![
            candidate("e", "epic", None, "管理工作区文件迁移"),
            candidate("f", "feature", Some("e"), "批量导出工作区文件"),
            candidate("s", "story", Some("f"), "下载已生成的归档文件"),
        ];
        candidates[0].fields.content =
            json!({"actor":"管理员","outcome":"管理工作区文件迁移"}).to_string();
        candidates[1].fields.content = json!({"value":"将工作区内的文件批量打包"}).to_string();
        candidates[2].fields.content =
            json!({"goal":"下载工作区的归档文件","rules":["下载链接保留 36 小时"]}).to_string();
        let mut tree = vec![
            local("EPIC-001", "epic", None, "工作区资料管理"),
            local("FEAT-001", "feature", Some("EPIC-001"), "工作区文件导出"),
            local(
                "STORY-001",
                "story",
                Some("FEAT-001"),
                "下载已生成的归档文件",
            ),
        ];
        tree[0].fields.content = "管理员可以转移工作区资料，个人设置不随项目迁移。".into();
        tree[1].fields.content = "管理员可以把工作区内的资料打包为归档文件。".into();
        tree[2].fields.content = "管理员下载导出的归档文件，下载链接保留 9 小时。".into();
        let review = compare_requirements(&candidates, &tree, &[]).unwrap();
        assert!(review.iter().all(|item| {
            item.match_state == "possible_rename"
                && item.mapping_id.is_none()
                && item.parent_entity_id.is_none()
        }));
        let story = &review[2];
        assert_eq!(story.local_entity_id.as_deref(), Some("STORY-001"));
        assert!(story.match_reason.contains("9 小时"));
        assert!(story.match_reason.contains("36 小时"));
        let content = story
            .fields
            .iter()
            .find(|field| field.path == "content")
            .unwrap();
        assert_eq!(content.state, "no_baseline_conflict");
        assert_eq!(content.local, json!(tree[2].fields.content));
        let mut decision = ReconcileDecision {
            identity_id: story.identity_id.clone(),
            path: "content".into(),
            difference_hash: content.difference_hash.clone(),
            choice: "accept_code".into(),
            selected_value: None,
            actor: "reviewer".into(),
            decided_at: 10,
        };
        assert!(!story.allows_decision(&decision));
        decision.path = "$candidate".into();
        decision.difference_hash = story.candidate_difference_hash.clone();
        assert!(!story.allows_decision(&decision));
        decision.choice = "reject_candidate".into();
        assert!(story.allows_decision(&decision));
        tree[2].document_hash = digest(b"changed");
        let revised =
            compare_requirements_with_decisions(&candidates, &tree, &[], &[decision]).unwrap();
        assert!(revised[2].candidate_decision.is_none());
    }

    #[test]
    fn ambiguous_phrases_and_unrelated_children_do_not_resolve_a_target() {
        let mut proposal = candidate("e", "epic", None, "导出工作区资料");
        proposal.fields.content = json!({"actor":"管理员","outcome":"备份项目资料"}).to_string();
        let mut first = local("EPIC-001", "epic", None, "工作区资料备份");
        first.fields.content = "管理员执行资料备份，支持增量处理。".into();
        let mut second = first.clone();
        second.entity_id = "EPIC-002".into();
        second.fields.title = "工作区资料备份副本".into();
        let child = candidate("f", "feature", Some("e"), "导出备份");
        let review = compare_requirements(&[proposal, child], &[first, second], &[]).unwrap();
        assert_eq!(review[0].match_state, "ambiguous");
        assert_eq!(review[1].match_state, "parent_unresolved");
        assert!(review.iter().all(|item| item.local_entity_id.is_none()));
        assert_eq!(
            phrase_similarity(
                &fields("管理订阅计划", "用户可以购买会员", &[]),
                &fields("管理会议记录", "管理员可以整理笔记", &[])
            ),
            0.0
        );
    }

    #[test]
    fn manual_notes_do_not_influence_suggestions_or_rule_hints() {
        let mut local = fields("备份资料", "", &[]);
        local.content = "## 人工备注\n管理员可下载工作区文件并在 9 小时后重复执行导出。".into();
        let mut candidate = fields("导出工作区资料", "管理员整理工作区资料。", &[]);
        candidate.content =
            json!({"actor":"管理员","goal":"导出工作区文件","rules":["窗口为 36 小时"]})
                .to_string();
        assert_eq!(phrase_similarity(&candidate, &local), 0.0);
        assert!(rule_value_hint(&local, &candidate).is_empty());
    }

    #[test]
    fn suggestion_never_inherits_a_confirmed_mapping_or_reserves_its_entity() {
        let original = local("EPIC-001", "epic", None, "Manage bookings");
        let confirmed = ConfirmedRequirement {
            mapping_id: "mapping-1".into(),
            candidate_anchor: candidate_anchor("epic", None, &original.fields.title).unwrap(),
            kind: "epic".into(),
            entity_id: Some(original.entity_id.clone()),
            parent_entity_id: None,
            code_fields: original.fields.clone(),
            local_fields: original.fields.clone(),
            confirmed_paths: all_requirement_field_paths(),
            criterion_mappings: BTreeMap::new(),
        };
        let candidates = vec![
            candidate("new", "epic", None, "Manage scheduled bookings"),
            candidate("old", "epic", None, "Manage bookings"),
        ];
        let review = compare_requirements(&candidates, &[original], &[confirmed]).unwrap();
        assert_eq!(review[0].match_state, "possible_rename");
        assert!(review[0].mapping_id.is_none());
        assert!(review[0]
            .fields
            .iter()
            .all(|field| field.baseline_local.is_none()));
        assert_eq!(review[1].match_state, "matched");
        assert_eq!(review[1].mapping_id.as_deref(), Some("mapping-1"));
    }

    #[test]
    fn an_empty_tree_can_review_all_three_levels_for_creation() {
        let candidates = vec![
            candidate("e", "epic", None, "工作区资料管理"),
            candidate("f", "feature", Some("e"), "资料归档"),
            candidate("s", "story", Some("f"), "下载归档文件"),
        ];
        let review = compare_requirements(&candidates, &[], &[]).unwrap();
        assert!(review.iter().all(|item| {
            item.match_state == "unmatched_candidate"
                && item.parent_entity_id.is_none()
                && item.local_entity_id.is_none()
        }));
        assert_eq!(review[2].parent_key.as_deref(), Some("f"));
    }

    #[test]
    fn previously_mapped_but_missing_entity_is_not_recreated() {
        let candidates = vec![candidate("e", "epic", None, "Manage bookings")];
        let candidate_anchor = candidate_anchor("epic", None, "Manage bookings").unwrap();
        let confirmed = vec![ConfirmedRequirement {
            mapping_id: "mapping-1".into(),
            candidate_anchor,
            kind: "epic".into(),
            entity_id: Some("EPIC-001".into()),
            parent_entity_id: None,
            code_fields: fields(
                "Manage bookings",
                "user sees the result",
                &["AC-01 result appears"],
            ),
            local_fields: fields(
                "Manage bookings",
                "user sees the result",
                &["AC-01 result appears"],
            ),
            confirmed_paths: all_requirement_field_paths(),
            criterion_mappings: BTreeMap::new(),
        }];
        let compared = compare_requirements(&candidates, &[], &confirmed).unwrap();
        assert_eq!(compared[0].match_state, "previously_linked_source_missing");
        assert!(compared[0].local_entity_id.is_none());
    }

    #[test]
    fn renamed_candidate_reuses_confirmed_mapping_and_three_way_baseline() {
        let old_title = "Manage bookings";
        let old_anchor = candidate_anchor("epic", None, old_title).unwrap();
        let mut local = local("EPIC-001", "epic", None, "Manage scheduled bookings");
        local.fields.content = "users manage scheduled bookings".into();
        let confirmed = vec![ConfirmedRequirement {
            mapping_id: "mapping-epic-1".into(),
            candidate_anchor: old_anchor,
            kind: "epic".into(),
            entity_id: Some("EPIC-001".into()),
            parent_entity_id: None,
            code_fields: fields(
                old_title,
                "users manage bookings",
                &["AC-01 result appears"],
            ),
            local_fields: fields(
                old_title,
                "users manage bookings",
                &["AC-01 result appears"],
            ),
            confirmed_paths: all_requirement_field_paths(),
            criterion_mappings: BTreeMap::new(),
        }];
        let mut candidate = candidate("e", "epic", None, "Manage scheduled bookings");
        candidate.fields.content = "users manage scheduled bookings".into();
        let compared = compare_requirements(&[candidate], &[local], &confirmed).unwrap();
        assert_eq!(compared[0].mapping_id.as_deref(), Some("mapping-epic-1"));
        assert_eq!(compared[0].identity_id, "mapping-epic-1");
        assert_eq!(compared[0].local_entity_id.as_deref(), Some("EPIC-001"));
        assert_eq!(compared[0].match_state, "matched");
        assert_eq!(
            compared[0]
                .fields
                .iter()
                .find(|field| field.path == "content")
                .unwrap()
                .state,
            "converged"
        );
    }

    #[test]
    fn decisions_apply_only_to_the_same_field_difference() {
        let baseline_fields = fields(
            "Manage bookings",
            "users manage bookings",
            &["AC-01 result appears"],
        );
        let confirmed = vec![ConfirmedRequirement {
            mapping_id: "mapping-epic-1".into(),
            candidate_anchor: candidate_anchor("epic", None, "Manage bookings").unwrap(),
            kind: "epic".into(),
            entity_id: Some("EPIC-001".into()),
            parent_entity_id: None,
            code_fields: baseline_fields.clone(),
            local_fields: baseline_fields,
            confirmed_paths: all_requirement_field_paths(),
            criterion_mappings: BTreeMap::new(),
        }];
        let mut candidate = candidate("e", "epic", None, "Manage bookings");
        candidate.fields.content = "users manage scheduled bookings".into();
        let local = vec![local("EPIC-001", "epic", None, "Manage bookings")];
        let initial = compare_requirements(&[candidate.clone()], &local, &confirmed).unwrap();
        let content_difference = initial[0]
            .fields
            .iter()
            .find(|field| field.path == "content")
            .unwrap();
        let decision = ReconcileDecision {
            identity_id: initial[0].identity_id.clone(),
            path: "content".into(),
            difference_hash: content_difference.difference_hash.clone(),
            choice: "keep_local".into(),
            selected_value: None,
            actor: "reviewer-1".into(),
            decided_at: 100,
        };
        let decided = compare_requirements_with_decisions(
            &[candidate.clone()],
            &local,
            &confirmed,
            &[decision.clone()],
        )
        .unwrap();
        assert_eq!(
            decided[0]
                .fields
                .iter()
                .find(|field| field.path == "content")
                .unwrap()
                .decision
                .as_deref(),
            Some("keep_local")
        );

        candidate.fields.content = "users manage calendar bookings".into();
        let changed =
            compare_requirements_with_decisions(&[candidate], &local, &confirmed, &[decision])
                .unwrap();
        assert!(changed[0]
            .fields
            .iter()
            .find(|field| field.path == "content")
            .unwrap()
            .decision
            .is_none());
    }

    #[test]
    fn duplicate_candidates_cannot_reuse_one_local_requirement() {
        let candidates = vec![
            candidate("e1", "epic", None, "Manage bookings"),
            candidate("e2", "epic", None, "Manage bookings"),
        ];
        let local = vec![local("EPIC-001", "epic", None, "Manage bookings")];
        let compared = compare_requirements(&candidates, &local, &[]).unwrap();
        assert_eq!(compared[0].match_state, "matched");
        assert_eq!(compared[1].match_state, "ambiguous");
        assert!(compared[1].local_entity_id.is_none());
        assert_ne!(compared[0].identity_id, compared[1].identity_id);
    }

    #[test]
    fn duplicate_proposals_cannot_share_a_creation_or_conflicting_update() {
        let mut candidates = vec![
            candidate("e1", "epic", None, "资料归档"),
            candidate("e2", "epic", None, "资料归档"),
        ];
        let added = compare_requirements(&candidates, &[], &[]).unwrap();
        assert!(added.iter().all(|item| item.match_state == "ambiguous"));
        assert_ne!(added[0].identity_id, added[1].identity_id);
        candidates[1].fields.content = "另一个归档流程".into();
        let tree = [local("EPIC-001", "epic", None, "资料归档")];
        let updated = compare_requirements(&candidates, &tree, &[]).unwrap();
        assert!(updated.iter().all(|item| item.match_state == "ambiguous"));
        assert_ne!(updated[0].identity_id, updated[1].identity_id);
    }

    #[test]
    fn candidate_tree_requires_real_unique_parents() {
        let invalid = vec![
            candidate("e", "epic", None, "Business goal"),
            candidate("f", "feature", Some("missing"), "Complete ability"),
        ];
        assert!(valid_candidate_tree(&invalid).is_err());
        let duplicate = vec![
            candidate("e", "epic", None, "Business goal"),
            candidate("e", "epic", None, "Another goal"),
        ];
        assert!(valid_candidate_tree(&duplicate).is_err());
    }

    #[test]
    fn local_requirements_reads_complete_tree_and_keeps_original_document_hash() {
        let root =
            std::env::temp_dir().join(format!("reverse-reconcile-local-{}", uuid::Uuid::new_v4()));
        for (kind, id, parent, title, body) in [
            ("Epic", "EPIC-001", "", "Booking", "- 目标用户与价值：用户管理活动预约。\n- 范围与边界：创建、改期、取消。"),
            ("Feature", "FEAT-001", "EPIC-001", "Manage booking", "- 目标用户与价值：用户修改预约。\n- 范围与边界：改期现有预约。"),
            ("Story", "STORY-001", "FEAT-001", "Reschedule", "作为用户，我可以改期，以便修正安排。\n\n## 用户价值\n减少人工联系。\n\n## 验收标准\n- AC-STORY-001-01：已登录用户可以提交改期并看到新时间。"),
        ] {
            let directory = root.join(format!("docs/Plan/{kind}"));
            std::fs::create_dir_all(&directory).unwrap();
            std::fs::write(
                directory.join(format!("{id}.md")),
                format!("---\nid: {id}\ntype: {}\ntitle: \"{title}\"\n{}---\n\n# {id}: {title}\n\n{body}\n", kind.to_lowercase(), if parent.is_empty() { String::new() } else { format!("parent: {parent}\n") }),
            )
            .unwrap();
        }

        let local = local_requirements(&root).unwrap();
        assert_eq!(local.len(), 3);
        let story = local
            .iter()
            .find(|item| item.entity_id == "STORY-001")
            .unwrap();
        assert_eq!(story.kind, "story");
        assert_eq!(story.parent_id.as_deref(), Some("FEAT-001"));
        assert_eq!(story.source_uri, "docs/Plan/Story/STORY-001.md");
        assert!(story.fields.content.contains("减少人工联系"));
        assert_eq!(
            story.fields.acceptance_criteria,
            vec!["- AC-STORY-001-01：已登录用户可以提交改期并看到新时间。"]
        );
        assert_eq!(
            story.document_hash,
            crate::commands::projects::document_hash(
                &std::fs::read_to_string(root.join("docs/Plan/Story/STORY-001.md")).unwrap()
            )
        );
        std::fs::remove_dir_all(root).unwrap();
    }

    #[test]
    fn missing_plan_directory_is_an_explicit_empty_tree() {
        let root =
            std::env::temp_dir().join(format!("reverse-reconcile-empty-{}", uuid::Uuid::new_v4()));
        std::fs::create_dir_all(&root).unwrap();
        assert!(local_requirements(&root).unwrap().is_empty());
        std::fs::remove_dir_all(root).unwrap();
    }

    #[test]
    fn child_mapping_requires_confirmed_parent_matching_the_local_tree() {
        let root =
            std::env::temp_dir().join(format!("reverse-reconcile-parent-{}", uuid::Uuid::new_v4()));
        for (kind, id, parent, title) in [
            ("Epic", "EPIC-001", "", "Booking"),
            ("Epic", "EPIC-002", "", "Scheduling"),
            ("Feature", "FEAT-001", "EPIC-001", "Change booking"),
        ] {
            let directory = root.join(format!("docs/Plan/{kind}"));
            std::fs::create_dir_all(&directory).unwrap();
            let parent_line = if parent.is_empty() {
                String::new()
            } else {
                format!("parent: {parent}\n")
            };
            std::fs::write(
                directory.join(format!("{id}.md")),
                format!(
                    "---\nid: {id}\ntype: {}\ntitle: {title}\n{parent_line}---\n\n# {id}: {title}\n\n- 目标用户与价值：用户完成任务。\n",
                    kind.to_lowercase()
                ),
            )
            .unwrap();
        }

        let empty = read_ledger(&root).unwrap();
        let epic_one = confirm_mapping(
            &root,
            &empty.hash,
            &candidate("E1", "epic", None, "Booking"),
            None,
            "EPIC-001",
        )
        .unwrap();
        let epic_two = confirm_mapping(
            &root,
            &epic_one.hash,
            &candidate("E2", "epic", None, "Scheduling"),
            None,
            "EPIC-002",
        )
        .unwrap();
        let feature = candidate("F1", "feature", Some("E1"), "Change booking");
        let wrong_parent_identity = epic_two
            .mappings
            .iter()
            .find(|mapping| mapping.entity_id.as_deref() == Some("EPIC-002"))
            .unwrap()
            .mapping_id
            .clone();
        assert_eq!(
            confirm_mapping(
                &root,
                &epic_two.hash,
                &feature,
                Some(&wrong_parent_identity),
                "FEAT-001"
            )
            .unwrap_err(),
            "reverse_reconcile_parent_mapping_mismatch"
        );

        let correct_parent_identity = epic_two
            .mappings
            .iter()
            .find(|mapping| mapping.entity_id.as_deref() == Some("EPIC-001"))
            .unwrap()
            .mapping_id
            .clone();
        let confirmed = confirm_mapping(
            &root,
            &epic_two.hash,
            &feature,
            Some(&correct_parent_identity),
            "FEAT-001",
        )
        .unwrap();
        assert_eq!(confirmed.mappings.len(), 3);
        assert!(confirmed
            .mappings
            .iter()
            .any(|mapping| mapping.entity_id.as_deref() == Some("FEAT-001")
                && mapping.parent_entity_id.as_deref() == Some("EPIC-001")));
        std::fs::remove_dir_all(root).unwrap();
    }

    #[test]
    fn candidate_projection_requires_resolved_evidence_and_story_acceptance() {
        let candidate = json!({
            "kind":"requirements_candidate","schemaVersion":1,
            "evidenceRefs":[{"id":"ev-1","path":"src/booking.rs","startLine":1,"endLine":10}],
            "epics":[{"id":"E1","title":"Booking","actor":"attendee","outcome":"Manage booking","scope":"create and cancel","evidenceRefs":["ev-1"]}],
            "features":[{"id":"F1","parentId":"E1","title":"Reschedule","value":"change existing booking","capabilityIds":["booking-edit"],"evidenceRefs":["ev-1"]}],
            "stories":[{"id":"S1","parentId":"F1","title":"Change date","actor":"attendee","goal":"reschedule","value":"avoid support","behavior":"saves date","rules":["cannot be past"],"states":["scheduled"],"errors":["past date rejected"],"recovery":["choose a valid date"],"sideEffects":["calendar event updated"],"unknowns":["external reminder behavior unknown"],"claimType":"observed","confidence":"high","acceptanceCriteriaIds":["AC1"],"evidenceRefs":["ev-1"]}],
            "acceptanceCriteria":[{"id":"AC1","storyId":"S1","given":"a booking","when":"rescheduled","then":"new date is saved","evidenceRefs":["ev-1"]}]
        });
        let requirements = candidate_requirements(&candidate).unwrap();
        assert_eq!(requirements.len(), 3);
        assert_eq!(requirements[0].kind, "epic");
        assert!(requirements[0].fields.content.contains("attendee"));
        for fact in ["states", "errors", "recovery", "sideEffects", "unknowns"] {
            assert!(requirements[2].fields.content.contains(fact));
        }
        let baseline_difference =
            candidate_difference_hash("mapping-1", Some("feature-1"), &requirements[2]);
        let mut changed = candidate.clone();
        changed["stories"][0]["errors"][0] = json!("past date rejected with a validation code");
        let changed_requirement = candidate_requirements(&changed).unwrap().remove(2);
        assert_ne!(
            baseline_difference,
            candidate_difference_hash("mapping-1", Some("feature-1"), &changed_requirement)
        );
        let mut empty_facts = candidate.clone();
        for field in ["states", "errors", "recovery", "sideEffects", "unknowns"] {
            empty_facts["stories"][0][field] = json!([]);
        }
        let empty_fields = candidate_requirements(&empty_facts).unwrap().remove(2);
        for field in ["states", "errors", "recovery", "sideEffects", "unknowns"] {
            empty_facts["stories"][0]
                .as_object_mut()
                .unwrap()
                .remove(field);
        }
        let missing_fields = candidate_requirements(&empty_facts).unwrap().remove(2);
        assert_eq!(empty_fields.fields.content, missing_fields.fields.content);
        assert_eq!(
            requirements[2].fields.acceptance_criteria,
            vec!["Given a booking; When rescheduled; Then new date is saved"]
        );
        let mut orphan = candidate.clone();
        orphan["acceptanceCriteria"][0]["storyId"] = json!("S-absent");
        assert!(candidate_requirements(&orphan).is_err());
        let mut missing_evidence = candidate;
        missing_evidence["stories"][0]["evidenceRefs"][0] = json!("unknown");
        assert!(candidate_requirements(&missing_evidence).is_err());
    }

    #[test]
    fn managed_ledger_keeps_mapping_and_hash_scoped_decisions_across_reads() {
        let root =
            std::env::temp_dir().join(format!("reverse-reconcile-ledger-{}", uuid::Uuid::new_v4()));
        let path = root.join("docs/Plan/Epic/EPIC-001.md");
        std::fs::create_dir_all(path.parent().unwrap()).unwrap();
        std::fs::write(
            &path,
            "---\nid: EPIC-001\ntype: epic\ntitle: Booking\n---\n\nBooking goal.\n",
        )
        .unwrap();
        let empty = read_ledger(&root).unwrap();
        let requirement = candidate("E1", "epic", None, "Booking");
        let mapped = confirm_mapping(&root, &empty.hash, &requirement, None, "EPIC-001").unwrap();
        assert_eq!(mapped.mappings.len(), 1);
        assert_eq!(mapped.mappings[0].entity_id.as_deref(), Some("EPIC-001"));
        let local = local_requirements(&root).unwrap();
        let mut next = requirement.clone();
        next.fields.content = "The user manages bookings".into();
        let comparisons = compare_requirements(&[next.clone()], &local, &mapped.mappings).unwrap();
        let difference = comparisons[0]
            .fields
            .iter()
            .find(|field| field.path == "content")
            .unwrap();
        assert_eq!(difference.state, "no_baseline_conflict");
        let decision = ReconcileDecision {
            identity_id: comparisons[0].identity_id.clone(),
            path: "content".into(),
            difference_hash: difference.difference_hash.clone(),
            choice: "keep_local".into(),
            selected_value: None,
            actor: "local-user".into(),
            decided_at: 1,
        };
        let saved =
            persist_decisions(&root, &mapped.hash, &comparisons, &[decision.clone()]).unwrap();
        assert_eq!(saved.mappings, mapped.mappings);
        assert_eq!(saved.decisions, vec![decision.clone()]);
        let reread = read_ledger(&root).unwrap();
        assert_eq!(reread, saved);
        let replay = compare_requirements_with_decisions(
            &[next],
            &local,
            &reread.mappings,
            &reread.decisions,
        )
        .unwrap();
        assert_eq!(
            replay[0]
                .fields
                .iter()
                .find(|field| field.path == "content")
                .unwrap()
                .decision
                .as_deref(),
            Some("keep_local")
        );
        assert_eq!(
            persist_decisions(&root, &mapped.hash, &comparisons, &[decision]).unwrap_err(),
            "reverse_reconcile_ledger_changed"
        );
        std::fs::remove_dir_all(root).unwrap();
    }
}
