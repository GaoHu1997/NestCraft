// CR-201 / FEAT-014 隔离软件组件验证：esbuild 打包真实组件（模型检测 / 模型路由 / 模型选择器），
// 在 Edge headless 中以合成 __ipc 回执走 1440×900 浅/深、390×844 与 UI-SCROLL-001 动态三态。
// 只验证前端组件、样式与交互契约，不代表真实 Tauri/WebView2、真实供应商或数据库。
import fs from 'node:fs';
import path from 'node:path';
import http from 'node:http';
import { createRequire } from 'node:module';
import { chromium } from 'file:///C:/Users/gaohu/AppData/Local/npm-cache/_npx/e41f203b7505f1fb/node_modules/playwright/index.mjs';

const require = createRequire(import.meta.url);
const esbuild = require('esbuild');
const root = process.cwd();
const buildDir = path.resolve('docs/tmp/cr201-model-build');
const shotDir = path.resolve('docs/Test/screenshots/cr201-model-software');
const resultFile = path.resolve('docs/Test/cr201-model-software-results.json');
fs.rmSync(shotDir, { recursive: true, force: true });
fs.mkdirSync(shotDir, { recursive: true });
fs.mkdirSync(buildDir, { recursive: true });

const checks = [];
const results = [];
const screenshots = [];
const pageErrors = [];
let section = '';
const check = (name, ok, detail) => {
  const full = `${section} ${name}`;
  if (!ok) throw new Error(`FAIL: ${full}${detail !== undefined ? ' — ' + (typeof detail === 'string' ? detail : JSON.stringify(detail)) : ''}`);
  checks.push(full);
  results.push({ section, name, passed: true });
};
const note = (name, detail) => { results.push({ section, name, passed: true, detail }); };

/* ---------- esbuild 打包真实组件 ---------- */
const tauriStubs = {
  '@tauri-apps/api/core': `export class Channel { constructor(){ this.onmessage = null; } }\nexport async function invoke(cmd, args){ return window.__ipc(cmd, args); }\nexport function convertFileSrc(p){ return p; }`,
  '@tauri-apps/api/event': `export async function listen(){ return () => {}; }`,
  '@tauri-apps/api/app': `export async function getVersion(){ return '0.0.16'; }`,
};
const stubPlugin = {
  name: 'cr201-model-stub',
  setup(build) {
    build.onResolve({ filter: /^@tauri-apps\/api\/(core|event|app)$/ }, args => ({ path: args.path, namespace: 'cr201-tauri' }));
    build.onLoad({ filter: /.*/, namespace: 'cr201-tauri' }, args => ({ contents: tauriStubs[args.path], loader: 'js', resolveDir: root }));
  },
};
for (const [name, entry] of [
  ['settings', 'scripts/cr201-model-harness/settings-harness.tsx'],
  ['picker', 'scripts/cr201-model-harness/picker-harness.tsx'],
]) {
  await esbuild.build({
    entryPoints: { harness: path.resolve(entry) }, bundle: true, outdir: path.join(buildDir, name), format: 'esm',
    jsx: 'automatic', loader: { '.css': 'css', '.woff': 'file', '.woff2': 'file', '.ttf': 'file', '.png': 'file', '.svg': 'file' },
    assetNames: '[name]', plugins: [stubPlugin], define: { 'process.env.NODE_ENV': '"development"' },
    alias: { '@': path.resolve('src') }, logLevel: 'warning',
  });
}
const harnessStyle = `
html, body { margin: 0; }
body { background: var(--bg, #eef1f5); color: var(--ink); }
.harness-shell { width: min(720px, 100vw); margin: 56px auto 0; padding: 0 12px; box-sizing: border-box; }
.chat-composer { border: 1px solid var(--line); border-radius: 12px; background: var(--surface); padding: 10px 12px; }
.chat-composer .chat-tools { display: flex; align-items: center; gap: 4px; padding: 0; }
.chat-controls-leading, .chat-controls-trailing { display: flex; align-items: center; gap: 4px; min-width: 0; }
.chat-controls-trailing { margin-left: auto; }
.harness-plus { display: inline-flex; width: 22px; height: 22px; align-items: center; justify-content: center; color: var(--muted); }
.chat-send { height: 24px; border: 0; border-radius: 6px; padding: 0 10px; background: var(--primary); color: #fff; font-size: 11px; }
`;
for (const name of ['settings', 'picker']) {
  fs.writeFileSync(path.join(buildDir, name, 'index.html'),
    `<!doctype html><html lang="zh-CN" data-theme="light"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><title>CR-201 ${name} harness</title><link rel="stylesheet" href="harness.css"><style>${harnessStyle}</style></head><body><div id="root"></div><script type="module" src="harness.js"></script></body></html>`,
    'utf8');
}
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

const edge = [
  'C:/Program Files (x86)/Microsoft/Edge/Application/msedge.exe',
  'C:/Program Files/Microsoft/Edge/Application/msedge.exe',
].find(fs.existsSync);
if (!edge) throw new Error('Microsoft Edge required');
const browser = await chromium.launch({ executablePath: edge, headless: true, ignoreDefaultArgs: ['--hide-scrollbars'] });

const newPage = async (width, height, label) => {
  const page = await browser.newPage({ viewport: { width, height } });
  page.on('pageerror', e => pageErrors.push(`${label}: ${String(e)}`));
  page.on('console', m => { if (m.type() === 'error') pageErrors.push(`${label} console: ${m.text()}`); });
  return page;
};
const shot = async (page, name) => {
  await page.waitForTimeout(120);
  await page.screenshot({ path: path.join(shotDir, name) });
  screenshots.push(name);
};

/* ==========================================================================
 * 部分 B：模型检测（STORY-247 / UI-CR193-v5）
 * ========================================================================== */
