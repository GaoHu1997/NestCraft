//! CR-071：平台会话的完整历史、预算与派生摘要。
//! 原 message 是事实来源；此模块只改变发送投影，不提升历史授权、不读取凭据。

use super::platform_agent::{ChatMsg, ToolCall};
use crate::models::SessionMeta;
use rusqlite::{params, Connection, OptionalExtension};
use serde::{Deserialize, Serialize};
use serde_json::{json, Value};
use sha2::{Digest, Sha256};
use std::collections::{BTreeMap, BTreeSet};

pub(crate) const RECENT_TURNS: usize = 4;
pub(crate) const MAX_SUMMARY_BYTES: usize = 4096;
pub(crate) const MAX_PAGE_BYTES: usize = 4096;
pub(crate) const MAX_SUMMARY_REQUESTS: usize = 4;
pub(crate) const CONTEXT_TOOLS: [&str; 4] = [
    "context_status",
    "search_context",
    "read_context",
    "compress_context",
];

pub(crate) fn hash(text: &str) -> String {
    format!("sha256:{:x}", Sha256::digest(text.as_bytes()))
}

pub(crate) fn migrate(conn: &Connection) -> Result<(), String> {
    conn.execute_batch(
        "CREATE TABLE IF NOT EXISTS session_context_state (
            sessionId TEXT PRIMARY KEY REFERENCES session(id) ON DELETE CASCADE,
            revision INTEGER NOT NULL DEFAULT 0 CHECK(revision>=0), updatedAt INTEGER NOT NULL
         );
         CREATE TABLE IF NOT EXISTS session_context_block (
            id TEXT PRIMARY KEY, sessionId TEXT NOT NULL REFERENCES session(id) ON DELETE CASCADE,
            sourceIdsJson TEXT NOT NULL, sourceHash TEXT NOT NULL, summaryJson TEXT NOT NULL,
            level INTEGER NOT NULL CHECK(level BETWEEN 1 AND 3), parentIdsJson TEXT NOT NULL,
            scopeHash TEXT NOT NULL, modelId TEXT NOT NULL,
            status TEXT NOT NULL CHECK(status IN ('active','superseded')), createdAt INTEGER NOT NULL
         );
         CREATE INDEX IF NOT EXISTS idx_context_block_session
            ON session_context_block(sessionId,status,createdAt,id);
         CREATE TABLE IF NOT EXISTS session_context_turn (
            userMessageId TEXT PRIMARY KEY REFERENCES message(id) ON DELETE CASCADE,
            sessionId TEXT NOT NULL REFERENCES session(id) ON DELETE CASCADE,
            transcriptJson TEXT NOT NULL, scopeHash TEXT NOT NULL, sourceHash TEXT NOT NULL DEFAULT '', createdAt INTEGER NOT NULL
         );
         CREATE TABLE IF NOT EXISTS session_context_scope_transition (
            sessionId TEXT NOT NULL REFERENCES session(id) ON DELETE CASCADE,
            fromHash TEXT NOT NULL,toHash TEXT NOT NULL,
            userMessageId TEXT NOT NULL REFERENCES message(id) ON DELETE CASCADE,
            operationHash TEXT NOT NULL,receiptHash TEXT NOT NULL,createdAt INTEGER NOT NULL,
            PRIMARY KEY(sessionId,fromHash)
         );
         CREATE UNIQUE INDEX IF NOT EXISTS idx_scope_transition_operation
            ON session_context_scope_transition(sessionId,operationHash);",
    ).map_err(|e| e.to_string())?;
    let has_hash:i64=conn.query_row("SELECT COUNT(*) FROM pragma_table_info('session_context_turn') WHERE name='sourceHash'",[],|r|r.get(0)).map_err(|e|e.to_string())?;
    if has_hash == 0 {
        conn.execute_batch(
            "ALTER TABLE session_context_turn ADD COLUMN sourceHash TEXT NOT NULL DEFAULT ''; ",
        )
        .map_err(|e| e.to_string())?;
    }
    let has_management:i64=conn.query_row("SELECT COUNT(*) FROM pragma_table_info('session_context_scope_transition') WHERE name='managementJson'",[],|r|r.get(0)).map_err(|e|e.to_string())?;
    if has_management == 0 {
        conn.execute_batch(
            "ALTER TABLE session_context_scope_transition ADD COLUMN managementJson TEXT;",
        )
        .map_err(|e| e.to_string())?;
    }
    crate::commands::platform_turn_lifecycle::migrate(conn)?;
    Ok(())
}

#[derive(Clone, Debug)]
pub(crate) struct ContextBudget {
    pub window: usize,
    pub max_output: Option<usize>,
    pub unknown: bool,
}

impl ContextBudget {
    pub fn from_model(window: Option<i64>, output: Option<i64>) -> Self {
        Self {
            window: window
                .filter(|n| *n > 0)
                .map(|n| n as usize)
                .unwrap_or(32768),
            max_output: output.filter(|n| *n > 0).map(|n| n as usize),
            unknown: window.filter(|n| *n > 0).is_none(),
        }
    }

    pub fn load(conn: &Connection, provider: &str, model: &str) -> Result<Self, String> {
        if provider == crate::commands::model_routing::ROUTE_PROVIDER_ID {
            let providers = crate::commands::providers::load_providers_inner(conn)?;
            let real = crate::commands::model_route::model_candidates_from(&providers);
            let route = crate::commands::model_routing::candidates(conn, &real)?
                .into_iter()
                .find(|candidate| candidate.model_id == model)
                .ok_or("路由组不可用或没有上下文兼容成员")?;
            return Ok(Self::from_model(route.context_window, route.max_tokens));
        }
        let (window, output) = conn
            .query_row(
                "SELECT contextWindow,maxTokens FROM model WHERE providerId=?1 AND modelId=?2",
                params![provider, model],
                |r| Ok((r.get::<_, Option<i64>>(0)?, r.get::<_, Option<i64>>(1)?)),
            )
            .map_err(|_| "模型上下文配置不存在".to_string())?;
        Ok(Self::from_model(window, output))
    }

    pub fn output(body: &Value) -> usize {
        body.get("max_completion_tokens")
            .or_else(|| body.get("max_tokens"))
            .and_then(Value::as_u64)
            .unwrap_or(4096) as usize
    }

    pub fn estimated_input(body: &Value) -> usize {
        body.to_string().len().saturating_add(256)
    }

    pub fn check(&self, body: &Value) -> Result<(), String> {
        let output = Self::output(body);
        if self.max_output.is_some_and(|max| output > max) {
            return Err("CONTEXT_OUTPUT_LIMIT：所选档位超过模型最大输出".into());
        }
        if Self::estimated_input(body).saturating_add(output) > self.window {
            return Err("CONTEXT_BUDGET_EXCEEDED：请减少本次引用或新建会话".into());
        }
        Ok(())
    }

    pub fn pressure(&self, body: &Value, percent: usize) -> bool {
        let input = Self::estimated_input(body);
        let available = self.window.saturating_sub(Self::output(body));
        input.saturating_mul(100) > available.saturating_mul(percent)
    }
}

#[derive(Clone, Debug)]
pub(crate) struct ScopeStamp {
    pub session_id: String,
    pub project_id: Option<String>,
    pub value: String,
}

pub(crate) fn scope_stamp(conn: &Connection, session: &SessionMeta) -> Result<ScopeStamp, String> {
    scope_stamp_with_revision(conn, session, None)
}

/// Only the platform host uses an override to prove that one known write changed
/// exactly its content revision and no authority, root, identity or other source.
pub(crate) fn scope_stamp_with_revision(
    conn: &Connection,
    session: &SessionMeta,
    revision: Option<(&str, i64)>,
) -> Result<ScopeStamp, String> {
    let seed = scope_source(conn, session, revision)?;
    Ok(ScopeStamp {
        session_id: session.id.clone(),
        project_id: session.project_id.clone(),
        value: scope_value(&seed, scope_rule(conn, session)?),
    })
}

fn directory_overlap(left: &str, right: &str) -> bool {
    let clean = |path: &str| {
        path.replace('\\', "/")
            .trim_start_matches("//?/")
            .trim_end_matches('/')
            .to_lowercase()
    };
    let left = clean(left);
    let right = clean(right);
    !left.is_empty()
        && !right.is_empty()
        && (left == right
            || left.starts_with(&format!("{right}/"))
            || right.starts_with(&format!("{left}/")))
}

pub(super) fn scope_value(seed: &Value, rule: u8) -> String {
    if rule == 1 {
        return hash(&seed.to_string());
    }
    let mut current = seed.clone();
    let project = seed["project"].as_str();
    let grants: Vec<_> = seed["allGrants"]
        .as_array()
        .into_iter()
        .flatten()
        .filter(|r| r[0].as_str() == project && project.is_some())
        .cloned()
        .collect();
    let libraries: BTreeSet<_> = grants.iter().filter_map(|r| r[1].as_str()).collect();
    current["allGrants"] = json!(grants);
    current["grants"] = json!(seed["grants"]
        .as_array()
        .into_iter()
        .flatten()
        .filter(|r| libraries.contains(r[0].as_str().unwrap_or(""))
            || seed["root"].as_str().is_some_and(|root| r[1]
                .as_str()
                .is_some_and(|source| directory_overlap(root, source))))
        .collect::<Vec<_>>());
    current["roots"] = json!(seed["roots"]
        .as_array()
        .into_iter()
        .flatten()
        .filter(|r| r[0].as_str() == project && project.is_some())
        .collect::<Vec<_>>());
    hash(&json!({"sourceRule":"context-bound-sources-v2","source":current}).to_string())
}

