// FEAT-017 / SC-141-05、11：合成取消事件，真实 ChatPanel／MessageList，正式软件只读。
import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { mkdir, readFile, writeFile } from "node:fs/promises";
import { extname, join, resolve, sep } from "node:path";
import { setTimeout as delay } from "node:timers/promises";
import { build } from "esbuild";

const { chromium } = await import(process.env.CR141_PLAYWRIGHT_MODULE ?? "file:///C:/Users/gaohu/AppData/Local/npm-cache/_npx/e41f203b7505f1fb/node_modules/playwright/index.mjs");
const output = resolve(process.env.CR141_CANCEL_VISUAL_OUTPUT ?? "docs/Test/cr141-f017-cancel-visual");
const startedAt = new Date().toISOString();
const designRoot = resolve("docs/UI");
const origin = "http://cr141-cancel.test";
const environments = [[1440, 900, "light"], [1440, 900, "dark"], [390, 844, "light"], [390, 844, "dark"]];
const selected = process.argv.find(arg => arg.startsWith("--case="));
const cases = selected ? environments.slice(Number(selected.slice(7)), Number(selected.slice(7)) + 1)
  : process.argv.includes("--smoke") ? environments.slice(0, 1) : environments;
const suffix = selected ? `-${selected.slice(7)}` : process.argv.includes("--smoke") ? "-smoke" : "";
const causes = {
  "cli-request-cancelled": "CLI 已取消本次服务器请求", "cli-connection-lost": "CLI 工具连接已断开",
  "cli-run-ended": "CLI 原轮已结束", "cli-child-stopped": "CLI 子运行已停止", "parent-stopped": "父会话已停止",
};
const prompt = "检查演示主机的 Docker 容器状态。";
const draftText = ["保留这段尚未发送的草稿", ...Array.from({ length: 18 }, (_, i) => `编辑草稿 ${i + 1}：滚动不会修改文本或反向选区。`)].join("\n");
const parameters = JSON.stringify({ target: { name: "演示主机", host: "192.0.2.10", port: 22 },
  command: "docker ps --format '{{.Names}} {{.Status}}'",
  reviewContext: Array.from({ length: 16 }, (_, i) => `合成审阅记录 ${i + 1}：仅用于核对原命令与取消来源，不触发真实执行。`),
}, null, 2);
const detailFor = (reason, dispatched) => causes[reason] + (dispatched
  ? "，已停止等待。原命令已派发，请核对其执行结果。请勿重放该请求。" : "，原服务器命令未执行。");
const files = ["docs/UI/chat-feedback-cr141/index.html", "docs/UI/chat-feedback-cr141/design.js", "docs/UI/chat-feedback-cr141/style.css",
  "docs/UI/文档/UI-CR049-滚动条按需显示.md", "docs/PRD/CR-049-滚动条仅在滚动时显示.md",
  "src/modules/chat/ChatPanel.tsx", "src/modules/chat/MessageList.tsx", "src/modules/chat/ComposerApproval.tsx",
  "src/modules/chat/chatApprovals.ts", "src/modules/chat/chat-approval.css", "src/components/scrollbar.ts",
  "scripts/cr141-f011-harness.tsx", "scripts/cr141-f017-cancel-visual.mjs"];
const hashes = async () => Object.fromEntries(await Promise.all(files.map(async file => [file, createHash("sha256").update(await readFile(file)).digest("hex")])));
await mkdir(output, { recursive: true });
const originalHashes = await hashes();

