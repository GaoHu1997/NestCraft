//! Deterministically turn verified capability facts into reviewable requirement rows.
//! Generated acceptance criteria are deliberately left unverified and preserve source gaps.
use super::reverse_coverage;
use serde_json::{json, Value};
use sha2::{Digest, Sha256};
use std::collections::{BTreeMap, BTreeSet};

const FACETS: &[&str] = &["interaction", "service", "integration"];

fn id(prefix: &str, seed: &str) -> String {
    let digest = Sha256::digest(seed.as_bytes());
    format!("{prefix}_{digest:x}")
}

fn strings(value: &Value, field: &str) -> Result<Vec<String>, String> {
    let rows = value
        .get(field)
        .and_then(Value::as_array)
        .ok_or_else(|| format!("reverse_synthesis_invalid:{field}_array_required"))?;
    rows.iter()
        .map(|row| {
            row.as_str()
                .map(str::to_owned)
                .ok_or_else(|| format!("reverse_synthesis_invalid:{field}_text_required"))
        })
        .collect()
}

fn merge_rows(target: &mut Vec<Value>, incoming: &Value, field: &str) -> Result<(), String> {
    let rows = incoming
        .get(field)
        .and_then(Value::as_array)
        .ok_or_else(|| format!("reverse_synthesis_invalid:{field}_array_required"))?;
    for row in rows {
        if !target.contains(row) {
            target.push(row.clone());
        }
    }
    Ok(())
}

fn merge_evidence(target: &mut BTreeMap<String, Value>, source: &Value) -> Result<(), String> {
    for row in source
        .get("evidenceRefs")
        .and_then(Value::as_array)
        .ok_or_else(|| "reverse_synthesis_invalid:evidenceRefs_array_required".to_owned())?
    {
        let key = row
            .get("id")
            .and_then(Value::as_str)
            .filter(|id| !id.trim().is_empty())
            .ok_or_else(|| "reverse_synthesis_invalid:evidence_id_required".to_owned())?;
        if target.get(key).is_some_and(|previous| previous != row) {
            return Err(format!(
                "reverse_synthesis_invalid:evidence_id_conflict:{key}"
            ));
        }
        target.insert(key.to_owned(), row.clone());
    }
    Ok(())
}

fn evidence_ids(capability: &Value) -> Result<Vec<String>, String> {
    let ids = strings(capability, "evidenceRefs")?;
    if ids.is_empty() {
        return Err("reverse_synthesis_invalid:capability_without_evidence".into());
    }
    Ok(ids)
}

fn clean_label(raw: &str) -> String {
    let collapsed = raw
        .replace(['\r', '\n', '\t'], " ")
        .split_whitespace()
        .collect::<Vec<_>>()
        .join(" ");
    let trimmed = collapsed
        .trim_matches(|c: char| {
            c.is_whitespace()
                || matches!(
                    c,
                    '。' | '，' | '；' | '：' | '、' | '.' | ',' | ';' | ':' | '！' | '!'
                )
        })
        .trim();
    if trimmed.is_empty() {
        collapsed.trim().to_owned()
    } else {
        trimmed.to_owned()
    }
}

fn actor_norm_key(actor: &str) -> String {
    let clean = clean_label(actor);
    let mut core = clean.as_str();
    for prefix in ["当前", "本机", "本地", "项目", "平台", "普通", "终端"] {
        if let Some(rest) = core.strip_prefix(prefix) {
            if rest.chars().count() >= 2 {
                core = rest.trim();
                break;
            }
        }
    }
    core.chars()
        .filter(|c| c.is_alphanumeric())
        .flat_map(char::to_lowercase)
        .collect()
}

fn phrase_norm_key(phrase: &str) -> String {
    let clean = clean_label(phrase);
    let mut core = clean.as_str();
    for prefix in ["实现", "支持", "提供", "进行", "完成"] {
        if let Some(rest) = core.strip_prefix(prefix) {
            if rest.chars().count() >= 4 {
                core = rest.trim();
                break;
            }
        }
    }
    let normalized = core
        .replace("以及", "/")
        .replace("及", "/")
        .replace("和", "/")
        .replace("与", "/")
        .replace('、', "/");
    normalized
        .chars()
        .filter(|c| c.is_alphanumeric())
        .flat_map(char::to_lowercase)
        .collect()
}

fn char_bigrams(text: &str) -> BTreeSet<(char, char)> {
    let chars: Vec<char> = text.chars().collect();
    chars.windows(2).map(|pair| (pair[0], pair[1])).collect()
}

fn should_merge_phrases(left: &str, right: &str) -> bool {
    let lk = phrase_norm_key(left);
    let rk = phrase_norm_key(right);
    if lk.is_empty() || rk.is_empty() {
        return false;
    }
    if lk == rk {
        return true;
    }
    let l_len = lk.chars().count();
    let r_len = rk.chars().count();
    if l_len < 5 || r_len < 5 {
        return false;
    }
    let l_prefix: String = lk.chars().take(2).collect();
    let r_prefix: String = rk.chars().take(2).collect();
    if l_prefix != r_prefix && !lk.contains(&rk) && !rk.contains(&lk) {
        return false;
    }
    let lb = char_bigrams(&lk);
    let rb = char_bigrams(&rk);
    if lb.is_empty() || rb.is_empty() {
        return false;
    }
    let inter = lb.intersection(&rb).count();
    let union = lb.union(&rb).count();
    (inter as f64 / union as f64) >= 0.78
}

fn build_actor_canonical_map(raw_actors: &BTreeSet<String>) -> BTreeMap<String, String> {
    let mut groups = BTreeMap::<String, BTreeSet<String>>::new();
    for actor in raw_actors {
        let clean = clean_label(actor);
        let key = actor_norm_key(&clean);
        groups
            .entry(if key.is_empty() { clean.clone() } else { key })
            .or_default()
            .insert(clean);
    }
    let mut map = BTreeMap::new();
    for actor in raw_actors {
        let clean = clean_label(actor);
        let key = actor_norm_key(&clean);
        let group_key = if key.is_empty() { &clean } else { &key };
        let canonical = groups[group_key]
            .iter()
            .min_by(|a, b| {
                a.chars()
                    .count()
                    .cmp(&b.chars().count())
                    .then_with(|| a.cmp(b))
            })
            .cloned()
            .unwrap_or(clean);
        map.insert(actor.clone(), canonical);
    }
    map
}

