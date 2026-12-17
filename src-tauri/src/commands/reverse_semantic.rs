//! FEAT005: strict semantic proposal validation and deterministic review-only documents.
use super::{reverse_contract::*, reverse_source::FrozenSourceSnapshot};
use serde::{Deserialize, Serialize};
use serde_json::{json, Value};
use std::collections::{BTreeMap, BTreeSet};

fn invalid() -> AnalysisError {
    AnalysisError::safe("ANALYSIS_OUTPUT_CONTRACT", AnalysisPhase::Submit)
}
fn evidence_error() -> AnalysisError {
    AnalysisError::safe("ANALYSIS_EVIDENCE_INVALID", AnalysisPhase::Submit)
}
fn text(value: &str, empty: bool) -> Result<(), AnalysisError> {
    if value.chars().count() > 8192 || value.contains('\0') || (!empty && value.trim().is_empty()) {
        return Err(invalid());
    }
    Ok(())
}
fn local(value: &str) -> Result<(), AnalysisError> {
    if value.is_empty()
        || value.len() > 128
        || !value
            .bytes()
            .all(|b| b.is_ascii_alphanumeric() || b"_-.:".contains(&b))
    {
        return Err(invalid());
    }
    Ok(())
}
fn unique<'a>(values: impl IntoIterator<Item = &'a str>) -> Result<(), AnalysisError> {
    let mut seen = BTreeSet::new();
    for value in values {
        if !seen.insert(value) {
            return Err(invalid());
        }
    }
    Ok(())
}
fn references(
    ids: &[String],
    claims: &BTreeMap<&str, &Claim>,
    require: bool,
) -> Result<(), AnalysisError> {
    unique(ids.iter().map(String::as_str))?;
    if (require && ids.is_empty()) || ids.iter().any(|id| !claims.contains_key(id.as_str())) {
        return Err(invalid());
    }
    Ok(())
}
#[derive(Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct ProposalValidation {
    pub structure: String,
    pub evidence: String,
    pub semantic_review_required: bool,
    pub claim_count: usize,
    pub evidence_count: usize,
    pub node_count: usize,
    pub scenario_count: usize,
    pub acceptance_count: usize,
    pub limitations: Vec<String>,
}
pub fn parse_and_validate(
    bytes: &[u8],
    snapshot: &FrozenSourceSnapshot,
) -> Result<(SemanticProposal, ProposalValidation), AnalysisError> {
    if bytes.len() > MAX_PROPOSAL_BYTES {
        return Err(AnalysisError::safe(
            "ANALYSIS_BUDGET_EXCEEDED",
            AnalysisPhase::Submit,
        ));
    }
    let proposal: SemanticProposal = serde_json::from_slice(bytes).map_err(|_| invalid())?;
    let validation = validate(&proposal, snapshot)?;
    Ok((proposal, validation))
}

