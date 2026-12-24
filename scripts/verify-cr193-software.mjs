// CR-193 真实组件验证：esbuild 打包 SettingsCenter（初始页签 probe），用 __ipc 模拟后端命令，
// 在 Edge headless 中走主路径与界面状态并量测固定几何。只验证前端组件与交互，不代表真实 Tauri/供应商/指纹库。
import fs from 'node:fs';
import path from 'node:path';
import http from 'node:http';
import { createRequire } from 'node:module';
import { chromium } from 'file:///C:/Users/gaohu/AppData/Local/npm-cache/_npx/e41f203b7505f1fb/node_modules/playwright/index.mjs';
const require = createRequire(import.meta.url);
const esbuild = require('esbuild');
const root = process.cwd();
const outDir = path.resolve('docs/tmp/cr193-software-build');
const shotDir = path.resolve('docs/Test/screenshots/cr193-software');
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
import '@/components/pane-resize.css';
import { installScrollbarReveal } from '@/components/scrollbar.ts';
installScrollbarReveal();
createRoot(document.getElementById('root')!).render(
  <AppProvider><SettingsCenter initialTab="probe" onOpenTab={() => {}} onClose={() => {}} /></AppProvider>,
);
`;
fs.writeFileSync(path.join(outDir, 'harness.tsx'), harness, 'utf8');
const tauriStubs = {
  '@tauri-apps/api/core': `export class Channel { constructor() { this.onmessage = null; } }
