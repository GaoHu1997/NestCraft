import assert from "node:assert/strict";
import { build } from "esbuild";
import { createServer } from "node:http";
import { mkdir, writeFile, readFile } from "node:fs/promises";
import { resolve, join, extname, sep } from "node:path";
import { createHash } from "node:crypto";
import { chromium } from "file:///C:/Users/gaohu/AppData/Local/npm-cache/_npx/e41f203b7505f1fb/node_modules/playwright/index.mjs";

const root = process.cwd(), folder = resolve("docs/Test/screenshots/cr230-software"), checks = [], errors = [];
await mkdir(folder, { recursive: true });
const check = (name, value) => { assert.ok(value, name); checks.push(name); console.log("PASS " + name); };
const bundled = await build({ stdin: { contents: 'export * from "./src/modules/orchestration/templates.ts";export * from "./src/modules/orchestration/deliverables.ts";export * from "./src/modules/orchestration/assessmentReport.ts";', resolveDir: root }, bundle: true, write: false, platform: "node", format: "esm" });
const api = await import("data:text/javascript;base64," + Buffer.from(bundled.outputFiles[0].contents).toString("base64"));
const def = api.flowTemplate("refactor-assessment", [], [], []), node = id => def.nodes.find(node => node.id === id);
check("新版九节点无AI否决节点", def.nodes.length === 9 && !def.nodes.some(node => node.type === "review") && node("start").config.templateVersion === 2);
check("报告先于评分", def.edges.some(edge => edge.from === "merge" && edge.to === "report") && def.edges.some(edge => edge.from === "report" && edge.to === "score"));
check("补充判断非分数阈值且上限两轮", node("decision").config.source === "score" && node("decision").config.expression === "continue == true" && node("decision").config.maxReturns === 2);
check("报告为受管最终交付", node("report").config.deliverables[0].storage === "managed" && node("report").config.deliverables[0].purpose === "final");
check("评分不继承旧报告交付声明", node("score").config.deliverables.length === 0);
check("各分析节点非阻断且源码只读", ["baseline", "design", "defects", "merge", "score"].every(id => node(id).config.nonBlocking === true && node(id).config.permission === "plan"));
check("业务流程问题与技术证据分离", /份额登记/.test(node("merge").config.prompt) && /不得独立列主问题|不能独立列主问题/.test(node("design").config.prompt));
const attempt = { id: "report-1", nodeId: "report", attempt: 1, status: "succeeded", endedAt: 1, output: "完整报告", config: node("report").config, artifact: { kind: "assessment_report", report: { runId: "run", nodeRunId: "report-1", attempt: 1, reportVersion: 1, contentHash: "hash", status: "generated", readBack: true, relativePath: "reports/refactor-assessment/run/v1/业务流程重大问题评估报告.md" } } };
const run = { id: "run", definition: def, nodes: [attempt], history: [] };
check("真实报告回执投影为已生成", api.deliverableManifestEntries(def, run).find(row => row.nodeId === "report").state === "generated");
for (const [key, value] of [["runId", "other"], ["attempt", 2], ["reportVersion", 2], ["nodeRunId", "old"], ["readBack", false], ["relativePath", "reports/wrong.md"]]) {
  const forged = structuredClone(run); forged.nodes[0].artifact.report[key] = value;
  check("错误回执不冒领：" + key, api.deliverableManifestEntries(def, forged).find(row => row.nodeId === "report").state !== "generated");
}
const failed = structuredClone(run); failed.nodes[0].artifact.report.status = "body_only";
check("文件失败有正文不冒领文件", api.deliverableManifestEntries(def, failed).find(row => row.nodeId === "report").state === "generation-failed");
const stale = { ...attempt, id: "score", artifact: { kind: "assessment_report_score", reportNodeRunId: attempt.id, score: { runId: "run", reportVersion: 2, contentHash: "hash", status: "scored", total: 100 } } };
check("旧版评分不串用", api.assessmentScore({ ...run, nodes: [attempt, stale] }, attempt) === null);

