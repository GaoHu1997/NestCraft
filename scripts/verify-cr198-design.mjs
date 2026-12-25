// CR-198 设计稿验证：默认首页为工作区（仅验证可操作设计稿，不代表正式软件已实现或用户已验收）。
// 复用既有 UI-CR196 可操作原型与唯一公开入口；本次仅新增默认入口场景断言与截图，不改动历史验证脚本与结果。
import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';
import { pathToFileURL } from 'node:url';
import { chromium } from 'file:///C:/Users/gaohu/AppData/Local/npm-cache/_npx/e41f203b7505f1fb/node_modules/playwright/index.mjs';

const root = process.cwd();
const dir = path.join(root, 'docs/UI/workspace-cr196');
const wrapper = path.join(root, 'docs/UI/仿真原型UI.html');
const shotDir = path.join(root, 'docs/Test/screenshots/cr198-design');
fs.mkdirSync(shotDir, { recursive: true });
for (const f of fs.readdirSync(shotDir)) if (f.endsWith('.png')) fs.unlinkSync(path.join(shotDir, f));

const hashes = {};
for (const [name, file] of [['index.html', path.join(dir, 'index.html')], ['cr196.css', path.join(dir, 'cr196.css')], ['cr196.js', path.join(dir, 'cr196.js')], ['仿真原型UI.html', wrapper]]) {
  hashes[name] = crypto.createHash('sha256').update(fs.readFileSync(file)).digest('hex').toUpperCase();
}
const wrapperUrl = pathToFileURL(wrapper).href;
const entryUrl = pathToFileURL(path.join(dir, 'index.html')).href;

const browser = await chromium.launch({ executablePath: 'C:/Program Files (x86)/Microsoft/Edge/Application/msedge.exe', headless: true });
const page = await browser.newPage({ viewport: { width: 1440, height: 900 }, deviceScaleFactor: 2 });
const errors = [];
page.on('pageerror', (e) => errors.push(String(e)));
page.on('console', (m) => { if (m.type() === 'error') errors.push('console: ' + m.text()); });

const checks = [];
const check = (name, ok, detail = '') => { if (!ok) throw new Error('FAIL: ' + name + (detail ? ' | ' + detail : '')); checks.push(name); };
const wait = (ms = 110) => page.waitForTimeout(ms);
const open = async (url, w = 1440, h = 900) => {
  await page.setViewportSize({ width: w, height: h });
  await page.goto(url, { waitUntil: 'load' });
  await page.waitForSelector('.mnav', { timeout: 8000 });
  await wait(200);
};
const wrapperOpen = (q, w = 1440, h = 900) => open(wrapperUrl + q, w, h);
const shot = async (name) => { await wait(180); await page.screenshot({ path: path.join(shotDir, name) }); };
const landing = () => page.evaluate(() => {
  const active = [...document.querySelectorAll('.mnav .nav-item.active')];
  const disp = (sel) => { const el = document.querySelector(sel); return el ? getComputedStyle(el).display : null; };
  return {
    page: document.body.dataset.page,
    navMode: document.body.dataset.nav,
    view: document.body.dataset.view,
    theme: document.documentElement.dataset.theme,
    activePages: active.map((b) => b.dataset.page),
    activeLabels: active.map((b) => b.querySelector('.nav-txt')?.textContent || ''),
    activeCurrent: active.map((b) => b.getAttribute('aria-current')),
    currentCount: document.querySelectorAll('.mnav .nav-item[aria-current="page"]').length,
    hasTree: !!document.querySelector('.ws-tree'),
    hasConv: !!document.querySelector('.ws-conv'),
    treeDisplay: disp('.ws-tree'),
    convDisplay: disp('.ws-conv'),
    toggleDisplay: disp('#navToggle'),
    treeScroll: !!document.getElementById('wsTreeScroll'),
    convScroll: !!document.getElementById('wsConvScroll'),
    navW: document.querySelector('.mnav') ? Math.round(document.querySelector('.mnav').getBoundingClientRect().width) : null,
    treeW: document.querySelector('.ws-tree') ? Math.round(document.querySelector('.ws-tree').getBoundingClientRect().width) : null,
    convW: document.querySelector('.ws-conv') ? Math.round(document.querySelector('.ws-conv').getBoundingClientRect().width) : null,
    auxExists: !!document.querySelector('.ws-aux'),
    navLabels: [...document.querySelectorAll('.mnav .nav-item .nav-txt')].map((el) => el.textContent),
    docX: document.documentElement.scrollWidth - document.documentElement.clientWidth,
  };
});
const navGroups = () => page.evaluate(() => {
  const groups = [...document.querySelectorAll('.mnav-group')];
  const buttons = groups.map((g) => [...g.querySelectorAll('.nav-item')]);
  return {
    groups: buttons.map((bs) => bs.map((b) => b.dataset.page)),
    gap: buttons[1] ? buttons[1][0].getBoundingClientRect().top - buttons[0][buttons[0].length - 1].getBoundingClientRect().bottom : null,
    innerGap: buttons[0] ? buttons[0][1].getBoundingClientRect().top - buttons[0][0].getBoundingClientRect().bottom : null,
  };
});

