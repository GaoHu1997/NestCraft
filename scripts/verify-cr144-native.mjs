import assert from 'node:assert/strict';
import { execFileSync, spawn } from 'node:child_process';
import { createHash } from 'node:crypto';
import { copyFileSync, existsSync, mkdirSync, mkdtempSync, readFileSync, realpathSync, writeFileSync } from 'node:fs';
import { createServer } from 'node:http';
import { tmpdir } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { setTimeout as pause } from 'node:timers/promises';
import { verifyPlatformChain } from './verify-cr144-platform-chain.mjs';

const candidate = realpathSync(resolve(process.argv[2] ?? 'src-tauri/target/debug/agent-workbench.exe'));
const label = process.env.CR144_NATIVE_LABEL ?? 'candidate';
assert.match(label, /^[a-z0-9-]+$/);
assert.equal(process.env.CR144_NATIVE_MODE ?? 'smoke', 'smoke', '正常启动的 Known Folder 迁移尚无隔离契约，不允许只改 APPDATA 后运行');
const output = resolve(process.env.CR144_NATIVE_OUTPUT ?? `docs/Test/cr144-native/${label}-${Date.now()}`);
assert(!existsSync(join(output, 'results.json')), '保留已有运行证据，不覆盖 results.json');
const base = mkdtempSync(join(tmpdir(), `nestcraft-cr144-${label}-`));
const candidateCopy = join(base, 'NestCraft.exe');
const webviewData = join(base, 'webview-profile');
const databasePath = join(base, 'data', 'db', 'workbench-smoke.db');
const startupLogPath = join(base, 'data', 'logs', 'startup.log');
const chainCli = process.env.CR144_NATIVE_CLAUDE_EXE ? 'claude' : 'codex';
const chainPath = process.env.CR144_NATIVE_CLAUDE_EXE ?? process.env.CR144_NATIVE_CODEX_EXE;
const chainExe = chainPath ? realpathSync(chainPath) : null;
const hash = path => createHash('sha256').update(readFileSync(path)).digest('hex');
const scriptHash = hash(new URL(import.meta.url));
const sourcePaths = ['index.html', 'src/main.tsx', 'src/App.tsx', 'src/modules/projects/ProjectHome.tsx',
  'src/utils/displayPath.ts', 'src/modules/chat/ChatPanel.tsx', 'src/modules/chat/AgentStatsMenu.tsx',
  'src/components/scrollbar.ts', 'src-tauri/src/lib.rs', 'src-tauri/tauri.conf.json',
  'docs/UI/文档/UI-CR049-滚动条按需显示.md', 'docs/PRD/CR-049-滚动条仅在滚动时显示.md'];
