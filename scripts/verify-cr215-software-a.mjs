// CR-215 第 1、2 项（FEAT-010／STORY-020）软件隔离验证：
// 真实 ChatPanel / Composer（ReferencePopover）+ 真实 CSS + 合成 __ipc + 真实浏览器（msedge headless）。
// 仅验证隔离组件与交互/文本/几何行为，不代表真实 Tauri/WebView2、真实 SQLite、真实文件系统或用户验收。
import fs from "node:fs";
import path from "node:path";
import http from "node:http";
import { createRequire } from "node:module";
import { chromium } from "file:///C:/Users/gaohu/AppData/Local/npm-cache/_npx/e41f203b7505f1fb/node_modules/playwright/index.mjs";

const require = createRequire(import.meta.url);
const esbuild = require("esbuild");
const root = process.cwd();
const outDir = path.resolve("docs/tmp/cr215-a-software-build");
const shotDir = path.resolve("docs/Test/screenshots/cr215-software-a");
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
  name: "cr215-a-isolate",
  setup(build) {
    build.onResolve({ filter: /^@tauri-apps\/api\/(core|event|app|window)$/ }, (args) => ({ path: args.path, namespace: "cr215a-tauri" }));
    build.onLoad({ filter: /.*/, namespace: "cr215a-tauri" }, (args) => ({ contents: stubs[args.path], loader: "js", resolveDir: root }));
    build.onResolve({ filter: /\?url$/ }, (args) => ({ path: args.path, namespace: "cr215a-url" }));
    build.onLoad({ filter: /.*/, namespace: "cr215a-url" }, () => ({ contents: "export default '';", loader: "js" }));
  },
};

