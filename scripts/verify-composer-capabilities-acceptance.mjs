// FEAT-010 / CR166 actual React lifecycle acceptance; all API results are synthetic in-memory data.
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { basename, extname, join, resolve } from "node:path";
import { pathToFileURL } from "node:url";
import { access, mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { build } from "esbuild";
import { createServer } from "vite";

const root = resolve(".");
const playwrightPath = "C:/Users/gaohu/AppData/Local/npm-cache/_npx/e41f203b7505f1fb/node_modules/playwright/index.mjs";
const baseline = process.argv.includes("--baseline");
const runId = process.env.COMPOSER_ACCEPT_RUN_ID || `composer-capabilities-${baseline ? "baseline" : "final"}-${new Date().toISOString().replace(/[^0-9]/g, "")}`;
assert.match(runId, /^[A-Za-z0-9][A-Za-z0-9._-]{0,79}$/, "COMPOSER_ACCEPT_RUN_ID must be a safe filename token");
const reportPath = resolve(`docs/Test/${runId}-results.json`);
assert.equal(await access(reportPath).then(() => true, () => false), false, "Do not overwrite existing evidence");
const { chromium } = await import(pathToFileURL(playwrightPath).href);
const checks = [];
const errors = [];
const check = (name, passed, actual) => {
  checks.push({ name, passed: Boolean(passed), actual });
  assert.ok(passed, `${name}: ${JSON.stringify(actual)}`);
};
const tempRoot = await mkdtemp(join(tmpdir(), "composer-capability-acceptance-"));
let server;
let browser;
try {
  const plugins = baseline ? [{
    name: "composer-head-baseline",
    setup(buildApi) {
      buildApi.onLoad({ filter: /[\\/]src[\\/]modules[\\/]chat[\\/]Composer\.tsx$/ }, () => ({
        contents: execFileSync("git", ["show", "HEAD:src/modules/chat/Composer.tsx"], { cwd: root, encoding: "utf8" }),
        loader: "tsx",
      }));
    },
  }] : [];
  const built = await build({
    absWorkingDir: root,
    entryPoints: ["scripts/composer-capabilities-acceptance-harness.tsx"],
    bundle: true, format: "esm", platform: "browser", target: "chrome120", outdir: tempRoot,
    write: false, alias: { "@": resolve("src") }, plugins,
    define: { "process.env.NODE_ENV": '"development"' }, logLevel: "warning",
  });
  const outputFiles = new Map(built.outputFiles.map(file => [basename(file.path), file.contents]));
  const jsName = [...outputFiles.keys()].find(file => extname(file) === ".js");
  const cssName = [...outputFiles.keys()].find(file => extname(file) === ".css");
  assert.ok(jsName, "esbuild emitted React harness JS");
  await writeFile(join(tempRoot, jsName), outputFiles.get(jsName));
  if (cssName) await writeFile(join(tempRoot, cssName), outputFiles.get(cssName));
  await writeFile(join(tempRoot, "index.html"), [
    "<!doctype html><html lang=zh-CN><head><meta charset=utf-8><meta name=viewport content='width=device-width,initial-scale=1'>",
    cssName ? `<link rel=stylesheet href=/${cssName}>` : "",
    "</head><body><div id=root></div>", `<script type=module src=/${jsName}></script></body></html>`,
  ].join(""), "utf8");
  server = await createServer({ root: tempRoot, configFile: false, publicDir: resolve("public"), logLevel: "error", server: { host: "127.0.0.1", port: 0 } });
  await server.listen();
  const address = server.httpServer?.address();
  const port = typeof address === "object" && address ? address.port : 0;
  assert.ok(port, "temporary local Vite server started");
  browser = await chromium.launch({ executablePath: "C:/Program Files (x86)/Microsoft/Edge/Application/msedge.exe", headless: true });
  const page = await browser.newPage({ viewport: { width: 800, height: 800 } });
  page.on("pageerror", error => errors.push(String(error)));
  await page.goto(`http://127.0.0.1:${port}/?preview=design`, { waitUntil: "networkidle" });
  await page.waitForFunction(() => Boolean(window.__composerAcceptance));
  await page.locator("textarea.chat-ta").evaluate(element => { window.__originalComposerTextarea = element; element.setSelectionRange(4, 12, "backward"); });
  const api = await page.evaluateHandle(() => window.__composerAcceptance);
  const waitBatches = async count => page.waitForFunction(expected => window.__composerAcceptance.batches().length >= expected, count);
  const batchList = async () => api.evaluate(value => value.batches());
  const resolveBatch = (id, label, rejectTools = false) => api.evaluate((value, args) => value.resolveBatch(...args), [id, label, rejectTools]);
  const labelText = () => page.locator('[data-testid="chat-capability-trigger"]').innerText();
  const popText = () => page.locator('[data-testid="chat-capability-popover"]').innerText();
  const waitReady = () => page.waitForFunction(() => document.querySelector('[data-testid="chat-capability-trigger"]')?.textContent?.includes("1 Skill"));

  await waitBatches(2); // React 18 StrictMode setup/cleanup/setup.
  let batches = await batchList();
  check("StrictMode 首次挂载至少执行两次 effect setup", batches.length >= 2, batches.map(batch => batch.id));
  check("每次读取包含五类配置 API", batches.slice(0, 2).every(batch => batch.requests.length === 5), batches.slice(0, 2));
  await resolveBatch(batches[0].id, "strict-stale");
  await resolveBatch(batches[1].id, "mount-live");
  await waitReady();
  check("StrictMode 清理的旧请求不阻止存活请求上报", /1 Skill/.test(await labelText()), await labelText());
  await page.locator('[data-testid="chat-capability-trigger"]').click();
  await page.waitForFunction(() => document.querySelector('[data-testid="chat-capability-popover"]')?.textContent?.includes("mount-live-skill"));
  check("首次挂载配置在浮层可见", /mount-live-skill/.test(await popText()), (await popText()).slice(0, 200));
  await page.keyboard.press("Escape");

  batches = await batchList();
  await api.evaluate(value => value.setIdentity("scope-b", "session-b"));
  await waitBatches(batches.length + 1);
  batches = await batchList();
  check("scope/session 切换在请求未完成时不沿用旧计数", !/1 Skill/.test(await labelText()), await labelText());
  const switchBatch = batches.at(-1);
  assert.ok(switchBatch, "scope-b batch exists");
  const scopeArgs = switchBatch.requests.find(request => request.command === "search_session_scope_get")?.args;
  const scopeSessionId = scopeArgs && typeof scopeArgs === "object" ? scopeArgs.sessionId : undefined;
  check("搜索范围查询绑定新 session", scopeSessionId === "session-b", scopeArgs);
  await resolveBatch(switchBatch.id, "scope-b-live");
  await waitReady();
  check("新 scope 配置加载完成", /1 Skill/.test(await labelText()), await labelText());

  await api.evaluate(value => value.setIdentity("scope-c", "session-c"));
  await waitBatches(batches.length + 1);
  const staleBatch = (await batchList()).at(-1);
  assert.ok(staleBatch, "scope-c batch exists");
  const beforeD = (await batchList()).length;
  await api.evaluate(value => value.setIdentity("scope-d", "session-d"));
  await waitBatches(beforeD + 1);
  batches = await batchList();
  const currentBatch = batches.at(-1);
  assert.ok(currentBatch, "scope-d batch exists");
  await resolveBatch(currentBatch.id, "scope-d-current");
  await waitReady();
  await resolveBatch(staleBatch.id, "scope-c-stale");
  await page.waitForTimeout(80);
  await page.locator('[data-testid="chat-capability-trigger"]').click();
  await page.waitForFunction(() => document.querySelector('[data-testid="chat-capability-popover"]')?.textContent?.includes("scope-d-current-skill"));
  check("快速 scope 切换的延迟旧结果不能覆盖当前配置", /scope-d-current-skill/.test(await popText()), (await popText()).slice(0, 300));
  await page.keyboard.press("Escape");

  batches = await batchList();
  await page.locator('[data-testid="chat-capability-trigger"]').click();
  await waitBatches(batches.length + 1);
  batches = await batchList();
  const openBatch = batches.at(-1);
  assert.ok(openBatch, "popover-open batch exists");
  await resolveBatch(openBatch.id, "popover-open");
  await page.waitForFunction(() => document.querySelector('[data-testid="chat-capability-popover"]')?.textContent?.includes("popover-open-skill"));
  check("打开浮层刷新并呈现当前配置", /popover-open-skill/.test(await popText()), (await popText()).slice(0, 300));
  await page.keyboard.press("Escape");
  check("关闭浮层不改变已上报状态", /1 Skill/.test(await labelText()), await labelText());
  await page.locator('[data-testid="chat-capability-trigger"]').click();
  await waitBatches(batches.length + 1);
  batches = await batchList();
  const failedBatch = batches.at(-1);
  assert.ok(failedBatch, "partial batch exists");
  await resolveBatch(failedBatch.id, "partial", true);
  await page.waitForFunction(() => document.querySelector('.chat-cap-source')?.textContent?.includes("部分读取失败"));
  check("浮层重开后部分 API 失败可进入 partial 终态", /部分读取失败/.test(await page.locator('.chat-cap-source').innerText()), await page.locator('.chat-cap-source').innerText());
  check("能力刷新不清空 Composer 草稿", await api.evaluate(value => value.value()) === "草稿 A：必须在能力刷新与浮层开合后保持", await api.evaluate(value => value.value()));
  const draftState = await page.locator("textarea.chat-ta").evaluate(element => ({ sameNode: element === window.__originalComposerTextarea, value: element.value, start: element.selectionStart, end: element.selectionEnd, direction: element.selectionDirection }));
  check("scope切换与浮层开合不重挂textarea或丢原生选区", draftState.sameNode && draftState.start === 4 && draftState.end === 12 && draftState.direction === "backward", draftState);

  const plain = await browser.newPage({ viewport: { width: 800, height: 800 } });
  plain.on("pageerror", error => errors.push(String(error)));
  await plain.goto(`http://127.0.0.1:${port}/?preview=design&strict=0`, { waitUntil: "networkidle" });
  await plain.waitForFunction(() => window.__composerAcceptance?.batches().length === 1);
  await plain.evaluate(() => window.__composerAcceptance.resolveBatch(1, "plain-mount"));
  await plain.waitForFunction(() => document.querySelector('[data-testid="chat-capability-trigger"]')?.textContent?.includes("1 Skill"));
  check("非StrictMode首次挂载可完成单次配置读取", await plain.evaluate(() => window.__composerAcceptance.batches().length) === 1, await plain.locator('[data-testid="chat-capability-trigger"]').innerText());
  await plain.locator('[data-testid="chat-capability-trigger"]').click();
  await plain.waitForFunction(() => window.__composerAcceptance.batches().length === 2);
  await plain.keyboard.press("Escape");
  await plain.waitForFunction(() => window.__composerAcceptance.batches().length === 3);
  await plain.evaluate(() => {
    window.__composerAcceptance.resolveBatch(3, "close-live");
    window.__composerAcceptance.resolveBatch(2, "open-cancelled");
  });
  await plain.waitForFunction(() => document.querySelector('[data-testid="chat-capability-trigger"]')?.textContent?.includes("1 Skill"));
  await plain.locator('[data-testid="chat-capability-trigger"]').click();
  await plain.waitForFunction(() => document.querySelector('[data-testid="chat-capability-popover"]')?.textContent?.includes("close-live-skill"));
  check("读取中关闭浮层会重启存活读取且旧打开结果不能污染", /close-live-skill/.test(await plain.locator('[data-testid="chat-capability-popover"]').innerText()), (await plain.locator('[data-testid="chat-capability-popover"]').innerText()).slice(0, 300));
  check("真实React生命周期无pageerror", errors.length === 0, errors);

} catch (error) {
  errors.push({ error: String(error), stack: error?.stack });
  process.exitCode = 1;
} finally {
  if (browser) await browser.close().catch(() => {});
  if (server) await server.close().catch(() => {});
  await rm(tempRoot, { recursive: true, force: true });
  const report = { variant: baseline ? "HEAD baseline" : "working tree", executedAt: new Date().toISOString(), passed: checks.filter(item => item.passed).length, failed: checks.filter(item => !item.passed).length, errors, checks };
  await writeFile(reportPath, JSON.stringify(report, null, 2), "utf8");
  console.log(JSON.stringify({ ...report, reportPath }, null, 2));
}
