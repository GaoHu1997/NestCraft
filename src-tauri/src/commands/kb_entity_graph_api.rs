//! CR-117 FEAT-028: synchronous, bounded projection of the verified entity graph
//! for project AI callers. The host must supply trusted project identity.
use super::*;
use std::collections::BTreeSet;

pub const AI_GRAPH_NODE_MAX: usize = 50;
pub const AI_GRAPH_EDGE_MAX: usize = 100;
pub const AI_GRAPH_EVIDENCE_MAX: usize = 2;
pub const AI_GRAPH_QUOTE_MAX: usize = 400;
pub const AI_GRAPH_JSON_MAX: usize = 16 * 1024;

#[derive(Debug, Clone, Deserialize)]
#[serde(rename_all = "camelCase", default, deny_unknown_fields)]
pub struct EntityQueryAi {
    pub kind: String,
    pub center: Option<String>,
    pub direction: String,
    pub depth: usize,
    pub predicate: Option<String>,
    pub search: Option<String>,
    pub start: Option<String>,
    pub end: Option<String>,
    pub node_limit: usize,
    pub edge_limit: usize,
    pub expected_generation: Option<i64>,
    pub expected_revision: Option<String>,
    pub include_similarity: bool,
    pub origin: Option<String>,
}
impl Default for EntityQueryAi {
    fn default() -> Self {
        Self {
            kind: "overview".into(),
            center: None,
            direction: "both".into(),
            depth: 1,
            predicate: None,
            search: None,
            start: None,
            end: None,
            node_limit: AI_GRAPH_NODE_MAX,
            edge_limit: AI_GRAPH_EDGE_MAX,
            expected_generation: None,
            expected_revision: None,
            include_similarity: false,
            origin: None,
        }
    }
}
impl EntityQueryAi {
    fn validate(&self) -> Result<(), String> {
        if !["overview", "search", "neighborhood", "path"].contains(&self.kind.as_str())
            || !["in", "out", "both"].contains(&self.direction.as_str())
            || self.node_limit == 0
            || self.node_limit > AI_GRAPH_NODE_MAX
            || self.edge_limit == 0
            || self.edge_limit > AI_GRAPH_EDGE_MAX
            || self.depth == 0
            || self.depth > 5
            || [&self.center, &self.start, &self.end]
                .iter()
                .any(|v| v.as_ref().is_some_and(|s| s.len() > 160))
            || self
                .search
                .as_ref()
                .is_some_and(|v| v.chars().count() > 200)
            || self
                .predicate
                .as_ref()
                .is_some_and(|v| v.chars().count() > 120)
        {
            return Err("KB_ENTITY_AI_QUERY：查询参数超过允许范围".into());
        }
        Ok(())
    }
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct EntityEvidenceAi {
    pub kind: String,
    pub note_id: String,
    pub relative_uri: String,
    pub heading: String,
    pub chunk_id: String,
    pub quote: String,
    pub source_hash: String,
    pub source_revision: String,
    pub status: String,
    pub quote_start_byte: usize,
    pub quote_end_byte: usize,
    pub quote_truncated: bool,
    pub original_range: QuoteRangeAi,
}
#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct QuoteRangeAi {
    pub start_byte: usize,
    pub end_byte: usize,
}
#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct EntityNodeAi {
    pub id: String,
    pub label: String,
    pub kind: String,
    pub qualifier: String,
    pub mention_id: String,
    pub canonical_id: Option<String>,
}
#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct EntityEdgeAi {
    pub id: String,
    pub source: String,
    pub target: String,
    pub predicate: String,
    pub origin: String,
    pub directed: bool,
    pub score: Option<f32>,
    pub evidence: Vec<EntityEvidenceAi>,
}
#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct EntityGraphAiResult {
    pub status: String,
    pub generation: i64,
    pub source_revision: String,
    pub nodes: Vec<EntityNodeAi>,
    pub edges: Vec<EntityEdgeAi>,
    pub total_nodes: usize,
    pub total_edges: usize,
    pub matched_nodes: usize,
    pub matched_edges: usize,
    pub scope: String,
    pub direction: String,
    pub depth: usize,
    pub path_nodes: Vec<String>,
    pub path_edges: Vec<String>,
    pub found: bool,
    pub truncated: bool,
    pub budget_exhausted: bool,
    pub coverage: String,
}

