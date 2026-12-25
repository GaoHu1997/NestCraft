// CR-194 软件组件验证（FEAT-027 / STORY-248）：真实 SettingsCenter + SettingsSearch + 真实 CSS，
// esbuild 隔离打包（Tauri IPC 以合成夹具替代，其余设置子页不加载真实实现），无头 Edge 驱动。
// 覆盖：4 引擎卡、Keenable 公共档/已配置 Key/停用态、配置面板与保存载荷、测试就近与跳过、
// Tavily 回归、输入节点/焦点/选区、UI-SCROLL-001 700ms 动态、深色与 390px 窄屏。
// 未验证：真实 Tauri/WebView2 桌面、真实 Keenable 网络与真实密钥文件、用户验收。
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import http from 'node:http';
import { createRequire } from 'node:module';
import { chromium } from 'file:///C:/Users/gaohu/AppData/Local/npm-cache/_npx/e41f203b7505f1fb/node_modules/playwright/index.mjs';
const require = createRequire(import.meta.url);
const esbuild = require('esbuild');

const root = process.cwd();
const outDir = path.resolve('docs/tmp/cr194-software-build');
const shotDir = path.resolve('docs/Test/screenshots/cr194-software');
fs.mkdirSync(outDir, { recursive: true });
fs.mkdirSync(shotDir, { recursive: true });
const checks = [];
const check = (name, ok) => { if (!ok) throw new Error('FAIL: ' + name); checks.push(name); };

const harness = `
import React, { useState } from 'react';
import { createRoot } from 'react-dom/client';
import { SettingsCenter } from '@/modules/settings/index.tsx';
import '@/theme/tokens.css';
import '@/theme/base.css';
import '@/theme/cr051.css';
import '@/theme/cr051-v6.css';
import '@/modules/settings/settings.css';
import '@/modules/settings/cr085-abilities.css';
import '@/modules/settings/cr118-routing.css';
import '@/modules/settings/cr164-abilities.css';
import '@/components/pane-resize.css';
import { installScrollbarReveal } from '@/components/scrollbar.ts';
installScrollbarReveal();
function Harness() {
  const [tab, setTab] = useState('abilities');
  return <SettingsCenter initialTab={tab} onOpenTab={setTab} onClose={() => { window.__cr194Closed = true; }} />;
}
createRoot(document.getElementById('root')).render(<Harness />);
`;
fs.writeFileSync(path.join(outDir, 'harness.tsx'), harness, 'utf8');

const tauriStubs = {
  '@tauri-apps/api/core': `export async function invoke(cmd,args){ return window.__cr194IPC(cmd,args); }`,
  '@tauri-apps/api/event': `export async function listen(){ return () => {}; }`,
  '@tauri-apps/api/app': `export async function getVersion(){ return '0.0.16'; }`,
};
const settingsStubPlugin = {
  name: 'cr194-stub',
  setup(build) {
    build.onResolve({ filter: /^@tauri-apps\/api\/(core|event|app)$/ }, args => ({ path: args.path, namespace: 'cr194-tauri' }));
    build.onLoad({ filter: /.*/, namespace: 'cr194-tauri' }, args => ({ contents: tauriStubs[args.path], loader: 'js', resolveDir: root }));
    build.onResolve({ filter: /^\.\/Settings(General|Models|ModelRouting|ModelProbe|Sdk|Plugins)$/ }, args => ({ path: args.path, namespace: 'cr194-stub' }));
    build.onResolve({ filter: /^\.\/pluginStore$/ }, () => ({ path: 'pluginStore', namespace: 'cr194-stub' }));
    build.onLoad({ filter: /.*/, namespace: 'cr194-stub' }, args => args.path === 'pluginStore'
      ? { contents: `export const activePluginTaskCount=()=>0;export const ensurePluginListeners=async()=>{};export const getPluginsSnapshot=()=>({});export const refreshAllPlugins=async()=>{};export const subscribePlugins=()=>()=>{};`, loader: 'js' }
      : { contents: `export function ${args.path.slice(2)}(){ return null; }`, loader: 'js' });
  },
};
await esbuild.build({
  entryPoints: [path.join(outDir, 'harness.tsx')],
  bundle: true,
  outdir: outDir,
  format: 'esm',
  jsx: 'automatic',
  loader: { '.css': 'css', '.woff': 'file', '.woff2': 'file', '.ttf': 'file' },
  assetNames: '[name]',
  plugins: [settingsStubPlugin],
  define: { 'process.env.NODE_ENV': '"development"' },
});
fs.writeFileSync(path.join(outDir, 'index.html'), '<!doctype html><html data-theme="light"><head><meta charset="utf-8"><title>CR-194 software harness</title><link rel="stylesheet" href="harness.css"></head><body><div id="root"></div><script type="module" src="harness.js"></script></body></html>', 'utf8');
fs.mkdirSync(path.join(outDir, 'ui'), { recursive: true });
fs.copyFileSync(path.resolve('public/ui/icon-sprite.svg'), path.join(outDir, 'ui/icon-sprite.svg'));
fs.mkdirSync(path.join(outDir, 'brand'), { recursive: true });
fs.copyFileSync(path.resolve('docs/UI/brand-assets-v2/logo-sail.png'), path.join(outDir, 'brand/logo-sail.png'));

