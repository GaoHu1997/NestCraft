//! SSH 连接管理（russh）。机制对照 TermX（分析见 docs/tmp/ref-analysis-termx.md）：
//! 连接管理器按主机维护客户端；终端 = 交互 shell channel；监控 = 周期 exec /proc 采样；
//! 文件 = SFTP。注意：TermX 无开源许可证，本模块按机制重实现，未复制其代码。

use std::collections::BTreeMap;
use std::sync::atomic::{AtomicBool, Ordering};
use std::sync::{Arc, Mutex};

use std::time::Duration;
use tokio::io::AsyncReadExt;
use tokio::sync::Mutex as AsyncMutex;
use tokio::sync::MutexGuard as AsyncMutexGuard;

pub(crate) mod deployment;
pub mod managed;
pub mod trust;

/// 锁等待与通道开启的暂定预算（毫秒）。需同机分段实测后才能冻结，
/// 这里只保证“慢/失败辅助 I/O 不会无限期占住公共锁”，不作为提速倍数依据。
const LOCK_WAIT_MS: u64 = 3_000;
const CHANNEL_OPEN_MS: u64 = 8_000;
const CHANNEL_SETUP_MS: u64 = 8_000;
/// 正式建连（TCP + SSH KEX + 认证）总预算（秒）：防止目标 IP 黑洞无限挂起。
const CONNECT_TIMEOUT_SECS: u64 = 12;
/// 终端输入必须最快失败并提示重试，不能等成“按键丢失”。
const TERM_WRITE_WAIT_MS: u64 = 3_000;
/// SFTP 单次目录读取／文件读取的上限：超时即丢弃该通道（相当于取消），
/// 让界面拿到可重试错误而不是无限加载。预算为暂定值，需实测后复核。
const SFTP_OP_MS: u64 = 30_000;
/// SFTP 目录列表中对单个软链目标 stat 的超时预算（毫秒）。
const SFTP_SYMLINK_STAT_MS: u64 = 5_000;
/// SFTP 文本文件预览流式读取上限（字节）：覆盖前端 100K UTF-16 字符（UTF-8 最多 ~300KB）且防止大文件 OOM。
const SFTP_READ_MAX_BYTES: usize = 320 * 1024;
/// SFTP 二进制特征嗅探窗口（前 8KB 含 NUL 字节视为二进制文件）。
const SFTP_BINARY_SNIFF_BYTES: usize = 8 * 1024;
/// 单次 exec 命令输出捕获上限（2 MiB），防止 `cat huge.log` 撑爆内存与 SQLite。
const EXEC_OUTPUT_MAX_BYTES: usize = 2 * 1024 * 1024;

pub struct SshHandler {
    session_open: Arc<AtomicBool>,
    expected_fingerprint: Option<String>,
    observed_fingerprint: Arc<Mutex<Option<String>>>,
}

impl Drop for SshHandler {
    fn drop(&mut self) {
        self.session_open.store(false, Ordering::Release);
    }
}

#[async_trait::async_trait]
impl russh::client::Handler for SshHandler {
    type Error = russh::Error;

    async fn check_server_key(
        &mut self,
        server_public_key: &russh::keys::key::PublicKey,
    ) -> Result<bool, Self::Error> {
        let fingerprint = format!("SHA256:{}", server_public_key.fingerprint());
        if let Ok(mut observed) = self.observed_fingerprint.lock() {
            *observed = Some(fingerprint.clone());
        }
        Ok(self.expected_fingerprint.as_deref() == Some(fingerprint.as_str()))
    }
}

pub struct SshConnection {
    pub handle: AsyncMutex<russh::client::Handle<SshHandler>>,
    pub connected_at: i64,
    target: (String, String, u16),
    fingerprint: String,
    trust_revision: String,
    session_open: Arc<AtomicBool>,
    revoked: Arc<AtomicBool>,
    sftp: AsyncMutex<Option<Arc<russh_sftp::client::SftpSession>>>,
}

impl SshConnection {
    fn is_open(&self) -> bool {
        !self.revoked.load(Ordering::Acquire)
            && self.session_open.load(Ordering::Acquire)
            && self
                .handle
                .try_lock()
                .map(|handle| !handle.is_closed())
                .unwrap_or(true)
    }
    fn ensure_active(&self) -> Result<(), String> {
        if self.revoked.load(Ordering::Acquire) {
            Err("SSH连接已由用户断开或撤销，未提交新的I/O".into())
        } else {
            Ok(())
        }
    }
    /// Validate the already pinned connection; never resolve a mutable host ID here.
    pub(crate) fn require_identity(
        &self,
        username: &str,
        host: &str,
        port: u16,
        fingerprint: &str,
        revision: &str,
    ) -> Result<(), String> {
        self.ensure_active()?;
        if self.target.0 != username
            || !self.target.1.eq_ignore_ascii_case(host)
            || self.target.2 != port
            || self.fingerprint != fingerprint
            || self.trust_revision != revision
            || !self.is_open()
        {
            return Err("受管连接与冻结目标身份不一致或已关闭，未提交新的I/O".into());
        }
        Ok(())
    }
}

#[derive(Default)]
struct ConnectionSlot {
    generation: u64,
    target: Option<(String, String, u16)>,
    connection: Option<Arc<SshConnection>>,
}
static CONNECTIONS: Mutex<BTreeMap<String, ConnectionSlot>> = Mutex::new(BTreeMap::new());
/// 终端会话：termId -> Channel（读取任务持有；写入走 handle.data）
static TERMS: Mutex<BTreeMap<String, TermSession>> = Mutex::new(BTreeMap::new());