fn build_phrase_canonical_map(raw_phrases: &BTreeSet<String>) -> BTreeMap<String, String> {
    let cleaned: Vec<String> = raw_phrases
        .iter()
        .map(|s| clean_label(s))
        .collect::<BTreeSet<_>>()
        .into_iter()
        .collect();
    let mut parent: Vec<usize> = (0..cleaned.len()).collect();
    fn find(parent: &mut [usize], mut i: usize) -> usize {
        while parent[i] != i {
            parent[i] = parent[parent[i]];
            i = parent[i];
        }
        i
    }
    for i in 0..cleaned.len() {
        for j in (i + 1)..cleaned.len() {
            if should_merge_phrases(&cleaned[i], &cleaned[j]) {
                let ri = find(&mut parent, i);
                let rj = find(&mut parent, j);
                if ri != rj {
                    parent[rj] = ri;
                }
            }
        }
    }
    let mut clusters = BTreeMap::<usize, Vec<String>>::new();
    for i in 0..cleaned.len() {
        let root = find(&mut parent, i);
        clusters.entry(root).or_default().push(cleaned[i].clone());
    }
    let mut clean_to_canonical = BTreeMap::new();
    for members in clusters.into_values() {
        let canonical = members
            .iter()
            .min_by(|a, b| {
                a.chars()
                    .count()
                    .cmp(&b.chars().count())
                    .then_with(|| a.cmp(b))
            })
            .cloned()
            .unwrap_or_default();
        for member in members {
            clean_to_canonical.insert(member, canonical.clone());
        }
    }
    let mut map = BTreeMap::new();
    for raw in raw_phrases {
        let clean = clean_label(raw);
        let canonical = clean_to_canonical.get(&clean).cloned().unwrap_or(clean);
        map.insert(raw.clone(), canonical);
    }
    map
}

fn standard_title<'a>(capabilities: impl Iterator<Item = &'a Value>, field: &str) -> String {
    let mut names = BTreeSet::new();
    let mut unknowns = BTreeSet::new();
    for capability in capabilities {
        if let Some(text) = capability[field].as_str() {
            if text.starts_with("待核验") {
                unknowns.insert(text.to_owned());
            } else {
                names.insert(text.to_owned());
            }
        }
    }
    if names.len() == 1 {
        return names.into_iter().next().unwrap();
    }
    if names.len() > 1 {
        return format!(
            "待核验：{field}业务名称不一致（{}）",
            names.into_iter().collect::<Vec<_>>().join("／")
        );
    }
    unknowns
        .into_iter()
        .next()
        .unwrap_or_else(|| format!("待核验：缺少{field}业务名称"))
}

fn apply_standard_title(row: &mut Value, title: String) {
    if title.starts_with("待核验") {
        row["unknowns"] = json!([title.clone()]);
    }
    row["title"] = json!(title);
}

/// Build a structurally valid candidate from already verified facets.
pub(super) fn synthesize_candidate(
    raw_inventory: &Value,
    raw_shards: &[Value],
    snapshots: &Value,
) -> Result<Value, String> {
    match synthesize_candidate_with_policy(raw_inventory, raw_shards, snapshots, false)? {
        CandidateSynthesis::Candidate(candidate) => Ok(candidate),
        CandidateSynthesis::NoFacts(_) => Err("reverse_synthesis_invalid:no_capabilities".into()),
    }
}

pub(super) enum CandidateSynthesis {
    Candidate(Value),
    NoFacts(Value),
}

pub(super) fn synthesize_candidate_v6(
    raw_inventory: &Value,
    raw_shards: &[Value],
    snapshots: &Value,
) -> Result<CandidateSynthesis, String> {
    synthesize_candidate_with_policy(raw_inventory, raw_shards, snapshots, true)
}

