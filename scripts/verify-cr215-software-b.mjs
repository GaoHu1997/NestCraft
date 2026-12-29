// CR-215 第 3 项（FEAT-025／STORY-129）软件隔离验证：
// 真实 ChatPanel / Composer（TaskCliPopover + ReferencePopover）/ TodoPanel / ModelPicker + 真实 CSS + 合成 __ipc + 真实浏览器（msedge headless）。
// 仅验证隔离组件与交互/文本/几何/发送正文行为，不代表真实 Tauri/WebView2、真实 SQLite、真实 CLI 子智能体派发或用户验收。
import fs from "node:fs";
import path from "node:path";
import http from "node:http";
import { createRequire } from "node:module";
import { chromium } from "file:///C:/Users/gaohu/AppData/Local/npm-cache/_npx/e41f203b7505f1fb/node_modules/playwright/index.mjs";

const require = createRequire(import.meta.url);
const esbuild = require("esbuild");
const root = process.cwd();
const outDir = path.resolve("docs/tmp/cr215-b-software-build");
const shotDir = path.resolve("docs/Test/screenshots/cr215-software-b");
fs.mkdirSync(outDir, { recursive: true });
fs.mkdirSync(shotDir, { recursive: true });
for (const f of fs.readdirSync(shotDir)) if (f.endsWith(".png")) fs.unlinkSync(path.join(shotDir, f));

const stubs = {
  "@tauri-apps/api/core": `export class Channel { constructor() { this.onmessage = null; } }
export async function invoke(cmd, args) { return window.__ipc(cmd, args); }
export function convertFileSrc(value) { return value; }`,
  "@tauri-apps/api/event": `export async function listen() { return () => {}; }`,
  "@tauri-apps/api/app": `export async function getVersion() { return "0.0.19"; }`,
  "@tauri-apps/api/window": `export function getCurrentWindow() { return { isMaximized: async () => false, onResized: async () => () => {}, onFocusChanged: async () => () => {}, minimize: async () => {}, toggleMaximize: async () => {}, startDragging: async () => {}, close: async () => {} }; }`,
};

