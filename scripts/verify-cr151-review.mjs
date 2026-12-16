import assert from "node:assert/strict";
import { existsSync } from "node:fs";
import { mkdir, readFile, writeFile } from "node:fs/promises";
import { createServer } from "node:http";
import { homedir } from "node:os";
import { extname, join, resolve, sep } from "node:path";
import { pathToFileURL } from "node:url";
import { build } from "esbuild";

const root = resolve(import.meta.dirname, "..");
const outputDirectory = join(root, "docs/Test/cr151-effect/frontend-software");
const fixtureHtml = await readFile(join(root, "scripts/cr151-review-harness.html"));
const output = await build({
  absWorkingDir: root,
  entryPoints: ["scripts/cr151-review-harness.tsx"],
  bundle: true,
  platform: "browser",
  format: "esm",
  outdir: ".cr151-review-verification",
  write: false,
  jsx: "automatic",
  logLevel: "error",
});
const assets = new Map(output.outputFiles.map(file => [`/${file.path.split(/[\\/]/).at(-1)}`, file.contents]));
const contentTypes = { ".html": "text/html; charset=utf-8", ".css": "text/css; charset=utf-8", ".js": "text/javascript; charset=utf-8" };
const requests = [];
const pageErrors = [];
const checks = [];
const browserModule = process.env.CR151_PLAYWRIGHT_MODULE;
const cachedModule = join(homedir(), "AppData/Local/npm-cache/_npx/e41f203b7505f1fb/node_modules/playwright/index.mjs");
const { chromium } = await import(browserModule ? pathToFileURL(resolve(browserModule)).href : existsSync(cachedModule) ? pathToFileURL(cachedModule).href : "playwright");
const executablePath = [process.env.CR151_CHROME_PATH, "C:/Program Files/Google/Chrome/Application/chrome.exe", "C:/Program Files (x86)/Microsoft/Edge/Application/msedge.exe"].find(path => path && existsSync(path));
const server = createServer(async (request, response) => {
  try {
    const requestPath = decodeURIComponent(new URL(request.url, "http://localhost").pathname);
    requests.push(requestPath);
    let body = requestPath === "/fixture.html" ? fixtureHtml : assets.get(requestPath);
    if (requestPath === "/cr151-review-harness.css" && !body) {
      const stylesheet = [...assets.entries()].find(([path]) => path.endsWith(".css"));
      body = stylesheet?.[1];
    }
    if (!body) { response.writeHead(404).end(); return; }
    response.writeHead(200, { "Content-Type": contentTypes[extname(requestPath)] ?? "application/octet-stream" }).end(body);
  } catch {
    response.writeHead(404).end();
  }
});

await mkdir(outputDirectory, { recursive: true });
await new Promise(resolveListen => server.listen(0, "127.0.0.1", resolveListen));
const origin = `http://127.0.0.1:${server.address().port}`;
let browser;
let fatal = null;
let browserVersion = null;
let screenshots = [];

async function open(page, params = {}) {
  const query = new URLSearchParams(params);
  await page.goto(`${origin}/fixture.html?${query}`, { waitUntil: "domcontentloaded" });
  await page.getByRole("heading", { name: "逆向结果审核" }).waitFor();
  await page.waitForFunction(() => window.__CR151_REVIEW_HARNESS__?.calls.some(call => call.command === "orchestration_reverse_reconcile_compare"));
}

async function capture(page, name) {
  const file = join(outputDirectory, `${name}.png`);
  const bytes = await page.screenshot({ path: file, fullPage: false });
  screenshots.push({ file: file.slice(root.length + 1).split(sep).join("/"), bytes: bytes.length, viewport: page.viewportSize() });
}

