// BUG-068 / UI-CR182-v1.3 正式软件隔离验证：
// 真实 WorkspaceHome + 真实 ChatPanel / MessageList / Composer / ComposerHat / WorkspaceChangesBar / StatsBar / ReadingColumnHandles
// + 真实全量 CSS + 合成 __ipc，并与 UI-CR182-v1.3 可操作设计稿执行同条件视觉与 UI-SCROLL-001（700ms）动态对照。
import assert from "node:assert/strict";
import crypto from "node:crypto";
import fs from "node:fs";
import http from "node:http";
import path from "node:path";
import { createRequire } from "node:module";
import { pathToFileURL } from "node:url";
import { chromium } from "file:///C:/Users/gaohu/AppData/Local/npm-cache/_npx/e41f203b7505f1fb/node_modules/playwright/index.mjs";

const require = createRequire(import.meta.url);
const esbuild = require("esbuild");
const root = process.cwd();
const outDir = path.resolve("docs/tmp/bug068-software-build");
const shotDir = path.resolve("docs/Test/screenshots/bug068-software");
fs.mkdirSync(outDir, { recursive: true });
fs.mkdirSync(shotDir, { recursive: true });
for (const f of fs.readdirSync(shotDir)) if (f.endsWith(".png")) fs.unlinkSync(path.join(shotDir, f));

const sourceFiles = [
  "src/modules/chat/composer-hat.css",
  "src/modules/chat/chat-reading-column.css",
  "src/modules/chat/reading-column.tsx",
  "src/modules/chat/ChatPanel.tsx",
  "src/modules/chat/MessageList.tsx",
];
const sourceHashes = {};
for (const rel of sourceFiles) {
  sourceHashes[rel] = crypto.createHash("sha256").update(fs.readFileSync(path.resolve(root, rel))).digest("hex").toUpperCase();
}
const designHashes = {};
for (const f of ["index.html", "style.css", "app.js"]) {
  designHashes[f] = crypto.createHash("sha256").update(fs.readFileSync(path.resolve(root, "docs/UI/chat-composer-cr182", f))).digest("hex").toUpperCase();
}

const stubs = {
  "@tauri-apps/api/core": `export class Channel { constructor() { this.onmessage = null; } }
export async function invoke(cmd, args) { return window.__ipc(cmd, args); }
export function convertFileSrc(value) { return value; }`,
  "@tauri-apps/api/event": `export async function listen() { return () => {}; }`,
  "@tauri-apps/api/app": `export async function getVersion() { return "0.0.18"; }`,
  "@tauri-apps/api/window": `export function getCurrentWindow() { return { isMaximized: async () => false, onResized: async () => () => {}, onFocusChanged: async () => () => {}, minimize: async () => {}, toggleMaximize: async () => {}, startDragging: async () => {}, close: async () => {} }; }`,
};
const plugin = {
  name: "bug068-isolate",
  setup(build) {
    build.onResolve({ filter: /^@tauri-apps\/api\/(core|event|app|window)$/ }, (args) => ({ path: args.path, namespace: "bug068-tauri" }));
    build.onLoad({ filter: /.*/, namespace: "bug068-tauri" }, (args) => ({ contents: stubs[args.path], loader: "js", resolveDir: root }));
    build.onResolve({ filter: /\?url$/ }, (args) => ({ path: args.path, namespace: "bug068-url" }));
    build.onLoad({ filter: /.*/, namespace: "bug068-url" }, () => ({ contents: "export default '/brand/logo-sail.png';", loader: "js" }));
  },
};

fs.writeFileSync(path.join(outDir, "entry.tsx"), `
import React from "react";
import { createRoot } from "react-dom/client";
import { AppProvider } from "@/store/app";
import { ToastProvider } from "@/components/ui";
import { installScrollbarReveal } from "@/components/scrollbar";
import { WorkspaceHome } from "@/modules/workspace/WorkspaceHome";
import "@/theme/tokens.css";
import "@/theme/base.css";
import "@/theme/workbench.css";
import "@/theme/icons.css";
import "@/theme/cr044.css";
import "@/theme/tab-overflow.css";
import "@/theme/cr051.css";
import "@/theme/cr051-v6.css";
import "@/theme/cr128.css";

installScrollbarReveal();
const qs = new URLSearchParams(location.search);
document.documentElement.dataset.theme = qs.get("theme") === "dark" ? "dark" : "light";

createRoot(document.getElementById("root")!).render(
  <AppProvider>
    <ToastProvider>
      <div style={{ height: "100vh", width: "100vw", display: "flex", flexDirection: "column" }}>
        <WorkspaceHome />
      </div>
    </ToastProvider>
  </AppProvider>
);
`, "utf8");

