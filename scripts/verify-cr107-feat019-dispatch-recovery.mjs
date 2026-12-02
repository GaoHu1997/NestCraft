import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { mkdtemp, mkdir, writeFile } from "node:fs/promises";
import { createRequire } from "node:module";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { setTimeout as wait } from "node:timers/promises";
const require = createRequire(import.meta.url);
const { chromium } = require("C:/Users/gaohu/AppData/Local/npm-cache/_npx/e41f203b7505f1fb/node_modules/playwright");
const root = process.cwd(), port = 4323, profile = await mkdtemp(join(tmpdir(), "nc-dispatch-recovery-"));
const out = join(root, "docs/Test/screenshots/cr107-dispatch-recovery");
await mkdir(out, { recursive: true });
const vite = spawn(process.execPath, [join(root, "node_modules/vite/bin/vite.js"), "--host", "127.0.0.1", "--port", String(port), "--strictPort"], { cwd: root, stdio: "ignore", windowsHide: true });
const checks = [], errors = [];
const ok = name => checks.push({ name, pass: true });
let context, page;
const url = `http://127.0.0.1:${port}/docs/tmp/cr107-dispatch-recovery/`;
const moduleUrl = "/src/modules/projects/dispatchRecovery.ts";
const launch = async () => {
  context = await chromium.launchPersistentContext(profile, { executablePath: "C:/Program Files (x86)/Microsoft/Edge/Application/msedge.exe", headless: true, ignoreDefaultArgs: ["--hide-scrollbars"], viewport: { width: 1280, height: 720 } });
  page = context.pages()[0]; page.on("pageerror", error => errors.push(error.message));
};
const open = async (project = "dispatch-recovery-test") => {
  await page.goto(url + "?project=" + project); await page.getByRole("button", { name: "打开派发" }).click();
};
const fill = async () => {
  await page.getByLabel("STORY-041 本次处置").selectOption("execute");
  for (const story of ["059", "068"]) {
    await page.getByLabel(`STORY-${story} 本次处置`).selectOption("deferred");
    await page.getByLabel(`STORY-${story} 处置依据`).fill("按原工作包延期");
  }
  await page.getByRole("checkbox").check();
};
const dbAction = async (project, value) => page.evaluate(async ({ project, value }) => {
  const db = await new Promise((resolve, reject) => { const r = indexedDB.open("nestcraft-managed-dispatch", 1); r.onsuccess = () => resolve(r.result); r.onerror = reject; });
  await new Promise((resolve, reject) => { const tx = db.transaction("pending", "readwrite", { durability: "strict" }); tx.objectStore("pending").put(value); tx.oncomplete = resolve; tx.onerror = reject; }); db.close();
}, { project, value });
try {
  for (let i = 0; i < 90; i++) { try { if ((await fetch(url)).ok) break; } catch {} await wait(100); }
  await launch(); await open(); await fill();
  await page.evaluate(() => { window.__dispatchHarness.mode = "transport"; });
  await page.getByRole("button", { name: "准备工作包" }).click();
  await page.getByText("提交结果未知，已锁定原请求").waitFor();
  const original = await page.evaluate(() => window.__dispatchHarness.calls[0]);
  assert(original?.requestId); ok("host invocation sees a committed durable original request");
  await page.getByRole("button", { name: "暂时关闭" }).click();
  await page.reload(); await page.getByLabel("执行范围").selectOption("STORY-059");
  await page.getByRole("button", { name: "打开派发" }).click(); await page.getByText("提交结果未知，已锁定原请求").waitFor();
  assert.equal(await page.evaluate(() => window.__dispatchHarness.calls.length), 0);
  assert.match(await page.locator(".rd-message.warning").innerText(), new RegExp(original.requestId));
  await page.screenshot({ path: join(out, "reload-original-scope.png") }); ok("WebView reload and another Story recover original without IPC");
  await context.close(); await launch(); await open();
  await page.getByText("提交结果未知，已锁定原请求").waitFor();
  assert.equal(await page.evaluate(() => window.__dispatchHarness.calls.length), 0);
  await page.evaluate(() => { window.__dispatchHarness.mode = "resolve-source-changed"; window.__dispatchHarness.calls.push({ restored: true }); });
  await page.getByRole("button", { name: "核对原提交" }).click(); await page.getByText("原请求仍被锁定", { exact: false }).waitFor();
  assert.deepEqual(await page.evaluate(() => window.__dispatchHarness.calls.at(-1)), original);
  assert.equal(await page.getByRole("button", { name: "准备工作包" }).count(), 0); ok("new browser process same profile keeps original; rejected reconciliation stays locked");
  const second = await context.newPage(); await second.goto(url + "?project=another-project");
  await second.getByRole("button", { name: "打开派发" }).click(); await second.getByText("验收标准与设计场景", { exact: true }).waitFor();
  assert.equal(await second.getByText("提交结果未知，已锁定原请求").count(), 0); await second.close(); ok("another project remains independent");
  await page.evaluate(() => { window.__dispatchHarness.mode = "success"; });
  await page.getByRole("button", { name: "核对原提交" }).click(); await page.getByText("批次已准备，工作包待确认").waitFor();
  assert.deepEqual(await page.evaluate(() => window.__dispatchHarness.calls.at(-1)), original);
  const empty = await page.evaluate(async path => (await import(path)).readDispatchRecovery("dispatch-recovery-test"), moduleUrl);
  assert.equal(empty.kind, "empty"); ok("matching original host receipt clears only the exact pending snapshot");

  await open("normal-success"); await fill(); await page.getByRole("button", { name: "准备工作包" }).click();
  await page.getByText("批次已准备，工作包待确认").waitFor();
  assert.equal(await page.evaluate(async path => (await import(path)).readDispatchRecovery("normal-success"), moduleUrl).then(value => value.kind), "empty");
  ok("fresh pre-write request uses strict durable record and validated receipt before clearing");

  await open("first-rejection"); await fill(); await page.evaluate(() => { window.__dispatchHarness.mode = "reject"; });
  await page.getByRole("button", { name: "准备工作包" }).click(); await page.getByText("本次请求被宿主明确拒绝").waitFor();
  assert.equal(await page.evaluate(async path => (await import(path)).readDispatchRecovery("first-rejection"), moduleUrl).then(value => value.kind), "empty");
  assert(await page.getByRole("button", { name: "准备工作包" }).isDisabled()); ok("direct first pre-write rejection clears original and requires fresh review");

  await open("bad-receipt"); await fill();
  await page.evaluate(() => { window.__dispatchHarness.prepare = async function(input) {
    this.calls.push(input); return { batch: { id: "wrong", projectId: "another-project", tasks: [] }, package: {} };
  }; });
  await page.getByRole("button", { name: "准备工作包" }).click(); await page.getByText("宿主回执与原提交范围不一致", { exact: false }).waitFor();
  assert.equal(await page.evaluate(async path => (await import(path)).readDispatchRecovery("bad-receipt"), moduleUrl).then(value => value.kind), "pending");
  await page.reload(); await page.getByRole("button", { name: "打开派发" }).click(); await page.getByText("提交结果未知，已锁定原请求").waitFor();
  assert.equal(await page.getByRole("button", { name: "准备工作包" }).count(), 0); ok("abnormal host receipt remains pending across reload");

  await open("write-failure"); await fill();
  await page.evaluate(() => { const original = indexedDB.open.bind(indexedDB); window.restoreOpen = () => { indexedDB.open = original; }; indexedDB.open = () => { throw new Error("quota/disk denied"); }; });
  await page.getByRole("button", { name: "准备工作包" }).click(); await page.getByText("无法核对本机的派发记录").waitFor();
  assert.equal(await page.evaluate(() => window.__dispatchHarness.calls.length), 0); await page.evaluate(() => window.restoreOpen()); ok("storage failure prevents any prepare IPC");

  await open("malformed"); await page.getByText("验收标准与设计场景", { exact: true }).waitFor();
  await dbAction("malformed", { version: 1, projectId: "malformed", snapshot: { input: { ...original, projectId: "wrong-project" }, stories: ["STORY-041"], featureTitle: "原特性" } });
  await page.reload(); await page.getByRole("button", { name: "打开派发" }).click(); await page.getByText("无法核对本机的派发记录").waitFor();
  assert.equal(await page.getByRole("button", { name: "核对原提交" }).count(), 0); assert.equal(await page.getByRole("button", { name: "准备工作包" }).count(), 0);
  assert.equal(await page.evaluate(() => window.__dispatchHarness.calls.length), 0); ok("wrong-project stored snapshot is preserved and cannot replay or unlock");

  await open("legacy"); await page.getByText("验收标准与设计场景", { exact: true }).waitFor();
  await dbAction("legacy", { version: 0, projectId: "legacy", snapshot: { input: original } });
  await page.reload(); await page.getByRole("button", { name: "打开派发" }).click(); await page.getByText("无法核对本机的派发记录").waitFor();
  assert.equal(await page.getByRole("button", { name: "准备工作包" }).count(), 0); ok("legacy version cannot be silently migrated or deleted");

  await open("concurrency"); await fill();
  const concurrent = await context.newPage(); await concurrent.goto(url + "?project=concurrency");
  await concurrent.getByRole("button", { name: "打开派发" }).click();
  await concurrent.getByLabel("STORY-041 本次处置").selectOption("execute");
  for (const story of ["059", "068"]) { await concurrent.getByLabel(`STORY-${story} 本次处置`).selectOption("deferred"); await concurrent.getByLabel(`STORY-${story} 处置依据`).fill("按原工作包延期"); }
  await concurrent.getByRole("checkbox").check();
  await page.evaluate(() => { window.__dispatchHarness.prepare = async function(input) { this.calls.push(input); await new Promise(resolve => window.releaseHost = resolve); throw new Error("lost response"); }; });
  await page.getByRole("button", { name: "准备工作包" }).click(); await page.waitForFunction(() => !!window.releaseHost);
  await concurrent.getByRole("button", { name: "准备工作包" }).click(); await concurrent.getByText("提交结果未知，已锁定原请求").waitFor();
  assert.equal(await concurrent.evaluate(() => window.__dispatchHarness.calls.length), 0);
  await page.evaluate(() => window.releaseHost()); await page.getByText("未收到可确认的提交回执", { exact: false }).waitFor();
  await concurrent.close(); ok("two views of one project cannot issue two independent submissions");

  const validation = await page.evaluate(async ({ path, original }) => {
    const mod = await import(path), snapshot = { input: { ...original, projectId: "unit" }, stories: ["STORY-041"], featureTitle: "原特性" };
    await mod.persistDispatchSnapshot(snapshot);
    const matching = { batch: { id: "b", projectId: "unit", scopeKind: "feature", tasks: [{ id: "t", batchId: "b", projectId: "unit", featureId: original.featureId, storyId: "STORY-041" }] }, package: { id: "p", projectId: "unit", featureId: original.featureId, workLevel: "feature", revision: 1, state: "prepared", packageHash: "hash", stories: original.stories.map(item => ({ storyId: item.storyId, disposition: item.disposition, reasonRef: item.disposition === "execute" ? null : `用户预检：${item.reason}` })), coverage: { required: 1, mapped: 1 } } };
    const accept = mod.isMatchingDispatchReceipt(matching, snapshot);
    matching.batch.tasks[0].storyId = "STORY-059";
    const reject = !mod.isMatchingDispatchReceipt(matching, snapshot);
    let cas = false; try { await mod.clearDispatchSnapshot({ ...snapshot, input: { ...snapshot.input, requestId: "wrong-request" } }); } catch { cas = true; }
    return { accept, reject, cas, stillPending: (await mod.readDispatchRecovery("unit")).kind === "pending" };
  }, { path: moduleUrl, original });
  assert.deepEqual(validation, { accept: true, reject: true, cas: true, stillPending: true }); ok("receipt task mismatch rejected and wrong-request clear leaves original intact");

  await page.goto(url + "?project=presentation");
  const fullSource = "D:/isolated/long-authoritative-project-root/docs/Plan/Story/STORY-041.md";
  const rawAc = "- AC-STORY-041-01：原样保留的真实验收正文";
  await page.evaluate(({ fullSource, rawAc }) => {
    const manifest = window.__dispatchHarness.preview.manifest;
    const source = manifest.stories[0], frozen = manifest.frozenSources[0];
    source.sourceUri = fullSource; frozen.sourceUri = fullSource;
    const entries = manifest.obligations.filter(item => item.ownerStoryId === "STORY-041");
    for (const item of entries) item.sourceUri = fullSource;
    entries[0].text = rawAc;
    entries[1].text = JSON.stringify(source.scenarios[0]);
  }, { fullSource, rawAc });
  await page.getByRole("button", { name: "打开派发" }).click(); await page.getByText("验收标准与设计场景", { exact: true }).waitFor();
  assert.equal(await page.locator(".rd-obligation").first().locator(":scope>span").innerText(), "原样保留的真实验收正文");
  assert.equal(await page.locator(".rd-obligation").nth(1).locator(":scope>span").innerText(), "正常与失败场景");
  assert.match(await page.locator(".rd-source summary").first().innerText(), /docs\/Plan\/Story\/STORY-041\.md#L10/);
  assert.doesNotMatch(await page.locator(".rd-source summary").first().innerText(), /long-authoritative-project-root/);
  await fill(); await page.locator(".rd-source summary").first().click();
  assert.match(await page.locator(".rd-source-content").first().innerText(), /long-authoritative-project-root/);
  assert.equal(await page.locator(".rd-source-content pre").first().innerText(), rawAc);
  assert(await page.getByRole("checkbox").isChecked());
  await page.locator(".rd-obligations").evaluate(el => el.scrollTop = 0); await page.screenshot({ path: join(out, "authoritative-expanded-source.png") });
  ok("relative path and compiled scenario title compact the row while expanded original path/text remain exact and review stays checked");

  const fallback = await page.evaluate(async ({ fullSource }) => {
    const mod = await import("/src/modules/projects/dispatchPresentation.ts");
    const item = { obligationId: "AC-STORY-041-01", kind: "ac", ownerStoryId: "STORY-041", text: "他项 AC-STORY-041-01 不得删除", sourceUri: fullSource, line: 1 };
    const manifest = { stories: [], frozenSources: [] };
    return { uri: mod.dispatchSourceLocation(item, manifest), text: mod.dispatchObligationText(item, manifest),
      table: mod.dispatchObligationText({ ...item, text: "| **AC-STORY-041-01** | 表格验收正文 | 核验方式 |" }, manifest) };
  }, { fullSource });
  assert.equal(fallback.uri, fullSource + "#L1"); assert.equal(fallback.text, "他项 AC-STORY-041-01 不得删除"); assert.equal(fallback.table, "表格验收正文 | 核验方式 |");
  ok("unmapped source is never fabricated as relative and unrelated ID text is preserved");
  assert.equal(errors.length, 0); ok("no uncaught browser exceptions");
} finally {
  await writeFile(join(root, "docs/Test/cr107-dispatch-recovery-result.json"), JSON.stringify({ time: new Date().toISOString(), checks, errors, passed: checks.length, profile }, null, 2) + "\n");
  console.log(JSON.stringify({ passed: checks.length, errors })); await context?.close(); vite.kill();
}
