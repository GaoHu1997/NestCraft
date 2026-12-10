// 实跑嵌入前端的 Tauri 候选。供应商为回环夹具，CLI 为仓库协议夹具。
import assert from 'node:assert/strict';
import { execFileSync, spawn } from 'node:child_process';
import { createHash } from 'node:crypto';
import { copyFileSync, existsSync, mkdirSync, mkdtempSync, readFileSync, realpathSync, writeFileSync } from 'node:fs';
import { createServer } from 'node:http';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { setTimeout as pause } from 'node:timers/promises';

const browserModule = process.env.CR141_PLAYWRIGHT_MODULE ?? 'file:///C:/Users/gaohu/AppData/Local/npm-cache/_npx/e41f203b7505f1fb/node_modules/playwright/index.mjs';
const { chromium } = await import(browserModule);
const candidate = realpathSync(resolve(process.argv[2] ?? 'src-tauri/target/debug/agent-workbench.exe'));
const output = resolve(process.env.CR141_NATIVE_EVIDENCE ?? 'docs/Test/cr141-native');
const base = mkdtempSync(join(tmpdir(), 'nestcraft-cr141-native-'));
const candidateCopy = join(base, 'NestCraft.exe');
const hash = path => createHash('sha256').update(readFileSync(path)).digest('hex');
const fixtureSource = 'src-tauri/tests/fixtures/cr115_cli.rs';
const sourcePaths = ['docs/UI/chat-feedback-cr141/index.html', 'docs/UI/chat-feedback-cr141/design.js',
  'docs/UI/chat-feedback-cr141/style.css', 'docs/UI/文档/UI-CR049-滚动条按需显示.md',
  'docs/PRD/CR-049-滚动条仅在滚动时显示.md', fixtureSource,
  'src/modules/chat/ChatPanel.tsx', 'src/modules/chat/MessageList.tsx',
  'src/modules/chat/ModelPicker.tsx', 'src/modules/chat/model-picker.css',
  'src/modules/chat/overlay.tsx', 'src/modules/chat/chatApprovals.ts',
  'src/modules/chat/chat-approval.css', 'src/modules/chat/sessionRuntime.ts',
  'src/components/scrollbar.ts', 'src-tauri/src/commands/chat.rs',
  'src-tauri/src/commands/chat_title.rs', 'src-tauri/src/commands/chat_approval_history.rs',
  'src-tauri/src/commands/chat_cr130.rs', 'src-tauri/src/commands/cli_ssh_approval.rs',
  'src-tauri/src/commands/server_approval_wait.rs', 'src-tauri/src/commands/subagent.rs'];
const result = {
  candidate, candidateSha256: hash(candidate), base, date: new Date().toISOString(),
  head: execFileSync('git', ['rev-parse', 'HEAD'], { encoding: 'utf8', windowsHide: true }).trim(),
  sourceHashes: Object.fromEntries(sourcePaths.map(path => [path, hash(path)])),
  checks: [], browserErrors: [], modelErrors: [], requests: [], screenshots: [],
};
if (process.env.CR141_NATIVE_EXPECTED_SHA256) {
  assert.equal(result.candidateSha256, process.env.CR141_NATIVE_EXPECTED_SHA256.toLowerCase(), '候选必须与主代理公布的最终 SHA-256 一致');
}
mkdirSync(output, { recursive: true });
for (const dir of ['roaming', 'local', 'tmp', 'home', 'bin', 'project-a', 'project-b', 'project-c']) mkdirSync(join(base, dir));
copyFileSync(candidate, candidateCopy);
assert.equal(hash(candidateCopy), result.candidateSha256);
const cliFixture = join(base, 'bin', 'grok.exe');