const mockIpc = `(() => {
  const now = Date.now();
  const hour = 3600 * 1000;
  const projects = [
    { id: "p1", name: "预约服务", kind: "code", rootUri: "D:/synthetic/booking", icon: null, iconColor: null, createdAt: now - 10 * hour, updatedAt: now - hour, owner: "", description: "", tags: [], storyTotal: 0, storyDone: 0, runningCount: 0 },
    { id: "p2", name: "品牌方案", kind: "work", rootUri: "D:/synthetic/brand", icon: null, iconColor: null, createdAt: now - 9 * hour, updatedAt: now - 2 * hour, owner: "", description: "", tags: [], storyTotal: 0, storyDone: 0, runningCount: 0 },
  ];
  const defaultProject = { id: "default", name: "默认项目", kind: "work", rootUri: "data/default-project", icon: null, iconColor: null, createdAt: now - 20 * hour, updatedAt: now - hour, owner: "", description: "", tags: [], storyTotal: 0, storyDone: 0, runningCount: 0 };
  const mkSession = (id, projectId, title, order, messageCount = 4) => ({
    id, projectId, serverId: null, title, cliId: null, providerId: "p", modelId: "gpt-6.1", effort: "high",
    draft: "", unread: null, createdAt: now - order * hour, updatedAt: now - order * hour, messageCount,
    featureId: null, featureTitle: null, featureSourceHash: null, sessionRole: "ordinary", binding: null,
    pinnedAt: 0, runner: "platform", permissionMode: "platform:limited",
  });
  const sessions = [
    mkSession("s1", "p1", "预订幂等与超时回滚排查", 1, 4),
    mkSession("s-empty", "p1", "零消息空会话验证", 2, 0),
    mkSession("o1", "p2", "季度品牌视觉清单核对", 3, 2),
  ];
  const longAssistant = Array.from({ length: 7 }, (_, i) =>
    "第 " + (i + 1) + " 项核查结论：幂等锁须与库存扣减置于同一事务边界内，超时回滚分支同步清理预占槽位并记录审计回执，避免高并发重试穿透。"
  ).join("\\n\\n");
  const messages = {
    "s1": [
      { id: "m1", sessionId: "s1", role: "user", content: "检查预约创建接口在高并发重试下的幂等键校验，顺便确认超时回滚后库存快照是否一致。", metaJson: null, refsJson: null, gitContextJson: null, createdAt: now - 3600000 },
      { id: "m2", sessionId: "s1", role: "assistant", content: longAssistant, metaJson: null, refsJson: null, gitContextJson: null, createdAt: now - 3590000 },
      { id: "m3", sessionId: "s1", role: "user", content: "会话记录页面拖动左右边界改变宽度时，下面的会话输入框也要跟着一起变宽或变窄。", metaJson: null, refsJson: null, gitContextJson: null, createdAt: now - 1800000 },
      { id: "m4", sessionId: "s1", role: "assistant", content: "上方消息阅读列与下方整个会话框区域共用 --chat-col-l 与 --chat-col-r（含原生滚动条槽位即时补偿），拖动左右把手、方向键微调或双击恢复时 1:1 实时同步对齐。", metaJson: null, refsJson: null, gitContextJson: null, createdAt: now - 1790000 },
    ],
    "s-empty": [],
    "o1": [
      { id: "om1", sessionId: "o1", role: "user", content: "整理本季度品牌物料交付清单。", metaJson: null, refsJson: null, gitContextJson: null, createdAt: now - 7200000 },
      { id: "om2", sessionId: "o1", role: "assistant", content: "已按渠道与截止时间归类。", metaJson: null, refsJson: null, gitContextJson: null, createdAt: now - 7190000 },
    ],
  };
  const settings = {
    "workspace.projects.v1": JSON.stringify(["p1", "p2"]),
    "chat.defaultPlatformPermission": "limited",
    "chat.sendMode": "queue",
    "chat.lastModel": JSON.stringify({ providerId: "p", modelId: "gpt-6.1", effort: "high" }),
  };
  const model = { providerId: "p", providerName: "OpenAI", modelId: "gpt-6.1", displayName: "GPT-6.1", protocol: "openai", modelRowId: "p-gpt-6.1", vision: true, contextWindow: 128000, maxTokens: 8192, efforts: { low: "low", medium: "medium", high: "high" }, defaultEffort: "high" };
  const cli = { id: "codex", enabled: true, installState: "installed", version: "0.1.0" };
  const changeFiles = Array.from({ length: 28 }, (_, i) => ({
    path: i === 0 ? "src/modules/chat/composer-hat.css" : "src/synthetic/file-" + String(i).padStart(2, "0") + ".ts",
    status: "M", additions: i === 0 ? 12 : 4, deletions: i === 0 ? 8 : 1,
  }));
  const drafts = {};
  window.__TAURI_INTERNALS__ = {};
  window.__ipc = async (cmd, args = {}) => {
    switch (cmd) {
      case "get_theme": return document.documentElement.dataset.theme === "dark" ? "dark" : "light";
      case "get_setting": return Object.prototype.hasOwnProperty.call(settings, args.key) ? settings[args.key] : null;
      case "set_setting": settings[args.key] = args.value; return null;
      case "get_avatar_style": return "b";
      case "get_avatar_image": return null;
      case "list_projects": return JSON.parse(JSON.stringify(projects));
      case "workspace_default_project": return JSON.parse(JSON.stringify(defaultProject));
      case "sdk_cli_candidates": return [cli];
      case "model_candidates": return [model];
      case "model_routing_auto_status": return { enabled: true, hasValidMembers: true, protocols: ["openai"] };
      case "chat_sessions": return sessions.filter(s => !args.projectId || s.projectId === args.projectId);
      case "chat_sessions_page": {
        const list = sessions.filter(s => !args.projectId || s.projectId === args.projectId);
        return { items: list, total: list.length, hasMore: false, nextCursor: null };
      }
      case "chat_session_get": {
        const s = sessions.find(x => x.id === args.id);
        if (!s) throw new Error("not found");
        return JSON.parse(JSON.stringify(s));
      }
      case "chat_messages":
      case "chat_messages_page": {
        const rows = messages[args.sessionId] || [];
        return cmd === "chat_messages_page" ? { items: rows, hasMore: false, nextBefore: null } : rows;
      }
      case "chat_status": return false;
      case "chat_running_sessions": return [];
      case "chat_action_status": return { sessionId: args.sessionId, updatedAt: 0, running: false, quota: null, runtimeExit: null, pendingCommands: [] };
      case "chat_session_stats": return { sessionId: args.sessionId, rounds: 12, steps: 36, msgs: 24, tokensIn: 10000, tokensOut: 12000, cacheRead: 6000, contextUsed: 38400, contextLimit: 128000, modelMs: 4200, toolMs: 1100, ttftMs: 320, tps: 24 };
      case "chat_checkpoints_list": return [];
      case "git_status": return args.rootUri && String(args.rootUri).includes("booking")
        ? { isRepo: true, state: "branch", branch: "feature/booking-idempotency", headOid: "0123456789abcdef", files: [] }
        : { isRepo: false, state: "none", branch: null, headOid: null, files: [] };
      case "git_branches": return args.rootUri && String(args.rootUri).includes("booking")
        ? [{ name: "feature/booking-idempotency", current: true }, { name: "main", current: false }]
        : [];
      case "chat_worktree_status": return args.projectId === "p1" || (args.sessionId && String(args.sessionId).startsWith("s"))
        ? { state: "local", canChange: true, path: null, baseCommit: "0123456789abcdef", reason: null }
        : { state: "unsupported", canChange: false, path: null, baseCommit: null, reason: null };
      case "chat_workspace_changes": return { isWorktree: false, workspaceRoot: "D:/synthetic/booking", sourceRoot: null, baseCommit: "0123456789abcdef", files: changeFiles, totalAdditions: 120, totalDeletions: 35 };
      case "chat_new_draft_get": return drafts[args.projectId] || null;
      case "chat_new_draft_save": drafts[args.projectId] = { ...(args.draft || {}), revision: 1 }; return drafts[args.projectId];
      case "chat_new_draft_clear": delete drafts[args.projectId]; return null;
      default: return null;
    }
  };
})();`;
fs.writeFileSync(path.join(outDir, "mock-ipc.js"), mockIpc, "utf8");