const plugin = {
  name: "cr215-b-isolate",
  setup(build) {
    build.onResolve({ filter: /^@tauri-apps\/api\/(core|event|app|window)$/ }, (args) => ({ path: args.path, namespace: "cr215b-tauri" }));
    build.onLoad({ filter: /.*/, namespace: "cr215b-tauri" }, (args) => ({ contents: stubs[args.path], loader: "js", resolveDir: root }));
    build.onResolve({ filter: /\?url$/ }, (args) => ({ path: args.path, namespace: "cr215b-url" }));
    build.onLoad({ filter: /.*/, namespace: "cr215b-url" }, () => ({ contents: "export default '';", loader: "js" }));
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
  `<!doctype html><html data-theme="light"><head><meta charset="utf-8"><title>CR-215 第 3 项软件隔离验证</title><link rel="stylesheet" href="harness.css"><link rel="stylesheet" href="fixture.css"></head><body><div id="root"></div><script type="module" src="harness.js"></script></body></html>`,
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
const check = (name, ok, detail = "") => {
  const rec = { name, ok: Boolean(ok), detail: typeof detail === "string" ? detail : JSON.stringify(detail) };
  checks.push(rec);
  if (!ok) { failures.push(rec); console.error("FAIL  " + name + (rec.detail ? " | " + rec.detail : "")); }
  else console.log("PASS  " + name);
};
const sleep = (ms) => page.waitForTimeout(ms);
const shot = async (name) => { await sleep(120); await page.screenshot({ path: path.join(shotDir, name) }); };

const fresh = async (query = "", vw = 1440, vh = 900, expectTodo = true) => {
  await page.setViewportSize({ width: vw, height: vh });
  await page.goto(base + "?t=" + Date.now() + query, { waitUntil: "load" });
  await page.waitForSelector(".chat-panel .chat-composer", { timeout: 20000 });
  await page.waitForFunction(() => Boolean(document.querySelector(".chat-msgs")) && Boolean(document.querySelector("textarea.chat-ta")), null, { timeout: 20000 });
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

const openExcl = async (text = "!") => {
  // 先清空再输入，保证此前遗留的 ! 文本不会让 React onChange 去重而漏触发。
  await page.locator("textarea.chat-ta").fill("");
  await page.locator("textarea.chat-ta").fill(text);
  await page.waitForSelector('.chat-refpop[data-chat-overlay="!"]', { timeout: 8000 });
  await sleep(140);
};

const chooseTask = async (id) => {
  await page.locator(`[data-task-choose="${id}"]`).click();
  await page.waitForFunction(() => Boolean(document.querySelector('.chat-refpop[data-chat-overlay="!"] .excl-back')), null, { timeout: 8000 });
  await sleep(140);
};

const chooseCli = async (id) => {
  await page.locator(`[data-cli-choose="${id}"]`).click();
  await page.waitForFunction(() => !document.querySelector('.chat-refpop[data-chat-overlay="!"]'), null, { timeout: 8000 });
  await sleep(220);
};

const assignTask = async (taskId, cliId) => {
  await openExcl("!");
  await chooseTask(taskId);
  await chooseCli(cliId);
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
    title: pop.querySelector(".excl-title")?.textContent || "",
    sub: pop.querySelector(".excl-sub")?.textContent || "",
    tasks: [...pop.querySelectorAll("[data-task-choose]")].map((e) => ({
      id: e.getAttribute("data-task-choose"),
      num: e.querySelector(".task-num")?.textContent || "",
      text: e.querySelector(".task-main b")?.textContent || "",
      state: e.querySelector(".task-main span")?.textContent || "",
      assigned: e.querySelector(".task-assigned")?.textContent || null,
      arrow: e.querySelector(".task-arrow")?.textContent || null,
      aria: e.getAttribute("aria-label") || "",
    })),
    clis: [...pop.querySelectorAll("[data-cli-choose]")].map((e) => ({
      id: e.getAttribute("data-cli-choose"),
      pressed: e.getAttribute("aria-pressed"),
      text: e.innerText.replace(/\n+/g, " | ").trim(),
      logo: Boolean(e.querySelector(".cli-logo")),
      check: Boolean(e.querySelector(".excl-check")),
      small: e.querySelector("small")?.textContent || null,
    })),
    clear: (() => {
      const c = pop.querySelector("[data-cli-clear]");
      return c ? { pressed: c.getAttribute("aria-pressed"), text: c.innerText.replace(/\n+/g, " | ").trim(), check: Boolean(c.querySelector(".excl-check")) } : null;
    })(),
    back: pop.querySelector(".excl-back")?.textContent || null,
    settingsRow: (() => {
      const s = pop.querySelector('[data-excl-action="settings"]');
      return s ? s.innerText.replace(/\n+/g, " | ").trim() : null;
    })(),
    empty: [...pop.querySelectorAll(".chat-ref-empty")].map((e) => e.textContent.trim()),
    lock: pop.querySelector(".excl-lock")?.textContent.trim() || null,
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
  const chipsBox = document.querySelector(".chat-task-chips");
  const active = document.activeElement;
  const activeAttr = active
    ? (active.getAttribute("data-task-choose") || active.getAttribute("data-cli-choose") || active.getAttribute("data-chip-remove") || "")
    : "";
  return {
    ta: ta ? ta.value : null,
    focused: Boolean(ta) && active === ta,
    activeTag: active ? `${active.tagName}${activeAttr ? ":" + activeAttr : ""}` : null,
    chipsHidden: chipsBox ? chipsBox.hasAttribute("hidden") : null,
    chips: [...document.querySelectorAll(".chat-task-chip")].map((c) => ({
      task: c.getAttribute("data-chip-task"),
      cli: c.getAttribute("data-chip-cli"),
      text: c.innerText.replace(/\n+/g, " ").trim(),
      title: c.getAttribute("title"),
      aria: c.getAttribute("aria-label"),
      x: (() => {
        const b = c.querySelector(".chat-task-chip-x");
        return b ? { remove: b.getAttribute("data-chip-remove"), aria: b.getAttribute("aria-label") } : null;
      })(),
    })),
    todoPanel: Boolean(document.querySelector('[data-testid="todo-panel"]')),
    todoHeader: document.querySelector(".chat-todo-header")?.innerText.replace(/\n+/g, " ").trim() || "",
    todoRows: [...document.querySelectorAll('[data-testid="todo-list"] li')].map((li) => {
      const marker = li.querySelector(".chat-todo-cli");
      return {
        state: li.getAttribute("data-status"),
        text: li.querySelector(".chat-dock-ellipsis")?.textContent || "",
        marker: marker ? {
          text: marker.innerText.replace(/\n+/g, "").trim(),
          aria: marker.getAttribute("aria-label"),
          title: marker.getAttribute("title"),
          tag: marker.tagName,
          tabindex: marker.getAttribute("tabindex"),
        } : null,
      };
    }),
    popOpen: Boolean(document.querySelector('.chat-refpop[data-chat-overlay="!"]')),
    bubbles: [...document.querySelectorAll(".chat-bubble-user")].map((b) => b.innerText.trim()),
  };
});

const dbState = () => page.evaluate(() => ({
  sendCalls: window.__db.calls.filter((c) => c === "chat_send").length,
  sent: window.__db.sent.map((s) => ({ ...s })),
  sessionUpdates: window.__db.sessionUpdates.map((u) => ({ ...u })),
  suspiciousCalls: window.__db.calls.filter((c) => /configure|switch_runtime|set_runtime|runtime_switch/.test(c)),
  session: (() => {
    const s = window.__db.sessions.find((x) => x.id === "s-pin");
    return s ? { runner: s.runner, cliId: s.cliId, permissionMode: s.permissionMode } : null;
  })(),
  calls: [...window.__db.calls],
}));

const EXPECTED_DIRECTIVE = "[任务执行 CLI 指定]\n- 任务1「检查预约创建幂等键校验」：由 codex 执行\n- 任务2「补充退款回调幂等测试」：由 claude 执行";

try {
  /* ========== 1. 任务 dock、! 第一步、第二步、选择、两任务指定、更改与清除（AC-01/02/03） ========== */
  await fresh("");
  const s0 = await uiState();
  check("任务 dock：面板存在，标题含「任务」，进度汇总「3 待处理」", s0.todoPanel && s0.todoHeader.includes("任务") && s0.todoHeader.includes("3 待处理"), { header: s0.todoHeader });
  await openTodo();
  const dock0 = await uiState();
  check("任务 dock 展开：列出 任务1/2/3（同序同文、data-status=pending、初始无 CLI 标记）",
    dock0.todoRows.length === 3 &&
    dock0.todoRows.map((r) => r.text).join("|") === "检查预约创建幂等键校验|补充退款回调幂等测试|核对超时回滚后的库存快照一致性" &&
    dock0.todoRows.every((r) => r.state === "pending" && r.marker === null),
    dock0.todoRows);
  const db0 = await dbState();
  check("可用 CLI 复用既有 cliCands：已请求 sdk_cli_candidates", db0.calls.includes("sdk_cli_candidates"), { called: db0.calls.includes("sdk_cli_candidates") });

  await openExcl("!");
  const step1 = await popInfo();
  measured.step1 = step1;
  check("! 浮层（第一步）：[data-chat-overlay=\"!\"]、role=dialog、aria-label=为任务指定 CLI、chat-refpop chat-taskclipop",
    step1.open && step1.cls.includes("chat-refpop") && step1.cls.includes("chat-taskclipop") && step1.role === "dialog" && step1.ariaLabel === "为任务指定 CLI", step1);
  check("! 浮层第一步：标题「为任务指定 CLI」、副标题「选择要指定 CLI 的任务」、按任务 dock 同序列出 任务1/2/3（编号、文本、状态待处理、未指定、›）",
    step1.title === "为任务指定 CLI" && step1.sub === "选择要指定 CLI 的任务" &&
    step1.tasks.length === 3 && step1.tasks.map((t) => t.num).join(",") === "任务1,任务2,任务3" &&
    step1.tasks.map((t) => t.text).join("|") === "检查预约创建幂等键校验|补充退款回调幂等测试|核对超时回滚后的库存快照一致性" &&
    step1.tasks.every((t) => t.state === "待处理" && t.assigned === null && t.arrow === "›") &&
    step1.tasks[0].aria === "任务1：检查预约创建幂等键校验，待处理，未指定 CLI",
    step1);
  check("! 浮层第一步：不出现 CLI 行／空态提示；仅键入 ! 未发送任何消息", step1.clis.length === 0 && step1.clear === null && step1.empty.length === 0 && (await dbState()).sendCalls === 0, { clis: step1.clis.length, empty: step1.empty });
  await shot("01-step1-tasks-dock.png");

  await chooseTask("todo:0");
  const step2 = await popInfo();
  measured.step2 = step2;
  check("! 浮层（第二步）：标题「任务1 · 选择 CLI」、副标题含任务文本、含「‹ 返回任务列表」",
    step2.open && step2.title === "任务1 · 选择 CLI" && step2.sub === "为「检查预约创建幂等键校验」选择执行 CLI" && step2.back === "‹ 返回任务列表", { title: step2.title, sub: step2.sub, back: step2.back });
  check("! 浮层第二步：列出已启用且已安装的 4 个 CLI（codex/claude/grok/mimo，含 Logo 与版本），不出现未安装 gemini／已禁用 dsh",
    step2.clis.map((c) => c.id).join(",") === "codex,claude,grok,mimo" &&
    step2.clis.every((c) => c.logo && c.pressed === "false") &&
    step2.clis.some((c) => c.text.includes("版本 0.1.0")) && step2.clis.some((c) => c.text.includes("版本 2.3.1")) &&
    step2.clis.some((c) => c.text.includes("版本 0.3.1")) && step2.clis.some((c) => c.text.includes("版本 0.9.0")) &&
    !step2.clis.some((c) => c.id === "gemini" || c.id === "dsh"),
    step2.clis);
  check("! 浮层第二步：末尾「不指定（由平台主代理决定）」项存在，当前未指定 aria-pressed=true 且含 ✓",
    step2.clear && step2.clear.text.includes("不指定（由平台主代理决定）") && step2.clear.pressed === "true" && step2.clear.check === true, step2.clear);
  measured.geometryStep2 = { dL: step2.deltaLeft, dR: step2.deltaRight, dW: step2.deltaWidth, popX: step2.popOverflowX, bodyX: step2.bodyOverflowX, bodyY: step2.bodyOverflowY, docX: step2.docX, panelX: step2.panelX };
  check("1440×900：! 浮层（第二步）与输入卡片同宽同左右边缘（偏差 ≤1px，CR-212 保持），无横向溢出，5 个选项（4 CLI + 不指定）在浮层内完整可见不裁切",
    Math.abs(step2.deltaLeft) <= 1 && Math.abs(step2.deltaRight) <= 1 && Math.abs(step2.deltaWidth) <= 1 && step2.popOverflowX <= 1 && step2.bodyOverflowX <= 1 && step2.bodyOverflowY <= 1 && step2.docX === 0 && step2.panelX === 0,
    measured.geometryStep2);
  await shot("02-step2-clis.png");

  await chooseCli("codex");
  await sleep(220);
  const c1 = await uiState();
  check("选择 任务1→codex：浮层关闭、输入中的 ! 触发文本被移除、回焦 textarea、textarea 为空", !c1.popOpen && c1.ta === "" && c1.focused, { popOpen: c1.popOpen, ta: c1.ta, focused: c1.focused });
  check("输入区任务 chip：! 任务1 · 检查预约创建幂等键校验 → codex（data-chip-task/cli、title/aria、可移除 × aria-label）",
    c1.chips.length === 1 && c1.chips[0].task === "todo:0" && c1.chips[0].cli === "codex" &&
    c1.chips[0].text.includes("任务1 · 检查预约创建幂等键校验") && c1.chips[0].text.includes("codex") &&
    c1.chips[0].title === "任务已指定由 codex 执行" && c1.chips[0].aria === "任务已指定由 codex 执行" &&
    c1.chips[0].x.remove === "todo:0" && c1.chips[0].x.aria === "清除任务1的 CLI 指定",
    c1.chips);
  check("任务 dock 任务1 行只读标记 ! codex（span、不可聚焦、title/aria 完整），任务2/3 无标记",
    c1.todoRows.length === 3 && c1.todoRows[0].marker &&
    c1.todoRows[0].marker.text.replace(/\s+/g, "") === "!codex" && c1.todoRows[0].marker.tag === "SPAN" && c1.todoRows[0].marker.tabindex === null &&
    c1.todoRows[0].marker.aria === "任务已指定由 codex 执行" && c1.todoRows[0].marker.title === "任务已指定由 codex 执行" &&
    c1.todoRows[1].marker === null && c1.todoRows[2].marker === null,
    c1.todoRows);
  const dbC = await dbState();
  check("指定后未发送任何消息（chat_send 调用 0）、无 session 切换调用", dbC.sendCalls === 0 && dbC.sent.length === 0 && dbC.suspiciousCalls.length === 0, { sendCalls: dbC.sendCalls });
  await shot("03-task1-codex-chip-dock.png");

  await assignTask("todo:1", "claude");
  const d1 = await uiState();
  check("任务2→claude：两个 chip（任务1→codex、任务2→claude），文本与清除 aria 正确",
    d1.chips.length === 2 && d1.chips[0].task === "todo:0" && d1.chips[0].cli === "codex" &&
    d1.chips[1].task === "todo:1" && d1.chips[1].cli === "claude" && d1.chips[1].text.includes("任务2 · 补充退款回调幂等测试") &&
    d1.chips[1].x.remove === "todo:1" && d1.chips[1].x.aria === "清除任务2的 CLI 指定",
    d1.chips);
  check("任务 dock 标记：任务1 !codex、任务2 !claude、任务3 无标记",
    d1.todoRows[0].marker && d1.todoRows[0].marker.text.replace(/\s+/g, "") === "!codex" &&
    d1.todoRows[1].marker && d1.todoRows[1].marker.text.replace(/\s+/g, "") === "!claude" &&
    d1.todoRows[2].marker === null,
    d1.todoRows.map((r) => r.marker && r.marker.text));
  const dbD = await dbState();
  check("任务级指定不改变会话运行器：runner 仍 platform、cliId 仍 null，chat_session_update 未用于切换 runner/cliId，0 发送",
    dbD.session.runner === "platform" && dbD.session.cliId === null &&
    dbD.sessionUpdates.every((u) => u.runner === undefined && u.cliId === undefined) &&
    dbD.suspiciousCalls.length === 0 && dbD.sendCalls === 0,
    { session: dbD.session, updates: dbD.sessionUpdates, suspicious: dbD.suspiciousCalls });
  await shot("04-two-tasks-assigned.png");

  await openExcl("!");
  const e1 = await popInfo();
  check("再次打开第一步：任务1/2 显示已指定标记 ! codex / ! claude，aria-label 含指定情况，任务3 未指定",
    e1.tasks[0].assigned && e1.tasks[0].assigned.replace(/\s+/g, "") === "!codex" &&
    e1.tasks[1].assigned && e1.tasks[1].assigned.replace(/\s+/g, "") === "!claude" &&
    e1.tasks[2].assigned === null &&
    e1.tasks[0].aria.includes("已指定 codex") && e1.tasks[1].aria.includes("已指定 claude") && e1.tasks[2].aria.includes("未指定 CLI"),
    e1.tasks);
  await shot("05-step1-assigned.png");
  await chooseTask("todo:0");
  const e2 = await popInfo();
  check("第二步当前项：codex aria-pressed=true、含「当前指定」小标与 ✓；其余 CLI 与不指定项 aria-pressed=false",
    e2.clis.find((c) => c.id === "codex").pressed === "true" && e2.clis.find((c) => c.id === "codex").check === true && e2.clis.find((c) => c.id === "codex").small === "当前指定" &&
    e2.clis.filter((c) => c.id !== "codex").every((c) => c.pressed === "false" && c.check === false) &&
    e2.clear.pressed === "false" && e2.clear.check === false,
    e2.clis);
  await page.locator("[data-cli-clear]").click();
  await sleep(260);
  const e3 = await uiState();
  check("选「不指定」清除任务1：chip 与 dock 标记同步移除，仅剩任务2→claude，浮层关闭、回焦输入框、! 被移除",
    e3.chips.length === 1 && e3.chips[0].task === "todo:1" && e3.chips[0].cli === "claude" &&
    e3.todoRows[0].marker === null && e3.todoRows[1].marker && e3.todoRows[1].marker.text.replace(/\s+/g, "") === "!claude" &&
    !e3.popOpen && e3.ta === "" && e3.focused,
    e3);
  await page.locator('[data-chip-remove="todo:1"]').click();
  await sleep(220);
  const e4 = await uiState();
  const dbE = await dbState();
  check("点 chip × 清除任务2：chips 归零、.chat-task-chips 隐藏、dock 无 CLI 标记、仍 0 发送",
    e4.chips.length === 0 && e4.chipsHidden === true && e4.todoRows.every((r) => r.marker === null) && dbE.sendCalls === 0,
    { chips: e4.chips.length, hidden: e4.chipsHidden, sendCalls: dbE.sendCalls });
  await shot("06-after-clear.png");

  /* ========== 2. 边界：无任务、CLI 主会话、无可用 CLI、句末感叹号（AC-01/02） ========== */
  await fresh("&plan=empty", 1440, 900, false);
  await page.locator("textarea.chat-ta").fill("!");
  await page.waitForSelector('.chat-refpop[data-chat-overlay="!"]', { timeout: 8000 });
  await sleep(160);
  const f1 = await popInfo();
  check("边界·会话无任务：! 浮层只显示「当前会话还没有任务；先让 AI 列出任务后再用 ! 指定」，不列任务/CLI、不伪造任务",
    f1.open && f1.empty.length === 1 && f1.empty[0] === "当前会话还没有任务；先让 AI 列出任务后再用 ! 指定" &&
    f1.tasks.length === 0 && f1.clis.length === 0 && f1.clear === null && f1.lock === null,
    f1);
  check("边界·会话无任务：任务 dock 不存在（TodoPanel 无任务不渲染）", !(await uiState()).todoPanel, { todoPanel: (await uiState()).todoPanel });
  await shot("07-boundary-no-tasks.png");

  await fresh("&session=cli");
  await openTodo();
  await openExcl("!");
  const f2 = await popInfo();
  measured.cliMain = f2;
  check("边界·CLI 主会话：! 浮层只显示 .excl-lock「当前会话由 CLI 直接执行，不支持按任务指定其他 CLI 子智能体；请新建栖造 NestCraft 会话」，不列任务/CLI",
    f2.open && f2.lock && f2.lock.includes("当前会话由 CLI 直接执行，不支持按任务指定其他 CLI 子智能体；请新建栖造 NestCraft 会话") &&
    f2.tasks.length === 0 && f2.clis.length === 0 && f2.clear === null && f2.empty.length === 0 && f2.back === null,
    f2);
  const f2ui = await uiState();
  const f2db = await dbState();
  check("边界·CLI 主会话不记录指定、不派发：无 chip、dock 无标记、会话保持 runner=cli／cliId=codex、0 发送",
    f2ui.chips.length === 0 && f2ui.todoRows.every((r) => r.marker === null) &&
    f2db.session.runner === "cli" && f2db.session.cliId === "codex" && f2db.sendCalls === 0,
    { session: f2db.session, chips: f2ui.chips.length, sendCalls: f2db.sendCalls });
  await shot("08-boundary-cli-main.png");

  await fresh("&cli=empty");
  await openTodo();
  await openExcl("!");
  await chooseTask("todo:0");
  const f3 = await popInfo();
  check("边界·无可用 CLI：第二步只显示「未配置可用 CLI」与「前往 CLI 配置管理（设置 → SDK 与 CLI）」入口，不伪造可选项",
    f3.open && f3.empty.length === 1 && f3.empty[0] === "未配置可用 CLI" &&
    f3.settingsRow === "前往 CLI 配置管理 | 设置 → SDK 与 CLI" &&
    f3.clis.length === 0 && f3.clear === null && f3.back === "‹ 返回任务列表",
    f3);
  await shot("09-boundary-no-cli.png");

  await fresh("");
  await page.locator("textarea.chat-ta").fill("完成了!");
  await sleep(380);
  const f4 = await uiState();
  check("边界·句末感叹号「完成了!」不触发 ! 浮层，输入保持原文", !f4.popOpen && f4.ta === "完成了!", { popOpen: f4.popOpen, ta: f4.ta });
  await openExcl("!");
  const f5 = await popInfo();
  check("对照：行首 ! 正常触发 ! 浮层并列出 3 条任务", f5.open && f5.tasks.length === 3, { open: f5.open, tasks: f5.tasks.length });

  /* ========== 3. 发送附加 [任务执行 CLI 指定] 指令块（AC-04） ========== */
  await fresh("");
  await openTodo();
  await assignTask("todo:0", "codex");
  await assignTask("todo:1", "claude");
  const g0 = await uiState();
  check("发送前：任务1→codex、任务2→claude 两个 chip 与 dock 标记，输入框为空", g0.chips.length === 2 && g0.ta === "" && g0.todoRows[0].marker && g0.todoRows[1].marker, { chips: g0.chips.length, ta: g0.ta });
  await page.locator("textarea.chat-ta").fill("请按任务执行");
  await page.locator(".chat-send").click();
  await page.waitForFunction(() => window.__db.sent.length >= 1, null, { timeout: 10000 });
  await page.waitForFunction(() => [...document.querySelectorAll(".chat-bubble-user")].some((b) => b.innerText.includes("[任务执行 CLI 指定]")), null, { timeout: 12000 });
  await sleep(500);
  const gdb = await dbState();
  measured.sentFirst = gdb.sent[0];
  check("发送：mock 收到的用户消息正文末尾含精确指令块（仅 pending 且已指定的任务1/2，任务3 不写入，指令块只出现 1 次）",
    gdb.sent[0].content === `请按任务执行\n\n${EXPECTED_DIRECTIVE}` &&
    !gdb.sent[0].content.includes("核对超时回滚后的库存快照一致性") &&
    gdb.sent[0].content.split("[任务执行 CLI 指定]").length === 2,
    gdb.sent[0]);
  const g1 = await uiState();
  check("发送后：用户消息气泡显示该指令块；chip 与 dock 标记保留（D1 沿用）",
    g1.bubbles.some((b) => b.includes("[任务执行 CLI 指定]") && b.includes("- 任务1「检查预约创建幂等键校验」：由 codex 执行") && b.includes("- 任务2「补充退款回调幂等测试」：由 claude 执行")) &&
    g1.chips.length === 2 && g1.todoRows[0].marker && g1.todoRows[1].marker,
    { bubbles: g1.bubbles.map((b) => b.replace(/\n/g, "\\n")), chips: g1.chips.length });
  await shot("10-sent-directive.png");

  await page.waitForFunction(() => document.querySelector(".chat-send")?.getAttribute("aria-label") === "发送", null, { timeout: 10000 });
  await page.locator("textarea.chat-ta").fill("再执行一次");
  await page.locator(".chat-send").click({ timeout: 10000 });
  await page.waitForFunction(() => window.__db.sent.length >= 2, null, { timeout: 10000 });
  await sleep(600);
  const gdb2 = await dbState();
  check("后续消息沿用当前指定且指令块不重复追加：第二次发送正文以「再执行一次」开头 + 单个指令块",
    gdb2.sent.length === 2 && gdb2.sent[1].content === `再执行一次\n\n${EXPECTED_DIRECTIVE}` && gdb2.sent[1].content.split("[任务执行 CLI 指定]").length === 2,
    gdb2.sent[1]);

  await fresh("");
  await page.locator("textarea.chat-ta").fill("普通消息，无指定");
  await page.locator(".chat-send").click();
  await page.waitForFunction(() => window.__db.sent.length >= 1, null, { timeout: 10000 });
  await sleep(500);
  const gdb3 = await dbState();
  check("无任何任务指定时不附加指令块（正文原样发送）", gdb3.sent[0].content === "普通消息，无指定" && !gdb3.sent[0].content.includes("[任务执行 CLI 指定]"), gdb3.sent[0]);

  await fresh("&plan=with-completed");
  await openTodo();
  const gc0 = await uiState();
  check("已完成任务（任务3）在任务 dock 的 data-status=completed", gc0.todoRows.length === 3 && gc0.todoRows[2].state === "completed", gc0.todoRows);
  await openExcl("!");
  const gcStep = await popInfo();
  check("第一步：已完成任务状态列显示「已完成 · 不再派发」", gcStep.tasks[2].state === "已完成 · 不再派发", gcStep.tasks[2]);
  await chooseTask("todo:0");
  await chooseCli("codex");
  await assignTask("todo:1", "claude");
  await assignTask("todo:2", "grok");
  const gcChips = await uiState();
  check("已完成任务仍可查看/保留指定：任务1→codex、任务2→claude、任务3→grok 三个 chip 与 dock 标记",
    gcChips.chips.length === 3 && gcChips.chips[2].task === "todo:2" && gcChips.chips[2].cli === "grok" &&
    gcChips.todoRows[2].marker && gcChips.todoRows[2].marker.text.replace(/\s+/g, "") === "!grok",
    gcChips.chips);
  await page.locator("textarea.chat-ta").fill("按指定执行");
  await page.locator(".chat-send").click();
  await page.waitForFunction(() => window.__db.sent.length >= 1, null, { timeout: 10000 });
  await sleep(700);
  const gdb4 = await dbState();
  check("已完成任务不写入指令块：仅任务1/2 两条，任务3（已完成）不出现",
    gdb4.sent[0].content === `按指定执行\n\n${EXPECTED_DIRECTIVE}` &&
    !gdb4.sent[0].content.includes("任务3") && !gdb4.sent[0].content.includes("核对超时回滚后的库存快照一致性"),
    gdb4.sent[0]);
  await shot("11-completed-excluded.png");

  /* ========== 4. 键盘、Escape／外点、几何与窄档（AC-01、h） ========== */
  await fresh("");
  await openExcl("!");
  const geo = await popInfo();
  measured.geometryStep1 = { dL: geo.deltaLeft, dR: geo.deltaRight, dW: geo.deltaWidth, popX: geo.popOverflowX, bodyX: geo.bodyOverflowX, docX: geo.docX, panelX: geo.panelX };
  check("1440×900：! 浮层（第一步）与输入卡片同宽同左右边缘（偏差 ≤1px），无横向溢出",
    Math.abs(geo.deltaLeft) <= 1 && Math.abs(geo.deltaRight) <= 1 && Math.abs(geo.deltaWidth) <= 1 && geo.popOverflowX <= 1 && geo.bodyOverflowX <= 1 && geo.docX === 0 && geo.panelX === 0,
    measured.geometryStep1);
  await page.keyboard.press("ArrowDown");
  await sleep(120);
  const k1 = await uiState();
  check("键盘：输入框 ArrowDown 聚焦第一个任务行", k1.activeTag === "BUTTON:todo:0", k1.activeTag);
  await page.keyboard.press("Enter");
  await page.waitForFunction(() => Boolean(document.querySelector('.chat-refpop[data-chat-overlay="!"] .excl-back')), null, { timeout: 6000 });
  await sleep(180);
  const k2 = await uiState();
  check("键盘：Enter 进入第二步并聚焦首个 CLI 行 codex", k2.activeTag === "BUTTON:codex", k2.activeTag);
  await page.keyboard.press("ArrowDown");
  await sleep(140);
  const k3 = await uiState();
  check("键盘：ArrowDown 在 CLI 行间移动到 claude", k3.activeTag === "BUTTON:claude", k3.activeTag);
  await page.keyboard.press("Escape");
  await sleep(240);
  const k4 = await uiState();
  check("Escape 关闭 ! 浮层并回焦输入框，未记录任何指定", !k4.popOpen && k4.focused && k4.chips.length === 0, { popOpen: k4.popOpen, focused: k4.focused, chips: k4.chips.length });
  await openExcl("!");
  await page.locator(".chat-composer-wrap").click({ position: { x: 4, y: 4 } });
  await sleep(260);
  const k5 = await uiState();
  check("外点关闭 ! 浮层并回焦输入框，未记录任何指定", !k5.popOpen && k5.focused && k5.chips.length === 0, { popOpen: k5.popOpen, focused: k5.focused, chips: k5.chips.length });

  await fresh("&w=390", 390, 844);
  await openTodo();
  await openExcl("!");
  const m390a = await popInfo();
  measured.narrow390Step1 = { dL: m390a.deltaLeft, dR: m390a.deltaRight, dW: m390a.deltaWidth, popX: m390a.popOverflowX, bodyX: m390a.bodyOverflowX, docX: m390a.docX, panelX: m390a.panelX };
  check("390 窄档：! 第一步与卡片同宽（偏差 ≤1px）、3 条任务可读、无横向溢出",
    m390a.open && Math.abs(m390a.deltaLeft) <= 1 && Math.abs(m390a.deltaRight) <= 1 && Math.abs(m390a.deltaWidth) <= 1 &&
    m390a.popOverflowX <= 1 && m390a.bodyOverflowX <= 1 && m390a.docX === 0 && m390a.panelX === 0 && m390a.tasks.length === 3,
    m390a);
  await chooseTask("todo:0");
  const m390b = await popInfo();
  measured.narrow390Step2 = { dL: m390b.deltaLeft, dR: m390b.deltaRight, dW: m390b.deltaWidth, popX: m390b.popOverflowX, bodyX: m390b.bodyOverflowX, docX: m390b.docX, panelX: m390b.panelX };
  check("390 窄档：! 第二步与卡片同宽（偏差 ≤1px）、含 4 个 CLI 与不指定项、无横向溢出",
    m390b.open && Math.abs(m390b.deltaLeft) <= 1 && Math.abs(m390b.deltaRight) <= 1 && Math.abs(m390b.deltaWidth) <= 1 &&
    m390b.popOverflowX <= 1 && m390b.bodyOverflowX <= 1 && m390b.docX === 0 && m390b.panelX === 0 && m390b.clis.length === 4 && m390b.clear,
    m390b);

  await fresh("&w=372", 372, 820);
  await openTodo();
  await openExcl("!");
  const narrow1 = await popInfo();
  measured.narrow372Step1 = { dL: narrow1.deltaLeft, dR: narrow1.deltaRight, dW: narrow1.deltaWidth, popX: narrow1.popOverflowX, bodyX: narrow1.bodyOverflowX, docX: narrow1.docX, panelX: narrow1.panelX };
  check("372 窄档：! 第一步与卡片同宽（偏差 ≤1px）、任务行可读（3 条）、无横向溢出",
    narrow1.open && Math.abs(narrow1.deltaLeft) <= 1 && Math.abs(narrow1.deltaRight) <= 1 && Math.abs(narrow1.deltaWidth) <= 1 &&
    narrow1.popOverflowX <= 1 && narrow1.bodyOverflowX <= 1 && narrow1.docX === 0 && narrow1.panelX === 0 && narrow1.tasks.length === 3,
    narrow1);
  await shot("12-narrow-372-step1.png");
  await chooseTask("todo:0");
  const narrow2 = await popInfo();
  measured.narrow372Step2 = { dL: narrow2.deltaLeft, dR: narrow2.deltaRight, dW: narrow2.deltaWidth, popX: narrow2.popOverflowX, bodyX: narrow2.bodyOverflowX, docX: narrow2.docX, panelX: narrow2.panelX };
  check("372 窄档：第二步 CLI 列表与卡片同宽（偏差 ≤1px）、含 4 个 CLI 与不指定项、无横向溢出",
    narrow2.open && Math.abs(narrow2.deltaLeft) <= 1 && Math.abs(narrow2.deltaRight) <= 1 && Math.abs(narrow2.deltaWidth) <= 1 &&
    narrow2.popOverflowX <= 1 && narrow2.bodyOverflowX <= 1 && narrow2.docX === 0 && narrow2.panelX === 0 &&
    narrow2.clis.length === 4 && narrow2.clear,
    narrow2);
  await shot("13-narrow-372-step2.png");
  await chooseCli("claude");
  await sleep(200);
  const narrow3 = await uiState();
  const narrow3X = await page.evaluate(() => ({
    docX: document.documentElement.scrollWidth - document.documentElement.clientWidth,
    panelX: (() => { const p = document.querySelector(".chat-panel"); return p ? p.scrollWidth - p.clientWidth : null; })(),
    chipsX: (() => { const c = document.querySelector(".chat-task-chips"); return c ? c.scrollWidth - c.clientWidth : null; })(),
  }));
  check("372 窄档：选择任务1→claude 后 chip 与 dock 标记出现、无横向溢出",
    narrow3.chips.length === 1 && narrow3.chips[0].cli === "claude" && narrow3.todoRows[0].marker &&
    narrow3X.docX === 0 && narrow3X.panelX === 0 && narrow3X.chipsX <= 1,
    { chips: narrow3.chips, marker: narrow3.todoRows[0].marker, overflow: narrow3X });
  await shot("14-narrow-372-assigned.png");

  /* ========== 5. 平台主代理提示文本（仅提示，不改 subagent 工具 schema） ========== */
  const rust = fs.readFileSync(path.resolve(root, "src-tauri/src/commands/platform_agent.rs"), "utf8");
  const promptStart = rust.indexOf("pub(crate) const PLATFORM_SYSTEM_PROMPT");
  const promptEnd = rust.indexOf('";', promptStart);
  const promptText = promptStart >= 0 && promptEnd > promptStart ? rust.slice(promptStart, promptEnd) : "";
  measured.promptLength = promptText.length;
  check("平台系统提示补充识别 [任务执行 CLI 指定] 块：按任务分别调用 subagent 派发独立子智能体、不同任务不同子智能体、权限省略继承不升级、已完成/已取消不派发、不可用/失败如实说明不冒充不伪造",
    promptText.includes("[任务执行 CLI 指定]") &&
    promptText.includes("分别调用 subagent 工具派发独立子智能体") &&
    promptText.includes("不同任务使用不同子智能体") &&
    promptText.includes("完全省略 permission 键") && promptText.includes("不得升级") &&
    promptText.includes("对已完成、已取消或当前任务清单中不存在的任务不派发") &&
    promptText.includes("不得改用其它 CLI 冒充") && promptText.includes("也不得伪造子智能体或完成状态") &&
    promptText.includes("未出现在该块中的任务按实际情况自行处理"),
    { promptLength: promptText.length });
  const toolStart = rust.indexOf("pub(crate) fn subagent_tool_def_for");
  const toolEnd = rust.indexOf("pub(crate) fn wait_subagent_tool_def", toolStart);
  const toolText = toolStart >= 0 && toolEnd > toolStart ? rust.slice(toolStart, toolEnd) : "";
  check("subagent 工具定义／schema 未改动：name=subagent、required 仍为 [cli, task]、permission 枚举不变、描述未含指令块字样",
    toolText.includes('name: "subagent"') &&
    toolText.includes('"required": ["cli", "task"]') &&
    toolText.includes('"enum": ["default", "plan", "agent", "auto", "full"]') &&
    toolText.includes("异步派发一个已启用的内置 CLI 子智能体执行自包含任务（本轮可选：") &&
    !toolText.includes("任务执行 CLI 指定"),
    { length: toolText.length });
  check("[任务执行 CLI 指定] 在 platform_agent.rs 中只出现于系统提示（1 处），未扩散到 subagent 执行逻辑",
    rust.split("[任务执行 CLI 指定]").length - 1 === 1,
    { occurrences: rust.split("[任务执行 CLI 指定]").length - 1 });

  check("全程 0 页面异常、0 控制台错误、0 资源 4xx/5xx", errors.length === 0, errors.join(" | "));

  const report = {
    generatedAt: new Date().toISOString(),
    cr: "CR-215",
    feature: "FEAT-025",
    story: "STORY-129",
    scope: "CR-215 第 3 项：! 任务 CLI 指定两步浮层、输入区 chip、任务 dock 只读标记、发送附加 [任务执行 CLI 指定]、平台提示识别",
    designVersion: "UI-CR215-v2",
    total: checks.length,
    passed: checks.length - failures.length,
    failed: failures.length,
    checks,
    measured,
    pageErrors: errors,
    screenshots: fs.readdirSync(shotDir).filter((f) => f.endsWith(".png")).sort(),
  };
  fs.writeFileSync(path.join(root, "docs/Test/cr215-software-b-results.json"), JSON.stringify(report, null, 2));
  await browser.close();
  server.close();
  console.log(`\nCR-215 Part 3 (FEAT-025/STORY-129) software verification: ${report.passed}/${report.total} passed, ${report.failed} failed, pageErrors=${errors.length}`);
  process.exit(failures.length ? 1 : 0);
} catch (err) {
  console.error("CR-215 Part 3 software verification aborted:", err);
  try { await shot("99-failure.png"); await browser.close(); server.close(); } catch {}
  process.exit(2);
}