/// CR-165：发往终端读取协程的控制消息，由持有 `russh::Channel` 的协程直接发送原生 `window_change` 与 `eof/close`。
pub enum TermControl {
    Resize(u32, u32),
    Close,
}

pub struct TermSession {
    pub host_id: String,
    pub channel_id: russh::ChannelId,
    pub conn: Arc<SshConnection>,
    pub control_tx: tokio::sync::mpsc::UnboundedSender<TermControl>,
    pub closed: bool,
}

pub fn is_connected(host_id: &str) -> bool {
    CONNECTIONS
        .lock()
        .unwrap()
        .get(host_id)
        .and_then(|slot| slot.connection.as_ref())
        .is_some_and(|connection| connection.is_open())
}

pub async fn connect(
    host_id: &str,
    host: &str,
    port: u16,
    username: &str,
    auth: &crate::commands::servers::HostAuth,
    expected_fingerprint: &str,
    expected_revision: &str,
) -> Result<(), String> {
    // Record before the first await. Disconnect invalidates in-flight authentication too.
    let (generation, previous) = {
        let mut slots = CONNECTIONS.lock().map_err(|_| "SSH连接表不可用")?;
        let slot = slots.entry(host_id.to_string()).or_default();
        slot.generation = slot.generation.checked_add(1).ok_or("SSH连接世代溢出")?;
        slot.target = Some((username.to_string(), host.to_string(), port));
        let old = slot.connection.take();
        if let Some(ref old) = old {
            old.revoked.store(true, Ordering::Release);
        }
        (slot.generation, old)
    };
    if let Some(previous) = previous {
        best_effort_disconnect(&previous).await;
    }
    let config = Arc::new(russh::client::Config {
        inactivity_timeout: Some(std::time::Duration::from_secs(600)),
        keepalive_interval: Some(std::time::Duration::from_secs(15)),
        keepalive_max: 4,
        ..Default::default()
    });
    let connection = match tokio::time::timeout(
        Duration::from_secs(CONNECT_TIMEOUT_SECS),
        open_connection(config, host, port, username, auth, expected_fingerprint),
    )
    .await
    {
        Ok(Ok(conn)) => conn,
        Ok(Err(err)) => return Err(err),
        Err(_) => {
            return Err(format!(
                "SSH 连接超时（{CONNECT_TIMEOUT_SECS}s）：{host}:{port}"
            ))
        }
    };
    if !connection.is_open() {
        return Err("SSH 连接在认证后已关闭".into());
    }
    let connection = Arc::new(SshConnection {
        trust_revision: expected_revision.to_string(),
        ..connection
    });
    let published = {
        let mut slots = CONNECTIONS.lock().map_err(|_| "SSH连接表不可用")?;
        let slot = slots.get_mut(host_id).ok_or("SSH连接已撤销")?;
        if slot.generation == generation {
            slot.connection = Some(connection.clone());
            true
        } else {
            false
        }
    };
    if !published {
        connection.revoked.store(true, Ordering::Release);
        best_effort_disconnect(&connection).await;
        return Err("SSH_CONNECT_CANCELLED：连接期间已断开或由新连接取代".into());
    }

    Ok(())
}

async fn open_connection(
    config: Arc<russh::client::Config>,
    host: &str,
    port: u16,
    username: &str,
    auth: &crate::commands::servers::HostAuth,
    expected_fingerprint: &str,
) -> Result<SshConnection, String> {
    if expected_fingerprint.is_empty() {
        return Err("SSH_HOST_UNTRUSTED: 尚未确认主机身份".into());
    }
    let session_open = Arc::new(AtomicBool::new(true));
    let observed = Arc::new(Mutex::new(None));
    let handler = SshHandler {
        session_open: session_open.clone(),
        expected_fingerprint: Some(expected_fingerprint.into()),
        observed_fingerprint: observed.clone(),
    };
    let mut handle = russh::client::connect(config, (host, port), handler)
        .await
        .map_err(|error| match observed.lock().ok().and_then(|v| v.clone()) {
            Some(actual) if actual != expected_fingerprint => format!(
                "SSH_HOST_KEY_CHANGED: 主机公钥与已确认指纹不一致，连接已阻止（当前 {actual}）"
            ),
            _ => format!("SSH 连接失败（{host}:{port}）：{error}"),
        })?;
    authenticate(&mut handle, username, auth).await?;
    Ok(SshConnection {
        handle: AsyncMutex::new(handle),
        connected_at: crate::models::now_ms(),
        target: (username.to_string(), host.to_string(), port),
        fingerprint: expected_fingerprint.into(),
        trust_revision: "legacy".into(),
        session_open,
        revoked: Arc::new(AtomicBool::new(false)),
        sftp: AsyncMutex::new(None),
    })
}

/// 认证（none / password / publickey）。connect 与 test_connect 共用同一实现，
/// 避免两处认证分支各改一份后漂移；错误文案只描述失败原因，不回显密码或密钥内容。
async fn authenticate(
    handle: &mut ClientHandle,
    username: &str,
    auth: &crate::commands::servers::HostAuth,
) -> Result<(), String> {
    let ok = match auth {
        crate::commands::servers::HostAuth::None => handle
            .authenticate_none(username)
            .await
            .map_err(|e| format!("认证失败：{}", e))?,
        crate::commands::servers::HostAuth::Password { password } => handle
            .authenticate_password(username, password)
            .await
            .map_err(|e| format!("认证失败：{}", e))?,
        crate::commands::servers::HostAuth::Key {
            key_path,
            passphrase,
        } => {
            let kp = russh::keys::load_secret_key(key_path, passphrase.as_deref())
                .map_err(|e| format!("读取密钥失败：{}", e))?;
            handle
                .authenticate_publickey(username, Arc::new(kp))
                .await
                .map_err(|e| format!("认证失败：{}", e))?
        }
    };
    if !ok {
        return Err("认证被拒绝（密码或密钥不正确）".into());
    }
    Ok(())
}

