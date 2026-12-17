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
const outDir = path.resolve('docs/tmp/cr157-software-build');
const shotDir = path.resolve('docs/Test/screenshots/cr157-software');
fs.mkdirSync(outDir, { recursive: true });
fs.mkdirSync(shotDir, { recursive: true });
const checks = [];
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

try {
  await page.goto(base, { waitUntil: 'load', timeout: 60000 });
  await page.waitForSelector('.set-modal .plug-card', { timeout: 20000 });

  // 1. 设置导航：7 项且插件激活
  const navLabels = await page.locator('.set-nav-list .set-nav-btn').allInnerTexts();
  check('设置左栏为 7 项且含「插件」', navLabels.length === 7 && navLabels.some(t => t.trim() === '插件'));
  check('当前激活分类为插件', await page.locator('.set-nav-list .set-nav-btn.active').innerText().then(t => t.trim().startsWith('插件')));
  check('插件页从 Tauri 读取状态并渲染两张卡片', await page.locator('.plug-card').count() === 2);
  check('初始两插件均未安装', (await page.locator('.plug-tab').nth(0).innerText()).includes('0') && (await page.locator('.plug-tab').nth(1).innerText()).includes('2'));
  check('ONLYOFFICE 官方三色叠片 logo 渲染', await page.locator('.plug-logo.onlyoffice svg path').count() === 3);
  check('BGE 向量 logo 渲染', await page.locator('.plug-logo.bge svg').count() === 1);
  await page.screenshot({ path: path.join(shotDir, '01-default-all-light.png') });

  // 2. Tab 筛选
  await page.locator('.plug-tab', { hasText: '未安装' }).click();
  check('未安装 Tab 显示 2 个未安装插件', await page.locator('.plug-card').count() === 2);
  await page.locator('.plug-tab', { hasText: '已安装' }).click();
  check('已安装 Tab 初始空态', await page.locator('.plug-empty').isVisible() && await page.locator('#plug-grid').isHidden());
  await page.locator('.plug-empty .btn').click();
  check('空态按钮可跳转未安装 Tab', await page.locator('.plug-card').count() === 2);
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
  check('清除搜索恢复卡片', await page.locator('.plug-card').count() === 2);

  // 11. UI-SCROLL-001：打开 BGE 详情抽屉后验证滚动容器动态显隐
  await page.locator('.plug-card[data-open-detail="model"] .plug-card-foot .btn', { hasText: '详情' }).click();
  await page.waitForSelector('.plug-drawer-scroll');
  const scrollProbe = await page.evaluate(async () => {
    const el = document.querySelector('.plug-drawer-scroll') || document.querySelector('.plug-scroll');
    el.scrollTop = 0;
    await new Promise(r => setTimeout(r, 850));
    const rest = { active: el.classList.contains('scrollbar-active'), color: getComputedStyle(el).scrollbarColor, overflow: el.scrollHeight > el.clientHeight };
    el.scrollTop = 140;
    el.dispatchEvent(new Event('scroll', { bubbles: false }));
    await new Promise(r => setTimeout(r, 120));
    const active = el.classList.contains('scrollbar-active');
    el.dispatchEvent(new Event('scroll', { bubbles: false }));
    await new Promise(r => setTimeout(r, 450));
    const continuous = el.classList.contains('scrollbar-active');
    await new Promise(r => setTimeout(r, 500));
    const hiddenBeforeHover = el.classList.contains('scrollbar-active');
    el.dispatchEvent(new Event('mouseenter', { bubbles: false }));
    el.dispatchEvent(new Event('mouseover', { bubbles: false }));
    await new Promise(r => setTimeout(r, 200));
    const afterHover = el.classList.contains('scrollbar-active');
    return { rest, active, continuous, hiddenBeforeHover, afterHover };
  });
  check('UI-SCROLL-001：列表容器静止隐藏', scrollProbe.rest.active === false && /transparent|rgba\(0, 0, 0, 0\)/.test(scrollProbe.rest.color));
  check('UI-SCROLL-001：实际滚动显示', scrollProbe.active === true);
  check('UI-SCROLL-001：连续滚动保持显示', scrollProbe.continuous === true);
  check('UI-SCROLL-001：停止约 700ms 后隐藏且悬停不唤醒', scrollProbe.hiddenBeforeHover === false && scrollProbe.afterHover === false);
  await page.locator('.plug-drawer-head .btn').click();
  await page.waitForTimeout(100);

  // 12. 深色主题 & 窄屏（列表视图，确认关闭抽屉后与设计稿同态对照）
  await page.evaluate(() => { document.documentElement.dataset.theme = 'dark'; });
  await page.waitForTimeout(150);
  await page.screenshot({ path: path.join(shotDir, '07-dark-light.png') });
  check('深色主题下插件卡片可渲染', await page.locator('.plug-card').count() === 2);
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

  const report = { task: 'CR-157 软件组件与样式验证', time: new Date().toISOString(), browser: browser.version(), viewport: '1440x900; 390x844', scope: '真实 SettingsCenter + SettingsPlugins + pluginStore + CSS；esbuild 打包、Tauri IPC 与无关设置子页由隔离 harness 替代；未验证真实 Tauri 桌面窗口、真实下载链路与用户验收', checksPassed: checks.length, checks, pageErrors: errors };
  fs.writeFileSync('docs/Test/cr157-software-results.json', JSON.stringify(report, null, 2) + '\n', 'utf8');
  console.log(`CR-157 软件组件检查 ${checks.length}/${checks.length} 通过；pageErrors=${errors.length}`);
  if (errors.length) console.log(errors);
} catch (error) {
  console.error('CR157_SOFTWARE_TEST_FAILED', error);
  try { await page.screenshot({ path: path.join(shotDir, 'failure.png') }); } catch {}
  process.exitCode = 1;
} finally {
  await browser.close();
  await new Promise(resolve => server.close(resolve));
}
