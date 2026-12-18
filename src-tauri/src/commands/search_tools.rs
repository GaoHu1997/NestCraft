//! CR-093：AI 本地与联网搜索工具。
//!
//! 覆盖两类能力（用户已确认）：
//! - **本地**：`fs_grep`（内容正则检索）/`fs_glob`（文件名/路径匹配）。范围＝**项目授权目录**
//!   （`setting_default(scope=projectId, key='search.authDirs')` 的 JSON 数组）；复用 fs.rs 的
//!   canonicalize 白名单思路，防目录穿越与符号链接逃逸，受结果/字节/文件大小上限与二进制跳过约束。
//! - **联网**：`web_search`（默认抓 DuckDuckGo HTML，Bing 备用；设置可配 Tavily），
//!   `web_fetch`（网页 HTML→Markdown，AI 阅读友好）。仅 http/https，拒绝 localhost/私网/内网（SSRF）。
//!
//! 决策（用户 2026-11-25 授权「决策按推荐」）：
//! - 授权目录按**项目**存储（会话绑定项目，等价于「对话时授权」），默认空→本地工具提示先授权。
//! - 联网后端默认 `default`（免 key 抓取）；配置 Tavily 且可用→走 Tavily，失败回退默认并提示。
//! - 后端密钥存 `data_dir/secrets/search.json`（受管密钥文件，不写入 setting_default、不进日志）。
//!
//! 未验证：真实网络抓取（DuckDuckGo/Bing/Tavily 结果页结构随版本变化）需实际联网复验；
//! SSRF 仅做主机名/字面 IP 黑名单，未做 DNS 解析防重绑定（见 LLD 限制）。

use crate::commands::ai_tools::{
    file_scope::{AccessPolicy, PathProof},
    ToolContext,
};
use crate::db;
use serde_json::{json, Value};
use std::collections::BTreeMap;
use std::path::{Path, PathBuf};

// ---------- 设置键 ----------
const K_SESSION_DIRS: &str = "search.extraDirs"; // scope=session:<sessionId>（CR-104 会话级授权）

pub(crate) fn setting_get(conn: &rusqlite::Connection, scope: &str, key: &str) -> Option<String> {
    conn.query_row(
        "SELECT value FROM setting_default WHERE scope=?1 AND key=?2",
        [scope, key],
        |r| r.get::<_, Option<String>>(0),
    )
    .ok()
    .flatten()
}

pub(crate) fn setting_set(
    conn: &rusqlite::Connection,
    scope: &str,
    key: &str,
    value: &str,
) -> Result<(), String> {
    conn.execute(
        "INSERT INTO setting_default(scope,key,value,updatedAt) VALUES(?1,?2,?3,?4)
         ON CONFLICT(scope,key) DO UPDATE SET value=excluded.value, updatedAt=excluded.updatedAt",
        rusqlite::params![scope, key, value, crate::models::now_ms()],
    )
    .map_err(|e| e.to_string())?;
    Ok(())
}

// ---------- 后端密钥文件 ----------
fn secrets_file(data_dir: &Path) -> PathBuf {
    data_dir.join("secrets").join("search.json")
}

pub(crate) fn read_secrets(data_dir: &Path) -> BTreeMap<String, String> {
    std::fs::read_to_string(secrets_file(data_dir))
        .ok()
        .and_then(|s| serde_json::from_str::<BTreeMap<String, String>>(&s).ok())
        .unwrap_or_default()
}

pub(crate) fn write_secrets(data_dir: &Path, map: &BTreeMap<String, String>) -> Result<(), String> {
    let path = secrets_file(data_dir);
    if let Some(parent) = path.parent() {
        std::fs::create_dir_all(parent).map_err(|e| format!("密钥目录不可写：{e}"))?;
    }
    let body = serde_json::to_vec(map).map_err(|e| e.to_string())?;
    std::fs::write(&path, body).map_err(|e| format!("密钥写入失败：{e}"))
}

// ---------- 项目与授权目录 ----------
fn resolve_project(ctx: &ToolContext, args: &Value) -> Result<String, String> {
    let bound = ctx
        .project_id
        .as_deref()
        .filter(|v| !v.trim().is_empty())
        .ok_or("本地搜索要求可信项目绑定；模型参数不能建立或切换项目")?;
    if let Some(pid) = args
        .get("projectId")
        .and_then(Value::as_str)
        .map(str::trim)
        .filter(|v| !v.is_empty())
    {
        if pid != bound {
            return Err("搜索项目与会话绑定不一致".into());
        }
    }
    Ok(bound.to_owned())
}

fn scope_for_session(session_id: &str) -> String {
    format!("session:{session_id}")
}

/// 校验并规范化一个可搜索目录：必须是存在的绝对目录。
fn canonical_dir(raw: &str) -> Result<PathBuf, String> {
    let t = raw.trim();
    if t.is_empty() {
        return Err("目录不能为空".into());
    }
    let p = Path::new(t);
    if !p.is_absolute() {
        return Err(format!("搜索目录必须是绝对路径：{t}"));
    }
    let c = std::fs::canonicalize(p).map_err(|_| format!("目录不可访问：{t}"))?;
    if !c.is_dir() {
        return Err(format!("不是目录：{t}"));
    }
    Ok(c)
}

