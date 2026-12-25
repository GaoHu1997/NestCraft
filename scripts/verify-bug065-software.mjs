// BUG-065 软件隔离验证：真实 dbkit mount（真实 CSS + 真实 SearchableSelect/SearchableInput）与真实编排 NodeInspector 同页，
// 验证搜索增强只作用于数据库根容器、宿主下拉保持原生且 dbkit 下拉样式正确、卸载后监听释放。
// 仅隔离前端组件验证，不代表真实 Tauri/WebView2 或真实数据库。运行：node scripts/verify-bug065-software.mjs
import fs from "node:fs";
import path from "node:path";
import http from "node:http";
import { createRequire } from "node:module";
import { chromium } from "file:///C:/Users/gaohu/AppData/Local/npm-cache/_npx/e41f203b7505f1fb/node_modules/playwright/index.mjs";

const require = createRequire(import.meta.url);
const esbuild = require("esbuild");
const root = process.cwd();
const outDir = path.resolve("docs/tmp/bug065-software-build");
const shotDir = path.resolve("docs/Test/screenshots/bug065-software");
fs.mkdirSync(outDir, { recursive: true });
fs.mkdirSync(shotDir, { recursive: true });
for (const f of fs.readdirSync(shotDir)) if (f.endsWith(".png")) fs.unlinkSync(path.join(shotDir, f));

const stubs = {
  "@tauri-apps/api/core": `export class Channel { constructor() { this.onmessage = null; } }
export async function invoke(cmd, args) {
  if (cmd === "orchestration_files") return [];
  if (cmd === "orchestration_node_command_capabilities") return { projectId: "p", installations: [], programs: [], canRegister: false, selectedInstallationId: null, trustedPrograms: [], registryBlockers: [], workDirectory: "node.root", shellAllowed: false, automaticTrust: false };
  if (typeof window.__BUG065_IPC__ === "function") return window.__BUG065_IPC__(cmd, args);
  return null;
}
export function convertFileSrc(value) { return value; }`,
  "@tauri-apps/api/event": `export async function listen() { return () => {}; }`,
  "@tauri-apps/api/app": `export async function getVersion() { return "0.0.16"; }`,
  "@tauri-apps/api/window": `export function getCurrentWindow() { return { isMaximized: async () => false, onResized: async () => () => {}, onFocusChanged: async () => () => {}, onCloseRequested: async () => () => {}, minimize: async () => {}, toggleMaximize: async () => {}, startDragging: async () => {}, close: async () => {} }; }`,
  "@tauri-apps/plugin-dialog": `export async function open() { return null; } export async function save() { return null; }`,
};
const plugin = {
  name: "bug065-isolate",
  setup(build) {
    build.onResolve({ filter: /^@tauri-apps\/api\/(core|event|app|window)$/ }, (args) => ({ path: args.path, namespace: "bug065-tauri" }));
    build.onResolve({ filter: /^@tauri-apps\/plugin-dialog$/ }, (args) => ({ path: args.path, namespace: "bug065-tauri" }));
    build.onLoad({ filter: /.*/, namespace: "bug065-tauri" }, (args) => ({ contents: stubs[args.path], loader: "js", resolveDir: root }));
    build.onResolve({ filter: /\?url$/ }, (args) => ({ path: args.path, namespace: "bug065-url" }));
    build.onLoad({ filter: /.*/, namespace: "bug065-url" }, () => ({ contents: "export default '';", loader: "js" }));
  },
};

await esbuild.build({
  entryPoints: [path.resolve(root, "scripts/bug065-harness.tsx")],
  bundle: true, outdir: outDir, format: "esm", jsx: "automatic", splitting: true,
  loader: { ".css": "css", ".woff": "file", ".woff2": "file", ".ttf": "file", ".svg": "file", ".png": "file" },
  assetNames: "[name]",
  plugins: [plugin], define: { "process.env.NODE_ENV": "\"development\"" }, alias: { "@": path.resolve(root, "src") },
  logLevel: "warning",
});
fs.writeFileSync(path.join(outDir, "index.html"), `<!doctype html><html data-theme="light"><head><meta charset="utf-8"><title>BUG-065 软件隔离验证</title><link rel="stylesheet" href="bug065-harness.css"><link rel="stylesheet" href="fixture.css"></head><body><div id="root"></div><script type="module" src="bug065-harness.js"></script></body></html>`, "utf8");
fs.writeFileSync(path.join(outDir, "fixture.css"), `html, body, #root { height: 100%; margin: 0; overflow: hidden; }
body { background: var(--bg); color: var(--ink); font: 13px/1.5 var(--font); }
`, "utf8");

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

