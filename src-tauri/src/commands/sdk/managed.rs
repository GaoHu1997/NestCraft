//! CR-139 / FEAT-015：DSH 固定预发布版的受管安装。
//!
//! 父模块负责显式预发布选择、单实例互斥、运行租约和数据库指针的原子发布。
//! 此模块不修改旧代次、用户 home、认证或历史，也不据安装成功开放会话。

use serde::{Deserialize, Serialize};
use sha2::{Digest, Sha256};
use std::ffi::OsString;
use std::fs::{self, File};
use std::io::Read;
use std::path::{Component, Path, PathBuf};
use std::process::Stdio;
use std::time::Duration;
use tokio::io::AsyncReadExt;
use tokio::process::Command;
use tokio::sync::watch;

pub(super) const DSH_PACKAGE: &str = "@deepseek-ai/dsh";
pub(super) const DSH_VERSION: &str = "0.2.2-rc.5";
pub(super) const DSH_NODE_MIN: &str = "24.9.0";
pub(super) const DSH_VERSIONS: &[&str] = &["0.2.2-rc.5", "0.2.2-rc.4", "0.2.2-rc.3"];
fn dsh_integrity(version: &str) -> Result<&'static str, String> {
    match version {
        "0.2.2-rc.5" => Ok(DSH_INTEGRITY),
        "0.2.2-rc.4" => Ok("sha512-DRJaTWIk4ObkDOHxld+XjFgHdKzX5UApE7PjzE/Espy44m1fT4pY7LRJCMDCFD+ArIJ+Gwl1FL9g1/UlMwNvpw=="),
        "0.2.2-rc.3" => Ok("sha512-S+4oUYVKWuc1SCMMp1mpUa2llxVy0o9gIgp7TDg/Ea7PuvXVkAfnykqSH1/oDXVB+y5VzEm0QIJulo1LIB3qRg=="),
        _ => Err("managedVersionUnsupported：该 DSH 版本尚无受管安装合同".into()),
    }
}
const DSH_INTEGRITY: &str = "sha512-cNbp12tLYLUTXaVli7zwwMjzmmEVCD1PRldg4oKtXM4+lFYckcaliMS2PU/FoThB4iAN/fKOSID0nrtRZU4Gjw==";
const RECEIPT: &str = "nestcraft-install-v1.json";
const CORE: &str = "node_modules/@deepseek-ai/dsh";
const CORE_SCRIPT: &str = "node_modules/@deepseek-ai/dsh/lib/bin.js";

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(deny_unknown_fields)]
pub(super) struct Install {
    pub generation: String,
    pub version: String,
}

#[derive(Debug)]
pub(super) struct Entry {
    pub node: PathBuf,
    pub script: PathBuf,
}

#[derive(Debug)]
pub(super) enum JobError {
    Failed(String),
    Cancelled,
    Timeout,
}

impl From<String> for JobError {
    fn from(value: String) -> Self {
        Self::Failed(value)
    }
}

#[derive(Serialize, Deserialize)]
#[serde(deny_unknown_fields)]
struct Receipt {
    schema: u8,
    package: String,
    version: String,
    generation: String,
    node: PathBuf,
    node_hash: String,
    script_hash: String,
    lock_hash: String,
}

fn io_error(_: std::io::Error) -> String {
    // 不将外部输出、npm 配置、用户路径或环境变量拼入任务日志。
    "managedFilesystemError：受管文件不可访问".into()
}

fn is_link(metadata: &fs::Metadata) -> bool {
    #[cfg(windows)]
    {
        use std::os::windows::fs::MetadataExt;
        if metadata.file_attributes() & 0x400 != 0 {
            return true;
        }
    }
    metadata.file_type().is_symlink()
}

/// 逐组件检查，拒绝符号链接和 Windows junction/reparse point。
pub(super) fn checked_path(
    root: &Path,
    relative: &Path,
    create_dirs: bool,
) -> Result<PathBuf, String> {
    let root = root.canonicalize().map_err(io_error)?;
    if !root.is_dir() {
        return Err("managedRootInvalid：数据根不是目录".into());
    }
    let mut current = root.clone();
    for component in relative.components() {
        let Component::Normal(name) = component else {
            return Err("managedPathInvalid：拒绝非受管相对路径".into());
        };
        current.push(name);
        if create_dirs {
            match fs::create_dir(&current) {
                Ok(()) => {}
                Err(error) if error.kind() == std::io::ErrorKind::AlreadyExists => {}
                Err(error) => return Err(io_error(error)),
            }
        }
        let metadata = fs::symlink_metadata(&current).map_err(io_error)?;
        if is_link(&metadata) || (create_dirs && !metadata.is_dir()) {
            return Err("managedPathRedirected：受管目录包含重定向".into());
        }
        let canonical = current.canonicalize().map_err(io_error)?;
        if !canonical.starts_with(&root) || canonical != current {
            return Err("managedPathEscaped：受管文件越界".into());
        }
    }
    Ok(current)
}

fn generations(root: &Path, create: bool) -> Result<PathBuf, String> {
    checked_path(root, Path::new("sdk-managed/dsh/generations"), create)
}

fn validate_install(value: &Install) -> Result<(), String> {
    if !DSH_VERSIONS.contains(&value.version.as_str())
        || value.generation.len() != 32
        || !value
            .generation
            .bytes()
            .all(|byte| byte.is_ascii_digit() || (b'a'..=b'f').contains(&byte))
    {
        return Err("managedRecordInvalid：安装记录不属于固定 DSH 版本".into());
    }
    Ok(())
}

fn generation_path(root: &Path, install: &Install) -> Result<PathBuf, String> {
    validate_install(install)?;
    let parent = generations(root, false)?;
    checked_path(&parent, Path::new(&install.generation), false)
}

fn checked_file(root: &Path, relative: &str) -> Result<PathBuf, String> {
    let path = checked_path(root, Path::new(relative), false)?;
    if !path.is_file() {
        return Err("managedFileInvalid：受管文件类型不符".into());
    }
    Ok(path)
}

pub(super) fn hash_file(path: &Path, max_bytes: u64) -> Result<String, String> {
    let mut file = File::open(path).map_err(io_error)?;
    if file.metadata().map_err(io_error)?.len() > max_bytes {
        return Err("managedFileTooLarge：受管文件超过校验上限".into());
    }
    let mut digest = Sha256::new();
    let mut read = 0u64;
    let mut bytes = [0u8; 32 * 1024];
    loop {
        let count = file.read(&mut bytes).map_err(io_error)?;
        if count == 0 {
            break;
        }
        read += count as u64;
        if read > max_bytes {
            return Err("managedFileTooLarge：受管文件超过校验上限".into());
        }
        digest.update(&bytes[..count]);
    }
    Ok(format!("{:x}", digest.finalize()))
}

