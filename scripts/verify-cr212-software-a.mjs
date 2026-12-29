// CR-212 部分 A（FEAT-011／STORY-021）软件隔离验证：
// 真实 WorkspaceHome / ChatPanel / SessionHistoryList / ToastProvider + 真实 CSS + 合成 __ipc。
// 仅验证隔离组件与交互行为，不代表真实 Tauri/WebView2、真实 SQLite 或用户验收。
import fs from "node:fs";
import path from "node:path";
import http from "node:http";
import { createRequire } from "node:module";
import { chromium } from "file:///C:/Users/gaohu/AppData/Local/npm-cache/_npx/e41f203b7505f1fb/node_modules/playwright/index.mjs";

const require = createRequire(import.meta.url);
const esbuild = require("esbuild");
const root = process.cwd();
const outDir = path.resolve("docs/tmp/cr212-a-software-build");
const shotDir = path.resolve("docs/Test/screenshots/cr212-software-a");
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
  name: "cr212-a-isolate",
  setup(build) {
    build.onResolve({ filter: /^@tauri-apps\/api\/(core|event|app|window)$/ }, (args) => ({ path: args.path, namespace: "cr212a-tauri" }));
    build.onLoad({ filter: /.*/, namespace: "cr212a-tauri" }, (args) => ({ contents: stubs[args.path], loader: "js", resolveDir: root }));
    build.onResolve({ filter: /\?url$/ }, (args) => ({ path: args.path, namespace: "cr212a-url" }));
    build.onLoad({ filter: /.*/, namespace: "cr212a-url" }, () => ({ contents: "export default '';", loader: "js" }));
  },
};

await esbuild.build({
  entryPoints: [path.resolve(root, "scripts/cr212-a-harness/harness.tsx")],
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
  `<!doctype html><html data-theme="light"><head><meta charset="utf-8"><title>CR-212 部分 A 软件隔离验证</title><link rel="stylesheet" href="harness.css"><link rel="stylesheet" href="fixture.css"></head><body><div id="root"></div><script type="module" src="harness.js"></script></body></html>`,
  "utf8",
);
fs.writeFileSync(
  path.join(outDir, "fixture.css"),
  `html, body, #root { height: 100%; margin: 0; overflow: hidden; }
body { background: var(--bg); color: var(--ink); font: 13px/1.5 var(--font); }
`,
  "utf8",
);
for (const dir of ["ui", "brand"]) fs.mkdirSync(path.join(outDir, dir), { recursive: true });
if (fs.existsSync("public/ui/icon-sprite.svg")) fs.copyFileSync("public/ui/icon-sprite.svg", path.join(outDir, "ui/icon-sprite.svg"));
if (fs.existsSync("docs/UI/brand-assets-v2/logo-sail.png")) fs.copyFileSync("docs/UI/brand-assets-v2/logo-sail.png", path.join(outDir, "brand/logo-sail.png"));
if (fs.existsSync("public/brand/logo-sail.png")) fs.copyFileSync("public/brand/logo-sail.png", path.join(outDir, "brand/logo-sail.png"));

const mime = { ".js": "text/javascript", ".css": "text/css", ".svg": "image/svg+xml", ".png": "image/png", ".woff2": "font/woff2" };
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
});
const page = await browser.newPage({ viewport: { width: 1440, height: 900 }, deviceScaleFactor: 2 });
const errors = [];
page.on("pageerror", (e) => { errors.push("pageerror: " + String(e)); console.error("PAGEERROR", String(e)); });
page.on("console", (m) => { if (m.type() === "error") { errors.push("console: " + m.text()); console.error("CONSOLE", m.text()); } });
page.on("response", (r) => { if (r.status() >= 400) errors.push(`http ${r.status()}: ${r.url()}`); });
await page.addInitScript({ path: path.resolve(root, "scripts/cr212-a-harness/mock-ipc.js") });

