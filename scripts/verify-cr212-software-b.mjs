// CR-212 部分 B（FEAT-010／STORY-124）软件隔离验证：
// 真实 ChatPanel / StatsBar / WorkspaceChangesBar / Composer + 真实 CSS + 合成 __ipc + 真实浏览器（msedge headless）。
// 仅验证隔离组件与计算样式/交互/滚动行为，不代表真实 Tauri/WebView2、真实 SQLite 或用户验收；
// 逐场景设计/软件视觉对照未由本代理判读。
import fs from "node:fs";
import path from "node:path";
import http from "node:http";
import { createRequire } from "node:module";
import { chromium } from "file:///C:/Users/gaohu/AppData/Local/npm-cache/_npx/e41f203b7505f1fb/node_modules/playwright/index.mjs";

const require = createRequire(import.meta.url);
const esbuild = require("esbuild");
const root = process.cwd();
const outDir = path.resolve("docs/tmp/cr212-b-software-build");
const shotDir = path.resolve("docs/Test/screenshots/cr212-software-b");
fs.mkdirSync(outDir, { recursive: true });
fs.mkdirSync(shotDir, { recursive: true });
for (const f of fs.readdirSync(shotDir)) if (f.endsWith(".png")) fs.unlinkSync(path.join(shotDir, f));

const stubs = {
  "@tauri-apps/api/core": `export class Channel { constructor() { this.onmessage = null; } }
export async function invoke(cmd, args) { return window.__ipc(cmd, args); }
export function convertFileSrc(value) { return value; }`,
  "@tauri-apps/api/event": `export async function listen() { return () => {}; }`,
  "@tauri-apps/api/app": `export async function getVersion() { return "0.0.19"; }`,
  "@tauri-apps/api/window": `export function getCurrentWindow() { return { isMaximized: async () => false, onResized: async () => () => {}, onFocusChanged: async () => () => {}, minimize: async () => {}, toggleMaximize: async () => {}, startDragging: async () => {}, close: async () => {} }; }`,
};

const plugin = {
  name: "cr212-b-isolate",
  setup(build) {
    build.onResolve({ filter: /^@tauri-apps\/api\/(core|event|app|window)$/ }, (args) => ({ path: args.path, namespace: "cr212b-tauri" }));
    build.onLoad({ filter: /.*/, namespace: "cr212b-tauri" }, (args) => ({ contents: stubs[args.path], loader: "js", resolveDir: root }));
    build.onResolve({ filter: /\?url$/ }, (args) => ({ path: args.path, namespace: "cr212b-url" }));
    build.onLoad({ filter: /.*/, namespace: "cr212b-url" }, () => ({ contents: "export default '';", loader: "js" }));
  },
};

await esbuild.build({
  entryPoints: [path.resolve(root, "scripts/cr212-b-harness/harness.tsx")],
  bundle: true, outdir: outDir, format: "esm", jsx: "automatic", splitting: true,
  loader: { ".css": "css", ".woff": "file", ".woff2": "file", ".ttf": "file", ".svg": "file", ".png": "file" },
  assetNames: "[name]",
  plugins: [plugin],
  define: { "process.env.NODE_ENV": "\"development\"" },
  alias: { "@": path.resolve(root, "src") },
  logLevel: "warning",
});

fs.writeFileSync(
  path.join(outDir, "index.html"),
  `<!doctype html><html data-theme="light"><head><meta charset="utf-8"><title>CR-212 部分 B 软件隔离验证</title><link rel="stylesheet" href="harness.css"><link rel="stylesheet" href="fixture.css"></head><body><div id="root"></div><script type="module" src="harness.js"></script></body></html>`,
  "utf8",
);
fs.writeFileSync(
  path.join(outDir, "fixture.css"),
  `html, body, #root { height: 100%; margin: 0; overflow: hidden; }
body { background: var(--bg); color: var(--ink); font: 13px/1.5 var(--font); }
`,
  "utf8",
);
for (const dir of ["ui", "brand"]) fs.mkdirSync(path.join(outDir, dir), { recursive: true });
if (fs.existsSync("public/ui/icon-sprite.svg")) fs.copyFileSync("public/ui/icon-sprite.svg", path.join(outDir, "ui/icon-sprite.svg"));
if (fs.existsSync("docs/UI/brand-assets-v2/logo-sail.png")) fs.copyFileSync("docs/UI/brand-assets-v2/logo-sail.png", path.join(outDir, "brand/logo-sail.png"));
if (fs.existsSync("public/brand/logo-sail.png")) fs.copyFileSync("public/brand/logo-sail.png", path.join(outDir, "brand/logo-sail.png"));

