// 主菜单默认极窄 / 底部 << >> 折叠开关 / 极窄快速悬浮提示：真实 App 组件 + 真实 CSS 的隔离验证。
import fs from "node:fs";
import path from "node:path";
import http from "node:http";
import { createRequire } from "node:module";
import { chromium } from "file:///C:/Users/gaohu/AppData/Local/npm-cache/_npx/e41f203b7505f1fb/node_modules/playwright/index.mjs";

const require = createRequire(import.meta.url);
const esbuild = require("esbuild");
const root = process.cwd();
const outDir = path.resolve("docs/tmp/mainnav-narrow-build");
const shotDir = path.resolve("docs/Test/screenshots/mainnav-narrow-software");
fs.mkdirSync(outDir, { recursive: true });
fs.mkdirSync(shotDir, { recursive: true });

const stubs = {
  "@tauri-apps/api/core": `export class Channel { constructor() { this.onmessage = null; } }
export async function invoke(cmd, args) { return window.__ipc(cmd, args); }
export function convertFileSrc(value) { return value; }`,
  "@tauri-apps/api/event": `export async function listen() { return () => {}; }`,
  "@tauri-apps/api/app": `export async function getVersion() { return "0.0.17"; }`,
  "@tauri-apps/api/window": `export function getCurrentWindow() { return { isMaximized: async () => false, onResized: async () => () => {}, onFocusChanged: async () => () => {}, minimize: async () => {}, toggleMaximize: async () => {}, startDragging: async () => {}, close: async () => {} }; }`,
};
const plugin = {
  name: "mainnav-isolate",
  setup(build) {
    build.onResolve({ filter: /^@tauri-apps\/api\/(core|event|app|window)$/ }, (args) => ({ path: args.path, namespace: "mainnav-tauri" }));
    build.onLoad({ filter: /.*/, namespace: "mainnav-tauri" }, (args) => ({ contents: stubs[args.path], loader: "js", resolveDir: root }));
    build.onResolve({ filter: /^@\/modules\/chat\/ChatPanel$/ }, () => ({ path: path.resolve(root, "scripts/cr196-harness/chatpanel-stub.tsx") }));
    build.onResolve({ filter: /\?url$/ }, (args) => ({ path: args.path, namespace: "mainnav-url" }));
    build.onLoad({ filter: /.*/, namespace: "mainnav-url" }, () => ({ contents: "export default '';", loader: "js" }));
  },
};
await esbuild.build({
  entryPoints: [path.resolve(root, "scripts/cr196-harness/harness.tsx")],
  bundle: true, outdir: outDir, format: "esm", jsx: "automatic", splitting: true,
  loader: { ".css": "css", ".woff": "file", ".woff2": "file", ".ttf": "file", ".svg": "file", ".png": "file" },
  assetNames: "[name]", plugins: [plugin], define: { "process.env.NODE_ENV": "\"development\"" }, alias: { "@": path.resolve(root, "src") }, logLevel: "warning",
});
fs.writeFileSync(path.join(outDir, "index.html"), `<!doctype html><html data-theme="light"><head><meta charset="utf-8"><title>主菜单极窄验证</title><link rel="stylesheet" href="harness.css"><link rel="stylesheet" href="fixture.css"></head><body><div id="root"></div><script type="module" src="harness.js"></script></body></html>`, "utf8");
fs.writeFileSync(path.join(outDir, "fixture.css"), `html, body, #root { height: 100%; margin: 0; overflow: hidden; }
body { background: var(--bg); color: var(--ink); font: 13px/1.5 var(--font); }`, "utf8");
for (const dir of ["ui", "brand"]) fs.mkdirSync(path.join(outDir, dir), { recursive: true });
if (fs.existsSync("public/ui/icon-sprite.svg")) fs.copyFileSync("public/ui/icon-sprite.svg", path.join(outDir, "ui/icon-sprite.svg"));
if (fs.existsSync("docs/UI/brand-assets-v2/logo-sail.png")) fs.copyFileSync("docs/UI/brand-assets-v2/logo-sail.png", path.join(outDir, "brand/logo-sail.png"));