fn synthesize_candidate_with_policy(
    raw_inventory: &Value,
    raw_shards: &[Value],
    snapshots: &Value,
    allow_empty_facts: bool,
) -> Result<CandidateSynthesis, String> {
    let inventory = reverse_coverage::normalize_inventory(raw_inventory, snapshots)?;
    let mut shards = Vec::with_capacity(raw_shards.len());
    let mut seen_facets = BTreeSet::new();
    for shard in raw_shards {
        let facet = shard
            .get("facet")
            .and_then(Value::as_str)
            .ok_or_else(|| "reverse_synthesis_invalid:facet_required".to_owned())?;
        if !FACETS.contains(&facet) || !seen_facets.insert(facet.to_owned()) {
            return Err(format!(
                "reverse_synthesis_invalid:duplicate_or_unknown_facet:{facet}"
            ));
        }
        let node_id = shard
            .get("nodeId")
            .and_then(Value::as_str)
            .ok_or_else(|| "reverse_synthesis_invalid:node_id_required".to_owned())?;
        shards.push(if allow_empty_facts {
            reverse_coverage::validate_shard_v6(node_id, facet, shard, &inventory, snapshots)?
        } else {
            reverse_coverage::validate_shard(node_id, facet, shard, &inventory, snapshots)?
        });
    }
    if seen_facets.len() != FACETS.len() {
        return Err("reverse_synthesis_invalid:all_facets_required".into());
    }

    let mut capabilities = BTreeMap::<String, Value>::new();
    let mut dispositions = BTreeMap::<String, Value>::new();
    let mut evidence = BTreeMap::<String, Value>::new();
    let mut unknowns = Vec::new();
    let mut conflicts = Vec::new();
    let mut omissions = Vec::new();
    let mut receipts = BTreeMap::<String, Value>::new();

    merge_evidence(&mut evidence, &inventory)?;
    merge_rows(&mut unknowns, &inventory, "unknowns")?;
    merge_rows(&mut omissions, &inventory, "omissions")?;
    for shard in &shards {
        merge_evidence(&mut evidence, shard)?;
        merge_rows(&mut unknowns, shard, "unknowns")?;
        merge_rows(&mut conflicts, shard, "conflicts")?;
        merge_rows(&mut omissions, shard, "omissions")?;
        for row in shard
            .get("issueReceipts")
            .and_then(Value::as_array)
            .into_iter()
            .flatten()
        {
            let key = row
                .get("issueId")
                .and_then(Value::as_str)
                .ok_or_else(|| "reverse_synthesis_invalid:issue_id_required".to_owned())?;
            if receipts.get(key).is_some_and(|previous| previous != row) {
                return Err(format!(
                    "reverse_synthesis_invalid:issue_receipt_conflict:{key}"
                ));
            }
            receipts.insert(key.to_owned(), row.clone());
        }
        for capability in shard
            .get("capabilities")
            .and_then(Value::as_array)
            .into_iter()
            .flatten()
        {
            let key = capability
                .get("id")
                .and_then(Value::as_str)
                .ok_or_else(|| "reverse_synthesis_invalid:capability_id_required".to_owned())?;
            if capabilities
                .insert(key.to_owned(), capability.clone())
                .is_some()
            {
                return Err(format!(
                    "reverse_synthesis_invalid:duplicate_capability:{key}"
                ));
            }
        }
        for disposition in shard
            .get("dispositions")
            .and_then(Value::as_array)
            .into_iter()
            .flatten()
        {
            let key = disposition
                .get("surfaceId")
                .and_then(Value::as_str)
                .ok_or_else(|| "reverse_synthesis_invalid:surface_id_required".to_owned())?;
            if dispositions
                .insert(key.to_owned(), disposition.clone())
                .is_some()
            {
                return Err(format!(
                    "reverse_synthesis_invalid:duplicate_surface_disposition:{key}"
                ));
            }
        }
    }
    if capabilities.is_empty() {
        if !allow_empty_facts {
            return Err("reverse_synthesis_invalid:no_capabilities".into());
        }
        return Ok(CandidateSynthesis::NoFacts(no_facts_summary(
            &inventory, &shards, snapshots,
        )));
    }

    let mut raw_actors = BTreeSet::new();
    for capability in capabilities.values() {
        let actor = capability["actor"]
            .as_str()
            .ok_or_else(|| "reverse_synthesis_invalid:actor_required".to_owned())?;
        raw_actors.insert(actor.to_owned());
    }
    let actor_map = build_actor_canonical_map(&raw_actors);
    let mut outcomes_by_actor = BTreeMap::<String, BTreeSet<String>>::new();
    for capability in capabilities.values() {
        let raw_actor = capability["actor"]
            .as_str()
            .ok_or_else(|| "reverse_synthesis_invalid:actor_required".to_owned())?;
        let actor = &actor_map[raw_actor];
        let outcome = capability["businessOutcome"]
            .as_str()
            .ok_or_else(|| "reverse_synthesis_invalid:business_outcome_required".to_owned())?;
        outcomes_by_actor
            .entry(actor.clone())
            .or_default()
            .insert(outcome.to_owned());
    }
    let outcome_maps: BTreeMap<String, BTreeMap<String, String>> = outcomes_by_actor
        .iter()
        .map(|(actor, set)| (actor.clone(), build_phrase_canonical_map(set)))
        .collect();
    let mut goals_by_epic = BTreeMap::<(String, String), BTreeSet<String>>::new();
    for capability in capabilities.values() {
        let raw_actor = capability["actor"].as_str().unwrap();
        let actor = actor_map[raw_actor].clone();
        let raw_outcome = capability["businessOutcome"].as_str().unwrap();
        let outcome = outcome_maps[&actor][raw_outcome].clone();
        let goal = capability["goal"]
            .as_str()
            .ok_or_else(|| "reverse_synthesis_invalid:goal_required".to_owned())?;
        goals_by_epic
            .entry((actor, outcome))
            .or_default()
            .insert(goal.to_owned());
    }
    let goal_maps: BTreeMap<(String, String), BTreeMap<String, String>> = goals_by_epic
        .iter()
        .map(|(epic_key, set)| (epic_key.clone(), build_phrase_canonical_map(set)))
        .collect();

    let mut epic_groups = BTreeMap::<(String, String), Vec<String>>::new();
    for (capability_id, capability) in &capabilities {
        let raw_actor = capability["actor"]
            .as_str()
            .ok_or_else(|| "reverse_synthesis_invalid:actor_required".to_owned())?;
        let actor = &actor_map[raw_actor];
        let raw_outcome = capability["businessOutcome"]
            .as_str()
            .ok_or_else(|| "reverse_synthesis_invalid:business_outcome_required".to_owned())?;
        let outcome = &outcome_maps[actor][raw_outcome];
        epic_groups
            .entry((actor.clone(), outcome.clone()))
            .or_default()
            .push(capability_id.clone());
    }
    let epic_ids = epic_groups
        .keys()
        .map(|(actor, outcome)| {
            (
                (actor.clone(), outcome.clone()),
                id("E", &format!("{actor}\0{outcome}")),
            )
        })
        .collect::<BTreeMap<_, _>>();

    let mut epics = Vec::with_capacity(epic_groups.len());
    for ((actor, outcome), capability_ids) in &epic_groups {
        let epic_id = &epic_ids[&(actor.clone(), outcome.clone())];
        let mut references = BTreeSet::new();
        for capability_id in capability_ids {
            references.extend(evidence_ids(&capabilities[capability_id])?);
        }
        epics.push(json!({
            "id": epic_id,
            "title": outcome,
            "actor": actor,
            "outcome": outcome,
            "evidenceRefs": references.into_iter().collect::<Vec<_>>(),
        }));
        if allow_empty_facts {
            apply_standard_title(
                epics.last_mut().unwrap(),
                standard_title(
                    capability_ids.iter().map(|id| &capabilities[id]),
                    "epicTitle",
                ),
            );
        }
    }

    let surfaces = inventory["surfaces"]
        .as_array()
        .into_iter()
        .flatten()
        .filter_map(|surface| {
            surface["id"]
                .as_str()
                .map(|id| (id.to_owned(), surface.clone()))
        })
        .collect::<BTreeMap<_, _>>();
    let mut feature_groups = BTreeMap::<(String, String, String), Vec<String>>::new();
    for (capability_id, capability) in &capabilities {
        let raw_actor = capability["actor"]
            .as_str()
            .ok_or_else(|| "reverse_synthesis_invalid:actor_required".to_owned())?;
        let actor = actor_map[raw_actor].clone();
        let raw_outcome = capability["businessOutcome"]
            .as_str()
            .ok_or_else(|| "reverse_synthesis_invalid:business_outcome_required".to_owned())?;
        let outcome = outcome_maps[&actor][raw_outcome].clone();
        let raw_goal = capability["goal"]
            .as_str()
            .ok_or_else(|| "reverse_synthesis_invalid:goal_required".to_owned())?;
        let goal = goal_maps[&(actor.clone(), outcome.clone())][raw_goal].clone();
        let surface_ids = strings(capability, "surfaceIds")?;
        if surface_ids.is_empty() || surface_ids.iter().any(|id| !surfaces.contains_key(id)) {
            return Err(format!(
                "reverse_synthesis_invalid:capability_surface_missing:{capability_id}"
            ));
        }
        feature_groups
            .entry((actor, outcome, goal))
            .or_default()
            .push(capability_id.clone());
    }

    let mut story_groups = BTreeMap::<(String, String), Vec<&str>>::new();
    let mut features = Vec::with_capacity(feature_groups.len());
    for ((actor, outcome, goal), capability_ids) in &feature_groups {
        let key = format!("{actor}\0{outcome}\0{goal}");
        let feature_id = id("F", &key);
        let parent_id = epic_ids[&(actor.clone(), outcome.clone())].clone();
        let mut references = BTreeSet::new();
        for capability_id in capability_ids {
            let capability = &capabilities[capability_id];
            references.extend(evidence_ids(capability)?);
            let raw_trigger = capability["trigger"]
                .as_str()
                .ok_or_else(|| "reverse_synthesis_invalid:trigger_required".to_owned())?;
            let trigger = clean_label(raw_trigger);
            story_groups
                .entry((feature_id.clone(), trigger))
                .or_default()
                .push(capability_id);
        }
        features.push(json!({
            "id": feature_id,
            "parentId": parent_id,
            "title": goal,
            "value": outcome,
            "capabilityIds": capability_ids,
            "evidenceRefs": references.into_iter().collect::<Vec<_>>(),
        }));
        if allow_empty_facts {
            apply_standard_title(
                features.last_mut().unwrap(),
                standard_title(
                    capability_ids.iter().map(|id| &capabilities[id]),
                    "featureTitle",
                ),
            );
            let mut rules = BTreeSet::new();
            for capability_id in capability_ids {
                rules.extend(strings(&capabilities[capability_id], "rules")?);
            }
            features.last_mut().unwrap()["rules"] = json!(rules);
        }
    }

    let mut stories = Vec::with_capacity(story_groups.len());
    let mut acceptance_criteria = Vec::with_capacity(capabilities.len());
    let mut capability_entities = BTreeMap::<String, (String, String, String)>::new();
    for ((feature_id, trigger), capability_ids) in story_groups {
        let first = &capabilities[capability_ids[0]];
        let mut standard = first.clone();
        let selected_titles = if allow_empty_facts {
            ["epicTitle", "featureTitle", "storyTitle"]
                .into_iter()
                .map(|field| {
                    (
                        field,
                        standard_title(capability_ids.iter().map(|id| &capabilities[*id]), field),
                    )
                })
                .collect::<BTreeMap<_, _>>()
        } else {
            BTreeMap::new()
        };
        let raw_actor = first["actor"].as_str().unwrap_or_default();
        let actor = actor_map
            .get(raw_actor)
            .map(String::as_str)
            .unwrap_or(raw_actor);
        let raw_outcome = first["businessOutcome"].as_str().unwrap_or_default();
        let outcome = outcome_maps
            .get(actor)
            .and_then(|m| m.get(raw_outcome))
            .map(String::as_str)
            .unwrap_or(raw_outcome);
        let raw_goal = first["goal"].as_str().unwrap_or_default();
        let goal = goal_maps
            .get(&(actor.to_owned(), outcome.to_owned()))
            .and_then(|m| m.get(raw_goal))
            .map(String::as_str)
            .unwrap_or(raw_goal);
        let parent_id = epic_ids[&(actor.to_owned(), outcome.to_owned())].clone();
        let story_id = id("S", &format!("{feature_id}\0{trigger}"));
        let mut branches = BTreeMap::<(&str, &str), (String, BTreeSet<String>)>::new();
        let mut behaviors = BTreeSet::new();
        let mut facts = BTreeMap::<&str, Vec<String>>::new();
        let mut references = BTreeSet::new();
        let mut surfaces = BTreeSet::new();
        let mut observed = true;
        for capability_id in capability_ids {
            let capability = &capabilities[capability_id];
            if allow_empty_facts {
                reverse_coverage::merge_standard_fields(&mut standard, capability)
                    .map_err(|reason| format!("reverse_synthesis_invalid:{reason}"))?;
            }
            let behavior = capability["behavior"]
                .as_str()
                .ok_or_else(|| "reverse_synthesis_invalid:behavior_required".to_owned())?;
            let source_ids = evidence_ids(capability)?;
            references.extend(source_ids.iter().cloned());
            behaviors.insert(behavior);
            if let Some(criteria) = capability["acceptance"]
                .as_array()
                .filter(|rows| !rows.is_empty())
            {
                for row in criteria {
                    let given = row["given"]
                        .as_str()
                        .filter(|text| !text.trim().is_empty())
                        .ok_or("reverse_synthesis_invalid:missing_given")?;
                    let result = row["then"]
                        .as_str()
                        .filter(|text| !text.trim().is_empty())
                        .ok_or("reverse_synthesis_invalid:missing_then")?;
                    branches
                        .entry((given, result))
                        .or_insert_with(|| {
                            (format!("{story_id}\0{given}\0{result}"), BTreeSet::new())
                        })
                        .1
                        .extend(source_ids.iter().cloned());
                }
            } else {
                branches
                    .entry((actor, behavior))
                    .or_insert_with(|| (capability_id.to_owned(), BTreeSet::new()))
                    .1
                    .extend(source_ids);
            }
            surfaces.extend(strings(capability, "surfaceIds")?);
            observed &= capability["claimType"] == "observed";
            for field in [
                "rules",
                "states",
                "errors",
                "recovery",
                "sideEffects",
                "unknowns",
            ] {
                let merged = facts.entry(field).or_default();
                for fact in strings(capability, field)? {
                    if !merged.contains(&fact) {
                        merged.push(fact);
                    }
                }
            }
            capability_entities.insert(
                capability_id.to_owned(),
                (parent_id.clone(), feature_id.clone(), story_id.clone()),
            );
        }
        let behavior = behaviors.into_iter().collect::<Vec<_>>().join("\n");
        let mut ac_ids = Vec::with_capacity(branches.len());
        for ((given, result), (key, sources)) in branches {
            let ac_id = id("AC", &key);
            acceptance_criteria.push(json!({
                "id": ac_id,
                "storyId": story_id,
                "given": given,
                "when": trigger,
                "then": result,
                "validationStatus": "unverified",
                "evidenceRefs": sources,
            }));
            ac_ids.push(ac_id);
        }
        stories.push(json!({
            "id": story_id,
            "parentId": feature_id,
            "title": trigger,
            "actor": actor,
            "goal": goal,
            "value": behavior,
            "behavior": behavior,
            "rules": facts["rules"],
            "unknowns": facts["unknowns"],
            "claimType": if observed { "observed" } else { "inferred" },
            "confidence": if observed { "high" } else { "medium" },
            "surfaceIds": surfaces,
            "acceptanceCriteriaIds": ac_ids,
            "evidenceRefs": references,
            "states": facts["states"],
            "errors": facts["errors"],
            "recovery": facts["recovery"],
            "sideEffects": facts["sideEffects"],
        }));
        if allow_empty_facts {
            let story = stories.last_mut().unwrap();
            for field in ["epicTitle", "featureTitle", "storyTitle", "logicalDesign"] {
                story[field] = standard[field].clone();
            }
            for (field, title) in selected_titles {
                story[field] = json!(title);
            }
            story["trigger"] = json!(trigger);
            story["value"] = json!(outcome);
            story["title"] = story["storyTitle"].clone();
            reverse_coverage::normalize_standard_fields(story)
                .map_err(|reason| format!("reverse_synthesis_invalid:{reason}"))?;
        }
    }

    let mut coverage = Vec::new();
    for surface in inventory["surfaces"].as_array().into_iter().flatten() {
        let surface_id = surface["id"]
            .as_str()
            .ok_or_else(|| "reverse_synthesis_invalid:inventory_surface_id_required".to_owned())?;
        let disposition = dispositions
            .get(surface_id)
            .ok_or_else(|| format!("reverse_synthesis_invalid:missing_disposition:{surface_id}"))?;
        let status = disposition["status"]
            .as_str()
            .ok_or_else(|| format!("reverse_synthesis_invalid:disposition_status:{surface_id}"))?;
        if status == "covered" {
            let capability_ids = strings(disposition, "capabilityIds")?;
            let mut entities = BTreeSet::new();
            let mut references = BTreeSet::new();
            for capability_id in capability_ids {
                let capability = capabilities.get(&capability_id).ok_or_else(|| {
                    format!(
                        "reverse_synthesis_invalid:unknown_disposition_capability:{capability_id}"
                    )
                })?;
                if !strings(capability, "surfaceIds")?
                    .iter()
                    .any(|id| id == surface_id)
                {
                    return Err(format!("reverse_synthesis_invalid:capability_surface_mismatch:{capability_id}:{surface_id}"));
                }
                let (epic_id, feature_id, story_id) = &capability_entities[&capability_id];
                entities.insert(epic_id.clone());
                entities.insert(feature_id.clone());
                entities.insert(story_id.clone());
                references.extend(evidence_ids(capability)?);
            }
            coverage.push(json!({
                "surfaceId": surface_id,
                "status": "covered",
                "entityIds": entities.into_iter().collect::<Vec<_>>(),
                "evidenceRefs": references.into_iter().collect::<Vec<_>>(),
            }));
        } else {
            coverage.push(json!({
                "surfaceId": surface_id,
                "status": status,
                "reason": disposition["reason"],
                "entityIds": [],
                "evidenceRefs": [],
            }));
        }
    }

    let mut candidate = json!({
        "kind": "requirements_candidate",
        "schemaVersion": 1,
        "epics": epics,
        "features": features,
        "stories": stories,
        "acceptanceCriteria": acceptance_criteria,
        "coverage": coverage,
        "evidenceRefs": evidence.into_values().collect::<Vec<_>>(),
        "unknowns": unknowns,
        "conflicts": conflicts,
        "omissions": omissions,
        "issueReceipts": receipts.into_values().collect::<Vec<_>>(),
    });
    if allow_empty_facts {
        candidate["standardVersion"] = json!(1);
    }
    if !allow_empty_facts && candidate["unknowns"].as_array().is_none_or(Vec::is_empty) {
        candidate["unknowns"] = json!(["结构化验收条件须经语义审核，不能仅凭源码结构视为已确认。"]);
    }
    let checked = if allow_empty_facts {
        reverse_coverage::validate_requirements_v6(&candidate, &inventory, &shards, snapshots)?
    } else {
        reverse_coverage::validate_requirements(&candidate, &inventory, &shards, snapshots)?
    };
    Ok(CandidateSynthesis::Candidate(checked))
}