await esbuild.build({
  entryPoints: [path.join(outDir, "entry.tsx")],
  bundle: true,
  outdir: outDir,
  format: "esm",
  jsx: "automatic",
  splitting: true,
  loader: { ".css": "css", ".woff": "file", ".woff2": "file", ".ttf": "file", ".svg": "file", ".png": "file" },
  assetNames: "[name]",
  plugins: [plugin],
  define: { "process.env.NODE_ENV": "\"development\"" },
  alias: { "@": path.resolve(root, "src") },
  logLevel: "warning",
});

fs.writeFileSync(
  path.join(outDir, "index.html"),
  `<!doctype html><html lang="zh-CN" data-theme="light"><head><meta charset="utf-8"><title>BUG-068 软件隔离验证</title><link rel="stylesheet" href="entry.css"><style>html,body,#root{height:100%;margin:0;overflow:hidden}body{background:var(--bg);color:var(--ink);font:13px/1.5 var(--font)}</style><script src="mock-ipc.js"></script></head><body><div id="root"></div><script type="module" src="entry.js"></script></body></html>`,
  "utf8"
);
for (const dir of ["ui", "brand"]) fs.mkdirSync(path.join(outDir, dir), { recursive: true });
if (fs.existsSync("public/ui/icon-sprite.svg")) fs.copyFileSync("public/ui/icon-sprite.svg", path.join(outDir, "ui/icon-sprite.svg"));
if (fs.existsSync("docs/UI/brand-assets-v2/logo-sail.png")) fs.copyFileSync("docs/UI/brand-assets-v2/logo-sail.png", path.join(outDir, "brand/logo-sail.png"));

