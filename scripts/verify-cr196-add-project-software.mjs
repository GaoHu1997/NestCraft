// CR-196 新增项目入口隔离验证：真实 WorkspaceHome + 共享 ProjectFormModal + 真实 CSS，mock __ipc。
// 仅验证前端组件交互，不代表真实 Tauri/WebView2、真实数据库或用户验收。
import fs from "node:fs";
import path from "node:path";
import http from "node:http";
import crypto from "node:crypto";
import { createRequire } from "node:module";
import { chromium } from "file:///C:/Users/gaohu/AppData/Local/npm-cache/_npx/e41f203b7505f1fb/node_modules/playwright/index.mjs";

const require = createRequire(import.meta.url);
const esbuild = require("esbuild");
const root = process.cwd();
const outDir = path.resolve("docs/tmp/cr196-add-project-software-build");
const shotDir = path.resolve("docs/Test/screenshots/cr196-add-project-software");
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
  name: "cr196-add-isolate",
  setup(build) {
    build.onResolve({ filter: /^@tauri-apps\/api\/(core|event|app|window)$/ }, (args) => ({ path: args.path, namespace: "cr196-tauri" }));
    build.onLoad({ filter: /.*/, namespace: "cr196-tauri" }, (args) => ({ contents: stubs[args.path], loader: "js", resolveDir: root }));
    build.onResolve({ filter: /^@\/modules\/chat\/ChatPanel$/ }, () => ({ path: path.resolve(root, "scripts/cr196-harness/chatpanel-stub.tsx") }));
    build.onResolve({ filter: /\?url$/ }, (args) => ({ path: args.path, namespace: "cr196-url" }));
    build.onLoad({ filter: /.*/, namespace: "cr196-url" }, () => ({ contents: "export default '';", loader: "js" }));
  },
};

await esbuild.build({
  entryPoints: [path.resolve(root, "scripts/cr196-harness/add-project-harness.tsx")],
  bundle: true, outdir: outDir, format: "esm", jsx: "automatic", splitting: true,
  loader: { ".css": "css", ".woff": "file", ".woff2": "file", ".ttf": "file", ".svg": "file", ".png": "file" },
  assetNames: "[name]",
  plugins: [plugin], define: { "process.env.NODE_ENV": "\"development\"" }, alias: { "@": path.resolve(root, "src") },
  logLevel: "warning",
});
fs.writeFileSync(path.join(outDir, "index.html"), `<!doctype html><html data-theme="light"><head><meta charset="utf-8"><title>CR-196 新增项目入口隔离验证</title><link rel="stylesheet" href="add-project-harness.css"><link rel="stylesheet" href="fixture.css"></head><body><div id="root"></div><script type="module" src="add-project-harness.js"></script></body></html>`, "utf8");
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
const page = await browser.newPage({ viewport: { width: 1440, height: 900 }, deviceScaleFactor: 2 });
const errors = [];
page.on("pageerror", (e) => { errors.push(String(e)); console.error("PAGEERROR", String(e)); });
page.on("console", (m) => { if (m.type() === "error") console.error("CONSOLE", m.text()); });
await page.addInitScript({ path: path.resolve(root, "scripts/cr196-harness/mock-ipc.js") });

const checks = [];
const check = (name, ok, detail = "") => { if (!ok) throw new Error("FAIL: " + name + (detail ? " | " + detail : "")); checks.push(name); };
const sleep = (ms) => page.waitForTimeout(ms);
const fresh = async (extra = "") => {
  await page.goto(base + "?mode=workspace" + extra, { waitUntil: "load" });
  await page.waitForSelector(".ws-shell", { timeout: 20000 });
  await sleep(420);
};
const shot = async (name) => { await sleep(140); await page.screenshot({ path: path.join(shotDir, name) }); };

