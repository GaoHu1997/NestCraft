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
const port = 9578;
const outDir = resolve("docs/Test/screenshots/cr048-kb-office-edit-native");
const resultFile = resolve("docs/Test/cr048-kb-office-edit-native.json");
const base = mkdtempSync(resolve("docs/tmp/cr048-v14-native-"));
mkdirSync(join(base, "roaming"));
mkdirSync(join(base, "local"));
mkdirSync(join(base,"temp"));
mkdirSync(join(base,"data/office/.cache"),{recursive:true});
copyFileSync(resolve("D:/work/NestCraft/docs/tmp/cr048-v14-native-bMcufz/data/office/.cache/LibreOffice_26.2.7_Win_x86-64.msi"),join(base,"data/office/.cache/LibreOffice_26.2.7_Win_x86-64.msi"));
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
try {
 await send('Runtime.enable');await send('Page.enable');
 await waitFor('window.__TAURI_INTERNALS__?.invoke && document.querySelector(".nav-item")',60000);
 libraryId=await invoke('kb_create_library',{name:'Office 编辑提交验证'});
 root=(await invoke('kb_list')).find(x=>x.id===libraryId).sourceRef;
 const seed=resolve('src-tauri/seed/knowledge/nestcraft-kb');
 for(const [from,name] of [['01-产品与定位/NestCraft-产品白皮书.docx','编辑.docx'],['07-参考资料/NestCraft-产品介绍.pptx','编辑.pptx'],['01-产品与定位/NestCraft-能力地图.xlsx','编辑.xlsx']])copyFileSync(join(seed,from),join(root,name));
 writeFileSync(join(root,'编辑.rtf'),'{\\rtf1\\ansi Original working copy test\\par}');
 for(const name of ['NestCraft-产品白皮书.doc','NestCraft-产品白皮书.dot','NestCraft-能力地图.xls','NestCraft-产品介绍.ppt','NestCraft-产品介绍.pps','NestCraft-产品介绍.pot'])copyFileSync(resolve('docs/tmp/knowledge-attachments/fixtures',name),join(root,name));
 await invoke('kb_scan',{id:libraryId});const task=await invoke('kb_scan_start',{libraryId,parentId:''});
 for(let i=0;i<100;i++){if((await invoke('kb_task_status',{libraryId,taskId:task.id})).phase==='completed')break;await wait(100);}
 const entries=(await invoke('kb_list_children',{libraryId,parentId:'',limit:100,requestId:crypto.randomUUID()})).items;
 await send('Page.reload');await waitFor('[...document.querySelectorAll(".nav-item")].some(n=>n.textContent.includes("知识库"))',60000);
 await js('[...document.querySelectorAll(".nav-item")].find(n=>n.textContent.includes("知识库")).click()');
 await waitFor('[...document.querySelectorAll(".kb-card")].some(n=>n.textContent.includes("Office 编辑提交验证"))');
 await js('(()=>{const c=[...document.querySelectorAll(".kb-card")].find(n=>n.textContent.includes("Office 编辑提交验证"));[...c.querySelectorAll("button")].find(b=>b.textContent.trim()==="进入").click()})()');
 await waitFor('document.querySelector(".kb-reader")');await send('Emulation.setDeviceMetricsOverride',{width:1280,height:800,deviceScaleFactor:1,mobile:false});
 const entry=entries.find(e=>e.title==='编辑.rtf');const before=readFileSync(join(root,entry.relativeUri));
 await clickFile(entry.title);await wait(600);await js('document.querySelector(".kb-mode-tabs button:last-child").click()');
 check('Office统一编辑Tab',await waitFor('document.querySelector(".kw-edit-session")'));
 await clickButton('创建并打开工作副本');
 check('创建工作副本真实IPC',await waitFor('document.querySelector(".kw-edit-session")?.textContent.includes("工作副本：")',20000));
 await screenshot('01-office-work-copy');
 const sessionText=await js('document.querySelector(".kw-edit-session").textContent');
 check('打开编辑不改原件',readFileSync(join(root,entry.relativeUri)).equals(before));
 let denied='';try{await invoke('kb_plugin_remove',{kind:'office'})}catch(e){denied=String(e)}check('编辑中拒绝卸载',denied.includes('工作副本'));
 writeFileSync(join(base,'office-edit-state.json'),JSON.stringify({base,libraryId,root,entry,sessionText,port},null,2));
 console.log('READY_FOR_NATIVE_EDIT',join(base,'office-edit-state.json'));
 if(process.argv.includes('--fixture')) {
  const workRoot=join(base,'data/office/edit-sessions');const dirs=(await import('node:fs')).readdirSync(workRoot);const session=JSON.parse(readFileSync(join(workRoot,dirs[0],'session.json'),'utf8'));
  const processes=execFileSync('powershell',['-NoProfile','-Command',"Get-CimInstance Win32_Process | Where-Object { $_.Name -like 'soffice*' } | Select-Object ProcessId,ExecutablePath | ConvertTo-Json -Compress"],{windowsHide:true,encoding:'utf8'});
  for(const proc of [].concat(JSON.parse(processes||'[]')))if(proc.ExecutablePath?.startsWith(base)) { try { execFileSync('taskkill',['/PID',String(proc.ProcessId),'/T','/F'],{windowsHide:true,stdio:'ignore'}); } catch {} }
  await wait(300);writeFileSync(session.workingPath,'{\\rtf1\\ansi NESTCRAFT_NATIVE_EDIT_20261129\\par}');
  writeFileSync(join(base,'native-edit-complete.json'),JSON.stringify({saved:true,nativeUi:false,method:'explicit test fixture changes working copy'}));
 }

 for(let i=0;i<120;i++) {if(existsSync(join(base,'native-edit-complete.json')))break;await wait(1000);}
 const state=JSON.parse(readFileSync(join(base,'native-edit-complete.json'),'utf8'));
 check('工作副本夹具修改已确认（原生UI未测）',state.saved===true);
 await clickButton('保存回知识库');await wait(500);
 check('修改提交写入原件',readFileSync(join(root,entry.relativeUri)).includes(Buffer.from('NESTCRAFT_NATIVE_EDIT_20261129')));
 await screenshot('02-office-committed');
 const originalNow=readFileSync(join(root,entry.relativeUri));
 writeFileSync(join(root,entry.relativeUri),'{\\rtf1\\ansi External changed source\\par}');
 await clickButton('保存回知识库');await wait(500);
 check('Office冲突拒绝覆盖',readFileSync(join(root,entry.relativeUri)).includes(Buffer.from('External changed'))&&await js('document.querySelector(".kw-edit-session [role=alert]")?.textContent.includes("冲突")'));
 await screenshot('03-office-conflict');
 check('成功写回与冲突后原件不同',!readFileSync(join(root,entry.relativeUri)).equals(originalNow));
 await clickButton('结束编辑');check('结束后回阅读',await waitFor('!document.querySelector(".kw-edit-session")'));
 check('未知会话拒绝提交',await invoke('kb_office_edit_commit',{sessionId:'unknown'}).then(()=>false,()=>true));
}catch(error){check('suite-exception',false,String(error));await screenshot('failure').catch(()=>{});}finally{writeFileSync(resultFile,JSON.stringify({date:new Date().toISOString(),base,libraryId,root,checks,errors},null,2));ws?.close();proc.kill();}
if(checks.some(c=>!c.ok)||errors.length)process.exitCode=1;



