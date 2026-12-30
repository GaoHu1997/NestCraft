// CR-221 / FEAT-003 软件实现隔离验证：真实前端组件（RequirementsReading / RequirementMindmapPane /
// ReverseScoreView）+ 真实 CSS（tokens/base/workbench/icons/... + projects.css）+ 合成 IPC 数据。
// 覆盖：标记各态、点击/键盘查看详情与固定声明、无按分操作入口、空台账/查询失败/扫描失败降级、
// 浅/深主题、1440×900 / 1100×700 / 390×844 无横向溢出、UI-SCROLL-001 700ms 动态、与 UI-CR221-v1（含 UI-CR218-v1 尺寸）设计稿同条件对照。
// 运行：node scripts/verify-cr221-software.mjs
// 说明：本脚本仅验证组件级行为与样式，不代表真实 Tauri/WebView2、真实数据库台账或用户验收。
import fs from "node:fs";
import path from "node:path";
import http from "node:http";
import { createRequire } from "node:module";
import { chromium } from "file:///C:/Users/gaohu/AppData/Local/npm-cache/_npx/e41f203b7505f1fb/node_modules/playwright/index.mjs";

const require = createRequire(import.meta.url);
const esbuild = require("esbuild");
const root = process.cwd();
const outDir = path.resolve("docs/tmp/cr221-software-build");
const shotDir = path.resolve("docs/Test/screenshots/cr221-software");
fs.mkdirSync(outDir, { recursive: true });
fs.mkdirSync(shotDir, { recursive: true });
for (const f of fs.readdirSync(shotDir)) if (f.endsWith(".png") || f.endsWith(".json")) fs.unlinkSync(path.join(shotDir, f));

const stubs = {
  "@tauri-apps/api/core": `export class Channel { constructor() { this.onmessage = null; } }
export async function invoke(cmd, args) { return window.__ipc(cmd, args); }
export function convertFileSrc(value) { return value; }`,
  "@tauri-apps/api/event": `export async function listen() { return () => {}; }`,
  "@tauri-apps/api/app": `export async function getVersion() { return "0.0.18"; }`,
  "@tauri-apps/api/window": `export function getCurrentWindow() { return { isMaximized: async () => false, onResized: async () => () => {}, onFocusChanged: async () => () => {}, minimize: async () => {}, toggleMaximize: async () => {}, startDragging: async () => {}, close: async () => {} }; }`,
};
const plugin = {
  name: "cr221-isolate",
  setup(build) {
    build.onResolve({ filter: /^@tauri-apps\/api\/(core|event|app|window)$/ }, (args) => ({ path: args.path, namespace: "cr221-tauri" }));
    build.onLoad({ filter: /.*/, namespace: "cr221-tauri" }, (args) => ({ contents: stubs[args.path], loader: "js", resolveDir: root }));
    build.onResolve({ filter: /\?url$/ }, (args) => ({ path: args.path, namespace: "cr221-url" }));
    build.onLoad({ filter: /.*/, namespace: "cr221-url" }, () => ({ contents: "export default '';", loader: "js" }));
  },
};

const harnessSource = `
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
import "@/modules/projects/projects.css";
import { RequirementsReading } from "@/modules/projects/RequirementsReading";
import { mergeRequirementSources } from "@/modules/projects/requirementSources";

installScrollbarReveal();

const rootUri = "/demo/cr221";
const project: any = { id: "cr221-p", name: "资金收益核算", kind: "code", rootUri, icon: null, iconColor: null, createdAt: 1, updatedAt: 1, owner: "合成夹具", description: "CR-221 软件隔离验证合成项目", tags: [], storyTotal: 0, storyDone: 0, runningCount: 0 };

const featureSeeds: Array<[string, string, string]> = [
  ["FEAT-101", "利息计算", "开发中"],
  ["FEAT-102", "利息结算", "开发中"],
  ["FEAT-103", "利率分段", "开发中"],
  ["FEAT-104", "对账导出", "开发中"],
  ["FEAT-105", "收益日报", "已完成"],
  ["FEAT-106", "报表导出", "开发中"],
  ["FEAT-010", "手工台账导入", "已就绪"],
];
for (let i = 0; i < 18; i += 1) {
  const n = String(i).padStart(2, "0");
  featureSeeds.push(["FEAT-2" + n, "批量夹具特性 " + (i + 1), "待澄清"]);
}

const makeNode = (entityId: string, kind: any, parentId: string | null, title: string, status: string, sourceUri: string): any => ({ entityId, kind, parentId, title, status, owner: "合成负责人", sourceUri, children: [] });

const vision = makeNode("VISION-001", "vision", null, "资金收益核算愿景", "已确认", rootUri + "/docs/Plan/VISION-001.md");
const epic = makeNode("EPIC-001", "epic", "VISION-001", "资金收益核算", "开发中", rootUri + "/docs/Plan/Epic/EPIC-001.md");
const featureNodes = featureSeeds.map(([id, title, status]) => makeNode(id, "feature", "EPIC-001", title, status, rootUri + "/docs/Plan/Feature/" + id + ".md"));
const story = makeNode("STORY-101", "story", "FEAT-101", "利息计算验收", "开发中", rootUri + "/docs/Plan/Story/STORY-101.md");
featureNodes[0].children.push(story);
epic.children = featureNodes;
vision.children = [epic];

const flat: any[] = [];
const visit = (node: any) => { flat.push(node); node.children.forEach(visit); };
visit(vision);
const manifest: any = { rootUri, warnings: [], sources: flat.map(node => ({ sourceUri: node.sourceUri, node, error: null, warning: null })) };
const sources = mergeRequirementSources(project.id, rootUri, [vision], manifest);

createRoot(document.getElementById("root")!).render(
  <React.StrictMode>
    <AppProvider>
      <ToastProvider>
        <div style={{ height: "100vh", width: "100vw", display: "flex", flexDirection: "column" }}>
          <RequirementsReading project={project} sources={sources} loading={false} errors={[]} warnings={[]} complete={true} revision={0}
            onReload={() => {}} onNew={() => {}} onEdit={() => {}} onDelete={() => {}} onAddChild={() => {}} onDispatch={() => {}} onOpenModel={() => {}} />
        </div>
      </ToastProvider>
    </AppProvider>
  </React.StrictMode>
);
`;

const harnessPath = path.join(outDir, "harness.tsx");
fs.writeFileSync(harnessPath, harnessSource, "utf8");
await esbuild.build({
  entryPoints: [harnessPath],
  bundle: true, outdir: outDir, format: "esm", jsx: "automatic", splitting: true,
  loader: { ".css": "css", ".woff": "file", ".woff2": "file", ".ttf": "file", ".svg": "file", ".png": "file" },
  assetNames: "[name]",
  plugins: [plugin], define: { "process.env.NODE_ENV": "\"development\"" }, alias: { "@": path.resolve(root, "src") },
  logLevel: "warning",
});
fs.writeFileSync(path.join(outDir, "index.html"),
  `<!doctype html><html data-theme="light"><head><meta charset="utf-8"><title>CR-221 软件隔离验证</title><link rel="stylesheet" href="harness.css"><link rel="stylesheet" href="fixture.css"></head><body><div id="root"></div><script type="module" src="harness.js"></script></body></html>`, "utf8");
fs.writeFileSync(path.join(outDir, "fixture.css"),
  `html, body, #root { height: 100%; margin: 0; overflow: hidden; }
body { background: var(--bg); color: var(--ink); font: 13px/1.5 var(--font); }
`, "utf8");
fs.mkdirSync(path.join(outDir, "ui"), { recursive: true });
if (fs.existsSync("public/ui/icon-sprite.svg")) fs.copyFileSync("public/ui/icon-sprite.svg", path.join(outDir, "ui/icon-sprite.svg"));

const mime = { ".js": "text/javascript", ".css": "text/css", ".svg": "image/svg+xml", ".png": "image/png", ".woff2": "font/woff2", ".woff": "font/woff" };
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
const pageErrors = [];
page.on("pageerror", (error) => pageErrors.push("pageerror: " + String(error)));
page.on("console", (message) => { if (message.type() === "error") pageErrors.push("console: " + message.text()); });

await page.addInitScript(() => {
  window.__TAURI_INTERNALS__ = {};
  window.__db = { calls: [] };
  const qs = new URLSearchParams(location.search);
  window.__cr221 = { mode: qs.get("scoreMode") || "ok" };
  const iso = (y, m, d, h, mi) => new Date(y, m - 1, d, h, mi).toISOString();
  const t1 = iso(2026, 12, 28, 9, 31);
  const t0 = iso(2026, 12, 21, 15, 2);
  const tOld = iso(2026, 12, 22, 11, 9);
  const t5 = iso(2026, 12, 27, 18, 44);
  const bandOf = (score) => (score >= 80 ? "high" : score >= 60 ? "mid" : "low");
  const scored = (id, score, ev, cov, sem, current, reason, hash, run, at, prompt = "reverse-score-v1") => ({
    id, status: "scored", score, band: bandOf(score), evidenceScore: ev, coverageScore: cov, semanticsScore: sem,
    current, currentReason: reason, documentHash: hash, runId: run, nodeRunId: "score-1",
    scorerProvider: "MiMo", scorerModel: "mimo-v2.5-pro", promptVersion: prompt,
    failureCategory: null, createdAt: at, scoredAt: at,
  });
  const failed = (id, category, hash, run, at) => ({
    id, status: "failed", score: null, band: null, evidenceScore: null, coverageScore: null, semanticsScore: null,
    documentHash: hash, runId: run, nodeRunId: "score-1", scorerProvider: "MiMo", scorerModel: "mimo-v2.5-pro",
    promptVersion: "reverse-score-v1", failureCategory: category, createdAt: at,
  });
  const origin = (run, at) => ({ origin: "ai-reverse", firstRunId: run, firstWrittenAt: at, lastRunId: run, lastWrittenAt: at, lastWriteAction: "create", docHashAtWrite: "sha256:origin", createdAt: at });
  const l101 = scored(12, 86, 90, 86, 80, true, "matched", "sha256:5c1d9f3a", "flowrun-a41c-0001", t1);
  const l102 = scored(13, 72, 80, 70, 62, true, "matched", "sha256:2b8e04d1", "flowrun-a41c-0001", t1);
  const l103 = scored(14, 47, 38, 48, 58, true, "matched", "sha256:77aab2c0", "flowrun-a41c-0001", t1);
  const l105 = scored(16, 64, 62, 62, 70, true, "matched", "sha256:31bb8a54", "flowrun-9d0e-0001", t5);
  const l106 = scored(17, 73, 78, 70, 70, false, "hash_mismatch", "sha256:0cc45e19", "flowrun-5f77-0001", tOld);
  const f104 = failed(20, "timeout", "sha256:9e3f7712", "flowrun-a41c-0001", t1);
  const l200 = scored(30, 88, 90, 88, 86, true, "matched", "sha256:local-only", "flowrun-local-0001", t1);
  const lEpic = scored(101, 81, 84, 78, 80, true, "matched", "sha256:e1a4c7d2", "flowrun-a41c-0001", t1, "reverse-score-v2");
  const lStory = scored(111, 88, 92, 85, 86, true, "matched", "sha256:s7b2e9c1", "flowrun-a41c-0001", t1, "reverse-score-v2");
  window.__cr221Items = () => [
    { entityId: "EPIC-001", origin: origin("flowrun-a41c-0001", t1), latest: lEpic, latestFailed: null, history: [lEpic, scored(6, 75, 80, 72, 74, false, "hash_mismatch", "sha256:old-epic", "flowrun-7c12-0001", t0, "reverse-score-v2")] },
    { entityId: "STORY-101", origin: origin("flowrun-a41c-0001", t1), latest: lStory, latestFailed: null, history: [lStory] },
    { entityId: "FEAT-101", origin: origin("flowrun-a41c-0001", t1), latest: l101, latestFailed: null, history: [l101, scored(8, 74, 80, 70, 70, false, "hash_mismatch", "sha256:old-0001", "flowrun-9d0e-0001", t0)] },
    { entityId: "FEAT-102", origin: origin("flowrun-a41c-0001", t1), latest: l102, latestFailed: null, history: [l102] },
    { entityId: "FEAT-103", origin: origin("flowrun-a41c-0001", t1), latest: l103, latestFailed: null, history: [l103] },
    { entityId: "FEAT-104", origin: origin("flowrun-a41c-0001", t1), latest: null, latestFailed: f104, history: [f104] },
    { entityId: "FEAT-105", origin: origin("flowrun-9d0e-0001", t5), latest: l105, latestFailed: null, history: [l105] },
    { entityId: "FEAT-106", origin: origin("flowrun-5f77-0001", tOld), latest: l106, latestFailed: null, history: [l106] },
    { entityId: "FEAT-200", origin: null, latest: l200, latestFailed: null, history: [l200] },
  ];
  window.__ipc = async (cmd, args = {}) => {
    window.__db.calls.push(cmd);
    switch (cmd) {
      case "get_theme": return "light";
      case "set_theme": return null;
      case "fs_read_file": {
        const p = String(args.path || "");
        const id = p.split("/").pop().replace(/\.md$/i, "");
        const longBody = p.indexOf("FEAT-101") >= 0
          ? Array.from({ length: 36 }, (_, i) => "第 " + (i + 1) + " 段合成正文：利息按日计息、按季结息，边界与舍入规则可复核。").join("\n\n")
          : "";
        return "---\nid: " + id + "\n---\n\n# " + id + "\n\n合成需求正文，仅用于 CR-221 软件隔离验证。\n\n" + longBody;
      }
      case "fs_list_tree": return [];
      case "fs_list_dir": return [];
      case "reverse_requirement_scores_list": {
        if (window.__cr221.mode === "error") throw new Error("模拟评分台账读取失败");
        if (window.__cr221.mode === "empty") return { projectId: args.projectId, hashScanState: "ok", items: [] };
        if (window.__cr221.mode === "scan_failed") {
          const items = window.__cr221Items().map((it) => it.latest ? { ...it, latest: { ...it.latest, current: false, currentReason: "scan_failed" } } : it);
          return { projectId: args.projectId, hashScanState: "scan_failed", items };
        }
        return { projectId: args.projectId, hashScanState: "ok", items: window.__cr221Items() };
      }
      default: return null;
    }
  };
});

