// CR-166 UI-CR166-v1.2.1 独立设计验证；同一环境 run 的 before/after 证据只新增，不覆盖。
// 只访问 docs/UI 设计资源；不修改软件源码、harness、cargo 或正式构建产物。
// Edge headless 不使用 --hide-scrollbars，覆盖 468/360/1440、浅/深、R2 状态和 UI-SCROLL-001。
import assert from "node:assert/strict";
import { mkdirSync, writeFileSync, readFileSync, existsSync, readdirSync } from "node:fs";
import { resolve, join } from "node:path";
import { createHash } from "node:crypto";
import { pathToFileURL } from "node:url";

const pwPath = "C:/Users/gaohu/AppData/Local/npm-cache/_npx/e41f203b7505f1fb/node_modules/playwright/index.mjs";
const { chromium } = await import(pathToFileURL(pwPath).href);
const edgePath = [
  "C:/Program Files (x86)/Microsoft/Edge/Application/msedge.exe",
  "C:/Program Files/Microsoft/Edge/Application/msedge.exe",
].find(existsSync);
assert.ok(edgePath, "Edge executable must exist");

const designFile = resolve("docs/UI/chat-thinking-subagent-cr166/index.html");
const runId = process.env.CR166_DESIGN_RUN_ID;
const phase = process.env.CR166_DESIGN_PHASE || "after";
assert.ok(runId && /^[a-zA-Z0-9_-]+$/.test(runId), "CR166_DESIGN_RUN_ID must come from the execution environment");
assert.ok(/^[a-zA-Z0-9_-]+$/.test(phase), "phase must be a safe evidence name");
const runRoot = resolve(`docs/Test/screenshots/cr166-design-v1.2-${runId}`);
const outDir = join(runRoot, phase);
const resultPath = resolve(`docs/Test/cr166-design-v1.2-${runId}-${phase}-results.json`);
assert.ok(!existsSync(outDir) && !existsSync(resultPath), "an existing evidence phase must never be overwritten");
mkdirSync(runRoot, { recursive: true });
mkdirSync(outDir);
const entryUrl = pathToFileURL(designFile).href;
const checks = [];
const failures = [];
const screenshots = [];
const screenshotMetadata = [];
const scrollEvidence = [];
const pageErrors = [];
const consoleErrors = [];
const resourcePaths = [
  "docs/UI/chat-thinking-subagent-cr166/index.html",
  "docs/UI/chat-thinking-subagent-cr166/chat-cr166.css",
  "docs/UI/chat-thinking-subagent-cr166/chat-cr166.js",
];
const resources = Object.fromEntries(resourcePaths.map((path) => [path, sha256(resolve(path))]));
const historicalPaths = ["docs/Test/cr166-design-v1.2-results.json", "docs/Test/cr166-design-v1.2-final-results.json"];
for (const dir of ["docs/Test/screenshots/cr166-design-v1.2", "docs/Test/screenshots/cr166-design-v1.2-final"]) {
  if (existsSync(resolve(dir))) historicalPaths.push(...readdirSync(resolve(dir)).filter((name) => /\.png$/.test(name)).map((name) => `${dir}/${name}`));
}
const historyBefore = Object.fromEntries(historicalPaths.filter((path) => existsSync(resolve(path))).map((path) => [path, sha256(resolve(path))]));
const check = (name, condition, detail = "") => {
  try {
    assert.ok(condition, `${name}${detail ? ` (${detail})` : ""}`);
    checks.push({ name, status: "passed", detail });
  } catch (error) {
    failures.push({ name, detail: error.message });
    checks.push({ name, status: "failed", detail: error.message });
  }
};

const browser = await chromium.launch({
  executablePath: edgePath,
  headless: true,
  ignoreDefaultArgs: ["--hide-scrollbars"],
});

