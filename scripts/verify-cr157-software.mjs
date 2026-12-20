// CR-157 正式软件组件与样式验证（FEAT-013 / STORY-023 CR-157 增量）
// 用 esbuild 打包真实 SettingsCenter/SettingsPlugins/pluginStore/CSS，mock 仅替代 Tauri IPC 与无关设置子页。
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import http from 'node:http';
import { createRequire } from 'node:module';
import { chromium } from 'file:///C:/Users/gaohu/AppData/Local/npm-cache/_npx/e41f203b7505f1fb/node_modules/playwright/index.mjs';
const require = createRequire(import.meta.url);
const esbuild = require('esbuild');

const root = process.cwd();
// 每次独立保存，重复指定同一路径时拒绝覆盖历史证据。
const runDir = path.resolve(process.env.CR157_RUN_DIR || `docs/Test/evidence-f013/cr157-${new Date().toISOString().replace(/[:.]/g, '-')}-${process.pid}`);
if (fs.existsSync(runDir)) throw new Error('证据目录已存在，禁止覆盖: ' + runDir);
const outDir = path.join(runDir, 'build');
const shotDir = path.join(runDir, 'screenshots');
const resultFile = path.join(runDir, 'results.json');
fs.mkdirSync(outDir, { recursive: true });
fs.mkdirSync(shotDir, { recursive: true });
const checks = [];
const scrollEvidence = [];
let failure = null;
const check = (name, ok) => { if (!ok) throw new Error('FAIL: ' + name); checks.push(name); };

const harness = `
import React, { useEffect, useState } from 'react';
import { createRoot } from 'react-dom/client';
import { SettingsCenter } from '@/modules/settings/index.tsx';
import '@/theme/tokens.css';
import '@/theme/base.css';
import '@/theme/cr051.css';
import '@/theme/cr051-v6.css';
import '@/modules/settings/settings.css';
import '@/modules/settings/cr085-abilities.css';
import '@/modules/settings/cr118-routing.css';
import '@/components/pane-resize.css';
import { installScrollbarReveal } from '@/components/scrollbar.ts';
installScrollbarReveal();
function Harness() {
  const [open, setOpen] = useState(true);
  const [tab, setTab] = useState('plugins');
  const [plugin, setPlugin] = useState(null);
  useEffect(() => {
    const onOpen = (e) => { const d = e.detail || {}; setTab(d.tab || 'plugins'); setPlugin(d.plugin || null); setOpen(true); };
    window.addEventListener('app:open-settings', onOpen);
    return () => window.removeEventListener('app:open-settings', onOpen);
  }, []);
  window.__cr157Close = () => setOpen(false);
  window.__cr157Open = (p) => { setTab('plugins'); setPlugin(p || null); setOpen(true); };
  return <div>{open ? <SettingsCenter initialTab={tab} initialPlugin={plugin} onOpenTab={setTab} onClose={() => setOpen(false)} /> : <div id="closed-hint">设置已关闭</div>}</div>;
}
createRoot(document.getElementById('root')).render(<Harness />);
`;
fs.writeFileSync(path.join(outDir, 'harness.tsx'), harness, 'utf8');

const tauriStubs = {
  '@tauri-apps/api/core': `export async function invoke(cmd,args){ return window.__cr157IPC(cmd,args); }`,
  '@tauri-apps/api/event': `export async function listen(name,cb){ return window.__cr157Listen(name,cb); }`,
  '@tauri-apps/api/app': `export async function getVersion(){ return '0.0.12'; }`,
};
const settingsStubPlugin = {
  name: 'cr157-stub',
  setup(build) {
    build.onResolve({ filter: /^@tauri-apps\/api\/(core|event|app)$/ }, args => ({ path: args.path, namespace: 'cr157-tauri' }));
    build.onLoad({ filter: /.*/, namespace: 'cr157-tauri' }, args => ({ contents: tauriStubs[args.path], loader: 'js', resolveDir: root }));
    build.onResolve({ filter: /^\.\/Settings(General|Models|ModelRouting|ModelProbe|Sdk|Skill|Mcp|Tool|Search)$/ }, args => ({ path: args.path, namespace: 'cr157-stub' }));
    build.onLoad({ filter: /.*/, namespace: 'cr157-stub' }, args => ({ contents: `export function ${args.path.slice(2)}(){ return null; }`, loader: 'js' }));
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
fs.writeFileSync(path.join(outDir, 'index.html'), '<!doctype html><html data-theme="light"><head><meta charset="utf-8"><title>CR-157 harness</title><link rel="stylesheet" href="harness.css"></head><body><div id="root"></div><script type="module" src="harness.js"></script></body></html>', 'utf8');
fs.copyFileSync(path.resolve('public/ui/icon-sprite.svg'), path.join(outDir, 'icon-sprite.svg'));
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
    res.setHeader('content-type', ext === '.js' ? 'text/javascript' : ext === '.css' ? 'text/css' : ext === '.svg' ? 'image/svg+xml' : 'text/html');
    res.end(data);
  } catch { console.log('HTTP_404', req.url); res.statusCode = 404; res.end('not found'); }
});
await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));
const base = `http://127.0.0.1:${server.address().port}/`;

