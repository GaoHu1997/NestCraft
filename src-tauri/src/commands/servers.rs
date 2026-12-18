//! 服务器管理命令：主机 CRUD、连接、终端、SFTP 文件树、监控采样、受限命令审批。

use crate::db;
use crate::models::{new_id, now_ms, FileNode, HostMetrics, ServerHost, TermEvent};
use crate::ssh;
use rusqlite::{params, Connection, OptionalExtension};
use serde_json::Value;
use std::collections::{BTreeMap, HashMap};
use std::path::{Path, PathBuf};
use std::sync::{Mutex, OnceLock};
use tauri::Emitter;

#[path = "server_approvals.rs"]
pub(crate) mod approvals;
#[path = "server_managed.rs"]
pub(crate) mod managed;

// Insert once after existing managed module; module is nested under servers.
#[path = "server_deployment.rs"]
pub(crate) mod deployment;

const SERVER_CHANGE_EVENT: &str = "servers-changed";
static SERVER_EVENT_HOST: OnceLock<tauri::AppHandle> = OnceLock::new();

/// Only the desktop's setup registers an emitter. The stdio process has no window.
pub(crate) fn initialize_change_events(app: &tauri::AppHandle) {
    SERVER_EVENT_HOST.get_or_init(|| app.clone());
}

fn notify_servers_changed() {
    if let Some(app) = SERVER_EVENT_HOST.get() {
        if let Err(error) = app.emit(SERVER_CHANGE_EVENT, ()) {
            eprintln!("committed server change could not be broadcast: {error}");
        }
    }
}

type CpuCounterPair = (u64, u64);
type CpuSampleSnapshot = (CpuCounterPair, Vec<CpuCounterPair>);

#[derive(Default)]
struct HostMetricsRuntimeState {
    prev_cpu: Option<CpuSampleSnapshot>,
    last_delta_cpu: Option<(f64, Vec<f64>)>,
    last_notified_ms: i64,
    last_os: String,
    last_high_load: bool,
}

const METRICS_BROADCAST_THROTTLE_MS: i64 = 15_000;
static LAST_CPU_SAMPLES: OnceLock<Mutex<HashMap<String, HostMetricsRuntimeState>>> =
    OnceLock::new();

fn metrics_runtime_cache() -> &'static Mutex<HashMap<String, HostMetricsRuntimeState>> {
    LAST_CPU_SAMPLES.get_or_init(|| Mutex::new(HashMap::new()))
}

fn clear_host_metrics_state(host_id: &str) {
    if let Ok(mut map) = metrics_runtime_cache().lock() {
        map.remove(host_id);
    }
}

fn secrets_file_at(data_dir: &Path) -> PathBuf {
    data_dir.join("secrets").join("server-secrets.json")
}

fn secrets_read_at(file: &Path) -> Result<BTreeMap<String, String>, String> {
    match std::fs::read(file) {
        Ok(bytes) => serde_json::from_slice(&bytes).map_err(|_| "服务器凭据文件格式无效".into()),
        Err(error) if error.kind() == std::io::ErrorKind::NotFound => Ok(BTreeMap::new()),
        Err(error) => Err(format!("无法读取服务器凭据文件：{error}")),
    }
}

fn secrets_write_at(file: &Path, map: &BTreeMap<String, String>) -> Result<(), String> {
    let parent = file.parent().ok_or("不支持的服务器凭据路径")?;
    std::fs::create_dir_all(parent).map_err(|error| error.to_string())?;

    std::fs::write(
        file,
        serde_json::to_vec_pretty(map).map_err(|e| e.to_string())?,
    )
    .map_err(|e| e.to_string())
}

#[derive(serde::Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct HostDraft {
    pub id: Option<String>,
    pub name: String,
    pub host: String,
    pub port: i64,
    pub username: String,
    pub auth_type: String,        // password | key
    pub secret: Option<String>,   // 密码，或密钥文件口令
    pub key_path: Option<String>, // authType=key 时的私钥路径
    pub group_tag: Option<String>,
    /// 测试连接得到的系统名（可选）；UPDATE 时用 COALESCE 保留既有值。
    pub os: Option<String>,
}

fn server_list_sync() -> Result<Vec<ServerHost>, String> {
    let guard = db::conn()?;
    let conn = guard.as_ref().ok_or("db not initialized")?;
    let mut stmt = conn
        .prepare("SELECT id, name, host, port, username, authType, groupTag, os, lastSeenAt, cpuPct, memPct, diskPct FROM server_host ORDER BY createdAt")
        .map_err(|e| e.to_string())?;
    let mut out: Vec<ServerHost> = stmt
        .query_map([], |r| {
            Ok(ServerHost {
                auth_type: r.get(5)?,
                connected: false,
                group_tag: r.get(6)?,
                host: r.get(2)?,
                id: r.get(0)?,
                name: r.get(1)?,
                port: r.get(3)?,
                username: r.get(4)?,
                os: r.get(7)?,
                last_seen_at: r.get(8)?,
                cpu_pct: r.get(9)?,
                mem_pct: r.get(10)?,
                disk_pct: r.get(11)?,
            })
        })
        .map_err(|e| e.to_string())?
        .filter_map(|r| r.ok())
        .collect();
    drop(stmt);
    for h in out.iter_mut() {
        if ssh::is_connected(&h.id) {
            if let Ok(target) =
                ssh::trust::HostKeyTarget::new(&h.host, h.port as u16, &h.username)
            {
                if let Ok(trusted) = ssh::trust::required(conn, &target) {
                    h.connected = connected_host_with_trust(h, &trusted).is_some();
                }
            }
        }
    }
    Ok(out)
}

#[tauri::command]
pub async fn server_list(_app: tauri::AppHandle) -> Result<Vec<ServerHost>, String> {
    tauri::async_runtime::spawn_blocking(server_list_sync)
        .await
        .map_err(|e| format!("读取主机列表任务失败：{e}"))?
}

#[tauri::command]
pub async fn server_save(_app: tauri::AppHandle, draft: HostDraft) -> Result<String, String> {
    tauri::async_runtime::spawn_blocking(move || {
        let dir = crate::storage_layout::root().map_err(|e| e.to_string())?;
        server_save_at(&dir, draft)
    })
    .await
    .map_err(|e| format!("保存主机任务失败：{e}"))?
}

/// CR-059：数据目录参数版，供内置 AI 工具 save_server 复用（校验与密钥写入语义完全一致）。
pub(crate) fn server_save_at(data_dir: &Path, draft: HostDraft) -> Result<String, String> {
    if draft.name.trim().is_empty()
        || draft.host.trim().is_empty()
        || draft.username.trim().is_empty()
    {
        return Err("名称、主机地址、用户名不能为空".into());
    }
    if !(1..=65535).contains(&draft.port) {
        return Err("端口必须在 1–65535 范围内".into());
    }
    if !matches!(draft.auth_type.as_str(), "password" | "key" | "none") {
        return Err("认证类型必须是 password、key 或 none".into());
    }
    let secrets_path = secrets_file_at(data_dir);
    let existing_secrets = secrets_read_at(&secrets_path)?;
    let id = draft.id.clone().unwrap_or_else(|| new_id("host"));
    let supplied_secret = draft.secret.as_ref().filter(|secret| !secret.is_empty());
    let supplied_key = draft
        .key_path
        .as_ref()
        .filter(|path| !path.trim().is_empty());
    let old_auth = {
        let guard = db::conn()?;
        let conn = guard.as_ref().ok_or("db not initialized")?;
        if draft.id.is_some() {
            Some(
                conn.query_row(
                    "SELECT authType FROM server_host WHERE id=?1",
                    [&id],
                    |row| row.get::<_, String>(0),
                )
                .map_err(|_| "主机不存在或已删除".to_string())?,
            )
        } else {
            None
        }
    };
    let same_auth = old_auth.as_deref() == Some(draft.auth_type.as_str());
    if draft.auth_type == "password"
        && supplied_secret.is_none()
        && (!same_auth
            || existing_secrets
                .get(&id)
                .map(String::is_empty)
                .unwrap_or(true))
    {
        return Err("密码认证必须填写密码；编辑时留空只能保留既有密码".into());
    }
    if draft.auth_type == "key"
        && supplied_key.is_none()
        && (!same_auth
            || existing_secrets
                .get(&format!("{}:keypath", id))
                .map(String::is_empty)
                .unwrap_or(true))
    {
        return Err("密钥认证必须填写私钥路径；编辑时留空只能保留既有私钥".into());
    }
    // 将 secrets 磁盘文件写入移出 db::conn() 锁外，避免磁盘 I/O 阻塞全局数据库连接锁。
    let secrets_changed = supplied_secret.is_some() || supplied_key.is_some();
    if secrets_changed {
        let mut next_secrets = existing_secrets.clone();
        if let Some(secret) = supplied_secret {
            next_secrets.insert(id.clone(), secret.clone());
        }
        if let Some(path) = supplied_key {
            next_secrets.insert(format!("{}:keypath", id), path.clone());
        }
        secrets_write_at(&secrets_path, &next_secrets)?;
    }
    let db_result: Result<(), String> = (|| {
        let guard = db::conn()?;
        let conn = guard.as_ref().ok_or("db not initialized")?;
        let transaction = conn
            .unchecked_transaction()
            .map_err(|error| error.to_string())?;
        if draft.id.is_some() {
            let updated = transaction.execute(
                "UPDATE server_host SET name=?2, host=?3, port=?4, username=?5, authType=?6, groupTag=?7, os=COALESCE(?8, os) WHERE id=?1",
                params![id, draft.name.trim(), draft.host.trim(), draft.port, draft.username.trim(), draft.auth_type, draft.group_tag, draft.os],
            ).map_err(|error| error.to_string())?;
            if updated == 0 {
                return Err("主机不存在或已删除".into());
            }
        } else {
            // 新主机：把测试连接得到的系统名一并写入（未提供时为 NULL），避免再次保存才落库。
            transaction.execute(
                "INSERT INTO server_host (id, name, host, port, username, authType, secretRef, groupTag, os, createdAt) VALUES (?1,?2,?3,?4,?5,?6,?1,?7,?8,?9)",
                params![id, draft.name.trim(), draft.host.trim(), draft.port, draft.username.trim(), draft.auth_type, draft.group_tag, draft.os, now_ms()],
            ).map_err(|error| error.to_string())?;
        }
        transaction.commit().map_err(|error| error.to_string())
    })();
    if let Err(error) = db_result {
        if secrets_changed {
            let _ = secrets_write_at(&secrets_path, &existing_secrets);
        }
        return Err(error);
    }
    notify_servers_changed();
    Ok(id)
}

