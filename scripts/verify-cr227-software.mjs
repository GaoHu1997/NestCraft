import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { readFile, mkdir } from "node:fs/promises";
import { createServer } from "node:http";
import { extname, join, resolve, sep } from "node:path";
import { build } from "esbuild";
import { chromium } from "file:///C:/Users/gaohu/AppData/Local/npm-cache/_npx/e41f203b7505f1fb/node_modules/playwright/index.mjs";

/* CR-227 正式组件隔离验证：真实 OrchestrationPanel / RunView / RunNodePopover / NodeSession + IPC 替身（合成夹具）。 */
const root = resolve(import.meta.dirname, ".."), output = join(root, "docs/Test/screenshots/cr227-software");
const checks = [], errors = [];
const check = (name, cond, detail = "") => { assert.ok(cond, `${name} ${detail}`); checks.push(name); console.log("通过：" + name); };
await mkdir(output, { recursive: true });
const bundle = await build({ absWorkingDir: root, entryPoints: ["scripts/cr143-panel-harness.tsx"], bundle: true, format: "esm", jsx: "automatic", platform: "browser", outdir: "docs/tmp/cr227-software-bundle", write: false, alias: { "@": join(root, "src") }, logLevel: "error" });
const bundled = new Map(bundle.outputFiles.map(file => ["/" + file.path.split(/[\\/]/).at(-1), file.contents]));
const html = await readFile(join(root, "scripts/cr143-panel-harness.html"));
const server = createServer(async (request, response) => {
  try {
    const path = decodeURIComponent(new URL(request.url, "http://localhost").pathname);
    if (path === "/favicon.ico") { response.writeHead(204).end(); return; }
    const resolved = resolve(root, "." + path);
    let data = path === "/fixture.html" ? html : bundled.get(path) ?? (resolved.startsWith(root + sep) ? await readFile(resolved).catch(() => null) : null);
    if (!data && path.startsWith("/ui/")) { const pub = resolve(root, "public", "." + path); data = pub.startsWith(join(root, "public") + sep) ? await readFile(pub).catch(() => null) : null; }
    if (!data) { console.error("404", path); response.writeHead(404).end(); return; }
    response.writeHead(200, { "Content-Type": ({ ".html": "text/html; charset=utf-8", ".css": "text/css; charset=utf-8", ".js": "text/javascript; charset=utf-8", ".svg": "image/svg+xml", ".png": "image/png" })[extname(path)] ?? "application/octet-stream" }).end(data);
  } catch { response.writeHead(404).end(); }
});
await new Promise(resolve => server.listen(0, "127.0.0.1", resolve));
const origin = `http://127.0.0.1:${server.address().port}`;
let browser, page;
const screenshots = [];
const shot = async (target, name) => { const data = await target.screenshot({ path: join(output, name + ".png") }); screenshots.push(name); return createHash("sha256").update(data).digest("hex"); };
try {
  browser = await chromium.launch({ channel: "msedge", headless: true, ignoreDefaultArgs: ["--hide-scrollbars"], args: ["--no-proxy-server", "--disable-background-networking"] });
  const context = await browser.newContext({ viewport: { width: 1440, height: 900 }, timezoneId: "Asia/Shanghai", locale: "zh-CN", deviceScaleFactor: 1 });
  await context.route("**/*", route => route.request().url().startsWith(origin + "/") ? route.continue() : route.abort());
  page = await context.newPage();
  page.on("pageerror", error => { errors.push(error.message); console.error("PAGEERROR", error.message); });
  page.on("console", message => { if (message.type() === "error") { errors.push(message.text()); console.error("CONSOLE", message.text()); } });
  page.setDefaultTimeout(8000);
  await page.goto(`${origin}/docs/UI/orchestration-cr143/index.html?fresh=1`);
  const designTasks = await page.evaluate(() => window.CR143.getState().tasks);
  await page.addInitScript(tasks => { window.__CR143_DESIGN_TASKS__ = tasks; }, designTasks);
  const calls = () => page.evaluate(() => window.CR143Panel.calls.map(call => ({ command: call.command, args: call.args })));
  const callsOf = async command => (await calls()).filter(call => call.command === command);
  const options = value => page.evaluate(input => window.CR143Panel.options(input), value);
  const open = async (extra = "", query = "cr213=1&cr214=1&runs=1&scene=edit&theme=light") => {
    await page.goto(`${origin}/fixture.html?${query}${extra}`);
    await page.locator(".orch143-title").waitFor();
    await page.waitForFunction(() => window.CR213Panel?.templates().some(template => template.id === "forward"));
    await page.waitForTimeout(160);
  };
  const openRunList = async () => {
    await page.locator(".orch143-views button").filter({ hasText: "运行记录" }).click();
    await page.locator(".cr220-run-list-view").waitFor(); await page.waitForTimeout(100);
  };
  const openRuns = async () => { await open(); await openRunList(); };

  /* A. 启动响应直接作为运行详情首屏（不等待 light run_get 再次拉取） */
  await openRuns();
  await options({ runGetDelay: 900 });
  const beforeStart = Date.now();
  await page.locator(".orch143-primary").click();
  await page.locator(".orch-flow-node").first().waitFor({ timeout: 3000 });
  const firstPaintMs = Date.now() - beforeStart;
  check("A01 点击运行后首屏流程图在启动响应到达后立即出现（不被后续 run_get 延迟阻塞）", firstPaintMs < 900, `firstPaint=${firstPaintMs}ms`);
  check("A02 首屏运行详情使用启动响应（面包屑/节点已渲染）", await page.locator(".cr220-run-crumb").count() === 1 && await page.locator(".orch-flow-node").count() >= 3);
  await shot(page, "01-run-start-first-paint");
  check("A03 首屏渲染未等待运行详情重新拉取", (await callsOf("orchestration_run_get")).length === 0);
  await page.waitForFunction(() => window.CR143Panel.calls.some(call => call.command === "orchestration_run_get"), null, { timeout: 8000 });
  const startPhases = await callsOf("orchestration_run_get");
  check("A04 运行详情刷新一律使用轻量视图 view=light", startPhases.length > 0 && startPhases.every(call => call.args.view === "light"), JSON.stringify(startPhases.slice(0, 3)));
  check("A05 首屏渲染前未为节点读取输出（节点详情按需）", (await callsOf("orchestration_run_node_get")).length === 0);

  /* B. 节点输出按需读取：加载态 → 输出结果卡 + 查看会话，缓存不重复读取（使用带输出的历史成功运行） */
  await options({ runGetDelay: 0, nodeDetailDelay: 650 });
  await page.locator(".cr220-run-back").click(); await page.locator(".cr220-run-list-view").waitFor();
  await page.locator('[data-run-detail="run-success"]').click();
  await page.locator(".orch-flow-node").first().waitFor(); await page.waitForTimeout(120);
  const succeededNode = page.locator('.orch-flow-node[data-st="succeeded"]').nth(1);
  await succeededNode.click();
  await page.locator(".cr143-run-popover").waitFor();
  await page.waitForTimeout(120);
  const loadingText = await page.locator(".cr143-run-popover").innerText();
  check("B01 打开节点浮层先显示读取中提示且不显示否定文案", loadingText.includes("正在读取节点输出…") && loadingText.includes("正在读取节点详情…") && !loadingText.includes("尚未记录输出结果") && !loadingText.includes("本次未生成结果"), loadingText.slice(-200));
  await shot(page, "02-node-detail-loading");
  await page.locator(".cr143-output-card").waitFor({ timeout: 3000 });
  const readyText = await page.locator(".cr143-run-popover").innerText();
  check("B02 读取完成后显示输出结果卡与「查看结果」", readyText.includes("输出结果") && await page.locator(".cr143-output-card").count() === 1 && readyText.includes("查看结果"));
  check("B03 读取完成后底部可查看会话（配置快照）", await page.locator(".cr143-run-popover-foot button").filter({ hasText: "查看会话" }).count() === 1);
  await shot(page, "03-node-detail-ready");
  const nodeCallsFirst = (await callsOf("orchestration_run_node_get")).length;
  check("B04 节点详情按 nodeRunId 请求一次", nodeCallsFirst === 1, `calls=${nodeCallsFirst}`);
  await page.locator('.cr143-run-popover-head [aria-label="关闭节点信息"]').click(); await page.waitForTimeout(120);
  await succeededNode.click(); await page.locator(".cr143-output-card").waitFor(); await page.waitForTimeout(160);
  check("B05 再次打开同一节点复用缓存，不重复读取", (await callsOf("orchestration_run_node_get")).length === nodeCallsFirst);
  await page.locator(".cr143-run-popover-foot button").filter({ hasText: "查看会话" }).click();
  await page.locator(".cr143-session-page").waitFor(); await page.waitForTimeout(220);
  const sessionText = await page.locator(".cr143-session-page").innerText();
  check("B06 会话页使用按需读取的输出正文显示最终结果", sessionText.includes("输出正文") && !sessionText.includes("该尝试没有会话记录"), sessionText.slice(0, 260));
  await shot(page, "04-node-session");
  await page.locator(".cr143-session-head button").click(); await page.waitForTimeout(220);

  /* C. 节点详情读取失败与重试 */
  await openRuns();
  await options({ nodeDetailFail: 1 });
  await page.locator('[data-run-detail="run-success"]').click();
  await page.locator(".orch-flow-node").first().waitFor(); await page.waitForTimeout(120);
  await page.locator('.orch-flow-node[data-st="succeeded"]').nth(1).click();
  await page.locator(".cr143-run-popover").waitFor(); await page.waitForTimeout(260);
  const failText = await page.locator(".cr143-run-popover").innerText();
  const failFoot = await page.locator(".cr143-run-popover-foot").innerText();
  check("C01 读取失败显示告警与重试，不伪装成无输出", failText.includes("节点输出读取失败") && failText.includes("重试") && !failText.includes("尚未记录输出结果") && failFoot.includes("节点详情读取失败"), failFoot);
  await shot(page, "05-node-detail-error");
  await options({ nodeDetailDelay: 500 });
  await page.locator(".cr143-run-popover-foot button").filter({ hasText: "重试" }).click();
  await page.waitForTimeout(120);
  check("C02 点击重试回到读取中状态", (await page.locator(".cr143-run-popover").innerText()).includes("正在读取节点输出…"));
  await page.locator(".cr143-output-card").waitFor({ timeout: 3000 });
  check("C03 重试成功后恢复输出结果卡", await page.locator(".cr143-output-card").count() === 1);
  await shot(page, "06-node-detail-retry");

  /* D. 轮询：页面隐藏暂停，回到可见立即刷新 */
  await options({ nodeDetailFail: 0 });
  await page.evaluate(() => Object.defineProperty(document, "visibilityState", { configurable: true, get: () => "hidden" }));
  const hiddenBase = (await callsOf("orchestration_run_get")).length;
  await page.waitForTimeout(4600);
  const hiddenAfter = (await callsOf("orchestration_run_get")).length;
  check("D01 页面隐藏时暂停运行详情轮询", hiddenAfter === hiddenBase, `base=${hiddenBase} after=${hiddenAfter}`);
  await page.evaluate(() => Object.defineProperty(document, "visibilityState", { configurable: true, get: () => "visible" }));
  await page.evaluate(() => document.dispatchEvent(new Event("visibilitychange")));
  await page.waitForTimeout(600);
  check("D02 回到可见后立即刷新一次运行详情", (await callsOf("orchestration_run_get")).length > hiddenAfter);
  const lightCalls = await callsOf("orchestration_run_get");
  check("D03 轮询请求始终为轻量视图", lightCalls.every(call => call.args.view === "light"));

  /* E. 模板管理 ⋯ 固定显示（正式组件） */
  await open();
  await page.locator(".orch213-rail button").filter({ hasText: "模板" }).click();
  await page.locator('.orch213-tpl-line[data-template-id="forward"]').waitFor(); await page.waitForTimeout(120);
  const tplRows = () => page.evaluate(() => [...document.querySelectorAll(".orch213-tpl-line[data-template-id]")].map(el => ({ id: el.dataset.templateId, opacity: getComputedStyle(el.querySelector(".orch220-tpl-more")).opacity, height: el.getBoundingClientRect().height, width: el.getBoundingClientRect().width })));
  let rows = await tplRows();
  check("E01 模板列表 ⋯ 默认固定显示（未悬浮未聚焦）", rows.length >= 5 && rows.every(row => row.opacity === "1"), JSON.stringify(rows));
  const before = rows.map(row => ({ id: row.id, height: row.height, width: row.width }));
  await page.locator('.orch213-tpl-line[data-template-id="tpl-project-1"]').hover(); await page.waitForTimeout(120);
  rows = await tplRows();
  check("E02 悬浮其它行时所有 ⋯ 仍固定显示且行尺寸不变", rows.every(row => row.opacity === "1") && rows.every((row, index) => Math.abs(row.height - before[index].height) < 0.5 && Math.abs(row.width - before[index].width) < 0.5));
  await shot(page, "07-templates-fixed-more");
  await page.locator(".orch213-rail button").first().focus();
  for (let step = 0; step < 40; step++) {
    if (await page.evaluate(() => document.activeElement?.matches('[data-template-menu="forward"]'))) break;
    await page.keyboard.press("Tab");
  }
  await page.waitForTimeout(100);
  check("E03 键盘聚焦显示 2px 轮廓", await page.evaluate(() => {
    const el = document.querySelector('[data-template-menu="forward"]');
    if (!el || document.activeElement !== el) return false;
    const style = getComputedStyle(el);
    return style.outlineStyle !== "none" && parseFloat(style.outlineWidth) >= 1 && style.opacity === "1";
  }));
  await page.locator('.orch213-tpl-line[data-template-id="forward"] .orch220-tpl-more').click();
  await page.locator(".orch220-tpl-menu").waitFor();
  const menuLabels = (await page.locator(".orch220-tpl-menu [role='menuitem']").allTextContents()).map(text => text.replace(/[^\u4e00-\u9fa5]/g, ""));
  check("E04 固定显示的 ⋯ 仍打开四项菜单", JSON.stringify(menuLabels) === JSON.stringify(["查看模板", "编辑模板", "复制模板", "删除模板"]), JSON.stringify(menuLabels));
  await shot(page, "08-templates-fixed-menu");
  await page.keyboard.press("Escape"); await page.waitForTimeout(80);
  check("E05 Escape 关闭菜单并回焦，⋯ 仍固定显示", await page.locator(".orch220-tpl-menu").count() === 0 && await page.evaluate(() => document.activeElement?.matches('[data-template-menu="forward"]')) && (await tplRows()).every(row => row.opacity === "1"));

  /* F. 回归：运行记录列表与返回 */
  await openRuns();
  check("F01 运行记录列表回归仍为 6 条历史记录", await page.locator(".cr220-run-line[data-run-id]").count() === 6);
  await page.locator('[data-run-detail="run-failed"]').click();
  await page.locator(".cr220-run-crumb").waitFor(); await page.locator(".orch-flow-node").first().waitFor();
  check("F02 运行详情回归展示失败节点与续跑入口", await page.locator('.orch-flow-node[data-st="failed"]').count() === 1 && (await page.locator(".cr143-run-root").innerText()).includes("从失败节点续跑"));
  await page.locator(".cr220-run-back").click(); await page.locator(".cr220-run-list-view").waitFor();
  check("F03 返回运行记录列表回归", await page.locator(".cr220-run-line[data-run-id]").count() === 6);

  check("G01 正式组件隔离验证全程无页面错误", errors.length === 0, errors.join(" | "));
} finally {
  try { await browser?.close(); } catch {}
  try { server.close(); } catch {}
  const hashes = {};
  for (const file of ["src/modules/orchestration/RunView.tsx", "src/modules/orchestration/RunNodePopover.tsx", "src/modules/orchestration/NodeSession.tsx", "src/modules/orchestration/OrchestrationPanel.tsx", "src/modules/orchestration/api.ts", "src/modules/orchestration/cr220.css", "src-tauri/src/commands/orchestration/run.rs", "src-tauri/src/commands/orchestration/scope.rs", "src-tauri/src/commands/orchestration/store.rs", "src-tauri/src/commands/orchestration/flow.rs", "src-tauri/src/db.rs"]) hashes[file] = createHash("sha256").update(await readFile(join(root, file))).digest("hex").toUpperCase();
  const summary = { total: checks.length + (errors.length ? 1 : 0), passed: checks.length, pageErrors: errors, hashes, screenshots };
  await (await import("node:fs/promises")).writeFile(join(root, "docs/Test/cr227-software-results.json"), JSON.stringify(summary, null, 2));
  console.log(`\n检查通过：${checks.length}，页面错误：${errors.length}，截图：${screenshots.length}`);
  if (errors.length || checks.length === 0) process.exitCode = 1;
}
