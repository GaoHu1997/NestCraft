// CR-198 软件实现隔离验证：esbuild 打包真实 App（含真实 CSS）与合成内存后端（mock __ipc），
// 在 Edge headless 中验证默认首页为工作区（冷启动初始页）、普通/极窄/390、切页与返回、无页面记忆。
// 仅验证前端组件交互，不代表真实 Tauri/WebView2、真实数据库/会话或用户验收。
import fs from "node:fs";
import path from "node:path";
import http from "node:http";
import crypto from "node:crypto";
import { createRequire } from "node:module";
import { chromium } from "file:///C:/Users/gaohu/AppData/Local/npm-cache/_npx/e41f203b7505f1fb/node_modules/playwright/index.mjs";

const require = createRequire(import.meta.url);
const esbuild = require("esbuild");
const root = process.cwd();
const outDir = path.resolve("docs/tmp/cr198-software-build");
const shotDir = path.resolve("docs/Test/screenshots/cr198-software");
fs.mkdirSync(outDir, { recursive: true });
fs.mkdirSync(shotDir, { recursive: true });
for (const f of fs.readdirSync(shotDir)) if (f.endsWith(".png")) fs.unlinkSync(path.join(shotDir, f));

const stubs = {
  "@tauri-apps/api/core": `export class Channel { constructor() { this.onmessage = null; } }
export async function invoke(cmd, args) { return window.__ipc(cmd, args); }
export function convertFileSrc(value) { return value; }`,
  "@tauri-apps/api/event": `export async function listen() { return () => {}; }`,
  "@tauri-apps/api/app": `export async function getVersion() { return "0.0.16"; }`,
  "@tauri-apps/api/window": `export function getCurrentWindow() { return { isMaximized: async () => false, onResized: async () => () => {}, onFocusChanged: async () => () => {}, minimize: async () => {}, toggleMaximize: async () => {}, startDragging: async () => {}, close: async () => {} }; }`,
};
const plugin = {
  name: "cr198-isolate",
  setup(build) {
    build.onResolve({ filter: /^@tauri-apps\/api\/(core|event|app|window)$/ }, (args) => ({ path: args.path, namespace: "cr198-tauri" }));
    build.onLoad({ filter: /.*/, namespace: "cr198-tauri" }, (args) => ({ contents: stubs[args.path], loader: "js", resolveDir: root }));
    build.onResolve({ filter: /^@\/modules\/chat\/ChatPanel$/ }, () => ({ path: path.resolve(root, "scripts/cr196-harness/chatpanel-stub.tsx") }));
    build.onResolve({ filter: /\?url$/ }, (args) => ({ path: args.path, namespace: "cr198-url" }));
    build.onLoad({ filter: /.*/, namespace: "cr198-url" }, () => ({ contents: "export default '';", loader: "js" }));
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
fs.writeFileSync(path.join(outDir, "index.html"), `<!doctype html><html data-theme="light"><head><meta charset="utf-8"><title>CR-198 软件隔离验证</title><link rel="stylesheet" href="harness.css"><link rel="stylesheet" href="fixture.css"></head><body><div id="root"></div><script type="module" src="harness.js"></script></body></html>`, "utf8");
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
const page = await browser.newPage({ viewport: { width: 1440, height: 900 }, deviceScaleFactor: 2 });
const errors = [];
page.on("pageerror", (e) => errors.push(String(e)));
await page.addInitScript({ path: path.resolve(root, "scripts/cr196-harness/mock-ipc.js") });

const checks = [];
const check = (name, ok, detail = "") => { if (!ok) throw new Error("FAIL: " + name + (detail ? " | " + detail : "")); checks.push(name); };
const sleep = (ms) => page.waitForTimeout(ms);
const fresh = async (width = 1440, height = 900, extra = "") => {
  await page.setViewportSize({ width, height });
  await page.goto(base + "?mode=app" + extra, { waitUntil: "load" });
  await page.waitForSelector(".nc-sidebar", { timeout: 20000 });
  await sleep(300);
};
const shot = async (name, selector = null) => { await sleep(160); if (selector) await page.locator(selector).screenshot({ path: path.join(shotDir, name) }); else await page.screenshot({ path: path.join(shotDir, name) }); };
const navButton = (label) => page.locator(".nc-nav-list .nav-item").filter({ hasText: label });
const state = () => page.evaluate(() => {
  const side = document.querySelector(".nc-sidebar");
  const act = [...side.querySelectorAll(".nav-item.active")];
  const rect = (sel) => { const el = document.querySelector(sel); return el ? Math.round(el.getBoundingClientRect().width) : null; };
  const shown = (sel) => { const el = document.querySelector(sel); if (!el) return false; if (el.closest("[hidden]")) return false; const r = el.getBoundingClientRect(); return r.width > 0 && r.height > 0 && getComputedStyle(el).display !== "none"; };
  const toggle = document.getElementById("navToggle");
  return {
    navW: Math.round(side.getBoundingClientRect().width),
    navLabels: [...side.querySelectorAll(".nav-item")].map((b) => (b.querySelector("span:not(.nc-nav-count)") || b).textContent.trim()),
    activeLabels: act.map((b) => (b.querySelector("span:not(.nc-nav-count)") || b).textContent.trim()),
    activeCurrent: act.map((b) => b.getAttribute("aria-current")),
    currentCount: side.querySelectorAll('.nav-item[aria-current="page"]').length,
    toggleDisplay: toggle ? getComputedStyle(toggle).display : "none",
    treeW: rect(".ws-tree"), convW: rect(".ws-conv"),
    treeShown: shown(".ws-tree"), convShown: shown(".ws-conv"),
    wsShell: !!document.querySelector(".ws-shell"),
    emptyText: document.querySelector(".ws-tree .ws-empty")?.innerText.replace(/\s+/g, " ").trim() || "",
    addEntry: [...document.querySelectorAll(".ws-tree button, .ws-conv button")].some((b) => ((b.getAttribute("aria-label") || "") + (b.textContent || "")).includes("添加项目")),
    projects: [...document.querySelectorAll(".ws-proj")].map((p) => p.dataset.project),
    rows: document.querySelectorAll(".ws-sess").length,
    activeSession: document.querySelector(".ws-sess.active")?.dataset.session || null,
    scheduleShown: shown(".ov-schedule"), usageShown: shown(".ov-usage"),
    scheduleMounted: !!document.querySelector(".ov-schedule"), usageMounted: !!document.querySelector(".ov-usage"),
    homeTab: document.querySelector(".nc-window-tab.home-tab .nc-tab-label")?.textContent || "",
    homeTabCurrent: document.querySelector(".nc-window-tab.home-tab .nc-tab-focus")?.getAttribute("aria-current"),
    docX: document.documentElement.scrollWidth - document.documentElement.clientWidth,
    usageCalls: window.__db.calls.filter((c) => c.startsWith("usage") || c.includes("usage")).length,
  };
});
const activeIs = async (s, label) => s.currentCount === 1 && s.activeLabels.length === 1 && s.activeLabels[0] === label && s.activeCurrent[0] === "page";

suite: try {
  /* ======================= 一、冷启动默认首页（空工作区，1440×900 浅色） ======================= */
  await fresh();
  await page.waitForSelector(".ws-shell", { timeout: 20000 });
  await sleep(260);
  const d0 = await state();
  check("CR-198 AC-01 真实 App 冷启动首屏：主菜单唯一活动项=工作区（aria-current=page），当前渲染工作区页", d0.navW === 224 && d0.navLabels.join("|") === "用量统计|日程|工作区|项目管理|知识库|服务器管理|数据库管理" && await activeIs(d0, "工作区") && d0.wsShell && d0.treeShown && d0.convShown, JSON.stringify(d0));
  check("CR-198 AC-01 日程不再为默认页：未挂载 .ov-schedule、未请求 usage，顶栏「首页」页签为当前窗口", d0.scheduleMounted === false && d0.usageMounted === false && d0.usageCalls === 0 && d0.homeTab === "首页" && d0.homeTabCurrent === "page", JSON.stringify(d0));
  check("CR-198 AC-02 默认工作区 1440×900 几何：主菜单 224 + 左树 288 + 会话区 928，无横向溢出；空工作区显示既有空态与添加入口", d0.treeW === 288 && d0.convW === 928 && d0.docX === 0 && d0.emptyText.includes("工作区还没有项目") && d0.addEntry, JSON.stringify(d0));
  await shot("01-default-workspace-empty-light.png");

  await page.getByRole("button", { name: "切换主题", exact: true }).click();
  await sleep(220);
  const dDark = await state();
  const theme = await page.evaluate(() => document.documentElement.dataset.theme);
  check("CR-198 AC-02 默认工作区切深色主题：仍为工作区唯一活动项、内容可见", theme === "dark" && await activeIs(dDark, "工作区") && dDark.treeShown && dDark.convShown, JSON.stringify({ theme, dDark }));
  await shot("02-default-workspace-empty-dark.png");

  await page.locator("#navToggle").click();
  await sleep(260);
  const dNarrow = await state();
  check("CR-198 AC-02 默认工作区折叠为极窄 64px：活动项仍为工作区、左树 288、会话区增宽至 1088、无横向溢出", dNarrow.navW === 64 && await activeIs(dNarrow, "工作区") && dNarrow.treeW === 288 && dNarrow.convW === 1088 && dNarrow.treeShown && dNarrow.convShown && dNarrow.docX === 0, JSON.stringify(dNarrow));
  await shot("03-default-workspace-empty-narrow.png");

  /* ======================= 二、390×844 冷启动默认工作区 ======================= */
  await fresh(390, 844);
  await page.waitForSelector(".ws-shell", { timeout: 20000 });
  await sleep(260);
  const d390 = await state();
  check("CR-198 AC-02 390×844 冷启动：固定极窄 64px（折叠按钮隐藏）、唯一活动项工作区、左树单栏 326px 占满、会话区隐藏、无横向溢出", d390.navW === 64 && d390.toggleDisplay === "none" && await activeIs(d390, "工作区") && d390.treeShown && d390.treeW === 326 && !d390.convShown && d390.docX === 0, JSON.stringify(d390));
  await shot("04-default-workspace-390.png");

  /* ======================= 三、有数据工作区为默认首页 + 其它入口切换/返回/保活/无记忆 ======================= */
  await fresh(1440, 900, "&seed=workspace");
  await page.waitForSelector(".ws-proj", { timeout: 20000 });
  await sleep(420);
  const s0 = await state();
  check("CR-198 AC-01/02 有数据冷启动：默认直接进入工作区（4 个项目、13 条可见会话、当前选中 s1），主菜单唯一活动项工作区，未挂载日程", await activeIs(s0, "工作区") && s0.scheduleMounted === false && s0.projects.join(",") === "p1,p2,p3,p4" && s0.rows === 13 && s0.activeSession === "s1" && s0.treeW === 288 && s0.convW === 928 && s0.docX === 0, JSON.stringify(s0));
  await shot("05-default-workspace-populated-light.png");

  await page.locator('.ws-sess[data-session="s2"]').click();
  await page.waitForSelector('.ws-sess.active[data-session="s2"]');
  await sleep(220);
  const sPicked = await state();
  check("CR-198 默认工作区可正常选择会话：s2 成为当前会话", sPicked.activeSession === "s2" && await activeIs(sPicked, "工作区"), JSON.stringify({ activeSession: sPicked.activeSession }));
  await page.evaluate(() => { window.__wsEl = document.querySelector(".ws-shell"); window.__wsEl.__mark = 42; });
  const sameWs = () => page.evaluate(() => { const el = document.querySelector(".ws-shell"); return { sameEl: el === window.__wsEl, mark: el?.__mark ?? null, selected: el?.dataset.wsSelected ?? null }; });

  await navButton("日程").click();
  await page.waitForSelector(".ov-schedule");
  await sleep(260);
  const sSchedule = await state();
  const wsAfterSchedule = await sameWs();
  check("CR-198 AC-03 从默认工作区进入日程：日程页可见且唯一活动项=日程，工作区隐藏并保留同一实例与选中会话 s2", await activeIs(sSchedule, "日程") && sSchedule.scheduleShown && !sSchedule.treeShown && sSchedule.wsShell && wsAfterSchedule.sameEl && wsAfterSchedule.mark === 42 && wsAfterSchedule.selected === "s2", JSON.stringify({ active: sSchedule.activeLabels, scheduleShown: sSchedule.scheduleShown, treeShown: sSchedule.treeShown, wsAfterSchedule }));
  await shot("06-after-navigate-schedule.png");

  await page.locator(".nc-window-tab.home-tab .nc-tab-focus").click();
  await sleep(200);
  const sHomeTab = await state();
  check("CR-198 AC-04 顶栏「首页」页签保持现行语义：点击首页不强制把首页窗口当前页重置为工作区（仍为日程）", await activeIs(sHomeTab, "日程") && sHomeTab.scheduleShown && sHomeTab.homeTabCurrent === "page", JSON.stringify({ active: sHomeTab.activeLabels, scheduleShown: sHomeTab.scheduleShown }));

  await navButton("用量统计").click();
  await page.waitForSelector(".ov-usage");
  await sleep(220);
  const sUsage = await state();
  check("CR-198 AC-03 从日程切换用量统计：用量页可见且唯一活动项=用量统计，日程隐藏保活", await activeIs(sUsage, "用量统计") && sUsage.usageShown && !sUsage.scheduleShown, JSON.stringify({ active: sUsage.activeLabels, usageShown: sUsage.usageShown, scheduleShown: sUsage.scheduleShown }));
  await shot("07-after-navigate-usage.png");

  const homePages = [["项目管理", "projects"], ["知识库", "knowledge"], ["服务器管理", "servers"]];
  const switched = [];
  for (const [label] of homePages) {
    await navButton(label).click();
    await sleep(420);
    const cur = await state();
    const wsNow = await sameWs();
    switched.push({ label, ok: await activeIs(cur, label), preserved: wsNow.sameEl && wsNow.mark === 42 && wsNow.selected === "s2" });
  }
  check("CR-198 AC-03 首页窗口内切换 项目管理/知识库/服务器管理：各自唯一活动项且 aria-current=page，工作区实例与选中会话 s2 保活", switched.every((x) => x.ok && x.preserved), JSON.stringify(switched));

  await navButton("工作区").click();
  await page.waitForSelector(".ws-shell");
  await sleep(320);
  const sBack = await state();
  const wsBack = await sameWs();
  check("CR-198 AC-03 返回工作区：工作区页可见、唯一活动项=工作区，之前选中的会话 s2 与项目树状态保持（同一实例）", await activeIs(sBack, "工作区") && sBack.treeShown && sBack.convShown && sBack.activeSession === "s2" && sBack.projects.length === 4 && wsBack.sameEl && wsBack.mark === 42 && wsBack.selected === "s2", JSON.stringify({ active: sBack.activeLabels, activeSession: sBack.activeSession, projects: sBack.projects, wsBack }));
  await shot("08-back-to-workspace-session-kept.png");

  await navButton("数据库管理").click();
  await sleep(520);
  const sDb = await state();
  const wsAfterDb = await sameWs();
  check("CR-198 AC-03 数据库管理入口仍可进入：唯一活动项=数据库管理且 aria-current=page（沿用既有整页挂载：HomeWindow 按现行实现卸载，不属本次改动）", await activeIs(sDb, "数据库管理") && wsAfterDb.sameEl === false, JSON.stringify({ active: sDb.activeLabels, current: sDb.activeCurrent, wsAfterDb }));
  await shot("08b-database-entry.png");
  await navButton("工作区").click();
  await page.waitForSelector(".ws-shell", { timeout: 20000 });
  await page.waitForSelector(".ws-proj", { timeout: 20000 });
  await sleep(380);
  const sAfterDb = await state();
  check("CR-198 AC-03 从数据库管理返回工作区：唯一活动项=工作区，工作区树与会话区正常呈现（4 个项目/13 行、初始选中 s1，沿用既有返回语义）", await activeIs(sAfterDb, "工作区") && sAfterDb.treeShown && sAfterDb.convShown && sAfterDb.projects.join(",") === "p1,p2,p3,p4" && sAfterDb.rows === 13 && sAfterDb.activeSession === "s1", JSON.stringify({ active: sAfterDb.activeLabels, activeSession: sAfterDb.activeSession, projects: sAfterDb.projects, rows: sAfterDb.rows }));

  await navButton("日程").click();
  await page.waitForSelector(".ov-schedule");
  await sleep(240);
  const preReload = await state();
  check("CR-198 准备重载：当前位于日程（非默认工作区）", await activeIs(preReload, "日程") && preReload.scheduleShown, JSON.stringify({ active: preReload.activeLabels }));

  await page.reload({ waitUntil: "load" });
  await page.waitForSelector(".ws-shell", { timeout: 20000 });
  await page.waitForSelector(".ws-proj", { timeout: 20000 });
  await sleep(420);
  const sReload = await state();
  check("CR-198 AC-04 不记忆上次页面：停在日程后重新加载应用，仍默认进入工作区（唯一活动项工作区、日程未挂载、选中重置为初始 s1）", await activeIs(sReload, "工作区") && sReload.wsShell && sReload.scheduleMounted === false && sReload.activeSession === "s1" && sReload.rows === 13, JSON.stringify({ active: sReload.activeLabels, scheduleMounted: sReload.scheduleMounted, activeSession: sReload.activeSession }));
  await shot("09-reload-defaults-workspace.png");

  check("CR-198 全部场景 0 页面脚本异常", errors.length === 0, errors.join(" | "));

  const pngs = fs.readdirSync(shotDir).filter((f) => f.endsWith(".png")).sort();
  const sources = ["src/store/app.tsx", "src/App.tsx", "scripts/cr196-harness/harness.tsx", "scripts/cr196-harness/mock-ipc.js", "src/modules/workspace/WorkspaceHome.tsx", "src/modules/overview/OverviewHome.tsx"];
  fs.writeFileSync(path.join(root, "docs/Test/cr198-software-results.json"), JSON.stringify({
    task: "CR-198 首页默认为工作区：真实 App 隔离组件验证（mock __ipc，ChatPanel 替身）",
    time: new Date().toISOString(), browser: browser.version(),
    kind: "前方组件隔离验证（非真实 Tauri/WebView2、非真实数据库/会话/真实项目数据）",
    checksPassed: checks.length, checks, pageErrors: errors, screenshots: pngs,
    sha256: Object.fromEntries(sources.map((file) => [file, crypto.createHash("sha256").update(fs.readFileSync(file)).digest("hex").toUpperCase()])),
    scope: "验证真实 App 组件（含真实 CSS）冷启动默认首页为工作区：普通 224px 1440×900 空/有数据、深色、极窄 64px、390×844 固定极窄；其它主菜单入口切换与返回工作区保活；顶栏「首页」页签不强制重置；重新加载不记忆上次页面。"
  }, null, 2) + "\n", "utf8");
  console.log("CR-198 软件隔离验证 " + checks.length + "/" + checks.length + " 通过；截图 " + pngs.length + " 张");
  console.log("SHA-256:", JSON.stringify({ app: crypto.createHash("sha256").update(fs.readFileSync(path.join(root, "src/store/app.tsx"))).digest("hex"), App: crypto.createHash("sha256").update(fs.readFileSync(path.join(root, "src/App.tsx"))).digest("hex") }));
} finally {
  await browser.close();
  server.close();
}
