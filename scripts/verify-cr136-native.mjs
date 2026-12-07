// CR-136 真实 Tauri/WebView2 验证：隔离数据目录、合成项目、真实 IPC，不连接模型。
import { chromium } from 'file:///C:/Users/gaohu/AppData/Local/npm-cache/_npx/e41f203b7505f1fb/node_modules/playwright/index.mjs';
import { spawn, execFileSync } from 'node:child_process';
import { createServer } from 'node:http';
import { mkdtempSync, mkdirSync, writeFileSync, readFileSync, existsSync, copyFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { tmpdir } from 'node:os';
import { randomUUID } from 'node:crypto';

const root = mkdtempSync(join(tmpdir(), 'nestcraft-cr136-native-'));
const out = resolve('docs/Test/cr136-v2.1-native');
mkdirSync(out, { recursive: true });
for (const name of ['data', 'roaming', 'local', 'temp', 'project', 'mockbin']) mkdirSync(join(root, name));
mkdirSync(join(root, 'project', 'src'), { recursive: true });
writeFileSync(join(root, 'project', 'src', 'main.rs'), 'fn main() { println!("cr136"); }\n');
writeFileSync(join(root, 'project', 'src', 'domain.ts'), 'export const domain = "fixture";\n');
writeFileSync(join(root, 'project', 'src', 'api.ts'), 'export async function load() { return null; }\n');
mkdirSync(join(root, 'project', 'docs'));
writeFileSync(join(root, 'project', 'docs', 'spec.md'), '# 不进入逆向范围的文档\n');
for (const cli of ['claude', 'codex', 'grok']) writeFileSync(join(root, 'mockbin', `${cli}.exe`), '');

const probe = createServer();
await new Promise(done => probe.listen(0, '127.0.0.1', done));
const port = probe.address().port;
await new Promise(done => probe.close(done));

const sourceExe = resolve(process.env.CR136_NATIVE_EXE || 'src-tauri/target/debug/agent-workbench.exe');
assertExists(sourceExe, '缺少 Tauri 调试程序，请先 cargo build');
const exe = join(root, 'agent-workbench.exe');
copyFileSync(sourceExe, exe);
const env = {
  ...process.env,
  APPDATA: join(root, 'roaming'),
  LOCALAPPDATA: join(root, 'local'),
  TEMP: join(root, 'temp'),
  TMP: join(root, 'temp'),
  TAURI_SMOKE: '1',
  SMOKE_KEEP_DB: '1',
  SMOKE_MOCKBIN: join(root, 'mockbin'),
  WEBVIEW2_USER_DATA_FOLDER: join(root, 'webview2'),
  WEBVIEW2_ADDITIONAL_BROWSER_ARGUMENTS: `--remote-debugging-port=${port} --remote-allow-origins=*`,
};
delete env.SMOKE_AUTORUN;

const checks = [];
const errors = [];
const logs = [];
let child;
let browser;
let vite;
const pause = ms => new Promise(done => setTimeout(done, ms));
const check = (name, ok, detail = '') => {
  if (!ok) throw new Error(`${name}${detail ? `：${detail}` : ''}`);
  checks.push(name);
  console.log('PASS', name);
};
function assertExists(path, message) {
  if (!existsSync(path)) throw new Error(message);
}
async function until(read, accept, timeout = 45000) {
  const end = Date.now() + timeout;
  let value;
  while (Date.now() < end) {
    value = await read();
    if (accept(value)) return value;
    await pause(200);
  }
  throw new Error(`等待超时：${JSON.stringify(value)}`);
}
const report = () => {
  writeFileSync(
    join(out, 'results.json'),
    JSON.stringify({ root, checks, errors, logs, screenshots: out, date: new Date().toISOString() }, null, 2),
  );
};

const node = (id, type, title, x, y, config = {}) => ({ id, type, title, x, y, config });
const startConfig = { trigger: 'manual', catchUp: 'skip', overlap: 'skip', queueLimit: 1, maxRunMinutes: 120, parallelism: 2 };
const definition = (providerId, model) => {
  const exec = (prompt, extra = {}) => ({
    cli: 'claude', providerId, model, permission: 'plan', prompt, timeoutSec: 60, retries: 0, ...extra,
  });
  return {
    schemaVersion: 1,
    direction: 'reverse',
    origin: 'manual',
    nodes: [
      node('start', 'start', '源码范围与证据冻结', 120, 20, startConfig),
      node('map', 'exec', '生成模块地图', 120, 150, exec('只读调研目录、入口与业务域，输出证据路径与未知项。')),
      node('a', 'exec', '并行分片 A · 项目与空间', 20, 300, exec('只读调研项目、空间与文件定位。', { parallelGroup: 'shards' })),
      node('b', 'exec', '并行分片 B · 任务与执行', 240, 300, exec('只读调研任务、编排与执行账本。', { parallelGroup: 'shards' })),
      node('merge', 'exec', '合并业务能力与证据', 120, 450, exec('合并分片证据，保留冲突与未知项。')),
      node('end', 'end', '人工确认接入', 120, 600, { status: 'waiting_human' }),
    ],
    edges: [
      { id: 'e1', from: 'start', to: 'map' },
      { id: 'e2', from: 'map', to: 'a' },
      { id: 'e3', from: 'map', to: 'b' },
      { id: 'e4', from: 'a', to: 'merge' },
      { id: 'e5', from: 'b', to: 'merge' },
      { id: 'e6', from: 'merge', to: 'end' },
    ],
  };
};

try {
  try {
    await fetch('http://127.0.0.1:1420');
  } catch {
    vite = spawn(process.execPath, ['node_modules/vite/bin/vite.js', '--host', '127.0.0.1'], {
      cwd: resolve('.'),
      windowsHide: true,
      stdio: 'ignore',
    });
    await pause(1800);
  }
  child = spawn(exe, [], { cwd: root, env, windowsHide: true, stdio: ['ignore', 'pipe', 'pipe'] });
  child.stderr.on('data', data => logs.push(data.toString()));
  const version = await until(async () => {
    try {
      return await (await fetch(`http://127.0.0.1:${port}/json/version`)).json();
    } catch {
      return null;
    }
  }, Boolean, 60000);
  browser = await chromium.connectOverCDP(`http://127.0.0.1:${port}`);
  const page = await until(
    async () => browser.contexts().flatMap(context => context.pages()).find(item => /1420|tauri/.test(item.url())),
    Boolean,
    60000,
  );
  const pageErrors = [];
  page.on('pageerror', error => pageErrors.push(error.message));
  await page.waitForFunction(() => window.__TAURI_INTERNALS__?.invoke, null, { timeout: 30000 });

  const dist = resolve('src-tauri/dist');
  const origin = new URL(page.url()).origin;
  await page.route(`${origin}/**`, async route => {
    const name = decodeURIComponent(new URL(route.request().url()).pathname);
    const file = resolve(dist, `.${name === '/' ? '/index.html' : name}`);
    if (!file.startsWith(dist) || !existsSync(file)) {
      await route.fulfill({ status: 404, body: 'not found' });
      return;
    }
    const mime = file.endsWith('.js')
      ? 'text/javascript'
      : file.endsWith('.css')
        ? 'text/css'
        : file.endsWith('.html')
          ? 'text/html; charset=utf-8'
          : file.endsWith('.svg')
            ? 'image/svg+xml'
            : 'application/octet-stream';
    await route.fulfill({ contentType: mime, body: readFileSync(file) });
  });
  await page.goto(`${origin}/?cr136-native=1`, { waitUntil: 'domcontentloaded' });
  await page.waitForSelector('.nav-item', { timeout: 30000 });
  const invoke = (name, args = {}) =>
    page.evaluate(({ name, args }) => window.__TAURI_INTERNALS__.invoke(name, args), { name, args });

  await invoke('set_setting', { key: 'memory.extract.enabled', value: '0' });
  const project = await invoke('create_project', {
    name: 'CR136 统一编排隔离验证',
    kind: 'code',
    rootUri: join(root, 'project'),
  });
  const provider = async protocol =>
    invoke('provider_save', {
      draft: {
        id: null,
        name: `CR136 ${protocol} 合成供应商`,
        protocol,
        apiMode: protocol === 'anthropic' ? 'Anthropic' : 'Responses',
        disabled: false,
        headersJson: null,
        keys: [{ id: null, alias: '不可执行测试占位', secret: 'fixture-not-a-real-secret', enabled: true, protocol: '', models: [] }],
        endpoints: [{ id: null, protocol, baseUrl: 'http://127.0.0.1:9', enabled: true }],
        models: [{
          id: null,
          modelId: protocol === 'anthropic' ? 'fixture-claude' : 'fixture-codex',
          displayName: `${protocol} 夹具`,
          text: true,
          vision: false,
          imageGen: false,
          efforts: {},
          defaultEffort: null,
          contextWindow: 128000,
          maxTokens: 4096,
        }],
      },
    });
  const anthropic = await provider('anthropic');
  const openai = await provider('openai');
  await invoke('sdk_list');
  await invoke('orchestration_authorize', { projectId: project.id, enabled: true, reason: 'CR136 隔离视觉验证' });

  const saved = await invoke('orchestration_flow_save', {
    input: {
      projectId: project.id,
      scope: 'code',
      id: null,
      name: '逆向统一编排视觉验证',
      description: '合成隔离流程，不启动 CLI',
      revision: 0,
      definition: definition(anthropic, 'fixture-claude'),
    },
  });
  const published = await invoke('orchestration_flow_publish', {
    projectId: project.id,
    flowId: saved.id,
    revision: saved.revision,
  });
  check('隔离项目与逆向已发布流程创建成功', Boolean(published.publishedPlanHash));

  await page.reload({ waitUntil: 'domcontentloaded' });
  await page.waitForSelector('.nav-item');
  await page.locator('.home-tab .nc-tab-focus').click();
  await page.getByText('项目管理', { exact: true }).first().click();
  await page.getByLabel(`打开项目 ${project.name}`).click();
  await page.getByRole('tab', { name: '任务', exact: true }).click();
  const taskMenu = page.getByRole('navigation', { name: '任务二级菜单' });
  await taskMenu.getByRole('button', { name: '编排', exact: true }).click();
  await page.waitForSelector('.orch-panel:visible');
  check('任务页存在唯一「编排」二级入口', (await taskMenu.getByRole('button').allTextContents()).join('/') === '派发/编排');
  const aiToggle = page.getByRole('button', { name: 'AI 侧栏', exact: true });
  if ((await aiToggle.getAttribute('aria-pressed')) === 'true') await aiToggle.click();
  await page.locator('.orch-flow-select').filter({ hasText: '逆向统一编排视觉验证' }).first().click();
  await page.waitForSelector('[data-node-id="map"]');
  check('逆向流程在统一画布中显示 6 个节点', (await page.locator('.orch-flow-node').count()) === 6);
  check('并行分片被同一画布标注', (await page.locator('.orch-flow-parallel').count()) >= 1);
  const scale = await page.locator('.orch-flow-canvas').evaluate(element => {
    const value = getComputedStyle(element).transform;
    const match = value.match(/matrix\(([^,]+),/);
    return match ? Number(match[1]) : 1;
  });
  check('默认画布保持可读的 100% 比例，不按高度压到最小', scale >= 0.95, `scale=${scale}`);
  await page.screenshot({ path: join(out, '01-reverse-editor-light-1440.png') });
  checks.push('SC-136-N01 真实逆向编辑器浅色截图');

  await page.getByRole('button', { name: '确认计划', exact: true }).click();
  await page.waitForSelector('.orch-send-confirm', { timeout: 15000 });
  check('确认计划后显示源码发送确认，不自动执行', (await page.locator('.orch-plan-status').innerText()).includes('计划已确认'));
  check('逆向未勾选源码同意时开始按钮禁用', await page.getByRole('button', { name: '开始逆向', exact: true }).isDisabled());
  const sendText = await page.locator('.orch-send-confirm').innerText();
  check(
    '源码发送确认列出文件数、排除项与目标',
    /3 个源码文件/.test(sendText) && /排除/.test(sendText) && /服务端开始前会重新计算范围 hash/.test(sendText) && /fixture-claude/.test(sendText),
    sendText,
  );
  await page.screenshot({ path: join(out, '02-plan-confirmed-source-consent-1440.png') });
  checks.push('SC-136-N02 计划确认与源码发送确认分离截图');

  await page.locator('.orch-send-consent input').check();
  check('勾选源码发送后开始按钮可用', !(await page.getByRole('button', { name: '开始逆向', exact: true }).isDisabled()));
  const nameBox = page.locator('.orch-flow-name');
  const originalName = await nameBox.inputValue();
  await nameBox.fill(`${originalName}·改动`);
  await page.waitForTimeout(300);
  check('修改流程名称后计划确认失效且发送面板隐藏', (await page.locator('.orch-send-confirm').count()) === 0 && (await page.getByRole('button', { name: '开始逆向', exact: true }).isDisabled()));
  await page.screenshot({ path: join(out, '03-plan-invalidated-1440.png') });
  checks.push('SC-136-N03 修改后确认失效截图');
  await nameBox.fill(originalName);

  await page.locator('[data-node-id="map"]').click();
  await page.waitForSelector('#orch-prompt');
  const promptBefore = await page.locator('#orch-prompt').inputValue();
  await page.locator('.orch-normalize-btn').click();
  await page.waitForSelector('.orch-prompt-review');
  check('提示词候选并列展示原稿与候选', (await page.locator('.orch-prompt-pane').count()) === 2);
  await page.locator('.orch-prompt-review').scrollIntoViewIfNeeded();
  await page.locator('.orch-prompt-review').screenshot({ path: join(out, '04-prompt-compare-detail-1440.png') });
  await page.screenshot({ path: join(out, '04-prompt-compare-1440.png') });
  checks.push('SC-136-N04 提示词原稿/候选对照截图');
  await page.getByRole('button', { name: '采用候选', exact: true }).click();
  check('采用候选后提示词写入规范结构', (await page.locator('#orch-prompt').inputValue()).includes('【目标】'));
  await page.getByRole('button', { name: '撤销本次规范', exact: true }).click();
  check('撤销规范恢复原稿', (await page.locator('#orch-prompt').inputValue()) === promptBefore);
  await page.getByRole('button', { name: '取消', exact: true }).last().click();

  await page.locator('.orch-ai-entry').first().click();
  await page.waitForSelector('.orch-ai-boundary');
  const aiText = await page.locator('.orch-ai-boundary').innerText();
  check('AI 弹窗声明只生成草稿、不读取正文、不执行', /只生成草稿，不执行/.test(aiText) && /不读取源码正文/.test(aiText));
  await page.screenshot({ path: join(out, '05-ai-draft-dialog-1440.png') });
  checks.push('SC-136-N05 AI 草稿边界截图');
  await page.getByRole('button', { name: '取消', exact: true }).last().click();

  if (await page.getByRole('button', { name: '关闭节点配置', exact: true }).isVisible().catch(() => false)) {
    await page.getByRole('button', { name: '关闭节点配置', exact: true }).click();
  }
  await page.setViewportSize({ width: 390, height: 844 });
  await page.waitForTimeout(700);
  const closeNarrow = page.getByRole('button', { name: '关闭节点配置', exact: true });
  if (await closeNarrow.isVisible().catch(() => false)) {
    await closeNarrow.click();
    await page.waitForTimeout(1000);
  }
  const narrow = await page.evaluate(() => ({
    overflow: document.documentElement.scrollWidth - document.documentElement.clientWidth,
    narrow: Boolean(document.querySelector('.orch-panel.narrow')),
  }));
  check('390px 编排面板进入窄屏布局且无横向溢出', narrow.narrow && narrow.overflow <= 1, JSON.stringify(narrow));
  await page.screenshot({ path: join(out, '06-reverse-narrow-390.png') });
  checks.push('SC-136-N06 390px 窄屏截图');
  await page.setViewportSize({ width: 1440, height: 900 });
  await page.waitForTimeout(500);

  const scroller = page.locator('.orch-flow-scroll:visible').first();
  const metrics = await scroller.evaluate(element => ({ scroll: element.scrollHeight, client: element.clientHeight }));
  if (metrics.scroll > metrics.client) {
    const beforeWidth = await scroller.evaluate(element => element.clientWidth);
    await scroller.evaluate(element => { element.scrollTop += 40; });
    await page.waitForTimeout(80);
    check('UI-SCROLL-001 实际滚动时显示滚动条', await scroller.evaluate(element => element.classList.contains('scrollbar-active')));
    await page.waitForTimeout(850);
    check('UI-SCROLL-001 停止后隐藏且宽度不跳动', await scroller.evaluate((element, width) => !element.classList.contains('scrollbar-active') && element.clientWidth === width, beforeWidth));
  } else {
    checks.push('SC-136-N07 编排编辑区当前无溢出，UI-SCROLL-001 不适用；由全局机制承担');
  }

  const prepared = await invoke('orchestration_plan_prepare', { projectId: project.id, flowId: published.id });
  check('服务端计划准备返回冻结 hash 与源码范围', Boolean(prepared.planHash) && prepared.sourceScope?.fileCount === 3);
  const rejected = async (name, pattern, args) => {
    try {
      await invoke('orchestration_run_now', args);
      throw new Error(`${name} 未被拒绝`);
    } catch (error) {
      const text = String(error);
      if (text.includes('未被拒绝')) throw error;
      check(name, pattern.test(text), text);
    }
  };
  await rejected('错误计划 hash 被拒绝', /PLAN_NOT_CONFIRMED/, {
    projectId: project.id,
    flowId: published.id,
    requestId: randomUUID(),
    planHash: 'sha256:stale',
    sourceScopeHash: prepared.sourceScope.manifestHash,
    sourceConsent: true,
  });
  await rejected('逆向未勾选源码同意被拒绝', /SOURCE_CONSENT_REQUIRED/, {
    projectId: project.id,
    flowId: published.id,
    requestId: randomUUID(),
    planHash: prepared.planHash,
    sourceScopeHash: prepared.sourceScope.manifestHash,
    sourceConsent: false,
  });
  await rejected('源码范围 hash 变化被拒绝', /SOURCE_SCOPE_CHANGED/, {
    projectId: project.id,
    flowId: published.id,
    requestId: randomUUID(),
    planHash: prepared.planHash,
    sourceScopeHash: 'sha256:stale',
    sourceConsent: true,
  });
  writeFileSync(join(out, 'plan-prepare.json'), JSON.stringify(prepared, null, 2));
  check('页面无脚本异常', pageErrors.length === 0, pageErrors.join(' | '));
} catch (error) {
  errors.push(String(error.stack || error));
  console.error(error);
} finally {
  if (browser) await browser.close().catch(() => {});
  if (child?.pid) {
    try {
      execFileSync('taskkill.exe', ['/PID', String(child.pid), '/T', '/F'], { stdio: 'ignore', windowsHide: true });
    } catch {}
  }
  vite?.kill();
  report();
  console.log(JSON.stringify({ checks: checks.length, errors }));
  if (errors.length) process.exitCode = 1;
}