await esbuild.build({
  entryPoints: [path.resolve(root, "scripts/cr215-a-harness/harness.tsx")],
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
  `<!doctype html><html data-theme="light"><head><meta charset="utf-8"><title>CR-215 第 1、2 项软件隔离验证</title><link rel="stylesheet" href="harness.css"><link rel="stylesheet" href="fixture.css"></head><body><div id="root"></div><script type="module" src="harness.js"></script></body></html>`,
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
page.on("response", (r) => { if (r.status() >= 400) { errors.push(`http ${r.status()}: ${r.url()}`); console.error("HTTP", r.status(), r.url()); } });
await page.addInitScript({ path: path.resolve(root, "scripts/cr215-a-harness/mock-ipc.js") });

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
const shot = async (name) => { await sleep(100); await page.screenshot({ path: path.join(shotDir, name) }); };
const docX = () => page.evaluate(() => document.documentElement.scrollWidth - document.documentElement.clientWidth);

const fresh = async (query = "", vw = 1440, vh = 900) => {
  await page.setViewportSize({ width: vw, height: vh });
  await page.goto(base + "?t=" + Date.now() + query, { waitUntil: "load" });
  await page.waitForSelector(".chat-panel .chat-composer", { timeout: 20000 });
  await page.waitForFunction(() => Boolean(document.querySelector(".chat-msgs")) && Boolean(document.querySelector("textarea.chat-ta")), null, { timeout: 20000 });
  await sleep(650);
};

const popInfo = () => page.evaluate(() => {
  const pop = document.querySelector(".chat-refpop[data-chat-overlay]");
  const panel = document.querySelector(".chat-panel");
  const card = document.querySelector(".chat-composer");
  if (!pop) return { open: false };
  const r = pop.getBoundingClientRect();
  const cr = card ? card.getBoundingClientRect() : null;
  const body = pop.querySelector(".chat-refpop-body");
  return {
    open: true,
    overlay: pop.getAttribute("data-chat-overlay"),
    role: pop.getAttribute("role"),
    ariaLabel: pop.getAttribute("aria-label"),
    ariaBusy: pop.getAttribute("aria-busy"),
    titles: [...pop.querySelectorAll(".chat-ref-group-title")].map((e) => e.textContent.trim()),
    rows: [...pop.querySelectorAll(".chat-ref-row")].map((e) => ({ text: e.innerText.replace(/\n+/g, " | ").trim(), cls: e.className })),
    empties: [...pop.querySelectorAll(".chat-ref-empty")].map((e) => ({ text: e.textContent.trim(), role: e.getAttribute("role") })),
    hints: [...pop.querySelectorAll(".chat-menu-hint")].map((e) => ({ text: e.textContent.trim(), role: e.getAttribute("role") })),
    scope: pop.querySelector(".chat-refpop-scope") ? pop.querySelector(".chat-refpop-scope").innerText.replace(/\n+/g, " | ").trim() : null,
    deltaLeft: cr ? +(r.left - cr.left).toFixed(2) : null,
    deltaRight: cr ? +(cr.right - r.right).toFixed(2) : null,
    deltaWidth: cr ? +(r.width - cr.width).toFixed(2) : null,
    scrollable: body ? body.scrollHeight > body.clientHeight : false,
    docX: document.documentElement.scrollWidth - document.documentElement.clientWidth,
    panelX: panel ? panel.scrollWidth - panel.clientWidth : null,
  };
});

const openAt = async (text) => {
  await page.locator("textarea.chat-ta").fill(text);
  await page.waitForSelector('.chat-refpop[data-chat-overlay="@"]', { timeout: 8000 });
};
const openSlash = async (text) => {
  await page.locator("textarea.chat-ta").fill(text);
  await page.waitForSelector('.chat-refpop[data-chat-overlay="/"]', { timeout: 8000 });
};

try {
  /* ========== 1. @／/ 空结果：只提示「没有匹配项」，0 分组标题 ========== */
  await fresh("&cap=empty");
  await openSlash("/zzz-不存在");
  await page.waitForSelector('.chat-refpop[data-chat-overlay="/"] .chat-ref-empty', { timeout: 8000 });
  const slashEmpty = await popInfo();
  measured.slashEmpty = slashEmpty;
  check("/ 空结果：只显示一行「没有匹配项」(role=status)，0 分组标题、0 候选行、无「暂无启用…」/「没有匹配，换个关键词。」hint",
    slashEmpty.open && slashEmpty.titles.length === 0 && slashEmpty.rows.length === 0 && slashEmpty.empties.length === 1 && slashEmpty.empties[0].text === "没有匹配项" && slashEmpty.empties[0].role === "status" && slashEmpty.hints.length === 0 && slashEmpty.ariaLabel === "能力与指令",
    slashEmpty);
  await shot("01-slash-empty-light.png");

  // / 部分能力：只有 Skill（docs-writer），不显示 MCP/Tool 标题与空占位
  await fresh("&cap=partial");
  await openSlash("/");
  await page.waitForSelector('.chat-refpop[data-chat-overlay="/"] .chat-ref-row', { timeout: 8000 });
  await page.locator("textarea.chat-ta").fill("/");
  await page.waitForTimeout(250);
  const slashPartial = await popInfo();
  measured.slashPartial = slashPartial;
  const slashSkillRows = slashPartial.rows.filter((r) => r.text !== "/goal");
  check("/ 部分能力有候选（仅 docs-writer）：只显示「Skill」标题与 docs-writer 候选行；不显示 MCP／Tool 标题、空占位或「没有匹配」hint",
    slashPartial.titles.join(",") === "Skill" && slashSkillRows.length === 1 && slashSkillRows[0].text.includes("docs-writer") && slashPartial.hints.length === 0 && slashPartial.empties.length === 0,
    slashPartial);
  await shot("02-slash-partial-skill-only-light.png");

  // / 全量能力：Skill / MCP / Tool 均有候选时标题正常
  await fresh("");
  await openSlash("/");
  await page.waitForFunction(() => document.querySelectorAll('.chat-refpop[data-chat-overlay="/"] .chat-ref-row').length > 5, null, { timeout: 8000 });
  const slashFull = await popInfo();
  check("/ 全量能力：显示 Skill／MCP／Tool 标题与候选行（hover 仅在有候选时显示）",
    slashFull.titles.join(",") === "Skill,MCP,Tool" && slashFull.rows.length > 5 && slashFull.empties.length === 0,
    { titles: slashFull.titles, rows: slashFull.rows.length });

  // @ 空结果：关键词无任何文件/会话/知识命中
  await fresh("");
  await openAt("@zzz-不存在");
  await page.waitForSelector('.chat-refpop[data-chat-overlay="@"] .chat-ref-empty', { timeout: 8000 });
  const atEmpty = await popInfo();
  measured.atEmpty = atEmpty;
  check("@ 空结果：只显示一行「没有匹配项」(role=status)，0 分组标题、0 候选行、无「暂无匹配…」hint",
    atEmpty.open && atEmpty.titles.length === 0 && atEmpty.rows.length === 0 && atEmpty.empties.length === 1 && atEmpty.empties[0].text === "没有匹配项" && atEmpty.hints.length === 0 && atEmpty.ariaLabel === "引用浮层",
    atEmpty);
  await shot("03-at-empty-light.png");

  /* ========== 2. 有候选时只显示含候选的分组标题 ========== */
  await openAt("@booking");
  await page.waitForFunction(() => document.querySelectorAll('.chat-refpop[data-chat-overlay="@"] .chat-ref-row').length >= 2, null, { timeout: 8000 });
  await page.waitForTimeout(450);
  const atBooking = await popInfo();
  measured.atBooking = atBooking;
  check("@ 部分分组（booking）：只显示「项目文件」标题（3 个 src/booking 文件），不显示空分组「当前项目会话」「已授权知识」标题或占位提示",
    atBooking.titles.join(",") === "项目文件" && atBooking.rows.length === 3 && atBooking.hints.length === 0 && atBooking.empties.length === 0 &&
    atBooking.rows.every((r) => r.text.includes("src/booking/")) && atBooking.rows.some((r) => r.text.includes("idempotency.ts")),
    atBooking);
  await shot("04-at-booking-files-only-light.png");

  await openAt("@退款");
  await page.waitForFunction(() => document.querySelectorAll('.chat-refpop[data-chat-overlay="@"] .chat-ref-row').length >= 1, null, { timeout: 8000 });
  await page.waitForTimeout(450);
  const atRefund = await popInfo();
  measured.atRefund = atRefund;
  check("@ 部分分组（退款）：只有会话命中时只显示「当前项目会话」标题与「补充退款回调幂等测试」，不显示空的「项目文件」「已授权知识」标题",
    atRefund.titles.join(",") === "当前项目会话" && atRefund.rows.length === 1 && atRefund.rows[0].text.includes("补充退款回调幂等测试") && atRefund.hints.length === 0,
    atRefund);

  /* ========== 3. @ 递归穿透子目录（真实组件 + 合成 fs_list_tree） ========== */
  await openAt("@Composer");
  await page.waitForFunction(() => [...document.querySelectorAll('.chat-refpop[data-chat-overlay="@"] .chat-ref-row')].some((e) => e.innerText.includes("Composer.tsx")), null, { timeout: 8000 });
  await page.waitForTimeout(500);
  const atComposer = await popInfo();
  measured.atComposer = atComposer;
  check("@ 关键词「Composer」直接命中深层文件：行显示文件名 Composer.tsx 与相对目录 src/modules/chat/（无需逐层进入目录）",
    atComposer.titles.join(",") === "项目文件" && atComposer.rows.length === 1 && atComposer.rows[0].text.includes("Composer.tsx") && atComposer.rows[0].text.includes("src/modules/chat/"),
    atComposer);
  await shot("05-at-deep-composer-light.png");

  await openAt("@fs_tree");
  await page.waitForFunction(() => [...document.querySelectorAll('.chat-refpop[data-chat-overlay="@"] .chat-ref-row')].some((e) => e.innerText.includes("fs_tree.rs")), null, { timeout: 8000 });
  await page.waitForTimeout(400);
  const atFsTree = await popInfo();
  check("@ 关键词「fs_tree」穿透到 src-tauri/src/commands/fs_tree.rs（匹配深层相对路径）",
    atFsTree.rows.length === 1 && atFsTree.rows[0].text.includes("fs_tree.rs") && atFsTree.rows[0].text.includes("src-tauri/src/commands/"),
    atFsTree);

  await openAt("@chat");
  await page.waitForFunction(() => document.querySelectorAll('.chat-refpop[data-chat-overlay="@"] .chat-ref-row').length >= 3, null, { timeout: 8000 });
  await page.waitForTimeout(450);
  const atChat = await popInfo();
  measured.atChat = atChat;
  check("@ 排序（chat）：文件名命中 chat.css 排在首位，先于仅路径命中的 Composer.tsx / ChatPanel.tsx / ModelPicker.tsx",
    atChat.rows.length >= 3 && atChat.rows[0].text.includes("chat.css") && atChat.rows.findIndex((r) => r.text.includes("Composer.tsx")) > 0,
    atChat.rows.map((r) => r.text));

  // 空关键词：全部文件 + 可选目录收窄
  await openAt("@");
  await page.waitForFunction(() => document.querySelectorAll('.chat-refpop[data-chat-overlay="@"] .chat-ref-row').length >= 10, null, { timeout: 8000 });
  await page.waitForTimeout(450);
  const atAll = await popInfo();
  measured.atAll = atAll;
  check("@ 空关键词：递归列出全部 10 个文件（相对目录）与 3 个一级目录收窄行（另有「当前项目会话」分组因全部会话匹配而显示）",
    atAll.titles[0] === "项目文件" && atAll.titles.includes("当前项目会话") && atAll.rows.filter((r) => r.cls.includes("dir")).length === 3 &&
    atAll.rows.filter((r) => !r.cls.includes("dir") && !r.text.includes("引用仅本项目会话正文")).length === 10 &&
    atAll.rows.some((r) => r.cls.includes("dir") && r.text.includes("src/")) && atAll.rows.some((r) => !r.cls.includes("dir") && r.text.includes("README.md")),
    { titles: atAll.titles, rows: atAll.rows.map((r) => r.text) });
  await shot("06-at-all-files-light.png");

  // 点击目录收窄到 src，显示面包屑；返回全部
  await page.locator('.chat-refpop[data-chat-overlay="@"] .chat-ref-row.dir', { hasText: "src/" }).first().click();
  await page.waitForTimeout(200);
  const scoped = await popInfo();
  measured.scoped = scoped;
  const fileRowCountOf = (info) => info.rows.filter((r) => !r.cls.includes("dir") && !r.text.includes("引用仅本项目会话正文")).length;
  check("可选目录收窄：点击 src 目录行后标题为「项目文件 · src」、显示「‹ 返回全部目录｜仅显示 src 内的文件」面包屑，文件候选均属于 src/",
    scoped.titles[0] === "项目文件 · src" && scoped.scope && scoped.scope.includes("返回全部目录") && scoped.scope.includes("src") &&
    fileRowCountOf(scoped) === 7 && scoped.rows.filter((r) => !r.cls.includes("dir") && !r.text.includes("引用仅本项目会话正文")).every((r) => r.text.includes("src/")),
    scoped);
  await shot("07-at-scope-src-light.png");
  await page.locator(".chat-refpop-scope .scope-back").click();
  await page.waitForTimeout(200);
  const unscoped = await popInfo();
  check("点击「‹ 返回全部目录」清除收窄：面包屑消失、标题回到「项目文件」、恢复全部 10 个文件",
    unscoped.scope === null && unscoped.titles[0] === "项目文件" && fileRowCountOf(unscoped) === 10,
    { scope: unscoped.scope, titles: unscoped.titles, rows: unscoped.rows.length });

  // 选中深层文件：引用 chip 为相对路径、对象为既有路径、浮层关闭回焦
  await openAt("@Composer");
  await page.waitForFunction(() => [...document.querySelectorAll('.chat-refpop[data-chat-overlay="@"] .chat-ref-row')].some((e) => e.innerText.includes("Composer.tsx")), null, { timeout: 8000 });
  await page.locator('.chat-refpop[data-chat-overlay="@"] .chat-ref-row', { hasText: "Composer.tsx" }).first().click();
  await page.waitForTimeout(220);
  const picked = await page.evaluate(() => ({
    popOpen: Boolean(document.querySelector('.chat-refpop[data-chat-overlay="@"]')),
    chip: document.querySelector(".chat-chip")?.innerText.replace(/\n+/g, " ").trim() || "",
    chipCount: document.querySelectorAll(".chat-chip").length,
    ta: document.querySelector("textarea.chat-ta")?.value || "",
    focused: document.activeElement === document.querySelector("textarea.chat-ta"),
  }));
  check("@ 选中深层文件：引用 chip 显示相对路径 src/modules/chat/Composer.tsx，触发文本被移除、浮层关闭并回焦输入框",
    !picked.popOpen && picked.chipCount === 1 && picked.chip.includes("src/modules/chat/Composer.tsx") && picked.ta === "" && picked.focused,
    picked);
  await shot("08-at-picked-chip-light.png");

  /* ========== 4. 加载中／读取失败状态 ========== */
  await fresh("&tree=slow");
  await page.locator("textarea.chat-ta").fill("@");
  await page.waitForSelector('.chat-refpop[data-chat-overlay="@"]', { timeout: 8000 });
  await page.waitForTimeout(120);
  const atLoading = await popInfo();
  check("@ 目录树读取中：只显示「加载中…」，无分组标题、无空态提示、aria-busy=true",
    atLoading.hints.length === 1 && atLoading.hints[0].text === "加载中…" && atLoading.titles.length === 0 && atLoading.empties.length === 0 && atLoading.ariaBusy === "true",
    atLoading);
  await shot("09-at-loading-light.png");
  await page.waitForFunction(() => document.querySelectorAll('.chat-refpop[data-chat-overlay="@"] .chat-ref-row').length >= 10, null, { timeout: 8000 });

  await fresh("&tree=error");
  await page.locator("textarea.chat-ta").fill("@");
  await page.waitForSelector('.chat-refpop[data-chat-overlay="@"] .chat-menu-hint[role="alert"]', { timeout: 8000 });
  await page.waitForTimeout(200);
  const atError = await popInfo();
  measured.atError = atError;
  check("@ 目录树读取失败（TREE_NODE_LIMIT）：只显示 role=alert「加载失败：…」，无分组标题、无空态提示、aria-busy=false",
    atError.hints.length === 1 && atError.hints[0].role === "alert" && atError.hints[0].text.startsWith("加载失败：") && atError.hints[0].text.includes("TREE_NODE_LIMIT") && atError.titles.length === 0 && atError.empties.length === 0 && atError.ariaBusy === "false",
    atError);
  await shot("10-at-tree-error-light.png");

  /* ========== 5. 几何与视口（CR-212 同宽保持） ========== */
  await fresh("");
  await openAt("@Composer");
  await page.waitForFunction(() => [...document.querySelectorAll('.chat-refpop[data-chat-overlay="@"] .chat-ref-row')].some((e) => e.innerText.includes("Composer.tsx")), null, { timeout: 8000 });
  const geoAt = await popInfo();
  await openSlash("/");
  await page.waitForFunction(() => document.querySelectorAll('.chat-refpop[data-chat-overlay="/"] .chat-ref-row').length > 5, null, { timeout: 8000 });
  const geoSlash = await popInfo();
  measured.popoverGeometry = { at: { dL: geoAt.deltaLeft, dR: geoAt.deltaRight, dW: geoAt.deltaWidth }, slash: { dL: geoSlash.deltaLeft, dR: geoSlash.deltaRight, dW: geoSlash.deltaWidth } };
  check("1440×900：@ 与 / 浮层与输入卡片 left/right/width 偏差均 ≤1px（CR-212 同宽保持），无横向溢出",
    [geoAt, geoSlash].every((g) => Math.abs(g.deltaLeft) <= 1 && Math.abs(g.deltaRight) <= 1 && Math.abs(g.deltaWidth) <= 1 && g.docX === 0 && g.panelX === 0),
    measured.popoverGeometry);

  await fresh("", 390, 844);
  await openAt("@Composer");
  await page.waitForFunction(() => [...document.querySelectorAll('.chat-refpop[data-chat-overlay="@"] .chat-ref-row')].some((e) => e.innerText.includes("Composer.tsx")), null, { timeout: 8000 });
  const geoMobile = await popInfo();
  check("390×844 窄屏：@ 浮层仍与卡片同宽（偏差 ≤1px）、候选可读、无横向溢出",
    Math.abs(geoMobile.deltaLeft) <= 1 && Math.abs(geoMobile.deltaRight) <= 1 && Math.abs(geoMobile.deltaWidth) <= 1 && geoMobile.docX === 0 && geoMobile.panelX === 0 && geoMobile.rows.length >= 1,
    geoMobile);
  await shot("11-at-mobile-390-light.png");

  await fresh("&theme=dark");
  await openAt("@zzz-不存在");
  await page.waitForSelector('.chat-refpop[data-chat-overlay="@"] .chat-ref-empty', { timeout: 8000 });
  const darkEmpty = await popInfo();
  check("深色主题 @ 空结果：0 分组标题、只显示「没有匹配项」、无横向溢出",
    darkEmpty.titles.length === 0 && darkEmpty.empties.length === 1 && darkEmpty.empties[0].text === "没有匹配项" && darkEmpty.docX === 0,
    darkEmpty);
  await shot("12-at-empty-dark.png");

  await openAt("@Composer");
  await page.waitForFunction(() => [...document.querySelectorAll('.chat-refpop[data-chat-overlay="@"] .chat-ref-row')].some((e) => e.innerText.includes("Composer.tsx")), null, { timeout: 8000 });
  await shot("13-at-deep-dark.png");

  /* ========== 6. 滚动（@ 全部文件列表在真实组件中是否可滚动） ========== */
  await fresh("");
  await openAt("@");
  await page.waitForFunction(() => document.querySelectorAll('.chat-refpop[data-chat-overlay="@"] .chat-ref-row').length >= 10, null, { timeout: 8000 });
  await page.waitForTimeout(450);
  const scrollInfo = await popInfo();
  if (scrollInfo.scrollable) {
    const box = await page.locator('.chat-refpop[data-chat-overlay="@"] .chat-refpop-body').boundingBox();
    await page.mouse.move(box.x + box.width / 2, box.y + 30);
    await page.mouse.wheel(0, 120);
    await page.waitForTimeout(120);
    const active = await page.evaluate(() => document.querySelector('.chat-refpop[data-chat-overlay="@"] .chat-refpop-body').classList.contains("scrollbar-active"));
    await page.waitForTimeout(860);
    const stopped = await page.evaluate(() => document.querySelector('.chat-refpop[data-chat-overlay="@"] .chat-refpop-body').classList.contains("scrollbar-active"));
    check("UI-SCROLL-001 @ 浮层列表滚动：实滚显示 scrollbar-active、停止 700ms 后移除", active && !stopped, { active, stopped });
  } else {
    measured.scrollNote = "真实组件 @ 列表在合成夹具（10 文件）下未溢出，未执行滚动三态断言；由 UI-CR215 设计验证覆盖同类滚动机制";
  }

  check("全程 0 页面异常与 0 控制台错误", errors.length === 0, errors.join(" | "));
  const report = {
    generatedAt: new Date().toISOString(),
    cr: "CR-215",
    feature: "FEAT-010",
    story: "STORY-020",
    scope: "CR-215 第 1、2 项：@／/ 空态只提示不显示标题、@ 递归穿透子目录",
    designVersion: "UI-CR215-v2",
    total: checks.length,
    passed: checks.length - failures.length,
    failed: failures.length,
    checks,
    measured,
    pageErrors: errors,
    screenshots: fs.readdirSync(shotDir).filter((f) => f.endsWith(".png")).sort(),
  };
  fs.writeFileSync(path.join(root, "docs/Test/cr215-software-a-results.json"), JSON.stringify(report, null, 2));
  await browser.close();
  server.close();
  console.log(`\nCR-215 Part 1&2 software verification: ${report.passed}/${report.total} passed, ${report.failed} failed, pageErrors=${errors.length}`);
  process.exit(failures.length ? 1 : 0);
} catch (err) {
  console.error("CR-215 Part 1&2 software verification aborted:", err);
  try { await shot("99-failure.png"); await browser.close(); server.close(); } catch {}
  process.exit(2);
}