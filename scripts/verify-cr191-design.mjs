// CR-191 可操作设计验证：数据库管理工作区命令条右移、数据源树通栏到顶（仅打开 docs/UI 隔离原型）。
// 运行：node scripts/verify-cr191-design.mjs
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
const outDir = resolve("docs/Test/screenshots/cr191-design");
mkdirSync(outDir, { recursive: true });
const entry = pathToFileURL(resolve("docs/UI/database-cr184/v28/index.html")).href;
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
const setState = async (patch, delay = 180) => { await page.evaluate((p) => window.__CR191.set(p), patch); await wait(delay); };
const getMetrics = () => page.evaluate(() => window.__CR191.metrics());

try {
  /* ---------- 1. 1440×900：调整后空工作区基准（对应问题截图场景） ---------- */
  await page.goto(`${entry}?bare=1&layout=after&scene=empty&theme=light`, { waitUntil: "load" });
  await wait(420);
  check("原型标题与资源为 UI-CR184-v28", (await page.title()).includes("UI-CR184-v28") && Boolean(await page.evaluate(() => window.__CR191)), await page.title());
  const after = await getMetrics();
  const rootAbsLeft = await page.evaluate(() => document.getElementById("dbkitRoot").getBoundingClientRect().left);
  check("SC-191-01 栖造外壳保持：顶栏 56px、应用侧栏 224px、工作台填满右侧内容区",
    after.topbar.height === 56 && after.appSidebar.width === 224 && after.appSidebar.right === after.root.left && rootAbsLeft === 224 && after.root.width === 1216 && after.root.height === 844,
    { topbar: after.topbar.height, appSidebar: after.appSidebar.width, rootAbsLeft, root: { width: after.root.width, height: after.root.height } });
  check("SC-191-01 数据源树通栏到顶：顶线与命令条齐平、纵向延伸至状态栏上缘",
    after.tree.top === 0 && after.tree.top === after.ribbon.top && after.tree.bottom === after.statusBar.top && after.tree.height === after.statusBar.top && after.tree.left === 0,
    { tree: after.tree, ribbonTop: after.ribbon.top, statusTop: after.statusBar.top });
  check("SC-191-01 命令条右移到右侧工作区上方：左缘对齐工作区左缘、右缘贴根右缘",
    after.ribbon.left === after.tree.right && after.ribbon.left === after.mainPanel.left && after.ribbon.right === after.root.right && after.mainPanel.right === after.root.right && after.ribbon.width === 952,
    { ribbon: after.ribbon, treeRight: after.tree.right, mainLeft: after.mainPanel.left, rootRight: after.root.right });
  check("SC-191-01 命令条只占右侧上方：高度 44px，标签条与内容区顺延到命令条下方",
    after.ribbon.height === 44 && after.tabStrip.top === after.ribbon.bottom && after.tabStrip.left === after.ribbon.left && after.tabStrip.right === after.root.right && after.mainPanel.top === after.ribbon.bottom,
    { ribbonBottom: after.ribbon.bottom, tabStrip: after.tabStrip, mainTop: after.mainPanel.top });
  check("SC-191-01 状态栏保持通栏底部，数据源树与右侧工作区同高至状态栏上缘",
    after.statusBar.left === after.root.left && after.statusBar.right === after.root.right && after.statusBar.bottom === after.root.bottom && after.statusBar.height === 26 && after.mainPanel.bottom === after.statusBar.top,
    { statusBar: after.statusBar, mainBottom: after.mainPanel.bottom });
  check("SC-191-01 空工作区态：未打开标签页、无信息栏、显示空状态",
    after.emptyStateVisible && !after.queryDemoVisible && after.infoPanel === null && (await page.locator("#tabStripEmpty").textContent()) === "没有打开的标签页",
    { emptyStateVisible: after.emptyStateVisible, queryDemoVisible: after.queryDemoVisible, infoPanel: after.infoPanel });
  await shot("cr191-01-after-empty-1440");

  /* ---------- 2. 调整前对照（仅用于证明原问题基线） ---------- */
  await setState({ layout: "before", scene: "empty", theme: "light" });
  const before = await getMetrics();
  check("SC-191-02 调整前对照：命令条横跨根左缘、数据源树被压在命令条下方",
    before.ribbon.left === before.root.left && before.ribbon.right === before.root.right && before.tree.top === before.ribbon.bottom && before.tree.top > 0 && before.tabStrip.top === before.ribbon.bottom,
    { ribbon: { left: before.ribbon.left, right: before.ribbon.right, bottom: before.ribbon.bottom }, treeTop: before.tree.top, tabStripTop: before.tabStrip.top });
  await shot("cr191-02-before-empty-1440");
  await setState({ layout: "after" });

  /* ---------- 3. 1440×900：查询工作区 + 右侧信息栏 ---------- */
  await setState({ scene: "query" });
  const query = await getMetrics();
  check("SC-191-03 查询工作区：标签条止于主区右缘，信息栏位于右侧工作区列下方",
    query.infoPanel !== null && query.infoPanel.top === query.ribbon.bottom && query.infoPanel.right === query.root.right && query.infoPanel.width === 292 && query.mainPanel.right === query.infoPanel.left && query.tabStrip.right === query.mainPanel.right,
    { infoPanel: query.infoPanel, mainPanel: { left: query.mainPanel.left, right: query.mainPanel.right, width: query.mainPanel.width }, tabStrip: { left: query.tabStrip.left, right: query.tabStrip.right } });
  check("SC-191-03 查询工作区仍保持：命令条横跨主区+信息栏上方，左树顶线不变",
    query.ribbon.left === query.tree.right && query.ribbon.right === query.root.right && query.ribbon.top === 0 && query.tree.top === 0 && query.mainPanel.top === query.ribbon.bottom,
    { ribbon: query.ribbon, treeTop: query.tree.top, mainTop: query.mainPanel.top });
  check("SC-191-03 查询工作区态正确切换：显示查询内容与信息栏、隐藏空状态",
    query.queryDemoVisible && !query.emptyStateVisible && query.infoPanel !== null,
    { queryDemoVisible: query.queryDemoVisible, emptyStateVisible: query.emptyStateVisible });
  await shot("cr191-03-after-query-info-1440");

  /* ---------- 4. 深色主题继承 ---------- */
  await setState({ scene: "empty", theme: "light" });
  const lightColors = await page.evaluate(() => ({
    topbar: getComputedStyle(document.querySelector(".nc-topbar")).backgroundColor,
    surface: getComputedStyle(document.querySelector(".main-panel")).backgroundColor,
    chrome: getComputedStyle(document.querySelector(".dbkit-root .sidebar")).backgroundColor,
  }));
  await setState({ theme: "dark" });
  const darkColors = await page.evaluate(() => ({
    theme: document.documentElement.dataset.theme,
    topbar: getComputedStyle(document.querySelector(".nc-topbar")).backgroundColor,
    surface: getComputedStyle(document.querySelector(".main-panel")).backgroundColor,
    chrome: getComputedStyle(document.querySelector(".dbkit-root .sidebar")).backgroundColor,
    text: getComputedStyle(document.querySelector(".dbkit-root .tabstrip-empty")).color,
  }));
  check("SC-191-04 深色主题继承：顶栏/面板/数据源树均切换深色令牌",
    darkColors.theme === "dark" && darkColors.topbar !== lightColors.topbar && darkColors.surface !== lightColors.surface && darkColors.chrome !== lightColors.chrome,
    { lightColors, darkColors });
  await shot("cr191-04-after-empty-dark-1440");
  await setState({ theme: "light" });

  /* ---------- 5. 对齐参考线（设计审阅辅助） ---------- */
  await setState({ guides: true });
  const guideInfo = await page.evaluate(() => ({
    lines: document.querySelectorAll("#guidesLayer .guide-v, #guidesLayer .guide-h").length,
    vertical: document.querySelectorAll("#guidesLayer .guide-v").length,
    horizontal: document.querySelectorAll("#guidesLayer .guide-h").length,
    labels: [...document.querySelectorAll("#guidesLayer .guide-tag")].map((el) => el.textContent),
  }));
  check("SC-191-01 对齐参考线：1 条竖向对齐线 + 3 条横向对齐线，标注顶线/左缘/底部",
    guideInfo.lines === 4 && guideInfo.vertical === 1 && guideInfo.horizontal === 3 && guideInfo.labels.some((t) => t.includes("顶线对齐")) && guideInfo.labels.some((t) => t.includes("左缘对齐")),
    guideInfo);
  await shot("cr191-05-after-guides-1440");
  await setState({ guides: false });

  /* ---------- 6. UI-SCROLL-001 动态：数据源树纵向滚动（独立计时、不唤醒其它容器） ---------- */
  const treeBefore = await getMetrics();
  const treeInfo = treeBefore.overflow.tree;
  check("SC-191-05 数据源树存在纵向溢出且初始滚动条隐藏（无活动类、无滚动位移）",
    treeInfo.scrollHeight > treeInfo.clientHeight && treeInfo.active === false && treeInfo.scrollTop === 0 && treeBefore.overflow.ribbon.active === false,
    treeInfo);
  await page.evaluate(() => { const el = document.getElementById("treeScroll"); el.scrollTop = 120; });
  await wait(80);
  const treeScrolling = await getMetrics();
  check("SC-191-05 实际滚动显示滑块：仅目标数据源树激活，布局宽度/位置不变，嵌套容器不被唤醒",
    treeScrolling.overflow.tree.active === true && treeScrolling.overflow.tree.scrollTop > 0 && treeScrolling.overflow.ribbon.active === false &&
      treeScrolling.tree.width === treeBefore.tree.width && treeScrolling.ribbon.left === treeBefore.ribbon.left && treeScrolling.mainPanel.left === treeBefore.mainPanel.left && treeScrolling.mainPanel.width === treeBefore.mainPanel.width,
    { tree: treeScrolling.overflow.tree, ribbonActive: treeScrolling.overflow.ribbon.active, widths: { tree: treeScrolling.tree.width, ribbonLeft: treeScrolling.ribbon.left, mainLeft: treeScrolling.mainPanel.left, mainWidth: treeScrolling.mainPanel.width } });
  await shot("cr191-06-tree-scrolling-active");
  await wait(380);
  await page.evaluate(() => { const el = document.getElementById("treeScroll"); el.scrollTop = 220; });
  await wait(420);
  const treeContinuous = await getMetrics();
  check("SC-191-05 连续滚动保持显示：第二次滚动后 420ms（距首次已超过 700ms）仍保持活动",
    treeContinuous.overflow.tree.active === true && treeContinuous.overflow.tree.scrollTop > treeScrolling.overflow.tree.scrollTop,
    { first: treeScrolling.overflow.tree, continuous: treeContinuous.overflow.tree });
  await wait(760);
  const treeStopped = await getMetrics();
  check("SC-191-05 停止滚动 700ms 后隐藏：滚动位置保留，布局不变，其它容器仍空闲",
    treeStopped.overflow.tree.active === false && treeStopped.overflow.tree.scrollTop === treeContinuous.overflow.tree.scrollTop && treeStopped.overflow.ribbon.active === false &&
      treeStopped.tree.width === treeBefore.tree.width && treeStopped.mainPanel.left === treeBefore.mainPanel.left,
    { tree: treeStopped.overflow.tree, ribbonActive: treeStopped.overflow.ribbon.active });
  await shot("cr191-07-tree-scrolled-settled");
  await page.evaluate(() => { document.getElementById("treeScroll").scrollTop = 0; });
  await wait(760);
  check("SC-191-06 1440 宽度命令条无溢出：不制造滚动条、不产生活动态",
    after.overflow.ribbon.scrollWidth === after.overflow.ribbon.clientWidth && after.overflow.ribbon.active === false,
    after.overflow.ribbon);

  /* ---------- 7. 1100×700 窄屏：命令条横向滚动按需显示，几何对齐保持 ---------- */
  await page.setViewportSize({ width: 1100, height: 700 });
  await setState({ layout: "after", scene: "empty", theme: "light", guides: false }, 320);
  const narrow = await getMetrics();
  check("SC-191-06 1100×700 窄屏对齐保持：树通栏到顶、命令条对齐工作区左缘、状态栏通栏",
    narrow.tree.top === 0 && narrow.ribbon.top === 0 && narrow.ribbon.left === narrow.tree.right && narrow.ribbon.left === narrow.mainPanel.left && narrow.ribbon.right === narrow.root.right && narrow.mainPanel.top === narrow.ribbon.bottom && narrow.tabStrip.top === narrow.ribbon.bottom && narrow.statusBar.top === narrow.tree.bottom && narrow.statusBar.right === narrow.root.right,
    { root: { width: narrow.root.width }, tree: narrow.tree, ribbon: narrow.ribbon, mainPanel: { left: narrow.mainPanel.left, top: narrow.mainPanel.top, width: narrow.mainPanel.width }, tabStripTop: narrow.tabStrip.top, statusTop: narrow.statusBar.top });
  check("SC-191-06 1100×700 命令条横向溢出但初始滑块隐藏、高度保持 44px",
    narrow.overflow.ribbon.scrollWidth > narrow.overflow.ribbon.clientWidth && narrow.overflow.ribbon.active === false && narrow.ribbon.height === 44,
    narrow.overflow.ribbon);
  await shot("cr191-08-after-narrow-1100");

  await page.evaluate(() => { document.getElementById("ribbon").scrollLeft = 56; });
  await wait(70);
  const ribbonScroll = await getMetrics();
  check("SC-191-06 窄屏实际横向滚动命令条：仅命令条滑块显示、滚动位移生效、布局与高度不变、左树不被唤醒",
    ribbonScroll.overflow.ribbon.active === true && ribbonScroll.overflow.ribbon.scrollLeft > 0 && ribbonScroll.overflow.tree.active === false &&
      ribbonScroll.ribbon.height === 44 && ribbonScroll.ribbon.left === narrow.ribbon.left && ribbonScroll.mainPanel.left === narrow.mainPanel.left && ribbonScroll.tree.top === narrow.tree.top,
    { ribbon: ribbonScroll.overflow.ribbon, treeActive: ribbonScroll.overflow.tree.active, ribbonHeight: ribbonScroll.ribbon.height, mainLeft: ribbonScroll.mainPanel.left });
  await shot("cr191-09-narrow-ribbon-scrolling-active");
  await wait(760);
  const ribbonStopped = await getMetrics();
  check("SC-191-06 命令条停止滚动 700ms 后滑块隐藏：横向滚动位置保留、无布局跳动",
    ribbonStopped.overflow.ribbon.active === false && ribbonStopped.overflow.ribbon.scrollLeft === ribbonScroll.overflow.ribbon.scrollLeft && ribbonStopped.ribbon.height === 44 && ribbonStopped.mainPanel.left === narrow.mainPanel.left,
    { ribbon: ribbonStopped.overflow.ribbon, height: ribbonStopped.ribbon.height });
  await shot("cr191-10-narrow-ribbon-settled");

  /* ---------- 8. 设计预览控制条交互（非 bare 模式） ---------- */
  await page.setViewportSize({ width: 1440, height: 900 });
  await page.goto(`${entry}?layout=after&scene=empty&theme=light`, { waitUntil: "load" });
  await wait(360);
  check("SC-191-07 设计预览控制条可见且默认选中调整后/空工作区/浅色", await page.locator("#designDock").isVisible() && (await page.locator('.dock-btn[data-action="layout"][data-value="after"]').getAttribute("aria-pressed")) === "true", null);
  await page.click('.dock-btn[data-action="layout"][data-value="before"]');
  await wait(120);
  const dockBefore = await page.evaluate(() => ({ layout: window.__CR191.state.layout, pressed: document.querySelector('.dock-btn[data-action="layout"][data-value="before"]').getAttribute("aria-pressed") }));
  check("SC-191-07 点击「调整前」切换对照布局并更新 aria-pressed", dockBefore.layout === "before" && dockBefore.pressed === "true", dockBefore);
  await page.click('.dock-btn[data-action="layout"][data-value="after"]');
  await page.click('.dock-btn[data-action="scene"][data-value="query"]');
  await page.click('.dock-btn[data-action="theme"][data-value="dark"]');
  await page.click('.dock-btn[data-action="guides"]');
  await wait(160);
  const dockState = await page.evaluate(() => ({
    state: { ...window.__CR191.state },
    guides: document.querySelectorAll("#guidesLayer .guide-tag").length,
    infoVisible: !document.getElementById("infoPanel").hidden,
    queryVisible: !document.getElementById("queryDemo").classList.contains("hidden"),
  }));
  check("SC-191-07 点击场景/主题/参考线按钮后状态与界面同步", dockState.state.layout === "after" && dockState.state.scene === "query" && dockState.state.theme === "dark" && dockState.state.guides === true && dockState.guides === 4 && dockState.infoVisible && dockState.queryVisible, dockState);
  await page.click("#topThemeBtn");
  await wait(100);
  check("SC-191-07 顶栏主题按钮可切换回浅色", (await page.evaluate(() => document.documentElement.dataset.theme)) === "light", null);

  /* ---------- 9. 公开入口路由到 v28 原型 ---------- */
  await page.goto(`${publicEntry}?design=database-cr184&bare=1&layout=after&scene=empty&theme=light`, { waitUntil: "load" });
  await wait(500);
  const routed = await page.evaluate(() => ({ url: location.href, title: document.title, hasCR191: Boolean(window.__CR191) }));
  check("SC-191-08 公开唯一入口 ?design=database-cr184 指向当前 v28 原型", routed.url.includes("/database-cr184/v28/index.html") && routed.hasCR191 && routed.title.includes("UI-CR184-v28"), { url: routed.url, title: routed.title });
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
console.log(`\nCR-191 design verification: ${passed}/${results.length} passed, ${failed} failed, pageErrors=${errors.length}`);
if (failed > 0) process.exitCode = 1;
