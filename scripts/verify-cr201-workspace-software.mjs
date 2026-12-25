// CR-201 部分 A（FEAT-021 / STORY-251）隔离软件验证：真实 WorkspaceHome + 真实 workspace.css + 真实 SettingsArchive + mock __ipc。
// 仅验证前端组件交互与设计对照，不代表真实 Tauri/WebView2、真实 SQLite 写入/目录创建或用户验收。
import fs from "node:fs";
import path from "node:path";
import http from "node:http";
import crypto from "node:crypto";
import { createRequire } from "node:module";
import { pathToFileURL } from "node:url";
import { chromium } from "file:///C:/Users/gaohu/AppData/Local/npm-cache/_npx/e41f203b7505f1fb/node_modules/playwright/index.mjs";

const require = createRequire(import.meta.url);
const esbuild = require("esbuild");
const root = process.cwd();
const outDir = path.resolve("docs/tmp/cr201-workspace-software-build");
const shotDir = path.resolve("docs/Test/screenshots/cr201-workspace-software");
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
  name: "cr201-workspace-isolate",
  setup(build) {
    build.onResolve({ filter: /^@tauri-apps\/api\/(core|event|app|window)$/ }, (args) => ({ path: args.path, namespace: "cr201-tauri" }));
    build.onLoad({ filter: /.*/, namespace: "cr201-tauri" }, (args) => ({ contents: stubs[args.path], loader: "js", resolveDir: root }));
    build.onResolve({ filter: /^@\/modules\/chat\/ChatPanel$/ }, () => ({ path: path.resolve(root, "scripts/cr196-harness/chatpanel-stub.tsx") }));
    build.onResolve({ filter: /\?url$/ }, (args) => ({ path: args.path, namespace: "cr201-url" }));
    build.onLoad({ filter: /.*/, namespace: "cr201-url" }, () => ({ contents: "export default '';", loader: "js" }));
  },
};