const firstPrompt = '请先核对上下文。任务：查看说明文档并汇报原请求结果。';
const secondPrompt = '核对说明文档审批拒绝结果。';
const stopPrompt = '核对说明文档审批停止结果。';
const childPrompt = '调用 Grok 子智能体核对合成任务。';
const longTitle = Array.from({ length: 60 }, (_, index) => `合成审阅段 ${index + 1} 仅显示本地说明文档。`).join(' ');
const approvedAnswer = '已复核本轮回执，原请求执行一次。';
const deniedAnswer = '原请求由用户拒绝，未执行。';
const childAnswer = 'Grok 已返回本次合成结果。';
const toolCall = (id, name, argumentsObject) => ({ index: 0, id, type: 'function', function: { name, arguments: JSON.stringify(argumentsObject) } });
const listen = server => new Promise((done, fail) => {
  server.once('error', fail);
  server.listen(0, '127.0.0.1', () => done(server.address().port));
});
const proxy = createServer((_request, response) => response.writeHead(502).end());
proxy.on('connect', (_request, socket) => socket.end('HTTP/1.1 502 Blocked\r\n\r\n'));
const upstream = createServer(async (request, response) => {
  try {
    assert.equal(request.url, '/v1/chat/completions');
    const pieces = [];
    for await (const chunk of request) pieces.push(chunk);
    const body = JSON.parse(Buffer.concat(pieces).toString('utf8'));
    const known = [childPrompt, stopPrompt, secondPrompt, firstPrompt];
    const userTexts = body.messages.filter(row => row.role === 'user').map(row => JSON.stringify(row.content));
    const text = userTexts.findLast(text => known.some(item => text.includes(item))) ?? '';
    const prompt = [childPrompt, stopPrompt, secondPrompt, firstPrompt].find(item => text.includes(item));
    const prior = body.messages.filter(row => row.role === 'tool');
    const tools = (body.tools ?? []).map(tool => tool.function?.name);
    let delta;
    if (prompt === childPrompt) {
      assert(tools.includes('subagent') && tools.includes('wait_subagent'), '测试轮应收到实际派发及等待工具');
      if (!prior.some(row => row.tool_call_id === 'cr141-child')) {
        delta = { tool_calls: [toolCall('cr141-child', 'subagent', { cli: 'grok', task: 'status=approval\ndelay=1200\nlabel=CR141_GROK_CHILD', taskName: '核对合成任务' })] };
      } else if (!prior.some(row => row.tool_call_id === 'cr141-child-wait')) {
        delta = { tool_calls: [toolCall('cr141-child-wait', 'wait_subagent', { timeoutMs: 30000 })] };
      } else {
        assert(prior.some(row => String(row.content).includes('CR141_GROK_CHILD')), '当前父轮须收到子协议的实际合成结果');
        delta = { content: childAnswer };
      }
    } else {
      assert(prompt, '上游只处理当前夹具文本');
      assert(tools.includes('open_panel'), '平台受限模式须收到实际工具定义');
      const callId = prompt === firstPrompt ? 'cr141-allow' : prompt === secondPrompt ? 'cr141-deny' : 'cr141-stop';
      const receipt = prior.find(row => row.tool_call_id === callId);
      if (!receipt) delta = { tool_calls: [toolCall(callId, 'open_panel', { kind: 'file', key: 'fixture.txt', title: longTitle })] };
      else if (prompt === firstPrompt) {
        assert.match(String(receipt.content), /"requested":\s*true/);
        delta = { content: approvedAnswer };
      } else {
        assert.equal(prompt, secondPrompt, '停止的工具不可再次执行');
        assert.match(String(receipt.content), /拒绝/);
        delta = { content: deniedAnswer };
      }
    }
    result.requests.push({ prompt, model: body.model, requestBytes: Buffer.byteLength(JSON.stringify(body)),
      receipts: prior.map(row => row.tool_call_id), tool: delta.tool_calls?.[0]?.function.name });
    if (delta.tool_calls) await pause(850);
    response.writeHead(200, { 'content-type': 'text/event-stream' });
    response.end(`data: ${JSON.stringify({ choices: [{ index: 0, delta, finish_reason: delta.tool_calls ? 'tool_calls' : 'stop' }], usage: { prompt_tokens: 12, completion_tokens: 7 } })}\n\ndata: [DONE]\n\n`);
  } catch (error) {
    result.modelErrors.push(error.message);
    response.writeHead(400).end('本地夹具请求不匹配');
  }
});

