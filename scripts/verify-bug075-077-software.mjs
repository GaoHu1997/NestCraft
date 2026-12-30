// BUG-075/076/077 正式软件隔离验证：真实 dbkit + 真实与宿主同源的 .dbkit-root/theme/base.css/scrollbar.ts + DbKitPage React 组件；
// esbuild 隔离构建、合成 IPC（不连接真实数据库、不读取用户数据）。
// 运行：node scripts/verify-bug075-077-software.mjs
import { existsSync, mkdirSync, rmSync, writeFileSync, readFileSync, statSync } from "node:fs";
import { resolve, join } from "node:path";
import { createRequire } from "node:module";
import http from "node:http";
import { pathToFileURL } from "node:url";

const require = createRequire(import.meta.url);
const esbuild = require("esbuild");
const buildDir = resolve("docs/tmp/bug075-077-software-build");
const shotDir = resolve("docs/Test/screenshots/bug075-077-software");
rmSync(buildDir, { recursive: true, force: true });
mkdirSync(buildDir, { recursive: true });
mkdirSync(shotDir, { recursive: true });

const results = [];
function check(name, condition, detail) {
  results.push({ name, ok: Boolean(condition), detail: detail === undefined ? null : detail });
  console.log(`${condition ? "PASS" : "FAIL"} ${name}${detail === undefined ? "" : ` :: ${JSON.stringify(detail)}`}`);
}
const wait = (ms) => new Promise((r) => setTimeout(r, ms));

/* ================= 1. 静态检查 ================= */
const dbIconsSrc = readFileSync(resolve("src/dbkit/ui/dbIcons.ts"), "utf8");
const dbIconKeys = [...dbIconsSrc.matchAll(/^\s{2}"([a-z0-9_]+)":/gm)].map((m) => m[1]);
const allowed = ["mysql", "oracle", "sqlserver", "tidb", "postgresql", "dameng", "kingbase"];
check("STATIC-01 dbIcons.ts 仅保留开放 7 种数据源品牌图（各 2 变体），文件约 49KB", dbIconKeys.length === 14 && allowed.every((k) => dbIconKeys.filter((x) => x === k).length === 2) && statSync(resolve("src/dbkit/ui/dbIcons.ts")).size < 100 * 1024,
  { entries: dbIconKeys.length, bytes: statSync(resolve("src/dbkit/ui/dbIcons.ts")).size, kinds: [...new Set(dbIconKeys)] });

const appTsxSrc = readFileSync(resolve("src/App.tsx"), "utf8");
check("STATIC-02 宿主 App 启动后空闲预取数据库模块（requestIdleCallback + setTimeout 回退，失败静默）",
  /requestIdleCallback\(preload, \{ timeout: 3500 \}\)/.test(appTsxSrc) && appTsxSrc.includes('import("@/dbkit-mount/DbKitPage")') && appTsxSrc.includes('import("@/dbkit/mount")') && /\.catch\(\(\) => \{\}\)/.test(appTsxSrc), null);

