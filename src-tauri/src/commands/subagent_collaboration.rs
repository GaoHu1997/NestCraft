//! CR-231：聊天来源到公共协作协议的适配；只存身份及哈希，不接受正文事件。
use crate::commands::execution::collaboration as protocol;
use rusqlite::{Connection, OptionalExtension};
use serde::{Deserialize, Serialize};
use sha2::{Digest, Sha256};

#[derive(Clone, Copy, Debug, Deserialize, Serialize, PartialEq, Eq)]
#[serde(rename_all = "snake_case")]
pub(super) enum Retention {
    MetadataOnly,
    AuthorizedArtifacts,
}

#[derive(Clone, Debug, Deserialize)]
#[serde(deny_unknown_fields, rename_all = "camelCase")]
pub(super) struct Options {
    pub retention_mode: Retention,
}

#[derive(Clone, Debug, Serialize, Deserialize)]
#[serde(deny_unknown_fields, rename_all = "camelCase")]
pub(super) struct Source {
    pub parent_session_id: String,
    pub parent_turn_id: String,
    pub agent_id: String,
    pub generation: u64,
    pub cli: String,
    pub permission: String,
}

#[derive(Clone, Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub(super) struct Contract {
    pub project_id: String,
    pub binding_id: String,
    pub trace_id: String,
    pub request_id: String,
    pub source: Source,
    pub retention: Retention,
}

pub(super) fn digest(value: &impl Serialize) -> Result<String, String> {
    let bytes = serde_json::to_vec(value).map_err(|_| "SUBAGENT_CONTRACT_ENCODING")?;
    Ok(format!("{:x}", Sha256::digest(bytes)))
}

fn valid_identity(value: &str) -> bool {
    !value.is_empty() && value.len() <= 256 && !value.chars().any(char::is_control)
}

/// 只有可信宿主调用身份参与命名；参数或任务中伪造 agentId 不会改变它。
pub(super) fn agent_id(session: &str, turn: &str, call: &str) -> Result<String, String> {
    if ![session, turn, call].into_iter().all(valid_identity) {
        return Err("SUBAGENT_CONTRACT_HOST_ID_REQUIRED".into());
    }
    Ok(format!(
        "agent-{}",
        digest(&("chat-subagent-v1", session, turn, call))?
    ))
}

pub(super) struct Attempt<'a> {
    pub project: &'a str,
    pub source: Source,
    pub call_id: &'a str,
    pub operation: &'a str,
    pub feature: Option<&'a str>,
    pub authorization_hash: String,
    pub input_hash: String,
    pub previous: Option<&'a Contract>,
    pub retention: Retention,
}

/// 宿主调用回执查找；只读公共请求，不创建第二份续接请求表。
pub(super) fn previous_call(
    conn: &Connection,
    project: &str,
    session: &str,
    turn: &str,
    call: &str,
    operation: &str,
    expected_agent: &str,
    input_hash: &str,
    authority_hash: &str,
) -> Result<Option<Contract>, String> {
    agent_id(session, turn, call)?;
    let key = format!(
        "chat-request-{}",
        digest(&(operation, session, turn, call))?
    );
    let prior: Option<(String, String)> = conn.query_row(
        "SELECT id,bindingId FROM collaboration_request WHERE projectId=?1 AND sourceKind='chat_subagent' AND idempotencyKey=?2",
        rusqlite::params![project, key], |row| Ok((row.get(0)?, row.get(1)?)))
        .optional().map_err(|_| "SUBAGENT_CONTRACT_RECEIPT_UNAVAILABLE")?;
    let Some((request_id, binding_id)) = prior else {
        return Ok(None);
    };
    let binding = owned_binding(conn, project, session, &binding_id)?;
    let source: Source =
        serde_json::from_str(&binding.source_id).map_err(|_| "SUBAGENT_BINDING_SOURCE_INVALID")?;
    if source.agent_id != expected_agent
        || source.parent_turn_id != turn
        || binding.input_manifest_hash != input_hash
        || binding.authorization_ref != format!("chat-authority-{authority_hash}")
    {
        return Err("SUBAGENT_CONTRACT_IDEMPOTENCY_CONFLICT".into());
    }
    Ok(Some(Contract {
        project_id: project.into(),
        binding_id,
        trace_id: binding.trace_id,
        request_id,
        source,
        retention: match binding.retention {
            protocol::RetentionMode::MetadataOnly => Retention::MetadataOnly,
            protocol::RetentionMode::AuthorizedArtifacts => Retention::AuthorizedArtifacts,
        },
    }))
}