/// 测试连接的建连+认证总预算（秒）：用户点了按钮要尽快拿到结论。
const TEST_CONNECT_TIMEOUT_SECS: u64 = 10;
/// 测试连接探测远端系统名；非 Linux（无 /etc/os-release）回退 uname -s。
const TEST_OS_CMD: &str = "cat /etc/os-release 2>/dev/null | grep -E '^PRETTY_NAME=' || uname -s";

/// 一次性连接测试：建连并认证后立即断开；不写入连接表，
/// 因此不会把主机标记为已连接。返回 (系统名文本, 耗时毫秒)。
pub async fn test_connect(
    host: &str,
    port: u16,
    username: &str,
    auth: &crate::commands::servers::HostAuth,
    expected_fingerprint: &str,
    expected_revision: &str,
) -> Result<(String, i64), String> {
    let started = std::time::Instant::now();
    let config = Arc::new(russh::client::Config {
        inactivity_timeout: Some(Duration::from_secs(30)),
        keepalive_interval: Some(Duration::from_secs(15)),
        keepalive_max: 4,
        ..Default::default()
    });
    // 建连 + 认证整段限时；超时后未返回的 handle 由 Drop 回收，不会注册到任何全局表。
    let establish = open_connection(config, host, port, username, auth, expected_fingerprint);
    let conn = match tokio::time::timeout(Duration::from_secs(TEST_CONNECT_TIMEOUT_SECS), establish)
        .await
    {
        Err(_) => return Err(format!("连接超时（{}s）", TEST_CONNECT_TIMEOUT_SECS)),
        Ok(Err(error)) => return Err(error),
        Ok(Ok(connection)) => SshConnection {
            trust_revision: expected_revision.to_string(),
            ..connection
        },
    };
    let probe = exec_command(&conn, TEST_OS_CMD, 10).await;
    // 探测失败也要先尽力断开，再把原始错误返回（不因断开失败改变结论）。
    let result = match probe {
        Ok((out, _code)) => Ok((parse_os_name(&out), started.elapsed().as_millis() as i64)),
        Err(e) => Err(e),
    };
    best_effort_disconnect(&conn).await;
    result
}

/// 取首行非空内容，去掉 `PRETTY_NAME=` 前缀与两端引号；空则「系统未知」。
fn parse_os_name(output: &str) -> String {
    let line = output
        .lines()
        .map(str::trim)
        .find(|l| !l.is_empty())
        .unwrap_or("");
    let line = line
        .strip_prefix("PRETTY_NAME=")
        .unwrap_or(line)
        .trim_matches('"')
        .trim();
    if line.is_empty() {
        "系统未知".to_string()
    } else {
        line.to_string()
    }
}

/// 一次性连接的断开：锁等待与发送都限时，任何失败都忽略。
async fn best_effort_disconnect(conn: &SshConnection) {
    if let Ok(mut sftp_guard) = lock_with_timeout(&conn.sftp, "关闭 SFTP", LOCK_WAIT_MS).await {
        if let Some(sftp) = sftp_guard.take() {
            let _ = tokio::time::timeout(Duration::from_millis(LOCK_WAIT_MS), sftp.close()).await;
        }
    }
    if let Ok(handle) = lock_conn(conn, "断开连接", LOCK_WAIT_MS).await {
        let _ = tokio::time::timeout(
            Duration::from_millis(LOCK_WAIT_MS),
            handle.disconnect(russh::Disconnect::ByApplication, "client disconnect", "en"),
        )
        .await;
    }
}

pub async fn disconnect(host_id: &str) {
    let orphan_terms: Vec<TermSession> = {
        let mut terms = TERMS.lock().unwrap();
        let keys: Vec<String> = terms
            .iter()
            .filter(|(_, t)| t.host_id == host_id)
            .map(|(k, _)| k.clone())
            .collect();
        keys.into_iter()
            .filter_map(|k| terms.remove(&k))
            .collect()
    };
    for term in orphan_terms {
        let _ = term.control_tx.send(TermControl::Close);
    }
    let conn = {
        let mut slots = CONNECTIONS.lock().unwrap();
        let slot = slots.entry(host_id.to_string()).or_default();
        slot.generation = slot.generation.saturating_add(1);
        let connection = slot.connection.take();
        if let Some(ref connection) = connection {
            connection.revoked.store(true, Ordering::Release);
        }
        connection
    };
    if let Some(conn) = conn {
        best_effort_disconnect(&conn).await;
    }
}

pub fn get_connection(
    host_id: &str,
    username: &str,
    host: &str,
    port: u16,
    expected_fingerprint: &str,
    expected_revision: &str,
) -> Option<Arc<SshConnection>> {
    let connection = CONNECTIONS
        .lock()
        .unwrap()
        .get(host_id)?
        .connection
        .clone()?;
    let (connected_user, connected_host, connected_port) = &connection.target;
    (connected_user == username
        && connected_host.eq_ignore_ascii_case(host)
        && *connected_port == port
        && connection.fingerprint == expected_fingerprint
        && connection.trust_revision == expected_revision
        && connection.is_open())
    .then_some(connection)
}