const checks = [];
const check = (name, ok, detail = "") => {
  checks.push({ name, ok: Boolean(ok), detail: ok ? "" : String(detail) });
  console.log((ok ? "PASS " : "FAIL ") + name + (ok ? "" : " :: " + String(detail)));
};
const sleep = (ms) => page.waitForTimeout(ms);
const shot = async (name) => {
  await sleep(140);
  await page.screenshot({ path: path.join(shotDir, name) });
};
const fresh = async (width = 1440, height = 900, scoreMode = "ok") => {
  await page.setViewportSize({ width, height });
  await page.goto(base + "?scoreMode=" + scoreMode, { waitUntil: "load" });
  await page.waitForSelector(".req-workspace", { timeout: 20000 });
  await page.waitForSelector(".req-tree-row", { state: "attached", timeout: 20000 });
  await sleep(460);
};
const rowIdOf = (row) => (row?.querySelector(".req-tree-code small")?.textContent || "").trim();
const findRow = (id) => page.evaluate((fid) => {
  const row = [...document.querySelectorAll(".req-tree-row")].find((r) => (r.querySelector(".req-tree-code small")?.textContent || "").trim() === fid);
  if (!row) return null;
  row.dataset.findTarget = fid;
  return true;
}, id).then((ok) => ok ? page.locator(`.req-tree-row[data-find-target="${id}"]`) : null);
const rowSelector = (id) => page.evaluate((fid) => {
  const rows = [...document.querySelectorAll(".req-tree-row")];
  const index = rows.findIndex((r) => (r.querySelector(".req-tree-code small")?.textContent || "").trim() === fid);
  return index >= 0 ? `.req-tree-scroll > .req-tree-row:nth-child(${index + 1})` : "";
}, id);
const clickRowOpen = async (id) => {
  const sel = await rowSelector(id);
  if (!sel) throw new Error("row not found " + id);
  await page.locator(`${sel} .req-tree-open`).click();
  await sleep(360);
};
const clickTreeMark = async (id) => {
  const sel = await rowSelector(id);
  if (!sel) return false;
  await page.locator(`${sel} .req-score-mark`).click();
  await sleep(220);
  return true;
};
const treeMarks = () => page.evaluate(() => {
  const rows = [...document.querySelectorAll(".req-tree-row")];
  const info = (id) => {
    const row = rows.find((r) => (r.querySelector(".req-tree-code small")?.textContent || "").trim() === id);
    if (!row) return { missing: true };
    const mark = row.querySelector(".req-score-mark");
    if (!mark) return { hasMark: false };
    const r = mark.getBoundingClientRect();
    const cs = getComputedStyle(mark);
    return {
      hasMark: true, tag: mark.tagName, type: mark.getAttribute("type"),
      text: mark.innerText.replace(/\s+/g, " ").trim(), aria: mark.getAttribute("aria-label") || "",
      cls: mark.className, state: mark.dataset.scoreState || "",
      height: Math.round(r.height), radius: cs.borderRadius, fontSize: cs.fontSize, gap: cs.gap, paddingLeft: cs.paddingLeft, paddingRight: cs.paddingRight,
      bg: cs.backgroundColor, color: cs.color, dot: mark.querySelector(".req-score-dot") ? (() => { const d = getComputedStyle(mark.querySelector(".req-score-dot")); return { width: d.width, height: d.height }; })() : null, subMinHeight: row.querySelector(".req-tree-sub") ? getComputedStyle(row.querySelector(".req-tree-sub")).minHeight : "",
      focusable: mark.tabIndex >= 0 && !mark.disabled,
      expanded: mark.getAttribute("aria-expanded"), controls: mark.getAttribute("aria-controls"),
      haspopup: mark.getAttribute("aria-haspopup"),
    };
  };
  return {
    count: rows.length,
    f101: info("FEAT-101"), f102: info("FEAT-102"), f103: info("FEAT-103"), f104: info("FEAT-104"),
    f105: info("FEAT-105"), f106: info("FEAT-106"), f010: info("FEAT-010"), f200: info("FEAT-200"),
    epic: info("EPIC-001"), story: info("STORY-101"), vision: info("VISION-001"),
    marks: rows.filter((r) => r.querySelector(".req-score-mark")).length,
  };
});
const treeGeometry = () => page.evaluate(() => {
  const rect = (el) => { const b = el.getBoundingClientRect(); return { left: b.left, right: b.right, top: b.top, bottom: b.bottom, width: b.width, height: b.height, cy: b.top + b.height / 2 }; };
  const get = (id) => {
    const row = [...document.querySelectorAll(".req-tree-row")].find((r) => (r.querySelector(".req-tree-code small")?.textContent || "").trim() === id);
    if (!row) return null;
    const title = row.querySelector(".req-tree-open");
    const code = row.querySelector(".req-tree-code");
    const mark = row.querySelector(".req-score-mark");
    return {
      row: rect(row), title: rect(title), code: code ? rect(code) : null, mark: mark ? rect(mark) : null,
      titleText: title?.innerText.replace(/\s+/g, " ").trim() || "", codeText: code?.innerText.trim() || "",
      markInOpen: Boolean(row.querySelector(".req-tree-open .req-score-mark")),
      markInSub: Boolean(row.querySelector(".req-tree-sub .req-score-mark")),
      hasMain: Boolean(row.querySelector(".req-tree-main")), rowOverflow: row.scrollWidth - row.clientWidth,
    };
  };
  return { f101: get("FEAT-101"), f102: get("FEAT-102"), f103: get("FEAT-103"), f104: get("FEAT-104"), f106: get("FEAT-106"), f202: get("FEAT-202"), f010: get("FEAT-010"), vision: get("VISION-001"), epic: get("EPIC-001"), story: get("STORY-101") };
});
const overflowState = () => page.evaluate(() => {
  const ws = document.querySelector(".req-workspace");
  const tree = document.querySelector(".req-tree-scroll");
  const reader = document.querySelector(".req-reader");
  const rows = [...document.querySelectorAll(".req-tree-row")];
  const badRows = rows.filter((r) => r.scrollWidth > r.clientWidth + 1).map((r) => (r.querySelector(".req-tree-code small")?.textContent || r.innerText || "").trim().slice(0, 30));
  const badRowsX = rows.filter((r) => { const b = r.getBoundingClientRect(); return b.right > window.innerWidth + 1 || b.left < -1; }).length;
  return {
    docOverflow: document.documentElement.scrollWidth - document.documentElement.clientWidth,
    wsOverflow: ws ? ws.scrollWidth - ws.clientWidth : null,
    treeOverflowX: tree ? tree.scrollWidth - tree.clientWidth : null,
    readerOverflowX: reader ? reader.scrollWidth - reader.clientWidth : null,
    badRows, badRowsX,
    treeVisible: Boolean(tree && tree.getBoundingClientRect().width > 0 && tree.getBoundingClientRect().height > 0),
    marks: document.querySelectorAll(".req-tree-row .req-score-mark").length,
  };
});
const docInfo = () => page.evaluate(() => {
  const reader = document.querySelector(".req-reader");
  if (!reader) return null;
  const text = reader.innerText.replace(/\s+/g, " ").trim();
  return {
    entityId: reader.querySelector(".req-entity")?.getAttribute("data-entity-id") || "",
    title: reader.querySelector(".req-entity h1")?.textContent?.trim() || "",
    text, hasBody: Boolean(reader.querySelector(".req-markdown")),
    scoreEls: reader.querySelectorAll(".req-score-detail,.req-score-mark,.req-score-local,.req-score-policy,.req-score-dims,.req-score-popover").length,
    hasScoreWord: /评分/.test(text), hasAiReverse: /AI逆向/.test(text), hasTotal: /总分/.test(text), hasDetailWord: /评分详情/.test(text),
    hasPopover: Boolean(reader.querySelector("#req-score-pop")),
  };
});
const popInfo = () => page.evaluate(() => {
  const p = document.getElementById("req-score-pop");
  if (!p) return { present: false };
  const r = p.getBoundingClientRect();
  const s = p.querySelector(".req-score-popover-scroll");
  const d = p.querySelector(".req-score-detail");
  const vw = document.documentElement.clientWidth || window.innerWidth, vh = window.innerHeight || document.documentElement.clientHeight;
  const px = Math.max(1, Math.min(vw - 2, r.left + Math.min(24, r.width / 2)));
  const py = Math.max(1, Math.min(vh - 2, r.top + Math.min(24, r.height / 2)));
  const topEl = document.elementFromPoint(px, py);
  const expanded = document.querySelector('.req-score-mark[aria-expanded="true"]');
  const expandedRow = expanded?.closest(".req-tree-row");
  const expandedNode = expanded?.closest(".req-map-node");
  return {
    present: true,
    rect: { left: r.left, top: r.top, right: r.right, bottom: r.bottom, width: r.width, height: r.height },
    vw, vh, onTop: Boolean(topEl && p.contains(topEl)), parentIsBody: p.parentElement === document.body,
    role: p.getAttribute("role"), ariaLabel: p.getAttribute("aria-label"), ariaModal: p.getAttribute("aria-modal"),
    portaled: !document.querySelector(".req-workspace #req-score-pop"),
    expandedId: expandedRow ? (expandedRow.querySelector(".req-tree-code small")?.textContent || "").trim() : expandedNode?.dataset?.nodeId || "",
    expandedCount: document.querySelectorAll('.req-score-mark[aria-expanded="true"]').length,
    popoverCount: document.querySelectorAll("#req-score-pop, .req-score-popover").length,
    detailCount: p.querySelectorAll(".req-score-detail").length,
    text: p.innerText.replace(/\s+/g, " ").trim(),
    num: d?.querySelector(".req-score-total .num")?.textContent?.trim() || "",
    numMuted: Boolean(d?.querySelector(".req-score-total .num.is-muted")),
    band: d?.querySelector(".req-score-band")?.textContent?.trim() || "",
    bandClass: d?.querySelector(".req-score-band")?.className || "",
    subs: [...(d?.querySelectorAll(".req-score-sub") || [])].map((el) => el.textContent.trim()),
    dims: [...(d?.querySelectorAll(".req-score-dim") || [])].map((el) => ({ name: el.querySelector(".name")?.textContent?.trim() || "", val: el.querySelector(".val")?.textContent?.trim() || "", src: el.querySelector(".src")?.textContent?.trim() || "" })),
    meta: d?.querySelector(".req-score-meta")?.innerText.replace(/\s+/g, " ").trim() || "",
    hist: [...(d?.querySelectorAll(".req-score-hist li") || [])].map((el) => el.innerText.replace(/\s+/g, " ").trim()),
    policy: d?.querySelector(".req-score-policy")?.textContent?.trim() || "",
    note: d?.querySelector(".req-score-empty-note")?.textContent?.trim() || "",
    buttons: [...p.querySelectorAll("button, a, [role=button], input, select, textarea")].map((el) => (el.textContent || el.getAttribute("aria-label") || el.tagName).trim()),
    scroll: s ? { overflowY: getComputedStyle(s).overflowY, top: s.scrollTop, scrollHeight: s.scrollHeight, clientHeight: s.clientHeight, active: s.classList.contains("scrollbar-active") } : null,
    maxHeight: getComputedStyle(p).maxHeight,
  };
});
const insideViewport = (pop, margin = 8) => pop.rect.left >= margin - 0.5 && pop.rect.top >= margin - 0.5 && pop.rect.right <= pop.vw - margin + 0.5 && pop.rect.bottom <= pop.vh - margin + 0.5;
const POLICY = "评分仅为观测参考：不提供按分覆盖／采纳／删除／验收操作；来源与评分存平台台账，需求文档不含机器字段。";
const results = { task: "CR-221 FEAT-003 需求树评分标记位置、文档去评分与点击悬浮详情：真实组件隔离验证", generatedAt: new Date().toISOString(), kind: "组件隔离验证（合成 IPC 数据、真实前端组件与真实 CSS；非真实 Tauri/数据库/用户验收）", checks: [], pageErrors: [], screenshots: [], designCompare: null };

