// CR-219（FEAT-025／STORY-129）软件隔离验证：
// 真实 ChatPanel / Composer（CliMarkerPopover + ReferencePopover）/ TodoPanel / ModelPicker + 真实 CSS + 合成 __ipc + 真实浏览器（msedge headless）。
// 覆盖 AC-STORY-129-CR219-01～07：! 单步浮层、前缀过滤、空态、无 CLI、CLI 主会话、插入纯文本 !<cli>（无 chip/任务/dock 标记/指令块）、
// 多标识、字面 !、裸 ! Enter 发原文、无匹配 Enter 发原文、Escape/外点/键盘、两发送路径（startSend 与 submitFirst）原文发送、
// 平台提示第 9 条替换与 subagent schema 未改、旧任务绑定产物移除、三档视口/主题、CR-212 几何、UI-SCROLL-001 动态三态。
// 仅验证隔离组件与交互/文本/几何/发送正文行为，不代表真实 Tauri/WebView2、真实模型派发或用户验收。
import fs from "node:fs";
import path from "node:path";
import http from "node:http";
import { createRequire } from "node:module";
import { chromium } from "file:///C:/Users/gaohu/AppData/Local/npm-cache/_npx/e41f203b7505f1fb/node_modules/playwright/index.mjs";

const require = createRequire(import.meta.url);
const esbuild = require("esbuild");
const root = process.cwd();
const outDir = path.resolve("docs/tmp/cr219-software-build");
const shotDir = path.resolve("docs/Test/screenshots/cr219-software");
fs.mkdirSync(outDir, { recursive: true });
fs.mkdirSync(shotDir, { recursive: true });
for (const f of fs.readdirSync(shotDir)) if (f.endsWith(".png")) fs.unlinkSync(path.join(shotDir, f));

const stubs = {
  "@tauri-apps/api/core": `export class Channel { constructor() { this.onmessage = null; } }
export async function invoke(cmd, args) { return window.__ipc(cmd, args); }
export function convertFileSrc(value) { return value; }`,
  "@tauri-apps/api/event": `export async function listen() { return () => {}; }`,
  "@tauri-apps/api/app": `export async function getVersion() { return "0.0.21"; }`,
  "@tauri-apps/api/window": `export function getCurrentWindow() { return { isMaximized: async () => false, onResized: async () => () => {}, onFocusChanged: async () => () => {}, minimize: async () => {}, toggleMaximize: async () => {}, startDragging: async () => {}, close: async () => {} }; }`,
};

const plugin = {
  name: "cr219-isolate",
  setup(build) {
    build.onResolve({ filter: /^@tauri-apps\/api\/(core|event|app|window)$/ }, (args) => ({ path: args.path, namespace: "cr219-tauri" }));
    build.onLoad({ filter: /.*/, namespace: "cr219-tauri" }, (args) => ({ contents: stubs[args.path], loader: "js", resolveDir: root }));
    build.onResolve({ filter: /\?url$/ }, (args) => ({ path: args.path, namespace: "cr219-url" }));
    build.onLoad({ filter: /.*/, namespace: "cr219-url" }, () => ({ contents: "export default '';", loader: "js" }));
  },
};

await esbuild.build({
  entryPoints: [path.resolve(root, "scripts/cr215-b-harness/harness.tsx")],
  bundle: true, outdir: outDir, format: "esm", jsx: "automatic", splitting: true,
  loader: { ".css": "css", ".woff": "file", ".woff2": "file", ".ttf": "file", ".svg": "file", ".png": "file" },
  assetNames: "[name]",
  plugins: [plugin],
  define: { "process.env.NODE_ENV": "\"development\"" },
  alias: { "@": path.resolve(root, "src") },
  logLevel: "warning",
});

fs.writeFileSync(
  path.join(outDir, "index.html"),
  `<!doctype html><html data-theme="light"><head><meta charset="utf-8"><title>CR-219 软件隔离验证</title><link rel="stylesheet" href="harness.css"><link rel="stylesheet" href="fixture.css"></head><body><div id="root"></div><script type="module" src="harness.js"></script></body></html>`,
  "utf8",
);
fs.writeFileSync(
  path.join(outDir, "fixture.css"),
  `html, body, #root { height: 100%; margin: 0; overflow: hidden; }
body { background: var(--bg); color: var(--ink); font: 13px/1.5 var(--font); }
`,
  "utf8",
);
for (const dir of ["ui/brand-icons", "brand"]) fs.mkdirSync(path.join(outDir, dir), { recursive: true });
if (fs.existsSync("public/ui/icon-sprite.svg")) fs.copyFileSync("public/ui/icon-sprite.svg", path.join(outDir, "ui/icon-sprite.svg"));
if (fs.existsSync("public/ui/brand-icons")) {
  for (const f of fs.readdirSync("public/ui/brand-icons")) fs.copyFileSync(path.join("public/ui/brand-icons", f), path.join(outDir, "ui/brand-icons", f));
}
if (fs.existsSync("public/brand/logo-sail.png")) fs.copyFileSync("public/brand/logo-sail.png", path.join(outDir, "brand/logo-sail.png"));

