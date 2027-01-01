use super::{files, reverse_reconcile as engine, run, scope, store, types::RunDetail};
use rusqlite::{params, Connection, OptionalExtension};
use serde::{Deserialize, Serialize};
use serde_json::{json, Value};
use std::collections::{BTreeMap, BTreeSet};
use std::path::{Path, PathBuf};

const MAX_DECISIONS: usize = 4096;
const MAX_TARGETS: usize = 256;
const MAX_AUTO_BATCHES: usize = 64;
const MAX_SELECTED_VALUE_BYTES: usize = 64 * 1024;
const MAX_TOTAL_SELECTED_VALUE_BYTES: usize = 1024 * 1024;

#[derive(Clone, Debug, Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub(crate) struct ReviewDecisionInput {
    pub identity_id: String,
    pub path: String,
    pub difference_hash: String,
    pub choice: String,
    #[serde(default)]
    pub selected_value: Option<Value>,
}

#[derive(Clone, Debug, Deserialize, Serialize)]
#[serde(rename_all = "camelCase")]
struct ReviewTarget {
    target_id: String,
    entity_id: String,
    identity_id: String,
    kind: String,
    path: String,
    action: String,
    expected_hash: Option<String>,
    new_hash: String,
    content: String,
    fields: engine::RequirementFields,
    code_fields: engine::RequirementFields,
    parent_entity_id: Option<String>,
    candidate_anchor: String,
    #[serde(default)]
    confirmed_paths: BTreeSet<String>,
    #[serde(default)]
    criterion_mappings: BTreeMap<String, Option<String>>,
}

#[derive(Clone, Debug, Deserialize, Serialize)]
#[serde(rename_all = "camelCase")]
struct ReviewPlan {
    project_id: String,
    run_id: String,
    plan_id: String,
    review_hash: String,
    candidate_hash: String,
    source_manifest_hash: String,
    local_manifest_hash: String,
    local_sources: BTreeMap<String, String>,
    field_plan_id: String,
    field_plan_hash: String,
    targets: Vec<ReviewTarget>,
}

pub(crate) fn ensure_schema(conn: &Connection) -> Result<(), String> {
    conn.execute_batch(
        r#"
        CREATE TABLE IF NOT EXISTS reverse_reconcile_mapping (
            projectId TEXT NOT NULL,
            mappingId TEXT NOT NULL,
            candidateAnchor TEXT NOT NULL,
            kind TEXT NOT NULL,
            entityId TEXT,
            parentEntityId TEXT,
            codeFieldsJson TEXT NOT NULL,
            localFieldsJson TEXT NOT NULL,
            confirmedPathsJson TEXT NOT NULL DEFAULT '[]',
            criterionMappingsJson TEXT NOT NULL DEFAULT '{}',
            updatedAt INTEGER NOT NULL,
            PRIMARY KEY(projectId,mappingId),
            UNIQUE(projectId,candidateAnchor)
        );
        CREATE TABLE IF NOT EXISTS reverse_reconcile_decision (
            projectId TEXT NOT NULL,
            mappingId TEXT NOT NULL,
            path TEXT NOT NULL,
            differenceHash TEXT NOT NULL,
            choice TEXT NOT NULL,
            selectedValueJson TEXT,
            actor TEXT NOT NULL,
            decidedAt INTEGER NOT NULL,
            PRIMARY KEY(projectId,mappingId,path,differenceHash)
        );
        CREATE TABLE IF NOT EXISTS reverse_reconcile_plan (
            projectId TEXT NOT NULL,
            planId TEXT NOT NULL,
            planHash TEXT NOT NULL,
            state TEXT NOT NULL,
            planJson TEXT NOT NULL,
            createdAt INTEGER NOT NULL,
            updatedAt INTEGER NOT NULL,
            PRIMARY KEY(projectId,planId)
        );
        CREATE INDEX IF NOT EXISTS idx_reverse_reconcile_plan_state
            ON reverse_reconcile_plan(projectId,state,updatedAt DESC);
        CREATE TABLE IF NOT EXISTS reverse_reconcile_target (
            projectId TEXT NOT NULL,
            planId TEXT NOT NULL,
            targetId TEXT NOT NULL,
            state TEXT NOT NULL,
            actualHash TEXT,
            lastError TEXT,
            updatedAt INTEGER NOT NULL,
            PRIMARY KEY(projectId,planId,targetId),
            FOREIGN KEY(projectId,planId) REFERENCES reverse_reconcile_plan(projectId,planId) ON DELETE RESTRICT
        );
        "#,
    )
    .map_err(|error| error.to_string())
    .and_then(|_| {
        let mut statement = conn
            .prepare("PRAGMA table_info(reverse_reconcile_mapping)")
            .map_err(|error| error.to_string())?;
        let columns = statement
            .query_map([], |row| row.get::<_, String>(1))
            .map_err(|error| error.to_string())?
            .collect::<Result<BTreeSet<_>, _>>()
            .map_err(|error| error.to_string())?;
        if !columns.contains("confirmedPathsJson") {
            conn.execute(
                "ALTER TABLE reverse_reconcile_mapping ADD COLUMN confirmedPathsJson TEXT NOT NULL DEFAULT '[]'",
                [],
            )
            .map_err(|error| error.to_string())?;
        }
        if !columns.contains("criterionMappingsJson") {
            conn.execute(
                "ALTER TABLE reverse_reconcile_mapping ADD COLUMN criterionMappingsJson TEXT NOT NULL DEFAULT '{}'",
                [],
            )
            .map_err(|error| error.to_string())?;
        }
        Ok(())
    })
}

pub(crate) fn compare(conn: &Connection, project_id: &str, run_id: &str) -> Result<Value, String> {
    ensure_schema(conn)?;
    Ok(load_review(conn, project_id, run_id)?.snapshot)
}

pub(crate) fn save(
    conn: &Connection,
    project_id: &str,
    run_id: &str,
    review_hash: &str,
    inputs: Vec<ReviewDecisionInput>,
) -> Result<Value, String> {
    ensure_schema(conn)?;
    if inputs.len() > MAX_DECISIONS {
        return Err("REVERSE_RECONCILE_DECISION_LIMIT".into());
    }
    let _ = inputs.iter().try_fold(0usize, |total, input| {
        let bytes = input
            .selected_value
            .as_ref()
            .map(selected_value_bytes)
            .unwrap_or(0);
        if bytes > MAX_SELECTED_VALUE_BYTES {
            return Err("REVERSE_RECONCILE_SELECTED_VALUE_LIMIT".to_owned());
        }
        let total = total.saturating_add(bytes);
        if total > MAX_TOTAL_SELECTED_VALUE_BYTES {
            return Err("REVERSE_RECONCILE_SELECTED_VALUE_LIMIT".to_owned());
        }
        Ok(total)
    })?;
    let review = load_review(conn, project_id, run_id)?;
    verify_review_hash(&review, review_hash)?;
    let now = crate::models::now_ms();
    let decisions: Vec<_> = inputs
        .into_iter()
        .map(|input| engine::ReconcileDecision {
            identity_id: input.identity_id,
            path: input.path,
            difference_hash: input.difference_hash,
            choice: input.choice,
            selected_value: input.selected_value,
            actor: "local-user".into(),
            decided_at: now,
        })
        .collect();
    verify_decisions(&review, &decisions)?;
    let transaction = conn
        .unchecked_transaction()
        .map_err(|error| error.to_string())?;
    for decision in decisions {
        transaction.execute(
            "INSERT INTO reverse_reconcile_decision(projectId,mappingId,path,differenceHash,choice,selectedValueJson,actor,decidedAt) VALUES(?1,?2,?3,?4,?5,?6,?7,?8) ON CONFLICT(projectId,mappingId,path,differenceHash) DO UPDATE SET choice=excluded.choice,selectedValueJson=excluded.selectedValueJson,actor=excluded.actor,decidedAt=excluded.decidedAt",
            params![project_id,decision.identity_id,decision.path,decision.difference_hash,decision.choice,decision.selected_value.map(|value| value.to_string()),decision.actor,decision.decided_at],
        ).map_err(|error| error.to_string())?;
    }
    transaction.commit().map_err(|error| error.to_string())?;
    Ok(load_review(conn, project_id, run_id)?.snapshot)
}

pub(crate) fn prepare(
    conn: &Connection,
    project_id: &str,
    run_id: &str,
    review_hash: &str,
    decisions: Vec<ReviewDecisionInput>,
) -> Result<Value, String> {
    ensure_schema(conn)?;
    let snapshot = save(conn, project_id, run_id, review_hash, decisions)?;
    let review = load_review(conn, project_id, run_id)?;
    let root = std::fs::canonicalize(store::project(conn, project_id, Some("code"))?)
        .map_err(|_| "REVERSE_RECONCILE_PROJECT_UNAVAILABLE")?;
    verify_source_current(&root, &review.source_manifest_hash)?;
    if snapshot["reviewHash"].as_str() != Some(review.review_hash.as_str()) {
        return Err("REVERSE_RECONCILE_REVIEW_CHANGED".into());
    }
    let targets = build_targets(&review, &root)?;
    if targets.len() > MAX_TARGETS {
        return Err("REVERSE_RECONCILE_TARGET_LIMIT".into());
    }
    let (plan, plan_hash) = persist_plan(conn, project_id, run_id, &review, targets)?;
    Ok(
        json!({"projectId":project_id,"runId":run_id,"planId":plan.plan_id,"planHash":plan_hash,
        "reviewHash":review.review_hash,"candidateHash":review.candidate_hash,
        "sourceManifestHash":review.source_manifest_hash,"localManifestHash":review.local_manifest_hash,
        "targets":plan.targets,"state":"prepared"}),
    )
}

pub(crate) fn automatic_reconcile(
    conn: &Connection,
    project_id: &str,
    run_id: &str,
) -> Result<Value, String> {
    ensure_schema(conn)?;
    let detail = run::get(conn, project_id, run_id)?;
    if !detail.definition.uses_reverse_v6_contract() {
        return Err("REVERSE_RECONCILE_AUTOMATIC_REQUIRES_REVERSE_V6".into());
    }

    let root = std::fs::canonicalize(store::project(conn, project_id, Some("code"))?)
        .map_err(|_| "REVERSE_RECONCILE_PROJECT_UNAVAILABLE")?;
    let mut plans = Vec::new();
    let mut targets = Vec::new();
    let mut needs_review = Vec::new();
    let mut created = 0usize;
    let mut updated = 0usize;
    let mut reused = 0usize;
    let mut batch_count = 0usize;
    let mut first_error = None;
    let mut blocked_targets = BTreeMap::<String, Value>::new();
    let mut finished = false;
    let mut verified_source_hash: Option<String> = None;
    let mut parent_ids = BTreeSet::new();

    for _ in 0..MAX_AUTO_BATCHES {
        let mut review = match load_review_with_source_cache(
            conn,
            project_id,
            run_id,
            &mut verified_source_hash,
        ) {
            Ok(review) => review,
            Err(error) => {
                // 已应用批次的结果已落盘，必须保留在 partial 回执中；否则后续批次读取失败
                // 会把此前 create/update 计数与 targets 全部抹成 0，评分节点也随之失去目标。
                first_error = Some(error);
                finished = true;
                break;
            }
        };
        resolve_claimed_sibling_false_renames(&mut review);
        for item in &review.items {
            if item.comparison.kind != "story" {
                if let Some(id) = &item.comparison.local_entity_id {
                    parent_ids.insert(id.clone());
                }
            }
        }
        let (decisions, unresolved) = automatic_decisions(&review.items, &blocked_targets);
        needs_review = unresolved;
        review.decisions = decisions;
        let (mut batch, target_failures) = build_targets_isolated(&review, &root)?;
        for (identity_id, candidate_key, kind, path, reason) in target_failures {
            let failure = json!({
                "candidateKey":candidate_key,
                "identityId":identity_id,
                "kind":kind,
                "path":path,
                "reason":reason
            });
            blocked_targets.insert(identity_id.clone(), failure.clone());
        }
        needs_review.extend(blocked_targets.values().cloned());
        extend_baseline_confirmations(&review.items, &mut batch);
        batch.retain(|target| !blocked_targets.contains_key(&target.identity_id));
        if batch.is_empty() {
            finished = true;
            break;
        }
        let first_update = batch.iter().position(|target| target.action == "update");
        let count = batch.len().min(MAX_TARGETS).min(match first_update {
            Some(0) => 1,
            Some(index) => index,
            None => MAX_TARGETS,
        });
        let remainder = batch.split_off(count);
        let selected = batch;
        let (plan, plan_hash) = persist_plan(conn, project_id, run_id, &review, selected)?;
        let receipt = execute_plan_inner(
            conn,
            project_id,
            &plan.plan_id,
            &plan_hash,
            false,
            true,
            verified_source_hash
                .as_deref()
                .is_some_and(|h| h == plan.source_manifest_hash),
        )?;
        let receipt_targets = receipt["targets"].as_array().cloned().unwrap_or_default();
        for target in &receipt_targets {
            if target["state"] == "applied" {
                match target["action"].as_str() {
                    Some("create") => created += 1,
                    Some("update") => updated += 1,
                    Some("confirm") => reused += 1,
                    _ => {}
                }
                // CR-221：逆向自动对账成功 create/update 的 Epic／Feature／Story 写入来源台账（人工编辑/删除不经过此处）。
                if matches!(target["kind"].as_str(), Some("epic" | "feature" | "story")) {
                    if let (Some(action), Some(entity_id)) =
                        (target["action"].as_str(), target["entityId"].as_str())
                    {
                        if matches!(action, "create" | "update") {
                            let hash = target["actualHash"]
                                .as_str()
                                .filter(|value| !value.is_empty())
                                .or_else(|| target["newHash"].as_str())
                                .unwrap_or("");
                            if let Err(error) = super::reverse_score::record_reverse_origin(
                                conn, project_id, entity_id, run_id, action, hash,
                            ) {
                                eprintln!("CR-208 来源台账写入失败（不影响对账回执）：{error}");
                            }
                        }
                    }
                }
            }
        }
        for target in &receipt_targets {
            if target["state"] == "applied" && target["kind"] != "story" {
                if let Some(id) = target["entityId"].as_str() {
                    parent_ids.insert(id.to_owned());
                }
            }
        }
        targets.extend(receipt_targets.iter().cloned());
        batch_count += 1;
        if receipt["state"] == "conflict" {
            first_error = receipt["error"].as_str().map(str::to_owned);
            plans.push(receipt);
            finished = true;
            break;
        }
        if receipt["state"] == "partial" {
            first_error.get_or_insert_with(|| {
                receipt["error"]
                    .as_str()
                    .unwrap_or("automatic_target_partial")
                    .to_owned()
            });
            let mut blocked_in_batch = 0usize;
            for (planned, actual) in plan.targets.iter().zip(receipt_targets.iter()) {
                if actual["state"] != "applied" {
                    blocked_targets.insert(
                        planned.identity_id.clone(),
                        json!({
                            "candidateKey":planned.identity_id,
                            "kind":planned.kind,
                            "path":planned.path,
                            "reason":actual["error"].as_str().unwrap_or("automatic_target_partial")
                        }),
                    );
                    blocked_in_batch += 1;
                }
            }
            if blocked_in_batch == 0 {
                plans.push(receipt);
                finished = true;
                break;
            }
        }
        plans.push(receipt);
        if !remainder.is_empty() {
            continue;
        }
    }

    if !finished {
        finished = true;
        needs_review.push(json!({
            "reason":"automatic_batch_limit_exceeded",
            "limit":MAX_AUTO_BATCHES.saturating_mul(MAX_TARGETS)
        }));
    }
    let parent_associations = repair_parent_links(conn, project_id, run_id, &root, &parent_ids)?;
    for association in &parent_associations {
        if association["state"] != "applied" && association["state"] != "unchanged" {
            needs_review.push(association.clone());
        }
    }
    let read_back = targets.iter().all(|target| target["state"] == "applied");
    let status = if finished && first_error.is_none() && needs_review.is_empty() && read_back {
        "succeeded"
    } else {
        "partial"
    };
    let requirement_summary = (|| -> Result<Option<String>, String> {
        if detail.definition.uses_reverse_quality_contract() {
            let local = engine::local_requirements(&root)?;
            let local_by_id = local
                .iter()
                .map(|row| (row.entity_id.as_str(), row))
                .collect::<BTreeMap<_, _>>();
            let mut selected = targets
                .iter()
                .filter(|target| target["state"] == "applied")
                .filter_map(|target| target["entityId"].as_str().map(str::to_owned))
                .collect::<BTreeSet<_>>();
            let mut pending = selected.iter().cloned().collect::<Vec<_>>();
            while let Some(entity_id) = pending.pop() {
                if let Some(parent) = local_by_id
                    .get(entity_id.as_str())
                    .and_then(|row| row.parent_id.as_ref())
                {
                    if selected.insert(parent.clone()) {
                        pending.push(parent.clone());
                    }
                }
            }
            let mut summary_rows = Vec::new();
            for entity_id in selected {
                let row = local_by_id
                    .get(entity_id.as_str())
                    .ok_or("REVERSE_SUMMARY_REGISTERED_ENTITY_MISSING")?;
                let mut content = row.fields.content.clone();
                if !row.fields.acceptance_criteria.is_empty() {
                    content.push_str("\n\n## 验收标准\n\n");
                    for criterion in &row.fields.acceptance_criteria {
                        content.push_str(&format!("- {criterion}\n"));
                    }
                }
                summary_rows.push(json!({"id":row.entity_id,"kind":row.kind,"parentId":row.parent_id,"title":row.fields.title,"content":content}));
            }
            Ok(Some(super::reverse_synthesis::render_registered_summary(
                &summary_rows,
            )?))
        } else {
            Ok(None)
        }
    })();
    let mut result = json!({
        "projectId":project_id,
        "runId":run_id,
        "state":status,
        "error":first_error,
        "plans":plans,
        "targets":targets,
        "automatic":{
            "created":created,
            "updated":updated,
            "reused":reused,
            "needsReview":needs_review,
            "readBack":read_back,
            "batchCount":batch_count,
            "parentAssociations":parent_associations,
            "partial":status=="partial"
        }
    });
    match requirement_summary {
        Ok(Some(summary)) => result["requirementSummary"] = json!(summary),
        Ok(None) => {}
        Err(error) => {
            result["state"] = json!("partial");
            result["automatic"]["partial"] = json!(true);
            result["requirementSummaryError"] = json!(error);
        }
    }
    Ok(result)
}

