/**
 * BUG-008 真实应用：图片预览浮层必须可通过关闭按钮、遮罩和 Esc 关闭；
 * 输入法组合态不能拦截只读预览的关闭，右键菜单保持先关菜单再关预览。
 *
 * 前置：以 WEBVIEW2_ADDITIONAL_BROWSER_ARGUMENTS="--remote-debugging-port=9333
 *       --remote-allow-origins=*" 启动 NestCraft.exe。
 * 用法：node scripts/verify-bug008-lightbox-close.mjs --phase=before|after
 * 输出：docs/Test/bug008-lightbox-close-<phase>.json
 */
import { writeFileSync } from "node:fs";

const phase = process.argv.includes("--phase=after") ? "after" : "before";
const list = await (await fetch("http://127.0.0.1:9333/json/list")).json();
const page = list.find(item => item.type === "page");
if (!page) throw new Error("未找到页面目标");

const socket = new WebSocket(page.webSocketDebuggerUrl);
let nextId = 0;
const pending = new Map();
const send = (method, params = {}) => new Promise((resolve, reject) => {
  const id = ++nextId;
  pending.set(id, { resolve, reject });
  socket.send(JSON.stringify({ id, method, params }));
});
socket.onmessage = event => {
  const message = JSON.parse(event.data);
  const waiter = message.id ? pending.get(message.id) : null;
  if (!waiter) return;
  pending.delete(message.id);
  message.error ? waiter.reject(new Error(JSON.stringify(message.error))) : waiter.resolve(message.result);
};
await new Promise(resolve => { socket.onopen = resolve; });

const sleep = milliseconds => new Promise(resolve => setTimeout(resolve, milliseconds));
const evaluate = async expression => {
  const result = await send("Runtime.evaluate", { expression, returnByValue: true, awaitPromise: true });
  if (result.exceptionDetails) throw new Error("JS 异常：" + JSON.stringify(result.exceptionDetails).slice(0, 400));
  return result.result?.value;
};
const waitFor = async (expression, timeout = 4000) => {
  const startedAt = Date.now();
  while (Date.now() - startedAt < timeout) {
    if (await evaluate(expression)) return true;
    await sleep(100);
  }
  return false;
};
const pressEscape = async () => {
  await send("Input.dispatchKeyEvent", { type: "rawKeyDown", key: "Escape", code: "Escape", windowsVirtualKeyCode: 27, nativeVirtualKeyCode: 27 });
  await send("Input.dispatchKeyEvent", { type: "keyUp", key: "Escape", code: "Escape", windowsVirtualKeyCode: 27, nativeVirtualKeyCode: 27 });
  await sleep(500);
};
const previewState = async () => evaluate(`(() => {
  const dialog = document.querySelector("dialog.chat-img-zoom");
  const active = document.activeElement;
  return {
    present: !!dialog,
    count: document.querySelectorAll("dialog.chat-img-zoom").length,
    open: !!dialog?.open,
    menu: !!document.querySelector(".chat-attachment-preview-menu"),
    active: active?.className || active?.tagName || "",
    focusedImage: active?.matches?.(".chat-md img") ? {
      src: active.getAttribute("src") || "",
      alt: active.getAttribute("alt") || "",
    } : null,
  };
})()`);
const closeIfOpen = async () => {
  const dialogPresent = await evaluate(`!!document.querySelector("dialog.chat-img-zoom")`);
  if (!dialogPresent) return;
  await evaluate(`(() => {
    const dialog = document.querySelector("dialog.chat-img-zoom");
    dialog?.dispatchEvent(new CompositionEvent("compositionend", { bubbles: true }));
    const button = document.querySelector(".chat-attachment-preview-close");
    if (button) button.dispatchEvent(new MouseEvent("click", { bubbles: true, cancelable: true, detail: 1 }));
  })()`);
  await sleep(450);
};
const openPreview = async () => {
  await closeIfOpen();
  const opened = await evaluate(`(() => {
    const image = document.querySelector(".chat-md img");
    if (!image) return false;
    image.click();
    return true;
  })()`);
  if (!opened) throw new Error("当前会话未找到正文图片");
  if (!await waitFor(`!!document.querySelector("dialog.chat-img-zoom[open]")`)) throw new Error("图片预览未打开");
};
const clickAt = async (x, y) => {
  await send("Input.dispatchMouseEvent", { type: "mouseMoved", x, y, button: "none" });
  await send("Input.dispatchMouseEvent", { type: "mousePressed", x, y, button: "left", clickCount: 1 });
  await send("Input.dispatchMouseEvent", { type: "mouseReleased", x, y, button: "left", clickCount: 1 });
  await sleep(500);
};
const startComposition = async () => {
  await evaluate(`document.querySelector("dialog.chat-img-zoom")?.dispatchEvent(new CompositionEvent("compositionstart", { bubbles: true }))`);
  await sleep(100);
};
const endComposition = async () => {
  await evaluate(`document.querySelector("dialog.chat-img-zoom")?.dispatchEvent(new CompositionEvent("compositionend", { bubbles: true }))`);
  await sleep(100);
};

