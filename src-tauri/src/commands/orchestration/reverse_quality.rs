use super::reverse_coverage;
use serde_json::{json, Value};
use std::collections::{BTreeMap, BTreeSet};

fn invalid(reason: impl AsRef<str>) -> String {
    format!("reverse_quality_invalid:{}", reason.as_ref())
}

fn token(text: &str) -> bool {
    !text.is_empty()
        && text.len() <= 120
        && text
            .bytes()
            .all(|byte| byte.is_ascii_alphanumeric() || matches!(byte, b'-' | b'_'))
}

fn text<'a>(row: &'a Value, key: &str) -> Result<&'a str, String> {
    row[key]
        .as_str()
        .filter(|value| !value.trim().is_empty())
        .ok_or_else(|| invalid(format!("{key}_required")))
}

fn rows<'a>(row: &'a Value, key: &str) -> Result<&'a Vec<Value>, String> {
    row[key]
        .as_array()
        .ok_or_else(|| invalid(format!("{key}_array_required")))
}

fn ids(row: &Value, key: &str, nonempty: bool) -> Result<BTreeSet<String>, String> {
    let values = rows(row, key)?;
    let mut result = BTreeSet::new();
    for value in values {
        let value = value
            .as_str()
            .filter(|value| token(value))
            .ok_or_else(|| invalid(format!("{key}_invalid_id")))?;
        if !result.insert(value.to_owned()) {
            return Err(invalid(format!("{key}_duplicate:{value}")));
        }
    }
    if nonempty && result.is_empty() {
        return Err(invalid(format!("{key}_empty")));
    }
    Ok(result)
}

pub(super) fn title_valid(title: &str, kind: &str) -> bool {
    let lower = title.to_ascii_lowercase();
    reverse_coverage::business_title_valid(title, kind)
        && !title.contains(['[', ']', '<', '>', '`'])
        && ![
            "待核验",
            "待确认",
            "未知",
            "未命名",
            "待补充",
            "todo",
            "tbd",
            "unknown",
            "untitled",
        ]
        .iter()
        .any(|marker| lower.contains(marker))
        && !title.strip_prefix("功能").is_some_and(|suffix| {
            !suffix.is_empty()
                && suffix.chars().all(|character| {
                    character.is_ascii_digit() || "一二三四五六七八九十".contains(character)
                })
        })
}

fn canonical_story(title: &str) -> String {
    for (source, target) in [
        ("创建", "新建"),
        ("新增", "新建"),
        ("编辑", "修改"),
        ("检索", "查询"),
    ] {
        if let Some(object) = title.strip_prefix(source) {
            return format!("{target}{object}");
        }
    }
    title.trim().to_owned()
}

fn action_key(action: &Value) -> Result<String, String> {
    let operation = text(action, "action")?;
    let canonical = match operation {
        "create" | "新增" | "创建" | "新建" => "create",
        "update" | "修改" | "更新" | "编辑" => "update",
        "query" | "list" | "查询" | "检索" => "query",
        "delete" | "删除" => "delete",
        other => other,
    };
    Ok(json!([text(action, "businessObject")?.trim(), canonical]).to_string())
}

fn boundary_key(capability: &Value) -> Result<String, String> {
    let mut boundary = BTreeMap::<String, BTreeSet<String>>::new();
    for field in ["rules", "states"] {
        let values = rows(capability, field)?
            .iter()
            .map(|value| {
                value
                    .as_str()
                    .map(str::to_owned)
                    .ok_or_else(|| invalid("boundary_invalid"))
            })
            .collect::<Result<BTreeSet<_>, _>>()?;
        boundary.insert(field.to_owned(), values);
    }
    Ok(json!(boundary).to_string())
}

