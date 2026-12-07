import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { createRequire } from 'node:module';
import { randomUUID } from 'node:crypto';
import { copyFileSync, mkdirSync, mkdtempSync, readFileSync, realpathSync, renameSync, writeFileSync } from 'node:fs';
import { createServer } from 'node:net';
import { tmpdir } from 'node:os';
import { isAbsolute, join, relative, resolve, sep } from 'node:path';

const require = createRequire(import.meta.url);
const { chromium } = require(process.env.CR129_PLAYWRIGHT_DIR || 'playwright');
const exe = resolve(process.argv[2] || 'src-tauri/target/debug/agent-workbench.exe');
// Non-smoke startup can migrate legacy app data. Use only the test build whose
// Tauri identifier is com.agentworkbench.cr129test for the scheduler scenario.
const schedulerMode = process.argv.includes('--isolated-scheduler-build');
const publicationMode = process.argv.includes('--publication');
assert.ok(!publicationMode || schedulerMode, '发布验证需运行正常隔离调度宿主');
if (schedulerMode) {
  assert.ok(readFileSync(exe).includes(Buffer.from('com.agentworkbench.cr129test')), '自动同步验证要求使用隔离应用标识构建');
}
const base = mkdtempSync(join(tmpdir(), 'nestcraft-cr129-native-'));
const out = resolve('docs/Test/screenshots/cr129-native', publicationMode ? 'publication' : schedulerMode ? 'scheduler' : '.');
mkdirSync(out, { recursive: true });
for (const name of ['roaming', 'local', 'temp', 'data']) mkdirSync(join(base, name));
mkdirSync(join(base, 'data', 'semantic-model'));
writeFileSync(join(base, 'data', 'semantic-model', '.disabled'), '');
const copy = join(base, 'agent-workbench.exe');
copyFileSync(exe, copy);
const socket = createServer();
await new Promise((done, fail) => socket.once('error', fail).listen(0, '127.0.0.1', done));
const port = socket.address().port;
await new Promise(done => socket.close(done));
const childEnv = {
  ...process.env,
  SMOKE_AUTORUN: '0', APPDATA: join(base, 'roaming'), LOCALAPPDATA: join(base, 'local'),
  TEMP: join(base, 'temp'), TMP: join(base, 'temp'), WEBVIEW2_USER_DATA_FOLDER: join(base, 'webview2'),
  WEBVIEW2_ADDITIONAL_BROWSER_ARGUMENTS: `--remote-debugging-port=${port} --enable-unsafe-swiftshader --use-angle=swiftshader`,
};
if (schedulerMode) delete childEnv.TAURI_SMOKE;
else childEnv.TAURI_SMOKE = '1';
const child = spawn(copy, [], { cwd: base, windowsHide: true, stdio: 'ignore', env: childEnv });
const result = { executable: exe, schedulerMode, checks: [], pageErrors: [] };
const sleep = ms => new Promise(done => setTimeout(done, ms));
let browser;
let mcp;

