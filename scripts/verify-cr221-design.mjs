// CR-221 / UI-CR221-v1 设计稿验证：仅验证可操作设计原型，不代表正式软件已实现或用户已验收。
// 覆盖：需求树评分标记位置（编码右侧第二行）、文档无评分内容、点击评分悬浮详情、各评分状态、键盘/外点/Esc、翻转与视口夹取、浅深主题、1440/1100/390 无溢出、UI-SCROLL-001 700ms 动态。
import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';
import { pathToFileURL } from 'node:url';
import { chromium } from 'file:///C:/Users/gaohu/AppData/Local/npm-cache/_npx/e41f203b7505f1fb/node_modules/playwright/index.mjs';

const root = process.cwd();
const dir = path.join(root, 'docs/UI/requirement-score-cr221');
const entry = path.join(dir, 'index.html');
const wrapper = path.join(root, 'docs/UI/仿真原型UI.html');
const shotDir = path.join(root, 'docs/Test/screenshots/cr221-design');
fs.rmSync(shotDir, { recursive: true, force: true });
fs.mkdirSync(shotDir, { recursive: true });
const hashes = {};
for (const [name, file] of [['index.html', entry], ['仿真原型UI.html', wrapper]]) {
  hashes[name] = crypto.createHash('sha256').update(fs.readFileSync(file)).digest('hex').toUpperCase();
}
const url = pathToFileURL(entry).href;
const wrapperUrl = pathToFileURL(wrapper).href;
const browser = await chromium.launch({ executablePath: 'C:/Program Files (x86)/Microsoft/Edge/Application/msedge.exe', headless: true });
const page = await browser.newPage({ viewport: { width: 1440, height: 900 }, deviceScaleFactor: 2 });
const pageErrors = [];
page.on('pageerror', (e) => pageErrors.push(String(e)));
page.on('console', (m) => { if (m.type() === 'error') pageErrors.push('console: ' + m.text()); });
const results = [];
const check = (name, ok, detail = '') => results.push({ name, ok: Boolean(ok), detail: ok ? '' : detail });
const go = async (q, w = 1440, h = 900) => { await page.setViewportSize({ width: w, height: h }); await page.goto(url + q, { waitUntil: 'load' }); await page.waitForTimeout(240); };
const wait = (ms = 140) => page.waitForTimeout(ms);
const shot = async (name) => { await wait(140); await page.screenshot({ path: path.join(shotDir, name) }); };
const POLICY = '评分仅为观测参考：不提供按分覆盖／采纳／删除／验收操作；来源与评分存平台台账，需求文档不含机器字段。';

const markInfo = (id) => page.evaluate((fid) => {
  const row = document.querySelector(`.tree-row[data-id="${fid}"]`);
  if (!row) return null;
  const mark = row.querySelector('.mark');
  if (!mark) return { hasMark: false };
  const r = mark.getBoundingClientRect();
  const cs = getComputedStyle(mark);
  return {
    hasMark: true, tag: mark.tagName, type: mark.getAttribute('type'), text: mark.innerText.replace(/\s+/g, ' ').trim(),
    aria: mark.getAttribute('aria-label') || '', cls: mark.className, state: mark.dataset.scoreState || '',
    height: Math.round(r.height), radius: cs.borderRadius, fontSize: cs.fontSize, cursor: cs.cursor,
    focusable: mark.tabIndex >= 0 && !mark.disabled, expanded: mark.getAttribute('aria-expanded'),
    paddingLeft: cs.paddingLeft, columnGap: cs.columnGap, dots: mark.querySelectorAll('.dot').length, dotWidth: mark.querySelector('.dot') ? Math.round(mark.querySelector('.dot').getBoundingClientRect().width) : 0,
  };
}, id);

const treeGeom = () => page.evaluate(() => {
  const rect = (el) => { const b = el.getBoundingClientRect(); return { left: b.left, right: b.right, top: b.top, bottom: b.bottom, width: b.width, height: b.height, cy: b.top + b.height / 2 }; };
  const get = (id) => {
    const row = document.querySelector(`.tree-row[data-id="${id}"]`);
    if (!row) return null;
    const title = row.querySelector('.tree-open');
    const code = row.querySelector('.tree-code');
    const mark = row.querySelector('.mark');
    return {
      row: rect(row), title: rect(title), code: rect(code), mark: mark ? rect(mark) : null,
      titleText: title.innerText.replace(/\s+/g, ' ').trim(), codeText: code.innerText.trim(),
      markInOpen: Boolean(row.querySelector('.tree-open .mark')), markInSub: Boolean(row.querySelector('.tree-sub .mark')),
      rowOverflow: row.scrollWidth - row.clientWidth,
      markAfterCode: mark ? mark.compareDocumentPosition(code) & Node.DOCUMENT_POSITION_PRECEDING ? false : true : null,
    };
  };
  return {
    f101: get('FEAT-101'), f102: get('FEAT-102'), f103: get('FEAT-103'), f104: get('FEAT-104'),
    f106: get('FEAT-106'), f010: get('FEAT-010'), f202: get('FEAT-202'),
    vision: get('VISION-001'), epic: get('EPIC-001'), story: get('STORY-101'),
    counts: { marks: document.querySelectorAll('.tree-row .mark').length, featureRows: document.querySelectorAll('.tree-row.feature').length },
    treeScroll: (() => { const t = document.getElementById('tree'); return { top: t.scrollTop, scrollHeight: t.scrollHeight, clientHeight: t.clientHeight }; })(),
  };
});