const result = {
  candidate, candidateSha256: hash(candidate), base, output, label, scriptHash,
  startedAt: new Date().toISOString(), mode: 'smoke',
  scenario: chainExe ? `platform-chain-${chainCli}` : 'desktop-ui',
  normalStartup: { status: 'not-executed', reason: '正常 setup 会解析真实 Known Folder；APPDATA 不构成隔离，未启动正常模式' },
  scope: '真实 WebView2 / 正式 IPC / 合成隔离库，smoke 时点不代替普通产品 setup 或窗口首次可见前的完整白屏验收',
  head: execFileSync('git', ['rev-parse', 'HEAD'], { encoding: 'utf8', windowsHide: true }).trim(),
  sourceHashes: Object.fromEntries(sourcePaths.filter(existsSync).map(path => [path, hash(path)])),
  checks: [], launches: [], pageErrors: [], screenshots: [], diagnostics: [],
};
if (process.env.CR144_NATIVE_EXPECTED_SHA256) assert.equal(result.candidateSha256, process.env.CR144_NATIVE_EXPECTED_SHA256.toLowerCase());
mkdirSync(output, { recursive: true });
for (const name of ['home', 'roaming', 'local', 'tmp', 'project-empty', 'project-whitespace', 'project-description', 'webview-profile']) mkdirSync(join(base, name));
copyFileSync(candidate, candidateCopy);
writeFileSync(join(base, 'portable.marker'), 'portable');
assert.equal(hash(candidateCopy), result.candidateSha256);
const { chromium } = await import(process.env.CR144_PLAYWRIGHT_MODULE ?? 'file:///C:/Users/gaohu/AppData/Local/npm-cache/_npx/e41f203b7505f1fb/node_modules/playwright/index.mjs');
const listen = server => new Promise((done, fail) => {
  server.once('error', fail);
  server.listen(0, '127.0.0.1', () => done(server.address().port));
});
const proxy = createServer((_request, response) => response.writeHead(502).end());
proxy.on('connect', (_request, socket) => {
  socket.on('error', error => result.diagnostics.push({ phase: 'blocked-proxy', message: error.code ?? error.message }));
  socket.end('HTTP/1.1 502 Blocked\r\n\r\n');
});
const proxyPort = await listen(proxy);
const environment = { ...process.env };
for (const name of Object.keys(environment)) {
  if (/^(SMOKE_|TAURI_SMOKE$|WEBVIEW2_|OPENAI_|ANTHROPIC_|CLAUDE_|CODEX_|XAI_|GROK_|TIERFLOW_|AGENT_WORKBENCH_|HTTP_PROXY$|HTTPS_PROXY$|ALL_PROXY$|NO_PROXY$)/i.test(name)) delete environment[name];
}
Object.assign(environment, {
  APPDATA: join(base, 'roaming'), LOCALAPPDATA: join(base, 'local'), TEMP: join(base, 'tmp'), TMP: join(base, 'tmp'),
  TAURI_SMOKE: '1', SMOKE_KEEP_DB: '1', HTTP_PROXY: `http://127.0.0.1:${proxyPort}`,
  HTTPS_PROXY: `http://127.0.0.1:${proxyPort}`, ALL_PROXY: `http://127.0.0.1:${proxyPort}`,
  NO_PROXY: '127.0.0.1,localhost,tauri.localhost',
});
if (chainExe) {
  const home = join(base, 'home');
  Object.assign(environment, { HOME: home, SMOKE_MOCKBIN: dirname(chainExe), CLAUDE_CODE_DISABLE_NONESSENTIAL_TRAFFIC: '1',
    DISABLE_AUTOUPDATER: '1', DISABLE_TELEMETRY: '1', DISABLE_ERROR_REPORTING: '1' });
}
let application;
let browser;
let page;
let cdp;
let phase = 'prepare';
const invoke = (name, argumentsObject = {}) => page.evaluate(([name, argumentsObject]) => window.__TAURI_INTERNALS__.invoke(name, argumentsObject), [name, argumentsObject]);

async function until(read, description, timeoutMs = 15000) {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    const value = await read();
    if (value) return value;
    await pause(90);
  }
  throw new Error(`等待超时：${description}`);
}

async function screenshot(name, target = page) {
  const path = join(output, `${name}.png`);
  await target.screenshot({ path, timeout: 8000 });
  result.screenshots.push({ name, file: `${name}.png`, sha256: hash(path) });
}

async function check(name, run) {
  phase = name;
  try {
    result.checks.push({ name, passed: true, details: await run() });
    console.log(`通过 ${name}`);
  } catch (error) {
    result.checks.push({ name, passed: false, error: error.message });
    console.error(`失败 ${name}：${error.message}`);
    if (page) await screenshot(`failure-${result.checks.length}`).catch(() => {});
  }
}