try {
  for (let i = 0; !browser && i < 50; i++) {
    try {
      const response = await fetch(`http://127.0.0.1:${port}/json/version`, { signal: AbortSignal.timeout(400) });
      if (response.ok) browser = await chromium.connectOverCDP(`http://127.0.0.1:${port}`, { timeout: 3000 });
    } catch { await sleep(220); }
  }
  assert.ok(browser, '未打开隔离 WebView2');
  const context = browser.contexts()[0];
  const page = context.pages()[0] || await context.waitForEvent('page');
  page.setDefaultTimeout(12000);
  page.on('pageerror', error => result.pageErrors.push(String(error)));
  await page.locator('.nav-item').first().waitFor();
  result.navigation = await page.locator('.nav-item').evaluateAll(items => items.map(item => ({ text: item.textContent, title: item.title, label: item.getAttribute('aria-label') })));
  const invoke = (cmd, args = {}) => page.evaluate(({ cmd, args }) => window.__TAURI_INTERNALS__.invoke(cmd, args), { cmd, args });

  async function waitForSync(libraryId, previousGeneration = 0) {
    let status;
    for (let n = 0; n < 250; n++) {
      status = await invoke('kb_auto_status', { libraryId });
      if (status.state === 'ready' && status.activeGeneration > previousGeneration && status.snapshotEpoch) return status;
      await sleep(150);
    }
    throw new Error(`自动同步未发布新版本 ${JSON.stringify(status)}`);
  }

  async function createLibrary(name, rootTitle) {
    const libraryId = await invoke('kb_create_library', { name });
    const library = (await invoke('kb_list')).find(item => item.id === libraryId);
    const root = realpathSync(library.sourceRef);
    const within = relative(realpathSync(join(base, 'data')), root);
    assert.ok(within && within !== '..' && !within.startsWith(`..${sep}`) && !isAbsolute(within), '拒绝写入隔离目录之外');
    writeFileSync(join(root, `${rootTitle}.md`), `# ${rootTitle}\n\n` + Array.from({ length: 16 }, (_, i) => `## ${rootTitle}小节 ${i + 1}\n\n合成夹具正文。`).join('\n\n'));
    if (schedulerMode) {
      const status = await waitForSync(libraryId);
      return { libraryId, root, generation: status.activeGeneration };
    }
    const task = await invoke('kb_index_start', { libraryId, requestId: randomUUID() });
    for (let n = 0; n < 150; n++) {
      const current = await invoke('kb_index_status', { libraryId, taskId: task.id });
      if (current.phase === 'completed') {
        assert.ok(current.coordinated && current.snapshotEpoch);
        return { libraryId, root };
      }
      assert.ok(!['cancelled', 'failed', 'interrupted'].includes(current.phase), JSON.stringify(current));
      await sleep(100);
    }
    throw new Error('建图超时');
  }

  const a = await createLibrary('CR129 隔离甲库', '甲库主题');
  const b = await createLibrary('CR129 隔离乙库', '乙库主题');
  await page.reload();
  const knowledgeNav = page.locator('.nav-item').filter({ hasText: /知识库/ });
  await knowledgeNav.click();
  const enter = name => page.locator('.kb-card').filter({ hasText: name }).getByRole('button', { name: '进入', exact: true }).click();
  const tools = page.locator('.kw-manage-nav:visible');
  const graph = page.locator('.entity-knowledge-graph:visible');
  const canvas = graph.locator('canvas');
  const panel = graph.locator('.ekg-details');

  async function openGraph() {
    await page.locator('.kw-activity-rail [data-activity=manage]:visible').click();
    await tools.getByRole('button', { name: '知识图谱' }).click();
    await canvas.waitFor();
  }

  await enter('CR129 隔离甲库');
  await openGraph();
  assert.deepEqual((await tools.getByRole('button').allTextContents()).map(text => text.trim()), ['知识图谱', 'AI 授权', '回收站']);
  assert.equal(await page.getByRole('button', { name: '查看自动同步状态' }).count(), 0);
  result.checks.push('管理只显示知识图谱、AI 授权和回收站，快捷入口已移除');
  await graph.locator('.ekg-galaxy-label:visible').first().waitFor();
  assert.ok((await graph.locator('.ekg-galaxy-label:visible').allTextContents()).some(text => text.includes('甲库主题')));
  await page.screenshot({ path: join(out, '01-knowledge-light.png') });
  const rect = await canvas.boundingBox();
  await graph.locator('.ekg-galaxy-label:visible').first().click();
  await panel.waitFor();
  assert.deepEqual(await canvas.boundingBox(), rect);
  await panel.getByRole('button', { name: '关闭节点详情' }).press('Escape');
  assert.equal(await panel.isVisible(), false);
  result.checks.push('真实知识库发布共同版本后可以浏览三维图谱，详情打开与关闭保持画布尺寸');

  await tools.getByRole('button', { name: 'AI 授权' }).click();
  assert.equal(await page.getByRole('heading', { name: 'AI 授权', exact: true }).isVisible(), true);
  await tools.getByRole('button', { name: '回收站' }).click();
  assert.equal(await page.getByText('回收站是空的').isVisible(), true);
  result.checks.push('AI 授权和回收站仍可打开');

  if (schedulerMode) {
    await page.getByRole('button', { name: '返回文档', exact: true }).filter({ visible: true }).first().click();
    const syncTitle = '新增同步验证页';
    const directory = page.locator('.kw-left-outline:visible');
    const newFile = directory.locator('.kp-tree-label').and(directory.getByTitle(`${syncTitle}.md`, { exact: true }));
    assert.equal(await newFile.count(), 0);
    writeFileSync(join(a.root, `${syncTitle}.md`), `# ${syncTitle}\n\n合成的后台同步验证。`);
    const after = await waitForSync(a.libraryId, a.generation);
    result.afterSync = await directory.innerText();
    await newFile.waitFor();
    await directory.getByRole('textbox', { name: '搜索已索引文件或正文' }).fill(syncTitle);
    await directory.locator('.kb-search-hit').filter({ hasText: syncTitle }).first().waitFor();
    const other = await invoke('kb_auto_status', { libraryId: b.libraryId });
    assert.equal(other.activeGeneration, b.generation);
    assert.equal(after.activeGeneration, after.entityGeneration);
    result.checks.push('外部新增原件由后台发现并发布，已打开的目录和检索刷新，其他知识库的版本保持原值');
  }

  await page.getByRole('button', { name: '首页', exact: true }).first().click();
  if (!(await page.locator('.kb-card').filter({ hasText: 'CR129 隔离乙库' }).isVisible())) {
    await knowledgeNav.click();
  }
  await enter('CR129 隔离乙库');
  await openGraph();
  await graph.locator('.ekg-galaxy-label:visible').first().waitFor();
  const labels = await graph.locator('.ekg-galaxy-label:visible').allTextContents();
  assert.ok(labels.some(text => text.includes('乙库主题')) && labels.every(text => !text.includes('甲库主题')));
  assert.equal(await panel.isVisible(), false);
  await page.screenshot({ path: join(out, '02-switched-library.png') });
  result.checks.push('切换知识库后仅显示新库节点，详情保持关闭');
  if (schedulerMode) {
    const offline = `${b.root}-offline`;
    for (const target of [b.root, offline]) {
      const rel = relative(realpathSync(base), target);
      assert.ok(rel && rel !== '..' && !rel.startsWith(`..${sep}`) && !isAbsolute(rel));
    }
    renameSync(b.root, offline);
    try {
      await invoke('kb_auto_check', { libraryId: b.libraryId });
      let failed;
      for (let i = 0; i < 100; i++) {
        failed = await invoke('kb_auto_status', { libraryId: b.libraryId });
        if (failed.state === 'failed') break;
        await sleep(150);
      }
      assert.equal(failed.state, 'failed');
      assert.equal(failed.activeGeneration, b.generation);
      assert.ok(failed.lastError);
      await sleep(4200);
      assert.equal(await canvas.isVisible(), true);
      assert.equal(await graph.locator('.ekg-sync').count(), 0);
      await page.screenshot({ path: join(out, '03-source-unavailable.png') });
    } finally {
      renameSync(offline, b.root);
    }
    await waitForSync(b.libraryId);
    result.checks.push('来源暂时不可用时记录失败并保留已展示图谱，恢复来源后自动重试成功');
  }
  if (publicationMode) {
    mkdirSync(join(base, 'work'));
    const project = await invoke('create_project', { name: 'CR129 发布夹具', kind: 'code', rootUri: join(base, 'work') });
    await invoke('kb_grant_set', { projectId: project.id, libraryId: a.libraryId, readAllowed: true, writeAllowed: true, deleteAllowed: false });
    // Start once, after initial library jobs complete. Keep this normal MCP
    // connection alive while the GUI scheduler publishes the submitted page.
    mcp = spawn(copy, ['--app-mcp-stdio', '--app-data-dir', join(base, 'data'), '--project-id', project.id], {
      cwd: base, windowsHide: true, stdio: ['pipe', 'pipe', 'pipe'], env: childEnv,
    });
    let buffered = '', serial = 0;
    const awaiting = new Map();
    mcp.stdout.on('data', chunk => {
      buffered += chunk.toString();
      let end;
      while ((end = buffered.indexOf('\n')) >= 0) {
        const line = buffered.slice(0, end); buffered = buffered.slice(end + 1);
        try { const msg = JSON.parse(line); awaiting.get(msg.id)?.(msg); awaiting.delete(msg.id); } catch { /* diagnostics are not protocol replies */ }
      }
    });
    async function rpc(method, params = {}) {
      const id = ++serial;
      const reply = new Promise((done, fail) => {
        const timer = setTimeout(() => { awaiting.delete(id); fail(new Error(`MCP 超时 ${method}`)); }, 12000);
        awaiting.set(id, value => { clearTimeout(timer); done(value); });
      });
      mcp.stdin.write(JSON.stringify({ jsonrpc: '2.0', id, method, params }) + '\n');
      const response = await reply;
      assert.equal(response.error, undefined, JSON.stringify(response));
      return response.result;
    }
    async function tool(name, args) {
      const value = await rpc('tools/call', { name, arguments: args });
      assert.equal(value.isError, false, JSON.stringify(value));
      return JSON.parse(value.content.find(item => item.type === 'text').text);
    }
    await rpc('initialize', { protocolVersion: '2024-11-05', capabilities: {}, clientInfo: { name: 'CR129 隔离验证', version: '1' } });
    const catalog = await rpc('tools/list');
    assert.ok(catalog.tools.some(tool => tool.name === 'knowledge_publish'));
    const hits = await tool('knowledge_search', { query: '新增同步验证页', libIds: [a.libraryId] });
    result.publicationSearchShape = hits;
    const serialized = JSON.stringify(hits);
    assert.ok(serialized.includes('新增同步验证页'));
    const hitList = hits.hits || hits.results || hits.items;
    assert.ok(Array.isArray(hitList), '检查正常检索返回结构');
    const hit = hitList.find(item => item.libraryId === a.libraryId && item.sourceHash);
    assert.ok(hit, '正常检索提供来源版本');
    const read = await tool('knowledge_read', { libraryId: a.libraryId, noteId: hit.noteId });
    const sources = [{ noteId: hit.noteId, ordinal: read.ordinal ?? 0, sourceHash: read.sourceHash ?? hit.sourceHash }];
    const args = { libraryId: a.libraryId, title: '自动发布验证成果', content: '# 自动发布验证成果\n\n根据合成来源整理的发布结果。', sources };
    const queued = await tool('knowledge_publish', args);
    assert.equal(queued.state, 'queued');
    const replay = await tool('knowledge_publish', args);
    assert.equal(replay.operationId, queued.operationId);
    let publication;
    for (let i = 0; i < 180; i++) {
      publication = await tool('knowledge_publish', { operationId: queued.operationId });
      if (publication.state === 'published' || publication.state === 'failed') break;
      await sleep(150);
    }
    assert.equal(publication.state, 'published', JSON.stringify(publication));
    assert.ok(readFileSync(join(a.root, publication.path), 'utf8').includes('自动发布验证成果'));
    result.publication = publication;
    const saved = await tool('knowledge_search', { query: '自动发布验证成果', libIds: [a.libraryId] });
    assert.ok(JSON.stringify(saved).includes('自动发布验证成果'));
    const status = await invoke('kb_auto_status', { libraryId: a.libraryId });
    assert.equal(status.activeGeneration, status.entityGeneration);
    result.checks.push('正常项目 MCP 工具从已核验来源提交并自动发布，重复提交幂等，全文和实体同代可检索');
  }
  assert.notEqual(a.libraryId, b.libraryId);
  assert.deepEqual(result.pageErrors, []);
  console.log(`真实隔离 WebView2 检查通过 ${result.checks.length} 组`);
} catch (error) {
  result.failure = String(error);
  throw error;
} finally {
  mcp?.kill();
  await browser?.close().catch(() => {});
  child.kill();
  writeFileSync(join(out, 'results.json'), JSON.stringify(result, null, 2));
}