#[tauri::command]
pub async fn server_delete(id: String) -> Result<(), String> {
    tauri::async_runtime::spawn_blocking(move || {
        if ssh::is_connected(&id) {
            return Err("主机已连接，请先断开".into());
        }
        let deleted = {
            let guard = db::conn()?;
            let conn = guard.as_ref().ok_or("db not initialized")?;
            conn.execute("DELETE FROM server_host WHERE id=?1", [&id])
                .map_err(|e| e.to_string())?
        };
        clear_host_metrics_state(&id);
        if deleted != 0 {
            notify_servers_changed();
        }
        Ok(())
    })
    .await
    .map_err(|e| format!("删除主机任务失败：{e}"))?
}

#[derive(Clone)]
pub enum HostAuth {
    Password {
        password: String,
    },
    Key {
        key_path: String,
        passphrase: Option<String>,
    },
    None,
}

fn host_auth_from(
    secrets: &BTreeMap<String, String>,
    host: &ServerHost,
) -> Result<HostAuth, String> {
    if host.auth_type == "none" {
        return Ok(HostAuth::None);
    }
    if host.auth_type == "key" {
        let key_path = secrets
            .get(&format!("{}:keypath", host.id))
            .cloned()
            .unwrap_or_default();
        if key_path.is_empty() {
            return Err("未配置私钥路径".into());
        }
        let passphrase = secrets.get(&host.id).cloned().filter(|s| !s.is_empty());
        Ok(HostAuth::Key {
            key_path,
            passphrase,
        })
    } else {
        let password = secrets.get(&host.id).cloned().unwrap_or_default();
        if password.is_empty() {
            return Err("未配置服务器密码".into());
        }
        Ok(HostAuth::Password { password })
    }
}

fn host_auth(host: &ServerHost) -> Result<HostAuth, String> {
    host_auth_at_dir(&crate::storage_layout::root()?, host)
}

fn host_auth_at_dir(data_dir: &Path, host: &ServerHost) -> Result<HostAuth, String> {
    if host.auth_type == "none" {
        return Ok(HostAuth::None);
    }
    let current = secrets_read_at(&secrets_file_at(data_dir))?;
    if current.contains_key(&host.id) || current.contains_key(&format!("{}:keypath", host.id)) {
        return host_auth_from(&current, host);
    }
    let legacy = secrets_read_at(&secrets_file_at(&data_dir.join("secrets")))?;
    host_auth_from(&legacy, host)
}

fn find_host(_app: &tauri::AppHandle, host_id: &str) -> Result<ServerHost, String> {
    find_host_by_id(host_id)
}

fn find_host_by_id(host_id: &str) -> Result<ServerHost, String> {
    let guard = db::conn()?;
    let conn = guard.as_ref().ok_or("db not initialized")?;
    let mut host = conn
        .query_row(
            "SELECT id, name, host, port, username, authType, groupTag, os, lastSeenAt, cpuPct, memPct, diskPct FROM server_host WHERE id=?1",
            [host_id],
            |r| {
                Ok(ServerHost {
                    id: r.get(0)?,
                    name: r.get(1)?,
                    host: r.get(2)?,
                    port: r.get(3)?,
                    username: r.get(4)?,
                    auth_type: r.get(5)?,
                    group_tag: r.get(6)?,
                    os: r.get(7)?,
                    last_seen_at: r.get(8)?,
                    cpu_pct: r.get(9)?,
                    mem_pct: r.get(10)?,
                    disk_pct: r.get(11)?,
                    connected: false,
                })
            },
        )
        .optional()
        .map_err(|e| e.to_string())?
        .ok_or_else(|| "主机不存在".to_string())?;
    if ssh::is_connected(&host.id) {
        if let Ok(target) =
            ssh::trust::HostKeyTarget::new(&host.host, host.port as u16, &host.username)
        {
            if let Ok(trusted) = ssh::trust::required(conn, &target) {
                host.connected = connected_host_with_trust(&host, &trusted).is_some();
            }
        }
    }
    Ok(host)
}

fn connected_host(host: &ServerHost) -> Option<std::sync::Arc<ssh::SshConnection>> {
    if !ssh::is_connected(&host.id) {
        return None;
    }
    let target =
        ssh::trust::HostKeyTarget::new(&host.host, host.port as u16, &host.username).ok()?;
    let trusted = ssh::trust::required_global(&target).ok()?;
    connected_host_with_trust(host, &trusted)
}

fn connected_host_with_trust(
    host: &ServerHost,
    trusted: &ssh::trust::TrustRecord,
) -> Option<std::sync::Arc<ssh::SshConnection>> {
    let target =
        ssh::trust::HostKeyTarget::new(&host.host, host.port as u16, &host.username).ok()?;
    if target != trusted.target {
        return None;
    }
    ssh::get_connection(
        &host.id,
        &host.username,
        &target.host,
        target.port,
        &trusted.fingerprint,
        &trusted.revision,
    )
}

pub(crate) fn is_host_connected(host_id: &str) -> bool {
    ai_host(host_id)
        .ok()
        .is_some_and(|host| connected_host(&host).is_some())
}

/// Public-key probe only: the SSH handler rejects the handshake before authentication.
/// This endpoint is reached only through the application UI, never from the AI tools.
#[derive(serde::Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct HostKeyTargetInput {
    pub host_id: Option<String>,
    pub host: Option<String>,
    pub port: Option<u16>,
    pub username: Option<String>,
}

#[tauri::command]
pub async fn server_host_key_probe(
    app: tauri::AppHandle,
    input: HostKeyTargetInput,
) -> Result<ssh::trust::HostKeyChallenge, String> {
    let target = if let Some(id) = input.host_id.as_deref() {
        let host = find_host(&app, id)?;
        ssh::trust::HostKeyTarget::new(&host.host, host.port as u16, &host.username)?
    } else {
        ssh::trust::HostKeyTarget::new(
            input.host.as_deref().ok_or("请填写主机地址")?,
            input.port.ok_or("请填写主机端口")?,
            input.username.as_deref().ok_or("请填写用户名")?,
        )?
    };
    ssh::trust::probe(&target).await
}

#[tauri::command]
pub async fn server_host_key_trust(
    challenge_id: String,
    fingerprint: String,
) -> Result<ssh::trust::TrustRecord, String> {
    tauri::async_runtime::spawn_blocking(move || {
        let guard = db::conn()?;
        ssh::trust::confirm(
            guard.as_ref().ok_or("db not initialized")?,
            &challenge_id,
            &fingerprint,
            now_ms(),
        )
    })
    .await
    .map_err(|e| format!("确认主机指纹任务失败：{e}"))?
}

#[tauri::command]
pub async fn server_host_key_revoke(
    host: String,
    port: u16,
    username: String,
    expected_fingerprint: String,
) -> Result<(), String> {
    let target = ssh::trust::HostKeyTarget::new(&host, port, &username)?;
    {
        let guard = db::conn()?;
        let conn = guard.as_ref().ok_or("db not initialized")?;
        ssh::trust::revoke(conn, &target, &expected_fingerprint)?;
        let mut stmt = conn
            .prepare("SELECT id,host,port,username FROM server_host")
            .map_err(|e| e.to_string())?;
        let rows = stmt
            .query_map([], |r| {
                Ok((
                    r.get::<_, String>(0)?,
                    r.get::<_, String>(1)?,
                    r.get::<_, u16>(2)?,
                    r.get::<_, String>(3)?,
                ))
            })
            .map_err(|e| e.to_string())?
            .collect::<Result<Vec<_>, _>>()
            .map_err(|e| e.to_string())?;
        for (id, host, port, user) in rows {
            if ssh::trust::HostKeyTarget::new(&host, port, &user)
                .ok()
                .as_ref()
                == Some(&target)
            {
                approvals::invalidate_host_pending(conn, &id, "主机身份信任已撤销", now_ms())?;
                clear_host_metrics_state(&id);
            }
        }
    }
    ssh::disconnect_target(&target).await;
    Ok(())
}

