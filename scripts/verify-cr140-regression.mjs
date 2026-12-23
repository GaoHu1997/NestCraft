// BUG-053 / FEAT-013：设置→通用页滚动边界回归验证。
// 真实 SettingsCenter 隔离组件（esbuild 打包，无 Tauri、无用户数据）+ 无头 Edge。
// 用法：node scripts/verify-cr140-regression.mjs
// 输出：docs/Test/screenshots/cr140-regression/*.png + docs/Test/cr140-regression-results.json
import fs from 'node:fs';
import path from 'node:path';
import http from 'node:http';
import { createHash } from 'node:crypto';
import { createRequire } from 'node:module';
import { chromium } from 'file:///C:/Users/gaohu/AppData/Local/npm-cache/_npx/e41f203b7505f1fb/node_modules/playwright/index.mjs';

const require = createRequire(import.meta.url);
const esbuild = require('esbuild');
const root = process.cwd();
const outDir = path.resolve('docs/tmp/cr140-regression-build');
const shotDir = path.resolve('docs/Test/screenshots/cr140-regression');
fs.mkdirSync(outDir, { recursive: true });
fs.mkdirSync(shotDir, { recursive: true });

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
  '@tauri-apps/api/app': `export async function getVersion(){ return '0.0.14'; }`,
};
const plugin = {
  name: 'cr140-tauri-stub',
  setup(build) {
    build.onResolve({ filter: /^@tauri-apps\/api\/(core|event|app)$/ }, args => ({ path: args.path, namespace: 'cr140-tauri' }));
    build.onLoad({ filter: /.*/, namespace: 'cr140-tauri' }, args => ({ contents: tauriStubs[args.path], loader: 'js', resolveDir: root }));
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

const mime = { '.html': 'text/html', '.js': 'text/javascript', '.css': 'text/css', '.svg': 'image/svg+xml', '.png': 'image/png', '.json': 'application/json', '.woff': 'font/woff', '.woff2': 'font/woff2', '.ttf': 'font/ttf' };
const server = http.createServer((req, res) => {
  const p = decodeURIComponent(new URL(req.url || '/', 'http://127.0.0.1').pathname);
  if (p === '/favicon.ico') { res.statusCode = 204; res.end(); return; }
  try {
    // harness 里的 `<use href="/ui/...">`、品牌图走绝对路径，和 verify-cr168 的 outDir 根服务器保持一致；
    // 其余 /docs/... 设计稿资源仍从仓库根读取。
    const file = p.startsWith('/build/') ? path.join(outDir, p.slice('/build/'.length))
      : (p.startsWith('/ui/') || p.startsWith('/brand/')) ? path.join(outDir, p.slice(1))
      : path.join(root, p.replace(/^\//, ''));
    if (!file.startsWith(root)) throw new Error('outside');
    if (!fs.statSync(file).isFile()) throw new Error('nf');
    res.setHeader('content-type', mime[path.extname(file)] || 'application/octet-stream');
    res.end(fs.readFileSync(file));
  } catch { res.statusCode = 404; res.end('nf'); }
});
await new Promise(r => server.listen(0, '127.0.0.1', r));
const base = `http://127.0.0.1:${server.address().port}/`;
const browser = await chromium.launch({ executablePath: 'C:/Program Files (x86)/Microsoft/Edge/Application/msedge.exe', headless: true, ignoreDefaultArgs: ['--hide-scrollbars'] });

const results = {
  task: 'BUG-053 / FEAT-013 设置→通用页滚动边界回归验证',
  time: new Date().toISOString(),
  environment: 'SettingsCenter 隔离 esbuild 组件 + 无头 Edge；未启动 Tauri、未读用户库',
  checks: [], failures: [], scenarios: [], design: {}, screenshots: [],
};
const check = (name, ok, detail) => {
  results.checks.push({ name, ok: Boolean(ok), ...(detail === undefined ? {} : { detail }) });
  if (!ok) results.failures.push(name + (detail === undefined ? '' : ' :: ' + JSON.stringify(detail)));
  return Boolean(ok);
};
const sha256 = file => createHash('sha256').update(fs.readFileSync(file)).digest('hex');
const screenshot = async (page, name) => {
  const file = path.join(shotDir, name);
  await page.screenshot({ path: file });
  results.screenshots.push(name);
  return file;
};

async function newSettingsPage(viewport, theme) {
  const page = await browser.newPage({ viewport });
  const errors = [];
  page.on('pageerror', e => errors.push(String(e)));
  await page.addInitScript(() => {
    window.__TAURI_INTERNALS__ = {};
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
  await page.goto(base + 'build/index.html?tab=general', { waitUntil: 'load', timeout: 60000 });
  await page.waitForSelector('dialog.set-modal .set-scroll .g-bar', { timeout: 30000 });
  await page.waitForTimeout(600);
  if (theme === 'dark') {
    // 走真实“界面主题 → 深色”单选，让代码预览等依赖 form.themeMode 的分支一起进入深色。
    // 用 DOM click 避免 Playwright 自动滚动改变初始 scrollTop。
    await page.evaluate(() => {
      const group = document.querySelector('[aria-label="界面主题"]');
      const btn = group ? [...group.querySelectorAll('button')].find(b => (b.textContent || '').trim() === '深色') : null;
      btn?.click();
    });
    await page.waitForTimeout(250);
  } else {
    await page.evaluate(() => document.documentElement.setAttribute('data-theme', 'light'));
    await page.waitForTimeout(200);
  }
  return { page, errors };
}

async function measure(page) {
  return await page.evaluate(() => {
    const s = document.querySelector('dialog.set-modal .set-scroll:not([hidden])');
    const bar = s?.querySelector('.g-bar');
    const head = document.querySelector('dialog.set-modal .set-head');
    if (!s || !bar) return null;
    const rect = el => { const r = el.getBoundingClientRect(); return { top: +r.top.toFixed(2), bottom: +r.bottom.toFixed(2), left: +r.left.toFixed(2), right: +r.right.toFixed(2), width: +r.width.toFixed(2), height: +r.height.toFixed(2) }; };
    const cs = getComputedStyle(s);
    const br = bar.getBoundingClientRect();
    const hits = [0.08, 0.3, 0.5, 0.7, 0.92].map(fx => {
      const hit = document.elementFromPoint(Math.round(br.left + br.width * fx), Math.round(br.top) - 2);
      return hit ? { cls: String(hit.className || ''), tag: hit.tagName, inGeneral: Boolean(hit.closest('.g-general')), inHead: Boolean(hit.closest('.set-head')) } : null;
    });
    const dlg = document.querySelector('dialog.set-modal').getBoundingClientRect();
    return {
      paddingTop: cs.paddingTop, paddingRight: cs.paddingRight, paddingBottom: cs.paddingBottom, paddingLeft: cs.paddingLeft,
      scrollTop: s.scrollTop, scrollHeight: s.scrollHeight, clientHeight: s.clientHeight, scrollWidth: s.scrollWidth, clientWidth: s.clientWidth,
      scroll: rect(s), bar: rect(bar), head: rect(head),
      gapTop: +(bar.getBoundingClientRect().top - s.getBoundingClientRect().top).toFixed(2),
      hitsAboveBar: hits, leakAboveBar: hits.some(h => h?.inGeneral === true),
      active: s.classList.contains('scrollbar-active'),
      docOverflow: document.documentElement.scrollWidth > innerWidth + 1,
      bodyW: document.documentElement.scrollWidth, viewportW: innerWidth,
      dialog: { w: Math.round(dlg.width), h: Math.round(dlg.height) },
      theme: document.documentElement.getAttribute('data-theme'),
      dirty: document.querySelector('.g-dirty')?.textContent || '',
      jumpOverflow: (() => { const j = s.querySelector('.g-jump'); return j ? j.scrollWidth > j.clientWidth + 1 : false; })(),
    };
  });
}

async function setScroll(page, top) {
  await page.evaluate(top => {
    const s = document.querySelector('dialog.set-modal .set-scroll:not([hidden])');
    s.scrollTop = top;
  }, top);
  await page.waitForTimeout(90);
  return await measure(page);
}

const variants = [
  { name: 'light-1440', width: 1440, height: 900, theme: 'light' },
  { name: 'dark-1440', width: 1440, height: 900, theme: 'dark' },
  { name: 'light-1100', width: 1100, height: 700, theme: 'light' },
  { name: 'dark-1100', width: 1100, height: 700, theme: 'dark' },
  { name: 'light-390', width: 390, height: 844, theme: 'light' },
  { name: 'dark-390', width: 390, height: 844, theme: 'dark' },
];

let main = null;
let mainErrors = [];
for (const v of variants) {
  const { page, errors } = await newSettingsPage({ width: v.width, height: v.height }, v.theme);
  if (v.name === 'light-1440') mainErrors = errors;
  const initial = await measure(page);
  check(`${v.name} 初始 padding-top=0`, initial.paddingTop === '0px', initial.paddingTop);
  check(`${v.name} 初始 .g-bar 贴滚动区顶边`, Math.abs(initial.gapTop) <= 1, initial.gapTop);
  check(`${v.name} 初始本区无横向溢出`, !initial.docOverflow && initial.scrollWidth <= initial.clientWidth + 1, { doc: initial.bodyW, vw: initial.viewportW, sw: initial.scrollWidth, cw: initial.clientWidth });
  check(`${v.name} 初始滚动条未唤醒`, initial.active === false, initial.active);
  await screenshot(page, `${v.name}-idle.png`);

  const max = Math.max(0, initial.scrollHeight - initial.clientHeight);
  const stops = [Math.min(140, max), Math.min(480, max), Math.min(900, max), Math.max(0, max - 24)];
  const rows = [];
  for (const top of stops) {
    const m = await setScroll(page, top);
    rows.push({ requested: top, actual: m.scrollTop, paddingTop: m.paddingTop, gapTop: m.gapTop, leakAboveBar: m.leakAboveBar, hitsAboveBar: m.hitsAboveBar, clientWidth: m.clientWidth });
    check(`${v.name} scroll=${Math.round(top)} padding-top=0`, m.paddingTop === '0px', m.paddingTop);
    check(`${v.name} scroll=${Math.round(top)} 条顶=滚动区顶`, Math.abs(m.gapTop) <= 1, m.gapTop);
    check(`${v.name} scroll=${Math.round(top)} 条上方无正文可命中`, m.leakAboveBar === false, m.hitsAboveBar);
    check(`${v.name} scroll=${Math.round(top)} 宽度未变`, m.clientWidth === initial.clientWidth && !m.docOverflow, { cw: m.clientWidth, init: initial.clientWidth, doc: m.docOverflow });
    check(`${v.name} scroll=${Math.round(top)} 实际滚动生效`, Math.abs(m.scrollTop - top) <= 2 || top > max, { actual: m.scrollTop, requested: top });
    await page.waitForTimeout(760);
  }
  const scrolled = await setScroll(page, Math.min(480, max));
  await screenshot(page, `${v.name}-scroll480.png`);
  await page.waitForTimeout(760);
  const stoppedAfter = await measure(page);
  await screenshot(page, `${v.name}-stopped.png`);
  check(`${v.name} 滚动中滚动条显示`, scrolled.active === true, scrolled.active);
  check(`${v.name} 停止 760ms 后滚动条隐藏`, stoppedAfter.active === false, stoppedAfter.active);
  check(`${v.name} 无页面异常`, errors.length === 0, errors.slice(0, 3));
  results.scenarios.push({ variant: v.name, viewport: { width: v.width, height: v.height }, theme: initial.theme, dialog: initial.dialog, max, initial: { paddingTop: initial.paddingTop, gapTop: initial.gapTop, clientHeight: initial.clientHeight, scrollHeight: initial.scrollHeight, jumpOverflow: initial.jumpOverflow }, stops: rows, errors: errors.slice(0, 3) });

  if (v.name === 'light-390' && initial.jumpOverflow) {
    // 390 窄屏 .g-jump 横向溢出：真实水平滚轮验证 UI-SCROLL-001，并确认滚动条宽度不跳。
    await setScroll(page, 0);
    await page.waitForTimeout(800);
    const jump0 = await page.evaluate(() => {
      const j = document.querySelector('dialog.set-modal .set-scroll:not([hidden]) .g-jump');
      const r = j.getBoundingClientRect();
      return { left: j.scrollLeft, cw: j.clientWidth, sw: j.scrollWidth, active: j.classList.contains('scrollbar-active'), cx: r.left + r.width / 2, cy: r.top + r.height / 2 };
    });
    check('390 分组条横向溢出且初始隐藏滚动条', jump0.sw > jump0.cw && jump0.active === false, jump0);
    await page.mouse.move(Math.round(jump0.cx), Math.round(jump0.cy));
    await page.mouse.wheel(90, 0);
    await page.waitForTimeout(70);
    const jump1 = await page.evaluate(() => {
      const j = document.querySelector('dialog.set-modal .set-scroll:not([hidden]) .g-jump');
      return { left: j.scrollLeft, cw: j.clientWidth, active: j.classList.contains('scrollbar-active') };
    });
    check('390 分组条真实横向滚动：滚动条显示且位置变化', jump1.active === true && jump1.left > jump0.left, { before: jump0.left, after: jump1.left, active: jump1.active });
    await screenshot(page, 'jump-light-390-active.png');
    await page.waitForTimeout(760);
    const jump2 = await page.evaluate(() => {
      const j = document.querySelector('dialog.set-modal .set-scroll:not([hidden]) .g-jump');
      return { left: j.scrollLeft, cw: j.clientWidth, active: j.classList.contains('scrollbar-active') };
    });
    check('390 分组条停止 760ms 后滚动条隐藏', jump2.active === false, jump2.active);
    check('390 分组条滚动显隐不改宽度', jump2.cw === jump0.cw && jump1.cw === jump0.cw, { before: jump0.cw, active: jump1.cw, after: jump2.cw });
    results.scenarios.push({ variant: 'jump-light-390', jumpOverflow: true, initial: jump0, active: jump1, stopped: jump2 });
  }

  if (v.name === 'light-1440') main = page; else await page.close();
}

// 主场景：编辑保持、分组跳转、访问模型页后返回，以及 UI-SCROLL-001 三帧动态。
if (main) {
  const page = main;
  const max = (await measure(page)).scrollHeight - (await measure(page)).clientHeight;
  const initial = await setScroll(page, 0);
  await page.getByLabel('显示名称').click();
  await page.getByLabel('显示名称').fill('回归草稿');
  await page.getByLabel('显示名称').press('End');
  const editBefore = await page.evaluate(() => {
    const el = document.activeElement;
    return { id: el?.id || '', value: el?.value ?? '', start: el?.selectionStart ?? null, end: el?.selectionEnd ?? null };
  });
  const afterEditScroll = await setScroll(page, Math.min(480, max));
  const editAfter = await page.evaluate(() => {
    const el = document.activeElement;
    const inp = document.querySelector('#g-name');
    return { activeId: el?.id || '', value: inp?.value ?? '', start: el?.selectionStart ?? null, end: el?.selectionEnd ?? null };
  });
  check('编辑后滚动：输入值保持', editAfter.value === '回归草稿', editAfter.value);
  check('编辑后滚动：焦点未丢', editAfter.activeId === 'g-name', editAfter.activeId);
  check('编辑后滚动：光标/选区保持', editBefore.start !== null && editAfter.start === editBefore.start && editAfter.end === editBefore.end, { before: editBefore, after: editAfter });
  check('编辑后滚动：未保存计数显示', afterEditScroll.dirty.includes('未保存'), afterEditScroll.dirty);
  check('编辑后滚动：padding-top=0 且无穿透', afterEditScroll.paddingTop === '0px' && Math.abs(afterEditScroll.gapTop) <= 1 && !afterEditScroll.leakAboveBar, { p: afterEditScroll.paddingTop, gap: afterEditScroll.gapTop });
  await screenshot(page, 'edit-focus-light-1440.png');

  // 分组跳转（真实点击）后边界仍成立；随后切走模型管理再返回。
  await page.locator('.g-jump button[aria-label="跳转到外观与显示"]').click();
  await page.waitForTimeout(1100);
  const jumped = await measure(page);
  check('分组跳转后 padding-top=0 且条顶贴合', jumped.paddingTop === '0px' && Math.abs(jumped.gapTop) <= 1 && !jumped.leakAboveBar, { p: jumped.paddingTop, gap: jumped.gapTop, top: jumped.scrollTop });
  check('分组跳转发生滚动', jumped.scrollTop > 80, jumped.scrollTop);
  await page.locator('.set-nav-list .set-nav-btn', { hasText: '模型管理' }).click();
  await page.waitForTimeout(500);
  await page.locator('.set-nav-list .set-nav-btn', { hasText: '通用' }).click();
  await page.waitForTimeout(500);
  const returned0 = await measure(page);
  const returned = await setScroll(page, Math.min(480, max));
  check('访问模型页后返回通用：padding-top=0', returned0.paddingTop === '0px', returned0.paddingTop);
  check('访问模型页后返回通用：仍无穿透', returned.paddingTop === '0px' && Math.abs(returned.gapTop) <= 1 && !returned.leakAboveBar, { p: returned.paddingTop, gap: returned.gapTop });
  check('切页返回：未保存计数保持', returned.dirty.includes('未保存'), returned.dirty);
  check('切页返回：草稿输入值保持', await page.getByLabel('显示名称').inputValue() === '回归草稿', await page.getByLabel('显示名称').inputValue());
  await screenshot(page, 'after-models-return-light-1440.png');

  // UI-SCROLL-001：真实鼠标滚轮；初始隐藏→实际滚动显示→连续滚动保持→停止 700ms 隐藏；悬停不唤醒；宽度不变。
  await setScroll(page, Math.min(100, max));
  await page.waitForTimeout(900);
  const rest = await measure(page);
  check('滚动条初始/静止隐藏', rest.active === false, rest.active);
  await screenshot(page, 'scrollbar-light-1440-rest.png');
  const r = rest.scroll;
  await page.mouse.move(Math.round(r.left + r.width * 0.62), Math.round(r.top + r.height * 0.6));
  await page.waitForTimeout(250);
  const hover = await measure(page);
  check('静止悬停不唤醒滚动条', hover.active === false, hover.active);
  const beforeWheelTop = (await measure(page)).scrollTop;
  const widthBefore = (await measure(page)).clientWidth;
  await page.mouse.wheel(0, 240);
  await page.waitForTimeout(70);
  const active1 = await measure(page);
  check('实际滚轮滚动：滚动条显示', active1.active === true, active1.active);
  check('实际滚轮滚动：位置改变', active1.scrollTop !== beforeWheelTop, { before: beforeWheelTop, after: active1.scrollTop });
  await screenshot(page, 'scrollbar-light-1440-active.png');
  await page.waitForTimeout(280);
  await page.mouse.wheel(0, 120);
  await page.waitForTimeout(70);
  const active2 = await measure(page);
  check('连续滚动：滚动条保持显示', active2.active === true, active2.active);
  await screenshot(page, 'scrollbar-light-1440-continuous.png');
  await page.waitForTimeout(360);
  const stillActive = await measure(page);
  check('连续滚动重置 700ms 计时（末次后 <700ms 仍显示）', stillActive.active === true, stillActive.active);
  await page.waitForTimeout(450);
  const stopped = await measure(page);
  check('停止滚动 700ms 后滚动条隐藏', stopped.active === false, stopped.active);
  check('显隐过程不改正文宽度', stopped.clientWidth === widthBefore && active1.clientWidth === widthBefore && active2.clientWidth === widthBefore, { widthBefore, active1: active1.clientWidth, active2: active2.clientWidth, stopped: stopped.clientWidth });
  await screenshot(page, 'scrollbar-light-1440-stopped.png');
  results.scenarios.push({ variant: 'dynamic-light-1440', restActive: rest.active, hoverActive: hover.active, activeAfterWheel: active1.active, activeAfterContinuous: active2.active, stillActiveBefore700: stillActive.active, inactiveAfter700: stopped.active, widthBefore, widthAfter: stopped.clientWidth, jumpOverflow: rest.jumpOverflow, scrollTopAtStop: stopped.scrollTop });

  check('主场景交互全过程无页面异常', mainErrors.length === 0, mainErrors.slice(0, 3));
  await page.close();
}

// 设计稿检查（有效可视设计 UI-CR140-013-v2 继承 v1 资源，未改视觉）：
// 同条件 1440×900 浅色/深色滚动中段，验证 padding-top=0、条顶贴合，并保存成对图的设计一侧。
{
  const page = await browser.newPage({ viewport: { width: 1440, height: 900 } });
  const errors = [];
  page.on('pageerror', e => errors.push(String(e)));
  await page.goto(base + 'docs/UI/general-cr140/index.html?settings=general', { waitUntil: 'load', timeout: 60000 });
  await page.waitForSelector('.set-scroll', { timeout: 30000 });
  await page.waitForTimeout(900);
  const readDesign = async () => await page.evaluate(() => {
    const s = document.querySelector('.set-scroll');
    const bar = document.querySelector('.c91-bar, .g-bar');
    const r = s.getBoundingClientRect(); const b = bar?.getBoundingClientRect();
    return { paddingTop: getComputedStyle(s).paddingTop, gapTop: b ? +(b.top - r.top).toFixed(2) : null, scrollHeight: s.scrollHeight, clientHeight: s.clientHeight, scrollTop: s.scrollTop };
  });
  const d0 = await readDesign();
  await page.evaluate(() => { const s = document.querySelector('.set-scroll'); s.scrollTop = 480; });
  await page.waitForTimeout(300);
  const d1 = await readDesign();
  await screenshot(page, 'design-general-1440-light-scroll480.png');
  await page.evaluate(() => document.documentElement.setAttribute('data-theme', 'dark'));
  await page.waitForTimeout(300);
  await screenshot(page, 'design-general-1440-dark-scroll480.png');
  const dDark = await page.evaluate(() => document.documentElement.getAttribute('data-theme'));
  check('设计稿 1440 通用：padding-top=0', d0.paddingTop === '0px', d0.paddingTop);
  check('设计稿 1440 通用：工具条贴滚动区顶边', d0.gapTop !== null && Math.abs(d0.gapTop) <= 1, d0.gapTop);
  check('设计稿 1440 通用：中段滚动边界保持', d1.paddingTop === '0px' && Math.abs(d1.gapTop) <= 1 && d1.scrollTop > 300, d1);
  check('设计稿 1440 通用：无页面异常', errors.length === 0, errors.slice(0, 3));
  results.design = { version: 'UI-CR140-013-v2（视觉继承 v1）', generic: d0, scrolled: d1, darkThemeApplied: dDark, errors: errors.slice(0, 3), files: { index: sha256('docs/UI/general-cr140/index.html'), css: sha256('docs/UI/general-cr140/general.css'), js: sha256('docs/UI/general-cr140/general.js') } };
  await page.close();
}
// 修订后的 settings-cr168 原型通用页说明可打开。
{
  const page = await browser.newPage({ viewport: { width: 1440, height: 900 } });
  const errors = [];
  page.on('pageerror', e => errors.push(String(e)));
  await page.goto(base + 'docs/UI/settings-cr168/index.html?page=general', { waitUntil: 'load', timeout: 60000 });
  await page.waitForTimeout(700);
  const text = await page.locator('#content').innerText();
  check('settings-cr168 原型通用页说明含 0px 修订', text.includes('正文顶部 0px') && text.includes('UI-CR140-013-v2'), text.slice(0, 200));
  check('settings-cr168 原型无页面异常', errors.length === 0, errors.slice(0, 3));
  await screenshot(page, 'design-settings-cr168-general.png');
  results.design.cr168GeneralText = text.slice(0, 400);
  results.design.cr168Errors = errors.slice(0, 3);
  await page.close();
}

results.hashes = {
  'src/modules/settings/cr168-unified.css': sha256('src/modules/settings/cr168-unified.css'),
  'src/modules/settings/general.css': sha256('src/modules/settings/general.css'),
  'docs/UI/文档/UI-CR140-FEAT013-通用滚动边界.md': sha256('docs/UI/文档/UI-CR140-FEAT013-通用滚动边界.md'),
};
results.passed = results.checks.filter(c => c.ok).length;
results.total = results.checks.length;
fs.writeFileSync('docs/Test/cr140-regression-results.json', JSON.stringify(results, null, 2) + '\n', 'utf8');
console.log(`BUG-053 通用页滚动边界回归：${results.passed}/${results.total} 通过`);
if (results.failures.length) {
  console.error('FAILURES:\n' + results.failures.join('\n'));
  process.exitCode = 1;
}
await browser.close();
await new Promise(r => server.close(r));