fn read_json<T: serde::de::DeserializeOwned>(path: &Path, limit: u64) -> Result<T, String> {
    let file = File::open(path).map_err(io_error)?;
    if file.metadata().map_err(io_error)?.len() > limit {
        return Err("managedMetadataTooLarge：安装元数据超过上限".into());
    }
    let mut bytes = Vec::new();
    file.take(limit + 1)
        .read_to_end(&mut bytes)
        .map_err(io_error)?;
    if bytes.len() as u64 > limit {
        return Err("managedMetadataTooLarge：安装元数据超过上限".into());
    }
    serde_json::from_slice(&bytes).map_err(|_| "managedMetadataInvalid：安装元数据不合法".into())
}

fn validate_package(directory: &Path, version: &str) -> Result<(), String> {
    let manifest: serde_json::Value = read_json(
        &checked_file(directory, &format!("{CORE}/package.json"))?,
        2 * 1024 * 1024,
    )?;
    let bin = manifest.get("bin");
    if manifest["name"] != DSH_PACKAGE
        || manifest["version"] != version
        || !(bin.and_then(|value| value.as_str()) == Some("lib/bin.js")
            || bin
                .and_then(|value| value.get("dsh"))
                .and_then(|value| value.as_str())
                == Some("lib/bin.js"))
    {
        return Err("managedPackageMismatch：DSH 包身份或入口与固定发行不符".into());
    }
    for section in ["dependencies", "optionalDependencies"] {
        if let Some(dependencies) = manifest[section].as_object() {
            for (name, dependency_version) in dependencies {
                if name.starts_with("@deepseek-ai/dsh")
                    && dependency_version.as_str() != Some(version)
                {
                    return Err("managedDependencyMismatch：DSH 依赖未固定为同版".into());
                }
            }
        }
    }
    let lock: serde_json::Value = read_json(
        &checked_file(directory, "package-lock.json")?,
        16 * 1024 * 1024,
    )?;
    if !matches!(lock["lockfileVersion"].as_u64(), Some(2 | 3))
        || lock["packages"][""]["dependencies"][DSH_PACKAGE] != version
        || lock["packages"][CORE]["version"] != version
        || lock["packages"][CORE]["integrity"] != dsh_integrity(version)?
    {
        return Err("managedIntegrityMismatch：DSH 锁版或发行完整性不符".into());
    }
    let packages = lock["packages"]
        .as_object()
        .ok_or("managedLockInvalid：安装锁文件缺少包目录")?;
    for (name, package) in packages {
        if name.is_empty() {
            continue;
        }
        if !package["resolved"]
            .as_str()
            .is_some_and(|url| url.starts_with("https://registry.npmjs.org/"))
        {
            return Err("managedSourceMismatch：安装包含非官方注册表来源".into());
        }
        if name
            .rsplit("node_modules/")
            .next()
            .is_some_and(|name| name.starts_with("@deepseek-ai/dsh"))
            && package["version"] != version
        {
            return Err("managedDependencyMismatch：DSH 锁文件含不同版依赖".into());
        }
        let relative_manifest = format!("{name}/package.json");
        let package_manifest = checked_file(directory, &relative_manifest);
        if package["optional"] == true && package_manifest.is_err() {
            continue;
        }
        let installed: serde_json::Value = read_json(&package_manifest?, 2 * 1024 * 1024)?;
        if installed["version"] != package["version"] {
            return Err("managedDependencyMismatch：依赖磁盘清单与锁文件不符".into());
        }
        validate_required_dependencies(directory, packages, name, &installed, version)?;
    }
    checked_file(directory, CORE_SCRIPT)?;
    Ok(())
}

fn validate_required_dependencies(
    directory: &Path,
    packages: &serde_json::Map<String, serde_json::Value>,
    owner: &str,
    manifest: &serde_json::Value,
    version: &str,
) -> Result<(), String> {
    let Some(dependencies) = manifest["dependencies"].as_object() else {
        return Ok(());
    };
    for name in dependencies.keys() {
        if manifest["optionalDependencies"].get(name).is_some() {
            continue;
        }
        if !valid_package_name(name) {
            return Err("managedDependencyMismatch：依赖名称不合法".into());
        }
        // 与 Node 的父级 node_modules 查找一致，不按展示名或扁平安装猜测。
        let mut prefix = owner;
        let dependency = loop {
            let candidate = if prefix.is_empty() {
                format!("node_modules/{name}")
            } else {
                format!("{prefix}/node_modules/{name}")
            };
            if let Some(locked) = packages.get(&candidate) {
                break Some((candidate, locked));
            }
            if prefix.is_empty() {
                break None;
            }
            prefix = prefix
                .rsplit_once("/node_modules/")
                .map_or("", |(parent, _)| parent);
        };
        let (path, locked) = dependency.ok_or("managedDependencyMissing：必需依赖不在锁文件中")?;
        let installed: serde_json::Value = read_json(
            &checked_file(directory, &format!("{path}/package.json"))?,
            2 * 1024 * 1024,
        )?;
        if installed["version"] != locked["version"]
            || (name.starts_with("@deepseek-ai/dsh")
                && (installed["name"] != *name || installed["version"] != version))
        {
            return Err("managedDependencyMismatch：必需依赖未以锁定版本安装".into());
        }
    }
    Ok(())
}

fn valid_package_name(name: &str) -> bool {
    let parts: Vec<_> = name.split('/').collect();
    let allowed = |part: &str| {
        !part.is_empty()
            && part != "."
            && part != ".."
            && part
                .bytes()
                .all(|byte| byte.is_ascii_alphanumeric() || b"@-_.".contains(&byte))
    };
    match parts.as_slice() {
        [name] => !name.starts_with('@') && allowed(name),
        [scope, name] => {
            scope.starts_with('@') && scope.len() > 1 && allowed(scope) && allowed(name)
        }
        _ => false,
    }
}

fn receipt(directory: &Path, install: &Install) -> Result<Receipt, String> {
    let receipt: Receipt = read_json(&checked_file(directory, RECEIPT)?, 64 * 1024)?;
    if receipt.schema != 1
        || receipt.package != DSH_PACKAGE
        || receipt.version != install.version
        || receipt.generation != install.generation
    {
        return Err("managedOwnershipMismatch：安装所有权记录不符".into());
    }
    Ok(receipt)
}