fn visible_child_links(section: &str) -> BTreeSet<String> {
    let mut links = BTreeSet::new();
    let mut fence: Option<(char, usize)> = None;
    let mut comment = false;
    for line in section.lines() {
        let trimmed = line.trim();
        if comment || line.contains("<!--") {
            comment = !line.contains("-->");
            continue;
        }
        if line.len() - line.trim_start_matches(' ').len() > 3 || line.starts_with('\t') {
            continue;
        }
        if trimmed.starts_with("```") || trimmed.starts_with("~~~") {
            let marker = trimmed.chars().next().unwrap();
            let size = trimmed.chars().take_while(|value| *value == marker).count();
            match fence {
                Some((opening, length))
                    if opening == marker && size >= length && trimmed[size..].trim().is_empty() =>
                {
                    fence = None
                }
                None => fence = Some((marker, size)),
                _ => (),
            }
            continue;
        }
        if fence.is_none() && trimmed.starts_with("- [") {
            if let Some((_, suffix)) = trimmed.split_once("](") {
                if let Some((href, _)) = suffix.split_once(')') {
                    links.insert(href.to_owned());
                }
            }
        }
    }
    links
}

fn child_href(child: &engine::LocalRequirement) -> Result<String, String> {
    let relative = format!(
        "../{}",
        child
            .source_uri
            .strip_prefix("docs/Plan/")
            .ok_or("REVERSE_RECONCILE_CHILD_PATH_INVALID")?
    );
    Ok(relative
        .replace('%', "%25")
        .replace('#', "%23")
        .replace('?', "%3F")
        .replace('(', "%28")
        .replace(')', "%29"))
}

fn child_links_patch(
    content: &str,
    children: &[&engine::LocalRequirement],
) -> Result<String, String> {
    let (start, end) = section_span(content, "子项")?;
    let newline = if content.contains("\r\n") {
        "\r\n"
    } else {
        "\n"
    };
    let mut addition = String::new();
    let visible = visible_child_links(&content[start..end]);
    for child in children {
        let href = child_href(child)?;
        if visible.contains(&href) {
            continue;
        }
        let label = child
            .fields
            .title
            .replace('\\', "\\\\")
            .replace('[', "\\[")
            .replace(']', "\\]");
        addition.push_str(&format!(
            "- [{}：{label}]({href}){newline}",
            child.entity_id
        ));
    }
    if addition.is_empty() {
        return Ok(content.to_owned());
    }
    let section = content[start..end].replace("待核验：尚无本轮已登记子项。", "");
    Ok(format!(
        "{}{}{newline}{}{newline}{}",
        &content[..start],
        section.trim_end(),
        addition,
        &content[end..]
    ))
}

fn repair_parent_links(
    conn: &Connection,
    project_id: &str,
    run_id: &str,
    root: &Path,
    parent_ids: &BTreeSet<String>,
) -> Result<Vec<Value>, String> {
    let local = engine::local_requirements(root)?;
    let mut recorded = BTreeMap::<String, BTreeSet<String>>::new();
    let mut statement = conn.prepare("SELECT payloadJson FROM orchestration_event WHERE projectId=?1 AND eventType='reverse_parent_links_recorded'").map_err(|error| error.to_string())?;
    let events = statement
        .query_map([project_id], |row| row.get::<_, String>(0))
        .map_err(|error| error.to_string())?;
    for event in events {
        let event: Value = serde_json::from_str(&event.map_err(|error| error.to_string())?)
            .map_err(|error| error.to_string())?;
        let parent = event["parentId"]
            .as_str()
            .ok_or("REVERSE_RECONCILE_PARENT_LINK_LEDGER_INVALID")?;
        for child in event["childIds"]
            .as_array()
            .ok_or("REVERSE_RECONCILE_PARENT_LINK_LEDGER_INVALID")?
        {
            recorded.entry(parent.to_owned()).or_default().insert(
                child
                    .as_str()
                    .ok_or("REVERSE_RECONCILE_PARENT_LINK_LEDGER_INVALID")?
                    .to_owned(),
            );
        }
    }
    let mut receipts = Vec::new();
    for parent in local.iter().filter(|item| {
        parent_ids.contains(&item.entity_id)
            && item.kind != "story"
            && engine::is_standard_content(&item.fields.content)
    }) {
        let children: Vec<_> = local
            .iter()
            .filter(|item| item.parent_id.as_deref() == Some(parent.entity_id.as_str()))
            .collect();
        if children.is_empty() {
            continue;
        }
        let result = (|| {
            store::run_access(conn, project_id, run_id)?;
            let rooted = crate::commands::fs::guard::RootedPath::new(
                &root.to_string_lossy(),
                &parent.source_uri,
                false,
            )?;
            let original =
                std::fs::read_to_string(&rooted.path).map_err(|error| error.to_string())?;
            rooted.verify()?;
            if crate::commands::projects::document_hash(&original) != parent.document_hash {
                return Err("REVERSE_RECONCILE_PARENT_LINK_CHANGED".into());
            }
            let verify_children = || -> Result<(), String> {
                for child in &children {
                    let path = crate::commands::fs::guard::RootedPath::new(
                        &root.to_string_lossy(),
                        &child.source_uri,
                        false,
                    )?;
                    let text =
                        std::fs::read_to_string(&path.path).map_err(|error| error.to_string())?;
                    path.verify()?;
                    if crate::commands::projects::document_hash(&text) != child.document_hash {
                        return Err("REVERSE_RECONCILE_CHILD_LINK_CHANGED".into());
                    }
                }
                Ok(())
            };
            verify_children()?;
            let (start, end) = section_span(&original, "子项")?;
            let visible = visible_child_links(&original[start..end]);
            for child in &children {
                if recorded
                    .get(&parent.entity_id)
                    .is_some_and(|ids| ids.contains(&child.entity_id))
                    && !visible.contains(&child_href(child)?)
                {
                    return Err("REVERSE_RECONCILE_PARENT_LINK_MANUALLY_REMOVED：曾登记的子项链接已被移除或移动，保留待核验".into());
                }
            }
            let record = || {
                store::event(
                    conn,
                    project_id,
                    None,
                    Some(run_id),
                    None,
                    "reverse_parent_links_recorded",
                    json!({"parentId":parent.entity_id,"childIds":children.iter().map(|child| &child.entity_id).collect::<Vec<_>>()}),
                )
            };
            let desired = child_links_patch(&original, &children)?;
            if desired == original {
                if recorded
                    .get(&parent.entity_id)
                    .is_none_or(|ids| children.iter().any(|child| !ids.contains(&child.entity_id)))
                {
                    record()?;
                }
                return Ok(
                    json!({"entityId":parent.entity_id,"path":parent.source_uri,"state":"unchanged"}),
                );
            }
            let plan_hash = store::hash(
                json!([run_id, parent.entity_id, parent.document_hash, desired]).to_string(),
            );
            let plan_id = format!("parent-links-{}", plan_hash.trim_start_matches("sha256:"));
            let input = crate::commands::sync::reverse_fields::ReviewedFieldPlanInput {
                project_id: project_id.to_owned(),
                plan_id: plan_id.clone(),
                plan_hash: plan_hash.clone(),
                targets: vec![crate::commands::sync::reverse_fields::ReviewedFieldTarget {
                    target_id: parent.entity_id.clone(),
                    relative_path: parent.source_uri.clone(),
                    expected_document_hash: parent.document_hash.clone(),
                    proposed_content: desired.clone(),
                }],
            };
            let mut prepared =
                crate::commands::sync::reverse_fields::prepare_reviewed_fields(conn, &input)?;
            if matches!(prepared.state.as_str(), "applying" | "partial" | "unknown") {
                prepared = crate::commands::sync::reverse_fields::reconcile_reviewed_fields(
                    conn, project_id, &plan_id, &plan_hash,
                )?;
            }
            if !matches!(prepared.state.as_str(), "prepared" | "ready" | "applied") {
                return Err(format!(
                    "REVERSE_RECONCILE_PARENT_LINK_PENDING:{plan_id}:{plan_hash}:{}",
                    prepared.state
                ));
            }
            store::run_access(conn, project_id, run_id)?;
            verify_children()?;
            let applied = crate::commands::sync::reverse_fields::apply_reviewed_fields(
                conn, project_id, &plan_id, &plan_hash,
            )
            .map_err(|error| format!("{error};planId={plan_id};planHash={plan_hash}"))?;
            let actual =
                std::fs::read_to_string(&rooted.path).map_err(|error| error.to_string())?;
            rooted.verify()?;
            if applied.state != "applied" || actual != desired {
                return Err(format!(
                    "REVERSE_RECONCILE_PARENT_LINK_PENDING:planId={plan_id};planHash={plan_hash}"
                ));
            }
            record()?;
            Ok(
                json!({"entityId":parent.entity_id,"path":parent.source_uri,"state":"applied","planId":plan_id,"documentHash":crate::commands::projects::document_hash(&actual)}),
            )
        })();
        receipts.push(result.unwrap_or_else(|error: String| json!({"entityId":parent.entity_id,"path":parent.source_uri,"state":"pending","error":error,"note":"子项已登记，父项关联待完成；原文保留"})));
    }
    Ok(receipts)
}

fn persist_plan(
    conn: &Connection,
    project_id: &str,
    run_id: &str,
    review: &LoadedReview,
    targets: Vec<ReviewTarget>,
) -> Result<(ReviewPlan, String), String> {
    let plan_id = format!("reconcile-{}", uuid::Uuid::new_v4().simple());
    let field_plan_id = format!("reconcile-fields-{}", uuid::Uuid::new_v4().simple());
    let field_targets: Vec<_> = targets
        .iter()
        .filter(|target| target.action == "update")
        .map(
            |target| crate::commands::sync::reverse_fields::ReviewedFieldTarget {
                target_id: target.target_id.clone(),
                relative_path: target.path.clone(),
                expected_document_hash: target.expected_hash.clone().unwrap_or_default(),
                proposed_content: target.content.clone(),
            },
        )
        .collect();
    let field_plan_hash = store::hash(
        serde_json::to_vec(&json!({
            "projectId":project_id,"runId":run_id,"reviewHash":review.review_hash,
            "candidateHash":review.candidate_hash,"sourceManifestHash":review.source_manifest_hash,
            "localManifestHash":review.local_manifest_hash,"targets":targets
        }))
        .map_err(|error| error.to_string())?,
    );
    if !field_targets.is_empty() {
        crate::commands::sync::reverse_fields::prepare_reviewed_fields(
            conn,
            &crate::commands::sync::reverse_fields::ReviewedFieldPlanInput {
                project_id: project_id.to_owned(),
                plan_id: field_plan_id.clone(),
                plan_hash: field_plan_hash.clone(),
                targets: field_targets,
            },
        )?;
    }
    let plan = ReviewPlan {
        project_id: project_id.into(),
        run_id: run_id.into(),
        plan_id: plan_id.clone(),
        review_hash: review.review_hash.clone(),
        candidate_hash: review.candidate_hash.clone(),
        source_manifest_hash: review.source_manifest_hash.clone(),
        local_manifest_hash: review.local_manifest_hash.clone(),
        local_sources: review.local_sources.clone(),
        field_plan_id,
        field_plan_hash,
        targets,
    };
    let plan_json = serde_json::to_string(&plan).map_err(|error| error.to_string())?;
    let plan_hash = store::hash(&plan_json);
    let now = crate::models::now_ms();
    let transaction = conn
        .unchecked_transaction()
        .map_err(|error| error.to_string())?;
    transaction.execute(
        "INSERT INTO reverse_reconcile_plan(projectId,planId,planHash,state,planJson,createdAt,updatedAt) VALUES(?1,?2,?3,'prepared',?4,?5,?5)",
        params![project_id,plan_id,plan_hash,plan_json,now],
    )
    .map_err(|error| error.to_string())?;
    for target in &plan.targets {
        transaction.execute("INSERT INTO reverse_reconcile_target(projectId,planId,targetId,state,actualHash,lastError,updatedAt) VALUES(?1,?2,?3,'prepared',NULL,NULL,?4)",params![project_id,plan_id,target.target_id,now]).map_err(|error|error.to_string())?;
    }
    transaction.commit().map_err(|error| error.to_string())?;
    Ok((plan, plan_hash))
}

/// CR-173（仅 `reverse@6` 自动对账）：当已匹配父项（Feature/Epic）下的**全部**存量本地子项
/// 均已在本轮与各自的候选 1:1 精确匹配（`matched`）时，同一父项下标题唯一的新增兄弟候选若因共享领域术语
/// 被保守标为 `possible_rename` 或 `ambiguous_match`，在确定不存在任何未匹配存量兄弟被改名的前提下，
/// 安全归位为 `unmatched_candidate`，避免增量演进仓库的新增 Story 被领域共词误拦。
fn resolve_claimed_sibling_false_renames(review: &mut LoadedReview) {
    let matched_local_ids: BTreeSet<String> = review
        .items
        .iter()
        .filter(|it| it.comparison.match_state == "matched")
        .filter_map(|it| it.comparison.local_entity_id.clone())
        .collect();

    let norm = |s: &str| s.trim().to_lowercase();
    let title_counts = {
        let mut counts = BTreeMap::<(Option<String>, String, String), usize>::new();
        for it in &review.items {
            let key = (
                it.comparison.parent_key.clone(),
                norm(&it.comparison.kind),
                norm(&it.candidate.title),
            );
            *counts.entry(key).or_insert(0) += 1;
        }
        counts
    };

    for idx in 0..review.items.len() {
        let should_promote = {
            let comp = &review.items[idx].comparison;
            if !matches!(comp.match_state.as_str(), "possible_rename" | "ambiguous") {
                false
            } else if comp.parent_key.is_some() && comp.parent_entity_id.is_none() {
                false
            } else {
                let kind_norm = norm(&comp.kind);
                let title_key = (
                    comp.parent_key.clone(),
                    kind_norm.clone(),
                    norm(&review.items[idx].candidate.title),
                );
                let unique_sibling_title = title_counts.get(&title_key).copied() == Some(1);
                let local_siblings: Vec<&engine::LocalRequirement> = review
                    .local_nodes
                    .iter()
                    .filter(|loc| {
                        norm(&loc.kind) == kind_norm
                            && loc.parent_id.as_deref() == comp.parent_entity_id.as_deref()
                    })
                    .collect();
                unique_sibling_title
                    && !local_siblings.is_empty()
                    && local_siblings
                        .iter()
                        .all(|loc| matched_local_ids.contains(&loc.entity_id))
            }
        };
        if should_promote {
            let item = &mut review.items[idx];
            item.comparison.match_state = "unmatched_candidate".into();
            item.comparison.local_entity_id = None;
            item.comparison.local_source_uri = None;
            item.comparison.local_document_hash = None;
            item.comparison.mapping_id = None;
            item.local = empty_fields();
        }
    }
}

fn automatic_decisions(
    items: &[ReviewItem],
    blocked: &BTreeMap<String, Value>,
) -> (Vec<engine::ReconcileDecision>, Vec<Value>) {
    let now = crate::models::now_ms();
    let mut decisions = Vec::new();
    let mut needs_review = Vec::new();
    let mut resolved_candidates = BTreeSet::new();

    for item in items {
        let comparison = &item.comparison;
        if blocked.contains_key(&comparison.identity_id) {
            continue;
        }
        if comparison.match_state == "matched" {
            resolved_candidates.insert(comparison.candidate_key.clone());
        }
        if comparison.match_state == "unmatched_candidate" {
            let parent_resolved = comparison
                .parent_key
                .as_deref()
                .map_or(true, |parent| resolved_candidates.contains(parent));
            if item.evidence.is_empty() || !parent_resolved {
                needs_review.push(json!({
                    "candidateKey":comparison.candidate_key,
                    "kind":comparison.kind,
                    "reason":if item.evidence.is_empty() { "candidate_evidence_missing" } else { "parent_chain_unresolved" }
                }));
                continue;
            }
            decisions.push(engine::ReconcileDecision {
                identity_id: comparison.identity_id.clone(),
                path: "$candidate".into(),
                difference_hash: comparison.candidate_difference_hash.clone(),
                choice: "accept_code".into(),
                selected_value: None,
                actor: "automatic-reverse-v6".into(),
                decided_at: now,
            });
            resolved_candidates.insert(comparison.candidate_key.clone());
            continue;
        }
        if comparison.match_state != "matched" {
            needs_review.push(json!({
                "candidateKey":comparison.candidate_key,
                "kind":comparison.kind,
                "matchState":comparison.match_state,
                "reason":comparison.match_reason
            }));
            continue;
        }
        if item.evidence.is_empty() {
            needs_review.push(json!({
                "candidateKey":comparison.candidate_key,
                "kind":comparison.kind,
                "reason":"candidate_evidence_missing"
            }));
            continue;
        }
        for field in &comparison.fields {
            match field.state.as_str() {
                "same" | "converged" | "local_only" => {}
                "code_only" => decisions.push(engine::ReconcileDecision {
                    identity_id: comparison.identity_id.clone(),
                    path: field.path.clone(),
                    difference_hash: field.difference_hash.clone(),
                    choice: "accept_code".into(),
                    selected_value: None,
                    actor: "automatic-reverse-v6".into(),
                    decided_at: now,
                }),
                _ => needs_review.push(json!({
                    "candidateKey":comparison.candidate_key,
                    "kind":comparison.kind,
                    "path":field.path,
                    "state":field.state,
                    "reason":"field_change_not_safely_attributable"
                })),
            }
        }
    }

    (decisions, needs_review)
}

