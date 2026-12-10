import assert from 'node:assert/strict';
import { execFileSync, spawn } from 'node:child_process';
import { createHash } from 'node:crypto';
import { copyFileSync, existsSync, mkdirSync, mkdtempSync, readFileSync, realpathSync, writeFileSync } from 'node:fs';
import { createServer } from 'node:http';
import { tmpdir } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import { pathToFileURL } from 'node:url';
import { setTimeout as pause } from 'node:timers/promises';

const candidate = realpathSync(resolve(process.argv[2] ?? 'target/debug/agent-workbench.exe'));
const out = resolve(process.env.CR145_NATIVE_OUT ?? 'docs/Test/screenshots/cr145/native-result.json');
const root = mkdtempSync(join(tmpdir(), 'nestcraft-cr145-native-'));
const exe = join(root, 'NestCraft.exe');
copyFileSync(candidate, exe);
const repo = join(root, 'project');
mkdirSync(repo);
for (const name of ['webview', 'tmp', 'local', 'roaming', 'bin']) mkdirSync(join(root, name));
writeFileSync(join(root, 'portable.marker'), 'portable');
const git = args => execFileSync('git', ['-c', 'commit.gpgsign=false', '-c', 'core.hooksPath=NUL', ...args], { cwd: repo, encoding: 'utf8', windowsHide: true }).trim();
git(['init', '--quiet', '-b', 'main']);
writeFileSync(join(repo, 'tracked.txt'), 'cr145-committed-baseline');
git(['add', 'tracked.txt']);
git(['-c', 'user.name=fixture', '-c', 'user.email=fixture@example.invalid', 'commit', '-qm', 'fixture']);
writeFileSync(join(repo, 'tracked.txt'), 'cr145-source-staged');
git(['add', 'tracked.txt']);
writeFileSync(join(repo, 'tracked.txt'), 'cr145-source-dirty');
writeFileSync(join(repo, 'not-committed.txt'), 'stay primary');
const initial = git(['status', '--porcelain', '--branch']);
const mock = join(root, 'bin', 'codex.exe');
const mockCode = join(root, 'bin', 'codex.rs');
writeFileSync(mockCode, String.raw`
use std::io::Read;
fn main() {
 if std::env::args().any(|arg| arg == "--version") { println!("9.9.9-mock"); return; }
 let resumed = std::env::args().any(|arg| arg == "resume");
 let mut input = String::new(); std::io::stdin().read_to_string(&mut input).unwrap();
 std::fs::write("child-working-dir.txt", if resumed { "resumed" } else { "created" }).unwrap();
 println!("{{\"type\":\"thread.started\",\"thread_id\":\"019a04b2-690b-7f0a-a23c-4eb884342645\"}}");
 println!("{{\"type\":\"turn.started\"}}");
 println!("{{\"type\":\"item.completed\",\"item\":{{\"type\":\"agent_message\",\"text\":\"CR145_REAL_CHILD\"}}}}");
 println!("{{\"type\":\"turn.completed\",\"usage\":{{\"input_tokens\":5,\"output_tokens\":4}}}}");
}
`);
execFileSync('rustc', [mockCode, '-o', mock], { windowsHide: true });
const listen = server => new Promise((done, fail) => { server.once('error', fail); server.listen(0, '127.0.0.1', () => done(server.address().port)); });
const until = async (read, description, timeout = 25000) => {
  const end = Date.now() + timeout;
  while (Date.now() < end) { const value = await read(); if (value) return value; await pause(90); }
  throw Error(`等待超时：${description}`);
};
const evidence = { sha256: createHash('sha256').update(readFileSync(exe)).digest('hex'), checks: [], browser: '', files: [], startedAt: new Date().toISOString() };
const reads = [];
const server = createServer(async (request, response) => {
  if (request.url !== '/v1/chat/completions') return response.writeHead(404).end();
  try {
    let raw = ''; for await (const chunk of request) raw += chunk.toString();
    const body = JSON.parse(raw);
    const tool = body.messages.findLast(row => row.role === 'tool');
    const canRead = body.tools?.some(row => row.function?.name === 'fs_read');
    if (tool) reads.push(tool.content);
    const call = !tool && canRead;
    const delta = call ? { tool_calls: [{ index: 0, id: 'cr145-file-tool', type: 'function', function: { name: 'fs_read', arguments: '{"path":"tracked.txt"}' } }] } : { content: 'CR145_LOOPBACK_PLATFORM' };
    response.writeHead(200, { 'content-type': 'text/event-stream' });
    response.end(`data: ${JSON.stringify({ choices: [{ index: 0, delta, finish_reason: call ? 'tool_calls' : 'stop' }], usage: { prompt_tokens: 20, completion_tokens: 4 } })}\n\ndata: [DONE]\n\n`);
  } catch (error) { response.writeHead(500).end(String(error)); }
});
const endpoint = `http://127.0.0.1:${await listen(server)}`;
const proxy = createServer((_req, res) => res.writeHead(502).end());
proxy.on('connect', (_req, socket) => socket.end('HTTP/1.1 502 Blocked\r\n\r\n'));
const block = `http://127.0.0.1:${await listen(proxy)}`;
const env = { ...process.env };
for (const name of Object.keys(env)) if (/^(SMOKE_|TAURI_SMOKE$|WEBVIEW2_|OPENAI_|ANTHROPIC_|CLAUDE_|CODEX_|XAI_|GROK_|TIERFLOW_|AGENT_WORKBENCH_|HTTP_PROXY$|HTTPS_PROXY$|ALL_PROXY$|NO_PROXY$)/i.test(name)) delete env[name];
Object.assign(env, { TAURI_SMOKE: '1', SMOKE_KEEP_DB: '1', SMOKE_MOCKBIN: join(root, 'bin'), APPDATA: join(root, 'roaming'), LOCALAPPDATA: join(root, 'local'), TEMP: join(root, 'tmp'), TMP: join(root, 'tmp'),
  WEBVIEW2_USER_DATA_FOLDER: join(root, 'webview'), HTTP_PROXY: block, HTTPS_PROXY: block, ALL_PROXY: block, NO_PROXY: '127.0.0.1,localhost,tauri.localhost' });