async function verifyScrollRegion(page, selector, name, nestedParent) {
  const region = page.locator(selector);
  const parent = nestedParent ? page.locator(nestedParent) : null;
  const dimensions = await region.evaluate(element => ({
    clientWidth: element.clientWidth,
    offsetWidth: element.offsetWidth,
    clientHeight: element.clientHeight,
    maxTop: element.scrollHeight - element.clientHeight,
    maxLeft: element.scrollWidth - element.clientWidth,
  }));
  assert.ok(dimensions.maxTop > 20 || dimensions.maxLeft > 20, `${selector} should overflow in the selected fixture`);
  await page.waitForTimeout(760);
  await region.hover({ position: { x: Math.min(12, dimensions.clientWidth - 1), y: Math.min(12, dimensions.clientHeight - 1) } });
  await region.focus({ preventScroll: true });
  assert.equal(await region.evaluate(element => element.classList.contains("scrollbar-active")), false, `${selector} must remain hidden on hover and focus`);
  if (parent) {
    await page.waitForTimeout(760);
    assert.equal(await parent.evaluate(element => element.classList.contains("scrollbar-active")), false, `${nestedParent} should be idle before testing its child`);
  }
  const parentBefore = parent ? await parent.evaluate(element => element.scrollTop) : null;

  const before = await region.evaluate(element => {
    if (element instanceof HTMLTextAreaElement) element.setSelectionRange(8, Math.min(25, element.value.length));
    element.scrollTop = Math.min(90, element.scrollHeight - element.clientHeight);
    if (element.scrollWidth > element.clientWidth) element.scrollLeft = Math.min(60, element.scrollWidth - element.clientWidth);
    return {
      clientWidth: element.clientWidth,
      offsetWidth: element.offsetWidth,
      clientHeight: element.clientHeight,
      scrollTop: element.scrollTop,
      scrollLeft: element.scrollLeft,
      value: element instanceof HTMLTextAreaElement ? element.value : null,
      selectionStart: element instanceof HTMLTextAreaElement ? element.selectionStart : null,
      selectionEnd: element instanceof HTMLTextAreaElement ? element.selectionEnd : null,
    };
  });
  await page.waitForFunction(([query]) => document.querySelector(query)?.classList.contains("scrollbar-active"), [selector]);
  if (parent) {
    const parentState = await parent.evaluate(element => ({ active: element.classList.contains("scrollbar-active"), scrollTop: element.scrollTop }));
    assert.equal(parentState.active, false, `nested scrolling must not wake the parent: ${JSON.stringify(parentState)}`);
    assert.equal(parentState.scrollTop, parentBefore, "nested scrolling must not move the parent");
  }
  await capture(page, `${name}-moving`);
  await page.waitForTimeout(760);
  const stopped = await region.evaluate(element => ({
    active: element.classList.contains("scrollbar-active"),
    clientWidth: element.clientWidth,
    offsetWidth: element.offsetWidth,
    clientHeight: element.clientHeight,
    scrollTop: element.scrollTop,
    scrollLeft: element.scrollLeft,
    value: element instanceof HTMLTextAreaElement ? element.value : null,
    selectionStart: element instanceof HTMLTextAreaElement ? element.selectionStart : null,
    selectionEnd: element instanceof HTMLTextAreaElement ? element.selectionEnd : null,
  }));
  assert.equal(stopped.active, false, `${selector} must hide 700ms after scrolling stops`);
  assert.deepEqual(
    [stopped.clientWidth, stopped.offsetWidth, stopped.clientHeight],
    [before.clientWidth, before.offsetWidth, before.clientHeight],
    `${selector} must keep its geometry stable`,
  );
  assert.deepEqual([stopped.value, stopped.selectionStart, stopped.selectionEnd], [before.value, before.selectionStart, before.selectionEnd]);
  await capture(page, `${name}-stopped`);
  return { region, before };
}

async function record(name, action, page) {
  try {
    await action();
    checks.push({ name, status: "passed" });
    console.log(`通过 ${name}`);
  } catch (error) {
    checks.push({ name, status: "failed", error: String(error) });
    console.error(`失败 ${name}: ${String(error)}`);
    if (page) await capture(page, `failed-${name}`).catch(() => undefined);
  }
}

