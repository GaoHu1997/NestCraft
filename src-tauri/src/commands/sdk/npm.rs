//! CR-139-v3：官方 npm 运行包的受管安装。包管理、版本和卸载与应用目录同源。
use super::managed::{self, JobError};
use serde::{Deserialize, Serialize};
use std::ffi::OsString;
use std::fs;
use std::path::{Path, PathBuf};
use std::time::Duration;
use tokio::sync::watch;

pub(super) const IDS: &[&str] = &["mimo", "kimi", "dsh"];

fn tree_entry_limit(id: &str) -> usize {
    // 官方 DSH 0.2.2-rc.5 的 Windows npm 依赖树实测约 101000 项。
    if id == "dsh" { 150_000 } else { 100_000 }
}

pub(super) fn package(id: &str) -> Result<(&'static str, &'static str, &'static str, (u64,u64,u64)), String> {
    match id {
        "mimo" => Ok(("@mimo-ai/cli", "mimo.js", "mimo", (20,10,0))),
        "dsh" => Ok(("@deepseek-ai/dsh", "lib/bin.js", "dsh", (24,9,0))),
        "kimi" => Ok(("@moonshot-ai/kimi-code", "dist/main.mjs", "kimi", (22,19,0))),
        _ => Err("SDK_RETIRED_OR_UNKNOWN：该执行器已退出当前安装目录".into()),
    }
}

pub(super) fn valid_version(v: &str) -> bool {
    static RE_VERSION: std::sync::LazyLock<regex::Regex> = std::sync::LazyLock::new(|| {
        regex::Regex::new(r"^[0-9]+\.[0-9]+\.[0-9]+(?:-[0-9A-Za-z.-]+)?(?:\+[0-9A-Za-z.-]+)?$")
            .expect("valid semver regex")
    });
    RE_VERSION.is_match(v)
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(deny_unknown_fields)]
pub(super) struct Install {
    pub executor_id: String,
    pub generation: String,
    pub version: String,
}

#[derive(Serialize, Deserialize)]
#[serde(deny_unknown_fields)]
struct Receipt {
    schema: u8,
    executor_id: String,
    package: String,
    generation: String,
    version: String,
    integrity: String,
    node: PathBuf,
    node_hash: String,
    launcher: String,
    launcher_hash: String,
    entry: String,
    entry_hash: String,
    lock_hash: String,
}

pub(super) struct Entry {
    pub program: PathBuf,
    pub args_prefix: Vec<String>,
    pub entry: PathBuf,
    pub node: Option<PathBuf>,
}

fn generation(root: &Path, value: &Install) -> Result<PathBuf, String> {
    package(&value.executor_id)?;
    if !valid_version(&value.version) || value.generation.len()!=32
        || !value.generation.bytes().all(|b| b.is_ascii_digit() || (b'a'..=b'f').contains(&b))
    { return Err("npmInstallRecordInvalid".into()); }
    managed::checked_path(root, &Path::new("sdk-managed/npm").join(&value.executor_id).join("generations").join(&value.generation), false)
}

fn read_json(root: &Path, name: &str, limit: usize) -> Result<serde_json::Value,String> {
    use std::io::Read;
    let file = managed::checked_path(root,Path::new(name),false)?;
    let mut bytes=Vec::new();
    fs::File::open(file).map_err(|_|"npmMetadataUnavailable")?.take(limit as u64 +1)
        .read_to_end(&mut bytes).map_err(|_|"npmMetadataUnavailable")?;
    if bytes.len()>limit {return Err("npmMetadataTooLarge".into());}
    serde_json::from_slice(&bytes).map_err(|_|"npmMetadataInvalid".into())
}