pub(crate) fn trusted_target_snapshot(host_id: &str) -> Result<serde_json::Value, String> {
    let host = ai_host(host_id)?;
    let target = ssh::trust::HostKeyTarget::new(&host.host, host.port as u16, &host.username)?;
    let trust = ssh::trust::required_global(&target)?;
    Ok(
        serde_json::json!({"hostId":host.id,"host":target.host,"port":target.port,"username":target.username,"authType":host.auth_type,"fingerprint":trust.fingerprint,"trustRevision":trust.revision}),
    )
}

#[tauri::command]
pub async fn server_connect(app: tauri::AppHandle, host_id: String) -> Result<(), String> {
    let host = find_host(&app, &host_id)?;
    let target = ssh::trust::HostKeyTarget::new(&host.host, host.port as u16, &host.username)?;
    // Enforce the trust gate before resolving any authentication material.
    let trusted = ssh::trust::required_global(&target)?;
    if connected_host(&host).is_some() {
        return Ok(());
    }
    let auth = host_auth(&host)?;
    ssh::connect(
        &host_id,
        &target.host,
        target.port,
        &target.username,
        &auth,
        &trusted.fingerprint,
        &trusted.revision,
    )
    .await?;
    if connected_host(&host).is_none() {
        ssh::disconnect(&host_id).await;
        return Err("SSH 信任在连接期间已变化，请重新确认后再试".into());
    }
    Ok(())
}

/// 测试连接的表单草稿：可不保存直接验证；`id` 仅用于读取已保存凭据。
#[derive(serde::Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct TestDraft {
    pub id: Option<String>,
    pub host: String,
    pub port: i64,
    pub username: String,
    pub auth_type: String,
    pub secret: Option<String>,
    pub key_path: Option<String>,
}

#[derive(serde::Serialize)]
#[serde(rename_all = "camelCase")]
pub struct TestResult {
    pub os: String,
    pub latency_ms: i64,
}

/// 一次性连接测试：绝不改变主机连接状态、不写数据库、不写受管密钥、不进入连接管理器。
#[tauri::command]
pub async fn server_test_connection(
    app: tauri::AppHandle,
    draft: TestDraft,
) -> Result<TestResult, String> {
    let host = draft.host.trim().to_string();
    let username = draft.username.trim().to_string();
    if host.is_empty() {
        return Err("主机地址不能为空".into());
    }
    if username.is_empty() {
        return Err("用户名不能为空".into());
    }
    if !(1..=65535).contains(&draft.port) {
        return Err("端口必须在 1–65535 范围内".into());
    }
    if !matches!(draft.auth_type.as_str(), "password" | "key" | "none") {
        return Err("认证类型必须是 password、key 或 none".into());
    }

    let supplied_secret = draft.secret.as_deref().filter(|secret| !secret.is_empty());
    let supplied_key = draft
        .key_path
        .as_deref()
        .filter(|path| !path.trim().is_empty());
    let saved_for_auth = if draft.auth_type != "none"
        && !((draft.auth_type == "key" && supplied_key.is_some())
            || (draft.auth_type == "password" && supplied_secret.is_some()))
    {
        if let Some(id) = draft.id.as_deref().filter(|id| !id.is_empty()) {
            let saved = find_host(&app, id)?;
            // 防误发：目标改了却留空凭据时，不能把已保存凭据发往新地址/新用户。
            if saved.host.trim() != host
                || saved.port != draft.port
                || saved.username.trim() != username
            {
                return Err(if draft.auth_type == "key" {
                    "地址或用户名已修改，请重新填写私钥路径"
                } else {
                    "地址或用户名已修改，请重新填写密码"
                }
                .into());
            }
            Some(saved)
        } else if draft.auth_type == "key" {
            return Err("请填写私钥路径".into());
        } else {
            return Err("请填写密码".into());
        }
    } else {
        None
    };

    // 在解析本地凭据文件与发起 SSH 连接前先校验主机信任门禁：未信任立即返回 SSH_HOST_UNTRUSTED。
    let target = ssh::trust::HostKeyTarget::new(&host, draft.port as u16, &username)?;
    let trusted = ssh::trust::required_global(&target)?;

    let auth = if draft.auth_type == "none" {
        HostAuth::None
    } else if draft.auth_type == "key" && supplied_key.is_some() {
        // 本次提交了私钥路径：口令沿用提交的 secret（可为空）。
        HostAuth::Key {
            key_path: supplied_key.unwrap_or_default().trim().to_string(),
            passphrase: supplied_secret.map(str::to_string),
        }
    } else if draft.auth_type == "password" && supplied_secret.is_some() {
        HostAuth::Password {
            password: supplied_secret.unwrap_or_default().to_string(),
        }
    } else if let Some(saved) = saved_for_auth.as_ref() {
        host_auth(saved)?
    } else {
        return Err("未提供有效认证凭据".into());
    };

    let (os, latency_ms) = ssh::test_connect(
        &target.host,
        target.port,
        &target.username,
        &auth,
        &trusted.fingerprint,
        &trusted.revision,
    )
    .await?;
    let current = ssh::trust::required_global(&target)?;
    if current.revision != trusted.revision {
        return Err("SSH 信任在测试期间已变化，结果已失效".into());
    }
    Ok(TestResult { os, latency_ms })
}

#[tauri::command]
pub async fn server_disconnect(app: tauri::AppHandle, host_id: String) -> Result<(), String> {
    find_host(&app, &host_id)?;
    {
        let guard = db::conn()?;
        approvals::invalidate_host_pending(
            guard.as_ref().ok_or("db not initialized")?,
            &host_id,
            "用户已断开主机连接",
            now_ms(),
        )?;
    }
    clear_host_metrics_state(&host_id);
    ssh::disconnect(&host_id).await;
    Ok(())
}

#[tauri::command]
pub async fn server_term_open(
    app: tauri::AppHandle,
    host_id: String,
    cols: u32,
    rows: u32,
    channel: tauri::ipc::Channel<serde_json::Value>,
) -> Result<String, String> {
    let host = find_host(&app, &host_id)?;
    let conn = connected_host(&host).ok_or("主机未连接")?;
    let term_id = ssh::open_terminal(
        &conn,
        &host_id,
        cols.max(2),
        rows.max(2),
        move |data| {
            let _ = channel.send(serde_json::json!({ "type": "data", "data": data }));
        },
        move |_tid| {
            // 退出事件由 closed 状态轮询观察；此处不再推送
        },
    )
    .await?;
    Ok(term_id)
}

#[tauri::command]
pub async fn server_term_input(
    _app: tauri::AppHandle,
    host_id: String,
    term_id: String,
    data: String,
) -> Result<(), String> {
    ssh::term_write(&host_id, &term_id, &data).await
}

#[tauri::command]
pub async fn server_term_resize(
    _app: tauri::AppHandle,
    host_id: String,
    term_id: String,
    cols: u32,
    rows: u32,
) -> Result<(), String> {
    ssh::term_resize(&host_id, &term_id, cols.max(2), rows.max(2)).await
}

#[tauri::command]
pub async fn server_term_close(term_id: String) -> Result<(), String> {
    ssh::close_terminal(&term_id);
    Ok(())
}

#[tauri::command]
pub async fn server_tree(
    app: tauri::AppHandle,
    host_id: String,
    path: String,
) -> Result<Vec<FileNode>, String> {
    let host = find_host(&app, &host_id)?;
    let conn = connected_host(&host).ok_or("主机未连接")?;
    let entries = ssh::sftp_list(&conn, &path).await?;
    Ok(entries
        .into_iter()
        .map(|(name, is_dir, size)| FileNode {
            is_dir,
            name: name.clone(),
            path: ssh::join_remote_path(&path, &name),
            size: Some(size),
        })
        .collect())
}

#[tauri::command]
pub async fn server_read_file(
    app: tauri::AppHandle,
    host_id: String,
    path: String,
) -> Result<String, String> {
    let host = find_host(&app, &host_id)?;
    let conn = connected_host(&host).ok_or("主机未连接")?;
    ssh::sftp_read(&conn, &path).await
}

// ---------- 受限命令执行与审批 ----------

const RISK_PATTERNS: [&str; 14] = [
    "rm -rf",
    "rm -fr",
    "mkfs",
    "dd if=",
    "> /dev/sd",
    ":(){",
    "shutdown",
    "reboot",
    "halt",
    "chmod -r 777 /",
    "drop database",
    "truncate table",
    "nohup",
    "curl | sh",
];

fn classify_risk(command: &str) -> &'static str {
    let lower = command.to_lowercase();
    if RISK_PATTERNS.iter().any(|p| lower.contains(p)) {
        "high"
    } else {
        "normal"
    }
}

/// CR-059 / BUG-CR059-01：内置 AI 工具（stdio 进程）与主应用共用同一套风险分类。
pub(crate) fn classify_command_risk(command: &str) -> &'static str {
    classify_risk(command)
}

// ---------- CR-059 / BUG-CR059-01 二期：跨进程待审批命令 ----------

/// 审批有效期（与进程内 PENDING 一致：10 分钟）。
pub(crate) const APPROVAL_TTL_MS: i64 = 10 * 60 * 1000;

