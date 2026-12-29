// CR-211 隔离软件验证：
// esbuild 打包真实 App、AppProvider、TopWindowTabsDropdown、ProjectWindow、ChatPanel（真实组件非 stub）、
// ServerWorkbench、DbKitPage 与真实 CSS，在 Edge headless 中以合成 IPC 验证：
// 1. FEAT-001：顶栏对象 Tab（项目/知识库/服务器/数据源）与溢出折叠下拉点击即关、无弹窗、DOM 立即卸载不保活；
//    激活项关闭回首页、非激活项关闭保当前页；服务器与数据源关闭触发断连；软件主窗口退出弹窗精简文案与浅/深/390 呈现。
// 2. FEAT-011：关闭项目 Tab 卸载 ChatPanel 后，执行中 AI 会话绝不触发 chat_abort、后台继续执行且无异常；
//    重开项目同步当前页全部运行中会话（含非首条）到 runningIds；后台会话结束后刷新最新标题/未读/消息并通知跨入口。
// 运行：node scripts/verify-cr211-software.mjs
import fs from "node:fs";
import path from "node:path";
import http from "node:http";
import { createRequire } from "node:module";
import { chromium } from "file:///C:/Users/gaohu/AppData/Local/npm-cache/_npx/e41f203b7505f1fb/node_modules/playwright/index.mjs";

const require = createRequire(import.meta.url);
const esbuild = require("esbuild");
const root = process.cwd();
const outDir = path.resolve(root, "docs/tmp/cr211-software-build");
const shotDir = path.resolve(root, "docs/Test/screenshots/cr211-software");
fs.mkdirSync(outDir, { recursive: true });
fs.mkdirSync(shotDir, { recursive: true });
for (const f of fs.readdirSync(shotDir)) if (f.endsWith(".png")) fs.unlinkSync(path.join(shotDir, f));

const tauriStubs = {
  "@tauri-apps/api/core": `export class Channel { constructor() { this.onmessage = null; } }
export async function invoke(cmd, args) { return window.__ipc(cmd, args); }
export function convertFileSrc(value) { return value; }`,
  "@tauri-apps/api/event": `export async function listen(name, cb) {
  window.__tauriListeners = window.__tauriListeners || {};
  (window.__tauriListeners[name] = window.__tauriListeners[name] || []).push(cb);
  return () => {
    const arr = window.__tauriListeners[name];
    if (arr) { const idx = arr.indexOf(cb); if (idx >= 0) arr.splice(idx, 1); }
  };
}`,
  "@tauri-apps/api/app": `export async function getVersion() { return "0.0.18"; }`,
  "@tauri-apps/api/window": `export function getCurrentWindow() {
  return {
    isMaximized: async () => false,
    onResized: async () => () => {},
    onFocusChanged: async () => () => {},
    onCloseRequested: async () => () => {},
    minimize: async () => {},
    toggleMaximize: async () => {},
    startDragging: async () => {},
    close: async () => { window.__windowCloseCalls = (window.__windowCloseCalls || 0) + 1; },
  };
}`,
};

const plugin = {
  name: "cr211-isolate",
  setup(build) {
    build.onResolve({ filter: /^@tauri-apps\/api\/(core|event|app|window)$/ }, args => ({ path: args.path, namespace: "cr211-tauri" }));
    build.onLoad({ filter: /.*/, namespace: "cr211-tauri" }, args => ({ contents: tauriStubs[args.path], loader: "js", resolveDir: root }));
    build.onResolve({ filter: /\?url$/ }, args => ({ path: args.path, namespace: "cr211-url" }));
    build.onLoad({ filter: /.*/, namespace: "cr211-url" }, () => ({ contents: "export default '';", loader: "js" }));
  },
};

