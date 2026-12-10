import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { existsSync } from "node:fs";
import { mkdir, readFile, writeFile } from "node:fs/promises";
import { createServer } from "node:http";
import { homedir } from "node:os";
import { extname, join, resolve, sep } from "node:path";
import { pathToFileURL } from "node:url";
import { build } from "esbuild";

const root = resolve(import.meta.dirname, "..");
const out = join(root, "docs/Test/cr143-run-software");
const uiRoot = join(root, "docs/UI");
const fixedTime = new Date("2026-12-07T18:05:13+08:00");
const desktop = { width: 1440, height: 900 };
const narrow = { width: 390, height: 640 };
const projectId = "cr143-isolated-project";
const sourceFiles = ["RunView.tsx", "RunNodePopover.tsx", "NodeSession.tsx", "FlowCanvas.tsx", "types.ts", "cr143-run.css", "orchestration.css", "cr143.css"];
const contentTypes = { ".html": "text/html; charset=utf-8", ".css": "text/css; charset=utf-8", ".js": "text/javascript; charset=utf-8", ".png": "image/png", ".svg": "image/svg+xml" };
const checks = [], screenshots = [], measurements = [], pageErrors = [];
const requests = [];
const checkPattern = process.env.CR143_RUN_CHECK_PATTERN ? new RegExp(process.env.CR143_RUN_CHECK_PATTERN) : null;
const read = path => readFile(join(root, path));
const sha = buffer => createHash("sha256").update(buffer).digest("hex");
const fixtureHtml = await read("scripts/cr143-run-harness.html");
const parentBaselinePath = "docs/Test/cr143-design/baseline.json";
const parentBaseline = JSON.parse((await read(parentBaselinePath)).toString());
const designIncrementPath = "docs/Test/cr143-design-v1_1-baseline.json";
const designIncrement = JSON.parse((await read(designIncrementPath)).toString());
assert.equal(designIncrement.parentVersion, parentBaseline.version, "设计增量须明确继承当前运行布局基线");
assert.equal(designIncrement.parentBaseline, "cr143-design/baseline.json");
const inheritedFiles = new Set([...parentBaseline.primaryResources, ...parentBaseline.inheritedResources].map(entry => entry.file));
for (const entry of designIncrement.resources) assert.ok(inheritedFiles.has(entry.file), `增量资源缺少父基线：${entry.file}`);
const overlayResources = resources => resources.map(entry => designIncrement.resources.find(update => update.file === entry.file) ?? entry);
const designBaseline = { ...parentBaseline, version: designIncrement.version, parentVersion: parentBaseline.version, scope: designIncrement.scope,
  primaryResources: overlayResources(parentBaseline.primaryResources), inheritedResources: overlayResources(parentBaseline.inheritedResources) };
for (const entry of [...designBaseline.primaryResources, ...designBaseline.inheritedResources]) assert.equal(sha(await read(entry.file)), entry.sha256, entry.file);
const sourcePaths = [...sourceFiles.map(file => `src/modules/orchestration/${file}`), "src/components/scrollbar.ts", "src/components/icons.tsx", "src/components/ui.tsx", "public/ui/icon-sprite.svg", "src/theme/base.css", "src/modules/chat/MessageList.tsx", "src/modules/chat/chat.css", "src/modules/chat/chat-reading-column.css", "src/modules/chat/message-zcode.css", "src/modules/chat/messagePresentation.ts", "src/modules/chat/sessionRuntime.ts", "scripts/cr143-run-harness.html", "scripts/cr143-run-harness.tsx", "scripts/cr143-run-check.mjs"];
const sourceFingerprints = async () => Object.fromEntries(await Promise.all(sourcePaths.map(async file => [file, sha(await read(file))])));
const hashes = await sourceFingerprints();