const docInfo = () => page.evaluate(() => {
  const doc = document.getElementById('doc');
  const pane = document.querySelector('.doc-pane');
  const text = doc.innerText.replace(/\s+/g, ' ').trim();
  const paneText = pane.innerText.replace(/\s+/g, ' ').trim();
  return {
    h1: doc.querySelector('h1')?.textContent.trim() || '', text, paneText,
    scoreEls: doc.querySelectorAll('.req-score-detail,.req-score-mark,.req-score-mark,.mark,.req-score-policy,.req-score-dims').length,
    hasScoreWord: /评分/.test(text), hasAiReverse: /AI逆向/.test(text), hasTotal: /总分/.test(text),
    hasDetailWord: /评分详情/.test(text), hasExpired: /评分已过期/.test(text),
    paneHasScoreWord: /评分/.test(paneText), paneScoreEls: pane.querySelectorAll('.req-score-detail,.mark').length,
    sourceLine: doc.querySelector('.doc-source')?.textContent.trim() || '',
    textLen: text.length,
  };
});

const popInfo = () => page.evaluate(() => {
  const p = document.getElementById('scorePop');
  if (!p || p.hidden) return { hidden: true };
  const r = p.getBoundingClientRect();
  const s = document.getElementById('scorePopScroll');
  const d = p.querySelector('.req-score-detail');
  const vw = document.documentElement.clientWidth, vh = window.innerHeight;
  const pointX = Math.max(1, Math.min(vw - 2, r.left + Math.min(24, r.width / 2)));
  const pointY = Math.max(1, Math.min(vh - 2, r.top + Math.min(24, r.height / 2)));
  const topEl = document.elementFromPoint(pointX, pointY);
  return {
    hidden: false,
    rect: { left: r.left, top: r.top, right: r.right, bottom: r.bottom, width: r.width, height: r.height },
    vw, vh, anchor: p.dataset.anchor || '', onTop: Boolean(topEl && p.contains(topEl)),
    text: p.innerText.replace(/\s+/g, ' ').trim(),
    num: d?.querySelector('.req-score-total .num')?.textContent?.trim() || '',
    numMuted: Boolean(d?.querySelector('.req-score-total .num.is-muted')),
    band: d?.querySelector('.req-score-band')?.textContent?.trim() || '',
    bandClass: d?.querySelector('.req-score-band')?.className || '',
    subs: [...(d?.querySelectorAll('.req-score-sub') || [])].map((el) => el.textContent.trim()),
    dims: [...(d?.querySelectorAll('.req-score-dim') || [])].map((el) => ({
      name: el.querySelector('.name')?.textContent.trim() || '', val: el.querySelector('.val')?.textContent.trim() || '', src: el.querySelector('.src')?.textContent.trim() || '',
    })),
    meta: d?.querySelector('.req-score-meta')?.innerText.replace(/\s+/g, ' ').trim() || '',
    hist: [...(d?.querySelectorAll('.req-score-hist li') || [])].map((el) => el.innerText.replace(/\s+/g, ' ').trim()),
    policy: d?.querySelector('.req-score-policy')?.textContent?.trim() || '',
    note: d?.querySelector('.req-score-empty-note')?.textContent?.trim() || '',
    buttons: [...p.querySelectorAll('button, a, [role=button], input, select, textarea')].map((el) => (el.textContent || el.getAttribute('aria-label') || el.tagName).trim()),
    scroll: { top: s.scrollTop, scrollHeight: s.scrollHeight, clientHeight: s.clientHeight, overflowY: getComputedStyle(s).overflowY, active: s.classList.contains('scrollbar-active') },
    detailCount: p.querySelectorAll('.req-score-detail').length,
  };
});

const clickMark = async (id) => {
  const ok = await page.evaluate((fid) => {
    const m = document.querySelector(`.tree-row[data-id="${fid}"] .mark`);
    if (!m) return false;
    m.click();
    return true;
  }, id);
  await wait(180);
  return ok;
};
const closeAllPop = async () => { await page.keyboard.press('Escape'); await wait(80); };
const clickRowTitle = async (id) => { await page.evaluate((fid) => document.querySelector(`.tree-row[data-id="${fid}"] .tree-open`)?.click(), id); await wait(200); };
const insideViewport = (pop, margin = 8) => pop.rect.left >= margin - 0.5 && pop.rect.top >= margin - 0.5 && pop.rect.right <= pop.vw - margin + 0.5 && pop.rect.bottom <= pop.vh - margin + 0.5;

const resultsMeta = { task: 'CR-221 史诗/特性/用户故事全层评分（含 UI-CR218 胶囊缩小）：UI-CR221-v1 设计稿验证', generatedAt: new Date().toISOString(), kind: '仅可操作设计原型验证（无头 Edge，合成业务情景夹具；非正式软件/用户验收）', checks: [], pageErrors: [], screenshots: [], hashes };