/// 会话绑定项目的根目录（canonical）。项目不存在或不可访问时返回 None。
fn project_root(conn: &rusqlite::Connection, project_id: &str) -> Option<PathBuf> {
    let uri: String = conn
        .query_row(
            "SELECT rootUri FROM project WHERE id=?1",
            [project_id],
            |r| r.get(0),
        )
        .ok()?;
    std::fs::canonicalize(&uri).ok().filter(|p| p.is_dir())
}

/// 会话级额外搜索目录（实时读取，目录不可访问时跳过）。
fn session_extra_dirs(conn: &rusqlite::Connection, session_id: &str) -> Vec<PathBuf> {
    setting_get(conn, &scope_for_session(session_id), K_SESSION_DIRS)
        .and_then(|s| serde_json::from_str::<Vec<String>>(&s).ok())
        .unwrap_or_default()
        .into_iter()
        .filter_map(|d| std::fs::canonicalize(d).ok())
        .filter(|p| p.is_dir())
        .collect()
}

/// 会话权限档位；历史记录 NULL 视为 default。
fn session_permission_mode(conn: &rusqlite::Connection, session_id: Option<&str>) -> String {
    session_id
        .and_then(|sid| {
            conn.query_row(
                "SELECT permissionMode FROM session WHERE id=?1",
                [sid],
                |r| r.get::<_, Option<String>>(0),
            )
            .ok()
            .flatten()
        })
        .filter(|m| !m.trim().is_empty())
        .unwrap_or_else(|| "default".into())
}

/// Host-only declaration stored in the live ChildScope; the temporary JSON is transport only.
pub(crate) fn subagent_search_scope_snapshot(
    conn: &rusqlite::Connection,
    parent_session_id: &str,
    parent_turn_id: &str,
    project_id: &str,
    feature_id: Option<&str>,
    permission: &str,
    agent_id: &str,
    generation: u64,
) -> Result<Value, String> {
    if parent_session_id.is_empty()
        || project_id.is_empty()
        || agent_id.is_empty()
        || parent_turn_id.is_empty()
        || generation == 0
    {
        return Err("搜索范围快照身份无效".into());
    }
    let workspace = super::chat_worktree::active(conn, project_id, Some(parent_session_id))?;
    let worktree_root = workspace
        .as_ref()
        .map(|binding| binding.cwd().to_path_buf())
        .or_else(|| project_root(conn, project_id))
        .ok_or("项目搜索根不可访问")?;
    let worktree_root = std::fs::canonicalize(&worktree_root)
        .map_err(|_| "项目搜索根不可访问")?;
    let mut roots = vec![worktree_root.clone()];
    let mut extra_dirs = Vec::new();
    if !matches!(permission, "plan" | "readonly") {
        for dir in session_extra_dirs(conn, parent_session_id) {
            if !roots.contains(&dir) {
                roots.push(dir.clone());
                extra_dirs.push(dir);
            }
        }
    }
    let (web_search_enabled, web_fetch_enabled, web_engines) = web_capabilities_on(conn)?;
    let grant_revision: Option<i64> = if matches!(permission,"plan" | "readonly") {
        None
    } else {
        conn.query_row("SELECT updatedAt FROM setting_default WHERE scope=?1 AND key=?2",
            rusqlite::params![scope_for_session(parent_session_id),K_SESSION_DIRS], |row|row.get(0)).ok()
    };
    let worktree_identity: Option<String> = conn.query_row(
        "SELECT placementId || ':' || COALESCE(gitDir,'') || ':' || COALESCE(baseCommit,'') FROM chat_session_worktree WHERE sessionId=?1",
        [parent_session_id], |row|row.get(0),
    ).ok();
    Ok(json!({
        "schema": "subagent-search-scope-v1",
        "parentSessionId": parent_session_id,
        "turnId": parent_turn_id,
        "projectId": project_id,
        "featureId": feature_id,
        "agentId": agent_id,
        "generation": generation,
        "permission": permission,
        "roots": roots.iter().map(|root| root.to_string_lossy().to_string()).collect::<Vec<_>>(),
        "worktreeRoot": worktree_root.to_string_lossy().to_string(),
        "worktree": workspace.is_some(),
        "sourceRoot": project_root(conn, project_id).map(|root| root.to_string_lossy().to_string()),
        "extraDirs": extra_dirs.iter().map(|root| root.to_string_lossy().to_string()).collect::<Vec<_>>(),
        "grantRevision": grant_revision,
        "worktreeIdentity": worktree_identity,
        "webSearchEnabled": web_search_enabled,
        "webFetchEnabled": web_fetch_enabled,
        "webEngines": web_engines,
    }))
}

pub(crate) fn web_capabilities_on(conn: &rusqlite::Connection) -> Result<(bool,bool,Vec<String>),String> {
    let web_engines = setting_get(conn, "global", "search.web.engines")
        .and_then(|raw| serde_json::from_str::<Vec<String>>(&raw).ok())
        .unwrap_or_else(|| super::search_web::ALL_ENGINES.iter().map(|name| name.to_string()).collect())
        .into_iter().filter(|name|super::search_web::ALL_ENGINES.contains(&name.as_str())).take(16).collect::<Vec<_>>();
    let master = super::ai_tools::workbench_master_enabled(conn)?;
    let search = master && super::ai_tools::tool_enabled(conn,"web.search") && !web_engines.is_empty();
    let fetch = master && super::ai_tools::tool_enabled(conn,"web.fetch")
        && setting_get(conn,"global","search.webFetch.enabled").as_deref() != Some("0");
    Ok((search,fetch,web_engines))
}

