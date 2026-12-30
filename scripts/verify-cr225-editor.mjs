// CR-225 编码区 openidea 对齐验证（真实 CodeArea 组件 + 模拟 Tauri IPC + Vite 构建 + Playwright/Edge）。
// 覆盖：openidea 文件/目录 SVG 图标、IntelliJ Islands 浅深主题与语法配色、缩进参考线、
// 文件内搜索 Ctrl+F、项目内分组查找与定位到行、文件树复制/粘贴/复制路径/资源管理器定位/全部折叠、UI-SCROLL-001。
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import http from "node:http";
import { execSync } from "node:child_process";
import { chromium } from "file:///C:/Users/gaohu/AppData/Local/npm-cache/_npx/e41f203b7505f1fb/node_modules/playwright/index.mjs";

const rootDir = process.cwd();
const distDir = path.resolve("docs/tmp/cr225-harness-dist");
const shotDir = path.resolve("docs/Test/screenshots/cr225-software");
fs.mkdirSync(shotDir, { recursive: true });

console.log("[cr225] 构建真实组件验证夹具…");
execSync("npx vite build --config scripts/cr225-harness/vite.config.ts", { cwd: rootDir, stdio: "inherit" });

const checks = [];
const errors = [];
const shots = [];
const check = (name, ok) => {
  if (!ok) throw new Error("FAIL: " + name);
  checks.push(name);
};

const mime = { ".html": "text/html; charset=utf-8", ".js": "application/javascript; charset=utf-8", ".css": "text/css; charset=utf-8", ".svg": "image/svg+xml", ".json": "application/json" };
const publicDir = path.join(rootDir, "public");
const server = http.createServer((req, res) => {
  const urlPath = decodeURIComponent((req.url || "/").split("?")[0]);
  const rel = urlPath === "/" ? "index.html" : urlPath.replace(/^\/+/, "");
  const distPath = path.join(distDir, rel);
  const pubPath = path.join(publicDir, rel);
  const chosen = distPath.startsWith(distDir) && fs.existsSync(distPath) && fs.statSync(distPath).isFile() ? distPath
    : pubPath.startsWith(publicDir) && fs.existsSync(pubPath) && fs.statSync(pubPath).isFile() ? pubPath : null;
  if (chosen) {
    res.writeHead(200, { "Content-Type": mime[path.extname(chosen)] || "application/octet-stream" });
    fs.createReadStream(chosen).pipe(res);
  } else if (rel === "favicon.ico") {
    res.writeHead(204); res.end();
  } else {
    res.writeHead(404); res.end("not found");
  }
});
await new Promise(resolve => server.listen(0, "127.0.0.1", resolve));
const baseUrl = `http://127.0.0.1:${server.address().port}/`;

const edgePath = ["C:/Program Files (x86)/Microsoft/Edge/Application/msedge.exe", "C:/Program Files/Microsoft/Edge/Application/msedge.exe"].find(p => fs.existsSync(p));
assert.ok(edgePath, "Edge executable required");
const browser = await chromium.launch({ executablePath: edgePath, headless: true, ignoreDefaultArgs: ["--hide-scrollbars"] });
const page = await browser.newPage({ viewport: { width: 1440, height: 900 } });
page.on("pageerror", e => errors.push(e.message));
page.on("console", m => { if (m.type() === "error") errors.push("console: " + m.text()); });

