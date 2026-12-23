import { mkdirSync, writeFileSync } from "node:fs";

const endpoint = process.env.BUG060_CDP ?? "http://127.0.0.1:9346";
const baseUrl = process.env.BUG060_URL ?? "http://127.0.0.1:8790/index.html?preview=design";
const outDir = process.env.BUG060_OUT ?? "docs/Test/screenshots/bug060";
mkdirSync(outDir, { recursive: true });
const targets = await (await fetch(`${endpoint}/json/list`)).json();
const pageTarget = targets.find(target => target.type === "page");
if (!pageTarget) throw new Error("未找到隔离 Chromium 页面");
const ws = new WebSocket(pageTarget.webSocketDebuggerUrl);
let nextId = 0;
const pending = new Map();
const send = (method, params = {}) => new Promise((resolve, reject) => {
  const id = ++nextId;
  pending.set(id, { resolve, reject });
  ws.send(JSON.stringify({ id, method, params }));
});
ws.onmessage = event => {
  const message = JSON.parse(event.data);
  if (!message.id || !pending.has(message.id)) return;
  const item = pending.get(message.id);
  pending.delete(message.id);
  message.error ? item.reject(new Error(JSON.stringify(message.error))) : item.resolve(message.result);
};
await new Promise((resolve, reject) => { ws.onopen = resolve; ws.onerror = reject; });
const evaluate = async expression => {
  const response = await send("Runtime.evaluate", { expression, awaitPromise: true, returnByValue: true });
  if (response.exceptionDetails) throw new Error(response.exceptionDetails.exception?.description ?? "Runtime.evaluate failed");
  return response.result.value;
};
const wait = ms => new Promise(resolve => setTimeout(resolve, ms));
const assert = (name, condition, detail) => {
  process.stdout.write(`${condition ? "PASS" : "FAIL"} ${name}${detail === undefined ? "" : ` :: ${JSON.stringify(detail)}`}\n`);
  if (!condition) process.exitCode = 1;
};
const screenshot = async name => {
  const result = await send("Page.captureScreenshot", { format: "png" });
  writeFileSync(`${outDir}/${name}.png`, Buffer.from(result.data, "base64"));
};

await send("Page.enable");
await send("Runtime.enable");
await send("Emulation.setDeviceMetricsOverride", { width: 1440, height: 900, deviceScaleFactor: 1, mobile: false });
await send("Page.navigate", { url: baseUrl });
await wait(3200);
await evaluate(`(() => { [...document.querySelectorAll(".nav-item")].find(button => (button.textContent || "").includes("项目管理"))?.click(); })()`);
await wait(700);
await evaluate(`(() => { document.querySelector(".proj-card")?.click(); })()`);
await wait(1600);
await evaluate(`(() => { [...document.querySelectorAll(".pw-tab")].find(button => (button.textContent || "").trim() === "需求")?.click(); })()`);
await wait(1500);
await evaluate(`(() => { [...document.querySelectorAll(".req-rail button")].find(button => (button.getAttribute("aria-label") || "").includes("导图"))?.click(); })()`);
await wait(1100);
const initial = await evaluate(`(() => {
  const canvas = document.querySelector(".req-map-scroll");
  const inner = document.querySelector(".req-map-inner");
  if (!canvas || !inner) return { error: "导图画布未渲染：" + location.href + "；" + document.body.innerText.slice(0, 500) };
  const r = canvas.getBoundingClientRect();
  const matrix = new DOMMatrixReadOnly(getComputedStyle(inner).transform);
  const p = (() => {
    for (let y = r.top + 16; y < r.bottom - 16; y += 18) for (let x = r.left + 16; x < r.right - 16; x += 18) {
      const hit = document.elementFromPoint(x, y);
      if (hit && hit.closest(".req-map-scroll") && !hit.closest(".req-map-node, .req-map-foldpoint, .req-map-detail, .req-map-controls, button, input, textarea, select")) return { x, y };
    }
    return null;
  })();
  return { rect: { left: r.left, top: r.top, width: r.width, height: r.height }, scale: matrix.a, tx: matrix.m41, ty: matrix.m42, scrollWidth: canvas.scrollWidth, clientWidth: canvas.clientWidth, scrollHeight: canvas.scrollHeight, clientHeight: canvas.clientHeight, blank: p };
})()`);
if (initial.error) throw new Error(initial.error);
assert("SC-073-06 导图可用且空白拖动区域可定位", Boolean(initial.blank), initial);
await screenshot("bug060-map-before");

