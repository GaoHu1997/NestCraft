// CR-199 软件实现隔离验证：esbuild 打包真实 App（真实 CSS、真实 store/window-tabs、真实 DbKitPage）与真实 dbkit mount，
// 在 Edge headless 中以合成 IPC/合成数据源验证「数据源卡片点击 → 顶部对象标签页打开/复用/切换/关闭」。
// 仅验证隔离前端组件与交互，不代表真实 Tauri/WebView2、真实数据库连接/查询或用户验收。
// 运行：node scripts/verify-cr199-software.mjs
import fs from "node:fs";
import path from "node:path";
import http from "node:http";
import { createRequire } from "node:module";
import { chromium } from "file:///C:/Users/gaohu/AppData/Local/npm-cache/_npx/e41f203b7505f1fb/node_modules/playwright/index.mjs";

const require = createRequire(import.meta.url);
const esbuild = require("esbuild");
const root = process.cwd();
const outDir = path.resolve("docs/tmp/cr199-software-build");
const shotDir = path.resolve("docs/Test/screenshots/cr199-software");
fs.mkdirSync(outDir, { recursive: true });
fs.mkdirSync(shotDir, { recursive: true });
for (const f of fs.readdirSync(shotDir)) if (f.endsWith(".png")) fs.unlinkSync(path.join(shotDir, f));

const stubs = {
  "@tauri-apps/api/core": `export class Channel { constructor() { this.onmessage = null; } }
export async function invoke(cmd, args) { return window.__ipc(cmd, args); }
export function convertFileSrc(value) { return value; }`,
  "@tauri-apps/api/event": `export async function listen() { return () => {}; }`,
  "@tauri-apps/api/app": `export async function getVersion() { return "0.0.16"; }`,
  "@tauri-apps/api/window": `export function getCurrentWindow() { return { isMaximized: async () => false, onResized: async () => () => {}, onFocusChanged: async () => () => {}, onCloseRequested: async () => () => {}, minimize: async () => {}, toggleMaximize: async () => {}, startDragging: async () => {}, close: async () => {} }; }`,
};
const plugin = {
  name: "cr199-isolate",
  setup(build) {
    build.onResolve({ filter: /^@tauri-apps\/api\/(core|event|app|window)$/ }, (args) => ({ path: args.path, namespace: "cr199-tauri" }));
    build.onLoad({ filter: /.*/, namespace: "cr199-tauri" }, (args) => ({ contents: stubs[args.path], loader: "js", resolveDir: root }));
    build.onResolve({ filter: /^@\/modules\/chat\/ChatPanel$/ }, () => ({ path: path.resolve(root, "scripts/cr196-harness/chatpanel-stub.tsx") }));
    build.onResolve({ filter: /\?url$/ }, (args) => ({ path: args.path, namespace: "cr199-url" }));
    build.onLoad({ filter: /.*/, namespace: "cr199-url" }, () => ({ contents: "export default '';", loader: "js" }));
  },
};

await esbuild.build({
  entryPoints: [path.resolve(root, "scripts/cr196-harness/harness.tsx")],
  bundle: true, outdir: outDir, format: "esm", jsx: "automatic", splitting: true,
  loader: { ".css": "css", ".woff": "file", ".woff2": "file", ".ttf": "file", ".svg": "file", ".png": "file" },
  assetNames: "[name]",
  plugins: [plugin], define: { "process.env.NODE_ENV": "\"development\"" }, alias: { "@": path.resolve(root, "src") },
  logLevel: "warning",
});
fs.writeFileSync(path.join(outDir, "index.html"), `<!doctype html><html data-theme="light"><head><meta charset="utf-8"><title>CR-199 软件隔离验证</title><link rel="stylesheet" href="harness.css"><link rel="stylesheet" href="fixture.css"></head><body><div id="root"></div><script type="module" src="harness.js"></script></body></html>`, "utf8");
fs.writeFileSync(path.join(outDir, "fixture.css"), `html, body, #root { height: 100%; margin: 0; overflow: hidden; }
body { background: var(--bg); color: var(--ink); font: 13px/1.5 var(--font); }
.ov-stub { padding: 28px 32px; } .ov-stub h1 { margin: 0 0 6px; font-size: 19px; } .ov-stub p { margin: 0; color: var(--muted); }
.stub-chat-head { padding: 14px 18px 4px; font-size: 13px; font-weight: 650; }
.stub-chat-sub { padding: 0 18px; font-size: 10.5px; color: var(--muted); }
`, "utf8");
for (const dir of ["ui", "brand"]) fs.mkdirSync(path.join(outDir, dir), { recursive: true });
if (fs.existsSync("public/ui/icon-sprite.svg")) fs.copyFileSync("public/ui/icon-sprite.svg", path.join(outDir, "ui/icon-sprite.svg"));
if (fs.existsSync("docs/UI/brand-assets-v2/logo-sail.png")) fs.copyFileSync("docs/UI/brand-assets-v2/logo-sail.png", path.join(outDir, "brand/logo-sail.png"));

