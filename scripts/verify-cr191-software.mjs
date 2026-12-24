// CR-191 正式软件验证：数据库管理工作区命令条右移与数据源树通栏对齐（UI-CR184-v28 / AC-STORY-242-09）。
// 用 esbuild 打包真实 src/dbkit/mount.ts（真实 base.css + embedded.css）与共享滚动条机制 installScrollbarReveal，
// 放入与栖造布局同尺寸的隔离 harness，仅用 __PREVIEW_MOCK__ 提供合成数据源与连接回执，不连接真实数据库。
// 运行：node scripts/verify-cr191-software.mjs
import { existsSync, mkdirSync, rmSync, writeFileSync, copyFileSync } from "node:fs";
import { resolve, join, extname } from "node:path";
import { createRequire } from "node:module";
import http from "node:http";
import { pathToFileURL } from "node:url";

const require = createRequire(import.meta.url);
const esbuild = require("esbuild");
const root = process.cwd();
const buildDir = resolve("docs/tmp/cr191-software-build");
const shotDir = resolve("docs/Test/screenshots/cr191-software");
rmSync(buildDir, { recursive: true, force: true });
mkdirSync(buildDir, { recursive: true });
mkdirSync(shotDir, { recursive: true });

const harnessSource = `
import { installScrollbarReveal } from "@/components/scrollbar";
import { mountDbkit } from "@/dbkit/mount";
installScrollbarReveal();
const mountPoint = document.getElementById("dbkitMount");
mountDbkit(mountPoint).then((handle) => {
  window.__CR191_HANDLE__ = handle;
  window.__CR191_READY__ = true;
}).catch((error) => {
  window.__CR191_MOUNT_ERROR__ = String(error && error.stack || error);
  console.error("CR-191 harness mount failed", error);
});
`;
writeFileSync(join(buildDir, "harness.ts"), harnessSource, "utf8");

await esbuild.build({
  entryPoints: [join(buildDir, "harness.ts")],
  bundle: true,
  outdir: buildDir,
  format: "esm",
  target: "chrome105",
  loader: { ".css": "css", ".woff": "file", ".woff2": "file", ".ttf": "file", ".png": "file", ".svg": "file" },
  assetNames: "[name]",
  define: { "process.env.NODE_ENV": '"development"' },
  logLevel: "error",
});

mkdirSync(join(buildDir, "brand"), { recursive: true });
copyFileSync(resolve("public/brand/logo-sail.png"), join(buildDir, "brand/logo-sail.png"));