pub(super) fn register(conn: &Connection, host: Attempt<'_>) -> Result<(Contract, bool), String> {
    agent_id(
        &host.source.parent_session_id,
        &host.source.parent_turn_id,
        host.call_id,
    )?;
    if host.source.generation == 0 || !valid_identity(&host.source.agent_id) {
        return Err("SUBAGENT_CONTRACT_SOURCE_INVALID".into());
    }
    if host.previous.is_some_and(|previous| {
        previous.project_id != host.project
            || previous.source.parent_session_id != host.source.parent_session_id
            || previous.source.agent_id != host.source.agent_id
            || previous.source.generation >= host.source.generation
    }) {
        return Err("SUBAGENT_CONTRACT_PREVIOUS_INVALID".into());
    }
    let source_id =
        serde_json::to_string(&host.source).map_err(|_| "SUBAGENT_CONTRACT_ENCODING")?;
    let key = digest(&(
        host.operation,
        &host.source.parent_session_id,
        &host.source.parent_turn_id,
        host.call_id,
    ))?;
    let request_digest = digest(&(
        &source_id,
        &host.authorization_hash,
        &host.input_hash,
        host.retention,
    ))?;
    let registration = protocol::register(
        conn,
        &protocol::RegisterInput {
            project_id: host.project.into(),
            source_kind: protocol::SourceKind::ChatSubagent,
            source_id,
            source_attempt: host.source.generation.to_string(),
            trace_id: host.previous.map(|previous| previous.trace_id.clone()),
            parent_binding_id: host.previous.map(|previous| previous.binding_id.clone()),
            feature_id: host.feature.map(str::to_owned),
            work_package_ref: None,
            execution: None,
            authorization_ref: format!("chat-authority-{}", host.authorization_hash),
            input_manifest_hash: host.input_hash,
            plan_revision: 1,
            retention: match host.retention {
                Retention::MetadataOnly => protocol::RetentionMode::MetadataOnly,
                Retention::AuthorizedArtifacts => protocol::RetentionMode::AuthorizedArtifacts,
            },
            expected_previous_binding_id: None,
            idempotency_key: format!("chat-request-{key}"),
            request_digest,
        },
    )?;
    Ok((
        Contract {
            project_id: host.project.into(),
            binding_id: registration.binding.id,
            trace_id: registration.binding.trace_id,
            request_id: registration.request_id,
            source: host.source,
            retention: host.retention,
        },
        registration.created,
    ))
}

/// 排队意图不抢占当前代次；已领取或已终结的较新尝试使旧代次失效。
/// 状态复用公共请求账本，不建立第二份运行状态或调度表。
pub(super) fn assert_generation(
    conn: &Connection,
    project: &str,
    trace: &str,
    source: &Source,
) -> Result<(), String> {
    let mut statement = conn.prepare(
        "SELECT b.bindingJson,r.phase FROM collaboration_binding b
         JOIN collaboration_request r ON r.projectId=b.projectId AND r.bindingId=b.id
         WHERE b.projectId=?1 AND b.traceId=?2 AND b.sourceKind='chat_subagent' AND r.phase!='prepared'"
    ).map_err(|_| "SUBAGENT_GENERATION_LEDGER_UNAVAILABLE")?;
    let rows = statement
        .query_map(rusqlite::params![project, trace], |row| {
            Ok((row.get::<_, String>(0)?, row.get::<_, String>(1)?))
        })
        .map_err(|_| "SUBAGENT_GENERATION_LEDGER_UNAVAILABLE")?;
    for row in rows {
        let (body, _) = row.map_err(|_| "SUBAGENT_GENERATION_LEDGER_UNAVAILABLE")?;
        let binding: protocol::Binding =
            serde_json::from_str(&body).map_err(|_| "SUBAGENT_BINDING_SOURCE_INVALID")?;
        let observed: Source = serde_json::from_str(&binding.source_id)
            .map_err(|_| "SUBAGENT_BINDING_SOURCE_INVALID")?;
        if observed.parent_session_id == source.parent_session_id
            && observed.agent_id == source.agent_id
            && observed.generation > source.generation
        {
            return Err("SUBAGENT_GENERATION_SUPERSEDED".into());
        }
    }
    Ok(())
}