const playwright = process.env.CR145_PLAYWRIGHT_MODULE ?? 'C:/Users/gaohu/AppData/Local/npm-cache/_npx/e41f203b7505f1fb/node_modules/playwright/index.mjs';
const { chromium } = await import(pathToFileURL(playwright).href);
let app, browser, page;
const invoke = (name, params = {}) => page.evaluate(([n, p]) => window.__TAURI_INTERNALS__.invoke(n, p), [name, params]);
async function start() {
  const sock = createServer(); const port = await listen(sock);
  await new Promise(done => sock.close(done));
  app = spawn(exe, [], { cwd: root, windowsHide: true, stdio: 'ignore', env: { ...env, WEBVIEW2_ADDITIONAL_BROWSER_ARGUMENTS: `--remote-debugging-port=${port} --remote-allow-origins=*` } });
  const url = `http://127.0.0.1:${port}`;
  await until(async () => {
    if (app.exitCode !== null) throw Error(`隔离桌面程序退出：${app.exitCode}`);
    try { return (await (await fetch(`${url}/json/list`, { signal: AbortSignal.timeout(750) })).json()).some(tab => tab.type === 'page'); } catch { return false; }
  }, '真实 WebView2 端口', 40000);
  browser = await chromium.connectOverCDP(url, { timeout: 12000 });
  page = await until(() => browser.contexts().flatMap(context => context.pages()).find(tab => /tauri[.:]/.test(tab.url())), '正式页面');
  await page.locator('.nav-item').first().waitFor({ timeout: 40000 });
  assert.equal(await invoke('ping'), 'pong');
  assert.equal(realpathSync(await invoke('app_data_dir')), realpathSync(join(root, 'data')));
  const cdp = await page.context().newCDPSession(page);
  evidence.browser = (await cdp.send('Browser.getVersion')).product;
}
async function stop() {
  if (!app || app.exitCode !== null) return;
  await invoke('window_request_close');
  const token = await until(() => invoke('window_pending_close'), '正常关闭请求');
  void invoke('window_confirm_close', { token }).catch(() => {});
  await until(() => app.exitCode !== null, '隔离桌面退出');
  assert.equal(app.exitCode, 0);
  await browser.close().catch(() => {});
  app = undefined;
}
const pass = name => { evidence.checks.push(name); console.log(`通过：${name}`); };
async function send(sessionId, expected, content = '检验会话工作目录', refs = []) {
  await page.evaluate(({ sessionId, expected, content, refs }) => {
    const ipc = window.__TAURI_INTERNALS__;
    const run = window.cr145TestTurn = { frames: [], error: null, returned: false };
    const id = ipc.transformCallback(envelope => {
      if ('end' in envelope) ipc.unregisterCallback(id);
      else if (envelope.message) run.frames.push(envelope.message);
    });
    void ipc.invoke('chat_send', { payload: { sessionId, content, refs, attachments: [] }, channel: `__CHANNEL__:${id}`, worktreeExpected: expected })
      .then(() => { run.returned = true; }).catch(error => { run.error = String(error); });
  }, { sessionId, expected, content, refs });
  return until(async () => {
    const snapshot = await page.evaluate(() => window.cr145TestTurn);
    return snapshot && (snapshot.error || snapshot.frames.some(frame => ['done', 'error'].includes(frame.type))) ? snapshot : null;
  }, '会话终态');
}
function completed(result) { assert.equal(result.error, null, JSON.stringify(result)); assert(result.frames.some(frame => frame.type === 'done'), JSON.stringify(result)); }