await page.addInitScript(() => {
  window.__TAURI_INTERNALS__ = { mock: true };
  const listeners = {};
  window.__cr225Listen = async (name, cb) => { (listeners[name] ||= []).push(cb); return () => {}; };
  window.__cr225Revealed = [];
  window.__cr225Clipboard = [];
  try {
    Object.defineProperty(Navigator.prototype, "clipboard", {
      configurable: true,
      get: () => ({ writeText: async (text) => { window.__cr225Clipboard.push(text); } }),
    });
  } catch { /* 回退 execCommand 由组件处理 */ }

  const root = "D:/demo-editor";
  const files = {};
  const dirs = {};
  const abs = (rel) => (rel ? `${root}/${rel}` : root);
  const relOf = (p) => {
    let s = String(p || "").replace(/\\/g, "/").replace(/\/+$/, "");
    if (s.toLowerCase() === root.toLowerCase()) return "";
    if (s.toLowerCase().startsWith(root.toLowerCase() + "/")) s = s.slice(root.length + 1);
    return s;
  };
  const addDir = (rel, entries) => { dirs[rel] = entries.map(([name, isDir]) => ({ name, isDir })); };
  const setFile = (rel, content) => { files[abs(rel)] = content; };
  const addEntry = (dirRel, name, isDir) => { (dirs[dirRel] ||= []).push({ name, isDir }); };
  const removeEntry = (dirRel, name) => { dirs[dirRel] = (dirs[dirRel] || []).filter(e => e.name !== name); };
  const parentRel = (rel) => { const i = rel.lastIndexOf("/"); return i < 0 ? "" : rel.slice(0, i); };

  const payService = ["package com.demo.pay;", "", "public interface PayService {", "    void charge(String orderId);", "}"].join("\n");
  const payController = [
    "package com.demo.pay;",
    "",
    "import java.util.List;",
    "",
    "/** 支付控制器：TODO 搜索定位示例 */",
    "public class PayController {",
    "    private final PayService payService;",
    "",
    "    public PayController(PayService payService) {",
    "        this.payService = payService;",
    "    }",
    "",
    "    public void checkout(String orderId) {",
    "        if (orderId == null) {",
    "            throw new IllegalArgumentException(\"orderId\");",
    "        }",
    "        PayService service = this.payService;",
    "        service.charge(orderId);",
    "        service.charge(orderId + \"-retry\");",
    "    }",
    "}",
    ...Array.from({ length: 40 }, (_, i) => `// filler line ${i + 1}`),
  ].join("\n");
  const appTs = [
    "// TODO: 查找命中测试",
    "export interface Order {",
    "  id: string;",
    "  amount: number;",
    "}",
    "",
    "export function calculate(order: Order): number {",
    "  const base = order.amount;",
    "  return base * 1.1;",
    "}",
    "",
    "// TODO: 第二处命中",
  ].join("\n");

  addDir("", [["src", true], [".github", true], ["app.ts", false], ["data.json", false], ["script.py", false], ["README.md", false], ["notes.unknownext", false], ["main.rs", false], ["index.html", false]]);
  addDir("src", [["main", true], ["test", true]]);
  addDir("src/main", [["java", true], ["resources", true]]);
  addDir("src/test", [["java", true]]);
  addDir("src/test/java", [["PayServiceTest.java", false]]);
  addDir("src/main/resources", [["application.yml", false]]);
  addDir("src/main/java", [["com", true]]);
  addDir("src/main/java/com", [["demo", true]]);
  addDir("src/main/java/com/demo", [["PayController.java", false], ["PayService.java", false]]);
  addDir(".github", [["workflows", true]]);
  addDir(".github/workflows", [["ci.yml", false]]);
  setFile("src/main/java/com/demo/PayController.java", payController);
  setFile("src/main/java/com/demo/PayService.java", payService);
  setFile("src/test/java/PayServiceTest.java", "package com.demo.pay;\nclass PayServiceTest {}\n");
  setFile("src/main/resources/application.yml", "server:\n  port: 8080\n  servlet:\n    context-path: /api\n");
  setFile(".github/workflows/ci.yml", "name: CI\non: [push]\n");
  setFile("app.ts", appTs);
  setFile("data.json", "{\n  \"name\": \"demo\",\n  \"items\": [\n    1,\n    2\n  ]\n}\n");
  setFile("script.py", "def hello(name):\n    return f'hi {name}'\n");
  setFile("README.md", "# Demo\n\nTODO 编写说明\n");
  setFile("notes.unknownext", "plain text\n");
  setFile("main.rs", "fn main() {\n    println!(\"hi\");\n}\n");
  setFile("index.html", "<!doctype html>\n<html>\n<body>\n  <h1>Hi</h1>\n</body>\n</html>\n");
  let revision = 1;

  window.__cr225IPC = async (cmd, args = {}) => {
    if (cmd === "get_setting" || cmd === "set_setting") return null;
    if (cmd === "app_data_dir") return "D:/data";
    if (cmd === "get_theme") return "light";
    if (cmd === "fs_perf_dir_page") {
      const rel = relOf(args.relPath);
      const list = dirs[rel] || [];
      return {
        items: list.map(e => ({ name: e.name, path: abs(rel ? `${rel}/${e.name}` : e.name), isDir: e.isDir, size: e.isDir ? null : (files[abs(rel ? `${rel}/${e.name}` : e.name)] || "").length })),
        nextCursor: null, directoryRevision: `rev-${revision}`, complete: true,
      };
    }
    if (cmd === "fs_perf_open_document") {
      const content = files[args.path] ?? "";
      return { docId: args.path, revision: "r1", sizeBytes: String(content.length), encoding: "utf-8", initialCursor: "0" };
    }
    if (cmd === "fs_perf_read_window") {
      const content = files[args.docId] ?? "";
      return { text: content, nextCursor: null, eof: true, sourceStartByte: "0", sourceEndByte: String(content.length), canonicalStartByte: "0", canonicalEndByte: String(content.length), sourceHash: "0".repeat(64) };
    }
    if (cmd === "fs_perf_close_document" || cmd === "fs_perf_release_file") return null;
    if (cmd === "fs_read_file") return files[args.path] ?? "";
    if (cmd === "fs_list_tree") return Object.keys(files).map(p => ({ name: p.split("/").pop(), path: p, isDir: false, size: files[p].length }));
    if (cmd === "fs_perf_search_start") {
      const q = String(args.query || "").toLowerCase();
      const hits = [];
      for (const [p, content] of Object.entries(files)) {
        content.split(/\r?\n/).forEach((line, i) => { if (line.toLowerCase().includes(q)) hits.push({ path: p, lineNo: i + 1, lineText: line.slice(0, 200) }); });
      }
      window.__cr225SearchHits = hits;
      window.__cr225SearchDone = false;
      return null;
    }
    if (cmd === "fs_perf_search_poll") {
      const hits = window.__cr225SearchHits || [];
      const done = window.__cr225SearchDone === true;
      window.__cr225SearchDone = true;
      return { batches: done ? [] : [{ seq: 1, hits }], status: "done", error: null, files: Object.keys(files).length, bytes: Object.values(files).reduce((n, v) => n + v.length, 0), skipped: 0, limited: false };
    }
    if (cmd === "fs_perf_cancel") return true;
    if (cmd === "fs_path_exists") { const rel = relOf(args.relPath); return files[abs(rel)] != null || dirs[rel] != null; }
    if (cmd === "fs_copy_path") {
      const fromAbs = String(args.fromRel).replace(/\\/g, "/");
      const toAbs = String(args.toRel).replace(/\\/g, "/");
      if (files[fromAbs] == null) throw new Error("源文件不存在（mock）");
      files[toAbs] = files[fromAbs];
      addEntry(parentRel(relOf(toAbs)), toAbs.split("/").pop(), false);
      revision++;
      window.__cr225LastCopy = { fromRel: args.fromRel, toRel: args.toRel };
      return null;
    }
    if (cmd === "fs_rename") {
      const fromAbs = String(args.fromRel).replace(/\\/g, "/");
      const toAbs = String(args.toRel).replace(/\\/g, "/");
      if (files[fromAbs] == null) throw new Error("源文件不存在（mock）");
      files[toAbs] = files[fromAbs]; delete files[fromAbs];
      const fromRel = relOf(fromAbs), toRel = relOf(toAbs);
      removeEntry(parentRel(fromRel), fromRel.split("/").pop());
      addEntry(parentRel(toRel), toRel.split("/").pop(), false);
      revision++;
      return null;
    }
    if (cmd === "fs_delete_path") {
      const absPath = String(args.relPath).replace(/\\/g, "/");
      delete files[absPath];
      const rel = relOf(absPath);
      removeEntry(parentRel(rel), rel.split("/").pop());
      revision++;
      return null;
    }
    if (cmd === "fs_create_file" || cmd === "fs_create_dir") {
      const rel = relOf(args.relPath);
      if (cmd === "fs_create_file") files[abs(rel)] = "";
      addEntry(parentRel(rel), rel.split("/").pop(), cmd === "fs_create_dir");
      revision++;
      return null;
    }
    if (cmd === "fs_reveal_path") { window.__cr225Revealed.push(args.relPath); return null; }
    if (cmd.startsWith("fs_perf_save_")) return { requestId: "r", submittedRevision: "r1", phase: "committed", nextSeq: 1, writtenBytes: "0", sourceHash: "0".repeat(64), sourceBytes: "0", committedRevision: "r1", cancelTooLate: false, needsRecovery: false, error: null };
    if (cmd === "lsp_plugins_state") return [];
    if (cmd === "lsp_plugin_state") return { id: args.pluginId, installed: false, managed: true, phase: "missing", version: "", dir: "", envSummary: "", error: "", progress: null };
    if (cmd === "lsp_status") return { supported: false, pluginId: null, pluginName: null, status: "unsupported", progressMessage: null, progressPercent: null, supportsImplementation: false, supportsDecompile: false };
    if (cmd === "lsp_sync_document" || cmd === "lsp_shutdown_root") return null;
    if (cmd === "lsp_prewarm") return false;
    if (cmd === "lsp_navigate") return { engineReady: false, pluginId: null, status: "unsupported", message: null, targets: [] };
    if (cmd === "lsp_hover") return null;
    return null;
  };
});