const shellCss = `
:root { --bg:#f5f6f8; --surface:#fff; --surface-3:#f2f3f5; --line:#e6e8eb; --line-strong:#d7dbe0; --ink:#1f2329; --ink-2:#4e5969; --muted:#86909c; --primary:#2b6cf6; --primary-strong:#1f5ee6; --primary-soft:#eef3ff; --font:"Segoe UI","Microsoft YaHei UI","Microsoft YaHei","PingFang SC",sans-serif; }
* { box-sizing: border-box; }
html, body { height: 100%; margin: 0; overflow: hidden; background: var(--bg); color: var(--ink); font: 13px/1.5 var(--font); }
button { font: inherit; color: inherit; }
.grow { flex: 1 1 auto; min-width: 0; }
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

const mockScript = `
window.__PREVIEW_MOCK__ = (() => {
  const databases = [
    "dbs switch", "information_schema", "mysql", "navkit_accept", "navkit_ftest", "navkit_fulltest",
    "navkit_p4", "navkit_p4_func", "navkit_p4_restore", "navkit_p4_sync_dst", "navkit_p4_ui",
    "navkit_perf_1a784d0b6e", "navkit_perf_cf0398c730e", "navkit_usertest", "password_manager",
    "performance_schema", "springbatch", "sys", "trustproduct", "warehouse_archive", "warehouse_audit",
    "warehouse_ledger", "warehouse_report", "warehouse_stage", "analytics_mart", "billing_center",
    "crm_staging", "data_catalog", "ops_monitor", "report_daily", "sandbox_demo", "search_index",
    "session_store", "task_history", "user_profile", "workbench_test", "archive_2024", "archive_2025",
    "staging_ops", "readonly_snapshot"
  ];
  const settings = { font_family: "Microsoft YaHei UI", font_size: 13, grid_font_size: 13, rows_per_page: 100, query_timeout_secs: 30, theme: "light", show_system_tray: false, confirm_on_close: false, auto_complete: true, max_recent: 20, sql_font_family: "Consolas", sql_font_size: 13 };
  const connection = { id: "mysql-demo", name: "MySQL", kind: "mysql", host: "localhost", port: 3306, user: "root", password: "", database: "", file: "", params: "", group: "", read_only: false, keep_alive: false };
  return {
    get_settings: () => settings,
    list_connections: () => [connection],
    list_groups: () => [],
    list_favorites: () => [],
    list_recent: () => [],
    datasource_sync_get_config: () => null,
    scheduler_list_jobs: () => [],
    list_jobs: () => [],
    ensure_connection: () => ({ ok: true, message: "连接成功（合成数据）", version: "8.0.36", charset: "utf8mb4" }),
    list_databases: () => databases.map((name) => [name, "database"]),
    open_database: () => ({ ok: true, message: "", version: "", charset: "" }),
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
<title>CR-191 software harness</title>
<link rel="stylesheet" href="harness.css">
<style>${shellCss}</style>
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
  try {
    const data = require("node:fs").readFileSync(file);
    res.setHeader("content-type", mime[extname(file)] || "application/octet-stream");
    res.end(data);
  } catch {
    res.statusCode = 404;
    res.end("not found");
  }
});
await new Promise((resolvePromise) => server.listen(0, "127.0.0.1", resolvePromise));
const base = `http://127.0.0.1:${server.address().port}/`;

const { chromium } = await import(pathToFileURL("C:/Users/gaohu/AppData/Local/npm-cache/_npx/e41f203b7505f1fb/node_modules/playwright/index.mjs").href);
const edgePath = ["C:/Program Files (x86)/Microsoft/Edge/Application/msedge.exe", "C:/Program Files/Microsoft/Edge/Application/msedge.exe", "C:/Program Files/Google/Chrome/Application/chrome.exe"].find(existsSync);
if (!edgePath) throw new Error("需要 Edge 或 Chrome 可执行文件");
const browser = await chromium.launch({ executablePath: edgePath, headless: true, ignoreDefaultArgs: ["--hide-scrollbars"] });
const page = await browser.newPage({ viewport: { width: 1440, height: 900 }, deviceScaleFactor: 1 });
const errors = [];
page.on("pageerror", (error) => errors.push(`pageerror: ${error.stack || error.message}`));
page.on("console", (message) => { if (message.type() === "error") errors.push(`console: ${message.text()}`); });

const results = [];
function check(name, condition, detail) {
  results.push({ name, ok: Boolean(condition), detail: detail === undefined ? null : detail });
  console.log(`${condition ? "PASS" : "FAIL"} ${name}${detail === undefined ? "" : ` :: ${JSON.stringify(detail)}`}`);
}
const wait = (ms) => page.waitForTimeout(ms);
const shot = async (name) => { await page.screenshot({ path: join(shotDir, `${name}.png`), fullPage: false }); };

async function metrics() {
  return page.evaluate(() => {
    const rootEl = document.getElementById("dbkitRoot");
    const baseRect = rootEl.getBoundingClientRect();
    const rel = (el) => {
      if (!el) return null;
      const style = getComputedStyle(el);
      if (style.display === "none" || style.visibility === "hidden") return null;
      const r = el.getBoundingClientRect();
      const round = (v) => Math.round(v * 100) / 100;
      return { left: round(r.left - baseRect.left), top: round(r.top - baseRect.top), right: round(r.right - baseRect.left), bottom: round(r.bottom - baseRect.top), width: round(r.width), height: round(r.height), display: style.display };
    };
    const appShell = document.querySelector(".app-shell");
    const ribbon = document.querySelector(".app-shell > .ribbon");
    const sidebar = document.querySelector(".app-shell .workarea > .sidebar");
    const treeScroll = sidebar ? sidebar.querySelector(".tree-scroll") : null;
    const mainPanel = document.querySelector(".app-shell .workarea > .main-panel");
    const tabstrip = mainPanel ? mainPanel.querySelector(".tabstrip") : null;
    const infoPanel = document.querySelector(".app-shell .workarea > .info-panel");
    const statusbar = document.querySelector(".app-shell > .statusbar");
    const contentHost = mainPanel ? mainPanel.querySelector(".content-host") : null;
    const cs = (el) => el ? getComputedStyle(el) : null;
    const visible = (el) => Boolean(el && cs(el).display !== "none" && cs(el).visibility !== "hidden");
    return {
      viewport: { width: innerWidth, height: innerHeight },
      shellClass: appShell ? appShell.className : "",
      root: rel(rootEl),
      appShell: rel(appShell),
      topbar: rel(document.querySelector(".nc-topbar")),
      appSidebar: rel(document.querySelector(".nc-sidebar")),
      ribbon: rel(ribbon),
      sidebar: rel(sidebar),
      treePanel: rel(sidebar ? sidebar.querySelector(".tree-panel") : null),
      treeScroll: rel(treeScroll),
      splitterTree: rel(document.querySelector(".workarea > .splitter-tree")),
      mainPanel: rel(mainPanel),
      tabstrip: rel(tabstrip),
      contentHost: rel(contentHost),
      infoPanel: rel(infoPanel),
      infoSplitter: rel(document.querySelector(".workarea > .splitter-info")),
      statusbar: rel(statusbar),
      sourceManager: rel(document.querySelector(".source-manager")),
      workareaDisplay: document.querySelector(".app-shell > .workarea") ? cs(document.querySelector(".app-shell > .workarea")).display : null,
      sourceManagerHidden: document.querySelector(".source-manager") ? document.querySelector(".source-manager").hidden : null,
      ribbonButtons: ribbon ? [...ribbon.querySelectorAll(".ribbon-btn")].map((b) => b.textContent.replace(/\\s+/g, " ").trim()) : [],
      tabstripEmptyText: tabstrip ? (tabstrip.querySelector(".tabstrip-empty")?.textContent?.trim() || "") : "",
      emptyTitle: contentHost ? (contentHost.querySelector(".empty-content, .empty-state, .empty")?.textContent?.trim().slice(0, 80) || contentHost.textContent.trim().slice(0, 120)) : "",
      treeNodes: treeScroll ? treeScroll.querySelectorAll(".tree-node").length : 0,
      styles: {
        appShell: appShell ? { display: cs(appShell).display, cols: cs(appShell).gridTemplateColumns, rows: cs(appShell).gridTemplateRows } : null,
        ribbon: ribbon ? { overflowX: cs(ribbon).overflowX, overflowY: cs(ribbon).overflowY } : null,
        sidebar: sidebar ? { width: cs(sidebar).width } : null,
        mainPanel: mainPanel ? { display: cs(mainPanel).display } : null,
      },
      overflow: {
        ribbon: ribbon ? { scrollWidth: ribbon.scrollWidth, clientWidth: ribbon.clientWidth, scrollLeft: ribbon.scrollLeft, active: ribbon.classList.contains("scrollbar-active") } : null,
        tree: treeScroll ? { scrollHeight: treeScroll.scrollHeight, clientHeight: treeScroll.clientHeight, scrollTop: treeScroll.scrollTop, active: treeScroll.classList.contains("scrollbar-active") } : null,
      },
      visible: {
        ribbon: visible(ribbon), sidebar: visible(sidebar), mainPanel: visible(mainPanel), infoPanel: visible(infoPanel), statusbar: visible(statusbar), tabstrip: visible(tabstrip),
        sourceManager: visible(document.querySelector(".source-manager")),
      },
    };
  });
}
const setState = async (ms = 180) => { await wait(ms); return metrics(); };
const command = async (id, ms = 220) => { await page.evaluate((cmd) => window.__APP__.dispatchCommand(cmd), id); return setState(ms); };

try {
  await page.goto(base, { waitUntil: "load" });
  await page.waitForFunction(() => window.__CR191_READY__ || window.__CR191_MOUNT_ERROR__, { timeout: 15000 });
  const mountError = await page.evaluate(() => window.__CR191_MOUNT_ERROR__ || null);
  check("真实 dbkit 挂载成功（隔离 harness + 合成 IPC mock）", mountError === null, mountError);
  await page.waitForSelector(".source-card[data-connection-id='mysql-demo']", { timeout: 8000 });
  const manager = await metrics();
  check("SC-191-10 数据源管理卡片页保持原布局：管理页可见、源工作区隐藏、占满工作台根宽",
    manager.shellClass.includes("source-manage-mode") && manager.visible.sourceManager && !manager.visible.ribbon && manager.workareaDisplay === "none" && manager.sourceManager && manager.sourceManager.width === manager.root.width,
    { shellClass: manager.shellClass, root: manager.root, sourceManager: manager.sourceManager, workareaDisplay: manager.workareaDisplay, ribbon: manager.ribbon });
  await shot("cr191-software-00-source-manager");

  /* 进入单数据源工作区（对应截图场景） */
  await page.click(".source-card[data-connection-id='mysql-demo']");
  await page.waitForFunction(() => document.querySelector(".app-shell.source-workspace-mode") && document.querySelectorAll(".tree-scroll .tree-node").length >= 30, { timeout: 10000 });
  await wait(500);
  const initial = await metrics();
  check("SC-191-11 进入单数据源工作区：真实 dbkit 命令条按钮集合/顺序不变（无「连接」）",
    initial.shellClass.includes("source-workspace-mode") && initial.ribbonButtons.length === 10 && initial.ribbonButtons.join("|") === "新建查询|表|视图|函数|查询|备份|用户|自动任务|关系图|工具",
    initial.ribbonButtons);
  check("SC-191-11 数据源树通栏到顶：顶线=根顶=命令条顶，底缘=状态栏顶，宽 264px",
    initial.sidebar && initial.ribbon && initial.statusbar && initial.sidebar.top === 0 && initial.sidebar.top === initial.ribbon.top && initial.sidebar.left === 0 && initial.sidebar.width === 264 && initial.sidebar.bottom === initial.statusbar.top && initial.sidebar.bottom === 818,
    { sidebar: initial.sidebar, ribbonTop: initial.ribbon?.top, statusTop: initial.statusbar?.top, treeScroll: initial.treeScroll });
  check("SC-191-11 命令条只占右侧工作区上方：左缘=树右缘=主区左缘，右缘=根右缘，高 44px",
    initial.ribbon && initial.ribbon.left === initial.sidebar.right && initial.ribbon.left === initial.mainPanel.left && initial.ribbon.right === initial.root.right && initial.ribbon.right === 1216 && initial.ribbon.height === 44 && initial.ribbon.width === 952,
    { ribbon: initial.ribbon, sidebarRight: initial.sidebar?.right, mainPanel: initial.mainPanel });
  check("SC-191-11 标签条/内容区顺延到命令条下方：标签条 top=命令条 bottom=44、left=命令条 left，状态栏通栏底部 26px",
    initial.tabstrip && initial.tabstrip.top === initial.ribbon.bottom && initial.tabstrip.left === initial.ribbon.left && initial.statusbar.left === initial.root.left && initial.statusbar.right === initial.root.right && initial.statusbar.bottom === initial.root.bottom && initial.statusbar.height === 26 && initial.mainPanel.bottom === initial.statusbar.top,
    { tabstrip: initial.tabstrip, statusbar: initial.statusbar, mainPanel: initial.mainPanel });
  check("SC-191-12 信息栏打开：宽 292px、顶线=命令条底、位于右侧工作区第 3 列，标签条止于主区右缘，命令条仍跨主区+信息栏上方",
    initial.infoPanel && initial.infoPanel.top === initial.ribbon.bottom && initial.infoPanel.right === initial.root.right && initial.infoPanel.width === 292 && initial.mainPanel.right === initial.infoPanel.left && initial.tabstrip.right === initial.mainPanel.right && initial.ribbon.right === initial.root.right,
    { infoPanel: initial.infoPanel, mainPanel: initial.mainPanel, tabstrip: initial.tabstrip, infoSplitter: initial.infoSplitter });
  check("SC-191-11 空工作区状态保持：未打开标签页文案与空状态仍可见",
    initial.tabstripEmptyText === "没有打开的标签页" && initial.emptyTitle.length > 0,
    { tabstripEmptyText: initial.tabstripEmptyText, emptyTitle: initial.emptyTitle });
  await shot("cr191-software-01-after-empty-info-1440");

  /* 隐藏信息栏（对应问题截图默认态）：主区/标签条延伸到根右缘 */
  await page.locator('.statusbar-toggle-btn[title="显示/隐藏信息面板"]').click();
  await wait(260);
  const after = await metrics();
  check("SC-191-13 信息栏隐藏后：主区与标签条延伸至根右缘 1216，命令条/树几何不变",
    after.infoPanel === null && after.mainPanel.right === after.root.right && after.mainPanel.width === 952 && after.tabstrip.right === after.root.right && after.ribbon.left === 264 && after.sidebar.top === 0 && after.sidebar.bottom === 818,
    { mainPanel: after.mainPanel, tabstrip: after.tabstrip, ribbon: after.ribbon, sidebar: after.sidebar, infoPanel: after.infoPanel });
  check("SC-191-13 数据源树存在纵向溢出，命令条 1440 宽度无溢出且不制造滚动条",
    after.overflow.tree.scrollHeight > after.overflow.tree.clientHeight && after.overflow.ribbon.scrollWidth === after.overflow.ribbon.clientWidth && after.overflow.ribbon.active === false,
    { tree: after.overflow.tree, ribbon: after.overflow.ribbon });
  await shot("cr191-software-02-after-empty-1440");

  /* 显隐组合与恢复 */
  const noToolbar = await command("toggle-toolbar");
  check("SC-191-14 隐藏命令条：首行折叠，右区上移到顶（主区 top=0、标签条 top=0），数据源树仍通栏到状态栏",
    noToolbar.ribbon === null && noToolbar.mainPanel.top === 0 && noToolbar.tabstrip.top === 0 && noToolbar.sidebar.top === 0 && noToolbar.sidebar.bottom === 818 && noToolbar.statusbar.top === 818,
    { ribbon: noToolbar.ribbon, mainPanel: noToolbar.mainPanel, tabstrip: noToolbar.tabstrip, sidebar: noToolbar.sidebar, statusbar: noToolbar.statusbar, rows: noToolbar.styles.appShell?.rows });
  const restoredToolbar = await command("toggle-toolbar");
  check("SC-191-14 恢复命令条：回到右侧工作区上方，几何与初始一致",
    restoredToolbar.ribbon && restoredToolbar.ribbon.left === 264 && restoredToolbar.ribbon.top === 0 && restoredToolbar.ribbon.height === 44 && restoredToolbar.mainPanel.top === 44 && restoredToolbar.tabstrip.top === 44,
    { ribbon: restoredToolbar.ribbon, mainPanel: restoredToolbar.mainPanel, tabstrip: restoredToolbar.tabstrip, rows: restoredToolbar.styles.appShell?.rows });

  const noSidebar = await command("toggle-sidebar");
  check("SC-191-14 隐藏数据源树：第一列折叠为 0，命令条与主区左移到根左缘且右缘不变",
    noSidebar.sidebar === null && noSidebar.ribbon.left === 0 && noSidebar.mainPanel.left === 0 && noSidebar.tabstrip.left === 0 && noSidebar.ribbon.right === noSidebar.root.right && noSidebar.mainPanel.right === noSidebar.root.right && noSidebar.mainPanel.width === noSidebar.root.width,
    { sidebar: noSidebar.sidebar, ribbon: noSidebar.ribbon, mainPanel: noSidebar.mainPanel, tabstrip: noSidebar.tabstrip });
  const restoredSidebar = await command("toggle-sidebar");
  check("SC-191-14 恢复数据源树：几何回到 264 对齐基准",
    restoredSidebar.sidebar && restoredSidebar.sidebar.width === 264 && restoredSidebar.ribbon.left === 264 && restoredSidebar.mainPanel.left === 264 && restoredSidebar.mainPanel.width === 952,
    { sidebar: restoredSidebar.sidebar, ribbon: restoredSidebar.ribbon, mainPanel: restoredSidebar.mainPanel });

  const noStatus = await command("toggle-statusbar");
  check("SC-191-14 隐藏状态栏：底部行折叠为 0，数据源树与主区同高至根底（bottom=844）",
    noStatus.statusbar === null && noStatus.sidebar.bottom === 844 && noStatus.mainPanel.bottom === 844 && noStatus.sidebar.height === 844 && noStatus.mainPanel.height === 800,
    { statusbar: noStatus.statusbar, sidebar: noStatus.sidebar, mainPanel: noStatus.mainPanel });
  const restoredStatus = await command("toggle-statusbar");
  check("SC-191-14 恢复状态栏：通栏底部 26px，树底=状态栏顶=818",
    restoredStatus.statusbar && restoredStatus.statusbar.height === 26 && restoredStatus.statusbar.top === 818 && restoredStatus.sidebar.bottom === 818 && restoredStatus.mainPanel.bottom === 818,
    { statusbar: restoredStatus.statusbar, sidebar: restoredStatus.sidebar, mainPanel: restoredStatus.mainPanel });

  /* 既有树分隔条拖拽回归：改 sidebar.style.width 后 auto 列与命令条/主区随动 */
  const splitterBox = await page.locator(".workarea > .splitter-tree").boundingBox();
  await page.mouse.move(splitterBox.x + 0.5, splitterBox.y + 120);
  await page.mouse.down();
  await page.mouse.move(splitterBox.x + 0.5 + 40, splitterBox.y + 120, { steps: 4 });
  await page.mouse.up();
  await wait(240);
  const draggedTree = await metrics();
  check("SC-191-16 树分隔条拖拽仍有效：列宽随 sidebar.style.width 变化，命令条与主区左缘同步且树底仍到状态栏",
    draggedTree.sidebar.width > 280 && draggedTree.ribbon.left === draggedTree.sidebar.right && draggedTree.mainPanel.left === draggedTree.sidebar.right && draggedTree.mainPanel.right === draggedTree.root.right && draggedTree.sidebar.bottom === 818,
    { sidebar: draggedTree.sidebar, ribbon: draggedTree.ribbon, mainPanel: draggedTree.mainPanel, splitter: draggedTree.splitterTree });
  await page.evaluate(() => { document.querySelector(".workarea > .sidebar").style.width = ""; });
  await wait(220);
  const resetTree = await metrics();
  check("SC-191-16 清除拖拽内联宽度后恢复 264px 基准对齐",
    resetTree.sidebar.width === 264 && resetTree.ribbon.left === 264 && resetTree.mainPanel.left === 264,
    { sidebar: resetTree.sidebar, ribbon: resetTree.ribbon, mainPanel: resetTree.mainPanel });

  /* 返回管理页再进入：既有返回/进入流程保持 */
  await page.click(".source-back-btn");
  await wait(260);
  const backManager = await metrics();
  check("SC-191-10 返回数据源管理页：管理页全宽恢复、源工作区不再显示（workarea display none）",
    backManager.shellClass.includes("source-manage-mode") && backManager.visible.sourceManager && !backManager.visible.ribbon && backManager.workareaDisplay === "none" && backManager.sourceManager && backManager.sourceManager.width === backManager.root.width,
    { shellClass: backManager.shellClass, sourceManager: backManager.sourceManager, root: backManager.root, workareaDisplay: backManager.workareaDisplay });
  await page.click(".source-card[data-connection-id='mysql-demo']");
  await page.waitForFunction(() => document.querySelector(".app-shell.source-workspace-mode") && document.querySelectorAll(".tree-scroll .tree-node").length >= 30, { timeout: 10000 });
  await wait(450);

  /* UI-SCROLL-001：数据源树纵向 */
  const beforeScroll = await metrics();
  check("SC-191-06 数据源树初始滑块隐藏且存在纵向溢出（scrollHeight > clientHeight）",
    beforeScroll.overflow.tree.scrollHeight > beforeScroll.overflow.tree.clientHeight && beforeScroll.overflow.tree.active === false && beforeScroll.overflow.ribbon.active === false,
    beforeScroll.overflow.tree);
  await page.evaluate(() => { document.querySelector(".tree-scroll").scrollTop = 120; });
  await wait(80);
  const treeScrolling = await metrics();
  check("SC-191-06 数据源树实际滚动：仅树容器激活滑块，宽度/位置不变，命令条不被唤醒",
    treeScrolling.overflow.tree.active === true && treeScrolling.overflow.tree.scrollTop === 120 && treeScrolling.overflow.ribbon.active === false &&
      treeScrolling.sidebar.width === beforeScroll.sidebar.width && treeScrolling.ribbon.left === beforeScroll.ribbon.left && treeScrolling.mainPanel.left === beforeScroll.mainPanel.left && treeScrolling.mainPanel.width === beforeScroll.mainPanel.width,
    { tree: treeScrolling.overflow.tree, ribbonActive: treeScrolling.overflow.ribbon.active, geometry: { sidebar: treeScrolling.sidebar.width, ribbonLeft: treeScrolling.ribbon.left, mainLeft: treeScrolling.mainPanel.left, mainWidth: treeScrolling.mainPanel.width } });
  await shot("cr191-software-03-tree-scrolling-active");
  await wait(380);
  await page.evaluate(() => { const el = document.querySelector(".tree-scroll"); el.scrollTop = el.scrollHeight; });
  await wait(420);
  const treeContinuous = await metrics();
  check("SC-191-06 连续滚动保持显示：第二次滚动后 420ms（距首次超过 700ms）仍 active",
    treeContinuous.overflow.tree.active === true && treeContinuous.overflow.tree.scrollTop > treeScrolling.overflow.tree.scrollTop,
    { first: treeScrolling.overflow.tree, continuous: treeContinuous.overflow.tree });
  await wait(760);
  const treeStopped = await metrics();
  check("SC-191-06 停止滚动 700ms 后隐藏：滚动位置保留、布局不变、命令条仍空闲",
    treeStopped.overflow.tree.active === false && treeStopped.overflow.tree.scrollTop === treeContinuous.overflow.tree.scrollTop && treeStopped.overflow.ribbon.active === false &&
      treeStopped.sidebar.width === beforeScroll.sidebar.width && treeStopped.mainPanel.left === beforeScroll.mainPanel.left,
    { tree: treeStopped.overflow.tree, ribbonActive: treeStopped.overflow.ribbon.active });
  await shot("cr191-software-04-tree-scrolled-settled");
  await page.evaluate(() => { document.querySelector(".tree-scroll").scrollTop = 0; });
  await wait(760);

  /* 1100×700 窄屏：命令条横向溢出与 UI-SCROLL-001 */
  await page.setViewportSize({ width: 1100, height: 700 });
  await wait(420);
  const narrow = await metrics();
  check("SC-191-15 1100×700 窄屏对齐保持：树 top=0、底=状态栏顶 618；命令条 left=264、right=876、高 44；主区 left=264、top=44、宽 612；状态栏通栏",
    narrow.sidebar && narrow.ribbon && narrow.mainPanel && narrow.statusbar &&
      narrow.sidebar.top === 0 && narrow.sidebar.left === 0 && narrow.sidebar.right === 264 && narrow.sidebar.bottom === 618 && narrow.sidebar.bottom === narrow.statusbar.top &&
      narrow.ribbon.left === 264 && narrow.ribbon.right === 876 && narrow.ribbon.height === 44 && narrow.ribbon.top === 0 &&
      narrow.mainPanel.left === 264 && narrow.mainPanel.top === 44 && narrow.mainPanel.width === 612 && narrow.tabstrip.top === 44 && narrow.tabstrip.left === 264 && narrow.tabstrip.right === 876 &&
      narrow.statusbar.left === 0 && narrow.statusbar.right === 876 && narrow.statusbar.height === 26,
    { root: narrow.root, sidebar: narrow.sidebar, ribbon: narrow.ribbon, mainPanel: narrow.mainPanel, tabstrip: narrow.tabstrip, statusbar: narrow.statusbar });
  check("SC-191-15 1100×700 命令条横向溢出但初始滑块隐藏、高度保持 44px、数据源树未被唤醒",
    narrow.overflow.ribbon.scrollWidth > narrow.overflow.ribbon.clientWidth && narrow.overflow.ribbon.active === false && narrow.ribbon.height === 44 && narrow.overflow.tree.active === false,
    narrow.overflow.ribbon);
  await shot("cr191-software-05-narrow-1100");

  await page.evaluate(() => { document.querySelector(".app-shell > .ribbon").scrollLeft = 56; });
  await wait(80);
  const ribbonScrolling = await metrics();
  check("SC-191-15 窄屏命令条实际横向滚动：仅命令条激活滑块，滚动位移生效，高度/布局不变，树不被唤醒",
    ribbonScrolling.overflow.ribbon.active === true && ribbonScrolling.overflow.ribbon.scrollLeft > 0 && ribbonScrolling.overflow.tree.active === false &&
      ribbonScrolling.ribbon.height === 44 && ribbonScrolling.ribbon.left === narrow.ribbon.left && ribbonScrolling.mainPanel.left === narrow.mainPanel.left && ribbonScrolling.sidebar.top === 0,
    { ribbon: ribbonScrolling.overflow.ribbon, treeActive: ribbonScrolling.overflow.tree.active, ribbonHeight: ribbonScrolling.ribbon.height, mainLeft: ribbonScrolling.mainPanel.left });
  await shot("cr191-software-06-narrow-ribbon-scrolling-active");
  await wait(760);
  const ribbonStopped = await metrics();
  check("SC-191-15 命令条停止滚动 700ms 后滑块隐藏：横向滚动位置保留、高度/布局无跳动",
    ribbonStopped.overflow.ribbon.active === false && ribbonStopped.overflow.ribbon.scrollLeft === ribbonScrolling.overflow.ribbon.scrollLeft && ribbonStopped.ribbon.height === 44 && ribbonStopped.mainPanel.left === narrow.mainPanel.left,
    { ribbon: ribbonStopped.overflow.ribbon, height: ribbonStopped.ribbon.height });
  await shot("cr191-software-07-narrow-ribbon-settled");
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
console.log(`\nCR-191 software verification: ${passed}/${results.length} passed, ${failed} failed, pageErrors=${errors.length}`);
if (failed > 0) process.exitCode = 1;
