//! SQLite 初始化与迁移。
//!
//! 设计依据 docs/DB/DB-FEAT-001-知识授权与工作台数据设计.md（ADR-001）：
//! 正文（需求/知识）保存在 Markdown 文件，SQLite 保存索引、授权、配置与会话。

use rusqlite::Connection;
use std::path::Path;
use std::sync::Mutex;

static CONN: Mutex<Option<Connection>> = Mutex::new(None);
static DB_DIR: Mutex<Option<std::path::PathBuf>> = Mutex::new(None);
static DB_PATH: Mutex<Option<std::path::PathBuf>> = Mutex::new(None);
/// CR-165：WAL 只读连接池（最多驻留 4 个预热连接），使高频只读命令不再在单一 `CONN` Mutex 上与写事务排队。
static READ_POOL: Mutex<Vec<Connection>> = Mutex::new(Vec::new());
const READ_POOL_MAX_IDLE: usize = 4;

/// BUG-046：共享主连接等待写锁的时长。与 MCP 连接（ai_tools.rs:111）和
/// LLD-CR060 的跨进程约定一致；足以覆盖知识库快照发布的短暂持锁。
pub const BUSY_TIMEOUT_MS: u64 = 5000;

/// CR-163：结构迁移代数，保存在 SQLite 内置 `PRAGMA user_version` 中。
///
/// 启动期曾把全部 `CREATE/ALTER/UPDATE` 逐条执行，每条语句在 WAL 下都会独立提交并
/// 触发一次 `FlushFileBuffers`；新库冷启动仅开库阶段实测 8.29s～36.48s。现在记录代数，
/// 已升级的库直接跳过整套结构迁移，只为「新库 / 升级」保留一次完整执行。
///
/// **任何新增或修改 `migrate()`、`deployment::migrate`、`knowledge::{entities,auto,compile,
/// compile_host}::migrate` 的 DDL 或一次性回填后，必须递增 `SCHEMA_VERSION`**，否则已升级
/// 的库会跳过新迁移，导致运行期缺表/缺列。
///
/// BUG-078：6 → 7，让既有 v6 库创建 `orchestration_template_meta`（CR-220 默认全局模板标记）
/// 与 `orchestration_run_node_executor`（CR-222 运行节点执行器覆盖）。
/// CR-226：7 → 8，为既有 v7 库补建模型检测历史表 `model_detect_history`（复用 CR-193 v1 结构）。
/// BUG-079：8 → 9，把 `orchestration_flow` 的任务名称唯一约束改为只约束未删除任务的部分唯一索引。
pub const SCHEMA_VERSION: i64 = 9;

/// BUG-046：是否可识别的并发写冲突。SQLite 的 busy/snapshot 两类扩展码都归到这里，
/// 供上层给出「可直接重试」的提示，而不是伪装成配置损坏。
pub fn is_busy_error(error: &str) -> bool {
    let lower = error.to_ascii_lowercase();
    lower.contains("database is locked")
        || lower.contains("database table is locked")
        || lower.contains("sqlite_busy")
        || lower.contains("busy_snapshot")
}

/// 打开（或创建）数据库并执行迁移。多线程共享一个连接（rusqlite 单写者足够）。
pub fn init(path: &Path) -> Result<(), String> {
    init_connection(path, true)
}
/// MCP clients attach to the live desktop DB; they do not own its workers and
/// must never mark the desktop's in-flight snapshot/publication interrupted.
pub(crate) fn init_client(path: &Path) -> Result<(), String> {
    init_connection(path, false)
}
fn init_connection(path: &Path, recover: bool) -> Result<(), String> {
    let conn = Connection::open(path).map_err(|e| e.to_string())?;
    // BUG-046：知识库后台经 knowledge_connection() 另开连接写同一 WAL 库，与共享主连接
    // 真正并发。SQLite 默认 busy_timeout=0，任何锁等待都会立即放弃并报 database is locked。
    // 取值与 MCP 连接（ai_tools.rs）及跨进程约定（LLD-CR060）一致。
    conn.busy_timeout(std::time::Duration::from_millis(BUSY_TIMEOUT_MS))
        .map_err(|e| e.to_string())?;
    // CR-163：`synchronous=NORMAL` 在 WAL 下仍保证事务原子性与进程崩溃后可恢复，
    // 但不再对每次提交调用 `FlushFileBuffers`。这是冷启动开库从「秒级」回到「毫秒级」的关键。
    // `temp_store=MEMORY` 让排序/临时表不进磁盘；`mmap_size` 减少大索引查询的 read 次数。
    conn.execute_batch(
        "PRAGMA journal_mode = WAL;
         PRAGMA synchronous = NORMAL;
         PRAGMA foreign_keys = ON;
         PRAGMA temp_store = MEMORY;
         PRAGMA cache_size = -16000;
         PRAGMA mmap_size = 67108864;",
    )
    .map_err(|e| e.to_string())?;

    // CR-163：结构迁移按代数门控。已升级的库不再重跑数百条 DDL 与全表回填 UPDATE。
    let applied: i64 = conn
        .query_row("PRAGMA user_version", [], |row| row.get(0))
        .map_err(|e| e.to_string())?;
    if applied < SCHEMA_VERSION {
        migrate(&conn)?;
        crate::commands::servers::deployment::migrate(&conn)?;
        crate::commands::knowledge::entities::migrate(&conn)?;
        crate::commands::knowledge::auto::migrate(&conn)?;
        // CR-117：编纂候选账本与发布 journal（幂等建表；不改动已有 user/知识表）。
        crate::commands::knowledge::compile::migrate(&conn)?;
        crate::commands::knowledge::compile_host::migrate(&conn)?;
        conn.execute_batch(&format!("PRAGMA user_version = {SCHEMA_VERSION};"))
            .map_err(|e| e.to_string())?;
    }

    // CR-200：旧空白/带草稿未发送会话迁移（先备份校验再清理/迁移；备份失败保留旧数据）。
    // 每次桌面启动检查幂等标记，避免仅在 schema_version 升级时执行而漏掉已有最新结构库。
    if recover {
        let data_dir = path.parent().unwrap_or_else(|| Path::new("."));
        if let Err(error) = crate::commands::chat::migrate_cr200_drafts(&conn, data_dir) {
            eprintln!("CR-200 旧空白会话迁移未执行（保留原数据）：{error}");
        }
    }
    // 以下迁移内含「上次进程中断状态回收」，必须每次启动都执行（即使结构已是最新）。
    // 两者内部均为 `CREATE ... IF NOT EXISTS` + 幂等 UPDATE，在 NORMAL 下成本可忽略。
    crate::commands::knowledge::performance::migrate(&conn)?;
    crate::commands::knowledge::snapshot::migrate(&conn)?;
    crate::commands::servers::deployment::recover_after_restart(&conn)?;
    if recover {
        crate::commands::knowledge::performance::recover_interrupted(&conn)?;
        crate::commands::knowledge::snapshot::recover_interrupted(&conn)?;
    }
    *DB_PATH.lock().map_err(|_| "数据库路径锁不可用")? = Some(path.to_path_buf());
    // CR-051 r6：登记应用数据目录（workbench.db 所在目录），供头像等受管文件使用。
    *DB_DIR.lock().unwrap() = path.parent().map(|p| p.to_path_buf());
    if let Ok(mut pool) = READ_POOL.lock() {
        pool.clear();
    }
    *CONN.lock().unwrap() = Some(conn);
    Ok(())
}

/// Attach a previously authenticated read-only stdio connection without
/// migrations, recovery or opening a second database.
pub(crate) fn attach_consumer_stdio(conn: Connection) -> Result<(), String> {
    let mut active = CONN.lock().map_err(|e| e.to_string())?;
    if active.is_some()
        || !conn
            .is_readonly(rusqlite::DatabaseName::Main)
            .map_err(|e| e.to_string())?
    {
        return Err("EXECUTION_SCOPE_NOT_AUTHORIZED".into());
    }
    *active = Some(conn);
    Ok(())
}

/// 应用数据目录（db 文件所在目录）；未初始化时显式报错，不猜测路径。
pub fn data_dir() -> Result<std::path::PathBuf, String> {
    DB_DIR
        .lock()
        .map_err(|e| e.to_string())?
        .clone()
        .ok_or_else(|| "db not initialized".to_string())
}

/// Knowledge workers use bounded admission before opening this connection.
/// Other business commands keep the existing shared connection unchanged.
pub fn knowledge_connection() -> Result<Connection, String> {
    let path = DB_PATH
        .lock()
        .map_err(|_| "数据库路径锁不可用")?
        .clone()
        .ok_or("db not initialized")?;
    let conn = Connection::open_with_flags(
        path,
        rusqlite::OpenFlags::SQLITE_OPEN_READ_WRITE | rusqlite::OpenFlags::SQLITE_OPEN_NO_MUTEX,
    )
    .map_err(|e| e.to_string())?;
    conn.busy_timeout(std::time::Duration::from_millis(250))
        .map_err(|e| e.to_string())?;
    conn.execute_batch("PRAGMA foreign_keys=ON; PRAGMA cache_size=-8192;")
        .map_err(|e| e.to_string())?;
    Ok(conn)
}

/// 供命令模块获取共享连接。
pub fn conn() -> Result<std::sync::MutexGuard<'static, Option<Connection>>, String> {
    CONN.lock().map_err(|e| e.to_string())
}

fn open_readonly_connection(path: &Path) -> Result<Connection, String> {
    let conn = Connection::open_with_flags(
        path,
        rusqlite::OpenFlags::SQLITE_OPEN_READ_ONLY | rusqlite::OpenFlags::SQLITE_OPEN_NO_MUTEX,
    )
    .map_err(|e| e.to_string())?;
    conn.busy_timeout(std::time::Duration::from_millis(BUSY_TIMEOUT_MS))
        .map_err(|e| e.to_string())?;
    conn.execute_batch(
        "PRAGMA temp_store = MEMORY;
         PRAGMA cache_size = -8192;
         PRAGMA mmap_size = 67108864;",
    )
    .map_err(|e| e.to_string())?;
    Ok(conn)
}

/// CR-165：在只读连接池上无锁并发执行只读查询；若处于 `attach_consumer_stdio`（无独立 `DB_PATH`）
/// 则平滑回退到共享 `CONN`，保证所有宿主与 stdio 消费者模式完全兼容。
pub fn with_read_conn<T>(f: impl FnOnce(&Connection) -> Result<T, String>) -> Result<T, String> {
    let db_path = DB_PATH
        .lock()
        .map_err(|_| "数据库路径锁不可用".to_string())?
        .clone();
    let Some(path) = db_path else {
        let guard = conn()?;
        let active = guard.as_ref().ok_or_else(|| "db not initialized".to_string())?;
        return f(active);
    };
    let pooled = READ_POOL.lock().ok().and_then(|mut pool| pool.pop());
    let read_conn = match pooled {
        Some(existing) => existing,
        None => open_readonly_connection(&path)?,
    };
    let result = f(&read_conn);
    if let Ok(mut pool) = READ_POOL.lock() {
        if pool.len() < READ_POOL_MAX_IDLE {
            pool.push(read_conn);
        }
    }
    result
}