const center = await evaluate(`(() => { const r = document.querySelector(".req-map-scroll").getBoundingClientRect(); return { x: r.left + 2, y: r.top + 2 }; })()`);
for (let i = 0; i < 5; i++) { await send("Input.dispatchMouseEvent", { type: "mouseWheel", x: center.x, y: center.y, deltaX: 0, deltaY: 120, modifiers: 2 }); await wait(16); }
await wait(120);
const fitting = await evaluate(`(() => {
  const canvas = document.querySelector(".req-map-scroll"), r = canvas.getBoundingClientRect();
  const point = (() => { for (let y = r.top + 16; y < r.bottom - 16; y += 18) for (let x = r.left + 16; x < r.right - 16; x += 18) { const hit = document.elementFromPoint(x, y); if (hit?.closest(".req-map-scroll") && !hit.closest(".req-map-node, .req-map-foldpoint, .req-map-detail, .req-map-controls, button, input, textarea, select")) return { x, y }; } return null; })();
  const matrix = new DOMMatrixReadOnly(getComputedStyle(document.querySelector(".req-map-inner")).transform);
  return { scale: matrix.a, noOverflow: canvas.scrollWidth <= canvas.clientWidth && canvas.scrollHeight <= canvas.clientHeight, scrollWidth: canvas.scrollWidth, clientWidth: canvas.clientWidth, scrollHeight: canvas.scrollHeight, clientHeight: canvas.clientHeight, blank: point };
})()`);
assert("BUG-060 未溢出画布仍可启动平移验证（50%）", fitting.scale === .5 && fitting.noOverflow && Boolean(fitting.blank), fitting);

const panBefore = await evaluate(`(() => { const m = new DOMMatrixReadOnly(getComputedStyle(document.querySelector(".req-map-inner")).transform); return [m.m41, m.m42]; })()`);
await send("Input.dispatchMouseEvent", { type: "mouseMoved", x: fitting.blank.x, y: fitting.blank.y });
await send("Input.dispatchMouseEvent", { type: "mousePressed", x: fitting.blank.x, y: fitting.blank.y, button: "left", buttons: 1, clickCount: 1 });
await send("Input.dispatchMouseEvent", { type: "mouseMoved", x: fitting.blank.x + 72, y: fitting.blank.y + 48, button: "left", buttons: 1 });
await wait(80);
await send("Input.dispatchMouseEvent", { type: "mouseReleased", x: fitting.blank.x + 72, y: fitting.blank.y + 48, button: "left", clickCount: 1 });
await wait(120);
const panAfter = await evaluate(`(() => { const m = new DOMMatrixReadOnly(getComputedStyle(document.querySelector(".req-map-inner")).transform); return [m.m41, m.m42]; })()`);
const pan = { before: panBefore, after: panAfter, moved: Math.abs(panAfter[0] - panBefore[0]) >= 70 && Math.abs(panAfter[1] - panBefore[1]) >= 46 };
assert("AC-BUG060-01 空白处拖动平移（内容未溢出时仍可用）", pan.moved && fitting.noOverflow, { pan, fitting });
await screenshot("bug060-map-panned");