const browser = await chromium.launch({ executablePath: 'C:/Program Files (x86)/Microsoft/Edge/Application/msedge.exe', headless: true, ignoreDefaultArgs: ['--hide-scrollbars'] });
const page = await browser.newPage({ viewport: { width: 1440, height: 900 } });
const errors = [];
page.on('pageerror', e => errors.push(String(e)));
page.on('console', m => { if (m.type() === 'error') errors.push('console: ' + m.text()); });
const ipcLog = [];
await page.exposeFunction('__cr157Log', (item) => { ipcLog.push(item); return true; });
await page.addInitScript(() => {
  window.__TAURI_INTERNALS__ = {};
  window.__cr157State = {
    onlyoffice: { installed: false, running: false, managed: true, dir: 'D:/data/office/onlyoffice/runtime/app', version: '10.0.0.169', phase: 'missing', error: '' },
    model: { installed: false, dir: 'D:/data/semantic-model', managed: true, error: '' },
  };
  window.__cr157Pending = { onlyoffice: null, model: null };
  window.__cr157listeners = {};
  window.__cr157Listen = (name, cb) => {
    (window.__cr157listeners[name] ||= []).push(cb);
    return () => { window.__cr157listeners[name] = (window.__cr157listeners[name] || []).filter(fn => fn !== cb); };
  };
  window.__cr157Emit = (name, payload) => { for (const cb of (window.__cr157listeners[name] || [])) cb({ payload }); };
  window.__cr157IPC = async (cmd, args) => {
    (window.__cr157IpcLog ||= []).push({ cmd, args });
    window.__cr157Log({ cmd, args });
    const S = window.__cr157State;
    if (cmd === 'get_setting') return '';
    if (cmd === 'get_avatar_image' || cmd === 'avatar_image_data') return null;
    if (cmd === 'get_avatar_style') return 'b';
    if (cmd === 'kb_onlyoffice_state') return JSON.parse(JSON.stringify(S.onlyoffice));
    if (cmd === 'kb_semantic_model_state') return JSON.parse(JSON.stringify(S.model));
    if (cmd === 'lsp_plugins_state') return [
      { id: 'lsp-java', installed: false, running: false, managed: true, dir: '', version: '1.44.0', phase: 'missing', configurable: true, requiresConfig: true, configured: false, configValid: false, configSummary: '' },
      { id: 'lsp-dotnet', installed: false, running: false, managed: true, dir: '', version: '5.0.0', phase: 'missing', configurable: true, requiresConfig: false, configured: false, configValid: true, configSummary: '' },
      { id: 'lsp-web-ts', installed: false, running: false, managed: true, dir: '', version: '4.3.3', phase: 'missing', configurable: false, requiresConfig: false, configured: true, configValid: true, configSummary: '' },
      { id: 'lsp-python', installed: false, running: false, managed: true, dir: '', version: '1.1.396', phase: 'missing', configurable: true, requiresConfig: false, configured: false, configValid: true, configSummary: '' },
      { id: 'lsp-web-markup', installed: false, running: false, managed: true, dir: '', version: '4.10.0', phase: 'missing', configurable: false, requiresConfig: false, configured: true, configValid: true, configSummary: '' },
      { id: 'lsp-clangd', installed: false, running: false, managed: true, dir: '', version: '19.1.2', phase: 'missing', configurable: true, requiresConfig: false, configured: false, configValid: true, configSummary: '' },
    ];
    if (cmd === 'kb_onlyoffice_prepare') {
      S.onlyoffice = { installed: false, running: false, managed: true, dir: S.onlyoffice.dir, phase: 'downloading', error: '', progress: { phase: 'download', file: 'onlyoffice-documentserver.exe', done: 402.1 * 1048576, total: 873.8 * 1048576, speed: 19500000, url: 'https://github-proxy.lixxing.top/https://github.com/ONLYOFFICE/...' } };
      window.__cr157Emit('kb-onlyoffice-progress', { phase: 'download', file: 'onlyoffice-documentserver.exe', done: 402.1 * 1048576, total: 873.8 * 1048576, speed: 19500000, url: 'https://github-proxy.lixxing.top/https://github.com/ONLYOFFICE/...' });
      await new Promise(resolve => { window.__cr157Pending.onlyoffice = resolve; });
      S.onlyoffice = { installed: true, running: true, managed: true, dir: S.onlyoffice.dir, version: '10.0.0.169', phase: 'ready', error: '' };
      window.__cr157Emit('kb-onlyoffice-progress', { phase: 'done', done: 1, total: 1 });
      return JSON.parse(JSON.stringify(S.onlyoffice));
    }
    if (cmd === 'kb_semantic_install') {
      S.model = { installed: false, dir: S.model.dir, managed: true, phase: 'downloading', progress: { phase: 'downloading', file: 'model_quantized.onnx', done: 12 * 1048576, total: 34 * 1048576 } };
      window.__cr157Emit('kb-semantic-progress', { phase: 'downloading', file: 'model_quantized.onnx', done: 12 * 1048576, total: 34 * 1048576 });
      await new Promise(resolve => { window.__cr157Pending.model = resolve; });
      S.model = { installed: true, dir: S.model.dir, managed: true };
      window.__cr157Emit('kb-semantic-progress', { phase: 'done', done: 1, total: 1 });
      return JSON.parse(JSON.stringify(S.model));
    }
    if (cmd === 'kb_onlyoffice_control') {
      if (args.action === 'stop') { S.onlyoffice = { ...S.onlyoffice, running: false, phase: 'stopped' }; return JSON.parse(JSON.stringify(S.onlyoffice)); }
      if (args.action === 'start') { S.onlyoffice = { ...S.onlyoffice, running: true, phase: 'ready' }; return JSON.parse(JSON.stringify(S.onlyoffice)); }
      if (args.action === 'remove') { S.onlyoffice = { ...S.onlyoffice, installed: false, running: false, phase: 'missing' }; return JSON.parse(JSON.stringify(S.onlyoffice)); }
      if (args.action === 'reveal') return JSON.parse(JSON.stringify(S.onlyoffice));
    }
    if (cmd === 'kb_plugin_remove') { S.model = { installed: false, dir: S.model.dir, managed: true }; return {}; }
    if (cmd === 'kb_plugin_reveal') return {};
    return null;
  };
});