const playwrightModule = process.env.CR143_PLAYWRIGHT_MODULE;
const cachedPlaywright = join(homedir(), "AppData/Local/npm-cache/_npx/e41f203b7505f1fb/node_modules/playwright/index.mjs");
const { chromium } = await import(playwrightModule ? pathToFileURL(resolve(playwrightModule)).href : existsSync(cachedPlaywright) ? pathToFileURL(cachedPlaywright).href : "playwright");
const executablePath = [process.env.CR143_CHROME_PATH, "C:/Program Files/Google/Chrome/Application/chrome.exe", "C:/Program Files (x86)/Microsoft/Edge/Application/msedge.exe"].find(path => path && existsSync(path));
const bundle = await build({ absWorkingDir: root, entryPoints: ["scripts/cr143-run-harness.tsx"], bundle: true, platform: "browser", format: "esm", outdir: ".cr143-run-verification", write: false, jsx: "automatic", logLevel: "error" });
const files = new Map(bundle.outputFiles.map(file => [`/${file.path.split(/[\\/]/).at(-1)}`, file.contents]));
const server = createServer(async (request, response) => {
  try {
    const path = decodeURIComponent(new URL(request.url, "http://localhost").pathname);
    requests.push(path);
    if (process.env.CR143_RUN_DEBUG) console.log("读取资源", path);
    const designFile = path.startsWith("/docs/UI/") ? resolve(uiRoot, path.slice("/docs/UI/".length)) : "";
    const publicAsset = path === "/ui/icon-sprite.svg" ? await read("public/ui/icon-sprite.svg") : null;
    const body = path === "/fixture.html" ? fixtureHtml : files.get(path) ?? publicAsset ?? (designFile.startsWith(`${uiRoot}${sep}`) ? await readFile(designFile) : null);
    if (!body) { response.writeHead(404).end(); return; }
    response.writeHead(200, { "Content-Type": contentTypes[extname(path)] ?? "application/octet-stream" }).end(body);
  } catch {
    response.writeHead(404).end();
  }
});
await mkdir(out, { recursive: true });
await new Promise(resolve => server.listen(0, "127.0.0.1", resolve));
const origin = `http://127.0.0.1:${server.address().port}`;
let browser;
let fatal;
let browserVersion;

function toFixture(source) {
  const time = fixedTime.getTime();
  const flows = source.tasks.map((task, index) => ({
    id: `isolated-flow-${index + 1}`, projectId, name: task.name, scope: "code", description: task.description,
    revision: task.revision, enabled: task.enabled, publishedVersionId: null, versionNo: null,
    trigger: task.schedule.mode, cron: null, nextRuns: [], lastStatus: null, lastStartedAt: null, updatedAt: time, direction: "forward",
  }));
  const task = source.tasks[0];
  const snapshot = task.run.snapshot;
  const types = { start: "start", execution: "exec", review: "review", decision: "branch", merge: "join", end: "end" };
  const knownStatus = status => status === "success" ? "succeeded" : status;
  const definition = {
    schemaVersion: 1, direction: "forward", origin: "manual",
    nodes: snapshot.nodes.map((node, index) => ({
      id: node.id, type: types[node.kind], title: node.title, x: 0, y: index * 125,
      config: node.kind === "start" ? { trigger: snapshot.schedule.mode, timezone: snapshot.schedule.timezone }
        : node.kind === "decision" ? { source: "review", expression: 'verdict == "pass"', maxReturns: node.maxReturns }
        : node.kind === "end" ? { status: "succeeded" }
        : { cli: node.cli, model: node.model, effort: node.effort, prompt: node.prompt, inputMaterials: node.input, referenceInfo: node.reference, outputName: node.output,
          ...(node.kind === "review" ? { members: node.reviewers.map((member, memberIndex) => ({ cli: member.cli, model: member.model, role: member.prompt, id: String(memberIndex + 1), effort: node.effort })) } : {}) },
    })),
    edges: snapshot.edges.map((edge, index) => ({ id: `edge-${index + 1}`, from: edge.from, to: edge.to, kind: edge.type === "return" ? "return" : undefined, condition: edge.label === "通过" ? "true" : undefined })),
  };
  const nodes = definition.nodes.map(node => {
    const status = knownStatus(task.run.statuses[node.id]);
    const hasOutput = status === "succeeded" && ["exec", "review"].includes(node.type);
    return {
      id: `isolated-attempt-${node.id}-1`, nodeId: node.id, title: node.title, type: node.type, config: node.config,
      status, attempt: 1, reason: null, failureClass: null, startedAt: status === "pending" ? null : time, endedAt: status === "succeeded" ? time : null,
      executionTaskId: null, executionAttemptId: null, output: hasOutput ? "本节点工作结果\n\n已完成范围内的资料整理，记录执行依据与未解决事项。" : null,
      input: null, consumed: [], usage: { inputTokens: null, outputTokens: null, cacheTokens: null, cost: null },
      artifact: hasOutput ? { name: node.config.outputName, description: "已完成范围内的资料整理，记录执行依据与未解决事项。", path: node.config.outputName, createdAt: time } : null, review: null,
    };
  });
  const current = {
    id: "isolated-run-current", projectId, flowId: flows[0].id, name: task.name, versionId: "isolated-v1", versionNo: 1,
    trigger: task.schedule.mode, status: "running", plannedAt: null, startedAt: time, endedAt: null, createdAt: time, reason: null,
    completed: nodes.filter(node => node.status === "succeeded").length, total: nodes.length, tokens: null, cost: null,
    definition, nodes, history: [], events: [], edges: Object.fromEntries(definition.edges.map(edge => [edge.id, "active"])),
  };
  const previous = { ...structuredClone(current), id: "isolated-run-previous", status: "succeeded", startedAt: time - 60000, endedAt: time - 20000 };
  previous.nodes = previous.nodes.map(node => ({ ...node, id: `${node.id}-old-run`, status: "succeeded" }));
  return { flows, runs: [current, previous], capturedAt: time };
}