fn assert_previous_finished(conn: &Connection, contract: &Contract) -> Result<(), String> {
    let mut statement = conn.prepare(
        "SELECT b.bindingJson FROM collaboration_binding b
         JOIN collaboration_request r ON r.projectId=b.projectId AND r.bindingId=b.id
         WHERE b.projectId=?1 AND b.traceId=?2 AND b.sourceKind='chat_subagent' AND r.phase IN ('launching','started')"
    ).map_err(|_| "SUBAGENT_GENERATION_LEDGER_UNAVAILABLE")?;
    let rows = statement
        .query_map(
            rusqlite::params![contract.project_id, contract.trace_id],
            |row| row.get::<_, String>(0),
        )
        .map_err(|_| "SUBAGENT_GENERATION_LEDGER_UNAVAILABLE")?;
    for row in rows {
        let binding: protocol::Binding =
            serde_json::from_str(&row.map_err(|_| "SUBAGENT_GENERATION_LEDGER_UNAVAILABLE")?)
                .map_err(|_| "SUBAGENT_BINDING_SOURCE_INVALID")?;
        let source: Source = serde_json::from_str(&binding.source_id)
            .map_err(|_| "SUBAGENT_BINDING_SOURCE_INVALID")?;
        if source.parent_session_id == contract.source.parent_session_id
            && source.agent_id == contract.source.agent_id
            && source.generation < contract.source.generation
        {
            return Err("SUBAGENT_PREVIOUS_GENERATION_NOT_FINISHED".into());
        }
    }
    Ok(())
}

fn generation_transaction<T>(
    conn: &Connection,
    action: impl FnOnce() -> Result<T, String>,
) -> Result<T, String> {
    let name = format!(
        "chat_generation_{}",
        crate::models::new_id("fence").replace('-', "_")
    );
    conn.execute_batch(&format!("SAVEPOINT {name}"))
        .map_err(|_| "SUBAGENT_GENERATION_STORAGE")?;
    match action() {
        Ok(value) => {
            conn.execute_batch(&format!("RELEASE SAVEPOINT {name}"))
                .map_err(|_| "SUBAGENT_GENERATION_STORAGE")?;
            Ok(value)
        }
        Err(error) => {
            let _ = conn.execute_batch(&format!(
                "ROLLBACK TO SAVEPOINT {name}; RELEASE SAVEPOINT {name}"
            ));
            Err(error)
        }
    }
}

pub(super) fn claim(conn: &Connection, contract: &Contract) -> Result<(), String> {
    generation_transaction(conn, || {
        assert_generation(
            conn,
            &contract.project_id,
            &contract.trace_id,
            &contract.source,
        )?;
        assert_previous_finished(conn, contract)?;
        if !protocol::try_start(conn, &contract.project_id, &contract.request_id)? {
            return Err("SUBAGENT_CONTRACT_ALREADY_CLAIMED_NO_REPLAY".into());
        }
        Ok(())
    })
}

pub(super) fn started(conn: &Connection, contract: &Contract) -> Result<(), String> {
    generation_transaction(conn, || {
        assert_generation(
            conn,
            &contract.project_id,
            &contract.trace_id,
            &contract.source,
        )?;
        protocol::mark_started(conn, &contract.project_id, &contract.request_id)?;
        protocol::record_event(
            conn,
            &contract.project_id,
            &contract.binding_id,
            "process-started",
            &protocol::EventData {
                kind: protocol::EventKind::Started,
                reason_code: None,
                input_tokens: None,
                output_tokens: None,
                artifact_available: None,
            },
        )?;
        Ok(())
    })
}