const [modelPort, proxyPort] = await Promise.all([listen(upstream), listen(proxy)]);
const env = { ...process.env };
for (const key of Object.keys(env)) {
  if (/^(SMOKE_|TAURI_SMOKE$|WEBVIEW2_|OPENAI_|ANTHROPIC_|CLAUDE_|CODEX_|XAI_|GROK_|TIERFLOW_|AGENT_WORKBENCH_|HTTP_PROXY$|HTTPS_PROXY$|ALL_PROXY$|NO_PROXY$)/i.test(key)) delete env[key];
}
Object.assign(env, {
  APPDATA: join(base, 'roaming'), LOCALAPPDATA: join(base, 'local'), TEMP: join(base, 'tmp'), TMP: join(base, 'tmp'),
  TAURI_SMOKE: '1', SMOKE_KEEP_DB: '1', SMOKE_MOCKBIN: join(base, 'bin'),
  HTTP_PROXY: `http://127.0.0.1:${proxyPort}`, HTTPS_PROXY: `http://127.0.0.1:${proxyPort}`,
  ALL_PROXY: `http://127.0.0.1:${proxyPort}`, NO_PROXY: '127.0.0.1,localhost,tauri.localhost',
});

let app, browser, page, cdp, launchCount = 0, phase;
const diagnostics = [];
const invoke = (name, args = {}) => page.evaluate(([name, args]) => window.__TAURI_INTERNALS__.invoke(name, args), [name, args]);
const projectName = letter => `CR-141 隔离项目 ${letter}`;
const input = () => page.locator('textarea.chat-ta').filter({ visible: true }).first();
const approval = () => page.locator('.chat-composer-approval').filter({ visible: true });
const picker = () => page.locator('[data-chat-overlay="model"]').filter({ visible: true });
const modelChip = () => page.locator('.chat-ctl-chip.model').filter({ visible: true }).first();
const asJson = row => JSON.parse(row.metaJson ?? '{}');

async function until(read, label, timeout = 14000) {
  const end = Date.now() + timeout;
  while (Date.now() < end) {
    const value = await read();
    if (value) return value;
    await pause(130);
  }
  throw new Error(`等待超时：${label}`);
}

async function start() {
  const probe = createServer();
  const port = await listen(probe);
  await new Promise(done => probe.close(done));
  launchCount++;
  const webviewData = join(base, `webview-${launchCount}`);
  mkdirSync(webviewData);
  app = spawn(candidateCopy, [], {
    cwd: base, windowsHide: true, stdio: ['ignore', 'ignore', 'pipe'],
    env: { ...env, WEBVIEW2_USER_DATA_FOLDER: webviewData,
      WEBVIEW2_ADDITIONAL_BROWSER_ARGUMENTS: `--remote-debugging-port=${port} --remote-allow-origins=*` },
  });
  app.stderr.on('data', chunk => diagnostics.push(chunk.toString('utf8')));
  console.log(`隔离宿主 ${app.pid}，WebView2 调试端口 ${port}`);
  result.launches ??= [];
  result.launches.push({ pid: app.pid, port });
  const cdpUrl = `http://127.0.0.1:${port}`;
  await until(async () => {
    if (app.exitCode !== null) throw new Error(`候选程序退出：${app.exitCode}`);
    try { return (await (await fetch(`${cdpUrl}/json/list`, { signal: AbortSignal.timeout(750) })).json()).some(tab => tab.type === 'page'); }
    catch { return false; }
  }, 'WebView2 页面', 45000);
  browser = await chromium.connectOverCDP(cdpUrl, { timeout: 12000 });
  page = browser.contexts()[0].pages().find(tab => tab.url().startsWith('http://tauri.localhost')) ?? browser.contexts()[0].pages()[0];
  page.on('pageerror', error => result.browserErrors.push({ phase, message: error.message }));
  page.setDefaultTimeout(8500);
  await page.locator('.nav-item').first().waitFor();
  cdp = await page.context().newCDPSession(page);
  result.webview = await cdp.send('Browser.getVersion');
  assert.equal(realpathSync(await invoke('app_data_dir')), realpathSync(join(base, 'data')));
  assert(existsSync(join(base, 'data', 'db', 'workbench-smoke.db')));
  assert(!existsSync(join(base, 'data', 'db', 'workbench.db')));
  await viewport(1440, 900);
}