fn migrate(conn: &Connection) -> Result<(), String> {
    conn.execute_batch(
        r#"
        CREATE TABLE IF NOT EXISTS schema_version (
            version INTEGER PRIMARY KEY,
            appliedAt INTEGER NOT NULL
        );

        -- 项目（DB-FEAT-001 §2）
        CREATE TABLE IF NOT EXISTS project (
            id TEXT PRIMARY KEY,
            name TEXT NOT NULL,
            type TEXT NOT NULL CHECK (type IN ('code','work')),
            rootUri TEXT NOT NULL,
            createdAt INTEGER NOT NULL,
            updatedAt INTEGER NOT NULL
        );

        -- 需求索引（仅派生投影，正文的唯一事实来源在 Markdown）
        CREATE TABLE IF NOT EXISTS requirement_index (
            projectId TEXT NOT NULL,
            entityId TEXT NOT NULL,
            type TEXT NOT NULL,
            parentId TEXT,
            title TEXT NOT NULL,
            status TEXT,
            owner TEXT,
            sourceUri TEXT NOT NULL,
            contentHash TEXT,
            indexedAt INTEGER NOT NULL,
            PRIMARY KEY (projectId, entityId),
            UNIQUE (projectId, sourceUri)
        );
        -- CR-163：项目卡片的需求进度统计（按项目 + 类型 + 状态聚合）改为单条 SQL，
        -- 需要覆盖索引避免每个项目回表扫描全部需求节点。
        CREATE INDEX IF NOT EXISTS idx_requirement_index_proj_type_status
            ON requirement_index(projectId, type, status);

        -- 知识库与条目索引
        CREATE TABLE IF NOT EXISTS knowledge_library (
            id TEXT PRIMARY KEY,
            name TEXT NOT NULL,
            sourceKind TEXT NOT NULL DEFAULT 'managed-directory',
            sourceRef TEXT NOT NULL,
            revision INTEGER NOT NULL DEFAULT 0,
            enabled INTEGER NOT NULL DEFAULT 1,
            createdAt INTEGER NOT NULL
        );
        CREATE TABLE IF NOT EXISTS knowledge_note_index (
            libraryId TEXT NOT NULL,
            noteId TEXT NOT NULL,
            title TEXT NOT NULL,
            relativeUri TEXT NOT NULL,
            contentHash TEXT,
            updatedAt INTEGER NOT NULL,
            PRIMARY KEY (libraryId, noteId),
            UNIQUE (libraryId, relativeUri)
        );

        -- CR-088：派生双链索引（可删可重建，事实来源仍是 Markdown 文件）
        CREATE TABLE IF NOT EXISTS kb_link (
            libraryId TEXT NOT NULL,
            sourceNoteId TEXT NOT NULL,
            sourcePath TEXT NOT NULL,
            sourceRevision TEXT NOT NULL,
            ordinal INTEGER NOT NULL,
            rawTarget TEXT NOT NULL,
            name TEXT NOT NULL,
            targetPath TEXT,
            targetNoteId TEXT,
            heading TEXT,
            state TEXT NOT NULL,
            snippet TEXT NOT NULL,
            PRIMARY KEY (libraryId, sourceNoteId, ordinal)
        );
        CREATE INDEX IF NOT EXISTS kb_link_target ON kb_link(libraryId, targetNoteId);
        CREATE INDEX IF NOT EXISTS kb_link_source ON kb_link(libraryId, sourceNoteId);

        -- CR-089：本地语义向量（int8，派生数据，可删可重建）
        CREATE TABLE IF NOT EXISTS kb_embed (
            libraryId TEXT NOT NULL,
            noteId TEXT NOT NULL,
            chunkKey TEXT NOT NULL,
            sourcePath TEXT NOT NULL,
            revision TEXT NOT NULL,
            modelId TEXT NOT NULL,
            modelVersion TEXT NOT NULL,
            dim INTEGER NOT NULL,
            vector BLOB NOT NULL,
            preview TEXT NOT NULL,
            updatedAt INTEGER NOT NULL,
            PRIMARY KEY (libraryId, noteId, chunkKey)
        );
        CREATE INDEX IF NOT EXISTS kb_embed_library ON kb_embed(libraryId, noteId);

        -- 项目-知识库授权（无记录即拒绝）
        CREATE TABLE IF NOT EXISTS project_library_grant (
            projectId TEXT NOT NULL,
            libraryId TEXT NOT NULL,
            readAllowed INTEGER NOT NULL DEFAULT 0,
            updatedAt INTEGER NOT NULL,
            actor TEXT,
            PRIMARY KEY (projectId, libraryId)
        );

        -- 模型供应商 / 密钥 / 端点 / 模型（CR-012 语义）
        CREATE TABLE IF NOT EXISTS provider (
            id TEXT PRIMARY KEY,
            name TEXT NOT NULL,
            protocol TEXT NOT NULL,            -- anthropic | openai
            disabled INTEGER NOT NULL DEFAULT 0,
            headersJson TEXT,                  -- 高级请求头
            fingerprintJson TEXT,              -- 指纹检测结果
            createdAt INTEGER NOT NULL,
            updatedAt INTEGER NOT NULL
        );
        CREATE TABLE IF NOT EXISTS provider_key (
            id TEXT PRIMARY KEY,
            providerId TEXT NOT NULL REFERENCES provider(id) ON DELETE CASCADE,
            alias TEXT,
            secretRef TEXT NOT NULL,           -- 指向受管密钥存储的引用，不存明文
            masked TEXT NOT NULL DEFAULT '',
            enabled INTEGER NOT NULL DEFAULT 1,
            createdAt INTEGER NOT NULL
        );
        CREATE TABLE IF NOT EXISTS provider_endpoint (
            id TEXT PRIMARY KEY,
            providerId TEXT NOT NULL REFERENCES provider(id) ON DELETE CASCADE,
            protocol TEXT NOT NULL,            -- anthropic | openai
            baseUrl TEXT NOT NULL,
            enabled INTEGER NOT NULL DEFAULT 1,
            createdAt INTEGER NOT NULL
        );
        CREATE TABLE IF NOT EXISTS model (
            id TEXT PRIMARY KEY,
            providerId TEXT NOT NULL REFERENCES provider(id) ON DELETE CASCADE,
            modelId TEXT NOT NULL,
            displayName TEXT NOT NULL,
            text INTEGER NOT NULL DEFAULT 1,
            vision INTEGER NOT NULL DEFAULT 0,
            imageGen INTEGER NOT NULL DEFAULT 0,
            effortsJson TEXT NOT NULL DEFAULT '{}',   -- 思考档位表（off/low/.../max -> wire 拼写）
            defaultEffort TEXT,
            contextWindow INTEGER,
            maxTokens INTEGER,
            createdAt INTEGER NOT NULL,
            UNIQUE (providerId, modelId)
        );

        -- CLI SDK（CR-012：codex/claude/grok）
        CREATE TABLE IF NOT EXISTS cli_sdk (
            id TEXT PRIMARY KEY,               -- codex | claude | grok
            package TEXT NOT NULL,
            enabled INTEGER NOT NULL DEFAULT 1,
            installState TEXT NOT NULL DEFAULT 'unknown', -- installed | not-installed | checking | error
            version TEXT,
            path TEXT,
            updatedAt INTEGER NOT NULL
        );

        -- 能力注册（tool/resource/prompt/skill/client-command）
        CREATE TABLE IF NOT EXISTS capability (
            id TEXT PRIMARY KEY,
            kind TEXT NOT NULL,
            name TEXT NOT NULL,
            description TEXT,
            sourceRef TEXT,
            schemaJson TEXT,
            risk TEXT NOT NULL DEFAULT 'low',  -- low | medium | high
            enabled INTEGER NOT NULL DEFAULT 1,
            builtin INTEGER NOT NULL DEFAULT 0,
            createdAt INTEGER NOT NULL
        );
        CREATE UNIQUE INDEX IF NOT EXISTS idx_capability_kind_name ON capability(kind, name);

        -- MCP 服务器配置（stdio/http）
        CREATE TABLE IF NOT EXISTS mcp_server (
            id TEXT PRIMARY KEY,
            name TEXT NOT NULL,
            transport TEXT NOT NULL,           -- stdio | http
            command TEXT,
            argsJson TEXT,
            envJson TEXT,
            url TEXT,
            enabled INTEGER NOT NULL DEFAULT 1,
            toolsJson TEXT,                    -- 已发现的工具清单缓存
            createdAt INTEGER NOT NULL
        );
        CREATE UNIQUE INDEX IF NOT EXISTS idx_mcp_name ON mcp_server(name);

        -- 会话与消息
        CREATE TABLE IF NOT EXISTS session (
            id TEXT PRIMARY KEY,
            projectId TEXT,
            serverId TEXT,
            title TEXT NOT NULL DEFAULT '新会话',
            cliId TEXT,
            providerId TEXT,
            modelId TEXT,
            effort TEXT,
            draft TEXT NOT NULL DEFAULT '',
            unread TEXT,                       -- none|success|failed|green|red|yellow
            createdAt INTEGER NOT NULL,
            updatedAt INTEGER NOT NULL,
            -- CR-069：会话运行通道。'cli' 走既有 CLI 进程；'platform' 由平台主代理作答。
            -- 旧库由 migrate_session_runner 补列并回填 'cli'，行为与升级前一致。
            runner TEXT NOT NULL DEFAULT 'cli' CHECK (runner IN ('cli','platform')),
            -- CR-104：会话权限档位（default/plan/agent/auto/full）；NULL 视为 default。
            -- 旧库由 migrate_cr095_session_permission 补列，不批量回填。
            permissionMode TEXT
        );
        CREATE TABLE IF NOT EXISTS message (
            id TEXT PRIMARY KEY,
            sessionId TEXT NOT NULL REFERENCES session(id) ON DELETE CASCADE,
            role TEXT NOT NULL,                -- user | assistant | tool_use | tool_result | system
            content TEXT NOT NULL,
            metaJson TEXT,                     -- 工具名/参数/结果/子代理/用量等结构化附加
            refsJson TEXT,                     -- 结构化上下文引用
            gitContextJson TEXT,               -- 消息当时的 Git 基线
            createdAt INTEGER NOT NULL
        );
        CREATE INDEX IF NOT EXISTS idx_message_session ON message(sessionId, createdAt);
        CREATE INDEX IF NOT EXISTS idx_message_role_created ON message(role, createdAt);
        CREATE INDEX IF NOT EXISTS idx_message_created ON message(createdAt);

        -- 设置（全局默认，键值；scope 预留 project）
        CREATE TABLE IF NOT EXISTS setting_default (
            scope TEXT NOT NULL DEFAULT 'global',
            key TEXT NOT NULL,
            value TEXT,
            updatedAt INTEGER NOT NULL,
            PRIMARY KEY (scope, key)
        );

        -- 项目 UI 偏好（CR-006：左栏 file/git 等）
        CREATE TABLE IF NOT EXISTS project_ui_preference (
            projectId TEXT PRIMARY KEY,
            key TEXT NOT NULL,
            value TEXT,
            updatedAt INTEGER NOT NULL,
            UNIQUE (projectId, key)
        );

        -- 服务器主机（TermX 逻辑对齐：地址/端口/认证/分组/状态）
        CREATE TABLE IF NOT EXISTS server_host (
            id TEXT PRIMARY KEY,
            name TEXT NOT NULL,
            host TEXT NOT NULL,
            port INTEGER NOT NULL DEFAULT 22,
            username TEXT NOT NULL,
            authType TEXT NOT NULL DEFAULT 'password', -- password | key
            secretRef TEXT,                            -- 密码/密钥的受管引用
            groupTag TEXT,
            createdAt INTEGER NOT NULL
        );
        "#
    )
    .map_err(|e| e.to_string())?;

    migrate_session_feature_binding(conn)?;
    migrate_mcp_oauth(conn)?;
    migrate_cr051_display_icons(conn)?;
    migrate_cr037_native_binding(conn)?;
    crate::commands::knowledge::permissions::migrate(conn)?;
    crate::commands::knowledge::ai::migrate(conn)?;
    // CR-063：会话历史分页索引（DB-CR063）。
    migrate_cr063_session_page_index(conn)?;
    // CR-065：会话置顶字段与索引重建（DB-CR064）。
    migrate_cr065_session_pin(conn)?;
    // CR-196：会话归档表（只增不改 session 表，既有历史查询默认排除已归档）。
    crate::commands::chat::ensure_session_archive_table(conn)?;
    // CR-069：会话运行通道，旧记录默认 'cli'（DB-CR069）。
    migrate_session_runner(conn)?;
    // CR-104：会话权限档位（默认 NULL＝default），供本地搜索范围按会话收紧（DB-CR104）。
    migrate_cr095_session_permission(conn)?;
    crate::commands::chat_worktree::migrate(conn)?;
    crate::commands::external_chat::ledger::migrate(conn)?;
    // CR-070：平台摘要与精确回放（原 message 保留）。
    crate::commands::platform_context::migrate(conn)?;
    // CR-030-D1：知识切片与全文索引最小表集（FTS 虚表在库首次发布时创建，不在此建）。
    crate::commands::kb_index::migrate_cr030_knowledge_index(conn)?;
    // CR-058：模型检测历史（DB-CR058）。
    migrate_cr058_model_probe(conn)?;
    // CR-193：三题整数指纹检测历史（独立表；旧 20 针历史保留不删、不混读）。
    // CR-059：密钥协议与模型范围、模型排序、生图配置（DB-CR059）。
    migrate_cr059_model_config(conn)?;
    migrate_cr085_provider_metadata(conn)?;
    // CR-059 / BUG-CR059-01 二期：跨进程待审批命令（DB-CR059 §5.1）。
    migrate_cr059_pending_approval(conn)?;
    // CR-072：项目管理／知识库／服务器扩展字段（DB-CR072）。纯增量、幂等。
    migrate_cr072(conn)?;
    // CR-078：概览页日程 / 待办两表与索引（DB-CR078）。纯新增、幂等。
    migrate_cr078(conn)?;
    // CR-226：模型检测历史记录（DB-CR226，复用 CR-193 v1 同名表结构）。纯新增、幂等。
    migrate_cr226_model_detect_history(conn)?;
    // CR-208 / FEAT-005：逆向特性评分台账与来源台账两表与索引（DB-CR208）。纯新增、幂等。
    crate::commands::orchestration::reverse_score::ensure_schema(conn)?;
    // CR-216：数据库设计模型（一表一模型）与字段/Feature 关联存入应用 SQLite，不再写 docs/DB 文件。
    crate::commands::design_model::ensure_schema(conn)?;
    // CR-047 / FEAT-019 基线：任务执行账本、工作包义务与检查点（DB-FEAT-019 / DB-CR047 的 M0 子集）。
    crate::commands::execution::ensure_schema(conn)?;
    crate::commands::orchestration::store::ensure_schema(conn)?;
    // BUG-079：既有库把 orchestration_flow 表级名称唯一约束迁移为仅约束未删除任务的部分唯一索引。
    migrate_orchestration_flow_active_name(conn)?;
    crate::commands::requirement_orchestration::ensure_schema(conn)?;
    // CR-032 / FEAT-004/005 基线：双向同步共同基线、批次与目标写入日志（DB-CR032 的 M0 子集）。
    crate::commands::sync::ensure_schema(conn)?;
    // CR-092 / FEAT-026：个人记忆派生表 memory_item / memory_profile（DB-FEAT-026）。纯新增、幂等。
    crate::commands::memory_store::ensure_schema(conn)?;
    // CR-171：全平台 Token 用量免 JSON 解析物化索引表 & AI 会话回合检查点快照表。
    conn.execute_batch(
        "CREATE TABLE IF NOT EXISTS usage_message_parsed (
            msgRowId INTEGER PRIMARY KEY,
            createdAt INTEGER NOT NULL,
            source TEXT NOT NULL,
            providerId TEXT,
            modelId TEXT,
            cliId TEXT,
            inputTokens INTEGER NOT NULL,
            outputTokens INTEGER NOT NULL,
            cacheTokens INTEGER NOT NULL,
            metaLen INTEGER NOT NULL DEFAULT 0
        );
        CREATE INDEX IF NOT EXISTS idx_usage_msg_parsed_created ON usage_message_parsed(createdAt);
        CREATE TABLE IF NOT EXISTS usage_agg_state (
            id INTEGER PRIMARY KEY CHECK (id = 1),
            lastMsgRowId INTEGER NOT NULL DEFAULT 0,
            totalMsgRows INTEGER NOT NULL DEFAULT 0
        );
        CREATE TABLE IF NOT EXISTS chat_turn_checkpoint (
            id TEXT PRIMARY KEY,
            sessionId TEXT NOT NULL,
            projectId TEXT NOT NULL,
            turnMessageId TEXT,
            label TEXT NOT NULL,
            workspaceRoot TEXT NOT NULL,
            treeOid TEXT NOT NULL,
            headOid TEXT,
            branch TEXT,
            changedCount INTEGER NOT NULL DEFAULT 0,
            createdAt INTEGER NOT NULL
        );
        CREATE INDEX IF NOT EXISTS idx_chat_checkpoint_session ON chat_turn_checkpoint(sessionId, createdAt DESC);",
    )
    .map_err(|e| e.to_string())?;
    // CR-107：运行恢复由 GUI 受管宿主初始化执行；普通 MCP 辅助进程打开数据库不触发恢复。

    let now = chrono::Utc::now().timestamp_millis();
    conn.execute(
        "INSERT OR IGNORE INTO schema_version (version, appliedAt) VALUES (1, ?1)",
        [now],
    )
    .map_err(|e| e.to_string())?;
    // CR-061：不再写入任何内置预置模型供应商。
    // 老装用户库里遗留的预置供应商由用户自行在设置中删除（界面已有删除入口，
    // 删除时会连带清理其独占密钥），不做自动清理——避免替用户做不可逆决定。
    Ok(())
}