const server = http.createServer((req, res) => {
  const pathname = decodeURIComponent(new URL(req.url || '/', 'http://127.0.0.1').pathname);
  if (pathname === '/favicon.ico') { res.statusCode = 204; res.end(); return; }
  const file = path.join(outDir, pathname === '/' ? 'index.html' : pathname.replace(/^\//, ''));
  try {
    const data = fs.readFileSync(file);
    const ext = path.extname(file);
    res.setHeader('content-type', ext === '.js' ? 'text/javascript' : ext === '.css' ? 'text/css' : ext === '.svg' ? 'image/svg+xml' : ext === '.png' ? 'image/png' : 'text/html');
    res.end(data);
  } catch { res.statusCode = 404; res.end('not found'); }
});
await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));
const base = `http://127.0.0.1:${server.address().port}/`;

const browser = await chromium.launch({ executablePath: 'C:/Program Files (x86)/Microsoft/Edge/Application/msedge.exe', headless: true, ignoreDefaultArgs: ['--hide-scrollbars'] });
const page = await browser.newPage({ viewport: { width: 1440, height: 900 } });
const errors = [];
page.on('pageerror', e => errors.push(String(e)));
page.on('console', m => { if (m.type() === 'error') errors.push('console: ' + m.text()); });
const ipcLog = [];
await page.exposeFunction('__cr194Log', (item) => { ipcLog.push(item); return true; });
await page.addInitScript(() => {
  window.__TAURI_INTERNALS__ = {};
  window.__cr194State = {
    skills: [
      { id: 'skill:code-review-strict', name: 'code-review-strict', description: '按架构边界、并发安全与测试覆盖逐项检查当前改动。', enabled: true, sourceRef: 'D:/data/skills/code-review-strict/SKILL.md', builtin: false },
      { id: 'skill:sql-audit', name: 'sql-audit', description: '核查迁移锁表风险与索引选择性。', enabled: true, sourceRef: 'D:/data/skills/sql-audit/SKILL.md', builtin: false },
    ],
    mcps: [
      { id: 'mcp-1', name: 'workspace-files', transport: 'stdio', command: 'npx', args: ['-y', '@modelcontextprotocol/server-filesystem'], env: { LOG_LEVEL: 'warn' }, url: null, enabled: true, tools: [{ name: 'read_file', description: 'read' }], authStatus: 'unauthenticated', authRevision: 0, authMode: 'oauth', allowInsecureLocalTls: false },
    ],
    tools: [
      { id: 't1', name: 'fs.read', description: '只读查看项目文件内容', risk: 'low', enabled: true, builtin: true },
      { id: 't5', name: 'ssh.exec', description: '在目标主机执行受控命令', risk: 'high', enabled: false, builtin: true },
    ],
    builtinOn: '1',
    search: {
      engines: ['bing', 'ddg'], timeout: 20, maxResults: 10, cacheTtl: 5, market: 'zh-CN', safeSearch: 'off', webFetch: true,
      tavilyBase: 'https://api.tavily.com', hasTavilyKey: false,
      keenableBase: 'https://api.keenable.ai', hasKeenableKey: false,
      allEngines: ['bing', 'ddg', 'tavily', 'keenable'], platforms: [],
    },
  };
  window.__cr194IPC = async (cmd, args) => {
    window.__cr194Log({ cmd, args: JSON.parse(JSON.stringify(args ?? null)) });
    const S = window.__cr194State;
    if (cmd === 'get_setting') {
      if (args?.key === 'aiTools.enabled') return S.builtinOn;
      if (args?.key?.startsWith('skill.displayName.')) return '';
      return '';
    }
    if (cmd === 'get_avatar_image' || cmd === 'avatar_image_data') return null;
    if (cmd === 'get_avatar_style') return 'b';
    if (cmd === 'skill_list') return S.skills;
    if (cmd === 'skill_set_enabled') { const s = S.skills.find(x => x.name === args.name); if (s) s.enabled = args.enabled; return null; }
    if (cmd === 'skill_read') return '# 正文';
    if (cmd === 'skill_save' || cmd === 'skill_delete') return null;
    if (cmd === 'mcp_list') return S.mcps;
    if (cmd === 'mcp_set_enabled') return null;
    if (cmd === 'mcp_discover_tools') return [];
    if (cmd === 'mcp_save' || cmd === 'mcp_delete' || cmd === 'mcp_auth_logout' || cmd === 'mcp_import_source') return null;
    if (cmd === 'mcp_auth_start') return { status: 'pending', authorizationUrl: 'https://example.com/auth' };
    if (cmd === 'mcp_auth_status') return 'authenticated';
    if (cmd === 'mcp_scan_sources') return [];
    if (cmd === 'tool_list') return S.tools;
    if (cmd === 'tool_set_enabled') { const t = S.tools.find(x => x.name === args.name); if (t) t.enabled = args.enabled; return null; }
    if (cmd === 'set_setting') { if (args?.key === 'aiTools.enabled') S.builtinOn = args.value; return null; }
    if (cmd === 'search_config_get') return JSON.parse(JSON.stringify(S.search));
    if (cmd === 'search_config_set') {
      if (Array.isArray(args.engines)) S.search.engines = args.engines;
      if (args.tavilyBaseUrl != null) S.search.tavilyBase = args.tavilyBaseUrl;
      if (args.tavilyKey != null) S.search.hasTavilyKey = String(args.tavilyKey).trim() !== '';
      if (args.keenableBaseUrl != null) S.search.keenableBase = args.keenableBaseUrl;
      if (args.keenableKey != null) S.search.hasKeenableKey = String(args.keenableKey).trim() !== '';
      if (args.timeoutSec != null) S.search.timeout = args.timeoutSec;
      if (args.maxResults != null) S.search.maxResults = args.maxResults;
      if (args.cacheTtlMin != null) S.search.cacheTtl = args.cacheTtlMin;
      if (args.safeSearch != null) S.search.safeSearch = args.safeSearch;
      if (args.bingMarket != null) S.search.market = args.bingMarket;
      if (args.webFetchEnabled != null) S.search.webFetch = args.webFetchEnabled;
      return null;
    }
    if (cmd === 'search_engine_test') {
      const e = args.engine;
      if (e === 'bing') return { engine: 'bing', ok: true, count: 10, elapsedMs: 286, message: '' };
      if (e === 'ddg') return { engine: 'ddg', ok: false, failureClass: 'bot-wall', message: '触发反爬限流' };
      if (e === 'keenable') return { engine: 'keenable', ok: true, count: 8, elapsedMs: 230, message: '成功，返回 8 条' };
      if (e === 'tavily') {
        return S.search.hasTavilyKey
          ? { engine: 'tavily', ok: true, count: 5, elapsedMs: 180, message: '成功' }
          : { engine: 'tavily', ok: false, failureClass: 'auth', message: 'Tavily 未配置 API Key' };
      }
      return { engine: e, ok: false, failureClass: 'unknown', message: '未知' };
    }
    return null;
  };
});