const checks = [];
const observations = [];
const check = (name, ok, detail = "") => {
  if (!ok) throw new Error("FAIL: " + name + (detail ? " | " + detail : ""));
  checks.push(name);
};
const sleep = (ms) => page.waitForTimeout(ms);
const shot = async (name) => { await page.screenshot({ path: path.join(shotDir, name) }); };
const fresh = async (mode, extra = "", w = 1440, h = 900) => {
  await page.setViewportSize({ width: w, height: h });
  await page.goto(base + "?mode=" + mode + extra, { waitUntil: "load" });
  await page.waitForSelector(mode === "workbench" ? ".wb-history" : ".ws-shell", { timeout: 20000 });
  await sleep(700);
};
const toastTexts = () => page.evaluate(() => [...document.querySelectorAll(".toast-wrap .toast")].map((t) => ({ text: t.textContent.trim(), cls: t.className })));
const docX = () => page.evaluate(() => document.documentElement.scrollWidth - document.documentElement.clientWidth);
const draftInfo = (projectId) => page.evaluate((pid) => {
  const row = document.querySelector(`[data-ws-draft="true"][data-project="${pid}"]`);
  return {
    rows: document.querySelectorAll('[data-ws-draft="true"]').length,
    visible: Boolean(row && row.offsetParent !== null),
    active: Boolean(row && row.classList.contains("active")),
    text: row ? row.innerText.replace(/\n+/g, " ").trim() : "",
    allDrafts: [...document.querySelectorAll('[data-ws-draft="true"]')].map((el) => el.dataset.project),
  };
}, projectId);
const welcomeInfo = () => page.evaluate(() => {
  const el = document.querySelector("[data-chat-welcome]");
  return { present: Boolean(el), visible: Boolean(el && el.offsetParent !== null), ctx: document.querySelector(".chat-welcome-ctx")?.textContent?.trim() || "" };
});

// 新建成功窗口：点击后立即出现临时行/欢迎态（约 320ms），并在约 1.3s 再次确认 0 条提示（超过提示可能出现的窗口）。
const newSessionTiming = async (clickSel, waitSel, pid) => {
  await page.locator(clickSel).click();
  await page.waitForSelector(waitSel, { timeout: 8000 });
  await sleep(320);
  const early = { toast: await toastTexts(), draft: await draftInfo(pid), welcome: await welcomeInfo() };
  await sleep(900);
  const late = { toast: await toastTexts(), draftVisible: (await draftInfo(pid)).visible, welcomeVisible: (await welcomeInfo()).visible };
  observations.push({ project: pid, earlyDraftVisible: early.draft.visible, earlyDraftActive: early.draft.active, lateDraftVisible: late.draftVisible });
  return { early, late };
};