/// 错误正文/输出绝不传进协议；只有固定状态分类进入公共事件。
pub(super) fn finished(conn: &Connection, contract: &Contract, state: &str) -> Result<(), String> {
    let (outcome, kind, reason) = match state {
        "done" => (
            protocol::Outcome::Succeeded,
            protocol::EventKind::Succeeded,
            "CLI_COMPLETED",
        ),
        "stopped" => (
            protocol::Outcome::Cancelled,
            protocol::EventKind::Cancelled,
            "CLI_CANCELLED",
        ),
        "failed" => (
            protocol::Outcome::Failed,
            protocol::EventKind::Failed,
            "CLI_FAILED",
        ),
        _ => (
            protocol::Outcome::Unknown,
            protocol::EventKind::Unknown,
            "SOURCE_UNAVAILABLE",
        ),
    };
    protocol::finish_request(conn, &contract.project_id, &contract.request_id, outcome)?;
    protocol::record_event(
        conn,
        &contract.project_id,
        &contract.binding_id,
        "last-observed-result",
        &protocol::EventData {
            kind,
            reason_code: Some(reason.into()),
            input_tokens: None,
            output_tokens: None,
            artifact_available: None,
        },
    )?;
    Ok(())
}

/// 持久化记录不能冒充临时进程仍在运行；查询从不触发注册或启动。
pub(super) fn trace(
    conn: &Connection,
    project: &str,
    session: &str,
    trace_id: &str,
    binding_cursor: Option<&str>,
) -> Result<serde_json::Value, String> {
    let cursor = binding_cursor
        .map(|id| owned_binding(conn, project, session, id))
        .transpose()?;
    if cursor
        .as_ref()
        .is_some_and(|binding| binding.trace_id != trace_id)
    {
        return Err("SUBAGENT_TRACE_CURSOR_MISMATCH".into());
    }
    let mut statement = conn
        .prepare(
            "SELECT bindingJson FROM collaboration_binding WHERE projectId=?1 AND traceId=?2
         AND (?3 IS NULL OR createdAt>?4 OR (createdAt=?4 AND id>?3))
         ORDER BY createdAt,id LIMIT 257",
        )
        .map_err(|_| "SUBAGENT_TRACE_STORAGE")?;
    let rows = statement
        .query_map(
            rusqlite::params![
                project,
                trace_id,
                cursor.as_ref().map(|binding| &binding.id),
                cursor
                    .as_ref()
                    .map(|binding| binding.created_at)
                    .unwrap_or(0)
            ],
            |row| row.get::<_, String>(0),
        )
        .map_err(|_| "SUBAGENT_TRACE_STORAGE")?;
    let mut bindings = Vec::new();
    for row in rows {
        let binding: protocol::Binding =
            serde_json::from_str(&row.map_err(|_| "SUBAGENT_TRACE_STORAGE")?)
                .map_err(|_| "SUBAGENT_TRACE_SOURCE_INVALID")?;
        bindings.push(binding);
    }
    if bindings.is_empty() && cursor.is_none() {
        return Err("SUBAGENT_TRACE_NOT_FOUND".into());
    }
    let has_more = bindings.len() > 256;
    bindings.truncate(256);
    let next_cursor = if has_more {
        bindings.last().map(|binding| binding.id.clone())
    } else {
        None
    };
    let mut observations = Vec::new();
    for binding in bindings {
        if binding.source_kind != protocol::SourceKind::ChatSubagent {
            return Err("SUBAGENT_TRACE_SESSION_DENIED".into());
        }
        let source: Source = serde_json::from_str(&binding.source_id)
            .map_err(|_| "SUBAGENT_TRACE_SOURCE_INVALID")?;
        if source.parent_session_id != session {
            return Err("SUBAGENT_TRACE_SESSION_DENIED".into());
        }
        let latest_seq:i64=conn.query_row(
            "SELECT COALESCE(MAX(seq),0) FROM collaboration_event WHERE projectId=?1 AND bindingId=?2",
            rusqlite::params![project,binding.id],|row|row.get(0)).map_err(|_| "SUBAGENT_TRACE_STORAGE")?;
        let after_seq = latest_seq.saturating_sub(256).max(0);
        observations.push(serde_json::json!({
            "bindingId":binding.id, "traceId":binding.trace_id, "source":source,
            "lastObserved":protocol::events(conn, project, &binding.id, after_seq, 256)?,
            "earlierEventsOmitted":after_seq>0,"eventsAfterSeq":after_seq,
            "liveState":"not_inferred", "automaticReplay":false,
        }));
    }
    Ok(
        serde_json::json!({"observations":observations,"hasMoreBindings":has_more,"nextBindingCursor":next_cursor}),
    )
}