fn no_facts_summary(inventory: &Value, shards: &[Value], snapshots: &Value) -> Value {
    let checked_paths = inventory["checkedPaths"]
        .as_array()
        .cloned()
        .unwrap_or_default();
    let unresolved_paths = checked_paths
        .iter()
        .filter(|row| row["status"] != "checked")
        .cloned()
        .collect::<Vec<_>>();
    let surfaces = inventory["surfaces"]
        .as_array()
        .cloned()
        .unwrap_or_default();
    let dispositions = shards
        .iter()
        .flat_map(|shard| shard["dispositions"].as_array().into_iter().flatten())
        .cloned()
        .collect::<Vec<_>>();
    let shard_gaps = shards
        .iter()
        .map(|shard| {
            json!({
                "facet":shard["facet"],
                "unknowns":shard["unknowns"],
                "conflicts":shard["conflicts"],
                "omissions":shard["omissions"],
                "issueReceipts":shard["issueReceipts"],
            })
        })
        .collect::<Vec<_>>();
    json!({
        "kind":"reverse_no_facts",
        "schemaVersion":1,
        "snapshotId":snapshots["__sourceScope"]["snapshotId"],
        "manifestHash":snapshots["__sourceScope"]["manifestHash"],
        "reason":"未校验出可安全登记的需求事实",
        "coverage":{
            "status":"partial",
            "pathCount":checked_paths.len(),
            "checkedPathCount":checked_paths.len().saturating_sub(unresolved_paths.len()),
            "unresolvedPaths":unresolved_paths,
            "surfaceCount":surfaces.len(),
            "dispositions":dispositions,
            "inventoryUnknowns":inventory["unknowns"],
            "inventoryOmissions":inventory["omissions"],
            "shardGaps":shard_gaps,
        },
        "registration":{"state":"not_applicable","created":0,"updated":0,"reused":0},
    })
}