async function start(startLabel) {
  phase = `start-${startLabel}`;
  const probe = createServer();
  const port = await listen(probe);
  await new Promise(done => probe.close(done));
  const previousLogLength = existsSync(startupLogPath) ? readFileSync(startupLogPath).length : 0;
  const clock = Date.now();
  const launch = { label: startLabel, processStartedAt: new Date(clock).toISOString(), pid: null, port, timings: {}, frames: [] };
  result.launches.push(launch);
  application = spawn(candidateCopy, [], {
    cwd: base, windowsHide: true, stdio: ['ignore', 'ignore', 'pipe'],
    env: { ...environment, WEBVIEW2_USER_DATA_FOLDER: webviewData,
      WEBVIEW2_ADDITIONAL_BROWSER_ARGUMENTS: `--remote-debugging-port=${port} --remote-allow-origins=*` },
  });
  launch.pid = application.pid;
  application.stderr.on('data', chunk => result.diagnostics.push({ phase, message: chunk.toString('utf8') }));
  application.once('error', error => { launch.spawnError = error.message; });
  const cdpUrl = `http://127.0.0.1:${port}`;
  await until(async () => {
    if (launch.spawnError) throw new Error(`桌面程序未启动：${launch.spawnError}`);
    if (application.exitCode !== null) throw new Error(`桌面程序退出：${application.exitCode}`);
    try {
      const tabs = await (await fetch(`${cdpUrl}/json/list`, { signal: AbortSignal.timeout(450) })).json();
      return tabs.some(tab => tab.type === 'page');
    } catch { return false; }
  }, 'WebView2 调试页', 45000);
  launch.timings.cdpAvailableMs = Date.now() - clock;
  browser = await chromium.connectOverCDP(cdpUrl, { timeout: 12000 });
  const tabs = () => browser.contexts().flatMap(context => context.pages());
  launch.firstCdpPages = tabs().map(tab => tab.url());
  page = await until(() => tabs().find(tab => /^(?:https?:\/\/tauri\.localhost|tauri:\/\/localhost)(?:\/|$)/.test(tab.url())), '已嵌入正式前端的应用页面', 90000);
  launch.timings.applicationPageObservedMs = Date.now() - clock;
  page.setDefaultTimeout(8500);
  page.on('pageerror', error => result.pageErrors.push({ phase, message: error.message }));
  cdp = await page.context().newCDPSession(page);
  await cdp.send('Page.enable');
  await cdp.send('Performance.enable');
  result.webview = await cdp.send('Browser.getVersion');
  let frameIndex = 0;
  cdp.on('Page.screencastFrame', async frame => {
    const index = frameIndex++;
    if (index < 90) {
      const file = `${startLabel}-startup-${String(index).padStart(3, '0')}.jpg`;
      writeFileSync(join(output, file), Buffer.from(frame.data, 'base64'));
      launch.frames.push({ file, observedMs: Date.now() - clock, metadata: frame.metadata });
    }
    await cdp.send('Page.screencastFrameAck', { sessionId: frame.sessionId }).catch(() => {});
  });
  await cdp.send('Page.startScreencast', { format: 'jpeg', quality: 75, maxWidth: 1440, maxHeight: 900, everyNthFrame: 1 });
  launch.firstObservation = await page.evaluate(() => ({ startup: !!document.querySelector('#startup-screen'), react: !!document.querySelector('.nav-item'),
    state: document.readyState, background: getComputedStyle(document.body).backgroundColor,
    paints: performance.getEntriesByType('paint').map(entry => ({ name: entry.name, startTime: entry.startTime })),
    navigation: performance.getEntriesByType('navigation').map(entry => ({ startTime: entry.startTime, domContentLoadedEventEnd: entry.domContentLoadedEventEnd, loadEventEnd: entry.loadEventEnd })),
  }));
  await page.locator('.nav-item').first().waitFor({ timeout: 45000 });
  launch.timings.reactObservedMs = Date.now() - clock;
  assert.equal(await invoke('ping'), 'pong');
  launch.timings.ipcInteractiveMs = Date.now() - clock;
  assert.equal(realpathSync(await invoke('app_data_dir')), realpathSync(join(base, 'data')));
  assert(existsSync(databasePath));
  assert(!existsSync(join(base, 'data', 'db', 'workbench.db')));
  await screenshot(`${startLabel}-first-observed-app`);
  await pause(350);
  await cdp.send('Page.stopScreencast');
  if (existsSync(startupLogPath)) {
    const log = readFileSync(startupLogPath).subarray(previousLogLength).toString('utf8');
    const file = `${startLabel}-startup.log`;
    writeFileSync(join(output, file), log);
    launch.setupLog = file;
  }
  launch.firstWindowPixelCoverage = 'not-executed: CDP 接入前的原生窗口像素没有采集，不能据此宣称连续无白屏';
  console.log(`启动 ${startLabel} pid=${launch.pid} ${JSON.stringify(launch.timings)}`);
}

