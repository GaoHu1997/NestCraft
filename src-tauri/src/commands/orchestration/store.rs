//! CR-121 增量迁移、项目边界与追加事件；无真实进程工作。
use crate::models::{new_id, now_ms};
use rusqlite::{params, Connection, OptionalExtension};
use serde_json::Value;
pub fn ensure_schema(conn: &Connection) -> Result<(), String> {
    conn.execute_batch(r#"
    CREATE TABLE IF NOT EXISTS orchestration_flow (
        id TEXT PRIMARY KEY, projectId TEXT NOT NULL REFERENCES project(id) ON DELETE RESTRICT,
        scope TEXT NOT NULL CHECK(scope IN ('code','work')), name TEXT NOT NULL, description TEXT NOT NULL DEFAULT '',
        enabled INTEGER NOT NULL DEFAULT 0 CHECK(enabled IN (0,1)), draftRevision INTEGER NOT NULL CHECK(draftRevision>=1),
        draftJson TEXT NOT NULL CHECK(json_valid(draftJson)), publishedVersionId TEXT,
        lastPlannedAt INTEGER, nextPlannedAt INTEGER, createdAt INTEGER NOT NULL, updatedAt INTEGER NOT NULL,
        deletedAt INTEGER, templateId TEXT,
        UNIQUE(id,projectId),
        FOREIGN KEY(publishedVersionId,projectId) REFERENCES orchestration_flow_version(id,projectId) ON DELETE RESTRICT
    );
    -- BUG-079：名称唯一性只约束未删除任务；软删除任务不再占用名称（既有库由 db.rs 迁移重建表）。
    CREATE UNIQUE INDEX IF NOT EXISTS orchestration_flow_active_name ON orchestration_flow(projectId,scope,name) WHERE deletedAt IS NULL;
    CREATE TABLE IF NOT EXISTS orchestration_flow_version (
        id TEXT PRIMARY KEY, projectId TEXT NOT NULL, flowId TEXT NOT NULL, versionNo INTEGER NOT NULL CHECK(versionNo>0),
        definitionJson TEXT NOT NULL CHECK(json_valid(definitionJson)), definitionHash TEXT NOT NULL,
        publishedAt INTEGER NOT NULL, publishedBy TEXT NOT NULL,
        UNIQUE(id,projectId), UNIQUE(flowId,versionNo),
        FOREIGN KEY(flowId,projectId) REFERENCES orchestration_flow(id,projectId) ON DELETE RESTRICT
    );
    CREATE TRIGGER IF NOT EXISTS orchestration_version_immutable BEFORE UPDATE ON orchestration_flow_version BEGIN SELECT RAISE(ABORT,'已发布版本不可变'); END;
    CREATE TRIGGER IF NOT EXISTS orchestration_version_nodelete BEFORE DELETE ON orchestration_flow_version BEGIN SELECT RAISE(ABORT,'已发布版本保留用于追溯'); END;
    CREATE TRIGGER IF NOT EXISTS orchestration_published_owner BEFORE UPDATE OF publishedVersionId ON orchestration_flow
      WHEN NEW.publishedVersionId IS NOT NULL AND NOT EXISTS(SELECT 1 FROM orchestration_flow_version v WHERE v.id=NEW.publishedVersionId AND v.projectId=NEW.projectId AND v.flowId=NEW.id)
      BEGIN SELECT RAISE(ABORT,'发布版本不属于该流程'); END;
    CREATE TABLE IF NOT EXISTS orchestration_run (
        id TEXT PRIMARY KEY, projectId TEXT NOT NULL, flowId TEXT NOT NULL, versionId TEXT NOT NULL,
        trigger TEXT NOT NULL CHECK(trigger IN ('manual','cron','catchup')), plannedAt INTEGER,
        startedAt INTEGER, endedAt INTEGER, status TEXT NOT NULL CHECK(status IN ('queued','running','stopping','succeeded','failed','cancelled','waiting_human')),
        completionLevel TEXT NOT NULL DEFAULT 'complete' CHECK(completionLevel IN ('complete','partial')),
        reason TEXT, edgesJson TEXT NOT NULL CHECK(json_valid(edgesJson)), inputSnapshotsJson TEXT NOT NULL DEFAULT '{}' CHECK(json_valid(inputSnapshotsJson)),
        createdAt INTEGER NOT NULL, updatedAt INTEGER NOT NULL,
        UNIQUE(id,projectId), UNIQUE(projectId,flowId,plannedAt),
        FOREIGN KEY(flowId,projectId) REFERENCES orchestration_flow(id,projectId) ON DELETE RESTRICT,
        FOREIGN KEY(versionId,projectId) REFERENCES orchestration_flow_version(id,projectId) ON DELETE RESTRICT
    );
    CREATE INDEX IF NOT EXISTS orchestration_run_flow ON orchestration_run(flowId,createdAt DESC);
    CREATE TRIGGER IF NOT EXISTS orchestration_run_version_owner BEFORE INSERT ON orchestration_run
      WHEN NOT EXISTS(SELECT 1 FROM orchestration_flow_version v WHERE v.id=NEW.versionId AND v.projectId=NEW.projectId AND v.flowId=NEW.flowId)
      BEGIN SELECT RAISE(ABORT,'运行版本不属于该流程'); END;
    CREATE TRIGGER IF NOT EXISTS orchestration_run_source_immutable BEFORE UPDATE OF projectId,flowId,versionId,inputSnapshotsJson ON orchestration_run
      BEGIN SELECT RAISE(ABORT,'运行来源与快照不可变'); END;
    CREATE TABLE IF NOT EXISTS orchestration_node_run (
        id TEXT PRIMARY KEY, projectId TEXT NOT NULL, runId TEXT NOT NULL, nodeId TEXT NOT NULL, type TEXT NOT NULL,
        status TEXT NOT NULL CHECK(status IN ('pending','ready','running','waiting_human','succeeded','failed','cancelled','skipped','blocked')),
        attempt INTEGER NOT NULL CHECK(attempt>0), startedAt INTEGER, endedAt INTEGER, reason TEXT, failureClass TEXT,
        executionTaskId TEXT, executionAttemptId TEXT, inputText TEXT, outputText TEXT,
        consumedJson TEXT NOT NULL DEFAULT '[]' CHECK(json_valid(consumedJson)), usageJson TEXT NOT NULL DEFAULT '{}' CHECK(json_valid(usageJson)), artifactJson TEXT CHECK(artifactJson IS NULL OR json_valid(artifactJson)),
        createdAt INTEGER NOT NULL, updatedAt INTEGER NOT NULL,
        UNIQUE(id,projectId), UNIQUE(runId,nodeId,attempt),
        FOREIGN KEY(runId,projectId) REFERENCES orchestration_run(id,projectId) ON DELETE RESTRICT,
        FOREIGN KEY(executionTaskId,projectId) REFERENCES execution_task(id,projectId) ON DELETE RESTRICT
    );
    CREATE INDEX IF NOT EXISTS orchestration_nodes_run ON orchestration_node_run(runId,status);
    CREATE TRIGGER IF NOT EXISTS orchestration_terminal_node_immutable BEFORE UPDATE ON orchestration_node_run
      WHEN OLD.status IN ('succeeded','failed','cancelled','skipped','blocked')
      BEGIN SELECT RAISE(ABORT,'终态尝试不可覆盖，请创建新尝试'); END;
    CREATE TRIGGER IF NOT EXISTS orchestration_attempt_insert BEFORE INSERT ON orchestration_node_run
      WHEN NEW.executionAttemptId IS NOT NULL AND NOT EXISTS(SELECT 1 FROM execution_attempt a WHERE a.id=NEW.executionAttemptId AND a.projectId=NEW.projectId AND a.taskId=NEW.executionTaskId)
      BEGIN SELECT RAISE(ABORT,'执行尝试不属于当前项目任务'); END;
    CREATE TRIGGER IF NOT EXISTS orchestration_attempt_update BEFORE UPDATE OF executionTaskId,executionAttemptId,projectId ON orchestration_node_run
      WHEN NEW.executionAttemptId IS NOT NULL AND NOT EXISTS(SELECT 1 FROM execution_attempt a WHERE a.id=NEW.executionAttemptId AND a.projectId=NEW.projectId AND a.taskId=NEW.executionTaskId)
      BEGIN SELECT RAISE(ABORT,'执行尝试不属于当前项目任务'); END;
    CREATE TABLE IF NOT EXISTS orchestration_request (
      projectId TEXT NOT NULL REFERENCES project(id) ON DELETE RESTRICT, requestId TEXT NOT NULL,
      flowId TEXT NOT NULL, runId TEXT NOT NULL, createdAt INTEGER NOT NULL,
      PRIMARY KEY(projectId,requestId),
      FOREIGN KEY(flowId,projectId) REFERENCES orchestration_flow(id,projectId),
      FOREIGN KEY(runId,projectId) REFERENCES orchestration_run(id,projectId)
    );
    CREATE TABLE IF NOT EXISTS orchestration_action_request (
      projectId TEXT NOT NULL REFERENCES project(id) ON DELETE RESTRICT,
      requestId TEXT NOT NULL, flowId TEXT NOT NULL, revision INTEGER NOT NULL,
      action TEXT NOT NULL CHECK(action IN ('start','schedule_enable','schedule_pause')),
      versionId TEXT, runId TEXT,
      createdAt INTEGER NOT NULL, PRIMARY KEY(projectId,requestId),
      FOREIGN KEY(flowId,projectId) REFERENCES orchestration_flow(id,projectId) ON DELETE RESTRICT,
      FOREIGN KEY(versionId,projectId) REFERENCES orchestration_flow_version(id,projectId) ON DELETE RESTRICT,
      FOREIGN KEY(runId,projectId) REFERENCES orchestration_run(id,projectId) ON DELETE RESTRICT
    );
    CREATE TABLE IF NOT EXISTS orchestration_version_access (
      versionId TEXT NOT NULL, projectId TEXT NOT NULL, rootUri TEXT NOT NULL,
      sourcePathsHash TEXT, createdAt INTEGER NOT NULL, PRIMARY KEY(versionId,projectId),
      FOREIGN KEY(versionId,projectId) REFERENCES orchestration_flow_version(id,projectId) ON DELETE RESTRICT
    );
    CREATE TRIGGER IF NOT EXISTS orchestration_action_immutable BEFORE UPDATE ON orchestration_action_request
      BEGIN SELECT RAISE(ABORT,'编排操作回执只追加'); END;
    CREATE TRIGGER IF NOT EXISTS orchestration_action_nodelete BEFORE DELETE ON orchestration_action_request
      BEGIN SELECT RAISE(ABORT,'编排操作回执保留用于追溯'); END;
    CREATE TRIGGER IF NOT EXISTS orchestration_access_immutable BEFORE UPDATE ON orchestration_version_access
      BEGIN SELECT RAISE(ABORT,'运行目录与范围绑定不可覆盖'); END;
    CREATE TRIGGER IF NOT EXISTS orchestration_access_nodelete BEFORE DELETE ON orchestration_version_access
      BEGIN SELECT RAISE(ABORT,'运行目录与范围绑定保留用于追溯'); END;
    CREATE TABLE IF NOT EXISTS orchestration_event (
        seq INTEGER PRIMARY KEY AUTOINCREMENT, eventId TEXT NOT NULL UNIQUE, projectId TEXT NOT NULL REFERENCES project(id) ON DELETE RESTRICT,
        flowId TEXT, runId TEXT, nodeRunId TEXT, eventType TEXT NOT NULL,
        payloadJson TEXT NOT NULL CHECK(json_valid(payloadJson)), createdAt INTEGER NOT NULL,
        FOREIGN KEY(flowId,projectId) REFERENCES orchestration_flow(id,projectId) ON DELETE RESTRICT,
        FOREIGN KEY(runId,projectId) REFERENCES orchestration_run(id,projectId) ON DELETE RESTRICT,
        FOREIGN KEY(nodeRunId,projectId) REFERENCES orchestration_node_run(id,projectId) ON DELETE RESTRICT
    );
    CREATE INDEX IF NOT EXISTS orchestration_events_run ON orchestration_event(runId,seq);
    CREATE TRIGGER IF NOT EXISTS orchestration_event_immutable BEFORE UPDATE ON orchestration_event BEGIN SELECT RAISE(ABORT,'事件只追加'); END;
    CREATE TRIGGER IF NOT EXISTS orchestration_event_nodelete BEFORE DELETE ON orchestration_event BEGIN SELECT RAISE(ABORT,'事件只追加'); END;
    CREATE TABLE IF NOT EXISTS orchestration_authorization (
        projectId TEXT PRIMARY KEY REFERENCES project(id) ON DELETE RESTRICT, enabled INTEGER NOT NULL CHECK(enabled IN(0,1)),
        actor TEXT NOT NULL, reason TEXT NOT NULL, createdAt INTEGER NOT NULL, updatedAt INTEGER NOT NULL, rootUri TEXT NOT NULL DEFAULT ''
    );
    CREATE TABLE IF NOT EXISTS orchestration_usage (
        id TEXT PRIMARY KEY, projectId TEXT NOT NULL, runId TEXT NOT NULL, nodeRunId TEXT NOT NULL, callKey TEXT NOT NULL,
        cliId TEXT NOT NULL, modelId TEXT NOT NULL, providerId TEXT NOT NULL,
        inputTokens INTEGER, outputTokens INTEGER, cacheTokens INTEGER, cost REAL, createdAt INTEGER NOT NULL,
        UNIQUE(nodeRunId,callKey),
        FOREIGN KEY(runId,projectId) REFERENCES orchestration_run(id,projectId) ON DELETE RESTRICT,
        FOREIGN KEY(nodeRunId,projectId) REFERENCES orchestration_node_run(id,projectId) ON DELETE RESTRICT
    );
    CREATE TABLE IF NOT EXISTS orchestration_node_message (
        id TEXT PRIMARY KEY, projectId TEXT NOT NULL, runId TEXT NOT NULL, nodeRunId TEXT NOT NULL,
        seq INTEGER NOT NULL CHECK(seq>0),
        role TEXT NOT NULL CHECK(role IN ('user','assistant','tool_use','tool_result')),
        content TEXT NOT NULL, metaJson TEXT, createdAt INTEGER NOT NULL,
        UNIQUE(nodeRunId,seq),
        FOREIGN KEY(runId,projectId) REFERENCES orchestration_run(id,projectId) ON DELETE RESTRICT,
        FOREIGN KEY(nodeRunId,projectId) REFERENCES orchestration_node_run(id,projectId) ON DELETE RESTRICT
    );
    CREATE INDEX IF NOT EXISTS orchestration_node_messages ON orchestration_node_message(nodeRunId,seq);
    CREATE TRIGGER IF NOT EXISTS orchestration_message_immutable BEFORE UPDATE ON orchestration_node_message BEGIN SELECT RAISE(ABORT,'节点消息只追加'); END;
    CREATE TRIGGER IF NOT EXISTS orchestration_message_nodelete BEFORE DELETE ON orchestration_node_message BEGIN SELECT RAISE(ABORT,'节点消息只追加'); END;
    -- CR-136 / FEAT-031：整轮源码验收按 run 持久化轮次。验收阶段状态与运行状态分列，
    -- 不把 checking／rework_ready／limit_reached 等新字符串写入受约束的 orchestration_run.status。
    CREATE TABLE IF NOT EXISTS orchestration_acceptance_round (
        id TEXT PRIMARY KEY, projectId TEXT NOT NULL, runId TEXT NOT NULL,
        roundNo INTEGER NOT NULL CHECK(roundNo>0), roundId TEXT NOT NULL,
        maxRounds INTEGER NOT NULL CHECK(maxRounds>0),
        snapshotId TEXT NOT NULL, candidateNodeRunId TEXT NOT NULL,
        candidateAttempt INTEGER NOT NULL CHECK(candidateAttempt>0), candidateHash TEXT NOT NULL,
        status TEXT NOT NULL CHECK(status IN ('checking','collecting','passed','rework_ready','incomplete','limit_reached')),
        complete INTEGER NOT NULL CHECK(complete IN (0,1)),
        reportHash TEXT NOT NULL, reportJson TEXT NOT NULL CHECK(json_valid(reportJson)),
        receiptJson TEXT NOT NULL CHECK(json_valid(receiptJson)),
        createdAt INTEGER NOT NULL, updatedAt INTEGER NOT NULL,
        UNIQUE(runId,roundNo), UNIQUE(runId,roundId),
        FOREIGN KEY(runId,projectId) REFERENCES orchestration_run(id,projectId) ON DELETE RESTRICT
    );
    CREATE INDEX IF NOT EXISTS orchestration_acceptance_run ON orchestration_acceptance_round(runId,roundNo);
    CREATE TRIGGER IF NOT EXISTS orchestration_acceptance_immutable BEFORE UPDATE ON orchestration_acceptance_round
      BEGIN SELECT RAISE(ABORT,'验收轮次回执不可覆盖，请创建新轮次'); END;
    CREATE TRIGGER IF NOT EXISTS orchestration_acceptance_nodelete BEFORE DELETE ON orchestration_acceptance_round
      BEGIN SELECT RAISE(ABORT,'验收轮次保留用于追溯'); END;
    CREATE TABLE IF NOT EXISTS orchestration_rework_plan (
        id TEXT PRIMARY KEY, projectId TEXT NOT NULL, runId TEXT NOT NULL,
        roundNo INTEGER NOT NULL CHECK(roundNo>0), idempotencyKey TEXT NOT NULL,
        planJson TEXT NOT NULL CHECK(json_valid(planJson)), appliedAt INTEGER NOT NULL,
        createdAt INTEGER NOT NULL,
        UNIQUE(runId,roundNo), UNIQUE(projectId,idempotencyKey),
        FOREIGN KEY(runId,projectId) REFERENCES orchestration_run(id,projectId) ON DELETE RESTRICT
    );
    CREATE INDEX IF NOT EXISTS orchestration_rework_run ON orchestration_rework_plan(runId,roundNo);
    CREATE TRIGGER IF NOT EXISTS orchestration_rework_immutable BEFORE UPDATE ON orchestration_rework_plan
      BEGIN SELECT RAISE(ABORT,'返工计划只追加'); END;
    CREATE TRIGGER IF NOT EXISTS orchestration_rework_nodelete BEFORE DELETE ON orchestration_rework_plan
      BEGIN SELECT RAISE(ABORT,'返工计划保留用于追溯'); END;
    -- 启动即消费的验收轮次绑定。完成报告仍写 orchestration_acceptance_round；
    -- 本表保存 launch 时的 roundNo、候选/快照和尝试次数，重启复用当前轮。
    CREATE TABLE IF NOT EXISTS orchestration_acceptance_launch (
        id TEXT PRIMARY KEY, projectId TEXT NOT NULL, runId TEXT NOT NULL,
        roundNo INTEGER NOT NULL CHECK(roundNo>0), roundId TEXT NOT NULL,
        maxRounds INTEGER NOT NULL CHECK(maxRounds>0), snapshotId TEXT NOT NULL,
        candidateNodeRunId TEXT NOT NULL, candidateAttempt INTEGER NOT NULL CHECK(candidateAttempt>0),
        candidateHash TEXT NOT NULL, nodeRunId TEXT NOT NULL,
        attemptCount INTEGER NOT NULL CHECK(attemptCount>0),
        status TEXT NOT NULL CHECK(status IN ('running','completed','failed','exhausted')),
        createdAt INTEGER NOT NULL, updatedAt INTEGER NOT NULL,
        UNIQUE(runId,roundNo), UNIQUE(runId,nodeRunId),
        FOREIGN KEY(runId,projectId) REFERENCES orchestration_run(id,projectId) ON DELETE RESTRICT,
        FOREIGN KEY(nodeRunId,projectId) REFERENCES orchestration_node_run(id,projectId) ON DELETE RESTRICT
    );
    CREATE INDEX IF NOT EXISTS orchestration_acceptance_launch_run ON orchestration_acceptance_launch(runId,roundNo);
    -- CR-136 v3：原 r11 语义评审按 Feature/文档分区执行。每区保存完整输入哈希、
    -- 评审会话与执行身份、结论和受管原件；隐藏分区节点不进入运行投影。
    CREATE TABLE IF NOT EXISTS orchestration_review_partition (
        id TEXT PRIMARY KEY, projectId TEXT NOT NULL, runId TEXT NOT NULL,
        reviewNodeRunId TEXT NOT NULL, partitionId TEXT NOT NULL, kind TEXT NOT NULL,
        status TEXT NOT NULL CHECK(status IN ('pending','running','passed','failed','incomplete')),
        inputHash TEXT NOT NULL, byteLength INTEGER NOT NULL,
        nodeRunId TEXT, attempt INTEGER, sessionId TEXT, verdict TEXT, summary TEXT,
        issuesJson TEXT NOT NULL DEFAULT '[]' CHECK(json_valid(issuesJson)),
        conclusionJson TEXT, artifactJson TEXT NOT NULL CHECK(json_valid(artifactJson)),
        createdAt INTEGER NOT NULL, updatedAt INTEGER NOT NULL,
        UNIQUE(runId,reviewNodeRunId,partitionId),
        FOREIGN KEY(runId,projectId) REFERENCES orchestration_run(id,projectId) ON DELETE RESTRICT,
        FOREIGN KEY(reviewNodeRunId,projectId) REFERENCES orchestration_node_run(id,projectId) ON DELETE RESTRICT,
        FOREIGN KEY(nodeRunId,projectId) REFERENCES orchestration_node_run(id,projectId) ON DELETE RESTRICT
    );
    CREATE INDEX IF NOT EXISTS orchestration_review_partition_run ON orchestration_review_partition(runId,reviewNodeRunId,partitionId);
    -- CR-213：任务模板与全局模板共享同一表；全局模板 projectId 为 NULL，任一项目可管理同一行。
    CREATE TABLE IF NOT EXISTS orchestration_template (
        id TEXT PRIMARY KEY,
        scope TEXT NOT NULL CHECK(scope IN ('project','global')),
        projectId TEXT REFERENCES project(id) ON DELETE RESTRICT,
        name TEXT NOT NULL,
        description TEXT NOT NULL DEFAULT '',
        definitionJson TEXT NOT NULL CHECK(json_valid(definitionJson)),
        createdAt INTEGER NOT NULL,
        updatedAt INTEGER NOT NULL,
        CHECK ((scope='project' AND projectId IS NOT NULL) OR (scope='global' AND projectId IS NULL))
    );
    CREATE UNIQUE INDEX IF NOT EXISTS orchestration_template_project_name ON orchestration_template(projectId,name) WHERE scope='project';
    CREATE UNIQUE INDEX IF NOT EXISTS orchestration_template_global_name ON orchestration_template(name) WHERE scope='global';
    -- CR-220：模板只有项目/全局两类；默认全局模板初始化一次性标记，删除后不再重复写入。
    CREATE TABLE IF NOT EXISTS orchestration_template_meta (
        key TEXT PRIMARY KEY,
        value TEXT NOT NULL
    );
    "#).map_err(|e|e.to_string())?;
    let has_root = conn
        .prepare("PRAGMA table_info(orchestration_authorization)")
        .map_err(|e| e.to_string())?
        .query_map([], |r| r.get::<_, String>(1))
        .map_err(|e| e.to_string())?
        .filter_map(Result::ok)
        .any(|name| name == "rootUri");
    if !has_root {
        conn.execute_batch("ALTER TABLE orchestration_authorization ADD COLUMN rootUri TEXT NOT NULL DEFAULT ''; DELETE FROM orchestration_authorization;").map_err(|e|e.to_string())?;
    }
    let has_completion_level = conn
        .prepare("PRAGMA table_info(orchestration_run)")
        .map_err(|error| error.to_string())?
        .query_map([], |row| row.get::<_, String>(1))
        .map_err(|error| error.to_string())?
        .filter_map(Result::ok)
        .any(|name| name == "completionLevel");
    if !has_completion_level {
        conn.execute_batch("ALTER TABLE orchestration_run ADD COLUMN completionLevel TEXT NOT NULL DEFAULT 'complete' CHECK(completionLevel IN ('complete','partial'));")
            .map_err(|error| error.to_string())?;
    }
    let has_flow_column = |name: &str| -> Result<bool, String> {
        Ok(conn
            .prepare("PRAGMA table_info(orchestration_flow)")
            .map_err(|error| error.to_string())?
            .query_map([], |row| row.get::<_, String>(1))
            .map_err(|error| error.to_string())?
            .filter_map(Result::ok)
            .any(|column| column == name))
    };
    if !has_flow_column("deletedAt")? {
        conn.execute_batch("ALTER TABLE orchestration_flow ADD COLUMN deletedAt INTEGER;")
            .map_err(|error| error.to_string())?;
    }
    if !has_flow_column("templateId")? {
        conn.execute_batch("ALTER TABLE orchestration_flow ADD COLUMN templateId TEXT;")
            .map_err(|error| error.to_string())?;
    }
    // 旧版 rootUri 迁移曾把历史记录统一写成 enabled=0；它来自默认未授权，不是用户显式撤销。
    // 清除这类无目录的禁用记录，回到“无记录即默认授权”；显式撤销始终记录当前项目根目录。
    conn.execute(
        "DELETE FROM orchestration_authorization WHERE enabled=0 AND rootUri=''",
        [],
    )
    .map_err(|e| e.to_string())?;
    // CR-222：运行级节点执行器覆盖（失败重试/续跑改配 CLI、模型、思考等级）；仅追加表，不改发布版本。
    conn.execute_batch(
        r#"
    CREATE TABLE IF NOT EXISTS orchestration_run_node_executor (
        projectId TEXT NOT NULL, runId TEXT NOT NULL, nodeId TEXT NOT NULL, fromAttempt INTEGER NOT NULL CHECK(fromAttempt>0),
        cli TEXT NOT NULL, providerId TEXT NOT NULL, model TEXT NOT NULL, effort TEXT NOT NULL DEFAULT '', permission TEXT,
        createdAt INTEGER NOT NULL, updatedAt INTEGER NOT NULL,
        PRIMARY KEY(projectId, runId, nodeId, fromAttempt),
        FOREIGN KEY(runId, projectId) REFERENCES orchestration_run(id, projectId) ON DELETE RESTRICT
    );
    CREATE INDEX IF NOT EXISTS orchestration_run_node_executor_run ON orchestration_run_node_executor(projectId, runId);
    "#,
    )
    .map_err(|e| e.to_string())?;
    super::collaboration::ensure_schema(conn)?;
    super::plan_patch::ensure_schema(conn)?;
    super::review::ensure_schema(conn)
}
pub fn project(conn: &Connection, id: &str, scope: Option<&str>) -> Result<String, String> {
    let (kind, root): (String, String) = conn
        .query_row("SELECT type,rootUri FROM project WHERE id=?1", [id], |r| {
            Ok((r.get(0)?, r.get(1)?))
        })
        .map_err(|_| "项目不存在或已删除".to_string())?;
    if scope.is_some_and(|s| s != kind) {
        return Err("项目类型与流程入口不符".into());
    }
    Ok(root)
}
pub fn authorized(conn: &Connection, id: &str) -> Result<(), String> {
    let root = project(conn, id, None)?;
    let granted = conn
        .query_row(
            "SELECT enabled=1 AND rootUri=?2 FROM orchestration_authorization WHERE projectId=?1",
            params![id, root],
            |r| r.get::<_, bool>(0),
        )
        .optional()
        .map_err(|e| e.to_string())?;
    if granted == Some(false) {
        return Err(
            "permission_denied：项目编排执行已撤销或授权目录已变更，请在编排页重新授权".into(),
        );
    }
    Ok(())
}
pub fn version_access(conn: &Connection, pid: &str, version: &str) -> Result<(), String> {
    let bound: Option<String> = conn
        .query_row(
            "SELECT rootUri FROM orchestration_version_access WHERE projectId=?1 AND versionId=?2",
            params![pid, version],
            |row| row.get(0),
        )
        .optional()
        .map_err(|error| error.to_string())?;
    match bound {
        Some(bound) => {
            let root = project(conn, pid, None)?;
            let canonical = super::files::root(&root)?.to_string_lossy().into_owned();
            if canonical != bound {
                return Err(
                    "permission_denied：项目目录已改变，请按当前目录重新运行或启用定时".into(),
                );
            }
            Ok(())
        }
        None => authorized(conn, pid),
    }
}
pub fn run_access(conn: &Connection, pid: &str, run_id: &str) -> Result<(), String> {
    let version: String = conn
        .query_row(
            "SELECT versionId FROM orchestration_run WHERE projectId=?1 AND id=?2",
            params![pid, run_id],
            |row| row.get(0),
        )
        .map_err(|_| "运行不存在或不属于本项目".to_string())?;
    version_access(conn, pid, &version)
}
pub fn source_paths_hash(scope: &super::types::SourceScope) -> String {
    hash(serde_json::to_vec(&scope.paths).unwrap_or_default())
}
pub fn verify_source_paths(
    conn: &Connection,
    pid: &str,
    version: &str,
    scope: Option<&super::types::SourceScope>,
) -> Result<(), String> {
    let expected: Option<String> = conn
        .query_row(
            "SELECT sourcePathsHash FROM orchestration_version_access WHERE projectId=?1 AND versionId=?2",
            params![pid, version],
            |row| row.get(0),
        )
        .optional()
        .map_err(|error| error.to_string())?
        .flatten();
    if let Some(expected) = expected {
        let current = scope.ok_or("SOURCE_SCOPE_REQUIRED：缺少定时版本的源码范围")?;
        if source_paths_hash(current) != expected {
            return Err(
                "SOURCE_SCOPE_CHANGED：定时版本的源码路径范围已变化，请检查后重新启用".into(),
            );
        }
    }
    Ok(())
}
pub fn event(
    conn: &Connection,
    project_id: &str,
    flow_id: Option<&str>,
    run_id: Option<&str>,
    node_id: Option<&str>,
    kind: &str,
    payload: Value,
) -> Result<(), String> {
    conn.execute("INSERT INTO orchestration_event(eventId,projectId,flowId,runId,nodeRunId,eventType,payloadJson,createdAt) VALUES(?1,?2,?3,?4,?5,?6,?7,?8)",params![new_id("flowevt"),project_id,flow_id,run_id,node_id,kind,payload.to_string(),now_ms()]).map_err(|e|e.to_string())?;
    Ok(())
}
pub fn hash(text: impl AsRef<[u8]>) -> String {
    use sha2::{Digest, Sha256};
    format!("sha256:{:x}", Sha256::digest(text.as_ref()))
}

#[cfg(test)]
pub fn test_db() -> Connection {
    let c = Connection::open_in_memory().unwrap();
    c.execute_batch("PRAGMA foreign_keys=ON; CREATE TABLE project(id TEXT PRIMARY KEY,type TEXT NOT NULL,rootUri TEXT NOT NULL); INSERT INTO project VALUES('p','code','.'); INSERT INTO project VALUES('q','code','.');").unwrap();
    crate::commands::execution::ensure_schema(&c).unwrap();
    ensure_schema(&c).unwrap();
    c
}