async function openPage(viewport, scene = "sidebar-running", theme = "light") {
  const page = await browser.newPage({ viewport });
  const errors = [];
  page.on("pageerror", (error) => { errors.push(`pageerror: ${error.message}`); pageErrors.push({ scene, theme, message: error.message }); });
  page.on("console", (message) => { if (message.type() === "error") { errors.push(`console: ${message.text()}`); consoleErrors.push({ scene, theme, message: message.text() }); } });
  page.__errors = errors;
  page.__scene = scene;
  page.__theme = theme;
  await page.goto(`${entryUrl}?scene=${scene}&theme=${theme}`, { waitUntil: "load" });
  await page.waitForSelector("#chat-host");
  await page.waitForTimeout(120);
  check(`${scene} 页面无异常`, errors.length === 0, errors.join(" | "));
  return page;
}

async function shot(page, name, evidence = {}) {
  const path = join(outDir, name);
  await page.screenshot({ path, fullPage: false });
  screenshots.push(name);
  const png = readFileSync(path);
  screenshotMetadata.push({
    file: name, absolutePath: path, scene: page.__scene, theme: page.__theme,
    viewport: page.viewportSize(), imageSize: { width: png.readUInt32BE(16), height: png.readUInt32BE(20) },
    scale: 1, url: page.url(), capturedAt: new Date().toISOString(), sha256: sha256(path),
    chatContainer: await page.locator("#chat-host").boundingBox(),
    font: await page.locator("body").evaluate((el) => ({ family: getComputedStyle(el).fontFamily, size: getComputedStyle(el).fontSize })),
    designVersion: await page.title().then((title) => title.match(/UI-CR166-v[\d.]+/)?.[0]), resources,
    ...evidence,
  });
}

function sha256(path) {
  return createHash("sha256").update(readFileSync(path)).digest("hex").toUpperCase();
}

async function checkLayout(page, label) {
  check(`${label} 无横向溢出`, await page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth));
  check(`${label} 模型和唯一动作键可读且同组`, await page.locator(".bar-right").evaluate((el) => {
    const model = el.querySelector("#model-chip");
    const action = el.querySelector("#btn-send");
    const rect = el.getBoundingClientRect();
    return model && action && model.scrollWidth <= model.clientWidth + 1 &&
      model.getBoundingClientRect().right <= action.getBoundingClientRect().left &&
      action.getBoundingClientRect().right <= rect.right + 1;
  }));
}

