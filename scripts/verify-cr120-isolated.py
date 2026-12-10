"""运行正式模型检测与选路模块的隔离测试，保留旧 CR-120 验证记录。"""
from pathlib import Path
import shutil
import subprocess

root = Path(__file__).resolve().parents[1]
src = root / 'src-tauri'
production = src / 'src/commands'
lab = root / 'docs/tmp/cr120-probe-isolated'
cmd = lab / 'src/commands'
cmd.mkdir(parents=True, exist_ok=True)
(lab / 'tests/fixtures').mkdir(parents=True, exist_ok=True)
shutil.copytree(production / 'model_probe', cmd / 'model_probe', dirs_exist_ok=True)
for name in ('client_identity.rs', 'model_route.rs', 'model_probe_cr108_tests.rs'):
    shutil.copy2(production / name, cmd / name)
shutil.copy2(src / 'src/models.rs', lab / 'src/models.rs')
shutil.copy2(src / 'tests/fixtures/cr120-reference-replay.json', lab / 'tests/fixtures/cr120-reference-replay.json')

# 仅移除 Tauri 命令入口；请求、选路、SQL 读取与评分使用正式代码。
source = (production / 'model_probe.rs').read_text(encoding='utf-8')
start = source.index('#[tauri::command]\npub async fn model_probe_run(')
end = source.index('fn run_probes(', start)
source = (source[:start] + source[end:]).replace('#[tauri::command]\n', '')
(cmd / 'model_probe.rs').write_text(source, encoding='utf-8')
provider = (production / 'providers.rs').read_text(encoding='utf-8')
start = provider.index('pub(crate) fn load_providers_inner(')
end = provider.index('\n#[tauri::command]', start)
(cmd / 'providers.rs').write_text(
    'use crate::models::{Provider,ProviderKey,ProviderEndpoint,ModelConfig};\n'
    + provider[start:end], encoding='utf-8')
(cmd / 'mod.rs').write_text('pub mod model_probe;\nmod providers;\nmod model_route;\nmod client_identity;\n', encoding='utf-8')
(lab / 'src/lib.rs').write_text('''#![allow(dead_code, unused_variables)]
extern crate self as tauri;
pub use url::Url;
mod commands;
mod models;
mod db {
    use std::sync::{LazyLock, Mutex, MutexGuard};
    static DB: LazyLock<Mutex<Option<rusqlite::Connection>>> = LazyLock::new(Mutex::default);
    pub fn conn() -> Result<MutexGuard<'static, Option<rusqlite::Connection>>, String> {
        DB.lock().map_err(|e| e.to_string())
    }
}
''', encoding='utf-8')
(lab / 'Cargo.toml').write_text('''[package]
name="bug051-probe-verifier"
version="0.1.0"
edition="2021"
[dependencies]
serde={version="1",features=["derive"]}
serde_json="1"
sha2="0.10"
regex="1"
uuid={version="1",features=["v4"]}
chrono={version="0.4",features=["serde"]}
ureq={version="2",features=["json"]}
url="2"
rusqlite={version="0.32",features=["bundled"]}
''', encoding='utf-8')
result = subprocess.run([
    'cargo', 'test', '--offline', '--manifest-path', str(lab / 'Cargo.toml'),
    '--target-dir', str(root / 'docs/tmp/cr120-test-target'), '--', '--test-threads=1',
], cwd=root, stdout=subprocess.PIPE, stderr=subprocess.STDOUT, timeout=240)
(lab / 'isolated.log').write_bytes(result.stdout)
print(result.stdout.decode('utf-8', errors='replace'))
raise SystemExit(result.returncode)