const mime = { ".js": "text/javascript", ".css": "text/css", ".svg": "image/svg+xml", ".png": "image/png", ".ico": "image/x-icon", ".woff2": "font/woff2" };
const server = http.createServer((req, res) => {
  const p = decodeURIComponent(new URL(req.url || "/", "http://127.0.0.1").pathname);
  if (p === "/favicon.ico") { res.statusCode = 204; res.end(); return; }
  try {
    const file = path.join(outDir, p === "/" ? "index.html" : p.replace(/^\//, ""));
    res.setHeader("content-type", mime[path.extname(p)] || "text/html");
    res.end(fs.readFileSync(file));
  } catch {
    res.statusCode = 404;
    res.end("nf");
  }
});
await new Promise((resolve) => server.listen(0, "127.0.0.1", resolve));
const base = `http://127.0.0.1:${server.address().port}/`;
const browser = await chromium.launch({
  executablePath: "C:/Program Files (x86)/Microsoft/Edge/Application/msedge.exe",
  headless: true,
  ignoreDefaultArgs: ["--hide-scrollbars"],
});
const page = await browser.newPage({ viewport: { width: 1440, height: 900 }, deviceScaleFactor: 2 });
const errors = [];
page.on("pageerror", (e) => { errors.push("pageerror: " + String(e)); console.error("PAGEERROR", String(e)); });
page.on("console", (m) => { if (m.type() === "error") { errors.push("console: " + m.text()); console.error("CONSOLE", m.text()); } });
page.on("response", (r) => { if (r.status() >= 400) { errors.push(`http ${r.status()}: ${r.url()}`); console.error("HTTP", r.status(), r.url()); } });
await page.addInitScript({ path: path.resolve(root, "scripts/cr215-b-harness/mock-ipc.js") });

const checks = [];
const failures = [];
const measured = {};
const shots = [];
const check = (name, ok, detail = "") => {
  const rec = { name, ok: Boolean(ok), detail: typeof detail === "string" ? detail : JSON.stringify(detail) };
  checks.push(rec);
  if (!ok) { failures.push(rec); console.error("FAIL  " + name + " | " + rec.detail.slice(0, 600)); }
  else console.log("PASS  " + name);
};
const sleep = (ms) => page.waitForTimeout(ms);
const shot = async (name) => { await sleep(120); await page.screenshot({ path: path.join(shotDir, name) }); shots.push(name); };

const fresh = async (query = "", vw = 1440, vh = 900, expectTodo = true) => {
  await page.setViewportSize({ width: vw, height: vh });
  await page.goto(base + "?t=" + Date.now() + query, { waitUntil: "load" });
  await page.waitForSelector(".chat-panel .chat-composer", { timeout: 20000 });
  await page.waitForFunction(() => Boolean(document.querySelector("textarea.chat-ta")), null, { timeout: 20000 });
  if (expectTodo) await page.waitForSelector('[data-testid="todo-panel"]', { timeout: 20000 });
  await sleep(550);
};

const openTodo = async () => {
  await page.waitForSelector('[data-testid="todo-panel"]', { timeout: 10000 });
  const expanded = await page.evaluate(() => Boolean(document.querySelector('[data-testid="todo-list"]')));
  if (!expanded) {
    await page.locator('[data-testid="todo-panel"] .chat-todo-header').click();
    await page.waitForSelector('[data-testid="todo-list"] li', { timeout: 8000 });
  }
  await sleep(140);
};

const openExcl = async (text = "测试!") => {
  await page.locator("textarea.chat-ta").fill("");
  await page.locator("textarea.chat-ta").fill(text);
  await page.waitForSelector('.chat-refpop[data-chat-overlay="!"]', { timeout: 8000 });
  await sleep(160);
};

const popInfo = () => page.evaluate(() => {
  const pop = document.querySelector('.chat-refpop[data-chat-overlay="!"]');
  const card = document.querySelector(".chat-composer");
  const panel = document.querySelector(".chat-panel");
  if (!pop) return { open: false };
  const r = pop.getBoundingClientRect();
  const cr = card ? card.getBoundingClientRect() : null;
  const body = pop.querySelector(".chat-refpop-body");
  return {
    open: true,
    cls: pop.className,
    role: pop.getAttribute("role"),
    ariaLabel: pop.getAttribute("aria-label"),
    theme: document.documentElement.dataset.theme,
    title: pop.querySelector(".clipop-title")?.textContent || "",
    subtitle: pop.querySelector(".clipop-query")?.textContent || "",
    rows: [...pop.querySelectorAll("[data-cli-choose]")].map((e) => ({
      id: e.getAttribute("data-cli-choose"),
      aria: e.getAttribute("aria-label") || "",
      text: e.innerText.replace(/\n+/g, " | ").trim(),
      logo: Boolean(e.querySelector(".cli-logo")),
      insert: e.querySelector(".clipop-insert")?.textContent || "",
    })),
    empty: [...pop.querySelectorAll(".chat-ref-empty")].map((e) => ({ text: e.textContent.trim(), role: e.getAttribute("role") })),
    lock: pop.querySelector(".clipop-lock")?.textContent.trim() || null,
    foot: pop.querySelector(".chat-refpop-foot")?.textContent.trim() || "",
    settings: (() => { const s = pop.querySelector('[data-excl-action="settings"]'); return s ? s.innerText.replace(/\n+/g, " | ").trim() : null; })(),
    taskRows: pop.querySelectorAll("[data-task-choose]").length,
    clearRow: Boolean(pop.querySelector("[data-cli-clear]")),
    back: Boolean(pop.querySelector(".excl-back")),
    groupTitles: pop.querySelectorAll(".chat-ref-group-title").length,
    deltaLeft: cr ? +(r.left - cr.left).toFixed(2) : null,
    deltaRight: cr ? +(cr.right - r.right).toFixed(2) : null,
    deltaWidth: cr ? +(r.width - cr.width).toFixed(2) : null,
    popOverflowX: pop.scrollWidth - pop.clientWidth,
    bodyOverflowX: body ? body.scrollWidth - body.clientWidth : null,
    bodyOverflowY: body ? body.scrollHeight - body.clientHeight : null,
    docX: document.documentElement.scrollWidth - document.documentElement.clientWidth,
    panelX: panel ? panel.scrollWidth - panel.clientWidth : null,
  };
});

const uiState = () => page.evaluate(() => {
  const ta = document.querySelector("textarea.chat-ta");
  const active = document.activeElement;
  const activeAttr = active ? (active.getAttribute("data-cli-choose") || "") : "";
  return {
    ta: ta ? ta.value : null,
    focused: Boolean(ta) && active === ta,
    caret: ta ? ta.selectionStart : null,
    activeTag: active ? `${active.tagName}${activeAttr ? ":" + activeAttr : ""}` : null,
    taskChips: document.querySelectorAll(".chat-task-chip, .chat-task-chips, [data-chip-task]").length,
    todoPanel: Boolean(document.querySelector('[data-testid="todo-panel"]')),
    todoRows: [...document.querySelectorAll('[data-testid="todo-list"] li')].map((li) => ({
      state: li.getAttribute("data-status"),
      text: li.querySelector(".chat-dock-ellipsis")?.textContent || "",
      marker: Boolean(li.querySelector(".chat-todo-cli")),
      children: li.children.length,
    })),
    popOpen: Boolean(document.querySelector('.chat-refpop[data-chat-overlay="!"]')),
    bubbles: [...document.querySelectorAll(".chat-bubble-user")].map((b) => b.innerText.trim()),
    oldTaskPop: Boolean(document.querySelector(".chat-taskclipop, .excl-title, .excl-back, [data-cli-clear], [data-task-choose]")),
  };
});

const dbState = () => page.evaluate(() => ({
  sendCalls: window.__db.calls.filter((c) => c === "chat_send").length,
  sent: window.__db.sent.map((s) => ({ ...s })),
  sessionUpdates: window.__db.sessionUpdates.map((u) => ({ ...u })),
  suspiciousCalls: window.__db.calls.filter((c) => /configure|switch_runtime|set_runtime|runtime_switch/.test(c)),
  sessions: window.__db.sessions.map((s) => ({ id: s.id, runner: s.runner, cliId: s.cliId, permissionMode: s.permissionMode })),
  session: (() => { const s = window.__db.sessions.find((x) => x.id === "s-pin") || window.__db.sessions[0]; return s ? { id: s.id, runner: s.runner, cliId: s.cliId, permissionMode: s.permissionMode } : null; })(),
  calls: [...window.__db.calls],
}));

const expectedTodoRows = "检查预约创建幂等键校验|补充退款回调幂等测试|核对超时回滚后的库存快照一致性";
const geomOk = (p) => p.open && Math.abs(p.deltaLeft) <= 1 && Math.abs(p.deltaRight) <= 1 && Math.abs(p.deltaWidth) <= 1 && p.popOverflowX <= 1 && p.bodyOverflowX <= 1 && p.docX === 0 && p.panelX === 0;

try {
  /* ========== 1. 任务 dock 原样保留、无旧任务绑定产物（AC-05） ========== */
  await fresh("");
  const s0 = await uiState();
  await openTodo();
  const dock0 = await uiState();
  const db0 = await dbState();
  check("任务 dock 保持既有形态：3 条任务同序同文、data-status=pending、无 .chat-todo-cli 标记（子元素仅图标+文本 2 个）",
    dock0.todoPanel && dock0.todoRows.length === 3 && dock0.todoRows.map((r) => r.text).join("|") === expectedTodoRows &&
    dock0.todoRows.every((r) => r.state === "pending" && r.marker === false && r.children === 2),
    dock0.todoRows);
  check("旧 CR-215 任务绑定 DOM 不存在：无 .chat-task-chip／.chat-task-chips／.chat-taskclipop／任务行／不指定行／返回按钮",
    s0.taskChips === 0 && dock0.taskChips === 0 && s0.oldTaskPop === false,
    { chips: s0.taskChips, oldTaskPop: s0.oldTaskPop });
  check("可用 CLI 复用既有 cliCands：已请求 sdk_cli_candidates", db0.calls.includes("sdk_cli_candidates"), { called: db0.calls.includes("sdk_cli_candidates") });

  /* ========== 2. 触发、单步浮层、过滤、空态（AC-01） ========== */
  await openExcl("测试!");
  const p1 = await popInfo();
  measured.pickerOpen = p1;
  check("触发：文字后直接键入「测试!」打开单步浮层：data-chat-overlay=\"!\"、role=dialog、aria-label=选择子智能体、chat-refpop chat-clipop",
    p1.open && p1.cls.includes("chat-refpop") && p1.cls.includes("chat-clipop") && p1.role === "dialog" && p1.ariaLabel === "选择子智能体",
    p1);
  check("单步浮层：标题「选择子智能体」、副标题「已启用且已安装的 CLI」，只列 4 个已启用且已安装 CLI（codex/claude/grok/mimo；未安装 gemini 与已禁用 dsh 不出现）",
    p1.title === "选择子智能体" && p1.subtitle === "已启用且已安装的 CLI" &&
    p1.rows.map((r) => r.id).join(",") === "codex,claude,grok,mimo" &&
    p1.rows.every((r) => r.logo && r.text.includes("已启用并已安装") && r.insert.includes("插入 !")) &&
    !p1.rows.some((r) => r.id === "gemini" || r.id === "dsh"),
    p1.rows);
  check("单步浮层：无任务行（0）、无不指定行、无返回按钮、无分组标题；底部说明「选中后在光标处插入 !<cli>；不选择时 ! 保留为普通文字」",
    p1.taskRows === 0 && p1.clearRow === false && p1.back === false && p1.groupTitles === 0 &&
    p1.foot === "选中后在光标处插入 !<cli>；不选择时 ! 保留为普通文字",
    { taskRows: p1.taskRows, clear: p1.clearRow, back: p1.back, foot: p1.foot });
  check("1440×900：! 浮层与输入卡片同宽同左右边缘（偏差 ≤1px，CR-212 保持），无横向溢出，4 个候选+底部说明完整可见不裁切",
    geomOk(p1) && p1.bodyOverflowY <= 1,
    { dL: p1.deltaLeft, dR: p1.deltaRight, dW: p1.deltaWidth, popX: p1.popOverflowX, bodyX: p1.bodyOverflowX, bodyY: p1.bodyOverflowY, docX: p1.docX, panelX: p1.panelX });
  const db1 = await dbState();
  check("触发不发送、不建任务、不改运行器：0 次 chat_send，runner 仍 platform、cliId 仍 null，无 chip／dock 标记，sessionUpdates 无 runner/cliId",
    db1.sendCalls === 0 && db1.session.runner === "platform" && db1.session.cliId === null &&
    db1.sessionUpdates.every((u) => u.runner === undefined && u.cliId === undefined) && db1.suspiciousCalls.length === 0 &&
    (await uiState()).taskChips === 0 && (await uiState()).todoRows.every((r) => r.marker === false),
    { session: db1.session, sendCalls: db1.sendCalls });
  await shot("01-picker-open-light.png");

  await page.locator("textarea.chat-ta").fill("修复!c");
  await sleep(220);
  const pFilter1 = await popInfo();
  check("过滤：输入「修复!c」按前缀实时过滤为 codex、claude（其余不出现），副标题显示「筛选 c」",
    pFilter1.open && pFilter1.subtitle === "筛选 c" && pFilter1.rows.map((r) => r.id).join(",") === "codex,claude",
    { subtitle: pFilter1.subtitle, rows: pFilter1.rows.map((r) => r.id) });
  await page.locator("textarea.chat-ta").fill("修复!co");
  await sleep(220);
  const pFilter2 = await popInfo();
  check("过滤：继续键入「修复!co」只剩 codex，输入值保持「修复!co」不被改写",
    pFilter2.open && pFilter2.rows.map((r) => r.id).join(",") === "codex" && (await uiState()).ta === "修复!co",
    { rows: pFilter2.rows.map((r) => r.id), ta: (await uiState()).ta });
  await shot("02-picker-filter-light.png");

  await page.locator("textarea.chat-ta").fill("测试!zzz");
  await sleep(220);
  const pEmpty = await popInfo();
  check("空态：输入「测试!zzz」只显示一行「没有匹配项」(role=status)，0 分组标题、0 候选行、0 空分组标题",
    pEmpty.open && pEmpty.rows.length === 0 && pEmpty.empty.length === 1 && pEmpty.empty[0].text === "没有匹配项" &&
    pEmpty.empty[0].role === "status" && pEmpty.groupTitles === 0 && pEmpty.foot.includes("没有匹配项"),
    pEmpty);
  await shot("03-picker-empty-light.png");

  /* ========== 3. 边界：无可用 CLI 与设置入口、CLI 主会话（AC-01/05） ========== */
  await fresh("&cli=empty");
  await page.evaluate(() => { window.__openedSettings = null; window.addEventListener("app:open-settings", (e) => { window.__openedSettings = e.detail; }); });
  await openExcl("测试!");
  const pNoCli = await popInfo();
  check("无可用 CLI：只显示「未配置可用 CLI」(role=status) 与「前往 CLI 配置管理｜设置 → SDK 与 CLI」入口，不伪造候选",
    pNoCli.open && pNoCli.rows.length === 0 && pNoCli.empty.length === 1 && pNoCli.empty[0].text === "未配置可用 CLI" &&
    pNoCli.empty[0].role === "status" && pNoCli.settings === "前往 CLI 配置管理 | 设置 → SDK 与 CLI" &&
    pNoCli.foot === "未配置可用 CLI 时不插入标识；! 保留为普通文本",
    pNoCli);
  await page.locator('[data-excl-action="settings"]').click();
  await sleep(180);
  const opened = await page.evaluate(() => window.__openedSettings);
  check("无可用 CLI：点击配置入口派发 app:open-settings，detail.tab=sdk", opened && opened.tab === "sdk", opened);
  await shot("04-no-cli-light.png");

  await fresh("&session=cli");
  await openExcl("测试!");
  const pCli = await popInfo();
  check("CLI 主会话：只显示只读说明「当前会话由 CLI 直接执行，不支持用 ! 指定其他 CLI 子智能体；请新建栖造 NestCraft 会话」，无候选、无设置入口",
    pCli.open && pCli.lock === "当前会话由 CLI 直接执行，不支持用 ! 指定其他 CLI 子智能体；请新建栖造 NestCraft 会话" &&
    pCli.rows.length === 0 && pCli.empty.length === 0 && pCli.settings === null &&
    pCli.foot === "CLI 主会话：! 保留为普通文本，不插入标识、不派发",
    pCli);
  const cliUi = await uiState();
  const cliDb = await dbState();
  check("CLI 主会话：不记录指定、不改运行器、不发送；输入仍为「测试!」",
    cliUi.ta === "测试!" && cliUi.taskChips === 0 && cliUi.todoRows.every((r) => r.marker === false) &&
    cliDb.session.runner === "cli" && cliDb.session.cliId === "codex" && cliDb.sendCalls === 0,
    { ta: cliUi.ta, session: cliDb.session, sendCalls: cliDb.sendCalls });
  await shot("05-cli-main-light.png");

  /* ========== 4. 插入纯文本 !<cli>、点击末尾不重开、标识中间不重开、多标识（AC-02） ========== */
  await fresh("");
  await openTodo();
  await openExcl("测试!");
  await page.locator('[data-cli-choose="codex"]').click();
  await page.waitForFunction(() => !document.querySelector('.chat-refpop[data-chat-overlay="!"]'), null, { timeout: 8000 });
  await sleep(220);
  const c1 = await uiState();
  const dbC1 = await dbState();
  check("选择 codex：触发片段整段替换为纯文本「测试!codex」，浮层关闭、回焦 textarea、光标在末尾，无尾随空格",
    c1.ta === "测试!codex" && c1.caret === "测试!codex".length && c1.focused && !c1.popOpen,
    c1);
  check("插入后无任务 chip、无任务 dock 标记、无任何发送、不改运行器/模型/权限（runner 仍 platform、cliId 仍 null）",
    c1.taskChips === 0 && c1.todoRows.every((r) => r.marker === false) && c1.todoRows.length === 3 &&
    dbC1.sendCalls === 0 && dbC1.session.runner === "platform" && dbC1.session.cliId === null &&
    dbC1.sessionUpdates.every((u) => u.runner === undefined && u.cliId === undefined) && dbC1.suspiciousCalls.length === 0,
    { chips: c1.taskChips, session: dbC1.session, sendCalls: dbC1.sendCalls });
  await shot("06-insert-codex.png");

  await page.locator("textarea.chat-ta").click();
  await sleep(140);
  const c2 = await uiState();
  check("点击输入框末尾：已完成的 !codex 不重新弹出浮层", c2.popOpen === false && c2.ta === "测试!codex", c2);

  await page.evaluate(() => {
    const t = document.querySelector("textarea.chat-ta");
    t.focus(); t.setSelectionRange(4, 4);
    t.dispatchEvent(new MouseEvent("click", { bubbles: true }));
  });
  await sleep(140);
  const c3 = await uiState();
  check("光标位于已有标识中间（!c|odex）：不弹出浮层、不破坏已有标识", c3.popOpen === false && c3.ta === "测试!codex", c3);

  await page.evaluate(() => { const t = document.querySelector("textarea.chat-ta"); const n = t.value.length; t.focus(); t.setSelectionRange(n, n); });
  await page.keyboard.type("，修复!");
  await sleep(180);
  const c4 = await measureUiAfterPop();
  check("同一消息继续键入「，修复!」再次打开浮层，已有「测试!codex」保持不变",
    c4.pop.open && c4.pop.rows.length === 4 && c4.ui.ta === "测试!codex，修复!", c4);
  await page.keyboard.type("cl");
  await sleep(160);
  const c5 = await popInfo();
  check("继续键入「cl」过滤为 claude", c5.open && c5.rows.map((r) => r.id).join(",") === "claude", c5.rows);
  await page.keyboard.press("Enter");
  await page.waitForFunction(() => !document.querySelector('.chat-refpop[data-chat-overlay="!"]'), null, { timeout: 6000 });
  await sleep(180);
  const c6 = await uiState();
  check("Enter 选中 claude：替换为「!claude」且不自动追加空格，浮层关闭，回焦输入框",
    c6.ta === "测试!codex，修复!claude" && c6.focused && !c6.popOpen && c6.taskChips === 0, c6);
  await page.keyboard.type("，写报告。");
  await sleep(160);
  const c7 = await uiState();
  check("继续输入「，写报告。」不弹层；完整正文「测试!codex，修复!claude，写报告。」保留多个标识与未标识任务；任务 dock 仍 3 条无标记",
    c7.ta === "测试!codex，修复!claude，写报告。" && !c7.popOpen && c7.taskChips === 0 &&
    c7.todoRows.length === 3 && c7.todoRows.every((r) => r.marker === false),
    c7);
  await shot("07-two-markers.png");

  /* ========== 5. 字面 !、键盘、Escape、外点（AC-01/02） ========== */
  await fresh("");
  await page.locator("textarea.chat-ta").fill("完成了!");
  await sleep(220);
  const b1 = await popInfo();
  const b1ui = await uiState();
  check("键入「完成了!」：裸 ! 会打开浮层（4 候选），但未选中时正文仍是字面「完成了!」，无标识写入",
    b1.open && b1.rows.length === 4 && b1ui.ta === "完成了!", { open: b1.open, rows: b1.rows.length, ta: b1ui.ta });
  await page.keyboard.press("Escape");
  await sleep(220);
  const b2 = await uiState();
  check("Escape 关闭浮层并回焦输入框，字面「完成了!」保留、无任何修改或发送",
    !b2.popOpen && b2.focused && b2.ta === "完成了!" && b2.taskChips === 0 && (await dbState()).sendCalls === 0,
    b2);

  await page.locator("textarea.chat-ta").fill("完成了!");
  await sleep(160);
  await page.keyboard.press("Enter");
  await page.waitForFunction(() => window.__db.sent.length >= 1, null, { timeout: 12000 });
  await sleep(500);
  const b3 = await uiState();
  const b3db = await dbState();
  check("裸 ! 后直接 Enter 发送原文「完成了!」：不劫持为选中第一个 CLI，mock 收到内容精确等于原文、无任何追加块",
    b3db.sent.length === 1 && b3db.sent[0].content === "完成了!" && b3.bubbles.some((b) => b === "完成了!") &&
    !b3db.sent[0].content.includes("[任务执行 CLI 指定]") && !b3.popOpen,
    { sent: b3db.sent[0], bubbles: b3.bubbles });
  await shot("08-literal-bare-send.png");

  await fresh("");
  await page.locator("textarea.chat-ta").fill("测试!zzz");
  await sleep(220);
  const n1 = await popInfo();
  await page.keyboard.press("Enter");
  await page.waitForFunction(() => window.__db.sent.length >= 1, null, { timeout: 12000 });
  await sleep(500);
  const n2 = await dbState();
  check("无匹配「测试!zzz」：浮层只显示「没有匹配项」；Enter 直接发送原文（未知标识按普通文本），无任何追加块",
    n1.open && n1.empty.length === 1 && n1.empty[0].text === "没有匹配项" &&
    n2.sent[0].content === "测试!zzz" && !n2.sent[0].content.includes("[任务执行 CLI 指定]"),
    { pop: n1.empty, sent: n2.sent[0] });

  await fresh("");
  await page.locator("textarea.chat-ta").fill("测试!");
  await page.keyboard.type("，");
  await sleep(180);
  const ct = await uiState();
  check("继续输入中文标点「，」自动关闭浮层，字面「测试!，」保留为正文，不插入任何标识",
    ct.ta === "测试!，" && !ct.popOpen && ct.taskChips === 0, ct);

  await page.locator("textarea.chat-ta").fill("测试!");
  await page.waitForSelector('.chat-refpop[data-chat-overlay="!"]', { timeout: 6000 });
  await sleep(140);
  await page.locator(".chat-composer-wrap").click({ position: { x: 4, y: 4 } });
  await sleep(240);
  const oc = await uiState();
  check("点击外部关闭浮层并回焦输入框，字面「测试!」保留", !oc.popOpen && oc.ta === "测试!" && oc.focused, oc);

  await openExcl("测试!");
  await page.keyboard.press("ArrowDown");
  await sleep(140);
  const k1 = await uiState();
  check("键盘：输入框 ArrowDown 聚焦第一个候选 codex", k1.activeTag === "BUTTON:codex", k1.activeTag);
  await page.keyboard.press("Enter");
  await page.waitForFunction(() => !document.querySelector('.chat-refpop[data-chat-overlay="!"]'), null, { timeout: 6000 });
  await sleep(220);
  const k2 = await uiState();
  check("键盘：行聚焦 Enter 选中并插入「!codex」，回焦输入框", k2.ta === "测试!codex" && k2.focused && !k2.popOpen, k2);

  await openExcl("测试!");
  await page.locator(".chat-refpop-close").click();
  await sleep(220);
  const k3 = await uiState();
  check("浮层关闭按钮：关闭并保留字面「测试!」，回焦输入框", !k3.popOpen && k3.ta === "测试!" && k3.focused, k3);

  /* ========== 6. 发送原文（startSend 路径 AC-03） ========== */
  await fresh("");
  await openTodo();
  await page.locator("textarea.chat-ta").fill("测试!codex，修复!claude，写报告。");
  await sleep(200);
  await page.locator(".chat-send").click();
  await page.waitForFunction(() => window.__db.sent.length >= 1, null, { timeout: 12000 });
  await sleep(600);
  const sentUi = await uiState();
  const sentDb = await dbState();
  measured.sentStartSend = sentDb.sent[0];
  check("发送（startSend）：mock 收到正文与输入原文完全一致「测试!codex，修复!claude，写报告。」，不含 [任务执行 CLI 指定] 或任何追加块",
    sentDb.sent[0].content === "测试!codex，修复!claude，写报告。" &&
    !sentDb.sent[0].content.includes("[任务执行 CLI 指定]") && sentDb.sent[0].content.split("\n\n").length === 1,
    sentDb.sent[0]);
  check("发送后：用户气泡原文不变、输入框清空、无任务 chip／dock 标记、任务 dock 仍 3 条原任务、无旧任务弹层",
    sentUi.bubbles.some((b) => b === "测试!codex，修复!claude，写报告。") && sentUi.ta === "" &&
    sentUi.taskChips === 0 && sentUi.todoRows.length === 3 &&
    sentUi.todoRows.map((r) => r.text).join("|") === expectedTodoRows &&
    sentUi.todoRows.every((r) => r.marker === false) && sentUi.oldTaskPop === false,
    { bubbles: sentUi.bubbles, ta: sentUi.ta, rows: sentUi.todoRows });
  check("发送不改变会话运行器／模型／权限：session 仍 runner=platform、cliId=null，无 runtime 切换调用",
    sentDb.session.runner === "platform" && sentDb.session.cliId === null && sentDb.suspiciousCalls.length === 0,
    { session: sentDb.session, suspicious: sentDb.suspiciousCalls });
  await shot("10-sent-verbatim-light.png");

  /* ========== 7. 发送原文（submitFirst 首发路径 AC-03） ========== */
  await fresh("&draft=1", 1440, 900, false);
  const draftBefore = await uiState();
  await page.locator("textarea.chat-ta").fill("测试!codex，修复!claude，写报告。");
  await sleep(220);
  await page.locator(".chat-send").click();
  await page.waitForFunction(() => window.__db.sent.length >= 1, null, { timeout: 15000 });
  await sleep(700);
  const draftDb = await dbState();
  const draftUi = await uiState();
  measured.sentSubmitFirst = draftDb.sent[0];
  check("发送（submitFirst 普通项目首发草稿）：创建会话后 chat_send 正文仍精确等于原文（含标识、无任何追加块）",
    draftBefore.todoPanel === false &&
    draftDb.sessions.some((s) => s.id.startsWith("promoted-")) &&
    draftDb.sent.length === 1 && draftDb.sent[0].content === "测试!codex，修复!claude，写报告。" &&
    !draftDb.sent[0].content.includes("[任务执行 CLI 指定]"),
    { sessions: draftDb.sessions, sent: draftDb.sent[0] });
  check("首发后用户气泡原文保留两个标识与未标识任务，无任务 chip／旧任务弹层",
    draftUi.bubbles.some((b) => b === "测试!codex，修复!claude，写报告。") && draftUi.taskChips === 0 && draftUi.oldTaskPop === false,
    { bubbles: draftUi.bubbles, chips: draftUi.taskChips });
  await shot("16-submitfirst-sent.png");

  /* ========== 8. 主题、视口与几何（AC-01/06/07） ========== */
  await fresh("&theme=dark");
  await openExcl("测试!");
  const dark = await popInfo();
  check("深色主题：! 浮层与卡片同宽（偏差 ≤1px）、4 候选完整、无横向溢出",
    geomOk(dark) && dark.rows.length === 4 && dark.bodyOverflowY <= 1 && dark.theme === "dark",
    dark);
  await shot("11-picker-open-dark.png");

  await fresh("&w=1100", 1100, 700);
  await openExcl("测试!");
  const mid = await popInfo();
  check("1100×700：! 浮层与卡片同宽（偏差 ≤1px）、4 候选完整、无横向溢出",
    geomOk(mid) && mid.rows.length === 4 && mid.bodyOverflowY <= 1, mid);
  await shot("12-picker-open-1100x700.png");

  await fresh("&w=390", 390, 844);
  await openExcl("测试!");
  const n390 = await popInfo();
  measured.narrow390 = n390;
  check("390×844：! 浮层与卡片同宽（偏差 ≤1px）、4 候选完整可见、无横向溢出",
    geomOk(n390) && n390.rows.length === 4 && n390.bodyOverflowY <= 1, n390);
  await shot("13-picker-open-390x844-light.png");

  await fresh("&w=390&theme=dark", 390, 844);
  await openExcl("测试!");
  const n390d = await popInfo();
  check("390×844 深色：! 浮层同宽、候选完整、无横向溢出",
    geomOk(n390d) && n390d.rows.length === 4 && n390d.bodyOverflowY <= 1, n390d);

  await fresh("&w=390", 390, 844);
  await page.locator("textarea.chat-ta").fill("测试!codex，修复!claude，写报告。");
  await sleep(200);
  const n390sent = await uiState();
  check("390×844：含两个内联标识的正文可输入、无旧任务产物、无弹层（句号结尾）",
    n390sent.ta === "测试!codex，修复!claude，写报告。" && !n390sent.popOpen && n390sent.taskChips === 0 &&
    (await page.evaluate(() => document.documentElement.scrollWidth - document.documentElement.clientWidth)) === 0,
    n390sent);
  await shot("15-sent-390x844-light.png");

  /* ========== 9. UI-SCROLL-001（UI-CR049-v1，700ms）软件动态三态 ========== */
  await fresh("", 1440, 420);
  await page.waitForFunction(() => !document.querySelector(".chat-panel .scrollbar-active"), null, { timeout: 4000 }).catch(() => {});
  await sleep(140);
  const scrollSetup = await page.evaluate(() => {
    const panel = document.querySelector(".chat-panel");
    const candidates = [...panel.querySelectorAll("*")].filter((el) => {
      const cs = getComputedStyle(el);
      return (cs.overflowY === "auto" || cs.overflowY === "scroll") && el.scrollHeight > el.clientHeight + 2;
    }).sort((a, b) => (b.clientHeight * b.clientWidth) - (a.clientHeight * a.clientWidth));
    const el = candidates[0] || null;
    window.__sc = el;
    if (!el) return { found: false };
    const cs = getComputedStyle(el);
    return { found: true, tag: el.tagName, cls: String(el.className || ""), scrollable: el.scrollHeight > el.clientHeight, active: el.classList.contains("scrollbar-active"), color: cs.scrollbarColor };
  });
  await page.mouse.move(720, 220);
  await sleep(160);
  const scrollHover = await page.evaluate(() => { const el = window.__sc; return el ? { active: el.classList.contains("scrollbar-active"), color: getComputedStyle(el).scrollbarColor } : null; });
  check("UI-SCROLL-001：消息区可滚动时初始与悬停不显示滚动条（无 scrollbar-active、scrollbar-color 透明）",
    scrollSetup.found && scrollSetup.scrollable && scrollSetup.active === false && /rgba\(0, 0, 0, 0\)|transparent/.test(scrollSetup.color) &&
    scrollHover && scrollHover.active === false && scrollHover.color === scrollSetup.color,
    { scrollSetup, scrollHover });
  await page.evaluate(() => { window.__sc.scrollTop = 48; });
  await sleep(90);
  const scrollOn = await page.evaluate(() => { const el = window.__sc; return { active: el.classList.contains("scrollbar-active"), color: getComputedStyle(el).scrollbarColor, top: el.scrollTop }; });
  check("UI-SCROLL-001：实际滚动时目标容器显示滚动条（scrollbar-active 且颜色变化）",
    scrollOn.active === true && scrollOn.color !== scrollSetup.color && scrollOn.top > 0,
    { before: scrollSetup.color, after: scrollOn });
  await shot("17-scrollbar-active.png");
  await sleep(380);
  await page.evaluate(() => { window.__sc.scrollTop = Math.max(0, window.__sc.scrollTop - 12); });
  await sleep(380);
  const scrollMid = await page.evaluate(() => { const el = window.__sc; return { active: el.classList.contains("scrollbar-active"), color: getComputedStyle(el).scrollbarColor }; });
  check("UI-SCROLL-001：连续滚动重置计时（首滚 760ms 后再次滚动 380ms 时仍显示）",
    scrollMid.active === true && scrollMid.color !== scrollSetup.color, scrollMid);
  await sleep(520);
  const scrollOff = await page.evaluate(() => { const el = window.__sc; return { active: el.classList.contains("scrollbar-active"), color: getComputedStyle(el).scrollbarColor }; });
  check("UI-SCROLL-001：停止滚动约 700ms 后滚动条隐藏（scrollbar-active 移除、颜色恢复透明）",
    scrollOff.active === false && scrollOff.color === scrollSetup.color,
    { before: scrollSetup.color, off: scrollOff });

  /* ========== 10. 平台主代理提示第 9 条与旧产物清理（AC-04/05） ========== */
  const rust = fs.readFileSync(path.resolve(root, "src-tauri/src/commands/platform_agent.rs"), "utf8");
  const promptStart = rust.indexOf("pub(crate) const PLATFORM_SYSTEM_PROMPT");
  const promptEnd = rust.indexOf('";', promptStart);
  const promptText = promptStart >= 0 && promptEnd > promptStart ? rust.slice(promptStart, promptEnd) : "";
  measured.promptLength = promptText.length;
  check("平台系统提示第 9 条为内联 !<cli> 标识规则：带标识任务按标识分别调用 subagent 派发独立子智能体（不同子智能体、可并行/不同 CLI、不合并）",
    promptText.includes("内联 CLI 标识") &&
    promptText.includes("测试!codex，修复!dsh，写报告") &&
    promptText.includes("分别调用 subagent 工具派发独立子智能体") &&
    promptText.includes("不同带标识的任务使用不同子智能体") &&
    promptText.includes("可并行运行、可使用不同 CLI") &&
    promptText.includes("不得把多个带标识任务合并给同一个子智能体"),
    { promptLength: promptText.length });
  check("平台系统提示：未标识任务由 AI 按既有规则判定（不强制派发、不忽略）；未知标识/普通感叹号按普通文本；不可用 CLI 如实说明不替换不伪造",
    promptText.includes("没有标识的任务") &&
    promptText.includes("按第 6 条既有规则自行判定是否派发") &&
    promptText.includes("不得因为同条消息中其它任务带标识就强行给未标识任务派发子智能体") &&
    promptText.includes("普通感叹号、未知 `!xxx`") &&
    promptText.includes("不替换成其它 CLI") &&
    promptText.includes("不伪造子智能体或完成状态") &&
    promptText.includes("不要求、不创建任务清单项"),
    { promptLength: promptText.length });
  check("平台系统提示：权限沿用既有规则（完全省略 permission 键继承、不升级、不得自行提权）",
    promptText.includes("完全省略 permission 键") && promptText.includes("不得升级、不得自行提权"), { promptLength: promptText.length });
  check("旧 [任务执行 CLI 指定] 指令块规则已从平台提示与 platform_agent.rs 全部移除（0 处）",
    !promptText.includes("[任务执行 CLI 指定]") && !promptText.includes("任务1「任务文本」") &&
    rust.split("[任务执行 CLI 指定]").length - 1 === 0,
    { occurrences: rust.split("[任务执行 CLI 指定]").length - 1 });

  const toolStart = rust.indexOf("pub(crate) fn subagent_tool_def_for");
  const toolEnd = rust.indexOf("pub(crate) fn wait_subagent_tool_def", toolStart);
  const toolText = toolStart >= 0 && toolEnd > toolStart ? rust.slice(toolStart, toolEnd) : "";
  check("subagent 工具定义／schema 未改动：name=subagent、required 仍为 [cli, task]、permission 枚举不变、描述不含内联标识/指令块字样",
    toolText.includes('name: "subagent"') &&
    toolText.includes('"required": ["cli", "task"]') &&
    toolText.includes('"enum": ["default", "plan", "agent", "auto", "full"]') &&
    toolText.includes("异步派发一个已启用的内置 CLI 子智能体执行自包含任务（本轮可选：") &&
    !toolText.includes("内联 CLI 标识") && !toolText.includes("任务执行 CLI 指定"),
    { length: toolText.length });

  const sourceFiles = [
    "src/modules/chat/Composer.tsx", "src/modules/chat/ChatPanel.tsx", "src/modules/chat/ChatDock.tsx",
    "src/modules/chat/chat.css", "src/modules/chat/chat-dock.css", "src/modules/chat/overlay.tsx",
  ];
  const sourceText = sourceFiles.map((f) => fs.readFileSync(path.resolve(root, f), "utf8")).join("\n");
  const forbidden = ["TaskCliPopover", "TaskCliConfig", "taskCliStore", "assignTaskCli", "buildTaskCliDirective", "withTaskCliDirective", "chat-task-chip", "chat-todo-cli", "chat-taskclipop", "[任务执行 CLI 指定]"];
  const leftovers = forbidden.filter((t) => sourceText.includes(t));
  check("CR-215 第 3 项旧任务绑定产物已从 Composer/ChatPanel/ChatDock/CSS 全部移除（9 类标识 0 残留）",
    leftovers.length === 0, leftovers);
  check("新实现使用 CliMarkerConfig／CliMarkerPopover／chat-clipop 且 ! 浮层挂载真实组件（源码与 DOM 一致）",
    sourceText.includes("CliMarkerConfig") && sourceText.includes("CliMarkerPopover") && sourceText.includes("chat-clipop"),
    { marker: sourceText.includes("CliMarkerPopover") });

  check("全程 0 页面异常、0 控制台错误、0 资源 4xx/5xx", errors.length === 0, errors.join(" | "));
} catch (error) {
  check("验证脚本执行未抛出异常", false, String(error && error.stack || error));
} finally {
  await browser.close();
  server.close();
}

const failed = checks.filter((c) => !c.ok);
const report = {
  generatedAt: new Date().toISOString(),
  cr: "CR-219",
  feature: "FEAT-025",
  story: "STORY-129",
  scope: "会话输入内联 !<cli> 子智能体标识：单步浮层、纯文本插入、原文发送、平台提示第 9 条替换、旧任务绑定产物移除",
  designVersion: "UI-CR219-v1",
  total: checks.length,
  passed: checks.length - failed.length,
  failed: failed.length,
  pageErrors: errors.length,
  results: checks,
  errors,
  measured,
  screenshots: shots,
};
fs.writeFileSync(path.resolve(root, "docs/Test/cr219-software-results.json"), JSON.stringify(report, null, 2), "utf8");
console.log(JSON.stringify({ total: report.total, passed: report.passed, failed: report.failed, pageErrors: report.pageErrors }));
if (failed.length) process.exitCode = 1;

async function measureUiAfterPop() {
  const pop = await popInfo();
  const ui = await uiState();
  return { pop, ui };
}