const card = (id) => page.locator(`.eng-wrap`).filter({ has: page.locator(`.eng-emblem.${id}`) });
const cardText = async (id) => (await card(id).innerText()).replace(/\s+/g, ' ');
const pillClass = (id, text) => page.evaluate(({ id, text }) => {
  const wrap = Array.from(document.querySelectorAll('.eng-wrap')).find((w) => w.querySelector(`.eng-emblem.${id}`));
  const pill = wrap ? Array.from(wrap.querySelectorAll('.eng-title-row .cap-pill')).find((p) => p.textContent.trim() === text) : null;
  return pill ? pill.className : null;
}, { id, text });
const shot = async (name) => {
  await page.evaluate(() => { const host = document.querySelector('.cap-dock-foot'); if (host) host.scrollTop = 0; });
  await page.waitForTimeout(120);
  await page.screenshot({ path: path.join(shotDir, name) });
};
const lastConfigSet = () => [...ipcLog].reverse().find((x) => x.cmd === 'search_config_set');

try {
  await page.goto(base, { waitUntil: 'load', timeout: 60000 });
  await page.waitForSelector('.set-modal .cap-toolbar', { timeout: 20000 });
  await page.waitForTimeout(500);

  // ===== 1. 进入搜索子页：4 引擎卡 =====
  await page.locator('.cap-tab').nth(3).click();
  await page.waitForSelector('.eng-card');
  await page.waitForTimeout(200);
  check('搜索页签计数为 2/4（启用 2 / 全部 4）', (await page.locator('.cap-tab-count').nth(3).innerText()).trim() === '2/4');
  check('搜索页渲染 4 张引擎卡', await page.locator('.eng-wrap').count() === 4);
  const order = await page.locator('.eng-wrap .eng-emblem').evaluateAll((els) => els.map((e) => e.className.replace('eng-emblem ', '')));
  check('默认顺序：bing → ddg → tavily（停用）→ keenable（停用）', JSON.stringify(order) === JSON.stringify(['bing', 'ddg', 'tavily', 'keenable']));
  check('Keenable 默认停用：序号 —、状态已停用', (await card('keenable').locator('.eng-rank').innerText()).trim() === '—' && (await cardText('keenable')).includes('已停用'));
  check('Keenable 徽章为 K、徽标为 API Key / 公共档', (await card('keenable').locator('.eng-emblem').innerText()).trim() === 'K' && (await cardText('keenable')).includes('API Key / 公共档'));
  check('停用态 Keenable 无测试结果条', await card('keenable').locator('.eng-test-bar').count() === 0);

  // ===== 2. 启用 Keenable：公共档状态 =====
  await card('keenable').locator('.cap-switch').click();
  await page.waitForTimeout(150);
  check('启用 Keenable 后页签计数 3/4、状态为蓝色「已启用 · 公共档」',
    (await page.locator('.cap-tab-count').nth(3).innerText()).trim() === '3/4' &&
    (await cardText('keenable')).includes('已启用 · 公共档') &&
    (await pillClass('keenable', '已启用 · 公共档'))?.includes('blue'));
  check('Keenable 序号变为 #3', (await card('keenable').locator('.eng-rank').innerText()).trim() === '#3');
  await shot('01-search-keenable-public-1440.png');

  // ===== 3. Keenable 配置面板（未配置 → 公共档） =====
  await card('keenable').locator('button', { hasText: '配置' }).click();
  await page.waitForSelector('#keenable-base-input');
  check('Keenable 配置面板：API 地址默认值与 API Key 密码框',
    (await page.locator('#keenable-base-input').inputValue()) === 'https://api.keenable.ai' &&
    (await page.locator('#keenable-key-input').getAttribute('type')) === 'password' &&
    (await page.locator('#keenable-key-input').getAttribute('autocomplete')) === 'off');
  check('Keenable API Key 未配置提示「未配置（将使用公共档）」与公共档占位',
    (await card('keenable').locator('.field-hint').innerText()).trim() === '未配置（将使用公共档）' &&
    (await page.locator('#keenable-key-input').getAttribute('placeholder')).includes('可留空使用公共档'));
  check('Keenable 配置说明含公共档限流与受管密钥文件',
    (await card('keenable').locator('.eng-config-note').innerText()).includes('公共档') &&
    (await card('keenable').locator('.eng-config-note').innerText()).includes('本机受管密钥文件'));

  // Tavily 配置面板回归
  await card('tavily').locator('button', { hasText: '配置' }).click();
  await page.waitForSelector('#tavily-base-input');
  check('Tavily 配置面板保持：地址/占位正确、Keenable 面板收起',
    (await page.locator('#tavily-base-input').inputValue()) === 'https://api.tavily.com' &&
    (await page.locator('#tavily-key-input').getAttribute('placeholder')) === '填写 Tavily API Key' &&
    await page.locator('#keenable-base-input').count() === 0);
  await card('keenable').locator('button', { hasText: '配置' }).click();
  await page.waitForSelector('#keenable-base-input');

  // ===== 4. 单引擎测试与全部测试（Tavily 未配置跳过） =====
  await card('tavily').locator('.cap-switch').click();
  await page.waitForTimeout(120);
  check('再启用 Tavily：计数 4/4 且仍显示「未配置，将跳过」（warn）',
    (await page.locator('.cap-tab-count').nth(3).innerText()).trim() === '4/4' &&
    (await cardText('tavily')).includes('未配置，将跳过') &&
    (await pillClass('tavily', '未配置，将跳过'))?.includes('warn'));
  await page.locator('.cr164-head-actions .btn', { hasText: '测试全部引擎' }).click();
  await page.waitForFunction(() => document.querySelectorAll('.eng-test-bar.ok, .eng-test-bar.fail, .eng-test-bar.skip').length === 4, null, { timeout: 8000 });
  await page.waitForTimeout(150);
  const testCalls = ipcLog.filter((x) => x.cmd === 'search_engine_test').map((x) => x.args.engine);
  check('测试全部调用四个引擎的 search_engine_test（含 keenable）',
    ['bing', 'ddg', 'tavily', 'keenable'].every((e) => testCalls.includes(e)));
  check('就近内联结果：Bing 成功、DDG 失败、Tavily 已跳过、Keenable 成功',
    (await card('bing').locator('.eng-test-bar').innerText()).includes('成功') &&
    (await card('ddg').locator('.eng-test-bar').innerText()).includes('失败（bot-wall）') &&
    (await card('tavily').locator('.eng-test-bar').innerText()).includes('已跳过') &&
    (await card('keenable').locator('.eng-test-bar').innerText()).includes('成功') &&
    (await card('keenable').locator('.eng-test-bar').innerText()).includes('8 条'));
  check('每个结果条位于对应引擎卡下方（4 条）', await page.locator('.eng-wrap .eng-test-bar').count() === 4);
  await shot('02-search-tests-all-1440.png');

  // ===== 5. 输入节点/焦点/选区保持 + 草稿状态 + 保存载荷 =====
  const inputState = await page.evaluate(async () => {
    const el = document.getElementById('keenable-base-input');
    el.focus();
    const setter = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value').set;
    setter.call(el, 'https://api.keenable.ai/');
    el.dispatchEvent(new Event('input', { bubbles: true }));
    el.setSelectionRange(2, 6);
    await new Promise((r) => setTimeout(r, 60));
    const same = document.getElementById('keenable-base-input') === el;
    const focused = document.activeElement === el;
    const sel = [el.selectionStart, el.selectionEnd];
    const dockText = document.querySelector('.cap-dock-foot')?.innerText ?? '';
    return { same, focused, sel, dirty: dockText.includes('有未保存') };
  });
  check('Keenable 地址输入（受控）重渲染后保持同一节点、焦点与选区并进入未保存态',
    inputState.same && inputState.focused && inputState.sel[0] === 2 && inputState.sel[1] === 6 && inputState.dirty);
  await page.locator('#keenable-key-input').click();
  await page.locator('#keenable-key-input').type('keen_test_placeholder');
  await page.waitForTimeout(120);
  check('草稿填写 Keenable Key 后状态变为「已启用」且不再显示公共档',
    (await cardText('keenable')).includes('已启用') && !(await cardText('keenable')).includes('已启用 · 公共档'));
  const keyVal = await page.locator('#keenable-key-input').inputValue();
  check('草稿期间 Keenable Key 输入保持输入内容', keyVal === 'keen_test_placeholder');
  await page.locator('.cap-dock-foot .btn.primary', { hasText: '保存搜索配置' }).click();
  await page.waitForFunction(() => window.__cr194State.search.hasKeenableKey === true, null, { timeout: 5000 });
  await page.waitForTimeout(250);
  const set1 = lastConfigSet();
  check('保存载荷包含 keenableBaseUrl 与 keenableKey（真实字段名）',
    set1 && set1.args.keenableBaseUrl === 'https://api.keenable.ai/' && set1.args.keenableKey === 'keen_test_placeholder');
  check('保存后 Keenable 已配置态：状态「已启用」（ok）、提示「已配置」、占位「已配置（留空保持不变）」、输入框不回显',
    (await pillClass('keenable', '已启用'))?.includes('ok') &&
    (await card('keenable').locator('.field-hint').innerText()).trim() === '已配置' &&
    (await page.locator('#keenable-key-input').getAttribute('placeholder')) === '已配置（留空保持不变）' &&
    (await page.locator('#keenable-key-input').inputValue()) === '');
  await shot('03-search-keenable-key-saved-1440.png');

  // 留空保存不改密钥：只改超时并保存
  const timeoutInput = page.locator('.param-grid input[type="number"]').first();
  await timeoutInput.fill('25');
  await page.waitForTimeout(80);
  await page.locator('.cap-dock-foot .btn.primary', { hasText: '保存搜索配置' }).click();
  await page.waitForFunction(() => window.__cr194State.search.timeout === 25, null, { timeout: 5000 });
  await page.waitForTimeout(250);
  const set2 = lastConfigSet();
  const stillHasKey = await page.evaluate(() => window.__cr194State.search.hasKeenableKey === true);
  check('再次保存（未填 Keenable Key）：载荷 keenableKey 为 null、keenableBaseUrl 保留、密钥状态保持已配置',
    Boolean(set2) && set2.args.keenableKey === null && set2.args.keenableBaseUrl === 'https://api.keenable.ai/' &&
    stillHasKey && (await card('keenable').locator('.field-hint').innerText()).trim() === '已配置');

  // ===== 6. 深色主题 =====
  await page.evaluate(() => { document.documentElement.dataset.theme = 'dark'; });
  await page.waitForTimeout(150);
  const darkEmblem = await page.evaluate(() => {
    const el = document.querySelector('.eng-emblem.keenable');
    const cs = getComputedStyle(el);
    return { bg: cs.backgroundColor, color: cs.color };
  });
  check('深色主题下 Keenable 徽章使用深色令牌', darkEmblem.bg === 'rgb(20, 49, 40)' && darkEmblem.color === 'rgb(95, 211, 174)');
  check('深色主题下 Keenable 状态与配置面板可见', (await cardText('keenable')).includes('已启用') && await page.locator('#keenable-base-input').isVisible());
  await shot('04-search-keenable-dark-1440.png');
  await page.evaluate(() => { document.documentElement.dataset.theme = 'light'; });

  // ===== 7. UI-SCROLL-001 动态显隐与输入保持 =====
  await page.setViewportSize({ width: 1440, height: 760 });
  await page.waitForTimeout(200);
  const overflow = await page.evaluate(() => {
    const p = document.querySelector('.cap-scroll');
    return { sw: p.scrollWidth, cw: p.clientWidth, sh: p.scrollHeight, ch: p.clientHeight };
  });
  if (!(overflow.sh > overflow.ch)) {
    // 视口收紧仍不足以溢出时，尝试更矮视口使正文可滚动
    await page.setViewportSize({ width: 1440, height: 620 });
    await page.waitForTimeout(200);
  }
  const overflow2 = await page.evaluate(() => {
    const p = document.querySelector('.cap-scroll');
    return { sw: p.scrollWidth, cw: p.clientWidth, sh: p.scrollHeight, ch: p.clientHeight };
  });
  check('搜索页正文滚动区可溢出且无横向溢出（UI-SCROLL-001 验证前提）', overflow2.sh > overflow2.ch && overflow2.sw <= overflow2.cw + 1);
  await page.waitForTimeout(850);
  const scrollProbe = await page.evaluate(async () => {
    const wait = (ms) => new Promise((r) => setTimeout(r, ms));
    const outer = document.querySelector('.cap-scroll');
    const key = document.getElementById('keenable-key-input');
    key.focus();
    key.value = 'ab';
    key.dispatchEvent(new Event('input', { bubbles: true }));
    key.setSelectionRange(0, 1);
    const before = outer.classList.contains('scrollbar-active');
    outer.scrollTop = 40;
    outer.dispatchEvent(new Event('scroll'));
    await wait(80);
    const during = outer.classList.contains('scrollbar-active');
    const focusKept = document.activeElement === key;
    outer.scrollTop = 90;
    outer.dispatchEvent(new Event('scroll'));
    await wait(400);
    const continuous = outer.classList.contains('scrollbar-active');
    await wait(900);
    const after = outer.classList.contains('scrollbar-active');
    return { before, during, continuous, after, focusKept };
  });
  check('UI-SCROLL-001：正文初始隐藏 → 实际滚动显现 → 连续保持 → 停止 700ms 后隐藏',
    scrollProbe.before === false && scrollProbe.during === true && scrollProbe.continuous === true && scrollProbe.after === false);
  check('UI-SCROLL-001：滚动期间 Keenable Key 输入框焦点保持', scrollProbe.focusKept);
  await shot('05-search-keenable-scroll-1440.png');
  await page.setViewportSize({ width: 1440, height: 900 });
  await page.waitForTimeout(200);

  // ===== 8. 390px 窄屏 =====
  await page.setViewportSize({ width: 390, height: 844 });
  await page.waitForTimeout(300);
  check('390px 窄屏无横向溢出', await page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth + 1));
  check('390px 窄屏 4 张引擎卡且 Keenable 状态/配置面板可见',
    await page.locator('.eng-wrap').count() === 4 &&
    (await cardText('keenable')).includes('已启用') &&
    await page.locator('#keenable-base-input').isVisible() &&
    await page.locator('#keenable-key-input').isVisible());
  check('390px 窄屏 Keenable 配置栅格单列', await page.evaluate(() => {
    const grid = document.querySelector('.eng-wrap .eng-config-grid');
    return grid && getComputedStyle(grid).gridTemplateColumns.split(' ').length === 1;
  }));
  check('390px 窄屏 Keenable 卡片无内部横向溢出', await card('keenable').locator('.eng-card').evaluate((el) => el.scrollWidth <= el.clientWidth + 1));
  await card('keenable').scrollIntoViewIfNeeded();
  await page.waitForTimeout(950);
  await shot('06-search-keenable-narrow-390.png');
} finally {
  await browser.close();
  await new Promise((resolve) => server.close(resolve));
}

assert.deepEqual(errors, [], `页面异常：\n${errors.join('\n')}`);
const result = {
  cr: 'CR-194',
  feature: 'FEAT-027',
  story: 'STORY-248',
  checkedAt: new Date().toISOString(),
  checks: checks.length,
  failures: 0,
  pageErrors: errors.length,
  screenshots: fs.readdirSync(shotDir).filter((n) => n.endsWith('.png')).sort(),
  boundary: '真实 SettingsCenter + SettingsSearch + 真实 CSS 的隔离组件验证；mock IPC 为合成夹具（不联网、不读写真实密钥文件）；未验证真实 Tauri/WebView2、真实 Keenable 网络与用户验收。',
};
fs.writeFileSync(path.resolve('docs/Test/cr194-software-results.json'), JSON.stringify(result, null, 2) + '\n');
process.stdout.write(`CR-194 软件组件验证通过：${checks.length} 项，0 页面异常，截图 ${result.screenshots.length} 张。\n`);



