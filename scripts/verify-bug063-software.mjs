// BUG-063 正式软件验证：数据源树展开数据库后的节点列对齐（真实 src/dbkit + 宿主 src/theme/base.css + 隔离 harness 合成数据）。
// 运行：node scripts/verify-bug063-software.mjs
import { existsSync, mkdirSync, rmSync, writeFileSync, copyFileSync, readFileSync } from "node:fs";
import { resolve, join, extname } from "node:path";
import { createRequire } from "node:module";
import http from "node:http";
import { pathToFileURL } from "node:url";

const require = createRequire(import.meta.url);
const esbuild = require("esbuild");
const buildDir = resolve("docs/tmp/bug063-software-build");
const shotDir = resolve("docs/Test/screenshots/bug063-software");
rmSync(buildDir, { recursive: true, force: true });
mkdirSync(buildDir, { recursive: true });
mkdirSync(shotDir, { recursive: true });

/* ---------- 静态检查：dbkit 内不再有裸 empty 修饰类（防回归） ---------- */
const sourceChecks = [];
function staticCheck(name, condition, detail) {
  sourceChecks.push({ name, ok: Boolean(condition), detail: detail === undefined ? null : detail });
  console.log(`${condition ? "PASS" : "FAIL"} ${name}${detail === undefined ? "" : ` :: ${JSON.stringify(detail)}`}`);
}
const tsFiles = ["src/dbkit/ui/TreePanel.ts", "src/dbkit/ui/TableDesigner.ts", "src/dbkit/ui/TableFilterControls.ts"];
const cssFiles = ["src/dbkit/styles/base.css", "src/dbkit/styles/table-designer.css"];
const bareAdds = [];
for (const file of tsFiles) {
  const text = readFileSync(resolve(file), "utf8");
  const re = /classList\.(?:add|toggle|remove)\("empty"|["'`]\s+empty["'`]/g;
  let m;
  while ((m = re.exec(text))) bareAdds.push(`${file}:${text.slice(0, m.index).split("\n").length}:${m[0]}`);
}
staticCheck("STATIC-01 dbkit TS 内无裸 empty 修饰类 classList/字符串拼接残留", bareAdds.length === 0, bareAdds);
const bareCss = [];
for (const file of cssFiles) {
  const text = readFileSync(resolve(file), "utf8");
  const re = /\.empty\b(?!-)/g;
  let m;
  while ((m = re.exec(text))) bareCss.push(`${file}:${text.slice(0, m.index).split("\n").length}:${m[0]}`);
}
staticCheck("STATIC-02 dbkit CSS 内无裸 .empty 选择器残留", bareCss.length === 0, bareCss);
const treeSrc = readFileSync(resolve("src/dbkit/ui/TreePanel.ts"), "utf8");
const baseSrc = readFileSync(resolve("src/dbkit/styles/base.css"), "utf8");
staticCheck("STATIC-03 树箭头占位已改为 is-empty 并与 base.css 对应选择器一致",
  (treeSrc.match(/classList\.(?:add|toggle)\("is-empty"/g) || []).length === 2 && baseSrc.includes(".dbkit-root .tree-arrow.is-empty"),
  { treeIsEmpty: (treeSrc.match(/is-empty/g) || []).length, hasCssSelector: baseSrc.includes(".dbkit-root .tree-arrow.is-empty") });
const hostEmptyRule = readFileSync(resolve("src/theme/base.css"), "utf8").includes(".empty { display: flex; flex-direction: column; align-items: center; justify-content: center; gap: 8px; color: var(--muted); padding: 40px 16px; text-align: center; }");
staticCheck("STATIC-04 宿主全局 .empty 规则保持原样未修改（本次只改 dbkit 侧）", hostEmptyRule, hostEmptyRule);

/* ---------- 构建隔离 harness（真实 dbkit + 真实宿主主题样式） ---------- */
writeFileSync(join(buildDir, "harness.ts"), `
import "@/theme/base.css";
import { installScrollbarReveal } from "@/components/scrollbar";
import { mountDbkit } from "@/dbkit/mount";
installScrollbarReveal();
const mountPoint = document.getElementById("dbkitMount");
mountDbkit(mountPoint).then((handle) => { window.__BUG063_HANDLE__ = handle; window.__BUG063_READY__ = true; })
  .catch((error) => { window.__BUG063_MOUNT_ERROR__ = String(error && error.stack || error); console.error("BUG-063 harness mount failed", error); });
`, "utf8");
await esbuild.build({
  entryPoints: [join(buildDir, "harness.ts")],
  bundle: true, outdir: buildDir, format: "esm", target: "chrome105",
  loader: { ".css": "css", ".woff": "file", ".woff2": "file", ".ttf": "file", ".png": "file", ".svg": "file" },
  assetNames: "[name]", define: { "process.env.NODE_ENV": '"development"' }, logLevel: "error",
});
mkdirSync(join(buildDir, "brand"), { recursive: true });
copyFileSync(resolve("public/brand/logo-sail.png"), join(buildDir, "brand/logo-sail.png"));

const shellCss = `
:root { --bg:#f5f6f8; --surface:#fff; --surface-3:#f2f3f5; --line:#e6e8eb; --line-strong:#d7dbe0; --ink:#1f2329; --ink-2:#4e5969; --muted:#86909c; --primary:#2b6cf6; --primary-strong:#1f5ee6; --primary-soft:#eef3ff; --font:"Segoe UI","Microsoft YaHei UI","Microsoft YaHei","PingFang SC",sans-serif; }
* { box-sizing: border-box; }
html, body { height: 100%; margin: 0; overflow: hidden; background: var(--bg); color: var(--ink); font: 13px/1.5 var(--font); }
button { font: inherit; color: inherit; }
.app { height: 100vh; width: 100vw; display: flex; flex-direction: column; overflow: hidden; background: var(--bg); }
.nc-topbar { height: 56px; min-height: 56px; flex: 0 0 56px; display: flex; align-items: center; gap: 12px; padding: 0 0 0 16px; background: var(--surface); border-bottom: 1px solid var(--line); position: relative; z-index: 30; }
.nc-brand { display: flex; align-items: center; gap: 8px; flex: 0 0 auto; width: 182px; min-width: 0; }
.brand-mark { width: 30px; height: 30px; display: grid; place-items: center; flex: 0 0 30px; }
.brand-mark img { width: 30px; height: 30px; object-fit: contain; display: block; }
.brand-copy { display: flex; flex-direction: column; line-height: 1.05; }
.brand-copy b { font-size: 15px; font-weight: 700; letter-spacing: .02em; color: var(--ink); }
.brand-copy span { font-size: 8.5px; letter-spacing: .12em; color: var(--muted); margin-top: 3px; }
.nc-top-sep { width: 1px; height: 20px; background: var(--line); flex: 0 0 1px; margin: 0 2px; }
.nc-window-tabs { display: flex; align-items: flex-end; align-self: stretch; min-width: 0; overflow: hidden; }
.nc-window-tab { height: 100%; display: inline-flex; align-items: center; gap: 6px; padding: 0 12px 0 14px; position: relative; color: var(--ink-2); font-size: 13px; white-space: nowrap; flex: 0 0 auto; }
.nc-window-tab + .nc-window-tab::before { content: ""; position: absolute; left: 0; top: 18px; bottom: 18px; width: 1px; background: var(--line-strong); }
.nc-window-tab.active { color: var(--primary); font-weight: 600; }
.nc-window-tab.active::after { content: ""; position: absolute; left: 10px; right: 10px; bottom: 0; height: 2px; border-radius: 2px; background: var(--primary); }
.nc-window-tab .tab-x { color: var(--muted); font-size: 12px; }
.nc-window-drag { flex: 1 1 auto; align-self: stretch; }
.nc-topbar-actions { display: flex; align-items: center; gap: 4px; flex: 0 0 auto; padding-right: 6px; color: var(--ink-2); }
.top-ico { width: 32px; height: 32px; display: grid; place-items: center; color: var(--ink-2); font-size: 14px; opacity: .8; }
.nc-window-sep { width: 1px; height: 18px; background: var(--line); margin: 0 4px; }
.nc-window-controls { display: flex; align-items: center; gap: 2px; }
.nc-window-control { width: 36px; height: 30px; display: grid; place-items: center; color: var(--ink-2); font-size: 13px; }
.nc-body { flex: 1 1 auto; min-height: 0; display: flex; }
.nc-sidebar { width: 224px; flex: 0 0 224px; min-height: 0; background: var(--surface); border-right: 1px solid var(--line); padding: 14px 12px 12px; display: flex; flex-direction: column; gap: 2px; overflow: hidden; }
.nc-sidebar .nav-label { padding: 0 10px 8px; font-size: 11px; font-weight: 600; color: var(--muted); }
.nc-sidebar .nav-item { height: 36px; display: flex; align-items: center; gap: 10px; padding: 0 10px; border-radius: 6px; color: var(--ink-2); font-size: 13px; }
.nc-sidebar .nav-item.active { background: var(--primary-soft); color: var(--primary-strong); font-weight: 600; }
.nc-sidebar .nav-count { margin-left: auto; font-size: 11px; color: var(--muted); }
.nc-sidebar .nav-ico { width: 16px; text-align: center; font-size: 13px; opacity: .75; }
.nc-main { flex: 1 1 auto; min-width: 0; min-height: 0; display: flex; overflow: hidden; }
#dbkitRoot { flex: 1 1 auto; width: 100%; height: 100%; min-width: 0; min-height: 0; }
`;
writeFileSync(join(buildDir, "shell.css"), shellCss, "utf8");

const databases = [
  "dbswitch", "information_schema", "mysql", "navkit_accept", "navkit_ftest", "navkit_fulltest",
  "navkit_p4", "navkit_p4_func", "navkit_p4_restore", "navkit_p4_sync_dst", "navkit_p4_ui",
  "navkit_perf_1a784d0b6e_archive_snapshot", "navkit_perf_cf0398c730e", "navkit_usertest", "password_manager",
  "performance_schema", "springbatch", "sys", "trustproduct", "warehouse_archive", "warehouse_audit",
  "warehouse_ledger", "warehouse_report", "warehouse_stage", "analytics_mart", "billing_center",
  "crm_staging", "data_catalog", "ops_monitor", "report_daily", "sandbox_demo", "search_index",
  "session_store", "task_history", "user_profile", "workbench_test"
];
const mockScript = `
window.__PREVIEW_MOCK__ = (() => {
  const databases = ${JSON.stringify(databases)};
  const settings = { font_family: "Microsoft YaHei UI", font_size: 13, grid_font_size: 13, rows_per_page: 100, query_timeout_secs: 30, theme: "light", show_system_tray: false, confirm_on_close: false, auto_complete: true, max_recent: 20, sql_font_family: "Consolas", sql_font_size: 13 };
  const connection = { id: "mysql-demo", name: "MySQL", kind: "mysql", host: "localhost", port: 3306, user: "root", password: "", database: "", file: "", params: "", group: "", read_only: false, keep_alive: false };
  return {
    get_settings: () => settings,
    list_connections: () => [connection],
    list_groups: () => [], list_favorites: () => [], list_recent: () => [],
    datasource_sync_get_config: () => null, scheduler_list_jobs: () => [], list_jobs: () => [],
    ensure_connection: () => ({ ok: true, message: "连接成功（合成数据）", version: "8.0.36", charset: "utf8mb4" }),
    list_databases: () => databases.map((name) => [name, "database"]),
    open_database: () => ({ ok: true, message: "", version: "", charset: "" }),
    list_tables: () => [],
    list_objects: () => [],
    list_object_catalog: () => ({ objects: [], completeness: "complete", sections: { function: { state: "known", reason: null }, procedure: { state: "known", reason: null } }, revision: "r1", next_cursor: null }),
    list_backups: () => [],
    server_info: (args) => ({ product: "MySQL", version: "8.0.36（合成演示）", host: "localhost", port: 3306, charset: "utf8mb4", collation: "utf8mb4_0900_ai_ci", uptime: "3 天 4 小时", extra: [] }),
    get_connection_health: (args) => ({ connection_id: args && args.id, generation: "gen-1", enabled: false, resources_pending: false, interval_secs: 30, timeout_secs: 5, state: "unknown", next_due_in_ms: null, last_error: null, probe_skipped_reason: "disabled" }),
    check_connection_health: (args) => ({ connection_id: args && args.id, generation: "gen-1", enabled: false, resources_pending: false, interval_secs: 30, timeout_secs: 5, state: "unknown", next_due_in_ms: null, last_error: null, probe_skipped_reason: "disabled" }),
    open_path_in_explorer: () => null,
  };
})();
`;
const html = `<!doctype html>
<html lang="zh-CN">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<title>BUG-063 software harness</title>
<link rel="stylesheet" href="harness.css">
<link rel="stylesheet" href="shell.css">
</head>
<body>
<div class="app" id="app">
  <header class="nc-topbar">
    <div class="nc-brand" aria-label="栖造 NestCraft">
      <span class="brand-mark"><img src="brand/logo-sail.png" alt="栖造 Logo"></span>
      <span class="brand-copy"><b>栖造</b><span>NESTCRAFT</span></span>
    </div>
    <span class="nc-top-sep"></span>
    <nav class="nc-window-tabs" aria-label="首页与打开的对象">
      <div class="nc-window-tab home-tab active">⌂ <span class="label">首页</span></div>
      <div class="nc-window-tab object-tab">▢ <span class="label">清算</span><span class="tab-x">×</span></div>
      <div class="nc-window-tab object-tab">▢ <span class="label">IPC正向基线-202612…</span><span class="tab-x">×</span></div>
    </nav>
    <div class="nc-window-drag"></div>
    <div class="nc-topbar-actions"><span class="top-ico">⌕</span><span class="top-ico">☾</span><span class="top-ico">♧</span><span class="nc-window-sep"></span><div class="nc-window-controls"><span class="nc-window-control">─</span><span class="nc-window-control">▢</span><span class="nc-window-control">×</span></div></div>
  </header>
  <div class="nc-body">
    <aside class="nc-sidebar" aria-label="工作空间导航">
      <div class="nav-label">工作空间</div>
      <div class="nav-item"><span class="nav-ico">▦</span><span>概览</span></div>
      <div class="nav-item"><span class="nav-ico">▢</span><span>项目管理</span><span class="nav-count">18</span></div>
      <div class="nav-item"><span class="nav-ico">▤</span><span>知识库</span><span class="nav-count">3</span></div>
      <div class="nav-item"><span class="nav-ico">▥</span><span>服务器管理</span><span class="nav-count">1</span></div>
      <div class="nav-item active"><span class="nav-ico">▤</span><span>数据库管理</span></div>
    </aside>
    <main class="nc-main">
      <div class="dbkit-root" id="dbkitRoot"><div class="dbkit-app-root" id="dbkitMount"></div></div>
    </main>
  </div>
</div>
<script>${mockScript}</script>
<script type="module" src="harness.js"></script>
</body>
</html>`;
writeFileSync(join(buildDir, "index.html"), html, "utf8");

const mime = { ".html": "text/html; charset=utf-8", ".js": "text/javascript; charset=utf-8", ".css": "text/css; charset=utf-8", ".png": "image/png", ".svg": "image/svg+xml", ".json": "application/json" };
const server = http.createServer((req, res) => {
  const pathname = decodeURIComponent(new URL(req.url || "/", "http://127.0.0.1").pathname);
  if (pathname === "/favicon.ico") { res.statusCode = 204; res.end(); return; }
  const file = join(buildDir, pathname === "/" ? "index.html" : pathname.replace(/^\//, ""));
  try { res.setHeader("content-type", mime[extname(file)] || "application/octet-stream"); res.end(readFileSync(file)); }
  catch { res.statusCode = 404; res.end("not found"); }
});
await new Promise((r) => server.listen(0, "127.0.0.1", r));
const base = `http://127.0.0.1:${server.address().port}/`;
const { chromium } = await import(pathToFileURL("C:/Users/gaohu/AppData/Local/npm-cache/_npx/e41f203b7505f1fb/node_modules/playwright/index.mjs").href);
const edgePath = ["C:/Program Files (x86)/Microsoft/Edge/Application/msedge.exe", "C:/Program Files/Microsoft/Edge/Application/msedge.exe", "C:/Program Files/Google/Chrome/Application/chrome.exe"].find(existsSync);
if (!edgePath) throw new Error("需要 Edge 或 Chrome 可执行文件");
const browser = await chromium.launch({ executablePath: edgePath, headless: true, ignoreDefaultArgs: ["--hide-scrollbars"] });
const page = await browser.newPage({ viewport: { width: 1440, height: 900 }, deviceScaleFactor: 1 });
const errors = [];
page.on("pageerror", (e) => errors.push(`pageerror: ${e.stack || e.message}`));
page.on("console", (m) => { if (m.type() === "error") errors.push(`console: ${m.text()}`); });

const results = [...sourceChecks];
function check(name, condition, detail) {
  results.push({ name, ok: Boolean(condition), detail: detail === undefined ? null : detail });
  console.log(`${condition ? "PASS" : "FAIL"} ${name}${detail === undefined ? "" : ` :: ${JSON.stringify(detail)}`}`);
}
const wait = (ms) => page.waitForTimeout(ms);
const shot = async (name) => { await page.screenshot({ path: join(shotDir, `${name}.png`), fullPage: false }); };
const near = (a, b, tol = 0.6) => Math.abs(a - b) <= tol;

const metrics = () => page.evaluate(() => {
  const rootEl = document.getElementById("dbkitRoot");
  const baseRect = rootEl.getBoundingClientRect();
  const round = (v) => Math.round(v * 100) / 100;
  const rel = (el) => {
    if (!el) return null;
    const r = el.getBoundingClientRect();
    const s = getComputedStyle(el);
    return { left: round(r.left - baseRect.left), top: round(r.top - baseRect.top), right: round(r.right - baseRect.left), bottom: round(r.bottom - baseRect.top), width: round(r.width), height: round(r.height), display: s.display, visibility: s.visibility };
  };
  const appShell = document.querySelector(".app-shell");
  const ribbon = document.querySelector(".app-shell > .ribbon");
  const sidebar = document.querySelector(".app-shell .workarea > .sidebar");
  const treeScroll = sidebar ? sidebar.querySelector(".tree-scroll") : null;
  const mainPanel = document.querySelector(".app-shell .workarea > .main-panel");
  const tabstrip = mainPanel ? mainPanel.querySelector(".tabstrip") : null;
  const infoPanel = document.querySelector(".app-shell .workarea > .info-panel");
  const statusbar = document.querySelector(".app-shell > .statusbar");
  const splitterTree = document.querySelector(".workarea > .splitter-tree");
  const cs = (el) => el ? getComputedStyle(el) : null;
  const visible = (el) => Boolean(el && cs(el).display !== "none" && cs(el).visibility !== "hidden");
  const treeBase = treeScroll ? treeScroll.getBoundingClientRect() : baseRect;
  const relT = (el) => {
    if (!el) return null;
    const r = el.getBoundingClientRect();
    const s = getComputedStyle(el);
    return { left: round(r.left - treeBase.left), top: round(r.top - treeBase.top), right: round(r.right - treeBase.left), bottom: round(r.bottom - treeBase.top), width: round(r.width), height: round(r.height), display: s.display, visibility: s.visibility };
  };
  const rows = treeScroll ? [...treeScroll.querySelectorAll(".tree-node")].map((el) => {
    const arrow = el.querySelector(".tree-arrow");
    const icon = el.querySelector(".tree-icon");
    const label = el.querySelector(".tree-label");
    const as = arrow ? getComputedStyle(arrow) : null;
    const ar = arrow ? arrow.getBoundingClientRect() : null;
    const rr = el.getBoundingClientRect();
    return {
      id: el.dataset.id,
      kind: (() => { const id = el.dataset.id || ""; if (id.includes("/grp-table")) return "grp:表"; if (id.includes("/grp-view")) return "grp:视图"; if (id.includes("/grp-function")) return "grp:函数"; if (id.includes("/grp-query")) return "grp:查询"; if (id.includes("/grp-backup")) return "grp:备份"; if (id.includes("/db/")) { const m = /\/db\/([^/]+)$/.exec(id); return m ? "db:" + m[1] : "db"; } return id === "" ? "" : "conn"; })(),
      labelText: label ? label.textContent : "",
      depth: el.style.paddingLeft,
      level: Number(el.getAttribute("aria-level")),
      expanded: el.getAttribute("aria-expanded"),
      selected: el.classList.contains("selected"),
      arrowClass: arrow ? arrow.className : "",
      arrowVisibility: as ? as.visibility : null,
      arrowPadding: as ? as.padding : null,
      arrowGap: as ? as.rowGap : null,
      arrow: ar ? { left: round(ar.left - treeBase.left), right: round(ar.right - treeBase.left), width: round(ar.width), height: round(ar.height) } : null,
      icon: relT(icon),
      label: relT(label),
      labelOverflow: label ? (label.scrollWidth > label.clientWidth) : false,
      row: { left: round(rr.left - treeBase.left), right: round(rr.right - treeBase.left), height: round(rr.height) },
    };
  }) : [];
  return {
    viewport: { width: innerWidth, height: innerHeight },
    shellClass: appShell ? appShell.className : "",
    root: rel(rootEl),
    ribbon: rel(ribbon),
    sidebar: rel(sidebar),
    sidebarStyle: sidebar ? { padding: cs(sidebar).padding, rowGap: cs(sidebar).rowGap, columnGap: cs(sidebar).columnGap } : null,
    splitterTree: rel(splitterTree),
    treeScroll: rel(treeScroll),
    mainPanel: rel(mainPanel),
    tabstrip: rel(tabstrip),
    infoPanel: visible(infoPanel) ? rel(infoPanel) : null,
    statusbar: rel(statusbar),
    sourceManager: rel(document.querySelector(".source-manager")),
    ribbonButtons: ribbon ? [...ribbon.querySelectorAll(".ribbon-btn")].map((b) => b.textContent.replace(/\s+/g, " ").trim()) : [],
    treeRows: rows,
    treeOverflow: treeScroll ? { scrollWidth: treeScroll.scrollWidth, clientWidth: treeScroll.clientWidth, scrollHeight: treeScroll.scrollHeight, clientHeight: treeScroll.clientHeight, scrollTop: treeScroll.scrollTop, scrollLeft: treeScroll.scrollLeft, active: treeScroll.classList.contains("scrollbar-active") } : null,
    ribbonOverflow: ribbon ? { scrollWidth: ribbon.scrollWidth, clientWidth: ribbon.clientWidth, scrollLeft: ribbon.scrollLeft, active: ribbon.classList.contains("scrollbar-active") } : null,
    emptyClassCount: document.querySelectorAll(".dbkit-root .empty").length,
    arrowEmptyClassCount: document.querySelectorAll(".dbkit-root .tree-arrow.empty").length,
    visible: { ribbon: visible(ribbon), sidebar: visible(sidebar), mainPanel: visible(mainPanel), infoPanel: visible(infoPanel), statusbar: visible(statusbar), sourceManager: visible(document.querySelector(".source-manager")) },
  };
});
const rowsOf = (m) => m.treeRows;
const dbRows = (m, exclude = "dbswitch") => rowsOf(m).filter((r) => r.kind.startsWith("db:") && r.kind !== `db:${exclude}`);
const groupNames = ["表", "视图", "函数", "查询", "备份"];
const groupRows = (m) => rowsOf(m).filter((r) => r.kind.startsWith("grp:"));
function columnSummary(m) {
  const db = rowsOf(m).find((r) => r.kind === "db:dbswitch");
  const siblings = dbRows(m);
  const groups = groupRows(m);
  return {
    db: db && { icon: db.icon.left, label: db.label.left, h: db.row.height, arrowClass: db.arrowClass, arrow: db.arrow, visibility: db.arrowVisibility },
    siblings: { count: siblings.length, icons: [...new Set(siblings.map((r) => r.icon.left))], labels: [...new Set(siblings.map((r) => r.label.left))], heights: [...new Set(siblings.map((r) => r.row.height))] },
    groups: groups.map((r) => ({ name: r.labelText, arrow: r.arrow && r.arrow.left, arrowClass: r.arrowClass, icon: r.icon.left, label: r.label.left, h: r.row.height })),
  };
}

try {
  await page.goto(base, { waitUntil: "load" });
  await page.waitForFunction(() => window.__BUG063_READY__ || window.__BUG063_MOUNT_ERROR__, { timeout: 15000 });
  check("SW-063-00 真实 dbkit + 宿主 src/theme/base.css 在隔离 harness 挂载成功", (await page.evaluate(() => window.__BUG063_MOUNT_ERROR__ || null)) === null, await page.evaluate(() => window.__BUG063_MOUNT_ERROR__ || null));
  await page.waitForSelector(".source-card[data-connection-id='mysql-demo']", { timeout: 8000 });
  const manager = await metrics();
  check("SW-063-01 数据源管理卡片页保持：管理页可见、工作区隐藏、占满根宽",
    manager.shellClass.includes("source-manage-mode") && manager.visible.sourceManager && !manager.visible.ribbon && manager.sourceManager && manager.sourceManager.width === manager.root.width,
    { shellClass: manager.shellClass, sourceManager: manager.sourceManager, root: manager.root });

  await page.click(".source-card[data-connection-id='mysql-demo']");
  await page.waitForFunction(() => document.querySelector(".app-shell.source-workspace-mode") && document.querySelectorAll(".tree-scroll .tree-node").length >= 37, { timeout: 10000 });
  await wait(600);
  const before = await metrics();
  const beforeSummary = columnSummary(before);
  check("SW-063-02 进入单数据源工作区：连接根展开列出 36 个数据库；全部未打开数据库同列（图标 38 / 标签 64 / 行高 24）",
    before.treeRows.length === 37 && beforeSummary.siblings.count === 35 && beforeSummary.db && beforeSummary.db.icon === 38 && beforeSummary.db.label === 64 && beforeSummary.siblings.icons.length === 1 && beforeSummary.siblings.icons[0] === 38 && beforeSummary.siblings.labels.length === 1 && beforeSummary.siblings.labels[0] === 64 && beforeSummary.siblings.heights.length === 1 && beforeSummary.siblings.heights[0] === 24,
    beforeSummary);
  check("SW-063-03 未打开数据库箭头占位改为 is-empty 后：隐藏、16×16、padding=0、gap=normal、left=22；树内无裸 .empty 元素",
    before.treeRows.filter((r) => r.kind.startsWith("db:")).every((r) => r.arrowClass === "tree-arrow is-empty" && r.arrowVisibility === "hidden" && r.arrow && near(r.arrow.width, 16) && near(r.arrow.height, 16) && near(r.arrow.left, 22) && r.arrowPadding === "0px" && (r.arrowGap === "normal" || r.arrowGap === "0px")) &&
      before.emptyClassCount === 0 && before.arrowEmptyClassCount === 0,
    { sample: before.treeRows.find((r) => r.kind === "db:dbswitch"), emptyClassCount: before.emptyClassCount, arrowEmptyClassCount: before.arrowEmptyClassCount });
  check("SW-063-04 长数据库名在标签槽内省略号截断，树无横向溢出，所有行/标签右缘 ≤264",
    before.treeOverflow.scrollWidth === before.treeOverflow.clientWidth && before.treeRows.every((r) => r.row.right <= 264.5 && r.label.right <= 264.5) && before.treeRows.some((r) => r.kind.startsWith("db:navkit_perf_1a784d0b6e") && r.labelOverflow),
    { overflow: { sw: before.treeOverflow.scrollWidth, cw: before.treeOverflow.clientWidth }, maxRowRight: Math.max(...before.treeRows.map((r) => r.row.right)), maxLabelRight: Math.max(...before.treeRows.map((r) => r.label.right)), truncated: before.treeRows.filter((r) => r.labelOverflow).map((r) => r.labelText) });
  await shot("bug063-software-01-closed-1440-light");

  // 打开 dbswitch（双击行）
  const dbRow = page.locator(".tree-node", { hasText: "dbswitch" }).first();
  await dbRow.dblclick({ position: { x: 140, y: 10 } });
  await page.waitForFunction(() => document.querySelectorAll(".tree-scroll .tree-node").length >= 42, { timeout: 10000 });
  await wait(900);
  // 选中连接根，贴近设计原型打开态（原型默认选中 MySQL 根行）；不影响树展开状态
  await page.locator(".tree-node", { hasText: "MySQL" }).first().click({ position: { x: 120, y: 10 } });
  await wait(700);
  // 隐藏信息栏，使打开态截图与设计原型（空工作区、无信息栏）更接近；不影响树节点列
  const infoVisibleNow = await page.evaluate(() => { const el = document.querySelector(".info-panel"); return Boolean(el && getComputedStyle(el).display !== "none"); });
  if (infoVisibleNow) { await page.locator(".statusbar-toggle-btn[title='显示/隐藏信息面板']").click(); await wait(300); }
  const open = await metrics();
  const openSummary = columnSummary(open);
  check("SW-063-05 打开 dbswitch 后：dbswitch 与全部未打开同级数据库共享同一图标列 38 / 标签列 64 / 行高 24",
    open.treeRows.length === 42 && openSummary.db && openSummary.db.icon === 38 && openSummary.db.label === 64 && openSummary.db.h === 24 &&
      openSummary.siblings.count === 35 && openSummary.siblings.icons.length === 1 && openSummary.siblings.icons[0] === 38 && openSummary.siblings.labels.length === 1 && openSummary.siblings.labels[0] === 64 && openSummary.siblings.heights.length === 1 && openSummary.siblings.heights[0] === 24,
    openSummary);
  check("SW-063-06 打开态 dbswitch：展开箭头可见（is-empty 已移除，aria-expanded=true），图标 left=38",
    openSummary.db.arrowClass === "tree-arrow" && openSummary.db.visibility === "visible" && openSummary.db.arrow && near(openSummary.db.arrow.width, 16) &&
      open.treeRows.find((r) => r.kind === "db:dbswitch").expanded === "true" && open.treeRows.find((r) => r.kind === "db:dbswitch").level === 2,
    openSummary.db);
  check("SW-063-07 未打开同级数据库仍为 is-empty 占位：隐藏、16×16、padding=0、left=22；无宿主 padding/flex 注入",
    dbRows(open).every((r) => r.arrowClass.split(/\s+/).includes("is-empty") && !r.arrowClass.split(/\s+/).includes("empty") && r.arrowVisibility === "hidden" && near(r.arrow.width, 16) && near(r.arrow.height, 16) && near(r.arrow.left, 22) && r.arrowPadding === "0px" && (r.arrowGap === "normal" || r.arrowGap === "0px")),
    { sample: dbRows(open)[0], widths: [...new Set(dbRows(open).map((r) => r.arrow && r.arrow.width))], paddings: [...new Set(dbRows(open).map((r) => r.arrowPadding))] });
  const groups = openSummary.groups;
  check("SW-063-08 dbswitch 的 5 个子分组（表/视图/函数/查询/备份）相对数据库行精确缩进 14px：箭头 36、图标 52、标签 78、行高 24",
    groups.length === 5 && groups.map((g) => g.name).join("|") === groupNames.join("|") && groups.every((g) => g.arrow === 36 && g.icon === 52 && g.label === 78 && g.h === 24 && g.arrowClass === "tree-arrow collapsed"),
    groups);
  check("SW-063-09 子分组与同级数据库列不混淆：图标 52 ≠ 38、标签 78 ≠ 64（差值各 14px）",
    openSummary.groups[0].icon - openSummary.db.icon === 14 && openSummary.groups[0].label - openSummary.db.label === 14 && openSummary.groups[0].icon !== openSummary.siblings.icons[0] && openSummary.groups[0].label !== openSummary.siblings.labels[0],
    { groupIcon: openSummary.groups[0].icon, dbIcon: openSummary.db.icon, siblingIcon: openSummary.siblings.icons[0], groupLabel: openSummary.groups[0].label, dbLabel: openSummary.db.label, siblingLabel: openSummary.siblings.labels[0] });
  check("SW-063-10 打开态树无横向溢出、长库名截断、右缘 ≤264；树内无裸 .empty 元素",
    open.treeOverflow.scrollWidth === open.treeOverflow.clientWidth && open.treeRows.every((r) => r.row.right <= 264.5 && r.label.right <= 264.5) && open.treeRows.some((r) => r.kind.startsWith("db:navkit_perf_1a784d0b6e") && r.labelOverflow) && open.emptyClassCount === 0,
    { overflow: { sw: open.treeOverflow.scrollWidth, cw: open.treeOverflow.clientWidth }, emptyClassCount: open.emptyClassCount });
  check("SW-063-11 继承 CR-191 壳层对齐：树通栏到顶宽 264、命令条在右侧工作区上方高 44、状态栏通栏 26；宿主全局 .sidebar padding/gap 已复位为 0（树内容贴顶贴左）",
    open.sidebar && open.ribbon && open.statusbar && open.sidebar.left === 0 && open.sidebar.top === 0 && open.sidebar.width === 264 && open.sidebar.bottom === open.statusbar.top &&
      open.ribbon.left === open.sidebar.right && open.ribbon.top === 0 && open.ribbon.height === 44 && open.ribbon.right === open.root.right && open.statusbar.height === 26 && open.statusbar.left === 0 && open.statusbar.right === open.root.width &&
      open.sidebarStyle && open.sidebarStyle.padding === "0px" && (open.sidebarStyle.rowGap === "normal" || open.sidebarStyle.rowGap === "0px") && (open.sidebarStyle.columnGap === "normal" || open.sidebarStyle.columnGap === "0px"),
    { sidebar: open.sidebar, sidebarStyle: open.sidebarStyle, ribbon: open.ribbon, statusbar: open.statusbar });
  await shot("bug063-software-02-open-1440-light");

  // 折叠再展开：列对齐保持
  await dbRow.dblclick({ position: { x: 140, y: 10 } });
  await wait(500);
  const collapsed = await metrics();
  check("SW-063-12 折叠已打开数据库后：恢复 37 行，所有数据库行仍同列（图标 38 / 标签 64 / 行高 24）",
    collapsed.treeRows.length === 37 && collapsed.treeRows.filter((r) => r.kind.startsWith("db:")).every((r) => r.icon.left === 38 && r.label.left === 64 && r.row.height === 24),
    { total: collapsed.treeRows.length, icons: [...new Set(collapsed.treeRows.filter((r) => r.kind.startsWith("db:")).map((r) => r.icon.left))], labels: [...new Set(collapsed.treeRows.filter((r) => r.kind.startsWith("db:")).map((r) => r.label.left))] });
  await dbRow.dblclick({ position: { x: 140, y: 10 } });
  await page.waitForFunction(() => document.querySelectorAll(".tree-scroll .tree-node").length >= 42, { timeout: 8000 });
  await wait(700);
  const reopened = await metrics();
  const reopenedSummary = columnSummary(reopened);
  check("SW-063-13 再次展开数据库后列对齐保持：db 38/64、子分组 52/78、未打开数据库 38/64",
    reopened.treeRows.length === 42 && reopenedSummary.db.icon === 38 && reopenedSummary.db.label === 64 && reopenedSummary.groups.every((g) => g.icon === 52 && g.label === 78) && reopenedSummary.siblings.icons[0] === 38 && reopenedSummary.siblings.labels[0] === 64,
    reopenedSummary);

  // 同源裸 empty 清理验证：合成 fb-val / designer-picker-text / designer-ext-text / designer-key 的 is-empty 与基类计算样式一致
  const sameOrigin = await page.evaluate(() => {
    const host = document.getElementById("dbkitRoot");
    const wrap = document.createElement("div");
    wrap.style.cssText = "position:absolute;left:-9999px;top:0;visibility:hidden;pointer-events:none";
    host.appendChild(wrap);
    const make = (tag, base, emptyClass) => {
      const a = document.createElement(tag); a.className = base;
      const b = document.createElement(tag); b.className = `${base} ${emptyClass}`;
      wrap.append(a, b);
      const sa = getComputedStyle(a), sb = getComputedStyle(b);
      const snap = (s) => ({ display: s.display, paddingTop: s.paddingTop, paddingLeft: s.paddingLeft, columnGap: s.columnGap, rowGap: s.rowGap, flexDirection: s.flexDirection });
      const result = { base: base, withIsEmpty: `${base} ${emptyClass}`, baseStyle: snap(sa), isEmptyStyle: snap(sb) };
      a.remove(); b.remove();
      return result;
    };
    const out = [
      make("button", "fb-txt fb-val", "is-empty"),
      make("span", "designer-picker-text", "is-empty"),
      make("span", "designer-ext-text", "is-empty"),
      make("button", "designer-key", "is-empty"),
    ];
    wrap.remove();
    return out;
  });
  check("SW-063-14 同源 is-empty 修饰类不受宿主 .empty 注入影响：fb-val / designer-picker-text / designer-ext-text / designer-key 的 padding/gap/flex-direction 与基类一致且均非 40px/16px",
    sameOrigin.every((x) => JSON.stringify(x.baseStyle) === JSON.stringify(x.isEmptyStyle) && x.isEmptyStyle.paddingTop !== "40px" && x.isEmptyStyle.paddingLeft !== "16px"),
    sameOrigin);

  /* UI-SCROLL-001 动态 + 滚动中/停止后列对齐 */
  check("SW-063-15 数据源树纵向溢出且初始滑块隐藏（无活动类、scrollTop=0）",
    open.treeOverflow.scrollHeight > open.treeOverflow.clientHeight && open.treeOverflow.active === false && open.treeOverflow.scrollTop === 0,
    { scrollHeight: open.treeOverflow.scrollHeight, clientHeight: open.treeOverflow.clientHeight, active: open.treeOverflow.active });
  await page.evaluate(() => { document.querySelector(".tree-scroll").scrollTop = 144; });
  await wait(80);
  const scrolling = await metrics();
  check("SW-063-16 实际滚动显示滑块：仅树容器 active、scrollTop=144、布局宽度与壳层位置不变",
    scrolling.treeOverflow.active === true && scrolling.treeOverflow.scrollTop === 144 && scrolling.sidebar.width === 264 && scrolling.ribbon.left === 264 && scrolling.mainPanel.left === 264,
    { overflow: scrolling.treeOverflow, sidebarWidth: scrolling.sidebar.width, ribbonLeft: scrolling.ribbon.left });
  await shot("bug063-software-03-open-tree-scrolling");
  await wait(380);
  await page.evaluate(() => { const el = document.querySelector(".tree-scroll"); el.scrollTop = el.scrollHeight; });
  await wait(420);
  const continuous = await metrics();
  check("SW-063-17 连续滚动保持显示：第二次滚动后 420ms（距首次超 700ms）仍 active",
    continuous.treeOverflow.active === true && continuous.treeOverflow.scrollTop > scrolling.treeOverflow.scrollTop,
    { first: scrolling.treeOverflow.scrollTop, continuous: continuous.treeOverflow.scrollTop, active: continuous.treeOverflow.active });
  await wait(760);
  const settled = await metrics();
  check("SW-063-18 停止滚动 700ms 后滑块隐藏：滚动位置保留、树宽/列对齐/壳层位置不变",
    settled.treeOverflow.active === false && settled.treeOverflow.scrollTop === continuous.treeOverflow.scrollTop && settled.treeOverflow.scrollLeft === 0 && settled.sidebar.width === 264 && settled.ribbon.left === 264 && settled.treeRows.every((r) => r.icon.left === (r.kind.startsWith("grp:") ? 52 : r.labelText === "MySQL" ? 24 : 38)),
    { scrollTop: settled.treeOverflow.scrollTop, active: settled.treeOverflow.active, sidebarWidth: settled.sidebar.width, ribbonLeft: settled.ribbon.left });
  await shot("bug063-software-04-open-tree-settled");
  await page.evaluate(() => { document.querySelector(".tree-scroll").scrollTop = 0; });
  await wait(760);

  // 既有功能回归：命令条按钮、信息栏切换、树分隔条拖拽
  const openForRegress = await metrics();
  check("SW-063-19 命令条按钮集合/顺序保持 10 项（单数据源无「连接」）",
    openForRegress.ribbonButtons.length === 10 && openForRegress.ribbonButtons.join("|") === "新建查询|表|视图|函数|查询|备份|用户|自动任务|关系图|工具",
    openForRegress.ribbonButtons);
  // 信息栏显示/隐藏
  const infoBefore = openForRegress.infoPanel;
  if (!infoBefore || infoBefore.display === "none") await page.locator('.statusbar-toggle-btn[title="显示/隐藏信息面板"]').click();
  await wait(240);
  const infoOn = await metrics();
  await page.locator('.statusbar-toggle-btn[title="显示/隐藏信息面板"]').click();
  await wait(240);
  const infoOff = await metrics();
  check("SW-063-20 信息栏显示/隐藏切换保持可用，树节点列与树宽不受影响",
    infoOn.infoPanel !== null && infoOn.infoPanel.width === 292 && infoOn.infoPanel.top === infoOn.ribbon.bottom && infoOff.infoPanel === null && infoOn.sidebar.width === 264 && infoOff.sidebar.width === 264 && infoOff.treeRows.filter((r) => r.kind.startsWith("db:")).every((r) => r.icon.left === 38 && r.label.left === 64),
    { infoOn: infoOn.infoPanel, infoOff: infoOff.infoPanel, treeWidth: infoOff.sidebar.width });
  // 树分隔条拖拽 + 恢复
  const splitterBox = await page.locator(".workarea > .splitter-tree").boundingBox();
  await page.mouse.move(splitterBox.x + 0.5, splitterBox.y + 160);
  await page.mouse.down();
  await page.mouse.move(splitterBox.x + 0.5 + 40, splitterBox.y + 160, { steps: 4 });
  await page.mouse.up();
  await wait(240);
  const dragged = await metrics();
  await page.evaluate(() => { document.querySelector(".workarea > .sidebar").style.width = ""; });
  await wait(240);
  const reset = await metrics();
  check("SW-063-21 树分隔条拖拽仍有效：列宽随 sidebar.width 变化、命令条/主区左缘同步；清除后回到 264 基准且树列对齐保持",
    dragged.sidebar.width > 280 && dragged.ribbon.left === dragged.sidebar.right && dragged.mainPanel.left === dragged.sidebar.right && droppedOk(dragged) && reset.sidebar.width === 264 && reset.ribbon.left === 264 && reset.mainPanel.left === 264 && reset.treeRows.filter((r) => r.kind.startsWith("db:")).every((r) => r.icon.left === 38 && r.label.left === 64),
    { draggedWidth: dragged.sidebar.width, resetWidth: reset.sidebar.width, resetRibbonLeft: reset.ribbon.left });
  function droppedOk(m) { return m.treeRows.length === 42 && m.treeRows.find((r) => r.kind === "db:dbswitch").icon.left === 38; }

  // 1100×700 窄屏
  await page.setViewportSize({ width: 1100, height: 700 });
  await wait(450);
  const narrow = await metrics();
  const narrowSummary = columnSummary(narrow);
  check("SW-063-22 1100×700 窄屏：树宽 264、打开态列对齐保持（db 38/64、子分组 52/78）、命令条左缘=树右缘右缘=根右缘、高 44、状态栏通栏",
    narrow.sidebar && narrow.sidebar.width === 264 && narrow.ribbon.left === 264 && narrow.ribbon.right === narrow.root.right && narrow.ribbon.height === 44 && narrow.mainPanel.top === narrow.ribbon.bottom && narrow.statusbar.top === narrow.sidebar.bottom &&
      narrowSummary.db.icon === 38 && narrowSummary.db.label === 64 && narrowSummary.groups.every((g) => g.icon === 52 && g.label === 78) && narrowSummary.siblings.icons[0] === 38 && narrowSummary.siblings.labels[0] === 64,
    { root: narrow.root, sidebar: narrow.sidebar, ribbon: narrow.ribbon, summary: narrowSummary });
  check("SW-063-23 1100×700 窄屏命令条横向溢出时初始滑块隐藏、数据源树未被唤醒",
    narrow.ribbonOverflow.scrollWidth > narrow.ribbonOverflow.clientWidth && narrow.ribbonOverflow.active === false && narrow.treeOverflow.active === false,
    { ribbon: narrow.ribbonOverflow, treeActive: narrow.treeOverflow.active });
  await shot("bug063-software-05-open-narrow-1100");
  await page.setViewportSize({ width: 1440, height: 900 });
  await wait(350);
} catch (error) {
  errors.push(`test-crash: ${error instanceof Error ? error.stack || error.message : String(error)}`);
  check("验证脚本完整执行", false, String(error));
} finally {
  await browser.close();
  server.close();
}

check("全流程无页面异常或控制台错误", errors.length === 0, errors.length ? errors : null);
const passed = results.filter((item) => item.ok).length;
const failed = results.length - passed;
const summary = { time: new Date().toISOString(), passed, failed, total: results.length, errors, results };
writeFileSync(join(shotDir, "results.json"), JSON.stringify(summary, null, 2));
console.log(`\nBUG-063 software verification: ${passed}/${results.length} passed, ${failed} failed, pageErrors=${errors.length}`);
if (failed > 0) process.exitCode = 1;
