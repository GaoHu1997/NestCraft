import assert from "node:assert/strict";
import {mkdir, mkdtemp, readFile, writeFile} from "node:fs/promises";
import {tmpdir} from "node:os";
import {join, resolve} from "node:path";
import {spawn} from "node:child_process";
import {createServer} from "node:http";
import {build} from "esbuild";
import {setTimeout as delay} from "node:timers/promises";

const out = resolve("docs/Test/cr130-agent-logo");
await mkdir(out, {recursive:true});
await mkdir("docs/tmp/cr130-logo-bundle", {recursive:true});
await build({entryPoints:["scripts/cr130-agent-logo-harness.tsx"],bundle:true,format:"esm",platform:"browser",target:"chrome105",outdir:"docs/tmp/cr130-logo-bundle",alias:{"@":resolve("src")},logLevel:"warning"});
await writeFile("docs/tmp/cr130-logo.html",'<!doctype html><html lang="zh-CN"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><link rel="stylesheet" href="./cr130-logo-bundle/cr130-agent-logo-harness.css"></head><body><div id="root"></div><script type="module" src="./cr130-logo-bundle/cr130-agent-logo-harness.js"></script></body></html>');
const server = createServer(async(req,res)=>{
  try {
    const pathname = decodeURIComponent(req.url.split("?")[0]);
    const file = resolve(pathname.startsWith("/ui/") ? "public" + pathname : "." + pathname);
    if (!file.startsWith(process.cwd())) throw Error("path");
    const content = await readFile(file);
    res.writeHead(200,{"content-type":file.endsWith(".js")?"text/javascript":file.endsWith(".css")?"text/css":file.endsWith(".svg")?"image/svg+xml":"text/html"});
    res.end(content);
  } catch {res.writeHead(404);res.end();}
});
await new Promise(resolve => server.listen(0,"127.0.0.1",resolve));
const profile = await mkdtemp(join(tmpdir(),"nestcraft-cr130-logo-"));
const chrome = spawn("C:/Program Files/Google/Chrome/Application/chrome.exe",["--headless=new","--disable-gpu","--no-first-run","--remote-debugging-port=0",`--user-data-dir=${profile}`,"about:blank"],{stdio:"ignore",windowsHide:true});
let ws,sequence=0;
const results=[],exceptions=[],pending=new Map();
try {
  let port;
  for(let attempt=0;attempt<80&&!port;attempt++){try{port=Number((await readFile(join(profile,"DevToolsActivePort"),"utf8")).split("\n")[0]);}catch{await delay(100);}}
  const pages=await(await fetch(`http://127.0.0.1:${port}/json/list`)).json();
  ws=new WebSocket(pages.find(p=>p.type==="page").webSocketDebuggerUrl);
  await new Promise((resolve,reject)=>{ws.onopen=resolve;ws.onerror=reject;});
  ws.onmessage=({data})=>{const message=JSON.parse(data);if(message.id)pending.get(message.id)?.(message);if(message.method==="Runtime.exceptionThrown")exceptions.push(message.params.exceptionDetails);};
  const cdp=(method,params={})=>new Promise((resolve,reject)=>{const id=++sequence,timer=setTimeout(()=>reject(Error(method)),10000);pending.set(id,message=>{clearTimeout(timer);pending.delete(id);message.error?reject(Error(JSON.stringify(message.error))):resolve(message.result);});ws.send(JSON.stringify({id,method,params}));});
  const js=async expression=>{const value=await cdp("Runtime.evaluate",{expression,returnByValue:true,awaitPromise:true});if(value.exceptionDetails)throw Error(value.exceptionDetails.text);return value.result.value;};
  const check=async(name,expression)=>{assert.ok(await js(expression),name);results.push(name);};
  const shot=async name=>writeFile(join(out,name+".png"),Buffer.from((await cdp("Page.captureScreenshot",{format:"png"})).data,"base64"));
  await cdp("Page.enable");await cdp("Runtime.enable");
  await cdp("Emulation.setDeviceMetricsOverride",{width:1440,height:900,deviceScaleFactor:1,mobile:false});
  await cdp("Page.navigate",{url:`http://127.0.0.1:${server.address().port}/docs/tmp/cr130-logo.html`});
  for(let attempt=0;attempt<60&&!await js("Boolean(window.__cr130Logo)");attempt++)await delay(100);
  await check("运行身份、代次、未知和事件裁剪的行为回归", "window.__cr130Logo.failures.length===0");
  await js("document.querySelector('.chat-turn-process').open=true");
  await check("同名八次调用保持独立，等待工具保留", "document.querySelectorAll('.chat-agent-event').length===8 && document.body.textContent.includes('wait_subagent')");
  for(let attempt=0;attempt<30&&!await js("[...document.querySelectorAll('.chat-agent-cli-mark img')].every(e=>e.complete&&e.naturalWidth>0)");attempt++)await delay(100);
  await check("实际三 CLI 和原生 Codex 使用已加载品牌原图", "[...document.querySelectorAll('.chat-agent-cli-mark img')].length===4 && [...document.querySelectorAll('.chat-agent-cli-mark')].map(e=>e.dataset.actualCli).join(',')==='codex,claude,grok,codex' && [...document.querySelectorAll('.chat-agent-cli-mark img')].every(e=>e.complete&&e.naturalWidth>0)");
  await check("失败、等待启动和未知记录保持通用标志", "[...document.querySelectorAll('.chat-agent-event')].filter(e=>!e.querySelector('.chat-agent-cli-mark')).length===4");
  await shot("light-1440-calls");
  await js("const event=document.querySelector('.chat-agent-event');event.open=true;event.querySelector('.chat-agent-raw').open=true;const t=document.querySelector('textarea');t.setSelectionRange(1,3);window.__draft=t;document.documentElement.dataset.theme='dark'");
  await cdp("Emulation.setDeviceMetricsOverride",{width:390,height:844,deviceScaleFactor:1,mobile:false});
  await delay(850);
  await check("窄栏深色品牌标志浅底保留原色", "getComputedStyle(document.querySelector('[data-actual-cli=codex]')).backgroundColor==='rgb(220, 224, 229)' && getComputedStyle(document.querySelector('[data-actual-cli=grok]')).backgroundColor==='rgb(220, 224, 229)' && getComputedStyle(document.querySelector('[data-actual-cli=claude]')).backgroundColor==='rgba(0, 0, 0, 0)' && document.documentElement.scrollWidth===390");
  await shot("dark-390-initial");
  const point=await js("(()=>{const r=document.querySelector('.chat-agent-raw pre').getBoundingClientRect();return {x:r.left+20,y:r.top+40}})()");
  await check("嵌套原始输入初始透明且可滚动", "(()=>{const e=document.querySelector('.chat-agent-raw pre');return e.scrollHeight>e.clientHeight&&!e.classList.contains('scrollbar-active')&&getComputedStyle(e).scrollbarColor.startsWith('rgba(0, 0, 0, 0)')})()");
  await cdp("Input.dispatchMouseEvent",{type:"mouseMoved",...point});await delay(100);
  await check("静止悬停不唤醒", "!document.querySelector('.chat-agent-raw pre').classList.contains('scrollbar-active')");
  const scroll=()=>cdp("Input.dispatchMouseEvent",{type:"mouseWheel",...point,deltaX:0,deltaY:120});
  await scroll();await delay(130);
  await check("实际滚动显示且父容器隔离", "document.querySelector('.chat-agent-raw pre').scrollTop>0&&document.querySelector('.chat-agent-raw pre').classList.contains('scrollbar-active')&&!document.querySelector('.chat-msgs').classList.contains('scrollbar-active')");
  await shot("dark-390-scrolling");
  await delay(320);await scroll();await delay(400);
  await check("连续滚动重置700ms计时", "document.querySelector('.chat-agent-raw pre').classList.contains('scrollbar-active')");
  await shot("dark-390-continuous");await delay(400);
  await check("停止隐藏，原稿与选区保持", "!document.querySelector('.chat-agent-raw pre').classList.contains('scrollbar-active')&&window.__draft===document.querySelector('textarea')&&window.__draft.value==='保留草稿与选区'&&window.__draft.selectionStart===1&&window.__draft.selectionEnd===3");
  await shot("dark-390-idle");
  const messagePoint=await js("(()=>{const r=document.querySelector('.chat-msgs').getBoundingClientRect();return {x:r.right-16,y:r.top+22}})()");
  await cdp("Input.dispatchMouseEvent",{type:"mouseWheel",...messagePoint,deltaX:0,deltaY:150});await delay(130);
  await check("消息列实际滚动独立显示", "document.querySelector('.chat-msgs').scrollTop>0&&document.querySelector('.chat-msgs').classList.contains('scrollbar-active')&&!document.querySelector('.chat-agent-raw pre').classList.contains('scrollbar-active')");
  await shot("dark-390-messages-scrolling");await delay(750);
  await check("消息列停止后隐藏，草稿选区保持", "!document.querySelector('.chat-msgs').classList.contains('scrollbar-active')&&window.__draft.selectionStart===1&&window.__draft.selectionEnd===3");
  await shot("dark-390-messages-idle");
  await js("window.__cr130Logo.reload()");await delay(100);
  await check("快照刷新同次卡片和品牌不重复，草稿保留", "document.querySelectorAll('.chat-agent-event').length===8&&document.querySelectorAll('.chat-agent-cli-mark').length===4&&window.__draft===document.querySelector('textarea')&&window.__draft.selectionStart===1");
  assert.equal(exceptions.length,0);
} finally {
  ws?.close();chrome.kill();server.closeAllConnections();server.close();
  await writeFile(join(out,"results.json"),JSON.stringify({results,exceptions},null,2));
  console.log(JSON.stringify({results,exceptions}));
}