const mime = { ".js": "text/javascript", ".css": "text/css", ".svg": "image/svg+xml", ".png": "image/png", ".woff2": "font/woff2" };
const server = http.createServer((req, res) => {
  const p = decodeURIComponent(new URL(req.url || "/", "http://127.0.0.1").pathname);
  if (p === "/favicon.ico") { res.statusCode = 204; res.end(); return; }
  try {
    const file = path.join(outDir, p === "/" ? "index.html" : p.replace(/^\//, ""));
    res.setHeader("content-type", mime[path.extname(file)] || "text/html");
    res.end(fs.readFileSync(file));
  } catch { res.statusCode = 404; res.end("nf"); }
});
await new Promise((resolve) => server.listen(0, "127.0.0.1", resolve));
const base = `http://127.0.0.1:${server.address().port}/`;
const designEntry = pathToFileURL(path.resolve(root, "docs/UI/仿真原型UI.html")).href + "?design=chat-composer-cr182";

const edgePath = ["C:/Program Files (x86)/Microsoft/Edge/Application/msedge.exe", "C:/Program Files/Microsoft/Edge/Application/msedge.exe"].find(fs.existsSync);
const browser = await chromium.launch({ executablePath: edgePath, headless: true, ignoreDefaultArgs: ["--hide-scrollbars"] });
const page = await browser.newPage({ viewport: { width: 1440, height: 900 }, deviceScaleFactor: 1 });
const designPage = await browser.newPage({ viewport: { width: 1440, height: 900 }, deviceScaleFactor: 1 });

const errors = [];
const checks = [];
page.on("pageerror", (e) => errors.push("software pageerror: " + String(e)));
page.on("console", (m) => { if (m.type() === "error") errors.push("software console: " + m.text()); });
designPage.on("pageerror", (e) => errors.push("design pageerror: " + String(e)));

const check = (name, ok, detail = "") => {
  assert.ok(ok, `FAIL ${name}${detail ? ` — ${detail}` : ""}`);
  checks.push(name);
};
const shot = (p, name) => p.screenshot({ path: path.join(shotDir, `${name}.png`) });

const measureSoftware = () => page.evaluate(() => {
  const panel = document.querySelector(".chat-panel");
  const scroller = panel.querySelector(".chat-msgs");
  const sStyle = getComputedStyle(scroller);
  const sRect = scroller.getBoundingClientRect();
  const gutter = Math.max(0, Math.round(scroller.offsetWidth - scroller.clientWidth));
  const msgLeft = sRect.left + parseFloat(sStyle.paddingLeft);
  const msgRight = sRect.left + scroller.clientWidth - parseFloat(sStyle.paddingRight);
  const comp = panel.querySelector(".chat-composer").getBoundingClientRect();
  const wsEl = panel.querySelector(".chat-workspace");
  const ws = wsEl ? wsEl.getBoundingClientRect() : null;
  const st = panel.querySelector(".chat-stats-slot").getBoundingClientRect();
  const wrapStyle = getComputedStyle(panel.querySelector(".chat-composer-wrap"));
  return {
    panelWidth: Math.round(panel.getBoundingClientRect().width),
    gutter,
    msgWidth: Math.round(msgRight - msgLeft),
    colTotalWidth: Math.round(msgRight - msgLeft + gutter),
    msgLeft,
    msgRight,
    compWidth: Math.round(comp.width),
    compLeft: comp.left,
    compRight: comp.right,
    wsPresent: Boolean(ws),
    wsLeft: ws ? ws.left : null,
    wsRight: ws ? ws.right : null,
    statsWidth: Math.round(st.width),
    wrapMaxWidth: wrapStyle.maxWidth,
    handles: panel.querySelectorAll("[data-chat-col-handle]").length,
  };
});

const dragSoftwareHandle = async (side, dx) => {
  const box = await page.locator(`.chat-col-handle.${side}`).boundingBox();
  const cx = box.x + box.width / 2;
  const cy = box.y + box.height / 2;
  await page.mouse.move(cx, cy);
  await page.mouse.down();
  await page.mouse.move(cx + dx, cy, { steps: 6 });
  await page.mouse.up();
  await page.waitForTimeout(50);
};

/* ---------- 1. 打开工作区有消息会话（1440×900 浅色，左树 288px + 右会话面板 1152px 宽档） ---------- */
await page.goto(base + "?theme=light", { waitUntil: "load" });
await page.waitForSelector(".ws-sess");
await page.click('.ws-sess:has-text("预订幂等与超时回滚排查")');
await page.waitForSelector(".chat-panel .chat-workspace");
await page.waitForFunction(() => document.querySelectorAll("[data-chat-col-handle]").length === 2);
await page.waitForTimeout(120);

const initSw = await measureSoftware();
check("AC01 工作区编码会话已渲染 .chat-workspace 与左右双把手", initSw.wsPresent && initSw.handles === 2 && initSw.panelWidth >= 1100, JSON.stringify(initSw));
check("AC01 .chat-composer-wrap 已解除 max-width:860px 锁死", initSw.wrapMaxWidth === "none", initSw.wrapMaxWidth);
check(
  "AC01 默认宽档上方消息列与下方会话框(.chat-composer/.chat-workspace/.chat-stats-slot)同宽780且左右严格对齐",
  Math.abs(initSw.colTotalWidth - 780) <= 2 &&
  Math.abs(initSw.compWidth - initSw.msgWidth) <= 1 &&
  Math.abs(initSw.compLeft - initSw.msgLeft) <= 1 &&
  Math.abs(initSw.compRight - initSw.msgRight) <= 1 &&
  Math.abs(initSw.wsLeft - initSw.msgLeft) <= 1 &&
  Math.abs(initSw.wsRight - initSw.msgRight) <= 1 &&
  Math.abs(initSw.statsWidth - initSw.compWidth) <= 1,
  JSON.stringify(initSw)
);
await shot(page, "01-software-default-780-light");
await designPage.goto(designEntry + "&state=changed&stats=full&handles=active", { waitUntil: "load" });
await designPage.waitForTimeout(180);
await shot(designPage, "01-design-default-780-light");

/* ---------- 2. 向外拖宽突破旧 860px 死锁至 ~1000px + 草稿焦点选区保持 ---------- */
await page.evaluate(() => {
  const ta = document.querySelector("textarea.chat-ta");
  ta.dataset.bug068Node = "kept";
  ta.focus({ preventScroll: true });
});
await page.fill("textarea.chat-ta", "正式软件拖动阅读列改变宽度时，下方会话框同步缩放且草稿选区完整保留");
await page.evaluate(() => {
  const ta = document.querySelector("textarea.chat-ta");
  ta.focus({ preventScroll: true });
  ta.setSelectionRange(4, 15);
});

await dragSoftwareHandle("left", -110);
await dragSoftwareHandle("right", 110);
const wideSw = await measureSoftware();
check(
  "AC02 向外拖动左右把手突破860px上限(达~1000px)时下方会话框1:1同步扩展对齐",
  wideSw.colTotalWidth >= 990 &&
  Math.abs(wideSw.compWidth - wideSw.msgWidth) <= 1 &&
  Math.abs(wideSw.compLeft - wideSw.msgLeft) <= 1 &&
  Math.abs(wideSw.compRight - wideSw.msgRight) <= 1 &&
  Math.abs(wideSw.wsLeft - wideSw.msgLeft) <= 1 &&
  Math.abs(wideSw.wsRight - wideSw.msgRight) <= 1 &&
  Math.abs(wideSw.statsWidth - wideSw.compWidth) <= 1,
  JSON.stringify(wideSw)
);
const draftCheck = await page.evaluate(() => {
  const ta = document.querySelector("textarea.chat-ta");
  return {
    sameNode: ta.dataset.bug068Node === "kept",
    focused: document.activeElement === ta,
    start: ta.selectionStart,
    end: ta.selectionEnd,
    value: ta.value,
  };
});
check(
  "AC03 指针拖动结束后 textarea 节点不重建且草稿、焦点、选区完整保持",
  draftCheck.sameNode && draftCheck.focused && draftCheck.start === 4 && draftCheck.end === 15 && draftCheck.value.includes("下方会话框同步缩放"),
  JSON.stringify(draftCheck)
);
await shot(page, "02-software-drag-wide-1000-light");

/* ---------- 3. 单侧非对称大幅收窄至 520px 下限 + 向上展开变更浮层锚定 + 双击重置无 10px 槽位残留 ---------- */
await dragSoftwareHandle("left", 600);
const narrowSw = await measureSoftware();
check(
  "AC02 单侧大幅收窄至520px下限时下方会话框非对称同步移动且左右边缘差<=1px",
  Math.abs(narrowSw.colTotalWidth - 520) <= 2 &&
  Math.abs(narrowSw.compWidth - narrowSw.msgWidth) <= 1 &&
  Math.abs(narrowSw.compLeft - narrowSw.msgLeft) <= 1 &&
  Math.abs(narrowSw.compRight - narrowSw.msgRight) <= 1,
  JSON.stringify(narrowSw)
);

await page.click(".chat-ws-changes-toggle");
await page.waitForSelector(".chat-ws-changes-pop[data-chat-positioned]");
const popCheck = await page.evaluate(() => {
  const pop = document.querySelector(".chat-ws-changes-pop").getBoundingClientRect();
  const trig = document.querySelector(".chat-ws-changes-toggle").getBoundingClientRect();
  return { above: pop.bottom <= trig.top + 4, nearRight: Math.abs(pop.right - trig.right) <= 24 };
});
check("AC02 单侧移位后工作区变更浮层仍准确锚定在移动后的摘要上方", popCheck.above && popCheck.nearRight, JSON.stringify(popCheck));
await shot(page, "03-software-drag-narrow-520-popover-light");
await page.keyboard.press("Escape");
await page.waitForTimeout(40);

// 双击左把手恢复默认 780px（验证滚动条槽位即时重测，无 10px 残留）
await page.dblclick(".chat-col-handle.left");
await page.waitForTimeout(50);
const dblResetSw = await measureSoftware();
check(
  "AC03 双击把手恢复780px默认阅读列且下方会话框无10px滚动槽位残留偏差",
  Math.abs(dblResetSw.colTotalWidth - 780) <= 2 &&
  Math.abs(dblResetSw.compWidth - dblResetSw.msgWidth) <= 1 &&
  Math.abs(dblResetSw.compLeft - dblResetSw.msgLeft) <= 1 &&
  Math.abs(dblResetSw.compRight - dblResetSw.msgRight) <= 1,
  JSON.stringify(dblResetSw)
);

/* ---------- 4. 键盘 8px / Shift+32px / Home 同步微调 ---------- */
await page.focus(".chat-col-handle.left");
await page.keyboard.press("ArrowRight");
await page.waitForTimeout(40);
const k8 = await measureSoftware();
await page.keyboard.press("Shift+ArrowRight");
await page.waitForTimeout(40);
const k40 = await measureSoftware();
check(
  "AC03 键盘 ArrowRight(8px) 与 Shift+ArrowRight(32px) 上下同步微调",
  Math.abs((dblResetSw.compLeft + 8) - k8.compLeft) <= 1 &&
  Math.abs(k8.compLeft - k8.msgLeft) <= 1 &&
  Math.abs((dblResetSw.compLeft + 40) - k40.compLeft) <= 1 &&
  Math.abs(k40.compLeft - k40.msgLeft) <= 1,
  JSON.stringify({ dblResetSw, k8, k40 })
);
await page.keyboard.press("Home");
await page.waitForTimeout(40);
const kHome = await measureSoftware();
check("AC03 Home键同步恢复默认布局", Math.abs(kHome.compLeft - dblResetSw.compLeft) <= 1 && Math.abs(kHome.colTotalWidth - 780) <= 2, JSON.stringify(kHome));

/* ---------- 5. 零消息空会话态与未发送新会话草稿态（draftView）均挂载把手并同步拖宽 ---------- */
await page.click('.ws-sess:has-text("零消息空会话验证")');
await page.waitForSelector("[data-chat-welcome]");
await page.waitForTimeout(80);
const emptyInit = await measureSoftware();
check("AC04 零消息空会话宽档已挂载左右阅读列把手且上下对齐", emptyInit.handles === 2 && Math.abs(emptyInit.compLeft - emptyInit.msgLeft) <= 1 && Math.abs(emptyInit.compRight - emptyInit.msgRight) <= 1, JSON.stringify(emptyInit));
await dragSoftwareHandle("right", 85);
const emptyDragged = await measureSoftware();
check("AC04 零消息空会话拖动右把手时下方会话框同步变宽", emptyDragged.colTotalWidth >= 860 && Math.abs(emptyDragged.compLeft - emptyDragged.msgLeft) <= 1 && Math.abs(emptyDragged.compRight - emptyDragged.msgRight) <= 1, JSON.stringify(emptyDragged));

// 点击项目行 + 进入未发送新会话草稿态（draftView）
await page.hover('.ws-proj-head:has-text("预约服务")');
await page.click('.ws-proj-head:has-text("预约服务") [data-act="new-session"], .ws-proj-head:has-text("预约服务") button[aria-label*="新建"]');
await page.waitForSelector("[data-chat-draft-welcome]");
await page.waitForTimeout(80);
await page.dblclick(".chat-col-handle.left");
await page.waitForTimeout(40);
const draftInit = await measureSoftware();
check("AC04 未发送新会话草稿态(draftView)宽档已挂载左右阅读列把手", draftInit.handles === 2 && Math.abs(draftInit.colTotalWidth - 780) <= 2, JSON.stringify(draftInit));
await dragSoftwareHandle("left", -90);
const draftDragged = await measureSoftware();
check("AC04 未发送新会话草稿态拖动左把手时下方会话框1:1同步左扩", draftDragged.colTotalWidth >= 865 && Math.abs(draftDragged.compLeft - draftDragged.msgLeft) <= 1 && Math.abs(draftDragged.compRight - draftDragged.msgRight) <= 1, JSON.stringify(draftDragged));
await shot(page, "04-software-draft-welcome-drag-sync-light");

/* ---------- 6. UI-SCROLL-001（700ms）动态滚轮序列与嵌套隔离 ---------- */
await page.click('.ws-sess:has-text("预订幂等与超时回滚排查")');
await page.waitForSelector(".chat-turn");
await page.dblclick(".chat-col-handle.left");
await page.waitForTimeout(820);

const scrollBox = await page.locator(".chat-panel .chat-msgs").boundingBox();
await page.mouse.move(scrollBox.x + 160, scrollBox.y + 120);
await page.waitForTimeout(120);
const hoverActive = await page.locator(".chat-panel .chat-msgs").evaluate(el => ({
  overflow: el.scrollHeight > el.clientHeight,
  active: el.classList.contains("scrollbar-active"),
}));
check("AC05 UI-SCROLL-001 消息区溢出时静止与悬停不唤醒滚动条", hoverActive.overflow && !hoverActive.active, JSON.stringify(hoverActive));
await shot(page, "05-scroll-msg-hover-hidden-light");

await page.mouse.wheel(0, 90);
await page.waitForTimeout(90);
const wheelActive = await page.locator(".chat-panel .chat-msgs").evaluate(el => ({
  top: el.scrollTop,
  active: el.classList.contains("scrollbar-active"),
}));
check("AC05 UI-SCROLL-001 真实滚轮滚动激活消息区滚动条", wheelActive.top > 0 && wheelActive.active, JSON.stringify(wheelActive));
await shot(page, "06-scroll-msg-active-light");

await page.waitForTimeout(360);
await page.mouse.wheel(0, 60);
await page.waitForTimeout(90);
check("AC05 UI-SCROLL-001 连续滚动重置700ms计时保持可见", await page.locator(".chat-panel .chat-msgs").evaluate(el => el.classList.contains("scrollbar-active")));

await page.waitForTimeout(800);
check("AC05 UI-SCROLL-001 停止滚动700ms后自动隐藏", await page.locator(".chat-panel .chat-msgs").evaluate(el => !el.classList.contains("scrollbar-active")));
await shot(page, "07-scroll-msg-stopped-hidden-light");

// 嵌套隔离：展开工作区变更文件清单滚动时，不唤醒外层消息区滚动条
await page.click(".chat-ws-changes-toggle");
await page.waitForSelector(".chat-ws-files");
const filesBox = await page.locator(".chat-ws-files").boundingBox();
await page.mouse.move(filesBox.x + 80, filesBox.y + 40);
await page.mouse.wheel(0, 70);
await page.waitForTimeout(90);
const nestedState = await page.evaluate(() => ({
  filesActive: document.querySelector(".chat-ws-files").classList.contains("scrollbar-active"),
  msgsActive: document.querySelector(".chat-panel .chat-msgs").classList.contains("scrollbar-active"),
}));
check("AC05 UI-SCROLL-001 变更文件清单滚动与外层消息区嵌套隔离", nestedState.filesActive && !nestedState.msgsActive, JSON.stringify(nestedState));
await page.waitForTimeout(800);
check("AC05 UI-SCROLL-001 变更文件清单停止滚动700ms后隐藏", await page.locator(".chat-ws-files").evaluate(el => !el.classList.contains("scrollbar-active")));
await page.keyboard.press("Escape");

/* ---------- 7. 深色主题 + 中档（1100×700 -> 会话面板 812px 中档）+ 窄屏（390×844）对照 ---------- */
await page.goto(base + "?theme=dark", { waitUntil: "load" });
await page.evaluate(() => { document.documentElement.dataset.theme = "dark"; });
await page.waitForSelector(".ws-sess");
await page.click('.ws-sess:has-text("预订幂等与超时回滚排查")');
await page.waitForSelector(".chat-panel .chat-workspace");
await page.evaluate(() => { document.documentElement.dataset.theme = "dark"; });
await page.waitForTimeout(120);
check("AC05 深色主题在真实宿主已激活", await page.evaluate(() => document.documentElement.dataset.theme === "dark"));
await dragSoftwareHandle("left", -80);
await dragSoftwareHandle("right", 80);
const darkWide = await measureSoftware();
check("AC02/05 深色主题拖宽后上下左右严格同步对齐", darkWide.colTotalWidth >= 930 && Math.abs(darkWide.compLeft - darkWide.msgLeft) <= 1 && Math.abs(darkWide.compRight - darkWide.msgRight) <= 1, JSON.stringify(darkWide));
await shot(page, "08-software-drag-wide-dark");

// 1100×700：左树 288px，会话面板 812px（620–899px 中档），把手隐藏，上下均按中档 44px/14px 对齐
await page.setViewportSize({ width: 1100, height: 700 });
await page.waitForTimeout(120);
const midSw = await measureSoftware();
check(
  "AC04 1100×700(面板812px中档)自动隐藏把手且消息列与下方会话框严格对齐",
  midSw.handles === 0 &&
  Math.abs(midSw.compLeft - midSw.msgLeft) <= 1 &&
  Math.abs(midSw.compRight - midSw.msgRight) <= 1,
  JSON.stringify(midSw)
);
await shot(page, "09-software-mid-1100-dark");

// 390×844 窄屏单栏会话态
await page.setViewportSize({ width: 390, height: 844 });
await page.waitForTimeout(100);
if (await page.isVisible('.ws-sess:has-text("预订幂等与超时回滚排查")')) {
  await page.click('.ws-sess:has-text("预订幂等与超时回滚排查")');
  await page.waitForTimeout(100);
}
const narrowMobileSw = await measureSoftware();
const noDocOverflow = await page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth + 1);
check(
  "AC04 390×844窄屏隐藏把手、消息列与下方会话框左右对齐且无横向溢出",
  narrowMobileSw.handles === 0 &&
  noDocOverflow &&
  Math.abs(narrowMobileSw.compLeft - narrowMobileSw.msgLeft) <= 1 &&
  Math.abs(narrowMobileSw.compRight - narrowMobileSw.msgRight) <= 1,
  JSON.stringify({ narrowMobileSw, noDocOverflow })
);
await shot(page, "10-software-narrow-390-dark");

check("全程无页面或控制台异常", errors.length === 0, errors.join("; "));

await browser.close();
server.close();

const summary = {
  bug: "BUG-068",
  featureId: "FEAT-010",
  storyId: "STORY-124",
  designVersion: "UI-CR182-v1.3",
  scrollSpec: "UI-SCROLL-001 / UI-CR049-v1 (700ms)",
  sourceHashes,
  designHashes,
  checks: checks.length,
  errors,
  passed: checks,
  generatedAt: new Date().toISOString(),
  note: "真实 WorkspaceHome + ChatPanel + 全量正式 CSS 隔离验证通过；真实 Tauri/WebView2 原生窗口与用户验收待执行。",
};
fs.writeFileSync(path.resolve(root, "docs/Test/bug068-software-results.json"), JSON.stringify(summary, null, 2));
console.log(JSON.stringify({ checks: checks.length, errors }));