fn validate_bundle(dir:&Path,value:&Install,integrity:&str)->Result<(),String>{
    let (pkg,script,bin,_) = package(&value.executor_id)?;
    let core=format!("node_modules/{pkg}");
    let manifest=read_json(dir,&format!("{core}/package.json"),2*1024*1024)?;
    if manifest["name"]!=pkg || manifest["version"]!=value.version
        || manifest["bin"][bin].as_str().map(|v|v.trim_start_matches("./"))!=Some(script)
    {return Err("npmPackageIdentityMismatch".into());}
    let lock=read_json(dir,"package-lock.json",32*1024*1024)?;
    if !matches!(lock["lockfileVersion"].as_u64(),Some(2|3))
        || lock["packages"]["" ]["dependencies"][pkg]!=value.version
        || lock["packages"][&core]["integrity"]!=integrity
    {return Err("npmPackageIntegrityMismatch".into());}
    let packages=lock["packages"].as_object().ok_or("npmLockInvalid")?;
    if packages.len()>20_000 {return Err("npmLockTooLarge".into());}
    for (name,item) in packages {
        if name.is_empty(){continue;}
        if !name.starts_with("node_modules/") || name.contains('\\')
            || Path::new(name).components().any(|c|!matches!(c,std::path::Component::Normal(_)))
            || item["link"]==true
        {return Err("npmDependencyPathInvalid".into());}
        let path=format!("{name}/package.json");
        let actual=read_json(dir,&path,2*1024*1024);
        if item["optional"]==true && actual.is_err(){continue;}
        let actual=actual?;
        if actual["version"]!=item["version"] {return Err("npmDependencyVersionMismatch".into());}
        if value.executor_id=="dsh" && name.rsplit("node_modules/").next().is_some_and(|v|v.starts_with("@deepseek-ai/dsh"))
            && item["version"]!=value.version {return Err("npmDshMixedVersions".into());}
    }
    managed::checked_path(dir,Path::new(&format!("{core}/{script}")),false)?;
    Ok(())
}

pub(super) fn entry(root:&Path,value:&Install)->Result<Entry,String>{
    let dir=generation(root,value)?;
    let json=read_json(&dir,"nestcraft-npm-v1.json",64*1024)?;
    let receipt:Receipt=serde_json::from_value(json).map_err(|_|"npmReceiptInvalid")?;
    if receipt.schema!=1 || receipt.executor_id!=value.executor_id || receipt.generation!=value.generation
        || receipt.version!=value.version || receipt.package!=package(&value.executor_id)?.0
    {return Err("npmOwnershipMismatch".into());}
    validate_bundle(&dir,value,&receipt.integrity)?;
    let launcher=managed::checked_path(&dir,Path::new(&receipt.launcher),false)?;
    let entry=managed::checked_path(&dir,Path::new(&receipt.entry),false)?;
    if !receipt.node.is_absolute() || receipt.node.canonicalize().ok().as_ref()!=Some(&receipt.node)
        || managed::hash_file(&receipt.node,256*1024*1024)?!=receipt.node_hash
        || managed::hash_file(&launcher,64*1024*1024)?!=receipt.launcher_hash
        || managed::hash_file(&entry,512*1024*1024)?!=receipt.entry_hash
        || managed::hash_file(&dir.join("package-lock.json"),32*1024*1024)?!=receipt.lock_hash
    {return Err("npmEntryChanged：npm 运行包或 Node 已改变，请重新检测或安装".into());}
    if receipt.entry!=receipt.launcher {
        // MiMo 官方 npm 安装脚本下载的包内二进制；不再在启动时触发下载或读取PATH。
        Ok(Entry{program:entry.clone(),args_prefix:vec![],entry,node:None})
    }else{
        Ok(Entry{program:receipt.node.clone(),args_prefix:vec![managed::node_argument_path(&entry)?.to_string_lossy().into_owned()],entry,node:Some(receipt.node)})
    }
}

fn node_supported(output:&[u8],min:(u64,u64,u64))->bool{
    let Ok(text)=std::str::from_utf8(output) else{return false;};
    let parts:Vec<_>=text.trim().trim_start_matches('v').split('.').collect();
    if parts.len()!=3 || parts.iter().any(|p|p.is_empty()||!p.bytes().all(|b|b.is_ascii_digit())){return false;}
    let values:Option<Vec<u64>>=parts.iter().map(|v|v.parse().ok()).collect();
    values.is_some_and(|v|(v[0],v[1],v[2])>=min)
}