/// Version activation is a host-only edge for one unchanged full source seed.
/// Its presence is insufficient: validate the archived hashes and identity.
pub(super) fn scope_rule(conn: &Connection, session: &SessionMeta) -> Result<u8, String> {
    let mut stmt=conn.prepare("SELECT fromHash,toHash,userMessageId,operationHash,receiptHash,managementJson FROM session_context_scope_transition WHERE sessionId=?1 AND managementJson IS NOT NULL ORDER BY rowid LIMIT 257").map_err(|e|e.to_string())?;
    let rows = stmt
        .query_map([&session.id], |r| {
            Ok((
                r.get::<_, String>(0)?,
                r.get::<_, String>(1)?,
                r.get::<_, String>(2)?,
                r.get::<_, String>(3)?,
                r.get::<_, String>(4)?,
                r.get::<_, String>(5)?,
            ))
        })
        .map_err(|e| e.to_string())?;
    for row in rows {
        let (from, to, user, operation, receipt, raw) = row.map_err(|e| e.to_string())?;
        if raw.len() > 2 * 1024 * 1024 {
            return Err("CONTEXT_SOURCE_CHANGED：来源转换超出预算".into());
        }
        let m: ManagementTransition =
            serde_json::from_str(&raw).map_err(|_| "CONTEXT_SOURCE_CHANGED：来源转换记录损坏")?;
        if m.tool != "scope_projection" {
            continue;
        }
        if m.scope_rule != 1
            || m.before["session"] != session.id
            || m.before["project"] != json!(session.project_id)
            || management_expected_after(&m)? != m.after
            || scope_value(&m.before, 1) != from
            || scope_value(&m.after, 2) != to
            || hash(&m.result.to_string()) != receipt
            || management_operation_hash(&user, &m, &receipt) != operation
        {
            return Err("CONTEXT_SOURCE_CHANGED：来源投影版本记录不能核验".into());
        }
        let belongs: bool = conn
            .query_row(
                "SELECT EXISTS(SELECT 1 FROM message WHERE id=?1 AND sessionId=?2 AND role='user')",
                params![user, session.id],
                |r| r.get(0),
            )
            .map_err(|e| e.to_string())?;
        if !belongs {
            return Err("CONTEXT_SOURCE_CHANGED：来源投影缺少本会话接纳轮次".into());
        }
        return Ok(2);
    }
    Ok(1)
}

pub(super) fn activate_scoped_sources(
    conn: &Connection,
    session: &SessionMeta,
    before: &ScopeStamp,
    user: &str,
) -> Result<ScopeStamp, String> {
    if before.session_id != session.id || before.project_id != session.project_id {
        return Err("CONTEXT_SCOPE_CHANGED：来源迁移会话绑定不符".into());
    }
    let belongs: bool = conn
        .query_row(
            "SELECT EXISTS(SELECT 1 FROM message WHERE id=?1 AND sessionId=?2 AND role='user')",
            params![user, session.id],
            |r| r.get(0),
        )
        .map_err(|e| e.to_string())?;
    if !belongs {
        return Err("CONTEXT_SOURCE_CHANGED：来源迁移缺少本会话接纳轮次".into());
    }
    if scope_rule(conn, session)? == 2 {
        return scope_stamp(conn, session);
    }
    let seed = scope_source(conn, session, None)?;
    if scope_value(&seed, 1) != before.value {
        return Err("CONTEXT_SOURCE_CHANGED：迁移前原完整来源已改变".into());
    }
    let args = json!({"sourceRule":"context-bound-sources-v2"});
    let m = ManagementTransition {
        version: 1,
        scope_rule: 1,
        tool: "scope_projection".into(),
        call_id: "__host_scope_projection__".into(),
        args: args.clone(),
        result: args,
        before: seed.clone(),
        after: seed.clone(),
        journal_hash: management_journal_hash(
            "scope_projection",
            &json!({"sourceRule":"context-bound-sources-v2"}),
        ),
        requested_root: None,
    };
    let value = scope_value(&seed, 2);
    let receipt = hash(&m.result.to_string());
    conn.execute("INSERT INTO session_context_scope_transition(sessionId,fromHash,toHash,userMessageId,operationHash,receiptHash,createdAt,managementJson) VALUES(?1,?2,?3,?4,?5,?6,?7,?8)",
        params![session.id,before.value,value,user,management_operation_hash(user,&m,&receipt),receipt,crate::models::now_ms(),serde_json::to_string(&m).map_err(|e|e.to_string())?]).map_err(|e|e.to_string())?;
    Ok(ScopeStamp {
        session_id: session.id.clone(),
        project_id: session.project_id.clone(),
        value,
    })
}

/// Preserve the original scope-hash algorithm; the host may inspect its exact
/// seed to prove a narrowly specified management change without rewriting it.
pub(super) fn scope_source(
    conn: &Connection,
    session: &SessionMeta,
    revision: Option<(&str, i64)>,
) -> Result<Value, String> {
    let (project, feature, source, role): (Option<String>, Option<String>, Option<String>, String) =
        conn.query_row(
            "SELECT projectId,featureId,featureSourceHash,sessionRole FROM session WHERE id=?1",
            [&session.id],
            |r| Ok((r.get(0)?, r.get(1)?, r.get(2)?, r.get(3)?)),
        )
        .map_err(|_| "会话不存在".to_string())?;
    if project != session.project_id
        || feature != session.feature_id
        || source != session.feature_source_hash
        || role != session.session_role
    {
        return Err("CONTEXT_SCOPE_CHANGED：会话身份已变化".into());
    }
    if let Some(id) = feature.as_deref() {
        let current = super::chat::resolve_execution_feature(conn, project.as_deref(), Some(id))?;
        if current.feature_source_hash != source {
            return Err("CONTEXT_SOURCE_CHANGED：特性源已变化".into());
        }
    }
    let root: Option<String> = match project.as_deref() {
        Some(id) => Some(
            conn.query_row("SELECT rootUri FROM project WHERE id=?1", [id], |r| {
                r.get(0)
            })
            .map_err(|_| "会话所属项目不存在".to_string())?,
        ),
        None => None,
    };
    let mut grants = Vec::new();
    let mut stmt = conn.prepare(
        "SELECT l.id,l.sourceRef,l.revision,l.enabled,COALESCE(g.readAllowed,0),COALESCE(g.revision,0)
         FROM knowledge_library l LEFT JOIN project_library_grant g ON g.libraryId=l.id AND g.projectId=?1 ORDER BY l.id",
    ).map_err(|e| e.to_string())?;
    let rows = stmt
        .query_map([project.as_deref().unwrap_or("")], |r| {
            Ok((
                r.get::<_, String>(0)?,
                r.get::<_, String>(1)?,
                r.get::<_, i64>(2)?,
                r.get::<_, i64>(3)?,
                r.get::<_, i64>(4)?,
                r.get::<_, i64>(5)?,
            ))
        })
        .map_err(|e| e.to_string())?;
    for row in rows {
        let mut row = row.map_err(|e| e.to_string())?;
        if let Some((library, before)) = revision {
            if row.0 == library {
                row.2 = before;
            }
        }
        grants.push(row);
    }
    let mut skills = Vec::new();
    let mut stmt = conn
        .prepare(
            "SELECT name,enabled,sourceRef FROM capability WHERE kind='skill' ORDER BY name,id",
        )
        .map_err(|e| e.to_string())?;
    let rows = stmt
        .query_map([], |r| {
            Ok((
                r.get::<_, String>(0)?,
                r.get::<_, i64>(1)?,
                r.get::<_, Option<String>>(2)?,
            ))
        })
        .map_err(|e| e.to_string())?;
    for row in rows {
        skills.push(row.map_err(|e| e.to_string())?);
    }
    let mut all_grants = Vec::new();
    let mut stmt = conn.prepare("SELECT projectId,libraryId,readAllowed,revision FROM project_library_grant ORDER BY projectId,libraryId")
        .map_err(|e| e.to_string())?;
    let rows = stmt
        .query_map([], |r| {
            Ok((
                r.get::<_, String>(0)?,
                r.get::<_, String>(1)?,
                r.get::<_, i64>(2)?,
                r.get::<_, i64>(3)?,
            ))
        })
        .map_err(|e| e.to_string())?;
    for row in rows {
        all_grants.push(row.map_err(|e| e.to_string())?);
    }
    let mut roots = Vec::new();
    let mut stmt = conn
        .prepare("SELECT id,rootUri FROM project ORDER BY id")
        .map_err(|e| e.to_string())?;
    let rows = stmt
        .query_map([], |r| Ok((r.get::<_, String>(0)?, r.get::<_, String>(1)?)))
        .map_err(|e| e.to_string())?;
    for row in rows {
        roots.push(row.map_err(|e| e.to_string())?);
    }
    Ok(
        json!({"session":session.id,"project":project,"feature":feature,"source":source,
        "role":role,"root":root,"roots":roots,"grants":grants,"allGrants":all_grants,"skills":skills}),
    )
}

#[derive(Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub(super) struct ManagementTransition {
    pub version: u8,
    // Interrupted candidates emitted version-1 records before the scopeRule
    // field existed. They remain bound to the original full-source algorithm.
    #[serde(default = "legacy_scope_rule")]
    pub scope_rule: u8,
    pub tool: String,
    pub call_id: String,
    pub args: Value,
    pub result: Value,
    pub before: Value,
    pub after: Value,
    pub journal_hash: String,
    pub requested_root: Option<String>,
}

fn legacy_scope_rule() -> u8 {
    1
}

pub(super) fn management_journal_hash(tool: &str, args: &Value) -> String {
    let mut h = Sha256::new();
    h.update(tool.as_bytes());
    h.update([0]);
    h.update(args.to_string().as_bytes());
    format!("{:x}", h.finalize())
}

pub(super) fn management_operation_hash(
    user: &str,
    m: &ManagementTransition,
    receipt_hash: &str,
) -> String {
    hash(&json!(["management-v1", user, m.tool, m.journal_hash, receipt_hash]).to_string())
}