/// CR-059 / BUG-CR059-01 二期：内置 AI 工具进程与主应用跨进程共享的待审批命令表。
///
/// `ssh_exec` 运行在独立的 stdio 工具进程里，无法直接调用主应用的进程内审批表，
/// 因此高风险命令的待批请求落到这张表；主应用轮询后弹出审批卡片，用户在 GUI 里
/// 批准/拒绝，工具进程按 requestId 读取结论。过期清理由主应用在轮询时顺带完成。
fn migrate_cr059_pending_approval(conn: &Connection) -> Result<(), String> {
    conn.execute_batch(
        "CREATE TABLE IF NOT EXISTS tool_approval (
            id TEXT PRIMARY KEY,
            hostId TEXT NOT NULL,
            command TEXT NOT NULL,
            risk TEXT NOT NULL DEFAULT 'high',
            -- pending | approved | rejected | expired
            status TEXT NOT NULL DEFAULT 'pending',
            origin TEXT NOT NULL DEFAULT 'builtin-tool',
            createdAt INTEGER NOT NULL,
            decidedAt INTEGER,
            note TEXT
         );
         CREATE INDEX IF NOT EXISTS idx_tool_approval_status ON tool_approval(status, createdAt DESC);",
    )
    .map_err(|e| e.to_string())?;
    Ok(())
}

/// CR-063：会话历史分页索引（DB-CR063）。只建索引、不改表；重复执行幂等。
/// 三个索引分别覆盖 project-only / server-only / project+server 同时等值的排序前缀。
fn migrate_cr063_session_page_index(conn: &Connection) -> Result<(), String> {
    conn.execute_batch(
        "CREATE INDEX IF NOT EXISTS idx_session_project_updated ON session(projectId, updatedAt DESC, id DESC);
         CREATE INDEX IF NOT EXISTS idx_session_server_updated ON session(serverId, updatedAt DESC, id DESC);
         CREATE INDEX IF NOT EXISTS idx_session_scope_updated ON session(projectId, serverId, updatedAt DESC, id DESC);",
    )
    .map_err(|e| e.to_string())
}

/// CR-065：会话置顶字段与索引重建（DB-CR064）。幂等：列已存在则跳过 ALTER，索引已含 pinnedAt 则跳过重建。
fn migrate_cr065_session_pin(conn: &Connection) -> Result<(), String> {
    let has_column: bool = {
        let mut stmt = conn
            .prepare("PRAGMA table_info(session)")
            .map_err(|e| e.to_string())?;
        let names: Vec<String> = stmt
            .query_map([], |row| row.get::<_, String>(1))
            .map_err(|e| e.to_string())?
            .filter_map(|r| r.ok())
            .collect();
        names.iter().any(|name| name == "pinnedAt")
    };
    if !has_column {
        conn.execute(
            "ALTER TABLE session ADD COLUMN pinnedAt INTEGER NOT NULL DEFAULT 0",
            [],
        )
        .map_err(|e| e.to_string())?;
    }

    let index_fresh: i64 = conn
        .query_row(
            "SELECT COUNT(*) FROM sqlite_master WHERE type='index' AND name='idx_session_project_updated' AND sql LIKE '%pinnedAt%'",
            [],
            |row| row.get(0),
        )
        .map_err(|e| e.to_string())?;
    if index_fresh == 0 {
        conn.execute_batch(
            "DROP INDEX IF EXISTS idx_session_project_updated;
             DROP INDEX IF EXISTS idx_session_server_updated;
             DROP INDEX IF EXISTS idx_session_scope_updated;
             CREATE INDEX IF NOT EXISTS idx_session_project_updated ON session(projectId, pinnedAt DESC, updatedAt DESC, id DESC);
             CREATE INDEX IF NOT EXISTS idx_session_server_updated ON session(serverId, pinnedAt DESC, updatedAt DESC, id DESC);
             CREATE INDEX IF NOT EXISTS idx_session_scope_updated ON session(projectId, serverId, pinnedAt DESC, updatedAt DESC, id DESC);",
        )
        .map_err(|e| e.to_string())?;
    }
    Ok(())
}

/// CR-072：项目管理／知识库／服务器扩展字段（DB-CR072）。纯增量 ALTER，幂等可重复执行。
fn migrate_cr072(conn: &Connection) -> Result<(), String> {
    fn columns(conn: &Connection, table: &str) -> Result<Vec<String>, String> {
        let mut stmt = conn
            .prepare(&format!("PRAGMA table_info({})", table))
            .map_err(|e| e.to_string())?;
        let names = stmt
            .query_map([], |row| row.get::<_, String>(1))
            .map_err(|e| e.to_string())?
            .filter_map(Result::ok)
            .collect::<Vec<String>>();
        Ok(names)
    }
    let mut batch = String::new();
    let project_cols = columns(conn, "project")?;
    if !project_cols.iter().any(|n| n == "owner") {
        batch.push_str("ALTER TABLE project ADD COLUMN owner TEXT NOT NULL DEFAULT '';\n");
    }
    if !project_cols.iter().any(|n| n == "description") {
        batch.push_str("ALTER TABLE project ADD COLUMN description TEXT NOT NULL DEFAULT '';\n");
    }
    if !project_cols.iter().any(|n| n == "tagsJson") {
        batch.push_str("ALTER TABLE project ADD COLUMN tagsJson TEXT NOT NULL DEFAULT '[]';\n");
    }
    let kb_cols = columns(conn, "knowledge_library")?;
    if !kb_cols.iter().any(|n| n == "owner") {
        batch
            .push_str("ALTER TABLE knowledge_library ADD COLUMN owner TEXT NOT NULL DEFAULT '';\n");
    }
    if !kb_cols.iter().any(|n| n == "description") {
        batch.push_str(
            "ALTER TABLE knowledge_library ADD COLUMN description TEXT NOT NULL DEFAULT '';\n",
        );
    }
    let host_cols = columns(conn, "server_host")?;
    for (col, def) in [
        ("os", "TEXT"),
        ("lastSeenAt", "INTEGER"),
        ("cpuPct", "REAL"),
        ("memPct", "REAL"),
        ("diskPct", "REAL"),
    ] {
        if !host_cols.iter().any(|n| n == col) {
            batch.push_str(&format!(
                "ALTER TABLE server_host ADD COLUMN {} {};\n",
                col, def
            ));
        }
    }
    if !batch.is_empty() {
        conn.execute_batch(&batch).map_err(|e| e.to_string())?;
    }
    Ok(())
}

fn migrate_cr078(conn: &Connection) -> Result<(), String> {
    // CR-078 / DB-CR078：日程与待办。软删除（deletedAt）；endDate >= startDate 用 CHECK 约束兜底，
    // 应用层在保存前另做校验给出中文错误。颜色白名单用 CHECK，防止界面之外的脏数据。
    conn.execute_batch(
        r#"
        CREATE TABLE IF NOT EXISTS schedule_event (
            id        TEXT PRIMARY KEY,
            title     TEXT NOT NULL,
            startDate TEXT NOT NULL,
            endDate   TEXT NOT NULL CHECK (endDate >= startDate),
            allDay    INTEGER NOT NULL DEFAULT 1,
            startTime TEXT NOT NULL DEFAULT '',
            endTime   TEXT NOT NULL DEFAULT '',
            note      TEXT NOT NULL DEFAULT '',
            color     TEXT NOT NULL DEFAULT 'blue' CHECK (color IN ('blue','green','amber','violet','rose')),
            createdAt INTEGER NOT NULL,
            updatedAt INTEGER NOT NULL,
            deletedAt INTEGER
        );
        CREATE INDEX IF NOT EXISTS idx_schedule_event_range
            ON schedule_event(startDate, endDate) WHERE deletedAt IS NULL;
        CREATE TABLE IF NOT EXISTS schedule_todo (
            id        TEXT PRIMARY KEY,
            date      TEXT NOT NULL,
            title     TEXT NOT NULL,
            done      INTEGER NOT NULL DEFAULT 0,
            createdAt INTEGER NOT NULL,
            updatedAt INTEGER NOT NULL,
            deletedAt INTEGER
        );
        CREATE INDEX IF NOT EXISTS idx_schedule_todo_date
            ON schedule_todo(date) WHERE deletedAt IS NULL;
        "#,
    )
    .map_err(|e| e.to_string())?;
    // 用量聚合按时间跨会话查询的索引（DB-CR078 §4.3）；只读查询用，删掉即回退。
    conn.execute_batch(
        r#"
        CREATE INDEX IF NOT EXISTS idx_message_createdAt ON message(createdAt);
        "#,
    )
    .map_err(|e| e.to_string())?;
    Ok(())
}

