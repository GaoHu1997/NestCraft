import {execFileSync, spawn} from "node:child_process";
import {copyFileSync, cpSync, existsSync, mkdirSync, mkdtempSync, readFileSync, writeFileSync} from "node:fs";
import {tmpdir} from "node:os";
import {basename, dirname, join, resolve} from "node:path";

const recovery = process.argv.includes('--recovery');
const sidebarOnly = process.argv.includes('--sidebar');
const pluginsOnly = process.argv.includes('--plugins');
const headerLayoutOnly = process.argv.includes('--header-layout');
const headerOnly = process.argv.includes('--header') || headerLayoutOnly;
const focused = process.argv.includes('--focused') || headerOnly || sidebarOnly || pluginsOnly;
const outlinesOnly = process.argv.includes('--outlines');
const extra = process.argv.includes('--extra');
const port = 9579;
const outDir = resolve("docs/Test/screenshots/cr048-kb-office-matrix-native");
const resultFile = resolve("docs/Test/cr048-kb-office-matrix-native.json");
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

const JSZip=(await import('jszip')).default;
const marker='NESTCRAFT_EDIT_20261129';
let libraryId,root;
const rows=[];
const officeRoot=process.env.NESTCRAFT_TEST_OFFICE_ROOT;
if(!officeRoot)throw Error('NESTCRAFT_TEST_OFFICE_ROOT must name the isolated managed runtime');
function stopEditors(){
 const raw=execFileSync('powershell',['-NoProfile','-Command',"Get-CimInstance Win32_Process | Where-Object { $_.Name -like 'soffice*' } | Select-Object ProcessId,ExecutablePath | ConvertTo-Json -Compress"],{windowsHide:true,encoding:'utf8'});
 for(const process of [].concat(JSON.parse(raw||'[]')))if(process.ExecutablePath?.startsWith(base)){try{execFileSync('taskkill',['/PID',String(process.ProcessId),'/T','/F'],{windowsHide:true,stdio:'ignore'});}catch{}}
}
try{
 await send('Runtime.enable');await send('Page.enable');await waitFor('window.__TAURI_INTERNALS__?.invoke&&document.querySelector(".nav-item")',60000);
 libraryId=await invoke('kb_create_library',{name:'Office 10种格式写回矩阵'});root=(await invoke('kb_list')).find(x=>x.id===libraryId).sourceRef;
 const seed=resolve('src-tauri/seed/knowledge/nestcraft-kb'),changed=join(base,'changed');mkdirSync(changed);
 const sources={docx:join(seed,'01-产品与定位/NestCraft-产品白皮书.docx'),pptx:join(seed,'07-参考资料/NestCraft-产品介绍.pptx'),xlsx:join(seed,'01-产品与定位/NestCraft-能力地图.xlsx')};
 for(const [ext,path] of Object.entries(sources)){
  const zip=await JSZip.loadAsync(readFileSync(path));let count=0;
  for(const name of Object.keys(zip.files).filter(n=>n.endsWith('.xml'))){const content=await zip.file(name).async('string');if(content.includes('NestCraft')){zip.file(name,content.replaceAll('NestCraft',marker));count++;}}
  if(ext==='xlsx'&&count===0){const name='xl/worksheets/sheet1.xml';const body=await zip.file(name).async('string');zip.file(name,body.replace(/<t>[^<]*<\/t>/,'<t>'+marker+'</t>'));count++;}
  check(ext+'工作副本夹具含实际文本修改',count>0);writeFileSync(join(changed,'changed.'+ext),await zip.generateAsync({type:'nodebuffer',compression:'DEFLATE'}));
 }
 const filters={doc:['docx','MS Word 97'],dot:['docx','MS Word 97 Vorlage'],xls:['xlsx','MS Excel 97'],ppt:['pptx','MS PowerPoint 97'],pps:['pptx','MS PowerPoint 97 AutoPlay'],pot:['pptx','MS PowerPoint 97 Vorlage']};
 for(const [ext,[source,filter]]of Object.entries(filters)){
  const profile=join(base,'convert-'+ext),out=join(changed,ext);mkdirSync(out);
  execFileSync(join(officeRoot,'program/soffice.exe'),['-env:UserInstallation='+new URL('file:///'+profile.replaceAll('\\','/')).href,'--headless','--norestore','--nofirststartwizard','--convert-to',ext+':'+filter,'--outdir',out,join(changed,'changed.'+source)],{windowsHide:true,timeout:90000,stdio:'pipe',env:{...process.env,TEMP:join(base,'temp'),TMP:join(base,'temp')}});
  check(ext+'真实LibreOffice导出修改夹具',existsSync(join(out,'changed.'+ext)));
 }
 const fixtures=resolve('docs/tmp/knowledge-attachments/fixtures');
 const originals={doc:'NestCraft-产品白皮书.doc',dot:'NestCraft-产品白皮书.dot',xls:'NestCraft-能力地图.xls',ppt:'NestCraft-产品介绍.ppt',pps:'NestCraft-产品介绍.pps',pot:'NestCraft-产品介绍.pot'};
 for(const ext of ['doc','dot','docx','rtf','xls','xlsx','ppt','pps','pot','pptx']){
  if(ext==='rtf'){writeFileSync(join(root,'编辑.rtf'),'{\\rtf1\\ansi Original RTF\\par}');writeFileSync(join(changed,'changed.rtf'),'{\\rtf1\\ansi '+marker+'\\par}');}
  else copyFileSync(sources[ext]??join(fixtures,originals[ext]),join(root,'编辑.'+ext));
 }
 await invoke('kb_scan',{id:libraryId});const scan=await invoke('kb_scan_start',{libraryId,parentId:''});for(let i=0;i<100;i++){if((await invoke('kb_task_status',{libraryId,taskId:scan.id})).phase==='completed')break;await wait(100);}
 const entries=(await invoke('kb_list_children',{libraryId,parentId:'',limit:100,requestId:crypto.randomUUID()})).items;
 await send('Page.reload');await waitFor('[...document.querySelectorAll(".nav-item")].some(n=>n.textContent.includes("知识库"))',60000);await js('[...document.querySelectorAll(".nav-item")].find(n=>n.textContent.includes("知识库")).click()');
 await waitFor('[...document.querySelectorAll(".kb-card")].some(n=>n.textContent.includes("Office 10种格式写回矩阵"))');await js('(()=>{const c=[...document.querySelectorAll(".kb-card")].find(n=>n.textContent.includes("Office 10种格式写回矩阵"));[...c.querySelectorAll("button")].find(b=>b.textContent.trim()==="进入").click()})()');await waitFor('document.querySelector(".kb-reader")');await send('Emulation.setDeviceMetricsOverride',{width:1280,height:800,deviceScaleFactor:1,mobile:false});
 for(const entry of entries){
  const ext=entry.relativeUri.split('.').pop();const before=readFileSync(join(root,entry.relativeUri));const source=join(changed,filters[ext]?ext:'','changed.'+ext);const expected=readFileSync(source);
  await clickFile(entry.title);await wait(400);await js('document.querySelector(".kb-mode-tabs button:last-child").click()');
  const opened=await js('(()=>{const b=[...document.querySelectorAll(".kw-edit-session button")].find(x=>x.textContent.includes("创建并打开工作副本"));if(!b)return false;b.click();return true})()');
  check(ext+'通过Office编辑界面打开受管副本',opened);
  await waitFor('document.querySelector(".kw-edit-session")?.textContent.includes("工作副本：")',20000);
  // The UI launches the isolated native editor; close only that test process before installing
  // deterministic saved-content fixtures, while the real session and page state remain active.
  const sessionText=await js('document.querySelector(".kw-edit-session")?.innerText||""');
  const workingPath=sessionText.split('工作副本：')[1]?.split(/\r?\n/)[0]?.trim();
  if(!workingPath)throw Error(ext+"UI没有显示工作副本路径");
  const session={sessionId:basename(dirname(workingPath)),noteId:entry.noteId,workingPath};
  if(!/^[0-9a-f-]{36}$/i.test(session.sessionId))throw Error(ext+"UI工作副本会话标识无效："+session.sessionId);
  check(ext+'创建独立副本不改原件',readFileSync(join(root,entry.relativeUri)).equals(before)&&readFileSync(session.workingPath).equals(before));
  stopEditors();await wait(250);copyFileSync(source,session.workingPath);
  const saveClicked=await js('(()=>{const b=[...document.querySelectorAll(".kw-edit-session button")].find(x=>x.textContent.includes("保存回知识库"));if(!b||b.disabled)return false;b.click();return true})()');
  check(ext+'通过Office编辑界面提交',saveClicked);
  await waitFor('document.querySelector(".kw-edit-session")?.textContent.includes("已保存回知识库")',20000);
  const result=await invoke('kb_office_edit_commit',{sessionId:session.sessionId});
  const saved=readFileSync(join(root,entry.relativeUri)).equals(expected)&&!expected.equals(before);
  check(ext+'原格式修改真实提交',saved&&result.noteId===entry.noteId);
  // Second commit must use the newly advanced baseline.
  check(ext+'再次提交基线已更新',(await invoke('kb_office_edit_commit',{sessionId:session.sessionId})).hash===result.hash);
  const file=await screenshot(ext+'-committed');rows.push({format:ext,sessionId:session.sessionId,beforeBytes:before.length,afterBytes:expected.length,saved,screenshot:file,editingMethod:'Office CLI export / XML text edit fixture; native keystrokes not tested'});
  await js('(()=>{const b=[...document.querySelectorAll(".kw-edit-session button")].find(x=>x.textContent.trim()==="结束编辑");b?.click()})()');await wait(250);
  check(ext+'结束编辑返回阅读态',await js('document.querySelector(".kb-mode-tabs button[aria-selected=true]")?.textContent.trim()==="阅读"'));
  rows[rows.length-1].readingScreenshot=await screenshot(ext+'-reading-after-commit');
 }
 check('10种Office格式全部覆盖',rows.length===10&&rows.every(r=>r.saved));
 // Invalid file cannot become an editable session.
 const damaged=join(root,'编辑.doc');writeFileSync(damaged,'invalid file');const doc=entries.find(e=>e.relativeUri==='编辑.doc');
 check('损坏Office拒绝创建编辑副本',await invoke('kb_office_edit_open',{id:libraryId,noteId:doc.noteId}).then(()=>false,error=>String(error).includes('CORRUPT')));
}catch(error){check('suite-exception',false,String(error));await screenshot('failure').catch(()=>{});}finally{stopEditors();writeFileSync(resultFile,JSON.stringify({date:new Date().toISOString(),base,libraryId,root,scope:'Real Tauri IPC; file edits use explicit synthetic fixtures and real LibreOffice CLI export. Native UI keystrokes are unverified.',checks,rows,errors},null,2));ws?.close();proc.kill();}
if(checks.some(c=>!c.ok)||errors.length)process.exitCode=1;