/// Only reads the public host key. The handler rejects the handshake before authentication.
pub async fn probe_host_key(host: &str, port: u16) -> Result<String, String> {
    let observed = Arc::new(Mutex::new(None));
    let handler = SshHandler {
        session_open: Arc::new(AtomicBool::new(true)),
        expected_fingerprint: None,
        observed_fingerprint: observed.clone(),
    };
    let config = Arc::new(russh::client::Config::default());
    let outcome = tokio::time::timeout(
        Duration::from_secs(10),
        russh::client::connect(config, (host, port), handler),
    )
    .await;
    let fingerprint = observed.lock().map_err(|_| "SSH 指纹探测锁不可用")?.clone();
    if let Some(fingerprint) = fingerprint {
        return Ok(fingerprint);
    }
    match outcome {
        Err(_) => Err("读取主机指纹超时（10s）；未发送登录凭据".into()),
        Ok(Err(error)) => Err(format!("读取主机指纹失败：{error}；未发送登录凭据")),
        Ok(Ok(_)) => Err("主机未提供可核验的公钥；未发送登录凭据".into()),
    }
}

pub async fn disconnect_target(target: &trust::HostKeyTarget) {
    let ids = CONNECTIONS
        .lock()
        .map(|connections| {
            connections
                .iter()
                .filter(|(_, slot)| {
                    slot.target.as_ref().is_some_and(|(user, host, port)| {
                        user == &target.username
                            && host.eq_ignore_ascii_case(&target.host)
                            && *port == target.port
                    })
                })
                .map(|(id, _)| id.clone())
                .collect::<Vec<_>>()
        })
        .unwrap_or_default();
    for id in ids {
        disconnect(&id).await;
    }
}

type ClientHandle = russh::client::Handle<SshHandler>;
type ClientChannel = russh::Channel<russh::client::Msg>;

/// 获取共享句柄的访问权；锁等待有上限，超时返回可定位错误而不是无限期挂起。
async fn lock_with_timeout<'a, T>(
    mutex: &'a AsyncMutex<T>,
    stage: &str,
    budget_ms: u64,
) -> Result<AsyncMutexGuard<'a, T>, String> {
    match tokio::time::timeout(Duration::from_millis(budget_ms), mutex.lock()).await {
        Ok(guard) => Ok(guard),
        Err(_) => Err(format!(
            "{stage}：SSH 会话被其它请求占用超过 {budget_ms}ms，请重试"
        )),
    }
}

async fn lock_conn<'a>(
    conn: &'a SshConnection,
    stage: &str,
    budget_ms: u64,
) -> Result<AsyncMutexGuard<'a, ClientHandle>, String> {
    lock_with_timeout(&conn.handle, stage, budget_ms).await
}

/// 只在锁内完成通道开启（含服务端确认等待，且受超时约束），返回前释放句柄；
/// 之后的 SFTP 目录读取、命令等待、终端读写都不再持有公共锁。
async fn open_channel(conn: &SshConnection, stage: &str) -> Result<ClientChannel, String> {
    if !conn.is_open() {
        return Err(format!("{stage}：SSH连接已断开或撤销"));
    }
    let handle = lock_conn(conn, stage, LOCK_WAIT_MS).await?;
    if conn.revoked.load(Ordering::Acquire) {
        return Err(format!("{stage}：SSH连接已撤销"));
    }
    match tokio::time::timeout(
        Duration::from_millis(CHANNEL_OPEN_MS),
        handle.channel_open_session(),
    )
    .await
    {
        Ok(Ok(channel)) if !conn.revoked.load(Ordering::Acquire) => Ok(channel),
        Ok(Ok(_)) => Err(format!("{stage}：SSH连接已撤销")),
        Ok(Err(e)) => Err(format!("{stage}：打开 SSH 通道失败：{e}")),
        Err(_) => Err(format!("{stage}：打开 SSH 通道超时（{CHANNEL_OPEN_MS}ms）")),
    }
}

/// 打开交互 shell 终端：返回 termId；输出通过回调推送。
pub async fn open_terminal(
    conn: &Arc<SshConnection>,
    host_id: &str,
    cols: u32,
    rows: u32,
    mut on_data: impl FnMut(String) + Send + 'static,
    on_exit: impl FnOnce(String) + Send + 'static,
) -> Result<String, String> {
    let mut channel = open_channel(conn, "终端").await?;
    // 通道确认后句柄锁已释放；pty/shell 请求只属于本通道，各自限时。
    tokio::time::timeout(
        Duration::from_millis(CHANNEL_SETUP_MS),
        channel.request_pty(true, "xterm-256color", cols, rows, 0, 0, &[]),
    )
    .await
    .map_err(|_| format!("终端：申请 pty 超时（{CHANNEL_SETUP_MS}ms）"))?
    .map_err(|e| format!("终端：申请 pty 失败：{e}"))?;
    tokio::time::timeout(
        Duration::from_millis(CHANNEL_SETUP_MS),
        channel.request_shell(true),
    )
    .await
    .map_err(|_| format!("终端：启动 shell 超时（{CHANNEL_SETUP_MS}ms）"))?
    .map_err(|e| format!("终端：启动 shell 失败：{e}"))?;
    let channel_id = channel.id();
    let term_id = crate::models::new_id("term");
    let (control_tx, mut control_rx) = tokio::sync::mpsc::unbounded_channel::<TermControl>();
    TERMS.lock().unwrap().insert(
        term_id.clone(),
        TermSession {
            channel_id,
            conn: conn.clone(),
            control_tx,
            closed: false,
            host_id: host_id.to_string(),
        },
    );
    let tid = term_id.clone();
    tokio::spawn(async move {
        loop {
            tokio::select! {
                biased;
                ctrl = control_rx.recv() => {
                    match ctrl {
                        Some(TermControl::Resize(c, r)) => {
                            let _ = tokio::time::timeout(
                                Duration::from_millis(TERM_WRITE_WAIT_MS),
                                channel.window_change(c, r, 0, 0),
                            )
                            .await;
                        }
                        Some(TermControl::Close) | None => {
                            let _ = tokio::time::timeout(Duration::from_millis(1500), channel.eof()).await;
                            let _ = tokio::time::timeout(Duration::from_millis(1500), channel.close()).await;
                            break;
                        }
                    }
                }
                msg = channel.wait() => {
                    match msg {
                        Some(russh::ChannelMsg::Data { ref data }) => {
                            on_data(decode_bytes(data));
                        }
                        Some(russh::ChannelMsg::ExtendedData { ref data, .. }) => {
                            on_data(decode_bytes(data));
                        }
                        Some(russh::ChannelMsg::ExitStatus { exit_status }) => {
                            on_data(format!("\r\n[进程退出，状态码 {}]\r\n", exit_status));
                        }
                        Some(russh::ChannelMsg::Close) | None => {
                            if let Some(t) = TERMS.lock().unwrap().get_mut(&tid) {
                                t.closed = true;
                            }
                            on_exit(tid.clone());
                            break;
                        }
                        _ => {}
                    }
                }
            }
        }
    });
    Ok(term_id)
}

