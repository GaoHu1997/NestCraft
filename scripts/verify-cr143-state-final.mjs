import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { readFile, writeFile, mkdir } from "node:fs/promises";
import { createServer } from "node:http";
import { extname, join, resolve, sep } from "node:path";
import { build } from "esbuild";
import { chromium } from "file:///C:/Users/gaohu/AppData/Local/npm-cache/_npx/e41f203b7505f1fb/node_modules/playwright/index.mjs";

const root = resolve(import.meta.dirname, "..");
const output = join(root, "docs/Test/cr143-state-final-component");
const checks = [], images = [], measurements = [], pageErrors = [];
const sha = bytes => createHash("sha256").update(bytes).digest("hex");
const read = path => readFile(join(root, path), "utf8");
const files = ["RunView.tsx", "RunNodePopover.tsx", "OrchestrationPanel.tsx", "NodeSession.tsx", "FlowCanvas.tsx", "api.ts", "cr143-run.css", "cr143.css"].map(file => `src/modules/orchestration/${file}`);
files.push("src/components/scrollbar.ts", "scripts/verify-cr143-state-final.mjs");
const fingerprint = async () => Object.fromEntries(await Promise.all(files.map(async file => [file, sha(await readFile(join(root, file)))])));
const hashes = await fingerprint();
await mkdir(output, { recursive: true });

let runHarness = await read("scripts/cr143-run-harness.tsx");
runHarness = runHarness.replace('if (first && query.has("attempts"))', `
if (first && scene === "failed") first.reason = query.get("reason") || null;
if (first && scene === "cancelled") {
  first.reason = query.get("reason") || "正在停止运行中的进程";
  const target = first.nodes.find(node => node.nodeId === "work")!;
  target.status = "cancelled"; target.failureClass = "exec_failed";
  target.reason = "cancelled：已停止节点进程";
}
if (first && query.has("attempts"))`);
runHarness = runHarness.replace('const tools = query.get("tools");', 'if (query.has("sourceLabel")) for (const row of contents) if (row[0] === "assistant") row[2].sourceLabel = query.get("sourceLabel"); const tools = query.get("tools");');

let panelHarness = await read("scripts/cr143-panel-harness.tsx");
panelHarness = panelHarness.replace("let startDelay = 0,", "let validateDelay = 0; let validateFailure = false; let startDelay = 0,");
panelHarness = panelHarness.replace('if (command === "orchestration_flow_validate") {', 'if (command === "orchestration_flow_validate") { if (validateDelay) await wait(validateDelay); if (validateFailure) throw new Error("隔离夹具：校验失败");');
panelHarness = panelHarness.replace('if (value.failSave !== undefined)', 'if (value.validateDelay !== undefined) validateDelay = value.validateDelay; if (value.validateFailure !== undefined) validateFailure = value.validateFailure; if (value.failSave !== undefined)');
panelHarness = panelHarness.replace('const invoke = async', `
let testRuns: any[] = [];
const makeRun = (flow: FlowDetail, id: string, status: string) => ({
  id, projectId, flowId: flow.id, name: flow.name, status, versionNo: 1, trigger: "manual", reason: null,
  startedAt: time, endedAt: status === "failed" ? time + 1000 : null, createdAt: time, updatedAt: time,
  completed: 2, total: flow.definition.nodes.length, usage: { input: 0, output: 0, cost: 0 },
  definition: structuredClone(flow.definition), history: [], events: [], edges: {},
  nodes: flow.definition.nodes.map((node, index) => ({ id: id + ":" + node.id, nodeId: node.id, title: node.title,
    type: node.type, status: node.id === "work" && status === "failed" ? "failed" : "succeeded", attempt: 1,
    reason: node.id === "work" && status === "failed" ? "隔离夹具：执行失败" : null,
    failureClass: node.id === "work" && status === "failed" ? "exec_failed" : null,
    startedAt: time, endedAt: time + 1000, config: structuredClone(node.config), output: null, input: null,
    consumed: [], usage: { input: 0, output: 0, cost: 0 }, artifact: null, review: null }))
});
if (scene.startsWith("state-failed")) {
  if (scene.endsWith("cron")) {
    const start = flows[0].definition.nodes.find(node => node.type === "start")!;
    start.config.trigger = "cron"; flows[0].trigger = "cron"; flows[0].enabled = true;
    flows[0].nextRuns = [time + 86400000]; flows[0].publishedVersionId = "original-schedule-version";
  }
  testRuns = [makeRun(flows[0], "state-original", "failed")];
  testRuns.push(makeRun(flows[0], "state-other", "succeeded"));
}
const invoke = async`);
panelHarness = panelHarness.replace('return { id: "fixture-run-1", projectId:', 'return { id: "fixture-run-1", projectId:');
const originalStart = 'return { id: "fixture-run-1", projectId: args.projectId, flowId: flow.id, name: flow.name, definition: structuredClone(flow.definition), versionNo: 1, status: "running", nodes: [], history: [], events: [], edges: {}, trigger: "manual", startedAt: time, createdAt: time };';
assert.ok(panelHarness.includes(originalStart));
panelHarness = panelHarness.replace(originalStart, `
    const original = args.rerunOf ? testRuns.find(run => run.id === args.rerunOf) : null;
    if (args.rerunOf && (!original || original.projectId !== args.projectId || original.flowId !== flow.id || original.status !== "failed")) throw new Error("FAILED_RUN_REQUIRED：只能重跑本任务已失败的运行");
    if (!args.rerunOf && flow.definition.nodes.find(node => node.type === "start")?.config.trigger === "cron") throw new Error("config_missing：定时流程请用启用定时操作");
    if (args.expectedRevision !== flow.revision) throw new Error("REVISION_CONFLICT：隔离夹具拒绝过期启动");
    const result = makeRun(flow, "state-started-" + (testRuns.length + 1), "running"); testRuns = [result, ...testRuns]; return structuredClone(result);`);
