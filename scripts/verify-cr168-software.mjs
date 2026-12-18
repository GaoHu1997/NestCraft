// CR-168 临时巡检：渲染真实 SettingsCenter 的 7 个一级页，量弹窗尺寸与页头。
import fs from 'node:fs';
import path from 'node:path';
import http from 'node:http';
import { createRequire } from 'node:module';
import { chromium } from 'file:///C:/Users/gaohu/AppData/Local/npm-cache/_npx/e41f203b7505f1fb/node_modules/playwright/index.mjs';
const require = createRequire(import.meta.url);
const esbuild = require('esbuild');
const root = process.cwd();
const outDir = path.resolve('docs/tmp/cr168-software-build');
fs.mkdirSync(outDir, { recursive: true });
const tabs = ['general', 'models', 'routes', 'probe', 'sdk', 'abilities', 'plugins'];
const harness = `
import React from 'react';
import { createRoot } from 'react-dom/client';
import { SettingsCenter } from '@/modules/settings/index.tsx';
import { AppProvider } from '@/store/app.tsx';
import '@/theme/tokens.css';
import '@/theme/base.css';
import '@/theme/cr051.css';
import '@/theme/cr051-v6.css';
import '@/modules/settings/settings.css';
import '@/modules/settings/general.css';
import '@/modules/settings/cr085-abilities.css';
import '@/modules/settings/cr085-models.css';
import '@/modules/settings/cr085-sdk.css';
import '@/modules/settings/cr118-routing.css';
import '@/modules/settings/cr164-abilities.css';
import '@/modules/settings/plugins-cr157.css';
import '@/modules/settings/settings-search.css';
import '@/modules/settings/cr120-probe.css';
import '@/components/pane-resize.css';
import { installScrollbarReveal } from '@/components/scrollbar.ts';
installScrollbarReveal();
const tab = new URLSearchParams(location.search).get('tab') || 'general';
function Harness() {
  return <AppProvider><SettingsCenter initialTab={tab} onOpenTab={() => {}} onClose={() => { window.__closed = true; }} /></AppProvider>;
}
createRoot(document.getElementById('root')!).render(<Harness />);
`;
fs.writeFileSync(path.join(outDir, 'harness.tsx'), harness, 'utf8');
const tauriStubs = {
  '@tauri-apps/api/core': `export async function invoke(cmd,args){ return window.__ipc(cmd,args); }`,
  '@tauri-apps/api/event': `export async function listen(){ return () => {}; }`,
  '@tauri-apps/api/app': `export async function getVersion(){ return '0.0.13'; }`,
};
const plugin = {
  name: 'cr168-stub',
  setup(build) {
    build.onResolve({ filter: /^@tauri-apps\/api\/(core|event|app)$/ }, args => ({ path: args.path, namespace: 'cr168-tauri' }));
    build.onLoad({ filter: /.*/, namespace: 'cr168-tauri' }, args => ({ contents: tauriStubs[args.path], loader: 'js', resolveDir: root }));
  },
};
await esbuild.build({
  entryPoints: [path.join(outDir, 'harness.tsx')], bundle: true, outdir: outDir, format: 'esm', jsx: 'automatic',
  loader: { '.css': 'css', '.woff': 'file', '.woff2': 'file', '.ttf': 'file' }, assetNames: '[name]', plugins: [plugin],
  define: { 'process.env.NODE_ENV': '"development"' }, alias: { '@': path.resolve('src') },
});
fs.writeFileSync(path.join(outDir, 'index.html'), '<!doctype html><html data-theme="light"><head><meta charset="utf-8"><link rel="stylesheet" href="harness.css"></head><body><div id="root"></div><script type="module" src="harness.js"></script></body></html>', 'utf8');
fs.mkdirSync(path.join(outDir, 'ui'), { recursive: true });
if (fs.existsSync('public/ui/icon-sprite.svg')) fs.copyFileSync('public/ui/icon-sprite.svg', path.join(outDir, 'ui/icon-sprite.svg'));
fs.mkdirSync(path.join(outDir, 'brand'), { recursive: true });
if (fs.existsSync('docs/UI/brand-assets-v2/logo-sail.png')) fs.copyFileSync('docs/UI/brand-assets-v2/logo-sail.png', path.join(outDir, 'brand/logo-sail.png'));
const server = http.createServer((req, res) => {
  const p = decodeURIComponent(new URL(req.url || '/', 'http://127.0.0.1').pathname);
  if (p === '/favicon.ico') { res.statusCode = 204; res.end(); return; }
  try { const d = fs.readFileSync(path.join(outDir, p === '/' ? 'index.html' : p.replace(/^\//, ''))); const e = path.extname(p); res.setHeader('content-type', e === '.js' ? 'text/javascript' : e === '.css' ? 'text/css' : e === '.svg' ? 'image/svg+xml' : e === '.png' ? 'image/png' : 'text/html'); res.end(d); } catch { res.statusCode = 404; res.end('nf'); }
});
await new Promise(r => server.listen(0, '127.0.0.1', r));
const base = `http://127.0.0.1:${server.address().port}/`;
const browser = await chromium.launch({ executablePath: 'C:/Program Files (x86)/Microsoft/Edge/Application/msedge.exe', headless: true, ignoreDefaultArgs: ['--hide-scrollbars'] });
const out = [];
for (const tab of tabs) {
  const page = await browser.newPage({ viewport: { width: 1440, height: 900 } });
  const errs = [];
  page.on('pageerror', e => errs.push(String(e)));
  await page.addInitScript(() => {
    window.__TAURI_INTERNALS__ = {};
    const noop = async () => null;
    window.__ipc = async (cmd, args) => {
      if (cmd === 'get_setting') return args?.key === 'aiTools.enabled' ? '1' : '';
      if (cmd === 'provider_list') return [];
      if (cmd === 'sdk_snapshot') return { states: [], checkedAt: 0 };
      if (cmd === 'sdk_detect_one') return { id: args?.sdkId || '', package: '', enabled: true, installState: 'not-installed', version: null, path: null };
      if (cmd === 'executor_capability_snapshot') return null;
      if (cmd === 'model_probe_history_list' || cmd === 'model_probe_list_history') return [];
      if (cmd === 'model_probe_identity_get') return { enabled: false, preset: 'default' };
      if (cmd === 'plugin_overview' || cmd === 'plugins_list') return [];
      if (cmd === 'search_config_get') return { engines: [], timeout: 20, maxResults: 10, cacheTtl: 5, market: 'zh-CN', safeSearch: 'off', webFetch: true, allEngines: [], platforms: [] };
      if (cmd === 'skill_list' || cmd === 'mcp_list' || cmd === 'tool_list') return [];
      if (cmd === 'usage_stats_summary') return null;
      return null;
    };
  });
  await page.goto(base + '?tab=' + tab, { waitUntil: 'load', timeout: 60000 });
  await page.waitForTimeout(1200);
  const info = await page.evaluate(() => {
    const dlg = document.querySelector('dialog.set-modal');
    const r = dlg?.getBoundingClientRect();
    const head = document.querySelector('.set-head')?.getBoundingClientRect();
    const tabsBar = document.querySelector('dialog.set-modal [role="tablist"]');
    return { dialog: r && { w: Math.round(r.width), h: Math.round(r.height) }, head: head && Math.round(head.height), headText: document.querySelector('.set-head h2')?.textContent, tablist: tabsBar ? [...tabsBar.querySelectorAll('[role="tab"]')].slice(0, 6).map(x => (x.textContent || '').trim().slice(0, 20)) : null,
      scrollTop: (() => { const s = document.querySelector('.set-scroll:not([hidden])'); return s ? Math.round(s.getBoundingClientRect().top) : null; })() };
  });
  if (tab === 'probe') {
    info.probe = await page.evaluate(() => {
      const pageEl = document.querySelector('.probe-page');
      const rows = document.querySelectorAll('.probe-rows .probe-row');
      const grid = document.querySelector('.probe-rows');
      return {
        page: !!pageEl,
        config: !!document.querySelector('.probe-config-card'),
        result: !!document.querySelector('.probe-result.cr085-result'),
        list: !!document.querySelector('.probe-list-card'),
        rows: rows.length,
        columns: grid ? getComputedStyle(grid).gridTemplateColumns.split(' ').filter(Boolean).length : 0,
        title: document.querySelector('.probe-list-head b')?.textContent || '',
        sub: document.querySelector('.set-head-sub')?.textContent || '',
      };
    });
    info.probe.scroll = await page.evaluate(async () => {
      const wait = (ms) => new Promise((r) => setTimeout(r, ms));
      const el = document.querySelector('.set-scroll:not([hidden])');
      const rest = el.classList.contains('scrollbar-active');
      el.scrollTop = 30; el.dispatchEvent(new Event('scroll'));
      await wait(60); const active = el.classList.contains('scrollbar-active');
      await wait(400); const continuous = el.classList.contains('scrollbar-active');
      await wait(500); const hidden = el.classList.contains('scrollbar-active');
      return { overflow: el.scrollHeight > el.clientHeight, rest, active, continuous, hidden };
    });
  }
  await page.screenshot({ path: path.join(outDir, `${tab}.png`) });
  out.push({ tab, ...info, errs: errs.slice(0, 3) });
  await page.close();
}
const checks = [];
const check = (name, ok) => { if (!ok) throw new Error('FAIL: ' + name); checks.push(name); };
for (const row of out) {
  check(`${row.tab} 弹窗 1040×700`, row.dialog?.w === 1040 && row.dialog?.h === 700);
  check(`${row.tab} 页头 68px`, row.head === 68);
  check(`${row.tab} 正文起点符合统一壳`, row.tab === 'abilities' ? row.scrollTop === 226 : row.scrollTop === 169);
  check(`${row.tab} 无页面异常`, (row.errs || []).length === 0);
}
const probe = out.find(x => x.tab === 'probe').probe;
check('模型检测三段卡片', probe.page && probe.config && probe.result && probe.list);
check('模型检测 20 针两列清单', probe.rows === 20 && probe.columns === 2);
check('模型检测清单标题', probe.title === '20 针探针' && probe.sub.includes('固定 20 针'));
check('UI-SCROLL-001 主滚动区动态显隐', probe.scroll.overflow && !probe.scroll.rest && probe.scroll.active && probe.scroll.continuous && !probe.scroll.hidden);
const src = fs.readFileSync('src/App.tsx', 'utf8') + fs.readFileSync('src/components/top-window-tabs.tsx', 'utf8') + fs.readFileSync('src/modules/settings/index.tsx', 'utf8') + fs.readFileSync('src/modules/workbench/Workbench.tsx', 'utf8');
check('关闭按钮 title 精简为「关闭」', src.includes('title="关闭"') && !src.includes('关闭此Tab，保留内存状态'));
fs.writeFileSync('docs/Test/cr168-software-results.json', JSON.stringify({ task: 'CR-168 设置中心统一与模型检测重构软件组件验证', time: new Date().toISOString(), checksPassed: checks.length, checks, measured: out }, null, 2) + '\n', 'utf8');
console.log(`CR-168 软件组件检查 ${checks.length}/${checks.length} 通过`);
await browser.close();
await new Promise(r => server.close(r));