fn clip_chars(value: &str, limit: usize) -> String {
    let mut chars = value.chars();
    let clipped: String = chars.by_ref().take(limit).collect();
    if chars.next().is_some() {
        let mut prefix: String = value.chars().take(limit.saturating_sub(1)).collect();
        prefix.push('…');
        prefix
    } else {
        clipped
    }
}
fn project_result(result: EntityQueryResult) -> EntityGraphAiResult {
    let graph = result.graph;
    let nodes = graph
        .nodes
        .into_iter()
        .map(|n| EntityNodeAi {
            mention_id: n.id.clone(),
            id: n.id,
            label: clip_chars(&n.label, 200),
            kind: clip_chars(&n.kind, 60),
            qualifier: clip_chars(&n.qualifier, 200),
            canonical_id: None,
        })
        .collect();
    let edges = graph
        .edges
        .into_iter()
        .map(|e| EntityEdgeAi {
            id: e.id,
            source: e.source,
            target: e.target,
            predicate: clip_chars(&e.predicate, 120),
            origin: e.origin,
            directed: e.directed,
            score: e.score,
            evidence: e
                .evidence
                .into_iter()
                .take(AI_GRAPH_EVIDENCE_MAX)
                .map(|v| EntityEvidenceAi {
                    kind: clip_chars(&v.kind, 24),
                    note_id: v.note_id,
                    relative_uri: v.relative_uri,
                    heading: clip_chars(&v.heading, 100),
                    chunk_id: v.chunk_id,
                    quote: v.quote.chars().take(AI_GRAPH_QUOTE_MAX).collect(),
                    source_hash: v.source_hash,
                    source_revision: v.source_revision,
                    status: clip_chars(&v.status, 24),
                    quote_start_byte: v.quote_start_byte,
                    quote_end_byte: v.quote_start_byte.saturating_add(
                        v.quote
                            .chars()
                            .take(AI_GRAPH_QUOTE_MAX)
                            .map(char::len_utf8)
                            .sum::<usize>(),
                    ),
                    quote_truncated: v.quote.chars().count() > AI_GRAPH_QUOTE_MAX,
                    original_range: QuoteRangeAi {
                        start_byte: v.quote_start_byte,
                        end_byte: v.quote_end_byte,
                    },
                })
                .collect(),
        })
        .collect();
    EntityGraphAiResult {
        status: graph.status,
        generation: graph.generation,
        source_revision: graph.source_revision,
        nodes,
        edges,
        total_nodes: result.total_nodes,
        total_edges: result.total_edges,
        matched_nodes: result.matched_nodes,
        matched_edges: result.matched_edges,
        scope: result.scope,
        direction: result.direction,
        depth: result.depth,
        path_nodes: result.path_nodes,
        path_edges: result.path_edges,
        found: result.found,
        truncated: graph.truncated,
        budget_exhausted: result.budget_exhausted,
        coverage: result.coverage,
    }
}
fn encoded_size(value: &EntityGraphAiResult) -> Result<usize, String> {
    serde_json::to_vec(value)
        .map(|v| v.len())
        .map_err(|_| "KB_ENTITY_AI_SERIALIZE".into())
}
fn fit_json_budget(value: &mut EntityGraphAiResult, path_query: bool) -> Result<(), String> {
    if encoded_size(value)? <= AI_GRAPH_JSON_MAX {
        return Ok(());
    }
    value.truncated = true;
    value
        .coverage
        .push_str(" 响应达到16KiB预算，证据文本或显示条目已缩减。");

    // First shorten optional evidence text but preserve each citation and its hash.
    for evidence in value
        .edges
        .iter_mut()
        .flat_map(|edge| edge.evidence.iter_mut())
    {
        if evidence.quote.chars().count() > 96 {
            evidence.quote_truncated = true;
        }
        evidence.quote = evidence.quote.chars().take(96).collect();
        evidence.quote_end_byte = evidence
            .quote_start_byte
            .saturating_add(evidence.quote.len());
        evidence.heading = clip_chars(&evidence.heading, 48);
    }
    if encoded_size(value)? <= AI_GRAPH_JSON_MAX {
        return Ok(());
    }

    // The secondary source remains available through a later, smaller request.
    for edge in &mut value.edges {
        edge.evidence.truncate(1);
    }
    if encoded_size(value)? <= AI_GRAPH_JSON_MAX {
        return Ok(());
    }

    // Preserve a path as an all-or-error result: a partial path could be misread as evidence.
    if path_query {
        return Err("KB_ENTITY_AI_BUDGET：完整路径证据超过16KiB，请缩小查询".into());
    }
    while encoded_size(value)? > AI_GRAPH_JSON_MAX && !value.edges.is_empty() {
        value.edges.pop();
        let used: BTreeSet<_> = value
            .edges
            .iter()
            .flat_map(|e| [e.source.clone(), e.target.clone()])
            .collect();
        value.nodes.retain(|n| used.contains(&n.id));
    }
    if encoded_size(value)? > AI_GRAPH_JSON_MAX {
        value.nodes.truncate(1);
        value.edges.clear();
        if encoded_size(value)? > AI_GRAPH_JSON_MAX {
            return Err("KB_ENTITY_AI_BUDGET：最小响应仍超过16KiB".into());
        }
    }
    Ok(())
}

