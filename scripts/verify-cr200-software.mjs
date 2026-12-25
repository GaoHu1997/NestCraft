// CR-200 / CR-202 软件隔离验证：真实 ChatPanel / WorkspaceHome / SessionHistoryList + 真实 CSS + 合成 __ipc。
// 仅验证前端组件交互，不代表真实 Tauri/WebView2、真实 SQLite 迁移或用户验收。
import fs from "node:fs";
import path from "node:path";
import http from "node:http";
import crypto from "node:crypto";
import { createRequire } from "node:module";
import { chromium } from "file:///C:/Users/gaohu/AppData/Local/npm-cache/_npx/e41f203b7505f1fb/node_modules/playwright/index.mjs";

const require = createRequire(import.meta.url);
const esbuild = require("esbuild");
const root = process.cwd();
const outDir = path.resolve("docs/tmp/cr200-software-build");
const shotDir = path.resolve("docs/Test/screenshots/cr200-software");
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
  name: "cr200-isolate",
  setup(build) {
    build.onResolve({ filter: /^@tauri-apps\/api\/(core|event|app|window)$/ }, (args) => ({ path: args.path, namespace: "cr200-tauri" }));
    build.onLoad({ filter: /.*/, namespace: "cr200-tauri" }, (args) => ({ contents: stubs[args.path], loader: "js", resolveDir: root }));
    build.onResolve({ filter: /\?url$/ }, (args) => ({ path: args.path, namespace: "cr200-url" }));
    build.onLoad({ filter: /.*/, namespace: "cr200-url" }, () => ({ contents: "export default '';", loader: "js" }));
  },
};