pub(crate) fn trusted_search_scope_on(
    conn: &rusqlite::Connection,
    ctx: &ToolContext,
) -> Result<Option<(Value, Vec<PathBuf>)>, String> {
    let manifest = super::image_artifacts::child_capabilities_on(conn, ctx)?;
    let Some(manifest) = manifest else {
        if super::ai_tools::stdio_search_scope_file(ctx).is_some() {
            return Err("SEARCH_SCOPE_DENIED: 搜索参数缺少宿主 lease 声明".into());
        }
        return Ok(None);
    };
    let value = manifest["searchScope"].clone();
    // Always recompute current authorization, rather than consuming roots from the file.
    let current = subagent_search_scope_snapshot(
        conn,
        value["parentSessionId"].as_str().ok_or("搜索父会话缺失")?,
        value["turnId"].as_str().ok_or("搜索父轮缺失")?,
        value["projectId"].as_str().ok_or("搜索项目缺失")?,
        value["featureId"].as_str(),
        value["permission"].as_str().ok_or("搜索权限缺失")?,
        value["agentId"].as_str().ok_or("搜索子代次缺失")?,
        value["generation"].as_u64().ok_or("搜索子代次缺失")?,
    )?;
    for key in ["roots", "worktreeRoot", "worktree", "sourceRoot", "extraDirs", "grantRevision", "worktreeIdentity"] {
        if current[key] != value[key] {
            return Err("SEARCH_SCOPE_CHANGED: 搜索授权或 Worktree 已变化，请重新派发".into());
        }
    }
    let roots = value
        .get("roots")
        .and_then(Value::as_array)
        .ok_or("搜索范围快照缺少 roots")?
        .iter()
        .map(|root| {
            let raw = root.as_str().ok_or("搜索范围快照根目录无效")?;
            canonical_dir(raw)
        })
        .collect::<Result<Vec<_>, _>>()?;
    if roots.is_empty() || roots.len() > 64 {
        return Err("搜索范围快照根目录数量无效".into());
    }
    Ok(Some((value, roots)))
}

/// 本轮可搜索的根目录集合：项目根 + 会话额外目录；规划（plan）档位只保留项目根。
fn search_roots(
    conn: &rusqlite::Connection,
    ctx: &ToolContext,
    project_id: &str,
) -> Result<Vec<PathBuf>, String> {
    if let Some((_snapshot, roots)) = trusted_search_scope_on(conn, ctx)? {
        return Ok(roots);
    }
    let mut roots: Vec<PathBuf> = Vec::new();
    let workspace = super::chat_worktree::active(conn, project_id, ctx.session_id.as_deref())?;
    if let Some(root) = workspace
        .as_ref()
        .map(|binding| binding.cwd().to_path_buf())
        .or_else(|| project_root(conn, project_id))
    {
        roots.push(root);
    }
    if session_permission_mode(conn, ctx.session_id.as_deref()) != "plan" {
        if let Some(sid) = ctx.session_id.as_deref() {
            for dir in session_extra_dirs(conn, sid) {
                if !roots.contains(&dir) {
                    roots.push(dir);
                }
            }
        }
    }
    if roots.is_empty() {
        return Err(
            "当前会话没有可搜索范围：请先选择项目，或在 AI 侧栏「搜索授权」中为本会话添加目录。"
                .into(),
        );
    }
    Ok(roots)
}

/// 在某个根下解析搜索起点；`sub` 为空取根本身。
/// 返回 `Err("OUT_OF_SCOPE")` 表示该路径不在这个根内。
fn start_under_root(root: &Path, sub: Option<&str>) -> Result<PathBuf, String> {
    let root_c = std::fs::canonicalize(root)
        .map_err(|_| format!("目录不可访问：{}", root.to_string_lossy()))?;
    match sub {
        None => Ok(root_c),
        Some(sp) => {
            let p = Path::new(sp);
            let cand = if p.is_absolute() {
                p.to_path_buf()
            } else {
                root_c.join(p)
            };
            let c =
                std::fs::canonicalize(&cand).map_err(|_| format!("路径不存在或不可访问：{sp}"))?;
            if c.starts_with(&root_c) {
                Ok(c)
            } else {
                Err("OUT_OF_SCOPE".into())
            }
        }
    }
}

fn out_of_scope_error(sub: Option<&str>) -> String {
    match sub {
        Some(sp) => format!(
            "搜索范围外：{sp}。默认范围仅包含当前项目根与会话已授权目录；如需搜索该目录，请在 AI 侧栏「搜索授权」中为本会话添加（仅本会话有效）。"
        ),
        None => "搜索范围外：该目录不在当前会话的可搜索范围内。".into(),
    }
}

// ---------- Tauri 命令：会话授权目录与配置 ----------