const zoomPoint = await evaluate(`(() => { const r = document.querySelector(".req-map-scroll").getBoundingClientRect(); return { x: r.left + r.width * .62, y: r.top + r.height * .55, left: r.left, top: r.top }; })()`);
const zoomBefore = await evaluate(`(() => { const c = document.querySelector(".req-map-scroll"), m = new DOMMatrixReadOnly(getComputedStyle(document.querySelector(".req-map-inner")).transform); return { scale: m.a, x: (${zoomPoint.x} - ${zoomPoint.left} + c.scrollLeft - m.m41) / m.a, y: (${zoomPoint.y} - ${zoomPoint.top} + c.scrollTop - m.m42) / m.a }; })()`);
await evaluate(`(() => { const c = document.querySelector(".req-map-scroll"); c.addEventListener("wheel", event => { window.__bug060LastWheel = event; }, { capture: true }); })()`);
await send("Input.dispatchMouseEvent", { type: "mouseWheel", x: zoomPoint.x, y: zoomPoint.y, deltaX: 0, deltaY: -120, modifiers: 2 });
await wait(120);
const zoomAfter = await evaluate(`(() => { const c = document.querySelector(".req-map-scroll"), m = new DOMMatrixReadOnly(getComputedStyle(document.querySelector(".req-map-inner")).transform); return { scale: m.a, x: (${zoomPoint.x} - ${zoomPoint.left} + c.scrollLeft - m.m41) / m.a, y: (${zoomPoint.y} - ${zoomPoint.top} + c.scrollTop - m.m42) / m.a, defaultPrevented: Boolean(window.__bug060LastWheel?.defaultPrevented) }; })()`);
const zoom = { before: zoomBefore, after: zoomAfter, anchored: Math.abs(zoomBefore.x - zoomAfter.x) < 1 && Math.abs(zoomBefore.y - zoomAfter.y) < 1, scaled: Math.abs(zoomAfter.scale - zoomBefore.scale - .1) < .001 };
assert("AC-BUG060-02 Ctrl+滚轮将图形实际放大 10%", zoom.scaled, zoom);
assert("AC-BUG060-02 Ctrl+滚轮阻止浏览器默认缩放", zoom.after.defaultPrevented === true, zoom);
assert("AC-BUG060-02 缩放保持鼠标指针下图形坐标", zoom.anchored, zoom);
await screenshot("bug060-map-zoomed");

const bounds = await evaluate(`(async () => {
  const canvas = document.querySelector(".req-map-scroll");
  return { x: canvas.getBoundingClientRect().left + canvas.clientWidth / 2, y: canvas.getBoundingClientRect().top + canvas.clientHeight / 2 };
})()`);
for (let i = 0; i < 20; i++) { await send("Input.dispatchMouseEvent", { type: "mouseWheel", x: bounds.x, y: bounds.y, deltaX: 0, deltaY: -120, modifiers: 2 }); await wait(12); }
await wait(120);
const boundsResult = await evaluate(`(async () => {
  const canvas = document.querySelector(".req-map-scroll");
  const top = document.querySelector(".req-map-zoom")?.textContent;
  return top;
})()`);
for (let i = 0; i < 40; i++) { await send("Input.dispatchMouseEvent", { type: "mouseWheel", x: bounds.x, y: bounds.y, deltaX: 0, deltaY: 120, modifiers: 2 }); await wait(12); }
await wait(120);
const bottom = await evaluate(`document.querySelector(".req-map-zoom")?.textContent`);
const zoomBounds = { top: boundsResult, bottom };
assert("AC-BUG060-02 放大上限 180%", zoomBounds.top === "180%", zoomBounds);
assert("AC-BUG060-02 缩小下限 50%", zoomBounds.bottom === "50%", zoomBounds);