panelHarness = panelHarness.replace('if (command === "orchestration_run_list") return [];', 'if (command === "orchestration_run_list") return structuredClone(testRuns);');
panelHarness = panelHarness.replace('if (command === "orchestration_run_get") throw new Error("隔离夹具未创建实际执行记录");', 'if (command === "orchestration_run_get") return structuredClone(testRuns.find(run => run.id === args.runId)); if (command === "orchestration_node_messages") return [];');
panelHarness = panelHarness.replace('scene === "focus-race" ? { flowId: "panel-generated" } : null', 'scene === "focus-race" ? { flowId: "panel-generated" } : scene.startsWith("state-failed") ? { flowId: flows[0].id, runId: "state-original" } : null');

const assets = new Map();
for (const [name, source] of [["state-run", runHarness], ["state-panel", panelHarness]]) {
  const bundle = await build({ absWorkingDir: root, stdin: { contents: source, resolveDir: join(root, "scripts"), sourcefile: `${name}.tsx`, loader: "tsx" },
    bundle: true, format: "esm", platform: "browser", jsx: "automatic", write: false, outfile: `${name}.js`, alias: { "@": join(root, "src") }, logLevel: "error" });
  for (const file of bundle.outputFiles) assets.set("/" + file.path.split(/[\\/]/).at(-1), file.contents);
}
assets.set("/run.html", (await read("scripts/cr143-run-harness.html")).replaceAll("cr143-run-harness", "state-run"));
assets.set("/panel.html", (await read("scripts/cr143-panel-harness.html")).replaceAll("cr143-panel-harness", "state-panel"));

