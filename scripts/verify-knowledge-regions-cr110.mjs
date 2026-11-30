import {execFileSync, spawn} from "node:child_process";
import {copyFileSync, cpSync, existsSync, mkdirSync, mkdtempSync, readFileSync, writeFileSync} from "node:fs";
import {tmpdir} from "node:os";
import {basename, join, resolve} from "node:path";

const port = 9552;
const outDir = resolve("docs/Test/screenshots/knowledge-files-cr110");
const resultFile = resolve("docs/Test/cr110-regions-native.json");
const base = process.env.NESTCRAFT_SCROLL_TEST_BASE;
mkdirSync(join(base, "roaming"), {recursive:true});
mkdirSync(join(base, "local"), {recursive:true});
mkdirSync(outDir, {recursive: true});
if (!existsSync(join(base,"data","office","LibreOffice")) && process.env.NESTCRAFT_TEST_OFFICE_ROOT && existsSync(process.env.NESTCRAFT_TEST_OFFICE_ROOT)) {
  cpSync(process.env.NESTCRAFT_TEST_OFFICE_ROOT, join(base, "data", "office", "LibreOffice"), {recursive: true});
}

const exe = join(base, "agent-workbench.exe");
copyFileSync(resolve("src-tauri/target/debug/agent-workbench.exe"), exe);
const proc = spawn(exe, [], {
  cwd: base,
  windowsHide: true,
  stdio: "ignore",
  env: {
    ...process.env,
    APPDATA: join(base, "roaming"),
    LOCALAPPDATA: join(base, "local"),
    TAURI_SMOKE: "1",
    WEBVIEW2_USER_DATA_FOLDER: join(base, "webview2"),
    WEBVIEW2_ADDITIONAL_BROWSER_ARGUMENTS: `--remote-debugging-port=${port} --remote-allow-origins=*`,
  },
});

const wait = (ms) => new Promise((done) => setTimeout(done, ms));
const checks = [];
const files = [];
const errors = [];
let ws;
for (let index = 0; index < 160; index++) {
  try {
    const pages = await (await fetch(`http://127.0.0.1:${port}/json/list`)).json();
    const page = pages.find((item) => item.type === "page");
    if (page) {
      ws = new WebSocket(page.webSocketDebuggerUrl);
      break;
    }
  } catch {}
  await wait(250);
}

if (!ws) {
  proc.kill();
  throw new Error(`无法连接隔离 WebView2：${base}`);
}

await new Promise((done) => ws.addEventListener("open", done, {once: true}));
let serial = 0;
const pending = new Map();
ws.onmessage = (event) => {
  const message = JSON.parse(event.data);
  if (message.id) {
    pending.get(message.id)?.(message);
    pending.delete(message.id);
  }
  if (message.method === "Runtime.exceptionThrown") {
    errors.push(message.params.exceptionDetails.exception?.description || message.params.exceptionDetails.text);
  }
};

const send = (method, params = {}, timeout = 15000) => new Promise((done, fail) => {
  const id = ++serial;
  const timer = setTimeout(() => {
    pending.delete(id);
    fail(new Error(`CDP timeout: ${method}`));
  }, timeout);
  pending.set(id, (message) => {
    clearTimeout(timer);
    message.error ? fail(new Error(message.error.message)) : done(message.result);
  });
  ws.send(JSON.stringify({id, method, params}));
});

const js = async (expression, timeout = 15000) => {
  const response = await send("Runtime.evaluate", {expression, awaitPromise: true, returnByValue: true}, timeout);
  if (response.exceptionDetails) {
    throw new Error(response.exceptionDetails.exception?.description || response.exceptionDetails.text);
  }
  return response.result.value;
};

const invoke = async (command, args = {}, timeout = 15000) => {
  const result = await js(`(async () => {
    try {
      return {ok: true, value: await window.__TAURI_INTERNALS__.invoke(${JSON.stringify(command)},${JSON.stringify(args)})};
    } catch (error) {
      return {ok: false, error: error instanceof Error ? error.message : String(error)};
    }
  })()`, timeout);
  if (!result.ok) throw new Error(result.error);
  return result.value;
};

const check = (name, ok, detail) => {
  checks.push({name, ok: !!ok, ...(detail === undefined ? {} : {detail})});
  console.log(ok ? "PASS" : "FAIL", name, detail === undefined ? "" : detail);
};

const screenshot = async (name) => {
  const image = await send("Page.captureScreenshot", {format: "png", captureBeyondViewport: false});
  const file = join(outDir, `${name}.png`);
  writeFileSync(file, Buffer.from(image.data, "base64"));
  return file;
};

const waitFor = async (expression, timeout = 20000) => {
  const deadline = Date.now() + timeout;
  while (Date.now() < deadline) {
    if (await js(`Boolean(${expression})`)) return true;
    await wait(200);
  }
  return false;
};

const clickButton = async (text) => js(`(() => {
  const item = [...document.querySelectorAll("button,a,.nav-item")]
    .find(element => element.textContent.trim() === ${JSON.stringify(text)});
  if (!item) return false;
  item.click();
  return true;
})()`);

