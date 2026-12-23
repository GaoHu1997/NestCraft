// CR-180 软件组件验证：真实 SettingsGeneral 记忆注入开关 + 真实 ToolImages 图卡。
// 用 esbuild 打包正式组件，只替换 Tauri IPC、设置 API 与无关外观依赖；未验证真实桌面。
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import http from "node:http";
import { createRequire } from "node:module";
import { pathToFileURL } from "node:url";
const require = createRequire(import.meta.url);
const esbuild = require("esbuild");
const { chromium } = await import(pathToFileURL("C:/Users/gaohu/AppData/Local/npm-cache/_npx/e41f203b7505f1fb/node_modules/playwright/index.mjs").href);
const edgePath = [
  "C:/Program Files (x86)/Microsoft/Edge/Application/msedge.exe",
  "C:/Program Files/Microsoft/Edge/Application/msedge.exe",
].find(candidate => fs.existsSync(candidate));
if (!edgePath) throw new Error("Edge executable not found");

const root = process.cwd();
const outDir = path.resolve("docs/tmp/cr180-software-build");
const shotDir = path.resolve("docs/Test/screenshots/cr180-software");
fs.mkdirSync(outDir, { recursive: true });
fs.mkdirSync(shotDir, { recursive: true });

const checks = [];
const check = (name, ok, detail) => {
  if (!ok) throw new Error(`FAIL: ${name}${detail ? " — " + detail : ""}`);
  checks.push(name);
};

const harness = `
import React from 'react';
import { createRoot } from 'react-dom/client';
import { SettingsGeneral } from '@/modules/settings/SettingsGeneral';
import { ToolImages, ToolImageGalleryContext } from '@/modules/chat/ToolImageCard';
import { SessionMemoryMenu } from '@/modules/chat/SessionMemoryMenu';
import { ChatOverlayProvider } from '@/modules/chat/overlay';
import '@/theme/tokens.css';
import '@/theme/base.css';
import '@/modules/settings/settings.css';
import '@/modules/settings/general.css';
import '@/modules/chat/chat.css';
import '@/modules/chat/chat-actions.css';

window.__crAsset = (p) => 'data:image/svg+xml;charset=utf-8,' + encodeURIComponent('<svg xmlns="http://www.w3.org/2000/svg" width="320" height="320"><rect width="320" height="320" fill="#2a1014"/><circle cx="160" cy="150" r="92" fill="#c3122c"/><circle cx="160" cy="150" r="54" fill="#ff5a44"/><circle cx="160" cy="150" r="22" fill="#8d1024"/><text x="160" y="300" text-anchor="middle" font-size="12" fill="#9aa2ad">合成示意</text></svg>');

function SettingsView() {
  return <div className="set-scroll" style={{ height: '100vh', overflow: 'auto', padding: '18px 24px', background: 'var(--bg)' }}><SettingsGeneral /></div>;
}
function ImagesView() {
  const output = JSON.stringify({ images: [{ artifactRef: 'image-1', filePath: 'D:\\\\data\\\\generated-images\\\\rose.png', mime: 'image/png', width: 1254, height: 1254 }], summary: '已保存 1 张图片' });
  return <div style={{ padding: 24, minHeight: '100vh', background: 'var(--bg)' }}>
    <ToolImageGalleryContext.Provider value={(items, index) => { window.__crOpened = { items, index }; }}>
      <div className="chat-toolblock" style={{ maxWidth: 520 }}><ToolImages output={output} /></div>
    </ToolImageGalleryContext.Provider>
  </div>;
}
function MemoryMenuView() {
  return <div style={{ minHeight: '100vh', background: 'var(--bg)' }}><div className="chat-drop-wrap" style={{ position: 'fixed', top: 24, right: 24, zIndex: 999 }}><ChatOverlayProvider><SessionMemoryMenu sessionId="session-1" projectId="project-1" messageCount={3} /></ChatOverlayProvider></div></div>;
}
const view = new URLSearchParams(location.search).get('view') || 'settings';
createRoot(document.getElementById('root')).render(view === 'images' ? <ImagesView /> : view === 'memory' ? <MemoryMenuView /> : <SettingsView />);
`;
fs.writeFileSync(path.join(outDir, "harness.tsx"), harness, "utf8");