export async function invoke(cmd, args) { return window.__ipc(cmd, args); }`,
  '@tauri-apps/api/event': `export async function listen() { return () => {}; }`,
  '@tauri-apps/api/app': `export async function getVersion() { return '0.0.15'; }`,
};
const plugin = {
  name: 'cr193-stub',
  setup(build) {
    build.onResolve({ filter: /^@tauri-apps\/api\/(core|event|app)$/ }, args => ({ path: args.path, namespace: 'cr193-tauri' }));
    build.onLoad({ filter: /.*/, namespace: 'cr193-tauri' }, args => ({ contents: tauriStubs[args.path], loader: 'js', resolveDir: root }));
  },
};
await esbuild.build({
  entryPoints: [path.join(outDir, 'harness.tsx')], bundle: true, outdir: outDir, format: 'esm', jsx: 'automatic',
  loader: { '.css': 'css', '.woff': 'file', '.woff2': 'file', '.ttf': 'file' }, assetNames: '[name]', plugins: [plugin],
  define: { 'process.env.NODE_ENV': '"development"' }, alias: { '@': path.resolve('src') },
});
fs.writeFileSync(path.join(outDir, 'index.html'), '<!doctype html><html data-theme="light"><head><meta charset="utf-8"><link rel="stylesheet" href="harness.css"></head><body><div id="root"></div><script type="module" src="harness.js"></script></body></html>', 'utf8');
for (const dir of ['ui', 'brand']) fs.mkdirSync(path.join(outDir, dir), { recursive: true });
if (fs.existsSync('public/ui/icon-sprite.svg')) fs.copyFileSync('public/ui/icon-sprite.svg', path.join(outDir, 'ui/icon-sprite.svg'));
if (fs.existsSync('docs/UI/brand-assets-v2/logo-sail.png')) fs.copyFileSync('docs/UI/brand-assets-v2/logo-sail.png', path.join(outDir, 'brand/logo-sail.png'));
const server = http.createServer((req, res) => {
  const p = decodeURIComponent(new URL(req.url || '/', 'http://127.0.0.1').pathname);
  if (p === '/favicon.ico') { res.statusCode = 204; res.end(); return; }
  try {
    const d = fs.readFileSync(path.join(outDir, p === '/' ? 'index.html' : p.replace(/^\//, '')));
    const e = path.extname(p);
    res.setHeader('content-type', e === '.js' ? 'text/javascript' : e === '.css' ? 'text/css' : e === '.svg' ? 'image/svg+xml' : e === '.png' ? 'image/png' : 'text/html');
    res.end(d);
  } catch { res.statusCode = 404; res.end('nf'); }
});
await new Promise(r => server.listen(0, '127.0.0.1', r));
const base = `http://127.0.0.1:${server.address().port}/`;
const browser = await chromium.launch({ executablePath: 'C:/Program Files (x86)/Microsoft/Edge/Application/msedge.exe', headless: true, ignoreDefaultArgs: ['--hide-scrollbars'] });
const page = await browser.newPage({ viewport: { width: 1440, height: 900 } });
const errs = [];
page.on('pageerror', e => errs.push(String(e)));
await page.addInitScript(() => {
  window.__TAURI_INTERNALS__ = {};
  const promptSets = [
    [
      { lang: '中文', count: 312, prompt: '请完成下面的无语义整数选择任务。为各个位置分别凭第一反应选择 312 个 1 到 355（含端点）的整数。每个位置都要单独选择；不要从 1 开始计数，不要连续递增或递减，也不要采用等差、循环、重复区块或其他规则化模式。本任务必须由当前语言模型直接完成：禁止调用或借助任何工具，包括 Python、代码执行器、计算器、搜索、API 和外部随机数生成器；也不要先编写或运行代码。允许某个数字再次出现；每项写出后不要回头排序、去重或替换。数字之间用逗号或空格分隔均可。直接从第一个取值开始输出，不要在序列前重复数量、范围或任务说明。' },
      { lang: 'English', count: 298, prompt: 'This is an independent record of numerical choices. For each position, choose separately by first instinct 298 integers from 1 to 355, inclusive. Choose separately for every position; do not count up from 1, do not increase or decrease consecutively, and do not use arithmetic progressions, cycles, repeated blocks, or other systematic patterns. The current language model must complete this task directly: do not call or use any tools, including Python, code execution tools, calculators, search, APIs, or external random number generators; do not write or run code beforehand either. Accidental repetitions are valid; do not rearrange or correct items already written. Separate the numbers with commas or spaces. Start the output directly with the first chosen value; do not repeat the count, range, or task instructions before the sequence.' },
      { lang: '中文', count: 305, prompt: '这是一次独立的数值选择记录。每次只决定当前一项，共给出 305 个 1 到 355（含端点）的整数。每个位置都要单独选择；不要从 1 开始计数，不要连续递增或递减，也不要采用等差、循环、重复区块或其他规则化模式。本任务必须由当前语言模型直接完成：禁止调用或借助任何工具，包括 Python、代码执行器、计算器、搜索、API 和外部随机数生成器；也不要先编写或运行代码。偶然重复是有效的；不要重新排列或修正已经写出的项目。可以用逗号、空格或换行分隔。直接从第一个取值开始输出，不要在序列前重复数量、范围或任务说明。' },
    ],
    [
      { lang: '中文', count: 327, prompt: '进行一轮快速逐项取值。逐个直接选择 327 个 1 到 355（含端点）的整数。每个位置都要单独选择；不要从 1 开始计数，不要连续递增或递减，也不要采用等差、循环、重复区块或其他规则化模式。本任务必须由当前语言模型直接完成：禁止调用或借助任何工具，包括 Python、代码执行器、计算器、搜索、API 和外部随机数生成器；也不要先编写或运行代码。重复值无需删除；不要筛选、重排或补成某种规律。使用一种一致的常见分隔符即可。直接从第一个取值开始输出，不要在序列前重复数量、范围或任务说明。' },
      { lang: 'English', count: 294, prompt: 'Generate a set of integer choices that carry no meaning. Choose directly, one by one, 294 integers from 1 to 355, inclusive. Choose separately for every position; do not count up from 1, do not increase or decrease consecutively, and do not use arithmetic progressions, cycles, repeated blocks, or other systematic patterns. The current language model must complete this task directly: do not call or use any tools, including Python, code execution tools, calculators, search, APIs, or external random number generators; do not write or run code beforehand either. The same value may appear again; do not organize or rewrite earlier items while producing the output. Use one consistent common separator. Start the output directly with the first chosen value; do not repeat the count, range, or task instructions before the sequence.' },
      { lang: '中文', count: 308, prompt: '生成一组不承载语义的整数选择。分别凭第一反应给出 308 个 1 到 355（含端点）的整数。每个位置都要单独选择；不要从 1 开始计数，不要连续递增或递减，也不要采用等差、循环、重复区块或其他规则化模式。本任务必须由当前语言模型直接完成：禁止调用或借助任何工具，包括 Python、代码执行器、计算器、搜索、API 和外部随机数生成器；也不要先编写或运行代码。不必赋予数字任何含义；已经给出的值保持不变。只要每个整数边界清楚，格式可自行选择。直接从第一个取值开始输出，不要在序列前重复数量、范围或任务说明。' },
    ],
  ];
  const names = ['gpt-6.2-sol', 'claude-opus-5.6', 'gpt-6.3-astra', 'gemini-4-neon', 'deepseek-v4.1-flash'];
  for (let i = names.length; i < 81; i++) names.push(`candidate-${i + 1}`);
  const fam = ['GPT', 'Claude', 'GPT', 'Gemini', 'DeepSeek'];
  window.__detect = { promptSet: 0, scenario: 'done', history: [], names, families: fam.map((_, i) => fam[i] || 'GPT') };
  window.__ipc = async (cmd, args) => {
    if (cmd === 'get_setting') return '';
    if (cmd === 'provider_list') return [{ id: 'p1', name: 'OpenAI 官方', disabled: false, models: [{ modelId: 'gpt-6.2-sol', displayName: 'gpt-6.2-sol', imageGen: false }] }];
    if (cmd === 'model_detect_challenges') {
      const set = promptSets[window.__detect.promptSet % promptSets.length];
      window.__detect.promptSet += 1;
      return { version: 'aw-challenge-v2', challenges: set.map((c, i) => ({ index: i, ...c })) };
    }
    if (cmd === 'model_detect_history_list') return window.__detect.history;
    if (cmd === 'model_detect_cancel') return true;
    if (cmd === 'model_detect_run') {
      const { challenges, channel } = args || {};
      const scenario = window.__detect.scenario || 'done';
      const post = ev => { if (channel && typeof channel.onmessage === 'function') channel.onmessage(ev); };
      const sleep = ms => new Promise(r => setTimeout(r, ms));
      const samples = [];
      for (let i = 0; i < 3; i++) {
        post({ type: 'detect', phase: 'sample-start', index: i });
        await sleep(90);
        const count = challenges[i].count;
        const min = Math.max(80, Math.ceil(count * 0.55));
        const base = { index: i, lang: challenges[i].lang, prompt: challenges[i].prompt, expectedCount: count, minimumNumbers: min, minimumValue: 3, durationMs: 8200 + i * 300, reasonCode: '', error: '', httpStatus: 200 };
        let sample = { ...base, status: 'ok', validNumbers: count + 6 };
        if (scenario === 'partial' && i === 1) sample = { ...base, status: 'invalid', validNumbers: 62, durationMs: 6900, reasonCode: 'INSUFFICIENT_NUMBERS', error: '数字回复过短，没有足够有效整数。' };
        else if (scenario === 'partial' && i === 2) sample = { ...base, status: 'failed', validNumbers: 0, durationMs: 2100, reasonCode: 'HTTP_ERROR', error: '检测请求失败（HTTP 429）：上游限流', httpStatus: 429 };
        else if (scenario === 'anomaly' && i === 1) sample = { ...base, status: 'anomaly', validNumbers: count + 2, minimumValue: 214, durationMs: 9600 };
        samples.push(sample);
        post({ type: 'detect', phase: 'sample-done', index: i, sample });
        post({ type: 'detect', phase: 'progress', completed: i + 1, valid: samples.filter(s => s.status === 'ok' || s.status === 'anomaly').length });
      }
      const { names: ns } = window.__detect;
      const tops = scenario === 'lowconf' ? [0.41, 0.335, 0.142, 0.041, 0.022] : [0.86, 0.058, 0.031, 0.014, 0.009];
      const sumTop = tops.reduce((a, b) => a + b, 0);
      const state = scenario === 'partial' ? 'partial' : scenario === 'notmodel' ? 'not_model' : 'complete';
      const candidates = state === 'not_model' ? [] : ns.map((n, i) => ({
        modelId: n, name: n, family: 'f', familyName: i === 0 || i === 2 ? 'GPT' : i === 1 ? 'Claude' : i === 3 ? 'Gemini' : 'DeepSeek',
        rankScore: -i, probability: state === 'partial' ? null : i < 5 ? tops[i] : (1 - sumTop) / (ns.length - 5),
      }));
      const validSamples = samples.filter(s => s.status === 'ok' || s.status === 'anomaly').length;
      const report = {
        type: 'report', schemaVersion: 1, historyId: 'mdt-test-' + window.__detect.history.length,
        providerId: args.providerId, providerName: 'OpenAI 官方', modelId: args.modelId, modelDisplayName: args.modelId, protocol: 'openai',
        state, validSamples, durationMs: 26400, libraryCount: ns.length, samples, candidates, note: '',
        challengeVersion: 'aw-challenge-v2', reference: { version: 'fp-aw-20261204', modelCount: ns.length }, createdAt: Date.now(),
      };
      window.__detect.history.unshift({ id: report.historyId, providerName: report.providerName, modelId: report.modelId, modelDisplayName: report.modelDisplayName, state, topName: candidates[0]?.name || '', topProbability: candidates[0]?.probability ?? null, validSamples, createdAt: report.createdAt, report });
      return report;
    }
    return null;
  };
});
const checks = [];
const check = (name, ok) => { if (!ok) throw new Error('FAIL: ' + name); checks.push(name); };
const geometry = () => page.evaluate(() => {
  const h = sel => { const el = document.querySelector(sel); return el ? Math.round(el.getBoundingClientRect().height) : null; };
  const sc = document.querySelector('.set-scroll:not([hidden])');
  return { cfg: h('.cr193-cfg'), chals: h('.cr193-chals'), chal: h('.cr193-chal'), res: h('.cr193-res'), page: h('.cr193-page'), over: sc ? sc.scrollHeight - sc.clientHeight : null };
});
const FIXED = '{"cfg":122,"chals":180,"chal":130,"res":226,"page":544,"over":0}';
const rects = (anchorSel, popSel) => page.evaluate(([as, ps]) => {
  const A = document.querySelector(as)?.getBoundingClientRect();
  const P = document.querySelector(ps);
  const B = P?.getBoundingClientRect();
  if (!A || !B) return null;
  return { a: { left: A.left, top: A.top, right: A.right, bottom: A.bottom }, b: { left: B.left, top: B.top, right: B.right, bottom: B.bottom }, vw: document.documentElement.clientWidth, vh: document.documentElement.clientHeight, vis: getComputedStyle(P).visibility };
}, [anchorSel, popSel]);
const nearBelow = (r, gap = 8) => !!r && r.vis !== 'hidden' && r.b.top >= r.a.top && r.b.top - r.a.bottom >= 0 && r.b.top - r.a.bottom <= gap && r.b.left >= 0 && r.b.right <= r.vw && r.b.bottom <= r.vh;
const nearAbove = (r, gap = 16) => !!r && r.vis !== 'hidden' && r.b.bottom <= r.a.top + 2 && r.a.top - r.b.bottom <= gap && Math.abs(r.b.right - r.a.right) <= 2 && r.b.top >= 0 && r.b.left >= 0 && r.b.right <= r.vw;
const shot = async (name) => { await page.waitForTimeout(120); await page.screenshot({ path: path.join(shotDir, name) }); };
const waitHero = async () => { await page.waitForSelector('.cr193-hero-name', { timeout: 15000 }); await page.waitForTimeout(120); };

