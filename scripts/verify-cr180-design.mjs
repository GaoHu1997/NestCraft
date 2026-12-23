// UI-CR180-v2 设计验证：记忆总开关（设置/关闭态）与组合会话图片卡。
// 只操作合成原型，不连接真实设置、记忆库或网络。
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { pathToFileURL } from "node:url";
import { chromium } from "file:///C:/Users/gaohu/AppData/Local/npm-cache/_npx/e41f203b7505f1fb/node_modules/playwright/index.mjs";

const root = process.cwd();
const edgePath = [
  "C:/Program Files (x86)/Microsoft/Edge/Application/msedge.exe",
  "C:/Program Files/Microsoft/Edge/Application/msedge.exe",
].find(candidate => fs.existsSync(candidate));
if (!edgePath) throw new Error("Edge executable not found");
const entry = pathToFileURL(path.resolve("docs/UI/仿真原型UI.html")).href + "?design=memory-inject-cr180";
const shotDir = path.resolve("docs/Test/screenshots/cr180-design");
fs.mkdirSync(shotDir, { recursive: true });

const checks = [];
const check = (name, ok, detail) => {
  if (!ok) throw new Error(`FAIL: ${name}${detail ? " — " + detail : ""}`);
  checks.push(name);
};

const browser = await chromium.launch({ executablePath: edgePath, headless: true, ignoreDefaultArgs: ["--hide-scrollbars"] });
const page = await browser.newPage({ viewport: { width: 1440, height: 900 }, deviceScaleFactor: 1 });
const errors = [];
page.on("console", message => { if (message.type() === "error") errors.push(message.text()); });
page.on("pageerror", error => errors.push(String(error)));

const open = async (search = "") => {
  await page.goto(entry + search.replace(/^[?&]/, "&"), { waitUntil: "load" });
  await page.waitForSelector("#stage");
};
const shot = async (name) => {
  await page.screenshot({ path: path.join(shotDir, `${name}.png`), fullPage: false });
};

await open("?scene=settings&theme=light");
check("设置场景默认", await page.evaluate(() => window.__cr178.scene()) === "settings");
check("开关默认开启", await page.evaluate(() => window.__cr178.memoryOn()));
check("设置左侧标题仅为记忆", (await page.locator("#memory-inject-row .g-label b").textContent())?.trim() === "记忆");
check("开启状态只在右侧显示一次", await page.locator("#memory-inject-row .g-state").count() === 1 && (await page.textContent("#memory-inject-state"))?.trim() === "开启");
check("开启说明可见", await page.isVisible("#memory-inject-hint"));
check("关闭说明隐藏", !(await page.isVisible("#memory-inject-hint-off")));
await shot("01-settings-on-light");

await page.click("#memory-inject-switch");
check("切换后关闭", !(await page.evaluate(() => window.__cr178.memoryOn())));
check("关闭状态只在右侧显示一次", await page.locator("#memory-inject-row .g-state").count() === 1 && (await page.textContent("#memory-inject-state"))?.trim() === "关闭");
check("关闭说明可见", await page.isVisible("#memory-inject-hint-off"));
check("开启说明隐藏", !(await page.isVisible("#memory-inject-hint")));
await shot("02-settings-off-light");

await page.click("#theme-toggle");
check("深色主题", await page.evaluate(() => document.documentElement.dataset.theme) === "dark");
await shot("03-settings-off-dark");
await page.click("#memory-inject-switch");
check("深色下重新开启", await page.evaluate(() => window.__cr178.memoryOn()));

await open("?scene=chat&theme=light");
check("会话场景", await page.evaluate(() => window.__cr178.scene()) === "chat");
const cards = await page.locator('[data-scene="chat"] .image-card').count();
check("图片卡数量", cards === 4, String(cards));
await page.locator('[data-scene="chat"] .image-card').first().click();
check("大图打开", await page.evaluate(() => window.__cr178.galleryOpen()));
check("大图位置", (await page.evaluate(() => window.__cr178.galleryPosition())) === "1 / 2");
await shot("04-chat-gallery-light");
await page.click("#lightbox-close");
check("大图关闭", !(await page.evaluate(() => window.__cr178.galleryOpen())));
await page.locator('[data-gallery="three"]').nth(1).click();
check("多图位置", (await page.evaluate(() => window.__cr178.galleryPosition())) === "2 / 3");
await page.click("#lightbox-next");
check("多图切换", (await page.evaluate(() => window.__cr178.galleryPosition())) === "3 / 3");
await page.click("#lightbox-close");
await shot("05-chat-light");

await open("?scene=chat&theme=dark");
await shot("06-chat-dark");

await open("?scene=memory-off&theme=light");
check("关闭态场景", await page.evaluate(() => window.__cr178.scene()) === "memory-off");
check("关闭提示可见", await page.isVisible("#memory-off-banner") && (await page.textContent("#memory-off-banner"))?.includes("不读取、不保存、不注入"));
await page.click("#open-memory-menu-off");
check("浮层打开", await page.isVisible("#memory-menu-off"));
const disabledTabs = await page.locator("#memory-menu-off .tier-tabs button:disabled").count();
check("全部层级页签禁用", disabledTabs === 3, String(disabledTabs));
await shot("07-memory-off-light");

await open("?scene=settings&theme=light");
const scrollState = await page.evaluate(async () => {
  const node = document.getElementById("settings-scroll");
  if (!node) return { missing: true };
  const before = node.classList.contains("scrollbar-active");
  node.scrollTop = Math.min(160, node.scrollHeight - node.clientHeight);
  await new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve)));
  const during = node.classList.contains("scrollbar-active");
  await new Promise(resolve => setTimeout(resolve, 900));
  const after = node.classList.contains("scrollbar-active");
  node.scrollTop = 0;
  return { before, during, after };
});
check("UI-SCROLL-001 初始隐藏", scrollState.before === false);
check("UI-SCROLL-001 滚动显示", scrollState.during === true);
check("UI-SCROLL-001 停止隐藏", scrollState.after === false);

const report = { total: checks.length, passed: checks.length, failed: 0, pageErrors: errors, screenshotCount: 7, checks };
fs.writeFileSync(path.resolve("docs/Test/cr180-design-results.json"), JSON.stringify(report, null, 2), "utf8");
await browser.close();
assert.equal(errors.length, 0, "页面错误: " + errors.join(" | "));
console.log(`CR-180 design: ${checks.length}/${checks.length} passed, ${errors.length} page errors, 7 screenshots`);