try {
  await start();
  const project = await invoke('create_project', { name: 'CR145 本地编码项目', kind: 'code', rootUri: repo });
  const status = id => invoke('chat_worktree_status', { projectId: project.id, sessionId: id });
  const select = (id, enabled) => invoke('chat_worktree_set', { projectId: project.id, sessionId: id, enabled });
  assert.equal((await status(null)).canChange, true);
  const cli = await invoke('chat_session_create', { projectId: project.id, runner: 'cli', cliId: 'codex' });
  assert.equal((await select(cli.id, true)).state, 'planned');
  assert(!existsSync(join(root, 'chat-worktrees')));
  assert.equal((await select(cli.id, false)).state, 'local');
  assert.equal((await select(cli.id, true)).state, 'planned');
  pass('真实 IPC 能选择和撤销，选中本身不建树');
  const mismatched = await send(cli.id, false);
  assert.match(mismatched.error ?? '', /工作区设置已变化/);
  assert.equal((await invoke('chat_messages', { sessionId: cli.id })).length, 0);
  completed(await send(cli.id, true));
  const first = await status(cli.id);
  assert.equal(first.state, 'ready'); assert(first.path.startsWith(join(root, 'chat-worktrees')));
  assert.equal(readFileSync(join(first.path, 'child-working-dir.txt'), 'utf8'), 'created');
  assert.equal(readFileSync(join(first.path, 'tracked.txt'), 'utf8'), 'cr145-committed-baseline');
  assert(!existsSync(join(first.path, 'not-committed.txt')));
  assert(!existsSync(join(repo, 'child-working-dir.txt')));
  assert.equal(git(['status', '--porcelain', '--branch']), initial);
  pass('内置 Codex 适配真实启动本机合成 CLI，工作树写入与源文件及暂存区隔离');

  const provider = await invoke('provider_save', { draft: { name:'CR145 回环夹具', protocol:'openai', apiMode:'Chat', disabled:false,
    endpoints:[{protocol:'openai',baseUrl:`${endpoint}/v1`,enabled:true}], keys:[{alias:'回环专用占位',secret:'cr145-local-placeholder',enabled:true,protocol:'',models:[]}],
    models:[{modelId:'cr145-fixture',displayName:'回环模型',text:true,vision:false,imageGen:false,efforts:{medium:'medium'},defaultEffort:'medium',contextWindow:131072,maxTokens:2048}] } });
  const platform = await invoke('chat_session_create', { projectId: project.id, runner: 'platform', providerId: provider, modelId: 'cr145-fixture', ordinaryDefaults: true });
  assert.equal((await select(platform.id, true)).state, 'planned');
  completed(await send(platform.id, true, '从当前工作目录读取 tracked.txt。', [{ kind: 'file', objectId: join(repo, 'tracked.txt'), display: 'tracked.txt' }]));
  const second = await status(platform.id);
  assert.equal(second.state, 'ready'); assert.notEqual(second.path, first.path);
  assert(!existsSync(join(second.path, 'child-working-dir.txt')));
  assert(reads.some(value => value.includes('cr145-committed-baseline')), JSON.stringify(reads));
  assert(reads.every(value => !value.includes('cr145-source-dirty')));
  pass('平台运行时实际读取第二个 Worktree，绝对文件引用转换且无跨会话写入');

  await stop(); await start();
  assert.equal((await status(cli.id)).path, first.path);
  completed(await send(cli.id, true, '继续检查独立目录。'));
  assert.equal(readFileSync(join(first.path, 'child-working-dir.txt'), 'utf8'), 'resumed');
  assert.equal((await status(platform.id)).path, second.path);
  await assert.rejects(invoke('chat_session_fork', {id:cli.id}), /Worktree 会话暂不支持分叉/);
  await assert.rejects(select(cli.id, false), /已开始的会话不能切换工作区/);
  pass('宿主完全重启后续接同一个 cwd 和 CLI 线程，禁止切换与分叉');

  const messages = (await invoke('chat_messages', {sessionId:platform.id})).length;
  assert(second.path.startsWith(join(root, 'chat-worktrees')));
  git(['worktree', 'remove', '--', second.path]);
  assert.equal((await status(platform.id)).state, 'missing');
  await invoke('chat_session_update', {id:platform.id,draft:'保留此草稿'});
  assert.match((await send(platform.id, true)).error ?? '', /Worktree 已失效/);
  assert.equal((await invoke('chat_messages', {sessionId:platform.id})).length, messages);
  assert.equal((await invoke('chat_session_get', {id:platform.id})).draft, '保留此草稿');
  await invoke('chat_session_delete', {id:cli.id});
  assert(existsSync(join(first.path, 'child-working-dir.txt')));
  assert.equal(git(['status', '--porcelain', '--branch']), initial);
  pass('目录失效拒绝发送且保留历史和草稿；删除会话保留工作成果');

  if (process.env.CR146_NATIVE_UI === '1') {
    const card = page.getByRole('article', { name: '打开项目 CR145 本地编码项目' });
    if (!await card.isVisible()) {
      await page.getByRole('button', { name: '首页', exact: true }).click();
      await page.locator('.nav-item:visible').filter({ hasText: '项目管理' }).click();
    }
    await card.getByRole('button', { name: '打开', exact: true }).click();
    const input = page.locator('textarea.chat-ta:visible').first();
    const composer = input.locator('xpath=ancestor::*[contains(@class, "chat-composer-wrap")]');
    await input.waitFor();
    await page.getByRole('button', { name: '新会话', exact: true }).filter({ visible: true }).first().click();
    const localMode = composer.getByRole('button', { name: '工作区：本地' });
    await localMode.waitFor();
    await composer.getByRole('button', { name: '当前分支：main' }).waitFor();
    await input.fill('从桌面会话输入框检查当前工作区。');
    await localMode.click();
    await page.getByRole('menuitemradio', { name: /工作树/ }).click();
    await composer.getByText('首发创建', { exact: true }).waitFor();
    assert.equal(await input.inputValue(), '从桌面会话输入框检查当前工作区。');
    await composer.getByRole('button', { name: '发送', exact: true }).click();
    const branchTrigger = composer.locator('.chat-workspace-repository');
    await composer.getByRole('button', { name: /分离 HEAD/ }).waitFor();
    await composer.getByRole('button', { name: '工作区：工作树' }).click();
    const path = await page.getByRole('dialog', { name: '会话工作区' }).locator('code').innerText();
    assert(path.startsWith(join(root, 'chat-worktrees')) && existsSync(join(path, 'tracked.txt')));
    assert.equal(git(['status', '--porcelain', '--branch']), initial);
    await page.keyboard.press('Escape');
    git(['-C', path, 'switch', '-c', 'feature/cr146-worktree']);
    await branchTrigger.click();
    await composer.getByRole('button', { name: '当前分支：feature/cr146-worktree' }).waitFor();
    await page.getByRole('menuitem', { name: 'feature/cr146-worktree', exact: true }).waitFor();
    await page.keyboard.press('Escape');
    assert.equal(git(['branch', '--show-current']), 'main');
    const screenshot = 'native-project-worktree.png';
    mkdirSync(dirname(out), { recursive: true });
    await composer.screenshot({ path: join(dirname(out), screenshot) });
    evidence.files.push(screenshot);
    pass('桌面输入框左侧管理工作树和路径，右侧显示独立目录的分离 HEAD 或实际分支');
  }
} catch (error) {
  evidence.error = error.stack ?? String(error);
  console.error(evidence.error);
  process.exitCode = 1;
} finally {
  try { await stop(); } catch (error) { app?.kill(); evidence.cleanup = String(error); }
  await browser?.close().catch(() => {});
  server.close(); proxy.close();
  mkdirSync(dirname(out), { recursive: true });
  writeFileSync(out, JSON.stringify(evidence, null, 2));
}