try {
  /* 一、唯一公开入口与参数转发 */
  await page.setViewportSize({ width: 1440, height: 900 });
  await page.goto(wrapperUrl + '?design=requirement-score-cr221', { waitUntil: 'load' });
  await page.waitForSelector('.tree-row[data-id="FEAT-101"] .mark', { timeout: 8000 });
  const viaWrapper = await page.evaluate(() => ({ title: document.querySelector('.design-head h1')?.innerText || '', rows: document.querySelectorAll('.tree-row').length, marks: document.querySelectorAll('.tree-row .mark').length }));
  check('唯一公开入口 仿真原型UI.html?design=requirement-score-cr221 可进入 UI-CR221-v1 原型', viaWrapper.title.includes('UI-CR221-v1') && viaWrapper.rows === 17 && viaWrapper.marks === 15, JSON.stringify(viaWrapper));

  await page.goto(wrapperUrl + '?design=requirement-score-cr221&scene=detail-low&theme=dark', { waitUntil: 'load' });
  await page.waitForSelector('.tree-row[data-id="FEAT-103"] .mark', { timeout: 8000 });
  await wait(240);
  const forwarded = await page.evaluate(() => ({
    dark: document.body.classList.contains('dark'), popHidden: document.getElementById('scorePop').hidden,
    anchor: document.getElementById('scorePop').dataset.anchor || '', num: document.querySelector('#scorePop .req-score-total .num')?.textContent.trim() || '',
    activeScene: document.querySelector('.design-head nav button.active')?.dataset.scene || '',
  }));
  check('公开入口转发 scene/theme 参数：深色 + 低分悬浮详情 FEAT-103（47）', forwarded.dark && forwarded.popHidden === false && forwarded.anchor === 'FEAT-103' && forwarded.num === '47' && forwarded.activeScene === 'detail-low', JSON.stringify(forwarded));

  /* 二、1440×900 浅色：树内位置 + 标记状态 + 文档无评分 */
  await go('');
  check('1440×900 浅色页面无横向溢出', await page.evaluate(() => document.documentElement.scrollWidth - document.documentElement.clientWidth === 0));
  const g0 = await treeGeom();
  check('SC-CR221-01 需求树含 17 行 / 14 个 Feature / 15 个 AI 逆向评分标记（13 Feature + Epic + Story；本地人工 FEAT-010 无标记）', g0.counts.featureRows === 14 && g0.counts.marks === 15 && g0.f010.mark === null, JSON.stringify(g0.counts));
  check('FEAT-101 标题行只显示「Feature 利息计算」，不含评分标记', g0.f101.titleText === 'Feature 利息计算' && g0.f101.codeText === 'FEAT-101' && g0.f101.markInOpen === false && g0.f101.markInSub === true, JSON.stringify({ title: g0.f101.titleText, code: g0.f101.codeText, inOpen: g0.f101.markInOpen }));
  check('FEAT-101 评分标记位于标题下方第二行（mark.top ≥ title.bottom + 1），与编码同一行基线（|Δcy| ≤ 1.5）且紧邻编码右侧 4–8px',
    g0.f101.mark.top >= g0.f101.title.bottom + 1 &&
    Math.abs(g0.f101.mark.cy - g0.f101.code.cy) <= 1.5 &&
    g0.f101.mark.left - g0.f101.code.right >= 4 && g0.f101.mark.left - g0.f101.code.right <= 8,
    JSON.stringify({ title: g0.f101.title, code: g0.f101.code, mark: g0.f101.mark, gap: g0.f101.mark.left - g0.f101.code.right, dy: Math.abs(g0.f101.mark.cy - g0.f101.code.cy) }));
  const allMarksPos = [g0.f102, g0.f103, g0.f104, g0.f106, g0.f202].every(x => x && x.mark && x.mark.top >= x.title.bottom + 1 && Math.abs(x.mark.cy - x.code.cy) <= 1.5 && x.mark.left >= x.code.right + 4 && x.mark.left <= x.code.right + 8);
  check('SC-CR221-01 所有抽查 Feature（102/103/104/106/202）的评分标记均在第二行编码右侧同一行，不在标题行', allMarksPos, JSON.stringify({ f102: g0.f102 && g0.f102.mark, f106: g0.f106 && g0.f106.mark }));
  const epicStoryGeom = [g0.epic, g0.story].every(x => x && x.mark && x.mark.top >= x.title.bottom + 1 && Math.abs(x.mark.cy - x.code.cy) <= 1.5 && x.mark.left - x.code.right >= 4 && x.mark.left - x.code.right <= 8 && x.markInSub === true && x.markInOpen === false && x.rowOverflow <= 1);
  check('SC-CR221-01 EPIC-001 与 STORY-101 评分标记位于标题下方第二行、编码右侧同一行（不在标题行/行尾）', epicStoryGeom, JSON.stringify({ epic: g0.epic && { title: g0.epic.titleText, code: g0.epic.codeText, mark: g0.epic.mark, gap: g0.epic.mark ? g0.epic.mark.left - g0.epic.code.right : null, dy: g0.epic.mark ? Math.abs(g0.epic.mark.cy - g0.epic.code.cy) : null }, story: g0.story && { title: g0.story.titleText, code: g0.story.codeText, mark: g0.story.mark } }));
  check('SC-CR221-01 Vision 不评分无标记；EPIC-001 与 STORY-101 显示评分标记；需求树可纵向滚动（scrollHeight > clientHeight）', g0.vision.mark === null && Boolean(g0.epic.mark) && Boolean(g0.story.mark) && g0.treeScroll.scrollHeight > g0.treeScroll.clientHeight, JSON.stringify({ visionMark: g0.vision.mark, epicHasMark: Boolean(g0.epic.mark), storyHasMark: Boolean(g0.story.mark), scroll: g0.treeScroll }));
  check('需求树行与滚动容器无横向溢出，评分标记未挤出所在行', g0.f101.rowOverflow <= 1 && g0.f106.rowOverflow <= 1 && await page.evaluate(() => { const t = document.getElementById('tree'); return t.scrollWidth - t.clientWidth <= 1; }));

  const m101 = await markInfo('FEAT-101'), m102 = await markInfo('FEAT-102'), m103 = await markInfo('FEAT-103'), m104 = await markInfo('FEAT-104'), m106 = await markInfo('FEAT-106');
  check('FEAT-101 高分 86：score-high、文本「AI逆向 · 86」、aria 含评分 86（高）', m101.hasMark && /\bscore-high\b/.test(m101.cls) && m101.text === 'AI逆向 · 86' && m101.aria === 'AI逆向来源 · 评分 86（高）', JSON.stringify(m101));
  check('FEAT-102 中分 72 / FEAT-103 低分 47：score-mid / score-low 与可读 aria', m102.hasMark && /\bscore-mid\b/.test(m102.cls) && m102.text === 'AI逆向 · 72' && m102.aria.includes('（中）') && m103.hasMark && /\bscore-low\b/.test(m103.cls) && m103.text === 'AI逆向 · 47' && m103.aria.includes('（低）'), JSON.stringify({ m102, m103 }));
  check('FEAT-104 未评分：中性灰 score-none、文本「AI逆向 · 未评分」、无数字；FEAT-106 评分已过期：中性灰、文本「AI逆向 · 评分已过期」、不显旧分 73', m104.hasMark && /\bscore-none\b/.test(m104.cls) && m104.text === 'AI逆向 · 未评分' && !/\d/.test(m104.text) && m106.hasMark && /\bscore-none\b/.test(m106.cls) && m106.text === 'AI逆向 · 评分已过期' && !/\d/.test(m106.text), JSON.stringify({ m104, m106 }));
  check('标记为可聚焦按钮、高 18px、圆角 999、10px 字号、内边距 0 6px、间距 3px、aria-haspopup=dialog、初始 aria-expanded=false', m101.tag === 'BUTTON' && m101.type === 'button' && m101.focusable && m101.height === 18 && m101.radius === '999px' && m101.fontSize === '10px' && m101.paddingLeft === '6px' && m101.columnGap === '3px' && m101.expanded === 'false', JSON.stringify(m101));
  check('高分/中分/低分标记含 5px 状态圆点，未评分/已过期无圆点', m101.dots === 1 && m101.dotWidth === 5 && m102.dots === 1 && m103.dots === 1 && m104.dots === 0 && m106.dots === 0, JSON.stringify({ d101: m101.dots, d104: m104.dots }));
  const mEpic = await markInfo('EPIC-001'), mStory = await markInfo('STORY-101');
  check('SC-CR221-01 史诗 EPIC-001（81）与用户故事 STORY-101（88）：score-high、文本/aria 正确、18px/999/10px/0 6px/间距 3px/圆点 5px 与 Feature 标记一致', mEpic.hasMark && /\bscore-high\b/.test(mEpic.cls) && mEpic.text === 'AI逆向 · 81' && mEpic.aria === 'AI逆向来源 · 评分 81（高）' && mStory.hasMark && /\bscore-high\b/.test(mStory.cls) && mStory.text === 'AI逆向 · 88' && mStory.aria === 'AI逆向来源 · 评分 88（高）' && [mEpic, mStory].every(m => m.height === 18 && m.radius === '999px' && m.fontSize === '10px' && m.paddingLeft === '6px' && m.columnGap === '3px' && m.dots === 1 && m.dotWidth === 5), JSON.stringify({ epic: mEpic, story: mStory }));
  const mapSamples = await page.evaluate(() => [...document.querySelectorAll('.map-mark')].map((m) => { const r = m.getBoundingClientRect(); const cs = getComputedStyle(m); return { height: Math.round(r.height), fontSize: cs.fontSize, paddingLeft: cs.paddingLeft, columnGap: cs.columnGap, radius: cs.borderRadius, dotWidth: m.querySelector('.dot') ? Math.round(m.querySelector('.dot').getBoundingClientRect().width) : 0, text: m.innerText.replace(/\s+/g, ' ').trim(), aria: m.getAttribute('aria-label') || '', nodeWidth: Math.round(m.closest('.map-node-sample')?.getBoundingClientRect().width || 0), nodeKind: m.closest('.map-node-sample')?.querySelector('small')?.textContent?.trim() || '' }; }));
  check('SC-CR221-02 导图节点紧凑胶囊（史诗/特性/用户故事共 3 个示例）：高 16px、圆角 999、9px 字号、内边距 0 5px、间距 2px、圆点 4px，文本/aria/节点宽 200px 保持',
    mapSamples.length === 3 && mapSamples.every((m) => m.height === 16 && m.radius === '999px' && m.fontSize === '9px' && m.paddingLeft === '5px' && m.columnGap === '2px' && m.dotWidth === 4 && m.nodeWidth === 200) &&
    mapSamples[0].nodeKind.includes('Epic') && mapSamples[0].text === 'AI逆向 · 81' && mapSamples[0].aria === 'AI逆向来源 · 评分 81（高）' &&
    mapSamples[1].nodeKind.includes('Feature') && mapSamples[1].text === 'AI逆向 · 86' && mapSamples[1].aria === 'AI逆向来源 · 评分 86（高）' &&
    mapSamples[2].nodeKind.includes('Story') && mapSamples[2].text === 'AI逆向 · 88' && mapSamples[2].aria === 'AI逆向来源 · 评分 88（高）',
    JSON.stringify(mapSamples));

  const d0 = await docInfo();
  check('文档阅读区（标题/元信息/正文/工具栏）不出现任何评分内容：无评分块、无评分字样、无 AI逆向/总分/评分详情', d0.h1 === '利息计算' && d0.scoreEls === 0 && !d0.hasScoreWord && !d0.hasAiReverse && !d0.hasTotal && !d0.hasDetailWord && !d0.hasExpired && !d0.paneHasScoreWord && d0.paneScoreEls === 0 && d0.textLen > 80, JSON.stringify(d0));
  check('文档正文保持源文档元信息与正文内容（项目源文件、业务目标、能力描述）', d0.sourceLine.includes('docs/Plan/Feature/FEAT-101-利息计算.md') && d0.text.includes('业务目标') && d0.text.includes('能力描述') && d0.text.includes('验收标准'), d0.sourceLine);
  await shot('01-overview-light-1440.png');

  /* 三、点击评分悬浮详情（高分） */
  const click101 = await clickMark('FEAT-101');
  const p101 = await popInfo();
  check('点击 FEAT-101 评分标记后显示悬浮评分详情，aria-expanded=true，锚点=FEAT-101', click101 && p101.hidden === false && p101.anchor === 'FEAT-101' && (await page.getAttribute('.tree-row[data-id="FEAT-101"] .mark', 'aria-expanded')) === 'true' && p101.detailCount === 1, JSON.stringify({ hidden: p101.hidden, anchor: p101.anchor }));
  const geom101 = await page.evaluate(() => { const m = document.querySelector('.tree-row[data-id="FEAT-101"] .mark').getBoundingClientRect(); return { left: m.left, top: m.top, bottom: m.bottom, right: m.right }; });
  check('评分详情内容包括：总分 86、档位「高 · 0–100」、三项分项 90/86/80 与总分公式行 86', p101.num === '86' && p101.band === '高 · 0–100' && p101.dims.length === 4 && p101.dims[0].name === '可证性' && p101.dims[0].val === '90' && p101.dims[0].src.includes('确定性 · 宿主') && p101.dims[1].name === '覆盖' && p101.dims[1].val === '86' && p101.dims[1].src.includes('确定性 · 宿主') && p101.dims[2].name === '语义质量' && p101.dims[2].val === '80' && p101.dims[2].src.includes('模型评估 · 参考') && p101.dims[3].name === '总分（合成）' && p101.dims[3].val === '86' && p101.dims[3].src.includes('round(0.4×可证性 + 0.3×覆盖 + 0.3×语义)'), JSON.stringify({ num: p101.num, band: p101.band, dims: p101.dims }));
  check('评分详情包含来源说明、模型与提供方、提示词版本、评分时间、运行、对应文档版本、历史 2 条与固定声明',
    p101.subs.some((s) => s.includes('来源：AI 逆向（flowrun-a41c-0001 自动写入）')) &&
    p101.subs.some((s) => s.includes('观测参考，不作为覆盖／采纳／验收依据')) &&
    p101.meta.includes('mimo-v2.5-pro（MiMo）') && p101.meta.includes('reverse-score-v1') && p101.meta.includes('2026-12-28 09:31') && p101.meta.includes('flowrun-a41c-0001') && p101.meta.includes('sha256:5c1d9f3a') &&
    p101.hist.length === 2 && p101.hist[0].includes('总分 86 · 当前') && p101.hist[1].includes('总分 74 · 非当前版本') && p101.policy === POLICY,
    JSON.stringify({ subs: p101.subs, meta: p101.meta, hist: p101.hist, policy: p101.policy }));
  check('评分详情浮层不含任何按钮/输入等写操作入口', p101.buttons.length === 0, JSON.stringify(p101.buttons));
  check('浮层悬浮在标记旁：位于视口内（左右/上下 ≥8px）、宽 ≤360px、未被裁切且位于最上层',
    p101.rect.width <= 360.5 && insideViewport(p101) && p101.onTop, JSON.stringify(p101.rect));
  check('浮层锚定位置：下方空间足够时位于标记下方 6px 且左对齐标记左缘，不推动文档/树布局',
    Math.abs(p101.rect.top - (geom101.bottom + 6)) <= 1.5 && Math.abs(p101.rect.left - geom101.left) <= 1.5, JSON.stringify({ pop: p101.rect, mark: geom101 }));
  const afterOpenDoc = await docInfo();
  const selectedAfterOpen = await page.evaluate(() => document.querySelector('.tree-row.selected')?.dataset.id || '');
  check('点击评分标记不打开/不切换文档：选中行保持 FEAT-101、文档仍为原文且无评分内容', selectedAfterOpen === 'FEAT-101' && afterOpenDoc.h1 === d0.h1 && afterOpenDoc.text === d0.text && afterOpenDoc.scoreEls === 0, JSON.stringify({ selectedAfterOpen, h1: afterOpenDoc.h1 }));
  await shot('02-popover-high-light-1440.png');

  /* CR-221：史诗与用户故事评分标记悬浮详情，不切换文档 */
  await clickMark('EPIC-001');
  const pEpic = await popInfo();
  const docAfterEpic = await docInfo();
  check('SC-CR221-03 点击史诗 EPIC-001 评分标记：悬浮显示 81 详情（分项/固定声明/无按钮），不切换文档', pEpic.hidden === false && pEpic.anchor === 'EPIC-001' && pEpic.num === '81' && pEpic.band === '高 · 0–100' && pEpic.dims.length === 4 && pEpic.policy === POLICY && pEpic.buttons.length === 0 && insideViewport(pEpic) && docAfterEpic.h1 === d0.h1, JSON.stringify({ hidden: pEpic.hidden, anchor: pEpic.anchor, num: pEpic.num, band: pEpic.band, policy: pEpic.policy === POLICY, buttons: pEpic.buttons.length, docH1: docAfterEpic.h1 }));
  await shot('02b-popover-epic-light-1440.png');
  await clickMark('STORY-101');
  const pStory = await popInfo();
  const docAfterStory = await docInfo();
  check('SC-CR221-03 点击用户故事 STORY-101 评分标记：悬浮显示 88 详情（分项/固定声明/无按钮），不切换文档', pStory.hidden === false && pStory.anchor === 'STORY-101' && pStory.num === '88' && pStory.band === '高 · 0–100' && pStory.dims.length === 4 && pStory.policy === POLICY && pStory.buttons.length === 0 && insideViewport(pStory) && docAfterStory.h1 === d0.h1, JSON.stringify({ hidden: pStory.hidden, anchor: pStory.anchor, num: pStory.num, band: pStory.band, policy: pStory.policy === POLICY, buttons: pStory.buttons.length, docH1: docAfterStory.h1 }));
  await shot('02c-popover-story-light-1440.png');
  await clickMark('STORY-101');
  await wait(100);

  /* 四、切换标记/再次点击/外点关闭/Esc 回焦 */
  await clickMark('FEAT-103');
  const p103 = await popInfo();
  const expState = await page.evaluate(() => ({
    expanded101: document.querySelector('.tree-row[data-id="FEAT-101"] .mark')?.getAttribute('aria-expanded'),
    expanded103: document.querySelector('.tree-row[data-id="FEAT-103"] .mark')?.getAttribute('aria-expanded'),
    popovers: document.querySelectorAll('.score-popover').length,
  }));
  check('点击另一评分标记 FEAT-103：同一浮层切换为低分 47 详情并重新锚定，FEAT-101 aria-expanded 复位为 false，仍只有一个浮层', p103.hidden === false && p103.anchor === 'FEAT-103' && p103.num === '47' && p103.band === '低 · 0–100' && expState.expanded101 === 'false' && expState.expanded103 === 'true' && expState.popovers === 1 && insideViewport(p103), JSON.stringify({ num: p103.num, band: p103.band, expState }));
  await shot('03-popover-low-light-1440.png');
  await clickMark('FEAT-103');
  const pClosed = await popInfo();
  check('再次点击同一评分标记关闭浮层，aria-expanded 回到 false', pClosed.hidden === true && (await page.getAttribute('.tree-row[data-id="FEAT-103"] .mark', 'aria-expanded')) === 'false', '');

  await clickMark('FEAT-102');
  const pBeforeOut = await popInfo();
  await page.locator('#doc h1').click();
  await wait(120);
  const pAfterOut = await popInfo();
  check('点击浮层外区域关闭评分详情浮层', pBeforeOut.hidden === false && pBeforeOut.anchor === 'FEAT-102' && pAfterOut.hidden === true, '');

  await page.locator('.tree-row[data-id="FEAT-102"] .mark').focus();
  await page.keyboard.press('Enter');
  await wait(160);
  const pKeyOpen = await popInfo();
  const keyFocusOpen = await page.evaluate(() => document.activeElement?.classList.contains('mark') && document.activeElement?.dataset.id === 'FEAT-102');
  await page.keyboard.press('Escape');
  await wait(120);
  const pKeyClosed = await popInfo();
  const keyFocusBack = await page.evaluate(() => document.activeElement?.classList.contains('mark') && document.activeElement?.dataset.id === 'FEAT-102');
  check('键盘 Enter 打开评分悬浮详情；Esc 关闭并将焦点返回触发标记', pKeyOpen.hidden === false && pKeyOpen.anchor === 'FEAT-102' && keyFocusOpen && pKeyClosed.hidden === true && keyFocusBack, JSON.stringify({ open: pKeyOpen.hidden, focusOpen: keyFocusOpen, closed: pKeyClosed.hidden, focusBack: keyFocusBack }));

  await page.locator('.tree-row[data-id="FEAT-104"] .mark').focus();
  await page.keyboard.press('Space');
  await wait(160);
  const pSpaceOpen = await popInfo();
  await page.keyboard.press('Space');
  await wait(120);
  const pSpaceClosed = await popInfo();
  check('键盘 Space 切换评分悬浮详情（打开后再按关闭）', pSpaceOpen.hidden === false && pSpaceOpen.anchor === 'FEAT-104' && pSpaceClosed.hidden === true, '');

  /* 五、未评分 / 已过期 / 不可核验状态 */
  await clickMark('FEAT-104');
  const p104 = await popInfo();
  check('未评分（评分节点超时）：总分「—」、档位「未评分」、原因文本、不显示分项与元数据、保留历史 1 条与固定声明、无写操作',
    p104.num === '—' && p104.numMuted === true && p104.band === '未评分' && p104.subs.some((s) => s.includes('评分节点超时（预算耗尽），本次未评分')) && p104.dims.length === 0 && p104.meta === '' && p104.hist.length === 1 && p104.hist[0].includes('未评分 · 评分节点超时') && p104.policy === POLICY && p104.buttons.length === 0,
    JSON.stringify({ num: p104.num, band: p104.band, subs: p104.subs, dims: p104.dims.length, meta: p104.meta, hist: p104.hist, buttons: p104.buttons }));
  await shot('04-popover-unscored-light-1440.png');

  await clickMark('FEAT-106');
  const p106 = await popInfo();
  check('评分已过期（文档被人工修改）：显示旧分 73 与「评分已过期」、标注「不代表当前文档」、历史含「评分后文档被人工修改」、无写操作',
    p106.num === '73' && p106.numMuted === true && p106.band === '评分已过期' && p106.subs.some((s) => s.includes('不代表当前文档')) && p106.hist.some((h) => h.includes('评分后文档被人工修改')) && p106.dims.length === 4 && p106.policy === POLICY && p106.buttons.length === 0,
    JSON.stringify({ num: p106.num, band: p106.band, subs: p106.subs, hist: p106.hist }));
  await shot('05-popover-stale-light-1440.png');

  await clickMark('FEAT-110');
  const p110 = await popInfo();
  check('当前文档版本核验不可用（需求源扫描失败）：不把旧分当当前分（显示「—」「未评分」）、说明原因与固定提示、无写操作',
    p110.num === '—' && p110.band === '未评分' && p110.subs.some((s) => s.includes('当前文档版本核验不可用（需求源扫描失败）') && s.includes('不代表当前文档')) && p110.note.includes('不把旧分当作当前版本分数') && p110.buttons.length === 0,
    JSON.stringify({ num: p110.num, band: p110.band, subs: p110.subs, note: p110.note }));
  await closeAllPop();

  /* 六、场景切换 */
  await go('?scene=none');
  const sceneNone = await page.evaluate(() => ({
    features: [...document.querySelectorAll('.tree-row.feature')].filter((el) => getComputedStyle(el).display !== 'none').map((el) => el.dataset.id).sort(),
    popHidden: document.getElementById('scorePop').hidden, anchor: document.getElementById('scorePop').dataset.anchor || '',
    num: document.querySelector('#scorePop .req-score-total .num')?.textContent.trim() || '',
    docH1: document.querySelector('#doc h1')?.textContent.trim() || '', docScoreEls: document.querySelectorAll('#doc .req-score-detail, #doc .mark').length, docText: document.querySelector('#doc').innerText,
  }));
  check('scene=none 仅显示未评分与过期特性（FEAT-104／FEAT-106／FEAT-110）并自动展示 FEAT-104 未评分悬浮详情；文档仍无评分内容',
    JSON.stringify(sceneNone.features) === JSON.stringify(['FEAT-104', 'FEAT-106', 'FEAT-110']) && sceneNone.popHidden === false && sceneNone.anchor === 'FEAT-104' && sceneNone.num === '—' && sceneNone.docH1 === '对账导出' && sceneNone.docScoreEls === 0 && !/评分/.test(sceneNone.docText), JSON.stringify(sceneNone));
  await shot('06-scene-none-light-1440.png');

  await go('?scene=detail-low');
  const sceneLow = await page.evaluate(() => ({ anchor: document.getElementById('scorePop').dataset.anchor || '', num: document.querySelector('#scorePop .req-score-total .num')?.textContent.trim() || '', docH1: document.querySelector('#doc h1')?.textContent.trim() || '', docHasScore: /评分|AI逆向|总分/.test(document.querySelector('#doc').innerText) }));
  check('scene=detail-low 自动选中 FEAT-103 并悬浮显示 47 分详情；文档无评分内容', sceneLow.anchor === 'FEAT-103' && sceneLow.num === '47' && sceneLow.docH1 === '利率分段' && !sceneLow.docHasScore, JSON.stringify(sceneLow));
  await shot('07-scene-low-light-1440.png');

  await go('?scene=stale');
  const sceneStale = await page.evaluate(() => ({ anchor: document.getElementById('scorePop').dataset.anchor || '', band: document.querySelector('#scorePop .req-score-band')?.textContent.trim() || '', docH1: document.querySelector('#doc h1')?.textContent.trim() || '' }));
  check('scene=stale 自动选中 FEAT-106 并悬浮显示「评分已过期」详情', sceneStale.anchor === 'FEAT-106' && sceneStale.band === '评分已过期' && sceneStale.docH1 === '报表导出', JSON.stringify(sceneStale));

  /* 七、点击行标题仍正常切换文档 */
  await go('');
  await clickRowTitle('FEAT-102');
  const afterRow = await docInfo();
  const selected102 = await page.evaluate(() => document.querySelector('.tree-row.selected')?.dataset.id || '');
  check('点击需求树标题/编码区域仍正常切换当前文档（FEAT-102 利息结算）且文档无评分内容', selected102 === 'FEAT-102' && afterRow.h1 === '利息结算' && afterRow.scoreEls === 0 && !afterRow.hasScoreWord, JSON.stringify({ selected102, h1: afterRow.h1 }));

  /* 八、UI-SCROLL-001 动态（浮层内部滚动） */
  await go('');
  const beforeScroll = await page.evaluate(() => ({ tree: document.getElementById('tree').scrollTop, doc: document.getElementById('doc').scrollTop }));
  await clickMark('FEAT-101');
  const pScroll0 = await popInfo();
  const scrollable = pScroll0.scroll.scrollHeight > pScroll0.scroll.clientHeight;
  await page.evaluate(() => { const s = document.getElementById('scorePopScroll'); s.scrollTop = Math.min(140, s.scrollHeight - s.clientHeight); });
  await wait(150);
  const scrollActive = await page.evaluate(() => {
    const s = document.getElementById('scorePopScroll');
    return { active: s.classList.contains('scrollbar-active'), top: s.scrollTop, docOverflow: document.documentElement.scrollWidth - document.documentElement.clientWidth };
  });
  await shot('08-popover-scroll-active.png');
  await wait(900);
  const scrollAfter = await page.evaluate(() => {
    const s = document.getElementById('scorePopScroll');
    const after = { active: s.classList.contains('scrollbar-active'), top: s.scrollTop };
    return { ...after, tree: document.getElementById('tree').scrollTop, doc: document.getElementById('doc').scrollTop };
  });
  check('浮层内容超高时内部可滚动（overflow-y:auto；scrollHeight > clientHeight；实际滚动 top 增加）', pScroll0.scroll.overflowY === 'auto' && scrollable && scrollActive.top > 0, JSON.stringify({ before: pScroll0.scroll, after: scrollActive }));
  check('UI-SCROLL-001：浮层滚动时显示滚动条（scrollbar-active），停止 700ms 后隐藏；不滚动树/文档（scrollTop 保持 0）', scrollActive.active === true && scrollAfter.active === false && scrollAfter.tree === beforeScroll.tree && scrollAfter.doc === beforeScroll.doc && scrollActive.docOverflow === 0, JSON.stringify({ scrollActive, scrollAfter, beforeScroll }));

  /* 九、空间不足时向上翻转 */
  await go('');
  await page.evaluate(() => { const t = document.getElementById('tree'); t.scrollTop = t.scrollHeight; });
  await wait(200);
  await page.locator('.tree-row[data-id="FEAT-202"] .mark').click();
  await wait(200);
  const pFlip = await popInfo();
  const markBottomGeom = await page.evaluate(() => { const r = document.querySelector('.tree-row[data-id="FEAT-202"] .mark').getBoundingClientRect(); return { top: r.top, bottom: r.bottom, left: r.left }; });
  check('标记下方空间不足时浮层向上翻转（浮层底边位于标记上方 6px）。',
    pFlip.hidden === false && pFlip.anchor === 'FEAT-202' && pFlip.rect.top < markBottomGeom.top && Math.abs(pFlip.rect.bottom - (markBottomGeom.top - 6)) <= 1.5 && insideViewport(pFlip) && pFlip.onTop,
    JSON.stringify({ pop: pFlip.rect, mark: markBottomGeom }));
  await shot('09-popover-flip-above.png');
  await closeAllPop();

  /* 十、深色主题 */
  await go('?theme=dark&scene=detail-low');
  const dark = await page.evaluate(() => ({
    dark: document.body.classList.contains('dark'),
    markHigh: Boolean(document.querySelector('.tree-row[data-id="FEAT-101"] .mark.score-high')),
    popHidden: document.getElementById('scorePop').hidden,
    popBg: getComputedStyle(document.getElementById('scorePop')).backgroundColor,
    docBg: getComputedStyle(document.querySelector('.doc-pane')).backgroundColor,
  }));
  check('深色主题：标记/浮层/树/文档渲染正常，FEAT-103 悬浮详情可见且无横向溢出', dark.dark && dark.markHigh && dark.popHidden === false && await page.evaluate(() => document.documentElement.scrollWidth - document.documentElement.clientWidth === 0), JSON.stringify(dark));
  await shot('10-popover-dark-1440.png');
  await go('?theme=dark');
  const dark2 = await page.evaluate(() => ({ dark: document.body.classList.contains('dark'), popHidden: document.getElementById('scorePop').hidden, docScore: /评分|AI逆向|总分/.test(document.querySelector('#doc').innerText), overflow: document.documentElement.scrollWidth - document.documentElement.clientWidth }));
  check('深色总览：默认无浮层、文档无评分内容、无横向溢出', dark2.dark && dark2.popHidden && !dark2.docScore && dark2.overflow === 0, JSON.stringify(dark2));
  await shot('11-overview-dark-1440.png');

  /* 十一、1100×700 视口 */
  await go('', 1100, 700);
  const ov1100 = await page.evaluate(() => ({
    docOverflow: document.documentElement.scrollWidth - document.documentElement.clientWidth,
    treeOverflow: document.getElementById('tree').scrollWidth - document.getElementById('tree').clientWidth,
    docPaneOverflow: document.querySelector('.doc-scroll').scrollWidth - document.querySelector('.doc-scroll').clientWidth,
    geom: (() => { const row = document.querySelector('.tree-row[data-id="FEAT-106"]'); const m = row.querySelector('.mark').getBoundingClientRect(), c = row.querySelector('.tree-code').getBoundingClientRect(); return { markLeft: m.left, right: m.right, rowRight: row.getBoundingClientRect().right, gap: m.left - c.right, dy: Math.abs((m.top + m.height / 2) - (c.top + c.height / 2)) }; })(),
  }));
  check('1100×700：页面/需求树/文档无横向溢出，长文本「评分已过期」标记仍在编码右侧同一行且不出行', ov1100.docOverflow === 0 && ov1100.treeOverflow <= 1 && ov1100.docPaneOverflow <= 1 && ov1100.geom.gap >= 4 && ov1100.geom.gap <= 8 && ov1100.geom.dy <= 1.5 && ov1100.geom.right <= ov1100.geom.rowRight, JSON.stringify(ov1100));
  await clickMark('FEAT-101');
  const p1100 = await popInfo();
  check('1100×700：点击评分浮层完整位于视口内、宽度 ≤360px、未被裁切', p1100.hidden === false && p1100.rect.width <= 360.5 && insideViewport(p1100) && p1100.onTop, JSON.stringify(p1100.rect));
  await shot('12-popover-1100.png');
  await closeAllPop();
  await shot('13-overview-1100.png');

  /* 十二、390×844 窄视口 */
  await go('', 390, 844);
  const ov390 = await page.evaluate(() => ({
    docOverflow: document.documentElement.scrollWidth - document.documentElement.clientWidth,
    treeOverflow: document.getElementById('tree').scrollWidth - document.getElementById('tree').clientWidth,
    docPaneOverflow: document.querySelector('.doc-scroll').scrollWidth - document.querySelector('.doc-scroll').clientWidth,
    rows: document.querySelectorAll('.tree-row').length,
  }));
  check('390×844：页面/需求树/文档无横向溢出，树与文档均可见（单列）', ov390.docOverflow === 0 && ov390.treeOverflow <= 1 && ov390.docPaneOverflow <= 1 && ov390.rows === 17, JSON.stringify(ov390));
  await shot('14-overview-390.png');
  await page.locator('.tree-row[data-id="FEAT-101"] .mark').click();
  await wait(220);
  const p390 = await popInfo();
  const mark390 = await page.evaluate(() => { const r = document.querySelector('.tree-row[data-id="FEAT-101"] .mark').getBoundingClientRect(); return { left: r.left, top: r.top, bottom: r.bottom, right: r.right }; });
  check('390×844：点击评分后浮层夹取在视口内（左右/上下 ≥8px）、宽 ≤360px、位于最上层，不产生横向溢出',
    p390.hidden === false && p390.rect.width <= 360.5 && insideViewport(p390) && p390.onTop && await page.evaluate(() => document.documentElement.scrollWidth - document.documentElement.clientWidth === 0),
    JSON.stringify({ pop: p390.rect, mark: mark390, vw: p390.vw, vh: p390.vh }));
  await shot('15-popover-390.png');
  await closeAllPop();

  /* 十三、页面错误 */
  check('全流程 0 未捕获页面错误', pageErrors.length === 0, pageErrors.join(' | '));

  const failed = results.filter((r) => !r.ok);
  const report = {
    ...resultsMeta,
    version: 'UI-CR221-v1',
    passed: results.length - failed.length, failed: failed.length,
    checks: results, pageErrors,
    screenshots: fs.readdirSync(shotDir).filter((f) => f.endsWith('.png')).sort(),
  };
  fs.writeFileSync(path.join(root, 'docs/Test/cr221-design-results.json'), JSON.stringify(report, null, 2));
  console.log(`\nCR-221 design verification: ${report.passed}/${results.length} passed, ${report.failed} failed, pageErrors=${pageErrors.length}`);
  for (const r of results) console.log(`${r.ok ? 'PASS' : 'FAIL'}  ${r.name}${r.ok ? '' : ` | ${r.detail}`}`);
  await browser.close();
  process.exit(report.failed ? 1 : 0);
} catch (error) {
  console.error('CR-221 design verification aborted:', error);
  try { await browser.close(); } catch { /* ignore */ }
  process.exit(2);
}
