"""CR-139：编译同源 SDK 模块，隔离全应用的无关原生宿主依赖。"""
from pathlib import Path
import hashlib
import json
import re
import subprocess

ROOT = Path(__file__).resolve().parents[1]
WORK = ROOT / "docs/tmp/cr139-sdk-harness"
WORK.mkdir(parents=True, exist_ok=True)
(WORK / "src/sdk").mkdir(parents=True, exist_ok=True)
manifest = '''[package]
name = "cr139-sdk-verifier"
version = "0.0.0"
edition = "2021"
[dependencies]
serde = {version="1",features=["derive"]}
serde_json = "1"
rusqlite = {version="0.32",features=["bundled"]}
tokio = {version="1",features=["rt-multi-thread","macros","process","io-util","sync","time","fs"]}
uuid = {version="1",features=["v4"]}
sha2 = "0.10"
regex = "1"
walkdir = "2"
ureq = {version="2",features=["json"]}
zip = {version="2",default-features=false,features=["deflate"]}
[target.'cfg(windows)'.dependencies]
windows-sys = {version="0.61.2",features=["Win32_Foundation","Win32_System_JobObjects","Win32_Security"]}
'''
(WORK / "Cargo.toml").write_text(manifest, encoding="utf-8")
sources = ["src-tauri/src/commands/sdk.rs"] + [f"src-tauri/src/commands/sdk/{name}.rs" for name in ["catalog", "managed", "native", "npm"]]
hashes = {}
for source in sources:
    data = (ROOT / source).read_bytes()
    hashes[source] = hashlib.sha256(data).hexdigest()
    text = data.decode("utf-8").replace("\r\n", "\n").replace("#[tauri::command]\n", "")
    destination = WORK / "src" / ("sdk.rs" if source.endswith("commands/sdk.rs") else f"sdk/{Path(source).name}")
    destination.write_text(text, encoding="utf-8")
models = (ROOT / "src-tauri/src/models.rs").read_text(encoding="utf-8")
begin = models.rfind("#[derive", 0, models.index("pub struct SdkState"))
end = models.index("// ---------- 能力", begin)
model_types = models[begin:end]
driver_source = (ROOT / "src-tauri/src/commands/external_chat/driver.rs").read_text(encoding="utf-8")
release_contract = re.search(r"pub\(crate\) fn supports_release\([^}]+\n\}", driver_source).group(0)
hashes["src-tauri/src/commands/external_chat/driver.rs"] = hashlib.sha256(driver_source.encode()).hexdigest()
(WORK / "src/lib.rs").write_text('''#![allow(dead_code)]
pub mod models {
use serde::{Serialize,Deserialize};
pub fn now_ms()->i64 {std::time::SystemTime::now().duration_since(std::time::UNIX_EPOCH).unwrap().as_millis() as i64}
pub fn new_id(prefix:&str)->String {format!("{prefix}-{}",uuid::Uuid::new_v4().simple())}
''' + model_types + '''
}
pub mod db {
use std::sync::{Mutex,MutexGuard};
static DB:Mutex<Option<rusqlite::Connection>>=Mutex::new(None);
pub fn conn()->Result<MutexGuard<'static,Option<rusqlite::Connection>>,String> {DB.lock().map_err(|_|"fixture db lock".into())}
pub fn data_dir()->Result<std::path::PathBuf,String> {std::env::var_os("CR139_SDK_ROOT").map(std::path::PathBuf::from).ok_or("fixture root unset".into())}
}
#[path="''' + str(ROOT / "src-tauri/src/util.rs").replace("\\", "/") + '''"] pub mod util;
pub mod sdk;
pub mod commands {pub mod external_chat {pub mod driver {
''' + release_contract + '''
}}}
''', encoding="utf-8")
(WORK / "source-hashes.json").write_text(json.dumps(hashes, indent=2), encoding="utf-8")
cmd = ["cargo", "test", "--manifest-path", str(WORK / "Cargo.toml"), "--offline", "--", "--test-threads=1"]
result = subprocess.run(cmd, cwd=ROOT)
raise SystemExit(result.returncode)
