import assert from "node:assert/strict";
import { build } from "esbuild";
import { createRequire } from "node:module";
import http from "node:http";
import { mkdir, readFile, writeFile } from "node:fs/promises";
import path from "node:path";

const require = createRequire(import.meta.url);
const { chromium } = require(process.env.BUG043_PLAYWRIGHT || "C:/Program Files/WindowsApps/OpenAI.CodexPrimaryRuntime.v26-1123-915-0_26.1123.915.0_x64__3k8sg7r9htsxt/dependencies/node/node_modules/playwright");
const outputDir = "docs/Test/screenshots/bug043-software";
await mkdir(outputDir, { recursive: true });
const { outputFiles } = await build({
  entryPoints: ["scripts/bug043-harness.tsx"],
  bundle: true,
  platform: "browser",
  format: "iife",
  outfile: "browser.js",
  write: false,
  define: { "process.env.NODE_ENV": '"production"' },
});
const files = new Map(outputFiles.map(file => ["/" + path.basename(file.path), file.contents]));
files.set("/ui/icon-sprite.svg", await readFile("public/ui/icon-sprite.svg"));
const server = http.createServer(async (request, response) => {
  const requestPath = new URL(request.url ?? "/", "http://127.0.0.1").pathname;
  if (requestPath === "/") {
    response.setHeader("Content-Type", "text/html; charset=utf-8");
    response.end('<!doctype html><html lang="zh-CN" data-theme="light"><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><link rel="stylesheet" href="/browser.css"><style>html,body,#root{width:100%;height:100%;margin:0}</style><div id="root"></div><script src="/browser.js"></script></html>');
    return;
  }
  const content = files.get(requestPath);
  if (!content) {
    response.writeHead(requestPath === "/favicon.ico" ? 204 : 404);
    response.end();
    return;
  }
  response.setHeader("Content-Type", requestPath.endsWith(".js") ? "text/javascript" : requestPath.endsWith(".css") ? "text/css" : "image/svg+xml");
  response.end(content);
});
await new Promise(resolve => server.listen(0, "127.0.0.1", resolve));
const origin = `http://127.0.0.1:${server.address().port}`;
const browser = await chromium.launch({
  executablePath: "C:/Program Files/Google/Chrome/Application/chrome.exe",
  headless: true,
  ignoreDefaultArgs: ["--hide-scrollbars"],
  args: ["--no-proxy-server"],
});
const page = await browser.newPage({ viewport: { width: 1440, height: 900 }, deviceScaleFactor: 1 });
page.setDefaultTimeout(6000);
const errors = [], checks = [];
page.on("pageerror", error => errors.push(error.message));
const check = (label, actual, expected = true) => {
  assert.deepEqual(actual, expected, label);
  checks.push(label);
};
const screenshot = name => page.screenshot({ path: `${outputDir}/${name}.png` });
try {
  await page.goto(origin);
  await page.locator(".design-file-list").waitFor();
  await page.locator(".design-browser-row.file.selected").waitFor();
  check("首屏只读取 PRD 分类", await page.evaluate(() => bug043.calls.filter(call => call.command === "fs_perf_dir_page").map(call => call.relPath)), ["docs/PRD"]);
  check("没有整棵 docs 请求", await page.evaluate(() => bug043.calls.some(call => call.command === "fs_list_tree" || call.relPath === "docs")), false);
  check("设计分类缺失按空目录处理", await page.evaluate(() => bug043.calls.filter(call => call.command === "fs_perf_dir_page").every(call => call.allowMissing === true)));
  check("首批最多 200 项", await page.locator(".design-file-list").getAttribute("data-loaded-count"), "200");
  check("目录只渲染视口附近节点", await page.locator(".design-browser-row").evaluateAll((rows, total) =>
    rows.length > 0 && rows.length < total, 200));
  check("首份文档已打开", (await page.locator(".design-current-path").textContent()).includes("PRD-001.md"));
  await screenshot("01-prd-first-page-light-1440");

  const documentScroller = page.locator(".design-doc");
  await page.waitForFunction(() => !document.querySelector(".design-doc")?.classList.contains("scrollbar-active"));
  await documentScroller.hover();
  check("正文悬停不唤醒滚动条", await documentScroller.evaluate(element => element.classList.contains("scrollbar-active")), false);
  await documentScroller.evaluate(element => { element.scrollTop = 480; });
  await page.waitForFunction(() => document.querySelector(".design-doc")?.classList.contains("scrollbar-active"));
  check("正文实际滚动显示滚动条", await documentScroller.evaluate(element => element.classList.contains("scrollbar-active")));
  await screenshot("02-document-scrollbar-active");
  await page.waitForFunction(() => !document.querySelector(".design-doc")?.classList.contains("scrollbar-active"));
  check("正文停止 700ms 后隐藏滚动条", await documentScroller.evaluate(element => element.classList.contains("scrollbar-active")), false);
  await screenshot("03-document-scrollbar-hidden");

  await page.getByRole("button", { name: "编辑", exact: true }).click();
  const editor = page.locator(".design-edit textarea");
  await editor.waitFor();
  const draftText = `${await editor.inputValue()}\n\n## 未保存草稿\n\n这段草稿只能在目录续页失败后继续保留。`;
  await editor.fill(draftText);
  await editor.evaluate(element => {
    element.focus();
    element.setSelectionRange(72, 72);
    element.scrollTop = 640;
  });
  check("编辑区可实际滚动", await editor.evaluate(element => element.scrollHeight > element.clientHeight));
  await page.waitForFunction(() => document.querySelector(".design-edit textarea")?.classList.contains("scrollbar-active"));
  check("编辑区实际滚动显示滚动条", await editor.evaluate(element => element.classList.contains("scrollbar-active")));
  await screenshot("04-editor-scrollbar-active");
  await page.waitForFunction(() => !document.querySelector(".design-edit textarea")?.classList.contains("scrollbar-active"));
  await screenshot("05-editor-scrollbar-hidden");
  await editor.evaluate(element => {
    element.focus();
    element.setSelectionRange(72, 72);
    element.scrollTop = 640;
  });

  await page.evaluate(() => bug043.failMore(true));
  await page.evaluate(() => document.querySelector(".design-browser-more")?.click());
  await page.getByText(/刷新失败，已保留现有列表/).waitFor();
  check("续页失败保留 200 项", await page.locator(".design-file-list").getAttribute("data-loaded-count"), "200");
  check("续页失败保留当前正文", (await page.locator(".design-current-path").textContent()).includes("PRD-001.md"));
  check("续页失败保留编辑草稿", await editor.inputValue(), draftText);
  check("续页失败保留编辑焦点", await editor.evaluate(element => document.activeElement === element));
  check("续页失败保留光标位置", await editor.evaluate(element => element.selectionStart), 72);
  check("续页失败保留编辑滚动位置", await editor.evaluate(element => element.scrollTop > 0));
  check("草稿仍标记未保存", await page.locator(".design-edit span").filter({ hasText: /^未保存草稿$/ }).isVisible());
  await screenshot("06-page-error-retains-list-light-1440");

  await page.getByRole("button", { name: "预览", exact: true }).click();
  await page.evaluate(() => bug043.failMore(false));
  await page.locator(".design-browser-more").click();
  await page.waitForFunction(() => document.querySelector(".design-file-list")?.getAttribute("data-loaded-count") === "205");
  check("第 201 项以后可继续读取", await page.locator(".design-file-list").getAttribute("data-loaded-count"), "205");

  const scroller = page.locator(".design-file-list");
  await scroller.evaluate(element => { element.scrollTop = 0; });
  await page.waitForFunction(() => document.querySelector(".design-file-list")?.getAttribute("data-rendered-count"));
  await page.getByRole("treeitem", { name: "PRD-large.md" }).click();
  await page.locator(".design-large-document .cda-window").waitFor();
  await page.getByText("只读窗口 · 大文件按需读取", { exact: false }).waitFor();
  check("超大文本改用窗口接口", await page.evaluate(() => bug043.calls.some(call => call.command === "fs_perf_open_document" && call.relPath === "docs/PRD/PRD-large.md")));
  check("超大文本按目录元数据直接进入窗口", await page.evaluate(() =>
    bug043.calls.filter(call => call.command === "fs_read_file" && call.relPath === "docs/PRD/PRD-large.md").length), 0);
  check("超大文本首窗只读一段", await page.evaluate(() => bug043.calls.filter(call => call.command === "fs_perf_read_window").map(call => call.cursor)), ["0"]);
  check("超大文本窗口独立说明可见", await page.locator(".cda-window-note").isVisible());
  check("超大文本正文自动换行", await page.locator(".cda-window-text").evaluate(element => getComputedStyle(element).whiteSpace), "pre-wrap");
  const largeText = page.locator(".cda-window-text");
  await page.waitForFunction(() => !document.querySelector(".cda-window-text")?.classList.contains("scrollbar-active"));
  check("超大文本初始隐藏滚动条", await largeText.evaluate(element => element.classList.contains("scrollbar-active")), false);
  await largeText.evaluate(element => { element.scrollTop = 120; });
  await page.waitForFunction(() => document.querySelector(".cda-window-text")?.classList.contains("scrollbar-active"));
  check("超大文本实际滚动显示滚动条", await largeText.evaluate(element => element.classList.contains("scrollbar-active")));
  await page.waitForFunction(() => !document.querySelector(".cda-window-text")?.classList.contains("scrollbar-active"));
  check("超大文本停止 700ms 后隐藏滚动条", await largeText.evaluate(element => element.classList.contains("scrollbar-active")), false);
  await page.getByRole("button", { name: "下一段" }).click();
  await page.getByText("继续读取成功。", { exact: false }).waitFor();
  check("超大文本可继续下一窗口", await page.evaluate(() => bug043.calls.filter(call => call.command === "fs_perf_read_window").map(call => call.cursor)), ["0", "65536"]);
  await page.getByRole("button", { name: "上一段" }).click();
  await page.getByText("第一段仅按窗口读取。", { exact: false }).waitFor();
  check("超大文本可返回上一窗口", await page.locator(".cda-window-position").textContent(), "第 1 段");
  await page.getByRole("button", { name: "下一段" }).click();
  await page.getByText("继续读取成功。", { exact: false }).waitFor();
  check("返回后再前进复用窗口缓存", await page.evaluate(() => bug043.calls.filter(call => call.command === "fs_perf_read_window").map(call => call.cursor)), ["0", "65536"]);
  await page.getByRole("button", { name: "下一段" }).click();
  await page.getByText("第三段用于验证失败时保留当前窗口。", { exact: false }).waitFor();
  check("超大文本连续前进仍按游标读取", await page.evaluate(() => bug043.calls.filter(call => call.command === "fs_perf_read_window").map(call => call.cursor)), ["0", "65536", "131072"]);
  await page.evaluate(() => bug043.failWindow(true));
  await page.getByRole("button", { name: "下一段" }).click();
  await page.getByText(/RESPONSE_BUDGET_TOO_SMALL/).waitFor();
  check("窗口续读失败保留当前片段", await page.getByText("第三段用于验证失败时保留当前窗口。", { exact: false }).isVisible());
  check("窗口续读失败保留当前位置", await page.locator(".cda-window-position").textContent(), "第 3 段");
  await page.evaluate(() => bug043.failWindow(false));
  await page.getByRole("button", { name: "下一段" }).click();
  await page.getByText("末段读取成功。", { exact: false }).waitFor();
  check("窗口续读失败后可重试", await page.evaluate(() => bug043.calls.filter(call => call.command === "fs_perf_read_window").map(call => call.cursor)), ["0", "65536", "131072", "196608", "196608"]);
  await page.getByRole("button", { name: "上一段" }).click();
  await page.getByText("第三段用于验证失败时保留当前窗口。", { exact: false }).waitFor();
  check("末段返回上一片段", await page.locator(".cda-window-position").textContent(), "第 3 段");
  await page.getByRole("button", { name: "下一段" }).click();
  await page.getByText("末段读取成功。", { exact: false }).waitFor();
  for (let ordinal = 5; ordinal <= 33; ordinal++) {
    await page.getByRole("button", { name: "下一段" }).click();
    await page.getByText(`第 ${ordinal} 段用于验证有界缓存淘汰后的绝对段序。`, { exact: false }).waitFor();
  }
  check("缓存淘汰后第 33 段仍显示绝对段序", await page.locator(".cda-window-position").textContent(), "第 33 段");
  check("缓存淘汰后第 33 段正文正确", await page.getByText("第 33 段用于验证有界缓存淘汰后的绝对段序。", { exact: false }).isVisible());
  await screenshot("09-large-text-window");
  await page.getByRole("treeitem", { name: "PRD-001.md" }).click();
  await page.locator(".design-doc").waitFor();
  check("离开大文本后关闭读取租约", await page.evaluate(() =>
    bug043.calls.some(call => call.command === "fs_perf_close_document")));

  await page.waitForTimeout(750);
  await scroller.evaluate(element => { if (element.scrollTop !== 0) element.scrollTop = 0; });
  await page.waitForTimeout(750);
  await page.waitForFunction(() => !document.querySelector(".design-file-list")?.classList.contains("scrollbar-active"));
  await scroller.hover();
  await page.waitForTimeout(80);
  check("目录悬停不唤醒滚动条", await scroller.evaluate(element => element.classList.contains("scrollbar-active")), false);
  await page.mouse.wheel(0, 500);
  await page.waitForFunction(() => document.querySelector(".design-file-list")?.classList.contains("scrollbar-active"));
  check("目录实际滚动显示滚动条", await scroller.evaluate(element => element.classList.contains("scrollbar-active")));
  await screenshot("07-directory-scrollbar-active");
  await page.waitForFunction(() => !document.querySelector(".design-file-list")?.classList.contains("scrollbar-active"));
  check("目录停止 700ms 后隐藏滚动条", await scroller.evaluate(element => element.classList.contains("scrollbar-active")), false);
  await screenshot("08-directory-scrollbar-hidden");

  const tocScroller = page.locator(".design-toc-list");
  await tocScroller.evaluate(element => { element.scrollTop = 120; });
  await page.waitForFunction(() => document.querySelector(".design-toc-list")?.classList.contains("scrollbar-active"));
  check("嵌套目录滚动只唤醒自身滚动条", await tocScroller.evaluate(element =>
    element.classList.contains("scrollbar-active") && !document.querySelector(".design-file-list")?.classList.contains("scrollbar-active")));
  await screenshot("09-toc-scrollbar-active");
  await page.waitForFunction(() => !document.querySelector(".design-toc-list")?.classList.contains("scrollbar-active"));
  await scroller.evaluate(element => { element.scrollTop = 120; });
  await page.waitForFunction(() => document.querySelector(".design-file-list")?.classList.contains("scrollbar-active"));
  check("相邻目录滚动不串入章节列表", await scroller.evaluate(element =>
    element.classList.contains("scrollbar-active") && !document.querySelector(".design-toc-list")?.classList.contains("scrollbar-active")));

  await page.getByRole("button", { name: "界面与交互设计" }).click();
  await page.getByText("当前目录为空", { exact: true }).waitFor();
  check("UI 空分类不伪造文档", await page.getByText("暂无设计文档", { exact: true }).isVisible());
  check("分类切换读取各自目录", await page.evaluate(() => bug043.calls.filter(call => call.command === "fs_perf_dir_page").map(call => call.relPath)), ["docs/PRD", "docs/PRD", "docs/PRD", "docs/UI"]);

  await page.getByRole("button", { name: "技术实现方案" }).click();
  await page.getByRole("treeitem", { name: "ADR/" }).click();
  await page.getByRole("treeitem", { name: "ADR-001.md" }).waitFor();
  check("点击目录才读取下级", await page.evaluate(() => bug043.calls.filter(call => call.command === "fs_perf_dir_page").map(call => call.relPath)), ["docs/PRD", "docs/PRD", "docs/PRD", "docs/UI", "docs/LLD", "docs/LLD/ADR"]);
  await page.getByRole("treeitem", { name: "ADR-001.md" }).click();
  check("下级文件可按精确路径打开", (await page.locator(".design-current-path").textContent()).includes("docs/LLD/ADR/ADR-001.md"));
  await page.getByRole("button", { name: "数据库设计" }).click();
  await page.getByRole("treeitem", { name: "DB-001.md" }).click();
  check("第四个分类可独立打开文档", (await page.locator(".design-current-path").textContent()).includes("docs/DB/DB-001.md"));
  await screenshot("10-nested-directory-light-1440");

  await page.evaluate(() => { document.documentElement.dataset.theme = "dark"; });
  await screenshot("11-dark-1440");
  await page.setViewportSize({ width: 390, height: 844 });
  await page.goto(origin);
  await page.locator(".design-current-path").filter({ hasText: "PRD-001.md" }).waitFor();
  const paneToggle = page.locator(".design-topbar .pane-toggle");
  for (let attempt = 0; attempt < 2 && await paneToggle.getAttribute("aria-expanded") === "false"; attempt++) {
    await paneToggle.evaluate(element => element.click());
    await page.waitForTimeout(80);
  }
  await page.waitForFunction(() => document.querySelector(".design-topbar .pane-toggle")?.getAttribute("aria-expanded") === "true");
  await page.waitForTimeout(300);
  await page.locator(".design-file-head .design-file-pane-close").waitFor();
  check("窄屏资料目录可在浮层内关闭", await page.locator(".design-file-head .design-file-pane-close").getAttribute("aria-label"), "收起资料目录");
  await screenshot("12-narrow-open-390");
  await page.locator(".design-file-head .design-file-pane-close").click();
  check("窄屏可收起资料目录", await page.locator(".design-toc").isHidden());
  await screenshot("13-narrow-closed-390");
  check("页面无运行异常", errors, []);

  await page.setViewportSize({ width: 1440, height: 900 });
  await page.goto(origin + "/?deep=1");
  await page.locator(".design-current-path").filter({ hasText: "docs/DB/deep/DB-001.md" }).waitFor();
  await page.waitForFunction(() => bug043.calls.some(call => call.command === "fs_read_file" && call.relPath === "docs/DB/deep/DB-001.md"));
  check("深路径无需目录首屏即可打开", (await page.locator(".design-current-path").textContent()).includes("docs/DB/deep/DB-001.md"));
  check("深路径直接读取目标正文", await page.evaluate(() => bug043.calls.some(call => call.command === "fs_read_file" && call.relPath === "docs/DB/deep/DB-001.md")));
  await screenshot("14-deep-path-light-1440");
  await writeFile(`${outputDir}/results.json`, JSON.stringify({ engine: `Chrome ${browser.version()}`, checks, errors }, null, 2));
  console.log(`${checks.length} assertions passed`);
  await page.close();
} finally {
  await browser.close().catch(() => {});
  if (typeof server.closeAllConnections === "function") server.closeAllConnections();
  await new Promise(resolve => server.close(resolve));
}