await page.goto(baseUrl, { waitUntil: "load" });
await page.waitForSelector(".cda-tree-row", { timeout: 15000 });
await page.waitForTimeout(300);

check("根目录懒加载渲染 9 行", (await page.locator(".cda-tree-row").count()) === 9);

// 1. openidea 图标映射
const iconOf = async (name) => page.locator(".cda-tree-row", { hasText: name }).first().locator(".oe-icon").first().getAttribute("data-icon");
check("app.ts 使用 openidea TypeScript 文件图标", (await iconOf("app.ts")) === "file-ts");
check("README.md 使用 openidea Markdown 文件图标", (await iconOf("README.md")) === "file-md");
check("未知扩展名使用 openidea unknown 文件图标", (await iconOf("notes.unknownext")) === "file-unknown");
check(".github 目录使用 openidea GitHub 目录图标", (await iconOf(".github")) === "folder-github");
check("根目录普通目录使用 openidea folder 图标", (await iconOf("src")) === "folder");
await page.locator(".cda-tree-row", { hasText: "src" }).first().click();
await page.locator(".cda-tree-row", { hasText: "main" }).first().click();
check("src/main 识别为源码根目录图标", (await iconOf("main")) === "folder-source");
await page.locator(".cda-tree-row", { hasText: "java" }).first().click();
check("src/main/java 识别为源码根目录图标", (await iconOf("java")) === "folder-source");
check("文件树图标为内联 SVG（含浅/深两套彩色变体）", (await page.locator(".cda-tree-row .oe-icon[data-icon='file-ts']").first().locator("g").count()) >= 2);
await page.screenshot({ path: path.join(shotDir, "01-tree-icons-expanded.png") });
shots.push("01-tree-icons-expanded.png");