try {
  /* ========== 1. 工作区：加载 + 提示机制自检 ========== */
  await fresh("workspace");
  await page.waitForSelector('.ws-sess[data-session="s1"]', { timeout: 10000 });
  const initial = await page.evaluate(() => ({
    newButtons: document.querySelectorAll('[data-act="new-session"]').length,
    projects: [...document.querySelectorAll(".ws-proj")].map((p) => p.dataset.project),
    toasts: document.querySelectorAll(".toast-wrap .toast").length,
    sessions: window.__db.sessions.length,
  }));
  check("工作区加载：默认项目 + 4 个普通项目的新建按钮均存在，初始无提示浮层",
    initial.newButtons >= 5 && initial.projects.includes("default") && initial.projects.includes("p1") && initial.projects.includes("p2") && initial.projects.includes("p-nongit") && initial.toasts === 0,
    JSON.stringify(initial));
  check("1440×900 工作区无横向溢出", (await docX()) === 0);

  await page.evaluate(() => document.getElementById("toast-probe").click());
  await sleep(200);
  const probeToast = await toastTexts();
  await sleep(3500);
  const probeGone = await toastTexts();
  check("提示机制自检：真实 ToastProvider 点击探针后渲染 1 条提示并在 3.2s 后自动消失",
    probeToast.length === 1 && probeToast[0].text === "夹具提示自检" && probeGone.length === 0,
    JSON.stringify({ probeToast, probeGone }));

  /* ========== 2. 默认项目 + 新建成功不弹提示 ========== */
  const sessionsBefore = await page.evaluate(() => window.__db.sessions.length);
  const sDef = await newSessionTiming('.ws-proj--default [data-act="new-session"]', '.ws-proj[data-project="default"] .ws-sess-draft', "default");
  await shot("01-workspace-default-new-session-no-toast.png");
  const defCreateCalls = await page.evaluate(() => window.__db.calls.filter((c) => c === "chat_session_create").length);
  check("默认项目「+」新建成功：0 条提示浮层（不弹原「已在默认项目新建临时会话」），约 0.3s 时已出现选中临时「新会话」行并切草稿欢迎态（含默认项目上下文），不落库",
    sDef.early.toast.length === 0 && sDef.late.toast.length === 0 && sDef.early.draft.rows === 1 && sDef.early.draft.visible && sDef.early.draft.active &&
    sDef.early.draft.text.includes("新会话") && sDef.early.draft.text.includes("草稿") && sDef.early.welcome.visible && sDef.early.welcome.ctx.includes("默认项目") &&
    (await page.evaluate(() => window.__db.sessions.length)) === sessionsBefore && defCreateCalls === 0,
    JSON.stringify({ sDef, sessionsBefore, defCreateCalls }));

  /* ========== 3. 普通编码项目 p1 + 新建成功不弹提示 ========== */
  const sP1 = await newSessionTiming('.ws-proj[data-project="p1"] [data-act="new-session"]', '.ws-proj[data-project="p1"] .ws-sess-draft', "p1");
  await shot("02-workspace-code-project-new-session-no-toast.png");
  const p1State = await page.evaluate(() => ({
    project: document.querySelector(".ws-shell")?.getAttribute("data-ws-project") || "",
    sessions: window.__db.sessions.length,
  }));
  check("工作区编码项目「+」新建成功：0 条提示浮层，临时行落在 p1 且选中、欢迎态切到预约服务，默认项目草稿行消失，不落库",
    sP1.early.toast.length === 0 && sP1.late.toast.length === 0 && sP1.early.draft.rows === 1 && sP1.early.draft.active && sP1.early.draft.allDrafts.join(",") === "p1" &&
    sP1.early.welcome.visible && sP1.early.welcome.ctx.includes("预约服务") && p1State.project === "p1" && p1State.sessions === sessionsBefore,
    JSON.stringify({ sP1, p1State }));

  /* ========== 4. 办公项目 p2 与 非 Git 项目 p-nongit + ========== */
  const sP2 = await newSessionTiming('.ws-proj[data-project="p2"] [data-act="new-session"]', '.ws-proj[data-project="p2"] .ws-sess-draft', "p2");
  check("办公（work）项目「+」新建成功：0 条提示浮层，临时行落在 p2、欢迎态切到品牌发布方案（办公项目）",
    sP2.early.toast.length === 0 && sP2.late.toast.length === 0 && sP2.early.draft.rows === 1 && sP2.early.draft.active && sP2.early.draft.allDrafts.join(",") === "p2" &&
    sP2.early.welcome.visible && sP2.early.welcome.ctx.includes("品牌发布方案"),
    JSON.stringify(sP2));

  const sNg = await newSessionTiming('.ws-proj[data-project="p-nongit"] [data-act="new-session"]', '.ws-proj[data-project="p-nongit"] .ws-sess-draft', "p-nongit");
  check("非 Git 编码项目「+」新建成功：0 条提示浮层，临时行落在 p-nongit 并切欢迎态",
    sNg.early.toast.length === 0 && sNg.late.toast.length === 0 && sNg.early.draft.rows === 1 && sNg.early.draft.active && sNg.early.draft.allDrafts.join(",") === "p-nongit" && sNg.early.welcome.visible,
    JSON.stringify(sNg));

  /* ========== 5. 切到已有会话后再新建：仍不弹提示 ========== */
  await page.locator('.ws-sess[data-session="s1"]').click();
  await sleep(500);
  const afterOpen = await page.evaluate(() => ({
    welcome: Boolean(document.querySelector("[data-chat-welcome]")),
    draftRows: document.querySelectorAll('[data-ws-draft="true"]').length,
    toasts: document.querySelectorAll(".toast-wrap .toast").length,
  }));
  const sAgain = await newSessionTiming('.ws-proj[data-project="p1"] [data-act="new-session"]', '.ws-proj[data-project="p1"] .ws-sess-draft', "p1");
  check("打开已有会话后再次点击 + 新建：仍 0 条提示浮层，临时行只有 1 条并重新进入欢迎态",
    afterOpen.welcome === false && afterOpen.draftRows === 0 && afterOpen.toasts === 0 &&
    sAgain.early.toast.length === 0 && sAgain.late.toast.length === 0 && sAgain.early.draft.rows === 1 && sAgain.early.draft.active && sAgain.early.welcome.visible,
    JSON.stringify({ afterOpen, sAgain }));

  /* ========== 6. 失败路径：草稿保存失败仍弹错误提示且草稿保留 ========== */
  await page.evaluate(() => { window.__failDraftSave = true; });
  const ta = page.locator(".chat-panel .chat-ta").first();
  await ta.fill("草稿保存失败回归：检查预约幂等键");
  await page.waitForFunction(() => [...document.querySelectorAll(".toast-wrap .toast")].some((t) => t.textContent.includes("项目草稿保存失败")), null, { timeout: 7000 });
  await sleep(120);
  const failToast = await toastTexts();
  const failState = await page.evaluate(() => ({
    value: document.querySelector(".chat-panel .chat-ta")?.value || "",
    draftSaveCalls: window.__db.calls.filter((c) => c === "chat_new_draft_save").length,
    draftStored: Object.keys(window.__db.projectDrafts).length,
  }));
  await shot("03-draft-save-failure-error-toast.png");
  check("草稿保存失败（合成故障）：仍显示 err 错误提示「项目草稿保存失败…」，输入草稿保留在输入框且未写入草稿存储",
    failToast.length === 1 && failToast[0].cls.includes("err") && failToast[0].text.includes("项目草稿保存失败") &&
    failState.value === "草稿保存失败回归：检查预约幂等键" && failState.draftSaveCalls >= 1 && failState.draftStored === 0,
    JSON.stringify({ failToast, failState }));

  /* ========== 7. 项目 AI 工作台历史 + 新建成功不弹提示 ========== */
  await fresh("workbench");
  await page.waitForSelector('.wb-history .chat-iconbtn[aria-label="新会话"]', { timeout: 10000 });
  const wbBefore = await page.evaluate(() => ({ toasts: document.querySelectorAll(".toast-wrap .toast").length, sessions: window.__db.sessions.length }));
  await page.locator('.wb-history .chat-iconbtn[aria-label="新会话"]').first().click();
  await page.waitForSelector(".wb-history [data-history-draft='true']", { timeout: 8000 });
  await sleep(320);
  const wbEarly = await page.evaluate(() => {
    const el = document.querySelector(".wb-history [data-history-draft='true']");
    return { toasts: document.querySelectorAll(".toast-wrap .toast").length, draftRows: document.querySelectorAll(".wb-history [data-history-draft='true']").length, text: (el?.innerText || "").replace(/\n+/g, " ").trim(), active: Boolean(el && el.classList.contains("active")), welcomeVisible: Boolean(document.querySelector("[data-chat-welcome]")?.offsetParent !== null), sessions: window.__db.sessions.length };
  });
  await sleep(900);
  const wbLate = await page.evaluate(() => ({ toasts: document.querySelectorAll(".toast-wrap .toast").length }));
  await shot("04-workbench-history-new-session-no-toast.png");
  check("项目 AI 工作台「会话历史」+ 新建成功：0 条提示浮层，历史顶部立即出现选中临时「新会话」行并切欢迎态，不落库",
    wbBefore.toasts === 0 && wbEarly.toasts === 0 && wbLate.toasts === 0 && wbEarly.draftRows === 1 && wbEarly.text.includes("新会话") && wbEarly.active && wbEarly.welcomeVisible && wbEarly.sessions === wbBefore.sessions,
    JSON.stringify({ wbBefore, wbEarly, wbLate }));

  // 会话区头部「新会话」按钮：同一 controller.newSession 路径
  const headNew = page.locator('.chat-panel .chat-iconbtn[aria-label="新会话"]').first();
  if (await headNew.count()) {
    await headNew.click();
    await sleep(1000);
    const wbAgain = await page.evaluate(() => ({ toasts: document.querySelectorAll(".toast-wrap .toast").length, draftRows: document.querySelectorAll(".wb-history [data-history-draft='true']").length }));
    check("会话区头部「新会话」按钮再次新建：仍 0 条提示浮层、临时行唯一",
      wbAgain.toasts === 0 && wbAgain.draftRows === 1, JSON.stringify(wbAgain));
  } else {
    observations.push({ note: "工作台视图未渲染会话区头部新会话按钮，头部入口由同一 controller.newSession 覆盖" });
  }

  /* ========== 8. 非新建类既有提示回归：置顶仍提示 ========== */
  await fresh("workspace");
  await page.waitForSelector('.ws-sess[data-session="s1"]', { timeout: 10000 });
  await page.locator('.ws-sess[data-session="s1"]').hover();
  await sleep(200);
  await page.locator('.ws-more-btn[data-session="s1"]').first().click({ force: true });
  await sleep(200);
  const pinBtn = page.locator('.ws-row-menu [data-act="pin-session"]').first();
  let pinToast = null;
  if (await pinBtn.count()) {
    await pinBtn.click();
    await page.waitForFunction(() => [...document.querySelectorAll(".toast-wrap .toast")].some((t) => t.textContent.includes("已置顶会话")), null, { timeout: 5000 }).catch(() => {});
    pinToast = await toastTexts();
  }
  check("非新建类提示保留：既有会话「置顶」操作仍弹出「已置顶会话」提示（未因移除新建提示而吞掉其它提示）",
    Boolean(pinToast && pinToast.some((t) => t.text.includes("已置顶会话"))), JSON.stringify(pinToast));

  /* ========== 9. 深色与窄屏 ========== */
  await fresh("workspace", "&theme=dark");
  await page.waitForSelector('.ws-sess[data-session="s1"]', { timeout: 10000 });
  const darkClick = await page.locator('.ws-proj[data-project="p1"] [data-act="new-session"]').click();
  await page.waitForSelector('.ws-proj[data-project="p1"] .ws-sess-draft', { timeout: 8000 });
  await sleep(320);
  const darkState = await page.evaluate(() => ({
    theme: document.documentElement.dataset.theme,
    toast: document.querySelectorAll(".toast-wrap .toast").length,
    welcomeVisible: Boolean(document.querySelector("[data-chat-welcome]")?.offsetParent !== null),
    draftRows: document.querySelectorAll('[data-ws-draft="true"]').length,
  }));
  await shot("05-workspace-dark-new-session-no-toast.png");
  await sleep(800);
  const darkLate = await toastTexts();
  check("深色工作区新建成功：0 条提示浮层（即时与 1.1s 后）、欢迎态与临时行正常",
    darkState.theme === "dark" && darkState.toast === 0 && darkLate.length === 0 && darkState.welcomeVisible && darkState.draftRows === 1,
    JSON.stringify({ darkState, darkLate }));

  await fresh("workspace", "", 390, 844);
  await page.waitForSelector('.ws-proj--default [data-act="new-session"]', { timeout: 10000 });
  await page.locator('.ws-proj--default [data-act="new-session"]').click();
  await page.waitForSelector("[data-chat-welcome]", { timeout: 8000 });
  await sleep(320);
  const mobileState = await page.evaluate(() => ({
    draftRows: document.querySelectorAll('[data-ws-draft="true"]').length,
    welcomeVisible: Boolean(document.querySelector("[data-chat-welcome]")?.offsetParent !== null),
    mobileView: document.querySelector(".ws-shell")?.dataset.mobileView || "",
    toasts: document.querySelectorAll(".toast-wrap .toast").length,
    overflowX: document.documentElement.scrollWidth - document.documentElement.clientWidth,
  }));
  await sleep(800);
  const mobileLate = await toastTexts();
  check("390×844 窄屏默认项目新建成功：0 条提示浮层、切到草稿欢迎态（临时行存在于树中）、无横向溢出",
    mobileState.draftRows === 1 && mobileState.welcomeVisible && mobileState.mobileView === "conv" && mobileState.toasts === 0 && mobileLate.length === 0 && mobileState.overflowX === 0,
    JSON.stringify({ mobileState, mobileLate }));

  check("全流程 0 页面异常、0 控制台错误与 0 资源加载失败", errors.length === 0, errors.join(" | "));
  const report = {
    generatedAt: new Date().toISOString(),
    featureId: "FEAT-011",
    storyId: "STORY-021",
    cr: "CR-212",
    designVersion: "UI-CR212-v1",
    scope: "CR-212 部分 A：新建 AI 会话不弹成功提醒",
    passed: checks.length,
    failed: 0,
    checks,
    observations,
    pageErrors: errors,
    screenshots: fs.readdirSync(shotDir).filter((f) => f.endsWith(".png")).sort(),
    limits: [
      "隔离真实组件（WorkspaceHome / ChatPanel / SessionHistoryList / ToastProvider）+ 真实 CSS + 合成 __ipc",
      "真实 Tauri/WebView2 整窗、真实 SQLite 草稿持久化、真实 CLI 对话与用户验收未执行",
      "失败路径以 chat_new_draft_save 合成故障触发既有 err 提示；非草稿分支 chat_session_create 失败提示为本次未改动的既有代码",
      "观察（既有行为，非本次改动）：空白草稿约 600ms 后触发既有自动保存清空，项目存在会话时左侧临时「新会话」行随之消失（欢迎态保留）；本次仅在出现窗口内断言临时行，未修改该既有行为",
    ],
  };
  fs.writeFileSync(path.join(root, "docs/Test/cr212-software-a-results.json"), JSON.stringify(report, null, 2));
  console.log(`\nCR-212 Part A software verification: ${checks.length}/${checks.length} passed, 0 failed, pageErrors=${errors.length}`);
  for (const name of checks) console.log(`PASS  ${name}`);
  console.log("OBSERVATIONS", JSON.stringify(observations));
  await browser.close();
  server.close();
  process.exit(0);
} catch (err) {
  console.error("CR-212 Part A software verification aborted:", err);
  try { await shot("99-failure.png"); await browser.close(); server.close(); } catch {}
  process.exit(2);
}