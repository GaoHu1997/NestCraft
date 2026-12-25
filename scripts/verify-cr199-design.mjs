// CR-199 可操作设计验证：数据源管理卡片点击 → 顶部对象标签页（UI-CR184-v30，仅打开 docs/UI 隔离原型）。
// 运行：node scripts/verify-cr199-design.mjs
import { existsSync, mkdirSync, writeFileSync } from "node:fs";
import { resolve } from "node:path";
import { pathToFileURL } from "node:url";

const pwPath = "C:/Users/gaohu/AppData/Local/npm-cache/_npx/e41f203b7505f1fb/node_modules/playwright/index.mjs";
const { chromium } = await import(pathToFileURL(pwPath).href);
const edgePath = [
  "C:/Program Files (x86)/Microsoft/Edge/Application/msedge.exe",
  "C:/Program Files/Microsoft/Edge/Application/msedge.exe",
  "C:/Program Files/Google/Chrome/Application/chrome.exe",
].find(existsSync);
if (!edgePath) throw new Error("需要 Edge 或 Chrome 可执行文件");
const outDir = resolve("docs/Test/screenshots/cr199-design");
mkdirSync(outDir, { recursive: true });
const entry = pathToFileURL(resolve("docs/UI/database-cr184/v30/index.html")).href;
const publicEntry = pathToFileURL(resolve("docs/UI/仿真原型UI.html")).href;

const browser = await chromium.launch({ executablePath: edgePath, headless: true, ignoreDefaultArgs: ["--hide-scrollbars"] });
const page = await browser.newPage({ viewport: { width: 1440, height: 900 }, deviceScaleFactor: 1 });
const errors = [];
page.on("pageerror", (error) => errors.push(`pageerror: ${error.message}`));
page.on("console", (message) => { if (message.type() === "error") errors.push(`console: ${message.text()}`); });

const results = [];
function check(name, condition, detail) {
  results.push({ name, ok: Boolean(condition), detail: detail === undefined ? null : detail });
  console.log(`${condition ? "PASS" : "FAIL"} ${name}${detail === undefined ? "" : ` :: ${JSON.stringify(detail)}`}`);
}
const wait = (ms) => page.waitForTimeout(ms);
const shot = async (name) => { await page.screenshot({ path: `${outDir}/${name}.png`, fullPage: false }); };
const getMetrics = () => page.evaluate(() => window.__CR184_V30.metrics());
const near = (a, b, tol = 0.6) => Math.abs(a - b) <= tol;
const tabOf = (m, key) => m.tabs.find((t) => t.key === key) || null;
const clickTab = async (key) => { await page.click(`.nc-window-tab[data-tab-key="${key}"] .nc-tab-focus`); await wait(220); };
const clickCard = async (id) => { await page.click(`.source-card[data-source-id="${id}"]`); await wait(240); };
const closeTab = async (key) => { await page.click(`.nc-window-tab[data-tab-key="${key}"] .tab-close`); await wait(160); };
const dialogAction = async (action) => { await page.click(`[data-close-action="${action}"]`); await wait(180); };