async function close() {
  if (!application?.pid || application.exitCode !== null || application.signalCode !== null) {
    await browser?.close().catch(() => {});
    return;
  }
  if (!page) throw new Error('未连到 WebView2，无法通过正式 IPC 正常关闭');
  const processToClose = application;
  await invoke('window_request_close');
  const token = await until(() => invoke('window_pending_close'), '原生正常关闭请求');
  void invoke('window_confirm_close', { token }).catch(() => {});
  await until(() => processToClose.exitCode !== null || processToClose.signalCode !== null, '正常退出隔离桌面进程', 15000);
  assert.equal(processToClose.exitCode, 0);
  await browser?.close().catch(() => {});
  application = null;
  browser = null;
  page = null;
}

async function viewport(width, height) {
  await page.setViewportSize({ width, height });
  await cdp.send('Emulation.setDeviceMetricsOverride', { width, height, deviceScaleFactor: 1, mobile: false });
  await pause(80);
}

async function theme(value) {
  if (await page.evaluate(() => document.documentElement.dataset.theme) !== value) await page.getByRole('button', { name: '切换主题', exact: true }).click();
  await page.waitForFunction(value => document.documentElement.dataset.theme === value, value);
}

async function projectPage() {
  if (!await page.locator('.project-home').isVisible()) {
    await page.getByRole('button', { name: '首页', exact: true }).click();
    await page.locator('.nav-item:visible').filter({ hasText: '项目管理' }).click();
  }
  await page.locator('.project-home .proj-card').first().waitFor();
}

const projectCard = name => page.getByRole('article', { name: `打开项目 ${name}` });
const projects = [];
const uncPath = '\\\\?\\UNC\\127.0.0.1\\cr144-fixture\\合成项目';
const uncDisplay = '\\\\127.0.0.1\\cr144-fixture\\合成项目';
let platformSession;

function seedReopenFixtures() {
  const database = new DatabaseSync(databasePath);
  try {
    const now = Date.now();
    database.prepare('INSERT INTO project (id,name,type,rootUri,createdAt,updatedAt) VALUES (?,?,?,?,?,?)')
      .run('proj-cr144-unc', 'CR144-unc', 'code', uncPath, now, now);
    if (platformSession) {
      const insert = database.prepare('INSERT INTO message (id,sessionId,role,content,metaJson,createdAt) VALUES (?,?,?,?,?,?)');
      const toolId = 'cr144-historical-child';
      insert.run(`${toolId}-call`, platformSession.id, 'tool_use', 'subagent', JSON.stringify({ toolId, input: JSON.stringify({ cli: 'codex', taskName: '合成历史子任务', task: '核对说明' }) }), now + 1);
      insert.run(`${toolId}-result`, platformSession.id, 'tool_result', JSON.stringify({ status: 'launch_failed', error: '合成历史记录' }), JSON.stringify({ toolId, isError: true }), now + 2);
    }
  } finally {
    database.close();
  }
}

async function openProjectChat(project) {
  await projectPage();
  await projectCard(project.name).getByRole('button', { name: '打开', exact: true }).click();
  await page.locator('textarea.chat-ta:visible').first().waitFor();
}