// 2. 打开 Java 文件：IntelliJ Islands 浅色主题、语法配色、缩进参考线
await page.locator(".cda-tree-row", { hasText: "com" }).first().click();
await page.locator(".cda-tree-row", { hasText: "demo" }).first().click();
await page.locator(".cda-tree-row", { hasText: "PayController.java" }).first().dblclick();
await page.waitForSelector(".cm-content", { timeout: 10000 });
await page.waitForTimeout(400);
check("编辑器渲染 Java 正文", (await page.locator(".cm-content").textContent()).includes("class PayController"));
const themeInfo = await page.evaluate(() => {
  const editor = document.querySelector(".cda-editor .cm-editor");
  const gutter = document.querySelector(".cm-gutters");
  const spans = [...document.querySelectorAll(".cm-content .cm-line span")].map(s => getComputedStyle(s).color);
  const guide = document.querySelector(".cm-ed-guides");
  const activeTab = document.querySelector(".cda-tab.active");
  const activeLine = document.querySelector(".cm-activeLine");
  return {
    bg: editor ? getComputedStyle(editor).backgroundColor : "",
    fg: editor ? getComputedStyle(editor).color : "",
    gutterBg: gutter ? getComputedStyle(gutter).backgroundColor : "",
    gutterBorder: gutter ? getComputedStyle(gutter).borderRightColor : "",
    colors: [...new Set(spans)],
    guide: !!guide,
    tabBg: activeTab ? getComputedStyle(activeTab).backgroundColor : "",
    activeLineBg: activeLine ? getComputedStyle(activeLine).backgroundColor : "",
  };
});
check("浅色主题编辑器背景为 Islands Light 白色", themeInfo.bg === "rgb(255, 255, 255)");
check("浅色主题文字主色为 #080808", themeInfo.fg === "rgb(8, 8, 8)");
check("行号 gutter 背景与编辑器岛屿一致且有细分隔线", themeInfo.gutterBg === "rgb(255, 255, 255)" && themeInfo.gutterBorder === "rgb(235, 236, 240)");
check("Java 语法高亮产生 IntelliJ 风格配色（关键字/字符串/注释）", themeInfo.colors.includes("rgb(0, 51, 179)") && themeInfo.colors.includes("rgb(6, 125, 23)") && themeInfo.colors.includes("rgb(140, 140, 140)"));
check("缩进参考线装饰生效", themeInfo.guide);
check("当前行高亮为 Islands Light 浅蓝", themeInfo.activeLineBg === "rgb(245, 248, 254)");
check("页签选中底色为 openidea 浅蓝", themeInfo.tabBg === "rgb(227, 235, 254)");
await page.screenshot({ path: path.join(shotDir, "02-editor-light-theme.png") });
shots.push("02-editor-light-theme.png");

