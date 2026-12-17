//! CR-117 FEAT-028 canonical entity resolution.
//! Mentions remain immutable IDs in the published graph. This module persists only
//! owner-approved resolution mappings and reversible operation receipts.
use super::*;
use rusqlite::{params, Connection, OptionalExtension};
use serde::{Deserialize, Serialize};
use std::collections::{BTreeMap, BTreeSet};

const MAX_MENTIONS_PER_ACTION: usize = 128;
const MAX_STRICT_CANDIDATES: usize = 100;

fn err(e: impl std::fmt::Display) -> String {
    e.to_string()
}
fn canon_hash(text: &str) -> String {
    format!("sha256:{:x}", Sha256::digest(text.as_bytes()))
}
fn short_id(prefix: &str, text: &str) -> String {
    format!("{prefix}{}", &canon_hash(text)[7..31])
}

/// Host-only owner authority. The owner/display field on a library is not an
/// authentication source. Implementations must derive this actor from the trusted
/// desktop owner capability, never from a model or request actor string.
pub trait OwnerAuthority {
    fn authorize_owner(&self, library_id: &str) -> Result<String, String>;
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct CanonicalSourceRef {
    pub note_id: String,
    pub relative_uri: String,
    pub source_hash: String,
    pub source_revision: String,
    pub chunk_id: String,
    pub heading: String,
    pub quote: String,
}
#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct CanonicalCandidate {
    pub candidate_id: String,
    pub library_id: String,
    pub method: String,
    pub status: String,
    pub mention_ids: Vec<String>,
    pub label: String,
    pub kind: String,
    pub qualifier: String,
    pub generation: i64,
    pub graph_hash: String,
    pub sources: Vec<CanonicalSourceRef>,
}
#[derive(Debug, Clone, Serialize, Deserialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub struct ResolutionGroup {
    pub canonical_id: Option<String>,
    pub mention_ids: Vec<String>,
}
#[derive(Debug, Clone, Serialize, Deserialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct ResolutionActionRequest {
    pub action: String, // merge | split | revoke | undo
    pub mention_ids: Vec<String>,
    #[serde(default)]
    pub groups: Vec<ResolutionGroup>,
    pub target_canonical_id: Option<String>,
    pub method: String, // strict | model | manual
    pub expected_generation: i64,
    pub expected_graph_hash: String,
    pub idempotency_key: String,
    pub reason: String,
    pub undo_of: Option<String>,
}
#[derive(Debug, Clone, Serialize, Deserialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub struct ResolutionReceipt {
    pub operation_id: String,
    pub action: String,
    pub status: String,
    pub canonical_ids: Vec<String>,
    pub mention_ids: Vec<String>,
    pub generation: i64,
    pub reversible: bool,
    pub undo_of: Option<String>,
}
#[derive(Debug, Clone, Serialize, Deserialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
struct ResolutionRow {
    mention_id: String,
    canonical_id: String,
    method: String,
    state: String,
    generation: i64,
    graph_hash: String,
    reason: String,
}
#[derive(Debug, Clone, Serialize, Deserialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
struct CanonicalRow {
    canonical_id: String,
    label: String,
    kind: String,
    qualifier: String,
    status: String,
}
#[derive(Debug, Clone, Serialize, Deserialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
struct ResolutionSnapshot {
    resolutions: Vec<ResolutionRow>,
    canonicals: Vec<CanonicalRow>,
}