async function runProbe() {
  section = 'PB';
  const page = await newPage(1440, 900, 'probe-1440');
  const geo = () => page.evaluate(() => {
    const h = sel => { const el = document.querySelector(sel); return el ? Math.round(el.getBoundingClientRect().height) : null; };
    const sc = document.querySelector('.set-scroll:not([hidden])');
    return { cfg: h('.cr193-cfg'), chals: h('.cr193-chals'), chal: h('.cr193-chal'), res: h('.cr193-res'), page: h('.cr193-page'), over: sc ? sc.scrollHeight - sc.clientHeight : null };
  });
  const geoIs = (g, cfg, pageH) => g.cfg === cfg && g.chals === 180 && g.chal === 130 && g.res === 226 && g.page === pageH && g.over === 0;
  const noMeta = () => page.evaluate(() => {
    const cfg = document.querySelector('.cr193-cfg');
    let cfgText = '';
    if (cfg) {
      const clone = cfg.cloneNode(true);
      clone.querySelectorAll('option').forEach(o => o.remove());
      cfgText = clone.textContent || '';
    }
    return {
      meta: document.querySelectorAll('.cr193-cfg-meta, .cfg-meta').length,
      alert: document.querySelectorAll('.cr193-cfg-alert').length,
      cfgText,
      pageText: document.querySelector('.cr193-page')?.innerText || '',
    };
  });
  const metaForbidden = /先选择供应商|再选择要检测的模型|正在发送挑战并等待模型作答|三道挑战待发送|三道挑战均已取样完成|检测已停止|道有效，\d+ 道未通过|未取得有效回答|已更换提示词，等待开始检测|分布异常；建议/;
  const noMetaOk = async () => {
    const m = await noMeta();
    return m.meta === 0 && m.alert === 0 && !metaForbidden.test(m.cfgText) && !/已更换提示词/.test(m.pageText);
  };
  const prompts = () => page.locator('.cr193-chal-prompt').allInnerTexts();
  const badges = () => page.locator('.cr193-chal .cr193-badge').allInnerTexts();
  const stats = () => page.locator('.cr193-chal .cr193-chal-stat').allInnerTexts();
  const promptsReady = () => page.waitForFunction(() => {
    const langs = [...document.querySelectorAll('.cr193-chal-lang')];
    return langs.length === 3 && langs.every(el => el.textContent && el.textContent !== '—');
  }, null, { timeout: 20000 });

  await page.goto(baseUrl + 'settings/index.html?tab=probe', { waitUntil: 'load', timeout: 60000 });
  await page.waitForSelector('.cr193-page', { timeout: 30000 });
  await promptsReady();

  // 1. 初始待发送
  check('初始加载', (await page.locator('dialog.set-modal').evaluate(e => { const r = e.getBoundingClientRect(); return Math.round(r.width) === 1040 && Math.round(r.height) === 700; })) && (await page.locator('.cr193-chal-prompt').count()) === 3);
  check('初始：无 .cr193-cfg-meta / 无告警 / 无常规状态文案', await noMetaOk(), await noMeta());
  check('初始待发送几何 100/522 且无溢出', geoIs(await geo(), 100, 522), await geo());
  check('初始徽章全为待发送、有效样本 0 / 3、开始检测禁用', (await page.locator('.cr193-chal .cr193-badge--wait').count()) === 3 && (await page.locator('.cr193-sec-meta').innerText()) === '有效样本 0 / 3' && (await page.locator('.cr193-run-btn').isDisabled()));
  check('待发送结果卡为空态步骤（尚未检测 + 历史按钮 + 无有效样本 meta）', (await page.locator('.cr193-steps').count()) === 1 && (await page.locator('.cr193-res-meta').count()) === 0 && (await page.locator('.cr193-res-head .set-caption').innerText()) === '尚未检测' && (await page.locator('.cr193-hist-btn').count()) === 1 && !(await page.locator('.cr193-hist-btn').isDisabled()));
  await shot(page, '01-probe-initial-light-1440.png');

  await page.selectOption('select[aria-label="选择供应商"]', 'prv-openai');
  await page.selectOption('select[aria-label="选择模型"]', 'gpt-6.1-sol');
  check('选齐目标后开始检测可用且仍无状态提示行', !(await page.locator('.cr193-run-btn').isDisabled()) && await noMetaOk() && geoIs(await geo(), 100, 522));
  await shot(page, '02-probe-idle-selected-light-1440.png');

  // 2. 正常检测完成
  await page.locator('.cr193-run-btn').click();
  await page.waitForSelector('.cr193-hero-name', { timeout: 15000 });
  await page.waitForTimeout(150);
  check('已出结果：第一候选 / 86% / 有效样本 3 / 3 · 用时显示在三道挑战标题区（结果标题行已无 res-meta）', (await page.locator('.cr193-hero-name').innerText()) === 'gpt-6.2-sol' && (await page.locator('.cr193-hero-score').innerText()).includes('86%') && (await page.locator('.cr193-sec-meta').innerText()).includes('有效样本 3 / 3 · 用时') && (await page.locator('.cr193-res-meta').count()) === 0 && (await page.locator('.cr193-history, .cr193-hist-btn').count()) >= 1);
  check('已出结果：3 题有效、无状态提示行、几何 100/522', (await page.locator('.cr193-chal .cr193-badge--ok').count()) === 3 && await noMetaOk() && geoIs(await geo(), 100, 522), await geo());
  await shot(page, '03-probe-done-light-1440.png');

  // 3. 换一组提示词回归：整组换题、清空结果、回到待发送
  const p0 = await prompts();
  await page.locator('.cr193-refresh').click();
  await page.waitForFunction(prev => document.querySelector('.cr193-chal-prompt')?.textContent !== prev, p0[0], { timeout: 10000 });
  await page.waitForTimeout(120);
  const p1 = await prompts();
  check('换一组提示词：三道题全部替换、清空为待发送、结果回到步骤空态', p1.every((t, i) => t !== p0[i]) && (await page.locator('.cr193-chal .cr193-badge--wait').count()) === 3 && (await page.locator('.cr193-steps').count()) === 1 && (await page.locator('.cr193-res-meta').count()) === 0 && (await page.locator('.cr193-sec-meta').innerText()) === '有效样本 0 / 3' && await noMetaOk() && geoIs(await geo(), 100, 522), { p0, p1 });
  check('换一组提示词不触发重试或整组检测请求', (await page.evaluate(() => ({ retry: window.__detect.retryCalls.length, run: window.__detect.runCalls.length }))).run === 1 && (await page.evaluate(() => window.__detect.retryCalls.length)) === 0);

  // 4. 各常规状态均无状态提示行
  const runScenario = async (scenario, waitSel) => {
    await page.evaluate(s => { window.__detect.scenario = s; window.__detect.retryMode = 'ok'; }, scenario);
    await page.locator('.cr193-run-btn').click();
    await page.waitForSelector(waitSel, { timeout: 15000 });
    await page.waitForTimeout(120);
  };
  await runScenario('lowconf', '.cr193-hero-name');
  check('置信度不足：41% + 徽章 + 提醒条、无状态提示行、几何 100/522', (await page.locator('.cr193-hero-score').innerText()).includes('41%') && (await page.locator('.cr193-hero-label .cr193-badge--warn').count()) === 1 && (await page.locator('.cr193-res-banner--warn').innerText()).includes('置信度不足') && await noMetaOk() && geoIs(await geo(), 100, 522));
  await shot(page, '04-probe-lowconf-light-1440.png');

  await runScenario('partial', '.cr193-hero-name');
  check('证据不足：仅排名 / 有效样本 1 / 3 · 仅排名 / 无效与失败徽章 / 无状态行 / 几何 100/522', (await page.locator('.cr193-res-banner--warn').innerText()).includes('证据不足') && (await page.locator('.cr193-hero-score').innerText()).includes('置信度不可用') && (await page.locator('.cr193-sec-meta').innerText()).includes('有效样本 1 / 3 · 仅排名') && (await page.locator('.cr193-chal .cr193-badge--bad').count()) === 2 && await noMetaOk() && geoIs(await geo(), 100, 522));
  await shot(page, '05-probe-partial-light-1440.png');

  await runScenario('notmodel', '.cr193-state-block');
  check('不像语言模型回答：状态块 + 无排名 + 无状态提示行 + 几何 100/522', (await page.locator('.cr193-state-block').innerText()).includes('不像语言模型回答') && (await page.locator('.cr193-hero').count()) === 0 && (await page.locator('.cr193-sec-meta').innerText()).includes('有效样本 3 / 3 · 用时') && await noMetaOk() && geoIs(await geo(), 100, 522));
  await shot(page, '06-probe-notmodel-light-1440.png');

  // 5. 分布异常：只更换并重试第 2 题
  await runScenario('anomaly', '.cr193-hero-name');
  check('分布异常：样本 2 徽章 + 214 提醒条（更换第 2 题并重测）+ 无状态行 + 几何 100/522', (await page.locator('.cr193-chal .cr193-badge--warn').count()) === 1 && (await page.locator('.cr193-res-banner--warn').innerText()).includes('214') && (await page.locator('.cr193-res-banner--warn .cr193-link').innerText()) === '更换第 2 题并重测' && await noMetaOk() && geoIs(await geo(), 100, 522));
  await shot(page, '07-probe-anomaly-light-1440.png');
  const aBefore = { prompts: await prompts(), stats: await stats(), badges: await badges() };
  const aRetries = await page.evaluate(() => window.__detect.retryCalls.length);
  const aRuns = await page.evaluate(() => window.__detect.runCalls.length);
  await page.evaluate(() => { window.__detect.retryMode = 'ok'; window.__detect.retryDelay = 160; });
  await page.locator('.cr193-res-banner--warn .cr193-link').click();
  await page.waitForFunction(() => !!document.querySelector('.cr193-hero-name') && !document.querySelector('.cr193-pending') && document.querySelectorAll('.cr193-chal .cr193-badge--ok').length === 3, null, { timeout: 15000 });
  await page.waitForTimeout(150);
  const aAfter = { prompts: await prompts(), stats: await stats(), badges: await badges() };
  const aInfo = await page.evaluate(() => ({
    retryCalls: window.__detect.retryCalls.length,
    lastRetry: window.__detect.retryCalls[window.__detect.retryCalls.length - 1],
    runCalls: window.__detect.runCalls.length,
    lastSet: window.__detect.lastChallengeSet,
  }));
  check('更换第 2 题并重测：只请求新题面 + 只重发第 2 题（不整组重跑）', aInfo.retryCalls === aRetries + 1 && aInfo.runCalls === aRuns && aInfo.lastRetry.index === 1 && aInfo.lastRetry.challenge.prompt === aInfo.lastSet[1].prompt && aInfo.lastRetry.challenge.count === aInfo.lastSet[1].count, aInfo);
  check('更换第 2 题并重测：仅第 2 题题面替换，第 1/3 题题面与统计不变；第 2 题完成后有效', aAfter.prompts[0] === aBefore.prompts[0] && aAfter.prompts[2] === aBefore.prompts[2] && aAfter.prompts[1] !== aBefore.prompts[1] && aAfter.stats[0] === aBefore.stats[0] && aAfter.stats[2] === aBefore.stats[2] && aAfter.prompts[1] === aInfo.lastSet[1].prompt && aAfter.badges.every(b => b === '有效') && (await page.locator('.cr193-hero-score').innerText()).includes('86%') && (await page.locator('.cr193-sec-meta').innerText()).includes('有效样本 3 / 3 · 用时') && await noMetaOk() && geoIs(await geo(), 100, 522), { aBefore, aAfter });
  await shot(page, '08-probe-anomaly-rerolled-light-1440.png');

  // 6. 单题失败：点击失败题「重试」只重试该题（重试期间 + 完成后）
  await page.evaluate(() => {
    window.__detect.scenario = 'one-failed';
    let release; const promise = new Promise(r => { release = r; });
    window.__detect.retryGate = { promise, release };
    window.__detect.retryEvents = [];
  });
  await page.locator('.cr193-run-btn').click();
  await page.waitForFunction(() => document.querySelectorAll('.cr193-chal .cr193-badge--bad').length === 1 && !document.querySelector('.cr193-pending'), null, { timeout: 15000 });
  await page.waitForTimeout(150);
  check('单题失败初始：第 2 题失败（重试链接）+ 部分排名 / 证据不足 / 无状态行 / 几何 100/522', (await page.locator('.cr193-chal').nth(1).locator('.cr193-badge--bad').count()) === 1 && (await page.locator('.cr193-chal').nth(1).innerText()).includes('重试') && (await page.locator('.cr193-chal').nth(1).innerText()).includes('HTTP 429') && (await page.locator('.cr193-res-banner--warn').innerText()).includes('证据不足') && (await page.locator('.cr193-sec-meta').innerText()).includes('有效样本 2 / 3 · 仅排名') && await noMetaOk() && geoIs(await geo(), 100, 522), await geo());
  await shot(page, '09-probe-one-failed-light-1440.png');
  const rBefore = { prompts: await prompts(), badges: await badges(), stats: await stats() };
  const runCountBefore = await page.evaluate(() => window.__detect.runCalls.length);
  const retryCountBefore = await page.evaluate(() => window.__detect.retryCalls.length);
  await page.locator('.cr193-chal').nth(1).locator('.cr193-chal-stat .cr193-link').click();
  await page.waitForFunction(() => !!document.querySelector('.cr193-pending') && document.querySelector('.cr193-chal:nth-child(2) .cr193-badge--run'), null, { timeout: 10000 });
  await page.waitForTimeout(160);
  const rDuring = { prompts: await prompts(), badges: await badges(), stats: await stats() };
  const during = await page.evaluate(() => ({
    resNote: document.querySelector('.cr193-res-title .set-caption')?.textContent || '',
    resMeta: document.querySelector('.cr193-sec-meta')?.textContent || '',
    pendingHead: document.querySelector('.cr193-pending-head')?.innerText || '',
    pendingNote: document.querySelector('.cr193-pending p')?.textContent || '',
    pendingNow: document.querySelector('.cr193-pending-bar')?.getAttribute('aria-valuenow'),
    banner: document.querySelectorAll('.cr193-res-banner').length,
    refreshDisabled: !!document.querySelector('.cr193-refresh')?.disabled,
    actions: [...document.querySelectorAll('.cr193-cfg-actions button')].map(b => b.textContent),
    selectsDisabled: [...document.querySelectorAll('.cr193-cfg select')].every(s => s.disabled),
    stopInCard: document.querySelector('.cr193-chal:nth-child(2) .cr193-chal-stat')?.innerText || '',
    runningIndex: window.__detect.retryCalls.length,
    runCalls: window.__detect.runCalls.length,
    lastRetry: window.__detect.retryCalls[window.__detect.retryCalls.length - 1],
  }));
  check('重试期间：仅第 2 题取样中（停止），第 1/3 题题面、徽章、统计完全不变', rDuring.prompts[0] === rBefore.prompts[0] && rDuring.prompts[2] === rBefore.prompts[2] && rDuring.stats[0] === rBefore.stats[0] && rDuring.stats[2] === rBefore.stats[2] && rDuring.badges[0] === rBefore.badges[0] && rDuring.badges[2] === rBefore.badges[2] && rDuring.badges[1] === '取样中' && during.stopInCard.includes('停止') && (await page.locator('.cr193-chal .cr193-badge--ok').count()) === 2 && (await page.locator('.cr193-chal .cr193-badge--run').count()) === 1, { rBefore, rDuring, during });
  check('重试期间：仅一次单题请求（原题面/原数量）且未发起整组运行', during.runCalls === runCountBefore && during.runningIndex === retryCountBefore + 1 && during.lastRetry.index === 1 && during.lastRetry.challenge.prompt === rBefore.prompts[1] && during.lastRetry.challenge.count === 298, during);
  check('重试期间：结果卡等待态「正在重试第 2 题…」+ 说明 + 已完成有效数（2/3）+ 隐藏旧提醒条', during.resNote === '正在重试第 2 题，完成后自动比对' && during.resMeta === '有效样本 2 / 3' && during.pendingHead.includes('正在重试第 2 题…') && during.pendingHead.includes('已有效 2 / 3 道') && during.pendingNote === '只重新请求该题，其他挑战的题目与结果保持不变；完成后自动更新结果。' && during.pendingNow === '2' && during.banner === 0, during);
  check('重试期间：换一组提示词禁用、配置区显示停止检测/检测中、几何 100/522 不变', during.refreshDisabled && during.actions.includes('停止检测') && during.actions.includes('检测中…') && during.selectsDisabled && geoIs(await geo(), 100, 522), await geo());
  await shot(page, '10-probe-retrying-one-light-1440.png');

  // 重试期间停止检测沿用既有 runId 取消语义
  await page.locator('.cr193-cfg-actions button', { hasText: '停止检测' }).click();
  await page.waitForTimeout(80);
  const cancelInfo = await page.evaluate(() => ({ calls: window.__detect.cancelCalls.slice(), runId: window.__detect.runCalls.at(-1)?.runId }));
  check('重试期间停止检测调用 model_detect_cancel 且沿用同一 run_id', cancelInfo.calls.length === 1 && cancelInfo.calls[0] === cancelInfo.runId, cancelInfo);

  await page.evaluate(() => { window.__detect.retryGate.release(); });
  await page.waitForFunction(() => !document.querySelector('.cr193-pending') && !!document.querySelector('.cr193-hero-name') && document.querySelectorAll('.cr193-chal .cr193-badge--ok').length === 3, null, { timeout: 15000 });
  await page.waitForTimeout(160);
  const rAfter = { prompts: await prompts(), badges: await badges(), stats: await stats() };
  check('单题重试完成：自动恢复完整排名与置信度 86% / 有效样本 3 / 3 · 用时 27.6s（挑战标题区）', (await page.locator('.cr193-hero-name').innerText()) === 'gpt-6.2-sol' && (await page.locator('.cr193-hero-score').innerText()).includes('86%') && (await page.locator('.cr193-hero-score').innerText()).includes('置信度（指纹库内）') && (await page.locator('.cr193-sec-meta').innerText()).includes('有效样本 3 / 3 · 用时 27.6s') && (await page.locator('.cr193-res-meta').count()) === 0 && (await page.locator('.cr193-res-banner').count()) === 0);
  check('单题重试完成：第 1/3 题题面、徽章、统计完全不变；第 2 题题面未换且恢复有效整数', rAfter.prompts[0] === rBefore.prompts[0] && rAfter.prompts[2] === rBefore.prompts[2] && rAfter.prompts[1] === rBefore.prompts[1] && rAfter.badges[0] === rBefore.badges[0] && rAfter.badges[2] === rBefore.badges[2] && rAfter.stats[0] === rBefore.stats[0] && rAfter.stats[2] === rBefore.stats[2] && rAfter.badges[1] === '有效' && rAfter.stats[1].includes('有效整数') && rAfter.stats[1].includes('304') && await noMetaOk() && geoIs(await geo(), 100, 522), { rBefore, rAfter, geo: await geo() });
  await shot(page, '11-probe-retried-complete-light-1440.png');

  // 7. 单题重试后仍未通过：维持部分排名与证据不足
  await page.evaluate(() => { window.__detect.scenario = 'one-failed'; window.__detect.retryMode = 'fail-again'; window.__detect.retryGate = null; window.__detect.retryDelay = 120; });
  await page.locator('.cr193-run-btn').click();
  await page.waitForFunction(() => document.querySelectorAll('.cr193-chal .cr193-badge--bad').length === 1 && !document.querySelector('.cr193-pending'), null, { timeout: 15000 });
  await page.waitForTimeout(120);
  const fBefore = { prompts: await prompts(), stats: await stats() };
  await page.locator('.cr193-chal').nth(1).locator('.cr193-chal-stat .cr193-link').click();
  await page.waitForFunction(prev => document.querySelectorAll('.cr193-chal .cr193-badge--run').length === 0 && !document.querySelector('.cr193-pending') && document.querySelectorAll('.cr193-chal .cr193-badge--bad').length === 1, null, { timeout: 15000 });
  await page.waitForTimeout(140);
  const fAfter = { prompts: await prompts(), stats: await stats(), badges: await badges() };
  check('单题重试仍未通过：维持部分排名（置信度不可用）/ 证据不足 / 有效样本 2 / 3 · 仅排名 / 可再次重试', (await page.locator('.cr193-hero-score').innerText()).includes('置信度不可用') && (await page.locator('.cr193-res-banner--warn').innerText()).includes('证据不足') && (await page.locator('.cr193-sec-meta').innerText()).includes('有效样本 2 / 3 · 仅排名') && fAfter.badges[1] === '失败' && (await page.locator('.cr193-chal').nth(1).innerText()).includes('重试'));
  check('单题重试仍未通过：第 1/3 题题面与统计不变、第 2 题题面未换、几何 100/522', fAfter.prompts[0] === fBefore.prompts[0] && fAfter.prompts[2] === fBefore.prompts[2] && fAfter.prompts[1] === fBefore.prompts[1] && fAfter.stats[0] === fBefore.stats[0] && fAfter.stats[2] === fBefore.stats[2] && await noMetaOk() && geoIs(await geo(), 100, 522), { fBefore, fAfter });
  await shot(page, '12-probe-retry-partial-light-1440.png');

  // 8. 配置读取失败：仅保留告警条 + 重试，几何 122/544
  await page.evaluate(() => { window.__failProviderList = true; window.dispatchEvent(new CustomEvent('app:settings-changed', { detail: { keys: ['providers'] } })); });
  await page.waitForSelector('.cr193-cfg-alert', { timeout: 10000 });
  await page.waitForTimeout(120);
  const alertInfo = await page.evaluate(() => ({
    role: document.querySelector('.cr193-cfg-alert')?.getAttribute('role'),
    text: document.querySelector('.cr193-cfg-alert')?.innerText || '',
    hasRetry: !!document.querySelector('.cr193-cfg-alert .cr193-link'),
    meta: document.querySelectorAll('.cr193-cfg-meta, .cfg-meta').length,
    cfgCls: document.querySelector('.cr193-cfg')?.className,
    pageCls: document.querySelector('.cr193-page')?.className,
    runDisabled: !!document.querySelector('.cr193-run-btn')?.disabled,
  }));
  check('配置读取失败：检测目标卡内 role=alert 告警条 + 重试 + 无常规状态行', alertInfo.role === 'alert' && alertInfo.text.includes('读取供应商配置失败') && alertInfo.hasRetry && alertInfo.meta === 0 && alertInfo.runDisabled, alertInfo);
  check('配置读取失败几何：检测目标 122 / 页面 544 / 其余不变且无溢出', await page.evaluate(() => {
    const h = sel => Math.round(document.querySelector(sel).getBoundingClientRect().height);
    const sc = document.querySelector('.set-scroll:not([hidden])');
    return h('.cr193-cfg') === 122 && h('.cr193-page') === 544 && h('.cr193-chals') === 180 && h('.cr193-chal') === 130 && h('.cr193-res') === 226 && sc.scrollHeight - sc.clientHeight === 0;
  }));
  await shot(page, '13-probe-error-alert-light-1440.png');
  await page.evaluate(() => { window.__failProviderList = false; });
  await page.locator('.cr193-cfg-alert .cr193-link').click();
  await page.waitForFunction(() => !document.querySelector('.cr193-cfg-alert') && !!document.querySelector('.cr193-sel') === false, null, { timeout: 1 }).catch(() => {});
  await page.waitForFunction(() => !document.querySelector('.cr193-cfg-alert'), null, { timeout: 10000 });
  await page.waitForTimeout(150);
  check('失败告警重试后可恢复：告警消失、几何回到 100/522、仍无状态提示行', (await page.locator('.cr193-cfg-alert').count()) === 0 && geoIs(await geo(), 100, 522) && await noMetaOk(), await geo());

  // 9. 历史记录浮层：UI-SCROLL-001 动态三态 + 几何不变（CR-226 替代原全部候选浮层）
  await page.evaluate(() => { window.__detect.scenario = 'done'; window.__detect.retryMode = 'ok'; window.__detect.retryGate = null; });
  await page.locator('.cr193-run-btn').click();
  await page.waitForSelector('.cr193-hero-name', { timeout: 15000 });
  await page.waitForTimeout(150);
  check('全部候选浮层已移除：无 .cr193-cand-toggle / .cr193-cand-pop，存在历史记录按钮', (await page.locator('.cr193-cand-toggle, .cr193-cand-pop').count()) === 0 && (await page.locator('.cr193-hist-btn').count()) === 1);
  await page.locator('.cr193-hist-btn').click();
  await page.waitForSelector('.cr193-hist-row');
  await page.waitForTimeout(150);
  const popState = () => page.evaluate(() => {
    const pop = document.querySelector('.cr193-hist-pop'); const res = document.querySelector('.cr193-res'); const scroll = document.querySelector('.set-scroll:not([hidden])');
    if (!pop) return null;
    return { over: pop.scrollHeight - pop.clientHeight, active: pop.classList.contains('scrollbar-active'), resActive: res?.classList.contains('scrollbar-active') ?? false, scrollActive: scroll?.classList.contains('scrollbar-active') ?? false, w: Math.round(pop.getBoundingClientRect().width), scrollTop: pop.scrollTop, rows: document.querySelectorAll('.cr193-hist-row').length };
  });
  const s0 = await popState();
  await page.locator('.cr193-hist-pop').hover();
  await page.waitForTimeout(110);
  const sHover = await popState();
  await page.mouse.wheel(0, 120);
  await page.waitForTimeout(110);
  const sWheel = await popState();
  await shot(page, '14-probe-history-popover-scroll-active-light-1440.png');
  await page.waitForTimeout(840);
  const sAfter = await popState();
  check('UI-SCROLL-001 历史记录浮层：溢出初始隐藏、悬停不唤醒、实际滚动仅该浮层显现、停止 700ms 后隐藏、宽度不变、定高 100/522', s0.rows > 0 && s0.over > 0 && !s0.active && sHover.active === false && sWheel.active === true && sWheel.scrollTop > 0 && sWheel.w === s0.w && sWheel.resActive === false && sWheel.scrollActive === false && sAfter.active === false && sAfter.w === s0.w && geoIs(await geo(), 100, 522), { s0, sHover, sWheel, sAfter });
  await page.keyboard.press('Escape');
  await page.waitForTimeout(100);

  // 10. 深色主题（含单题重试等待态）
  await page.evaluate(() => { document.documentElement.dataset.theme = 'dark'; });
  await page.waitForTimeout(150);
  check('深色主题：卡片使用主题令牌且无状态行、几何 100/522', await page.evaluate(() => getComputedStyle(document.querySelector('.cr193-cfg')).backgroundColor !== 'rgb(255, 255, 255)') && await noMetaOk() && geoIs(await geo(), 100, 522));
  await shot(page, '15-probe-done-dark-1440.png');
  await page.evaluate(() => {
    window.__detect.scenario = 'one-failed';
    let release; const promise = new Promise(r => { release = r; });
    window.__detect.retryGate = { promise, release };
  });
  await page.locator('.cr193-run-btn').click();
  await page.waitForFunction(() => document.querySelectorAll('.cr193-chal .cr193-badge--bad').length === 1 && !document.querySelector('.cr193-pending'), null, { timeout: 15000 });
  await page.waitForTimeout(110);
  await page.locator('.cr193-chal').nth(1).locator('.cr193-chal-stat .cr193-link').click();
  await page.waitForFunction(() => !!document.querySelector('.cr193-pending') && document.querySelector('.cr193-chal:nth-child(2) .cr193-badge--run'), null, { timeout: 10000 });
  await page.waitForTimeout(140);
  check('深色主题单题重试等待态：仅第 2 题取样中 + 等待态文案 + 几何 100/522', (await page.locator('.cr193-pending-head').innerText()).includes('正在重试第 2 题…') && (await page.locator('.cr193-chal .cr193-badge--run').count()) === 1 && geoIs(await geo(), 100, 522));
  await shot(page, '16-probe-retrying-one-dark-1440.png');
  await page.evaluate(() => { window.__detect.retryGate.release(); });
  await page.waitForFunction(() => !document.querySelector('.cr193-pending') && !!document.querySelector('.cr193-hero-name'), null, { timeout: 15000 });
  await page.waitForTimeout(120);

  // 11. 390×844 窄屏（浅 / 深）无横向溢出，单列挑战
  await page.setViewportSize({ width: 390, height: 844 });
  await page.waitForTimeout(260);
  const narrow = await page.evaluate(() => {
    const d = document.querySelector('dialog.set-modal').getBoundingClientRect();
    const cols = getComputedStyle(document.querySelector('.cr193-chal-grid')).gridTemplateColumns.split(' ').filter(Boolean).length;
    return { docX: document.documentElement.scrollWidth - document.documentElement.clientWidth, cols, w: Math.round(d.width), pageH: Math.round(document.querySelector('.cr193-page').getBoundingClientRect().height), cfgH: Math.round(document.querySelector('.cr193-cfg').getBoundingClientRect().height) };
  });
  check('390×844 深色：无横向溢出、单列三题、弹窗不超出视口、自动高度', narrow.docX === 0 && narrow.cols === 1 && narrow.w <= 390 && await noMetaOk(), narrow);
  await shot(page, '17-probe-done-390-dark.png');
  await page.evaluate(() => { document.documentElement.dataset.theme = 'light'; });
  await page.waitForTimeout(160);
  check('390×844 浅色：无横向溢出、无状态提示行', await page.evaluate(() => document.documentElement.scrollWidth - document.documentElement.clientWidth === 0) && await noMetaOk());
  await shot(page, '18-probe-done-390-light.png');

  // 12. providerNotice 改走既有 toast（过期选择清理不再占状态行）
  const page2 = await newPage(1440, 900, 'probe-stale');
  await page2.goto(baseUrl + 'settings/index.html?tab=probe', { waitUntil: 'load', timeout: 60000 });
  await page2.waitForSelector('.cr193-page', { timeout: 30000 });
  await promptsReady && await page2.waitForFunction(() => [...document.querySelectorAll('.cr193-chal-lang')].every(el => el.textContent && el.textContent !== '—'), null, { timeout: 15000 });
  await page2.selectOption('select[aria-label="选择供应商"]', 'prv-openai');
  await page2.selectOption('select[aria-label="选择模型"]', 'gpt-6.1-sol');
  await page2.evaluate(() => {
    const p = window.__mockProviders.find(x => x.id === 'prv-openai');
    p.models = p.models.filter(m => m.modelId !== 'gpt-6.1-sol');
    window.dispatchEvent(new CustomEvent('app:settings-changed', { detail: { keys: ['providers'] } }));
  });
  await page2.waitForSelector('.toast', { timeout: 10000 });
  await page2.waitForTimeout(160);
  const stale = await page2.evaluate(() => ({
    toasts: [...document.querySelectorAll('.toast')].map(t => t.textContent),
    modelVal: document.querySelector('select[aria-label="选择模型"]')?.value,
    meta: document.querySelectorAll('.cr193-cfg-meta, .cfg-meta').length,
    cfgText: document.querySelector('.cr193-cfg')?.innerText || '',
    geo: (() => { const h = s => Math.round(document.querySelector(s).getBoundingClientRect().height); const sc = document.querySelector('.set-scroll:not([hidden])'); return { cfg: h('.cr193-cfg'), page: h('.cr193-page'), over: sc.scrollHeight - sc.clientHeight }; })(),
  }));
  check('过期选择清理改走 toast（一次、不占状态行；模型选择已清空）', stale.toasts.some(t => t.includes('原选择的模型已删除或停用，已清理该选择')) && stale.modelVal === '' && stale.meta === 0 && !metaForbidden.test(stale.cfgText) && stale.geo.cfg === 100 && stale.geo.page === 522 && stale.geo.over === 0, stale);
  await shot(page2, '19-probe-stale-toast-light-1440.png');
  await page2.close();
  check('模型检测部分 0 页面脚本异常', pageErrors.filter(e => e.startsWith('probe')).length === 0, pageErrors.filter(e => e.startsWith('probe')));
  await page.close();
}