fn migrate_cr058_model_probe(conn: &Connection) -> Result<(), String> {
    conn.execute_batch(
        r#"
        CREATE TABLE IF NOT EXISTS model_probe_history (
            id                TEXT PRIMARY KEY,
            providerId        TEXT NOT NULL,
            providerName      TEXT NOT NULL,
            modelId           TEXT NOT NULL,
            modelDisplayName  TEXT NOT NULL,
            protocol          TEXT NOT NULL,
            score             INTEGER NOT NULL,
            grade             TEXT NOT NULL,
            verdict           TEXT NOT NULL,
            channel           TEXT NOT NULL,
            summary           TEXT NOT NULL,
            durationMs        INTEGER NOT NULL,
            resultJson        TEXT NOT NULL,
            createdAt         INTEGER NOT NULL
        );
        CREATE INDEX IF NOT EXISTS idx_model_probe_history_created ON model_probe_history(createdAt DESC);
        "#,
    ).map_err(|e| e.to_string())?;
    Ok(())
}

/// CR-226：模型检测历史记录表（DB-CR226）。
/// 结构与 CR-193 v1 一致；既有数据库若已存在同名表（v1 创建、v4 起未使用）则幂等保留，
/// 不删旧数据、不改列。SCHEMA_VERSION 7 → 8 让既有 v7 库也能补建。
pub(crate) fn migrate_cr226_model_detect_history(conn: &Connection) -> Result<(), String> {
    conn.execute_batch(
        r#"
        CREATE TABLE IF NOT EXISTS model_detect_history (
            id                TEXT PRIMARY KEY,
            providerId        TEXT NOT NULL,
            providerName      TEXT NOT NULL,
            modelId           TEXT NOT NULL,
            modelDisplayName  TEXT NOT NULL,
            protocol          TEXT NOT NULL,
            state             TEXT NOT NULL,
            topName           TEXT NOT NULL,
            topProbability    REAL,
            validSamples      INTEGER NOT NULL,
            durationMs        INTEGER NOT NULL,
            resultJson        TEXT NOT NULL,
            createdAt         INTEGER NOT NULL
        );
        CREATE INDEX IF NOT EXISTS idx_model_detect_history_created ON model_detect_history(createdAt DESC);
        "#,
    ).map_err(|e| e.to_string())?;
    Ok(())
}
/// `orchestration_flow_active_name`；保留全部列、`UNIQUE(id,projectId)`、外键、触发器与既有行。
/// 幂等：仅当 `sqlite_master` 仍登记表级唯一约束 `sqlite_autoindex_orchestration_flow_3` 时执行一次。
pub(crate) fn migrate_orchestration_flow_active_name(conn: &Connection) -> Result<(), String> {
    let legacy_unique: bool = conn
        .query_row(
            "SELECT EXISTS(SELECT 1 FROM sqlite_master WHERE type='index' AND tbl_name='orchestration_flow' AND name='sqlite_autoindex_orchestration_flow_3')",
            [],
            |row| row.get(0),
        )
        .map_err(|e| e.to_string())?;
    if !legacy_unique {
        return Ok(());
    }
    let foreign_keys: i64 = conn
        .query_row("PRAGMA foreign_keys", [], |row| row.get(0))
        .map_err(|e| e.to_string())?;
    // 重建表期间必须关闭外键，避免 DROP TABLE 触发子表约束或级联；结束后恢复原设置。
    conn.execute_batch("PRAGMA foreign_keys=OFF;")
        .map_err(|e| e.to_string())?;
    let result = (|| -> Result<(), String> {
        conn.execute_batch(
            r#"
            BEGIN IMMEDIATE;
            CREATE TABLE orchestration_flow__v9 (
                id TEXT PRIMARY KEY, projectId TEXT NOT NULL REFERENCES project(id) ON DELETE RESTRICT,
                scope TEXT NOT NULL CHECK(scope IN ('code','work')), name TEXT NOT NULL, description TEXT NOT NULL DEFAULT '',
                enabled INTEGER NOT NULL DEFAULT 0 CHECK(enabled IN (0,1)), draftRevision INTEGER NOT NULL CHECK(draftRevision>=1),
                draftJson TEXT NOT NULL CHECK(json_valid(draftJson)), publishedVersionId TEXT,
                lastPlannedAt INTEGER, nextPlannedAt INTEGER, createdAt INTEGER NOT NULL, updatedAt INTEGER NOT NULL,
                deletedAt INTEGER, templateId TEXT,
                UNIQUE(id,projectId),
                FOREIGN KEY(publishedVersionId,projectId) REFERENCES orchestration_flow_version(id,projectId) ON DELETE RESTRICT
            );
            INSERT INTO orchestration_flow__v9(id,projectId,scope,name,description,enabled,draftRevision,draftJson,publishedVersionId,lastPlannedAt,nextPlannedAt,createdAt,updatedAt,deletedAt,templateId)
                SELECT id,projectId,scope,name,description,enabled,draftRevision,draftJson,publishedVersionId,lastPlannedAt,nextPlannedAt,createdAt,updatedAt,deletedAt,templateId FROM orchestration_flow;
            DROP TABLE orchestration_flow;
            ALTER TABLE orchestration_flow__v9 RENAME TO orchestration_flow;
            CREATE TRIGGER IF NOT EXISTS orchestration_published_owner BEFORE UPDATE OF publishedVersionId ON orchestration_flow
              WHEN NEW.publishedVersionId IS NOT NULL AND NOT EXISTS(SELECT 1 FROM orchestration_flow_version v WHERE v.id=NEW.publishedVersionId AND v.projectId=NEW.projectId AND v.flowId=NEW.id)
              BEGIN SELECT RAISE(ABORT,'发布版本不属于该流程'); END;
            CREATE UNIQUE INDEX IF NOT EXISTS orchestration_flow_active_name ON orchestration_flow(projectId,scope,name) WHERE deletedAt IS NULL;
            "#,
        )
        .map_err(|e| e.to_string())?;
        let violations: i64 = conn
            .query_row("SELECT COUNT(*) FROM pragma_foreign_key_check", [], |row| {
                row.get(0)
            })
            .map_err(|e| e.to_string())?;
        if violations > 0 {
            return Err(format!(
                "BUG-079 迁移中止：orchestration_flow 重建后外键检查发现 {violations} 条违规，已回滚"
            ));
        }
        conn.execute_batch("COMMIT;").map_err(|e| e.to_string())?;
        Ok(())
    })();
    if result.is_err() {
        let _ = conn.execute_batch("ROLLBACK;");
    }
    let restored = if foreign_keys != 0 {
        conn.execute_batch("PRAGMA foreign_keys=ON;")
    } else {
        Ok(())
    };
    result?;
    restored.map_err(|e| e.to_string())?;
    Ok(())
}


fn migrate_cr085_provider_metadata(conn: &Connection) -> Result<(), String> {
    let cols: Vec<String> = conn
        .prepare("PRAGMA table_info(provider)")
        .map_err(|e| e.to_string())?
        .query_map([], |r| r.get(1))
        .map_err(|e| e.to_string())?
        .collect::<Result<_, _>>()
        .map_err(|e| e.to_string())?;
    let tx = conn.unchecked_transaction().map_err(|e| e.to_string())?;
    if !cols.iter().any(|c| c == "apiMode") {
        tx.execute_batch("ALTER TABLE provider ADD COLUMN apiMode TEXT NOT NULL DEFAULT ''; UPDATE provider SET apiMode=CASE WHEN protocol='anthropic' THEN 'Anthropic' ELSE 'Chat' END;")
            .map_err(|e| e.to_string())?;
    }
    if !cols.iter().any(|c| c == "sortOrder") {
        tx.execute_batch("ALTER TABLE provider ADD COLUMN sortOrder INTEGER NOT NULL DEFAULT 0; UPDATE provider SET sortOrder=(SELECT COUNT(*) FROM provider p2 WHERE p2.createdAt<provider.createdAt OR (p2.createdAt=provider.createdAt AND p2.id<provider.id));")
            .map_err(|e| e.to_string())?;
    }
    tx.commit().map_err(|e| e.to_string())
}

/// CR-059：模型配置与生图（DB-CR059）。幂等 ALTER / CREATE。
fn migrate_cr059_model_config(conn: &Connection) -> Result<(), String> {
    let key_cols: Vec<String> = conn
        .prepare("PRAGMA table_info(provider_key)")
        .map_err(|e| e.to_string())?
        .query_map([], |row| row.get::<_, String>(1))
        .map_err(|e| e.to_string())?
        .filter_map(Result::ok)
        .collect();
    let mut batch = String::new();
    if !key_cols.iter().any(|n| n == "protocol") {
        batch.push_str("ALTER TABLE provider_key ADD COLUMN protocol TEXT NOT NULL DEFAULT '';");
    }
    if !key_cols.iter().any(|n| n == "modelsJson") {
        batch.push_str("ALTER TABLE provider_key ADD COLUMN modelsJson TEXT;");
    }
    if !key_cols.iter().any(|n| n == "scopeSource") {
        batch.push_str("ALTER TABLE provider_key ADD COLUMN scopeSource TEXT;");
    }
    if !key_cols.iter().any(|n| n == "probedAt") {
        batch.push_str("ALTER TABLE provider_key ADD COLUMN probedAt INTEGER;");
    }
    let model_cols: Vec<String> = conn
        .prepare("PRAGMA table_info(model)")
        .map_err(|e| e.to_string())?
        .query_map([], |row| row.get::<_, String>(1))
        .map_err(|e| e.to_string())?
        .filter_map(Result::ok)
        .collect();
    if !model_cols.iter().any(|n| n == "sortOrder") {
        batch.push_str("ALTER TABLE model ADD COLUMN sortOrder INTEGER NOT NULL DEFAULT 0;");
    }
    batch.push_str(
        "CREATE TABLE IF NOT EXISTS image_gen_config (id TEXT PRIMARY KEY, enabled INTEGER NOT NULL DEFAULT 1, orderJson TEXT NOT NULL DEFAULT '[]', defaultsJson TEXT NOT NULL DEFAULT '{}', outputDir TEXT NOT NULL DEFAULT 'generated-images', updatedAt INTEGER NOT NULL);",
    );
    if !batch.is_empty() {
        conn.execute_batch(&batch).map_err(|e| e.to_string())?;
    }
    // 历史模型按创建顺序补齐排序序号（仅在全部为 0 时执行一次）。
    conn.execute(
        "UPDATE model SET sortOrder = (SELECT COUNT(*) FROM model m2 WHERE m2.providerId = model.providerId AND m2.createdAt <= model.createdAt)
         WHERE NOT EXISTS (SELECT 1 FROM model WHERE sortOrder <> 0)",
        [],
    ).map_err(|e| e.to_string())?;
    Ok(())
}

