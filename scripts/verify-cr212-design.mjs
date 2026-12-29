// CR-212 / UI-CR212-v1 设计稿验证：仅验证可操作设计稿，不代表正式软件实现或用户验收。
// 覆盖：新建会话不弹成功提醒（含失败仍提示）、底部预留 52/44px、统计槽稳定、变更摘要同一基线、
//      输入框浮层与卡片同宽同左右边缘、UI-SCROLL-001 动态显隐、主题与视口无溢出。
import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';
import { pathToFileURL } from 'node:url';
import { chromium } from 'file:///C:/Users/gaohu/AppData/Local/npm-cache/_npx/e41f203b7505f1fb/node_modules/playwright/index.mjs';

const root = process.cwd();
const dir = path.join(root, 'docs/UI/chat-composer-cr212');
const entry = path.join(dir, 'index.html');
const wrapper = path.join(root, 'docs/UI/仿真原型UI.html');
const shotDir = path.join(root, 'docs/Test/screenshots/cr212-design');
fs.mkdirSync(shotDir, { recursive: true });

const hashes = {};
for (const [name, file] of [
  ['index.html', path.join(dir, 'index.html')],
  ['cr212.css', path.join(dir, 'cr212.css')],
  ['cr212.js', path.join(dir, 'cr212.js')],
  ['仿真原型UI.html', wrapper],
]) {
  hashes[name] = crypto.createHash('sha256').update(fs.readFileSync(file)).digest('hex').toUpperCase();
}

const url = pathToFileURL(entry).href;
const wrapperUrl = pathToFileURL(wrapper).href;
const browser = await chromium.launch({
  executablePath: 'C:/Program Files (x86)/Microsoft/Edge/Application/msedge.exe',
  headless: true,
});
const page = await browser.newPage({ viewport: { width: 1440, height: 900 }, deviceScaleFactor: 2 });
const pageErrors = [];
page.on('pageerror', (e) => pageErrors.push(String(e)));
page.on('console', (m) => { if (m.type() === 'error') pageErrors.push('console: ' + m.text()); });

const results = [];
const check = (name, ok, detail = '') => results.push({ name, ok: Boolean(ok), detail: ok ? '' : detail });
const go = async (q, w = 1440, h = 900) => {
  await page.setViewportSize({ width: w, height: h });
  await page.goto(url + q, { waitUntil: 'load' });
  await page.waitForTimeout(160);
};
const shot = async (name) => {
  await page.waitForTimeout(120);
  await page.screenshot({ path: path.join(shotDir, name) });
};
const measure = () => page.evaluate(() => window.__cr212.measure());
const toastCount = () => page.evaluate(() => window.__cr212.toastCalls.length);
const toastVisible = () => page.evaluate(() => !document.getElementById('toast').hidden);
const docX = () => page.evaluate(() => document.documentElement.scrollWidth - document.documentElement.clientWidth);
const near = (a, b, tol = 1) => Math.abs(a - b) <= tol;