const designPath = "/docs/UI/orchestration-cr143/index.html";
const fixturePath = "/fixture.html";
async function capture(page, name, clip) {
  const image = await page.screenshot({ path: join(out, `${name}.png`), ...(clip ? { clip } : {}) });
  screenshots.push({ file: `${name}.png`, sha256: sha(image), viewport: page.viewportSize(), ...(clip ? { clip } : {}) });
  return image;
}

async function record(name, work, page) {
  if (checkPattern && !checkPattern.test(name)) return;
  try {
    await work();
    checks.push({ name, status: "passed" });
    console.log(`通过 ${name}`);
  } catch (error) {
    checks.push({ name, status: "failed", error: String(error) });
    console.error(`失败 ${name}\n${String(error)}`);
    if (page) await capture(page, `failed-${name}`).catch(() => undefined);
  }
}

const software = {
  path: fixturePath, root: '[data-testid="orchestration-runs"]', node: id => `button[data-node-id="${id}"]`, graph: ".orch-flow-scroll",
  popover: ".cr143-run-popover", popoverBody: ".cr143-run-popover-body", session: ".cr143-session-page", sessionBody: ".cr143-archive-stream",
  openSession: ".cr143-run-popover-foot button.primary", back: ".cr143-session-head button", zoomIn: '[aria-label="放大画布"]',
};
const design = {
  path: designPath, root: ".canvas-shell", node: id => `button[data-node="${id}"]`, graph: ".graph-scroll",
  popover: ".popover", popoverBody: ".popover-body", session: ".session-page", sessionBody: ".session-body",
  openSession: '[data-action="session"]', back: '[data-action="back-session"]', zoomIn: '[data-action="zoom-in"]',
};

async function open(page, target, query = {}) {
  const params = new URLSearchParams({ scene: "run", fresh: "1", theme: "light", ...query });
  await page.goto(`${origin}${target.path}?${params}`, { waitUntil: "domcontentloaded" });
  await page.locator(target.root).waitFor();
}

async function openNode(page, target, id = "work") {
  const node = page.locator(target.node(id));
  await node.click();
  await page.locator(target.popover).waitFor();
  return node;
}

async function openSession(page, target) {
  await page.locator(target.openSession).click();
  await page.locator(target.session).waitFor();
}