// 只通过真实 mouse.wheel 产生位置变化；不写 scrollTop、不注入隐藏样式。
async function wheelFrames(page, selector, region, label) {
  const target = page.locator(selector).first();
  const measure = await target.evaluate((el) => ({ height: el.clientHeight, scrollHeight: el.scrollHeight, width: el.clientWidth }));
  if (measure.scrollHeight <= measure.height + 1) {
    checks.push({ name: `${label} ${region} 滚动`, status: "not_applicable", detail: `本场景无溢出：${JSON.stringify(measure)}` });
    scrollEvidence.push({ scene: page.__scene, theme: page.__theme, region, status: "not_applicable", measure });
    return;
  }
  await target.evaluate((el) => {
    el.__cr166Scrolls = [];
    el.__cr166Wheels = [];
    el.addEventListener("scroll", (event) => el.__cr166Scrolls.push({ at: performance.now(), top: el.scrollTop, trusted: event.isTrusted }));
    el.addEventListener("wheel", (event) => el.__cr166Wheels.push({ at: performance.now(), deltaY: event.deltaY, trusted: event.isTrusted }));
  });
  let box = await target.boundingBox();
  assert.ok(box, `${region} must be on screen`);
  const visibleBox = () => target.evaluate((el) => {
    const rect = el.getBoundingClientRect();
    const clip = { left: Math.max(0, rect.left), right: Math.min(window.innerWidth, rect.right), top: Math.max(0, rect.top), bottom: Math.min(window.innerHeight, rect.bottom) };
    for (let parent = el.parentElement; parent; parent = parent.parentElement) {
      if (/auto|scroll|hidden|clip/.test(getComputedStyle(parent).overflowY)) {
        const bounds = parent.getBoundingClientRect();
        clip.top = Math.max(clip.top, bounds.top); clip.bottom = Math.min(clip.bottom, bounds.bottom);
      }
    }
    return clip;
  });
  let clip = await visibleBox();
  if (clip.bottom - clip.top < 12) {
    const parent = await page.locator("#main-msgs").boundingBox();
    await page.mouse.move(parent.x + parent.width - 14, parent.y + parent.height / 2);
    await page.mouse.wheel(0, Math.round(box.y + box.height / 2 - parent.y - parent.height / 2));
    await page.waitForTimeout(820);
    box = await target.boundingBox(); clip = await visibleBox();
  }
  check(`${label} ${region} 采样点在真实可见目标内`, clip.bottom - clip.top >= 12);
  await page.mouse.move(Math.min(box.x + box.width - 14, clip.right - 3), clip.top + Math.min((clip.bottom - clip.top) / 2, 60));
  await page.mouse.wheel(0, -3000);
  await page.waitForTimeout(820);
  const observe = () => target.evaluate((el) => {
    const parents = [];
    for (let parent = el.parentElement; parent; parent = parent.parentElement) if (parent.scrollHeight > parent.clientHeight + 1) parents.push({ id: parent.id, active: parent.classList.contains("scrollbar-active"), top: parent.scrollTop });
    const last = el.__cr166Scrolls.at(-1);
    return { active: el.classList.contains("scrollbar-active"), top: el.scrollTop, width: el.clientWidth,
      elapsedSinceLastScrollMs: last ? performance.now() - last.at : null, parents,
      wheels: [...el.__cr166Wheels], scrolls: [...el.__cr166Scrolls],
      editor: el instanceof HTMLTextAreaElement ? { value: el.value, start: el.selectionStart, end: el.selectionEnd } : null };
  });
  const initial = await observe();
  check(`${label} ${region} initial 隐藏且悬停不唤醒`, !initial.active);
  await shot(page, `wheel-${label}-${region}-initial.png`, { region, state: "initial", scroll: initial });
  await page.mouse.wheel(0, 160);
  let activeWaitError = "";
  await page.waitForFunction(({ selector, before }) => document.querySelector(selector).scrollTop !== before, { selector, before: initial.top }, { timeout: 2000 }).catch((error) => { activeWaitError = error.message; });
  const active = await observe();
  check(`${label} ${region} wheel 真实位置变化后显示`, active.active && active.top !== initial.top && active.wheels.some((event) => event.deltaY > 0 && event.trusted), activeWaitError);
  check(`${label} ${region} 嵌套滚动不唤醒父容器`, active.parents.every((parent) => !parent.active));
  await shot(page, `wheel-${label}-${region}-active.png`, { region, state: "active", scroll: active });
  await page.waitForTimeout(230);
  await page.mouse.wheel(0, -60);
  let continuousWaitError = "";
  await page.waitForFunction(({ selector, before }) => document.querySelector(selector).scrollTop !== before, { selector, before: active.top }, { timeout: 2000 }).catch((error) => { continuousWaitError = error.message; });
  const continuous = await observe();
  check(`${label} ${region} 连续 wheel 保持显示并重新计时`, continuous.active && continuous.top !== active.top, continuousWaitError);
  await page.waitForTimeout(760);
  const stopped = await observe();
  check(`${label} ${region} 最后滚动 700ms 后隐藏且宽度不变`, !stopped.active && stopped.elapsedSinceLastScrollMs >= 700 && stopped.width === initial.width);
  check(`${label} ${region} 保留编辑文本与选区`, !initial.editor || JSON.stringify(initial.editor) === JSON.stringify(stopped.editor));
  await shot(page, `wheel-${label}-${region}-stopped.png`, { region, state: "stopped", scroll: stopped });
  scrollEvidence.push({ scene: page.__scene, theme: page.__theme, region, status: active.active && continuous.active && !stopped.active && stopped.elapsedSinceLastScrollMs >= 700 ? "passed" : "failed", initial, active, continuous, stopped });
}