fn active_term_session(
    host_id: &str,
    term_id: &str,
) -> Result<(Arc<SshConnection>, russh::ChannelId), String> {
    let (conn, channel_id) = {
        let terms = TERMS.lock().map_err(|_| "终端会话表不可用")?;
        let t = terms.get(term_id).ok_or("终端不存在")?;
        if t.closed || t.host_id != host_id {
            return Err("终端已关闭".into());
        }
        (t.conn.clone(), t.channel_id)
    };
    conn.ensure_active()?;
    if !conn.is_open() {
        return Err("连接已断开".into());
    }
    Ok((conn, channel_id))
}

/// 向终端写入输入。
pub async fn term_write(
    host_id: &str,
    term_id: &str,
    data: &str,
) -> Result<(), String> {
    let (conn, channel_id) = active_term_session(host_id, term_id)?;
    let handle = lock_conn(&conn, "终端输入", TERM_WRITE_WAIT_MS).await?;
    tokio::time::timeout(
        Duration::from_millis(TERM_WRITE_WAIT_MS),
        handle.data(channel_id, russh::CryptoVec::from_slice(data.as_bytes())),
    )
    .await
    .map_err(|_| "终端输入：写入超时，请重试".to_string())?
    .map_err(|_| "终端输入：写入失败".to_string())
}

pub async fn term_resize(
    host_id: &str,
    term_id: &str,
    cols: u32,
    rows: u32,
) -> Result<(), String> {
    let (conn, control_tx) = {
        let terms = TERMS.lock().map_err(|_| "终端会话表不可用")?;
        let t = terms.get(term_id).ok_or("终端不存在")?;
        if t.closed || t.host_id != host_id {
            return Err("终端已关闭".into());
        }
        (t.conn.clone(), t.control_tx.clone())
    };
    conn.ensure_active()?;
    if !conn.is_open() {
        return Err("连接已断开".into());
    }
    control_tx
        .send(TermControl::Resize(cols, rows))
        .map_err(|_| "终端窗口调整失败：终端通道已关闭".to_string())
}

pub fn close_terminal(term_id: &str) {
    let removed = TERMS.lock().unwrap().remove(term_id);
    if let Some(session) = removed {
        let _ = session.control_tx.send(TermControl::Close);
    }
}

/// 执行单条命令并收集输出（每次独立 channel）。
pub async fn exec_command(
    conn: &SshConnection,
    command: &str,
    timeout_secs: u64,
) -> Result<(String, i32), String> {
    let mut channel = open_channel(conn, "命令执行").await?;
    if conn.revoked.load(Ordering::Acquire) {
        return Err("命令尚未提交，SSH连接已撤销".into());
    }
    tokio::time::timeout(
        Duration::from_millis(CHANNEL_SETUP_MS),
        channel.exec(true, command),
    )
    .await
    .map_err(|_| format!("命令执行：提交命令超时（{CHANNEL_SETUP_MS}ms）"))?
    .map_err(|e| format!("命令执行：提交命令失败：{e}"))?;
    let mut out = Vec::new();
    let mut truncated = false;
    let mut code = None;
    let deadline = tokio::time::Instant::now() + std::time::Duration::from_secs(timeout_secs);
    loop {
        let msg = tokio::time::timeout_at(deadline, channel.wait()).await;
        match msg {
            Err(_) => return Err("命令执行超时".into()),
            Ok(None) => break,
            Ok(Some(russh::ChannelMsg::Data { ref data }))
            | Ok(Some(russh::ChannelMsg::ExtendedData { ref data, .. })) => {
                if !truncated {
                    let remaining = EXEC_OUTPUT_MAX_BYTES.saturating_sub(out.len());
                    if data.len() <= remaining {
                        out.extend_from_slice(data);
                    } else {
                        out.extend_from_slice(&data[..remaining]);
                        truncated = true;
                    }
                }
            }
            Ok(Some(russh::ChannelMsg::ExitStatus { exit_status })) => {
                code = Some(exit_status as i32)
            }
            Ok(Some(russh::ChannelMsg::Close)) => break,
            Ok(Some(_)) => {}
        }
    }
    let code = code.ok_or("SSH 命令通道已关闭，未收到退出状态")?;
    let mut decoded = decode_possibly_truncated_bytes(&out, truncated);
    if truncated {
        decoded.push_str("\n...[输出已截断]");
    }
    Ok((decoded, code))
}