pub(super) async fn node(root:&Path,id:&str,abort:&mut watch::Receiver<bool>)->Result<(PathBuf,PathBuf),JobError>{
    // 已有应用私有 Node 可继续使用；本流程从不直接下载新的 PE 或修改系统运行时。
    let mut options=Vec::new();
    let resolved=PathBuf::from(crate::util::resolve_command("node"));
    if resolved.is_absolute()&&resolved.is_file(){options.push(resolved);}
    if let Ok(private)=super::native::managed_node_path(root){options.push(private);}
    for candidate in options {
        let node=candidate.canonicalize().map_err(|_|"nodeEntryInvalid".to_string())?;
        let Some(parent)=node.parent() else{continue;};
        let Ok(npm)=managed::checked_path(parent,Path::new("node_modules/npm/bin/npm-cli.js"),false) else{continue;};
        if let Ok(version)=managed::run_node(&node,&["--version".into()],root,abort,Duration::from_secs(8),true).await{
            if node_supported(&version,package(id)?.3){return Ok((node,npm));}
        }
    }
    let min=package(id)?.3;
    Err(format!("nodeVersionUnsupported：该官方 npm 包要求 Node ≥ {}.{}.{}，请更新 Node 后重试",min.0,min.1,min.2).into())
}

async fn official_integrity(id:&str,version:&str)->Result<String,JobError>{
    let package=package(id)?.0;
    let url=format!("https://registry.npmjs.org/{}/{}",package.replace('/',"%2F"),version);
    let version=version.to_owned();
    tokio::task::spawn_blocking(move||{
        let meta=super::fetch_registry_json(&url)?;
        if meta["name"]!=package || meta["version"]!=version {return Err("npmOfficialMetadataMismatch".to_string());}
        meta["dist"]["integrity"].as_str().filter(|v|v.starts_with("sha512-")&&v.len()<256).map(str::to_owned).ok_or("npmOfficialIntegrityMissing".into())
    }).await.map_err(|_|"npmOfficialMetadataInterrupted".to_string())?.map_err(JobError::Failed)
}

pub(super) async fn install(root:&Path,id:&str,version:&str,registry:Option<&str>,abort:&mut watch::Receiver<bool>,log:impl Fn(&str))->Result<Install,JobError>{
    if !valid_version(version){return Err("npmVersionInvalid：请选择确切 npm 版本".to_string().into());}
    let(pkg,script,_,_)=package(id)?;
    let root=root.canonicalize().map_err(|_|"managedRootInvalid".to_string())?;
    let(node,npm)=node(&root,id,abort).await?;
    let integrity=official_integrity(id,version).await?;
    let cache=managed::checked_path(&root,&Path::new("sdk-managed/npm-cache").join(id),true)?;
    let parent=managed::checked_path(&root,&Path::new("sdk-managed/npm").join(id).join("generations"),true)?;
    let value=Install{executor_id:id.into(),generation:uuid::Uuid::new_v4().simple().to_string(),version:version.into()};
    let dir=parent.join(&value.generation);
    fs::create_dir(&dir).map_err(|_|"npmGenerationWriteFailed".to_string())?;
    let result=async{
        fs::write(dir.join("package.json"),serde_json::to_vec(&serde_json::json!({"name":"nestcraft-managed-cli","version":"0.0.0","private":true,"dependencies":{pkg:version}})).map_err(|_|"npmGenerationWriteFailed".to_string())?).map_err(|_|"npmGenerationWriteFailed".to_string())?;
        for f in ["empty.npmrc","empty-global.npmrc"]{fs::write(dir.join(f),b"").map_err(|_|"npmGenerationWriteFailed".to_string())?;}
        let plain=managed::node_argument_path(&dir)?;
        let mut args:Vec<OsString>=vec![managed::node_argument_path(&npm)?.into_os_string(),"install".into(),"--prefix".into(),plain.clone().into_os_string(),"--save-exact".into(),format!("{pkg}@{version}").into(),"--bin-links=false".into(),"--engine-strict".into(),"--package-lock=true".into(),format!("--registry={}",registry.unwrap_or("https://registry.npmjs.org")).into(),"--no-audit".into(),"--no-fund".into(),"--no-update-notifier".into(),"--loglevel=error".into(),"--cache".into(),managed::node_argument_path(&cache)?.into_os_string(),"--userconfig".into(),plain.join("empty.npmrc").into_os_string(),"--globalconfig".into(),plain.join("empty-global.npmrc").into_os_string()];
        // DSH 无生命周期脚本。MiMo/Kimi 官方脚本负责包内发行资源，保留其合法安装过程。
        if id=="dsh"{args.push("--ignore-scripts".into());}
        log("正在通过 npm 安装官方包；旧安装保持可用，完成后单独核对真实入口");
        managed::run_tool(&node,&args,&dir,abort,Duration::from_secs(600),0).await?;
        validate_bundle(&dir,&value,&integrity)?;
        let launcher=format!("node_modules/{pkg}/{script}");
        let launch=managed::checked_path(&dir,Path::new(&launcher),false)?;
        log("npm 安装已返回，正在核对运行包真实版本");
        let output=managed::run_node(&node,&[managed::node_argument_path(&launch)?.into_os_string(),"--version".into()],&dir,abort,Duration::from_secs(180),true).await?;
        verify_version(&output,version)?;
        let actual=if id=="mimo"{
            let relative=format!("node_modules/{pkg}/vendor/mimo.exe");
            managed::checked_path(&dir,Path::new(&relative),false)?;
            relative
        }else{launcher.clone()};
        managed::validate_tree_with_limit(&dir, tree_entry_limit(id))?;
        let receipt=Receipt{schema:1,executor_id:id.into(),package:pkg.into(),generation:value.generation.clone(),version:version.into(),integrity,node_hash:managed::hash_file(&node,256*1024*1024)?,node:node.clone(),launcher_hash:managed::hash_file(&launch,64*1024*1024)?,launcher,entry_hash:managed::hash_file(&dir.join(&actual),512*1024*1024)?,entry:actual,lock_hash:managed::hash_file(&dir.join("package-lock.json"),32*1024*1024)?};
        fs::write(dir.join("nestcraft-npm-v1.json"),serde_json::to_vec(&receipt).map_err(|_|"npmReceiptWriteFailed".to_string())?).map_err(|_|"npmReceiptWriteFailed".to_string())?;
        entry(&root,&value)?;
        if *abort.borrow(){return Err(JobError::Cancelled);}
        Ok::<(),JobError>(())
    }.await;
    if result.is_err(){
        if result.as_ref().is_err_and(managed::job_cleanup_unknown)
            || managed::remove_owned_directory_with_limit(&root, &parent, &value.generation, &dir, tree_entry_limit(id)).is_err() {
            log("未发布的 npm 安装已隔离，待安全回收");
        }
    }
    result?;log("官方 npm 包及真实运行入口已核对，登录和模型调用尚未执行");Ok(value)
}