try {
  /* ========== 一、默认入口（不带 scene 参数）：首次进入即工作区 ========== */
  await wrapperOpen('?design=workspace-cr196');
  const l0 = await landing();
  check('SC-198-01 唯一公开入口默认（不带 scene）进入首页当前页为工作区', l0.page === 'workspace', JSON.stringify(l0));
  check('SC-198-01 主菜单唯一活动项为工作区（active + aria-current=page）', l0.activePages.length === 1 && l0.activePages[0] === 'workspace' && l0.activeLabels[0] === '工作区' && l0.activeCurrent[0] === 'page' && l0.currentCount === 1, JSON.stringify(l0));
  check('SC-198-01 默认正文为工作区（项目→会话树 + 当前会话区，辅助栏默认关闭）', l0.hasTree && l0.hasConv && !l0.auxExists, JSON.stringify(l0));
  check('SC-198-01 默认工作区 1440×900 几何：主菜单 224 + 左树 288 + 会话区 928，无横向溢出', l0.navW === 224 && l0.treeW === 288 && l0.convW === 928 && l0.docX === 0, JSON.stringify(l0));
  check('CR-197 回归：主菜单顺序与分组保持 2/5 两组、组内 2px、组间 16px', l0.navLabels.join('|') === '用量统计|日程|工作区|项目管理|知识库|服务器管理|数据库管理' && JSON.stringify((await navGroups()).groups) === JSON.stringify([['usage', 'schedule'], ['workspace', 'projects', 'knowledge', 'servers', 'database']]) && (await navGroups()).gap === 16 && (await navGroups()).innerGap === 2, JSON.stringify(await navGroups()));
  await shot('01-default-workspace-light.png');

  /* ========== 二、直接打开原型资源（不经公开入口）默认同样是工作区 ========== */
  await open(entryUrl);
  const lDirect = await landing();
  check('直接资源 index.html 默认进入 page=workspace、活动项工作区', lDirect.page === 'workspace' && lDirect.activePages.join(',') === 'workspace', JSON.stringify(lDirect));

  /* ========== 三、默认入口深色主题 ========== */
  await wrapperOpen('?design=workspace-cr196&theme=dark');
  const lDark = await landing();
  check('SC-198-02 默认入口+深色：仍为工作区活动项且 token 切为 dark', lDark.page === 'workspace' && lDark.activePages.join(',') === 'workspace' && lDark.theme === 'dark' && lDark.hasTree && lDark.hasConv, JSON.stringify(lDark));
  await shot('02-default-workspace-dark.png');

  /* ========== 四、默认入口下折叠极窄 64px：活动项与内容保持工作区 ========== */
  await wrapperOpen('?design=workspace-cr196');
  const beforeFold = await landing();
  await page.locator('#navToggle').click();
  await wait(260);
  const lNarrow = await landing();
  check('SC-198-03 默认入口点击折叠：极窄 64px，活动项仍为工作区，内容区同步增宽至 1088', beforeFold.page === 'workspace' && lNarrow.navMode === 'narrow' && lNarrow.navW === 64 && lNarrow.activePages.join(',') === 'workspace' && lNarrow.page === 'workspace' && lNarrow.convW === 1088 && lNarrow.treeW === 288 && lNarrow.docX === 0, JSON.stringify(lNarrow));
  await shot('03-default-workspace-narrow.png');

  /* ========== 五、默认入口 390×844 窄屏 ========== */
  await wrapperOpen('?design=workspace-cr196', 390, 844);
  const l390 = await landing();
  check('SC-198-04 默认入口 390×844：主菜单固定极窄 64px（折叠按钮隐藏），活动项工作区，左树单栏 326px 占满、会话区隐藏、无横向溢出', l390.page === 'workspace' && l390.activePages.join(',') === 'workspace' && l390.navW === 64 && l390.toggleDisplay === 'none' && l390.treeDisplay !== 'none' && l390.treeW === 326 && l390.convDisplay === 'none' && l390.docX === 0, JSON.stringify(l390));
  await shot('04-default-workspace-390-tree.png');

  /* ========== 六、默认入口可点击其它主菜单入口并返回工作区 ========== */
  await wrapperOpen('?design=workspace-cr196');
  const visited = [];
  for (const p of ['schedule', 'usage', 'projects', 'knowledge', 'servers', 'database']) {
    await page.locator(`.mnav .nav-item[data-page="${p}"]`).click();
    await wait(140);
    const cur = await landing();
    visited.push({ p, page: cur.page, active: cur.activePages.join(',') });
    if (cur.page !== p || cur.activePages.join(',') !== p || cur.currentCount !== 1) throw new Error(`FAIL: 点击主菜单 ${p} 后页面/活动项不一致 | ${JSON.stringify(cur)}`);
  }
  checks.push('SC-198-06 从默认工作区点击 日程/用量统计/项目管理/知识库/服务器管理/数据库管理 均可进入，活动项唯一且同步');
  await page.locator('.mnav .nav-item[data-page="workspace"]').click();
  await wait(140);
  const back = await landing();
  check('SC-198-06 点击工作区返回：当前页与唯一活动项回到工作区', back.page === 'workspace' && back.activePages.join(',') === 'workspace' && back.currentCount === 1 && back.hasTree && back.hasConv, JSON.stringify(back));

  /* ========== 七、显式 scene=schedule / usage 仍为独立入口（回归对照） ========== */
  await wrapperOpen('?design=workspace-cr196&scene=schedule');
  const lSched = await landing();
  check('SC-198-05 显式 scene=schedule：页面为日程、唯一活动项为日程（不再是默认但可进入）', lSched.page === 'schedule' && lSched.activePages.join(',') === 'schedule' && lSched.activeLabels.join(',') === '日程' && lSched.currentCount === 1 && lSched.hasTree === false, JSON.stringify(lSched));
  await shot('05-explicit-schedule-light.png');
  await wrapperOpen('?design=workspace-cr196&scene=usage');
  const lUsage = await landing();
  check('SC-198-05 显式 scene=usage：页面为用量统计、唯一活动项为用量统计', lUsage.page === 'usage' && lUsage.activePages.join(',') === 'usage' && lUsage.activeLabels.join(',') === '用量统计' && lUsage.currentCount === 1 && lUsage.hasTree === false, JSON.stringify(lUsage));
  await shot('06-explicit-usage-light.png');

  /* ========== 八、无页面记忆：显式 schedule 后重新打开默认入口仍回工作区 ========== */
  await wrapperOpen('?design=workspace-cr196&scene=schedule');
  await wrapperOpen('?design=workspace-cr196');
  const lAgain = await landing();
  check('SC-198-07 默认入口不记忆上次页面：先显式进入日程后再从默认入口打开仍为工作区', lAgain.page === 'workspace' && lAgain.activePages.join(',') === 'workspace', JSON.stringify(lAgain));

  /* ========== 九、UI-SCROLL-001 沿用：默认工作区滚动容器静止隐藏，实际滚动仅目标显现并停止隐藏 ========== */
  const scrollState = (id) => page.evaluate((i) => { const el = document.getElementById(i); if (!el) return null; return { over: el.scrollHeight - el.clientHeight, active: el.classList.contains('scrollbar-active'), w: Math.round(el.getBoundingClientRect().width) }; }, id);
  const s0 = await scrollState('wsTreeScroll');
  const c0 = await scrollState('wsConvScroll');
  check('UI-SCROLL-001 默认工作区滚动容器存在、左树可滚动且初始无 scrollbar-active（容器宽保持，外宽 288）', !!s0 && !!c0 && !s0.active && !c0.active && s0.over > 0 && s0.w >= 280 && s0.w <= 288, JSON.stringify({ s0, c0 }));
  await page.locator('#wsTreeScroll').hover();
  await wait(100);
  check('UI-SCROLL-001 悬停不唤醒滚动条', !(await scrollState('wsTreeScroll')).active);
  if (s0.over > 0) {
    await page.mouse.wheel(0, 60);
    await wait(80);
    const sActive = await scrollState('wsTreeScroll');
    check('UI-SCROLL-001 实际滚动仅左树显示、宽度不变、不唤醒会话区', sActive.active && sActive.w === s0.w && !(await scrollState('wsConvScroll')).active, JSON.stringify(sActive));
    await wait(820);
    const sStopped = await scrollState('wsTreeScroll');
    check('UI-SCROLL-001 停止 700ms 后隐藏且宽度保持', !sStopped.active && sStopped.w === s0.w, JSON.stringify(sStopped));
  } else {
    checks.push('UI-SCROLL-001 默认夹具左树未溢出：仅确认容器存在、静止隐藏与悬停不唤醒（沿用 CR-196 动态三帧）');
  }

  check('全部场景 0 页面脚本异常', errors.length === 0, errors.join(' | '));

  const pngs = fs.readdirSync(shotDir).filter((f) => f.endsWith('.png')).sort();
  fs.writeFileSync(path.join(root, 'docs/Test/cr198-design-results.json'), JSON.stringify({
    task: 'CR-198 首页默认为工作区 可操作设计稿验证',
    time: new Date().toISOString(),
    designVersion: 'UI-CR196-v1.4（CR-198 默认首页：工作区）',
    designFiles: {
      'docs/UI/workspace-cr196/index.html': hashes['index.html'],
      'docs/UI/workspace-cr196/cr196.css': hashes['cr196.css'],
      'docs/UI/workspace-cr196/cr196.js': hashes['cr196.js'],
      'docs/UI/仿真原型UI.html': hashes['仿真原型UI.html']
    },
    browser: 'Microsoft Edge headless（Playwright）',
    viewports: ['1440×900', '390×844'],
    themes: ['light', 'dark'],
    checksPassed: checks.length,
    checks,
    pageErrors: errors,
    screenshots: pngs,
    scope: '仅验证 docs/UI/workspace-cr196 可操作设计稿在默认入口（不带 scene）首次进入为工作区、主菜单唯一活动项、深色/极窄/390 形态与显式 scene=schedule|usage 对照及默认工作区 UI-SCROLL-001 沿用；数据均为合成业务情景夹具，不代表正式软件、真实项目/会话数据或用户验收。'
  }, null, 2) + '\n', 'utf8');
  console.log('CR-198 设计验证 ' + checks.length + '/' + checks.length + ' 通过；截图 ' + pngs.length + ' 张');
  console.log('SHA-256:', JSON.stringify(hashes));
} finally {
  await browser.close();
}
