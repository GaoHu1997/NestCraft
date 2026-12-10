import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { readFile, writeFile, mkdir } from "node:fs/promises";
import { createServer } from "node:http";
import { extname, join, resolve, sep } from "node:path";
import { build } from "esbuild";
import { chromium } from "file:///C:/Users/gaohu/AppData/Local/npm-cache/_npx/e41f203b7505f1fb/node_modules/playwright/index.mjs";

const root = resolve(import.meta.dirname, ".."), output = join(root, "docs/Test/cr143-panel-component");
const sha = data => createHash("sha256").update(data).digest("hex");
const baseline = JSON.parse(await readFile(join(root, "docs/Test/cr143-design/baseline.json"), "utf8"));
const sourceBaseline = JSON.parse(await readFile(join(root, "docs/Test/cr143-design-v1_1-baseline.json"), "utf8"));
const adoptedDesign = [...sourceBaseline.resources, ...baseline.inheritedResources];
for (const item of adoptedDesign) assert.equal(sha(await readFile(join(root, item.file))), item.sha256, item.file);
const sourcePaths = ["OrchestrationPanel.tsx", "FlowCanvas.tsx", "draft-save.ts", "templates.ts", "flow-edit.ts", "NodeInspector.tsx", "CronEditor.tsx", "cron-form.ts", "requirement-source.tsx", "cr143.css", "cr143-node.css"].map(file => `src/modules/orchestration/${file}`);
const fingerprints = async () => Object.fromEntries(await Promise.all(sourcePaths.map(async file => [file, sha(await readFile(join(root, file)))])));
const hashes = await fingerprints(), checks = [], screenshots = [], pageErrors = [], measurements = [];
const pattern = process.env.CR143_PANEL_CHECK_PATTERN ? new RegExp(process.env.CR143_PANEL_CHECK_PATTERN) : null;
await mkdir(output, { recursive: true });
const bundle = await build({ absWorkingDir: root, entryPoints: ["scripts/cr143-panel-harness.tsx"], bundle: true, format: "esm", jsx: "automatic", platform: "browser", outdir: "docs/tmp/cr143-panel", write: false, alias: { "@": join(root, "src") }, logLevel: "error" });
const bundled = new Map(bundle.outputFiles.map(file => ["/" + file.path.split(/[\\/]/).at(-1), file.contents]));
const html = await readFile(join(root, "scripts/cr143-panel-harness.html"));
const server = createServer(async (request, response) => {
  try {
    const path = decodeURIComponent(new URL(request.url, "http://localhost").pathname);
    const resolved = resolve(root, path.startsWith("/ui/") ? "public/" + path.slice(1) : "." + path);
    const data = path === "/fixture.html" ? html : bundled.get(path) ?? (resolved.startsWith(root + sep) ? await readFile(resolved) : null);
    if (!data) { response.writeHead(404).end(); return; }
    response.writeHead(200, { "Content-Type": ({ ".html": "text/html; charset=utf-8", ".css": "text/css; charset=utf-8", ".js": "text/javascript; charset=utf-8", ".svg": "image/svg+xml", ".png": "image/png" })[extname(path)] ?? "application/octet-stream" }).end(data);
  } catch { response.writeHead(404).end(); }
});
await new Promise(resolve => server.listen(0, "127.0.0.1", resolve));
const origin = `http://127.0.0.1:${server.address().port}`;
let browser, fatal = null, version;
const capture = async (page, name) => { const image = await page.screenshot({ path: join(output, name + ".png"), timeout: 30000 }); screenshots.push({ name, viewport: page.viewportSize(), sha256: sha(image) }); };
const record = async (name, work, page) => {
  if (pattern && !pattern.test(name)) return;
  try { await work(); checks.push({ name, status: "passed" }); console.log("通过", name); }
  catch (error) { checks.push({ name, status: "failed", error: String(error) }); console.error("失败", name, error); await capture(page, "failure-" + name).catch(() => undefined); }
};
const title = page => page.getByRole("textbox", { name: "任务名称", exact: true });
const saved = page => page.locator(".orch143-save").filter({ hasText: "已自动保存" });
const drawer = page => page.locator(".orch-cr143-node");
const latestCalls = (page, command) => page.evaluate(command => window.CR143Panel.calls.filter(call => call.command === command), command);
const openNode = async (page, id) => { await page.locator(`button[data-node-id="${id}"]`).click(); await drawer(page).waitFor(); };
const readScroll = locator => locator.evaluate(element => ({ top: element.scrollTop, left: element.scrollLeft, active: element.classList.contains("scrollbar-active"), width: element.clientWidth, color: getComputedStyle(element).scrollbarColor, ancestors: [...(function*(){for (let parent = element.parentElement; parent; parent = parent.parentElement) yield parent;})()].filter(parent => parent.classList.contains("scrollbar-active")).length }));
async function scrolling(page, locator, label) {
  await locator.evaluate(element => { element.scrollTop = 0; });
  await page.waitForTimeout(800);
  const idle = await readScroll(locator); assert.equal(idle.active, false);
  await locator.hover({ position: { x: 15, y: 15 } }); await page.waitForTimeout(100); assert.equal((await readScroll(locator)).active, false);
  await capture(page, label + "-idle");
  await page.mouse.wheel(0, 90); await page.waitForTimeout(120);
  const active = await readScroll(locator); assert.ok(active.top > 0 && active.active, JSON.stringify(active)); assert.equal(active.ancestors, 0);
  await capture(page, label + "-active");
  await page.waitForTimeout(250); await page.mouse.wheel(0, 60); await page.waitForTimeout(300);
  assert.equal((await readScroll(locator)).active, true); await capture(page, label + "-continuous");
  await page.waitForTimeout(500); const stopped = await readScroll(locator); assert.equal(stopped.active, false); assert.equal(stopped.width, idle.width);
  await capture(page, label + "-stopped"); measurements.push({ label, idle, active, stopped });
}
try {
  browser = await chromium.launch({ executablePath: "C:/Program Files/Google/Chrome/Application/chrome.exe", headless: true, ignoreDefaultArgs: ["--hide-scrollbars"], args: ["--no-proxy-server", "--disable-background-networking"] });
  version = browser.version();
  const context = await browser.newContext({ viewport: { width: 1440, height: 900 }, timezoneId: "Asia/Shanghai", locale: "zh-CN", deviceScaleFactor: 1 });
  await context.route("**/*", route => route.request().url().startsWith(origin + "/") ? route.continue() : route.abort());
  const page = await context.newPage(); page.on("pageerror", error => pageErrors.push(error.message)); page.setDefaultTimeout(7000);
  await page.goto(`${origin}/docs/UI/orchestration-cr143/index.html?fresh=1`);
  const designTasks = await page.evaluate(() => window.CR143.getState().tasks);
  const previewTimes = await page.evaluate(() => window.CR143.previewTimes({ ...window.CR143.getState().tasks[0].schedule, mode: "cron" }).map(time => Date.parse(time.replace(" ", "T") + ":00+08:00")));
  await page.addInitScript(({tasks,times}) => { window.__CR143_DESIGN_TASKS__ = tasks; window.__CR143_PREVIEW_TIMES__ = times; }, {tasks:designTasks,times:previewTimes});
  const open = async (scene = "edit", theme = "light") => { await page.goto(`${origin}/fixture.html?scene=${scene}&theme=${theme}`); if (!["loading", "error", "empty"].includes(scene)) await title(page).waitFor(); };

  await record("SC143-01-focus-race", async () => {
    await open("focus-race");
    await page.waitForFunction(() => document.querySelector(".orch143-title")?.value === "刚生成的流程");
    await page.waitForTimeout(800); assert.equal(await title(page).inputValue(), "刚生成的流程");
    assert.equal(await page.locator(".orch143-task.on").innerText(), "刚生成的流程");
    await page.locator(".orch143-task").filter({ hasText: designTasks[0].name }).click();
    await page.evaluate(() => window.CR143Panel.rerender()); await page.waitForTimeout(100);
    assert.equal(await title(page).inputValue(), designTasks[0].name);
  }, page);
  await record("SC143-01-legacy-focus", async () => {
    await open("legacy"); await page.evaluate(() => window.CR143Panel.legacyFocus("legacy-1"));
    await page.locator('[data-legacy="legacy-1"]').waitFor();
    await page.locator(".orch143-task").filter({ hasText: designTasks[0].name }).click();
    await page.evaluate(() => window.CR143Panel.rerender()); await page.waitForTimeout(100);
    assert.equal(await title(page).inputValue(), designTasks[0].name);
    await page.evaluate(() => window.CR143Panel.legacyFocus("legacy-1", true)); await page.locator('[data-legacy="legacy-1"]').waitFor();
  }, page);
  await record("SC143-01-repeat-flow-focus", async () => { await open(); await page.evaluate(() => window.CR143Panel.focus({ flowId: "panel-flow-2", nonce: 1 })); await page.waitForFunction(() => document.querySelector(".orch143-title")?.value === "现有项目需求整理"); await page.locator(".orch143-task").filter({ hasText: designTasks[0].name }).click(); await page.evaluate(() => window.CR143Panel.focus({ flowId: "panel-flow-2", nonce: 2 })); await page.waitForFunction(() => document.querySelector(".orch143-title")?.value === "现有项目需求整理"); }, page);
  await record("SC143-01-missing-history", async () => { await open("legacy"); await page.evaluate(() => window.CR143Panel.legacyFocus("missing-history", true)); await page.getByRole("heading", { name: "历史记录暂未读取", exact: true }).waitFor(); assert.equal(await title(page).count(), 0); }, page);
  await record("SC143-01-detail-retry", async () => {
    await open(); await page.evaluate(() => { window.CR143Panel.options({ detailFailures: 1 }); window.CR143Panel.focus({ flowId: "panel-flow-2" }); });
    await page.getByText("暂时无法读取任务", { exact: true }).waitFor(); await page.getByRole("button", { name: "重试", exact: true }).click();
    await title(page).waitFor(); assert.equal(await title(page).inputValue(), designTasks[1].name);
  }, page);
  await record("SC143-01-status-refresh-keeps-draft", async () => { await open(); await title(page).fill("保留当前草稿名称"); await saved(page).waitFor(); await page.evaluate(() => window.CR143Panel.status("panel-flow-1","succeeded")); await page.locator(".orch143-description .orch-status").filter({hasText:"已成功"}).waitFor(); assert.equal(await title(page).inputValue(),"保留当前草稿名称"); assert.equal(await page.locator(".orch143-task.on .orch143-dot.succeeded").count(),1); },page);
  await record("SC143-06-serial-autosave", async () => {
    await open(); await page.evaluate(() => window.CR143Panel.options({ saveDelay: 600 }));
    await title(page).fill("第一段草稿"); await page.waitForTimeout(450); await title(page).fill("最新输入保留"); await saved(page).waitFor();
    assert.equal(await title(page).inputValue(), "最新输入保留");
    const calls = await latestCalls(page, "orchestration_flow_save"); assert.equal(calls.length, 2); assert.deepEqual(calls.map(call => call.args.input.revision), [1, 2]);
    const flow = await page.evaluate(() => window.CR143Panel.flows().find(flow => flow.id === "panel-flow-1")); assert.equal(flow.name, "最新输入保留");
  }, page);
  await record("SC143-06-save-failure", async () => {
    await open("save-error"); await title(page).fill("保存失败也保留输入"); await page.locator(".orch143-save.error").waitFor();
    assert.equal(await title(page).inputValue(), "保存失败也保留输入"); assert.equal(await page.locator(".orch143-title-row .orch143-primary").isDisabled(), true);
    assert.equal((await latestCalls(page, "orchestration_start")).length, 0);
    await page.evaluate(() => window.CR143Panel.options({ failSave: false })); await page.locator(".orch143-save button").click(); await saved(page).waitFor(); assert.equal(await title(page).inputValue(), "保存失败也保留输入");
  }, page);
  await record("SC143-06-idempotent-start", async () => {
    await open(); await page.evaluate(() => window.CR143Panel.options({ failStart: true })); await page.locator(".orch143-title-row .orch143-primary").click();
    await page.getByRole("alert").filter({ hasText: "启动响应中断" }).waitFor();
    await page.locator(".orch143-title-row .orch143-primary").click(); await page.waitForTimeout(100);
    const starts = await latestCalls(page, "orchestration_start"); assert.equal(starts.length, 2); assert.equal(starts[0].args.requestId, starts[1].args.requestId); assert.equal(starts[0].args.expectedRevision, 1);
    assert.equal((await latestCalls(page, "orchestration_flow_publish")).length, 0); assert.equal((await latestCalls(page, "orchestration_plan_prepare")).length, 0);
  }, page);
  await record("SC143-06-project-switch", async () => {
    await open(); await page.evaluate(() => window.CR143Panel.options({ startDelay: 800, failStart: true })); await page.locator(".orch143-title-row .orch143-primary").click();
    await page.evaluate(() => window.CR143Panel.switchProject("another-isolated-project")); await page.waitForTimeout(900);
    assert.equal(await page.getByText("启动响应中断", { exact: false }).count(), 0); assert.equal(await page.getByRole("button", { name: "＋ 新建", exact: true }).isDisabled(), false);
  }, page);
  await record("SC143-02-three-editable-templates", async () => {
    await open();
    for (const [label, expected] of [["逆向", "reverse"], ["空白", "blank"], ["正向", "forward"]]) {
      await page.getByRole("button", { name: "＋ 新建", exact: true }).click();
      const modal = page.getByRole("dialog", { name: "新建编排", exact: true }); await modal.getByRole("button", { name: new RegExp(label) }).click();
      await page.getByRole("textbox", { name: "新任务名称", exact: true }).fill(`模板${label}`); await modal.getByRole("button", { name: "创建流程", exact: true }).click();
      await page.waitForFunction(name => document.querySelector(".orch143-title")?.value === name, `模板${label}`);
      const flow = await page.evaluate(name => window.CR143Panel.flows().find(flow => flow.name === name), `模板${label}`);
      assert.equal(flow.definition.nodes.find(node => node.type === "start").config.templateRef, expected); assert.equal(flow.definition.nodes.filter(node => node.type === "human").length, 0);
    }
    assert.equal(await page.getByRole("button", { name: "＋ 新建", exact: true }).count(), 1);
    assert.doesNotMatch(await page.locator(".orch-cr143").innerText(), /授权|周报|发布流程|确认计划|开始逆向|候选与质量/);
  }, page);
  await record("SC143-02-generation-failure", async () => {
    await open("generation-error"); await page.getByRole("button", { name: "＋ 新建", exact: true }).click();
    const modal = page.getByRole("dialog", { name: "新建编排", exact: true }); await page.getByRole("textbox", { name: "新任务名称", exact: true }).fill("来自当前需求"); await page.getByLabel("需求层级").selectOption("story"); await page.getByLabel("关联需求").selectOption("STORY-0104");
    await modal.getByRole("button", { name: "创建流程", exact: true }).click(); await modal.getByText("规划能力暂不可用", { exact: false }).waitFor();
    assert.equal(await page.getByRole("textbox", { name: "新任务名称", exact: true }).inputValue(), "来自当前需求"); assert.equal(await page.getByLabel("关联需求").inputValue(), "STORY-0104"); assert.equal((await latestCalls(page, "orchestration_start")).length, 0);
  }, page);
  await record("SC143-02-explicit-baseline-recheck", async () => {
    await open("generation-error"); await page.getByRole("button", { name: "＋ 新建", exact: true }).click(); const modal = page.getByRole("dialog", { name: "新建编排", exact: true }); await page.getByLabel("关联需求").selectOption("FEAT-011");
    await modal.getByRole("button", { name: "创建流程", exact: true }).click(); await modal.getByText("规划能力暂不可用", { exact: false }).waitFor(); await modal.getByRole("button", { name: "创建流程", exact: true }).click();
    let calls = await latestCalls(page, "fixture_requirement_generate"); assert.equal(calls.length, 2); assert.equal(calls[0].args.requestId, calls[1].args.requestId); assert.equal(calls[0].args.scope.version, "fixture-old-version"); assert.equal(calls[1].args.scope.version, "fixture-old-version");
    await page.evaluate(() => window.CR143Panel.options({ generationError: "REQUIREMENT_BASELINE_CHANGED：已核验的范围发生变化" })); await modal.getByRole("button", { name: "创建流程", exact: true }).click(); await modal.getByRole("button", { name: "重新核对并生成", exact: true }).waitFor();
    calls = await latestCalls(page, "fixture_requirement_generate"); assert.equal(calls[0].args.requestId, calls[2].args.requestId); const name = await page.getByLabel("新任务名称").inputValue();
    await modal.getByRole("button", { name: "重新核对并生成", exact: true }).click(); calls = await latestCalls(page, "fixture_requirement_generate"); assert.notEqual(calls[2].args.requestId, calls[3].args.requestId); assert.equal(calls[3].args.scope.version, undefined); assert.equal(await page.getByLabel("新任务名称").inputValue(), name); assert.equal(await page.getByLabel("关联需求").inputValue(), "FEAT-011");
    await page.evaluate(() => window.CR143Panel.options({ generationError: "隔离夹具：响应暂不可读" })); await modal.getByRole("button", { name: "重新核对并生成", exact: true }).click(); await modal.getByRole("button", { name: "创建流程", exact: true }).waitFor();
    await modal.getByRole("button", { name: "创建流程", exact: true }).click(); calls = await latestCalls(page, "fixture_requirement_generate"); assert.equal(calls[4].args.requestId, calls[5].args.requestId); assert.equal(calls[4].args.scope.version, undefined); assert.equal(calls[5].args.scope.version, undefined);
  }, page);
  await record("SC143-05-schedule-and-edit-pause", async () => {
    await open(); await openNode(page, "start"); await page.getByRole("radio", { name: "定时执行", exact: true }).check();
    await page.getByLabel("重复频率", { exact: true }).selectOption("daily"); await page.getByLabel("时区", { exact: true }).selectOption("Europe/Paris");
    await page.locator(".orch-next-runs li").first().waitFor(); assert.equal(await page.locator(".orch-next-runs li").count(), 5); assert.equal(await page.locator('.orch-readonly-code input').count(), 0);
    await drawer(page).getByRole("button", { name: "完成", exact: true }).click(); await saved(page).waitFor(); await page.getByRole("button", { name: "启用定时", exact: true }).click(); await page.getByRole("button", { name: "暂停定时", exact: true }).waitFor();
    await title(page).fill("定时修改后先暂停"); await saved(page).waitFor(); await page.getByRole("button", { name: "启用定时", exact: true }).waitFor();
    const flow = await page.evaluate(() => window.CR143Panel.flows().find(flow => flow.id === "panel-flow-1")); assert.equal(flow.enabled, false); assert.equal(flow.definition.nodes.find(node => node.type === "start").config.timezone, "Europe/Paris");
  }, page);
  for (const scene of ["requirement-ready", "requirement-blocked"]) await record(`SC143-05-${scene}`, async () => {
    await page.setViewportSize({ width: 1440, height: 900 }); await open(scene); assert.equal(await page.locator(".orch143-primary").isDisabled(), scene === "requirement-blocked");
    if (scene === "requirement-blocked") await page.getByRole("button", { name: "查看开始节点", exact: true }).click(); else await openNode(page, "start");
    const source = drawer(page).locator(".orch-requirement-source"); await source.waitFor(); assert.match(await source.innerText(), /特性[\s\S]*FEAT-011[\s\S]*STORY-0104/); assert.doesNotMatch(await source.innerText(), /schemaVersion|scopeHash|requestId/);
    if (scene === "requirement-blocked") assert.match(await source.innerText(), /缺少可执行场景/); assert.equal((await latestCalls(page, "orchestration_start")).length, 0);
  }, page);
  for (const [width,height] of [[1440,900],[390,844]]) for (const theme of ["light","dark"]) await record(`SC143-26-source-pair-${width}-${theme}`, async () => {
    await page.setViewportSize({ width,height });
    for (const scene of ["requirement-ready","requirement-blocked"]) for (const target of ["design","software"]) {
      if (target === "design") { await page.goto(`${origin}/docs/UI/orchestration-cr143/index.html?scene=${scene}&fresh=1&theme=${theme}`); await page.locator('[data-node="start"]').click(); } else { await open(scene,theme); await openNode(page,"start"); }
      await page.locator(target === "design" ? ".requirement-source" : ".orch-requirement-source").waitFor(); await capture(page,`${target}-${width}-${theme}-${scene}`);
    }
  }, page);
  await record("SC143-11-long-source", async () => { await page.setViewportSize({width:390,height:640}); await open("requirement-long","dark"); await openNode(page,"start"); await scrolling(page,drawer(page).locator(".orch-drawer-body"),"software-dark-long-source"); await drawer(page).getByRole("button",{name:"完成",exact:true}).click(); assert.equal(await page.locator(".orch143-primary").isDisabled(),true); },page);
  for (const [width, height] of [[1440, 900], [1280, 720], [390, 844]]) for (const theme of ["light", "dark"]) await record(`SC143-26-pair-${width}-${theme}`, async () => {
    await page.setViewportSize({ width, height });
    for (const target of ["design", "software"]) {
      if (target === "design") await page.goto(`${origin}/docs/UI/orchestration-cr143/index.html?fresh=1&theme=${theme}`); else await open("edit", theme);
      await page.locator(target === "design" ? ".graph-scroll" : ".orch-flow-scroll").waitFor(); await capture(page, `${target}-${width}-${theme}-editor`);
      await page.locator(target === "design" ? '[data-action="new"]' : ".orch143-sidebar-head button").click(); await capture(page, `${target}-${width}-${theme}-create`);
      if (target === "design") await page.keyboard.press("Escape"); else await page.getByRole("dialog", { name: "新建编排", exact: true }).getByRole("button", { name: "取消", exact: true }).click();
      await page.locator(target === "design" ? ".insert" : ".orch-flow-insert").first().click(); await capture(page, `${target}-${width}-${theme}-insert`); await page.keyboard.press("Escape");
      await page.locator(target === "design" ? '[data-node="start"]' : '[data-node-id="start"]').click();
      await page.getByRole("radio", { name: "定时执行", exact: true }).check();
      await page.locator(target === "design" ? ".next-runs li" : ".orch-next-runs li").first().waitFor(); await capture(page, `${target}-${width}-${theme}-schedule`);
    }
  }, page);
  for (const theme of ["light", "dark"]) await record(`SC143-11-shell-${theme}`, async () => {
    await page.setViewportSize({ width: 390, height: 640 });
    for (const target of ["design", "software"]) {
      if (target === "design") await page.goto(`${origin}/docs/UI/orchestration-cr143/index.html?fresh=1&theme=${theme}`); else await open("edit", theme);
      await scrolling(page, page.locator(target === "design" ? ".graph-scroll" : ".orch-flow-scroll"), `${target}-${theme}-graph`);
      if (target === "software") { await page.evaluate(() => window.CR143Panel.add(35)); await page.waitForTimeout(5200); }
      else { await page.evaluate(() => { const list = document.querySelector(".task-list"); const row = list.firstElementChild; for(let index=0;index<35;index++) list.append(row.cloneNode(true)); }); }
      await scrolling(page, page.locator(target === "design" ? ".task-list" : ".orch143-list"), `${target}-${theme}-list`);
    }
  }, page);
  for (const theme of ["light","dark"]) await record(`SC143-11-modal-${theme}`, async () => {
    await page.setViewportSize({width:390,height:420});
    for (const target of ["design","software"]) {
      if (target === "design") { await page.goto(`${origin}/docs/UI/orchestration-cr143/index.html?fresh=1&theme=${theme}`); await page.locator('[data-action="new"]').click(); } else { await open("edit",theme); await page.locator(".orch143-sidebar-head button").click(); }
      const input = page.getByRole("textbox",{name:"新任务名称",exact:true}); await input.fill("模态滚动保留原生输入"); await input.focus(); await input.evaluate(element => element.setSelectionRange(2,5));
      await scrolling(page,page.locator(".modal-body"),`${target}-${theme}-modal`);
      const after = await input.evaluate(element => ({value:element.value,start:element.selectionStart,end:element.selectionEnd,focused:document.activeElement===element}));
      assert.deepEqual(after,{value:"模态滚动保留原生输入",start:2,end:5,focused:true}); await page.keyboard.press("Escape");
    }
  },page);
  for (const scene of ["empty", "loading", "error"]) await record(`SC143-01-${scene}`, async () => { await open(scene); await page.getByText(scene === "empty" ? "把目标变成一条流程" : scene === "loading" ? "正在读取任务…" : "暂时无法读取任务", { exact: true }).waitFor(); await capture(page, `software-${scene}`); }, page);
  await record("SC143-page-errors", async () => { assert.deepEqual(pageErrors, []); assert.deepEqual(await fingerprints(),hashes,"正式源在执行期变化，旧证据失效"); }, page);
} catch (error) { fatal = String(error); console.error(error); }
finally {
  await browser?.close(); server.closeAllConnections(); await new Promise(resolve => server.close(resolve));
  const result = { executedAt: new Date().toISOString(), designVersion: sourceBaseline.version, parentVersion: baseline.version, adoptedScope: sourceBaseline.scope, designHashes: adoptedDesign, hashes, environment: { browser: version, platform: process.platform, locale: "zh-CN", timeZone: "Asia/Shanghai", deviceScaleFactor: 1 }, object: "正式编排组件与合成 IPC；不代表真实模型、CLI、完整宿主或用户验收", checks, passed: checks.filter(check => check.status === "passed").length, failed: checks.filter(check => check.status === "failed").length, fatal, pageErrors, screenshots, measurements };
  await writeFile(join(output, "results.json"), JSON.stringify(result, null, 2)); console.log(JSON.stringify({ passed: result.passed, failed: result.failed, fatal, screenshots: screenshots.length })); if (fatal || result.failed) process.exitCode = 1;
}
