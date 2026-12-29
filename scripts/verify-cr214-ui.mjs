import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { mkdir, readFile, writeFile } from "node:fs/promises";
import { createServer } from "node:http";
import { extname, join, resolve } from "node:path";
import { build } from "esbuild";
import { chromium } from "file:///C:/Users/gaohu/AppData/Local/npm-cache/_npx/e41f203b7505f1fb/node_modules/playwright/index.mjs";

const root = resolve(import.meta.dirname, ".."), out = join(root, "docs/Test/screenshots/cr214-software");
await mkdir(out, { recursive: true });
const bundle = await build({ absWorkingDir: root, entryPoints: ["scripts/cr143-panel-harness.tsx"], bundle: true, format: "esm", jsx: "automatic", platform: "browser", outdir: "docs/tmp/cr214-panel", write: false, alias: { "@": join(root, "src") }, logLevel: "error" });
const files = new Map(bundle.outputFiles.map(file => ["/" + file.path.split(/[\\/]/).at(-1), file.contents]));
files.set("/fixture.html", await readFile(join(root, "scripts/cr143-panel-harness.html")));
const types = { ".html": "text/html; charset=utf-8", ".css": "text/css; charset=utf-8", ".js": "text/javascript; charset=utf-8", ".png": "image/png", ".svg": "image/svg+xml" };
const server = createServer(async (request, response) => {
  try {
    const path = decodeURIComponent(new URL(request.url, "http://localhost").pathname);
    const local = path.startsWith("/docs/") || path.startsWith("/ui/") ? await readFile(join(root, path)) : null;
    const data = files.get(path) ?? local;
    if (!data) { response.writeHead(404).end(); return; }
    response.writeHead(200, { "Content-Type": types[extname(path)] ?? "application/octet-stream" }).end(data);
  } catch { response.writeHead(404).end(); }
});
await new Promise(ok => server.listen(0, "127.0.0.1", ok));
const origin = `http://127.0.0.1:${server.address().port}`;
const checks = [], errors = [], screenshots = [];
const check = async (name, work) => { await work(); checks.push(name); };
const capture = async (page, name) => { const data = await page.screenshot({ path: join(out, name + ".png"), timeout: 30000 }); screenshots.push({ name, sha256: createHash("sha256").update(data).digest("hex").toUpperCase() }); };
let browser;
try {
  browser = await chromium.launch({ executablePath: "C:/Program Files/Google/Chrome/Application/chrome.exe", headless: true, args: ["--no-proxy-server", "--disable-background-networking"] });
  const context = await browser.newContext({ viewport: { width: 1280, height: 720 }, timezoneId: "Asia/Shanghai", locale: "zh-CN" });
  const page = await context.newPage(); page.setDefaultTimeout(8000); page.on("pageerror", error => errors.push(error.message));
  await page.goto(`${origin}/fixture.html?scene=empty&cr214=1&theme=dark`);
  await page.getByRole("button", { name: "＋ 新建", exact: true }).waitFor();
  await check("新建下拉默认无模板并包含重构前分析", async () => {
    await page.getByRole("button", { name: "＋ 新建", exact: true }).click();
    const modal = page.getByRole("dialog", { name: "新建编排", exact: true });
    const select = modal.getByLabel("流程模板");
    assert.equal(await select.inputValue(), "");
    assert.equal(await select.locator('option[value="refactor-assessment"]').count(), 1);
    await select.selectOption("refactor-assessment");
    assert.match(await modal.locator("#orch143-template-desc").innerText(), /只读/);
    await capture(page, "01-template-option");
  });
  await check("创建九节点只读模板", async () => {
    const modal = page.getByRole("dialog", { name: "新建编排", exact: true });
    await page.getByRole("textbox", { name: "新任务名称", exact: true }).fill("重构前重大问题分析");
    await modal.getByRole("button", { name: "创建流程", exact: true }).click();
    await page.waitForFunction(() => document.querySelector(".orch143-title")?.value === "重构前重大问题分析");
    const flow = await page.evaluate(() => window.CR143Panel.flows().find(flow => flow.name === "重构前重大问题分析"));
    const start = flow.definition.nodes.find(node => node.type === "start");
    assert.equal(start.config.templateRef, "refactor-assessment");
    assert.equal(start.config.templateVersion, 1);
    assert.equal(start.config.trigger, "manual");
    assert.equal(flow.definition.nodes.length, 9);
    assert.equal(flow.definition.edges.filter(edge => edge.kind === "return").length, 1);
    assert.equal(flow.definition.edges.filter(edge => edge.from === "baseline").length, 2);
    for (const node of flow.definition.nodes.filter(node => ["exec", "review"].includes(node.type))) {
      assert.equal(node.config.sourceScope, "project-source", node.id);
      assert.equal(node.config.permission, "plan", node.id);
      assert.equal(node.config.outputDraft, false, node.id);
    }
    for (const member of flow.definition.nodes.find(node => node.id === "review").config.members) assert.equal(member.permission, "plan");
    assert.equal(await page.locator("[data-node-id]").count(), 9);
    await capture(page, "02-created-flow");
    await page.locator('[aria-label*="插入节点"]').first().click();
    const addDialog = page.getByRole("dialog", { name: "添加节点", exact: true });
    await addDialog.getByRole("button", { name: /^执行/ }).click();
    await page.waitForTimeout(500);
    const inserted = await page.evaluate(() => {
      const flow = window.CR143Panel.flows().find(item => item.name === "重构前重大问题分析");
      return flow.definition.nodes.find(node => node.id.startsWith("node-") || !["start", "baseline", "design", "defects", "merge", "review", "decision", "report", "end"].includes(node.id));
    });
    assert.equal(inserted.config.permission, "plan");
    assert.equal(inserted.config.sourceScope, "project-source");
    assert.equal(inserted.config.outputDraft, false);
    await page.locator(".orch-drawer-close").click();
  });
  await check("执行节点只读权限且只列规划模式执行器", async () => {
    await page.locator('button[data-node-id="design"]').click();
    const drawer = page.locator(".orch-cr143-node"); await drawer.waitFor();
    assert.equal(await drawer.locator("select#orch-permission").count(), 0);
    assert.equal(await drawer.locator("input#orch-permission").getAttribute("readonly"), "");
    assert.equal(await drawer.locator("input#orch-permission").inputValue(), "规划模式 · 只读");
    assert.equal(await drawer.getByText("受控终端／构建", { exact: false }).count(), 0);
    assert.equal(await drawer.locator('.orch-check input[type="checkbox"]').count(), 0);
    const cliOptions = await drawer.locator("select#orch-cli option").evaluateAll(options => options.filter(option => !option.disabled).map(option => option.value));
    const scrollBody = drawer.locator(".orch-drawer-body");
    const idle = await scrollBody.evaluate(element => ({ active: element.classList.contains("scrollbar-active"), overflow: element.scrollHeight > element.clientHeight, width: element.clientWidth }));
    assert.equal(idle.overflow, true); assert.equal(idle.active, false);
    await scrollBody.hover(); await page.mouse.wheel(0, 120); await page.waitForTimeout(120);
    assert.equal(await scrollBody.evaluate(element => element.classList.contains("scrollbar-active")), true);
    assert.equal(await scrollBody.evaluate(element => element.clientWidth), idle.width);
    await capture(page, "07-drawer-scroll-active");
    await page.waitForTimeout(760);
    assert.equal(await scrollBody.evaluate(element => element.classList.contains("scrollbar-active")), false);
    await capture(page, "07-drawer-scroll-stopped");
    assert.deepEqual(cliOptions, ["claude", "codex"]);
    await capture(page, "03-readonly-node");
    await drawer.locator('.orch-drawer-close').click();
  });
  await check("评审成员权限只读且角色提示词可编辑", async () => {
    await page.locator('button[data-node-id="review"]').click();
    const drawer = page.locator(".orch-cr143-node"); await drawer.waitFor();
    await drawer.locator("summary").filter({ hasText: "参与评审的 CLI" }).click();
    assert.equal(await drawer.locator('input[aria-label="成员 1 权限"]').getAttribute("readonly"), "");
    assert.equal(await drawer.locator('select[aria-label="成员 1 权限"]').count(), 0);
    assert.equal(await drawer.locator('textarea[aria-label="成员 1 角色提示词"]').count(), 1);
    await capture(page, "04-readonly-review");
    await drawer.locator('.orch-drawer-close').click();
  });
  await check("判断节点保留两次补证上限", async () => {
    await page.locator('button[data-node-id="decision"]').click();
    const drawer = page.locator(".orch-cr143-node"); await drawer.waitFor();
    assert.equal(await drawer.locator("#orch-max-returns").inputValue(), "2");
    assert.equal(await drawer.getByText("耗尽仍不通过时保留问题并继续，不标为通过。", { exact: false }).count(), 1);
    await capture(page, "05-decision-limit");
    await drawer.locator('.orch-drawer-close').click();
  });
  await check("无规划模式执行器时不创建空壳模板", async () => {
    const bare = await context.newPage(); bare.setDefaultTimeout(8000); bare.on("pageerror", error => errors.push(error.message));
    await bare.goto(`${origin}/fixture.html?scene=empty`);
    await bare.getByRole("button", { name: "＋ 新建", exact: true }).click();
    const modal = bare.getByRole("dialog", { name: "新建编排", exact: true });
    await modal.getByLabel("流程模板").selectOption("refactor-assessment");
    await bare.getByRole("textbox", { name: "新任务名称", exact: true }).fill("不应创建");
    await modal.getByRole("button", { name: "创建流程", exact: true }).click();
    await modal.getByText("没有支持规划模式（只读）的可用执行器", { exact: false }).waitFor();
    assert.equal(await bare.evaluate(() => window.CR143Panel.flows().some(flow => flow.name === "不应创建")), false);
    await capture(bare, "06-no-readonly-executor");
    await bare.close();
  });
  const resources = Object.fromEntries(await Promise.all(["src/modules/orchestration/templates.ts", "src/modules/orchestration/OrchestrationPanel.tsx", "src/modules/orchestration/NodeInspector.tsx", "src/modules/orchestration/ReviewInspector.tsx", "src/modules/orchestration/types.ts", "src/modules/orchestration/cr143.css"].map(async file => [file, createHash("sha256").update(await readFile(join(root, file))).digest("hex").toUpperCase()])));
  const result = { checks: checks.length, passed: true, names: checks, pageErrors: errors, screenshots, resources, viewport: "1280x720 · dark", environment: { browser: "Google Chrome headless", scope: "正式 React 组件隔离验证（mock IPC），非真实 Tauri／CLI" } };
  await writeFile(join(root, "docs/Test/cr214-software-results.json"), JSON.stringify(result, null, 2));
  console.log(JSON.stringify({ checks: checks.length, pageErrors: errors.length, screenshots: screenshots.length }));
} finally {
  await browser?.close(); server.close();
}