await esbuild.build({
  entryPoints: [path.resolve(root, "scripts/cr201-harness/workspace-harness.tsx")],
  bundle: true, outdir: outDir, format: "esm", jsx: "automatic", splitting: true,
  loader: { ".css": "css", ".woff": "file", ".woff2": "file", ".ttf": "file", ".svg": "file", ".png": "file" },
  assetNames: "[name]",
  plugins: [plugin], define: { "process.env.NODE_ENV": "\"development\"" }, alias: { "@": path.resolve(root, "src") },
  logLevel: "warning",
});
fs.writeFileSync(path.join(outDir, "index.html"), `<!doctype html><html data-theme="light"><head><meta charset="utf-8"><title>CR-201 工作区默认项目隔离验证</title><link rel="stylesheet" href="workspace-harness.css"><link rel="stylesheet" href="fixture.css"></head><body><div id="root"></div><script type="module" src="workspace-harness.js"></script></body></html>`, "utf8");
fs.writeFileSync(path.join(outDir, "fixture.css"), `html, body, #root { height: 100%; margin: 0; overflow: hidden; }
body { background: var(--bg); color: var(--ink); font: 13px/1.5 var(--font); }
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
const context = await browser.newContext({ viewport: { width: 1440, height: 900 }, deviceScaleFactor: 2 });
const page = await context.newPage();
const errors = [];
page.on("pageerror", (e) => { errors.push("pageerror: " + String(e)); console.error("PAGEERROR", String(e)); });
page.on("console", (m) => { if (m.type() === "error") { errors.push("console: " + m.text()); console.error("CONSOLE", m.text()); } });
await page.addInitScript({ path: path.resolve(root, "scripts/cr201-harness/mock-ipc.js") });

const designPage = await browser.newPage({ viewport: { width: 1440, height: 900 }, deviceScaleFactor: 2 });
designPage.on("pageerror", (e) => { errors.push("design pageerror: " + String(e)); console.error("DESIGN PAGEERROR", String(e)); });

const checks = [];
const check = (name, ok, detail = "") => { if (!ok) throw new Error("FAIL: " + name + (detail ? " | " + detail : "")); checks.push(name); };
const sleep = (ms) => page.waitForTimeout(ms);
const fresh = async (extra = "", wait = 480) => {
  await page.goto(base + "?mode=workspace" + extra, { waitUntil: "load" });
  await page.waitForSelector(".ws-shell", { timeout: 20000 });
  await sleep(wait);
};
const shot = async (name) => { await sleep(120); await page.screenshot({ path: path.join(shotDir, name) }); };
const toasts = () => page.evaluate(() => [...document.querySelectorAll(".toast")].map((t) => t.textContent.trim()).join("|"));
const waitToast = async (text) => {
  await page.waitForFunction((t) => [...document.querySelectorAll(".toast")].some((x) => x.textContent.includes(t)), text, { timeout: 6000 });
};

const treeMetrics = (target) => target.evaluate(() => {
  const q = (s) => document.querySelector(s);
  const cs = (el) => (el ? getComputedStyle(el) : null);
  const rect = (el) => (el ? el.getBoundingClientRect() : null);
  const token = (name, prop) => {
    const el = document.createElement("span");
    el.style[prop] = `var(${name})`;
    document.body.appendChild(el);
    const value = getComputedStyle(el)[prop];
    el.remove();
    return value;
  };
  const def = q(".ws-default-group");
  const firstOrd = q(".ws-proj-list .ws-proj") || (def ? [...document.querySelectorAll(".ws-tree .ws-proj")].find((x) => x !== q(".ws-proj--default")) : null);
  const ordinary = [...document.querySelectorAll(".ws-tree .ws-proj")].filter((x) => x.dataset.project !== "default");
  const ico = q(".ws-proj--default .ws-proj-ico");
  const badge = q(".ws-proj--default .ws-proj-badge");
  const name = q(".ws-proj--default .ws-proj-name");
  const tree = q(".ws-tree");
  const head = q(".ws-tree-head");
  const row = q(".ws-proj--default .ws-proj-head");
  return {
    defExists: !!def,
    defVisible: !!def && rect(def).height > 0,
    defClass: q(".ws-proj--default")?.className || "",
    defDataset: q(".ws-proj--default")?.dataset.defaultProject || "",
    defName: name?.textContent || "",
    badgeText: badge?.textContent || "",
    badge: badge ? {
      h: Math.round(rect(badge).height), bg: cs(badge).backgroundColor, color: cs(badge).color,
      fs: cs(badge).fontSize, fw: cs(badge).fontWeight, radius: cs(badge).borderRadius,
    } : null,
    iconBg: cs(ico)?.backgroundColor || "",
    iconColor: cs(ico)?.color || "",
    iconBgToken: token("--primary-soft", "backgroundColor"),
    iconColorToken: token("--primary-strong", "color"),
    iconName: ico?.querySelector("svg")?.dataset.icon || "",
    gap: def && firstOrd ? Math.round(rect(firstOrd).top - rect(def).bottom) : null,
    ordinaryGap: ordinary.length >= 2 ? Math.round(rect(ordinary[1]).top - rect(ordinary[0]).bottom) : null,
    order: [...document.querySelectorAll(".ws-tree .ws-proj")].map((x) => x.dataset.project),
    ordinaryInList: document.querySelectorAll(".ws-proj-list .ws-proj").length,
    treeW: Math.round(rect(tree)?.width || 0),
    headH: Math.round(rect(head)?.height || 0),
    rowH: Math.round(rect(row)?.height || 0),
    nameFs: cs(name)?.fontSize || "",
    nameFw: cs(name)?.fontWeight || "",
    defGroupMarginBottom: def ? cs(def).marginBottom : "",
    docX: document.documentElement.scrollWidth - document.documentElement.clientWidth,
    theme: document.documentElement.dataset.theme || "",
  };
});

const inlineMetrics = (target) => target.evaluate(() => {
  const el = document.querySelector(".ws-empty--inline");
  if (!el) return null;
  const cs = (x) => (x ? getComputedStyle(x) : null);
  const b = el.querySelector("b"), p = el.querySelector("p"), btn = el.querySelector(".btn");
  return {
    text: el.innerText.replace(/\r?\n+/g, " "),
    padding: cs(el).padding, alignItems: cs(el).alignItems, textAlign: cs(el).textAlign,
    bFs: cs(b)?.fontSize, pMaxW: cs(p)?.maxWidth, pMt: cs(p)?.marginTop, btnMt: cs(btn)?.marginTop,
  };
});

const wrapperUrl = pathToFileURL(path.join(root, "docs/UI/仿真原型UI.html")).href;
const openDesign = async (q, w = 1440, h = 900, waitFor = ".ws-proj--default") => {
  await designPage.setViewportSize({ width: w, height: h });
  await designPage.goto(wrapperUrl + q, { waitUntil: "load" });
  await designPage.waitForSelector(waitFor, { timeout: 20000 });
  await designPage.waitForTimeout(450);
};

const paired = {};
let shots = 0;
const mark = async (name) => { await shot(name); shots += 1; };

try {
  /* ============ A. 1440×900 浅色：默认项目置顶与结构 ============ */
  await fresh("");
  await page.waitForSelector(".ws-proj--default");
  const m0 = await treeMetrics(page);
  const def0 = await page.evaluate(() => {
    const p = document.querySelector('.ws-proj[data-project="default"]');
    const toggle = p?.querySelector(".ws-proj-toggle");
    const plus = p?.querySelector('[data-act="new-session"]');
    const actions = [...(p?.querySelectorAll(".ws-proj-actions > button") || [])];
    const text = p?.innerText || "";
    return {
      isFirst: document.querySelector(".ws-tree .ws-proj")?.dataset.project === "default",
      toggleControls: toggle?.getAttribute("aria-controls") || "",
      toggleExpanded: toggle?.getAttribute("aria-expanded") || "",
      toggleTitle: toggle?.getAttribute("title") || "",
      plusTitle: plus?.getAttribute("title") || "",
      plusAria: plus?.getAttribute("aria-label") || "",
      plusIcon: plus?.querySelector("svg")?.dataset.icon || "",
      actionActs: actions.map((b) => b.dataset.act),
      projectMenuBtn: !!p?.querySelector('[data-act="project-menu"], [data-ws-project-menu], .ws-proj-menu'),
      hasRemoveText: text.includes("从工作区移除") || text.includes("在项目中打开"),
      hasAnyMenu: !!document.querySelector(".ws-proj-menu"),
      sessionsId: !!document.querySelector("#ws-sess-default"),
      sessionRows: [...document.querySelectorAll("#ws-sess-default .ws-sess")].map((x) => x.dataset.session),
    };
  });
  check("A1 默认项目固定置顶：.ws-default-group > .ws-proj--default[data-project=default][data-default-project=true]，名称「默认项目」徽标「默认」、sparkles 图标、aria-controls=ws-sess-default、位于普通项目之前",
    m0.defExists && m0.defVisible && m0.defClass.includes("ws-proj--default") && m0.defDataset === "true" && m0.defName === "默认项目" && m0.badgeText === "默认" && m0.iconName === "sparkles" && def0.isFirst
    && def0.toggleControls === "ws-sess-default" && def0.toggleExpanded === "true" && def0.toggleTitle.includes("data/default-project")
    && JSON.stringify(m0.order) === JSON.stringify(["default", "p1", "p2", "p3", "p4"]) && m0.ordinaryInList === 4 && def0.sessionsId && def0.sessionRows.join(",") === "t1,t2",
    JSON.stringify({ m0, def0 }));
  check("A2 默认项目行仅「+ 新建会话」：无「…」项目菜单/在项目中打开/从工作区移除；按钮提示为「在默认项目新建临时会话」",
    JSON.stringify(def0.actionActs) === JSON.stringify(["new-session"]) && !def0.projectMenuBtn && !def0.hasRemoveText && !def0.hasAnyMenu
    && def0.plusTitle === "在默认项目新建临时会话" && def0.plusAria === "在默认项目新建临时会话" && def0.plusIcon === "plus",
    JSON.stringify(def0));
  check("A3 默认项目与普通项目列表间距 12px（普通项目之间 2px）；默认图标主色浅底/主色（--primary-soft/--primary-strong）",
    m0.gap === 12 && m0.ordinaryGap === 2 && m0.defGroupMarginBottom === "12px" && m0.iconBg === m0.iconBgToken && m0.iconColor === m0.iconColorToken,
    JSON.stringify({ gap: m0.gap, og: m0.ordinaryGap, mb: m0.defGroupMarginBottom, bg: m0.iconBg, bgT: m0.iconBgToken, c: m0.iconColor, cT: m0.iconColorToken }));
  const head0 = await page.evaluate(async () => {
    const count = document.querySelector(".ws-count");
    const list = await window.__ipc("list_projects");
    const def = await window.__ipc("workspace_default_project");
    return {
      text: count?.textContent || "", title: count?.getAttribute("title") || "",
      calls: window.__db.calls.filter((c) => c === "workspace_default_project").length,
      listIds: list.map((p) => p.id), defId: def.id, defRoot: def.rootUri, defIcon: def.icon, defColor: def.iconColor, defKind: def.kind,
      saved: JSON.parse(window.__db.settings["workspace.projects.v1"] || "[]"),
    };
  });
  check("A4 工作区头部计数含默认项目「5 个项目」/「5 个项目 · 20 个会话」；workspace_default_project 已调用；list_projects 不含 default；工作区成员偏好未写入 default",
    head0.text === "5 个项目" && head0.title === "5 个项目 · 20 个会话" && head0.calls >= 1 && head0.defId === "default" && head0.defRoot.includes("default-project")
    && head0.defIcon === "sparkles" && head0.defColor === "blue" && head0.defKind === "work"
    && !head0.listIds.includes("default") && !head0.saved.includes("default") && head0.listIds.length === 6,
    JSON.stringify(head0));
  await mark("01-workspace-default-light.png");

  /* ============ B. 默认项目会话：打开 / 新建 / 折叠 ============ */
  await page.locator('.ws-sess[data-session="t1"]').click();
  await page.waitForFunction(() => document.querySelector(".ws-shell")?.getAttribute("data-ws-project") === "default" && !!document.querySelector('[data-stub-project="default"]'), null, { timeout: 6000 });
  await sleep(380);
  const sel0 = await page.evaluate(() => ({
    wsProject: document.querySelector(".ws-shell")?.getAttribute("data-ws-project"),
    wsSelected: document.querySelector(".ws-shell")?.getAttribute("data-ws-selected"),
    active: document.querySelector(".ws-sess.active")?.dataset.session,
    stubProject: document.querySelector(".chat-panel[data-stub-project]")?.dataset.stubProject,
    stubCurrent: document.querySelector(".chat-panel[data-stub-project]")?.dataset.stubCurrent,
    activeAttr: document.querySelector(".ws-sess.active")?.getAttribute("aria-current"),
  }));
  check("A5 点击默认项目会话 t1：选中并可打开复用 ChatPanel（projectId=default、当前会话 t1），普通项目列表不变",
    sel0.wsProject === "default" && sel0.wsSelected === "t1" && sel0.active === "t1" && sel0.activeAttr === "true" && sel0.stubProject === "default" && sel0.stubCurrent === "t1" && m0.order.join(",") === "default,p1,p2,p3,p4",
    JSON.stringify(sel0));

  await page.locator('.ws-proj--default [data-act="new-session"]').click();
  await page.waitForFunction(() => !!document.querySelector('#ws-sess-default .ws-sess[data-session^="new-"]'), null, { timeout: 6000 });
  await waitToast("已在「默认项目」新建临时会话（草稿），文件存放在 data/default-project");
  await sleep(320);
  const new0 = await page.evaluate(() => {
    const rows = [...document.querySelectorAll("#ws-sess-default .ws-sess")];
    const active = document.querySelector(".ws-sess.active");
    const activeDb = window.__db.sessions.find((s) => s.id === active?.dataset.session);
    return {
      rows: rows.map((r) => r.dataset.session),
      texts: rows.map((r) => r.innerText.replace(/\n+/g, " ")),
      active: active?.dataset.session || "",
      activeTitle: active?.querySelector(".ws-sess-title")?.textContent || "",
      wsSelected: document.querySelector(".ws-shell")?.getAttribute("data-ws-selected"),
      wsProject: document.querySelector(".ws-shell")?.getAttribute("data-ws-project"),
      newMeta: activeDb ? { projectId: activeDb.projectId, title: activeDb.title } : null,
      p1Rows: document.querySelectorAll("#ws-sess-p1 .ws-sess").length,
      countText: document.querySelector(".ws-count")?.textContent || "",
      countTitle: document.querySelector(".ws-count")?.getAttribute("title") || "",
      toasts: [...document.querySelectorAll(".toast")].map((t) => t.textContent.trim()).join("|"),
    };
  });
  check("A6 默认项目「+」新建临时会话：默认项目下新增并选中「新会话」，toast 含「data/default-project」，写入 projectId=default，计数会话 20→21，其他项目不变",
    new0.rows.length === 3 && new0.rows[0].startsWith("new-") && new0.active === new0.rows[0] && new0.activeTitle === "新会话" && new0.wsSelected === new0.active && new0.wsProject === "default"
    && new0.newMeta && new0.newMeta.projectId === "default" && new0.newMeta.title === "新会话" && new0.p1Rows === 5 && new0.countText === "5 个项目" && new0.countTitle === "5 个项目 · 21 个会话"
    && new0.toasts.includes("已在「默认项目」新建临时会话（草稿），文件存放在 data/default-project"),
    JSON.stringify(new0));
  await mark("02-workspace-default-new-session.png");

  await page.locator(".ws-proj--default .ws-proj-toggle").click();
  await sleep(160);
  const folded = await page.evaluate(() => ({
    expanded: document.querySelector(".ws-proj--default .ws-proj-toggle")?.getAttribute("aria-expanded"),
    hidden: document.querySelector("#ws-sess-default")?.hidden === true,
    ordinaryVisible: [...document.querySelectorAll(".ws-proj-list .ws-proj")].map((p) => p.querySelector(".ws-proj-toggle")?.getAttribute("aria-expanded")).join(","),
  }));
  await page.locator(".ws-proj--default .ws-proj-toggle").click();
  await sleep(160);
  const unfolded = await page.evaluate(() => ({
    expanded: document.querySelector(".ws-proj--default .ws-proj-toggle")?.getAttribute("aria-expanded"),
    hidden: document.querySelector("#ws-sess-default")?.hidden === true,
  }));
  check("A7 默认项目可折叠/展开（aria-expanded 与 #ws-sess-default hidden 同步），普通项目不受影响",
    folded.expanded === "false" && folded.hidden && folded.ordinaryVisible === "true,true,true,true" && unfolded.expanded === "true" && !unfolded.hidden,
    JSON.stringify({ folded, unfolded }));

  /* ============ C. 搜索默认项目 ============ */
  await fresh("");
  await page.locator("#wsSearch").fill("默认");
  await sleep(200);
  const s1 = await page.evaluate(() => ({
    hint: document.querySelector(".ws-search-hint")?.textContent || "",
    def: !!document.querySelector(".ws-default-group"),
    order: [...document.querySelectorAll(".ws-tree .ws-proj")].map((x) => x.dataset.project),
    rows: [...document.querySelectorAll("#ws-sess-default .ws-sess")].map((x) => x.innerText.replace(/\n+/g, " ")),
    inList: !!document.querySelector(".ws-proj-list"),
  }));
  await mark("03-workspace-search-default.png");
  await page.locator("#wsSearch").fill("临时任务");
  await sleep(200);
  const s2 = await page.evaluate(() => ({
    hint: document.querySelector(".ws-search-hint")?.textContent || "",
    def: !!document.querySelector(".ws-default-group"),
    rows: [...document.querySelectorAll("#ws-sess-default .ws-sess")].map((x) => x.innerText.replace(/\n+/g, " ")),
    order: [...document.querySelectorAll(".ws-tree .ws-proj")].map((x) => x.dataset.project),
  }));
  await page.locator("#wsSearch").fill("zzzz");
  await sleep(200);
  const s3 = await page.evaluate(() => ({
    empty: document.querySelector(".ws-empty")?.innerText.replace(/\n+/g, " ") || "",
    def: !!document.querySelector(".ws-default-group"),
  }));
  await page.locator('.ws-empty [data-act="clear-search"]').click();
  await sleep(260);
  const s4 = await treeMetrics(page);
  const s4hint = await page.locator(".ws-search-hint").count();
  await page.locator("#wsSearch").fill("预约服务");
  await sleep(220);
  const s5 = await page.evaluate(() => ({
    def: !!document.querySelector(".ws-default-group"),
    order: [...document.querySelectorAll(".ws-tree .ws-proj")].map((x) => x.dataset.project),
    p1Rows: document.querySelectorAll("#ws-sess-p1 .ws-sess").length,
    hint: document.querySelector(".ws-search-hint")?.textContent || "",
  }));
  await page.locator("#wsSearch").fill("");
  await sleep(200);
  check("A8 搜索：命中默认项目名称/会话标题时置顶显示并计入提示；无匹配显示空态并隐藏默认项目；清空搜索后默认项目恢复置顶与 12px 间距；普通项目搜索照常",
    s1.def && s1.order[0] === "default" && s1.order.join(",") === "default" && s1.rows.length === 2 && s1.hint === "搜索「默认」· 找到 2 个会话，显示全部匹配" && !s1.inList
    && s2.def && s2.order[0] === "default" && s2.rows.length === 1 && s2.rows[0].includes("整理临时任务清单") && s2.hint === "搜索「临时任务」· 找到 1 个会话，显示全部匹配"
    && !s3.def && s3.empty.includes("没有匹配「zzzz」的项目或会话")
    && s4.defVisible && s4.order[0] === "default" && s4.gap === 12 && s4hint === 0
    && !s5.def && s5.order.join(",") === "p1" && s5.p1Rows === 9 && s5.hint === "搜索「预约服务」· 找到 9 个会话，显示全部匹配",
    JSON.stringify({ s1, s2, s3, s4: { order: s4.order, gap: s4.gap, def: s4.defVisible }, s5 }));

  /* ============ D. 添加项目 / 已有项目候选排除默认项目 / 新增项目回归 ============ */
  await page.locator("#addProjectBtn").click();
  await sleep(150);
  const menu1 = await page.evaluate(() => ({
    role: document.querySelector(".ws-add-menu")?.getAttribute("role"),
    items: [...document.querySelectorAll('.ws-add-menu [role="menuitem"]')].map((b) => b.dataset.act),
    text: document.querySelector(".ws-add-menu")?.innerText || "",
  }));
  check("A9 添加项目菜单仍为两项（已有项目 / 新增项目），文案不变",
    menu1.role === "menu" && menu1.items.join(",") === "choose-existing-project,choose-new-project" && menu1.text.includes("已有项目") && menu1.text.includes("新增项目"),
    JSON.stringify(menu1));
  await page.locator('[data-act="choose-existing-project"]').click();
  await page.waitForSelector(".modal");
  await sleep(280);
  const avail = await page.evaluate(() => ({
    title: document.querySelector(".modal h2")?.textContent || "",
    rows: [...document.querySelectorAll(".modal .ws-add-row")].map((r) => ({ id: r.querySelector("input")?.dataset.addProject, name: r.querySelector("b")?.textContent })),
    text: document.querySelector(".modal")?.innerText || "",
  }));
  check("A10 「已有项目」候选仅列未加入工作区的普通项目（p5 数据看板 / p6 移动端 App），不含默认项目",
    avail.title === "添加项目到工作区" && avail.rows.map((r) => r.id).join(",") === "p5,p6" && !avail.text.includes("默认项目"),
    JSON.stringify(avail));
  await mark("08-workspace-add-existing-modal.png");
  await page.locator(".modal-foot .btn").filter({ hasText: "取消" }).click();
  await sleep(180);

  await page.locator("#addProjectBtn").click();
  await sleep(120);
  await page.locator('[data-act="choose-new-project"]').click();
  await page.waitForSelector(".modal");
  await sleep(200);
  const npForm = await page.evaluate(() => ({ title: document.querySelector(".modal h2")?.textContent || "", notice: document.querySelector(".modal .project-form-note")?.textContent || "" }));
  await page.locator('.modal input[placeholder="例如：活动签到"]').fill("活动签到");
  await page.locator(".modal .form-two input.input").fill("event-checkin");
  await page.locator('.modal input[placeholder="填写负责人"]').fill("林知夏");
  await page.locator(".modal textarea").fill("线下活动签到与名额管理");
  await page.locator('.modal input[placeholder="核心、研究"]').fill("核心、活动");
  await page.locator(".modal .form-two select").selectOption("work");
  await page.locator(".modal .input-with-btn .btn").click();
  await page.waitForFunction(() => (document.querySelector(".modal .input-with-btn input")?.value || "").includes("new-project"), null, { timeout: 4000 });
  await page.locator(".modal .modal-foot .btn.primary").click();
  await page.waitForFunction(() => !document.querySelector(".modal") && !!document.querySelector('.ws-proj[data-project="event-checkin"]'), null, { timeout: 8000 });
  await sleep(420);
  const npDone = await page.evaluate(async () => {
    const p = document.querySelector('.ws-proj[data-project="event-checkin"]');
    const r = p?.getBoundingClientRect();
    const sc = document.querySelector(".ws-tree-scroll")?.getBoundingClientRect();
    const list = await window.__ipc("list_projects");
    return {
      order: [...document.querySelectorAll(".ws-tree .ws-proj")].map((x) => x.dataset.project),
      count: document.querySelector(".ws-count")?.textContent || "",
      title: document.querySelector(".ws-count")?.getAttribute("title") || "",
      saved: JSON.parse(window.__db.settings["workspace.projects.v1"] || "[]"),
      visible: !!r && !!sc && r.top >= sc.top - 1 && r.bottom <= sc.bottom + 1,
      inDb: window.__db.projects.some((x) => x.id === "event-checkin"),
      inList: list.some((x) => x.id === "event-checkin"),
      active: document.querySelector(".ws-sess.active")?.dataset.session || "",
      defFirst: document.querySelector(".ws-tree .ws-proj")?.dataset.project === "default",
      gap: (() => { const d = document.querySelector(".ws-default-group")?.getBoundingClientRect(); const f = document.querySelector(".ws-proj-list .ws-proj")?.getBoundingClientRect(); return d && f ? Math.round(f.top - d.bottom) : null; })(),
      toast: [...document.querySelectorAll(".toast")].map((t) => t.textContent.trim()).join("|"),
    };
  });
  check("A11 新增项目回归：复用表单创建「活动签到」→ 加入工作区并展开/滚动可见、计数 5→6 个项目与会话数更新、写入 workspace setting、同步 list_projects；默认项目仍置顶且间距 12px；当前会话不变",
    npForm.title === "新建项目" && npForm.notice.includes("自动加入当前工作区")
    && npDone.order.join(",") === "default,p1,p2,p3,p4,event-checkin" && npDone.count === "6 个项目" && npDone.title.startsWith("6 个项目 · ") && npDone.saved.includes("event-checkin") && !npDone.saved.includes("default")
    && npDone.visible && npDone.inDb && npDone.inList && npDone.active === "s1" && npDone.defFirst && npDone.gap === 12
    && npDone.toast.includes("已创建项目「活动签到」并加入工作区，项目管理已同步出现"),
    JSON.stringify(npDone));
  await page.locator('.ws-proj[data-project="event-checkin"] [data-ws-project-menu]').click();
  await sleep(150);
  await page.locator('.ws-proj[data-project="event-checkin"] [data-act="ask-remove-project"]').click();
  await sleep(220);
  const rmModal = await page.evaluate(() => ({ title: document.querySelector(".modal h2")?.textContent || "", body: document.querySelector(".modal")?.innerText.replace(/\s+/g, " ") || "" }));
  await page.locator(".modal-foot .btn.danger-line").click();
  await sleep(420);
  const rmDone = await page.evaluate(async () => {
    const list = await window.__ipc("list_projects");
    return {
      inTree: !!document.querySelector('.ws-proj[data-project="event-checkin"]'),
      saved: JSON.parse(window.__db.settings["workspace.projects.v1"] || "[]"),
      count: document.querySelector(".ws-count")?.textContent || "",
      stillInDb: window.__db.projects.some((x) => x.id === "event-checkin"),
      stillInList: list.some((x) => x.id === "event-checkin"),
      defFirst: document.querySelector(".ws-tree .ws-proj")?.dataset.project === "default",
      gap: (() => { const d = document.querySelector(".ws-default-group")?.getBoundingClientRect(); const f = document.querySelector(".ws-proj-list .ws-proj")?.getBoundingClientRect(); return d && f ? Math.round(f.top - d.bottom) : null; })(),
      toast: [...document.querySelectorAll(".toast")].map((t) => t.textContent.trim()).join("|"),
    };
  });
  check("A12 移除新建项目回归：仅移出工作区（setting 不含该 id、计数回落 5 个项目），项目管理/list_projects 保留、默认项目不受影响",
    rmModal.title === "从工作区移除「活动签到」？" && rmModal.body.includes("项目管理中的项目不会被删除")
    && !rmDone.inTree && !rmDone.saved.includes("event-checkin") && rmDone.count === "5 个项目" && rmDone.stillInDb && rmDone.stillInList && rmDone.defFirst && rmDone.gap === 12
    && rmDone.toast.includes("已从工作区移除「活动签到」"),
    JSON.stringify({ rmModal, rmDone }));

  /* ============ E. 默认项目会话操作（菜单/置顶/取消/重命名/分叉/归档撤销/删除） ============ */
  await fresh("");
  const openRowMenu = async (id) => {
    await page.locator(`.ws-sess[data-session="${id}"]`).hover();
    await sleep(90);
    await page.locator(`[data-ws-row-menu-trigger][data-session="${id}"]`).click();
    await page.waitForSelector('[data-ws-row-menu] [role="menuitem"]', { timeout: 3000 });
    await sleep(140);
  };
  await openRowMenu("t1");
  const menuItems = await page.evaluate(() => [...document.querySelectorAll("[data-ws-row-menu] [role='menuitem']")].map((b) => b.dataset.act));
  check("A13 默认项目会话行菜单与普通项目一致：六项顺序（复制 ID/分叉/置顶/重命名/归档/删除）",
    menuItems.join(",") === "copy-id,fork-session,pin-session,rename-session,archive-session,ask-delete-session", JSON.stringify(menuItems));
  await page.locator('[data-ws-row-menu] [data-act="pin-session"]').click();
  await waitToast("已置顶会话");
  await sleep(260);
  const pinned = await page.evaluate(() => ({
    rows: [...document.querySelectorAll("#ws-sess-default .ws-sess")].map((x) => x.dataset.session),
    hasPin: !!document.querySelector('#ws-sess-default .ws-sess[data-session="t1"] .ws-pin-ic'),
    dbPin: window.__db.sessions.find((s) => s.id === "t1")?.pinnedAt > 0,
  }));
  await openRowMenu("t1");
  const pinLabel = await page.locator('[data-ws-row-menu] [data-act="pin-session"]').textContent();
  await page.locator('[data-ws-row-menu] [data-act="pin-session"]').click();
  await waitToast("已取消置顶");
  await sleep(240);
  const unpinned = await page.evaluate(() => ({
    rows: [...document.querySelectorAll("#ws-sess-default .ws-sess")].map((x) => x.dataset.session),
    hasPin: !!document.querySelector('#ws-sess-default .ws-sess[data-session="t1"] .ws-pin-ic'),
    dbPin: window.__db.sessions.find((s) => s.id === "t1")?.pinnedAt || 0,
  }));
  await openRowMenu("t1");
  await page.locator('[data-ws-row-menu] [data-act="rename-session"]').click();
  await page.waitForSelector("#wsRenameInput");
  await page.locator("#wsRenameInput").fill("");
  await sleep(80);
  await page.locator("#wsRenameInput").press("Enter");
  await waitToast("标题不能为空");
  await sleep(160);
  const emptyRename = await page.evaluate(() => ({ input: !!document.querySelector("#wsRenameInput"), title: document.querySelector('.ws-sess[data-session="t1"] .ws-sess-title')?.textContent || "" }));
  await page.locator("#wsRenameInput").fill("整理临时任务清单（已改名）");
  await sleep(80);
  await page.locator("#wsRenameInput").press("Enter");
  await waitToast("已重命名");
  await sleep(260);
  const renamed = await page.evaluate(() => ({
    input: !!document.querySelector("#wsRenameInput"),
    title: document.querySelector('.ws-sess[data-session="t1"] .ws-sess-title')?.textContent || "",
    dbTitle: window.__db.sessions.find((s) => s.id === "t1")?.title || "",
  }));
  await openRowMenu("t2");
  await page.locator('[data-ws-row-menu] [data-act="fork-session"]').click();
  await waitToast("已分叉会话，上下文已保留");
  await page.waitForFunction(() => !!document.querySelector('#ws-sess-default .ws-sess[data-session^="fork-"]'), null, { timeout: 5000 });
  await sleep(420);
  const forked = await page.evaluate(() => {
    const rows = [...document.querySelectorAll("#ws-sess-default .ws-sess")];
    return {
      rows: rows.map((x) => x.dataset.session),
      forkedProject: window.__db.sessions.find((s) => s.id.startsWith("fork-"))?.projectId,
      active: document.querySelector(".ws-sess.active")?.dataset.session || "",
      title: window.__db.sessions.find((s) => s.id.startsWith("fork-"))?.title || "",
    };
  });
  check("A14 默认项目会话：置顶/取消置顶（首位+图标）、重命名（空拒绝、Enter 提交同步标题）、分叉（默认项目下新增并选中）与普通项目一致",
    pinned.rows[0] === "t1" && pinned.hasPin && pinned.dbPin && pinLabel.includes("取消置顶")
    && unpinned.rows.join(",") === "t1,t2" && !unpinned.hasPin && unpinned.dbPin === 0
    && emptyRename.input && emptyRename.title === ""
    && !renamed.input && renamed.title === "整理临时任务清单（已改名）" && renamed.dbTitle === "整理临时任务清单（已改名）"
    && forked.rows.length === 3 && forked.rows[0].startsWith("fork-") && forked.forkedProject === "default" && forked.active === forked.rows[0] && forked.title.includes("分叉"),
    JSON.stringify({ pinned, pinLabel, unpinned, emptyRename, renamed, forked }));

  await openRowMenu("t1");
  await page.locator('[data-ws-row-menu] [data-act="archive-session"]').click();
  await page.waitForFunction(() => (document.querySelector(".ws-undo-toast")?.textContent || "").includes("已归档会话「整理临时任务清单（已改名）」"), null, { timeout: 6000 });
  await page.waitForFunction(() => !document.querySelector('#ws-sess-default .ws-sess[data-session="t1"]'), null, { timeout: 5000 });
  await sleep(300);
  const archived = await page.evaluate(() => ({
    rows: [...document.querySelectorAll("#ws-sess-default .ws-sess")].map((x) => x.dataset.session),
    archivedAt: window.__db.sessions.find((s) => s.id === "t1")?.archivedAt || 0,
    undoText: document.querySelector(".ws-undo-toast")?.textContent || "",
  }));
  await page.locator(".ws-undo-toast button").click();
  await waitToast("已撤销归档，会话回到原位置");
  await page.waitForFunction(() => !!document.querySelector('#ws-sess-default .ws-sess[data-session="t1"]'), null, { timeout: 5000 });
  await sleep(420);
  const undone = await page.evaluate(() => ({
    rows: [...document.querySelectorAll("#ws-sess-default .ws-sess")].map((x) => x.dataset.session),
    archivedAt: window.__db.sessions.find((s) => s.id === "t1")?.archivedAt || 0,
    active: document.querySelector(".ws-sess.active")?.dataset.session || "",
    wsSelected: document.querySelector(".ws-shell")?.getAttribute("data-ws-selected"),
    stubCurrent: document.querySelector('.chat-panel[data-stub-project="default"]')?.dataset.stubCurrent || "",
  }));
  const forkId = forked.rows[0];
  await openRowMenu(forkId);
  await page.locator(`[data-ws-row-menu] [data-act="ask-delete-session"]`).click();
  await page.waitForSelector(".modal");
  await sleep(180);
  const delModal = await page.evaluate(() => ({ title: document.querySelector(".modal h2")?.textContent || "" }));
  await page.locator(".modal-foot .btn.danger").click();
  await waitToast("已删除会话「");
  await sleep(380);
  const deleted = await page.evaluate((fid) => ({
    inDb: window.__db.sessions.some((s) => s.id === fid),
    rows: [...document.querySelectorAll("#ws-sess-default .ws-sess")].map((x) => x.dataset.session),
    toast: [...document.querySelectorAll(".toast")].map((t) => t.textContent.trim()).join("|"),
  }), forkId);
  check("A15 默认项目会话归档与撤销、删除：归档后移出树并写入 archivedAt，撤销恢复原位并选中；删除确认后从库与树移除",
    archived.rows.length === 2 && archived.archivedAt > 0 && archived.undoText.includes("已归档会话「整理临时任务清单（已改名）」")
    && undone.rows.length === 3 && undone.rows.includes("t1") && undone.archivedAt === 0 && undone.active === "t1" && undone.wsSelected === "t1" && undone.stubCurrent === "t1"
    && delModal.title === "删除会话？" && !deleted.inDb && deleted.rows.length === 2 && deleted.toast.includes("已删除会话「分叉"),
    JSON.stringify({ archived, undone, delModal, deleted }));

  /* ============ F. UI-SCROLL-001 左树动态三态（1440×900） ============ */
  await fresh("");
  const scrollInfo = () => page.evaluate(() => {
    const el = document.getElementById("wsTreeScroll");
    const r = el.getBoundingClientRect();
    return {
      over: el.scrollHeight - el.clientHeight,
      top: Math.round(el.scrollTop),
      active: el.classList.contains("scrollbar-active"),
      activeCount: document.querySelectorAll(".scrollbar-active").length,
      w: Math.round(r.width), cw: el.clientWidth,
      docActive: document.documentElement.classList.contains("scrollbar-active") || document.body.classList.contains("scrollbar-active"),
    };
  });
  const sc0 = await scrollInfo();
  await page.locator("#wsTreeScroll").hover();
  await sleep(160);
  const scHover = await scrollInfo();
  await page.mouse.wheel(0, 40);
  await sleep(90);
  const sc1 = await scrollInfo();
  await mark("10-workspace-scroll-active.png");
  await sleep(860);
  const sc2 = await scrollInfo();
  await mark("11-workspace-scroll-idle.png");
  // 连续滚动重置 700ms 计时：第一次滚轮后 500ms 再滚一次，再过 450ms 仍激活（距第一次已 >700ms），再 330ms 后隐藏。
  await page.mouse.wheel(0, 40);
  await sleep(500);
  await page.mouse.wheel(0, 40);
  await sleep(450);
  const sc3 = await scrollInfo();
  await sleep(330);
  const sc4 = await scrollInfo();
  check("A16 UI-SCROLL-001（左树 #wsTreeScroll，1440×900 默认项目加入后溢出）：初始隐藏、悬停不唤醒、实际滚动显示、停止 700ms 隐藏、连续滚动重置计时、嵌套隔离且宽度不变",
    sc0.over > 0 && sc0.active === false && sc0.activeCount === 0
    && scHover.active === false && scHover.top === sc0.top
    && sc1.active === true && sc1.activeCount === 1 && sc1.top > sc0.top && sc1.docActive === false && sc1.w === sc0.w && sc1.cw === sc0.cw
    && sc2.active === false && sc2.activeCount === 0 && sc2.top === sc1.top && sc2.w === sc0.w
    && sc3.active === true && sc3.top > sc2.top
    && sc4.active === false && sc4.activeCount === 0 && sc4.w === sc0.w && sc4.cw === sc0.cw,
    JSON.stringify({ sc0, scHover: { active: scHover.active }, sc1, sc2, sc3, sc4 }));

  /* ============ G. 仅默认项目（无普通项目）空态 ============ */
  await fresh("&empty=1");
  const empty0 = await page.evaluate(() => {
    const count = document.querySelector(".ws-count");
    const inline = document.querySelector(".ws-empty--inline");
    const welcome = document.querySelector(".ws-conv-welcome");
    const bodyText = document.body.innerText;
    return {
      countText: count?.textContent || "", countTitle: count?.getAttribute("title") || "",
      projects: [...document.querySelectorAll(".ws-tree .ws-proj")].map((x) => x.dataset.project),
      ordinaryList: !!document.querySelector(".ws-proj-list"),
      inlineText: inline?.innerText.replace(/\r?\n+/g, " ") || "",
      inlineHasBtn: !!inline?.querySelector('[data-act="open-add-project"]'),
      oldEmpty: bodyText.includes("工作区还没有项目"),
      convHead: document.querySelector(".conv-empty-head")?.innerText.replace(/\r?\n+/g, " ") || "",
      welcomeText: welcome?.innerText.replace(/\r?\n+/g, " ") || "",
      searchBar: !!document.querySelector("#wsSearch"),
      addBtn: !!document.querySelector("#addProjectBtn"),
      defaultVisible: !!document.querySelector(".ws-proj--default"),
    };
  });
  check("A17 无普通项目：不再出现「工作区还没有项目」整页空态；仍显示默认项目（1 个项目）、内联提示「尚未添加常用项目」+ 添加项目入口；会话区显示未选择会话引导",
    empty0.countText === "1 个项目" && empty0.countTitle === "1 个项目 · 2 个会话" && empty0.projects.join(",") === "default" && !empty0.ordinaryList && empty0.defaultVisible
    && empty0.inlineText.includes("尚未添加常用项目") && empty0.inlineText.includes("默认项目用于临时任务") && empty0.inlineHasBtn && !empty0.oldEmpty
    && empty0.convHead.includes("工作区会话") && empty0.convHead.includes("未选择会话")
    && empty0.welcomeText.includes("从左侧选择一个会话") && empty0.welcomeText.includes("默认项目用于临时任务") && empty0.welcomeText.includes("添加项目")
    && empty0.searchBar && empty0.addBtn,
    JSON.stringify(empty0));
  await mark("04-workspace-default-only.png");
  const inlSoft = await inlineMetrics(page);
  await page.locator('.ws-empty--inline [data-act="open-add-project"]').click();
  await sleep(160);
  const emptyMenu = await page.evaluate(() => [...document.querySelectorAll('.ws-add-menu [role="menuitem"]')].map((b) => b.dataset.act));
  await page.locator('.ws-add-menu [data-act="choose-existing-project"]').click();
  await page.waitForSelector(".modal");
  await sleep(320);
  const emptyAvail = await page.evaluate(() => ({
    rows: [...document.querySelectorAll(".modal .ws-add-row")].map((r) => r.querySelector("input")?.dataset.addProject),
    names: [...document.querySelectorAll(".modal .ws-add-row b")].map((b) => b.textContent),
    text: document.querySelector(".modal")?.innerText || "",
  }));
  check("A18 仅默认项目时空态内联「添加项目」打开同一添加菜单；「已有项目」列出全部 6 个普通项目且不含默认项目",
    emptyMenu.join(",") === "choose-existing-project,choose-new-project" && emptyAvail.rows.length === 6 && emptyAvail.names.join(",") === "预约服务,运维控制台,团队知识库,增长实验,数据看板,移动端 App" && !emptyAvail.text.includes("默认项目"),
    JSON.stringify({ emptyMenu, emptyAvail }));
  await page.locator(".modal-foot .btn").filter({ hasText: "取消" }).click();
  await sleep(180);
  await page.locator('.ws-sess[data-session="t2"]').click();
  await page.waitForFunction(() => document.querySelector(".ws-shell")?.getAttribute("data-ws-project") === "default" && !!document.querySelector('[data-stub-project="default"]'), null, { timeout: 6000 });
  await sleep(360);
  const emptySel = await page.evaluate(() => ({
    active: document.querySelector(".ws-sess.active")?.dataset.session || "",
    stubProject: document.querySelector(".chat-panel[data-stub-project]")?.dataset.stubProject || "",
    stubCurrent: document.querySelector(".chat-panel[data-stub-project]")?.dataset.stubCurrent || "",
  }));
  check("A19 仅默认项目时可打开默认项目会话 t2（ChatPanel projectId=default、当前会话 t2）",
    emptySel.active === "t2" && emptySel.stubProject === "default" && emptySel.stubCurrent === "t2", JSON.stringify(emptySel));

  /* ============ H. 深色 / 1100×700 / 390×844 ============ */
  await page.setViewportSize({ width: 1440, height: 900 });
  await fresh("&theme=dark");
  const md = await treeMetrics(page);
  check("A20 1440×900 深色主题：默认项目可见、徽标/图标用主色令牌（主色浅底/主色）、间距 12px、无横向溢出",
    md.theme === "dark" && md.defVisible && md.badgeText === "默认" && md.gap === 12 && md.docX === 0 && md.iconBg === md.iconBgToken && md.iconColor === md.iconColorToken && md.treeW === 288,
    JSON.stringify(md));
  await mark("05-workspace-default-dark.png");

  await page.setViewportSize({ width: 1100, height: 700 });
  await fresh("");
  const m1100 = await treeMetrics(page);
  const conv1100 = await page.evaluate(() => ({
    stub: document.querySelector(".chat-panel[data-stub-project]")?.dataset.stubProject || "",
    shellW: Math.round(document.querySelector(".ws-shell")?.getBoundingClientRect().width || 0),
    treeW: Math.round(document.querySelector(".ws-tree")?.getBoundingClientRect().width || 0),
  }));
  check("A21 1100×700：默认项目置顶可用、徽标/间距 12px、左树 288 + 会话区正常、无横向溢出",
    m1100.defVisible && m1100.badgeText === "默认" && m1100.gap === 12 && m1100.docX === 0 && m1100.treeW === 288 && conv1100.stub === "p1" && conv1100.shellW === 1100,
    JSON.stringify({ m1100, conv1100 }));
  await mark("06-workspace-default-1100.png");

  await page.setViewportSize({ width: 390, height: 844 });
  await fresh("");
  const m390 = await treeMetrics(page);
  const mob0 = await page.evaluate(() => ({
    view: document.querySelector(".ws-shell")?.getAttribute("data-mobile-view"),
    treeW: Math.round(document.querySelector(".ws-tree")?.getBoundingClientRect().width || 0),
    actionsOpacity: document.querySelector(".ws-proj--default .ws-proj-actions") ? getComputedStyle(document.querySelector(".ws-proj--default .ws-proj-actions")).opacity : "",
    plusBox: (() => { const b = document.querySelector('.ws-proj--default [data-act="new-session"]'); const r = b?.getBoundingClientRect(); return r ? { w: Math.round(r.width), h: Math.round(r.height) } : null; })(),
    docX: document.documentElement.scrollWidth - document.documentElement.clientWidth,
    defVisible: !!document.querySelector(".ws-proj--default") && document.querySelector(".ws-proj--default").getBoundingClientRect().height > 0,
  }));
  check("A22 390×844 单栏：左树显示默认项目与普通项目、徽标/间距 12px、操作按钮常显可点、无横向溢出",
    m390.defVisible && m390.badgeText === "默认" && m390.gap === 12 && m390.docX === 0 && m390.treeW === 390 && mob0.view === "tree" && mob0.actionsOpacity === "1" && mob0.plusBox && mob0.plusBox.w >= 24 && mob0.plusBox.h >= 24,
    JSON.stringify({ m390, mob0 }));
  await mark("07-workspace-default-390.png");
  // 窄屏单栏：点击默认项目会话进入会话视图（返回按钮可见），返回树后点击默认项目「+」新建临时会话。
  await page.locator('.ws-sess[data-session="t1"]').click();
  await page.waitForFunction(() => document.querySelector(".ws-shell")?.getAttribute("data-mobile-view") === "conv" && !!document.querySelector('[data-stub-project="default"]'), null, { timeout: 6000 });
  await sleep(360);
  const mobConv = await page.evaluate(() => ({
    view: document.querySelector(".ws-shell")?.getAttribute("data-mobile-view"),
    stubProject: document.querySelector(".chat-panel[data-stub-project]")?.dataset.stubProject || "",
    stubCurrent: document.querySelector(".chat-panel[data-stub-project]")?.dataset.stubCurrent || "",
    backVisible: !!document.querySelector(".ws-conv > .ws-back-list") && getComputedStyle(document.querySelector(".ws-conv > .ws-back-list")).display !== "none",
    docX: document.documentElement.scrollWidth - document.documentElement.clientWidth,
  }));
  await page.locator(".ws-conv > .ws-back-list").click();
  await sleep(220);
  const mobBack = await page.evaluate(() => ({
    view: document.querySelector(".ws-shell")?.getAttribute("data-mobile-view"),
    active: document.querySelector(".ws-sess.active")?.dataset.session || "",
  }));
  await page.locator('.ws-proj--default [data-act="new-session"]').click();
  await waitToast("已在「默认项目」新建临时会话（草稿），文件存放在 data/default-project");
  await page.waitForFunction(() => !!document.querySelector('#ws-sess-default .ws-sess[data-session^="new-"].active'), null, { timeout: 6000 });
  await sleep(320);
  const mobNew = await page.evaluate(() => ({
    active: document.querySelector(".ws-sess.active")?.dataset.session || "",
    activeProject: document.querySelector(".ws-sess.active")?.dataset.project || "",
    rows: [...document.querySelectorAll("#ws-sess-default .ws-sess")].map((x) => x.dataset.session),
    docX: document.documentElement.scrollWidth - document.documentElement.clientWidth,
    toast: [...document.querySelectorAll(".toast")].map((t) => t.textContent.trim()).join("|"),
  }));
  check("A23 390×844 默认项目：点击会话切换单栏会话视图（ChatPanel projectId=default）并可返回树；点击「+」新建临时会话出现在默认项目并选中，toast 正确、无横向溢出",
    mobConv.view === "conv" && mobConv.stubProject === "default" && mobConv.stubCurrent === "t1" && mobConv.backVisible && mobConv.docX === 0
    && mobBack.view === "tree" && mobBack.active === "t1"
    && mobNew.active.startsWith("new-") && mobNew.activeProject === "default" && mobNew.rows.length === 3 && mobNew.rows[0] === mobNew.active && mobNew.docX === 0
    && mobNew.toast.includes("已在「默认项目」新建临时会话（草稿），文件存放在 data/default-project"),
    JSON.stringify({ mobConv, mobBack, mobNew }));

  /* ============ I. 归档页默认项目显示名映射 ============ */
  await page.setViewportSize({ width: 1440, height: 900 });
  await page.goto(base + "?mode=archive", { waitUntil: "load" });
  await page.waitForSelector(".arch-page .arch-group", { timeout: 12000 });
  await sleep(420);
  const arch0 = await page.evaluate(() => {
    const sel = document.querySelector("#archProject");
    return {
      options: [...(sel?.options || [])].map((o) => ({ value: o.value, label: o.textContent })),
      groups: [...document.querySelectorAll(".arch-group")].map((g) => ({ id: g.dataset.archProject, name: g.querySelector(".arch-group-name")?.textContent, count: g.querySelector(".arch-group-count")?.textContent })),
      removedLabel: [...(sel?.options || [])].some((o) => o.textContent === "已移除的项目"),
      defaultTag: document.querySelector('.arch-group[data-arch-project="default"] .tag')?.textContent || "",
      summary: document.querySelector(".arch-summary")?.textContent || "",
    };
  });
  check("A24 归档页：chat_archived_projects 返回 default 时分组与项目下拉映射为「默认项目」，不显示「未加入工作区」标签；其它项目（预约服务等）与计数不变，无「已移除的项目」误映射",
    arch0.options.some((o) => o.value === "default" && o.label === "默认项目") && !arch0.removedLabel
    && arch0.options.find((o) => o.value === "p1")?.label === "预约服务"
    && arch0.groups.some((g) => g.id === "default" && g.name === "默认项目" && g.count === "1")
    && arch0.groups.some((g) => g.id === "p1" && g.name === "预约服务" && g.count === "23")
    && arch0.groups.filter((g) => g.id === "default").length === 1
    && arch0.defaultTag === "",
    JSON.stringify(arch0));
  await page.locator("#archProject").selectOption("default");
  await page.waitForSelector('.arch-group[data-arch-project="default"] .arch-row[data-arch-id="t_arch1"]', { timeout: 6000 });
  await sleep(260);
  const arch1 = await page.evaluate(() => ({
    groupName: document.querySelector('.arch-group[data-arch-project="default"] .arch-group-name')?.textContent || "",
    rowTitle: document.querySelector('.arch-row[data-arch-id="t_arch1"] .arch-row-title')?.textContent || "",
    groups: [...document.querySelectorAll(".arch-group")].map((g) => g.dataset.archProject),
    summary: document.querySelector(".arch-summary")?.textContent || "",
    tag: document.querySelector('.arch-group[data-arch-project="default"] .tag')?.textContent || "",
  }));
  await mark("09-archive-default-group.png");
  await page.locator('.arch-row[data-arch-id="t_arch1"] [data-act="open-archived"]').click();
  await page.waitForSelector(".arch-modal", { timeout: 5000 });
  await sleep(420);
  const archModal = await page.evaluate(() => ({
    sub: document.querySelector(".arch-modal .arch-v-sub")?.innerText.replace(/\r?\n+/g, " ") || "",
    note: document.querySelector(".arch-modal .arch-note")?.innerText.replace(/\r?\n+/g, " ") || "",
    messages: document.querySelectorAll(".arch-modal .arch-modal-msgs .msg, .arch-modal .arch-modal-msgs [class*='msg']").length,
  }));
  await page.locator('.arch-modal-actions [data-act="restore-archived"]').click();
  await waitToast("已恢复会话「归档的临时任务草稿」到「默认项目」的历史中");
  await sleep(360);
  const archAfter = await page.evaluate(() => ({
    modal: !!document.querySelector(".arch-modal"),
    restored: window.__db.sessions.find((s) => s.id === "t_arch1")?.archivedAt === 0,
    toast: [...document.querySelectorAll(".toast")].map((t) => t.textContent.trim()).join("|"),
  }));
  check("A25 归档页筛选「默认项目」后显示其归档会话；只读查看对话框项目名/恢复提示为「默认项目」；恢复 toast 同步映射并恢复原会话",
    arch1.groupName === "默认项目" && arch1.rowTitle === "归档的临时任务草稿" && arch1.groups.join(",") === "default" && arch1.summary.includes("1 个项目")
    && archModal.sub.includes("默认项目") && !archModal.sub.includes("已移除的项目") && archModal.note.includes("恢复后将回到「默认项目」的会话历史")
    && !archAfter.modal && archAfter.restored && archAfter.toast.includes("已恢复会话「归档的临时任务草稿」到「默认项目」的历史中"),
    JSON.stringify({ arch1, archModal, archAfter }));

  /* ============ J. 设计/软件同条件度量对照（1440×900 浅/深 + 仅默认项目） ============ */
  await openDesign("?design=workspace-cr196", 1440, 900);
  const designLight = await treeMetrics(designPage);
  const swLight = await (async () => { await page.setViewportSize({ width: 1440, height: 900 }); await fresh(""); return treeMetrics(page); })();
  const pick = (m) => ({
    gap: m.gap, treeW: m.treeW, headH: m.headH, rowH: m.rowH, nameFs: m.nameFs, nameFw: m.nameFw,
    badgeText: m.badgeText, badge: m.badge, iconBg: m.iconBg, iconColor: m.iconColor,
  });
  paired.light = { design: pick(designLight), software: pick(swLight) };
  check("A26 设计/软件同条件度量（1440×900 浅色）：默认项目间距 12px、树宽 288、头部 44、行高 32、名称字号/字重、徽标「默认」的尺寸/颜色/字号/字重、图标主色浅底/主色逐项一致",
    JSON.stringify(paired.light.design) === JSON.stringify(paired.light.software)
    && swLight.gap === 12 && swLight.defVisible && designLight.defVisible,
    JSON.stringify(paired.light));

  await openDesign("?design=workspace-cr196&theme=dark", 1440, 900);
  const designDark = await treeMetrics(designPage);
  await fresh("&theme=dark");
  const swDark = await treeMetrics(page);
  paired.dark = { design: pick(designDark), software: pick(swDark) };
  check("A27 设计/软件同条件度量（1440×900 深色）：默认项目间距、徽标、主色图标与普通行几何逐项一致",
    designDark.theme === "dark" && swDark.theme === "dark" && JSON.stringify(paired.dark.design) === JSON.stringify(paired.dark.software),
    JSON.stringify(paired.dark));

  await openDesign("?design=workspace-cr196&scene=workspace-empty", 1440, 900, ".ws-empty--inline");
  const designInline = await inlineMetrics(designPage);
  const designEmptyTree = await treeMetrics(designPage);
  await fresh("&empty=1");
  const swInline = await inlineMetrics(page);
  const swEmptyTree = await treeMetrics(page);
  paired.empty = { design: { inline: designInline, gap: designEmptyTree.gap, count: designEmptyTree.defVisible }, software: { inline: swInline, gap: swEmptyTree.gap, count: swEmptyTree.defVisible } };
  check("A28 设计/软件同条件度量（仅默认项目空态）：.ws-empty--inline 有效计算样式（内边距/对齐/标题/说明/按钮间距）与设计稿一致，默认项目置顶且无普通列表",
    designInline && swInline && JSON.stringify({ ...designInline, text: undefined }) === JSON.stringify({ ...swInline, text: undefined })
    && swInline.text.includes("尚未添加常用项目") && designInline.text.includes("尚未添加常用项目") && swEmptyTree.defVisible && swEmptyTree.ordinaryInList === 0,
    JSON.stringify(paired.empty));

  check("页面脚本异常为 0（软件与设计页面 pageerror/console.error）", errors.length === 0, errors.join(" | "));

  const shotsOut = fs.readdirSync(shotDir).filter((f) => f.endsWith(".png")).sort();
  const shaFile = (f) => crypto.createHash("sha256").update(fs.readFileSync(f)).digest("hex").toUpperCase();
  const sources = [
    "src/modules/workspace/WorkspaceHome.tsx",
    "src/modules/workspace/workspace.css",
    "src/modules/settings/SettingsArchive.tsx",
    "src/api/index.ts",
    "src-tauri/src/commands/projects.rs",
    "src-tauri/src/storage_layout.rs",
    "src-tauri/src/lib.rs",
    "scripts/cr201-harness/workspace-harness.tsx",
    "scripts/cr201-harness/mock-ipc.js",
  ];
  const designFiles = [
    "docs/UI/仿真原型UI.html",
    "docs/UI/workspace-cr196/index.html",
    "docs/UI/workspace-cr196/cr196.css",
    "docs/UI/workspace-cr196/cr196.js",
  ];
  const result = {
    task: "CR-201 部分 A：工作区默认项目（FEAT-021 / STORY-251）· 隔离软件验证",
    kind: "前方组件隔离验证（真实 WorkspaceHome + workspace.css + SettingsArchive + mock __ipc；ChatPanel 为契约替身；非真实 Tauri/WebView2、非真实 SQLite/目录、非用户验收）",
    time: new Date().toISOString(),
    viewports: ["1440x900 light", "1440x900 dark", "1100x700 light", "390x844 light"],
    checksPassed: checks.length,
    checksTotal: checks.length,
    checks,
    pageErrors: errors,
    screenshots: shotsOut,
    screenshotCount: shotsOut.length,
    pairedMetrics: paired,
    designEvidence: {
      script: "scripts/verify-cr201-design.mjs",
      results: "docs/Test/cr201-design-results.json",
      screenshots: {
        "01-workspace-default-light.png": "docs/Test/screenshots/cr201-design/01-workspace-default-light.png",
        "03-workspace-search-default.png": "docs/Test/screenshots/cr201-design/03-workspace-search-default.png",
        "04-workspace-default-only.png": "docs/Test/screenshots/cr201-design/07-workspace-default-only.png",
        "05-workspace-default-dark.png": "docs/Test/screenshots/cr201-design/08-workspace-default-dark.png",
        "06-workspace-default-1100.png": "docs/Test/screenshots/cr201-design/09-workspace-default-1100.png",
        "07-workspace-default-390.png": "docs/Test/screenshots/cr201-design/10-workspace-default-390.png",
      },
      note: "设计稿截图由 verify-cr201-design.mjs 生成（UI-CR196-v1.5 §16，入口 docs/UI/仿真原型UI.html?design=workspace-cr196）；软件截图为本脚本 real WorkspaceHome + 真实 workspace.css 同视口/主题下生成；两者外壳不同（设计稿含应用顶栏与左侧主导航，软件夹具仅挂载 WorkspaceHome），树内几何/颜色/文案以上述成对度量与断言为准。",
    },
    sourceSha256: Object.fromEntries(sources.map((f) => [f, shaFile(f)])),
    designSha256: Object.fromEntries(designFiles.map((f) => [f, shaFile(f)])),
    unverified: [
      "真实 Tauri/WebView2 整窗与默认项目真实目录/SQLite 记录创建（AC-CR201-05 的真实落盘部分）",
      "真实 ChatPanel 渲染与默认项目会话在真实数据库中的置顶/分叉/归档/删除",
      "真实应用内项目管理页与主导航角标渲染（本脚本以 list_projects 排除 default 与候选用例验证数据层）",
      "用户验收；本次仅隔离验证，不宣称用户已验收",
    ],
  };
  fs.writeFileSync(path.join(root, "docs/Test/cr201-workspace-software-results.json"), JSON.stringify(result, null, 2) + "\n", "utf8");
  console.log(`CR-201 工作区默认项目软件隔离验证 ${checks.length}/${checks.length} 通过；截图 ${shotsOut.length} 张；页面异常 ${errors.length}`);
} finally {
  await browser.close();
  server.close();
}
