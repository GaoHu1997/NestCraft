import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { readFile, writeFile, mkdir } from "node:fs/promises";
import { createServer } from "node:http";
import { extname, join, resolve, sep } from "node:path";
import { build } from "esbuild";
import { chromium } from "file:///C:/Users/gaohu/AppData/Local/npm-cache/_npx/e41f203b7505f1fb/node_modules/playwright/index.mjs";

/* CR-220 正式组件隔离验证：esbuild 真实组件 + IPC 替身（合成夹具）；不启动 Tauri/WebView2 或真实数据库。 */
const root = resolve(import.meta.dirname, ".."), output = join(root, "docs/Test/screenshots/cr220-software");
const checks = [], errors = [];
const check = (name, cond, detail = "") => { assert.ok(cond, `${name} ${detail}`); checks.push(name); console.log("通过：" + name); };
await mkdir(output, { recursive: true });
const bundle = await build({ absWorkingDir: root, entryPoints: ["scripts/cr143-panel-harness.tsx"], bundle: true, format: "esm", jsx: "automatic", platform: "browser", outdir: "docs/tmp/cr220-software-bundle", write: false, alias: { "@": join(root, "src") }, logLevel: "error" });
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
let browser;
const screenshots = [];
const shot = async (page, name) => { const data = await page.screenshot({ path: join(output, name + ".png") }); screenshots.push(name); return createHash("sha256").update(data).digest("hex"); };
try {
  browser = await chromium.launch({ channel: "msedge", headless: true, ignoreDefaultArgs: ["--hide-scrollbars"], args: ["--no-proxy-server", "--disable-background-networking"] });
  const context = await browser.newContext({ viewport: { width: 1440, height: 900 }, timezoneId: "Asia/Shanghai", locale: "zh-CN", deviceScaleFactor: 1 });
  await context.route("**/*", route => route.request().url().startsWith(origin + "/") ? route.continue() : route.abort());
  const page = await context.newPage(); page.on("pageerror", error => { errors.push(error.message); console.error("PAGEERROR", error.message); }); page.on("console", message => { if (message.type() === "error") { errors.push(message.text()); console.error("CONSOLE", message.text()); } }); page.setDefaultTimeout(8000);
  await page.goto(`${origin}/docs/UI/orchestration-cr143/index.html?fresh=1`);
  const designTasks = await page.evaluate(() => window.CR143.getState().tasks);
  await page.addInitScript(tasks => { window.__CR143_DESIGN_TASKS__ = tasks; }, designTasks);
  const apiCalls = async () => page.evaluate(() => window.CR143Panel.calls.map(call => ({ command: call.command, args: call.args })));
  const templatesState = async () => page.evaluate(() => window.CR213Panel.templates());
  const flowsState = async () => page.evaluate(() => window.CR143Panel.flows());
  const modalButton = name => page.locator(".modal button").filter({ hasText: name }).last();
  const open = async (extra = "", query = "cr213=1&cr214=1&runs=1&scene=edit&theme=light") => {
    await page.goto(`${origin}/fixture.html?${query}${extra}`);
    try { await page.locator(".orch143-title").waitFor(); } catch (error) { console.error("OPEN DEBUG", await page.content().catch(() => "")); throw error; }
    await page.waitForFunction(() => window.CR213Panel?.templates().some(template => template.id === "forward"));
    await page.waitForTimeout(180);
  };
  const openTemplates = async (extra = "", query = "cr213=1&cr214=1&runs=1&scene=edit&theme=light") => {
    await open(extra, query);
    await page.locator(".orch213-rail button").filter({ hasText: "模板" }).click();
    await page.locator('.orch213-tpl-line[data-template-id="forward"]').waitFor();
    await page.waitForTimeout(80);
  };
  const openTemplateMenu = async id => {
    const row = page.locator(`.orch213-tpl-line[data-template-id="${id}"]`);
    await row.hover(); await page.waitForTimeout(80);
    await row.locator(".orch220-tpl-more").click();
    await page.locator(".orch220-tpl-menu").waitFor();
  };
  const titleMetrics = () => page.evaluate(() => {
    const input = document.querySelector(".orch143-title"), badge = document.querySelector("[data-orch-status]");
    const r = input.getBoundingClientRect(), br = badge?.getBoundingClientRect();
    const canvas = document.createElement("canvas"), ctx = canvas.getContext("2d"), cs = getComputedStyle(input);
    ctx.font = `${cs.fontStyle} ${cs.fontWeight} ${cs.fontSize} ${cs.fontFamily}`;
    if ("letterSpacing" in ctx) ctx.letterSpacing = cs.letterSpacing;
    return { value: input.value, width: r.width, textWidth: ctx.measureText(input.value).width, gap: br ? br.left - r.right : null, badge: badge?.textContent || null, disabled: input.disabled, clipped: input.scrollWidth > input.clientWidth + 1 };
  });

  /* A. 任务行整行选中、⋯ 悬浮显示（AC01） */
  await open();
  check("A01 模板图标为线框 SVG（前层方框内嵌菱形 + 后层旋转方框）", await page.evaluate(() => {
    const svg = document.querySelector('.orch213-rail button[aria-current="true"] svg, .orch213-rail button:last-child svg');
    return !!svg && svg.classList.contains("cr220-tpl-icon") && svg.querySelectorAll("rect").length === 1 && svg.querySelectorAll("path").length === 2 && svg.querySelector("path").getAttribute("d")?.startsWith("M7.6 7.4") && !document.querySelector(".orch213-rail").innerText.includes("▤");
  }));
  await shot(page, "01-tasks-light");
  const rowSel = ".orch213-task-row.on";
  const rowBox0 = await page.locator(rowSel).boundingBox(), moreBox0 = await page.locator(`${rowSel} .orch213-task-more`).boundingBox();
  check("A02 选中底色覆盖整行且 ⋯ 位于行内", await page.evaluate(() => {
    const row = document.querySelector(".orch213-task-row.on"), task = row.querySelector(".orch143-task"), more = row.querySelector(".orch213-task-more");
    const r = row.getBoundingClientRect(), m = more.getBoundingClientRect();
    return getComputedStyle(row).backgroundColor !== "rgba(0, 0, 0, 0)" && getComputedStyle(task).backgroundColor === "rgba(0, 0, 0, 0)" && m.right <= r.right - 2 && m.left >= r.left;
  }), JSON.stringify({ rowBox0, moreBox0 }));
  check("A03 选中行 ⋯ 默认隐藏", await page.locator(`${rowSel} .orch213-task-more`).evaluate(el => getComputedStyle(el).opacity) === "0");
  await page.locator(rowSel).hover(); await page.waitForTimeout(150);
  check("A04 悬浮选中行后 ⋯ 显示且不改变行尺寸", await page.locator(`${rowSel} .orch213-task-more`).evaluate(el => getComputedStyle(el).opacity === "1") && await page.evaluate(() => true));
  const rowBox1 = await page.locator(rowSel).boundingBox();
  check("A05 悬浮前后行宽高不变", Math.abs(rowBox1.width - rowBox0.width) < 0.5 && Math.abs(rowBox1.height - rowBox0.height) < 0.5);
  await shot(page, "02-task-row-hover");
  await page.mouse.move(900, 400); await page.waitForTimeout(150);
  check("A06 移出后 ⋯ 再次隐藏", await page.locator(`${rowSel} .orch213-task-more`).evaluate(el => getComputedStyle(el).opacity) === "0");
  await page.locator(`${rowSel} .orch213-task-more`).focus(); await page.waitForTimeout(80);
  check("A07 键盘聚焦时 ⋯ 可见", await page.locator(`${rowSel} .orch213-task-more`).evaluate(el => getComputedStyle(el).opacity) === "1");
  await page.locator(`${rowSel} .orch213-task-more`).click();
  const taskMenuText = await page.locator(".orch213-row-menu").innerText();
  check("A08 任务行菜单仍为四项且 ⋯ 展开保持显示", ["复制任务 ID", "复制任务", "创建为模板", "删除任务"].every(text => taskMenuText.includes(text)) && await page.locator(`${rowSel} .orch213-task-more`).getAttribute("aria-expanded") === "true" && await page.locator(`${rowSel} .orch213-task-more`).evaluate(el => getComputedStyle(el).opacity) === "1");
  check("A09 创建为模板复用模板图标", await page.locator('.orch213-row-menu [role="menuitem"]').filter({ hasText: "创建为模板" }).locator("svg.cr220-tpl-icon").count() === 1);
  await page.keyboard.press("Escape"); await page.waitForTimeout(80);
  check("A10 Escape 关闭任务菜单", await page.locator(".orch213-row-menu").count() === 0);

  /* B. 标题宽度自适应与状态标记 8px（AC04） */
  await open();
  const editTitle = await titleMetrics();
  check("B01 编辑态名称宽度随文本自适应（非固定占位）", editTitle.value === "预约主流程交付" && editTitle.width - editTitle.textWidth >= 2 && editTitle.width - editTitle.textWidth <= 14 && editTitle.width < 210 && !editTitle.disabled, JSON.stringify(editTitle));
  check("B02 编辑态状态标记紧随名称 8px", editTitle.badge === "运行中" && Math.abs(editTitle.gap - 8) <= 1.5, JSON.stringify(editTitle));
  await page.locator(".orch143-title").fill("验收"); await page.waitForTimeout(120);
  const shortTitle = await titleMetrics();
  check("B03 短名称宽度随文本缩短且标记仍紧邻", shortTitle.width < editTitle.width - 40 && shortTitle.width - shortTitle.textWidth <= 14 && Math.abs(shortTitle.gap - 8) <= 1.5, JSON.stringify(shortTitle));
  await page.locator(".orch143-title").fill("预约主流程交付与验收检查以及跨项目回归验证流程"); await page.waitForTimeout(120);
  const longTitle = await titleMetrics();
  check("B04 长名称限宽且标记仍紧邻、不挤压操作", longTitle.width <= 570.5 && Math.abs(longTitle.gap - 8) <= 1.5 && longTitle.width > shortTitle.width, JSON.stringify(longTitle));
  await shot(page, "03-title-long");

  /* C. 运行记录列表、详情、返回与旧下拉移除（AC02/AC03） */
  await open();
  await page.locator(".orch143-views button").filter({ hasText: "运行记录" }).click();
  await page.locator(".cr220-run-list-view").waitFor(); await page.waitForTimeout(120);
  const runRows = await page.evaluate(() => [...document.querySelectorAll(".cr220-run-line[data-run-id]")].map(el => ({ id: el.dataset.runId, status: el.dataset.runStatus, text: el.innerText })));
  check("C01 运行记录默认显示全部历史列表且倒序", runRows.length === 6 && runRows.map(row => row.id).join("|") === "run-latest|run-failed|run-success|run-cancelled|run-success-older|run-failed-older", runRows.map(row => row.id).join("|"));
  const runHeads = await page.locator(".cr220-run-line.head [role='columnheader']").allTextContents();
  check("C02 运行列表列头完整", JSON.stringify(runHeads) === JSON.stringify(["运行", "状态", "开始时间", "耗时", "节点进度", "操作"]), JSON.stringify(runHeads));
  check("C03 列表字段含运行序号/状态/进度/详情", runRows[0].text.includes("运行 6") && runRows[0].text.includes("运行中") && runRows[0].text.includes("进行中") && runRows[0].text.includes("2 / ") && runRows[0].text.includes("节点") && runRows[0].text.includes("详情") && runRows[0].text.includes("v2 · 手动触发"));
  check("C04 历史状态与触发方式可区分", runRows[1].status === "failed" && runRows[1].text.includes("失败") && runRows[1].text.includes("1 分 0 秒") && runRows[2].status === "succeeded" && runRows[2].text.includes("定时触发") && runRows[3].status === "cancelled" && runRows[3].text.includes("已取消") && runRows[4].status === "succeeded");
  check("C05 任务页移除旧运行记录下拉", await page.getByLabel("选择运行记录").count() === 0);
  const listTitle = await titleMetrics();
  check("C06 运行列表态名称/标记间距一致", Math.abs(listTitle.width - editTitle.width) <= 1 && Math.abs(listTitle.gap - 8) <= 1.5 && listTitle.badge === "运行中" && !listTitle.disabled, JSON.stringify(listTitle));
  await shot(page, "04-run-list");
  await page.locator('[data-run-detail="run-failed"]').click();
  await page.locator(".cr220-run-crumb").waitFor(); await page.locator(".orch-flow-node").first().waitFor(); await page.waitForTimeout(120);
  check("C07 点击详情进入既有运行流程图页", await page.locator(".cr220-run-list").count() === 0 && await page.locator(".orch-flow-node").count() >= 3);
  check("C08 运行详情展示节点到达位置与失败操作", await page.locator('.orch-flow-node[data-st="failed"]').count() === 1 && await page.locator('.orch-flow-node[data-st="skipped"]').count() >= 1 && (await page.locator(".cr143-run-root").innerText()).includes("从失败节点续跑") && (await page.locator(".cr143-run-root").innerText()).includes("重新运行"));
  const crumb = await page.locator(".cr220-run-crumb").innerText();
  check("C09 详情提供返回入口与运行序号", crumb.includes("返回运行记录") && crumb.includes("运行 5") && await page.locator(".cr220-run-back").count() === 1, crumb);
  const detailTitle = await titleMetrics();
  check("C10 详情态名称宽度与标记一致且只读", Math.abs(detailTitle.width - editTitle.width) <= 1 && Math.abs(detailTitle.gap - 8) <= 1.5 && detailTitle.badge === "失败" && detailTitle.disabled === true, JSON.stringify(detailTitle));
  await shot(page, "05-run-detail-failed");
  await page.locator(".cr220-run-back").click();
  await page.locator(".cr220-run-list-view").waitFor(); await page.waitForTimeout(100);
  check("C11 返回后恢复运行记录列表", await page.locator(".cr220-run-line[data-run-id]").count() === 6);
  await page.locator('[data-run-detail="run-latest"]').click();
  await page.locator(".orch-flow-node").first().waitFor(); await page.waitForTimeout(100);
  check("C12 运行中详情展示运行中节点与停止操作", await page.locator('.orch-flow-node[data-st="running"]').count() === 1 && (await page.locator(".orch143-primary").innerText()).includes("停止"));
  await shot(page, "06-run-detail-running");
  await page.locator(".cr220-run-back").click(); await page.waitForTimeout(100);
  await page.locator(".orch143-views button").filter({ hasText: "流程" }).click(); await page.waitForTimeout(100);
  check("C13 切回流程视图", await page.locator(".orch-flow-node").count() >= 3 && await page.locator(".cr220-run-list-view").count() === 0);
  await page.locator(".orch143-views button").filter({ hasText: "运行记录" }).click(); await page.locator(".cr220-run-list-view").waitFor();
  check("C14 再次点击运行记录标签仍先到列表", await page.locator(".cr220-run-line[data-run-id]").count() === 6);
  // 无运行记录的任务（第二个任务无 run fixture）
  await page.locator(".orch143-task").nth(1).click(); await page.waitForTimeout(150);
  await page.locator(".orch143-views button").filter({ hasText: "运行记录" }).click(); await page.waitForTimeout(120);
  check("C15 无运行记录保留空态", (await page.locator(".cr143-run-empty h2").innerText()) === "还没有运行记录");
  await shot(page, "07-run-list-empty");
  // 新建运行进入详情并排首位
  await page.locator(".orch143-task").nth(0).click(); await page.waitForTimeout(150);
  await page.locator(".orch143-views button").filter({ hasText: "运行记录" }).click(); await page.locator(".cr220-run-list-view").waitFor(); await page.waitForTimeout(100);
  await page.locator(".orch143-primary").click();
  await page.waitForFunction(() => document.querySelector(".cr220-run-crumb")?.textContent?.includes("运行 7"));
  check("C16 点击运行后新运行进入详情", await page.locator(".cr220-run-crumb").count() === 1 && (await page.locator(".cr220-run-crumb").innerText()).includes("运行 7"));
  await page.locator(".cr220-run-back").click(); await page.locator(".cr220-run-list-view").waitFor(); await page.waitForTimeout(100);
  const afterRun = await page.evaluate(() => [...document.querySelectorAll(".cr220-run-line[data-run-id]")].map(el => el.dataset.runId));
  check("C17 新运行排在列表首位且总数更新", afterRun.length === 7 && afterRun[0] === "fixture-run-7", JSON.stringify(afterRun));

  /* D. 模板管理单列表、四项悬浮操作与全局模板统一（AC05～AC09） */
  await openTemplates();
  await shot(page, "08-templates-light");
  check("D01 模板管理为单列表无分组无内置起点", await page.locator(".orch213-tpl-group").count() === 0 && await page.locator('[data-scope-group="builtin"]').count() === 0 && !(await page.locator(".orch213-templates").innerText()).includes("内置起点") && !(await page.locator(".orch213-templates").innerText()).includes("内置"));
  const tplHeads = await page.locator(".orch220-tpl-table .orch220-tpl-line.head [role='columnheader']").allTextContents();
  check("D02 模板列表四列", JSON.stringify(tplHeads) === JSON.stringify(["模板名称", "模板类型", "模板描述", "操作"]), JSON.stringify(tplHeads));
  const tplRows = async () => page.evaluate(() => [...document.querySelectorAll(".orch213-tpl-line[data-template-id]")].map(el => ({ id: el.dataset.templateId, scope: el.dataset.templateScope, name: el.querySelector(".orch220-tpl-name b").textContent.trim(), type: el.querySelector(".orch213-scope-tag").textContent.trim(), desc: el.querySelector(".orch220-tpl-desc").textContent.trim(), buttons: el.querySelectorAll("button").length, moreOpacity: getComputedStyle(el.querySelector(".orch220-tpl-more")).opacity })));
  let rows = await tplRows();
  check("D03 模板只有项目/全局两类且既有全局模板统一呈现", rows.length === 5 && rows.find(r => r.id === "tpl-project-1")?.type === "项目" && rows.find(r => r.id === "tpl-global-1")?.type === "全局" && ["forward", "reverse", "refactor-assessment"].every(id => rows.find(r => r.id === id)?.type === "全局"), JSON.stringify(rows));
  check("D04 每行仅一个 ⋯ 按钮且默认固定显示（CR-227 替代原悬浮显隐）", rows.every(row => row.buttons === 1 && row.moreOpacity === "1"));
  const tplRowBox = await page.locator('.orch213-tpl-line[data-template-id="forward"]').boundingBox();
  await page.locator('.orch213-tpl-line[data-template-id="forward"]').hover(); await page.waitForTimeout(120);
  rows = await tplRows();
  check("D05 悬浮行后 ⋯ 仍固定显示且行尺寸不变", rows.every(r => r.moreOpacity === "1"));
  const tplRowBox2 = await page.locator('.orch213-tpl-line[data-template-id="forward"]').boundingBox();
  check("D06 悬浮前后模板行宽高不变", Math.abs(tplRowBox2.height - tplRowBox.height) < 0.5 && Math.abs(tplRowBox2.width - tplRowBox.width) < 0.5);
  await shot(page, "09-templates-row-hover");
  await openTemplateMenu("forward");
  const menuLabels = (await page.locator(".orch220-tpl-menu [role='menuitem']").allTextContents()).map(text => text.replace(/[^\u4e00-\u9fa5]/g, ""));
  check("D07 模板操作菜单四项", JSON.stringify(menuLabels) === JSON.stringify(["查看模板", "编辑模板", "复制模板", "删除模板"]), JSON.stringify(menuLabels));
  check("D08 删除为危险项且展开保持显示", await page.locator(".orch220-tpl-menu .danger").count() === 1 && await page.locator('.orch213-tpl-line[data-template-id="forward"] .orch220-tpl-more').getAttribute("aria-expanded") === "true" && await page.locator('.orch213-tpl-line[data-template-id="forward"] .orch220-tpl-more').evaluate(el => getComputedStyle(el).opacity) === "1");
  await shot(page, "10-template-menu");
  await page.keyboard.press("Escape"); await page.waitForTimeout(80);
  check("D09 Escape 关闭模板菜单并回焦", await page.locator(".orch220-tpl-menu").count() === 0 && await page.locator('.orch213-tpl-line[data-template-id="forward"] .orch220-tpl-more').getAttribute("aria-expanded") === "false" && await page.evaluate(() => document.activeElement?.matches('[data-template-menu="forward"]')));
  await openTemplateMenu("refactor-assessment");
  await page.locator(".orch220-tpl-menu [role='menuitem']").filter({ hasText: "查看模板" }).click();
  await page.locator(".orch220-tpl-view").waitFor(); await page.waitForTimeout(80);
  const viewText = await page.locator(".modal").innerText();
  check("D10 查看模板只读详情与流程步骤", (await page.locator(".modal h2").innerText()) === "查看模板" && await page.locator(".modal input,.modal textarea,.modal select").count() === 0 && viewText.includes("重构前重大问题分析") && viewText.includes("全局模板") && viewText.includes("重构前分析") && viewText.includes("流程步骤（只读）") && await page.locator(".orch220-tpl-steps li").count() === 9);
  await shot(page, "11-template-view");
  const beforeView = await templatesState();
  await page.locator(".modal button").filter({ hasText: "关闭" }).click(); await page.locator(".modal").waitFor({ state: "hidden" });
  check("D11 查看模板不修改模板与任务", JSON.stringify(await templatesState()) === JSON.stringify(beforeView));
  await openTemplateMenu("forward");
  await page.locator(".orch220-tpl-menu [role='menuitem']").filter({ hasText: "编辑模板" }).click();
  await page.locator(".orch213-template-dialog").waitFor();
  check("D12 编辑模板弹窗范围锁定", (await page.locator(".modal h2").innerText()) === "编辑模板" && await page.locator("#orch213-tpl-name").inputValue() === "正向开发" && await page.locator('.modal input[name="orch213-tpl-scope"]').count() === 0 && (await page.locator(".modal").innerText()).includes("适用范围：全局模板"));
  await shot(page, "12-template-edit");
  await page.locator("#orch213-tpl-name").fill("正向开发（已更新）");
  await modalButton("保存模板").click(); await page.locator(".modal").waitFor({ state: "hidden" }); await page.waitForTimeout(100);
  rows = await tplRows();
  check("D13 编辑全局模板生效且类型保持全局", rows.find(r => r.id === "forward")?.name === "正向开发（已更新）" && rows.find(r => r.id === "forward")?.type === "全局" && (await flowsState()).length === 3);
  const tasksBeforeCopy = (await flowsState()).length;
  await openTemplateMenu("reverse");
  await page.locator(".orch220-tpl-menu [role='menuitem']").filter({ hasText: "复制模板" }).click();
  await page.locator(".orch213-template-dialog").waitFor(); await page.waitForTimeout(80);
  check("D14 复制模板打开预填副本弹窗", (await page.locator(".modal h2").innerText()) === "复制模板" && await page.locator("#orch213-tpl-name").inputValue() === "逆向整理 · 副本" && await page.locator("#orch213-tpl-desc").inputValue() === "从现有代码梳理业务需求与设计：六步取证、双向评审。" && await page.locator('.modal input[name="orch213-tpl-scope"][value="project"]').isChecked() && (await page.locator(".modal").innerText()).includes("原模板保持不变"));
  await shot(page, "13-template-copy");
  await modalButton("保存副本").click(); await page.locator(".modal").waitFor({ state: "hidden" }); await page.waitForTimeout(100);
  rows = await tplRows();
  const copied = rows.find(r => r.name === "逆向整理 · 副本");
  check("D15 复制生成独立项目副本且原模板与任务不变", rows.length === 6 && copied?.type === "项目" && rows.find(r => r.id === "reverse")?.name === "逆向整理" && (await flowsState()).length === tasksBeforeCopy);
  const beforeCancel = await templatesState();
  await openTemplateMenu("tpl-project-1");
  await page.locator(".orch220-tpl-menu [role='menuitem']").filter({ hasText: "复制模板" }).click();
  await page.locator(".orch213-template-dialog").waitFor();
  await page.locator(".modal button").filter({ hasText: "取消" }).click(); await page.locator(".modal").waitFor({ state: "hidden" });
  check("D16 取消复制不产生副本", JSON.stringify(await templatesState()) === JSON.stringify(beforeCancel));
  await page.locator(".orch213-templates button").filter({ hasText: "新建模板" }).click();
  await page.locator("#orch213-tpl-name").fill("验证模板");
  await modalButton("保存模板").click(); await page.locator(".modal").waitFor({ state: "hidden" }); await page.waitForTimeout(100);
  check("D17 新建模板继续可用", (await tplRows()).some(row => row.name === "验证模板" && row.type === "项目"));
  const tasksBeforeDelete = (await flowsState()).length;
  await openTemplateMenu("refactor-assessment");
  await page.locator(".orch220-tpl-menu [role='menuitem']").filter({ hasText: "删除模板" }).click();
  await page.locator(".orch213-template-dialog").waitFor();
  const deleteText = await page.locator(".modal").innerText();
  check("D18 删除模板二次确认与影响说明", deleteText.includes("删除全局模板") && deleteText.includes("其他项目") && deleteText.includes("已创建的任务") , deleteText);
  await shot(page, "14-template-delete-confirm");
  await modalButton("删除模板").click(); await page.locator(".modal").waitFor({ state: "hidden" }); await page.waitForTimeout(100);
  rows = await tplRows();
  check("D19 删除全局模板生效且不影响任务", !rows.some(r => r.id === "refactor-assessment") && (await flowsState()).length === tasksBeforeDelete);
  await page.locator(".orch213-rail button").filter({ hasText: "编排" }).click();
  await page.locator(".orch143-sidebar button").filter({ hasText: "新建" }).click();
  await page.locator("#orch143-new-name").fill("运行中模板任务");
  await page.locator("#orch143-template").selectOption("tpl-project-1");
  await modalButton("创建流程").click(); await page.locator(".modal").waitFor({ state: "hidden" }); await page.waitForTimeout(100);
  const templateFlow = (await flowsState()).find(flow => flow.name === "运行中模板任务");
  check("D20 从模板创建任务保留来源", !!templateFlow && templateFlow.templateId === "tpl-project-1");
  await page.evaluate(id => window.CR213Panel.setFlowEnabled(id, true), templateFlow.id);
  await page.locator(".orch213-rail button").filter({ hasText: "模板" }).click(); await page.waitForTimeout(80);
  await openTemplateMenu("tpl-project-1");
  await page.locator(".orch220-tpl-menu [role='menuitem']").filter({ hasText: "删除模板" }).click(); await page.locator(".orch213-template-dialog").waitFor();
  await modalButton("删除模板").click(); await page.waitForTimeout(120);
  check("D21 启用定时任务阻止删除模板", (await page.locator(".modal").innerText()).includes("正在运行或已启用定时"), await page.locator(".modal").innerText());
  await modalButton("取消").click(); await page.locator(".modal").waitFor({ state: "hidden" });
  // 新建任务下拉与既有全局模板归组
  await open();
  await page.locator(".orch143-sidebar button").filter({ hasText: "新建" }).click();
  await page.locator("#orch143-template").waitFor(); await page.waitForTimeout(80);
  const groups = await page.evaluate(() => [...document.querySelectorAll("#orch143-template optgroup")].map(group => ({ label: group.label, values: [...group.children].map(option => option.value), texts: [...group.children].map(option => option.textContent) })));
  check("D22 新建下拉默认无模板且仅项目/全局两组", (await page.locator("#orch143-template").inputValue()) === "" && groups.length === 2 && groups[0].label === "项目模板 · 预约服务" && groups[1].label === "全局模板" && !(await page.locator("#orch143-template").innerText()).includes("内置起点"), JSON.stringify(groups));
  check("D23 既有全局模板在全局分组且可选", ["forward", "reverse", "refactor-assessment"].every(id => groups[1].values.includes(id)) && groups[1].texts.includes("正向开发") && groups[1].texts.includes("逆向整理") && groups[1].texts.includes("重构前重大问题分析") && groups[1].values.includes("tpl-global-1"));
  await page.locator("#orch143-template").selectOption("refactor-assessment");
  check("D24 选择既有全局重构模板保留说明", (await page.locator("#orch143-template-desc").innerText()).includes("全局模板") && (await page.locator("#orch143-template-desc").innerText()).includes("只读"));
  await shot(page, "15-new-task-dropdown");
  await page.locator("#orch143-new-name").fill("重构任务");
  await modalButton("创建流程").click(); await page.locator(".modal").waitFor({ state: "hidden" }); await page.waitForTimeout(120);
  const createdRefactor = (await flowsState()).find(flow => flow.name === "重构任务");
  check("D25 从既有全局重构模板创建任务保持九节点与只读配置", !!createdRefactor && createdRefactor.definition.nodes.length === 9 && createdRefactor.definition.nodes.find(node => node.type === "start")?.config.templateRef === "refactor-assessment" && createdRefactor.definition.nodes.filter(node => ["exec", "review"].includes(node.type)).every(node => node.config.permission === "plan"), JSON.stringify(createdRefactor?.definition?.nodes?.length));

  /* E. UI-SCROLL-001 动态三态（运行列表 / 模板列表） */
  await page.setViewportSize({ width: 1100, height: 560 });
  await open();
  await page.locator(".orch143-views button").filter({ hasText: "运行记录" }).click(); await page.locator(".cr220-run-list-view").waitFor(); await page.waitForTimeout(760);
  const runScroll = page.locator(".cr220-run-list-view");
  check("E01 运行列表区域可滚动", await runScroll.evaluate(el => el.scrollHeight > el.clientHeight));
  check("E02 运行列表初始隐藏滚动条", !(await runScroll.evaluate(el => el.classList.contains("scrollbar-active"))));
  await runScroll.hover(); await page.waitForTimeout(120);
  check("E03 运行列表悬停不唤醒", !(await runScroll.evaluate(el => el.classList.contains("scrollbar-active"))));
  const runWidthBefore = await runScroll.evaluate(el => ({ cw: el.clientWidth, sw: el.scrollWidth }));
  await runScroll.evaluate(el => { el.scrollTop += 120; }); await page.waitForTimeout(100);
  check("E04 运行列表实际滚动显示滚动条", await runScroll.evaluate(el => el.classList.contains("scrollbar-active")));
  check("E05 嵌套任务列表不联动唤醒", !(await page.locator(".orch143-list").evaluate(el => el.classList.contains("scrollbar-active"))));
  await shot(page, "16-scroll-run-list-active");
  await page.waitForTimeout(380); await runScroll.evaluate(el => { el.scrollTop += 30; }); await page.waitForTimeout(380);
  check("E06 运行列表连续滚动续时", await runScroll.evaluate(el => el.classList.contains("scrollbar-active")));
  await page.waitForTimeout(420);
  check("E07 运行列表停止700ms后隐藏且宽度不变", !(await runScroll.evaluate(el => el.classList.contains("scrollbar-active"))) && await runScroll.evaluate((el, value) => el.clientWidth === value.cw && el.scrollWidth === value.sw, runWidthBefore));
  await shot(page, "17-scroll-run-list-idle");
  await page.setViewportSize({ width: 1100, height: 420 });
  await openTemplates();
  const tplScroll = page.locator(".orch213-templates");
  check("E08 模板列表区域可滚动", await tplScroll.evaluate(el => el.scrollHeight > el.clientHeight));
  await page.waitForTimeout(760);
  check("E09 模板列表初始隐藏滚动条", !(await tplScroll.evaluate(el => el.classList.contains("scrollbar-active"))));
  await tplScroll.hover(); await page.waitForTimeout(120);
  check("E10 模板列表悬停不唤醒", !(await tplScroll.evaluate(el => el.classList.contains("scrollbar-active"))));
  const tplWidthBefore = await tplScroll.evaluate(el => ({ cw: el.clientWidth, sw: el.scrollWidth }));
  await tplScroll.evaluate(el => { el.scrollTop += 100; }); await page.waitForTimeout(100);
  check("E11 模板列表实际滚动显示滚动条", await tplScroll.evaluate(el => el.classList.contains("scrollbar-active")));
  await shot(page, "18-scroll-templates-active");
  await page.waitForTimeout(820);
  check("E12 模板列表停止700ms后隐藏且宽度不变", !(await tplScroll.evaluate(el => el.classList.contains("scrollbar-active"))) && await tplScroll.evaluate((el, value) => el.clientWidth === value.cw && el.scrollWidth === value.sw, tplWidthBefore));
  await shot(page, "19-scroll-templates-idle");

  /* F. 深色 / 1100 / 390 视口与横向溢出 */
  await page.setViewportSize({ width: 1440, height: 900 });
  await open("", "cr213=1&cr214=1&runs=1&scene=edit&theme=dark"); await shot(page, "20-tasks-dark");
  await page.locator(".orch143-views button").filter({ hasText: "运行记录" }).click(); await page.locator(".cr220-run-list-view").waitFor(); await shot(page, "21-run-list-dark");
  await page.locator(".orch213-rail button").filter({ hasText: "模板" }).click(); await page.locator('.orch213-tpl-line[data-template-id="forward"]').waitFor(); await shot(page, "22-templates-dark");
  await page.setViewportSize({ width: 1100, height: 700 });
  await open(); check("F01 1100 任务页无横向溢出", await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth + 1)); await shot(page, "23-tasks-1100");
  await page.locator(".orch143-views button").filter({ hasText: "运行记录" }).click(); await page.locator(".cr220-run-list-view").waitFor();
  check("F02 1100 运行列表无横向溢出", await page.evaluate(() => { const el = document.querySelector(".cr220-run-list-view"); return el.scrollWidth <= el.clientWidth + 1 && document.documentElement.scrollWidth <= innerWidth + 1; }));
  await shot(page, "24-run-list-1100");
  await page.locator(".orch213-rail button").filter({ hasText: "模板" }).click(); await page.locator('.orch213-tpl-line[data-template-id="forward"]').waitFor();
  check("F03 1100 模板列表无横向溢出", await page.evaluate(() => { const el = document.querySelector(".orch213-templates"); return el.scrollWidth <= el.clientWidth + 1 && document.documentElement.scrollWidth <= innerWidth + 1; }));
  await shot(page, "25-templates-1100");
  await page.setViewportSize({ width: 390, height: 844 });
  await open(); await page.waitForTimeout(120);
  check("F04 390 任务页无横向溢出", await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth + 1));
  check("F05 390 任务行 ⋯ 常显且标题自适应不截断", await page.locator(rowSel + " .orch213-task-more").evaluate(el => getComputedStyle(el).opacity) === "1" && await page.evaluate(() => { const input = document.querySelector(".orch143-title"); return input.scrollWidth <= input.clientWidth + 1 && input.getBoundingClientRect().width < 210; }));
  await shot(page, "26-tasks-390");
  await page.locator(".orch143-views button").filter({ hasText: "运行记录" }).click(); await page.locator(".cr220-run-list-view").waitFor(); await page.waitForTimeout(120);
  check("F06 390 运行列表无横向溢出并转卡片排布", await page.evaluate(() => { const view = document.querySelector(".cr220-run-list-view"); const el = document.querySelector(".cr220-run-line[data-run-id]"); const time = el.querySelector(".cr220-run-time").getBoundingClientRect(); const name = el.querySelector(".cr220-run-name").getBoundingClientRect(); return view.scrollWidth <= view.clientWidth + 1 && document.documentElement.scrollWidth <= innerWidth + 1 && time.top >= name.bottom - 1; }));
  await shot(page, "27-run-list-390");
  await page.locator(".orch213-rail button").filter({ hasText: "模板" }).click(); await page.locator('.orch213-tpl-line[data-template-id="forward"]').waitFor(); await page.waitForTimeout(120);
  check("F07 390 模板列表无横向溢出且 ⋯ 常显", await page.evaluate(() => { const el = document.querySelector(".orch213-templates"); return el.scrollWidth <= el.clientWidth + 1 && document.documentElement.scrollWidth <= innerWidth + 1; }) && await page.locator('.orch213-tpl-line[data-template-id="forward"] .orch220-tpl-more').evaluate(el => getComputedStyle(el).opacity) === "1");
  await shot(page, "28-templates-390");
  await page.locator(".orch213-rail button").filter({ hasText: "编排" }).click();
  await page.locator(".orch143-views button").filter({ hasText: "运行记录" }).click(); await page.locator(".cr220-run-list-view").waitFor();
  await page.locator('[data-run-detail="run-failed"]').click(); await page.locator(".orch-flow-node").first().waitFor(); await page.waitForTimeout(100);
  check("F08 390 运行详情无横向溢出", await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth + 1));
  await shot(page, "29-run-detail-390");

  check("G01 正式组件隔离验证全程无页面错误", errors.length === 0, JSON.stringify(errors));
  const hash = async file => createHash("sha256").update(await readFile(join(root, file))).digest("hex").toUpperCase();
  const resources = Object.fromEntries(await Promise.all(["src/modules/orchestration/OrchestrationPanel.tsx", "src/modules/orchestration/RunView.tsx", "src/modules/orchestration/TemplateManager.tsx", "src/modules/orchestration/cr220.css", "src/modules/orchestration/types.ts", "src/modules/orchestration/api.ts", "src-tauri/src/commands/orchestration/template.rs", "src-tauri/src/commands/orchestration/store.rs", "scripts/cr143-panel-harness.tsx"].map(async file => [file, await hash(file)])));
  await writeFile(join(root, "docs/Test/cr220-software-results.json"), JSON.stringify({ design: "UI-CR220-v1", checks, errors, screenshots, resources, time: new Date().toISOString(), boundary: "正式组件隔离夹具（esbuild + IPC 替身）；非真实 Tauri/WebView2 或真实数据库" }, null, 2));
  console.log(`\n检查通过：${checks.length}，失败：0，页面错误：${errors.length}`);
} finally {
  await browser?.close();
  server.close();
}
