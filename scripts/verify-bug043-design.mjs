import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { mkdir, readFile, writeFile } from "node:fs/promises";
import { createRequire } from "node:module";
import { resolve } from "node:path";
import { pathToFileURL } from "node:url";

const require = createRequire(import.meta.url);
const { chromium } = require(process.env.BUG043_PLAYWRIGHT || "C:/Program Files/WindowsApps/OpenAI.CodexPrimaryRuntime.v26-1123-915-0_26.1123.915.0_x64__3k8sg7r9htsxt/dependencies/node/node_modules/playwright");
const designRoot = resolve("docs/UI/design-directory-cr043");
const outputDir = resolve("docs/Test/screenshots/bug043-design");
await mkdir(outputDir, { recursive: true });

const browser = await chromium.launch({
  executablePath: "C:/Program Files/Google/Chrome/Application/chrome.exe",
  headless: true,
  ignoreDefaultArgs: ["--hide-scrollbars"],
  args: ["--no-proxy-server", "--allow-file-access-from-files"],
});
const page = await browser.newPage({ viewport: { width: 1440, height: 900 }, deviceScaleFactor: 1 });
page.setDefaultTimeout(6000);
const checks = [], errors = [];
page.on("pageerror", error => errors.push(error.message));
const check = (label, actual, expected = true) => {
  assert.deepEqual(actual, expected, label);
  checks.push(label);
};
const screenshot = name => page.screenshot({ path: resolve(outputDir, `${name}.png`) });
const setState = async state => {
  const panel = page.locator(".scenario-panel");
  if (!await panel.evaluate(element => element.open)) await panel.locator("summary").click();
  await page.locator(`[data-state="${state}"]`).click();
  if (await panel.evaluate(element => element.open)) await panel.locator("summary").click();
};

