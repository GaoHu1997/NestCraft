// CR-226 软件隔离验证：esbuild 打包真实 SettingsCenter / SettingsModelProbe，Edge headless + 合成 __ipc。
// 覆盖：设置左栏名称、候选移除全部浮层、title 全名、元信息换位、历史记录浮层/回看/只读/退出、
// 单题重试更新同一条历史、20 条上限列表与 UI-SCROLL-001 动态三态、深浅主题与 390 窄屏。
// 只验证前端组件、样式与交互契约；不代表真实 Tauri/WebView2、真实 SQLite 持久化或真实供应商。
import fs from 'node:fs';
import path from 'node:path';
import http from 'node:http';
import { createRequire } from 'node:module';
import { chromium } from 'file:///C:/Users/gaohu/AppData/Local/npm-cache/_npx/e41f203b7505f1fb/node_modules/playwright/index.mjs';

const require = createRequire(import.meta.url);
const esbuild = require('esbuild');
const root = process.cwd();
const buildDir = path.resolve('docs/tmp/cr226-software-build');
const shotDir = path.resolve('docs/Test/screenshots/cr226-software');
const resultFile = path.resolve('docs/Test/cr226-software-results.json');
fs.rmSync(shotDir, { recursive: true, force: true });
fs.mkdirSync(shotDir, { recursive: true });
fs.mkdirSync(buildDir, { recursive: true });

const checks = [];
const screenshots = [];
const pageErrors = [];
const navPageErrors = [];
const check = (name, ok, detail) => {
  if (!ok) throw new Error(`FAIL: ${name}${detail !== undefined ? ' — ' + JSON.stringify(detail) : ''}`);
  checks.push(name);
};

const tauriStubs = {
  '@tauri-apps/api/core': `export class Channel { constructor(){ this.onmessage = null; } }\nexport async function invoke(cmd, args){ return window.__ipc(cmd, args); }\nexport function convertFileSrc(p){ return p; }`,
  '@tauri-apps/api/event': `export async function listen(){ return () => {}; }`,
  '@tauri-apps/api/app': `export async function getVersion(){ return '0.0.21'; }`,
};
const stubPlugin = {
  name: 'cr226-stub',
  setup(build) {
    build.onResolve({ filter: /^@tauri-apps\/api\/(core|event|app)$/ }, args => ({ path: args.path, namespace: 'cr226-tauri' }));
    build.onLoad({ filter: /.*/, namespace: 'cr226-tauri' }, args => ({ contents: tauriStubs[args.path], loader: 'js', resolveDir: root }));
  },
};
await esbuild.build({
  entryPoints: { harness: path.resolve('scripts/cr201-model-harness/settings-harness.tsx') },
  bundle: true, outdir: path.join(buildDir, 'settings'), format: 'esm',
  jsx: 'automatic', loader: { '.css': 'css', '.woff': 'file', '.woff2': 'file', '.ttf': 'file', '.png': 'file', '.svg': 'file' },
  assetNames: '[name]', plugins: [stubPlugin], define: { 'process.env.NODE_ENV': '"development"' },
  alias: { '@': path.resolve('src') }, logLevel: 'warning',
});
fs.writeFileSync(path.join(buildDir, 'settings', 'index.html'),
  `<!doctype html><html lang="zh-CN" data-theme="light"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><title>CR-226 settings harness</title><link rel="stylesheet" href="harness.css"></head><body><div id="root"></div><script type="module" src="harness.js"></script></body></html>`, 'utf8');
for (const dir of ['ui', 'brand']) fs.mkdirSync(path.join(buildDir, dir), { recursive: true });
if (fs.existsSync('public/ui/icon-sprite.svg')) fs.copyFileSync('public/ui/icon-sprite.svg', path.join(buildDir, 'ui', 'icon-sprite.svg'));
if (fs.existsSync('public/ui/brand-icons')) fs.cpSync('public/ui/brand-icons', path.join(buildDir, 'ui', 'brand-icons'), { recursive: true });
if (fs.existsSync('docs/UI/brand-assets-v2/logo-sail.png')) fs.copyFileSync('docs/UI/brand-assets-v2/logo-sail.png', path.join(buildDir, 'brand', 'logo-sail.png'));

const mime = { '.html': 'text/html; charset=utf-8', '.js': 'text/javascript; charset=utf-8', '.css': 'text/css; charset=utf-8', '.svg': 'image/svg+xml', '.png': 'image/png', '.woff': 'font/woff', '.woff2': 'font/woff2', '.ttf': 'font/ttf' };
const server = http.createServer((req, res) => {
  const pathname = decodeURIComponent(new URL(req.url || '/', 'http://127.0.0.1').pathname);
  if (pathname === '/favicon.ico') { res.statusCode = 204; res.end(); return; }
  const file = path.join(buildDir, pathname === '/' ? 'settings/index.html' : pathname.replace(/^\//, ''));
  if (!file.startsWith(buildDir)) { res.statusCode = 403; res.end('forbidden'); return; }
  try {
    const data = fs.readFileSync(file);
    res.setHeader('content-type', mime[path.extname(file)] || 'application/octet-stream');
    res.end(data);
  } catch { res.statusCode = 404; res.end('not found'); }
});
await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));
const baseUrl = `http://127.0.0.1:${server.address().port}/`;
const edge = ['C:/Program Files (x86)/Microsoft/Edge/Application/msedge.exe', 'C:/Program Files/Microsoft/Edge/Application/msedge.exe'].find(fs.existsSync);
if (!edge) throw new Error('Microsoft Edge required');
const browser = await chromium.launch({ executablePath: edge, headless: true, ignoreDefaultArgs: ['--hide-scrollbars'] });

const newPage = async (width, height, label) => {
  const page = await browser.newPage({ viewport: { width, height } });
  page.on('pageerror', e => pageErrors.push(`${label}: ${String(e)}`));
  page.on('console', m => { if (m.type() === 'error') pageErrors.push(`${label} console: ${m.text()}`); });
  return page;
};
const shot = async (page, name) => {
  await page.waitForTimeout(140);
  await page.screenshot({ path: path.join(shotDir, name) });
  screenshots.push(name);
};
const sleep = (ms) => new Promise(r => setTimeout(r, ms));