/// 读取某会话的搜索范围：项目根、额外目录、权限档位。
#[tauri::command]
pub fn search_session_scope_get(session_id: String) -> Result<Value, String> {
    let guard = db::conn()?;
    let conn = guard.as_ref().ok_or("db not initialized")?;
    super::chat::require_user_session(conn, &session_id)?;
    let project_id: Option<String> = conn
        .query_row(
            "SELECT projectId FROM session WHERE id=?1",
            [&session_id],
            |r| r.get(0),
        )
        .ok()
        .flatten();
    let root = project_id
        .as_deref()
        .and_then(|pid| {
            if super::chat_worktree::selected(conn, &session_id).ok()? {
                super::chat_worktree::active(conn, pid, Some(&session_id))
                    .ok()?
                    .map(|binding| binding.cwd().to_path_buf())
            } else {
                project_root(conn, pid)
            }
        })
        .map(|p| p.to_string_lossy().to_string());
    let extra: Vec<String> = session_extra_dirs(conn, &session_id)
        .into_iter()
        .map(|p| p.to_string_lossy().to_string())
        .collect();
    Ok(json!({
        "projectRoot": root,
        "extraDirs": extra,
        "permissionMode": session_permission_mode(conn, Some(&session_id)),
    }))
}

/// 为某会话添加一个额外搜索目录（仅本会话有效；去重、canonical 化）。
#[tauri::command]
pub fn search_session_dirs_add(session_id: String, dir: String) -> Result<Vec<String>, String> {
    // CR-165：先通过只读池校验会话，再在锁外执行 canonicalize，最后短写锁落库。
    db::with_read_conn(|conn| super::chat::require_user_session(conn, &session_id))?;
    let c = canonical_dir(&dir)?;
    let guard = db::conn()?;
    let conn = guard.as_ref().ok_or("db not initialized")?;
    super::chat::require_user_session(conn, &session_id)?;
    let mut dirs = session_extra_dirs(conn, &session_id);
    if !dirs.contains(&c) {
        dirs.push(c);
    }
    let out: Vec<String> = dirs
        .iter()
        .map(|p| p.to_string_lossy().to_string())
        .collect();
    let json_v = serde_json::to_string(&out).map_err(|e| e.to_string())?;
    setting_set(
        conn,
        &scope_for_session(&session_id),
        K_SESSION_DIRS,
        &json_v,
    )?;
    Ok(out)
}

/// 移除某会话的一个额外搜索目录。
#[tauri::command]
pub fn search_session_dirs_remove(session_id: String, dir: String) -> Result<Vec<String>, String> {
    db::with_read_conn(|conn| super::chat::require_user_session(conn, &session_id))?;
    let target = std::fs::canonicalize(dir.trim())
        .map(|p| p.to_string_lossy().to_string())
        .unwrap_or_else(|_| dir.trim().to_string());
    let guard = db::conn()?;
    let conn = guard.as_ref().ok_or("db not initialized")?;
    super::chat::require_user_session(conn, &session_id)?;
    let dirs: Vec<String> = session_extra_dirs(conn, &session_id)
        .into_iter()
        .map(|p| p.to_string_lossy().to_string())
        .filter(|p| p != &target)
        .collect();
    let json_v = serde_json::to_string(&dirs).map_err(|e| e.to_string())?;
    setting_set(
        conn,
        &scope_for_session(&session_id),
        K_SESSION_DIRS,
        &json_v,
    )?;
    Ok(dirs)
}

/// 读取联网搜索配置（不含密钥明文，只返回是否已配置及各引擎状态）。
#[tauri::command]
pub fn search_config_get() -> Result<Value, String> {
    crate::commands::search_web::config_snapshot()
}

/// 保存联网搜索配置。tavilyKey 为 None 表示不改，空串表示清空。
#[tauri::command]
#[allow(clippy::too_many_arguments)]
pub fn search_config_set(
    engines: Option<Vec<String>>,
    tavily_base_url: Option<String>,
    tavily_key: Option<String>,
    timeout_sec: Option<i64>,
    max_results: Option<i64>,
    cache_ttl_min: Option<i64>,
    safe_search: Option<String>,
    bing_market: Option<String>,
    web_fetch_enabled: Option<bool>,
) -> Result<(), String> {
    crate::commands::search_web::config_save(
        engines,
        tavily_base_url,
        tavily_key,
        timeout_sec,
        max_results,
        cache_ttl_min,
        safe_search,
        bing_market,
        web_fetch_enabled,
    )
}

/// 测试单个搜索引擎。同步网络必须离开窗口线程；许可在工作者结束时释放。
#[tauri::command]
pub async fn search_engine_test(engine: String) -> Result<Value, String> {
    let engine = engine.trim().to_string();
    let permit = crate::commands::search_web::reserve_engine_test(&engine)?;
    run_engine_test_job(move || {
        let _permit = permit;
        crate::commands::search_web::test_engine(&engine)
    })
    .await
}

async fn run_engine_test_job(
    job: impl FnOnce() -> Value + Send + 'static,
) -> Result<Value, String> {
    tauri::async_runtime::spawn_blocking(job)
        .await
        .map_err(|_| "搜索测试工作者异常结束，请重试".to_string())
}