fn extend_baseline_confirmations(items: &[ReviewItem], targets: &mut Vec<ReviewTarget>) {
    for item in items
        .iter()
        .filter(|item| item.comparison.match_state == "matched")
    {
        let comparison = &item.comparison;
        let same_paths: BTreeSet<_> = item
            .comparison
            .fields
            .iter()
            .filter(|field| {
                field.state == "same"
                    && (field.baseline_code.is_none() || field.baseline_local.is_none())
            })
            .map(|field| field.path.clone())
            .collect();
        if same_paths.is_empty() || item.evidence.is_empty() {
            continue;
        }
        if let Some(target) = targets
            .iter_mut()
            .find(|target| target.identity_id == comparison.identity_id)
        {
            target.confirmed_paths.extend(same_paths);
            continue;
        }
        let (Some(entity_id), Some(path), Some(expected_hash)) = (
            comparison.local_entity_id.as_deref(),
            comparison.local_source_uri.as_deref(),
            comparison.local_document_hash.as_deref(),
        ) else {
            continue;
        };
        targets.push(ReviewTarget {
            target_id: format!("confirm-{}", uuid::Uuid::new_v4().simple()),
            entity_id: entity_id.into(),
            identity_id: comparison.identity_id.clone(),
            kind: comparison.kind.clone(),
            path: path.into(),
            action: "confirm".into(),
            expected_hash: Some(expected_hash.into()),
            new_hash: expected_hash.into(),
            content: String::new(),
            fields: item.local.clone(),
            code_fields: item.candidate.clone(),
            parent_entity_id: comparison.parent_entity_id.clone(),
            candidate_anchor: comparison.candidate_anchor.clone(),
            confirmed_paths: same_paths,
            criterion_mappings: item.criterion_mappings.clone(),
        });
    }
}

pub(crate) fn apply(
    conn: &Connection,
    project_id: &str,
    plan_id: &str,
    expected_plan_hash: &str,
) -> Result<Value, String> {
    execute_plan(conn, project_id, plan_id, expected_plan_hash, false, false)
}

pub(crate) fn reconcile(
    conn: &Connection,
    project_id: &str,
    plan_id: &str,
    expected_plan_hash: &str,
) -> Result<Value, String> {
    execute_plan(conn, project_id, plan_id, expected_plan_hash, true, false)
}

struct LoadedReview {
    snapshot: Value,
    review_hash: String,
    candidate_hash: String,
    source_manifest_hash: String,
    local_manifest_hash: String,
    local_sources: BTreeMap<String, String>,
    items: Vec<ReviewItem>,
    decisions: Vec<engine::ReconcileDecision>,
    local_nodes: Vec<engine::LocalRequirement>,
}

#[derive(Clone)]
struct ReviewItem {
    comparison: engine::RequirementComparison,
    candidate: engine::RequirementFields,
    local: engine::RequirementFields,
    criterion_mappings: BTreeMap<String, Option<String>>,
    evidence: Vec<Value>,
}

fn load_review(conn: &Connection, project_id: &str, run_id: &str) -> Result<LoadedReview, String> {
    let mut no_cache = None;
    load_review_with_source_cache(conn, project_id, run_id, &mut no_cache)
}

fn load_review_with_source_cache(
    conn: &Connection,
    project_id: &str,
    run_id: &str,
    verified_source_hash: &mut Option<String>,
) -> Result<LoadedReview, String> {
    store::run_access(conn, project_id, run_id)?;
    let root = std::fs::canonicalize(store::project(conn, project_id, Some("code"))?)
        .map_err(|_| "REVERSE_RECONCILE_PROJECT_UNAVAILABLE")?;
    let detail = run::get(conn, project_id, run_id)?;
    verify_reverse_v5(&detail)?;
    let snapshots = run::input_snapshots(conn, &detail)?;
    let source_manifest_hash = snapshots["__sourceScope"]["manifestHash"]
        .as_str()
        .ok_or("REVERSE_RECONCILE_SOURCE_BASELINE_MISSING")?
        .to_owned();
    if verified_source_hash.as_deref() != Some(source_manifest_hash.as_str()) {
        verify_source_current(&root, &source_manifest_hash)?;
        *verified_source_hash = Some(source_manifest_hash.clone());
    }
    let (candidate, candidate_hash) = sealed_candidate(conn, project_id, run_id)?;
    verify_candidate_evidence(&candidate, &snapshots)?;
    let candidates = engine::candidate_requirements(&candidate)?;
    let (local, local_manifest_hash, local_sources) = current_local(&root)?;
    let confirmed = load_mappings(conn, project_id)?;
    let decisions = load_decisions(conn, project_id)?;
    let comparisons =
        engine::compare_requirements_with_decisions(&candidates, &local, &confirmed, &decisions)?;
    let candidate_by_key: BTreeMap<_, _> = candidates
        .iter()
        .map(|item| (item.key.as_str(), item))
        .collect();
    let local_by_id: BTreeMap<_, _> = local
        .iter()
        .map(|item| (item.entity_id.as_str(), item))
        .collect();
    let evidence_by_id: BTreeMap<_, _> = candidate["evidenceRefs"]
        .as_array()
        .into_iter()
        .flatten()
        .filter_map(|item| item["id"].as_str().map(|id| (id, item)))
        .collect();
    let items: Vec<_> = comparisons
        .into_iter()
        .map(|comparison| {
            let candidate = candidate_by_key
                .get(comparison.candidate_key.as_str())
                .ok_or("REVERSE_RECONCILE_CANDIDATE_ITEM_MISSING")?;
            let local = comparison
                .local_entity_id
                .as_deref()
                .and_then(|id| local_by_id.get(id).copied())
                .map(|item| item.fields.clone())
                .unwrap_or_else(|| empty_fields());
            let baseline = confirmed
                .iter()
                .find(|mapping| mapping.mapping_id == comparison.identity_id);
            let criterion_mappings = map_candidate_criteria(&candidate.fields, &local, baseline);
            let evidence = comparison
                .evidence_ids
                .iter()
                .filter_map(|id| evidence_by_id.get(id.as_str()).map(|item| (*item).clone()))
                .collect();
            Ok(ReviewItem {
                comparison,
                candidate: candidate.fields.clone(),
                local,
                criterion_mappings,
                evidence,
            })
        })
        .collect::<Result<_, String>>()?;
    let item_values: Vec<Value> = items.iter().map(|item| {
        let mut comparison = serde_json::to_value(&item.comparison).unwrap_or(Value::Null);
        comparison.as_object_mut().map(|object| { object.remove("candidateDecision"); });
        if let Some(fields) = comparison["fields"].as_array_mut() {
            for field in fields { field.as_object_mut().map(|object| { object.remove("decision"); }); }
        }
        json!({"comparison":comparison,"candidate":item.candidate,"local":item.local,"evidence":item.evidence})
    }).collect();
    let review_hash = store::hash(
        serde_json::to_vec(&json!({
            "projectId":project_id,"runId":run_id,"candidateHash":candidate_hash,
            "sourceManifestHash":source_manifest_hash,"localManifestHash":local_manifest_hash,
            "items":item_values
        }))
        .map_err(|error| error.to_string())?,
    );
    let actual_items: Vec<Value> = items
        .iter()
        .map(|item| {
            let mut value = serde_json::to_value(&item.comparison).unwrap_or(Value::Null);
            value["candidate"] = serde_json::to_value(&item.candidate).unwrap_or(Value::Null);
            value["local"] = serde_json::to_value(&item.local).unwrap_or(Value::Null);
            value["evidence"] = serde_json::to_value(&item.evidence).unwrap_or(Value::Null);
            let identity_id = value["identityId"].as_str().unwrap_or_default().to_owned();
            if let Some(fields) = value["fields"].as_array_mut() {
                for field in fields {
                    let path = field["path"].as_str().unwrap_or_default();
                    let difference_hash = field["differenceHash"].as_str().unwrap_or_default();
                    if let Some(decision) = decisions.iter().find(|decision| {
                        decision.identity_id == identity_id
                            && decision.path == path
                            && decision.difference_hash == difference_hash
                    }) {
                        field["selectedValue"] =
                            decision.selected_value.clone().unwrap_or(Value::Null);
                    }
                }
            }
            value
        })
        .collect();
    let snapshot = json!({"projectId":project_id,"runId":run_id,"candidateHash":candidate_hash,
        "sourceManifestHash":source_manifest_hash,"localManifestHash":local_manifest_hash,
        "reviewHash":review_hash,"items":actual_items,"readOnly":false,"blockReasons":[]});
    Ok(LoadedReview {
        snapshot,
        review_hash,
        candidate_hash,
        source_manifest_hash,
        local_manifest_hash,
        local_sources,
        items,
        decisions,
        local_nodes: local,
    })
}

fn verify_reverse_v5(detail: &RunDetail) -> Result<(), String> {
    if !detail.definition.is_reverse() {
        return Err("REVERSE_RECONCILE_NOT_REVERSE_RUN".into());
    }
    let start = detail
        .definition
        .nodes
        .iter()
        .find(|node| node.id == "start")
        .ok_or("REVERSE_RECONCILE_TEMPLATE_MISSING")?;
    if start.config["templateRef"] != "reverse"
        || !matches!(
            start.config["templateVersion"].as_u64(),
            Some(5 | 6 | 7 | 8)
        )
        || !supports_reverse_mode(&start.config["reverseMode"])
    {
        return Err("REVERSE_RECONCILE_REQUIRES_REVERSE_V5_OR_V6".into());
    }
    Ok(())
}

fn supports_reverse_mode(mode: &Value) -> bool {
    matches!(mode.as_str(), Some("source-only" | "augment-existing"))
}

fn sealed_candidate(
    conn: &Connection,
    project_id: &str,
    run_id: &str,
) -> Result<(Value, String), String> {
    let candidates = run::reverse_candidates(conn, project_id, Some(run_id))?;
    for item in candidates {
        if item["status"] != "succeeded" || !item["validationError"].is_null() {
            continue;
        }
        let Some(candidate) = item
            .get("requirements")
            .cloned()
            .filter(|value| value["kind"] == "requirements_candidate")
        else {
            continue;
        };
        let hash = item["candidateHash"]
            .as_str()
            .map(str::to_owned)
            .unwrap_or(engine::candidate_hash(&candidate)?);
        return Ok((candidate, hash));
    }
    Err("REVERSE_RECONCILE_SEALED_CANDIDATE_MISSING".into())
}

fn verify_candidate_evidence(candidate: &Value, snapshots: &Value) -> Result<(), String> {
    let snapshot_id = snapshots["__sourceScope"]["snapshotId"]
        .as_str()
        .filter(|value| !value.is_empty())
        .ok_or("REVERSE_RECONCILE_SOURCE_SNAPSHOT_MISSING")?;
    let sources = snapshots["__reverseSources"]
        .as_object()
        .ok_or("REVERSE_RECONCILE_SOURCE_BASELINE_MISSING")?;
    let refs = candidate["evidenceRefs"]
        .as_array()
        .ok_or("REVERSE_RECONCILE_EVIDENCE_INVALID")?;
    let mut line_counts = BTreeMap::new();
    for evidence in refs {
        let path = evidence["path"]
            .as_str()
            .ok_or("REVERSE_RECONCILE_EVIDENCE_INVALID")?;
        let start = evidence["startLine"]
            .as_u64()
            .filter(|value| *value > 0)
            .ok_or("REVERSE_RECONCILE_EVIDENCE_INVALID")?;
        let end = evidence["endLine"]
            .as_u64()
            .filter(|value| *value >= start)
            .ok_or("REVERSE_RECONCILE_EVIDENCE_INVALID")?;
        let proof = sources
            .get(path)
            .ok_or("REVERSE_RECONCILE_EVIDENCE_OUTSIDE_FROZEN_SOURCE")?;
        let line_count = if let Some(count) = line_counts.get(path) {
            *count
        } else {
            let bytes = scope::read_frozen_source(snapshot_id, path, proof)
                .map_err(|_| "REVERSE_RECONCILE_FROZEN_EVIDENCE_INVALID")?;
            let text = std::str::from_utf8(&bytes)
                .map_err(|_| "REVERSE_RECONCILE_FROZEN_EVIDENCE_INVALID")?;
            let count = text.lines().count() as u64;
            line_counts.insert(path.to_owned(), count);
            count
        };
        if end > line_count {
            return Err("REVERSE_RECONCILE_EVIDENCE_OUT_OF_RANGE".into());
        }
    }
    Ok(())
}

fn verify_source_current(root: &Path, expected: &str) -> Result<(), String> {
    scope::confirm_reverse(&root.to_string_lossy(), expected).map(|_| ())
}

fn current_local(
    root: &Path,
) -> Result<
    (
        Vec<engine::LocalRequirement>,
        String,
        BTreeMap<String, String>,
    ),
    String,
> {
    let plan = root.join("docs").join("Plan");
    match std::fs::symlink_metadata(&plan) {
        Err(error) if error.kind() == std::io::ErrorKind::NotFound => {
            return Ok((
                Vec::new(),
                store::hash("reverse-reconcile-empty-plan-v1"),
                BTreeMap::new(),
            ));
        }
        Err(_) => return Err("REVERSE_RECONCILE_LOCAL_UNREADABLE".into()),
        Ok(metadata) if !metadata.is_dir() || crate::commands::fs::guard::reparse(&metadata) => {
            return Err("REVERSE_RECONCILE_LOCAL_INVALID".into())
        }
        Ok(_) => {}
    }
    let sources = crate::commands::projects::collect_requirement_sources(root)
        .map_err(|_| "REVERSE_RECONCILE_LOCAL_UNREADABLE")?;
    if !sources.complete {
        return Err("REVERSE_RECONCILE_LOCAL_UNREADABLE".into());
    }
    let mut source_map = BTreeMap::new();
    for source in &sources.sources {
        let hash = if let Some(hash) = &source.document_hash {
            hash.clone()
        } else if let Ok(bytes) = std::fs::read(root.join(&source.relative_uri)) {
            store::hash(&bytes)
        } else {
            return Err("REVERSE_RECONCILE_LOCAL_UNREADABLE".into());
        };
        source_map.insert(source.relative_uri.clone(), hash);
    }
    let local = engine::local_requirements(root)?;
    Ok((local, sources.manifest_hash, source_map))
}

fn load_mappings(
    conn: &Connection,
    project_id: &str,
) -> Result<Vec<engine::ConfirmedRequirement>, String> {
    let mut statement = conn.prepare("SELECT mappingId,candidateAnchor,kind,entityId,parentEntityId,codeFieldsJson,localFieldsJson,confirmedPathsJson,criterionMappingsJson FROM reverse_reconcile_mapping WHERE projectId=?1 ORDER BY mappingId").map_err(|error|error.to_string())?;
    let rows = statement
        .query_map([project_id], |row| {
            let code: String = row.get(5)?;
            let local: String = row.get(6)?;
            let confirmed_paths: String = row.get(7)?;
            let criterion_mappings: String = row.get(8)?;
            Ok((
                row.get::<_, String>(0)?,
                row.get::<_, String>(1)?,
                row.get::<_, String>(2)?,
                row.get::<_, Option<String>>(3)?,
                row.get::<_, Option<String>>(4)?,
                code,
                local,
                confirmed_paths,
                criterion_mappings,
            ))
        })
        .map_err(|error| error.to_string())?
        .collect::<Result<Vec<_>, _>>()
        .map_err(|error| error.to_string())?;
    rows.into_iter()
        .map(|row| {
            let (
                mapping_id,
                candidate_anchor,
                kind,
                entity_id,
                parent_entity_id,
                code,
                local,
                confirmed_paths,
                criterion_mappings,
            ) = row;
            Ok(engine::ConfirmedRequirement {
                mapping_id,
                candidate_anchor,
                kind,
                entity_id,
                parent_entity_id,
                code_fields: serde_json::from_str(&code).map_err(|error| error.to_string())?,
                local_fields: serde_json::from_str(&local).map_err(|error| error.to_string())?,
                confirmed_paths: serde_json::from_str(&confirmed_paths)
                    .map_err(|error| error.to_string())?,
                criterion_mappings: serde_json::from_str(&criterion_mappings)
                    .map_err(|error| error.to_string())?,
            })
        })
        .collect()
}

fn load_decisions(
    conn: &Connection,
    project_id: &str,
) -> Result<Vec<engine::ReconcileDecision>, String> {
    let mut statement = conn.prepare("SELECT mappingId,path,differenceHash,choice,selectedValueJson,actor,decidedAt FROM reverse_reconcile_decision WHERE projectId=?1 ORDER BY decidedAt,mappingId,path").map_err(|error|error.to_string())?;
    let rows = statement
        .query_map([project_id], |row| {
            let selected: Option<String> = row.get(4)?;
            Ok((
                row.get::<_, String>(0)?,
                row.get::<_, String>(1)?,
                row.get::<_, String>(2)?,
                row.get::<_, String>(3)?,
                selected,
                row.get::<_, String>(5)?,
                row.get::<_, i64>(6)?,
            ))
        })
        .map_err(|error| error.to_string())?
        .collect::<Result<Vec<_>, _>>()
        .map_err(|error| error.to_string())?;
    rows.into_iter()
        .map(|row| {
            let (identity_id, path, difference_hash, choice, selected, actor, decided_at) = row;
            Ok(engine::ReconcileDecision {
                identity_id,
                path,
                difference_hash,
                choice,
                selected_value: selected
                    .map(|value| serde_json::from_str(&value))
                    .transpose()
                    .map_err(|error| error.to_string())?,
                actor,
                decided_at,
            })
        })
        .collect()
}