/// Synchronous core for AI and other trusted host adapters. `project_id` is supplied
/// by the host/session binding, never by an LLM-selected library grant.
pub(crate) fn query_graph_conn(
    conn: &Connection,
    project_id: &str,
    library_id: &str,
    request: &EntityQueryAi,
) -> Result<EntityGraphAiResult, String> {
    query_graph_conn_with(conn, project_id, library_id, request, || {})
}
fn query_graph_conn_with(
    conn: &Connection,
    project_id: &str,
    library_id: &str,
    request: &EntityQueryAi,
    after_fit: impl FnOnce(),
) -> Result<EntityGraphAiResult, String> {
    request.validate()?;
    if project_id.trim().is_empty() {
        return Err("KB_ACCESS_DENIED：缺少项目上下文".into());
    }
    ensure_access(conn, library_id, Some(project_id))?;
    let grant_revision =
        crate::commands::chat_binding::grant_revision_snapshot(conn, Some(project_id))?;
    let initial_config_hash = config_hash(&read_config_existing(conn, library_id)?);
    let mut source_remaining = GRAPH_SOURCE_BYTES;
    let mut source_files = 0usize;
    let graph = graph_read_full_budget(
        conn,
        library_id,
        Some(project_id),
        None,
        &mut source_remaining,
        &mut source_files,
    )?;
    if graph.generation == 0 && matches!(graph.status.as_str(), "not-built" | "unconfigured") {
        let empty = EntityGraphAiResult {
            status: graph.status,
            generation: 0,
            source_revision: String::new(),
            nodes: vec![],
            edges: vec![],
            total_nodes: 0,
            total_edges: 0,
            matched_nodes: 0,
            matched_edges: 0,
            scope: request.kind.clone(),
            direction: request.direction.clone(),
            depth: request.depth,
            path_nodes: vec![],
            path_edges: vec![],
            found: false,
            truncated: false,
            budget_exhausted: false,
            coverage: graph.message,
        };
        let mut empty = empty;
        fit_json_budget(&mut empty, false)?;
        if request.expected_generation.is_some_and(|g| g != 0)
            || request
                .expected_revision
                .as_ref()
                .is_some_and(|r| !r.is_empty())
        {
            return Err("KB_ENTITY_GENERATION_CHANGED：知识库尚未建立请求代际".into());
        }
        after_fit();
        // Final grant and empty-publication checks are still performed below.
        return finalize_empty_result(
            conn,
            project_id,
            library_id,
            grant_revision,
            initial_config_hash,
            empty,
        );
    }
    let query = EntityQuery {
        kind: request.kind.clone(),
        center: request.center.clone(),
        direction: request.direction.clone(),
        depth: request.depth,
        predicate: request.predicate.clone(),
        search: request.search.clone(),
        start: request.start.clone(),
        end: request.end.clone(),
        node_limit: request.node_limit,
        edge_limit: request.edge_limit,
        expected_generation: request.expected_generation,
        expected_revision: request.expected_revision.clone(),
        include_similarity: request.include_similarity,
        origin: request.origin.clone(),
    };
    let source_incomplete = graph.message.contains("来源复核达到");
    let source_stale = graph.status == "stale";
    if source_stale && !source_incomplete {
        return Err(
            "KB_ENTITY_SOURCE_STALE：来源已变化，系统正在自动重建；旧证据不再作为当前事实".into(),
        );
    }
    let result = query_graph(graph, &query).map_err(|e| {
        if source_incomplete {
            "KB_ENTITY_AI_BUDGET：来源复核不完整，无法断言没有结果".into()
        } else if source_stale {
            "KB_ENTITY_SOURCE_STALE：来源已变化，系统正在自动重建；旧证据不再作为当前事实".into()
        } else {
            e
        }
    })?;
    if request.kind == "path"
        && result.found
        && (result.path_nodes.len() > request.node_limit
            || result.path_edges.len() > request.edge_limit)
    {
        return Err("KB_ENTITY_AI_BUDGET：完整路径超过显示预算，请缩小查询".into());
    }
    let mut projected = project_result(result);
    let mention_ids: Vec<_> = projected
        .nodes
        .iter()
        .map(|n| n.mention_id.clone())
        .collect();
    let accepted = canonical::accepted_map_conn(conn, library_id, &mention_ids)?;
    for node in &mut projected.nodes {
        node.canonical_id = accepted.get(&node.mention_id).cloned();
    }
    fit_json_budget(&mut projected, request.kind == "path")?;
    after_fit();
    // Authorization, grant revision, publication, configuration and returned source
    // proofs are rechecked after response fitting.
    ensure_access(conn, library_id, Some(project_id))?;
    if crate::commands::chat_binding::grant_revision_snapshot(conn, Some(project_id))?
        != grant_revision
    {
        return Err("KB_ACCESS_DENIED：查询期间项目授权版本已变化".into());
    }
    let active: Option<(i64,String)> = conn.query_row(
        "SELECT g.generation,g.configHash FROM kb_entity_generation g JOIN kb_entity_active a ON a.libraryId=g.libraryId AND a.generation=g.generation AND a.epoch=g.epoch WHERE g.libraryId=?1",
        [library_id], |r| Ok((r.get(0)?,r.get(1)?)),
    ).optional().map_err(|e| e.to_string())?;
    let current_config = read_config_existing(conn, library_id)?;
    if active.as_ref().map(|(generation, hash)| {
        *generation == projected.generation && hash == &config_hash(&current_config)
    }) != Some(true)
        || config_hash(&current_config) != initial_config_hash
    {
        return Err("KB_ENTITY_GENERATION_CHANGED：查询期间实体图代际或配置已变化，请重试".into());
    }

    {
        let mut root = super::super::enabled_root(conn, library_id)?;
        {
            let mut checked = BTreeSet::new();
            for evidence in projected.edges.iter().flat_map(|edge| edge.evidence.iter()) {
                let key = (evidence.relative_uri.clone(), evidence.source_hash.clone());
                if checked.insert(key) {
                    if source_files >= GRAPH_SOURCE_FILES {
                        return Err(
                            "KB_ENTITY_AI_BUDGET：最终来源复核达到4096文件预算，结果未返回".into(),
                        );
                    }
                    source_files += 1;
                    match super::source_current(
                        &mut root,
                        &evidence.relative_uri,
                        &evidence.source_hash,
                        &mut source_remaining,
                    ) {
                        Ok(true) => {}
                        Ok(false) => {
                            return Err(
                                "KB_ENTITY_SOURCE_STALE：查询期间证据来源已变化，请重试".into()
                            )
                        }
                        Err(()) => {
                            return Err(
                                "KB_ENTITY_AI_BUDGET：最终来源复核达到64MiB预算，结果未返回".into(),
                            )
                        }
                    }
                }
            }
        }
        root.verify()
            .map_err(|_| "KB_ENTITY_SOURCE_STALE：知识库来源根已变化，请重试")?;
    }
    if encoded_size(&projected)? > AI_GRAPH_JSON_MAX {
        return Err("KB_ENTITY_AI_BUDGET：响应超过16KiB".into());
    }
    ensure_access(conn, library_id, Some(project_id))?;
    if crate::commands::chat_binding::grant_revision_snapshot(conn, Some(project_id))?
        != grant_revision
    {
        return Err("KB_ACCESS_DENIED：项目授权版本已变化".into());
    }
    let end_active:Option<(i64,String)>=conn.query_row("SELECT a.generation,g.configHash FROM kb_entity_active a JOIN kb_entity_generation g ON g.libraryId=a.libraryId AND g.generation=a.generation AND g.epoch=a.epoch WHERE a.libraryId=?1",[library_id],|r|Ok((r.get(0)?,r.get(1)?))).optional().map_err(|e|e.to_string())?;
    if end_active != active
        || config_hash(&read_config_existing(conn, library_id)?) != config_hash(&current_config)
    {
        return Err("KB_ENTITY_GENERATION_CHANGED：最终来源复核期间代际或配置已变化".into());
    }
    Ok(projected)
}