#[cfg(test)]
mod tests {
    use super::*;

    fn add_standard_fields(capability: &mut Value) {
        capability["epicTitle"] = json!("任务管理");
        capability["featureTitle"] = json!("任务创建");
        capability["storyTitle"] = json!("创建任务");
        capability["logicalDesign"] = json!({
            "inputs":["任务标题来自提交字段，必须非空"],
            "outputs":["返回新任务编号并写入任务记录"],
            "calculations":["任务标题为空则返回校验错误，不创建任务"],
            "steps":["先检查必填字段，再写入任务记录并返回编号"],
            "branches":["无效字段→返回校验错误→不返回新任务编号"],
            "precision":["不适用：任务创建不涉及数值计算或日期舍入"]
        });
    }

    fn candidate_v6(inventory: &Value, shards: &[Value], snapshots: &Value) -> Value {
        let CandidateSynthesis::Candidate(candidate) =
            synthesize_candidate_v6(inventory, shards, snapshots).unwrap()
        else {
            panic!("预期生成已验证能力候选");
        };
        candidate
    }

    #[test]
    fn cr207_v6_titles_and_logic_reach_candidate_without_identity_drift() {
        let (snapshots, mut shards, inventory) = fixture();
        let legacy = synthesize_candidate(&inventory, &shards, &snapshots).unwrap();
        add_standard_fields(&mut shards[1]["capabilities"][0]);
        let candidate = candidate_v6(&inventory, &shards, &snapshots);
        assert_eq!(candidate["standardVersion"], 1);
        assert_eq!(candidate["epics"][0]["title"], "任务管理");
        assert_eq!(candidate["features"][0]["title"], "任务创建");
        assert_eq!(candidate["features"][0]["rules"], json!(["校验必填字段"]));
        assert_eq!(candidate["stories"][0]["title"], "创建任务");
        assert_eq!(candidate["stories"][0]["trigger"], "提交合法任务");
        assert_eq!(candidate["stories"][0]["value"], "完成任务管理");
        assert_eq!(
            candidate["stories"][0]["logicalDesign"],
            shards[1]["capabilities"][0]["logicalDesign"]
        );
        for field in ["epics", "features", "stories"] {
            assert_eq!(candidate[field][0]["id"], legacy[field][0]["id"]);
        }
        assert!(legacy.get("standardVersion").is_none());
        assert!(legacy["stories"][0].get("logicalDesign").is_none());
        shards[1]["capabilities"][0]["storyTitle"] = json!("登记任务");
        let renamed = candidate_v6(&inventory, &shards, &snapshots);
        assert_eq!(renamed["stories"][0]["id"], candidate["stories"][0]["id"]);
        assert_eq!(
            renamed["acceptanceCriteria"],
            candidate["acceptanceCriteria"]
        );
    }