try {
  await fresh();
  await page.waitForSelector(".ws-proj");
  // 1. 添加项目按钮仅图标 + 菜单
  const btn0 = await page.evaluate(() => { const b = document.querySelector("#addProjectBtn"); const r = b.getBoundingClientRect(); return { text: b.innerText.trim(), hasIcon: !!b.querySelector("svg"), w: Math.round(r.width), h: Math.round(r.height), title: b.getAttribute("title"), aria: b.getAttribute("aria-label"), haspopup: b.getAttribute("aria-haspopup"), expanded: b.getAttribute("aria-expanded") }; });
  check("添加项目按钮仅显示图标：无文字、26×26、可读名称「添加项目」、aria-haspopup=menu、aria-expanded=false", btn0.text === "" && btn0.hasIcon && btn0.w === 26 && btn0.h === 26 && btn0.title === "添加项目" && btn0.aria === "添加项目" && btn0.haspopup === "menu" && btn0.expanded === "false", JSON.stringify(btn0));
  await page.locator("#addProjectBtn").click();
  await sleep(140);
  const menu0 = await page.evaluate(() => { const m = document.querySelector(".ws-add-menu"); if (!m) return null; return { role: m.getAttribute("role"), label: m.getAttribute("aria-label"), items: [...m.querySelectorAll('[role="menuitem"]')].map((b) => ({ act: b.dataset.act, title: b.querySelector("b")?.textContent, desc: b.querySelector("small")?.textContent })), expanded: document.querySelector("#addProjectBtn")?.getAttribute("aria-expanded") }; });
  check("点击添加图标弹出选项菜单 role=menu：已有项目（从项目管理选择未加入的项目）/ 新增项目（新建项目，同时显示在项目管理）", menu0 && menu0.role === "menu" && menu0.label === "添加项目" && menu0.items.map((i) => i.act).join(",") === "choose-existing-project,choose-new-project" && menu0.items.map((i) => i.title).join("|") === "已有项目|新增项目" && menu0.items[0].desc.includes("未加入") && menu0.items[1].desc.includes("项目管理") && menu0.expanded === "true", JSON.stringify(menu0));
  await shot("01-add-project-menu.png");
  await page.keyboard.press("Escape");
  await sleep(120);
  check("Escape 关闭添加选项菜单，按钮 aria-expanded=false", await page.locator(".ws-add-menu").count() === 0 && await page.locator("#addProjectBtn").getAttribute("aria-expanded") === "false");

  // 2. 已有项目：仅列出未加入项目
  await page.locator("#addProjectBtn").click();
  await sleep(100);
  await page.locator('[data-act="choose-existing-project"]').click();
  await page.waitForSelector(".modal");
  await sleep(260);
  const exist1 = await page.evaluate(() => ({ title: document.querySelector(".modal h2")?.textContent, role: document.querySelector(".modal")?.getAttribute("aria-modal"), rows: [...document.querySelectorAll(".modal .ws-add-row")].map((r) => ({ id: r.querySelector("input")?.dataset.addProject, name: r.querySelector("b")?.textContent })) }));
  check("「已有项目」打开「添加项目到工作区」弹窗：只列项目管理中未加入工作区的数据看板/移动端 App（不含 p1..p4）", exist1.title === "添加项目到工作区" && exist1.role === "true" && exist1.rows.map((r) => r.id).join(",") === "p5,p6" && !exist1.rows.some((r) => ["p1", "p2", "p3", "p4"].includes(r.id)), JSON.stringify(exist1));
  await page.locator(".modal-foot .btn").filter({ hasText: "取消" }).click();
  await sleep(180);
  check("取消已有项目弹窗后关闭且未改变工作区（仍 4 个项目）", await page.locator(".modal").count() === 0 && await page.locator(".ws-proj").count() === 4);

  // 3. 新增项目：复用真实 ProjectFormModal
  await page.locator("#addProjectBtn").click();
  await sleep(100);
  await page.locator('[data-act="choose-new-project"]').click();
  await page.waitForSelector(".modal");
  await sleep(220);
  const np0 = await page.evaluate(() => { const m = document.querySelector(".modal"); const r = m.getBoundingClientRect(); return { title: m.querySelector("h2")?.textContent, w: Math.round(r.width), notice: m.querySelector(".project-form-note")?.textContent || "", labels: [...m.querySelectorAll(".field > label")].map((l) => l.textContent.trim()), namePlaceholder: m.querySelector(".project-name-row input")?.getAttribute("placeholder"), kinds: [...m.querySelectorAll(".form-two select option")].map((o) => o.textContent), rootReadOnly: m.querySelector(".input-with-btn input")?.readOnly === true, browseBtn: [...m.querySelectorAll(".input-with-btn .btn")].map((b) => b.textContent.trim()).join(","), footer: [...m.querySelectorAll(".modal-foot .btn")].map((b) => b.textContent.trim()).join("|") }; });
  check("「新增项目」打开真实项目管理新建表单（宽 620），顶部说明同步项目管理与工作区：项目名称/项目标识（可选）/类型/负责人/项目描述/项目标签/本地目录；类型 编码项目/办公项目；目录只读+浏览…；取消|创建项目", np0.title === "新建项目" && np0.w === 620 && np0.notice.includes("项目管理") && np0.notice.includes("自动加入当前工作区") && np0.labels.join("|") === "项目名称|项目标识（可选）|类型|负责人|项目描述|项目标签|本地目录" && np0.namePlaceholder === "例如：活动签到" && np0.kinds.join("|") === "编码项目|办公项目" && np0.rootReadOnly && np0.browseBtn === "浏览…" && np0.footer === "取消|创建项目", JSON.stringify(np0));
  await page.locator(".modal .modal-foot .btn.primary").click();
  await sleep(180);
  const e1 = await page.evaluate(() => ({ modal: !!document.querySelector(".modal"), toasts: [...document.querySelectorAll(".toast")].map((t) => t.textContent.trim()).join("|") }));
  check("新建项目名称为空：提示「项目名称不能为空」，表单保持打开", e1.modal && e1.toasts.includes("项目名称不能为空"), JSON.stringify(e1));
  await page.locator('.modal input[placeholder="例如：活动签到"]').fill("活动签到");
  await page.locator(".modal .form-two input.input").fill("event-checkin");
  await page.locator('.modal input[placeholder="填写负责人"]').fill("林知夏");
  await page.locator(".modal textarea").fill("线下活动签到与名额管理");
  await page.locator('.modal input[placeholder="核心、研究"]').fill("核心、活动");
  await page.locator(".modal .form-two select").selectOption("work");
  await page.locator(".modal .modal-foot .btn.primary").click();
  await sleep(180);
  const e2 = await page.evaluate(() => ({ modal: !!document.querySelector(".modal"), toasts: [...document.querySelectorAll(".toast")].map((t) => t.textContent.trim()).join("|"), root: document.querySelector(".modal .input-with-btn input")?.value || "" }));
  check("新建项目未选择本地目录：提示「必须选择项目目录」，表单保持打开且目录为空", e2.modal && e2.toasts.includes("必须选择项目目录") && e2.root === "", JSON.stringify(e2));
  await page.locator(".modal .input-with-btn .btn").click();
  await page.waitForFunction(() => (document.querySelector(".modal .input-with-btn input")?.value || "").includes("new-project"), null, { timeout: 4000 });
  const npPath = await page.evaluate(() => ({ root: document.querySelector(".modal .input-with-btn input")?.value || "", name: document.querySelector('.modal input[placeholder="例如：活动签到"]')?.value || "", id: document.querySelector(".modal .form-two input.input")?.value || "", owner: document.querySelector('.modal input[placeholder="填写负责人"]')?.value || "", desc: document.querySelector(".modal textarea")?.value || "", tags: document.querySelector('.modal input[placeholder="核心、研究"]')?.value || "", kind: document.querySelector(".modal .form-two select")?.value || "" }));
  check("点击「浏览…」选择目录后回填本地目录，已填写的名称/标识/负责人/描述/标签/类型保留", npPath.root.includes("new-project") && npPath.name === "活动签到" && npPath.id === "event-checkin" && npPath.owner === "林知夏" && npPath.desc === "线下活动签到与名额管理" && npPath.tags === "核心、活动" && npPath.kind === "work", JSON.stringify(npPath));
  await sleep(3300);
  await shot("02-new-project-modal.png");
  await page.evaluate(() => { window.__projectsChanged = 0; const h = () => { window.__projectsChanged += 1; }; window.addEventListener("app:projects-changed", h); window.__projectsChangedHandler = h; });
  await page.locator(".modal .modal-foot .btn.primary").click();
  await page.waitForFunction(() => !document.querySelector(".modal") && !!document.querySelector('.ws-proj[data-project="event-checkin"]'), null, { timeout: 8000 });
  await sleep(420);
  const npDone = await page.evaluate(() => {
    const p = document.querySelector('.ws-proj[data-project="event-checkin"]');
    const r = p?.getBoundingClientRect(); const sc = document.querySelector(".ws-tree-scroll")?.getBoundingClientRect();
    const inDb = window.__db.projects.find((x) => x.id === "event-checkin");
    return { projects: [...document.querySelectorAll(".ws-proj")].map((x) => x.dataset.project), name: p?.querySelector(".ws-proj-name")?.textContent || "", expanded: p?.querySelector(".ws-proj-toggle")?.getAttribute("aria-expanded"), empty: p?.querySelector(".ws-proj-empty")?.textContent || "", count: document.querySelector(".ws-count")?.textContent || "", saved: JSON.parse(window.__db.settings["workspace.projects.v1"] || "[]"), visible: !!r && !!sc && r.top >= sc.top - 1 && r.bottom <= sc.bottom + 1, active: document.querySelector(".ws-sess.active")?.dataset.session || "", events: window.__projectsChanged, db: inDb ? { name: inDb.name, kind: inDb.kind, owner: inDb.owner, description: inDb.description, tags: inDb.tags, rootUri: inDb.rootUri } : null, toasts: [...document.querySelectorAll(".toast")].map((t) => t.textContent.trim()).join("|") };
  });
  check("创建项目成功：新项目「活动签到」加入工作区并展开（暂无会话）、树中滚动可见、计数 4→5 个项目、写入 workspace setting、原当前会话 s1 保持不变", npDone.projects.includes("event-checkin") && npDone.name === "活动签到" && npDone.expanded === "true" && npDone.empty.includes("暂无会话") && npDone.count === "5 个项目" && npDone.saved.includes("event-checkin") && npDone.visible && npDone.active === "s1", JSON.stringify(npDone));
  check("项目数据真实写入 db.projects 并派发 app:projects-changed：name/kind/owner/description/tags/rootUri 与表单一致", npDone.db && npDone.db.name === "活动签到" && npDone.db.kind === "work" && npDone.db.owner === "林知夏" && npDone.db.description === "线下活动签到与名额管理" && npDone.db.tags.join("|") === "核心|活动" && npDone.db.rootUri.includes("new-project") && npDone.events >= 1 && npDone.toasts.includes("已创建项目「活动签到」并加入工作区，项目管理已同步出现"), JSON.stringify({ db: npDone.db, events: npDone.events, toasts: npDone.toasts }));
  await sleep(3300);
  await shot("03-project-created-workspace.png");
  const pmList = await page.evaluate(async () => (await window.__ipc("list_projects")).map((p) => ({ id: p.id, name: p.name })));
  check("项目管理数据源 list_projects 同步包含新建项目 event-checkin（项目管理页可读取到）", pmList.some((p) => p.id === "event-checkin" && p.name === "活动签到"), JSON.stringify(pmList.map((p) => p.id)));

  // 4. 移除新建项目只移出工作区，项目管理保留
  await page.locator('.ws-proj[data-project="event-checkin"] [data-act="project-menu"]').click();
  await sleep(140);
  await page.locator('.ws-proj-menu [data-act="ask-remove-project"]').click();
  await sleep(220);
  const rmNew = await page.evaluate(() => ({ title: document.querySelector(".modal h2")?.textContent, body: document.querySelector(".modal")?.innerText.replace(/\s+/g, " ") || "" }));
  check("移除新建项目确认框：仅移出工作区显示，项目管理不删除、会话不处理，真正删除需在项目管理中操作", rmNew.title === "从工作区移除「活动签到」？" && rmNew.body.includes("从左侧工作区列表移出") && rmNew.body.includes("项目管理中的项目不会被删除") && rmNew.body.includes("如需真正删除项目，请在「项目管理」中操作"), JSON.stringify(rmNew));
  await page.locator(".modal-foot .btn.danger-line").click();
  await sleep(380);
  const rmNewDone = await page.evaluate(() => ({ inTree: !!document.querySelector('.ws-proj[data-project="event-checkin"]'), inProjects: window.__db.projects.some((p) => p.id === "event-checkin"), saved: JSON.parse(window.__db.settings["workspace.projects.v1"] || "[]"), count: document.querySelector(".ws-count")?.textContent || "", toasts: [...document.querySelectorAll(".toast")].map((t) => t.textContent.trim()).join("|") }));
  check("确认移除新建项目：工作区与 setting 不含 event-checkin（计数 5→4 个项目），但 db.projects 仍保留（项目管理不删除）", !rmNewDone.inTree && rmNewDone.inProjects && !rmNewDone.saved.includes("event-checkin") && rmNewDone.count === "4 个项目" && rmNewDone.toasts.includes("已从工作区移除「活动签到」"), JSON.stringify(rmNewDone));
  await page.locator("#addProjectBtn").click();
  await sleep(100);
  await page.locator('[data-act="choose-existing-project"]').click();
  await page.waitForFunction(() => [...document.querySelectorAll(".modal .ws-add-row")].some((r) => r.querySelector("input")?.dataset.addProject === "event-checkin"), null, { timeout: 5000 });
  const npRe = await page.evaluate(() => [...document.querySelectorAll(".modal .ws-add-row")].map((r) => r.querySelector("input")?.dataset.addProject));
  check("移除后的新建项目仍可从「已有项目」重新选择（列表含 event-checkin/p5/p6，不含已加入的 p1..p4）", npRe.includes("event-checkin") && npRe.includes("p5") && npRe.includes("p6") && !npRe.some((id) => ["p1", "p2", "p3", "p4"].includes(id)), JSON.stringify(npRe));
  await page.locator(".modal-foot .btn").filter({ hasText: "取消" }).click();
  await sleep(180);

  // 5. 移除已有项目：只移出工作区，项目管理与会话保留
  const beforeOps = await page.evaluate(() => ({ projects: window.__db.projects.map((p) => p.id), sessions: window.__db.sessions.length, opsSessions: window.__db.sessions.filter((s) => s.projectId === "p2").length }));
  await page.locator('button[data-ws-project-menu][data-project="p2"]').click();
  await sleep(120);
  await page.locator('.ws-proj-menu [data-act="ask-remove-project"]').click();
  await sleep(220);
  const rmOps = await page.evaluate(() => ({ title: document.querySelector(".modal h2")?.textContent, body: document.querySelector(".modal")?.innerText.replace(/\s+/g, " ") || "", warn: document.querySelector(".ws-warn-box")?.innerText.replace(/\s+/g, " ") || "" }));
  check("移除已有项目确认框：说明项目与会话保留、项目管理不删除、真正删除在项目管理中操作，并保留运行中不中断提示", rmOps.title === "从工作区移除「运维控制台」？" && rmOps.body.includes("项目管理中的项目不会被删除") && rmOps.body.includes("如需真正删除项目，请在「项目管理」中操作") && rmOps.warn.includes("1 个正在执行的会话"), JSON.stringify(rmOps));
  await page.locator(".modal-foot .btn.danger-line").click();
  await sleep(380);
  const rmOpsDone = await page.evaluate(() => ({ projectsInWs: [...document.querySelectorAll(".ws-proj")].map((p) => p.dataset.project), dbProjects: window.__db.projects.map((p) => p.id), sessions: window.__db.sessions.length, opsSessions: window.__db.sessions.filter((s) => s.projectId === "p2").length, saved: JSON.parse(window.__db.settings["workspace.projects.v1"] || "[]"), count: document.querySelector(".ws-count")?.textContent || "" }));
  check("确认移除运维控制台：仅从工作区与 setting 移除 p2（余 p1,p3,p4 共 3 个项目）；项目管理 db.projects 仍含 p2，p2 的 8 条会话（7 有效+1 归档）与总会话数不变", rmOpsDone.projectsInWs.join(",") === "p1,p3,p4" && rmOpsDone.dbProjects.includes("p2") && rmOpsDone.sessions === beforeOps.sessions && rmOpsDone.opsSessions === beforeOps.opsSessions && beforeOps.opsSessions === 8 && !rmOpsDone.saved.includes("p2") && rmOpsDone.count === "3 个项目", JSON.stringify(rmOpsDone));

  // 6. 空工作区：文字按钮打开同一菜单
  await fresh("&empty=1");
  const emptyWs = await page.evaluate(() => ({ projs: document.querySelectorAll(".ws-proj").length, welcome: document.querySelector(".ws-conv-welcome")?.innerText.replace(/\s+/g, " ") || "" }));
  check("空工作区：0 个项目，右侧空态保留文字按钮「添加项目」", emptyWs.projs === 0 && emptyWs.welcome.includes("工作区还没有项目") && emptyWs.welcome.includes("添加项目"), JSON.stringify(emptyWs));
  await page.locator('.ws-conv [data-act="open-add-project"]').click();
  await sleep(140);
  const emptyMenu = await page.evaluate(() => ({ role: document.querySelector(".ws-add-menu")?.getAttribute("role"), items: [...document.querySelectorAll(".ws-add-menu [role=menuitem]")].map((b) => b.dataset.act) }));
  check("空工作区点击文字按钮「添加项目」打开同一选项菜单（已有项目/新增项目）", emptyMenu.role === "menu" && emptyMenu.items.join(",") === "choose-existing-project,choose-new-project", JSON.stringify(emptyMenu));
  await page.locator('.ws-add-menu [data-act="choose-existing-project"]').click();
  await page.waitForSelector(".modal");
  await page.waitForFunction(() => [...document.querySelectorAll(".modal .ws-add-count")].every((e) => !e.textContent.includes("…")), null, { timeout: 4000 });
  const addAll = await page.evaluate(() => [...document.querySelectorAll(".modal .ws-add-row b")].map((b) => b.textContent));
  check("空工作区从「已有项目」打开弹窗：列出项目管理全部 6 个项目", addAll.length === 6 && addAll.includes("预约服务") && addAll.includes("数据看板"), JSON.stringify(addAll));
  await page.locator(".modal-foot .btn").filter({ hasText: "取消" }).click();
  await sleep(160);
  await shot("04-workspace-empty-menu.png");

  check("全部场景 0 页面脚本异常", errors.length === 0, errors.join(" | "));
  const pngs = fs.readdirSync(shotDir).filter((f) => f.endsWith(".png")).sort();
  const srcs = ["src/modules/workspace/WorkspaceHome.tsx", "src/modules/workspace/workspace.css", "src/modules/projects/ProjectHome.tsx", "scripts/cr196-harness/mock-ipc.js"];
  fs.writeFileSync(path.join(root, "docs/Test/cr196-add-project-software-results.json"), JSON.stringify({
    task: "CR-196 工作区新增项目入口与移除边界 · 隔离组件验证（真实 WorkspaceHome + 共享 ProjectFormModal + 真实 CSS，mock __ipc，ChatPanel 替身）",
    time: new Date().toISOString(),
    kind: "前方组件隔离验证（非真实 Tauri/WebView2、非真实数据库/会话）",
    checksPassed: checks.length, checks, pageErrors: errors, screenshots: pngs,
    sha256: Object.fromEntries(srcs.map((f) => [f, crypto.createHash("sha256").update(fs.readFileSync(f)).digest("hex")])),
  }, null, 2) + "\n", "utf8");
  console.log("CR-196 新增项目入口软件隔离验证 " + checks.length + "/" + checks.length + " 通过；截图 " + pngs.length + " 张");
} finally {
  await browser.close();
  server.close();
}