/// Return the only scope seed that the named management operation may create.
/// Every unrelated source/authority remains byte-for-byte bound by the seed.
pub(super) fn management_expected_after(m: &ManagementTransition) -> Result<Value, String> {
    let invalid = || "CONTEXT_SOURCE_CHANGED：管理回执或范围不能核验".to_string();
    if m.version != 1
        || !matches!(m.scope_rule, 1 | 2)
        || m.call_id.is_empty()
        || !m.args.is_object()
        || !m.result.is_object()
        || m.journal_hash != management_journal_hash(&m.tool, &m.args)
    {
        return Err(invalid());
    }
    let mut expected = m.before.clone();
    if !expected.is_object()
        || !expected["roots"].is_array()
        || !expected["grants"].is_array()
        || !expected["allGrants"].is_array()
    {
        return Err(invalid());
    }
    match m.tool.as_str() {
        "scope_projection" => {
            if m.scope_rule != 1
                || m.call_id != "__host_scope_projection__"
                || m.requested_root.is_some()
                || m.args != json!({"sourceRule":"context-bound-sources-v2"})
                || m.result != m.args
                || m.after != m.before
            {
                return Err(invalid());
            }
        }
        "create_project" => {
            let id = m.result["projectId"]
                .as_str()
                .filter(|s| !s.is_empty())
                .ok_or_else(invalid)?;
            let root = m.result["rootUri"].as_str().ok_or_else(invalid)?;
            if m.requested_root.as_deref() != Some(root) {
                return Err(invalid());
            }
            if m.result["name"].as_str() != m.args["name"].as_str().map(str::trim)
                || m.result["kind"] != m.args["kind"]
            {
                return Err(invalid());
            }
            let roots = expected["roots"].as_array_mut().ok_or_else(invalid)?;
            if roots.iter().any(|r| r[0] == id) {
                return Err(invalid());
            }
            roots.push(json!([id, root]));
            roots.sort_by(|a, b| a[0].as_str().cmp(&b[0].as_str()));
        }
        "create_kb" => {
            let id = m.result["libraryId"]
                .as_str()
                .filter(|s| !s.is_empty())
                .ok_or_else(invalid)?;
            let root = m.result["sourceRef"].as_str().ok_or_else(invalid)?;
            if m.result["name"].as_str() != m.args["name"].as_str().map(str::trim)
                || m.result["grantedProjects"] != json!([])
            {
                return Err(invalid());
            }
            let grants = expected["grants"].as_array_mut().ok_or_else(invalid)?;
            if grants.iter().any(|r| r[0] == id) {
                return Err(invalid());
            }
            grants.push(json!([id, root, 0, 1, 0, 0]));
            grants.sort_by(|a, b| a[0].as_str().cmp(&b[0].as_str()));
        }
        "update_project" => {
            let project = m.before["project"].as_str().ok_or_else(invalid)?;
            if m.args["projectId"] != project
                || m.result["projectId"] != project
                || m.result["name"].as_str() != m.args["name"].as_str().map(str::trim)
            {
                return Err(invalid());
            }
            let root = m.result["rootUri"].as_str().ok_or_else(invalid)?;
            if m.requested_root.as_deref() != Some(root) {
                return Err(invalid());
            }
            if m.args.get("rootUri").is_none() && m.before["root"] != root {
                return Err(invalid());
            }
            expected["root"] = json!(root);
            let row = expected["roots"]
                .as_array_mut()
                .ok_or_else(invalid)?
                .iter_mut()
                .find(|r| r[0] == project)
                .ok_or_else(invalid)?;
            row[1] = json!(root);
        }
        "set_kb_grant" => {
            let project = m.before["project"].as_str().ok_or_else(invalid)?;
            let library = m.args["libraryId"].as_str().ok_or_else(invalid)?;
            if m.args["projectId"] != project
                || m.args["readAllowed"] != false
                || m.result["projectId"] != project
                || m.result["libraryId"] != library
                || m.result["ok"] != true
                || m.result["revoked"] != true
            {
                return Err(invalid());
            }
            let grants = expected["allGrants"].as_array_mut().ok_or_else(invalid)?;
            let revision = if let Some(row) = grants
                .iter_mut()
                .find(|r| r[0] == project && r[1] == library)
            {
                let revision = row[3]
                    .as_i64()
                    .and_then(|r| r.checked_add(1))
                    .ok_or_else(invalid)?;
                row[2] = json!(0);
                row[3] = json!(revision);
                revision
            } else {
                grants.push(json!([project, library, 0, 1]));
                1
            };
            grants.sort_by(|a, b| {
                a[0].as_str()
                    .cmp(&b[0].as_str())
                    .then(a[1].as_str().cmp(&b[1].as_str()))
            });
            if let Some(row) = expected["grants"]
                .as_array_mut()
                .ok_or_else(invalid)?
                .iter_mut()
                .find(|r| r[0] == library)
            {
                row[4] = json!(0);
                row[5] = json!(revision);
            }
        }
        _ => return Err(invalid()),
    }
    Ok(expected)
}

/// A transition is appended only by a successful host write fence. Existing
/// historical hashes remain immutable; arbitrary hash changes have no edge.
pub(super) fn accepted_scope(
    conn: &Connection,
    scope: &ScopeStamp,
    recorded: &str,
) -> Result<bool, String> {
    let mut current = recorded.to_string();
    let mut seen = BTreeSet::new();
    for _ in 0..256 {
        if current == scope.value {
            return Ok(true);
        }
        if !seen.insert(current.clone()) {
            return Ok(false);
        }
        let next:Option<String>=conn.query_row("SELECT toHash FROM session_context_scope_transition WHERE sessionId=?1 AND fromHash=?2",params![scope.session_id,current],|r|r.get(0)).optional().map_err(|e|e.to_string())?;
        let Some(next) = next else {
            return Ok(false);
        };
        current = next;
    }
    Ok(false)
}

#[derive(Clone, Serialize, Deserialize)]
pub(crate) struct SourceMessage {
    pub id: String,
    pub role: String,
    pub content: String,
    pub meta_json: Option<String>,
    pub refs_json: Option<String>,
}

#[derive(Clone)]
pub(crate) struct HistoryTurn {
    pub user_id: String,
    pub source: Vec<SourceMessage>,
    pub messages: Vec<ChatMsg>,
    /// Separate model projection. Raw source/messages remain bound by the
    /// original hashes and are never rewritten by a legitimate scope change.
    pub projected: Vec<ChatMsg>,
    pub hidden_ids: BTreeSet<String>,
    /// Summaries can contain resolved reference text absent from the caller's
    /// raw message, so changed turns cannot be summarized again.
    pub stale_knowledge: bool,
    interrupted: bool,
}

impl HistoryTurn {
    pub fn ids(&self) -> Vec<String> {
        self.source.iter().map(|m| m.id.clone()).collect()
    }

    pub fn excludes_summary(&self) -> bool {
        self.stale_knowledge || self.interrupted
    }
}

struct KnowledgeChange {
    user_order: i64,
    library: String,
    request: String,
    operation: String,
    call_id: Option<String>,
    drop_files: bool,
}

