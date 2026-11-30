import {execFileSync, spawn} from "node:child_process";
import {copyFileSync, cpSync, existsSync, mkdirSync, mkdtempSync, readFileSync, writeFileSync} from "node:fs";
import {tmpdir} from "node:os";
import {basename, join, resolve} from "node:path";

const recovery = process.argv.includes('--recovery');
const sidebarOnly = process.argv.includes('--sidebar');
const pluginsOnly = process.argv.includes('--plugins');
const headerLayoutOnly = process.argv.includes('--header-layout');
const headerOnly = process.argv.includes('--header') || headerLayoutOnly;
const focused = process.argv.includes('--focused') || headerOnly || sidebarOnly || pluginsOnly;
const outlinesOnly = process.argv.includes('--outlines');
const extra = process.argv.includes('--extra');
const port = 9580;
const outDir = resolve("docs/Test/screenshots/cr048-kb-final-v14-native");
const resultFile = resolve("docs/Test/cr048-kb-final-v14-native.json");
const base = mkdtempSync(resolve("docs/tmp/cr048-v14-native-"));
mkdirSync(join(base, "roaming"));
mkdirSync(join(base, "local"));
mkdirSync(join(base,"temp"));
if(process.env.NESTCRAFT_TEST_OFFICE_MSI&&existsSync(process.env.NESTCRAFT_TEST_OFFICE_MSI)){
  mkdirSync(join(base,"data/office/.cache"),{recursive:true});
  copyFileSync(process.env.NESTCRAFT_TEST_OFFICE_MSI,join(base,"data/office/.cache",basename(process.env.NESTCRAFT_TEST_OFFICE_MSI)));
}
mkdirSync(outDir, {recursive: true});
if (process.env.NESTCRAFT_TEST_OFFICE_ROOT && existsSync(process.env.NESTCRAFT_TEST_OFFICE_ROOT)) {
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
    TEMP: join(base,'temp'), TMP: join(base,'temp'),
    ...(pluginsOnly ? {NESTCRAFT_SOFFICE: join(base, "missing-office", "soffice.exe")} : {}),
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



let libraryId,root;
async function activity(key){await js('document.querySelector('+JSON.stringify('.kw-activity-rail [data-activity="'+key+'"]')+').click()');await wait(200);}
async function shot(name){const f=await screenshot(name);files.push(f);return f;}
try{
 await send('Runtime.enable');await send('Page.enable');await waitFor('window.__TAURI_INTERNALS__?.invoke&&document.querySelector(".nav-item")',60000);
 libraryId=await invoke('kb_create_library',{name:'收尾索引与插件验证'});root=(await invoke('kb_list')).find(x=>x.id===libraryId).sourceRef;
 writeFileSync(join(root,'星网.md'),'# 星网知识库\n\n通过全文检索查找星网文档。\n\n[[关系]]');writeFileSync(join(root,'关系.md'),'# 关系\n\n[[星网]]');
 writeFileSync(join(root,'宽表.csv'),'编号,名称,说明\r\n'+Array.from({length:170},(_,i)=>'00'+i+',文档,'+'嵌套滚动草稿保持'.repeat(20)).join('\r\n'));
 await invoke('kb_scan',{id:libraryId});const scan=await invoke('kb_scan_start',{libraryId,parentId:''});for(let i=0;i<150;i++){if((await invoke('kb_task_status',{libraryId,taskId:scan.id})).phase==='completed')break;await wait(100);}
 await send('Page.reload');await waitFor('[...document.querySelectorAll(".nav-item")].some(n=>n.textContent.includes("知识库"))',60000);await js('[...document.querySelectorAll(".nav-item")].find(n=>n.textContent.includes("知识库")).click()');await waitFor('[...document.querySelectorAll(".kb-card")].some(n=>n.textContent.includes("收尾索引与插件验证"))');await js('(()=>{const c=[...document.querySelectorAll(".kb-card")].find(n=>n.textContent.includes("收尾索引与插件验证"));[...c.querySelectorAll("button")].find(b=>b.textContent.trim()==="进入").click()})()');await waitFor('document.querySelector(".kb-reader")');await send('Emulation.setDeviceMetricsOverride',{width:1280,height:800,deviceScaleFactor:1,mobile:false});
 await js('document.querySelector("button[aria-label=重建全文索引]").click()');await shot('01-index-start');
 const indexed=await waitFor('document.querySelector(".kp-task-panel")?.textContent.includes("已发布索引快照")',60000);check('左上按钮真实索引成功发布快照',indexed,await js('document.querySelector(".kp-task-panel")?.innerText'));await shot('02-index-completed');
 const search=await invoke('kb_search_indexed',{libraryId,query:'星网',requestId:crypto.randomUUID()});check('真实已发布快照可检索正文',search.coverage.state==='ready'&&search.hits.length>0,{epoch:search.indexEpoch,count:search.hits.length});
 await activity('outline');await clickFile('宽表.csv');await waitFor('document.querySelector(".kf-table")');await js('document.querySelector(".kb-mode-tabs button:last-child").click()');await waitFor('document.querySelector("input[aria-label=B2]")');await js('(()=>{const e=document.querySelector("input[aria-label=B2]");Object.getOwnPropertyDescriptor(HTMLInputElement.prototype,"value").set.call(e,"保留滚动草稿");e.dispatchEvent(new Event("input",{bubbles:true}));e.focus();e.setSelectionRange(1,4)})()');await wait(850);
 const before=await js('(()=>{const e=document.querySelector(".kf-table-scroll"),outer=document.querySelector(".kw-scroll");return {width:e.clientWidth,outer:outer.scrollTop,hidden:!e.classList.contains("scrollbar-active"),scrollHeight:e.scrollHeight,clientHeight:e.clientHeight,scrollWidth:e.scrollWidth}})()');check('表格初始滚动条隐藏',before.hidden);await shot('03-table-idle');
 await js('(()=>{const e=document.querySelector(".kf-table-scroll");e.scrollTop=160;e.scrollLeft=80})()');await wait(100);check('嵌套表格真实滚动显示',await js('document.querySelector(".kf-table-scroll").classList.contains("scrollbar-active")'));await shot('04-table-active');await js('document.querySelector(".kf-table-scroll").scrollTop=260');await wait(400);check('嵌套表格连续滚动保持显示',await js('document.querySelector(".kf-table-scroll").classList.contains("scrollbar-active")'));await wait(400);check('表格停止隐藏且不改宽不唤醒父层',await js('!document.querySelector(".kf-table-scroll").classList.contains("scrollbar-active")&&document.querySelector(".kf-table-scroll").clientWidth==='+before.width+'&&document.querySelector(".kw-scroll").scrollTop==='+before.outer));
 check('滚动保留输入草稿和选区',await js('(()=>{const e=document.querySelector("input[aria-label=B2]");return e.value==="保留滚动草稿"&&e.selectionStart===1&&e.selectionEnd===4})()'));await shot('05-table-stopped');
 const csvBeforeRead=readFileSync(join(root,'宽表.csv'));await js('document.querySelector(".kb-mode-tabs button:first-child").click()');await js('document.querySelector(".kf-table-view").dispatchEvent(new KeyboardEvent("keydown",{key:"s",ctrlKey:true,bubbles:true,cancelable:true}))');await wait(350);check('阅读模式CtrlS不提交表格草稿',readFileSync(join(root,'宽表.csv')).equals(csvBeforeRead)&&await js('!document.querySelector(".kf-table input")'));await shot('05-table-reading');await js('document.querySelector(".kb-mode-tabs button:last-child").click()');check('切回编辑保留未提交表格草稿',await js('document.querySelector("input[aria-label=B2]")?.value==="保留滚动草稿"'));
 await send('Emulation.setDeviceMetricsOverride',{width:390,height:700,deviceScaleFactor:1,mobile:false});await js('document.querySelector(".kw-tree .pane-close")?.click()');check('窄屏表格无页面横向溢出',await js('document.documentElement.scrollWidth<=document.documentElement.clientWidth'));await shot('06-table-narrow');await send('Emulation.setDeviceMetricsOverride',{width:1280,height:800,deviceScaleFactor:1,mobile:false});
 await activity('plugins');await js('[...document.querySelectorAll(".kw-plugin-list-card")][0].click()');await wait(500);const managed=await invoke('kb_office_state');check('Office卸载前为隔离受管组件',managed.installed&&managed.managed);await shot('07-office-before-remove');await js('[...document.querySelectorAll(".kw-plugin-actions button")].find(b=>b.textContent.trim()==="卸载").click()');await shot('08-office-confirm-remove');await js('[...document.querySelectorAll(".kw-confirm button")].find(b=>b.textContent.trim()==="确认卸载").click()');await waitFor('document.querySelector(".kw-plugin-state")?.textContent==="未安装"',30000);const removed=await invoke('kb_office_state');check('通过插件详情真实卸载Office',!removed.installed&&!existsSync(join(base,'data/office/LibreOffice/program/soffice.exe')));check('卸载不影响原下载组件与知识原件',existsSync(join(process.env.NESTCRAFT_TEST_OFFICE_ROOT,'program/soffice.exe'))&&readFileSync(join(root,'星网.md'),'utf8').includes('全文检索'));await shot('09-office-removed');
}catch(error){check('suite-exception',false,String(error));await shot('failure').catch(()=>{});}finally{writeFileSync(resultFile,JSON.stringify({date:new Date().toISOString(),base,libraryId,root,checks,screenshots:files,errors},null,2));ws?.close();proc.kill();}
if(checks.some(c=>!c.ok)||errors.length)process.exitCode=1;