fn verify_review_hash(review: &LoadedReview, provided: &str) -> Result<(), String> {
    if review.review_hash != provided {
        return Err("REVERSE_RECONCILE_REVIEW_CHANGED".into());
    }
    Ok(())
}

fn selected_value_bytes(value: &Value) -> usize {
    match value {
        Value::String(value) => value.len(),
        Value::Array(values) => values
            .iter()
            .map(|item| item.as_str().map(str::len).unwrap_or(usize::MAX))
            .fold(0usize, usize::saturating_add),
        _ => usize::MAX,
    }
}

fn verify_decisions(
    review: &LoadedReview,
    decisions: &[engine::ReconcileDecision],
) -> Result<(), String> {
    let by_identity: BTreeMap<_, _> = review
        .items
        .iter()
        .map(|item| (item.comparison.identity_id.as_str(), item))
        .collect();
    let mut seen = BTreeSet::new();
    for decision in decisions {
        if !seen.insert((
            decision.identity_id.as_str(),
            decision.path.as_str(),
            decision.difference_hash.as_str(),
        )) {
            return Err("REVERSE_RECONCILE_DECISION_DUPLICATE".into());
        }
        let item = by_identity
            .get(decision.identity_id.as_str())
            .ok_or("REVERSE_RECONCILE_DECISION_STALE")?;
        if !item.comparison.allows_decision(decision) {
            return Err("REVERSE_RECONCILE_DECISION_INVALID".into());
        }
        let field = item
            .comparison
            .fields
            .iter()
            .find(|field| field.path == decision.path);
        let expected = if decision.path == "$candidate" {
            &item.comparison.candidate_difference_hash
        } else {
            let field = field.ok_or("REVERSE_RECONCILE_DECISION_STALE")?;
            if field.state == "ambiguous" && decision.choice != "defer" {
                return Err("REVERSE_RECONCILE_ACCEPTANCE_NOT_SAFELY_MAPPABLE".into());
            }
            if field.code.is_null() && !matches!(decision.choice.as_str(), "keep_local" | "defer") {
                return Err("REVERSE_RECONCILE_DECISION_INVALID".into());
            }
            &field.difference_hash
        };
        if expected != &decision.difference_hash {
            return Err("REVERSE_RECONCILE_DECISION_STALE".into());
        }
    }
    engine::compare_requirements_with_decisions(
        &review
            .items
            .iter()
            .map(|item| engine::CandidateRequirement {
                key: item.comparison.candidate_key.clone(),
                kind: item.comparison.kind.clone(),
                parent_key: item.comparison.parent_key.clone(),
                fields: item.candidate.clone(),
                evidence_ids: item.comparison.evidence_ids.clone(),
            })
            .collect::<Vec<_>>(),
        &[],
        &[],
        decisions,
    )
    .map(|_| ())
}

fn build_targets(review: &LoadedReview, root: &Path) -> Result<Vec<ReviewTarget>, String> {
    let (targets, failures) = build_targets_isolated(review, root)?;
    if let Some((_, _, _, _, error)) = failures.first() {
        return Err(error.clone());
    }
    Ok(targets)
}

fn build_targets_isolated(
    review: &LoadedReview,
    root: &Path,
) -> Result<
    (
        Vec<ReviewTarget>,
        Vec<(String, String, String, String, String)>,
    ),
    String,
> {
    let decisions: BTreeMap<_, _> = review
        .decisions
        .iter()
        .map(|decision| {
            (
                (
                    decision.identity_id.as_str(),
                    decision.path.as_str(),
                    decision.difference_hash.as_str(),
                ),
                decision,
            )
        })
        .collect();
    let mut rows = Vec::new();
    let mut failures = Vec::new();
    let mut candidate_entities = BTreeMap::<String, String>::new();
    let mut next_ids = next_requirement_numbers(root, &review.local_nodes)?;
    for item in &review.items {
        let identity_id = item.comparison.identity_id.clone();
        let candidate_key = item.comparison.candidate_key.clone();
        let kind = item.comparison.kind.clone();
        let path = item
            .comparison
            .local_source_uri
            .clone()
            .unwrap_or_else(|| "$candidate".into());
        let result = (|| -> Result<(), String> {
            let comparison = &item.comparison;
            let mut resolved_fields = item.local.clone();
            let mut changed = false;
            if let Some(entity_id) = comparison.local_entity_id.as_deref() {
                if comparison.match_state == "matched" {
                    candidate_entities
                        .insert(comparison.candidate_key.clone(), entity_id.to_owned());
                }
                if comparison.match_state != "matched" {
                    return Ok(());
                }
                let mut updated = false;
                let mut confirmed_paths = BTreeSet::new();
                let mut criterion_mappings = item.criterion_mappings.clone();
                for field in &comparison.fields {
                    if field.state == "same" || field.state == "converged" {
                        continue;
                    }
                    let decision = decisions
                        .get(&(
                            comparison.identity_id.as_str(),
                            field.path.as_str(),
                            field.difference_hash.as_str(),
                        ))
                        .copied();
                    let Some(decision) = decision else {
                        continue;
                    };
                    if decision.choice != "defer" {
                        confirmed_paths.insert(field.path.clone());
                    }
                    let value = match decision.choice.as_str() {
                        "accept_code" => field.code.clone(),
                        "manual_merge" => decision
                            .selected_value
                            .clone()
                            .ok_or("REVERSE_RECONCILE_SELECTED_VALUE_REQUIRED")?,
                        "keep_local" | "defer" => continue,
                        _ => return Err("REVERSE_RECONCILE_DECISION_INVALID".into()),
                    };
                    if value == field.local {
                        continue;
                    }
                    set_field(
                        &mut resolved_fields,
                        &field.path,
                        &value,
                        entity_id,
                        &item.candidate,
                        &mut criterion_mappings,
                    )?;
                    changed = true;
                    updated = true;
                }
                if updated {
                    let relative_path = comparison
                        .local_source_uri
                        .as_deref()
                        .ok_or("REVERSE_RECONCILE_LOCAL_SOURCE_MISSING")?;
                    if !relative_path.starts_with("docs/Plan/") {
                        return Err("REVERSE_RECONCILE_LOCAL_PATH_INVALID".into());
                    }
                    let absolute = files::checked_path(root, relative_path)?;
                    let current = std::fs::read_to_string(&absolute)
                        .map_err(|_| "REVERSE_RECONCILE_LOCAL_UNREADABLE")?;
                    let actual_hash = crate::commands::projects::document_hash(&current);
                    if comparison.local_document_hash.as_deref() != Some(actual_hash.as_str()) {
                        return Err("REVERSE_RECONCILE_LOCAL_CHANGED".into());
                    }
                    let content = patch_document(&current, &resolved_fields, &item.local)?;
                    crate::commands::projects::validate_ai_requirement_edit(
                        Some(&current),
                        &content,
                    )?;
                    let new_hash = crate::commands::projects::document_hash(&content);
                    rows.push(ReviewTarget {
                        target_id: format!("field-{}", uuid::Uuid::new_v4().simple()),
                        entity_id: entity_id.into(),
                        identity_id: comparison.identity_id.clone(),
                        kind: comparison.kind.clone(),
                        path: relative_path.into(),
                        action: "update".into(),
                        expected_hash: comparison.local_document_hash.clone(),
                        new_hash,
                        content,
                        fields: resolved_fields,
                        code_fields: item.candidate.clone(),
                        parent_entity_id: comparison.parent_entity_id.clone(),
                        candidate_anchor: comparison.candidate_anchor.clone(),
                        confirmed_paths,
                        criterion_mappings,
                    });
                } else if !confirmed_paths.is_empty() {
                    let relative_path = comparison
                        .local_source_uri
                        .as_deref()
                        .ok_or("REVERSE_RECONCILE_LOCAL_SOURCE_MISSING")?;
                    let actual_hash = comparison
                        .local_document_hash
                        .as_deref()
                        .ok_or("REVERSE_RECONCILE_LOCAL_SOURCE_MISSING")?;
                    rows.push(ReviewTarget {
                        target_id: format!("confirm-{}", uuid::Uuid::new_v4().simple()),
                        entity_id: entity_id.into(),
                        identity_id: comparison.identity_id.clone(),
                        kind: comparison.kind.clone(),
                        path: relative_path.into(),
                        action: "confirm".into(),
                        expected_hash: Some(actual_hash.into()),
                        new_hash: actual_hash.into(),
                        content: String::new(),
                        fields: item.local.clone(),
                        code_fields: item.candidate.clone(),
                        parent_entity_id: comparison.parent_entity_id.clone(),
                        candidate_anchor: comparison.candidate_anchor.clone(),
                        confirmed_paths,
                        criterion_mappings,
                    });
                }
                if changed {
                    return Ok(());
                }
            } else if comparison.match_state != "unmatched_candidate" {
                return Ok(());
            }
            if comparison.local_entity_id.is_none() {
                let candidate_decision = decisions
                    .get(&(
                        comparison.identity_id.as_str(),
                        "$candidate",
                        comparison.candidate_difference_hash.as_str(),
                    ))
                    .copied();
                if !candidate_decision.is_some_and(|decision| decision.choice == "accept_code") {
                    return Ok(());
                }
                let parent_entity_id = if let Some(parent_key) = comparison.parent_key.as_deref() {
                    Some(
                        candidate_entities
                            .get(parent_key)
                            .cloned()
                            .or_else(|| comparison.parent_entity_id.clone())
                            .ok_or("REVERSE_RECONCILE_PARENT_UNRESOLVED")?,
                    )
                } else {
                    None
                };
                let prefix = match comparison.kind.as_str() {
                    "epic" => "EPIC",
                    "feature" => "FEAT",
                    "story" => "STORY",
                    _ => return Err("REVERSE_RECONCILE_KIND_INVALID".into()),
                };
                let number = next_ids
                    .get_mut(prefix)
                    .ok_or("REVERSE_RECONCILE_ID_PREFIX_INVALID")?;
                *number += 1;
                let entity_id = if *number < 1000 {
                    format!("{prefix}-{number:03}")
                } else {
                    format!("{prefix}-{number}")
                };
                let directory = match comparison.kind.as_str() {
                    "epic" => "Epic",
                    "feature" => "Feature",
                    "story" => "Story",
                    _ => unreachable!(),
                };
                let title = item.candidate.title.trim();
                let file_name = format!("{entity_id}-{}.md", safe_filename(title));
                let path = format!("docs/Plan/{directory}/{file_name}");
                validate_create_target_path(root, &path)?;
                let content = create_document(
                    &entity_id,
                    &comparison.kind,
                    parent_entity_id.as_deref(),
                    &item.candidate,
                    &item.evidence,
                )?;
                crate::commands::projects::validate_ai_requirement_edit(None, &content)?;
                let hash = crate::commands::projects::document_hash(&content);
                rows.push(ReviewTarget {
                    target_id: format!("create-{}", uuid::Uuid::new_v4().simple()),
                    entity_id: entity_id.clone(),
                    identity_id: comparison.identity_id.clone(),
                    kind: comparison.kind.clone(),
                    path,
                    action: "create".into(),
                    expected_hash: None,
                    new_hash: hash,
                    content,
                    fields: item.candidate.clone(),
                    code_fields: item.candidate.clone(),
                    parent_entity_id,
                    candidate_anchor: comparison.candidate_anchor.clone(),
                    confirmed_paths: engine::all_requirement_field_paths(),
                    criterion_mappings: item
                        .candidate
                        .acceptance_criteria_ids
                        .iter()
                        .enumerate()
                        .map(|(index, candidate_id)| {
                            (
                                candidate_id.clone(),
                                Some(format!("AC-{entity_id}-{:02}", index + 1)),
                            )
                        })
                        .collect(),
                });
                candidate_entities.insert(comparison.candidate_key.clone(), entity_id);
            }
            Ok(())
        })();
        if let Err(error) = result {
            candidate_entities.remove(&candidate_key);
            failures.push((identity_id, candidate_key, kind, path, error));
        }
    }
    Ok((rows, failures))
}

fn upsert_mapping(
    conn: &Connection,
    project_id: &str,
    comparison: &engine::RequirementComparison,
    entity_id: &str,
    code_fields: &engine::RequirementFields,
    local_fields: &engine::RequirementFields,
    confirmed_paths: &BTreeSet<String>,
    criterion_mappings_input: &BTreeMap<String, Option<String>>,
) -> Result<(), String> {
    if confirmed_paths.iter().any(|path| {
        !engine::all_requirement_field_paths().contains(path)
            && !engine::valid_requirement_path(path)
    }) {
        return Err("REVERSE_RECONCILE_FIELD_PATH_INVALID".into());
    }
    let existing = conn
        .query_row(
            "SELECT codeFieldsJson,localFieldsJson,confirmedPathsJson,criterionMappingsJson FROM reverse_reconcile_mapping WHERE projectId=?1 AND mappingId=?2",
            params![project_id, comparison.identity_id],
            |row| {
                Ok((
                    row.get::<_, String>(0)?,
                    row.get::<_, String>(1)?,
                    row.get::<_, String>(2)?,
                    row.get::<_, String>(3)?,
                ))
            },
        )
        .optional()
        .map_err(|error| error.to_string())?;
    let (previous_code, previous_local, mut all_confirmed_paths, mut criterion_mappings) =
        if let Some((code, local, paths, mappings)) = existing {
            (
                serde_json::from_str::<engine::RequirementFields>(&code)
                    .map_err(|error| error.to_string())?,
                serde_json::from_str::<engine::RequirementFields>(&local)
                    .map_err(|error| error.to_string())?,
                serde_json::from_str::<BTreeSet<String>>(&paths)
                    .map_err(|error| error.to_string())?,
                serde_json::from_str::<BTreeMap<String, Option<String>>>(&mappings)
                    .map_err(|error| error.to_string())?,
            )
        } else {
            (
                empty_fields(),
                empty_fields(),
                BTreeSet::new(),
                BTreeMap::new(),
            )
        };
    let next_code = merge_confirmed_fields(
        &previous_code,
        code_fields,
        confirmed_paths,
        criterion_mappings_input,
        true,
    )?;
    let next_local = merge_confirmed_fields(
        &previous_local,
        local_fields,
        confirmed_paths,
        criterion_mappings_input,
        false,
    )?;
    if confirmed_paths.contains("acceptanceCriteria") {
        criterion_mappings = criterion_mappings_input.clone();
    } else {
        for path in confirmed_paths.iter().filter(|path| {
            path.starts_with("acceptanceCriteria:")
                && !path.starts_with("acceptanceCriteria:local:")
        }) {
            let id = path
                .strip_prefix("acceptanceCriteria:")
                .ok_or("REVERSE_RECONCILE_FIELD_PATH_INVALID")?;
            if let Some(mapped) = criterion_mappings_input.get(id) {
                criterion_mappings.insert(id.to_owned(), mapped.clone());
            }
        }
    }
    all_confirmed_paths.extend(confirmed_paths.iter().cloned());
    let now = crate::models::now_ms();
    // 编号被新一轮逆向重新创建后，旧运行指向同一实体编号的映射已失效；实体与已确认映射
    // 必须保持一对一，否则下一轮比较会因重复 entityId 报 reverse_reconcile_mapping_duplicate。
    conn.execute(
        "DELETE FROM reverse_reconcile_mapping WHERE projectId=?1 AND entityId=?2 AND mappingId<>?3",
        params![project_id, entity_id, comparison.identity_id],
    )
    .map_err(|error| error.to_string())?;
    conn.execute("INSERT INTO reverse_reconcile_mapping(projectId,mappingId,candidateAnchor,kind,entityId,parentEntityId,codeFieldsJson,localFieldsJson,confirmedPathsJson,criterionMappingsJson,updatedAt) VALUES(?1,?2,?3,?4,?5,?6,?7,?8,?9,?10,?11) ON CONFLICT(projectId,mappingId) DO UPDATE SET candidateAnchor=excluded.candidateAnchor,kind=excluded.kind,entityId=excluded.entityId,parentEntityId=excluded.parentEntityId,codeFieldsJson=excluded.codeFieldsJson,localFieldsJson=excluded.localFieldsJson,confirmedPathsJson=excluded.confirmedPathsJson,criterionMappingsJson=excluded.criterionMappingsJson,updatedAt=excluded.updatedAt",
        params![project_id,comparison.identity_id,comparison.candidate_anchor,comparison.kind,entity_id,comparison.parent_entity_id,serde_json::to_string(&next_code).map_err(|error|error.to_string())?,serde_json::to_string(&next_local).map_err(|error|error.to_string())?,serde_json::to_string(&all_confirmed_paths).map_err(|error|error.to_string())?,serde_json::to_string(&criterion_mappings).map_err(|error|error.to_string())?,now]).map_err(|error|error.to_string())?;
    Ok(())
}

