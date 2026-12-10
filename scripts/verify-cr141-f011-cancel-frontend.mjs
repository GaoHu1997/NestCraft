// FEAT-011：正式 ChatPanel 的取消事实接线与历史重开；只扩展合成 IPC，不修改原夹具。
import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { mkdir, readFile, writeFile } from "node:fs/promises";
import { extname, join, resolve } from "node:path";
import { setTimeout as delay } from "node:timers/promises";
import { build } from "esbuild";

const { chromium } = await import(process.env.CR141_PLAYWRIGHT_MODULE ?? "file:///C:/Users/gaohu/AppData/Local/npm-cache/_npx/e41f203b7505f1fb/node_modules/playwright/index.mjs");
const output = resolve(process.env.CR141_F011_CANCEL_OUTPUT ?? "docs/Test/cr141-f011-cancel/frontend");
await mkdir(output, { recursive: true });
let harness = await readFile("scripts/cr141-f011-harness.tsx", "utf8");
const patches = [
  ['type Approval = Request & { status: Settled["status"] | "pending"; createdAt: number };', 'type Approval = Request & { status: Settled["status"] | "pending"; createdAt: number; detail?: string; serverStatus?: string; executed?: boolean | null; cancelReason?: string };'],
  ['approvalSource: row.source }),', 'approvalSource: row.source, approvalDetail: row.detail, approvalServerStatus: row.serverStatus, approvalExecuted: row.executed, approvalCancelReason: row.cancelReason }),'],
  ['  request, settle, emit, finish,', `  request, settle, emit, finish,
  facts: (requestId: string, event: Partial<Settled>, sid = mainId) => {
    const row = [...approvals.values()].find(row => row.requestId === requestId && row.sessionId === sid);
    if (!row) throw Error("合成请求不存在");
    const { source: _source, ...facts } = event;
    Object.assign(row, facts);
    emit(sid, { ...row, ...event, type: "approvalSettled" });
  },
  rawSettle: (requestId: string, event: Partial<Settled>, sid = mainId) => {
    const row = [...approvals.values()].find(row => row.requestId === requestId && row.sessionId === sid);
    if (!row) throw Error("合成请求不存在");
    emit(sid, { ...row, ...event, type: "approvalSettled" });
  },`],
];
for (const [before, after] of patches) {
  assert.equal(harness.split(before).length, 2, `合成宿主位置不是唯一：${before}`);
  harness = harness.replace(before, after);
}
const bundle = await build({ entryPoints: ["cr141-f011-cancel-fixture"], alias: { "@": resolve("src") }, bundle: true, write: false,
  outdir: "docs/tmp/cr141-f011-cancel-bundle", format: "esm", platform: "browser", target: "chrome105", jsx: "automatic", logLevel: "warning",
  plugins: [{ name: "cancel-facts-fixture", setup(builder) {
    builder.onResolve({ filter: /^cr141-f011-cancel-fixture$/ }, () => ({ path: "cancel-fixture", namespace: "cancel-fixture" }));
    builder.onLoad({ filter: /.*/, namespace: "cancel-fixture" }, () => ({ contents: harness, loader: "tsx", resolveDir: resolve("scripts") }));
  } }],
});
const types = { ".js": "text/javascript", ".css": "text/css", ".html": "text/html" };
const assets = new Map(bundle.outputFiles.map(file => [`/fixture${extname(file.path)}`, { body: Buffer.from(file.contents), contentType: types[extname(file.path)] }]));
assets.set("/app", { body: '<!doctype html><html><head><meta charset="utf-8"><link rel="icon" href="data:,"><link rel="stylesheet" href="/fixture.css"></head><body><div id="root"></div><script type="module" src="/fixture.js"></script></body></html>', contentType: types[".html"] });
const browser = await chromium.launch({ executablePath: process.env.CR141_CHROME_PATH ?? "C:/Program Files/Google/Chrome/Application/chrome.exe", headless: true, ignoreDefaultArgs: ["--hide-scrollbars"] });
const results = [], errors = [], screenshots = [];
const files = ["src/modules/chat/ChatPanel.tsx", "src/modules/chat/MessageList.tsx", "src/modules/chat/chatApprovals.ts", "src/api/index.ts", "src-tauri/src/commands/chat_approval_history.rs"];
const hashes = async () => Object.fromEntries(await Promise.all(files.map(async file => [file, createHash("sha256").update(await readFile(file)).digest("hex")])));
const initialHashes = await hashes();
try {
  for (const [width, height, theme] of [[1440, 900, "light"], [390, 844, "dark"]]) {
    const page = await browser.newPage({ viewport: { width, height }, deviceScaleFactor: 1 });
    page.setDefaultTimeout(10000);
    page.on("pageerror", error => errors.push({ width, theme, message: error.message }));
    await page.route("**/*", route => {
      const url = new URL(route.request().url());
      const asset = url.origin === "http://f011-cancel.test" ? assets.get(url.pathname) : null;
      return asset ? route.fulfill(asset) : route.abort();
    });
    const call = (method, ...values) => page.evaluate(([method, values]) => window.__cr141F011[method](...values), [method, values]);
    const draft = page.locator("textarea.chat-ta");
    const receipt = id => page.locator(`[data-approval-receipt="${id}"]`);
    const check = async (name, run) => {
      try { await run(); results.push({ width, height, theme, name, passed: true }); }
      catch (error) { results.push({ width, height, theme, name, passed: false, error: error.message }); await page.screenshot({ path: join(output, `${width}-${theme}-failure-${results.length}.png`) }); }
    };
    const boot = async () => {
      await page.goto("http://f011-cancel.test/app", { waitUntil: "domcontentloaded" });
      await page.waitForFunction(() => window.__cr141F011?.controller()?.currentId === window.__cr141F011?.mainId);
      await page.evaluate(theme => document.documentElement.dataset.theme = theme, theme);
      await draft.fill("检查服务器 Docker 状态。"); await page.getByRole("button", { name: "发送", exact: true }).click();
      await page.waitForFunction(() => window.__cr141F011.state().busy.length === 1 && document.querySelector("textarea.chat-ta").value === "");
      await draft.fill("保留尚未发送的草稿与反向选区");
      await draft.evaluate(input => { window.__cancelInput = input; input.focus(); input.setSelectionRange(2, 8, "backward"); });
    };
    const ask = id => call("request", id, { source: "server", agentId: null, generation: null, toolName: "ssh_exec", toolTitle: "服务器命令审批", inputJson: '{"command":"docker ps"}' });
    const settleFacts = (id, dispatched) => call("facts", id, { source: "server", status: dispatched ? "ended" : "cancelled", serverStatus: dispatched ? "executing" : "cancelled", executed: dispatched ? null : false, cancelReason: "cli-connection-lost", detail: dispatched ? "CLI 工具连接已断开，已停止等待。原命令已派发，请核对其执行结果。请勿重放该请求。" : "CLI 工具连接已断开，原服务器命令未执行。" });
    await check("服务器未派发取消保留草稿并显示原命令未执行", async () => {
      await boot(); await ask("cancelled"); await page.locator(".chat-composer-approval").waitFor(); await settleFacts("cancelled", false);
      await receipt("cancelled").waitFor(); assert.match(await receipt("cancelled").locator("summary").innerText(), /请求已取消，原命令未执行/);
      assert.deepEqual(await draft.evaluate(input => ({ same: input === window.__cancelInput, value: input.value, start: input.selectionStart, end: input.selectionEnd, direction: input.selectionDirection, focused: document.activeElement === input })), { same: true, value: "保留尚未发送的草稿与反向选区", start: 2, end: 8, direction: "backward", focused: true });
    });
    await check("已派发停止等待默认折叠即显示派发事实", async () => {
      await ask("dispatched"); await page.locator(".chat-composer-approval").waitFor(); await settleFacts("dispatched", true);
      await receipt("dispatched").waitFor(); assert.match(await receipt("dispatched").locator("summary").innerText(), /原命令已派发，执行结果待核对/); assert.equal(await receipt("dispatched").getByRole("button").count(), 0);
    });
    await check("旧轮或工具错配不能改写原已派发回执", async () => {
      await call("rawSettle", "dispatched", { source: "server", turnId: "old-turn", status: "cancelled", serverStatus: "cancelled", executed: false, cancelReason: "parent-stopped" });
      await call("rawSettle", "dispatched", { source: "server", toolId: "wrong-tool", status: "cancelled", serverStatus: "cancelled", executed: false, cancelReason: "parent-stopped" });
      await delay(70); assert.match(await receipt("dispatched").locator("summary").innerText(), /原命令已派发，执行结果待核对/);
    });
    await check("明确服务器结束回执不被重复结算覆盖", async () => {
      await call("rawSettle", "dispatched", { source: "server", status: "cancelled", serverStatus: "cancelled", executed: false, cancelReason: "parent-stopped" });
      await delay(70); assert.match(await receipt("dispatched").locator("summary").innerText(), /原命令已派发，执行结果待核对/);
    });
    await check("非服务器审批不接受伪报的服务器执行字段", async () => {
      await call("request", "grok", { source: "grok", agentId: null, generation: null }); await page.locator(".chat-composer-approval").waitFor();
      await call("facts", "grok", { source: "server", status: "ended", serverStatus: "executing", executed: null, cancelReason: "cli-connection-lost" });
      assert.doesNotMatch(await receipt("grok").locator("summary").innerText(), /原命令已派发/);
    });
    await check("结束并卸载重开后保留原服务器事实和详情", async () => {
      await call("finish"); await page.waitForFunction(() => window.__cr141F011.state().busy.length === 0);
      await call("remount"); await receipt("dispatched").waitFor();
      assert.match(await receipt("cancelled").locator("summary").innerText(), /请求已取消，原命令未执行/);
      assert.match(await receipt("dispatched").locator("summary").innerText(), /原命令已派发，执行结果待核对/);
      assert.doesNotMatch(await receipt("grok").locator("summary").innerText(), /原命令已派发/);
      await receipt("dispatched").locator("summary").click(); assert.match(await receipt("dispatched").locator("p").innerText(), /CLI 工具连接已断开/);
      assert.equal(await receipt("dispatched").locator("pre").innerText(), '{"command":"docker ps"}');
      const file = `${width}-${theme}-reopened.png`; await page.screenshot({ path: join(output, file) }); screenshots.push(file);
    });
    await page.close();
  }
} finally {
  await browser.close();
  await writeFile(join(output, "results.json"), JSON.stringify({ date: new Date().toISOString(), browserVersion: browser.version(), results, errors, screenshots, initialHashes, finalHashes: await hashes(), fixturePatches: patches }, null, 2) + "\n");
}
console.log(`F011正式取消回执 ${results.filter(row => row.passed).length}/${results.length}，页面异常 ${errors.length}`);
for (const row of results.filter(row => !row.passed)) console.error(`${row.width}/${row.theme}/${row.name}: ${row.error}`);
if (results.some(row => !row.passed) || errors.length) process.exitCode = 1;