/// 由 stdio 工具进程调用：把高风险命令登记为待审批（不执行）。
/// 返回 requestId，主应用轮询 `tool_approval` 后弹出审批卡片。
pub(crate) fn submit_tool_approval(host_id: &str, command: &str) -> Result<String, String> {
    approvals::create_global(host_id, command, "builtin-tool")
}

pub(crate) fn submit_tool_approval_scoped(
    host_id: &str,
    command: &str,
    project_id: Option<&str>,
    session_id: &str,
) -> Result<String, String> {
    approvals::create_scoped_global(host_id, command, project_id, session_id)
}

/// 平台工具调用的完整身份由宿主提供，和冻结提案一起持久化。
pub(crate) fn submit_chat_tool_approval(
    host_id: &str,
    command: &str,
    project_id: Option<&str>,
    session_id: &str,
    turn_id: &str,
    tool_id: &str,
) -> Result<String, String> {
    let guard = db::conn()?;
    let conn = guard.as_ref().ok_or("db not initialized")?;
    approvals::create_chat_scoped(
        conn,
        host_id,
        command,
        project_id,
        session_id,
        turn_id,
        tool_id,
        now_ms(),
    )
}

/// 由 stdio 工具进程调用：读取某个审批请求的当前结论。
/// 返回 pending / approved / rejected / expired；不存在返回 missing。
pub(crate) fn tool_approval_status(request_id: &str) -> Result<String, String> {
    let guard = db::conn()?;
    let conn = guard.as_ref().ok_or("db not initialized")?;
    approvals::read_status(conn, request_id)
}

/// 读取已批准请求的执行结果（note 存 JSON 字符串；无结果返回 None）。
pub(crate) fn tool_approval_note(request_id: &str) -> Result<Option<String>, String> {
    let guard = db::conn()?;
    let conn = guard.as_ref().ok_or("db not initialized")?;
    approvals::read_note(conn, request_id)
}

#[derive(serde::Serialize)]
#[serde(rename_all = "camelCase")]
pub struct PendingApproval {
    pub id: String,
    pub host_id: String,
    pub host_name: Option<String>,
    pub host: Option<String>,
    pub port: Option<u16>,
    pub username: Option<String>,
    pub fingerprint: Option<String>,
    pub operation: Option<Value>,
    pub status: String,
    pub approval_route: String,
    pub deployment: Option<Value>,
    pub command: String,
    pub risk: String,
    pub created_at: i64,
}

/// 主应用轮询：列出仍在有效期内的待审批命令（顺带把过期项标记掉）。
fn server_pending_approvals_sync() -> Result<Vec<PendingApproval>, String> {
    let guard = db::conn()?;
    let conn = guard.as_ref().ok_or("db not initialized")?;
    let rows = approvals::pending(conn)?;
    rows.into_iter()
        .map(|row| {
            Ok(PendingApproval {
                id: row
                    .get("id")
                    .and_then(Value::as_str)
                    .unwrap_or_default()
                    .to_string(),
                host_id: row
                    .get("hostId")
                    .and_then(Value::as_str)
                    .unwrap_or_default()
                    .to_string(),
                host_name: row
                    .get("target")
                    .and_then(|v| v.get("name"))
                    .and_then(Value::as_str)
                    .map(str::to_string),
                host: row
                    .get("target")
                    .and_then(|v| v.get("host"))
                    .and_then(Value::as_str)
                    .map(str::to_string),
                port: row
                    .get("target")
                    .and_then(|v| v.get("port"))
                    .and_then(Value::as_u64)
                    .and_then(|p| u16::try_from(p).ok()),
                username: row
                    .get("target")
                    .and_then(|v| v.get("username"))
                    .and_then(Value::as_str)
                    .map(str::to_string),
                fingerprint: row
                    .get("target")
                    .and_then(|v| v.get("fingerprint"))
                    .and_then(Value::as_str)
                    .map(str::to_string),
                operation: row.get("operation").filter(|v| !v.is_null()).cloned(),
                status: row["status"].as_str().unwrap_or("pending").to_string(),
                approval_route: row["approvalRoute"]
                    .as_str()
                    .unwrap_or("operations")
                    .to_string(),
                deployment: row.get("deployment").cloned(),
                command: row
                    .get("command")
                    .and_then(Value::as_str)
                    .unwrap_or_default()
                    .to_string(),
                risk: row
                    .get("risk")
                    .and_then(Value::as_str)
                    .unwrap_or("high")
                    .to_string(),
                created_at: row
                    .get("createdAt")
                    .and_then(Value::as_i64)
                    .unwrap_or_default(),
            })
        })
        .collect()
}

#[tauri::command]
pub async fn server_pending_approvals() -> Result<Vec<PendingApproval>, String> {
    tauri::async_runtime::spawn_blocking(server_pending_approvals_sync)
        .await
        .map_err(|e| format!("读取待审批队列任务失败：{e}"))?
}

/// 主应用：用户批准或拒绝某条待审批命令。
/// 批准时执行命令并把输出同时写回 note 供工具进程读取（工具进程不自己执行，避免二次执行）。
#[tauri::command]
pub async fn server_decide_approval(
    app: tauri::AppHandle,
    request_id: String,
    decision: String,
    session_id: Option<String>,
    turn_id: Option<String>,
    tool_id: Option<String>,
) -> Result<serde_json::Value, String> {
    if decision != "approve" && decision != "reject" {
        return Err("decision 必须是 approve 或 reject".into());
    }
    let source = match (
        session_id.as_deref(),
        turn_id.as_deref(),
        tool_id.as_deref(),
    ) {
        (None, None, None) => None,
        (Some(session), Some(turn), Some(tool)) => Some((session, turn, tool)),
        _ => return Err("会话审批需要完整的会话、轮次和工具调用身份".into()),
    };
    let epoch = new_id("exec");
    let frozen = {
        let guard = db::conn()?;
        let conn = guard.as_ref().ok_or("db not initialized")?;
        approvals::migrate(conn)?;
        if let Some((session, _, _)) = source {
            super::chat::require_user_session(conn, session)?;
        }
        if decision == "reject" {
            approvals::waiter::with_decision_source(conn, &request_id, source, || {
                if !approvals::reject(conn, &request_id, now_ms())? {
                    return Err("审批请求已过期或已被处理，不能重复决定".into());
                }
                Ok(())
            })?;
            return Ok(
                serde_json::json!({"status":"rejected","decision":"rejected","executed":false}),
            );
        }
        approvals::waiter::with_decision_source(conn, &request_id, source, || {
            approvals::claim_and_freeze(conn, &request_id, now_ms(), &epoch)
        })?
    };
    let preflight = async {
        if approvals::current_target_hash(&frozen.host_id)? != frozen.target_hash {
            return Err("主机、信任或凭据已变化，命令未执行；请重新申请".to_string());
        }
        // Recheck persisted deployment mode/claim before authentication I/O too.
        if approvals::is_software_deployment(&frozen) {
            approvals::recheck_claim(&request_id, &epoch, &frozen.target_hash)?;
        }
        tokio::time::timeout(
            std::time::Duration::from_secs(10),
            server_connect(app.clone(), frozen.host_id.clone()),
        )
        .await
        .map_err(|_| "受管SSH连接超时，命令未执行".to_string())??;
        if approvals::current_target_hash(&frozen.host_id)? != frozen.target_hash {
            return Err("连接后目标变化，命令未执行；请重新申请".to_string());
        }
        approvals::recheck_claim(&request_id, &epoch, &frozen.target_hash)?;
        let target = &frozen.target;
        let port = target["port"]
            .as_u64()
            .and_then(|p| u16::try_from(p).ok())
            .ok_or("冻结端口无效")?;
        // Pin the exact connection, never look up a newly edited hostId after checking it.
        ssh::get_connection(
            &frozen.host_id,
            target["username"].as_str().ok_or("冻结用户名无效")?,
            target["host"].as_str().ok_or("冻结主机无效")?,
            port,
            target["fingerprint"].as_str().ok_or("冻结指纹无效")?,
            target["trustRevision"].as_str().ok_or("冻结信任修订无效")?,
        )
        .ok_or_else(|| "冻结主机的可信连接不可用，命令未执行".to_string())
    }
    .await;
    let connection = match preflight {
        Ok(connection) => connection,
        Err(error) => {
            let guard = db::conn()?;
            let conn = guard.as_ref().ok_or("db not initialized")?;
            if approvals::finish(
                conn,
                &request_id,
                &epoch,
                serde_json::json!({"message":error}),
                "failed",
                now_ms(),
            )
            .is_err()
            {
                return approvals::status_view(conn, &request_id);
            }
            return Ok(
                serde_json::json!({"status":"failed","decision":"approved","executed":false,"result":{"message":error}}),
            );
        }
    };
    if approvals::is_software_deployment(&frozen) {
        let ticket = {
            let guard = db::conn()?;
            let conn = guard.as_ref().ok_or("db not initialized")?;
            match approvals::issue_deployment_ticket(
                conn,
                &request_id,
                &epoch,
                frozen,
                connection.clone(),
                now_ms(),
            ) {
                Ok(ticket) => ticket,
                Err(_) => {
                    let _ = approvals::finish(
                        conn,
                        &request_id,
                        &epoch,
                        serde_json::json!({"message":"派发前校验失败，未执行安装"}),
                        "failed",
                        now_ms(),
                    );
                    return approvals::status_view(conn, &request_id);
                }
            }
        };
        let remaining = ticket
            .binding()
            .dispatch_deadline_ms()
            .saturating_sub(now_ms())
            .max(0) as u64;
        // This job hands off a bounded dispatch, never waits for install/health.
        // FEAT016 must use check_current_for_io before each transport write and
        // bounded transport timeouts. Cancelling spawn_blocking does not stop I/O.
        let work = tokio::task::spawn_blocking(move || {
            crate::commands::servers::deployment::dispatch_frozen_deployment(ticket, connection)
        });
        let receipt = tokio::time::timeout(std::time::Duration::from_millis(remaining), work).await;
        let guard = db::conn()?;
        let conn = guard.as_ref().ok_or("db not initialized")?;
        let settled = match receipt {
            Ok(Ok(Ok(receipt))) => serde_json::to_value(receipt).ok().is_some_and(|v| {
                approvals::settle_deployment(conn, &request_id, &epoch, &v, now_ms()).is_ok()
            }),
            _ => false,
        };
        if !settled {
            approvals::deployment_unknown(conn, &request_id, &epoch, now_ms())?;
        }
        return approvals::status_view(conn, &request_id);
    }
    if let Err(error) = approvals::mark_dispatch(&request_id, &epoch, &frozen.target_hash) {
        let guard = db::conn()?;
        let conn = guard.as_ref().ok_or("db not initialized")?;
        return approvals::waiter::settle_dispatch_failure(
            conn,
            &request_id,
            &epoch,
            &error,
            now_ms(),
        );
    }
    let outcome: Result<Value, String> = if frozen.operation.is_some() {
        let operation_request = request_id.clone();
        let operation_host = frozen.host_id.clone();
        let marker = frozen.command.clone();
        // Managed markers are an internal protocol and must never reach a shell.
        tokio::task::spawn_blocking(move || {
            managed::execute_approved(&operation_request, &operation_host, &marker, connection)
        })
        .await
        .map_err(|_| "受管执行宿主中断，结果未知".to_string())
        .and_then(|v| v)
    } else {
        tokio::time::timeout(
            std::time::Duration::from_secs(40),
            ssh::exec_command(&connection, &frozen.command, 30),
        )
        .await
        .map_err(|_| "SSH执行达到硬时限，远程结果未知".to_string())
        .and_then(|v| v)
        .map(|(output, code)| serde_json::json!({"exitCode":code,"output":output}))
    };
    let (state, result) = match outcome {
        Ok(value) if value["status"] == "unknown" => ("unknown", value),
        Ok(value) if value["exitCode"] == 0 => ("succeeded", value),
        Ok(value) if value["exitCode"].is_i64() => ("failed", value),
        Ok(value) => ("unknown", value),
        Err(error) => (
            "unknown",
            serde_json::json!({"message":error,"note":"操作可能已启动；先核查实际状态，旧申请不可重试"}),
        ),
    };
    {
        let guard = db::conn()?;
        let conn = guard.as_ref().ok_or("db not initialized")?;
        if approvals::finish(conn, &request_id, &epoch, result.clone(), state, now_ms()).is_err() {
            return approvals::status_view(conn, &request_id);
        }
    }
    Ok(
        serde_json::json!({"status":state,"decision":"approved","executed":if state == "unknown" { Value::Null } else { Value::Bool(true) },"result":result}),
    )
}

