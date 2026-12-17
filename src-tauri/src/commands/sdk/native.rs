//! CR-139-v3：只读兼容旧 MiMo 原生安装；新安装仅走官方 npm。
use super::managed::{self, JobError};
use serde::{Deserialize, Serialize};
use std::fs;
use std::path::{Path, PathBuf};
use std::time::Duration;
use tokio::sync::watch;

pub(super) const MIMO_VERSIONS: &[&str] = &["0.1.18", "0.1.17", "0.1.16"];
const NODE_VERSION: &str = "24.22.3";
const RECEIPT: &str = "nestcraft-native-v1.json";

fn node_arch() -> Result<(&'static str, &'static str), String> {
    match std::env::consts::ARCH {
        "x86_64" => Ok((
            "x64",
            "e612af99f626ab415ea225af6bce5c971feb448cb5cae250bb1c3fa50c5f7d9f",
        )),
        "aarch64" => Ok((
            "arm64",
            "b3cc74a295b39d4f273271e96f58c06dd2b35757ca12abec64c7d0598b434f14",
        )),
        _ => Err("nodePlatformUnsupported".into()),
    }
}

pub(super) fn managed_node_path(root: &Path) -> Result<PathBuf, String> {
    let (arch, _) = node_arch()?;
    path(root, Path::new(&format!("sdk-managed/runtime/node-{NODE_VERSION}-{arch}/node-v{NODE_VERSION}-win-{arch}/node.exe")), false)
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(deny_unknown_fields)]
pub(super) struct Install {
    pub executor_id: String,
    pub version: String,
    pub generation: String,
}

#[derive(Serialize, Deserialize)]
#[serde(deny_unknown_fields)]
struct Receipt {
    schema: u8,
    executor_id: String,
    version: String,
    generation: String,
    archive_hash: String,
    entry_hash: String,
}

fn archive(version: &str) -> Result<(&'static str, &'static str), String> {
    // 摘要取自 XiaomiMiMo/MiMo-Code 官方 GitHub release asset，FDS 字节实测相同。
    match (version, std::env::consts::ARCH) {
        ("0.1.18", "x86_64") => Ok((
            "x64-baseline",
            "72af676f2d5b51948230f67e77df8663fdbac27716a02b4249a89501d59bf895",
        )),
        ("0.1.17", "x86_64") => Ok((
            "x64-baseline",
            "b072958e8fddf7ae6d5e583486ae4ed33c039a862a1ee9add9d4c2925f6c3264",
        )),
        ("0.1.16", "x86_64") => Ok((
            "x64-baseline",
            "63bf987dbb06de8fb9c01024826df86b38b450a1a7c1e3be206bed385d3daf69",
        )),
        ("0.1.18", "aarch64") => Ok((
            "arm64",
            "185817ac3cc503b1bd52c0fa597f90b8595955af9fbfee828a14033ec42a0dea",
        )),
        ("0.1.17", "aarch64") => Ok((
            "arm64",
            "d8be2fd1e24435f2982bceacfa08e8dfe25a9cf66217e29d1521a5633e78e552",
        )),
        ("0.1.16", "aarch64") => Ok((
            "arm64",
            "3a22443ed9a8160d4ceff930c3d59ab182fdb6eac7e05f00f5a441ffbc3e132f",
        )),
        _ => Err("nativeReleaseUnavailable：该平台或版本没有已核对的官方运行包".into()),
    }
}

fn path(root: &Path, relative: &Path, create: bool) -> Result<PathBuf, String> {
    managed::checked_path(root, relative, create)
}

fn directory(root: &Path, value: &Install) -> Result<PathBuf, String> {
    if value.executor_id != "mimo"
        || !MIMO_VERSIONS.contains(&value.version.as_str())
        || value.generation.len() != 32
        || !value
            .generation
            .bytes()
            .all(|b| b.is_ascii_digit() || (b'a'..=b'f').contains(&b))
    {
        return Err("nativeRecordInvalid：受管运行包身份无效".into());
    }
    path(
        root,
        &PathBuf::from("sdk-managed/mimo/generations").join(&value.generation),
        false,
    )
}

fn read_receipt(directory: &Path) -> Result<Receipt, String> {
    let p = path(directory, Path::new(RECEIPT), false)?;
    let data = fs::read(p).map_err(|_| "nativeReceiptMissing")?;
    if data.len() > 64 * 1024 {
        return Err("nativeReceiptInvalid".into());
    }
    serde_json::from_slice(&data).map_err(|_| "nativeReceiptInvalid".into())
}

pub(super) fn entry(root: &Path, value: &Install) -> Result<PathBuf, String> {
    let dir = directory(root, value)?;
    let receipt = read_receipt(&dir)?;
    let (_, digest) = archive(&value.version)?;
    let entry = path(&dir, Path::new("mimo.exe"), false)?;
    if receipt.schema != 1
        || receipt.executor_id != value.executor_id
        || receipt.version != value.version
        || receipt.generation != value.generation
        || receipt.archive_hash != digest
        || managed::hash_file(&entry, 512 * 1024 * 1024)? != receipt.entry_hash
    {
        return Err("nativeEntryChanged：受管运行包身份或入口已改变，请重新安装".into());
    }
    Ok(entry)
}

pub(super) async fn probe_version(root: &Path, value: &Install) -> Result<String, String> {
    let program = entry(root, value)?;
    let parent = path(root, Path::new("sdk-managed/mimo/probes"), true)?;
    let name = uuid::Uuid::new_v4().simple().to_string();
    let dir = parent.join(&name);
    fs::create_dir(&dir).map_err(|_| "nativeProbeFailed")?;
    let (_sender, mut abort) = watch::channel(false);
    let output = managed::run_node(
        &program,
        &["--version".into()],
        &dir,
        &mut abort,
        Duration::from_secs(20),
        true,
    )
    .await;
    if !output.as_ref().is_err_and(managed::job_cleanup_unknown) {
        let _ = managed::remove_owned_directory(root, &parent, &name, &dir);
    }
    let output = output.map_err(|_| "nativeVersionFailed")?;
    if std::str::from_utf8(&output).ok().map(str::trim) != Some(value.version.as_str()) {
        return Err("nativeVersionMismatch".into());
    }
    Ok(value.version.clone())
}

pub(super) fn check_uninstall(root: &Path, value: &Install) -> Result<(), String> {
    let dir = directory(root, value)?;
    let receipt = read_receipt(&dir)?;
    if receipt.executor_id != value.executor_id
        || receipt.generation != value.generation
        || receipt.version != value.version
    {
        return Err("nativeOwnershipMismatch".into());
    }
    managed::validate_tree(&dir)
}

pub(super) fn uninstall(root: &Path, value: &Install) -> Result<(), String> {
    check_uninstall(root, value)?;
    let dir = directory(root, value)?;
    // 运行 lease 与外部 SDK 操作锁互斥；删除前仍重新核对绝对目标。
    if directory(root, value)? != dir {
        return Err("nativePathChanged".into());
    }
    managed::remove_owned_directory(
        root,
        dir.parent().ok_or("nativePathChanged")?,
        &value.generation,
        &dir,
    )
}

/// 兼容旧安装的既有应用 Node；新 npm 流程不再直接下载运行时。
pub(super) async fn ensure_node(
    root: &Path,
    _abort: &watch::Receiver<bool>,
) -> Result<(PathBuf, PathBuf), JobError> {
    let node = managed_node_path(root)?;
    let npm = path(
        node.parent().ok_or("nodeRuntimeMissing".to_string())?,
        Path::new("node_modules/npm/bin/npm-cli.js"),
        false,
    )?;
    Ok((node, npm))
}
