//! CR-117 FEAT-028 deterministic, bounded graph-analysis read models.
use super::*;
use serde::Serialize;
use std::collections::{BTreeMap, BTreeSet};

pub const ANALYSIS_NODE_MAX: usize = 1_000;
pub const ANALYSIS_EDGE_MAX: usize = 5_000;
pub const ANALYSIS_PAIR_MAX: usize = 20_000;
pub const ANALYSIS_NEIGHBORHOOD_MAX: usize = 100;
pub const COMMUNITY_ITERATION_MAX: usize = 10;

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct RelatednessItem {
    pub mention_id: String,
    pub label: String,
    pub kind: String,
    pub direct_link: bool,
    pub shared_source_count: usize,
    pub adamic_adar: f64,
    pub type_affinity: f64,
    pub score: f64,
    pub non_calibrated: bool,
}
#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct RelatednessResult {
    pub generation: i64,
    pub center_id: String,
    pub items: Vec<RelatednessItem>,
    pub candidate_pairs: usize,
    pub truncated: bool,
    pub budget_exhausted: bool,
    pub coverage: String,
}
#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Community {
    pub community_id: String,
    pub member_ids: Vec<String>,
    pub label: String,
}
#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct GraphCue {
    pub kind: String,
    pub node_ids: Vec<String>,
    pub community_id: Option<String>,
    pub rule: String,
}
#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct CommunityResult {
    pub generation: i64,
    pub algorithm: String,
    pub iterations: usize,
    pub communities: Vec<Community>,
    pub cues: Vec<GraphCue>,
    pub truncated: bool,
    pub budget_exhausted: bool,
    pub coverage: String,
}