const dbAppSrc = readFileSync(resolve("src/dbkit/core/App.ts"), "utf8");
check("STATIC-03 App.init 并行发起只读 IPC 且后台数据源同步不阻塞挂载",
  /await Promise\.all\(\[\s*api\.getSettings\(\),\s*api\.listConnections\(\),\s*api\.listGroups\(\),\s*api\.listFavorites\(\)\.then\(/.test(dbAppSrc) && /void this\.datasourceSync\.start\(\);/.test(dbAppSrc), null);
check("STATIC-04 Ctrl+C 存在原生文本选区（锚点位于 .grid-wrap）时放行浏览器原生复制",
  dbAppSrc.includes('key === "c" && !e.shiftKey') && dbAppSrc.includes('anchorEl?.closest(".grid-wrap")') && dbAppSrc.includes("!selection.isCollapsed"), null);
check("STATIC-05 SQL 结果网格与受控结果网格均启用 textSelectable + columnNavigator",
  (dbAppSrc.match(/textSelectable: true/g) || []).length >= 1 && (dbAppSrc.match(/columnNavigator: true/g) || []).length >= 1
  && readFileSync(resolve("src/dbkit/ui/QueryResultPanel.ts"), "utf8").includes("textSelectable: true, columnNavigator: true"), null);
const pageSrc = readFileSync(resolve("src/dbkit-mount/DbKitPage.tsx"), "utf8");
check("STATIC-06 DbKitPage 挂载前显示轻量加载提示「正在加载数据源…」(role=status)", pageSrc.includes('role="status"') && pageSrc.includes("正在加载数据源…") && pageSrc.includes("setLoading(false)"), null);

// 包体对比（esbuild 生产压缩、与构建配置一致；相对比例用于回归，不代表 vite 产物哈希）
const bundle = await esbuild.build({
  entryPoints: [resolve("src/dbkit/mount.ts")], bundle: true, write: false, outdir: join(buildDir, "bundle"),
  format: "esm", target: "chrome105", minify: true, metafile: true,
  loader: { ".css": "css", ".woff": "file", ".woff2": "file", ".ttf": "file", ".png": "file", ".svg": "file" },
  define: { "process.env.NODE_ENV": '"production"' }, logLevel: "error",
});
const bundleOut = Object.entries(bundle.metafile.outputs);
const bundleJs = bundleOut.filter(([f]) => f.endsWith(".js")).reduce((sum, [, i]) => sum + i.bytes, 0);
const bundleCss = bundleOut.filter(([f]) => f.endsWith(".css")).reduce((sum, [, i]) => sum + i.bytes, 0);
check("STATIC-07 dbkit 入口包体较优化前下降（esbuild metafile：原 JS 4,276,281 B；dbIcons 输入贡献 1,001,269 B）",
  bundleJs < 3_600_000 && bundleJs > 2_500_000 && bundleCss < 300_000, { bundleJs, bundleCss, reduction: 4_276_281 - bundleJs });

/* ================= 2. 隔离 harness 构建 ================= */
const baseCss = readFileSync(resolve("src/theme/base.css"), "utf8");
void baseCss;
writeFileSync(join(buildDir, "main-harness.ts"), `
import "@/theme/tokens.css";
import "@/theme/base.css";
import { installScrollbarReveal } from "@/components/scrollbar";
import { mountDbkit } from "@/dbkit/mount";
installScrollbarReveal();
const started = performance.now();
const mountPoint = document.getElementById("dbkitMount")!;
mountDbkit(mountPoint)
  .then((handle) => { (window as any).__HANDLE__ = handle; (window as any).__MOUNT_MS__ = +(performance.now() - started).toFixed(1); (window as any).__READY__ = true; })
  .catch((error) => { (window as any).__MOUNT_ERROR__ = String(error && error.stack || error); console.error("mount failed", error); });
`, "utf8");
await esbuild.build({
  entryPoints: [join(buildDir, "main-harness.ts")], bundle: true, outdir: buildDir, format: "esm", target: "chrome105",
  loader: { ".css": "css", ".woff": "file", ".woff2": "file", ".ttf": "file", ".png": "file", ".svg": "file" },
  assetNames: "[name]", define: { "process.env.NODE_ENV": '"production"' }, logLevel: "error",
});

writeFileSync(join(buildDir, "host-harness.tsx"), `
import "./host.css";
import { createRoot } from "react-dom/client";
import { DbKitPage } from "@/dbkit-mount/DbKitPage";
createRoot(document.getElementById("host")!).render(<DbKitPage mode="manager" />);
`, "utf8");
writeFileSync(join(buildDir, "host.css"), `html,body,#host{margin:0;height:100%;width:100%;overflow:hidden}#host{display:flex;flex-direction:column}`, "utf8");
await esbuild.build({
  entryPoints: [join(buildDir, "host-harness.tsx")], bundle: true, outdir: join(buildDir, "host"), format: "esm", target: "chrome105", jsx: "automatic",
  loader: { ".css": "css", ".woff": "file", ".woff2": "file", ".ttf": "file", ".png": "file", ".svg": "file" },
  assetNames: "[name]", define: { "process.env.NODE_ENV": '"production"' }, logLevel: "error",
});

/* ---------- 合成 IPC 页面 ---------- */
const completionData = {
  orders: ["id", "order_no", "status", "owner_id", "created_at"],
  __tables__: ["orders"], __views__: [], __schemas__: ["db_a"],
  __meta__: {
    version: 1, schema: "db_a", dialect: "mysql",
    relations: { orders: { kind: "table", comment: "订单表", columns_known: true, name_parts: ["orders"] } },
    columns: { orders: { id: { type: "bigint", comment: "主键" }, order_no: { type: "varchar(32)", comment: null }, status: { type: "varchar(16)", comment: null }, owner_id: { type: "bigint", comment: null }, created_at: { type: "datetime", comment: null } } },
  },
};
const mockScript = (slow) => `<script>
const slow = ${slow ? "true" : "false"};
const settings = { font_family: "Microsoft YaHei UI", font_size: 13, grid_font_size: 13, rows_per_page: 100, query_timeout_secs: 30, theme: "light", show_system_tray: false, confirm_on_close: false, auto_complete: true, max_recent: 20, sql_font_family: "Consolas", sql_font_size: 13 };
const connections = [
  { id: "tidb-demo", name: "TiDB 生产", kind: "tidb", host: "10.0.0.8", port: 4000, user: "root", password: "", database: "", file: "", params: "", group: "", read_only: false, keep_alive: false },
  { id: "mysql-demo", name: "MySQL 本地", kind: "mysql", host: "localhost", port: 3306, user: "root", password: "", database: "", file: "", params: "", group: "", read_only: false, keep_alive: false },
  { id: "oracle-demo", name: "Oracle 示例", kind: "oracle", host: "10.0.0.9", port: 1521, user: "scott", password: "", database: "", file: "", params: "", group: "", read_only: false, keep_alive: false },
  { id: "unknown-demo", name: "未收录类型兜底", kind: "madeup", host: "10.0.0.10", port: 1234, user: "u", password: "", database: "", file: "", params: "", group: "", read_only: true, keep_alive: false }
];
const later = (value) => new Promise((resolve) => setTimeout(() => resolve(value), slow ? 150 : 0));
window.__SYNC_CALLED__ = false;
window.__PREVIEW_MOCK__ = {
  get_settings: () => later(settings),
  list_connections: () => later(connections),
  list_groups: () => later([]), list_favorites: () => later([]), list_recent: () => later([]),
  datasource_sync_get_config: () => { window.__SYNC_CALLED__ = true; return slow ? new Promise(() => {}) : null; },
  scheduler_list_jobs: () => [], list_jobs: () => [],
  ensure_connection: () => ({ ok: true, message: "", version: "8.0.11-TiDB-v7.5.0", charset: "utf8mb4" }),
  list_databases: () => [["db_a", "database"]],
  open_database: () => ({ ok: true, message: "", version: "", charset: "" }),
  completion_data: () => (${JSON.stringify(completionData)}),
  manual_transaction_status: () => ({ active: false, schema: "", owner: "", failed: false }),
  execution_capabilities: () => ({ version: 1, protocol: "native", read_only: false, arbitrary_sql: { level: "supported", reason: null }, cancel: { level: "supported", reason: null }, deadline: { level: "supported", reason: null }, manual_transaction: { level: "supported", reason: null }, safe_browse: { level: "unsupported", reason: "x" } }),
  list_tables: () => [["orders", "table"]], list_objects: () => [],
  open_path_in_explorer: () => null,
};
</script>`;
const basePage = (scripts, body, css) => `<!doctype html>
<html lang="zh-CN"><head><meta charset="utf-8"><title>BUG-075/076/077 software harness</title>
<link rel="icon" href="data:,">
${css.map((c) => `<link rel="stylesheet" href="${c}">`).join("\n")}
${scripts}</head><body>${body}</body></html>`;

writeFileSync(join(buildDir, "index.html"), basePage([mockScript(false)], `<div class="dbkit-root" id="hostRoot" style="height:100vh;width:100vw;display:flex"><div id="dbkitMount" class="dbkit-app-root"></div></div><script type="module" src="main-harness.js"></script>`, ["main-harness.css"]), "utf8");
writeFileSync(join(buildDir, "slow.html"), basePage([mockScript(true)], `<div class="dbkit-root" id="hostRoot" style="height:100vh;width:100vw;display:flex"><div id="dbkitMount" class="dbkit-app-root"></div></div><script type="module" src="main-harness.js"></script>`, ["main-harness.css"]), "utf8");

// DbKitPage 宿主页：只让 get_settings 慢 700ms（其余即时），验证挂载前的轻量加载提示。
const hostMock = `<script>
window.__PREVIEW_MOCK__ = {
  get_settings: () => new Promise((resolve) => setTimeout(() => resolve({ font_family: "Microsoft YaHei UI", font_size: 13, grid_font_size: 13, rows_per_page: 100, query_timeout_secs: 30, theme: "light", show_system_tray: false, confirm_on_close: false, auto_complete: true, max_recent: 20, sql_font_family: "Consolas", sql_font_size: 13 }), 700)),
  list_connections: () => [{ id: "tidb-demo", name: "TiDB 生产", kind: "tidb", host: "10.0.0.8", port: 4000, user: "root", password: "", database: "", file: "", params: "", group: "", read_only: false, keep_alive: false }],
  list_groups: () => [], list_favorites: () => [], list_recent: () => [],
  datasource_sync_get_config: () => null, scheduler_list_jobs: () => [], list_jobs: () => [],
  open_path_in_explorer: () => null,
};
</script>`;
writeFileSync(join(buildDir, "host", "index.html"), basePage([hostMock], `<div id="host"></div><script type="module" src="host-harness.js"></script>`, ["host-harness.css"]), "utf8");

/* ================= 3. 启动本地静态服务与浏览器 ================= */
const mime = { ".html": "text/html; charset=utf-8", ".js": "text/javascript", ".css": "text/css" };
const server = http.createServer((req, res) => {
  const name = (req.url || "/").split("?")[0].replace(/^\//, "") || "index.html";
  const file = join(buildDir, name);
  if (!file.startsWith(buildDir) || !existsSync(file)) { res.writeHead(404); res.end(); return; }
  res.writeHead(200, { "content-type": mime[name.slice(name.lastIndexOf("."))] || "application/octet-stream" });
  res.end(readFileSync(file));
});
await new Promise((r) => server.listen(0, "127.0.0.1", r));
const port = server.address().port;
const origin = `http://127.0.0.1:${port}`;

const { chromium } = await import(pathToFileURL("C:/Users/gaohu/AppData/Local/npm-cache/_npx/e41f203b7505f1fb/node_modules/playwright/index.mjs").href);
const edgePath = ["C:/Program Files (x86)/Microsoft/Edge/Application/msedge.exe", "C:/Program Files/Microsoft/Edge/Application/msedge.exe", "C:/Program Files/Google/Chrome/Application/chrome.exe"].find(existsSync);
const browser = await chromium.launch({ executablePath: edgePath, headless: true, ignoreDefaultArgs: ["--hide-scrollbars"] });
const context = await browser.newContext({ viewport: { width: 1440, height: 900 }, deviceScaleFactor: 1 });
await context.grantPermissions(["clipboard-read", "clipboard-write"], { origin }).catch(() => {});
const errors = [];
const newPage = async () => {
  const page = await context.newPage();
  page.on("pageerror", (e) => errors.push(`pageerror: ${e.message}`));
  page.on("console", (m) => { if (m.type() === "error") errors.push(`console: ${m.text()}`); });
  return page;
};
const shot = async (page, name) => { await page.screenshot({ path: join(shotDir, `${name}.png`), fullPage: false }); };

try {
  /* ================= 4. BUG-075：并行初始化 / 非阻塞同步 / 加载提示 / 图标 ================= */
  const slowPage = await newPage();
  await slowPage.goto(`${origin}/slow.html`, { waitUntil: "load" });
  await slowPage.waitForFunction("window.__READY__ || window.__MOUNT_ERROR__", null, { timeout: 30000 });
  const slow = await slowPage.evaluate(() => ({ ready: Boolean(window.__READY__), error: window.__MOUNT_ERROR__ || null, mountMs: window.__MOUNT_MS__, syncCalled: window.__SYNC_CALLED__, cards: document.querySelectorAll(".source-card").length }));
  // 5 个只读 IPC 各延迟 150ms：串行至少 750ms；并行 + 非阻塞同步应明显更短，且同步配置悬空不阻塞挂载。
  check("BUG075-01 只读 IPC 并行发起且后台同步不阻塞挂载：5×150ms 延迟下挂载 < 600ms，同步配置已请求但挂起未阻塞，卡片已就绪",
    slow.ready && slow.error === null && slow.mountMs !== undefined && slow.mountMs < 600 && slow.syncCalled === true && slow.cards === 4, slow);
  await slowPage.close();

  const page = await newPage();
  await page.goto(`${origin}/index.html`, { waitUntil: "load" });
  await page.waitForFunction("window.__READY__ || window.__MOUNT_ERROR__", null, { timeout: 30000 });
  const mountError = await page.evaluate("window.__MOUNT_ERROR__ || null");
  check("BUG075-02 真实 dbkit 挂载成功（合成 IPC，零页面异常入口）", mountError === null, { mountError });
  const icons = await page.evaluate(() => {
    const cardIcons = [...document.querySelectorAll(".source-card")].map((c) => {
      const icon = c.querySelector(".source-card-icon");
      return { id: c.dataset.connectionId, html: icon ? icon.innerHTML : "", svg: icon ? icon.querySelectorAll("svg").length : 0 };
    });
    return { cardIcons };
  });
  const iconById = Object.fromEntries(icons.cardIcons.map((c) => [c.id, c]));
  check("BUG075-03 7 种开放数据源的卡片品牌图正常渲染（tidb/mysql/oracle 含 SVG，未出现空图标）",
    ["tidb-demo", "mysql-demo", "oracle-demo"].every((id) => iconById[id]?.svg >= 1 && iconById[id]?.html.length > 50), icons.cardIcons.map((c) => ({ id: c.id, svg: c.svg, html: c.html.length })));
  check("BUG075-04 未收录/未知类型仍走兜底图标（非空，不抛错）", iconById["unknown-demo"]?.svg >= 1 && iconById["unknown-demo"]?.html.length > 20, iconById["unknown-demo"] && { html: iconById["unknown-demo"].html.slice(0, 80), svg: iconById["unknown-demo"].svg });
  await shot(page, "b074-01-manager-cards-light");

  const hostPage = await newPage();
  const hostStarted = Date.now();
  await hostPage.goto(`${origin}/host/index.html`, { waitUntil: "domcontentloaded" });
  await hostPage.waitForSelector(".dbkit-loading", { timeout: 5000 });
  const loadingState = await hostPage.evaluate(() => { const el = document.querySelector(".dbkit-loading"); return { text: el?.textContent || "", role: el?.getAttribute("role") || "", visible: !!el?.getClientRects().length, cards: [...document.querySelectorAll(".source-card")].filter((c) => c.getClientRects().length > 0).length }; });
  await shot(hostPage, "b074-02-manager-loading");
  await hostPage.waitForSelector(".source-card", { timeout: 15000 });
  const loadedState = await hostPage.evaluate(() => ({ loadingCount: document.querySelectorAll(".dbkit-loading").length, cards: [...document.querySelectorAll(".source-card")].filter((c) => c.getClientRects().length > 0).length }));
  const hostElapsed = Date.now() - hostStarted;
  check("BUG075-05 DbKitPage 首次加载（get_settings 延迟 700ms）：挂载前显示「正在加载数据源…」(role=status)、卡片未出现；挂载完成后提示移除并显示卡片",
    loadingState.visible && loadingState.text === "正在加载数据源…" && loadingState.role === "status" && loadingState.cards === 0 && loadedState.loadingCount === 0 && loadedState.cards === 1 && hostElapsed >= 600,
    { loadingState, loadedState, hostElapsed });
  await shot(hostPage, "b074-03-manager-loaded");
  await hostPage.close();

  /* ================= 5. BUG-076：结果网格选字复制 / 列导航 / 滚动三态 / 键盘 ================= */
  const setup = await page.evaluate(async () => {
    const app = window.__APP__;
    app.enterSource("tidb-demo");
    await app.openQueryTab("tidb-demo", "SELECT * FROM orders", "db_a", false);
    const tab = app.activeTab;
    const view = app.views.get(tab.id);
    const columns = Array.from({ length: 30 }, (_, i) => ({ name: `field_${String(i + 1).padStart(2, "0")}`, type: "varchar" }));
    const rows = Array.from({ length: 6 }, (_, r) => columns.map((_, c) => `value-${r + 1}-${c + 1}`));
    view.resultBody.style.display = "flex";
    view.resultBody.style.height = "420px";
    view.grid.el.style.display = "";
    view.grid.setData({ columns, rows, readOnly: true, skipNull: false, lined: true, textSelectable: true, columnNavigator: true });
    await new Promise((r) => requestAnimationFrame(() => requestAnimationFrame(r)));
    window.__VIEW__ = view;
    return true;
  });
  check("BUG076-01 真实查询页结果网格已装载 30 列合成结果", setup === true, null);
  await wait(200);
  const gridState = () => page.evaluate(() => {
    const view = window.__VIEW__;
    const scroll = view.grid.el.querySelector(".grid-scroll");
    const nav = view.grid.el.querySelector(".grid-col-nav");
    const headers = [...view.grid.el.querySelectorAll(".grid-table thead th[data-col]")];
    const range = view.grid.el.querySelector(".grid-col-nav-range");
    const prev = view.grid.el.querySelector('.grid-col-nav button[aria-label="向左滚动结果列"]');
    const next = view.grid.el.querySelector('.grid-col-nav button[aria-label="向右滚动结果列"]');
    const viewRect = scroll.getBoundingClientRect();
    // 与列导航同一口径：避让粘性行号列后的实际可见列。
    const rowHeader = view.grid.el.querySelector(".grid-table thead .grid-row-header");
    const leftEdge = viewRect.left + (rowHeader ? rowHeader.getBoundingClientRect().width : 0);
    const visible = headers.map((th, i) => ({ i: i + 1, r: th.getBoundingClientRect() })).filter(({ r }) => r.right > leftEdge + 1 && r.left < viewRect.right - 1).map((x) => x.i);
    return {
      navHidden: nav.hidden, navVisible: !!nav.getClientRects().length, range: range.textContent,
      prevDisabled: prev.disabled, nextDisabled: next.disabled, scrollLeft: Math.round(scroll.scrollLeft), maxScroll: Math.round(scroll.scrollWidth - scroll.clientWidth),
      clientWidth: scroll.clientWidth, scrollWidth: scroll.scrollWidth, visibleFirst: visible[0] || 0, visibleLast: visible[visible.length - 1] || 0, totalHeaders: headers.length,
      gridWrapHeight: Math.round(view.grid.el.getBoundingClientRect().height), scrollHeightBox: Math.round(scroll.getBoundingClientRect().height),
    };
  });
  const nav0 = await gridState();
  check("BUG076-02 30 列溢出：结果区显示常驻列导航，范围文字为可见列/总列数，最左禁用左移、右移可用",
    nav0.navVisible && !nav0.navHidden && nav0.totalHeaders === 30 && nav0.scrollWidth > nav0.clientWidth && nav0.prevDisabled === true && nav0.nextDisabled === false && nav0.range === `列 ${nav0.visibleFirst}–${nav0.visibleLast} / 共 30 列`,
    nav0);
  const styleInfo = await page.evaluate(() => {
    const view = window.__VIEW__;
    const td = view.grid.el.querySelector(".grid-table tbody td[data-col]");
    const th = view.grid.el.querySelector(".grid-table thead th[data-col]");
    const rowHeader = view.grid.el.querySelector(".grid-table tbody td.grid-row-header");
    return { wrapClass: view.grid.el.className, tdSelect: getComputedStyle(td).userSelect, thSelect: getComputedStyle(th).userSelect, rowHeaderSelect: rowHeader ? getComputedStyle(rowHeader).userSelect : "none", tdCursor: getComputedStyle(td).cursor };
  });
  check("BUG076-03 仅结果网格正文 td 可选文字（user-select:text），表头与行号列保持不可选",
    styleInfo.wrapClass.includes("grid-text-selectable") && styleInfo.tdSelect === "text" && styleInfo.thSelect === "none" && styleInfo.rowHeaderSelect === "none",
    styleInfo);
  await shot(page, "b075-01-result-nav-start");

  // 点击列导航右移/左移与边界
  await page.locator('.grid-col-nav button[aria-label="向右滚动结果列"]').click();
  await wait(180);
  const nav1 = await gridState();
  check("BUG076-04 点击列导航右移：横向滚动发生、范围文字同步更新、左移变为可用",
    nav1.scrollLeft > nav0.scrollLeft && nav1.prevDisabled === false && nav1.visibleFirst > nav0.visibleFirst && nav1.range === `列 ${nav1.visibleFirst}–${nav1.visibleLast} / 共 30 列`,
    { before: nav0.scrollLeft, after: nav1 });
  let guard = 0;
  while (!(await gridState()).nextDisabled && guard++ < 20) { await page.locator('.grid-col-nav button[aria-label="向右滚动结果列"]').click(); await wait(90); }
  const navEnd = await gridState();
  check("BUG076-05 连续右移到底：右移禁用、末列 30 可见、左移可用",
    navEnd.nextDisabled === true && navEnd.visibleLast === 30 && navEnd.prevDisabled === false && navEnd.scrollLeft >= navEnd.maxScroll - 1, navEnd);
  await shot(page, "b075-02-result-nav-end");
  await page.locator('.grid-col-nav button[aria-label="向左滚动结果列"]').click();
  await wait(180);
  const navBack = await gridState();
  check("BUG076-06 点击列导航左移：scrollLeft 回退、范围文字随之变化", navBack.scrollLeft < navEnd.scrollLeft && navBack.visibleLast < navEnd.visibleLast, { end: navEnd.scrollLeft, back: navBack.scrollLeft });
  guard = 0;
  while (!(await gridState()).prevDisabled && guard++ < 20) { await page.locator('.grid-col-nav button[aria-label="向左滚动结果列"]').click(); await wait(90); }
  const navStart = await gridState();
  check("BUG076-07 连续左移回起点：左移禁用、scrollLeft=0、第 1 列可见", navStart.scrollLeft === 0 && navStart.prevDisabled === true && navStart.visibleFirst === 1, navStart);

  // 鼠标拖选单元格文字 + Ctrl+C 原生复制
  await page.evaluate(() => { const app = window.__APP__; app.views.get(app.activeTab.id); window.__VIEW__; window.getSelection()?.removeAllRanges(); });
  const cell = page.locator('.grid-table tbody td[data-col="1"]').first();
  const cellBox = await cell.boundingBox();
  await page.mouse.move(cellBox.x + 3, cellBox.y + cellBox.height / 2);
  await page.mouse.down();
  await page.mouse.move(cellBox.x + Math.min(cellBox.width - 4, 52), cellBox.y + cellBox.height / 2, { steps: 10 });
  await page.mouse.up();
  const selection = await page.evaluate(() => { const s = window.getSelection(); const grid = document.querySelector(".grid-wrap"); return { text: String(s || ""), inGrid: !!s && s.rangeCount > 0 && !!s.anchorNode && !!grid && grid.contains(s.anchorNode) }; });
  check("BUG076-08 鼠标在结果正文单元格内拖选：产生非空原生选区（锚点在结果网格内），选区为单元格部分/全部文本",
    selection.inGrid && selection.text.length > 0 && selection.text.replace(/\s+/g, "").length > 0 && "value-1-2".includes(selection.text.trim()) && !selection.text.includes("\t"),
    selection);
  await shot(page, "b075-03-cell-text-selection");
  await page.keyboard.press("Control+C");
  await wait(200);
  const clipAfterSelection = await page.evaluate(() => navigator.clipboard.readText().catch((e) => "READ_FAIL:" + String(e)));
  check("BUG076-09 存在原生文本选区时按 Ctrl+C：剪贴板等于选区文本本身（不是整行 TSV、不含制表符）",
    typeof clipAfterSelection === "string" && clipAfterSelection.length > 0 && clipAfterSelection === selection.text && !clipAfterSelection.includes("\t"),
    { selection: selection.text, clip: clipAfterSelection });

  // 无选区 Ctrl+C：保持既有整行 TSV 网格复制
  await cell.click();
  await wait(120);
  const collapsed = await page.evaluate(() => ({ text: String(window.getSelection() || ""), selectedRows: [...(window.__VIEW__.grid.getOptions().selectedRows || [])] }));
  await page.keyboard.press("Control+C");
  await wait(220);
  const clipAfterRow = await page.evaluate(() => navigator.clipboard.readText().catch((e) => "READ_FAIL:" + String(e)));
  check("BUG076-10 网格内无文本选区时按 Ctrl+C：保持既有应用级复制（整行 TSV，含列名与各行字段），不回归",
    collapsed.text === "" && typeof clipAfterRow === "string" && clipAfterRow.includes("field_01\tfield_02") && clipAfterRow.includes("value-1-2"),
    { collapsed, clipHead: String(clipAfterRow).slice(0, 80) });

  // 右键复制菜单保持可用（复制单元格）
  await page.locator('.grid-table tbody td[data-col="1"]').first().click({ button: "right" });
  await wait(200);
  const menuInfo = await page.evaluate(() => {
    const menu = [...document.querySelectorAll(".menu-popup")].find((m) => m.getClientRects().length > 0);
    return { open: !!menu, entries: menu ? [...menu.querySelectorAll(".menu-entry")].map((e) => ({ text: e.textContent.replace(/\s+/g, " ").trim(), disabled: e.classList.contains("disabled") || e.disabled === true })) : [] };
  });
  const copyCellEntry = menuInfo.entries.find((e) => e.text.includes("复制单元格"));
  check("BUG076-11 右键菜单存在且包含复制相关项（复制/复制行/复制单元格等），复制项未被合并或移除",
    menuInfo.open && menuInfo.entries.some((e) => e.text.startsWith("复制")) && !!copyCellEntry && copyCellEntry.disabled === false,
    menuInfo.entries.map((e) => e.text).slice(0, 10));
  await shot(page, "b075-04-context-menu");
  const copyEntryLoc = page.locator(".menu-popup .menu-entry", { hasText: "复制单元格" }).first();
  if (copyCellEntry) {
    await copyEntryLoc.click();
    await wait(250);
    const clipAfterMenu = await page.evaluate(() => navigator.clipboard.readText().catch((e) => "READ_FAIL:" + String(e)));
    check("BUG076-12 点击右键菜单「复制单元格」：剪贴板得到单元格值，右键复制功能保持",
      clipAfterMenu === "value-1-2", { clip: clipAfterMenu });
  } else {
    check("BUG076-12 点击右键菜单「复制单元格」：剪贴板得到单元格值，右键复制功能保持", false, "menu entry missing");
  }

  // UI-SCROLL-001 动态三态（结果区滚动条仅实际滚动时显示，700ms 后隐藏，宽度不变）
  await page.evaluate(() => { window.__VIEW__.grid.el.querySelector(".grid-scroll").scrollLeft = 0; });
  await wait(900);
  const sbRest = await page.evaluate(() => { const s = window.__VIEW__.grid.el.querySelector(".grid-scroll"); return { active: s.classList.contains("scrollbar-active"), clientWidth: s.clientWidth, color: getComputedStyle(s).scrollbarColor }; });
  await shot(page, "b075-05-scroll-rest");
  await page.evaluate(() => { window.__VIEW__.grid.el.querySelector(".grid-scroll").scrollLeft = 160; });
  await wait(120);
  const sbScrolling = await page.evaluate(() => { const s = window.__VIEW__.grid.el.querySelector(".grid-scroll"); return { active: s.classList.contains("scrollbar-active"), clientWidth: s.clientWidth, color: getComputedStyle(s).scrollbarColor }; });
  await shot(page, "b075-06-scroll-active");
  await page.evaluate(() => { window.__VIEW__.grid.el.querySelector(".grid-scroll").scrollLeft = 260; });
  await wait(320);
  const sbContinue = await page.evaluate(() => { const s = window.__VIEW__.grid.el.querySelector(".grid-scroll"); return { active: s.classList.contains("scrollbar-active"), clientWidth: s.clientWidth }; });
  await wait(820);
  const sbHidden = await page.evaluate(() => { const s = window.__VIEW__.grid.el.querySelector(".grid-scroll"); return { active: s.classList.contains("scrollbar-active"), clientWidth: s.clientWidth }; });
  await shot(page, "b075-07-scroll-hidden");
  check("BUG076-13 UI-SCROLL-001 动态三态：静止透明无活动类 → 实际滚动显示活动色 → 连续滚动保持 → 停止 700ms 后隐藏；clientWidth 不变",
    sbRest.active === false && sbRest.color === "rgba(0, 0, 0, 0) rgba(0, 0, 0, 0)" && sbScrolling.active === true && sbScrolling.color !== sbRest.color && sbScrolling.color.startsWith("rgb(") && sbContinue.active === true && sbHidden.active === false
    && sbRest.clientWidth === sbScrolling.clientWidth && sbScrolling.clientWidth === sbContinue.clientWidth && sbContinue.clientWidth === sbHidden.clientWidth,
    { sbRest, sbScrolling, sbContinue, sbHidden });

  // 键盘方向键：焦点移到右侧不可见列时横向滚入视野
  await page.evaluate(() => { const s = window.__VIEW__.grid.el.querySelector(".grid-scroll"); s.scrollLeft = 0; });
  await wait(120);
  await page.locator('.grid-table tbody td[data-col="0"]').first().click();
  await wait(120);
  for (let i = 0; i < 12; i++) { await page.keyboard.press("ArrowRight"); await wait(40); }
  await wait(180);
  const kbd = await page.evaluate(() => {
    const view = window.__VIEW__;
    const scroll = view.grid.el.querySelector(".grid-scroll");
    const focused = view.grid.focusedCell;
    const th = focused ? view.grid.el.querySelector(`.grid-table thead th[data-col="${focused.col}"]`) : null;
    const vr = scroll.getBoundingClientRect(), tr = th ? th.getBoundingClientRect() : null;
    return { focused, scrollLeft: Math.round(scroll.scrollLeft), inView: !!tr && tr.left >= vr.left - 1 && tr.right <= vr.right + 1 };
  });
  check("BUG076-14 键盘方向键把焦点移到右侧当前不可见的列：网格横向滚动使目标列进入可见区",
    kbd.focused && kbd.focused.col === 12 && kbd.scrollLeft > 0 && kbd.inView === true, kbd);

  // 少量列不溢出：列导航隐藏且不占行高
  const few = await page.evaluate(async () => {
    const view = window.__VIEW__;
    const withNav = view.grid.el.getBoundingClientRect().height;
    const columns = [{ name: "id", type: "varchar" }, { name: "name", type: "varchar" }, { name: "memo", type: "varchar" }];
    view.grid.setData({ columns, rows: [["1", "alpha", "x"], ["2", "beta", "y"]], readOnly: true, textSelectable: true, columnNavigator: true });
    await new Promise((r) => requestAnimationFrame(() => requestAnimationFrame(r)));
    const nav = view.grid.el.querySelector(".grid-col-nav");
    const scroll = view.grid.el.querySelector(".grid-scroll");
    return { navHidden: nav.hidden, navDisplay: getComputedStyle(nav).display, navHeight: nav.getBoundingClientRect().height, navVisible: !!nav.getClientRects().length, scrollWidth: scroll.scrollWidth, clientWidth: scroll.clientWidth, wrapHeightSame: view.grid.el.getBoundingClientRect().height === withNav };
  });
  check("BUG076-15 列未溢出（3 列）时列导航隐藏不占位：nav.hidden=true/display:none/高度 0，网格高度不减少",
    few.navHidden === true && few.navDisplay === "none" && few.navHeight === 0 && few.navVisible === false && few.scrollWidth <= few.clientWidth + 1 && few.wrapHeightSame === true, few);

  /* ================= 6. BUG-077：TiDB 连接下 SQL 编辑器自动补全 ================= */
  await page.evaluate(async () => {
    const app = window.__APP__;
    const view = window.__VIEW__;
    // 切到全新空白查询编辑器，等待补全元数据加载完成（真实 completion_data 合成数据）。
    await app.openQueryTab("tidb-demo", "", "db_a", false);
    const next = app.views.get(app.activeTab.id);
    window.__EDITOR_VIEW__ = next;
  });
  await wait(900);
  const editorContent = page.locator(".cm-content").last();
  await editorContent.click();
  const completionItems = () => page.evaluate(() => ({ open: !!document.querySelector(".cm-tooltip-autocomplete"), items: [...document.querySelectorAll(".cm-tooltip-autocomplete li")].map((li) => (li.querySelector(".cm-completionLabel")?.textContent || li.textContent || "").trim()) }));
  const replaceSql = async (text) => { await page.keyboard.press("Control+A"); await page.keyboard.type(text); await wait(320); };

  await replaceSql("SELECT * FROM orders ");
  const c1 = await completionItems();
  check("BUG077-01 TiDB 连接查询页：SELECT * FROM orders 后自动补全列表包含 ORDER BY", c1.open && c1.items.includes("ORDER BY"), c1.items);
  await page.keyboard.type("o");
  await wait(300);
  const c2 = await completionItems();
  check("BUG077-02 继续输入 o：补全列表命中 ORDER BY（不是只有表名/字段）", c2.open && c2.items.includes("ORDER BY"), c2.items);
  await shot(page, "b076-01-completion-order-by");

  await replaceSql("SELECT * FROM orders WHERE id = 1 AND o");
  const c3 = await completionItems();
  check("BUG077-03 空条件位置（WHERE ... AND o）：补全列表包含 ORDER BY", c3.open && c3.items.includes("ORDER BY"), c3.items);
  await replaceSql("SELECT * FROM orders WHERE o");
  const c4 = await completionItems();
  check("BUG077-04 WHERE 后输入 o：补全列表包含 ORDER BY（位于字段之后）", c4.open && c4.items.includes("ORDER BY"), c4.items);

  await replaceSql("SELECT * FROM orders ORDER ");
  const c5 = await completionItems();
  check("BUG077-05 输入 ORDER + 空格：补全首位提示 BY，同时保留关键字候选（含 ORDER BY）", c5.open && c5.items[0] === "BY" && c5.items.includes("ORDER BY"), c5.items.slice(0, 8));
  await page.keyboard.type("b");
  await wait(300);
  const c6 = await completionItems();
  check("BUG077-06 输入 ORDER b：补全命中 BY", c6.open && c6.items.includes("BY") && c6.items[0] === "BY", c6.items);
  await shot(page, "b076-02-completion-by");
  await page.keyboard.press("Enter");
  await wait(250);
  const textAfterBy = await page.evaluate(() => window.__EDITOR_VIEW__.editor.getSql());
  check("BUG077-07 接受 BY 后编辑器得到 ORDER BY", /ORDER BY\s*$/i.test(textAfterBy), textAfterBy);

  await replaceSql("SELECT status FROM orders GROUP BY status o");
  const c7 = await completionItems();
  check("BUG077-08 GROUP BY 字段后输入 o：补全列表包含 ORDER BY", c7.open && c7.items.includes("ORDER BY"), c7.items);
  await replaceSql("SELECT * FROM orders ORDER o");
  const c8 = await completionItems();
  check("BUG077-09 输入 ORDER o：补全列表包含 ORDER BY（不再只剩表名）", c8.open && c8.items.includes("ORDER BY"), c8.items);
} catch (error) {
  results.push({ name: "EXCEPTION", ok: false, detail: String(error && error.stack || error) });
  console.log("EXCEPTION", error);
}

const staticTotal = results.length;
const failed = results.filter((r) => !r.ok);
console.log(`\n${staticTotal - failed.length}/${staticTotal} passed; ${errors.length} page errors; results in docs/Test/screenshots/bug075-077-software/results.json`);
writeFileSync(join(shotDir, "results.json"), JSON.stringify({ total: staticTotal, passed: staticTotal - failed.length, failed: failed.length, pageErrors: errors, bundle: { js: bundleJs, css: bundleCss }, results }, null, 2), "utf8");
if (errors.length) console.log("PAGE ERRORS", JSON.stringify(errors, null, 2));
await browser.close();
server.close();
process.exit(failed.length || errors.length ? 1 : 0);