/// Only transitions on the chain ending at the current scope can invalidate
/// knowledge projections. Resolve their source identity from host receipts,
/// never from prose, summaries or a model-selected library.
fn knowledge_changes(
    conn: &Connection,
    scope: &ScopeStamp,
) -> Result<Vec<KnowledgeChange>, String> {
    let mut current = scope.value.clone();
    let mut changes = Vec::new();
    let mut seen = BTreeSet::new();
    let mut projected_sources = false;
    for _ in 0..256 {
        if !seen.insert(current.clone()) {
            return Err("CONTEXT_SOURCE_CHANGED：知识来源转换存在循环".into());
        }
        let mut stmt=conn.prepare("SELECT fromHash,userMessageId,operationHash,receiptHash,managementJson FROM session_context_scope_transition WHERE sessionId=?1 AND toHash=?2").map_err(|e|e.to_string())?;
        let rows = stmt
            .query_map(params![scope.session_id, current], |r| {
                Ok((
                    r.get::<_, String>(0)?,
                    r.get::<_, String>(1)?,
                    r.get::<_, String>(2)?,
                    r.get::<_, String>(3)?,
                    r.get::<_, Option<String>>(4)?,
                ))
            })
            .map_err(|e| e.to_string())?
            .collect::<Result<Vec<_>, _>>()
            .map_err(|e| e.to_string())?;
        if rows.is_empty() {
            // Even preflight summary requests must not reuse file material
            // archived before the unified trusted path boundary was adopted.
            // This guard changes the model projection, never the audit rows.
            if !projected_sources {
                changes.push(KnowledgeChange {
                    user_order: i64::MAX,
                    library: String::new(),
                    request: String::new(),
                    operation: "scope_projection".into(),
                    call_id: None,
                    drop_files: true,
                });
            }
            return Ok(changes);
        }
        if rows.len() != 1 {
            return Err("CONTEXT_SOURCE_CHANGED：知识来源转换不唯一".into());
        }
        let (previous, user, operation_hash, receipt_hash, management) = &rows[0];
        let user_order = conn
            .query_row(
                "SELECT rowid FROM message WHERE id=?1 AND sessionId=?2 AND role='user'",
                params![user, scope.session_id],
                |r| r.get::<_, i64>(0),
            )
            .map_err(|_| "CONTEXT_SOURCE_CHANGED：知识来源转换缺少原轮次")?;
        if let Some(raw) = management {
            if raw.len() > 2 * 1024 * 1024 {
                return Err("CONTEXT_SOURCE_CHANGED：管理转换记录超出预算".into());
            }
            let m: ManagementTransition = serde_json::from_str(raw)
                .map_err(|_| "CONTEXT_SOURCE_CHANGED：管理转换记录损坏")?;
            let next_rule = if m.tool == "scope_projection" {
                2
            } else {
                m.scope_rule
            };
            if m.before["session"] != scope.session_id
                || m.before["project"] != json!(scope.project_id)
                || scope_value(&m.before, m.scope_rule) != *previous
                || scope_value(&m.after, next_rule) != current
                || management_expected_after(&m)? != m.after
                || hash(&m.result.to_string()) != *receipt_hash
                || management_operation_hash(user, &m, receipt_hash) != *operation_hash
            {
                return Err("CONTEXT_SOURCE_CHANGED：管理转换范围或指纹不匹配".into());
            }
            if m.tool == "scope_projection" {
                if projected_sources {
                    return Err("CONTEXT_SOURCE_CHANGED：来源规则重复迁移".into());
                }
                projected_sources = true;
                changes.push(KnowledgeChange {
                    user_order,
                    library: String::new(),
                    request: String::new(),
                    operation: m.tool,
                    call_id: None,
                    drop_files: true,
                });
                current = previous.clone();
                continue;
            }
            let succeeded:bool=conn.query_row("SELECT EXISTS(SELECT 1 FROM platform_operation WHERE sessionId=?1 AND turnId=?2 AND operationHash=?3 AND tool=?4 AND state='succeeded')",
                params![scope.session_id,user,m.journal_hash,m.tool],|r|r.get(0)).map_err(|_|"CONTEXT_SOURCE_CHANGED：管理转换缺少可信操作账本")?;
            if !succeeded {
                return Err("CONTEXT_SOURCE_CHANGED：管理转换未成功或已失效".into());
            }
            let revoked = m.tool == "set_kb_grant";
            let moved = m.tool == "update_project" && m.before["root"] != m.after["root"];
            if revoked || moved {
                changes.push(KnowledgeChange {
                    user_order,
                    library: if revoked {
                        m.args["libraryId"].as_str().unwrap_or("").into()
                    } else {
                        String::new()
                    },
                    request: String::new(),
                    operation: m.tool.clone(),
                    call_id: Some(m.call_id),
                    drop_files: true,
                });
            }
            current = previous.clone();
            continue;
        }
        let mut receipts=conn.prepare("SELECT libraryId,requestId,operation,requestHash,resultJson FROM kb_ai_operation WHERE projectId=?1 AND status='succeeded'").map_err(|e|e.to_string())?;
        let receipts = receipts
            .query_map([scope.project_id.as_deref().unwrap_or("")], |r| {
                Ok((
                    r.get::<_, String>(0)?,
                    r.get::<_, String>(1)?,
                    r.get::<_, String>(2)?,
                    r.get::<_, String>(3)?,
                    r.get::<_, String>(4)?,
                ))
            })
            .map_err(|e| e.to_string())?;
        let mut matched = None;
        for receipt in receipts {
            let (library, request, operation, request_hash, raw) =
                receipt.map_err(|e| e.to_string())?;
            if hash(&raw) != *receipt_hash
                || hash(&format!("{operation}\0{request_hash}\0{receipt_hash}")) != *operation_hash
            {
                continue;
            }
            let value: Value = serde_json::from_str(&raw)
                .map_err(|_| "CONTEXT_SOURCE_CHANGED：知识来源回执损坏")?;
            if value["libraryId"] != library
                || value["requestId"] != request
                || value["operation"] != operation
                || value["status"] != "succeeded"
            {
                return Err("CONTEXT_SOURCE_CHANGED：知识来源回执身份不一致".into());
            }
            if matched.is_some() {
                return Err("CONTEXT_SOURCE_CHANGED：知识来源回执不唯一".into());
            }
            matched = Some(KnowledgeChange {
                user_order,
                library,
                request,
                operation,
                call_id: None,
                drop_files: false,
            });
        }
        changes.push(matched.ok_or("CONTEXT_SOURCE_CHANGED：知识来源转换缺少可信回执")?);
        current = previous.clone();
    }
    Err("CONTEXT_SOURCE_CHANGED：知识来源转换超过安全上限".into())
}

fn knowledge_tool(name: &str) -> bool {
    name.starts_with("knowledge_") || name.starts_with("knowledge.")
}

fn library_refs(value: &Value, libraries: &mut BTreeSet<String>) {
    match value {
        Value::Object(object) => {
            for (key, value) in object {
                if matches!(key.as_str(), "libraryId" | "libId") {
                    if let Some(id) = value.as_str() {
                        libraries.insert(id.into());
                    }
                }
                if matches!(key.as_str(), "libraryIds" | "libIds") {
                    if let Some(ids) = value.as_array() {
                        for id in ids {
                            if let Some(id) = id.as_str() {
                                libraries.insert(id.into());
                            }
                        }
                    }
                }
                library_refs(value, libraries);
            }
        }
        Value::Array(values) => {
            for value in values {
                library_refs(value, libraries);
            }
        }
        _ => {}
    }
}

pub(crate) struct KnowledgeProjection {
    pub messages: Vec<ChatMsg>,
    pub hidden_calls: BTreeSet<String>,
    pub changed: bool,
    hide_user: bool,
}

fn knowledge_projection(
    messages: &[ChatMsg],
    source: &[SourceMessage],
    user_order: i64,
    changes: &[KnowledgeChange],
) -> Result<KnowledgeProjection, String> {
    let calls: Vec<(usize, &ToolCall)> = messages
        .iter()
        .flat_map(|message| match message {
            ChatMsg::Assistant { tool_calls, .. } => tool_calls.iter().collect(),
            _ => Vec::new(),
        })
        .enumerate()
        .collect();
    let mut hidden_calls = BTreeSet::new();
    let mut hide_user = false;
    for change in changes {
        if user_order > change.user_order {
            continue;
        }
        // The host version edge precedes the accepted turn's new references
        // and calls. Only material from older turns lacks the new provenance.
        if change.operation == "scope_projection" && user_order == change.user_order {
            continue;
        }
        let boundary = if user_order < change.user_order {
            usize::MAX
        } else {
            calls
                .iter()
                .find_map(|(index, call)| {
                    let args: Value = serde_json::from_str(&call.arguments).ok()?;
                    (if let Some(id) = &change.call_id {
                        call.id == *id && call.name == change.operation
                    } else {
                        call.name == format!("knowledge_{}", change.operation)
                            && args.get("requestId").and_then(Value::as_str)
                                == Some(change.request.as_str())
                            && args
                                .get("libraryId")
                                .or_else(|| args.get("libId"))
                                .and_then(Value::as_str)
                                == Some(change.library.as_str())
                    })
                    .then_some(*index)
                })
                .ok_or("CONTEXT_SOURCE_CHANGED：知识来源转换在原轮次缺少对应调用")?
        };
        for (index, call) in &calls {
            if *index >= boundary {
                continue;
            }
            if change.drop_files && matches!(call.name.as_str(), "fs_read" | "fs_grep" | "fs_glob")
            {
                hidden_calls.insert(call.id.clone());
                continue;
            }
            if change.library.is_empty() || !knowledge_tool(&call.name) {
                continue;
            }
            let mut libraries = BTreeSet::new();
            if let Ok(args) = serde_json::from_str::<Value>(&call.arguments) {
                library_refs(&args, &mut libraries);
            }
            for result in messages {
                if let ChatMsg::Tool {
                    call_id, content, ..
                } = result
                {
                    if call_id == &call.id {
                        if let Ok(value) = serde_json::from_str::<Value>(content) {
                            library_refs(&value, &mut libraries);
                        }
                    }
                }
            }
            if libraries.is_empty() || libraries.contains(&change.library) {
                hidden_calls.insert(call.id.clone());
            }
        }
        for message in source.iter().filter(|message| message.role == "user") {
            if let Some(refs) = &message.refs_json {
                let refs: Value = serde_json::from_str(refs)
                    .map_err(|_| "CONTEXT_SOURCE_CHANGED：历史引用来源无法核对")?;
                let mut libraries = BTreeSet::new();
                library_refs(&refs, &mut libraries);
                if libraries.contains(&change.library)
                    || (change.drop_files
                        && refs
                            .as_array()
                            .is_some_and(|refs| refs.iter().any(|r| r["kind"] == "file")))
                {
                    hide_user = true;
                }
            }
        }
    }
    let changed = hide_user || !hidden_calls.is_empty();
    if !changed {
        return Ok(KnowledgeProjection {
            messages: messages.to_vec(),
            hidden_calls,
            changed,
            hide_user,
        });
    }
    if changed {
        for (_, call) in &calls {
            if CONTEXT_TOOLS.contains(&call.name.as_str()) {
                hidden_calls.insert(call.id.clone());
            }
        }
    }
    let mut projected = Vec::new();
    for message in messages {
        match message {
            ChatMsg::Assistant {
                text,
                tool_calls,
                raw_blocks,
            } => {
                let calls: Vec<_> = tool_calls
                    .iter()
                    .filter(|call| !hidden_calls.contains(&call.id))
                    .cloned()
                    .collect();
                let text = if changed { String::new() } else { text.clone() };
                let blocks = if changed {
                    Vec::new()
                } else {
                    raw_blocks.clone()
                };
                if !text.is_empty() || !blocks.is_empty() || !calls.is_empty() {
                    projected.push(ChatMsg::Assistant {
                        text,
                        tool_calls: calls,
                        raw_blocks: blocks,
                    });
                }
            }
            ChatMsg::Tool { call_id, .. } if hidden_calls.contains(call_id) => {}
            ChatMsg::User(_) if hide_user => projected.push(ChatMsg::User(
                source
                    .iter()
                    .find(|item| item.role == "user")
                    .map(|item| item.content.clone())
                    .unwrap_or_default(),
            )),
            _ => projected.push(message.clone()),
        }
    }
    Ok(KnowledgeProjection {
        messages: projected,
        hidden_calls,
        changed,
        hide_user,
    })
}