    #[test]
    fn cr207_v6_old_facts_remain_partial_with_six_explicit_unknowns() {
        let (snapshots, shards, inventory) = fixture();
        let candidate = candidate_v6(&inventory, &shards, &snapshots);
        let story = &candidate["stories"][0];
        assert_eq!(candidate["validation"]["status"], "partial");
        assert!(story["title"].as_str().unwrap().starts_with("待核验："));
        for field in reverse_coverage::LOGICAL_DESIGN_FIELDS {
            assert!(story["logicalDesign"][*field][0]
                .as_str()
                .unwrap()
                .contains(field));
        }
        assert!(!story["logicalDesign"].to_string().contains("P×r"));
        assert!(story["unknowns"].as_array().unwrap().len() >= 9);
    }

    #[test]
    fn cr207_v6_cross_facet_logic_merge_keeps_every_item_and_is_order_independent() {
        let (snapshots, mut shards, mut inventory) = fixture();
        add_interaction(&mut shards, &mut inventory, "展示任务详情");
        add_standard_fields(&mut shards[0]["capabilities"][0]);
        add_standard_fields(&mut shards[1]["capabilities"][0]);
        shards[0]["capabilities"][0]["logicalDesign"]["steps"] =
            json!(["提交创建任务表单后展示任务详情"]);
        shards[0]["capabilities"][0]["logicalDesign"]["outputs"] =
            json!(["界面展示已创建任务的详情状态"]);
        let candidate = candidate_v6(&inventory, &shards, &snapshots);
        assert_eq!(candidate["stories"].as_array().unwrap().len(), 1);
        assert_eq!(
            candidate["stories"][0]["logicalDesign"]["steps"]
                .as_array()
                .unwrap()
                .len(),
            2
        );
        assert_eq!(
            candidate["stories"][0]["logicalDesign"]["outputs"]
                .as_array()
                .unwrap()
                .len(),
            2
        );
        shards.reverse();
        let reordered = candidate_v6(&inventory, &shards, &snapshots);
        assert_eq!(candidate["stories"], reordered["stories"]);
        assert_eq!(candidate["epics"], reordered["epics"]);
        assert_eq!(candidate["features"], reordered["features"]);
    }

    #[test]
    fn cr207_v6_rejects_invalid_logic_types_before_synthesis() {
        let (snapshots, mut shards, inventory) = fixture();
        add_standard_fields(&mut shards[1]["capabilities"][0]);
        shards[1]["capabilities"][0]["logicalDesign"]["precision"] = json!("HALF_UP");
        assert!(synthesize_candidate_v6(&inventory, &shards, &snapshots)
            .err()
            .unwrap()
            .contains("precision_array_required"));
    }

    fn fixture() -> (Value, Vec<Value>, Value) {
        let path = "src/service.rs";
        let snapshots = json!({
            "__sourceScope": {
                "snapshotId": "snapshot-1",
                "manifestHash": "manifest-1",
                "paths": [path],
                "evidenceFiles": {path: {"hash": "sha256:source-1", "totalLines": 20}}
            }
        });
        let inventory = json!({
            "kind": "surface_inventory", "schemaVersion": 1,
            "surfaces": [{"id":"SVC-1","title":"创建任务","description":"创建任务并返回编号","facet":"service","domainId":"svc","evidenceRefs":["V-SCAN"]}],
            "evidenceRefs": [{"id":"V-SCAN","path":path,"startLine":2,"endLine":4}],
            "checkedPaths": [{"path":path,"status":"checked","evidenceRefs":["V-SCAN"]}],
            "unknowns": [], "omissions": []
        });
        let shards = vec![
            json!({
                "kind":"capability_shard","schemaVersion":1,"nodeId":"facts-interaction","facet":"interaction",
                "surfaceIds":[],"capabilities":[],"dispositions":[],"evidenceRefs":[],"unknowns":[],"conflicts":[],"omissions":[],"notApplicable":{"reason":"该入口无交互界面证据"}
            }),
            json!({
                "kind":"capability_shard","schemaVersion":1,"nodeId":"facts-service","facet":"service",
                "surfaceIds":["SVC-1"],
                "capabilities":[{"id":"CAP-1","actor":"项目用户","businessOutcome":"完成任务管理","goal":"创建任务","trigger":"提交合法任务","behavior":"返回新任务编号","rules":["校验必填字段"],"states":[],"errors":["无效字段时返回校验错误"],"recovery":[],"sideEffects":["写入任务记录"],"surfaceIds":["SVC-1"],"evidenceRefs":["V-SVC"],"claimType":"observed","unknowns":[]}],
                "dispositions":[{"surfaceId":"SVC-1","status":"covered","capabilityIds":["CAP-1"]}],
                "evidenceRefs":[{"id":"V-SVC","path":path,"startLine":5,"endLine":12}],"unknowns":[],"conflicts":[],"omissions":[],"notApplicable":null
            }),
            json!({
                "kind":"capability_shard","schemaVersion":1,"nodeId":"facts-integration","facet":"integration",
                "surfaceIds":[],"capabilities":[],"dispositions":[],"evidenceRefs":[],"unknowns":[],"conflicts":[],"omissions":[],"notApplicable":{"reason":"该入口未展示外部集成"}
            }),
        ];
        (snapshots, shards, inventory)
    }

