import assert from "node:assert/strict";
import { mkdir, readFile, writeFile } from "node:fs/promises";
import { extname, join, resolve } from "node:path";
import { createHash } from "node:crypto";
import { build } from "esbuild";
import { setTimeout as delay } from "node:timers/promises";
import { chromium } from "file:///C:/Users/gaohu/AppData/Local/npm-cache/_npx/e41f203b7505f1fb/node_modules/playwright/index.mjs";

const phase = process.argv.includes("--before") ? "before" : "after";
const phaseFolder = phase === "before" ? process.argv.includes("--dynamic") ? "before-dynamic" : "before-expanded" : "after";
// 保留前任21项原始修前证据；扩展反例使用独立目录。
const out = resolve(`docs/Test/cr141-f012/${phaseFolder}`);
await mkdir(out, { recursive: true });
const built = await build({ entryPoints: ["scripts/cr141-f012-harness.tsx"], bundle: true, format: "esm", platform: "browser", target: "chrome105", outdir: "docs/tmp/cr141-f012-bundle", write: false, alias: { "@": resolve("src") }, logLevel: "warning" });
const html = '<!doctype html><html lang="zh-CN"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><link rel="icon" href="data:,"><link rel="stylesheet" href="/cr141-f012-harness.css"></head><body><div id="root"></div><script type="module" src="/cr141-f012-harness.js"></script></body></html>';
const origin = "http://cr141-f012.test";
const assets = new Map([
  ["/index.html", { body: html, contentType: "text/html" }],
  ...built.outputFiles.map(file => {
    const ext = extname(file.path);
    return [`/cr141-f012-harness${ext}`, { body: Buffer.from(file.contents), contentType: ext === ".css" ? "text/css" : "text/javascript" }];
  }),
  ...await Promise.all(["icon-sprite.svg", "brand-icons/codex.svg", "brand-icons/claude.svg", "brand-icons/grok.svg"].map(async file => [
    `/ui/${file}`, { body: await readFile(`public/ui/${file}`), contentType: "image/svg+xml" },
  ])),
]);
const resources = [
  "src/modules/chat/MessageList.tsx", "src/modules/chat/AgentStatsMenu.tsx", "src/modules/chat/SubagentPanel.tsx", "src/modules/chat/sessionRuntime.ts",
  "src/modules/chat/chat.css", "src/modules/chat/message-zcode.css", "src/components/scrollbar.ts", "src/theme/base.css",
  "docs/UI/chat-feedback-cr141/index.html", "docs/UI/chat-feedback-cr141/style.css", "docs/UI/chat-feedback-cr141/design.js",
  "docs/UI/文档/UI-CR049-滚动条按需显示.md", "docs/PRD/CR-049-滚动条仅在滚动时显示.md",
];
const hashes = async () => Object.fromEntries(await Promise.all(resources.map(async file => [file, createHash("sha256").update(await readFile(file)).digest("hex")])));
const initialHashes = await hashes();
const browser = await chromium.launch({ executablePath: "C:/Program Files/Google/Chrome/Application/chrome.exe", headless: true, ignoreDefaultArgs: ["--hide-scrollbars"] });
const browserVersion = browser.version();
const results = [], exceptions = [], screenshots = [];
let current, page, session;
try {
  const cdp = (method, params = {}) => session.send(method, params);
  const js = expression => page.evaluate(expression);
  const check = async (name, expression) => { const passed = Boolean(await js(expression)); results.push({ name, passed, ...current }); return passed; };
  const shot = async name => {
    const file = `${current.theme}-${current.width}-${name}.png`;
    await page.screenshot({ path: join(out, file) });
    screenshots.push({ file, ...current, state: name });
  };
  for (const [width, height, theme] of [[1440, 900, "light"], [1440, 900, "dark"], [390, 844, "light"], [390, 844, "dark"]]) {
    current = { width, height, theme };
    page = await browser.newPage({ viewport: { width, height }, deviceScaleFactor: 1 });
    page.on("pageerror", error => exceptions.push({ ...current, message: String(error) }));
    await page.route("**/*", route => {
      const url = new URL(route.request().url());
      const asset = url.origin === origin ? assets.get(url.pathname) : null;
      return asset ? route.fulfill(asset) : route.abort();
    });
    session = await page.context().newCDPSession(page);
    await page.goto(`${origin}/index.html`, { waitUntil: "commit", timeout: 15000 });
    await page.waitForFunction(() => window.__cr141F012 && document.querySelector(".chat-turn-process"), undefined, { timeout: 15000 });
    await js(`document.documentElement.dataset.theme=${JSON.stringify(theme)};document.querySelector('.chat-turn-process').open=true;true`);
    results.push(...(await js("window.__cr141F012.logic()")).map(row => ({ ...row, ...current })));
    for (let attempt = 0; attempt < 30 && !await js("[...document.querySelectorAll('.chat-agent-cli-mark img')].every(e=>e.complete&&e.naturalWidth>0)"); attempt++) await delay(100);
    await delay(800);
    await check("同次五卡保持独立", "document.querySelectorAll('.chat-agent-event').length===5");
    await check("创建/启动失败/运行/真实差异四个品牌立即显示", "document.querySelectorAll('.chat-agent-cli-mark').length===4 && [...document.querySelectorAll('.chat-agent-cli-mark')].map(e=>e.querySelector('.cli-logo')?.dataset.cli).join(',')==='codex,claude,grok,codex'");
    await check("目标与实际差异可读且未知旧记录通用", "document.querySelector('[data-parent-tool-id=difference] .chat-agent-meta').textContent.includes('Grok') && !document.querySelectorAll('.chat-agent-event')[3].querySelector('.chat-agent-cli-mark')");
    await check("无横向溢出且品牌图片已加载", `document.documentElement.scrollWidth===${width} && [...document.querySelectorAll('.chat-agent-cli-mark img')].every(e=>e.complete&&e.naturalWidth>0)`);
    await shot("cards");
    await js("document.querySelector('[data-parent-tool-id=difference]').open=true;true");
    await check("差异展开保留明确提示和目标Logo", "(()=>{const row=document.querySelector('[data-parent-tool-id=difference]');return row.querySelector('.chat-agent-cli-difference').getBoundingClientRect().height>0&&row.querySelector('.chat-agent-cli-difference').textContent.includes('Grok 不符')&&row.querySelector('.cli-logo').dataset.cli==='codex'})()");
    await shot("cards-difference");
    await js("document.querySelector('[data-parent-tool-id=difference]').open=false;true");
    await js("document.querySelector('.chat-count-btn').click();true"); await delay(100);
    await check("顶部目标品牌与过程卡一致", "document.querySelectorAll('.chat-agent-row .cli-logo').length===4 && [...document.querySelectorAll('.chat-agent-row .cli-logo')].map(e=>e.dataset.cli).join(',')==='codex,claude,grok,codex'");
    await check("顶部明确目标与实际身份差异", "[...document.querySelectorAll('.chat-agent-row')].find(e=>e.textContent.includes('身份差异示例')).textContent.includes('Grok')");
    await shot("menu");
    await js("document.querySelector('.chat-agent-row[aria-label=\"查看派发 检查代码\"]').click();true");
    await check("未启动的列表详情保留目标与原参数、结果", "(()=>{const row=document.querySelector('.chat-agent-dispatch-detail');return row?.querySelector('.cli-logo')?.dataset.cli==='claude'&&row.querySelector('[aria-label=\"原始调用参数\"]').textContent.includes('检查代码')&&row.querySelector('[aria-label=\"原始调用结果\"]').textContent.includes('CLI 配置不可用')})()");
    await shot("menu-launch-failed");
    await js("document.querySelector('.chat-count-btn').click();const e=document.querySelector('.chat-agent-event');e.open=true;e.querySelector('.chat-agent-raw').open=true;e.querySelector('.chat-agent-raw pre').scrollIntoView({block:'center'});const t=document.querySelector('textarea');t.value='保留草稿与选区'+Array.from({length:12},(_,i)=>String.fromCharCode(10)+'合成草稿 '+(i+1)).join('');t.focus({preventScroll:true});t.setSelectionRange(1,3);window.__draft=t;window.__draftValue=t.value;true");
    await delay(800);
    const draftPreserved = "window.__draft===document.querySelector('textarea')&&window.__draft.value===window.__draftValue&&window.__draft.selectionStart===1&&window.__draft.selectionEnd===3";
    const verifyScroll = async ({ name, selector, parent, focus = false, useRightMargin = false }) => {
      const el = `document.querySelector(${JSON.stringify(selector)})`;
      const ancestor = parent ? `document.querySelector(${JSON.stringify(parent)})` : "null";
      const snapshot = () => js(`(()=>{const el=${el}, parent=${ancestor};return {width:el.clientWidth,top:el.scrollTop,max:el.scrollHeight-el.clientHeight,active:el.classList.contains('scrollbar-active'),parentTop:parent?.scrollTop,parentActive:parent?.classList.contains('scrollbar-active')}})()`);
      const point = await js(`(()=>{const r=${el}.getBoundingClientRect();return {x:${useRightMargin ? "r.right-14" : "r.left+20"},y:r.top+45}})()`);
      await page.waitForFunction(`!${el}.classList.contains('scrollbar-active')`, undefined, { timeout: 5000 });
      const first = await snapshot();
      const direction = first.max - first.top >= 160 ? 1 : -1;
      await check(`${name}初始隐藏且有原生滚动空间`, `${Math.max(first.top, first.max - first.top) >= 160 && !first.active}`);
      await shot(`${name}-initial`);
      await cdp("Input.dispatchMouseEvent", { type: "mouseMoved", ...point }); await delay(80);
      await check(`${name}只悬停不显示`, `!${el}.classList.contains('scrollbar-active')`);
      const wheel = () => cdp("Input.dispatchMouseEvent", { type: "mouseWheel", ...point, deltaX: 0, deltaY: 75 * direction });
      await js(`(()=>{const el=${el};window.__f012ScrollTimes=[];el.addEventListener('scroll',()=>window.__f012ScrollTimes.push(performance.now()),{passive:true});return true})()`);
      await wheel(); await page.waitForFunction(`(${el}.scrollTop-${first.top})*${direction}>0`, undefined, { timeout: 3000 });
      const active = await snapshot();
      await check(`${name}实际滚动显示且嵌套隔离`, `${active.active && (!parent || !active.parentActive && active.parentTop === first.parentTop)}`);
      await shot(`${name}-scrolling`);
      await delay(200);
      await wheel(); await page.waitForFunction(`(${el}.scrollTop-${active.top})*${direction}>0`, undefined, { timeout: 3000 });
      await page.waitForFunction("window.__f012ScrollTimes.length>=2&&performance.now()-window.__f012ScrollTimes[0]>=720&&performance.now()-window.__f012ScrollTimes.at(-1)<620", undefined, { timeout: 2500 });
      await check(`${name}连续滚动重置700ms`, `${el}.classList.contains('scrollbar-active')`);
      await shot(`${name}-continuous`);
      await delay(700);
      const idle = await snapshot();
      await check(`${name}停止隐藏、宽度与父位置保持`, `${!idle.active && idle.width === first.width && (!parent || idle.parentTop === first.parentTop && !idle.parentActive)}`);
      if (focus) await check(`${name}原生草稿焦点选区保持`, `${draftPreserved}&&document.activeElement===window.__draft`);
      await shot(`${name}-idle`);
    };
    await verifyScroll({ name: "raw", selector: ".chat-agent-raw pre", parent: ".chat-msgs", focus: true });
    await verifyScroll({ name: "draft", selector: "textarea", focus: true });
    await js("window.__cr141F012.reload();true"); await delay(100);
    await check("快照刷新不重复品牌/调用且保留草稿节点", "document.querySelectorAll('.chat-agent-event').length===5&&document.querySelectorAll('.chat-agent-cli-mark').length===4&&window.__draft===document.querySelector('textarea')");
    for (const [id, cli, text] of [[true, "grok", "Grok"], ["created", "claude", "请求目标"], ["stopped", "claude", "已停止"], ["difference", "codex", "Grok"], ["codex-native:fixture", "codex", "尚未确认启动"], ["unknown", null, "CLI 未知"]]) {
      await js(`window.__cr141F012.detail(${JSON.stringify(id)});true`); await delay(120);
      await check(`只读详情 ${id} 身份与状态准确`, `document.querySelector('.chat-agent-meta-bar .cli-logo')?.dataset.cli===${cli === null ? "undefined" : JSON.stringify(cli)}&&document.querySelector('.chat-agent-panel').textContent.includes(${JSON.stringify(text)})`);
      await shot(`detail-${id === true ? "running" : String(id).replaceAll(":", "-")}`);
    }
    await js("window.__cr141F012.detail(false);window.__cr141F012.long();true");
    await page.waitForFunction(() => document.querySelectorAll(".chat-agent-event").length === 21);
    await js("document.querySelector('.chat-turn-process').open=true;document.querySelector('.chat-msgs').scrollTop=0;const t=document.querySelector('textarea');t.focus({preventScroll:true});t.setSelectionRange(1,3);true"); await delay(800);
    await verifyScroll({ name: "messages", selector: ".chat-msgs", focus: true, useRightMargin: true });
    await js("document.querySelector('.chat-count-btn').click();true");
    await page.waitForFunction(() => document.querySelectorAll(".chat-drop-list .chat-agent-row").length === 21);
    await verifyScroll({ name: "menu-list", selector: ".chat-drop-list", parent: ".chat-msgs" });
    await js("document.querySelector('.chat-count-btn').click();window.__cr141F012.detail('long-result');true");
    await page.waitForFunction(() => document.querySelector(".chat-agent-panel .chat-msgs")?.scrollHeight > 1500);
    // 只读详情的初次自动定位可能在顶部或底部，按实际位置选择有余量的滚动方向。
    await delay(1100);
    await verifyScroll({ name: "detail-messages", selector: ".chat-agent-panel .chat-msgs", useRightMargin: true });
    await js("document.querySelector('.chat-agent-back').click();true");
    await page.waitForFunction(() => !document.querySelector(".chat-agent-panel"));
    await check("只读详情返回保留同一主消息与草稿选区", `${draftPreserved}&&document.querySelectorAll('.chat-agent-event').length===21`);
    await page.close();
  }
  results.push({ name: "页面无JS异常", passed: exceptions.length === 0 });
} catch (error) {
  results.push({ name: "验证流程执行", passed: false, ...current, error: String(error.stack ?? error) });
} finally {
  await browser.close();
  const finalHashes = await hashes();
  results.push({ name: "采用资源在验证期间保持同一版本", passed: JSON.stringify(initialHashes) === JSON.stringify(finalHashes) });
  await writeFile(join(out, "results.json"), JSON.stringify({ phase, date: new Date().toISOString(), browserVersion, environment: "Windows / Chrome headless / 100% / DPR1 / 原生滑块 / 隔离合成数据", results, exceptions, screenshots, initialHashes, finalHashes }, null, 2));
  console.log(JSON.stringify({ phase, passed: results.filter(r => r.passed).length, failed: results.filter(r => !r.passed), exceptions }));
}
if (phase === "after") assert.ok(results.every(r => r.passed) && exceptions.length === 0, "CR141 F012存在失败项，详见results.json");
