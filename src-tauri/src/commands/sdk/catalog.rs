//! CR-139 / FEAT-015 可信目录与实例检测。
use super::{managed, native, npm};
use crate::models::{now_ms, SdkState};
use rusqlite::{Connection, OptionalExtension};
use serde::{Deserialize, Serialize};
use sha2::{Digest, Sha256};
use std::path::{Path, PathBuf};
use tokio::io::{AsyncRead, AsyncReadExt};
use tokio::process::Command;

pub const CATALOG_VERSION: &str = "executor-catalog-v1";
const INSTANCE_SCHEMA: u32 = 1;
const VERSION_OUTPUT_LIMIT: usize = 16 * 1024;
const ENTRY_SIZE_LIMIT: u64 = 512 * 1024 * 1024;
const VERSION_TIMEOUT: std::time::Duration = std::time::Duration::from_secs(20);

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub enum ExecutorSurface {
    OrdinaryChat,
    Subagent,
    Task,
    Orchestration,
    Review,
}

#[derive(Debug, Clone, Copy, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct InstallChannel {
    pub kind: &'static str,
    pub package: Option<&'static str>,
    pub official_url: &'static str,
    pub pinned_version: Option<&'static str>,
    pub minimum_node: Option<&'static str>,
    pub prerelease: bool,
}

#[derive(Debug, Clone, Copy, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct VersionEvidence {
    pub range: &'static str,
    pub status: &'static str,
}

#[derive(Debug, Clone, Copy, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct ExecutorDescriptor {
    pub id: &'static str,
    pub display_name: &'static str,
    pub install_channels: &'static [InstallChannel],
    pub binary_candidates: &'static [&'static str],
    pub adapter_key: &'static str,
    pub supported_surfaces: &'static [ExecutorSurface],
    pub tested_version_ranges: &'static [VersionEvidence],
    #[serde(skip)]
    pub legacy: bool,
}

const ALL_SURFACES: &[ExecutorSurface] = &[
    ExecutorSurface::OrdinaryChat,
    ExecutorSurface::Subagent,
    ExecutorSurface::Task,
    ExecutorSurface::Orchestration,
    ExecutorSurface::Review,
];
const GROK_SURFACES: &[ExecutorSurface] = &[
    ExecutorSurface::OrdinaryChat,
    ExecutorSurface::Subagent,
    ExecutorSurface::Task,
    ExecutorSurface::Orchestration,
];
/// CR-176：平台主代理的 subagent 入口开放全部已启用执行器；其它受限入口仍不开放。
const CHAT_AND_SUBAGENT: &[ExecutorSurface] = &[
    ExecutorSurface::OrdinaryChat,
    ExecutorSurface::Subagent,
];

const fn npm_channel(package: &'static str, url: &'static str) -> InstallChannel {
    InstallChannel {
        kind: "managedNpm",
        package: Some(package),
        official_url: url,
        pinned_version: None,
        minimum_node: None,
        prerelease: false,
    }
}

