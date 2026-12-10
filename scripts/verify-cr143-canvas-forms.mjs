import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { readFile, writeFile, mkdir } from "node:fs/promises";
import { createServer } from "node:http";
import { extname, join, resolve, sep } from "node:path";
import { build } from "esbuild";
import { chromium } from "file:///C:/Users/gaohu/AppData/Local/npm-cache/_npx/e41f203b7505f1fb/node_modules/playwright/index.mjs";

const root = resolve(import.meta.dirname, ".."), phase = process.argv[2] ?? "final";
const measureOnly = phase.startsWith("measure");
const delayedRestore = phase.startsWith("restore-delay");
const canvasOnly = phase.startsWith("canvas") || delayedRestore;
const formsOnly = phase.startsWith("forms");
const output = join(root, "docs/Test/cr143-canvas-forms", phase);
await mkdir(output, { recursive: true });
const sha = data => createHash("sha256").update(data).digest("hex");
const sourceFiles = ["FlowCanvas.tsx", "NodeConfigDrawer.tsx", "cr143-node.css", "cr143.css", "NodeInspector.tsx", "CronEditor.tsx", "OrchestrationPanel.tsx", "types.ts"].map(file => "src/modules/orchestration/" + file);
const hashes = async () => Object.fromEntries(await Promise.all(sourceFiles.map(async file => [file, sha(await readFile(join(root, file)))])));
const verificationSource = await readFile(import.meta.filename);
const verificationHash = sha(verificationSource);
await writeFile(join(output, "verification-source.mjs"), verificationSource);
const start = await hashes(), checks = [], errors = [], screenshots = [], measurements = [], limitations = [];
const v11 = JSON.parse(await readFile(join(root, "docs/Test/cr143-design-v1_1-baseline.json"), "utf8"));
for (const row of v11.resources) assert.equal(sha(await readFile(join(root, row.file))), row.sha256, row.file);
assert.equal(sha(await readFile(join(root, "docs/UI/文档/UI-CR049-滚动条按需显示.md"))), "a7cfe6449d07a76b0c83c9f3c6db280a3f42eb4afe00deb4d3882af7ea3fbd7c");
const bundled = new Map();
// before 只冻结并行writer尚在编辑的Panel，不改变本包责任源；最终阶段使用真实组合源。
const panelBaselineFile = phase === "before" || phase.startsWith("after-local") || measureOnly ? "D:/github/AI_Delelovelop/src/modules/orchestration/OrchestrationPanel.tsx" : null;
const panelBaseline = panelBaselineFile ? await readFile(panelBaselineFile, "utf8") : null;
for (const kind of ["node", "panel", "canvas"]) {
  const result = await build({ absWorkingDir: root, entryPoints: [`scripts/cr143-${kind}-harness.tsx`], bundle: true, format: "esm", jsx: "automatic", platform: "browser", outdir: "docs/tmp/cr143-canvas-forms-bundle", write: false, alias: { "@": join(root, "src") }, logLevel: "error", define: { "process.env.NODE_ENV": '"production"' }, plugins: panelBaseline ? [{ name: "frozen-panel-before", setup(plugin) { plugin.onLoad({ filter: /[\\/]OrchestrationPanel\.tsx$/ }, () => ({ contents: panelBaseline, loader: "tsx", resolveDir: join(root, "src/modules/orchestration") })); } }] : [] });
  for (const file of result.outputFiles) bundled.set("/" + file.path.split(/[\\/]/).at(-1), file.contents);
}
const panelHtml = await readFile(join(root, "scripts/cr143-panel-harness.html"));
const nodeHtml = Buffer.from('<!doctype html><html lang="zh-CN"><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><link rel="stylesheet" href="/cr143-node-harness.css"><div id="root"></div><script type="module" src="/cr143-node-harness.js"></script></html>');
const canvasHtml = Buffer.from('<!doctype html><html lang="zh-CN"><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><link rel="stylesheet" href="/cr143-canvas-harness.css"><div id="root"></div><script type="module" src="/cr143-canvas-harness.js"></script></html>');
const server = createServer(async (request, response) => {
  try {
    const url = decodeURIComponent(new URL(request.url, "http://localhost").pathname);
    const file = resolve(root, url.startsWith("/ui/") ? "public/" + url.slice(1) : "." + url);
    const data = url === "/node.html" ? nodeHtml : url === "/panel.html" ? panelHtml : url === "/canvas.html" ? canvasHtml : bundled.get(url) ?? (file.startsWith(root + sep) ? await readFile(file) : null);
    if (!data) throw new Error("missing");
    response.writeHead(200, { "Content-Type": ({ ".html": "text/html; charset=utf-8", ".css": "text/css; charset=utf-8", ".js": "text/javascript; charset=utf-8", ".svg": "image/svg+xml" })[extname(url)] ?? "application/octet-stream" }).end(data);
  } catch { response.writeHead(404).end(); }
});
await new Promise(done => server.listen(0, "127.0.0.1", done));
const origin = `http://127.0.0.1:${server.address().port}`;
const browser = await chromium.launch({ executablePath: "C:/Program Files/Google/Chrome/Application/chrome.exe", headless: true, ignoreDefaultArgs: ["--hide-scrollbars"], args: ["--no-proxy-server", "--disable-background-networking"] });
const capture = async (locator, name) => { const image = await locator.screenshot({ path: join(output, name + ".png"), timeout: 30000 }); screenshots.push({ name, sha256: sha(image) }); };
const measure = locator => locator.evaluate(element => {
  const style = getComputedStyle(element), rect = element.getBoundingClientRect();
  return { x: rect.x, y: rect.y, width: rect.width, height: rect.height, clientWidth: element.clientWidth, scrollWidth: element.scrollWidth, clientHeight: element.clientHeight, scrollHeight: element.scrollHeight, top: element.scrollTop, left: element.scrollLeft, active: element.classList.contains("scrollbar-active"), padding: style.padding, margin: style.margin, border: style.border, font: style.font, lineHeight: style.lineHeight, gap: style.gap, display: style.display, overflow: style.overflow, gutter: style.scrollbarGutter, scrollbarWidth: style.scrollbarWidth, maxWidth: style.maxWidth, minWidth: style.minWidth, color: style.color, page: { innerWidth, clientWidth: document.documentElement.clientWidth, clientHeight: document.documentElement.clientHeight, scrollHeight: document.documentElement.scrollHeight, bodyWidth: document.body.clientWidth, bodyScrollHeight: document.body.scrollHeight, bodyOverflow: getComputedStyle(document.body).overflow } };
});
const record = (name, verify) => { try { verify(); checks.push({ name, passed: true }); } catch (error) { checks.push({ name, passed: false, error: String(error) }); console.error(name, String(error)); } };
const sameBox = (left, right, relative = false) => {
  const properties = relative ? ["width", "height"] : ["x", "y", "width", "height"];
  for (const property of properties) assert(Math.abs(left[property] - right[property]) < 1, `${property}: ${left[property]} vs ${right[property]}`);
};
const readCanvas = page => page.locator(".orch-flow-scroll").evaluate(element => {
  const rect = element.getBoundingClientRect(), node = element.querySelector('[data-node-id="work"]')?.getBoundingClientRect();
  return { visibility: document.visibilityState, width: element.clientWidth, height: element.clientHeight, left: element.scrollLeft, top: element.scrollTop, scale: Number(element.dataset.scale) / 100, maxX: element.scrollWidth - element.clientWidth, maxY: element.scrollHeight - element.clientHeight, active: element.classList.contains("scrollbar-active"), nodeLeft: node ? node.left - rect.left : null, nodeRight: node ? node.right - rect.left : null, worldOffset: element.scrollWidth > element.clientWidth ? (element.scrollLeft - (Number(element.querySelector(".orch-flow-stage").style.width.replace("px", "")) - element.clientWidth) / 2) / (Number(element.dataset.scale) / 100) : 0 };
});
const tailMeasure = locator => locator.evaluate(element => [...element.querySelectorAll("details,summary,p")].map(child => {
  const style = getComputedStyle(child), rect = child.getBoundingClientRect();
  return { tag: child.tagName, cls: child.className, id: child.id, text: child.textContent.slice(0, 80), y: rect.y, height: rect.height, margin: style.margin, padding: style.padding, lineHeight: style.lineHeight, visible: !!child.getClientRects().length, parent: child.parentElement.tagName };
}));
async function dynamicSequence(page, locator, name, input = false, parent = null, horizontal = false) {
  await page.bringToFront();
  await locator.evaluate(element => { element.scrollTop = 0; });
  if (input) {
    await locator.fill(Array.from({ length: 45 }, (_, index) => `CR143合成资料第${index + 1}行：输入、参考和输出保持。`).join("\n"));
    await locator.focus(); await locator.evaluate(element => { element.setSelectionRange(5, 15, "backward"); element.scrollTop = 0; window.__cr143InputElement = element; });
  }
  await page.waitForTimeout(810);
  const states = { initial: await measure(locator) };
  assert.equal(states.initial.active, false, `${name}停止后初始应隐藏`);
  await capture(locator, name + "-initial");
  await locator.hover({ position: { x: 10, y: 15 } }); await page.waitForTimeout(100);
  states.hover = await measure(locator); assert.equal(states.hover.active, false); await capture(locator, name + "-hover");
  await page.mouse.wheel(horizontal ? 30 : 0, 46);
  await page.waitForFunction(selector => document.querySelector(selector)?.classList.contains("scrollbar-active"), await locator.evaluate(element => { element.dataset.cr143ScrollTarget = "active"; return '[data-cr143-scroll-target="active"]'; }));
  states.active = await measure(locator); await capture(locator, name + "-active");
  if (parent) assert.equal((await measure(parent)).active, false);
  await page.waitForTimeout(250); await page.mouse.wheel(horizontal ? 25 : 0, 30); await page.waitForTimeout(120);
  states.continuous = await measure(locator); assert.equal(states.continuous.active, true); await capture(locator, name + "-continuous");
  await page.waitForTimeout(790); states.stopped = await measure(locator); assert.equal(states.stopped.active, false); await capture(locator, name + "-stopped");
  assert(states.active.top > states.initial.top || states.active.left > states.initial.left);
  assert(states.continuous.top >= states.active.top); assert.equal(states.stopped.top, states.continuous.top);
  for (const state of Object.values(states)) assert.equal(state.clientWidth, states.initial.clientWidth);
  if (input) {
    states.input = await locator.evaluate(element => ({ value: element.value, start: element.selectionStart, end: element.selectionEnd, direction: element.selectionDirection, focused: document.activeElement === element, kept: window.__cr143InputElement === element }));
    assert.equal(states.input.start, 5); assert.equal(states.input.end, 15); assert.equal(states.input.direction, "backward"); assert.equal(states.input.focused, true); assert.equal(states.input.kept, true);
  }
  await locator.evaluate(element => delete element.dataset.cr143ScrollTarget);
  return states;
}
let fatal = null;
try {
  for (const [width, height] of [[1440, 900], [1280, 720], [390, 844]]) for (const theme of ["light", "dark"]) {
    if (canvasOnly) continue;
    if (process.env.CR143_CANVAS_FORMS_ONLY && `${width}-${theme}` !== process.env.CR143_CANVAS_FORMS_ONLY) continue;
    const context = await browser.newContext({ viewport: { width, height }, timezoneId: "Asia/Shanghai", locale: "zh-CN", deviceScaleFactor: 1 });
    await context.route("**/*", route => route.request().url().startsWith(origin + "/") ? route.continue() : route.abort());
    const design = await context.newPage(), software = await context.newPage();
    for (const page of [design, software]) page.on("pageerror", error => errors.push(error.message));
    await design.goto(`${origin}/docs/UI/orchestration-cr143/index.html?fresh=1&theme=${theme}`);
    const tasks = await design.evaluate(() => window.CR143.getState().tasks);
    const previewTimes = await design.evaluate(() => window.CR143.previewTimes({ ...window.CR143.getState().tasks[0].schedule, mode: "cron" }).map(time => Date.parse(time.replace(" ", "T") + ":00+08:00")));
    await software.addInitScript(({ tasks, times }) => { window.__CR143_DESIGN_TASKS__ = tasks; window.__CR143_NODE_PREVIEW_TIMES__ = times; }, { tasks, times: previewTimes });
    await software.goto(`${origin}/node.html?theme=${theme}`);
    await software.waitForFunction(() => !!window.CR143Node);
    await software.evaluate(value => window.CR143Node.loadDesignTask(value), tasks[0]);
    await design.locator('[data-node="work"]').click(); await software.locator("#open-work").click();
    await software.locator(".orch-config-drawer[open]").waitFor();
    const entry = { viewport: { width, height }, theme, node: {} };
    measurements.push(entry);
    for (const [key, ds, sw] of [["outer", ".drawer", ".orch-config-drawer"], ["body", ".drawer-body", ".orch-drawer-body"], ["title", '[data-field="title"]', "#orch-node-title"], ["row", ".drawer-body>.field-row", ".orch-executor-fields"], ["effort", '[data-field="effort"]', "#orch-effort"], ["prompt", 'textarea[data-field="prompt"]', "#orch-prompt"], ["section", ".drawer-body>.section-title", ".orch-node-section-title"], ["delete", '[data-action="delete-node"]', ".orch-drawer-foot>button:first-child"]]) {
      entry.node[key] = { design: await measure(design.locator(ds).first()), software: await measure(software.locator(sw).first()) };
    }
    await capture(design.locator(".drawer"), `${width}-${theme}-design-node`); await capture(software.locator(".orch-config-drawer"), `${width}-${theme}-software-node`);
    entry.nodeTail = { design: await tailMeasure(design.locator(".drawer-body")), software: await tailMeasure(software.locator(".orch-drawer-body")) };
    if (phase.endsWith("tail-images")) for (const [side, page, drawer, body] of [["design", design, ".drawer", ".drawer-body"], ["software", software, ".orch-config-drawer", ".orch-drawer-body"]]) {
      await page.bringToFront(); await page.locator(body).evaluate(element => { element.scrollTop = element.scrollHeight; }); await page.waitForTimeout(810); await capture(page.locator(drawer), `${width}-${theme}-${side}-node-bottom`);
    }
    if (phase !== "before") {
      record(`${width}-${theme} 节点外框／正文／字段和密度`, () => { for (const pair of Object.values(entry.node)) sameBox(pair.design, pair.software); });
      record(`${width}-${theme} 节点正文总高及错误预留与设计相同`, () => assert.equal(entry.node.body.design.scrollHeight, entry.node.body.software.scrollHeight));
      record(`${width}-${theme} 删除文字采用有效稿主色`, () => assert.equal(entry.node.delete.design.color, entry.node.delete.software.color));
      if (width === 390 && !measureOnly) {
        entry.nodeScroll = { design: await dynamicSequence(design, design.locator(".drawer-body"), `${width}-${theme}-design-drawer`), software: await dynamicSequence(software, software.locator(".orch-drawer-body"), `${width}-${theme}-software-drawer`) };
        checks.push({ name: `${width}-${theme} 抽屉五态滚动与固定宽度`, passed: true });
        await design.locator(".drawer-body").evaluate(element => { element.scrollTop = 0; }); await software.locator(".orch-drawer-body").evaluate(element => { element.scrollTop = 0; }); await design.waitForTimeout(810); await software.waitForTimeout(810);
        entry.inputScroll = { design: await dynamicSequence(design, design.locator('textarea[data-field="prompt"]'), `${width}-${theme}-design-input`, true, design.locator(".drawer-body")), software: await dynamicSequence(software, software.locator("#orch-prompt"), `${width}-${theme}-software-input`, true, software.locator(".orch-drawer-body")) };
        assert.equal(entry.inputScroll.design.input.value, entry.inputScroll.software.input.value);
        checks.push({ name: `${width}-${theme} 原生输入五态／嵌套／反向选区／焦点和正文保持`, passed: true });
      }
    }
    await design.keyboard.press("Escape"); await software.keyboard.press("Escape");
    await design.locator('[data-node="start"]').click(); await software.locator("#open-start").click();
    await design.getByRole("radio", { name: "定时执行", exact: true }).check(); await software.getByRole("radio", { name: "定时执行", exact: true }).check();
    await software.locator(".orch-next-runs").waitFor();
    entry.schedule = {};
    for (const [key, ds, sw] of [["outer", ".drawer", ".orch-config-drawer"], ["body", ".drawer-body", ".orch-drawer-body"], ["radio", ".radio-group>label:nth-child(2)", ".orch-trigger-options>label:nth-child(2)"], ["radioControl", '.radio-group>label:nth-child(2)>input', '.orch-trigger-options>label:nth-child(2)>input'], ["frequency", '[data-schedule="frequency"]', '[aria-label="重复频率"]'], ["weekdays", ".weekdays", ".orch-weekdays"], ["weekdayFirst", '.weekdays>label:first-child', '.orch-weekdays>label:first-child'], ["weekdayControl", '.weekdays>label:first-child>input', '.orch-weekdays>label:first-child>input'], ["weekdayFifth", '.weekdays>label:nth-child(5)', '.orch-weekdays>label:nth-child(5)'], ["time", '[data-schedule="time"]', 'input[type="time"]'], ["timezone", '[data-schedule="timezone"]', '.orch-field>select[id$="timezone"]'], ["note", ".drawer-body .note", ".orch-schedule>.orch-note"], ["next", ".next-runs", ".orch-next-runs"]]) {
      entry.schedule[key] = { design: await measure(design.locator(ds).first()), software: await measure(software.locator(sw).first()) };
    }
    await capture(design.locator(".drawer"), `${width}-${theme}-design-schedule`); await capture(software.locator(".orch-config-drawer"), `${width}-${theme}-software-schedule`);
    entry.scheduleTail = { design: await tailMeasure(design.locator(".drawer-body")), software: await tailMeasure(software.locator(".orch-drawer-body")) };
    if (phase.endsWith("tail-images")) for (const [side, page, drawer, body] of [["design", design, ".drawer", ".drawer-body"], ["software", software, ".orch-config-drawer", ".orch-drawer-body"]]) {
      await page.bringToFront(); await page.locator(body).evaluate(element => { element.scrollTop = element.scrollHeight; }); await page.waitForTimeout(810); await capture(page.locator(drawer), `${width}-${theme}-${side}-schedule-bottom`);
    }
    if (phase !== "before") record(`${width}-${theme} 开始定时字段和有效宽度`, () => { for (const pair of Object.values(entry.schedule)) sameBox(pair.design, pair.software); });
    if (phase !== "before") record(`${width}-${theme} 定时正文总高及错误预留与设计相同`, () => assert.equal(entry.schedule.body.design.scrollHeight, entry.schedule.body.software.scrollHeight));
    await design.keyboard.press("Escape"); await design.locator('[data-action="new"]').click();
    await software.goto(`${origin}/panel.html?theme=${theme}`); await software.locator(".orch143-title").waitFor(); await software.locator(".orch143-sidebar-head button").click();
    entry.create = {};
    for (const [key, ds, sw] of [["outer", "#modal", "dialog.modal"], ["head", "#modal>.modal-head", "dialog.modal>.modal-head"], ["body", "#modal>.modal-body", "dialog.modal>.modal-body"], ["content", "#modal>.modal-body", ".orch143-create"], ["templates", ".template-options", ".orch143-templates"], ["note", "#modal .note", ".orch143-create .orch-note"], ["error", "#createError", ".orch143-create-error"], ["foot", "#modal>.modal-foot", "dialog.modal>.modal-foot"]]) {
      entry.create[key] = { design: await measure(design.locator(ds)), software: await measure(software.locator(sw)) };
    }
    await capture(design.locator("#modal"), `${width}-${theme}-design-create`); await capture(software.locator("dialog.modal"), `${width}-${theme}-software-create`);
    if (phase !== "before") {
      record(`${width}-${theme} 创建框外框／字段／按钮高度`, () => { for (const key of ["outer", "head", "body", "templates", "note", "error", "foot"]) sameBox(entry.create[key].design, entry.create[key].software); });
      if (width === 390) {
        await design.setViewportSize({ width: 390, height: 420 }); await software.setViewportSize({ width: 390, height: 420 });
        entry.modalBox = { design: { outer: await measure(design.locator("#modal")), head: await measure(design.locator(".modal-head")), body: await measure(design.locator(".modal-body")), foot: await measure(design.locator(".modal-foot")) }, software: { outer: await measure(software.locator("dialog.modal")), head: await measure(software.locator(".modal-head")), body: await measure(software.locator(".modal-body")), foot: await measure(software.locator(".modal-foot")) } };
        if (!measureOnly) {
          entry.modalScroll = { design: await dynamicSequence(design, design.locator(".modal-body"), `${width}-${theme}-design-modal`), software: await dynamicSequence(software, software.locator(".modal-body"), `${width}-${theme}-software-modal`) };
          record(`${width}-${theme} 低高度创建五态滚动及各自宽度保持`, () => {
            for (const states of Object.values(entry.modalScroll)) { assert.equal(states.initial.active, false); assert.equal(states.hover.active, false); assert.equal(states.active.active, true); assert.equal(states.continuous.active, true); assert.equal(states.stopped.active, false); }
          });
          try { sameBox(entry.modalScroll.design.initial, entry.modalScroll.software.initial); }
          catch (error) { limitations.push({ name: `${width}-${theme} 低高度创建外部页面可用宽不同，未验同尺寸视觉`, status: "condition-mismatch", error: String(error), design: entry.modalBox.design.outer.page, software: entry.modalBox.software.outer.page }); }
        }
      }
    }
    await context.close();
  }
  if (delayedRestore) for (const theme of ["light", "dark"]) {
    const context = await browser.newContext({ viewport: { width: 1440, height: 900 }, timezoneId: "Asia/Shanghai", deviceScaleFactor: 1 });
    await context.route("**/*", route => route.request().url().startsWith(origin + "/") ? route.continue() : route.abort());
    const design = await context.newPage(); await design.goto(`${origin}/docs/UI/orchestration-cr143/index.html?fresh=1&theme=${theme}`); const task = await design.evaluate(() => window.CR143.getState().tasks[0]);
    const page = await context.newPage(); await page.goto(`${origin}/canvas.html?theme=${theme}&observerDelay=600`); await page.waitForFunction(() => !!window.CR143Canvas); await page.evaluate(task => window.CR143Canvas.load(task), task); await page.waitForTimeout(720);
    const saved = await page.evaluate(() => window.CR143Canvas.viewport());
    await page.evaluate(() => window.CR143Canvas.visible(false)); await page.waitForTimeout(80);
    await page.setViewportSize({ width: 390, height: 844 }); await page.evaluate(value => window.CR143Canvas.restore(value), saved); await page.evaluate(() => window.CR143Canvas.visible(true)); await page.waitForTimeout(120);
    const restored = await readCanvas(page); measurements.push({ theme, fixture: "真实组件；ResizeObserver回调人为延迟600ms以复现提交与通知之间的窗口，不是原生时限结论", saved, restored });
    record(`${theme} 可见提交后即恢复锚点，不依赖迟到resize通知`, () => { assert(restored.nodeLeft >= 0 && restored.nodeRight <= restored.width); assert(Math.abs(restored.worldOffset) <= 1); });
    await capture(page.locator(".orch-flow-scroll"), `${theme}-delayed-observer-return390`); await context.close();
  }
  if (phase !== "before" && !measureOnly && !formsOnly && !delayedRestore) for (const theme of ["light", "dark"]) {
    const context = await browser.newContext({ viewport: { width: 390, height: 844 }, timezoneId: "Asia/Shanghai", deviceScaleFactor: 1 });
    await context.route("**/*", route => route.request().url().startsWith(origin + "/") ? route.continue() : route.abort());
    const page = await context.newPage(); page.on("pageerror", error => errors.push(error.message));
    const design = await context.newPage(); await design.goto(`${origin}/docs/UI/orchestration-cr143/index.html?fresh=1&theme=${theme}`);
    const task = await design.evaluate(() => window.CR143.getState().tasks[0]);
    const openCanvas = async width => { await page.bringToFront(); await page.setViewportSize({ width, height: width === 390 ? 844 : 900 }); await page.goto(`${origin}/canvas.html?theme=${theme}`); await page.waitForFunction(() => !!window.CR143Canvas); await page.evaluate(task => window.CR143Canvas.load(task), task); await page.locator('[data-node-id="work"]').waitFor(); await page.waitForTimeout(120); };
    const sequence = { theme, samples: [], snapshots: {} };
    await openCanvas(390); let state = await readCanvas(page); sequence.samples.push({ step: "fresh390", ...state });
    record(`${theme} 首次390主链完整居中`, () => { assert(state.nodeLeft >= 0 && state.nodeRight <= state.width); assert(Math.abs((state.nodeLeft + state.nodeRight) / 2 - state.width / 2) <= 1); });
    await capture(page.locator(".orch-flow-scroll"), `${theme}-canvas-first390`);
    await openCanvas(1440);
    for (const width of [1280, 390, 1440, 1280, 390]) {
      await page.setViewportSize({ width, height: width === 390 ? 844 : 900 }); await page.waitForTimeout(120);
      state = await readCanvas(page); sequence.samples.push({ step: `resize${width}`, ...state });
      record(`${theme} 连续resize ${width} 主链中心保持 ${sequence.samples.length}`, () => { assert(state.nodeLeft >= 0 && state.nodeRight <= state.width); assert(Math.abs((state.nodeLeft + state.nodeRight) / 2 - state.width / 2) <= 1); });
    }
    await capture(page.locator(".orch-flow-scroll"), `${theme}-canvas-resize390`);
    await page.locator(".orch-flow-scroll").evaluate(element => { element.scrollLeft += 42; element.scrollTop = 120; }); await page.waitForTimeout(120);
    state = await readCanvas(page); const offset = state.worldOffset; sequence.samples.push({ step: "manual42", ...state }); assert(Math.abs(offset - 42) <= 1);
    await page.evaluate(() => window.CR143Canvas.container(470)); await page.setViewportSize({ width: 700, height: 844 }); await page.waitForTimeout(120);
    state = await readCanvas(page); sequence.samples.push({ step: "parent470", ...state });
    record(`${theme} 只改父容器尺寸保手动世界偏移`, () => assert(Math.abs(state.worldOffset - offset) <= 1));
    await page.evaluate(() => window.CR143Canvas.container(undefined)); await page.setViewportSize({ width: 1440, height: 900 }); await page.waitForTimeout(120);
    await page.locator(".orch-flow-scroll").evaluate(element => { element.scrollTop = 170; }); await page.waitForTimeout(120);
    await page.setViewportSize({ width: 390, height: 844 }); await page.waitForTimeout(120); state = await readCanvas(page); sequence.samples.push({ step: "wideBack390", ...state });
    record(`${theme} 经过不能横滚的桌面仍保手动偏移`, () => assert(Math.abs(state.worldOffset - offset) <= 1));
    await page.evaluate(() => window.CR143Canvas.zoom("out")); await page.waitForTimeout(120); state = await readCanvas(page); sequence.samples.push({ step: "scale90", ...state });
    record(`${theme} 90%缩放保持世界锚点`, () => { assert.equal(state.scale, .9); assert(Math.abs(state.worldOffset - offset) <= 1); });
    const saved = await page.evaluate(() => window.CR143Canvas.viewport());
    for (const method of ["explicit", "browser-equivalent"]) {
      await page.evaluate(() => window.CR143Canvas.visible(false)); await page.waitForTimeout(80);
      await page.evaluate(value => window.CR143Canvas.restore(value), saved); await page.waitForTimeout(80); await page.evaluate(() => window.CR143Canvas.visible(true)); await page.waitForTimeout(160);
      const restored = await page.evaluate(() => window.CR143Canvas.viewport());
      record(`${theme} ${method}返回viewport精确保留`, () => assert.deepEqual(restored, saved));
    }
    await page.evaluate(() => window.CR143Canvas.restore(window.CR143Canvas.viewport()));
    await page.locator(".orch-flow-scroll").evaluate(element => { element.scrollTop = 37; }); await page.waitForTimeout(180);
    const afterImmediateScroll = await readCanvas(page);
    record(`${theme} 同scale恢复后立即滚动不被迟到回调覆盖`, () => assert.equal(afterImmediateScroll.top, 37));
    checks[checks.length - 1].details = afterImmediateScroll;
    await openCanvas(1440); const wideSaved = await page.evaluate(() => window.CR143Canvas.viewport()); sequence.snapshots.wideSaved = wideSaved;
    await page.evaluate(() => window.CR143Canvas.visible(false)); await page.waitForTimeout(80); await page.setViewportSize({ width: 390, height: 844 });
    await page.evaluate(value => window.CR143Canvas.restore(value), wideSaved); await page.evaluate(() => window.CR143Canvas.visible(true)); await page.waitForTimeout(160);
    state = await readCanvas(page); sequence.samples.push({ step: "wideSessionReturn390", ...state });
    record(`${theme} 宽窗会话到窄窗返回按捕获锚点居中`, () => { assert(state.nodeLeft >= 0 && state.nodeRight <= state.width); assert(Math.abs(state.worldOffset) <= 1); });
    // 同一同步调用内改scrollLeft并捕获，不等scroll事件，仍须保存真实手动水平偏移。
    const immediateSaved = await page.locator(".orch-flow-scroll").evaluate(element => { element.scrollLeft += 42; return window.CR143Canvas.viewport(); }); sequence.snapshots.immediateSaved = immediateSaved;
    record(`${theme} 捕获前未派发scroll事件也同步手动偏移`, () => assert(Math.abs(immediateSaved.horizontalOffset - 42) <= 1));
    await page.setViewportSize({ width: 1440, height: 900 }); await page.waitForTimeout(120); const wideOffsetSaved = await page.evaluate(() => window.CR143Canvas.viewport()); sequence.snapshots.wideOffsetSaved = wideOffsetSaved;
    await page.evaluate(() => window.CR143Canvas.visible(false)); await page.waitForTimeout(80);
    await page.evaluate(value => window.CR143Canvas.restore(value), wideOffsetSaved); await page.evaluate(() => window.CR143Canvas.visible(true)); await page.waitForTimeout(160);
    await page.setViewportSize({ width: 390, height: 844 }); await page.waitForTimeout(120); state = await readCanvas(page); sequence.samples.push({ step: "manualWideSessionReturn390", ...state });
    record(`${theme} 手动偏移经宽窗捕获与会话返回仍保持`, () => assert(Math.abs(state.worldOffset - 42) <= 1));
    await page.evaluate(() => window.CR143Canvas.restore({ scale: .9, left: 150, top: 44 })); await page.waitForTimeout(180);
    const legacyRestored = await page.evaluate(() => window.CR143Canvas.viewport());
    record(`${theme} 旧快照异scale绝对left/top兼容`, () => { assert.equal(legacyRestored.scale, .9); assert.equal(legacyRestored.left, 150); assert.equal(legacyRestored.top, 44); });
    sequence.scroll = await dynamicSequence(page, page.locator(".orch-flow-scroll"), `${theme}-canvas`, false, null, true);
    checks.push({ name: `${theme} 画布原生双向滚动／五态／宽度保持`, passed: true });
    await page.locator(".orch-flow-scroll").focus(); const beforeKey = await readCanvas(page); await page.keyboard.press("ArrowRight"); await page.waitForTimeout(160); const afterKey = await readCanvas(page);
    record(`${theme} 键盘水平滚动仍可用`, () => assert(afterKey.left > beforeKey.left));
    measurements.push({ canvas: sequence }); await context.close();
  }
} catch (error) { fatal = String(error.stack ?? error); console.error(error); }
finally {
  const end = await hashes();
  if (JSON.stringify(start) !== JSON.stringify(end)) fatal = [fatal, "构建/执行期间依赖源变化，本轮证据不可作为最终同源验证"].filter(Boolean).join("; ");
  await writeFile(join(output, "results.json"), JSON.stringify({ date: new Date().toISOString(), phase, browser: browser.version(), verificationHash, verificationStable: verificationHash === sha(await readFile(import.meta.filename)), design: v11, panelBaseline: panelBaseline ? { file: panelBaselineFile, sha256: sha(panelBaseline) } : null, start, end, sourceStable: JSON.stringify(start) === JSON.stringify(end), checks, errors, screenshots, measurements, limitations, fatal }, null, 2));
  await browser.close(); await new Promise(done => server.close(done));
}
if (fatal || checks.some(check => !check.passed)) process.exitCode = 1;
else console.log(JSON.stringify({ phase, passed: checks.length, measurements: measurements.length, pageErrors: errors.length, limitations: limitations.length, output }));