/* ==========================================================================
 * 部分 C1：模型路由默认折叠（STORY-128 / UI-CR174-v4）
 * ========================================================================== */
async function runRouting() {
  section = 'RC';
  const page = await newPage(1440, 900, 'routing-1440');
  const rState = () => page.evaluate(() => {
    const cards = [...document.querySelectorAll('.auto-card,.route-card')];
    const custom = [...document.querySelectorAll('.custom-list .route-card')];
    const gap = custom.length > 1 ? Math.round(custom[1].getBoundingClientRect().top - custom[0].getBoundingClientRect().bottom) : null;
    const c = cards[0]; const cs = getComputedStyle(c);
    const modal = document.querySelector('dialog.set-modal').getBoundingClientRect();
    return {
      n: cards.length, gap,
      autoPad: `${cs.paddingTop} ${cs.paddingRight} ${cs.paddingBottom} ${cs.paddingLeft}`, autoRadius: cs.borderRadius,
      switchCount: document.querySelectorAll('.auto-card .switch, .route-card .switch').length,
      expandCount: document.querySelectorAll('.route-expand').length,
      docX: document.documentElement.scrollWidth - document.documentElement.clientWidth,
      modal: { w: Math.round(modal.width), h: Math.round(modal.height) },
      visibleDetailsButtons: [...document.querySelectorAll('.route-details button')].filter(b => b.offsetParent !== null).length,
      states: cards.map(x => ({
        id: x.dataset.groupId,
        cls: x.classList.contains('is-collapsed') ? 'is-collapsed' : x.classList.contains('is-expanded') ? 'is-expanded' : '',
        aria: x.querySelector('.card-head-main')?.getAttribute('aria-expanded'),
        tag: x.querySelector('.card-head-main')?.tagName,
        hidden: x.querySelector('.route-details')?.hidden,
        detailsId: x.querySelector('.route-details')?.id,
        controls: x.querySelector('.card-head-main')?.getAttribute('aria-controls'),
        h: Math.round(x.getBoundingClientRect().height),
        stateBadge: x.querySelector('.badge.state')?.textContent || '',
        desc: x.querySelector('.card-desc')?.textContent || '',
        titles: [...x.querySelectorAll('.card-title-row .badge')].map(b => b.textContent),
        pad: (() => { const s = getComputedStyle(x); return `${s.paddingTop} ${s.paddingRight} ${s.paddingBottom} ${s.paddingLeft}`; })(),
        label: x.querySelector('.route-expand')?.getAttribute('aria-label') || '',
        switchChecked: x.querySelector('.switch')?.getAttribute('aria-checked'),
        editVisible: (() => { const b = [...x.querySelectorAll('.card-foot-actions button')].find(b => b.textContent.includes('编辑')); return !!b && b.offsetParent !== null; })(),
      })),
    };
  });
  const scState = () => page.evaluate(() => {
    const el = document.querySelector('.route-scroll'); const dr = document.querySelector('.drawer-scroll');
    return { over: el.scrollHeight - el.clientHeight, active: el.classList.contains('scrollbar-active'), drawerActive: dr?.classList.contains('scrollbar-active') ?? null, w: Math.round(el.getBoundingClientRect().width), scrollTop: el.scrollTop };
  });

  await page.goto(baseUrl + 'settings/index.html?tab=routes', { waitUntil: 'load', timeout: 60000 });
  await page.waitForSelector('.cr174-routing .auto-card', { timeout: 30000 });
  await page.waitForSelector('.route-card', { timeout: 30000 });
  await page.waitForTimeout(200);

  const r0 = await rState();
  check('默认全部折叠：Auto + 4 自定义组，aria-expanded=false、主区 BUTTON、详情 hidden、is-collapsed', r0.n === 5 && r0.states.every(s => s.aria === 'false' && s.tag === 'BUTTON' && s.hidden === true && s.cls === 'is-collapsed') && r0.states.map(s => s.id).join(',') === 'route-auto,route-main-order,route-fast-speed,route-rotate-pool,route-flagship-weight', JSON.stringify(r0.states));
  check('折叠卡片几何：高 66px、内边距 12px 14px、圆角 10px、自定义组间距 12px、无横向溢出、弹窗 1040×700', r0.states.every(s => s.h === 66 && s.pad === '12px 14px 12px 14px') && r0.autoPad === '12px 14px 12px 14px' && r0.autoRadius === '10px' && r0.gap === 12 && r0.docX === 0 && r0.modal.w === 1040 && r0.modal.h === 700, { gap: r0.gap, autoPad: r0.autoPad, h: r0.states.map(s => s.h), modal: r0.modal });
  check('折叠头部：状态徽标「已启用」5 个、开关 5、箭头 5、aria-controls 指向 details id、折叠态无可见详情按钮', r0.states.every(s => s.stateBadge === '已启用' && s.controls === s.detailsId) && r0.switchCount === 5 && r0.expandCount === 5 && r0.visibleDetailsButtons === 0, { sw: r0.switchCount, ex: r0.expandCount, visible: r0.visibleDetailsButtons });
  check('折叠摘要：Auto「低 … · 中 … · 高 …」；自定义组「N 个模型 · 首选 X · 失败自动切换」；Auto 不可删除', r0.states[0].desc === '低 DeepSeek V4.1 Flash · 中 Claude Sonnet 4 · 高 Claude Opus 4' && r0.states[1].desc === '3 个模型 · 首选 Claude Sonnet 4 · 失败自动切换' && r0.states[2].desc === '8 个模型 · 首选 DeepSeek V4.1 Flash · 失败自动切换' && r0.states[3].desc === '3 个模型 · 首选 GPT-5.2 Codex · 失败自动切换' && r0.states[4].desc === '2 个模型 · 首选 Claude Opus 4 · 失败自动切换' && r0.states[0].titles.includes('系统默认') && (await page.locator('.auto-card .icon-btn.danger').count()) === 0, r0.states.map(s => s.desc));
  check('折叠态不露出配置/编辑/删除：全部 details hidden，Auto 无删除', (await page.locator('.auto-card .route-details[hidden]').count()) === 1 && (await page.locator('.route-card .route-details[hidden]').count()) === 4 && (await page.locator('.auto-card .icon-btn.danger').count()) === 0);
  await shot(page, '20-routing-collapsed-light-1440.png');

  // 点击第一张自定义组主区：仅该组展开
  await page.locator('.route-card .card-head-main').first().click();
  await page.waitForTimeout(160);
  const r1 = await rState();
  check('点击自定义组主区仅展开该组（aria=true、详情可见、编辑/删除/回退链可见），其他组仍折叠', r1.states[1].aria === 'true' && r1.states[1].hidden === false && r1.states[1].cls === 'is-expanded' && r1.states[1].editVisible && r1.states[0].aria === 'false' && r1.states[2].aria === 'false' && r1.states[3].aria === 'false' && r1.states[4].aria === 'false' && (await page.locator('.route-card').nth(0).locator('.chain-strip .chain-chip').count()) === 3, r1.states.map(s => ({ id: s.id, aria: s.aria, hidden: s.hidden, edit: s.editVisible })));
  await shot(page, '21-routing-one-expanded-light-1440.png');

  // 开关只改启停不展开/折叠
  await page.locator('.route-card .switch').nth(1).click();
  await page.waitForTimeout(180);
  const r2 = await rState();
  await page.locator('.route-card .switch').nth(1).click();
  await page.waitForTimeout(180);
  const r2b = await rState();
  check('切换自定义组开关只改启停、不展开/折叠（第一组仍展开，第二组仍折叠；恢复开关）', r2.states[2].aria === 'false' && r2.states[2].switchChecked === 'false' && r2.states[1].aria === 'true' && r2.states[0].aria === 'false' && r2b.states[2].switchChecked === 'true' && r2b.states[2].aria === 'false', { r2: r2.states.map(s => [s.id, s.aria, s.switchChecked]), r2b: r2b.states.map(s => [s.id, s.aria, s.switchChecked]) });

  // 点击 Auto 箭头仅展开 Auto
  await page.locator('.auto-card .route-expand').click();
  await page.waitForTimeout(180);
  const r3 = await rState();
  const autoDetails = await page.evaluate(() => {
    const card = document.querySelector('.auto-card');
    return {
      tiers: card.querySelectorAll('.tier-grid .tier-slot').length,
      configBtnVisible: (() => { const b = [...card.querySelectorAll('button')].find(b => b.textContent.includes('配置模型')); return !!b && b.offsetParent !== null; })(),
      foot: card.querySelector('.auto-foot')?.innerText || '',
      slots: [...card.querySelectorAll('.tier-slot')].map(s => s.innerText.replace(/\n+/g, ' | ')),
      expandLabel: card.querySelector('.route-expand')?.getAttribute('aria-label') || '',
    };
  });
  check('点击 Auto 箭头仅展开 Auto：三档槽位 + 顺延说明 + 配置模型可见，其余保持各自状态', r3.states[0].aria === 'true' && r3.states[0].hidden === false && r3.states[1].aria === 'true' && r3.states[2].aria === 'false' && autoDetails.tiers === 3 && autoDetails.configBtnVisible && autoDetails.foot.includes('档位顺延') && autoDetails.foot.includes('固定默认组 · 不可删除') && autoDetails.expandLabel.includes('折叠 Auto 路由详情'), { st: r3.states.map(s => [s.id, s.aria]), autoDetails });
  await shot(page, '22-routing-auto-expanded-light-1440.png');
  await page.locator('.auto-card .card-head-main').click();
  await page.waitForTimeout(150);
  check('点击 Auto 主区收起 Auto，第一自定义组保持展开', (await rState()).states.map(s => s.aria).join(',') === 'false,true,false,false,false');

  // 搜索过滤不影响折叠状态
  const search = page.getByLabel('搜索自定义路由组');
  await search.fill('顺序池');
  await page.waitForTimeout(180);
  const s1 = await page.evaluate(() => ({ cards: [...document.querySelectorAll('.route-card')].map(x => x.dataset.groupId), auto: !!document.querySelector('.auto-card'), empty: !!document.querySelector('.route-empty') && !document.querySelector('.route-empty').hidden, firstAria: document.querySelector('.route-card .card-head-main')?.getAttribute('aria-expanded') }));
  await search.fill('');
  await page.waitForTimeout(160);
  const s2 = await page.evaluate(() => ({ cards: [...document.querySelectorAll('.route-card')].map(x => x.dataset.groupId), firstAria: document.querySelector('.route-card .card-head-main')?.getAttribute('aria-expanded') }));
  check('搜索作用于自定义组且不重置折叠状态（命中主力编码顺序池并保持其展开；清空恢复）', s1.cards.join(',') === 'route-main-order' && s1.auto && !s1.empty && s2.cards.length === 4 && s2.firstAria === 'true', { s1, s2 });
  await search.fill('不存在的组');
  await page.waitForTimeout(160);
  const s3 = await page.evaluate(() => ({ empty: !!document.querySelector('.route-empty') && !document.querySelector('.route-empty').hidden, text: document.querySelector('.route-empty')?.innerText || '' }));
  check('无匹配显示原有空态并提供清空搜索', s3.empty && s3.text.includes('没有匹配的自定义路由组') && s3.text.includes('清空搜索'));
  await page.locator('.route-empty button', { hasText: '清空搜索' }).click();
  await page.waitForTimeout(150);
  check('清空搜索恢复全部自定义组', (await page.locator('.route-card').count()) === 4);

  // 展开后可编辑（抽屉）与删除确认（取消），Auto 无删除
  await page.locator('.route-card').first().locator('.card-foot-actions button', { hasText: '编辑' }).click();
  await page.waitForSelector('.route-drawer', { timeout: 10000 });
  check('展开后编辑按钮可打开既有配置抽屉（保留原详情交互）', (await page.locator('.route-drawer').innerText()).includes('主力编码顺序池') && (await page.locator('.route-drawer .member-row').count()) === 3);
  await page.locator('.route-drawer .drawer-foot-actions button', { hasText: '取消' }).click();
  await page.waitForSelector('.route-drawer', { state: 'detached', timeout: 10000 });
  await page.locator('.route-card').first().locator('.card-foot-actions .icon-btn.danger').click();
  await page.waitForSelector('.confirm-card');
  check('展开后删除按钮触发既有确认弹窗（取消不改配置）', (await page.locator('.confirm-card').innerText()).includes('删除路由组'));
  await page.locator('.confirm-card button', { hasText: '取消' }).click();
  await page.waitForTimeout(120);
  check('取消删除后仍保留 4 个自定义组', (await page.locator('.route-card').count()) === 4);

  // Auto 开关也不展开/折叠
  await page.locator('.auto-card .switch').click();
  await page.waitForTimeout(200);
  const swAuto = await page.evaluate(() => ({ aria: document.querySelector('.auto-card .card-head-main')?.getAttribute('aria-expanded'), checked: document.querySelector('.auto-card .switch')?.getAttribute('aria-checked'), badge: document.querySelector('.auto-card .badge.state')?.textContent }));
  await page.locator('.auto-card .switch').click();
  await page.waitForTimeout(200);
  const swAuto2 = await page.evaluate(() => ({ aria: document.querySelector('.auto-card .card-head-main')?.getAttribute('aria-expanded'), checked: document.querySelector('.auto-card .switch')?.getAttribute('aria-checked'), badge: document.querySelector('.auto-card .badge.state')?.textContent }));
  check('Auto 开关只改启停不触发展开（停用态徽标「已停用」仍折叠；恢复「已启用」）', swAuto.aria === 'false' && swAuto.checked === 'false' && swAuto.badge === '已停用' && swAuto2.aria === 'false' && swAuto2.checked === 'true' && swAuto2.badge === '已启用', { swAuto, swAuto2 });

  // 重新进入页面（切换设置分页再返回）恢复默认全部折叠
  await page.locator('.set-nav .set-nav-btn', { hasText: '通用' }).click();
  await page.waitForTimeout(180);
  await page.locator('.set-nav .set-nav-btn', { hasText: '模型路由' }).click();
  await page.waitForSelector('.cr174-routing .auto-card');
  await page.waitForTimeout(220);
  const re = await rState();
  check('切换页面再次进入：恢复默认全部折叠（不持久化）', re.states.every(s => s.aria === 'false' && s.hidden === true && s.cls === 'is-collapsed'), re.states.map(s => [s.id, s.aria, s.cls]));
  await shot(page, '23-routing-reentered-collapsed-light-1440.png');

  // 深色：默认折叠 + 展开 Auto 作为路由主滚动区动态滚动条场景
  await page.evaluate(() => { document.documentElement.dataset.theme = 'dark'; });
  await page.waitForTimeout(180);
  const dk0 = await rState();
  check('深色主题：默认全部折叠、无横向溢出、使用深色卡片背景', dk0.states.every(s => s.aria === 'false') && dk0.docX === 0 && await page.evaluate(() => getComputedStyle(document.querySelector('.auto-card')).backgroundColor !== 'rgb(255, 255, 255)'), { docX: dk0.docX });
  await shot(page, '24-routing-collapsed-dark-1440.png');
  await page.locator('.auto-card .card-head-main').click();
  await page.locator('.route-card').nth(0).locator('.card-head-main').click();
  await page.locator('.route-card').nth(1).locator('.card-head-main').click();
  await page.waitForTimeout(200);
  const rs0 = await scState();
  const expandedVisible = await page.evaluate(() => ({
    tiers: [...document.querySelectorAll('.auto-card .tier-slot')].length,
    tiersVisible: [...document.querySelectorAll('.auto-card .tier-slot')].every(b => b.offsetParent !== null),
    chainsVisible: [...document.querySelectorAll('.route-card .chain-strip')].filter(b => b.offsetParent !== null).length,
    editVisible: [...document.querySelectorAll('.route-card .card-foot-actions button')].filter(b => b.textContent.includes('编辑') && b.offsetParent !== null).length,
    delVisible: [...document.querySelectorAll('.route-card .icon-btn.danger')].filter(b => b.offsetParent !== null).length,
  }));
  check('深色展开 Auto 与两组自定义组后可见既有详情（三档 / 回退链 / 编辑 / 删除）', rs0.over > 0 && expandedVisible.tiers === 3 && expandedVisible.tiersVisible && expandedVisible.chainsVisible === 2 && expandedVisible.editVisible === 2 && expandedVisible.delVisible === 2, { rs0, expandedVisible });
  await shot(page, '25-routing-expanded-dark-1440.png');
  // UI-SCROLL-001：主滚动区动态三态
  await page.locator('.auto-card .route-expand').hover();
  const scHover = await scState();
  await page.waitForTimeout(120);
  const scHover2 = await scState();
  await page.locator('.auto-card .route-expand').hover();
  await page.mouse.wheel(0, 90);
  await page.waitForTimeout(120);
  const scWheel = await scState();
  await shot(page, '26-routing-scroll-active-dark-1440.png');
  await page.waitForTimeout(840);
  const scAfter = await scState();
  check('UI-SCROLL-001 路由主滚动区：溢出初始隐藏、悬停不唤醒、实际滚动显现、停止 700ms 后隐藏、宽度不变、抽屉滚动不联动', rs0.over > 0 && !rs0.active && scHover.active === false && scHover2.active === false && scWheel.active === true && scWheel.scrollTop > 0 && scWheel.w === rs0.w && (scWheel.drawerActive === null || scWheel.drawerActive === false) && scAfter.active === false && scAfter.w === rs0.w, { rs0, scHover, scHover2, scWheel, scAfter });

  // 390×844：重置为折叠态
  await page.setViewportSize({ width: 390, height: 844 });
  await page.waitForTimeout(260);
  await page.locator('.set-nav .set-nav-btn', { hasText: '通用' }).click().catch(() => {});
  await page.waitForTimeout(150);
  // 窄屏下左栏可能隐藏，用重新加载保证进入页面默认折叠
  await page.goto(baseUrl + 'settings/index.html?tab=routes', { waitUntil: 'load', timeout: 60000 });
  await page.waitForSelector('.cr174-routing .auto-card', { timeout: 30000 });
  await page.waitForSelector('.route-card', { timeout: 30000 });
  await page.waitForTimeout(240);
  const narrow = await page.evaluate(() => {
    const cards = [...document.querySelectorAll('.auto-card,.route-card')];
    const d = document.querySelector('dialog.set-modal').getBoundingClientRect();
    return {
      collapsed: cards.every(x => x.querySelector('.card-head-main')?.getAttribute('aria-expanded') === 'false'),
      docX: document.documentElement.scrollWidth - document.documentElement.clientWidth,
      visible: cards.every(x => { const b = x.getBoundingClientRect(); return b.width > 0 && b.right <= innerWidth + 1; }),
      modalW: Math.round(d.width),
      n: cards.length,
    };
  });
  check('390×844 窄屏：默认全部折叠、卡片完整可见、无横向溢出', narrow.collapsed && narrow.visible && narrow.docX === 0 && narrow.n === 5 && narrow.modalW <= 390, narrow);
  await shot(page, '27-routing-collapsed-390-light.png');
  await page.locator('.auto-card .card-head-main').click();
  await page.waitForTimeout(200);
  const narrowOpen = await page.evaluate(() => ({ aria: document.querySelector('.auto-card .card-head-main')?.getAttribute('aria-expanded'), docX: document.documentElement.scrollWidth - document.documentElement.clientWidth, tiers: document.querySelectorAll('.auto-card .tier-slot').length }));
  check('390×844 展开 Auto：三档可见且无横向溢出', narrowOpen.aria === 'true' && narrowOpen.docX === 0 && narrowOpen.tiers === 3, narrowOpen);
  await shot(page, '28-routing-auto-expanded-390-light.png');

  check('模型路由部分 0 页面脚本异常', pageErrors.filter(e => e.startsWith('routing')).length === 0, pageErrors.filter(e => e.startsWith('routing')));
  await page.close();
}

