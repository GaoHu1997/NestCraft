// BUG-071 隔离组件验证：真实 ChatPanel / Composer / MessageList + 真实 CSS + 合成 IPC；不代表真实桌面或用户验收。
import fs from "node:fs";
import path from "node:path";
import http from "node:http";
import { createRequire } from "node:module";
import { chromium } from "file:///C:/Users/gaohu/AppData/Local/npm-cache/_npx/e41f203b7505f1fb/node_modules/playwright/index.mjs";

const require = createRequire(import.meta.url);
const esbuild = require("esbuild");
const root = process.cwd();
const outDir = path.resolve("docs/tmp/bug071-software-build");
const shotDir = path.resolve("docs/Test/screenshots/bug071-software");
const resultFile = path.resolve("docs/Test/bug071-software-results.json");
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
  name: "bug071-isolate",
  setup(build) {
    build.onResolve({ filter: /^@tauri-apps\/api\/(core|event|app|window)$/ }, (args) => ({ path: args.path, namespace: "bug071-tauri" }));
    build.onLoad({ filter: /.*/, namespace: "bug071-tauri" }, (args) => ({ contents: stubs[args.path], loader: "js", resolveDir: root }));
    build.onResolve({ filter: /\?url$/ }, (args) => ({ path: args.path, namespace: "bug071-url" }));
    build.onLoad({ filter: /.*/, namespace: "bug071-url" }, () => ({ contents: "export default '';", loader: "js" }));
  },
};
await esbuild.build({
  entryPoints: [path.resolve(root, "scripts/cr210-harness/harness.tsx")],
  bundle: true, outdir: outDir, format: "esm", jsx: "automatic", splitting: true,
  loader: { ".css": "css", ".woff": "file", ".woff2": "file", ".ttf": "file", ".svg": "file", ".png": "file" },
  assetNames: "[name]", plugins: [plugin], define: { "process.env.NODE_ENV": "\"development\"" },
  alias: { "@": path.resolve(root, "src") }, logLevel: "warning",
});
fs.writeFileSync(path.join(outDir, "index.html"), `<!doctype html><html data-theme="light"><head><meta charset="utf-8"><title>BUG-071 软件隔离验证</title><link rel="stylesheet" href="harness.css"><link rel="stylesheet" href="fixture.css"></head><body><div id="root"></div><script type="module" src="harness.js"></script></body></html>`, "utf8");
fs.writeFileSync(path.join(outDir, "fixture.css"), `html, body, #root { height: 100%; margin: 0; overflow: hidden; }
body { background: var(--bg); color: var(--ink); font: 13px/1.5 var(--font); }
`, "utf8");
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
    res.setHeader("content-type", mime[path.extname(file)] || "text/html");
    res.end(fs.readFileSync(file));
  } catch { res.statusCode = 404; res.end("nf"); }
});
await new Promise((resolve) => server.listen(0, "127.0.0.1", resolve));
const base = `http://127.0.0.1:${server.address().port}/`;
const browser = await chromium.launch({ executablePath: "C:/Program Files (x86)/Microsoft/Edge/Application/msedge.exe", headless: true, ignoreDefaultArgs: ["--hide-scrollbars"] });
const page = await browser.newPage({ viewport: { width: 1440, height: 900 }, deviceScaleFactor: 1 });
const errors = [];
const checks = [];
const shots = [];
page.on("pageerror", (e) => errors.push("pageerror: " + String(e)));
page.on("console", (m) => { if (m.type() === "error") errors.push("console: " + m.text()); });
await page.addInitScript({ path: path.resolve(root, "scripts/bug071-harness/mock-ipc.js") });