// 1. 468px 运行态：R2 同源 permission/model/stop/tool summary + partial stats。
const running = await openPage({ width: 468, height: 831 }, "sidebar-running");
check("468px 运行态显示当前权限受限", await running.locator("#permission-label").textContent() === "受限");
check("468px 运行态显示当前模型 Medium", await running.locator("#model-chip").textContent() === "Sonnet 4.6 · Medium");
check("CR-167 入口保留条件显隐而非强加普通运行页", await running.locator("#memory-wrap").isHidden());
check("思考过程 summary 保留真实过程计数风格", (await running.locator("#active-proc .proc-counts").textContent()).trim() === "1 思考 · 2 次工具 · 1 个子智能体");
check("输入栏不新增工具摘要控件", await running.locator("#tool-summary-chip").count() === 0);
check("输入栏只有一个动作节点，未新增独立停止键", await running.locator("#btn-stop").count() === 0 && await running.locator("#btn-send").count() === 1);
check("运行空草稿唯一发送键切为 stop 方块", await running.locator("#btn-send").isVisible() && await running.locator("#btn-send").getAttribute("data-action") === "stop" && await running.locator("#btn-send svg rect").count() === 1);
check("运行态 partial 仅显示可信 2 轮 6 步", await running.locator("#stats-bar > span").allTextContents().then((v) => v.length === 1 && v[0] === "2 轮 6 步"));
check("运行态不填充 token/context/模型工具耗时", await running.locator("#stats-bar").textContent().then((v) => !/41k|tok|模型|工具 9\.2s/.test(v)));
check("主思考区不内联倾倒子智能体正文", await running.locator("#main-msgs .chat-agent-output, #main-msgs .chat-agent-full-task").count() === 0);
check("运行态包含两个可点击实时活动卡", await running.locator("#main-msgs .sa-card[data-open-agent]").count() === 2);
await checkLayout(running, "468px light");
check("当前可视资源声明修正版本", (await running.title()).includes("UI-CR166-v1.2.1"));
await shot(running, "01-sidebar-running-468-light.png");

await running.locator("#composer-ta").fill("运行期间的排队草稿");
check("运行非空草稿使用发送/queue，不新增第二操作", await running.locator("#btn-send").getAttribute("data-action") === "send" && (await running.locator("#btn-send").getAttribute("title")).includes("排队") && await running.locator("#btn-stop").count() === 0);
await shot(running, "02-sidebar-queue-draft-468-light.png");
await running.locator("#composer-ta").fill("");
await running.locator('#btn-send[data-action="stop"], #btn-stop:not([hidden])').first().click();
check("停止后同一个动作键恢复发送且空草稿禁用", await running.locator("#btn-send").isVisible() && await running.locator("#btn-send").getAttribute("data-action") === "send" && await running.locator("#btn-send").isDisabled());
await running.locator("#composer-ta").fill("保留中的草稿");
check("输入草稿后发送键显示且停止键隐藏", await running.locator("#btn-send").isVisible() && await running.locator("#btn-stop").isHidden());
await shot(running, "02-sidebar-stopped-468-light.png");
await running.close();

// 2. CR-101 partial-known 对照：唯一可信组不扩散。
const partial = await openPage({ width: 468, height: 831 }, "stats-partial-known");
const partialGroups = await partial.locator("#stats-bar > span").allTextContents();
check("partial-known 仅有一个会话统计组", partialGroups.length === 1 && partialGroups[0] === "2 轮 6 步");
check("partial-known 未生成统计详情浮层", await partial.locator("#stats-bar .stats-detail").count() === 0);
check("partial provenance 明确未上报组省略", (await partial.locator("#stats-bar").textContent()).includes("未上报组省略"));
await shot(partial, "03-stats-partial-known-468-light.png");
await partial.close();