await esbuild.build({
  entryPoints: [path.resolve(root, "scripts/cr200-harness/harness.tsx")],
  bundle: true, outdir: outDir, format: "esm", jsx: "automatic", splitting: true,
  loader: { ".css": "css", ".woff": "file", ".woff2": "file", ".ttf": "file", ".svg": "file", ".png": "file" },
  assetNames: "[name]",
  plugins: [plugin], define: { "process.env.NODE_ENV": "\"development\"" }, alias: { "@": path.resolve(root, "src") },
  logLevel: "warning",
});
fs.writeFileSync(path.join(outDir, "index.html"), `<!doctype html><html data-theme="light"><head><meta charset="utf-8"><title>CR-200/CR-202 软件隔离验证</title><link rel="stylesheet" href="harness.css"><link rel="stylesheet" href="fixture.css"></head><body><div id="root"></div><script type="module" src="harness.js"></script></body></html>`, "utf8");
fs.writeFileSync(path.join(outDir, "fixture.css"), `html, body, #root { height: 100%; margin: 0; overflow: hidden; }
body { background: var(--bg); color: var(--ink); font: 13px/1.5 var(--font); }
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
page.on("pageerror", (e) => { errors.push("pageerror: " + String(e)); console.error("PAGEERROR", String(e)); });
page.on("console", (m) => { if (m.type() === "error") { errors.push("console: " + m.text()); console.error("CONSOLE", m.text()); } });
await page.addInitScript({ path: path.resolve(root, "scripts/cr200-harness/mock-ipc.js") });

const checks = [];
const check = (name, ok, detail = "") => { if (!ok) throw new Error("FAIL: " + name + (detail ? " | " + detail : "")); checks.push(name); };
const sleep = (ms) => page.waitForTimeout(ms);
const shot = async (name) => { await sleep(120); await page.screenshot({ path: path.join(shotDir, name) }); };
const fresh = async (mode, extra = "") => {
  await page.goto(base + "?mode=" + mode + extra, { waitUntil: "load" });
  await page.waitForSelector(mode === "history" ? ".wb-history" : ".ws-shell", { timeout: 20000 });
  await sleep(480);
};
const dbState = () => page.evaluate(() => ({
  sessions: window.__db.sessions.map((s) => ({ id: s.id, projectId: s.projectId, title: s.title, pinnedAt: s.pinnedAt, unread: s.unread })),
  drafts: JSON.parse(JSON.stringify(window.__db.projectDrafts)),
  promote: window.__db.promoteCalls.length,
  calls: [...window.__db.calls],
}));
const markerInfo = (selector) => page.evaluate((rowSelector) => {
  const row = document.querySelector(rowSelector);
  if (!row) return null;
  return { marks: [...row.querySelectorAll(".ws-mk")].map((el) => ({ cls: el.className, role: el.getAttribute("role"), aria: el.getAttribute("aria-label"), bg: getComputedStyle(el).backgroundColor })), active: row.classList.contains("active"), text: row.innerText.replace(/\s+/g, " ").trim() };
}, selector);

try {
  /* ======================= 一、工作区：CR-202 状态点 + CR-200 草稿生命周期 ======================= */
  await fresh("workspace");
  await page.waitForSelector('.ws-sess[data-session="s-pin"]', { timeout: 12000 });
  await sleep(500);
  const initial = await dbState();
  check('初始工作区加载 p1/p2 会话（5+2），无新会话草稿', initial.sessions.filter((s) => s.projectId === "p1").length === 5 && initial.sessions.filter((s) => s.projectId === "p2").length === 2 && Object.keys(initial.drafts).length === 0, JSON.stringify(initial.sessions));
  const p1SessionRows = () => page.locator('.ws-proj[data-project="p1"] .ws-sess').count();
  check('初始工作区 p1 树渲染 5 条既有会话，无选中草稿行', await p1SessionRows() === 5 && await page.locator('[data-chat-draft-badge]').count() === 0);

  // CR-202：已读无灰点；未读绿/红/橙点；运行中旋转标记
  const mPin = await markerInfo('.ws-sess[data-session="s-pin"]');
  const mS1 = await markerInfo('.ws-sess[data-session="s1"]');
  const mS2 = await markerInfo('.ws-sess[data-session="s2"]');
  const mS3 = await markerInfo('.ws-sess[data-session="s3"]');
  const mRun = await markerInfo('.ws-sess[data-session="s-run"]');
  const mO1 = await markerInfo('.ws-sess[data-session="o1"]');
  const mO2 = await markerInfo('.ws-sess[data-session="o2"]');
  check('CR-202 已读会话 s-pin/s1/o2 不渲染 .ws-mk（无灰点）', mPin && mPin.marks.length === 0 && mS1 && mS1.marks.length === 0 && mO2 && mO2.marks.length === 0, JSON.stringify({ mPin, mS1, mO2 }));
  check('CR-202 未读失败 s2 显示红色 .ws-mk.dot-bad（role=img、未读 · 失败）', mS2 && mS2.marks.length === 1 && /\bdot-bad\b/.test(mS2.marks[0].cls) && mS2.marks[0].role === "img" && mS2.marks[0].aria === "未读 · 失败", JSON.stringify(mS2));
  check('CR-202 未读成功 s3 显示绿色 .ws-mk.dot-good（role=img、未读 · 成功）', mS3 && mS3.marks.length === 1 && /\bdot-good\b/.test(mS3.marks[0].cls) && mS3.marks[0].role === "img" && mS3.marks[0].aria === "未读 · 成功", JSON.stringify(mS3));
  check('CR-202 未读待处理 o1 显示橙色 .ws-mk.dot-warn（role=img、待处理）', mO1 && mO1.marks.length === 1 && /\bdot-warn\b/.test(mO1.marks[0].cls) && mO1.marks[0].role === "img" && mO1.marks[0].aria === "待处理", JSON.stringify(mO1));
  check('CR-202 运行中 s-run 显示旋转标记（role=status、运行中）', mRun && mRun.marks.length === 1 && /\brun\b/.test(mRun.marks[0].cls) && mRun.marks[0].role === "status" && mRun.marks[0].aria === "运行中", JSON.stringify(mRun));
  const allMarks = await page.evaluate(() => [...document.querySelectorAll(".ws-sess .ws-mk")].map((el) => el.className));
  check('CR-202 工作区树所有已渲染状态点均为 run/dot-good/dot-bad/dot-warn，无普通灰色 .ws-mk', allMarks.every((cls) => /(^|\s)(run|dot-good|dot-bad|dot-warn)(\s|$)/.test(cls)), JSON.stringify(allMarks));

  // 点击项目 p1 的 + 进入草稿态
  await page.locator('.ws-proj[data-project="p1"] [data-act="new-session"]').click();
  await page.waitForSelector('[data-chat-draft-badge]', { timeout: 8000 });
  await sleep(320);
  let st = await dbState();
  check('CR-200 点击工作区项目 + 进入草稿态：不新增 session 行、不新增树行、不选中历史行', st.sessions.length === initial.sessions.length && await p1SessionRows() === 5 && await page.locator('.ws-sess.active').count() === 0, JSON.stringify({ sessions: st.sessions.length, rows: await p1SessionRows() }));
  check('CR-200 草稿态显示欢迎态与空输入，不出现「新会话」历史行', await page.locator('[data-chat-draft-badge]').innerText() === '草稿' && await page.locator('[data-chat-draft-welcome]').isVisible() && await page.locator('.chat-ta').inputValue() === '' && await page.locator('.ws-sess-title', { hasText: '新会话' }).count() === 0);

  // 空白草稿离开丢弃
  await page.locator('.ws-sess[data-session="s1"]').click();
  await page.waitForFunction(() => document.querySelector('.ws-shell')?.getAttribute('data-ws-selected') === 's1', undefined, { timeout: 8000 });
  await sleep(260);
  st = await dbState();
  check('CR-200 空白草稿离开后丢弃：回到 s1、无项目草稿、session 数不变', st.drafts.p1 === undefined && st.sessions.length === initial.sessions.length && await page.locator('[data-chat-draft-badge]').count() === 0, JSON.stringify(st.drafts));
  await page.locator('.ws-proj[data-project="p1"] [data-act="new-session"]').click();
  await page.waitForSelector('[data-chat-draft-badge]', { timeout: 8000 });
  await sleep(260);
  check('CR-200 再次新建仍为空输入、历史行数不变', await page.locator('.chat-ta').inputValue() === '' && await p1SessionRows() === 5 && await page.locator('.ws-sess.active').count() === 0);
  await shot("01-workspace-draft-empty.png");

  // 有内容草稿保存 + 离开 + 恢复（正文 + 引用 + 附件）
  await page.locator('.chat-ta').fill('请帮我梳理预约表单的校验规则，并补充异常路径测试。');
  await page.evaluate(() => window.__cr200.seedDraftExtras());
  await sleep(900);
  st = await dbState();
  const savedDraft = st.drafts.p1;
  check('CR-200 输入草稿后按项目保存（正文+引用+附件）且不产生历史行', savedDraft && savedDraft.text.includes('校验规则') && savedDraft.refs?.length === 1 && savedDraft.atts?.length === 1 && st.sessions.length === initial.sessions.length && await p1SessionRows() === 5, JSON.stringify(savedDraft));
  await page.locator('.ws-sess[data-session="s1"]').click();
  await page.waitForFunction(() => document.querySelector('.ws-shell')?.getAttribute('data-ws-selected') === 's1', undefined, { timeout: 8000 });
  await sleep(280);
  st = await dbState();
  check('CR-200 有内容草稿离开仍按项目保留、不新增历史行', st.drafts.p1 && st.drafts.p1.text.includes('校验规则') && st.sessions.length === initial.sessions.length && await p1SessionRows() === 5, JSON.stringify(st.drafts.p1));
  await page.locator('.ws-proj[data-project="p1"] [data-act="new-session"]').click();
  await page.waitForSelector('[data-chat-draft-badge]', { timeout: 8000 });
  await sleep(360);
  check('CR-200 再次新建恢复正文、引用、附件到输入区', await page.locator('.chat-ta').inputValue() === '请帮我梳理预约表单的校验规则，并补充异常路径测试。' && await page.locator('.chat-chip', { hasText: 'README.md' }).count() === 1 && await page.locator('img[alt="表单截图.png"]').count() === 1 && await page.locator('[data-chat-draft-badge]').isVisible());
  await shot("02-workspace-draft-restored.png");

  // 首条消息发送 -> 提升正式会话（置顶之后非置顶第一）
  await page.locator('.chat-send').click();
  await page.waitForFunction(() => window.__db.sessions.some((s) => s.id.startsWith("user-promoted-")), undefined, { timeout: 10000 });
  await sleep(600);
  st = await dbState();
  const promoted = st.sessions.find((s) => s.id.startsWith("user-promoted-"));
  const st2 = await dbState();
  check('CR-200 首条消息发送后创建正式会话：session 数 +1、项目草稿清除、promote 仅一次', Boolean(promoted) && st2.sessions.filter((s) => s.projectId === "p1").length === 6 && st2.drafts.p1 === undefined && st2.promote === 1, JSON.stringify({ promoted, drafts: st2.drafts, promote: st2.promote }));
  const rowsAfter = await page.evaluate(() => [...document.querySelectorAll('.ws-proj[data-project="p1"] .ws-sess')].map((r) => ({ id: r.dataset.session, cls: r.className, title: r.querySelector('.ws-sess-title')?.textContent.trim() })));
  const moreTexts = await page.locator('.ws-more').allInnerTexts();
  check('CR-200 新会话插到置顶之后、其余非置顶之前并成为当前选中（默认 5 条仍生效，第 6 条折叠）', rowsAfter.length === 5 && rowsAfter[0].id === 's-pin' && rowsAfter[1].id === promoted.id && rowsAfter[1].cls.includes('active') && rowsAfter[1].title?.includes('新会话') && moreTexts.some((text) => text.includes('还有 1 条')), JSON.stringify({ rowsAfter, moreTexts }));
  check('CR-200 提升后草稿欢迎态结束、输入框清空、选中正式会话', await page.locator('[data-chat-draft-badge]').count() === 0 && await page.locator('[data-chat-draft-welcome]').count() === 0 && await page.locator('.chat-ta').inputValue() === '' && await page.locator('.ws-shell').getAttribute('data-ws-selected') === promoted.id);
  await shot("03-workspace-promoted.png");

  /* ======================= 二、项目历史 SessionHistoryList（CR-202） ======================= */
  await fresh("history");
  await page.waitForSelector('.chat-hist-item[data-history-session="s2"]', { timeout: 12000 });
  await sleep(260);
  const hist = await page.evaluate(() => {
    const info = (sid) => {
      const row = document.querySelector(`.chat-hist-item[data-history-session="${sid}"]`);
      return row ? { dots: [...row.querySelectorAll('.chat-hist-dot')].map((d) => ({ cls: d.className, aria: d.getAttribute('aria-label'), bg: getComputedStyle(d).backgroundColor })), spins: row.querySelectorAll('.chat-hist-spin').length, marks: row.querySelectorAll('.chat-hist-mark').length, active: row.classList.contains('active') } : null;
    };
    return { sPin: info('s-pin'), s1: info('s1'), s2: info('s2'), s3: info('s3'), sRun: info('s-run') };
  });
  check('CR-202 项目历史已读 s-pin/s1 无 .chat-hist-dot（无灰点/无可见点）', hist.sPin && hist.sPin.dots.length === 0 && hist.s1 && hist.s1.dots.length === 0, JSON.stringify(hist));
  check('CR-202 项目历史未读 s2/s3 分别显示红/绿状态点（aria-label 正确）', hist.s2 && hist.s2.dots.length === 1 && /\bdot-bad\b/.test(hist.s2.dots[0].cls) && hist.s2.dots[0].aria === '未读 · 失败' && hist.s3 && hist.s3.dots.length === 1 && /\bdot-good\b/.test(hist.s3.dots[0].cls) && hist.s3.dots[0].aria === '未读 · 成功', JSON.stringify({ s2: hist.s2, s3: hist.s3 }));
  check('CR-202 项目历史运行中 s-run 显示旋转标记（.chat-hist-spin）', hist.sRun && hist.sRun.spins === 1);
  await shot("04-history-unread-dots.png");

  check('全流程 0 未捕获页面错误', errors.length === 0, errors.join(' | '));
  const report = { generatedAt: new Date().toISOString(), passed: checks.length, failed: 0, checks, pageErrors: errors, screenshots: fs.readdirSync(shotDir).filter((f) => f.endsWith(".png")).sort(), limits: ["真实 Tauri/WebView2、真实 SQLite 与旧空白会话迁移执行未验证", "ChatPanel/WorkspaceHome/SessionHistoryList 为隔离组件 + 合成 IPC；ChatPanel 真实挂载，但聊天发送为合成即时受理", "不包含真实用户数据、真实模型调用或网络"] };
  fs.writeFileSync(path.join(root, "docs/Test/cr200-software-results.json"), JSON.stringify(report, null, 2));
  console.log(`\nCR-200/202 software verification: ${checks.length}/${checks.length} passed, 0 failed, pageErrors=${errors.length}`);
  for (const name of checks) console.log(`PASS  ${name}`);
  await browser.close();
  process.exit(0);
} catch (error) {
  console.error("CR-200/202 software verification aborted:", error);
  try { console.error("pageerrors:", errors); console.error("ipc calls:", await page.evaluate(() => window.__db?.calls?.slice(0, 40))); console.error("projects:", await page.evaluate(() => window.__db?.projects?.length)); await shot("99-failure.png"); await browser.close(); } catch { /* ignore */ }
  process.exit(2);
}
