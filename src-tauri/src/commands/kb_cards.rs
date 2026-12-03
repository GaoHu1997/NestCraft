//! CR-137 / FEAT-045: knowledge cards. Files under `.cards/` are the source of
//! truth; SQLite keeps the query projection, anchors and typed card links.
//! 实体并入卡片（D6）：实体只作为卡片 mentions，不建立独立实体节点。
use crate::db;
use crate::models::{new_id, now_ms};
use rusqlite::{params, Connection, OptionalExtension};
use serde::{Deserialize, Serialize};
use sha2::{Digest, Sha256};
use std::collections::{BTreeMap, BTreeSet};
use std::fs;
use std::path::{Path, PathBuf};

pub const CARD_DIR: &str = ".cards";
const MAX_BODY: usize = 800;
const MIN_QUOTE_CHARS: usize = 8;
const PREDICATES: &[&str] = &[
    "supports", "contradicts", "qualifies", "rebuts",
    "exemplifies", "counterexample",
    "uses_method", "applied_to", "measured_by", "provides_data_for",
    "part_of", "prerequisite", "step_of",
    "defines", "specializes", "generalizes", "contrasts_with",
    "supersedes", "derived_from", "merged_from",
];
const CARD_TYPES: &[&str] = &["claim", "case", "data", "method", "concept", "question"];

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct CardAnchor {
    pub anchor_id: String,
    pub note_id: String,
    pub relative_uri: String,
    pub chunk_ordinal: i64,
    pub quote: String,
    pub start_byte: i64,
    pub end_byte: i64,
    pub source_hash: String,
    pub status: String,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct Card {
    pub card_id: String,
    pub library_id: String,
    pub relative_uri: String,
    pub card_type: String,
    pub subtype: String,
    pub title: String,
    pub body: String,
    pub qualifier: String,
    pub origin: String,
    pub status: String,
    pub revision: i64,
    pub created_at: i64,
    pub updated_at: i64,
    pub anchors: Vec<CardAnchor>,
    pub entities: Vec<String>,
    pub hub_ids: Vec<String>,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct CardLink {
    pub link_id: String,
    pub from_card_id: String,
    pub predicate: String,
    pub to_card_id: String,
    pub rationale: String,
    pub scope: String,
    pub hub_card_id: Option<String>,
    pub status: String,
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct CardGraph {
    pub cards: Vec<Card>,
    pub links: Vec<CardLink>,
    pub hubs: Vec<String>,
}

#[derive(Debug, Clone, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct CardInput {
    pub card_type: String,
    #[serde(default)]
    pub subtype: String,
    pub title: String,
    pub body: String,
    #[serde(default)]
    pub qualifier: String,
    #[serde(default)]
    pub note_id: String,
    #[serde(default)]
    pub relative_uri: String,
    #[serde(default)]
    pub quote: String,
    #[serde(default)]
    pub entities: Vec<String>,
    #[serde(default)]
    pub hub_card_id: Option<String>,
}

fn ensure_schema(conn: &Connection) -> Result<(), String> {
    conn.execute_batch(
        r#"
        CREATE TABLE IF NOT EXISTS kb_card (
            libraryId TEXT NOT NULL, cardId TEXT NOT NULL, relativeUri TEXT NOT NULL,
            cardType TEXT NOT NULL, subtype TEXT NOT NULL DEFAULT '',
            title TEXT NOT NULL, body TEXT NOT NULL, qualifier TEXT NOT NULL DEFAULT '',
            origin TEXT NOT NULL DEFAULT 'owner', status TEXT NOT NULL DEFAULT 'active',
            assertionHash TEXT NOT NULL, contentHash TEXT NOT NULL,
            revision INTEGER NOT NULL DEFAULT 0, createdAt INTEGER NOT NULL, updatedAt INTEGER NOT NULL,
            PRIMARY KEY(libraryId, cardId), UNIQUE(libraryId, relativeUri)
        );
        CREATE INDEX IF NOT EXISTS idx_kb_card_status ON kb_card(libraryId, status);
        CREATE INDEX IF NOT EXISTS idx_kb_card_type ON kb_card(libraryId, cardType);
        CREATE TABLE IF NOT EXISTS kb_card_anchor (
            anchorId TEXT PRIMARY KEY, libraryId TEXT NOT NULL, cardId TEXT NOT NULL,
            noteId TEXT NOT NULL, relativeUri TEXT NOT NULL, chunkOrdinal INTEGER NOT NULL,
            quote TEXT NOT NULL, startByte INTEGER NOT NULL, endByte INTEGER NOT NULL,
            sourceHash TEXT NOT NULL, role TEXT NOT NULL DEFAULT 'primary',
            status TEXT NOT NULL DEFAULT 'current', verifiedAt INTEGER NOT NULL, createdAt INTEGER NOT NULL,
            UNIQUE(libraryId, cardId, noteId, chunkOrdinal, startByte, endByte)
        );
        CREATE INDEX IF NOT EXISTS idx_kb_card_anchor_card ON kb_card_anchor(libraryId, cardId);
        CREATE TABLE IF NOT EXISTS kb_card_link (
            linkId TEXT PRIMARY KEY, libraryId TEXT NOT NULL,
            fromCardId TEXT NOT NULL, predicate TEXT NOT NULL, toCardId TEXT NOT NULL,
            rationale TEXT NOT NULL, scope TEXT NOT NULL, hubCardId TEXT,
            origin TEXT NOT NULL DEFAULT 'owner', status TEXT NOT NULL DEFAULT 'asserted',
            createdAt INTEGER NOT NULL, updatedAt INTEGER NOT NULL,
            UNIQUE(libraryId, fromCardId, predicate, toCardId)
        );
        CREATE INDEX IF NOT EXISTS idx_kb_card_link_from ON kb_card_link(libraryId, fromCardId, status);
        CREATE INDEX IF NOT EXISTS idx_kb_card_link_to ON kb_card_link(libraryId, toCardId, status);
        CREATE TABLE IF NOT EXISTS kb_card_hub (
            libraryId TEXT NOT NULL, hubCardId TEXT NOT NULL, cardId TEXT NOT NULL,
            addedBy TEXT NOT NULL, createdAt INTEGER NOT NULL,
            PRIMARY KEY(libraryId, hubCardId, cardId), CHECK(hubCardId <> cardId)
        );
        CREATE INDEX IF NOT EXISTS idx_kb_card_hub_card ON kb_card_hub(libraryId, cardId);
        CREATE TABLE IF NOT EXISTS kb_card_entity (
            libraryId TEXT NOT NULL, cardId TEXT NOT NULL,
            entityKey TEXT NOT NULL, entityLabel TEXT NOT NULL, promotedCardId TEXT,
            status TEXT NOT NULL DEFAULT 'accepted', createdAt INTEGER NOT NULL,
            PRIMARY KEY(libraryId, cardId, entityKey)
        );
        CREATE INDEX IF NOT EXISTS idx_kb_card_entity_key ON kb_card_entity(libraryId, entityKey);
        "#,
    )
    .map_err(|e| format!("CR-137 卡片表迁移失败：{e}"))
}

fn digest(parts: &[&str]) -> String {
    let mut hasher = Sha256::new();
    for part in parts {
        hasher.update(part.as_bytes());
        hasher.update([0u8]);
    }
    format!("{:x}", hasher.finalize())
}

fn assertion_hash(card_type: &str, title: &str, body: &str, qualifier: &str) -> String {
    let norm = |value: &str| value.split_whitespace().collect::<Vec<_>>().join(" ").to_lowercase();
    digest(&[&norm(card_type), &norm(title), &norm(body), &norm(qualifier)])
}

fn ensure_access(conn: &Connection, library_id: &str, project_id: Option<&str>) -> Result<(), String> {
    let enabled: Option<i64> = conn
        .query_row("SELECT enabled FROM knowledge_library WHERE id=?1", [library_id], |row| row.get(0))
        .optional()
        .map_err(|e| e.to_string())?;
    if enabled != Some(1) {
        return Err("KB_ACCESS_DENIED：知识库不存在或已停用".into());
    }
    if let Some(project) = project_id {
        let allowed: Option<i64> = conn
            .query_row(
                "SELECT readAllowed FROM project_library_grant WHERE projectId=?1 AND libraryId=?2",
                params![project, library_id],
                |row| row.get(0),
            )
            .optional()
            .map_err(|e| e.to_string())?;
        if allowed != Some(1) {
            return Err("KB_ACCESS_DENIED：项目未获该知识库读权限".into());
        }
    }
    Ok(())
}

/// Resolve an exact quote inside a current chunk and return its position.
fn locate_anchor(conn: &Connection, library_id: &str, note_id: &str, quote: &str) -> Result<(String, i64, String, i64, i64, String), String> {
    if quote.chars().count() < MIN_QUOTE_CHARS {
        return Err("KB_CARD_ANCHOR_SHORT：引文过短，至少 8 个字符".into());
    }
    let mut stmt = conn
        .prepare(
            "SELECT c.relativeUri, c.ordinal, c.text, c.startByte, c.sourceHash
             FROM kb_chunk c
             JOIN knowledge_note_index n ON n.libraryId=c.libraryId AND n.noteId=c.noteId
             WHERE c.libraryId=?1 AND c.noteId=?2 AND c.sourceHash=n.contentHash
             ORDER BY c.ordinal",
        )
        .map_err(|e| e.to_string())?;
    let rows = stmt
        .query_map(params![library_id, note_id], |row| {
            Ok((
                row.get::<_, String>(0)?,
                row.get::<_, i64>(1)?,
                row.get::<_, String>(2)?,
                row.get::<_, i64>(3)?,
                row.get::<_, String>(4)?,
            ))
        })
        .map_err(|e| e.to_string())?;
    for row in rows {
        let (relative_uri, ordinal, text, chunk_start, source_hash) = row.map_err(|e| e.to_string())?;
        if let Some(pos) = text.find(quote) {
            let start = chunk_start + text[..pos].len() as i64;
            let end = start + quote.len() as i64;
            return Ok((relative_uri, ordinal, quote.to_string(), start, end, source_hash));
        }
    }
    Err("KB_CARD_ANCHOR_NOT_FOUND：当前正文中找不到该引文".into())
}

fn insert_anchor(conn: &Connection, library_id: &str, card_id: &str, note_id: &str, quote: &str) -> Result<CardAnchor, String> {
    let (relative_uri, ordinal, quote, start, end, source_hash) = locate_anchor(conn, library_id, note_id, quote)?;
    let anchor = CardAnchor {
        anchor_id: new_id("anchor"),
        note_id: note_id.to_string(),
        relative_uri,
        chunk_ordinal: ordinal,
        quote,
        start_byte: start,
        end_byte: end,
        source_hash,
        status: "current".into(),
    };
    conn.execute(
        "INSERT INTO kb_card_anchor (anchorId,libraryId,cardId,noteId,relativeUri,chunkOrdinal,quote,startByte,endByte,sourceHash,role,status,verifiedAt,createdAt)
         VALUES (?1,?2,?3,?4,?5,?6,?7,?8,?9,?10,'primary','current',?11,?11)",
        params![anchor.anchor_id, library_id, card_id, anchor.note_id, anchor.relative_uri, anchor.chunk_ordinal,
            anchor.quote, anchor.start_byte, anchor.end_byte, anchor.source_hash, now_ms()],
    )
    .map_err(|e| e.to_string())?;
    Ok(anchor)
}

fn card_file_rel(card_id: &str) -> String {
    format!("{CARD_DIR}/{card_id}.card.md")
}

fn yaml_escape(value: &str) -> String {
    value.replace('\\', "\\\\").replace('"', "\\\"").replace('\n', "\\n")
}

fn yaml_unescape(value: &str) -> String {
    let mut out = String::new();
    let mut chars = value.chars();
    while let Some(ch) = chars.next() {
        if ch == '\\' {
            match chars.next() {
                Some('n') => out.push('\n'),
                Some('"') => out.push('"'),
                Some('\\') => out.push('\\'),
                Some(other) => out.push(other),
                None => {}
            }
        } else {
            out.push(ch);
        }
    }
    out
}

fn render_card_file(card: &Card) -> String {
    let mut text = String::from("---\n");
    text.push_str(&format!("id: {}\n", card.card_id));
    text.push_str(&format!("type: {}\n", card.card_type));
    if !card.subtype.is_empty() { text.push_str(&format!("subtype: {}\n", card.subtype)); }
    text.push_str(&format!("title: \"{}\"\n", yaml_escape(&card.title)));
    text.push_str(&format!("qualifier: \"{}\"\n", yaml_escape(&card.qualifier)));
    text.push_str(&format!("status: {}\n", card.status));
    text.push_str(&format!("origin: {}\n", card.origin));
    if !card.entities.is_empty() {
        text.push_str("entities:\n");
        for entity in &card.entities { text.push_str(&format!("  - \"{}\"\n", yaml_escape(entity))); }
    }
    text.push_str("sources:\n");
    for anchor in &card.anchors {
        text.push_str(&format!("  - note: \"{}\"\n", yaml_escape(&anchor.relative_uri)));
        text.push_str(&format!("    chunk: {}\n", anchor.chunk_ordinal));
        text.push_str(&format!("    startByte: {}\n", anchor.start_byte));
        text.push_str(&format!("    endByte: {}\n", anchor.end_byte));
        text.push_str(&format!("    quote: \"{}\"\n", yaml_escape(&anchor.quote)));
        text.push_str(&format!("    sourceHash: \"{}\"\n", yaml_escape(&anchor.source_hash)));
    }
    text.push_str("---\n\n");
    text.push_str(&card.body);
    if !card.body.ends_with('\n') { text.push('\n'); }
    text
}

fn write_card_file(root: &Path, card: &Card) -> Result<(), String> {
    let dir = root.join(CARD_DIR);
    fs::create_dir_all(&dir).map_err(|e| format!("无法创建卡片目录：{e}"))?;
    fs::write(dir.join(format!("{}.card.md", card.card_id)), render_card_file(card))
        .map_err(|e| format!("无法写入卡片文件：{e}"))
}

fn parse_card_file(text: &str) -> Option<(BTreeMap<String, String>, Vec<BTreeMap<String, String>>, String)> {
    let mut lines = text.lines();
    if lines.next()?.trim() != "---" { return None; }
    let mut scalars = BTreeMap::new();
    let mut sources: Vec<BTreeMap<String, String>> = Vec::new();
    let mut current: Option<BTreeMap<String, String>> = None;
    let mut body_start = 0usize;
    let mut offset = 0usize;
    let mut closed = false;
    for line in text.lines() {
        offset += line.len() + 1;
        if line.trim() == "---" && offset > 4 { body_start = offset; closed = true; break; }
        if line.starts_with("  - ") {
            if let Some(map) = current.take() { sources.push(map); }
            let mut map = BTreeMap::new();
            if let Some((key, value)) = line.trim_start_matches("  - ").split_once(':') {
                map.insert(key.trim().to_string(), yaml_unescape(value.trim().trim_matches('"')));
            }
            current = Some(map);
        } else if line.starts_with("    ") {
            if let (Some(map), Some((key, value))) = (current.as_mut(), line.trim().split_once(':')) {
                map.insert(key.trim().to_string(), yaml_unescape(value.trim().trim_matches('"')));
            }
        } else if let Some((key, value)) = line.split_once(':') {
            let key = key.trim();
            let value = value.trim();
            if key == "sources" || key == "entities" { continue; }
            if !value.is_empty() {
                scalars.insert(key.to_string(), yaml_unescape(value.trim_matches('"')));
            }
        }
    }
    if !closed { return None; }
    Some((scalars, sources, text[body_start..].trim_start_matches('\n').to_string()))
}

fn upsert_from_file(conn: &Connection, library_id: &str, card_id: &str, rel: &str, text: &str) -> Result<(), String> {
    let Some((scalars, sources, body)) = parse_card_file(text) else { return Ok(()); };
    let title = scalars.get("title").cloned().unwrap_or_default();
    if title.trim().is_empty() { return Ok(()); }
    let card_type = scalars.get("type").cloned().unwrap_or_else(|| "claim".into());
    if !CARD_TYPES.contains(&card_type.as_str()) { return Ok(()); }
    let qualifier = scalars.get("qualifier").cloned().unwrap_or_default();
    let status = scalars.get("status").cloned().unwrap_or_else(|| "active".into());
    let origin = scalars.get("origin").cloned().unwrap_or_else(|| "owner".into());
    let assertion = assertion_hash(&card_type, &title, &body, &qualifier);
    let content = digest(&[&card_type, &title, &body, &qualifier, &status]);
    let now = now_ms();
    conn.execute(
        "INSERT INTO kb_card (libraryId,cardId,relativeUri,cardType,subtype,title,body,qualifier,origin,status,assertionHash,contentHash,revision,createdAt,updatedAt)
         VALUES (?1,?2,?3,?4,?5,?6,?7,?8,?9,?10,?11,?12,0,?13,?13)
         ON CONFLICT(libraryId,cardId) DO UPDATE SET relativeUri=excluded.relativeUri,cardType=excluded.cardType,subtype=excluded.subtype,
           title=excluded.title,body=excluded.body,qualifier=excluded.qualifier,origin=excluded.origin,status=excluded.status,
           assertionHash=excluded.assertionHash,contentHash=excluded.contentHash,updatedAt=excluded.updatedAt
         WHERE kb_card.contentHash<>excluded.contentHash AND kb_card.status<>'retracted'",
        params![library_id, card_id, rel, card_type, scalars.get("subtype").cloned().unwrap_or_default(), title, body, qualifier, origin, status, assertion, content, now],
    ).map_err(|e| e.to_string())?;
    conn.execute("DELETE FROM kb_card_anchor WHERE libraryId=?1 AND cardId=?2", params![library_id, card_id]).map_err(|e| e.to_string())?;
    for source in sources {
        let note_rel = source.get("note").cloned().unwrap_or_default();
        let quote = source.get("quote").cloned().unwrap_or_default();
        if note_rel.is_empty() || quote.is_empty() { continue; }
        let note_id: Option<String> = conn.query_row(
            "SELECT noteId FROM knowledge_note_index WHERE libraryId=?1 AND relativeUri=?2",
            params![library_id, note_rel], |row| row.get(0)).optional().map_err(|e| e.to_string())?;
        if let Some(note_id) = note_id {
            let _ = insert_anchor(conn, library_id, card_id, &note_id, &quote);
        }
    }
    Ok(())
}

fn sync_files(conn: &Connection, library_id: &str) -> Result<(), String> {
    let source: Option<String> = conn.query_row("SELECT sourceRef FROM knowledge_library WHERE id=?1 AND enabled=1 AND sourceKind IN ('managed-directory','personal-memory')", [library_id], |row| row.get(0)).optional().map_err(|e| e.to_string())?;
    let Some(source) = source else { return Ok(()); };
    let dir = Path::new(&source).join(CARD_DIR);
    if !dir.is_dir() { return Ok(()); }
    let entries = fs::read_dir(&dir).map_err(|e| format!("卡片目录不可读取：{e}"))?;
    for entry in entries.flatten() {
        let path = entry.path();
        if path.extension().and_then(|v| v.to_str()) != Some("md") { continue; }
        let Some(stem) = path.file_stem().and_then(|v| v.to_str()) else { continue; };
        let Some(card_id) = stem.strip_suffix(".card") else { continue; };
        let Ok(text) = fs::read_to_string(&path) else { continue; };
        let rel = format!("{CARD_DIR}/{}", path.file_name().and_then(|v| v.to_str()).unwrap_or_default());
        upsert_from_file(conn, library_id, card_id, &rel, &text)?;
    }
    Ok(())
}

fn row_to_card(row: &rusqlite::Row<'_>) -> rusqlite::Result<Card> {
    Ok(Card {
        card_id: row.get(0)?, library_id: row.get(1)?, relative_uri: row.get(2)?,
        card_type: row.get(3)?, subtype: row.get(4)?, title: row.get(5)?, body: row.get(6)?,
        qualifier: row.get(7)?, origin: row.get(8)?, status: row.get(9)?, revision: row.get(10)?,
        created_at: row.get(11)?, updated_at: row.get(12)?,
        anchors: Vec::new(), entities: Vec::new(), hub_ids: Vec::new(),
    })
}

fn list_cards(conn: &Connection, library_id: &str) -> Result<Vec<Card>, String> {
    sync_files(conn, library_id)?;
    let mut stmt = conn.prepare("SELECT cardId,libraryId,relativeUri,cardType,subtype,title,body,qualifier,origin,status,revision,createdAt,updatedAt FROM kb_card WHERE libraryId=?1 AND status<>'retracted' ORDER BY createdAt,cardId").map_err(|e| e.to_string())?;
    let cards = stmt.query_map([library_id], row_to_card).map_err(|e| e.to_string())?.collect::<Result<Vec<_>, _>>().map_err(|e| e.to_string())?;
    hydrate(conn, cards)
}

fn get_card(conn: &Connection, library_id: &str, card_id: &str) -> Result<Card, String> {
    let card = conn.query_row("SELECT cardId,libraryId,relativeUri,cardType,subtype,title,body,qualifier,origin,status,revision,createdAt,updatedAt FROM kb_card WHERE libraryId=?1 AND cardId=?2", params![library_id, card_id], row_to_card)
        .map_err(|_| "KB_CARD_NOT_FOUND：卡片不存在".to_string())?;
    hydrate(conn, vec![card])?.into_iter().next().ok_or_else(|| "KB_CARD_NOT_FOUND：卡片不存在".to_string())
}

fn hydrate(conn: &Connection, mut cards: Vec<Card>) -> Result<Vec<Card>, String> {
    let Some(library_id) = cards.first().map(|card| card.library_id.clone()) else { return Ok(cards); };
    let mut anchors: BTreeMap<String, Vec<CardAnchor>> = BTreeMap::new();
    {
        let mut stmt = conn.prepare("SELECT cardId,anchorId,noteId,relativeUri,chunkOrdinal,quote,startByte,endByte,sourceHash,status FROM kb_card_anchor WHERE libraryId=?1 ORDER BY chunkOrdinal").map_err(|e| e.to_string())?;
        let rows = stmt.query_map([&library_id], |row| Ok((
            row.get::<_, String>(0)?, row.get::<_, String>(1)?, row.get::<_, String>(2)?, row.get::<_, String>(3)?,
            row.get::<_, i64>(4)?, row.get::<_, String>(5)?, row.get::<_, i64>(6)?, row.get::<_, i64>(7)?,
            row.get::<_, String>(8)?, row.get::<_, String>(9)?,
        ))).map_err(|e| e.to_string())?;
        for row in rows {
            let (card_id, anchor_id, note_id, relative_uri, chunk_ordinal, quote, start_byte, end_byte, source_hash, status) = row.map_err(|e| e.to_string())?;
            anchors.entry(card_id).or_default().push(CardAnchor { anchor_id, note_id, relative_uri, chunk_ordinal, quote, start_byte, end_byte, source_hash, status });
        }
    }
    let mut entities: BTreeMap<String, Vec<String>> = BTreeMap::new();
    {
        let mut stmt = conn.prepare("SELECT cardId,entityLabel FROM kb_card_entity WHERE libraryId=?1 ORDER BY entityLabel").map_err(|e| e.to_string())?;
        let rows = stmt.query_map([&library_id], |row| Ok((row.get::<_, String>(0)?, row.get::<_, String>(1)?))).map_err(|e| e.to_string())?;
        for row in rows { let (card_id, label) = row.map_err(|e| e.to_string())?; entities.entry(card_id).or_default().push(label); }
    }
    let mut hubs: BTreeMap<String, Vec<String>> = BTreeMap::new();
    {
        let mut stmt = conn.prepare("SELECT cardId,hubCardId FROM kb_card_hub WHERE libraryId=?1").map_err(|e| e.to_string())?;
        let rows = stmt.query_map([&library_id], |row| Ok((row.get::<_, String>(0)?, row.get::<_, String>(1)?))).map_err(|e| e.to_string())?;
        for row in rows { let (card_id, hub_id) = row.map_err(|e| e.to_string())?; hubs.entry(card_id).or_default().push(hub_id); }
    }
    for card in &mut cards {
        card.anchors = anchors.remove(&card.card_id).unwrap_or_default();
        card.entities = entities.remove(&card.card_id).unwrap_or_default();
        card.hub_ids = hubs.remove(&card.card_id).unwrap_or_default();
    }
    Ok(cards)
}

fn links(conn: &Connection, library_id: &str) -> Result<Vec<CardLink>, String> {
    let mut stmt = conn.prepare("SELECT linkId,fromCardId,predicate,toCardId,rationale,scope,hubCardId,status FROM kb_card_link WHERE libraryId=?1 AND status<>'revoked' ORDER BY createdAt").map_err(|e| e.to_string())?;
    let rows = stmt.query_map([library_id], |row| Ok(CardLink {
        link_id: row.get(0)?, from_card_id: row.get(1)?, predicate: row.get(2)?, to_card_id: row.get(3)?,
        rationale: row.get(4)?, scope: row.get(5)?, hub_card_id: row.get(6)?, status: row.get(7)?,
    })).map_err(|e| e.to_string())?;
    rows.collect::<Result<Vec<_>, _>>().map_err(|e| e.to_string())
}

pub fn graph(conn: &Connection, library_id: &str, project_id: Option<&str>) -> Result<CardGraph, String> {
    ensure_schema(conn)?;
    ensure_access(conn, library_id, project_id)?;
    let mut cards = list_cards(conn, library_id)?;
    let mut links = links(conn, library_id)?;
    if project_id.is_some() {
        cards.retain(|card| matches!(card.status.as_str(), "active" | "stale" | "superseded"));
        links.retain(|link| link.status == "asserted");
    }
    let visible: BTreeSet<&str> = cards.iter().map(|card| card.card_id.as_str()).collect();
    links.retain(|link| visible.contains(link.from_card_id.as_str()) && visible.contains(link.to_card_id.as_str()));
    let hubs = cards.iter().filter(|card| matches!(card.card_type.as_str(), "method" | "concept")).map(|card| card.card_id.clone()).collect();
    Ok(CardGraph { cards, links, hubs })
}

fn valid_card_type(value: &str) -> bool { CARD_TYPES.contains(&value) }

fn root_path(conn: &Connection, library_id: &str) -> Result<PathBuf, String> {
    let source: String = conn.query_row("SELECT sourceRef FROM knowledge_library WHERE id=?1 AND enabled=1", [library_id], |row| row.get(0)).map_err(|_| "知识库不存在或未启用".to_string())?;
    Ok(PathBuf::from(source))
}

pub fn create(conn: &Connection, library_id: &str, input: CardInput) -> Result<Card, String> {
    ensure_schema(conn)?;
    ensure_access(conn, library_id, None)?;
    if !valid_card_type(&input.card_type) { return Err("KB_CARD_TYPE：未知卡片类型".into()); }
    if input.title.trim().is_empty() || input.title.chars().count() > 60 { return Err("KB_CARD_TITLE：标题需 1–60 字".into()); }
    if input.body.trim().is_empty() || input.body.chars().count() > MAX_BODY { return Err("KB_CARD_BODY：正文需 1–800 字".into()); }
    let tx = conn.unchecked_transaction().map_err(|e| e.to_string())?;
    let card_id = format!("c_{}", new_id("card"));
    let rel = card_file_rel(&card_id);
    let now = now_ms();
    let assertion = assertion_hash(&input.card_type, &input.title, &input.body, &input.qualifier);
    let content = digest(&[&input.card_type, &input.title, &input.body, &input.qualifier, "active"]);
    conn.execute(
        "INSERT INTO kb_card (libraryId,cardId,relativeUri,cardType,subtype,title,body,qualifier,origin,status,assertionHash,contentHash,revision,createdAt,updatedAt)
         VALUES (?1,?2,?3,?4,?5,?6,?7,?8,'owner','active',?9,?10,0,?11,?11)",
        params![library_id, card_id, rel, input.card_type, input.subtype, input.title, input.body, input.qualifier, assertion, content, now],
    ).map_err(|e| e.to_string())?;
    let mut anchors = Vec::new();
    if !input.note_id.is_empty() && !input.quote.trim().is_empty() {
        anchors.push(insert_anchor(&tx, library_id, &card_id, &input.note_id, input.quote.trim())?);
    }
    for entity in input.entities.iter().map(|v| v.trim()).filter(|v| !v.is_empty()) {
        tx.execute("INSERT OR IGNORE INTO kb_card_entity (libraryId,cardId,entityKey,entityLabel,status,createdAt) VALUES (?1,?2,?3,?3,'accepted',?4)",
            params![library_id, card_id, entity.to_lowercase(), now]).map_err(|e| e.to_string())?;
    }
    if let Some(hub) = input.hub_card_id.clone() {
        if !hub.is_empty() { tx.execute("INSERT OR IGNORE INTO kb_card_hub (libraryId,hubCardId,cardId,addedBy,createdAt) VALUES (?1,?2,?3,'owner',?4)", params![library_id, hub, card_id, now]).map_err(|e| e.to_string())?; }
    }
    tx.commit().map_err(|e| e.to_string())?;
    let mut card = Card { card_id, library_id: library_id.to_string(), relative_uri: rel, card_type: input.card_type, subtype: input.subtype, title: input.title, body: input.body, qualifier: input.qualifier, origin: "owner".into(), status: "active".into(), revision: 0, created_at: now, updated_at: now, anchors, entities: input.entities, hub_ids: Vec::new() };
    card.hub_ids = input.hub_card_id.into_iter().filter(|v| !v.is_empty()).collect();
    if !cfg!(test) { if let Ok(root) = root_path(conn, library_id) { let _ = write_card_file(&root, &card); } }
    Ok(card)
}

pub fn update(conn: &Connection, library_id: &str, card_id: &str, input: CardInput, expected_revision: i64) -> Result<Card, String> {
    ensure_schema(conn)?;
    ensure_access(conn, library_id, None)?;
    let (current_revision, current_status): (i64, String) = conn.query_row(
        "SELECT revision,status FROM kb_card WHERE libraryId=?1 AND cardId=?2", params![library_id, card_id], |row| Ok((row.get(0)?, row.get(1)?)))
        .map_err(|_| "KB_CARD_NOT_FOUND：卡片不存在".to_string())?;
    if current_revision != expected_revision { return Err("KB_CARD_CONFLICT：卡片已被修改".into()); }
    if current_status == "retracted" { return Err("KB_CARD_RETRACTED：卡片已撤回".into()); }
    if !valid_card_type(&input.card_type) { return Err("KB_CARD_TYPE：未知卡片类型".into()); }
    if input.title.trim().is_empty() || input.title.chars().count() > 60 { return Err("KB_CARD_TITLE：标题需 1–60 字".into()); }
    if input.body.trim().is_empty() || input.body.chars().count() > MAX_BODY { return Err("KB_CARD_BODY：正文需 1–800 字".into()); }
    let assertion = assertion_hash(&input.card_type, &input.title, &input.body, &input.qualifier);
    let content = digest(&[&input.card_type, &input.title, &input.body, &input.qualifier, &current_status]);
    conn.execute(
        "UPDATE kb_card SET cardType=?3,subtype=?4,title=?5,body=?6,qualifier=?7,assertionHash=?8,contentHash=?9,revision=revision+1,updatedAt=?10 WHERE libraryId=?1 AND cardId=?2",
        params![library_id, card_id, input.card_type, input.subtype, input.title, input.body, input.qualifier, assertion, content, now_ms()],
    ).map_err(|e| e.to_string())?;
    let card = get_card(conn, library_id, card_id)?;
    if !cfg!(test) { if let Ok(root) = root_path(conn, library_id) { let _ = write_card_file(&root, &card); } }
    Ok(card)
}

pub fn set_status(conn: &Connection, library_id: &str, card_id: &str, status: &str) -> Result<(), String> {
    ensure_schema(conn)?;
    ensure_access(conn, library_id, None)?;
    if !matches!(status, "active" | "proposed" | "stale" | "superseded" | "retracted" | "draft") { return Err("KB_CARD_STATUS：未知状态".into()); }
    let changed = conn.execute("UPDATE kb_card SET status=?3,revision=revision+1,updatedAt=?4 WHERE libraryId=?1 AND cardId=?2", params![library_id, card_id, status, now_ms()]).map_err(|e| e.to_string())?;
    if changed == 0 { return Err("KB_CARD_NOT_FOUND：卡片不存在".into()); }
    if !cfg!(test) {
        if let Ok(card) = get_card(conn, library_id, card_id) {
            if let Ok(root) = root_path(conn, library_id) { let _ = write_card_file(&root, &card); }
        }
    }
    Ok(())
}

pub fn create_link(conn: &Connection, library_id: &str, from: &str, predicate: &str, to: &str, rationale: &str, hub: Option<&str>) -> Result<CardLink, String> {
    ensure_schema(conn)?;
    ensure_access(conn, library_id, None)?;
    if !PREDICATES.contains(&predicate) { return Err("KB_CARD_PREDICATE：未知关系谓词".into()); }
    if rationale.trim().is_empty() { return Err("KB_CARD_RATIONALE：必须说明为什么连接".into()); }
    let note_of = |card_id: &str| -> Result<Option<String>, String> {
        conn.query_row("SELECT noteId FROM kb_card_anchor WHERE libraryId=?1 AND cardId=?2 LIMIT 1", params![library_id, card_id], |row| row.get::<_, String>(0))
            .optional().map_err(|e| e.to_string())
    };
    let from_note = note_of(from)?;
    let to_note = note_of(to)?;
    let cross = matches!((&from_note, &to_note), (Some(left), Some(right)) if left != right);
    if cross && !matches!(predicate, "contradicts" | "rebuts") {
        let Some(hub) = hub.filter(|v| !v.is_empty()) else { return Err("KB_CARD_HUB_REQUIRED：跨文档关系必须指定枢纽卡".into()); };
        let belongs = |card_id: &str| -> Result<bool, String> {
            let count: i64 = conn.query_row("SELECT COUNT(*) FROM kb_card_hub WHERE libraryId=?1 AND hubCardId=?2 AND cardId=?3", params![library_id, hub, card_id], |row| row.get(0)).map_err(|e| e.to_string())?;
            Ok(count > 0)
        };
        if !belongs(from)? || !belongs(to)? { return Err("KB_CARD_HUB_MISMATCH：两端卡片必须同属该枢纽".into()); }
    }
    let link = CardLink {
        link_id: new_id("link"), from_card_id: from.to_string(), predicate: predicate.to_string(), to_card_id: to.to_string(),
        rationale: rationale.trim().to_string(), scope: if cross { "bridge".into() } else { "intra".into() },
        hub_card_id: hub.map(|v| v.to_string()), status: if cross { "proposed".into() } else { "asserted".into() },
    };
    conn.execute(
        "INSERT INTO kb_card_link (linkId,libraryId,fromCardId,predicate,toCardId,rationale,scope,hubCardId,origin,status,createdAt,updatedAt)
         VALUES (?1,?2,?3,?4,?5,?6,?7,?8,'owner',?9,?10,?10)
         ON CONFLICT(libraryId,fromCardId,predicate,toCardId) DO UPDATE SET rationale=excluded.rationale,scope=excluded.scope,hubCardId=excluded.hubCardId,status=excluded.status,updatedAt=excluded.updatedAt",
        params![link.link_id, library_id, link.from_card_id, link.predicate, link.to_card_id, link.rationale, link.scope, link.hub_card_id, link.status, now_ms()],
    ).map_err(|e| e.to_string())?;
    Ok(link)
}

pub fn set_hub_member(conn: &Connection, library_id: &str, hub_id: &str, card_id: &str, member: bool) -> Result<(), String> {
    ensure_schema(conn)?;
    ensure_access(conn, library_id, None)?;
    let hub_type: String = conn.query_row("SELECT cardType FROM kb_card WHERE libraryId=?1 AND cardId=?2", params![library_id, hub_id], |row| row.get(0))
        .map_err(|_| "KB_CARD_HUB_NOT_FOUND：枢纽卡不存在".to_string())?;
    if !matches!(hub_type.as_str(), "method" | "concept") { return Err("KB_CARD_HUB_TYPE：只有方法卡或概念卡可作枢纽".into()); }
    if hub_id == card_id { return Err("KB_CARD_HUB_SELF：枢纽不能包含自身".into()); }
    if member {
        conn.execute("INSERT OR IGNORE INTO kb_card_hub (libraryId,hubCardId,cardId,addedBy,createdAt) VALUES (?1,?2,?3,'owner',?4)", params![library_id, hub_id, card_id, now_ms()]).map_err(|e| e.to_string())?;
    } else {
        conn.execute("DELETE FROM kb_card_hub WHERE libraryId=?1 AND hubCardId=?2 AND cardId=?3", params![library_id, hub_id, card_id]).map_err(|e| e.to_string())?;
        // 保留悬挂桥接证据，但把失去枢纽的跨文档断言降级为待复核。
        conn.execute("UPDATE kb_card_link SET status='proposed',updatedAt=?4 WHERE libraryId=?1 AND hubCardId=?2 AND (fromCardId=?3 OR toCardId=?3) AND scope='bridge'", params![library_id, hub_id, card_id, now_ms()]).map_err(|e| e.to_string())?;
    }
    Ok(())
}

pub fn hub_members(conn: &Connection, library_id: &str, hub_id: &str) -> Result<Vec<Card>, String> {
    ensure_schema(conn)?;
    ensure_access(conn, library_id, None)?;
    let cards = list_cards(conn, library_id)?;
    let member_ids: BTreeSet<String> = cards.iter().filter(|card| card.hub_ids.iter().any(|id| id == hub_id)).map(|card| card.card_id.clone()).collect();
    Ok(cards.into_iter().filter(|card| member_ids.contains(&card.card_id)).collect())
}

#[tauri::command]
pub fn kb_cards_graph(library_id: String, project_id: Option<String>) -> Result<CardGraph, String> {
    let conn = db::knowledge_connection()?;
    graph(&conn, &library_id, project_id.as_deref())
}

#[tauri::command]
pub fn kb_card_create(library_id: String, input: CardInput) -> Result<Card, String> {
    let conn = db::knowledge_connection()?;
    create(&conn, &library_id, input)
}

#[tauri::command]
pub fn kb_card_update(library_id: String, card_id: String, input: CardInput, expected_revision: i64) -> Result<Card, String> {
    let conn = db::knowledge_connection()?;
    update(&conn, &library_id, &card_id, input, expected_revision)
}

#[tauri::command]
pub fn kb_card_set_status(library_id: String, card_id: String, status: String) -> Result<(), String> {
    let conn = db::knowledge_connection()?;
    set_status(&conn, &library_id, &card_id, &status)
}

#[tauri::command]
pub fn kb_card_link(library_id: String, from_card_id: String, predicate: String, to_card_id: String, rationale: String, hub_card_id: Option<String>) -> Result<CardLink, String> {
    let conn = db::knowledge_connection()?;
    create_link(&conn, &library_id, &from_card_id, &predicate, &to_card_id, &rationale, hub_card_id.as_deref())
}

#[tauri::command]
pub fn kb_card_hub_set(library_id: String, hub_card_id: String, card_id: String, member: bool) -> Result<(), String> {
    let conn = db::knowledge_connection()?;
    set_hub_member(&conn, &library_id, &hub_card_id, &card_id, member)
}

#[tauri::command]
pub fn kb_card_hub_members(library_id: String, hub_card_id: String) -> Result<Vec<Card>, String> {
    let conn = db::knowledge_connection()?;
    hub_members(&conn, &library_id, &hub_card_id)
}

#[tauri::command]
pub fn kb_card_review_queue(library_id: String) -> Result<Vec<Card>, String> {
    let conn = db::knowledge_connection()?;
    ensure_schema(&conn)?;
    ensure_access(&conn, &library_id, None)?;
    let cards = list_cards(&conn, &library_id)?;
    Ok(cards.into_iter().filter(|card| card.status == "proposed").collect())
}

#[cfg(test)]
mod tests {
    use super::*;
    fn conn() -> Connection {
        let conn = Connection::open_in_memory().unwrap();
        conn.execute_batch(
            "CREATE TABLE knowledge_library(id TEXT PRIMARY KEY,name TEXT,sourceKind TEXT,sourceRef TEXT,revision INTEGER,enabled INTEGER,createdAt INTEGER,icon TEXT,iconColor TEXT);
             CREATE TABLE knowledge_note_index(libraryId TEXT,noteId TEXT,title TEXT,relativeUri TEXT,contentHash TEXT,updatedAt INTEGER,PRIMARY KEY(libraryId,noteId));
             CREATE TABLE kb_chunk(chunkKey INTEGER PRIMARY KEY,libraryId TEXT,noteId TEXT,relativeUri TEXT,parseGeneration TEXT,sourceHash TEXT,ordinal INTEGER,kind TEXT,startByte INTEGER,endByte INTEGER,text TEXT,title TEXT,heading TEXT,startLine INTEGER,endLine INTEGER);
             CREATE TABLE project_library_grant(projectId TEXT,libraryId TEXT,readAllowed INTEGER,updatedAt INTEGER,actor TEXT,revision INTEGER NOT NULL DEFAULT 0,PRIMARY KEY(projectId,libraryId));",
        ).unwrap();
        conn.execute("INSERT INTO knowledge_library VALUES('lib','L','managed-directory','C:/tmp',0,1,0,NULL,NULL)", []).unwrap();
        conn.execute("INSERT INTO knowledge_library VALUES('lib2','L2','managed-directory','C:/tmp2',0,1,0,NULL,NULL)", []).unwrap();
        conn.execute("INSERT INTO knowledge_note_index VALUES('lib','n1','A','a.md','h1',0)", []).unwrap();
        conn.execute("INSERT INTO knowledge_note_index VALUES('lib','n2','B','b.md','h2',0)", []).unwrap();
        conn.execute("INSERT INTO kb_chunk VALUES(1,'lib','n1','a.md','g1','h1',0,'body',0,60,'第一段包含一个可以独立检验的断言，用来验证锚点。','A','',1,1)", []).unwrap();
        conn.execute("INSERT INTO kb_chunk VALUES(2,'lib','n2','b.md','g1','h2',0,'body',0,60,'第二篇文档给出另一个不同的案例说明，用来验证桥接。','B','',1,1)", []).unwrap();
        conn
    }
    fn input(card_type: &str, title: &str, note: &str, quote: &str) -> CardInput {
        CardInput { card_type: card_type.into(), subtype: String::new(), title: title.into(), body: "这是一段足够长的卡片正文，用于测试卡片模型。".into(), qualifier: String::new(), note_id: note.into(), relative_uri: String::new(), quote: quote.into(), entities: vec!["测试实体".into()], hub_card_id: None }
    }
    #[test]
    fn anchor_must_match_quote() {
        let conn = conn();
        let bad = create(&conn, "lib", input("claim", "标题一", "n1", "不存在的引文内容")).unwrap_err();
        assert!(bad.contains("ANCHOR_NOT_FOUND"));
        let card = create(&conn, "lib", input("claim", "标题一", "n1", "可以独立检验的断言")).unwrap();
        assert_eq!(card.anchors.len(), 1);
        assert_eq!(card.anchors[0].relative_uri, "a.md");
    }
    #[test]
    fn cross_document_requires_hub() {
        let conn = conn();
        let hub = create(&conn, "lib", CardInput { card_type: "method".into(), subtype: String::new(), title: "方法枢纽".into(), body: "一段足够长的方法说明正文，用于测试枢纽。".into(), qualifier: String::new(), note_id: "n1".into(), relative_uri: String::new(), quote: "可以独立检验的断言".into(), entities: vec![], hub_card_id: None }).unwrap();
        let a = create(&conn, "lib", input("claim", "主张甲", "n1", "可以独立检验的断言")).unwrap();
        let b = create(&conn, "lib", input("case", "案例乙", "n2", "另一个不同的案例")).unwrap();
        let err = create_link(&conn, "lib", &a.card_id, "uses_method", &b.card_id, "跨文档未指定枢纽", None).unwrap_err();
        assert!(err.contains("HUB_REQUIRED"));
        conn.execute("INSERT INTO kb_card_hub VALUES('lib',?1,?2,'owner',0)", params![hub.card_id, a.card_id]).unwrap();
        conn.execute("INSERT INTO kb_card_hub VALUES('lib',?1,?2,'owner',0)", params![hub.card_id, b.card_id]).unwrap();
        let link = create_link(&conn, "lib", &a.card_id, "uses_method", &b.card_id, "经方法枢纽解释", Some(&hub.card_id)).unwrap();
        assert_eq!(link.scope, "bridge");
        assert_eq!(link.status, "proposed");
    }
    #[test]
    fn contradiction_is_allowed_across_documents() {
        let conn = conn();
        let a = create(&conn, "lib", input("claim", "主张甲", "n1", "可以独立检验的断言")).unwrap();
        let b = create(&conn, "lib", input("claim", "主张乙", "n2", "另一个不同的案例")).unwrap();
        let link = create_link(&conn, "lib", &a.card_id, "contradicts", &b.card_id, "两者结论相反", None).unwrap();
        assert_eq!(link.scope, "bridge");
    }
    #[test]
    fn project_without_grant_is_denied() {
        let conn = conn();
        let err = graph(&conn, "lib", Some("p1")).unwrap_err();
        assert!(err.contains("KB_ACCESS_DENIED"));
    }
}
