// CR-226 / UI-CR226-v1 可操作设计稿验证（只验证设计稿，不代表正式软件）。
// 覆盖：设置左栏名称、候选移除全部浮层、悬浮全名 title、元信息换位、历史记录浮层/回看/只读/退出、
// 锚定与 UI-SCROLL-001 动态三态、深浅主题与 1440/1100/390 视口。
import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';
import { pathToFileURL } from 'node:url';
import { chromium } from 'file:///C:/Users/gaohu/AppData/Local/npm-cache/_npx/e41f203b7505f1fb/node_modules/playwright/index.mjs';

const root = process.cwd();
const wrapper = path.join(root, 'docs/UI/仿真原型UI.html');
const wrapperUrl = pathToFileURL(wrapper).href;
const probeFile = path.join(root, 'docs/UI/probe-cr193/index.html');
const shotDir = path.join(root, 'docs/Test/screenshots/cr226-design');
fs.rmSync(shotDir, { recursive: true, force: true });
fs.mkdirSync(shotDir, { recursive: true });
const hashFile = (f) => crypto.createHash('sha256').update(fs.readFileSync(f)).digest('hex').toUpperCase();
const resources = {
  'docs/UI/仿真原型UI.html': hashFile(wrapper),
  'docs/UI/probe-cr193/index.html': hashFile(probeFile),
  'docs/UI/settings-cr168/index.html': hashFile(path.join(root, 'docs/UI/settings-cr168/index.html')),
  'docs/UI/settings-plugins-cr157/index.html': hashFile(path.join(root, 'docs/UI/settings-plugins-cr157/index.html')),
  'docs/UI/model-routing-cr174/index.html': hashFile(path.join(root, 'docs/UI/model-routing-cr174/index.html')),
  'docs/UI/abilities-cr164/index.html': hashFile(path.join(root, 'docs/UI/abilities-cr164/index.html')),
  'docs/UI/settings-search-cr138/index.html': hashFile(path.join(root, 'docs/UI/settings-search-cr138/index.html')),
};

const browser = await chromium.launch({ executablePath: 'C:/Program Files (x86)/Microsoft/Edge/Application/msedge.exe', headless: true });
const page = await browser.newPage({ viewport: { width: 1440, height: 900 }, deviceScaleFactor: 2 });
const errors = [];
page.on('pageerror', (e) => errors.push(String(e)));
page.on('console', (m) => { if (m.type() === 'error') errors.push('console: ' + m.text()); });
const checks = [];
const check = (name, ok, detail) => {
  if (!ok) throw new Error('FAIL: ' + name + (detail !== undefined ? ' | ' + JSON.stringify(detail) : ''));
  checks.push(name);
};
const wait = (ms = 160) => page.waitForTimeout(ms);
const shot = async (name) => { await wait(180); await page.screenshot({ path: path.join(shotDir, name + '.png') }); };
const open = async (q, w = 1440, h = 900) => {
  await page.setViewportSize({ width: w, height: h });
  await page.goto(wrapperUrl + q, { waitUntil: 'load' });
  await page.waitForSelector('.set-modal', { timeout: 8000 });
  await wait(240);
};
const FIXED = JSON.stringify({ cfg: 100, chals: 180, chal: 130, res: 226, page: 522 });
const ERR_FIXED = JSON.stringify({ cfg: 122, chals: 180, chal: 130, res: 226, page: 544 });
const geo = () => page.evaluate(() => {
  const h = (s) => { const el = document.querySelector(s); return el ? Math.round(el.getBoundingClientRect().height) : null; };
  const sc = document.querySelector('.scroll');
  return JSON.stringify({ cfg: h('.cfg'), chals: h('.chals'), chal: h('.chal'), res: h('.res'), page: h('.probe-page') }) + '|' + (sc ? sc.scrollHeight - sc.clientHeight : 'x');
});
const geoRaw = () => page.evaluate(() => {
  const h = (s) => { const el = document.querySelector(s); return el ? Math.round(el.getBoundingClientRect().height) : null; };
  const sc = document.querySelector('.scroll');
  return { cfg: h('.cfg'), chals: h('.chals'), chal: h('.chal'), res: h('.res'), page: h('.probe-page'), over: sc ? sc.scrollHeight - sc.clientHeight : null, docX: document.documentElement.scrollWidth - document.documentElement.clientWidth };
});
const geoOk = async (expect = FIXED) => {
  const g = await geoRaw();
  return { ok: JSON.stringify({ cfg: g.cfg, chals: g.chals, chal: g.chal, res: g.res, page: g.page }) === expect && g.over <= 0 && g.docX === 0, g };
};