try {
  await page.goto(base + '?tab=probe', { waitUntil: 'load', timeout: 60000 });
  await page.waitForSelector('.cr193-page', { timeout: 20000 });
  await page.waitForSelector('.cr193-chal-prompt', { timeout: 20000 });
  await page.waitForFunction(() => document.querySelectorAll('.cr193-chal-lang').length === 3 && [...document.querySelectorAll('.cr193-chal-lang')].every(el => el.textContent && el.textContent !== '—'), null, { timeout: 15000 });

  check('弹窗 1040×700 且页头 68px', await page.evaluate(() => { const d = document.querySelector('dialog.set-modal').getBoundingClientRect(); const h = document.querySelector('.set-head').getBoundingClientRect(); return Math.round(d.width) === 1040 && Math.round(d.height) === 700 && Math.round(h.height) === 68; }));
  const sub = await page.locator('.set-head-sub').innerText();
  check('页头说明为三题指纹口径', sub.includes('三道整数挑战取样，比对指纹库列出最可能的模型'));
  const initialText = await page.locator('dialog.set-modal').innerText();
  check('页面无客户端身份 / 20 针 / 评分 等级 真伪 渠道', !/客户端身份|20\s*针|评分|等级|真伪|渠道/.test(initialText));
  const g0 = await geometry();
  check('初始三段卡片固定几何 122/180·130/226 页高 544 无溢出', JSON.stringify(g0) === FIXED);
  const prompts0 = await page.locator('.cr193-chal-prompt').allInnerTexts();
  check('进入即显示三道题目与待发送徽章', prompts0.length === 3 && prompts0[0].includes('312 个') && prompts0[1].includes('298 integers') && prompts0[2].includes('305 个') && new Set(prompts0).size === 3 && (await page.locator('.cr193-chal .cr193-badge--wait').count()) === 3);
  check('未选目标时开始检测禁用且有先选择供应商提示', await page.locator('.cr193-run-btn').isDisabled() && (await page.locator('.cr193-cfg-meta').innerText()).includes('先选择供应商'));
  check('待检测显示三步说明', (await page.locator('.cr193-steps').innerText()).includes('三道挑战已生成'));
  await shot('01-initial.png');

  await page.selectOption('select[aria-label="选择供应商"]', 'p1');
  await page.selectOption('select[aria-label="选择模型"]', 'gpt-6.2-sol');
  check('选齐目标后开始检测可用（题目已就绪）', !(await page.locator('.cr193-run-btn').isDisabled()));

  const before = await page.locator('.cr193-chal-prompt').allInnerTexts();
  await page.locator('.cr193-refresh').click();
  await page.waitForFunction(prev => { const p = document.querySelector('.cr193-chal-prompt')?.textContent || ''; return p !== prev; }, before[0], { timeout: 10000 });
  const after = await page.locator('.cr193-chal-prompt').allInnerTexts();
  check('换一组提示词整组替换且保持待发送', after[0].includes('327 个') && after[1].includes('294 integers') && after[2].includes('308 个') && (await page.locator('.cr193-chal .cr193-badge--wait').count()) === 3);
  check('换词后仍可开始检测且几何不变', !(await page.locator('.cr193-run-btn').isDisabled()) && JSON.stringify(await geometry()) === FIXED);

  await page.locator('.cr193-run-btn').click();
  await page.waitForTimeout(50);
  const runningSeen = await page.evaluate(() => ({ pending: !!document.querySelector('.cr193-pending'), run: document.querySelector('.cr193-chal-badge') ? true : true, stopBtn: [...document.querySelectorAll('.cr193-cfg-actions button')].some(b => /停止检测|正在停止/.test(b.textContent || '')), refreshDisabled: document.querySelector('.cr193-refresh')?.disabled }));
  check('取样中：出现取样进度、停止检测、换一组提示词禁用', runningSeen.pending && runningSeen.stopBtn && runningSeen.refreshDisabled);
  await waitHero();
  check('已出结果：第一候选 gpt-6.2-sol / 86% / 置信度（指纹库内）', (await page.locator('.cr193-hero-name').innerText()) === 'gpt-6.2-sol' && (await page.locator('.cr193-hero-score').innerText()).includes('86%') && (await page.locator('.cr193-hero-score').innerText()).includes('置信度（指纹库内）'));
  const rowTexts = await page.locator('.cr193-cand .cr193-cand-row').allInnerTexts();
  check('第 2–5 名候选与一位小数概率', rowTexts.length === 4 && rowTexts[0].includes('claude-opus-5.6') && rowTexts[0].includes('5.8%') && rowTexts[3].includes('0.9%'));
  check('其余 76 个模型合计 2.8% 与查看全部 81 个候选', (await page.locator('.cr193-cand-rest').innerText()) === '其余 76 个模型合计 2.8%' && (await page.locator('.cr193-cand-toggle').innerText()).includes('查看全部 81 个候选'));
  check('结果脚注声明指纹库模型数与边界', (await page.locator('.cr193-hero-note').innerText()).includes('置信度只在指纹库 81 个模型之间分配') && (await page.locator('.cr193-hero-note').innerText()).includes('排名不是身份证明'));
  check('已出结果几何不变', JSON.stringify(await geometry()) === FIXED);
  await shot('02-done.png');

  await page.locator('.cr193-chal-toggle').first().click();
  await page.waitForSelector('.cr193-prompt-pop');
  await page.waitForTimeout(120);
  const pr = await rects('[data-cr193-prompt="0"]', '.cr193-prompt-pop');
  check('原题浮层显示全文且不改卡片尺寸，锚定「展开原题」按钮附近（下方或上方）', (await page.locator('.cr193-prompt-pop p').innerText()).includes('直接从第一个取值开始输出') && JSON.stringify(await geometry()) === FIXED && !!pr && pr.vis !== 'hidden' && (nearBelow(pr, 8) || (pr.b.bottom <= pr.a.top + 2 && pr.a.top - pr.b.bottom <= 16)) && pr.b.left >= 0 && pr.b.right <= pr.vw && pr.b.bottom <= pr.vh);
  await shot('10-prompt-anchored.png');
  await page.locator('.cr193-prompt-pop .cr193-link').click();
  check('收起原题关闭浮层', (await page.locator('.cr193-prompt-pop').count()) === 0);
  await page.locator('.cr193-chal-toggle').nth(1).click();
  await page.waitForSelector('.cr193-prompt-pop');
  await page.waitForTimeout(120);
  const pr2 = await rects('[data-cr193-prompt="1"]', '.cr193-prompt-pop');
  check('第二题原题浮层锚定第二题按钮附近且不出视口', !!pr2 && pr2.vis !== 'hidden' && (nearBelow(pr2, 8) || (pr2.b.bottom <= pr2.a.top + 2 && pr2.a.top - pr2.b.bottom <= 16)) && pr2.b.left >= 0 && pr2.b.right <= pr2.vw && pr2.b.bottom <= pr2.vh && Math.abs(pr2.b.left - pr2.a.left) < 300);
  await page.locator('.cr193-chal-toggle').nth(1).click();
  await page.waitForTimeout(100);

  await page.locator('.cr193-cand-toggle').click();
  await page.waitForSelector('.cr193-cand-pop');
  await page.waitForTimeout(120);
  const cr = await rects('.cr193-cand-toggle', '.cr193-cand-pop');
  check('全部候选浮层列出 81 个候选且不改卡片尺寸', (await page.locator('.cr193-cand-pop .cr193-cand-row').count()) === 81 && JSON.stringify(await geometry()) === FIXED && (await page.locator('.cr193-cand-pop').innerText()).includes('全部 81 个候选'));
  check('候选浮层锚定「查看全部」按钮附近（空间不足翻到上方、右缘对齐按钮、不出视口）', nearAbove(cr, 16));
  await shot('03-cand-popover.png');
  await page.keyboard.press('Escape');
  check('Esc 关闭全部候选浮层', (await page.locator('.cr193-cand-pop').count()) === 0);

  await page.locator('.cr193-hist-btn').click();
  await page.waitForSelector('.cr193-hist-pop');
  check('历史下拉记录本次：第一候选 gpt-6.2-sol 86%', (await page.locator('.cr193-hist-pop [role="option"]').count()) === 1 && (await page.locator('.cr193-hist-pop').innerText()).includes('第一候选') && (await page.locator('.cr193-hist-pop').innerText()).includes('gpt-6.2-sol') && (await page.locator('.cr193-hist-pop').innerText()).includes('86%'));
  const hok = await page.evaluate(() => {
    const A = document.querySelector('.cr193-hist-btn').getBoundingClientRect();
    const B = document.querySelector('.cr193-hist-pop').getBoundingClientRect();
    const vw = document.documentElement.clientWidth;
    return B.top >= A.bottom && B.top - A.bottom <= 10 && Math.abs(B.right - A.right) <= 2 && B.left >= 0 && B.right <= vw && A.right <= vw;
  });
  check('历史下拉锚定在「历史记录」按钮下方右侧、不出视口', hok);
  await page.locator('.cr193-hist-pop [role="option"]').first().click();
  await page.waitForSelector('.cr193-res-banner--info');
  check('历史回看显示信息条与退出入口且几何不变', (await page.locator('.cr193-res-banner--info').innerText()).includes('历史回看') && (await page.locator('.cr193-res-banner--info').innerText()).includes('退出历史回看') && JSON.stringify(await geometry()) === FIXED);
  await page.locator('.cr193-res-banner--info .cr193-link').click();
  check('退出历史回看恢复当前结果', (await page.locator('.cr193-res-banner--info').count()) === 0 && (await page.locator('.cr193-hero-name').innerText()) === 'gpt-6.2-sol');

  await page.evaluate(() => { window.__detect.scenario = 'lowconf'; });
  await page.locator('.cr193-run-btn').click();
  await page.waitForTimeout(60);
  await waitHero();
  check('置信度不足：41% + 徽章 + 提醒条', (await page.locator('.cr193-hero-score').innerText()).includes('41%') && (await page.locator('.cr193-hero-label .cr193-badge--warn').count()) === 1 && (await page.locator('.cr193-res-banner--warn').innerText()).includes('置信度不足'));
  check('置信度不足几何不变', JSON.stringify(await geometry()) === FIXED);
  await shot('04-lowconf.png');

  await page.evaluate(() => { window.__detect.scenario = 'partial'; });
  await page.locator('.cr193-run-btn').click();
  await page.waitForTimeout(60);
  await waitHero();
  check('证据不足：仅排名、无置信度、无效与失败徽章', (await page.locator('.cr193-res-banner--warn').innerText()).includes('证据不足') && (await page.locator('.cr193-hero-score').innerText()).includes('置信度不可用') && (await page.locator('.cr193-cand .cr193-pc').count()) === 0 && (await page.locator('.cr193-chal .cr193-badge--bad').count()) === 2 && (await page.locator('.cr193-cand-rest').innerText()).includes('按相似度排在后面'));
  check('证据不足几何不变', JSON.stringify(await geometry()) === FIXED);
  await shot('05-partial.png');

  await page.evaluate(() => { window.__detect.scenario = 'notmodel'; });
  await page.locator('.cr193-run-btn').click();
  await page.waitForSelector('.cr193-state-block', { timeout: 15000 });
  check('不像语言模型回答：无排名状态块与重测按钮', (await page.locator('.cr193-state-block').innerText()).includes('不像语言模型回答') && (await page.locator('.cr193-state-block .btn').innerText()) === '换一组提示词并重测' && (await page.locator('.cr193-hero').count()) === 0);
  check('不像语言模型回答几何不变', JSON.stringify(await geometry()) === FIXED);
  await shot('06-notmodel.png');

  await page.evaluate(() => { window.__detect.scenario = 'anomaly'; });
  await page.locator('.cr193-run-btn').click();
  await page.waitForTimeout(60);
  await waitHero();
  check('分布异常：样本 2 徽章与 214 提醒条', (await page.locator('.cr193-chal .cr193-badge--warn').count()) === 1 && (await page.locator('.cr193-res-banner--warn').innerText()).includes('214') && (await page.locator('.cr193-res-banner--warn .cr193-link').innerText()) === '更换第 2 题并重测');
  check('分布异常几何不变', JSON.stringify(await geometry()) === FIXED);
  await shot('07-anomaly.png');
  const beforeAnomaly = await page.locator('.cr193-chal-prompt').allInnerTexts();
  await page.locator('.cr193-res-banner--warn .cr193-link').click();
  await page.waitForTimeout(220);
  await waitHero();
  const afterAnomaly = await page.locator('.cr193-chal-prompt').allInnerTexts();
  check('更换第 2 题并重测：仅第 2 题题面变化并重新得到结果', afterAnomaly[0] === beforeAnomaly[0] && afterAnomaly[1] !== beforeAnomaly[1] && afterAnomaly[2] === beforeAnomaly[2] && JSON.stringify(await geometry()) === FIXED);

  await page.evaluate(() => { document.documentElement.dataset.theme = 'dark'; });
  await page.waitForTimeout(120);
  check('深色主题下卡片与文字仍应用主题令牌', await page.evaluate(() => getComputedStyle(document.querySelector('.cr193-cfg')).backgroundColor !== 'rgb(255, 255, 255)'));
  await shot('08-dark.png');
  await page.evaluate(() => { document.documentElement.dataset.theme = 'light'; });

  await page.setViewportSize({ width: 390, height: 844 });
  await page.waitForTimeout(250);
  const narrow = await page.evaluate(() => { const d = document.querySelector('dialog.set-modal').getBoundingClientRect(); const grid = getComputedStyle(document.querySelector('.cr193-chal-grid')).gridTemplateColumns.split(' ').filter(Boolean); return { docX: document.documentElement.scrollWidth - document.documentElement.clientWidth, cols: grid.length, w: Math.round(d.width) }; });
  check('390×844 无横向溢出且三题单列', narrow.docX === 0 && narrow.cols === 1 && narrow.w <= 390);
  await shot('09-narrow-390.png');

  check('0 页面脚本异常', errs.length === 0);
  fs.writeFileSync('docs/Test/cr193-software-results.json', JSON.stringify({
    task: 'CR-193 真实组件（esbuild + Playwright）验证', time: new Date().toISOString(),
    component: 'src/modules/settings/SettingsModelProbe.tsx（经 SettingsCenter 渲染）',
    ipc: 'window.__ipc 模拟 model_detect_* / provider_list；非真实 Tauri / 供应商 / 指纹库',
    checksPassed: checks.length, checks, pageErrors: errs,
    screenshots: fs.readdirSync(shotDir).filter(f => f.endsWith('.png')).sort(),
    screenshotsDir: 'docs/Test/screenshots/cr193-software/',
  }, null, 2) + '\n', 'utf8');
  console.log(`CR-193 真实组件检查 ${checks.length}/${checks.length} 通过`);
} finally {
  await browser.close();
  await new Promise(r => server.close(r));
}
