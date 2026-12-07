import { spawn } from "node:child_process";
import { createServer } from "node:http";
import { readFileSync, writeFileSync, mkdirSync, existsSync, mkdtempSync } from "node:fs";
import { resolve, join } from "node:path";
import { tmpdir } from "node:os";
import WebSocket from "ws";

const root = resolve(".");
const out = resolve("docs/Test/cr114-browser");
mkdirSync(out, { recursive: true });
const port = 4179;
const health = await fetch(`http://127.0.0.1:${port}/`).then(r => r.status).catch(() => 0);
if (health !== 200) throw new Error(`Preview server unavailable at 127.0.0.1:${port} (HTTP ${health})`);
const profile = mkdtempSync(join(tmpdir(), "nestcraft-cr114-preview-"));
const chrome = "C:/Program Files/Google/Chrome/Application/chrome.exe";
const child = spawn(chrome, ["--headless=new", "--no-first-run", "--no-default-browser-check", "--remote-debugging-port=0", `--user-data-dir=${profile}`, "about:blank"], { stdio: "ignore", windowsHide: true });
const sleep = ms => new Promise(r => setTimeout(r, ms));
let ws;
let seq = 0;
const pending = new Map();
const errors = [];
try {
  for (let i = 0; i < 120 && !existsSync(join(profile, "DevToolsActivePort")); i++) await sleep(100);
  if (!existsSync(join(profile, "DevToolsActivePort"))) throw new Error("Chrome DevTools endpoint did not start");
  const cdpPort = readFileSync(join(profile, "DevToolsActivePort"), "utf8").split(/\r?\n/)[0];
  const targets = await fetch(`http://127.0.0.1:${cdpPort}/json/list`).then(r => r.json());
  ws = new WebSocket(targets.find(t => t.type === "page").webSocketDebuggerUrl);
  await new Promise((resolve, reject) => { ws.once("open", resolve); ws.once("error", reject); });
  ws.on("message", raw => {
    const m = JSON.parse(raw);
    if (m.id) {
      const p = pending.get(m.id);
      if (!p) return;
      pending.delete(m.id);
      m.error ? p.reject(Error(JSON.stringify(m.error))) : p.resolve(m.result);
    } else if (m.method === "Runtime.exceptionThrown") {
      errors.push(m.params.exceptionDetails.text + ":" + (m.params.exceptionDetails.exception?.description ?? ""));
    } else if (m.method === "Log.entryAdded" && m.params.entry.level === "error") {
      errors.push(m.params.entry.text);
    }
  });
  const cdp = (method, params = {}) => new Promise((resolve, reject) => {
    const id = ++seq;
    pending.set(id, { resolve, reject });
    ws.send(JSON.stringify({ id, method, params }));
  });
  const js = async expression => {
    const r = await cdp("Runtime.evaluate", { expression, returnByValue: true, awaitPromise: true });
    if (r.exceptionDetails) throw Error(r.exceptionDetails.exception?.description ?? r.exceptionDetails.text);
    return r.result.value;
  };
  const snapshot = async () => js(`(() => ({title:document.title,url:location.href,ready:document.readyState,preview:!!window.__DESIGN_PREVIEW__,body:(document.body?.innerText||'').slice(0,9000),controls:[...document.querySelectorAll('button,[role=button],[role=menuitem]')].filter(e=>e.getClientRects().length).slice(0,180).map(e=>({tag:e.tagName,role:e.getAttribute('role'),text:(e.innerText||e.getAttribute('aria-label')||e.title||'').trim().replace(/\\s+/g,' ').slice(0,110),aria:e.getAttribute('aria-label'),title:e.title,cls:typeof e.className==='string'?e.className:''}))}))()`);
  await cdp("Page.enable");
  await cdp("Runtime.enable");
  await cdp("Log.enable");
  await cdp("Emulation.setDeviceMetricsOverride", { width: 1440, height: 900, deviceScaleFactor: 1, mobile: false });
  await cdp("Page.navigate", { url: `http://127.0.0.1:${port}/?preview=design` });
  let state;
  for (let i = 0; i < 100; i++) {
    await sleep(200);
    state = await snapshot();
    if (state.ready === "complete" && state.body.length > 80) break;
  }
  await sleep(1500);
  state = await snapshot();
  const screenshot = await cdp("Page.captureScreenshot", { format: "png", fromSurface: true });
  writeFileSync(join(out, "software-initial-1440x900.png"), Buffer.from(screenshot.data, "base64"));
  const report = { capturedAt: new Date().toISOString(), url: state.url, viewport: "1440x900@100%", health, state, errors };
  writeFileSync(join(out, "software-initial.json"), JSON.stringify(report, null, 2));
  await js(`(()=>{const b=[...document.querySelectorAll('button')].find(e=>e.innerText.trim().startsWith('项目管理'));if(!b)throw Error('未找到项目管理入口');b.click()})()`);
  await sleep(900);
  const projectState = await snapshot();
  const projectShot = await cdp("Page.captureScreenshot", { format: "png", fromSurface: true });
  writeFileSync(join(out, "software-projects-1440x900.png"), Buffer.from(projectShot.data, "base64"));
  writeFileSync(join(out, "software-projects.json"), JSON.stringify({url:projectState.url,body:projectState.body,controls:projectState.controls,errors},null,2));
  await js(`(()=>{const b=[...document.querySelectorAll('button')].find(e=>e.innerText.trim()==='打开');if(!b)throw Error('未找到项目打开按钮');b.click()})()`);
  await sleep(1000);
  const workbenchState = await snapshot();
  const workbenchShot = await cdp("Page.captureScreenshot", { format: "png", fromSurface: true });
  writeFileSync(join(out, "software-workbench-1440x900.png"), Buffer.from(workbenchShot.data, "base64"));
  writeFileSync(join(out, "software-workbench.json"), JSON.stringify({url:workbenchState.url,body:workbenchState.body,controls:workbenchState.controls,errors},null,2));
  await js(`(()=>{const b=document.querySelector('button[aria-label="新会话"]');if(!b)throw Error('未找到新会话入口');b.click()})()`);
  await sleep(1200);
  const blankState = await snapshot();
  const runtimeLabel = blankState.controls.find(c => c.aria?.startsWith("切换运行时："))?.aria ?? null;
  const blankShot = await cdp("Page.captureScreenshot", { format: "png", fromSurface: true });
  writeFileSync(join(out, "software-platform-empty-light-1440x900.png"), Buffer.from(blankShot.data, "base64"));
  await js(`(()=>{const b=document.querySelector('button[aria-label^="切换运行时："]');if(!b)throw Error('未找到运行时logo按钮');b.click()})()`);
  await sleep(350);
  const menuState = await snapshot();
  writeFileSync(join(out, "software-runtime-menu.json"), JSON.stringify({body:menuState.body,controls:menuState.controls,errors},null,2));
  const menuShot = await cdp("Page.captureScreenshot", { format: "png", fromSurface: true });
  writeFileSync(join(out, "software-runtime-menu-1440x900.png"), Buffer.from(menuShot.data, "base64"));
  const menuItems = menuState.controls.filter(c => c.cls.includes("chat-menu-row"));
  const codexItem = menuItems.find(c => c.text.trim().toLowerCase().startsWith("codex"));
  if (codexItem) {
    await js(`(()=>{const b=[...document.querySelectorAll('button,[role=menuitem]')].find(e=>e.getClientRects().length&&(e.innerText||'').trim().toLowerCase().startsWith('codex'));if(!b)throw Error('未找到Codex选项');b.click()})()`);
    await sleep(900);
  }
  const afterCliState = await snapshot();
  const cliLabel = afterCliState.controls.find(c => c.aria?.startsWith("切换运行时："))?.aria ?? null;
  await js(`(()=>{const h=[...document.querySelectorAll('.chat-hist-item')].find(e=>e.innerText.includes('STORY-0102'));if(!h)throw Error('未找到合成非空会话');h.click()})()`);
  await sleep(850);
  await js(`(()=>{const b=document.querySelector('button[aria-label^="切换运行时："]');if(!b)throw Error('非空会话缺少runtime按钮');b.click()})()`);
  await sleep(300);
  await js(`(()=>{const b=[...document.querySelectorAll('button,[role=menuitem]')].find(e=>e.getClientRects().length&&/栖造 NestCraft/.test((e.innerText||'')+' '+(e.getAttribute('aria-label')||'')));if(!b)throw Error('菜单中未找到栖造NestCraft选项');b.click()})()`);
  await sleep(350);
  const nonEmptyState = await snapshot();
  const rejectionText = nonEmptyState.body.match(/[^\\n]*(?:不能切换|请新建会话)[^\\n]*/g) ?? [];
  const rejectShot = await cdp("Page.captureScreenshot", { format: "png", fromSurface: true });
  writeFileSync(join(out, "software-nonempty-rejection-1440x900.png"), Buffer.from(rejectShot.data, "base64"));
  writeFileSync(join(out, "software-runtime-interactions.json"), JSON.stringify({
    capturedAt:new Date().toISOString(),viewport:"1440x900@100%",previewFixtureInstalled:blankState.preview,
    initialProjectBlankRuntime:runtimeLabel,menuItems,switchedToCli:!!codexItem,afterCliRuntime:cliLabel,
    nonEmptyMessageCountPreserved:nonEmptyState.body.includes("STORY-0102"),rejectionText,errors
  },null,2));
  await cdp("Page.navigate", {url:`http://127.0.0.1:${port}/docs/UI/${encodeURIComponent("仿真原型UI.html")}`});
  let designState;
  for (let i = 0; i < 100; i++) { await sleep(200); designState = await snapshot(); if (designState.ready === "complete" && designState.body.length > 80) break; }
  await sleep(1200);
  designState = await snapshot();
  const designShot = await cdp("Page.captureScreenshot", {format:"png", fromSurface:true});
  writeFileSync(join(out, "prototype-entry-1440x900.png"), Buffer.from(designShot.data,"base64"));
  writeFileSync(join(out, "prototype-entry.json"), JSON.stringify({url:designState.url,body:designState.body,controls:designState.controls,errors},null,2));
  console.log(JSON.stringify({ runtimeLabel, menuItems, switchedToCli: !!codexItem, cliLabel, rejectionText, prototypeUrl:designState.url,prototypeBody:designState.body.slice(0,2800), errors, screenshots:[join(out,"software-platform-empty-light-1440x900.png"),join(out,"software-runtime-menu-1440x900.png"),join(out,"software-nonempty-rejection-1440x900.png"),join(out,"prototype-entry-1440x900.png")] }, null, 2));
} finally {
  ws?.close();
  child.kill();
}