pub static EXECUTORS: &[ExecutorDescriptor] = &[
    ExecutorDescriptor {
        id: "claude",
        display_name: "Claude Code",
        binary_candidates: &["claude"],
        adapter_key: "claude-stream-json",
        supported_surfaces: ALL_SURFACES,
        tested_version_ranges: &[],
        legacy: true,
        install_channels: &[npm_channel(
            "@anthropic-ai/claude-code",
            "https://docs.anthropic.com/en/docs/claude-code",
        )],
    },
    ExecutorDescriptor {
        id: "codex",
        display_name: "Codex",
        binary_candidates: &["codex"],
        adapter_key: "codex-app-server",
        supported_surfaces: ALL_SURFACES,
        tested_version_ranges: &[],
        legacy: true,
        install_channels: &[npm_channel(
            "@openai/codex",
            "https://github.com/openai/codex#readme",
        )],
    },
    ExecutorDescriptor {
        id: "grok",
        display_name: "Grok CLI",
        binary_candidates: &["grok"],
        adapter_key: "grok-acp",
        supported_surfaces: GROK_SURFACES,
        tested_version_ranges: &[],
        legacy: true,
        install_channels: &[npm_channel(
            "@xai-official/grok",
            "https://github.com/xai-org/grok-cli#readme",
        )],
    },
    ExecutorDescriptor {
        id: "mimo",
        display_name: "MiMo Code",
        binary_candidates: &["mimo"],
        adapter_key: "mimo-acp",
        supported_surfaces: CHAT_AND_SUBAGENT,
        tested_version_ranges: &[],
        legacy: false,
        install_channels: &[npm_channel(
            "@mimo-ai/cli",
            "https://github.com/XiaomiMiMo/MiMo-Code#readme",
        )],
    },
    ExecutorDescriptor {
        id: "kimi",
        display_name: "Kimi Code",
        binary_candidates: &["kimi"],
        adapter_key: "kimi-acp",
        supported_surfaces: CHAT_AND_SUBAGENT,
        tested_version_ranges: &[],
        legacy: false,
        install_channels: &[InstallChannel {
            kind: "managedNpm",
            package: Some("@moonshot-ai/kimi-code"),
            official_url: "https://github.com/MoonshotAI/kimi-code#readme",
            pinned_version: None,
            minimum_node: Some("22.19.0"),
            prerelease: false,
        }],
    },
    ExecutorDescriptor {
        id: "dsh",
        display_name: "DSH",
        binary_candidates: &["dsh"],
        adapter_key: "dsh-acp",
        supported_surfaces: CHAT_AND_SUBAGENT,
        tested_version_ranges: &[],
        legacy: false,
        install_channels: &[InstallChannel {
            kind: "managedNpm",
            package: Some(managed::DSH_PACKAGE),
            official_url: "https://github.com/deepseek-ai/deepseek-harness#readme",
            pinned_version: None,
            minimum_node: Some(managed::DSH_NODE_MIN),
            prerelease: true,
        }],
    },
];

pub fn executor_descriptor(id: &str) -> Option<&'static ExecutorDescriptor> {
    EXECUTORS.iter().find(|descriptor| descriptor.id == id)
}

pub fn is_legacy_executor(id: &str) -> bool {
    executor_descriptor(id).is_some_and(|descriptor| descriptor.legacy)
}