fn verify_version(output:&[u8],expected:&str)->Result<(),String>{
    static RE_OUT_VERSION: std::sync::LazyLock<regex::Regex> = std::sync::LazyLock::new(|| {
        regex::Regex::new(r"(?:^|[\s:])v?([0-9]+\.[0-9]+\.[0-9]+(?:-[0-9A-Za-z.-]+)?)(?:\s|$)")
            .expect("valid cli version regex")
    });
    let text=std::str::from_utf8(output).map_err(|_|"npmVersionEncodingInvalid")?;
    let found=RE_OUT_VERSION
        .captures_iter(text).any(|caps|caps.get(1).is_some_and(|v|v.as_str()==expected));
    if found{Ok(())}else{Err("npmVersionMismatch：真实 CLI 未报告选定版本，保留旧安装".into())}
}

pub(super) async fn probe_version(root:&Path,value:&Install)->Result<String,String>{
    let entry=entry(root,value)?;
    let parent=managed::checked_path(root,&Path::new("sdk-managed/npm").join(&value.executor_id).join("probes"),true)?;
    let name=uuid::Uuid::new_v4().simple().to_string();let dir=parent.join(&name);fs::create_dir(&dir).map_err(|_|"npmProbeWriteFailed")?;
    let mut args:Vec<OsString>=entry.args_prefix.iter().map(OsString::from).collect();args.push("--version".into());
    let(_sender,mut abort)=watch::channel(false);
    let result=managed::run_node(&entry.program,&args,&dir,&mut abort,Duration::from_secs(25),true).await;
    if !result.as_ref().is_err_and(managed::job_cleanup_unknown){let _=managed::remove_owned_directory(root,&parent,&name,&dir);}
    verify_version(&result.map_err(|_|"npmVersionProbeFailed")?,&value.version)?;Ok(value.version.clone())
}

fn owned_directory(root: &Path, value: &Install) -> Result<PathBuf, String> {
    let dir=generation(root,value)?;
    let r=read_json(&dir,"nestcraft-npm-v1.json",64*1024)?;
    if r["schema"]!=1||r["executor_id"]!=value.executor_id||r["generation"]!=value.generation||r["version"]!=value.version{return Err("npmOwnershipMismatch".into());}
    Ok(dir)
}