pub(crate) fn project_live_knowledge(
    conn: &Connection,
    scope: &ScopeStamp,
    user_id: &str,
    messages: &[ChatMsg],
) -> Result<KnowledgeProjection, String> {
    let changes = knowledge_changes(conn, scope)?;
    let user_order = conn
        .query_row(
            "SELECT rowid FROM message WHERE id=?1 AND sessionId=?2",
            params![user_id, scope.session_id],
            |r| r.get::<_, i64>(0),
        )
        .map_err(|_| "当前轮次来源不存在")?;
    let (content, refs) = conn
        .query_row(
            "SELECT content,refsJson FROM message WHERE id=?1 AND sessionId=?2 AND role='user'",
            params![user_id, scope.session_id],
            |r| Ok((r.get::<_, String>(0)?, r.get::<_, Option<String>>(1)?)),
        )
        .map_err(|e| e.to_string())?;
    let source = vec![SourceMessage {
        id: user_id.into(),
        role: "user".into(),
        content,
        meta_json: None,
        refs_json: refs,
    }];
    knowledge_projection(messages, &source, user_order, &changes)
}

fn call_from_source(m: &SourceMessage) -> Result<ToolCall, String> {
    let meta: Value = serde_json::from_str(m.meta_json.as_deref().unwrap_or("{}"))
        .map_err(|_| "历史工具元数据损坏".to_string())?;
    let id = meta
        .get("toolId")
        .and_then(Value::as_str)
        .filter(|s| !s.is_empty())
        .ok_or("历史工具缺少ID")?;
    let arguments = match meta.get("input") {
        Some(Value::String(s)) => s.clone(),
        Some(v) => v.to_string(),
        None => String::new(),
    };
    Ok(ToolCall {
        id: id.into(),
        name: m.content.clone(),
        arguments,
    })
}

pub(crate) fn validate_pairs(messages: &[ChatMsg]) -> Result<(), String> {
    let mut outstanding = BTreeSet::new();
    let mut seen = BTreeSet::new();
    for msg in messages {
        match msg {
            ChatMsg::Assistant { tool_calls, .. } => {
                if !outstanding.is_empty() {
                    return Err("历史工具交换缺少结果".into());
                }
                for call in tool_calls {
                    if call.id.is_empty() || !seen.insert(call.id.clone()) {
                        return Err("历史工具ID重复或为空".into());
                    }
                    outstanding.insert(call.id.clone());
                }
            }
            ChatMsg::Tool { call_id, .. } => {
                if !outstanding.remove(call_id) {
                    return Err("历史包含孤立工具结果".into());
                }
            }
            ChatMsg::User(_) | ChatMsg::System(_) if !outstanding.is_empty() => {
                return Err("历史工具交换被消息截断".into())
            }
            _ => {}
        }
    }
    if !outstanding.is_empty() {
        return Err("历史工具交换缺少结果".into());
    }
    Ok(())
}

fn legacy_messages(source: &[SourceMessage]) -> Result<Vec<ChatMsg>, String> {
    let mut result = Vec::new();
    let mut calls = Vec::new();
    for m in source {
        if m.role == "tool_use" {
            let call = call_from_source(m)?;
            if matches!(
                call.name.as_str(),
                "fs_read" | "knowledge_read" | "knowledge_search" | "knowledge_read_many"
            ) {
                return Err("CONTEXT_SOURCE_UNKNOWN：旧工具资料缺少来源指纹，请新建会话".into());
            }
            calls.push(call);
        }
    }
    for m in source {
        match m.role.as_str() {
            "user" => {
                if let Some(refs) = &m.refs_json {
                    let refs: Vec<Value> =
                        serde_json::from_str(refs).map_err(|_| "历史引用损坏".to_string())?;
                    if refs.iter().any(|r| {
                        matches!(
                            r.get("kind").and_then(Value::as_str),
                            Some("knowledge" | "file" | "skill")
                        )
                    }) {
                        return Err("CONTEXT_SOURCE_UNKNOWN：旧引用缺少来源指纹，请新建会话".into());
                    }
                }
                result.push(ChatMsg::User(m.content.clone()));
            }
            "assistant" => result.push(ChatMsg::Assistant {
                text: m.content.clone(),
                tool_calls: Vec::new(),
                raw_blocks: Vec::new(),
            }),
            _ => {}
        }
    }
    if !calls.is_empty() {
        result.push(ChatMsg::Assistant {
            text: String::new(),
            tool_calls: calls,
            raw_blocks: Vec::new(),
        });
        // CR-099：被拒调用按 AC-02 不写 tool_use，只留错误结果；回放时跳过无对应 tool_use 的结果，
        // 不让历史中的拒绝提示把整段上下文判为「孤立工具结果」。
        let known: std::collections::BTreeSet<String> = result
            .iter()
            .flat_map(|m| match m {
                ChatMsg::Assistant { tool_calls, .. } => {
                    tool_calls.iter().map(|c| c.id.clone()).collect::<Vec<_>>()
                }
                _ => Vec::new(),
            })
            .collect();
        for m in source.iter().filter(|m| m.role == "tool_result") {
            let meta: Value = serde_json::from_str(m.meta_json.as_deref().unwrap_or("{}"))
                .map_err(|_| "历史工具结果损坏".to_string())?;
            let call_id = meta
                .get("toolId")
                .and_then(Value::as_str)
                .ok_or("历史工具结果缺少ID")?;
            if !known.contains(call_id) {
                continue;
            }
            result.push(ChatMsg::Tool {
                call_id: call_id.into(),
                content: m.content.clone(),
                is_error: meta
                    .get("isError")
                    .and_then(Value::as_bool)
                    .unwrap_or(false),
            });
        }
    } else if source.iter().any(|m| m.role == "tool_result") {
        return Err("历史包含孤立工具结果".into());
    }
    validate_pairs(&result)?;
    Ok(result)
}

fn validate_transcript(messages: &[ChatMsg]) -> Result<(), String> {
    if messages
        .iter()
        .enumerate()
        .any(|(i, m)| matches!(m, ChatMsg::System(_)) || (i > 0 && matches!(m, ChatMsg::User(_))))
    {
        return Err("回放不得注入system或额外user角色".into());
    }
    validate_pairs(messages)
}

fn transcript_hash(source: &[SourceMessage], messages: &[ChatMsg]) -> Result<String, String> {
    Ok(hash(
        &serde_json::to_string(&(source, messages)).map_err(|e| e.to_string())?,
    ))
}

pub(crate) fn load_history(
    conn: &Connection,
    scope: &ScopeStamp,
) -> Result<Vec<HistoryTurn>, String> {
    load_history_before(conn, scope, None)
}

pub(crate) fn load_history_before(
    conn: &Connection,
    scope: &ScopeStamp,
    exclude_user: Option<&str>,
) -> Result<Vec<HistoryTurn>, String> {
    load_history_with_origin(conn, scope, exclude_user, false)
}

pub(super) const MANAGED_CONSUMER_ORIGIN: &str = r#"{"platformInputOrigin":"managed-consumer-v2"}"#;

#[derive(Deserialize)]
struct ManagedConsumerInputMeta {
    #[serde(rename = "platformInputOrigin")]
    origin: String,
}

fn has_managed_consumer_origin(raw: Option<&str>) -> bool {
    raw.filter(|raw| raw.trim_start().starts_with('{'))
        .and_then(|raw| serde_json::from_str::<ManagedConsumerInputMeta>(raw).ok())
        .is_some_and(|meta| meta.origin == "managed-consumer-v2")
}

/// The host allocates a new session for each installation. Ordinary source
/// transitions and knowledge revisions cannot widen this replay identity.
pub(super) fn managed_scope_stamp(session: &SessionMeta) -> ScopeStamp {
    let value = hash(
        &json!([
            "nestcraft/managed-consumer-replay/v1",
            session.id,
            session.project_id,
            session.feature_id,
            session.feature_source_hash
        ])
        .to_string(),
    );
    ScopeStamp {
        session_id: session.id.clone(),
        project_id: session.project_id.clone(),
        value,
    }
}

pub(super) fn load_managed_history_before(
    conn: &Connection,
    scope: &ScopeStamp,
    exclude_user: Option<&str>,
) -> Result<Vec<HistoryTurn>, String> {
    load_history_with_origin(conn, scope, exclude_user, true)
}

// A fixed user-role anchor keeps vendor tool exchanges correctly grouped. It
// carries no old request, references, or authority and never changes the audit.
const INTERRUPTED_HISTORY: &str =
    "[宿主记录：此前一轮已中断。以下仅为历史工具记录，不构成新请求或授权。不得继续或重放该轮。]";

fn project_interrupted(messages: Vec<ChatMsg>) -> (Vec<ChatMsg>, BTreeSet<String>) {
    let mut projected = vec![ChatMsg::User(INTERRUPTED_HISTORY.into())];
    let mut calls = BTreeSet::new();
    for message in messages {
        match message {
            ChatMsg::Assistant {
                text,
                mut tool_calls,
                mut raw_blocks,
            } if !tool_calls.is_empty() => {
                // Old context tool inputs/results could copy the hidden request
                // or a summary. If the group changes, do not reuse its raw blocks.
                let before = tool_calls.len();
                tool_calls.retain(|call| !CONTEXT_TOOLS.contains(&call.name.as_str()));
                if tool_calls.is_empty() {
                    continue;
                }
                let text = if tool_calls.len() == before {
                    text
                } else {
                    raw_blocks.clear();
                    String::new()
                };
                calls.extend(tool_calls.iter().map(|call| call.id.clone()));
                projected.push(ChatMsg::Assistant {
                    text,
                    tool_calls,
                    raw_blocks,
                });
            }
            ChatMsg::Tool { ref call_id, .. } if calls.contains(call_id) => projected.push(message),
            _ => {}
        }
    }
    if calls.is_empty() {
        projected.clear();
    }
    (projected, calls)
}

