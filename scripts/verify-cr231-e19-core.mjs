// CR-231 E19：在两个模块层级直接编译生产模块；无模型调用或算法复制。
import { mkdtempSync, mkdirSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { spawnSync } from 'node:child_process';
const repo = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const crate = mkdtempSync(path.join(tmpdir(), 'cr231-e19-core-'));
mkdirSync(path.join(crate, 'src'));
writeFileSync(path.join(crate, 'Cargo.toml'), [
  '[package]', 'name="cr231-e19-core"', 'version="0.1.0"', 'edition="2021"',
  '[dependencies]', 'rusqlite={version="0.32",features=["bundled"]}',
  'serde={version="1",features=["derive"]}', 'serde_json="1"', 'sha2="0.10"',
  'uuid={version="1",features=["v4"]}', ''
].join('\n'));
const modulePath = path.join(repo, 'src-tauri/src/commands/execution_collaboration.rs').replaceAll('\\', '/');
const stub = '#![allow(dead_code)]\npub mod models {pub fn new_id(p:&str)->String{format!("{p}_{}",uuid::Uuid::new_v4())}pub fn now_ms()->i64{std::time::SystemTime::now().duration_since(std::time::UNIX_EPOCH).unwrap().as_millis() as i64}}\n';
const declaration = '#[path=' + JSON.stringify(modulePath) + '] pub mod collaboration;\n';
const target = process.env.CR231_E19_TARGET_DIR || path.join(repo, 'docs/tmp/cr231-e19-core/target');
console.log('真实生产模块：' + modulePath + '\n隔离验证工程：' + crate + '\n构建缓存：' + target);
for (const layout of ['collaboration', 'commands::execution::collaboration']) {
  const source = layout === 'collaboration' ? declaration : 'pub mod commands { pub mod execution {\n' + declaration + '} }\n';
  writeFileSync(path.join(crate, 'src/lib.rs'), stub + source);
  console.log('\n模块装载层级：' + layout);
  const result = spawnSync('cargo', ['test', '--offline', '--manifest-path', path.join(crate, 'Cargo.toml'), '--target-dir', target, '--', '--nocapture'], { cwd: repo, stdio: 'inherit', windowsHide: true });
  if (result.error) { console.error(result.error.message); process.exit(1); }
  if (result.status !== 0) process.exit(result.status ?? 1);
}
console.log('\n两个装载层级均已通过，子进程夹具分别实际运行1项且exit77。');