const page = await newPage(1440, 900, 'probe-1440');
const geo = () => page.evaluate(() => {
  const h = (sel) => { const el = document.querySelector(sel); return el ? Math.round(el.getBoundingClientRect().height) : null; };
  const sc = document.querySelector('.set-scroll:not([hidden])');
  return { cfg: h('.cr193-cfg'), chals: h('.cr193-chals'), chal: h('.cr193-chal'), res: h('.cr193-res'), page: h('.cr193-page'), over: sc ? sc.scrollHeight - sc.clientHeight : null };
});
const geoIs = (g, cfg, pageH) => g.cfg === cfg && g.chals === 180 && g.chal === 130 && g.res === 226 && g.page === pageH && g.over === 0;
const waitPage = async () => {
  await page.waitForSelector('.cr193-page', { timeout: 30000 });
  await page.waitForFunction(() => { const l = [...document.querySelectorAll('.cr193-chal-lang')]; return l.length === 3 && l.every(e => e.textContent && e.textContent !== '—'); }, null, { timeout: 20000 });
};
const openProbe = async (query = '?tab=probe') => {
  await page.goto(baseUrl + 'settings/index.html' + query, { waitUntil: 'load', timeout: 60000 });
  await waitPage();
};
const selectTarget = async () => {
  const sels = page.locator('.cr193-cfg select');
  await sels.nth(0).selectOption('prv-openai');
  await sels.nth(1).selectOption('gpt-6.1-sol');
};
const closeHist = async () => {
  if (await page.locator('.cr193-hist-pop').count()) {
    const btn = page.locator('.cr193-hist-pop .cr193-pop-head .cr193-link');
    if (await btn.count()) await btn.click();
    await page.waitForTimeout(160);
  }
};