static AI_SSH_RUNTIME: OnceLock<Result<tokio::runtime::Runtime, String>> = OnceLock::new();

fn ai_ssh_runtime() -> Result<&'static tokio::runtime::Runtime, String> {
    AI_SSH_RUNTIME
        .get_or_init(|| {
            tokio::runtime::Builder::new_multi_thread()
                .worker_threads(1)
                .enable_all()
                .build()
                .map_err(|error| format!("无法创建执行运行时：{error}"))
        })
        .as_ref()
        .map_err(Clone::clone)
}

fn ai_host_from(conn: &Connection, host_id: &str) -> Result<ServerHost, String> {
    conn.query_row(
        "SELECT name, host, port, username, authType FROM server_host WHERE id=?1",
        [host_id],
        |row| {
            Ok(ServerHost {
                id: host_id.to_string(),
                name: row.get(0)?,
                host: row.get(1)?,
                port: row.get(2)?,
                username: row.get(3)?,
                auth_type: row.get(4)?,
                group_tag: None,
                connected: false,
                os: None,
                last_seen_at: None,
                cpu_pct: None,
                mem_pct: None,
                disk_pct: None,
            })
        },
    )
    .optional()
    .map_err(|error| error.to_string())?
    .ok_or_else(|| format!("主机不存在：{host_id}"))
}

fn ai_host(host_id: &str) -> Result<ServerHost, String> {
    let guard = db::conn()?;
    ai_host_from(guard.as_ref().ok_or("db not initialized")?, host_id)
}

fn exec_ai_host_blocking(host: &ServerHost, command: &str) -> Result<(String, i32), String> {
    let connection = connected_host(host).ok_or("主机未连接：请先在服务器工作台建立连接后再试")?;
    ai_ssh_runtime()?.block_on(ssh::exec_command(&connection, command, 30))
}

pub(crate) fn exec_ai_command_blocking(
    host_id: &str,
    command: &str,
) -> Result<(String, i32), String> {
    exec_ai_host_blocking(&ai_host(host_id)?, command)
}

fn connect_ai_host_blocking(
    host: &ServerHost,
    data_dir: &Path,
) -> Result<serde_json::Value, String> {
    let target = ssh::trust::HostKeyTarget::new(&host.host, host.port as u16, &host.username)?;
    let trusted = ssh::trust::required_global(&target)?;
    let result = connect_ai_host_with_trust(host, data_dir, &trusted)?;
    if connected_host(host).is_none() {
        ai_ssh_runtime()?.block_on(ssh::disconnect(&host.id));
        return Err("SSH 信任在连接期间已变化".into());
    }
    Ok(result)
}

fn connect_ai_host_with_trust(
    host: &ServerHost,
    data_dir: &Path,
    trusted: &ssh::trust::TrustRecord,
) -> Result<serde_json::Value, String> {
    let target = ssh::trust::HostKeyTarget::new(&host.host, host.port as u16, &host.username)?;
    if target != trusted.target {
        return Err("SSH 可信目标与连接目标不匹配".into());
    }
    if connected_host_with_trust(host, trusted).is_some() {
        return Ok(
            serde_json::json!({ "hostId": host.id, "name": host.name, "connected": true, "alreadyConnected": true }),
        );
    }
    let auth = host_auth_at_dir(data_dir, host)?;
    ai_ssh_runtime()?.block_on(async {
        tokio::time::timeout(
            std::time::Duration::from_secs(10),
            ssh::connect(
                &host.id,
                &target.host,
                target.port,
                &target.username,
                &auth,
                &trusted.fingerprint,
                &trusted.revision,
            ),
        )
        .await
        .map_err(|_| "连接超时（10s）".to_string())?
    })?;
    connected_host_with_trust(host, trusted).ok_or("SSH 连接在认证后已关闭")?;
    Ok(
        serde_json::json!({ "hostId": host.id, "name": host.name, "host": host.host, "connected": true }),
    )
}

pub(crate) fn connect_ai_command_blocking(
    data_dir: &Path,
    host_id: &str,
) -> Result<serde_json::Value, String> {
    connect_ai_host_blocking(&ai_host(host_id)?, data_dir)
}

fn disconnect_ai_host_blocking(host: &ServerHost) -> Result<serde_json::Value, String> {
    {
        let guard = db::conn()?;
        approvals::invalidate_host_pending(
            guard.as_ref().ok_or("db not initialized")?,
            &host.id,
            "用户已断开主机连接",
            now_ms(),
        )?;
    }
    clear_host_metrics_state(&host.id);
    disconnect_host_blocking(host)
}

fn disconnect_host_blocking(host: &ServerHost) -> Result<serde_json::Value, String> {
    ai_ssh_runtime()?.block_on(ssh::disconnect(&host.id));
    Ok(serde_json::json!({ "hostId": host.id, "name": host.name, "connected": false }))
}

pub(crate) fn disconnect_ai_command_blocking(host_id: &str) -> Result<serde_json::Value, String> {
    disconnect_ai_host_blocking(&ai_host(host_id)?)
}

/// 执行命令；高风险返回 needsApproval，用户确认后用 server_exec_approved。
#[tauri::command]
pub async fn server_exec(
    app: tauri::AppHandle,
    host_id: String,
    command: String,
) -> Result<serde_json::Value, String> {
    let risk = classify_risk(&command);
    if risk == "high" {
        let request_id = approvals::create_global(&host_id, &command, "gui-command")?;
        return Ok(
            serde_json::json!({ "needsApproval": true, "requestId": request_id, "risk": risk }),
        );
    }
    let result = exec_inner(&app, &host_id, &command).await?;
    Ok(serde_json::json!({ "needsApproval": false, "exitCode": result.1, "output": result.0 }))
}

async fn exec_inner(
    app: &tauri::AppHandle,
    host_id: &str,
    command: &str,
) -> Result<(String, i32), String> {
    let host = find_host(app, host_id)?;
    let conn = connected_host(&host).ok_or("主机未连接")?;
    ssh::exec_command(&conn, command, 30).await
}

