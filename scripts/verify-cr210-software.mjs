// CR-210 软件隔离验证：真实 WorkspaceHome / ChatPanel / SessionHistoryList / ComposerHat / ChatWelcome + 真实 CSS + 合成 __ipc。
// 仅验证隔离组件与视觉计算特征，不代表真实 Tauri/WebView2、真实 SQLite 或用户验收。
import fs from "node:fs";
import path from "node:path";
import http from "node:http";
import { createRequire } from "node:module";
import { chromium } from "file:///C:/Users/gaohu/AppData/Local/npm-cache/_npx/e41f203b7505f1fb/node_modules/playwright/index.mjs";

const require = createRequire(import.meta.url);
const esbuild = require("esbuild");
const root = process.cwd();
const outDir = path.resolve("docs/tmp/cr210-software-build");
const shotDir = path.resolve("docs/Test/screenshots/cr210-software");
fs.mkdirSync(outDir, { recursive: true });
fs.mkdirSync(shotDir, { recursive: true });
for (const f of fs.readdirSync(shotDir)) if (f.endsWith(".png")) fs.unlinkSync(path.join(shotDir, f));

const stubs = {
  "@tauri-apps/api/core": `export class Channel { constructor() { this.onmessage = null; } }
export async function invoke(cmd, args) { return window.__ipc(cmd, args); }
export function convertFileSrc(value) { return value; }`,
  "@tauri-apps/api/event": `export async function listen() { return () => {}; }`,
  "@tauri-apps/api/app": `export async function getVersion() { return "0.0.18"; }`,
  "@tauri-apps/api/window": `export function getCurrentWindow() { return { isMaximized: async () => false, onResized: async () => () => {}, onFocusChanged: async () => () => {}, minimize: async () => {}, toggleMaximize: async () => {}, startDragging: async () => {}, close: async () => {} }; }`,
};

const plugin = {
  name: "cr210-isolate",
  setup(build) {
    build.onResolve({ filter: /^@tauri-apps\/api\/(core|event|app|window)$/ }, (args) => ({ path: args.path, namespace: "cr210-tauri" }));
    build.onLoad({ filter: /.*/, namespace: "cr210-tauri" }, (args) => ({ contents: stubs[args.path], loader: "js", resolveDir: root }));
    build.onResolve({ filter: /\?url$/ }, (args) => ({ path: args.path, namespace: "cr210-url" }));
    build.onLoad({ filter: /.*/, namespace: "cr210-url" }, () => ({ contents: "export default '';", loader: "js" }));
  },
};

await esbuild.build({
  entryPoints: [path.resolve(root, "scripts/cr210-harness/harness.tsx")],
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
  `<!doctype html><html data-theme="light"><head><meta charset="utf-8"><title>CR-210 软件隔离验证</title><link rel="stylesheet" href="harness.css"><link rel="stylesheet" href="fixture.css"></head><body><div id="root"></div><script type="module" src="harness.js"></script></body></html>`,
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
  ignoreDefaultArgs: ["--hide-scrollbars"],
});
const page = await browser.newPage({ viewport: { width: 1440, height: 900 }, deviceScaleFactor: 2 });
const errors = [];
page.on("pageerror", (e) => { errors.push("pageerror: " + String(e)); console.error("PAGEERROR", String(e)); });
page.on("console", (m) => { if (m.type() === "error") { errors.push("console: " + m.text()); console.error("CONSOLE", m.text()); } });
await page.addInitScript({ path: path.resolve(root, "scripts/cr210-harness/mock-ipc.js") });