/// 解析已发布代次，不发起会话，也不凭记录接受任意 Node 脚本。
pub(super) fn entry(root: &Path, install: &Install) -> Result<Entry, String> {
    let directory = generation_path(root, install)?;
    let receipt = receipt(&directory, install)?;
    validate_package(&directory, &install.version)?;
    let script = checked_file(&directory, CORE_SCRIPT)?;
    let node = receipt.node.canonicalize().map_err(io_error)?;
    if !receipt.node.is_absolute()
        || node != receipt.node
        || !node.is_file()
        || hash_file(&node, 256 * 1024 * 1024)? != receipt.node_hash
        || hash_file(&script, 32 * 1024 * 1024)? != receipt.script_hash
        || hash_file(
            &checked_file(&directory, "package-lock.json")?,
            16 * 1024 * 1024,
        )? != receipt.lock_hash
    {
        return Err("managedEntryChanged：受管入口或运行时已改变，请重新安装或检测".into());
    }
    Ok(Entry { node, script })
}

/// 仅运行固定版的 --version。探针 home 独立于用户和安装目录。
pub(super) async fn probe_version(root: &Path, install: &Install) -> Result<String, String> {
    let version = {
        let root = root.to_owned();
        let install = install.clone();
        tokio::task::spawn_blocking(move || entry(&root, &install))
            .await
            .map_err(|_| "managedEntryInvalid".to_string())??
    };
    let script = node_argument_path(&version.script)?;
    let probe_parent = checked_path(root, Path::new("sdk-managed/dsh/probes"), true)?;
    let name = uuid::Uuid::new_v4().simple().to_string();
    fs::create_dir(probe_parent.join(&name)).map_err(io_error)?;
    let path = checked_path(&probe_parent, Path::new(&name), false)?;
    let probe_marker = reserve_probe(root, install)?;
    let (_sender, mut abort) = watch::channel(false);
    let output = run_node(
        &version.node,
        &[script.into_os_string(), "--version".into()],
        &path,
        &mut abort,
        Duration::from_secs(8),
        true,
    )
    .await;
    if !output.as_ref().is_err_and(job_cleanup_unknown) {
        fs::remove_file(probe_marker).map_err(io_error)?;
        if checked_path(&probe_parent, Path::new(&name), false).as_deref() == Ok(path.as_path()) {
            let _ = fs::remove_dir_all(&path);
        }
    }
    let output = output.map_err(|error| match error {
        JobError::Failed(error) => error,
        JobError::Cancelled => "managedVersionCancelled".into(),
        JobError::Timeout => "managedVersionTimeout".into(),
    })?;
    let output = std::str::from_utf8(&output)
        .map_err(|_| "managedVersionEncoding")?
        .trim();
    if output.trim_start_matches('v') != install.version {
        return Err("managedVersionMismatch：入口未报告固定 DSH 版本".into());
    }
    Ok(install.version.clone())
}

fn reserve_probe(root: &Path, install: &Install) -> Result<PathBuf, String> {
    let directory = generation_path(root, install)?;
    let marker = directory.join(".in-use");
    let _file = fs::OpenOptions::new()
        .write(true)
        .create_new(true)
        .open(&marker)
        .map_err(|error| {
            if error.kind() == std::io::ErrorKind::AlreadyExists {
                "managedInstanceBusy：受管代次仍被使用".to_string()
            } else {
                io_error(error)
            }
        })?;
    Ok(marker)
}

pub(super) fn job_cleanup_unknown(error: &JobError) -> bool {
    matches!(error, JobError::Failed(reason) if reason == "managedCleanupUnconfirmed")
}

fn node_version_supported(bytes: &[u8]) -> bool {
    let Ok(version) = std::str::from_utf8(bytes) else {
        return false;
    };
    let Some(version) = version.trim().strip_prefix('v') else {
        return false;
    };
    let parts: Vec<_> = version.split('.').collect();
    if parts.len() != 3
        || parts
            .iter()
            .any(|part| part.is_empty() || !part.bytes().all(|b| b.is_ascii_digit()))
    {
        return false;
    }
    let parts: Option<Vec<u64>> = parts.into_iter().map(|part| part.parse().ok()).collect();
    parts.is_some_and(|parts| (parts[0], parts[1], parts[2]) >= (24, 9, 0))
}

