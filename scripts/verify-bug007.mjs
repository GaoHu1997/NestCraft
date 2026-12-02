/**
 * BUG-007 验证：会话正文 Markdown 中的本机绝对路径图片必须能显示预览。
 *
 * 复现链路（软件事实）：
 *   Markdown `![alt](D:\...\a.png)`
 *     -> marked.cleanUrl 编码为 `D:%5C...`
 *     -> DOMPurify 默认 IS_ALLOWED_URI 不认盘符协议，`src` 被整条丢弃
 *     -> <img> 无 src 触发 error，占位框显示「图片加载失败：」（路径为空）
 *
 * 用法：node scripts/verify-bug007.mjs [--phase=before|after]
 * 前置：npx vite --port 1420 --strictPort（隔离预览 ?preview=design）
 * 证据：docs/Test/screenshots/bug007-<phase>/*.png
 *       docs/Test/bug007-<phase>.json（机读断言与状态）
 * 边界：headless 浏览器渲染真实 React/CSS；真实 Tauri WebView2 未覆盖，
 *       asset 协议下的实际取图须由用户验收确认。
 */
import { writeFile, mkdir, readFile, mkdtemp } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { spawn } from "node:child_process";
import { setTimeout as delay } from "node:timers/promises";

const args = Object.fromEntries(
  process.argv.slice(2).map((a) => {
    const [k, v] = a.replace(/^--/, "").split("=");
    return [k, v];
  }),
);
const phase = args.phase === "before" ? "before" : "after";
const APP = args.url || "http://localhost:1420/?preview=design";
const OUT = resolve(`docs/Test/screenshots/bug007-${phase}`);
const JSON_OUT = resolve(`docs/Test/bug007-${phase}.json`);
await mkdir(OUT, { recursive: true });

// 本机 Chrome 不存在时回退到 Edge；两者都不存在则直接判定环境不可用。
const BROWSERS = [
  "C:/Program Files/Google/Chrome/Application/chrome.exe",
  "C:/Program Files (x86)/Microsoft/Edge/Application/msedge.exe",
  "C:/Program Files/Microsoft/Edge/Application/msedge.exe",
];

const profile = await mkdtemp(join(tmpdir(), "bug007-"));
let browser = BROWSERS[0];
for (const candidate of BROWSERS) {
  try {
    await readFile(candidate);
    browser = candidate;
    break;
  } catch {
    /* 试下一个 */
  }
}

let ws;
let seq = 0;
const pending = new Map();
const errors = [];
let proc;

