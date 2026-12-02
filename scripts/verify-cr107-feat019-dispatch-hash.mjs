import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { mkdir, writeFile } from "node:fs/promises";
import { createRequire } from "node:module";
import { join } from "node:path";
import { setTimeout as wait } from "node:timers/promises";

const require = createRequire(import.meta.url);
const { chromium } = require("C:/Users/gaohu/AppData/Local/npm-cache/_npx/e41f203b7505f1fb/node_modules/playwright");
const root = process.cwd(), port = 4328, beforeFix = process.argv.includes("--before-fix");
const url = `http://127.0.0.1:${port}/docs/tmp/cr107-dispatch-recovery/`;
const moduleUrl = "/src/modules/projects/dispatchRecovery.ts";
const nativeHash = "sha256:f37c62c7cc5b2224d97ebffcef32ac6e39e26aa9ef6e86c1a150fe920d5a43fa";
const checks = [], errors = [], acceptedFormats = [], refusedFormats = [];
const out = join(root, "docs/Test/screenshots/cr107-dispatch-hash-repair");
await mkdir(out, { recursive: true });
const vite = spawn(process.execPath, [join(root, "node_modules/vite/bin/vite.js"), "--host", "127.0.0.1", "--port", String(port), "--strictPort"], { cwd: root, stdio: "ignore", windowsHide: true });
let browser, page;
const ok = name => checks.push({ name, pass: true });
async function open(project, hash = nativeHash) {
  await page.goto(url + "?project=" + project);
  await page.evaluate(hash => { window.__dispatchHarness.preview.manifest.manifestHash = hash; }, hash);
  await page.getByRole("button", { name: "打开派发" }).click();
  await page.getByLabel("STORY-041 本次处置").selectOption("execute");
  for (const story of ["059", "068"]) {
    await page.getByLabel(`STORY-${story} 本次处置`).selectOption("deferred");
    await page.getByLabel(`STORY-${story} 处置依据`).fill("按原工作包延期");
  }
  await page.getByRole("checkbox").check();
}