const sleep = (ms) => page.waitForTimeout(ms);
const check = (name, ok, detail = "") => { if (!ok) throw new Error("FAIL: " + name + (detail ? " | " + detail : "")); checks.push(name); };
const shot = async (name) => { await sleep(80); await page.screenshot({ path: path.join(shotDir, name) }); shots.push(name); };
const fresh = async (mode = "workspace", extra = "", w = 1440, h = 900) => {
  await page.setViewportSize({ width: w, height: h });
  await page.goto(base + "?mode=" + mode + extra, { waitUntil: "load" });
  await page.waitForSelector(mode === "workbench" ? ".wb-history" : ".ws-shell", { timeout: 20000 });
  await sleep(420);
};
const set = (value) => page.evaluate((value) => {
  const c = window.__bug071;
  if (value.mode) c.mode = value.mode;
  if (value.delay) Object.assign(c.delay, value.delay);
  if (value.fail) Object.assign(c.fail, value.fail);
  if (value.reset) { c.delay = { draftSave: 0, promote: 0, status: 0, stats: 0, getSession: 0, send: 0, afterFirst: 10, abort: 20 }; c.mode = "normal"; }
}, value);
const newDraft = async (project = "p1") => {
  await page.locator(`.ws-proj[data-project="${project}"] [data-act="new-session"]`).click();
  await page.waitForSelector("[data-chat-welcome]", { timeout: 8000 });
  await sleep(80);
};
const state = () => page.evaluate(() => ({
  welcome: !!document.querySelector("[data-chat-welcome]"),
  bubbles: [...document.querySelectorAll(".chat-bubble-user")].map(el => el.textContent),
  working: [...document.querySelectorAll(".first-status")].map(el => el.innerText),
  stop: !!document.querySelector('.chat-send[aria-label="停止"]'),
  send: !!document.querySelector('.chat-send[aria-label="发送"]'),
  input: document.querySelector(".chat-ta")?.value ?? "",
  feedback: [...document.querySelectorAll(".first-draft-feedback")].map(el => el.innerText),
  labels: [...document.querySelectorAll(".chat-process-label")].map(el => el.textContent),
  text: document.querySelector(".chat-msgs")?.innerText || "",
  active: document.querySelector(".chat-hist-item.active")?.getAttribute("data-history-session") || "",
  selected: document.querySelector("[data-ws-selected]")?.getAttribute("data-ws-selected") || "",
  sessions: window.__db.sessions.map(s => ({ id: s.id, projectId: s.projectId, messages: s.messageCount, running: s.running, draft: s.draft })),
  calls: window.__bug071.calls.map(x => x.cmd),
  promoteCalls: window.__db.promoteCalls.length,
  runtime: window.__bug071.pending.size,
  drafts: JSON.parse(JSON.stringify(window.__db.projectDrafts)),
}));
const clickSendAndSample = async (expectedText) => page.evaluate(async (expectedText) => {
  const clickedAt = performance.now();
  const button = document.querySelector(".chat-send");
  if (!button || button.disabled) throw new Error("send unavailable");
  button.click();
  await new Promise(r => requestAnimationFrame(r));
  return {
    ms: Math.round(performance.now() - clickedAt),
    welcome: !document.querySelector("[data-chat-welcome]"),
    bubbles: [...document.querySelectorAll(".chat-bubble-user")].map(el => el.textContent),
    working: [...document.querySelectorAll(".first-status")].map(el => el.innerText),
    stop: !!document.querySelector('.chat-send[aria-label="停止"]'),
    input: document.querySelector(".chat-ta")?.value ?? "",
    expected: expectedText,
    sessions: window.__db.sessions.length,
    promoteCalls: window.__db.promoteCalls.length,
    assistants: document.querySelectorAll(".chat-msg.assistant").length,
  };
}, expectedText);