// 3. 完整合成态：主 bar 三个 CR-101 可信组，时长在详情浮层。
const complete = await openPage({ width: 468, height: 831 }, "stats-complete-synthetic");
const completeGroups = await complete.locator("#stats-bar > span").allTextContents();
check("完整 synthetic 主 bar 有三组可信统计", completeGroups.length === 3 && completeGroups[0] === "2 轮 6 步" && completeGroups[1] === "41.2K tok · 缓存 82%" && completeGroups[2].includes("21%"), JSON.stringify(completeGroups));
check("完整 synthetic 三组带 CR-101 语义分组标记", await complete.locator("#stats-bar > span").evaluateAll((els) => els.map((el) => el.dataset.statsGroup).join(",") === "session,token,context"));
check("完整 synthetic 主 bar 不把模型工具时长当第四组", !completeGroups.some((v) => /模型|工具/.test(v)));
check("完整 synthetic 主 bar 使用动态圆环而非静态字形", await complete.locator(".stats-context-ring circle[data-context-fill]").count() === 1 && !(await complete.locator('#stats-bar > span[data-stats-group="context"]').textContent()).includes("◔"));
check("动态圆环和主 bar 百分比同源", await complete.locator(".stats-context-ring circle[data-context-fill]").evaluateAll((els) => els.length === 1 && els[0].getAttribute("stroke-dasharray") === "21 100"));
check("完整 synthetic 统计详情含大写窗口与毫秒时长", (await complete.locator("#stats-bar .stats-detail").textContent()).includes("窗口 41K / 200K · 模型 18400ms · 工具 9200ms"));
check("完整 synthetic raw 源与总量/缓存/当前窗口一致", await complete.evaluate(() => {
  const raw = window.CR166_DESIGN_FIXTURE?.stats.completeSynthetic;
  if (!raw) return false;
  return raw.tokensIn === 7200 && raw.cacheRead === 33000 && raw.tokensOut === 1000 &&
    raw.tokensIn + raw.cacheRead + raw.tokensOut === 41200 && raw.contextUsed === 41000 && raw.contextLimit === 200000 &&
    Math.round(raw.cacheRead / (raw.tokensIn + raw.cacheRead) * 100) === 82 && Math.round(raw.contextUsed / raw.contextLimit * 100) === 21;
}));
check("完整 synthetic 明确非真实用户记录", (await complete.locator("#stats-bar").textContent()).includes("合成夹具"));
await complete.locator("#stats-bar .stats-detail summary").click();
await shot(complete, "04-stats-complete-synthetic-468-light.png");
await complete.close();

// 4. CR-167 记忆浮层：三层、可操作控件与内存夹具限制。
const memory = await openPage({ width: 468, height: 831 }, "memory-inherited");
check("记忆场景显示 CR-167 三层入口", await memory.locator("#memory-wrap:not([hidden])").count() === 1 && await memory.locator("#memory-popover:not([hidden])").count() === 1);
check("记忆浮层含三层页签", await memory.locator(".chat-mem-tab").count() === 3);
check("记忆浮层含快速记录与抽取/清空操作", await memory.locator("#memory-compose, #memory-extract, #memory-clear").count() === 3);
check("记忆清单实际可滚动", await memory.locator("#memory-tier-list").evaluate((el) => el.scrollHeight > el.clientHeight));
await memory.locator('.chat-mem-tab[data-tier="project"]').click();
check("记忆页签可切换到项目层", await memory.locator('.chat-mem-tab[data-tier="project"]').getAttribute("aria-selected") === "true" && (await memory.locator("#memory-tier-rule").textContent()).includes("项目长期记忆"));
await memory.locator("#memory-note-input").fill("仅原型内存的新便签");
await memory.locator("#memory-compose").locator("button").click();
check("记忆快速记录更新当前夹具列表", (await memory.locator("#memory-tier-list").textContent()).includes("仅原型内存的新便签"));
check("记忆展示未泄露 secret", !/Bearer|Authorization|api[_ -]?key|token\s*[:=]/i.test(await memory.locator("#memory-popover").textContent()));
await shot(memory, "05-memory-inherited-468-light.png");