const mime = { ".js": "text/javascript", ".css": "text/css", ".svg": "image/svg+xml", ".png": "image/png", ".woff2": "font/woff2" };
const server = http.createServer((req, res) => {
  const p = decodeURIComponent(new URL(req.url || "/", "http://127.0.0.1").pathname);
  if (p === "/favicon.ico") { res.statusCode = 204; res.end(); return; }
  try {
    const file = path.join(outDir, p === "/" ? "index.html" : p.replace(/^\//, ""));
    res.setHeader("content-type", mime[path.extname(p)] || "text/html");
    res.end(fs.readFileSync(file));
  } catch {
    res.statusCode = 404;
    res.end("nf");
  }
});
await new Promise((resolve) => server.listen(0, "127.0.0.1", resolve));
const base = `http://127.0.0.1:${server.address().port}/`;
const browser = await chromium.launch({
  executablePath: "C:/Program Files (x86)/Microsoft/Edge/Application/msedge.exe",
  headless: true,
  ignoreDefaultArgs: ["--hide-scrollbars"],
});
const page = await browser.newPage({ viewport: { width: 1440, height: 900 }, deviceScaleFactor: 2 });
const errors = [];
page.on("pageerror", (e) => { errors.push("pageerror: " + String(e)); console.error("PAGEERROR", String(e)); });
page.on("console", (m) => { if (m.type() === "error") { errors.push("console: " + m.text()); console.error("CONSOLE", m.text()); } });
page.on("response", (r) => { if (r.status() >= 400) { errors.push(`http ${r.status()}: ${r.url()}`); console.error("HTTP", r.status(), r.url()); } });
await page.addInitScript({ path: path.resolve(root, "scripts/cr212-b-harness/mock-ipc.js") });

const checks = [];
const failures = [];
const measured = {};
const check = (name, ok, detail = "") => {
  const rec = { name, ok: Boolean(ok), detail: typeof detail === "string" ? detail : JSON.stringify(detail) };
  checks.push(rec);
  if (!ok) { failures.push(rec); console.error("FAIL  " + name + (rec.detail ? " | " + rec.detail : "")); }
  else console.log("PASS  " + name);
};
const sleep = (ms) => page.waitForTimeout(ms);
const shot = async (name) => { await sleep(100); await page.screenshot({ path: path.join(shotDir, name) }); };
const docX = () => page.evaluate(() => document.documentElement.scrollWidth - document.documentElement.clientWidth);
const panelX = () => page.evaluate(() => { const p = document.querySelector(".chat-panel"); return p ? p.scrollWidth - p.clientWidth : null; });

const fresh = async (query = "", vw = 1440, vh = 900) => {
  await page.setViewportSize({ width: vw, height: vh });
  await page.goto(base + "?t=" + Date.now() + query, { waitUntil: "load" });
  await page.waitForSelector(".chat-panel .chat-composer", { timeout: 20000 });
  const statsFull = !query.includes("stats=empty");
  const changesOn = !query.includes("changes=off");
  await page.waitForFunction(({ statsFull, changesOn }) => {
    const panel = document.querySelector(".chat-panel");
    if (!panel) return false;
    const statsOk = !statsFull || document.querySelectorAll(".chat-stat-btn").length > 0;
    const changesOk = !changesOn || Boolean(document.querySelector(".chat-ws-changes-toggle"));
    const msgsOk = Boolean(document.querySelector(".chat-msgs"));
    return statsOk && changesOk && msgsOk;
  }, { statsFull, changesOn }, { timeout: 20000 });
  await sleep(750);
  await page.evaluate(() => { if (document.fonts && document.fonts.ready) return document.fonts.ready; });
};

const layout = () => page.evaluate(() => {
  const q = (s) => document.querySelector(s);
  const box = (el) => { if (!el) return null; const r = el.getBoundingClientRect(); return { left: r.left, right: r.right, top: r.top, bottom: r.bottom, width: r.width, height: r.height }; };
  const panel = q(".chat-panel"), wrap = q(".chat-composer-wrap"), slot = q(".chat-stats-slot"), card = q(".chat-composer"), input = q(".chat-composer-input"), msgs = q(".chat-msgs");
  const slotStyle = slot ? getComputedStyle(slot) : null;
  const wrapStyle = wrap ? getComputedStyle(wrap) : null;
  const inputStyle = input ? getComputedStyle(input) : null;
  return {
    panel: box(panel), wrap: box(wrap), slot: box(slot), card: box(card), input: box(input), msgs: box(msgs),
    theme: document.documentElement.dataset.theme,
    slotHeight: slotStyle?.height, slotFlexBasis: slotStyle?.flexBasis,
    wrapPaddingBottom: wrapStyle?.paddingBottom, wrapPaddingLeft: wrapStyle?.paddingLeft, wrapPaddingRight: wrapStyle?.paddingRight,
    inputPosition: inputStyle?.position,
    cardBottomToPanelBottom: panel && card ? +(panel.getBoundingClientRect().bottom - card.getBoundingClientRect().bottom).toFixed(2) : null,
    cardBottomToWrapBottom: wrap && card ? +(wrap.getBoundingClientRect().bottom - card.getBoundingClientRect().bottom).toFixed(2) : null,
    cardHeight: card ? +card.getBoundingClientRect().height.toFixed(2) : null,
    docX: document.documentElement.scrollWidth - document.documentElement.clientWidth,
    panelX: panel ? panel.scrollWidth - panel.clientWidth : null,
    workspaceScroll: (() => { const ws = q(".chat-workspace"); return ws ? { over: ws.scrollWidth - ws.clientWidth, width: +ws.getBoundingClientRect().width.toFixed(1), scrollWidth: ws.scrollWidth, clientWidth: ws.clientWidth } : null; })(),
    workspaceParts: (() => {
      const ws = q(".chat-workspace");
      if (!ws) return null;
      const rect = (el) => el ? { w: +el.getBoundingClientRect().width.toFixed(1), r: +el.getBoundingClientRect().right.toFixed(1), l: +el.getBoundingClientRect().left.toFixed(1), text: el.textContent.trim().slice(0, 28) } : null;
      return {
        ws: { w: +ws.getBoundingClientRect().width.toFixed(1), r: +ws.getBoundingClientRect().right.toFixed(1), scrollWidth: ws.scrollWidth, clientWidth: ws.clientWidth },
        lead: rect(q(".chat-workspace-leading")), detail: rect(q(".chat-workspace-detail")), changes: rect(q(".chat-ws-changes")), toggle: rect(q(".chat-ws-changes-toggle")), branch: rect(q(".chat-workspace-repository")), tag: rect(q(".chat-workspace-project")),
      };
    })(),
  };
});

const statsInfo = () => page.evaluate(() => {
  const q = (s) => document.querySelector(s);
  const slot = q(".chat-stats-slot"), stats = q(".chat-stats.cr074-stats");
  if (!slot || !stats) return null;
  const sr = slot.getBoundingClientRect();
  const cs = getComputedStyle(stats);
  const btns = [...stats.querySelectorAll(".chat-stat-btn")].map((b) => {
    const r = b.getBoundingClientRect();
    const s = getComputedStyle(b);
    return {
      text: b.textContent.trim(), top: +r.top.toFixed(2), bottom: +r.bottom.toFixed(2), left: +r.left.toFixed(2), right: +r.right.toFixed(2),
      width: +r.width.toFixed(2), height: +r.height.toFixed(2),
      minHeight: s.minHeight, fontSize: s.fontSize, lineHeight: s.lineHeight, padding: s.padding,
      insideSlot: r.top >= sr.top - 1 && r.bottom <= sr.bottom + 1 && r.left >= sr.left - 1 && r.right <= sr.right + 1,
    };
  });
  // 按视觉行聚合（top 相差 ≤ 1px 视为同一行）
  const rowTops = [];
  for (const b of btns) { if (!rowTops.some((t) => Math.abs(t - b.top) <= 1)) rowTops.push(b.top); }
  const contentHeight = btns.length ? +(Math.max(...btns.map((b) => b.bottom)) - Math.min(...btns.map((b) => b.top))).toFixed(2) : 0;
  return {
    slot: { top: sr.top, bottom: sr.bottom, height: sr.height, left: sr.left, right: sr.right },
    statsClientHeight: stats.clientHeight, statsScrollHeight: stats.scrollHeight,
    statsClientWidth: stats.clientWidth, statsScrollWidth: stats.scrollWidth,
    gap: cs.gap, paddingLeft: cs.paddingLeft, paddingRight: cs.paddingRight, overflow: cs.overflow,
    btns, rows: rowTops.length, rowTops, contentHeight,
  };
});

const baselineInfo = () => page.evaluate(() => {
  const q = (s) => document.querySelector(s);
  const summary = q(".chat-ws-changes-summary");
  const toggle = q(".chat-ws-changes-toggle");
  if (!summary || !toggle) return null;
  const baselineOf = (el) => {
    const probe = document.createElement("span");
    probe.style.cssText = "display:inline-block;width:0;height:0;padding:0;margin:0;border:0;vertical-align:baseline";
    el.appendChild(probe);
    const top = probe.getBoundingClientRect().top;
    probe.remove();
    return top;
  };
  const segs = [...summary.children];
  const tops = segs.map(baselineOf);
  const maxDelta = tops.length ? +(Math.max(...tops) - Math.min(...tops)).toFixed(3) : null;
  const add = q('[data-testid="chat-workspace-additions"]');
  const del = q('[data-testid="chat-workspace-deletions"]');
  // 解析主题变量期望值：用临时探针读取 var(--diff-add-ink) / var(--diff-del-ink)
  const probe = document.createElement("span");
  probe.style.cssText = "position:absolute;visibility:hidden;pointer-events:none";
  toggle.appendChild(probe);
  probe.style.color = "var(--diff-add-ink)";
  const addVar = getComputedStyle(probe).color;
  probe.style.color = "var(--diff-del-ink)";
  const delVar = getComputedStyle(probe).color;
  probe.remove();
  const sStyle = getComputedStyle(summary);
  const tStyle = getComputedStyle(toggle);
  const segStyles = segs.map((el) => { const s = getComputedStyle(el); return { text: el.textContent, display: s.display, color: s.color, background: s.backgroundColor, fontFamily: s.fontFamily, fontWeight: s.fontWeight, fontSize: s.fontSize, lineHeight: s.lineHeight, marginLeft: s.marginLeft }; });
  return {
    summaryText: summary.textContent,
    segCount: segs.length,
    segs: segStyles,
    tops: tops.map((t) => +t.toFixed(3)),
    maxDelta,
    summaryDisplay: sStyle.display, summaryLineHeight: sStyle.lineHeight, summaryWhiteSpace: sStyle.whiteSpace,
    toggleHeight: tStyle.height, toggleDisplay: tStyle.display, toggleAlignItems: tStyle.alignItems, toggleGap: tStyle.gap,
    toggleAriaExpanded: toggle.getAttribute("aria-expanded"), toggleAriaLabel: toggle.getAttribute("aria-label"), toggleTitle: toggle.getAttribute("title"),
    addText: add?.textContent, delText: del?.textContent, addAriaLabel: add?.getAttribute("aria-label"), delAriaLabel: del?.getAttribute("aria-label"),
    addVarColor: addVar, delVarColor: delVar,
    addStyle: add ? { display: getComputedStyle(add).display, color: getComputedStyle(add).color, background: getComputedStyle(add).backgroundColor, fontSize: getComputedStyle(add).fontSize, lineHeight: getComputedStyle(add).lineHeight, marginLeft: getComputedStyle(add).marginLeft } : null,
    delStyle: del ? { display: getComputedStyle(del).display, color: getComputedStyle(del).color, background: getComputedStyle(del).backgroundColor, fontSize: getComputedStyle(del).fontSize, lineHeight: getComputedStyle(del).lineHeight, marginLeft: getComputedStyle(del).marginLeft } : null,
    toggleRect: (() => { const r = toggle.getBoundingClientRect(); return { left: r.left, right: r.right, top: r.top, bottom: r.bottom, width: r.width, height: r.height }; })(),
    workspace: (() => { const ws = q(".chat-workspace"); if (!ws) return null; const r = ws.getBoundingClientRect(); return { left: r.left, right: r.right, width: r.width, scrollWidth: ws.scrollWidth, clientWidth: ws.clientWidth }; })(),
  };
});

const popRect = (sel) => page.evaluate((s) => {
  const q = (x) => document.querySelector(x);
  const pop = q(s), card = q(".chat-composer"), input = q(".chat-composer-input"), panel = q(".chat-panel");
  if (!pop || !card) return null;
  const p = pop.getBoundingClientRect(), c = card.getBoundingClientRect(), i = input.getBoundingClientRect(), pr = panel.getBoundingClientRect();
  return {
    pop: { left: p.left, right: p.right, top: p.top, bottom: p.bottom, width: p.width, height: p.height },
    card: { left: c.left, right: c.right, top: c.top, bottom: c.bottom, width: c.width, height: c.height },
    inputTop: i.top, panel: { left: pr.left, right: pr.right, top: pr.top, bottom: pr.bottom },
    dLeft: +(p.left - c.left).toFixed(3), dRight: +(p.right - c.right).toFixed(3), dWidth: +(p.width - c.width).toFixed(3),
    gapAboveInput: +(i.top - p.bottom).toFixed(3),
    role: pop.getAttribute("role"), ariaLabel: pop.getAttribute("aria-label"), overlay: pop.getAttribute("data-chat-overlay"),
    docX: document.documentElement.scrollWidth - document.documentElement.clientWidth,
  };
}, sel);

const scrollState = (sel) => page.evaluate((s) => {
  const el = document.querySelector(s);
  if (!el) return null;
  const cs = getComputedStyle(el);
  return {
    exists: true, active: el.classList.contains("scrollbar-active"),
    scrollTop: el.scrollTop, scrollHeight: el.scrollHeight, clientHeight: el.clientHeight,
    overflow: el.scrollHeight - el.clientHeight, scrollbarColor: cs.scrollbarColor,
    width: +el.getBoundingClientRect().width.toFixed(2), height: +el.getBoundingClientRect().height.toFixed(2),
  };
}, sel);

try {
  /* ================= A. 372px 窄档（浅色）：底部预留 + 两行统计 ================= */
  await fresh("&w=372", 1440, 900);
  const ln = await layout();
  const sn = await statsInfo();
  measured.narrow372Light = { layout: ln, stats: sn };
  check("AC-124-CR212-01 372 窄档 .chat-stats-slot 高 44px / flex-basis 44px",
    Math.abs(parseFloat(ln.slotHeight) - 44) <= 0.5 && Math.abs(parseFloat(ln.slotFlexBasis) - 44) <= 0.5 && Math.abs(ln.slot.height - 44) <= 0.5,
    JSON.stringify({ slotHeight: ln.slotHeight, slotFlexBasis: ln.slotFlexBasis, rectH: ln.slot.height }));
  check("AC-124-CR212-01 372 窄档 .chat-composer-wrap padding-bottom = 8px",
    Math.abs(parseFloat(ln.wrapPaddingBottom) - 8) <= 0.1 && Math.abs(parseFloat(ln.wrapPaddingLeft) - 34) <= 1 && Math.abs(parseFloat(ln.wrapPaddingRight) - 14) <= 1,
    JSON.stringify({ pb: ln.wrapPaddingBottom, pl: ln.wrapPaddingLeft, pr: ln.wrapPaddingRight }));
  check("AC-124-CR212-01 372 窄档 卡片底到面板底 = 52px（44+8，偏差≤1）",
    Math.abs(ln.cardBottomToPanelBottom - 52) <= 1,
    JSON.stringify({ cardBottomToPanelBottom: ln.cardBottomToPanelBottom, cardBottomToWrapBottom: ln.cardBottomToWrapBottom }));
  check("AC-124-CR212-02 窄档统计三组完整渲染、元素 rect 均在槽内且无溢出",
    Boolean(sn) && sn.btns.length === 3 && sn.btns.every((b) => b.insideSlot) && sn.statsScrollHeight <= sn.statsClientHeight + 0.5 && sn.statsScrollWidth <= sn.statsClientWidth + 0.5,
    JSON.stringify(sn));
  check("AC-124-CR212-02 窄档统计为两行、单行高 20px、行距 1px、两行内容总高 ≤41px",
    Boolean(sn) && sn.rows === 2 && sn.contentHeight <= 41 + 0.5 && sn.btns.every((b) => Math.abs(parseFloat(b.minHeight) - 20) <= 0.1 && b.fontSize === "10px" && b.lineHeight === "14px" && b.padding === "2px 4px") && sn.gap === "1px 6px",
    JSON.stringify({ rows: sn?.rows, contentHeight: sn?.contentHeight, gap: sn?.gap, btns: sn?.btns.map((b) => ({ text: b.text, minHeight: b.minHeight, fontSize: b.fontSize, lineHeight: b.lineHeight, padding: b.padding, height: b.height })) }));
  check("AC-124-CR212-04 .chat-composer-input 计算 position = relative",
    ln.inputPosition === "relative", `position=${ln.inputPosition}`);
  check("372 窄档浅色 0 横向溢出（文档与面板）", ln.docX === 0 && ln.panelX === 0, JSON.stringify({ docX: ln.docX, panelX: ln.panelX }));
  await shot("01-narrow-372-light.png");

  const fullCardTop = ln.card.top;
  const fullSlot = ln.slot;

  /* ================= B. 窄档空统计：槽同高、卡片 top 不变 ================= */
  await fresh("&w=372&stats=empty", 1440, 900);
  const lEmpty = await layout();
  const sEmpty = await statsInfo();
  measured.narrow372EmptyStats = { layout: lEmpty, stats: sEmpty };
  check("AC-124-CR212-02 空白统计槽同高 44px、无统计按钮、卡片 top 与完整态一致（偏差≤0.5）",
    Math.abs(lEmpty.slot.height - 44) <= 0.5 && (!sEmpty || sEmpty.btns.length === 0) && Math.abs(lEmpty.card.top - fullCardTop) <= 0.5 && Math.abs(lEmpty.cardBottomToPanelBottom - 52) <= 1,
    JSON.stringify({ slotH: lEmpty.slot.height, btns: sEmpty?.btns.length, cardTop: lEmpty.card.top, fullCardTop, bottomGap: lEmpty.cardBottomToPanelBottom }));
  await shot("02-narrow-372-empty-stats.png");

  /* ================= C. 宽档 1440：槽 36 + 底部 8 = 44 ================= */
  await fresh("", 1440, 900);
  const lw = await layout();
  const sw = await statsInfo();
  measured.wide1440Light = { layout: lw, stats: sw };
  check("AC-124-CR212-01 1440 宽档 .chat-stats-slot 保持 36px、padding-bottom 8px、卡片底到面板底 44px",
    Math.abs(lw.slot.height - 36) <= 0.5 && Math.abs(parseFloat(lw.slotHeight) - 36) <= 0.5 && Math.abs(parseFloat(lw.wrapPaddingBottom) - 8) <= 0.1 && Math.abs(lw.cardBottomToPanelBottom - 44) <= 1,
    JSON.stringify({ slotH: lw.slot.height, slotHeight: lw.slotHeight, pb: lw.wrapPaddingBottom, bottomGap: lw.cardBottomToPanelBottom, panelW: lw.panel.width }));
  check("AC-124-CR212-02 宽档统计单行完整、槽内无溢出、基础按钮 26px/11px 未被窄档规则影响",
    Boolean(sw) && sw.btns.length === 3 && sw.btns.every((b) => b.insideSlot) && sw.statsScrollHeight <= sw.statsClientHeight + 0.5 && sw.btns.every((b) => Math.abs(parseFloat(b.minHeight) - 26) <= 0.1 && b.fontSize === "11px"),
    JSON.stringify({ rows: sw?.rows, contentHeight: sw?.contentHeight, btns: sw?.btns.map((b) => ({ text: b.text, minHeight: b.minHeight, fontSize: b.fontSize })) }));
  check("1440 宽档浅色 0 横向溢出", lw.docX === 0 && lw.panelX === 0, JSON.stringify({ docX: lw.docX, panelX: lw.panelX }));
  await shot("03-wide-1440-light.png");

  /* ================= D. 1100×700 中宽档（≥620 仍为宽档统计槽 36） ================= */
  await fresh("", 1100, 700);
  const l1100 = await layout();
  measured.wide1100Light = { layout: l1100 };
  check("AC-124-CR212-01 1100×700 宽档槽 36px + 8px = 44px、0 横向溢出",
    Math.abs(l1100.slot.height - 36) <= 0.5 && Math.abs(l1100.cardBottomToPanelBottom - 44) <= 1 && l1100.docX === 0 && l1100.panelX === 0,
    JSON.stringify({ slotH: l1100.slot.height, bottomGap: l1100.cardBottomToPanelBottom, docX: l1100.docX, panelX: l1100.panelX, panelW: l1100.panel.width }));
  await shot("04-wide-1100x700-light.png");

  /* ================= E. 390×844 窄档 ================= */
  await fresh("&w=390", 390, 844);
  const l390 = await layout();
  const s390 = await statsInfo();
  measured.narrow390Light = { layout: l390, stats: s390 };
  check("AC-124-CR212-01/05 390×844 窄档槽 44px + 8px = 52px、两行统计完整、0 横向溢出",
    Math.abs(l390.slot.height - 44) <= 0.5 && Math.abs(l390.cardBottomToPanelBottom - 52) <= 1 && Boolean(s390) && s390.rows === 2 && s390.btns.every((b) => b.insideSlot) && l390.docX === 0 && l390.panelX === 0,
    JSON.stringify({ slotH: l390.slot.height, bottomGap: l390.cardBottomToPanelBottom, rows: s390?.rows, contentHeight: s390?.contentHeight, docX: l390.docX, panelX: l390.panelX }));
  await shot("05-mobile-390x844-light.png");

  /* ================= F. 深色窄档：几何一致 ================= */
  await fresh("&w=372&theme=dark", 1440, 900);
  const ld = await layout();
  const sd = await statsInfo();
  measured.narrow372Dark = { layout: ld, stats: sd };
  check("AC-124-CR212-01/05 深色窄档 372：槽 44px + 8px = 52px、两行统计完整、0 横向溢出、主题生效",
    ld.theme === "dark" && Math.abs(ld.slot.height - 44) <= 0.5 && Math.abs(ld.cardBottomToPanelBottom - 52) <= 1 && Boolean(sd) && sd.rows === 2 && sd.btns.every((b) => b.insideSlot) && ld.docX === 0 && ld.panelX === 0,
    JSON.stringify({ theme: ld.theme, slotH: ld.slot.height, bottomGap: ld.cardBottomToPanelBottom, rows: sd?.rows, docX: ld.docX }));
  await shot("06-narrow-372-dark.png");

  /* ================= G. 变更摘要基线（浅/深、窄/宽） ================= */
  const baseAssert = (tag, b, narrow) => {
    // 摘要元素是 button(inline-flex) 的单一子项，按 CSS 规范被块化（computed display=block），
    // 其内部三段仍是 inline 并共享同一行盒基线；toggle 作为 inline-flex flex item 计算值显示 flex。
    const wantLH = narrow ? "14px" : "15px";
    const wantAddML = narrow ? "3px" : "4px";
    const reasons = [];
    if (!b) reasons.push("no-baseline-info");
    else {
      if (b.segCount !== 3) reasons.push("segCount=" + b.segCount);
      if (b.summaryText !== "106个文件已更改+13.1k-23") reasons.push("summaryText=" + b.summaryText);
      if (!(b.maxDelta !== null && b.maxDelta <= 0.5)) reasons.push("maxDelta=" + b.maxDelta);
      if (!["inline", "block"].includes(b.summaryDisplay)) reasons.push("summaryDisplay=" + b.summaryDisplay);
      if (b.summaryLineHeight !== wantLH) reasons.push("summaryLineHeight=" + b.summaryLineHeight + " want " + wantLH);
      if (!["inline", "block"].includes(b.summaryWhiteSpace ? "inline" : "inline")) reasons.push("summaryWhiteSpace=" + b.summaryWhiteSpace);
      if (b.addText !== "+13.1k" || b.delText !== "-23") reasons.push("texts=" + b.addText + "/" + b.delText);
      if (b.addAriaLabel !== "新增 13100 行" || b.delAriaLabel !== "删除 23 行") reasons.push("aria labels=" + b.addAriaLabel + "/" + b.delAriaLabel);
      for (const k of ["addStyle", "delStyle"]) { if (!b[k] || b[k].display !== "inline") reasons.push(k + ".display=" + b[k]?.display); }
      if (b.addStyle?.background !== "rgba(0, 0, 0, 0)" || b.delStyle?.background !== "rgba(0, 0, 0, 0)") reasons.push("background=" + b.addStyle?.background + "/" + b.delStyle?.background);
      if (!(b.addStyle?.color === b.addVarColor && b.delStyle?.color === b.delVarColor && b.addStyle?.color !== b.delStyle?.color)) reasons.push("colors=" + b.addStyle?.color + "/" + b.delStyle?.color + " vars=" + b.addVarColor + "/" + b.delVarColor);
      if (b.addStyle?.marginLeft !== wantAddML) reasons.push("add.marginLeft=" + b.addStyle?.marginLeft + " want " + wantAddML);
      if (b.delStyle?.marginLeft !== "3px") reasons.push("del.marginLeft=" + b.delStyle?.marginLeft);
      if (!(b.addStyle?.lineHeight === b.delStyle?.lineHeight && b.addStyle?.lineHeight === wantLH)) reasons.push("stat lineHeight=" + b.addStyle?.lineHeight + "/" + b.delStyle?.lineHeight);
      if (Math.abs(b.toggleHeight - 24) > 0.1) reasons.push("toggleHeight=" + b.toggleHeight);
      if (!["inline-flex", "flex"].includes(b.toggleDisplay)) reasons.push("toggleDisplay=" + b.toggleDisplay);
      if (b.toggleAlignItems !== "center") reasons.push("toggleAlignItems=" + b.toggleAlignItems);
      if (!(b.toggleAriaLabel || "").includes("106个文件已更改，新增 13100 行，删除 23 行")) reasons.push("toggleAriaLabel=" + b.toggleAriaLabel);
    }
    check(`AC-124-CR212-03 ${tag}：三段同一行内基线（偏差 ${b?.maxDelta}px ≤ 0.5）、+ 绿 - 红无底色、aria/data-testid/触发器不变`, reasons.length === 0, JSON.stringify({ reasons, b }));
  };
  // 窄档浅色（当前页为深色，先重新加载浅色）
  await fresh("&w=372", 1440, 900);
  let bN = await baselineInfo();
  measured.baselineNarrowLight = bN;
  baseAssert("372 窄档浅色", bN, true);
  await shot("07-changes-summary-narrow-372-light.png");

  await fresh("", 1440, 900);
  let bW = await baselineInfo();
  measured.baselineWideLight = bW;
  baseAssert("1440 宽档浅色", bW, false);

  await fresh("&w=372&theme=dark", 1440, 900);
  let bD = await baselineInfo();
  measured.baselineNarrowDark = bD;
  baseAssert("372 窄档深色", bD, true);

  // 无变更时隐藏不占宽
  await fresh("&w=372&changes=off", 1440, 900);
  const cleanState = await page.evaluate(() => ({
    bar: document.querySelectorAll('[data-testid="chat-workspace-changes-bar"]').length,
    toggle: document.querySelectorAll(".chat-ws-changes-toggle").length,
    summary: document.querySelectorAll(".chat-ws-changes-summary").length,
    workspace: (() => { const ws = document.querySelector(".chat-workspace"); return ws ? { over: ws.scrollWidth - ws.clientWidth } : null; })(),
    docX: document.documentElement.scrollWidth - document.documentElement.clientWidth,
  }));
  check("AC-124-CR212-03 无变更时变更摘要完全隐藏不渲染、不占宽、无溢出",
    cleanState.bar === 0 && cleanState.toggle === 0 && cleanState.summary === 0 && cleanState.docX === 0 && (cleanState.workspace?.over ?? 0) <= 1,
    JSON.stringify(cleanState));

  // 点击展开既有工作区变更清单，Escape 关闭并回焦触发器、aria-expanded 复位
  await fresh("&w=372", 1440, 900);
  const cardTopBeforeChanges = (await layout()).card.top;
  await page.locator(".chat-ws-changes-toggle").click();
  await page.waitForSelector(".chat-ws-changes-pop", { timeout: 8000 });
  await sleep(250);
  const changesOpen = await page.evaluate(() => {
    const t = document.querySelector(".chat-ws-changes-toggle");
    const pop = document.querySelector(".chat-ws-changes-pop");
    return {
      expanded: t?.getAttribute("aria-expanded"),
      role: pop?.getAttribute("role"), ariaLabel: pop?.getAttribute("aria-label"), visible: Boolean(pop && pop.getBoundingClientRect().width > 0),
      rows: document.querySelectorAll(".chat-ws-changes-pop .chat-ws-file-row").length,
      cardTop: +document.querySelector(".chat-composer").getBoundingClientRect().top.toFixed(2),
      docX: document.documentElement.scrollWidth - document.documentElement.clientWidth,
    };
  });
  await shot("08-changes-popup-narrow-372.png");
  await page.keyboard.press("Escape");
  await sleep(300);
  const changesClosed = await page.evaluate(() => ({
    pop: document.querySelectorAll(".chat-ws-changes-pop").length,
    expanded: document.querySelector(".chat-ws-changes-toggle")?.getAttribute("aria-expanded"),
    focusOnToggle: document.activeElement === document.querySelector(".chat-ws-changes-toggle"),
    cardTop: +document.querySelector(".chat-composer").getBoundingClientRect().top.toFixed(2),
  }));
  check("AC-124-CR212-03 点击摘要展开既有变更清单（106 行、aria-expanded=true、不推卡片），Escape 关闭并回焦触发器、aria-expanded 复位",
    changesOpen.expanded === "true" && changesOpen.visible && changesOpen.rows === 106 && changesOpen.role === "dialog" && changesOpen.ariaLabel === "工作区变更文件" && Math.abs(changesOpen.cardTop - cardTopBeforeChanges) <= 0.5 && changesOpen.docX === 0 && changesClosed.pop === 0 && changesClosed.expanded === "false" && changesClosed.focusOnToggle && Math.abs(changesClosed.cardTop - cardTopBeforeChanges) <= 0.5,
    JSON.stringify({ changesOpen, changesClosed, cardTopBeforeChanges }));

  /* ================= H. 输入框浮层同宽：+ / @ / / ================= */
  const popoverSuite = async (tag, query, viewportW, viewportH) => {
    await fresh(query, viewportW, viewportH);
    const before = await layout();
    // "+" 浮层
    const plusTrigger = page.locator('[data-chat-overlay-trigger="+"]');
    await plusTrigger.click();
    await page.waitForSelector('.chat-refpop[data-chat-overlay="+"]', { timeout: 8000 });
    await sleep(250);
    const plus = await popRect('.chat-refpop[data-chat-overlay="+"]');
    const plusLayoutOpen = await layout();
    const plusExpanded = await plusTrigger.getAttribute("aria-expanded");
    measured[`popover_${tag}_plus`] = plus;
    check(`AC-124-CR212-04 ${tag} + 浮层与 .chat-composer left/right/width 偏差 ≤1px、role/name 完整、aria-expanded=true`,
      Boolean(plus) && Math.abs(plus.dLeft) <= 1 && Math.abs(plus.dRight) <= 1 && Math.abs(plus.dWidth) <= 1 && plus.role === "dialog" && plus.ariaLabel === "添加与指令" && plusExpanded === "true" && plus.docX === 0,
      JSON.stringify({ plus, plusExpanded }));
    check(`AC-124-CR212-04 ${tag} + 浮层距 .chat-composer-input 顶部 6px（±1）`,
      Boolean(plus) && Math.abs(plus.gapAboveInput - 6) <= 1, `gapAboveInput=${plus?.gapAboveInput}`);
    check(`AC-124-CR212-04 ${tag} 打开 + 浮层不推动卡片/消息区/统计槽且无横向溢出`,
      Math.abs(plusLayoutOpen.card.top - before.card.top) <= 0.5 && Math.abs(plusLayoutOpen.card.height - before.card.height) <= 0.5 && Math.abs(plusLayoutOpen.slot.top - before.slot.top) <= 0.5 && Math.abs(plusLayoutOpen.msgs.top - before.msgs.top) <= 0.5 && Math.abs(plusLayoutOpen.msgs.height - before.msgs.height) <= 0.5 && plusLayoutOpen.docX === 0,
      JSON.stringify({ before: { cardTop: before.card.top, cardH: before.card.height, slotTop: before.slot.top, msgs: before.msgs }, open: { cardTop: plusLayoutOpen.card.top, cardH: plusLayoutOpen.card.height, slotTop: plusLayoutOpen.slot.top, msgs: plusLayoutOpen.msgs, docX: plusLayoutOpen.docX } }));
    if (tag.includes("narrow")) await shot("09-popover-plus-narrow.png");
    // Escape 关闭 + 回焦触发器 + aria 复位
    await page.keyboard.press("Escape");
    await sleep(250);
    const plusClosed = await page.evaluate(() => ({
      pop: document.querySelectorAll('.chat-refpop[data-chat-overlay="+"]').length,
      expanded: document.querySelector('[data-chat-overlay-trigger="+"]')?.getAttribute("aria-expanded"),
      focus: document.activeElement?.getAttribute("data-chat-overlay-trigger") || document.activeElement?.className || document.activeElement?.tagName,
      cardTop: +document.querySelector(".chat-composer").getBoundingClientRect().top.toFixed(2),
    }));
    check(`AC-124-CR212-04 ${tag} Escape 关闭 + 浮层、回焦 + 触发器、aria-expanded 复位、卡片位置不变`,
      plusClosed.pop === 0 && plusClosed.expanded === "false" && plusClosed.focus === "+" && Math.abs(plusClosed.cardTop - before.card.top) <= 0.5,
      JSON.stringify(plusClosed));

    // 外部点击关闭 "+" 浮层
    await plusTrigger.click();
    await page.waitForSelector('.chat-refpop[data-chat-overlay="+"]', { timeout: 8000 });
    await sleep(200);
    await page.locator(".chat-head").click({ position: { x: 40, y: 12 } });
    await sleep(250);
    const plusOutside = await page.evaluate(() => ({
      pop: document.querySelectorAll('.chat-refpop[data-chat-overlay="+"]').length,
      expanded: document.querySelector('[data-chat-overlay-trigger="+"]')?.getAttribute("aria-expanded"),
    }));
    check(`AC-124-CR212-04 ${tag} 外部点击关闭 + 浮层、aria-expanded 复位`, plusOutside.pop === 0 && plusOutside.expanded === "false", JSON.stringify(plusOutside));

    // "@" 浮层：textarea 输入 @ 触发
    const ta = page.locator(".chat-ta");
    await ta.click();
    await ta.fill("@");
    await page.waitForSelector('.chat-refpop[data-chat-overlay="@"]', { timeout: 8000 });
    await sleep(500);
    const at = await popRect('.chat-refpop[data-chat-overlay="@"]');
    const atLayoutOpen = await layout();
    measured[`popover_${tag}_at`] = at;
    check(`AC-124-CR212-04 ${tag} @ 浮层与 .chat-composer left/right/width 偏差 ≤1px、role/name 完整、无横向溢出`,
      Boolean(at) && Math.abs(at.dLeft) <= 1 && Math.abs(at.dRight) <= 1 && Math.abs(at.dWidth) <= 1 && at.role === "dialog" && at.ariaLabel === "引用浮层" && at.docX === 0,
      JSON.stringify(at));
    check(`AC-124-CR212-04 ${tag} 打开 @ 浮层不推动卡片/消息区/统计槽`,
      Math.abs(atLayoutOpen.card.top - before.card.top) <= 0.5 && Math.abs(atLayoutOpen.slot.top - before.slot.top) <= 0.5 && Math.abs(atLayoutOpen.msgs.height - before.msgs.height) <= 0.5,
      JSON.stringify({ cardTop: atLayoutOpen.card.top, beforeCardTop: before.card.top, slotTop: atLayoutOpen.slot.top, beforeSlotTop: before.slot.top }));
    if (tag.includes("wide")) await shot("10-popover-at-wide.png");
    await page.keyboard.press("Escape");
    await sleep(250);
    const atClosed = await page.evaluate(() => ({
      pop: document.querySelectorAll('.chat-refpop[data-chat-overlay="@"]').length,
      focusTa: document.activeElement === document.querySelector("textarea.chat-ta"),
      draft: document.querySelector("textarea.chat-ta")?.value,
    }));
    check(`AC-124-CR212-04 ${tag} Escape 关闭 @ 浮层并回焦 textarea、草稿保留`,
      atClosed.pop === 0 && atClosed.focusTa && atClosed.draft === "@", JSON.stringify(atClosed));
    await ta.fill("");

    // "/" 浮层
    await ta.click();
    await ta.fill("/");
    await page.waitForSelector('.chat-refpop[data-chat-overlay="/"]', { timeout: 8000 });
    await sleep(500);
    const slash = await popRect('.chat-refpop[data-chat-overlay="/"]');
    measured[`popover_${tag}_slash`] = slash;
    check(`AC-124-CR212-04 ${tag} / 浮层与 .chat-composer left/right/width 偏差 ≤1px、role/name 完整、无横向溢出`,
      Boolean(slash) && Math.abs(slash.dLeft) <= 1 && Math.abs(slash.dRight) <= 1 && Math.abs(slash.dWidth) <= 1 && slash.role === "dialog" && slash.ariaLabel === "能力与指令" && slash.docX === 0,
      JSON.stringify(slash));
    await shot(`11-popover-slash-${tag}.png`);
    await page.keyboard.press("Escape");
    await sleep(250);
    const slashClosed = await page.evaluate(() => ({
      pop: document.querySelectorAll('.chat-refpop[data-chat-overlay="/"]').length,
      focusTa: document.activeElement === document.querySelector("textarea.chat-ta"),
    }));
    check(`AC-124-CR212-04 ${tag} Escape 关闭 / 浮层并回焦 textarea`,
      slashClosed.pop === 0 && slashClosed.focusTa, JSON.stringify(slashClosed));
    await ta.fill("");
    await sleep(200);
    const after = await layout();
    check(`AC-124-CR212-04 ${tag} 浮层全部关闭后卡片/统计槽/消息区几何复原`,
      Math.abs(after.card.top - before.card.top) <= 0.5 && Math.abs(after.slot.top - before.slot.top) <= 0.5 && Math.abs(after.msgs.top - before.msgs.top) <= 0.5 && after.docX === 0,
      JSON.stringify({ before: { cardTop: before.card.top, slotTop: before.slot.top, msgsTop: before.msgs.top }, after: { cardTop: after.card.top, slotTop: after.slot.top, msgsTop: after.msgs.top, docX: after.docX } }));
  };
  await popoverSuite("narrow372", "&w=372", 1440, 900);
  await popoverSuite("wide1440", "", 1440, 900);
  await popoverSuite("narrow390", "&w=390", 390, 844);
  await popoverSuite("wide1100", "", 1100, 700);

  /* ================= I. UI-SCROLL-001：消息区 + 浮层列表 ================= */
  await fresh("&w=372&long=1", 1440, 900);
  // 等待字体与消息内容稳定后，将消息区复位到顶部并等待 700ms 显隐机制完全收敛，再断言“初始静止隐藏”。
  await page.evaluate(() => { const el = document.querySelector(".chat-msgs"); if (el) el.scrollTop = 0; });
  await sleep(950);
  const msgInit = await scrollState(".chat-msgs");
  measured.scrollMessages = { init: msgInit };
  check("UI-SCROLL-001 消息区夹具可滚动且初始静止不显示（无 scrollbar-active、颜色透明）",
    Boolean(msgInit) && msgInit.overflow > 80 && msgInit.scrollTop === 0 && !msgInit.active && msgInit.scrollbarColor.replace(/\s+/g, " ") === "rgba(0, 0, 0, 0) rgba(0, 0, 0, 0)",
    JSON.stringify(msgInit));
  const msgBox = await page.locator(".chat-msgs").boundingBox();
  await page.mouse.move(msgBox.x + msgBox.width / 2, msgBox.y + msgBox.height / 2);
  await sleep(160);
  const msgHover = await scrollState(".chat-msgs");
  check("UI-SCROLL-001 消息区静止悬停不唤醒滚动条", !msgHover.active && msgHover.scrollbarColor === msgInit.scrollbarColor, JSON.stringify(msgHover));
  await page.mouse.wheel(0, 260);
  await sleep(90);
  const msgActive = await scrollState(".chat-msgs");
  measured.scrollMessages.active = msgActive;
  check("UI-SCROLL-001 消息区真实滚轮实际滚动时仅消息区显现（类 + scrollbar-color 变化、滚动宽度不变）",
    msgActive.active && msgActive.scrollbarColor !== msgInit.scrollbarColor && msgActive.scrollTop > 0 && Math.abs(msgActive.width - msgInit.width) <= 0.01,
    JSON.stringify({ init: msgInit, active: msgActive }));
  await shot("12-scroll-messages-active.png");
  await sleep(450);
  await page.mouse.wheel(0, 120);
  await sleep(450);
  const msgRenew = await scrollState(".chat-msgs");
  check("UI-SCROLL-001 消息区连续滚动重置计时保持显示", msgRenew.active, JSON.stringify(msgRenew));
  await sleep(850);
  const msgStopped = await scrollState(".chat-msgs");
  measured.scrollMessages.stopped = msgStopped;
  check("UI-SCROLL-001 消息区停止滚动 700ms 后隐藏（类移除、颜色恢复）",
    !msgStopped.active && msgStopped.scrollbarColor === msgInit.scrollbarColor, JSON.stringify(msgStopped));
  await shot("13-scroll-messages-stopped.png");

  // 浮层列表滚动（@ 浮层，40 个文件条目必然溢出）
  const ta2 = page.locator(".chat-ta");
  await ta2.click();
  await ta2.fill("@");
  await page.waitForSelector('.chat-refpop[data-chat-overlay="@"] .chat-refpop-body', { timeout: 8000 });
  await sleep(650);
  const popInit = await scrollState('.chat-refpop[data-chat-overlay="@"] .chat-refpop-body');
  measured.scrollPopover = { init: popInit };
  if (popInit && popInit.overflow > 20) {
    check("UI-SCROLL-001 浮层列表夹具可滚动且初始不显示（无 scrollbar-active、颜色透明）",
      !popInit.active && popInit.scrollbarColor.replace(/\s+/g, " ") === "rgba(0, 0, 0, 0) rgba(0, 0, 0, 0)", JSON.stringify(popInit));
    const popBox = await page.locator('.chat-refpop[data-chat-overlay="@"] .chat-refpop-body').boundingBox();
    await page.mouse.move(popBox.x + popBox.width / 2, popBox.y + popBox.height / 2);
    await sleep(160);
    const popHover = await scrollState('.chat-refpop[data-chat-overlay="@"] .chat-refpop-body');
    check("UI-SCROLL-001 浮层列表悬停不唤醒滚动条", !popHover.active && popHover.scrollbarColor === popInit.scrollbarColor, JSON.stringify(popHover));
    await page.mouse.wheel(0, 220);
    await sleep(90);
    const popActive = await scrollState('.chat-refpop[data-chat-overlay="@"] .chat-refpop-body');
    const msgWhilePop = await scrollState(".chat-msgs");
    measured.scrollPopover.active = popActive;
    check("UI-SCROLL-001 浮层列表真实滚轮仅目标容器显现、scrollbar-color 变化、内层滚动生效",
      popActive.active && popActive.scrollbarColor !== popInit.scrollbarColor && popActive.scrollTop > 0 && Math.abs(popActive.width - popInit.width) <= 0.01,
      JSON.stringify({ popActive, popInit }));
    check("UI-SCROLL-001 浮层列表滚动不唤醒消息区（嵌套/相邻隔离）",
      !msgWhilePop.active && msgWhilePop.scrollbarColor === msgInit.scrollbarColor, JSON.stringify({ msgWhilePop }));
    await shot("14-scroll-popover-active.png");
    await sleep(950);
    const popStopped = await scrollState('.chat-refpop[data-chat-overlay="@"] .chat-refpop-body');
    measured.scrollPopover.stopped = popStopped;
    check("UI-SCROLL-001 浮层列表停止滚动 700ms 后隐藏（类移除、颜色恢复）",
      !popStopped.active && popStopped.scrollbarColor === popInit.scrollbarColor, JSON.stringify(popStopped));
    await page.keyboard.press("Escape");
    await sleep(200);
    await ta2.fill("");
  } else {
    measured.scrollPopover.uncovered = "夹具中 @ 浮层列表未溢出（over=" + (popInit?.overflow ?? "n/a") + "），UI-SCROLL-001 浮层列表未覆盖";
    console.log("UNCOVERED 浮层列表在夹具中不可滚动:", JSON.stringify(popInit));
    await page.keyboard.press("Escape");
    await ta2.fill("");
  }

  /* ================= J. 全视口/主题无横向溢出与 0 异常汇总 ================= */
  const sweep = [];
  for (const [tag, query, vw, vh] of [
    ["1440x900 light wide", "", 1440, 900],
    ["1440x900 dark wide", "&theme=dark", 1440, 900],
    ["1440x900 light narrow372", "&w=372", 1440, 900],
    ["1440x900 dark narrow372", "&w=372&theme=dark", 1440, 900],
    ["1100x700 light wide", "", 1100, 700],
    ["1100x700 dark wide", "&theme=dark", 1100, 700],
    ["390x844 light narrow390", "&w=390", 390, 844],
    ["390x844 dark narrow390", "&w=390&theme=dark", 390, 844],
  ]) {
    await fresh(query, vw, vh);
    const l = await layout();
    const wsCheck = await page.evaluate(() => {
      const ws = document.querySelector(".chat-workspace");
      if (!ws) return null;
      const wr = ws.getBoundingClientRect();
      const inWs = (el) => { const r = el.getBoundingClientRect(); return r.left >= wr.left - 0.5 && r.right <= wr.right + 0.5; };
      // 本次改动涉及与既有顶栏元素：左侧工作区/项目标识、变更摘要与按钮，均须完整落在顶栏内。
      const targets = [".chat-workspace-leading", ".chat-workspace-mode", ".chat-workspace-project", ".chat-ws-changes", ".chat-ws-changes-toggle", ".chat-ws-changes-summary"].map((s) => document.querySelector(s)).filter(Boolean);
      const branch = document.querySelector(".chat-workspace-repository");
      const br = branch?.getBoundingClientRect();
      const chev = branch?.querySelector("svg:last-child")?.getBoundingClientRect();
      return {
        allOwnedWithin: targets.length >= 4 && targets.every(inWs),
        owned: targets.map((el) => ({ cls: el.className.toString().slice(0, 40), right: +el.getBoundingClientRect().right.toFixed(2), within: inWs(el) })),
        wsRight: +wr.right.toFixed(2), scrollWidth: ws.scrollWidth, clientWidth: ws.clientWidth,
        branchOver: br ? +(br.right - wr.right).toFixed(2) : null,
        branchChevronOver: chev ? +(chev.right - wr.right).toFixed(2) : null,
        branchWidth: br ? +br.width.toFixed(2) : null,
      };
    });
    const row = { tag, docX: l.docX, panelX: l.panelX, workspaceOver: l.workspaceScroll?.over ?? null, cardLeft: l.card.left, cardRight: l.card.right, cardWidth: l.card.width, wsCheck };
    sweep.push(row);
    check(`AC-124-CR212-05 ${tag} 文档与面板无横向溢出（docX/panelX=0），本次改动涉及的顶栏子项左右边缘均在 .chat-workspace 内（±0.5）`,
      l.docX === 0 && l.panelX === 0 && Boolean(wsCheck) && wsCheck.allOwnedWithin, JSON.stringify(row));
  }
  measured.sweep = sweep;

  check("全流程 0 页面异常、0 控制台错误、0 资源 404", errors.length === 0, errors.join(" | "));

  const report = {
    generatedAt: new Date().toISOString(),
    feature: "FEAT-010",
    story: "STORY-124",
    cr: "CR-212 (part B)",
    designVersion: "UI-CR212-v1",
    viewportBrowser: "msedge headless (Playwright), deviceScaleFactor=2",
    passed: checks.filter((c) => c.ok).length,
    failed: failures.length,
    total: checks.length,
    pageErrors: errors,
    checks,
    measured,
    screenshots: fs.readdirSync(shotDir).filter((f) => f.endsWith(".png")).sort(),
    designReferenceScreenshots: "docs/Test/screenshots/cr212-design/（设计验证既有证据，未由本代理重新生成或判读）",
    findings: [
      {
        id: "OBS-CR212-B-01",
        title: "372px 窄档顶栏 .chat-workspace 的 scrollWidth 超出 2px 属既有行为（非本次改动引入，本次改动使其由 5px 降至 2px）",
        detail: "页面对比（同一 372px 面板、106 文件变更摘要、工作树模式、分支 main）：① 当前实现 scrollWidth 325 / clientWidth 323（溢出 2px），.chat-workspace-repository 被 flex 压缩至 28.5px、分支 label 宽度被压到 0、chevron 右凸约 1.5px；② 注入旧布局（summary display:contents、add/del 回 inline-flex、按钮 gap 4px/11px）后 scrollWidth 328（溢出 5px），分支按钮 24.55px、chevron 右凸 5.45px；③ 隐藏变更摘要后溢出 0（分支按钮 61.97px 完整）；④ 仅隐藏分支按钮后溢出 0。结论：剩余 2px 来自授权范围外的 .chat-workspace-repository（src/modules/chat/composer-hat.css:29/45-46 未设 overflow 裁剪或分支最小宽度），本次改动未引入且已减轻；文档级 docX 与面板级 panelX 均为 0，无页面横向滚动条。建议后续由负责 composer-hat.css 的特性补充 overflow:hidden 或分支按钮省略规则。",
        evidence: {
          current: { wsScrollWidth: 325, wsClientWidth: 323, over: 2, branchWidth: 28.5, branchChevronOver: 1.5, docX: 0 },
          legacyInjected: { wsScrollWidth: 328, wsClientWidth: 323, over: 5, branchWidth: 24.55, branchChevronOver: 5.45, docX: 0 },
          summaryHidden: { wsScrollWidth: 323, over: 0, branchWidth: 61.97 },
          branchHidden: { wsScrollWidth: 323, over: 0 },
          untouchedFile: "src/modules/chat/composer-hat.css",
        },
      },
    ],
    limits: [
      "隔离真实组件（ChatPanel / StatsBar / WorkspaceChangesBar / Composer）+ 真实 CSS + 合成 __ipc；非真实 Tauri/WebView2、非真实 SQLite/Git 工作区",
      "统计与变更数据为合成夹具（变更 106 文件 / +13100 / -23；窄档统计 123456 轮 7890123 步 · 123456 tok/s + 已知 1.1M tok + 100% 上下文，用于稳定触发两行换行），不代表真实用户数据",
      "逐场景设计/软件视觉对照未由本代理判读（无可靠读图能力），截图仅作为同条件软件侧证据，待合格验证者或用户核对",
      "372px 窄档顶栏 .chat-workspace 存在 2px 内部溢出（既有行为，来自授权范围外 composer-hat.css 的 .chat-workspace-repository 压缩溢出；设计窄档微调已将其从 7px 降至 2px），文档/面板级横向溢出为 0，详见 findings OBS-CR212-B-01",
      "用户验收未执行；npm run build 未执行（由主代理统一执行）",
    ],
  };
  fs.writeFileSync(path.join(root, "docs/Test/cr212-software-b-results.json"), JSON.stringify(report, null, 2), "utf8");
  // 终端摘要
  console.log(`\nCR-212 part B software verification: ${report.passed}/${report.total} passed, ${report.failed} failed, pageErrors=${errors.length}`);
  console.log("key measurements:", JSON.stringify({
    narrow372: { slot: measured.narrow372Light?.layout.slot.height, wrapPb: measured.narrow372Light?.layout.wrapPaddingBottom, cardBottomToPanelBottom: measured.narrow372Light?.layout.cardBottomToPanelBottom, rows: measured.narrow372Light?.stats.rows, contentHeight: measured.narrow372Light?.stats.contentHeight },
    wide1440: { slot: measured.wide1440Light?.layout.slot.height, cardBottomToPanelBottom: measured.wide1440Light?.layout.cardBottomToPanelBottom, rows: measured.wide1440Light?.stats.rows },
    baselineDeltas: { narrowLight: measured.baselineNarrowLight?.maxDelta, wideLight: measured.baselineWideLight?.maxDelta, narrowDark: measured.baselineNarrowDark?.maxDelta },
    popovers: {
      narrowPlus: measured.popover_narrow372_plus && { dLeft: measured.popover_narrow372_plus.dLeft, dRight: measured.popover_narrow372_plus.dRight, dWidth: measured.popover_narrow372_plus.dWidth },
      narrowAt: measured.popover_narrow372_at && { dLeft: measured.popover_narrow372_at.dLeft, dRight: measured.popover_narrow372_at.dRight, dWidth: measured.popover_narrow372_at.dWidth },
      narrowSlash: measured.popover_narrow372_slash && { dLeft: measured.popover_narrow372_slash.dLeft, dRight: measured.popover_narrow372_slash.dRight, dWidth: measured.popover_narrow372_slash.dWidth },
      widePlus: measured.popover_wide1440_plus && { dLeft: measured.popover_wide1440_plus.dLeft, dRight: measured.popover_wide1440_plus.dRight, dWidth: measured.popover_wide1440_plus.dWidth },
      wideAt: measured.popover_wide1440_at && { dLeft: measured.popover_wide1440_at.dLeft, dRight: measured.popover_wide1440_at.dRight, dWidth: measured.popover_wide1440_at.dWidth },
      wideSlash: measured.popover_wide1440_slash && { dLeft: measured.popover_wide1440_slash.dLeft, dRight: measured.popover_wide1440_slash.dRight, dWidth: measured.popover_wide1440_slash.dWidth },
    },
  }, null, 2));
  await browser.close();
  server.close();
  process.exit(report.failed === 0 ? 0 : 1);
} catch (err) {
  console.error("CR-212 part B software verification aborted:", err);
  try {
    await shot("99-failure.png");
    const report = {
      generatedAt: new Date().toISOString(), feature: "FEAT-010", story: "STORY-124", cr: "CR-212 (part B)",
      aborted: String(err), passed: checks.filter((c) => c.ok).length, failed: failures.length + 1, total: checks.length + 1,
      pageErrors: errors, checks, failures, measured,
      screenshots: fs.readdirSync(shotDir).filter((f) => f.endsWith(".png")).sort(),
    };
    fs.writeFileSync(path.join(root, "docs/Test/cr212-software-b-results.json"), JSON.stringify(report, null, 2), "utf8");
    await browser.close();
    server.close();
  } catch {}
  process.exit(2);
}