pub(crate) fn structure_issues(value: &Value) -> Vec<Value> {
    let mut issues = Vec::new();
    let Some(nodes) = value.get("nodes").and_then(Value::as_array) else {
        return vec![json!({"field":"nodes","expected":"nonempty Epic/Feature/Story array"})];
    };
    for kind in ["Epic", "Feature", "Story"] {
        if !nodes.iter().any(|node| node["kind"] == kind) {
            issues.push(json!({"field":"nodes","expected":format!("at least one {kind}")}));
        }
    }
    let claims: BTreeSet<_> = value["claims"]
        .as_array()
        .into_iter()
        .flatten()
        .filter_map(|claim| claim["id"].as_str())
        .collect();
    let mut ids = BTreeSet::new();
    for (index, node) in nodes.iter().enumerate() {
        let path = format!("nodes[{index}]");
        if let Some(id) = node["localId"].as_str() {
            if !ids.insert(id) {
                issues.push(
                    json!({"field":format!("{path}.localId"),"expected":"globally unique localId"}),
                );
            }
        }
        let kind = node["kind"].as_str().unwrap_or("");
        let parent = nodes
            .iter()
            .find(|parent| parent["localId"] == node["parentLocalId"]);
        let expected = match kind {
            "Epic" => None,
            "Feature" => Some("Epic"),
            "Story" => Some("Feature"),
            _ => Some("invalid"),
        };
        if expected.map_or(!node["parentLocalId"].is_null(), |kind| {
            parent.map(|parent| parent["kind"].as_str()) != Some(Some(kind))
        }) {
            issues.push(json!({"field":format!("{path}.parentLocalId"),"expected":expected.unwrap_or("null")}));
        }
        if node["provenance"] != "inferred" {
            issues.push(json!({"field":format!("{path}.provenance"),"expected":"inferred"}));
        }
        if kind == "Feature"
            && !nodes
                .iter()
                .any(|child| child["kind"] == "Story" && child["parentLocalId"] == node["localId"])
        {
            issues.push(json!({"field":path,"expected":"Feature must have a child Story; move its scenarios into that Story"}));
        }
        let scenarios = node["scenarios"].as_array();
        if kind == "Story" && scenarios.is_none_or(Vec::is_empty) {
            issues.push(json!({"field":format!("{path}.scenarios"),"expected":"at least one Given/When/Then scenario with acceptance"}));
        }
        if kind != "Story" && scenarios.is_some_and(|items| !items.is_empty()) {
            issues.push(json!({"field":format!("{path}.scenarios"),"expected":"[]; scenarios belong to child Story nodes only"}));
        }
        let mut check_refs = |field: String, references: &Value| {
            if references.as_array().is_none_or(|values| {
                values.is_empty()
                    || values
                        .iter()
                        .any(|id| !id.as_str().is_some_and(|id| claims.contains(id)))
            }) {
                issues.push(
                    json!({"field":field,"expected":"nonempty references to existing claim ids"}),
                );
            }
        };
        check_refs(format!("{path}.claimIds"), &node["claimIds"]);
        for (scenario_index, scenario) in scenarios.into_iter().flatten().enumerate() {
            check_refs(
                format!("{path}.scenarios[{scenario_index}].claimIds"),
                &scenario["claimIds"],
            );
        }
    }
    issues.truncate(32);
    issues
}
pub fn validate(
    proposal: &SemanticProposal,
    snapshot: &FrozenSourceSnapshot,
) -> Result<ProposalValidation, AnalysisError> {
    snapshot.validate_storage()?;
    let identity = snapshot.identity();
    if proposal.schema_version != 1
        || proposal.snapshot_id != identity.snapshot_id
        || proposal.manifest_hash != identity.manifest_hash
        || proposal.nodes.is_empty()
        || proposal.nodes.len() > 256
        || proposal.claims.len() > 1024
        || serde_json::to_vec(proposal).map_err(|_| invalid())?.len() > MAX_PROPOSAL_BYTES
    {
        return Err(invalid());
    }
    let files: BTreeMap<_, _> = snapshot
        .files()
        .iter()
        .map(|f| (f.summary.file_id.as_str(), f))
        .collect();
    let mut identifiers = BTreeSet::new();
    let mut evidence_count = 0usize;
    let mut evidence_by_file = BTreeMap::<&str, Vec<(&EvidenceRef, Provenance)>>::new();
    let claims: BTreeMap<_, _> = proposal.claims.iter().map(|c| (c.id.as_str(), c)).collect();
    if claims.len() != proposal.claims.len() {
        return Err(invalid());
    }
    for claim in &proposal.claims {
        local(&claim.id)?;
        if !identifiers.insert(claim.id.as_str()) {
            return Err(invalid());
        }
        text(&claim.text, false)?;
        unique(claim.limitations.iter().map(String::as_str))?;
        for limitation in &claim.limitations {
            text(limitation, false)?;
        }
        let critical = matches!(
            claim.kind,
            ClaimKind::Permission
                | ClaimKind::State
                | ClaimKind::Storage
                | ClaimKind::Error
                | ClaimKind::Validation
        );
        if claim.provenance == Provenance::Observed && claim.evidence.is_empty() {
            return Err(evidence_error());
        }
        if critical
            && claim.evidence.is_empty()
            && !(claim.provenance == Provenance::Unknown && !claim.limitations.is_empty())
        {
            return Err(evidence_error());
        }
        if matches!(
            claim.provenance,
            Provenance::Unknown | Provenance::Conflicting
        ) && claim.limitations.is_empty()
        {
            return Err(invalid());
        }
        let mut seen = BTreeSet::new();
        for evidence in &claim.evidence {
            evidence_count += 1;
            if evidence_count > 4096
                || !seen.insert((&evidence.file_id, evidence.start_line, evidence.end_line))
            {
                return Err(evidence_error());
            }
            if !files.contains_key(evidence.file_id.as_str()) || !valid_hash(&evidence.excerpt_hash)
            {
                return Err(evidence_error());
            }
            evidence_by_file
                .entry(&evidence.file_id)
                .or_default()
                .push((evidence, claim.provenance));
        }
    }
    for (id, references) in evidence_by_file {
        let file = snapshot.file_view(id)?;
        for (evidence, provenance) in references {
            if evidence.source_hash != file.summary.source_hash {
                return Err(if snapshot.is_live() {
                    AnalysisError::safe("ANALYSIS_SCOPE_CHANGED", AnalysisPhase::Submit)
                } else {
                    evidence_error()
                });
            }
            if evidence.start_line == 0
                || evidence.end_line < evidence.start_line
                || evidence.end_line > file.summary.line_count
            {
                return Err(AnalysisError::safe(
                    "ANALYSIS_SOURCE_RANGE",
                    AnalysisPhase::Read,
                ));
            }
            let excerpt: String = file
                .content
                .split_inclusive('\n')
                .skip((evidence.start_line - 1) as usize)
                .take((evidence.end_line - evidence.start_line + 1) as usize)
                .collect();
            if bytes_hash(excerpt.as_bytes()) != evidence.excerpt_hash || excerpt.trim().is_empty()
            {
                return Err(evidence_error());
            }
            if provenance == Provenance::Observed
                && file
                    .redactions
                    .iter()
                    .any(|r| r.start_line <= evidence.end_line && r.end_line >= evidence.start_line)
            {
                return Err(evidence_error());
            }
        }
    }
    let nodes: BTreeMap<_, _> = proposal
        .nodes
        .iter()
        .map(|n| (n.local_id.as_str(), n))
        .collect();
    if nodes.len() != proposal.nodes.len() {
        return Err(invalid());
    }
    let mut scenario_count = 0;
    let mut acceptance_count = 0;
    let mut story_count = 0;
    for node in &proposal.nodes {
        local(&node.local_id)?;
        if !identifiers.insert(node.local_id.as_str()) {
            return Err(invalid());
        }
        text(&node.title, false)?;
        text(&node.value, false)?;
        if node.provenance != Provenance::Inferred {
            return Err(invalid());
        }
        for field in node.scope.iter().chain(&node.excluded) {
            text(field, false)?;
        }
        unique(node.scope.iter().map(String::as_str))?;
        unique(node.excluded.iter().map(String::as_str))?;
        references(&node.claim_ids, &claims, true)?;
        match (&node.kind, &node.parent_local_id) {
            (NodeKind::Epic, None) => (),
            (NodeKind::Feature, Some(id))
                if nodes.get(id.as_str()).map(|n| n.kind) == Some(NodeKind::Epic) =>
            {
                ()
            }
            (NodeKind::Story, Some(id))
                if nodes.get(id.as_str()).map(|n| n.kind) == Some(NodeKind::Feature) =>
            {
                ()
            }
            _ => return Err(invalid()),
        }
        // Typed depth already precludes cycles, still check any future variant explicitly.
        let mut ancestors = BTreeSet::new();
        let mut cursor = Some(node);
        while let Some(current) = cursor {
            if !ancestors.insert(current.local_id.as_str()) {
                return Err(invalid());
            }
            cursor = current
                .parent_local_id
                .as_deref()
                .and_then(|id| nodes.get(id).copied());
        }
        if node.kind != NodeKind::Story && !node.scenarios.is_empty() {
            return Err(invalid());
        }
        if node.kind == NodeKind::Story {
            story_count += 1;
            if node.scenarios.is_empty() {
                return Err(invalid());
            }
        }
        for scenario in &node.scenarios {
            scenario_count += 1;
            local(&scenario.local_id)?;
            if scenario_count > 1024
                || !identifiers.insert(scenario.local_id.as_str())
                || scenario.acceptance.is_empty()
            {
                return Err(invalid());
            }
            for field in [
                &scenario.title,
                &scenario.given,
                &scenario.when,
                &scenario.then,
            ] {
                text(field, false)?;
            }
            references(&scenario.claim_ids, &claims, true)?;
            for acceptance in &scenario.acceptance {
                acceptance_count += 1;
                local(&acceptance.local_id)?;
                if acceptance_count > 2048 || !identifiers.insert(acceptance.local_id.as_str()) {
                    return Err(invalid());
                }
                text(&acceptance.text, false)?;
                references(&acceptance.claim_ids, &claims, true)?;
            }
        }
    }
    if story_count == 0 {
        return Err(invalid());
    }
    if !structure_issues(&serde_json::to_value(proposal).map_err(|_| invalid())?).is_empty() {
        return Err(invalid());
    }
    unique(proposal.unknowns.iter().map(String::as_str))?;
    for unknown in &proposal.unknowns {
        text(unknown, false)?;
    }
    unique(
        proposal
            .coverage
            .analyzed_file_ids
            .iter()
            .map(String::as_str),
    )?;
    unique(proposal.coverage.omitted.iter().map(|o| o.file_id.as_str()))?;
    let mut covered = BTreeSet::new();
    for id in &proposal.coverage.analyzed_file_ids {
        if !files.contains_key(id.as_str()) {
            return Err(invalid());
        }
        covered.insert(id.as_str());
    }
    for omitted in &proposal.coverage.omitted {
        text(&omitted.reason, false)?;
        if !files.contains_key(omitted.file_id.as_str()) || !covered.insert(&omitted.file_id) {
            return Err(invalid());
        }
    }
    if covered.len() != files.len() {
        return Err(invalid());
    }
    Ok(ProposalValidation {
        structure: "validated".into(),
        evidence: "verified-references-only".into(),
        semantic_review_required: true,
        claim_count: proposal.claims.len(),
        evidence_count,
        node_count: proposal.nodes.len(),
        scenario_count,
        acceptance_count,
        limitations: vec![
            "证据引用有效不证明语义和原作者意图；业务分组与observed标签仍须人工审核".into(),
            "读取或模型自报analyzed均不等于完整语义覆盖".into(),
        ],
    })
}
pub fn proposal_hash(proposal: &SemanticProposal) -> Result<String, AnalysisError> {
    domain_hash("nestcraft/reverse-semantic-proposal/v1", proposal)
}