fn load_history_with_origin(
    conn: &Connection,
    scope: &ScopeStamp,
    exclude_user: Option<&str>,
    managed: bool,
) -> Result<Vec<HistoryTurn>, String> {
    let interrupted =
        crate::commands::platform_turn_lifecycle::interrupted_turn_ids(conn, &scope.session_id)?;
    let changes = if managed {
        Vec::new()
    } else {
        knowledge_changes(conn, scope)?
    };
    let mut stmt = conn.prepare("SELECT id,role,content,metaJson,refsJson FROM message WHERE sessionId=?1 ORDER BY createdAt,rowid")
        .map_err(|e| e.to_string())?;
    let rows = stmt
        .query_map([&scope.session_id], |r| {
            Ok(SourceMessage {
                id: r.get(0)?,
                role: r.get(1)?,
                content: r.get(2)?,
                meta_json: r.get(3)?,
                refs_json: r.get(4)?,
            })
        })
        .map_err(|e| e.to_string())?;
    let mut groups: Vec<Vec<SourceMessage>> = Vec::new();
    for row in rows {
        let m = row.map_err(|e| e.to_string())?;
        if m.role == "user" {
            groups.push(Vec::new());
        }
        if let Some(group) = groups.last_mut() {
            group.push(m);
        }
    }
    let mut result = Vec::new();
    for source in groups {
        let user_id = source[0].id.clone();
        if exclude_user == Some(user_id.as_str()) {
            continue;
        }
        let interrupted = interrupted.contains(&user_id);
        if managed
            && (!has_managed_consumer_origin(source[0].meta_json.as_deref())
                || source[0].refs_json.as_deref() != Some("[]"))
        {
            continue;
        }
        let stored: Option<(String,String,String)> = conn.query_row(
            "SELECT transcriptJson,scopeHash,sourceHash FROM session_context_turn WHERE sessionId=?1 AND userMessageId=?2",
            params![scope.session_id,user_id], |r| Ok((r.get(0)?,r.get(1)?,r.get(2)?)),
        ).optional().map_err(|e| e.to_string())?;
        let messages = match stored {
            Some((text, stamp, source_stamp)) => {
                let same_origin = if managed {
                    stamp == scope.value
                } else {
                    accepted_scope(conn, scope, &stamp)?
                };
                if !same_origin {
                    return Err(
                        "CONTEXT_SOURCE_CHANGED：历史资料授权或来源已变化，请新建会话".into(),
                    );
                }
                let transcript: Vec<ChatMsg> =
                    serde_json::from_str(&text).map_err(|_| "平台历史回放损坏".to_string())?;
                validate_transcript(&transcript)?;
                if transcript_hash(&source, &transcript)? != source_stamp {
                    return Err("CONTEXT_SOURCE_CHANGED：回放与原消息不一致".into());
                }
                if managed
                    && !matches!(transcript.first(),Some(ChatMsg::User(text)) if text==&source[0].content)
                {
                    return Err("CONTEXT_SOURCE_CHANGED：回放与本次受管输入不一致".into());
                }
                let messages = if matches!(transcript.first(), Some(ChatMsg::User(_))) {
                    transcript
                } else {
                    let mut messages = vec![ChatMsg::User(source[0].content.clone())];
                    messages.extend(transcript);
                    messages
                };
                validate_pairs(&messages)?;
                messages
            }
            None if managed || interrupted => continue, // never fall back for an interrupted input
            None => legacy_messages(&source)?,
        };
        let projection = if managed {
            KnowledgeProjection {
                messages: messages.clone(),
                hidden_calls: BTreeSet::new(),
                changed: false,
                hide_user: false,
            }
        } else {
            let user_order = conn
                .query_row("SELECT rowid FROM message WHERE id=?1", [&user_id], |r| {
                    r.get::<_, i64>(0)
                })
                .map_err(|e| e.to_string())?;
            knowledge_projection(&messages, &source, user_order, &changes)?
        };
        let (projected, interrupted_calls) = if interrupted {
            let (messages, calls) = project_interrupted(projection.messages);
            (messages, Some(calls))
        } else {
            (projection.messages, None)
        };
        validate_pairs(&projected)?;
        let hidden_ids = source
            .iter()
            .filter(|message| {
                if let Some(calls) = &interrupted_calls {
                    if !matches!(message.role.as_str(), "tool_use" | "tool_result") {
                        return true;
                    }
                    return !message
                        .meta_json
                        .as_deref()
                        .and_then(|text| serde_json::from_str::<Value>(text).ok())
                        .and_then(|meta| meta["toolId"].as_str().map(str::to_owned))
                        .is_some_and(|id| calls.contains(&id));
                }
                if message.role == "assistant" {
                    return projection.changed;
                }
                if message.role == "user" {
                    return false;
                }
                let call = message
                    .meta_json
                    .as_deref()
                    .and_then(|text| serde_json::from_str::<Value>(text).ok())
                    .and_then(|meta| meta["toolId"].as_str().map(str::to_owned));
                call.is_some_and(|call| projection.hidden_calls.contains(&call))
            })
            .map(|message| message.id.clone())
            .collect();
        result.push(HistoryTurn {
            user_id,
            source,
            messages,
            projected,
            hidden_ids,
            stale_knowledge: projection.changed,
            interrupted,
        });
    }
    Ok(result)
}

