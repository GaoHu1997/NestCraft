import assert from "node:assert/strict";
import { mkdir, readFile, writeFile } from "node:fs/promises";
import { resolve, join, extname, sep } from "node:path";
import { createHash } from "node:crypto";
import { build } from "esbuild";
import { setTimeout as delay } from "node:timers/promises";
import { chromium } from "file:///C:/Users/gaohu/AppData/Local/npm-cache/_npx/e41f203b7505f1fb/node_modules/playwright/index.mjs";

const before = process.argv.includes("--before");
const phase = before ? "before" : "after";
const out = resolve(`docs/Test/cr141-f012/waitstate/${phase}`);
await mkdir(out, { recursive: true });
const built = await build({ entryPoints: ["scripts/cr141-f012-waitstate-harness.tsx"], bundle: true, format: "esm", platform: "browser", target: "chrome105", outdir: "docs/tmp/cr141-f012-waitstate-bundle", write: false, alias: { "@": resolve("src") }, logLevel: "silent" });
const origin = "http://cr141-f012-waitstate.test";
const html = '<!doctype html><html lang="zh-CN"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><link rel="icon" href="data:,"><link rel="stylesheet" href="/fixture.css"></head><body><div id="root"></div><script type="module" src="/fixture.js"></script></body></html>';
const assets = new Map([
  ["/index.html", { body: html, contentType: "text/html" }],
  ...built.outputFiles.map(file => [`/fixture${extname(file.path)}`, { body: Buffer.from(file.contents), contentType: extname(file.path) === ".css" ? "text/css" : "text/javascript" }]),
  ...await Promise.all(["icon-sprite.svg", "brand-icons/codex.svg", "brand-icons/claude.svg", "brand-icons/grok.svg"].map(async file => [`/ui/${file}`, { body: await readFile(`public/ui/${file}`), contentType: "image/svg+xml" }])),
]);
const resources = [
  "src/modules/chat/MessageList.tsx", "src/components/scrollbar.ts", "scripts/cr141-f012-waitstate-harness.tsx",
  "docs/UI/chat-feedback-cr141/index.html", "docs/UI/chat-feedback-cr141/design.js", "docs/UI/chat-feedback-cr141/style.css",
  "docs/UI/文档/UI-CR049-滚动条按需显示.md", "docs/PRD/CR-049-滚动条仅在滚动时显示.md",
];
const hashes = () => Promise.all(resources.map(async file => [file, createHash("sha256").update(await readFile(file)).digest("hex")])).then(Object.fromEntries);
const initialHashes = await hashes();
const browser = await chromium.launch({ executablePath: "C:/Program Files/Google/Chrome/Application/chrome.exe", headless: true, ignoreDefaultArgs: ["--hide-scrollbars"] });
const browserVersion = browser.version();
const results = [], screenshots = [], exceptions = [];
let current;
try {
  for (const [width, height, theme] of [[1440, 900, "light"], [1440, 900, "dark"], [390, 844, "light"], [390, 844, "dark"]]) {
    current = { width, height, theme };
    const page = await browser.newPage({ viewport: { width, height }, deviceScaleFactor: 1 });
    page.on("pageerror", error => exceptions.push({ ...current, message: String(error) }));
    await page.route("**/*", async route => {
      const url = new URL(route.request().url());
      const asset = url.origin === origin ? assets.get(url.pathname) : null;
      if (asset) return route.fulfill(asset);
      if (url.origin === origin && url.pathname.startsWith("/docs/UI/")) {
        const root = resolve("docs/UI");
        const file = resolve("." + decodeURIComponent(url.pathname));
        if (file.startsWith(root + sep)) {
          try { return route.fulfill({ body: await readFile(file), contentType: ({ ".html": "text/html", ".js": "text/javascript", ".css": "text/css", ".svg": "image/svg+xml", ".png": "image/png" })[extname(file)] ?? "application/octet-stream" }); } catch { /* 只允许现有本地设计资源。 */ }
        }
      }
      return route.abort();
    });
    const check = async (name, expression) => results.push({ name, passed: Boolean(await page.evaluate(expression)), ...current });
    const shot = async (name, locator) => {
      const file = `${theme}-${width}-${name}.png`;
      if (locator) await locator.screenshot({ path: join(out, file) });
      else await page.screenshot({ path: join(out, file) });
      screenshots.push({ file, state: name, ...current });
    };
    await page.goto(`${origin}/index.html`, { waitUntil: "commit" });
    await page.waitForFunction(() => window.__cr141Waitstate && document.querySelector(".chat-agent-event"));
    await page.evaluate(theme => { document.documentElement.dataset.theme = theme; document.querySelector(".chat-turn-process").open = true; }, theme);
    results.push(...(await page.evaluate(() => window.__cr141Waitstate.logic())).map(row => ({ ...row, ...current })));
    const target = '.chat-agent-event[data-agent-id="grok-agent"]';
    await page.waitForFunction(() => [...document.querySelectorAll(".cli-logo img")].every(img => img.complete && img.naturalWidth > 0));
    await check("正式子卡与输入区都表示真实待审", `document.querySelector(${JSON.stringify(target)}+' .chat-agent-state').textContent==='等待审批'&&document.querySelector('.chat-composer-approval h3').textContent==='等待你的审批'`);
    await check("待审仍保留Grok实际身份和其他完成卡", `document.querySelector(${JSON.stringify(target)}+' .cli-logo').dataset.cli==='grok'&&document.querySelectorAll('.chat-agent-state[data-agent-tone="good"]').length===2`);
    await shot("software-pending");
    await shot("software-pending-process", page.locator(".chat-turn-process"));
    if (!before) {
      await page.evaluate(() => { const draft = document.querySelector("textarea"); draft.focus({ preventScroll: true }); draft.setSelectionRange(2, 6, "backward"); window.__waitDraft = draft; window.__waitDraftValue = draft.value; });
      const preserved = "window.__waitDraft===document.querySelector('textarea')&&window.__waitDraft.value===window.__waitDraftValue&&window.__waitDraft.selectionStart===2&&window.__waitDraft.selectionEnd===6&&window.__waitDraft.selectionDirection==='backward'&&document.activeElement===window.__waitDraft";
      for (const status of ["allowed", "denied", "cancelled"]) {
        await page.evaluate(status => window.__cr141Waitstate.settle(status), status);
        await page.waitForFunction(selector => document.querySelector(selector + " .chat-agent-state").textContent === "运行中", target);
        await check(`正式审批${status}撤销等待且保留原生编辑状态`, preserved);
        await shot(`software-${status}`);
        await page.evaluate(() => window.__cr141Waitstate.resume());
        await page.waitForFunction(selector => document.querySelector(selector + " .chat-agent-state").textContent === "等待审批", target);
      }
      await page.evaluate(() => window.__cr141Waitstate.stop());
      await page.waitForFunction(selector => document.querySelector(selector + " .chat-agent-state").textContent === "运行中", target);
      await check("正式父轮结束不留下待审投影且草稿保持", preserved);
      await page.evaluate(() => window.__cr141Waitstate.resume());
      await page.waitForFunction(selector => document.querySelector(selector + " .chat-agent-state").textContent === "等待审批", target);
      await page.evaluate(() => window.__cr141Waitstate.sibling());
      await page.waitForFunction(() => document.querySelector('.chat-agent-event[data-agent-id="other-agent"]'));
      await check("正式并行子运行保持自身运行态", "document.querySelector('.chat-agent-event[data-agent-id=other-agent] .chat-agent-state').textContent==='运行中'");
      await page.evaluate(selector => { const target = document.querySelector(selector); target.open = true; target.querySelector(".chat-agent-raw").open = true; target.querySelector("pre").scrollIntoView({ block: "center" }); }, target);
      const cdp = await page.context().newCDPSession(page);
      const scroll = async (name, selector, parent) => {
        const inspect = () => page.locator(selector).evaluate((el, parent) => { const ancestor = parent ? document.querySelector(parent) : null; return { top: el.scrollTop, max: el.scrollHeight - el.clientHeight, width: el.clientWidth, active: el.classList.contains("scrollbar-active"), parentTop: ancestor?.scrollTop, parentActive: ancestor?.classList.contains("scrollbar-active") }; }, parent);
        await page.waitForFunction(selector => !document.querySelector(selector).classList.contains("scrollbar-active"), selector);
        const first = await inspect();
        const direction = first.max - first.top > 150 ? 1 : -1;
        const point = await page.locator(selector).evaluate(el => { const r = el.getBoundingClientRect(); return { x: r.right - 16, y: r.top + Math.min(50, r.height / 2) }; });
        await check(`${name}初始静止隐藏并保持滚动`, `${Math.max(first.top, first.max - first.top) > 150 && !first.active}`);
        await shot(`${name}-initial`);
        await cdp.send("Input.dispatchMouseEvent", { type: "mouseMoved", ...point });
        await delay(80);
        await check(`${name}静止悬停不唤醒`, `!document.querySelector(${JSON.stringify(selector)}).classList.contains('scrollbar-active')`);
        const wheel = () => cdp.send("Input.dispatchMouseEvent", { type: "mouseWheel", ...point, deltaX: 0, deltaY: 70 * direction });
        await wheel();
        await page.waitForFunction(({ selector, first, direction }) => (document.querySelector(selector).scrollTop - first) * direction > 0, { selector, first: first.top, direction });
        const active = await inspect();
        await check(`${name}实际滚动显示并隔离嵌套父区`, `${active.active && (!parent || active.parentTop === first.parentTop && !active.parentActive)}`);
        await shot(`${name}-scrolling`);
        await delay(350); await wheel();
        await delay(400);
        await check(`${name}连续滚动保持显示`, `document.querySelector(${JSON.stringify(selector)}).classList.contains('scrollbar-active')`);
        await shot(`${name}-continuous`);
        await page.waitForFunction(selector => !document.querySelector(selector).classList.contains("scrollbar-active"), selector);
        const idle = await inspect();
        await check(`${name}停止隐藏宽度及原生编辑状态保持`, `${!idle.active && idle.width === first.width}&&${preserved}`);
        await shot(`${name}-idle`);
      };
      await delay(800);
      await scroll("software-raw", `${target} .chat-agent-raw pre`, ".chat-msgs");
      await page.evaluate(() => window.__cr141Waitstate.long());
      await page.waitForFunction(() => document.querySelectorAll(".chat-agent-event").length === 28);
      await page.evaluate(() => { document.querySelector(".chat-turn-process").open = true; document.querySelector(".chat-msgs").scrollTop = 0; });
      await delay(800);
      await scroll("software-messages", ".chat-msgs");
      // 由唯一公开入口查看相同主题、视口与三子任务待审样例。
      await page.goto(`${origin}/docs/UI/${encodeURIComponent("仿真原型UI.html")}?design=chat-feedback-cr141`, { waitUntil: "commit" });
      await page.waitForFunction(() => window.cr141Design && document.querySelector(".agent-card"));
      await page.evaluate(theme => { document.documentElement.dataset.theme = theme; const el = document.querySelector("#scenario"); el.value = "pending"; el.dispatchEvent(new Event("change", { bubbles: true })); }, theme);
      await page.waitForFunction(() => [...document.querySelectorAll(".cli-mark img")].every(img => img.complete && img.naturalWidth > 0));
      await check("同样例v4采用目标状态和品牌顺序", "[...document.querySelectorAll('.agent-card .state')].map(el=>el.textContent).join(',')==='已完成,已完成,等待审批'");
      await shot("design-pending");
      await shot("design-pending-process", page.locator(".dispatch-process"));
      await page.evaluate(() => { const el = document.querySelector('.agent-card[data-cli="grok"]'); el.open = true; el.querySelector(".raw").open = true; el.querySelector("pre").scrollIntoView({ block: "center" }); });
      const rawSelector = '.agent-card[data-cli="grok"] .raw pre';
      // scrollIntoView 的原生 scroll 在下一帧派发；先等待该轮真实活动结算，再测试嵌套。
      await delay(850);
      await page.waitForFunction(selector => !document.querySelector(selector).classList.contains("scrollbar-active"), rawSelector);
      await page.waitForFunction(() => !document.querySelector(".messages").classList.contains("scrollbar-active"));
      const rawInitial = await page.locator(rawSelector).evaluate(el => ({ width: el.clientWidth, top: el.scrollTop, parentTop: document.querySelector(".messages").scrollTop }));
      await shot("design-raw-initial");
      const point = await page.locator(rawSelector).evaluate(el => { const r = el.getBoundingClientRect(); return { x: r.right - 16, y: r.top + 50 }; });
      await cdp.send("Input.dispatchMouseEvent", { type: "mouseWheel", ...point, deltaY: 70, deltaX: 0 });
      await page.waitForFunction(selector => document.querySelector(selector).scrollTop > 0, rawSelector);
      const rawActive = await page.locator(rawSelector).evaluate(el => ({ top: el.scrollTop, active: el.classList.contains("scrollbar-active"), parentTop: document.querySelector(".messages").scrollTop, parentActive: document.querySelector(".messages").classList.contains("scrollbar-active") }));
      results.push({ name: "同条件设计原始区实际滚动且隔离父区", passed: rawActive.active && !rawActive.parentActive && rawActive.parentTop === rawInitial.parentTop, initial: rawInitial, actual: rawActive, point, ...current });
      await shot("design-raw-scrolling");
      await delay(350);
      await cdp.send("Input.dispatchMouseEvent", { type: "mouseWheel", ...point, deltaY: 70, deltaX: 0 });
      await delay(400);
      await check("同条件设计原始区连续滚动显示", `document.querySelector(${JSON.stringify(rawSelector)}).classList.contains('scrollbar-active')`);
      await shot("design-raw-continuous");
      await page.waitForFunction(selector => !document.querySelector(selector).classList.contains("scrollbar-active"), rawSelector);
      await check("同条件设计停止隐藏且宽度保持", `!document.querySelector(${JSON.stringify(rawSelector)}).classList.contains('scrollbar-active')&&document.querySelector(${JSON.stringify(rawSelector)}).clientWidth===${rawInitial.width}`);
      await shot("design-raw-idle");
    }
    await page.close();
  }
} catch (error) {
  results.push({ name: "验证流程执行", passed: false, ...current, error: String(error.stack ?? error) });
} finally {
  await browser.close();
  const finalHashes = await hashes();
  results.push({ name: "页面没有JS异常", passed: exceptions.length === 0 });
  results.push({ name: "采用资源验证期间保持同一版本", passed: JSON.stringify(initialHashes) === JSON.stringify(finalHashes) });
  await writeFile(join(out, "results.json"), JSON.stringify({ phase, date: new Date().toISOString(), browserVersion, environment: "Windows / Chrome / 100% / DPR1 / 原生滚动条 / 合成数据", results, exceptions, screenshots, initialHashes, finalHashes }, null, 2));
  console.log(JSON.stringify({ phase, passed: results.filter(row => row.passed).length, failed: results.filter(row => !row.passed), screenshots: screenshots.length, exceptions }));
}
if (!before) assert.ok(results.every(row => row.passed), "F012等待投影存在失败，详见results.json");