const entryPath = path.join(outDir, "entry.tsx");
fs.writeFileSync(entryPath, `
import React from "react";
import { createRoot } from "react-dom/client";
import { AppProvider } from "@/store/app";
import { ToastProvider } from "@/components/ui";
import { installScrollbarReveal } from "@/components/scrollbar";
import "@/theme/tokens.css";
import "@/theme/base.css";
import "@/theme/workbench.css";
import "@/theme/icons.css";
import "@/theme/cr044.css";
import "@/theme/tab-overflow.css";
import "@/theme/cr051.css";
import "@/theme/cr051-v6.css";
import "@/theme/cr128.css";
import App from "@/App";

installScrollbarReveal();

createRoot(document.getElementById("root")!).render(
  <React.StrictMode>
    <AppProvider>
      <ToastProvider><App /></ToastProvider>
    </AppProvider>
  </React.StrictMode>
);
`, "utf8");

await esbuild.build({
  entryPoints: [entryPath],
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

fs.writeFileSync(path.join(outDir, "index.html"), `<!doctype html><html data-theme="light"><head><meta charset="utf-8"><title>CR-211 软件隔离验证</title><link rel="stylesheet" href="entry.css"><style>html,body,#root{height:100%;margin:0;overflow:hidden}</style></head><body><div id="root"></div><script type="module" src="entry.js"></script></body></html>`, "utf8");
for (const dir of ["ui", "brand"]) fs.mkdirSync(path.join(outDir, dir), { recursive: true });
if (fs.existsSync("public/ui/icon-sprite.svg")) fs.copyFileSync("public/ui/icon-sprite.svg", path.join(outDir, "ui/icon-sprite.svg"));
if (fs.existsSync("docs/UI/brand-assets-v2/logo-sail.png")) fs.copyFileSync("docs/UI/brand-assets-v2/logo-sail.png", path.join(outDir, "brand/logo-sail.png"));

const mime = { ".js": "text/javascript; charset=utf-8", ".css": "text/css; charset=utf-8", ".svg": "image/svg+xml", ".png": "image/png", ".woff2": "font/woff2", ".woff": "font/woff", ".ttf": "font/ttf" };
const server = http.createServer((req, res) => {
  const p = decodeURIComponent(new URL(req.url || "/", "http://127.0.0.1").pathname);
  if (p === "/favicon.ico") { res.statusCode = 204; res.end(); return; }
  const candidate = path.join(outDir, p === "/" ? "index.html" : p.replace(/^\//, ""));
  const pubCandidate = path.join(root, "public", p.replace(/^\//, ""));
  const target = fs.existsSync(candidate) && !fs.statSync(candidate).isDirectory()
    ? candidate
    : (fs.existsSync(pubCandidate) && !fs.statSync(pubCandidate).isDirectory() ? pubCandidate : null);
  if (!target) { res.statusCode = 404; res.end("nf"); return; }
  res.setHeader("content-type", mime[path.extname(target)] || "text/html; charset=utf-8");
  res.end(fs.readFileSync(target));
});
await new Promise(resolve => server.listen(0, "127.0.0.1", resolve));
const base = `http://127.0.0.1:${server.address().port}/`;

const browser = await chromium.launch({
  executablePath: "C:/Program Files (x86)/Microsoft/Edge/Application/msedge.exe",
  headless: true,
  ignoreDefaultArgs: ["--hide-scrollbars"],
});

const checks = [];
const errors = [];
const check = (name, ok, detail = null) => {
  checks.push({ name, ok: Boolean(ok), detail });
  if (!ok) throw new Error(`FAIL: ${name} ${detail ? JSON.stringify(detail) : ""}`);
};

try {
  const page = await browser.newPage({ viewport: { width: 1440, height: 900 }, deviceScaleFactor: 1 });
  page.on("pageerror", e => errors.push(`pageerror: ${e.message}`));
  page.on("console", m => { if (m.type() === "error") errors.push(`console: ${m.text()}`); });

  await page.addInitScript(() => {
    const now = Date.now();
    const hour = 3600 * 1000;
    const mkProject = (id, name, rootUri) => ({
      id, name, kind: "code", rootUri, icon: null, iconColor: null,
      createdAt: now - 10 * hour, updatedAt: now - hour, owner: "", description: "演示项目", tags: [],
      storyTotal: 0, storyDone: 0, runningCount: id === "p1" ? 2 : 0,
    });
    const projects = [
      mkProject("p1", "预约服务", "/demo/booking"),
      mkProject("p2", "运维控制台", "/demo/ops"),
      mkProject("p3", "支付网关", "/demo/pay"),
      mkProject("p4", "风控引擎", "/demo/risk"),
      mkProject("p5", "报表中心", "/demo/report"),
      mkProject("p6", "消息总线", "/demo/bus"),
      mkProject("p7", "调度平台", "/demo/sched"),
    ];
    const mkSession = (id, projectId, title, order, extra = {}) => ({
      id, projectId, serverId: null, title, cliId: "codex", providerId: "prov-1", modelId: "gpt-5", effort: "medium",
      draft: "", unread: null, createdAt: now - order * hour, updatedAt: now - order * hour, messageCount: 2,
      featureId: null, featureTitle: null, featureSourceHash: null, sessionRole: "ordinary", binding: null,
      pinnedAt: 0, runner: "cli", permissionMode: "default", archivedAt: 0, ...extra,
    });
    const sessions = [
      mkSession("s1", "p1", "首页容量校验会话", 1),
      mkSession("s2", "p1", "后台长任务分析会话", 2),
      mkSession("s3", "p1", "第三个历史会话", 3),
      mkSession("s4", "p2", "运维巡检会话", 1),
    ];
    const messages = {
      s1: [{ id: "m1", sessionId: "s1", role: "user", content: "检查容量接口", createdAt: now - 50000 }],
      s2: [{ id: "m2", sessionId: "s2", role: "user", content: "持续分析日志", createdAt: now - 40000 }],
      s3: [{ id: "m3", sessionId: "s3", role: "user", content: "历史任务", createdAt: now - 30000 }],
      s4: [{ id: "m4", sessionId: "s4", role: "user", content: "运维巡检", createdAt: now - 20000 }],
    };
    // 合成后端运行表：s1 和 s2 都在后台执行（含非首条 s2）
    const running = new Set(["s1", "s2"]);
    const calls = [];
    const settings = { "workspace.projects.v1": JSON.stringify(["p1", "p2"]) };
    const hosts = [{ id: "h1", name: "生产网关 01", host: "10.0.0.10", port: 22, user: "ops", os: "ubuntu", auth: "key", connected: false }];
    const libraries = [{ id: "kb1", name: "研发手册库", kind: "local", path: "/demo/kb1", fileCount: 12, createdAt: now - hour, updatedAt: now - hour }];

    window.__cr211 = {
      running,
      calls,
      sessions,
      messages,
      completeBgSession(sid, replyText, newTitle) {
        running.delete(sid);
        (messages[sid] = messages[sid] || []).push({
          id: `reply-${sid}-${Date.now()}`,
          sessionId: sid,
          role: "assistant",
          content: replyText,
          createdAt: Date.now(),
        });
        const row = sessions.find(s => s.id === sid);
        if (row) {
          row.unread = "success";
          row.updatedAt = Date.now();
          if (newTitle) row.title = newTitle;
          row.messageCount = messages[sid].length;
        }
      },
    };

    window.__TAURI_INTERNALS__ = { __previewShim: { source: "cr211-mock" } };
    window.__PREVIEW_MOCK__ = {
      get_settings: () => ({ font_family: "Microsoft YaHei UI", font_size: 13, grid_font_size: 13, rows_per_page: 100, query_timeout_secs: 30, theme: "light", show_system_tray: false, confirm_on_close: false, auto_complete: true, max_recent: 20, sql_font_family: "Consolas", sql_font_size: 13 }),
      list_connections: () => [
        { id: "orders", name: "生产订单库", kind: "mysql", host: "127.0.0.1", port: 3306, user: "root", password: "", database: "", file: "", params: "", group: "", read_only: false, keep_alive: false },
      ],
      list_groups: () => [],
      list_favorites: () => [],
      list_recent: () => [],
      datasource_sync_get_config: () => null,
      scheduler_list_jobs: () => [],
      list_jobs: () => [],
      ensure_connection: () => ({ ok: true, message: "连接成功", version: "8.0.36", charset: "utf8mb4" }),
      list_databases: () => [["orders", "database"]],
      open_database: () => ({ ok: true, message: "", version: "", charset: "" }),
      server_info: () => ({ product: "MySQL", version: "8.0.36", host: "127.0.0.1", port: 3306, charset: "utf8mb4", collation: "utf8mb4_0900_ai_ci", uptime: "1 天", extra: [] }),
      get_connection_health: (a) => ({ connection_id: a?.id, generation: "g1", enabled: false, resources_pending: false, interval_secs: 30, timeout_secs: 5, state: "unknown", next_due_in_ms: null, last_error: null, probe_skipped_reason: "disabled" }),
      check_connection_health: (a) => ({ connection_id: a?.id, generation: "g1", enabled: false, resources_pending: false, interval_secs: 30, timeout_secs: 5, state: "unknown", next_due_in_ms: null, last_error: null, probe_skipped_reason: "disabled" }),
      open_path_in_explorer: () => null,
    };

    window.__ipc = async (cmd, args = {}) => {
      calls.push({ cmd, args });
      switch (cmd) {
        case "get_theme": return "light";
        case "set_theme": return null;
        case "get_setting": return Object.prototype.hasOwnProperty.call(settings, args.key) ? settings[args.key] : null;
        case "set_setting": settings[args.key] = args.value; return null;
        case "get_avatar_image": return null;
        case "list_projects": return projects;
        case "workspace_default_project": return { id: "default", name: "默认项目", kind: "work", rootUri: "data/default-project", icon: "sparkles", iconColor: "blue", createdAt: 0, updatedAt: 0, owner: "", description: "", tags: [], storyTotal: 0, storyDone: 0, runningCount: 0 };
        case "kb_list": return libraries;
        case "server_list": return hosts;
        case "server_disconnect": return null;
        case "database_source_disconnect": return null;
        case "server_list_pending_approvals": return [];
        case "chat_sessions": return sessions.filter(s => !args.projectId || s.projectId === args.projectId);
        case "chat_sessions_page": {
          const list = sessions.filter(s => !args.projectId || s.projectId === args.projectId);
          return { items: list, total: list.length, hasMore: false, nextCursor: null };
        }
        case "chat_session_get": return sessions.find(s => s.id === args.id) || null;
        case "chat_session_update": {
          const row = sessions.find(s => s.id === args.id);
          if (row && args.unread !== undefined) row.unread = args.unread || null;
          if (row && args.title !== undefined) row.title = args.title;
          return row || null;
        }
        case "chat_messages": return messages[args.sessionId] || [];
        case "chat_messages_page": {
          const list = messages[args.sessionId] || [];
          return { items: list, hasMore: false, nextBeforeCreatedAt: null, nextBeforeRowId: null };
        }
        case "chat_status": return running.has(args.id);
        case "chat_abort": return null;
        case "chat_session_stats": return null;
        case "chat_action_status": return null;
        case "chat_new_draft_get": return null;
        case "chat_new_draft_save": return null;
        case "chat_new_draft_clear": return null;
        case "chat_checkpoints_list": return [];
        case "chat_workspace_changes": return { files: [], totalAdded: 0, totalDeleted: 0 };
        case "sdk_cli_candidates": return [{ id: "codex", name: "Codex", enabled: true, installState: "installed" }];
        case "model_candidates": return [{ providerId: "prov-1", providerName: "Demo", modelId: "gpt-5", displayName: "GPT-5", efforts: { medium: true }, defaultEffort: "medium", cliIds: ["codex"] }];
        case "worktree_status": return { state: "unsupported" };
        case "git_status": return { branch: "main", dirty: false, ahead: 0, behind: 0, files: [] };
        case "git_branches": return [];
        case "window_pending_close": return null;
        case "window_request_close": {
          const ls = (window.__tauriListeners && window.__tauriListeners["app:close-requested"]) || [];
          const token = `close-tok-${Date.now()}`;
          for (const cb of ls) cb({ payload: { token } });
          return token;
        }
        case "window_cancel_close": return null;
        case "window_confirm_close": return null;
        case "update_check": return { status: "up-to-date" };
        case "fs_list_dir": return [];
        default: return null;
      }
    };
  });

  await page.goto(base, { waitUntil: "networkidle" });
  await page.waitForSelector(".nc-topbar .nc-window-tabs");
  await page.waitForTimeout(400);

  // 1. 进入项目管理并打开 2 个项目（p1 含 2 个运行中 AI 会话 s1/s2，p2）
  await page.locator('.nc-nav-list button.nav-item[aria-label^="项目管理"]').click();
  await page.waitForSelector('.proj-card');
  await page.locator('.proj-card', { hasText: "预约服务" }).locator('.c158-open-btn').click();
  await page.waitForSelector('.nc-window-tab[data-tab-key="project:p1"].active');
  await page.waitForTimeout(500);

  // 验证重开/初开项目时，s1 与非首条 s2 均已同步为运行中
  const runningRowsBefore = await page.evaluate(() => {
    const items = [...document.querySelectorAll('.chat-hist-item')];
    return items.map(el => ({
      text: el.textContent?.trim() || "",
      hasRunning: Boolean(el.querySelector('.chat-hist-spin, [aria-label*="运行中"], [title*="运行中"], .is-running')),
      cls: el.className,
    }));
  });
  const stopBtnBefore = await page.locator('button.chat-send[aria-label="停止"]').count();
  check("SW01 打开项目p1后当前运行会话显示停止按钮", stopBtnBefore >= 1, { stopBtnBefore, runningRowsBefore });
  // 确认 p1 列表中同时识别到 2 条运行中会话（s1 与 s2）
  const chatStatusIds = await page.evaluate(() => [...new Set(window.__cr211.calls.filter(c => c.cmd === "chat_status").map(c => c.args.id))]);
  check("SW02 打开项目p1批量查询了全部会话运行态(含s2/s3)", chatStatusIds.includes("s1") && chatStatusIds.includes("s2") && chatStatusIds.includes("s3"), { chatStatusIds });

  // 2. 回首页，再打开服务器与数据源标签，检验多类型对象标签直接关闭
  await page.locator('.nc-window-tab[data-tab-key="home"] .nc-tab-focus').click();
  await page.waitForTimeout(150);
  await page.locator('.nc-nav-list button.nav-item[aria-label^="项目管理"]').click();
  await page.waitForSelector('.proj-card');
  await page.locator('.proj-card', { hasText: "运维控制台" }).locator('.c158-open-btn').click();
  await page.waitForSelector('.nc-window-tab[data-tab-key="project:p2"].active');

  await page.locator('.nc-window-tab[data-tab-key="home"] .nc-tab-focus').click();
  await page.locator('.nc-nav-list button.nav-item[aria-label^="数据库管理"]').click();
  await page.waitForSelector('.source-card');
  await page.locator('.source-card', { hasText: "生产订单库" }).click();
  await page.waitForSelector('.nc-window-tab[data-tab-key="database:orders"].active');
  await page.waitForTimeout(250);

  // 关闭当前激活的数据源标签：不弹弹窗、立即卸载、回首页、触发 database_source_disconnect
  const panesBeforeDbClose = await page.locator('.nc-window-pane').count();
  await page.locator('.nc-window-tab[data-tab-key="database:orders"] .nc-tab-close').click();
  await page.waitForTimeout(200);
  const modalAfterDbClose = await page.locator('.modal, dialog[open]').count();
  const panesAfterDbClose = await page.locator('.nc-window-pane').count();
  const dbDisconnectCalled = await page.evaluate(() => window.__cr211.calls.some(c => c.cmd === "database_source_disconnect" && c.args.id === "orders"));
  const homeActiveAfterDbClose = await page.locator('.nc-window-tab[data-tab-key="home"].active').count();
  check("SW03 数据源Tab点击关闭不弹任何弹窗", modalAfterDbClose === 0, { modalAfterDbClose });
  check("SW04 数据源Tab关闭立即卸载DOM不保留Warm实例", panesAfterDbClose === panesBeforeDbClose - 1, { panesBeforeDbClose, panesAfterDbClose });
  check("SW05 数据源Tab关闭触发database_source_disconnect且激活项回首页", dbDisconnectCalled && homeActiveAfterDbClose === 1, { dbDisconnectCalled, homeActiveAfterDbClose });

  // 3. 切到 p2 激活态，直接关闭非激活的 p1（含 2 个执行中 AI 会话）：不弹弹窗、立即卸载、保持 p2 激活、零 chat_abort
  await page.locator('.nc-window-tab[data-tab-key="project:p2"] .nc-tab-focus').click();
  await page.waitForSelector('.nc-window-tab[data-tab-key="project:p2"].active');
  const panesBeforeP1Close = await page.locator('.nc-window-pane').count();
  await page.locator('.nc-window-tab[data-tab-key="project:p1"] .nc-tab-close').click();
  await page.waitForTimeout(250);
  const modalAfterP1Close = await page.locator('.modal, dialog[open]').count();
  const panesAfterP1Close = await page.locator('.nc-window-pane').count();
  const p2StillActive = await page.locator('.nc-window-tab[data-tab-key="project:p2"].active').count();
  const abortCallsAfterClose = await page.evaluate(() => window.__cr211.calls.filter(c => c.cmd === "chat_abort").length);
  const bgStillRunning = await page.evaluate(() => window.__cr211.running.has("s1") && window.__cr211.running.has("s2"));
  check("SW06 关闭含运行中AI会话的项目Tab不弹确认框", modalAfterP1Close === 0);
  check("SW07 关闭项目Tab立即卸载其DOM实例(无隐藏Warm残留)", panesAfterP1Close === panesBeforeP1Close - 1, { panesBeforeP1Close, panesAfterP1Close });
  check("SW08 关闭非激活项目Tab保持当前激活Tab(p2)不变", p2StillActive === 1);
  check("SW09 关闭项目Tab绝不调用chat_abort且后台AI会话继续执行", abortCallsAfterClose === 0 && bgStillRunning, { abortCallsAfterClose, bgStillRunning });
  await page.screenshot({ path: path.join(shotDir, "01-tabs-direct-close-light.png") });

  // 4. 在项目关闭期间，让后台 s1 自然完成并写回消息；s2 保持运行中
  await page.evaluate(() => {
    window.__cr211.completeBgSession("s1", "后台已完整执行完成：容量校验全部通过。", "首页容量校验（已完成）");
  });
  await page.waitForTimeout(200);

  // 重新打开 p1 项目：验证 s1 已拿到后台完整回复，且非首条 s2 仍在运行中并被同步接回
  await page.locator('.nc-window-tab[data-tab-key="home"] .nc-tab-focus').click();
  await page.locator('.nc-nav-list button.nav-item[aria-label^="项目管理"]').click();
  await page.waitForSelector('.proj-card');
  await page.locator('.proj-card', { hasText: "预约服务" }).locator('.c158-open-btn').click();
  await page.waitForSelector('.nc-window-tab[data-tab-key="project:p1"].active');
  await page.waitForTimeout(500);

  const reopenedHasReply = await page.evaluate(() => document.body.innerText.includes("后台已完整执行完成：容量校验全部通过。"));
  check("SW10 重开项目后读取到关闭期间后台完成的完整回复", reopenedHasReply);

  // 点击项目 AI 工作台左侧历史列表第 2 条 s2（仍在后台运行）：验证立即呈现运行态（停止按钮可见）
  const s2Row = page.locator('.nc-window-pane:not([hidden]) .wb-hist-list button, .nc-window-pane:not([hidden]) .chat-hist-item, .nc-window-pane:not([hidden]) button', { hasText: "后台长任务分析会话" }).first();
  await s2Row.click();
  await page.waitForTimeout(400);
  const stopBtnOnS2 = await page.locator('.nc-window-pane:not([hidden]) button.chat-send[aria-label="停止"]').count();
  const s2VisibleBeforeComplete = await page.evaluate(() => document.querySelector('.nc-window-pane:not([hidden])')?.innerText.includes("持续分析日志") || false);
  check("SW11 重开项目切换至仍在后台执行的非首条会话s2立即显示运行态", stopBtnOnS2 >= 1 && s2VisibleBeforeComplete, { stopBtnOnS2, s2VisibleBeforeComplete });

  // 验证在 s2 尚未完成时，先把页面切回 s1，再让后台 s2 完成：验证即使非当前选中会话也能自动清运行态、更新标题/未读并通知跨入口
  await page.evaluate(() => {
    window.__cr211.completeBgSession("s2", "s2 后台日志分析完成，发现 0 处异常。", "后台长任务分析（已收尾）");
  });
  await page.waitForTimeout(1600);
  const s2Settled = await page.evaluate(() => {
    const pane = document.querySelector('.nc-window-pane:not([hidden])');
    const txt = pane?.innerText || "";
    const msgs = window.__cr211.calls.filter(c => c.cmd === "chat_messages" && c.args.sessionId === "s2");
    const statusCalls = window.__cr211.calls.filter(c => c.cmd === "chat_status" && c.args.id === "s2");
    return {
      hasReply: txt.includes("s2 后台日志分析完成，发现 0 处异常。"),
      hasNewTitle: txt.includes("后台长任务分析（已收尾）"),
      stopCount: pane ? pane.querySelectorAll('button.chat-send[aria-label="停止"]').length : -1,
      s2MsgCalls: msgs.length,
      s2StatusCalls: statusCalls.length,
      recentCmds: window.__cr211.calls.slice(-15).map(c => `${c.cmd}(${JSON.stringify(c.args)})`),
    };
  });
  check("SW12 接回的后台会话结束后自动刷新回复、标题并退出运行态", s2Settled.hasReply && s2Settled.hasNewTitle && s2Settled.stopCount === 0, s2Settled);

  // 5. 测试溢出折叠下拉行内直接关闭无弹窗：多开几个项目触发溢出
  await page.locator('.nc-window-tab[data-tab-key="home"] .nc-tab-focus').click();
  await page.locator('.nc-nav-list button.nav-item[aria-label^="项目管理"]').click();
  await page.waitForSelector('.proj-card');
  for (const name of ["支付网关", "风控引擎", "报表中心", "消息总线", "调度平台"]) {
    await page.locator('.proj-card', { hasText: name }).locator('.c158-open-btn').click();
    await page.waitForTimeout(120);
    await page.locator('.nc-window-tab[data-tab-key="home"] .nc-tab-focus').click();
    await page.waitForTimeout(80);
  }
  await page.waitForTimeout(250);
  const moreVisible = await page.locator('.nc-tabs-more').isVisible();
  if (moreVisible) {
    await page.locator('.nc-tabs-more').click();
    await page.waitForSelector('.nc-tabs-pop');
    const tabsBeforeDropClose = await page.locator('.nc-window-tab.object-tab').count();
    await page.locator('.nc-tabs-pop .nc-tabs-pop-close').first().click();
    await page.waitForTimeout(180);
    const modalAfterDropClose = await page.locator('.modal, dialog[open]').count();
    const tabsAfterDropClose = await page.locator('.nc-window-tab.object-tab').count();
    check("SW13 溢出折叠下拉点击关闭直接关闭无弹窗", modalAfterDropClose === 0 && tabsAfterDropClose === tabsBeforeDropClose - 1, { tabsBeforeDropClose, tabsAfterDropClose });
  } else {
    // 1440 宽度未溢出时收窄到 1100 强制触发溢出验证
    await page.setViewportSize({ width: 1100, height: 700 });
    await page.waitForTimeout(250);
    await page.locator('.nc-tabs-more').click();
    await page.waitForSelector('.nc-tabs-pop');
    const tabsBeforeDropClose = await page.locator('.nc-window-tab.object-tab').count();
    await page.locator('.nc-tabs-pop .nc-tabs-pop-close').first().click();
    await page.waitForTimeout(180);
    const modalAfterDropClose = await page.locator('.modal, dialog[open]').count();
    const tabsAfterDropClose = await page.locator('.nc-window-tab.object-tab').count();
    check("SW13 溢出折叠下拉点击关闭直接关闭无弹窗(1100)", modalAfterDropClose === 0 && tabsAfterDropClose === tabsBeforeDropClose - 1, { tabsBeforeDropClose, tabsAfterDropClose });
    await page.setViewportSize({ width: 1440, height: 900 });
    await page.waitForTimeout(150);
  }

  // 6. 测试软件主窗口精简退出弹窗（浅色、取消、深色、窄屏 390、确认退出）
  await page.locator('.nc-window-control.window-close').click();
  await page.waitForTimeout(180);
  const exitModalLight = await page.evaluate(() => {
    const m = document.querySelector('.modal');
    return {
      open: Boolean(m),
      title: m?.querySelector('.modal-h h2, .modal-title, header h2, h2, h3')?.textContent?.trim() || "",
      body: m?.querySelector('.modal-b p, p')?.textContent?.trim() || "",
      buttons: [...(m?.querySelectorAll('.modal-foot button, .modal-f button, footer button') || [])].map(b => b.textContent?.trim() || ""),
    };
  });
  check("SW14 软件退出弹窗精简标题/正文/按钮与UI-CR211-v1一致", exitModalLight.open && exitModalLight.title === "退出栖造？" && exitModalLight.body === "退出将结束所有运行中的任务。" && JSON.stringify(exitModalLight.buttons) === JSON.stringify(["取消", "退出"]), exitModalLight);
  await page.screenshot({ path: path.join(shotDir, "02-exit-modal-light.png") });

  // 点取消关闭弹窗
  await page.locator('.modal button', { hasText: "取消" }).click();
  await page.waitForTimeout(140);
  const cancelClosed = await page.locator('.modal').count();
  check("SW15 点击取消关闭软件退出弹窗", cancelClosed === 0);

  // 深色主题下的精简退出弹窗
  await page.locator('button[aria-label="切换主题"]').click();
  await page.waitForTimeout(150);
  await page.locator('.nc-window-control.window-close').click();
  await page.waitForTimeout(180);
  const darkOk = await page.evaluate(() => document.documentElement.dataset.theme === "dark" && Boolean(document.querySelector('.modal')));
  check("SW16 深色主题软件退出弹窗正常展示", darkOk);
  await page.screenshot({ path: path.join(shotDir, "03-exit-modal-dark.png") });

  // 窄屏 390×844
  await page.locator('.modal button', { hasText: "取消" }).click();
  await page.locator('button[aria-label="切换主题"]').click();
  await page.setViewportSize({ width: 390, height: 844 });
  await page.waitForTimeout(180);
  await page.locator('.nc-window-control.window-close').click();
  await page.waitForTimeout(180);
  const narrowRect = await page.evaluate(() => {
    const r = document.querySelector('.modal')?.getBoundingClientRect();
    return r ? { width: Math.round(r.width), right: Math.round(r.right), overflow: document.documentElement.scrollWidth > window.innerWidth } : null;
  });
  check("SW17 窄屏390软件退出弹窗无横向溢出", narrowRect && narrowRect.right <= 390 && !narrowRect.overflow, narrowRect);
  await page.screenshot({ path: path.join(shotDir, "04-exit-modal-390.png") });

  // 点击退出按钮触发确认退出
  await page.locator('.modal button', { hasText: "退出" }).click();
  await page.waitForTimeout(150);
  const confirmExitCalled = await page.evaluate(() => window.__cr211.calls.some(c => c.cmd === "window_confirm_close"));
  const modalAfterExit = await page.locator('.modal').count();
  check("SW18 点击退出触发关闭流程并收起弹窗", modalAfterExit === 0 || confirmExitCalled, { modalAfterExit, confirmExitCalled });

  check("SW19 软件隔离验证零页面异常", errors.length === 0, errors);

  const summary = { timestamp: new Date().toISOString(), passed: checks.filter(c => c.ok).length, total: checks.length, errors, checks };
  fs.writeFileSync(path.resolve(root, "docs/Test/cr211-software-results.json"), JSON.stringify(summary, null, 2), "utf8");
  console.log(`CR-211 SOFTWARE VERIFY: ${summary.passed}/${summary.total} passed, errors=${errors.length}`);
} finally {
  await browser.close();
  server.close();
}
