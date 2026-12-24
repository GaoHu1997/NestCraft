// CR-193 UI-CR193-v2 设计稿验证（只验证可操作设计稿，不代表正式软件）。
import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';
import { pathToFileURL } from 'node:url';
import { chromium } from 'file:///C:/Users/gaohu/AppData/Local/npm-cache/_npx/e41f203b7505f1fb/node_modules/playwright/index.mjs';

const root = process.cwd();
const file = path.join(root, 'docs/UI/probe-cr193/index.html');
const shotDir = path.join(root, 'docs/Test/screenshots/cr193-design');
fs.mkdirSync(shotDir, { recursive: true });
const hash = crypto.createHash('sha256').update(fs.readFileSync(file)).digest('hex').toUpperCase();
const url = pathToFileURL(file).href;
const browser = await chromium.launch({ executablePath: 'C:/Program Files (x86)/Microsoft/Edge/Application/msedge.exe', headless: true });
const page = await browser.newPage({ viewport: { width: 1440, height: 900 }, deviceScaleFactor: 2 });
const errors = [];
page.on('pageerror', e => errors.push(String(e)));
const checks = [];
const check = (name, ok) => { if (!ok) throw new Error('FAIL: ' + name); checks.push(name); };
const shot = async (name) => { await page.waitForTimeout(180); await page.locator('.stage').screenshot({ path: path.join(shotDir, name) }); };
const overflow = () => page.evaluate(() => { const el = document.querySelector('.scroll'); return { over: el.scrollHeight - el.clientHeight, docX: document.documentElement.scrollWidth - document.documentElement.clientWidth }; });
const geometry = () => page.evaluate(() => {
  const sz = (sel) => { const el = document.querySelector(sel); if (!el) return null; const b = el.getBoundingClientRect(); return Math.round(b.height); };
  return { cfg: sz('.cfg'), chals: sz('.chals'), chal: sz('.chal'), res: sz('.res'), page: sz('.probe-page') };
});
const geoKey = (g) => JSON.stringify(g);
const FIXED = '{"cfg":122,"chals":180,"chal":130,"res":226,"page":544}';