try {
  /* ============ 1. 初始：导航名称 + 待检测布局 ============ */
  await openProbe();
  const init = await page.evaluate(() => ({
    nav: [...document.querySelectorAll('.set-nav-btn')].map(b => ({ label: b.textContent.trim(), tab: b.getAttribute('data-tab') })),
    title: document.querySelector('.set-head h2')?.textContent,
    secMeta: document.querySelector('.cr193-sec-meta')?.textContent,
    resNote: document.querySelector('.cr193-res-head .set-caption')?.textContent,
    matchText: document.querySelector('.cr193-match-btn')?.textContent.trim(),
    matchDisabled: document.querySelector('.cr193-match-btn')?.disabled,
    histBtn: (() => { const b = document.querySelector('.cr193-hist-btn'); return b ? { text: b.textContent.trim(), disabled: b.disabled, expanded: b.getAttribute('aria-expanded'), inHead: !!b.closest('.cr193-res-head') } : null; })(),
    steps: document.querySelectorAll('.cr193-steps').length,
    old: { candToggle: document.querySelectorAll('.cr193-cand-toggle, .cr193-cand-pop, .cr193-cand-row--pop').length, resMeta: document.querySelectorAll('.cr193-res-meta').length },
    text: document.querySelector('.cr193-page')?.innerText || '',
  }));
  const labels = init.nav.map(n => n.label);
  check('设置左栏：通用设置→通用…→插件管理 名称与顺序正确（含归档会话），tab id 仍为 general/plugins',
    JSON.stringify(labels) === JSON.stringify(['通用设置', '归档会话', '模型管理', '模型路由', '模型检测', 'SDK 与 CLI', '能力管理', '插件管理']) &&
    init.nav[0].tab === 'general' && init.nav[init.nav.length - 1].tab === 'plugins' && init.title === '模型检测', init.nav);
  check('待检测：有效样本 0 / 3 位于三道挑战标题区；指纹库候选标题右侧为「匹配」（禁用）与「历史记录」（可点）；空态仍显示三步说明',
    init.secMeta === '有效样本 0 / 3' && init.resNote === '尚未检测' && init.steps === 1 && init.histBtn && init.histBtn.text === '历史记录' && init.histBtn.disabled === false && init.histBtn.expanded === 'false' && init.histBtn.inHead && init.matchText === '匹配' && init.matchDisabled === true, init);
  check('不再有「查看全部」按钮/全部候选浮层/res-meta 旧元素与旧文案', init.old.candToggle === 0 && init.old.resMeta === 0 && !/查看全部|全部候选/.test(init.text), init.old);
  check('待检测：定高 100/180·130/226/522、无溢出', geoIs(await geo(), 100, 522), await geo());
  await shot(page, '01-idle-light-1440.png');

  /* ============ 2. 完成一次检测：候选/悬浮全名/元信息位置/历史落库 ============ */
  await selectTarget();
  await page.locator('.cr193-run-btn').click();
  await page.waitForSelector('.cr193-hero-name', { timeout: 15000 });
  await page.waitForTimeout(160);
  const done = await page.evaluate(() => {
    const b = document.querySelector('.cr193-hist-btn').getBoundingClientRect();
    const head = document.querySelector('.cr193-res-head').getBoundingClientRect();
    const rows = [...document.querySelectorAll('.cr193-cand .cr193-cand-row')];
    return {
      secMeta: document.querySelector('.cr193-sec-meta')?.textContent,
      hero: document.querySelector('.cr193-hero-name')?.textContent,
      heroTitle: document.querySelector('.cr193-hero-name')?.getAttribute('title'),
      familyTitle: document.querySelector('.cr193-hero-family')?.getAttribute('title'),
      score: document.querySelector('.cr193-hero-score')?.innerText.replace(/\s+/g, ' '),
      rows: rows.map(r => r.innerText.replace(/\s+/g, ' ')),
      rowTitles: [...document.querySelectorAll('.cr193-cand .cr193-nm')].map(e => e.getAttribute('title')),
      fmTitles: [...document.querySelectorAll('.cr193-cand .cr193-fm')].map(e => e.getAttribute('title')),
      rest: document.querySelector('.cr193-cand-rest')?.textContent || '',
      histNearRight: Math.round(head.right - b.right),
      matchText: document.querySelector('.cr193-match-btn')?.textContent.trim(),
      matchDisabled: document.querySelector('.cr193-match-btn')?.disabled,
      matchInHead: !!document.querySelector('.cr193-match-btn')?.closest('.cr193-res-head'),
      matchLeftOfHist: (() => { const m = document.querySelector('.cr193-match-btn'); const h = document.querySelector('.cr193-hist-btn'); return !!m && !!h && (m.compareDocumentPosition(h) & Node.DOCUMENT_POSITION_FOLLOWING) !== 0; })(),
      histDisabled: document.querySelector('.cr193-hist-btn')?.disabled,
      history: window.__detect.history.map(h => ({ id: h.id, state: h.report.state, createdAt: h.createdAt, valid: h.report.validSamples })),
      runIds: window.__detect.runCalls.map(r => r.runId),
    };
  });
  check('检测完成：有效样本 3 / 3 · 用时 26.4s 显示在三道挑战标题区；不再出现有效样本在结果标题行',
    done.secMeta === '有效样本 3 / 3 · 用时 26.4s', done);
  check('候选：第一候选 gpt-6.2-sol 86%；第 2–5 名 4 行（claude-opus-5.6 5.8% … deepseek-v4.1-flash 0.9%）；其余 76 个模型合计 2.8%；无第 6–7 行',
    done.hero === 'gpt-6.2-sol' && done.score.includes('86%') && done.rows.length === 4 && done.rows[0].includes('claude-opus-5.6') && done.rows[0].includes('5.8%') && done.rows[3].includes('deepseek-v4.1-flash') && done.rows[3].includes('0.9%') && done.rest === '其余 76 个模型合计 2.8%', done);
  check('第一候选名、家族与候选行名称/家族均带 title 全名；结果标题行右侧为「重新匹配」（可用）与「历史记录」',
    done.heroTitle === 'gpt-6.2-sol' && done.familyTitle.includes('OpenAI') && JSON.stringify(done.rowTitles) === JSON.stringify(['claude-opus-5.6', 'gpt-6.3-astra', 'gemini-4-neon', 'deepseek-v4.1-flash']) && done.fmTitles.every(t => t && t.length > 0) && done.histNearRight <= 22 && done.histDisabled === false && done.matchText === '重新匹配' && done.matchDisabled === false && done.matchInHead && done.matchLeftOfHist, done);
  check('检测完成写入 1 条历史（id=mdt_<runId>，state=complete，validSamples=3）', done.history.length === 1 && done.history[0].id === `mdt_${done.runIds[0]}` && done.history[0].state === 'complete' && done.history[0].valid === 3, done.history);
  check('检测完成：定高 100/180·130/226/522、无溢出', geoIs(await geo(), 100, 522), await geo());
  await shot(page, '02-done-light-1440.png');

  /* ---------- 重新匹配：只用已取到的样本重算指纹库，不重新发送挑战 ---------- */
  await page.evaluate(() => { window.__detect.matchDelay = 520; window.__detect.matchCalls = []; window.__detect.matchFail = false; });
  const runCountBeforeMatch = await page.evaluate(() => window.__detect.runCalls.length);
  const promptsBeforeMatch = await page.locator('.cr193-chal-prompt').allInnerTexts();
  await page.locator('.cr193-match-btn').click();
  await page.waitForTimeout(140);
  const matchBusy = await page.evaluate(() => ({ text: document.querySelector('.cr193-match-btn')?.textContent.trim(), disabled: document.querySelector('.cr193-match-btn')?.disabled, histDisabled: document.querySelector('.cr193-hist-btn')?.disabled }));
  check('重新匹配进行中：按钮显示「匹配中…」并禁用，卡片定高不变（100/522）', matchBusy.text === '匹配中…' && matchBusy.disabled === true && geoIs(await geo(), 100, 522), { matchBusy, geo: await geo() });
  await shot(page, '03b-match-busy-light-1440.png');
  await page.waitForFunction(() => document.querySelector('.cr193-match-btn')?.textContent.trim() === '重新匹配' && !document.querySelector('.cr193-match-btn')?.disabled, null, { timeout: 8000 });
  await page.waitForTimeout(120);
  const matchDone = await page.evaluate(() => ({ calls: window.__detect.matchCalls.slice(), runCalls: window.__detect.runCalls.length, history: window.__detect.history.map(h => ({ id: h.id, createdAt: h.createdAt, state: h.report.state })), prompts: [...document.querySelectorAll('.cr193-chal-prompt')].map(e => e.textContent.slice(0, 24)), meta: document.querySelector('.cr193-sec-meta')?.textContent, score: document.querySelector('.cr193-hero-score')?.innerText.replace(/\s+/g, ' ') }));
  check('重新匹配完成：调用 model_detect_match 且 runId 与本次检测一致；不重新发送挑战（run 次数与题面不变）；历史仍为同一条记录；有效样本/用时不变', matchDone.calls.length === 1 && matchDone.calls[0].runId === done.runIds[0] && matchDone.calls[0].providerId === 'prv-openai' && matchDone.runCalls === runCountBeforeMatch && JSON.stringify(matchDone.prompts) === JSON.stringify(promptsBeforeMatch.map(t => t.slice(0, 24))) && matchDone.history.length === 1 && matchDone.history[0].state === 'complete' && matchDone.meta === '有效样本 3 / 3 · 用时 26.4s' && matchDone.score.includes('86%'), matchDone);
  check('重新匹配完成：按钮恢复「重新匹配」可用、几何 100/522 不变', (await page.evaluate(() => ({ text: document.querySelector('.cr193-match-btn')?.textContent.trim(), disabled: document.querySelector('.cr193-match-btn')?.disabled }))).text === '重新匹配' && geoIs(await geo(), 100, 522), await geo());
  // 重新匹配失败：提示错误、按钮恢复、历史与结果不变
  await page.evaluate(() => { window.__detect.matchFail = true; window.__detect.matchDelay = 0; });
  await page.locator('.cr193-match-btn').click();
  await page.waitForFunction(() => document.querySelector('.cr193-match-btn')?.textContent.trim() === '重新匹配' && !document.querySelector('.cr193-match-btn')?.disabled, null, { timeout: 8000 });
  await page.waitForTimeout(120);
  const matchFail = await page.evaluate(() => ({ toast: document.body.innerText.includes('检测会话已过期'), calls: window.__detect.matchCalls.length, history: window.__detect.history.length }));
  check('重新匹配失败：提示「检测会话已过期」、按钮恢复、历史记录不新增', matchFail.toast && matchFail.calls === 2 && matchFail.history === 1, matchFail);
  await page.evaluate(() => { window.__detect.matchFail = false; window.__detect.matchDelay = 0; });

  /* ============ 3. 长模型名称：省略号 + title 全名 ============ */
  await openProbe();
  await page.evaluate(() => {
    window.__detect.names[0] = 'gpt-6.2-sol-20261218-long-context-experimental';
    window.__detect.names[1] = 'claude-opus-5.6-20261218-long-context';
    window.__detect.names[2] = 'gpt-6.3-astra-20261218-preview-build';
  });
  await selectTarget();
  await page.locator('.cr193-run-btn').click();
  await page.waitForSelector('.cr193-hero-name', { timeout: 15000 });
  await page.waitForTimeout(160);
  const ln = await page.evaluate(() => {
    const hero = document.querySelector('.cr193-hero-name');
    const nm = document.querySelector('.cr193-cand .cr193-nm');
    return {
      heroText: hero.textContent, heroTitle: hero.getAttribute('title'), heroClipped: hero.scrollWidth > hero.clientWidth,
      nmText: nm.textContent, nmTitle: nm.getAttribute('title'), nmClipped: nm.scrollWidth > nm.clientWidth,
      geoOk: (() => { const h = s => { const el = document.querySelector(s); return el ? Math.round(el.getBoundingClientRect().height) : null; }; return h('.cr193-cfg') === 100 && h('.cr193-res') === 226; })(),
    };
  });
  check('软件长名称：第一候选与候选行发生省略且 title 等于完整名称（悬浮显示全名），布局定高不变',
    ln.heroClipped && ln.heroTitle === ln.heroText && ln.heroText.includes('20261218-long-context-experimental') && ln.nmClipped && ln.nmTitle === ln.nmText && ln.nmText.includes('20261218-long-context') && ln.geoOk, ln);
  await shot(page, '03-longname-light-1440.png');
  await page.evaluate(() => { window.__detect.names[0] = 'gpt-6.2-sol'; window.__detect.names[1] = 'claude-opus-5.6'; window.__detect.names[2] = 'gpt-6.3-astra'; });

  /* ============ 4. 历史记录：20 条上限列表、锚定、UI-SCROLL-001、回看只读与退出 ============ */
  await openProbe();
  await page.evaluate(() => {
    const d = window.__detect; d.history = [];
    const sets = window.__promptSets; const mk = window.__mkSample; const make = window.__makeDetectReport;
    const base = Date.UTC(2026, 11, 30, 5, 0);
    for (let i = 0; i < 20; i++) {
      const ch = [0, 1, 2].map(k => ({ index: k, lang: sets[0][k].lang, prompt: sets[0][k].prompt, count: sets[0][k].count }));
      const okS = ch.map(c => mk(c, 'ok'));
      const scenario = i === 5 ? 'notmodel' : i === 9 ? 'one-failed' : 'done';
      const samples = i === 9 ? [okS[0], mk(ch[1], 'failed'), okS[2]] : okS;
      const state = i === 5 ? 'not_model' : i === 9 ? 'partial' : 'complete';
      const report = make({ providerId: i % 2 ? 'prv-openai' : 'prv-claude', modelId: i % 2 ? 'gpt-6.1-sol' : 'claude-sonnet-4', scenario }, samples, state, 20000 + i * 1000);
      if (i === 5) report.candidates = [];
      report.createdAt = base + i * 60000;
      d.history.push({ id: `mdt_seed-${i}`, createdAt: base + i * 60000, report: structuredClone(report) });
    }
    d.history.sort((a, b) => a.createdAt - b.createdAt);
    d.historyListDelay = 320;
  });
  await page.locator('.cr193-hist-btn').click();
  await page.waitForSelector('.cr193-hist-pop');
  await page.waitForSelector('.cr193-hist-loading, .cr193-hist-state');
  const loading = await page.evaluate(() => ({ text: document.querySelector('.cr193-hist-state')?.innerText || '', expanded: document.querySelector('.cr193-hist-btn')?.getAttribute('aria-expanded') }));
  check('打开历史记录：先显示加载中「正在加载检测历史…」，aria-expanded=true', loading.text.includes('正在加载检测历史') && loading.expanded === 'true', loading);
  await page.waitForSelector('.cr193-hist-row');
  await page.waitForTimeout(160);
  const list = await page.evaluate(() => {
    const pop = document.querySelector('.cr193-hist-pop');
    const btn = document.querySelector('.cr193-hist-btn').getBoundingClientRect();
    const b = pop.getBoundingClientRect();
    const rows = [...document.querySelectorAll('.cr193-hist-row')];
    return {
      count: rows.length,
      head: document.querySelector('.cr193-hist-pop .cr193-pop-head')?.innerText.replace(/\s+/g, ' '),
      first: rows[0]?.innerText.replace(/\s+/g, ' '),
      noModel: rows[14]?.innerText.replace(/\s+/g, ' '),
      partial: rows[10]?.innerText.replace(/\s+/g, ' '),
      firstNameTitle: rows[0]?.querySelector('.cr193-hist-name')?.getAttribute('title'),
      firstTargetTitle: rows[0]?.querySelector('.cr193-hist-target')?.getAttribute('title'),
      over: pop.scrollHeight - pop.clientHeight,
      w: Math.round(b.width), h: Math.round(b.height),
      a: { left: btn.left, right: btn.right, top: btn.top, bottom: btn.bottom },
      b: { left: b.left, right: b.right, top: b.top, bottom: b.bottom },
      vw: innerWidth, vh: innerHeight,
    };
  });
  check('历史浮层列出最近 20 条（时间倒序）：第一条为最新记录（gpt-6.2-sol 86% / 目标 OpenAI 中转 · gpt-6.1-sol / 3 / 3 · 用时 39.0s）；「不像语言模型回答」「仅排名」摘要正确',
    list.count === 20 && list.head.includes('检测历史 · 最近 20 次') && list.first.includes('gpt-6.2-sol') && list.first.includes('86%') && list.first.includes('OpenAI 中转 · gpt-6.1-sol') && list.first.includes('3 / 3 · 用时 39.0s') && list.noModel.includes('不像语言模型回答') && list.noModel.includes('3 / 3 · 用时 25.0s') && list.partial.includes('2 / 3 · 仅排名') && list.firstNameTitle === 'gpt-6.2-sol' && list.firstTargetTitle.includes('OpenAI 中转 · gpt-6.1-sol'), { head: list.head, first: list.first, noModel: list.noModel, partial: list.partial });
  check('历史浮层锚定按钮附近：下方 6px 优先/上方兜底、右缘对齐 ±2px、视口内夹取、宽 ≤392、高 ≤272',
    list.w <= 392 && list.h <= 272 && list.b.left >= 8 && list.b.right <= list.vw - 8 && list.b.top >= 8 && list.b.bottom <= list.vh - 8 &&
    ((list.b.top >= list.a.bottom && list.b.top - list.a.bottom <= 8) || (list.b.bottom <= list.a.top && list.a.top - list.b.bottom <= 8)) && Math.abs(list.b.right - list.a.right) <= 2, list);
  check('20 条历史使浮层真实溢出可滚动，且结果卡/页面定高不变', list.over > 0 && geoIs(await geo(), 100, 522), { over: list.over, geo: await geo() });
  await shot(page, '04-history-open-light-1440.png');
  // UI-SCROLL-001
  const sb0 = await page.evaluate(() => { const el = document.querySelector('.cr193-hist-pop'); return { active: el.classList.contains('scrollbar-active'), w: Math.round(el.getBoundingClientRect().width), color: getComputedStyle(el).scrollbarColor }; });
  await page.locator('.cr193-hist-pop').hover();
  await page.waitForTimeout(120);
  const sbH = await page.evaluate(() => ({ active: document.querySelector('.cr193-hist-pop').classList.contains('scrollbar-active'), color: getComputedStyle(document.querySelector('.cr193-hist-pop')).scrollbarColor }));
  check('UI-SCROLL-001 初始/悬停：历史浮层滑块透明且不唤醒', sb0.active === false && /rgba\(0, 0, 0, 0\)|transparent|auto/.test(sb0.color) && sbH.active === false, { sb0, sbH });
  await page.mouse.wheel(0, 150);
  await page.waitForTimeout(120);
  const sb1 = await page.evaluate(() => { const el = document.querySelector('.cr193-hist-pop'); const main = document.querySelector('.set-scroll:not([hidden])'); return { active: el.classList.contains('scrollbar-active'), top: el.scrollTop, w: Math.round(el.getBoundingClientRect().width), mainActive: main.classList.contains('scrollbar-active') }; });
  await shot(page, '05-history-scroll-active-1440.png');
  check('UI-SCROLL-001 滚动中：仅历史浮层显现滑块、不唤醒主滚动区、宽度不变', sb1.active === true && sb1.top > 0 && sb1.mainActive === false && sb1.w === sb0.w, sb1);
  await page.waitForTimeout(850);
  const sb2 = await page.evaluate(() => { const el = document.querySelector('.cr193-hist-pop'); return { active: el.classList.contains('scrollbar-active'), top: el.scrollTop }; });
  check('UI-SCROLL-001 停止 700ms 后：滑块隐藏且保留滚动位置', sb2.active === false && sb2.top === sb1.top && sb2.top > 0, sb2);
  await shot(page, '06-history-scroll-hidden-1440.png');
  await page.keyboard.press('Escape');
  await page.waitForTimeout(140);
  check('Esc 关闭历史浮层并恢复 aria-expanded=false', (await page.locator('.cr193-hist-pop').count()) === 0 && (await page.locator('.cr193-hist-btn').getAttribute('aria-expanded')) === 'false');

  // 外部点击关闭 / 按钮切换
  await page.locator('.cr193-hist-btn').click();
  await page.waitForSelector('.cr193-hist-row');
  await page.locator('.set-head h2').click();
  await page.waitForTimeout(140);
  check('外部点击关闭历史浮层', (await page.locator('.cr193-hist-pop').count()) === 0);

  // 回看「不像语言模型回答」记录（rows[14] 为 i=5）
  await page.evaluate(() => { window.__detect.historyListDelay = 0; });
  await page.locator('.cr193-hist-btn').click();
  await page.waitForSelector('.cr193-hist-row');
  await page.locator('.cr193-hist-row').nth(14).click();
  await page.waitForTimeout(240);
  const hvN = await page.evaluate(() => ({
    pop: document.querySelectorAll('.cr193-hist-pop').length,
    secMeta: document.querySelector('.cr193-sec-meta')?.textContent,
    note: document.querySelector('.cr193-res-head .set-caption')?.textContent,
    block: document.querySelector('.cr193-state-block')?.innerText.replace(/\s+/g, ' ') || '',
    retestButtons: [...document.querySelectorAll('.cr193-state-block .btn')].length,
    banner: document.querySelector('.cr193-res-banner')?.innerText.replace(/\s+/g, ' ') || '',
    bannerCls: document.querySelector('.cr193-res-banner')?.className || '',
    btnActive: document.querySelector('.cr193-hist-btn')?.classList.contains('active'),
    matchText: document.querySelector('.cr193-match-btn')?.textContent.trim(),
    matchDisabled: document.querySelector('.cr193-match-btn')?.disabled,
    matchTitle: document.querySelector('.cr193-match-btn')?.getAttribute('title'),
    selects: [...document.querySelectorAll('.cr193-cfg select')].map(s => s.value),
  }));
  check('点击「不像语言模型回答」历史：整次回显（状态块、有效样本 3 / 3 · 用时 25.0s、说明历史记录回看、信息条含目标与退出回看）；隐藏「换一组提示词并重测」；重新匹配在回看态只读禁用；检测目标下拉不变',
    hvN.pop === 0 && hvN.secMeta === '有效样本 3 / 3 · 用时 25.0s' && hvN.note === '历史记录回看' && hvN.block.includes('不像语言模型回答') && hvN.retestButtons === 0 && hvN.banner.includes('退出回看') && hvN.banner.includes('OpenAI 中转 · gpt-6.1-sol') && hvN.bannerCls.includes('cr193-res-banner--info') && hvN.btnActive === true && hvN.matchDisabled === true && hvN.matchTitle.includes('只读') && hvN.selects[0] === '' && hvN.selects[1] === '', hvN);
  check('回看态定高 100/180·130/226/522、无溢出', geoIs(await geo(), 100, 522), await geo());
  await shot(page, '07-history-view-notmodel-light-1440.png');

  // 回看态再次打开历史：当前记录高亮；选择部分排名记录（rows[10] 为 i=9，含失败题）
  await page.locator('.cr193-hist-btn').click();
  await page.waitForSelector('.cr193-hist-row');
  const activeRow = await page.evaluate(() => ({ n: document.querySelectorAll('.cr193-hist-row.active').length, text: document.querySelector('.cr193-hist-row.active')?.innerText.replace(/\s+/g, ' '), sel: document.querySelector('.cr193-hist-row.active')?.getAttribute('aria-selected') }));
  check('回看态打开历史：当前记录唯一高亮且 aria-selected=true', activeRow.n === 1 && activeRow.text.includes('不像语言模型回答') && activeRow.sel === 'true', activeRow);
  await page.locator('.cr193-hist-row').nth(10).click();
  await page.waitForTimeout(240);
  const hvP = await page.evaluate(() => ({
    secMeta: document.querySelector('.cr193-sec-meta')?.textContent,
    note: document.querySelector('.cr193-res-head .set-caption')?.textContent,
    badges: [...document.querySelectorAll('.cr193-chal .cr193-badge')].map(e => e.textContent.trim()),
    retryLinks: [...document.querySelectorAll('.cr193-chal .cr193-link')].filter(e => e.textContent.trim() === '重试').length,
    score: document.querySelector('.cr193-hero-score')?.innerText.replace(/\s+/g, ' '),
    pcCount: document.querySelectorAll('.cr193-cand .cr193-pc').length,
    rest: document.querySelector('.cr193-cand-rest')?.textContent || '',
    banner: document.querySelector('.cr193-res-banner')?.innerText.replace(/\s+/g, ' ') || '',
  }));
  check('回看部分排名记录：只读（失败题无重试链接）、置信度不可用、有效样本 2 / 3 · 仅排名、按相似度汇总、回看信息条',
    hvP.secMeta === '有效样本 2 / 3 · 仅排名' && hvP.note === '历史记录回看' && hvP.badges.includes('失败') && hvP.retryLinks === 0 && hvP.score.includes('置信度不可用') && hvP.pcCount === 0 && hvP.rest.includes('按相似度排在后面') && hvP.banner.includes('退出回看'), hvP);
  await shot(page, '08-history-view-partial-readonly-1440.png');

  // 退出回看 → 回到当前本次结果（无结果 → 待检测空态）
  await page.locator('.cr193-res-banner .cr193-link').click();
  await page.waitForTimeout(220);
  const exited = await page.evaluate(() => ({
    secMeta: document.querySelector('.cr193-sec-meta')?.textContent,
    note: document.querySelector('.cr193-res-head .set-caption')?.textContent,
    steps: document.querySelectorAll('.cr193-steps').length,
    banners: document.querySelectorAll('.cr193-res-banner').length,
    active: document.querySelector('.cr193-hist-btn')?.classList.contains('active'),
    histDisabled: document.querySelector('.cr193-hist-btn')?.disabled,
  }));
  check('退出回看：恢复回看前的待检测态（有效样本 0 / 3、尚未检测、三步说明、无信息条、历史按钮非激活）',
    exited.secMeta === '有效样本 0 / 3' && exited.note === '尚未检测' && exited.steps === 1 && exited.banners === 0 && exited.active === false && exited.histDisabled === false, exited);
  await shot(page, '09-exit-history-view-idle-1440.png');

  /* ============ 5. 历史读取失败/重试/空态/读取详情失败 ============ */
  await page.evaluate(() => { window.__detect.historyFailList = true; });
  await page.locator('.cr193-hist-btn').click();
  await page.waitForSelector('.cr193-hist-error[role="alert"]');
  const errState = await page.evaluate(() => ({ text: document.querySelector('.cr193-hist-error')?.innerText.replace(/\s+/g, ' '), rows: document.querySelectorAll('.cr193-hist-row').length }));
  check('历史读取失败：显示 role=alert「历史记录读取失败」+ 重试，不显示列表', errState.text.includes('历史记录读取失败') && errState.text.includes('重试') && errState.rows === 0, errState);
  await shot(page, '10-history-error-light-1440.png');
  await page.evaluate(() => { window.__detect.historyFailList = false; window.__detect.historyListDelay = 0; });
  await page.locator('.cr193-hist-error .cr193-link').click();
  await page.waitForSelector('.cr193-hist-row');
  check('历史读取失败点击「重试」后恢复 20 条列表', (await page.locator('.cr193-hist-row').count()) === 20);
  // 读取详情失败：toast、不进入回看
  await page.evaluate(() => { window.__detect.historyFailGet = true; });
  await page.locator('.cr193-hist-row').nth(0).click();
  await page.waitForTimeout(320);
  const getFail = await page.evaluate(() => ({ toast: document.body.innerText.includes('检测记录内容无法读取'), pop: document.querySelectorAll('.cr193-hist-pop').length, active: document.querySelector('.cr193-hist-btn')?.classList.contains('active') }));
  check('读取历史详情失败：提示错误、保持列表打开且不进入回看', getFail.toast && getFail.pop === 1 && getFail.active === false, getFail);
  await page.evaluate(() => { window.__detect.historyFailGet = false; });
  await closeHist();
  // 空态
  await page.evaluate(() => { window.__detect.history = []; });
  await page.locator('.cr193-hist-btn').click();
  await page.waitForSelector('.cr193-hist-state');
  const empty = await page.evaluate(() => document.querySelector('.cr193-hist-state')?.innerText.replace(/\s+/g, ' '));
  check('无历史记录：浮层显示「暂无检测记录」与「仅保留最近 20 次」说明，无列表行', empty.includes('暂无检测记录') && empty.includes('仅保留最近 20 次') && (await page.locator('.cr193-hist-row').count()) === 0, empty);
  await shot(page, '11-history-empty-light-1440.png');
  await page.locator('.cr193-hist-pop .cr193-pop-head .cr193-link').click();
  await page.waitForTimeout(140);
  check('历史浮层「收起历史记录」可关闭', (await page.locator('.cr193-hist-pop').count()) === 0);

  /* ============ 6. 单题失败重试：更新同一条历史记录；运行中历史按钮禁用 ============ */
  await openProbe();
  await page.evaluate(() => {
    const d = window.__detect;
    d.history = []; d.scenario = 'one-failed'; d.retryDelay = 380; d.retryGate = null;
    const gate = {}; gate.promise = new Promise((res) => { gate.resolve = res; });
    d.retryGate = gate; window.__retryGate = gate;
  });
  await selectTarget();
  await page.locator('.cr193-run-btn').click();
  await page.waitForFunction(() => document.querySelectorAll('.cr193-chal .cr193-badge--bad').length === 1 && !document.querySelector('.cr193-pending'), null, { timeout: 15000 });
  await page.waitForTimeout(160);
  const partial = await page.evaluate(() => ({
    secMeta: document.querySelector('.cr193-sec-meta')?.textContent,
    badges: [...document.querySelectorAll('.cr193-chal .cr193-badge')].map(e => e.textContent.trim()),
    retryLinks: [...document.querySelectorAll('.cr193-chal .cr193-link')].filter(e => e.textContent.trim() === '重试').length,
    score: document.querySelector('.cr193-hero-score')?.innerText.replace(/\s+/g, ' '),
    banner: document.querySelector('.cr193-res-banner')?.innerText.replace(/\s+/g, ' ') || '',
    history: window.__detect.history.map(h => ({ id: h.id, state: h.report.state, valid: h.report.validSamples, createdAt: h.createdAt, durationMs: h.report.durationMs })),
  }));
  check('单题失败（当前结果）：有效样本 2 / 3 · 仅排名、失败题带重试、证据不足告警保留、历史记录 1 条（partial / 2 有效）',
    partial.secMeta === '有效样本 2 / 3 · 仅排名' && partial.badges.join(',') === '有效,失败,有效' && partial.retryLinks === 1 && partial.score.includes('置信度不可用') && partial.banner.includes('证据不足') && partial.history.length === 1 && partial.history[0].state === 'partial' && partial.history[0].valid === 2, partial);
  // 点击第 2 题重试（gated）→ 运行中检查历史按钮禁用
  await page.locator('.cr193-chal .cr193-link', { hasText: '重试' }).click();
  await page.waitForFunction(() => !!document.querySelector('.cr193-pending'), null, { timeout: 8000 });
  const during = await page.evaluate(() => ({
    secMeta: document.querySelector('.cr193-sec-meta')?.textContent,
    histDisabled: document.querySelector('.cr193-hist-btn')?.disabled,
    matchText: document.querySelector('.cr193-match-btn')?.textContent.trim(),
    matchDisabled: document.querySelector('.cr193-match-btn')?.disabled,
    pendingHead: document.querySelector('.cr193-pending-head')?.innerText.replace(/\s+/g, ' '),
    note: document.querySelector('.cr193-res-head .set-caption')?.textContent,
  }));
  check('单题重试中：历史与重新匹配按钮均禁用、挑战区显示有效样本 2 / 3、结果说明「正在重试第 2 题…」', during.histDisabled === true && during.matchDisabled === true && during.matchText === '重新匹配' && during.secMeta === '有效样本 2 / 3' && during.pendingHead.includes('正在重试第 2 题') && during.note.includes('正在重试第 2 题'), during);
  await page.evaluate(() => window.__retryGate.resolve());
  await page.waitForFunction(() => !!document.querySelector('.cr193-hero-name') && document.querySelectorAll('.cr193-chal .cr193-badge--ok').length === 3 && !document.querySelector('.cr193-pending'), null, { timeout: 15000 });
  await page.waitForTimeout(160);
  const afterRetry = await page.evaluate(() => ({
    secMeta: document.querySelector('.cr193-sec-meta')?.textContent,
    score: document.querySelector('.cr193-hero-score')?.innerText.replace(/\s+/g, ' '),
    history: window.__detect.history.map(h => ({ id: h.id, state: h.report.state, valid: h.report.validSamples, createdAt: h.createdAt, durationMs: h.report.durationMs })),
    histDisabled: document.querySelector('.cr193-hist-btn')?.disabled,
  }));
  check('单题重试完成：有效样本 3 / 3 · 用时 27.6s、置信度 86%；历史仍为同一条记录（同 id/createdAt 不变，state=complete、valid=3、durationMs=27600）',
    afterRetry.secMeta === '有效样本 3 / 3 · 用时 27.6s' && afterRetry.score.includes('86%') && afterRetry.history.length === 1 && afterRetry.history[0].id === partial.history[0].id && afterRetry.history[0].createdAt === partial.history[0].createdAt && afterRetry.history[0].state === 'complete' && afterRetry.history[0].valid === 3 && afterRetry.history[0].durationMs === 27600 && afterRetry.histDisabled === false, { partial: partial.history, afterRetry });
  await shot(page, '12-retry-completed-light-1440.png');

  // 历史浮层里可见更新后的记录（1 条 complete）
  await page.locator('.cr193-hist-btn').click();
  await page.waitForSelector('.cr193-hist-row');
  const histAfterRetry = await page.evaluate(() => ({ n: document.querySelectorAll('.cr193-hist-row').length, first: document.querySelector('.cr193-hist-row')?.innerText.replace(/\s+/g, ' ') }));
  check('重试完成后历史浮层仍 1 条且为更新后的结果（86% / 用时 27.6s）', histAfterRetry.n === 1 && histAfterRetry.first.includes('gpt-6.2-sol') && histAfterRetry.first.includes('86%') && histAfterRetry.first.includes('3 / 3 · 用时 27.6s'), histAfterRetry);
  await closeHist();

  /* ============ 7. 深色主题与 390×844 ============ */
  await openProbe();
  await page.evaluate(() => { document.documentElement.dataset.theme = 'dark'; });
  await selectTarget();
  await page.locator('.cr193-run-btn').click();
  await page.waitForSelector('.cr193-hero-name', { timeout: 15000 });
  await page.locator('.cr193-hist-btn').click();
  await page.waitForSelector('.cr193-hist-row');
  const dark = await page.evaluate(() => ({
    theme: document.documentElement.dataset.theme,
    cfgBg: getComputedStyle(document.querySelector('.cr193-cfg')).backgroundColor,
    popBg: getComputedStyle(document.querySelector('.cr193-hist-pop')).backgroundColor,
    border: getComputedStyle(document.querySelector('.cr193-hist-pop')).borderColor,
    docX: document.documentElement.scrollWidth - document.documentElement.clientWidth,
  }));
  check('深色主题：卡片与历史浮层使用主题令牌（非白底）、无横向溢出', dark.theme === 'dark' && dark.cfgBg !== 'rgb(255, 255, 255)' && dark.popBg !== 'rgb(255, 255, 255)' && dark.docX === 0, dark);
  await shot(page, '13-history-open-dark-1440.png');
  await page.evaluate(() => { document.documentElement.dataset.theme = 'light'; });

  // 390×844
  const pageN = await newPage(390, 844, 'probe-390');
  await pageN.goto(baseUrl + 'settings/index.html?tab=probe', { waitUntil: 'load', timeout: 60000 });
  await pageN.waitForSelector('.cr193-page', { timeout: 30000 });
  await pageN.waitForTimeout(300);
  const narrow0 = await pageN.evaluate(() => {
    const h = s => { const el = document.querySelector(s); return el ? Math.round(el.getBoundingClientRect().height) : null; };
    const a = document.querySelector('.cr193-sec-title').getBoundingClientRect();
    const b = document.querySelector('.cr193-sec-tools').getBoundingClientRect();
    const overlap = !(a.right <= b.left || b.right <= a.left || a.bottom <= b.top || b.bottom <= a.top);
    const m = document.querySelector('dialog.set-modal').getBoundingClientRect();
    return { docX: document.documentElement.scrollWidth - document.documentElement.clientWidth, cols: getComputedStyle(document.querySelector('.cr193-chal-grid')).gridTemplateColumns.split(' ').filter(Boolean).length, overlap, modalW: Math.round(m.width), meta: document.querySelector('.cr193-sec-meta')?.textContent, histBtn: !!document.querySelector('.cr193-hist-btn'), nav: getComputedStyle(document.querySelector('.set-nav')).display };
  });
  check('390×844：无横向溢出、三题单列、左栏为既有顶部横向导航条、有效样本/用时与换词组换行不重叠、历史按钮可见',
    narrow0.docX === 0 && narrow0.cols === 1 && narrow0.overlap === false && narrow0.modalW <= 390 && narrow0.meta === '有效样本 0 / 3' && narrow0.histBtn && narrow0.nav === 'flex', narrow0);
  await shot(pageN, '14-idle-390-light.png');
  // 窄屏打开历史（先运行以生成 1 条）
  const selsN = pageN.locator('.cr193-cfg select');
  await selsN.nth(0).selectOption('prv-openai');
  await selsN.nth(1).selectOption('gpt-6.1-sol');
  await pageN.locator('.cr193-run-btn').click();
  await pageN.waitForSelector('.cr193-hero-name', { timeout: 15000 });
  await pageN.locator('.cr193-hist-btn').click();
  await pageN.waitForSelector('.cr193-hist-row');
  const narrowPop = await pageN.evaluate(() => {
    const b = document.querySelector('.cr193-hist-pop').getBoundingClientRect();
    return { left: b.left, right: b.right, top: b.top, bottom: b.bottom, w: Math.round(b.width), docX: document.documentElement.scrollWidth - document.documentElement.clientWidth };
  });
  check('390×844 历史浮层：留在视口内、宽 ≤374、无横向溢出', narrowPop.docX === 0 && narrowPop.left >= 0 && narrowPop.right <= 390 && narrowPop.top >= 0 && narrowPop.bottom <= 844 && narrowPop.w <= 374, narrowPop);
  await shot(pageN, '15-history-open-390-light.png');
  await pageN.close();

  /* ============ 8. 导航名称切换页头（独立页隔离） ============ */
  const pageNav = await browser.newPage({ viewport: { width: 1440, height: 900 } });
  pageNav.on('pageerror', e => navPageErrors.push('nav: ' + String(e)));
  pageNav.on('console', m => { if (m.type() === 'error') navPageErrors.push('nav console: ' + m.text()); });
  await pageNav.goto(baseUrl + 'settings/index.html?tab=probe', { waitUntil: 'load', timeout: 60000 });
  await pageNav.waitForSelector('.cr193-page', { timeout: 30000 });
  await pageNav.locator('.set-nav-btn[data-tab="general"]').click();
  await pageNav.waitForTimeout(600);
  const navSwitched = await pageNav.evaluate(() => ({
    title: document.querySelector('.set-head h2')?.textContent,
    active: document.querySelector('.set-nav-btn.active')?.textContent.trim(),
    sub: document.querySelector('.set-head-sub')?.textContent,
  }));
  check('点击左栏「通用设置」后页头标题与说明同步为新名称（通用设置）', navSwitched.title === '通用设置' && navSwitched.active === '通用设置' && navSwitched.sub.includes('用户信息'), navSwitched);
  await pageNav.screenshot({ path: path.join(shotDir, '16-nav-general-light-1440.png') });
  screenshots.push('16-nav-general-light-1440.png');
  await pageNav.close();

  check('主验证页 0 页面脚本异常', pageErrors.length === 0, pageErrors);

  const payload = {
    task: 'CR-226 软件隔离验证（FEAT-013 / STORY-023 名称 + FEAT-014 / STORY-247 模型检测；真实组件 + esbuild + Playwright/Edge + 合成 __ipc）',
    time: new Date().toISOString(),
    components: [
      'src/modules/settings/index.tsx（真实 SettingsCenter：左栏标签与页头）',
      'src/modules/settings/SettingsModelProbe.tsx + cr193-probe.css（经真实 SettingsCenter 渲染）',
      'scripts/cr201-model-harness/settings-harness.tsx（扩展 CR-226 历史记录合成 IPC：model_detect_history_list/get 与合成存储，模拟应用数据库最近 20 条）',
    ],
    ipc: 'window.__ipc 合成回执（model_detect_* / model_detect_history_* / provider_list / get_theme 等）；非真实 Tauri、SQLite、供应商或指纹库',
    boundary: 'UI-CR226-v1 软件侧组件与样式验证；原生 title 悬浮提示外观、真实 SQLite 迁移/重启持久化、真实 Tauri/WebView2 桌面与用户验收不在此验证范围内',
    passed: checks.length, failed: 0,
    pageErrors: pageErrors.length, pageErrorList: pageErrors,
    navPageErrors: navPageErrors.length, navPageErrorList: navPageErrors,
    checks, screenshots, screenshotsDir: 'docs/Test/screenshots/cr226-software/',
  };
  fs.writeFileSync(resultFile, JSON.stringify(payload, null, 2) + '\n', 'utf8');
  console.log(`PASS ${checks.length}/${checks.length} checks, 0 page errors, ${screenshots.length} screenshots; navPageErrors=${navPageErrors.length}`);
} catch (e) {
  const payload = {
    task: 'CR-226 软件隔离验证（失败记录）', time: new Date().toISOString(),
    passed: checks.length, failed: 1, error: String(e && e.stack || e),
    pageErrors: pageErrors.length, pageErrorList: pageErrors, navPageErrors: navPageErrors.length, navPageErrorList: navPageErrors,
    checks, screenshots,
  };
  fs.writeFileSync(resultFile, JSON.stringify(payload, null, 2) + '\n', 'utf8');
  console.error(String(e && e.stack || e));
  if (pageErrors.length) console.error('page errors:', pageErrors);
  process.exitCode = 1;
} finally {
  await browser.close();
  await new Promise(resolve => server.close(resolve));
}