try {
  let ready = false;
  for (let i = 0; i < 90 && !ready; i++) { try { ready = (await fetch(url)).ok; } catch {} if (!ready) await wait(100); }
  assert(ready, "isolated Vite fixture unavailable");
  browser = await chromium.launch({ executablePath: "C:/Program Files (x86)/Microsoft/Edge/Application/msedge.exe", headless: true, ignoreDefaultArgs: ["--hide-scrollbars"] });
  page = await browser.newPage({ viewport: { width: 1280, height: 720 } });
  page.on("pageerror", error => errors.push(error.message));
  await open("native-contract");
  await page.evaluate(() => { window.__dispatchHarness.mode = "transport"; });
  await page.getByRole("button", { name: "准备工作包" }).click();
  if (beforeFix) {
    await page.getByText("无法在本机保存原请求，本次未发送", { exact: false }).waitFor();
    assert.equal(await page.evaluate(() => window.__dispatchHarness.calls.length), 0);
    assert.equal((await page.evaluate(async path => (await import(path)).readDispatchRecovery("native-contract"), moduleUrl)).kind, "empty");
    await page.screenshot({ path: join(out, "before-fix-native-hash-refused.png") });
    ok("reproduced: genuine sha256 host field wrongly refused before persistence and IPC");
  } else {
    await page.getByText("提交结果未知，已锁定原请求").waitFor();
    const original = await page.evaluate(() => window.__dispatchHarness.calls[0]);
    assert.equal(original.expectedSourceHash, nativeHash);
    assert.equal(original.expectedBaseline, "7ccfc32760154caca86be9c199ad636a86bfedb3");
    assert.deepEqual(await page.evaluate(() => window.__dispatchHarness.prewriteInputs[0]), original);
    const durable = await page.evaluate(async path => (await import(path)).readDispatchRecovery("native-contract"), moduleUrl);
    assert.equal(durable.kind, "pending"); assert.deepEqual(durable.snapshot.input, original);
    ok("genuine host sha256 contract commits and reads exact original before first prepare IPC");
    await page.reload(); await page.getByRole("button", { name: "打开派发" }).click();
    await page.getByText("提交结果未知，已锁定原请求").waitFor();
    assert.equal(await page.evaluate(() => window.__dispatchHarness.calls.length), 0);
    await page.getByRole("button", { name: "核对原提交" }).click();
    await page.getByText("批次已准备，工作包待确认").waitFor();
    assert.deepEqual(await page.evaluate(() => window.__dispatchHarness.calls[0]), original);
    assert.equal((await page.evaluate(async path => (await import(path)).readDispatchRecovery("native-contract"), moduleUrl)).kind, "empty");
    ok("recovery has no automatic IPC and reconciles the same key and prefixed input before exact cleanup");

    const cases = [nativeHash, "sha256:" + nativeHash.slice(7).toUpperCase(), nativeHash.slice(7), nativeHash.slice(7).toUpperCase()];
    for (const [index, hash] of cases.entries()) {
      const outcome = await page.evaluate(async ({ path, original, hash, index }) => {
        const mod = await import(path), projectId = `format-${index}`;
        const snapshot = { input: { ...original, projectId, expectedSourceHash: hash }, stories: ["STORY-041"], featureTitle: "原特性" };
        await mod.persistDispatchSnapshot(snapshot);
        const saved = await mod.readDispatchRecovery(projectId);
        let rejectedCas = false;
        const altered = hash.startsWith("sha256:") ? hash.slice(7) : "sha256:" + hash;
        try { await mod.clearDispatchSnapshot({ ...snapshot, input: { ...snapshot.input, expectedSourceHash: altered } }); } catch { rejectedCas = true; }
        const retained = await mod.readDispatchRecovery(projectId);
        await mod.clearDispatchSnapshot(snapshot);
        return { saved, rejectedCas, retained, cleared: (await mod.readDispatchRecovery(projectId)).kind };
      }, { path: moduleUrl, original, hash, index });
      assert.equal(outcome.saved.kind, "pending"); assert.equal(outcome.saved.snapshot.input.expectedSourceHash, hash);
      assert(outcome.rejectedCas); assert.deepEqual(outcome.retained, outcome.saved); assert.equal(outcome.cleared, "empty");
      acceptedFormats.push({ hash, legacyBare: !hash.startsWith("sha256:") });
    }
    ok("current and legacy bare 64-digit records preserve prefix/case and refuse reformatted CAS");

    const hex = nativeHash.slice(7), invalid = ["sha256:" + hex.slice(1), "sha256:" + hex + "0", "sha256:g" + hex.slice(1), "SHA256:" + hex, "sha512:" + hex, "sha256: " + hex, " " + nativeHash, nativeHash + "\n", "sha256:sha256:" + hex, "sha256:" + "x".repeat(64), hex.slice(1), hex + "0"];
    for (const [index, hash] of invalid.entries()) {
      const projectId = `invalid-${index}`;
      await open(projectId, hash); await page.getByRole("button", { name: "准备工作包" }).click();
      await page.getByText("无法在本机保存原请求，本次未发送", { exact: false }).waitFor();
      assert.equal(await page.evaluate(() => window.__dispatchHarness.calls.length), 0);
      assert.equal((await page.evaluate(async ({ path, projectId }) => (await import(path)).readDispatchRecovery(projectId), { path: moduleUrl, projectId })).kind, "empty");
      refusedFormats.push(hash);
    }
    ok("12 malformed source formats create no durable request and send no prepare IPC");
  }
  assert.equal(errors.length, 0); ok("no uncaught browser exceptions");
} finally {
  const result = { time: new Date().toISOString(), beforeFix, checks, acceptedFormats, refusedFormats, errors, passed: checks.length };
  await writeFile(join(root, `docs/Test/cr107-dispatch-hash-${beforeFix ? "before-fix" : "result"}.json`), JSON.stringify(result, null, 2) + "\n");
  console.log(JSON.stringify({ beforeFix, passed: checks.length, accepted: acceptedFormats.length, refused: refusedFormats.length, errors }));
  await browser?.close(); vite.kill();
}
