import assert from "node:assert/strict";
import { mkdir, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { spawn } from "node:child_process";
import { createRequire } from "node:module";
import { setTimeout as delay } from "node:timers/promises";
const require = createRequire(import.meta.url);
const { chromium } = require("C:/Users/gaohu/AppData/Local/npm-cache/_npx/e41f203b7505f1fb/node_modules/playwright");
const root = process.cwd(), port = 4319;
const shotDir = join(root, "docs/Test/screenshots/cr107-dispatch-software");
await mkdir(shotDir, { recursive: true });
const vite = spawn(process.execPath, [join(root, "node_modules/vite/bin/vite.js"), "--host", "127.0.0.1", "--port", String(port), "--strictPort"], { cwd: root, stdio: "ignore", windowsHide: true });
const checks = [], errors = [], result = { time: new Date().toISOString(), status: "running", checks, errors };
const ok = name => checks.push({ name, pass: true });
let browser, page;
async function fill() {
  await page.getByLabel("STORY-041 本次处置").selectOption("execute");
  await page.getByLabel("STORY-059 本次处置").selectOption("deferred");
  await page.getByLabel("STORY-059 处置依据").fill("等待先验证依赖Story");
  await page.getByLabel("STORY-068 本次处置").selectOption("notReady");
  await page.getByLabel("STORY-068 处置依据").fill("当前设计中，暂不执行");
}
async function open(theme = "light", width = 1280, height = 720) {
  await page?.close(); page = await browser.newPage({ viewport: { width, height }, deviceScaleFactor: 1 });
  page.on("pageerror", error => errors.push(error.message));
  await page.goto(`http://127.0.0.1:${port}/docs/tmp/cr107-dispatch-software/?theme=${theme}`);
  await page.getByRole("button", { name: "打开派发" }).click();
  await page.getByText("验收标准与设计场景", { exact: true }).waitFor();
}
async function shot(name) { await page.screenshot({ path: join(shotDir, name + ".png") }); }
async function wheel(selector, delta) {
  const el = page.locator(selector); await el.scrollIntoViewIfNeeded(); await page.waitForTimeout(760);
  const bounds = await el.boundingBox(); await page.mouse.move(bounds.x + 20, bounds.y + 25); await page.mouse.wheel(0, delta); await page.waitForTimeout(80);
}
try {
  let ready = false;
  for (let i = 0; i < 100 && !ready; i++) { try { ready = (await fetch(`http://127.0.0.1:${port}/docs/tmp/cr107-dispatch-software/`)).ok; } catch {} if (!ready) await delay(100); }
  assert(ready, "Vite fixture server unavailable");
  browser = await chromium.launch({ executablePath: "C:/Program Files (x86)/Microsoft/Edge/Application/msedge.exe", headless: true });
  for (const theme of ["light", "dark"]) for (const width of [1280, 390]) {
    const label = `${theme}-${width}`;
    await open(theme, width, width === 390 ? 844 : 720);
    assert.equal(await page.locator(".rd-obligation").count(), 30);
    assert(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth));
    const rect = await page.locator(".rd-dialog").boundingBox(); assert(rect.x >= 0 && rect.x + rect.width <= width + 1);
    assert(await page.getByRole("button", { name: "准备工作包" }).isDisabled());
    await page.waitForTimeout(760); await shot(label + "-initial"); ok(label + " complete denominator / disabled until review / no overflow");

    const body = page.locator(".rd-main"), nested = page.locator(".rd-obligations");
    const bodyWidth = await body.evaluate(el => el.clientWidth);
    const initial = await body.boundingBox(); await page.mouse.move(initial.x + 20, initial.y + 40); await page.waitForTimeout(100);
    assert(!(await body.evaluate(el => el.classList.contains("scrollbar-active"))));
    await page.mouse.wheel(0, 160); await page.waitForTimeout(80); assert(await body.evaluate(el => el.classList.contains("scrollbar-active"))); await shot(label + "-outer-active");
    await page.waitForTimeout(300); await page.mouse.wheel(0, 100); await page.waitForTimeout(250); assert(await body.evaluate(el => el.classList.contains("scrollbar-active"))); await shot(label + "-outer-continuous");
    await page.waitForTimeout(520); assert(!(await body.evaluate(el => el.classList.contains("scrollbar-active")))); assert.equal(await body.evaluate(el => el.clientWidth), bodyWidth); await shot(label + "-outer-stopped"); ok(label + " outer initial/hover/active/continuous/700ms/width");
    await fill(); const input = page.getByLabel("STORY-059 处置依据"); await input.focus(); await input.evaluate(el => el.setSelectionRange(2, 8));
    const selection = await input.evaluate(el => [el.value, el.selectionStart, el.selectionEnd]);
    await wheel(".rd-obligations", 150); assert(await nested.evaluate(el => el.classList.contains("scrollbar-active"))); assert(!(await body.evaluate(el => el.classList.contains("scrollbar-active")))); await shot(label + "-nested-active");
    await page.waitForTimeout(320); await page.mouse.wheel(0, 100); await page.waitForTimeout(250); assert(await nested.evaluate(el => el.classList.contains("scrollbar-active"))); await shot(label + "-nested-continuous");
    await page.waitForTimeout(520); assert(!(await nested.evaluate(el => el.classList.contains("scrollbar-active")))); await shot(label + "-nested-stopped");
    assert.deepEqual(await input.evaluate(el => [el.value, el.selectionStart, el.selectionEnd]), selection); ok(label + " nested isolation / continuous / idle / input selection and draft");
    await page.getByRole("checkbox").check(); assert(!(await page.getByRole("button", { name: "准备工作包" }).isDisabled()));
    await input.fill("更改依据后重审"); assert(await page.getByRole("button", { name: "准备工作包" }).isDisabled()); await page.getByRole("checkbox").check();
    await page.getByRole("button", { name: "准备工作包" }).click(); await page.getByText("批次已准备，工作包待确认").waitFor();
    assert.match(await page.locator(".rd-receipt").innerText(), /batch-real-fixture/); await shot(label + "-receipt");
    await page.getByRole("button", { name: "前往任务页" }).click(); await page.getByText("定位到真实任务：task-real-fixture-041").waitFor(); ok(label + " review invalidation / actual host receipt and task id");
    await page.getByRole("button", { name: "打开派发" }).click(); await page.getByText("批次已准备，工作包待确认").waitFor(); ok(label + " receipt retained across close/reopen");
  }
  await open(); await page.evaluate(() => window.__dispatchHarness.mode = "transport"); await fill(); await page.getByRole("checkbox").check(); await page.getByRole("button", { name: "准备工作包" }).click();
  await page.getByText("提交结果未知，已锁定原请求").waitFor(); assert.equal(await page.getByRole("button", { name: "准备工作包" }).count(), 0);
  await page.getByRole("button", { name: "暂时关闭" }).click(); await page.getByLabel("执行范围").selectOption("STORY-041"); await page.getByRole("button", { name: "打开派发" }).click(); await page.getByText("提交结果未知，已锁定原请求").waitFor();
  await page.evaluate(() => window.__dispatchHarness.mode = "resolve-source-changed"); await page.getByRole("button", { name: "核对原提交" }).click(); await page.getByText("原请求仍被锁定", { exact: false }).waitFor();
  const calls = await page.evaluate(() => window.__dispatchHarness.calls); assert.equal(calls.length, 2); assert.deepEqual(calls[0], calls[1]); assert.equal(await page.getByRole("button", { name: "准备工作包" }).count(), 0); await shot("unknown-same-request-source-changed"); ok("unknown survives close/reopen/scope change; exact original snapshot; source-changed retry stays locked");
  await page.evaluate(() => window.__dispatchHarness.mode = "success"); await page.getByRole("button", { name: "核对原提交" }).click(); await page.getByText("批次已准备，工作包待确认").waitFor(); ok("explicit same-request reconcile resolves with host receipt");

  await open(); await page.evaluate(() => window.__dispatchHarness.mode = "reject"); await fill(); await page.getByRole("checkbox").check(); await page.getByRole("button", { name: "准备工作包" }).click(); await page.getByText("本次请求被宿主明确拒绝").waitFor();
  assert.equal(await page.getByRole("button", { name: "准备工作包" }).count(), 1); assert(await page.getByRole("button", { name: "准备工作包" }).isDisabled()); assert.doesNotMatch(await page.locator(".rd-message.warning").first().innerText(), /STORY_NOT_READY|fixture/); ok("known rejection reviewed again; raw host details sanitized");
  await open(); await page.getByLabel("STORY-041 本次处置").selectOption("execute"); await page.getByLabel("STORY-059 本次处置").selectOption("deferred"); await page.getByLabel("STORY-059 处置依据").fill("x".repeat(1999)); await page.getByLabel("STORY-068 本次处置").selectOption("notReady"); await page.getByLabel("STORY-068 处置依据").fill("设计中"); assert(!(await page.getByRole("checkbox").isDisabled()));
  await page.getByLabel("STORY-059 处置依据").fill("中".repeat(1000)); assert(await page.getByRole("checkbox").isDisabled()); ok("reason limit uses UTF-8 bytes");

  // Same data, theme, viewport and review state for design/software dialog pairs.
  for (const theme of ["light", "dark"]) for (const width of [1280, 390]) {
    const height = width === 390 ? 844 : 720, label = `${theme}-${width}`;
    await page?.close(); page = await browser.newPage({ viewport: { width, height }, deviceScaleFactor: 1 });
    page.on("pageerror", error => errors.push(error.message));
    await page.goto(`http://127.0.0.1:${port}/docs/tmp/cr107-dispatch-software/?theme=${theme}&comparison=1`);
    await page.getByRole("button", { name: "打开派发" }).click(); await page.getByText("验收标准与设计场景", { exact: true }).waitFor();
    const design = await browser.newPage({ viewport: { width, height }, deviceScaleFactor: 1 });
    design.on("pageerror", error => errors.push(error.message));
    await design.goto(`http://127.0.0.1:${port}/docs/UI/task-execution-status/dispatch/index.html?theme=${theme}`);
    await design.locator("#open-feature").click(); await design.locator("#mode-STORY-041").waitFor();
    await page.waitForTimeout(800); await page.locator(".rd-dialog").screenshot({ path: join(shotDir, `pair-${label}-software-initial.png`) });
    await design.locator("#dispatch-dialog").screenshot({ path: join(shotDir, `pair-${label}-design-initial.png`) });
    await fill(); await design.locator("#mode-STORY-041").selectOption("execute"); await design.locator("#mode-STORY-059").selectOption("deferred"); await design.locator("#reason-STORY-059").fill("等待先验证依赖Story"); await design.locator("#mode-STORY-068").selectOption("notReady"); await design.locator("#reason-STORY-068").fill("当前设计中，暂不执行");
    await page.locator(".rd-main").evaluate(el => el.scrollTop = 0); await design.locator("#dispatch-main").evaluate(el => el.scrollTop = 0);
    await page.waitForTimeout(800); await page.locator(".rd-dialog").screenshot({ path: join(shotDir, `pair-${label}-software-reviewed.png`) });
    await design.locator("#dispatch-dialog").screenshot({ path: join(shotDir, `pair-${label}-design-reviewed.png`) });
    await page.locator(".rd-obligations").scrollIntoViewIfNeeded(); await design.locator("#dispatch-evidence").scrollIntoViewIfNeeded(); await page.waitForTimeout(800);
    await page.locator(".rd-dialog").screenshot({ path: join(shotDir, `pair-${label}-software-evidence.png`) }); await design.locator("#dispatch-dialog").screenshot({ path: join(shotDir, `pair-${label}-design-evidence.png`) });
    const softwareGeometry = await page.locator(".rd-dialog").boundingBox(), designGeometry = await design.locator("#dispatch-dialog").boundingBox();
    assert.equal(softwareGeometry.width, designGeometry.width); assert.equal(softwareGeometry.height, designGeometry.height);
    ok(label + " same-source design/software pairs captured; matching dialog geometry"); await design.close();
  }
  assert.equal(errors.length, 0, errors.join("\n")); result.status = "passed";
} catch (error) { result.status = "failed"; result.error = error.stack ?? String(error); console.error(result.error); process.exitCode = 1; }
finally { await browser?.close(); vite.kill(); await writeFile(join(root, "docs/Test/cr107-dispatch-software-result.json"), JSON.stringify(result, null, 2)); console.log(JSON.stringify({ status: result.status, checks: checks.length, errors }, null, 2)); }