fn inventory_actions(inventory: &Value) -> Result<BTreeMap<String, Value>, String> {
    let references = rows(inventory, "evidenceRefs")?
        .iter()
        .map(|row| text(row, "id").map(str::to_owned))
        .collect::<Result<BTreeSet<_>, _>>()?;
    let mut actions = BTreeMap::new();
    for surface in rows(inventory, "surfaces")? {
        let surface_id = text(surface, "id")?;
        let facet = text(surface, "facet")?;
        let surface_actions = rows(surface, "actions")?;
        if surface_actions.is_empty() {
            return Err(invalid(format!("surface_actions_empty:{surface_id}")));
        }
        for action in surface_actions {
            let action_id = text(action, "id")?;
            if !token(action_id) {
                return Err(invalid("action_invalid_id"));
            }
            for field in ["businessObject", "action", "outcome"] {
                text(action, field)?;
            }
            let evidence = ids(action, "evidenceRefs", true)?;
            if !evidence.is_subset(&references) {
                return Err(invalid(format!("action_evidence_unknown:{action_id}")));
            }
            for field in ["entryRefs", "sideEffects"] {
                for entry in rows(action, field)? {
                    if entry.as_str().is_none_or(|value| value.trim().is_empty()) {
                        return Err(invalid(format!("action_{field}_invalid:{action_id}")));
                    }
                }
            }
            if rows(action, "entryRefs")?.is_empty() {
                return Err(invalid(format!("action_entry_missing:{action_id}")));
            }
            let mut item = action.clone();
            item["surfaceId"] = json!(surface_id);
            item["facet"] = json!(facet);
            if actions.insert(action_id.to_owned(), item).is_some() {
                return Err(invalid(format!("action_duplicate:{action_id}")));
            }
        }
    }
    Ok(actions)
}