const overflowPoint = await evaluate(`(() => { const r = document.querySelector(".req-map-scroll").getBoundingClientRect(); return { x: r.left + r.width / 2, y: r.top + r.height / 2 }; })()`);
for (let i = 0; i < 13; i++) { await send("Input.dispatchMouseEvent", { type: "mouseWheel", x: overflowPoint.x, y: overflowPoint.y, deltaX: 0, deltaY: -120, modifiers: 2 }); await wait(16); }
await wait(120);
const scrollbar = await evaluate(`(async () => {
  const canvas = document.querySelector(".req-map-scroll");
  const parent = canvas.parentElement;
  canvas.scrollTop = 0;
  await new Promise(resolve => setTimeout(resolve, 820));
  const initial = { active: canvas.classList.contains("scrollbar-active"), parentActive: parent.classList.contains("scrollbar-active") };
  canvas.scrollTop = Math.min(40, canvas.scrollHeight - canvas.clientHeight);
  await new Promise(resolve => setTimeout(resolve, 100));
  const scrolling = { active: canvas.classList.contains("scrollbar-active"), parentActive: parent.classList.contains("scrollbar-active") };
  await new Promise(resolve => setTimeout(resolve, 820));
  const stopped = { active: canvas.classList.contains("scrollbar-active"), parentActive: parent.classList.contains("scrollbar-active") };
  return { initial, scrolling, stopped };
})()`);
assert("UI-SCROLL-001 初始滚动条隐藏", scrollbar.initial.active === false, scrollbar.initial);
assert("UI-SCROLL-001 实际滚动只唤醒导图画布", scrollbar.scrolling.active === true && scrollbar.scrolling.parentActive === false, scrollbar.scrolling);
assert("UI-SCROLL-001 停止后 700ms 隐藏且父级不被唤醒", scrollbar.stopped.active === false && scrollbar.stopped.parentActive === false, scrollbar.stopped);

const reset = await evaluate(`(() => { const button = [...document.querySelectorAll(".req-map-controls button")].find(item => (item.textContent || "").trim() === "重置"); button?.click(); return true; })()`);
await wait(180);
const resetState = await evaluate(`(() => { const matrix = new DOMMatrixReadOnly(getComputedStyle(document.querySelector(".req-map-inner")).transform); return { scale: matrix.a, tx: matrix.m41, ty: matrix.m42 }; })()`);
assert("重置恢复 100% 并清除平移", reset && Math.abs(resetState.scale - 1) < .001 && Math.abs(resetState.tx) < .001 && Math.abs(resetState.ty) < .001, resetState);

const thresholdPoint = await evaluate(`(() => {
  const canvas = document.querySelector(".req-map-scroll"), r = canvas.getBoundingClientRect();
  for (let y = r.top + 12; y < r.bottom - 12; y += 16) for (let x = r.left + 12; x < r.right - 12; x += 16) { const hit = document.elementFromPoint(x, y); if (hit?.closest(".req-map-scroll") && !hit.closest(".req-map-node, .req-map-foldpoint, .req-map-detail, .req-map-controls, button, input, textarea, select")) return { x, y }; }
  return null;
})()`);
if (!thresholdPoint) throw new Error("未找到 4px 阈值测试所需空白区域");
const thresholdBefore = await evaluate(`(() => { const m = new DOMMatrixReadOnly(getComputedStyle(document.querySelector(".req-map-inner")).transform); return [m.m41, m.m42]; })()`);
await send("Input.dispatchMouseEvent", { type: "mouseMoved", x: thresholdPoint.x, y: thresholdPoint.y });
await send("Input.dispatchMouseEvent", { type: "mousePressed", x: thresholdPoint.x, y: thresholdPoint.y, button: "left", buttons: 1, clickCount: 1 });
await send("Input.dispatchMouseEvent", { type: "mouseMoved", x: thresholdPoint.x + 3, y: thresholdPoint.y + 3, button: "left", buttons: 1 });
await send("Input.dispatchMouseEvent", { type: "mouseReleased", x: thresholdPoint.x + 3, y: thresholdPoint.y + 3, button: "left", clickCount: 1 });
await wait(100);
const thresholdAfter = await evaluate(`(() => { const m = new DOMMatrixReadOnly(getComputedStyle(document.querySelector(".req-map-inner")).transform); return [m.m41, m.m42]; })()`);
assert("AC-BUG060-01 小于 4px 位移不启动平移", Math.abs(thresholdAfter[0] - thresholdBefore[0]) < .001 && Math.abs(thresholdAfter[1] - thresholdBefore[1]) < .001, { before: thresholdBefore, after: thresholdAfter });