// 只扩展已有“合成宿主”以携带当前服务器结算事件的 detail，不改真实 UI／事件消费者。
let harness = await readFile("scripts/cr141-f011-harness.tsx", "utf8");
const fixturePatches = [
  ['type Approval = Request & { status: Settled["status"] | "pending"; createdAt: number };', 'type Approval = Request & { status: Settled["status"] | "pending"; createdAt: number; detail?: string; serverFacts?: Record<string, unknown> };'],
  ['const settle = (requestId: string, status: Settled["status"], sid = mainId) => {', 'const settle = (requestId: string, status: Settled["status"], sid = mainId, detail?: string, serverFacts: Record<string, unknown> = {}) => {'],
  ['request.status = status;', 'request.status = status; request.detail = detail; request.serverFacts = serverFacts;'],
  ['emit(sid, { ...identity, type: "approvalSettled", status });', 'emit(sid, { ...identity, ...serverFacts, type: "approvalSettled", status, detail });'],
  ['approvalSource: row.source }),', 'approvalSource: row.source, approvalDetail: row.detail, approvalExecuted: row.serverFacts?.executed, approvalServerStatus: row.serverFacts?.serverStatus, approvalCancelReason: row.serverFacts?.cancelReason }),'],
];
for (const [before, after] of fixturePatches) {
  assert.equal(harness.split(before).length, 2, `合成宿主补充的唯一位置失配：${before}`);
  harness = harness.replace(before, after);
}
const bundle = await build({ entryPoints: ["cr141-f017-cancel-harness"], alias: { "@": resolve("src") }, bundle: true, write: false,
  outdir: "docs/tmp/cr141-f017-cancel-bundle", format: "esm", platform: "browser", target: "chrome105", jsx: "automatic", logLevel: "warning",
  plugins: [{ name: "server-cancel-fixture", setup(builder) {
    builder.onResolve({ filter: /^cr141-f017-cancel-harness$/ }, () => ({ path: "cancel-fixture", namespace: "cancel-fixture" }));
    builder.onLoad({ filter: /.*/, namespace: "cancel-fixture" }, () => ({ contents: harness, loader: "tsx", resolveDir: resolve("scripts") }));
  } }],
});
const types = { ".html": "text/html; charset=utf-8", ".js": "text/javascript; charset=utf-8", ".css": "text/css; charset=utf-8", ".svg": "image/svg+xml", ".png": "image/png", ".woff2": "font/woff2" };
const assets = new Map(bundle.outputFiles.map(file => [`/fixture${extname(file.path)}`, { body: Buffer.from(file.contents), contentType: types[extname(file.path)] }]));
assets.set("/app", { contentType: types[".html"], body: '<!doctype html><html lang="zh-CN"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><link rel="icon" href="data:,"><link rel="stylesheet" href="/fixture.css"></head><body><div id="root"></div><script type="module" src="/fixture.js"></script></body></html>' });
const browser = await chromium.launch({ executablePath: process.env.CR141_CHROME_PATH ?? "C:/Program Files/Google/Chrome/Application/chrome.exe",
  headless: true, ignoreDefaultArgs: ["--hide-scrollbars"] });
const results = [], screenshots = [], errors = [], observations = [];
const screenshot = async (page, environment, name, target = page) => {
  const file = `${environment.width}-${environment.theme}-${name}${suffix}.png`;
  await target.screenshot({ path: join(output, file) });
  screenshots.push({ ...environment, name, file });
  return file;
};
const configure = async (page, environment) => {
  page.setDefaultTimeout(12000);
  page.on("pageerror", error => errors.push({ ...environment, error: error.message }));
  await page.route("**/*", async route => {
    const url = new URL(route.request().url());
    if (url.origin !== origin) return route.abort();
    if (assets.has(url.pathname)) return route.fulfill(assets.get(url.pathname));
    const pathname = decodeURIComponent(url.pathname);
    const root = pathname.startsWith("/design/") ? designRoot : pathname.startsWith("/ui/") ? resolve("public") : null;
    if (!root) return route.abort();
    const file = resolve(root, `.${root === designRoot ? pathname.slice("/design".length) : pathname}`);
    if (!file.startsWith(`${root}${sep}`)) return route.abort();
    try { return route.fulfill({ body: await readFile(file), contentType: types[extname(file)] ?? "application/octet-stream" }); }
    catch { return route.abort(); }
  });
};
const check = async (page, environment, name, test) => {
  try { const facts = await test(); results.push({ ...environment, name, passed: true, ...facts }); }
  catch (error) { results.push({ ...environment, name, passed: false, error: error.message });
    console.error(`${environment.width}/${environment.theme}/${name}: ${error.message}`);
    await screenshot(page, environment, `failure-${results.length}`).catch(() => {}); }
};
const editState = target => target.evaluate(input => ({ value: input.value, start: input.selectionStart, end: input.selectionEnd,
  direction: input.selectionDirection, sameNode: input === window.__cr141CancelInput, focused: document.activeElement === input }));
const markDraft = async target => {
  await target.fill(draftText);
  await target.evaluate(input => { input.focus(); input.setSelectionRange(2, 8, "backward"); window.__cr141CancelInput = input; });
};
const scrollState = target => target.evaluate(element => ({ top: element.scrollTop, width: element.clientWidth,
  active: element.classList.contains("scrollbar-active"), color: getComputedStyle(element).scrollbarColor,
  overflow: element.scrollHeight > element.clientHeight }));