async function waitForText(locator, expression) {
  await locator.getByText(expression).first().waitFor();
}

async function verifySessionMessages(page) {
  const session = page.locator(software.session);
  await waitForText(session, /结果包含本次处理的内容、依据与未解决事项/);
  const process = session.locator(".chat-turn-process");
  if (await process.count()) await process.locator(":scope > summary").click();
  await waitForText(session, /已核对当前任务的范围与上游输出/);
}

const scrollView = locator => locator.evaluate(element => ({
  top: element.scrollTop, left: element.scrollLeft, scale: element.dataset.scale ?? null,
  clientWidth: element.clientWidth, offsetWidth: element.offsetWidth, color: getComputedStyle(element).scrollbarColor,
  active: element.classList.contains("scrollbar-active"),
  activeAncestors: Array.from((function* ancestors() { for (let parent = element.parentElement; parent; parent = parent.parentElement) yield parent; })()).filter(parent => parent.classList.contains("scrollbar-active")).map(parent => parent.className),
}));
const uncolored = value => /^(?:rgba\(0, 0, 0, 0\)|transparent) (?:rgba\(0, 0, 0, 0\)|transparent)$/.test(value);

async function samePosition(page, locator, previous, label) {
  await page.waitForFunction(({ selector, previous }) => {
    const element = document.querySelector(selector);
    return element && element.getClientRects().length && element.scrollLeft === previous.left && element.scrollTop === previous.top && (element.dataset.scale ?? null) === previous.scale;
  }, { selector: software.graph, previous });
  const current = await scrollView(locator);
  assert.deepEqual([current.top, current.left, current.scale], [previous.top, previous.left, previous.scale], label);
}

async function pixelDifference(page, active, stopped, dark) {
  return page.evaluate(async ({ active, stopped, dark }) => {
    async function pixels(data) {
      const image = new Image();
      image.src = `data:image/png;base64,${data}`;
      await image.decode();
      const canvas = document.createElement("canvas");
      canvas.width = image.width;
      canvas.height = image.height;
      const context = canvas.getContext("2d");
      context.drawImage(image, 0, 0);
      return context.getImageData(0, 0, image.width, image.height).data;
    }
    const activePixels = await pixels(active), stoppedPixels = await pixels(stopped);
    const color = dark ? [125, 135, 148] : [164, 171, 181];
    let changed = 0, matchingThumb = 0;
    for (let index = 0; index < activePixels.length; index += 4) {
      const distance = [0, 1, 2].reduce((sum, offset) => sum + Math.abs(activePixels[index + offset] - stoppedPixels[index + offset]), 0);
      if (distance > 14) {
        changed++;
        if (color.every((channel, offset) => Math.abs(activePixels[index + offset] - channel) <= 4)) matchingThumb++;
      }
    }
    return { changed, matchingThumb };
  }, { active: active.toString("base64"), stopped: stopped.toString("base64"), dark });
}