const ordinaryWheel = await evaluate(`(() => {
  const canvas = document.querySelector(".req-map-scroll");
  canvas.scrollTop = 0; canvas.scrollLeft = 0;
  const rect = canvas.getBoundingClientRect();
  return { x: rect.left + rect.width * .8, y: rect.top + rect.height * .8, zoom: document.querySelector(".req-map-zoom")?.textContent };
})()`);
await evaluate(`(() => { document.querySelector(".req-map-scroll").addEventListener("wheel", event => { window.__bug060LastWheel = event; }, { capture: true }); })()`);
await send("Input.dispatchMouseEvent", { type: "mouseWheel", x: ordinaryWheel.x, y: ordinaryWheel.y, deltaX: 0, deltaY: 120, modifiers: 0 });
await wait(120);
const ordinaryAfter = await evaluate(`(() => ({ top: document.querySelector(".req-map-scroll").scrollTop, zoom: document.querySelector(".req-map-zoom")?.textContent, prevented: Boolean(window.__bug060LastWheel?.defaultPrevented) }))()`);
assert("AC-BUG060-03 普通滚轮继续滚动画布而不缩放或阻止默认行为", ordinaryAfter.top > 0 && ordinaryAfter.zoom === ordinaryWheel.zoom && ordinaryAfter.prevented === false, { before: ordinaryWheel, after: ordinaryAfter });

const nodePoint = await evaluate(`(() => {
  const canvas = document.querySelector(".req-map-scroll"), r = canvas.getBoundingClientRect();
  const button = [...canvas.querySelectorAll(".req-map-node-hit")].find(item => { const b = item.getBoundingClientRect(); if (!(b.right > r.left && b.left < r.right && b.bottom > r.top && b.top < r.bottom)) return false; const hit = document.elementFromPoint(Math.max(r.left + 1, Math.min(r.right - 1, b.left + b.width / 2)), Math.max(r.top + 1, Math.min(r.bottom - 1, b.top + b.height / 2))); return Boolean(hit && item.contains(hit)); });
  if (!button) return null;
  const b = button.getBoundingClientRect();
  return { x: b.left + b.width / 2, y: b.top + b.height / 2 };
})()`);
if (!nodePoint) throw new Error("未找到视口内可点击需求节点");
await send("Input.dispatchMouseEvent", { type: "mouseMoved", x: nodePoint.x, y: nodePoint.y });
await send("Input.dispatchMouseEvent", { type: "mousePressed", x: nodePoint.x, y: nodePoint.y, button: "left", buttons: 1, clickCount: 1 });
await send("Input.dispatchMouseEvent", { type: "mouseReleased", x: nodePoint.x, y: nodePoint.y, button: "left", clickCount: 1 });
await wait(180);
const nodeClick = await evaluate(`(() => { const selected = document.querySelector(".req-map-node.on"); const matrix = new DOMMatrixReadOnly(getComputedStyle(document.querySelector(".req-map-inner")).transform); return { selected: Boolean(selected), tx: matrix.m41, ty: matrix.m42 }; })()`);
assert("AC-BUG060-03 节点实际点击仍可选中且不触发平移", nodeClick.selected && Math.abs(nodeClick.tx) < .001 && Math.abs(nodeClick.ty) < .001, nodeClick);

const browser = await send("Browser.getVersion");
process.stdout.write(`BROWSER ${browser.product} ${browser.revision}\n`);
process.stdout.write(`EVIDENCE ${outDir}\n`);
ws.close();
if (process.exitCode) process.exitCode = 1;