pub(super) fn prepare_shards(inventory: &Value, shards: &[Value]) -> Result<Vec<Value>, String> {
    let actions = inventory_actions(inventory)?;
    let mut prepared = shards.to_vec();
    let mut all_capabilities = BTreeSet::new();
    for shard in &mut prepared {
        let facet = text(shard, "facet")?.to_owned();
        let expected = actions
            .iter()
            .filter(|(_, action)| action["facet"] == facet)
            .map(|(id, _)| id.clone())
            .collect::<BTreeSet<_>>();
        let mut capabilities = BTreeMap::new();
        let mut removed = BTreeSet::new();
        let mut problems = Vec::new();
        for capability in rows(shard, "capabilities")? {
            let capability_id = text(capability, "id")?;
            if !all_capabilities.insert(capability_id.to_owned()) {
                return Err(invalid(format!("capability_duplicate:{capability_id}")));
            }
            let action_ids = ids(capability, "actionIds", true)?;
            if !action_ids.is_subset(&expected) {
                return Err(invalid(format!(
                    "capability_action_unknown:{capability_id}"
                )));
            }
            let surfaces = ids(capability, "surfaceIds", true)?;
            let mut action_keys = BTreeSet::new();
            for action_id in &action_ids {
                if !surfaces.contains(text(&actions[action_id], "surfaceId")?) {
                    return Err(invalid(format!(
                        "capability_action_surface_mismatch:{capability_id}:{action_id}"
                    )));
                }
                action_keys.insert(action_key(&actions[action_id])?);
            }
            if action_keys.len() != 1 {
                return Err(invalid(format!(
                    "capability_mixes_distinct_actions:{capability_id}"
                )));
            }
            let invalid_fields = [
                ("epicTitle", "epicTitle"),
                ("featureTitle", "featureTitle"),
                ("storyTitle", "storyTitle"),
            ]
            .iter()
            .filter_map(|(field, kind)| {
                capability[*field]
                    .as_str()
                    .filter(|title| title_valid(title, kind))
                    .is_none()
                    .then_some(*field)
            })
            .collect::<Vec<_>>();
            if !invalid_fields.is_empty() {
                removed.insert(capability_id.to_owned());
                problems.push(json!({"kind":"unpublishable_business_name","capabilityId":capability_id,"actionIds":action_ids,"fields":invalid_fields,"reason":"业务对象或结果尚不能形成有效名称；保留动作缺口，不发布占位实体"}));
            } else {
                let mut normalized = capability.clone();
                let mut references = ids(capability, "evidenceRefs", true)?;
                let mut side_effects = rows(capability, "sideEffects")?.clone();
                for action_id in &action_ids {
                    references.extend(ids(&actions[action_id], "evidenceRefs", true)?);
                    for effect in rows(&actions[action_id], "sideEffects")? {
                        if !side_effects.contains(effect) {
                            side_effects.push(effect.clone());
                        }
                    }
                }
                normalized["evidenceRefs"] = json!(references);
                normalized["sideEffects"] = json!(side_effects);
                if normalized.get("qualitySourceTitles").is_none() {
                    normalized["qualitySourceTitles"] = json!({"epicTitle":capability["epicTitle"],"featureTitle":capability["featureTitle"],"storyTitle":capability["storyTitle"]});
                }
                normalized["storyTitle"] = json!(canonical_story(text(capability, "storyTitle")?));
                normalized["qualityActionKey"] = json!(action_keys.into_iter().next().unwrap());
                normalized["qualityBoundaryKey"] = json!(boundary_key(capability)?);
                reverse_coverage::normalize_standard_fields(&mut normalized).map_err(invalid)?;
                capabilities.insert(capability_id.to_owned(), normalized);
            }
        }
        let mut seen = BTreeSet::new();
        let mut covered_capabilities = BTreeSet::new();
        let mut dispositions = rows(shard, "actionDispositions")?.clone();
        for disposition in &mut dispositions {
            let action_id = text(disposition, "actionId")?.to_owned();
            if !expected.contains(&action_id) || !seen.insert(action_id.clone()) {
                return Err(invalid(format!(
                    "action_disposition_unknown_or_duplicate:{action_id}"
                )));
            }
            let status = text(disposition, "status")?.to_owned();
            if !["covered", "partial", "excluded_with_reason", "unresolved"]
                .contains(&status.as_str())
            {
                return Err(invalid(format!("action_disposition_status:{action_id}")));
            }
            let capability_ids = ids(disposition, "capabilityIds", status == "covered")?;
            for capability_id in &capability_ids {
                if !capabilities.contains_key(capability_id) && !removed.contains(capability_id) {
                    return Err(invalid(format!(
                        "action_capability_unknown:{action_id}:{capability_id}"
                    )));
                }
                if let Some(capability) = capabilities.get(capability_id) {
                    if !ids(capability, "actionIds", true)?.contains(&action_id) {
                        return Err(invalid(format!(
                            "action_capability_mismatch:{action_id}:{capability_id}"
                        )));
                    }
                }
            }
            if capability_ids.iter().any(|id| removed.contains(id)) {
                disposition["status"] = json!("unresolved");
                disposition["capabilityIds"] = json!([]);
                disposition["reason"] = json!("所关联能力尚不能形成具体业务名称，保留动作缺口");
            } else if status == "covered" {
                covered_capabilities.extend(capability_ids);
            } else {
                text(disposition, "reason")?;
            }
        }
        if seen != expected {
            return Err(invalid(format!("action_dispositions_incomplete:{facet}")));
        }
        if capabilities
            .keys()
            .any(|id| !covered_capabilities.contains(id))
        {
            return Err(invalid(format!(
                "capability_without_covered_action:{facet}"
            )));
        }
        let used_references = capabilities
            .values()
            .flat_map(|row| {
                row["evidenceRefs"]
                    .as_array()
                    .into_iter()
                    .flatten()
                    .filter_map(Value::as_str)
            })
            .collect::<BTreeSet<_>>();
        let mut evidence = rows(shard, "evidenceRefs")?.clone();
        for reference in rows(inventory, "evidenceRefs")? {
            if used_references.contains(text(reference, "id")?)
                && !evidence
                    .iter()
                    .any(|existing| existing["id"] == reference["id"])
            {
                evidence.push(reference.clone());
            }
        }
        shard["evidenceRefs"] = json!(evidence);
        shard["capabilities"] = json!(capabilities.into_values().collect::<Vec<_>>());
        shard["actionDispositions"] = json!(dispositions);
        for disposition in shard["dispositions"].as_array_mut().into_iter().flatten() {
            let source_ids = ids(disposition, "capabilityIds", false)?;
            if source_ids.iter().any(|id| removed.contains(id)) {
                disposition["status"] = json!("partial");
                disposition["capabilityIds"] =
                    json!(source_ids.difference(&removed).cloned().collect::<Vec<_>>());
                disposition["reason"] = json!("部分动作的业务名称未证实，动作仍保留在覆盖分母");
            }
        }
        if !problems.is_empty() {
            shard["unknowns"]
                .as_array_mut()
                .ok_or_else(|| invalid("unknowns_array_required"))?
                .extend(problems);
        }
    }
    let mut known_states = BTreeMap::<String, BTreeSet<String>>::new();
    for capability in prepared
        .iter()
        .flat_map(|shard| shard["capabilities"].as_array().into_iter().flatten())
    {
        let mut boundary: Value = serde_json::from_str(text(capability, "qualityBoundaryKey")?)
            .map_err(|_| invalid("boundary_invalid"))?;
        let states = boundary.as_object_mut().unwrap().remove("states").unwrap();
        let key = json!([
            capability["actor"],
            capability["epicTitle"],
            capability["featureTitle"],
            capability["storyTitle"],
            capability["qualityActionKey"],
            boundary
        ])
        .to_string();
        if !states.as_array().unwrap().is_empty() {
            known_states
                .entry(key)
                .or_default()
                .insert(states.to_string());
        }
    }
    for capability in prepared
        .iter_mut()
        .flat_map(|shard| shard["capabilities"].as_array_mut().into_iter().flatten())
    {
        let mut boundary: Value = serde_json::from_str(text(capability, "qualityBoundaryKey")?)
            .map_err(|_| invalid("boundary_invalid"))?;
        let states = boundary.as_object_mut().unwrap().remove("states").unwrap();
        let key = json!([
            capability["actor"],
            capability["epicTitle"],
            capability["featureTitle"],
            capability["storyTitle"],
            capability["qualityActionKey"],
            boundary
        ])
        .to_string();
        boundary["states"] = match known_states.get(&key).filter(|sets| sets.len() == 1) {
            Some(sets) => serde_json::from_str(sets.first().unwrap()).unwrap(),
            None => states,
        };
        capability["qualityBoundaryKey"] = json!(boundary.to_string());
    }
    Ok(prepared)
}