/// Windows 规范化路径只用于文件身份校验。Node 的脚本解析和 npm prefix 要普通绝对路径。
pub(super) fn node_argument_path(path: &Path) -> Result<PathBuf, String> {
    #[cfg(windows)]
    {
        use std::path::Prefix;
        let mut components = path.components();
        let Some(Component::Prefix(prefix)) = components.next() else {
            return Err("managedPathInvalid：Node 参数需要绝对路径".into());
        };
        let mut result = match prefix.kind() {
            Prefix::VerbatimDisk(drive) => PathBuf::from(format!("{}:\\", char::from(drive))),
            Prefix::VerbatimUNC(server, share) => {
                let mut unc = OsString::from(r"\\");
                unc.push(server);
                unc.push(r"\");
                unc.push(share);
                unc.push(r"\");
                PathBuf::from(unc)
            }
            Prefix::Disk(_) | Prefix::UNC(_, _) if path.is_absolute() => return Ok(path.to_owned()),
            _ => return Err("managedPathInvalid：Node 不支持该目录类型".into()),
        };
        for component in components {
            match component {
                Component::RootDir => {}
                Component::Normal(name) => result.push(name),
                _ => return Err("managedPathInvalid：Node 路径只能包含规范目录".into()),
            }
        }
        Ok(result)
    }
    #[cfg(not(windows))]
    {
        Ok(path.to_owned())
    }
}

fn node_and_npm() -> Result<(PathBuf, PathBuf), String> {
    let selected = PathBuf::from(crate::util::resolve_command("node"));
    if !selected.is_absolute() || !selected.is_file() {
        return Err("nodeMissing：未找到绝对 Node 入口".into());
    }
    let node = selected.canonicalize().map_err(io_error)?;
    if !matches!(
        node.file_name().and_then(|name| name.to_str()),
        Some("node.exe" | "node")
    ) {
        return Err("nodeEntryInvalid：Node 入口类型不符".into());
    }
    let parent = node.parent().ok_or("nodeEntryInvalid：Node 目录缺失")?;
    let npm = checked_file(parent, "node_modules/npm/bin/npm-cli.js")?;
    Ok((node, npm))
}

/// 所有命令使用 Node 可执行文件和独立 argv；没有 shell、npm 生命周期脚本或用户 npmrc。
pub(super) async fn run_node(
    node: &Path,
    args: &[OsString],
    directory: &Path,
    abort: &mut watch::Receiver<bool>,
    duration: Duration,
    capture: bool,
) -> Result<Vec<u8>, JobError> {
    run_tool(
        node,
        args,
        directory,
        abort,
        duration,
        if capture { 512 } else { 0 },
    )
    .await
}

/// 外部安装器分析也使用同一监督进程树；`capture_limit` 为严格输出上限。
pub(super) async fn run_tool(
    node: &Path,
    args: &[OsString],
    directory: &Path,
    abort: &mut watch::Receiver<bool>,
    duration: Duration,
    capture_limit: usize,
) -> Result<Vec<u8>, JobError> {
    if *abort.borrow() {
        return Err(JobError::Cancelled);
    }
    // 首期只在已建立 JobObject 监督的 Windows 上提供受管安装。
    if !cfg!(windows) {
        return Err(JobError::Failed(
            "managedPlatformUnsupported：受管安装仅支持 Windows".into(),
        ));
    }
    let directory = node_argument_path(directory)?;
    let mut command = Command::new(node);
    command
        .args(args)
        .current_dir(&directory)
        .env_clear()
        .env("DSH_HOME", &directory)
        .env("DSH_TELEMETRY_DISABLED", "1")
        .env("MIMOCODE_HOME", &directory)
        .env("MIMOCODE_CONFIG_DIR", &directory)
        .env("KIMI_CODE_HOME", &directory)
        .env("ZCODE_DATA_BASE_DIR", &directory)
        .env("XDG_CONFIG_HOME", &directory)
        .env("XDG_DATA_HOME", &directory)
        .env("XDG_CACHE_HOME", &directory);
    for name in ["SYSTEMROOT", "WINDIR", "COMSPEC", "PATHEXT", "TEMP", "TMP"] {
        if let Some(value) = std::env::var_os(name) {
            command.env(name, value);
        }
    }
    command.env(
        "PATH",
        node_argument_path(
            node.parent()
                .ok_or_else(|| JobError::Failed("nodeEntryInvalid".into()))?,
        )?,
    );
    for name in ["HOME", "USERPROFILE", "APPDATA", "LOCALAPPDATA"] {
        command.env(name, &directory);
    }
    command
        .stdin(Stdio::null())
        .stderr(Stdio::piped())
        .kill_on_drop(true);
    command.stdout(if capture_limit != 0 {
        Stdio::piped()
    } else {
        Stdio::null()
    });
    #[cfg(windows)]
    command.creation_flags(0x08000000 | 0x00000004); // CREATE_NO_WINDOW | CREATE_SUSPENDED
    let mut child = command
        .spawn()
        .map_err(|_| JobError::Failed("managedSpawnFailed：无法启动受管命令".into()))?;
    let mut error_reader = child
        .stderr
        .take()
        .map(|stream| tokio::spawn(super::read_npm_stderr(stream)));
    let mut tree = match ProcessTree::attach(&child) {
        Ok(tree) => tree,
        Err(error) => {
            if let Some(reader) = error_reader.take() {
                reader.abort();
            }
            let _ = child.start_kill();
            let _ = tokio::time::timeout(Duration::from_secs(2), child.wait()).await;
            return Err(JobError::Failed(error));
        }
    };
    let reader = child.stdout.take().map(|mut stdout| {
        tokio::spawn(async move {
            let mut bytes = Vec::new();
            let mut buffer = [0u8; 512];
            let mut oversized = false;
            loop {
                let count = stdout.read(&mut buffer).await.map_err(|_| ())?;
                if count == 0 {
                    break;
                }
                if bytes.len() + count <= capture_limit {
                    bytes.extend_from_slice(&buffer[..count]);
                } else {
                    oversized = true;
                }
            }
            if oversized {
                Err(())
            } else {
                Ok(bytes)
            }
        })
    });
    if let Err(error) = tree.resume(&child) {
        if let Some(reader) = error_reader.take() {
            reader.abort();
        }
        drop(tree);
        let _ = child.start_kill();
        let _ = tokio::time::timeout(Duration::from_secs(2), child.wait()).await;
        if let Some(reader) = reader {
            reader.abort();
        }
        return Err(JobError::Failed(error));
    }
    let deadline = tokio::time::sleep(duration);
    tokio::pin!(deadline);
    let outcome = loop {
        tokio::select! {
            biased;
            changed = abort.changed() => {
                if changed.is_err() || *abort.borrow() { break Err(JobError::Cancelled); }
            }
            _ = &mut deadline => break Err(JobError::Timeout),
            status = child.wait() => break match status {
                Ok(status) if status.success() => Ok(()),
                _ => Err(JobError::Failed("managedCommandFailed：受管命令执行失败".into())),
            }
        }
    };
    // 即使根进程正常退出，也先终止遗留后代再读取／发布文件。
    let cleanup = tree.stop().await;
    let _ = child.start_kill();
    let _ = tokio::time::timeout(Duration::from_secs(2), child.wait()).await;
    let captured = if let Some(mut reader) = reader {
        match tokio::time::timeout(Duration::from_secs(2), &mut reader).await {
            Ok(Ok(Ok(bytes))) => Ok(bytes),
            _ => {
                reader.abort();
                Err(JobError::Failed(
                    "managedOutputInvalid：版本输出无效".into(),
                ))
            }
        }
    } else {
        Ok(Vec::new())
    };
    let stderr = if let Some(mut reader) = error_reader {
        match tokio::time::timeout(Duration::from_secs(2), &mut reader).await {
            Ok(Ok(bytes)) => bytes,
            _ => {
                reader.abort();
                Vec::new()
            }
        }
    } else {
        Vec::new()
    };
    cleanup.map_err(JobError::Failed)?;
    if matches!(&outcome, Err(JobError::Failed(reason)) if reason.starts_with("managedCommandFailed"))
    {
        if let Some(reason) = super::npm_error_summary(&stderr) {
            return Err(JobError::Failed(reason));
        }
    }
    outcome?;
    if *abort.borrow() {
        return Err(JobError::Cancelled);
    }
    captured
}

pub(super) async fn install(
    root: &Path,
    target: &str,
    abort: &mut watch::Receiver<bool>,
    log: impl Fn(&str),
) -> Result<Install, JobError> {
    if *abort.borrow() {
        return Err(JobError::Cancelled);
    }
    let root = root.canonicalize().map_err(io_error)?;
    dsh_integrity(target)?;
    let existing = node_and_npm().ok();
    let existing_usable = if let Some((node, _)) = &existing {
        run_node(
            node,
            &["--version".into()],
            &root,
            abort,
            Duration::from_secs(5),
            true,
        )
        .await
        .ok()
        .is_some_and(|version| node_version_supported(&version))
    } else {
        false
    };
    let (node, npm) = if existing_usable {
        existing.ok_or("nodeMissing".to_string())?
    } else {
        log("系统 Node 不满足要求，正在准备官方校验的应用私有 Node；系统配置保持不变");
        super::native::ensure_node(&root, abort).await?
    };
    #[cfg(windows)]
    let _node_pin = {
        use std::os::windows::fs::OpenOptionsExt;
        fs::OpenOptions::new()
            .read(true)
            .share_mode(1)
            .open(&node)
            .map_err(io_error)?
    };
    log("正在核验 Node 运行时；本次不会创建执行器会话");
    let version = run_node(
        &node,
        &["--version".into()],
        &root,
        abort,
        Duration::from_secs(5),
        true,
    )
    .await?;
    if !node_version_supported(&version) {
        return Err(JobError::Failed(format!(
            "nodeVersionUnsupported：DSH 要求 Node ≥ {DSH_NODE_MIN} 的稳定运行时"
        )));
    }
    let value = Install {
        generation: uuid::Uuid::new_v4().simple().to_string(),
        version: target.into(),
    };
    let parent = generations(&root, true)?;
    let directory = parent.join(&value.generation);
    fs::create_dir(&directory).map_err(io_error)?;
    let directory = checked_path(&parent, Path::new(&value.generation), false)?;
    let result = install_generation(&root, &directory, &value, node, npm, abort, &log).await;
    if let Err(error) = &result {
        if job_cleanup_unknown(error)
            || remove_generation(&root, &value.generation, &directory).is_err()
        {
            log("本次未发布的安装目录暂时保留，等待核验后清理");
        }
    }
    result.map(|()| value)
}

async fn install_generation(
    root: &Path,
    directory: &Path,
    value: &Install,
    node: PathBuf,
    npm: PathBuf,
    abort: &mut watch::Receiver<bool>,
    log: impl Fn(&str),
) -> Result<(), JobError> {
    fs::write(
        directory.join("package.json"),
        serde_json::to_vec(&serde_json::json!({
            "name": "nestcraft-managed-dsh", "version": "0.0.0", "private": true,
            "dependencies": { DSH_PACKAGE: value.version }
        }))
        .map_err(|_| "managedMetadataInvalid".to_string())?,
    )
    .map_err(io_error)?;
    for name in ["empty.npmrc", "empty-global.npmrc"] {
        fs::write(directory.join(name), b"").map_err(io_error)?;
    }
    let cli_directory = node_argument_path(directory)?;
    let args = vec![
        node_argument_path(&npm)?.into_os_string(),
        "install".into(),
        "--prefix".into(),
        cli_directory.as_os_str().into(),
        "--save-exact".into(),
        format!("{DSH_PACKAGE}@{}", value.version).into(),
        "--ignore-scripts".into(),
        "--bin-links=false".into(),
        "--package-lock=true".into(),
        "--registry=https://registry.npmjs.org".into(),
        "--no-audit".into(),
        "--no-fund".into(),
        "--no-update-notifier".into(),
        "--loglevel=error".into(),
        "--cache".into(),
        cli_directory.join("npm-cache").into_os_string(),
        "--userconfig".into(),
        cli_directory.join("empty.npmrc").into_os_string(),
        "--globalconfig".into(),
        cli_directory.join("empty-global.npmrc").into_os_string(),
    ];
    log("正在安装固定 DSH 预发布版；原有安装代次保持可用");
    run_node(
        &node,
        &args,
        &directory,
        abort,
        Duration::from_secs(10 * 60),
        false,
    )
    .await?;
    validate_package(&directory, &value.version)?;
    if *abort.borrow() {
        return Err(JobError::Cancelled);
    }
    let receipt = Receipt {
        schema: 1,
        package: DSH_PACKAGE.into(),
        version: value.version.clone(),
        generation: value.generation.clone(),
        node_hash: hash_file(&node, 256 * 1024 * 1024)?,
        node,
        script_hash: hash_file(&checked_file(&directory, CORE_SCRIPT)?, 32 * 1024 * 1024)?,
        lock_hash: hash_file(
            &checked_file(&directory, "package-lock.json")?,
            16 * 1024 * 1024,
        )?,
    };
    let temporary = directory.join("nestcraft-install-v1.pending");
    let bytes = serde_json::to_vec(&receipt).map_err(|_| "managedMetadataInvalid".to_string())?;
    fs::write(&temporary, bytes).map_err(io_error)?;
    fs::rename(&temporary, directory.join(RECEIPT)).map_err(io_error)?;
    entry(root, value)?;
    if *abort.borrow() {
        return Err(JobError::Cancelled);
    }
    log("DSH 固定包和受管入口核验通过；会话能力仍需独立验证");
    Ok(())
}

/// 删除前扫描链接与越界；没有有效所有权记录的隔离代次不会被清理。
pub(super) fn validate_tree(directory: &Path) -> Result<(), String> {
    validate_tree_with_limit(directory, DEFAULT_TREE_ENTRY_LIMIT)
}

const DEFAULT_TREE_ENTRY_LIMIT: usize = 100_000;

pub(super) fn validate_tree_with_limit(directory: &Path, entry_limit: usize) -> Result<(), String> {
    let mut pending = vec![(directory.to_path_buf(), 0u16)];
    let mut count = 0usize;
    while let Some((path, depth)) = pending.pop() {
        count += 1;
        if count > entry_limit || depth > 80 {
            return Err("managedTreeTooLarge：受管目录超过核验上限".into());
        }
        let metadata = fs::symlink_metadata(&path).map_err(io_error)?;
        if is_link(&metadata)
            || !path
                .canonicalize()
                .map_err(io_error)?
                .starts_with(directory)
        {
            return Err("managedPathRedirected：受管目录包含重定向".into());
        }
        if metadata.is_dir() {
            for child in fs::read_dir(path).map_err(io_error)? {
                pending.push((child.map_err(io_error)?.path(), depth + 1));
            }
        } else if !metadata.is_file() {
            return Err("managedFileInvalid：受管目录包含特殊文件".into());
        }
    }
    Ok(())
}

fn checked_uninstall_path(root: &Path, install: &Install) -> Result<PathBuf, String> {
    let directory = generation_path(root, install)?;
    receipt(&directory, install)?;
    match fs::symlink_metadata(directory.join(".in-use")) {
        Ok(_) => return Err("managedInstanceBusy：受管代次仍被运行实例使用".into()),
        Err(error) if error.kind() == std::io::ErrorKind::NotFound => {}
        Err(error) => return Err(io_error(error)),
    }
    validate_tree(&directory)?;
    // destructive target 在操作前再次解析；remove_dir_all 本身不遍历目录符号链接。
    if generation_path(root, install)? != directory {
        return Err("managedPathChanged：受管目录在卸载前改变".into());
    }
    Ok(directory)
}

pub(super) fn check_uninstall(root: &Path, install: &Install) -> Result<(), String> {
    checked_uninstall_path(root, install).map(|_| ())
}

pub(super) fn uninstall(root: &Path, install: &Install) -> Result<(), String> {
    let directory = checked_uninstall_path(root, install)?;
    remove_generation(root, &install.generation, &directory)
}

// 保留代次的父目录身份，阻止并发替换受管树的祖先后误删外部数据。
fn remove_generation(root: &Path, generation: &str, directory: &Path) -> Result<(), String> {
    let parent = generations(root, false)?;
    remove_owned_directory(root, &parent, generation, directory)
}

pub(super) fn remove_owned_directory(
    root: &Path,
    parent: &Path,
    generation: &str,
    directory: &Path,
) -> Result<(), String> {
    remove_owned_directory_with_limit(
        root,
        parent,
        generation,
        directory,
        DEFAULT_TREE_ENTRY_LIMIT,
    )
}

pub(super) fn remove_owned_directory_with_limit(
    root: &Path,
    parent: &Path,
    generation: &str,
    directory: &Path,
    entry_limit: usize,
) -> Result<(), String> {
    let root = root.canonicalize().map_err(io_error)?;
    let relative = parent
        .strip_prefix(&root)
        .map_err(|_| "managedPathEscaped")?;
    if relative.as_os_str().is_empty() || checked_path(&root, relative, false)? != parent {
        return Err("managedPathEscaped：受管清理父目录越界".into());
    }
    #[cfg(windows)]
    let _parents = {
        use std::os::windows::fs::OpenOptionsExt;
        let mut guards = Vec::new();
        let mut ancestors: Vec<_> = parent
            .ancestors()
            .take_while(|ancestor| ancestor.starts_with(&root))
            .collect();
        ancestors.reverse();
        for ancestor in ancestors {
            let guard = fs::OpenOptions::new()
                .read(true)
                .share_mode(3)
                .custom_flags(0x02000000 | 0x00200000) // BACKUP_SEMANTICS | OPEN_REPARSE_POINT
                .open(ancestor)
                .map_err(io_error)?;
            let metadata = guard.metadata().map_err(io_error)?;
            if is_link(&metadata) || !metadata.is_dir() {
                return Err("managedPathRedirected：受管目录包含重定向".into());
            }
            guards.push(guard);
        }
        guards
    };
    if checked_path(&root, relative, false)? != parent
        || checked_path(parent, Path::new(generation), false)? != directory
    {
        return Err("managedPathChanged：受管目录在清理前改变".into());
    }
    validate_tree_with_limit(directory, entry_limit)?;
    fs::remove_dir_all(directory).map_err(io_error)
}

#[cfg(windows)]
pub(super) struct ProcessTree(windows_sys::Win32::Foundation::HANDLE);
#[cfg(windows)]
unsafe impl Send for ProcessTree {}
#[cfg(windows)]
impl ProcessTree {
    pub(super) fn attach(child: &tokio::process::Child) -> Result<Self, String> {
        use windows_sys::Win32::System::JobObjects::*;
        let process = child.raw_handle().ok_or("managedProcessExited")?;
        unsafe {
            let handle = CreateJobObjectW(std::ptr::null(), std::ptr::null());
            if handle.is_null() {
                return Err("managedJobCreateFailed".into());
            }
            let tree = Self(handle);
            let mut limits: JOBOBJECT_EXTENDED_LIMIT_INFORMATION = std::mem::zeroed();
            limits.BasicLimitInformation.LimitFlags = JOB_OBJECT_LIMIT_KILL_ON_JOB_CLOSE;
            if SetInformationJobObject(
                handle,
                JobObjectExtendedLimitInformation,
                &limits as *const _ as *const _,
                std::mem::size_of_val(&limits) as u32,
            ) == 0
                || AssignProcessToJobObject(handle, process) == 0
            {
                return Err("managedJobAttachFailed：无法监督安装进程树".into());
            }
            Ok(tree)
        }
    }
    pub(super) fn resume(&self, child: &tokio::process::Child) -> Result<(), String> {
        let process = child.raw_handle().ok_or("managedProcessExited")?;
        if unsafe { NtResumeProcess(process) } < 0 {
            return Err("managedProcessResumeFailed".into());
        }
        Ok(())
    }
    pub(super) async fn stop(&mut self) -> Result<(), String> {
        use windows_sys::Win32::System::JobObjects::*;
        if unsafe { TerminateJobObject(self.0, 1) } == 0 {
            return Err("managedCleanupUnconfirmed".into());
        }
        let deadline = tokio::time::Instant::now() + Duration::from_secs(2);
        loop {
            let mut accounting: JOBOBJECT_BASIC_ACCOUNTING_INFORMATION =
                unsafe { std::mem::zeroed() };
            if unsafe {
                QueryInformationJobObject(
                    self.0,
                    JobObjectBasicAccountingInformation,
                    &mut accounting as *mut _ as *mut _,
                    std::mem::size_of_val(&accounting) as u32,
                    std::ptr::null_mut(),
                )
            } == 0
            {
                return Err("managedCleanupUnconfirmed".into());
            }
            if accounting.ActiveProcesses == 0 {
                return Ok(());
            }
            if tokio::time::Instant::now() >= deadline {
                return Err("managedCleanupUnconfirmed".into());
            }
            tokio::time::sleep(Duration::from_millis(20)).await;
        }
    }
}
#[cfg(windows)]
impl Drop for ProcessTree {
    fn drop(&mut self) {
        unsafe {
            windows_sys::Win32::System::JobObjects::TerminateJobObject(self.0, 1);
            windows_sys::Win32::Foundation::CloseHandle(self.0);
        }
    }
}
#[cfg(windows)]
#[link(name = "ntdll")]
unsafe extern "system" {
    fn NtResumeProcess(process: windows_sys::Win32::Foundation::HANDLE) -> i32;
}

#[cfg(not(windows))]
struct ProcessTree;
#[cfg(not(windows))]
impl ProcessTree {
    fn attach(_: &tokio::process::Child) -> Result<Self, String> {
        Err("managedPlatformUnsupported".into())
    }
    fn resume(&self, _: &tokio::process::Child) -> Result<(), String> {
        Err("managedPlatformUnsupported".into())
    }
    async fn stop(&mut self) -> Result<(), String> {
        Err("managedPlatformUnsupported".into())
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    struct Fixture(PathBuf);
    impl Fixture {
        fn new() -> Self {
            let root = std::env::temp_dir().join(format!(
                "nestcraft-dsh-managed-{}",
                uuid::Uuid::new_v4().simple()
            ));
            fs::create_dir(&root).unwrap();
            Self(root.canonicalize().unwrap())
        }
        fn package(&self) -> (Install, PathBuf) {
            let install = Install {
                generation: "a".repeat(32),
                version: DSH_VERSION.into(),
            };
            let root = generations(&self.0, true).unwrap();
            let directory = root.join(&install.generation);
            fs::create_dir(&directory).unwrap();
            fs::create_dir_all(directory.join(format!("{CORE}/lib"))).unwrap();
            fs::write(
                directory.join(format!("{CORE}/package.json")),
                serde_json::json!({
                    "name": DSH_PACKAGE, "version": DSH_VERSION, "bin": {"dsh":"lib/bin.js"},
                    "dependencies": {"@deepseek-ai/dsh-acp-app":DSH_VERSION}
                })
                .to_string(),
            )
            .unwrap();
            fs::write(directory.join(CORE_SCRIPT), b"// fixture, never executed").unwrap();
            let acp = "node_modules/@deepseek-ai/dsh-acp-app";
            fs::create_dir_all(directory.join(acp)).unwrap();
            fs::write(
                directory.join(acp).join("package.json"),
                serde_json::json!({
                    "name":"@deepseek-ai/dsh-acp-app", "version":DSH_VERSION
                })
                .to_string(),
            )
            .unwrap();
            fs::write(directory.join("package-lock.json"), serde_json::json!({
                "lockfileVersion":3,"packages": {
                    "":{"dependencies":{DSH_PACKAGE:DSH_VERSION}},
                    CORE:{"version":DSH_VERSION,"integrity":DSH_INTEGRITY,
                        "resolved":"https://registry.npmjs.org/@deepseek-ai/dsh/-/dsh-0.2.2-rc.5.tgz"},
                    acp:{"version":DSH_VERSION,"resolved":"https://registry.npmjs.org/@deepseek-ai/dsh-acp-app/example.tgz"}
                }
            }).to_string()).unwrap();
            let fake_node = self.0.join("node.exe");
            fs::write(&fake_node, b"not executable").unwrap();
            let receipt = Receipt {
                schema: 1,
                package: DSH_PACKAGE.into(),
                version: install.version.clone(),
                generation: install.generation.clone(),
                node: fake_node.clone(),
                node_hash: hash_file(&fake_node, 1024).unwrap(),
                script_hash: hash_file(&directory.join(CORE_SCRIPT), 1024).unwrap(),
                lock_hash: hash_file(&directory.join("package-lock.json"), 16 * 1024).unwrap(),
            };
            fs::write(
                directory.join(RECEIPT),
                serde_json::to_vec(&receipt).unwrap(),
            )
            .unwrap();
            (install, directory)
        }
    }
    impl Drop for Fixture {
        fn drop(&mut self) {
            let _ = fs::remove_dir_all(&self.0);
        }
    }

    #[test]
    fn stable_node_runtime_has_exact_minimum_and_rejects_unknown_output() {
        for version in ["v24.9.0\r\n", "v24.10.0", "v25.0.0"] {
            assert!(node_version_supported(version.as_bytes()), "{version}");
        }
        for version in [
            "v24.8.0",
            "v23.99.0",
            "v24.9.0-rc.1",
            "24.9.0",
            "v24.9.0\nsecret",
            "v9999999999999999999999.0.0",
        ] {
            assert!(!node_version_supported(version.as_bytes()), "{version}");
        }
    }

    #[test]
    fn record_cannot_select_external_directory_or_unreviewed_release() {
        for generation in [
            "../external",
            "C:\\external",
            "a/b",
            "..",
            "",
            "A0000000000000000000000000000000",
        ] {
            assert!(validate_install(&Install {
                generation: generation.into(),
                version: DSH_VERSION.into()
            })
            .is_err());
        }
        assert!(validate_install(&Install {
            generation: "a".repeat(32),
            version: "latest".into()
        })
        .is_err());
    }

    #[test]
    fn entry_checks_package_identity_integrity_and_entry_changes() {
        let fixture = Fixture::new();
        let (install, directory) = fixture.package();
        let initial = entry(&fixture.0, &install).unwrap();
        assert_eq!(initial.script, directory.join(CORE_SCRIPT));
        assert_eq!(initial.node, fixture.0.join("node.exe"));
        fs::write(directory.join(CORE_SCRIPT), b"modified script").unwrap();
        assert!(entry(&fixture.0, &install)
            .unwrap_err()
            .contains("managedEntryChanged"));
        let mut lock: serde_json::Value =
            read_json(&directory.join("package-lock.json"), 16 * 1024).unwrap();
        lock["packages"][CORE]["integrity"] = "sha512-different".into();
        fs::write(directory.join("package-lock.json"), lock.to_string()).unwrap();
        assert!(validate_package(&directory, DSH_VERSION)
            .unwrap_err()
            .contains("managedIntegrityMismatch"));
    }

    #[test]
    fn uninstall_preserves_external_state_and_requires_matching_ownership() {
        let fixture = Fixture::new();
        let (install, directory) = fixture.package();
        let external = fixture.0.join("external-history");
        fs::write(&external, b"keep").unwrap();
        let marker = reserve_probe(&fixture.0, &install).unwrap();
        assert!(reserve_probe(&fixture.0, &install).is_err());
        assert!(uninstall(&fixture.0, &install)
            .unwrap_err()
            .contains("managedInstanceBusy"));
        fs::remove_file(marker).unwrap();
        let mut receipt: Receipt = read_json(&directory.join(RECEIPT), 64 * 1024).unwrap();
        receipt.generation = "b".repeat(32);
        fs::write(
            directory.join(RECEIPT),
            serde_json::to_vec(&receipt).unwrap(),
        )
        .unwrap();
        assert!(uninstall(&fixture.0, &install)
            .unwrap_err()
            .contains("managedOwnershipMismatch"));
        receipt.generation = install.generation.clone();
        fs::write(
            directory.join(RECEIPT),
            serde_json::to_vec(&receipt).unwrap(),
        )
        .unwrap();
        check_uninstall(&fixture.0, &install).unwrap();
        assert!(directory.exists());
        uninstall(&fixture.0, &install).unwrap();
        assert!(!directory.exists());
        assert_eq!(fs::read(external).unwrap(), b"keep");
    }

    #[test]
    fn mandatory_dependency_must_exist_in_lock_and_on_disk() {
        let fixture = Fixture::new();
        let (_, directory) = fixture.package();
        let path = directory.join("package-lock.json");
        let mut lock: serde_json::Value = read_json(&path, 16 * 1024).unwrap();
        let package = "node_modules/@deepseek-ai/dsh-acp-app";
        let missing = lock["packages"]
            .as_object_mut()
            .unwrap()
            .remove(package)
            .unwrap();
        fs::write(&path, lock.to_string()).unwrap();
        assert!(validate_package(&directory, DSH_VERSION)
            .unwrap_err()
            .contains("managedDependencyMissing"));
        lock["packages"][package] = missing;
        fs::write(path, lock.to_string()).unwrap();
        fs::remove_file(directory.join(package).join("package.json")).unwrap();
        assert!(validate_package(&directory, DSH_VERSION).is_err());
    }

    #[test]
    fn dependencies_cannot_mix_core_release_or_registry() {
        let fixture = Fixture::new();
        let (_, directory) = fixture.package();
        let mut lock: serde_json::Value =
            read_json(&directory.join("package-lock.json"), 16 * 1024).unwrap();
        lock["packages"]["node_modules/@deepseek-ai/dsh-acp-app"] = serde_json::json!({
            "version":"0.1.0-alpha","resolved":"https://registry.npmjs.org/@deepseek-ai/dsh-acp-app/example.tgz"
        });
        fs::write(directory.join("package-lock.json"), lock.to_string()).unwrap();
        assert!(validate_package(&directory, DSH_VERSION)
            .unwrap_err()
            .contains("managedDependencyMismatch"));
        lock["packages"]
            .as_object_mut()
            .unwrap()
            .remove("node_modules/@deepseek-ai/dsh-acp-app");
        lock["packages"][CORE]["resolved"] =
            "https://registry.npmjs.org.attacker.test/package.tgz".into();
        fs::write(directory.join("package-lock.json"), lock.to_string()).unwrap();
        assert!(validate_package(&directory, DSH_VERSION)
            .unwrap_err()
            .contains("managedSourceMismatch"));
    }

    #[tokio::test]
    async fn cancelled_before_start_has_no_filesystem_side_effect() {
        let fixture = Fixture::new();
        let (_sender, mut abort) = watch::channel(true);
        assert!(matches!(
            install(&fixture.0, DSH_VERSION, &mut abort, |_| panic!(
                "no task log expected"
            ))
            .await,
            Err(JobError::Cancelled)
        ));
        assert_eq!(fs::read_dir(&fixture.0).unwrap().count(), 0);
    }

    #[cfg(windows)]
    #[tokio::test]
    async fn supervised_npm_uses_plain_literal_windows_paths() {
        let fixture = Fixture::new();
        let directory = fixture.0.join("含空格的 npm 路径");
        fs::create_dir(&directory).unwrap();
        fs::write(
            directory.join("package.json"),
            r#"{"name":"nestcraft-path-fixture","private":true}"#,
        )
        .unwrap();
        let npmrc = directory.join("empty.npmrc");
        let globalrc = directory.join("empty-global.npmrc");
        fs::write(&npmrc, b"").unwrap();
        fs::write(&globalrc, b"").unwrap();
        let (node, npm) = node_and_npm().unwrap();
        let (_sender, mut abort) = watch::channel(false);
        let arguments = [
            node_argument_path(&npm).unwrap().into_os_string(),
            "install".into(),
            "--offline".into(),
            "--ignore-scripts".into(),
            "--no-audit".into(),
            "--no-fund".into(),
            "--prefix".into(),
            node_argument_path(&directory).unwrap().into_os_string(),
            "--cache".into(),
            node_argument_path(&directory.join("cache"))
                .unwrap()
                .into_os_string(),
            "--userconfig".into(),
            node_argument_path(&npmrc).unwrap().into_os_string(),
            "--globalconfig".into(),
            node_argument_path(&globalrc).unwrap().into_os_string(),
        ];
        run_node(
            &node,
            &arguments,
            &directory,
            &mut abort,
            Duration::from_secs(20),
            false,
        )
        .await
        .unwrap();
        let lock: serde_json::Value =
            read_json(&directory.join("package-lock.json"), 16 * 1024).unwrap();
        assert_eq!(lock["name"], "nestcraft-path-fixture");
    }

    #[cfg(windows)]
    #[tokio::test]
    async fn managed_probe_uses_isolated_home_and_verified_script() {
        let fixture = Fixture::new();
        let (install, directory) = fixture.package();
        let path = directory.join(CORE_SCRIPT);
        fs::write(&path, format!(
            "const fs = require('node:fs');\nif (process.argv[2] !== '--version') process.exit(3);\nfs.writeFileSync(require('node:path').join(process.env.DSH_HOME,'isolated-marker'),'probe');\nconsole.log('{DSH_VERSION}');"))
            .unwrap();
        let mut value = receipt(&directory, &install).unwrap();
        value.node = node_and_npm().unwrap().0;
        value.node_hash = hash_file(&value.node, 256 * 1024 * 1024).unwrap();
        value.script_hash = hash_file(&path, 1024).unwrap();
        fs::write(directory.join(RECEIPT), serde_json::to_vec(&value).unwrap()).unwrap();
        assert_eq!(
            probe_version(&fixture.0, &install).await.unwrap(),
            DSH_VERSION
        );
        assert!(!directory.join("isolated-marker").exists());
        check_uninstall(&fixture.0, &install).unwrap();
        assert_eq!(
            fs::read_dir(fixture.0.join("sdk-managed/dsh/probes"))
                .unwrap()
                .count(),
            0
        );
    }

    #[cfg(windows)]
    #[tokio::test]
    async fn supervised_version_process_is_bounded_and_cancellable() {
        let fixture = Fixture::new();
        let (node, _) = node_and_npm().unwrap();
        let (sender, mut abort) = watch::channel(false);
        let _sender = sender;
        let version = run_node(
            &node,
            &["--version".into()],
            &fixture.0,
            &mut abort,
            Duration::from_secs(5),
            true,
        )
        .await
        .unwrap();
        assert!(version.starts_with(b"v"));
        let timeout = run_node(
            &node,
            &["-e".into(), "setInterval(()=>{},1000)".into()],
            &fixture.0,
            &mut abort,
            Duration::from_millis(100),
            true,
        )
        .await;
        assert!(matches!(timeout, Err(JobError::Timeout)));
        let (sender, mut abort) = watch::channel(false);
        tokio::spawn(async move {
            tokio::time::sleep(Duration::from_millis(100)).await;
            let _ = sender.send(true);
        });
        let cancelled = run_node(
            &node,
            &["-e".into(), "setInterval(()=>{},1000)".into()],
            &fixture.0,
            &mut abort,
            Duration::from_secs(5),
            false,
        )
        .await;
        assert!(matches!(cancelled, Err(JobError::Cancelled)));
    }
}