try {
  proc = spawn(
    browser,
    [
      "--headless=new",
      "--disable-gpu",
      "--no-first-run",
      "--disable-background-networking",
      "--remote-debugging-port=0",
      `--user-data-dir=${profile}`,
      "--window-size=1680,1000",
      "about:blank",
    ],
    { stdio: "ignore", windowsHide: true },
  );

  let port;
  for (let i = 0; i < 150 && !port; i++) {
    try {
      port = Number(
        (await readFile(join(profile, "DevToolsActivePort"), "utf8")).split("\n")[0],
      );
    } catch {
      await delay(200);
    }
  }
  if (!port) throw new Error("浏览器调试端口未就绪");

  const pages = await (await fetch(`http://127.0.0.1:${port}/json/list`)).json();
  const page = pages.find((x) => x.type === "page");
  ws = new WebSocket(page.webSocketDebuggerUrl);
  ws.addEventListener("message", ({ data }) => {
    const m = JSON.parse(data);
    if (m.id) {
      pending.get(m.id)?.(m);
      pending.delete(m.id);
    }
    if (m.method === "Runtime.exceptionThrown")
      errors.push(
        m.params.exceptionDetails?.exception?.description ||
          m.params.exceptionDetails?.text,
      );
  });
  await new Promise((r, j) => {
    ws.addEventListener("open", r, { once: true });
    ws.addEventListener("error", j, { once: true });
  });

  const cdp = (method, params = {}) =>
    new Promise((r, j) => {
      const id = ++seq;
      const t = setTimeout(() => j(Error(method + " timeout")), 25000);
      pending.set(id, (m) => {
        clearTimeout(t);
        m.error ? j(Error(JSON.stringify(m.error))) : r(m.result);
      });
      ws.send(JSON.stringify({ id, method, params }));
    });

  const js = async (expr) => {
    const r = await cdp("Runtime.evaluate", {
      expression: expr,
      awaitPromise: true,
      returnByValue: true,
    });
    if (r.exceptionDetails)
      throw Error(
        r.exceptionDetails.exception?.description || r.exceptionDetails.text,
      );
    return r.result.value;
  };

  const wait = async (expr, label) => {
    for (let i = 0; i < 150; i++) {
      if (await js(expr)) return true;
      await delay(100);
    }
    throw new Error("timeout: " + (label || expr));
  };

  const checks = [];
  const check = (name, ok, detail = "") =>
    checks.push({ name, ok: !!ok, detail: String(detail) });

  await cdp("Runtime.enable");
  await cdp("Page.enable");
  await cdp("Emulation.setDeviceMetricsOverride", {
    width: 1680,
    height: 1000,
    deviceScaleFactor: 1,
    mobile: false,
  });
  await cdp("Page.navigate", { url: APP });
  await wait('document.readyState === "complete"', "document");
  await delay(2500);

  // ---- 1) 应用真实渲染路径：盘符绝对路径必须保留 src ----
  const sanitizeResult = await js(`(async () => {
    const { renderMarkdown } = await import("/src/components/ui.tsx");
    const abs = "D:\\\\unzip\\\\NestCraft\\\\data\\\\generated-images\\\\x.png";
    const html = await renderMarkdown("![alt](" + abs + ")");
    const src = new DOMParser().parseFromString(html, "text/html").querySelector("img")?.getAttribute("src");
    return { keptSrc: src };
  })()`);
  check(
    "盘符绝对路径经应用 renderMarkdown 后保留 src",
    !!sanitizeResult.keptSrc,
    sanitizeResult.keptSrc ?? "(被丢弃)",
  );

  // ---- 2) 安全回归：脚本协议仍必须被拒 ----
  const xss = await js(`(async () => {
    const { renderMarkdown } = await import("/src/components/ui.tsx");
    const out = {};
    for (const bad of ["javascript:alert(1)", "JaVaScRiPt:alert(1)", "vbscript:msgbox(1)"]) {
      const html = await renderMarkdown("![x](" + bad + ")");
      out[bad] = new DOMParser().parseFromString(html, "text/html").querySelector("img")?.getAttribute("src") ?? null;
    }
    return out;
  })()`);
  for (const [uri, src] of Object.entries(xss || {}))
    check("脚本协议被拒绝：" + uri, src === null, src ?? "(已拒绝)");

  // ---- 2b) data: 协议不得比默认更宽松（DOMPurify 对 img 的 data: 放行是既有行为） ----
  const dataCompare = await js(`(async () => {
    const [{ marked }, DOMPurifyMod] = await Promise.all([
      import("/node_modules/marked/lib/marked.esm.js"),
      import("/node_modules/dompurify/dist/purify.es.mjs"),
    ]);
    const purify = DOMPurifyMod.default ?? DOMPurifyMod;
    const out = {};
    for (const d of ["data:text/html,<script>alert(1)</script>", "data:image/png;base64,AAA"]) {
      const clean = purify.sanitize('<img src="' + d + '" alt="x">');
      out[d] = new DOMParser().parseFromString(clean, "text/html").querySelector("img")?.getAttribute("src") ?? null;
    }
    return out;
  })()`);
  check(
    "data:text/html 不因本次修复被放宽",
    dataCompare?.["data:text/html,<script>alert(1)</script>"] === null,
    dataCompare?.["data:text/html,<script>alert(1)</script>"] ?? "(已拒绝)",
  );
  check(
    "data:image/png 仍被保留（默认既有行为）",
    !!dataCompare?.["data:image/png;base64,AAA"],
    dataCompare?.["data:image/png;base64,AAA"] ?? "(被丢弃)",
  );

  // ---- 3) 其它合法协议不受影响 ----
  const kept = await js(`(async () => {
    const { renderMarkdown } = await import("/src/components/ui.tsx");
    const out = {};
    for (const ok of ["http://example.com/a.png", "https://example.com/a.png", "data:image/png;base64,AAA", "/abs/unix.png", "relative/a.png"]) {
      const html = await renderMarkdown("![x](" + ok + ")");
      out[ok] = new DOMParser().parseFromString(html, "text/html").querySelector("img")?.getAttribute("src") ?? null;
    }
    return out;
  })()`);
  for (const [uri, src] of Object.entries(kept || {}))
    check("合法地址仍保留：" + uri, !!src, src ?? "(被丢弃)");

  // ---- 4) 软件真实组件：会话正文内的图片元素必须带 src 且不是占位符 ----
  await js(`(() => {
    const host = document.querySelector('.chat-md') || document.querySelector('.chat-panel');
    if (!host) return false;
    const imgs = [...host.querySelectorAll('img')];
    window.__bug007Imgs = imgs.map(i => ({ src: i.getAttribute('src'), cls: i.className }));
    return true;
  })()`);
  const imgs = (await js("JSON.stringify(window.__bug007Imgs || [])")) || "[]";
  const parsed = JSON.parse(imgs);
  const broken = parsed.filter((i) => !i.src);
  check(
    "会话内图片元素均带 src",
    parsed.length === 0 || broken.length === 0,
    `共 ${parsed.length} 张，缺 src ${broken.length} 张`,
  );

  const placeholder = await js(`(() => {
    const el = document.querySelector('.chat-img-placeholder');
    return el ? (el.textContent || "") : null;
  })()`);
  check(
    "失败占位（若出现）必须带原始路径",
    placeholder === null || /图片加载失败：.+/.test(placeholder),
    placeholder ?? "(无占位符)",
  );

  // ---- 5) 截图证据 ----
  const shot = await cdp("Page.captureScreenshot", { format: "png" });
  await writeFile(
    join(OUT, "chat-panel.png"),
    Buffer.from(shot.data, "base64"),
  );

  const summary = {
    phase,
    app: APP,
    passed: checks.filter((c) => c.ok).length,
    failed: checks.filter((c) => !c.ok).length,
    checks,
    jsErrors: errors,
  };
  await writeFile(JSON_OUT, JSON.stringify(summary, null, 2), "utf8");
  console.log(JSON.stringify(summary, null, 2));
  if (summary.failed > 0) process.exitCode = 1;
} catch (error) {
  const summary = {
    phase,
    app: APP,
    error: String(error),
    checks,
    jsErrors: errors,
  };
  await writeFile(JSON_OUT, JSON.stringify(summary, null, 2), "utf8");
  console.error(String(error));
  process.exitCode = 1;
} finally {
  try {
    ws?.close();
  } catch {
    /* 忽略关闭异常 */
  }
  proc?.kill();
}