const scrollCheck = async (page, environment, target, parent, prefix, draft) => {
  await target.evaluate(element => { element.scrollTop = 0; });
  await target.scrollIntoViewIfNeeded(); await target.hover(); await delay(840);
  const idle = await scrollState(target), parentBefore = await scrollState(parent), draftBefore = await editState(draft);
  assert.equal(idle.active, false); assert.equal(idle.overflow, true);
  await screenshot(page, environment, `${prefix}-idle`, target);
  const box = await target.boundingBox();
  await page.mouse.move(box.x + box.width / 2, box.y + box.height / 2);
  await page.mouse.wheel(0, 52); await delay(160);
  const active = await scrollState(target);
  assert.ok(active.top > idle.top && active.active); assert.equal(active.width, idle.width); assert.notEqual(active.color, idle.color);
  await screenshot(page, environment, `${prefix}-scrolling`, target);
  await page.mouse.wheel(0, 35); await delay(210);
  const continuous = await scrollState(target);
  assert.equal(continuous.active, true);
  await screenshot(page, environment, `${prefix}-continuous`, target);
  await delay(580);
  const stopped = await scrollState(target), parentAfter = await scrollState(parent), draftAfter = await editState(draft);
  assert.equal(stopped.active, false); assert.equal(stopped.width, idle.width); assert.equal(stopped.color, idle.color);
  assert.equal(parentAfter.top, parentBefore.top); assert.equal(parentAfter.active, false);
  assert.deepEqual({ ...draftAfter, focused: false }, { ...draftBefore, focused: false });
  await screenshot(page, environment, `${prefix}-stopped`, target);
  return { idle, active, continuous, stopped, parentBefore, parentAfter, editingRetained: true };
};

