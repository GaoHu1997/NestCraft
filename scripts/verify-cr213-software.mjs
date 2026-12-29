import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { readFile, writeFile, mkdir } from "node:fs/promises";
import { createServer } from "node:http";
import { extname, join, resolve, sep } from "node:path";
import { build } from "esbuild";
import { chromium } from "file:///C:/Users/gaohu/AppData/Local/npm-cache/_npx/e41f203b7505f1fb/node_modules/playwright/index.mjs";

const root = resolve(import.meta.dirname, ".."), output = join(root, "docs/Test/screenshots/cr213-software");
const checks = [], errors = [], calls = [];
const check = (name, cond, detail = "") => { assert.ok(cond, `${name} ${detail}`); checks.push(name); console.log("通过：" + name); };
await mkdir(output, { recursive: true });
const bundle = await build({ absWorkingDir: root, entryPoints: ["scripts/cr143-panel-harness.tsx"], bundle: true, format: "esm", jsx: "automatic", platform: "browser", outdir: "docs/tmp/cr213-software-bundle", write: false, alias: { "@": join(root, "src") }, logLevel: "error" });
const bundled = new Map(bundle.outputFiles.map(file => ["/" + file.path.split(/[\\/]/).at(-1), file.contents]));
const html = await readFile(join(root, "scripts/cr143-panel-harness.html"));
const server = createServer(async (request, response) => {
  try {
    const path = decodeURIComponent(new URL(request.url, "http://localhost").pathname);
    const resolved = resolve(root, "." + path);
    const data = path === "/fixture.html" ? html : bundled.get(path) ?? (resolved.startsWith(root + sep) ? await readFile(resolved) : null);
    if (!data) { response.writeHead(404).end(); return; }
    response.writeHead(200, { "Content-Type": ({ ".html": "text/html; charset=utf-8", ".css": "text/css; charset=utf-8", ".js": "text/javascript; charset=utf-8", ".svg": "image/svg+xml", ".png": "image/png" })[extname(path)] ?? "application/octet-stream" }).end(data);
  } catch { response.writeHead(404).end(); }
});
await new Promise(resolve => server.listen(0, "127.0.0.1", resolve));
const origin = `http://127.0.0.1:${server.address().port}`;
let browser;
const shot = async (page, name) => { const image = await page.screenshot({ path: join(output, name + ".png") }); return { name, sha256: createHash("sha256").update(image).digest("hex") }; };
try {
  browser = await chromium.launch({ channel: "msedge", headless: true, ignoreDefaultArgs: ["--hide-scrollbars"], args: ["--no-proxy-server", "--disable-background-networking"] });
  const context = await browser.newContext({ viewport: { width: 1440, height: 900 }, timezoneId: "Asia/Shanghai", locale: "zh-CN", deviceScaleFactor: 1 });
  await context.route("**/*", route => route.request().url().startsWith(origin + "/") ? route.continue() : route.abort());
  await context.grantPermissions(["clipboard-read", "clipboard-write"], { origin }).catch(() => undefined);
  const page = await context.newPage(); page.on("pageerror", error => errors.push(error.message)); page.setDefaultTimeout(8000);
  await page.goto(`${origin}/docs/UI/orchestration-cr143/index.html?fresh=1`);
  const tasks = await page.evaluate(() => window.CR143.getState().tasks);
  await page.addInitScript(tasks => { window.__CR143_DESIGN_TASKS__ = tasks; }, tasks);
  const open = async (extra = "") => { await page.goto(`${origin}/fixture.html?cr213=1&scene=edit&theme=light${extra}`); await page.locator(".orch143-title").waitFor(); };
  const apiCalls = async () => page.evaluate(() => window.CR143Panel.calls.map(call => ({ command: call.command, args: call.args })));
  const modalButton = name => page.locator(".modal button").filter({ hasText: name }).last();

  await open();
  await shot(page, "01-tasks-light");
  check("rail 仅两项", (await page.locator(".orch213-rail button").allTextContents()).map(text => text.replace(/[^一-龥]/g, "")).join("|") === "编排|模板");
  check("顶部无复制任务按钮", await page.locator('.orch143-title-row button[title="复制任务编码"]').count() === 0);

  await page.locator(".orch143-sidebar button").filter({ hasText: "新建" }).click();
  const templateSelect = page.locator("#orch143-template");
  check("新建默认无模板", (await templateSelect.inputValue()) === "");
  const optionText = await templateSelect.locator("option").allTextContents();
  check("下拉含内置/项目/全局分组", optionText.includes("无模板") && optionText.includes("正向") && optionText.includes("需求交付七步") && optionText.includes("跨项目接入检查"), optionText.join(","));
  check("下拉无卡片选项", await page.locator(".orch143-templates").count() === 0);
  await shot(page, "02-new-modal-default");
  await page.locator("#orch143-new-name").fill("默认空白任务");
  await modalButton("创建流程").click();
  await page.locator(".modal").waitFor({ state: "hidden" });
  const afterBlank = await apiCalls();
  const blankSave = afterBlank.filter(call => call.command === "orchestration_flow_save").at(-1);
  check("无模板创建为空白起点", blankSave?.args?.input?.definition?.nodes?.length === 2);
  await page.locator(".orch143-sidebar button").filter({ hasText: "新建" }).click();
  check("再次新建仍默认无模板", (await page.locator("#orch143-template").inputValue()) === "");
  await modalButton("取消").click();

  // 模板管理：列表、编辑、新建、删除、阻止删除。
  await page.locator(".orch213-rail button").filter({ hasText: "模板" }).click();
  await page.locator(".orch213-templates").waitFor();
  check("模板管理分组", (await page.locator(".orch213-tpl-group h2").allTextContents()).join("|") === "项目模板|全局模板|内置起点");
  check("项目/全局模板列表可见", (await page.locator(".orch213-templates").innerText()).includes("需求交付七步") && (await page.locator(".orch213-templates").innerText()).includes("跨项目接入检查"));
  await shot(page, "03-templates-light");
  await page.locator(".orch213-templates button").filter({ hasText: "新建模板" }).click();
  await page.locator("#orch213-tpl-name").fill("验证模板");
  await modalButton("保存模板").click();
  await page.locator(".modal").waitFor({ state: "hidden" });
  check("新建模板出现", (await page.locator(".orch213-templates").innerText()).includes("验证模板"));
  const createdRow = page.locator(".orch213-tpl-line").filter({ hasText: "验证模板" });
  await createdRow.locator("button").filter({ hasText: "编辑" }).click();
  await page.locator("#orch213-tpl-name").fill("验证模板（改）");
  await modalButton("保存模板").click();
  await page.locator(".modal").waitFor({ state: "hidden" });
  check("编辑模板生效", (await page.locator(".orch213-templates").innerText()).includes("验证模板（改）"));
  await page.locator(".orch213-tpl-line").filter({ hasText: "验证模板（改）" }).locator("button").filter({ hasText: "删除" }).click();
  await modalButton("删除模板").click();
  await page.locator(".modal").waitFor({ state: "hidden" });
  check("删除模板生效", !(await page.locator(".orch213-templates").innerText()).includes("验证模板（改）"));

  // 从模板创建任务，并验证启用定时阻止删除模板。
  await page.locator(".orch213-rail button").filter({ hasText: "编排" }).click();
  await page.locator(".orch143-sidebar button").filter({ hasText: "新建" }).click();
  await page.locator("#orch143-template").selectOption("tpl-project-1");
  await page.locator("#orch143-new-name").fill("模板套用任务");
  await modalButton("创建流程").click();
  await page.locator(".modal").waitFor({ state: "hidden" });
  const templateFlow = (await page.evaluate(() => window.CR143Panel.flows())).find(flow => flow.name === "模板套用任务");
  check("从项目模板创建任务", templateFlow && templateFlow.definition.nodes.length === tasks[0].nodes.length);
  await page.evaluate(id => window.CR213Panel.setFlowEnabled(id, true), templateFlow.id);
  await page.locator(".orch213-rail button").filter({ hasText: "模板" }).click();
  await page.locator(".orch213-tpl-line").filter({ hasText: "需求交付七步" }).locator("button").filter({ hasText: "删除" }).click();
  await modalButton("删除模板").click();
  check("启用定时任务阻止删除模板", (await page.locator(".modal").innerText()).includes("正在运行或已启用定时"));
  await modalButton("取消").click();
  await page.evaluate(id => window.CR213Panel.setFlowEnabled(id, false), templateFlow.id);

  // 任务行菜单四项。
  await page.locator(".orch213-rail button").filter({ hasText: "编排" }).click();
  const targetRow = page.locator(".orch213-task-row").filter({ hasText: "现有项目需求整理" });
  await targetRow.locator(".orch213-task-more").click();
  const menuText = await page.locator(".orch213-row-menu").innerText();
  check("任务行菜单四项", ["复制任务 ID", "复制任务", "创建为模板", "删除任务"].every(text => menuText.includes(text)), menuText);
  await shot(page, "04-task-menu");
  const targetFlowId = (await page.evaluate(() => window.CR143Panel.flows())).find(flow => flow.name === "现有项目需求整理").id;
  await page.locator(".orch213-row-menu button").filter({ hasText: "复制任务 ID" }).click();
  await page.waitForTimeout(120);
  const clipboardText = await page.evaluate(() => navigator.clipboard?.readText?.().catch(() => "") ?? "");
  const bodyText = await page.locator("body").innerText();
  check("复制任务 ID 反馈", clipboardText === targetFlowId || bodyText.includes("已复制任务 ID"), JSON.stringify({ clipboardText, tail: bodyText.slice(-200) }));
  await page.getByRole("button", { name: "任务操作：现有项目需求整理", exact: true }).click();
  await page.getByRole("menuitem", { name: "复制任务", exact: true }).click();
  await page.waitForFunction(() => document.querySelector(".orch143-title")?.value === "现有项目需求整理 副本");
  check("复制任务生成独立副本", (await page.locator(".orch213-task-row").filter({ hasText: "现有项目需求整理 副本" }).count()) === 1);
  await page.getByRole("button", { name: "任务操作：现有项目需求整理", exact: true }).click();
  await page.locator(".orch213-row-menu button").filter({ hasText: "创建为模板" }).click();
  await page.locator("#orch213-task-tpl-name").waitFor();
  check("从任务创建模板预填名称", (await page.locator("#orch213-task-tpl-name").inputValue()) === "现有项目需求整理 · 模板");
  await page.locator("#orch213-task-tpl-name").fill("任务派生模板");
  await modalButton("保存模板").click();
  await page.locator(".modal").waitFor({ state: "hidden" });
  check("任务派生模板已保存", (await page.evaluate(() => window.CR213Panel.templates())).some(item => item.name === "任务派生模板" && item.scope === "project"));
  await page.locator(".orch213-task-row").filter({ hasText: "每日资料整理" }).locator(".orch213-task-more").click();
  await page.locator(".orch213-row-menu button").filter({ hasText: "删除任务" }).click();
  check("删除任务需确认", (await page.locator(".modal").innerText()).includes("每日资料整理"));
  await modalButton("删除任务").click();
  await page.locator(".modal").waitFor({ state: "hidden" });
  check("删除任务从列表移除", (await page.locator(".orch213-task-row").filter({ hasText: "每日资料整理" }).count()) === 0);

  // AI 预览卡片：项目范围取消与确认保存。
  await page.goto(`${origin}/fixture.html?cr213=1&draft=1&theme=light`);
  await page.locator(".chat-template-draft").waitFor();
  check("AI 卡片显示项目预览与步骤", (await page.locator(".chat-template-draft").innerText()).includes("AI 交付模板") && (await page.locator(".chat-template-draft li").count()) === 4 && (await page.locator(".chat-template-draft").innerText()).includes("项目模板"));
  await shot(page, "05-ai-preview-project");
  await page.locator(".chat-template-draft button").filter({ hasText: "取消" }).click();
  check("AI 预览取消后消失且不保存", (await page.locator(".chat-template-draft").count()) === 0 && !(await apiCalls()).some(call => call.command === "orchestration_template_confirm_preview"));
  await page.goto(`${origin}/fixture.html?cr213=1&draft=1&theme=light`);
  await page.locator(".chat-template-draft button").filter({ hasText: "确认保存项目模板" }).click();
  await page.locator(".chat-template-saved").waitFor();
  check("AI 确认保存项目模板", (await page.locator(".chat-template-saved").innerText()).includes("项目模板") && (await apiCalls()).some(call => call.command === "orchestration_template_confirm_preview" && call.args.input.previewHash === "preview-hash-1"));
  const confirmCalls = (await apiCalls()).filter(call => call.command === "orchestration_template_confirm_preview");
  check("AI 确认不创建任务", !(await apiCalls()).some(call => call.command === "orchestration_flow_create_from_template" || call.command === "orchestration_flow_save") && confirmCalls.length === 1);
  await page.goto(`${origin}/fixture.html?cr213=1&draft=1&scope=global&theme=light`);
  await page.locator(".chat-template-draft").waitFor();
  check("AI 全局预览显示跨项目提示", (await page.locator(".chat-template-draft").innerText()).includes("全局模板") && (await page.locator(".chat-template-draft").innerText()).includes("其他项目"));
  await shot(page, "06-ai-preview-global");
  await page.locator(".chat-template-draft button").filter({ hasText: "确认保存全局模板" }).click();
  await page.locator(".chat-template-saved").waitFor();
  check("AI 确认保存全局模板", (await page.locator(".chat-template-saved").innerText()).includes("全局模板"));

  // 深色、宽度与滚动按需显隐（UI-SCROLL-001）。
  await page.setViewportSize({ width: 1440, height: 900 });
  await page.goto(`${origin}/fixture.html?cr213=1&scene=edit&theme=dark`);
  await page.locator(".orch143-title").waitFor();
  await page.locator(".orch213-rail button").filter({ hasText: "模板" }).click();
  await page.locator(".orch213-templates").waitFor();
  await shot(page, "07-templates-dark");
  check("深色模板管理可读", (await page.locator(".orch213-templates").innerText()).includes("全局模板"));
  await page.setViewportSize({ width: 390, height: 844 });
  await page.goto(`${origin}/fixture.html?cr213=1&scene=edit&theme=light`);
  await page.locator(".orch143-title").waitFor();
  await shot(page, "08-tasks-390");
  await page.locator(".orch213-rail button").filter({ hasText: "模板" }).click();
  await page.locator(".orch213-templates").waitFor();
  await shot(page, "09-templates-390");
  check("390 宽度模板管理可用", await page.locator(".orch213-templates button").filter({ hasText: "新建模板" }).isVisible());
  await page.setViewportSize({ width: 1100, height: 560 });
  await page.goto(`${origin}/fixture.html?cr213=1&scene=edit&theme=light`);
  await page.locator(".orch143-title").waitFor();
  await page.locator(".orch213-rail button").filter({ hasText: "模板" }).click();
  await page.locator(".orch213-templates").waitFor();
  const scrollTarget = page.locator(".orch213-templates");
  check("模板区可滚动", await scrollTarget.evaluate(el => el.scrollHeight > el.clientHeight));
  await scrollTarget.evaluate(el => { el.scrollTop = 0; });
  await page.waitForTimeout(800);
  check("滚动静止隐藏", !await scrollTarget.evaluate(el => el.classList.contains("scrollbar-active")));
  await scrollTarget.hover();
  await page.waitForTimeout(100);
  check("悬停不唤醒", !await scrollTarget.evaluate(el => el.classList.contains("scrollbar-active")));
  const widthBefore = await scrollTarget.evaluate(el => el.clientWidth);
  await scrollTarget.evaluate(el => { el.scrollTop += 120; });
  await page.waitForTimeout(100);
  check("实际滚动显示", await scrollTarget.evaluate(el => el.scrollTop > 0 && el.classList.contains("scrollbar-active")));
  await page.waitForTimeout(800);
  check("停止700ms隐藏且宽度不变", !await scrollTarget.evaluate(el => el.classList.contains("scrollbar-active")) && (await scrollTarget.evaluate(el => el.clientWidth)) === widthBefore);
  await shot(page, "10-templates-1100-scroll-idle");

  check("无页面异常", errors.length === 0, JSON.stringify(errors));
  await writeFile(join(root, "docs/Test/cr213-software-results.json"), JSON.stringify({ checks, errors, screenshots: ["01-tasks-light", "02-new-modal-default", "03-templates-light", "04-task-menu", "05-ai-preview-project", "06-ai-preview-global", "07-templates-dark", "08-tasks-390", "09-templates-390", "10-templates-1100-scroll-idle"], time: new Date().toISOString() }, null, 2));
  console.log(`\n检查通过：${checks.length}，失败：0，页面错误：${errors.length}`);
} finally {
  await browser?.close();
  server.close();
}