try {
  browser = await chromium.launch({ executablePath, headless: true, ignoreDefaultArgs: ["--hide-scrollbars"], args: ["--no-proxy-server", "--disable-background-networking"] });
  browserVersion = browser.version();
  const context = await browser.newContext({ viewport: { width: 1280, height: 720 }, locale: "zh-CN", timezoneId: "Asia/Shanghai", deviceScaleFactor: 1 });
  await context.route("**/*", route => route.request().url().startsWith(`${origin}/`) ? route.continue() : route.abort());
  const page = await context.newPage();
  page.setDefaultTimeout(8000);
  page.on("pageerror", error => pageErrors.push(error.message));

  await record("正式审核组件读取、对照与源码定位", async () => {
    await open(page);
    assert.equal(await page.locator(".reverse-review-list button").count(), 28);
    await page.locator(".reverse-review-list button").filter({ hasText: "代码取消预约" }).click();
    assert.match(await page.locator(".reverse-review-detail").innerText(), /src\/reservation\/cancellation\.ts:42–81/);
    await capture(page, "review-desktop-light");
  }, page);

  await record("决定保存不触发需求写入", async () => {
    await page.locator(".reverse-review-list button").filter({ hasText: "预约平台业务目标" }).click();
    await page.getByRole("radio", { name: "接纳候选" }).check();
    await page.locator(".reverse-review-list button").filter({ hasText: "代码取消预约" }).click();
    const titleField = page.locator(".reverse-review-field").filter({ has: page.locator("h4", { hasText: "标题" }) });
    await titleField.getByRole("radio", { name: "采用代码" }).check();
    const contentField = page.locator(".reverse-review-field").filter({ has: page.locator("h4", { hasText: "业务描述与规则" }) });
    await contentField.getByRole("radio", { name: "手工合并" }).check();
    const manualText = Array.from({ length: 40 }, (_, index) => `手工合并内容 ${index + 1}：保留退款规则与人工补充说明。`).join("\n");
    await contentField.locator("textarea").fill(manualText);
    const changedCriterion = page.locator(".reverse-review-field").filter({ has: page.locator("h4", { hasText: "验收条件 · AC-STORY-018-01" }) });
    await changedCriterion.getByRole("radio", { name: "手工合并" }).check();
    const criterionMerge = `AC-STORY-018-01：预约人可在开始前 8 小时取消并释放名额。\n${Array.from({ length: 40 }, (_, index) => `补充条件段落 ${index + 1}：保留这条验收条件的本地扩展。`).join("\n")}`;
    await changedCriterion.locator("textarea").fill(criterionMerge);
    const addedCriterion = page.locator(".reverse-review-field").filter({ has: page.locator("h4", { hasText: "验收条件 · AC-STORY-018-02" }) });
    await addedCriterion.getByRole("radio", { name: "采用代码" }).check();
    const localOnlyCriterion = page.locator(".reverse-review-field").filter({ has: page.locator("h4", { hasText: "本地独有验收条件 · AC-STORY-018-03" }) });
    assert.equal(await localOnlyCriterion.getByRole("radio").count(), 0, "local-only acceptance criteria must not offer a write choice");
    await verifyScrollRegion(page, '.reverse-review-field[data-field-path="acceptanceCriteria:AC-STORY-018-01"] .reverse-review-merge textarea', "review-ac-edit-wide-light", ".reverse-review-detail");
    await verifyScrollRegion(page, '.reverse-review-field[data-field-path="content"] .reverse-review-merge textarea', "review-content-edit-wide-light", ".reverse-review-detail");
    await page.getByRole("button", { name: "保存决定" }).click();
    await page.getByText("审核决定已保存；候选内容尚未写入需求文件。", { exact: true }).waitFor();
    const result = await page.evaluate(() => window.__CR151_REVIEW_HARNESS__.calls);
    const save = result.find(call => call.command === "orchestration_reverse_reconcile_save");
    assert.ok(save);
    assert.ok(save.args.decisions.some(decision => decision.path === "content" && decision.selectedValue === manualText));
    assert.ok(save.args.decisions.some(decision => decision.path === "acceptanceCriteria:AC-STORY-018-01" && decision.selectedValue === criterionMerge));
    assert.ok(save.args.decisions.some(decision => decision.path === "acceptanceCriteria:AC-STORY-018-02" && decision.choice === "accept_code"));
    assert.equal(save.args.decisions.some(decision => decision.path === "acceptanceCriteria:local:AC-STORY-018-03"), false);
    assert.equal(save.args.decisions.some(decision => decision.path === "acceptanceCriteria"), false);
    assert.equal(result.some(call => call.command === "orchestration_reverse_reconcile_apply"), false);
    await capture(page, "review-decisions-saved-no-write");
  }, page);

  await record("宿主生成完整 Markdown 计划并显式确认", async () => {
    await page.getByRole("button", { name: /生成真实预览/ }).click();
    const documents = page.locator(".reverse-review-document");
    await documents.first().waitFor();
    assert.equal(await documents.count(), 2);
    assert.match(await documents.first().innerText(), /# EPIC-002 预约平台业务目标/);
    const update = await documents.nth(1).innerText();
    assert.match(update, /手工合并内容 1/);
    assert.match(update, /AC-STORY-018-01：预约人可在开始前 8 小时取消并释放名额。/);
    assert.match(update, /AC-STORY-018-02：已取消的预约不能重复取消。/);
    assert.match(update, /AC-STORY-018-03：人工补充的退款说明仍需保留。/);
    assert.match(update, /不得删除既有人工备注/);
    assert.match(update, /STORY-018/);
    const result = await page.evaluate(() => window.__CR151_REVIEW_HARNESS__.calls);
    assert.equal(result.filter(call => call.command === "orchestration_reverse_reconcile_prepare").length, 1);
    assert.equal(result.filter(call => call.command === "orchestration_reverse_reconcile_apply").length, 0);
    await page.setViewportSize({ width: 390, height: 844 });
    await verifyScrollRegion(page, ".reverse-review-preview-row:first-of-type .reverse-review-document", "review-narrow-dark-document", ".reverse-review-preview");
    await verifyScrollRegion(page, ".reverse-review-preview", "review-narrow-dark-preview");
    await page.setViewportSize({ width: 1280, height: 720 });
    await capture(page, "review-real-host-plan");
    await page.getByRole("button", { name: "确认接纳并写入" }).click();
    await page.getByText("写入状态：partial", { exact: true }).waitFor();
    await page.getByRole("button", { name: "核对并恢复写入" }).click();
    await page.getByText("宿主确认写入完成", { exact: true }).waitFor();
    const settled = await page.evaluate(() => window.__CR151_REVIEW_HARNESS__.calls);
    assert.equal(settled.filter(call => call.command === "orchestration_reverse_reconcile_apply").length, 1);
    assert.equal(settled.filter(call => call.command === "orchestration_reverse_reconcile_reconcile").length, 1);
    assert.ok(settled.filter(call => call.command === "orchestration_reverse_reconcile_compare").length >= 2);
    await capture(page, "review-applied-after-reconcile");
  }, page);

  await record("差异变化保留手工稿并要求重新核对", async () => {
    await open(page, { drift: "1" });
    await page.locator(".reverse-review-list button").filter({ hasText: "代码取消预约" }).click();
    const contentField = page.locator(".reverse-review-field").filter({ has: page.locator("h4", { hasText: "业务描述与规则" }) });
    await contentField.getByRole("radio", { name: "手工合并" }).check();
    const draft = "同事改动后仍要保留的手工审核稿。";
    await contentField.locator("textarea").fill(draft);
    await page.getByRole("button", { name: "保存决定" }).click();
    await page.getByText(/差异哈希已变化。旧手工稿已保留/).waitFor();
    const staleDraft = contentField.locator("textarea");
    await staleDraft.waitFor();
    assert.equal(await staleDraft.inputValue(), draft);
    assert.equal(await contentField.getByRole("radio", { name: "手工合并" }).isChecked(), false);
    await contentField.getByRole("button", { name: "核对后用于当前差异" }).click();
    assert.equal(await contentField.getByRole("radio", { name: "手工合并" }).isChecked(), true);
    await capture(page, "review-stale-draft-rechecked");
  }, page);

  await record("只读快照阻断保存和写入", async () => {
    await open(page, { readonly: "1" });
    assert.match(await page.locator(".reverse-review-message.error").innerText(), /宿主当前阻止写入/);
    assert.equal(await page.getByRole("button", { name: "保存决定" }).isDisabled(), true);
    assert.equal(await page.getByRole("button", { name: /生成真实预览/ }).isDisabled(), true);
    const result = await page.evaluate(() => window.__CR151_REVIEW_HARNESS__.calls);
    assert.equal(result.some(call => ["orchestration_reverse_reconcile_save", "orchestration_reverse_reconcile_prepare", "orchestration_reverse_reconcile_apply"].includes(call.command)), false);
    await capture(page, "review-readonly-blocked");
  }, page);

  await record("滚动条仅在实际滚动期间显示", async () => {
    await open(page, { theme: "dark" });
    await page.setViewportSize({ width: 390, height: 844 });
    await page.locator(".reverse-review-list button").filter({ hasText: "代码取消预约" }).click();
    await verifyScrollRegion(page, ".reverse-review-list", "review-narrow-dark-list");
    await verifyScrollRegion(page, ".reverse-review-detail", "review-narrow-dark-detail");
  }, page);

  await record("隔离请求未触发页面错误", async () => {
    assert.deepEqual(pageErrors, []);
    assert.ok(requests.every(requestPath => requestPath === "/fixture.html" || assets.has(requestPath) || requestPath === "/cr151-review-harness.css"));
  }, page);
} catch (error) {
  fatal = String(error);
  console.error(fatal);
} finally {
  await browser?.close();
  server.closeAllConnections();
  await new Promise(resolveClose => server.close(resolveClose));
  const passed = checks.filter(check => check.status === "passed").length;
  const failed = checks.length - passed;
  await writeFile(join(outputDirectory, "results.json"), JSON.stringify({
    checkedAt: new Date().toISOString(),
    browser: browserVersion,
    viewport: "1280x720 and 390x844, deviceScaleFactor=1",
    fixture: "正式 ReverseReviewHost/Panel + CR-151 模态框样式 + 受控合成 Tauri IPC；外层工作台与运行状态是离线演示，写入回执均为模拟响应，不触达真实需求文件或真实模型。",
    passed,
    failed,
    fatal,
    checks,
    pageErrors,
    requests,
    screenshots,
  }, null, 2));
  console.log(`${passed} 项通过，${failed} 项失败，${screenshots.length} 张正式 UI 截图，${pageErrors.length} 个页面异常。`);
  if (fatal || failed) process.exitCode = 1;
}