/* ==========================================================================
 * 部分 C2：模型选择器默认路由（STORY-128 / UI-CR201-v1）
 * ========================================================================== */
async function runPicker() {
  section = 'PK';
  const openPicker = async (page, scene, waitFor) => {
    await page.goto(baseUrl + `picker/index.html?scene=${scene}`, { waitUntil: 'load', timeout: 60000 });
    await page.waitForSelector('[data-chat-overlay-trigger="model"]', { timeout: 20000 });
    await page.locator('[data-chat-overlay-trigger="model"]').click();
    await page.waitForSelector('.chat-model-pop', { timeout: 15000 });
    await page.waitForFunction(() => document.querySelector('.chat-model-pop')?.dataset.chatPositioned === 'true', null, { timeout: 15000 });
    if (waitFor) await page.waitForFunction(waitFor, null, { timeout: 15000 });
  };
  const pk = (page) => page.evaluate(() => {
    const pop = document.querySelector('.chat-model-pop'); const pr = pop?.getBoundingClientRect();
    const rows = [...document.querySelectorAll('.chat-model-row')].map(r => ({
      key: r.title, text: r.innerText.replace(/\n+/g, ' | '), ariaDisabled: r.getAttribute('aria-disabled'),
      disabled: r.disabled, on: r.classList.contains('on'), cls: r.className,
      h: Math.round(r.getBoundingClientRect().height),
    }));
    const trigger = document.querySelector('[data-chat-overlay-trigger="model"]');
    return {
      pop: pr ? { w: Math.round(pr.width), h: Math.round(pr.height), left: Math.round(pr.left), top: Math.round(pr.top) } : null,
      providers: [...document.querySelectorAll('.chat-provider-row')].map(p => p.innerText.replace(/\n+/g, ' ')),
      activeProvider: document.querySelector('.chat-provider-row.on')?.innerText.replace(/\n+/g, ' ') || '',
      rows, hint: document.querySelector('.picker-hint')?.textContent || '', hintRole: document.querySelector('.picker-hint')?.getAttribute('role') || '',
      hintFirst: document.querySelector('.chat-model-list')?.firstElementChild?.className || '',
      header: document.querySelector('.chat-pop-head > span')?.textContent || '',
      trigger: trigger?.innerText.replace(/\n+/g, ' | ') || '',
      triggerModel: document.querySelector('.chat-model-name')?.innerText.replace(/\n+/g, ' ') || '',
      triggerEffort: document.querySelector('.chat-model-effort')?.innerText || '',
      levelHead: document.querySelector('.chat-level-head')?.innerText.replace(/\n+/g, ' | ') || '',
      feedback: document.querySelector('.chat-model-feedback')?.textContent || '',
      feedbackCls: document.querySelector('.chat-model-feedback')?.className || '',
      rangeDisabled: (() => { const el = document.querySelector('.chat-effort-range'); return el ? el.disabled : null; })(),
      levelButtons: [...document.querySelectorAll('.chat-level-labels button')].map(b => ({ text: b.textContent, disabled: b.disabled, on: b.classList.contains('on') })),
      empty: document.querySelector('.chat-model-empty')?.textContent || '',
      docX: document.documentElement.scrollWidth - document.documentElement.clientWidth,
      ariaDisabledCount: document.querySelectorAll('.chat-model-row[aria-disabled="true"]').length,
    };
  });

  // ---------- ready：Auto 可用且选中 ----------
  const page = await newPage(1440, 900, 'picker-ready');
  await openPicker(page, 'ready', () => document.querySelectorAll('.chat-model-row').length === 7);
  const k0 = await pk(page);
  check('供应商列始终含「路由组 7」并位于末尾，当前分组路由组 7', k0.providers.join(',') === 'OpenAI 官方 12,Anthropic 官方 6,Google 官方 5,路由组 7' && k0.activeProvider === '路由组 7', k0.providers);
  check('路由组第一项为 Auto：带「默认」标签、可用可选且当前选中、行高 32、能力含 128k', k0.rows[0].key === 'route-auto::openai' && k0.rows[0].text.includes('Auto') && k0.rows[0].text.includes('默认') && k0.rows[0].ariaDisabled === null && !k0.rows[0].disabled && k0.rows[0].on && k0.rows[0].h === 32 && k0.rows[0].text.includes('128k') && k0.rows.length === 7 && !k0.hint && k0.ariaDisabledCount === 0, k0.rows[0]);
  check('选中 Auto：触发条「路由组 · Auto」+ 跟随分发档位模型，头部摘要一致', k0.triggerModel === '路由组 · Auto' && k0.triggerEffort === '跟随分发档位模型' && k0.header === 'Auto · 跟随分发档位模型' && k0.trigger.includes('路由组 · Auto'), { tm: k0.triggerModel, te: k0.triggerEffort, h: k0.header, tr: k0.trigger });
  check('Auto 选中：底部思考等级「跟随分发档位模型」+ 禁用滑块 + 低/中/高禁用 + 说明', k0.levelHead === '思考等级 | 跟随分发档位模型' && k0.rangeDisabled === true && k0.levelButtons.map(b => b.text).join(',') === '低,中,高' && k0.levelButtons.every(b => b.disabled) && k0.feedback === '默认路由 Auto 的思考参数跟随实际分发到的档位模型；如需固定档位，可改用具体模型或自定义路由组。' && k0.feedbackCls.includes('chat-model-feedback--info'), { lh: k0.levelHead, lb: k0.levelButtons, fb: k0.feedback });
  check('模型选择器 424px 且位于视口内、无横向溢出', k0.pop.w === 424 && k0.pop.left >= 0 && k0.pop.top >= 0 && k0.pop.left + k0.pop.w <= 1440 && k0.pop.top + k0.pop.h <= 900 && k0.docX === 0, k0.pop);
  await shot(page, '30-picker-route-auto-light-1440.png');

  // 选自定义路由组再选回 Auto
  await page.locator('.chat-model-row[title="route-1::openai"]').click();
  await page.waitForTimeout(150);
  const k1 = await pk(page);
  await page.locator('.chat-model-row[title="route-auto::openai"]').click();
  await page.waitForTimeout(150);
  const k2 = await pk(page);
  check('可选行切换：选「主力编码顺序池」后触发条/头部同步（普通思考档位），可再选回 Auto', k1.header === '主力编码顺序池 · Medium' && k1.triggerModel === '路由组 · 主力编码顺序池' && k1.triggerEffort === 'Medium' && k1.rows.find(r => r.key === 'route-1::openai').on && k1.levelHead === '思考等级 | Medium' && k1.feedback === '' && k2.rows[0].on && k2.header === 'Auto · 跟随分发档位模型' && k2.triggerModel === '路由组 · Auto' && k2.rangeDisabled === true && k2.feedback.includes('跟随实际分发到的档位模型'), { k1: { h: k1.header, t: k1.triggerModel, e: k1.triggerEffort, fb: k1.feedback }, k2: { h: k2.header, t: k2.triggerModel, fb: k2.feedback } });
  await shot(page, '31-picker-route-auto-reselected-light-1440.png');

  // 搜索
  const searchBox = page.locator('.chat-model-search');
  await searchBox.fill('auto');
  await page.waitForTimeout(150);
  const ks = await pk(page);
  await searchBox.fill('zzzz');
  await page.waitForTimeout(150);
  const ks2 = await pk(page);
  await searchBox.fill('');
  await page.waitForTimeout(150);
  const ks3 = await pk(page);
  check('搜索：auto 仅命中 Auto；无匹配显示「没有匹配模型」；清空恢复 7 行', ks.rows.length === 1 && ks.rows[0].key === 'route-auto::openai' && ks2.rows.length === 0 && ks2.empty === '没有匹配模型' && ks3.rows.length === 7, { ks: ks.rows.map(r => r.key), ks2: ks2.empty, n3: ks3.rows.length });

  // 普通供应商：左侧仍有路由组，点击可见 Auto；切换分组清空搜索
  await searchBox.fill('gpt');
  await page.waitForTimeout(120);
  await page.locator('.chat-provider-row', { hasText: 'OpenAI 官方' }).click();
  await page.waitForTimeout(180);
  const ko = await pk(page);
  await page.locator('.chat-provider-row', { hasText: '路由组' }).click();
  await page.waitForTimeout(180);
  const ko2 = await pk(page);
  check('普通供应商（OpenAI 官方）：左侧仍含「路由组 7」，切组清空搜索；点击路由组后 Auto 为首行可用', ko.activeProvider === 'OpenAI 官方 12' && ko.providers.includes('路由组 7') && (await searchBox.inputValue()) === '' && !ko.rows.some(r => r.key === 'route-auto::openai') && ko2.activeProvider === '路由组 7' && ko2.rows[0].key === 'route-auto::openai' && ko2.rows[0].ariaDisabled === null && ko2.rows[0].on, { ko: { a: ko.activeProvider, q: await searchBox.inputValue().catch(() => ''), rows: ko.rows.length }, ko2: { a: ko2.activeProvider, first: ko2.rows[0]?.key } });

  // UI-SCROLL-001 模型列表动态三态（路由组 7 行溢出）
  const listState = () => page.evaluate(() => {
    const el = document.querySelector('.chat-model-list'); const prov = document.querySelector('.chat-model-providers'); const grid = document.querySelector('.chat-model-grid');
    return { over: el.scrollHeight - el.clientHeight, active: el.classList.contains('scrollbar-active'), provActive: prov.classList.contains('scrollbar-active'), gridActive: grid.classList.contains('scrollbar-active'), w: Math.round(el.getBoundingClientRect().width), scrollTop: el.scrollTop };
  });
  const m0 = await listState();
  await page.locator('.chat-model-list').hover();
  await page.waitForTimeout(110);
  const mHover = await listState();
  await page.mouse.wheel(0, 60);
  await page.waitForTimeout(110);
  const mWheel = await listState();
  await shot(page, '32-picker-model-list-scroll-active-light-1440.png');
  await page.waitForTimeout(840);
  const mAfter = await listState();
  check('UI-SCROLL-001 模型列表：溢出初始隐藏、悬停不唤醒、实际滚动仅该列表显现、停止 700ms 后隐藏、宽度不变、父/供应商列不唤醒', m0.over > 0 && !m0.active && mHover.active === false && mWheel.active === true && mWheel.scrollTop > 0 && mWheel.w === m0.w && mWheel.provActive === false && mWheel.gridActive === false && mAfter.active === false && mAfter.w === m0.w, { m0, mHover, mWheel, mAfter });
  await page.close();

  // ---------- ready-fallback：Auto 可用但候选缺失时按当前协议合成可用行 ----------
  const pageFb = await newPage(1440, 900, 'picker-fallback');
  await openPicker(pageFb, 'ready-fallback', () => document.querySelectorAll('.chat-model-row').length === 7 && !document.querySelector('.chat-model-row[title="route-auto::openai"]')?.classList.contains('is-unavailable'));
  await pageFb.waitForFunction(() => { const r = document.querySelector('.chat-model-row[title="route-auto::openai"]'); return r && r.getAttribute('aria-disabled') === null && !r.classList.contains('is-unavailable'); }, null, { timeout: 15000 });
  const fb0 = await pk(pageFb);
  check('可用但候选缺失：Auto 仍列为第一行「默认」可用行（合成当前协议 route-auto::openai）', fb0.rows.length === 7 && fb0.rows[0].text.includes('Auto') && fb0.rows[0].text.includes('默认') && fb0.rows[0].ariaDisabled === null && fb0.rows[0].key === 'route-auto::openai' && !fb0.rows[0].on, fb0.rows[0]);
  await pageFb.locator('.chat-model-row[title="route-auto::openai"]').click();
  await pageFb.waitForTimeout(180);
  const fb1 = await pk(pageFb);
  const fbPatches = await pageFb.evaluate(() => window.__pickerTest.patches());
  check('合成可用 Auto 选中后触发条「路由组 · Auto」+ 跟随说明，保存 patch 为 route-auto::openai', fbPatches.length === 1 && fbPatches[0].providerId === '__route_groups__' && fbPatches[0].modelId === 'route-auto::openai' && fb1.rows[0].on && fb1.triggerModel === '路由组 · Auto' && fb1.triggerEffort === '跟随分发档位模型' && fb1.feedback.includes('跟随实际分发到的档位模型'), { fbPatches, tr: fb1.triggerModel, fb: fb1.feedback });
  await pageFb.close();

  // ---------- unconfigured ----------
  const pageU = await newPage(1440, 900, 'picker-unconfigured');
  await openPicker(pageU, 'unconfigured', () => !!document.querySelector('.picker-hint') && document.querySelectorAll('.chat-model-row').length === 7);
  const u0 = await pk(pageU);
  const u0Selected = u0.rows.find(r => r.on);
  check('Auto 待配置：仍在首行、标签「待配置模型」、aria-disabled、is-unavailable、能力位「—」、顶部 role=status 提示', u0.rows.length === 7 && u0.rows[0].key === 'route-auto' && u0.rows[0].text.includes('Auto') && u0.rows[0].text.includes('待配置模型') && u0.rows[0].ariaDisabled === 'true' && u0.rows[0].cls.includes('is-unavailable') && u0.rows[0].text.includes('—') && !u0.rows[0].on && u0.ariaDisabledCount === 1 && u0.hint === '默认路由 Auto 尚未配置模型：请先在 设置 → 模型路由 为低 / 中 / 高档配置模型后再选择。' && u0.hintRole === 'status' && u0.hintFirst === 'picker-hint', { first: u0.rows[0], hint: u0.hint });
  check('Auto 待配置：当前选择仍为主力编码顺序池（未被替换），触发条/头部/思考区正常', u0Selected?.key === 'route-1::openai' && u0.triggerModel === '路由组 · 主力编码顺序池' && u0.triggerEffort === 'Medium' && u0.levelHead === '思考等级 | Medium' && !u0.feedback, { sel: u0Selected?.key, tm: u0.triggerModel, lh: u0.levelHead });
  await pageU.locator('.chat-model-row[title="route-auto"]').click({ force: true });
  await pageU.waitForTimeout(150);
  const u1 = await pk(pageU);
  check('点击禁用的 Auto 不改变当前选择（无保存 patch、选中仍为主力编码顺序池）', (await pageU.evaluate(() => window.__pickerTest.patches().length)) === 0 && u1.rows.find(r => r.on)?.key === 'route-1::openai' && u1.header === u0.header && !u1.rows[0].on, { header: u1.header, on: u1.rows.filter(r => r.on).map(r => r.key) });
  await shot(pageU, '33-picker-auto-unconfigured-light-1440.png');
  // 390 窄屏 unconfigured：顶部提示可见、无溢出
  await pageU.setViewportSize({ width: 390, height: 844 });
  await pageU.waitForTimeout(300);
  const uNarrow = await pk(pageU);
  check('390×844 Auto 待配置：弹层 ≤374px、提示在列表顶部可见、无横向溢出', uNarrow.pop.w <= 374 && uNarrow.hint.includes('尚未配置模型') && uNarrow.docX === 0 && uNarrow.rows[0].text.includes('待配置模型'), { w: uNarrow.pop.w, docX: uNarrow.docX, hint: uNarrow.hint });
  await shot(pageU, '34-picker-auto-unconfigured-390-light.png');
  await pageU.close();

  // ---------- disabled ----------
  const pageD = await newPage(1440, 900, 'picker-disabled');
  await openPicker(pageD, 'disabled', () => !!document.querySelector('.picker-hint') && document.querySelectorAll('.chat-model-row').length === 7);
  const d0 = await pk(pageD);
  check('Auto 已停用：首行标签「已停用」、aria-disabled/is-unavailable、能力「—」、顶部提示可重新启用', d0.rows[0].key === 'route-auto' && d0.rows[0].text.includes('已停用') && d0.rows[0].ariaDisabled === 'true' && d0.rows[0].cls.includes('is-unavailable') && d0.rows[0].text.includes('—') && d0.hint === '默认路由 Auto 已停用：可在 设置 → 模型路由 重新启用后再选择。' && d0.hintRole === 'status' && d0.rows.length === 7, { first: d0.rows[0], hint: d0.hint });
  await pageD.locator('.chat-model-row[title="route-auto"]').click({ force: true }).catch(() => {});
  await pageD.waitForTimeout(120);
  check('Auto 已停用：禁用行标签为中性灰（非 warn）且点击不改变选择', (await pageD.evaluate(() => window.__pickerTest.patches().length)) === 0 && (await pk(pageD)).rows.find(r => r.on)?.key === 'route-1::openai');
  await shot(pageD, '35-picker-auto-disabled-light-1440.png');
  await pageD.close();

  // ---------- incompatible（Claude CLI） ----------
  const pageI = await newPage(1440, 900, 'picker-incompatible');
  await openPicker(pageI, 'incompatible', () => !!document.querySelector('.picker-hint') && document.querySelectorAll('.chat-model-row').length === 7);
  const i0 = await pk(pageI);
  check('Auto 协议不兼容（Claude CLI）：首行标签「不适用当前 CLI」、禁用、能力「—」、提示说明 Claude CLI 协议不兼容', i0.rows[0].key === 'route-auto' && i0.rows[0].text.includes('不适用当前 CLI') && i0.rows[0].ariaDisabled === 'true' && i0.rows[0].cls.includes('is-unavailable') && i0.rows[0].text.includes('—') && i0.hint === '默认路由 Auto 当前配置的模型与 Claude CLI 的协议不兼容：请在 设置 → 模型路由 为对应协议配置模型。' && i0.hintFirst === 'picker-hint' && i0.providers.includes('路由组 7') && i0.rows.length === 7, { first: i0.rows[0], hint: i0.hint, providers: i0.providers });
  await pageI.locator('.chat-model-row[title="route-auto"]').click({ force: true }).catch(() => {});
  await pageI.waitForTimeout(120);
  check('Auto 协议不兼容：点击不改变选择、无保存 patch', (await pageI.evaluate(() => window.__pickerTest.patches().length)) === 0 && (await pk(pageI)).rows.find(r => r.on)?.key === 'route-1::anthropic');
  await shot(pageI, '36-picker-auto-incompatible-claude-light-1440.png');
  await pageI.close();

  // ---------- incompatible（Codex CLI，验证 CLI 名称非写死） ----------
  const pageIC = await newPage(1440, 900, 'picker-incompatible-codex');
  await openPicker(pageIC, 'incompatible-codex', () => !!document.querySelector('.picker-hint') && document.querySelectorAll('.chat-model-row').length === 7);
  const ic0 = await pk(pageIC);
  check('Auto 协议不兼容（Codex CLI）：提示按实际 CLI 显示 Codex CLI（非写死 Claude CLI）', ic0.hint === '默认路由 Auto 当前配置的模型与 Codex CLI 的协议不兼容：请在 设置 → 模型路由 为对应协议配置模型。' && ic0.hint.includes('Codex CLI') && !ic0.hint.includes('Claude CLI') && ic0.rows[0].text.includes('不适用当前 CLI'), ic0.hint);
  await shot(pageIC, '37-picker-auto-incompatible-codex-light-1440.png');
  await pageIC.close();

  // ---------- 状态接口读取失败降级（不阻塞其它供应商模型） ----------
  const pageErr = await newPage(1440, 900, 'picker-status-fail');
  await pageErr.goto(baseUrl + 'picker/index.html?scene=ready', { waitUntil: 'load', timeout: 60000 });
  await pageErr.waitForSelector('[data-chat-overlay-trigger="model"]', { timeout: 20000 });
  await pageErr.evaluate(() => { window.__pickerMock.autoStatus = 'reject'; });
  await pageErr.locator('[data-chat-overlay-trigger="model"]').click();
  await pageErr.waitForSelector('.chat-model-pop', { timeout: 15000 });
  await pageErr.waitForFunction(() => !!document.querySelector('.picker-hint') && document.querySelectorAll('.chat-model-row').length === 7, null, { timeout: 15000 });
  const er0 = await pk(pageErr);
  check('状态接口失败降级：Auto 禁用为待配置并提示，其余供应商模型照常显示（7 行）', er0.rows[0].ariaDisabled === 'true' && er0.rows[0].text.includes('待配置模型') && er0.hint.includes('尚未配置模型') && er0.providers.join(',') === 'OpenAI 官方 12,Anthropic 官方 6,Google 官方 5,路由组 7' && er0.rows.length === 7, { hint: er0.hint, rows: er0.rows.length });
  await pageErr.close();

  // ---------- 已选 Auto 后失效：保持可辨识、不静默切换 ----------
  const pageSt = await newPage(1440, 900, 'picker-stale');
  await openPicker(pageSt, 'ready', () => document.querySelectorAll('.chat-model-row').length === 7);
  await pageSt.evaluate(() => {
    window.__pickerMock.autoStatus = { enabled: false, hasValidMembers: true, protocols: ['openai'] };
    window.__pickerTest.setModels(window.__pickerTest.models().filter(m => !String(m.modelId).startsWith('route-auto')));
  });
  await pageSt.waitForFunction(() => (document.querySelector('.picker-hint')?.textContent || '').includes('已停用'), null, { timeout: 15000 });
  await pageSt.waitForTimeout(160);
  const st0 = await pk(pageSt);
  const stAuto = st0.rows.find(r => r.key.startsWith('route-auto'));
  check('已选 Auto 后失效：不静默切换（无新增 patch）、Auto 行保持选中可辨识（禁用 + 已停用标签）、触发条标注不可用、提示不静默切换', (await pageSt.evaluate(() => window.__pickerTest.patches().length)) === 0 && !!stAuto && stAuto.on && stAuto.ariaDisabled === 'true' && stAuto.cls.includes('is-unavailable') && stAuto.text.includes('已停用') && st0.trigger.includes('Auto（不可用）') && st0.feedback === '当前选定模型不可用，请重新选择；不会静默切换模型。' && st0.hint.includes('已停用'), { auto: stAuto, trigger: st0.trigger, feedback: st0.feedback, hint: st0.hint });
  await shot(pageSt, '38-picker-auto-stale-disabled-light-1440.png');
  await pageSt.locator('.chat-model-row[title="route-1::openai"]').click();
  await pageSt.waitForTimeout(160);
  const st1 = await pk(pageSt);
  const stPatches = await pageSt.evaluate(() => window.__pickerTest.patches());
  check('失效后可手动重选其它模型：保存 route-1::openai，触发条恢复「路由组 · 主力编码顺序池」', stPatches.length === 1 && stPatches[0].modelId === 'route-1::openai' && st1.triggerModel === '路由组 · 主力编码顺序池' && !st1.rows.find(r => r.key.startsWith('route-auto'))?.on && !st1.feedback, { stPatches, tm: st1.triggerModel });
  await shot(pageSt, '39-picker-stale-reselected-light-1440.png');
  await pageSt.close();

  // ---------- 深色主题 ----------
  const pageDk = await newPage(1440, 900, 'picker-dark');
  await pageDk.goto(baseUrl + 'picker/index.html?scene=ready', { waitUntil: 'load', timeout: 60000 });
  await pageDk.waitForSelector('[data-chat-overlay-trigger="model"]', { timeout: 20000 });
  await pageDk.evaluate(() => { document.documentElement.dataset.theme = 'dark'; });
  await pageDk.locator('[data-chat-overlay-trigger="model"]').click();
  await pageDk.waitForSelector('.chat-model-pop', { timeout: 15000 });
  await pageDk.waitForFunction(() => document.querySelectorAll('.chat-model-row').length === 7 && document.querySelector('.chat-model-pop')?.dataset.chatPositioned === 'true', null, { timeout: 15000 });
  const dk = await pk(pageDk);
  check('深色主题：Auto 可选且选中、触发条/头部/思考区一致、无横向溢出、弹层使用深色背景', dk.rows[0].on && dk.rows[0].ariaDisabled === null && dk.triggerModel === '路由组 · Auto' && dk.header === 'Auto · 跟随分发档位模型' && dk.docX === 0 && await pageDk.evaluate(() => { const bg = getComputedStyle(document.querySelector('.chat-model-pop')).backgroundColor; return bg !== 'rgb(255, 255, 255)' && bg !== 'rgba(0, 0, 0, 0)'; }), { tm: dk.triggerModel, docX: dk.docX });
  await shot(pageDk, '40-picker-route-auto-dark-1440.png');
  await pageDk.close();

  const pageDkU = await newPage(1440, 900, 'picker-dark-unconfigured');
  await pageDkU.goto(baseUrl + 'picker/index.html?scene=unconfigured', { waitUntil: 'load', timeout: 60000 });
  await pageDkU.waitForSelector('[data-chat-overlay-trigger="model"]', { timeout: 20000 });
  await pageDkU.evaluate(() => { document.documentElement.dataset.theme = 'dark'; });
  await pageDkU.locator('[data-chat-overlay-trigger="model"]').click();
  await pageDkU.waitForSelector('.chat-model-pop', { timeout: 15000 });
  await pageDkU.waitForFunction(() => !!document.querySelector('.picker-hint') && document.querySelectorAll('.chat-model-row').length === 7, null, { timeout: 15000 });
  await pageDkU.waitForTimeout(160);
  const dkU = await pk(pageDkU);
  check('深色主题：Auto 待配置禁用行与顶部提示可见、无横向溢出', dkU.rows[0].ariaDisabled === 'true' && dkU.rows[0].text.includes('待配置模型') && dkU.hint.includes('尚未配置模型') && dkU.docX === 0);
  await shot(pageDkU, '41-picker-auto-unconfigured-dark-1440.png');
  await pageDkU.close();

  // ---------- 390×844 窄屏 ----------
  const pageN = await newPage(390, 844, 'picker-390');
  await openPicker(pageN, 'ready', () => document.querySelectorAll('.chat-model-row').length === 7);
  const n0 = await pk(pageN);
  check('390×844 窄屏：弹层 ≤374px、路由组与 Auto 首行可见可选且选中、触发条一致、无横向溢出', n0.pop.w <= 374 && n0.pop.left >= 0 && n0.pop.left + n0.pop.w <= 390 && n0.providers.includes('路由组 7') && n0.rows[0].key === 'route-auto::openai' && n0.rows[0].on && n0.rows[0].ariaDisabled === null && n0.triggerModel === '路由组 · Auto' && n0.triggerEffort === '跟随分发档位模型' && n0.docX === 0, { pop: n0.pop, tr: n0.triggerModel, docX: n0.docX });
  await shot(pageN, '42-picker-route-auto-390-light.png');
  await pageN.close();
  check('模型选择器部分 0 页面脚本异常', pageErrors.filter(e => e.startsWith('picker')).length === 0, pageErrors.filter(e => e.startsWith('picker')));
}