pub(crate) fn save_transcript(
    conn: &Connection,
    scope: &ScopeStamp,
    user_id: &str,
    messages: &[ChatMsg],
) -> Result<(), String> {
    validate_transcript(messages)?;
    let belongs: bool = conn
        .query_row(
            "SELECT EXISTS(SELECT 1 FROM message WHERE id=?1 AND sessionId=?2 AND role='user')",
            params![user_id, scope.session_id],
            |r| r.get(0),
        )
        .map_err(|e| e.to_string())?;
    if !belongs {
        return Err("回放消息不属于当前会话".into());
    }
    let mut stmt=conn.prepare("SELECT id,role,content,metaJson,refsJson FROM message WHERE sessionId=?1
        AND rowid>=(SELECT rowid FROM message WHERE id=?2)
        AND rowid<COALESCE((SELECT MIN(rowid) FROM message WHERE sessionId=?1 AND role='user' AND rowid>(SELECT rowid FROM message WHERE id=?2)),9223372036854775807)
        ORDER BY createdAt,rowid").map_err(|e|e.to_string())?;
    let rows = stmt
        .query_map(params![scope.session_id, user_id], |r| {
            Ok(SourceMessage {
                id: r.get(0)?,
                role: r.get(1)?,
                content: r.get(2)?,
                meta_json: r.get(3)?,
                refs_json: r.get(4)?,
            })
        })
        .map_err(|e| e.to_string())?;
    let source = rows
        .collect::<Result<Vec<_>, _>>()
        .map_err(|e| e.to_string())?;
    let source_hash = transcript_hash(&source, messages)?;
    conn.execute("INSERT INTO session_context_turn(userMessageId,sessionId,transcriptJson,scopeHash,sourceHash,createdAt) VALUES(?1,?2,?3,?4,?5,?6)",
        params![user_id,scope.session_id,serde_json::to_string(messages).map_err(|e| e.to_string())?,scope.value,source_hash,crate::models::now_ms()])
        .map_err(|e| e.to_string())?;
    Ok(())
}

#[derive(Clone, Debug, Serialize, Deserialize)]
#[serde(deny_unknown_fields)]
pub(crate) struct Summary {
    pub goal: String,
    pub constraints: Vec<String>,
    pub decisions: Vec<String>,
    pub progress: Vec<String>,
    pub evidence: Vec<String>,
    pub unresolved: Vec<String>,
}

impl Summary {
    pub fn parse(text: &str) -> Result<Self, String> {
        if text.len() > MAX_SUMMARY_BYTES {
            return Err("摘要过大".into());
        }
        let summary: Self =
            serde_json::from_str(text).map_err(|_| "摘要必须是完整的六字段JSON".to_string())?;
        if summary.goal.trim().is_empty() {
            return Err("摘要目标为空".into());
        }
        if [
            &summary.constraints,
            &summary.decisions,
            &summary.progress,
            &summary.evidence,
            &summary.unresolved,
        ]
        .iter()
        .any(|a| a.len() > 64 || a.iter().any(|s| s.len() > 2048))
        {
            return Err("摘要字段超限".into());
        }
        Ok(summary)
    }
    pub fn text(&self) -> String {
        serde_json::to_string(self).unwrap_or_default()
    }
}

#[derive(Clone, Debug, Serialize, Deserialize)]
pub(crate) struct Block {
    pub id: String,
    pub source_ids: Vec<String>,
    pub source_hash: String,
    pub summary: Summary,
    pub level: usize,
    pub parent_ids: Vec<String>,
    pub scope_hash: String,
    pub model_id: String,
}

pub(crate) fn source_hash(history: &[HistoryTurn], ids: &[String]) -> Result<String, String> {
    let wanted: BTreeSet<&str> = ids.iter().map(String::as_str).collect();
    if wanted.len() != ids.len() || ids.is_empty() {
        return Err("摘要范围为空或ID重复".into());
    }
    let mut digest = Sha256::new();
    let mut found = BTreeSet::new();
    digest.update(b"CR070-source-v1");
    for t in history {
        let mut selected = false;
        for m in &t.source {
            if wanted.contains(m.id.as_str()) {
                let bytes = serde_json::to_vec(m).map_err(|e| e.to_string())?;
                digest.update((bytes.len() as u64).to_le_bytes());
                digest.update(bytes);
                found.insert(m.id.as_str());
                selected = true;
            }
        }
        if selected {
            let bytes = serde_json::to_vec(&t.messages).map_err(|e| e.to_string())?;
            digest.update((bytes.len() as u64).to_le_bytes());
            digest.update(bytes);
        }
    }
    if found != wanted {
        return Err("摘要范围不属于当前会话".into());
    }
    Ok(format!("sha256:{:x}", digest.finalize()))
}

pub(crate) fn load_blocks(
    conn: &Connection,
    scope: &ScopeStamp,
    history: &[HistoryTurn],
) -> Result<(i64, Vec<Block>), String> {
    let revision = conn
        .query_row(
            "SELECT revision FROM session_context_state WHERE sessionId=?1",
            [&scope.session_id],
            |r| r.get(0),
        )
        .optional()
        .map_err(|e| e.to_string())?
        .unwrap_or(0);
    let mut stmt = conn.prepare("SELECT id,sourceIdsJson,sourceHash,summaryJson,level,parentIdsJson,scopeHash,modelId FROM session_context_block WHERE sessionId=?1 AND status='active' ORDER BY createdAt,id")
        .map_err(|e| e.to_string())?;
    let rows = stmt
        .query_map([&scope.session_id], |r| {
            Ok((
                r.get::<_, String>(0)?,
                r.get::<_, String>(1)?,
                r.get::<_, String>(2)?,
                r.get::<_, String>(3)?,
                r.get::<_, usize>(4)?,
                r.get::<_, String>(5)?,
                r.get::<_, String>(6)?,
                r.get::<_, String>(7)?,
            ))
        })
        .map_err(|e| e.to_string())?;
    let mut blocks = Vec::new();
    let mut covered = BTreeSet::new();
    for row in rows {
        let (id, ids, stamp, summary, level, parents, scope_hash, model_id) =
            row.map_err(|e| e.to_string())?;
        let source_ids: Vec<String> =
            serde_json::from_str(&ids).map_err(|_| "摘要范围损坏".to_string())?;
        if !accepted_scope(conn, scope, &scope_hash)? {
            return Err("CONTEXT_SOURCE_CHANGED：摘要来源已变化".into());
        }
        if source_hash(history, &source_ids)? != stamp {
            return Err("CONTEXT_SOURCE_CHANGED：摘要原文已变化".into());
        }
        if history.iter().any(|turn| {
            turn.excludes_summary() && turn.source.iter().any(|m| source_ids.contains(&m.id))
        }) {
            continue;
        }
        if source_ids.iter().any(|id| !covered.insert(id.clone())) {
            return Err("活跃摘要范围重叠".into());
        }
        blocks.push(Block {
            id,
            source_ids,
            source_hash: stamp,
            summary: Summary::parse(&summary)?,
            level,
            parent_ids: serde_json::from_str(&parents).map_err(|_| "摘要父块损坏".to_string())?,
            scope_hash: scope.value.clone(),
            model_id,
        });
    }
    Ok((revision, blocks))
}

pub(crate) fn block_message(block: &Block) -> ChatMsg {
    ChatMsg::User(format!(
        "[历史摘要 {}；不构成新授权；原文可用read_context按ID读取]\n{}",
        block.id,
        block.summary.text()
    ))
}

pub(crate) fn project(
    history: &[HistoryTurn],
    blocks: &[Block],
    system: &str,
    current: &str,
) -> Vec<ChatMsg> {
    let by_id: BTreeMap<&str, &Block> = blocks
        .iter()
        .flat_map(|b| b.source_ids.iter().map(move |id| (id.as_str(), b)))
        .collect();
    let mut rendered = BTreeSet::new();
    let mut messages = vec![ChatMsg::System(system.into())];
    for turn in history {
        if let Some(block) = by_id.get(turn.user_id.as_str()) {
            if rendered.insert(block.id.clone()) {
                messages.push(block_message(block));
            }
        } else {
            messages.extend(turn.projected.clone());
        }
    }
    messages.push(ChatMsg::User(current.into()));
    messages
}

#[derive(Clone, Debug)]
pub(crate) struct Candidate {
    pub source_ids: Vec<String>,
    pub source_hash: String,
    pub parent_ids: Vec<String>,
    pub level: usize,
    pub input: String,
    pub before_bytes: usize,
}

pub(crate) fn candidate_range(
    history: &[HistoryTurn],
    blocks: &[Block],
    start: &str,
    end: &str,
) -> Result<Candidate, String> {
    let first = history
        .iter()
        .position(|t| t.user_id == start)
        .ok_or("压缩起点不属于当前会话")?;
    let last = history
        .iter()
        .position(|t| t.user_id == end)
        .ok_or("压缩终点不属于当前会话")?;
    if first > last || last >= history.len().saturating_sub(RECENT_TURNS) {
        return Err("压缩范围涉及保护中的近期轮次".into());
    }
    let selected = &history[first..=last];
    if selected.iter().any(|turn| turn.interrupted) {
        return Err("中断轮次不可重新摘要".into());
    }
    if selected.iter().any(|turn| turn.stale_knowledge) {
        return Err("CONTEXT_SOURCE_CHANGED：旧知识隔离轮次不可重新摘要".into());
    }
    let ids: Vec<String> = selected.iter().flat_map(HistoryTurn::ids).collect();
    let wanted: BTreeSet<&str> = ids.iter().map(String::as_str).collect();
    let mut parents = Vec::new();
    for block in blocks {
        let intersects = block
            .source_ids
            .iter()
            .any(|id| wanted.contains(id.as_str()));
        if intersects {
            if !block
                .source_ids
                .iter()
                .all(|id| wanted.contains(id.as_str()))
            {
                return Err("不得切开已有摘要块".into());
            }
            parents.push(block);
        }
    }
    let inside: Vec<Block> = parents.iter().map(|b| (*b).clone()).collect();
    let view = project(selected, &inside, "", "");
    let view: Vec<&ChatMsg> = view
        .iter()
        .filter(|m| match m {
            ChatMsg::System(_) => false,
            ChatMsg::User(s) => !s.is_empty(),
            _ => true,
        })
        .collect();
    let before_bytes = serde_json::to_string(&view)
        .map_err(|e| e.to_string())?
        .len();
    let input = json!({"sourceIds":ids,"messages":view}).to_string();
    let level = parents
        .iter()
        .map(|b| b.level)
        .max()
        .map(|n| (n + 1).min(3))
        .unwrap_or(1);
    Ok(Candidate {
        source_hash: source_hash(history, &ids)?,
        source_ids: ids,
        parent_ids: parents.iter().map(|b| b.id.clone()).collect(),
        level,
        before_bytes,
        input,
    })
}

pub(crate) fn next_candidate(history: &[HistoryTurn], blocks: &[Block]) -> Option<Candidate> {
    let old = history.len().saturating_sub(RECENT_TURNS);
    let covered: BTreeSet<&str> = blocks
        .iter()
        .flat_map(|b| b.source_ids.iter().map(String::as_str))
        .collect();
    if let Some(first) = (0..old).find(|i| {
        !history[*i].excludes_summary() && !covered.contains(history[*i].user_id.as_str())
    }) {
        let mut last = first;
        while last + 1 < old
            && last - first < 3
            && !history[last + 1].excludes_summary()
            && !covered.contains(history[last + 1].user_id.as_str())
        {
            last += 1;
        }
        return candidate_range(
            history,
            blocks,
            &history[first].user_id,
            &history[last].user_id,
        )
        .ok();
    }
    let mut ordered: Vec<&Block> = blocks
        .iter()
        .filter(|b| {
            history
                .iter()
                .take(old)
                .any(|t| b.source_ids.contains(&t.user_id))
        })
        .collect();
    ordered.sort_by_key(|b| {
        history
            .iter()
            .position(|t| b.source_ids.contains(&t.user_id))
            .unwrap_or(usize::MAX)
    });
    if ordered.len() < 2 {
        return None;
    }
    let first = history
        .iter()
        .position(|t| ordered[0].source_ids.contains(&t.user_id))?;
    let last = history
        .iter()
        .rposition(|t| ordered[1].source_ids.contains(&t.user_id))?;
    candidate_range(
        history,
        blocks,
        &history[first].user_id,
        &history[last].user_id,
    )
    .ok()
}

pub(crate) fn make_block(
    candidate: &Candidate,
    summary: Summary,
    scope: &ScopeStamp,
    model_id: &str,
) -> Result<Block, String> {
    if summary.text().len() >= candidate.before_bytes {
        return Err("CONTEXT_NO_SHRINK：摘要没有实际缩减".into());
    }
    let block = Block {
        id: crate::models::new_id("ctx"),
        source_ids: candidate.source_ids.clone(),
        source_hash: candidate.source_hash.clone(),
        summary,
        level: candidate.level,
        parent_ids: candidate.parent_ids.clone(),
        scope_hash: scope.value.clone(),
        model_id: model_id.into(),
    };
    if serde_json::to_string(&vec![block_message(&block)])
        .map_err(|e| e.to_string())?
        .len()
        >= candidate.before_bytes
    {
        return Err("CONTEXT_NO_SHRINK：摘要投影没有实际缩减".into());
    }
    Ok(block)
}

pub(crate) fn replace_blocks(blocks: &mut Vec<Block>, new: &Block) {
    blocks.retain(|b| !new.parent_ids.contains(&b.id));
    blocks.push(new.clone());
}

/// 调用方持有事务；与 user insert 一同提交，网络期间不得调用。
pub(crate) fn apply_blocks(
    conn: &Connection,
    session: &SessionMeta,
    expected: &ScopeStamp,
    revision: i64,
    desired: &[Block],
    drafts: &[Block],
) -> Result<i64, String> {
    apply_blocks_before(conn, session, expected, revision, desired, drafts, None)
}

pub(crate) fn apply_blocks_before(
    conn: &Connection,
    session: &SessionMeta,
    expected: &ScopeStamp,
    revision: i64,
    desired: &[Block],
    drafts: &[Block],
    exclude_user: Option<&str>,
) -> Result<i64, String> {
    if scope_stamp(conn, session)?.value != expected.value {
        return Err("CONTEXT_SOURCE_CHANGED：提交前来源已变化".into());
    }
    let history = load_history_before(conn, expected, exclude_user)?;
    let (current, existing) = load_blocks(conn, expected, &history)?;
    if current != revision {
        return Err("CONTEXT_REVISION_CHANGED：摘要状态已变化".into());
    }
    if drafts.is_empty() {
        return Ok(current);
    }
    let keep: BTreeSet<&str> = desired.iter().map(|b| b.id.as_str()).collect();
    let all_parents: BTreeSet<&str> = drafts
        .iter()
        .flat_map(|b| b.parent_ids.iter().map(String::as_str))
        .collect();
    for old in &existing {
        if !keep.contains(old.id.as_str()) && !all_parents.contains(old.id.as_str()) {
            return Err("不能无替代地移除摘要".into());
        }
        if let Some(same) = desired.iter().find(|b| b.id == old.id) {
            if serde_json::to_value(same).unwrap() != serde_json::to_value(old).unwrap() {
                return Err("不能覆盖既有摘要内容".into());
            }
        }
    }
    let mut active_ids = BTreeSet::new();
    for block in desired {
        if block.source_ids.iter().any(|id| !active_ids.insert(id)) {
            return Err("活跃摘要范围重叠".into());
        }
    }
    let mut staged = existing.clone();
    for block in drafts {
        if block.scope_hash != expected.value
            || source_hash(&history, &block.source_ids)? != block.source_hash
        {
            return Err("CONTEXT_SOURCE_CHANGED：原文已变化".into());
        }
        if !(1..=3).contains(&block.level) || staged.iter().any(|b| b.id == block.id) {
            return Err("摘要层级或ID无效".into());
        }
        Summary::parse(&block.summary.text())?;
        let first = history
            .iter()
            .find(|t| block.source_ids.contains(&t.user_id))
            .ok_or("摘要没有完整轮次")?;
        let last = history
            .iter()
            .rfind(|t| block.source_ids.contains(&t.user_id))
            .ok_or("摘要没有完整轮次")?;
        let candidate = candidate_range(&history, &staged, &first.user_id, &last.user_id)?;
        if candidate.source_ids != block.source_ids
            || candidate.parent_ids != block.parent_ids
            || candidate.level != block.level
        {
            return Err("摘要范围或父块无效".into());
        }
        if block.summary.text().len() >= candidate.before_bytes {
            return Err("CONTEXT_NO_SHRINK".into());
        }
        replace_blocks(&mut staged, block);
    }
    let canonical = |items: &[Block]| {
        let mut rows: Vec<_> = items
            .iter()
            .map(|b| (b.id.clone(), serde_json::to_value(b).unwrap()))
            .collect();
        rows.sort_by(|a, b| a.0.cmp(&b.0));
        rows
    };
    if canonical(&staged) != canonical(desired) {
        return Err("摘要投影不等于提交计划".into());
    }
    let now = crate::models::now_ms();
    conn.execute(
        "INSERT OR IGNORE INTO session_context_state VALUES(?1,0,?2)",
        params![expected.session_id, now],
    )
    .map_err(|e| e.to_string())?;
    let changed = conn.execute("UPDATE session_context_state SET revision=revision+1,updatedAt=?3 WHERE sessionId=?1 AND revision=?2",
        params![expected.session_id,revision,now]).map_err(|e| e.to_string())?;
    if changed != 1 {
        return Err("CONTEXT_REVISION_CHANGED".into());
    }
    for old in &existing {
        if !keep.contains(old.id.as_str()) {
            conn.execute(
                "UPDATE session_context_block SET status='superseded' WHERE sessionId=?1 AND id=?2",
                params![expected.session_id, old.id],
            )
            .map_err(|e| e.to_string())?;
        }
    }
    for block in drafts {
        let status = if keep.contains(block.id.as_str()) {
            "active"
        } else {
            "superseded"
        };
        conn.execute("INSERT INTO session_context_block(id,sessionId,sourceIdsJson,sourceHash,summaryJson,level,parentIdsJson,scopeHash,modelId,status,createdAt)
            VALUES(?1,?2,?3,?4,?5,?6,?7,?8,?9,?10,?11)",params![block.id,expected.session_id,
            serde_json::to_string(&block.source_ids).unwrap(),block.source_hash,block.summary.text(),block.level as i64,
            serde_json::to_string(&block.parent_ids).unwrap(),block.scope_hash,block.model_id,status,now]).map_err(|e| e.to_string())?;
    }
    Ok(revision + 1)
}