const checks = [];
const check = (name, ok, detail = "") => {
  if (!ok) throw new Error("FAIL: " + name + (detail ? " | " + detail : ""));
  checks.push(name);
};
const sleep = (ms) => page.waitForTimeout(ms);
const shot = async (name) => { await sleep(120); await page.screenshot({ path: path.join(shotDir, name) }); };
const fresh = async (mode, extra = "", w = 1440, h = 900) => {
  await page.setViewportSize({ width: w, height: h });
  await page.goto(base + "?mode=" + mode + extra, { waitUntil: "load" });
  await page.waitForSelector(mode === "workbench" ? ".wb-history" : ".ws-shell", { timeout: 20000 });
  await sleep(500);
};
const dbState = () => page.evaluate(() => ({
  sessions: window.__db.sessions.map((s) => ({ id: s.id, projectId: s.projectId, title: s.title, pinnedAt: s.pinnedAt })),
  drafts: JSON.parse(JSON.stringify(window.__db.projectDrafts)),
  promote: window.__db.promoteCalls.length,
}));
const docX = () => page.evaluate(() => document.documentElement.scrollWidth - document.documentElement.clientWidth);

try {
  /* ========== 1. 工作区编码 Git 项目：临时行 + 顶栏工作树+项目标识 + 简洁欢迎态 ========== */
  await fresh("workspace");
  await page.waitForSelector('.ws-sess[data-session="s-pin"]', { timeout: 10000 });
  await page.locator('.ws-proj[data-project="p1"] [data-act="new-session"]').click();
  await page.waitForSelector('.ws-proj[data-project="p1"] .ws-sess-draft', { timeout: 8000 });
  await sleep(360);

  const codeRows = await page.evaluate(() =>
    [...document.querySelectorAll('.ws-proj[data-project="p1"] .ws-sess')].map((el, i) => ({
      i,
      draft: el.dataset.wsDraft === "true",
      id: el.dataset.session || "",
      active: el.classList.contains("active"),
      hasMore: !!el.querySelector(".ws-more-btn"),
      hasDot: !!el.querySelector(".ws-mk"),
      title: el.querySelector(".ws-sess-title")?.textContent?.trim(),
      meta: el.querySelector(".ws-sess-meta")?.textContent?.trim(),
    })),
  );
  const st0 = await dbState();
  check(
    "AC-021-CR210-01/02 工作区编码项目点击 +：置顶后非置顶第一立即渲染选中临时行，无灰点/无菜单，session 数不变",
    codeRows.length === 5 && codeRows[0].id === "s-pin" && codeRows[1].draft && codeRows[1].active && codeRows[1].title === "新会话" && !codeRows[1].hasMore && !codeRows[1].hasDot && codeRows[1].meta === "未发送 · 离开不保留" && st0.sessions.length === 8,
    JSON.stringify({ codeRows, sessions: st0.sessions.length }),
  );

  // 重复点击不产生第二条
  await page.locator('.ws-proj[data-project="p1"] [data-act="new-session"]').click();
  await sleep(220);
  check("AC-021-CR210-01 重复点击同项目 + 仍只有 1 条临时行", await page.locator('.ws-proj[data-project="p1"] .ws-sess-draft').count() === 1);

  const codeHatAndWelcome = await page.evaluate(() => {
    const modeBtn = document.querySelector(".chat-workspace-mode");
    const tag = document.querySelector("[data-chat-project-tag]");
    const branchBtn = document.querySelector(".chat-workspace-repository");
    const welcome = document.querySelector("[data-chat-welcome]");
    const greeting = document.querySelector(".chat-welcome-greeting")?.textContent?.trim() || "";
    const ctx = document.querySelector(".chat-welcome-ctx")?.textContent?.trim() || "";
    const composerBottom = Math.round(document.querySelector(".chat-composer-wrap")?.getBoundingClientRect().bottom || 0);
    return {
      hasModeBtn: !!modeBtn,
      tagTag: tag?.tagName || "",
      tagText: tag?.querySelector(".chat-workspace-project-name")?.textContent?.trim() || "",
      tagTitle: tag?.getAttribute("title") || "",
      tagKind: tag?.getAttribute("data-kind") || "",
      hasBranch: !!branchBtn,
      branchText: branchBtn?.textContent?.trim() || "",
      hasWelcome: !!welcome,
      greeting,
      ctx,
      promptCards: document.querySelectorAll(".welcome-card, #welcomeCards").length,
      composerBottom,
    };
  });
  check(
    "AC-124-CR210-01 编码 Git 顶栏：本地/工作树 + 只读 SPAN 项目标识「预约服务」+ 路径 title + 分支 main",
    codeHatAndWelcome.hasModeBtn && codeHatAndWelcome.tagTag === "SPAN" && codeHatAndWelcome.tagText === "预约服务" && codeHatAndWelcome.tagTitle.includes("/demo/booking") && codeHatAndWelcome.tagKind === "code" && codeHatAndWelcome.hasBranch && codeHatAndWelcome.branchText.includes("main"),
    JSON.stringify(codeHatAndWelcome),
  );
  check(
    "AC-124-CR210-04 居中简洁欢迎态：青绿帆船/问候/项目上下文可见、无快捷提示卡片、输入框固定底部",
    codeHatAndWelcome.hasWelcome && codeHatAndWelcome.greeting.length > 0 && codeHatAndWelcome.ctx.includes("编码项目 · 预约服务") && codeHatAndWelcome.promptCards === 0 && Math.abs(codeHatAndWelcome.composerBottom - 900) <= 12,
    JSON.stringify(codeHatAndWelcome),
  );
  check("1440×900 浅色 0 横向溢出", await docX() === 0);
  await shot("01-software-workspace-code-draft-light.png");

  /* ========== 2. 输入草稿 -> 副行更新 -> 切走消失 -> 再次新建恢复草稿并显已恢复标记 ========== */
  await page.locator(".chat-ta").fill("帮我检查预约表单校验边界并补齐单测");
  await sleep(900);
  const subAfterType = await page.locator('.ws-proj[data-project="p1"] .ws-sess-draft .ws-sess-meta').innerText();
  check("AC-021-CR210-03 输入草稿后临时行副行切换为「草稿已暂存 · 未发送」", subAfterType.trim() === "草稿已暂存 · 未发送", subAfterType);

  await page.locator('.ws-sess[data-session="s1"]').click();
  await page.waitForFunction(() => document.querySelector(".ws-shell")?.getAttribute("data-ws-selected") === "s1", undefined, { timeout: 8000 });
  await sleep(300);
  const stAfterLeave = await dbState();
  check(
    "AC-021-CR210-03 未发送切走 s1：临时行立即消失、草稿按项目保留、session 数仍为 8",
    await page.locator(".ws-sess-draft").count() === 0 && stAfterLeave.drafts.p1?.text.includes("预约表单校验边界") && stAfterLeave.sessions.length === 8,
    JSON.stringify(stAfterLeave.drafts),
  );

  await page.locator('.ws-proj[data-project="p1"] [data-act="new-session"]').click();
  await page.waitForSelector('.ws-proj[data-project="p1"] .ws-sess-draft', { timeout: 8000 });
  await sleep(360);
  check(
    "AC-021-CR210-03 & AC-124-CR210-05 再次新建：临时行重现、正文恢复、欢迎区显示「已恢复上次未发送草稿」",
    await page.locator(".chat-ta").inputValue() === "帮我检查预约表单校验边界并补齐单测" && await page.locator("[data-chat-restored-pill]").isVisible(),
  );
  await shot("02-software-workspace-restored-light.png");

  /* ========== 3. 首条消息发送原地转正式会话 ========== */
  await page.locator(".chat-send").click();
  await page.waitForFunction(() => window.__db.sessions.some((s) => s.id.startsWith("user-promoted-")), undefined, { timeout: 10000 });
  await sleep(550);
  const stProm = await dbState();
  const prom = stProm.sessions.find((s) => s.id.startsWith("user-promoted-"));
  const rowsProm = await page.evaluate(() =>
    [...document.querySelectorAll('.ws-proj[data-project="p1"] .ws-sess')].map((el) => ({
      id: el.dataset.session || "",
      draft: el.dataset.wsDraft === "true",
      active: el.classList.contains("active"),
      hasMore: !!el.querySelector(".ws-more-btn"),
    })),
  );
  check(
    "AC-021-CR210-04 & AC-124-CR210-06 首发转正式：临时行消失、原位排在置顶后非置顶第一并选中、解锁菜单、欢迎态切消息流、项目标识保留",
    Boolean(prom) && rowsProm[0].id === "s-pin" && rowsProm[1].id === prom.id && !rowsProm[1].draft && rowsProm[1].active && rowsProm[1].hasMore && await page.locator("[data-chat-welcome]").count() === 0 && await page.locator("[data-chat-project-tag]").isVisible(),
    JSON.stringify({ prom, rowsProm }),
  );
  await shot("03-software-workspace-promoted-light.png");

  /* ========== 4. 默认项目 / 办公项目 / 非 Git 编码项目 / 超长项目名 ========== */
  await page.locator('.ws-proj[data-project="default"] [data-act="new-session"]').click();
  await page.waitForSelector('.ws-proj[data-project="default"] .ws-sess-draft', { timeout: 8000 });
  await sleep(360);
  const defCheck = await page.evaluate(() => ({
    draftRows: document.querySelectorAll('.ws-proj[data-project="default"] .ws-sess-draft').length,
    hasModeBtn: !!document.querySelector(".chat-workspace-mode"),
    hasBranch: !!document.querySelector(".chat-workspace-repository"),
    tagName: document.querySelector(".chat-workspace-project-name")?.textContent?.trim() || "",
    hasDefBadge: !!document.querySelector(".chat-workspace-project-tag"),
    tagTitle: document.querySelector("[data-chat-project-tag]")?.getAttribute("title") || "",
    ctx: document.querySelector(".chat-welcome-ctx")?.textContent?.trim() || "",
  }));
  check(
    "AC-124-CR210-02 默认项目：临时行可见；顶栏无工作树/分支，显示只读「默认项目 + 默认标」及 data/default-project",
    defCheck.draftRows === 1 && !defCheck.hasModeBtn && !defCheck.hasBranch && defCheck.tagName === "默认项目" && defCheck.hasDefBadge && defCheck.tagTitle.includes("data/default-project") && defCheck.ctx.includes("默认项目"),
    JSON.stringify(defCheck),
  );
  await shot("04-software-default-draft-light.png");

  await page.locator('.ws-proj[data-project="p2"] [data-act="new-session"]').click();
  await page.waitForSelector('.ws-proj[data-project="p2"] .ws-sess-draft', { timeout: 8000 });
  await sleep(360);
  const workCheck = await page.evaluate(() => ({
    draftRows: document.querySelectorAll('.ws-proj[data-project="p2"] .ws-sess-draft').length,
    prevDraftGone: document.querySelectorAll('.ws-proj[data-project="default"] .ws-sess-draft').length === 0,
    hasModeBtn: !!document.querySelector(".chat-workspace-mode"),
    tagKind: document.querySelector("[data-chat-project-tag]")?.getAttribute("data-kind") || "",
    tagName: document.querySelector(".chat-workspace-project-name")?.textContent?.trim() || "",
    ctx: document.querySelector(".chat-welcome-ctx")?.textContent?.trim() || "",
  }));
  check(
    "AC-124-CR210-02 办公项目：切项目后原默认项目临时行消失；办公项目出现临时行与琥珀只读标识",
    workCheck.draftRows === 1 && workCheck.prevDraftGone && !workCheck.hasModeBtn && workCheck.tagKind === "work" && workCheck.tagName === "品牌发布方案" && workCheck.ctx.includes("办公项目 · 品牌发布方案"),
    JSON.stringify(workCheck),
  );

  await page.locator('.ws-proj[data-project="p-nongit"] [data-act="new-session"]').click();
  await page.waitForSelector('.ws-proj[data-project="p-nongit"] .ws-sess-draft', { timeout: 8000 });
  await sleep(360);
  const nongitCheck = await page.evaluate(() => ({
    draftRows: document.querySelectorAll('.ws-proj[data-project="p-nongit"] .ws-sess-draft').length,
    emptyHints: document.querySelectorAll('.ws-proj[data-project="p-nongit"] .ws-proj-empty').length,
    hasModeBtn: !!document.querySelector(".chat-workspace-mode"),
    tagName: document.querySelector(".chat-workspace-project-name")?.textContent?.trim() || "",
  }));
  check(
    "AC-021-CR210-01 & AC-124-CR210-02 零历史非 Git 编码项目：临时行替代空提示、顶栏显示只读项目标识无工作树",
    nongitCheck.draftRows === 1 && nongitCheck.emptyHints === 0 && !nongitCheck.hasModeBtn && nongitCheck.tagName === "脚本工具集",
    JSON.stringify(nongitCheck),
  );

  await page.locator('.ws-proj[data-project="p-long"] [data-act="new-session"]').click();
  await page.waitForSelector('.ws-proj[data-project="p-long"] .ws-sess-draft', { timeout: 8000 });
  await sleep(420);
  const longCheck = await page.evaluate(() => {
    const hat = document.querySelector(".chat-workspace")?.getBoundingClientRect();
    const tag = document.querySelector("[data-chat-project-tag]")?.getBoundingClientRect();
    const branch = document.querySelector(".chat-workspace-repository")?.getBoundingClientRect();
    const nameEl = document.querySelector(".chat-workspace-project-name");
    return {
      draftRows: document.querySelectorAll('.ws-proj[data-project="p-long"] .ws-sess-draft.active').length,
      draftBadge: document.querySelectorAll("[data-chat-draft-badge]").length,
      overflow: document.documentElement.scrollWidth - document.documentElement.clientWidth,
      truncated: Boolean(nameEl && nameEl.scrollWidth > nameEl.clientWidth),
      noOverlap: Boolean(tag && branch && tag.right <= branch.left - 2),
      withinHat: Boolean(hat && tag && branch && tag.right <= hat.right + 1 && branch.right <= hat.right + 1),
    };
  });
  check(
    "AC-124-CR210-03 超长项目名：跨项目新建后临时行与草稿徽标稳定保留、项目标识单行省略不与分支重叠、0 横向溢出",
    longCheck.draftRows === 1 && longCheck.draftBadge === 1 && longCheck.overflow === 0 && longCheck.truncated && longCheck.noOverlap && longCheck.withinHat,
    JSON.stringify(longCheck),
  );
  await shot("05-software-longname-light.png");

  /* ========== 5. 项目 AI 工作台 SessionHistoryList：临时行 + 计数不变 + 搜索隐藏 + 首发转正式 ========== */
  await fresh("workbench");
  await page.waitForSelector('.chat-hist-item[data-history-session="s-pin"]', { timeout: 10000 });
  await page.locator('.wb-history .chat-iconbtn[aria-label="新会话"]').click();
  await page.waitForSelector(".chat-hist-item[data-history-draft='true']", { timeout: 8000 });
  await sleep(360);

  const wbRows = await page.evaluate(() =>
    [...document.querySelectorAll(".wb-history .chat-hist-item")].map((el, i) => ({
      i,
      draft: el.dataset.historyDraft === "true",
      id: el.dataset.historySession || "",
      active: el.classList.contains("active"),
      hasMore: !!el.querySelector(".chat-hist-more-btn"),
      hasDot: !!el.querySelector(".chat-hist-dot"),
      title: el.querySelector(".chat-hist-title")?.textContent?.trim(),
    })),
  );
  const wbCount = (await page.locator(".wb-history .chat-history-count").innerText()).trim();
  check(
    "AC-021-CR210-01/02 项目 AI 工作台点击 +：置顶后非置顶第一立即渲染选中临时行、计数仍 4 / 4、无灰点/无更多菜单",
    wbRows.length === 5 && wbRows[0].id === "s-pin" && wbRows[1].draft && wbRows[1].active && !wbRows[1].hasMore && !wbRows[1].hasDot && wbCount === "4 / 4",
    JSON.stringify({ wbRows, wbCount }),
  );
  await shot("06-software-workbench-draft-light.png");

  // 搜索有词时不插入临时行，点重置后恢复
  await page.locator("#wb-history-q").fill("库存");
  await sleep(450);
  const duringSearch = await page.locator(".wb-history [data-history-draft='true']").count();
  await page.locator(".wb-history .chat-hist-all").click();
  await sleep(450);
  const afterReset = await page.locator(".wb-history [data-history-draft='true']").count();
  check("AC-021-CR210-02 工作台搜索有关键字时不插入临时行，重置搜索后恢复", duringSearch === 0 && afterReset === 1, JSON.stringify({ duringSearch, afterReset }));

  // 切走后消失
  await page.locator('.chat-hist-item[data-history-session="s1"]').click();
  await sleep(320);
  check("AC-021-CR210-03 工作台未发送切走其他会话后临时行消失", await page.locator(".wb-history [data-history-draft='true']").count() === 0);

  /* ========== 6. 深色主题 + 1100×700 + 390×844 ========== */
  await fresh("workspace", "&theme=dark", 1440, 900);
  await page.locator('.ws-proj[data-project="p1"] [data-act="new-session"]').click();
  await page.waitForSelector('.ws-proj[data-project="p1"] .ws-sess-draft', { timeout: 8000 });
  await sleep(320);
  const darkThemeState = await page.evaluate(() => ({
    theme: document.documentElement.dataset.theme,
    bg: getComputedStyle(document.body).backgroundColor,
    overflow: document.documentElement.scrollWidth - document.documentElement.clientWidth,
  }));
  check("AC-021-CR210-05 & AC-124-CR210-07 深色主题切换生效、0 横向溢出且临时行/欢迎态/项目标识正常", darkThemeState.theme === "dark" && darkThemeState.bg !== "rgb(245, 246, 248)" && darkThemeState.overflow === 0 && await page.locator("[data-chat-welcome]").isVisible() && await page.locator("[data-chat-project-tag]").isVisible(), JSON.stringify(darkThemeState));
  await shot("07-software-workspace-dark.png");

  await fresh("workspace", "", 1100, 700);
  await page.locator('.ws-proj[data-project="p1"] [data-act="new-session"]').click();
  await page.waitForSelector('.ws-proj[data-project="p1"] .ws-sess-draft', { timeout: 8000 });
  await sleep(320);
  const send1100 = await page.evaluate(() => Math.round(document.querySelector(".chat-send")?.getBoundingClientRect().bottom || 0));
  check("1100×700 中等视口 0 横向溢出且发送按钮在视口内", await docX() === 0 && send1100 <= 700, `sendBottom=${send1100}`);

  await fresh("workspace", "", 390, 844);
  await page.locator('.ws-proj[data-project="p1"] [data-act="new-session"]').click();
  await page.waitForSelector("[data-chat-welcome]", { timeout: 8000 });
  await sleep(320);
  check("390×844 窄屏 0 横向溢出且顶栏项目标识可见", await docX() === 0 && await page.locator("[data-chat-project-tag]").isVisible());
  await shot("08-software-mobile-390.png");

  /* ========== 7. UI-SCROLL-001 真实滚轮三态动态与嵌套隔离 ========== */
  await fresh("workbench", "&long=1", 1440, 900);
  await page.waitForSelector('.chat-hist-item[data-history-session="s1"]', { timeout: 10000 });
  await page.locator('.chat-hist-item[data-history-session="s1"]').click();
  await sleep(950);

  const sInit = await page.evaluate(() => {
    const h = document.querySelector(".wb-history .chat-history-list");
    const m = document.querySelector(".chat-msgs");
    return {
      hOver: h ? h.scrollHeight - h.clientHeight : 0,
      mOver: m ? m.scrollHeight - m.clientHeight : 0,
      hActive: h?.classList.contains("scrollbar-active") ?? false,
      mActive: m?.classList.contains("scrollbar-active") ?? false,
      hWidth: h ? Math.round(h.getBoundingClientRect().width) : 0,
    };
  });
  check("UI-SCROLL-001 初始静止：长历史与长消息均溢出且滑块隐藏", sInit.hOver > 80 && sInit.mOver > 80 && !sInit.hActive && !sInit.mActive, JSON.stringify(sInit));

  const hBox = await page.locator(".wb-history .chat-history-list").boundingBox();
  await page.mouse.move(hBox.x + hBox.width / 2, hBox.y + hBox.height / 2);
  await sleep(160);
  check("UI-SCROLL-001 静止悬停不唤醒滑块", !(await page.evaluate(() => document.querySelector(".wb-history .chat-history-list")?.classList.contains("scrollbar-active"))));

  await page.mouse.wheel(0, 260);
  await sleep(90);
  const sDuring = await page.evaluate(() => {
    const h = document.querySelector(".wb-history .chat-history-list");
    const m = document.querySelector(".chat-msgs");
    return {
      hActive: h?.classList.contains("scrollbar-active") ?? false,
      mActive: m?.classList.contains("scrollbar-active") ?? false,
      hTop: h?.scrollTop ?? 0,
      hWidth: h ? Math.round(h.getBoundingClientRect().width) : 0,
    };
  });
  check("UI-SCROLL-001 真实滚轮仅历史列表显现、消息区不唤醒且宽度不变", sDuring.hActive && !sDuring.mActive && sDuring.hTop > 0 && sDuring.hWidth === sInit.hWidth, JSON.stringify(sDuring));
  await shot("09-software-scroll-active.png");

  await sleep(450);
  await page.mouse.wheel(0, 120);
  await sleep(450);
  check("UI-SCROLL-001 连续滚动续期保持显示", await page.evaluate(() => Boolean(document.querySelector(".wb-history .chat-history-list")?.classList.contains("scrollbar-active"))));

  await sleep(850);
  check("UI-SCROLL-001 停止滚动 700ms 后隐藏", !(await page.evaluate(() => document.querySelector(".wb-history .chat-history-list")?.classList.contains("scrollbar-active"))));

  check("全流程 0 页面异常与 0 控制台错误", errors.length === 0, errors.join(" | "));
  const report = {
    generatedAt: new Date().toISOString(),
    designVersion: "UI-CR210-v1.1",
    passed: checks.length,
    failed: 0,
    checks,
    pageErrors: errors,
    screenshots: fs.readdirSync(shotDir).filter((f) => f.endsWith(".png")).sort(),
    limits: [
      "隔离真实组件（WorkspaceHome / ChatPanel / SessionHistoryList / ComposerHat / ChatWelcome）+ 真实 CSS + 合成 __ipc",
      "真实 Tauri/WebView2 整窗、真实 SQLite 草稿持久化、真实 Git worktree 与用户验收未执行",
    ],
  };
  fs.writeFileSync(path.join(root, "docs/Test/cr210-software-results.json"), JSON.stringify(report, null, 2));
  console.log(`\nCR-210 software verification: ${checks.length}/${checks.length} passed, 0 failed, pageErrors=${errors.length}`);
  for (const name of checks) console.log(`PASS  ${name}`);
  await browser.close();
  server.close();
  process.exit(0);
} catch (err) {
  console.error("CR-210 software verification aborted:", err);
  try { await shot("99-failure.png"); await browser.close(); server.close(); } catch {}
  process.exit(2);
}