async function close() {
  const pid = app?.pid;
  if (pid && app.exitCode === null) {
    try { execFileSync('taskkill.exe', ['/PID', String(pid), '/T', '/F'], { windowsHide: true, stdio: 'ignore' }); }
    catch { if (app.exitCode === null) app.kill(); }
    await Promise.race([new Promise(done => app.once('exit', done)), pause(1800)]);
  }
  await browser?.close().catch(() => {});
}

async function viewport(width, height) {
  await page.setViewportSize({ width, height });
  await cdp.send('Emulation.setDeviceMetricsOverride', { width, height, deviceScaleFactor: 1, mobile: false });
  await pause(90);
  const actual = await page.evaluate(() => ({ width: innerWidth, height: innerHeight, dpr: devicePixelRatio }));
  result.viewports ??= [];
  result.viewports.push({ requested: { width, height, dpr: 1 }, actual });
  console.log(`视口 ${JSON.stringify(actual)}`);
  assert.equal(actual.width, width);
  assert.equal(actual.height, height);
  assert(Math.abs(actual.dpr - 1) < 0.00001);
}

async function check(name, run) {
  phase = name;
  try {
    const details = await run();
    result.checks.push({ name, passed: true, details });
    console.log(`通过 ${name}`);
  } catch (error) {
    result.checks.push({ name, passed: false, error: error.message });
    console.error(`失败 ${name} ${error.message}`);
    if (page) await shot(`failure-${result.checks.length}`).catch(() => {});
  }
}

async function shot(label, target = page) {
  const name = `${label}.png`;
  await target.screenshot({ path: join(output, name), timeout: 7000 });
  result.screenshots.push(name);
}

async function openProject(letter) {
  const card = page.getByRole('article', { name: `打开项目 ${projectName(letter)}` });
  if (!await card.isVisible()) {
    await page.getByRole('button', { name: '首页', exact: true }).click();
    await page.locator('.nav-item:visible').filter({ hasText: '项目管理' }).click();
  }
  await card.getByRole('button', { name: '打开', exact: true }).click();
  await input().waitFor();
}

async function setTheme(theme) {
  if (await page.evaluate(() => document.documentElement.dataset.theme) !== theme) {
    await page.getByRole('button', { name: '切换主题', exact: true }).click();
  }
  await page.waitForFunction(theme => document.documentElement.dataset.theme === theme, theme);
}

const modelId = suffix => `cr141-model-${suffix}`;
const effortLabel = text => text[0].toUpperCase() + text.slice(1);
const savedSession = id => invoke('chat_session_get', { id });
const chooseModel = suffix => picker().locator(`.chat-model-row[title="${modelId(suffix)}"]`).click();
const expectModel = (id, suffix, effort) => until(async () => {
  const session = await savedSession(id);
  return session.modelId === modelId(suffix) && session.effort === effort && (await modelChip().innerText()).includes(effortLabel(effort));
}, `模型 ${suffix} 与等级 ${effort} 在 IPC 和界面一致`);

async function scrollEvidence(target, prefix, parent) {
  const measure = element => element.evaluate(el => ({
    top: el.scrollTop, max: el.scrollHeight - el.clientHeight, width: el.clientWidth,
    active: el.classList.contains('scrollbar-active'), color: getComputedStyle(el).scrollbarColor,
  }));
  await target.evaluate(el => { el.scrollTop = 0; });
  await target.hover();
  await pause(790);
  const idle = await measure(target);
  assert(idle.max > 65 && !idle.active, JSON.stringify(idle));
  await shot(`${prefix}-idle`, target);
  await page.mouse.wheel(0, 42);
  const active = await until(async () => {
    const state = await measure(target);
    return state.active && state.top > idle.top && state;
  }, '实际滚动使原生滑块出现');
  if (parent) assert.equal((await measure(parent)).active, false);
  await shot(`${prefix}-active`, target);
  await page.mouse.wheel(0, 31);
  const continuous = await until(async () => {
    const state = await measure(target);
    return state.active && state.top > active.top && state;
  }, '连续滚动维持显隐计时');
  await shot(`${prefix}-continuous`, target);
  await pause(800);
  const stopped = await measure(target);
  assert(!stopped.active && stopped.top >= continuous.top && idle.width === stopped.width && active.width === idle.width);
  assert.notEqual(active.color, idle.color);
  assert.equal(stopped.color, idle.color);
  await shot(`${prefix}-stopped`, target);
  return { idle, active, continuous, stopped };
}