const bundle = await build({ entryPoints: ["scripts/cr230-report-harness.tsx"], bundle: true, write: false, platform: "browser", format: "esm", jsx: "automatic", alias: { "@": join(root, "src") }, outdir: resolve("docs/tmp/cr230-bundle") });
const assets = new Map(bundle.outputFiles.map(file => ["/" + file.path.split(/[\\/]/).at(-1), file.contents]));
const server = createServer(async (request, response) => {
  const pathname = decodeURIComponent(new URL(request.url, "http://localhost").pathname), path = resolve(root, "." + pathname);
  if (pathname === "/favicon.ico") { response.writeHead(204).end(); return; }
  const body = pathname === "/fixture" ? '<!doctype html><html lang="zh-CN"><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><link rel="stylesheet" href="/cr230-report-harness.css"><body><div id="root"></div><script type="module" src="/cr230-report-harness.js"></script></body></html>' : assets.get(pathname) ?? (path.startsWith(root + sep) ? await readFile(path).catch(() => null) : null);
  response.writeHead(body ? 200 : 404, { "Content-Type": ({ ".js": "text/javascript", ".css": "text/css" })[extname(pathname)] ?? "text/html;charset=utf-8" }).end(body ?? "");
});
await new Promise(resolve => server.listen(0, "127.0.0.1", resolve));
const origin = "http://127.0.0.1:" + server.address().port;
let browser; const screenshots = [];
try {
  browser = await chromium.launch({ channel: "msedge", headless: true, ignoreDefaultArgs: ["--hide-scrollbars"] });
  const page = await browser.newPage({ viewport: { width: 1440, height: 900 }, acceptDownloads: true });
  await page.route("**/*", route => route.request().url().startsWith(origin) ? route.continue() : route.abort());
  page.on("pageerror", error => errors.push(error.message));
  const shot = async name => { const bytes = await page.screenshot({ path: join(folder, name + ".png") }); screenshots.push({ name, hash: createHash("sha256").update(bytes).digest("hex") }); };
  const open = async (scene, theme = "light") => { await page.goto(origin + "/fixture?scene=" + scene + "&theme=" + theme); await page.getByLabel("完整业务流程报告正文").waitFor(); };
  for (const theme of ["light", "dark"]) {
    for (const width of [1440, 1100, 390]) {
      await page.setViewportSize({ width, height: 900 }); await open("low", theme);
      check(theme + width + "低分仍有九章完整正文和下载", (await page.getByLabel("完整业务流程报告正文").innerText()).match(/## /g).length === 9 && await page.getByRole("button", { name: "下载报告" }).count() === 1);
      check(theme + width + "弹窗内容未横向越界", await page.locator(".modal-body").evaluate(element => element.scrollWidth <= element.clientWidth + 1));
      await shot(theme + "-" + width);
    }
  }
  await page.setViewportSize({ width: 1440, height: 900 });
  for (const scene of ["score-failed", "pending", "unavailable"]) { await open(scene); check(scene + "报告不受遮挡", await page.getByLabel("完整业务流程报告正文").count() === 1); await shot(scene); }
  await open("history"); await page.getByLabel("报告尝试").selectOption("1");
  check("历史报告仍可读且不冒用v3分数", (await page.getByLabel("完整业务流程报告正文").innerText()).includes("本版：v1") && !(await page.locator(".orch230-report").innerText()).includes("18 / 100"));
  await shot("history-v1");
  const download = page.waitForEvent("download"); await page.getByRole("button", { name: "下载报告" }).click();
  check("下载核对选中历史版本", (await download).suggestedFilename().includes("v1") && await page.evaluate(() => window.CR230.calls.at(-1).args.nodeRunId === "report-1"));
  await open("save-failed");
  check("文件失败不伪下载", await page.getByRole("button", { name: "下载报告" }).count() === 0);
  await page.getByRole("button", { name: "重试保存报告" }).click();
  check("保存中禁重复且正文保留", await page.getByRole("button", { name: "正在保存…" }).isDisabled() && (await page.getByLabel("完整业务流程报告正文").innerText()).length > 1000);
  await page.evaluate(() => window.CR230.refresh());
  check("父视图刷新不清除保存中状态", await page.getByRole("button", { name: "正在保存…" }).isDisabled());
  await page.getByRole("alert").waitFor(); await shot("save-failed");
  await page.getByRole("button", { name: "重试保存报告" }).click(); await page.getByRole("button", { name: "下载报告" }).waitFor();
  check("保存重试只调用保存不重跑分析", await page.evaluate(() => window.CR230.calls.length === 2 && window.CR230.calls.every(call => call.command === "orchestration_assessment_report" && call.args.save)));
  await shot("save-recovered");
  await open("low"); const scroll = page.locator(".modal-body"); await page.waitForTimeout(850);
  check("静止滑块透明", await scroll.evaluate(element => getComputedStyle(element, "::-webkit-scrollbar-thumb").backgroundColor === "rgba(0, 0, 0, 0)"));
  await scroll.hover(); await page.waitForTimeout(80); check("悬停不唤醒", await scroll.evaluate(element => !element.classList.contains("scrollbar-active")));
  await page.getByLabel("完整业务流程报告正文").evaluate(element => { const range = document.createRange(); range.selectNodeContents(element); const selection = window.getSelection(); selection.removeAllRanges(); selection.addRange(range); });
  const selectedText = await page.evaluate(() => window.getSelection().toString());
  const width = await scroll.evaluate(element => element.clientWidth); await scroll.evaluate(element => { element.scrollTop = 180; }); await page.waitForTimeout(100); await shot("scroll-active");
  check("实际滚动滑块显示", await scroll.evaluate(element => element.scrollTop > 0 && getComputedStyle(element, "::-webkit-scrollbar-thumb").backgroundColor !== "rgba(0, 0, 0, 0)"));
  await scroll.evaluate(element => { element.scrollTop = 300; }); await page.waitForTimeout(450); check("连续滚动保持显示", await scroll.evaluate(element => element.classList.contains("scrollbar-active")));
  await page.waitForTimeout(400); await shot("scroll-idle");
  check("停止700ms隐藏且正文宽度保持", await scroll.evaluate((element, width) => !element.classList.contains("scrollbar-active") && element.clientWidth === width && getComputedStyle(element, "::-webkit-scrollbar-thumb").backgroundColor === "rgba(0, 0, 0, 0)", width));
  check("报告文本选区保持", await page.evaluate(text => window.getSelection().toString() === text, selectedText));
  check("滚动目标隔离不唤醒父层", await page.locator("dialog").evaluate(element => !element.classList.contains("scrollbar-active")));
  await open("low", "dark"); await page.locator(".modal-body").evaluate(element => { element.scrollTop = 240; }); await page.waitForTimeout(100); await shot("dark-scroll-active");
  check("深色实际滚动滑块显示", await page.locator(".modal-body").evaluate(element => element.scrollTop > 0 && getComputedStyle(element, "::-webkit-scrollbar-thumb").backgroundColor !== "rgba(0, 0, 0, 0)"));
  await page.waitForTimeout(800); await shot("dark-scroll-idle");
  check("深色停止隐藏", await page.locator(".modal-body").evaluate(element => getComputedStyle(element, "::-webkit-scrollbar-thumb").backgroundColor === "rgba(0, 0, 0, 0)"));
  check("无页面异常", errors.length === 0);
} finally {
  await browser?.close(); await new Promise(resolve => server.close(resolve));
  await writeFile(resolve("docs/Test/cr230-software-results.json"), JSON.stringify({ time: new Date().toISOString(), checks, errors, screenshots }, null, 2));
}
console.log("TOTAL " + checks.length + " passed");