/// 规范化拼接远端 SFTP 子路径，避免根目录或末尾斜杠产生 `//etc`。
pub(crate) fn join_remote_path(parent: &str, name: &str) -> String {
    let trimmed = parent.trim();
    let base = if trimmed.is_empty() || trimmed == "/" {
        ""
    } else {
        trimmed.trim_end_matches('/')
    };
    let child = name.trim_start_matches('/');
    format!("{base}/{child}")
}

fn normalize_remote_dir(path: &str) -> &str {
    let trimmed = path.trim();
    if trimmed.is_empty() || trimmed == "/" {
        "/"
    } else {
        let stripped = trimmed.trim_end_matches('/');
        if stripped.is_empty() {
            "/"
        } else {
            stripped
        }
    }
}

async fn open_sftp_session(
    conn: &SshConnection,
    stage: &str,
) -> Result<Arc<russh_sftp::client::SftpSession>, String> {
    let channel = open_channel(conn, stage).await?;
    tokio::time::timeout(
        Duration::from_millis(CHANNEL_SETUP_MS),
        channel.request_subsystem(true, "sftp"),
    )
    .await
    .map_err(|_| "SFTP：请求子系统超时".to_string())?
    .map_err(|e| format!("SFTP子系统请求失败：{e}"))?;
    // 通道确认后即释放公共锁：目录读取可能很慢，不能挡住终端打开与输入。
    let sftp = tokio::time::timeout(
        Duration::from_millis(CHANNEL_SETUP_MS),
        russh_sftp::client::SftpSession::new(channel.into_stream()),
    )
    .await
    .map_err(|_| format!("SFTP：初始化超时（{CHANNEL_SETUP_MS}ms）"))?
    .map_err(|e| format!("SFTP 初始化失败：{}", e))?;
    Ok(Arc::new(sftp))
}

/// 获取或建立该连接上长驻复用的 SftpSession，返回 `(session, is_fresh)`。
async fn get_or_init_sftp(
    conn: &SshConnection,
    stage: &str,
) -> Result<(Arc<russh_sftp::client::SftpSession>, bool), String> {
    conn.ensure_active()?;
    if !conn.is_open() {
        return Err(format!("{stage}：SSH连接已断开或撤销"));
    }
    let mut guard = lock_with_timeout(&conn.sftp, stage, CHANNEL_OPEN_MS + CHANNEL_SETUP_MS).await?;
    conn.ensure_active()?;
    if !conn.is_open() {
        *guard = None;
        return Err(format!("{stage}：SSH连接已断开或撤销"));
    }
    if let Some(existing) = guard.as_ref() {
        return Ok((existing.clone(), false));
    }
    let created = open_sftp_session(conn, stage).await?;
    *guard = Some(created.clone());
    Ok((created, true))
}

async fn evict_cached_sftp(
    conn: &SshConnection,
    failed: &Arc<russh_sftp::client::SftpSession>,
) {
    if let Ok(mut guard) = lock_with_timeout(&conn.sftp, "清理失效 SFTP", LOCK_WAIT_MS).await {
        if guard.as_ref().is_some_and(|cur| Arc::ptr_eq(cur, failed)) {
            *guard = None;
        }
    }
}

fn is_sftp_business_status_error(err: &russh_sftp::client::error::Error) -> bool {
    matches!(err, russh_sftp::client::error::Error::Status(_))
}

/// SFTP 列目录（长驻复用 SftpSession，失效自动重连一次；识别指向目录的软链）。
pub async fn sftp_list(
    conn: &SshConnection,
    path: &str,
) -> Result<Vec<(String, bool, u64)>, String> {
    let dir_path = normalize_remote_dir(path);
    for attempt in 0..2 {
        let (sftp, fresh) = get_or_init_sftp(conn, "SFTP 目录").await?;
        let read_res =
            tokio::time::timeout(Duration::from_millis(SFTP_OP_MS), sftp.read_dir(dir_path)).await;
        let entries = match read_res {
            Ok(Ok(entries)) => entries,
            Ok(Err(e)) if is_sftp_business_status_error(&e) => {
                return Err(format!("读取目录失败：{e}"));
            }
            Ok(Err(e)) => {
                evict_cached_sftp(conn, &sftp).await;
                if !fresh && attempt == 0 && conn.is_open() {
                    continue;
                }
                return Err(format!("读取目录失败：{e}"));
            }
            Err(_) => {
                evict_cached_sftp(conn, &sftp).await;
                return Err(format!(
                    "读取目录超时（{}ms），此请求已取消，请重试",
                    SFTP_OP_MS
                ));
            }
        };
        let mut out = Vec::new();
        for ent in entries {
            let name = ent.file_name();
            if name == "." || name == ".." {
                continue;
            }
            let meta = ent.metadata();
            let is_dir = if meta.is_dir() {
                true
            } else if meta.is_symlink() {
                let full_child_path = join_remote_path(dir_path, &name);
                match tokio::time::timeout(
                    Duration::from_millis(SFTP_SYMLINK_STAT_MS),
                    sftp.metadata(&full_child_path),
                )
                .await
                {
                    Ok(Ok(target_meta)) => target_meta.is_dir(),
                    _ => false,
                }
            } else {
                false
            };
            let size = meta.size.unwrap_or(0);
            out.push((name, is_dir, size));
        }
        out.sort_by(|a, b| b.1.cmp(&a.1).then_with(|| a.0.cmp(&b.0)));
        return Ok(out);
    }
    Err("读取目录失败：SFTP 会话不可用".into())
}