#[tauri::command]
pub async fn server_exec_approved(
    app: tauri::AppHandle,
    request_id: String,
) -> Result<serde_json::Value, String> {
    let outcome =
        server_decide_approval(app, request_id, "approve".into(), None, None, None).await?;
    if matches!(
        outcome["status"].as_str(),
        Some("succeeded") | Some("failed")
    ) && outcome["result"]["exitCode"].is_i64()
    {
        return Ok(
            serde_json::json!({"needsApproval":false,"exitCode":outcome["result"]["exitCode"],"output":outcome["result"]["output"]}),
        );
    }
    Err(format!(
        "审批已决定，但操作{}；请先核查远程状态，原申请不能重跑。{}",
        outcome["status"].as_str().unwrap_or("结果未知"),
        outcome["result"]
    ))
}

#[tauri::command]
pub async fn server_exec_reject(request_id: String) -> Result<(), String> {
    tauri::async_runtime::spawn_blocking(move || {
        let guard = db::conn()?;
        let conn = guard.as_ref().ok_or("db not initialized")?;
        approvals::migrate(conn)?;
        approvals::waiter::require_decision_source(conn, &request_id, None)?;
        if approvals::cancel(conn, &request_id, "用户取消申请", now_ms())? {
            Ok(())
        } else {
            Err("审批请求不存在、正在执行或已处理".into())
        }
    })
    .await
    .map_err(|e| format!("取消审批请求任务失败：{e}"))?
}

// ---------- 监控采样（/proc 读取，轮询模式） ----------

fn extract_cpu_section(text: &str, target_header: &str) -> Option<CpuSampleSnapshot> {
    let mut in_section = false;
    let mut total_pair: Option<CpuCounterPair> = None;
    let mut cores: Vec<CpuCounterPair> = Vec::new();
    for raw in text.lines() {
        let line = raw.trim_end();
        if let Some(name) = line.strip_prefix("@@") {
            in_section = name == target_header;
            continue;
        }
        if !in_section {
            continue;
        }
        let t = line.trim();
        let mut tokens = t.split_whitespace();
        let Some(head) = tokens.next() else {
            continue;
        };
        let is_total = head == "cpu";
        let is_core = head
            .strip_prefix("cpu")
            .is_some_and(|s| !s.is_empty() && s.bytes().all(|b| b.is_ascii_digit()));
        if is_total || is_core {
            let vals: Vec<u64> = tokens.filter_map(|v| v.parse().ok()).collect();
            if vals.len() < 4 {
                continue;
            }
            let total: u64 = vals.iter().sum();
            let idle = vals[3] + vals.get(4).copied().unwrap_or(0);
            if is_total {
                total_pair = Some((total, idle));
            } else {
                cores.push((total, idle));
            }
        }
    }
    let total_pair = total_pair.or_else(|| {
        if cores.is_empty() {
            None
        } else {
            let sum_total = cores.iter().map(|c| c.0).sum();
            let sum_idle = cores.iter().map(|c| c.1).sum();
            Some((sum_total, sum_idle))
        }
    })?;
    Some((total_pair, cores))
}

fn counter_delta_pct(prev: CpuCounterPair, curr: CpuCounterPair) -> Option<f64> {
    if curr.0 <= prev.0 || curr.1 < prev.1 {
        return None;
    }
    let d_total = curr.0 - prev.0;
    let d_idle = (curr.1 - prev.1).min(d_total);
    let d_busy = d_total - d_idle;
    Some(((d_busy as f64 / d_total as f64) * 10000.0).round() / 100.0)
}

fn compute_cpu_delta(
    prev: &CpuSampleSnapshot,
    curr: &CpuSampleSnapshot,
) -> Option<(f64, Vec<f64>)> {
    let total_avg = counter_delta_pct(prev.0, curr.0)?;
    let mut core_usages = Vec::new();
    if !curr.1.is_empty() && prev.1.len() == curr.1.len() {
        core_usages.reserve(curr.1.len());
        for (&p, &c) in prev.1.iter().zip(curr.1.iter()) {
            if c.0 < p.0 || c.1 < p.1 {
                return None;
            }
            let pct = if c.0 == p.0 {
                0.0
            } else {
                counter_delta_pct(p, c)?
            };
            core_usages.push(pct);
        }
    }
    Some((total_avg, core_usages))
}

#[tauri::command]
pub async fn server_metrics(app: tauri::AppHandle, host_id: String) -> Result<HostMetrics, String> {
    let host = find_host(&app, &host_id)?;
    let conn = connected_host(&host).ok_or("主机未连接")?;
    let has_prev_sample = metrics_runtime_cache()
        .lock()
        .ok()
        .is_some_and(|map| map.get(&host_id).is_some_and(|s| s.prev_cpu.is_some()));
    // 用显式分隔标记采集，避免任一文件过长导致后续内容被截断
    let cmd = if has_prev_sample {
        "echo '@@STAT'; grep '^cpu' /proc/stat; echo '@@MEM'; grep -E '^(MemTotal|MemAvailable):' /proc/meminfo; echo '@@LOAD'; cat /proc/loadavg; echo '@@UP'; cut -d' ' -f1 /proc/uptime; echo '@@HOST'; cat /proc/sys/kernel/hostname; echo '@@OS'; (cat /etc/os-release 2>/dev/null | grep -E '^PRETTY_NAME=' || uname -s); echo '@@DISK'; df -kP / 2>/dev/null | tail -n 1"
    } else {
        "echo '@@STAT0'; grep '^cpu' /proc/stat; sleep 0.15 2>/dev/null || true; echo '@@STAT'; grep '^cpu' /proc/stat; echo '@@MEM'; grep -E '^(MemTotal|MemAvailable):' /proc/meminfo; echo '@@LOAD'; cat /proc/loadavg; echo '@@UP'; cut -d' ' -f1 /proc/uptime; echo '@@HOST'; cat /proc/sys/kernel/hostname; echo '@@OS'; (cat /etc/os-release 2>/dev/null | grep -E '^PRETTY_NAME=' || uname -s); echo '@@DISK'; df -kP / 2>/dev/null | tail -n 1"
    };
    let (out, _) = ssh::exec_command(&conn, cmd, 10).await?;
    let mut metrics = parse_metrics(&out)?;
    let boot_sample = extract_cpu_section(&out, "STAT0");
    let curr_sample = extract_cpu_section(&out, "STAT");

    // CR-072：采样成功后写回列表缓存（本地记录），供 server_list 直接展示；不改连接/审批语义。
    let now = now_ms();
    let mut should_notify = false;
    if let Ok(mut map) = metrics_runtime_cache().lock() {
        let state = map.entry(host_id.clone()).or_default();
        if let Some(curr) = curr_sample {
            let baseline = state.prev_cpu.as_ref().or(boot_sample.as_ref());
            if let Some(prev) = baseline {
                if curr.0.0 > prev.0.0 && curr.0.1 >= prev.0.1 {
                    if let Some((avg, cores)) = compute_cpu_delta(prev, &curr) {
                        metrics.cpu_avg = avg;
                        if !cores.is_empty() {
                            metrics.cpu_cores = cores.clone();
                        }
                        state.last_delta_cpu = Some((metrics.cpu_avg, metrics.cpu_cores.clone()));
                    }
                    state.prev_cpu = Some(curr);
                } else if curr.0.0 == prev.0.0 {
                    if let Some((avg, ref cores)) = state.last_delta_cpu {
                        metrics.cpu_avg = avg;
                        if !cores.is_empty() {
                            metrics.cpu_cores = cores.clone();
                        }
                    }
                    if state.prev_cpu.is_none() {
                        state.prev_cpu = Some(curr);
                    }
                } else {
                    // 计数器回退（如远端重启）：以当前样本重置基准
                    state.prev_cpu = Some(curr);
                    state.last_delta_cpu = None;
                }
            } else {
                state.prev_cpu = Some(curr);
            }
        }
    }

    let mem_pct = if metrics.mem_total_mb > 0 {
        Some(metrics.mem_used_mb as f64 / metrics.mem_total_mb as f64 * 100.0)
    } else {
        None
    };
    let disk_pct = if metrics.disk_total_mb > 0 {
        Some(metrics.disk_used_mb as f64 / metrics.disk_total_mb as f64 * 100.0)
    } else {
        None
    };
    let high_load = metrics.cpu_avg.round() >= 85.0
        || mem_pct.is_some_and(|v| v.round() >= 85.0)
        || disk_pct.is_some_and(|v| v.round() >= 85.0);
    if let Ok(mut map) = metrics_runtime_cache().lock() {
        let state = map.entry(host_id.clone()).or_default();
        if state.last_notified_ms == 0
            || state.last_os != metrics.os
            || state.last_high_load != high_load
            || now.saturating_sub(state.last_notified_ms) >= METRICS_BROADCAST_THROTTLE_MS
        {
            state.last_notified_ms = now;
            state.last_os = metrics.os.clone();
            state.last_high_load = high_load;
            should_notify = true;
        }
    }
    let os_for_db = metrics.os.clone();
    let cpu_for_db = metrics.cpu_avg;
    let host_id_for_db = host_id.clone();
    let _ = tauri::async_runtime::spawn_blocking(move || {
        if let Ok(guard) = db::conn() {
            if let Some(c) = guard.as_ref() {
                let _ = c.execute(
                    "UPDATE server_host SET os=?2, lastSeenAt=?3, cpuPct=?4, memPct=?5, diskPct=?6 WHERE id=?1",
                    rusqlite::params![host_id_for_db, os_for_db, now, cpu_for_db, mem_pct, disk_pct],
                );
            }
        }
        if should_notify {
            notify_servers_changed();
        }
    })
    .await;
    Ok(metrics)
}

