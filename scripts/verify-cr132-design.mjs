// CR-132 设计原型验证：页签菜单与顶部精简（UI-CR132-v1）。
// 仅验证设计资源可查看、可操作；不表示正式软件已实现。
import assert from "node:assert/strict";
import { createServer } from "node:http";
import { mkdir, readFile, writeFile } from "node:fs/promises";
import path from "node:path";
import { createRequire } from "node:module";

const require = createRequire(import.meta.url);
const { chromium } = require("C:/Program Files/WindowsApps/OpenAI.CodexPrimaryRuntime.v26-1123-915-0_26.1123.915.0_x64__3k8sg7r9htsxt/dependencies/node/node_modules/playwright");
const root = path.resolve("docs/UI");
const output = path.resolve("docs/Test/screenshots/cr132-design");
await mkdir(output, { recursive: true });
await mkdir(path.resolve("docs/Test/cr132-design"), { recursive: true });

const types = { ".html": "text/html; charset=utf-8", ".js": "text/javascript; charset=utf-8", ".css": "text/css; charset=utf-8", ".svg": "image/svg+xml", ".png": "image/png" };
const server = createServer(async (request, response) => {
  try {
    const url = new URL(request.url || "/", "http://127.0.0.1");
    if (url.pathname === "/favicon.ico") { response.writeHead(204); response.end(); return; }
    const file = path.resolve(root, "." + decodeURIComponent(url.pathname));
    if (!file.startsWith(root)) throw new Error("outside root");
    response.writeHead(200, { "content-type": types[path.extname(file).toLowerCase()] || "application/octet-stream", "cache-control": "no-store" });
    response.end(await readFile(file));
  } catch {
    response.writeHead(404); response.end("not found");
  }
});
await new Promise(resolve => server.listen(0, "127.0.0.1", resolve));
const origin = `http://127.0.0.1:${server.address().port}`;
const browser = await chromium.launch({ executablePath: "C:/Program Files/Google/Chrome/Application/chrome.exe", headless: true, ignoreDefaultArgs: ['--hide-scrollbars'] });
const page = await browser.newPage({ viewport: { width: 1440, height: 900 }, deviceScaleFactor: 1 });
const checks = [];
const errors = [];
page.on("pageerror", error => errors.push(String(error)));
page.on("console", message => { if (message.type() === "error") errors.push(message.text()); });
page.on("response", response => { if (response.status() >= 400) errors.push(`${response.status()} ${response.url()}`); });
const check = (name, ok, detail = "") => {
  assert.ok(ok, `${name}${detail ? ": " + detail : ""}`);
  checks.push({ name, ok: true, detail });
};
const shot = async name => page.screenshot({ path: path.join(output, name), fullPage: false });
const state = () => page.evaluate(() => window.CR132.getState());
const scenario = async name => {
  await page.selectOption("#scenario", name);
  await page.waitForTimeout(250);
};