fn migrate_mcp_oauth(conn: &Connection) -> Result<(), String> {
    let columns: Vec<String> = conn
        .prepare("PRAGMA table_info(mcp_server)")
        .map_err(|e| e.to_string())?
        .query_map([], |row| row.get::<_, String>(1))
        .map_err(|e| e.to_string())?
        .filter_map(Result::ok)
        .collect();
    let mut batch = String::new();
    if !columns.iter().any(|name| name == "authStatus") {
        batch.push_str("ALTER TABLE mcp_server ADD COLUMN authStatus TEXT NOT NULL DEFAULT 'unauthenticated';\n");
    }
    if !columns.iter().any(|name| name == "authCredentialRef") {
        batch.push_str("ALTER TABLE mcp_server ADD COLUMN authCredentialRef TEXT;\n");
    }
    if !columns.iter().any(|name| name == "authServerMetadataJson") {
        batch.push_str("ALTER TABLE mcp_server ADD COLUMN authServerMetadataJson TEXT;\n");
    }
    if !columns.iter().any(|name| name == "authRevision") {
        batch.push_str(
            "ALTER TABLE mcp_server ADD COLUMN authRevision INTEGER NOT NULL DEFAULT 0;\n",
        );
    }
    if !columns.iter().any(|name| name == "authMode") {
        batch.push_str(
            "ALTER TABLE mcp_server ADD COLUMN authMode TEXT NOT NULL DEFAULT 'oauth';\n",
        );
    }
    if !columns.iter().any(|name| name == "allowInsecureLocalTls") {
        batch.push_str(
            "ALTER TABLE mcp_server ADD COLUMN allowInsecureLocalTls INTEGER NOT NULL DEFAULT 0;\n",
        );
    }
    if !batch.is_empty() {
        conn.execute_batch(&batch).map_err(|e| e.to_string())?;
    }
    conn.execute_batch("CREATE TABLE IF NOT EXISTS mcp_auth_attempt (id TEXT PRIMARY KEY,mcpServerId TEXT NOT NULL,stateHash TEXT NOT NULL,pkceChallenge TEXT NOT NULL,redirectUri TEXT NOT NULL,authorizationServer TEXT,expiresAt INTEGER NOT NULL,status TEXT NOT NULL DEFAULT 'pending',createdAt INTEGER NOT NULL,updatedAt INTEGER NOT NULL); CREATE INDEX IF NOT EXISTS idx_mcp_auth_attempt_expiry ON mcp_auth_attempt(mcpServerId,status,expiresAt);").map_err(|e| e.to_string())?;
    // 启动回收：内存中的 verifier 与 loopback 监听随进程消失，残留 pending 不可恢复。
    let now = now_ms_static();
    conn.execute(
        "UPDATE mcp_auth_attempt SET status='expired', updatedAt=?1 WHERE status='pending'",
        [now],
    )
    .map_err(|e| e.to_string())?;
    conn.execute("UPDATE mcp_server SET authStatus='unauthenticated', authRevision=authRevision+1 WHERE authStatus='pending'", []).map_err(|e| e.to_string())?;
    Ok(())
}

fn now_ms_static() -> i64 {
    chrono::Utc::now().timestamp_millis()
}

fn migrate_session_feature_binding(conn: &Connection) -> Result<(), String> {
    let columns: Vec<String> = {
        let mut statement = conn
            .prepare("PRAGMA table_info(session)")
            .map_err(|e| e.to_string())?;
        let names = statement
            .query_map([], |row| row.get::<_, String>(1))
            .map_err(|e| e.to_string())?
            .filter_map(Result::ok)
            .collect();
        names
    };
    if !columns.iter().any(|name| name == "featureId") {
        conn.execute_batch(
            "ALTER TABLE session ADD COLUMN featureId TEXT;
             ALTER TABLE session ADD COLUMN featureTitle TEXT;
             ALTER TABLE session ADD COLUMN featureSourceHash TEXT;
             ALTER TABLE session ADD COLUMN sessionRole TEXT NOT NULL DEFAULT 'ordinary';",
        )
        .map_err(|e| e.to_string())?;
    }
    conn.execute_batch(
        "UPDATE session SET sessionRole='ordinary' WHERE sessionRole IS NULL OR sessionRole NOT IN ('ordinary','executor');
         CREATE INDEX IF NOT EXISTS idx_session_feature ON session(projectId, featureId, updatedAt);",
    )
    .map_err(|e| e.to_string())
}

/// CR-069：会话运行通道。旧记录默认 'cli'，行为与现状完全一致。
fn migrate_session_runner(conn: &Connection) -> Result<(), String> {
    let column_exists = {
        let mut statement = conn
            .prepare("PRAGMA table_info(session)")
            .map_err(|e| e.to_string())?;
        let found = statement
            .query_map([], |row| row.get::<_, String>(1))
            .map_err(|e| e.to_string())?
            .filter_map(Result::ok)
            .any(|name| name == "runner");
        found
    };
    if !column_exists {
        conn.execute_batch(
            "ALTER TABLE session ADD COLUMN runner TEXT NOT NULL DEFAULT 'cli'
                 CHECK (runner IN ('cli','platform'));",
        )
        .map_err(|e| e.to_string())?;
    }
    conn.execute_batch(
        "UPDATE session SET runner='cli'
           WHERE runner IS NULL OR runner NOT IN ('cli','platform');
         CREATE INDEX IF NOT EXISTS idx_session_runner ON session(projectId, runner, updatedAt);",
    )
    .map_err(|e| e.to_string())
}

/// CR-104：会话权限档位持久化。旧库补 `permissionMode TEXT`，历史记录保持 NULL（视为 default），
/// 不按当前全局默认批量回填——避免替用户改写历史会话的权限事实。
fn migrate_cr095_session_permission(conn: &Connection) -> Result<(), String> {
    let column_exists = {
        let mut statement = conn
            .prepare("PRAGMA table_info(session)")
            .map_err(|e| e.to_string())?;
        let found = statement
            .query_map([], |row| row.get::<_, String>(1))
            .map_err(|e| e.to_string())?
            .filter_map(Result::ok)
            .any(|name| name == "permissionMode");
        found
    };
    if !column_exists {
        conn.execute_batch("ALTER TABLE session ADD COLUMN permissionMode TEXT;")
            .map_err(|e| e.to_string())?;
    }
    Ok(())
}

/// CR-051：项目与知识库的可选显示字段 `icon TEXT` 与 r6 的 `icon_color TEXT`
/// （内置图标 id／10 个色卡 id，NULL 按类型/来源推导）。
/// 幂等：列已存在则跳过；旧记录保持 NULL，不做批量回填（DB-FEAT-001 CR-051 节）。
fn migrate_cr051_display_icons(conn: &Connection) -> Result<(), String> {
    for table in ["project", "knowledge_library"] {
        let columns: Vec<String> = {
            let mut statement = conn
                .prepare(&format!("PRAGMA table_info({})", table))
                .map_err(|e| e.to_string())?;
            let names = statement
                .query_map([], |row| row.get::<_, String>(1))
                .map_err(|e| e.to_string())?
                .filter_map(Result::ok)
                .collect();
            names
        };
        if columns.is_empty() {
            return Err(format!("CR-051 迁移前置缺失：表 {} 不存在", table));
        }
        if !columns.iter().any(|name| name == "icon") {
            conn.execute_batch(&format!("ALTER TABLE {} ADD COLUMN icon TEXT;", table))
                .map_err(|e| e.to_string())?;
        }
        if !columns.iter().any(|name| name == "iconColor") {
            conn.execute_batch(&format!("ALTER TABLE {} ADD COLUMN iconColor TEXT;", table))
                .map_err(|e| e.to_string())?;
        }
    }
    Ok(())
}

/// CR-037 / STORY-032 AC-05/06：普通会话的原生线程持久绑定。
/// - session 增加可空绑定列（nativeThreadRef 等），旧记录保持 NULL / 0；
/// - 新表 execution_session_turn 持久化每轮 create/resume/fresh 的确认、阻塞与归档结果；
///   零业务外键（不指向 task/attempt/artifact），只挂 session 级联删除；
/// - project_library_grant 增加 revision（写路径同事务递增，撤权保留历史行）。
/// 幂等：逐列检查后追加，重跑不重复加列（模式同 migrate_session_feature_binding）。
fn migrate_cr037_native_binding(conn: &Connection) -> Result<(), String> {
    let columns: Vec<String> = {
        let mut statement = conn
            .prepare("PRAGMA table_info(session)")
            .map_err(|e| e.to_string())?;
        let names = statement
            .query_map([], |row| row.get::<_, String>(1))
            .map_err(|e| e.to_string())?
            .filter_map(Result::ok)
            .collect();
        names
    };
    if columns.is_empty() {
        return Err("CR-037 迁移前置缺失：表 session 不存在".to_string());
    }
    let mut batch = String::new();
    if !columns.iter().any(|name| name == "nativeThreadRef") {
        batch.push_str("ALTER TABLE session ADD COLUMN nativeThreadRef TEXT;\n");
    }
    if !columns.iter().any(|name| name == "nativeCompatibilityKey") {
        batch.push_str("ALTER TABLE session ADD COLUMN nativeCompatibilityKey TEXT;\n");
    }
    if !columns.iter().any(|name| name == "nativeGrantRevision") {
        batch.push_str("ALTER TABLE session ADD COLUMN nativeGrantRevision INTEGER;\n");
    }
    if !columns.iter().any(|name| name == "nativeBindingRevision") {
        batch.push_str(
            "ALTER TABLE session ADD COLUMN nativeBindingRevision INTEGER NOT NULL DEFAULT 0;\n",
        );
    }
    if !columns.iter().any(|name| name == "nativeConfirmedTurnId") {
        batch.push_str("ALTER TABLE session ADD COLUMN nativeConfirmedTurnId TEXT;\n");
    }
    if !batch.is_empty() {
        conn.execute_batch(&batch).map_err(|e| e.to_string())?;
    }
    conn.execute_batch(
        r#"
        CREATE TABLE IF NOT EXISTS execution_session_turn (
            id TEXT PRIMARY KEY,               -- = turnId
            sessionId TEXT NOT NULL REFERENCES session(id) ON DELETE CASCADE,
            turnSeq INTEGER NOT NULL,          -- 同会话内递增轮次
            mode TEXT NOT NULL CHECK (mode IN ('create','resume','fresh')),
            outcome TEXT NOT NULL CHECK (outcome IN ('confirmed','blocked','archived')),
            reasonCode TEXT,                   -- REF_MISSING/REF_STALE/REF_NOT_READY/INCOMPATIBLE_CLI/
                                               -- INCOMPATIBLE_STORE/GRANT_REVOKED/STOPPED/LATE/
                                               -- ADAPTER_REFUSED/UNSUPPORTED_CLI
            refFingerprint TEXT,               -- 脱敏 sha256 前16；原引用永不落此列
            expectedBindingRevision INTEGER,
            grantRevision INTEGER,
            createdAt INTEGER NOT NULL,
            settledAt INTEGER
        );
        CREATE INDEX IF NOT EXISTS idx_execution_session_turn_session
            ON execution_session_turn(sessionId, createdAt);
        "#,
    )
    .map_err(|e| e.to_string())?;
    let grant_columns: Vec<String> = {
        let mut statement = conn
            .prepare("PRAGMA table_info(project_library_grant)")
            .map_err(|e| e.to_string())?;
        let names = statement
            .query_map([], |row| row.get::<_, String>(1))
            .map_err(|e| e.to_string())?
            .filter_map(Result::ok)
            .collect();
        names
    };
    if grant_columns.is_empty() {
        return Err("CR-037 迁移前置缺失：表 project_library_grant 不存在".to_string());
    }
    if !grant_columns.iter().any(|name| name == "revision") {
        conn.execute_batch(
            "ALTER TABLE project_library_grant ADD COLUMN revision INTEGER NOT NULL DEFAULT 0;",
        )
        .map_err(|e| e.to_string())?;
    }
    Ok(())
}

#[cfg(test)]
mod tests {
    use super::*;

