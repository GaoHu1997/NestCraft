// BUG-063 可操作设计验证：数据源树展开数据库后的节点列对齐（UI-CR184-v29，仅打开 docs/UI 隔离原型）。
// 运行：node scripts/verify-bug063-design.mjs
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
const outDir = resolve("docs/Test/screenshots/bug063-design");
mkdirSync(outDir, { recursive: true });
const entry = pathToFileURL(resolve("docs/UI/database-cr184/v29/index.html")).href;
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
const setState = async (patch, delay = 180) => { await page.evaluate((p) => window.__CR184_V29.set(p), patch); await wait(delay); };
const getMetrics = () => page.evaluate(() => window.__CR184_V29.metrics());
const near = (a, b, tol = 0.6) => Math.abs(a - b) <= tol;
const rowOf = (m, node) => m.treeRows.find((r) => r.node === node) || null;
const dbSiblings = (m) => m.treeRows.filter((r) => r.depth === 1 && r.node !== "db:dbswitch");
const groupRows = (m) => m.treeRows.filter((r) => r.depth === 2);

try {
  /* ---------- 1. 打开数据库状态（问题截图场景），浅色 1440×900 ---------- */
  await page.goto(`${entry}?bare=1&layout=after&scene=empty&theme=light&tree=open`, { waitUntil: "load" });
  await wait(420);
  check("SC-063-01 原型标题与资源为 UI-CR184-v29", (await page.title()).includes("UI-CR184-v29") && Boolean(await page.evaluate(() => window.__CR184_V29)), await page.title());
  const open = await getMetrics();
  const dbswitch = rowOf(open, "db:dbswitch");
  const siblings = dbSiblings(open);
  const groups = groupRows(open);
  check("SC-063-02 打开状态默认渲染：连接根 1 + 已打开 dbswitch 1 + 分组 5 + 未打开同级数据库，场景切换正确",
    open.treeRows.length === 1 + 1 + 5 + 35 && open.state.tree === "open" && groups.length === 5 && siblings.length === 35 && rowOf(open, "conn:mysql") !== null && siblings.every((r) => r.node.startsWith("db:")),
    { total: open.treeRows.length, siblings: siblings.length, groups: groups.length });
  check("SC-063-03 继承 v28 壳层对齐：数据源树通栏到顶、宽 264，命令条在右侧工作区上方高 44",
    open.tree.top === 0 && open.tree.left === 0 && open.tree.width === 264 && open.tree.bottom === open.statusBar.top && open.ribbon.left === open.tree.right && open.ribbon.top === 0 && open.ribbon.height === 44 && open.ribbon.right === open.root.right && open.tabStrip.top === open.ribbon.bottom && open.statusBar.height === 26,
    { tree: open.tree, ribbon: open.ribbon, tabStripTop: open.tabStrip.top, statusTop: open.statusBar.top });
  check("SC-063-04 已打开 dbswitch 行：箭头可见（向下）、aria-expanded=true、打开态图标亮起",
    dbswitch && dbswitch.depth === 1 && dbswitch.level === 2 && dbswitch.expanded === "true" && dbswitch.arrowKind === "open" && dbswitch.arrowVisibility === "visible" && dbswitch.labelText === "dbswitch",
    dbswitch);
  check("SC-063-05 已打开数据库与全部未打开同级数据库共享同一列：图标 left=38、标签 left=64、行高 24",
    dbswitch && near(dbswitch.icon.left, 38) && near(dbswitch.label.left, 64) && near(dbswitch.row.height, 24) &&
      siblings.every((r) => near(r.icon.left, 38) && near(r.label.left, 64) && near(r.row.height, 24)),
    { dbswitch: { icon: dbswitch?.icon.left, label: dbswitch?.label.left, rowH: dbswitch?.row.height }, siblingSample: siblings[0] && { icon: siblings[0].icon.left, label: siblings[0].label.left, rowH: siblings[0].row.height }, siblingIconsUnique: [...new Set(siblings.map((r) => r.icon.left))], siblingLabelsUnique: [...new Set(siblings.map((r) => r.label.left))] });
  check("SC-063-06 未打开数据库箭头占位保留 16px 槽且隐藏：不可见、宽 16、高 16、padding=0，不被宿主通用 .empty 规则撑大",
    siblings.every((r) => r.arrowKind === "placeholder" && r.arrowVisibility === "hidden" && r.arrow && near(r.arrow.width, 16) && near(r.arrow.height, 16) && near(r.arrow.left, 22) && r.arrowPadding === "0px"),
    { sample: siblings[0] && { arrowKind: siblings[0].arrowKind, visibility: siblings[0].arrowVisibility, arrow: siblings[0].arrow, padding: siblings[0].arrowPadding }, widths: [...new Set(siblings.map((r) => r.arrow && r.arrow.width))] });
  check("SC-063-07 打开数据库的 5 个子分组相对数据库行精确缩进一级（+14px）：箭头 left=36、图标 left=52、标签 left=78",
    groups.length === 5 && groups.map((r) => r.labelText).join("|") === "表|视图|函数|查询|备份" &&
      groups.every((r) => near(r.arrow.left, 36) && near(r.arrow.width, 16) && near(r.icon.left, 52) && near(r.label.left, 78) && near(r.row.height, 24) && r.arrowKind === "collapsed" && r.arrowVisibility === "visible"),
    groups.map((r) => ({ label: r.labelText, arrow: r.arrow?.left, icon: r.icon.left, text: r.label.left, kind: r.arrowKind, vis: r.arrowVisibility })));
  check("SC-063-08 三列互不混淆：子分组图标列(52)不等于同级数据库图标列(38)，子分组标签列(78)不等于同级数据库标签列(64)",
    near(groups[0].icon.left - dbswitch.icon.left, 14) && near(groups[0].label.left - dbswitch.label.left, 14) && !near(groups[0].icon.left, siblings[0].icon.left) && !near(groups[0].label.left, siblings[0].label.left),
    { groupIcon: groups[0].icon.left, dbIcon: dbswitch.icon.left, siblingIcon: siblings[0].icon.left, groupLabel: groups[0].label.left, dbLabel: dbswitch.label.left, siblingLabel: siblings[0].label.left });
  check("SC-063-09 树无横向溢出：所有可见行右缘不超过 264，树容器 scrollWidth=clientWidth，长库名省略号截断",
    open.treeOverflowX.scrollWidth === open.treeOverflowX.clientWidth && open.treeRows.every((r) => r.row.right <= 264.5 && r.label.right <= 264.5) && siblings.some((r) => r.labelText.includes("…") && r.label.right <= 264.5),
    { overflow: open.treeOverflowX, maxRowRight: Math.max(...open.treeRows.map((r) => r.row.right)), maxLabelRight: Math.max(...open.treeRows.map((r) => r.label.right)) });
  await shot("bug063-01-open-1440-light");

  /* ---------- 2. 数据库未打开状态：所有数据库行同列 ---------- */
  await setState({ tree: "closed" });
  const closed = await getMetrics();
  const closedDb = rowOf(closed, "closed-db:dbswitch");
  const closedTotal = closed.treeRows.length;
  check("SC-063-10 未打开状态：仅连接根 + 36 个数据库行可见，无子分组行",
    closed.state.tree === "closed" && closedTotal === 37 && groupRows(closed).length === 0 && closed.treeRows.filter((r) => r.depth === 1).length === 36 && rowOf(closed, "db:dbswitch") === null,
    { total: closedTotal, groups: groupRows(closed).length });
  check("SC-063-11 未打开状态所有数据库行（含 dbswitch）共享同一列：箭头占位 left=22 宽 16、图标 left=38、标签 left=64",
    closedDb && closedDb.arrowKind === "placeholder" && closedDb.arrowVisibility === "hidden" && near(closedDb.arrow.left, 22) && near(closedDb.arrow.width, 16) && closedDb.arrowPadding === "0px" &&
      closed.treeRows.filter((r) => r.depth === 1).every((r) => near(r.icon.left, 38) && near(r.label.left, 64) && near(r.row.height, 24)),
    { dbswitch: closedDb && { arrow: closedDb.arrow, icon: closedDb.icon.left, label: closedDb.label.left, padding: closedDb.arrowPadding }, icons: [...new Set(closed.treeRows.filter((r) => r.depth === 1).map((r) => r.icon.left))] });
  check("SC-063-12 未打开状态占位箭头布局方式正常（横向、无 gap、无 padding），与宿主空态块（纵向 40px 16px 内边距）不混用",
    closedDb && closedDb.arrowPadding === "0px" && closedDb.arrow && near(closedDb.arrow.width, 16) && near(closedDb.arrow.left, 22),
    closedDb && { padding: closedDb.arrowPadding, arrow: closedDb.arrow });
  await shot("bug063-02-closed-1440-light");

  /* ---------- 3. 深色主题 ---------- */
  await setState({ tree: "open", theme: "light" });
  const lightColors = await page.evaluate(() => ({
    sidebar: getComputedStyle(document.querySelector(".dbkit-root .sidebar")).backgroundColor,
    label: getComputedStyle(document.querySelector('.tree-node[data-node="db:dbswitch"] .tree-label')).color,
  }));
  await setState({ theme: "dark" });
  const dark = await getMetrics();
  const darkColors = await page.evaluate(() => ({
    theme: document.documentElement.dataset.theme,
    sidebar: getComputedStyle(document.querySelector(".dbkit-root .sidebar")).backgroundColor,
    label: getComputedStyle(document.querySelector('.tree-node[data-node="db:dbswitch"] .tree-label')).color,
    icon: getComputedStyle(document.querySelector('.tree-node[data-node="db:dbswitch"] .tree-icon')).color,
  }));
  const darkDb = rowOf(dark, "db:dbswitch");
  const darkSiblings = dbSiblings(dark);
  const darkGroups = groupRows(dark);
  check("SC-063-13 深色主题：数据源树/标签切换深色令牌，展开状态列对齐不变（db 38/64，子分组 52/78）",
    darkColors.theme === "dark" && darkColors.sidebar !== lightColors.sidebar && darkColors.label !== lightColors.label &&
      darkDb && near(darkDb.icon.left, 38) && near(darkDb.label.left, 64) && darkSiblings.every((r) => near(r.icon.left, 38) && near(r.label.left, 64)) && darkGroups.every((r) => near(r.icon.left, 52) && near(r.label.left, 78)),
    { lightColors, darkColors, db: darkDb && { icon: darkDb.icon.left, label: darkDb.label.left } });
  await shot("bug063-03-open-1440-dark");
  await setState({ theme: "light" });

  /* ---------- 4. 查询工作区 + 信息栏（继承壳层状态） ---------- */
  await setState({ scene: "query" });
  const query = await getMetrics();
  check("SC-063-14 查询工作区 + 信息栏：信息栏宽 292 位于命令条下方右侧，主区/标签条止于信息栏左缘，数据源树列对齐不变",
    query.infoPanel !== null && query.infoPanel.width === 292 && query.infoPanel.top === query.ribbon.bottom && query.infoPanel.right === query.root.right && query.mainPanel.right === query.infoPanel.left && query.tabStrip.right === query.mainPanel.right &&
      query.ribbon.left === query.tree.right && query.tree.top === 0 && near(rowOf(query, "db:dbswitch").icon.left, 38) && near(groupRows(query)[0].icon.left, 52),
    { infoPanel: query.infoPanel, mainRight: query.mainPanel.right, tabRight: query.tabStrip.right });
  await shot("bug063-04-open-query-info-1440-light");
  await setState({ scene: "empty" });

  /* ---------- 5. UI-SCROLL-001：数据源树纵向滚动（本次改动区域） ---------- */
  const treeBefore = await getMetrics();
  check("SC-063-15 数据源树存在纵向溢出且初始滑块隐藏（无活动类、无滚动位移）",
    treeBefore.overflow.tree.scrollHeight > treeBefore.overflow.tree.clientHeight && treeBefore.overflow.tree.active === false && treeBefore.overflow.tree.scrollTop === 0,
    treeBefore.overflow.tree);
  await page.evaluate(() => { const el = document.getElementById("treeScroll"); el.scrollTop = 144; });
  await wait(80);
  const treeScrolling = await getMetrics();
  check("SC-063-16 实际滚动仅目标树容器显示滑块，滚动位移生效，树宽/壳层位置不变",
    treeScrolling.overflow.tree.active === true && treeScrolling.overflow.tree.scrollTop === 144 && treeScrolling.tree.width === treeBefore.tree.width && treeScrolling.ribbon.left === treeBefore.ribbon.left && treeScrolling.mainPanel.left === treeBefore.mainPanel.left,
    { tree: treeScrolling.overflow.tree, ribbonActive: treeScrolling.overflow.ribbon.active });
  await shot("bug063-05-tree-scrolling-active");
  await wait(380);
  await page.evaluate(() => { const el = document.getElementById("treeScroll"); el.scrollTop = el.scrollHeight; });
  await wait(420);
  const treeContinuous = await getMetrics();
  check("SC-063-17 连续滚动保持显示：第二次滚动后 420ms（距首次超过 700ms）仍 active",
    treeContinuous.overflow.tree.active === true && treeContinuous.overflow.tree.scrollTop > treeScrolling.overflow.tree.scrollTop,
    { first: treeScrolling.overflow.tree, continuous: treeContinuous.overflow.tree });
  await wait(760);
  const treeStopped = await getMetrics();
  check("SC-063-18 停止滚动 700ms 后隐藏：滚动位置保留、布局不变、滚动后回到顶部行仍对齐",
    treeStopped.overflow.tree.active === false && treeStopped.overflow.tree.scrollTop === treeContinuous.overflow.tree.scrollTop && treeStopped.tree.width === treeBefore.tree.width && treeStopped.mainPanel.left === treeBefore.mainPanel.left,
    { tree: treeStopped.overflow.tree, ribbonActive: treeStopped.overflow.ribbon.active });
  await page.evaluate(() => { document.getElementById("treeScroll").scrollTop = 0; });
  await wait(760);

  /* ---------- 6. 1100×700 窄屏：列对齐与壳层对齐保持 ---------- */
  await page.setViewportSize({ width: 1100, height: 700 });
  await setState({ layout: "after", scene: "empty", theme: "light", tree: "open" }, 320);
  const narrow = await getMetrics();
  check("SC-063-19 1100×700 窄屏：树宽 264、展开列对齐不变（db 38/64，子分组 52/78），命令条左缘=树右缘、主区 top=命令条底",
    narrow.tree.width === 264 && narrow.ribbon.left === 264 && narrow.ribbon.right === narrow.root.right && narrow.mainPanel.top === narrow.ribbon.bottom && narrow.statusBar.top === narrow.tree.bottom &&
      near(rowOf(narrow, "db:dbswitch").icon.left, 38) && near(rowOf(narrow, "db:dbswitch").label.left, 64) && groupRows(narrow).every((r) => near(r.icon.left, 52) && near(r.label.left, 78)),
    { tree: narrow.tree, ribbon: narrow.ribbon, db: rowOf(narrow, "db:dbswitch") && { icon: rowOf(narrow, "db:dbswitch").icon.left, label: rowOf(narrow, "db:dbswitch").label.left } });
  await shot("bug063-06-open-narrow-1100");
  await page.setViewportSize({ width: 1440, height: 900 });
  await wait(200);

  /* ---------- 7. 设计预览控制条（非 bare 模式） ---------- */
  await page.goto(`${entry}?layout=after&scene=empty&theme=light&tree=open`, { waitUntil: "load" });
  await wait(360);
  check("SC-063-20 设计预览控制条可见，默认选中 调整后/空工作区/浅色/打开 dbswitch",
    (await page.locator("#designDock").isVisible()) &&
      (await page.locator('.dock-btn[data-action="layout"][data-value="after"]').getAttribute("aria-pressed")) === "true" &&
      (await page.locator('.dock-btn[data-action="tree"][data-value="open"]').getAttribute("aria-pressed")) === "true",
    null);
  await page.click('.dock-btn[data-action="tree"][data-value="closed"]');
  await wait(140);
  const dockClosed = await page.evaluate(() => ({ tree: window.__CR184_V29.state.tree, pressedClosed: document.querySelector('.dock-btn[data-action="tree"][data-value="closed"]').getAttribute("aria-pressed"), pressedOpen: document.querySelector('.dock-btn[data-action="tree"][data-value="open"]').getAttribute("aria-pressed"), groupsVisible: document.querySelectorAll("#treeOpen .tree-node").length > 0 && document.getElementById("treeOpen").getClientRects().length > 0 }));
  check("SC-063-21 点击「数据库未打开」切换为折叠状态并更新 aria-pressed，展开分组不可见",
    dockClosed.tree === "closed" && dockClosed.pressedClosed === "true" && dockClosed.pressedOpen === "false" && dockClosed.groupsVisible === false, dockClosed);
  await page.click('.dock-btn[data-action="tree"][data-value="open"]');
  await page.click('.dock-btn[data-action="theme"][data-value="dark"]');
  await page.click('.dock-btn[data-action="guides"]');
  await wait(160);
  const dockState = await page.evaluate(() => ({
    state: { ...window.__CR184_V29.state },
    guides: document.querySelectorAll("#guidesLayer .guide-tag").length,
    openVisible: document.getElementById("treeOpen").getClientRects().length > 0,
  }));
  check("SC-063-22 点击「打开 dbswitch」/深色/参考线后状态与界面同步（展开场景可见、参考线 4 条）",
    dockState.state.tree === "open" && dockState.state.theme === "dark" && dockState.state.guides === true && dockState.guides === 4 && dockState.openVisible === true, dockState);
  await page.click("#topThemeBtn");
  await wait(120);
  check("SC-063-23 顶栏主题按钮可切换回浅色", (await page.evaluate(() => document.documentElement.dataset.theme)) === "light", null);

  /* ---------- 8. 公开唯一入口路由 ---------- */
  await page.goto(`${publicEntry}?design=database-cr184&bare=1&tree=closed&theme=light`, { waitUntil: "load" });
  await wait(520);
  const routed = await page.evaluate(() => ({ url: location.href, title: document.title, hasV29: Boolean(window.__CR184_V29), tree: window.__CR184_V29 ? window.__CR184_V29.state.tree : null }));
  check("SC-063-24 公开唯一入口 ?design=database-cr184 指向当前 v29 并透传 tree 参数（tree=closed）",
    routed.url.includes("/database-cr184/v29/index.html") && routed.hasV29 && routed.title.includes("UI-CR184-v29") && routed.tree === "closed", routed);
  await page.goto(`${publicEntry}?design=database-cr184-v28&bare=1`, { waitUntil: "load" });
  await wait(520);
  const legacy = await page.evaluate(() => ({ url: location.href, title: document.title, hasCR191: Boolean(window.__CR191) }));
  check("SC-063-25 v28 旧稿保留为历史资源：?design=database-cr184-v28 仍可打开原 UI-CR184-v28 原型",
    legacy.url.includes("/database-cr184/v28/index.html") && legacy.hasCR191 && legacy.title.includes("UI-CR184-v28"), legacy);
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
console.log(`\nBUG-063 design verification: ${passed}/${results.length} passed, ${failed} failed, pageErrors=${errors.length}`);
if (failed > 0) process.exitCode = 1;