    #[test]
    fn acceptance_branches_keep_conditions_results_and_identity_when_reordered() {
        let (snapshots, mut shards, inventory) = fixture();
        shards[1]["capabilities"][0]["acceptance"] = json!([
            {"given":"必填字段完整","then":"返回新任务编号"},
            {"given":"缺少任务标题","then":"提示标题必填"}
        ]);
        let result = synthesize_candidate(&inventory, &shards, &snapshots).unwrap();
        assert_eq!(result["acceptanceCriteria"].as_array().unwrap().len(), 2);
        assert_eq!(
            result["stories"][0]["acceptanceCriteriaIds"]
                .as_array()
                .unwrap()
                .len(),
            2
        );
        shards[1]["capabilities"][0]["acceptance"]
            .as_array_mut()
            .unwrap()
            .reverse();
        let reordered = synthesize_candidate(&inventory, &shards, &snapshots).unwrap();
        assert_eq!(
            result["acceptanceCriteria"],
            reordered["acceptanceCriteria"]
        );
    }

    #[test]
    fn candidate_keeps_evidence_behavior_parent_chain_and_unverified_ac() {
        let (snapshots, shards, inventory) = fixture();
        let candidate = synthesize_candidate(&inventory, &shards, &snapshots).unwrap();
        assert_eq!(candidate["validation"]["status"], "partial");
        assert_eq!(candidate["epics"].as_array().unwrap().len(), 1);
        assert_eq!(candidate["features"].as_array().unwrap().len(), 1);
        assert_eq!(candidate["stories"].as_array().unwrap().len(), 1);
        let story = &candidate["stories"][0];
        assert_eq!(story["parentId"], candidate["features"][0]["id"]);
        assert_eq!(
            candidate["features"][0]["parentId"],
            candidate["epics"][0]["id"]
        );
        assert_eq!(story["behavior"], "返回新任务编号");
        assert_eq!(story["errors"][0], "无效字段时返回校验错误");
        assert_eq!(
            candidate["acceptanceCriteria"][0]["validationStatus"],
            "unverified"
        );
        assert_eq!(candidate["coverage"][0]["status"], "covered");
        assert_eq!(candidate["coverage"][0]["evidenceRefs"][0], "V-SVC");
    }

    fn add_interaction(shards: &mut [Value], inventory: &mut Value, behavior: &str) {
        inventory["surfaces"].as_array_mut().unwrap().push(json!({
            "id":"UI-1","title":"新建任务","description":"提交表单创建任务",
            "facet":"interaction","domainId":"ui","evidenceRefs":["V-SCAN"]
        }));
        shards[0] = json!({
            "kind":"capability_shard","schemaVersion":1,"nodeId":"facts-interaction","facet":"interaction",
            "surfaceIds":["UI-1"],"capabilities":[{
                "id":"CAP-UI","actor":"项目用户","businessOutcome":"完成任务管理","goal":"创建任务",
                "trigger":"提交合法任务","behavior":behavior,"rules":["校验必填字段"],"states":["已提交"],
                "errors":[],"recovery":["重试"],"sideEffects":[],"surfaceIds":["UI-1"],
                "evidenceRefs":["V-UI"],"claimType":"inferred","unknowns":["刷新时机待核实"]
            }],"dispositions":[{"surfaceId":"UI-1","status":"covered","capabilityIds":["CAP-UI"]}],
            "evidenceRefs":[{"id":"V-UI","path":"src/service.rs","startLine":13,"endLine":18}],
            "unknowns":[],"conflicts":[],"omissions":[],"notApplicable":null
        });
    }

    #[test]
    fn combines_shared_story_and_keeps_each_result_bound_to_its_evidence() {
        let (snapshots, mut shards, mut inventory) = fixture();
        let initial = synthesize_candidate(&inventory, &shards, &snapshots).unwrap();
        add_interaction(&mut shards, &mut inventory, "展示任务详情");
        let candidate = synthesize_candidate(&inventory, &shards, &snapshots).unwrap();
        assert_eq!(candidate["stories"].as_array().unwrap().len(), 1);
        let story = &candidate["stories"][0];
        assert_eq!(story["id"], initial["stories"][0]["id"]);
        assert_eq!(story["surfaceIds"], json!(["SVC-1", "UI-1"]));
        assert_eq!(story["evidenceRefs"], json!(["V-SVC", "V-UI"]));
        assert_eq!(story["claimType"], "inferred");
        assert_eq!(story["confidence"], "medium");
        assert_eq!(story["rules"], json!(["校验必填字段"]));
        assert_eq!(story["states"], json!(["已提交"]));
        assert_eq!(story["errors"], json!(["无效字段时返回校验错误"]));
        assert_eq!(story["recovery"], json!(["重试"]));
        assert_eq!(story["sideEffects"], json!(["写入任务记录"]));
        assert_eq!(story["unknowns"], json!(["刷新时机待核实"]));
        let criteria = candidate["acceptanceCriteria"].as_array().unwrap();
        assert_eq!(criteria.len(), 2);
        assert!(criteria.contains(&initial["acceptanceCriteria"][0]));
        assert!(criteria.iter().any(|criterion| {
            criterion["then"] == "展示任务详情"
                && criterion["evidenceRefs"] == json!(["V-UI"])
                && criterion["storyId"] == story["id"]
        }));
        for coverage in candidate["coverage"].as_array().unwrap() {
            assert!(coverage["entityIds"]
                .as_array()
                .unwrap()
                .contains(&story["id"]));
        }
        shards.reverse();
        let reordered = synthesize_candidate(&inventory, &shards, &snapshots).unwrap();
        for field in [
            "epics",
            "features",
            "stories",
            "acceptanceCriteria",
            "coverage",
            "evidenceRefs",
        ] {
            assert_eq!(candidate[field], reordered[field]);
        }
        assert!(reordered["validation"]["gaps"]
            .as_array()
            .unwrap()
            .iter()
            .any(|gap| gap["location"] == "/shards/2/capabilities/CAP-UI/unknowns/0"));
    }