fn parse_metrics(text: &str) -> Result<HostMetrics, String> {
    // 基于 @@SECTION 标记解析，各节独立，互不受长度影响
    let mut cpu_cores: Vec<f64> = Vec::new();
    let mut cpu_total_line: Vec<u64> = Vec::new();
    let mut mem_total_mb = 0i64;
    let mut mem_available_mb = 0i64;
    let mut load1 = 0f64;
    let mut uptime_secs = 0f64;
    let mut hostname = String::new();
    let mut os = String::new();
    let mut disk_total_mb = 0i64;
    let mut disk_used_mb = 0i64;

    let mut section = "";
    for raw in text.lines() {
        let line = raw.trim_end();
        if let Some(name) = line.strip_prefix("@@") {
            section = match name {
                "STAT" => "stat",
                "MEM" => "mem",
                "LOAD" => "load",
                "UP" => "up",
                "HOST" => "host",
                "OS" => "os",
                "DISK" => "disk",
                _ => "",
            };
            continue;
        }
        let t = line.trim();
        if t.is_empty() {
            continue;
        }
        match section {
            "stat" => {
                let mut tokens = t.split_whitespace();
                let Some(head) = tokens.next() else {
                    continue;
                };
                let is_total = head == "cpu";
                let is_core = head
                    .strip_prefix("cpu")
                    .is_some_and(|s| !s.is_empty() && s.bytes().all(|b| b.is_ascii_digit()));
                if is_total || is_core {
                    let vals: Vec<u64> = tokens.filter_map(|v| v.parse().ok()).collect();
                    if vals.len() < 4 {
                        continue;
                    }
                    let total: u64 = vals.iter().sum();
                    let idle = vals[3] + vals.get(4).copied().unwrap_or(0); // idle + iowait
                    let usage = if total > 0 {
                        ((total - idle) as f64 / total as f64) * 100.0
                    } else {
                        0.0
                    };
                    if is_total {
                        cpu_total_line = vals;
                    } else {
                        cpu_cores.push((usage * 100.0).round() / 100.0);
                    }
                }
            }
            "mem" => {
                if let Some(v) = t.strip_prefix("MemTotal:") {
                    mem_total_mb = parse_kb_to_mb(v);
                } else if let Some(v) = t.strip_prefix("MemAvailable:") {
                    mem_available_mb = parse_kb_to_mb(v);
                }
            }
            "load" => {
                load1 = t
                    .split_whitespace()
                    .next()
                    .and_then(|v| v.parse().ok())
                    .unwrap_or(0.0);
            }
            "up" => {
                uptime_secs = t
                    .split_whitespace()
                    .next()
                    .and_then(|v| v.parse().ok())
                    .unwrap_or(0.0);
            }
            "host" => {
                if hostname.is_empty() {
                    hostname = t.to_string();
                }
            }
            "os" => {
                if let Some(v) = t.strip_prefix("PRETTY_NAME=") {
                    os = v.trim_matches('"').to_string();
                } else if os.is_empty() {
                    os = t.to_string();
                }
            }
            "disk" => {
                let f: Vec<&str> = t.split_whitespace().collect();
                if f.len() >= 3 {
                    if let (Ok(tot), Ok(used)) = (f[1].parse::<i64>(), f[2].parse::<i64>()) {
                        disk_total_mb = tot / 1024;
                        disk_used_mb = used / 1024;
                    }
                }
            }
            _ => {}
        }
    }

    let cpu_avg = if cpu_total_line.len() >= 4 {
        let total: u64 = cpu_total_line.iter().sum();
        let idle = cpu_total_line[3] + cpu_total_line.get(4).copied().unwrap_or(0);
        if total > 0 {
            ((total - idle) as f64 / total as f64 * 10000.0).round() / 100.0
        } else {
            0.0
        }
    } else if !cpu_cores.is_empty() {
        (cpu_cores.iter().sum::<f64>() / cpu_cores.len() as f64 * 100.0).round() / 100.0
    } else {
        0.0
    };

    if mem_total_mb == 0 && cpu_cores.is_empty() && hostname.is_empty() {
        return Err("未能解析 /proc 采样（远端可能非 Linux）".into());
    }

    Ok(HostMetrics {
        cpu_avg,
        cpu_cores,
        hostname,
        load1,
        mem_total_mb,
        mem_used_mb: (mem_total_mb - mem_available_mb).max(0),
        os: if os.is_empty() {
            "Linux（/proc 采样）".into()
        } else {
            os
        },
        uptime: format_uptime(uptime_secs),
        disk_total_mb,
        disk_used_mb,
    })
}

fn parse_kb_to_mb(v: &str) -> i64 {
    let num: String = v.chars().filter(|c| c.is_ascii_digit()).collect();
    num.parse::<i64>().unwrap_or(0) / 1024
}

fn format_uptime(secs: f64) -> String {
    if secs <= 0.0 {
        return "未知".into();
    }
    let d = (secs / 86400.0).floor() as i64;
    let h = ((secs % 86400.0) / 3600.0).floor() as i64;
    let m = ((secs % 3600.0) / 60.0).floor() as i64;
    if d > 0 {
        format!("{} 天 {} 小时", d, h)
    } else if h > 0 {
        format!("{} 小时 {} 分", h, m)
    } else {
        format!("{} 分钟", m)
    }
}

/// 服务器 AI 会话的 ssh-exec 工具入口（受授权与审批约束）。
#[tauri::command]
pub async fn server_ai_exec(
    _app: tauri::AppHandle,
    host_id: String,
    command: String,
) -> Result<serde_json::Value, String> {
    let request_id = approvals::create_global(&host_id, &command, "server-ai")?;
    Ok(
        serde_json::json!({"needsApproval":true,"requestId":request_id,"risk":classify_risk(&command)}),
    )
}

// 消除未使用导入告警
#[allow(unused)]
fn _t(_: TermEvent) {}

#[cfg(test)]
mod connection_tests {
    use super::*;
    use std::time::{Duration, Instant};

    struct TestDataDir(PathBuf);

    impl TestDataDir {
        fn new() -> Self {
            let path = std::env::temp_dir().join(new_id("nestcraft-ssh-test"));
            std::fs::create_dir(&path).unwrap();
            Self(path)
        }
    }

    impl Drop for TestDataDir {
        fn drop(&mut self) {
            for path in [
                secrets_file_at(&self.0.join("secrets")),
                secrets_file_at(&self.0),
            ] {
                let _ = std::fs::remove_file(&path);
                if let Some(parent) = path.parent() {
                    let _ = std::fs::remove_dir(parent);
                }
            }
            let _ = std::fs::remove_dir(&self.0);
        }
    }