pub(super) fn action_coverage(
    inventory: &Value,
    shards: &[Value],
    candidate: &Value,
) -> Result<Value, String> {
    let actions = inventory_actions(inventory)?;
    let mut mappings = BTreeMap::<String, Vec<String>>::new();
    for story in rows(candidate, "stories")? {
        let story_id = text(story, "id")?;
        for capability in ids(story, "sourceCapabilityIds", true)? {
            mappings
                .entry(capability)
                .or_default()
                .push(story_id.to_owned());
        }
    }
    let mut output = Vec::new();
    let mut seen = BTreeSet::new();
    let mut covered = 0usize;
    for shard in shards {
        for disposition in rows(shard, "actionDispositions")? {
            let action_id = text(disposition, "actionId")?;
            let Some(action) = actions.get(action_id) else {
                return Err(invalid(format!("action_unknown:{action_id}")));
            };
            if !seen.insert(action_id.to_owned()) {
                return Err(invalid(format!("action_disposition_duplicate:{action_id}")));
            }
            let mut row = action.clone();
            let status = text(disposition, "status")?;
            let mut stories = BTreeSet::new();
            let mut references = ids(action, "evidenceRefs", true)?;
            for capability in ids(disposition, "capabilityIds", status == "covered")? {
                if let Some(ids) = mappings.get(&capability) {
                    stories.extend(ids.iter().cloned());
                } else if status == "covered" {
                    return Err(invalid(format!(
                        "covered_action_without_story:{action_id}:{capability}"
                    )));
                }
                for source in shard["capabilities"]
                    .as_array()
                    .into_iter()
                    .flatten()
                    .filter(|row| row["id"] == capability)
                {
                    references.extend(ids(source, "evidenceRefs", true)?);
                }
            }
            if status == "covered" {
                covered += 1;
            }
            row["disposition"] = json!(status);
            row["storyIds"] = json!(stories);
            row["evidenceRefs"] = json!(references);
            if status != "covered" {
                row["reason"] = json!(text(disposition, "reason")?);
            }
            output.push(row);
        }
    }
    if seen != actions.keys().cloned().collect() {
        return Err(invalid("action_dispositions_incomplete"));
    }
    output.sort_by(|left, right| left["id"].as_str().cmp(&right["id"].as_str()));
    let total = actions.len();
    let unexamined = inventory["checkedPaths"]
        .as_array()
        .into_iter()
        .flatten()
        .filter(|row| row["status"] != "checked")
        .count();
    Ok(
        json!({"actions":output,"total":total,"disposed":seen.len(),"covered":covered,"dispositionRate":if total == 0 { Value::Null } else { json!(seen.len() as f64 / total as f64) },"coverageRate":if total == 0 { Value::Null } else { json!(covered as f64 / total as f64) },"unexaminedPaths":unexamined,"scope":"仅全部已发现动作；不代表未读源码的全部行为"}),
    )
}