async function scrollSequence(page, selector, label, theme) {
  const element = page.locator(selector);
  await element.waitFor();
  const available = await element.evaluate(container => {
    container.scrollTop = 0;
    return container.scrollHeight - container.clientHeight;
  });
  assert.ok(available > 12, `${label} 可滚动正文高度 ${available}px`);
  await page.waitForFunction(selector => !document.querySelector(selector)?.classList.contains("scrollbar-active"), selector);
  const idle = await scrollView(element);
  assert.equal(idle.active, false);
  assert.ok(uncolored(idle.color), idle.color);
  await capture(page, `${label}-idle`);
  await element.hover({ position: { x: 18, y: 18 } });
  await page.waitForTimeout(120);
  const hovered = await scrollView(element);
  assert.equal(hovered.active, false);
  assert.ok(uncolored(hovered.color), hovered.color);
  await capture(page, `${label}-hover`);
  const step = Math.max(2, Math.min(26, Math.floor(available / 6)));
  await page.mouse.wheel(0, step);
  await page.waitForFunction(selector => document.querySelector(selector)?.classList.contains("scrollbar-active"), selector);
  const started = await scrollView(element);
  assert.ok(started.top > 0);
  assert.ok(!uncolored(started.color));
  assert.deepEqual(started.activeAncestors, []);
  await capture(page, `${label}-active`);
  for (let index = 0; index < 3; index++) {
    await page.waitForTimeout(260);
    await page.mouse.wheel(0, step);
  }
  await page.waitForTimeout(85);
  const ongoing = await scrollView(element);
  assert.equal(ongoing.active, true);
  assert.ok(ongoing.top > started.top);
  assert.deepEqual(ongoing.activeAncestors, []);
  await capture(page, `${label}-continuous`);
  const bounds = await element.boundingBox();
  const viewport = page.viewportSize();
  assert.ok(bounds && viewport, `${label} 滚动区域必须可见`);
  const clip = { x: Math.max(0, Math.floor(Math.min(bounds.x + bounds.width, viewport.width) - 12)), y: Math.max(0, Math.ceil(bounds.y + 4)), width: 12, height: Math.floor(Math.min(bounds.y + bounds.height, viewport.height) - Math.max(0, bounds.y) - 8) };
  const activeThumb = await capture(page, `${label}-thumb-active`, clip);
  await page.waitForTimeout(760);
  const stopped = await scrollView(element);
  assert.equal(stopped.active, false);
  assert.ok(uncolored(stopped.color), stopped.color);
  assert.deepEqual([stopped.top, stopped.clientWidth, stopped.offsetWidth], [ongoing.top, idle.clientWidth, idle.offsetWidth]);
  await capture(page, `${label}-stopped`);
  const stoppedThumb = await capture(page, `${label}-thumb-stopped`, clip);
  const pixels = await pixelDifference(page, activeThumb, stoppedThumb, theme === "dark");
  measurements.push({ label, available, idle, hovered, started, ongoing, stopped, pixels });
  assert.ok(pixels.matchingThumb >= 4, `${label} 滑块像素证据不足 ${JSON.stringify(pixels)}`);
}

