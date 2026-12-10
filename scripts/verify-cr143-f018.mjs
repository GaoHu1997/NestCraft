import assert from "node:assert/strict";
import { build } from "esbuild";
import { createServer } from "node:http";
import { createHash } from "node:crypto";
import { mkdir, readFile, writeFile } from "node:fs/promises";
import { extname, resolve, sep } from "node:path";
import { setTimeout as delay } from "node:timers/promises";
import { chromium } from "file:///C:/Users/gaohu/AppData/Local/npm-cache/_npx/e41f203b7505f1fb/node_modules/playwright/index.mjs";

const out = resolve(process.env.CR143_F018_EVIDENCE || "docs/Test/cr143-f018-resume"), workRoot = resolve("."), pairedOrchestration = resolve(process.env.CR143_F031_SOURCE || "src/modules/orchestration");
await mkdir(out, { recursive: true });
const bundle = await build({ entryPoints: ["scripts/cr143-f018-harness.tsx"], bundle: true, format: "esm", platform: "browser", target: "chrome120", write: false, outdir: "docs/tmp/cr143-f018-bundle", alias: { "@/modules/orchestration": pairedOrchestration, "@": resolve("src") }, loader: { ".woff2": "dataurl", ".woff": "dataurl", ".ttf": "dataurl", ".png": "dataurl", ".svg": "dataurl" }, define: { "process.env.NODE_ENV": '"development"' }, logLevel: "warning" });
const assets = new Map(bundle.outputFiles.map(file => [extname(file.path), Buffer.from(file.contents)]));
const html = '<!doctype html><html lang="zh-CN"><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><link rel="icon" href="data:,"><link rel="stylesheet" href="/bundle.css"><style>html,body,#root{height:100%;width:100%;margin:0;min-height:0}#root{display:flex;flex-direction:column}</style><body><div id="root"></div><script type="module" src="/bundle.js"></script></body></html>';
const server = createServer(async (request, response) => {
  try {
    const pathname = decodeURIComponent(new URL(request.url, "http://localhost").pathname);
    if (pathname === "/bundle.js" || pathname === "/bundle.css") { response.setHeader("Content-Type", pathname.endsWith("css") ? "text/css" : "text/javascript"); response.end(assets.get(extname(pathname))); return; }
    if (pathname.startsWith("/ui/") || pathname.startsWith("/docs/UI/")) {
      const filename = resolve(workRoot, pathname.startsWith("/ui/") ? `public${pathname}` : pathname.slice(1));
      if (!filename.startsWith(`${workRoot}${sep}`)) throw new Error("outside-workspace");
      const mime = { ".html": "text/html", ".css": "text/css", ".js": "text/javascript", ".svg": "image/svg+xml", ".png": "image/png" }[extname(filename)] ?? "application/octet-stream";
      response.setHeader("Content-Type", mime); response.end(await readFile(filename)); return;
    }
    response.setHeader("Content-Type", "text/html; charset=utf-8"); response.end(html);
  } catch { response.statusCode = 404; response.end(); }
});
await new Promise(resolveListen => server.listen(0, "127.0.0.1", resolveListen));
const origin = `http://127.0.0.1:${server.address().port}`;
const browser = await chromium.launch({ executablePath: "C:/Program Files/Google/Chrome/Application/chrome.exe", headless: true, ignoreDefaultArgs: ["--hide-scrollbars"], args: ["--no-proxy-server"] });
const checks = [], errors = [], screenshots = [], scroll = [];
let page;
const check = (name, passed, detail) => { checks.push({ name, passed: Boolean(passed), ...(detail ? { detail } : {}) }); assert.ok(passed, name); };
const shot = async name => { await page.screenshot({ path: resolve(out, `${name}.png`) }); screenshots.push(`${name}.png`); };
const open = async (params = "", viewport = { width: 1440, height: 900 }) => {
  if (page) await page.close();
  page = await browser.newPage({ viewport, deviceScaleFactor: 1 });
  page.setDefaultTimeout(8000);
  page.on("pageerror", error => errors.push(String(error)));
  await page.goto(`${origin}/?${params}`);
  await page.waitForFunction(() => window.__cr143F018 && (document.querySelector(".req-workspace") || document.querySelector(".requirement-flow-picker") || document.querySelector(".orch-cr143")));
};
const selectStory = async () => {
  const story = page.locator('.req-tree-open[title="STORY-0104 取消预约与名额回补"]');
  if (!await story.isVisible()) {
    const revealTree = page.getByRole("button", { name: "显示需求树", exact: true });
    if (await revealTree.isVisible()) await revealTree.click();
    for (const title of ["可预约的社区活动", "预约主流程"]) {
      const expand = page.getByRole("button", { name: `展开${title}`, exact: true });
      if (await expand.isVisible()) await expand.click();
    }
  }
  await story.click();
  const narrowClose = page.locator(".req-tree-pane.pane-overlay").getByRole("button", { name: "隐藏需求树", exact: true });
  if (await narrowClose.isVisible()) await narrowClose.click();
  await page.locator(".requirement-flow-title button").waitFor();
  await page.waitForFunction(() => !document.querySelector(".requirement-flow-title button")?.disabled);
};
const commands = () => page.evaluate(() => window.__cr143F018.calls);
const captureRegion = async (locator, name) => { await locator.screenshot({ path: resolve(out, `${name}.png`) }); screenshots.push(`${name}.png`); };
try {
  await open("view=picker");
  check("正向需求范围默认可为空", await page.locator("output").textContent() === "null");
  await page.getByLabel("关联需求", { exact: true }).selectOption("FEAT-011");
  check("选择器只传稳定层级和编号", JSON.parse(await page.locator("output").textContent()).id === "FEAT-011");
  await page.getByLabel("需求层级", { exact: true }).selectOption("story");
  check("切换层级清除旧范围", await page.locator("output").textContent() === "null");
  await page.getByLabel("关联需求", { exact: true }).selectOption("STORY-0104");
  check("Story只选当前对象", JSON.parse(await page.locator("output").textContent()).kind === "story");
  await shot("picker-light");

  for (const scope of [{ kind: "epic", id: "EPIC-01" }, { kind: "feature", id: "FEAT-011" }]) {
    await open("view=picker");
    const result = await page.evaluate(async selected => window.__cr143F018.generate({ projectId: window.__cr143F018.project.id, scope: selected, name: `${selected.kind}范围`, requestId: `scope-${selected.kind}` }), scope);
    const call = (await commands()).find(item => item.command === "requirement_orchestration_generate");
    check(`${scope.kind}适配器只发送稳定当前范围并返回草稿`, result.flowId === "generated-flow" && call.input.input.scope.id === scope.id && call.input.input.scope.kind === scope.kind);
  }

  await open("view=picker&mode=preview-failure");
  const previewFailure = await page.evaluate(async () => { try { await window.__cr143F018.generate({ projectId: window.__cr143F018.project.id, scope: { kind: "story", id: "STORY-0104" }, name: "重试预检", requestId: "preview-retry" }); return "unexpected"; } catch (error) { return String(error); } });
  check("预检失败不调用生成或执行", /SOURCE_UNREADABLE/.test(previewFailure) && !(await commands()).some(item => item.command === "requirement_orchestration_generate"));
  await page.evaluate(() => window.__cr143F018.setMode("success"));
  await page.evaluate(() => window.__cr143F018.generate({ projectId: window.__cr143F018.project.id, scope: { kind: "story", id: "STORY-0104" }, name: "重试预检", requestId: "preview-retry" }));
  check("预检失败后同请求可重新核对", (await commands()).filter(item => item.command === "requirement_orchestration_preview").length === 2);

  await open("view=picker");
  await page.evaluate(() => Promise.all([1, 2].map(() => window.__cr143F018.generate({ projectId: window.__cr143F018.project.id, scope: { kind: "story", id: "STORY-0104" }, name: "并发同一请求", requestId: "same-request" }))));
  check("同键并发在首次异步预检前已绑定同一版本", (await commands()).filter(item => item.command === "requirement_orchestration_preview").length === 1 && (await commands()).filter(item => item.command === "requirement_orchestration_generate").every(item => item.input.input.expectedScopeHash === "scope-v1"));
  const mismatch = await page.evaluate(async () => { try { await window.__cr143F018.generate({ projectId: window.__cr143F018.project.id, scope: { kind: "story", id: "STORY-0104" }, name: "异内容", requestId: "same-request" }); return false; } catch (error) { return String(error).includes("绑定原需求"); } });
  check("同键不同名称在发出新IPC前明确拒绝", mismatch && (await commands()).filter(item => item.command === "requirement_orchestration_generate").length === 2);

  await open("view=picker&mode=planning-blocked");
  const blocked = await page.evaluate(() => window.__cr143F018.generate({ projectId: window.__cr143F018.project.id, scope: { kind: "story", id: "STORY-0104" }, name: "设计待齐草稿", requestId: "planning-blocked" }));
  check("缺执行设计仍接收可编辑草稿及明确阻断事实", blocked.flowId === "generated-flow" && blocked.planningStoryIds[0] === "STORY-0104" && blocked.eligibleStoryIds.length === 0 && blocked.executionBlockers[0].reasons[0].includes("设计场景"));

  await open("mode=slow"); await selectStory(); await page.locator(".requirement-flow-title button").click();
  await page.locator(".requirement-flow-notice.planning").waitFor();
  check("需求页直接规划且无派发弹窗", await page.locator("dialog[open]").count() === 0);
  check("规划期间阻止重复点击", await page.locator(".requirement-flow-title button").isDisabled());
  await shot("requirements-planning");
  await page.evaluate(() => window.__cr143F018.release());
  await page.locator(".orch143-title").waitFor();
  check("成功直接选中生成流程", await page.locator(".orch143-title").inputValue() === "取消预约与名额回补 · 编排");
  let calls = await commands();
  const generated = calls.find(call => call.command === "requirement_orchestration_generate").input.input;
  check("冻结当前Story版本且未传全局模型或节点数", generated.scope.id === "STORY-0104" && generated.scope.kind === "story" && generated.scope.version === "scope-v1" && generated.expectedScopeHash === "scope-v1" && !("model" in generated) && !("maxNodes" in generated));
  check("当前显示正文版本传给宿主预检以拒绝过期阅读", calls.find(call => call.command === "requirement_orchestration_preview").input.scope.version.startsWith("sha256:"));
  check("生成不发布也不执行节点", !calls.some(call => /orchestration_(?:start|run_now|flow_publish|schedule_current)|execution_worker_start/.test(call.command)));
  check("移除派发二级页与来源页签", await page.locator(".orch-task-nav,.task-dispatch-source-switch").count() === 0);
  check("统一列表包含旧任务与分析行", await page.locator(".orch143-task").count() >= 3);
  await shot("generated-unified");
  await page.locator(".orch143-task").filter({ hasText: "分析记录" }).click();
  await page.locator(".task-legacy-body").waitFor();
  await page.getByText("历史记录仅显示已保存的原过程；未记录流程图和节点会话。").waitFor();
  check("旧记录只读原过程且不构造图", await page.locator(".task-legacy-body").count() === 1 && await page.locator(".task-legacy-body .orch-canvas-wrap").count() === 0);
  await shot("historical-analysis");
  await page.evaluate(() => window.__cr143F018.locate({ kind: "orchestration", projectId: window.__cr143F018.project.id, taskId: "task-historical" }));
  await page.locator(".task-legacy-detail").filter({ hasText: "task-historical" }).waitFor();
  await page.locator(".orch143-task").filter({ hasText: "取消预约与名额回补 · 编排" }).click(); await page.locator(".orch143-title").waitFor();
  await page.evaluate(() => window.__cr143F018.locate({ kind: "orchestration", projectId: window.__cr143F018.project.id, taskId: "task-historical" }));
  const repeatedLegacyFound = await page.locator(".task-legacy-detail").filter({ hasText: "task-historical" }).waitFor({ timeout: 5000 }).then(() => true).catch(() => false);
  checks.push({ name: "重复定位同一历史任务仍恢复真实详情", passed: repeatedLegacyFound });
  if (!repeatedLegacyFound) await shot("repeat-legacy-unresolved");

  for (const mode of ["failure", "unavailable"]) {
    await open(`mode=${mode}`); await selectStory(); await page.locator(".requirement-flow-title button").click();
    await page.locator(`.requirement-flow-notice.${mode === "unavailable" ? "unavailable" : "failed"}`).waitFor();
    check(`${mode}保留所选正文与输入`, await page.locator('[data-entity-id="STORY-0104"]').count() === 1 && await page.getByRole("button", { name: "重试", exact: true }).count() === 1);
    await shot(`requirements-${mode}`);
    await page.evaluate(() => window.__cr143F018.setMode("success"));
    await page.getByRole("button", { name: "重试", exact: true }).click(); await page.locator(".orch143-title").waitFor();
    calls = await commands();
    const attempts = calls.filter(call => call.command === "requirement_orchestration_generate");
    check(`${mode}重试原请求和原版本`, attempts.length === 2 && JSON.stringify(attempts[0].input) === JSON.stringify(attempts[1].input) && calls.filter(call => call.command === "requirement_orchestration_preview").length === 1);
  }

  await open("mode=lost"); await selectStory(); await page.locator(".requirement-flow-title button").click();
  await page.locator(".requirement-flow-notice.failed").waitFor();
  await page.evaluate(() => window.__cr143F018.setVersion("changed-after-unknown"));
  await page.getByRole("button", { name: "重试", exact: true }).click(); await page.locator(".orch143-title").waitFor();
  calls = await commands();
  check("未知回执重试不换版本且无重复草稿", calls.filter(call => call.command === "requirement_orchestration_preview").length === 1 && calls.filter(call => call.command === "requirement_orchestration_generate").every(call => call.input.input.expectedScopeHash === "scope-v1") && await page.evaluate(() => window.__cr143F018.flows().length === 1));

  await open("mode=baseline"); await selectStory(); await page.locator(".requirement-flow-title button").click(); await page.getByRole("button", { name: "重新核对并生成" }).waitFor();
  await page.evaluate(() => { window.__cr143F018.setMode("success"); window.__cr143F018.setVersion("scope-v2"); });
  await page.getByRole("button", { name: "重新核对并生成" }).click(); await page.locator(".orch143-title").waitFor();
  calls = await commands();
  check("已证实基线拒绝后显式重检新版本", calls.filter(call => call.command === "requirement_orchestration_preview").length === 2 && calls.filter(call => call.command === "requirement_orchestration_generate").at(-1).input.input.expectedScopeHash === "scope-v2");

  await open("mode=active"); await selectStory(); await page.locator(".requirement-flow-title button").click();
  await page.locator(".task-legacy-detail").waitFor({ timeout: 10000 });
  check("活动任务自动定位原历史行", (await page.locator(".task-legacy-detail").textContent()).includes("task-historical"));
  await shot("existing-active-task");

  await open("mode=active-multiple"); await selectStory(); await page.locator(".requirement-flow-title button").click();
  await page.locator(".requirement-flow-notice.failed").waitFor();
  check("多活动任务明确列出真实候选且不擅自选择", await page.locator(".requirement-flow-notice button").count() === 2 && await page.locator(".task-legacy-detail").count() === 0);
  await page.locator(".requirement-flow-notice button").filter({ hasText: "task-historical".replace(/^task-/, "").slice(0, 8) }).click(); await page.locator(".task-legacy-detail").waitFor();
  check("多活动记录点击后精确定位", (await page.locator(".task-legacy-detail").textContent()).includes("task-historical"));

  await open("mode=unavailable"); await selectStory(); await page.locator(".requirement-flow-title button").click(); await page.locator(".requirement-flow-notice.unavailable").waitFor();
  await page.getByRole("button", { name: "从空白开始", exact: true }).click();
  const blankDialog = page.getByRole("dialog"); await blankDialog.waitFor();
  check("需求规划失败从同一新建入口预选空白", await blankDialog.getByRole("button", { name: /空白/ }).getAttribute("aria-pressed") === "true" && await blankDialog.getByLabel("新任务名称").inputValue() === "新任务");

  await open("tab=tasks&mode=strict-version"); await page.locator(".orch143-sidebar-head button").click();
  const strictDialog = page.getByRole("dialog"); await strictDialog.getByLabel("关联需求", { exact: true }).selectOption("FEAT-011");
  await strictDialog.getByLabel("新任务名称").fill("保留过期选择的名称");
  await page.evaluate(() => window.__cr143F018.setVersion("scope-v2"));
  await strictDialog.getByRole("button", { name: "创建流程", exact: true }).click();
  await strictDialog.getByRole("button", { name: "重新核对并生成", exact: true }).waitFor();
  check("关联创建发现过期版本后保留名称和范围且未发生成", await strictDialog.getByLabel("新任务名称").inputValue() === "保留过期选择的名称" && await strictDialog.getByLabel("关联需求", { exact: true }).inputValue() === "FEAT-011" && !(await commands()).some(item => item.command === "requirement_orchestration_generate"));
  await strictDialog.getByRole("button", { name: "重新核对并生成", exact: true }).click();
  const recheckCreated = await page.locator(".orch143-title").waitFor({ timeout: 5000 }).then(() => true).catch(() => false);
  checks.push({ name: "关联创建显式重核丢弃已证实过期的源版本并采用新预检", passed: recheckCreated && (await commands()).filter(item => item.command === "requirement_orchestration_generate").at(-1)?.input.input.expectedScopeHash === "scope-v2" });
  if (!recheckCreated) await shot("create-recheck-stale-version");

  await open("mode=unavailable", { width: 390, height: 844 }); await selectStory(); await page.locator(".requirement-flow-title button").click();
  await page.locator(".requirement-flow-notice.unavailable").waitFor();
  check("窄屏无页面横向溢出", await page.evaluate(() => document.documentElement.scrollWidth === innerWidth));
  await shot("requirements-unavailable-390");

  for (const theme of ["light", "dark"]) {
    await open(`mode=success&theme=${theme}`); await selectStory(); await delay(800);
    const reader = page.locator(".req-reader");
    const before = await reader.evaluate(element => ({ width: element.clientWidth, top: element.scrollTop, active: element.classList.contains("scrollbar-active"), max: element.scrollHeight - element.clientHeight }));
    check(`${theme}需求正文有真实原生滚动空间且初始隐藏`, !before.active && before.max > 200);
    await shot(`scroll-${theme}-initial`);
    const bounds = await reader.boundingBox(); await page.mouse.move(bounds.x + 30, bounds.y + 60); await delay(800);
    check(`${theme}悬停不唤醒滚动条`, !await reader.evaluate(element => element.classList.contains("scrollbar-active")));
    await page.mouse.wheel(0, 250); await delay(80);
    const activeScroll = await reader.evaluate(element => ({ top: element.scrollTop, active: element.classList.contains("scrollbar-active"), width: element.clientWidth, parent: element.parentElement.classList.contains("scrollbar-active") }));
    check(`${theme}实际滚动仅目标容器显示且宽度不变`, activeScroll.active && activeScroll.top > before.top && activeScroll.width === before.width && !activeScroll.parent);
    await shot(`scroll-${theme}-active`); await delay(420); await page.mouse.wheel(0, 190); await delay(420);
    check(`${theme}连续滚动重置隐藏计时`, await reader.evaluate(element => element.classList.contains("scrollbar-active")));
    await delay(400); check(`${theme}停止滚动700ms后隐藏且位置保持`, await reader.evaluate(element => !element.classList.contains("scrollbar-active") && element.scrollTop > 0));
    await shot(`scroll-${theme}-stopped`); scroll.push({ container: ".req-reader", theme, width: 1440, states: ["initial", "hover", "scroll", "continuous", "stopped"], before, activeScroll });
  }

  for (const viewport of [{ width: 1440, height: 900 }, { width: 390, height: 844 }]) {
    for (const theme of ["light", "dark"]) {
      await open(`tab=tasks&theme=${theme}`, viewport);
      await page.locator(".orch143-sidebar-head button").click();
      await captureRegion(page.getByRole("dialog"), `software-create-${viewport.width}-${theme}`);
      const design = await browser.newPage({ viewport, deviceScaleFactor: 1 });
      design.on("pageerror", error => errors.push(`design: ${error}`));
      await design.goto(`${origin}/docs/UI/orchestration-cr143/index.html?fresh=1&theme=${theme}`);
      await design.waitForFunction(() => window.CR143?.version === "UI-CR143-v1");
      await design.locator('[data-action="new"]').click();
      await captureRegion(design.getByRole("dialog"), `design-create-${viewport.width}-${theme}`);
      await design.close();
    }
  }

  await open("tab=tasks", { width: 390, height: 420 }); await page.locator(".orch143-sidebar-head button").click();
  const dialogBody = page.locator("dialog .modal-body"), nameInput = page.getByLabel("新任务名称");
  await nameInput.fill("保留当前需求输入");
  await nameInput.evaluate(element => { element.focus(); element.setSelectionRange(1, 4, "backward"); window.__cr143OriginalInput = element; });
  const modalBefore = await dialogBody.evaluate(element => ({ width: element.clientWidth, height: element.clientHeight, max: element.scrollHeight - element.clientHeight, active: element.classList.contains("scrollbar-active") }));
  check("窄窗创建框真实溢出且初始隐藏", modalBefore.max > 0 && !modalBefore.active);
  await shot("scroll-modal-initial");
  const modalBounds = await dialogBody.boundingBox(); await page.mouse.move(modalBounds.x + 28, modalBounds.y + 75); await delay(800);
  check("创建框悬停保持隐藏及输入选区", !await dialogBody.evaluate(element => element.classList.contains("scrollbar-active")) && await nameInput.evaluate(element => element.selectionStart === 1 && element.selectionEnd === 4 && element === window.__cr143OriginalInput));
  await page.mouse.wheel(0, 180); await delay(80);
  check("创建框实际滚动显示且不唤醒外层", await dialogBody.evaluate(element => element.scrollTop > 0 && element.classList.contains("scrollbar-active") && !element.parentElement.classList.contains("scrollbar-active") && element.clientWidth > 0));
  await shot("scroll-modal-active"); await delay(850);
  check("创建框停止后隐藏且不丢输入焦点选区和宽度", await dialogBody.evaluate(element => !element.classList.contains("scrollbar-active")) && await dialogBody.evaluate(element => element.clientWidth) === modalBefore.width && await nameInput.evaluate(element => element.value === "保留当前需求输入" && element.selectionStart === 1 && element.selectionEnd === 4 && document.activeElement === element && element === window.__cr143OriginalInput));
  await shot("scroll-modal-stopped"); scroll.push({ container: "dialog .modal-body", viewport: { width: 390, height: 420 }, theme: "light", before: modalBefore, inputIdentityAndSelectionMaintained: true });
  check("无浏览器页面异常", errors.length === 0, errors);
} catch (error) {
  checks.push({ name: "完整组件验证流程", passed: false, detail: String(error) });
  if (page) await shot("failed-final-state").catch(() => undefined);
  throw error;
} finally {
  const sourceFiles = ["src/modules/projects/Workspace.tsx", "src/modules/projects/RequirementsReading.tsx", "src/modules/projects/TaskDispatchRunViews.tsx", "src/modules/projects/RequirementFlowPicker.tsx", "src/modules/projects/requirement-orchestration.ts", "src/modules/projects/requirement-flow.css", "src/modules/locate.ts", resolve(pairedOrchestration, "OrchestrationPanel.tsx")];
  const hashes = Object.fromEntries(await Promise.all(sourceFiles.map(async file => [file, createHash("sha256").update(await readFile(file)).digest("hex")])));
  await writeFile(resolve(out, "results.json"), JSON.stringify({ generatedAt: new Date().toISOString(), browser: browser.version(), scope: "FEAT-018 正式组件 + 合成IPC；FEAT031前端直接从独立worktree按约定接口打包，非最终集成证据；未调用真实模型/CLI/用户数据库。", checks, errors, screenshots, scroll, hashes, fullVisualStatus: "完整同条件设计/软件对照待集成方检查；本报告不声称全软件视觉一致。" }, null, 2));
  await browser.close(); await new Promise(resolveClose => server.close(resolveClose));
}
console.log(JSON.stringify({ checks: checks.length, failed: checks.filter(item => !item.passed).length, errors: errors.length, screenshots: screenshots.length, output: out }));
process.exitCode = checks.some(item => !item.passed) || errors.length ? 1 : 0;