const stubs = {
  "cr180-api": `
export async function getSetting(key) {
  if (key === 'memory.inject.enabled') return window.__crInitialMemory ?? null;
  return (window.__crSettings || {})[key] ?? null;
}
export async function setSetting(key, value) { (window.__crSetCalls ||= []).push([key, value]); return true; }
export async function storageDataDir() { return { path: 'D:\\\\devlop\\\\NestCraft_portable\\\\data', dataRoot: 'D:\\\\devlop\\\\NestCraft_portable\\\\data', knowledgeRoot: 'D:\\\\devlop\\\\NestCraft_portable\\\\data\\\\knowledge', logsRoot: 'D:\\\\devlop\\\\NestCraft_portable\\\\data\\\\logs', dataStatus: 'ready', restartRequired: false }; }
export async function storageSetDataDir() { return storageDataDir(); }
`,
  "cr180-memory": `
const call = (name, value) => { (window.__crMemoryCalls ||= []).push(name); return Promise.resolve(value); };
export const memoryClearSession = (...args) => call('clear', { count: 0 });
export const memoryCreateItem = (...args) => call('create', { id: 'created', ...args[0] });
export const memoryDeleteItem = (...args) => call('delete', true);
export const memoryListItems = (...args) => call('list', [{ id: 'memory-1', kind: 'event', content: 'fixture memory', scope: args[0]?.scope }]);
export const memoryMoveItemScope = (...args) => call('move', true);
export const memoryResedimentSession = (...args) => call('resediment', { added: 1 });
export const memoryTierOverview = (...args) => call('overview', { currentSessionActive: 1, currentProjectActive: 1, globalActive: 1 });
`,
  "cr180-tauri": `export function convertFileSrc(p){ return window.__crAsset ? window.__crAsset(p) : p; }`,
  "cr180-app": `export async function getVersion(){ return '0.0.14'; }`,
  "cr180-ui": `export function useToast(){ return () => {}; } export function renderMarkdown(){ return Promise.resolve(''); }`,
  "cr180-avatar": `import React from 'react'; export function useAvatarChoice(){ return { style: 'sail', photo: null }; } export function AvatarButton(){ return React.createElement('span', { className: 'avatar-stub' }, '头像'); }`,
  "cr180-tiles": `export const AVATAR_STYLE_LABELS = { sail: '帆船' }; export function UserAvatar(){ return null; }`,
  "cr180-store": `import React from 'react'; export function useApp(){ return { theme: 'light', themeMode: 'system', setThemeMode: async () => {} }; }`,
  "cr180-picker": `export const PLATFORM_PERMISSIONS = [{ id: 'limited', name: '受限' }, { id: 'full', name: '完全访问' }];`,
};
const stubPlugin = {
  name: "cr180-stub",
  setup(build) {
    build.onResolve({ filter: /^@tauri-apps\/api\/(core|event)$/ }, () => ({ path: "cr180-tauri", namespace: "cr180" }));
    build.onResolve({ filter: /^@tauri-apps\/api\/app$/ }, () => ({ path: "cr180-app", namespace: "cr180" }));
    build.onResolve({ filter: /^@\/api$/ }, () => ({ path: "cr180-api", namespace: "cr180" }));
    build.onResolve({ filter: /^@\/components\/ui$/ }, () => ({ path: "cr180-ui", namespace: "cr180" }));
    build.onResolve({ filter: /^@\/components\/avatar$/ }, () => ({ path: "cr180-avatar", namespace: "cr180" }));
    build.onResolve({ filter: /^@\/components\/icon-tiles$/ }, () => ({ path: "cr180-tiles", namespace: "cr180" }));
    build.onResolve({ filter: /^@\/store\/app$/ }, () => ({ path: "cr180-store", namespace: "cr180" }));
    build.onResolve({ filter: /^@\/modules\/chat\/ModelPicker$/ }, () => ({ path: "cr180-picker", namespace: "cr180" }));
    build.onResolve({ filter: /^@\/api\/memory$/ }, () => ({ path: "cr180-memory", namespace: "cr180" }));
    build.onLoad({ filter: /.*/, namespace: "cr180" }, args => ({ contents: stubs[args.path], loader: "js", resolveDir: root }));
  },
};