await send("Runtime.enable");
await sleep(500);

// 若应用当前不在目标会话，按项目与会话标题进入。
if (!await evaluate(`!!document.querySelector(".chat-md img")`)) {
  await evaluate(`(() => {
    const nav = [...document.querySelectorAll("button,a,[role=button]")].find(element => /项目管理/.test(element.textContent || ""));
    nav?.click();
  })()`);
  await sleep(900);
  await evaluate(`(() => {
    const byId = document.querySelector('[data-project-id="proj-60cc49ce77d04f329a7fb17dde6dda0a"]');
    if (byId) { byId.click(); return; }
    const card = [...document.querySelectorAll("article.proj-card")].find(element => /NestCraft\\s*产品介绍/.test(element.textContent || ""));
    if (!card) return;
    const open = [...card.querySelectorAll("button,a")].find(button => /打开/.test(button.textContent || ""));
    (open || card).click();
  })()`);
  await sleep(1800);
}
if (!await evaluate(`!!document.querySelector(".chat-md img")`)) {
  await evaluate(`(() => {
    const rows = [...document.querySelectorAll("[data-session-id], .session-item, .session-row, .chat-hist-item, li")];
    const hit = rows.find(row => (row.getAttribute("data-session-id") || "") === "sess-aa018137d3ba44b7b9ae1f5a9fdc47e0");
    const byTitle = rows.find(row => /武松/.test(row.textContent || ""));
    (hit || byTitle)?.click();
  })()`);
  await sleep(1200);
}

const checks = [];
const check = (name, pass, detail) => {
  checks.push({ name, pass: !!pass, detail });
  console.log(pass ? "PASS" : "FAIL", name, "->", JSON.stringify(detail));
};
const fullyClosed = state => !state.present && !state.open && state.count === 0;
let state;

// 1. 真实命中测试：鼠标点击右上角关闭按钮。
await openPreview();
const closePoint = await evaluate(`(() => {
  const bounds = document.querySelector(".chat-attachment-preview-close").getBoundingClientRect();
  return { x: bounds.x + bounds.width / 2, y: bounds.y + bounds.height / 2 };
})()`);
await clickAt(closePoint.x, closePoint.y);
state = await previewState();
check("鼠标点击关闭按钮", fullyClosed(state), state);

// 2. 真实命中测试：点击视口边缘遮罩。
await openPreview();
const viewport = await evaluate(`({ width: innerWidth, height: innerHeight })`);
await clickAt(4, viewport.height - 4);
state = await previewState();
check("点击遮罩", fullyClosed(state), state);

// 3. 普通 Esc。
await openPreview();
await pressEscape();
state = await previewState();
check("按 Esc", fullyClosed(state), state);

// 4. 输入法组合态中的 Esc 必须仍关闭只读预览。
await openPreview();
await startComposition();
await pressEscape();
state = await previewState();
check("输入法组合中按 Esc", fullyClosed(state), state);
if (state.present) {
  await endComposition();
  await closeIfOpen();
}

// 5. 输入法组合态中的键盘关闭按钮 click 不再被组合守卫吞掉。
await openPreview();
await startComposition();
await evaluate(`document.querySelector(".chat-attachment-preview-close")?.click()`);
await sleep(500);
state = await previewState();
check("输入法组合中键盘关闭", fullyClosed(state), state);
if (state.present) {
  await endComposition();
  await closeIfOpen();
}

// 6. 右键菜单：第一次 Esc 只关菜单，第二次 Esc 关预览。
await openPreview();
await evaluate(`(() => {
  const image = document.querySelector(".chat-attachment-preview-image");
  const bounds = image.getBoundingClientRect();
  image.dispatchEvent(new MouseEvent("contextmenu", { bubbles: true, cancelable: true, clientX: bounds.x + 40, clientY: bounds.y + 40 }));
})()`);
if (!await waitFor(`!!document.querySelector(".chat-attachment-preview-menu")`)) throw new Error("右键菜单未打开");
await pressEscape();
const afterFirstEscape = await previewState();
await pressEscape();
const afterSecondEscape = await previewState();
check(
  "菜单分层 Esc",
  afterFirstEscape.open && !afterFirstEscape.menu && fullyClosed(afterSecondEscape),
  { afterFirstEscape, afterSecondEscape },
);
if (afterSecondEscape.present) await closeIfOpen();

const closedState = await previewState();
check("关闭后无残留浮层", fullyClosed(closedState), closedState);
check("关闭后焦点回到正文原图", closedState.focusedImage !== null, closedState);

const summary = {
  bug: "BUG-008",
  phase,
  app: "D:/unzip/NestCraft/NestCraft.exe",
  at: new Date().toISOString(),
  passed: checks.filter(item => item.pass).length,
  failed: checks.filter(item => !item.pass).length,
  checks,
};
writeFileSync(`docs/Test/bug008-lightbox-close-${phase}.json`, JSON.stringify(summary, null, 2));
console.log(JSON.stringify(summary, null, 2));
socket.close();
if (summary.failed > 0) process.exitCode = 1;
