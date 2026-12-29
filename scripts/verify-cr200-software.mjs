// CR-200 / CR-202 / BUG-069 软件隔离验证：真实 ChatPanel / WorkspaceHome / SessionHistoryList + 真实 CSS + 合成 __ipc。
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
  const ready = mode === "history" ? ".wb-history" : mode === "chat" ? '[data-chat-overlay-trigger="history"]' : ".ws-shell";
  await page.waitForSelector(ready, { timeout: 20000 });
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
  const p1PersistedRows = () => page.locator('.ws-proj[data-project="p1"] .ws-sess[data-session]').count();
  const p1DraftRows = () => page.locator('.ws-proj[data-project="p1"] .ws-sess-draft').count();
  check('初始工作区 p1 树渲染 5 条既有会话，无选中草稿行', await p1PersistedRows() === 5 && await p1DraftRows() === 0 && await page.locator('[data-chat-draft-badge]').count() === 0);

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

  /* BUG-069：点击未读会话后小圆点立即消失，切走不反弹，且跨入口就地同步不整树重拉 */
  const beforeMark = await markerInfo('.ws-sess[data-session="s3"]');
  const beforeCalls = (await dbState()).calls.filter((c) => c === 'chat_sessions').length;
  await page.locator('.ws-sess[data-session="s3"]').click();
  await sleep(120);
  const afterClick = await markerInfo('.ws-sess[data-session="s3"]');
  const afterCalls = (await dbState()).calls.filter((c) => c === 'chat_sessions').length;
  await page.locator('.ws-sess[data-session="s1"]').click();
  await sleep(180);
  const afterLeave = await markerInfo('.ws-sess[data-session="s3"]');
  const s3Persisted = (await dbState()).sessions.find((s) => s.id === 's3');
  check('BUG-069 工作区点击未读成功 s3 后小圆点立即消失，切走不反弹', beforeMark && beforeMark.marks.length === 1 && afterClick && afterClick.marks.length === 0 && afterLeave && afterLeave.marks.length === 0 && !s3Persisted.unread, JSON.stringify({ beforeMark, afterClick, afterLeave, s3Persisted }));
  check('BUG-069 点击未读会话立即已读持久化且轻量同步不触发全项目列表重拉', (await dbState()).calls.filter((c) => c === 'chat_sessions').length === beforeCalls && s3Persisted.unread === '', JSON.stringify({ beforeCalls, afterCalls, s3Persisted }));

  await page.locator('.ws-sess[data-session="s2"]').click();
  await sleep(120);
  check('BUG-069 工作区点击未读失败 s2 后小圆点立即消失', (await markerInfo('.ws-sess[data-session="s2"]'))?.marks.length === 0);
  await page.locator('.ws-sess[data-session="o1"]').click();
  await sleep(120);
  check('BUG-069 工作区点击跨项目未读待处理 o1 后小圆点立即消失', (await markerInfo('.ws-sess[data-session="o1"]'))?.marks.length === 0);
  await page.locator('.ws-sess[data-session="s1"]').click();
  await sleep(160);
  check('BUG-069 点击未读会话已读后切走至已读 s1，原未读点不再反弹', (await markerInfo('.ws-sess[data-session="s2"]'))?.marks.length === 0 && (await markerInfo('.ws-sess[data-session="o1"]'))?.marks.length === 0);

  /* BUG-069：后端已读写入失败时不假装已读，原地恢复未读点 */
  await fresh("workspace");
  await page.waitForSelector('.ws-sess[data-session="s2"]', { timeout: 12000 });
  await sleep(420);
  const s2BeforeFail = await markerInfo('.ws-sess[data-session="s2"]');
  await page.evaluate(() => { window.__db.readFailures['s2'] = true; });
  await page.locator('.ws-sess[data-session="s2"]').click();
  await sleep(320);
  const failedMark = await markerInfo('.ws-sess[data-session="s2"]');
  check('BUG-069 后端已读写入失败时工作区原地恢复未读小圆点（不假装已读）', s2BeforeFail && s2BeforeFail.marks.length === 1 && failedMark && failedMark.marks.length === 1 && /\bdot-bad\b/.test(failedMark.marks[0].cls) && (await dbState()).sessions.find((s) => s.id === 's2').unread === 'failed', JSON.stringify({ s2BeforeFail, failedMark }));
  await page.locator('.ws-sess[data-session="s1"]').click();
  await sleep(160);

  // 点击项目 p1 的 + 进入草稿态（CR-210 修订：左侧即时显示 1 条选中临时「新会话」行，不落库不计数，切走消失）
  await page.locator('.ws-proj[data-project="p1"] [data-act="new-session"]').click();
  await page.waitForSelector('[data-chat-draft-badge]', { timeout: 8000 });
  await sleep(320);
  let st = await dbState();
  check('CR-200/CR-210 点击工作区项目 + 进入草稿态：不新增 session 行、正式树行仍 5 条、显示 1 条选中临时新会话行', st.sessions.length === initial.sessions.length && await p1PersistedRows() === 5 && await p1DraftRows() === 1 && await page.locator('.ws-sess[data-session].active').count() === 0, JSON.stringify({ sessions: st.sessions.length, persisted: await p1PersistedRows(), draft: await p1DraftRows() }));
  check('CR-200/CR-210 草稿态显示欢迎态与空输入，临时行标题「新会话」且无历史操作菜单', await page.locator('[data-chat-draft-badge]').innerText() === '草稿' && await page.locator('[data-chat-draft-welcome]').isVisible() && await page.locator('.chat-ta').inputValue() === '' && await page.locator('.ws-sess-draft .ws-sess-title', { hasText: '新会话' }).count() === 1 && await page.locator('.ws-sess-draft .ws-more-btn').count() === 0);

  // 空白草稿离开丢弃
  await page.locator('.ws-sess[data-session="s1"]').click();
  await page.waitForFunction(() => document.querySelector('.ws-shell')?.getAttribute('data-ws-selected') === 's1', undefined, { timeout: 8000 });
  await sleep(260);
  st = await dbState();
  check('CR-200/CR-210 空白草稿离开后丢弃：临时行消失、回到 s1、无项目草稿、session 数不变', st.drafts.p1 === undefined && st.sessions.length === initial.sessions.length && await p1DraftRows() === 0 && await page.locator('[data-chat-draft-badge]').count() === 0, JSON.stringify(st.drafts));
  await page.locator('.ws-proj[data-project="p1"] [data-act="new-session"]').click();
  await page.waitForSelector('[data-chat-draft-badge]', { timeout: 8000 });
  await sleep(260);
  check('CR-200/CR-210 再次新建仍为空输入、正式树行数不变、临时行重现', await page.locator('.chat-ta').inputValue() === '' && await p1PersistedRows() === 5 && await p1DraftRows() === 1 && await page.locator('.ws-sess[data-session].active').count() === 0);
  await shot("01-workspace-draft-empty.png");

  // 有内容草稿保存 + 离开 + 恢复（正文 + 引用 + 附件）
  await page.locator('.chat-ta').fill('请帮我梳理预约表单的校验规则，并补充异常路径测试。');
  await page.evaluate(() => window.__cr200.seedDraftExtras());
  await sleep(900);
  st = await dbState();
  const savedDraft = st.drafts.p1;
  check('CR-200/CR-210 输入草稿后按项目保存（正文+引用+附件）且不产生正式历史行', savedDraft && savedDraft.text.includes('校验规则') && savedDraft.refs?.length === 1 && savedDraft.atts?.length === 1 && st.sessions.length === initial.sessions.length && await p1PersistedRows() === 5, JSON.stringify(savedDraft));
  await page.locator('.ws-sess[data-session="s1"]').click();
  await page.waitForFunction(() => document.querySelector('.ws-shell')?.getAttribute('data-ws-selected') === 's1', undefined, { timeout: 8000 });
  await sleep(280);
  st = await dbState();
  check('CR-200/CR-210 有内容草稿离开：临时行消失、草稿仍按项目保留、不新增正式历史行', st.drafts.p1 && st.drafts.p1.text.includes('校验规则') && st.sessions.length === initial.sessions.length && await p1PersistedRows() === 5 && await p1DraftRows() === 0, JSON.stringify(st.drafts.p1));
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

  /* ======================= 三、CR-209：默认项目与办公（work）项目草稿 ======================= */
  await fresh("workspace");
  await page.waitForSelector('.ws-sess[data-session="o1"]', { timeout: 12000 });
  await sleep(400);
  const initial209 = await dbState();
  check('CR-209 夹具核对：默认项目与 p2 均为 work 办公类型', await page.evaluate(() => window.__db.defaultProject.kind === 'work' && window.__db.projects.find((p) => p.id === 'p2')?.kind === 'work'));
  check('CR-209 初始默认/办公项目无新会话，session 总数 7', initial209.sessions.length === 7 && initial209.sessions.filter((s) => s.projectId === 'default').length === 0, JSON.stringify(initial209.sessions));
  const defaultNew = '.ws-proj[data-project="default"] [data-act="new-session"]';
  await page.locator(defaultNew).click();
  await page.waitForSelector('[data-chat-draft-badge]', { timeout: 8000 });
  await sleep(300);
  let st209 = await dbState();
  check('CR-209/CR-210 默认项目点击 + 进入草稿态：不新增 session 行、无正式树行、显示 1 条选中临时行、欢迎态与空输入可见', st209.sessions.length === 7 && await page.locator('[data-chat-draft-badge]').innerText() === '草稿' && await page.locator('[data-chat-draft-welcome]').isVisible() && await page.locator('.chat-ta').inputValue() === '' && await page.locator('.ws-proj[data-project="default"] .ws-sess[data-session]').count() === 0 && await page.locator('.ws-proj[data-project="default"] .ws-sess-draft.active').count() === 1, JSON.stringify(st209.sessions));
  await page.locator(defaultNew).click();
  await sleep(360);
  st209 = await dbState();
  check('CR-209/CR-210 默认项目重复点击 + 仍是同一草稿态：session 仍 7、promote 0、仅 1 条临时行与草稿徽标', st209.sessions.length === 7 && st209.promote === 0 && await page.locator('[data-chat-draft-badge]').count() === 1 && await page.locator('.ws-proj[data-project="default"] .ws-sess-draft').count() === 1);
  await page.locator('.ws-sess[data-session="s1"]').click();
  await page.waitForFunction(() => document.querySelector('.ws-shell')?.getAttribute('data-ws-selected') === 's1', undefined, { timeout: 8000 });
  await sleep(280);
  st209 = await dbState();
  check('CR-209/CR-210 默认项目空白草稿离开后丢弃：临时行消失、无草稿记录、session 数不变', st209.drafts.default === undefined && st209.sessions.length === 7 && await page.locator('.ws-proj[data-project="default"] .ws-sess-draft').count() === 0);
  await page.locator(defaultNew).click();
  await page.waitForSelector('[data-chat-draft-badge]', { timeout: 8000 });
  await sleep(300);
  check('CR-209/CR-210 默认项目再次新建为空输入、无正式历史行、显示临时行', await page.locator('.chat-ta').inputValue() === '' && await page.locator('.ws-proj[data-project="default"] .ws-sess[data-session]').count() === 0 && await page.locator('.ws-proj[data-project="default"] .ws-sess-draft').count() === 1);
  await shot("05-cr209-default-draft-empty.png");
  await page.locator('.chat-ta').fill('默认项目的临时任务草稿');
  await sleep(900);
  st209 = await dbState();
  check('CR-209 默认项目有内容草稿按项目保存且不产生 session 行', st209.drafts.default?.text.includes('临时任务草稿') && st209.sessions.length === 7, JSON.stringify(st209.drafts));
  await page.locator('.ws-sess[data-session="s1"]').click();
  await page.waitForFunction(() => document.querySelector('.ws-shell')?.getAttribute('data-ws-selected') === 's1', undefined, { timeout: 8000 });
  await sleep(280);
  await page.locator(defaultNew).click();
  await page.waitForSelector('[data-chat-draft-badge]', { timeout: 8000 });
  await sleep(360);
  check('CR-209 默认项目再次新建恢复草稿正文', await page.locator('.chat-ta').inputValue() === '默认项目的临时任务草稿');
  await shot("06-cr209-default-draft-restored.png");
  await page.locator('.chat-send').click();
  await page.waitForFunction(() => window.__db.sessions.some((s) => s.id.startsWith("user-promoted-")), undefined, { timeout: 10000 });
  await sleep(650);
  st209 = await dbState();
  const defPromoted = st209.sessions.find((s) => s.projectId === 'default' && s.id.startsWith('user-promoted-'));
  const defRows = await page.evaluate(() => [...document.querySelectorAll('.ws-proj[data-project="default"] .ws-sess')].map((r) => ({ id: r.dataset.session, cls: r.className })));
  check('CR-209 默认项目首条消息提升为唯一正式会话：session +1、树行出现并选中、草稿清除、promote 1 次', Boolean(defPromoted) && st209.sessions.length === 8 && st209.drafts.default === undefined && st209.promote === 1 && defRows.length === 1 && defRows[0].id === defPromoted.id && defRows[0].cls.includes('active'), JSON.stringify({ defPromoted, defRows, drafts: st209.drafts, promote: st209.promote }));
  await shot("07-cr209-default-promoted.png");

  const p2New = '.ws-proj[data-project="p2"] [data-act="new-session"]';
  await page.locator(p2New).click();
  await page.waitForSelector('[data-chat-draft-badge]', { timeout: 8000 });
  await sleep(320);
  st209 = await dbState();
  check('CR-209/CR-210 办公项目 p2（work）点击 + 进入草稿态：不新增正式 session/树行、显示 1 条选中临时行', st209.sessions.length === 8 && await page.locator('.ws-proj[data-project="p2"] .ws-sess[data-session]').count() === 2 && await page.locator('.ws-proj[data-project="p2"] .ws-sess-draft.active').count() === 1 && await page.locator('[data-chat-draft-badge]').isVisible());
  await page.locator('.chat-ta').fill('办公项目的未发送草稿');
  await sleep(900);
  st209 = await dbState();
  check('CR-209 办公项目有内容草稿按项目保存、不新增 session', st209.drafts.p2?.text.includes('办公项目') && st209.sessions.length === 8, JSON.stringify(st209.drafts));
  await page.locator('.ws-sess[data-session="o1"]').click();
  await page.waitForFunction(() => document.querySelector('.ws-shell')?.getAttribute('data-ws-selected') === 'o1', undefined, { timeout: 8000 });
  await sleep(280);
  await page.locator(p2New).click();
  await page.waitForSelector('[data-chat-draft-badge]', { timeout: 8000 });
  await sleep(360);
  check('CR-209 办公项目再次新建恢复草稿正文', await page.locator('.chat-ta').inputValue() === '办公项目的未发送草稿');
  await page.locator('.chat-send').click();
  await page.waitForFunction(() => window.__db.sessions.filter((s) => s.projectId === 'p2').length === 3, undefined, { timeout: 10000 });
  await sleep(550);
  st209 = await dbState();
  const p2Promoted = st209.sessions.find((s) => s.projectId === 'p2' && s.id.startsWith('user-promoted-'));
  const p2Rows = await page.evaluate(() => [...document.querySelectorAll('.ws-proj[data-project="p2"] .ws-sess')].map((r) => r.dataset.session));
  check('CR-209 办公项目首条消息提升为唯一正式会话并排在首位、草稿清除、promote 2 次', Boolean(p2Promoted) && st209.sessions.length === 9 && st209.drafts.p2 === undefined && st209.promote === 2 && p2Rows[0] === p2Promoted.id && await page.locator('.ws-proj[data-project="p2"] .ws-sess.active').getAttribute('data-session') === p2Promoted.id, JSON.stringify({ p2Promoted, p2Rows, drafts: st209.drafts, promote: st209.promote }));
  await shot("08-cr209-work-project-promoted.png");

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

  /* ======================= 四、BUG-069 真实 ChatPanel 历史浮层（慢消息加载与失败回滚） ======================= */
  await fresh("chat");
  await page.waitForSelector('[data-chat-overlay-trigger="history"]', { timeout: 12000 });
  await sleep(500);
  await page.locator('[data-chat-overlay-trigger="history"]').click();
  await page.waitForSelector('.chat-hist-item[data-history-session="s2"]', { timeout: 12000 });
  await sleep(240);
  const overlayBefore = await page.evaluate(() => {
    const row = document.querySelector('.chat-hist-item[data-history-session="s2"]');
    return row ? { dots: row.querySelectorAll('.chat-hist-dot').length, cls: row.querySelector('.chat-hist-dot')?.className || '' } : null;
  });
  await page.evaluate(() => { window.__db.messageDelayMs = 900; });
  const pageCallsBefore = (await dbState()).calls.filter((c) => c === 'chat_sessions_page').length;
  await page.locator('.chat-hist-item[data-history-session="s2"]').click();
  await sleep(120);
  const overlayImmediate = await page.evaluate(() => {
    const row = document.querySelector('.chat-hist-item[data-history-session="s2"]');
    return row ? { dots: row.querySelectorAll('.chat-hist-dot').length } : null;
  });
  await sleep(1050);
  await page.evaluate(() => { window.__db.messageDelayMs = 0; });
  const pageCallsAfter = (await dbState()).calls.filter((c) => c === 'chat_sessions_page').length;
  await page.locator('[data-chat-overlay-trigger="history"]').click();
  await page.waitForSelector('.chat-hist-item[data-history-session="s2"]', { timeout: 12000 });
  await sleep(240);
  const overlayAfterLoad = await page.evaluate(() => {
    const row = document.querySelector('.chat-hist-item[data-history-session="s2"]');
    return row ? { dots: row.querySelectorAll('.chat-hist-dot').length, active: row.classList.contains('active') } : null;
  });
  check('BUG-069 项目 AI 工作台历史浮层（真实 ChatPanel）点击未读 s2 后，消息未加载完成即立即清除圆点且加载后不反弹', overlayBefore && overlayBefore.dots === 1 && overlayImmediate && overlayImmediate.dots === 0 && overlayAfterLoad && overlayAfterLoad.dots === 0 && overlayAfterLoad.active, JSON.stringify({ overlayBefore, overlayImmediate, overlayAfterLoad }));
  check('BUG-069 已读轻量事件不触发 ChatPanel 重拉会话分页列表', pageCallsAfter === pageCallsBefore, JSON.stringify({ pageCallsBefore, pageCallsAfter }));

  // 失败回滚：重新加载，在点击 s2 前注入已读写入失败
  await fresh("chat");
  await page.waitForSelector('[data-chat-overlay-trigger="history"]', { timeout: 12000 });
  await sleep(450);
  await page.locator('[data-chat-overlay-trigger="history"]').click();
  await page.waitForSelector('.chat-hist-item[data-history-session="s2"]', { timeout: 12000 });
  await sleep(240);
  await page.evaluate(() => { window.__db.readFailures['s2'] = true; });
  await page.locator('.chat-hist-item[data-history-session="s2"]').click();
  await sleep(420);
  await page.locator('[data-chat-overlay-trigger="history"]').click();
  await page.waitForSelector('.chat-hist-item[data-history-session="s1"]', { timeout: 12000 });
  await sleep(200);
  await page.locator('.chat-hist-item[data-history-session="s1"]').click();
  await sleep(420);
  await page.locator('[data-chat-overlay-trigger="history"]').click();
  await page.waitForSelector('.chat-hist-item[data-history-session="s2"]', { timeout: 12000 });
  await sleep(240);
  const overlayFail = await page.evaluate(() => {
    const row = document.querySelector('.chat-hist-item[data-history-session="s2"]');
    return row ? { dots: row.querySelectorAll('.chat-hist-dot').length, cls: row.querySelector('.chat-hist-dot')?.className || '', aria: row.querySelector('.chat-hist-dot')?.getAttribute('aria-label') || '' } : null;
  });
  check('BUG-069 真实 ChatPanel 后端已读写入失败时恢复未读点（不假装已读）', overlayFail && overlayFail.dots === 1 && /\bdot-bad\b/.test(overlayFail.cls) && (await dbState()).sessions.find((s) => s.id === 's2').unread === 'failed', JSON.stringify(overlayFail));

  check('全流程 0 未捕获页面错误', errors.length === 0, errors.join(' | '));
  const report = { generatedAt: new Date().toISOString(), passed: checks.length, failed: 0, checks, pageErrors: errors, screenshots: fs.readdirSync(shotDir).filter((f) => f.endsWith(".png")).sort(), limits: ["真实 Tauri/WebView2、真实 SQLite 与旧空白会话迁移执行未验证", "ChatPanel/WorkspaceHome/SessionHistoryList 为隔离组件 + 合成 IPC；ChatPanel 真实挂载，但聊天发送为合成即时受理", "不包含真实用户数据、真实模型调用或网络"] };
  fs.writeFileSync(path.join(root, "docs/Test/cr200-software-results.json"), JSON.stringify(report, null, 2));
  console.log(`\nCR-200/202/BUG-069 software verification: ${checks.length}/${checks.length} passed, 0 failed, pageErrors=${errors.length}`);
  for (const name of checks) console.log(`PASS  ${name}`);
  await browser.close();
  process.exit(0);
} catch (error) {
  console.error("CR-200/202 software verification aborted:", error);
  try { console.error("pageerrors:", errors); console.error("ipc calls:", await page.evaluate(() => window.__db?.calls?.slice(0, 40))); console.error("projects:", await page.evaluate(() => window.__db?.projects?.length)); await shot("99-failure.png"); await browser.close(); } catch { /* ignore */ }
  process.exit(2);
}
