import { mkdir, readFile, writeFile } from "node:fs/promises";
import { extname, join, resolve, sep } from "node:path";
import { createHash } from "node:crypto";
import { build } from "esbuild";
import { setTimeout as delay } from "node:timers/promises";
import { chromium } from "file:///C:/Users/gaohu/AppData/Local/npm-cache/_npx/e41f203b7505f1fb/node_modules/playwright/index.mjs";

const designOnly = process.argv.includes("--design");
const phase = designOnly ? "design" : "software";
const run = process.argv.includes("--stable") ? "-stable" : process.argv.includes("--repeat") ? "-repeat" : process.argv.includes("--final") ? "-final" : process.argv.includes("--retry") ? "-retry" : "";
const out = resolve(`docs/Test/cr144-f012/${phase}${run}`);
await mkdir(out, { recursive: true });
const assets = new Map();
if (!designOnly) {
  const built = await build({ entryPoints: ["scripts/cr144-f012-harness.tsx"], bundle: true, format: "esm", platform: "browser", target: "chrome105", outdir: "docs/tmp/cr144-f012-test", write: false, alias: { "@": resolve("src") }, logLevel: "warning" });
  assets.set("/index.html", { body: '<!doctype html><html lang="zh-CN"><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><link rel="icon" href="data:,"><link rel="stylesheet" href="/fixture.css"><div id="root"></div><script type="module" src="/fixture.js"></script></html>', contentType: "text/html" });
  for (const file of built.outputFiles) assets.set(`/fixture${extname(file.path)}`, { body: Buffer.from(file.contents), contentType: extname(file.path) === ".css" ? "text/css" : "text/javascript" });
}
const tracked = [
  "docs/UI/chat-live-stats-bug041/index.html", "docs/UI/chat-live-stats-bug041/live.js", "docs/UI/chat-live-stats-bug041/live.css",
  "docs/UI/chat-runtime-bug034/style.css", "docs/UI/workbench-v4/scrollbar.js",
  ...(!designOnly ? ["src/modules/chat/AgentStatsMenu.tsx", "src/modules/chat/chat.css", "src/modules/chat/overlay.tsx", "src/modules/chat/SubagentPanel.tsx", "src/modules/chat/MessageList.tsx", "src/modules/chat/sessionRuntime.ts", "src/components/scrollbar.ts", "src/theme/base.css", "scripts/cr144-f012-harness.tsx"] : []),
  "docs/UI/文档/UI-CR049-滚动条按需显示.md", "docs/PRD/CR-049-滚动条仅在滚动时显示.md",
];
const hashes = async () => Object.fromEntries(await Promise.all(tracked.map(async file => [file, createHash("sha256").update(await readFile(file)).digest("hex")])));
const initial = await hashes();
const origin = "http://cr144-f012.test";
const browser = await chromium.launch({ executablePath: "C:/Program Files/Google/Chrome/Application/chrome.exe", headless: true, ignoreDefaultArgs: ["--hide-scrollbars"] });
const checks = [], screenshots = [], errors = [];
let current;
try {
  for (const [width, height, theme] of [[1440, 900, "light"], [1440, 900, "dark"], [390, 844, "light"], [390, 844, "dark"]]) {
    current = { width, height, theme };
    const page = await browser.newPage({ viewport: { width, height }, deviceScaleFactor: 1 });
    page.on("pageerror", error => errors.push({ ...current, error: String(error) }));
    await page.route("**/*", async route => {
      const url = new URL(route.request().url());
      if (url.origin !== origin) return route.abort();
      const asset = assets.get(url.pathname);
      if (asset) return route.fulfill(asset);
      const prefix = url.pathname.startsWith("/ui/") ? "/public" : "";
      const root = resolve(prefix ? "public" : "docs/UI");
      const file = resolve(`.${prefix}${decodeURIComponent(url.pathname)}`);
      if (!file.startsWith(root + sep)) return route.abort();
      try { return route.fulfill({ body: await readFile(file), contentType: ({ ".html": "text/html", ".css": "text/css", ".js": "text/javascript", ".svg": "image/svg+xml", ".png": "image/png" })[extname(file)] ?? "application/octet-stream" }); }
      catch { return route.abort(); }
    });
    const check = async (name, expression) => checks.push({ ...current, name, passed: Boolean(await page.evaluate(expression)) });
    const shot = async name => {
      const file = `${theme}-${width}-${name}.png`;
      await page.screenshot({ path: join(out, file) });
      screenshots.push({ ...current, file, state: name });
    };
    const wait = expression => page.waitForFunction(expression, undefined, { timeout: 5000 });
    const scroll = async (name, selector, parent) => {
      const inspect = () => page.locator(selector).evaluate((element, parent) => {
        const ancestor = parent ? document.querySelector(parent) : null;
        return { top: element.scrollTop, max: element.scrollHeight - element.clientHeight, width: element.clientWidth, active: element.classList.contains("scrollbar-active"), parentTop: ancestor?.scrollTop, parentActive: ancestor?.classList.contains("scrollbar-active") };
      }, parent);
      await wait(`!document.querySelector(${JSON.stringify(selector)}).classList.contains('scrollbar-active')`);
      const first = await inspect();
      const direction = first.max - first.top > 180 ? 1 : -1;
      await check(`${name}静止隐藏并保留滚动空间`, `${Math.max(first.top, first.max - first.top) > 120 && !first.active}`);
      await shot(`${name}-initial`);
      const box = await page.locator(selector).boundingBox();
      const point = { x: box.x + box.width - 18, y: Math.min(height - 10, box.y + Math.min(45, box.height / 2)) };
      await page.mouse.move(point.x, point.y);
      await delay(80);
      await check(`${name}悬停不唤醒`, `!document.querySelector(${JSON.stringify(selector)}).classList.contains('scrollbar-active')`);
      await page.locator(selector).evaluate(element => {
        window.__scrollMarks = [];
        element.addEventListener("scroll", () => window.__scrollMarks.push(performance.now()), { passive: true });
      });
      await page.mouse.wheel(0, 72 * direction);
      await wait(`window.__scrollMarks.length>0&&(document.querySelector(${JSON.stringify(selector)}).scrollTop-${first.top})*${direction}>0`);
      const active = await inspect();
      await check(`${name}实际滚动显示并隔离父区`, `${active.active && (!parent || active.parentTop === first.parentTop && !active.parentActive)}`);
      await shot(`${name}-scrolling`);
      await wait("performance.now()-window.__scrollMarks.at(-1)>=220");
      await page.mouse.wheel(0, 72 * direction);
      await wait(`(document.querySelector(${JSON.stringify(selector)}).scrollTop-${active.top})*${direction}>0`);
      await wait("performance.now()-window.__scrollMarks[0]>=705&&performance.now()-window.__scrollMarks.at(-1)<655");
      await check(`${name}连续滚动续期`, `document.querySelector(${JSON.stringify(selector)}).classList.contains('scrollbar-active')`);
      await shot(`${name}-continuous`);
      const idle = await (await page.waitForFunction(({ selector, parent }) => {
        const element = document.querySelector(selector);
        if (performance.now() - window.__scrollMarks.at(-1) < 700 || element.classList.contains("scrollbar-active")) return false;
        const ancestor = parent ? document.querySelector(parent) : null;
        return { width: element.clientWidth, parentTop: ancestor?.scrollTop, parentActive: ancestor?.classList.contains("scrollbar-active") };
      }, { selector, parent }, { timeout: 5000 })).jsonValue();
      checks.push({ ...current, name: `${name}停止隐藏且宽度不变`, passed: idle.width === first.width && (!parent || idle.parentTop === first.parentTop && !idle.parentActive), before: first, after: idle });
      await shot(`${name}-idle`);
    };
    if (designOnly) {
      await page.goto(`${origin}/docs/UI/仿真原型UI.html?design=cli-live-stats`, { waitUntil: "load" });
      await page.selectOption("#scenario", "matrix");
      await page.evaluate(theme => { document.documentElement.dataset.theme = theme; }, theme);
      await page.locator("#agent-trigger").click();
      await check("顶部列表无额外派发详情或原始展开", "!document.querySelector('#agent-menu details')&&!document.querySelector('#agent-menu').textContent.includes('派发详情')&&document.querySelectorAll('.agent-row').length===8");
      await check("可用记录仍有子会话入口、纯历史仅显示状态", "document.querySelectorAll('.agent-row[data-agent]').length===7&&document.querySelectorAll('div.agent-row').length===1&&!document.querySelector('div.agent-row').querySelector('svg')");
      await shot("menu-matrix");
      await page.mouse.move(2, height - 2);
      await delay(240);
      await check("鼠标离开关闭", "document.querySelector('#agent-menu').hidden");
      await page.locator("#agent-trigger").click();
      await page.keyboard.press("Escape");
      await check("Escape关闭且焦点回原入口", "document.querySelector('#agent-menu').hidden&&document.activeElement===document.querySelector('#agent-trigger')");
      await page.locator("#agent-trigger").click();
      await page.locator("#draft").click();
      await check("外点关闭不影响输入", "document.querySelector('#agent-menu').hidden&&document.activeElement===document.querySelector('#draft')");
      await page.locator("#draft").fill("主会话合成草稿\n中文输入与选区保持");
      await page.evaluate(() => { const draft = document.querySelector("#draft"); draft.setSelectionRange(1, 7, "backward"); window.__draftNode = draft; window.__draftText = draft.value; });
      for (const [index, text] of [[0, "正在核验"], [1, "已完成核验"], [2, "命令退出码"], [3, "用户已停止"], [4, "等待审批"], [5, "没有过程事件"], [6, "记录已不可用"]]) {
        await page.locator("#agent-trigger").click();
        await page.locator(`[data-agent="${index}"]`).click();
        await check(`只读状态${index}和返回可读`, `!document.querySelector('.child-view').hidden&&document.querySelector('#child-output').textContent.includes(${JSON.stringify(text)})`);
        await shot(`detail-${index}`);
        await page.locator('.child-view [data-back]').first().click();
        await check(`只读状态${index}返回保持草稿节点和反选区`, "window.__draftNode===document.querySelector('#draft')&&window.__draftText===document.querySelector('#draft').value&&document.querySelector('#draft').selectionStart===1&&document.querySelector('#draft').selectionEnd===7&&document.querySelector('#draft').selectionDirection==='backward'&&document.querySelector('#agent-menu').hidden");
      }
      await page.selectOption("#scenario", "long");
      await page.locator("#agent-trigger").click();
      await scroll("menu-list", ".agent-list", ".conversation:not(.child-view) .messages");
      await page.mouse.move(2, height - 2);
      await delay(240);
      await page.evaluate(() => { const main = document.querySelector('.conversation:not(.child-view) .messages'); document.querySelector('.process').open = true; main.scrollTop = 0; });
      await delay(750);
      await scroll("messages", ".conversation:not(.child-view) .messages");
      await page.locator("#agent-trigger").click();
      await page.locator('[data-agent="1"]').click();
      await page.locator('.child-view details.raw summary').click();
      await scroll("nested-raw", "#child-raw", ".child-view .messages");
    } else {
      await page.goto(`${origin}/index.html`, { waitUntil: "load" });
      await wait("window.__cr141F012&&document.querySelector('.chat-turn-process')");
      await page.evaluate(theme => { document.documentElement.dataset.theme = theme; document.querySelector('.chat-turn-process').open = true; }, theme);
      checks.push(...(await page.evaluate("window.__cr141F012.logic()")).map(item => ({ ...current, ...item })));
      await page.locator(".chat-count-btn").click();
      await check("无内嵌派发详情和新增按钮", "!document.querySelector('.chat-agent-dispatch-detail')&&!document.querySelector('[data-chat-overlay=agents]').textContent.includes('派发详情')&&document.querySelectorAll('.chat-agent-row').length===5");
      await check("有效运行可进入、无运行和历史记录不伪造入口", "document.querySelectorAll('button.chat-agent-row').length===1&&document.querySelectorAll('div.chat-agent-row').length===4");
      await shot("menu-base");
      await page.mouse.move(2, height - 2);
      await delay(240);
      await check("鼠标离开关闭", "!document.querySelector('[data-chat-overlay=agents]')");
      await page.locator(".chat-count-btn").click();
      await page.keyboard.press("Escape");
      await check("Escape关闭并恢复入口焦点", "!document.querySelector('[data-chat-overlay=agents]')&&document.activeElement===document.querySelector('.chat-count-btn')");
      await page.locator(".chat-count-btn").click();
      await page.locator("textarea").click();
      await check("外点关闭不阻止输入目标", "!document.querySelector('[data-chat-overlay=agents]')&&document.activeElement===document.querySelector('textarea')");
      await page.locator("textarea").fill("主会话合成草稿\n中文输入与选区保持");
      await page.evaluate(() => { const draft = document.querySelector("textarea"); draft.setSelectionRange(1, 7, "backward"); window.__draftNode = draft; window.__draftText = draft.value; window.__msgNode = document.querySelector('.chat-msgs'); window.__msgTop = window.__msgNode.scrollTop; });
      await page.locator(".chat-count-btn").click();
      await page.locator("button.chat-agent-row").click();
      await wait("document.querySelector('.chat-agent-panel')");
      await check("既有行进入对应只读子会话", "document.querySelector('.chat-agent-panel').textContent.includes('复核结果')&&!document.querySelector('[data-chat-overlay=agents]')");
      await shot("detail-running");
      await page.locator('[aria-label="返回主会话"]').click();
      await check("只读返回保持草稿反选区和消息滚动", "window.__draftNode===document.querySelector('textarea')&&window.__draftText===document.querySelector('textarea').value&&document.querySelector('textarea').selectionStart===1&&document.querySelector('textarea').selectionEnd===7&&document.querySelector('textarea').selectionDirection==='backward'&&window.__msgNode===document.querySelector('.chat-msgs')&&window.__msgTop===document.querySelector('.chat-msgs').scrollTop&&!document.querySelector('[data-chat-overlay=agents]')");
      await page.evaluate("window.__cr141F012.matrix()");
      await page.locator(".chat-count-btn").click();
      await check("运行成功失败停止待审无事件历史和失效代次共存", "document.querySelectorAll('.chat-agent-row').length===8&&document.querySelectorAll('button.chat-agent-row').length===6&&!document.querySelector('.chat-agent-dispatch-detail')");
      await shot("menu-matrix");
      await page.keyboard.press("Escape");
      for (const title of ["运行任务", "成功任务", "失败任务", "停止任务", "待审任务", "无事件任务"]) {
        await page.locator(".chat-count-btn").click();
        await page.getByRole("button", { name: `查看子会话 ${title}`, exact: true }).click();
        await check(`${title}既有只读详情可读`, `document.querySelector('.chat-agent-panel').textContent.includes(${JSON.stringify(title)})`);
        await shot(`detail-${title}`);
        await page.locator('[aria-label="返回主会话"]').click();
      }
      await page.evaluate("window.__cr141F012.expired()");
      await wait("document.querySelector('.chat-agent-missing')");
      await check("失效记录显示原因及返回", "document.querySelector('.chat-agent-panel').textContent.includes('记录已不可用')");
      await shot("detail-expired");
      await page.locator('[aria-label="返回主会话"]').click();
      await page.evaluate("window.__cr141F012.long()");
      await wait("document.querySelectorAll('.chat-agent-event').length===21");
      await page.locator(".chat-count-btn").click();
      await scroll("menu-list", ".chat-drop-list", ".chat-msgs");
      await page.keyboard.press("Escape");
      await page.evaluate(() => { document.querySelector('.chat-turn-process').open = true; document.querySelector('.chat-msgs').scrollTop = 0; });
      await delay(750);
      await scroll("messages", ".chat-msgs");
      const draftWidth = await page.locator("textarea").evaluate(draft => draft.getBoundingClientRect().width);
      await page.evaluate("window.__cr141F012.detail('long-result')");
      await wait("document.querySelector('.chat-agent-panel .chat-msgs')");
      await scroll("child-messages", ".chat-agent-panel .chat-msgs");
      await page.locator('[aria-label="返回主会话"]').click();
      await wait(`document.querySelector('textarea').getBoundingClientRect().width===${draftWidth}`);
      await page.evaluate(() => { const draft = document.querySelector("textarea"); draft.value = Array.from({ length: 30 }, (_, index) => `草稿行${index + 1}`).join("\n"); draft.focus({ preventScroll: true }); draft.setSelectionRange(1, 7, "backward"); });
      await scroll("draft", "textarea");
      await check("输入原生反选区保持", "document.activeElement===document.querySelector('textarea')&&document.querySelector('textarea').selectionStart===1&&document.querySelector('textarea').selectionEnd===7&&document.querySelector('textarea').selectionDirection==='backward'");
    }
    await check("视口没有新增横向溢出", `document.documentElement.scrollWidth===${width}`);
    await page.close();
  }
} catch (error) {
  errors.push({ ...current, error: String(error), stack: error.stack });
} finally {
  await browser.close();
}
const final = await hashes();
const changed = tracked.filter(file => initial[file] !== final[file]);
const report = { phase, executedAt: new Date().toISOString(), browser: browser.version(), checks, screenshots, errors, initialHashes: initial, finalHashes: final, changed, passed: checks.filter(item => item.passed).length, failed: checks.filter(item => !item.passed).length };
await writeFile(join(out, "results.json"), JSON.stringify(report, null, 2));
console.log(JSON.stringify({ phase, passed: report.passed, failed: report.failed, errors, changed, screenshots: screenshots.length, report: join(out, "results.json") }, null, 2));
if (report.failed || errors.length || changed.length) process.exitCode = 1;