    /// CR-078：日程 / 待办表与索引幂等创建；CHECK 约束拦截非法颜色与倒置日期；
    /// 软删除行被部分索引排除；message 时间索引存在且幂等。
    #[test]
    fn cr078_schedule_tables_idempotent_and_constrained() {
        let conn = Connection::open_in_memory().unwrap();
        conn.execute_batch(
            "CREATE TABLE message (
                id TEXT PRIMARY KEY, sessionId TEXT NOT NULL, role TEXT NOT NULL,
                content TEXT NOT NULL, metaJson TEXT, createdAt INTEGER NOT NULL
             );",
        )
        .unwrap();
        migrate_cr078(&conn).unwrap();
        migrate_cr078(&conn).unwrap(); // 幂等：重复执行不报错
        conn.execute(
            "INSERT INTO schedule_event (id,title,startDate,endDate,createdAt,updatedAt) VALUES ('e1','评审','2026-11-24','2026-11-24',1,1)",
            [],
        )
        .unwrap();
        // 非法颜色被 CHECK 拒绝
        assert!(conn
            .execute(
                "INSERT INTO schedule_event (id,title,startDate,endDate,color,createdAt,updatedAt) VALUES ('e2','x','2026-11-24','2026-11-24','black',1,1)",
                []
            )
            .is_err());
        // endDate < startDate 被 CHECK 拒绝
        assert!(conn
            .execute(
                "INSERT INTO schedule_event (id,title,startDate,endDate,createdAt,updatedAt) VALUES ('e3','x','2026-11-26','2026-11-20',1,1)",
                []
            )
            .is_err());
        // 软删除后不在部分索引覆盖的查询结果中
        conn.execute("UPDATE schedule_event SET deletedAt=1 WHERE id='e1'", [])
            .unwrap();
        let count: i64 = conn
            .query_row(
                "SELECT COUNT(*) FROM schedule_event WHERE deletedAt IS NULL",
                [],
                |r| r.get(0),
            )
            .unwrap();
        assert_eq!(count, 0);
        // 待办默认未完成；message 时间索引存在
        conn.execute(
            "INSERT INTO schedule_todo (id,date,title,createdAt,updatedAt) VALUES ('t1','2026-11-24','回复邮件',1,1)",
            [],
        )
        .unwrap();
        let done: i64 = conn
            .query_row("SELECT done FROM schedule_todo WHERE id='t1'", [], |r| {
                r.get(0)
            })
            .unwrap();
        assert_eq!(done, 0);
        let idx: i64 = conn
            .query_row("SELECT COUNT(*) FROM sqlite_master WHERE type='index' AND name IN ('idx_schedule_event_range','idx_schedule_todo_date','idx_message_createdAt')", [], |r| r.get(0))
            .unwrap();
        assert_eq!(idx, 3);
    }

    /// CR-063：三个分页索引幂等创建，且 project-only / project+server / server-only 查询计划免排序。
    /// CR-065：pinnedAt 字段迁移、索引重建与 project-only 查询计划。
    #[test]
    fn cr065_session_pin_migration_adds_column_and_rebuilds_indexes() {
        let conn = Connection::open_in_memory().unwrap();
        conn.execute_batch(
            "CREATE TABLE session (
                id TEXT PRIMARY KEY, projectId TEXT, serverId TEXT,
                title TEXT NOT NULL DEFAULT '', updatedAt INTEGER NOT NULL
             );",
        )
        .unwrap();
        migrate_cr063_session_page_index(&conn).unwrap();
        migrate_cr065_session_pin(&conn).unwrap();
        migrate_cr065_session_pin(&conn).unwrap();

        let has: i64 = conn
            .query_row(
                "SELECT COUNT(*) FROM pragma_table_info('session') WHERE name='pinnedAt'",
                [],
                |r| r.get(0),
            )
            .unwrap();
        assert_eq!(has, 1, "pinnedAt 字段应存在且只添加一次");

        conn.execute(
            "INSERT INTO session (id, title, updatedAt) VALUES ('a','a',1)",
            [],
        )
        .unwrap();
        let pinned: i64 = conn
            .query_row("SELECT pinnedAt FROM session WHERE id='a'", [], |r| {
                r.get(0)
            })
            .unwrap();
        assert_eq!(pinned, 0, "旧行默认未置顶");

        let fresh: i64 = conn
            .query_row(
                "SELECT COUNT(*) FROM sqlite_master WHERE type='index' AND sql LIKE '%pinnedAt%' AND name IN ('idx_session_project_updated','idx_session_server_updated','idx_session_scope_updated')",
                [],
                |r| r.get(0),
            )
            .unwrap();
        assert_eq!(fresh, 3, "三个分页索引都应包含 pinnedAt");

        let mut stmt = conn
            .prepare("EXPLAIN QUERY PLAN SELECT id FROM session WHERE projectId = 'p' ORDER BY pinnedAt DESC, updatedAt DESC, id DESC LIMIT 5")
            .unwrap();
        let detail: Vec<String> = stmt
            .query_map([], |r| r.get::<_, String>(3))
            .unwrap()
            .filter_map(|r| r.ok())
            .collect();
        assert!(
            !detail.iter().any(|d| d.contains("TEMP B-TREE")),
            "plan: {detail:?}"
        );
    }

    #[test]
    fn cr063_session_page_indexes_are_idempotent_and_used() {
        let conn = Connection::open_in_memory().unwrap();
        conn.execute_batch(
            "CREATE TABLE session (
                id TEXT PRIMARY KEY, projectId TEXT, serverId TEXT,
                title TEXT NOT NULL DEFAULT '', updatedAt INTEGER NOT NULL
             );",
        )
        .unwrap();
        migrate_cr063_session_page_index(&conn).unwrap();
        migrate_cr063_session_page_index(&conn).unwrap();
        let count: i64 = conn
            .query_row(
                "SELECT COUNT(*) FROM sqlite_master WHERE type='index' AND name IN ('idx_session_project_updated','idx_session_server_updated','idx_session_scope_updated')",
                [],
                |row| row.get(0),
            )
            .unwrap();
        assert_eq!(count, 3, "三个索引应各存在一条");

        let plans = [
            ("SELECT id FROM session WHERE projectId = 'p' ORDER BY updatedAt DESC, id DESC LIMIT 5", "project"),
            ("SELECT id FROM session WHERE projectId = 'p' AND serverId = 's' ORDER BY updatedAt DESC, id DESC LIMIT 5", "project+server"),
            ("SELECT id FROM session WHERE serverId = 's' ORDER BY updatedAt DESC, id DESC LIMIT 5", "server"),
        ];
        for (sql, label) in plans {
            let mut stmt = conn.prepare(&format!("EXPLAIN QUERY PLAN {sql}")).unwrap();
            let detail: Vec<String> = stmt
                .query_map([], |row| row.get::<_, String>(3))
                .unwrap()
                .filter_map(|r| r.ok())
                .collect();
            assert!(
                !detail.iter().any(|d| d.contains("TEMP B-TREE")),
                "{label} 查询计划出现排序临时表：{detail:?}"
            );
        }
    }

    #[test]
    fn session_feature_migration_is_additive_and_preserves_old_rows() {
        let conn = Connection::open_in_memory().unwrap();
        conn.execute_batch(
            "CREATE TABLE session (
                id TEXT PRIMARY KEY, projectId TEXT, serverId TEXT,
                title TEXT NOT NULL DEFAULT '新会话', cliId TEXT, providerId TEXT,
                modelId TEXT, effort TEXT, draft TEXT NOT NULL DEFAULT '',
                unread TEXT, createdAt INTEGER NOT NULL, updatedAt INTEGER NOT NULL
             );
             INSERT INTO session (id, projectId, title, draft, createdAt, updatedAt)
             VALUES ('old','p1','旧会话','',1,1);",
        )
        .unwrap();
        migrate_session_feature_binding(&conn).unwrap();
        let (role, feature): (String, Option<String>) = conn
            .query_row(
                "SELECT sessionRole, featureId FROM session WHERE id='old'",
                [],
                |row| Ok((row.get(0)?, row.get(1)?)),
            )
            .unwrap();
        assert_eq!(role, "ordinary");
        assert_eq!(feature, None);
        assert_eq!(
            conn.query_row("SELECT COUNT(*) FROM session", [], |row| row
                .get::<_, i64>(0))
                .unwrap(),
            1
        );
        // Re-running the migration must be idempotent.
        migrate_session_feature_binding(&conn).unwrap();
        assert_eq!(
            conn.query_row("SELECT COUNT(*) FROM session", [], |row| row
                .get::<_, i64>(0))
                .unwrap(),
            1
        );
    }

    #[test]
    fn cr037_native_binding_migration_is_additive_and_idempotent() {
        let conn = Connection::open_in_memory().unwrap();
        conn.execute_batch("PRAGMA foreign_keys = ON;").unwrap();
        conn.execute_batch(
            "CREATE TABLE session (
                id TEXT PRIMARY KEY, projectId TEXT, serverId TEXT,
                title TEXT NOT NULL DEFAULT '新会话', cliId TEXT, providerId TEXT,
                modelId TEXT, effort TEXT, draft TEXT NOT NULL DEFAULT '',
                unread TEXT, createdAt INTEGER NOT NULL, updatedAt INTEGER NOT NULL
             );
             CREATE TABLE project_library_grant (
                projectId TEXT NOT NULL, libraryId TEXT NOT NULL,
                readAllowed INTEGER NOT NULL DEFAULT 0, updatedAt INTEGER NOT NULL, actor TEXT,
                PRIMARY KEY (projectId, libraryId)
             );
             INSERT INTO session (id, projectId, title, draft, createdAt, updatedAt)
             VALUES ('old','p1','旧会话','',1,1);
             INSERT INTO project_library_grant (projectId, libraryId, readAllowed, updatedAt)
             VALUES ('p1','kb1',1,1);",
        )
        .unwrap();
        migrate_cr037_native_binding(&conn).unwrap();
        // 旧行保持 NULL / 0
        let (ref_, compat, grant_rev, bind_rev, turn): (Option<String>, Option<String>, Option<i64>, i64, Option<String>) = conn
            .query_row(
                "SELECT nativeThreadRef, nativeCompatibilityKey, nativeGrantRevision, nativeBindingRevision, nativeConfirmedTurnId FROM session WHERE id='old'",
                [],
                |row| Ok((row.get(0)?, row.get(1)?, row.get(2)?, row.get(3)?, row.get(4)?)),
            )
            .unwrap();
        assert_eq!(
            (ref_, compat, grant_rev, bind_rev, turn),
            (None, None, None, 0, None)
        );
        let grant_rev: i64 = conn
            .query_row("SELECT revision FROM project_library_grant WHERE projectId='p1' AND libraryId='kb1'", [], |r| r.get(0))
            .unwrap();
        assert_eq!(grant_rev, 0);
        // execution_session_turn 表存在且 CHECK 约束生效
        assert!(conn
            .execute(
                "INSERT INTO execution_session_turn (id,sessionId,turnSeq,mode,outcome,createdAt) VALUES ('t1','s-missing',1,'resume','confirmed',1)",
                [],
            )
            .is_err());
        conn.execute(
            "INSERT INTO execution_session_turn (id,sessionId,turnSeq,mode,outcome,createdAt) VALUES ('t1','old',1,'resume','confirmed',1)",
            [],
        )
        .unwrap();
        assert!(conn
            .execute("INSERT INTO execution_session_turn (id,sessionId,turnSeq,mode,outcome,createdAt) VALUES ('t2','old',2,'bogus','confirmed',1)", [])
            .is_err());
        assert!(conn
            .execute("INSERT INTO execution_session_turn (id,sessionId,turnSeq,mode,outcome,createdAt) VALUES ('t3','old',3,'resume','bogus',1)", [])
            .is_err());
        // 重跑幂等
        migrate_cr037_native_binding(&conn).unwrap();
        let cols: Vec<String> = {
            let mut statement = conn.prepare("PRAGMA table_info(session)").unwrap();
            statement
                .query_map([], |row| row.get::<_, String>(1))
                .unwrap()
                .filter_map(Result::ok)
                .collect()
        };
        for name in [
            "nativeThreadRef",
            "nativeCompatibilityKey",
            "nativeGrantRevision",
            "nativeBindingRevision",
            "nativeConfirmedTurnId",
        ] {
            assert_eq!(
                cols.iter().filter(|c| c == &name).count(),
                1,
                "列 {} 不应重复",
                name
            );
        }
        // 前置表缺失时报错，不静默通过
        let empty = Connection::open_in_memory().unwrap();
        assert!(migrate_cr037_native_binding(&empty).is_err());
        // 会话删除时轮次记录级联删除
        conn.execute("DELETE FROM session WHERE id='old'", [])
            .unwrap();
        assert_eq!(
            conn.query_row("SELECT COUNT(*) FROM execution_session_turn", [], |r| r
                .get::<_, i64>(0))
                .unwrap(),
            0
        );
    }

    #[test]
    fn mcp_oauth_migration_is_additive_and_idempotent() {
        let conn = Connection::open_in_memory().unwrap();
        conn.execute_batch("CREATE TABLE mcp_server (id TEXT PRIMARY KEY,name TEXT NOT NULL,transport TEXT NOT NULL,command TEXT,argsJson TEXT,envJson TEXT,url TEXT,enabled INTEGER NOT NULL DEFAULT 1,toolsJson TEXT,createdAt INTEGER NOT NULL); INSERT INTO mcp_server (id,name,transport,createdAt) VALUES ('m1','测试','http',1);").unwrap();
        migrate_mcp_oauth(&conn).unwrap();
        let status: String = conn
            .query_row("SELECT authStatus FROM mcp_server WHERE id='m1'", [], |r| {
                r.get(0)
            })
            .unwrap();
        assert_eq!(status, "unauthenticated");
        conn.execute("INSERT INTO mcp_auth_attempt (id,mcpServerId,stateHash,pkceChallenge,redirectUri,expiresAt,status,createdAt,updatedAt) VALUES ('a1','m1','h','c','http://127.0.0.1:1/callback',2,'pending',1,1)", []).unwrap();
        migrate_mcp_oauth(&conn).unwrap();
        assert_eq!(
            conn.query_row("SELECT COUNT(*) FROM mcp_auth_attempt", [], |r| r
                .get::<_, i64>(0))
                .unwrap(),
            1
        );
        let columns: Vec<String> = conn
            .prepare("PRAGMA table_info(mcp_server)")
            .unwrap()
            .query_map([], |r| r.get::<_, String>(1))
            .unwrap()
            .filter_map(Result::ok)
            .collect();
        assert!(columns.iter().any(|name| name == "authStatus"));
    }
    #[test]
    fn mcp_oauth_startup_recovery_expires_pending_attempts() {
        let conn = Connection::open_in_memory().unwrap();
        conn.execute_batch("CREATE TABLE mcp_server (id TEXT PRIMARY KEY,name TEXT NOT NULL,transport TEXT NOT NULL,command TEXT,argsJson TEXT,envJson TEXT,url TEXT,enabled INTEGER NOT NULL DEFAULT 1,toolsJson TEXT,createdAt INTEGER NOT NULL); INSERT INTO mcp_server (id,name,transport,createdAt) VALUES ('m1','测试','http',1);").unwrap();
        migrate_mcp_oauth(&conn).unwrap();
        conn.execute(
            "UPDATE mcp_server SET authStatus='pending' WHERE id='m1'",
            [],
        )
        .unwrap();
        conn.execute("INSERT INTO mcp_auth_attempt (id,mcpServerId,stateHash,pkceChallenge,redirectUri,expiresAt,status,createdAt,updatedAt) VALUES ('a1','m1','h','c','http://127.0.0.1:1/callback',9999999999999,'pending',1,1)", []).unwrap();
        // 重启后内存 verifier 丢失，残留 pending 必须被回收。
        migrate_mcp_oauth(&conn).unwrap();
        assert_eq!(
            conn.query_row(
                "SELECT status FROM mcp_auth_attempt WHERE id='a1'",
                [],
                |r| r.get::<_, String>(0)
            )
            .unwrap(),
            "expired"
        );
        assert_eq!(
            conn.query_row("SELECT authStatus FROM mcp_server WHERE id='m1'", [], |r| r
                .get::<_, String>(0))
                .unwrap(),
            "unauthenticated"
        );
    }

    #[test]
    fn cr051_icon_columns_are_additive_and_idempotent() {
        let conn = Connection::open_in_memory().unwrap();
        conn.execute_batch(
            "CREATE TABLE project (id TEXT PRIMARY KEY, name TEXT NOT NULL, type TEXT NOT NULL, rootUri TEXT NOT NULL, createdAt INTEGER NOT NULL, updatedAt INTEGER NOT NULL);
             CREATE TABLE knowledge_library (id TEXT PRIMARY KEY, name TEXT NOT NULL, sourceKind TEXT NOT NULL DEFAULT 'managed-directory', sourceRef TEXT NOT NULL, revision INTEGER NOT NULL DEFAULT 0, enabled INTEGER NOT NULL DEFAULT 1, createdAt INTEGER NOT NULL);
             INSERT INTO project (id, name, type, rootUri, createdAt, updatedAt) VALUES ('p1','旧项目','code','D:/x',1,1);
             INSERT INTO knowledge_library (id, name, sourceRef, createdAt) VALUES ('kb1','旧库','D:/docs',1);",
        ).unwrap();
        migrate_cr051_display_icons(&conn).unwrap();
        // 旧记录保持 NULL，读取时由展示层推导默认图标。
        let (p_icon, k_icon): (Option<String>, Option<String>) = conn
            .query_row(
                "SELECT (SELECT icon FROM project WHERE id='p1'), (SELECT icon FROM knowledge_library WHERE id='kb1')",
                [],
                |row| Ok((row.get(0)?, row.get(1)?)),
            )
            .unwrap();
        assert_eq!(p_icon, None);
        assert_eq!(k_icon, None);
        // 重跑迁移不得报错或重复加列。
        migrate_cr051_display_icons(&conn).unwrap();
        let columns: Vec<String> = {
            let mut statement = conn.prepare("PRAGMA table_info(project)").unwrap();
            statement
                .query_map([], |row| row.get::<_, String>(1))
                .unwrap()
                .filter_map(Result::ok)
                .collect()
        };
        assert_eq!(columns.iter().filter(|name| name == &"icon").count(), 1);
        // 显式赋值后可读回。
        conn.execute("UPDATE project SET icon='briefcase' WHERE id='p1'", [])
            .unwrap();
        let icon: String = conn
            .query_row("SELECT icon FROM project WHERE id='p1'", [], |r| r.get(0))
            .unwrap();
        assert_eq!(icon, "briefcase");
        // 前置表缺失时迁移必须报错，不静默通过。
        let empty = Connection::open_in_memory().unwrap();
        assert!(migrate_cr051_display_icons(&empty).is_err());
    }

    /// CR-069（T-089-01）：旧库结构（无 runner）升级后，既有行得到 runner='cli'，行为不变。
    #[test]
    fn cr069_runner_defaults_to_cli_for_old_rows() {
        let conn = Connection::open_in_memory().unwrap();
        conn.execute_batch(
            "CREATE TABLE session (
                id TEXT PRIMARY KEY, projectId TEXT, serverId TEXT,
                title TEXT NOT NULL DEFAULT '新会话', cliId TEXT, providerId TEXT,
                modelId TEXT, effort TEXT, draft TEXT NOT NULL DEFAULT '',
                unread TEXT, createdAt INTEGER NOT NULL, updatedAt INTEGER NOT NULL
             );
             INSERT INTO session (id, projectId, title, draft, createdAt, updatedAt)
             VALUES ('old','p1','旧会话','',1,1);",
        )
        .unwrap();
        migrate_session_runner(&conn).unwrap();
        let runner: String = conn
            .query_row("SELECT runner FROM session WHERE id='old'", [], |r| {
                r.get(0)
            })
            .unwrap();
        assert_eq!(runner, "cli", "旧行必须默认 cli，不得改变既有行为");
        // 新插入行不指定 runner 时同样默认 cli
        conn.execute(
            "INSERT INTO session (id, title, createdAt, updatedAt) VALUES ('new','新会话',2,2)",
            [],
        )
        .unwrap();
        let runner: String = conn
            .query_row("SELECT runner FROM session WHERE id='new'", [], |r| {
                r.get(0)
            })
            .unwrap();
        assert_eq!(runner, "cli");
    }

    /// CR-069（T-089-02）：迁移幂等——连续执行两次不报错、数据不变。
    #[test]
    fn cr069_runner_migration_is_idempotent() {
        let conn = Connection::open_in_memory().unwrap();
        conn.execute_batch(
            "CREATE TABLE session (
                id TEXT PRIMARY KEY, projectId TEXT, serverId TEXT,
                title TEXT NOT NULL DEFAULT '新会话', cliId TEXT, providerId TEXT,
                modelId TEXT, effort TEXT, draft TEXT NOT NULL DEFAULT '',
                unread TEXT, createdAt INTEGER NOT NULL, updatedAt INTEGER NOT NULL
             );
             INSERT INTO session (id, projectId, title, draft, createdAt, updatedAt)
             VALUES ('old','p1','旧会话','',1,1);",
        )
        .unwrap();
        migrate_session_runner(&conn).unwrap();
        migrate_session_runner(&conn).unwrap();
        let (count, runner): (i64, String) = conn
            .query_row("SELECT COUNT(*), MAX(runner) FROM session", [], |r| {
                Ok((r.get(0)?, r.get(1)?))
            })
            .unwrap();
        assert_eq!(count, 1);
        assert_eq!(runner, "cli");
        // 列不重复
        let cols: Vec<String> = {
            let mut statement = conn.prepare("PRAGMA table_info(session)").unwrap();
            statement
                .query_map([], |row| row.get::<_, String>(1))
                .unwrap()
                .filter_map(Result::ok)
                .collect()
        };
        assert_eq!(
            cols.iter().filter(|name| name == &"runner").count(),
            1,
            "runner 列不应重复"
        );
        assert!(cols.iter().any(|name| name == "runner"));
    }

    /// CR-069（T-089-03）：CHECK 约束生效，非法通道值写入被拒。
    #[test]
    fn cr069_runner_rejects_unknown_value() {
        let conn = Connection::open_in_memory().unwrap();
        conn.execute_batch(
            "CREATE TABLE session (
                id TEXT PRIMARY KEY, projectId TEXT, serverId TEXT,
                title TEXT NOT NULL DEFAULT '新会话', cliId TEXT, providerId TEXT,
                modelId TEXT, effort TEXT, draft TEXT NOT NULL DEFAULT '',
                unread TEXT, createdAt INTEGER NOT NULL, updatedAt INTEGER NOT NULL
             );",
        )
        .unwrap();
        migrate_session_runner(&conn).unwrap();
        conn.execute(
            "INSERT INTO session (id, title, createdAt, updatedAt) VALUES ('r','会话',1,1)",
            [],
        )
        .unwrap();
        assert!(
            conn.execute("UPDATE session SET runner='bogus'", [])
                .is_err(),
            "runner='bogus' 必须被 CHECK 拒绝"
        );
        // 合法取值可以写入
        conn.execute("INSERT INTO session (id, title, createdAt, updatedAt, runner) VALUES ('p','平台会话',1,1,'platform')", []).unwrap();
        let runner: String = conn
            .query_row("SELECT runner FROM session WHERE id='p'", [], |r| r.get(0))
            .unwrap();
        assert_eq!(runner, "platform");
    }

    /// CR-163：结构迁移代数门控必须「首次执行、二次跳过」，且新增的统计覆盖索引确实建立。
    #[test]
    fn cr163_schema_version_gate_skips_second_migration() {
        let path = std::env::temp_dir().join(format!(
            "nestcraft-cr163-{}.db",
            uuid::Uuid::new_v4()
        ));
        {
            let conn = Connection::open(&path).unwrap();
            conn.busy_timeout(std::time::Duration::from_millis(BUSY_TIMEOUT_MS))
                .unwrap();
            conn.execute_batch(
                "PRAGMA journal_mode = WAL;
                 PRAGMA synchronous = NORMAL;
                 PRAGMA foreign_keys = ON;",
            )
            .unwrap();
            let fresh: i64 = conn
                .query_row("PRAGMA user_version", [], |row| row.get(0))
                .unwrap();
            assert_eq!(fresh, 0, "新库的 user_version 应为 0，才会跑完整迁移");
            migrate(&conn).expect("首次结构迁移应成功");
            conn.execute_batch(&format!("PRAGMA user_version = {SCHEMA_VERSION};"))
                .unwrap();
            let applied: i64 = conn
                .query_row("PRAGMA user_version", [], |row| row.get(0))
                .unwrap();
            assert_eq!(applied, SCHEMA_VERSION);
            let index: i64 = conn
                .query_row(
                    "SELECT COUNT(*) FROM sqlite_master WHERE type='index' AND name='idx_requirement_index_proj_type_status'",
                    [],
                    |row| row.get(0),
                )
                .unwrap();
            assert_eq!(index, 1, "项目进度统计依赖的覆盖索引必须存在");
        }
        {
            // 重开同一个库：门控应让调用方跳过结构迁移。
            let conn = Connection::open(&path).unwrap();
            let applied: i64 = conn
                .query_row("PRAGMA user_version", [], |row| row.get(0))
                .unwrap();
            assert!(
                applied >= SCHEMA_VERSION,
                "已升级的库不应再次执行结构迁移"
            );
        }
        let _ = std::fs::remove_file(&path);
    }

    /// BUG-078：既有 v6 库必须因 SCHEMA_VERSION 递增而执行一次结构迁移，补齐编排内部表。
    #[test]
    fn bug078_schema_version_bump_creates_missing_orchestration_tables() {
        let path = std::env::temp_dir().join(format!(
            "nestcraft-bug078-{}.db",
            uuid::Uuid::new_v4()
        ));
        {
            let conn = Connection::open(&path).unwrap();
            conn.execute_batch(
                "PRAGMA journal_mode = WAL;
                 PRAGMA synchronous = NORMAL;
                 PRAGMA foreign_keys = ON;
                 PRAGMA user_version = 6;",
            )
            .unwrap();
            let applied: i64 = conn
                .query_row("PRAGMA user_version", [], |row| row.get(0))
                .unwrap();
            assert_eq!(applied, 6);
            assert!(
                applied < SCHEMA_VERSION,
                "BUG-078：既有 v6 库必须触发结构迁移，SCHEMA_VERSION 需大于 6"
            );
            migrate(&conn).expect("v6 旧库结构迁移应成功");
            conn.execute_batch(&format!("PRAGMA user_version = {SCHEMA_VERSION};"))
                .unwrap();
            for table in [
                "orchestration_template_meta",
                "orchestration_run_node_executor",
            ] {
                let found: i64 = conn
                    .query_row(
                        "SELECT COUNT(*) FROM sqlite_master WHERE type='table' AND name=?1",
                        [table],
                        |row| row.get(0),
                    )
                    .unwrap();
                assert_eq!(found, 1, "旧库迁移后缺少表 {table}");
            }
            migrate(&conn).expect("重复结构迁移应幂等");
        }
        let _ = std::fs::remove_file(&path);
    }

    /// BUG-079：v8 旧库表级名称唯一约束迁移为仅约束未删除任务的部分唯一索引，保留行、外键与触发器。
    #[test]
    fn bug079_legacy_flow_name_unique_is_rebuilt_as_active_only_index() {
        let conn = Connection::open_in_memory().unwrap();
        conn.execute_batch(
            "PRAGMA foreign_keys = ON;
             CREATE TABLE project(id TEXT PRIMARY KEY, type TEXT NOT NULL, rootUri TEXT NOT NULL);
             INSERT INTO project VALUES('p','code','.');
             CREATE TABLE orchestration_flow (
                 id TEXT PRIMARY KEY, projectId TEXT NOT NULL REFERENCES project(id) ON DELETE RESTRICT,
                 scope TEXT NOT NULL CHECK(scope IN ('code','work')), name TEXT NOT NULL, description TEXT NOT NULL DEFAULT '',
                 enabled INTEGER NOT NULL DEFAULT 0 CHECK(enabled IN (0,1)), draftRevision INTEGER NOT NULL CHECK(draftRevision>=1),
                 draftJson TEXT NOT NULL CHECK(json_valid(draftJson)), publishedVersionId TEXT,
                 lastPlannedAt INTEGER, nextPlannedAt INTEGER, createdAt INTEGER NOT NULL, updatedAt INTEGER NOT NULL,
                 deletedAt INTEGER, templateId TEXT,
                 UNIQUE(id,projectId), UNIQUE(projectId,scope,name),
                 FOREIGN KEY(publishedVersionId,projectId) REFERENCES orchestration_flow_version(id,projectId) ON DELETE RESTRICT
             );
             INSERT INTO orchestration_flow(id,projectId,scope,name,description,draftRevision,draftJson,createdAt,updatedAt)
                 VALUES('f-active','p','code','活动任务','',1,'{}',1,1),
                       ('f-deleted','p','code','已删除任务','',1,'{}',1,1);",
        )
        .unwrap();
        crate::commands::orchestration::store::ensure_schema(&conn).unwrap();
        conn.execute(
            "UPDATE orchestration_flow SET deletedAt=2 WHERE id='f-deleted'",
            [],
        )
        .unwrap();
        // 旧约束仍把已删除任务的名称算作占用。
        assert!(conn
            .execute(
                "INSERT INTO orchestration_flow(id,projectId,scope,name,description,draftRevision,draftJson,createdAt,updatedAt) VALUES('f-new','p','code','已删除任务','',1,'{}',1,1)",
                [],
            )
            .is_err());
        migrate_orchestration_flow_active_name(&conn).expect("BUG-079 迁移应成功");
        let legacy: i64 = conn
            .query_row(
                "SELECT COUNT(*) FROM sqlite_master WHERE type='index' AND name='sqlite_autoindex_orchestration_flow_3'",
                [],
                |row| row.get(0),
            )
            .unwrap();
        assert_eq!(legacy, 0, "旧表级名称唯一约束应随重建移除");
        let partial: i64 = conn
            .query_row(
                "SELECT COUNT(*) FROM sqlite_master WHERE type='index' AND name='orchestration_flow_active_name'",
                [],
                |row| row.get(0),
            )
            .unwrap();
        assert_eq!(partial, 1, "部分唯一索引必须存在");
        let rows: i64 = conn
            .query_row("SELECT COUNT(*) FROM orchestration_flow", [], |row| {
                row.get(0)
            })
            .unwrap();
        assert_eq!(rows, 2, "迁移不得丢行");
        // 已删除任务的名称可复用；活动重名仍被拒绝。
        conn.execute(
            "INSERT INTO orchestration_flow(id,projectId,scope,name,description,draftRevision,draftJson,createdAt,updatedAt) VALUES('f-new','p','code','已删除任务','',1,'{}',1,1)",
            [],
        )
        .unwrap();
        assert!(conn
            .execute(
                "INSERT INTO orchestration_flow(id,projectId,scope,name,description,draftRevision,draftJson,createdAt,updatedAt) VALUES('f-dup','p','code','活动任务','',1,'{}',1,1)",
                [],
            )
            .is_err());
        let trigger: i64 = conn
            .query_row(
                "SELECT COUNT(*) FROM sqlite_master WHERE type='trigger' AND name='orchestration_published_owner'",
                [],
                |row| row.get(0),
            )
            .unwrap();
        assert_eq!(trigger, 1, "发布版本触发器必须重建");
        let violations: i64 = conn
            .query_row("SELECT COUNT(*) FROM pragma_foreign_key_check", [], |row| {
                row.get(0)
            })
            .unwrap();
        assert_eq!(violations, 0, "迁移后不应有外键违规");
        migrate_orchestration_flow_active_name(&conn).expect("BUG-079 重复迁移应幂等");

    /// BUG-078：既有 v6 库必须因 SCHEMA_VERSION 递增而执行一次结构迁移，补齐编排内部表。
    #[test]
    fn bug078_schema_version_bump_creates_missing_orchestration_tables() {
        let path = std::env::temp_dir().join(format!(
            "nestcraft-bug078-{}.db",
            uuid::Uuid::new_v4()
        ));
        {
            let conn = Connection::open(&path).unwrap();
            conn.execute_batch(
                "PRAGMA journal_mode = WAL;
                 PRAGMA synchronous = NORMAL;
                 PRAGMA foreign_keys = ON;
                 PRAGMA user_version = 6;",
            )
            .unwrap();
            let applied: i64 = conn
                .query_row("PRAGMA user_version", [], |row| row.get(0))
                .unwrap();
            assert_eq!(applied, 6);
            assert!(
                applied < SCHEMA_VERSION,
                "BUG-078：既有 v6 库必须触发结构迁移，SCHEMA_VERSION 需大于 6"
            );
            migrate(&conn).expect("v6 旧库结构迁移应成功");
            conn.execute_batch(&format!("PRAGMA user_version = {SCHEMA_VERSION};"))
                .unwrap();
            for table in [
                "orchestration_template_meta",
                "orchestration_run_node_executor",
            ] {
                let found: i64 = conn
                    .query_row(
                        "SELECT COUNT(*) FROM sqlite_master WHERE type='table' AND name=?1",
                        [table],
                        |row| row.get(0),
                    )
                    .unwrap();
                assert_eq!(found, 1, "旧库迁移后缺少表 {table}");
            }
            migrate(&conn).expect("重复结构迁移应幂等");
        }
        let _ = std::fs::remove_file(&path);
    }

    /// BUG-079：v8 旧库表级名称唯一约束迁移为仅约束未删除任务的部分唯一索引，保留行、外键与触发器。
    #[test]
    fn bug079_legacy_flow_name_unique_is_rebuilt_as_active_only_index() {
        let conn = Connection::open_in_memory().unwrap();
        conn.execute_batch(
            "PRAGMA foreign_keys = ON;
             CREATE TABLE project(id TEXT PRIMARY KEY, type TEXT NOT NULL, rootUri TEXT NOT NULL);
             INSERT INTO project VALUES('p','code','.');
             CREATE TABLE orchestration_flow (
                 id TEXT PRIMARY KEY, projectId TEXT NOT NULL REFERENCES project(id) ON DELETE RESTRICT,
                 scope TEXT NOT NULL CHECK(scope IN ('code','work')), name TEXT NOT NULL, description TEXT NOT NULL DEFAULT '',
                 enabled INTEGER NOT NULL DEFAULT 0 CHECK(enabled IN (0,1)), draftRevision INTEGER NOT NULL CHECK(draftRevision>=1),
                 draftJson TEXT NOT NULL CHECK(json_valid(draftJson)), publishedVersionId TEXT,
                 lastPlannedAt INTEGER, nextPlannedAt INTEGER, createdAt INTEGER NOT NULL, updatedAt INTEGER NOT NULL,
                 deletedAt INTEGER, templateId TEXT,
                 UNIQUE(id,projectId), UNIQUE(projectId,scope,name),
                 FOREIGN KEY(publishedVersionId,projectId) REFERENCES orchestration_flow_version(id,projectId) ON DELETE RESTRICT
             );
             INSERT INTO orchestration_flow(id,projectId,scope,name,description,draftRevision,draftJson,createdAt,updatedAt)
                 VALUES('f-active','p','code','活动任务','',1,'{}',1,1),
                       ('f-deleted','p','code','已删除任务','',1,'{}',1,1);",
        )
        .unwrap();
        crate::commands::orchestration::store::ensure_schema(&conn).unwrap();
        conn.execute(
            "UPDATE orchestration_flow SET deletedAt=2 WHERE id='f-deleted'",
            [],
        )
        .unwrap();
        // 旧约束仍把已删除任务的名称算作占用。
        assert!(conn
            .execute(
                "INSERT INTO orchestration_flow(id,projectId,scope,name,description,draftRevision,draftJson,createdAt,updatedAt) VALUES('f-new','p','code','已删除任务','',1,'{}',1,1)",
                [],
            )
            .is_err());
        migrate_orchestration_flow_active_name(&conn).expect("BUG-079 迁移应成功");
        let legacy: i64 = conn
            .query_row(
                "SELECT COUNT(*) FROM sqlite_master WHERE type='index' AND name='sqlite_autoindex_orchestration_flow_3'",
                [],
                |row| row.get(0),
            )
            .unwrap();
        assert_eq!(legacy, 0, "旧表级名称唯一约束应随重建移除");
        let partial: i64 = conn
            .query_row(
                "SELECT COUNT(*) FROM sqlite_master WHERE type='index' AND name='orchestration_flow_active_name'",
                [],
                |row| row.get(0),
            )
            .unwrap();
        assert_eq!(partial, 1, "部分唯一索引必须存在");
        let rows: i64 = conn
            .query_row("SELECT COUNT(*) FROM orchestration_flow", [], |row| {
                row.get(0)
            })
            .unwrap();
        assert_eq!(rows, 2, "迁移不得丢行");
        // 已删除任务的名称可复用；活动重名仍被拒绝。
        conn.execute(
            "INSERT INTO orchestration_flow(id,projectId,scope,name,description,draftRevision,draftJson,createdAt,updatedAt) VALUES('f-new','p','code','已删除任务','',1,'{}',1,1)",
            [],
        )
        .unwrap();
        assert!(conn
            .execute(
                "INSERT INTO orchestration_flow(id,projectId,scope,name,description,draftRevision,draftJson,createdAt,updatedAt) VALUES('f-dup','p','code','活动任务','',1,'{}',1,1)",
                [],
            )
            .is_err());
        let trigger: i64 = conn
            .query_row(
                "SELECT COUNT(*) FROM sqlite_master WHERE type='trigger' AND name='orchestration_published_owner'",
                [],
                |row| row.get(0),
            )
            .unwrap();
        assert_eq!(trigger, 1, "发布版本触发器必须重建");
        let violations: i64 = conn
            .query_row("SELECT COUNT(*) FROM pragma_foreign_key_check", [], |row| {
                row.get(0)
            })
            .unwrap();
        assert_eq!(violations, 0, "迁移后不应有外键违规");
        migrate_orchestration_flow_active_name(&conn).expect("BUG-079 重复迁移应幂等");
    }
}