pub fn ensure_executor_surface(id: &str, surface: ExecutorSurface) -> Result<(), String> {
    let descriptor = executor_descriptor(id).ok_or_else(|| format!("UNKNOWN_EXECUTOR：{id}"))?;
    if !descriptor.supported_surfaces.contains(&surface) {
        return Err(format!(
            "EXECUTOR_SURFACE_UNSUPPORTED：{id} 不支持该执行入口"
        ));
    }
    Ok(())
}

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct ExecutorInstance {
    pub instance_id: String,
    pub executor_id: String,
    pub path: String,
    pub entry_kind: String,
    pub node_path: Option<String>,
    pub entry_hash: String,
    pub version: String,
    #[serde(default)]
    pub package_version: Option<String>,
    pub platform: String,
    pub arch: String,
    pub profile: String,
    pub configuration_scope: String,
    pub install_source: String,
    pub platform_owned: bool,
    pub checked_at: i64,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct DetectionAttempt {
    pub checked_at: i64,
    pub reason_code: Option<String>,
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct ExecutorReadiness {
    pub executor_id: String,
    pub instance_id: Option<String>,
    pub revision: u64,
    pub enabled: bool,
    pub install: String,
    pub adapter: String,
    pub auth: String,
    pub provider: String,
    pub reason_codes: Vec<String>,
    pub checked_at: Option<i64>,
    pub configured_path: Option<String>,
    pub node_ready: Option<bool>,
    pub node_reason: Option<String>,
    pub instance: Option<ExecutorInstance>,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub(super) struct InstanceRecord {
    pub schema_version: u32,
    pub executor_id: String,
    pub revision: u64,
    pub configured_path: Option<String>,
    pub last_success: Option<ExecutorInstance>,
    pub last_attempt: Option<DetectionAttempt>,
    pub managed_install: Option<managed::Install>,
    #[serde(default)]
    pub native_install: Option<native::Install>,
    #[serde(default)]
    pub npm_install: Option<npm::Install>,
    #[serde(default)]
    pub node_ready: Option<bool>,
    #[serde(default)]
    pub node_reason: Option<String>,
}

fn instance_key(id: &str) -> String {
    format!("executor.instance.v1.{id}")
}

pub(super) fn load_record(conn: &Connection, id: &str) -> Result<InstanceRecord, String> {
    executor_descriptor(id).ok_or("UNKNOWN_EXECUTOR")?;
    // 非 global scope，避免通用设置 IPC 可写入安装所有权和检测结论。
    let raw: Option<String> = conn
        .query_row(
            "SELECT value FROM setting_default WHERE scope='executor-sdk' AND key=?1",
            [instance_key(id)],
            |row| row.get(0),
        )
        .optional()
        .map_err(|error| error.to_string())?
        .flatten();
    let Some(raw) = raw else {
        return Ok(InstanceRecord {
            schema_version: INSTANCE_SCHEMA,
            executor_id: id.into(),
            revision: 0,
            configured_path: None,
            last_success: None,
            last_attempt: None,
            managed_install: None,
            native_install: None,
            npm_install: None,
            node_ready: None,
            node_reason: None,
        });
    };
    let mut record: InstanceRecord =
        serde_json::from_str(&raw).map_err(|_| "EXECUTOR_CACHE_INVALID")?;
    // CR-162：历史版本可能把 Windows verbatim 路径（\\?\ / //?/）写进缓存；
    // 读时清洗，老数据无需重新检测即可正确显示。
    if let Some(configured) = record.configured_path.as_mut() {
        *configured = crate::util::normalize_display_path_str(configured);
    }
    if let Some(instance) = record.last_success.as_mut() {
        instance.path = crate::util::normalize_display_path_str(&instance.path);
        if let Some(node_path) = instance.node_path.as_mut() {
            *node_path = crate::util::normalize_display_path_str(node_path);
        }
    }
    if record.schema_version != INSTANCE_SCHEMA
        || record.executor_id != id
        || record
            .last_success
            .as_ref()
            .is_some_and(|instance| instance.executor_id != id || instance.instance_id.is_empty())
        || (id != "dsh" && record.managed_install.is_some())
        || record
            .native_install
            .as_ref()
            .is_some_and(|install| !matches!(id, "mimo" | "zcode") || install.executor_id != id)
        || record
            .npm_install
            .as_ref()
            .is_some_and(|install| !npm::IDS.contains(&id) || install.executor_id != id)
        || [
            record.managed_install.is_some(),
            record.native_install.is_some(),
            record.npm_install.is_some(),
        ]
        .iter()
        .filter(|v| **v)
        .count()
            > 1
    {
        return Err("EXECUTOR_CACHE_INVALID".into());
    }
    Ok(record)
}

pub(super) fn save_record(conn: &Connection, record: &InstanceRecord) -> Result<(), String> {
    let value = serde_json::to_string(record).map_err(|error| error.to_string())?;
    conn.execute(
        "INSERT INTO setting_default(scope,key,value,updatedAt) VALUES('executor-sdk',?1,?2,?3) \
        ON CONFLICT(scope,key) DO UPDATE SET value=excluded.value, updatedAt=excluded.updatedAt",
        rusqlite::params![instance_key(&record.executor_id), value, now_ms()],
    )
    .map_err(|error| error.to_string())?;
    Ok(())
}

pub(super) fn project_state(
    conn: &Connection,
    record: &InstanceRecord,
) -> Result<SdkState, String> {
    let enabled = conn
        .query_row(
            "SELECT enabled FROM cli_sdk WHERE id=?1",
            [&record.executor_id],
            |row| row.get::<_, bool>(0),
        )
        .optional()
        .map_err(|error| error.to_string())?
        .unwrap_or(false);
    let descriptor = executor_descriptor(&record.executor_id).ok_or("UNKNOWN_EXECUTOR")?;
    let failure = record
        .last_attempt
        .as_ref()
        .and_then(|attempt| attempt.reason_code.as_deref());
    let install_state = if record.last_success.is_some() {
        "installed"
    } else if failure.is_some_and(|failure| failure != "entryMissing") {
        "error"
    } else {
        "not-installed"
    };
    Ok(SdkState {
        id: record.executor_id.clone(),
        package: descriptor
            .install_channels
            .iter()
            .find_map(|channel| channel.package)
            .unwrap_or("")
            .into(),
        enabled,
        install_state: install_state.into(),
        version: record.last_success.as_ref().map(|instance| {
            instance
                .package_version
                .clone()
                .unwrap_or_else(|| instance.version.clone())
        }),
        path: record
            .last_success
            .as_ref()
            .map(|instance| instance.path.clone()),
    })
}

pub fn executor_readiness(conn: &Connection, id: &str) -> Result<ExecutorReadiness, String> {
    executor_descriptor(id).ok_or("UNKNOWN_EXECUTOR")?;
    let mut reasons = vec![];
    if is_legacy_executor(id) {
        let state = conn
            .query_row(
                "SELECT enabled,installState FROM cli_sdk WHERE id=?1",
                [id],
                |row| Ok((row.get::<_, bool>(0)?, row.get::<_, String>(1)?)),
            )
            .optional()
            .map_err(|error| error.to_string())?;
        let (enabled, installed) = state
            .map(|(enabled, state)| (enabled, state == "installed"))
            .unwrap_or((false, false));
        if !enabled {
            reasons.push("disabled".into());
        }
        if !installed {
            reasons.push("notInstalled".into());
        }
        return Ok(ExecutorReadiness {
            executor_id: id.into(),
            instance_id: None,
            revision: 0,
            enabled,
            install: if installed { "detected" } else { "missing" }.into(),
            adapter: "verified".into(),
            auth: "unknown".into(),
            provider: "unknown".into(),
            reason_codes: reasons,
            checked_at: None,
            configured_path: None,
            node_ready: None,
            node_reason: None,
            instance: None,
        });
    }
    let record = load_record(conn, id)?;
    let state = project_state(conn, &record)?;
    let checked_at = record
        .last_attempt
        .as_ref()
        .map(|attempt| attempt.checked_at);
    let failure = record
        .last_attempt
        .as_ref()
        .and_then(|attempt| attempt.reason_code.as_deref());
    if !state.enabled {
        reasons.push("disabled".into());
    }
    if let Some(failure) = failure {
        reasons.push(failure.into());
    }
    if record.last_success.is_none() {
        reasons.push("notInstalled".into());
    }
    let supported = record.last_success.as_ref().is_some_and(|instance| {
        crate::commands::external_chat::driver::supports_release(id, &instance.version)
    });
    if !supported {
        reasons.push("adapterUnverified".into());
    }
    reasons.extend(["authUnverified".into(), "providerUnverified".into()]);
    let install = match (failure, record.last_success.is_some()) {
        (Some("entryMissing"), false) | (None, false) => "missing",
        (Some(_), _) => "invalid",
        (None, true) => "detected",
    };
    Ok(ExecutorReadiness {
        executor_id: id.into(),
        instance_id: record
            .last_success
            .as_ref()
            .map(|instance| instance.instance_id.clone()),
        revision: record.revision,
        enabled: state.enabled,
        install: install.into(),
        adapter: if supported { "verified" } else { "unverified" }.into(),
        auth: "unknown".into(),
        provider: "unknown".into(),
        reason_codes: reasons,
        checked_at,
        configured_path: record.configured_path,
        node_ready: record.node_ready,
        node_reason: record.node_reason,
        instance: record.last_success,
    })
}

fn canonical_entry(path: &Path) -> Result<PathBuf, String> {
    if !path.is_absolute() {
        return Err("entryNotAbsolute".into());
    }
    let path = std::fs::canonicalize(path).map_err(|_| "entryMissing")?;
    let metadata = std::fs::metadata(&path).map_err(|_| "entryMissing")?;
    if !metadata.is_file() || metadata.len() == 0 || metadata.len() > ENTRY_SIZE_LIMIT {
        return Err("entryInvalid".into());
    }
    #[cfg(windows)]
    if !matches!(
        path.extension()
            .and_then(|value| value.to_str())
            .map(str::to_ascii_lowercase)
            .as_deref(),
        Some("exe" | "cmd" | "bat" | "com")
    ) {
        return Err("entryTypeUnsupported".into());
    }
    Ok(path)
}

fn digest_entry(path: &Path) -> Result<String, String> {
    use std::io::Read;
    let mut file = std::fs::File::open(path).map_err(|_| "entryUnreadable")?;
    let mut hash = Sha256::new();
    let mut buffer = [0; 64 * 1024];
    let mut total = 0;
    loop {
        let size = file.read(&mut buffer).map_err(|_| "entryUnreadable")?;
        if size == 0 {
            break;
        }
        total += size as u64;
        if total > ENTRY_SIZE_LIMIT {
            return Err("entryInvalid".into());
        }
        hash.update(&buffer[..size]);
    }
    Ok(format!("{:x}", hash.finalize()))
}

async fn fingerprint(path: PathBuf) -> Result<String, String> {
    tokio::task::spawn_blocking(move || digest_entry(&path))
        .await
        .map_err(|_| "entryUnreadable")?
}

async fn limited_read(reader: impl AsyncRead + Unpin) -> Result<Vec<u8>, String> {
    let mut bytes = vec![];
    reader
        .take((VERSION_OUTPUT_LIMIT + 1) as u64)
        .read_to_end(&mut bytes)
        .await
        .map_err(|_| "versionReadFailed")?;
    if bytes.len() > VERSION_OUTPUT_LIMIT {
        return Err("versionOutputTooLarge".into());
    }
    Ok(bytes)
}

async fn version_probe(program: &Path) -> Result<String, String> {
    let mut command = Command::new(program);
    command
        .arg("--version")
        .stdin(std::process::Stdio::null())
        .stdout(std::process::Stdio::piped())
        .stderr(std::process::Stdio::piped())
        .kill_on_drop(true);
    super::spawn_cmd(&mut command);
    #[cfg(windows)]
    command.creation_flags(0x08000000 | 0x00000004); // CREATE_NO_WINDOW | CREATE_SUSPENDED
    let mut child = command.spawn().map_err(|_| "versionSpawnFailed")?;
    #[cfg(windows)]
    let mut process_tree = {
        let tree =
            managed::ProcessTree::attach(&child).map_err(|_| "versionProcessAttachFailed")?;
        tree.resume(&child)
            .map_err(|_| "versionProcessResumeFailed")?;
        tree
    };
    let stdout = child.stdout.take().ok_or("versionReadFailed")?;
    let stderr = child.stderr.take().ok_or("versionReadFailed")?;
    let result = tokio::time::timeout(VERSION_TIMEOUT, async {
        let (status, output, errors) = tokio::try_join!(
            async {
                child
                    .wait()
                    .await
                    .map_err(|_| "versionWaitFailed".to_string())
            },
            limited_read(stdout),
            limited_read(stderr)
        )?;
        if !status.success() {
            return Err("versionCommandFailed".into());
        }
        let bytes = if output.iter().any(|value| !value.is_ascii_whitespace()) {
            output
        } else {
            errors
        };
        let text = String::from_utf8(bytes).map_err(|_| "versionEncodingUnsupported")?;
        parse_version(&text).ok_or_else(|| "versionUnknown".into())
    })
    .await;
    #[cfg(windows)]
    process_tree
        .stop()
        .await
        .map_err(|_| "versionCleanupUnconfirmed")?;
    match result {
        Ok(Ok(version)) => Ok(version),
        error => {
            let _ = child.start_kill();
            let _ = tokio::time::timeout(std::time::Duration::from_secs(1), child.wait()).await;
            match error {
                Ok(Err(error)) => Err(error),
                _ => Err("versionTimeout".into()),
            }
        }
    }
}

fn reason_code(error: String) -> String {
    error
        .split('：')
        .next()
        .filter(|reason| {
            !reason.is_empty()
                && reason.len() <= 64
                && reason.chars().all(|ch| ch.is_ascii_alphanumeric())
        })
        .unwrap_or("managedEntryInvalid")
        .to_string()
}

fn parse_version(text: &str) -> Option<String> {
    static VERSION: std::sync::OnceLock<regex::Regex> = std::sync::OnceLock::new();
    let regex = VERSION.get_or_init(|| regex::Regex::new(
        r"(?i)^(?:(?:mimo(?: code)?|kimi(?: code)?|zcode(?:[- ]cli)?|dsh|deepseek harness)(?:\s+version)?[\s:]+)?v?([0-9]+\.[0-9]+\.[0-9]+(?:-[0-9A-Za-z.-]+)?(?:\+[0-9A-Za-z.-]+)?)$",
    ).expect("fixed version output expression"));
    text.lines().find_map(|line| {
        regex
            .captures(line.trim())
            .map(|value| value[1].to_string())
    })
}

#[cfg(windows)]
fn command_on_path(binary: &str) -> Option<PathBuf> {
    let path = PathBuf::from(crate::util::resolve_command(binary));
    path.is_absolute().then_some(path)
}

#[cfg(not(windows))]
fn command_on_path(binary: &str) -> Option<PathBuf> {
    std::env::split_paths(&std::env::var_os("PATH")?)
        .filter(|part| part.is_absolute())
        .map(|part| part.join(binary))
        .find(|candidate| candidate.is_file())
}

pub(super) async fn detect_record(mut record: InstanceRecord, root: &Path) -> InstanceRecord {
    if npm::IDS.contains(&record.executor_id.as_str()) {
        let (_sender, mut abort) = tokio::sync::watch::channel(false);
        let checked = npm::node(root, &record.executor_id, &mut abort).await;
        record.node_ready = Some(checked.is_ok());
        record.node_reason = checked.err().map(|_| {
            let min = npm::package(&record.executor_id)
                .map(|p| p.3)
                .unwrap_or((0, 0, 0));
            format!(
                "要求 Node.js ≥ {}.{}.{}；请更新 Node 后重新检测。",
                min.0, min.1, min.2
            )
        });
    }
    let reason_code = match detect_instance(&record, root).await {
        Ok(instance) => {
            if record.last_success.as_ref().map(|old| &old.instance_id)
                != Some(&instance.instance_id)
            {
                record.revision = record.revision.saturating_add(1);
            }
            record.last_success = Some(instance);
            None
        }
        Err(error) => Some(error),
    };
    record.last_attempt = Some(DetectionAttempt {
        checked_at: now_ms(),
        reason_code,
    });
    record
}

async fn detect_instance(record: &InstanceRecord, root: &Path) -> Result<ExecutorInstance, String> {
    let descriptor = executor_descriptor(&record.executor_id).ok_or("unknownExecutor")?;
    let active_install = record
        .managed_install
        .as_ref()
        .filter(|_| record.configured_path.is_none());
    let native_install = record
        .native_install
        .as_ref()
        .filter(|_| record.configured_path.is_none());
    let npm_install = record
        .npm_install
        .as_ref()
        .filter(|_| record.configured_path.is_none());
    let (program, script, source) = if let Some(install) = npm_install {
        let entry = npm::entry(root, install).map_err(reason_code)?;
        if entry.node.is_some() {
            (entry.program, Some(entry.entry), "platformManaged")
        } else {
            (entry.program, None, "platformManaged")
        }
    } else if let Some(install) = native_install {
        (
            native::entry(root, install).map_err(reason_code)?,
            None,
            "platformManaged",
        )
    } else if let Some(install) = active_install {
        let root = root.to_path_buf();
        let install = install.clone();
        let entry = tokio::task::spawn_blocking(move || managed::entry(&root, &install))
            .await
            .map_err(|_| "managedEntryInvalid")?
            .map_err(reason_code)?;
        (entry.node, Some(entry.script), "platformManaged")
    } else {
        let path = record
            .configured_path
            .as_ref()
            .map(PathBuf::from)
            .or_else(|| {
                descriptor
                    .binary_candidates
                    .iter()
                    .find_map(|binary| command_on_path(binary))
            })
            .ok_or("entryMissing")?;
        (canonical_entry(&path)?, None, "userManaged")
    };
    let entry = script.as_ref().unwrap_or(&program);
    let hash = fingerprint(entry.clone()).await?;
    let version = if let Some(install) = npm_install {
        npm::probe_version(root, install)
            .await
            .map_err(reason_code)?
    } else if let Some(install) = native_install {
        native::probe_version(root, install)
            .await
            .map_err(reason_code)?
    } else if let Some(install) = active_install {
        managed::probe_version(root, install)
            .await
            .map_err(reason_code)?
    } else {
        version_probe(&program).await?
    };
    if source == "platformManaged"
        && active_install.is_some_and(|install| version != install.version)
    {
        return Err("managedVersionMismatch".into());
    }
    if hash != fingerprint(entry.clone()).await? {
        return Err("entryChangedDuringDetection".into());
    }
    // CR-162：展示和持久化路径必须是普通绝对路径，不得带 \\?\ 或 //?/ 前缀。
    let path = crate::util::normalize_display_path_str(
        entry.to_str().ok_or("entryEncodingUnsupported")?,
    );
    let node_path = if script.is_some() {
        Some(crate::util::normalize_display_path_str(
            program.to_str().ok_or("entryEncodingUnsupported")?,
        ))
    } else {
        None
    };
    let mut identity = Sha256::new();
    let profile = if record.executor_id == "dsh" {
        "acp"
    } else {
        "native"
    };
    for part in [
        record.executor_id.as_str(),
        &path,
        &hash,
        &version,
        std::env::consts::OS,
        std::env::consts::ARCH,
        profile,
        source,
        node_path.as_deref().unwrap_or(""),
    ] {
        identity.update(part.as_bytes());
        identity.update([0]);
    }
    Ok(ExecutorInstance {
        instance_id: format!("instance-{:x}", identity.finalize()),
        executor_id: record.executor_id.clone(),
        path,
        entry_kind: if script.is_some() {
            "nodeScript"
        } else {
            "native"
        }
        .into(),
        node_path,
        entry_hash: hash,
        version,
        package_version: native_install.map(|install| install.version.clone()),
        platform: std::env::consts::OS.into(),
        arch: std::env::consts::ARCH.into(),
        profile: profile.into(),
        configuration_scope: "native".into(),
        install_source: source.into(),
        platform_owned: source == "platformManaged",
        checked_at: now_ms(),
    })
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn catalog_separates_install_channel_identity_and_unverified_surfaces() {
        let ids: std::collections::BTreeSet<_> = EXECUTORS.iter().map(|row| row.id).collect();
        assert_eq!(ids.len(), 6);
        for id in ["mimo", "kimi", "dsh"] {
            let descriptor = executor_descriptor(id).unwrap();
            assert!(descriptor.tested_version_ranges.is_empty());
            assert!(ensure_executor_surface(id, ExecutorSurface::Subagent).is_ok());
            for surface in [
                ExecutorSurface::Task,
                ExecutorSurface::Orchestration,
                ExecutorSurface::Review,
            ] {
                assert!(ensure_executor_surface(id, surface).is_err());
            }
        }
        assert_eq!(
            executor_descriptor("mimo").unwrap().install_channels[0].kind,
            "managedNpm"
        );
        assert!(executor_descriptor("mimo").unwrap().install_channels[0]
            .package
            .is_some());
        let value = serde_json::to_value(EXECUTORS).unwrap();
        assert_eq!(value[5]["installChannels"][0]["prerelease"], true);
        assert_eq!(
            value[5]["installChannels"][0]["pinnedVersion"],
            serde_json::Value::Null
        );
    }

    #[test]
    fn corrupt_or_unknown_schema_fails_closed_and_saved_enable_is_preserved() {
        let conn = Connection::open_in_memory().unwrap();
        conn.execute_batch("CREATE TABLE setting_default(scope TEXT,key TEXT,value TEXT,updatedAt INTEGER,PRIMARY KEY(scope,key));
            CREATE TABLE cli_sdk(id TEXT PRIMARY KEY,enabled INTEGER,installState TEXT);
            INSERT INTO cli_sdk VALUES('kimi',0,'unknown');").unwrap();
        let record = load_record(&conn, "kimi").unwrap();
        save_record(&conn, &record).unwrap();
        assert!(
            !project_state(&conn, &load_record(&conn, "kimi").unwrap())
                .unwrap()
                .enabled
        );
        let readiness = executor_readiness(&conn, "kimi").unwrap();
        assert_eq!(readiness.adapter, "unverified");
        assert_eq!(readiness.auth, "unknown");
        assert_eq!(readiness.provider, "unknown");
        conn.execute("UPDATE setting_default SET value='{}'", [])
            .unwrap();
        assert!(load_record(&conn, "kimi").is_err());
    }

    #[cfg(windows)]
    #[tokio::test]
    async fn external_probe_calls_only_version_and_retains_last_success_after_failure() {
        let root = std::env::temp_dir().join(crate::models::new_id("cr138 version fixture"));
        std::fs::create_dir(&root).unwrap();
        let program = root.join("mimo official.cmd");
        std::fs::write(&program, "@echo off\r\nif not \"%~1\"==\"--version\" exit /b 7\r\nif not \"%~2\"==\"\" exit /b 8\r\necho mimo 0.1.18\r\n").unwrap();
        let record = InstanceRecord {
            schema_version: INSTANCE_SCHEMA,
            executor_id: "mimo".into(),
            revision: 0,
            configured_path: Some(program.to_string_lossy().into_owned()),
            last_success: None,
            last_attempt: None,
            managed_install: None,
            native_install: None,
            npm_install: None,
            node_ready: None,
            node_reason: None,
        };
        let record = detect_record(record, &root).await;
        let first = record
            .last_success
            .as_ref()
            .expect("version fixture must be detected")
            .clone();
        assert_eq!(first.version, "0.1.18");
        assert_eq!(record.revision, 1);
        assert!(record.last_attempt.as_ref().unwrap().reason_code.is_none());
        assert_eq!(std::fs::read_dir(&root).unwrap().count(), 1);
        std::fs::write(&program, "@echo off\r\necho current build unknown\r\n").unwrap();
        let record = detect_record(record, &root).await;
        assert_eq!(record.last_success.as_ref(), Some(&first));
        assert_eq!(
            record.last_attempt.unwrap().reason_code.as_deref(),
            Some("versionUnknown")
        );
        std::fs::remove_file(program).unwrap();
        std::fs::remove_dir(root).unwrap();
    }

    #[test]
    fn version_parser_rejects_arbitrary_exit_zero_output_and_preserves_prerelease() {
        assert_eq!(parse_version("v0.2.2-rc.5\n"), Some("0.2.2-rc.5".into()));
        assert_eq!(parse_version("mimo 0.1.18\n"), Some("0.1.18".into()));
        assert_eq!(
            parse_version("authentication required; node 24.9.0 suggested"),
            None
        );
        assert_eq!(parse_version("ZCode CLI v0.1.0"), Some("0.1.0".into()));
        assert_eq!(parse_version(""), None);
    }
}