pub(super) fn owned_binding(
    conn: &Connection,
    project: &str,
    session: &str,
    binding_id: &str,
) -> Result<protocol::Binding, String> {
    let binding = protocol::get_binding(conn, project, binding_id)?;
    if binding.source_kind != protocol::SourceKind::ChatSubagent {
        return Err("SUBAGENT_BINDING_SESSION_DENIED".into());
    }
    let source: Source =
        serde_json::from_str(&binding.source_id).map_err(|_| "SUBAGENT_BINDING_SOURCE_INVALID")?;
    if source.parent_session_id != session {
        return Err("SUBAGENT_BINDING_SESSION_DENIED".into());
    }
    Ok(binding)
}

#[derive(Debug, Deserialize)]
#[serde(deny_unknown_fields, rename_all = "camelCase")]
pub(super) struct FileSelection {
    pub path: String,
    pub sha256: String,
    pub byte_length: u64,
    pub media_type: String,
}

#[derive(Debug, Deserialize)]
#[serde(tag = "action", rename_all = "snake_case", deny_unknown_fields)]
pub(super) enum Command {
    Trace {
        #[serde(rename = "traceId")]
        trace_id: String,
        #[serde(default, rename = "bindingCursor")]
        binding_cursor: Option<String>,
    },
    Publish {
        #[serde(rename = "bindingId")]
        binding_id: String,
        #[serde(rename = "producerRevision")]
        producer_revision: u64,
        artifacts: Vec<FileSelection>,
    },
    Read {
        #[serde(rename = "handoffId")]
        handoff_id: String,
        #[serde(rename = "artifactId")]
        artifact_id: String,
        offset: u64,
        length: u64,
    },
    Revoke {
        #[serde(rename = "bindingId")]
        binding_id: String,
    },
}

pub(super) fn publish(
    conn: &Connection,
    project: &str,
    root: &std::path::Path,
    binding: &protocol::Binding,
    revision: u64,
    files: Vec<FileSelection>,
    mut verify_permission: impl FnMut(&FileSelection) -> Result<(), String>,
) -> Result<protocol::Handoff, String> {
    generation_transaction(conn, || {
        let source: Source = serde_json::from_str(&binding.source_id)
            .map_err(|_| "SUBAGENT_BINDING_SOURCE_INVALID")?;
        assert_generation(conn, project, &binding.trace_id, &source)?;
        if binding.retention != protocol::RetentionMode::AuthorizedArtifacts {
            return Err("SUBAGENT_METADATA_ONLY_NO_ARTIFACTS".into());
        }
        if files.is_empty() || files.len() > 32 {
            return Err("SUBAGENT_ARTIFACT_SELECTION_LIMIT".into());
        }
        let mut artifacts = Vec::new();
        for file in files {
            if !matches!(file.media_type.as_str(), "text/plain" | "application/json") {
                return Err("SUBAGENT_ARTIFACT_MEDIA_UNSUPPORTED".into());
            }
            verify_permission(&file)?;
            artifacts.push(protocol::ArtifactRef {
                id: format!("file-{}", digest(&file.path)?),
                path: file.path,
                sha256: file.sha256,
                byte_length: file.byte_length,
                media_type: file.media_type,
                authorization_ref: binding.authorization_ref.clone(),
            });
        }
        protocol::publish_handoff(
            conn,
            project,
            root,
            &protocol::HandoffInput {
                binding_id: binding.id.clone(),
                port_id: "chat-result".into(),
                schema_id: "chat-artifacts".into(),
                schema_version: 1,
                producer_revision: revision,
                artifacts,
                evidence_refs: Vec::new(),
                unresolved_issues: Vec::new(),
                completeness: protocol::Completeness::Complete,
            },
        )
    })
}