try {
  for (const [width, height, theme] of cases) {
    const environment = { width, height, theme };
    const design = await browser.newPage({ viewport: { width, height }, deviceScaleFactor: 1 });
    const app = await browser.newPage({ viewport: { width, height }, deviceScaleFactor: 1 });
    await configure(design, environment); await configure(app, environment);
    const call = (method, ...values) => app.evaluate(([method, values]) => window.__cr141F011[method](...values), [method, values]);
    const scenario = (value) => design.locator("#scenario").evaluate((select, value) => { select.value = value; select.dispatchEvent(new Event("change", { bubbles: true })); }, value);
    const bootDesign = async reason => {
      await design.goto(`${origin}/design/${encodeURIComponent("仿真原型UI.html")}?design=chat-feedback-cr141&scene=complete&theme=${theme}&case=${reason}`);
      await design.waitForFunction(() => window.cr141Design?.revision === "UI-CR141-v4.1-cancel");
      await markDraft(design.locator("#draft")); await scenario("server-pending");
      assert.ok(await design.locator("#draft").isHidden());
    };
    const bootApp = async () => {
      await app.goto(`${origin}/app?theme=${theme}`);
      await app.waitForFunction(() => window.__cr141F011?.controller()?.currentId === window.__cr141F011.mainId);
      await app.evaluate(theme => { document.documentElement.dataset.theme = theme; }, theme);
      const draft = app.locator("textarea.chat-ta");
      await draft.fill(prompt); await app.getByRole("button", { name: "发送", exact: true }).click();
      await app.waitForFunction(() => window.__cr141F011.state().busy.includes(window.__cr141F011.mainId));
      await app.waitForFunction(() => document.querySelector("textarea.chat-ta").value === "");
      await markDraft(draft);
    };
    for (const [reason, cause] of Object.entries(causes)) for (const dispatched of [false, true]) {
      const caseName = `${reason}-${dispatched ? "dispatched" : "undispatched"}`;
      const scene = dispatched ? "server-dispatched-stop" : "server-cancelled";
      const expected = detailFor(reason, dispatched);
      await check(design, environment, `设计／${caseName}`, async () => {
        await bootDesign(reason); await scenario(scene);
        const receipt = design.locator("[data-server-receipt]");
        assert.equal(await receipt.getAttribute("data-cancel-reason"), reason);
        assert.equal(await receipt.getAttribute("data-dispatched"), String(dispatched));
        assert.equal(await receipt.getByRole("button").count(), 0);
        assert.ok(await design.locator("#approval-slot").isHidden());
        assert.deepEqual(await editState(design.locator("#draft")), { value: draftText, start: 2, end: 8, direction: "backward", sameNode: true, focused: true });
        assert.equal(await design.locator("#model-popup:visible").count(), 0);
        const closedSummary = await receipt.locator("summary").innerText();
        assert.match(closedSummary, dispatched ? /原命令已派发.*执行结果待核对/ : /请求已取消.*原命令未执行/);
        const closedFile = await screenshot(design, environment, `design-${caseName}-closed`, receipt);
        await receipt.locator("summary").click(); assert.equal(await receipt.locator("p").innerText(), expected);
        assert.equal(await receipt.locator("pre").innerText(), parameters);
        const openFile = await screenshot(design, environment, `design-${caseName}-open`, receipt);
        if (reason === "cli-request-cancelled") await screenshot(design, environment, `design-${caseName}-full`);
        assert.equal(await design.evaluate(() => document.documentElement.scrollWidth > innerWidth), false);
        return { reason, dispatched, cause, closedSummary, detail: expected, closedFile, openFile };
      });
      await check(app, environment, `正式组件／${caseName}`, async () => {
        await bootApp();
        const request = await call("request", `server-${caseName}`, { agentId: null, generation: null, source: "server", toolName: "ssh_exec",
          toolTitle: "服务器命令审批", inputJson: parameters, agentTask: null });
        await app.locator(".chat-composer-approval").waitFor();
        assert.equal(await app.locator("textarea.chat-ta").isHidden(), true);
        // 已派发后的 executed=null 表示远端结果未知；派发事实由 executing+可信原因表达。
        const serverFacts = { executed: dispatched ? null : false, serverStatus: dispatched ? "executing" : "cancelled", cancelReason: reason, exitCode: null };
        await call("settle", request.requestId, dispatched ? "ended" : "cancelled", request.sessionId, expected, serverFacts);
        const receipt = app.locator(`[data-approval-receipt='${request.requestId}']`);
        await receipt.waitFor(); await app.locator("textarea.chat-ta").waitFor({ state: "visible" });
        assert.deepEqual(await editState(app.locator("textarea.chat-ta")), { value: draftText, start: 2, end: 8, direction: "backward", sameNode: true, focused: true });
        assert.equal(await app.locator(".chat-composer-approval").count(), 0);
        assert.equal(await app.locator("dialog[open], [aria-modal='true']:visible").count(), 0);
        assert.equal(await receipt.getByRole("button").count(), 0);
        const closedSummary = await receipt.locator("summary").innerText();
        const closedFile = await screenshot(app, environment, `app-${caseName}-closed`, receipt);
        await receipt.locator("summary").click(); assert.equal(await receipt.locator("p").innerText(), expected);
        assert.equal(await receipt.locator("pre").innerText(), parameters);
        const openFile = await screenshot(app, environment, `app-${caseName}-open`, receipt);
        if (reason === "cli-request-cancelled") await screenshot(app, environment, `app-${caseName}-full`);
        assert.equal((await call("state")).calls.filter(row => ["chat_approve_tool", "server_decide_approval"].includes(row.command)).length, 0);
        assert.equal(await app.evaluate(() => document.documentElement.scrollWidth > innerWidth), false);
        observations.push({ ...environment, reason, dispatched, closedSummary, detail: expected, closedFile, openFile });
        return { reason, dispatched, closedSummary, detail: expected, closedFile, openFile, originalRequest: request };
      });
      await check(app, environment, `折叠标题事实／${caseName}`, async () => {
        const summary = await app.locator(".chat-approval-receipt summary").innerText();
        if (dispatched) assert.match(summary, /原命令已派发.*执行结果待核对/, "已派发事实不能只藏在展开详情中");
        else { assert.doesNotMatch(summary, /本轮已停止/, "单请求取消不能宣称整个父轮停止"); assert.match(summary, /取消.*未执行/); }
        return { reason, dispatched, summary };
      });
      if (reason === "cli-request-cancelled" && dispatched) {
        await check(design, environment, "设计／回执动态滚动", () => scrollCheck(design, environment, design.locator("[data-server-receipt] pre"), design.locator("#messages"), "design-receipt", design.locator("#draft")));
        await check(app, environment, "正式组件／回执动态滚动", () => scrollCheck(app, environment, app.locator(".chat-approval-receipt pre"), app.locator(".chat-msgs"), "app-receipt", app.locator("textarea.chat-ta")));
        await check(design, environment, "设计／原生输入动态滚动", () => scrollCheck(design, environment, design.locator("#draft"), design.locator("#messages"), "design-input", design.locator("#draft")));
        await check(app, environment, "正式组件／原生输入动态滚动", () => scrollCheck(app, environment, app.locator("textarea.chat-ta"), app.locator(".chat-msgs"), "app-input", app.locator("textarea.chat-ta")));
      }
    }
    const visualMetrics = receipt => receipt.evaluate(element => {
      const summary = element.querySelector("summary"), paragraph = element.querySelector("p"), parameters = element.querySelector("pre");
      const summaryStyle = getComputedStyle(summary), paragraphStyle = getComputedStyle(paragraph), parameterStyle = getComputedStyle(parameters);
      const bounds = element.getBoundingClientRect(), summaryBounds = summary.getBoundingClientRect();
      return { height: bounds.height, summary: { display: summaryStyle.display, listStyle: summaryStyle.listStyleType, minHeight: summaryStyle.minHeight,
        height: summaryBounds.height, lineHeight: summaryStyle.lineHeight, marker: getComputedStyle(summary, "::-webkit-details-marker").display },
        paragraph: { marginTop: paragraphStyle.marginTop, marginBottom: paragraphStyle.marginBottom, lineHeight: paragraphStyle.lineHeight,
          relativeTop: paragraph.getBoundingClientRect().top - bounds.top },
        parameters: { relativeTop: parameters.getBoundingClientRect().top - bounds.top, height: parameters.getBoundingClientRect().height,
          maxHeight: parameterStyle.maxHeight, padding: parameterStyle.padding, lineHeight: parameterStyle.lineHeight,
          marginTop: parameterStyle.marginTop, marginBottom: parameterStyle.marginBottom } };
    });
    await check(app, environment, "既定样式／回执行高标识与段距", async () => {
      const expected = await visualMetrics(design.locator("[data-server-receipt]"));
      const actual = await visualMetrics(app.locator(".chat-approval-receipt"));
      observations.push({ ...environment, kind: "receipt-visual-metrics", expected, actual });
      assert.deepEqual(actual.summary, expected.summary);
      assert.equal(actual.paragraph.marginTop, expected.paragraph.marginTop);
      assert.equal(actual.paragraph.marginBottom, expected.paragraph.marginBottom);
      assert.ok(Math.abs(actual.paragraph.relativeTop - expected.paragraph.relativeTop) <= 0.5);
      assert.ok(Math.abs(actual.parameters.relativeTop - expected.parameters.relativeTop) <= 0.5, JSON.stringify({ expected, actual }));
      assert.equal(actual.parameters.height, expected.parameters.height);
      assert.equal(actual.parameters.marginTop, expected.parameters.marginTop);
      assert.equal(actual.parameters.marginBottom, expected.parameters.marginBottom);
      assert.ok(Math.abs(actual.height - expected.height) <= 0.5);
      return { expected, actual };
    });
    await check(app, environment, "原生回执／Enter与Space保留展开语义", async () => {
      for (const receipt of [design.locator("[data-server-receipt]"), app.locator(".chat-approval-receipt")]) {
        const initiallyOpen = await receipt.evaluate(element => element.open);
        await receipt.locator("summary").focus(); await receipt.locator("summary").press("Enter");
        assert.equal(await receipt.evaluate(element => element.open), !initiallyOpen);
        await receipt.locator("summary").press("Space");
        assert.equal(await receipt.evaluate(element => element.open), initiallyOpen);
      }
    });
    await check(design, environment, "设计／取消来源可操作选择", async () => {
      await design.locator("#server-cancel-reason").selectOption("cli-request-cancelled");
      assert.equal(await design.locator("[data-server-receipt]").getAttribute("data-cancel-reason"), "cli-request-cancelled");
      await design.locator("[data-server-receipt] summary").click();
      assert.equal(await design.locator("[data-server-receipt] p").innerText(), detailFor("cli-request-cancelled", true));
    });
    await design.close(); await app.close();
  }
} finally {
  await browser.close();
  await writeFile(join(output, `results${suffix}.json`), JSON.stringify({ date: new Intl.DateTimeFormat("sv-SE", { timeZone: "Asia/Shanghai" }).format(new Date()),
    startedAt, finishedAt: new Date().toISOString(), timezone: "Asia/Shanghai", browserVersion: browser.version(),
    designVersion: "UI-CR141-v4.1-cancel", fixturePatches, fixtureScope: "只扩展合成宿主的服务器detail字段，不改变正式UI", originalHashes,
    finalHashes: await hashes(), results, observations, screenshots, errors }, null, 2) + "\n");
}
const passed = results.filter(row => row.passed).length;
console.log(`FEAT-017取消来源设计／正式组件 ${passed}/${results.length}，页面异常 ${errors.length}。`);
if (passed !== results.length || errors.length) process.exitCode = 1;