await esbuild.build({
  entryPoints: [path.join(outDir, "harness.tsx")],
  bundle: true,
  outdir: outDir,
  format: "esm",
  jsx: "automatic",
  loader: { ".css": "css", ".woff": "file", ".woff2": "file", ".ttf": "file", ".png": "file", ".svg": "file" },
  assetNames: "[name]",
  plugins: [stubPlugin],
  define: { "process.env.NODE_ENV": '"development"' },
  logLevel: "silent",
});
fs.writeFileSync(path.join(outDir, "index.html"), '<!doctype html><html data-theme="light"><head><meta charset="utf-8"><title>CR-180 software harness</title><link rel="stylesheet" href="harness.css"></head><body><div id="root"></div><script type="module" src="harness.js"></script></body></html>', "utf8");
fs.mkdirSync(path.join(outDir, "ui"), { recursive: true });
fs.copyFileSync(path.resolve("public/ui/icon-sprite.svg"), path.join(outDir, "ui/icon-sprite.svg"));

const server = http.createServer((req, res) => {
  const pathname = decodeURIComponent(new URL(req.url || "/", "http://127.0.0.1").pathname);
  if (pathname === "/favicon.ico") { res.statusCode = 204; res.end(); return; }
  const file = path.join(outDir, pathname === "/" ? "index.html" : pathname.replace(/^\//, ""));
  try {
    const data = fs.readFileSync(file);
    const ext = path.extname(file);
    res.setHeader("content-type", ext === ".js" ? "text/javascript" : ext === ".css" ? "text/css" : ext === ".svg" ? "image/svg+xml" : ext === ".png" ? "image/png" : "text/html");
    res.end(data);
  } catch { res.statusCode = 404; res.end("not found"); }
});
await new Promise(resolve => server.listen(0, "127.0.0.1", resolve));
const base = `http://127.0.0.1:${server.address().port}/`;

const browser = await chromium.launch({ executablePath: edgePath, headless: true });
const page = await browser.newPage({ viewport: { width: 1440, height: 900 }, deviceScaleFactor: 1 });
const errors = [];
page.on("console", message => { if (message.type() === "error") errors.push(message.text()); });
page.on("pageerror", error => errors.push(String(error)));
const shot = async name => page.screenshot({ path: path.join(shotDir, `${name}.png`) });

await page.goto(base + "?view=settings", { waitUntil: "load" });
await page.waitForSelector('button[role="switch"][aria-label="记忆"]');
const memorySwitch = page.locator('button[role="switch"][aria-label="记忆"]');
check("默认开启", (await memorySwitch.getAttribute("aria-checked")) === "true");
check("左侧仅显示记忆标题且无重复徽章", (await page.locator(".g-row:has(#g-memoryInject-description) .g-label").innerText()).trim() === "记忆" && await page.locator(".g-row:has(#g-memoryInject-description) .g-tag").count() === 0);
await page.locator("#g-behavior").scrollIntoViewIfNeeded();
await shot("01-settings-on-light");

await memorySwitch.click();
check("切换关闭", (await memorySwitch.getAttribute("aria-checked")) === "false");
check("关闭状态仅右侧一次", (await memorySwitch.getAttribute("aria-label")) === "记忆" && await page.locator(".g-label .g-tag").count() === 0 && await page.locator("#g-memoryInject-description").textContent() === "已关闭：AI 不读取、不注入、不保存，也不自动提炼任何层级；已有记录保留，可由你在记忆管理中手动查看或维护。");
await page.locator(".g-bar .btn.primary").click();
const calls = await page.evaluate(() => window.__crSetCalls || []);
check("保存写入关闭", calls.some(([key, value]) => key === "memory.inject.enabled" && value === "false"), JSON.stringify(calls.filter(([key]) => key === "memory.inject.enabled")));
await shot("02-settings-off-light");

await page.evaluate(() => { document.documentElement.dataset.theme = "dark"; });
await page.locator("#g-behavior").scrollIntoViewIfNeeded();
await shot("03-settings-off-dark");

await page.addInitScript(() => { window.__crInitialMemory = "false"; });
await page.goto(base + "?view=settings", { waitUntil: "load" });
await page.waitForSelector('button[role="switch"][aria-label="记忆"]');
check("持久关闭值加载", (await page.locator('button[role="switch"][aria-label="记忆"]').getAttribute("aria-checked")) === "false");

await page.addInitScript(() => { window.__crInitialMemory = "false"; window.__crMemoryCalls = []; });
await page.goto(base + "?view=memory", { waitUntil: "load" });
await page.locator(".chat-mem-trigger").click();
await page.waitForSelector('.chat-mem-rule[role="status"]');
check("关闭菜单禁用全部层级", await page.locator(".chat-mem-tab:disabled").count() === 3);
check("关闭菜单不加载记忆或计数", await page.locator(".chat-mem-list").count() === 0 && (await page.evaluate(() => window.__crMemoryCalls)).length === 0);
check("关闭菜单无快捷写入或提炼入口", await page.locator(".chat-mem-quick").count() === 0 && await page.locator(".chat-mem-foot").innerText().then(text => text.includes("快捷新增与自动提炼已停用")));
await shot("04-memory-off-light");

await page.addInitScript(() => { window.__crInitialMemory = "true"; window.__crMemoryCalls = []; });
await page.goto(base + "?view=memory", { waitUntil: "load" });
await page.locator(".chat-mem-trigger").click();
await page.waitForTimeout(500);
const enabledMenuSnapshot = await page.locator(".chat-mem-drop").innerText();
const enabledMemoryCallsBefore = await page.evaluate(() => window.__crMemoryCalls || []);
check("开启后恢复读取", enabledMemoryCallsBefore.includes("list"), `${JSON.stringify(enabledMemoryCallsBefore)}; ${enabledMenuSnapshot}`);
check("开启后恢复各层级页签", await page.locator(".chat-mem-tab:not(:disabled)").count() === 3);
check("开启后恢复快捷入口", await page.locator(".chat-mem-quick input").count() === 1 && await page.locator(".chat-mem-quick button").count() === 1);
await shot("05-memory-on-light");

await page.addInitScript(() => {
  window.__imgs = [];
  new MutationObserver(() => {
    document.querySelectorAll("img").forEach(img => { if (!window.__imgs.includes(img.src)) window.__imgs.push(img.src); });
  }).observe(document, { childList: true, subtree: true });
});
await page.goto(base + "?view=images", { waitUntil: "load" });
await page.waitForSelector(".chat-tool-image", { state: "attached" });
check("图卡图片", await page.locator(".chat-tool-image img").count() === 1);
check("图卡名称", (await page.locator(".chat-tool-image-meta b").textContent())?.trim() === "rose.png");
await page.locator(".chat-tool-image-open").click();
const opened = await page.evaluate(() => window.__crOpened);
check("点击打开画廊", opened && opened.index === 0 && opened.items.length === 1);
await shot("04-tool-image-light");
await page.evaluate(() => { document.documentElement.dataset.theme = "dark"; });
await shot("05-tool-image-dark");

const report = { total: checks.length, passed: checks.length, failed: 0, pageErrors: errors, checks, screenshotCount: 7 };
fs.writeFileSync(path.resolve("docs/Test/cr180-software-results.json"), JSON.stringify(report, null, 2), "utf8");
await browser.close();
server.close();
assert.equal(errors.length, 0, "页面错误: " + errors.join(" | "));
console.log(`CR-180 software: ${checks.length}/${checks.length} passed, ${errors.length} page errors, 7 screenshots`);
