import { mkdirSync, writeFileSync } from "node:fs";

const SESSION_ID = "sess-25ff08ab0fa347168a20e770ab0efec1";
const SCROLL_SESSION_ID = "sess-92aef709f66c4b3a970a6beea1eb14be";
const TURN_ID = "turn-13212e8ac75b4bd095ba40311205f15e";
const TITLE = "在侧栏查询一下连连控的相关信息并总结给我";
const ERROR_FRAGMENT = "模型服务拒绝了本次请求";
const PORT = Number(process.env.BUG033_CDP_PORT || 9333);
const SHOT_DIR = "docs/Test/screenshots/bug033";

const pages = await (await fetch(`http://127.0.0.1:${PORT}/json/list`)).json();
const page = pages.find(item => item.type === "page" && (item.url.includes("tauri.localhost") || item.url.includes("localhost:1420")));
if (!page) throw new Error("未找到 NestCraft 页面");

const ws = new WebSocket(page.webSocketDebuggerUrl);
let sequence = 0;
const pending = new Map();
const send = (method, params = {}) => new Promise((resolve, reject) => {
  const id = ++sequence;
  pending.set(id, { resolve, reject });
  ws.send(JSON.stringify({ id, method, params }));
});
ws.onmessage = event => {
  const message = JSON.parse(event.data);
  const waiter = pending.get(message.id);
  if (!waiter) return;
  pending.delete(message.id);
  if (message.error) waiter.reject(new Error(JSON.stringify(message.error)));
  else waiter.resolve(message.result);
};
await new Promise((resolve, reject) => {
  ws.onopen = resolve;
  ws.onerror = reject;
});
await send("Page.enable");
await send("Runtime.enable");

async function js(expression) {
  const result = await send("Runtime.evaluate", { expression, awaitPromise: true, returnByValue: true });
  if (result.exceptionDetails) throw new Error(JSON.stringify(result.exceptionDetails).slice(0, 1200));
  return result.result?.value;
}

async function waitFor(expression, label, timeoutMs = 15000) {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    if (await js(`Boolean(${expression})`)) return;
    await new Promise(resolve => setTimeout(resolve, 250));
  }
  throw new Error(`等待超时：${label}`);
}

async function screenshot(name) {
  const shot = await send("Page.captureScreenshot", { format: "png" });
  const output = `${SHOT_DIR}/${name}.png`;
  mkdirSync(SHOT_DIR, { recursive: true });
  writeFileSync(output, Buffer.from(shot.data, "base64"));
  return output;
}

const checks = [];
let failed = false;
function check(name, ok, detail) {
  checks.push({ name, ok: Boolean(ok), detail });
  if (!ok) failed = true;
}

const targetRow = `[data-history-session="${SESSION_ID}"]`;
const errorSelector = ".chat-error-strip, .chat-card.error, [role=alert]";

async function captureState(label) {
  return js(`(() => {
    const norm = value => (value || "").replace(/\\s+/g, " ").trim();
    const target = document.querySelector(${JSON.stringify(targetRow)});
    const alerts = [...document.querySelectorAll(${JSON.stringify(errorSelector)})];
    const targetAlert = alerts.find(node => norm(node.textContent).includes(${JSON.stringify(ERROR_FRAGMENT)}));
    const turn = targetAlert?.closest(".chat-turn") ?? null;
    const last = turn?.lastElementChild ?? null;
    const msgs = document.querySelector(".chat-msgs");
    const rect = targetAlert?.getBoundingClientRect();
    return {
      label: ${JSON.stringify(label)},
      theme: document.documentElement.getAttribute("data-theme") || "light",
      targetActive: target?.classList.contains("active") ?? false,
      sessionTitleInPage: document.body.innerText.includes(${JSON.stringify(TITLE)}),
      alertCount: alerts.length,
      targetAlertCount: alerts.filter(node => norm(node.textContent).includes(${JSON.stringify(ERROR_FRAGMENT)})).length,
      errorText: targetAlert ? norm(targetAlert.textContent).slice(0, 500) : null,
      errorVisible: Boolean(targetAlert && rect && rect.width > 0 && rect.height > 0),
      errorAtTurnEnd: Boolean(targetAlert && last && last.contains(targetAlert)),
      domTurnId: turn?.getAttribute("data-turn-id") ?? null,
      turnChildren: turn ? [...turn.children].map(node => ({ cls: node.className, text: norm(node.textContent).slice(0, 120) })) : [],
      turnCount: document.querySelectorAll(".chat-turn").length,
      alertRect: rect ? { left: Math.round(rect.left), top: Math.round(rect.top), right: Math.round(rect.right), bottom: Math.round(rect.bottom), width: Math.round(rect.width), height: Math.round(rect.height) } : null,
      viewport: { width: innerWidth, height: innerHeight, scrollWidth: document.documentElement.scrollWidth },
      msgsScroll: msgs ? { top: Math.round(msgs.scrollTop), height: msgs.scrollHeight, client: msgs.clientHeight, active: msgs.classList.contains("scrollbar-active") } : null,
      runtimeErrors: (window.__bug033RuntimeErrors || []).slice(-5)
    };
  })()`);
}

