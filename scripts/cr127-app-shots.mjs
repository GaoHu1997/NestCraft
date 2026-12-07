// CR-127：通过 CDP 驱动真实组件挂载页截图，并验证展开、键盘焦点与详情滚动显隐。
// 前置：vite dev (1420) + headless Edge --remote-debugging-port=9341。
import assert from "node:assert/strict";
import { writeFileSync, mkdirSync } from "node:fs";

const list = await (await fetch("http://127.0.0.1:9341/json/list")).json();
const page = list.find(p => p.type === "page");
const ws = new WebSocket(page.webSocketDebuggerUrl);
let id = 0;
const pending = new Map();
const send = (method, params = {}) => new Promise((resolve, reject) => {
  const callId = ++id;
  pending.set(callId, { resolve, reject });
  ws.send(JSON.stringify({ id: callId, method, params }));
});
ws.onmessage = event => {
  const message = JSON.parse(event.data);
  if (!message.id || !pending.has(message.id)) return;
  const { resolve, reject } = pending.get(message.id);
  pending.delete(message.id);
  message.error ? reject(new Error(JSON.stringify(message.error))) : resolve(message.result);
};
await new Promise(resolve => { ws.onopen = resolve; });

const outDir = "docs/Test/screenshots/cr127-app";
mkdirSync(outDir, { recursive: true });
const base = "http://localhost:1420/cr127-harness.html";

async function evaluate(expression) {
  const result = await send("Runtime.evaluate", { expression, awaitPromise: true, returnByValue: true });
  if (result.exceptionDetails) throw new Error(result.exceptionDetails.text ?? "Runtime.evaluate failed");
  return result.result?.value;
}

async function shot(name) {
  const result = await send("Page.captureScreenshot", { format: "png" });
  writeFileSync(`${outDir}/${name}.png`, Buffer.from(result.data, "base64"));
}

async function load(url) {
  await send("Page.navigate", { url });
  for (let attempt = 0; attempt < 80; attempt += 1) {
    const ready = await evaluate("!!document.querySelector('.chat-error-strip-toggle')");
    if (ready) {
      await new Promise(resolve => setTimeout(resolve, 250));
      return;
    }
    await new Promise(resolve => setTimeout(resolve, 250));
  }
  throw new Error(`页面未就绪：${url}`);
}

async function openDetails() {
  return evaluate(`(async () => {
    const button = document.querySelector('.chat-error-strip-toggle');
    button?.focus();
    button?.click();
    await new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve)));
    return {
      expanded: button?.getAttribute('aria-expanded'),
      hidden: document.querySelector('.chat-error-strip-detail')?.hidden,
      label: button?.getAttribute('aria-label'),
      focused: document.activeElement === button,
    };
  })()`);
}

async function collectLayout() {
  return evaluate(`(() => {
    const strip = document.querySelector('.chat-error-strip');
    const button = document.querySelector('.chat-error-strip-toggle');
    const detail = document.querySelector('.chat-error-strip-detail');
    const pre = document.querySelector('.chat-error-strip-detail pre');
    return {
      overflowX: document.documentElement.scrollWidth > document.documentElement.clientWidth,
      stripWidth: strip?.getBoundingClientRect().width,
      buttonInside: !!strip && !!button && strip.contains(button),
      buttonBorder: button ? getComputedStyle(button).borderWidth : null,
      buttonBackground: button ? getComputedStyle(button).backgroundColor : null,
      expanded: button?.getAttribute('aria-expanded'),
      controls: button?.getAttribute('aria-controls'),
      detailHidden: detail?.hidden,
      preOverflow: pre ? pre.scrollHeight - pre.clientHeight : null,
      preMaxHeight: pre ? getComputedStyle(pre).maxHeight : null,
      hasRetryButton: [...document.querySelectorAll('button')].some(b => /重试/.test(b.textContent ?? '')),
    };
  })()`);
}

async function blurToggle() {
  await evaluate("document.querySelector('.chat-error-strip-toggle')?.blur()");
}

await send("Emulation.setDeviceMetricsOverride", { width: 1440, height: 1000, deviceScaleFactor: 1, mobile: false });
await load(`${base}?theme=light&w=780`);
const lightClosed = await collectLayout();
await shot("cr127-app-light-wide-closed");
const lightOpenState = await openDetails();
await new Promise(resolve => setTimeout(resolve, 250));
await shot("cr127-app-light-wide-focus");
const lightOpen = await collectLayout();
await blurToggle();
await shot("cr127-app-light-wide-open");