try {
  /* 1. 慢草稿保存 + 慢模型响应：首帧、正式接管、首段、结算、冻结 */
  await fresh();
  await newDraft();
  await page.evaluate(() => window.__cr210.seedDraftExtras());
  await page.locator(".chat-ta").fill("请立即显示这条首发消息，再等待模型回答。");
  await set({ delays: undefined, delay: { draftSave: 1800, promote: 300, getSession: 250, status: 250, stats: 250, send: 4000, afterFirst: 1200, abort: 80 } });
  const first = await clickSendAndSample("请立即显示这条首发消息，再等待模型回答。");
  check("01 首帧：清输入并显示原文、唯一工作中0秒准备发送、停止键、无成功提醒/假回复，尚未建正式会话",
    first.welcome && first.bubbles.length === 1 && first.bubbles[0].includes("请立即显示这条首发消息") && first.input === "" && first.working.length === 1 && first.working[0].includes("工作中 0 秒") && first.working[0].includes("准备发送") && first.stop && first.sessions === 8 && first.promoteCalls === 0 && first.assistants === 0 && first.ms < 700,
    JSON.stringify(first));
  shots.push("01-first-frame-light.png"); await page.screenshot({ path: path.join(shotDir, "01-first-frame-light.png") });
  await page.waitForFunction(() => document.querySelector(".first-status [role=status]")?.textContent === "等待模型响应", undefined, { timeout: 15000 });
  const waiting = await state();
  const waitingAt = Date.now();
  check("02 写入确认后原位转正式：仍在唯一工作中，显示等待模型响应，无提前回复", waiting.bubbles.length === 1 && waiting.working.length === 1 && waiting.working[0].includes("等待模型响应") && waiting.sessions.length === 9 && !waiting.text.includes("合成回复第一段"), JSON.stringify(waiting));
  await page.waitForTimeout(650);
  const waitingLater = await state();
  const waitSeconds = Number(/(\d+)\s*秒/.exec(waitingLater.working[0])?.[1]);
  const expectedWait = Math.floor((Date.now() - waitingAt) / 1000);
  check("03 本地等待期间计时不归零且继续前进", Number.isFinite(waitSeconds) && waitSeconds >= expectedWait && waitingLater.sessions.length === 9,
    JSON.stringify({ before: waiting.working, after: waitingLater.working, expectedWait }));
  shots.push("02-model-wait-light.png"); await page.screenshot({ path: path.join(shotDir, "02-model-wait-light.png") });
  await page.waitForFunction(() => (document.querySelector(".chat-msgs")?.innerText || "").includes("合成回复第一段"), undefined, { timeout: 10000 });
  const streaming = await state();
  const streamSec = Number(/(\d+)\s*秒/.exec(streaming.working[0])?.[1]);
  check("04 首段出现时工作行仍在且秒数覆盖本地等待与连接，计时刻度单向递增", streaming.working.length === 1 && streaming.working[0].includes("正在回复") && Number.isFinite(streamSec) && streamSec >= 6 && streamSec > waitSeconds, JSON.stringify(streaming.working));
  shots.push("03-first-reply-light.png"); await page.screenshot({ path: path.join(shotDir, "03-first-reply-light.png") });
  await page.waitForSelector(".first-status", { state: "detached", timeout: 10000 });
  await page.waitForFunction(() => (document.querySelector(".chat-msgs")?.innerText || "").includes("合成回复第一段") && [...document.querySelectorAll(".chat-process-label")].some(el => el.textContent?.startsWith("已工作")), undefined, { timeout: 5000 });
  const done = await state();
  check("05 完成：唯一用户消息与答复、计时收起并冻结为已工作，无运行计时段", done.bubbles.length === 1 && done.working.length === 0 && done.text.includes("合成回复第一段") && done.labels.some(l => /^已工作\s*(?:\d+\s*秒|不到 1 秒)$/.test(l)) && done.sessions.find(s => s.id.startsWith("user-promoted-"))?.messages === 2, JSON.stringify({ bubbles: done.bubbles, labels: done.labels, sessions: done.sessions }));
  const frozen = done.labels.find(l => l.startsWith("已工作"));
  await page.waitForTimeout(1250);
  const afterWait = await state();
  check("06 结束后等待不再走表或重生工作行", afterWait.working.length === 0 && afterWait.labels.find(l => l.startsWith("已工作")) === frozen, JSON.stringify(afterWait.labels));
  shots.push("04-completed-light.png"); await page.screenshot({ path: path.join(shotDir, "04-completed-light.png") });

  /* 2. 写入前拒绝：黑盒验证未写回滚 + 保新输入 + 取回原稿 */
  await fresh("workspace", "&theme=dark", 390, 844);
  await newDraft("default");
  await page.locator(".chat-ta").fill("保存并回显这段原文");
  await set({ mode: "reject", delay: { draftSave: 550, promote: 100, send: 700, status: 0, stats: 0, getSession: 0 } });
  const rejectedFirst = await clickSendAndSample("保存并回显这段原文");
  check("07 默认项目窄屏深色同样立即显示首发和停止键", rejectedFirst.welcome && rejectedFirst.bubbles.length === 1 && rejectedFirst.working.length === 1 && rejectedFirst.stop, JSON.stringify(rejectedFirst));
  shots.push("05-first-frame-dark-390.png"); await page.screenshot({ path: path.join(shotDir, "05-first-frame-dark-390.png") });
  await page.locator(".chat-ta").fill("失败后继续编辑的新内容");
  await page.waitForFunction(() => [...document.querySelectorAll(".first-draft-feedback")].some(el => el.textContent.includes("发送失败")), undefined, { timeout: 8000 });
  await page.waitForFunction(() => window.__db.projectDrafts.default?.text === "失败后继续编辑的新内容", undefined, { timeout: 5000 });
  const rejected = await state();
  check("08 确认未写入：撤回预显、无空会话、不覆盖新输入、原稿可按条件恢复", rejected.welcome && rejected.bubbles.length === 0 && rejected.working.length === 0 && rejected.input === "失败后继续编辑的新内容" && rejected.feedback.some(t => t.includes("消息未写入")) && rejected.sessions.length === 8 && !rejected.sessions.some(s => s.id.startsWith("user-promoted-")) && rejected.calls.includes("chat_session_delete") && await page.locator(".first-draft-feedback button").isDisabled(), JSON.stringify(rejected));
  shots.push("06-rejected-new-input-dark-390.png"); await page.screenshot({ path: path.join(shotDir, "06-rejected-new-input-dark-390.png") });
  await page.locator(".chat-ta").fill("");
  await page.locator(".first-draft-feedback button").click();
  check("09 用户清空新输入后可恢复首发原稿", await page.locator(".chat-ta").inputValue() === "保存并回显这段原文");

  /* 3. 停止：派发前撤回；已写入后保留消息和终态、冻结计时 */
  await fresh();
  await newDraft();
  await page.locator(".chat-ta").fill("派发前停止应回到草稿");
  await set({ delay: { draftSave: 900, promote: 0, status: 0, stats: 0, getSession: 0, send: 2000, afterFirst: 50 } });
  await page.locator(".chat-send").click();
  await page.waitForSelector(".first-status");
  await page.locator('.chat-send[aria-label="停止"]').click();
  await page.waitForFunction(() => document.querySelector(".chat-ta")?.value === "派发前停止应回到草稿", undefined, { timeout: 3000 });
  await sleep(1250);
  const stoppedDraft = await state();
  check("10 派发前确认停止：撤预显、原稿复原、无新会话/发送/提升", stoppedDraft.welcome && stoppedDraft.bubbles.length === 0 && stoppedDraft.feedback.some(t => t.includes("消息未发送")) && stoppedDraft.sessions.length === 8 && stoppedDraft.promoteCalls === 0 && !stoppedDraft.calls.includes("chat_send"), JSON.stringify(stoppedDraft));
  shots.push("07-stopped-before-write-light.png"); await page.screenshot({ path: path.join(shotDir, "07-stopped-before-write-light.png") });
  await set({ reset: true });
  await set({ delay: { draftSave: 40, promote: 50, getSession: 30, status: 30, stats: 30, send: 4000, afterFirst: 1000, abort: 80 } });
  await page.locator(".chat-send").click();
  await page.waitForFunction(() => document.querySelector(".first-status [role=status]")?.textContent === "等待模型响应", undefined, { timeout: 3000 });
  await page.waitForFunction(() => window.__bug071.pending.size === 1);
  await sleep(350);
  check("11 已写入等待模型时点击停止前仍是工作中", await page.locator('.chat-send[aria-label="停止"]').isEnabled());
  await page.locator('.chat-send[aria-label="停止"]').click();
  await page.waitForSelector(".first-status", { state: "detached", timeout: 5000 });
  const stopped = await state();
  check("12 已写入后停止：保留唯一用户消息与真实终态，计时收起，无虚构回复", stopped.bubbles.length === 1 && stopped.working.length === 0 && stopped.text.includes("发送已停止") && !stopped.text.includes("合成回复第一段") && stopped.labels.some(l => /^已工作\s*(?:\d+\s*秒|不到 1 秒)$/.test(l)) && stopped.runtime === 0, JSON.stringify({ bubbles: stopped.bubbles, labels: stopped.labels, text: stopped.text, runtime: stopped.runtime }));
  const stoppedLabel = stopped.labels.find(l => l.startsWith("已工作"));
  await page.waitForTimeout(1200);
  const stoppedAgain = await state();
  check("13 停止终态不因迟到等待复活", stoppedAgain.working.length === 0 && stoppedAgain.bubbles.length === 1 && stoppedAgain.labels.find(l => l.startsWith("已工作")) === stoppedLabel, JSON.stringify(stoppedAgain.labels));
  shots.push("08-stopped-after-write-light.png"); await page.screenshot({ path: path.join(shotDir, "08-stopped-after-write-light.png") });

  /* 4. 已写入后的模型失败：保留用户消息，使用既有失败样式，耗时继续有效且冻结 */
  await fresh("workspace", "&theme=dark", 1100, 700);
  await newDraft();
  await page.locator(".chat-ta").fill("验证模型连接中断仍保留已经发送的消息");
  await set({ mode: "model-error", delay: { draftSave: 200, promote: 100, getSession: 80, status: 30, stats: 30, send: 1500, afterFirst: 0 } });
  await page.locator(".chat-send").click();
  await page.waitForSelector(".first-status");
  await page.waitForSelector(".first-status", { state: "detached", timeout: 7000 });
  const failed = await state();
  check("14 已写入模型失败：保留用户记录，显示既有失败反馈，收起并冻结工作时间且不伪造回复", failed.bubbles.length === 1 && failed.working.length === 0 && failed.text.includes("模型连接中断") && !failed.text.includes("合成回复第一段") && failed.labels.some(l => /^已工作\s*(?:\d+\s*秒|不到 1 秒)$/.test(l)) && finishedSession(failed, 1), JSON.stringify({ bubbles: failed.bubbles, labels: failed.labels, text: failed.text, sessions: failed.sessions }));
  const failLabel = failed.labels.find(l => l.startsWith("已工作"));
  await sleep(1100);
  const failedAgain = await state();
  check("15 模型失败终态稳定不走表", failedAgain.working.length === 0 && failedAgain.labels.find(l => l.startsWith("已工作")) === failLabel);
  shots.push("09-model-error-dark-1100.png"); await page.screenshot({ path: path.join(shotDir, "09-model-error-dark-1100.png") });

  /* 5. 项目 AI 工作台：双击不双发/误停、切到旧会话不被接管抢回、切回接续 */
  await fresh("workbench", "&theme=dark", 1100, 700);
  await page.locator('.wb-history .chat-iconbtn[aria-label="新会话"]').click();
  await page.waitForSelector('.wb-history [data-history-draft="true"]');
  await page.locator(".chat-ta").fill("工作台首发检查并保持原会话");
  await set({ delay: { draftSave: 650, promote: 160, getSession: 100, status: 90, stats: 90, send: 1000, afterFirst: 350 } });
  await page.locator(".chat-send").dblclick();
  await page.waitForSelector(".first-status");
  const wbFirst = await state();
  check("16 双击发送只产生一条用户消息，不把第二次点击误当停止", wbFirst.bubbles.length === 1 && wbFirst.working.length === 1 && wbFirst.stop && wbFirst.runtime === 0, JSON.stringify(wbFirst));
  await page.waitForFunction(() => window.__bug071.pending.size === 1, undefined, { timeout: 4000 });
  shots.push("10-workbench-pending-dark-1100.png"); await page.screenshot({ path: path.join(shotDir, "10-workbench-pending-dark-1100.png") });
  await page.locator('.chat-hist-item[data-history-session="s1"]').click();
  await page.waitForFunction(() => document.querySelector(".chat-hist-item.active")?.getAttribute("data-history-session") === "s1", undefined, { timeout: 2000 });
  const created = await page.evaluate(() => window.__db.sessions.find(s => s.id.startsWith("user-promoted-"))?.id);
  check("17 后台首发期间切到旧会话：预显/计时不串入当前会话", await page.evaluate(() => !(document.querySelector(".chat-msgs")?.innerText || "").includes("工作台首发检查并保持原会话") && !document.querySelector(".first-status")), created);
  await page.waitForFunction((id) => window.__db.sessions.some(s => s.id === id && !s.running && s.messageCount === 2), created, { timeout: 8000 });
  await sleep(250);
  const otherView = await state();
  check("18 原首条在后台被受理完成也不抢回视图，旧会话保持选中", otherView.active === "s1" && await page.locator(`.chat-hist-item[data-history-session="${created}"]`).count() === 1, JSON.stringify({ active: otherView.active, created }));
  await page.locator(`.chat-hist-item[data-history-session="${created}"]`).click();
  await page.waitForFunction((id) => document.querySelector(".chat-hist-item.active")?.getAttribute("data-history-session") === id, created, { timeout: 3000 });
  await page.waitForSelector(".first-status", { state: "detached", timeout: 8000 });
  const wbDone = await state();
  check("19 切回后台会话：唯一用户消息、答复与冻结计时接回，不重复发送", wbDone.bubbles.length === 1 && wbDone.working.length === 0 && wbDone.text.includes("合成回复第一段") && wbDone.labels.some(l => /^已工作\s*(?:\d+\s*秒|不到 1 秒)$/.test(l)) && wbDone.calls.filter(c => c === "chat_send").length === 1, JSON.stringify({ labels: wbDone.labels, sessions: wbDone.sessions }));
  shots.push("11-workbench-completed-dark-1100.png"); await page.screenshot({ path: path.join(shotDir, "11-workbench-completed-dark-1100.png") });

  /* 6. 写入回执丢失：核对到已持久化记录则接管并终止；查询失败才标未知且不删不重发 */
  await fresh();
  await newDraft();
  await page.locator(".chat-ta").fill("写入后回执丢失不能删会话");
  await set({ mode: "write-then-throw", delay: { draftSave: 50, promote: 40, getSession: 20, status: 20, stats: 20, send: 250, afterFirst: 0 } });
  await page.locator(".chat-send").click();
  await page.locator(".first-status").waitFor({ timeout: 3000 });
  await page.waitForSelector(".first-status", { state: "detached", timeout: 5000 });
  const recovered = await state();
  check("20 已写入但回执丢失：核对到用户消息后保留正式记录、显示真实中断、结束计时，不删除不重发", recovered.bubbles.length === 1 && recovered.working.length === 0 && recovered.labels.some(l => /^已工作\s*(?:\d+\s*秒|不到 1 秒)$/.test(l)) && recovered.text.includes("写入回执丢失") && recovered.sessions.length === 9 && recovered.sessions.some(s => s.id.startsWith("user-promoted-") && s.messages === 1) && !recovered.calls.includes("chat_session_delete") && recovered.calls.filter(c => c === "chat_send").length === 1, JSON.stringify(recovered));
  shots.push("12-recovered-write-light.png"); await page.screenshot({ path: path.join(shotDir, "12-recovered-write-light.png") });
  await sleep(1050);
  const recoveredAgain = await state();
  check("20b 核对后的失败终态冻结且不迟到重发", recoveredAgain.working.length === 0 && recoveredAgain.bubbles.length === 1 && recoveredAgain.labels.find(l => l.startsWith("已工作")) === recovered.labels.find(l => l.startsWith("已工作")) && recoveredAgain.calls.filter(c => c === "chat_send").length === 1);

  await fresh();
  await newDraft();
  await page.locator(".chat-ta").fill("查询异常时不得把记录当空会话");
  await set({ mode: "reject", fail: { messages: true }, delay: { draftSave: 50, promote: 40, getSession: 20, status: 20, stats: 20, send: 250, afterFirst: 0 } });
  await page.locator(".chat-send").click();
  await page.locator(".first-status").waitFor({ timeout: 3000 });
  await page.waitForFunction(() => [...document.querySelectorAll(".first-draft-feedback")].some(el => el.textContent.includes("发送状态待核对")), undefined, { timeout: 5000 });
  const unknown = await state();
  check("20c 查询异常无法核对写入：保留会话和用户预显，不删除、不重发，明确待核对", unknown.bubbles.length === 1 && unknown.working.length === 1 && unknown.sessions.length === 9 && unknown.sessions.some(s => s.id.startsWith("user-promoted-") && s.messages === 0) && !unknown.calls.includes("chat_session_delete") && unknown.calls.filter(c => c === "chat_send").length === 1 && unknown.feedback.some(t => t.includes("未删除或重发")), JSON.stringify(unknown));

  /* 7. 原生滚动按需显示：首发进行中计时不抢滚动，输入选区不丢失 */
  await fresh();
  await newDraft();
  const longText = Array.from({ length: 40 }, (_, i) => `第 ${i + 1} 行长消息用于验证首发期间的原生滚动和计时隔离。`).join("\n");
  await page.locator(".chat-ta").fill(longText);
  await set({ delay: { draftSave: 50, promote: 80, getSession: 40, status: 40, stats: 40, send: 6500, afterFirst: 500 } });
  await page.locator(".chat-send").click();
  await page.waitForFunction(() => document.querySelector(".first-status [role=status]")?.textContent === "等待模型响应", undefined, { timeout: 5000 });
  const scrollMetric = () => page.evaluate(() => {
    const m = document.querySelector(".chat-msgs");
    const ta = document.querySelector(".chat-ta");
    return { mOver: m.scrollHeight - m.clientHeight, mTop: m.scrollTop, mActive: m.classList.contains("scrollbar-active"), mWidth: Math.round(m.getBoundingClientRect().width), taOver: ta.scrollHeight - ta.clientHeight, taTop: ta.scrollTop, taActive: ta.classList.contains("scrollbar-active"), taWidth: Math.round(ta.getBoundingClientRect().width), ta: ta.value, start: ta.selectionStart, end: ta.selectionEnd, focus: document.activeElement === ta };
  });
  await sleep(950);
  const initialReady = await scrollMetric();
  const scrollInitial = await scrollMetric();
  check("21 UI-SCROLL-001 初始：自动定位完成后首条长消息可滚动但滑块隐藏", scrollInitial.mOver > 80 && scrollInitial.mTop > 0 && !scrollInitial.mActive && !initialReady.mActive && await page.locator(".first-status").isVisible(), JSON.stringify(scrollInitial));
  const mBox = await page.locator(".chat-msgs").boundingBox();
  await page.mouse.move(mBox.x + mBox.width / 2, mBox.y + mBox.height / 2);
  await page.mouse.wheel(0, -320);
  await sleep(110);
  const scrollDuring = await scrollMetric();
  check("22 首发等待期间实际滚动：消息区显现并保持宽度，计时仍工作中", scrollDuring.mActive && scrollDuring.mTop > 0 && scrollDuring.mTop < scrollInitial.mTop && scrollDuring.mWidth === scrollInitial.mWidth && scrollDuring.mOver > 80 && await page.locator(".first-status").isVisible(), JSON.stringify(scrollDuring));
  shots.push("13-scroll-active-light.png"); await page.screenshot({ path: path.join(shotDir, "13-scroll-active-light.png") });
  await sleep(380);
  await page.mouse.wheel(0, -120);
  await sleep(360);
  const scrollContinued = await scrollMetric();
  check("23 连续滚动续期保持可见", scrollContinued.mActive && scrollContinued.mTop !== scrollDuring.mTop, JSON.stringify(scrollContinued));
  await sleep(780);
  const scrollHidden = await scrollMetric();
  check("24 停止滚动超过700ms后隐藏，计时走表未重置滚动位置", !scrollHidden.mActive && scrollHidden.mTop === scrollContinued.mTop && await page.locator(".first-status").isVisible(), JSON.stringify({ before: scrollContinued.mTop, after: scrollHidden.mTop, active: scrollHidden.mActive }));
  await page.locator(".chat-ta").fill(Array.from({ length: 18 }, (_, i) => `待发送草稿第 ${i + 1} 行，用于验证输入区滚动与选区保持。`).join("\n"));
  await page.locator(".chat-ta").evaluate((el) => { el.focus(); el.setSelectionRange(8, 24); });
  await sleep(850);
  const taBox = await page.locator(".chat-ta").boundingBox();
  const taBefore = await scrollMetric();
  await page.mouse.move(taBox.x + taBox.width / 2, taBox.y + taBox.height / 2);
  await page.mouse.wheel(0, -100);
  await sleep(110);
  const taScrolled = await scrollMetric();
  check("25 首发期间新输入可真实滚动且光标/选区/焦点保留、消息区不被唤醒", taScrolled.taOver > 40 && taScrolled.taActive && taScrolled.taTop < taBefore.taTop && !taScrolled.mActive && taScrolled.taWidth === scrollInitial.taWidth && taScrolled.start === 8 && taScrolled.end === 24 && taScrolled.focus, JSON.stringify({ before: taBefore.taTop, ...taScrolled }));
  shots.push("14-input-scroll-active-light.png"); await page.screenshot({ path: path.join(shotDir, "14-input-scroll-active-light.png") });
  await sleep(830);
  const taHidden = await scrollMetric();
  check("26 输入区停止滚动后隐藏，选区仍在且计时继续推进", !taHidden.taActive && taHidden.start === 8 && taHidden.end === 24 && !!taHidden.ta && await page.locator(".first-status").innerText().then(t => /\d+\s*秒/.test(t)));
  const pendingDraft = await page.locator(".chat-ta").inputValue();
  await page.waitForFunction(() => window.__bug071.pending.size === 0, undefined, { timeout: 12000 });
  await page.waitForSelector(".first-status", { state: "detached", timeout: 5000 });
  await page.waitForFunction(() => [...window.__db.sessions].some(s => s.id.startsWith("user-promoted-") && s.draft === document.querySelector(".chat-ta")?.value), undefined, { timeout: 5000 });
  const migratedDraft = await state();
  check("27 等待期间的新输入在正式接管后迁入会话草稿，不丢失也不被旧快照覆盖", migratedDraft.input === pendingDraft && pendingDraft.includes("待发送草稿第 18 行") && migratedDraft.bubbles.length === 1 && migratedDraft.calls.filter(c => c === "chat_send").length === 1 && migratedDraft.sessions.find(s => s.id.startsWith("user-promoted-"))?.draft === pendingDraft, JSON.stringify({ bubbles: migratedDraft.bubbles.length, draftSaved: migratedDraft.sessions.find(s => s.id.startsWith("user-promoted-"))?.draft === pendingDraft }));
  check("全流程 0 页面异常与 0 控制台错误", errors.length === 0, errors.join(" | "));
  const report = {
    generatedAt: new Date().toISOString(), featureId: "FEAT-010", bugId: "BUG-071", designVersion: "UI-CR210-v1.2",
    passed: checks.length, failed: 0, checks, pageErrors: errors, screenshots: shots,
    limits: ["合成 IPC 挂起来源为隔离夹具，不是线上测时或真实模型延迟归因", "真实 Tauri/WebView2、真实 SQLite/模型、仅图片/IME、并发多窗口未执行", "同条件设计/软件截图需人工对照，脚本通过不等于全场景视觉验收"],
  };
  fs.writeFileSync(resultFile, JSON.stringify(report, null, 2));
  console.log(`BUG-071 software verification: ${checks.length}/${checks.length} passed, 0 failed, pageErrors=0`);
  for (const name of checks) console.log("PASS  " + name);
} catch (err) {
  console.error("BUG-071 software verification aborted:", err);
  try { await page.screenshot({ path: path.join(shotDir, "99-failure.png") }); } catch {}
  console.error("state:", JSON.stringify(await state().catch(() => ({}))).slice(0, 3500));
  fs.writeFileSync(resultFile, JSON.stringify({ generatedAt: new Date().toISOString(), featureId: "FEAT-010", bugId: "BUG-071", designVersion: "UI-CR210-v1.2", passed: checks.length, failed: 1, checks, error: String(err), pageErrors: errors, screenshots: shots, limits: ["未完成全部计划检查；不视为验证通过", "仅隔离合成 IPC，不代表真实桌面/DB/模型或用户验收"] }, null, 2));
  process.exitCode = 2;
} finally {
  try { await page.close(); } catch {}
  try { await browser.close(); } catch {}
  server.close();
}
function finishedSession(s, count) { return s.sessions.some((row) => row.id.startsWith("user-promoted-") && row.messages === count); }