const dbkitMock = `
window.__TAURI_INTERNALS__ = { __previewShim: { source: "bug065-dbkit-mock" } };
window.__PREVIEW_MOCK__ = (() => {
  const databases = ["mysql", "orders", "analytics", "information_schema"];
  const settings = { font_family: "Microsoft YaHei UI", font_size: 13, grid_font_size: 13, rows_per_page: 100, query_timeout_secs: 30, theme: "light", show_system_tray: false, confirm_on_close: false, auto_complete: true, max_recent: 20, sql_font_family: "Consolas", sql_font_size: 13 };
  const base = { password: "", database: "", file: "", params: "", group: "", read_only: false, keep_alive: false };
  const connections = [
    { ...base, id: "orders", name: "生产订单库", kind: "mysql", host: "127.0.0.1", port: 3306, user: "root" },
    { ...base, id: "analytics", name: "报表统计库", kind: "postgresql", host: "10.0.8.21", port: 5432, user: "report" },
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
const waitFor = async (fn, timeout = 15000) => {
  const start = Date.now();
  while (Date.now() - start < timeout) {
    if (await fn()) return true;
    await sleep(120);
  }
  return false;
};

try {
  await page.goto(base, { waitUntil: "load" });
  await page.waitForFunction(() => Boolean(window.__BUG065__), { timeout: 20000 });
  const ready = await page.evaluate(async () => { try { await window.__BUG065__.ready; return { ok: true }; } catch (error) { return { ok: false, error: String(error) }; } });
  check("BUG065-01 真实 dbkit mount 挂载成功", ready.ok, ready);
  await page.waitForSelector(".dbkit-root .app-shell.source-workspace-mode", { timeout: 30000 });
  await page.waitForSelector("#outside-select");
  check("BUG065-02 真实编排 NodeInspector 与 dbkit 同页渲染（截图基线）", await page.locator("#outside-host #orch-cli").count() === 1 && await page.locator("#outside-host #orch-model").count() === 1);
  await shot("bug065-01-before-open.png");

  const probeOutside = () => page.evaluate(() => {
    const select = document.getElementById("outside-select");
    const input = document.getElementById("outside-input");
    const pointer = new PointerEvent("pointerdown", { bubbles: true, cancelable: true, button: 0, pointerType: "mouse" });
    const down = new MouseEvent("mousedown", { bubbles: true, cancelable: true, button: 0 });
    const click = new MouseEvent("click", { bubbles: true, cancelable: true, button: 0, detail: 1 });
    select.dispatchEvent(pointer);
    select.dispatchEvent(down);
    select.dispatchEvent(click);
    input.dispatchEvent(new PointerEvent("pointerdown", { bubbles: true, cancelable: true, button: 0, pointerType: "mouse" }));
    return {
      pointerPrevented: pointer.defaultPrevented,
      mousePrevented: down.defaultPrevented,
      clickPrevented: click.defaultPrevented,
      expanded: select.getAttribute("aria-expanded"),
      controls: select.getAttribute("aria-controls"),
      selectPopoverCount: document.querySelectorAll(".searchable-select-popover").length,
      inputPopoverCount: document.querySelectorAll(".searchable-input-popover").length,
      inputList: input.getAttribute("list"),
      inputRole: input.getAttribute("role"),
      inputExpanded: input.getAttribute("aria-expanded"),
    };
  });
  const outsideBefore = await probeOutside();
  check("BUG065-03 dbkit 挂载后宿主原生 select 不被接管：不阻止指针事件、无增强属性/浮层", !outsideBefore.pointerPrevented && !outsideBefore.mousePrevented && !outsideBefore.clickPrevented && outsideBefore.expanded === null && outsideBefore.controls === null && outsideBefore.selectPopoverCount === 0, outsideBefore);
  check("BUG065-04 dbkit 挂载后宿主 input[list] 不被接管：保留 datalist、无增强角色/浮层", outsideBefore.inputPopoverCount === 0 && outsideBefore.inputList === "outside-datalist" && outsideBefore.inputRole === null && outsideBefore.inputExpanded === null, outsideBefore);
  const orchProbe = await page.evaluate(() => {
    const select = document.getElementById("orch-model");
    const pointer = new PointerEvent("pointerdown", { bubbles: true, cancelable: true, button: 0, pointerType: "mouse" });
    const down = new MouseEvent("mousedown", { bubbles: true, cancelable: true, button: 0 });
    select.dispatchEvent(pointer);
    select.dispatchEvent(down);
    return { pointerPrevented: pointer.defaultPrevented, mousePrevented: down.defaultPrevented, expanded: select.getAttribute("aria-expanded"), popoverCount: document.querySelectorAll(".searchable-select-popover").length };
  });
  check("BUG065-05 编排节点「模型」原生 select 保持原样（截图对应字段）", !orchProbe.pointerPrevented && !orchProbe.mousePrevented && orchProbe.expanded === null && orchProbe.popoverCount === 0, orchProbe);

  await page.locator('.dbkit-root .ribbon-btn[aria-label="新建查询"]').click();
  const hasQuerySelect = await waitFor(async () => await page.locator(".dbkit-root .query-runbar select.run-select").count() > 0);
  check("BUG065-06 dbkit 进入查询工作区并渲染真实 select", hasQuerySelect);
  const dbSelect = page.locator(".dbkit-root .query-runbar select.run-select").first();
  await dbSelect.scrollIntoViewIfNeeded();
  await dbSelect.click();
  await page.waitForSelector(".searchable-select-popover", { timeout: 5000 });
  const dbState = await page.evaluate(() => {
    const panel = document.querySelector(".searchable-select-popover");
    const list = panel?.querySelector(".searchable-select-list");
    const search = panel?.querySelector(".searchable-select-search");
    const style = panel ? getComputedStyle(panel) : null;
    const listStyle = list ? getComputedStyle(list) : null;
    const searchStyle = search ? getComputedStyle(search) : null;
    return {
      insideDbkitRoot: Boolean(panel?.closest(".dbkit-root")),
      parentClass: panel?.parentElement?.className || "",
      borderRadius: style?.borderTopLeftRadius,
      borderWidth: style?.borderTopWidth,
      backgroundColor: style?.backgroundColor,
      position: style?.position,
      listStyleType: listStyle?.listStyleType,
      listPaddingLeft: listStyle?.paddingLeft,
      optionCount: list?.querySelectorAll(".searchable-select-option").length || 0,
      searchPlaceholder: search?.getAttribute("placeholder") || "",
      searchBorderRadius: searchStyle?.borderTopLeftRadius,
      panelWidth: Math.round(panel?.getBoundingClientRect().width || 0),
    };
  });
  check("BUG065-07 dbkit 搜索下拉浮层挂在 .dbkit-root 内，样式生效（圆角/边框/无圆点列表/搜索框样式）",
    dbState.insideDbkitRoot && dbState.borderRadius === "4px" && dbState.borderWidth === "1px" && dbState.listStyleType === "none" && dbState.listPaddingLeft === "0px" && dbState.optionCount > 0 && dbState.searchPlaceholder.includes("输入搜索") && dbState.searchBorderRadius === "3px", dbState);
  await shot("bug065-02-dbkit-searchable-open.png");
  const beforeValue = await dbSelect.inputValue();
  const secondOption = page.locator(".searchable-select-popover .searchable-select-option").nth(1);
  const optionText = await secondOption.innerText();
  await secondOption.click();
  await sleep(120);
  const afterValue = await dbSelect.inputValue();
  check("BUG065-08 dbkit 搜索下拉仍可选择并回写原 select、关闭浮层", afterValue !== beforeValue && await page.locator(".searchable-select-popover").count() === 0, { beforeValue, afterValue, optionText });

  const outsideAfter = await probeOutside();
  check("BUG065-09 dbkit 下拉交互后宿主下拉仍保持原生（无全局劫持残留）", !outsideAfter.pointerPrevented && outsideAfter.expanded === null && outsideAfter.selectPopoverCount === 0 && outsideAfter.inputPopoverCount === 0, outsideAfter);

  await page.evaluate(() => window.__BUG065__.dispose());
  await sleep(120);
  const disposedState = await page.evaluate(() => {
    const select = document.createElement("select");
    select.innerHTML = '<option value="a">A</option><option value="b">B</option>';
    document.querySelector(".dbkit-root").appendChild(select);
    const pointer = new PointerEvent("pointerdown", { bubbles: true, cancelable: true, button: 0, pointerType: "mouse" });
    select.dispatchEvent(pointer);
    return { prevented: pointer.defaultPrevented, popoverCount: document.querySelectorAll(".searchable-select-popover").length, expanded: select.getAttribute("aria-expanded") };
  });
  check("BUG065-10 卸载 dbkit 后监听已释放：旧根容器内新建 select 不再被增强", !disposedState.prevented && disposedState.popoverCount === 0 && disposedState.expanded === null, disposedState);
  const outsideFinal = await probeOutside();
  check("BUG065-11 卸载后宿主 select / input[list] 保持原生", !outsideFinal.pointerPrevented && outsideFinal.expanded === null && outsideFinal.selectPopoverCount === 0 && outsideFinal.inputPopoverCount === 0, outsideFinal);
  check("BUG065-12 全流程 0 页面异常/控制台错误", errors.length === 0, errors);
  console.log(JSON.stringify({ checks: checks.length, failed: 0, errors, shots: shotDir }));
} catch (error) {
  console.error(error);
  console.error("page errors:", errors);
  process.exitCode = 1;
} finally {
  await browser.close();
  server.close();
  fs.writeFileSync(path.join(shotDir, "results.json"), JSON.stringify({ checks, errors, failed: checks.filter((c) => !c.ok).length }, null, 2) + "\n");
}
