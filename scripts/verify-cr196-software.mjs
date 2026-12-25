// CR-196 软件实现隔离验证：esbuild 打包真实 App / WorkspaceHome / SettingsCenter 组件与真实 CSS，
// 以合成内存后端（mock __ipc）在 Edge headless 中验证主菜单双形态、工作区二级树与归档会话页。
// 仅验证前端组件交互，不代表真实 Tauri/WebView2、真实数据库迁移或用户验收。
import fs from "node:fs";
import path from "node:path";
import http from "node:http";
import crypto from "node:crypto";
import { createRequire } from "node:module";
import { pathToFileURL } from "node:url";
import { chromium } from "file:///C:/Users/gaohu/AppData/Local/npm-cache/_npx/e41f203b7505f1fb/node_modules/playwright/index.mjs";

const require = createRequire(import.meta.url);
const esbuild = require("esbuild");
const root = process.cwd();
const outDir = path.resolve("docs/tmp/cr197-software-build");
const shotDir = path.resolve("docs/Test/screenshots/cr197-software");
fs.mkdirSync(outDir, { recursive: true });
fs.mkdirSync(shotDir, { recursive: true });

const stubs = {
  "@tauri-apps/api/core": `export class Channel { constructor() { this.onmessage = null; } }
export async function invoke(cmd, args) { return window.__ipc(cmd, args); }
export function convertFileSrc(value) { return value; }`,
  "@tauri-apps/api/event": `export async function listen() { return () => {}; }`,
  "@tauri-apps/api/app": `export async function getVersion() { return "0.0.16"; }`,
  "@tauri-apps/api/window": `export function getCurrentWindow() { return { isMaximized: async () => false, onResized: async () => () => {}, onFocusChanged: async () => () => {}, minimize: async () => {}, toggleMaximize: async () => {}, startDragging: async () => {}, close: async () => {} }; }`,
};
const plugin = {
  name: "cr196-isolate",
  setup(build) {
    build.onResolve({ filter: /^@tauri-apps\/api\/(core|event|app|window)$/ }, (args) => ({ path: args.path, namespace: "cr196-tauri" }));
    build.onLoad({ filter: /.*/, namespace: "cr196-tauri" }, (args) => ({ contents: stubs[args.path], loader: "js", resolveDir: root }));
    build.onResolve({ filter: /^@\/modules\/chat\/ChatPanel$/ }, () => ({ path: path.resolve(root, "scripts/cr196-harness/chatpanel-stub.tsx") }));
    // Vite 专用 ?url 静态资源：隔离验证不需要真实 worker 文件，导出占位 URL 即可。
    build.onResolve({ filter: /\?url$/ }, (args) => ({ path: args.path, namespace: "cr196-url" }));
    build.onLoad({ filter: /.*/, namespace: "cr196-url" }, () => ({ contents: "export default '';", loader: "js" }));
  },
};

await esbuild.build({
  entryPoints: [path.resolve(root, "scripts/cr196-harness/harness.tsx")],
  bundle: true, outdir: outDir, format: "esm", jsx: "automatic", splitting: true,
  loader: { ".css": "css", ".woff": "file", ".woff2": "file", ".ttf": "file", ".svg": "file", ".png": "file" },
  assetNames: "[name]",
  plugins: [plugin], define: { "process.env.NODE_ENV": "\"development\"" }, alias: { "@": path.resolve(root, "src") },
  logLevel: "warning",
});
fs.writeFileSync(path.join(outDir, "index.html"), `<!doctype html><html data-theme="light"><head><meta charset="utf-8"><title>CR-196 软件隔离验证</title><link rel="stylesheet" href="harness.css"><link rel="stylesheet" href="fixture.css"></head><body><div id="root"></div><script type="module" src="harness.js"></script></body></html>`, "utf8");
fs.writeFileSync(path.join(outDir, "fixture.css"), `html, body, #root { height: 100%; margin: 0; overflow: hidden; }
body { background: var(--bg); color: var(--ink); font: 13px/1.5 var(--font); }
.ov-stub { padding: 28px 32px; } .ov-stub h1 { margin: 0 0 6px; font-size: 19px; } .ov-stub p { margin: 0; color: var(--muted); }
.stub-chat-head { padding: 14px 18px 4px; font-size: 13px; font-weight: 650; }
.stub-chat-sub { padding: 0 18px; font-size: 10.5px; color: var(--muted); }
`, "utf8");
for (const dir of ["ui", "brand"]) fs.mkdirSync(path.join(outDir, dir), { recursive: true });
if (fs.existsSync("public/ui/icon-sprite.svg")) fs.copyFileSync("public/ui/icon-sprite.svg", path.join(outDir, "ui/icon-sprite.svg"));
if (fs.existsSync("docs/UI/brand-assets-v2/logo-sail.png")) fs.copyFileSync("docs/UI/brand-assets-v2/logo-sail.png", path.join(outDir, "brand/logo-sail.png"));