const scrollInitial = await evaluate(`(() => {
  const pre = document.querySelector('.chat-error-strip-detail pre');
  return pre ? {
    overflow: pre.scrollHeight - pre.clientHeight,
    active: pre.classList.contains('scrollbar-active'),
    color: getComputedStyle(pre).scrollbarColor,
  } : null;
})()`);
const scrollActive = await evaluate(`(async () => {
  const pre = document.querySelector('.chat-error-strip-detail pre');
  if (!pre) return null;
  pre.scrollTop = 42;
  pre.dispatchEvent(new Event('scroll'));
  await new Promise(resolve => setTimeout(resolve, 120));
  return { active: pre.classList.contains('scrollbar-active'), color: getComputedStyle(pre).scrollbarColor };
})()`);
await shot("cr127-app-light-wide-detail-scroll-active");
await new Promise(resolve => setTimeout(resolve, 900));
const scrollStopped = await evaluate(`(() => {
  const pre = document.querySelector('.chat-error-strip-detail pre');
  return pre ? { active: pre.classList.contains('scrollbar-active'), color: getComputedStyle(pre).scrollbarColor } : null;
})()`);
await shot("cr127-app-light-wide-detail-scroll-stopped");

const preRect = await evaluate(`(() => {
  const pre = document.querySelector('.chat-error-strip-detail pre');
  if (!pre) return null;
  const rect = pre.getBoundingClientRect();
  return { x: rect.left + rect.width / 2, y: rect.top + rect.height / 2 };
})()`);
await send("Input.dispatchMouseEvent", { type: "mouseMoved", x: preRect.x, y: preRect.y, button: "none" });
await new Promise(resolve => setTimeout(resolve, 150));
const hoverStopped = await evaluate(`(() => {
  const pre = document.querySelector('.chat-error-strip-detail pre');
  return pre ? { active: pre.classList.contains('scrollbar-active'), color: getComputedStyle(pre).scrollbarColor } : null;
})()`);
await evaluate("document.querySelector('.chat-error-strip-toggle')?.focus()");
await new Promise(resolve => setTimeout(resolve, 150));
const focusStopped = await evaluate(`(() => {
  const pre = document.querySelector('.chat-error-strip-detail pre');
  return pre ? { active: pre.classList.contains('scrollbar-active'), color: getComputedStyle(pre).scrollbarColor } : null;
})()`);

await load(`${base}?theme=dark&w=780`);
const darkClosed = await collectLayout();
await shot("cr127-app-dark-wide-closed");
const darkOpenState = await openDetails();
const darkOpen = await collectLayout();
await blurToggle();
await shot("cr127-app-dark-wide-open");

await send("Emulation.setDeviceMetricsOverride", { width: 390, height: 900, deviceScaleFactor: 1, mobile: false });
await load(`${base}?theme=light&w=358`);
const narrowClosed = await collectLayout();
await shot("cr127-app-light-narrow-closed");
const narrowOpenState = await openDetails();
const narrowOpen = await collectLayout();
await blurToggle();
await shot("cr127-app-light-narrow-open");

const report = {
  reviewedAt: new Date().toISOString(),
  browser: "Microsoft Edge headless (CDP)",
  page: base,
  lightClosed,
  lightOpenState,
  lightOpen,
  scrollInitial,
  scrollActive,
  scrollStopped,
  hoverStopped,
  focusStopped,
  darkClosed,
  darkOpenState,
  darkOpen,
  narrowClosed,
  narrowOpenState,
  narrowOpen,
};
writeFileSync(`${outDir}/results.json`, JSON.stringify(report, null, 2));

for (const state of [lightClosed, lightOpen, darkClosed, darkOpen, narrowClosed, narrowOpen]) {
  assert.equal(state.overflowX, false, "页面无横向溢出");
  assert.equal(state.buttonInside, true, "> 保持在状态条内");
  assert.equal(state.buttonBorder, "0px", "> 为无边框按钮");
  assert.equal(state.hasRetryButton, false, "不渲染重试按钮");
}
for (const state of [lightOpenState, darkOpenState, narrowOpenState]) {
  assert.equal(state.expanded, "true", "点击后 aria-expanded=true");
  assert.equal(state.hidden, false, "点击后详情展开");
  assert.equal(state.label, "收起错误详情", "可访问名称同步");
  assert.equal(state.focused, true, "按钮可聚焦");
}
assert.equal(lightOpen.controls, lightClosed.controls, "aria-controls 在展开前后稳定");
assert.equal(scrollInitial.active, false, "详情滚动条初始隐藏");
assert.equal(scrollActive.active, true, "详情滚动时显示滚动条");
assert.equal(scrollStopped.active, false, "详情停止 700ms 后隐藏滚动条");
assert.equal(hoverStopped.active, false, "悬停详情不唤醒滚动条");
assert.equal(hoverStopped.color, "rgba(0, 0, 0, 0) rgba(0, 0, 0, 0)", "悬停时滚动条保持透明");
assert.equal(focusStopped.active, false, "焦点进入详情开关不唤醒详情滚动条");
assert.ok(lightOpen.preOverflow > 0, "详情形成自身滚动区域");

console.log(JSON.stringify(report, null, 2));
ws.close();