// 3. 文件内搜索 Ctrl+F + 搜索高亮
await page.locator(".cm-content").click();
await page.keyboard.press("Control+f");
await page.waitForSelector(".cm-panel.cm-search", { timeout: 5000 });
await page.locator(".cm-panel.cm-search .cm-textfield").first().fill("charge");
await page.keyboard.press("Enter");
await page.waitForTimeout(300);
check("Ctrl+F 文件内搜索高亮命中", (await page.locator(".cm-searchMatch").count()) >= 2);
await page.screenshot({ path: path.join(shotDir, "03-editor-find-in-file.png") });
shots.push("03-editor-find-in-file.png");
await page.keyboard.press("Escape");
await page.waitForTimeout(150);

// 4. 项目内查找：按文件分组 + 命中高亮 + 点击定位到行
await page.locator("button[aria-label='搜索文件内容']").click();
await page.waitForSelector(".cda-find", { timeout: 5000 });
await page.locator(".cda-find-input").fill("TODO");
await page.keyboard.press("Enter");
await page.waitForSelector(".cda-find-hit", { timeout: 8000 });
await page.waitForTimeout(300);
const groupCount = await page.locator(".cda-find-group").count();
const hitCount = await page.locator(".cda-find-hit").count();
const markCount = await page.locator(".cda-find-mark").count();
const findStatus = await page.locator(".cda-find-status").textContent();
check("项目内查找按文件分组（3 组 / 4 处命中）", groupCount === 3 && hitCount === 4);
check("项目内查找命中关键词高亮标记", markCount >= 4);
check("项目内查找状态展示匹配统计", findStatus.includes("搜索完成") && findStatus.includes("4 处匹配"));
await page.screenshot({ path: path.join(shotDir, "04-project-find-grouped.png") });
shots.push("04-project-find-grouped.png");
await page.locator(".cda-find-group", { hasText: "app.ts" }).locator(".cda-find-hit").first().click();
await page.waitForTimeout(600);
check("点击查找结果打开对应文件 app.ts", (await page.locator(".cda-tab.active").textContent()).includes("app.ts"));
check("点击查找结果定位到命中行并高亮", (await page.locator(".cda-line-hl").count()) === 1);
check("定位行内容为命中行（TODO）", (await page.locator(".cda-line-hl").textContent()).includes("TODO"));
await page.screenshot({ path: path.join(shotDir, "05-project-find-jump-line.png") });
shots.push("05-project-find-jump-line.png");