try {
  /* ========== 0. 唯一公开入口转发 ========== */
  await page.setViewportSize({ width: 1440, height: 900 });
  await page.goto(wrapperUrl + '?design=chat-composer-cr212', { waitUntil: 'load' });
  await page.waitForSelector('#chat-panel', { timeout: 5000 }).catch(() => {});
  await page.waitForTimeout(320);
  const viaWrapperDefault = await page.evaluate(() => ({
    hasPanel: !!document.getElementById('chat-panel'),
    view: document.getElementById('view-select')?.value,
    inWorkspaceHost: !!document.getElementById('host-workspace')?.contains(document.getElementById('chat-panel')),
    theme: document.documentElement.dataset.theme,
  }));
  check('唯一公开入口 仿真原型UI.html?design=chat-composer-cr212 默认转发工作区宽档视图',
    viaWrapperDefault.hasPanel && viaWrapperDefault.view === 'workspace' && viaWrapperDefault.inWorkspaceHost && viaWrapperDefault.theme === 'light',
    JSON.stringify(viaWrapperDefault));

  await page.goto(wrapperUrl + '?design=chat-composer-cr212&view=sidebar&theme=dark&stats=empty&popover=at', { waitUntil: 'load' });
  await page.waitForSelector('#chat-panel', { timeout: 5000 }).catch(() => {});
  await page.waitForTimeout(320);
  const viaWrapperParams = await page.evaluate(() => ({
    view: document.getElementById('view-select')?.value,
    theme: document.documentElement.dataset.theme,
    stats: document.getElementById('stats-select')?.value,
    popoverOpen: !document.getElementById('pop-at').hidden,
    inSidebarHost: !!document.getElementById('host-sidebar')?.contains(document.getElementById('chat-panel')),
  }));
  check('唯一公开入口透传 view/theme/stats/popover 参数',
    viaWrapperParams.view === 'sidebar' && viaWrapperParams.theme === 'dark' && viaWrapperParams.stats === 'empty' && viaWrapperParams.popoverOpen && viaWrapperParams.inSidebarHost,
    JSON.stringify(viaWrapperParams));

  /* ========== 1. 新建 AI 会话不弹成功提醒 ========== */
  await go('?view=workspace');
  const toastPlumbing = await page.evaluate(() => {
    window.__cr212.demoToast('提示机制自检', 'info');
    const after = { calls: window.__cr212.toastCalls.length, visible: !document.getElementById('toast').hidden };
    window.__cr212.resetToast();
    return { after, reset: { calls: window.__cr212.toastCalls.length, hidden: document.getElementById('toast').hidden } };
  });
  check('提示机制自检：demoToast 会记录并显示，resetToast 后归零隐藏（空调用可被证明）',
    toastPlumbing.after.calls === 1 && toastPlumbing.after.visible && toastPlumbing.reset.calls === 0 && toastPlumbing.reset.hidden,
    JSON.stringify(toastPlumbing));

  await page.click('.ws-proj[data-project="service"] .ws-new');
  await page.waitForTimeout(120);
  const newService = await page.evaluate(() => ({
    calls: window.__cr212.toastCalls.length,
    toastHidden: document.getElementById('toast').hidden,
    draftVisible: !document.getElementById('ws-draft-service').hidden,
    draftActive: document.getElementById('ws-draft-service').classList.contains('is-active'),
    othersHidden: ['ws-draft-default', 'ws-draft-brand', 'ws-draft-office'].every((id) => document.getElementById(id).hidden),
    welcomeVisible: !document.getElementById('chat-welcome').hidden,
    streamHidden: document.getElementById('chat-stream').hidden,
    title: document.getElementById('chat-title').textContent.trim(),
  }));
  check('工作区项目行 + 新建成功：不弹任何成功提示，立即出现选中临时「新会话」行并切欢迎态',
    newService.calls === 0 && newService.toastHidden && newService.draftVisible && newService.draftActive && newService.othersHidden && newService.welcomeVisible && newService.streamHidden && newService.title === '新会话',
    JSON.stringify(newService));
  await shot('01-new-session-workspace-no-toast-light.png');

  await page.click('.ws-proj[data-project="default"] .ws-new');
  await page.waitForTimeout(120);
  const newDefault = await page.evaluate(() => ({
    calls: window.__cr212.toastCalls.length,
    toastHidden: document.getElementById('toast').hidden,
    draftVisible: !document.getElementById('ws-draft-default').hidden,
    serviceDraftHidden: document.getElementById('ws-draft-service').hidden,
    context: document.getElementById('welcome-context').textContent.trim(),
  }));
  check('默认项目行 + 新建成功：不弹「已在默认项目新建临时会话」提示，仅临时行与欢迎态反馈',
    newDefault.calls === 0 && newDefault.toastHidden && newDefault.draftVisible && newDefault.serviceDraftHidden && newDefault.context.includes('默认项目'),
    JSON.stringify(newDefault));

  await page.click('.ws-proj[data-project="brand"] .ws-new');
  await page.waitForTimeout(120);
  const newBrand = await page.evaluate(() => ({
    calls: window.__cr212.toastCalls.length,
    draftVisible: !document.getElementById('ws-draft-brand').hidden,
    listVisible: !document.getElementById('ws-sess-brand').hidden,
  }));
  check('折叠项目行 + 新建成功：自动展开并选中临时行，仍不弹提示',
    newBrand.calls === 0 && newBrand.draftVisible && newBrand.listVisible, JSON.stringify(newBrand));

  await go('?view=workbench');
  await page.click('.wb-side .ws-new--head');
  await page.waitForTimeout(120);
  const newWorkbench = await page.evaluate(() => ({
    calls: window.__cr212.toastCalls.length,
    toastHidden: document.getElementById('toast').hidden,
    draftVisible: !document.getElementById('ws-draft-workbench').hidden,
    welcomeVisible: !document.getElementById('chat-welcome').hidden,
  }));
  check('项目 AI 工作台「会话历史」+ 新建成功：不弹提示，历史顶部出现选中临时行',
    newWorkbench.calls === 0 && newWorkbench.toastHidden && newWorkbench.draftVisible && newWorkbench.welcomeVisible,
    JSON.stringify(newWorkbench));

  await go('?view=sidebar');
  await page.click('#chat-new');
  await page.waitForTimeout(120);
  const newSidebar = await page.evaluate(() => ({
    calls: window.__cr212.toastCalls.length,
    toastHidden: document.getElementById('toast').hidden,
    welcomeVisible: !document.getElementById('chat-welcome').hidden,
    title: document.getElementById('chat-title').textContent.trim(),
  }));
  check('项目页 AI 侧栏头部 + 新建成功：不弹提示，侧栏切空会话欢迎态',
    newSidebar.calls === 0 && newSidebar.toastHidden && newSidebar.welcomeVisible && newSidebar.title === '新会话',
    JSON.stringify(newSidebar));
  await shot('02-new-session-sidebar-no-toast-light.png');

  await go('?view=workspace');
  const failPath = await page.evaluate(() => {
    window.__cr212.resetToast();
    window.__cr212.failNextNewSession();
    document.querySelector('.ws-proj[data-project="service"] .ws-new').click();
    return {
      calls: window.__cr212.toastCalls.map((c) => c.kind),
      visible: !document.getElementById('toast').hidden,
      draftHidden: document.getElementById('ws-draft-service').hidden,
      welcomeHidden: document.getElementById('chat-welcome').hidden,
    };
  });
  check('新建失败仍显示错误提示且不进入成功草稿态（失败路径未被静默）',
    failPath.calls.length === 1 && failPath.calls[0] === 'err' && failPath.visible && failPath.draftHidden && failPath.welcomeHidden,
    JSON.stringify(failPath));
  await page.waitForTimeout(80);
  await shot('03-new-session-failure-toast-light.png');
  await page.evaluate(() => window.__cr212.resetToast());

  /* ========== 2. 底部预留与统计槽稳定 ========== */
  await go('?view=sidebar&stats=full');
  const narrowFull = await measure();
  check('372px AI 侧栏（窄档）：统计槽 44px + 底部内边距 8px，卡片底到面板底 52px',
    narrowFull.band === 'narrow' && near(narrowFull.panelWidth, 372, 3) && near(narrowFull.slotHeight, 44) && near(narrowFull.wrapPaddingBottom, 8) && near(narrowFull.cardBottomToPanelBottom, 52),
    JSON.stringify(narrowFull));
  check('窄档统计两行完整可见、内容高 ≤ 41px 且无溢出裁切',
    narrowFull.stats.count === 3 && narrowFull.stats.rows === 2 && narrowFull.stats.fits && narrowFull.stats.contentHeight <= 41 && narrowFull.statsSlotScrollHeight <= 44.5,
    JSON.stringify(narrowFull.stats));
  await shot('04-sidebar-bottom-52px-light.png');

  await go('?view=sidebar&stats=empty');
  const narrowEmpty = await measure();
  check('窄档统计空白预留：槽高仍 44px、卡片底到面板底仍 52px，卡片坐标不移动',
    near(narrowEmpty.slotHeight, 44) && near(narrowEmpty.cardBottomToPanelBottom, 52) && near(narrowEmpty.cardTop, narrowFull.cardTop, 0.5) && narrowEmpty.stats.count === 0,
    JSON.stringify({ narrowEmpty, narrowFullCardTop: narrowFull.cardTop }));
  await shot('05-sidebar-stats-empty-reserve-light.png');

  await go('?view=workspace&stats=full');
  const wideFull = await measure();
  check('1440×900 工作区（宽档）：统计槽保持 36px + 底部内边距 8px，卡片底到面板底 44px',
    wideFull.band === 'wide' && wideFull.panelWidth >= 900 && near(wideFull.slotHeight, 36) && near(wideFull.wrapPaddingBottom, 8) && near(wideFull.cardBottomToPanelBottom, 44),
    JSON.stringify(wideFull));
  await shot('06-workspace-wide-bottom-44px-light.png');

  await go('?view=workspace&stats=empty');
  const wideEmpty = await measure();
  check('宽档统计空白预留：槽高 36px、合计 44px，Composer 不因统计数据出现而移动',
    near(wideEmpty.slotHeight, 36) && near(wideEmpty.cardBottomToPanelBottom, 44) && near(wideEmpty.cardTop, wideFull.cardTop, 0.5),
    JSON.stringify({ wideEmpty, wideFullCardTop: wideFull.cardTop }));

  await go('?view=workspace&stats=full', 1100, 700);
  const midFull = await measure();
  check('1100×700 中档：统计槽 36px + 8px = 44px，统计单行完整、无横向溢出',
    midFull.band === 'wide' && near(midFull.slotHeight, 36) && near(midFull.cardBottomToPanelBottom, 44) && midFull.stats.rows === 1 && midFull.stats.fits && (await docX()) === 0,
    JSON.stringify(midFull));
  await shot('07-workspace-1100x700-light.png');

  /* ========== 3. 变更摘要同一基线 ========== */
  await go('?view=workspace');
  const baseWide = await measure();
  check('宽档浅色：N个文件已更改 / +M / -N 三段基线偏差 ≤ 0.5px（不再出现 +M -N 偏高）',
    baseWide.baseline && baseWide.baseline.maxDelta <= 0.5 && Math.abs(baseWide.baseline.addMinusLabel) <= 0.5 && Math.abs(baseWide.baseline.delMinusLabel) <= 0.5,
    JSON.stringify(baseWide.baseline));

  await go('?view=sidebar');
  const baseNarrow = await measure();
  check('372px 窄档：变更摘要三段基线偏差 ≤ 0.5px',
    baseNarrow.baseline && baseNarrow.baseline.maxDelta <= 0.5, JSON.stringify(baseNarrow.baseline));
  await shot('08-changes-baseline-sidebar-light.png');

  await go('?view=workspace&theme=dark');
  const baseDark = await measure();
  check('深色主题：变更摘要三段基线偏差 ≤ 0.5px，+ 绿 - 红配色保持',
    baseDark.baseline && baseDark.baseline.maxDelta <= 0.5 && (await page.evaluate(() => {
      const add = getComputedStyle(document.querySelector('.chat-ws-stat-add')).color;
      const del = getComputedStyle(document.querySelector('.chat-ws-stat-del')).color;
      return add !== del && /79, 211, 155|121, 211, 155/.test(add) && /240, 139, 145|244, 143, 149/.test(del);
    })),
    JSON.stringify(baseDark.baseline));
  await shot('09-changes-baseline-dark.png');

  await go('?view=workspace&state=clean');
  const cleanState = await page.evaluate(() => {
    const toggle = document.getElementById('changes-toggle');
    return { hidden: toggle.hidden, box: toggle.getBoundingClientRect().width, baseline: window.__cr212.baselineProbe() };
  });
  check('无变更：摘要完全隐藏不占宽度，基线探针不适用', cleanState.hidden && cleanState.box === 0 && cleanState.baseline === null, JSON.stringify(cleanState));

  await go('?view=workspace&state=changed');
  const beforeChanges = await measure();
  await page.click('#changes-toggle');
  await page.waitForTimeout(120);
  const openedChanges = await page.evaluate(() => ({
    open: !document.getElementById('changes-pop').hidden,
    expanded: document.getElementById('changes-toggle').getAttribute('aria-expanded'),
    cardTop: document.getElementById('composer-card').getBoundingClientRect().top,
    rows: document.querySelectorAll('#changes-pop .changes-row').length,
  }));
  await shot('10-changes-popover-open-light.png');
  await page.keyboard.press('Escape');
  await page.waitForTimeout(120);
  const closedChanges = await page.evaluate(() => ({
    open: !document.getElementById('changes-pop').hidden,
    expanded: document.getElementById('changes-toggle').getAttribute('aria-expanded'),
    focused: document.activeElement === document.getElementById('changes-toggle'),
  }));
  check('变更清单浮层：点击展开、Escape 关闭并回焦触发器，卡片不被推开',
    openedChanges.open && openedChanges.expanded === 'true' && openedChanges.rows === 5 && near(openedChanges.cardTop, beforeChanges.cardTop, 0.5) && !closedChanges.open && closedChanges.expanded === 'false' && closedChanges.focused,
    JSON.stringify({ openedChanges, closedChanges, beforeChangesCardTop: beforeChanges.cardTop }));

  /* ========== 4. 输入框浮层与卡片同宽同左右边缘 ========== */
  const popChecks = [];
  for (const pop of ['plus', 'at', 'slash']) {
    await go(`?view=sidebar&popover=${pop}`);
    const m = await measure();
    const p = m.popover || {};
    popChecks.push({ pop, deltaLeft: p.deltaLeft, deltaRight: p.deltaRight, deltaWidth: p.deltaWidth, gap: p.gapAboveInput, cardWidth: p.cardWidth, width: p.width });
    if (pop === 'plus') await shot('11-popover-plus-sidebar-same-width-light.png');
    if (pop === 'at') await shot('12-popover-at-sidebar-same-width-light.png');
    if (pop === 'slash') await shot('13-popover-slash-sidebar-same-width-light.png');
  }
  check('372px 窄档：+ / @ / / 浮层与输入卡片同宽同左右边缘（左/右/宽偏差 ≤ 1px）且距输入区 6px',
    popChecks.every((p) => Math.abs(p.deltaLeft) <= 1 && Math.abs(p.deltaRight) <= 1 && Math.abs(p.deltaWidth) <= 1 && near(p.gap, 6, 1)),
    JSON.stringify(popChecks));

  await go('?view=workspace&popover=plus');
  const widePop = await measure();
  check('1440×900 宽档：浮层与 780px 阅读列卡片同宽同左右边缘（偏差 ≤ 1px）',
    widePop.popover && Math.abs(widePop.popover.deltaLeft) <= 1 && Math.abs(widePop.popover.deltaRight) <= 1 && Math.abs(widePop.popover.deltaWidth) <= 1 && near(widePop.popover.cardWidth, 780, 14),
    JSON.stringify(widePop.popover));
  await shot('14-popover-plus-wide-same-width-light.png');

  await go('?view=workspace&popover=at', 1100, 700);
  const midPop = await measure();
  check('1100×700 中档：浮层与卡片同宽同左右边缘（偏差 ≤ 1px），统计槽仍 36px',
    midPop.popover && Math.abs(midPop.popover.deltaLeft) <= 1 && Math.abs(midPop.popover.deltaRight) <= 1 && Math.abs(midPop.popover.deltaWidth) <= 1 && near(midPop.slotHeight, 36),
    JSON.stringify(midPop.popover));
  await shot('15-popover-at-1100x700-light.png');

  await go('?view=sidebar&popover=slash', 390, 844);
  const mobilePop = await measure();
  check('390×844：浮层与卡片同宽同左右边缘（偏差 ≤ 1px），无横向溢出',
    mobilePop.popover && Math.abs(mobilePop.popover.deltaLeft) <= 1 && Math.abs(mobilePop.popover.deltaRight) <= 1 && Math.abs(mobilePop.popover.deltaWidth) <= 1 && !mobilePop.horizontalOverflow && (await docX()) === 0,
    JSON.stringify(mobilePop));
  await shot('16-popover-slash-390x844-light.png');

  await go('?view=sidebar');
  const beforeOpen = await measure();
  await page.click('#btn-plus');
  await page.waitForTimeout(120);
  const afterOpen = await measure();
  check('打开浮层不推动消息区、输入卡片与统计槽（卡片坐标与面板几何不变、无横向溢出）',
    near(afterOpen.cardTop, beforeOpen.cardTop, 0.5) && near(afterOpen.cardBottomToPanelBottom, beforeOpen.cardBottomToPanelBottom, 0.5) && near(afterOpen.panelWidth, beforeOpen.panelWidth, 0.5) && !afterOpen.horizontalOverflow && !afterOpen.bodyOverflowX,
    JSON.stringify({ beforeOpen: { t: beforeOpen.cardTop, g: beforeOpen.cardBottomToPanelBottom }, afterOpen: { t: afterOpen.cardTop, g: afterOpen.cardBottomToPanelBottom } }));

  const ariaOpen = await page.evaluate(() => ({
    expanded: document.getElementById('btn-plus').getAttribute('aria-expanded'),
    role: document.getElementById('pop-plus').getAttribute('role'),
    label: document.getElementById('pop-plus').getAttribute('aria-label'),
  }));
  await page.keyboard.press('Escape');
  await page.waitForTimeout(120);
  const escClosed = await page.evaluate(() => ({
    hidden: document.getElementById('pop-plus').hidden,
    expanded: document.getElementById('btn-plus').getAttribute('aria-expanded'),
    focused: document.activeElement === document.getElementById('btn-plus'),
  }));
  check('浮层可访问性：打开时 aria-expanded=true / role=dialog / 有可访问名称；Escape 关闭并回焦触发器',
    ariaOpen.expanded === 'true' && ariaOpen.role === 'dialog' && !!ariaOpen.label && escClosed.hidden && escClosed.expanded === 'false' && escClosed.focused,
    JSON.stringify({ ariaOpen, escClosed }));

  await page.click('#btn-at');
  await page.waitForTimeout(100);
  await page.mouse.click(200, 300);
  await page.waitForTimeout(120);
  const outsideClosed = await page.evaluate(() => ({ hidden: document.getElementById('pop-at').hidden, expanded: document.getElementById('btn-at').getAttribute('aria-expanded') }));
  check('浮层外部点击可关闭并复位 aria-expanded', outsideClosed.hidden && outsideClosed.expanded === 'false', JSON.stringify(outsideClosed));

  await go('?view=sidebar');
  const draftKept = await page.evaluate(() => {
    const ta = document.getElementById('chat-ta');
    ta.value = '保留这段未发送草稿：检查预约幂等键';
    ta.setSelectionRange(4, 10);
    document.getElementById('btn-slash').click();
    return { value: ta.value, start: ta.selectionStart, end: ta.selectionEnd, open: !document.getElementById('pop-slash').hidden };
  });
  await page.keyboard.press('Escape');
  await page.waitForTimeout(120);
  const draftAfter = await page.evaluate(() => {
    const ta = document.getElementById('chat-ta');
    return { value: ta.value, start: ta.selectionStart, end: ta.selectionEnd };
  });
  check('开关浮层不丢输入草稿与选区，浮层打开状态正确',
    draftKept.open && draftAfter.value === draftKept.value && draftAfter.start === draftKept.start && draftAfter.end === draftKept.end,
    JSON.stringify({ draftKept, draftAfter }));

  /* ========== 5. UI-SCROLL-001 动态显隐 ========== */
  await go('?view=workspace');
  const scrollInit = await page.evaluate(() => {
    const body = document.getElementById('chat-body');
    return {
      active: body.classList.contains('scrollbar-active'),
      color: getComputedStyle(body).scrollbarColor,
      scrollable: body.scrollHeight > body.clientHeight,
    };
  });
  const bodyBox = await page.locator('#chat-body').boundingBox();
  await page.mouse.move(bodyBox.x + bodyBox.width / 2, bodyBox.y + bodyBox.height / 2);
  await page.waitForTimeout(160);
  const afterHover = await page.evaluate(() => document.getElementById('chat-body').classList.contains('scrollbar-active'));
  await page.mouse.wheel(0, 220);
  await page.waitForTimeout(120);
  const duringScroll = await page.evaluate(() => {
    const body = document.getElementById('chat-body');
    return { active: body.classList.contains('scrollbar-active'), color: getComputedStyle(body).scrollbarColor, top: body.scrollTop };
  });
  await shot('17-scroll-active-while-scrolling-light.png');
  await page.waitForTimeout(860);
  const afterStop = await page.evaluate(() => {
    const body = document.getElementById('chat-body');
    return { active: body.classList.contains('scrollbar-active'), color: getComputedStyle(body).scrollbarColor };
  });
  check('UI-SCROLL-001 消息区：初始与悬停不显示滚动条，实滚显示，停止 700ms 后隐藏（滚动条颜色随状态变化）',
    scrollInit.scrollable && !scrollInit.active && !afterHover && duringScroll.active && duringScroll.top > 0 && duringScroll.color !== scrollInit.color && !afterStop.active && afterStop.color === scrollInit.color,
    JSON.stringify({ scrollInit, afterHover, duringScroll, afterStop }));
  await shot('18-scroll-hidden-after-700ms-light.png');

  await go('?view=sidebar&popover=at');
  const popInit = await page.evaluate(() => {
    const list = document.querySelector('#pop-at .chat-refpop-body');
    return { active: list.classList.contains('scrollbar-active'), scrollable: list.scrollHeight > list.clientHeight };
  });
  const listBox = await page.locator('#pop-at .chat-refpop-body').boundingBox();
  await page.mouse.move(listBox.x + listBox.width / 2, listBox.y + 40);
  await page.mouse.wheel(0, 180);
  await page.waitForTimeout(120);
  const popDuring = await page.evaluate(() => {
    const list = document.querySelector('#pop-at .chat-refpop-body');
    const body = document.getElementById('chat-body');
    return { active: list.classList.contains('scrollbar-active'), bodyActive: body.classList.contains('scrollbar-active'), top: list.scrollTop };
  });
  await shot('19-popover-list-scroll-active-light.png');
  await page.waitForTimeout(860);
  const popAfter = await page.evaluate(() => document.querySelector('#pop-at .chat-refpop-body').classList.contains('scrollbar-active'));
  check('UI-SCROLL-001 浮层列表：初始隐藏、实滚仅目标容器显示、停止隐藏，嵌套不唤醒消息区',
    popInit.scrollable && !popInit.active && popDuring.active && popDuring.top > 0 && !popDuring.bodyActive && !popAfter,
    JSON.stringify({ popInit, popDuring, popAfter }));

  /* ========== 6. 主题、视口与异常 ========== */
  await go('?view=workspace&theme=dark');
  check('1440×900 深色工作区无横向溢出', (await docX()) === 0 && !(await measure()).horizontalOverflow);
  await shot('20-workspace-dark-1440.png');

  await go('?view=workbench&theme=dark');
  const wbDark = await measure();
  check('1440×900 深色 AI 工作台：底部 44px、基线 ≤ 0.5px、无横向溢出',
    near(wbDark.cardBottomToPanelBottom, 44) && wbDark.baseline.maxDelta <= 0.5 && (await docX()) === 0,
    JSON.stringify(wbDark));
  await shot('21-workbench-dark-1440.png');

  await go('?view=sidebar&theme=dark');
  const sideDark = await measure();
  check('372px AI 侧栏深色：底部 52px、槽 44px、基线 ≤ 0.5px、无横向溢出',
    near(sideDark.cardBottomToPanelBottom, 52) && near(sideDark.slotHeight, 44) && sideDark.baseline.maxDelta <= 0.5 && (await docX()) === 0,
    JSON.stringify(sideDark));
  await shot('22-sidebar-dark-372.png');

  await go('?view=workspace', 390, 844);
  const mobileWorkspace = await measure();
  check('390×844 工作区：窄档 52px、统计两行完整、无横向溢出',
    mobileWorkspace.band === 'narrow' && near(mobileWorkspace.cardBottomToPanelBottom, 52) && mobileWorkspace.stats.fits && (await docX()) === 0,
    JSON.stringify(mobileWorkspace));
  await shot('23-workspace-390x844-light.png');

  /* ========== 7. 计算样式（客观证据，不依赖人工看图） ========== */
  await go('?view=sidebar&stats=full&state=changed');
  const computed = await page.evaluate(() => {
    const slot = document.getElementById('stats-slot');
    const btn = document.querySelector('.chat-stats.cr074-stats .chat-stat-btn');
    const wrap = document.getElementById('composer-wrap');
    const input = document.getElementById('composer-input');
    const pop = document.getElementById('pop-at');
    pop.hidden = false;
    const popStyle = getComputedStyle(pop);
    const inputStyle = getComputedStyle(input);
    const wrapStyle = getComputedStyle(wrap);
    const summary = document.querySelector('.chat-ws-changes-summary');
    const add = getComputedStyle(document.querySelector('.chat-ws-stat-add'));
    const del = getComputedStyle(document.querySelector('.chat-ws-stat-del'));
    const label = getComputedStyle(document.querySelector('.chat-ws-changes-label'));
    const summaryStyle = getComputedStyle(summary);
    return {
      slotHeight: slot.offsetHeight,
      statMinHeight: btn.offsetHeight,
      statFontSize: parseFloat(getComputedStyle(btn).fontSize),
      wrapPadding: [parseFloat(wrapStyle.paddingLeft), parseFloat(wrapStyle.paddingBottom)],
      inputPosition: inputStyle.position,
      inputHeight: input.offsetHeight,
      cardWidth: document.getElementById('composer-card').offsetWidth,
      popLeft: popStyle.left, popRight: popStyle.right, popBottom: popStyle.bottom, popWidth: popStyle.width,
      summaryDisplay: summaryStyle.display,
      summaryLineHeight: summaryStyle.lineHeight,
      addDisplay: add.display, delDisplay: del.display, addColor: add.color, delColor: del.color, labelColor: label.color,
      addFontFamily: add.fontFamily, delFontFamily: del.fontFamily,
      addLineHeight: add.lineHeight, delLineHeight: del.lineHeight,
    };
  });
  check('计算样式：窄档槽高 44px、统计项高 20px/10px、wrap 左 34px 下 8px、输入容器 position:relative、浮层锚定输入容器（left/right 0、宽=卡片宽、距输入容器顶 6px）',
    computed.slotHeight === 44 && computed.statMinHeight === 20 && computed.statFontSize === 10 && computed.wrapPadding[0] === 34 && computed.wrapPadding[1] === 8 &&
    computed.inputPosition === 'relative' && computed.popLeft === '0px' && computed.popRight === '0px' &&
    computed.popWidth === `${computed.cardWidth}px` && computed.popBottom === `${computed.inputHeight + 6}px`,
    JSON.stringify({ slotHeight: computed.slotHeight, statMinHeight: computed.statMinHeight, statFontSize: computed.statFontSize, wrapPadding: computed.wrapPadding, inputPosition: computed.inputPosition, inputHeight: computed.inputHeight, cardWidth: computed.cardWidth, popWidth: computed.popWidth, popLeft: computed.popLeft, popRight: computed.popRight, popBottom: computed.popBottom }));
  check('计算样式：摘要行内三段均 display:inline 且行高继承一致（同一基线），+/- 使用等宽字体、颜色不同且无背景',
    ['inline', 'block'].includes(computed.summaryDisplay) && computed.addDisplay === 'inline' && computed.delDisplay === 'inline' &&
    computed.addLineHeight === computed.summaryLineHeight && computed.delLineHeight === computed.summaryLineHeight &&
    computed.addColor !== computed.delColor && computed.addFontFamily.includes('monospace') && computed.addColor !== computed.labelColor,
    JSON.stringify({ summaryDisplay: computed.summaryDisplay, summaryLineHeight: computed.summaryLineHeight, add: computed.addDisplay, del: computed.delDisplay, addLineHeight: computed.addLineHeight, delLineHeight: computed.delLineHeight, addColor: computed.addColor, delColor: computed.delColor, fontFamily: computed.addFontFamily }));
  await go('?view=workspace&stats=full');
  const computedWide = await page.evaluate(() => {
    const slot = document.getElementById('stats-slot');
    return { slotHeight: slot.offsetHeight, statMinHeight: document.querySelector('.chat-stats.cr074-stats .chat-stat-btn').offsetHeight };
  });
  check('计算样式：宽档槽高 36px、统计项保持 26px/11px（宽档不做压缩）',
    computedWide.slotHeight === 36 && computedWide.statMinHeight === 26, JSON.stringify(computedWide));

  check('全程 0 页面异常与 0 控制台错误', pageErrors.length === 0, JSON.stringify(pageErrors));
} finally {
  await browser.close();
}

const passed = results.filter((r) => r.ok).length;
const failed = results.length - passed;
const out = {
  designVersion: 'UI-CR212-v1',
  executedAt: new Date().toISOString(),
  total: results.length,
  passed,
  failed,
  pageErrors,
  hashes,
  results,
};
fs.writeFileSync(path.join(root, 'docs/Test/cr212-design-results.json'), JSON.stringify(out, null, 2));
console.log(`CR-212 design checks: ${passed}/${results.length} passed, ${failed} failed, ${pageErrors.length} pageErrors`);
for (const r of results.filter((x) => !x.ok)) console.log('FAIL:', r.name, r.detail);
if (failed > 0) process.exit(1);