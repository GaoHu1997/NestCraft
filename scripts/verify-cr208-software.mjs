// CR-208 / FEAT-003 软件实现隔离验证：真实前端组件（RequirementsReading / RequirementMindmapPane /
// ReverseScoreView）+ 真实 CSS（tokens/base/workbench/icons/... + projects.css）+ 合成 IPC 数据。
// 覆盖：标记各态、点击/键盘查看详情与固定声明、无按分操作入口、空台账/查询失败/扫描失败降级、
// 浅/深主题、1440×900 / 1100×700 / 390×844 无横向溢出、UI-SCROLL-001 700ms 动态、与 UI-CR208-v1 设计稿同条件对照。
// 运行：node scripts/verify-cr208-software.mjs
// 说明：本脚本仅验证组件级行为与样式，不代表真实 Tauri/WebView2、真实数据库台账或用户验收。
import fs from "node:fs";
import path from "node:path";
import http from "node:http";
import { createRequire } from "node:module";
import { chromium } from "file:///C:/Users/gaohu/AppData/Local/npm-cache/_npx/e41f203b7505f1fb/node_modules/playwright/index.mjs";

const require = createRequire(import.meta.url);
const esbuild = require("esbuild");
const root = process.cwd();
const outDir = path.resolve("docs/tmp/cr208-software-build");
const shotDir = path.resolve("docs/Test/screenshots/cr208-software");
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
  name: "cr208-isolate",
  setup(build) {
    build.onResolve({ filter: /^@tauri-apps\/api\/(core|event|app|window)$/ }, (args) => ({ path: args.path, namespace: "cr208-tauri" }));
    build.onLoad({ filter: /.*/, namespace: "cr208-tauri" }, (args) => ({ contents: stubs[args.path], loader: "js", resolveDir: root }));
    build.onResolve({ filter: /\?url$/ }, (args) => ({ path: args.path, namespace: "cr208-url" }));
    build.onLoad({ filter: /.*/, namespace: "cr208-url" }, () => ({ contents: "export default '';", loader: "js" }));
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

const rootUri = "/demo/cr208";
const project: any = { id: "cr208-p", name: "资金收益核算", kind: "code", rootUri, icon: null, iconColor: null, createdAt: 1, updatedAt: 1, owner: "合成夹具", description: "CR-208 软件隔离验证合成项目", tags: [], storyTotal: 0, storyDone: 0, runningCount: 0 };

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
  `<!doctype html><html data-theme="light"><head><meta charset="utf-8"><title>CR-208 软件隔离验证</title><link rel="stylesheet" href="harness.css"><link rel="stylesheet" href="fixture.css"></head><body><div id="root"></div><script type="module" src="harness.js"></script></body></html>`, "utf8");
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
  window.__cr208 = { mode: qs.get("scoreMode") || "ok" };
  const iso = (y, m, d, h, mi) => new Date(y, m - 1, d, h, mi).toISOString();
  const t1 = iso(2026, 12, 28, 9, 31);
  const t0 = iso(2026, 12, 21, 15, 2);
  const tOld = iso(2026, 12, 22, 11, 9);
  const t5 = iso(2026, 12, 27, 18, 44);
  const bandOf = (score) => (score >= 80 ? "high" : score >= 60 ? "mid" : "low");
  const scored = (id, score, ev, cov, sem, current, reason, hash, run, at) => ({
    id, status: "scored", score, band: bandOf(score), evidenceScore: ev, coverageScore: cov, semanticsScore: sem,
    current, currentReason: reason, documentHash: hash, runId: run, nodeRunId: "score-1",
    scorerProvider: "MiMo", scorerModel: "mimo-v2.5-pro", promptVersion: "reverse-score-v1",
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
  window.__cr208Items = () => [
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
        const id = p.split("/").pop().replace(/\\.md$/i, "");
        const longBody = p.indexOf("FEAT-101") >= 0
          ? Array.from({ length: 36 }, (_, i) => "第 " + (i + 1) + " 段合成正文：利息按日计息、按季结息，边界与舍入规则可复核。").join("\\n\\n")
          : "";
        return "---\\nid: " + id + "\\n---\\n\\n# " + id + "\\n\\n合成需求正文，仅用于 CR-208 软件隔离验证。\\n\\n" + longBody;
      }
      case "fs_list_tree": return [];
      case "fs_list_dir": return [];
      case "reverse_requirement_scores_list": {
        if (window.__cr208.mode === "error") throw new Error("模拟评分台账读取失败");
        if (window.__cr208.mode === "empty") return { projectId: args.projectId, hashScanState: "ok", items: [] };
        if (window.__cr208.mode === "scan_failed") {
          const items = window.__cr208Items().map((it) => it.latest ? { ...it, latest: { ...it.latest, current: false, currentReason: "scan_failed" } } : it);
          return { projectId: args.projectId, hashScanState: "scan_failed", items };
        }
        return { projectId: args.projectId, hashScanState: "ok", items: window.__cr208Items() };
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
const shot = async (name, selector = null) => {
  await sleep(140);
  if (selector) await page.locator(selector).screenshot({ path: path.join(shotDir, name) });
  else await page.screenshot({ path: path.join(shotDir, name) });
};
const fresh = async (width = 1440, height = 900, scoreMode = "ok") => {
  await page.setViewportSize({ width, height });
  await page.goto(base + "?scoreMode=" + scoreMode, { waitUntil: "load" });
  await page.waitForSelector(".req-workspace", { timeout: 20000 });
  // 窄视口（390）按既有 pane 规则默认收起需求树，行仍挂载但不可见。
  await page.waitForSelector(".req-tree-row", { state: "attached", timeout: 20000 });
  await sleep(420);
};
const treeMarks = () => page.evaluate(() => {
  const rows = [...document.querySelectorAll(".req-tree-row")];
  const info = (id) => {
    const row = rows.find((r) => (r.querySelector(".req-tree-open small")?.textContent || "").trim() === id);
    if (!row) return { missing: true };
    const mark = row.querySelector(".req-score-mark");
    if (!mark) return { hasMark: false };
    const r = mark.getBoundingClientRect();
    const cs = getComputedStyle(mark);
    return {
      hasMark: true, tag: mark.tagName, type: mark.getAttribute("type"),
      text: mark.innerText.replace(/\s+/g, " ").trim(), aria: mark.getAttribute("aria-label") || "",
      cls: mark.className, state: mark.dataset.scoreState || "",
      height: Math.round(r.height), radius: cs.borderRadius, fontSize: cs.fontSize,
      bg: cs.backgroundColor, color: cs.color,
      focusable: mark.tabIndex >= 0 && !mark.disabled,
    };
  };
  return {
    count: rows.length,
    f101: info("FEAT-101"), f102: info("FEAT-102"), f103: info("FEAT-103"), f104: info("FEAT-104"),
    f105: info("FEAT-105"), f106: info("FEAT-106"), f010: info("FEAT-010"), f200: info("FEAT-200"),
    epic: info("EPIC-001"), story: info("STORY-101"), vision: info("VISION-001"),
  };
});
const overflowState = () => page.evaluate(() => {
  const ws = document.querySelector(".req-workspace");
  const tree = document.querySelector(".req-tree-scroll");
  const rows = [...document.querySelectorAll(".req-tree-row")];
  const badRows = rows.filter((r) => r.scrollWidth > r.clientWidth + 1)
    .map((r) => (r.querySelector(".req-tree-open small")?.textContent || r.innerText || "").trim().slice(0, 30));
  const badRowsX = rows.filter((r) => {
    const b = r.getBoundingClientRect();
    return b.right > window.innerWidth + 1 || b.left < -1;
  }).length;
  return {
    docOverflow: document.documentElement.scrollWidth - document.documentElement.clientWidth,
    wsOverflow: ws ? ws.scrollWidth - ws.clientWidth : null,
    treeOverflowX: tree ? tree.scrollWidth - tree.clientWidth : null,
    badRows, badRowsX,
    treeVisible: Boolean(tree && tree.getBoundingClientRect().width > 0 && tree.getBoundingClientRect().height > 0),
    marks: document.querySelectorAll(".req-tree-row .req-score-mark").length,
  };
});
const readDetail = (scope) => page.evaluate((sel) => {
  const rootEl = document.querySelector(sel);
  const d = rootEl && (rootEl.matches(".req-score-detail") ? rootEl : rootEl.querySelector(".req-score-detail"));
  if (!d) return null;
  return {
    text: d.innerText.replace(/\s+/g, " ").trim(),
    num: d.querySelector(".req-score-total .num")?.textContent?.trim() || "",
    band: d.querySelector(".req-score-band")?.textContent?.trim() || "",
    subs: [...d.querySelectorAll(".req-score-sub")].map((el) => el.textContent?.trim() || ""),
    dims: [...d.querySelectorAll(".req-score-dim")].map((el) => ({
      name: el.querySelector(".name")?.textContent?.trim() || "",
      val: el.querySelector(".val")?.textContent?.trim() || "",
      src: el.querySelector(".src")?.textContent?.trim() || "",
    })),
    meta: d.querySelector(".req-score-meta")?.innerText.replace(/\s+/g, " ").trim() || "",
    hist: [...d.querySelectorAll(".req-score-hist li")].map((el) => el.innerText.replace(/\s+/g, " ").trim()),
    policy: d.querySelector(".req-score-policy")?.textContent?.trim() || "",
    note: d.querySelector(".req-score-empty-note")?.textContent?.trim() || "",
    buttons: [...d.querySelectorAll("button, a, [role=button], input, select, textarea")].map((el) => (el.textContent || el.getAttribute("aria-label") || el.tagName).trim()),
  };
}, scope);
const clickTreeMark = async (id) => {
  const ok = await page.evaluate((fid) => {
    const row = [...document.querySelectorAll(".req-tree-row")].find((r) => (r.querySelector(".req-tree-open small")?.textContent || "").trim() === fid);
    const mark = row?.querySelector(".req-score-mark");
    if (!mark) return false;
    mark.click();
    return true;
  }, id);
  await sleep(420);
  return ok;
};
const POLICY = "评分仅为观测参考：不提供按分覆盖／采纳／删除／验收操作；来源与评分存平台台账，需求文档不含机器字段。";

const results = { task: "CR-208 FEAT-003 需求树逆向特性评分标记与详情：真实组件隔离验证", generatedAt: new Date().toISOString(), kind: "组件隔离验证（合成 IPC 数据、真实前端组件与真实 CSS；非真实 Tauri/数据库/用户验收）", checks: [], pageErrors: [], screenshots: [], designCompare: null };

try {
  /* ================= 一、1440×900 浅色：标记七态 ================= */
  await fresh(1440, 900, "ok");
  await page.waitForSelector(".req-tree-row .req-score-mark", { timeout: 8000 });
  const t0 = await treeMarks();
  check("SC-208-01 需求树 28 行（Vision/Epic/25 Feature/Story）且编号保留", t0.count === 28 && !t0.f101.missing && !t0.epic.missing && !t0.story.missing, JSON.stringify({ count: t0.count }));
  check("SC-208-01 FEAT-101 高分 86：score-high、文本「AI逆向 · 86」、aria 含 评分 86（高）", t0.f101.hasMark && /\bscore-high\b/.test(t0.f101.cls) && t0.f101.text === "AI逆向 · 86" && t0.f101.aria === "AI逆向来源 · 评分 86（高）", JSON.stringify(t0.f101));
  check("SC-208-02 FEAT-102 中分 72：score-mid、aria 含（中）", t0.f102.hasMark && /\bscore-mid\b/.test(t0.f102.cls) && t0.f102.text === "AI逆向 · 72" && t0.f102.aria === "AI逆向来源 · 评分 72（中）", JSON.stringify(t0.f102));
  check("SC-208-02 FEAT-103 低分 47：score-low、aria 含（低）", t0.f103.hasMark && /\bscore-low\b/.test(t0.f103.cls) && t0.f103.text === "AI逆向 · 47" && t0.f103.aria === "AI逆向来源 · 评分 47（低）", JSON.stringify(t0.f103));
  check("SC-208-03 FEAT-104 未评分：中性灰、文本「AI逆向 · 未评分」、无数字、aria=未评分", t0.f104.hasMark && /\bscore-none\b/.test(t0.f104.cls) && t0.f104.text === "AI逆向 · 未评分" && !/\d/.test(t0.f104.text) && t0.f104.aria === "AI逆向来源 · 未评分", JSON.stringify(t0.f104));
  check("SC-208-05 FEAT-106 评分已过期：中性灰、文本「AI逆向 · 评分已过期」、不显示旧分 73、aria 含文档已修改", t0.f106.hasMark && /\bscore-none\b/.test(t0.f106.cls) && t0.f106.text === "AI逆向 · 评分已过期" && !/\d/.test(t0.f106.text) && t0.f106.aria === "AI逆向来源 · 评分已过期（文档已修改）", JSON.stringify(t0.f106));
  check("SC-208-06 本地人工 FEAT-010 无任何标记；无来源台账但有评分的 FEAT-200 也不显示标记", t0.f010.hasMark === false && t0.f200.hasMark === false, JSON.stringify({ f010: t0.f010, f200: t0.f200 }));
  check("Epic／Story／Vision 不显示评分标记", t0.epic.hasMark === false && t0.story.hasMark === false && t0.vision.hasMark === false, JSON.stringify({ epic: t0.epic, story: t0.story, vision: t0.vision }));
  check("标记为可聚焦按钮（button type=button、tabIndex>=0），高 22px、圆角 999、12px 字号", t0.f101.tag === "BUTTON" && t0.f101.type === "button" && t0.f101.focusable && t0.f101.height === 22 && t0.f101.radius === "999px" && t0.f101.fontSize === "12px", JSON.stringify(t0.f101));
  check("标记不单靠颜色：分档有数字与档位 aria，未评分/已过期有可读文本", t0.f102.text.includes("72") && t0.f102.aria.includes("（中）") && t0.f103.text.includes("47") && t0.f103.aria.includes("（低）") && t0.f104.text.includes("未评分") && t0.f106.text.includes("评分已过期"), "");

  const colorInfo = await page.evaluate(() => {
    const probe = (name) => { const el = document.createElement("span"); el.style.color = "var(" + name + ")"; document.body.appendChild(el); const c = getComputedStyle(el).color; el.remove(); return c; };
    const mark = (fid) => {
      const row = [...document.querySelectorAll(".req-tree-row")].find((r) => (r.querySelector(".req-tree-open small")?.textContent || "").trim() === fid);
      const cs = getComputedStyle(row.querySelector(".req-score-mark"));
      return { bg: cs.backgroundColor, color: cs.color };
    };
    return {
      high: mark("FEAT-101"), mid: mark("FEAT-102"), low: mark("FEAT-103"), none: mark("FEAT-104"),
      tokens: { successSoft: probe("--success-soft"), success: probe("--success"), warningSoft: probe("--warning-soft"), warning: probe("--warning"), dangerSoft: probe("--danger-soft"), danger: probe("--danger") },
    };
  });
  check("分档配色绑定主题语义令牌：高=success、中=warning、低=danger；未评分/已过期为中性灰且与三档不同",
    colorInfo.high.bg === colorInfo.tokens.successSoft && colorInfo.high.color === colorInfo.tokens.success &&
    colorInfo.mid.bg === colorInfo.tokens.warningSoft && colorInfo.mid.color === colorInfo.tokens.warning &&
    colorInfo.low.bg === colorInfo.tokens.dangerSoft && colorInfo.low.color === colorInfo.tokens.danger &&
    colorInfo.none.bg !== colorInfo.high.bg && colorInfo.none.bg !== colorInfo.mid.bg && colorInfo.none.bg !== colorInfo.low.bg,
    JSON.stringify(colorInfo));

  const ov0 = await overflowState();
  check("1440×900 浅色无横向溢出（页面/工作区/需求树/行）", ov0.docOverflow <= 0 && ov0.wsOverflow <= 1 && ov0.treeOverflowX <= 1 && ov0.badRows.length === 0 && ov0.badRowsX === 0, JSON.stringify(ov0));
  await shot("01-tree-light-1440.png");

  /* ================= 二、键盘聚焦标记 + 详情面板（需求详情） ================= */
  await page.evaluate(() => {
    const row = [...document.querySelectorAll(".req-tree-row")].find((r) => (r.querySelector(".req-tree-open small")?.textContent || "").trim() === "FEAT-101");
    row.querySelector(".req-score-mark").focus();
  });
  const focusOk = await page.evaluate(() => {
    const el = document.activeElement;
    return Boolean(el && el.classList.contains("req-score-mark") && (el.getAttribute("aria-label") || "").includes("评分 86（高）"));
  });
  check("SC-208-01 标记可键盘聚焦（document.activeElement 为评分标记）", focusOk, "");
  await page.keyboard.press("Enter");
  await page.waitForSelector(".req-reader .req-score-detail", { timeout: 8000 });
  await sleep(320);
  const d101 = await readDetail(".req-reader");
  check("SC-208-01 键盘 Enter 激活标记后，需求详情展示评分详情：总分 86、档位「高 · 0–100」", Boolean(d101) && d101.num === "86" && d101.band === "高 · 0–100", JSON.stringify(d101 && { num: d101.num, band: d101.band }));
  check("SC-208-01 详情含三项分项及来源与总分公式行（90/86/80/86）",
    Boolean(d101) && d101.dims.length === 4 &&
    d101.dims[0].name === "可证性" && d101.dims[0].val === "90" && d101.dims[0].src.includes("确定性 · 宿主") &&
    d101.dims[1].name === "覆盖" && d101.dims[1].val === "86" && d101.dims[1].src.includes("确定性 · 宿主") &&
    d101.dims[2].name === "语义质量" && d101.dims[2].val === "80" && d101.dims[2].src.includes("模型评估 · 参考") &&
    d101.dims[3].name === "总分（合成）" && d101.dims[3].val === "86" && d101.dims[3].src.includes("round(0.4×可证性 + 0.3×覆盖 + 0.3×语义)"),
    JSON.stringify(d101 && d101.dims));
  check("SC-208-01 详情含评分模型与提供方、提示词版本、评分时间、运行、对应文档版本",
    Boolean(d101) && d101.meta.includes("mimo-v2.5-pro（MiMo）") && d101.meta.includes("reverse-score-v1") && d101.meta.includes("2026-12-28 09:31") && d101.meta.includes("flowrun-a41c-0001") && d101.meta.includes("sha256:5c1d9f3a"),
    d101 && d101.meta);
  check("SC-208-01 详情含历史评分列表（2 条，当前版本与旧版区分）", Boolean(d101) && d101.hist.length === 2 && d101.hist[0].includes("总分 86") && d101.hist[1].includes("总分 74"), JSON.stringify(d101 && d101.hist));
  check("SC-208-01 详情显示固定声明原文", Boolean(d101) && d101.policy === POLICY, d101 && d101.policy);
  check("SC-208-03 详情不含任何按钮/输入等写操作入口", Boolean(d101) && d101.buttons.length === 0, JSON.stringify(d101 && d101.buttons));
  check("SC-208-01 详情来源说明为「来源：AI 逆向（flowrun-a41c-0001 自动写入）」", Boolean(d101) && d101.subs.some((s) => s.includes("来源：AI 逆向（flowrun-a41c-0001 自动写入）")), JSON.stringify(d101 && d101.subs));
  const rowOn = await page.evaluate(() => (document.querySelector(".req-tree-row.on .req-tree-open small")?.textContent || "").trim());
  check("点击/激活标记选中对应 Feature 行并打开其需求详情", rowOn === "FEAT-101", rowOn);
  await shot("02-detail-high-light-1440.png");

  /* 过期详情 */
  await clickTreeMark("FEAT-106");
  const d106 = await readDetail(".req-reader");
  check("SC-208-05 过期详情：旧分 73 标注「评分已过期」与「不代表当前文档」，历史保留",
    Boolean(d106) && d106.num === "73" && d106.band === "评分已过期" && d106.text.includes("不代表当前文档") && d106.hist.some((h) => h.includes("评分后文档被人工修改")),
    JSON.stringify(d106 && { num: d106.num, band: d106.band, subs: d106.subs, hist: d106.hist }));
  check("SC-208-05 过期详情仍显示固定声明且无操作入口", Boolean(d106) && d106.policy === POLICY && d106.buttons.length === 0, JSON.stringify(d106 && d106.buttons));
  await shot("03-detail-expired-light-1440.png");

  /* 未评分详情 */
  await clickTreeMark("FEAT-104");
  const d104 = await readDetail(".req-reader");
  check("SC-208-03 未评分详情：总分「—」、档位「未评分」、原因含评分节点超时，不伪造分项与分数",
    Boolean(d104) && d104.num === "—" && d104.band === "未评分" && d104.subs.some((s) => s.includes("评分节点超时")) && d104.dims.length === 0 && d104.meta === "",
    JSON.stringify(d104 && { num: d104.num, band: d104.band, subs: d104.subs, dims: d104.dims.length, meta: d104.meta }));
  check("SC-208-03 未评分详情保留历史审计（未评分 · 评分节点超时）与固定声明、无操作入口",
    Boolean(d104) && d104.hist.length === 1 && d104.hist[0].includes("未评分 · 评分节点超时") && d104.policy === POLICY && d104.buttons.length === 0,
    JSON.stringify(d104 && { hist: d104.hist, buttons: d104.buttons }));
  await shot("04-detail-unscored-light-1440.png");

  /* 中分详情 */
  await clickTreeMark("FEAT-102");
  const d102 = await readDetail(".req-reader");
  check("SC-208-02 中分详情：总分 72、档位「中 · 0–100」、三项分项 80/70/62", Boolean(d102) && d102.num === "72" && d102.band === "中 · 0–100" && d102.dims.map((x) => x.val).join(",") === "80,70,62,72", JSON.stringify(d102 && { num: d102.num, band: d102.band, dims: d102.dims.map((x) => x.val) }));

  /* 选中 Feature 行（非标记）也展示评分详情 */
  await page.evaluate(() => {
    const row = [...document.querySelectorAll(".req-tree-row")].find((r) => (r.querySelector(".req-tree-open small")?.textContent || "").trim() === "FEAT-103");
    row.querySelector(".req-tree-open").click();
  });
  await sleep(420);
  const d103 = await readDetail(".req-reader");
  check("SC-208-02 选中 Feature 行（非标记）同样在需求详情展示评分详情：总分 47、档位「低 · 0–100」", Boolean(d103) && d103.num === "47" && d103.band === "低 · 0–100", JSON.stringify(d103 && { num: d103.num, band: d103.band }));

  /* 本地人工 Feature：无标记、详情无评分块 */
  await page.evaluate(() => {
    const row = [...document.querySelectorAll(".req-tree-row")].find((r) => (r.querySelector(".req-tree-open small")?.textContent || "").trim() === "FEAT-010");
    row.querySelector(".req-tree-open").click();
  });
  await sleep(420);
  const localState = await page.evaluate(() => ({
    entity: document.querySelector(".req-reader .req-entity")?.getAttribute("data-entity-id") || "",
    scoreBlock: Boolean(document.querySelector(".req-reader .req-score-detail")),
    rowMark: Boolean([...document.querySelectorAll(".req-tree-row")].find((r) => (r.querySelector(".req-tree-open small")?.textContent || "").trim() === "FEAT-010")?.querySelector(".req-score-mark")),
  }));
  check("SC-208-06 本地人工 FEAT-010：需求详情无评分详情块，需求树无标记", localState.entity === "FEAT-010" && localState.scoreBlock === false && localState.rowMark === false, JSON.stringify(localState));

  /* 无按分写操作入口 */
  const writeScan = await page.evaluate(() => {
    const scope = document.querySelector(".req-workspace");
    /* 只判操作型入口：短按钮文案/aria 为 按分/采纳/删除/验收 动作，或任何包含「按分」的交互元素；
       既有需求标题（如「利息计算验收」）不是操作入口，不计入。 */
    const bad = [...scope.querySelectorAll("button, a, [role=button], input[type=button], input[type=submit]")]
      .filter((el) => {
        const text = (el.textContent || "").replace(/\s+/g, " ").trim();
        const aria = (el.getAttribute("aria-label") || "").trim();
        const label = aria || text;
        if (/按分/.test(label)) return true;
        if (label.length > 12) return false;
        return /^(覆盖|采纳|删除|验收)/.test(label);
      })
      .map((el) => (el.getAttribute("aria-label") || el.textContent || "").trim());
    return { bad, calls: window.__db.calls.filter((c) => /reverse_requirement_score/.test(c)) };
  });
  check("SC-208-03 工作区无「按分/采纳/删除/验收」操作入口；未调用任何评分写命令",
    writeScan.bad.length === 0 && writeScan.calls.every((c) => c === "reverse_requirement_scores_list"), JSON.stringify(writeScan));

  /* 既有折叠/展开交互保持 */
  await page.evaluate(() => {
    const row = [...document.querySelectorAll(".req-tree-row")].find((r) => (r.querySelector(".req-tree-open small")?.textContent || "").trim() === "EPIC-001");
    row.querySelector(".req-tree-caret").click();
  });
  await sleep(220);
  const collapsed = await page.evaluate(() => ({
    rows: document.querySelectorAll(".req-tree-row").length,
    marks: document.querySelectorAll(".req-tree-row .req-score-mark").length,
    epicCaret: document.querySelector(".req-tree-row .req-tree-caret")?.getAttribute("aria-label") || "",
  }));
  await page.evaluate(() => {
    const row = [...document.querySelectorAll(".req-tree-row")].find((r) => (r.querySelector(".req-tree-open small")?.textContent || "").trim() === "EPIC-001");
    row.querySelector(".req-tree-caret").click();
  });
  await sleep(220);
  const expanded = await page.evaluate(() => ({ rows: document.querySelectorAll(".req-tree-row").length, marks: document.querySelectorAll(".req-tree-row .req-score-mark").length }));
  check("折叠/展开既有交互保持：折叠 Epic 隐藏其下 Feature 与标记，展开恢复（28 行/6 标记）",
    collapsed.rows < 28 && collapsed.marks === 0 && expanded.rows === 28 && expanded.marks === 6,
    JSON.stringify({ collapsed, expanded }));

  /* ================= 三、UI-SCROLL-001 动态（需求树 / 需求详情） ================= */
  await page.evaluate(() => {
    const row = [...document.querySelectorAll(".req-tree-row")].find((r) => (r.querySelector(".req-tree-open small")?.textContent || "").trim() === "FEAT-101");
    row.querySelector(".req-score-mark").click();
  });
  await page.waitForSelector(".req-reader .req-score-detail", { timeout: 8000 });
  await sleep(900);
  const scrollDyn = await page.evaluate(async () => {
    const wait = (ms) => new Promise((resolve) => setTimeout(resolve, ms));
    const tree = document.querySelector(".req-tree-scroll");
    const reader = document.querySelector(".req-reader");
    const treeOverflow = tree.scrollHeight > tree.clientHeight;
    const readerOverflow = reader.scrollHeight > reader.clientHeight;
    tree.scrollTop = 0; reader.scrollTop = 0;
    await wait(820);
    const idle = { tree: tree.classList.contains("scrollbar-active"), reader: reader.classList.contains("scrollbar-active") };
    tree.scrollTop = 180;
    await wait(70);
    const treeScrolling = { tree: tree.classList.contains("scrollbar-active"), reader: reader.classList.contains("scrollbar-active") };
    tree.scrollTop = 240;
    await wait(70);
    const treeContinuing = tree.classList.contains("scrollbar-active");
    await wait(840);
    const treeStopped = { tree: tree.classList.contains("scrollbar-active"), reader: reader.classList.contains("scrollbar-active") };
    reader.scrollTop = 200;
    await wait(70);
    const readerScrolling = { tree: tree.classList.contains("scrollbar-active"), reader: reader.classList.contains("scrollbar-active") };
    await wait(840);
    const readerStopped = { tree: tree.classList.contains("scrollbar-active"), reader: reader.classList.contains("scrollbar-active") };
    return { treeOverflow, readerOverflow, idle, treeScrolling, treeContinuing, treeStopped, readerScrolling, readerStopped };
  });
  check("UI-SCROLL-001 需求树：初始隐藏、实际滚动显示、连续滚动保持、停止 700ms 后隐藏，且不唤醒详情",
    scrollDyn.treeOverflow && scrollDyn.idle.tree === false && scrollDyn.treeScrolling.tree === true && scrollDyn.treeScrolling.reader === false && scrollDyn.treeContinuing === true && scrollDyn.treeStopped.tree === false && scrollDyn.treeStopped.reader === false,
    JSON.stringify(scrollDyn));
  check("UI-SCROLL-001 需求详情：独立滚动容器滚动显示、停止 700ms 后隐藏，不唤醒需求树",
    scrollDyn.readerOverflow && scrollDyn.idle.reader === false && scrollDyn.readerScrolling.reader === true && scrollDyn.readerScrolling.tree === false && scrollDyn.readerStopped.reader === false && scrollDyn.readerStopped.tree === false,
    JSON.stringify(scrollDyn));
  await page.evaluate(() => { const t = document.querySelector(".req-tree-scroll"); t.scrollTop = 120; });
  await sleep(80);
  await shot("05-scroll-active-tree-1440.png");

  /* ================= 四、导图模式：Feature 节点标记 + 右侧详情面板 ================= */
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
      return { hasMark: Boolean(m), text: m?.innerText.replace(/\s+/g, " ").trim() || "", cls: m?.className || "", aria: m?.getAttribute("aria-label") || "", height: r ? Math.round(r.height) : 0, fontSize: cs?.fontSize || "" };
    };
    const rects = nodes.map((n) => ({ id: n.dataset.nodeId, r: n.getBoundingClientRect() }));
    const overlaps = [];
    for (let i = 0; i < rects.length; i += 1) for (let j = i + 1; j < rects.length; j += 1) {
      const a = rects[i].r, b = rects[j].r;
      if (a.left < b.right - 1 && a.right > b.left + 1 && a.top < b.bottom - 1 && a.bottom > b.top + 1) overlaps.push([rects[i].id, rects[j].id]);
    }
    return {
      nodeCount: nodes.length, featureCount: document.querySelectorAll(".req-map-node.feature").length,
      f101: info("FEAT-101"), f102: info("FEAT-102"), f103: info("FEAT-103"), f104: info("FEAT-104"), f106: info("FEAT-106"), f010: info("FEAT-010"), f200: info("FEAT-200"),
      epic: info("EPIC-001"), story: info("STORY-101"), overlaps,
    };
  });
  check("SC-208-01 导图 Feature 节点标记：FEAT-101 高分 86、FEAT-102 中分、FEAT-103 低分、FEAT-104 未评分、FEAT-106 已过期",
    mapState.f101.hasMark && /\bscore-high\b/.test(mapState.f101.cls) && mapState.f101.text === "AI逆向 · 86" &&
    /\bscore-mid\b/.test(mapState.f102.cls) && /\bscore-low\b/.test(mapState.f103.cls) &&
    /\bscore-none\b/.test(mapState.f104.cls) && mapState.f104.text === "AI逆向 · 未评分" &&
    /\bscore-none\b/.test(mapState.f106.cls) && mapState.f106.text === "AI逆向 · 评分已过期",
    JSON.stringify({ f101: mapState.f101, f102: mapState.f102, f103: mapState.f103, f104: mapState.f104, f106: mapState.f106 }));
  check("SC-208-01/06 导图 Epic／Story 与本地 FEAT-010／无来源 FEAT-200 不显示标记",
    mapState.epic.hasMark === false && mapState.story.hasMark === false && mapState.f010.hasMark === false && mapState.f200.hasMark === false,
    JSON.stringify({ epic: mapState.epic, story: mapState.story, f010: mapState.f010, f200: mapState.f200 }));
  check("导图节点几何保持：无节点相互重叠（添加标记不改变节点盒模型）", mapState.overlaps.length === 0, JSON.stringify(mapState.overlaps.slice(0, 6)));

  await page.evaluate(() => document.querySelector('.req-map-node[data-node-id="FEAT-101"] .req-score-mark')?.click());
  await page.waitForSelector(".req-map-detail .req-score-detail", { timeout: 8000 });
  await page.waitForSelector(".req-map-detail .req-map-doc-body", { timeout: 8000 });
  await sleep(360);
  const md101 = await readDetail(".req-map-detail");
  const mapDetailExtra = await page.evaluate(() => ({
    title: document.querySelector(".req-map-detail h3")?.textContent?.trim() || "",
    hasBody: Boolean(document.querySelector(".req-map-detail .req-map-doc-body")),
    hasMeta: Boolean(document.querySelector(".req-map-detail .req-map-detail-meta")),
    hasEdit: [...document.querySelectorAll(".req-map-detail footer button")].some((b) => /编辑/.test(b.textContent || "")),
  }));
  check("SC-208-03 导图右侧详情面板展示评分详情：总分 86、三项分项、固定声明、无按分操作入口",
    Boolean(md101) && md101.num === "86" && md101.band === "高 · 0–100" && md101.dims.length === 4 && md101.policy === POLICY && md101.buttons.length === 0,
    JSON.stringify(md101 && { num: md101.num, band: md101.band, dims: md101.dims.length, buttons: md101.buttons }));
  check("导图原有详情内容保持：标题、正文、元数据与既有编辑入口仍在", mapDetailExtra.title === "利息计算" && mapDetailExtra.hasBody && mapDetailExtra.hasMeta && mapDetailExtra.hasEdit, JSON.stringify(mapDetailExtra));
  await shot("06-map-detail-light-1440.png");

  await page.evaluate(() => document.querySelector('.req-map-node[data-node-id="FEAT-104"] .req-score-mark')?.click());
  await page.waitForFunction(() => (document.querySelector(".req-map-detail .req-score-band")?.textContent || "").includes("未评分"), { timeout: 6000 });
  await sleep(300);
  const md104 = await readDetail(".req-map-detail");
  check("SC-208-03 导图未评分详情：档位「未评分」、原因含评分节点超时、无伪造分项", Boolean(md104) && md104.band === "未评分" && md104.subs.some((s) => s.includes("评分节点超时")) && md104.dims.length === 0, JSON.stringify(md104 && { band: md104.band, subs: md104.subs, dims: md104.dims.length }));

  await page.evaluate(() => document.querySelector('.req-map-node[data-node-id="FEAT-102"] .req-map-node-hit')?.click());
  await page.waitForFunction(() => (document.querySelector(".req-map-detail .req-score-band")?.textContent || "").includes("中"), { timeout: 6000 });
  await sleep(300);
  const md102 = await readDetail(".req-map-detail");
  check("SC-208-02 导图选中 Feature 节点（非标记）展示评分详情：总分 72、档位「中 · 0–100」", Boolean(md102) && md102.num === "72" && md102.band === "中 · 0–100" && md102.policy === POLICY, JSON.stringify(md102 && { num: md102.num, band: md102.band }));

  await page.evaluate(() => document.querySelector('.req-map-node[data-node-id="FEAT-010"] .req-map-node-hit')?.click());
  await sleep(360);
  const md010 = await page.evaluate(() => {
    const d = document.querySelector(".req-map-detail .req-score-detail");
    return { present: Boolean(d), local: Boolean(d && d.classList.contains("req-score-local")), text: d?.innerText.replace(/\s+/g, " ").trim() || "", markInNode: Boolean(document.querySelector('.req-map-node[data-node-id="FEAT-010"] .req-score-mark')) };
  });
  check("SC-208-06 导图选中本地 FEAT-010：详情说明本地人工创建、无来源台账记录，节点无标记",
    md010.present && md010.local && md010.text.includes("本地人工创建 · 无来源台账记录") && md010.text.includes(POLICY) && md010.markInNode === false,
    JSON.stringify(md010));

  /* 导图详情独立滚动 UI-SCROLL-001 */
  await page.evaluate(() => document.querySelector('.req-map-node[data-node-id="FEAT-101"] .req-score-mark')?.click());
  await page.waitForSelector(".req-map-detail .req-score-detail", { timeout: 8000 });
  await page.waitForSelector(".req-map-detail .req-map-doc-body", { timeout: 8000 });
  await sleep(900);
  const mapScroll = await page.evaluate(async () => {
    const wait = (ms) => new Promise((resolve) => setTimeout(resolve, ms));
    const detail = document.querySelector(".req-map-detail-scroll");
    const canvas = document.querySelector(".req-map-scroll");
    const overflow = detail.scrollHeight > detail.clientHeight;
    detail.scrollTop = 0;
    await wait(820);
    const idle = { detail: detail.classList.contains("scrollbar-active"), canvas: canvas.classList.contains("scrollbar-active") };
    detail.scrollTop = 160;
    await wait(70);
    const active = { detail: detail.classList.contains("scrollbar-active"), canvas: canvas.classList.contains("scrollbar-active") };
    await wait(840);
    const stopped = { detail: detail.classList.contains("scrollbar-active"), canvas: canvas.classList.contains("scrollbar-active") };
    return { overflow, idle, active, stopped };
  });
  check("UI-SCROLL-001 导图右侧详情：评分详情使面板可滚，滚动显示、停止 700ms 后隐藏且不唤醒画布",
    mapScroll.overflow && mapScroll.idle.detail === false && mapScroll.active.detail === true && mapScroll.active.canvas === false && mapScroll.stopped.detail === false && mapScroll.stopped.canvas === false,
    JSON.stringify(mapScroll));
  await page.evaluate(() => { const d = document.querySelector(".req-map-detail-scroll"); d.scrollTop = 140; });
  await sleep(80);
  await shot("07-scroll-active-map-detail-1440.png");

  /* ================= 五、深色主题 ================= */
  await page.evaluate(() => { document.documentElement.dataset.theme = "dark"; });
  await sleep(260);
  const darkInfo = await page.evaluate(() => {
    const probe = (name) => { const el = document.createElement("span"); el.style.color = "var(" + name + ")"; document.body.appendChild(el); const c = getComputedStyle(el).color; el.remove(); return c; };
    const mark = document.querySelector('.req-map-node[data-node-id="FEAT-101"] .req-score-mark');
    const cs = mark ? getComputedStyle(mark) : null;
    return { dark: document.documentElement.dataset.theme === "dark", bg: cs?.backgroundColor || "", color: cs?.color || "", successSoft: probe("--success-soft"), success: probe("--success"), mark: Boolean(mark) };
  });
  check("SC-208-08 深色主题：高分标记保留并绑定深色 success 令牌", darkInfo.dark && darkInfo.mark && darkInfo.bg === darkInfo.successSoft && darkInfo.color === darkInfo.success, JSON.stringify(darkInfo));
  const darkOverflow = await page.evaluate(() => {
    const ws = document.querySelector(".req-workspace");
    return { doc: document.documentElement.scrollWidth - document.documentElement.clientWidth, ws: ws ? ws.scrollWidth - ws.clientWidth : null };
  });
  check("SC-208-08 深色主题无横向溢出", darkOverflow.doc <= 0 && darkOverflow.ws <= 1, JSON.stringify(darkOverflow));
  await shot("08-map-dark-1440.png");

  await page.evaluate(() => { [...document.querySelectorAll(".req-rail button")].find((b) => (b.getAttribute("aria-label") || "") === "需求文档")?.click(); });
  await sleep(420);
  await page.evaluate(() => {
    const row = [...document.querySelectorAll(".req-tree-row")].find((r) => (r.querySelector(".req-tree-open small")?.textContent || "").trim() === "FEAT-101");
    row?.querySelector(".req-score-mark")?.click();
  });
  await page.waitForSelector(".req-reader .req-score-detail", { timeout: 8000 });
  await sleep(320);
  const darkDetail = await page.evaluate(() => {
    const d = document.querySelector(".req-reader .req-score-detail");
    const num = d?.querySelector(".req-score-total .num");
    return { text: d?.innerText.replace(/\s+/g, " ").trim() || "", numColor: num ? getComputedStyle(num).color : "", band: d?.querySelector(".req-score-band")?.textContent?.trim() || "" };
  });
  check("SC-208-08 深色主题评分详情仍完整（86／高 · 0–100／固定声明）", darkDetail.text.includes("86") && darkDetail.band === "高 · 0–100" && darkDetail.text.includes(POLICY), JSON.stringify(darkDetail));
  await shot("09-detail-dark-1440.png");
  await page.evaluate(() => { document.documentElement.dataset.theme = "light"; });

  /* ================= 六、视口矩阵 1100×700 / 390×844 ================= */
  await fresh(1100, 700, "ok");
  await page.waitForSelector(".req-tree-row .req-score-mark", { timeout: 8000 });
  const ov1100 = await overflowState();
  const marks1100 = await treeMarks();
  check("SC-208-08 1100×700：需求树可见、标记渲染（6 个）、无横向溢出、行不溢出",
    ov1100.treeVisible && ov1100.marks === 6 && ov1100.docOverflow <= 0 && ov1100.wsOverflow <= 1 && ov1100.treeOverflowX <= 1 && ov1100.badRows.length === 0 && ov1100.badRowsX === 0 && marks1100.f101.text === "AI逆向 · 86",
    JSON.stringify({ ov1100, f101: marks1100.f101 }));
  await shot("10-tree-light-1100.png");

  await fresh(390, 844, "ok");
  await sleep(300);
  const ov390Initial = await overflowState();
  check("SC-208-08 390×844 初始：无横向溢出（需求树按既有响应式规则收起）", ov390Initial.docOverflow <= 0 && ov390Initial.wsOverflow <= 1, JSON.stringify(ov390Initial));
  const treeRestore = await page.evaluate(() => {
    const btn = [...document.querySelectorAll("button")].find((b) => (b.getAttribute("aria-label") || "") === "显示需求树");
    if (!btn) return false;
    btn.click();
    return true;
  });
  await sleep(420);
  const ov390Tree = await overflowState();
  const marks390 = await treeMarks();
  check("SC-208-08 390×844 展开需求树（既有浮层）：标记渲染、行不溢出、无横向溢出",
    treeRestore && ov390Tree.treeVisible && ov390Tree.marks === 6 && ov390Tree.docOverflow <= 0 && ov390Tree.wsOverflow <= 1 && ov390Tree.badRows.length === 0 && ov390Tree.badRowsX === 0 && marks390.f101.text === "AI逆向 · 86",
    JSON.stringify({ treeRestore, ov390Tree, f101: marks390.f101 }));
  await shot("11-tree-390.png");

  await page.evaluate(() => { [...document.querySelectorAll(".req-rail button")].find((b) => (b.getAttribute("aria-label") || "") === "思维导图")?.click(); });
  await page.waitForSelector(".req-map-node.feature", { timeout: 10000 });
  await sleep(600);
  await page.evaluate(() => document.querySelector('.req-map-node[data-node-id="FEAT-101"] .req-score-mark')?.click());
  await page.waitForSelector(".req-map-detail .req-score-detail", { timeout: 8000 });
  await sleep(360);
  const ov390Map = await page.evaluate(() => {
    const ws = document.querySelector(".req-workspace");
    const detail = document.querySelector(".req-map-detail");
    const dr = detail?.getBoundingClientRect();
    return {
      docOverflow: document.documentElement.scrollWidth - document.documentElement.clientWidth,
      wsOverflow: ws ? ws.scrollWidth - ws.clientWidth : null,
      detailVisible: Boolean(detail && dr && dr.width > 0 && dr.height > 0),
      detailWidth: dr ? Math.round(dr.width) : 0,
      detailText: (detail?.innerText || "").replace(/\s+/g, " ").trim(),
    };
  });
  check("SC-208-08 390×844 导图详情（既有底部浮层）显示评分详情且无横向溢出",
    ov390Map.docOverflow <= 0 && ov390Map.wsOverflow <= 1 && ov390Map.detailVisible && ov390Map.detailWidth <= 390 && ov390Map.detailText.includes("高 · 0–100") && ov390Map.detailText.includes(POLICY),
    JSON.stringify({ ...ov390Map, detailText: ov390Map.detailText.slice(0, 120) }));
  await shot("12-map-detail-390.png");

  /* ================= 七、降级：空台账 / 查询失败 / 扫描失败 ================= */
  await fresh(1440, 900, "empty");
  const emptyState = await overflowState();
  const emptyMarks = await treeMarks();
  check("SC-208-07 空台账：需求树 28 行正常展示、无任何标记、不阻塞树加载",
    emptyState.marks === 0 && emptyMarks.count === 28 && !emptyMarks.f101.missing && emptyMarks.f010.hasMark === false,
    JSON.stringify({ emptyState, count: emptyMarks.count }));
  await page.evaluate(() => { [...document.querySelectorAll(".req-rail button")].find((b) => (b.getAttribute("aria-label") || "") === "思维导图")?.click(); });
  await page.waitForSelector(".req-map-node.feature", { timeout: 10000 });
  await sleep(420);
  check("SC-208-07 空台账导图仍正常渲染 Feature 节点（无标记）", await page.evaluate(() => document.querySelectorAll(".req-map-node.feature").length === 25 && document.querySelectorAll(".req-map-node .req-score-mark").length === 0), "");
  await shot("13-degrade-empty-1440.png");

  await fresh(1440, 900, "error");
  const errState = await overflowState();
  const errMarks = await treeMarks();
  const errCalls = await page.evaluate(() => window.__db.calls.filter((c) => c === "reverse_requirement_scores_list").length);
  check("SC-208-07 查询失败：需求树 28 行正常展示、无标记、无未捕获错误、不阻塞树加载",
    errState.marks === 0 && errMarks.count === 28 && !errMarks.f101.missing && errCalls >= 1,
    JSON.stringify({ errState, count: errMarks.count, errCalls }));
  check("SC-208-07 查询失败时折叠/展开仍可用", await page.evaluate(async () => {
    const row = [...document.querySelectorAll(".req-tree-row")].find((r) => (r.querySelector(".req-tree-open small")?.textContent || "").trim() === "EPIC-001");
    row.querySelector(".req-tree-caret").click();
    await new Promise((resolve) => setTimeout(resolve, 200));
    return document.querySelectorAll(".req-tree-row").length < 28;
  }), "");
  await shot("14-degrade-error-1440.png");

  await fresh(1440, 900, "scan_failed");
  await sleep(420);
  const scanMarks = await treeMarks();
  check("SC-208-07 扫描失败（hashScanState=scan_failed）：旧分不当作当前分，标记降级为「AI逆向 · 未评分」",
    scanMarks.f101.hasMark && /\bscore-none\b/.test(scanMarks.f101.cls) && scanMarks.f101.text === "AI逆向 · 未评分" && !/\d/.test(scanMarks.f101.text),
    JSON.stringify(scanMarks.f101));
  await clickTreeMark("FEAT-101");
  const dScan = await readDetail(".req-reader");
  check("SC-208-07 扫描失败详情：档位「未评分」、说明当前文档版本核验不可用、不把旧分当当前分",
    Boolean(dScan) && dScan.band === "未评分" && dScan.subs.some((s) => s.includes("当前文档版本核验不可用")) && dScan.note.includes("不把旧分当作当前版本分数") && dScan.policy === POLICY,
    JSON.stringify(dScan && { band: dScan.band, subs: dScan.subs, note: dScan.note }));
  await shot("15-degrade-scan-failed-1440.png");

  /* ================= 八、与 UI-CR208-v1 设计稿同条件对照 ================= */
  const designUrl = "file:///" + path.resolve("docs/UI/requirement-score-cr208/index.html").replace(/\\/g, "/");
  const designPage = await browser.newPage({ viewport: { width: 1440, height: 900 }, deviceScaleFactor: 2 });
  const designErrors = [];
  designPage.on("pageerror", (error) => designErrors.push(String(error)));
  await designPage.goto(designUrl, { waitUntil: "load" });
  await designPage.waitForSelector('.feat[data-id="FEAT-101"] .mark', { timeout: 8000 });
  await designPage.waitForTimeout(260);
  await designPage.screenshot({ path: path.join(shotDir, "design-ref-01-overview-light-1440.png") });
  const designMarks = await designPage.evaluate(() => {
    const info = (id) => {
      const row = document.querySelector('.feat[data-id="' + id + '"]');
      const m = row?.querySelector(".mark");
      const c = row?.querySelector(".confirmed");
      if (!m) return { hasMark: false, legend: row?.querySelector(".legend-empty")?.textContent?.trim() || "" };
      const r = m.getBoundingClientRect();
      const cs = getComputedStyle(m);
      return { hasMark: true, text: m.innerText.replace(/\s+/g, " ").trim(), aria: m.getAttribute("aria-label") || "", cls: m.className, height: Math.round(r.height), radius: cs.borderRadius, fontSize: cs.fontSize, bg: cs.backgroundColor, color: cs.color, confirmed: c?.textContent?.trim() || "" };
    };
    return { f101: info("FEAT-101"), f102: info("FEAT-102"), f103: info("FEAT-103"), f104: info("FEAT-104"), f105: info("FEAT-105"), f106: info("FEAT-106"), f010: info("FEAT-010") };
  });
  await designPage.click('.feat[data-id="FEAT-101"]');
  await designPage.waitForTimeout(220);
  await designPage.screenshot({ path: path.join(shotDir, "design-ref-02-detail-high-light-1440.png") });
  const designDetail = await designPage.evaluate(() => {
    const d = document.getElementById("detail");
    return {
      num: d.querySelector(".num")?.textContent?.trim() || "",
      band: d.querySelector(".band")?.textContent?.trim() || "",
      dims: [...d.querySelectorAll(".dim")].map((el) => ({ name: el.querySelector(".name")?.textContent?.trim() || "", val: el.querySelector(".val")?.textContent?.trim() || "", src: el.querySelector(".src")?.textContent?.trim() || "" })),
      meta: d.querySelector(".meta")?.innerText.replace(/\s+/g, " ").trim() || "",
      hist: [...d.querySelectorAll(".hist li")].map((el) => el.innerText.replace(/\s+/g, " ").trim()),
      policy: d.querySelector(".policy")?.textContent?.trim() || "",
    };
  });
  await designPage.evaluate(() => { document.body.classList.add("dark"); });
  await designPage.waitForTimeout(200);
  await designPage.screenshot({ path: path.join(shotDir, "design-ref-03-overview-dark-1440.png") });
  await designPage.setViewportSize({ width: 390, height: 844 });
  await designPage.evaluate(() => { document.body.classList.remove("dark"); });
  await designPage.waitForTimeout(240);
  await designPage.screenshot({ path: path.join(shotDir, "design-ref-04-390.png") });
  await designPage.close();

  /* 软件同条件取样（1440×900 浅色） */
  await fresh(1440, 900, "ok");
  await page.waitForSelector(".req-tree-row .req-score-mark", { timeout: 8000 });
  const swMarks = await treeMarks();
  await clickTreeMark("FEAT-101");
  const swDetail = await readDetail(".req-reader");
  await shot("16-compare-software-1440.png");

  const same = (a, b) => JSON.stringify(a) === JSON.stringify(b);
  const compareRows = [];
  const cmp = (name, design, software, equal, note = "") => compareRows.push({ name, design, software, equal: Boolean(equal), note });
  for (const [key, id] of [["f101", "FEAT-101"], ["f102", "FEAT-102"], ["f103", "FEAT-103"], ["f104", "FEAT-104"], ["f106", "FEAT-106"]]) {
    const d = designMarks[key], s = swMarks[key];
    cmp(id + " 标记文本", d.text, s.text, d.text === s.text);
    cmp(id + " 标记 aria-label", d.aria, s.aria, d.aria === s.aria);
    cmp(id + " 胶囊尺寸（高/圆角/字号）", [d.height, d.radius, d.fontSize], [s.height, s.radius, s.fontSize], same([d.height, d.radius, d.fontSize], [s.height, s.radius, s.fontSize]));
    cmp(id + " 语义配色（背景/前景）", [d.bg, d.color], [s.bg, s.color], same([d.bg, d.color], [s.bg, s.color]), same([d.bg, d.color], [s.bg, s.color]) ? "" : "色值来自软件主题令牌（--success/--warning/--danger），与设计稿固定色值不同；分档语义一致");
  }
  cmp("FEAT-105 已确认附加标", designMarks.f105.confirmed || "（无）", "（软件不显示）", false, "现有数据结构无「人工已确认」字段可判定，按任务要求不显示该附加标");
  cmp("FEAT-010 本地人工行尾", designMarks.f010.legend || "（无标记）", "（无任何元素）", false, "设计稿显示「本地人工创建」占位；任务要求本地人工不显示任何标记，软件不渲染任何评分元素");
  cmp("FEAT-101 详情总分", designDetail.num, swDetail.num, designDetail.num === swDetail.num);
  cmp("FEAT-101 详情档位", designDetail.band, swDetail.band, designDetail.band === swDetail.band);
  cmp("FEAT-101 详情分项（名称/分值/来源）", designDetail.dims, swDetail.dims, same(designDetail.dims, swDetail.dims));
  cmp("FEAT-101 详情固定声明", designDetail.policy, swDetail.policy, designDetail.policy === swDetail.policy);
  cmp("FEAT-101 详情历史条数", designDetail.hist.length, swDetail.hist.length, designDetail.hist.length === swDetail.hist.length);
  cmp("FEAT-101 详情历史首条", designDetail.hist[0], swDetail.hist[0], designDetail.hist[0] === swDetail.hist[0], "软件附加「· 当前」标识以区分当前版本与旧版");
  cmp("FEAT-101 详情元数据（模型/提示词/时间）", designDetail.meta, swDetail.meta, designDetail.meta.includes("mimo-v2.5-pro（MiMo）") && designDetail.meta.includes("reverse-score-v1") && designDetail.meta.includes("2026-12-28 09:31") && swDetail.meta.includes("mimo-v2.5-pro（MiMo）") && swDetail.meta.includes("reverse-score-v1") && swDetail.meta.includes("2026-12-28 09:31"), "设计稿使用截断的合成 run/哈希（flowrun-a41c… / 5c1d…9f3a），软件展示台账完整值（flowrun-a41c-0001 / sha256:5c1d9f3a）");
  cmp("布局载体", "独立双栏卡片（需求树 + 评分详情）", "现有需求工作区：需求树 + 需求详情；导图 + 右侧详情面板", false, "软件复用既有工作区壳与滚动容器，未新建第二套布局");
  cmp("导图节点标记（设计稿未定义）", "—", "紧凑胶囊 18px / 9.5px（节点内）", false, "为适配既有导图 46px 节点高度按节点字号等比缩小，形态与文案一致");

  const structuralEqual = compareRows.filter((r) => r.equal).length;
  const compareFailed = compareRows.filter((r) => !r.equal && !r.note);
  results.designCompare = {
    designSource: "docs/UI/requirement-score-cr208/index.html (UI-CR208-v1)",
    viewport: "1440×900 浅色（另存深色/390 设计参考截图）",
    structuralEqual, total: compareRows.length, rows: compareRows,
    differences: compareRows.filter((r) => !r.equal).map((r) => ({ name: r.name, design: r.design, software: r.software, note: r.note })),
    designErrors,
  };
  check("SC-208-01/02/03 与设计稿同条件对照：标记文本/aria/胶囊尺寸/详情总分/档位/分项/固定声明/历史条数结构一致", compareFailed.length === 0, JSON.stringify(compareFailed));
  check("设计稿对照过程无页面错误", designErrors.length === 0, JSON.stringify(designErrors));

  /* ================= 九、页面错误与静态写入口检查 ================= */
  check("全部场景 0 未捕获页面错误 / console.error", pageErrors.length === 0, pageErrors.join(" | "));
  const sourceFiles = ["src/modules/projects/RequirementsReading.tsx", "src/modules/projects/RequirementMindmapPane.tsx", "src/modules/projects/reverseScore.ts", "src/modules/projects/ReverseScoreView.tsx", "src/api/index.ts"];
  const writeHits = sourceFiles.filter((file) => /reverse_requirement_score_upsert/.test(fs.readFileSync(path.join(root, file), "utf8")));
  check("前端源码无评分写命令调用（reverse_requirement_score_upsert 0 处）", writeHits.length === 0, JSON.stringify(writeHits));
  const apiText = fs.readFileSync(path.join(root, "src/api/index.ts"), "utf8");
  check("API 仅新增只读封装 reverseRequirementScoresList", apiText.includes("reverseRequirementScoresList") && apiText.includes("reverse_requirement_scores_list") && !apiText.includes("reverse_requirement_score_upsert"), "");

  results.checks = checks;
  results.pageErrors = pageErrors;
  results.screenshots = fs.readdirSync(shotDir).filter((f) => f.endsWith(".png")).sort();
  results.passed = checks.filter((c) => c.ok).length;
  results.failed = checks.filter((c) => !c.ok).length;
  fs.writeFileSync(path.join(shotDir, "results.json"), JSON.stringify(results, null, 2) + "\n", "utf8");
  console.log("\nCR-208 软件隔离验证 " + results.passed + "/" + checks.length + " 通过，失败 " + results.failed + "；截图 " + results.screenshots.length + " 张");
  console.log("EVIDENCE " + shotDir);
  process.exitCode = results.failed ? 1 : 0;
} catch (error) {
  console.error("CR-208 软件隔离验证中断:", error);
  results.checks = checks;
  results.pageErrors = pageErrors;
  results.aborted = String(error && error.stack || error);
  fs.writeFileSync(path.join(shotDir, "results.json"), JSON.stringify(results, null, 2) + "\n", "utf8");
  process.exitCode = 2;
} finally {
  await browser.close();
  server.close();
}