/// SFTP 流式读取文本文件预览（最多拉取 SFTP_READ_MAX_BYTES + 1 字节防大文件 OOM；前 8KB 二进制保护）。
pub async fn sftp_read(conn: &SshConnection, path: &str) -> Result<String, String> {
    for attempt in 0..2 {
        let (sftp, fresh) = get_or_init_sftp(conn, "SFTP 读取").await?;
        let open_res =
            tokio::time::timeout(Duration::from_millis(SFTP_OP_MS), sftp.open(path)).await;
        let mut file = match open_res {
            Ok(Ok(f)) => f,
            Ok(Err(e)) if is_sftp_business_status_error(&e) => {
                return Err(format!("读取失败：{e}"));
            }
            Ok(Err(e)) => {
                evict_cached_sftp(conn, &sftp).await;
                if !fresh && attempt == 0 && conn.is_open() {
                    continue;
                }
                return Err(format!("读取失败：{e}"));
            }
            Err(_) => {
                evict_cached_sftp(conn, &sftp).await;
                return Err(format!(
                    "读取文件超时（{}ms），此请求已取消，请重试",
                    SFTP_OP_MS
                ));
            }
        };
        let mut data = Vec::new();
        let read_res = tokio::time::timeout(
            Duration::from_millis(SFTP_OP_MS),
            (&mut file)
                .take(SFTP_READ_MAX_BYTES as u64 + 1)
                .read_to_end(&mut data),
        )
        .await;
        let _ = tokio::time::timeout(Duration::from_millis(LOCK_WAIT_MS), file.close()).await;
        match read_res {
            Ok(Ok(_)) => {
                let sniff_len = data.len().min(SFTP_BINARY_SNIFF_BYTES);
                if data[..sniff_len].contains(&0) {
                    return Ok(
                        "[二进制文件：检测到非文本内容（NUL 字节），不支持文本预览]".to_string(),
                    );
                }
                let truncated = data.len() > SFTP_READ_MAX_BYTES;
                let slice = if truncated {
                    &data[..SFTP_READ_MAX_BYTES]
                } else {
                    &data[..]
                };
                return Ok(decode_possibly_truncated_bytes(slice, truncated));
            }
            Ok(Err(e)) => {
                evict_cached_sftp(conn, &sftp).await;
                if !fresh && attempt == 0 && conn.is_open() {
                    continue;
                }
                return Err(format!("读取失败：{e}"));
            }
            Err(_) => {
                evict_cached_sftp(conn, &sftp).await;
                return Err(format!(
                    "读取文件超时（{}ms），此请求已取消，请重试",
                    SFTP_OP_MS
                ));
            }
        }
    }
    Err("读取失败：SFTP 会话不可用".into())
}

/// GBK/UTF-8 容错解码（远端 locale 探测简化：优先 UTF-8，失败回退 GBK）。
pub fn decode_bytes(data: &[u8]) -> String {
    decode_possibly_truncated_bytes(data, false)
}

fn decode_possibly_truncated_bytes(data: &[u8], truncated: bool) -> String {
    match std::str::from_utf8(data) {
        Ok(s) => s.to_string(),
        Err(err) if truncated && err.error_len().is_none() => {
            std::str::from_utf8(&data[..err.valid_up_to()])
                .unwrap_or_default()
                .to_string()
        }
        Err(_) => {
            let (decoded, _, _) = encoding_rs::GBK.decode(data);
            decoded.to_string()
        }
    }
}

#[cfg(test)]
pub(crate) mod sftp_fixture;
pub mod testserver;

#[cfg(test)]
mod timeout_tests {
    use super::*;

    #[tokio::test]
    async fn normal_sftp_reads_and_managed_transfer_use_real_subsystem() {
        let (port, _) = sftp_fixture::start(Duration::ZERO).await;
        let key = probe_host_key("127.0.0.1", port).await.unwrap();
        let auth = crate::commands::servers::HostAuth::Password {
            password: "smoke-pass".into(),
        };
        connect(
            "cr107-sftp",
            "127.0.0.1",
            port,
            "smoke",
            &auth,
            &key,
            "fixture",
        )
        .await
        .unwrap();
        let conn =
            get_connection("cr107-sftp", "smoke", "127.0.0.1", port, &key, "fixture").unwrap();
        let listing = sftp_list(&conn, "/srv/site").await.unwrap();
        assert_eq!(listing, vec![("readme.txt".to_string(), false, 12)]);
        assert_eq!(
            sftp_read(&conn, "/srv/site/readme.txt").await.unwrap(),
            "fixture body"
        );
        managed::upload(&conn, "/srv/site", "artifact.txt", b"upload payload")
            .await
            .unwrap();
        assert_eq!(
            managed::download(&conn, "/srv/site", "artifact.txt")
                .await
                .unwrap(),
            b"upload payload"
        );
        assert!(
            managed::upload(&conn, "/srv/site", "artifact.txt", b"overwrite")
                .await
                .is_err()
        );
        disconnect("cr107-sftp").await;
        assert!(
            sftp_read(&conn, "/srv/site/readme.txt").await.is_err(),
            "retained Arc must not issue new I/O after disconnect"
        );
    }

    #[tokio::test]
    async fn disconnect_during_authentication_prevents_late_registration() {
        let (port, attempts) = sftp_fixture::start(Duration::from_millis(250)).await;
        let key = probe_host_key("127.0.0.1", port).await.unwrap();
        let task = tokio::spawn(async move {
            let auth = crate::commands::servers::HostAuth::Password {
                password: "smoke-pass".into(),
            };
            connect(
                "cr107-race",
                "127.0.0.1",
                port,
                "smoke",
                &auth,
                &key,
                "fixture",
            )
            .await
        });
        tokio::time::timeout(Duration::from_secs(5), async {
            while attempts.load(Ordering::SeqCst) == 0 {
                tokio::task::yield_now().await;
            }
        })
        .await
        .unwrap();
        disconnect("cr107-race").await;
        assert!(task
            .await
            .unwrap()
            .unwrap_err()
            .contains("SSH_CONNECT_CANCELLED"));
        assert!(!is_connected("cr107-race"));
    }