pub(super) fn validate_candidate(
    mut candidate: Value,
    inventory: &Value,
    shards: &[Value],
) -> Result<Value, String> {
    for (field, kind) in [
        ("epics", "epicTitle"),
        ("features", "featureTitle"),
        ("stories", "storyTitle"),
    ] {
        for row in rows(&candidate, field)? {
            if !title_valid(text(row, "title")?, kind) {
                return Err(invalid(format!(
                    "unpublishable_title:{field}:{}",
                    text(row, "id")?
                )));
            }
        }
    }
    let capabilities = shards
        .iter()
        .flat_map(|shard| shard["capabilities"].as_array().into_iter().flatten())
        .map(|row| Ok((text(row, "id")?.to_owned(), row)))
        .collect::<Result<BTreeMap<_, _>, String>>()?;
    let mut assigned = BTreeSet::new();
    let mut aggregation = Vec::new();
    for story in rows(&candidate, "stories")? {
        let source_ids = ids(story, "sourceCapabilityIds", true)?;
        let mut story_actions = BTreeSet::new();
        let mut story_boundaries = BTreeSet::new();
        for source_id in &source_ids {
            let source = capabilities
                .get(source_id)
                .ok_or_else(|| invalid(format!("aggregation_unknown_capability:{source_id}")))?;
            if !assigned.insert(source_id.clone()) {
                return Err(invalid(format!(
                    "aggregation_duplicate_capability:{source_id}"
                )));
            }
            story_actions.insert(text(source, "qualityActionKey")?.to_owned());
            story_boundaries.insert(text(source, "qualityBoundaryKey")?.to_owned());
            let feature = rows(&candidate, "features")?
                .iter()
                .find(|row| row["id"] == story["parentId"])
                .ok_or_else(|| invalid("aggregation_feature_missing"))?;
            let epic = rows(&candidate, "epics")?
                .iter()
                .find(|row| row["id"] == feature["parentId"])
                .ok_or_else(|| invalid("aggregation_epic_missing"))?;
            if feature["title"] != source["featureTitle"]
                || epic["title"] != source["epicTitle"]
                || !ids(feature, "capabilityIds", true)?.contains(source_id)
            {
                return Err(invalid(format!("aggregation_parent_mismatch:{source_id}")));
            }
            if text(story, "title")? != canonical_story(text(source, "storyTitle")?)
                || text(story, "actor")? != text(source, "actor")?.trim()
            {
                return Err(invalid(format!(
                    "aggregation_semantic_mismatch:{source_id}"
                )));
            }
            let story_evidence = ids(story, "evidenceRefs", true)?;
            if !ids(source, "evidenceRefs", true)?.is_subset(&story_evidence)
                || !ids(source, "surfaceIds", true)?.is_subset(&ids(story, "surfaceIds", true)?)
            {
                return Err(invalid(format!("aggregation_evidence_lost:{source_id}")));
            }
            for field in [
                "rules",
                "states",
                "errors",
                "recovery",
                "sideEffects",
                "unknowns",
            ] {
                for fact in rows(source, field)? {
                    if !rows(story, field)?.contains(fact) {
                        return Err(invalid(format!(
                            "aggregation_fact_lost:{source_id}:{field}"
                        )));
                    }
                }
            }
            for field in reverse_coverage::LOGICAL_DESIGN_FIELDS {
                for fact in rows(&source["logicalDesign"], field)? {
                    if !rows(&story["logicalDesign"], field)?.contains(fact) {
                        return Err(invalid(format!(
                            "aggregation_logic_lost:{source_id}:{field}"
                        )));
                    }
                }
            }
            for criterion in rows(source, "acceptance")? {
                let preserved = rows(&candidate, "acceptanceCriteria")?.iter().any(|row| {
                    row["storyId"] == story["id"]
                        && row["given"] == criterion["given"]
                        && row["then"] == criterion["then"]
                        && ids(row, "evidenceRefs", true).is_ok_and(|evidence| {
                            ids(source, "evidenceRefs", true)
                                .is_ok_and(|source| source.is_subset(&evidence))
                        })
                });
                if !preserved {
                    return Err(invalid(format!("aggregation_acceptance_lost:{source_id}")));
                }
            }
            aggregation.push(json!({"capabilityId":source_id,"featureId":story["parentId"],"storyId":story["id"],"decision":if source_ids.len() > 1 {"merge"} else {"retain"},"reason":"规范父链、角色、对象操作及规则／已知状态边界一致；保留不同结果与来源语义及证据","sourceTitles":source["qualitySourceTitles"],"actionIds":source["actionIds"],"boundaryKey":source["qualityBoundaryKey"],"sourceSemantics":{"actor":source["actor"],"businessOutcome":source["businessOutcome"],"goal":source["goal"],"trigger":source["trigger"]},"evidenceRefs":source["evidenceRefs"]}));
        }
        if story_actions.len() != 1 {
            return Err(invalid("aggregation_mixed_actions"));
        }
        if story_boundaries.len() != 1 {
            return Err(invalid("aggregation_mixed_boundaries"));
        }
    }
    if assigned != capabilities.keys().cloned().collect() {
        return Err(invalid("aggregation_capabilities_incomplete"));
    }
    candidate["qualityVersion"] = json!(1);
    candidate["actionCoverage"] = action_coverage(inventory, shards, &candidate)?;
    candidate["aggregation"] = json!(aggregation);
    if candidate["actionCoverage"]["covered"] != candidate["actionCoverage"]["total"] {
        candidate["validation"]["status"] = json!("partial");
    }
    Ok(candidate)
}