const server = createServer(async (request, response) => {
  try {
    const path = decodeURIComponent(new URL(request.url, "http://localhost").pathname);
    const resolved = resolve(root, path.startsWith("/ui/") ? "public" + path : "." + path);
    const body = assets.get(path) ?? (resolved.startsWith(root + sep) ? await readFile(resolved) : null);
    if (!body) { response.writeHead(404).end(); return; }
    response.writeHead(200, { "Content-Type": ({ ".html": "text/html; charset=utf-8", ".js": "text/javascript; charset=utf-8", ".css": "text/css; charset=utf-8", ".svg": "image/svg+xml", ".png": "image/png" })[extname(path)] ?? "application/octet-stream" }).end(body);
  } catch { response.writeHead(404).end(); }
});
await new Promise(resolve => server.listen(0, "127.0.0.1", resolve));
const origin = `http://127.0.0.1:${server.address().port}`;
let browser, fatal = null, browserVersion;
const screenshot = async (page, name) => { const image = await page.screenshot({ path: join(output, name + ".png") }); images.push({ file: name + ".png", sha256: sha(image) }); };
const check = async (name, action, page) => { try { await action(); checks.push({ name, status: "passed" }); console.log("通过", name); } catch (error) { checks.push({ name, status: "failed", error: String(error) }); console.error("失败", name, String(error)); if (page) await screenshot(page, "failure-" + name).catch(() => {}); } };
const graph = page => page.locator(".orch-flow-scroll");
const popup = page => page.locator(".cr143-run-popover");
const bounds = page => page.evaluate(() => {
  const rect = (selector) => { const element = document.querySelector(selector); const box = element.getBoundingClientRect(); return { x: box.x, y: box.y, width: box.width, height: box.height }; };
  const element = document.querySelector(".orch-flow-scroll");
  return { node: rect('[data-node-id="work"]'), popup: rect(".cr143-run-popover"), top: element.scrollTop, left: element.scrollLeft, scale: element.dataset.scale };
});
const close = (a, b, label) => assert.ok(Math.abs(a - b) < 1, `${label}: ${a} / ${b}`);
try {
  browser = await chromium.launch({ executablePath: "C:/Program Files/Google/Chrome/Application/chrome.exe", headless: true,
    ignoreDefaultArgs: ["--hide-scrollbars"], args: ["--no-proxy-server", "--disable-background-networking"] });
  browserVersion = browser.version();
  const context = await browser.newContext({ viewport: { width: 1440, height: 900 }, deviceScaleFactor: 1, locale: "zh-CN", timezoneId: "Asia/Shanghai" });
  await context.route("**/*", route => route.request().url().startsWith(origin) ? route.continue() : route.abort());
  const page = await context.newPage(); page.setDefaultTimeout(9000); page.on("pageerror", error => pageErrors.push(error.message));
  await page.goto(origin + "/docs/UI/orchestration-cr143/index.html?scene=success&fresh=1");
  const source = await page.evaluate(() => window.CR143.getState());
  const tasks = source.tasks;
  assert.ok(tasks?.length, "设计应提供同源任务");
  const time = Date.UTC(2026, 11, 7, 10, 5, 13);
  const flow = tasks[0];
  const type = { execution: "exec", decision: "branch", merge: "join" };
  const definition = { schemaVersion: 1, direction: "forward", nodes: flow.nodes.map(node => ({ id: node.id, type: type[node.kind] ?? node.kind, title: node.title, x: 0, y: 0,
    config: { cli: node.cli?.toLowerCase(), model: node.model, prompt: node.prompt, input: node.input, reference: node.reference, outputLabel: node.output, effort: node.effort,
      members: node.reviewers?.map((member, index) => ({ id: `reviewer-${index}`, cli: member.cli.toLowerCase(), model: member.model, role: member.prompt })) } })),
    edges: flow.edges.map((edge, index) => ({ id: `edge-${index}`, from: edge.from, to: edge.to, kind: edge.type === "return" ? "return" : "normal" })) };
  const flows = tasks.map((task, index) => ({ id: `isolated-flow-${index}`, projectId: "cr143-isolated-project", scope: "code", name: task.name, description: task.description,
    revision: 1, enabled: false, publishedVersionId: "version-1", versionNo: 1, trigger: "manual", cron: null, nextRuns: [], lastStatus: "succeeded", lastStartedAt: time, updatedAt: time, direction: "forward" }));
  const run = { id: "isolated-run-current", projectId: "cr143-isolated-project", flowId: flows[0].id, name: flow.name, status: "succeeded", reason: null,
    trigger: "manual", versionNo: 1, startedAt: time, endedAt: time + 1000, createdAt: time, updatedAt: time, completed: definition.nodes.length, total: definition.nodes.length, definition,
    nodes: definition.nodes.map(node => ({ id: "isolated-attempt-" + node.id, nodeId: node.id, title: node.title, type: node.type, status: "succeeded", attempt: 1, reason: null, failureClass: null,
      startedAt: time, endedAt: time + 1000, config: node.config, output: null, input: null, consumed: [], usage: { input: 0, output: 0, cost: 0 }, artifact: null, review: null })), history: [], events: [], edges: {}, usage: { input: 0, output: 0, cost: 0 } };
  await page.addInitScript(data => { window.__CR143_FIXTURE__ = data.fixture; window.__CR143_DESIGN_TASKS__ = data.tasks; }, { fixture: { flows, runs: [run], capturedAt: time }, tasks });
  const open = async (path, params = {}) => { await page.goto(origin + path + "?" + new URLSearchParams({ scene: "success", fresh: "1", theme: "light", ...params })); await graph(page).waitFor(); };

  await check("failed-without-reason-banner", async () => {
    await open("/run.html", { scene: "failed" });
    await page.getByText("节点执行失败，下游已停止。点击红色节点查看原因。", { exact: true }).waitFor();
    assert.equal(await page.getByRole("button", { name: "重新运行", exact: true }).count(), 1);
    await screenshot(page, "failed-no-reason");
  }, page);
  await check("failed-keeps-actual-reason", async () => { await open("/run.html", { scene: "failed", reason: "timeout：运行总时长超限" }); assert.ok((await page.locator('[data-testid="orchestration-runs"]').innerText()).includes("timeout：运行总时长超限")); }, page);
  await check("cancelled-history-has-no-failure-hint", async () => {
    await open("/run.html", { scene: "cancelled" }); await page.locator('[data-node-id="work"]').click();
    await popup(page).getByText("已停止节点进程", { exact: true }).waitFor();
    assert.doesNotMatch(await popup(page).innerText(), /执行失败|cancelled[:：]/);
    assert.doesNotMatch(await page.locator('[data-testid="orchestration-runs"]').innerText(), /正在停止运行中的进程/);
    assert.equal(await page.locator(".cr143-node-reason.error").count(), 0);
    await screenshot(page, "cancelled-old-classification");
  }, page);
  await check("cancelled-keeps-specific-reason", async () => { await open("/run.html", { scene: "cancelled", reason: "资料已失效，由用户停止" }); await page.getByText("资料已失效，由用户停止", { exact: true }).waitFor(); }, page);
  for (const sourceLabel of ["__proto__", "constructor", "toString", "未知执行器"]) await check(`unknown-source-${sourceLabel}`, async () => {
    await open("/run.html", { sourceLabel }); await page.locator('[data-node-id="work"]').click(); await popup(page).getByRole("button", { name: /查看会话/ }).click();
    await page.locator(".cr143-archive-message.assistant > h3").filter({ hasText: sourceLabel }).first().waitFor();
    assert.ok((await page.locator(".cr143-session-page").innerText()).includes(sourceLabel));
  }, page);

  for (const width of [1440, 1280, 390]) for (const theme of ["light", "dark"]) await check(`session-anchor-${width}-${theme}`, async () => {
    await page.setViewportSize({ width, height: 900 }); await open("/run.html", { theme });
    await page.getByLabel("缩小画布").click(); await page.locator('[data-node-id="work"]').click(); await popup(page).waitFor();
    await graph(page).evaluate(element => { element.scrollTop = 160; });
    await page.waitForFunction(() => document.querySelector(".orch-flow-scroll").scrollTop === 160);
    await page.waitForTimeout(80);
    const before = await bounds(page); await screenshot(page, `before-${width}-${theme}`);
    for (const method of ["button", "browser"]) {
      await popup(page).getByRole("button", { name: /查看会话/ }).click(); await page.locator(".cr143-session-page").waitFor();
      if (method === "button") await page.locator(".cr143-session-head button").click(); else await page.evaluate(() => history.back());
      await popup(page).waitFor(); await page.waitForFunction(() => document.querySelector(".orch-flow-scroll").scrollTop === 160);
      await page.waitForTimeout(80);
      const after = await bounds(page); measurements.push({ type: "session-return", width, theme, method, before, after });
      assert.equal(after.scale, before.scale); close(after.left, before.left, "left"); close(after.top, before.top, "top");
      for (const axis of ["x", "y", "width", "height"]) close(after.node[axis], before.node[axis], "node." + axis);
      close(after.popup.x - after.node.x, before.popup.x - before.node.x, "popover-relative-x");
      close(after.popup.y - after.node.y, before.popup.y - before.node.y, "popover-relative-y");
      assert.equal(await page.locator('[data-node-id="work"]').getAttribute("aria-pressed"), "true");
      await screenshot(page, `returned-${method}-${width}-${theme}`);
    }
  }, page);
  for (const theme of ["light", "dark"]) await check(`session-layout-sequence-390-${theme}`, async () => {
    await page.setViewportSize({ width: 390, height: 900 }); await open("/run.html", { theme });
    await page.getByLabel("缩小画布").click(); await page.locator('[data-node-id="work"]').click(); await popup(page).waitFor();
    await graph(page).evaluate(element => { element.scrollTop = 160; }); await page.waitForFunction(() => document.querySelector(".orch-flow-scroll").scrollTop === 160);
    const before = await bounds(page);
    for (let index = 0; index < 6; index++) {
      await popup(page).getByRole("button", { name: /查看会话/ }).click(); await page.locator(".cr143-session-page").waitFor();
      if (index % 2 === 0) await page.locator(".cr143-session-head button").click(); else await page.evaluate(() => history.back());
      await popup(page).waitFor(); await page.waitForFunction(() => document.querySelector(".orch-flow-scroll").scrollTop === 160);
      await page.waitForFunction(() => !document.querySelector(".fixture-workspace").classList.contains("session"));
      const after = await bounds(page);
      close(after.node.y, before.node.y, "repeated-return-node-y"); close(after.popup.y - after.node.y, before.popup.y - before.node.y, "repeated-return-popup-relative-y");
      measurements.push({ type: "repeated-session-return", theme, index, before, after });
    }
  }, page);

  const sessionMetrics = async (page, selectors) => page.evaluate(({ session, body, heading, title, meta, text }) => {
    const rect = selector => { const element = document.querySelector(selector); const box = element.getBoundingClientRect(); const style = getComputedStyle(element); return {
      x: box.x, width: box.width, paddingLeft: style.paddingLeft, paddingRight: style.paddingRight, fontSize: style.fontSize,
      lineHeight: style.lineHeight, fontFamily: style.fontFamily, wordBreak: style.wordBreak, overflowWrap: style.overflowWrap, gutter: style.scrollbarGutter };
    };
    const lines = [];
    const walker = document.createTreeWalker(document.querySelector(text), NodeFilter.SHOW_TEXT);
    let node;
    while ((node = walker.nextNode())) for (let index = 0; index < node.textContent.length; index++) {
      const range = document.createRange(); range.setStart(node, index); range.setEnd(node, index + 1); const box = range.getBoundingClientRect();
      if (!box.width) continue;
      let line = lines.find(line => Math.abs(line.y - box.y) < .5); if (!line) lines.push(line = { y: box.y, text: "" }); line.text += node.textContent[index];
    }
    return { session: rect(session), body: rect(body), heading: rect(heading), title: rect(title), meta: rect(meta), text: rect(text), lines: lines.map(line => line.text) };
  }, selectors);
  for (const theme of ["light", "dark"]) await check(`same-content-session-390-${theme}`, async () => {
    await page.setViewportSize({ width: 390, height: 844 });
    await page.goto(origin + "/docs/UI/orchestration-cr143/index.html?" + new URLSearchParams({ scene: "success", fresh: "1", theme }));
    await page.locator('[data-node="work"]').click(); await page.locator('[data-action="session"]').click(); await page.locator(".session-page").waitFor();
    const design = await sessionMetrics(page, { session: ".session-page", body: ".session-body", heading: ".session-head", title: ".session-head h1", meta: ".session-head small", text: ".message.user p" });
    await screenshot(page, `design-session-390-${theme}`);
    await open("/run.html", { theme }); await page.locator('[data-node-id="work"]').click(); await popup(page).getByRole("button", { name: /查看会话/ }).click(); await page.locator(".chat-bubble-user").waitFor();
    const software = await sessionMetrics(page, { session: ".cr143-session-page", body: ".cr143-archive-stream", heading: ".cr143-session-head", title: ".cr143-session-heading h1", meta: ".cr143-session-heading small", text: ".chat-bubble-user" });
    await screenshot(page, `software-session-390-${theme}`);
    measurements.push({ type: "same-content-session", theme, design, software });
    close(software.text.x, design.text.x, "same-content-left"); close(software.text.width, design.text.width, "same-content-width");
    assert.deepEqual(software.lines, design.lines);
    assert.equal(software.meta.fontSize, design.meta.fontSize);
    assert.equal(software.title.lineHeight, design.title.lineHeight);
    close(software.title.width, design.title.width, "same-content-title-width");
  }, page);

  for (const theme of ["light", "dark"]) for (const area of ["graph", "popover"]) await check(`scroll-preserved-${area}-${theme}`, async () => {
    await page.setViewportSize({ width: 390, height: 640 }); await open("/run.html", { theme });
    if (area === "popover") { await page.locator('[data-node-id="work"]').click(); await popup(page).waitFor(); }
    const selector = area === "graph" ? ".orch-flow-scroll" : ".cr143-run-popover-body";
    const element = page.locator(selector);
    const readState = () => element.evaluate(element => ({ top: element.scrollTop, left: element.scrollLeft, clientWidth: element.clientWidth, offsetWidth: element.offsetWidth,
      active: element.classList.contains("scrollbar-active"), color: getComputedStyle(element).scrollbarColor,
      activeAncestors: [...(function*(){ for (let parent = element.parentElement; parent; parent = parent.parentElement) yield parent; })()].filter(parent => parent.classList.contains("scrollbar-active")).length }));
    await element.evaluate(element => { element.scrollTop = 0; });
    await page.waitForFunction(() => document.querySelectorAll(".scrollbar-active").length === 0);
    const idle = await readState(); assert.equal(idle.active, false); await screenshot(page, `scroll-${area}-${theme}-idle`);
    await element.hover({ position: { x: 18, y: 18 } }); await page.waitForTimeout(100);
    const hovered = await readState(); assert.equal(hovered.active, false); await screenshot(page, `scroll-${area}-${theme}-hover`);
    await page.mouse.wheel(0, 30); await page.waitForFunction(selector => document.querySelector(selector).classList.contains("scrollbar-active"), selector);
    const active = await readState(); assert.ok(active.top > 0); assert.equal(active.activeAncestors, 0); await screenshot(page, `scroll-${area}-${theme}-active`);
    if (area === "popover") assert.equal(await graph(page).evaluate(element => element.classList.contains("scrollbar-active")), false);
    for (let index = 0; index < 3; index++) { await page.waitForTimeout(250); await page.mouse.wheel(0, 25); }
    await page.waitForTimeout(80); const continuous = await readState(); assert.equal(continuous.active, true); assert.ok(continuous.top > active.top);
    await screenshot(page, `scroll-${area}-${theme}-continuous`);
    await page.waitForTimeout(760); const stopped = await readState(); assert.equal(stopped.active, false);
    assert.deepEqual([stopped.clientWidth, stopped.offsetWidth, stopped.top, stopped.left], [idle.clientWidth, idle.offsetWidth, continuous.top, continuous.left]);
    assert.equal(stopped.activeAncestors, 0); await screenshot(page, `scroll-${area}-${theme}-stopped`);
    measurements.push({ type: "scroll-preserved", area, theme, idle, hovered, active, continuous, stopped });
  }, page);

  await check("rerun-freezes-current-unsaved-draft", async () => {
    await page.setViewportSize({ width: 1440, height: 900 }); await open("/panel.html", { scene: "state-failed" });
    await page.getByRole("button", { name: "流程", exact: true }).click();
    await page.getByRole("textbox", { name: "任务名称", exact: true }).fill("修改后重新运行");
    await page.getByRole("button", { name: "运行记录", exact: true }).click();
    await page.getByRole("button", { name: "重新运行", exact: true }).click();
    await page.waitForFunction(() => window.CR143Panel.calls.some(call => call.command === "orchestration_start"));
    const result = await page.evaluate(() => ({ calls: window.CR143Panel.calls, flows: window.CR143Panel.flows() }));
    const save = result.calls.find(call => call.command === "orchestration_flow_save");
    const start = result.calls.find(call => call.command === "orchestration_start");
    assert.ok(save && start); assert.equal(save.args.input.name, "修改后重新运行");
    assert.equal(start.args.expectedRevision, result.flows.find(flow => flow.id === start.args.flowId).revision);
    assert.equal(start.args.rerunOf, "state-original");
    assert.ok(result.calls.indexOf(save) < result.calls.indexOf(start));
    assert.equal(result.calls.filter(call => /orchestration_(flow_publish|plan_prepare|run_now|run_retry)/.test(call.command)).length, 0);
    measurements.push({ type: "rerun-current-draft", ...result });
  }, page);
  await check("cron-failed-rerun-is-explicit-and-keeps-plan", async () => {
    await open("/panel.html", { scene: "state-failed-cron" });
    const before = await page.evaluate(() => window.CR143Panel.flows()[0]);
    await page.getByRole("button", { name: "重新运行", exact: true }).click();
    await page.waitForFunction(() => window.CR143Panel.calls.some(call => call.command === "orchestration_start"));
    const result = await page.evaluate(() => ({ calls: window.CR143Panel.calls, flow: window.CR143Panel.flows()[0] }));
    const start = result.calls.find(call => call.command === "orchestration_start");
    assert.equal(start.args.rerunOf, "state-original"); assert.equal(start.args.expectedRevision, before.revision);
    assert.equal(result.calls.filter(call => call.command === "orchestration_schedule_current").length, 0);
    assert.deepEqual([result.flow.enabled, result.flow.publishedVersionId, result.flow.nextRuns, result.flow.definition.nodes.find(node => node.type === "start").config.trigger],
      [before.enabled, before.publishedVersionId, before.nextRuns, "cron"]);
    measurements.push({ type: "cron-failed-rerun", before, ...result });
  }, page);
  await check("rerun-save-failure-preserves-input", async () => {
    await open("/panel.html", { scene: "state-failed" }); await page.evaluate(() => window.CR143Panel.options({ failSave: true }));
    await page.getByRole("button", { name: "流程", exact: true }).click(); await page.getByRole("textbox", { name: "任务名称", exact: true }).fill("保存失败仍保留此名称");
    await page.getByRole("button", { name: "运行记录", exact: true }).click(); await page.getByRole("button", { name: "重新运行", exact: true }).click();
    await page.getByText(/隔离夹具：保存失败/).first().waitFor();
    assert.equal(await page.evaluate(() => window.CR143Panel.calls.filter(call => call.command === "orchestration_start").length), 0);
    await page.getByRole("button", { name: "流程", exact: true }).click(); assert.equal(await page.getByRole("textbox", { name: "任务名称", exact: true }).inputValue(), "保存失败仍保留此名称");
    await screenshot(page, "rerun-save-failed");
  }, page);
  await check("rerun-reuses-request-after-unknown-result", async () => {
    await open("/panel.html", { scene: "state-failed" }); await page.evaluate(() => window.CR143Panel.options({ failStart: true }));
    await page.getByRole("button", { name: "重新运行", exact: true }).click(); await page.getByText(/启动响应中断/).first().waitFor();
    await page.evaluate(() => window.CR143Panel.options({ failStart: false })); await page.getByRole("button", { name: "重新运行", exact: true }).click();
    await page.waitForFunction(() => window.CR143Panel.calls.filter(call => call.command === "orchestration_start").length === 2);
    const calls = await page.evaluate(() => window.CR143Panel.calls.filter(call => call.command === "orchestration_start"));
    assert.equal(calls[0].args.requestId, calls[1].args.requestId); assert.equal(calls[0].args.expectedRevision, calls[1].args.expectedRevision);
  }, page);
  for (const target of ["task", "project"]) for (const failStart of [false, true]) await check(`rerun-stale-result-${target}-${failStart ? "failure" : "success"}`, async () => {
    await page.setViewportSize({ width: 1440, height: 900 }); await open("/panel.html", { scene: "state-failed" });
    await page.evaluate(failStart => window.CR143Panel.options({ startDelay: 300, failStart }), failStart);
    await page.getByRole("button", { name: "重新运行", exact: true }).click();
    await page.waitForFunction(() => window.CR143Panel.calls.some(call => call.command === "orchestration_start"));
    if (target === "task") await page.locator(".orch143-task").filter({ hasText: "现有项目需求整理" }).click();
    else await page.evaluate(() => window.CR143Panel.switchProject("different-project"));
    await page.waitForTimeout(450);
    const text = await page.locator("body").innerText();
    assert.doesNotMatch(text, /启动响应中断|请核对当前流程配置后再运行/);
    assert.equal(await page.locator(".toast").count(), 0);
    if (target === "task") assert.equal(await page.getByRole("textbox", { name: "任务名称", exact: true }).inputValue(), "现有项目需求整理");
    else assert.equal(await page.getByRole("textbox", { name: "任务名称", exact: true }).count(), 0);
  }, page);
  for (const target of ["repeat-task", "another-run"]) for (const failStart of [false, true]) await check(`rerun-stale-focus-${target}-${failStart ? "failure" : "success"}`, async () => {
    await open("/panel.html", { scene: "state-failed" });
    await page.evaluate(failStart => window.CR143Panel.options({ startDelay: 300, failStart }), failStart);
    await page.getByRole("button", { name: "重新运行", exact: true }).click();
    await page.waitForFunction(() => window.CR143Panel.calls.some(call => call.command === "orchestration_start"));
    await page.evaluate(target => window.CR143Panel.focus({ flowId: "panel-flow-1", runId: target === "another-run" ? "state-other" : "state-original", nonce: 10 }), target);
    await page.waitForTimeout(450);
    assert.doesNotMatch(await page.locator("body").innerText(), /启动响应中断|请核对当前流程配置后再运行/);
    assert.equal(await page.locator(".toast").count(), 0);
    assert.equal(await page.getByLabel("选择运行记录").inputValue(), target === "another-run" ? "state-other" : "state-original");
  }, page);
  for (const stage of ["save", "validate"]) for (const target of ["task", "project"]) for (const failure of [false, true]) await check(`rerun-stale-${stage}-${target}-${failure ? "failure" : "success"}`, async () => {
    await open("/panel.html", { scene: "state-failed" });
    await page.evaluate(({ stage, failure }) => window.CR143Panel.options(stage === "save" ? { saveDelay: 300, failSave: failure } : { validateDelay: 300, validateFailure: failure }), { stage, failure });
    if (stage === "save") { await page.getByRole("button", { name: "流程", exact: true }).click(); await page.getByRole("textbox", { name: "任务名称", exact: true }).fill("旧任务待保存的名称"); await page.getByRole("button", { name: "运行记录", exact: true }).click(); }
    await page.getByRole("button", { name: "重新运行", exact: true }).click();
    await page.waitForFunction(stage => window.CR143Panel.calls.some(call => call.command === (stage === "save" ? "orchestration_flow_save" : "orchestration_flow_validate")), stage);
    if (target === "task") await page.locator(".orch143-task").filter({ hasText: "现有项目需求整理" }).click(); else await page.evaluate(() => window.CR143Panel.switchProject("different-project"));
    await page.waitForTimeout(450);
    assert.equal(await page.locator(".toast").count(), 0);
    assert.doesNotMatch(await page.locator("body").innerText(), /校验失败|项目已切换，原任务保存结果|请核对当前流程配置后再运行/);
    assert.equal(await page.evaluate(() => window.CR143Panel.calls.filter(call => call.command === "orchestration_start").length), 0);
  }, page);
  for (const stage of ["save", "validate", "start"]) for (const target of ["dropdown", "edit-tab"]) for (const failure of [false, true]) await check(`rerun-direct-navigation-${stage}-${target}-${failure ? "failure" : "success"}`, async () => {
    await open("/panel.html", { scene: "state-failed" });
    await page.evaluate(({ stage, failure }) => window.CR143Panel.options(stage === "save" ? { saveDelay: 300, failSave: failure } : stage === "validate" ? { validateDelay: 300, validateFailure: failure } : { startDelay: 300, failStart: failure }), { stage, failure });
    if (stage === "save") { await page.getByRole("button", { name: "流程", exact: true }).click(); await page.getByRole("textbox", { name: "任务名称", exact: true }).fill("直接切换仍保留名称"); await page.getByRole("button", { name: "运行记录", exact: true }).click(); }
    await page.getByRole("button", { name: "重新运行", exact: true }).click();
    await page.waitForFunction(stage => window.CR143Panel.calls.some(call => call.command === ({ save: "orchestration_flow_save", validate: "orchestration_flow_validate", start: "orchestration_start" })[stage]), stage);
    if (target === "dropdown") await page.getByLabel("选择运行记录").selectOption("state-other");
    else await page.getByRole("button", { name: "流程", exact: true }).click();
    await page.waitForTimeout(450);
    assert.equal(await page.locator(".toast").count(), 0);
    if (target === "dropdown") assert.equal(await page.getByLabel("选择运行记录").inputValue(), "state-other");
    else assert.equal(await page.locator(".orch143-canvas-shell").isVisible(), true);
    assert.equal(await page.evaluate(() => window.CR143Panel.calls.filter(call => call.command === "orchestration_start").length), stage === "start" ? 1 : 0);
  }, page);
  await check("no-page-errors-and-frozen-sources", async () => { assert.deepEqual(pageErrors, []); assert.deepEqual(await fingerprint(), hashes); }, page);
} catch (error) { fatal = String(error); console.error(fatal); }
finally {
  await browser?.close(); server.closeAllConnections(); await new Promise(resolve => server.close(resolve));
  await writeFile(join(output, "results.json"), JSON.stringify({ executedAt: new Date().toISOString(), fixture: "正式组件＋合成IPC；任务来自有效可操作设计，不使用真实模型、CLI或用户数据", environment: { browser: browserVersion, deviceScaleFactor: 1, timezone: "Asia/Shanghai" },
    designVersion: "UI-CR143-v1.1来源增量继承v1", scrollVersion: "UI-CR049-v1/700ms", hashes, passed: checks.filter(item => item.status === "passed").length, failed: checks.filter(item => item.status !== "passed").length, fatal, pageErrors, checks, measurements, images,
    limitations: "本脚本是必要组件与导航状态验证；动态滑块视觉、真实IPC/进程、原生最终同条件视觉由根执行，不据DOM/bounds宣称全量视觉通过。" }, null, 2));
  if (fatal || checks.some(item => item.status !== "passed")) process.exitCode = 1;
}
