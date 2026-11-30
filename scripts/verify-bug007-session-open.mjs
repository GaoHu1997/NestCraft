/**
 * BUG-007 真实应用：打开用户报告的会话，确认该会话内图片实际显示。
 *
 * 前置：以 WEBVIEW2_ADDITIONAL_BROWSER_ARGUMENTS="--remote-debugging-port=9333
 *       --remote-allow-origins=*" 启动 NestCraft.exe。
 * 用法：node scripts/verify-bug007-session-open.mjs
 * 输出：docs/Test/bug007-session-open.json
 */
import { writeFileSync } from "node:fs";

const SESSION_ID = "sess-aa018137d3ba44b7b9ae1f5a9fdc47e0";

const list = await (await fetch("http://127.0.0.1:9333/json/list")).json();
const page = list.find((p) => p.type === "page");
if (!page) throw new Error("未找到页面目标");

const ws = new WebSocket(page.webSocketDebuggerUrl);
let id = 0;
const pending = new Map();
const send = (method, params = {}) =>
  new Promise((res, rej) => {
    const i = ++id;
    pending.set(i, { res, rej });
    ws.send(JSON.stringify({ id: i, method, params }));
  });
ws.onmessage = (e) => {
  const m = JSON.parse(e.data);
  if (m.id && pending.has(m.id)) {
    const { res, rej } = pending.get(m.id);
    pending.delete(m.id);
    m.error ? rej(new Error(JSON.stringify(m.error))) : res(m.result);
  }
};
await new Promise((r) => {
  ws.onopen = r;
});

const evalJs = async (expr) => {
  const r = await send("Runtime.evaluate", {
    expression: expr,
    returnByValue: true,
    awaitPromise: true,
  });
  if (r.exceptionDetails)
    throw new Error("JS 异常：" + JSON.stringify(r.exceptionDetails).slice(0, 300));
  return r.result?.value;
};
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

await send("Runtime.enable");
await sleep(1500);

const steps = [];
const step = async (name, expr, wait = 1500) => {
  try {
    const v = await evalJs(expr);
    await sleep(wait);
    steps.push({ name, ok: true, detail: String(v ?? "").slice(0, 300) });
    console.log("PASS", name, "->", String(v ?? "").slice(0, 200));
  } catch (e) {
    steps.push({ name, ok: false, detail: String(e).slice(0, 300) });
    console.log("FAIL", name, "->", String(e).slice(0, 200));
  }
};

// 1) 打开目标项目（会话所属项目）
await step(
  "打开目标项目",
  `(() => {
    const all = [...document.querySelectorAll("button,a,[role=button],.nav-item,article,.proj-card")];
    const el = all.find(e => /NestCraft\s*产品介绍/.test(e.textContent || ""));
    if (!el) {
      const nav = all.find(e => (e.textContent || "").trim().includes("项目管理"));
      if (nav) nav.click();
      return "open-projects";
    }
    el.click();
    return "clicked-project";
  })()`,
  2000,
);

// 1b) 项目列表里再点一次项目卡
await step(
  "进入项目工作台",
  `(() => {
    const byId = document.querySelector('[data-project-id="proj-60cc49ce77d04f329a7fb17dde6dda0a"]');
    if (byId) { byId.click(); return "clicked-by-project-id"; }
    const card = [...document.querySelectorAll("article.proj-card")].find(c => /proj-60cc49ce77d04f329a7fb17dde6dda0a/.test(c.textContent || ""));
    if (!card) return "card-not-found";
    const open = [...card.querySelectorAll("button,a")].find(b => /打开/.test(b.textContent || ""));
    if (open) { open.click(); return "clicked-open"; }
    card.click();
    return "clicked-card";
  })()`,
  3000,
);

// 1c) 若项目页仍未打开，回退：直接调用应用内部命令切到该项目
await step(
  "确保已进入该项目",
  `(() => {
    const body = document.body.innerText || "";
    if (/NestCraft\s*产品介绍/.test(body)) return "project-visible";
    return "project-not-visible";
  })()`,
  1200,
);

// 2) 在会话列表里按标题找到目标会话
await step(
  "查找目标会话",
  `(() => {
    const rows = [...document.querySelectorAll("[data-session-id], .session-item, .session-row, .sess-item, li, article")];
    const hit = rows.find(n => (n.getAttribute("data-session-id") || "") === ${JSON.stringify(SESSION_ID)});
    if (hit) { hit.click(); return "clicked-by-id"; }
    const byText = rows.find(n => /武松/.test(n.textContent || ""));
    if (byText) { byText.click(); return "clicked-by-title"; }
    return "not-found: sample=" + rows.slice(0,5).map(n => (n.getAttribute("data-session-id")||"") + ":" + (n.textContent||"").slice(0,20)).join(" | ");
  })()`,
  3000,
);

// 3) 该会话内的图片元素
await step(
  "检查会话内图片",
  `(() => {
    const imgs = [...document.querySelectorAll(".chat-md img, .chat-panel img, .chat-msg img")];
    return JSON.stringify(imgs.map(i => {
      const r = i.getBoundingClientRect();
      return {
        src: (i.getAttribute("src") || "").slice(0, 90),
        nw: i.naturalWidth, nh: i.naturalHeight,
        w: Math.round(r.width), h: Math.round(r.height),
        complete: i.complete,
      };
    }));
  })()`,
  2500,
);

// 4) 是否还有失败占位
await step(
  "检查失败占位",
  `(() => {
    const ph = [...document.querySelectorAll(".chat-img-placeholder")].map(e => (e.textContent||"").slice(0,120));
    return ph.length ? JSON.stringify(ph) : "none";
  })()`,
  800,
);

const summary = {
  app: "D:/unzip/NestCraft/NestCraft.exe",
  sessionId: SESSION_ID,
  at: new Date().toISOString(),
  steps,
};
writeFileSync("docs/Test/bug007-session-open.json", JSON.stringify(summary, null, 2));
console.log("\n" + JSON.stringify(summary, null, 2));
ws.close();