async function send(text) {
  await input().fill(text);
  await page.getByRole('button', { name: '发送', exact: true }).filter({ visible: true }).click();
  await until(async () => await approval().isVisible() || (await input().inputValue({ timeout: 500 }).catch(() => null)) === '', '用户请求交给原生宿主');
}

const messages = sessionId => invoke('chat_messages', { sessionId });
const history = async (sessionId, requestId, status) => until(async () => (await messages(sessionId)).map(asJson)
  .find(meta => meta.approvalId === requestId && meta.approvalStatus === status), `审批 ${status} 已持久化`);

async function markDraft(value) {
  await input().fill(value);
  await input().evaluate(el => { el.focus(); el.setSelectionRange(2, 7, 'backward'); window.__cr141FixtureTextarea = el; });
}

const draftState = () => page.locator('textarea.chat-ta').evaluateAll(nodes => {
  const el = nodes.find(node => node === window.__cr141FixtureTextarea);
  return el && { value: el.value, start: el.selectionStart, end: el.selectionEnd, direction: el.selectionDirection,
    focused: document.activeElement === el };
});

async function observeCreatedSubagent(toolId) {
  await page.evaluate(toolId => {
    window.__cr141ChildIdentityObserver?.disconnect();
    window.__cr141ChildIdentitySamples = [];
    const sample = () => {
      const card = [...document.querySelectorAll('.chat-agent-event')]
        .find(node => node.dataset.parentToolId === toolId && node.getClientRects().length);
      if (!card) return;
      const mark = card.querySelector('.chat-agent-cli-mark, .chat-agent-generic-mark');
      const next = { agentId: card.dataset.agentId ?? null, generation: card.dataset.agentGeneration ?? null,
        state: card.querySelector('.chat-agent-state')?.textContent, displayCli: mark?.dataset.displayCli ?? null,
        actualCli: mark?.dataset.actualCli ?? null, generic: mark?.classList.contains('chat-agent-generic-mark') ?? true };
      const samples = window.__cr141ChildIdentitySamples;
      if (samples.length < 32 && JSON.stringify(samples.at(-1)) !== JSON.stringify(next)) samples.push(next);
    };
    window.__cr141ChildIdentityObserver = new MutationObserver(sample);
    window.__cr141ChildIdentityObserver.observe(document.body, { childList: true, subtree: true, attributes: true, characterData: true });
    sample();
  }, toolId);
}