// 只观察真实浏览器 scroll，不设置 scrollTop、不派发合成 scroll/hover 事件。
async function verifyWheelScroll(selector, theme, label) {
  const target = page.locator(selector);
  const evidence = { selector, theme, label, states: [], wheels: [], screenshots: [] };
  scrollEvidence.push(evidence);
  const snapshot = () => target.evaluate(el => {
    const r = el.getBoundingClientRect();
    const child = el.firstElementChild?.getBoundingClientRect();
    return { at: performance.now(), top: el.scrollTop, left: el.scrollLeft, height: el.clientHeight, scrollHeight: el.scrollHeight,
      width: r.width, clientWidth: el.clientWidth, childWidth: child?.width,
      active: el.classList.contains('scrollbar-active'), color: getComputedStyle(el).scrollbarColor,
      others: [...document.querySelectorAll('.plug-scroll, .plug-drawer-scroll, .set-scroll, .set-nav-list')].filter(n => n !== el)
        .map(n => ({ className: n.className.replace(/\s*scrollbar-active/g, ''), top: n.scrollTop, left: n.scrollLeft, active: n.classList.contains('scrollbar-active') })) };
  });
  const save = async state => {
    const file = `${label}-${theme}-${state}.png`;
    await page.screenshot({ path: path.join(shotDir, file) });
    evidence.screenshots.push(file);
  };
  const box = await target.boundingBox();
  assert(box, selector + ' 必须可见');
  await page.mouse.move(box.x + box.width * 0.55, box.y + Math.min(90, box.height / 2));
  // 通过真实滚轮回到顶部，复位产生的真实事件也等待自然停止。
  await page.mouse.wheel(0, -100000);
  await page.waitForTimeout(850);
  const idle = await snapshot();
  evidence.states.push({ state: 'idle', ...idle });
  check(`${label}/${theme}：存在真实纵向溢出且静止透明隐藏`, idle.scrollHeight > idle.height + 10 && !idle.active && /transparent|rgba\(0, 0, 0, 0\)/.test(idle.color));
  await save('idle');
  await target.evaluate(el => {
    el.__cr157ScrollEvents = [];
    el.addEventListener('scroll', e => el.__cr157ScrollEvents.push({ at: performance.now(), top: el.scrollTop, trusted: e.isTrusted }), { passive: true });
  });
  // 真正悬停与原生 focus() 不能唤醒；聚焦现存控件，不给容器添加 tabindex。
  await target.hover({ position: { x: box.width * 0.55, y: 70 } });
  const focusControl = page.locator(selector === '.plug-scroll' ? '.plug-search' : '.plug-drawer-head .btn');
  await focusControl.focus();
  await page.waitForTimeout(200);
  const focused = await snapshot();
  evidence.states.push({ state: 'hover-focus', ...focused });
  check(`${label}/${theme}：静止 hover/focus 不唤醒且位置不变`, !focused.active && focused.top === idle.top);
  const start = await page.evaluate(() => performance.now());
  for (let i = 0; i < 4; i++) {
    const before = await snapshot();
    const delta = i % 2 === 0 ? 80 : -50;
    await page.mouse.wheel(0, delta);
    await page.waitForFunction(({ selector, top }) => document.querySelector(selector).scrollTop !== top, { selector, top: before.top }, { timeout: 2500 });
    await page.waitForTimeout(45);
    const after = await snapshot();
    evidence.wheels.push({ delta, before, after });
    check(`${label}/${theme}：wheel ${i + 1} 实际位移且仅目标显示`, Math.sign(after.top - before.top) === Math.sign(delta) && after.active && after.others.every(n => !n.active));
    if (i === 0) { evidence.states.push({ state: 'active', ...after }); await save('active'); }
    if (i < 3) await page.waitForTimeout(250);
  }
  const continuous = await snapshot();
  evidence.states.push({ state: 'continuous', ...continuous });
  check(`${label}/${theme}：连续真实滚动跨越700ms仍保持显示`, continuous.at - start > 700 && continuous.active);
  await save('continuous');
  await page.waitForTimeout(800);
  const stopped = await snapshot();
  evidence.states.push({ state: 'stopped', ...stopped });
  check(`${label}/${theme}：最后滚动700ms后隐藏且保留位置`, !stopped.active && stopped.top === continuous.top && /transparent|rgba\(0, 0, 0, 0\)/.test(stopped.color));
  check(`${label}/${theme}：显隐不改内容宽度且父区/背景列表不滚动`, evidence.wheels.every(({ after }) => after.width === idle.width && after.clientWidth === idle.clientWidth && after.childWidth === idle.childWidth && after.others.every((n, i) => n.top === idle.others[i].top && n.left === idle.others[i].left)));
  evidence.events = await target.evaluate(el => el.__cr157ScrollEvents);
  check(`${label}/${theme}：滚动证据全为浏览器可信事件`, evidence.events.length >= 4 && evidence.events.every(e => e.trusted));
  await save('stopped');
}