const mime = { ".js": "text/javascript", ".css": "text/css", ".svg": "image/svg+xml", ".png": "image/png", ".woff2": "font/woff2" };
const server = http.createServer((req, res) => {
  const p = decodeURIComponent(new URL(req.url || "/", "http://127.0.0.1").pathname);
  if (p === "/favicon.ico") { res.statusCode = 204; res.end(); return; }
  try {
    const file = path.join(outDir, p === "/" ? "index.html" : p.replace(/^\//, ""));
    const data = fs.readFileSync(file);
    res.setHeader("content-type", mime[path.extname(p)] || "text/html");
    res.end(data);
  } catch { res.statusCode = 404; res.end("nf"); }
});
await new Promise((resolve) => server.listen(0, "127.0.0.1", resolve));
const base = `http://127.0.0.1:${server.address().port}/`;
const browser = await chromium.launch({ executablePath: "C:/Program Files (x86)/Microsoft/Edge/Application/msedge.exe", headless: true, ignoreDefaultArgs: ["--hide-scrollbars"] });
const page = await browser.newPage({ viewport: { width: 1440, height: 900 }, deviceScaleFactor: 1 });
const errors = [];
page.on("pageerror", (error) => errors.push(`pageerror: ${error.message}`));
page.on("console", (message) => { if (message.type() === "error") errors.push(`console: ${message.text()}`); });
await page.addInitScript({ path: path.resolve(root, "scripts/cr196-harness/mock-ipc.js") });

// 真实 dbkit 在无真实 Tauri bridge 时读取 __PREVIEW_MOCK__（合成数据源与连接回执，不连接真实数据库）。
const dbkitMock = `
if (window.__TAURI_INTERNALS__) window.__TAURI_INTERNALS__.__previewShim = { source: "cr199-dbkit-mock" };
else window.__TAURI_INTERNALS__ = { __previewShim: { source: "cr199-dbkit-mock" } };
window.__PREVIEW_MOCK__ = (() => {
  const databases = ["mysql", "orders", "analytics", "archive", "information_schema"];
  const settings = { font_family: "Microsoft YaHei UI", font_size: 13, grid_font_size: 13, rows_per_page: 100, query_timeout_secs: 30, theme: "light", show_system_tray: false, confirm_on_close: false, auto_complete: true, max_recent: 20, sql_font_family: "Consolas", sql_font_size: 13 };
  const base = { password: "", database: "", file: "", params: "", group: "", read_only: false, keep_alive: false };
  const connections = [
    { ...base, id: "orders", name: "生产订单库", kind: "mysql", host: "127.0.0.1", port: 3306, user: "root" },
    { ...base, id: "analytics", name: "报表统计库", kind: "postgresql", host: "10.0.8.21", port: 5432, user: "report" },
    { ...base, id: "archive", name: "归档库", kind: "mysql", host: "127.0.0.1", port: 3307, user: "archive" },
    { ...base, id: "east-backup", name: "华东生产订单只读备库（MySQL 8.0）", kind: "mysql", host: "10.0.8.60", port: 3306, user: "readonly", read_only: true },
    { ...base, id: "crm", name: "客户中心库", kind: "mysql", host: "127.0.0.1", port: 3306, user: "crm" },
    { ...base, id: "bi", name: "数据仓库", kind: "mysql", host: "127.0.0.1", port: 3306, user: "bi" },
  ];
  return {
    get_settings: () => settings,
    list_connections: () => connections.map((c) => ({ ...c })),
    list_groups: () => [],
    list_favorites: () => [],
    list_recent: () => [],
    datasource_sync_get_config: () => null,
    scheduler_list_jobs: () => [],
    list_jobs: () => [],
    ensure_connection: () => ({ ok: true, message: "连接成功（合成数据）", version: "8.0.36", charset: "utf8mb4" }),
    list_databases: () => databases.map((name) => [name, "database"]),
    open_database: () => ({ ok: true, message: "", version: "", charset: "" }),
    server_info: () => ({ product: "MySQL", version: "8.0.36（合成演示）", host: "127.0.0.1", port: 3306, charset: "utf8mb4", collation: "utf8mb4_0900_ai_ci", uptime: "3 天 4 小时", extra: [] }),
    get_connection_health: (args) => ({ connection_id: args && args.id, generation: "gen-1", enabled: false, resources_pending: false, interval_secs: 30, timeout_secs: 5, state: "unknown", next_due_in_ms: null, last_error: null, probe_skipped_reason: "disabled" }),
    check_connection_health: (args) => ({ connection_id: args && args.id, generation: "gen-1", enabled: false, resources_pending: false, interval_secs: 30, timeout_secs: 5, state: "unknown", next_due_in_ms: null, last_error: null, probe_skipped_reason: "disabled" }),
    open_path_in_explorer: () => null,
  };
})();
`;
await page.addInitScript({ content: dbkitMock });

const checks = [];
const details = {};
const check = (name, ok, detail = null) => { checks.push({ name, ok: Boolean(ok), detail }); if (!ok) throw new Error("FAIL: " + name + (detail ? " | " + JSON.stringify(detail) : "")); };
const sleep = (ms) => page.waitForTimeout(ms);
const shot = async (name) => { await sleep(160); await page.screenshot({ path: path.join(shotDir, name) }); };

const visiblePane = () => page.locator(".nc-window-pane:not([hidden])");
const tabLocator = (key) => page.locator(`.nc-window-tab[data-tab-key="${key}"]`);
const openTabs = () => page.evaluate(() => [...document.querySelectorAll(".nc-window-tabs .nc-window-tab")].map((el) => ({
  key: el.dataset.tabKey,
  label: el.querySelector(".nc-tab-label")?.textContent || "",
  active: el.classList.contains("active"),
  hasClose: Boolean(el.querySelector(".nc-tab-close")),
  title: el.querySelector(".nc-tab-focus")?.getAttribute("title") || "",
  width: Math.round(el.getBoundingClientRect().width * 100) / 100,
})));
const state = () => page.evaluate(() => {
  const shown = (el) => { if (!el) return false; if (el.closest("[hidden]")) return false; const r = el.getBoundingClientRect(); return r.width > 0 && r.height > 0 && getComputedStyle(el).display !== "none"; };
  const panes = [...document.querySelectorAll(".nc-window-pane")].map((el) => ({ hidden: el.hidden, shown: shown(el), keys: [...el.querySelectorAll(".dbkit-root")].length, selectedRoot: el.querySelector(".tree-node.selected .tree-label")?.textContent || "" }));
  const visible = document.querySelector(".nc-window-pane:not([hidden])");
  const manager = visible?.querySelector(".dbkit-root .app-shell.source-manage-mode .source-manager");
  const workspace = visible?.querySelector(".dbkit-root .app-shell.source-workspace-mode");
  const selectedTree = visible?.querySelector(".tree-node.selected .tree-label");
  const tabs = [...document.querySelectorAll(".nc-window-tabs .nc-window-tab")].map((el) => ({ key: el.dataset.tabKey, label: el.querySelector(".nc-tab-label")?.textContent || "", active: el.classList.contains("active"), hasClose: Boolean(el.querySelector(".nc-tab-close")), title: el.querySelector(".nc-tab-focus")?.getAttribute("title") || "", width: Math.round(el.getBoundingClientRect().width * 100) / 100 }));
  return {
    tabs,
    activeTabs: tabs.filter((t) => t.active).map((t) => t.key),
    panes,
    homeShown: shown(document.querySelector(".nc-window-pane .nc-home-window")),
    managerShown: shown(manager),
    managerTitle: manager?.querySelector(".source-manager-titles h1")?.textContent || "",
    managerCardCount: manager?.querySelectorAll(".source-card").length || 0,
    workspaceShown: shown(workspace),
    workspaceRootLabel: selectedTree?.textContent || "",
    workspaceTreeRoots: visible ? [...visible.querySelectorAll(".tree-node[data-id^='conn:']")].filter((el) => !(el.dataset.id || "").includes("/")).map((el) => el.textContent.trim()) : [],
    sourceBackButtons: document.querySelectorAll(".source-back-btn").length,
    dbkitInstallCount: document.querySelectorAll(".dbkit-root .dbkit-app-root").length,
    disconnectCalls: window.__DB_DISCONNECT_CALLS__ || [],
    visiblePaneClasses: visible?.querySelector(".dbkit-root") ? [...visible.querySelector(".dbkit-root").querySelectorAll(".app-shell")].map((el) => el.className) : [],
    modal: (() => { const d = document.querySelector("dialog.modal[open]"); return d ? { title: d.querySelector(".modal-head h2")?.textContent || "", body: d.querySelector(".modal-body")?.textContent || "", buttons: [...d.querySelectorAll(".modal-foot button")].map((b) => b.textContent) } : null; })(),
  };
});
const waitFor = async (fn, timeout = 15000) => {
  const start = Date.now();
  while (Date.now() - start < timeout) {
    if (await fn()) return true;
    await sleep(120);
  }
  return false;
};

suite: try {
  /* ======================= 一、冷启动到数据库管理首页（数据源管理卡片页） ======================= */
  await page.goto(base + "?mode=app", { waitUntil: "load" });
  await page.waitForSelector(".nc-sidebar", { timeout: 30000 });
  await page.evaluate(() => {
    const orig = window.__ipc;
    window.__DB_DISCONNECT_CALLS__ = [];
    window.__ipc = async (cmd, args = {}) => {
      if (cmd === "database_source_disconnect") window.__DB_DISCONNECT_CALLS__.push(args.id || "");
      return orig(cmd, args);
    };
  });
  await page.locator(".nc-nav-list .nav-item").filter({ hasText: "数据库管理" }).click();
  await page.waitForSelector(".dbkit-root .source-card", { timeout: 30000 });
  await sleep(600);
  const s0 = await state();
  check("SC-199-S01 点击主菜单「数据库管理」显示真实数据源管理卡片页：6 张卡片、标题数据源管理、仅首页标签活动、无数据源对象标签", s0.managerShown && s0.managerTitle === "数据源管理" && s0.managerCardCount === 6 && s0.tabs.length === 1 && s0.activeTabs[0] === "home" && s0.workspaceShown === false, s0);
  check("SC-199-S02 宿主嵌入路径无「← 数据源管理」返回按钮（showSourceBack=false 不插入），管理页无工作区壳层残留", s0.sourceBackButtons === 0 && s0.workspaceShown === false, { back: s0.sourceBackButtons });
  await shot("cr199-s01-manager-1440-light.png");

  /* ======================= 二、点击卡片 → 顶部对象标签页 ======================= */
  await visiblePane().locator('.source-card[data-connection-id="orders"]').click();
  const opened = await waitFor(async () => { const s = await state(); return s.workspaceShown && s.activeTabs.includes("database:orders") && s.workspaceRootLabel.includes("生产订单库"); }, 20000);
  await sleep(500);
  const s1 = await state();
  const ordersTab = s1.tabs.find((t) => t.key === "database:orders");
  check("SC-199-S03 点击数据源卡片打开顶部对象标签：database:orders 标签标题=数据源名、带关闭按钮并激活，首页标签保留非活动", opened && ordersTab && ordersTab.label === "生产订单库" && ordersTab.active && ordersTab.hasClose && s1.tabs.length === 2 && s1.activeTabs.includes("database:orders") && !s1.activeTabs.includes("home"), { opened, tabs: s1.tabs, active: s1.activeTabs });
  check("SC-199-S04 标签页显示真实单数据源工作区：仅当前数据源树根、自动选中并展开，左侧无返回按钮", s1.workspaceShown && s1.managerShown === false && s1.workspaceRootLabel.includes("生产订单库") && s1.workspaceTreeRoots.length === 1 && s1.sourceBackButtons === 0, { root: s1.workspaceRootLabel, roots: s1.workspaceTreeRoots, back: s1.sourceBackButtons });
  await shot("cr199-s02-source-tab-open-1440-light.png");

  /* ======================= 三、首页标签切换、标签保留、重复点击复用 ======================= */
  await tabLocator("home").locator(".nc-tab-focus").click();
  await sleep(420);
  const s2 = await state();
  check("SC-199-S05 点击顶部「首页」标签回到数据源管理卡片页：数据源标签保留非活动，工作区隐藏不销毁", s2.managerShown && s2.workspaceShown === false && s2.tabs.length === 2 && s2.activeTabs[0] === "home" && s2.tabs.find((t) => t.key === "database:orders")?.active === false && s2.panes.length === 2, { tabs: s2.tabs, panes: s2.panes });
  await shot("cr199-s03-home-back-tabs-keep.png");
  await visiblePane().locator('.source-card[data-connection-id="orders"]').click();
  await sleep(520);
  const s3 = await state();
  check("SC-199-S06 重复点击已打开的数据源卡片复用既有标签并激活，不产生第二个同名标签", s3.workspaceShown && s3.tabs.filter((t) => t.key.startsWith("database:")).length === 1 && s3.tabs.length === 2 && s3.activeTabs.includes("database:orders") && s3.workspaceRootLabel.includes("生产订单库"), { tabs: s3.tabs });

  /* ======================= 四、多数据源标签与切换 ======================= */
  await tabLocator("home").locator(".nc-tab-focus").click();
  await sleep(420);
  await visiblePane().locator('.source-card[data-connection-id="analytics"]').click();
  const opened2 = await waitFor(async () => { const s = await state(); return s.workspaceShown && s.activeTabs.includes("database:analytics") && s.workspaceRootLabel.includes("报表统计库"); }, 20000);
  await sleep(500);
  const s4 = await state();
  check("SC-199-S07 打开第二个数据源新增并激活 database:analytics 标签，工作区切换为报表统计库，首页与第一个数据源标签保留", opened2 && s4.tabs.length === 3 && s4.tabs.find((t) => t.key === "database:analytics")?.active && s4.tabs.find((t) => t.key === "database:analytics")?.label === "报表统计库" && s4.tabs.find((t) => t.key === "database:orders")?.active === false && s4.workspaceRootLabel.includes("报表统计库") && s4.panes.length === 3, { tabs: s4.tabs, panes: s4.panes, root: s4.workspaceRootLabel });
  await shot("cr199-s04-two-source-tabs-1440-light.png");
  await tabLocator("database:orders").locator(".nc-tab-focus").click();
  await sleep(420);
  const s5 = await state();
  await tabLocator("database:analytics").locator(".nc-tab-focus").click();
  await sleep(420);
  const s6 = await state();
  check("SC-199-S08 多数据源标签切换：各自保留独立工作区实例（3 个窗口 pane 均在 DOM，仅激活标签可见），树根随标签切换互不覆盖",
    s5.workspaceShown && s5.workspaceRootLabel.includes("生产订单库") && s6.workspaceShown && s6.workspaceRootLabel.includes("报表统计库") && s6.panes.length === 3 && s6.dbkitInstallCount === 3,
    { ordersRoot: s5.workspaceRootLabel, analyticsRoot: s6.workspaceRootLabel, panes: s6.panes, dbkitRoots: s6.dbkitInstallCount });

  /* ======================= 五、长名称标签与关闭确认 ======================= */
  await tabLocator("home").locator(".nc-tab-focus").click();
  await sleep(420);
  await visiblePane().locator('.source-card[data-connection-id="east-backup"]').click();
  const opened3 = await waitFor(async () => { const s = await state(); return s.workspaceShown && s.activeTabs.includes("database:east-backup") && s.workspaceRootLabel.includes("华东生产订单只读备库"); }, 20000);
  await sleep(400);
  const s7 = await state();
  const longTab = s7.tabs.find((t) => t.key === "database:east-backup");
  const longLabel = await page.evaluate(() => {
    const el = document.querySelector('.nc-window-tab[data-tab-key="database:east-backup"]');
    if (!el) return null;
    const label = el.querySelector(".nc-tab-label");
    return { title: el.querySelector(".nc-tab-focus")?.getAttribute("title") || "", scrollWidth: label?.scrollWidth || 0, clientWidth: label?.clientWidth || 0 };
  });
  check("SC-199-S09 长数据源名对象标签：标题=完整数据源名称、title 保留全名、宽度受宿主标签上限约束并文本省略",
    opened3 && longTab && longTab.label === "华东生产订单只读备库（MySQL 8.0）" && longTab.width <= 196.5 && longLabel && longLabel.title === longTab.label && longLabel.scrollWidth > longLabel.clientWidth,
    { tab: longTab, label: longLabel });
  await shot("cr199-s05-long-name-tabs-1440-light.png");

  // 关闭当前激活数据源标签：弹出宿主「关闭对象 Tab？」确认框并含数据源断开说明
  await tabLocator("database:analytics").locator(".nc-tab-close").click();
  await page.waitForSelector("dialog.modal[open]", { timeout: 5000 });
  await sleep(180);
  const m1 = await state();
  check("SC-199-S10 点击数据源标签关闭按钮弹出宿主「关闭对象 Tab？」确认框：含数据源断开说明与三按钮，标签尚未移除",
    m1.modal && m1.modal.title === "关闭对象 Tab？" && m1.modal.body.includes("关闭数据源工作区页签会断开该数据源的连接") && m1.modal.buttons.includes("取消") && m1.modal.buttons.includes("释放内存并关闭") && m1.modal.buttons.includes("保留状态并关闭 Tab") && m1.tabs.some((t) => t.key === "database:analytics") && m1.tabs.length === 4,
    m1.modal);
  await shot("cr199-s06-close-confirm-dialog.png");
  await page.locator("dialog.modal[open] .modal-foot button").filter({ hasText: "取消" }).click();
  await sleep(240);
  const m2 = await state();
  check("SC-199-S11 取消关闭：确认框关闭，标签保留且当前工作区不变", m2.modal === null && m2.tabs.length === 4 && m2.activeTabs.includes("database:east-backup") && m2.workspaceRootLabel.includes("华东生产订单只读备库"), { active: m2.activeTabs, modal: m2.modal });

  // 关闭当前激活标签（保留状态并关闭 Tab）
  await tabLocator("database:east-backup").locator(".nc-tab-close").click();
  await page.waitForSelector("dialog.modal[open]", { timeout: 5000 });
  await sleep(150);
  await page.locator("dialog.modal[open] .modal-foot button").filter({ hasText: "保留状态并关闭 Tab" }).click();
  await sleep(520);
  const m3 = await state();
  check("SC-199-S12 选择「保留状态并关闭 Tab」关闭当前激活数据源标签：标签移除、断开调用 east-backup、回到首页数据源管理卡片页",
    m3.modal === null && !m3.tabs.some((t) => t.key === "database:east-backup") && m3.tabs.length === 3 && m3.activeTabs[0] === "home" && m3.managerShown && m3.disconnectCalls.includes("east-backup"),
    { tabs: m3.tabs, active: m3.activeTabs, calls: m3.disconnectCalls, manager: m3.managerShown });
  await shot("cr199-s07-closed-back-home-1440-light.png");

  // 关闭非激活标签（释放内存并关闭）
  await tabLocator("database:orders").locator(".nc-tab-focus").click();
  await sleep(420);
  await tabLocator("database:analytics").locator(".nc-tab-close").click();
  await page.waitForSelector("dialog.modal[open]", { timeout: 5000 });
  await sleep(150);
  await page.locator("dialog.modal[open] .modal-foot button").filter({ hasText: "释放内存并关闭" }).click();
  await sleep(520);
  const m4 = await state();
  check("SC-199-S13 关闭非激活数据源标签（释放内存并关闭）：移除该标签并断开调用 analytics，当前仍为生产订单库工作区，analytics pane 已从 DOM 释放（余首页/orders/热备 east-backup 三 pane）",
    m4.modal === null && !m4.tabs.some((t) => t.key === "database:analytics") && m4.tabs.length === 2 && m4.activeTabs.includes("database:orders") && m4.workspaceShown && m4.workspaceRootLabel.includes("生产订单库") && m4.disconnectCalls.includes("analytics") && m4.panes.length === 3 && !m4.panes.some((p) => p.selectedRoot.includes("报表统计库")),
    { tabs: m4.tabs, active: m4.activeTabs, calls: m4.disconnectCalls, panes: m4.panes, root: m4.workspaceRootLabel });

  /* ======================= 六、窄屏与数据源管理页按需滚动 ======================= */
  await page.setViewportSize({ width: 1100, height: 400 });
  await sleep(320);
  await tabLocator("home").locator(".nc-tab-focus").click();
  await sleep(420);
  const scrollInfo = await page.evaluate(() => {
    const pane = document.querySelector(".nc-window-pane:not([hidden])");
    const manager = pane?.querySelector(".app-shell.source-manage-mode .source-manager");
    const grid = manager?.querySelector(".source-card-grid");
    if (!manager || !grid) return null;
    return { scrollHeight: manager.scrollHeight, clientHeight: manager.clientHeight, scrollWidth: manager.scrollWidth, clientWidth: manager.clientWidth, cards: grid.querySelectorAll(".source-card").length, cols: new Set([...grid.querySelectorAll(".source-card")].map((c) => Math.round(c.getBoundingClientRect().left))).size };
  });
  await page.mouse.move(680, 230);
  await page.mouse.wheel(0, 260);
  await sleep(90);
  const scrollActive = await page.evaluate(() => {
    const manager = document.querySelector(".nc-window-pane:not([hidden]) .app-shell.source-manage-mode .source-manager");
    return { top: manager?.scrollTop || 0, active: manager?.classList.contains("scrollbar-active") || false, width: manager?.clientWidth || 0 };
  });
  await sleep(850);
  const scrollSettled = await page.evaluate(() => {
    const manager = document.querySelector(".nc-window-pane:not([hidden]) .app-shell.source-manage-mode .source-manager");
    return { top: manager?.scrollTop || 0, active: manager?.classList.contains("scrollbar-active") || false, width: manager?.clientWidth || 0 };
  });
  check("SC-199-S14 数据源管理卡片页在 1100×400 下可滚动且遵循 UI-SCROLL-001：初始隐藏、滚动显示、停止 700ms 隐藏、宽度与位置保持",
    scrollInfo && scrollInfo.scrollHeight > scrollInfo.clientHeight && scrollInfo.scrollWidth <= scrollInfo.clientWidth && scrollInfo.cards === 6 && scrollInfo.cols >= 2 && scrollActive.top > 0 && scrollActive.active === true && scrollSettled.active === false && scrollSettled.top === scrollActive.top && scrollActive.width === scrollInfo.clientWidth && scrollSettled.width === scrollInfo.clientWidth,
    { scrollInfo, scrollActive, scrollSettled });
  await shot("cr199-s08-manager-scroll-1100x400.png");
  await visiblePane().locator('.source-card[data-connection-id="orders"]').click();
  await waitFor(async () => { const s = await state(); return s.workspaceShown && s.activeTabs.includes("database:orders"); }, 10000);
  await sleep(420);
  const narrow = await state();
  const narrowGeom = await page.evaluate(() => {
    const visible = document.querySelector(".nc-window-pane:not([hidden])");
    const tree = visible?.querySelector(".app-shell.source-workspace-mode > .workarea > .sidebar");
    const ribbon = visible?.querySelector(".app-shell.source-workspace-mode > .ribbon");
    const status = visible?.querySelector(".app-shell.source-workspace-mode > .statusbar");
    const root = visible?.querySelector(".dbkit-root");
    const r = (el) => el ? el.getBoundingClientRect() : null;
    const t = r(tree), b = r(ribbon), st = r(status), ro = r(root);
    return t && b && st && ro ? { treeW: Math.round(t.width), treeTop: Math.round(t.top - ro.top), ribbonH: Math.round(b.height), ribbonLeft: Math.round(b.left - ro.left), statusBottomGap: Math.round(ro.bottom - st.bottom), back: document.querySelectorAll(".source-back-btn").length } : null;
  });
  check("SC-199-S15 1100×400 窄屏：对象标签页正常打开，工作区继承 v28 壳层（树宽 264、树顶与命令条对齐、命令条高 44 且左缘在树右缘、状态栏贴底）",
    narrow.workspaceShown && narrowGeom && narrowGeom.treeW === 264 && narrowGeom.treeTop === 0 && narrowGeom.ribbonH === 44 && narrowGeom.ribbonLeft === 264 && narrowGeom.statusBottomGap === 0 && narrowGeom.back === 0,
    { geom: narrowGeom, tabs: narrow.tabs });
  await shot("cr199-s09-narrow-source-1100x400.png");
} catch (error) {
  try {
    await page.screenshot({ path: path.join(shotDir, "cr199-debug.png") });
    console.log("DEBUG", JSON.stringify(await page.evaluate(() => ({
      url: location.href,
      activeNav: document.querySelector(".nc-nav-list .nav-item.active")?.textContent || "",
      bootError: document.querySelector(".dbkit-boot-error")?.textContent || "",
      hasPreviewMock: typeof window.__PREVIEW_MOCK__,
      previewKeys: Object.keys(window.__PREVIEW_MOCK__ || {}).slice(0, 8),
      hasIpc: typeof window.__ipc,
      internals: typeof window.__TAURI_INTERNALS__,
      dbkitRoots: document.querySelectorAll(".dbkit-root").length,
      dbkitAppRoots: document.querySelectorAll(".dbkit-root .dbkit-app-root").length,
      shellClass: document.querySelector(".dbkit-root .app-shell")?.className || "",
      cards: document.querySelectorAll(".source-card").length,
      managerHtml: document.querySelector(".dbkit-root")?.innerHTML.slice(0, 400) || "",
      tabs: [...document.querySelectorAll(".nc-window-tab")].map((el) => el.dataset.tabKey),
    })), null, 2));
  } catch (debugError) { console.log("DEBUG failed", debugError); }
  errors.push(`test-crash: ${error instanceof Error ? error.stack || error.message : String(error)}`);
  checks.push({ name: "验证脚本完整执行", ok: false, detail: String(error) });
} finally {
  await browser.close();
  server.close();
}

const failed = checks.filter((c) => !c.ok).length;
const summary = { time: new Date().toISOString(), passed: checks.length - failed, failed, total: checks.length, errors, checks };
fs.writeFileSync(path.join(shotDir, "results.json"), JSON.stringify(summary, null, 2));
console.log(`\nCR-199 software verification: ${summary.passed}/${summary.total} passed, ${failed} failed, pageErrors=${errors.length}`);
for (const c of checks) console.log(`${c.ok ? "PASS" : "FAIL"} ${c.name}${c.detail ? " :: " + JSON.stringify(c.detail) : ""}`);
if (failed > 0 || errors.length > 0) process.exitCode = 1;