fn finalize_empty_result(
    conn: &Connection,
    project: &str,
    library: &str,
    grant: i64,
    config_hash_expected: String,
    result: EntityGraphAiResult,
) -> Result<EntityGraphAiResult, String> {
    ensure_access(conn, library, Some(project))?;
    if crate::commands::chat_binding::grant_revision_snapshot(conn, Some(project))? != grant {
        return Err("KB_ACCESS_DENIED：项目授权版本已变化".into());
    }
    if config_hash(&read_config_existing(conn, library)?) != config_hash_expected {
        return Err("KB_ENTITY_GENERATION_CHANGED：查询期间配置已变化".into());
    }
    let active: Option<i64> = conn
        .query_row(
            "SELECT generation FROM kb_entity_active WHERE libraryId=?1",
            [library],
            |r| r.get(0),
        )
        .optional()
        .map_err(|e| e.to_string())?;
    if active.is_some() {
        return Err("KB_ENTITY_GENERATION_CHANGED：查询期间实体图已发布".into());
    }
    Ok(result)
}
/// Synchronous bounded host adapter for workbench MCP/platform integration.
/// The host must provide the authenticated session's project ID.
pub fn knowledge_graph_ai_query(
    project_id: &str,
    library_id: &str,
    query: &EntityQueryAi,
) -> Result<EntityGraphAiResult, String> {
    let _admission = GRAPH_READ
        .try_lock()
        .map_err(|_| "KB_ENTITY_BUSY：图谱正在读取，请重试")?;
    let conn = db::knowledge_connection()?;
    query_graph_conn(&conn, project_id, library_id, query)
}