async function verifyDesktopUi() {
  await check('真实 IPC 创建隔离项目及完整路径存储', async () => {
    for (const [suffix, description] of [['empty', ''], ['whitespace', '  \t\n'], ['description', '仅合成项目说明。']]) {
      const project = await invoke('create_project', { name: `CR144-${suffix}`, kind: 'code', rootUri: join(base, `project-${suffix}`), description });
      projects.push(project);
      assert.equal(project.description, description);
      assert(project.rootUri.includes('project-'));
      assert.match(project.rootUri, /^\\\\\?\\[A-Za-z]:\\/, 'Windows 隔离项目应实际存储为扩展盘符路径');
    }
    await page.reload({ waitUntil: 'domcontentloaded' });
    return projects.map(project => ({ id: project.id, name: project.name, rootUri: project.rootUri, description: project.description }));
  });
  await check('浅深与宽窄项目空描述不回退路径', async () => {
    const evidence = [];
    for (const [width, height, color] of [[1440, 900, 'light'], [1440, 900, 'dark'], [390, 844, 'light'], [390, 844, 'dark']]) {
      await viewport(width, height);
      await theme(color);
      await projectPage();
      for (const project of projects) {
        const card = projectCard(project.name);
        const description = card.locator('.proj-card-desc');
        if (project.description.trim()) assert.equal(await description.textContent(), project.description);
        else {
          assert.equal(await description.count(), 0, `${project.name} 不应有描述正文或 tooltip`);
          assert(!(await card.innerText()).includes(project.rootUri));
          assert(!(await card.locator('[title]').evaluateAll(nodes => nodes.map(node => node.title))).includes(project.rootUri));
        }
      }
      await screenshot(`${width}-${color}-projects`);
      evidence.push({ width, height, color, emptyDescription: '没有正文和路径 tooltip', description: '保留原文' });
    }
    return evidence;
  });
  await check('本地目录只显示用户路径，编辑清空保存重开', async () => {
    await viewport(1440, 900);
    await theme('light');
    await projectPage();
    const project = projects.find(project => project.name === 'CR144-description');
    await projectCard(project.name).getByRole('button', { name: `编辑项目 ${project.name}`, exact: true }).click();
    const dialog = page.getByRole('dialog').filter({ has: page.getByRole('heading', { name: '编辑项目' }) });
    const directory = dialog.locator('.input-with-btn input');
    const expected = project.rootUri.replace(/^\\\\\?\\/, '');
    assert.equal(await directory.inputValue(), expected);
    assert.equal(await directory.getAttribute('title'), expected);
    assert(!expected.startsWith('\\\\?\\'));
    await screenshot('1440-light-project-directory', dialog);
    await dialog.getByPlaceholder('一句话说明项目目标').fill('');
    await dialog.getByRole('button', { name: '保存', exact: true }).click();
    await dialog.waitFor({ state: 'hidden' });
    await page.reload({ waitUntil: 'domcontentloaded' });
    await projectPage();
    assert.equal(await projectCard(project.name).locator('.proj-card-desc').count(), 0);
    const saved = (await invoke('list_projects')).find(row => row.id === project.id);
    assert.equal(saved.description, '');
    assert.equal(saved.rootUri, project.rootUri, '显示转换不能改变原存储地址');
    return { displayed: expected, stored: saved.rootUri, description: saved.description };
  });
  await check('平台会话无常驻操作对账入口', async () => {
    const project = projects[0];
    platformSession = await invoke('chat_session_create', { projectId: project.id, runner: 'platform', ordinaryDefaults: true });
    await page.reload({ waitUntil: 'domcontentloaded' });
    await openProjectChat(project);
    assert.equal(platformSession.runner, 'platform');
    assert.equal(await page.getByRole('button', { name: '操作对账', exact: true }).count(), 0);
    await screenshot('1440-light-platform-session');
    await viewport(390, 844);
    await theme('dark');
    assert.equal(await page.getByRole('button', { name: '操作对账', exact: true }).count(), 0);
    await screenshot('390-dark-platform-session');
    return { sessionId: platformSession.id, runner: platformSession.runner, entryCount: 0 };
  });
  await close();
  seedReopenFixtures();
  await start('warm');
  await check('真实桌面进程重启后空描述保持', async () => {
    await viewport(1440, 900);
    await theme('light');
    await projectPage();
    for (const project of projects) assert.equal(await projectCard(project.name).locator('.proj-card-desc').count(), 0);
    await screenshot('1440-light-projects-after-restart');
    return { projects: projects.map(project => project.id), launch: result.launches.at(-1).timings };
  });
  await check('扩展 UNC 仅作界面显示转换，历史存储值不变', async () => {
    await projectPage();
    const card = projectCard('CR144-unc');
    assert.equal(await card.locator('.proj-card-desc').count(), 0);
    await card.getByRole('button', { name: '编辑项目 CR144-unc', exact: true }).click();
    const dialog = page.getByRole('dialog').filter({ has: page.getByRole('heading', { name: '编辑项目' }) });
    const directory = dialog.locator('.input-with-btn input');
    assert.equal(await directory.inputValue(), uncDisplay);
    assert.equal(await directory.getAttribute('title'), uncDisplay);
    const saved = (await invoke('list_projects')).find(project => project.id === 'proj-cr144-unc');
    assert.equal(saved.rootUri, uncPath);
    await screenshot('1440-light-unc-project-directory', dialog);
    await dialog.getByRole('button', { name: '取消', exact: true }).click();
    return { fixture: '离线插入的合成 UNC 记录，未打开目录', displayed: uncDisplay, stored: saved.rootUri };
  });
  await check('真实 WebView 历史子任务浮层没有内嵌派发详情', async () => {
    assert(platformSession, '需先创建平台会话夹具');
    await openProjectChat(projects[0]);
    const trigger = page.locator('[data-chat-overlay-trigger="agents"]').filter({ visible: true });
    const dropdown = page.locator('[data-chat-overlay="agents"]').filter({ visible: true });
    await trigger.hover();
    if (!await dropdown.isVisible()) await trigger.click();
    await dropdown.waitFor();
    const row = dropdown.locator('.chat-agent-row').filter({ hasText: '合成历史子任务' });
    assert.equal(await row.count(), 1);
    if (await row.evaluate(element => element.tagName === 'BUTTON' && !element.disabled)) await row.click();
    assert.doesNotMatch(await dropdown.innerText(), /派发详情/);
    assert.equal(await dropdown.locator('.chat-agent-dispatch-detail').count(), 0);
    await screenshot('1440-light-history-child-dropdown');
    await page.keyboard.press('Escape');
    await dropdown.waitFor({ state: 'hidden' });
    return { fixture: '离线插入的历史工具记录', rowCount: 1, inlineDetails: 0, escapeClosed: true };
  });
}

