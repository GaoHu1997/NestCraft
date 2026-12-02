//! Source-owned input resolution, FEAT019 proposal. Never adds producer Stories
//! to the consumer execute set or uses all historical execution_task rows.
use super::published_inputs::{valid_hash, RequiredInput};
use crate::commands::projects::{
    self, RequirementFeatureManifest, RequirementSource, RequirementSources,
};
use sha2::{Digest, Sha256};
use std::{
    collections::{BTreeMap, BTreeSet},
    path::Path,
};

fn unique<'a>(
    sources: &'a RequirementSources,
    id: &str,
    kind: &str,
) -> Result<&'a RequirementSource, String> {
    let mut hits = sources
        .sources
        .iter()
        .filter(|s| s.node.as_ref().is_some_and(|n| n.entity_id == id));
    let hit = hits
        .next()
        .ok_or("DISPATCH_DEPENDENCY_PRODUCER_SOURCE_MISSING")?;
    if hits.next().is_some()
        || hit.node.as_ref().unwrap().kind != kind
        || hit.error.is_some()
        || !hit.issues.is_empty()
    {
        return Err("DISPATCH_DEPENDENCY_PRODUCER_AMBIGUOUS_OR_INVALID".into());
    }
    Ok(hit)
}
/// execute is extracted from the original full StoryDecision map after its
/// normal allStoryDispositions/fullObligations checks. It is not request scope.
pub fn resolve(
    root: &Path,
    consumer: &RequirementFeatureManifest,
    execute: &BTreeSet<String>,
) -> Result<Vec<RequiredInput>, String> {
    if !consumer.complete || !consumer.ready {
        return Err("DISPATCH_DEPENDENCY_MANIFEST_NOT_READY".into());
    }
    let sources = projects::collect_requirement_sources(root)?;
    if !sources.complete {
        return Err("DISPATCH_DEPENDENCY_SOURCE_INCOMPLETE".into());
    }
    let local: BTreeSet<_> = consumer
        .stories
        .iter()
        .map(|s| {
            s.node
                .as_ref()
                .map(|n| n.entity_id.clone())
                .ok_or("STORY_SOURCE_INVALID")
        })
        .collect::<Result<_, _>>()?;
    if !execute.is_subset(&local) {
        return Err("STORY_OUTSIDE_FEATURE_OR_MISSING".into());
    }
    let mut seen = BTreeSet::new();
    let mut required = Vec::new();
    // Validate declarations on ALL local Stories, even deferred ones. Only actual
    // consumers enter the required list; the denominator itself is not rewritten.
    for source in &consumer.stories {
        let successor = &source
            .node
            .as_ref()
            .ok_or("STORY_SOURCE_INVALID")?
            .entity_id;
        for scenario in &source.scenarios {
            for dependency in &scenario.artifact_dependencies {
                if !seen.insert((
                    successor.clone(),
                    dependency.predecessor_story_id.clone(),
                    dependency.artifact_key.clone(),
                )) {
                    return Err("DISPATCH_DEPENDENCY_DUPLICATE".into());
                }
                let producer = unique(&sources, &dependency.predecessor_story_id, "story")?;
                let owner = producer
                    .node
                    .as_ref()
                    .unwrap()
                    .parent_id
                    .as_deref()
                    .ok_or("DISPATCH_DEPENDENCY_PRODUCER_PARENT_MISSING")?;
                unique(&sources, owner, "feature")?;
                let outputs: Vec<_> = producer
                    .scenarios
                    .iter()
                    .flat_map(|s| &s.artifact_outputs)
                    .filter(|o| o.artifact_key == dependency.artifact_key)
                    .collect();
                if outputs.len() != 1 {
                    return Err("DISPATCH_DEPENDENCY_OUTPUT_NOT_DECLARED_OR_AMBIGUOUS".into());
                }
                if dependency
                    .expected_revision
                    .as_ref()
                    .is_some_and(|h| !valid_hash(h))
                {
                    return Err("DISPATCH_DEPENDENCY_REVISION_INVALID".into());
                }
                let declaration = serde_json::to_vec(outputs[0]).map_err(|e| e.to_string())?;
                // Exact existing delivery json_hash(output), not a new publication hash.
                let declaration_hash = format!("sha256:{:x}", Sha256::digest(&declaration));
                if execute.contains(successor) {
                    required.push(RequiredInput {
                        successor_story: successor.clone(),
                        predecessor_story: dependency.predecessor_story_id.clone(),
                        artifact_key: dependency.artifact_key.clone(),
                        producer_feature: owner.into(),
                        expected_revision: dependency.expected_revision.clone(),
                        declaration_hash,
                        live_in_this_batch: owner == consumer.feature_id
                            && execute.contains(&dependency.predecessor_story_id),
                    });
                }
            }
        }
    }
    required.sort_by(|a, b| {
        (&a.successor_story, &a.predecessor_story, &a.artifact_key).cmp(&(
            &b.successor_story,
            &b.predecessor_story,
            &b.artifact_key,
        ))
    });
    validate_live_graph(&required)?;
    if projects::collect_requirement_sources(root)?.manifest_hash != sources.manifest_hash
        || projects::compile_feature_manifest(root, &consumer.feature_id)?.manifest_hash
            != consumer.manifest_hash
    {
        return Err("SOURCE_CHANGED_DURING_VALIDATION".into());
    }
    Ok(required)
}
/// Budgets retain existing 2048/8192/64 values, count only this declaration set
/// and its live graph. A publication is a frozen leaf, not a new waiting edge.
fn validate_live_graph(required: &[RequiredInput]) -> Result<(), String> {
    let mut nodes = BTreeSet::new();
    let mut edges = BTreeSet::new();
    let mut outgoing = BTreeMap::<String, Vec<String>>::new();
    for r in required {
        nodes.insert(r.successor_story.clone());
        if r.live_in_this_batch {
            nodes.insert(r.predecessor_story.clone());
            if edges.insert((r.predecessor_story.clone(), r.successor_story.clone())) {
                outgoing
                    .entry(r.predecessor_story.clone())
                    .or_default()
                    .push(r.successor_story.clone());
            }
        }
    }
    if nodes.len() > 2048 || required.len() > 8192 {
        return Err("DELIVERY_DEPENDENCY_GRAPH_BUDGET".into());
    }
    let mut indegree: BTreeMap<_, usize> = nodes.iter().map(|n| (n.clone(), 0)).collect();
    for (_, s) in &edges {
        *indegree.get_mut(s).unwrap() += 1;
    }
    // Preserve the existing delivery budget's NODE depth: a root is depth 1.
    let mut queue: Vec<_> = indegree
        .iter()
        .filter(|(_, d)| **d == 0)
        .map(|(n, _)| (n.clone(), 1usize))
        .collect();
    let mut count = 0;
    let mut depth = BTreeMap::<String, usize>::new();
    while let Some((n, d)) = queue.pop() {
        count += 1;
        if d > 64 {
            return Err("DELIVERY_DEPENDENCY_GRAPH_DEPTH_BUDGET".into());
        }
        if let Some(next) = outgoing.get(&n) {
            for s in next {
                let max = depth.entry(s.clone()).or_default();
                *max = (*max).max(d + 1);
                let v = indegree.get_mut(s).unwrap();
                *v -= 1;
                if *v == 0 {
                    queue.push((s.clone(), *max));
                }
            }
        }
    }
    if count != nodes.len() {
        return Err("DISPATCH_DEPENDENCY_CYCLE".into());
    }
    Ok(())
}