    #[test]
    fn identical_cross_facet_results_share_one_criterion_with_both_sources() {
        let (snapshots, mut shards, mut inventory) = fixture();
        add_interaction(&mut shards, &mut inventory, "返回新任务编号");
        let candidate = synthesize_candidate(&inventory, &shards, &snapshots).unwrap();
        assert_eq!(candidate["stories"].as_array().unwrap().len(), 1);
        assert_eq!(candidate["acceptanceCriteria"].as_array().unwrap().len(), 1);
        assert_eq!(
            candidate["acceptanceCriteria"][0]["evidenceRefs"],
            json!(["V-SVC", "V-UI"])
        );
        assert_eq!(candidate["stories"][0]["behavior"], "返回新任务编号");
    }

    #[test]
    fn same_trigger_under_distinct_goals_does_not_merge() {
        let (snapshots, mut shards, mut inventory) = fixture();
        add_interaction(&mut shards, &mut inventory, "更新任务列表");
        shards[0]["capabilities"][0]["goal"] = json!("查看任务列表");
        let candidate = synthesize_candidate(&inventory, &shards, &snapshots).unwrap();
        assert_eq!(candidate["stories"].as_array().unwrap().len(), 2);
        assert_ne!(
            candidate["stories"][0]["parentId"],
            candidate["stories"][1]["parentId"]
        );
        assert_ne!(candidate["stories"][0]["id"], candidate["stories"][1]["id"]);
    }

    #[test]
    fn refuses_incomplete_facets_and_duplicate_source_evidence() {
        let (snapshots, mut shards, inventory) = fixture();
        shards.pop();
        assert!(synthesize_candidate(&inventory, &shards, &snapshots)
            .unwrap_err()
            .contains("all_facets_required"));

        let (snapshots, mut shards, inventory) = fixture();
        shards[2]["facet"] = json!("service");
        assert!(synthesize_candidate(&inventory, &shards, &snapshots)
            .unwrap_err()
            .contains("duplicate_or_unknown_facet"));
    }

    #[test]
    fn groups_related_goals_under_business_outcome_with_stable_ids() {
        let (snapshots, mut shards, inventory) = fixture();
        let second_capability = json!({
            "id":"CAP-2","actor":"项目用户","businessOutcome":"完成任务管理",
            "goal":"查询任务","trigger":"按条件搜索","behavior":"返回匹配的任务",
            "rules":[],"states":[],"errors":[],"recovery":[],"sideEffects":[],
            "surfaceIds":["SVC-1"],"evidenceRefs":["V-SVC"],"claimType":"observed","unknowns":[]
        });
        shards[1]["capabilities"]
            .as_array_mut()
            .unwrap()
            .push(second_capability);
        shards[1]["dispositions"][0]["capabilityIds"] = json!(["CAP-1", "CAP-2"]);
        let candidate = synthesize_candidate(&inventory, &shards, &snapshots).unwrap();
        assert_eq!(candidate["epics"].as_array().unwrap().len(), 1);
        assert_eq!(candidate["features"].as_array().unwrap().len(), 2);
        assert_eq!(candidate["stories"].as_array().unwrap().len(), 2);
        let epic_id = candidate["epics"][0]["id"].clone();
        assert!(candidate["features"]
            .as_array()
            .unwrap()
            .iter()
            .all(|feature| feature["parentId"] == epic_id));
        let repeated = synthesize_candidate(&inventory, &shards, &snapshots).unwrap();
        assert_eq!(candidate, repeated);
    }

    #[test]
    fn v6_returns_a_partial_no_facts_result_without_fabricating_entities() {
        let (snapshots, mut shards, inventory) = fixture();
        shards[1]["capabilities"] = json!([]);
        shards[1]["dispositions"] = json!([{
            "surfaceId":"SVC-1",
            "status":"unresolved",
            "reason":"暂态模型失败后，有限重试已耗尽",
            "capabilityIds":[]
        }]);
        shards[1]["evidenceRefs"] = json!([]);
        shards[1]["unknowns"] = json!(["服务行为尚未核实"]);
        shards[1]["omissions"] = json!(["SVC-1 未形成可登记事实"]);

        let CandidateSynthesis::NoFacts(summary) =
            synthesize_candidate_v6(&inventory, &shards, &snapshots).unwrap()
        else {
            panic!("没有已验证能力时不得生成需求实体");
        };

        assert_eq!(summary["kind"], "reverse_no_facts");
        assert_eq!(summary["coverage"]["status"], "partial");
        assert_eq!(summary["registration"]["state"], "not_applicable");
        assert_eq!(summary["registration"]["created"], 0);
        assert_eq!(
            summary["coverage"]["dispositions"][0]["status"],
            "unresolved"
        );
        assert_eq!(
            summary["coverage"]["shardGaps"][1]["unknowns"][0],
            "服务行为尚未核实"
        );
    }

    #[test]
    fn normalizes_cross_facet_synonymous_actors_and_outcomes_deterministically() {
        let (snapshots, mut shards, mut inventory) = fixture();
        add_interaction(&mut shards, &mut inventory, "展示任务详情");
        shards[0]["capabilities"][0]["actor"] = json!("本机用户");
        shards[0]["capabilities"][0]["businessOutcome"] = json!("实现任务管理。");
        shards[0]["capabilities"][0]["goal"] = json!("创建任务。");
        let forward = synthesize_candidate(&inventory, &shards, &snapshots).unwrap();
        assert_eq!(forward["epics"].as_array().unwrap().len(), 1);
        assert_eq!(forward["features"].as_array().unwrap().len(), 1);
        assert_eq!(forward["stories"].as_array().unwrap().len(), 1);
        shards.reverse();
        let reversed = synthesize_candidate(&inventory, &shards, &snapshots).unwrap();
        assert_eq!(forward["epics"], reversed["epics"]);
        assert_eq!(forward["features"], reversed["features"]);
        assert_eq!(forward["stories"], reversed["stories"]);
    }
}