await wheelFrames(memory, "#memory-tier-list", "memory-list", "468-light");
await memory.close();

// 5. 宽屏工作台：历史/新建左栏与共用会话。
const wide = await openPage({ width: 1440, height: 900 }, "workbench-wide");
check("1440px 工作台显示历史左栏", await wide.locator("#workspace-backdrop").isVisible() && await wide.locator("#wb-history-panel").isVisible());
check("历史左栏包含搜索与新会话入口", await wide.locator("#wb-history-search, #wb-new-session").count() === 2);
check("历史左栏显示运行中与今天分组", (await wide.locator("#wb-history-panel").textContent()).includes("运行中") && (await wide.locator("#wb-history-panel").textContent()).includes("今天"));
check("宽屏共用 ChatPanel 阅读列不横溢", await wide.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth));
check("1440px 左 rail brand/crumb/branch 均在栏内且未删除", await wide.locator("#workspace-backdrop").evaluate((el) => {
  const rail = el.getBoundingClientRect();
  return [".wb-brand", ".wb-crumb", ".wb-branch-pill"].every((selector) => {
    const node = el.querySelector(selector), box = node.getBoundingClientRect();
    return box.width > 0 && box.left >= rail.left && box.right <= rail.right + 1 && node.scrollWidth <= node.clientWidth + 1;
  });
}));
await wide.locator("#wb-history-search").fill("本地 Worktree");
check("历史搜索仍可实际筛选", await wide.locator(".wb-session:not([hidden])").count() === 1);
await wide.locator("#wb-history-search").fill("");
await checkLayout(wide, "1440px light");
await shot(wide, "06-workbench-wide-1440-light.png");
await wide.close();

// 6. 360px 窄栏与深色覆盖。
const narrow = await openPage({ width: 360, height: 844 }, "narrow");
check("360×844 窄栏无横向溢出", await narrow.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth));
check("窄栏头部控件未重叠", await narrow.evaluate(() => {
  const ids = ["btn-history", "btn-agents-menu", "btn-new-session"];
  const rects = ids.map((id) => document.getElementById(id)?.getBoundingClientRect()).filter(Boolean);
  return rects.every((r, i) => rects.slice(i + 1).every((next) => r.right <= next.left || next.right <= r.left));
}));
await checkLayout(narrow, "360px light");
await shot(narrow, "07-narrow-360-light.png");
await narrow.close();

const dark = await openPage({ width: 1440, height: 900 }, "workbench-wide", "dark");
check("深色主题应用成功", await dark.locator("html").getAttribute("data-theme") === "dark");
await checkLayout(dark, "1440px dark");
await shot(dark, "08-dark-1440.png");
await dark.close();

const darkSidebar = await openPage({ width: 468, height: 831 }, "sidebar-running", "dark");
check("468px 深色侧栏显示状态与唯一停止动作", await darkSidebar.locator("#permission-label").textContent() === "受限" && await darkSidebar.locator("#btn-send").getAttribute("data-action") === "stop");
await checkLayout(darkSidebar, "468px dark");
await shot(darkSidebar, "09-dark-sidebar-468.png");
await darkSidebar.close();