try {
  /* ============ 1. 设置导航名称 ============ */
  await open('?design=probe-cr193&scene=done');
  const nav0 = await page.evaluate(() => ({
    labels: [...document.querySelectorAll('#navlist button')].map((b) => b.textContent.trim()),
    title: document.getElementById('title').textContent,
    sub: document.getElementById('sub').textContent,
    modal: (() => { const r = document.querySelector('.set-modal').getBoundingClientRect(); return [Math.round(r.width), Math.round(r.height)]; })(),
    navW: Math.round(document.querySelector('.nav').getBoundingClientRect().width),
    headH: Math.round(document.querySelector('.set-head').getBoundingClientRect().height),
  }));
  check('设置左栏七项：通用设置 在首、插件管理 在末，其余五项名称与顺序不变',
    JSON.stringify(nav0.labels) === JSON.stringify(['通用设置', '模型管理', '模型路由', '模型检测', 'SDK 与 CLI', '能力管理', '插件管理']), nav0.labels);
  check('设置壳 1040×700、左栏 224px、页头 68px、页头标题为模型检测', nav0.modal[0] === 1040 && nav0.modal[1] === 700 && nav0.navW === 224 && nav0.headH === 68 && nav0.title === '模型检测' && nav0.sub.includes('三道整数挑战取样'), nav0);
  await shot('01-done-light');

  /* ============ 2. 候选与元信息换位（done） ============ */
  const done = await page.evaluate(() => {
    const secTools = document.querySelector('.sec-tools');
    const resHead = document.querySelector('.res-head');
    const btn = document.querySelector('.hist-btn');
    const hb = btn.getBoundingClientRect();
    const rh = resHead.getBoundingClientRect();
    return {
      secMeta: document.querySelector('.sec-meta')?.textContent || '',
      secMetaInTools: !!secTools?.querySelector('.sec-meta'),
      resMetaCount: document.querySelectorAll('.res-meta').length,
      resHeadRightText: resHead ? resHead.innerText.replace(/\s+/g, ' ') : '',
      histText: btn?.textContent.trim() || '',
      histDisabled: btn?.disabled ?? null,
      histInResHead: btn?.closest('.res-head') === resHead,
      histNearRight: resHead ? Math.round(rh.right - hb.right) : null,
      matchText: (() => { const m = document.querySelector('.match-btn'); return m ? m.textContent.trim() : ''; })(),
      matchDisabled: (() => { const m = document.querySelector('.match-btn'); return m ? m.disabled : null; })(),
      matchInHead: (() => { const m = document.querySelector('.match-btn'); return !!m && m.closest('.res-head') === resHead; })(),
      matchBeforeHist: (() => { const m = document.querySelector('.match-btn'); const h = document.querySelector('.hist-btn'); return !!m && !!h && (m.compareDocumentPosition(h) & Node.DOCUMENT_POSITION_FOLLOWING) !== 0; })(),
      matchNearRight: (() => { const m = document.querySelector('.match-btn'); return m ? Math.round(rh.right - m.getBoundingClientRect().right) : null; })(),
      candToggle: document.querySelectorAll('.cand-toggle, .cand-pop').length,
      candRows: [...document.querySelectorAll('.cand .cand-row')].map((r) => r.innerText.replace(/\s+/g, ' ')),
      rest: document.querySelector('.cand-rest')?.textContent || '',
      hero: document.querySelector('.hero-name')?.textContent || '',
      heroTitle: document.querySelector('.hero-name')?.getAttribute('title') || '',
      familyTitle: document.querySelector('.hero-family')?.getAttribute('title') || '',
      rowTitles: [...document.querySelectorAll('.cand-row .nm')].map((e) => e.getAttribute('title')),
      fmTitles: [...document.querySelectorAll('.cand-row .fm')].map((e) => e.getAttribute('title')),
      note: document.querySelector('.res-head .note')?.textContent || '',
      score: document.querySelector('.hero-score')?.innerText.replace(/\s+/g, ' ') || '',
      text: document.getElementById('content').innerText,
    };
  });
  check('有效样本/用时显示在三道挑战标题右侧（换一组提示词左边），指纹库候选标题行不再有有效样本',
    done.secMeta === '有效样本 3 / 3 · 用时 26.4s' && done.secMetaInTools && done.resMetaCount === 0 && done.resHeadRightText.includes('历史记录') && !done.resHeadRightText.includes('有效样本'), done);
  check('「历史记录」按钮位于指纹库候选标题行右侧且可点击（时钟图标 + 历史记录）', done.histText === '历史记录' && done.histDisabled === false && done.histInResHead && done.histNearRight <= 20, done);
  check('不再有「查看全部 N 个候选」按钮和全部候选浮层，也不含旧文案', done.candToggle === 0 && !/查看全部|全部候选/.test(done.text), done);
  check('取样结束后「重新匹配」按钮可用，位于指纹库候选标题行右侧「历史记录」左边', done.matchText === '重新匹配' && done.matchDisabled === false && done.matchInHead && done.matchBeforeHist && done.matchNearRight > 40, done);
  check('候选仍为第 2–5 名（4 行）+ 其余 84 个模型合计 2.8%，无第 6–7 行补位',
    done.candRows.length === 4 && done.candRows[0].includes('claude-opus-5.6') && done.candRows[0].includes('5.8%') && done.candRows[3].includes('deepseek-v4.1-flash') && done.candRows[3].includes('0.9%') && done.rest === '其余 84 个模型合计 2.8%', done);
  check('第一候选与候选行模型名/家族均带 title 完整文本', done.heroTitle === 'gpt-6.2-sol' && done.familyTitle.includes('OpenAI') && JSON.stringify(done.rowTitles) === JSON.stringify(['claude-opus-5.6', 'gpt-6.3-astra', 'gemini-4-neon', 'deepseek-v4.1-flash']) && done.fmTitles.every((t) => t && t.length > 0), done);
  { const g = await geoOk(FIXED); check('已出结果：三段定高 100/180·130/226/522、主区无溢出、无横向溢出', g.ok, g.g); }

  /* ============ 3. 长模型名称：省略号 + title 全名 ============ */
  await open('?design=probe-cr193&scene=longname');
  const ln = await page.evaluate(() => {
    const hero = document.querySelector('.hero-name');
    const nm = document.querySelector('.cand-row .nm');
    return {
      heroText: hero.textContent, heroTitle: hero.getAttribute('title'),
      heroClipped: hero.scrollWidth > hero.clientWidth,
      nmText: nm.textContent, nmTitle: nm.getAttribute('title'), nmClipped: nm.scrollWidth > nm.clientWidth,
      others: [...document.querySelectorAll('.cand-row .nm')].map((e) => ({ t: e.getAttribute('title'), c: e.scrollWidth > e.clientWidth })),
    };
  });
  check('长名称场景：第一候选与候选行发生省略且 title 等于完整名称（悬浮可见全名）',
    ln.heroClipped && ln.heroTitle === ln.heroText && ln.heroText.includes('20261218-long-context-experimental') && ln.nmClipped && ln.nmTitle === ln.nmText && ln.nmText.includes('20261218-long-context') && ln.others[1].t === 'gpt-6.3-astra-20261218-preview-build' && ln.others[1].c === true, ln);
  { const g = await geoOk(FIXED); check('长名称场景：省略号与 title 不改变固定几何 100/180·130/226/522', g.ok, g.g); }
  await shot('02-longname-light');

  /* ============ 4. 其他状态：元信息位置与历史按钮可用性 ============ */
  const sceneChecks = {
    idle: async () => {
      const r = await page.evaluate(() => ({ meta: document.querySelector('.sec-meta')?.textContent, btn: !!document.querySelector('.hist-btn'), btnDisabled: document.querySelector('.hist-btn')?.disabled, steps: !!document.querySelector('.steps'), note: document.querySelector('.res-head .note')?.textContent, resHead: !!document.querySelector('.res-head'), resMeta: document.querySelectorAll('.res-meta').length, matchText: document.querySelector('.match-btn')?.textContent.trim(), matchDisabled: document.querySelector('.match-btn')?.disabled }));
      return r.meta === '有效样本 0 / 3' && r.btn && r.btnDisabled === false && r.steps && r.note === '尚未检测' && r.resHead && r.resMeta === 0 && r.matchText === '匹配' && r.matchDisabled === true;
    },
    running: async () => {
      const r = await page.evaluate(() => ({ meta: document.querySelector('.sec-meta')?.textContent, btnDisabled: document.querySelector('.hist-btn')?.disabled, pending: !!document.querySelector('.pending'), matchText: document.querySelector('.match-btn')?.textContent.trim(), matchDisabled: document.querySelector('.match-btn')?.disabled }));
      return r.meta === '有效样本 1 / 3' && r.btnDisabled === true && r.pending && r.matchText === '匹配' && r.matchDisabled === true;
    },
    lowconf: async () => (await page.locator('.sec-meta').innerText()) === '有效样本 3 / 3 · 用时 27.9s' && (await page.locator('.res-banner').innerText()).includes('置信度不足'),
    partial: async () => (await page.locator('.sec-meta').innerText()) === '有效样本 1 / 3 · 仅排名' && (await page.locator('.res-banner').innerText()).includes('证据不足') && (await page.locator('.cand-row .pc').count()) === 0,
    'one-failed': async () => (await page.locator('.sec-meta').innerText()) === '有效样本 2 / 3 · 仅排名' && (await page.locator('[data-act="retry"]').count()) === 1,
    notmodel: async () => (await page.locator('.sec-meta').innerText()) === '有效样本 3 / 3 · 用时 25.3s' && (await page.locator('.notmodel').innerText()).includes('不像语言模型回答') && (await page.locator('.notmodel .btn').count()) === 1,
    anomaly: async () => (await page.locator('.sec-meta').innerText()) === '有效样本 3 / 3 · 用时 28.2s' && (await page.locator('.res-banner').innerText()).includes('214'),
    error: async () => (await page.locator('.sec-meta').innerText()) === '有效样本 0 / 3' && (await page.locator('.cfg-alert[role="alert"]').innerText()).includes('读取供应商配置失败') && (await page.locator('.hist-btn').count()) === 1,
  };
  for (const [s, fn] of Object.entries(sceneChecks)) {
    await open('?design=probe-cr193&scene=' + s);
    check(`状态 ${s}：有效样本/用时口径与历史按钮正确`, await fn());
    const g = await geoOk(s === 'error' ? ERR_FIXED : FIXED);
    check(`状态 ${s}：定高 ${s === 'error' ? '122/544' : '100/522'} 且无溢出`, g.ok, g.g);
    if (['idle', 'running', 'error'].includes(s)) await shot(`03-${s}-light`);
  }

  /* ============ 5. 历史记录浮层（列表/锚定/滚动/关闭） ============ */
  await open('?design=probe-cr193&scene=done&hist=open');
  const hp = await page.evaluate(() => {
    const pop = document.querySelector('.hist-pop');
    const btn = document.querySelector('.hist-btn');
    const a = btn.getBoundingClientRect();
    const b = pop.getBoundingClientRect();
    const rows = [...document.querySelectorAll('.hist-row')];
    return {
      count: rows.length,
      head: document.querySelector('.hist-pop .pop-head')?.innerText.replace(/\s+/g, ' ') || '',
      first: rows[0]?.innerText.replace(/\s+/g, ' ') || '',
      second: rows[1]?.innerText.replace(/\s+/g, ' ') || '',
      fourth: rows[3]?.innerText.replace(/\s+/g, ' ') || '',
      firstNameTitle: rows[0]?.querySelector('.hist-name')?.getAttribute('title') || '',
      firstTargetTitle: rows[0]?.querySelector('.hist-target')?.getAttribute('title') || '',
      w: Math.round(b.width), h: Math.round(b.height), over: pop.scrollHeight - pop.clientHeight,
      a: { left: a.left, right: a.right, top: a.top, bottom: a.bottom },
      b: { left: b.left, right: b.right, top: b.top, bottom: b.bottom },
      vw: innerWidth, vh: innerHeight,
      expanded: btn.getAttribute('aria-expanded'),
    };
  });
  check('历史浮层标题「检测历史 · 最近 20 次」并列出 8 条夹具（时间倒序、第一候选/置信度/目标/有效样本）',
    hp.count === 8 && hp.head.includes('检测历史 · 最近 20 次') && hp.first.includes('gpt-6.2-sol') && hp.first.includes('86%') && hp.first.includes('OpenAI 官方 · gpt-6.2-sol') && hp.first.includes('12-30 14:32') && hp.first.includes('3 / 3 · 用时 58.6s') && hp.second.includes('41%') && hp.fourth.includes('不像语言模型回答') && hp.fourth.includes('用时 25.3s'), hp);
  check('历史行名称与目标带 title 全名；按钮 aria-expanded=true', hp.firstNameTitle === 'gpt-6.2-sol' && hp.firstTargetTitle === 'OpenAI 官方 · gpt-6.2-sol · 2026-12-30 14:32' && hp.expanded === 'true', hp);
  check('历史浮层锚定按钮附近：下方 6px 优先/上方兜底、右缘对齐、视口内夹取，宽度 ≤392、高度 ≤272',
    hp.w <= 392 && hp.h <= 272 && hp.b.left >= 8 && hp.b.right <= hp.vw - 8 && hp.b.top >= 8 && hp.b.bottom <= hp.vh - 8 &&
    ((hp.b.top >= hp.a.bottom && hp.b.top - hp.a.bottom <= 8) || (hp.b.bottom <= hp.a.top && hp.a.top - hp.b.bottom <= 8)) && Math.abs(hp.b.right - hp.a.right) <= 2, hp);
  check('8 条夹具使浮层真实溢出可滚动且不改变卡片定高', hp.over > 0, hp);
  { const g = await geoOk(FIXED); check('历史浮层打开后结果卡/页面定高不变且无溢出', g.ok, g.g); }
  await shot('04-history-open-light');

  // UI-SCROLL-001 动态三态
  const sb0 = await page.evaluate(() => { const el = document.querySelector('.hist-pop'); return { active: el.classList.contains('scrollbar-active'), color: getComputedStyle(el).scrollbarColor, w: Math.round(el.getBoundingClientRect().width) }; });
  await page.locator('.hist-pop').hover();
  await wait(120);
  const sbHover = await page.evaluate(() => { const el = document.querySelector('.hist-pop'); return { active: el.classList.contains('scrollbar-active'), color: getComputedStyle(el).scrollbarColor }; });
  check('UI-SCROLL-001 初始/悬停：滑块透明且无活动类（悬停不唤醒）', sb0.active === false && /rgba\(0, 0, 0, 0\)|transparent|auto/.test(sb0.color) && sbHover.active === false, { sb0, sbHover });
  await page.mouse.wheel(0, 120);
  await wait(120);
  const sb1 = await page.evaluate(() => { const el = document.querySelector('.hist-pop'); return { active: el.classList.contains('scrollbar-active'), color: getComputedStyle(el).scrollbarColor, top: el.scrollTop, mainActive: document.querySelector('.scroll').classList.contains('scrollbar-active'), w: Math.round(el.getBoundingClientRect().width) }; });
  await page.screenshot({ path: path.join(shotDir, '05-history-scroll-active.png') });
  check('UI-SCROLL-001 滚动中：历史浮层显现滑块、不唤醒主滚动区、宽度不变', sb1.active === true && sb1.top > 0 && !/rgba\(0, 0, 0, 0\) rgba\(0, 0, 0, 0\)|transparent transparent/.test(sb1.color) && sb1.mainActive === false && sb1.w === sb0.w, sb1);
  await wait(850);
  const sb2 = await page.evaluate(() => { const el = document.querySelector('.hist-pop'); return { active: el.classList.contains('scrollbar-active'), top: el.scrollTop }; });
  check('UI-SCROLL-001 停止 700ms 后：滑块隐藏且内容保留滚动位置', sb2.active === false && sb2.top > 0 && sb2.top === sb1.top, sb2);
  await page.screenshot({ path: path.join(shotDir, '06-history-scroll-hidden.png') });
  await page.keyboard.press('Escape');
  await wait(140);
  check('Esc 关闭历史浮层并恢复 aria-expanded=false', (await page.locator('.hist-pop').count()) === 0 && (await page.locator('.hist-btn').getAttribute('aria-expanded')) === 'false');

  // 再次打开 → 外部点击关闭；按钮切换打开
  await page.locator('.hist-btn').click();
  await wait(220);
  check('点击「历史记录」按钮打开浮层', (await page.locator('.hist-pop').count()) === 1 && (await page.locator('.hist-row').count()) === 8);
  await page.locator('#title').click();
  await wait(140);
  check('外部点击关闭历史浮层', (await page.locator('.hist-pop').count()) === 0);

  /* ============ 6. 点击历史记录回显 + 只读 + 退出回看 ============ */
  await page.locator('.hist-btn').click();
  await wait(220);
  await page.locator('.hist-row').nth(2).click(); // h3：Anthropic 官方 · claude-opus-5.6 · 92% · 31.2s
  await wait(240);
  const hv = await page.evaluate(() => ({
    popClosed: document.querySelectorAll('.hist-pop').length,
    history: document.body.dataset.history,
    meta: document.querySelector('.sec-meta')?.textContent,
    hero: document.querySelector('.hero-name')?.textContent,
    heroTitle: document.querySelector('.hero-name')?.getAttribute('title'),
    score: document.querySelector('.hero-score')?.innerText.replace(/\s+/g, ' '),
    note: document.querySelector('.res-head .note')?.textContent,
    banner: document.querySelector('.res-banner')?.innerText.replace(/\s+/g, ' ') || '',
    bannerTone: document.querySelector('.res-banner')?.className || '',
    btnActive: document.querySelector('.hist-btn')?.classList.contains('active'),
    btnExpanded: document.querySelector('.hist-btn')?.getAttribute('aria-expanded'),
    matchText: document.querySelector('.match-btn')?.textContent.trim(), matchDisabled: document.querySelector('.match-btn')?.disabled, matchTitle: document.querySelector('.match-btn')?.getAttribute('title'),
    retries: document.querySelectorAll('[data-act="retry"], [data-act="retry-reroll"]').length,
    prompts: [...document.querySelectorAll('.chal-prompt')].map((e) => e.textContent.slice(0, 24)),
    selectProvider: document.querySelectorAll('.cfg select')[0]?.value,
    selectModel: document.querySelectorAll('.cfg select')[1]?.value,
    rows: [...document.querySelectorAll('.cand .cand-row')].map((r) => r.innerText.replace(/\s+/g, ' ')),
    rest: document.querySelector('.cand-rest')?.textContent || '',
  }));
  check('点击历史记录：浮层关闭，整次检测回显（三道挑战题面/统计 + 第一候选 claude-opus-5.6 92% + 候选行 + 其余汇总 + 有效样本 3 / 3 · 用时 31.2s）',
    hv.popClosed === 0 && hv.history === 'h3' && hv.meta === '有效样本 3 / 3 · 用时 31.2s' && hv.hero === 'claude-opus-5.6' && hv.heroTitle === 'claude-opus-5.6' && hv.score.includes('92%') && hv.rows.length === 4 && hv.rows[0].includes('gpt-6.2-sol') && hv.rows[0].includes('4.1%') && hv.rest === '其余 84 个模型合计 0.5%' && hv.prompts.length === 3 && hv.prompts[0].includes('请完成下面的无语义整数选择任务'), hv);
  check('回看态标识：说明「历史记录回看」、信息条「2026-12-29 21:40 · Anthropic 官方 · claude-opus-5.6」+「退出回看」、历史按钮激活',
    hv.note === '历史记录回看' && hv.banner.includes('2026-12-29 21:40 · Anthropic 官方 · claude-opus-5.6') && hv.banner.includes('退出回看') && hv.bannerTone.includes('res-banner info') && hv.btnActive === true && hv.btnExpanded === 'false' && hv.matchText === '重新匹配' && hv.matchDisabled === true && hv.matchTitle.includes('只读'), hv);
  check('回显不改写检测目标下拉（仍为当前 OpenAI 官方 / gpt-6.2-sol）', hv.selectProvider === 'OpenAI 官方' && hv.selectModel === 'gpt-6.2-sol', hv);
  { const g = await geoOk(FIXED); check('回看态定高等高 100/180·130/226/522、无溢出', g.ok, g.g); }
  await shot('07-history-view-claude-light');

  // 回看态打开历史浮层：当前记录高亮；切换到 h2（低置信度 41%）
  await page.locator('.hist-btn').click();
  await wait(240);
  const activeRow = await page.evaluate(() => ({ activeCount: document.querySelectorAll('.hist-row.active').length, activeText: document.querySelector('.hist-row.active')?.innerText.replace(/\s+/g, ' '), sel: document.querySelector('.hist-row.active')?.getAttribute('aria-selected') }));
  check('历史浮层中当前回看记录高亮（唯一 active、aria-selected=true）', activeRow.activeCount === 1 && activeRow.activeText.includes('claude-opus-5.6') && activeRow.sel === 'true', activeRow);
  await page.locator('.hist-row').nth(1).click();
  await wait(240);
  const hv2 = await page.evaluate(() => ({
    history: document.body.dataset.history,
    meta: document.querySelector('.sec-meta')?.textContent,
    hero: document.querySelector('.hero-name')?.textContent,
    score: document.querySelector('.hero-score')?.innerText.replace(/\s+/g, ' '),
    lowBadge: document.querySelectorAll('.hero-label .badge.warn').length,
    banner: document.querySelector('.res-banner')?.innerText.replace(/\s+/g, ' ') || '',
    note: document.querySelector('.res-head .note')?.textContent,
  }));
  check('切换另一条历史（低置信度 41%）：回显该记录、置信度不足徽章保留、提醒槽仍为回看信息条',
    hv2.history === 'h2' && hv2.meta === '有效样本 3 / 3 · 用时 27.9s' && hv2.hero === 'gpt-6.2-sol' && hv2.score.includes('41%') && hv2.lowBadge === 1 && hv2.banner.includes('2026-12-30 13:05 · 中转站 A · gpt-6.2-sol') && hv2.note === '历史记录回看', hv2);
  await shot('08-history-view-lowconf-light');

  // 回看态只读：失败题无重试；不像语言模型无重测按钮
  await open('?design=probe-cr193&scene=done&hist=view&hi=4');
  const ro = await page.evaluate(() => ({
    history: document.body.dataset.history,
    meta: document.querySelector('.sec-meta')?.textContent,
    badges: [...document.querySelectorAll('.chal .badge')].map((b) => b.textContent.trim()),
    retries: document.querySelectorAll('[data-act="retry"], [data-act="retry-reroll"]').length,
    score: document.querySelector('.hero-score')?.innerText.replace(/\s+/g, ' '),
    pcCount: document.querySelectorAll('.cand-row .pc').length,
    rest: document.querySelector('.cand-rest')?.textContent || '',
    banner: document.querySelector('.res-banner')?.innerText || '',
  }));
  check('回看部分排名记录：只读（无重试/更换题链接）、置信度不可用、有效样本 2 / 3 · 仅排名、仍显示回看信息条',
    ro.history === 'h5' && ro.meta === '有效样本 2 / 3 · 仅排名' && ro.badges.includes('失败') && ro.retries === 0 && ro.score.includes('置信度不可用') && ro.pcCount === 0 && ro.rest.includes('按相似度排在后面') && ro.banner.includes('退出回看'), ro);
  await shot('09-history-view-partial-readonly');

  await open('?design=probe-cr193&scene=done&hist=view&hi=3');
  const nmHist = await page.evaluate(() => ({
    meta: document.querySelector('.sec-meta')?.textContent,
    note: document.querySelector('.res-head .note')?.textContent,
    block: document.querySelector('.notmodel')?.innerText.replace(/\s+/g, ' ') || '',
    buttons: document.querySelectorAll('.notmodel .btn').length,
    banner: document.querySelector('.res-banner')?.innerText || '',
  }));
  check('回看「不像语言模型回答」记录：无排名状态块回显、隐藏「换一组提示词并重测」、说明历史记录回看、有效样本 3 / 3 · 用时 25.3s',
    nmHist.meta === '有效样本 3 / 3 · 用时 25.3s' && nmHist.note === '历史记录回看' && nmHist.block.includes('不像语言模型回答') && nmHist.buttons === 0 && nmHist.banner.includes('2026-12-29 20:12 · OpenAI 官方 · gpt-6.2-sol'), nmHist);
  await shot('10-history-view-notmodel-readonly');

  /* ---------- 重新匹配：只用当前样本重算指纹库，不重新发送挑战 ---------- */
  await open('?design=probe-cr193&scene=done');
  const m0 = await page.evaluate(() => ({ text: document.querySelector('.match-btn')?.textContent.trim(), disabled: document.querySelector('.match-btn')?.disabled }));
  await page.locator('.match-btn').click();
  await wait(120);
  const mBusy = await page.evaluate(() => ({ text: document.querySelector('.match-btn')?.textContent.trim(), disabled: document.querySelector('.match-btn')?.disabled, matching: document.body.dataset.matching }));
  { const g = await geoOk(FIXED); check('重新匹配进行中：按钮显示「匹配中…」并禁用、卡片定高不变', m0.text === '重新匹配' && m0.disabled === false && mBusy.text === '匹配中…' && mBusy.disabled === true && mBusy.matching === '1' && g.ok, { m0, mBusy, g: g.g }); }
  await shot('11b-match-busy-light');
  await wait(1000);
  const mDone = await page.evaluate(() => ({ text: document.querySelector('.match-btn')?.textContent.trim(), disabled: document.querySelector('.match-btn')?.disabled, matching: document.body.dataset.matching, meta: document.querySelector('.sec-meta')?.textContent, hero: document.querySelector('.hero-name')?.textContent }));
  { const g = await geoOk(FIXED); check('重新匹配完成：按钮恢复「重新匹配」可用、不重新发送挑战（挑战题面不变）、结果卡定高不变', mDone.text === '重新匹配' && mDone.disabled === false && mDone.matching === '' && mDone.meta === '有效样本 3 / 3 · 用时 26.4s' && mDone.hero === 'gpt-6.2-sol' && g.ok, { mDone, g: g.g }); }
  // match=busy 参数直接演示匹配中态
  await open('?design=probe-cr193&scene=done&match=busy');
  const mb = await page.evaluate(() => ({ text: document.querySelector('.match-btn')?.textContent.trim(), disabled: document.querySelector('.match-btn')?.disabled }));
  check('match=busy 场景：匹配中按钮禁用并可截图', mb.text === '匹配中…' && mb.disabled === true, mb);
  await shot('12b-match-busy-param-light');

  // 退出回看：恢复本次结果（h1 回看 → 退出 → 当前 done 结果 26.4s）
  await open('?design=probe-cr193&scene=done&hist=view&hi=0');
  const beforeExit = await page.evaluate(() => ({ meta: document.querySelector('.sec-meta')?.textContent, history: document.body.dataset.history }));
  await page.locator('.res-banner .link').click();
  await wait(220);
  const afterExit = await page.evaluate(() => ({
    meta: document.querySelector('.sec-meta')?.textContent,
    history: document.body.dataset.history,
    note: document.querySelector('.res-head .note')?.textContent,
    banner: document.querySelectorAll('.res-banner').length,
    hero: document.querySelector('.hero-name')?.textContent,
    btnActive: document.querySelector('.hist-btn')?.classList.contains('active'),
  }));
  check('退出回看：有效样本/用时与结果恢复为回看前内容（26.4s、gpt-6.2-sol、按库内相对概率、无信息条、按钮非激活）',
    beforeExit.history === 'h1' && beforeExit.meta === '有效样本 3 / 3 · 用时 58.6s' && afterExit.history === '' && afterExit.meta === '有效样本 3 / 3 · 用时 26.4s' && afterExit.note === '按库内相对概率从高到低' && afterExit.banner === 0 && afterExit.hero === 'gpt-6.2-sol' && afterExit.btnActive === false, { beforeExit, afterExit });
  await shot('11-exit-history-view-light');

  // 换一组提示词：退出回看并回到待检测（有效样本 0 / 3、历史按钮非激活）
  await open('?design=probe-cr193&scene=done&hist=view&hi=0');
  await page.locator('[data-act="refresh"]').click();
  await wait(260);
  const afterRefresh = await page.evaluate(() => ({
    scene: document.body.dataset.scene, history: document.body.dataset.history,
    meta: document.querySelector('.sec-meta')?.textContent,
    steps: document.querySelectorAll('.step').length,
    histDisabled: document.querySelector('.hist-btn')?.disabled,
    active: document.querySelector('.hist-btn')?.classList.contains('active'),
  }));
  check('回看态点「换一组提示词」：退出回看并回到待检测（有效样本 0 / 3、三步说明、历史按钮可用）',
    afterRefresh.scene === 'idle' && afterRefresh.history === '' && afterRefresh.meta === '有效样本 0 / 3' && afterRefresh.steps === 3 && afterRefresh.histDisabled === false && afterRefresh.active === false, afterRefresh);

  /* ============ 7. 历史浮层空态/失败/加载 ============ */
  for (const [q, expectText, selector] of [
    ['?design=probe-cr193&scene=done&hist=empty', '暂无检测记录', '.hist-state'],
    ['?design=probe-cr193&scene=done&hist=error', '历史记录读取失败', '.hist-error[role="alert"]'],
    ['?design=probe-cr193&scene=done&hist=loading', '正在加载检测历史…', '.hist-state'],
  ]) {
    await open(q);
    const st = await page.evaluate((sel) => ({ text: document.querySelector(sel)?.innerText.replace(/\s+/g, ' ') || '', rows: document.querySelectorAll('.hist-row').length, pop: !!document.querySelector('.hist-pop') }), selector);
    check(`历史浮层状态：${expectText}`, st.pop && st.text.includes(expectText) && st.rows === 0, st);
    if (q.includes('empty')) await shot('12-history-empty');
    if (q.includes('error')) await shot('13-history-error');
  }
  await open('?design=probe-cr193&scene=done&hist=error');
  await page.locator('.hist-error .link').click();
  await wait(220);
  const retried = await page.evaluate(() => ({ rows: document.querySelectorAll('.hist-row').length, err: document.querySelectorAll('.hist-error').length }));
  check('历史读取失败点击「重试」后恢复列表（8 条）', retried.rows === 8 && retried.err === 0, retried);

  /* ============ 8. 菜单切换：通用设置 / 插件管理 页头同步 ============ */
  await open('?design=probe-cr193&scene=done&menu=general');
  const gen = await page.evaluate(() => ({ title: document.getElementById('title').textContent, sub: document.getElementById('sub').textContent, active: document.querySelector('#navlist button.active')?.textContent }));
  check('切到通用设置：左栏选中、页头标题与说明同步', gen.title === '通用设置' && gen.active === '通用设置' && gen.sub.includes('用户信息'), gen);
  await shot('14-nav-general-light');
  await open('?design=probe-cr193&scene=done&menu=plugins');
  const plug = await page.evaluate(() => ({ title: document.getElementById('title').textContent, sub: document.getElementById('sub').textContent, active: document.querySelector('#navlist button.active')?.textContent }));
  check('切到插件管理：左栏选中、页头标题与说明同步', plug.title === '插件管理' && plug.active === '插件管理' && plug.sub.includes('本机受管插件'), plug);
  await shot('15-nav-plugins-light');

  /* ============ 9. 主题与视口 ============ */
  await open('?design=probe-cr193&scene=done&theme=dark&hist=view&hi=0');
  const dark = await page.evaluate(() => ({ theme: document.documentElement.dataset.theme, bg: getComputedStyle(document.querySelector('.set-modal')).backgroundColor }));
  check('深色主题回看态：主题生效且非白底', dark.theme === 'dark' && dark.bg !== 'rgb(255, 255, 255)', dark);
  await shot('16-history-view-dark');
  await open('?design=probe-cr193&scene=done&theme=dark&hist=open');
  await shot('17-history-open-dark');

  await open('?design=probe-cr193&scene=done&hist=open', 1100, 700);
  const v1100 = await page.evaluate(() => { const m = document.querySelector('.set-modal').getBoundingClientRect(); const pop = document.querySelector('.hist-pop').getBoundingClientRect(); return { w: Math.round(m.width), h: Math.round(m.height), docX: document.documentElement.scrollWidth - document.documentElement.clientWidth, popIn: pop.top >= 0 && pop.bottom <= 700 && pop.left >= 0 && pop.right <= 1100 }; });
  { const g = await geoOk(FIXED); check('1100×700：弹窗 1040×660、无横向/主区溢出、历史浮层留在视口内', v1100.w === 1040 && v1100.h === 660 && v1100.docX === 0 && v1100.popIn && g.ok, { v1100, g: g.g }); }
  await shot('18-history-open-1100');

  await open('?design=probe-cr193&scene=done&hist=open', 390, 844);
  const v390 = await page.evaluate(() => {
    const m = document.querySelector('.set-modal').getBoundingClientRect();
    const pop = document.querySelector('.hist-pop').getBoundingClientRect();
    const a = document.querySelector('.sec-head > div:first-child').getBoundingClientRect();
    const b = document.querySelector('.sec-tools').getBoundingClientRect();
    const overlap = !(a.right <= b.left || b.right <= a.left || a.bottom <= b.top || b.bottom <= a.top);
    return { w: Math.round(m.width), docX: document.documentElement.scrollWidth - document.documentElement.clientWidth, cols: getComputedStyle(document.querySelector('.chal-grid')).gridTemplateColumns.split(' ').filter(Boolean).length, nav: getComputedStyle(document.querySelector('.nav')).display, pop: { left: pop.left, right: pop.right, top: pop.top, bottom: pop.bottom }, overlap, meta: document.querySelector('.sec-meta')?.textContent };
  });
  check('390×844：无横向溢出、三题单列、左栏隐藏、历史浮层留在视口内、挑战标题与有效样本/用时及换词组不重叠', v390.docX === 0 && v390.cols === 1 && v390.nav === 'none' && v390.pop.left >= 0 && v390.pop.right <= 390 && v390.pop.bottom <= 844 && v390.w <= 358 && v390.overlap === false && v390.meta === '有效样本 3 / 3 · 用时 26.4s', v390);
  await shot('19-history-open-390');

  /* ============ 10. 其余现行设置页原型左栏名称同步 ============ */
  const others = [
    ['docs/UI/settings-cr168/index.html', ['通用设置', '插件管理']],
    ['docs/UI/settings-plugins-cr157/index.html', ['通用设置', '插件管理']],
    ['docs/UI/model-routing-cr174/index.html', ['通用设置', '插件管理']],
    ['docs/UI/abilities-cr164/index.html', ['通用设置', '插件管理']],
    ['docs/UI/settings-search-cr138/index.html', ['通用设置']],
  ];
  for (const [rel, labels] of others) {
    await page.goto(pathToFileURL(path.join(root, rel)).href, { waitUntil: 'load' });
    await wait(220);
    const text = await page.evaluate(() => document.body.innerText);
    check(`${rel} 左栏含新名称 ${labels.join(' / ')}`, labels.every((l) => text.includes(l)) && !/(^|\n)通用(\n|$)/.test(text), labels);
    if (rel.includes('settings-plugins-cr157')) {
      const t = await page.evaluate(() => ({ title: document.getElementById('set-title')?.textContent || '', jump: document.getElementById('kb-jump-settings')?.textContent || '' }));
      check('插件页原型页头标题为 插件管理 且知识库联动按钮为「前往设置 → 插件管理」', t.title === '插件管理' && t.jump === '前往设置 → 插件管理', t);
    }
    if (rel.includes('settings-cr168')) {
      await page.goto(pathToFileURL(path.join(root, rel)).href + '?page=general', { waitUntil: 'load' });
      await wait(200);
      const t = await page.evaluate(() => ({ title: document.getElementById('title')?.textContent, nav: [...document.querySelectorAll('#navlist button')].map((b) => b.textContent) }));
      check('设置壳原型切到通用设置页头标题同步', t.title === '通用设置' && t.nav[0] === '通用设置' && t.nav[6] === '插件管理', t);
    }
  }

  check('0 页面脚本异常', errors.length === 0, errors);

  const payload = {
    task: 'CR-226 UI-CR226-v1 可操作设计稿验证',
    time: new Date().toISOString(),
    designFile: 'docs/UI/probe-cr193/index.html',
    designVersion: 'UI-CR226-v1',
    resources,
    browser: 'Microsoft Edge headless（Playwright）',
    checksPassed: checks.length,
    checks,
    pageErrors: errors,
    screenshots: fs.readdirSync(shotDir).filter((f) => f.endsWith('.png')).sort(),
    scope: '仅验证 docs/UI 可操作设计稿（probe-cr193 与设置壳/插件/路由/能力/搜索原型左栏名）的结构、定高、交互与按需滚动条；演示数据为情景夹具，不代表正式软件、真实持久化历史、真实供应商或真实指纹库结果。',
  };
  fs.writeFileSync(path.join(root, 'docs/Test/cr226-design-results.json'), JSON.stringify(payload, null, 2) + '\n', 'utf8');
  console.log(`CR-226 设计验证 ${checks.length}/${checks.length} 通过；截图 ${payload.screenshots.length} 张`);
  console.log(JSON.stringify(resources, null, 2));
} finally {
  await browser.close();
}