try {
  await start('cold');
  if (chainExe) await verifyPlatformChain({ page, invoke, check, until, base, output, chainCli, chainExe, environment, listen });
  else await verifyDesktopUi();
} catch (error) {
  result.fatal = { phase, message: error.message, stack: error.stack };
  console.error(error.stack);
} finally {
  try { await close(); }
  catch (error) {
    result.cleanupError = { message: error.message, remainingPid: application?.pid, action: '请核对隔离进程后正常关闭' };
    application?.stderr?.destroy();
    application?.unref();
  }
  await new Promise(done => { proxy.close(done); proxy.closeAllConnections(); });
  result.completedAt = new Date().toISOString();
  result.sourceStillEqual = Object.entries(result.sourceHashes).map(([path, digest]) => ({ path, equal: existsSync(path) && hash(path) === digest }));
  result.summary = { passed: result.checks.filter(check => check.passed).length, failed: result.checks.filter(check => !check.passed).length,
    complete: !result.fatal && !result.cleanupError && result.checks.length === (chainExe ? 2 : 7) && result.checks.every(check => check.passed) };
  writeFileSync(join(output, 'results.json'), JSON.stringify(result, null, 2));
  console.log(JSON.stringify({ output, base, summary: result.summary, fatal: result.fatal, cleanupError: result.cleanupError }, null, 2));
  if (!result.summary.complete) process.exitCode = 1;
}