fn merge_confirmed_fields(
    baseline: &engine::RequirementFields,
    next: &engine::RequirementFields,
    confirmed_paths: &BTreeSet<String>,
    criterion_mappings: &BTreeMap<String, Option<String>>,
    code_side: bool,
) -> Result<engine::RequirementFields, String> {
    let mut merged = baseline.clone();
    for path in confirmed_paths {
        match path.as_str() {
            "title" => merged.title = next.title.clone(),
            "content" => merged.content = next.content.clone(),
            "acceptanceCriteria" => {
                merged.acceptance_criteria = next.acceptance_criteria.clone();
                merged.acceptance_criteria_ids = next.acceptance_criteria_ids.clone();
            }
            path if path.starts_with("acceptanceCriteria:") => {
                let id = path
                    .strip_prefix("acceptanceCriteria:")
                    .ok_or("REVERSE_RECONCILE_FIELD_PATH_INVALID")?;
                if !id.starts_with("local:") {
                    merge_confirmed_criterion(
                        &mut merged,
                        next,
                        id,
                        criterion_mappings,
                        code_side,
                    )?;
                }
            }
            _ => return Err("REVERSE_RECONCILE_FIELD_PATH_INVALID".into()),
        }
    }
    Ok(merged)
}

fn merge_confirmed_criterion(
    baseline: &mut engine::RequirementFields,
    next: &engine::RequirementFields,
    candidate_id: &str,
    criterion_mappings: &BTreeMap<String, Option<String>>,
    code_side: bool,
) -> Result<(), String> {
    let item_id = if code_side {
        candidate_id
    } else {
        let Some(local_id) = criterion_mappings
            .get(candidate_id)
            .and_then(Option::as_deref)
        else {
            return Ok(());
        };
        local_id
    };
    let next_matches: Vec<_> = next
        .acceptance_criteria_ids
        .iter()
        .enumerate()
        .filter(|(_, id)| id.as_str() == item_id)
        .map(|(index, _)| index)
        .collect();
    if next_matches.len() != 1 {
        return Err("REVERSE_RECONCILE_ACCEPTANCE_NOT_SAFELY_MAPPABLE".into());
    }
    let next_index = next_matches[0];
    let value = next
        .acceptance_criteria
        .get(next_index)
        .ok_or("REVERSE_RECONCILE_ACCEPTANCE_NOT_SAFELY_MAPPABLE")?
        .clone();
    let baseline_matches: Vec<_> = baseline
        .acceptance_criteria_ids
        .iter()
        .enumerate()
        .filter(|(_, id)| id.as_str() == item_id)
        .map(|(index, _)| index)
        .collect();
    match baseline_matches.as_slice() {
        [index] => baseline.acceptance_criteria[*index] = value,
        [] => {
            baseline.acceptance_criteria_ids.push(item_id.to_owned());
            baseline.acceptance_criteria.push(value);
        }
        _ => return Err("REVERSE_RECONCILE_ACCEPTANCE_NOT_SAFELY_MAPPABLE".into()),
    }
    Ok(())
}

fn empty_fields() -> engine::RequirementFields {
    engine::RequirementFields {
        title: String::new(),
        content: String::new(),
        acceptance_criteria: Vec::new(),
        acceptance_criteria_ids: Vec::new(),
    }
}

fn map_candidate_criteria(
    candidate: &engine::RequirementFields,
    local: &engine::RequirementFields,
    baseline: Option<&engine::ConfirmedRequirement>,
) -> BTreeMap<String, Option<String>> {
    candidate
        .acceptance_criteria_ids
        .iter()
        .zip(&candidate.acceptance_criteria)
        .filter_map(|(candidate_id, text)| {
            engine::resolve_criterion_mapping(candidate_id, text, local, baseline)
                .ok()
                .map(|mapped| (candidate_id.clone(), mapped))
        })
        .collect()
}

fn next_requirement_numbers(
    root: &Path,
    local: &[engine::LocalRequirement],
) -> Result<BTreeMap<&'static str, u64>, String> {
    let mut result = BTreeMap::from([("EPIC", 0u64), ("FEAT", 0u64), ("STORY", 0u64)]);
    for item in local {
        let Some((prefix, number)) = item.entity_id.split_once('-') else {
            continue;
        };
        let Ok(number) = number.parse::<u64>() else {
            continue;
        };
        if let Some(current) = result.get_mut(prefix) {
            *current = (*current).max(number);
        }
    }
    fn scan(
        root: &Path,
        dir: &Path,
        regex: &regex::Regex,
        result: &mut BTreeMap<&'static str, u64>,
    ) -> Result<(), String> {
        let entries = std::fs::read_dir(dir).map_err(|_| "REVERSE_RECONCILE_LOCAL_UNREADABLE")?;
        for entry in entries {
            let entry = entry.map_err(|_| "REVERSE_RECONCILE_LOCAL_UNREADABLE")?;
            let path = entry.path();
            let metadata = std::fs::symlink_metadata(&path)
                .map_err(|_| "REVERSE_RECONCILE_LOCAL_UNREADABLE")?;
            if crate::commands::fs::guard::reparse(&metadata) {
                return Err("REVERSE_RECONCILE_LOCAL_INVALID".into());
            }
            if metadata.is_dir() {
                scan(root, &path, regex, result)?;
                continue;
            }
            if !metadata.is_file() {
                continue;
            }
            let relative = path
                .strip_prefix(root)
                .map_err(|_| "REVERSE_RECONCILE_TARGET_PATH_INVALID")?;
            let name = relative
                .file_name()
                .and_then(|value| value.to_str())
                .unwrap_or_default();
            let mut text = name.to_owned();
            if path
                .extension()
                .and_then(|value| value.to_str())
                .is_some_and(|extension| extension.eq_ignore_ascii_case("md"))
            {
                text.push('\n');
                text.push_str(
                    &std::fs::read_to_string(&path)
                        .map_err(|_| "REVERSE_RECONCILE_LOCAL_UNREADABLE")?,
                );
            }
            for found in regex.captures_iter(&text) {
                let Some(full) = found.get(0).map(|capture| capture.as_str()) else {
                    continue;
                };
                let Some((prefix, number)) = full.split_once('-') else {
                    continue;
                };
                let Ok(number) = number.parse::<u64>() else {
                    continue;
                };
                if let Some(current) = result.get_mut(prefix) {
                    *current = (*current).max(number);
                }
            }
        }
        Ok(())
    }
    let regex =
        regex::Regex::new(r"\b(?:EPIC|FEAT|STORY)-\d+\b").map_err(|error| error.to_string())?;
    let plan = root.join("docs").join("Plan");
    for directory in ["Epic", "Feature", "Story"] {
        let path = plan.join(directory);
        match std::fs::symlink_metadata(&path) {
            Ok(metadata)
                if metadata.is_dir() && !crate::commands::fs::guard::reparse(&metadata) =>
            {
                scan(root, &path, &regex, &mut result)?
            }
            Ok(_) => return Err("REVERSE_RECONCILE_LOCAL_INVALID".into()),
            Err(error) if error.kind() == std::io::ErrorKind::NotFound => (),
            Err(_) => return Err("REVERSE_RECONCILE_LOCAL_UNREADABLE".into()),
        }
    }
    Ok(result)
}

fn safe_filename(title: &str) -> String {
    let value: String = title
        .trim()
        .chars()
        .map(|character| {
            if matches!(
                character,
                '\\' | '/' | ':' | '*' | '?' | '"' | '<' | '>' | '|'
            ) || character.is_control()
            {
                '-'
            } else if character.is_whitespace() {
                '-'
            } else {
                character
            }
        })
        .collect();
    let clean = value
        .trim_matches(['-', '.'])
        .chars()
        .take(60)
        .collect::<String>();
    if clean.is_empty() {
        "reverse-candidate".into()
    } else {
        clean
    }
}

fn create_document(
    entity_id: &str,
    kind: &str,
    parent: Option<&str>,
    fields: &engine::RequirementFields,
    evidence: &[Value],
) -> Result<String, String> {
    if engine::is_standard_content(fields.content.trim()) {
        let title = serde_json::to_string(&fields.title).map_err(|error| error.to_string())?;
        let parent = parent
            .map(|id| format!("parent: {id}\n"))
            .unwrap_or_default();
        let mut content = format!("---\nid: {entity_id}\ntype: {kind}\n{parent}title: {title}\nstatus: 待确认\n---\n\n# {entity_id}：{}\n\n## 业务说明\n\n{}\n\n", fields.title, fields.content.trim());
        if kind == "story" {
            content.push_str("## 验收标准\n\n");
            for (index, criterion) in fields.acceptance_criteria.iter().enumerate() {
                content.push_str(&format!(
                    "- AC-{entity_id}-{:02}：{}\n",
                    index + 1,
                    criterion_body(criterion)
                ));
            }
            content.push('\n');
        } else {
            content.push_str("## 子项\n\n待核验：尚无本轮已登记子项。\n\n");
        }
        content.push_str(
            "## 相关文档\n\n待核验：适用的 PRD／LLD／UI／DB 资料及不适用依据尚未登记。\n",
        );
        return Ok(content);
    }
    let mut content = format!("---\nid: {entity_id}\ntype: {kind}\n");
    if let Some(parent) = parent {
        content.push_str(&format!("parent: {parent}\n"));
    }
    content.push_str(&format!(
        "title: {}\nstatus: 待确认\n---\n\n# {}\n\n## 业务说明\n\n{}\n\n## 验收标准\n",
        fields.title.replace(['\r', '\n'], " "),
        fields.title.replace(['\r', '\n'], " "),
        fields.content.trim()
    ));
    for (index, criterion) in fields.acceptance_criteria.iter().enumerate() {
        let id = format!("AC-{entity_id}-{:02}", index + 1);
        content.push_str(&format!("\n- {id}：{}", criterion_body(criterion)));
    }
    if !evidence.is_empty() {
        content.push_str("\n\n## 源码证据\n");
        for item in evidence {
            let path = item["path"]
                .as_str()
                .ok_or("REVERSE_RECONCILE_EVIDENCE_INVALID")?;
            let start = item["startLine"]
                .as_u64()
                .ok_or("REVERSE_RECONCILE_EVIDENCE_INVALID")?;
            let end = item["endLine"]
                .as_u64()
                .ok_or("REVERSE_RECONCILE_EVIDENCE_INVALID")?;
            let id = item["id"]
                .as_str()
                .ok_or("REVERSE_RECONCILE_EVIDENCE_INVALID")?;
            content.push_str(&format!("\n- `{path}:{start}-{end}`（{id}）"));
        }
    }
    content.push_str("\n\n");
    Ok(content)
}

#[derive(Clone, Copy)]
struct LineSpan {
    start: usize,
    content_end: usize,
    end: usize,
}

fn line_spans(text: &str) -> Vec<LineSpan> {
    let bytes = text.as_bytes();
    let mut spans = Vec::new();
    let mut start = 0;
    while start < bytes.len() {
        let end = bytes[start..]
            .iter()
            .position(|byte| *byte == b'\n')
            .map(|offset| start + offset + 1)
            .unwrap_or(bytes.len());
        let content_end = if end > start && bytes[end - 1] == b'\n' {
            if end > start + 1 && bytes[end - 2] == b'\r' {
                end - 2
            } else {
                end - 1
            }
        } else {
            end
        };
        spans.push(LineSpan {
            start,
            content_end,
            end,
        });
        start = end;
    }
    spans
}

fn line_text<'a>(text: &'a str, span: LineSpan) -> &'a str {
    &text[span.start..span.content_end]
}

fn section_span(text: &str, title: &str) -> Result<(usize, usize), String> {
    let spans = line_spans(text);
    let marker = format!("## {title}");
    let mut fence: Option<(char, usize)> = None;
    let mut headings = Vec::new();
    for (index, span) in spans.iter().enumerate() {
        let line = line_text(text, *span);
        let trimmed = line.trim();
        let structural =
            line.len() - line.trim_start_matches(' ').len() <= 3 && !line.starts_with('\t');
        if structural && (trimmed.starts_with("```") || trimmed.starts_with("~~~")) {
            let character = trimmed.chars().next().unwrap();
            let size = trimmed
                .chars()
                .take_while(|value| *value == character)
                .count();
            match fence {
                Some((opening, length))
                    if opening == character
                        && size >= length
                        && trimmed[size..].trim().is_empty() =>
                {
                    fence = None
                }
                None => fence = Some((character, size)),
                _ => (),
            }
        } else if fence.is_none() && line.starts_with("## ") {
            headings.push(index);
        }
    }
    let starts: Vec<_> = headings
        .iter()
        .copied()
        .filter(|index| line_text(text, spans[*index]) == marker)
        .collect();
    if starts.len() != 1 {
        return Err("REVERSE_RECONCILE_FIELD_NOT_UNIQUELY_LOCATED".into());
    }
    let heading = spans[starts[0]];
    let end = headings
        .iter()
        .find(|index| **index > starts[0])
        .map(|index| spans[*index].start)
        .unwrap_or(text.len());
    Ok((heading.end, end))
}

fn append_span_edit(
    edits: &mut Vec<(usize, usize, String)>,
    start: usize,
    end: usize,
    replacement: String,
) {
    edits.push((start, end, replacement));
}

fn apply_span_edits(text: &str, mut edits: Vec<(usize, usize, String)>) -> Result<String, String> {
    edits.sort_by(|left, right| right.0.cmp(&left.0));
    let mut previous_start = text.len();
    let mut output = text.to_owned();
    for (start, end, replacement) in edits {
        if start > end || end > previous_start || end > output.len() {
            return Err("REVERSE_RECONCILE_PATCH_OVERLAP".into());
        }
        output.replace_range(start..end, &replacement);
        previous_start = start;
    }
    Ok(output)
}

fn normalized_section_content(text: &str) -> String {
    text.lines()
        .map(str::trim)
        .filter(|line| !line.is_empty())
        .collect::<Vec<_>>()
        .join("\n")
}

fn section_content_span(text: &str, title: &str) -> Result<(usize, usize), String> {
    let (start, end) = section_span(text, title)?;
    let lines: Vec<_> = line_spans(text)
        .into_iter()
        .filter(|span| span.start >= start && span.end <= end)
        .collect();
    let first = lines
        .iter()
        .position(|span| !line_text(text, *span).trim().is_empty());
    let Some(first) = first else {
        return Ok((start, start));
    };
    let last = lines
        .iter()
        .rposition(|span| !line_text(text, *span).trim().is_empty())
        .ok_or("REVERSE_RECONCILE_FIELD_NOT_UNIQUELY_LOCATED")?;
    Ok((lines[first].start, lines[last].end))
}