/// 反推应用数据根：setting_default 里没有直接存 data_dir，这里从 DB 文件位置推得。
pub(crate) fn data_root(conn: &rusqlite::Connection) -> Result<PathBuf, String> {
    // db 文件位于 <root>/db/workbench.db；用 PRAGMA database_list 取路径。
    let mut stmt = conn
        .prepare("PRAGMA database_list")
        .map_err(|e| e.to_string())?;
    let mut rows = stmt.query([]).map_err(|e| e.to_string())?;
    while let Some(row) = rows.next().map_err(|e| e.to_string())? {
        let name: String = row.get(1).unwrap_or_default();
        if name == "main" {
            let file: String = row.get(2).unwrap_or_default();
            let p = PathBuf::from(file);
            // <root>/db/workbench.db -> <root>
            if let Some(db_dir) = p.parent() {
                if let Some(root) = db_dir.parent() {
                    return Ok(root.to_path_buf());
                }
            }
        }
    }
    Err("无法定位应用数据目录".into())
}

// ---------- 本地搜索 ----------

fn is_probably_binary(sample: &[u8]) -> bool {
    sample.iter().take(8192).any(|b| *b == 0)
}

const MAX_FILE_BYTES: u64 = 4 * 1024 * 1024; // 单文件 4MiB 上限

fn rel_display(root: &Path, p: &Path) -> String {
    p.strip_prefix(root)
        .map(|r| r.to_string_lossy().replace('\\', "/"))
        .unwrap_or_else(|_| p.to_string_lossy().replace('\\', "/"))
}

fn current_search_scope(
    ctx: &ToolContext,
    project: &str,
    roots: &[PathBuf],
    policy: &AccessPolicy,
) -> Result<(), String> {
    let guard = db::conn()?;
    let conn = guard.as_ref().ok_or("db not initialized")?;
    policy.ensure_current(conn, ctx)?;
    if search_roots(conn, ctx, project)? != roots {
        return Err("FILE_SCOPE_CHANGED: 会话搜索范围已变化，请重新检索".into());
    }
    Ok(())
}

fn finish_search(
    ctx: &ToolContext,
    project: &str,
    roots: &[PathBuf],
    policy: &AccessPolicy,
    proofs: &[PathProof],
) -> Result<(), String> {
    current_search_scope(ctx, project, roots, policy)?;
    for proof in proofs {
        proof.verify(policy)?;
    }
    current_search_scope(ctx, project, roots, policy)
}

/// fs_grep：在项目授权目录内按正则检索文件内容。
pub(crate) fn tool_fs_grep(ctx: &ToolContext, args: &Value) -> Result<Value, String> {
    let project_id = resolve_project(ctx, args)?;
    let pattern = args
        .get("pattern")
        .and_then(Value::as_str)
        .map(str::trim)
        .unwrap_or("");
    if pattern.is_empty() {
        return Err("缺少必填参数：pattern".into());
    }
    let case_sensitive = args
        .get("caseSensitive")
        .and_then(Value::as_bool)
        .unwrap_or(false);
    let max_results: usize = args
        .get("maxResults")
        .and_then(Value::as_i64)
        .map(|v| v.clamp(1, 1000) as usize)
        .unwrap_or(200);
    let glob_filter = args
        .get("glob")
        .and_then(Value::as_str)
        .map(str::trim)
        .filter(|v| !v.is_empty());
    let sub_path = args
        .get("path")
        .and_then(Value::as_str)
        .map(str::trim)
        .filter(|v| !v.is_empty());

    let re = regex::RegexBuilder::new(pattern)
        .case_insensitive(!case_sensitive)
        .build()
        .map_err(|e| format!("正则无效：{e}"))?;
    let glob_matcher = match glob_filter {
        Some(g) => Some(
            globset::Glob::new(g)
                .map_err(|e| format!("glob 无效：{e}"))?
                .compile_matcher(),
        ),
        None => None,
    };

    let (authorized_roots, roots, starts, policy) = {
        let guard = db::conn()?;
        let conn = guard.as_ref().ok_or("db not initialized")?;
        let authorized_roots = search_roots(conn, ctx, &project_id)?;
        let policy = AccessPolicy::load(conn, ctx, &project_id)?;
        let roots: Vec<_> = authorized_roots
            .iter()
            .filter(|root| policy.visible_entry(root))
            .cloned()
            .collect();
        let mut starts: Vec<(PathBuf, PathBuf)> = Vec::new();
        let mut scope_miss = false;
        let mut last_err: Option<String> = None;
        for root in &roots {
            match start_under_root(root, sub_path) {
                Ok(start) if policy.visible_entry(&start) => starts.push((root.clone(), start)),
                Ok(_) => {
                    last_err = Some(
                        "KNOWLEDGE_OR_PRIVATE_SCOPE_DENIED: 搜索起点不在允许读取的范围内".into(),
                    )
                }
                Err(e) if e == "OUT_OF_SCOPE" => scope_miss = true,
                Err(e) => last_err = Some(e),
            }
        }
        if starts.is_empty() {
            return Err(if scope_miss {
                out_of_scope_error(sub_path)
            } else {
                last_err.unwrap_or_else(|| "没有可搜索的目录".into())
            });
        }
        (authorized_roots, roots, starts, policy)
    };

    let mut matches: Vec<Value> = Vec::new();
    let mut proofs = Vec::new();
    let mut truncated = false;
    'outer: for (root, start) in &starts {
        let filter = policy.clone();
        let walker = ignore::WalkBuilder::new(start)
            .standard_filters(true)
            .follow_links(false)
            .filter_entry(move |entry| filter.visible_entry(entry.path()))
            .build();
        for ent in walker.flatten() {
            if matches.len() >= max_results {
                truncated = true;
                break 'outer;
            }
            let path = ent.path();
            if !path.is_file() {
                continue;
            }
            if let Some(m) = &glob_matcher {
                let fname = path.file_name().and_then(|s| s.to_str()).unwrap_or("");
                if !m.is_match(fname) {
                    continue;
                }
            }
            current_search_scope(ctx, &project_id, &authorized_roots, &policy)?;
            let file = match policy.open(root, path) {
                Ok(file) => file,
                Err(_) => continue,
            };
            let bytes = match file.bytes(MAX_FILE_BYTES) {
                Ok(bytes) if !is_probably_binary(&bytes) => bytes,
                _ => continue,
            };
            let content = match String::from_utf8(bytes) {
                Ok(c) => c,
                Err(_) => continue,
            };
            file.verify()?;
            current_search_scope(ctx, &project_id, &authorized_roots, &policy)?;
            let mut recorded = false;
            for (i, line) in content.lines().enumerate() {
                if re.is_match(line) {
                    if !recorded {
                        proofs.push(file.proof_bytes(content.as_bytes()));
                        recorded = true;
                    }
                    matches.push(json!({
                        "path": path.to_string_lossy().to_string(),
                        "relative": rel_display(root, path),
                        "line": i + 1,
                        "text": line.chars().take(300).collect::<String>(),
                    }));
                    if matches.len() >= max_results {
                        truncated = true;
                        break 'outer;
                    }
                }
            }
        }
    }
    finish_search(ctx, &project_id, &authorized_roots, &policy, &proofs)?;
    Ok(json!({
        "matches": matches,
        "count": matches.len(),
        "truncated": truncated,
        "searchRoots": roots.iter().map(|p| p.to_string_lossy().to_string()).collect::<Vec<_>>(),
    }))
}