try {
  /* ---------- 主状态：已出结果 ---------- */
  await page.goto(url + '?scene=done', { waitUntil: 'load' });
  const layout = await page.evaluate(() => {
    const modal = document.querySelector('.set-modal').getBoundingClientRect();
    const head = document.querySelector('.set-head').getBoundingClientRect();
    return { mw: Math.round(modal.width), mh: Math.round(modal.height), head: Math.round(head.height), nav: document.querySelectorAll('#navlist button').length, navW: Math.round(document.querySelector('.nav').getBoundingClientRect().width) };
  });
  check('弹窗 1040×700', layout.mw === 1040 && layout.mh === 700);
  check('页头 68px 且左栏 224px / 7 项菜单', layout.head === 68 && layout.navW === 224 && layout.nav === 7);
  check('页头标题与说明为三题指纹口径', (await page.locator('#title').innerText()) === '模型检测' && (await page.locator('#sub').innerText()).includes('三道整数挑战取样'));
  const contentText = await page.locator('#content').innerText();
  check('页面不再出现 20 针 / 评分 / 等级 / 真伪 / 渠道 / 客户端身份', !contentText.match(/20\s*针|评分|等级|真伪|渠道|客户端身份/));
  check('配置卡：供应商/模型/重新检测/历史记录，且无身份胶囊', await page.locator('.cfg select').count() === 2 && (await page.locator('.cfg-actions').innerText()).includes('重新检测') && await page.locator('#histBtn').count() === 1 && await page.locator('.cfg .chip').count() === 0);
  check('三道挑战：3 张卡、3 个有效徽章、换一组提示词按钮', await page.locator('.chal-grid .chal').count() === 3 && await page.locator('.chal .badge.ok').count() === 3 && (await page.locator('[data-act="refresh"]').innerText()).includes('换一组提示词'));
  const prompts = await page.locator('.chal-prompt').allInnerTexts();
  check('三道题目文本真实且各不相同', prompts.length === 3 && prompts[0].includes('312 个') && prompts[1].includes('298 integers') && prompts[2].includes('305 个') && new Set(prompts).size === 3);
  check('题目行固定 2 行高（37px）并带展开原题', await page.evaluate(() => Math.round(document.querySelector('.chal-prompt').getBoundingClientRect().height) === 37) && await page.locator('.chal-toggle').count() === 3);
  check('结果卡：第一候选 gpt-6.2-sol / 86% / 置信度（指纹库内）', (await page.locator('.hero-name').innerText()) === 'gpt-6.2-sol' && (await page.locator('.hero-score').innerText()).includes('86%') && (await page.locator('.hero-score').innerText()).includes('置信度（指纹库内）'));
  const rows = await page.locator('.cand-row').allInnerTexts();
  check('默认列出第 2–5 名且带一位小数概率', rows.length === 4 && rows[0].includes('claude-opus-5.6') && rows[0].includes('5.8%') && rows[3].includes('deepseek-v4.1-flash') && rows[3].includes('0.9%'));
  check('显示其余模型合计与查看全部 89 个候选', (await page.locator('.cand-rest').innerText()) === '其余 84 个模型合计 2.8%' && (await page.locator('.cand-toggle').innerText()).includes('查看全部 89 个候选'));
  check('结果脚注移入第一候选列并声明库内概率与身份边界', (await page.locator('.hero-note').innerText()).includes('合计 100%，不包含库外模型') && (await page.locator('.hero-note').innerText()).includes('排名不是身份证明'));
  check('主状态卡片定高（配置 122 / 挑战 180·单卡 130 / 结果 226 / 页 544）', geoKey(await geometry()) === FIXED);
  check('主状态无纵向/横向溢出', (await overflow()).over <= 0 && (await overflow()).docX === 0);
  await shot('01-done-light.png');

  /* ---------- 其余状态：内容 + 固定几何 ---------- */
  const sceneChecks = {
    idle: async () => (await page.locator('.chal .badge.wait').count()) === 3 && (await page.locator('.chal .badge').first().innerText()).includes('待发送') && (await page.locator('.steps').innerText()).includes('三道挑战已生成') && (await page.locator('.cfg-actions').innerText()).includes('开始检测') && await page.locator('.cfg-actions .btn.primary').isDisabled() && await page.locator('.chal-prompt').count() === 3,
    running: async () => (await page.locator('.chal .badge.run').count()) === 1 && (await page.locator('.pending').innerText()).includes('正在取样') && await page.locator('[role="progressbar"]').getAttribute('aria-valuenow') === '1' && (await page.locator('.cfg-actions').innerText()).includes('停止检测') && await page.locator('.chal .badge.wait').count() === 1 && await page.locator('[data-act="refresh"]').isDisabled(),
    lowconf: async () => (await page.locator('.res-banner').innerText()).includes('置信度不足') && (await page.locator('.hero-label .badge.warn').count()) === 1 && (await page.locator('.hero-score').innerText()).includes('41%'),
    partial: async () => (await page.locator('.chal .badge.bad').count()) === 2 && (await page.locator('.res-banner').innerText()).includes('证据不足') && (await page.locator('.hero-score').innerText()).includes('置信度不可用') && await page.locator('.cand-row .pc').count() === 0 && (await page.locator('.res-meta').innerText()).includes('仅排名') && (await page.locator('.chal-stat .err').count()) === 2,
    notmodel: async () => (await page.locator('.notmodel').innerText()).includes('不像语言模型回答') && (await page.locator('.notmodel .btn').innerText()) === '换一组提示词并重测' && await page.locator('.hero').count() === 0,
    anomaly: async () => (await page.locator('.chal .badge.warn').count()) === 1 && (await page.locator('.res-banner').innerText()).includes('214') && (await page.locator('.res-banner .link').innerText()) === '更换第 2 题并重测' && (await page.locator('.chal.warn').count()) === 1,
    history: async () => (await page.locator('.res-banner.info').innerText()).includes('历史回看 · 2026-12-24 10:32') && (await page.locator('.res-banner.info .link').innerText()) === '退出历史回看' && await page.locator('.hist-pop[role="listbox"]').count() === 1 && await page.locator('.hist-pop [role="option"]').count() === 7 && await page.locator('.hist-pop [role="option"]').first().getAttribute('aria-selected') === 'true' && (await page.locator('.hero-score').innerText()).includes('86%'),
    error: async () => (await page.locator('.cfg-meta[role="alert"]').innerText()).includes('读取供应商配置失败') && (await page.locator('.cfg-meta .link').innerText()) === '重试' && await page.locator('.cfg select').first().isDisabled()
  };
  const shotNames = { idle: '02-idle-light.png', running: '03-running-light.png', lowconf: '04-lowconf-light.png', partial: '05-partial-light.png', notmodel: '06-notmodel-light.png', anomaly: '07-anomaly-light.png', history: '08-history-light.png', error: '09-error-light.png' };
  for (const [s, fn] of Object.entries(sceneChecks)) {
    await page.goto(url + '?scene=' + s, { waitUntil: 'load' });
    check(`状态 ${s}：关键内容`, await fn());
    check(`状态 ${s}：卡片与数据变化无关的固定几何`, geoKey(await geometry()) === FIXED);
    const o = await overflow();
    check(`状态 ${s}：1440×900 一屏内无溢出`, o.over <= 0 && o.docX === 0);
    await shot(shotNames[s]);
  }

  /* ---------- 原题浮层：锚定按钮附近、不改卡片尺寸 ---------- */
  const near = (a, b, gap = 6) => b.top >= a.top - 2 && b.left >= a.left - 24 && b.top - a.bottom <= gap + 2 && b.left - a.left <= 60;
  await page.goto(url + '?scene=done', { waitUntil: 'load' });
  await page.locator('.chal-toggle').first().click();
  await page.waitForTimeout(180);
  const pt = await page.evaluate(() => { const A = document.querySelector('.chal-toggle[data-i="0"]').getBoundingClientRect(); const B = document.querySelector('.prompt-pop').getBoundingClientRect(); return { a: { left: A.left, top: A.top, bottom: A.bottom }, b: { left: B.left, top: B.top, bottom: B.bottom, right: B.right }, vw: innerWidth, vh: innerHeight }; });
  check('展开原题：原题浮层锚定在「展开原题」按钮下方附近并显示全文，卡片尺寸不变', await page.locator('.prompt-pop[role="dialog"]').count() === 1 && await page.locator('.prompt-mask').count() === 0 && (await page.locator('.prompt-pop p').innerText()).includes('直接从第一个取值开始输出') && geoKey(await geometry()) === FIXED && await page.locator('.chal-toggle').first().getAttribute('aria-expanded') === 'true' && near(pt.a, pt.b) && pt.b.left >= 0 && pt.b.right <= pt.vw && pt.b.bottom <= pt.vh);
  await shot('13-done-promopt-dialog.png');
  await page.keyboard.press('Escape');
  await page.waitForTimeout(120);
  check('Esc 关闭原题浮层且恢复折叠态', await page.locator('.prompt-pop').count() === 0 && await page.locator('.chal-toggle').first().getAttribute('aria-expanded') === 'false');
  await page.locator('.chal-toggle').nth(1).click();
  await page.waitForTimeout(180);
  const pt2 = await page.evaluate(() => { const A = document.querySelector('.chal-toggle[data-i="1"]').getBoundingClientRect(); const B = document.querySelector('.prompt-pop').getBoundingClientRect(); return { a: { left: A.left, top: A.top, bottom: A.bottom }, b: { left: B.left, top: B.top, bottom: B.bottom, right: B.right }, vw: innerWidth, vh: innerHeight }; });
  check('第二题原题浮层锚定在第二题按钮下方且不越出视口', near(pt2.a, pt2.b) && pt2.b.right <= pt2.vw && pt2.b.bottom <= pt2.vh && pt2.b.left < pt2.vw - 300);
  await page.locator('.chal-toggle').nth(1).click();
  await page.waitForTimeout(120);

  /* ---------- 全部候选浮层：锚定按钮附近、不改卡片尺寸，内部滚动 ---------- */
  await page.locator('.cand-toggle').click();
  await page.waitForTimeout(200);
  const pop = await page.evaluate(() => { const p = document.querySelector('.cand-pop'); const A = document.querySelector('.cand-toggle').getBoundingClientRect(); const B = p.getBoundingClientRect(); return { rows: document.querySelectorAll('.cand-pop .cand-row').length, over: p.scrollHeight - p.clientHeight, last: [...document.querySelectorAll('.cand-pop .cand-row')].slice(-1)[0].textContent, first: document.querySelector('.cand-pop .cand-row').textContent, a: { left: A.left, top: A.top, bottom: A.bottom, right: A.right }, b: { left: B.left, top: B.top, bottom: B.bottom, right: B.right }, vw: innerWidth, vh: innerHeight }; });
  check('查看全部候选：89 行浮层、首行 86%、末行与未列完尾部标注 <0.1%', await page.locator('.cand-pop[role="dialog"]').count() === 1 && pop.rows === 89 && pop.first.includes('gpt-6.2-sol') && pop.first.includes('86%') && pop.last.includes('mistral-5-nano') && pop.last.includes('<0.1%') && await page.locator('.cand-toggle').getAttribute('aria-expanded') === 'true');
  check('候选浮层锚定在「查看全部」按钮附近：下方放不下翻到上方，右缘对齐按钮并留在视口内', pop.b.bottom <= pop.a.top - 2 && pop.a.top - pop.b.bottom <= 10 && Math.abs(pop.b.right - pop.a.right) <= 2 && pop.b.top >= 0 && pop.b.left >= 0 && pop.b.right <= pop.vw);
  check('候选浮层真实溢出可滚动，且结果卡高度不变', pop.over > 500 && geoKey(await geometry()) === FIXED);
  await shot('12-done-cand-popover.png');
  const sb0 = await page.evaluate(() => { const el = document.querySelector('.cand-pop'); return { cls: el.classList.contains('scrollbar-active'), color: getComputedStyle(el).scrollbarColor }; });
  check('UI-SCROLL-001 初始：滑块透明、无活动类', sb0.cls === false && /rgba\(0, 0, 0, 0\)|transparent|auto/.test(sb0.color));
  await page.evaluate(() => { const el = document.querySelector('.cand-pop'); el.scrollTop = 240; });
  await page.waitForTimeout(120);
  const sb1 = await page.evaluate(() => { const el = document.querySelector('.cand-pop'); return { cls: el.classList.contains('scrollbar-active'), color: getComputedStyle(el).scrollbarColor, top: el.scrollTop }; });
  check('UI-SCROLL-001 滚动中：目标浮层显现、主滚动区不被唤醒', sb1.cls === true && sb1.top > 0 && !/rgba\(0, 0, 0, 0\) rgba\(0, 0, 0, 0\)|transparent transparent/.test(sb1.color) && await page.evaluate(() => document.querySelector('.scroll').classList.contains('scrollbar-active') === false));
  await page.waitForTimeout(850);
  check('UI-SCROLL-001 停止 700ms 后：滑块隐藏', await page.evaluate(() => document.querySelector('.cand-pop').classList.contains('scrollbar-active')) === false);
  await page.keyboard.press('Escape');
  await page.waitForTimeout(120);
  check('Esc 关闭候选浮层', await page.locator('.cand-pop').count() === 0);

  /* ---------- 历史记录下拉 ---------- */
  await page.locator('#histBtn').click();
  await page.waitForTimeout(120);
  check('历史记录下拉：role=listbox、7 条、默认无选中', await page.locator('.hist-pop[role="listbox"]').count() === 1 && await page.locator('.hist-pop [role="option"]').count() === 7 && await page.locator('.hist-pop [role="option"][aria-selected="true"]').count() === 0);
  const histSb = await page.evaluate(() => { const p = document.querySelector('.hist-pop'); return { over: p.scrollHeight - p.clientHeight, mainActive: document.querySelector('.scroll').classList.contains('scrollbar-active'), popActive: p.classList.contains('scrollbar-active') }; });
  check('嵌套滚动隔离：历史下拉自身溢出且初始不唤醒其它滚动区', histSb.over > 0 && histSb.mainActive === false && histSb.popActive === false);
  await page.evaluate(() => { const p = document.querySelector('.hist-pop'); p.scrollTop = 40; });
  await page.waitForTimeout(120);
  const histSb1 = await page.evaluate(() => ({ mainActive: document.querySelector('.scroll').classList.contains('scrollbar-active'), popActive: document.querySelector('.hist-pop').classList.contains('scrollbar-active') }));
  check('嵌套滚动隔离：仅历史下拉显现', histSb1.popActive === true && histSb1.mainActive === false);
  await page.waitForTimeout(850);
  check('历史下拉停止后自动隐藏', await page.evaluate(() => document.querySelector('.hist-pop').classList.contains('scrollbar-active')) === false);
  await page.keyboard.press('Escape');
  await page.waitForTimeout(120);
  check('Esc 关闭历史下拉且卡片尺寸不变', await page.locator('.hist-pop').count() === 0 && geoKey(await geometry()) === FIXED);

  /* ---------- 换一组提示词 ---------- */
  const before = await page.locator('.chal-prompt').allInnerTexts();
  await page.locator('[data-act="refresh"]').click();
  await page.waitForTimeout(220);
  const after = await page.locator('.chal-prompt').allInnerTexts();
  check('换一组提示词：三题文本整组替换且互不相同', JSON.stringify(before) !== JSON.stringify(after) && after[0].includes('327 个') && after[1].includes('294 integers') && after[2].includes('308 个') && new Set(after).size === 3);
  check('换一组提示词后回到待检测：三题待发送、结果清空、目标保留可开始', await page.evaluate(() => document.body.dataset.scene === 'idle') && (await page.locator('.chal .badge').first().innerText()).includes('待发送') && await page.locator('.step').count() === 3 && (await page.locator('.cfg-meta').innerText()).includes('已更换提示词，等待开始检测') && await page.locator('.cfg-actions .btn.primary').isDisabled() === false && await page.evaluate(() => document.querySelectorAll('.cfg select')[1].value === 'gpt-6.2-sol'));
  check('换一组提示词未改变任何卡片尺寸', geoKey(await geometry()) === FIXED);
  await shot('14-done-refreshed-idle.png');
  const again = await page.locator('[data-act="refresh"]').click();
  await page.waitForTimeout(180);
  const back = await page.locator('.chal-prompt').allInnerTexts();
  check('再次换词可循环回到另一组', JSON.stringify(back) === JSON.stringify(before));

  /* ---------- 菜单 / 主题 ---------- */
  await page.goto(url + '?scene=done', { waitUntil: 'load' });
  await page.locator('#navlist button', { hasText: '模型管理' }).click();
  check('切换到模型管理：统一壳与说明不变', (await page.locator('#title').innerText()) === '模型管理' && await page.locator('#sub').innerText() === '供应商、密钥、端点与模型配置。');
  await page.locator('#navlist button', { hasText: '模型检测' }).click();
  check('切回模型检测：内容恢复', await page.locator('.chal-grid .chal').count() === 3);

  await page.selectOption('#theme', 'dark');
  check('深色主题切换生效', await page.evaluate(() => document.documentElement.dataset.theme === 'dark' && getComputedStyle(document.querySelector('.set-modal')).backgroundColor !== 'rgb(255, 255, 255)'));
  await shot('10-done-dark.png');
  await page.selectOption('#theme', 'light');

  /* ---------- 视口 ---------- */
  await page.setViewportSize({ width: 1100, height: 700 });
  await page.goto(url + '?scene=done', { waitUntil: 'load' });
  const vp1100 = await page.evaluate(() => { const m = document.querySelector('.set-modal').getBoundingClientRect(); const el = document.querySelector('.scroll'); return { w: Math.round(m.width), h: Math.round(m.height), docX: document.documentElement.scrollWidth - document.documentElement.clientWidth, over: el.scrollHeight - el.clientHeight }; });
  check('1100×700：弹窗 1040×660、主区仍无溢出、无横向溢出', vp1100.w === 1040 && vp1100.h === 660 && vp1100.over <= 0 && vp1100.docX === 0);

  await page.setViewportSize({ width: 390, height: 844 });
  await page.goto(url + '?scene=done', { waitUntil: 'load' });
  const narrow = await page.evaluate(() => { const m = document.querySelector('.set-modal').getBoundingClientRect(); const grid = getComputedStyle(document.querySelector('.chal-grid')).gridTemplateColumns.split(' ').filter(Boolean); return { w: Math.round(m.width), h: Math.round(m.height), docX: document.documentElement.scrollWidth - document.documentElement.clientWidth, cols: grid.length, navDisplay: getComputedStyle(document.querySelector('.nav')).display, popOverX: document.documentElement.scrollWidth - document.documentElement.clientWidth }; });
  check('390×844：无横向溢出、三题单列、左栏隐藏', narrow.docX === 0 && narrow.cols === 1 && narrow.navDisplay === 'none' && narrow.w <= 358);
  await page.waitForTimeout(180);
  await page.locator('.set-modal').screenshot({ path: path.join(shotDir, '11-done-narrow-390.png') });

  check('0 页面脚本异常', errors.length === 0);

  fs.writeFileSync(path.join(root, 'docs/Test/cr193-design-results.json'), JSON.stringify({
    task: 'CR-193 UI-CR193-v3 可操作设计稿验证',
    time: new Date().toISOString(),
    designFile: 'docs/UI/probe-cr193/index.html',
    designVersion: 'UI-CR193-v3',
    designSha256: hash,
    browser: 'Microsoft Edge headless（Playwright）',
    checksPassed: checks.length,
    checks,
    pageErrors: errors,
    screenshots: fs.readdirSync(shotDir).filter(f => f.endsWith('.png')).sort(),
    scope: '仅验证 docs/UI/probe-cr193/index.html 设计稿的结构、固定几何、状态、交互与按需滚动条；演示数据为情景夹具，不代表正式软件、真实供应商或真实指纹库结果。'
  }, null, 2) + '\n', 'utf8');
  console.log(`CR-193 v3 设计验证 ${checks.length}/${checks.length} 通过；SHA-256 ${hash}`);
} finally { await browser.close(); }
