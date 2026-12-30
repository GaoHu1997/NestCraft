// CR-201 设计稿验证：工作区默认项目、模型检测提示行与单题重试、模型路由默认折叠、模型选择器默认路由。
// 仅验证可操作设计稿（不修改或断言正式软件已实现），不改动历史验证脚本与结果。
import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';
import { pathToFileURL } from 'node:url';
import { chromium } from 'file:///C:/Users/gaohu/AppData/Local/npm-cache/_npx/e41f203b7505f1fb/node_modules/playwright/index.mjs';

const root = process.cwd();
const wrapper = path.join(root, 'docs/UI/仿真原型UI.html');
const wrapperUrl = pathToFileURL(wrapper).href;
const resourceDirs = {
  workspace: path.join(root, 'docs/UI/workspace-cr196'),
  probe: path.join(root, 'docs/UI/probe-cr193'),
  routing: path.join(root, 'docs/UI/model-routing-cr174'),
  picker: path.join(root, 'docs/UI/model-picker-cr201'),
};
const shotDir = path.join(root, 'docs/Test/screenshots/cr201-design');
fs.mkdirSync(shotDir, { recursive: true });
for (const f of fs.readdirSync(shotDir)) if (f.endsWith('.png')) fs.unlinkSync(path.join(shotDir, f));

const hashFile = (file) => crypto.createHash('sha256').update(fs.readFileSync(file)).digest('hex').toUpperCase();
const hashes = {
  'docs/UI/仿真原型UI.html': hashFile(wrapper),
  'docs/UI/workspace-cr196/index.html': hashFile(path.join(resourceDirs.workspace, 'index.html')),
  'docs/UI/workspace-cr196/cr196.css': hashFile(path.join(resourceDirs.workspace, 'cr196.css')),
  'docs/UI/workspace-cr196/cr196.js': hashFile(path.join(resourceDirs.workspace, 'cr196.js')),
  'docs/UI/probe-cr193/index.html': hashFile(path.join(resourceDirs.probe, 'index.html')),
  'docs/UI/model-routing-cr174/index.html': hashFile(path.join(resourceDirs.routing, 'index.html')),
  'docs/UI/model-routing-cr174/routing.css': hashFile(path.join(resourceDirs.routing, 'routing.css')),
  'docs/UI/model-routing-cr174/routing.js': hashFile(path.join(resourceDirs.routing, 'routing.js')),
  'docs/UI/model-picker-cr201/index.html': hashFile(path.join(resourceDirs.picker, 'index.html')),
  'docs/UI/model-picker-cr201/picker.css': hashFile(path.join(resourceDirs.picker, 'picker.css')),
  'docs/UI/model-picker-cr201/picker.js': hashFile(path.join(resourceDirs.picker, 'picker.js')),
};

const browser = await chromium.launch({ executablePath: 'C:/Program Files (x86)/Microsoft/Edge/Application/msedge.exe', headless: true });
const page = await browser.newPage({ viewport: { width: 1440, height: 900 }, deviceScaleFactor: 2 });
const errors = [];
page.on('pageerror', (e) => errors.push(String(e)));
page.on('console', (m) => { if (m.type() === 'error') errors.push('console: ' + m.text()); });

const checks = [];
const results = [];
const startedAt = new Date().toISOString();
const check = (name, ok, detail = '') => {
  if (!ok) throw new Error('FAIL: ' + name + (detail ? ' | ' + detail : ''));
  checks.push(name);
  results.push({ name, ok: true, detail });
};
const wait = (ms = 120) => page.waitForTimeout(ms);
const open = async (url, w = 1440, h = 900) => {
  await page.setViewportSize({ width: w, height: h });
  await page.goto(url, { waitUntil: 'load' });
  await page.waitForSelector('.mnav, .cfg, .auto-card, .chat-model-pop', { timeout: 8000 });
  await wait(220);
};
const entry = (q, w = 1440, h = 900) => open(wrapperUrl + q, w, h);
const shot = async (name) => { await wait(160); await page.screenshot({ path: path.join(shotDir, name.endsWith('.png') ? name : name + '.png') }); };
let shots = 0;
const snap = async (name) => { await shot(`${String(++shots).padStart(2, '0')}-${name}.png`); };

const wsState = () => page.evaluate(() => {
  const def = document.querySelector('.ws-default-group');
  const firstNormal = document.querySelector('.ws-proj-list .ws-proj');
  const dr = def ? def.getBoundingClientRect() : null;
  const nr = firstNormal ? firstNormal.getBoundingClientRect() : null;
  return {
    page: document.body.dataset.page,
    defExists: !!def,
    defCls: def?.querySelector('.ws-proj')?.className || '',
    badge: def?.querySelector('.ws-proj-badge')?.textContent || '',
    firstName: document.querySelector('.ws-proj .ws-proj-name')?.textContent || '',
    order: [...document.querySelectorAll('.ws-proj')].map((x) => x.dataset.project),
    defMenu: !!document.querySelector('.ws-proj--default [data-act="project-menu"]'),
    defMenuText: def?.innerText || '',
    defPlus: !!document.querySelector('.ws-proj--default [data-act="new-session"]'),
    defExpanded: document.querySelector('.ws-proj--default .ws-proj-toggle')?.getAttribute('aria-expanded') || null,
    defSessionsHidden: document.querySelector('#ws-sess-default')?.hidden === true,
    defSessions: [...document.querySelectorAll('#ws-sess-default .ws-sess')].map((x) => x.innerText.replace(/\n+/g, ' ')),
    defTitle: document.querySelector('.ws-proj--default .ws-proj-toggle')?.getAttribute('title') || '',
    gap: dr && nr ? Math.round(nr.top - dr.bottom) : null,
    countText: document.querySelector('.ws-count')?.textContent || '',
    countTitle: document.querySelector('.ws-count')?.getAttribute('title') || '',
    projectsChips: [...document.querySelectorAll('.ps-proj-chip')].map((x) => x.textContent.trim()),
    projectsNote: document.querySelector('.ps-proj-exclude')?.textContent || '',
    navProjectCount: document.querySelector('.mnav .nav-item[data-page="projects"] .nc-nav-count')?.textContent || '',
    inlineHint: document.querySelector('.ws-empty--inline')?.innerText || '',
    oldEmpty: document.body.innerText.includes('工作区还没有项目'),
    searchHint: document.querySelector('.ws-search-hint')?.textContent || '',
    docX: document.documentElement.scrollWidth - document.documentElement.clientWidth,
  };
});