try {
  execFileSync('rustc', ['--edition=2021', fixtureSource, '-o', cliFixture], { windowsHide: true });
  await start();
  await invoke('set_setting', { key: 'memory.extract.enabled', value: '0' });
  await invoke('set_setting', { key: 'chat.defaultPlatformPermission', value: 'limited' });
  await invoke('set_setting', { key: 'aiTools.enabled', value: '1' });
  await invoke('set_theme', { theme: 'light' });
  assert.equal((await invoke('sdk_detect_one', { sdkId: 'grok', force: true })).path, cliFixture);
  const providerId = await invoke('provider_save', { draft: {
    name: '模型供应商 A', protocol: 'openai', apiMode: 'Chat', disabled: false,
    endpoints: [{ protocol: 'openai', baseUrl: `http://127.0.0.1:${modelPort}/v1`, enabled: true }],
    keys: [{ alias: '仅本地夹具', secret: 'fixture-only', enabled: true, protocol: '', models: [] }],
    models: Array.from({ length: 23 }, (_, index) => {
      const suffix = ['a', 'b', 'fresh'][index] ?? String(index + 1);
      return { modelId: modelId(suffix), displayName: ['模型 A', '模型 B', '首次选择'][index] ?? `示例模型 ${suffix}`,
        text: true, vision: false, imageGen: false, efforts: { low: 'low', medium: 'medium', high: 'high' },
        defaultEffort: 'medium', contextWindow: 1048576, maxTokens: 2048 };
    }),
  } });
  await invoke('set_setting', { key: 'cli.preferences.grok', value: JSON.stringify({ route: { slots: [], fallback: { model: `${providerId}/${modelId('a')}`, effort: 'medium' } } }) });
  const projects = {};
  for (const letter of ['A', 'B', 'C']) {
    const rootUri = join(base, `project-${letter.toLowerCase()}`);
    writeFileSync(join(rootUri, 'fixture.txt'), '仅合成数据。');
    projects[letter] = await invoke('create_project', { name: projectName(letter), kind: 'code', rootUri });
  }
  const session = await invoke('chat_session_create', { projectId: projects.A.id, runner: 'platform', providerId, modelId: modelId('a'), ordinaryDefaults: true });
  await page.reload({ waitUntil: 'domcontentloaded' });
  await openProject('A');
  await setTheme('light');

  await check('原生模型菜单首次默认、A/B 各自记忆、重复选择和外点', async () => {
    await modelChip().click();
    await chooseModel('a');
    await expectModel(session.id, 'a', 'medium');
    await picker().getByRole('button', { name: 'High', exact: true }).click();
    await expectModel(session.id, 'a', 'high');
    await chooseModel('b');
    await expectModel(session.id, 'b', 'medium');
    await picker().getByRole('button', { name: 'Low', exact: true }).click();
    await expectModel(session.id, 'b', 'low');
    await chooseModel('a');
    await expectModel(session.id, 'a', 'high');
    await chooseModel('a');
    await expectModel(session.id, 'a', 'high');
    await chooseModel('b');
    await expectModel(session.id, 'b', 'low');
    await chooseModel('fresh');
    await expectModel(session.id, 'fresh', 'medium');
    await chooseModel('a');
    await expectModel(session.id, 'a', 'high');
    assert.doesNotMatch(await picker().innerText(), /打开审批|有效记忆/);
    await shot('1440-light-model-menu');
    const scroll = await scrollEvidence(picker().locator('.chat-model-list'), '1440-light-model-list');
    const heading = page.getByText('会话历史', { exact: true }).filter({ visible: true }).first();
    await heading.click();
    await picker().waitFor({ state: 'hidden' });
    return scroll;
  });

  for (const [prompt, decision, status, answer, theme, width, height] of [
    [firstPrompt, '允许一次', 'allowed', approvedAnswer, 'light', 1440, 900],
    [secondPrompt, '拒绝', 'denied', deniedAnswer, 'dark', 390, 844],
    [stopPrompt, '停止任务', 'cancelled', '', 'light', 1440, 900],
  ]) {
    await check(`原生会话审批 ${decision}、原身份与草稿`, async () => {
      await viewport(width, height);
      await setTheme(theme);
      await send(prompt);
      if (!await approval().isVisible()) await markDraft('隔离验证保留反向选区的原草稿');
      const before = await draftState();
      await approval().waitFor();
      if (status === 'allowed') {
        const expectedTitle = '查看说明文档并汇报原请求结果';
        assert.equal((await savedSession(session.id)).title, expectedTitle);
        assert.equal((await messages(session.id)).some(row => row.role === 'assistant' && row.content.includes(approvedAnswer)), false);
        await page.locator('.chat-hist-title:visible').filter({ hasText: expectedTitle }).waitFor();
        await shot('1440-light-title-before-approval');
      }
      assert.equal(await page.locator('dialog[open], [aria-modal=true]').filter({ visible: true }).count(), 0);
      assert.equal(await input().count(), 0);
      const requestId = await approval().getAttribute('data-approval-request');
      assert(requestId);
      const pending = await history(session.id, requestId, 'pending');
      const identity = { sessionId: pending.approvalSessionId, turnId: pending.turnId, toolId: pending.toolId };
      assert.equal(identity.sessionId, session.id);
      assert(identity.turnId && identity.toolId);
      const reply = { sessionId: session.id, turnId: identity.turnId, toolId: identity.toolId, requestId, decision: 'allowOnce' };
      await assert.rejects(invoke('chat_approve_tool', { ...reply, turnId: 'wrong-turn' }));
      await assert.rejects(invoke('chat_approve_tool', { ...reply, toolId: 'wrong-tool' }));
      const prefix = `${width}-${theme}-approval-${status}`;
      await shot(prefix);
      const scroll = await scrollEvidence(approval().locator('pre'), `${prefix}-parameters`, page.locator('.chat-msgs:visible').first());
      await approval().getByRole('button', { name: decision, exact: true }).click();
      await approval().waitFor({ state: 'hidden' });
      await history(session.id, requestId, status);
      await assert.rejects(invoke('chat_approve_tool', reply));
      assert(before, '联机夹具必须实际输入草稿并记录选区');
      await until(async () => JSON.stringify(await draftState()) === JSON.stringify(before), '原草稿和反向选区恢复');
      if (answer) await until(async () => (await messages(session.id)).some(row => row.role === 'assistant' && row.content.includes(answer)), '原父轮最终结果持久化');
      await until(() => invoke('chat_status', { id: session.id }).then(value => !value), '原轮退出运行态');
      if (status === 'allowed') {
        const renamed = await until(async () => {
          const current = await savedSession(session.id);
          return /查看说明文档/.test(current.title) && !current.title.includes('请先核对上下文') && current.title;
        }, '真实答复后异步写入任务摘要标题');
        assert((await messages(session.id)).some(row => row.role === 'user' && row.content === firstPrompt));
        assert(renamed.length > 0);
      }
      await shot(`${prefix}-settled`);
      return { requestId, toolId: identity.toolId, turnId: identity.turnId, draftTested: Boolean(before), scroll };
    });
  }

  await check('桌面进程重启后在另一项目恢复逐模型记忆', async () => {
    const legacy = await invoke('chat_session_create', { runner: 'platform', providerId, modelId: modelId('a') });
    await close();
    const dbPath = join(base, 'data', 'db', 'workbench-smoke.db');
    execFileSync('python', ['-X', 'utf8', '-c', `import sqlite3,sys
with sqlite3.connect(sys.argv[1]) as conn:
 sid=sys.argv[2]
 conn.execute("UPDATE session SET title=?, updatedAt=123 WHERE id=?", ('待生成任务标题',sid))
 conn.execute("INSERT INTO message(id,sessionId,role,content,createdAt) VALUES(?,?,'user',?,?)", ('bug047-old-user',sid,'检查历史会话加载',123))`, dbPath, legacy.id], { windowsHide: true });
    await start();
    const recovered = await until(async () => {
      const row = await savedSession(legacy.id);
      return row.title === '检查历史会话加载' && row;
    }, '重启后补齐旧标题');
    assert.equal(recovered.updatedAt, 123);
    assert.equal((await invoke('chat_sessions_page', { keyword: '检查历史会话加载', limit: 10 })).items[0].id, legacy.id);
    await openProject('B');
    await page.getByRole('button', { name: '新会话', exact: true }).filter({ visible: true }).first().click();
    const current = await until(async () => (await invoke('chat_sessions_page', { projectId: projects.B.id, limit: 10 })).items[0], '另一项目已创建普通会话');
    assert(current && current.id !== session.id);
    await expectModel(current.id, 'a', 'high');
    await modelChip().click();
    await chooseModel('b');
    await expectModel(current.id, 'b', 'low');
    await chooseModel('a');
    await expectModel(current.id, 'a', 'high');
    await page.keyboard.press('Escape');
    await picker().waitFor({ state: 'hidden' });
    return { firstSession: session.id, restartedSession: current.id, launchCount };
  });

  await check('实际 Grok 协议夹具的子审批回原父轮，最终结果留存', async () => {
    await viewport(1440, 900);
    await setTheme('light');
    await invoke('set_setting', { key: 'chat.defaultPlatformPermission', value: 'full' });
    const childSession = await invoke('chat_session_create', { projectId: projects.C.id, runner: 'platform', providerId, modelId: modelId('a'), ordinaryDefaults: true });
    await openProject('C');
    await observeCreatedSubagent('cr141-child');
    await send(childPrompt);
    await approval().getByText(/Grok.*Fixture command/).waitFor();
    const requestId = await approval().getAttribute('data-approval-request');
    const pending = await history(childSession.id, requestId, 'pending');
    assert(pending.producerId && pending.generation > 0);
    assert.equal(await approval().locator('pre').innerText().then(text => JSON.parse(text).command), 'diagnostic');
    const childCard = page.locator(`.chat-agent-event[data-agent-id=${JSON.stringify(pending.producerId)}][data-agent-generation="${pending.generation}"]`);
    await childCard.waitFor({ state: 'visible' });
    assert.equal(await childCard.count(), 1, '原父轮同一个子代次只能呈现一张过程卡');
    await until(async () => await childCard.locator('.chat-agent-state').innerText() === '等待审批', '同子运行及代次过程卡显示等待审批');
    assert.equal(await childCard.locator('.chat-agent-cli-mark').getAttribute('data-display-cli'), 'grok');
    assert.equal(await childCard.locator('.cli-logo').getAttribute('data-cli'), 'grok');
    assert.equal(await childCard.locator('.cli-logo.asset-unavailable').count(), 0);
    await until(() => childCard.locator('.cli-logo img').evaluate(image => image.complete && image.naturalWidth > 0), 'Grok 原始品牌资源已实际显示');
    const createdIdentitySamples = await page.evaluate(() => window.__cr141ChildIdentitySamples);
    assert(createdIdentitySamples.length > 0, '记录子调用首次可见身份');
    assert.equal(createdIdentitySamples[0].displayCli, 'grok', '子调用首次可见时即显示目标 Grok Logo');
    assert(createdIdentitySamples.every(sample => sample.displayCli === 'grok' && !sample.generic), '创建、运行和待审期间未显示其他或通用 Logo');
    const observedBeforeActualIdentity = createdIdentitySamples.some(sample => sample.actualCli === null && sample.displayCli === 'grok'
      && (sample.agentId === null || sample.agentId === pending.producerId)
      && (sample.generation === null || Number(sample.generation) === pending.generation));
    await shot('1440-light-grok-child-approval');
    await shot('1440-light-grok-child-pending-card', childCard);
    await approval().getByRole('button', { name: '允许一次', exact: true }).click();
    await history(childSession.id, requestId, 'allowed');
    const rows = await until(async () => {
      const rows = await messages(childSession.id);
      return rows.some(row => row.role === 'assistant' && row.content.includes(childAnswer)) && rows;
    }, '回注子智能体结果后的父轮答复', 35000);
    assert(!rows.some(row => asJson(row).kind === 'subagentSummary'));
    await until(() => invoke('chat_status', { id: childSession.id }).then(value => !value), '子结果回注后原父轮完成');
    const finalState = (await childCard.locator('.chat-agent-state').textContent())?.trim();
    assert(finalState && finalState !== '等待审批', '决定后真实过程状态不保留已结算的等待显示');
    const identitySamples = await page.evaluate(() => {
      window.__cr141ChildIdentityObserver?.disconnect();
      return window.__cr141ChildIdentitySamples;
    });
    await shot('1440-light-grok-child-result');
    return { requestId, agentId: pending.producerId, generation: pending.generation, createdIdentitySamples, identitySamples,
      observedBeforeActualIdentity, waitedState: '等待审批', finalState };
  });
} catch (error) {
  result.setupError = error.stack;
  console.error(error);
  if (page) await shot('setup-failure').catch(() => {});
} finally {
  await close();
  for (const server of [upstream, proxy]) { server.closeAllConnections(); server.close(); }
  result.finalSourceHashes = Object.fromEntries(sourcePaths.map(path => [path, hash(path)]));
  result.sourcesChangedDuringRun = sourcePaths.filter(path => result.sourceHashes[path] !== result.finalSourceHashes[path]);
  result.passed = !result.setupError && result.checks.length === 6 && result.checks.every(row => row.passed)
    && result.browserErrors.length === 0 && result.modelErrors.length === 0 && result.sourcesChangedDuringRun.length === 0;
  writeFileSync(join(output, 'results.json'), JSON.stringify(result, null, 2) + '\n');
  writeFileSync(join(output, 'application.log'), diagnostics.join(''));
}

process.exitCode = result.passed ? 0 : 1;