#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn ai_request_rejects_unbounded_or_unknown_fields() {
        assert!(EntityQueryAi {
            node_limit: 51,
            ..Default::default()
        }
        .validate()
        .is_err());
        assert!(EntityQueryAi {
            edge_limit: 101,
            ..Default::default()
        }
        .validate()
        .is_err());
        assert!(EntityQueryAi {
            depth: 6,
            ..Default::default()
        }
        .validate()
        .is_err());
    }
    #[test]
    fn output_respects_byte_budget_and_marks_truncation() {
        let mut result = EntityGraphAiResult {
            status: "ready".into(),
            generation: 1,
            source_revision: "r1".into(),
            nodes: (0..50)
                .map(|i| EntityNodeAi {
                    id: format!("n{i}"),
                    mention_id: format!("n{i}"),
                    label: format!("entity-{i}"),
                    kind: "kind".into(),
                    qualifier: String::new(),
                    canonical_id: None,
                })
                .collect(),
            edges: (0..100)
                .map(|i| EntityEdgeAi {
                    id: format!("e{i}"),
                    source: format!("n{}", i % 50),
                    target: format!("n{}", (i + 1) % 50),
                    predicate: "related".into(),
                    origin: "model".into(),
                    directed: true,
                    score: None,
                    evidence: vec![
                        EntityEvidenceAi {
                            kind: "quote".into(),
                            note_id: format!("note-{i}"),
                            relative_uri: format!("nested/path/{i}.md"),
                            heading: "section".into(),
                            chunk_id: format!("chunk-{i}"),
                            quote: "证据内容。".repeat(200),
                            source_hash: "sha256:0123456789abcdef".repeat(4),
                            source_revision: "r1".into(),
                            status: "pending-review".into(),
                            quote_start_byte: 0,
                            quote_end_byte: 1000,
                            quote_truncated: false,
                            original_range: QuoteRangeAi {
                                start_byte: 0,
                                end_byte: 1000
                            }
                        };
                        2
                    ],
                })
                .collect(),
            total_nodes: 50,
            total_edges: 100,
            matched_nodes: 50,
            matched_edges: 100,
            scope: "overview".into(),
            direction: "both".into(),
            depth: 1,
            path_nodes: vec![],
            path_edges: vec![],
            found: false,
            truncated: false,
            budget_exhausted: false,
            coverage: "完整授权图".into(),
        };
        fit_json_budget(&mut result, false).unwrap();
        assert!(encoded_size(&result).unwrap() <= AI_GRAPH_JSON_MAX);
        assert!(result.truncated);
    }
}

#[cfg(test)]
#[path = "kb_entity_graph_api_tests.rs"]
mod integration_tests;