const clickFile = async (title) => {
  for (let top = 0; top <= 12000; top += 300) {
    const clicked = await js(`(() => {
      const viewport = document.querySelector(".kp-tree-viewport");
      if (!viewport) return false;
      viewport.scrollTop = ${top};
      viewport.dispatchEvent(new Event("scroll", {bubbles: true}));
      return false;
    })()`);
    void clicked;
    await wait(80);
    const found = await js(`(() => {
      const button = [...document.querySelectorAll(".kp-tree-label")]
        .find(element => element.textContent.trim() === ${JSON.stringify(title)});
      if (!button) return false;
      button.click();
      return true;
    })()`);
    if (found) return true;
  }
  return false;
};


try{
 await send('Runtime.enable');await send('Page.enable');await waitFor(`[...document.querySelectorAll('.nav-item')].some(n=>n.textContent.includes('知识库'))`,60000);
 const id=await invoke('kb_create_library',{name:'本地滚动区域-'+Date.now()});const library=(await invoke('kb_list')).find(l=>l.id===id);
 for(const name of ['配置.yaml','未知.bin','扫描.tiff'])copyFileSync(resolve('docs/tmp/knowledge-attachments/fixtures',name),join(library.sourceRef,name));
 const zip=new(await import('jszip')).default();for(let i=0;i<151;i++)zip.file(String(i).padStart(3,'0')+'.yaml','NestCraft 本地原文\n'+'条目: 本地文件\n'.repeat(150));writeFileSync(join(library.sourceRef,'区域.zip'),await zip.generateAsync({type:'nodebuffer'}));
 const task=await invoke('kb_scan_start',{libraryId:id,parentId:''});for(let i=0;i<100;i++){if((await invoke('kb_task_status',{libraryId:id,taskId:task.id})).phase==='completed')break;await wait(100)}
 await send('Page.reload');await waitFor(`[...document.querySelectorAll('.nav-item')].some(n=>n.textContent.includes('知识库'))`,60000);await js(`[...document.querySelectorAll('.nav-item')].find(n=>n.textContent.includes('知识库')).click()`);await waitFor('document.querySelector(".kb-card")');await js(`(()=>{const c=[...document.querySelectorAll('.kb-card')].find(n=>n.textContent.includes('本地滚动区域'));[...c.querySelectorAll('button')].find(b=>b.textContent.trim()==='进入').click()})()`);await waitFor('document.querySelector(".kb-reader")');
 for(const [name,selector,key] of [['配置.yaml','.kf-file-stage','source'],['未知.bin','.kf-file-stage','bytes'],['扫描.tiff','.kf-image-stage','image'],['区域.zip','.kf-archive-list','zip-list'],['区域.zip','.kf-archive-body','zip-body']]){
  await clickFile(name);await waitFor(`document.querySelector('${selector}')`);
  if(key==='image'){await waitFor(`document.querySelector('.kf-image-stage img')?.naturalWidth>0`);await js(`(()=>{const e=document.querySelector('[aria-label="图片缩放"]');e.value='200';e.dispatchEvent(new Event('change',{bubbles:true}))})()`);await wait(300)}
  if(key==='zip-body'){await js(`document.querySelector('.kf-archive-list button').click()`);await waitFor(`document.querySelector('.kf-archive-body .kf-source')`)}
  for(const width of [1280,390]){
   await send('Emulation.setDeviceMetricsOverride',{width,height:width===390?844:800,deviceScaleFactor:1,mobile:false});await js(`document.documentElement.dataset.theme=${JSON.stringify(width===390?'dark':'light')}`);await wait(900);
   const state=()=>js(`(()=>{const e=document.querySelector('${selector}');return {top:e.scrollTop,left:e.scrollLeft,width:e.clientWidth,height:e.clientHeight,scrollHeight:e.scrollHeight,scrollWidth:e.scrollWidth,active:e.classList.contains('scrollbar-active'),outer:document.querySelector('.kw-scroll').classList.contains('scrollbar-active')}})()`);
   const initial=await state();check(key+width+' 初始隐藏',!initial.active,initial);await screenshot(key+'-'+width+'-initial');
   await js(`(()=>{const e=document.querySelector('${selector}');window.__regionScroll=setInterval(()=>{e.scrollTop+=4;e.scrollLeft+=4},60)})()`);await wait(200);const active=await state();check(key+width+' 实际滚动显示',(active.top>initial.top||active.left>initial.left)&&active.active,active);await screenshot(key+'-'+width+'-active');
   await js('clearInterval(window.__regionScroll)');await wait(900);const idle=await state();check(key+width+' 停止隐藏宽度与嵌套保持',!idle.active&&!idle.outer&&idle.width===initial.width,idle);await screenshot(key+'-'+width+'-idle');
  }
 }
 check('无桌面JS异常',errors.length===0,errors);
}catch(e){check('exception',false,String(e));await screenshot('region-failure').catch(()=>{})}finally{writeFileSync(resultFile,JSON.stringify({date:new Date().toISOString(),scope:'real native overflow regions, production frontend',checks,errors},null,2));ws?.close();proc.kill()}
if(checks.some(c=>!c.ok))process.exitCode=1;