/// Strict model tool schema. Additional properties are forbidden at every object level.
pub fn proposal_schema() -> Value {
    fn object(properties: Value, required: &[&str]) -> Value {
        json!({"type":"object","additionalProperties":false,"properties":properties,"required":required})
    }
    fn array(items: Value, max: usize) -> Value {
        json!({"type":"array","maxItems":max,"items":items})
    }
    let string = json!({"type":"string","minLength":1,"maxLength":8192});
    let local =
        json!({"type":"string","minLength":1,"maxLength":128,"pattern":"^[A-Za-z0-9_.:-]+$"});
    let hash = json!({"type":"string","pattern":"^sha256:[a-f0-9]{64}$"});
    let ids = array(local.clone(), 1024);
    let evidence = object(
        json!({"fileId":hash,"sourceHash":hash,"startLine":{"type":"integer","minimum":1},"endLine":{"type":"integer","minimum":1},"excerptHash":hash}),
        &[
            "fileId",
            "sourceHash",
            "startLine",
            "endLine",
            "excerptHash",
        ],
    );
    let claim = object(
        json!({"id":local,"kind":{"type":"string","enum":["input","output","validation","permission","state","error","storage","call","unknown"]},"text":string,"provenance":{"type":"string","enum":["observed","inferred","unknown","conflicting"]},"evidence":array(evidence,4096),"limitations":array(string.clone(),128)}),
        &[
            "id",
            "kind",
            "text",
            "provenance",
            "evidence",
            "limitations",
        ],
    );
    let acceptance = object(
        json!({"localId":local,"text":string,"claimIds":ids}),
        &["localId", "text", "claimIds"],
    );
    let scenario = object(
        json!({"localId":local,"title":string,"given":string,"when":string,"then":string,"branch":{"type":"string","enum":["normal","alternative","error","permission","boundary"]},"claimIds":ids,"acceptance":array(acceptance,2048)}),
        &[
            "localId",
            "title",
            "given",
            "when",
            "then",
            "branch",
            "claimIds",
            "acceptance",
        ],
    );
    let node = object(
        json!({"localId":local,"kind":{"type":"string","enum":["Epic","Feature","Story"]},"parentLocalId":{"anyOf":[local,{"type":"null"}]},"title":string,"value":string,"scope":array(string.clone(),128),"excluded":array(string.clone(),128),"provenance":{"type":"string","const":"inferred"},"claimIds":ids,"scenarios":array(scenario,1024)}),
        &[
            "localId",
            "kind",
            "parentLocalId",
            "title",
            "value",
            "scope",
            "excluded",
            "provenance",
            "claimIds",
            "scenarios",
        ],
    );
    let omitted = object(
        json!({"fileId":hash,"reason":string}),
        &["fileId", "reason"],
    );
    object(
        json!({"schemaVersion":{"type":"integer","const":1},"snapshotId":hash,"manifestHash":hash,"claims":array(claim,1024),"nodes":array(node,256),"unknowns":array(string,1024),"coverage":object(json!({"analyzedFileIds":array(hash,512),"omitted":array(omitted,512)}), &["analyzedFileIds","omitted"])}),
        &[
            "schemaVersion",
            "snapshotId",
            "manifestHash",
            "claims",
            "nodes",
            "unknowns",
            "coverage",
        ],
    )
}
pub fn schema_hash() -> Result<String, AnalysisError> {
    domain_hash("nestcraft/reverse-semantic-schema/v1", &proposal_schema())
}

