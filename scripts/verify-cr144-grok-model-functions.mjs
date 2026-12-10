import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { mkdirSync, readFileSync, readdirSync, statSync, writeFileSync } from 'node:fs';
import { resolve, join } from 'node:path';

const root = resolve('.');
const output = join(root, 'docs/Test/cr144-grok-model-functions');
mkdirSync(output, { recursive: true });
const rawSource = readFileSync('src-tauri/src/commands/dispatch.rs', 'utf8');
const source = rawSource.replaceAll('\r\n', '\n');
const part = (start, end) => {
  const first = source.indexOf(start);
  const last = source.indexOf(end, first + start.length);
  assert(first >= 0 && last > first, `${start} 的生产源边界无效`);
  return source.slice(first, last);
};
const pathLiteral = path => JSON.stringify(path.replaceAll('\\', '/'));
const functions = `#![allow(dead_code)]
use std::collections::BTreeMap;
use std::path::PathBuf;
#[path = ${pathLiteral(join(root, 'src-tauri/src/models.rs'))}]
mod models;
mod commands {
    pub mod cli_ssh_approval { pub const TOOL_TIMEOUT_SEC: u64 = 300; }
    #[path = ${pathLiteral(join(root, 'src-tauri/src/commands/model_route.rs'))}]
    pub mod model_route;
}
${part('fn make_temp_dir(', 'fn write_private(')}
${part('fn write_private(', 'fn toml_str(')}
${part('fn toml_str(', '#[derive(Clone)]\nstruct McpRow')}
${part('#[derive(Clone)]\nstruct McpRow', 'fn enabled_mcp_servers(')}
${part('fn grok_mcp_config_toml(', '/// CR-064：把 grok MCP')}
${part('fn grok_provider_model(', '/// 注入 MCP 与 Skill')}
`;
const harness = `${functions}
#[path = ${pathLiteral(join(root, 'src-tauri/src/commands/dispatch_grok_model_tests.rs'))}]
mod tests;
`;
const harnessPath = join(output, 'functions.rs');
writeFileSync(harnessPath, harness);
const dependencies = join(root, 'src-tauri/target/debug/deps');
const args = ['--test', '--edition=2021', harnessPath, '-L', `dependency=${dependencies}`, '-o', join(output, 'functions.exe')];
for (const library of ['serde', 'serde_json', 'chrono', 'uuid']) {
  const matches = readdirSync(dependencies).filter(name => name.startsWith(`lib${library}-`) && name.endsWith('.rlib'))
    .sort((left, right) => statSync(join(dependencies, right)).mtimeMs - statSync(join(dependencies, left)).mtimeMs);
  assert(matches.length, `缺少已构建依赖 ${library}`);
  args.push('--extern', `${library}=${join(dependencies, matches[0])}`);
}
const compiled = spawnSync('rustc', args, { encoding: 'utf8', windowsHide: true, timeout: 90000 });
writeFileSync(join(output, 'compile.log'), `${compiled.stdout ?? ''}${compiled.stderr ?? ''}`);
if (compiled.status !== 0) {
  console.error(compiled.stderr);
  process.exit(compiled.status ?? 1);
}
const execution = spawnSync(join(output, 'functions.exe'), ['--test-threads=1'], { encoding: 'utf8', windowsHide: true, timeout: 30000 });
writeFileSync(join(output, 'tests.log'), `${execution.stdout ?? ''}${execution.stderr ?? ''}`);
const emitterPath = join(output, 'emitter.rs');
writeFileSync(emitterPath, `${functions}
fn main() {
    let values: Vec<String> = std::env::args().skip(1).collect();
    assert_eq!(values.len(), 3);
    if values[2] == "route-chat" {
        let candidate = models::ModelCandidate {
            provider_id: "__route_groups__".into(), provider_name: "路由组".into(), protocol: "openai".into(),
            model_row_id: "fixture-route".into(), model_id: values[0].clone(), display_name: "合成路由模型".into(),
            vision: false, efforts: Default::default(), default_effort: None, context_window: Some(32768), max_tokens: Some(2048),
        };
        print!("{}", grok_route_model_config(&candidate, &values[1]));
        return;
    }
    let api = match values[2].as_str() { "responses" => "Responses", "chat_completions" => "Chat", _ => panic!("无效的测试请求格式") };
    let provider: models::Provider = serde_json::from_value(serde_json::json!({
        "id":"fixture-provider", "name":"合成供应商", "protocol":"openai",
        "apiMode":api, "disabled":false,
        "headersJson":null,"fingerprintJson":null,
        "keys":[{"id":"fixture-key","masked":"placeholder","enabled":true,"protocol":"","models":[]}],
        "endpoints":[{"id":"fixture-endpoint","protocol":"openai","baseUrl":values[1],"enabled":true}],
        "models":[{"id":"fixture-model","providerId":"fixture-provider","modelId":values[0],"displayName":"合成模型",
            "text":true,"vision":false,"imageGen":false,"efforts":{},"contextWindow":32768,"maxTokens":2048}]
    })).unwrap();
    let (candidate, backend) = grok_provider_model(&[provider], "fixture-provider", &values[0]).unwrap();
    print!("{}", grok_model_config(&candidate, &values[1], backend));
}
`);
const emitterArgs = args.filter(value => value !== '--test').map(value => value === harnessPath ? emitterPath
  : value === join(output, 'functions.exe') ? join(output, 'emitter.exe') : value);
const emitter = spawnSync('rustc', emitterArgs, { encoding: 'utf8', windowsHide: true, timeout: 90000 });
writeFileSync(join(output, 'emitter-compile.log'), `${emitter.stdout ?? ''}${emitter.stderr ?? ''}`);
assert.equal(emitter.status, 0, emitter.stderr);
const report = { sourceSha256: createHash('sha256').update(source).digest('hex'), compiled: compiled.status, tests: execution.status,
  emitter: join(output, 'emitter.exe'), emitterCompiled: emitter.status,
  scope: '编译真实 models/model_route 模块以及逐字提取的生产声明/写配置函数，执行正式新增测试；非完整 crate 或实装 CLI 测试',
  output: execution.stdout, sourceStillEqual: readFileSync('src-tauri/src/commands/dispatch.rs', 'utf8') === rawSource };
writeFileSync(join(output, 'results.json'), JSON.stringify(report, null, 2));
console.log(JSON.stringify(report, null, 2));
process.exitCode = execution.status ?? 1;