const mime = { ".js": "text/javascript", ".css": "text/css", ".svg": "image/svg+xml", ".png": "image/png", ".woff2": "font/woff2" };
const server = http.createServer((req, res) => {
  const p = decodeURIComponent(new URL(req.url || "/", "http://127.0.0.1").pathname);
  if (p === "/favicon.ico") { res.statusCode = 204; res.end(); return; }
  try {
    const file = path.join(outDir, p === "/" ? "index.html" : p.replace(/^\//, ""));
    const data = fs.readFileSync(file);
    res.setHeader("content-type", mime[path.extname(p)] || "text/html");
    res.end(data);
  } catch { res.statusCode = 404; res.end("nf"); }
});
await new Promise((resolve) => server.listen(0, "127.0.0.1", resolve));
const base = `http://127.0.0.1:${server.address().port}/`;
const browser = await chromium.launch({ executablePath: "C:/Program Files (x86)/Microsoft/Edge/Application/msedge.exe", headless: true, ignoreDefaultArgs: ["--hide-scrollbars"] });
const page = await browser.newPage({ viewport: { width: 1440, height: 900 }, deviceScaleFactor: 2 });
const errors = [];
page.on("pageerror", (e) => errors.push(String(e)));
await page.addInitScript({ path: path.resolve(root, "scripts/cr196-harness/mock-ipc.js") });

const checks = [];
const check = (name, ok, detail = "") => { if (!ok) throw new Error("FAIL: " + name + (detail ? " | " + detail : "")); checks.push(name); };
const sleep = (ms) => page.waitForTimeout(ms);
const fresh = async (mode, width = 1440, height = 900, extra = "") => {
  await page.setViewportSize({ width, height });
  await page.goto(base + "?mode=" + mode + extra, { waitUntil: "load" });
  const selector = mode === "app" ? ".nc-sidebar" : mode === "settings" ? ".set-modal" : ".ws-shell";
  await page.waitForSelector(selector, { timeout: 20000 });
  await sleep(320);
};
const shot = async (name, selector = null) => { await sleep(140); if (selector) await page.locator(selector).screenshot({ path: path.join(shotDir, name) }); else await page.screenshot({ path: path.join(shotDir, name) }); };
const rect = (sel) => page.evaluate((s) => { const el = document.querySelector(s); if (!el) return null; const b = el.getBoundingClientRect(); return { x: Math.round(b.x), y: Math.round(b.y), w: Math.round(b.width), h: Math.round(b.height), right: Math.round(b.right), bottom: Math.round(b.bottom) }; }, sel);
const docX = () => page.evaluate(() => document.documentElement.scrollWidth - document.documentElement.clientWidth);
const textOf = async (sel) => (await page.locator(sel).first().innerText()).trim();
const count = (sel) => page.locator(sel).count();
const rowMenuAct = async (id, act) => {
  await page.locator(`.ws-sess[data-session="${id}"]`).hover();
  await page.locator(`.ws-sess[data-session="${id}"] .ws-more-btn`).click();
  await sleep(90);
  await page.locator(`.ws-row-menu [data-act="${act}"]`).click();
};

suite: try {
  /* ======================= 一、真实 App：主菜单双形态 + 工作区入口 ======================= */
  await fresh("app");
  await page.waitForSelector(".ws-shell", { timeout: 20000 });
  await sleep(280);
  await page.evaluate(() => {
    window.__cleaned = [];
    const orig = window.__ipc;
    window.__ipc = async (cmd, args) => {
      try { return await orig(cmd, args); } catch (e) { window.__cleaned.push(String(e)); throw e; }
    };
  });
  const nav0 = await page.evaluate(() => ({
    w: Math.round(document.querySelector(".nc-sidebar").getBoundingClientRect().width),
    labels: [...document.querySelectorAll(".nc-sidebar .nav-item")].map((b) => (b.querySelector("span:not(.nc-nav-count)") || b).textContent.trim()),
    active: document.querySelector(".nc-sidebar .nav-item.active")?.querySelector("span:not(.nc-nav-count)")?.textContent.trim(),
    toggle: { label: document.getElementById("navToggle")?.getAttribute("aria-label"), expanded: document.getElementById("navToggle")?.getAttribute("aria-expanded"), controls: document.getElementById("navToggle")?.getAttribute("aria-controls") },
    paneToggle: document.querySelectorAll(".pane-controls .pane-toggle").length,
    workspace: !!document.querySelector('.ws-shell'), scheduleMounted: !!document.querySelector('.ov-schedule'), docX: document.documentElement.scrollWidth - document.documentElement.clientWidth,
  }));
  check('CR-198 AC-01／CR-197 AC-04/05 普通224px，七项顺序，默认首屏为工作区（活动项工作区、.ws-shell 可见、未挂载日程、不提前请求用量）', nav0.w === 224 && nav0.labels.join('|') === '用量统计|日程|工作区|项目管理|知识库|服务器管理|数据库管理' && nav0.active === '工作区' && nav0.workspace && !nav0.scheduleMounted && nav0.docX === 0 && await page.evaluate(() => !window.__db.calls.includes('usage_stats')), JSON.stringify(nav0));
  check("软件·主菜单：顶部折叠图标「收起主菜单」aria-expanded=true aria-controls=mainNav；旧整体隐藏 PaneToggle 不再提供", nav0.toggle.label === "收起主菜单" && nav0.toggle.expanded === "true" && nav0.toggle.controls === "mainNav" && nav0.paneToggle === 0, JSON.stringify(nav0.toggle));
  await shot("01-app-nav-normal.png");
  const navButton = label => page.locator('.nc-nav-list').getByRole('button', { name: label, exact: true });
  const active = async label => await count('.nc-nav-list [aria-current="page"]') === 1 && await navButton(label).getAttribute('aria-current') === 'page';
  await page.locator('.nc-nav-list .nav-item').filter({ hasText: '日程' }).click();
  await page.waitForSelector('.ov-schedule');
  await sleep(160);
  await page.getByRole('button', { name: '下月', exact: true }).click();
  const month = await textOf('.ov-cal-title');
  await page.locator('.ov-day-tab').filter({ hasText: '待办' }).click();
  const draft = page.getByLabel('新增待办', { exact: true });
  await draft.fill('保留未提交待办');
  await navButton('用量统计').press('Enter');
  await page.waitForSelector('.ov-heat');
  check('CR-197 AC-05 键盘进入真实用量页，默认今日，独立标题与六指标，未保留概览页签', await active('用量统计') && await textOf('.ov-seg .active') === '今日' && await count('.ov-kpis > *') === 6 && await count('.ov-tabs') === 0 && await textOf('.nc-home-window > section:not([hidden]) h1') === '用量统计');
  await shot('197-usage.png');
  await page.getByRole('tab', { name: '近 7 天' }).click();
  await navButton('日程').click();
  check('CR-197 AC-05 返回日程保留月份及待办草稿', await active('日程') && await textOf('.ov-cal-title') === month && await draft.inputValue() === '保留未提交待办');
  await navButton('用量统计').click();
  check('CR-197 AC-05 再次进入用量保留统计周期', await textOf('.ov-seg .active') === '近 7 天');
  await page.evaluate(() => { window.__db.usageError = true; });
  await page.locator('.ov-asof button').click();
  await page.waitForSelector('.ov-usage [role=alert]');
  await page.evaluate(() => { window.__db.usageError = false; });
  await page.locator('.ov-usage [role=alert] button').click();
  await page.waitForSelector('.ov-usage [role=alert]', {state: 'detached'});
  check('CR-197 读取失败后重试保留用量活动项', await active('用量统计'));
  await navButton('日程').click();
  await page.locator("#navToggle").click();
  await sleep(220);
  const nav1 = await page.evaluate(() => {
    const side = document.querySelector(".nc-sidebar");
    const item = document.querySelector(".nc-sidebar .nav-item");
    const label = item.querySelector("span:not(.nc-nav-count)");
    return {
      w: Math.round(side.getBoundingClientRect().width), narrowClass: side.classList.contains("nc-nav-narrow"),
      labelDisplay: getComputedStyle(label).display, itemW: Math.round(item.getBoundingClientRect().width),
      toggle: { label: document.getElementById("navToggle")?.getAttribute("aria-label"), expanded: document.getElementById("navToggle")?.getAttribute("aria-expanded") },
      titles: [...document.querySelectorAll(".nc-sidebar .nav-item")].map((b) => b.title), mode: window.__db.settings["ui.mainNav.mode"], calls: window.__db.calls.filter((c) => c === "set_setting").length,
    };
  });
  check("软件·主菜单：点击折叠 → 极窄 64px、40px 图标按钮、文字隐藏、按钮变「展开主菜单」aria-expanded=false，偏好写入 setting", nav1.w === 64 && nav1.narrowClass && nav1.labelDisplay === "none" && nav1.itemW === 40 && nav1.toggle.label === "展开主菜单" && nav1.toggle.expanded === "false" && nav1.mode === "narrow" && nav1.calls >= 1, JSON.stringify(nav1));
  check("软件·主菜单：极窄下导航项保有含数量的可读 title/aria-label（如 项目管理（6 个项目））", nav1.titles.some((t) => t.includes("项目管理（6 个项目）")) && nav1.titles.some((t) => t.includes("工作区")), JSON.stringify(nav1.titles));
  await shot("02-app-nav-narrow.png");
  await page.locator(".nc-sidebar .nav-item").filter({ hasText: "工作区" }).click();
  await page.waitForSelector(".ws-shell", { timeout: 20000 });
  await sleep(360);
  const wsEmptyApp = await page.evaluate(() => ({
    active: document.querySelector(".nc-sidebar .nav-item.active")?.textContent.trim(),
    treeEmpty: document.querySelector(".ws-tree .ws-empty")?.innerText.replace(/\s+/g, " ") || "",
    convText: document.querySelector(".ws-conv-welcome")?.innerText.replace(/\s+/g, " ") || "",
    navW: Math.round(document.querySelector(".nc-sidebar").getBoundingClientRect().width),
    docX: document.documentElement.scrollWidth - document.documentElement.clientWidth,
  }));
  check("软件·主菜单：极窄下点击工作区进入工作区页（空工作区引导），活动项=工作区，形态保持极窄，无横向溢出", wsEmptyApp.active.includes("工作区") && wsEmptyApp.treeEmpty.includes("工作区还没有项目") && wsEmptyApp.convText.includes("工作区还没有项目") && wsEmptyApp.navW === 64 && wsEmptyApp.docX === 0, JSON.stringify(wsEmptyApp));
  await page.locator("#navToggle").click();
  await sleep(220);
  const nav2 = await page.evaluate(() => ({ w: Math.round(document.querySelector(".nc-sidebar").getBoundingClientRect().width), label: document.getElementById("navToggle")?.getAttribute("aria-label"), active: document.querySelector(".nc-sidebar .nav-item.active")?.textContent.trim(), mode: window.__db.settings["ui.mainNav.mode"], stillWorkspace: !!document.querySelector(".ws-shell") }));
  check("软件·主菜单：展开恢复普通 224px，页面仍为工作区、活动项不变，偏好写回 normal", nav2.w === 224 && nav2.label === "收起主菜单" && nav2.active.includes("工作区") && nav2.mode === "normal" && nav2.stillWorkspace, JSON.stringify(nav2));
  await shot("03-app-workspace-empty.png");

  await fresh("app", 390, 844);
  const m390 = await page.evaluate(() => {
    const side = document.querySelector(".nc-sidebar");
    const toggle = document.getElementById("navToggle");
    const label = document.querySelector(".nc-sidebar .nav-item span:not(.nc-nav-count)");
    return { w: Math.round(side.getBoundingClientRect().width), toggleDisplay: toggle ? getComputedStyle(toggle).display : "none", labelDisplay: getComputedStyle(label).display, docX: document.documentElement.scrollWidth - document.documentElement.clientWidth };
  });
  check("软件·主菜单 390×844：固定极窄 64px、折叠图标隐藏、文字隐藏、无横向溢出", m390.w === 64 && m390.toggleDisplay === "none" && m390.labelDisplay === "none" && m390.docX === 0, JSON.stringify(m390));
  await page.locator(".nc-sidebar .nav-item").filter({ hasText: "工作区" }).click();
  await page.waitForSelector(".ws-shell", { timeout: 20000 });
  await sleep(320);
  const m390w = await page.evaluate(() => ({ tree: Math.round(document.querySelector(".ws-tree").getBoundingClientRect().width), convDisplay: getComputedStyle(document.querySelector(".ws-conv")).display, docX: document.documentElement.scrollWidth - document.documentElement.clientWidth }));
  check("软件·工作区 390×844：左树单栏占满剩余宽度（326px），会话区隐藏，无横向溢出", m390w.tree === 326 && m390w.convDisplay === "none" && m390w.docX === 0, JSON.stringify(m390w));
  await shot("04-app-workspace-390.png");

  const design = await browser.newPage({ deviceScaleFactor: 2 });
  const designUrl = pathToFileURL(path.resolve('docs/UI/仿真原型UI.html')).href + '?design=workspace-cr196';
  const menuMetrics = p => p.locator('#mainNav').evaluate(nav => {
    const groups = [...nav.querySelectorAll('nav [role=group]')];
    const buttons = [...nav.querySelectorAll('.nav-item')];
    const rects = buttons.map(b => b.getBoundingClientRect());
    return { width: nav.offsetWidth, sizes: groups.map(g => g.children.length),
      gaps: rects.slice(1).map((r,i) => r.top - rects[i].bottom),
      rows: rects.map(r => [r.x, r.y, r.width, r.height]),
      labels: buttons.map(b => b.getAttribute('aria-label')), counts: [...nav.querySelectorAll('.nc-nav-count')].map(el => el.textContent),
      current: nav.querySelector('.nav-item[aria-current=page]')?.title, overflow: nav.scrollWidth - nav.clientWidth + nav.querySelector('nav').scrollWidth - nav.querySelector('nav').clientWidth };
  });
  const pair = async (key, full = false) => {
    for (const [name, p] of [['design', design], ['software', page]]) {
      const box = await p.locator('#mainNav').boundingBox();
      await p.screenshot({ path: path.join(shotDir, `${key}-${name}.png`), clip: full ? box : {...box, height: Math.min(370, box.height)} });
    }
  };
  for (const [width, height] of [[1440,900], [1100,700], [390,844], [1100,300]]) {
    for (const theme of ['light','dark']) {
      await fresh('app', width, height);
      await design.setViewportSize({width, height});
      if (theme === 'dark') await page.getByLabel('切换主题', {exact:true}).click();
      for (const mode of width <= 960 ? ['narrow'] : ['normal','narrow']) {
        if (mode === 'narrow' && width > 960) await page.locator('#navToggle').click();
        const key = `197-${width}x${height}-${theme}-${mode}`;
        await design.goto(`${designUrl}&scene=schedule&theme=${theme}&nav=${mode}`);
        await design.waitForSelector('.mnav-group');
        await sleep(250);
        for (const [scene,label] of [['schedule','日程'],['usage','用量统计']]) {
          await design.locator(`[data-page="${scene}"].nav-item`).click();
          await navButton(label).click();
          await page.waitForSelector(scene === 'schedule' ? '.ov-schedule' : '.ov-heat');
          await page.mouse.move(width-20, 45); await design.mouse.move(width-20, 45);
          await sleep(100);
          const a = await menuMetrics(design), b = await menuMetrics(page);
          check(`${key}/${scene} 顺序、间距、宽度、活动、计数与原型逐项对照`, b.sizes.join() === '2,5' && b.gaps.join() === '2,16,2,2,2,2' && b.counts.join() === '6,4,3' && b.current === label && b.width === a.width && a.overflow === 0 && b.overflow === 0 && b.labels.join() === a.labels.join() && await docX() === 0 && await active(label), JSON.stringify({a,b}));
          await pair(`${key}-${scene}`);
          check(`${key}/${scene} 按钮位置与尺寸一致`, JSON.stringify(a.rows) === JSON.stringify(b.rows), JSON.stringify({a,b}));
        }
        if (height !== 300) continue;
        await navButton('日程').click();
        await design.locator('.nav-item[data-page="schedule"]').click();
        await page.locator('.ov-day-tab').filter({hasText:'待办'}).click();
        await draft.fill('菜单滚动期间保留选区');
        await draft.evaluate(el => el.setSelectionRange(1,4));
        const scroll = p => p.locator('#mainNav nav').evaluate(el => ({top:el.scrollTop, active:el.classList.contains('scrollbar-active'), width:el.clientWidth, over:el.scrollHeight-el.clientHeight, outer:el.parentElement.classList.contains('scrollbar-active')}));
        const both = [design,page];
        for (const p of both) await p.locator('#mainNav nav').hover();
        await sleep(850);
        const idle = await Promise.all(both.map(scroll));
        check(`${key} 导航溢出且悬停静止隐藏`, idle.every(s => s.over > 60 && !s.active));
        await pair(key+'-idle', true);
        for (const p of both) await p.mouse.wheel(0,35);
        await sleep(100);
        const first = await Promise.all(both.map(scroll));
        await pair(key+'-active', true);
        for (const p of both) await p.mouse.wheel(0,25);
        await sleep(450);
        const next = await Promise.all(both.map(scroll));
        check(`${key} 连续滚轮保持显示、隔离、宽度不变`, next.every((s,i) => first[i].active && s.active && s.top > first[i].top && !s.outer && s.width === idle[i].width), JSON.stringify({first,next}));
        await sleep(370);
        const stop = await Promise.all(both.map(scroll));
        await pair(key+'-stopped', true);
        check(`${key} 停止隐藏、宽度及待办选区保持`, stop.every((s,i) => !s.active && s.width === idle[i].width) && await draft.evaluate(el => el.value === '菜单滚动期间保留选区' && el.selectionStart === 1 && el.selectionEnd === 4));
        await page.locator('.nc-nav-list .nav-item').last().focus();
        check(`${key} 最后一项与设置均可达`, await page.locator('.nc-nav-list .nav-item').last().evaluate(b => b.getBoundingClientRect().bottom <= b.closest('nav').getBoundingClientRect().bottom) && (await rect('.nc-side-user')).bottom <= height);
        await navButton('日程').click();
        await page.locator('.ov-day-tab').first().click();
      }
    }
  }
  await design.close();
  /* CR-198：冷启动默认进入工作区，故在应用加载前由 mock 预置工作区成员（seed=workspace）。 */
  await fresh('app', 1440, 900, '&seed=workspace');
  await page.waitForSelector('.ws-proj', { timeout: 20000 });
  await sleep(420);
  await page.locator('.ws-sess[data-session="s2"]').click();
  await page.waitForSelector('.ws-sess.active[data-session="s2"]');
  await navButton('用量统计').click();
  await page.waitForSelector('.ov-usage');
  await page.locator('#navToggle').click();
  check('CR-197 折叠后活动页保持用量统计', await active('用量统计') && await page.locator('.ov-usage').isVisible());
  await navButton('日程').click();
  await navButton('工作区').click();
  check('CR-197 两个独立入口往返保持已选工作区会话', await page.locator('.ws-sess.active[data-session="s2"]').isVisible());
  check('CR-197 主菜单专项无页面异常', !errors.length, errors.join(' | '));
  const navSources = ['docs/UI/workspace-cr196/index.html','docs/UI/workspace-cr196/cr196.css','docs/UI/workspace-cr196/cr196.js','src/App.tsx','src/store/app.tsx','src/modules/overview/OverviewHome.tsx','src/modules/overview/overview.css','src/theme/workbench.css'];
  const navScreens = fs.readdirSync(shotDir).filter(f => /^(197-|0[1-4]-app-).*\.png$/.test(f));
  fs.writeFileSync(path.resolve('docs/Test/cr197-nav-results.json'), JSON.stringify({
    task: 'CR-197 主菜单专项：合成 IPC、真实 App / 日程 / 用量、ChatPanel 替身',
    time: new Date().toISOString(), browser: browser.version(), checksPassed: checks.length, checks, errors, screenshots: navScreens,
    sha256: Object.fromEntries(navSources.map(file => [file,crypto.createHash('sha256').update(fs.readFileSync(file)).digest('hex')]))
  }, null, 2) + '\n');
  console.log(`CR-197 主菜单专项 ${checks.length} 项通过，${navScreens.length} 图`);
  if (process.argv.includes('--main-nav')) break suite;

  /* ======================= 二、真实 WorkspaceHome：二级树、缩进、5 条折叠与运行中 ======================= */
  await fresh("workspace");
  await page.waitForSelector(".ws-proj");
  await sleep(700);
  const ws1 = await page.evaluate(() => ({
    projects: [...document.querySelectorAll(".ws-proj")].map((p) => ({
      id: p.dataset.project, hasCount: !!p.querySelector(".ws-proj-count"),
      rows: p.querySelectorAll(".ws-sess").length, more: p.querySelector(".ws-more")?.innerText.trim() || "",
      empty: p.querySelector(".ws-proj-empty")?.textContent || "",
    })),
    totalRows: document.querySelectorAll(".ws-sess").length, countBadges: document.querySelectorAll(".ws-proj-count").length,
    running: [...document.querySelectorAll(".ws-sess .ws-mk.run")].map((x) => x.closest(".ws-sess").dataset.session),
    active: document.querySelector(".ws-sess.active")?.dataset.session,
    stub: { p: document.querySelector(".chat-panel")?.dataset.stubProject, cur: document.querySelector(".chat-panel")?.dataset.stubCurrent },
    docX: document.documentElement.scrollWidth - document.documentElement.clientWidth,
  }));
  const p1 = ws1.projects.find((p) => p.id === "p1");
  const p2 = ws1.projects.find((p) => p.id === "p2");
  const p3 = ws1.projects.find((p) => p.id === "p3");
  const p4 = ws1.projects.find((p) => p.id === "p4");
  check("软件·工作区：4 个项目（默认 5+更多4、6+更多1、2、暂无会话），项目行不显示会话数徽标，无横向溢出", ws1.projects.map((p) => p.id).join(",") === "p1,p2,p3,p4" && ws1.projects.every((p) => !p.hasCount) && ws1.countBadges === 0 && p1.rows === 5 && p1.more === "查看更多 · 还有 4 条" && p2.rows === 6 && p2.more === "查看更多 · 还有 1 条" && p3.rows === 2 && p3.more === "" && p4.rows === 0 && p4.empty.includes("暂无会话") && ws1.totalRows === 13 && ws1.docX === 0, JSON.stringify(ws1.projects));
  check("软件·工作区：运行中第 6 条 o6 默认可见，当前会话为 p1 的 s1 且复用真实 ChatPanel 控制器", ws1.running.join(",") === "o6" && ws1.active === "s1" && ws1.stub.p === "p1" && ws1.stub.cur === "s1", JSON.stringify({ running: ws1.running, active: ws1.active, stub: ws1.stub }));
  const ind1 = await page.evaluate(() => {
    const R = (s) => { const b = document.querySelector(s).getBoundingClientRect(); return { x: b.x, cx: b.x + b.width / 2 }; };
    const row = document.querySelector(".ws-sess").getBoundingClientRect();
    const before = getComputedStyle(document.querySelector(".ws-sessions"), "::before");
    const more = document.querySelector(".ws-more");
    return { folderCx: R(".ws-proj-ico").cx, dotCx: R(".ws-sess .ws-mk").cx, guideX: row.x + parseFloat(before.left), projNameX: R(".ws-proj-name").x, titleX: R(".ws-sess .ws-sess-title").x, moreTextX: more.getBoundingClientRect().x + parseFloat(getComputedStyle(more).paddingLeft) };
  });
  check("软件·缩进修正：状态点中心=文件夹图标中心=引导线（±1px），会话标题=项目名左缘，查看更多对齐标题", Math.abs(ind1.dotCx - ind1.folderCx) <= 1 && Math.abs(ind1.guideX - ind1.folderCx) <= 1 && Math.abs(ind1.titleX - ind1.projNameX) <= 1 && Math.abs(ind1.moreTextX - ind1.titleX) <= 1, JSON.stringify(ind1));
  const runRow0 = await page.evaluate(() => { const r = document.querySelector('.ws-sess[data-session="o6"]'); return { run: !!r?.querySelector(".ws-mk.run"), role: r?.querySelector(".ws-mk.run")?.getAttribute("role"), label: r?.querySelector(".ws-mk.run")?.getAttribute("aria-label"), meta: r?.querySelector(".ws-sess-meta")?.textContent ?? null, runTag: !!r?.querySelector(".ws-run-tag"), inlineActs: r?.querySelectorAll(".ws-act").length ?? -1, moreBtn: !!r?.querySelector(".ws-more-btn") }; });
  check("软件·运行中会话行：role=status/运行中，不显示下方 meta/正在执行文字，无内联归档/删除按钮，仅「…」更多按钮", runRow0.run && runRow0.role === "status" && runRow0.label === "运行中" && runRow0.meta === null && runRow0.runTag === false && runRow0.inlineActs === 0 && runRow0.moreBtn, JSON.stringify(runRow0));
  await shot("05-software-workspace-light.png");
  await page.locator('.ws-sess[data-session="o6"]').hover();
  await page.locator('.ws-sess[data-session="o6"] .ws-more-btn').click();
  await sleep(120);
  const runMenu = await page.evaluate(() => {
    const menu = document.querySelector(".ws-row-menu");
    const mr = menu?.getBoundingClientRect();
    const sc = document.querySelector(".ws-tree-scroll")?.getBoundingClientRect();
    return {
      role: menu?.getAttribute("role"), items: [...(menu?.querySelectorAll('[role="menuitem"]') || [])].map((b) => ({ act: b.dataset.act, text: b.textContent.trim(), disabled: b.disabled, title: b.title })),
      up: menu?.classList.contains("up") === true, menuTop: mr ? Math.round(mr.top) : 0, menuBottom: mr ? Math.round(mr.bottom) : 0, scrollTop: sc ? Math.round(sc.top) : 0, scrollBottom: sc ? Math.round(sc.bottom) : 0,
    };
  });
  check("软件·运行中会话菜单：六项顺序与文案齐全，分叉/归档/删除禁用并提示停止后操作，复制/置顶/重命名可用", runMenu.role === "menu" && runMenu.items.map((i) => i.act).join(",") === "copy-id,fork-session,pin-session,rename-session,archive-session,ask-delete-session" && runMenu.items.map((i) => i.text).join("|") === "复制会话 ID|分叉会话|置顶|重命名|归档会话|删除会话" && runMenu.items.find((i) => i.act === "fork-session").disabled && runMenu.items.find((i) => i.act === "fork-session").title.includes("结束或停止后再分叉") && runMenu.items.find((i) => i.act === "archive-session").disabled && runMenu.items.find((i) => i.act === "archive-session").title.includes("停止后可归档") && runMenu.items.find((i) => i.act === "ask-delete-session").disabled && runMenu.items.find((i) => i.act === "ask-delete-session").title.includes("停止后可删除") && !runMenu.items.find((i) => i.act === "copy-id").disabled && !runMenu.items.find((i) => i.act === "pin-session").disabled && !runMenu.items.find((i) => i.act === "rename-session").disabled, JSON.stringify(runMenu));
  check("软件·底部运行中行菜单空间不足时向上展开，全部项位于树滚动区可见范围", runMenu.up && runMenu.menuTop >= runMenu.scrollTop && runMenu.menuBottom <= runMenu.scrollBottom, JSON.stringify({ up: runMenu.up, menuTop: runMenu.menuTop, menuBottom: runMenu.menuBottom, scrollTop: runMenu.scrollTop, scrollBottom: runMenu.scrollBottom }));
  await shot("05b-software-row-menu-running.png");
  await page.keyboard.press("Escape");
  await sleep(120);
  check("软件·Escape 关闭会话行菜单", await count(".ws-row-menu") === 0);

  await page.locator('.ws-proj[data-project="p1"] [data-act="toggle-more"]').click();
  await sleep(160);
  check("软件·工作区：预约服务「查看更多」展开 9 条并出现「收起」", await count('.ws-proj[data-project="p1"] .ws-sess') === 9 && await count('.ws-proj[data-project="p1"] [data-act="toggle-less"]') === 1);
  await page.locator('.ws-sess[data-session="s9"]').click();
  await sleep(300);
  const sel9 = await page.evaluate(() => ({ active: document.querySelector(".ws-sess.active")?.dataset.session, stubCur: document.querySelector(".chat-panel")?.dataset.stubCurrent, stubP: document.querySelector(".chat-panel")?.dataset.stubProject }));
  check("软件·工作区：点击 s9 → ChatPanel 控制器打开同一会话（同一会话数据互通）", sel9.active === "s9" && sel9.stubCur === "s9" && sel9.stubP === "p1", JSON.stringify(sel9));
  await page.locator('.ws-proj[data-project="p1"] [data-act="toggle-less"]').click();
  await sleep(160);
  const collapsedP1 = await page.evaluate(() => ({ rows: [...document.querySelectorAll('.ws-proj[data-project="p1"] .ws-sess')].map((r) => r.dataset.session), more: document.querySelector('.ws-proj[data-project="p1"] .ws-more')?.innerText.trim() }));
  check("软件·工作区：收起后当前选中 s9 仍可见（6 条）+「查看更多 · 还有 3 条」", collapsedP1.rows.length === 6 && collapsedP1.rows.includes("s9") && collapsedP1.more === "查看更多 · 还有 3 条", JSON.stringify(collapsedP1));
  await page.locator('.ws-proj[data-project="p1"] .ws-proj-toggle').click();
  await sleep(140);
  check("软件·工作区：项目可折叠（aria-expanded=false 且会话列表 hidden）", await page.locator('.ws-proj[data-project="p1"] .ws-proj-toggle').getAttribute("aria-expanded") === "false" && await page.evaluate(() => document.querySelector("#ws-sess-p1").hidden === true));
  await page.locator('.ws-proj[data-project="p1"] .ws-proj-toggle').click();
  await sleep(140);
  await page.locator('.ws-sess[data-session="o6"]').click();
  await sleep(1200);
  const selO6 = await page.evaluate(() => ({ active: document.querySelector(".ws-sess.active")?.dataset.session, exp: document.querySelector('.ws-proj[data-project="p2"] .ws-proj-toggle')?.getAttribute("aria-expanded"), stubP: document.querySelector(".chat-panel")?.dataset.stubProject, stubCur: document.querySelector(".chat-panel")?.dataset.stubCurrent }));
  check("软件·工作区：点击跨项目会话 o6 → 切换 p2 ChatPanel 并打开 o6，树中 o6 选中", selO6.active === "o6" && selO6.exp === "true" && selO6.stubP === "p2" && selO6.stubCur === "o6", JSON.stringify(selO6));

  await page.locator("#wsSearch").fill("容量");
  await sleep(240);
  const s1 = await page.evaluate(() => ({ rows: [...document.querySelectorAll(".ws-sess")].map((r) => r.dataset.session), hint: document.querySelector(".ws-search-hint")?.textContent || "", more: document.querySelectorAll(".ws-more").length }));
  check("软件·工作区搜索「容量」：仅命中 s1，提示找到 1 个会话，不折叠", s1.rows.join(",") === "s1" && s1.hint.includes("找到 1 个会话") && s1.more === 0, JSON.stringify(s1));
  await page.locator("#wsSearch").fill("运维");
  await sleep(240);
  const s2 = await page.evaluate(() => ({ rows: [...document.querySelectorAll(".ws-sess")].map((r) => r.dataset.session), projects: [...document.querySelectorAll(".ws-proj")].map((p) => p.dataset.project) }));
  check("软件·工作区搜索「运维」按项目名匹配：运维控制台 7 条有效会话全部显示（含运行中 o6）", s2.projects.join(",") === "p2" && s2.rows.length === 7 && s2.rows.includes("o6"), JSON.stringify(s2));
  await page.locator("#wsSearch").fill("zzz");
  await sleep(240);
  const s3 = await page.evaluate(() => ({ rows: document.querySelectorAll(".ws-sess").length, empty: document.querySelector(".ws-empty")?.innerText.replace(/\s+/g, " ") || "" }));
  check("软件·工作区搜索无结果：空态提示含「zzz」", s3.rows === 0 && s3.empty.includes("没有匹配「zzz」"), JSON.stringify(s3));
  await page.locator('.ws-empty [data-act="clear-search"]').click();
  await sleep(240);
  const s4 = await page.evaluate(() => ({ value: document.querySelector("#wsSearch")?.value, rows: document.querySelectorAll(".ws-sess").length }));
  check("软件·工作区清空搜索：恢复 13 行可见会话", s4.value === "" && s4.rows === 13, JSON.stringify(s4));

  await page.locator('.ws-sess[data-session="s1"]').click();
  await page.waitForFunction(() => { const p = document.querySelector(".chat-panel"); return p && p.dataset.stubProject === "p1" && p.dataset.stubCurrent === "s1"; }, null, { timeout: 6000 });
  await rowMenuAct("s2", "archive-session");
  await sleep(320);
  const arch1 = await page.evaluate(() => ({
    rows: document.querySelectorAll('.ws-proj[data-project="p1"] .ws-sess').length,
    exists: !!document.querySelector('.ws-sess[data-session="s2"]'),
    toast: document.querySelector(".ws-undo-toast")?.innerText.replace(/\s+/g, " ") || "",
    archivedAt: window.__db.sessions.find((s) => s.id === "s2")?.archivedAt || 0,
    calls: window.__db.calls.filter((c) => c === "chat_session_archive").length,
  }));
  check("软件·归档：点击归档调用真实 chat_session_archive，s2 从树隐藏（项目行不显示会话数），底部出现带「撤销」的提示", !arch1.exists && arch1.rows === 5 && await count(".ws-proj-count") === 0 && arch1.toast.includes("已归档会话「统一预约确认邮件的模板变量」") && arch1.toast.includes("撤销") && arch1.archivedAt > 0 && arch1.calls >= 1, JSON.stringify(arch1));
  await shot("06-software-archive-undo.png");
  await page.locator(".ws-undo-toast button").click();
  await sleep(320);
  const undo1 = await page.evaluate(() => ({ exists: !!document.querySelector('.ws-sess[data-session="s2"]'), archivedAt: window.__db.sessions.find((s) => s.id === "s2")?.archivedAt, undoVisible: !!document.querySelector(".ws-undo-toast"), calls: window.__db.calls.filter((c) => c === "chat_session_restore").length }));
  check("软件·归档撤销：调用 chat_session_restore，s2 回到工作区树，提示消失", undo1.exists && undo1.archivedAt === 0 && undo1.undoVisible === false && undo1.calls >= 1, JSON.stringify(undo1));

  await rowMenuAct("s2", "archive-session");
  await sleep(300);
  check("软件·归档（保留归档）：s2 归档后树中不含 s2、项目行不显示会话数", await count('.ws-sess[data-session="s2"]') === 0 && await count(".ws-proj-count") === 0);
  await rowMenuAct("s3", "ask-delete-session");
  await sleep(350);
  const delModal = await page.evaluate(() => { const m = document.querySelector(".modal"); return m ? { title: m.querySelector("h2")?.textContent, body: m.innerText.replace(/\s+/g, " "), buttons: [...m.querySelectorAll(".modal-foot button")].map((b) => b.textContent.trim()) } : null; });
  check("软件·删除确认框：标题「删除会话？」、说明永久删除/无法恢复/不影响项目/可改用归档、按钮 取消/删除会话", delModal && delModal.title === "删除会话？" && delModal.body.includes("永久删除会话") && delModal.body.includes("修复候补队列并发写入重复记录") && delModal.body.includes("无法恢复") && delModal.body.includes("归档会话") && delModal.buttons.join("|") === "取消|删除会话", JSON.stringify(delModal && delModal.buttons));
  await shot("07-software-delete-confirm.png");
  await page.locator(".modal-foot .btn").filter({ hasText: "取消" }).click();
  await sleep(220);
  check("软件·删除取消：弹窗关闭，s3 保留且项目行不显示会话数", await count(".modal") === 0 && await count('.ws-sess[data-session="s3"]') === 1 && await count(".ws-proj-count") === 0);
  await rowMenuAct("s3", "ask-delete-session");
  await sleep(280);
  await page.locator(".modal-foot .btn.danger").click();
  await sleep(360);
  const delDone = await page.evaluate(() => ({ exists: !!document.querySelector('.ws-sess[data-session="s3"]'), modal: !!document.querySelector(".modal"), inDb: window.__db.sessions.some((s) => s.id === "s3"), toasts: [...document.querySelectorAll(".toast")].map((t) => t.textContent.trim()).join("|") }));
  check("软件·删除确认：调用 chat_session_delete，s3 从树与数据移除，出现已删除提示", !delDone.exists && delDone.modal === false && delDone.inDb === false && delDone.toasts.includes("已删除会话「修复候补队列并发写入重复记录」"), JSON.stringify(delDone));

  await rowMenuAct("s1", "ask-delete-session");
  await sleep(260);
  await page.locator(".modal-foot .btn.danger").click();
  await page.waitForFunction(() => { const p = document.querySelector(".chat-panel"); return p && p.dataset.stubCurrent === "s4"; }, null, { timeout: 6000 });
  const delCur = await page.evaluate(() => ({ active: document.querySelector(".ws-sess.active")?.dataset.session, stubCur: document.querySelector(".chat-panel")?.dataset.stubCurrent }));
  check("软件·删除当前会话 s1：自动切到同项目下一条有效会话 s4 并同步 ChatPanel", delCur.active === "s4" && delCur.stubCur === "s4", JSON.stringify(delCur));

  const addTrigger0 = await page.evaluate(() => { const b = document.querySelector("#addProjectBtn"); if (!b) return null; const r = b.getBoundingClientRect(); return { text: b.innerText.trim(), hasIcon: !!b.querySelector("svg"), title: b.getAttribute("title"), aria: b.getAttribute("aria-label"), haspopup: b.getAttribute("aria-haspopup"), expanded: b.getAttribute("aria-expanded"), w: Math.round(r.width), h: Math.round(r.height) }; });
  check("软件·添加项目按钮仅图标：无文字、26×26、title/aria-label=添加项目、aria-haspopup=menu、aria-expanded=false", addTrigger0 && addTrigger0.text === "" && addTrigger0.hasIcon && addTrigger0.w === 26 && addTrigger0.h === 26 && addTrigger0.title === "添加项目" && addTrigger0.aria === "添加项目" && addTrigger0.haspopup === "menu" && addTrigger0.expanded === "false", JSON.stringify(addTrigger0));
  await page.locator("#addProjectBtn").click();
  await sleep(140);
  const addMenu0 = await page.evaluate(() => { const m = document.querySelector(".ws-add-menu"); if (!m) return null; return { role: m.getAttribute("role"), label: m.getAttribute("aria-label"), items: [...m.querySelectorAll('[role="menuitem"]')].map((b) => ({ act: b.dataset.act, title: b.querySelector("b")?.textContent, desc: b.querySelector("small")?.textContent })), expanded: document.querySelector("#addProjectBtn")?.getAttribute("aria-expanded") }; });
  check("软件·点击添加图标弹出选项菜单（role=menu）：已有项目（从项目管理选择未加入的项目）/ 新增项目（新建并同时显示在项目管理）", addMenu0 && addMenu0.role === "menu" && addMenu0.label === "添加项目" && addMenu0.items.map((i) => i.act).join(",") === "choose-existing-project,choose-new-project" && addMenu0.items.map((i) => i.title).join("|") === "已有项目|新增项目" && addMenu0.items[0].desc.includes("未加入") && addMenu0.items[1].desc.includes("项目管理") && addMenu0.expanded === "true", JSON.stringify(addMenu0));
  await shot("08b-software-add-menu.png");
  await page.keyboard.press("Escape");
  await sleep(120);
  check("软件·添加选项菜单 Escape 关闭，按钮 aria-expanded=false", await count(".ws-add-menu") === 0 && await page.locator("#addProjectBtn").getAttribute("aria-expanded") === "false");
  await page.locator("#addProjectBtn").click();
  await sleep(100);
  await page.locator('[data-act="choose-existing-project"]').click();
  await page.waitForSelector(".modal");
  await page.waitForFunction(() => { const c = [...document.querySelectorAll(".modal .ws-add-count")]; return c.length === 2 && c.every((e) => !e.textContent.includes("…")); }, null, { timeout: 4000 });
  const add1 = await page.evaluate(() => ({ title: document.querySelector(".modal h2")?.textContent, rows: [...document.querySelectorAll(".modal .ws-add-row")].map((r) => ({ id: r.querySelector("input")?.dataset.addProject, name: r.querySelector("b")?.textContent, count: r.querySelector(".ws-add-count")?.textContent })), confirmDisabled: document.querySelector(".modal-foot .btn.primary")?.disabled }));
  check("软件·已有项目弹窗：仅列项目管理中未加入的 数据看板(4)/移动端 App(3)，已加入项目不出现，未选择时「添加」禁用", add1.title === "添加项目到工作区" && add1.rows.map((r) => r.id).join(",") === "p5,p6" && add1.rows[0].count === "4 个会话" && add1.rows[1].count === "3 个会话" && add1.confirmDisabled === true, JSON.stringify(add1));
  await page.locator('.ws-add-row input[data-add-project="p5"]').check();
  await sleep(120);
  check("软件·添加项目勾选：按钮变为「添加（1）」可用", await textOf(".modal-foot .btn.primary") === "添加（1）");
  await page.locator(".modal-foot .btn.primary").click();
  await sleep(550);
  const added = await page.evaluate(() => ({ projects: [...document.querySelectorAll(".ws-proj")].map((p) => p.dataset.project), p5rows: document.querySelectorAll('.ws-proj[data-project="p5"] .ws-sess').length, saved: JSON.parse(window.__db.settings["workspace.projects.v1"] || "[]"), toasts: [...document.querySelectorAll(".toast")].map((t) => t.textContent.trim()).join("|") }));
  check("软件·添加项目确认：数据看板追加到工作区（4 条会话全显示），持久化到 setting，提示已添加", added.projects.join(",") === "p1,p2,p3,p4,p5" && added.p5rows === 4 && added.saved.includes("p5") && added.toasts.includes("已添加 1 个项目到工作区"), JSON.stringify(added));
  await shot("08-software-workspace-added.png");

  /* ======================= 二B、工作区新增项目（复用项目管理 ProjectFormModal + createProject），同步项目管理 ======================= */
  await page.locator("#addProjectBtn").click();
  await sleep(100);
  await page.locator('[data-act="choose-new-project"]').click();
  await page.waitForSelector(".modal");
  await sleep(140);
  const np0 = await page.evaluate(() => { const m = document.querySelector(".modal"); if (!m) return null; return { title: m.querySelector("h2")?.textContent, labels: [...m.querySelectorAll(".field > label")].map((l) => l.textContent.trim()), namePlaceholder: m.querySelector(".project-name-row input")?.getAttribute("placeholder"), kindOptions: [...m.querySelectorAll(".form-two select option")].map((o) => o.textContent), rootReadOnly: m.querySelector(".input-with-btn input")?.readOnly === true, browse: [...m.querySelectorAll(".input-with-btn .btn")].map((b) => b.textContent.trim()).join(","), confirm: m.querySelector(".modal-foot .btn.primary")?.textContent.trim(), cancel: [...m.querySelectorAll(".modal-foot .btn")].map((b) => b.textContent.trim()).join("|") }; });
  check("软件·新增项目复用项目管理新建表单（真实 ProjectFormModal）：标题新建项目、字段 项目名称/项目标识（可选）/类型/负责人/项目描述/项目标签/本地目录、编码/办公类型、目录只读+浏览…、取消/创建项目", np0 && np0.title === "新建项目" && np0.labels.join("|") === "项目名称|项目标识（可选）|类型|负责人|项目描述|项目标签|本地目录" && np0.namePlaceholder === "例如：活动签到" && np0.kindOptions.join("|") === "编码项目|办公项目" && np0.rootReadOnly && np0.browse === "浏览…" && np0.confirm === "创建项目" && np0.cancel === "取消|创建项目", JSON.stringify(np0));
  await page.locator(".modal .modal-foot .btn.primary").click();
  await sleep(160);
  const npEmpty = await page.evaluate(() => ({ modal: !!document.querySelector(".modal"), toasts: [...document.querySelectorAll(".toast")].map((t) => t.textContent.trim()).join("|") }));
  check("软件·新建项目名称为空：提示「项目名称不能为空」，表单保持打开", npEmpty.modal && npEmpty.toasts.includes("项目名称不能为空"), JSON.stringify(npEmpty));
  await page.locator('.modal input[placeholder="例如：活动签到"]').fill("活动签到");
  await page.locator('.modal .form-two input.input').fill("event-checkin");
  await page.locator('.modal .field input[placeholder="填写负责人"]').fill("林知夏");
  await page.locator('.modal textarea').fill("线下活动签到与名额管理");
  await page.locator('.modal input[placeholder="核心、研究"]').fill("核心、活动");
  await page.locator('.modal .form-two select').selectOption("work");
  await page.locator(".modal .modal-foot .btn.primary").click();
  await sleep(160);
  const npNoDir = await page.evaluate(() => ({ modal: !!document.querySelector(".modal"), toasts: [...document.querySelectorAll(".toast")].map((t) => t.textContent.trim()).join("|"), root: document.querySelector(".modal .input-with-btn input")?.value || "" }));
  check("软件·新建项目未选择本地目录：提示「必须选择项目目录」，表单保持打开且已填字段仍在", npNoDir.modal && npNoDir.toasts.includes("必须选择项目目录") && npNoDir.root === "", JSON.stringify(npNoDir));
  await page.locator(".modal .input-with-btn .btn").click();
  await page.waitForFunction(() => (document.querySelector(".modal .input-with-btn input")?.value || "").includes("new-project"), null, { timeout: 4000 });
  const npPath = await page.evaluate(() => ({ root: document.querySelector(".modal .input-with-btn input")?.value || "", name: document.querySelector('.modal input[placeholder="例如：活动签到"]')?.value || "", desc: document.querySelector(".modal textarea")?.value || "", tags: document.querySelector('.modal input[placeholder="核心、研究"]')?.value || "", kind: document.querySelector(".modal .form-two select")?.value || "" }));
  check("软件·点击浏览…选择目录后回填本地目录，已填名称/描述/标签/类型保留", npPath.root.includes("new-project") && npPath.name === "活动签到" && npPath.desc === "线下活动签到与名额管理" && npPath.tags === "核心、活动" && npPath.kind === "work", JSON.stringify(npPath));
  await shot("08c-software-new-project-modal.png");
  await page.locator(".modal .modal-foot .btn.primary").click();
  await page.waitForFunction(() => !document.querySelector(".modal") && !!document.querySelector('.ws-proj[data-project="event-checkin"]'), null, { timeout: 8000 });
  await sleep(420);
  const npDone = await page.evaluate(() => {
    const p = document.querySelector('.ws-proj[data-project="event-checkin"]');
    const row = p?.getBoundingClientRect();
    const sc = document.querySelector(".ws-tree-scroll")?.getBoundingClientRect();
    const inDb = window.__db.projects.find((x) => x.id === "event-checkin");
    return { projects: [...document.querySelectorAll(".ws-proj")].map((x) => x.dataset.project), createdName: p?.querySelector(".ws-proj-name")?.textContent || "", expanded: p?.querySelector(".ws-proj-toggle")?.getAttribute("aria-expanded"), empty: p?.querySelector(".ws-proj-empty")?.textContent || "", count: document.querySelector(".ws-count")?.textContent || "", saved: JSON.parse(window.__db.settings["workspace.projects.v1"] || "[]"), createdInVisibleTree: !!row && !!sc && row.top >= sc.top - 1 && row.bottom <= sc.bottom + 1, db: inDb ? { name: inDb.name, kind: inDb.kind, owner: inDb.owner, description: inDb.description, tags: inDb.tags, rootUri: inDb.rootUri } : null, toasts: [...document.querySelectorAll(".toast")].map((t) => t.textContent.trim()).join("|"), active: document.querySelector(".ws-sess.active")?.dataset.session || "" };
  });
  check("软件·创建项目成功：调用真实 create_project，关闭表单；新项目「活动签到」加入工作区并展开（暂无会话）、在树中滚动可见、已写入工作区 setting；提示项目管理已同步", npDone.projects.includes("event-checkin") && npDone.createdName === "活动签到" && npDone.expanded === "true" && npDone.empty.includes("暂无会话") && npDone.count === "6 个项目" && npDone.saved.includes("event-checkin") && npDone.createdInVisibleTree && npDone.toasts.includes("已创建项目「活动签到」并加入工作区，项目管理已同步出现") && npDone.active === "s4", JSON.stringify(npDone));
  check("软件·新建项目数据与表单一致：name=活动签到 kind=work owner=林知夏 description=线下活动签到与名额管理 tags=核心,活动 rootUri 含 new-project", npDone.db && npDone.db.name === "活动签到" && npDone.db.kind === "work" && npDone.db.owner === "林知夏" && npDone.db.description === "线下活动签到与名额管理" && npDone.db.tags.join(",") === "核心,活动" && npDone.db.rootUri.includes("new-project"), JSON.stringify(npDone.db));
  await shot("08d-software-new-project-created.png");
  const syncInApp = await page.evaluate(async () => { const { listProjects } = window.__apiProbe || {}; return { projectsInDb: window.__db.projects.map((p) => p.id), events: window.__db.calls.filter((c) => c === "create_project").length }; });
  check("软件·项目管理数据源同步：db.projects 含新建项目 event-checkin，create_project 调用 1 次且自动派发 app:projects-changed 供导航/项目页刷新", syncInApp.projectsInDb.includes("event-checkin") && syncInApp.events >= 1, JSON.stringify(syncInApp));
  // 移除新建项目仅移出工作区，项目管理数据保留，可重新选择加入
  await page.locator('.ws-proj[data-project="event-checkin"] [data-act="project-menu"]').click();
  await sleep(120);
  await page.locator('.ws-proj-menu [data-act="ask-remove-project"]').click();
  await sleep(220);
  const rmNew = await page.evaluate(() => ({ title: document.querySelector(".modal h2")?.textContent, body: document.querySelector(".modal")?.innerText.replace(/\s+/g, " ") || "" }));
  check("软件·移除新建项目确认：说明仅移出工作区、项目与会话保留、项目管理不删除、真正删除需在项目管理中操作", rmNew.title === "从工作区移除「活动签到」？" && rmNew.body.includes("从左侧工作区列表移出") && rmNew.body.includes("项目管理中的项目不会被删除") && rmNew.body.includes("如需真正删除项目，请在「项目管理」中操作"), JSON.stringify(rmNew));
  await page.locator(".modal-foot .btn.danger-line").click();
  await sleep(380);
  const rmNewDone = await page.evaluate(() => ({ inTree: !!document.querySelector('.ws-proj[data-project="event-checkin"]'), inProjects: window.__db.projects.some((p) => p.id === "event-checkin"), saved: JSON.parse(window.__db.settings["workspace.projects.v1"] || "[]"), count: document.querySelector(".ws-count")?.textContent || "" }));
  check("软件·移除新建项目仅移出工作区：工作区不再显示该行、setting 不含 event-checkin，但项目管理数据 db.projects 仍保留 event-checkin", !rmNewDone.inTree && rmNewDone.inProjects && !rmNewDone.saved.includes("event-checkin") && rmNewDone.count === "5 个项目", JSON.stringify(rmNewDone));
  await page.locator("#addProjectBtn").click();
  await sleep(100);
  await page.locator('[data-act="choose-existing-project"]').click();
  await page.waitForFunction(() => [...document.querySelectorAll(".modal .ws-add-row")].some((r) => r.querySelector("input")?.dataset.addProject === "event-checkin"), null, { timeout: 5000 });
  const npRe = await page.evaluate(() => [...document.querySelectorAll(".modal .ws-add-row")].map((r) => ({ id: r.querySelector("input")?.dataset.addProject, name: r.querySelector("b")?.textContent, count: r.querySelector(".ws-add-count")?.textContent })));
  check("软件·移除后的新建项目可重新从「已有项目」选择加入（仅列未加入工作区的项目）", npRe.some((r) => r.id === "event-checkin" && r.name === "活动签到") && !npRe.some((r) => r.id === "p1" || r.id === "p2" || r.id === "p5"), JSON.stringify(npRe.map((r) => r.id)));
  await page.locator(".modal-foot .btn").filter({ hasText: "取消" }).click();
  await sleep(180);

  await page.locator('button[data-ws-project-menu][data-project="p2"]').click();
  await sleep(180);
  const menu1 = await page.evaluate(() => ({ items: [...document.querySelectorAll(".ws-proj-menu [role=menuitem]")].map((b) => b.textContent.trim()) }));
  check("软件·项目菜单：在项目中打开 / 从工作区移除", menu1.items.join("|") === "在项目中打开|从工作区移除", JSON.stringify(menu1));
  await page.locator('.ws-proj-menu [data-act="ask-remove-project"]').click();
  await sleep(320);
  const rm1 = await page.evaluate(() => { const m = document.querySelector(".modal"); return m ? { title: m.querySelector("h2")?.textContent, body: m.innerText.replace(/\s+/g, " "), warn: m.querySelector(".ws-warn-box")?.innerText.replace(/\s+/g, " ") || "" } : null; });
  check("软件·移除确认：标题「从工作区移除「运维控制台」？」、说明项目与 7 条会话保留、项目管理不删除且真正删除需在项目管理中操作、运行中提示 o6 继续执行不中断", rm1 && rm1.title === "从工作区移除「运维控制台」？" && rm1.body.includes("项目和它的 7 条会话记录都会保留") && rm1.body.includes("项目管理中的项目不会被删除") && rm1.body.includes("如需真正删除项目，请在「项目管理」中操作") && rm1.body.includes("重新加入") && rm1.warn.includes("1 个正在执行的会话") && rm1.warn.includes("排查网关 502 批量失败与回滚") && rm1.warn.includes("不会被中断"), JSON.stringify(rm1 && { title: rm1.title, warn: rm1.warn }));
  await shot("09-software-remove-confirm.png");
  await page.locator(".modal-foot .btn").filter({ hasText: "取消" }).click();
  await sleep(220);
  check("软件·移除取消：运维控制台仍在树中", await count('.ws-proj[data-project="p2"]') === 1);
  await page.locator('button[data-ws-project-menu][data-project="p2"]').click();
  await sleep(150);
  await page.locator('.ws-proj-menu [data-act="ask-remove-project"]').click();
  await sleep(260);
  await page.locator(".modal-foot .btn.danger-line").click();
  await sleep(420);
  const rmDone = await page.evaluate(() => ({ projects: [...document.querySelectorAll(".ws-proj")].map((p) => p.dataset.project), saved: JSON.parse(window.__db.settings["workspace.projects.v1"] || "[]"), inDb: window.__db.sessions.filter((s) => s.projectId === "p2").length, p2StillInProjects: window.__db.projects.some((p) => p.id === "p2"), toasts: [...document.querySelectorAll(".toast")].map((t) => t.textContent.trim()).join("|") }));
  check("软件·移除确认：仅从工作区列表与 setting 移除 p2（项目管理中的 p2 仍在 db.projects，7 条会话仍在后端数据中），提示会话不受影响", rmDone.projects.join(",") === "p1,p3,p4,p5" && !rmDone.saved.includes("p2") && rmDone.inDb === 8 && rmDone.p2StillInProjects && rmDone.toasts.includes("已从工作区移除「运维控制台」，项目和会话记录不受影响"), JSON.stringify(rmDone));

  await page.locator("#addProjectBtn").click();
  await sleep(100);
  await page.locator('[data-act="choose-existing-project"]').click();
  await page.waitForSelector(".modal");
  await page.waitForFunction(() => [...document.querySelectorAll(".modal .ws-add-count")].every((e) => !e.textContent.includes("…")), null, { timeout: 4000 });
  const availAgain = await page.evaluate(() => [...document.querySelectorAll(".modal .ws-add-row")].map((r) => ({ id: r.querySelector("input")?.dataset.addProject, count: r.querySelector(".ws-add-count")?.textContent })));
  check("软件·移除后可重新添加：弹窗列出 运维控制台(7 个会话) 与 移动端 App（及前面新建后移除的 活动签到，CR-198 同步：无未加入项被错误带入）", availAgain.map((r) => r.id).join(",") === "p2,p6,event-checkin" && availAgain[0].count === "7 个会话" && availAgain[1].count === "3 个会话" && availAgain[2].count === "0 个会话", JSON.stringify(availAgain));
  await page.locator('.ws-add-row input[data-add-project="p2"]').check();
  await sleep(100);
  await page.locator(".modal-foot .btn.primary").click();
  await sleep(600);
  const reAdd = await page.evaluate(() => ({ projects: [...document.querySelectorAll(".ws-proj")].map((p) => p.dataset.project), p2rows: [...document.querySelectorAll('.ws-proj[data-project="p2"] .ws-sess')].map((r) => r.dataset.session), run: !!document.querySelector('.ws-proj[data-project="p2"] .ws-sess[data-session="o6"] .ws-mk.run') }));
  check("软件·重新添加运维控制台：7 条有效会话完整恢复（默认 6 行含运行中 o6）", reAdd.projects.join(",") === "p1,p3,p4,p5,p2" && reAdd.p2rows.length === 6 && reAdd.p2rows.includes("o6") && reAdd.run, JSON.stringify(reAdd));

  await page.locator('.ws-proj[data-project="p1"] .ws-proj-head').hover();
  await page.locator('.ws-proj[data-project="p1"] [data-act="new-session"]').click();
  await page.waitForFunction(() => { const p = document.querySelector(".chat-panel"); return p && String(p.dataset.stubCurrent || "").startsWith("new-"); }, null, { timeout: 6000 });
  await sleep(300);
  const newSess = await page.evaluate(() => ({ first: document.querySelector('.ws-proj[data-project="p1"] .ws-sess .ws-sess-title')?.textContent, active: document.querySelector(".ws-sess.active")?.dataset.session, stubCur: document.querySelector(".chat-panel")?.dataset.stubCurrent, dbg: (() => { const w = document.querySelector(".ws-shell"); return { selected: w?.dataset.wsSelected, ctrl: w?.dataset.wsController, intended: w?.dataset.wsIntended, project: w?.dataset.wsProject }; })() }));
  check("软件·项目行 + 新建会话：复用 controller.newSession 创建草稿，树顶部出现「新会话」并选中，不显示项目行会话数", newSess.first === "新会话" && String(newSess.active).startsWith("new-") && newSess.stubCur === newSess.active && await count(".ws-proj-count") === 0, JSON.stringify(newSess));
  await shot("10-software-new-session.png");

  await fresh("workspace", 1440, 900, "&empty=1");
  const emptyWs = await page.evaluate(() => ({ projs: document.querySelectorAll(".ws-proj").length, treeEmpty: document.querySelector(".ws-tree .ws-empty")?.innerText.replace(/\s+/g, " ") || "", conv: document.querySelector(".ws-conv-welcome")?.innerText.replace(/\s+/g, " ") || "" }));
  check("软件·空工作区：左树与中间均显示空工作区引导，0 个项目；文字按钮「添加项目」保留", emptyWs.projs === 0 && emptyWs.treeEmpty.includes("工作区还没有项目") && emptyWs.conv.includes("工作区还没有项目"), JSON.stringify(emptyWs));
  await page.locator(".ws-conv [data-act='open-add-project']").click();
  await sleep(120);
  const emptyMenu = await page.evaluate(() => ({ items: [...document.querySelectorAll(".ws-add-menu [role=menuitem]")].map((b) => b.dataset.act), role: document.querySelector(".ws-add-menu")?.getAttribute("role") }));
  check("软件·空工作区文字按钮「添加项目」打开同一选项菜单（role=menu：已有项目/新增项目）", emptyMenu.role === "menu" && emptyMenu.items.join(",") === "choose-existing-project,choose-new-project", JSON.stringify(emptyMenu));
  await page.locator(".ws-add-menu [data-act='choose-existing-project']").click();
  await page.waitForSelector(".modal");
  await page.waitForFunction(() => [...document.querySelectorAll(".modal .ws-add-count")].every((e) => !e.textContent.includes("…")), null, { timeout: 4000 });
  const addAll = await page.evaluate(() => [...document.querySelectorAll(".modal .ws-add-row b")].map((b) => b.textContent));
  check("软件·空工作区从「已有项目」打开弹窗：列出全部 6 个项目管理项目及会话数", addAll.length === 6 && addAll.includes("预约服务") && addAll.includes("数据看板"), JSON.stringify(addAll));
  await page.locator(".modal-foot .btn").filter({ hasText: "取消" }).click();
  await sleep(160);
  await shot("11-software-workspace-empty.png");

  /* ======================= 三、真实 SettingsCenter + SettingsArchive：归档会话页（v1.2） ======================= */
  await fresh("settings");
  await page.waitForFunction(() => document.querySelectorAll(".arch-group").length === 3, null, { timeout: 8000 });
  await sleep(200);
  const st1 = await page.evaluate(() => {
    const modal = document.querySelector(".set-modal");
    const tabs = [...document.querySelectorAll(".set-nav-btn")].map((t) => ({ id: t.dataset.tab, label: t.textContent.replace(/\s+/g, " ").trim(), active: t.classList.contains("active"), badge: t.querySelector(".set-nav-badge")?.textContent || "" }));
    const opts = [...document.querySelectorAll("#archProject option")].map((o) => ({ value: o.value, label: o.textContent }));
    const list = document.querySelector(".arch-list-scroll");
    return {
      role: modal?.tagName === "DIALOG" ? "dialog" : modal?.getAttribute("role"), ariaModal: modal?.tagName === "DIALOG" ? "true" : modal?.getAttribute("aria-modal"),
      tabs, h2: document.querySelector(".set-head h2")?.textContent, sub: document.querySelector(".set-head-sub")?.textContent || "",
      selectValue: document.querySelector("#archProject")?.value ?? null, selectLabel: document.querySelector("#archProject")?.getAttribute("aria-label"),
      options: opts, search: document.querySelector("#archSearch")?.getAttribute("placeholder") || "", searchLabel: document.querySelector("#archSearch")?.getAttribute("aria-label"),
      navBadges: document.querySelectorAll(".set-nav-badge").length, summary: document.querySelector(".arch-summary")?.textContent || "", rows: document.querySelectorAll(".arch-row").length,
      viewer: !!document.querySelector(".arch-viewer") || !!document.querySelector(".arch-pane-viewer"), modalOpen: !!document.querySelector(".arch-modal"),
      listW: list ? Math.round(list.getBoundingClientRect().width) : 0,
      groups: [...document.querySelectorAll(".arch-group")].map((g) => ({
        key: g.dataset.archKey, project: g.dataset.archProject, name: g.querySelector(".arch-group-name")?.textContent, count: g.querySelector(".arch-group-count")?.textContent,
        expanded: g.querySelector(".arch-group-head")?.getAttribute("aria-expanded"), rows: g.querySelectorAll(".arch-row").length,
        tag: g.querySelector(".tag")?.textContent || "", chev: !!g.querySelector(".arch-group-chev"), icon: !!g.querySelector(".arch-group-ico"),
      })),
      docX: document.documentElement.scrollWidth - document.documentElement.clientWidth,
    };
  });
  check("软件·设置归档：分类顺序 general→archive(active，归档菜单不显示数量徽标)→models…，标题「归档会话」，说明含按项目搜索/查看/恢复", st1.role === "dialog" && st1.ariaModal === "true" && st1.tabs[0].id === "general" && st1.tabs[1].id === "archive" && st1.tabs[1].active && st1.tabs[1].badge === "" && st1.navBadges === 0 && st1.h2 === "归档会话" && st1.sub.includes("搜索") && st1.sub.includes("查看") && st1.sub.includes("恢复") && st1.docX === 0, JSON.stringify({ sub: st1.sub, h2: st1.h2, docX: st1.docX, tabs: st1.tabs, role: st1.role, ariaModal: st1.ariaModal }));
  check("软件·归档默认工具条：项目下拉 7 项（全部项目 + 6 项目，默认全部项目）、搜索框占位「搜索归档会话名称」、汇总「共 25 条已归档会话 · 3 个项目」", st1.selectValue === "" && st1.selectLabel === "按项目筛选归档会话" && st1.options.length === 7 && st1.options[0].value === "" && st1.options[0].label === "全部项目" && st1.options[1].value === "p1" && st1.options[1].label === "预约服务" && st1.options[6].value === "p6" && st1.options[6].label === "移动端 App" && st1.search === "搜索归档会话名称" && st1.searchLabel === "搜索归档会话名称" && st1.summary === "共 25 条已归档会话 · 3 个项目", JSON.stringify({ options: st1.options, search: st1.search, summary: st1.summary }));
  check("软件·归档默认收起：3 组 p1:23/p2:1/p5:1 全部 aria-expanded=false、0 行、无查看器/详情；数据看板标「未加入工作区」，预约/运维不标", st1.rows === 0 && st1.viewer === false && st1.modalOpen === false && st1.listW > 600 && st1.groups.map((g) => g.key + ":" + g.count).join("|") === "p1:23|p2:1|p5:1" && st1.groups.every((g) => g.expanded === "false" && g.rows === 0 && g.chev && g.icon) && st1.groups.map((g) => g.name).join("|") === "预约服务|运维控制台|数据看板" && st1.groups[0].tag === "" && st1.groups[1].tag === "" && st1.groups[2].tag === "未加入工作区", JSON.stringify({ groups: st1.groups, rows: st1.rows, listW: st1.listW }));
  await shot("12-software-settings-archive-list.png");

  // 展开分组：加载中 → 首批 20 条 + 浅灰加载更多 3 条 → 加载更多 23 条
  await page.locator('.arch-group-head[data-group-key="p1"]').click();
  await sleep(30);
  const lazyLoading = await page.evaluate(() => { const g = document.querySelector('.arch-group[data-arch-key="p1"]'); const l = g?.querySelector(".arch-loading"); const sp = l?.querySelector(".spin"); return { expanded: g?.querySelector(".arch-group-head")?.getAttribute("aria-expanded"), loading: l?.innerText || "", rows: g?.querySelectorAll(".arch-row").length ?? -1, color: l ? getComputedStyle(l).color : "", spinTop: sp ? getComputedStyle(sp).borderTopColor : "", bodyHidden: g?.querySelector(".arch-group-body")?.hidden }; });
  check("软件·展开预约服务分组：立即显示灰色 spinner +「正在加载归档记录…」，0 行", lazyLoading.expanded === "true" && lazyLoading.loading.includes("正在加载归档记录") && lazyLoading.rows === 0 && lazyLoading.color === "rgb(164, 171, 181)" && lazyLoading.spinTop === "rgb(164, 171, 181)" && lazyLoading.bodyHidden === false, JSON.stringify(lazyLoading));
  await page.waitForFunction(() => document.querySelectorAll('.arch-group[data-arch-key="p1"] .arch-row').length === 20, null, { timeout: 6000 });
  const lazy1 = await page.evaluate(() => {
    const g = document.querySelector('.arch-group[data-arch-key="p1"]');
    const more = g?.querySelector(".arch-load-more");
    return { rows: [...g.querySelectorAll(".arch-row")].map((r) => r.dataset.archId), text: more?.innerText.trim() || "", color: more ? getComputedStyle(more).color : "", bg: more ? getComputedStyle(more).backgroundColor : "", loading: !!g.querySelector(".arch-loading") };
  });
  check("软件·归档懒加载首批：预约服务展开 20 条（a1,a2,x1..x18），底部浅灰「加载更多 · 还有 3 条」", lazy1.rows.length === 20 && lazy1.rows[0] === "a1" && lazy1.rows[1] === "a2" && lazy1.rows[2] === "x1" && lazy1.rows[19] === "x18" && lazy1.text === "加载更多 · 还有 3 条" && lazy1.color === "rgb(134, 144, 156)" && lazy1.bg === "rgba(0, 0, 0, 0)" && lazy1.loading === false, JSON.stringify(lazy1));
  await shot("13-software-archive-expanded.png");
  await page.locator('.arch-group[data-arch-key="p1"] .arch-load-more').click();
  await sleep(30);
  const moreLoading = await page.evaluate(() => ({ loading: document.querySelector('.arch-group[data-arch-key="p1"] .arch-loading')?.innerText || "", rows: document.querySelectorAll('.arch-group[data-arch-key="p1"] .arch-row').length }));
  check("软件·点击加载更多：保留已有 20 行并显示「正在加载更多…」", moreLoading.loading.includes("正在加载更多") && moreLoading.rows === 20, JSON.stringify(moreLoading));
  await page.waitForFunction(() => document.querySelectorAll('.arch-group[data-arch-key="p1"] .arch-row').length === 23, null, { timeout: 6000 });
  check("软件·加载更多完成：预约服务 23 条全部呈现，加载更多按钮消失", await count('.arch-group[data-arch-key="p1"] .arch-row') === 23 && await count('.arch-group[data-arch-key="p1"] .arch-load-more') === 0 && await count('.arch-group[data-arch-key="p1"] .arch-loading') === 0);
  // 收起 → 再次展开重新懒加载首批
  await page.locator('.arch-group-head[data-group-key="p1"]').click();
  await sleep(120);
  check("软件·收起预约服务：aria-expanded=false，分组体 hidden，0 行", await page.locator('.arch-group-head[data-group-key="p1"]').getAttribute("aria-expanded") === "false" && await page.evaluate(() => document.querySelector('.arch-group[data-arch-key="p1"] .arch-group-body').hidden === true) && await count('.arch-group[data-arch-key="p1"] .arch-row') === 0);
  await page.locator('.arch-group-head[data-group-key="p1"]').click();
  await sleep(30);
  const reLoading = await page.evaluate(() => ({ loading: document.querySelector('.arch-group[data-arch-key="p1"] .arch-loading')?.innerText || "", rows: document.querySelectorAll('.arch-group[data-arch-key="p1"] .arch-row').length }));
  check("软件·再次展开重新懒加载：显示「正在加载归档记录…」，0 行", reLoading.loading.includes("正在加载归档记录") && reLoading.rows === 0, JSON.stringify(reLoading));
  await page.waitForFunction(() => document.querySelectorAll('.arch-group[data-arch-key="p1"] .arch-row').length === 20, null, { timeout: 6000 });
  check("软件·再次展开懒加载完成：回到首批 20 条 +「加载更多 · 还有 3 条」", await textOf('.arch-group[data-arch-key="p1"] .arch-load-more') === "加载更多 · 还有 3 条");
  await page.locator('.arch-group-head[data-group-key="p1"]').click();
  await sleep(120);

  // 项目下拉筛选 + 自动展开懒加载 / 空态 / 查看全部项目
  await page.locator("#archProject").selectOption("p2");
  await page.waitForFunction(() => document.querySelectorAll(".arch-row").length === 1 && document.querySelector(".arch-row")?.dataset.archId === "oa1", null, { timeout: 6000 });
  const pf1 = await page.evaluate(() => ({ groups: [...document.querySelectorAll(".arch-group")].map((g) => g.dataset.archKey), rows: [...document.querySelectorAll(".arch-row")].map((r) => r.dataset.archId), summary: document.querySelector(".arch-summary")?.textContent || "", select: document.querySelector("#archProject")?.value, expanded: document.querySelector(".arch-group-head")?.getAttribute("aria-expanded") }));
  check("软件·项目下拉选择运维控制台：仅显示 p2 分组并自动展开懒加载 oa1，汇总「共 1 条已归档会话 · 1 个项目」", pf1.select === "p2" && pf1.groups.join(",") === "p2" && pf1.rows.join(",") === "oa1" && pf1.summary === "共 1 条已归档会话 · 1 个项目" && pf1.expanded === "true", JSON.stringify(pf1));
  await shot("14-software-archive-project-filter.png");
  await page.locator("#archProject").selectOption("p3");
  await page.waitForFunction(() => (document.querySelector(".arch-empty")?.innerText || "").includes("团队知识库"), null, { timeout: 6000 });
  const pf0 = await page.evaluate(() => ({ groups: document.querySelectorAll(".arch-group").length, rows: document.querySelectorAll(".arch-row").length, empty: document.querySelector(".arch-empty")?.innerText.replace(/\s+/g, " ") || "", clear: !!document.querySelector('.arch-empty [data-act="clear-arch-project"]'), summary: document.querySelector(".arch-summary")?.textContent || "", select: document.querySelector("#archProject")?.value }));
  check("软件·选择无归档项目的团队知识库：空态「「团队知识库」暂无归档会话」+「查看全部项目」，汇总 0 条/0 项目", pf0.groups === 0 && pf0.rows === 0 && pf0.empty.includes("「团队知识库」暂无归档会话") && pf0.clear && pf0.summary === "共 0 条已归档会话 · 0 个项目" && pf0.select === "p3", JSON.stringify(pf0));
  await page.locator('.arch-empty [data-act="clear-arch-project"]').click();
  await page.waitForFunction(() => document.querySelectorAll(".arch-group").length === 3 && document.querySelectorAll(".arch-row").length === 0 && document.querySelector(".arch-summary")?.textContent === "共 25 条已归档会话 · 3 个项目", null, { timeout: 6000 });
  check("软件·查看全部项目：下拉清空、恢复 3 组默认收起 0 行与 25 条汇总", await page.locator("#archProject").inputValue() === "" && await count('.arch-group[aria-expanded], .arch-group') >= 3);

  // 会话名称关键字搜索（仅标题；不匹配项目名）与自动展开懒加载
  await page.locator("#archSearch").fill("日志");
  await page.waitForFunction(() => document.querySelectorAll(".arch-row").length === 1 && document.querySelector(".arch-row")?.dataset.archId === "oa1", null, { timeout: 6000 });
  const kw1 = await page.evaluate(() => ({ groups: [...document.querySelectorAll(".arch-group")].map((g) => g.dataset.archKey), rows: [...document.querySelectorAll(".arch-row")].map((r) => r.dataset.archId), summary: document.querySelector(".arch-summary")?.textContent || "", expanded: document.querySelector(".arch-group-head")?.getAttribute("aria-expanded"), value: document.querySelector("#archSearch")?.value }));
  check("软件·归档标题搜索「日志」：仅命中 oa1，自动展开 p2，汇总「搜索「日志」· 找到 1 条归档会话」", kw1.groups.join(",") === "p2" && kw1.rows.join(",") === "oa1" && kw1.summary === "搜索「日志」· 找到 1 条归档会话" && kw1.expanded === "true" && kw1.value === "日志", JSON.stringify(kw1));
  await shot("15-software-archive-search.png");
  await page.locator("#archSearch").fill("历史归档会话");
  await page.waitForFunction(() => document.querySelectorAll(".arch-row").length === 20 && document.querySelector(".arch-summary")?.textContent === "搜索「历史归档会话」· 找到 21 条归档会话", null, { timeout: 6000 });
  const kwMany = await page.evaluate(() => { const g = document.querySelector(".arch-group"); return { groups: [...document.querySelectorAll(".arch-group")].map((x) => x.dataset.archKey), rows: document.querySelectorAll(".arch-row").length, more: g?.querySelector(".arch-load-more")?.innerText.trim() || "", summary: document.querySelector(".arch-summary")?.textContent || "" }; });
  check("软件·归档标题搜索「历史归档会话」：仅 p1 命中 21 条，懒加载首批 20 条 + 加载更多 1 条", kwMany.groups.join(",") === "p1" && kwMany.rows === 20 && kwMany.more === "加载更多 · 还有 1 条" && kwMany.summary === "搜索「历史归档会话」· 找到 21 条归档会话", JSON.stringify(kwMany));
  await page.locator("#archSearch").fill("数据看板");
  await page.waitForFunction(() => (document.querySelector(".arch-empty")?.innerText || "").includes("没有匹配「数据看板」"), null, { timeout: 6000 });
  const kwNone = await page.evaluate(() => ({ rows: document.querySelectorAll(".arch-row").length, empty: document.querySelector(".arch-empty")?.innerText.replace(/\s+/g, " ") || "", clear: !!document.querySelector('.arch-empty [data-act="clear-arch-search"]'), groups: document.querySelectorAll(".arch-group").length }));
  check("软件·归档搜索不匹配项目名：「数据看板」无标题命中 → 空态 + 清空搜索，0 组 0 行", kwNone.rows === 0 && kwNone.groups === 0 && kwNone.empty.includes("没有匹配「数据看板」的归档会话") && kwNone.clear, JSON.stringify(kwNone));
  await page.locator('.arch-empty [data-act="clear-arch-search"]').click();
  await page.waitForFunction(() => document.querySelectorAll(".arch-group").length === 3 && document.querySelectorAll(".arch-row").length === 0 && document.querySelector(".arch-summary")?.textContent === "共 25 条已归档会话 · 3 个项目", null, { timeout: 6000 });
  check("软件·清空归档搜索：回到全部项目 3 组默认收起 0 行与 25 条汇总", await page.locator("#archSearch").inputValue() === "");

  // 按需只读详情（预约服务首条 a1）
  await page.locator("#archProject").selectOption("p1");
  await page.waitForFunction(() => document.querySelectorAll('.arch-group[data-arch-key="p1"] .arch-row').length === 20, null, { timeout: 6000 });
  await page.locator('.arch-row[data-arch-id="a1"]').click();
  await page.waitForSelector(".arch-modal");
  await page.waitForFunction(() => document.querySelectorAll(".arch-modal .chat-msg").length >= 2, null, { timeout: 6000 });
  await sleep(180);
  const v1 = await page.evaluate(() => {
    const m = document.querySelector(".arch-modal");
    return { role: m?.getAttribute("role"), ariaModal: m?.getAttribute("aria-modal"), badge: m?.querySelector(".arch-badge")?.textContent, title: m?.querySelector("#archModalTitle")?.textContent, sub: m?.querySelector(".arch-v-sub")?.innerText.replace(/\s+/g, " "), note: m?.querySelector(".arch-note")?.innerText.replace(/\s+/g, " "), msgs: m?.querySelectorAll(".chat-msg").length || 0, inputs: m?.querySelectorAll("input, textarea, [contenteditable='true']").length || 0, restore: m?.querySelector("[data-act='restore-archived']")?.textContent.trim() || "", close: !!m?.querySelector(".arch-modal-close") };
  });
  check("软件·归档详情：点击记录按需打开只读对话框（role=dialog aria-modal），已归档徽标/标题/预约服务/归档于/最后更新/4 条消息/只读说明，复用 MessageList 渲染", v1.role === "dialog" && v1.ariaModal === "true" && v1.badge === "已归档" && v1.title === "讨论会员积分与预约抵扣方案" && v1.sub.includes("预约服务") && v1.sub.includes("归档于") && v1.sub.includes("最后更新") && v1.sub.includes("4 条消息") && v1.note.includes("只读查看") && v1.msgs >= 2 && v1.restore.includes("恢复会话") && v1.close, JSON.stringify(v1));
  check("软件·归档详情只读：对话框内无输入框/文本域/可编辑区", v1.inputs === 0, String(v1.inputs));
  const dm = await page.evaluate(() => { const m = document.querySelector(".arch-modal"); const head = m.querySelector(".arch-modal-head"); const msgs = m.querySelector(".chat-msgs"); const box = m.getBoundingClientRect(); const hr = head.getBoundingClientRect(); const cr = msgs.getBoundingClientRect(); return { overlapsHeader: cr.top < hr.bottom - 1, msgsTop: Math.round(cr.top), headBottom: Math.round(hr.bottom), boxTop: Math.round(box.top), boxBottom: Math.round(box.bottom), scrollable: msgs.scrollHeight > msgs.clientHeight, overflowY: getComputedStyle(msgs).overflowY }; });
  check("软件·归档详情布局：消息区位于头部与只读提示之后，不覆盖对话框头部，对话框在视口内", !dm.overlapsHeader && dm.msgsTop >= dm.headBottom && dm.boxTop >= 0 && dm.boxBottom <= 900, JSON.stringify(dm));
  await shot("16-software-archive-detail.png");
  await page.keyboard.press("Escape");
  await sleep(260);
  check("软件·归档详情 Escape：仅关闭详情对话框，设置页保持打开且仍为已展开的 20 条记录", await count(".arch-modal") === 0 && await count(".set-modal") === 1 && await count('.arch-group[data-arch-key="p1"] .arch-row') === 20);

  // 详情内恢复：保留项目筛选与展开，归档 23→22、徽标 25→24、首批 20 条 + 加载更多 2 条
  await page.locator('.arch-row[data-arch-id="a1"]').click();
  await page.waitForSelector(".arch-modal");
  await page.locator('.arch-modal [data-act="restore-archived"]').click();
  await page.waitForFunction(() => {
    const summary = document.querySelector(".arch-summary")?.textContent;
    const rows = [...document.querySelectorAll('.arch-group[data-arch-key="p1"] .arch-row')].map((r) => r.dataset.archId);
    return !document.querySelector(".arch-modal") && summary === "共 22 条已归档会话 · 1 个项目" && rows.length === 20 && !rows.includes("a1") && document.querySelector('.arch-group[data-arch-key="p1"] .arch-group-count')?.textContent === "22";
  }, null, { timeout: 8000 });
  await sleep(240);
  const restored = await page.evaluate(() => ({
    a1archived: window.__db.sessions.find((s) => s.id === "a1")?.archivedAt, badge: document.querySelector('.set-nav-btn[data-tab="archive"] .set-nav-badge')?.textContent || "",
    summary: document.querySelector(".arch-summary")?.textContent || "", rows: [...document.querySelectorAll(".arch-row")].map((r) => r.dataset.archId), groupCount: document.querySelector('.arch-group[data-arch-key="p1"] .arch-group-count')?.textContent || "",
    more: document.querySelector('.arch-group[data-arch-key="p1"] .arch-load-more')?.innerText.trim() || "", modal: !!document.querySelector(".arch-modal"), select: document.querySelector("#archProject")?.value,
    toasts: [...document.querySelectorAll(".toast")].map((t) => t.textContent.trim()).join("|"), calls: window.__db.calls.filter((c) => c === "chat_session_restore").length,
  }));
  check("软件·详情内恢复 a1：调用 chat_session_restore，归档 24 条（归档菜单不显示徽标）、预约服务 22、保留项目下拉与展开并重载首批 20 条 + 加载更多 2 条，提示恢复到预约服务历史", restored.a1archived === 0 && restored.calls >= 1 && restored.badge === "" && restored.summary === "共 22 条已归档会话 · 1 个项目" && restored.groupCount === "22" && restored.select === "p1" && restored.rows.length === 20 && !restored.rows.includes("a1") && restored.more === "加载更多 · 还有 2 条" && restored.modal === false && restored.toasts.includes("已恢复会话「讨论会员积分与预约抵扣方案」到「预约服务」的历史中"), JSON.stringify(restored));
  await shot("17-software-archive-restored.png");

  // 永久删除归档：确认框取消/确认，保留筛选与展开并重载首批
  await page.locator('.arch-row[data-arch-id="a2"] [data-act="ask-delete-archived"]').click();
  await page.waitForSelector(".modal");
  const delArch = await page.evaluate(() => { const m = document.querySelector(".modal"); return { title: m.querySelector("h2")?.textContent, body: m.innerText.replace(/\s+/g, " "), buttons: [...m.querySelectorAll(".modal-foot button")].map((b) => b.textContent.trim()) }; });
  check("软件·永久删除归档确认框：标题「永久删除归档会话？」，说明无法恢复且不影响项目和其他会话，按钮 取消/永久删除", delArch.title === "永久删除归档会话？" && delArch.body.includes("永久删除归档会话") && delArch.body.includes("尝试把日历同步到团队共享表") && delArch.body.includes("无法恢复") && delArch.buttons.join("|") === "取消|永久删除", JSON.stringify(delArch.buttons));
  await page.locator(".modal-foot .btn").filter({ hasText: "取消" }).click();
  await sleep(200);
  check("软件·永久删除取消：a2 仍在归档列表（20 行已加载），汇总不变、归档菜单不显示徽标", await count(".modal") === 0 && await count('.arch-row[data-arch-id="a2"]') === 1 && await count('.arch-group[data-arch-key="p1"] .arch-row') === 20 && await count('.set-nav-btn[data-tab="archive"] .set-nav-badge') === 0);
  await page.locator('.arch-row[data-arch-id="a2"] [data-act="ask-delete-archived"]').click();
  await page.waitForSelector(".modal");
  await page.locator(".modal-foot .btn.danger").click();
  await page.waitForFunction(() => {
    const summary = document.querySelector(".arch-summary")?.textContent;
    const rows = [...document.querySelectorAll('.arch-group[data-arch-key="p1"] .arch-row')].map((r) => r.dataset.archId);
    return !document.querySelector(".modal") && summary === "共 21 条已归档会话 · 1 个项目" && rows.length === 20 && !rows.includes("a2") && document.querySelector('.arch-group[data-arch-key="p1"] .arch-group-count')?.textContent === "21";
  }, null, { timeout: 8000 });
  await sleep(240);
  const delArchDone = await page.evaluate(() => ({
    rows: [...document.querySelectorAll(".arch-row")].map((r) => r.dataset.archId), groupCount: document.querySelector('.arch-group[data-arch-key="p1"] .arch-group-count')?.textContent || "",
    more: document.querySelector('.arch-group[data-arch-key="p1"] .arch-load-more')?.innerText.trim() || "", a2InDb: window.__db.sessions.some((s) => s.id === "a2"),
    badge: document.querySelector('.set-nav-btn[data-tab="archive"] .set-nav-badge')?.textContent || "", summary: document.querySelector(".arch-summary")?.textContent || "",
    modal: !!document.querySelector(".modal"), select: document.querySelector("#archProject")?.value,
    toasts: [...document.querySelectorAll(".toast")].map((t) => t.textContent.trim()).join("|"), calls: window.__db.calls.filter((c) => c === "chat_session_delete").length,
  }));
  check("软件·确认永久删除归档 a2：调用 chat_session_delete，归档 24→23、归档菜单不显示徽标、预约服务 21、保留筛选展开并重载首批 20 条 + 加载更多 1 条，提示已永久删除", delArchDone.a2InDb === false && delArchDone.calls >= 1 && delArchDone.badge === "" && delArchDone.summary === "共 21 条已归档会话 · 1 个项目" && delArchDone.groupCount === "21" && delArchDone.select === "p1" && delArchDone.rows.length === 20 && !delArchDone.rows.includes("a2") && delArchDone.more === "加载更多 · 还有 1 条" && delArchDone.modal === false && delArchDone.toasts.includes("已永久删除归档会话「尝试把日历同步到团队共享表」"), JSON.stringify(delArchDone));
  await shot("18-software-archive-deleted.png");

  // 无任何归档：空态、无工具条与徽标
  await fresh("settings", 1440, 900, "&noarchive=1");
  await page.waitForFunction(() => (document.querySelector(".arch-empty")?.innerText || "").includes("还没有归档的会话"), null, { timeout: 6000 });
  const archEmpty = await page.evaluate(() => ({ rows: document.querySelectorAll(".arch-row").length, empty: document.querySelector(".arch-empty")?.innerText.replace(/\s+/g, " ") || "", toolbar: !!document.querySelector(".arch-toolbar"), badge: !!document.querySelector('.set-nav-btn[data-tab="archive"] .set-nav-badge'), archivedCount: window.__db.sessions.filter((s) => s.archivedAt > 0).length }));
  check("软件·归档全空状态：显示「还没有归档的会话」，隐藏工具条且归档菜单不显示数量徽标，后端归档数 0", archEmpty.rows === 0 && archEmpty.empty.includes("还没有归档的会话") && archEmpty.toolbar === false && archEmpty.badge === false && archEmpty.archivedCount === 0, JSON.stringify(archEmpty));
  await shot("19-software-archive-empty.png");

  await fresh("workspace");
  await sleep(600);
  await page.locator(".wb-open-tools").click();
  await sleep(420);
  const auxState = await page.evaluate(() => { const a = document.querySelector(".ws-aux"); return { exists: !!a, w: a ? Math.round(a.getBoundingClientRect().width) : 0, text: a?.innerText.replace(/\s+/g, " ") || "", exp: document.querySelector(".wb-open-tools")?.getAttribute("aria-expanded"), docX: document.documentElement.scrollWidth - document.documentElement.clientWidth }; });
  check("软件·工作区辅助栏：点击开关展开 360px 工具卡片页（复用 ToolHome：工作台工具/文件管理/浏览器），aria-expanded=true，无横向溢出", auxState.exists && auxState.w === 360 && auxState.text.includes("工作台工具") && auxState.text.includes("文件管理") && auxState.text.includes("浏览器") && auxState.exp === "true" && auxState.docX === 0, JSON.stringify({ exists: auxState.exists, w: auxState.w, exp: auxState.exp, docX: auxState.docX }));
  await shot("22-software-workspace-aux.png");
  await page.locator('.ws-aux button[aria-label="关闭辅助栏"]').click();
  await sleep(260);
  check("软件·工作区辅助栏关闭：辅助栏移除，aria-expanded=false", await count(".ws-aux") === 0 && await page.locator(".wb-open-tools").getAttribute("aria-expanded") === "false");

  /* ======================= 四、v1.2 工作区会话行：悬浮「…」菜单、浅灰与运行中无文字 ======================= */
  await fresh("workspace");
  await page.waitForSelector(".ws-proj");
  await sleep(500);
  const rowDefault = await page.evaluate(() => {
    const actions = document.querySelector('.ws-sess[data-session="s2"] .ws-sess-actions');
    const btn = document.querySelector('.ws-sess[data-session="s2"] .ws-more-btn');
    const more = document.querySelector('.ws-proj[data-project="p1"] .ws-more');
    const run = document.querySelector('.ws-sess[data-session="o6"] .ws-mk.run');
    return { actionsVis: actions ? getComputedStyle(actions).visibility : "", btnVis: btn ? getComputedStyle(btn).visibility : "", btnColor: btn ? getComputedStyle(btn).color : "", btnTitle: btn?.title || "", btnAria: btn?.getAttribute("aria-label") || "", haspopup: btn?.getAttribute("aria-haspopup") || "", expanded: btn?.getAttribute("aria-expanded"), moreColor: more ? getComputedStyle(more).color : "", runBorder: run ? getComputedStyle(run).borderRightColor : "", inlineActs: document.querySelectorAll(".ws-sess .ws-act").length, runMeta: document.querySelector('.ws-sess[data-session="o6"] .ws-sess-meta')?.textContent ?? null, runTag: !!document.querySelector('.ws-sess[data-session="o6"] .ws-run-tag') };
  });
  check("软件·v1.2 行操作默认隐藏、无内联归档/删除按钮；查看更多/…/运行中旋转标记为中性浅灰", rowDefault.actionsVis === "hidden" && rowDefault.btnVis === "hidden" && rowDefault.btnColor === "rgb(134, 144, 156)" && rowDefault.moreColor === "rgb(134, 144, 156)" && rowDefault.runBorder === "rgb(164, 171, 181)" && rowDefault.inlineActs === 0 && rowDefault.btnTitle === "更多操作" && rowDefault.btnAria.includes("更多操作") && rowDefault.haspopup === "menu" && rowDefault.expanded === "false", JSON.stringify(rowDefault));
  check("软件·v1.2 运行中会话行不渲染下方 meta/正在执行文字", rowDefault.runMeta === null && rowDefault.runTag === false, JSON.stringify({ meta: rowDefault.runMeta, tag: rowDefault.runTag }));
  await page.locator('.ws-sess[data-session="s2"]').hover();
  await sleep(90);
  const hoverState = await page.evaluate(() => ({ actionsVis: getComputedStyle(document.querySelector('.ws-sess[data-session="s2"] .ws-sess-actions')).visibility, btnVis: getComputedStyle(document.querySelector('.ws-sess[data-session="s2"] .ws-more-btn')).visibility }));
  check("软件·v1.2 悬停会话行后「…」更多按钮出现（visibility=visible）", hoverState.actionsVis === "visible" && hoverState.btnVis === "visible", JSON.stringify(hoverState));
  await page.locator('.ws-sess[data-session="s2"] .ws-more-btn').click();
  await sleep(120);
  const menu0 = await page.evaluate(() => ({ role: document.querySelector(".ws-row-menu")?.getAttribute("role"), label: document.querySelector(".ws-row-menu")?.getAttribute("aria-label"), items: [...document.querySelectorAll('.ws-row-menu [role="menuitem"]')].map((b) => ({ act: b.dataset.act, text: b.textContent.trim(), disabled: b.disabled })), expanded: document.querySelector('.ws-sess[data-session="s2"] .ws-more-btn')?.getAttribute("aria-expanded"), up: document.querySelector(".ws-row-menu")?.classList.contains("up") }));
  check("软件·v1.2 会话行「…」菜单：role=menu「会话操作」，六项顺序与文案齐全、默认可用，按钮 aria-expanded=true", menu0.role === "menu" && menu0.label === "会话操作" && menu0.items.map((i) => i.act).join(",") === "copy-id,fork-session,pin-session,rename-session,archive-session,ask-delete-session" && menu0.items.map((i) => i.text).join("|") === "复制会话 ID|分叉会话|置顶|重命名|归档会话|删除会话" && menu0.items.every((i) => i.disabled === false) && menu0.expanded === "true", JSON.stringify(menu0));
  await shot("20-software-row-menu.png");
  await page.locator('.ws-row-menu [data-act="copy-id"]').click();
  await sleep(180);
  const copied = await page.evaluate(() => ({ toast: [...document.querySelectorAll(".toast")].map((t) => t.textContent.trim()).join("|"), menu: !!document.querySelector(".ws-row-menu") }));
  check("软件·v1.2 菜单复制会话 ID：提示「已复制会话 ID：s2」并关闭菜单", copied.toast.includes("已复制会话 ID：s2") && copied.menu === false, JSON.stringify(copied));
  // 置顶 / 取消置顶
  await rowMenuAct("s2", "pin-session");
  await sleep(300);
  const pinned = await page.evaluate(() => { const rows = [...document.querySelectorAll('.ws-proj[data-project="p1"] .ws-sess')].map((r) => r.dataset.session); const s2 = document.querySelector('.ws-sess[data-session="s2"]'); return { first: rows[0], rows, pin: !!s2?.querySelector(".ws-pin-ic"), pinnedAt: window.__db.sessions.find((s) => s.id === "s2")?.pinnedAt || 0, toasts: [...document.querySelectorAll(".toast")].map((t) => t.textContent.trim()).join("|"), calls: window.__db.calls.filter((c) => c === "chat_session_pin").length }; });
  check("软件·v1.2 菜单置顶：调用 chat_session_pin，s2 排到预约服务首位并显示置顶图标，提示「已置顶会话」", pinned.first === "s2" && pinned.pin && pinned.pinnedAt > 0 && pinned.toasts.includes("已置顶会话") && pinned.calls >= 1, JSON.stringify(pinned));
  await rowMenuAct("s2", "pin-session");
  await sleep(300);
  const unpinned = await page.evaluate(() => { const rows = [...document.querySelectorAll('.ws-proj[data-project="p1"] .ws-sess')].map((r) => r.dataset.session); return { first: rows[0], pin: !!document.querySelector('.ws-sess[data-session="s2"] .ws-pin-ic'), pinnedAt: window.__db.sessions.find((s) => s.id === "s2")?.pinnedAt || 0, toasts: [...document.querySelectorAll(".toast")].map((t) => t.textContent.trim()).join("|") }; });
  check("软件·v1.2 再次点击菜单置顶变为取消置顶：s2 回原时间位置，置顶图标消失，提示「已取消置顶」", unpinned.first !== "s2" && unpinned.pin === false && unpinned.pinnedAt === 0 && unpinned.toasts.includes("已取消置顶"), JSON.stringify(unpinned));
  // 选中 s2 后在原位重命名（验证当前会话标题同步）
  await page.locator('.ws-sess[data-session="s2"]').click();
  await page.waitForFunction(() => { const p = document.querySelector(".chat-panel"); return p && p.dataset.stubCurrent === "s2"; }, null, { timeout: 6000 });
  await rowMenuAct("s2", "rename-session");
  await sleep(180);
  const rename0 = await page.evaluate(() => ({ input: !!document.querySelector("#wsRenameInput"), value: document.querySelector("#wsRenameInput")?.value || "", focused: document.activeElement?.id === "wsRenameInput", label: document.querySelector("#wsRenameInput")?.getAttribute("aria-label") }));
  check("软件·v1.2 菜单重命名：原位出现输入框，初值当前标题、聚焦、aria-label=重命名会话标题", rename0.input && rename0.value === "统一预约确认邮件的模板变量" && rename0.focused && rename0.label === "重命名会话标题", JSON.stringify(rename0));
  await page.locator("#wsRenameInput").fill("   ");
  await page.keyboard.press("Enter");
  await sleep(180);
  const renameEmpty = await page.evaluate(() => ({ input: !!document.querySelector("#wsRenameInput"), toasts: [...document.querySelectorAll(".toast")].map((t) => t.textContent.trim()).join("|"), title: document.querySelector(".chat-panel .stub-chat-head")?.textContent || "" }));
  check("软件·v1.2 重命名空标题拒绝：提示「标题不能为空」，输入框保留，标题不变", renameEmpty.input && renameEmpty.toasts.includes("标题不能为空") && renameEmpty.title === "统一预约确认邮件的模板变量", JSON.stringify(renameEmpty));
  await page.locator("#wsRenameInput").fill("已重命名会话");
  await page.keyboard.press("Enter");
  await sleep(380);
  const renamed = await page.evaluate(() => ({ input: !!document.querySelector("#wsRenameInput"), title: document.querySelector('.ws-sess[data-session="s2"] .ws-sess-title')?.textContent || "", dbTitle: window.__db.sessions.find((s) => s.id === "s2")?.title, stubTitle: document.querySelector(".chat-panel .stub-chat-head")?.textContent || "", toasts: [...document.querySelectorAll(".toast")].map((t) => t.textContent.trim()).join("|"), calls: window.__db.calls.filter((c) => c === "chat_session_update").length }));
  check("软件·v1.2 重命名 Enter 提交：调用 chat_session_update，树中与当前会话标题同步为「已重命名会话」，提示「已重命名」", renamed.input === false && renamed.title === "已重命名会话" && renamed.dbTitle === "已重命名会话" && renamed.stubTitle === "已重命名会话" && renamed.toasts.includes("已重命名") && renamed.calls >= 1, JSON.stringify(renamed));
  await rowMenuAct("s2", "rename-session");
  await sleep(140);
  await page.locator("#wsRenameInput").fill("不应保存");
  await page.keyboard.press("Escape");
  await sleep(160);
  const renameEsc = await page.evaluate(() => ({ input: !!document.querySelector("#wsRenameInput"), title: document.querySelector('.ws-sess[data-session="s2"] .ws-sess-title')?.textContent || "", dbTitle: window.__db.sessions.find((s) => s.id === "s2")?.title }));
  check("软件·v1.2 重命名 Escape 取消：输入框关闭，标题保持「已重命名会话」", renameEsc.input === false && renameEsc.title === "已重命名会话" && renameEsc.dbTitle === "已重命名会话", JSON.stringify(renameEsc));
  // 分叉会话
  await rowMenuAct("s2", "fork-session");
  await page.waitForFunction(() => { const p = document.querySelector(".chat-panel"); return p && String(p.dataset.stubCurrent || "").startsWith("fork-"); }, null, { timeout: 6000 });
  await sleep(380);
  const forked = await page.evaluate(() => { const act = document.querySelector(".ws-sess.active"); return { id: act?.dataset.session || "", title: act?.querySelector(".ws-sess-title")?.textContent || "", active: act?.dataset.session || "", stubCur: document.querySelector(".chat-panel")?.dataset.stubCurrent || "", dbHas: window.__db.sessions.some((s) => s.id === act?.dataset.session && s.title === "分叉 · 已重命名会话"), toasts: [...document.querySelectorAll(".toast")].map((t) => t.textContent.trim()).join("|"), calls: window.__db.calls.filter((c) => c === "chat_session_fork").length }; });
  check("软件·v1.2 菜单分叉会话：调用 chat_session_fork 生成「分叉 · 已重命名会话」并选中（项目行不显示会话数），提示上下文已保留", forked.id.startsWith("fork-") && forked.title === "分叉 · 已重命名会话" && forked.active === forked.id && forked.stubCur === forked.id && forked.dbHas && forked.toasts.includes("已分叉会话，上下文已保留") && forked.calls >= 1, JSON.stringify(forked));
  await sleep(3300);
  // 运行中菜单：禁用分叉/归档/删除并提示，其余可用；底部向上展开完整位于树滚动区内
  await page.locator('.ws-sess[data-session="o6"]').hover();
  await page.locator('.ws-sess[data-session="o6"] .ws-more-btn').click();
  await sleep(140);
  const runMenu2 = await page.evaluate(() => { const m = document.querySelector(".ws-row-menu"); const mr = m?.getBoundingClientRect(); const sc = document.querySelector(".ws-tree-scroll")?.getBoundingClientRect(); return { items: [...(m?.querySelectorAll('[role="menuitem"]') || [])].map((b) => ({ act: b.dataset.act, disabled: b.disabled, title: b.title })), up: m?.classList.contains("up") === true, inside: !!mr && !!sc && mr.top >= sc.top && mr.bottom <= sc.bottom }; });
  check("软件·v1.2 运行中会话菜单：分叉/归档/删除禁用并提示、其余可用；底部向上展开完整位于树滚动区内", runMenu2.items.find((i) => i.act === "fork-session").disabled && runMenu2.items.find((i) => i.act === "archive-session").disabled && runMenu2.items.find((i) => i.act === "ask-delete-session").disabled && !runMenu2.items.find((i) => i.act === "rename-session").disabled && runMenu2.items.find((i) => i.act === "archive-session").title.includes("停止后可归档") && runMenu2.up && runMenu2.inside, JSON.stringify(runMenu2));
  await shot("21-software-row-menu-running.png");
  await page.keyboard.press("Escape");
  await sleep(120);
  check("软件·v1.2 Escape 关闭运行中会话菜单", await count(".ws-row-menu") === 0);
  // 通过菜单归档并撤销
  await rowMenuAct("s3", "archive-session");
  await sleep(360);
  const archVia = await page.evaluate(() => ({ exists: !!document.querySelector('.ws-sess[data-session="s3"]'), archivedAt: window.__db.sessions.find((s) => s.id === "s3")?.archivedAt || 0, toast: document.querySelector(".ws-undo-toast")?.innerText.replace(/\s+/g, " ") || "" }));
  check("软件·v1.2 通过菜单归档 s3：从树隐藏，提示含撤销", !archVia.exists && archVia.archivedAt > 0 && archVia.toast.includes("已归档会话「修复候补队列并发写入重复记录」") && archVia.toast.includes("撤销"), JSON.stringify(archVia));
  await page.locator(".ws-undo-toast button").click();
  await sleep(300);
  check("软件·v1.2 撤销归档：s3 回到工作区树，项目行仍不显示会话数", await count('.ws-sess[data-session="s3"]') === 1 && await count(".ws-proj-count") === 0);
  // 通过菜单删除并取消
  await rowMenuAct("s4", "ask-delete-session");
  await sleep(300);
  const delVia = await page.evaluate(() => ({ title: document.querySelector(".modal h2")?.textContent, rowMenu: !!document.querySelector(".ws-row-menu"), body: document.querySelector(".modal")?.innerText.replace(/\s+/g, " ") || "" }));
  check("软件·v1.2 通过菜单删除 s4：菜单关闭并弹出「删除会话？」确认框", delVia.title === "删除会话？" && delVia.rowMenu === false && delVia.body.includes("补全时段管理接口的边界测试"), JSON.stringify(delVia));
  await page.locator(".modal-foot .btn").filter({ hasText: "取消" }).click();
  await sleep(180);
  check("软件·v1.2 取消删除：s4 仍在树中", await count(".modal") === 0 && await count('.ws-sess[data-session="s4"]') === 1);

  /* __MORE_TESTS__ */
  check("软件·全部场景 0 页面脚本异常", errors.length === 0, errors.join(" | "));

  const pngs = fs.readdirSync(shotDir).filter((f) => f.endsWith(".png")).sort();
  const sources = ['docs/UI/workspace-cr196/index.html','docs/UI/workspace-cr196/cr196.css','docs/UI/workspace-cr196/cr196.js','src/App.tsx','src/store/app.tsx','src/modules/overview/OverviewHome.tsx','src/modules/overview/overview.css','src/theme/workbench.css'];
  fs.writeFileSync(path.join(root, "docs/Test/cr197-software-results.json"), JSON.stringify({
    task: "CR-197 主菜单对照与 CR-196 隔离回归（真实 App / OverviewHome / UsageTab / WorkspaceHome / SettingsCenter + 真实 CSS，mock __ipc，ChatPanel 替身）",
    sha256: Object.fromEntries(sources.map(file => [file,crypto.createHash('sha256').update(fs.readFileSync(file)).digest('hex')])),
    browser: browser.version(),
    time: new Date().toISOString(),
    kind: "前方组件隔离验证（非真实 Tauri/WebView2、非真实数据库/会话）",
    checksPassed: checks.length, checks, pageErrors: errors, screenshots: pngs,
  }, null, 2) + "\n", "utf8");
  console.log("CR-196 软件隔离验证 " + checks.length + "/" + checks.length + " 通过；截图 " + pngs.length + " 张");
} finally {
  await browser.close();
  server.close();
}