for (const theme of ["light", "dark"]) {
  const tiny = await openPage({ width: 360, height: 844 }, "narrow", theme);
  await checkLayout(tiny, `360px ${theme}`);
  await shot(tiny, `matrix-narrow-360-${theme}.png`);
  await tiny.close();
  const full = await openPage({ width: 468, height: 831 }, "stats-complete-synthetic", theme);
  await shot(full, `matrix-full-synthetic-468-${theme}.png`);
  await full.locator("#stats-bar .stats-detail summary").click();
  await shot(full, `matrix-full-synthetic-detail-468-${theme}.png`);
  await full.close();
  for (const item of [
    { scene: "sidebar-running", selector: "#main-msgs", region: "main-messages" },
    { scene: "memory-inherited", selector: "#memory-tier-list", region: "memory-list" },
    { scene: "capability-popover", selector: "#cap-pop-body", region: "capability-popover" },
    { scene: "subagent-detail", selector: "#sa-msgs", region: "subagent-detail" },
    { scene: "sidebar-running", selector: "#composer-ta", region: "textarea" },
    { scene: "narrow", selector: "#think-body-sample", region: "thinking" },
    { scene: "sidebar-running", selector: "#active-proc .tool-pre", region: "tool-output" },
  ]) {
    const page = await openPage({ width: 468, height: 831 }, item.scene, theme);
    if (item.region === "textarea") {
      await page.locator("#composer-ta").fill(Array.from({ length: 18 }, (_, index) => `第 ${index + 1} 行原生编辑草稿`).join("\n"));
      await page.locator("#composer-ta").evaluate((el) => el.setSelectionRange(3, 8));
    }
    if (item.region === "tool-output") {
      await page.locator("#active-proc .tool-group > summary").click();
      await page.locator("#active-proc .tool-item > summary").click();
    }
    await shot(page, `matrix-${item.scene}-468-${theme}.png`);
    await wheelFrames(page, item.selector, item.region, theme);
    await page.close();
  }
}
check("旧 v1.2 截图和 JSON 的 hash 均未改变", historicalPaths.filter((path) => historyBefore[path]).every((path) => sha256(resolve(path)) === historyBefore[path]));
check("验证过程中设计可视资源未发生并发变化", resourcePaths.every((path) => sha256(resolve(path)) === resources[path]));
check("全部场景与操作结束后无页面/console 异常", pageErrors.length === 0 && consoleErrors.length === 0, JSON.stringify({ pageErrors, consoleErrors }));
const result = {
  version: "UI-CR166-v1.2.1", runId, phase,
  generatedAt: new Date().toISOString(),
  designOnly: true,
  softwareAcceptance: "未执行；本报告不声明软件验收或用户确认",
  checks: { passed: checks.filter((item) => item.status === "passed").length, total: checks.length, notApplicable: checks.filter((item) => item.status === "not_applicable").length, failures },
  checkDetails: checks, screenshots, screenshotMetadata, scrollEvidence, resources,
  pageErrors, consoleErrors, verifierSha256: sha256(resolve("scripts/verify-cr166-design-v1.2.mjs")), head: process.env.CR166_DESIGN_HEAD || "未采样",
  adoptedSources: Object.fromEntries([
    ["docs/UI/文档/UI-CR101-会话统计空态与实时流速.md", "UI-CR101-v1"],
    ["docs/UI/文档/UI-CR074-AI会话双布局统一.md", "UI-CR074-v1"],
    ["docs/UI/文档/UI-CR049-滚动条按需显示.md", "UI-CR049-v1 / UI-SCROLL-001"],
    ["docs/PRD/CR-049-滚动条仅在滚动时显示.md", "CR-049"],
  ].map(([path, version]) => [path, { version, sha256: sha256(resolve(path)) }])),
  historicalEvidence: historyBefore,
  environment: { browser: await browser.version(), edgePath, os: "Windows", scale: 1, hideScrollbars: false },
  resultPath, screenshotDirectory: outDir,
  coverage: [
    "468px partial-known / full synthetic / running / stopped / CR-167 memory",
    "360x844 narrow light/dark",
    "1440x900 workbench-wide / dark",
    "UI-SCROLL-001 trusted mouse.wheel / initial-active-stopped frames / continuous scroll / stopped after 700ms / nested isolation / textarea selection",
  ],
};
writeFileSync(resultPath, `${JSON.stringify(result, null, 2)}\n`, "utf8");
await browser.close();
if (failures.length) process.exitCode = 1;
console.log(JSON.stringify({ runId, phase, checks: result.checks, screenshots: screenshots.length, resources, resultPath, screenshotDirectory: outDir }, null, 2));