fn patch_document(
    original: &str,
    next: &engine::RequirementFields,
    old: &engine::RequirementFields,
) -> Result<String, String> {
    let mut edits = Vec::new();
    let spans = line_spans(original);
    if next.acceptance_criteria != old.acceptance_criteria
        || next.acceptance_criteria_ids != old.acceptance_criteria_ids
    {
        let (section_start, section_end) = section_span(original, "验收标准")?;
        let criteria = crate::commands::projects::acceptance_criteria(original);
        if criteria.len() != old.acceptance_criteria.len()
            || criteria.len() != old.acceptance_criteria_ids.len()
            || next.acceptance_criteria.len() != next.acceptance_criteria_ids.len()
            || criteria
                .iter()
                .zip(&old.acceptance_criteria_ids)
                .any(|(criterion, id)| criterion.id != *id)
            || next
                .acceptance_criteria_ids
                .iter()
                .collect::<BTreeSet<_>>()
                .len()
                != next.acceptance_criteria_ids.len()
        {
            return Err("REVERSE_RECONCILE_ACCEPTANCE_NOT_SAFELY_MAPPABLE".into());
        }

        let old_ids: BTreeSet<_> = old
            .acceptance_criteria_ids
            .iter()
            .map(String::as_str)
            .collect();
        let mut appended = Vec::new();
        for criterion in &criteria {
            let old_index = old
                .acceptance_criteria_ids
                .iter()
                .position(|id| id == &criterion.id)
                .ok_or("REVERSE_RECONCILE_ACCEPTANCE_NOT_SAFELY_MAPPABLE")?;
            let next_index = next
                .acceptance_criteria_ids
                .iter()
                .position(|id| id == &criterion.id)
                .ok_or("REVERSE_RECONCILE_ACCEPTANCE_NOT_SAFELY_MAPPABLE")?;
            let new_value = &next.acceptance_criteria[next_index];
            if new_value == &old.acceptance_criteria[old_index] {
                continue;
            }
            let span = *spans
                .get(criterion.line.saturating_sub(1))
                .ok_or("REVERSE_RECONCILE_ACCEPTANCE_NOT_SAFELY_MAPPABLE")?;
            if span.start < section_start || span.end > section_end {
                return Err("REVERSE_RECONCILE_ACCEPTANCE_NOT_SAFELY_MAPPABLE".into());
            }
            let line = line_text(original, span);
            let label = line
                .find(&criterion.id)
                .ok_or("REVERSE_RECONCILE_ACCEPTANCE_NOT_SAFELY_MAPPABLE")?;
            if line[label + criterion.id.len()..].contains(&criterion.id) {
                return Err("REVERSE_RECONCILE_ACCEPTANCE_NOT_SAFELY_MAPPABLE".into());
            }
            let body_start = label + criterion.id.len();
            let suffix = &line[body_start..];
            let separator_len = suffix
                .char_indices()
                .take_while(|(_, character)| {
                    character.is_whitespace()
                        || matches!(character, '：' | ':' | '|' | '(' | ')' | '*' | '_')
                })
                .map(|(index, character)| index + character.len_utf8())
                .last()
                .unwrap_or(0);
            if separator_len == 0 {
                return Err("REVERSE_RECONCILE_ACCEPTANCE_NOT_SAFELY_MAPPABLE".into());
            }
            let value_start = body_start + separator_len;
            let value_end = line.trim_end().len();
            let safe_value = criterion_body(new_value).replace(['\r', '\n'], " ");
            if safe_value.trim().is_empty() || safe_value.contains(criterion.id.as_str()) {
                return Err("REVERSE_RECONCILE_ACCEPTANCE_NOT_SAFELY_MAPPABLE".into());
            }
            append_span_edit(
                &mut edits,
                span.start + value_start,
                span.start + value_end,
                safe_value,
            );
        }

        for (id, value) in next
            .acceptance_criteria_ids
            .iter()
            .zip(&next.acceptance_criteria)
        {
            if old_ids.contains(id.as_str()) {
                continue;
            }
            let body = criterion_body(value).replace(['\r', '\n'], " ");
            if !id.starts_with("AC-")
                || id.chars().any(char::is_whitespace)
                || body.trim().is_empty()
                || id.contains(&body)
            {
                return Err("REVERSE_RECONCILE_ACCEPTANCE_NOT_SAFELY_MAPPABLE".into());
            }
            appended.push(format!("- {id}：{body}"));
        }
        if !appended.is_empty() {
            let separator = if original[..section_end].ends_with("\n\n")
                || original[..section_end].ends_with("\r\n\r\n")
            {
                ""
            } else if original[..section_end].ends_with('\n') {
                "\n"
            } else {
                if original.contains("\r\n") {
                    "\r\n\r\n"
                } else {
                    "\n\n"
                }
            };
            let line_ending = if original.contains("\r\n") {
                "\r\n"
            } else {
                "\n"
            };
            let appended = appended.join(line_ending);
            append_span_edit(
                &mut edits,
                section_end,
                section_end,
                format!("{separator}{appended}{line_ending}"),
            );
        }
    }
    if next.title != old.title {
        if next.title.contains(['\r', '\n']) || next.title.trim().is_empty() {
            return Err("REVERSE_RECONCILE_TITLE_INVALID".into());
        }
        let headings: Vec<_> = spans
            .iter()
            .copied()
            .filter(|span| {
                let line = line_text(original, *span).trim();
                line.starts_with("# ") && !line.starts_with("## ") && line.ends_with(&old.title)
            })
            .collect();
        if headings.len() != 1 {
            return Err("REVERSE_RECONCILE_TITLE_NOT_UNIQUELY_LOCATED".into());
        }
        let heading = headings[0];
        let heading_text = line_text(original, heading);
        let heading_prefix = heading_text
            .strip_suffix(&old.title)
            .ok_or("REVERSE_RECONCILE_TITLE_NOT_UNIQUELY_LOCATED")?;
        if !heading_prefix.trim_start().starts_with("# ") {
            return Err("REVERSE_RECONCILE_TITLE_NOT_UNIQUELY_LOCATED".into());
        }
        append_span_edit(
            &mut edits,
            heading.start + heading_prefix.len(),
            heading.start + heading_text.len(),
            next.title.clone(),
        );
        if spans
            .first()
            .is_some_and(|span| line_text(original, *span).trim() == "---")
        {
            let close = spans
                .iter()
                .enumerate()
                .skip(1)
                .find(|(_, span)| line_text(original, **span).trim() == "---")
                .map(|(index, _)| index)
                .ok_or("REVERSE_RECONCILE_TITLE_NOT_UNIQUELY_LOCATED")?;
            let title_lines: Vec<_> = spans[..close]
                .iter()
                .copied()
                .filter(|span| {
                    line_text(original, *span)
                        .trim_start()
                        .starts_with("title:")
                })
                .collect();
            if title_lines.len() > 1 {
                return Err("REVERSE_RECONCILE_TITLE_NOT_UNIQUELY_LOCATED".into());
            }
            if let Some(span) = title_lines.first().copied() {
                let line = line_text(original, span);
                let colon = line
                    .find(':')
                    .ok_or("REVERSE_RECONCILE_TITLE_NOT_UNIQUELY_LOCATED")?;
                let rest = &line[colon + 1..];
                let leading = rest.len() - rest.trim_start().len();
                let raw = rest.trim();
                let unquoted = raw.trim_matches(['\'', '"']);
                if unquoted != old.title {
                    return Err("REVERSE_RECONCILE_TITLE_NOT_UNIQUELY_LOCATED".into());
                }
                let quote = raw
                    .chars()
                    .next()
                    .filter(|character| matches!(character, '\'' | '"'));
                let value = if let Some(quote) = quote {
                    format!(
                        "{quote}{}{quote}",
                        next.title.replace(quote, &format!("\\{quote}"))
                    )
                } else {
                    next.title.clone()
                };
                let value_start = colon + 1 + leading;
                append_span_edit(
                    &mut edits,
                    span.start + value_start,
                    span.start + line.trim_end().len(),
                    value,
                );
            }
        }
    }
    if next.content != old.content {
        let (start, end) = section_span(original, "业务说明")?;
        let current = normalized_section_content(&original[start..end]);
        if current != normalized_section_content(&old.content) {
            return Err("REVERSE_RECONCILE_CONTENT_NOT_SAFELY_MAPPABLE".into());
        }
        let (content_start, content_end) = section_content_span(original, "业务说明")?;
        let mut replacement = next
            .content
            .replace("\r\n", "\n")
            .replace('\r', "\n")
            .replace(
                '\n',
                if original.contains("\r\n") {
                    "\r\n"
                } else {
                    "\n"
                },
            );
        if original[content_start..content_end].ends_with('\n') && !replacement.ends_with('\n') {
            replacement.push_str(if original.contains("\r\n") {
                "\r\n"
            } else {
                "\n"
            });
        }
        append_span_edit(&mut edits, content_start, content_end, replacement);
    }
    apply_span_edits(original, edits)
}

fn set_field(
    fields: &mut engine::RequirementFields,
    path: &str,
    value: &Value,
    entity_id: &str,
    candidate_fields: &engine::RequirementFields,
    criterion_mappings: &mut BTreeMap<String, Option<String>>,
) -> Result<(), String> {
    match path {
        "title" => {
            fields.title = value
                .as_str()
                .ok_or("REVERSE_RECONCILE_VALUE_INVALID")?
                .to_owned()
        }
        "content" => {
            fields.content = value
                .as_str()
                .ok_or("REVERSE_RECONCILE_VALUE_INVALID")?
                .to_owned()
        }
        "acceptanceCriteria" => {
            fields.acceptance_criteria = value
                .as_array()
                .ok_or("REVERSE_RECONCILE_VALUE_INVALID")?
                .iter()
                .map(|item| {
                    item.as_str()
                        .map(str::to_owned)
                        .ok_or("REVERSE_RECONCILE_VALUE_INVALID".into())
                })
                .collect::<Result<_, String>>()?;
            fields.acceptance_criteria_ids = fields
                .acceptance_criteria
                .iter()
                .enumerate()
                .map(|(index, _)| format!("AC-{entity_id}-{:02}", index + 1))
                .collect();
            if candidate_fields.acceptance_criteria_ids.len()
                != fields.acceptance_criteria_ids.len()
            {
                return Err("REVERSE_RECONCILE_ACCEPTANCE_NOT_SAFELY_MAPPABLE".into());
            }
            for (candidate_id, local_id) in candidate_fields
                .acceptance_criteria_ids
                .iter()
                .zip(&fields.acceptance_criteria_ids)
            {
                criterion_mappings.insert(candidate_id.clone(), Some(local_id.clone()));
            }
        }
        path if path.starts_with("acceptanceCriteria:") => {
            let candidate_id = path
                .strip_prefix("acceptanceCriteria:")
                .filter(|id| !id.starts_with("local:") && !id.trim().is_empty())
                .ok_or("REVERSE_RECONCILE_FIELD_INVALID")?;
            let text = value.as_str().ok_or("REVERSE_RECONCILE_VALUE_INVALID")?;
            let mapped_local_id = criterion_mappings.get(candidate_id);
            let matches: Vec<_> = fields
                .acceptance_criteria_ids
                .iter()
                .enumerate()
                .filter(|(_, id)| match mapped_local_id {
                    Some(Some(local_id)) => id.as_str() == local_id,
                    Some(None) => false,
                    None => id.as_str() == candidate_id,
                })
                .map(|(index, _)| index)
                .collect();
            let index = if matches.len() == 1 {
                matches[0]
            } else if matches.len() > 1 {
                return Err("REVERSE_RECONCILE_ACCEPTANCE_NOT_SAFELY_MAPPABLE".into());
            } else {
                let body = criterion_body(text);
                let body_matches: Vec<_> = fields
                    .acceptance_criteria
                    .iter()
                    .enumerate()
                    .filter(|(_, current)| criterion_body(current) == body)
                    .map(|(index, _)| index)
                    .collect();
                if body_matches.len() > 1 {
                    return Err("REVERSE_RECONCILE_ACCEPTANCE_NOT_SAFELY_MAPPABLE".into());
                }
                if let Some(index) = body_matches.first().copied() {
                    index
                } else {
                    if mapped_local_id.is_some_and(Option::is_some) {
                        return Err("REVERSE_RECONCILE_ACCEPTANCE_NOT_SAFELY_MAPPABLE".into());
                    }
                    let next_id = next_acceptance_id(entity_id, &fields.acceptance_criteria_ids);
                    fields.acceptance_criteria_ids.push(next_id.clone());
                    fields
                        .acceptance_criteria
                        .push(format!("{next_id}：{}", body));
                    criterion_mappings.insert(candidate_id.to_owned(), Some(next_id));
                    return Ok(());
                }
            };
            let local_id = fields
                .acceptance_criteria_ids
                .get(index)
                .cloned()
                .ok_or("REVERSE_RECONCILE_ACCEPTANCE_NOT_SAFELY_MAPPABLE")?;
            fields.acceptance_criteria[index] = format!("{local_id}：{}", criterion_body(text));
            criterion_mappings.insert(candidate_id.to_owned(), Some(local_id));
        }
        _ => return Err("REVERSE_RECONCILE_FIELD_INVALID".into()),
    }
    Ok(())
}

fn criterion_body(value: &str) -> String {
    let value = value
        .trim()
        .trim_start_matches(['-', '*', '+'])
        .trim_start();
    if !value.starts_with("AC-") {
        return value.to_owned();
    }
    let Some(separator) = value.find(['：', ':', '|', '（', '(']) else {
        return value.to_owned();
    };
    value[separator + value[separator..].chars().next().unwrap().len_utf8()..]
        .trim()
        .to_owned()
}

fn next_acceptance_id(entity_id: &str, existing: &[String]) -> String {
    let prefix = format!("AC-{entity_id}-");
    let next = existing
        .iter()
        .filter_map(|id| id.strip_prefix(&prefix))
        .filter_map(|suffix| suffix.parse::<u64>().ok())
        .max()
        .unwrap_or(existing.len() as u64)
        .saturating_add(1);
    format!("{prefix}{next:02}")
}

fn set_target_state(
    conn: &Connection,
    project_id: &str,
    plan_id: &str,
    target_id: &str,
    state: &str,
    actual_hash: Option<&str>,
    error: Option<&str>,
) -> Result<(), String> {
    conn.execute("UPDATE reverse_reconcile_target SET state=?4,actualHash=?5,lastError=?6,updatedAt=?7 WHERE projectId=?1 AND planId=?2 AND targetId=?3",params![project_id,plan_id,target_id,state,actual_hash,error,crate::models::now_ms()]).map_err(|error|error.to_string())?;
    Ok(())
}

fn target_states(
    conn: &Connection,
    project_id: &str,
    plan_id: &str,
) -> Result<BTreeMap<String, (String, Option<String>, Option<String>)>, String> {
    let mut statement=conn.prepare("SELECT targetId,state,actualHash,lastError FROM reverse_reconcile_target WHERE projectId=?1 AND planId=?2 ORDER BY rowid").map_err(|error|error.to_string())?;
    let rows = statement
        .query_map(params![project_id, plan_id], |row| {
            Ok((
                row.get::<_, String>(0)?,
                row.get::<_, String>(1)?,
                row.get::<_, Option<String>>(2)?,
                row.get::<_, Option<String>>(3)?,
            ))
        })
        .map_err(|error| error.to_string())?;
    let mut result = BTreeMap::new();
    for row in rows {
        let (target_id, state, actual_hash, error) = row.map_err(|error| error.to_string())?;
        result.insert(target_id, (state, actual_hash, error));
    }
    Ok(result)
}

fn actual_target<'a>(
    local: &'a [engine::LocalRequirement],
    target: &ReviewTarget,
) -> Result<&'a engine::LocalRequirement, String> {
    let matches: Vec<_> = local
        .iter()
        .filter(|item| item.entity_id == target.entity_id && item.source_uri == target.path)
        .collect();
    if matches.len() != 1 {
        return Err("REVERSE_RECONCILE_TARGET_READBACK_MISSING".into());
    }
    let item = matches[0];
    if item.kind != target.kind || item.parent_id != target.parent_entity_id {
        return Err("REVERSE_RECONCILE_TARGET_READBACK_MISMATCH".into());
    }
    Ok(item)
}

fn observed_target_hash(root: &Path, target: &ReviewTarget) -> Option<String> {
    let rooted =
        crate::commands::fs::guard::RootedPath::new(&root.to_string_lossy(), &target.path, true)
            .ok()?;
    rooted.verify().ok()?;
    let content = std::fs::read_to_string(&rooted.path).ok()?;
    Some(crate::commands::projects::document_hash(&content))
}

fn register_applied_target(
    conn: &Connection,
    project_id: &str,
    plan_id: &str,
    root: &Path,
    target: &ReviewTarget,
) -> Result<(), String> {
    let rooted =
        crate::commands::fs::guard::RootedPath::new(&root.to_string_lossy(), &target.path, true)?;
    rooted.verify()?;
    let content = std::fs::read_to_string(&rooted.path)
        .map_err(|_| "REVERSE_RECONCILE_TARGET_READBACK_MISSING")?;
    let actual_hash = crate::commands::projects::document_hash(&content);
    if actual_hash != target.new_hash {
        return Err("REVERSE_RECONCILE_TARGET_READBACK_MISMATCH".into());
    }
    let local = engine::local_requirements(root)?;
    let actual = actual_target(&local, target)?;
    let comparison = target_comparison(target);
    upsert_mapping(
        conn,
        project_id,
        &comparison,
        &target.entity_id,
        &target.code_fields,
        &actual.fields,
        &target.confirmed_paths,
        &target.criterion_mappings,
    )?;
    set_target_state(
        conn,
        project_id,
        plan_id,
        &target.target_id,
        "applied",
        Some(&actual_hash),
        None,
    )
}

fn plan_receipt(
    conn: &Connection,
    plan: &ReviewPlan,
    state: &str,
    error: Option<&str>,
) -> Result<Value, String> {
    receipt(conn, plan, state, error)
}

fn execute_plan(
    conn: &Connection,
    project_id: &str,
    plan_id: &str,
    expected_plan_hash: &str,
    reconcile: bool,
    automatic: bool,
) -> Result<Value, String> {
    execute_plan_inner(
        conn,
        project_id,
        plan_id,
        expected_plan_hash,
        reconcile,
        automatic,
        false,
    )
}