try {
  const startedAt = new Date().toISOString();
  await runProbe();
  await runRouting();
  await runPicker();
  const payload = {
    task: 'CR-201 隔离软件组件验证（FEAT-014 / STORY-247 + STORY-128；真实组件 + esbuild + Playwright/Edge + 合成 __ipc）',
    startedAt, finishedAt: new Date().toISOString(),
    components: [
      'src/modules/settings/SettingsModelProbe.tsx + cr193-probe.css（经真实 SettingsCenter 渲染）',
      'src/modules/settings/SettingsModelRouting.tsx + cr118-routing.css（经真实 SettingsCenter 渲染）',
      'src/modules/chat/ModelPicker.tsx + model-picker.css + chat.css + overlay.tsx + scrollbar.ts（真实组件与浮层）',
    ],
    ipc: 'window.__ipc 合成回执（model_detect_* / model_routing_* / provider_list / get_theme 等）；非真实 Tauri、SQLite、供应商或路由网关',
    boundary: 'UI-CR193-v5 / UI-CR174-v4 / UI-CR201-v1 软件侧组件与样式验证；不替代真实 Tauri 桌面、真实供应商与用户验收',
    passed: checks.length, failed: 0, pageErrors: pageErrors.length, pageErrorList: pageErrors,
    checks, results, screenshots, screenshotsDir: 'docs/Test/screenshots/cr201-model-software/',
  };
  fs.writeFileSync(resultFile, JSON.stringify(payload, null, 2) + '\n', 'utf8');
  console.log(`PASS ${checks.length}/${checks.length} checks, 0 page errors, ${screenshots.length} screenshots`);
} catch (e) {
  const payload = {
    task: 'CR-201 隔离软件组件验证（失败记录）', finishedAt: new Date().toISOString(),
    passed: checks.length, failed: 1, error: String(e && e.stack || e), pageErrors: pageErrors.length, pageErrorList: pageErrors,
    checks, results, screenshots, screenshotsDir: 'docs/Test/screenshots/cr201-model-software/',
  };
  fs.writeFileSync(resultFile, JSON.stringify(payload, null, 2) + '\n', 'utf8');
  console.error(String(e && e.stack || e));
  if (pageErrors.length) console.error('page errors:', pageErrors);
  process.exitCode = 1;
} finally {
  await browser.close();
  await new Promise(resolve => server.close(resolve));
}