// UI-SCROLL-001：项目查找结果容器（新滚动区）实际滚动显示、停止 700ms 后隐藏且宽度不变
await page.locator(".cda-find-input").fill("filler");
await page.keyboard.press("Enter");
await page.waitForFunction(() => document.querySelectorAll(".cda-find-hit").length >= 30, { timeout: 8000 });
await page.waitForTimeout(250);
const scrollState = async () => page.evaluate(() => {
  const el = document.querySelector(".cda-find-results");
  return { active: el.classList.contains("scrollbar-active"), width: el.clientWidth, scrollable: el.scrollHeight > el.clientHeight };
});
const beforeFindScroll = await scrollState();
check("UI-SCROLL-001 项目查找结果区初始静止隐藏滚动条且内容可滚动", !beforeFindScroll.active && beforeFindScroll.scrollable);
await page.evaluate(() => { const el = document.querySelector(".cda-find-results"); el.scrollTop = 180; el.dispatchEvent(new Event("scroll")); });
await page.waitForTimeout(120);
const duringFindScroll = await scrollState();
check("UI-SCROLL-001 项目查找结果区滚动时显示滚动条且宽度不变", duringFindScroll.active && duringFindScroll.width === beforeFindScroll.width);
await page.screenshot({ path: path.join(shotDir, "05c-project-find-scroll-active.png") });
shots.push("05c-project-find-scroll-active.png");
await page.waitForTimeout(900);
const afterFindScroll = await scrollState();
check("UI-SCROLL-001 项目查找结果区停止滚动后自动隐藏滚动条", !afterFindScroll.active);
await page.screenshot({ path: path.join(shotDir, "05b-project-find-scroll.png") });
shots.push("05b-project-find-scroll.png");
await page.locator("button[aria-label='搜索文件内容']").click();
await page.waitForTimeout(200);

// 5. 深色主题：编辑器背景、语法配色、图标深色变体、页签选中
await page.evaluate(() => { document.documentElement.dataset.theme = "dark"; });
await page.waitForTimeout(450);
const darkInfo = await page.evaluate(() => {
  const editor = document.querySelector(".cda-editor .cm-editor");
  const spans = [...document.querySelectorAll(".cm-content .cm-line span")].map(s => getComputedStyle(s).color);
  const tsIcon = document.querySelector(".cda-tree-row .oe-icon[data-icon='file-ts']");
  const lightG = tsIcon?.querySelector(".oe-light");
  const darkG = tsIcon?.querySelector(".oe-dark");
  const activeTab = document.querySelector(".cda-tab.active");
  const activeLine = document.querySelector(".cm-activeLine");
  return {
    bg: editor ? getComputedStyle(editor).backgroundColor : "",
    colors: [...new Set(spans)],
    lightDisplay: lightG ? getComputedStyle(lightG).display : "missing",
    darkDisplay: darkG ? getComputedStyle(darkG).display : "missing",
    tabBg: activeTab ? getComputedStyle(activeTab).backgroundColor : "",
    activeLineBg: activeLine ? getComputedStyle(activeLine).backgroundColor : "",
  };
});
check("深色主题编辑器背景为 Islands Dark #191a1c", darkInfo.bg === "rgb(25, 26, 28)");
check("深色主题语法配色切换为 Darcula 关键字/函数", darkInfo.colors.includes("rgb(207, 142, 109)") && darkInfo.colors.includes("rgb(86, 168, 245)"));
check("深色主题彩色文件图标切换为 _dark 变体", darkInfo.lightDisplay === "none" && darkInfo.darkDisplay !== "none");
check("深色主题当前行与页签选中色对齐 Islands Dark", darkInfo.activeLineBg === "rgb(31, 32, 36)" && darkInfo.tabBg === "rgb(46, 77, 137)");
await page.screenshot({ path: path.join(shotDir, "06-editor-dark-theme.png") });
shots.push("06-editor-dark-theme.png");
await page.evaluate(() => { document.documentElement.dataset.theme = "light"; });
await page.waitForTimeout(350);