fn execute_plan_inner(
    conn: &Connection,
    project_id: &str,
    plan_id: &str,
    expected_plan_hash: &str,
    reconcile: bool,
    automatic: bool,
    source_preverified: bool,
) -> Result<Value, String> {
    ensure_schema(conn)?;
    let (saved_hash,state,plan_json):(String,String,String)=conn.query_row(
        "SELECT planHash,state,planJson FROM reverse_reconcile_plan WHERE projectId=?1 AND planId=?2",
        params![project_id,plan_id],|row|Ok((row.get(0)?,row.get(1)?,row.get(2)?))
    ).map_err(|_|"REVERSE_RECONCILE_PLAN_MISSING")?;
    if saved_hash != expected_plan_hash || store::hash(&plan_json) != saved_hash {
        return Err("REVERSE_RECONCILE_PLAN_HASH_MISMATCH".into());
    }
    let plan: ReviewPlan =
        serde_json::from_str(&plan_json).map_err(|_| "REVERSE_RECONCILE_PLAN_INVALID")?;
    if plan.project_id != project_id || plan.plan_id != plan_id {
        return Err("REVERSE_RECONCILE_PLAN_INVALID".into());
    }
    store::run_access(conn, project_id, &plan.run_id)?;
    if state == "conflict" {
        return plan_receipt(
            conn,
            &plan,
            "conflict",
            Some("确认包与当前文件冲突，需要重新预览"),
        );
    }
    let root = std::fs::canonicalize(store::project(conn, project_id, Some("code"))?)
        .map_err(|_| "REVERSE_RECONCILE_PROJECT_UNAVAILABLE")?;
    let candidate_check: Result<(), String> = (|| {
        if !source_preverified {
            verify_source_current(&root, &plan.source_manifest_hash)?;
        }
        let detail = run::get(conn, project_id, &plan.run_id)?;
        verify_reverse_v5(&detail)?;
        let snapshots = run::input_snapshots(conn, &detail)?;
        let (candidate, candidate_hash) = sealed_candidate(conn, project_id, &plan.run_id)?;
        if candidate_hash != plan.candidate_hash {
            return Err("REVERSE_RECONCILE_CANDIDATE_CHANGED".into());
        }
        verify_candidate_evidence(&candidate, &snapshots)?;
        if !automatic {
            verify_local_progress(&root, &plan)?;
        }
        Ok(())
    })();
    if let Err(error) = candidate_check {
        update_plan_state(conn, project_id, plan_id, "conflict")?;
        return plan_receipt(conn, &plan, "conflict", Some(&error));
    }
    if state == "applied" {
        return plan_receipt(conn, &plan, "applied", None);
    }
    update_plan_state(
        conn,
        project_id,
        plan_id,
        if reconcile { "reconciling" } else { "applying" },
    )?;
    let mut first_target_error = None;
    if plan.targets.iter().any(|target| target.action == "update") {
        let result = if reconcile {
            crate::commands::sync::reverse_fields::reconcile_reviewed_fields(
                conn,
                project_id,
                &plan.field_plan_id,
                &plan.field_plan_hash,
            )
        } else {
            crate::commands::sync::reverse_fields::apply_reviewed_fields(
                conn,
                project_id,
                &plan.field_plan_id,
                &plan.field_plan_hash,
            )
        };
        let view = match result {
            Ok(view) => Some(view),
            Err(error) => {
                first_target_error = Some(error.clone());
                for target in plan
                    .targets
                    .iter()
                    .filter(|target| target.action == "update")
                {
                    let status = target_states(conn, project_id, plan_id)?
                        .get(&target.target_id)
                        .map(|value| value.0.as_str())
                        .unwrap_or("prepared")
                        .to_owned();
                    if status == "prepared" {
                        set_target_state(
                            conn,
                            project_id,
                            plan_id,
                            &target.target_id,
                            "unknown",
                            observed_target_hash(&root, target).as_deref(),
                            Some(&error),
                        )?;
                    }
                }
                if !automatic {
                    update_plan_state(conn, project_id, plan_id, "partial")?;
                    return plan_receipt(conn, &plan, "partial", Some(&error));
                }
                None
            }
        };
        if let Some(view) = view {
            for field_target in &view.targets {
                if let Some(target) = plan
                    .targets
                    .iter()
                    .find(|target| target.target_id == field_target.target_id)
                {
                    if field_target.state == "applied" {
                        set_target_state(
                            conn,
                            project_id,
                            plan_id,
                            &target.target_id,
                            "written",
                            observed_target_hash(&root, target).as_deref(),
                            None,
                        )?;
                    } else {
                        set_target_state(
                            conn,
                            project_id,
                            plan_id,
                            &target.target_id,
                            &field_target.state,
                            observed_target_hash(&root, target).as_deref(),
                            None,
                        )?;
                    }
                }
            }
            if view.state != "applied" {
                if !automatic {
                    let state = if view.state == "conflict" {
                        "conflict"
                    } else {
                        "partial"
                    };
                    update_plan_state(conn, project_id, plan_id, state)?;
                    return plan_receipt(conn, &plan, state, Some(&view.state));
                }
                if first_target_error.is_none() {
                    first_target_error = Some(view.state.clone());
                }
            }
        }
    }
    let lease = match crate::commands::sync::reverse_fields::project_write_lease(&root, project_id)
    {
        Ok(lease) => lease,
        Err(error) => {
            update_plan_state(conn, project_id, plan_id, "partial")?;
            return plan_receipt(conn, &plan, "partial", Some(&error));
        }
    };
    let locked_check: Result<(), String> = (|| {
        if !source_preverified {
            verify_source_current(&root, &plan.source_manifest_hash)?;
        }
        if !automatic {
            verify_local_progress(&root, &plan)?;
        }
        Ok(())
    })();
    if let Err(error) = locked_check {
        drop(lease);
        update_plan_state(conn, project_id, plan_id, "conflict")?;
        return plan_receipt(conn, &plan, "conflict", Some(&error));
    }
    for target in plan
        .targets
        .iter()
        .filter(|target| target.action == "update")
    {
        let status = target_states(conn, project_id, plan_id)?
            .get(&target.target_id)
            .map(|value| value.0.as_str())
            .unwrap_or("prepared")
            .to_owned();
        if !matches!(status.as_str(), "written" | "applied") {
            continue;
        }
        if let Err(error) = register_applied_target(conn, project_id, plan_id, &root, target) {
            set_target_state(
                conn,
                project_id,
                plan_id,
                &target.target_id,
                "unknown",
                observed_target_hash(&root, target).as_deref(),
                Some(&error),
            )?;
            if !automatic {
                drop(lease);
                update_plan_state(conn, project_id, plan_id, "partial")?;
                return plan_receipt(conn, &plan, "partial", Some(&error));
            }
            if first_target_error.is_none() {
                first_target_error = Some(error);
            }
        }
    }
    for target in plan
        .targets
        .iter()
        .filter(|target| target.action == "confirm")
    {
        let status = target_states(conn, project_id, plan_id)?
            .get(&target.target_id)
            .map(|value| value.0.as_str())
            .unwrap_or("prepared")
            .to_owned();
        if status == "applied" {
            if let Err(error) = register_applied_target(conn, project_id, plan_id, &root, target) {
                set_target_state(
                    conn,
                    project_id,
                    plan_id,
                    &target.target_id,
                    "conflict",
                    observed_target_hash(&root, target).as_deref(),
                    Some(&error),
                )?;
                if !automatic {
                    drop(lease);
                    update_plan_state(conn, project_id, plan_id, "conflict")?;
                    return plan_receipt(conn, &plan, "conflict", Some(&error));
                }
                if first_target_error.is_none() {
                    first_target_error = Some(error);
                }
                continue;
            }
            continue;
        }
        set_target_state(
            conn,
            project_id,
            plan_id,
            &target.target_id,
            "pending",
            None,
            None,
        )?;
        if let Err(error) = register_applied_target(conn, project_id, plan_id, &root, target) {
            set_target_state(
                conn,
                project_id,
                plan_id,
                &target.target_id,
                "conflict",
                observed_target_hash(&root, target).as_deref(),
                Some(&error),
            )?;
            if !automatic {
                drop(lease);
                update_plan_state(conn, project_id, plan_id, "conflict")?;
                return plan_receipt(conn, &plan, "conflict", Some(&error));
            }
            if first_target_error.is_none() {
                first_target_error = Some(error);
            }
            continue;
        }
    }
    for target in plan
        .targets
        .iter()
        .filter(|target| target.action == "create")
    {
        let current_check = if automatic {
            Ok(())
        } else {
            verify_source_current(&root, &plan.source_manifest_hash)
                .and_then(|_| verify_local_progress(&root, &plan))
        };
        if let Err(error) = current_check {
            drop(lease);
            update_plan_state(conn, project_id, plan_id, "conflict")?;
            return plan_receipt(conn, &plan, "conflict", Some(&error));
        }
        let status = target_states(conn, project_id, plan_id)?
            .get(&target.target_id)
            .map(|value| value.0.as_str())
            .unwrap_or("prepared")
            .to_owned();
        if status == "applied" {
            if let Err(error) = register_applied_target(conn, project_id, plan_id, &root, target) {
                set_target_state(
                    conn,
                    project_id,
                    plan_id,
                    &target.target_id,
                    "conflict",
                    observed_target_hash(&root, target).as_deref(),
                    Some(&error),
                )?;
                if !automatic {
                    drop(lease);
                    update_plan_state(conn, project_id, plan_id, "conflict")?;
                    return plan_receipt(conn, &plan, "conflict", Some(&error));
                }
                if first_target_error.is_none() {
                    first_target_error = Some(error);
                }
            }
            continue;
        }
        set_target_state(
            conn,
            project_id,
            plan_id,
            &target.target_id,
            "pending",
            None,
            None,
        )?;
        let create_result = (|| -> Result<(), String> {
            ensure_target_directories(&root, &target.path)?;
            let rooted = crate::commands::fs::guard::RootedPath::new(
                &root.to_string_lossy(),
                &target.path,
                true,
            )?;
            rooted.verify()?;
            if rooted.path.exists() {
                let current = std::fs::read_to_string(&rooted.path)
                    .map_err(|_| "REVERSE_RECONCILE_CREATE_TARGET_UNREADABLE")?;
                if crate::commands::projects::document_hash(&current) != target.new_hash {
                    return Err("REVERSE_RECONCILE_CREATE_TARGET_CHANGED".into());
                }
            } else {
                let existing = engine::local_requirements(&root)?;
                if existing
                    .iter()
                    .any(|item| item.entity_id == target.entity_id)
                {
                    return Err("REVERSE_RECONCILE_ENTITY_ID_COLLISION".into());
                }
                if automatic
                    && existing.iter().any(|item| {
                        item.kind == target.kind
                            && item.parent_id == target.parent_entity_id
                            && item
                                .fields
                                .title
                                .trim()
                                .eq_ignore_ascii_case(target.fields.title.trim())
                    })
                {
                    return Err("REVERSE_RECONCILE_TARGET_IDENTITY_BECAME_AMBIGUOUS".into());
                }
                if automatic
                    && target.parent_entity_id.as_deref().is_some_and(|parent_id| {
                        !existing.iter().any(|item| item.entity_id == parent_id)
                    })
                {
                    return Err("REVERSE_RECONCILE_PARENT_TARGET_UNAVAILABLE".into());
                }
                let occupied = next_requirement_numbers(&root, &existing)?;
                let (prefix, number) = target
                    .entity_id
                    .split_once('-')
                    .ok_or("REVERSE_RECONCILE_ENTITY_ID_INVALID")?;
                let number = number
                    .parse::<u64>()
                    .map_err(|_| "REVERSE_RECONCILE_ENTITY_ID_INVALID")?;
                if occupied
                    .get(prefix)
                    .is_some_and(|highest| *highest >= number)
                {
                    return Err("REVERSE_RECONCILE_ENTITY_ID_COLLISION".into());
                }
                crate::commands::projects::validate_ai_requirement_edit(None, &target.content)?;
                publish_new_document(&root, &target.path, &plan.plan_id, &target.content)?;
            }
            rooted.verify()?;
            let content = std::fs::read_to_string(&rooted.path)
                .map_err(|_| "REVERSE_RECONCILE_CREATE_READBACK_FAILED")?;
            if crate::commands::projects::document_hash(&content) != target.new_hash {
                return Err("REVERSE_RECONCILE_CREATE_READBACK_MISMATCH".into());
            }
            let local = engine::local_requirements(&root)?;
            actual_target(&local, target)?;
            Ok(())
        })();
        if let Err(error) = create_result {
            let conflict = error.contains("CHANGED")
                || error.contains("COLLISION")
                || error.contains("MISMATCH");
            let target_state = if conflict { "conflict" } else { "unknown" };
            set_target_state(
                conn,
                project_id,
                plan_id,
                &target.target_id,
                target_state,
                observed_target_hash(&root, target).as_deref(),
                Some(&error),
            )?;
            let state = if conflict { "conflict" } else { "partial" };
            if !automatic {
                drop(lease);
                update_plan_state(conn, project_id, plan_id, state)?;
                return plan_receipt(conn, &plan, state, Some(&error));
            }
            if first_target_error.is_none() {
                first_target_error = Some(format!("{state}:{error}"));
            }
            continue;
        }
        if let Err(error) = register_applied_target(conn, project_id, plan_id, &root, target) {
            set_target_state(
                conn,
                project_id,
                plan_id,
                &target.target_id,
                "unknown",
                observed_target_hash(&root, target).as_deref(),
                Some(&error),
            )?;
            if !automatic {
                drop(lease);
                update_plan_state(conn, project_id, plan_id, "partial")?;
                return plan_receipt(conn, &plan, "partial", Some(&error));
            }
            if first_target_error.is_none() {
                first_target_error = Some(error);
            }
        }
    }
    drop(lease);
    let state = if first_target_error.is_some() {
        "partial"
    } else {
        "applied"
    };
    update_plan_state(conn, project_id, plan_id, state)?;
    plan_receipt(conn, &plan, state, first_target_error.as_deref())
}

fn publish_new_document(
    root: &Path,
    relative_path: &str,
    plan_id: &str,
    content: &str,
) -> Result<(), String> {
    let rooted =
        crate::commands::fs::guard::RootedPath::new(&root.to_string_lossy(), relative_path, true)?;
    rooted.verify()?;
    match std::fs::symlink_metadata(&rooted.path) {
        Ok(_) => return Err("REVERSE_RECONCILE_CREATE_TARGET_CHANGED".into()),
        Err(error) if error.kind() == std::io::ErrorKind::NotFound => (),
        Err(_) => return Err("REVERSE_RECONCILE_CREATE_TARGET_UNREADABLE".into()),
    }
    let relative = Path::new(relative_path);
    let parent = relative
        .parent()
        .ok_or("REVERSE_RECONCILE_TARGET_PATH_INVALID")?;
    let filename = relative
        .file_name()
        .and_then(|value| value.to_str())
        .ok_or("REVERSE_RECONCILE_TARGET_PATH_INVALID")?;
    let staging_name = format!(
        ".{filename}.reverse-reconcile-{plan_id}-{}.pending",
        uuid::Uuid::new_v4().simple()
    );
    let staging_relative = parent
        .join(staging_name)
        .to_string_lossy()
        .replace('\\', "/");
    let staging = crate::commands::fs::guard::RootedPath::new(
        &root.to_string_lossy(),
        &staging_relative,
        true,
    )?;
    staging.verify()?;
    let result = (|| -> Result<(), String> {
        use std::io::Write;
        let mut output = std::fs::OpenOptions::new()
            .write(true)
            .create_new(true)
            .open(&staging.path)
            .map_err(|error| format!("REVERSE_RECONCILE_STAGE_FAILED: {error}"))?;
        output
            .write_all(content.as_bytes())
            .and_then(|_| output.sync_all())
            .map_err(|error| format!("REVERSE_RECONCILE_STAGE_FAILED: {error}"))?;
        drop(output);
        rooted.verify()?;
        staging.verify()?;
        match std::fs::symlink_metadata(&rooted.path) {
            Ok(_) => return Err("REVERSE_RECONCILE_CREATE_TARGET_CHANGED".into()),
            Err(error) if error.kind() == std::io::ErrorKind::NotFound => (),
            Err(_) => return Err("REVERSE_RECONCILE_CREATE_TARGET_UNREADABLE".into()),
        }
        std::fs::hard_link(&staging.path, &rooted.path).map_err(|error| {
            if std::fs::symlink_metadata(&rooted.path).is_ok() {
                "REVERSE_RECONCILE_CREATE_TARGET_CHANGED".to_owned()
            } else {
                format!("REVERSE_RECONCILE_ATOMIC_CREATE_FAILED: {error}")
            }
        })?;
        let _ = std::fs::remove_file(&staging.path);
        rooted.verify()?;
        Ok(())
    })();
    if result.is_err() {
        let _ = std::fs::remove_file(&staging.path);
    }
    result
}

fn verify_local_progress(root: &Path, plan: &ReviewPlan) -> Result<(), String> {
    let (_, _, actual) = current_local(root)?;
    for (path, hash) in &plan.local_sources {
        let target = plan
            .targets
            .iter()
            .find(|target| target.action == "update" && target.path == *path);
        if actual.get(path).map(String::as_str) != Some(hash.as_str())
            && !target.is_some_and(|target| actual.get(path) == Some(&target.new_hash))
        {
            return Err("REVERSE_RECONCILE_LOCAL_CHANGED".into());
        }
    }
    let created: BTreeMap<_, _> = plan
        .targets
        .iter()
        .filter(|target| target.action == "create")
        .map(|target| (target.path.as_str(), target.new_hash.as_str()))
        .collect();
    if actual
        .keys()
        .any(|path| !plan.local_sources.contains_key(path) && !created.contains_key(path.as_str()))
    {
        return Err("REVERSE_RECONCILE_LOCAL_TREE_CHANGED".into());
    }
    for (path, hash) in actual
        .iter()
        .filter(|(path, _)| !plan.local_sources.contains_key(*path))
    {
        if created.get(path.as_str()).copied() != Some(hash.as_str()) {
            return Err("REVERSE_RECONCILE_LOCAL_TREE_CHANGED".into());
        }
    }
    Ok(())
}

fn validate_create_target_path(root: &Path, relative: &str) -> Result<PathBuf, String> {
    let rel = Path::new(relative);
    if rel
        .components()
        .any(|component| !matches!(component, std::path::Component::Normal(_)))
        || !relative.starts_with("docs/Plan/")
        || rel.extension().and_then(|value| value.to_str()) != Some("md")
    {
        return Err("REVERSE_RECONCILE_TARGET_PATH_INVALID".into());
    }
    let mut current = root.to_path_buf();
    let mut parent_missing = false;
    for component in rel
        .parent()
        .ok_or("REVERSE_RECONCILE_TARGET_PATH_INVALID")?
        .components()
    {
        current.push(component);
        if parent_missing {
            continue;
        }
        match std::fs::symlink_metadata(&current) {
            Ok(metadata)
                if metadata.is_dir() && !crate::commands::fs::guard::reparse(&metadata) =>
            {
                ()
            }
            Ok(_) => return Err("REVERSE_RECONCILE_TARGET_PATH_INVALID".into()),
            Err(error) if error.kind() == std::io::ErrorKind::NotFound => parent_missing = true,
            Err(_) => return Err("REVERSE_RECONCILE_TARGET_PATH_INVALID".into()),
        }
    }
    current.push(
        rel.file_name()
            .ok_or("REVERSE_RECONCILE_TARGET_PATH_INVALID")?,
    );
    if !parent_missing {
        match std::fs::symlink_metadata(&current) {
            Ok(_) => return Err("REVERSE_RECONCILE_TARGET_PATH_COLLISION".into()),
            Err(error) if error.kind() == std::io::ErrorKind::NotFound => (),
            Err(_) => return Err("REVERSE_RECONCILE_TARGET_PATH_INVALID".into()),
        }
    }
    Ok(current)
}