try {
  /* ================= 一、1440×900 浅色：需求树位置与标记七态 ================= */
  await fresh(1440, 900, "ok");
  await page.waitForSelector(".req-tree-row .req-score-mark", { timeout: 8000 });
  const t0 = await treeMarks();
  const g0 = await treeGeometry();
  check("SC-CR221-01 需求树 28 行（Vision/Epic/25 Feature/Story）且编号保留", t0.count === 28 && !t0.f101.missing && !t0.epic.missing && !t0.story.missing, JSON.stringify({ count: t0.count }));
  check("SC-CR221-01 FEAT-101 标题行只显示「Feature 利息计算」，不含评分标记（markInOpen=false，markInSub=true）", g0.f101.titleText === "Feature 利息计算" && g0.f101.codeText === "FEAT-101" && g0.f101.markInOpen === false && g0.f101.markInSub === true && g0.f101.hasMain, JSON.stringify(g0.f101));
  check("SC-CR221-01 FEAT-101 评分标记在标题下方第二行（mark.top ≥ title.bottom + 1），与编码同一行基线（|Δcy| ≤ 1.5px）且紧邻编码右侧 4–8px",
    g0.f101.mark.top >= g0.f101.title.bottom + 1 &&
    Math.abs(g0.f101.mark.cy - g0.f101.code.cy) <= 1.5 &&
    g0.f101.mark.left - g0.f101.code.right >= 4 && g0.f101.mark.left - g0.f101.code.right <= 8,
    JSON.stringify({ title: g0.f101.title, code: g0.f101.code, mark: g0.f101.mark, gap: g0.f101.mark.left - g0.f101.code.right, dy: Math.abs(g0.f101.mark.cy - g0.f101.code.cy) }));
  const sampled = [g0.f102, g0.f103, g0.f104, g0.f106, g0.epic, g0.story];
  const geomOk = sampled.every((x) => x && x.mark && x.mark.top >= x.title.bottom + 1 && Math.abs(x.mark.cy - x.code.cy) <= 1.5 && x.mark.left - x.code.right >= 4 && x.mark.left - x.code.right <= 8 && x.rowOverflow <= 1);
  check("SC-CR221-01 抽查 FEAT-102/103/104/106、EPIC-001、STORY-101：标记均在第二行编码右侧同一行，行无横向溢出", geomOk, JSON.stringify(sampled.map((x) => x && { id: x.codeText, gap: x.mark ? x.mark.left - x.code.right : null, dy: x.mark && x.code ? Math.abs(x.mark.cy - x.code.cy) : null, rowOverflow: x.rowOverflow })));
  check("SC-CR221-01 本地人工 FEAT-010、无来源 FEAT-200、Vision 不渲染标记；Epic／Story 按 AI 逆向台账渲染评分标记", t0.f010.hasMark === false && t0.vision.hasMark === false && t0.f200.hasMark === false && t0.epic.hasMark === true && t0.story.hasMark === true, JSON.stringify({ f010: t0.f010, epic: t0.epic, story: t0.story }));
  check("SC-CR221-01/02 FEAT-101 高分 86：score-high、文本「AI逆向 · 86」、aria 含 评分 86（高）", t0.f101.hasMark && /\bscore-high\b/.test(t0.f101.cls) && t0.f101.text === "AI逆向 · 86" && t0.f101.aria === "AI逆向来源 · 评分 86（高）", JSON.stringify(t0.f101));
  check("SC-CR221-01 EPIC-001 AI逆向评分 81：score-high、文本「AI逆向 · 81」、aria 含 评分 81（高）", t0.epic.hasMark && /\bscore-high\b/.test(t0.epic.cls) && t0.epic.text === "AI逆向 · 81" && t0.epic.aria === "AI逆向来源 · 评分 81（高）", JSON.stringify(t0.epic));
  check("SC-CR221-01 STORY-101 AI逆向评分 88：score-high、文本「AI逆向 · 88」、aria 含 评分 88（高）", t0.story.hasMark && /\bscore-high\b/.test(t0.story.cls) && t0.story.text === "AI逆向 · 88" && t0.story.aria === "AI逆向来源 · 评分 88（高）", JSON.stringify(t0.story));
  check("SC-CR221-01 EPIC-001/STORY-101 标记在标题下方第二行（markInOpen=false、markInSub=true），与编码同一行基线（|Δcy| ≤ 1.5px）且紧邻编码右侧 4–8px",
    [g0.epic, g0.story].every((x) => x && x.mark && x.mark.top >= x.title.bottom + 1 && Math.abs(x.mark.cy - x.code.cy) <= 1.5 && x.mark.left - x.code.right >= 4 && x.mark.left - x.code.right <= 8 && x.markInOpen === false && x.markInSub === true && x.rowOverflow <= 1),
    JSON.stringify([g0.epic, g0.story].map((x) => x && { id: x.codeText, gap: x.mark ? x.mark.left - x.code.right : null, dy: x.mark && x.code ? Math.abs(x.mark.cy - x.code.cy) : null, rowOverflow: x.rowOverflow, titleText: x.titleText, markInOpen: x.markInOpen, markInSub: x.markInSub })));
  check("SC-CR221-02 FEAT-102 中分 72：score-mid、aria 含（中）", t0.f102.hasMark && /\bscore-mid\b/.test(t0.f102.cls) && t0.f102.text === "AI逆向 · 72" && t0.f102.aria === "AI逆向来源 · 评分 72（中）", JSON.stringify(t0.f102));
  check("SC-CR221-02 FEAT-103 低分 47：score-low、aria 含（低）", t0.f103.hasMark && /\bscore-low\b/.test(t0.f103.cls) && t0.f103.text === "AI逆向 · 47" && t0.f103.aria === "AI逆向来源 · 评分 47（低）", JSON.stringify(t0.f103));
  check("SC-CR221-05 FEAT-104 未评分：中性灰、文本「AI逆向 · 未评分」、无数字、aria=未评分", t0.f104.hasMark && /\bscore-none\b/.test(t0.f104.cls) && t0.f104.text === "AI逆向 · 未评分" && !/\d/.test(t0.f104.text) && t0.f104.aria === "AI逆向来源 · 未评分", JSON.stringify(t0.f104));
  check("SC-CR221-05 FEAT-106 评分已过期：中性灰、文本「AI逆向 · 评分已过期」、不显示旧分 73、aria 含文档已修改", t0.f106.hasMark && /\bscore-none\b/.test(t0.f106.cls) && t0.f106.text === "AI逆向 · 评分已过期" && !/\d/.test(t0.f106.text) && t0.f106.aria === "AI逆向来源 · 评分已过期（文档已修改）", JSON.stringify(t0.f106));
  check("SC-CR221-01/04 标记为可聚焦按钮（button type=button、tabIndex>=0）；三层树胶囊高 18px、圆角 999、10px 字号、内边距 0 6px、内容间距 3px、圆点 5px、第二行最小高度 18px；aria-haspopup=dialog、aria-expanded=false、aria-controls=req-score-pop",
    t0.f101.tag === "BUTTON" && t0.f101.type === "button" && t0.f101.focusable && t0.f101.height === 18 && t0.f101.radius === "999px" && t0.f101.fontSize === "10px" && t0.f101.paddingLeft === "6px" && t0.f101.paddingRight === "6px" && t0.f101.gap === "3px" && t0.f101.dot && t0.f101.dot.width === "5px" && t0.f101.dot.height === "5px" && t0.f101.subMinHeight === "18px" && t0.epic.height === 18 && t0.story.height === 18 && t0.epic.fontSize === "10px" && t0.story.fontSize === "10px" && t0.f106.height === 18 && t0.f106.subMinHeight === "18px" && t0.f101.haspopup === "dialog" && t0.f101.expanded === "false" && t0.f101.controls === "req-score-pop",
    JSON.stringify(t0.f101));
  const colorInfo = await page.evaluate(() => {
    const probe = (name) => { const el = document.createElement("span"); el.style.color = "var(" + name + ")"; document.body.appendChild(el); const c = getComputedStyle(el).color; el.remove(); return c; };
    const mark = (fid) => {
      const row = [...document.querySelectorAll(".req-tree-row")].find((r) => (r.querySelector(".req-tree-code small")?.textContent || "").trim() === fid);
      const cs = getComputedStyle(row.querySelector(".req-score-mark"));
      return { bg: cs.backgroundColor, color: cs.color };
    };
    return { high: mark("FEAT-101"), mid: mark("FEAT-102"), low: mark("FEAT-103"), none: mark("FEAT-104"), tokens: { successSoft: probe("--success-soft"), success: probe("--success"), warningSoft: probe("--warning-soft"), warning: probe("--warning"), dangerSoft: probe("--danger-soft"), danger: probe("--danger") } };
  });
  check("SC-CR221-02 分档配色绑定主题语义令牌：高=success、中=warning、低=danger；未评分/已过期为中性灰",
    colorInfo.high.bg === colorInfo.tokens.successSoft && colorInfo.high.color === colorInfo.tokens.success &&
    colorInfo.mid.bg === colorInfo.tokens.warningSoft && colorInfo.mid.color === colorInfo.tokens.warning &&
    colorInfo.low.bg === colorInfo.tokens.dangerSoft && colorInfo.low.color === colorInfo.tokens.danger &&
    colorInfo.none.bg !== colorInfo.high.bg && colorInfo.none.bg !== colorInfo.mid.bg && colorInfo.none.bg !== colorInfo.low.bg,
    JSON.stringify(colorInfo));
  const ov0 = await overflowState();
  check("SC-CR221-01 1440×900 浅色无横向溢出（页面/工作区/需求树/行）", ov0.docOverflow <= 0 && ov0.wsOverflow <= 1 && ov0.treeOverflowX <= 1 && ov0.badRows.length === 0 && ov0.badRowsX === 0, JSON.stringify(ov0));
  await shot("01-tree-light-1440.png");

  /* ================= 二、文档阅读区不含评分内容 + 点击标记不切换文档 ================= */
  await clickRowOpen("FEAT-101");
  const d101doc = await docInfo();
  check("SC-CR221-02 文档模式阅读区不出现任何评分内容：无评分元素、无「评分／AI逆向／总分／评分详情」文本，保留标题与源正文",
    Boolean(d101doc) && d101doc.entityId === "FEAT-101" && d101doc.title.includes("FEAT-101") && d101doc.scoreEls === 0 && !d101doc.hasScoreWord && !d101doc.hasAiReverse && !d101doc.hasTotal && !d101doc.hasDetailWord && !d101doc.hasPopover && d101doc.hasBody && d101doc.text.includes("合成需求正文"),
    JSON.stringify(d101doc));
  const beforePopDoc = d101doc.text;
  await clickTreeMark("FEAT-101");
  const p101 = await popInfo();
  check("SC-CR221-03 点击 FEAT-101 评分标记：顶层 portal 显示只读评分详情（role=dialog/aria-label=评分详情），aria-expanded=true 且锚点 FEAT-101",
    p101.present && p101.parentIsBody && p101.portaled && p101.role === "dialog" && p101.ariaLabel === "评分详情" && p101.ariaModal === "false" && p101.expandedId === "FEAT-101" && p101.expandedCount === 1 && p101.popoverCount === 1 && p101.detailCount === 1,
    JSON.stringify({ present: p101.present, parentIsBody: p101.parentIsBody, portaled: p101.portaled, role: p101.role, expandedId: p101.expandedId, expandedCount: p101.expandedCount, popoverCount: p101.popoverCount }));
  check("SC-CR221-03 评分详情内容：总分 86、档位「高 · 0–100」、三项分项 90/86/80 与总分公式行 86",
    p101.num === "86" && p101.band === "高 · 0–100" && p101.dims.length === 4 &&
    p101.dims[0].name === "可证性" && p101.dims[0].val === "90" && p101.dims[0].src.includes("确定性 · 宿主") &&
    p101.dims[1].name === "覆盖" && p101.dims[1].val === "86" && p101.dims[1].src.includes("确定性 · 宿主") &&
    p101.dims[2].name === "语义质量" && p101.dims[2].val === "80" && p101.dims[2].src.includes("模型评估 · 参考") && p101.dims[2].src.includes("业务目标、内容完整性、边界清晰度") && !p101.dims[2].src.includes("能力完整性") &&
    p101.dims[3].name === "总分（合成）" && p101.dims[3].val === "86" && p101.dims[3].src.includes("round(0.4×可证性 + 0.3×覆盖 + 0.3×语义)"),
    JSON.stringify({ num: p101.num, band: p101.band, dims: p101.dims }));
  check("SC-CR221-03 评分详情包含来源、模型与提供方、提示词版本、评分时间、运行、文档版本、历史 2 条与固定声明",
    p101.subs.some((s) => s.includes("来源：AI 逆向（flowrun-a41c-0001 自动写入）")) &&
    p101.meta.includes("mimo-v2.5-pro（MiMo）") && p101.meta.includes("reverse-score-v1") && p101.meta.includes("2026-12-28 09:31") && p101.meta.includes("flowrun-a41c-0001") && p101.meta.includes("sha256:5c1d9f3a") &&
    p101.hist.length === 2 && p101.hist[0].includes("总分 86 · 当前") && p101.hist[1].includes("总分 74 · 非当前版本") && p101.policy === POLICY,
    JSON.stringify({ subs: p101.subs, meta: p101.meta, hist: p101.hist, policy: p101.policy }));
  check("SC-CR221-03 评分详情浮层不含任何按钮/输入等写操作入口", p101.buttons.length === 0, JSON.stringify(p101.buttons));
  const mark101Rect = await page.evaluate(() => { const m = document.querySelector('.req-tree-row.on .req-tree-code small')?.closest(".req-tree-row")?.querySelector(".req-score-mark")?.getBoundingClientRect() || document.querySelector('.req-score-mark[aria-expanded="true"]')?.getBoundingClientRect(); return m ? { left: m.left, top: m.top, bottom: m.bottom, right: m.right } : null; });
  check("SC-CR221-04 浮层在视口内（边距 ≥8px）、宽 ≤360px、未被裁切且位于最上层（elementFromPoint 命中浮层）",
    p101.rect.width <= 360.5 && insideViewport(p101) && p101.onTop && p101.maxHeight !== "none", JSON.stringify({ rect: p101.rect, vw: p101.vw, vh: p101.vh, onTop: p101.onTop, maxHeight: p101.maxHeight }));
  check("SC-CR221-04 浮层锚定在触发标记旁（下方空间足够时位于标记下方 6px 且左对齐标记左缘，或上方/夹取后仍与标记相邻）",
    Boolean(mark101Rect) && (
      (Math.abs(p101.rect.top - (mark101Rect.bottom + 6)) <= 1.5 && Math.abs(p101.rect.left - mark101Rect.left) <= 1.5) ||
      (Math.abs(p101.rect.bottom - (mark101Rect.top - 6)) <= 1.5 && Math.abs(p101.rect.left - mark101Rect.left) <= 1.5) ||
      (p101.rect.top >= 7.5 && p101.rect.bottom <= p101.vh - 7.5)
    ),
    JSON.stringify({ pop: p101.rect, mark: mark101Rect }));
  const afterPopDoc = await docInfo();
  check("SC-CR221-03 点击评分标记不打开/不切换文档：文档正文保持，且文档区仍无评分元素", afterPopDoc.entityId === "FEAT-101" && afterPopDoc.text === beforePopDoc && afterPopDoc.scoreEls === 0 && afterPopDoc.text === d101doc.text, JSON.stringify({ entity: afterPopDoc.entityId, scoreEls: afterPopDoc.scoreEls }));
  await shot("02-popover-high-light-1440.png");

  /* CR-221：Epic / Story 标记点击后展示只读评分详情，且不切换当前文档 */
  await clickTreeMark("EPIC-001");
  const pEpic = await popInfo();
  const docAfterEpic = await docInfo();
  check("SC-CR221-03 点击 EPIC-001 评分标记：单浮层展示 81 详情（高·0–100、分项 84/78/80、reverse-score-v2、历史 2 条、无写入口），文案已泛化（内容完整性/该条目文档），文档仍为 FEAT-101 且无评分元素",
    pEpic.present && pEpic.portaled && pEpic.expandedId === "EPIC-001" && pEpic.expandedCount === 1 && pEpic.popoverCount === 1 && pEpic.num === "81" && pEpic.band === "高 · 0–100" &&
    pEpic.dims.length === 4 && pEpic.dims[0].val === "84" && pEpic.dims[1].val === "78" && pEpic.dims[2].val === "80" && pEpic.dims[2].src.includes("业务目标、内容完整性、边界清晰度") && !pEpic.dims[2].src.includes("能力完整性") && pEpic.dims[3].val === "81" &&
    pEpic.meta.includes("mimo-v2.5-pro（MiMo）") && pEpic.meta.includes("reverse-score-v2") && pEpic.meta.includes("2026-12-28 09:31") && pEpic.meta.includes("flowrun-a41c-0001") && pEpic.meta.includes("sha256:e1a4c7d2") &&
    pEpic.hist.length === 2 && pEpic.hist[0].includes("总分 81 · 当前") && pEpic.hist[1].includes("总分 75 · 非当前版本") && pEpic.policy === POLICY && pEpic.buttons.length === 0 &&
    docAfterEpic.entityId === "FEAT-101" && docAfterEpic.text === beforePopDoc && docAfterEpic.scoreEls === 0,
    JSON.stringify({ num: pEpic.num, band: pEpic.band, dims: pEpic.dims, meta: pEpic.meta, hist: pEpic.hist, buttons: pEpic.buttons, doc: docAfterEpic?.entityId }));
  await shot("02b-popover-epic-light-1440.png");
  await clickTreeMark("STORY-101");
  const pStory = await popInfo();
  const docAfterStory = await docInfo();
  check("SC-CR221-03 点击 STORY-101 评分标记：同一浮层切换为 88 详情（高·0–100、分项 92/85/86、reverse-score-v2、历史 1 条、无写入口），文案泛化，文档仍为 FEAT-101 且无评分元素",
    pStory.present && pStory.portaled && pStory.expandedId === "STORY-101" && pStory.expandedCount === 1 && pStory.popoverCount === 1 && pStory.num === "88" && pStory.band === "高 · 0–100" &&
    pStory.dims.length === 4 && pStory.dims[0].val === "92" && pStory.dims[1].val === "85" && pStory.dims[2].val === "86" && pStory.dims[2].src.includes("业务目标、内容完整性、边界清晰度") && pStory.dims[3].val === "88" &&
    pStory.meta.includes("reverse-score-v2") && pStory.meta.includes("flowrun-a41c-0001") && pStory.meta.includes("sha256:s7b2e9c1") &&
    pStory.hist.length === 1 && pStory.hist[0].includes("总分 88 · 当前") && pStory.policy === POLICY && pStory.buttons.length === 0 &&
    docAfterStory.entityId === "FEAT-101" && docAfterStory.text === beforePopDoc && docAfterStory.scoreEls === 0,
    JSON.stringify({ num: pStory.num, band: pStory.band, dims: pStory.dims, meta: pStory.meta, hist: pStory.hist, buttons: pStory.buttons, doc: docAfterStory?.entityId }));
  await shot("02c-popover-story-light-1440.png");

  /* 切换标记（不切换文档） */
  await clickTreeMark("FEAT-103");
  const p103 = await popInfo();
  const afterSwitchDoc = await docInfo();
  check("SC-CR221-03 点击另一评分标记 FEAT-103：同一浮层切换为低分 47 详情并重新锚定，旧标记 aria-expanded=false，仅 1 个浮层，文档仍为 FEAT-101",
    p103.present && p103.expandedId === "FEAT-103" && p103.expandedCount === 1 && p103.popoverCount === 1 && p103.num === "47" && p103.band === "低 · 0–100" && afterSwitchDoc.entityId === "FEAT-101" && afterSwitchDoc.scoreEls === 0,
    JSON.stringify({ num: p103.num, band: p103.band, expandedId: p103.expandedId, doc: afterSwitchDoc.entityId }));
  await shot("03-popover-low-light-1440.png");
  await clickTreeMark("FEAT-103");
  const pClosed = await popInfo();
  check("SC-CR221-03 再次点击同一评分标记关闭浮层，aria-expanded 复位", pClosed.present === false && (await page.locator(".req-score-mark[aria-expanded='true']").count()) === 0, JSON.stringify({ present: pClosed.present }));

  /* 外点关闭 */
  await clickTreeMark("FEAT-102");
  const pBeforeOut = await popInfo();
  await page.locator(".req-reader h1").click();
  await sleep(160);
  const pAfterOut = await popInfo();
  check("SC-CR221-03 点击浮层外区域关闭评分详情浮层", pBeforeOut.present === true && pBeforeOut.expandedId === "FEAT-102" && pAfterOut.present === false, JSON.stringify({ before: pBeforeOut.expandedId, after: pAfterOut.present }));

  /* 键盘 Enter / Esc 回焦 / Space */
  await page.locator(`${await rowSelector("FEAT-102")} .req-score-mark`).focus();
  await page.keyboard.press("Enter");
  await sleep(200);
  const pKey = await popInfo();
  await page.keyboard.press("Escape");
  await sleep(160);
  const pKeyClosed = await popInfo();
  const focusBack = await page.evaluate(() => document.activeElement?.classList.contains("req-score-mark") && document.activeElement?.getAttribute("aria-label")?.includes("72"));
  check("SC-CR221-03 键盘 Enter 打开浮层；Esc 关闭并把焦点返回触发标记", pKey.present && pKey.expandedId === "FEAT-102" && pKeyClosed.present === false && focusBack, JSON.stringify({ open: pKey.expandedId, closed: pKeyClosed.present, focusBack }));
  await page.locator(`${await rowSelector("FEAT-104")} .req-score-mark`).focus();
  await page.keyboard.press("Space");
  await sleep(200);
  const pSpaceOpen = await popInfo();
  await page.keyboard.press("Space");
  await sleep(160);
  const pSpaceClosed = await popInfo();
  check("SC-CR221-03 键盘 Space 切换评分悬浮详情（打开后再按关闭）", pSpaceOpen.present === true && pSpaceOpen.expandedId === "FEAT-104" && pSpaceClosed.present === false, JSON.stringify({ open: pSpaceOpen.expandedId, closed: pSpaceClosed.present }));

  /* 未评分 / 已过期状态 */
  await clickTreeMark("FEAT-104");
  const p104 = await popInfo();
  check("SC-CR221-05 未评分（评分节点超时）：总分「—」、档位「未评分」、原因、无分项与元数据、历史 1 条、固定声明、无写操作",
    p104.num === "—" && p104.numMuted === true && p104.band === "未评分" && p104.subs.some((s) => s.includes("评分节点超时")) && p104.dims.length === 0 && p104.meta === "" && p104.hist.length === 1 && p104.hist[0].includes("未评分 · 评分节点超时") && p104.policy === POLICY && p104.buttons.length === 0,
    JSON.stringify({ num: p104.num, band: p104.band, subs: p104.subs, dims: p104.dims.length, meta: p104.meta, hist: p104.hist }));
  await shot("04-popover-unscored-light-1440.png");
  await clickTreeMark("FEAT-106");
  const p106 = await popInfo();
  check("SC-CR221-04 评分已过期：显示旧分 73 灰化与「评分已过期」、说明「评分后该条目文档被人工修改」并标注「不代表当前文档」、语义来源已泛化、历史含「评分后文档被人工修改」、无写操作",
    p106.num === "73" && p106.numMuted === true && p106.band === "评分已过期" && p106.subs.some((s) => s.includes("评分后该条目文档被人工修改")) && p106.subs.some((s) => s.includes("不代表当前文档")) && p106.hist.some((h) => h.includes("评分后文档被人工修改")) && p106.dims.length === 4 && p106.dims[2].src.includes("内容完整性") && !p106.dims[2].src.includes("能力完整性") && p106.policy === POLICY && p106.buttons.length === 0,
    JSON.stringify({ num: p106.num, band: p106.band, subs: p106.subs, hist: p106.hist }));
  await shot("05-popover-stale-light-1440.png");
  await page.keyboard.press("Escape");
  await sleep(120);

  /* 本地人工 / 无来源节点无标记且无评分块 */
  await clickRowOpen("FEAT-010");
  const dLocal = await docInfo();
  check("SC-CR221-05 本地人工 FEAT-010：需求树无标记、文档无评分内容", dLocal.entityId === "FEAT-010" && dLocal.scoreEls === 0 && !dLocal.hasScoreWord && t0.f010.hasMark === false, JSON.stringify({ entity: dLocal.entityId, scoreEls: dLocal.scoreEls }));

  /* 无按分写操作入口 */
  const writeScan = await page.evaluate(() => {
    const scope = document.body;
    const bad = [...scope.querySelectorAll("button, a, [role=button], input[type=button], input[type=submit]")]
      .filter((el) => {
        const aria = (el.getAttribute("aria-label") || "").trim();
        const label = aria || (el.textContent || "").replace(/\s+/g, " ").trim();
        if (/按分/.test(label)) return true;
        if (label.length > 12) return false;
        return /^(覆盖|采纳|删除|验收)/.test(label);
      }).map((el) => (el.getAttribute("aria-label") || el.textContent || "").trim());
    return { bad, calls: window.__db.calls.filter((c) => /reverse_requirement_score/.test(c)) };
  });
  check("SC-CR221-03 全页无「按分/采纳/删除/验收」操作入口；未调用任何评分写命令", writeScan.bad.length === 0 && writeScan.calls.every((c) => c === "reverse_requirement_scores_list"), JSON.stringify(writeScan));

  /* 折叠/展开保持 */
  await page.evaluate(() => {
    const row = [...document.querySelectorAll(".req-tree-row")].find((r) => (r.querySelector(".req-tree-code small")?.textContent || "").trim() === "EPIC-001");
    row.querySelector(".req-tree-caret").click();
  });
  await sleep(240);
  const collapsed = await page.evaluate(() => ({ rows: document.querySelectorAll(".req-tree-row").length, marks: document.querySelectorAll(".req-tree-row .req-score-mark").length }));
  await page.evaluate(() => {
    const row = [...document.querySelectorAll(".req-tree-row")].find((r) => (r.querySelector(".req-tree-code small")?.textContent || "").trim() === "EPIC-001");
    row.querySelector(".req-tree-caret").click();
  });
  await sleep(240);
  const expanded = await page.evaluate(() => ({ rows: document.querySelectorAll(".req-tree-row").length, marks: document.querySelectorAll(".req-tree-row .req-score-mark").length }));
  check("SC-CR221-01/04 折叠/展开既有交互保持：折叠 Epic 隐藏子级标记，Epic 行自身标记保留（1 个）；展开恢复（28 行/8 标记）", collapsed.rows < 28 && collapsed.marks === 1 && expanded.rows === 28 && expanded.marks === 8, JSON.stringify({ collapsed, expanded }));

  /* ================= 三、UI-SCROLL-001 动态：需求树 / 文档 / 浮层 ================= */
  await clickRowOpen("FEAT-101");
  await clickTreeMark("FEAT-101");
  await sleep(900);
  const scrollDyn = await page.evaluate(async () => {
    const wait = (ms) => new Promise((resolve) => setTimeout(resolve, ms));
    const tree = document.querySelector(".req-tree-scroll");
    const reader = document.querySelector(".req-reader");
    const pop = document.querySelector("#req-score-pop");
    const popScroll = pop?.querySelector(".req-score-popover-scroll");
    const treeOverflow = tree.scrollHeight > tree.clientHeight;
    const readerOverflow = reader.scrollHeight > reader.clientHeight;
    const popOverflow = Boolean(popScroll && popScroll.scrollHeight > popScroll.clientHeight);
    tree.scrollTop = 0; reader.scrollTop = 0;
    if (popScroll) popScroll.scrollTop = 0;
    await wait(840);
    const idle = { tree: tree.classList.contains("scrollbar-active"), reader: reader.classList.contains("scrollbar-active"), pop: Boolean(popScroll?.classList.contains("scrollbar-active")) };
    tree.scrollTop = 180;
    await wait(70);
    const treeScrolling = { tree: tree.classList.contains("scrollbar-active"), reader: reader.classList.contains("scrollbar-active"), pop: Boolean(popScroll?.classList.contains("scrollbar-active")) };
    tree.scrollTop = 240;
    await wait(70);
    const treeContinuing = tree.classList.contains("scrollbar-active");
    await wait(840);
    const treeStopped = { tree: tree.classList.contains("scrollbar-active"), reader: reader.classList.contains("scrollbar-active") };
    reader.scrollTop = 200;
    await wait(70);
    const readerScrolling = { tree: tree.classList.contains("scrollbar-active"), reader: reader.classList.contains("scrollbar-active") };
    await wait(840);
    const readerStopped = { tree: reader.classList.contains("scrollbar-active"), reader: reader.classList.contains("scrollbar-active") };
    return { treeOverflow, readerOverflow, popOverflow, idle, treeScrolling, treeContinuing, treeStopped, readerScrolling, readerStopped };
  });
  check("UI-SCROLL-001 需求树：初始隐藏、实际滚动显示、连续滚动保持、停止 700ms 后隐藏且不唤醒文档/浮层",
    scrollDyn.treeOverflow && scrollDyn.idle.tree === false && scrollDyn.treeScrolling.tree === true && scrollDyn.treeScrolling.reader === false && scrollDyn.treeScrolling.pop === false && scrollDyn.treeContinuing === true && scrollDyn.treeStopped.tree === false && scrollDyn.treeStopped.reader === false,
    JSON.stringify(scrollDyn));
  check("UI-SCROLL-001 文档阅读区：独立滚动显示、停止 700ms 后隐藏，不唤醒需求树", scrollDyn.readerOverflow && scrollDyn.idle.reader === false && scrollDyn.readerScrolling.reader === true && scrollDyn.readerScrolling.tree === false && scrollDyn.readerStopped.reader === false && scrollDyn.readerStopped.tree === false, JSON.stringify(scrollDyn));
  await page.evaluate(() => { const t = document.querySelector(".req-tree-scroll"); t.scrollTop = 120; });
  await sleep(80);
  await shot("06-scroll-active-tree-1440.png");

  /* 浮层内部滚动：真实 scrollTop、UI-SCROLL-001 700ms、不改树/文档滚动 */
  await page.evaluate(() => { const t = document.querySelector(".req-tree-scroll"); t.scrollTop = 0; const r = document.querySelector(".req-reader"); r.scrollTop = 0; });
  await sleep(120);
  const popScrollState = await page.evaluate(async () => {
    const wait = (ms) => new Promise((resolve) => setTimeout(resolve, ms));
    const pop = document.querySelector("#req-score-pop");
    const s = pop?.querySelector(".req-score-popover-scroll");
    const tree = document.querySelector(".req-tree-scroll");
    const reader = document.querySelector(".req-reader");
    if (!s) return { missing: true };
    const treeBefore = tree.scrollTop, readerBefore = reader.scrollTop;
    const idle = s.classList.contains("scrollbar-active");
    s.scrollTop = Math.min(140, s.scrollHeight - s.clientHeight);
    await wait(80);
    const active = s.classList.contains("scrollbar-active");
    const topAfterScroll = s.scrollTop;
    s.scrollTop = Math.min(220, s.scrollHeight - s.clientHeight);
    await wait(70);
    const continuing = s.classList.contains("scrollbar-active");
    await wait(840);
    const stopped = s.classList.contains("scrollbar-active");
    return { missing: false, overflowY: getComputedStyle(s).overflowY, scrollHeight: s.scrollHeight, clientHeight: s.clientHeight, overflow: s.scrollHeight > s.clientHeight, idle, active, topAfterScroll, continuing, stopped, treeBefore, readerBefore, treeAfter: tree.scrollTop, readerAfter: reader.scrollTop };
  });
  check("UI-SCROLL-001 评分浮层：内容超高时内部滚动（overflow-y:auto、scrollHeight>clientHeight、scrollTop 实际增加）；初始隐藏→滚动显示→连续滚动保持→停止 700ms 后隐藏；树/文档滚动不被改变",
    !popScrollState.missing && popScrollState.overflowY === "auto" && popScrollState.overflow && popScrollState.topAfterScroll > 0 && popScrollState.idle === false && popScrollState.active === true && popScrollState.continuing === true && popScrollState.stopped === false && popScrollState.treeBefore === popScrollState.treeAfter && popScrollState.readerBefore === popScrollState.readerAfter,
    JSON.stringify(popScrollState));
  await page.evaluate(() => { const s = document.querySelector("#req-score-pop .req-score-popover-scroll"); if (s) s.scrollTop = 120; });
  await sleep(80);
  await shot("07-scroll-active-popover-1440.png");
  await page.keyboard.press("Escape");
  await sleep(120);

  /* ================= 四、导图模式：节点标记悬浮详情 + 右侧详情去评分 ================= */
  await page.evaluate(() => { [...document.querySelectorAll(".req-rail button")].find((b) => (b.getAttribute("aria-label") || "") === "思维导图")?.click(); });
  await page.waitForSelector(".req-map-node.feature", { timeout: 10000 });
  await sleep(700);
  const mapState = await page.evaluate(() => {
    const nodes = [...document.querySelectorAll(".req-map-node")];
    const info = (id) => {
      const n = nodes.find((x) => x.dataset.nodeId === id);
      if (!n) return { missing: true };
      const m = n.querySelector(".req-score-mark");
      const r = m?.getBoundingClientRect();
      const cs = m ? getComputedStyle(m) : null;
      const dotEl = m?.querySelector(".req-score-dot");
      const dcs = dotEl ? getComputedStyle(dotEl) : null;
      return { hasMark: Boolean(m), text: m?.innerText.replace(/\s+/g, " ").trim() || "", cls: m?.className || "", aria: m?.getAttribute("aria-label") || "", height: r ? Math.round(r.height) : 0, fontSize: cs?.fontSize || "", radius: cs?.borderRadius || "", gap: cs?.gap || "", paddingLeft: cs?.paddingLeft || "", paddingRight: cs?.paddingRight || "", marginRight: cs?.marginRight || "", dot: dcs ? { width: dcs.width, height: dcs.height } : null };
    };
    const rects = nodes.map((n) => ({ id: n.dataset.nodeId, r: n.getBoundingClientRect() }));
    const overlaps = [];
    for (let i = 0; i < rects.length; i += 1) for (let j = i + 1; j < rects.length; j += 1) {
      const a = rects[i].r, b = rects[j].r;
      if (a.left < b.right - 1 && a.right > b.left + 1 && a.top < b.bottom - 1 && a.bottom > b.top + 1) overlaps.push([rects[i].id, rects[j].id]);
    }
    return {
      nodeCount: nodes.length, featureCount: document.querySelectorAll(".req-map-node.feature").length, markCount: document.querySelectorAll(".req-map-node .req-score-mark").length,
      f101: info("FEAT-101"), f102: info("FEAT-102"), f103: info("FEAT-103"), f104: info("FEAT-104"), f106: info("FEAT-106"), f010: info("FEAT-010"), f200: info("FEAT-200"), epic: info("EPIC-001"), story: info("STORY-101"), overlaps,
    };
  });
  check("SC-CR221-02 导图 Epic/Feature/Story 节点显示 AI 逆向评分标记：Epic 81、Feature 86/72/47/未评分/已过期、Story 88；本地 FEAT-010、无来源 FEAT-200 无标记；导图共 8 个标记；节点几何无重叠",
    mapState.markCount === 8 && mapState.f101.hasMark && /\bscore-high\b/.test(mapState.f101.cls) && mapState.f101.text === "AI逆向 · 86" && /\bscore-mid\b/.test(mapState.f102.cls) && /\bscore-low\b/.test(mapState.f103.cls) && /\bscore-none\b/.test(mapState.f104.cls) && mapState.f104.text === "AI逆向 · 未评分" && mapState.f106.text === "AI逆向 · 评分已过期" && mapState.epic.hasMark && mapState.epic.text === "AI逆向 · 81" && /\bscore-high\b/.test(mapState.epic.cls) && mapState.story.hasMark && mapState.story.text === "AI逆向 · 88" && /\bscore-high\b/.test(mapState.story.cls) && !mapState.f010.hasMark && !mapState.f200.hasMark && mapState.overlaps.length === 0,
    JSON.stringify({ f101: mapState.f101, f010: mapState.f010, overlaps: mapState.overlaps.slice(0, 4) }));
  check("SC-CR221-02 导图三层紧凑胶囊尺寸：高 16px、圆角 999、9px 字号、内边距 0 5px、内容间距 2px、圆点 4px、右边距 2px；Epic/Story 同尺寸",
    mapState.f101.height === 16 && mapState.f101.radius === "999px" && mapState.f101.fontSize === "9px" && mapState.f101.paddingLeft === "5px" && mapState.f101.paddingRight === "5px" && mapState.f101.gap === "2px" && mapState.f101.marginRight === "2px" && mapState.f101.dot && mapState.f101.dot.width === "4px" && mapState.f101.dot.height === "4px" && mapState.epic.height === 16 && mapState.story.height === 16 && mapState.epic.fontSize === "9px" && mapState.story.fontSize === "9px",
    JSON.stringify({ f101: mapState.f101, epic: { height: mapState.epic.height, fontSize: mapState.epic.fontSize }, story: { height: mapState.story.height, fontSize: mapState.story.fontSize } }));

  await page.evaluate(() => document.querySelector('.req-map-node[data-node-id="FEAT-101"] .req-score-mark')?.click());
  await sleep(360);
  const mapP101 = await popInfo();
  const mapBeforeSelect = await page.evaluate(() => ({ detail: Boolean(document.querySelector(".req-map-detail")), selected: document.querySelector(".req-map-node.on")?.dataset.nodeId || "" }));
  check("SC-CR221-03 点击导图 FEAT-101 评分标记：悬浮显示 86 详情（顶层 portal），不打开/切换导图右侧详情与节点选中",
    mapP101.present && mapP101.portaled && mapP101.expandedId === "FEAT-101" && mapP101.num === "86" && mapP101.band === "高 · 0–100" && mapP101.policy === POLICY && mapBeforeSelect.detail === false && mapBeforeSelect.selected === "",
    JSON.stringify({ present: mapP101.present, expandedId: mapP101.expandedId, num: mapP101.num, band: mapP101.band, mapBeforeSelect }));
  check("SC-CR221-04 导图浮层位于视口内/宽≤360/未被裁切且在顶层", insideViewport(mapP101) && mapP101.rect.width <= 360.5 && mapP101.onTop, JSON.stringify({ rect: mapP101.rect, vw: mapP101.vw, vh: mapP101.vh, onTop: mapP101.onTop }));
  await shot("08-map-popover-high-1440.png");
  await page.keyboard.press("Escape");
  await sleep(140);

  /* CR-221：导图 Epic / Story 节点标记点击后同样只读悬浮详情，不选中节点/不打开右侧详情 */
  await page.evaluate(() => document.querySelector('.req-map-node[data-node-id="EPIC-001"] .req-score-mark')?.click());
  await sleep(320);
  const mapPEpic = await popInfo();
  const mapEpicState = await page.evaluate(() => ({ detail: Boolean(document.querySelector(".req-map-detail")), selected: document.querySelector(".req-map-node.on")?.dataset.nodeId || "" }));
  check("SC-CR221-02/03 点击导图 EPIC-001 评分标记：悬浮显示 81 详情（高·0–100、reverse-score-v2），不选中节点/不打开右侧详情",
    mapPEpic.present && mapPEpic.portaled && mapPEpic.expandedId === "EPIC-001" && mapPEpic.num === "81" && mapPEpic.band === "高 · 0–100" && mapPEpic.meta.includes("reverse-score-v2") && mapPEpic.policy === POLICY && mapEpicState.detail === false && mapEpicState.selected === "",
    JSON.stringify({ present: mapPEpic.present, expandedId: mapPEpic.expandedId, num: mapPEpic.num, band: mapPEpic.band, mapEpicState }));
  await shot("08b-map-popover-epic-1440.png");
  await page.keyboard.press("Escape");
  await sleep(140);
  await page.evaluate(() => document.querySelector('.req-map-node[data-node-id="STORY-101"] .req-score-mark')?.click());
  await sleep(320);
  const mapPStory = await popInfo();
  const mapStoryState = await page.evaluate(() => ({ detail: Boolean(document.querySelector(".req-map-detail")), selected: document.querySelector(".req-map-node.on")?.dataset.nodeId || "" }));
  check("SC-CR221-02/03 点击导图 STORY-101 评分标记：悬浮显示 88 详情（高·0–100、reverse-score-v2），不选中节点/不打开右侧详情",
    mapPStory.present && mapPStory.portaled && mapPStory.expandedId === "STORY-101" && mapPStory.num === "88" && mapPStory.band === "高 · 0–100" && mapPStory.meta.includes("reverse-score-v2") && mapPStory.policy === POLICY && mapStoryState.detail === false && mapStoryState.selected === "",
    JSON.stringify({ present: mapPStory.present, expandedId: mapPStory.expandedId, num: mapPStory.num, band: mapPStory.band, mapStoryState }));
  await shot("08c-map-popover-story-1440.png");
  await page.keyboard.press("Escape");
  await sleep(140);
  await page.keyboard.press("Escape");
  await sleep(140);

  /* 点击导图节点（非标记）：右侧详情无评分块 */
  await page.evaluate(() => document.querySelector('.req-map-node[data-node-id="FEAT-102"] .req-map-node-hit')?.click());
  await page.waitForSelector(".req-map-detail .req-map-doc-body", { timeout: 8000 });
  await sleep(360);
  const mapDetail102 = await page.evaluate(() => {
    const d = document.querySelector(".req-map-detail");
    return {
      title: d?.querySelector("h3")?.textContent?.trim() || "", text: d?.innerText.replace(/\s+/g, " ").trim() || "",
      scoreEls: d?.querySelectorAll(".req-score-detail,.req-score-mark,.req-score-local,.req-score-policy,.req-score-dims,.req-score-popover").length || 0,
      hasScoreWord: /评分/.test(d?.innerText || ""), hasBody: Boolean(d?.querySelector(".req-map-doc-body")), hasMeta: Boolean(d?.querySelector(".req-map-detail-meta")), hasEdit: [...(d?.querySelectorAll("footer button") || [])].some((b) => /编辑/.test(b.textContent || "")),
    };
  });
  check("SC-CR221-02 导图右侧文档详情面板（选中 FEAT-102）不出现评分块/评分内容；标题、正文、元数据与既有编辑入口保持", mapDetail102.title === "利息结算" && mapDetail102.scoreEls === 0 && mapDetail102.hasScoreWord === false && mapDetail102.hasBody && mapDetail102.hasMeta && mapDetail102.hasEdit, JSON.stringify(mapDetail102));

  await page.evaluate(() => document.querySelector('.req-map-node[data-node-id="FEAT-010"] .req-map-node-hit')?.click());
  await sleep(360);
  const mapDetail010 = await page.evaluate(() => {
    const d = document.querySelector(".req-map-detail");
    return { title: d?.querySelector("h3")?.textContent?.trim() || "", scoreEls: d?.querySelectorAll(".req-score-detail,.req-score-local,.req-score-mark,.req-score-popover").length || 0, text: d?.innerText || "", markInNode: Boolean(document.querySelector('.req-map-node[data-node-id="FEAT-010"] .req-score-mark')) };
  });
  check("SC-CR221-02/05 导图选中本地 FEAT-010：右侧详情无评分块/本地人工评分说明，节点无标记", mapDetail010.title === "手工台账导入" && mapDetail010.scoreEls === 0 && !/评分详情|本地人工创建 · 无来源台账记录|评分仅为观测参考/.test(mapDetail010.text) && mapDetail010.markInNode === false, JSON.stringify({ title: mapDetail010.title, scoreEls: mapDetail010.scoreEls, markInNode: mapDetail010.markInNode }));

  /* 导图浮层+缩放重定位 */
  await page.evaluate(() => document.querySelector('.req-map-node[data-node-id="FEAT-103"] .req-score-mark')?.click());
  await sleep(300);
  const mapZoomBefore = await popInfo();
  const markBefore = await page.evaluate(() => { const r = document.querySelector('.req-map-node[data-node-id="FEAT-103"] .req-score-mark').getBoundingClientRect(); return { left: r.left, top: r.top, bottom: r.bottom }; });
  await page.evaluate(() => [...document.querySelectorAll(".req-map-controls button")].find((b) => b.textContent?.trim() === "+")?.click());
  await sleep(320);
  const mapZoomAfter = await popInfo();
  const markAfter = await page.evaluate(() => { const r = document.querySelector('.req-map-node[data-node-id="FEAT-103"] .req-score-mark').getBoundingClientRect(); return { left: r.left, top: r.top, bottom: r.bottom }; });
  check("SC-CR221-04 导图缩放后浮层仍锚定标记且完整位于视口内（位置随标记变化重算）",
    mapZoomBefore.present && mapZoomAfter.present && mapZoomAfter.expandedId === "FEAT-103" && mapZoomAfter.num === "47" && insideViewport(mapZoomAfter) && mapZoomAfter.onTop &&
    (Math.abs(markAfter.left - markBefore.left) > 0.5 || Math.abs(markAfter.top - markBefore.top) > 0.5) &&
    (Math.abs(mapZoomAfter.rect.left - markAfter.left) <= 1.5 || mapZoomAfter.rect.top >= 7.5),
    JSON.stringify({ before: mapZoomBefore.rect, after: mapZoomAfter.rect, markBefore, markAfter }));
  await page.keyboard.press("Escape");
  await sleep(120);

  /* ================= 五、深色主题 ================= */
  await page.evaluate(() => { document.documentElement.dataset.theme = "dark"; });
  await sleep(300);
  await page.evaluate(() => document.querySelector('.req-map-node[data-node-id="FEAT-101"] .req-score-mark')?.click());
  await sleep(300);
  const darkInfo = await page.evaluate(() => {
    const probe = (name) => { const el = document.createElement("span"); el.style.color = "var(" + name + ")"; document.body.appendChild(el); const c = getComputedStyle(el).color; el.remove(); return c; };
    const mark = document.querySelector('.req-map-node[data-node-id="FEAT-101"] .req-score-mark');
    const pop = document.getElementById("req-score-pop");
    const cs = mark ? getComputedStyle(mark) : null;
    return { dark: document.documentElement.dataset.theme === "dark", bg: cs?.backgroundColor || "", color: cs?.color || "", successSoft: probe("--success-soft"), success: probe("--success"), mark: Boolean(mark), popBg: pop ? getComputedStyle(pop).backgroundColor : "", paper: probe("--paper"), popPresent: Boolean(pop), popText: pop?.innerText || "" };
  });
  check("SC-CR221-05 深色主题：高分标记绑定深色 success 令牌；浮层使用主题 paper 背景且 86 详情完整（含泛化后的语义来源）", darkInfo.dark && darkInfo.mark && darkInfo.bg === darkInfo.successSoft && darkInfo.color === darkInfo.success && darkInfo.popPresent && darkInfo.popBg === darkInfo.paper && darkInfo.popText.includes("86") && darkInfo.popText.includes("内容完整性") && darkInfo.popText.includes(POLICY), JSON.stringify({ ...darkInfo, popText: darkInfo.popText.slice(0, 80) }));
  const darkOverflow = await page.evaluate(() => {
    const ws = document.querySelector(".req-workspace");
    return { doc: document.documentElement.scrollWidth - document.documentElement.clientWidth, ws: ws ? ws.scrollWidth - ws.clientWidth : null };
  });
  check("SC-CR221-05 深色主题无横向溢出", darkOverflow.doc <= 0 && darkOverflow.ws <= 1, JSON.stringify(darkOverflow));
  await shot("09-map-popover-dark-1440.png");
  await page.evaluate(() => { document.documentElement.dataset.theme = "light"; });
  await page.evaluate(() => { [...document.querySelectorAll(".req-rail button")].find((b) => (b.getAttribute("aria-label") || "") === "需求文档")?.click(); });
  await sleep(420);

  /* ================= 六、视口矩阵 1100×700 / 390×844 ================= */
  await fresh(1100, 700, "ok");
  await page.waitForSelector(".req-tree-row .req-score-mark", { timeout: 8000 });
  const ov1100 = await overflowState();
  const g1100 = await treeGeometry();
  check("SC-CR221-04 1100×700：需求树可见、8 个标记（Epic／6 Feature／Story）、无横向溢出、FEAT-106 长标记仍在编码右侧同一行且不出行",
    ov1100.treeVisible && ov1100.marks === 8 && ov1100.docOverflow <= 0 && ov1100.wsOverflow <= 1 && ov1100.treeOverflowX <= 1 && ov1100.badRows.length === 0 && ov1100.badRowsX === 0 &&
    g1100.f106.mark.top >= g1100.f106.title.bottom + 1 && Math.abs(g1100.f106.mark.cy - g1100.f106.code.cy) <= 1.5 && g1100.f106.mark.left - g1100.f106.code.right >= 4 && g1100.f106.mark.left - g1100.f106.code.right <= 8,
    JSON.stringify({ ov1100, f106: g1100.f106 }));
  await clickTreeMark("FEAT-101");
  const p1100 = await popInfo();
  check("SC-CR221-04 1100×700：点击评分浮层位于视口内、宽 ≤360px、未被裁切且位于顶层", p1100.present && p1100.rect.width <= 360.5 && insideViewport(p1100) && p1100.onTop, JSON.stringify({ rect: p1100.rect, vw: p1100.vw, vh: p1100.vh, onTop: p1100.onTop }));
  await shot("10-popover-1100.png");
  await page.keyboard.press("Escape");
  await sleep(120);
  await shot("11-tree-1100.png");

  await fresh(390, 844, "ok");
  await sleep(320);
  const ov390Initial = await overflowState();
  check("SC-CR221-04 390×844 初始：无横向溢出（需求树按既有响应式规则收起）", ov390Initial.docOverflow <= 0 && ov390Initial.wsOverflow <= 1, JSON.stringify(ov390Initial));
  const treeRestore = await page.evaluate(() => {
    const btn = [...document.querySelectorAll("button")].find((b) => (b.getAttribute("aria-label") || "") === "显示需求树");
    if (!btn) return false;
    btn.click();
    return true;
  });
  await sleep(460);
  const ov390Tree = await overflowState();
  const marks390 = await treeMarks();
  const g390 = await treeGeometry();
  check("SC-CR221-04 390×844 展开需求树（既有浮层）：8 个标记（Epic/6 Feature/Story）、标记在编码旁第二行、行不溢出、无横向溢出",
    treeRestore && ov390Tree.treeVisible && ov390Tree.marks === 8 && ov390Tree.docOverflow <= 0 && ov390Tree.wsOverflow <= 1 && ov390Tree.badRows.length === 0 && ov390Tree.badRowsX === 0 && marks390.f101.text === "AI逆向 · 86" && g390.f101.mark.top >= g390.f101.title.bottom + 1 && Math.abs(g390.f101.mark.cy - g390.f101.code.cy) <= 1.5,
    JSON.stringify({ treeRestore, ov390Tree, f101: marks390.f101 }));
  await clickTreeMark("FEAT-101");
  const p390 = await popInfo();
  check("SC-CR221-04 390×844：评分浮层夹取在视口内（边距 ≥8px）、宽 ≤360、顶层可见，不产生横向溢出",
    p390.present && p390.rect.width <= 360.5 && insideViewport(p390) && p390.onTop && await page.evaluate(() => document.documentElement.scrollWidth - document.documentElement.clientWidth === 0),
    JSON.stringify({ rect: p390.rect, vw: p390.vw, vh: p390.vh, onTop: p390.onTop }));
  await shot("12-popover-390.png");
  await page.keyboard.press("Escape");
  await sleep(120);
  await shot("13-tree-390.png");

  /* ================= 七、降级：空台账 / 查询失败 / 扫描失败 ================= */
  await fresh(1440, 900, "empty");
  const emptyState = await overflowState();
  const emptyMarks = await treeMarks();
  check("SC-CR221-05 空台账：需求树 28 行正常展示、无任何标记（Epic/Story 也不显示）、不阻塞树加载", emptyState.marks === 0 && emptyMarks.count === 28 && !emptyMarks.f101.missing && emptyMarks.f010.hasMark === false && emptyMarks.epic.hasMark === false && emptyMarks.story.hasMark === false, JSON.stringify({ emptyState, count: emptyMarks.count, epic: emptyMarks.epic.hasMark, story: emptyMarks.story.hasMark }));
  await clickRowOpen("FEAT-101");
  const emptyDoc = await docInfo();
  check("SC-CR221-05 空台账文档仍正常展示且无评分内容", emptyDoc.entityId === "FEAT-101" && emptyDoc.scoreEls === 0 && !emptyDoc.hasScoreWord, JSON.stringify({ entity: emptyDoc.entityId, scoreEls: emptyDoc.scoreEls }));
  await page.evaluate(() => { [...document.querySelectorAll(".req-rail button")].find((b) => (b.getAttribute("aria-label") || "") === "思维导图")?.click(); });
  await page.waitForSelector(".req-map-node.feature", { timeout: 10000 });
  await sleep(420);
  check("SC-CR221-05 空台账导图仍正常渲染 Feature 节点（无标记）", await page.evaluate(() => document.querySelectorAll(".req-map-node.feature").length === 25 && document.querySelectorAll(".req-map-node .req-score-mark").length === 0), "");
  await shot("14-degrade-empty-1440.png");

  await fresh(1440, 900, "error");
  const errState = await overflowState();
  const errMarks = await treeMarks();
  const errCalls = await page.evaluate(() => window.__db.calls.filter((c) => c === "reverse_requirement_scores_list").length);
  check("SC-CR221-05 查询失败：需求树 28 行正常展示、无标记、无未捕获错误、不阻塞树加载", errState.marks === 0 && errMarks.count === 28 && !errMarks.f101.missing && errCalls >= 1, JSON.stringify({ errState, count: errMarks.count, errCalls }));
  await shot("15-degrade-error-1440.png");

  await fresh(1440, 900, "scan_failed");
  await sleep(420);
  const scanMarks = await treeMarks();
  check("SC-CR221-05 扫描失败（hashScanState=scan_failed）：旧分不当作当前分，Epic/Feature 标记均降级为「AI逆向 · 未评分」", scanMarks.f101.hasMark && /\bscore-none\b/.test(scanMarks.f101.cls) && scanMarks.f101.text === "AI逆向 · 未评分" && !/\d/.test(scanMarks.f101.text) && scanMarks.epic.hasMark && /\bscore-none\b/.test(scanMarks.epic.cls) && scanMarks.epic.text === "AI逆向 · 未评分", JSON.stringify({ f101: scanMarks.f101, epic: scanMarks.epic }));
  await clickTreeMark("FEAT-101");
  const dScan = await popInfo();
  check("SC-CR221-05 扫描失败浮层：档位「未评分」、说明当前文档版本核验不可用（泛化文案「需求源扫描失败」）、不把旧分当当前分、保留固定声明",
    dScan.present && dScan.band === "未评分" && dScan.subs.some((s) => s.includes("当前文档版本核验不可用")) && dScan.subs.some((s) => s.includes("需求源扫描失败")) && dScan.note.includes("不把旧分当作当前版本分数") && dScan.policy === POLICY,
    JSON.stringify({ band: dScan.band, subs: dScan.subs, note: dScan.note }));
  await shot("16-degrade-scan-failed-1440.png");

  /* ================= 八、与 UI-CR221-v1（含 UI-CR218 尺寸）设计稿同条件对照 ================= */
  const designUrl = "file:///" + path.resolve("docs/UI/requirement-score-cr221/index.html").replace(/\\/g, "/");
  const designPage = await browser.newPage({ viewport: { width: 1440, height: 900 }, deviceScaleFactor: 2 });
  const designErrors = [];
  designPage.on("pageerror", (error) => designErrors.push(String(error)));
  await designPage.goto(designUrl, { waitUntil: "load" });
  await designPage.waitForSelector('.tree-row[data-id="FEAT-101"] .mark', { timeout: 8000 });
  await designPage.waitForTimeout(280);
  await designPage.screenshot({ path: path.join(shotDir, "design-ref-01-overview-light-1440.png") });
  const designGeom = await designPage.evaluate(() => {
    const r = (el) => { const b = el.getBoundingClientRect(); return { left: b.left, right: b.right, top: b.top, bottom: b.bottom, height: b.height, width: b.width, cy: b.top + b.height / 2 }; };
    const row = document.querySelector('.tree-row[data-id="FEAT-101"]');
    const mark = row.querySelector(".mark");
    const code = row.querySelector(".tree-code");
    const title = row.querySelector(".tree-open");
    const cs = getComputedStyle(mark);
    const read = (id) => {
      const row = document.querySelector('.tree-row[data-id="' + id + '"]');
      const mark = row.querySelector(".mark");
      const code = row.querySelector(".tree-code");
      const title = row.querySelector(".tree-open");
      const cs = getComputedStyle(mark);
      const dotEl = mark.querySelector(".dot");
      const dcs = dotEl ? getComputedStyle(dotEl) : null;
      const sub = row.querySelector(".tree-sub");
      return { mark: r(mark), code: r(code), title: r(title), radius: cs.borderRadius, fontSize: cs.fontSize, paddingLeft: cs.paddingLeft, paddingRight: cs.paddingRight, gap: cs.gap, height: cs.height, dot: dcs ? { width: dcs.width, height: dcs.height } : null, subMinHeight: sub ? getComputedStyle(sub).minHeight : "", text: mark.innerText.replace(/\s+/g, " ").trim(), aria: mark.getAttribute("aria-label") || "" };
    };
    return { feat: read("FEAT-101"), epic: read("EPIC-001"), story: read("STORY-101") };
  });
  await designPage.evaluate(() => document.querySelector('.tree-row[data-id="FEAT-101"] .mark')?.click());
  await designPage.waitForTimeout(220);
  await designPage.screenshot({ path: path.join(shotDir, "design-ref-02-popover-high-light-1440.png") });
  const readDesignDetail = () => designPage.evaluate(() => {
    const p = document.getElementById("scorePop");
    const d = p.querySelector(".req-score-detail");
    return {
      num: d.querySelector(".req-score-total .num")?.textContent?.trim() || "",
      band: d.querySelector(".req-score-band")?.textContent?.trim() || "",
      dims: [...d.querySelectorAll(".req-score-dim")].map((el) => ({ name: el.querySelector(".name")?.textContent?.trim() || "", val: el.querySelector(".val")?.textContent?.trim() || "", src: el.querySelector(".src")?.textContent?.trim() || "" })),
      meta: d.querySelector(".req-score-meta")?.innerText.replace(/\s+/g, " ").trim() || "",
      hist: [...d.querySelectorAll(".req-score-hist li")].map((el) => el.innerText.replace(/\s+/g, " ").trim()),
      policy: d.querySelector(".req-score-policy")?.textContent?.trim() || "",
      docScoreWords: /评分|AI逆向|总分/.test(document.querySelector("#doc").innerText),
    };
  });
  const designDetail = await readDesignDetail();
  await designPage.evaluate(() => document.querySelector('.tree-row[data-id="EPIC-001"] .mark')?.click());
  await designPage.waitForTimeout(220);
  await designPage.screenshot({ path: path.join(shotDir, "design-ref-02b-popover-epic-1440.png") });
  const designDetailEpic = await readDesignDetail();
  await designPage.evaluate(() => document.querySelector('.tree-row[data-id="STORY-101"] .mark')?.click());
  await designPage.waitForTimeout(220);
  await designPage.screenshot({ path: path.join(shotDir, "design-ref-02c-popover-story-1440.png") });
  const designDetailStory = await readDesignDetail();
  await designPage.evaluate(() => document.querySelector('.tree-row[data-id="FEAT-101"] .mark')?.click());
  await designPage.waitForTimeout(160);
  const designMapGeom = await designPage.evaluate(() => {
    const marks = [...document.querySelectorAll(".map-node-sample .map-mark")];
    const read = (el) => {
      const cs = getComputedStyle(el);
      const dot = el.querySelector(".dot");
      const dcs = dot ? getComputedStyle(dot) : null;
      return { text: el.innerText.replace(/\s+/g, " ").trim(), aria: el.getAttribute("aria-label") || "", height: Math.round(el.getBoundingClientRect().height), radius: cs.borderRadius, fontSize: cs.fontSize, paddingLeft: cs.paddingLeft, paddingRight: cs.paddingRight, gap: cs.gap, marginRight: cs.marginRight, dot: dcs ? { width: dcs.width, height: dcs.height } : null };
    };
    return { count: marks.length, epic: read(marks[0]), feat: read(marks[1]), story: read(marks[2]) };
  });
  await designPage.evaluate(() => { document.body.classList.add("dark"); });
  await designPage.waitForTimeout(220);
  await designPage.screenshot({ path: path.join(shotDir, "design-ref-03-popover-dark-1440.png") });
  await designPage.setViewportSize({ width: 390, height: 844 });
  await designPage.evaluate(() => { document.body.classList.remove("dark"); });
  await designPage.waitForTimeout(260);
  await designPage.screenshot({ path: path.join(shotDir, "design-ref-04-390.png") });
  await designPage.close();

  await fresh(1440, 900, "ok");
  await page.waitForSelector(".req-tree-row .req-score-mark", { timeout: 8000 });
  const swMarks = await treeMarks();
  const swGeom = await treeGeometry();
  await clickTreeMark("FEAT-101");
  const swDetail = await popInfo();
  const swDoc = await docInfo();
  await shot("17-compare-software-1440.png");
  await clickTreeMark("EPIC-001");
  const swDetailEpic = await popInfo();
  await clickTreeMark("STORY-101");
  const swDetailStory = await popInfo();
  await page.keyboard.press("Escape");
  await sleep(120);

  const same = (a, b) => JSON.stringify(a) === JSON.stringify(b);
  const compareRows = [];
  const cmp = (name, design, software, equal, note = "") => compareRows.push({ name, design, software, equal: Boolean(equal), note });
  cmp("FEAT-101 标记位置关系（标记在标题下方/编码右侧）",
    { belowTitle: designGeom.feat.mark.top >= designGeom.feat.title.bottom + 1, gap: Math.round(designGeom.feat.mark.left - designGeom.feat.code.right), dy: Math.round(Math.abs(designGeom.feat.mark.cy - designGeom.feat.code.cy) * 10) / 10 },
    { belowTitle: swGeom.f101.mark.top >= swGeom.f101.title.bottom + 1, gap: Math.round(swGeom.f101.mark.left - swGeom.f101.code.right), dy: Math.round(Math.abs(swGeom.f101.mark.cy - swGeom.f101.code.cy) * 10) / 10 },
    designGeom.feat.mark.top >= designGeom.feat.title.bottom + 1 && swGeom.f101.mark.top >= swGeom.f101.title.bottom + 1 && Math.round(designGeom.feat.mark.left - designGeom.feat.code.right) === Math.round(swGeom.f101.mark.left - swGeom.f101.code.right) && Math.round(Math.abs(designGeom.feat.mark.cy - designGeom.feat.code.cy) * 10) === Math.round(Math.abs(swGeom.f101.mark.cy - swGeom.f101.code.cy) * 10));
  cmp("EPIC-001/STORY-101 标记位置关系（标题下方第二行编码右侧）",
    [designGeom.epic, designGeom.story].map((g) => ({ belowTitle: g.mark.top >= g.title.bottom + 1, gap: Math.round(g.mark.left - g.code.right), dy: Math.round(Math.abs(g.mark.cy - g.code.cy) * 10) / 10 })),
    [swGeom.epic, swGeom.story].map((g) => ({ belowTitle: g.mark.top >= g.title.bottom + 1, gap: Math.round(g.mark.left - g.code.right), dy: Math.round(Math.abs(g.mark.cy - g.code.cy) * 10) / 10 })),
    [designGeom.epic, designGeom.story].every((g) => g.mark.top >= g.title.bottom + 1) && [swGeom.epic, swGeom.story].every((g) => g.mark.top >= g.title.bottom + 1) &&
    same([designGeom.epic, designGeom.story].map((g) => [Math.round(g.mark.left - g.code.right), Math.round(Math.abs(g.mark.cy - g.code.cy) * 10) / 10]), [swGeom.epic, swGeom.story].map((g) => [Math.round(g.mark.left - g.code.right), Math.round(Math.abs(g.mark.cy - g.code.cy) * 10) / 10])));
  cmp("FEAT-101 标记文本", designGeom.feat.text, swMarks.f101.text, designGeom.feat.text === swMarks.f101.text);
  cmp("FEAT-101 标记 aria-label", designGeom.feat.aria, swMarks.f101.aria, designGeom.feat.aria === swMarks.f101.aria);
  cmp("EPIC-001/STORY-101 标记文本与 aria-label", [designGeom.epic.text, designGeom.epic.aria, designGeom.story.text, designGeom.story.aria], [swMarks.epic.text, swMarks.epic.aria, swMarks.story.text, swMarks.story.aria], same([designGeom.epic.text, designGeom.epic.aria, designGeom.story.text, designGeom.story.aria], [swMarks.epic.text, swMarks.epic.aria, swMarks.story.text, swMarks.story.aria]));
  const capsule = (g) => [Math.round(g.mark.height), g.radius, g.fontSize, g.paddingLeft, g.paddingRight, g.gap, g.dot?.width, g.dot?.height, g.subMinHeight];
  const swCap = (m) => [m.height, m.radius, m.fontSize, m.paddingLeft, m.paddingRight, m.gap, m.dot?.width, m.dot?.height, m.subMinHeight];
  cmp("FEAT-101 胶囊尺寸（高/圆角/字号/内边距/间距/圆点/第二行最小高度）", capsule(designGeom.feat), swCap(swMarks.f101), same(capsule(designGeom.feat), swCap(swMarks.f101)));
  cmp("EPIC-001/STORY-101 胶囊尺寸（高/圆角/字号/内边距/间距/圆点/第二行最小高度）", [designGeom.epic, designGeom.story].map(capsule), [swMarks.epic, swMarks.story].map(swCap), same([designGeom.epic, designGeom.story].map(capsule), [swMarks.epic, swMarks.story].map(swCap)));
  cmp("FEAT-101 详情总分", designDetail.num, swDetail.num, designDetail.num === swDetail.num);
  cmp("FEAT-101 详情档位", designDetail.band, swDetail.band, designDetail.band === swDetail.band);
  cmp("FEAT-101 详情分项（名称/分值/来源）", designDetail.dims, swDetail.dims, same(designDetail.dims, swDetail.dims));
  cmp("FEAT-101 详情固定声明", designDetail.policy, swDetail.policy, designDetail.policy === swDetail.policy);
  cmp("FEAT-101 详情历史条数", designDetail.hist.length, swDetail.hist.length, designDetail.hist.length === swDetail.hist.length);
  cmp("EPIC-001 详情总分/档位", [designDetailEpic.num, designDetailEpic.band], [swDetailEpic.num, swDetailEpic.band], designDetailEpic.num === swDetailEpic.num && designDetailEpic.band === swDetailEpic.band);
  cmp("EPIC-001 详情分项（名称/分值/来源）", designDetailEpic.dims, swDetailEpic.dims, same(designDetailEpic.dims, swDetailEpic.dims));
  cmp("EPIC-001 详情固定声明/历史条数", [designDetailEpic.policy, designDetailEpic.hist.length], [swDetailEpic.policy, swDetailEpic.hist.length], designDetailEpic.policy === swDetailEpic.policy && designDetailEpic.hist.length === swDetailEpic.hist.length);
  cmp("STORY-101 详情总分/档位", [designDetailStory.num, designDetailStory.band], [swDetailStory.num, swDetailStory.band], designDetailStory.num === swDetailStory.num && designDetailStory.band === swDetailStory.band);
  cmp("STORY-101 详情分项（名称/分值/来源）", designDetailStory.dims, swDetailStory.dims, same(designDetailStory.dims, swDetailStory.dims));
  cmp("STORY-101 详情固定声明/历史条数", [designDetailStory.policy, designDetailStory.hist.length], [swDetailStory.policy, swDetailStory.hist.length], designDetailStory.policy === swDetailStory.policy && designDetailStory.hist.length === swDetailStory.hist.length);
  cmp("三层详情提示词版本（Feature=v1 保留、Epic/Story=v2）", [designDetail.meta, designDetailEpic.meta, designDetailStory.meta].map((m) => (m.match(/reverse-score-v\d/) || [""])[0]), [swDetail.meta, swDetailEpic.meta, swDetailStory.meta].map((m) => (m.match(/reverse-score-v\d/) || [""])[0]), same([designDetail.meta, designDetailEpic.meta, designDetailStory.meta].map((m) => (m.match(/reverse-score-v\d/) || [""])[0]), [swDetail.meta, swDetailEpic.meta, swDetailStory.meta].map((m) => (m.match(/reverse-score-v\d/) || [""])[0])));
  cmp("文档无评分内容", designDetail.docScoreWords === false, swDoc.hasScoreWord === false && swDoc.scoreEls === 0, designDetail.docScoreWords === false && swDoc.hasScoreWord === false && swDoc.scoreEls === 0);
  cmp("布局载体", "设计稿独立示意：需求树 + 文档阅读区；浮层 portal 到 body", "真实需求工作区：需求树 + 文档阅读区；浮层 createPortal 到 body", true);
  const mapCapsule = (m) => [m.height, m.radius, m.fontSize, m.paddingLeft, m.paddingRight, m.gap, m.marginRight, m.dot?.width, m.dot?.height];
  cmp("导图三层紧凑标记尺寸（高/圆角/字号/内边距/间距/右边距/圆点）",
    [designMapGeom.epic, designMapGeom.feat, designMapGeom.story].map(mapCapsule),
    [mapState.epic, mapState.f101, mapState.story].map(mapCapsule),
    same([designMapGeom.epic, designMapGeom.feat, designMapGeom.story].map(mapCapsule), [mapState.epic, mapState.f101, mapState.story].map(mapCapsule)));
  cmp("导图三层标记文本与 aria-label",
    [designMapGeom.epic.text, designMapGeom.epic.aria, designMapGeom.feat.text, designMapGeom.feat.aria, designMapGeom.story.text, designMapGeom.story.aria],
    [mapState.epic.text, mapState.epic.aria, mapState.f101.text, mapState.f101.aria, mapState.story.text, mapState.story.aria],
    same([designMapGeom.epic.text, designMapGeom.epic.aria, designMapGeom.feat.text, designMapGeom.feat.aria, designMapGeom.story.text, designMapGeom.story.aria], [mapState.epic.text, mapState.epic.aria, mapState.f101.text, mapState.f101.aria, mapState.story.text, mapState.story.aria]));
  const structuralEqual = compareRows.filter((r) => r.equal).length;
  const compareFailed = compareRows.filter((r) => !r.equal && !r.note);
  results.designCompare = { designSource: "docs/UI/requirement-score-cr221/index.html (UI-CR221-v1，含 UI-CR218-v1 尺寸)", viewport: "1440×900 浅色（另存深色/390 设计参考截图；导图尺寸取自设计覆盖区三实例）", structuralEqual, total: compareRows.length, rows: compareRows, differences: compareRows.filter((r) => !r.equal).map((r) => ({ name: r.name, design: r.design, software: r.software, note: r.note })), designErrors };
  check("SC-CR221-01～04 与设计稿同条件对照：三层标记位置/文本/aria/胶囊与导图尺寸/详情总分/档位/分项/固定声明/历史条数/提示词版本/文档无评分结构一致", compareFailed.length === 0, JSON.stringify(compareFailed));
  check("设计稿对照过程无页面错误", designErrors.length === 0, JSON.stringify(designErrors));

  /* ================= 九、页面错误与静态写入口检查 ================= */
  check("全部场景 0 未捕获页面错误 / console.error", pageErrors.length === 0, pageErrors.join(" | "));
  const sourceFiles = ["src/modules/projects/RequirementsReading.tsx", "src/modules/projects/RequirementMindmapPane.tsx", "src/modules/projects/reverseScore.ts", "src/modules/projects/ReverseScoreView.tsx", "src/api/index.ts"];
  const writeHits = sourceFiles.filter((file) => /reverse_requirement_score_upsert/.test(fs.readFileSync(path.join(root, file), "utf8")));
  check("前端源码无评分写命令调用（reverse_requirement_score_upsert 0 处）", writeHits.length === 0, JSON.stringify(writeHits));
  const reqSrc = fs.readFileSync(path.join(root, "src/modules/projects/RequirementsReading.tsx"), "utf8");
  const mapSrc = fs.readFileSync(path.join(root, "src/modules/projects/RequirementMindmapPane.tsx"), "utf8");
  check("文档/导图详情源码已移除内嵌评分块渲染（RequirementsReading 与 RequirementMindmapPane 不再渲染 ReverseScoreDetail/ReverseScoreLocalNote）", !/ReverseScoreDetail/.test(reqSrc) && !/ReverseScoreDetail|ReverseScoreLocalNote/.test(mapSrc) && /ReverseScorePopover/.test(reqSrc) && /ReverseScorePopover/.test(mapSrc), JSON.stringify({ reqHasDetail: /ReverseScoreDetail/.test(reqSrc), mapHasDetail: /ReverseScoreDetail|ReverseScoreLocalNote/.test(mapSrc) }));
  const apiText = fs.readFileSync(path.join(root, "src/api/index.ts"), "utf8");
  check("API 仅只读封装 reverseRequirementScoresList，无评分写命令", apiText.includes("reverseRequirementScoresList") && apiText.includes("reverse_requirement_scores_list") && !apiText.includes("reverse_requirement_score_upsert"), "");

  results.checks = checks;
  results.pageErrors = pageErrors;
  results.screenshots = fs.readdirSync(shotDir).filter((f) => f.endsWith(".png")).sort();
  results.passed = checks.filter((c) => c.ok).length;
  results.failed = checks.filter((c) => !c.ok).length;
  fs.writeFileSync(path.join(shotDir, "results.json"), JSON.stringify(results, null, 2) + "\n", "utf8");
  console.log("\nCR-221 软件隔离验证 " + results.passed + "/" + checks.length + " 通过，失败 " + results.failed + "；截图 " + results.screenshots.length + " 张");
  console.log("EVIDENCE " + shotDir);
  process.exitCode = results.failed ? 1 : 0;
} catch (error) {
  console.error("CR-221 软件隔离验证中断:", error);
  results.checks = checks;
  results.pageErrors = pageErrors;
  results.aborted = String(error && error.stack || error);
  fs.writeFileSync(path.join(shotDir, "results.json"), JSON.stringify(results, null, 2) + "\n", "utf8");
  process.exitCode = 2;
} finally {
  await browser.close();
  server.close();
}