/// fs_glob：在当前会话可搜索范围（项目根 + 会话额外目录）内按文件名/相对路径 glob 匹配。
pub(crate) fn tool_fs_glob(ctx: &ToolContext, args: &Value) -> Result<Value, String> {
    let project_id = resolve_project(ctx, args)?;
    let pattern = args
        .get("pattern")
        .and_then(Value::as_str)
        .map(str::trim)
        .unwrap_or("");
    if pattern.is_empty() {
        return Err("缺少必填参数：pattern".into());
    }
    let case_sensitive = args
        .get("caseSensitive")
        .and_then(Value::as_bool)
        .unwrap_or(false);
    let max_results: usize = args
        .get("maxResults")
        .and_then(Value::as_i64)
        .map(|v| v.clamp(1, 5000) as usize)
        .unwrap_or(500);
    let glob = globset::GlobBuilder::new(pattern)
        .case_insensitive(!case_sensitive)
        .literal_separator(false)
        .build()
        .map_err(|e| format!("glob 无效：{e}"))?;
    let matcher = glob.compile_matcher();

    let (authorized_roots, roots, policy) = {
        let guard = db::conn()?;
        let conn = guard.as_ref().ok_or("db not initialized")?;
        let authorized = search_roots(conn, ctx, &project_id)?;
        let policy = AccessPolicy::load(conn, ctx, &project_id)?;
        let roots: Vec<_> = authorized
            .iter()
            .filter(|root| policy.visible_entry(root))
            .cloned()
            .collect();
        if roots.is_empty() {
            return Err("KNOWLEDGE_OR_PRIVATE_SCOPE_DENIED: 当前搜索根没有允许读取的范围".into());
        }
        (authorized, roots, policy)
    };

    let mut files: Vec<Value> = Vec::new();
    let mut proofs = Vec::new();
    let mut truncated = false;
    'outer: for root in &roots {
        let filter = policy.clone();
        let walker = ignore::WalkBuilder::new(root)
            .standard_filters(true)
            .follow_links(false)
            .filter_entry(move |entry| filter.visible_entry(entry.path()))
            .build();
        for ent in walker.flatten() {
            if files.len() >= max_results {
                truncated = true;
                break 'outer;
            }
            let path = ent.path();
            if !path.is_file() {
                continue;
            }
            let rel = rel_display(root, path);
            let fname = path.file_name().and_then(|s| s.to_str()).unwrap_or("");
            if matcher.is_match(rel.as_str()) || matcher.is_match(fname) {
                current_search_scope(ctx, &project_id, &authorized_roots, &policy)?;
                let file = match policy.open(root, path) {
                    Ok(file) => file,
                    Err(_) => continue,
                };
                file.verify()?;
                proofs.push(file.proof());
                files.push(json!({
                    "path": path.to_string_lossy().to_string(),
                    "relative": rel,
                }));
            }
        }
    }
    finish_search(ctx, &project_id, &authorized_roots, &policy, &proofs)?;
    Ok(json!({
        "files": files,
        "count": files.len(),
        "truncated": truncated,
        "searchRoots": roots.iter().map(|p| p.to_string_lossy().to_string()).collect::<Vec<_>>(),
    }))
}