fn ensure_target_directories(root: &Path, relative: &str) -> Result<PathBuf, String> {
    let rel = Path::new(relative);
    if rel
        .components()
        .any(|component| !matches!(component, std::path::Component::Normal(_)))
    {
        return Err("REVERSE_RECONCILE_TARGET_PATH_INVALID".into());
    }
    let mut current = root.to_path_buf();
    for component in rel
        .parent()
        .ok_or("REVERSE_RECONCILE_TARGET_PATH_INVALID")?
        .components()
    {
        current.push(component);
        match std::fs::symlink_metadata(&current) {
            Ok(metadata)
                if metadata.is_dir() && !crate::commands::fs::guard::reparse(&metadata) =>
            {
                ()
            }
            Ok(_) => return Err("REVERSE_RECONCILE_TARGET_PATH_INVALID".into()),
            Err(error) if error.kind() == std::io::ErrorKind::NotFound => {
                std::fs::create_dir(&current)
                    .map_err(|_| "REVERSE_RECONCILE_TARGET_PATH_INVALID")?
            }
            Err(_) => return Err("REVERSE_RECONCILE_TARGET_PATH_INVALID".into()),
        }
    }
    current.push(
        rel.file_name()
            .ok_or("REVERSE_RECONCILE_TARGET_PATH_INVALID")?,
    );
    Ok(current)
}

fn update_plan_state(
    conn: &Connection,
    project_id: &str,
    plan_id: &str,
    state: &str,
) -> Result<(), String> {
    conn.execute(
        "UPDATE reverse_reconcile_plan SET state=?3,updatedAt=?4 WHERE projectId=?1 AND planId=?2",
        params![project_id, plan_id, state, crate::models::now_ms()],
    )
    .map_err(|error| error.to_string())?;
    Ok(())
}

fn receipt(
    conn: &Connection,
    plan: &ReviewPlan,
    state: &str,
    error: Option<&str>,
) -> Result<Value, String> {
    let saved = target_states(conn, &plan.project_id, &plan.plan_id)?;
    let targets:Vec<_>=plan.targets.iter().map(|target|{
        let (target_state,actual_hash,last_error)=saved.get(&target.target_id).cloned().unwrap_or_else(||("unknown".into(),None,None));
        json!({"targetId":target.target_id,"entityId":target.entity_id,"kind":target.kind,"path":target.path,"action":target.action,"expectedHash":target.expected_hash,"newHash":target.new_hash,"actualHash":actual_hash,"confirmedPaths":target.confirmed_paths,"state":target_state,"error":last_error})
    }).collect();
    Ok(
        json!({"projectId":plan.project_id,"runId":plan.run_id,"planId":plan.plan_id,"planHash":store::hash(serde_json::to_vec(plan).unwrap_or_default()),"reviewHash":plan.review_hash,"candidateHash":plan.candidate_hash,"state":state,"error":error,"targets":targets}),
    )
}

fn target_comparison(target: &ReviewTarget) -> engine::RequirementComparison {
    engine::RequirementComparison {
        candidate_key: String::new(),
        candidate_anchor: target.candidate_anchor.clone(),
        mapping_id: Some(target.identity_id.clone()),
        identity_id: target.identity_id.clone(),
        kind: target.kind.clone(),
        parent_key: None,
        parent_entity_id: target.parent_entity_id.clone(),
        local_entity_id: Some(target.entity_id.clone()),
        local_source_uri: Some(target.path.clone()),
        local_document_hash: Some(target.new_hash.clone()),
        match_state: "matched".into(),
        match_reason: "applied reviewed candidate".into(),
        match_score: 1.0,
        candidate_difference_hash: target.new_hash.clone(),
        candidate_decision: Some("accept_code".into()),
        fields: Vec::new(),
        evidence_ids: Vec::new(),
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    fn fields(title: &str, content: &str, criteria: &[&str]) -> engine::RequirementFields {
        engine::RequirementFields {
            title: title.into(),
            content: content.into(),
            acceptance_criteria: criteria.iter().map(|value| (*value).into()).collect(),
            acceptance_criteria_ids: criteria
                .iter()
                .enumerate()
                .map(|(index, value)| {
                    let trimmed = value
                        .trim()
                        .trim_start_matches(['-', '*', '+'])
                        .trim_start();
                    let parsed = trimmed
                        .split(['：', ':', '|', '（', '('])
                        .next()
                        .filter(|id| id.starts_with("AC-") && id.len() > 3)
                        .unwrap_or_default();
                    if parsed.is_empty() {
                        format!("AC-TEST-{:02}", index + 1)
                    } else {
                        parsed.to_owned()
                    }
                })
                .collect(),
        }
    }

    fn review_item(
        key: &str,
        kind: &str,
        parent_key: Option<&str>,
        match_state: &str,
        field_states: &[(&str, &str)],
        has_evidence: bool,
    ) -> ReviewItem {
        ReviewItem {
            comparison: engine::RequirementComparison {
                candidate_key: key.into(),
                candidate_anchor: format!("anchor-{key}"),
                mapping_id: None,
                identity_id: format!("identity-{key}"),
                kind: kind.into(),
                parent_key: parent_key.map(str::to_owned),
                parent_entity_id: None,
                local_entity_id: (match_state == "matched").then(|| format!("entity-{key}")),
                local_source_uri: None,
                local_document_hash: None,
                match_state: match_state.into(),
                match_reason: format!("{match_state}-reason"),
                match_score: 1.0,
                candidate_difference_hash: format!("candidate-hash-{key}"),
                candidate_decision: None,
                fields: field_states
                    .iter()
                    .map(|(path, state)| engine::FieldComparison {
                        path: (*path).into(),
                        baseline_code: None,
                        baseline_local: None,
                        local: Value::Null,
                        code: json!("new code value"),
                        state: (*state).into(),
                        difference_hash: format!("difference-{key}-{path}"),
                        decision: None,
                    })
                    .collect(),
                evidence_ids: has_evidence
                    .then(|| format!("evidence-{key}"))
                    .into_iter()
                    .collect(),
            },
            candidate: fields(&format!("{key} title"), "candidate behavior", &[]),
            local: fields(&format!("{key} title"), "local behavior", &[]),
            criterion_mappings: BTreeMap::new(),
            evidence: has_evidence
                .then(|| vec![json!({"id":format!("evidence-{key}")})])
                .unwrap_or_default(),
        }
    }

    #[test]
    fn reverse_reconcile_accepts_source_only_and_augmentation_runs() {
        assert!(supports_reverse_mode(&json!("source-only")));
        assert!(supports_reverse_mode(&json!("augment-existing")));
        assert!(!supports_reverse_mode(&json!("legacy")));
        assert!(!supports_reverse_mode(&Value::Null));
    }

    #[test]
    fn automatic_decisions_accept_only_unique_evidenced_parent_chains_and_code_only_fields() {
        let items = vec![
            review_item("epic", "epic", None, "unmatched_candidate", &[], true),
            review_item(
                "feature",
                "feature",
                Some("epic"),
                "unmatched_candidate",
                &[],
                true,
            ),
            review_item(
                "matched",
                "story",
                Some("feature"),
                "matched",
                &[
                    ("content", "code_only"),
                    ("title", "conflict"),
                    ("acceptanceCriteria:AC-1", "same"),
                    ("acceptanceCriteria:local:AC-LOCAL", "local_only"),
                ],
                true,
            ),
            review_item(
                "unproven",
                "story",
                Some("feature"),
                "unmatched_candidate",
                &[],
                false,
            ),
            review_item(
                "ambiguous",
                "story",
                Some("feature"),
                "ambiguous",
                &[],
                true,
            ),
        ];

        let (decisions, needs_review) = automatic_decisions(&items, &BTreeMap::new());

        assert_eq!(decisions.len(), 3);
        assert_eq!(decisions[0].identity_id, "identity-epic");
        assert_eq!(decisions[1].identity_id, "identity-feature");
        assert_eq!(decisions[2].identity_id, "identity-matched");
        assert_eq!(decisions[2].path, "content");
        assert!(decisions
            .iter()
            .all(|decision| decision.choice == "accept_code"));
        assert_eq!(needs_review.len(), 3);
        assert_eq!(needs_review[0]["path"], "title");
        assert_eq!(needs_review[1]["reason"], "candidate_evidence_missing");
        assert_eq!(needs_review[2]["matchState"], "ambiguous");
    }

    #[test]
    fn automatic_decisions_skip_failed_parent_and_its_new_descendants_only() {
        let items = vec![
            review_item(
                "blocked-epic",
                "epic",
                None,
                "unmatched_candidate",
                &[],
                true,
            ),
            review_item(
                "blocked-feature",
                "feature",
                Some("blocked-epic"),
                "unmatched_candidate",
                &[],
                true,
            ),
            review_item(
                "independent-epic",
                "epic",
                None,
                "unmatched_candidate",
                &[],
                true,
            ),
        ];
        let blocked = BTreeMap::from([(
            "identity-blocked-epic".into(),
            json!({"candidateKey":"blocked-epic","reason":"write_conflict"}),
        )]);

        let (decisions, needs_review) = automatic_decisions(&items, &blocked);

        assert_eq!(decisions.len(), 1);
        assert_eq!(decisions[0].identity_id, "identity-independent-epic");
        assert!(needs_review
            .iter()
            .any(|item| item["reason"] == "parent_chain_unresolved"));
    }

    #[test]
    fn created_requirement_is_published_atomically_without_replacing_existing_files() {
        let root = std::env::temp_dir().join(format!(
            "reverse-reconcile-atomic-{}",
            uuid::Uuid::new_v4().simple()
        ));
        std::fs::create_dir_all(root.join("docs/Plan/Epic")).unwrap();
        let relative = "docs/Plan/Epic/EPIC-001-Test.md";
        let original = "---\nid: EPIC-001\ntype: epic\n---\n\n# Test\n";

        publish_new_document(&root, relative, "reconcile-test", original).unwrap();

        assert_eq!(
            std::fs::read_to_string(root.join(relative)).unwrap(),
            original
        );
        assert_eq!(
            publish_new_document(&root, relative, "reconcile-test", "replacement"),
            Err("REVERSE_RECONCILE_CREATE_TARGET_CHANGED".into())
        );
        assert_eq!(
            std::fs::read_to_string(root.join(relative)).unwrap(),
            original
        );
        assert!(std::fs::read_dir(root.join("docs/Plan/Epic"))
            .unwrap()
            .all(|entry| entry
                .unwrap()
                .path()
                .extension()
                .and_then(|value| value.to_str())
                != Some("pending")));

        std::fs::remove_dir_all(root).unwrap();
    }

    #[test]
    fn baseline_update_preserves_fields_without_explicit_confirmation() {
        let previous = fields("old title", "old content", &["old acceptance"]);
        let next = fields("new title", "new content", &["new acceptance"]);
        let confirmed_paths = BTreeSet::from(["content".to_owned()]);

        let merged =
            merge_confirmed_fields(&previous, &next, &confirmed_paths, &BTreeMap::new(), true)
                .unwrap();

        assert_eq!(merged.title, "old title");
        assert_eq!(merged.content, "new content");
        assert_eq!(merged.acceptance_criteria, ["old acceptance"]);
    }

    #[test]
    fn single_criterion_baseline_update_keeps_unconfirmed_criteria_and_ids() {
        let previous = fields(
            "Title",
            "Content",
            &["AC-CODE-01：old first", "AC-CODE-02：old second"],
        );
        let next = fields(
            "Title",
            "Content",
            &["AC-CODE-01：new first", "AC-CODE-02：new second"],
        );
        let paths = BTreeSet::from(["acceptanceCriteria:AC-CODE-01".to_owned()]);
        let merged =
            merge_confirmed_fields(&previous, &next, &paths, &BTreeMap::new(), true).unwrap();

        assert_eq!(
            merged.acceptance_criteria,
            ["AC-CODE-01：new first", "AC-CODE-02：old second"]
        );
        assert_eq!(
            merged.acceptance_criteria_ids,
            previous.acceptance_criteria_ids
        );
    }

    #[test]
    fn mapping_schema_migrates_legacy_rows_without_confirming_fields() {
        let conn = Connection::open_in_memory().unwrap();
        conn.execute_batch(
            "CREATE TABLE reverse_reconcile_mapping (
                projectId TEXT NOT NULL,
                mappingId TEXT NOT NULL,
                candidateAnchor TEXT NOT NULL,
                kind TEXT NOT NULL,
                entityId TEXT,
                parentEntityId TEXT,
                codeFieldsJson TEXT NOT NULL,
                localFieldsJson TEXT NOT NULL,
                updatedAt INTEGER NOT NULL,
                PRIMARY KEY(projectId,mappingId),
                UNIQUE(projectId,candidateAnchor)
            );",
        )
        .unwrap();
        let fields_json = serde_json::to_string(&fields("Title", "Content", &["AC"])).unwrap();
        conn.execute(
            "INSERT INTO reverse_reconcile_mapping(projectId,mappingId,candidateAnchor,kind,entityId,parentEntityId,codeFieldsJson,localFieldsJson,updatedAt) VALUES('p','m','a','epic','EPIC-001',NULL,?1,?1,1)",
            [fields_json],
        )
        .unwrap();

        ensure_schema(&conn).unwrap();
        let mappings = load_mappings(&conn, "p").unwrap();

        assert_eq!(mappings.len(), 1);
        assert!(mappings[0].confirmed_paths.is_empty());
        ensure_schema(&conn).unwrap();
    }

    #[test]
    fn patch_document_preserves_unselected_markdown_bytes_and_spacing() {
        let original = "---\r\nid: STORY-001\r\ntype: story\r\ntitle: Old title\r\nstatus: 已确认\r\n---\r\n\r\n# STORY-001 — Old title\r\n\r\n## 业务说明\r\n\r\nLocal behavior\r\n\r\n## 验收标准\r\n\r\n- AC-STORY-001-01：Old condition\r\n\r\n人工补充说明\r\n\r\n## 验证结果\r\n\r\n保持原样\r\n";
        let before = fields(
            "Old title",
            "Local behavior",
            &["- AC-STORY-001-01：Old condition"],
        );
        let mut after = fields("New title", "Local behavior", &["Given X; When Y; Then Z"]);
        after.acceptance_criteria_ids = before.acceptance_criteria_ids.clone();
        let patched = patch_document(original, &after, &before).unwrap();
        assert!(patched.contains(
            "# STORY-001 — New title\r\n\r\n## 业务说明\r\n\r\nLocal behavior\r\n\r\n## 验收标准"
        ));
        assert!(patched.contains("- AC-STORY-001-01：Given X; When Y; Then Z\r\n\r\n人工补充说明\r\n\r\n## 验证结果\r\n\r\n保持原样\r\n"));
        assert!(patched.contains("title: New title\r\nstatus: 已确认"));
    }

    #[test]
    fn patch_document_refuses_unmapped_content_and_acceptance_changes() {
        let original = "---\nid: STORY-001\ntitle: Story\nstatus: 待确认\n---\n\n# Story\n\n## 业务说明\n\nLocal text\n\nManual subsection\n\n## 验收标准\n\n- AC-STORY-001-01：Old\n";
        let before = fields("Story", "Local text", &["- AC-STORY-001-01：Old"]);
        let content_changed = fields(
            "Story",
            "Code text",
            before
                .acceptance_criteria
                .iter()
                .map(String::as_str)
                .collect::<Vec<_>>()
                .as_slice(),
        );
        assert_eq!(
            patch_document(original, &content_changed, &before).unwrap_err(),
            "REVERSE_RECONCILE_CONTENT_NOT_SAFELY_MAPPABLE"
        );
        let mut criteria_changed = fields("Story", before.content.as_str(), &["Replacement"]);
        criteria_changed.acceptance_criteria_ids = vec!["AC-STORY-001-02".into()];
        assert_eq!(
            patch_document(original, &criteria_changed, &before).unwrap_err(),
            "REVERSE_RECONCILE_ACCEPTANCE_NOT_SAFELY_MAPPABLE"
        );
    }

    #[test]
    fn patch_document_appends_one_confirmed_criterion_and_preserves_manual_criteria() {
        let original = "---\nid: STORY-001\ntype: story\ntitle: Story\nstatus: 待确认\n---\n\n# Story\n\n## 业务说明\n\nLocal behavior\n\n## 验收标准\n\n- AC-STORY-001-01：Existing code criterion\n- AC-STORY-001-02：Manual local criterion\n\n人工说明保留\n";
        let before = fields(
            "Story",
            "Local behavior",
            &[
                "- AC-STORY-001-01：Existing code criterion",
                "- AC-STORY-001-02：Manual local criterion",
            ],
        );
        let mut after = before.clone();
        after
            .acceptance_criteria
            .push("AC-STORY-001-03：New criterion from source".into());
        after.acceptance_criteria_ids.push("AC-STORY-001-03".into());

        let patched = patch_document(original, &after, &before).unwrap();

        assert!(patched.contains("AC-STORY-001-01：Existing code criterion"));
        assert!(patched.contains("AC-STORY-001-02：Manual local criterion"));
        assert!(patched.contains("- AC-STORY-001-03：New criterion from source"));
        assert!(patched.contains("人工说明保留"));
        assert_eq!(
            crate::commands::projects::acceptance_criteria(&patched)
                .iter()
                .map(|criterion| criterion.id.as_str())
                .collect::<Vec<_>>(),
            ["AC-STORY-001-01", "AC-STORY-001-02", "AC-STORY-001-03"]
        );

        let reparsed = fields(
            "Story",
            "Local behavior",
            &[
                "AC-STORY-001-01：Existing code criterion",
                "AC-STORY-001-02：Manual local criterion",
                "AC-STORY-001-03：New criterion from source",
            ],
        );
        let repeated = patch_document(&patched, &reparsed, &reparsed).unwrap();
        assert_eq!(repeated, patched);
    }
}

#[cfg(test)]
#[path = "reverse_reconcile_store_lifecycle_tests.rs"]
mod lifecycle_tests;