async function openTargetSession() {
  await js(`(() => {
    const row = document.querySelector(${JSON.stringify(targetRow)});
    if (!row) throw new Error("未找到目标会话历史项");
    row.scrollIntoView({ block: "center" });
    row.click();
    return true;
  })()`);
  await waitFor(`document.querySelector(${JSON.stringify(targetRow)})?.classList.contains("active")`, "目标会话激活");
  await waitFor(`[...document.querySelectorAll(${JSON.stringify(errorSelector)})].some(node => (node.textContent || "").includes(${JSON.stringify(ERROR_FRAGMENT)}))`, "目标终态错误");
}

await waitFor(`document.body && document.body.innerText.length > 20`, "应用首屏");
const boot = await js(`({
  title: document.title,
  url: location.href,
  text: document.body.innerText.slice(0, 800),
  theme: document.documentElement.getAttribute("data-theme") || "light"
})`);
console.log(JSON.stringify({ phase: "boot", pageUrl: page.url, sessionId: SESSION_ID, turnId: TURN_ID, boot }, null, 2));
await screenshot("00-initial");

const workspaceReady = await js(`Boolean(document.querySelector(${JSON.stringify(targetRow)}) || document.querySelector(".chat-hist-item[data-history-session]"))`);
if (!workspaceReady) {
  await js(`(() => {
    const nav = [...document.querySelectorAll(".nav-item")].find(node => (node.textContent || "").includes("项目管理"));
    if (!nav) throw new Error("未找到项目管理导航");
    nav.click();
    return true;
  })()`);
  await waitFor(`document.body.innerText.includes("品牌与官网")`, "项目列表");
  await js(`(() => {
    const edit = [...document.querySelectorAll("button")]
      .find(node => node.getAttribute("aria-label") === "编辑项目 品牌与官网");
    const card = edit?.closest(".card")
      ?? [...document.querySelectorAll(".card")].find(node => (node.textContent || "").includes("品牌与官网"));
    if (!card) throw new Error("未找到目标项目卡片");
    const open = [...card.querySelectorAll("button")].find(node => (node.textContent || "").trim() === "打开");
    if (!open) throw new Error("未找到目标项目打开按钮");
    open.click();
    return true;
  })()`);
  await waitFor(`document.querySelector(".chat-hist-item[data-history-session]")`, "项目工作台与会话历史");
}

await openTargetSession();
await new Promise(resolve => setTimeout(resolve, 1000));
const opened = await captureState("session-open");
await screenshot("01-session-open");
check("目标会话处于激活状态", opened.targetActive, opened);
check("终态错误卡只出现一次", opened.alertCount === 1, { alertCount: opened.alertCount });
check("终态错误文本可见", opened.errorVisible && opened.errorText?.includes(ERROR_FRAGMENT), opened.errorText);
check("终态错误位于失败轮末位", opened.errorAtTurnEnd && opened.turnChildren[0]?.text.includes(TITLE), { domTurnId: opened.domTurnId, children: opened.turnChildren });

const otherSession = await js(`(() => {
  const row = [...document.querySelectorAll(".chat-hist-item[data-history-session]")]
    .find(node => node.getAttribute("data-history-session") !== ${JSON.stringify(SESSION_ID)});
  if (!row) return null;
  const id = row.getAttribute("data-history-session");
  row.click();
  return id;
})()`);
if (!otherSession) throw new Error("没有可切换的其他会话");
await waitFor(`!document.querySelector(${JSON.stringify(targetRow)})?.classList.contains("active")`, "切换到其他会话");
await new Promise(resolve => setTimeout(resolve, 500));
await openTargetSession();
await new Promise(resolve => setTimeout(resolve, 1000));
const reopened = await captureState("session-reopened");
await screenshot("02-session-reopened");
check("切换后返回仍显示同一错误卡", reopened.alertCount === 1 && reopened.errorVisible, { alertCount: reopened.alertCount });
check("切换后返回错误仍在失败轮末位", reopened.errorAtTurnEnd && reopened.turnChildren[0]?.text.includes(TITLE), { domTurnId: reopened.domTurnId, children: reopened.turnChildren });
check("切换前后错误正文保持一致", reopened.errorText === opened.errorText, { before: opened.errorText, after: reopened.errorText });

const initialTheme = reopened.theme;
if (initialTheme !== "dark") {
  await js(`document.querySelector('button[aria-label="切换主题"]')?.click()`);
  await waitFor(`document.documentElement.getAttribute("data-theme") === "dark"`, "切换深色主题");
}
await new Promise(resolve => setTimeout(resolve, 350));
const dark = await captureState("dark");
await screenshot("03-dark");
check("深色主题下错误卡仍可见", dark.errorVisible && dark.targetAlertCount === 1, { theme: dark.theme, alertCount: dark.alertCount });
if (initialTheme !== "dark") {
  await js(`document.querySelector('button[aria-label="切换主题"]')?.click()`);
  await waitFor(`document.documentElement.getAttribute("data-theme") === ${JSON.stringify(initialTheme)}`, "恢复原主题");
}