try {
  await page.goto(base, { waitUntil: 'load', timeout: 60000 });
  await page.waitForSelector('.set-modal .plug-card', { timeout: 20000 });

  // 1. 设置导航：7 项且插件激活
  const navLabels = await page.locator('.set-nav-list .set-nav-btn').allInnerTexts();
  check('设置左栏为 7 项且含「插件」', navLabels.length === 7 && navLabels.some(t => t.trim() === '插件'));
  check('当前激活分类为插件', await page.locator('.set-nav-list .set-nav-btn.active').innerText().then(t => t.trim().startsWith('插件')));
  check('插件页从 Tauri 读取状态并渲染 8 张卡片（2 知识库 + 6 代码分析）', await page.locator('.plug-card').count() === 8);
  await page.waitForFunction(() => [...document.querySelectorAll('.plug-card[data-open-detail^="lsp-"] .plug-badge')].every(el => el.dataset.state === 'missing'));
  check('6 个语言插件通过现行 lsp_plugins_state 契约读取为未安装（非初始checking）', ipcLog.some(v => v.cmd === 'lsp_plugins_state') && await page.locator('.plug-card[data-open-detail^="lsp-"] .plug-badge[data-state="missing"]').count() === 6);
  check('初始 8 插件均未安装', (await page.locator('.plug-tab').nth(0).innerText()).includes('0') && (await page.locator('.plug-tab').nth(1).innerText()).includes('8'));
  check('ONLYOFFICE 官方三色叠片 logo 渲染', await page.locator('.plug-logo.onlyoffice svg path').count() === 3);
  check('BGE 向量 logo 渲染', await page.locator('.plug-logo.bge svg').count() === 1);
  await page.screenshot({ path: path.join(shotDir, '01-default-all-light.png') });

  // 2. Tab 筛选
  await page.locator('.plug-tab', { hasText: '未安装' }).click();
  check('未安装 Tab 显示 8 个未安装插件', await page.locator('.plug-card').count() === 8);
  await page.locator('.plug-tab', { hasText: '已安装' }).click();
  check('已安装 Tab 初始空态', await page.locator('.plug-empty').isVisible() && await page.locator('#plug-grid').isHidden());
  await page.locator('.plug-empty .btn').click();
  check('空态按钮可跳转未安装 Tab', await page.locator('.plug-card').count() === 8);
  await page.locator('.plug-tab', { hasText: '全部' }).click();
  // 3. 立即安装 ONLYOFFICE → 调 kb_onlyoffice_prepare → 下载中 → ready
  await page.locator('.plug-card[data-open-detail="onlyoffice"] .plug-card-foot .btn.primary').click();
  await page.waitForSelector('.plug-card[data-open-detail="onlyoffice"] .plug-card-progress', { timeout: 8000 });

  check('点击立即安装调用 kb_onlyoffice_prepare', ipcLog.some(v => v.cmd === 'kb_onlyoffice_prepare'));
  check('下载中卡片显示百分比与当前加速线路域名', /^\d+%$/.test((await page.locator('.plug-card[data-open-detail="onlyoffice"] .plug-progress-top b').innerText()).trim()) && (await page.locator('.plug-card[data-open-detail="onlyoffice"] .plug-progress-sub').innerText()).includes('github-proxy.lixxing.top'));
  check('左栏插件入口显示下载任务角标 1', await page.locator('.set-nav-list .set-nav-badge').count() === 1);
  await page.screenshot({ path: path.join(shotDir, '02-downloading-light.png') });

  // 4. 下载期间关闭设置再重开：后台任务保持、恢复进度
  await page.evaluate(() => window.__cr157Close());
  await page.waitForSelector('#closed-hint', { timeout: 4000 });
  const duringClosed = await page.evaluate(() => ({ phase: window.__cr157State.onlyoffice.phase }));
  check('关闭设置时下载任务未被中断（IPC 仍 pending）', duringClosed.phase === 'downloading');
  await page.evaluate(() => window.__cr157Open());
  await page.waitForSelector('.plug-card[data-open-detail="onlyoffice"] .plug-card-progress', { timeout: 8000 });
  check('重新打开设置后仍显示下载中进度', (await page.locator('.plug-card[data-open-detail="onlyoffice"] .plug-progress-top').innerText()).includes('正在下载'));
  await page.evaluate(() => { const r = window.__cr157Pending.onlyoffice; if (r) r(); });
  await page.waitForFunction(() => !document.querySelector('.plug-card[data-open-detail="onlyoffice"] .plug-card-progress') && document.querySelector('.plug-card[data-open-detail="onlyoffice"] .plug-badge')?.getAttribute('data-state') === 'ready', null, { timeout: 6000 });
  check('下载完成后 ONLYOFFICE 变为运行中', await page.locator('.plug-card[data-open-detail="onlyoffice"] .plug-badge').getAttribute('data-state') === 'ready');
  check('完成后左栏下载角标消失', await page.locator('.set-nav-list .set-nav-badge').count() === 0);
  await page.screenshot({ path: path.join(shotDir, '03-onlyoffice-ready-light.png') });

  // 5. 详情抽屉
  await page.locator('.plug-card[data-open-detail="onlyoffice"] .plug-card-foot .btn', { hasText: '详情' }).click();
  await page.waitForSelector('.plug-drawer');
  check('详情抽屉在设置弹窗内打开（非第二个 dialog）', await page.locator('dialog.set-modal[open]').count() === 1 && await page.locator('.plug-drawer').isVisible());
  const drawerTxt = await page.locator('.plug-drawer').innerText();
  check('详情含下载源加速策略、能力与许可信息', drawerTxt.includes('下载源与加速策略') && drawerTxt.includes('同软件更新加速') && drawerTxt.includes('AGPL-3.0') && drawerTxt.includes('能力与影响范围'));
  await page.screenshot({ path: path.join(shotDir, '04-detail-onlyoffice.png') });

  // 6. 停止 / 启动
  await page.locator('.plug-drawer .plug-detail-actions .btn', { hasText: '停止文档服务' }).click();
  await page.waitForFunction(() => document.querySelector('.plug-drawer .plug-badge')?.getAttribute('data-state') === 'stopped', null, { timeout: 4000 });
  check('停止文档服务后状态变为已停止', ipcLog.some(v => v.cmd === 'kb_onlyoffice_control' && v.args?.action === 'stop'));
  await page.locator('.plug-drawer .plug-detail-actions .btn', { hasText: '启动文档服务' }).click();
  await page.waitForFunction(() => document.querySelector('.plug-drawer .plug-badge')?.getAttribute('data-state') === 'ready', null, { timeout: 4000 });
  check('启动文档服务后恢复运行中', ipcLog.some(v => v.cmd === 'kb_onlyoffice_control' && v.args?.action === 'start'));

  // 7. 卸载内联确认
  await page.locator('.plug-drawer .plug-detail-actions .btn.danger').click();
  check('点击卸载展示内联确认', await page.locator('.plug-confirm').isVisible());
  await page.locator('.plug-confirm .btn', { hasText: '取消' }).click();
  check('取消卸载后仍为已安装', await page.locator('.plug-drawer .plug-badge').getAttribute('data-state') === 'ready');
  await page.locator('.plug-drawer .plug-detail-actions .btn.danger').click();
  await page.locator('.plug-confirm .btn', { hasText: '确认卸载' }).click();
  await page.waitForFunction(() => document.querySelector('.plug-drawer .plug-badge')?.getAttribute('data-state') === 'missing', null, { timeout: 4000 });
  check('确认卸载调用 kb_onlyoffice_control remove 并回到未安装', ipcLog.some(v => v.cmd === 'kb_onlyoffice_control' && v.args?.action === 'remove'));

  // 8. 安装 BGE，验证模型下载事件
  await page.locator('.plug-drawer-head .btn').click();
  await page.locator('.plug-card[data-open-detail="model"] .plug-card-foot .btn.primary').click();
  await page.waitForSelector('.plug-card[data-open-detail="model"] .plug-card-progress', { timeout: 8000 });
  check('BGE 安装调用 kb_semantic_install 并显示下载进度', ipcLog.some(v => v.cmd === 'kb_semantic_install') && (await page.locator('.plug-card[data-open-detail="model"] .plug-progress-sub').innerText()).includes('12.0 / 34.0 MB'));
  await page.screenshot({ path: path.join(shotDir, '05-bge-downloading-light.png') });

  // 9. 下载完成后 BGE 就绪
  await page.evaluate(() => { const r = window.__cr157Pending.model; if (r) r(); });
  await page.waitForFunction(() => document.querySelector('.plug-card[data-open-detail="model"] .plug-badge')?.getAttribute('data-state') === 'ready', null, { timeout: 6000 });
  check('BGE 下载完成变为已就绪', await page.locator('.plug-card[data-open-detail="model"] .plug-badge').getAttribute('data-state') === 'ready');

  // 10. 搜索与空态
  await page.locator('.plug-search').fill('不存在的插件名');
  check('搜索无匹配显示空态', await page.locator('.plug-empty').isVisible());
  await page.locator('.plug-empty .btn', { hasText: '清除搜索' }).click();
  check('清除搜索恢复卡片', await page.locator('.plug-card').count() === 8);

  // 11. UI-SCROLL-001：列表/动态抽屉 × 浅深；四次真实 wheel 均须产生位移。
  for (const theme of ['light', 'dark']) {
    await page.evaluate(theme => { document.documentElement.dataset.theme = theme; }, theme);
    await verifyWheelScroll('.plug-scroll', theme, 'list');
    await page.locator('.plug-card[data-open-detail="model"] .plug-card-foot .btn', { hasText: '详情' }).click();
    await page.waitForSelector('.plug-drawer-scroll');
    await verifyWheelScroll('.plug-drawer-scroll', theme, 'drawer');
    await page.locator('.plug-drawer-head .btn').click();
  }
  await page.waitForTimeout(100);

  // 12. 深色主题 & 窄屏（列表视图，确认关闭抽屉后与设计稿同态对照）
  await page.evaluate(() => { document.documentElement.dataset.theme = 'dark'; });
  await page.waitForTimeout(150);
  await page.screenshot({ path: path.join(shotDir, '07-dark-light.png') });
  check('深色主题下插件卡片可渲染', await page.locator('.plug-card').count() === 8);
  await page.evaluate(() => { document.documentElement.dataset.theme = 'light'; });
  await page.setViewportSize({ width: 390, height: 844 });
  await page.waitForTimeout(200);
  const narrow = await page.evaluate(() => ({
    overflow: document.documentElement.scrollWidth > window.innerWidth + 1,
    cols: getComputedStyle(document.querySelector('.plug-grid')).gridTemplateColumns.split(' ').length,
  }));
  check('390px 窄屏无页面横向溢出且卡片单列', !narrow.overflow && narrow.cols === 1);
  await page.screenshot({ path: path.join(shotDir, '08-narrow-390.png') });
  await page.setViewportSize({ width: 1440, height: 900 });

  // 13. 知识库缺失态事件：直接派发 app:open-settings 能由 Harness 打开插件设置
  await page.evaluate(() => window.__cr157Close());
  await page.waitForSelector('#closed-hint');
  await page.evaluate(() => window.dispatchEvent(new CustomEvent('app:open-settings', { detail: { tab: 'plugins', plugin: 'onlyoffice' } })));
  await page.waitForSelector('.set-modal .plug-drawer', { timeout: 5000 });
  check('app:open-settings {tab:plugins, plugin:onlyoffice} 可直接打开插件详情', await page.locator('.plug-drawer').isVisible());

  check('无页面或控制台错误', errors.length === 0);
  console.log(`CR-157 软件组件检查 ${checks.length}/${checks.length} 通过；pageErrors=${errors.length}`);
  if (errors.length) console.log(errors);
} catch (error) {
  failure = String(error?.stack || error);
  console.error('CR157_SOFTWARE_TEST_FAILED', error);
  try { await page.screenshot({ path: path.join(shotDir, 'failure.png') }); } catch {}
  process.exitCode = 1;
} finally {
  const report = { task: 'FEAT-013 / CR-157 软件组件与真实滚动验证', time: new Date().toISOString(), browser: browser.version(), runDir, viewport: '1440x900; 390x844', scope: '真实 SettingsCenter + SettingsPlugins + pluginStore + CSS；esbuild 打包、Tauri IPC 与无关设置子页由隔离 harness 替代；未验证真实 Tauri 桌面窗口、真实下载链路与用户验收', status: failure || errors.length ? 'failed' : 'passed', checksPassed: checks.length, checks, pageErrors: errors, failure, scrollEvidence, ipcLog };
  fs.writeFileSync(resultFile, JSON.stringify(report, null, 2) + '\n', 'utf8');
  console.log('CR157_RESULT', resultFile);
  await browser.close();
  await new Promise(resolve => server.close(resolve));
}