#[cfg(test)]
mod tests {
    use super::*;
    fn edge(p: &str, s: &str, live: bool) -> RequiredInput {
        RequiredInput {
            successor_story: s.into(),
            predecessor_story: p.into(),
            artifact_key: "output".into(),
            producer_feature: "FEAT-019".into(),
            expected_revision: None,
            declaration_hash: format!("sha256:{}", "a".repeat(64)),
            live_in_this_batch: live,
        }
    }
    #[test]
    fn historical_leaf_does_not_create_a_wait_cycle() {
        assert!(validate_live_graph(&[edge("A", "B", false), edge("B", "A", true)]).is_ok());
    }
    #[test]
    fn actual_live_cycle_is_rejected() {
        assert_eq!(
            validate_live_graph(&[edge("A", "B", true), edge("B", "A", true)]).unwrap_err(),
            "DISPATCH_DEPENDENCY_CYCLE"
        );
    }
    #[test]
    fn reachable_depth_and_node_budgets_remain() {
        let chain: Vec<_> = (0..64)
            .map(|n| edge(&format!("S{n}"), &format!("S{}", n + 1), true))
            .collect();
        assert!(validate_live_graph(&chain[..63]).is_ok());
        assert!(validate_live_graph(&chain).unwrap_err().contains("DEPTH"));
        let wide: Vec<_> = (0..2049)
            .map(|n| edge("historic", &format!("S{n}"), false))
            .collect();
        assert!(validate_live_graph(&wide).unwrap_err().contains("BUDGET"));
    }
}