pub(super) fn check_uninstall(root: &Path, value: &Install) -> Result<(), String> {
    managed::validate_tree_with_limit(&owned_directory(root, value)?, tree_entry_limit(&value.executor_id))
}

pub(super) fn uninstall(root: &Path, value: &Install) -> Result<(), String> {
    let dir = owned_directory(root, value)?;
    managed::remove_owned_directory_with_limit(
        root,
        dir.parent().ok_or("npmGenerationInvalid")?,
        &value.generation,
        &dir,
        tree_entry_limit(&value.executor_id),
    )
}

#[cfg(test)]mod tests{
    use super::*;
    #[test]fn official_package_identity_and_semver_are_closed(){
        assert!(package("zcode").is_err());assert!(package("antigravity").is_err());assert_eq!(package("kimi").unwrap().0,"@moonshot-ai/kimi-code");
        assert_eq!(tree_entry_limit("dsh"), 150_000);
        assert_eq!(tree_entry_limit("kimi"), 100_000);
        for v in ["latest","../x","2.9.1;whoami","2.9","-1.0.0"]{assert!(!valid_version(v));}
        assert!(valid_version("2.9.1"));assert!(valid_version("0.2.2-rc.5"));
    }
    #[test]fn runtime_and_version_checks_are_exact(){
        assert!(node_supported(b"v22.19.0\n",(22,19,0)));assert!(!node_supported(b"v22.18.9",(22,19,0)));assert!(!node_supported(b"v26.0.0-rc.1",(22,19,0)));
        assert!(verify_version(b"Kimi Code 2.9.1\n","2.9.1").is_ok());assert!(verify_version(b"v2.9.10","2.9.1").is_err());
    }
    #[tokio::test]
    #[ignore="显式下载官方 npm 包，在隔离根安装/版本/租约/卸载，不调用模型"]
    async fn official_npm_lifecycle(){
        let root=std::env::var_os("CR139_LIVE_ROOT").map(PathBuf::from).expect("isolated root");
        assert!(root.is_absolute());fs::create_dir_all(&root).unwrap();let root=root.canonicalize().unwrap();
        let id=std::env::var("CR139_LIVE_ID").unwrap_or("kimi".into());let version=std::env::var("CR139_LIVE_VERSION").unwrap_or("2.9.1".into());
        let(_sender,mut abort)=watch::channel(false);
        let value=install(&root,&id,&version,None,&mut abort,|line|println!("{line}")).await.unwrap();
        assert_eq!(probe_version(&root,&value).await.unwrap(),version);
        let conn=rusqlite::Connection::open_in_memory().unwrap();
        conn.execute_batch("CREATE TABLE setting_default(scope TEXT,key TEXT,value TEXT,updatedAt INTEGER,PRIMARY KEY(scope,key));CREATE TABLE cli_sdk(id TEXT PRIMARY KEY,package TEXT,enabled INTEGER,installState TEXT,version TEXT,path TEXT,updatedAt INTEGER);").unwrap();
        conn.execute("INSERT INTO cli_sdk VALUES(?1,'',1,'unknown',NULL,NULL,1)",[&id]).unwrap();
        let mut record=super::super::catalog::load_record(&conn,&id).unwrap();record.npm_install=Some(value.clone());
        record=super::super::catalog::detect_record(record,&root).await;
        assert!(record.last_attempt.as_ref().unwrap().reason_code.is_none(),"{:?}",record.last_attempt);
        super::super::catalog::save_record(&conn,&record).unwrap();
        let instance=record.last_success.as_ref().unwrap().clone();
        let lease=super::super::lease_external_instance(&conn,&root,&id,&instance.instance_id,record.revision).unwrap();
        assert!(super::super::lock_external_operation(&root,&id).is_err());drop(lease);
        fs::write(root.join("user-history-sentinel"),b"retained").unwrap();
        if std::env::var_os("CR139_KEEP_INSTALL").is_none(){uninstall(&root,&value).unwrap();assert!(!Path::new(&instance.path).exists());}
        assert_eq!(fs::read(root.join("user-history-sentinel")).unwrap(),b"retained");
        fs::write(root.join(format!("npm-lifecycle-{id}.json")),serde_json::to_vec_pretty(&serde_json::json!({"executorId":id,"version":version,"install":value,"instance":instance,"actualNpm":true,"versionVerified":true,"leaseBlocksUpdate":true,"userHistoryPreserved":true,"modelCalls":0})).unwrap()).unwrap();
    }
}