try {
  /* ---------- 1. 默认：首页内数据库管理卡片页（管理页不再原地进入工作区） ---------- */
  await page.goto(`${entry}?bare=1&layout=after&scene=empty&theme=light&tree=open`, { waitUntil: "load" });
  await wait(460);
  check("SC-199-01 原型标题与资源为 UI-CR184-v30", (await page.title()).includes("UI-CR184-v30") && Boolean(await page.evaluate(() => window.__CR184_V30)), await page.title());
  const m0 = await getMetrics();
  check("SC-199-02 初始为首页内数据源管理卡片页：顶部仅「首页」活动、无数据源标签、工作区壳层不显示",
    m0.view === "manager" && m0.manager.visible && m0.tabs.length === 1 && m0.tabs[0].key === "home" && m0.tabs[0].active && m0.tabs[0].icon === "#i-home" && m0.tabs[0].hasClose === false && m0.workspace.visible === false && m0.tree === null && m0.ribbon === null && m0.manager.title === "数据源管理",
    { view: m0.view, tabs: m0.tabs, title: m0.manager.title });
  const cards0 = m0.manager.cards;
  const cardCols = new Set(cards0.map((c) => Math.round(c.rect.left)));
  check("SC-199-03 数据源卡片网格：4 张卡片均可见、1440×900 下 3 列排布、卡片不超出内容区右缘",
    cards0.length === 4 && cards0.every((c) => c.visible) && cardCols.size === 3 && cards0.every((c) => c.rect.width >= 280 && c.rect.right <= m0.root.right + 0.6),
    { count: cards0.length, cols: cardCols.size, rects: cards0.map((c) => ({ id: c.id, left: c.rect.left, width: c.rect.width, right: c.rect.right })) });
  await shot("cr199-01-manager-home-1440-light");

  /* ---------- 2. 点击卡片：打开顶部对象标签页（不再原地切换） ---------- */
  await clickCard("orders");
  const m1 = await getMetrics();
  const ordersTab = tabOf(m1, "database:orders");
  check("SC-199-04 点击卡片新增对象标签并激活：首页标签保留且非活动、新标签=数据源名称+数据库图标+关闭按钮",
    m1.view === "source" && m1.tabs.length === 2 && tabOf(m1, "home").active === false && ordersTab && ordersTab.kind === "database-source" && ordersTab.label === "生产订单库" && ordersTab.active && ordersTab.icon === "#i-database" && ordersTab.hasClose === true && m1.activeSourceId === "orders",
    { view: m1.view, tabs: m1.tabs.map((t) => ({ key: t.key, label: t.label, active: t.active, icon: t.icon, close: t.hasClose })) });
  check("SC-199-05 标签页内容为单数据源工作区并继承既有壳层几何：树 264 通栏到顶、命令条 44 在右侧、状态栏通栏",
    m1.workspace.visible && m1.manager.visible === false && m1.workspace.rootLabel === "生产订单库" && m1.workspace.infoName === "生产订单库" && m1.workspace.selectedNode === "conn:mysql" &&
      m1.tree.left === 0 && m1.tree.top === 0 && m1.tree.width === 264 && near(m1.tree.bottom, m1.statusBar.top) &&
      m1.ribbon.left === 264 && m1.ribbon.top === 0 && m1.ribbon.height === 44 && near(m1.ribbon.right, m1.root.right) && near(m1.tabStrip.top, m1.ribbon.bottom) && near(m1.statusBar.bottom, m1.root.bottom),
    { tree: m1.tree, ribbon: m1.ribbon, tabStrip: m1.tabStrip, status: m1.statusBar, root: m1.root, rootLabel: m1.workspace.rootLabel });
  await page.click('.tree-node[data-node="db:mysql"]');
  await wait(140);
  const selectedAfterClick = (await getMetrics()).workspace.selectedNode;
  check("SC-199-06 工作区可独立操作（选中树节点 db:mysql），数据源根名与信息栏随数据源名称显示", selectedAfterClick === "db:mysql", { selectedAfterClick });
  await shot("cr199-02-source-tab-open-1440-light");

  /* ---------- 3. 首页 / 标签切换与标签复用 ---------- */
  await clickTab("home");
  const m2 = await getMetrics();
  check("SC-199-07 点击首页回到数据源管理卡片页：原数据源标签保留为非活动、工作区隐藏",
    m2.view === "manager" && m2.manager.visible && m2.workspace.visible === false && m2.tabs.length === 2 && tabOf(m2, "home").active && tabOf(m2, "database:orders").active === false && m2.tree === null,
    { view: m2.view, tabs: m2.tabs.map((t) => ({ key: t.key, active: t.active })) });
  await shot("cr199-03-home-back-tabs-keep");
  await clickTab("database:orders");
  const m3 = await getMetrics();
  check("SC-199-08 点回数据源标签恢复该工作区且保留切换前状态（选中节点仍为 db:mysql）",
    m3.view === "source" && tabOf(m3, "database:orders").active && m3.workspace.rootLabel === "生产订单库" && m3.workspace.selectedNode === "db:mysql",
    { view: m3.view, selected: m3.workspace.selectedNode });
  await clickTab("home");
  await clickCard("orders");
  const m4 = await getMetrics();
  check("SC-199-09 重复点击已打开的数据源卡片：复用既有标签并激活，不产生第二个同名标签",
    m4.view === "source" && m4.tabs.length === 2 && m4.tabs.filter((t) => t.kind === "database-source").length === 1 && tabOf(m4, "database:orders").active && m4.workspace.rootLabel === "生产订单库",
    { tabs: m4.tabs.map((t) => t.key) });

  /* ---------- 4. 多数据源标签 ---------- */
  await clickTab("home");
  await clickCard("analytics");
  const m5 = await getMetrics();
  const analyticsTab = tabOf(m5, "database:analytics");
  check("SC-199-10 打开第二个数据源新增第二个对象标签并激活，工作区切换为对应数据源（PgSQL / 10.0.8.21）",
    m5.view === "source" && m5.tabs.length === 3 && analyticsTab && analyticsTab.label === "报表统计库" && analyticsTab.active && analyticsTab.icon === "#i-database" &&
      m5.workspace.rootLabel === "报表统计库" && m5.workspace.infoName === "报表统计库" && tabOf(m5, "database:orders").active === false,
    { tabs: m5.tabs.map((t) => ({ key: t.key, label: t.label, active: t.active })), rootLabel: m5.workspace.rootLabel });
  const analyticsInfo = await page.evaluate(() => ({ kind: document.getElementById("infoKind").textContent, host: document.getElementById("infoHost").textContent, port: document.getElementById("infoPort").textContent, user: document.getElementById("infoUser").textContent }));
  check("SC-199-11 第二个数据源信息栏内容与卡片一致：类型 PgSQL、主机 10.0.8.21、端口 5432、用户 report",
    analyticsInfo.kind === "PgSQL" && analyticsInfo.host === "10.0.8.21" && analyticsInfo.port === "5432" && analyticsInfo.user === "report", analyticsInfo);
  await shot("cr199-04-two-source-tabs-1440-light");
  await clickTab("database:orders");
  const m6 = await getMetrics();
  const switch1 = { active: m6.activeSourceId, root: m6.workspace.rootLabel };
  await clickTab("database:analytics");
  const m7 = await getMetrics();
  check("SC-199-12 多个数据源标签之间切换：各自工作区内容与选中状态互不覆盖（orders=生产订单库，analytics=报表统计库）",
    switch1.active === "orders" && switch1.root === "生产订单库" && m7.activeSourceId === "analytics" && m7.workspace.rootLabel === "报表统计库" && m7.tabs.length === 3,
    { switch1, switch2: { active: m7.activeSourceId, root: m7.workspace.rootLabel } });

  /* ---------- 5. 按用户确认口径：工作区不显示返回按钮，仅通过首页/数据源标签切换 ---------- */
  const backButtonCount = await page.locator("#backToManager, .source-back-btn").count();
  const backTextCount = await page.evaluate(() => [...document.querySelectorAll("#dbShell button, #dbShell a")].filter((el) => (el.textContent || "").includes("数据源管理")).length);
  check("SC-199-13 数据源标签工作区内不显示「← 数据源管理」返回按钮（用户确认口径：移除返回按钮），切换仅通过首页与顶部数据源标签",
    backButtonCount === 0 && backTextCount === 0 && m7.view === "source" && tabOf(m7, "home") !== null && tabOf(m7, "database:orders") !== null && tabOf(m7, "database:analytics") !== null,
    { backButtonCount, backTextCount, tabs: m7.tabs.map((t) => ({ key: t.key, active: t.active })) });
  await clickTab("home");
  const m8 = await getMetrics();
  check("SC-199-13b 点击顶部首页标签回到管理卡片页：数据源标签保留且非活动，工作区隐藏",
    m8.view === "manager" && m8.manager.visible && m8.tabs.length === 3 && tabOf(m8, "home").active && tabOf(m8, "database:analytics") !== null && tabOf(m8, "database:orders") !== null && m8.workspace.visible === false,
    { view: m8.view, tabs: m8.tabs.map((t) => ({ key: t.key, active: t.active })) });

  /* ---------- 6. 长名称标签省略 ---------- */
  await clickCard("east-backup");
  const m9 = await getMetrics();
  const longTab = tabOf(m9, "database:east-backup");
  const longTitle = await page.evaluate(() => {
    const el = document.querySelector('.nc-window-tab[data-tab-key="database:east-backup"]');
    return { title: el.querySelector(".nc-tab-focus").getAttribute("title"), closeLabel: el.querySelector(".tab-close").getAttribute("aria-label") };
  });
  check("SC-199-14 长数据源名标签：完整名称保留在 title 与关闭按钮 aria-label，标签最大宽 196 且文本省略号截断",
    longTab && longTab.label === "华东生产订单只读备库（MySQL 8.0）" && longTab.rect.width <= 196.5 && longTab.labelScrollWidth > longTab.labelClientWidth && longTitle.title === longTab.label && longTitle.closeLabel === `关闭 ${longTab.label}`,
    { tabWidth: longTab && longTab.rect.width, labelScrollWidth: longTab && longTab.labelScrollWidth, labelClientWidth: longTab && longTab.labelClientWidth, longTitle });
  const topbarOverflow = await page.evaluate(() => { const nav = document.getElementById("windowTabs"); const r = nav.getBoundingClientRect(); return { scrollWidth: nav.scrollWidth, clientWidth: nav.clientWidth, right: Math.round(r.right), viewport: innerWidth }; });
  check("SC-199-15 顶栏标签区无溢出：4 个标签（首页+3 数据源）在 1440 宽下完整显示，不压住右侧操作区",
    topbarOverflow.scrollWidth <= topbarOverflow.clientWidth && topbarOverflow.right < topbarOverflow.viewport - 180, topbarOverflow);

  /* ---------- 7. 关闭标签确认（沿用既有对象标签关闭语义） ---------- */
  await closeTab("database:east-backup");
  const d1 = await page.evaluate(() => ({
    open: document.getElementById("closeDialog").classList.contains("open"),
    title: document.querySelector("#closeDialog .cr-modal-title").textContent,
    body: document.querySelector("#closeDialog .cr-modal-body").textContent,
    buttons: [...document.querySelectorAll("#closeDialog [data-close-action]")].map((b) => b.textContent),
    tabs: [...document.querySelectorAll("#windowTabs .nc-window-tab")].map((el) => el.dataset.tabKey),
  }));
  check("SC-199-16 点击数据源标签关闭按钮弹出既有「关闭对象 Tab？」确认框：三个操作与断开数据源连接说明完整，标签尚未移除",
    d1.open && d1.title === "关闭对象 Tab？" && d1.buttons.includes("取消") && d1.buttons.includes("释放内存并关闭") && d1.buttons.includes("保留状态并关闭 Tab") && d1.body.includes("关闭数据源工作区页签会断开该数据源的连接") && d1.tabs.length === 4,
    d1);
  await shot("cr199-05-close-confirm-dialog");
  await dialogAction("cancel");
  const d2 = await getMetrics();
  check("SC-199-17 取消关闭：确认框关闭，标签保留且仍为当前工作区", d2.dialog.open === false && d2.tabs.length === 4 && d2.view === "source" && d2.activeSourceId === "east-backup", { view: d2.view, tabs: d2.tabs.length, dialog: d2.dialog });
  await closeTab("database:east-backup");
  await dialogAction("keep");
  const d3 = await getMetrics();
  check("SC-199-18 选择「保留状态并关闭 Tab」关闭当前激活标签：标签移除并回到首页数据源管理卡片页",
    d3.dialog.open === false && d3.tabs.length === 3 && tabOf(d3, "database:east-backup") === null && d3.view === "manager" && tabOf(d3, "home").active,
    { view: d3.view, tabs: d3.tabs.map((t) => t.key) });
  await clickTab("database:analytics");
  await closeTab("database:orders");
  await dialogAction("discard");
  const d4 = await getMetrics();
  check("SC-199-19 关闭非激活标签：移除该标签，当前工作区与激活标签保持不变（仍为报表统计库）",
    d4.tabs.length === 2 && tabOf(d4, "database:orders") === null && d4.view === "source" && d4.activeSourceId === "analytics" && d4.workspace.rootLabel === "报表统计库",
    { view: d4.view, active: d4.activeSourceId, tabs: d4.tabs.map((t) => t.key) });

  /* ---------- 8. 深色主题 ---------- */
  const lightColors = (await getMetrics()).themeColors;
  await clickTab("home");
  const lightManager = await getMetrics();
  await clickTab("database:analytics");
  await page.click("#topThemeBtn");
  await wait(200);
  const darkMetrics = await getMetrics();
  const darkColors = darkMetrics.themeColors;
  await clickTab("home");
  const darkManager = await getMetrics();
  await shot("cr199-06-manager-dark");
  await clickTab("database:analytics");
  await shot("cr199-07-source-dark");
  check("SC-199-20 深色主题：顶栏、管理卡片页、活动标签与工作区同步切换深色令牌，标签行为不变",
    darkMetrics.state.theme === "dark" && darkColors.topbarBg !== lightColors.topbarBg && darkColors.tabActiveColor !== lightColors.tabActiveColor && lightManager.themeColors.managerBg !== null && darkManager.themeColors.managerBg !== lightManager.themeColors.managerBg && darkManager.view === "manager" && darkManager.tabs.length === 2,
    { lightColors, lightManagerBg: lightManager.themeColors.managerBg, darkColors, darkManagerBg: darkManager.themeColors.managerBg });
  await page.click("#topThemeBtn");
  await wait(200);

  /* ---------- 9. 1100×700 窄屏 ---------- */
  await page.setViewportSize({ width: 1100, height: 700 });
  await wait(260);
  await clickTab("home");
  const n0 = await getMetrics();
  const narrowManager = await page.evaluate(() => { const el = document.getElementById("managerScroll"); return { scrollWidth: el.scrollWidth, clientWidth: el.clientWidth }; });
  const narrowCols = new Set(n0.manager.cards.map((c) => Math.round(c.rect.left)));
  check("SC-199-21 1100×700 窄屏数据源管理卡片页：卡片不横向溢出、仍按列排布、顶栏标签完整可见",
    n0.view === "manager" && n0.manager.visible && narrowManager.scrollWidth <= narrowManager.clientWidth && narrowCols.size >= 2 && n0.manager.cards.every((c) => c.visible && c.rect.right <= n0.root.right + 0.6),
    { cols: narrowCols.size, narrowManager, cards: n0.manager.cards.map((c) => ({ id: c.id, left: c.rect.left, right: c.rect.right })) });
  await shot("cr199-08-narrow-1100-manager");
  await clickCard("orders");
  const n1 = await getMetrics();
  check("SC-199-22 1100×700 窄屏打开数据源：仍为顶部对象标签页，工作区继承 v28 壳层（树 264 通栏、命令条 44 在右侧、状态栏通栏）",
    n1.view === "source" && n1.tabs.length === 3 && tabOf(n1, "database:orders").active && n1.tree.width === 264 && n1.tree.left === 0 && n1.tree.top === 0 && n1.ribbon.left === 264 && n1.ribbon.top === 0 && n1.ribbon.height === 44 && near(n1.ribbon.right, n1.root.right) && near(n1.tabStrip.top, n1.ribbon.bottom) && near(n1.statusBar.bottom, n1.root.bottom),
    { tree: n1.tree, ribbon: n1.ribbon, tabStrip: n1.tabStrip, status: n1.statusBar });
  await shot("cr199-09-narrow-1100-source");
  await page.setViewportSize({ width: 1440, height: 900 });
  await wait(220);

  /* ---------- 10. 数据源管理页纵向滚动 UI-SCROLL-001（700ms） ---------- */
  await page.setViewportSize({ width: 1100, height: 420 });
  await page.goto(`${entry}?bare=1&theme=light&open=orders`, { waitUntil: "load" });
  await wait(460);
  const s0 = await getMetrics();
  const widthBefore = await page.evaluate(() => document.getElementById("managerScroll").clientWidth);
  const canScroll = s0.manager.scroll.scrollHeight > s0.manager.scroll.clientHeight;
  await page.mouse.move(640, 240);
  await page.mouse.wheel(0, 260);
  await wait(90);
  const s1 = await getMetrics();
  const widthDuring = await page.evaluate(() => document.getElementById("managerScroll").clientWidth);
  await wait(820);
  const s2 = await getMetrics();
  check("SC-199-23 数据源管理页纵向滚动遵循 UI-SCROLL-001：初始隐藏、实际滚动显示滑块、滚动位置保留、停止 700ms 后隐藏且宽度不变",
    canScroll && s0.manager.scroll.active === false && s1.manager.scroll.scrollTop > 0 && s1.manager.scroll.active === true && s2.manager.scroll.active === false && s2.manager.scroll.scrollTop === s1.manager.scroll.scrollTop && widthBefore === widthDuring,
    { canScroll, initial: s0.manager.scroll, scrolling: s1.manager.scroll, settled: s2.manager.scroll, widthBefore, widthDuring });
  await shot("cr199-10-manager-scroll-1100x420");
  await page.setViewportSize({ width: 1440, height: 900 });
  await wait(200);

  /* ---------- 11. 设计预览控制条（非 bare 模式） ---------- */
  await page.goto(`${entry}?theme=light`, { waitUntil: "load" });
  await wait(420);
  check("SC-199-24 设计预览控制条可见（非 bare）：版本标注 UI-CR184-v30、默认浅色；点击深色后状态与 aria-pressed 同步",
    (await page.locator("#designDock").isVisible()) && (await page.locator(".dock-label").first().textContent()) === "UI-CR184-v30" &&
      (await page.locator('.dock-btn[data-action="theme"][data-value="light"]').getAttribute("aria-pressed")) === "true",
    null);
  await page.click('.dock-btn[data-action="theme"][data-value="dark"]');
  await wait(160);
  const dockDark = await page.evaluate(() => ({ theme: window.__CR184_V30.state.theme, pressedDark: document.querySelector('.dock-btn[data-action="theme"][data-value="dark"]').getAttribute("aria-pressed"), pressedLight: document.querySelector('.dock-btn[data-action="theme"][data-value="light"]').getAttribute("aria-pressed") }));
  await page.click("#topThemeBtn");
  await wait(140);
  check("SC-199-25 顶栏主题按钮可从深色切回浅色，控制条与页面状态一致",
    dockDark.theme === "dark" && dockDark.pressedDark === "true" && dockDark.pressedLight === "false" && (await page.evaluate(() => document.documentElement.dataset.theme)) === "light",
    dockDark);

  /* ---------- 12. 公开唯一入口路由 ---------- */
  await page.goto(`${publicEntry}?design=database-cr184&bare=1&open=orders,analytics&active=database:analytics&theme=light`, { waitUntil: "load" });
  await wait(560);
  const routed = await page.evaluate(() => { const m = window.__CR184_V30.metrics(); return { url: location.href, title: document.title, hasV30: Boolean(window.__CR184_V30), view: m.view, tabs: m.tabs.map((t) => ({ key: t.key, active: t.active })), root: m.workspace.rootLabel }; });
  check("SC-199-26 公开唯一入口 ?design=database-cr184 指向 v30 并透传 open/active 场景参数（多标签、激活 analytics）",
    routed.url.includes("/database-cr184/v30/index.html") && routed.hasV30 && routed.title.includes("UI-CR184-v30") && routed.view === "source" && routed.tabs.length === 3 && routed.tabs.find((t) => t.key === "database:analytics").active && routed.root === "报表统计库",
    routed);
  await page.goto(`${publicEntry}?design=database-cr184-v29&bare=1`, { waitUntil: "load" });
  await wait(520);
  const legacy29 = await page.evaluate(() => ({ url: location.href, title: document.title, hasV29: Boolean(window.__CR184_V29) }));
  check("SC-199-27 v29 旧稿保留为历史资源：?design=database-cr184-v29 仍可打开原 UI-CR184-v29 原型",
    legacy29.url.includes("/database-cr184/v29/index.html") && legacy29.hasV29 && legacy29.title.includes("UI-CR184-v29"), legacy29);
} catch (error) {
  errors.push(`test-crash: ${error instanceof Error ? error.stack || error.message : String(error)}`);
  check("验证脚本完整执行", false, String(error));
} finally {
  await browser.close();
}

check("全流程无页面异常或控制台错误", errors.length === 0, errors.length ? errors : null);
const passed = results.filter((item) => item.ok).length;
const failed = results.length - passed;
const summary = { time: new Date().toISOString(), passed, failed, total: results.length, errors, results };
writeFileSync(`${outDir}/results.json`, JSON.stringify(summary, null, 2));
console.log(`\nCR-199 design verification: ${passed}/${results.length} passed, ${failed} failed, pageErrors=${errors.length}`);
if (failed > 0) process.exitCode = 1;