fn analysis_input(
    graph: &EntityGraph,
) -> (
    BTreeMap<String, EntityNode>,
    BTreeMap<String, BTreeSet<String>>,
    BTreeMap<String, BTreeSet<String>>,
    BTreeSet<(String, String)>,
    bool,
) {
    let mut nodes: BTreeMap<_, _> = graph
        .nodes
        .iter()
        .map(|n| (n.id.clone(), n.clone()))
        .collect();
    let mut truncated = graph.truncated || nodes.len() > ANALYSIS_NODE_MAX;
    while nodes.len() > ANALYSIS_NODE_MAX {
        let last = nodes.keys().next_back().cloned().unwrap();
        nodes.remove(&last);
    }
    let selected: BTreeSet<_> = nodes.keys().cloned().collect();
    let mut adjacency: BTreeMap<String, BTreeSet<String>> = nodes
        .keys()
        .map(|id| (id.clone(), BTreeSet::new()))
        .collect();
    let mut sources: BTreeMap<String, BTreeSet<String>> = nodes
        .keys()
        .map(|id| (id.clone(), BTreeSet::new()))
        .collect();
    let mut direct = BTreeSet::new();
    let mut edges: Vec<_> = graph
        .edges
        .iter()
        .filter(|e| {
            e.origin != "similarity"
                && e.evidence
                    .iter()
                    .any(|v| v.status != "stale" && !v.source_hash.is_empty())
        })
        .collect();
    edges.sort_by(|a, b| a.id.cmp(&b.id));
    if edges.len() > ANALYSIS_EDGE_MAX {
        edges.truncate(ANALYSIS_EDGE_MAX);
        truncated = true;
    }
    for edge in edges {
        if !selected.contains(&edge.source)
            || !selected.contains(&edge.target)
            || edge.source == edge.target
        {
            continue;
        }
        let (a, b) = if edge.source < edge.target {
            (edge.source.clone(), edge.target.clone())
        } else {
            (edge.target.clone(), edge.source.clone())
        };
        direct.insert((a, b));
        adjacency
            .get_mut(&edge.source)
            .unwrap()
            .insert(edge.target.clone());
        adjacency
            .get_mut(&edge.target)
            .unwrap()
            .insert(edge.source.clone());
        for ev in edge
            .evidence
            .iter()
            .filter(|v| v.status != "stale" && !v.source_hash.is_empty())
        {
            sources
                .get_mut(&edge.source)
                .unwrap()
                .insert(ev.note_id.clone());
            sources
                .get_mut(&edge.target)
                .unwrap()
                .insert(ev.note_id.clone());
        }
    }
    (nodes, adjacency, sources, direct, truncated)
}
fn pair(a: &str, b: &str) -> (String, String) {
    if a < b {
        (a.to_string(), b.to_string())
    } else {
        (b.to_string(), a.to_string())
    }
}
fn insert_pair(
    pairs: &mut BTreeSet<(String, String)>,
    truncated: &mut bool,
    candidate: (String, String),
) {
    if pairs.contains(&candidate) {
        return;
    }
    if pairs.len() >= ANALYSIS_PAIR_MAX {
        *truncated = true;
    } else {
        pairs.insert(candidate);
    }
}
fn candidates_for(
    center: &str,
    nodes: &BTreeMap<String, EntityNode>,
    adj: &BTreeMap<String, BTreeSet<String>>,
    sources: &BTreeMap<String, BTreeSet<String>>,
    direct: &BTreeSet<(String, String)>,
) -> (BTreeSet<(String, String)>, bool) {
    let mut pairs = BTreeSet::new();
    let mut truncated = false;
    for p in direct {
        if p.0 == center || p.1 == center {
            insert_pair(&mut pairs, &mut truncated, p.clone());
        }
    }
    if let Some(src) = sources.get(center) {
        for other in nodes.keys().filter(|n| n.as_str() != center) {
            if sources.get(other).is_some_and(|o| !src.is_disjoint(o)) {
                insert_pair(&mut pairs, &mut truncated, pair(center, other));
            }
            if pairs.len() >= ANALYSIS_PAIR_MAX {
                truncated = true;
                break;
            }
        }
    }
    if let Some(neighbors) = adj.get(center) {
        for neighbor in neighbors {
            if let Some(second) = adj.get(neighbor) {
                for other in second {
                    if other != center {
                        insert_pair(&mut pairs, &mut truncated, pair(center, other));
                    }
                    if pairs.len() >= ANALYSIS_PAIR_MAX {
                        truncated = true;
                        break;
                    }
                }
            }
            if pairs.len() >= ANALYSIS_PAIR_MAX {
                truncated = true;
                break;
            }
        }
    }
    (pairs, truncated)
}
fn relatedness(
    graph: &EntityGraph,
    center: &str,
    limit: usize,
) -> Result<RelatednessResult, String> {
    if limit == 0 || limit > ANALYSIS_NEIGHBORHOOD_MAX {
        return Err("KB_ENTITY_ANALYSIS_LIMIT".into());
    }
    let (nodes, adj, sources, direct, mut truncated) = analysis_input(graph);
    if !nodes.contains_key(center) {
        return Err("KB_ENTITY_QUERY：查询实体不属于当前授权代际".into());
    }
    let (pairs, pair_truncated) = candidates_for(center, &nodes, &adj, &sources, &direct);
    truncated |= pair_truncated;
    let candidate_pairs = pairs.len();
    let center_sources = sources.get(center).cloned().unwrap_or_default();
    let center_neighbors = adj.get(center).cloned().unwrap_or_default();
    let empty_set = BTreeSet::new();
    let mut items = Vec::new();
    for (a, b) in pairs.iter().cloned() {
        let other = if a == center { b } else { a };
        let Some(node) = nodes.get(&other) else {
            continue;
        };
        let shared_sources = center_sources
            .intersection(sources.get(&other).unwrap_or(&empty_set))
            .count();
        let neighbors = adj.get(&other).unwrap_or(&empty_set);
        let common: Vec<_> = center_neighbors.intersection(neighbors).collect();
        let adamic_adar = common
            .iter()
            .map(|n| 1.0 / (adj.get(*n).map_or(2, |x| x.len()).max(2) as f64).ln())
            .sum::<f64>();
        let direct_link = direct.contains(&pair(center, &other));
        let type_affinity = if nodes.get(center).is_some_and(|n| n.kind == node.kind) {
            1.0
        } else {
            0.5
        };
        let score = (if direct_link { 1.0 } else { 0.0 })
            + shared_sources as f64
            + adamic_adar
            + type_affinity;
        items.push(RelatednessItem {
            mention_id: other,
            label: node.label.clone(),
            kind: node.kind.clone(),
            direct_link,
            shared_source_count: shared_sources,
            adamic_adar,
            type_affinity,
            score,
            non_calibrated: true,
        });
    }
    items.sort_by(|a, b| {
        b.score
            .total_cmp(&a.score)
            .then_with(|| a.mention_id.cmp(&b.mention_id))
    });
    if items.len() > limit {
        items.truncate(limit);
        truncated = true;
    }
    let budget_exhausted = graph.message.contains("来源复核达到");
    Ok(RelatednessResult{generation:graph.generation,center_id:center.into(),candidate_pairs,items,truncated,budget_exhausted,coverage:format!("direct/shared-source/Adamic-Adar/type解释性排序；score非概率。节点≤{ANALYSIS_NODE_MAX}、事实边≤{ANALYSIS_EDGE_MAX}、pair≤{ANALYSIS_PAIR_MAX}。{}",if truncated{"已截断，空结果不表示不存在关联。"}else{""})})
}
fn communities(graph: &EntityGraph) -> CommunityResult {
    let (nodes, adj, _, _, mut truncated) = analysis_input(graph);
    let mut labels: BTreeMap<String, String> =
        nodes.keys().map(|id| (id.clone(), id.clone())).collect();
    let mut iterations = 0;
    let mut converged = false;
    for round in 0..COMMUNITY_ITERATION_MAX {
        let mut next = labels.clone();
        let mut changed = false;
        for id in nodes.keys() {
            let mut votes = BTreeMap::<String, usize>::new();
            for n in adj.get(id).into_iter().flatten() {
                if let Some(label) = labels.get(n) {
                    *votes.entry(label.clone()).or_default() += 1;
                }
            }
            if let Some(max) = votes.values().max().copied() {
                let label = votes
                    .into_iter()
                    .filter(|(_, v)| *v == max)
                    .map(|(k, _)| k)
                    .min()
                    .unwrap();
                if next[id] != label {
                    next.insert(id.clone(), label);
                    changed = true;
                }
            }
        }
        labels = next;
        iterations = round + 1;
        if !changed {
            converged = true;
            break;
        }
    }
    if !converged {
        truncated = true;
    }
    let mut groups = BTreeMap::<String, Vec<String>>::new();
    for (id, label) in &labels {
        groups.entry(label.clone()).or_default().push(id.clone());
    }
    let mut communities = Vec::new();
    let mut community_of = BTreeMap::new();
    for members in groups.values_mut() {
        members.sort();
        let cid = members[0].clone();
        for id in members.iter() {
            community_of.insert(id.clone(), cid.clone());
        }
        communities.push(Community {
            community_id: cid.clone(),
            member_ids: members.clone(),
            label: members
                .iter()
                .filter_map(|id| nodes.get(id).map(|n| n.label.clone()))
                .next()
                .unwrap_or_default(),
        });
    }
    communities.sort_by(|a, b| a.community_id.cmp(&b.community_id));
    let mut cues = Vec::new();
    for id in nodes.keys() {
        let degree = adj.get(id).map_or(0, |n| n.len());
        if degree <= 1 {
            cues.push(GraphCue {
                kind: "isolated".into(),
                node_ids: vec![id.clone()],
                community_id: community_of.get(id).cloned(),
                rule: "degree <= 1; exploration cue only".into(),
            });
        }
        let mut neighbor_communities = BTreeSet::new();
        for n in adj.get(id).into_iter().flatten() {
            if let Some(c) = community_of.get(n) {
                neighbor_communities.insert(c.clone());
            }
        }
        if neighbor_communities.len() >= 3 {
            cues.push(GraphCue {
                kind: "bridge".into(),
                node_ids: vec![id.clone()],
                community_id: community_of.get(id).cloned(),
                rule: "neighbors span >= 3 LPA communities; exploration cue only".into(),
            });
        }
    }
    for c in &communities {
        if c.member_ids.len() >= 3 {
            let internal = c
                .member_ids
                .iter()
                .map(|id| {
                    adj.get(id)
                        .into_iter()
                        .flatten()
                        .filter(|n| c.member_ids.binary_search(n).is_ok())
                        .count()
                })
                .sum::<usize>() as f64
                / c.member_ids.len() as f64;
            if internal < 2.0 {
                cues.push(GraphCue {
                    kind: "sparse-community".into(),
                    node_ids: c.member_ids.clone(),
                    community_id: Some(c.community_id.clone()),
                    rule: "community size >= 3 and mean internal degree < 2; exploration cue only"
                        .into(),
                });
            }
        }
    }
    let budget_exhausted = graph.message.contains("来源复核达到");
    CommunityResult{generation:graph.generation,algorithm:"deterministic synchronous Label Propagation (LPA)".into(),iterations,communities,cues,truncated,budget_exhausted,coverage:format!("节点≤{ANALYSIS_NODE_MAX}、事实边≤{ANALYSIS_EDGE_MAX}、迭代≤{COMMUNITY_ITERATION_MAX}；similarity/过期/无有效来源不参与。{}",if truncated{"输入达到上限并截断。"}else{""})}
}
pub const ANALYSIS_JSON_MAX: usize = 32 * 1024;
fn validate_analysis_request(
    project: &str,
    center: Option<&str>,
    limit: usize,
) -> Result<(), String> {
    if project.trim().is_empty() {
        return Err("KB_ACCESS_DENIED：缺少项目上下文".into());
    }
    if limit == 0 || limit > ANALYSIS_NEIGHBORHOOD_MAX {
        return Err("KB_ENTITY_ANALYSIS_LIMIT".into());
    }
    if center.is_some_and(|id| id.is_empty() || id.len() > 160) {
        return Err("KB_ENTITY_ANALYSIS_CENTER".into());
    }
    Ok(())
}
fn json_size<T: Serialize>(result: &T) -> Result<usize, String> {
    serde_json::to_vec(result)
        .map(|v| v.len())
        .map_err(|_| "KB_ENTITY_ANALYSIS_SERIALIZE".into())
}
fn fit_relatedness(result: &mut RelatednessResult) -> Result<(), String> {
    if json_size(result)? <= ANALYSIS_JSON_MAX {
        return Ok(());
    }
    result.truncated = true;
    result
        .coverage
        .push_str(" 响应达到32KiB预算，排序条目已缩减。");
    while json_size(result)? > ANALYSIS_JSON_MAX && !result.items.is_empty() {
        result.items.pop();
    }
    if json_size(result)? > ANALYSIS_JSON_MAX {
        return Err("KB_ENTITY_ANALYSIS_BUDGET：最小响应超过32KiB".into());
    }
    Ok(())
}
fn fit_communities(result: &mut CommunityResult, limit: usize) -> Result<(), String> {
    if result.communities.len() > limit {
        result.communities.truncate(limit);
        result.truncated = true;
    }
    if result.cues.len() > limit {
        result.cues.truncate(limit);
        result.truncated = true;
    }
    if result.truncated {
        result.coverage.push_str(" 社区或探索线索仅显示有界子集。");
    }
    if json_size(result)? > ANALYSIS_JSON_MAX {
        result.truncated = true;
        result
            .coverage
            .push_str(" 响应达到32KiB预算，完整条目已缩减，实体身份未裁剪。");
        while json_size(result)? > ANALYSIS_JSON_MAX && !result.cues.is_empty() {
            result.cues.pop();
        }
        while json_size(result)? > ANALYSIS_JSON_MAX && !result.communities.is_empty() {
            result.communities.pop();
        }
    }
    if json_size(result)? > ANALYSIS_JSON_MAX {
        return Err("KB_ENTITY_ANALYSIS_BUDGET：最小响应超过32KiB".into());
    }
    Ok(())
}
// No read transaction is held across file I/O or graph analysis. Recheck the
// exact publication, grant revision, configuration and every supporting source
// after computation, so the analysis cannot outlive its evidence unnoticed.
fn with_verified_analysis<T>(
    conn: &Connection,
    project: &str,
    library: &str,
    after_analysis: impl FnOnce(),
    analyze: impl FnOnce(&EntityGraph) -> Result<T, String>,
) -> Result<T, String> {
    ensure_access(conn, library, Some(project))?;
    let grant = crate::commands::chat_binding::grant_revision_snapshot(conn, Some(project))?;
    let config = config_hash(&read_config_existing(conn, library)?);
    let stamp = analysis_stamp(conn, library)?;
    let mut bytes = GRAPH_SOURCE_BYTES;
    let mut files = 0usize;
    let graph = graph_read_full_budget(conn, library, Some(project), None, &mut bytes, &mut files)?;
    if graph.status == "stale" && !graph.message.contains("来源复核达到") {
        return Err(
            "KB_ENTITY_SOURCE_STALE：来源已变化，系统正在自动重建；旧证据不再作为当前事实".into(),
        );
    }
    let result = analyze(&graph)?;
    after_analysis();
    check_analysis_stamp(conn, project, library, grant, &config, &stamp)?;
    if !graph.edges.is_empty() {
        let mut root = super::super::enabled_root(conn, library)?;
        let mut checked = BTreeSet::new();
        for ev in graph
            .edges
            .iter()
            .filter(|e| e.origin != "similarity")
            .flat_map(|e| &e.evidence)
        {
            if ev.status == "stale" {
                continue;
            }
            if checked.insert((ev.relative_uri.clone(), ev.source_hash.clone())) {
                if files >= GRAPH_SOURCE_FILES {
                    return Err("KB_ENTITY_ANALYSIS_BUDGET：最终来源复核达到文件预算".into());
                }
                files += 1;
                match source_current(&mut root, &ev.relative_uri, &ev.source_hash, &mut bytes) {
                    Ok(true) => {}
                    Ok(false) => {
                        return Err("KB_ENTITY_SOURCE_STALE：分析期间证据来源已变化".into())
                    }
                    Err(()) => {
                        return Err("KB_ENTITY_ANALYSIS_BUDGET：最终来源复核达到64MiB预算".into())
                    }
                }
            }
        }
        root.verify()
            .map_err(|_| "KB_ENTITY_SOURCE_STALE：知识库来源根已变化")?;
    }
    check_analysis_stamp(conn, project, library, grant, &config, &stamp)?;
    Ok(result)
}
fn analysis_stamp(
    conn: &Connection,
    library: &str,
) -> Result<Option<(i64, i64, String, String)>, String> {
    conn.query_row("SELECT a.generation,a.epoch,g.configHash,g.graphJson FROM kb_entity_active a JOIN kb_entity_generation g ON g.libraryId=a.libraryId AND g.generation=a.generation AND g.epoch=a.epoch WHERE a.libraryId=?1",[library],|r|Ok((r.get(0)?,r.get(1)?,r.get(2)?,r.get::<_,String>(3)?))).optional().map(|row|row.map(|(generation,epoch,config,raw)|(generation,epoch,config,digest(&raw)))).map_err(|e|e.to_string())
}
fn check_analysis_stamp(
    conn: &Connection,
    project: &str,
    library: &str,
    grant: i64,
    config: &str,
    stamp: &Option<(i64, i64, String, String)>,
) -> Result<(), String> {
    ensure_access(conn, library, Some(project))?;
    if crate::commands::chat_binding::grant_revision_snapshot(conn, Some(project))? != grant {
        return Err("KB_ACCESS_DENIED：分析期间项目授权版本已变化".into());
    }
    if config_hash(&read_config_existing(conn, library)?) != config
        || &analysis_stamp(conn, library)? != stamp
    {
        return Err("KB_ENTITY_GENERATION_CHANGED：分析期间实体图代际或配置已变化".into());
    }
    Ok(())
}
pub(super) fn relatedness_conn(
    conn: &Connection,
    project: &str,
    library: &str,
    center: &str,
    limit: usize,
) -> Result<RelatednessResult, String> {
    relatedness_conn_with(conn, project, library, center, limit, || {})
}
fn relatedness_conn_with(
    conn: &Connection,
    project: &str,
    library: &str,
    center: &str,
    limit: usize,
    after: impl FnOnce(),
) -> Result<RelatednessResult, String> {
    validate_analysis_request(project, Some(center), limit)?;
    with_verified_analysis(conn, project, library, after, |graph| {
        let mut result = if graph.generation == 0 {
            RelatednessResult {
                generation: 0,
                center_id: center.into(),
                items: vec![],
                candidate_pairs: 0,
                truncated: false,
                budget_exhausted: false,
                coverage: graph.message.clone(),
            }
        } else {
            relatedness(graph, center, limit)?
        };
        fit_relatedness(&mut result)?;
        Ok(result)
    })
}
pub(super) fn communities_conn(
    conn: &Connection,
    project: &str,
    library: &str,
    limit: usize,
) -> Result<CommunityResult, String> {
    communities_conn_with(conn, project, library, limit, || {})
}
fn communities_conn_with(
    conn: &Connection,
    project: &str,
    library: &str,
    limit: usize,
    after: impl FnOnce(),
) -> Result<CommunityResult, String> {
    validate_analysis_request(project, None, limit)?;
    with_verified_analysis(conn, project, library, after, |graph| {
        let mut result = communities(graph);
        fit_communities(&mut result, limit)?;
        Ok(result)
    })
}
pub fn knowledge_graph_relatedness(
    project: &str,
    library: &str,
    center: &str,
    limit: usize,
) -> Result<RelatednessResult, String> {
    validate_analysis_request(project, Some(center), limit)?;
    let _admission = GRAPH_READ
        .try_lock()
        .map_err(|_| "KB_ENTITY_BUSY：图谱正在读取，请重试")?;
    let conn = db::knowledge_connection()?;
    relatedness_conn(&conn, project, library, center, limit)
}
pub fn knowledge_graph_communities(
    project: &str,
    library: &str,
) -> Result<CommunityResult, String> {
    validate_analysis_request(project, None, ANALYSIS_NEIGHBORHOOD_MAX)?;
    let _admission = GRAPH_READ
        .try_lock()
        .map_err(|_| "KB_ENTITY_BUSY：图谱正在读取，请重试")?;
    let conn = db::knowledge_connection()?;
    communities_conn(&conn, project, library, ANALYSIS_NEIGHBORHOOD_MAX)
}
#[cfg(test)]
mod tests {
    use super::*;
    fn fixture() -> EntityGraph {
        let nodes = (0..6)
            .map(|i| EntityNode {
                id: format!("n{i}"),
                label: format!("N{i}"),
                kind: if i % 2 == 0 {
                    "person".into()
                } else {
                    "place".into()
                },
                qualifier: "fixture".into(),
                note_id: format!("note{i}"),
            })
            .collect();
        let edges = [
            ("n0", "n1", "e1"),
            ("n1", "n2", "e2"),
            ("n0", "n2", "e3"),
            ("n2", "n3", "e4"),
            ("n4", "n5", "e5"),
        ]
        .into_iter()
        .map(|(a, b, id)| EntityEdge {
            id: id.into(),
            source: a.into(),
            target: b.into(),
            predicate: "related".into(),
            origin: "model".into(),
            directed: true,
            score: None,
            evidence: vec![Evidence {
                kind: "quote".into(),
                note_id: "shared".into(),
                relative_uri: "fixture.md".into(),
                title: "fixture".into(),
                heading: String::new(),
                chunk_id: id.into(),
                quote: "fixture".into(),
                source_hash: "sha256:fixture".into(),
                source_revision: "r1".into(),
                model_id: "fixture".into(),
                provider_id: "fixture".into(),
                rule_version: "test".into(),
                status: "current".into(),
                quote_start_byte: 0,
                quote_end_byte: 7,
            }],
        })
        .collect();
        EntityGraph {
            nodes,
            edges,
            source_revision: "r1".into(),
            generation: 1,
            status: "ready".into(),
            message: String::new(),
            truncated: false,
            similarity: SimilarityCoverage::default(),
        }
    }
    #[test]
    fn relatedness_exposes_each_nonprobabilistic_contribution() {
        let r = relatedness(&fixture(), "n0", 20).unwrap();
        let n2 = r.items.iter().find(|x| x.mention_id == "n2").unwrap();
        assert!(n2.direct_link);
        assert_eq!(n2.shared_source_count, 1);
        assert!(n2.adamic_adar > 0.0);
        assert_eq!(n2.type_affinity, 1.0);
        assert!(n2.non_calibrated);
    }
    #[test]
    fn lpa_is_deterministic_and_excludes_similarity_edges() {
        let mut g = fixture();
        let a = serde_json::to_string(&communities(&g)).unwrap();
        let b = serde_json::to_string(&communities(&g)).unwrap();
        assert_eq!(a, b);
        g.edges.push(EntityEdge {
            id: "similarity".into(),
            source: "n0".into(),
            target: "n5".into(),
            predicate: "similar".into(),
            origin: "similarity".into(),
            directed: false,
            score: Some(0.99),
            evidence: vec![],
        });
        assert_eq!(serde_json::to_string(&communities(&g)).unwrap(), a);
    }
    #[test]
    fn community_node_budget_and_iteration_limit_are_explicit() {
        let mut g = fixture();
        for i in 6..1010 {
            g.nodes.push(EntityNode {
                id: format!("z{i:04}"),
                label: "fixture".into(),
                kind: "fixture".into(),
                qualifier: String::new(),
                note_id: "fixture".into(),
            });
        }
        let r = communities(&g);
        assert!(r.truncated);
        assert!(r.iterations <= COMMUNITY_ITERATION_MAX);
        assert!(
            r.communities
                .iter()
                .map(|c| c.member_ids.len())
                .sum::<usize>()
                <= ANALYSIS_NODE_MAX
        );
        assert!(r.algorithm.contains("LPA"));
    }
    #[test]
    fn input_order_does_not_change_communities() {
        let g = fixture();
        let before = serde_json::to_string(&communities(&g)).unwrap();
        let mut reversed = g.clone();
        reversed.nodes.reverse();
        reversed.edges.reverse();
        assert_eq!(
            before,
            serde_json::to_string(&communities(&reversed)).unwrap()
        );
    }
    #[test]
    fn bounded_relatedness_rejects_zero_and_above_limit() {
        let g = fixture();
        assert!(relatedness(&g, "n0", 0).is_err());
        assert!(relatedness(&g, "n0", 101).is_err());
        let r = relatedness(&g, "n0", 1).unwrap();
        assert!(r.truncated);
        assert_eq!(r.items.len(), 1);
    }
    #[test]
    fn relatedness_does_not_create_type_only_pairs() {
        let mut g = fixture();
        g.edges.clear();
        let r = relatedness(&g, "n0", 10).unwrap();
        assert!(r.items.is_empty());
    }
}