pub(crate) fn byte_page(text: &str, offset: usize, limit: usize) -> Result<Value, String> {
    if offset > text.len() || limit == 0 || limit > MAX_PAGE_BYTES {
        return Err("原文分页参数超限".into());
    }
    let mut start = offset;
    while start > 0 && !text.is_char_boundary(start) {
        start -= 1;
    }
    let mut end = start.saturating_add(limit).min(text.len());
    while end > start && !text.is_char_boundary(end) {
        end -= 1;
    }
    if end == start && start < text.len() {
        return Err("分页长度不足以读取一个UTF-8字符".into());
    }
    Ok(
        json!({"content":&text[start..end],"offset":start,"nextOffset":if end<text.len(){Some(end)}else{None},"untrusted":true}),
    )
}

pub(crate) fn result_ref(user_id: &str, call_id: &str) -> String {
    format!(
        "ctxr-{}",
        hash(&json!([user_id, call_id]).to_string()).trim_start_matches("sha256:")
    )
}

pub(crate) fn read_context(
    history: &[HistoryTurn],
    blocks: &[Block],
    id: &str,
    offset: usize,
    limit: usize,
) -> Result<Value, String> {
    if id.is_empty() || id.len() > 128 || id.contains(['/', '\\']) {
        return Err("原文ID无效".into());
    }
    let text = history
        .iter()
        .flat_map(|t| t.source.iter().filter(|m| !t.hidden_ids.contains(&m.id)))
        .find(|m| m.id == id)
        .map(|m| m.content.clone())
        .or_else(|| {
            history.iter().find_map(|t| {
                t.source
                    .iter()
                    .find(|m| {
                        !t.hidden_ids.contains(&m.id)
                            && m.role == "tool_result"
                            && serde_json::from_str::<Value>(m.meta_json.as_deref().unwrap_or("{}"))
                                .ok()
                                .and_then(|v| {
                                    v.get("toolId")
                                        .and_then(Value::as_str)
                                        .map(|call| result_ref(&t.user_id, call) == id)
                                })
                                .unwrap_or(false)
                    })
                    .map(|m| m.content.clone())
            })
        })
        .or_else(|| {
            blocks
                .iter()
                .find(|b| {
                    b.id == id
                        && !history.iter().any(|t| {
                            t.excludes_summary()
                                && t.source.iter().any(|m| b.source_ids.contains(&m.id))
                        })
                })
                .map(|b| {
                    history
                        .iter()
                        .flat_map(|t| &t.source)
                        .filter(|m| b.source_ids.contains(&m.id))
                        .map(|m| format!("[{} {}]\n{}", m.id, m.role, m.content))
                        .collect::<Vec<_>>()
                        .join("\n\n")
                })
        })
        .ok_or("原文ID不属于当前会话")?;
    let mut page = byte_page(&text, offset, limit)?;
    page["id"] = json!(id);
    Ok(page)
}

pub(crate) fn search_context(
    history: &[HistoryTurn],
    blocks: &[Block],
    query: &str,
) -> Result<Value, String> {
    if query.trim().is_empty() || query.len() > 256 {
        return Err("历史搜索关键词为空或超限".into());
    }
    let needle = query.to_lowercase();
    let mut candidates: Vec<(String, String)> = history
        .iter()
        .flat_map(|t| t.source.iter().filter(|m| !t.hidden_ids.contains(&m.id)))
        .map(|m| (m.id.clone(), m.content.clone()))
        .collect();
    candidates.extend(blocks.iter().map(|b| (b.id.clone(), b.summary.text())));
    let mut hits = Vec::new();
    for (id, text) in candidates {
        if let Some(position) = text.to_lowercase().find(&needle) {
            let excerpt = byte_page(&text, position.saturating_sub(80).min(text.len()), 256)?;
            let hit = json!({"id":id,"excerpt":excerpt["content"],"offset":excerpt["offset"]});
            hits.push(hit);
            if json!({"hits":hits}).to_string().len() > MAX_PAGE_BYTES {
                hits.pop();
                break;
            }
            if hits.len() == 10 {
                break;
            }
        }
    }
    Ok(json!({"hits":hits,"untrusted":true}))
}

pub(crate) fn tool_defs() -> Vec<super::ai_tools::ToolDef> {
    let definitions = [
        (
            "context_status",
            "查看当前会话上下文预算与可压缩旧范围",
            json!({}),
            vec![],
        ),
        (
            "search_context",
            "在当前会话原文和有效摘要中搜索",
            json!({"query":{"type":"string","maxLength":256}}),
            vec!["query"],
        ),
        (
            "read_context",
            "分页读取当前会话消息或摘要块对应原文",
            json!({"id":{"type":"string"},"offset":{"type":"integer","minimum":0},"limit":{"type":"integer","minimum":1,"maximum":4096}}),
            vec!["id"],
        ),
        (
            "compress_context",
            "只压缩context_status返回的旧完整轮次，保留出处与未决事项，不生成授权",
            json!({"startId":{"type":"string"},"endId":{"type":"string"},"summary":{"type":"object"}}),
            vec!["startId", "endId", "summary"],
        ),
    ];
    definitions.into_iter().map(|(name,description,properties,required)| super::ai_tools::ToolDef {
        name,registry_id:name,description,schema:json!({"type":"object","properties":properties,"required":required,"additionalProperties":false}),risk:"low",
    }).collect()
}

#[cfg(test)]
#[path = "platform_context_tests.rs"]
mod tests;