// ---------- 联网搜索 ----------

/// web_search：按启用的引擎与回退顺序搜索（CR-138 核心机制在 search_web）。
pub(crate) fn tool_web_search(_ctx: &ToolContext, args: &Value) -> Result<Value, String> {
    let query = args
        .get("query")
        .and_then(Value::as_str)
        .map(str::trim)
        .unwrap_or("");
    if query.is_empty() {
        return Err("缺少必填参数：query".into());
    }
    let count = args
        .get("count")
        .and_then(Value::as_i64)
        .map(|v| v as usize);
    let engine = args.get("engine").and_then(Value::as_str);
    let time = args.get("timeRange");
    crate::commands::search_web::run_search(query, count, time, engine)
}

/// advanced_search：带时间过滤的联网搜索（复用统一回退与缓存）。
pub(crate) fn tool_advanced_search(_ctx: &ToolContext, args: &Value) -> Result<Value, String> {
    let query = args
        .get("query")
        .and_then(Value::as_str)
        .map(str::trim)
        .unwrap_or("");
    if query.is_empty() {
        return Err("缺少必填参数：query".into());
    }
    let count = args
        .get("maxResults")
        .and_then(Value::as_i64)
        .map(|v| v as usize);
    let engine = args.get("engine").and_then(Value::as_str);
    let time = args.get("timeRange");
    crate::commands::search_web::run_search(query, count, time, engine)
}

/// multi_search：并发多引擎，按 URL 合并去重并标注 seenIn。
pub(crate) fn tool_multi_search(_ctx: &ToolContext, args: &Value) -> Result<Value, String> {
    let query = args
        .get("query")
        .and_then(Value::as_str)
        .map(str::trim)
        .unwrap_or("");
    if query.is_empty() {
        return Err("缺少必填参数：query".into());
    }
    let max = args
        .get("maxResults")
        .and_then(Value::as_i64)
        .map(|v| v as usize);
    let engines: Option<Vec<String>> = args.get("engines").and_then(Value::as_array).map(|a| {
        a.iter()
            .filter_map(|v| v.as_str().map(str::to_string))
            .collect()
    });
    crate::commands::search_web::run_multi(query, max, engines.as_ref())
}

/// platform_search：平台/垂直站点检索（GitHub / Hacker News / Stack Overflow）。
pub(crate) fn tool_platform_search(_ctx: &ToolContext, args: &Value) -> Result<Value, String> {
    let platform = args
        .get("platform")
        .and_then(Value::as_str)
        .map(str::trim)
        .unwrap_or("");
    if platform.is_empty() {
        return Err("缺少必填参数：platform".into());
    }
    let query = args
        .get("query")
        .and_then(Value::as_str)
        .map(str::trim)
        .unwrap_or("");
    if query.is_empty() {
        return Err("缺少必填参数：query".into());
    }
    let max = args
        .get("maxResults")
        .and_then(Value::as_i64)
        .map(|v| v as usize);
    crate::commands::search_web::run_platform(platform, query, max)
}

/// video_search：Bing / DuckDuckGo 互回退的视频站内检索。
pub(crate) fn tool_video_search(_ctx: &ToolContext, args: &Value) -> Result<Value, String> {
    let query = args
        .get("query")
        .and_then(Value::as_str)
        .map(str::trim)
        .unwrap_or("");
    if query.is_empty() {
        return Err("缺少必填参数：query".into());
    }
    let source = args.get("source").and_then(Value::as_str);
    let max = args
        .get("maxResults")
        .and_then(Value::as_i64)
        .map(|v| v as usize);
    crate::commands::search_web::run_video(query, source, max)
}

/// web_fetch：抓取网页并转为 AI 阅读友好正文（字符集/挑战页/链接绝对化见 search_web）。
pub(crate) fn tool_web_fetch(_ctx: &ToolContext, args: &Value) -> Result<Value, String> {
    let url = args
        .get("url")
        .and_then(Value::as_str)
        .map(str::trim)
        .unwrap_or("");
    if url.is_empty() {
        return Err("缺少必填参数：url".into());
    }
    let max = args
        .get("maxChars")
        .and_then(Value::as_i64)
        .map(|v| v as usize);
    crate::commands::search_web::run_fetch(url, max)
}

// ---------- 单测（不联网的部分） ----------
#[cfg(test)]
mod tests {
    #[tokio::test(flavor = "current_thread")]
    async fn slow_engine_test_keeps_async_dispatcher_responsive() {
        let started = std::time::Instant::now();
        let job = super::run_engine_test_job(|| {
            std::thread::sleep(std::time::Duration::from_millis(180));
            serde_json::json!({"ok":true})
        });
        let pulse = async {
            tokio::time::sleep(std::time::Duration::from_millis(20)).await;
            started.elapsed()
        };
        let (result, elapsed) = tokio::join!(job, pulse);
        assert!(result.unwrap()["ok"].as_bool().unwrap());
        assert!(
            elapsed < std::time::Duration::from_millis(120),
            "计时器被同步测试阻塞：{elapsed:?}"
        );
    }
    use super::*;