    fn fixture_database() -> Connection {
        let conn = Connection::open_in_memory().unwrap();
        conn.execute_batch(
            "CREATE TABLE server_host (id TEXT PRIMARY KEY, name TEXT NOT NULL, host TEXT NOT NULL,
             port INTEGER NOT NULL, username TEXT NOT NULL, authType TEXT NOT NULL);",
        )
        .unwrap();
        conn
    }

    fn registered_host(conn: &Connection, host_id: &str, port: u16) -> ServerHost {
        conn.execute(
            "INSERT INTO server_host VALUES (?1, '本机夹具', '127.0.0.1', ?2, 'smoke', 'password')",
            params![host_id, port],
        )
        .unwrap();
        ai_host_from(conn, host_id).unwrap()
    }

    fn assert_password(data_dir: &Path, host: &ServerHost, expected: &str) {
        match host_auth_at_dir(data_dir, host).unwrap() {
            HostAuth::Password { password } => assert_eq!(password, expected),
            _ => panic!("未使用主机配置中的密码认证方式"),
        }
    }

    #[test]
    fn cr106_server_credentials_prefer_canonical_path_and_never_migrate_legacy_on_read() {
        let data = TestDataDir::new();
        let conn = fixture_database();
        let current_host = registered_host(&conn, "canonical-host", 22);
        let legacy_host = registered_host(&conn, "legacy-host", 22);
        let missing_host = registered_host(&conn, "credential-missing", 22);
        let current_path = secrets_file_at(&data.0);
        let legacy_path = secrets_file_at(&data.0.join("secrets"));
        let current = BTreeMap::from([(current_host.id.clone(), "current-test".to_string())]);
        let legacy = BTreeMap::from([
            (current_host.id.clone(), "outdated-test".to_string()),
            (legacy_host.id.clone(), "legacy-test".to_string()),
        ]);
        secrets_write_at(&current_path, &current).unwrap();
        secrets_write_at(&legacy_path, &legacy).unwrap();
        assert_password(&data.0, &current_host, "current-test");
        assert_password(&data.0, &legacy_host, "legacy-test");
        assert!(host_auth_at_dir(&data.0, &missing_host)
            .err()
            .unwrap()
            .contains("未配置服务器密码"));
        assert_eq!(secrets_read_at(&current_path).unwrap(), current);
        assert_eq!(secrets_read_at(&legacy_path).unwrap(), legacy);
        std::fs::write(&current_path, b"invalid-json").unwrap();
        assert!(host_auth_at_dir(&data.0, &current_host).is_err());
    }

    #[test]
    fn cr106_ai_ssh_connection_survives_multiple_tool_calls_and_detects_remote_closure() {
        let data = TestDataDir::new();
        let conn = fixture_database();
        let server_runtime = tokio::runtime::Builder::new_multi_thread()
            .worker_threads(1)
            .enable_all()
            .build()
            .unwrap();
        let port = server_runtime.block_on(ssh::testserver::start()).unwrap();
        let first = registered_host(&conn, &new_id("first-host"), port);
        let other = registered_host(&conn, &new_id("other-host"), port);
        let target = ssh::trust::HostKeyTarget::new("127.0.0.1", port, "smoke").unwrap();
        let fingerprint = server_runtime
            .block_on(ssh::probe_host_key("127.0.0.1", port))
            .unwrap();
        let challenge = ssh::trust::record_probe(&conn, &target, &fingerprint, now_ms()).unwrap();
        let trusted =
            ssh::trust::confirm(&conn, &challenge.challenge_id, &fingerprint, now_ms()).unwrap();
        let connect = |host: &ServerHost| connect_ai_host_with_trust(host, &data.0, &trusted);
        let connected = |host: &ServerHost| connected_host_with_trust(host, &trusted);
        let exec = |host: &ServerHost, command: &str| -> Result<(String, i32), String> {
            let connection = connected(host).ok_or("连接已断开")?;
            ai_ssh_runtime()?.block_on(ssh::exec_command(&connection, command, 30))
        };
        assert!(ai_host_from(&conn, "unknown-host")
            .err()
            .unwrap()
            .contains("主机不存在"));
        assert!(connect(&first).unwrap_err().contains("未配置服务器密码"));
        assert!(!ssh::is_connected(&first.id));
        secrets_write_at(
            &secrets_file_at(&data.0),
            &BTreeMap::from([
                (first.id.clone(), "smoke-pass".to_string()),
                (other.id.clone(), "smoke-pass".to_string()),
            ]),
        )
        .unwrap();

        let first_connection = connect(&first).unwrap();
        assert_eq!(first_connection["connected"], true);
        assert!(!first_connection.to_string().contains("smoke-pass"));
        assert_eq!(connect(&first).unwrap()["alreadyConnected"], true);
        assert!(connected(&other).is_none());
        assert_eq!(
            exec(&first, "echo first").unwrap(),
            ("exec-ok: echo first\n".into(), 0)
        );
        assert_eq!(
            exec(&first, "echo second").unwrap(),
            ("exec-ok: echo second\n".into(), 0)
        );

        connect(&other).unwrap();
        assert_eq!(
            disconnect_host_blocking(&first).unwrap()["connected"],
            false
        );
        assert_eq!(
            disconnect_host_blocking(&first).unwrap()["connected"],
            false
        );
        assert!(exec(&first, "echo disconnected").is_err());
        assert_eq!(exec(&other, "echo isolated").unwrap().1, 0);

        drop(server_runtime);
        let deadline = Instant::now() + Duration::from_secs(5);
        while connected(&other).is_some() && Instant::now() < deadline {
            std::thread::sleep(Duration::from_millis(10));
        }
        assert!(connected(&other).is_none(), "远端关闭后不应保留连接状态");
        assert!(exec(&other, "echo disconnected").is_err());
        disconnect_host_blocking(&other).unwrap();
    }
}

#[cfg(test)]
mod approval_tests {
    use super::*;

    fn memory_db() -> rusqlite::Connection {
        let conn = rusqlite::Connection::open_in_memory().unwrap();
        conn.execute_batch(
            "CREATE TABLE server_host (id TEXT PRIMARY KEY, name TEXT NOT NULL, host TEXT NOT NULL, port INTEGER NOT NULL DEFAULT 22,
                username TEXT NOT NULL, authType TEXT NOT NULL DEFAULT 'password', secretRef TEXT, groupTag TEXT, createdAt INTEGER NOT NULL);
             CREATE TABLE tool_approval (id TEXT PRIMARY KEY, hostId TEXT NOT NULL, command TEXT NOT NULL, risk TEXT NOT NULL DEFAULT 'high',
                status TEXT NOT NULL DEFAULT 'pending', origin TEXT NOT NULL DEFAULT 'builtin-tool', createdAt INTEGER NOT NULL,
                decidedAt INTEGER, note TEXT);",
        ).unwrap();
        conn
    }

    /// CR-059 二期：跨进程审批的状态机——pending 有效、超时判 expired、拒绝与批准终态不可再改。
    #[test]
    fn approval_state_machine_expires_and_is_terminal() {
        let conn = memory_db();
        let now = now_ms();
        conn.execute("INSERT INTO tool_approval (id,hostId,command,createdAt) VALUES ('a1','h1','rm -rf /tmp/x',?1)", [now]).unwrap();
        conn.execute("INSERT INTO tool_approval (id,hostId,command,createdAt) VALUES ('old','h1','reboot',?1)", [now - APPROVAL_TTL_MS - 1]).unwrap();

        // 过期项：查询时被标成 expired，不返回给界面。
        let cutoff = now - APPROVAL_TTL_MS;
        conn.execute("UPDATE tool_approval SET status='expired', decidedAt=?1 WHERE status='pending' AND createdAt<?2", rusqlite::params![now, cutoff]).unwrap();
        let pending: Vec<String> = conn
            .prepare("SELECT id FROM tool_approval WHERE status='pending'")
            .unwrap()
            .query_map([], |r| r.get::<_, String>(0))
            .unwrap()
            .filter_map(Result::ok)
            .collect();
        assert_eq!(
            pending,
            vec!["a1".to_string()],
            "过期请求不应留在待审批列表"
        );

        // 拒绝是终态：再次更新不应把它改回 pending/approved。
        conn.execute("UPDATE tool_approval SET status='rejected', decidedAt=?1 WHERE id='a1' AND status='pending'", rusqlite::params![now_ms()]).unwrap();
        let changed = conn
            .execute(
                "UPDATE tool_approval SET status='approved' WHERE id='a1' AND status='pending'",
                [],
            )
            .unwrap();
        assert_eq!(changed, 0, "已决定的请求不能再被批准");
        assert_eq!(
            conn.query_row("SELECT status FROM tool_approval WHERE id='a1'", [], |r| {
                r.get::<_, String>(0)
            })
            .unwrap(),
            "rejected"
        );
    }

    /// 高风险分类必须是纯函数可测的：AI 工具与 GUI 走同一条判定。
    #[test]
    fn risk_classification_is_shared_and_case_insensitive() {
        assert_eq!(classify_command_risk("RM -RF /var/data"), "high");
        assert_eq!(classify_command_risk("systemctl status nginx"), "normal");
        assert_eq!(classify_command_risk("truncate table orders"), "high");
    }

    /// CR-165：保持 parse_metrics 原签名与累计解析兼容，同时验证基于双样本的真实瞬时 CPU 差值计算。
    #[test]
    fn cr165_cpu_delta_computes_instant_usage_while_preserving_parse_metrics() {
        let payload = "\
@@STAT0
cpu  1000 0 500 8500 0 0 0 0 0 0
cpu0 500 0 250 4250 0 0 0 0 0 0
cpu1 500 0 250 4250 0 0 0 0 0 0
@@STAT
cpu  1060 0 520 8620 0 0 0 0 0 0
cpu0 550 0 260 4290 0 0 0 0 0 0
cpu1 510 0 260 4330 0 0 0 0 0 0
@@MEM
MemTotal:       4194304 kB
MemAvailable:   2097152 kB
@@LOAD
0.35 0.20 0.15 1/200 1234
@@UP
3660.0 7000.0
@@HOST
srv-01
@@OS
PRETTY_NAME=\"Ubuntu 24.04 LTS\"
@@DISK
/dev/sda1 104857600 41943040 62914560 40% /
";
        let base = parse_metrics(payload).unwrap();
        assert_eq!(base.hostname, "srv-01");
        assert_eq!(base.os, "Ubuntu 24.04 LTS");
        assert_eq!(base.mem_total_mb, 4096);
        assert_eq!(base.mem_used_mb, 2048);
        assert_eq!(base.disk_total_mb, 102400);
        assert_eq!(base.disk_used_mb, 40960);

        let s0 = extract_cpu_section(payload, "STAT0").unwrap();
        let s1 = extract_cpu_section(payload, "STAT").unwrap();
        // 总增量 Δtotal = 10200 - 10000 = 200, Δidle = 8620 - 8500 = 120 => Δbusy = 80 => 40.0%
        // Core0: Δtotal = 5100 - 5000 = 100, Δidle = 4290 - 4250 = 40 => Δbusy = 60 => 60.0%
        // Core1: Δtotal = 5100 - 5000 = 100, Δidle = 4330 - 4250 = 80 => Δbusy = 20 => 20.0%
        let (avg, cores) = compute_cpu_delta(&s0, &s1).unwrap();
        assert_eq!(avg, 40.0);
        assert_eq!(cores, vec![60.0, 20.0]);
        // 计数器未推进或回退（重启）时返回 None，不产生 NaN 或错误负值
        assert!(compute_cpu_delta(&s1, &s1).is_none());
        assert!(compute_cpu_delta(&s1, &s0).is_none());
    }
}