try {
  /* ================= A. 工作区默认项目 ================= */
  await entry('?design=workspace-cr196');
  const w0 = await wsState();
  check('A1 唯一入口工作区：默认项目固定置顶（data-project=default，名称「默认项目」，徽标「默认」）', w0.page === 'workspace' && w0.defExists && w0.order[0] === 'default' && w0.firstName === '默认项目' && w0.badge === '默认', JSON.stringify(w0));
  check('A2 默认项目行：仅「+ 新建会话」，无项目「…」菜单/移除/在项目中打开；有 data/default-project 路径说明', w0.defPlus && !w0.defMenu && !w0.defMenuText.includes('从工作区移除') && !w0.defMenuText.includes('在项目中打开') && w0.defTitle.includes('data/default-project'), JSON.stringify(w0));
  check('A3 默认项目与普通项目间距 12px；默认项目在最前，普通项目 4 个照常展示', w0.gap === 12 && JSON.stringify(w0.order) === JSON.stringify(['default', 'booking', 'ops', 'kb', 'growth']) && w0.defSessions.length === 2, JSON.stringify(w0));
  check('A4 工作区头部计数含默认项目「5 个项目」；主菜单项目管理计数仍为普通项目 6', w0.countText === '5 个项目' && w0.countTitle.includes('5 个项目') && w0.navProjectCount === '6', JSON.stringify({ c: w0.countText, t: w0.countTitle, n: w0.navProjectCount }));
  await snap('workspace-default-light');

  // 打开默认项目 + 新建会话
  await page.locator('#ws-sess-default .ws-sess').first().click();
  await wait();
  const defConv = await page.evaluate(() => ({ title: document.querySelector('.conv-title-row b')?.textContent, sub: document.querySelector('.conv-sub')?.innerText || '' }));
  check('A5 默认项目会话可打开：当前会话区标题与来源为默认项目', defConv.title?.includes('整理临时任务清单') && defConv.sub.includes('默认项目'), JSON.stringify(defConv));
  await page.locator('.ws-proj--default [data-act="new-session"]').click();
  await wait(180);
  const afterNew = await page.evaluate(() => ({
    defRows: [...document.querySelectorAll('#ws-sess-default .ws-sess')].map((x) => x.innerText.replace(/\n+/g, ' ')),
    selected: document.querySelector('.ws-sess.active')?.innerText.replace(/\n+/g, ' '),
    toast: document.getElementById('toast')?.innerText || '',
    bookingRows: [...document.querySelectorAll('#ws-sess-booking .ws-sess')].length,
  }));
  check('A6 默认项目「+」在默认项目下新建临时会话并选中；其他项目会话不变；提示含 data/default-project', afterNew.defRows.length === 3 && afterNew.defRows.some((r) => r.includes('新会话')) && afterNew.selected?.includes('新会话') && afterNew.toast.includes('默认项目') && afterNew.toast.includes('data/default-project') && afterNew.bookingRows === 5, JSON.stringify(afterNew));
  await snap('workspace-default-new-session');

  // 折叠/展开
  await page.locator('.ws-proj--default .ws-proj-toggle').click();
  await wait();
  const folded = await wsState();
  await page.locator('.ws-proj--default .ws-proj-toggle').click();
  await wait();
  const unfolded = await wsState();
  check('A7 默认项目可折叠/展开（aria-expanded 与 hidden 同步），不影响普通项目', folded.defExpanded === 'false' && folded.defSessionsHidden && unfolded.defExpanded === 'true' && !unfolded.defSessionsHidden, JSON.stringify({ folded: [folded.defExpanded, folded.defSessionsHidden], unfolded: [unfolded.defExpanded, unfolded.defSessionsHidden] }));

  // 搜索
  const search = page.locator('#wsSearch');
  await search.fill('默认');
  await wait(180);
  const s1 = await wsState();
  await snap('workspace-search-default');
  await search.fill('临时任务');
  await wait(180);
  const s2 = await wsState();
  await search.fill('zzzz');
  await wait(180);
  const s3 = await page.evaluate(() => ({ text: document.querySelector('.ws-empty')?.innerText || '', def: !!document.querySelector('.ws-default-group') }));
  await page.locator('[data-act="clear-search"]').first().click();
  await wait(180);
  const s4 = await wsState();
  check('A8 搜索：命中默认项目名称/会话时显示在首位；无匹配显示空态并隐藏默认项目；清空后默认项目恢复置顶', s1.defExists && s1.order[0] === 'default' && s1.defSessions.length === 3 && s2.defExists && s2.defSessions.some((r) => r.includes('临时任务清单')) && !s3.def && s3.text.includes('没有匹配「zzzz」') && s4.order[0] === 'default' && s4.gap === 12, JSON.stringify({ s1: s1.order, s2: s2.defSessions.length, s3: s3.text.slice(0, 60), s4: s4.order }));

  // 添加项目弹窗：候选不含默认项目（用重置后的页面）
  await entry('?design=workspace-cr196');
  await page.locator('#addProjectBtn').click();
  await wait(150);
  const addMenu = await page.evaluate(() => ({ text: document.querySelector('.ws-add-menu')?.innerText || '', items: document.querySelectorAll('.ws-add-menu [role="menuitem"]').length }));
  await snap('workspace-add-menu');
  check('A9 添加项目菜单仍为两项：已有项目/新增项目', addMenu.items === 2 && addMenu.text.includes('已有项目') && addMenu.text.includes('新增项目'), JSON.stringify(addMenu));
  await page.locator('[data-act="choose-existing-project"]').click();
  await wait(180);
  const addModal = await page.evaluate(() => ({ text: document.querySelector('.modal')?.innerText || '', rows: [...document.querySelectorAll('.modal .pick-row, .modal [data-pick-project], .modal li')].map((x) => x.innerText.replace(/\n+/g, ' ')), html: document.querySelector('.modal')?.innerText.includes('默认项目') }));
  await snap('workspace-add-existing-modal');
  check('A10 「已有项目」候选不含默认项目，仅列未加入工作区的普通项目（数据看板/移动端 App）', !addModal.html && addModal.text.includes('数据看板') && addModal.text.includes('移动端 App') && !addModal.text.includes('预约服务'), JSON.stringify(addModal).slice(0, 400));
  await page.keyboard.press('Escape');
  await wait(150);

  // 项目管理页
  await page.locator('.mnav .nav-item[data-page="projects"]').click();
  await wait(200);
  const pj = await wsState();
  await snap('projects-default-excluded');
  check('A11 项目管理页列表不含默认项目（仅 6 个普通项目），附排除说明', pj.page === 'projects' && pj.projectsChips.length === 6 && !pj.projectsChips.includes('默认项目') && pj.projectsNote.includes('不含工作区默认项目'), JSON.stringify({ chips: pj.projectsChips, note: pj.projectsNote }));

  // 空态（无普通项目）
  await entry('?design=workspace-cr196&scene=workspace-empty');
  const we = await wsState();
  await snap('workspace-default-only');
  check('A12 无普通项目时：仍显示默认项目（1 个项目）+「尚未添加常用项目」内联提示与添加项目入口，不再出现「工作区还没有项目」', we.defExists && we.countText === '1 个项目' && we.inlineHint.includes('尚未添加常用项目') && we.inlineHint.includes('添加项目') && !we.oldEmpty && we.order.join(',') === 'default', JSON.stringify({ count: we.countText, hint: we.inlineHint, old: we.oldEmpty }));

  // 深色 + 1100 + 390
  await entry('?design=workspace-cr196&theme=dark');
  const wd = await wsState();
  await snap('workspace-default-dark');
  check('A13 深色主题：默认项目可见、间距 12px、无横向溢出', wd.defExists && wd.gap === 12 && wd.docX === 0 && (await page.evaluate(() => document.documentElement.dataset.theme)) === 'dark', JSON.stringify({ gap: wd.gap, docX: wd.docX }));
  await entry('?design=workspace-cr196', 1100, 700);
  const w1100 = await wsState();
  await snap('workspace-default-1100');
  check('A14 1100×700：默认项目可用、间距 12px、无横向溢出', w1100.defExists && w1100.gap === 12 && w1100.docX === 0, JSON.stringify({ gap: w1100.gap, docX: w1100.docX }));
  await entry('?design=workspace-cr196', 390, 844);
  const w390 = await wsState();
  await snap('workspace-default-390');
  check('A15 390×844：单栏左树可见默认项目与普通项目，无横向溢出', w390.defExists && w390.gap === 12 && w390.docX === 0 && w390.order[0] === 'default', JSON.stringify({ gap: w390.gap, docX: w390.docX }));

  // UI-SCROLL-001 左树动态（1440 下默认项目增加后仍可滚动）
  await entry('?design=workspace-cr196');
  const scrollInfo = async () => page.evaluate(() => { const el = document.getElementById('wsTreeScroll'); return { over: el.scrollHeight - el.clientHeight, active: el.classList.contains('scrollbar-active'), w: Math.round(el.getBoundingClientRect().width) }; });
  const sc0 = await scrollInfo();
  await page.locator('#wsTreeScroll').hover();
  await wait(100);
  const scHover = await scrollInfo();
  await page.mouse.wheel(0, 60);
  await wait(80);
  const sc1 = await scrollInfo();
  await wait(840);
  const sc2 = await scrollInfo();
  check('A16 UI-SCROLL-001：左树溢出时静止隐藏、悬停不唤醒、实际滚动显现、停止 700ms 后隐藏、宽度不变', sc0.over > 0 && !sc0.active && scHover.active === false && sc1.active === true && sc1.w === sc0.w && sc2.active === false && sc2.w === sc0.w, JSON.stringify({ sc0, scHover, sc1, sc2 }));

  /* ================= B. 模型检测 ================= */
  const FIXED_NORMAL = JSON.stringify({ cfg: 100, chals: 180, chal: 130, res: 226, page: 522 });
  const probeGeo = () => page.evaluate(() => {
    const sz = (s) => Math.round(document.querySelector(s).getBoundingClientRect().height);
    return JSON.stringify({ cfg: sz('.cfg'), chals: sz('.chals'), chal: sz('.chal'), res: sz('.res'), page: sz('.probe-page') });
  });
  for (const scene of ['idle', 'running', 'done', 'partial', 'one-failed', 'lowconf', 'notmodel', 'anomaly']) {
    await entry('?design=probe-cr193&scene=' + scene);
    const p = await page.evaluate(() => ({
      meta: document.querySelectorAll('.cfg-meta').length,
      alert: document.querySelectorAll('.cfg-alert').length,
      cfgText: document.querySelector('.cfg')?.innerText.replace(/\n+/g, ' | ') || '',
      docX: document.documentElement.scrollWidth - document.documentElement.clientWidth,
    }));
    check(`B-${scene} 检测目标卡无状态提示行（.cfg-meta=0、无告警），无“先选择供应商/正在发送挑战/已取样完成/未通过/已更换提示词”等文案`, p.meta === 0 && p.alert === 0 && !/先选择供应商|正在发送挑战|均已取样完成|未通过|已更换提示词|等待开始检测/.test(p.cfgText), JSON.stringify(p));
    check(`B-${scene} 固定几何 100/180·130/226/522`, (await probeGeo()) === FIXED_NORMAL, await probeGeo());
    check(`B-${scene} 无横向溢出`, p.docX === 0);
    if (['idle', 'one-failed', 'done'].includes(scene)) await snap('probe-' + scene);
  }
  // error 态保留告警
  await entry('?design=probe-cr193&scene=error');
  const pe = await page.evaluate(() => {
    const alert = document.querySelector('.cfg-alert[role="alert"]');
    return {
      meta: document.querySelectorAll('.cfg-meta').length,
      alertText: alert?.innerText.replace(/\n+/g, ' ') || '',
      hasRetry: !!alert?.querySelector('button'),
      cfg: Math.round(document.querySelector('.cfg').getBoundingClientRect().height),
      page: Math.round(document.querySelector('.probe-page').getBoundingClientRect().height),
      docX: document.documentElement.scrollWidth - document.documentElement.clientWidth,
    };
  });
  await snap('probe-error-alert');
  check('B-error 配置读取失败保留 role=alert 告警与「重试」，无 .cfg-meta；几何 122/544，无横向溢出', pe.meta === 0 && pe.alertText.includes('读取供应商配置失败') && pe.hasRetry && pe.cfg === 122 && pe.page === 544 && pe.docX === 0, JSON.stringify(pe));

  // 单题重试
  await entry('?design=probe-cr193&scene=one-failed');
  const before = await page.evaluate(() => ({
    prompts: [...document.querySelectorAll('.chal-prompt')].map((x) => x.textContent),
    stats: [...document.querySelectorAll('.chal-stat')].map((x) => x.innerText.replace(/\n+/g, ' | ')),
    badges: [...document.querySelectorAll('.chal .badge')].map((x) => x.textContent.trim()),
  }));
  check('B-retry 前置：三道为有效/失败/有效，失败题带重试按钮', JSON.stringify(before.badges) === JSON.stringify(['有效', '失败', '有效']) && (await page.locator('[data-act="retry"]').count()) === 1, JSON.stringify(before.badges));
  await page.locator('[data-act="retry"]').click();
  await wait(120);
  const during = await page.evaluate(() => ({
    prompts: [...document.querySelectorAll('.chal-prompt')].map((x) => x.textContent),
    stats: [...document.querySelectorAll('.chal-stat')].map((x) => x.innerText.replace(/\n+/g, ' | ')),
    badges: [...document.querySelectorAll('.chal .badge')].map((x) => x.textContent.trim()),
    retrying: document.body.dataset.retrying,
    pending: document.querySelector('.pending')?.innerText.replace(/\n+/g, ' | ') || '',
    note: document.querySelector('.res-head')?.innerText.replace(/\n+/g, ' | ') || '',
    geo: (() => { const sz = (s) => Math.round(document.querySelector(s).getBoundingClientRect().height); return JSON.stringify({ cfg: sz('.cfg'), page: sz('.probe-page') }); })(),
  }));
  await snap('probe-retrying-one');
  check('B-retry 点击重试第 2 题：仅第 2 题取样中，第 1/3 题题面、徽章、有效整数与耗时完全不变；仅该题幅度变化', JSON.stringify(during.badges) === JSON.stringify(['有效', '取样中', '有效']) && during.prompts[0] === before.prompts[0] && during.prompts[2] === before.prompts[2] && during.stats[0] === before.stats[0] && during.stats[2] === before.stats[2] && during.retrying === '1' && during.pending.includes('正在重试第 2 题') && during.pending.includes('只重新请求该题，其他挑战的题目与结果保持不变') && during.note.includes('正在重试第 2 题'), JSON.stringify(during));
  check('B-retry 重试期间几何仍为 100/522', during.geo === JSON.stringify({ cfg: 100, page: 522 }), during.geo);
  await wait(1050);
  const afterRetry = await page.evaluate(() => ({
    prompts: [...document.querySelectorAll('.chal-prompt')].map((x) => x.textContent),
    stats: [...document.querySelectorAll('.chal-stat')].map((x) => x.innerText.replace(/\n+/g, ' | ')),
    badges: [...document.querySelectorAll('.chal .badge')].map((x) => x.textContent.trim()),
    retrying: document.body.dataset.retrying,
    hero: document.querySelector('.hero-score')?.innerText.replace(/\n+/g, ' | ') || '',
    bottom: document.querySelector('.probe-page').lastElementChild?.className || '',
    geo: (() => { const sz = (s) => Math.round(document.querySelector(s).getBoundingClientRect().height); return JSON.stringify({ cfg: sz('.cfg'), page: sz('.probe-page') }); })(),
  }));
  await snap('probe-retried-complete');
  check('B-retry 完成后：仅第 2 题变有效（301/7.4s），第 1/3 题题面与统计不变，三题有效自动出置信度 86% 与完整候选卡，几何不变', JSON.stringify(afterRetry.badges) === JSON.stringify(['有效', '有效', '有效']) && afterRetry.prompts.join('|') === before.prompts.join('|') && afterRetry.stats[0] === before.stats[0] && afterRetry.stats[2] === before.stats[2] && afterRetry.stats[1].includes('301') && afterRetry.stats[1].includes('7.4s') && afterRetry.retrying === '' && afterRetry.hero.includes('86%') && afterRetry.hero.includes('置信度（指纹库内）') && afterRetry.bottom.includes('res') && afterRetry.geo === JSON.stringify({ cfg: 100, page: 522 }), JSON.stringify(afterRetry));

  // 分布异常：更换第 2 题并重测仅该题
  await entry('?design=probe-cr193&scene=anomaly');
  const a0 = await page.evaluate(() => ({ prompts: [...document.querySelectorAll('.chal-prompt')].map((x) => x.textContent), stats: [...document.querySelectorAll('.chal-stat')].map((x) => x.innerText.replace(/\n+/g, ' | ')), banner: document.querySelector('.res-banner')?.innerText || '' }));
  await page.locator('[data-act="retry-reroll"]').click();
  await wait(120);
  const aDuring = await page.evaluate(() => ({ badges: [...document.querySelectorAll('.chal .badge')].map((x) => x.textContent.trim()), prompts: [...document.querySelectorAll('.chal-prompt')].map((x) => x.textContent) }));
  await wait(1100);
  const aAfter = await page.evaluate(() => ({ prompts: [...document.querySelectorAll('.chal-prompt')].map((x) => x.textContent), stats: [...document.querySelectorAll('.chal-stat')].map((x) => x.innerText.replace(/\n+/g, ' | ')), badges: [...document.querySelectorAll('.chal .badge')].map((x) => x.textContent.trim()), hero: document.querySelector('.hero-score')?.innerText || '' }));
  await snap('probe-anomaly-rerolled');
  check('B-anomaly 「更换第 2 题并重测」仅替换第 2 题题面并只重试该题；第 1/3 题题面/统计不变，完成后第 2 题有效', aDuring.badges[0] === '有效' && aDuring.badges[2] === '有效' && aDuring.badges[1] === '取样中' && aDuring.prompts[0] === a0.prompts[0] && aDuring.prompts[2] === a0.prompts[2] && aAfter.prompts[0] === a0.prompts[0] && aAfter.prompts[2] === a0.prompts[2] && aAfter.prompts[1] !== a0.prompts[1] && aAfter.stats[0] === a0.stats[0] && aAfter.stats[2] === a0.stats[2] && aAfter.badges.every((b) => b === '有效') && aAfter.hero.includes('86%'), JSON.stringify({ a0, aDuring, aAfter }));

  // 换一组提示词 + 浮层不回归
  await entry('?design=probe-cr193&scene=done');
  const rBefore = await page.locator('.chal-prompt').allInnerTexts();
  await page.locator('.chal-toggle').first().click();
  await wait(180);
  const pop1 = await page.evaluate(() => ({ pop: !!document.querySelector('.prompt-pop'), geo: (() => { const sz = (s) => Math.round(document.querySelector(s).getBoundingClientRect().height); return JSON.stringify({ cfg: sz('.cfg'), page: sz('.probe-page') }); })(), meta: document.querySelectorAll('.cfg-meta').length }));
  await page.keyboard.press('Escape');
  await wait(120);
  const noCand = await page.evaluate(() => ({ toggle: document.querySelectorAll('.cand-toggle, .cand-pop').length, hist: document.querySelectorAll('.hist-btn').length }));
  check('B-cand 全部候选浮层已移除（无 .cand-toggle/.cand-pop），存在历史记录按钮', noCand.toggle === 0 && noCand.hist === 1, JSON.stringify(noCand));
  await page.locator('.hist-btn').click();
  await wait(200);
  const pop2 = await page.evaluate(() => {
    const pop = document.querySelector('.hist-pop'); const btn = document.querySelector('.hist-btn');
    const a = btn.getBoundingClientRect(); const b = pop ? pop.getBoundingClientRect() : null;
    const sz = (s) => Math.round(document.querySelector(s).getBoundingClientRect().height);
    return { pop: !!pop, rows: document.querySelectorAll('.hist-pop .hist-row').length, near: !!b && ((b.top >= a.bottom && b.top - a.bottom <= 8) || (b.bottom <= a.top && a.top - b.bottom <= 8)), inView: !!b && b.left >= 0 && b.right <= innerWidth && b.top >= 0 && b.bottom <= innerHeight, geo: JSON.stringify({ cfg: sz('.cfg'), page: sz('.probe-page') }) };
  });
  await page.keyboard.press('Escape');
  await wait(120);
  await page.locator('[data-act="refresh"]').click();
  await wait(220);
  const rAfter = await page.locator('.chal-prompt').allInnerTexts();
  const rState = await page.evaluate(() => ({ scene: document.body.dataset.scene, meta: document.querySelectorAll('.cfg-meta').length, badges: [...document.querySelectorAll('.chal .badge')].map((x) => x.textContent.trim()), geo: (() => { const sz = (s) => Math.round(document.querySelector(s).getBoundingClientRect().height); return JSON.stringify({ cfg: sz('.cfg'), page: sz('.probe-page') }); })() }));
  check('B-overlay 原题浮层与历史记录浮层可用且不改尺寸；历史 8 条夹具锚定按钮附近并留在视口；「换一组提示词」仍整组替换三题并清空回待发送，无状态提示行', pop1.pop && pop1.geo === JSON.stringify({ cfg: 100, page: 522 }) && pop1.meta === 0 && pop2.pop && pop2.rows === 8 && pop2.near && pop2.inView && pop2.geo === JSON.stringify({ cfg: 100, page: 522 }) && JSON.stringify(rBefore) !== JSON.stringify(rAfter) && new Set(rAfter).size === 3 && rState.scene === 'idle' && rState.meta === 0 && JSON.stringify(rState.badges) === JSON.stringify(['待发送', '待发送', '待发送']) && rState.geo === JSON.stringify({ cfg: 100, page: 522 }), JSON.stringify({ pop1, pop2, rState }));

  // 检测页深色 + 390
  await entry('?design=probe-cr193&scene=one-failed&theme=dark', 390, 844);
  const p390 = await page.evaluate(() => ({
    theme: document.documentElement.dataset.theme,
    meta: document.querySelectorAll('.cfg-meta').length,
    alert: document.querySelectorAll('.cfg-alert').length,
    docX: document.documentElement.scrollWidth - document.documentElement.clientWidth,
    badges: [...document.querySelectorAll('.chal .badge')].map((x) => x.textContent.trim()),
  }));
  await snap('probe-390-dark');
  check('B-390 模型检测 390×844 深色：无状态提示行、无横向溢出，重试按钮仍可用', p390.theme === 'dark' && p390.meta === 0 && p390.alert === 0 && p390.docX === 0 && p390.badges.join(',') === '有效,失败,有效', JSON.stringify(p390));

  /* ================= C. 模型路由默认折叠 ================= */
  await entry('?design=model-routing-cr174');
  const r0 = await page.evaluate(() => {
    const cards = [...document.querySelectorAll('.auto-card,.route-card')];
    const custom = [...document.querySelectorAll('.custom-list .route-card')];
    const gap = custom.length > 1 ? Math.round(custom[1].getBoundingClientRect().top - custom[0].getBoundingClientRect().bottom) : null;
    const c = cards[0];
    const cs = getComputedStyle(c);
    return {
      n: cards.length,
      states: cards.map((x) => ({ id: x.dataset.groupId, aria: x.querySelector('.card-head-main')?.getAttribute('aria-expanded'), tag: x.querySelector('.card-head-main')?.tagName, hidden: x.querySelector('.route-details')?.hidden, h: Math.round(x.getBoundingClientRect().height), stateBadge: x.querySelector('.badge.state')?.textContent || '' })),
      gap,
      autoPad: `${cs.paddingTop} ${cs.paddingRight} ${cs.paddingBottom} ${cs.paddingLeft}`,
      autoRadius: cs.borderRadius,
      switchCount: document.querySelectorAll('.auto-card .switch, .route-card .switch').length,
      expandCount: document.querySelectorAll('.route-expand').length,
      docX: document.documentElement.scrollWidth - document.documentElement.clientWidth,
    };
  });
  await snap('routing-collapsed');
  check('C1 模型路由默认全部折叠：Auto + 4 自定义组均 aria-expanded=false、详情 hidden、折叠高 66px', r0.n === 5 && r0.states.every((s) => s.aria === 'false' && s.hidden === true && s.tag === 'BUTTON') && r0.states.every((s) => s.h === 66), JSON.stringify(r0.states));
  check('C2 折叠行对齐供应商：按钮主区、状态徽标「已启用」、开关/箭头齐备、内边距 12px 14px、圆角 10px、组间距 12px', r0.states.every((s) => s.stateBadge === '已启用') && r0.switchCount === 5 && r0.expandCount === 5 && r0.autoPad === '12px 14px 12px 14px' && r0.autoRadius === '10px' && r0.gap === 12, JSON.stringify({ pad: r0.autoPad, r: r0.autoRadius, gap: r0.gap, sw: r0.switchCount, ex: r0.expandCount }));
  check('C3 默认折叠时无横向溢出', r0.docX === 0);

  await page.locator('.route-card .card-head-main').first().click();
  await wait(150);
  const r1 = await page.evaluate(() => [...document.querySelectorAll('.auto-card,.route-card')].map((x) => ({ id: x.dataset.groupId, aria: x.querySelector('.card-head-main')?.getAttribute('aria-expanded'), hidden: x.querySelector('.route-details')?.hidden, editVisible: (() => { const b = x.querySelector('[data-act="edit-custom"]'); return !!b && b.offsetParent !== null; })() })));
  await snap('routing-one-expanded');
  check('C4 点击自定义组主区仅展开该组（aria=true、详情显示、编辑按钮可见），Auto 与其他自定义组仍折叠', r1[1].aria === 'true' && r1[1].hidden === false && r1[1].editVisible && r1[0].aria === 'false' && r1[0].hidden === true && r1[2].aria === 'false' && r1[3].aria === 'false' && r1[4].aria === 'false', JSON.stringify(r1));
  await page.locator('.route-card .switch').nth(1).click();
  await wait(150);
  const r2 = await page.evaluate(() => [...document.querySelectorAll('.auto-card,.route-card')].map((x) => ({ id: x.dataset.groupId, aria: x.querySelector('.card-head-main')?.getAttribute('aria-expanded'), checked: x.querySelector('.switch')?.getAttribute('aria-checked') })));
  await page.locator('.route-card .switch').nth(1).click();
  await wait(100);
  check('C5 切换启停开关不展开/折叠卡片（该组仍 aria-expanded=false）；恢复开关', r2[2].aria === 'false' && r2[2].checked === 'false' && r2[1].aria === 'true', JSON.stringify(r2));
  await page.locator('.auto-card .route-expand').click();
  await wait(150);
  const r3 = await page.evaluate(() => [...document.querySelectorAll('.auto-card,.route-card')].map((x) => ({ id: x.dataset.groupId, aria: x.querySelector('.card-head-main')?.getAttribute('aria-expanded'), hasTiers: !!x.querySelector('.tier-grid'), hasConfigure: !!x.querySelector('[data-act="edit-auto"]') })));
  await snap('routing-auto-expanded');
  check('C6 点击 Auto 箭头仅展开 Auto：显示三档配置与「配置模型」，其余保持各自状态', r3[0].aria === 'true' && r3[0].hasTiers && r3[0].hasConfigure && r3[1].aria === 'true' && r3[2].aria === 'false', JSON.stringify(r3));
  await page.locator('#route-search').fill('顺序池');
  await wait(180);
  const rs = await page.evaluate(() => ({ cards: [...document.querySelectorAll('.route-card')].map((x) => x.dataset.groupId), auto: !!document.querySelector('.auto-card'), empty: !document.getElementById('custom-empty')?.hidden }));
  await page.locator('#route-search').fill('');
  await wait(150);
  check('C7 搜索作用于所有分组，不影响折叠逻辑（命中「顺序池」仅显示主力编码顺序池，清空恢复全部）', JSON.stringify(rs.cards) === JSON.stringify(['route-main-order']) && rs.auto && !rs.empty, JSON.stringify(rs));

  await entry('?design=model-routing-cr174&scene=dark');
  const rd = await page.evaluate(() => ({ theme: document.documentElement.dataset.theme, collapsed: [...document.querySelectorAll('.auto-card,.route-card')].every((x) => x.querySelector('.card-head-main')?.getAttribute('aria-expanded') === 'false'), docX: document.documentElement.scrollWidth - document.documentElement.clientWidth }));
  await snap('routing-dark');
  check('C8 深色主题：仍默认全部折叠、无横向溢出', rd.theme === 'dark' && rd.collapsed && rd.docX === 0, JSON.stringify(rd));
  await entry('?design=model-routing-cr174&scene=narrow', 390, 844);
  const rn = await page.evaluate(() => ({ collapsed: [...document.querySelectorAll('.auto-card,.route-card')].every((x) => x.querySelector('.card-head-main')?.getAttribute('aria-expanded') === 'false'), docX: document.documentElement.scrollWidth - document.documentElement.clientWidth, visible: [...document.querySelectorAll('.route-card')].every((x) => { const b = x.getBoundingClientRect(); return b.width > 0 && b.right <= innerWidth + 1; }) }));
  await snap('routing-390');
  check('C9 390×844 窄屏：折叠卡完整可见、无横向溢出', rn.collapsed && rn.visible && rn.docX === 0, JSON.stringify(rn));

  /* ================= D. 模型选择器：默认路由 Auto ================= */
  const pickerState = () => page.evaluate(() => {
    const pop = document.querySelector('.chat-model-pop');
    const pr = pop ? pop.getBoundingClientRect() : null;
    const rows = [...document.querySelectorAll('.chat-model-row')].map((r) => ({ key: r.dataset.model, text: r.innerText.replace(/\n+/g, ' | '), disabled: r.getAttribute('aria-disabled') === 'true', on: r.classList.contains('on') }));
    return {
      theme: document.documentElement.dataset.theme,
      popW: pr ? Math.round(pr.width) : null,
      providers: [...document.querySelectorAll('.chat-provider-row')].map((p) => p.innerText.replace(/\n+/g, ' ')),
      activeProvider: document.querySelector('.chat-provider-row.on')?.innerText.replace(/\n+/g, ' ') || '',
      rows,
      auto: rows.find((r) => r.key === 'route:route-auto') || null,
      hint: document.querySelector('.picker-hint')?.textContent || '',
      header: document.querySelector('.chat-pop-head span')?.textContent || '',
      chip: document.getElementById('triggerChip')?.innerText.replace(/\n+/g, ' ') || '',
      levelHead: document.querySelector('.chat-level-head')?.innerText.replace(/\n+/g, ' | ') || '',
      feedback: document.querySelector('.chat-model-feedback')?.textContent || '',
      docX: document.documentElement.scrollWidth - document.documentElement.clientWidth,
    };
  });

  await entry('?design=model-picker-cr201');
  const k0 = await pickerState();
  await snap('picker-route-auto');
  check('D1 模型选择器 424px；左侧供应商列始终含「路由组 7」（含 Auto 与 6 自定义组）', k0.popW === 424 && k0.providers.includes('路由组 7') && k0.activeProvider === '路由组 7', JSON.stringify({ popW: k0.popW, providers: k0.providers }));
  check('D2 路由组第一项为 Auto，带「默认」标签、可选且当前选中（on）；触发条显示「路由组 · Auto」，头部显示 Auto', k0.rows[0].key === 'route:route-auto' && k0.rows[0].text.includes('Auto') && k0.rows[0].text.includes('默认') && !k0.rows[0].disabled && k0.rows[0].on && k0.chip.includes('路由组 ·') && k0.chip.includes('Auto') && k0.header === 'Auto', JSON.stringify({ first: k0.rows[0], chip: k0.chip, head: k0.header }));
  check('D3 Auto 选中：思考等级显示「跟随分发档位模型」禁用滑块与说明；反馈声明跟随档位模型', k0.levelHead.includes('跟随分发档位模型') && k0.feedback.includes('跟随实际分发到的档位模型') && (await page.locator('.chat-effort-range').isDisabled()) === true, JSON.stringify({ level: k0.levelHead, fb: k0.feedback }));

  // 交互：选自定义路由组再选回 Auto
  await page.locator('[data-model="route:route-1"]').click();
  await wait(150);
  const k1 = await pickerState();
  await page.locator('[data-model="route:route-auto"]').click();
  await wait(150);
  const k2 = await pickerState();
  check('D4 可选行点击可切换：选「主力编码顺序池」后触发条/头部同步并可再选回 Auto', k1.header === '主力编码顺序池' && k1.chip.includes('主力编码顺序池') && k1.rows.find((r) => r.key === 'route:route-1').on && k2.rows[0].on && k2.header === 'Auto', JSON.stringify({ k1: k1.header, k2: k2.header }));

  // 搜索
  await page.locator('.chat-model-search').fill('auto');
  await wait(150);
  const ks = await pickerState();
  await page.locator('.chat-model-search').fill('zzzz');
  await wait(150);
  const ks2 = await page.evaluate(() => ({ empty: document.querySelector('.picker-empty')?.textContent || '', rows: document.querySelectorAll('.chat-model-row').length }));
  await page.locator('.chat-model-search').fill('');
  await wait(150);
  check('D5 搜索：搜 auto 仅命中 Auto；无匹配显示「没有匹配模型」；清空恢复', ks.rows.length === 1 && ks.rows[0].key === 'route:route-auto' && ks2.rows === 0 && ks2.empty === '没有匹配模型' && (await page.locator('.chat-model-row').count()) === 7, JSON.stringify({ ks: ks.rows.map((r) => r.key), ks2 }));
  await page.locator('.chat-model-search').fill('');
  await wait(100);

  // 普通供应商场景：路由组仍在列，点击可进入并看到 Auto
  await entry('?design=model-picker-cr201&scene=openai');
  const o0 = await pickerState();
  await page.locator('[data-provider="route"]').click();
  await wait(150);
  const o1 = await pickerState();
  check('D6 普通供应商（OpenAI 官方）场景：左侧列仍显示「路由组 7」，点击后路由组列表第一项为可用 Auto', o0.providers.includes('路由组 7') && o0.activeProvider.startsWith('OpenAI 官方') && !o0.rows.some((r) => r.key === 'route:route-auto') && o1.activeProvider === '路由组 7' && o1.rows[0].key === 'route:route-auto' && !o1.rows[0].disabled, JSON.stringify({ p: o0.providers, a0: o0.activeProvider, a1: o1.activeProvider }));

  // 待配置模型
  await entry('?design=model-picker-cr201&scene=unconfigured');
  const u0 = await pickerState();
  await page.locator('[data-model="route:route-auto"]').click({ force: true }).catch(() => {});
  await wait(120);
  const u1 = await pickerState();
  await snap('picker-auto-unconfigured');
  check('D7 Auto 待配置：仍列第一行、标签「待配置模型」、aria-disabled、能力位「—」、底部说明且不可选（点击不改变选择）', u0.auto && u0.auto.text.includes('待配置模型') && u0.auto.disabled && u0.auto.text.includes('—') && !u0.auto.on && u0.hint.includes('尚未配置模型') && u0.hint.includes('设置 → 模型路由') && u1.header === u0.header && !u1.auto.on, JSON.stringify({ auto: u0.auto, hint: u0.hint, h: [u0.header, u1.header] }));

  // 已停用
  await entry('?design=model-picker-cr201&scene=disabled');
  const d0 = await pickerState();
  await snap('picker-auto-disabled');
  check('D8 Auto 已停用：标签「已停用」、禁用、底部提示可在设置→模型路由重新启用', d0.auto && d0.auto.text.includes('已停用') && d0.auto.disabled && d0.hint.includes('已停用') && d0.hint.includes('重新启用'), JSON.stringify({ auto: d0.auto, hint: d0.hint }));

  // CLI 协议不兼容
  await entry('?design=model-picker-cr201&scene=incompatible');
  const i0 = await pickerState();
  await snap('picker-auto-incompatible');
  check('D9 Auto 协议不兼容：标签「不适用当前 CLI」、禁用、提示说明 Claude CLI 协议不兼容并指向设置→模型路由', i0.auto && i0.auto.text.includes('不适用当前 CLI') && i0.auto.disabled && i0.hint.includes('Claude CLI') && i0.hint.includes('协议不兼容') && i0.hint.includes('设置 → 模型路由'), JSON.stringify({ auto: i0.auto, hint: i0.hint }));

  // 深色 + 390 + 入口透传
  await entry('?design=model-picker-cr201&scene=dark&theme=dark');
  const dk = await pickerState();
  await snap('picker-route-dark');
  check('D10 唯一入口透传 scene/theme：深色路由组场景 Auto 可选且无横向溢出', dk.theme === 'dark' && dk.auto && !dk.auto.disabled && dk.auto.on && dk.docX === 0, JSON.stringify({ theme: dk.theme, auto: dk.auto, docX: dk.docX }));
  await entry('?design=model-picker-cr201&scene=narrow', 390, 844);
  const nr = await pickerState();
  await snap('picker-route-390');
  check('D11 390×844 窄屏：浮层 ≤374px、路由组与 Auto 行完整可见、无横向溢出', nr.popW <= 374 && nr.providers.some((p) => p.includes('路由组')) && nr.auto && !nr.auto.disabled && nr.auto.on && nr.docX === 0, JSON.stringify({ popW: nr.popW, docX: nr.docX }));

  // UI-SCROLL-001 模型列表
  await entry('?design=model-picker-cr201');
  const mList = async () => page.evaluate(() => { const el = document.getElementById('modelList'); const el2 = document.getElementById('providerList'); return { over: el.scrollHeight - el.clientHeight, active: el.classList.contains('scrollbar-active'), providerActive: el2.classList.contains('scrollbar-active'), w: Math.round(el.getBoundingClientRect().width) }; });
  const m0 = await mList();
  await page.locator('#modelList').hover();
  await wait(100);
  const mHover = await mList();
  await page.mouse.wheel(0, 50);
  await wait(100);
  const m1 = await mList();
  await wait(840);
  const m2 = await mList();
  check('D12 UI-SCROLL-001：模型列表溢出（over>0）时静止隐藏、悬停不唤醒、实际滚动仅该列表显现、停止 700ms 后隐藏、宽度不变、父滚动不唤醒', m0.over > 0 && !m0.active && mHover.active === false && m1.active === true && m1.w === m0.w && m1.providerActive === false && m2.active === false && m2.w === m0.w, JSON.stringify({ m0, mHover, m1, m2 }));

  /* ================= 页面异常 ================= */
  check('E1 全流程 0 页面脚本异常 / 0 console error', errors.length === 0, errors.join(' ; '));

  const finishedAt = new Date().toISOString();
  const payload = { feature: 'CR-201 设计稿验证（仅设计原型，不代表正式软件实现）', startedAt, finishedAt, passed: checks.length, failed: 0, pageErrors: errors.length, screenshots: shots, hashes, checks, results };
  fs.writeFileSync(path.join(root, 'docs/Test/cr201-design-results.json'), JSON.stringify(payload, null, 2));
  console.log(`PASS ${checks.length}/${checks.length} checks, 0 page errors, ${shots} screenshots`);
} catch (e) {
  const finishedAt = new Date().toISOString();
  const payload = { feature: 'CR-201 设计稿验证（失败）', startedAt, finishedAt, passed: checks.length, failed: 1, error: String(e && e.message || e), pageErrors: errors, screenshots: shots, hashes, checks, results };
  fs.writeFileSync(path.join(root, 'docs/Test/cr201-design-results.json'), JSON.stringify(payload, null, 2));
  console.error(String(e && e.stack || e));
  if (errors.length) console.error('page errors:', errors);
  process.exitCode = 1;
} finally {
  await browser.close();
}