    #[tokio::test]
    async fn untrusted_probe_and_changed_key_never_send_password() {
        let (port, attempts) = testserver::start_with_auth_counter().await.unwrap();
        let expected = probe_host_key("127.0.0.1", port).await.unwrap();
        assert_eq!(attempts.load(Ordering::SeqCst), 0, "公钥探测不得认证");
        let auth = crate::commands::servers::HostAuth::Password {
            password: "smoke-pass".into(),
        };
        assert!(connect(
            "cr107-key-mismatch",
            "127.0.0.1",
            port,
            "smoke",
            &auth,
            "SHA256:wrong-key",
            "r1"
        )
        .await
        .unwrap_err()
        .contains("SSH_HOST_KEY_CHANGED"));
        assert_eq!(
            attempts.load(Ordering::SeqCst),
            0,
            "变更公钥必须在发送密码前拒绝"
        );
        connect(
            "cr107-trusted",
            "127.0.0.1",
            port,
            "smoke",
            &auth,
            &expected,
            "r1",
        )
        .await
        .unwrap();
        assert_eq!(attempts.load(Ordering::SeqCst), 1);
        assert!(
            get_connection("cr107-trusted", "smoke", "127.0.0.1", port, &expected, "r2").is_none(),
            "撤销重信任后不能复用旧revision"
        );
        assert!(get_connection(
            "cr107-trusted",
            "another-user",
            "127.0.0.1",
            port,
            &expected,
            "r1"
        )
        .is_none());
        disconnect("cr107-trusted").await;
    }

    /// 锁被长期占用时必须按预算返回可读错误，而不是无限期等待（AC-STORY-035-CR068-02）。
    #[tokio::test]
    async fn lock_wait_times_out_with_stage_message() {
        let mutex = AsyncMutex::new(7u32);
        let held = mutex.lock().await;
        let started = std::time::Instant::now();
        let err = lock_with_timeout(&mutex, "终端", 50)
            .await
            .expect_err("占用期间应超时");
        assert!(err.contains("终端"), "{err}");
        assert!(err.contains("超过 50ms"), "{err}");
        assert!(
            started.elapsed() < Duration::from_secs(1),
            "超时预算未生效：{:?}",
            started.elapsed()
        );
        drop(held);
        let guard = lock_with_timeout(&mutex, "终端", 50)
            .await
            .expect("释放后应取得锁");
        assert_eq!(*guard, 7);
    }

    /// 端到端（仅本机测试 SSH 服务器）：长辅助 I/O 占住共享锁时，终端打开按预算失败；
    /// 释放后能真正开出交互 shell。不连接任何真实主机，也不读取真实凭据。
    #[tokio::test]
    async fn terminal_open_fails_fast_on_lock_wait_and_succeeds_after_release() {
        let run = async {
            let port = testserver::start().await.expect("启动本机测试 SSH 服务器");
            let host = "127.0.0.1";
            let user = "smoke";
            let host_id = "cr068-lock-wait-test";
            let expected = probe_host_key(host, port)
                .await
                .expect("仅读取本机夹具公钥");
            connect(
                host_id,
                host,
                port,
                user,
                &crate::commands::servers::HostAuth::Password {
                    password: "smoke-pass".to_string(),
                },
                &expected,
                "test-revision",
            )
            .await
            .expect("连接本机测试服务器");
            let conn = get_connection(host_id, user, host, port, &expected, "test-revision")
                .expect("取得连接");

            // 模拟辅助 I/O 长期占用共享句柄：终端打开必须在锁等待预算内失败并给出原因。
            let held = conn.handle.lock().await;
            let started = std::time::Instant::now();
            let err = open_terminal(&conn, host_id, 80, 24, |_| {}, |_| {})
                .await
                .expect_err("共享锁被占住时终端打开应超时失败");
            assert!(err.contains("终端") && err.contains("占用超过"), "{err}");
            assert!(
                started.elapsed() >= Duration::from_millis(2_000),
                "未等待锁等待预算：{:?}",
                started.elapsed()
            );
            assert!(
                started.elapsed() < Duration::from_secs(6),
                "未按预算失败：{:?}",
                started.elapsed()
            );
            drop(held);

            let term = open_terminal(&conn, host_id, 80, 24, |_| {}, |_| {})
                .await
                .expect("释放锁后终端应可打开");
            close_terminal(&term);
            disconnect(host_id).await;
        };
        tokio::time::timeout(Duration::from_secs(30), run)
            .await
            .expect("测试整体超时");
    }

    #[test]
    fn cr165_path_normalization_and_utf8_truncation_preserve_integrity() {
        assert_eq!(join_remote_path("/", "etc"), "/etc");
        assert_eq!(join_remote_path("///", "var"), "/var");
        assert_eq!(join_remote_path("/var/log/", "syslog"), "/var/log/syslog");
        assert_eq!(join_remote_path("/var/log", "nginx"), "/var/log/nginx");
        assert_eq!(normalize_remote_dir("/"), "/");
        assert_eq!(normalize_remote_dir("/etc/"), "/etc");

        // 在 UTF-8 多字节汉字中间截断时，必须安全退回到最后一个完整字符边界，不得误走 GBK 变乱码
        let text = "服务器日志正常输出";
        let raw = text.as_bytes();
        let cut = &raw[..raw.len() - 1];
        assert_eq!(
            decode_possibly_truncated_bytes(cut, true),
            "服务器日志正常输"
        );
    }
}