// 6. 文件树右键菜单与操作：复制 / 粘贴 / 复制绝对路径 / 资源管理器定位 / 全部折叠
await page.locator(".cda-tree-row", { hasText: "app.ts" }).first().click({ button: "right" });
await page.waitForSelector(".ft-menu", { timeout: 5000 });
const menuText = await page.locator(".ft-menu").textContent();
for (const label of ["在编辑器中打开", "剪切", "复制", "复制绝对路径", "复制相对路径", "复制文件名", "重命名", "删除", "在资源管理器中显示", "从磁盘重新加载"]) {
  check(`文件右键菜单包含「${label}」`, menuText.includes(label));
}
await page.screenshot({ path: path.join(shotDir, "07-tree-context-menu.png") });
shots.push("07-tree-context-menu.png");
await page.locator(".ft-menu-item", { hasText: /^复制$/ }).click();
await page.waitForTimeout(150);
await page.locator(".cda-tree-row", { hasText: "src" }).first().click({ button: "right" });
await page.waitForSelector(".ft-menu", { timeout: 5000 });
const pasteItem = page.locator(".ft-menu-item", { hasText: "粘贴" }).first();
check("复制后目录右键「粘贴」可用", !(await pasteItem.isDisabled()));
await pasteItem.click();
await page.waitForTimeout(700);
check("粘贴调用 fs_copy_path 生成 src/app.ts", await page.evaluate(() => window.__cr225LastCopy?.toRel === "D:/demo-editor/src/app.ts"));
check("粘贴后文件树刷新出现 src 下的 app.ts 行", (await page.locator(".cda-tree-row", { hasText: "app.ts" }).count()) >= 2);
await page.locator('.cda-tree-row[title="D:/demo-editor/app.ts"]').click({ button: "right" });
await page.waitForSelector(".ft-menu", { timeout: 5000 });
await page.locator(".ft-menu-item", { hasText: "复制绝对路径" }).click();
await page.waitForTimeout(250);
const clipboard = await page.evaluate(() => window.__cr225Clipboard);
check("复制绝对路径写入系统剪贴板（D:/demo-editor/app.ts）", clipboard.includes("D:/demo-editor/app.ts"));
await page.locator('.cda-tree-row[title="D:/demo-editor/app.ts"]').click({ button: "right" });
await page.waitForSelector(".ft-menu", { timeout: 5000 });
await page.locator(".ft-menu-item", { hasText: "在资源管理器中显示" }).click();
await page.waitForTimeout(250);
check("资源管理器定位调用 fs_reveal_path", await page.evaluate(() => window.__cr225Revealed[0] === "D:/demo-editor/app.ts"));
await page.locator("button[aria-label='文件树更多操作']").click();
await page.waitForSelector(".ft-menu", { timeout: 5000 });
check("目录空白区菜单包含「全部折叠」", (await page.locator(".ft-menu").textContent()).includes("全部折叠"));
await page.locator(".ft-menu-item", { hasText: "全部折叠" }).click();
await page.waitForTimeout(300);
check("全部折叠后仅保留根目录 9 行", (await page.locator(".cda-tree-row").count()) === 9);
await page.screenshot({ path: path.join(shotDir, "08-tree-collapsed.png") });
shots.push("08-tree-collapsed.png");

await browser.close();
server.close();
if (errors.length) console.error("PAGE ERRORS:", errors);
check("全程零未捕获页面异常", errors.length === 0);

const result = {
  version: "CR-225-software",
  executedAt: new Date().toISOString(),
  passed: checks.length,
  failed: 0,
  errors,
  checks,
  screenshots: shots.map(s => `docs/Test/screenshots/cr225-software/${s}`),
};
fs.writeFileSync(path.resolve("docs/Test/cr225-software-results.json"), JSON.stringify(result, null, 2));
console.log(`CR-225 software verify PASSED: ${checks.length}/${checks.length}, errors=${errors.length}`);