#[derive(Clone, Debug, Serialize, Deserialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct CandidateDocument {
    pub local_id: String,
    pub kind: String,
    pub relative_path: String,
    pub formal_id: String,
    pub content: String,
    pub content_hash: String,
}
fn one_line(value: &str) -> String {
    value.replace(['\r', '\n'], " ").replace(['[', ']'], " ")
}
fn yaml(value: &str) -> String {
    serde_json::to_string(value).expect("String serialization")
}
fn kind_name(kind: NodeKind) -> &'static str {
    match kind {
        NodeKind::Epic => "Epic",
        NodeKind::Feature => "Feature",
        NodeKind::Story => "Story",
    }
}
fn candidate_path(kind: NodeKind, id: &str) -> String {
    format!("docs/Plan/{}/{id}-逆向候选.md", kind_name(kind))
}
pub fn selection_closure(
    proposal: &SemanticProposal,
    selection: &[String],
) -> Result<Vec<String>, AnalysisError> {
    unique(selection.iter().map(String::as_str))?;
    if selection.is_empty() {
        return Err(invalid());
    }
    let selected: BTreeSet<_> = selection.iter().map(String::as_str).collect();
    let nodes: BTreeMap<_, _> = proposal
        .nodes
        .iter()
        .map(|n| (n.local_id.as_str(), n))
        .collect();
    for id in &selected {
        let node = nodes.get(id).ok_or_else(invalid)?;
        if node
            .parent_local_id
            .as_deref()
            .map(|p| !selected.contains(p))
            .unwrap_or(false)
        {
            return Err(invalid());
        }
    }
    Ok(selected.into_iter().map(str::to_string).collect())
}
pub fn render_documents(
    proposal: &SemanticProposal,
    selection: &[String],
    ids: &BTreeMap<String, String>,
) -> Result<Vec<CandidateDocument>, AnalysisError> {
    let selection = selection_closure(proposal, selection)?;
    let selected: BTreeSet<_> = selection.iter().map(String::as_str).collect();
    let nodes: BTreeMap<_, _> = proposal
        .nodes
        .iter()
        .map(|n| (n.local_id.as_str(), n))
        .collect();
    let claims: BTreeMap<_, _> = proposal.claims.iter().map(|c| (c.id.as_str(), c)).collect();
    let mut output = Vec::new();
    for id in &selection {
        let node = nodes.get(id.as_str()).ok_or_else(invalid)?;
        let formal = ids.get(id).ok_or_else(invalid)?;
        let parent = node
            .parent_local_id
            .as_ref()
            .map(|p| ids.get(p).ok_or_else(invalid))
            .transpose()?;
        let mut body=format!("---\nid: {}\ntype: {}\nparent: {}\ntitle: {}\nstatus: 待澄清\nowner: 待分配\n---\n\n# {}：{}\n\n> 源码逆向候选。证据引用经过核验，语义、业务分组及原作者意图仍待审核；本资料不构成需求确认、编码授权或验收。\n\n",formal,kind_name(node.kind).to_ascii_lowercase(),parent.map(|p|yaml(p)).unwrap_or_else(||"null".into()),yaml(&node.title),formal,one_line(&node.title));
        if let Some(parent_id) = parent {
            let parent_kind = match node.kind {
                NodeKind::Feature => "Epic",
                NodeKind::Story => "Feature",
                _ => return Err(invalid()),
            };
            body.push_str(&format!(
                "- 唯一所属：[{parent_id}](../{parent_kind}/{parent_id}-逆向候选.md)\n"
            ));
        }
        body.push_str(&format!(
            "- 来源快照：`{}`\n- manifest：`{}`\n\n## 目标与价值\n\n{}\n\n## 本次范围\n\n",
            proposal.snapshot_id, proposal.manifest_hash, node.value
        ));
        for scope in &node.scope {
            body.push_str(&format!("- {}\n", one_line(scope)));
        }
        body.push_str("\n## 不包含与未知\n\n");
        for scope in node.excluded.iter().chain(&proposal.unknowns) {
            body.push_str(&format!("- {}\n", one_line(scope)));
        }
        let children: Vec<_> = proposal
            .nodes
            .iter()
            .filter(|child| {
                child.parent_local_id.as_deref() == Some(id.as_str())
                    && selected.contains(child.local_id.as_str())
            })
            .collect();
        if !children.is_empty() {
            body.push_str("\n## 子项\n\n");
            for child in children {
                let child_id = ids.get(&child.local_id).ok_or_else(invalid)?;
                body.push_str(&format!(
                    "- [{child_id} {}](../{}/{child_id}-逆向候选.md)\n",
                    one_line(&child.title),
                    kind_name(child.kind)
                ));
            }
        }
        body.push_str("\n## 场景与验收候选\n\n");
        let mut ac = 0;
        for (index, scenario) in node.scenarios.iter().enumerate() {
            body.push_str(&format!(
                "### SC-{formal}-{:02}：{}\n\n- 给定：{}\n- 当：{}\n- 则：{}\n- 分支：{:?}\n\n",
                index + 1,
                one_line(&scenario.title),
                one_line(&scenario.given),
                one_line(&scenario.when),
                one_line(&scenario.then),
                scenario.branch
            ));
            for acceptance in &scenario.acceptance {
                ac += 1;
                body.push_str(&format!(
                    "- AC-{formal}-{ac:02}：{}\n",
                    one_line(&acceptance.text)
                ));
            }
            body.push('\n');
        }
        body.push_str("## 源码主张与限制\n\n");
        let mut claim_ids = BTreeSet::new();
        for claim in &node.claim_ids {
            claim_ids.insert(claim.as_str());
        }
        for scenario in &node.scenarios {
            for claim in scenario
                .claim_ids
                .iter()
                .chain(scenario.acceptance.iter().flat_map(|a| a.claim_ids.iter()))
            {
                claim_ids.insert(claim.as_str());
            }
        }
        for claim_id in claim_ids {
            let claim = claims.get(claim_id).ok_or_else(invalid)?;
            body.push_str(&format!(
                "- `{}` / {:?} / {:?}：{}\n",
                claim.id,
                claim.kind,
                claim.provenance,
                one_line(&claim.text)
            ));
            for evidence in &claim.evidence {
                body.push_str(&format!(
                    "  - 源码 `{}` {}–{}；原件 `{}`；片段 `{}`\n",
                    evidence.file_id,
                    evidence.start_line,
                    evidence.end_line,
                    evidence.source_hash,
                    evidence.excerpt_hash
                ));
            }
            for limitation in &claim.limitations {
                body.push_str(&format!("  - 限制：{}\n", one_line(limitation)));
            }
        }
        let relative_path = candidate_path(node.kind, formal);
        let content_hash = bytes_hash(body.as_bytes());
        output.push(CandidateDocument {
            local_id: id.clone(),
            kind: kind_name(node.kind).into(),
            relative_path,
            formal_id: formal.clone(),
            content: body,
            content_hash,
        });
    }
    output.sort_by(|a, b| a.relative_path.cmp(&b.relative_path));
    Ok(output)
}