try {
  browser = await chromium.launch({ executablePath, headless: true, ignoreDefaultArgs: ["--hide-scrollbars"], args: ["--no-proxy-server", "--disable-background-networking"] });
  browserVersion = browser.version();
  const context = await browser.newContext({ viewport: desktop, locale: "zh-CN", timezoneId: "Asia/Shanghai", deviceScaleFactor: 1 });
  await context.route("**/*", route => route.request().url().startsWith(origin + "/") ? route.continue() : route.abort());
  const page = await context.newPage();
  page.on("pageerror", error => pageErrors.push(error.message));
  if (process.env.CR143_RUN_DEBUG) {
    page.on("console", message => console.log("浏览器", message.text()));
    page.on("response", response => console.log("返回资源", response.status(), response.url()));
  }
  page.setDefaultTimeout(8000);
  page.setDefaultNavigationTimeout(25000);
  await page.clock.setFixedTime(fixedTime);
  await open(page, design);
  const source = await page.evaluate(() => window.CR143.getState());
  const fixtureData = toFixture(source);
  await page.addInitScript(value => { window.__CR143_FIXTURE__ = value; }, fixtureData);

  await record("SC-143-07-states", async () => {
    await open(page, software, { scene: "all-states" });
    const graph = page.locator(software.graph);
    await graph.waitFor();
    const nodes = await graph.locator("button[data-node-id]").evaluateAll(items => items.map(element => ({ status: element.dataset.st, label: element.querySelector(".orch-flow-state")?.textContent, border: getComputedStyle(element).borderTopColor, foreground: getComputedStyle(element.querySelector(".orch-flow-state")).color })));
    assert.deepEqual(nodes.map(node => node.status), ["pending", "running", "succeeded", "failed", "skipped", "cancelled", "rework"]);
    assert.ok(nodes.every(node => node.label?.trim()));
    assert.ok(new Set(nodes.map(node => `${node.border}:${node.foreground}`)).size >= 4, JSON.stringify(nodes));
    const text = await page.locator(software.root).innerText();
    assert.doesNotMatch(text, /事件时间线|节点进度|候选与质量/);
    assert.equal(await graph.getByText("不通过 · 返回修改", { exact: true }).count(), 1);
    measurements.push({ label: "node-states", nodes });
    await capture(page, "software-all-states");
  }, page);

  await record("SC-143-08-attempt-output", async () => {
    await open(page, software, { attempts: "1" });
    await openNode(page, software);
    const popover = page.locator(software.popover);
    const attempt = popover.getByLabel("选择节点尝试");
    assert.match(await popover.innerText(), /第二次尝试/);
    await attempt.selectOption("isolated-attempt-work-1-previous");
    const text = await popover.innerText();
    assert.match(text, /第一次尝试/);
    assert.match(text, /输入资料[\s\S]*当前项目资料[\s\S]*参考信息[\s\S]*项目设计与约定/);
    assert.match(text, /输出结果[\s\S]*实现任务\.md[\s\S]*已完成范围内的资料整理[\s\S]*来源：实现任务[\s\S]*2026-12-07/);
    assert.doesNotMatch(text, /artifactJson|manifestHash|consumedJson/);
    await popover.getByRole("button", { name: "查看结果", exact: true }).click();
    await waitForText(popover, "历史尝试已有最终结果。");
    await openSession(page, software);
    await waitForText(page.locator(software.session), "历史尝试提示词，只属于第一次尝试。");
    const calls = await page.evaluate(() => window.__CR143_RUN_HARNESS__.calls);
    assert.ok(calls.some(call => call.command === "orchestration_node_messages" && call.args.projectId === projectId && call.args.runId === "isolated-run-current" && call.args.nodeRunId === "isolated-attempt-work-1-previous"));
  }, page);

  await record("SC-143-08-review-prompt-and-structure", async () => {
    await open(page, software, { scene: "success" });
    await openNode(page, software, "review");
    const popover = page.locator(software.popover);
    const prompts = popover.locator(".cr143-reviewer-prompts details");
    assert.equal(await prompts.count(), 2);
    await prompts.first().locator("summary").click();
    await waitForText(popover, "复核实现正确性与需求覆盖。");
    await popover.getByRole("button", { name: "关闭节点信息" }).click();
    await openNode(page, software, "end");
    await waitForText(page.locator(software.popover), /此节点暂无 CLI 会话/);
    assert.equal(await page.locator(software.popover).getByRole("button", { name: /查看会话/ }).count(), 0);
    await capture(page, "software-structure-output-no-cli-session");
  }, page);

  await record("SC-143-09-session-return", async () => {
    await page.setViewportSize({ width: 390, height: 844 });
    await open(page, software, { theme: "dark" });
    const graph = page.locator(software.graph);
    await graph.waitFor();
    await page.locator(software.zoomIn).click();
    const node = await openNode(page, software, "work");
    // 先明确建立非零双轴视口，再验证返回。点击一个原本可见的上方节点不会自行纵向滚动。
    await graph.evaluate(element => {
      element.scrollLeft = Math.min(135, element.scrollWidth - element.clientWidth);
      element.scrollTop = Math.min(180, element.scrollHeight - element.clientHeight);
    });
    await page.waitForFunction(selector => document.querySelector(selector)?.scrollTop > 0 && document.querySelector(selector)?.scrollLeft > 0, software.graph);
    const previous = await scrollView(graph);
    assert.ok(previous.top > 0 && previous.left > 0 && Number(previous.scale) > 100, JSON.stringify(previous));
    const selectedRun = await page.getByLabel("选择运行记录").inputValue();
    for (const action of ["button", "browser"]) {
      await openSession(page, software);
      const session = page.locator(software.session);
      await waitForText(session, "只读");
      await verifySessionMessages(page);
      assert.equal(await session.locator("textarea, [contenteditable=true]").count(), 0);
      assert.equal(await graph.isVisible(), false);
      assert.equal(await page.locator(".fixture-sidebar").isVisible(), false);
      if (action === "button") await page.locator(software.back).click();
      else await page.evaluate(() => history.back());
      await page.locator(software.popover).waitFor();
      await samePosition(page, graph, previous, action);
      assert.equal(await page.getByLabel("选择运行记录").inputValue(), selectedRun);
      assert.equal(await node.getAttribute("aria-pressed"), "true");
      await capture(page, `software-return-${action}`);
    }
  }, page);

  for (const mode of ["missing", "final", "error", "foreign"]) await record(`SC-143-09-messages-${mode}`, async () => {
    await open(page, software, { messages: mode });
    await openNode(page, software);
    const popover = page.locator(software.popover);
    if (mode === "final") {
      await openSession(page, software);
      const session = page.locator(software.session);
      await waitForText(session, /未记录中间过程/);
      await waitForText(session, /本节点工作结果/);
      assert.doesNotMatch(await session.innerText(), /已核对当前任务的范围与上游输出/);
    } else {
      await waitForText(popover, mode === "missing" ? /暂无 CLI 会话/ : /会话读取失败/);
      assert.equal(await popover.getByRole("button", { name: /查看会话/ }).count(), 0);
    }
    await capture(page, `software-messages-${mode}`);
  }, page);

  for (const tools of ["full", "orphan", "partial", "interleaved", "failed"]) await record(`SC-143-09-tools-${tools}`, async () => {
    await open(page, software, { tools });
    await openNode(page, software);
    await openSession(page, software);
    await verifySessionMessages(page);
    const stream = page.locator(software.sessionBody);
    const blocks = stream.locator(".cr143-archive-tool");
    const first = blocks.first();
    if (tools === "orphan") {
      await waitForText(first, /来源调用未记录/);
    } else if (tools === "partial") {
      await waitForText(first, /结果未返回/);
    } else if (tools === "interleaved") {
      await waitForText(first, /结果见下方/);
      const order = await stream.locator(":scope > [data-message-id]").evaluateAll(elements => elements.map(element => element.dataset.messageId));
      assert.deepEqual(order.slice(0, 5), [0, 1, 2, 3, 4].map(index => `isolated-attempt-work-1:message:${index}`));
    } else if (tools === "failed") {
      assert.equal(await first.getAttribute("class"), "cr143-archive-tool failed");
      await waitForText(first, /失败/);
    }
    const resultBlock = tools === "interleaved" ? blocks.nth(1) : first;
    await resultBlock.locator("details > summary").click();
    if (tools === "partial") await waitForText(resultBlock, /此调用尚未记录工具结果/);
    else await waitForText(resultBlock, tools === "failed" ? "隔离夹具：文件读取失败。" : "已读取输入资料：当前项目资料");
    await capture(page, `software-tools-${tools}`);
  }, page);

  for (const scene of ["empty", "loading", "error", "detail-error", "foreign", "detail-foreign"]) await record(`SC-143-07-${scene}`, async () => {
    await open(page, software, { scene });
    const expected = { empty: /还没有运行记录/, loading: /正在读取运行详情/, error: /运行记录读取或操作失败/, "detail-error": /无法读取运行详情/, foreign: /运行记录不属于当前项目或流程/, "detail-foreign": /运行详情不属于当前项目或流程/ }[scene];
    await waitForText(page.locator(software.root), expected);
    await capture(page, `software-${scene}`);
  }, page);

  for (const [width, height] of [[1440, 900], [1280, 720], [390, 844]]) for (const theme of ["light", "dark"]) await record(`SC-143-26-pair-${width}-${theme}`, async () => {
    await page.setViewportSize({ width, height });
    for (const [name, target] of [["design", design], ["software", software]]) {
      await open(page, target, { theme });
      await page.locator(target.graph).waitFor();
      await capture(page, `${name}-${width}-${theme}-graph`);
      await openNode(page, target);
      const popup = await page.locator(target.popover).boundingBox();
      assert.ok(popup && popup.x >= 0 && popup.x + popup.width <= width && popup.y + popup.height <= height, JSON.stringify(popup));
      await capture(page, `${name}-${width}-${theme}-popover`);
      await openSession(page, target);
      await page.locator(target.sessionBody).waitFor();
      if (target === software) await verifySessionMessages(page);
      await capture(page, `${name}-${width}-${theme}-session`);
    }
  }, page);

  for (const scene of ["rework", "failed", "success", "cancelled"]) await record(`SC-143-07-pair-${scene}`, async () => {
    await page.setViewportSize(desktop);
    for (const [name, target] of [["design", design], ["software", software]]) {
      await open(page, target, { scene });
      await page.locator(target.graph).waitFor();
      await capture(page, `${name}-${scene}-graph`);
      if (scene === "failed") {
        await openNode(page, target, "verify");
        await capture(page, `${name}-${scene}-popover`);
      }
    }
  }, page);

  for (const theme of ["light", "dark"]) for (const [name, target] of [["design", design], ["software", software]]) for (const area of ["graph", "popover", "session"]) {
    const label = `${name}-${theme}-scroll-${area}`;
    await record(`SC-143-11-${label}`, async () => {
      await page.setViewportSize(narrow);
      await open(page, target, { theme });
      await page.locator(target.graph).waitFor();
      if (area !== "graph") await openNode(page, target);
      if (area === "session") await openSession(page, target);
      const selector = area === "graph" ? target.graph : area === "popover" ? target.popoverBody : target.sessionBody;
      await scrollSequence(page, selector, label, theme);
    }, page);
  }
  for (const theme of ["light", "dark"]) await record(`SC-143-11-software-${theme}-nested-tool-result`, async () => {
    await page.setViewportSize(narrow);
    await open(page, software, { theme, longtool: "1" });
    await openNode(page, software);
    await openSession(page, software);
    await verifySessionMessages(page);
    const tool = page.locator('.cr143-archive-tool[data-tool-id="isolated-attempt-work-1:read"]');
    await tool.locator("details > summary").click();
    const selector = '.cr143-archive-tool[data-tool-id="isolated-attempt-work-1:read"] pre[aria-label="实际工具结果"]';
    await page.locator(selector).scrollIntoViewIfNeeded();
    await page.waitForFunction(() => document.querySelectorAll(".scrollbar-active").length === 0);
    await scrollSequence(page, selector, `software-${theme}-nested-tool-result`, theme);
  }, page);
  await record("isolated-requests-no-page-errors", async () => {
    assert.deepEqual(pageErrors, []);
    assert.deepEqual(hashes, await sourceFingerprints(), "正式组件或校验代码在执行中变化，需要复跑证据");
  }, page);
} catch (error) {
  fatal = String(error);
  console.error(fatal);
} finally {
  await browser?.close();
  server.closeAllConnections();
  await new Promise(resolve => server.close(resolve));
  const passed = checks.filter(check => check.status === "passed").length;
  const failed = checks.length - passed;
  await writeFile(join(out, "results.json"), JSON.stringify({
    executedAt: new Date().toISOString(), designVersion: designBaseline.version, parentVersion: designBaseline.parentVersion,
    sourceScope: designBaseline.scope, parentBaseline: parentBaselinePath, incrementBaseline: designIncrementPath,
    designHashes: [...designBaseline.primaryResources, ...designBaseline.inheritedResources], hashes,
    fixture: "正式运行组件与合成 IPC，结构与内容来自同一可操作原型，项目页壳与模型消息均为隔离夹具。",
    environment: { browser: browserVersion, platform: process.platform, deviceScaleFactor: 1, timeZone: "Asia/Shanghai", time: fixedTime.toISOString() },
    checkPattern: checkPattern?.source ?? null,
    passed, failed, fatal, pageErrors, checks, measurements, screenshots, requests, visualReview: "图、浮层和会话配对截图供目视对照。滚动另做滑块像素差检查。",
  }, null, 2));
  console.log(`${passed} 项通过，${failed} 项失败，${screenshots.length} 份截图，${pageErrors.length} 页面异常。`);
  if (fatal || failed) process.exitCode = 1;
}