await send("Emulation.setDeviceMetricsOverride", { width: 390, height: 844, deviceScaleFactor: 1, mobile: false });
await new Promise(resolve => setTimeout(resolve, 500));
await js(`(() => {
  const msgs = document.querySelector(".chat-msgs");
  if (msgs) msgs.scrollTop = msgs.scrollHeight;
  return true;
})()`);
await new Promise(resolve => setTimeout(resolve, 250));
const narrow = await captureState("narrow-390");
await screenshot("04-narrow-390");
await send("Emulation.clearDeviceMetricsOverride");
check("390px 视口内错误卡未横向溢出", Boolean(narrow.alertRect && narrow.viewport.width === 390 && narrow.alertRect.left >= -1 && narrow.alertRect.right <= narrow.viewport.width + 1), { alertRect: narrow.alertRect, viewport: narrow.viewport });
check("390px 视口错误卡仍可见", narrow.errorVisible && narrow.targetAlertCount === 1, { alertCount: narrow.alertCount });

await js(`(() => {
  const row = document.querySelector('[data-history-session="${SCROLL_SESSION_ID}"]');
  if (!row) throw new Error("未找到长会话历史项");
  row.scrollIntoView({ block: "center" });
  row.click();
  return true;
})()`);
await waitFor(`document.querySelector('[data-history-session="${SCROLL_SESSION_ID}"]')?.classList.contains("active")`, "长会话激活");
await waitFor(`document.querySelectorAll(".chat-turn").length > 0`, "长会话消息");
await new Promise(resolve => setTimeout(resolve, 900));
const scrollBefore = await js(`(() => {
  const msgs = document.querySelector(".chat-msgs");
  return { exists: Boolean(msgs), active: msgs?.classList.contains("scrollbar-active") ?? false, top: Math.round(msgs?.scrollTop ?? 0), height: msgs?.scrollHeight ?? 0, client: msgs?.clientHeight ?? 0 };
})()`);
check("长会话消息区具备真实可滚动高度", scrollBefore.exists && scrollBefore.height > scrollBefore.client, scrollBefore);
check("静止时消息区滚动条不显示", scrollBefore.exists && !scrollBefore.active, scrollBefore);
await js(`(() => {
  const msgs = document.querySelector(".chat-msgs");
  if (!msgs) throw new Error("未找到消息滚动区");
  if (msgs.scrollHeight <= msgs.clientHeight) throw new Error("消息区不可滚动，无法验证滚动显隐");
  msgs.scrollTop = Math.max(0, msgs.scrollTop - 120);
  return true;
})()`);
await waitFor(`document.querySelector(".chat-msgs")?.classList.contains("scrollbar-active")`, "滚动时显示滚动条", 3000);
await new Promise(resolve => setTimeout(resolve, 180));
const scrollDuring = await captureState("scroll-active");
await screenshot("05-scroll-active");
check("实际滚动时目标消息区显示滚动条", scrollDuring.msgsScroll?.active === true, scrollDuring.msgsScroll);
await new Promise(resolve => setTimeout(resolve, 900));
const scrollAfter = await captureState("scroll-hidden");
await screenshot("06-scroll-hidden");
check("停止滚动后 700ms 内滚动条隐藏", scrollAfter.msgsScroll?.active === false, scrollAfter.msgsScroll);

await openTargetSession();
await new Promise(resolve => setTimeout(resolve, 700));
const restored = await captureState("session-restored");
await screenshot("07-session-restored");
check("滚动验证后返回目标会话错误仍稳定", restored.targetActive && restored.alertCount === 1 && restored.errorAtTurnEnd, { alertCount: restored.alertCount, children: restored.turnChildren });

const evidence = {
  generatedAt: new Date().toISOString(),
  sessionId: SESSION_ID,
  turnId: TURN_ID,
  pageUrl: page.url,
  screenshots: ["00-initial", "01-session-open", "02-session-reopened", "03-dark", "04-narrow-390", "05-scroll-active", "06-scroll-hidden", "07-session-restored"].map(name => `${SHOT_DIR}/${name}.png`),
  checks,
  states: { opened, reopened, dark, narrow, scrollBefore, scrollDuring, scrollAfter, restored },
  passed: !failed
};
mkdirSync(SHOT_DIR, { recursive: true });
writeFileSync(`${SHOT_DIR}/evidence.json`, JSON.stringify(evidence, null, 2));
console.log(JSON.stringify({ phase: "result", passed: evidence.passed, checks, screenshots: evidence.screenshots }, null, 2));
ws.close();
if (failed) process.exitCode = 1;