const mime = { ".js": "text/javascript", ".css": "text/css", ".svg": "image/svg+xml", ".png": "image/png", ".woff2": "font/woff2" };
const server = http.createServer((req, res) => {
  const p = decodeURIComponent(new URL(req.url || "/", "http://127.0.0.1").pathname);
  if (p === "/favicon.ico") { res.statusCode = 204; res.end(); return; }
  try {
    const file = path.join(outDir, p === "/" ? "index.html" : p.replace(/^\//, ""));
    res.setHeader("content-type", mime[path.extname(p)] || "text/html");
    res.end(fs.readFileSync(file));
  } catch { res.statusCode = 404; res.end("nf"); }
});
await new Promise((resolve) => server.listen(0, "127.0.0.1", resolve));
const base = `http://127.0.0.1:${server.address().port}/`;
const browser = await chromium.launch({ executablePath: "C:/Program Files (x86)/Microsoft/Edge/Application/msedge.exe", headless: true, ignoreDefaultArgs: ["--hide-scrollbars"] });
const page = await browser.newPage({ viewport: { width: 1440, height: 900 }, deviceScaleFactor: 1 });
const errors = [];
page.on("pageerror", (e) => errors.push(String(e)));
await page.addInitScript({ path: path.resolve(root, "scripts/cr196-harness/mock-ipc.js") });

const checks = [];
const check = (name, ok, detail = "") => { if (!ok) throw new Error("FAIL: " + name + (detail ? " | " + detail : "")); checks.push(name); console.log("PASS " + name); };
const sleep = (ms) => page.waitForTimeout(ms);
const fresh = async (width = 1440, height = 900) => {
  await page.setViewportSize({ width, height });
  await page.goto(base + "?mode=app", { waitUntil: "load" });
  await page.waitForSelector(".nc-sidebar", { timeout: 20000 });
  await sleep(350);
};
const shot = async (name) => { await sleep(160); await page.screenshot({ path: path.join(shotDir, name) }); };
const navState = () => page.evaluate(() => {
  const side = document.querySelector(".nc-sidebar");
  const toggle = document.getElementById("navToggle");
  const avatar = document.querySelector(".nc-side-user");
  const head = document.querySelector(".nc-nav-head");
  const r = (el) => el ? el.getBoundingClientRect() : null;
  const tr = r(toggle), ar = r(side), ur = r(avatar);
  const paths = toggle ? [...toggle.querySelectorAll("svg path")].map((p) => p.getAttribute("d")) : [];
  const active = [...side.querySelectorAll(".nav-item.active")].map((b) => (b.querySelector("span:not(.nc-nav-count)") || b).textContent.trim());
  return {
    navW: Math.round(ar.width), narrow: side.classList.contains("nc-nav-narrow"), active,
    headDisplay: head ? getComputedStyle(head).display : null,
    toggleInHead: !!toggle?.closest(".nc-nav-head"), toggleInFoot: !!toggle?.closest(".nc-nav-foot"),
    label: toggle?.getAttribute("aria-label"), expanded: toggle?.getAttribute("aria-expanded"), controls: toggle?.getAttribute("aria-controls"),
    toggleDisplay: toggle ? getComputedStyle(toggle).display : null, paths,
    toggleRect: tr ? { top: Math.round(tr.top), bottom: Math.round(tr.bottom), left: Math.round(tr.left), right: Math.round(tr.right) } : null,
    avatarRect: ur ? { top: Math.round(ur.top), bottom: Math.round(ur.bottom) } : null,
    sideRight: Math.round(ar.right), docX: document.documentElement.scrollWidth - document.documentElement.clientWidth,
    itemTitle: side.querySelector(".nc-nav-item, .nav-item")?.getAttribute("title") ?? null,
    mode: window.__db.settings["ui.mainNav.mode"] ?? null,
  };
});

try {
  await fresh();
  const s0 = await navState();
  check("冷启动默认极窄 64px、工作区仍为唯一活动项、无横向溢出", s0.navW === 64 && s0.narrow && s0.active.join(",") === "工作区" && s0.docX === 0, JSON.stringify(s0));
  check("极窄默认折叠开关语义：展开主菜单 / aria-expanded=false / controls=mainNav", s0.label === "展开主菜单" && s0.expanded === "false" && s0.controls === "mainNav", JSON.stringify(s0));
  check("极窄布局：顶部标题区隐藏；开关位于底部 .nc-nav-foot 且在用户头像正上方（不重叠）", s0.headDisplay === "none" && s0.toggleInFoot && !s0.toggleInHead && s0.toggleRect.bottom <= s0.avatarRect.top && s0.avatarRect.bottom <= 900, JSON.stringify({ toggleRect: s0.toggleRect, avatarRect: s0.avatarRect }));
  check("极窄图标为 >> 双右箭头（两段向右 chevron），不再使用旧面板图标", s0.paths.join("|") === "M11 6l6 6-6 6|M5 6l6 6-6 6", JSON.stringify(s0.paths));
  check("极窄下取消原生 title，改交快速自绘悬浮提示", s0.itemTitle === null, JSON.stringify({ itemTitle: s0.itemTitle }));
  await shot("01-narrow-light.png");

  const item = page.locator(".nc-sidebar .nav-item").filter({ hasText: "项目管理" });
  const t0 = Date.now();
  await item.hover();
  await page.waitForSelector(".nc-nav-tip", { timeout: 1500 });
  const elapsed = Date.now() - t0;
  const tip = await page.evaluate(() => { const el = document.querySelector(".nc-nav-tip"); const b = el.getBoundingClientRect(); const side = document.querySelector(".nc-sidebar").getBoundingClientRect(); return { text: el.textContent, role: el.getAttribute("role"), left: Math.round(b.left), top: Math.round(b.top), height: Math.round(b.height), sideRight: Math.round(side.right), bg: getComputedStyle(el).backgroundColor, color: getComputedStyle(el).color, radius: getComputedStyle(el).borderRadius, fontSize: getComputedStyle(el).fontSize }; });
  check("悬浮极窄菜单图标：60ms 档快速出现自绘提示，内容为该菜单名称（含数量）", elapsed < 700 && tip.text === "项目管理（6 个项目）" && tip.role === "tooltip", JSON.stringify({ elapsed, tip }));
  check("悬浮提示位于图标右侧、不与侧栏重叠，圆角深色气泡样式生效", tip.left >= tip.sideRight && tip.radius === "6px" && tip.fontSize === "12px" && tip.bg !== tip.color, JSON.stringify(tip));
  await page.screenshot({ path: path.join(shotDir, "02-tip-projects-light.png") });
  await page.mouse.move(900, 500);
  await sleep(180);
  check("鼠标移开后悬浮提示立即消失", await page.locator(".nc-nav-tip").count() === 0);

  const toggleTip = await (async () => { await page.locator("#navToggle").hover(); await page.waitForSelector(".nc-nav-tip", { timeout: 1500 }); return page.locator(".nc-nav-tip").textContent(); })();
  check("底部展开开关悬浮提示为「展开主菜单」", toggleTip === "展开主菜单", String(toggleTip));
  await page.mouse.move(900, 500);

  await page.locator("#navToggle").click();
  await sleep(320);
  const s1 = await navState();
  check("点击底部 >> 展开为普通 224px，「工作空间」标题恢复，偏好写入 normal", s1.navW === 224 && !s1.narrow && s1.headDisplay !== "none" && s1.mode === "normal", JSON.stringify(s1));
  check("普通形态图标切为 << 双左箭头，语义收起主菜单，位置仍在底部头像上方", s1.paths.join("|") === "M13 6l-6 6 6 6|M19 6l-6 6 6 6" && s1.label === "收起主菜单" && s1.expanded === "true" && s1.toggleInFoot && s1.toggleRect.bottom <= s1.avatarRect.top, JSON.stringify({ paths: s1.paths, toggleRect: s1.toggleRect, avatarRect: s1.avatarRect }));
  await shot("03-normal-light.png");
  await page.locator(".nc-sidebar .nav-item").filter({ hasText: "项目管理" }).hover();
  await sleep(260);
  check("普通形态依赖可见文字，不弹出极窄悬浮提示", await page.locator(".nc-nav-tip").count() === 0);

  await page.locator("#navToggle").click();
  await sleep(320);
  const s2 = await navState();
  check("再次点击 << 收起回极窄 64px，活动项仍为工作区，偏好写回 narrow", s2.navW === 64 && s2.narrow && s2.active.join(",") === "工作区" && s2.mode === "narrow" && s2.label === "展开主菜单", JSON.stringify(s2));

  await fresh(390, 844);
  const s3 = await navState();
  check("390×844 窄屏：固定极窄 64px，折叠开关隐藏，无横向溢出", s3.navW === 64 && s3.narrow && s3.toggleDisplay === "none" && s3.docX === 0, JSON.stringify(s3));
  await shot("04-narrow-390.png");

  check("全程 0 页面异常", errors.length === 0, errors.join(" | "));
  console.log(`ALL PASS ${checks.length}/${checks.length}`);
} catch (err) {
  console.error(String(err?.message || err));
  if (errors.length) console.error("pageerrors: " + errors.join(" | "));
  await page.screenshot({ path: path.join(shotDir, "failure.png") }).catch(() => {});
  process.exitCode = 1;
} finally {
  await browser.close();
  server.close();
}