pub(super) fn render_registered_summary(entities: &[Value]) -> Result<String, String> {
    let mut by_id = BTreeMap::new();
    for entity in entities {
        let entity_id = text(entity, "id")?;
        let kind = text(entity, "kind")?;
        let (prefix, title_kind) = match kind {
            "epic" => ("EPIC-", "epicTitle"),
            "feature" => ("FEAT-", "featureTitle"),
            "story" => ("STORY-", "storyTitle"),
            _ => return Err(invalid("summary_invalid_kind")),
        };
        if !entity_id.starts_with(prefix)
            || !token(entity_id)
            || !title_valid(text(entity, "title")?, title_kind)
        {
            return Err(invalid(format!("summary_invalid_identity:{entity_id}")));
        }
        if by_id.insert(entity_id.to_owned(), entity).is_some() {
            return Err(invalid(format!("summary_duplicate_id:{entity_id}")));
        }
    }
    let mut children = BTreeMap::<String, Vec<&Value>>::new();
    for (entity_id, entity) in &by_id {
        let kind = text(entity, "kind")?;
        let parent = entity["parentId"].as_str().unwrap_or_default();
        if kind == "epic" {
            if !parent.is_empty() {
                return Err(invalid(format!("summary_epic_parent:{entity_id}")));
            }
        } else {
            let expected = if kind == "feature" { "epic" } else { "feature" };
            if by_id.get(parent).is_none_or(|row| row["kind"] != expected) {
                return Err(invalid(format!("summary_parent_missing:{entity_id}")));
            }
        }
        children.entry(parent.to_owned()).or_default().push(entity);
    }
    let mut outline = Vec::<(usize, String, &Value)>::new();
    fn walk<'a>(
        children: &BTreeMap<String, Vec<&'a Value>>,
        parent: &str,
        position: &str,
        depth: usize,
        outline: &mut Vec<(usize, String, &'a Value)>,
    ) {
        for (index, row) in children.get(parent).into_iter().flatten().enumerate() {
            let sequence = if position.is_empty() {
                format!("{}", index + 1)
            } else {
                format!("{position}.{}", index + 1)
            };
            outline.push((depth, sequence.clone(), row));
            walk(
                children,
                row["id"].as_str().unwrap(),
                &sequence,
                depth + 1,
                outline,
            );
        }
    }
    walk(&children, "", "", 1, &mut outline);
    if outline.len() != entities.len() {
        return Err(invalid("summary_unreachable_entities"));
    }
    let labels = ["史诗", "特性", "用户故事"];
    let mut summary =
        String::from("需求汇总（本轮已登记实体及其父链；位置序号不改变稳定编号）\n\n需求目录\n\n");
    for (depth, sequence, row) in &outline {
        summary.push_str(&format!(
            "{}- [{} {} {}：{}](#requirement-{})\n",
            "  ".repeat(depth - 1),
            sequence,
            labels[depth - 1],
            row["id"].as_str().unwrap(),
            row["title"].as_str().unwrap(),
            row["id"].as_str().unwrap()
        ));
    }
    for (depth, sequence, row) in &outline {
        summary.push_str(&format!(
            "\n<a id=\"requirement-{}\"></a>\n{} {} {} {}：{}\n\n",
            row["id"].as_str().unwrap(),
            "#".repeat(*depth),
            sequence,
            labels[depth - 1],
            row["id"].as_str().unwrap(),
            row["title"].as_str().unwrap()
        ));
        if let Some(content) = row["content"].as_str() {
            let mut fenced = false;
            for line in content.lines() {
                let trimmed = line.trim_start();
                if trimmed.starts_with("```") || trimmed.starts_with("~~~") {
                    fenced = !fenced;
                }
                if !fenced && trimmed.starts_with('#') {
                    let body = trimmed.trim_start_matches('#').trim_start();
                    summary.push_str(&format!("#### {body}\n"));
                } else {
                    summary.push_str(line);
                    summary.push('\n');
                }
            }
        }
    }
    Ok(summary)
}