    #[test]
    fn cr166_web_capability_snapshot_respects_master_tools_engines_and_fetch_setting() {
        let conn = rusqlite::Connection::open_in_memory().unwrap();
        conn.execute_batch("CREATE TABLE setting_default(scope TEXT,key TEXT,value TEXT); CREATE TABLE capability(kind TEXT,name TEXT,enabled INTEGER);").unwrap();
        let (search,fetch,engines) = web_capabilities_on(&conn).unwrap();
        assert!(search && fetch); assert_eq!(engines,["bing","ddg","tavily"]);
        conn.execute("INSERT INTO capability VALUES('tool','web.search',0)",[]).unwrap();
        assert!(!web_capabilities_on(&conn).unwrap().0);
        conn.execute("INSERT INTO setting_default VALUES('global','search.webFetch.enabled','0')",[]).unwrap();
        assert!(!web_capabilities_on(&conn).unwrap().1);
        conn.execute("DELETE FROM capability",[]).unwrap();
        conn.execute("INSERT INTO setting_default VALUES('global','search.web.engines','[]')",[]).unwrap();
        assert!(!web_capabilities_on(&conn).unwrap().0);
        conn.execute("INSERT INTO setting_default VALUES('global','aiTools.enabled','0')",[]).unwrap();
        let (search,fetch,_) = web_capabilities_on(&conn).unwrap(); assert!(!search && !fetch);
    }

    #[test]
    fn cr166_search_snapshot_uses_parent_grants_and_plan_excludes_extra_dirs() {
        let root = std::env::temp_dir().join(format!("cr166-search-{}", uuid::Uuid::new_v4()));
        std::fs::create_dir_all(root.join("project")).unwrap();
        std::fs::create_dir_all(root.join("extra")).unwrap();
        let conn = rusqlite::Connection::open_in_memory().unwrap();
        conn.execute_batch("CREATE TABLE project(id TEXT,rootUri TEXT); CREATE TABLE setting_default(scope TEXT,key TEXT,value TEXT);").unwrap();
        conn.execute("INSERT INTO project VALUES('project',?1)",[root.join("project").to_string_lossy().as_ref()]).unwrap();
        conn.execute("INSERT INTO setting_default VALUES('session:parent','search.extraDirs',?1)",[json!([root.join("extra").to_string_lossy()]).to_string()]).unwrap();
        let full = subagent_search_scope_snapshot(&conn,"parent","turn","project",None,"full","child",1).unwrap();
        assert_eq!(full["turnId"],"turn");
        assert_eq!(full["roots"].as_array().unwrap().len(),2);
        let plan = subagent_search_scope_snapshot(&conn,"parent","turn","project",None,"plan","child",1).unwrap();
        assert_eq!(plan["roots"].as_array().unwrap().len(),1);
        conn.execute("DELETE FROM setting_default",[]).unwrap();
        let revoked = subagent_search_scope_snapshot(&conn,"parent","turn","project",None,"full","child",1).unwrap();
        assert_ne!(full["extraDirs"],revoked["extraDirs"]);
        assert!(full.get("scopeToken").is_none());
        std::fs::remove_dir_all(root).unwrap();
    }

    #[test]
    fn binary_detection() {
        assert!(is_probably_binary(&[0, 1, 2, 3]));
        assert!(!is_probably_binary(b"hello world"));
    }

    /// CR-104：默认项目根内可解析；绝对越界与 `..` 逃逸都返回 OUT_OF_SCOPE。
    #[test]
    fn start_under_root_keeps_inside_and_rejects_escape() {
        let base = std::env::temp_dir().join(format!("dsh-search-{}", std::process::id()));
        let root = base.join("root");
        std::fs::create_dir_all(root.join("sub")).unwrap();
        std::fs::write(root.join("sub/a.txt"), "x").unwrap();
        let outside = base.join("outside");
        std::fs::create_dir_all(&outside).unwrap();

        let inside = start_under_root(&root, Some("sub")).unwrap();
        assert!(inside.ends_with("sub"), "实际：{}", inside.display());
        assert_eq!(
            start_under_root(&root, None).unwrap(),
            std::fs::canonicalize(&root).unwrap()
        );

        let abs = outside.to_string_lossy().to_string();
        assert_eq!(
            start_under_root(&root, Some(abs.as_str())).unwrap_err(),
            "OUT_OF_SCOPE"
        );
        assert_eq!(
            start_under_root(&root, Some("../outside")).unwrap_err(),
            "OUT_OF_SCOPE"
        );
        let _ = std::fs::remove_dir_all(&base);
    }

    /// CR-104：越界错误必须指向会话级授权入口，不能回退到旧的「设置·搜索」文案。
    #[test]
    fn out_of_scope_message_points_to_session_grant() {
        let msg = out_of_scope_error(Some("D:/elsewhere"));
        assert!(msg.contains("搜索范围外"));
        assert!(msg.contains("搜索授权"));
        assert!(!msg.contains("设置 · 搜索"));
    }
}