try {
  await page.goto(pathToFileURL(resolve(designRoot, "index.html")).href);
  await page.getByRole("treeitem", { name: "PRD-001-个人Agent界面需求.md" }).waitFor();
  check("设计首屏显示当前分类第一页", await page.getByRole("treeitem").count(), 8);
  check("首屏没有下一页按钮", await page.locator("#more").isHidden());
  await screenshot("01-first-page-light-1440");

  const documentScroller = page.locator("#document");
  await page.waitForFunction(() => !document.querySelector("#document")?.classList.contains("scrollbar-active"));
  await documentScroller.hover();
  check("设计正文悬停不唤醒滚动条", await documentScroller.evaluate(element => element.classList.contains("scrollbar-active")), false);
  await documentScroller.evaluate(element => { element.scrollTop = 420; });
  await page.waitForFunction(() => document.querySelector("#document")?.classList.contains("scrollbar-active"));
  check("设计正文滚动时显示滚动条", await documentScroller.evaluate(element => element.classList.contains("scrollbar-active")));
  await screenshot("02-document-scrollbar-active-light-1440");
  await page.waitForFunction(() => !document.querySelector("#document")?.classList.contains("scrollbar-active"));
  check("设计正文停止 700ms 后隐藏滚动条", await documentScroller.evaluate(element => element.classList.contains("scrollbar-active")), false);

  await page.getByRole("treeitem", { name: "产品/" }).click();
  await page.getByText("正在读取下一页…旧目录仍可用", { exact: true }).waitFor();
  await page.waitForFunction(() => document.querySelectorAll("#file-list [role=treeitem]").length === 42);
  check("点击目录后只显示下级目录页", await page.getByRole("treeitem").count(), 42);
  await page.locator("#file-list").evaluate(element => { element.scrollTop = element.scrollHeight; });
  await page.waitForFunction(() => document.querySelectorAll("#file-list [role=treeitem]").length === 60);
  check("滚动接近底部自动追加下一页", await page.getByRole("treeitem").count(), 60);

  const scroller = page.locator("#file-list");
  await page.waitForFunction(() => !document.querySelector("#file-list")?.classList.contains("scrollbar-active"));
  await scroller.hover();
  check("设计目录悬停不唤醒滚动条", await scroller.evaluate(element => element.classList.contains("scrollbar-active")), false);
  await page.mouse.wheel(0, 420);
  await page.waitForFunction(() => document.querySelector("#file-list")?.classList.contains("scrollbar-active"));
  check("设计目录滚动时显示滚动条", await scroller.evaluate(element => element.classList.contains("scrollbar-active")));
  await page.waitForFunction(() => !document.querySelector("#file-list")?.classList.contains("scrollbar-active"));
  check("设计目录停止 700ms 后隐藏滚动条", await scroller.evaluate(element => element.classList.contains("scrollbar-active")), false);
  await screenshot("03-paged-directory-light-1440");

  const tocScroller = page.locator("#toc-list");
  await tocScroller.evaluate(element => { element.scrollTop = 100; });
  await page.waitForFunction(() => document.querySelector("#toc-list")?.classList.contains("scrollbar-active"));
  check("设计嵌套目录滚动只唤醒自身滚动条", await tocScroller.evaluate(element =>
    element.classList.contains("scrollbar-active") && !document.querySelector("#file-list")?.classList.contains("scrollbar-active")));
  await page.waitForFunction(() => !document.querySelector("#toc-list")?.classList.contains("scrollbar-active"));
  await scroller.evaluate(element => { element.scrollTop = 100; });
  await page.waitForFunction(() => document.querySelector("#file-list")?.classList.contains("scrollbar-active"));
  check("设计相邻目录滚动不串入章节列表", await scroller.evaluate(element =>
    element.classList.contains("scrollbar-active") && !document.querySelector("#toc-list")?.classList.contains("scrollbar-active")));

  await page.locator("#edit-doc").click();
  const editor = page.locator("#editor-text");
  await editor.waitFor();
  await editor.evaluate(element => {
    element.focus();
    element.setSelectionRange(80, 80);
    element.scrollTop = 480;
  });
  await page.waitForFunction(() => document.querySelector("#editor-text")?.classList.contains("scrollbar-active"));
  check("设计编辑区滚动时显示滚动条", await editor.evaluate(element => element.classList.contains("scrollbar-active")));
  check("设计编辑区保留焦点", await editor.evaluate(element => document.activeElement === element));
  check("设计编辑区保留光标", await editor.evaluate(element => element.selectionStart), 80);
  await screenshot("04-editor-scrollbar-active-light-1440");
  await page.waitForFunction(() => !document.querySelector("#editor-text")?.classList.contains("scrollbar-active"));
  check("设计编辑区停止 700ms 后隐藏滚动条", await editor.evaluate(element => element.classList.contains("scrollbar-active")), false);
  await page.locator("#edit-doc").click();

  await setState("error");
  check("设计失败状态保留最近有效目录", await page.getByRole("treeitem").count(), 60);
  check("设计失败状态显示局部提示", await page.getByText(/刷新失败：当前旧目录和正文已保留/).isVisible());
  await screenshot("05-error-retains-directory-light-1440");

  await setState("empty");
  check("设计空目录不伪造文件", await page.getByRole("treeitem").count(), 0);
  check("设计空目录显示明确空态", await page.getByText(/当前目录没有可列出的资料/).isVisible());
  await screenshot("06-empty-light-1440");

  await setState("large");
  check("超大文本切换只读窗口", await page.locator("#large-window").isVisible());
  check("超大文本不替换为整篇 Markdown", await page.locator("#document").isHidden());
  check("超大文本路径与目录选中态同步", await page.locator("#current-path").textContent(), "docs/PRD/PRD-large.md");
  check("超大文本目录项同步选中", (await page.getByRole("treeitem", { name: "PRD-large.md" }).getAttribute("class")).includes("selected"));
  check("超大文本独立说明可见", await page.locator(".large-window-note").isVisible());
  check("超大文本正文自动换行", await page.locator("#large-text").evaluate(element => getComputedStyle(element).whiteSpace), "pre-wrap");
  check("超大文本首段禁用上一段", await page.getByRole("button", { name: "上一段" }).isDisabled());
  await page.getByRole("button", { name: "下一段" }).click();
  await page.getByText("下一段读取期间保留当前片段", { exact: false }).waitFor();
  check("超大文本可继续下一段", await page.locator("#large-position").textContent(), "第 2 段");
  await page.getByRole("button", { name: "上一段" }).click();
  await page.getByText("这是只读窗口中的第一个源文件片段。", { exact: false }).waitFor();
  check("超大文本可返回上一段", await page.locator("#large-position").textContent(), "第 1 段");
  await page.waitForFunction(() => !document.querySelector(".large-window-text")?.classList.contains("scrollbar-active"));
  check("超大文本窗口初始隐藏滚动条", await page.locator(".large-window-text").evaluate(element => element.classList.contains("scrollbar-active")), false);
  await page.locator(".large-window-text").evaluate(element => { element.scrollTop = 80; });
  await page.waitForFunction(() => document.querySelector(".large-window-text")?.classList.contains("scrollbar-active"));
  check("超大文本窗口滚动显示滚动条", await page.locator(".large-window-text").evaluate(element => element.classList.contains("scrollbar-active")));
  await screenshot("07-large-window-light-1440");
  await page.waitForFunction(() => !document.querySelector(".large-window-text")?.classList.contains("scrollbar-active"));
  check("超大文本窗口停止 700ms 后隐藏滚动条", await page.locator(".large-window-text").evaluate(element => element.classList.contains("scrollbar-active")), false);
  await screenshot("07-large-window-scrollbar-hidden");

  await setState("normal");
  await page.evaluate(() => { document.documentElement.dataset.theme = "dark"; });
  await screenshot("08-dark-1440");
  await page.setViewportSize({ width: 390, height: 844 });
  await page.waitForFunction(() => getComputedStyle(document.querySelector("#close-files")).display !== "none");
  check("窄屏设计浮层提供关闭入口", await page.locator("#close-files").isVisible());
  await screenshot("09-narrow-open-390");
  await page.locator("#close-files").click();
  check("窄屏设计浮层可关闭", await page.locator("#side-pane").isHidden());
  await screenshot("10-narrow-closed-390");
  check("设计页面无运行异常", errors, []);

  const resources = {};
  for (const name of ["index.html", "style.css", "app.js"]) {
    resources[name] = createHash("sha256").update(await readFile(resolve(designRoot, name))).digest("hex").toUpperCase();
  }
  const result = {
    version: "UI-BUG043-v1.1",
    entry: resolve(designRoot, "index.html"),
    engine: `Chrome ${browser.version()}`,
    checks,
    errors,
    resources,
    screenshots: outputDir,
  };
  await writeFile(resolve(outputDir, "results.json"), JSON.stringify(result, null, 2));
  console.log(JSON.stringify({ version: result.version, assertions: checks.length, resources }, null, 2));
} finally {
  await browser.close();
}