pub(super) fn migrate(conn: &Connection) -> Result<(), String> {
    conn.execute_batch("CREATE TABLE IF NOT EXISTS kb_entity_canonical_schema(version INTEGER PRIMARY KEY);
INSERT OR IGNORE INTO kb_entity_canonical_schema(version) VALUES(1);
CREATE TABLE IF NOT EXISTS kb_entity_canonical(
 libraryId TEXT NOT NULL,canonicalId TEXT NOT NULL,label TEXT NOT NULL,kind TEXT NOT NULL,qualifier TEXT NOT NULL,
 status TEXT NOT NULL CHECK(status IN ('active','merged','split','retired')),
 createdAt TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP,updatedAt TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP,
 PRIMARY KEY(libraryId,canonicalId));
CREATE TABLE IF NOT EXISTS kb_entity_resolution(
 libraryId TEXT NOT NULL,mentionId TEXT NOT NULL,canonicalId TEXT NOT NULL,method TEXT NOT NULL CHECK(method IN ('strict','model','manual')),
 state TEXT NOT NULL CHECK(state IN ('accepted','revoked')),sourceGeneration INTEGER NOT NULL,sourceGraphHash TEXT NOT NULL,
 reason TEXT NOT NULL,updatedAt TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP,PRIMARY KEY(libraryId,mentionId),
 FOREIGN KEY(libraryId,canonicalId) REFERENCES kb_entity_canonical(libraryId,canonicalId));
CREATE INDEX IF NOT EXISTS kb_entity_resolution_canonical ON kb_entity_resolution(libraryId,canonicalId,state);
CREATE TABLE IF NOT EXISTS kb_entity_resolution_op(
 libraryId TEXT NOT NULL,operationId TEXT NOT NULL,idempotencyKey TEXT NOT NULL,requestDigest TEXT NOT NULL,
 action TEXT NOT NULL,actor TEXT NOT NULL,reason TEXT NOT NULL,expectedGeneration INTEGER NOT NULL,expectedGraphHash TEXT NOT NULL,
 beforeJson TEXT NOT NULL,afterJson TEXT NOT NULL,reversible INTEGER NOT NULL CHECK(reversible IN (0,1)),undoOf TEXT,
 resultJson TEXT NOT NULL DEFAULT '{}',createdAt TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP,
 PRIMARY KEY(libraryId,operationId),UNIQUE(libraryId,idempotencyKey));").map_err(err)?;
    let mut stmt = conn
        .prepare("PRAGMA table_info(kb_entity_resolution_op)")
        .map_err(err)?;
    let columns = stmt
        .query_map([], |r| r.get::<_, String>(1))
        .map_err(err)?
        .collect::<Result<BTreeSet<_>, _>>()
        .map_err(err)?;
    drop(stmt);
    if !columns.contains("resultJson") {
        conn.execute(
            "ALTER TABLE kb_entity_resolution_op ADD COLUMN resultJson TEXT NOT NULL DEFAULT '{}'",
            [],
        )
        .map_err(err)?;
    }
    Ok(())
}
fn active_graph(conn: &Connection, library: &str) -> Result<(EntityGraph, String), String> {
    let raw:Option<String>=conn.query_row("SELECT g.graphJson FROM kb_entity_generation g JOIN kb_entity_active a ON a.libraryId=g.libraryId AND a.generation=g.generation AND a.epoch=g.epoch WHERE g.libraryId=?1",[library],|r|r.get(0)).optional().map_err(err)?;
    let raw = raw.ok_or("KB_ENTITY_NOT_BUILT")?;
    Ok((
        serde_json::from_str(&raw).map_err(|_| "KB_ENTITY_GRAPH_INVALID")?,
        canon_hash(&raw),
    ))
}
fn is_structural_kind(kind: &str) -> bool {
    matches!(kind, "目录" | "文档" | "章节")
}
fn normalize_name(value: &str) -> String {
    value
        .split_whitespace()
        .collect::<Vec<_>>()
        .join(" ")
        .to_lowercase()
}
fn strict_key(node: &EntityNode) -> Option<(String, String, String)> {
    let (name, kind, qualifier) = (
        normalize_name(&node.label),
        normalize_name(&node.kind),
        normalize_name(&node.qualifier),
    );
    (!is_structural_kind(&node.kind)
        && !name.is_empty()
        && !kind.is_empty()
        && !qualifier.is_empty())
    .then_some((name, kind, qualifier))
}
fn source_refs_for(graph: &EntityGraph, mentions: &BTreeSet<String>) -> Vec<CanonicalSourceRef> {
    let mut refs = BTreeMap::new();
    for edge in &graph.edges {
        if !mentions.contains(&edge.source) && !mentions.contains(&edge.target) {
            continue;
        }
        for e in &edge.evidence {
            if e.status == "stale" || e.source_hash.is_empty() {
                continue;
            }
            refs.entry((
                e.note_id.clone(),
                e.chunk_id.clone(),
                e.source_hash.clone(),
                e.quote_start_byte,
            ))
            .or_insert_with(|| CanonicalSourceRef {
                note_id: e.note_id.clone(),
                relative_uri: e.relative_uri.clone(),
                source_hash: e.source_hash.clone(),
                source_revision: e.source_revision.clone(),
                chunk_id: e.chunk_id.clone(),
                heading: e.heading.clone(),
                quote: e.quote.clone(),
            });
        }
    }
    refs.into_values().collect()
}
fn verify_graph(conn: &Connection, library: &str) -> Result<(EntityGraph, String), String> {
    let (_, before) = active_graph(conn, library)?;
    let graph = graph_read_full(conn, library, None, None)?;
    let (_, after) = active_graph(conn, library)?;
    if before != after
        || graph.status == "stale"
        || graph.status == "unconfigured"
        || graph
            .edges
            .iter()
            .flat_map(|e| &e.evidence)
            .any(|e| e.status == "stale")
    {
        return Err("KB_CANONICAL_SOURCE_STALE".into());
    }
    Ok((graph, after))
}
/// Strict proposals are read-only and require a nonempty disambiguating qualifier.
pub fn canonical_candidates_conn(
    conn: &Connection,
    library: &str,
    authority: &impl OwnerAuthority,
    limit: usize,
) -> Result<Vec<CanonicalCandidate>, String> {
    let actor = authority.authorize_owner(library)?;
    if actor.trim().is_empty() {
        return Err("KB_CANONICAL_OWNER_REQUIRED".into());
    }
    if limit == 0 || limit > MAX_STRICT_CANDIDATES {
        return Err("KB_CANONICAL_LIMIT".into());
    }
    let (graph, hash) = verify_graph(conn, library)?;
    let accepted = accepted_map_conn(
        conn,
        library,
        &graph.nodes.iter().map(|n| n.id.clone()).collect::<Vec<_>>(),
    )?;
    let mut groups = BTreeMap::<_, Vec<&EntityNode>>::new();
    for n in &graph.nodes {
        if !accepted.contains_key(&n.id) {
            if let Some(key) = strict_key(n) {
                groups.entry(key).or_default().push(n);
            }
        }
    }
    let mut out = Vec::new();
    for nodes in groups.into_values() {
        if nodes.len() > MAX_MENTIONS_PER_ACTION
            || nodes
                .iter()
                .map(|n| &n.note_id)
                .collect::<BTreeSet<_>>()
                .len()
                < 2
        {
            continue;
        }
        let mentions: BTreeSet<_> = nodes.iter().map(|n| n.id.clone()).collect();
        let sources = source_refs_for(&graph, &mentions);
        if !nodes
            .iter()
            .all(|n| sources.iter().any(|s| s.note_id == n.note_id))
        {
            continue;
        }
        let first = nodes[0];
        out.push(CanonicalCandidate {
            candidate_id: short_id(
                "strict_",
                &format!("{library}:{}:{hash}:{mentions:?}", graph.generation),
            ),
            library_id: library.into(),
            method: "strict".into(),
            status: "proposed".into(),
            mention_ids: mentions.into_iter().collect(),
            label: first.label.clone(),
            kind: first.kind.clone(),
            qualifier: first.qualifier.clone(),
            generation: graph.generation,
            graph_hash: hash.clone(),
            sources,
        });
        if out.len() == limit {
            break;
        }
    }
    if authority.authorize_owner(library)? != actor {
        return Err("KB_CANONICAL_OWNER_CHANGED".into());
    }
    Ok(out)
}
/// Indexed, read-only annotation lookup. Older DBs without canonical tables are empty.
pub fn accepted_map_conn(
    conn: &Connection,
    library: &str,
    ids: &[String],
) -> Result<BTreeMap<String, String>, String> {
    let mut out = BTreeMap::new();
    if ids.is_empty() {
        return Ok(out);
    }
    let exists:bool=conn.query_row("SELECT EXISTS(SELECT 1 FROM sqlite_master WHERE type='table' AND name='kb_entity_resolution') AND EXISTS(SELECT 1 FROM sqlite_master WHERE type='table' AND name='kb_entity_canonical')",[],|r|r.get(0)).map_err(err)?;
    if !exists {
        return Ok(out);
    }
    if ids.len() > 10_000 {
        return Err("KB_CANONICAL_LOOKUP_BUDGET".into());
    }
    let (graph, hash) = match active_graph(conn, library) {
        Ok(v) => v,
        Err(e) if e == "KB_ENTITY_NOT_BUILT" => return Ok(out),
        Err(e) => return Err(e),
    };
    let mut stmt=conn.prepare("SELECT r.canonicalId FROM kb_entity_resolution r JOIN kb_entity_canonical c ON c.libraryId=r.libraryId AND c.canonicalId=r.canonicalId WHERE r.libraryId=?1 AND r.mentionId=?2 AND r.state='accepted' AND c.status='active' AND r.sourceGeneration=?3 AND r.sourceGraphHash=?4").map_err(err)?;
    for id in ids {
        if let Some(c) = stmt
            .query_row(params![library, id, graph.generation, hash], |r| {
                r.get::<_, String>(0)
            })
            .optional()
            .map_err(err)?
        {
            out.insert(id.clone(), c);
        }
    }
    Ok(out)
}
fn validate_action(req: &ResolutionActionRequest) -> Result<(), String> {
    if !["merge", "split", "revoke", "undo"].contains(&req.action.as_str())
        || !["strict", "model", "manual"].contains(&req.method.as_str())
        || req.idempotency_key.trim().is_empty()
        || req.idempotency_key.len() > 200
        || req.reason.len() > 4000
        || req.expected_generation <= 0
        || req.expected_graph_hash.len() > 128
        || req.mention_ids.len() > MAX_MENTIONS_PER_ACTION
        || req.groups.len() > MAX_MENTIONS_PER_ACTION
        || req
            .mention_ids
            .iter()
            .any(|i| i.is_empty() || i.len() > 160)
    {
        return Err("KB_CANONICAL_ACTION_INVALID".into());
    }
    let unique: BTreeSet<_> = req.mention_ids.iter().collect();
    if unique.len() != req.mention_ids.len() {
        return Err("KB_CANONICAL_DUPLICATE_MENTION".into());
    }
    if req.action == "merge" && unique.len() < 2 {
        return Err("KB_CANONICAL_MERGE_REQUIRES_MENTIONS".into());
    }
    if req.action == "revoke" && unique.is_empty() {
        return Err("KB_CANONICAL_MENTIONS_REQUIRED".into());
    }
    if req.action == "split" {
        let flat: Vec<_> = req.groups.iter().flat_map(|g| &g.mention_ids).collect();
        let set: BTreeSet<_> = flat.iter().copied().collect();
        if req.groups.len() < 2
            || req.groups.iter().any(|g| g.mention_ids.is_empty())
            || flat.len() != set.len()
            || set != unique
        {
            return Err("KB_CANONICAL_SPLIT_GROUP_MISMATCH".into());
        }
    }
    if req.action != "undo" && req.undo_of.is_some() {
        return Err("KB_CANONICAL_UNDO_TARGET_INVALID".into());
    }
    if req.action != "split" && !req.groups.is_empty() {
        return Err("KB_CANONICAL_GROUPS_INVALID".into());
    }
    if req.action == "undo" && req.undo_of.as_deref().unwrap_or("").is_empty() {
        return Err("KB_CANONICAL_UNDO_TARGET_REQUIRED".into());
    }
    Ok(())
}
fn resolution_row(r: &rusqlite::Row<'_>) -> rusqlite::Result<ResolutionRow> {
    Ok(ResolutionRow {
        mention_id: r.get(0)?,
        canonical_id: r.get(1)?,
        method: r.get(2)?,
        state: r.get(3)?,
        generation: r.get(4)?,
        graph_hash: r.get(5)?,
        reason: r.get(6)?,
    })
}
fn snapshot(
    conn: &Connection,
    library: &str,
    ids: &BTreeSet<String>,
    canonicals: &BTreeSet<String>,
) -> Result<ResolutionSnapshot, String> {
    let mut rows = BTreeMap::new();
    for id in ids {
        if let Some(row)=conn.query_row("SELECT mentionId,canonicalId,method,state,sourceGeneration,sourceGraphHash,reason FROM kb_entity_resolution WHERE libraryId=?1 AND mentionId=?2",params![library,id],resolution_row).optional().map_err(err)?{rows.insert(row.mention_id.clone(),row);}
    }
    let mut cs = Vec::new();
    for id in canonicals {
        if let Some(c)=conn.query_row("SELECT canonicalId,label,kind,qualifier,status FROM kb_entity_canonical WHERE libraryId=?1 AND canonicalId=?2",params![library,id],|r|Ok(CanonicalRow{canonical_id:r.get(0)?,label:r.get(1)?,kind:r.get(2)?,qualifier:r.get(3)?,status:r.get(4)?})).optional().map_err(err)?{cs.push(c);}
        let mut stmt=conn.prepare("SELECT mentionId,canonicalId,method,state,sourceGeneration,sourceGraphHash,reason FROM kb_entity_resolution WHERE libraryId=?1 AND canonicalId=?2 ORDER BY mentionId LIMIT 1025").map_err(err)?;
        for row in stmt
            .query_map(params![library, id], resolution_row)
            .map_err(err)?
        {
            let row = row.map_err(err)?;
            rows.insert(row.mention_id.clone(), row);
        }
        if rows.len() > 1024 {
            return Err("KB_CANONICAL_OPERATION_BUDGET".into());
        }
    }
    Ok(ResolutionSnapshot {
        resolutions: rows.into_values().collect(),
        canonicals: cs,
    })
}
fn snapshot_scope(s: &ResolutionSnapshot) -> (BTreeSet<String>, BTreeSet<String>) {
    (
        s.resolutions.iter().map(|r| r.mention_id.clone()).collect(),
        s.canonicals
            .iter()
            .map(|c| c.canonical_id.clone())
            .collect(),
    )
}
fn write_snapshot(
    conn: &Connection,
    library: &str,
    target: &ResolutionSnapshot,
    current: &ResolutionSnapshot,
) -> Result<(), String> {
    // Remove old mappings first, restore canonical rows before their FK children.
    let (mut ids, mut cs) = snapshot_scope(current);
    let (ti, tc) = snapshot_scope(target);
    ids.extend(ti);
    cs.extend(tc);
    for id in ids {
        conn.execute(
            "DELETE FROM kb_entity_resolution WHERE libraryId=?1 AND mentionId=?2",
            params![library, id],
        )
        .map_err(err)?;
    }
    for c in &target.canonicals {
        conn.execute("INSERT INTO kb_entity_canonical(libraryId,canonicalId,label,kind,qualifier,status) VALUES(?1,?2,?3,?4,?5,?6) ON CONFLICT(libraryId,canonicalId) DO UPDATE SET label=excluded.label,kind=excluded.kind,qualifier=excluded.qualifier,status=excluded.status,updatedAt=CURRENT_TIMESTAMP",params![library,c.canonical_id,c.label,c.kind,c.qualifier,c.status]).map_err(err)?;
    }
    for r in &target.resolutions {
        conn.execute("INSERT INTO kb_entity_resolution(libraryId,mentionId,canonicalId,method,state,sourceGeneration,sourceGraphHash,reason) VALUES(?1,?2,?3,?4,?5,?6,?7,?8)",params![library,r.mention_id,r.canonical_id,r.method,r.state,r.generation,r.graph_hash,r.reason]).map_err(err)?;
    }
    for id in cs {
        if !target.canonicals.iter().any(|c| c.canonical_id == id) {
            conn.execute(
                "DELETE FROM kb_entity_canonical WHERE libraryId=?1 AND canonicalId=?2",
                params![library, id],
            )
            .map_err(err)?;
        }
    }
    Ok(())
}
fn request_digest(req: &ResolutionActionRequest, actor: &str) -> Result<String, String> {
    Ok(canon_hash(
        &serde_json::to_string(&(req, actor)).map_err(err)?,
    ))
}
fn check_stamp(
    conn: &Connection,
    library: &str,
    req: &ResolutionActionRequest,
) -> Result<(), String> {
    let (graph, hash) = active_graph(conn, library)?;
    if graph.generation != req.expected_generation || hash != req.expected_graph_hash {
        return Err("KB_ENTITY_GENERATION_CHANGED：实体图已变化，请重新审阅".into());
    }
    let cfg = read_config_existing(conn, library)?;
    let expected: String = conn
        .query_row(
            "SELECT configHash FROM kb_entity_generation WHERE libraryId=?1 AND generation=?2",
            params![library, graph.generation],
            |r| r.get(0),
        )
        .map_err(err)?;
    if expected != config_hash(&cfg) {
        return Err("KB_CANONICAL_SOURCE_STALE".into());
    }
    ensure_access(conn, library, None)
}
fn plan_action(
    conn: &Connection,
    library: &str,
    req: &ResolutionActionRequest,
    graph: &EntityGraph,
    hash: &str,
) -> Result<(ResolutionSnapshot, ResolutionSnapshot), String> {
    let by_id: BTreeMap<_, _> = graph
        .nodes
        .iter()
        .filter(|n| !is_structural_kind(&n.kind))
        .map(|n| (n.id.as_str(), n))
        .collect();
    let mut nodes = Vec::new();
    for id in &req.mention_ids {
        let n = by_id.get(id.as_str()).ok_or("KB_CANONICAL_MENTION_STALE")?;
        if source_refs_for(graph, &BTreeSet::from([id.clone()]))
            .iter()
            .all(|s| s.note_id != n.note_id)
        {
            return Err("KB_CANONICAL_MENTION_STALE".into());
        }
        nodes.push(*n);
    }
    if nodes.is_empty() {
        return Err("KB_CANONICAL_MENTIONS_REQUIRED".into());
    }
    if nodes
        .iter()
        .any(|n| normalize_name(&n.kind) != normalize_name(&nodes[0].kind))
    {
        return Err("KB_CANONICAL_KIND_MISMATCH".into());
    }
    if req.method == "strict"
        && nodes
            .iter()
            .any(|n| strict_key(n).is_none() || strict_key(n) != strict_key(nodes[0]))
    {
        return Err("KB_CANONICAL_STRICT_MISMATCH".into());
    }
    let mut ids: BTreeSet<_> = req.mention_ids.iter().cloned().collect();
    let mut cs = BTreeSet::new();
    // Include revoked mappings as well: undo must preserve the complete prior state.
    for id in &ids {
        if let Some(c) = conn
            .query_row(
                "SELECT canonicalId FROM kb_entity_resolution WHERE libraryId=?1 AND mentionId=?2",
                params![library, id],
                |r| r.get::<_, String>(0),
            )
            .optional()
            .map_err(err)?
        {
            cs.insert(c);
        }
    }
    let targets: Vec<(String, Vec<String>)> = match req.action.as_str() {
        "merge" => vec![(
            req.target_canonical_id
                .clone()
                .unwrap_or_else(|| short_id("c_", &format!("{library}:{}", req.idempotency_key))),
            req.mention_ids.clone(),
        )],
        "split" => req
            .groups
            .iter()
            .enumerate()
            .map(|(i, g)| {
                (
                    g.canonical_id.clone().unwrap_or_else(|| {
                        short_id("c_", &format!("{library}:{}:{i}", req.idempotency_key))
                    }),
                    g.mention_ids.clone(),
                )
            })
            .collect(),
        "revoke" => vec![],
        _ => return Err("KB_CANONICAL_ACTION_INVALID".into()),
    };
    if targets
        .iter()
        .map(|(c, _)| c)
        .collect::<BTreeSet<_>>()
        .len()
        != targets.len()
    {
        return Err("KB_CANONICAL_SPLIT_DUPLICATE_TARGET".into());
    }
    for (c, _) in &targets {
        if c.is_empty() || c.len() > 160 {
            return Err("KB_CANONICAL_TARGET_INVALID".into());
        }
        cs.insert(c.clone());
    }
    let before = snapshot(conn, library, &ids, &cs)?;
    if req.action == "split" {
        let old: BTreeSet<_> = before
            .resolutions
            .iter()
            .filter(|r| ids.contains(&r.mention_id) && r.state == "accepted")
            .map(|r| r.canonical_id.as_str())
            .collect();
        if old.len() != 1
            || before
                .resolutions
                .iter()
                .filter(|r| r.state == "accepted" && old.contains(r.canonical_id.as_str()))
                .map(|r| &r.mention_id)
                .collect::<BTreeSet<_>>()
                != ids.iter().collect()
        {
            return Err("KB_CANONICAL_SPLIT_REQUIRES_WHOLE_CANONICAL".into());
        }
        if targets.iter().any(|(c, _)| {
            old.contains(c.as_str()) || before.canonicals.iter().any(|old| old.canonical_id == *c)
        }) {
            return Err("KB_CANONICAL_SPLIT_TARGET_EXISTS".into());
        }
    }
    let mut after = before.clone();
    for (target, mentions) in targets {
        let node = by_id[mentions[0].as_str()];
        if let Some(c) = after
            .canonicals
            .iter_mut()
            .find(|c| c.canonical_id == target)
        {
            if normalize_name(&c.kind) != normalize_name(&node.kind) || c.status != "active" {
                return Err("KB_CANONICAL_TARGET_KIND_OR_STATE".into());
            }
        } else {
            after.canonicals.push(CanonicalRow {
                canonical_id: target.clone(),
                label: node.label.clone(),
                kind: node.kind.clone(),
                qualifier: node.qualifier.clone(),
                status: "active".into(),
            });
        }
        after
            .resolutions
            .retain(|r| !mentions.contains(&r.mention_id));
        for id in mentions {
            after.resolutions.push(ResolutionRow {
                mention_id: id,
                canonical_id: target.clone(),
                method: req.method.clone(),
                state: "accepted".into(),
                generation: graph.generation,
                graph_hash: hash.into(),
                reason: req.reason.clone(),
            });
        }
    }
    if req.action == "revoke" {
        if !ids.iter().all(|id| {
            after
                .resolutions
                .iter()
                .any(|r| r.mention_id == *id && r.state == "accepted")
        }) {
            return Err("KB_CANONICAL_MAPPING_NOT_ACCEPTED".into());
        }
        for r in &mut after.resolutions {
            if ids.contains(&r.mention_id) {
                r.state = "revoked".into();
                r.reason = req.reason.clone();
            }
        }
    }
    for c in &mut after.canonicals {
        if !after
            .resolutions
            .iter()
            .any(|r| r.canonical_id == c.canonical_id && r.state == "accepted")
        {
            c.status = if req.action == "split" {
                "split"
            } else if req.action == "merge" {
                "merged"
            } else {
                "retired"
            }
            .into();
        }
    }
    after
        .resolutions
        .sort_by(|a, b| a.mention_id.cmp(&b.mention_id));
    after
        .canonicals
        .sort_by(|a, b| a.canonical_id.cmp(&b.canonical_id));
    ids.clear();
    Ok((before, after))
}
/// The caller must hold a trusted host owner capability; no request-supplied actor.
pub fn apply_owner_resolution(
    conn: &Connection,
    library: &str,
    authority: &impl OwnerAuthority,
    req: &ResolutionActionRequest,
) -> Result<ResolutionReceipt, String> {
    let actor = authority.authorize_owner(library)?;
    if actor.trim().is_empty() {
        return Err("KB_CANONICAL_OWNER_REQUIRED".into());
    }
    validate_action(req)?;
    let digest = request_digest(req, &actor)?;
    ensure_access(conn, library, None)?;
    if let Some((old,receipt))=conn.query_row("SELECT requestDigest,resultJson FROM kb_entity_resolution_op WHERE libraryId=?1 AND idempotencyKey=?2",params![library,req.idempotency_key],|r|Ok((r.get::<_,String>(0)?,r.get::<_,String>(1)?))).optional().map_err(err)?{if old!=digest{return Err("KB_CANONICAL_IDEMPOTENCY_CONFLICT".into());}return serde_json::from_str(&receipt).map_err(err);}
    // Filesystem work precedes the write lock; immutable publication is checked again in it.
    let (graph, hash) = verify_graph(conn, library)?;
    let tx = rusqlite::Transaction::new_unchecked(conn, rusqlite::TransactionBehavior::Immediate)
        .map_err(err)?;
    if let Some((old,receipt))=tx.query_row("SELECT requestDigest,resultJson FROM kb_entity_resolution_op WHERE libraryId=?1 AND idempotencyKey=?2",params![library,req.idempotency_key],|r|Ok((r.get::<_,String>(0)?,r.get::<_,String>(1)?))).optional().map_err(err)?{if old!=digest{return Err("KB_CANONICAL_IDEMPOTENCY_CONFLICT".into());}return serde_json::from_str(&receipt).map_err(err);}
    check_stamp(&tx, library, req)?;
    if hash != req.expected_graph_hash {
        return Err("KB_ENTITY_GENERATION_CHANGED".into());
    }
    let (before, after) = if req.action == "undo" {
        let target = req
            .undo_of
            .as_deref()
            .ok_or("KB_CANONICAL_UNDO_TARGET_REQUIRED")?;
        let row:Option<(String,String,i64)>=tx.query_row("SELECT beforeJson,afterJson,reversible FROM kb_entity_resolution_op WHERE libraryId=?1 AND operationId=?2",params![library,target],|r|Ok((r.get(0)?,r.get(1)?,r.get(2)?))).optional().map_err(err)?;
        let (old_before, old_after, reversible) = row.ok_or("KB_CANONICAL_UNDO_NOT_FOUND")?;
        if reversible != 1 {
            return Err("KB_CANONICAL_NOT_REVERSIBLE".into());
        }
        let undone:bool=tx.query_row("SELECT EXISTS(SELECT 1 FROM kb_entity_resolution_op WHERE libraryId=?1 AND undoOf=?2)",params![library,target],|r|r.get(0)).map_err(err)?;
        if undone {
            return Err("KB_CANONICAL_ALREADY_UNDONE".into());
        }
        let old_before: ResolutionSnapshot = serde_json::from_str(&old_before).map_err(err)?;
        let old_after: ResolutionSnapshot = serde_json::from_str(&old_after).map_err(err)?;
        let (mut ids, mut cs) = snapshot_scope(&old_after);
        let (bi, bc) = snapshot_scope(&old_before);
        ids.extend(bi);
        cs.extend(bc);
        if snapshot(&tx, library, &ids, &cs)? != old_after {
            return Err("KB_CANONICAL_UNDO_CONFLICT：映射已被后续操作修改".into());
        }
        (old_after, old_before)
    } else {
        plan_action(&tx, library, req, &graph, &hash)?
    };
    write_snapshot(&tx, library, &after, &before)?;
    let receipt = ResolutionReceipt {
        operation_id: uuid::Uuid::new_v4().to_string(),
        action: req.action.clone(),
        status: if req.action == "undo" {
            "undone"
        } else if req.action == "revoke" {
            "revoked"
        } else {
            "accepted"
        }
        .into(),
        canonical_ids: after
            .resolutions
            .iter()
            .filter(|r| r.state == "accepted")
            .map(|r| r.canonical_id.clone())
            .collect::<BTreeSet<_>>()
            .into_iter()
            .collect(),
        mention_ids: if req.action == "undo" {
            before
                .resolutions
                .iter()
                .map(|r| r.mention_id.clone())
                .collect()
        } else {
            req.mention_ids.clone()
        },
        generation: graph.generation,
        reversible: req.action != "undo",
        undo_of: req.undo_of.clone(),
    };
    tx.execute("INSERT INTO kb_entity_resolution_op(libraryId,operationId,idempotencyKey,requestDigest,action,actor,reason,expectedGeneration,expectedGraphHash,beforeJson,afterJson,reversible,undoOf,resultJson) VALUES(?1,?2,?3,?4,?5,?6,?7,?8,?9,?10,?11,?12,?13,?14)",params![library,receipt.operation_id,req.idempotency_key,digest,req.action,actor,req.reason,graph.generation,hash,serde_json::to_string(&before).map_err(err)?,serde_json::to_string(&after).map_err(err)?,receipt.reversible as i64,req.undo_of,serde_json::to_string(&receipt).map_err(err)?]).map_err(err)?;
    if authority.authorize_owner(library)? != actor {
        return Err("KB_CANONICAL_OWNER_CHANGED".into());
    }
    check_stamp(&tx, library, req)?;
    let mut root = super::super::enabled_root(&tx, library)?;
    let mut remaining = GRAPH_SOURCE_BYTES;
    let mut seen = BTreeSet::new();
    for edge in &graph.edges {
        for ev in &edge.evidence {
            if seen.insert((ev.relative_uri.clone(), ev.source_hash.clone())) {
                if seen.len() > GRAPH_SOURCE_FILES {
                    return Err("KB_CANONICAL_SOURCE_BUDGET".into());
                }
                match source_current(&mut root, &ev.relative_uri, &ev.source_hash, &mut remaining) {
                    Ok(true) => {}
                    Ok(false) => return Err("KB_CANONICAL_SOURCE_STALE".into()),
                    Err(()) => return Err("KB_CANONICAL_SOURCE_BUDGET".into()),
                }
            }
        }
    }
    root.verify().map_err(|_| "KB_CANONICAL_SOURCE_STALE")?;
    tx.commit().map_err(err)?;
    Ok(receipt)
}
#[cfg(test)]
#[path = "kb_entity_canonical_tests.rs"]
mod tests;