try {
  await page.goto(origin + "/仿真原型UI.html?design=code-review-cr132");
  await page.waitForFunction(() => window.CR132 && window.CR132.version === "UI-CR132-v1");
  await page.waitForTimeout(500);

  // ========== SC-132-01：顶部精简 ==========
  const normal = await state();
  check("正常场景只打开一个页签", normal.tabs.length === 1 && normal.active === "src/core/connection.ts", JSON.stringify(normal));
  check("顶部不渲染保存状态文字", normal.saveStateVisible === false);
  check("顶部不渲染编辑器更多按钮", normal.editorMoreVisible === false);
  check("顶部不渲染面包屑行", normal.breadcrumbsVisible === false);
  const geometry = await page.evaluate(() => {
    const tabs = document.querySelector(".tabs-wrap")?.getBoundingClientRect();
    const stage = document.querySelector(".code-stage")?.getBoundingClientRect();
    return { tabsHeight: tabs?.height, tabsBottom: tabs?.bottom, stageTop: stage?.top };
  });
  check("页签行保持40px", Math.round(geometry.tabsHeight) === 40, JSON.stringify(geometry));
  check("正文紧接页签行、无面包屑占位", Math.abs(geometry.stageTop - geometry.tabsBottom) <= 1, JSON.stringify(geometry));
  await shot("01-normal-light-1440.png");

  // ========== SC-132-02：多页签 ==========
  await scenario("tabs");
  const tabsState = await state();
  check("多页签场景显示4个页签", tabsState.tabs.length === 4, JSON.stringify(tabsState.tabs));
  check("多页签仍无顶部保存状态与更多", tabsState.saveStateVisible === false && tabsState.editorMoreVisible === false && tabsState.breadcrumbsVisible === false);
  await shot("02-tabs-light-1440.png");

  // ========== SC-132-03：未保存页签 ==========
  await scenario("dirty");
  const dirtyState = await state();
  check("未保存场景活动页签为 README.md", dirtyState.tabs.includes("README.md"));
  const dirtyMark = await page.locator('[data-tab="README.md"] .name').textContent();
  check("未保存页签显示脏点", dirtyMark.includes("·"), dirtyMark || "");
  await page.locator('[data-tab="README.md"]').click();
  await shot("03-dirty-light-1440.png");

  // ========== SC-132-04：保存失败与重试 ==========
  await scenario("save-error");
  check("保存失败时错误条可见", await page.locator("#save-error").isVisible());
  check("错误条包含重试按钮", await page.locator("#save-error #retry-save-detail").count() === 1);
  check("保存失败时顶部无状态文字", (await state()).saveStateVisible === false);
  await shot("04-save-error-light-1440.png");
  await page.click("#save-error #retry-save-detail");
  await page.waitForTimeout(100);
  check("重试成功后错误条隐藏", await page.locator("#save-error").isHidden());
  const afterRetry = await state();
  check("重试成功后页签脏点消失", !(await page.locator('[data-tab="src/core/connection.ts"] .name').textContent()).includes("·"));

  // ========== SC-132-05：页签右键菜单 ==========
  await scenario("menu");
  await page.waitForSelector("#tab-menu:not([hidden])");
  const menu = await state();
  const labels = menu.menuItems.map(item => item.label);
  check("菜单包含六种关闭操作", ["关闭", "关闭其他", "关闭左侧", "关闭右侧", "关闭全部", "关闭未修改"].every(label => labels.includes(label)), labels.join("|"));
  check("菜单保留窗口预览与取消修改", labels.includes("窗口预览") && labels.includes("取消修改"), labels.join("|"));
  const enabled = Object.fromEntries(menu.menuItems.map(item => [item.label, !item.disabled]));
  check("多页签时关闭其他可用", enabled["关闭其他"] === true);
  check("中间页签关闭左侧可用", enabled["关闭左侧"] === true);
  check("中间页签关闭右侧可用", enabled["关闭右侧"] === true);
  check("无未保存时取消修改禁用", enabled["取消修改"] === false);
  const menuRect = await page.locator("#tab-menu").evaluate(el => { const r = el.getBoundingClientRect(); return { left: r.left, top: r.top, right: r.right, bottom: r.bottom, w: innerWidth, h: innerHeight }; });
  check("菜单在视口内贴边夹紧", menuRect.left >= 8 && menuRect.top >= 8 && menuRect.right <= menuRect.w - 8 && menuRect.bottom <= menuRect.h - 8, JSON.stringify(menuRect));
  await shot("05-menu-light-1440.png");

  // ========== 键盘可达 ==========
  await page.keyboard.press("Escape");
  await page.waitForTimeout(80);
  check("Escape 关闭菜单", await page.locator("#tab-menu").isHidden());
  await page.evaluate(() => window.CR132.openMenuFor("README.md"));
  await page.waitForTimeout(80);
  check("菜单打开后焦点在首个可用项", await page.evaluate(() => document.activeElement?.id === "tab-close"));
  await page.keyboard.press("ArrowDown");
  check("ArrowDown 移动到下一项", await page.evaluate(() => document.activeElement?.id === "tab-close-others"));
  await page.keyboard.press("Escape");
  await page.waitForTimeout(80);
  check("Escape 后焦点回到触发页签", await page.evaluate(() => document.activeElement?.getAttribute('data-tab') === 'README.md'));

  // ========== SC-132-06：禁用态 ==========
  await scenario("menu-disabled");
  await page.waitForSelector("#tab-menu:not([hidden])");
  const disabled = Object.fromEntries((await state()).menuItems.map(item => [item.label, item.disabled]));
  check("单页签关闭其他禁用", disabled["关闭其他"] === true);
  check("单页签关闭左侧禁用", disabled["关闭左侧"] === true);
  check("单页签关闭右侧禁用", disabled["关闭右侧"] === true);
  check("单页签关闭未修改可用", disabled["关闭未修改"] === false);
  await shot("06-menu-disabled-light-1440.png");

  // ========== 关闭操作行为 ==========
  await scenario("tabs");
  await page.evaluate(() => window.CR132.openMenuFor("README.md"));
  await page.waitForTimeout(80);
  await page.click("#tab-close-left");
  await page.waitForTimeout(100);
  let afterClose = await state();
  check("关闭左侧只关闭左侧页签", JSON.stringify(afterClose.tabs) === JSON.stringify(["README.md", "src/core/database.ts", "package.json"]), JSON.stringify(afterClose.tabs));
  check("关闭左侧后活动页签为右键页签", afterClose.active === "README.md");

  await scenario("tabs");
  await page.evaluate(() => window.CR132.openMenuFor("README.md"));
  await page.waitForTimeout(80);
  await page.click("#tab-close-others");
  await page.waitForTimeout(100);
  afterClose = await state();
  check("关闭其他只保留右键页签", JSON.stringify(afterClose.tabs) === JSON.stringify(["README.md"]) && afterClose.active === "README.md", JSON.stringify(afterClose));

  await scenario("tabs");
  await page.evaluate(() => window.CR132.openMenuFor("README.md"));
  await page.waitForTimeout(80);
  await page.click("#tab-close-right");
  await page.waitForTimeout(100);
  afterClose = await state();
  check("关闭右侧只关闭右侧页签", JSON.stringify(afterClose.tabs) === JSON.stringify(["src/core/connection.ts", "README.md"]), JSON.stringify(afterClose.tabs));

  await scenario("tabs");
  await page.evaluate(() => window.CR132.openMenuFor("README.md"));
  await page.waitForTimeout(80);
  await page.click("#tab-close-all");
  await page.waitForTimeout(100);
  afterClose = await state();
  check("关闭全部后无页签", afterClose.tabs.length === 0);
  check("关闭全部后显示空编辑器", await page.locator("#empty-editor").isVisible());

  await scenario("dirty");
  await page.evaluate(() => window.CR132.openMenuFor("README.md"));
  await page.waitForTimeout(80);
  await page.click("#tab-close-unmodified");
  await page.waitForTimeout(100);
  afterClose = await state();
  check("关闭未修改保留未保存页签", JSON.stringify(afterClose.tabs) === JSON.stringify(["README.md"]), JSON.stringify(afterClose.tabs));

  // ========== SC-132-07：批量关闭未保存确认 ==========
  await scenario("batch-confirm");
  await page.waitForSelector("#confirm[open]");
  const confirmText = await page.locator("#confirm-text").textContent();
  check("批量关闭确认标题正确", (await page.locator("#confirm-title").textContent()).includes("关闭多个未保存文件"));
  check("批量关闭确认列出未保存文件", confirmText.includes("README.md") && confirmText.includes("package.json"), confirmText || "");
  await shot("07-batch-confirm-light-1440.png");
  await page.click("#confirm button[value='cancel']");
  await page.waitForTimeout(100);
  check("取消批量关闭不改变页签", (await state()).tabs.length === 4);
  await page.evaluate(() => window.CR132.scenario("batch-confirm"));
  await page.waitForSelector("#confirm[open]");
  await page.click("#confirm-ok");
  await page.waitForTimeout(100);
  check("确认批量关闭只保留非目标页签", JSON.stringify((await state()).tabs) === JSON.stringify(["src/core/connection.ts"]), JSON.stringify((await state()).tabs));

  // 单页签脏关闭确认
  await scenario("dirty");
  await page.locator('[data-tab="README.md"] [data-close]').click();
  await page.waitForSelector("#confirm[open]");
  check("单页签关闭未保存弹确认", await page.locator("#confirm-title").textContent().then(text => text.includes("关闭未保存文件")));
  await page.click("#confirm button[value='cancel']");
  await page.waitForTimeout(100);
  check("取消单页签关闭保留页签", (await state()).tabs.includes("README.md"));

  // ========== SC-132-09：深色与 390 窄屏 ==========
  await scenario("menu");
  await page.click("#theme");
  await page.waitForTimeout(100);
  await page.evaluate(() => window.CR132.openMenuFor("README.md"));
  await page.waitForTimeout(100);
  check("深色主题可切换", (await state()).theme === "dark");
  await shot("08-menu-dark-1440.png");
  await page.click("#theme");

  await page.setViewportSize({ width: 390, height: 844 });
  await page.waitForTimeout(200);
  await page.evaluate(() => window.CR132.scenario("menu-disabled"));
  await page.waitForTimeout(200);
  const narrow = await page.evaluate(() => ({ scrollWidth: document.documentElement.scrollWidth, innerWidth, menu: document.querySelector("#tab-menu")?.getBoundingClientRect() }));
  check("390 窄屏无页面横向溢出", narrow.scrollWidth <= narrow.innerWidth + 1, JSON.stringify(narrow));
  check("390 窄屏菜单不超出视口", narrow.menu && narrow.menu.left >= 8 && narrow.menu.right <= narrow.innerWidth - 8, JSON.stringify(narrow.menu));
  await shot("09-menu-narrow-390.png");
  await page.setViewportSize({ width: 1440, height: 900 });
  await page.waitForTimeout(200);

  // ========== SC-132-10：菜单超高滚动 UI-SCROLL-001 ==========
  await page.setViewportSize({ width: 1440, height: 300 });
  await page.waitForTimeout(150);
  await scenario("menu");
  await page.waitForTimeout(200);
  const overflow = await page.locator("#tab-menu").evaluate(el => ({ scrollHeight: el.scrollHeight, clientHeight: el.clientHeight }));
  check("菜单内容超高产生内部滚动", overflow.scrollHeight > overflow.clientHeight, JSON.stringify(overflow));
  check("菜单初始无滚动着色", await page.locator("#tab-menu").evaluate(el => !el.classList.contains("scrollbar-active")));
  await shot("10a-scroll-rest-1440x300.png");
  await page.locator("#tab-menu").hover();
  check("菜单悬停不唤醒滚动条", await page.locator("#tab-menu").evaluate(el => !el.classList.contains("scrollbar-active")));
  await page.mouse.wheel(0, 100);
  await page.waitForTimeout(100);
  check("菜单实际滚动时显示滚动条", await page.locator("#tab-menu").evaluate(el => el.classList.contains("scrollbar-active")));
  await shot("10-scroll-active-1440x300.png");
  await page.waitForTimeout(350);
  await page.mouse.wheel(0, -20);
  await page.waitForTimeout(425);
  check("连续滚动续期", await page.locator("#tab-menu").evaluate(el => el.classList.contains("scrollbar-active")));
  await shot("10b-scroll-continuous-1440x300.png");
  await page.waitForTimeout(760);
  check("菜单停止 700ms 后隐藏滚动条", await page.locator("#tab-menu").evaluate(el => !el.classList.contains("scrollbar-active")));
  await shot("11-scroll-idle-1440x300.png");

  check("页面无 JS 异常", errors.length === 0, errors.join(" | "));
  const result = { version: "UI-CR132-v1", executedAt: new Date().toISOString(), checks: checks.length, passed: checks.filter(item => item.ok).length, failed: checks.filter(item => !item.ok).length, errors, items: checks };
  await writeFile(path.resolve("docs/Test/cr132-design/results.json"), JSON.stringify(result, null, 2));
  console.log(JSON.stringify({ checks: result.checks, passed: result.passed, failed: result.failed, errors: errors.length }, null, 2));
} finally {
  await browser.close();
  server.close();
}
