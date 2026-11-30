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
const formatFilter=process.argv.find(a=>a.startsWith('--formats='))?.slice(10).split(',');
const readOnly=process.argv.includes('--read-only');
const port = 9583;
const outDir = resolve(`docs/Test/screenshots/cr048-kb-onlyoffice-v15-native${readOnly?'-read-matrix':''}`);
const resultFile = resolve(`docs/Test/cr048-kb-onlyoffice-v15-native${readOnly?'-read-matrix':''}.json`);
const base = process.env.NESTCRAFT_TEST_ONLYOFFICE_BASE || mkdtempSync(resolve("docs/tmp/cr048-v15-native-"));
mkdirSync(join(base, "roaming"),{recursive:true});
mkdirSync(join(base, "local"),{recursive:true});
mkdirSync(join(base,"temp"),{recursive:true});
if(process.env.NESTCRAFT_TEST_OFFICE_MSI&&existsSync(process.env.NESTCRAFT_TEST_OFFICE_MSI)){
  mkdirSync(join(base,"data/office/.cache"),{recursive:true});
  copyFileSync(process.env.NESTCRAFT_TEST_OFFICE_MSI,join(base,"data/office/.cache",basename(process.env.NESTCRAFT_TEST_OFFICE_MSI)));
}
mkdirSync(outDir, {recursive: true});
if (process.env.NESTCRAFT_TEST_OFFICE_ROOT && existsSync(process.env.NESTCRAFT_TEST_OFFICE_ROOT)) {
  cpSync(process.env.NESTCRAFT_TEST_OFFICE_ROOT, join(base, "data", "office", "LibreOffice"), {recursive: true});
}

const cache=join(base,'data/office/onlyoffice/cache');mkdirSync(cache,{recursive:true});
copyFileSync(resolve('docs/tmp/onlyoffice-local-research/onlyoffice-documentserver.exe'),join(cache,'onlyoffice-documentserver.exe'));
copyFileSync(resolve('docs/tmp/onlyoffice-local-research/innounp.zip'),join(cache,'innounp.zip'));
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
    if (found) return await waitFor(`document.querySelector('.kp-tree-entry.selected .kp-tree-label')?.textContent.trim()===${JSON.stringify(title)}`);
  }
  return false;
};



let libraryId,root,browser;const rows=[];
const {createRequire}=await import('node:module');const require=createRequire(import.meta.url);const {chromium}=require('C:/Program Files/WindowsApps/OpenAI.CodexPrimaryRuntime.v26-1123-915-0_26.1123.915.0_x64__3k8sg7r9htsxt/dependencies/node/node_modules/playwright');
const hash=bytes=>require('node:crypto').createHash('sha256').update(bytes).digest('hex');
const saveReport=()=>writeFileSync(resultFile,JSON.stringify({date:new Date().toISOString(),base,libraryId,root,checks,rows,screenshots:files,errors,exeSha256:hash(readFileSync(exe)),scope:'Isolated real Tauri IPC and WebView2. Official verified package cache reused; no installed app data touched.'},null,2));
try{
 await send('Runtime.enable');await send('Page.enable');await waitFor('window.__TAURI_INTERNALS__?.invoke&&document.querySelector(".nav-item")',60000);
 check('安装状态可读取',typeof (await invoke('kb_onlyoffice_state')).installed==='boolean');
 console.log('Installing verified official package into',base);const prepared=await invoke('kb_onlyoffice_prepare',{},600000);check('缓存校验后真实提取、字体生成与启动成功',prepared.installed&&prepared.running,prepared);saveReport();
 const libraryName='ONLYOFFICE 内嵌验证 '+Date.now();libraryId=await invoke('kb_create_library',{name:libraryName});root=(await invoke('kb_list')).find(x=>x.id===libraryId).sourceRef;
 const fixtures=resolve('docs/tmp/cr048-v14-native-IN8Q6I/data/knowledge/本地工作区完整测试');
 const originals={doc:'NestCraft-产品白皮书.doc',dot:'NestCraft-产品白皮书.dot',docx:'阅读.docx',rtf:'阅读.rtf',xls:'NestCraft-能力地图.xls',xlsx:'阅读.xlsx',ppt:'NestCraft-产品介绍.ppt',pps:'NestCraft-产品介绍.pps',pot:'NestCraft-产品介绍.pot',pptx:'阅读.pptx'};
 for(const[ext,name]of Object.entries(originals))copyFileSync(join(fixtures,name),join(root,'测试.'+ext));
 await invoke('kb_scan',{id:libraryId});const task=await invoke('kb_scan_start',{libraryId,parentId:''});for(let i=0;i<100;i++){if((await invoke('kb_task_status',{libraryId,taskId:task.id})).phase==='completed')break;await wait(100);}
 const entries=(await invoke('kb_list_children',{libraryId,parentId:'',limit:100,requestId:crypto.randomUUID()})).items;
 browser=await chromium.connectOverCDP('http://127.0.0.1:'+port);const page=browser.contexts()[0].pages().find(p=>p.url().includes('tauri'))??browser.contexts()[0].pages()[0];
 await send('Page.reload');await waitFor('[...document.querySelectorAll(".nav-item")].some(n=>n.textContent.includes("知识库"))',60000);await js('[...document.querySelectorAll(".nav-item")].find(n=>n.textContent.includes("知识库")).click()');
 await waitFor(`[...document.querySelectorAll(".kb-card")].some(n=>n.textContent.includes(${JSON.stringify(libraryName)}))`);await js(`(()=>{const c=[...document.querySelectorAll(".kb-card")].find(n=>n.textContent.includes(${JSON.stringify(libraryName)}));[...c.querySelectorAll("button")].find(b=>b.textContent.trim()==="进入").click()})()`);await waitFor('document.querySelector(".kb-reader")');await send('Emulation.setDeviceMetricsOverride',{width:1440,height:900,deviceScaleFactor:1,mobile:false});
 await js('document.querySelector(".kw-activity-rail [data-activity=plugins]").click()');await waitFor('document.querySelector(".kw-plugin-detail[data-plugin=onlyoffice]")?.textContent.includes("已就绪")');check('插件列表提供ONLYOFFICE主插件和可选兼容组件',await js('document.querySelectorAll(".kw-plugin-list-card").length===3&&document.querySelector(".kw-plugin-list").textContent.includes("可选")'));files.push(await screenshot('01-plugin-ready'));
 await js('document.querySelector(".kw-activity-rail [data-activity=outline]").click()');
 let activeTitle='';
 async function settle(expected='reading'){for(let n=0;n<150;n++){if(n%5===0)await js('(()=>{if(document.querySelector(".empty")?.textContent.includes("BUSY_RETRY")){[...document.querySelectorAll(".empty button")].find(b=>b.textContent.trim()==="重试")?.click();}})()');const view=await js('({phase:document.querySelector(".kw-onlyoffice")?.dataset.phase,title:document.querySelector(".kw-onlyoffice-frame")?.title})');if(view.title?.startsWith(activeTitle+' · ')&&[expected,'error'].includes(view.phase))return view.phase;await wait(400);}return 'timeout';}
 for(const entry of [...entries].filter(e=>!formatFilter||formatFilter.includes(e.relativeUri.split('.').pop())).sort((a,b)=>{const order=["docx","xlsx","pptx","doc","dot","rtf","xls","ppt","pps","pot"];return order.indexOf(a.relativeUri.split(".").pop())-order.indexOf(b.relativeUri.split(".").pop());})){
   const ext=entry.relativeUri.split('.').pop(),before=readFileSync(join(root,entry.relativeUri));activeTitle=entry.title;check(ext+'选中正确文件',await clickFile(entry.title));const phase=await settle();check(ext+'真实内核阅读就绪',phase==='reading',phase);const row={format:ext,readingPhase:phase,originalHash:hash(before),screenshots:[]};rows.push(row);row.screenshots.push(await screenshot(ext+'-read'));saveReport();
   if(phase!=='reading')continue;
   check(ext+'阅读不改原件',readFileSync(join(root,entry.relativeUri)).equals(before));
   if(readOnly)continue;
   await page.locator('.kb-mode-tabs button').last().click();
   if(!['docx','xlsx','pptx'].includes(ext)){await page.getByRole('button',{name:'转换并编辑副本',exact:true}).waitFor({timeout:15000});check(ext+'编辑明确转换副本',await page.locator('.kw-onlyoffice-state').innerText().then(t=>t.includes('旧原件保留')));await page.getByRole('button',{name:'转换并编辑副本',exact:true}).click();}
   const editPhase=await settle('saved');row.editingPhase=editPhase;check(ext+'编辑内核就绪',editPhase==='saved',editPhase);row.screenshots.push(await screenshot(ext+'-edit'));saveReport();if(editPhase!=='saved')break;
   const host=page.frames().find(f=>f.url().includes('/session/')&&f.url().endsWith('/host'));const editor=page.frames().find(f=>f.url().includes('/apps/')&&/documenteditor|spreadsheeteditor|presentationeditor/.test(f.url()));if(!host||!editor)throw Error('未找到真实编辑器iframe：'+page.frames().map(f=>f.url()).join(','));
   for(const t of ['确定','OK']){const button=editor.getByText(t,{exact:true}).first();if(await button.isVisible().catch(()=>false))await button.click();}
   if(['docx','xlsx','pptx'].includes(ext)){
     const marker='NESTCRAFT_LOCAL_'+ext.toUpperCase()+'_20261129';
     if(ext==='docx'){await editor.locator('#id_viewer_overlay').click({position:{x:400,y:150}});await page.keyboard.press('Control+Home');await page.keyboard.type(marker+' ');}
     else if(ext==='xlsx'){await editor.locator('#ws-canvas-graphic-overlay').click({position:{x:150,y:120}});await editor.locator('#ce-scroll-content').click();await page.keyboard.press('Control+a');await page.keyboard.type(marker,{delay:40});await page.keyboard.press('Enter');}
     else{await editor.locator('#id_main').click({position:{x:450,y:250}});await page.keyboard.press('Control+Home');await page.keyboard.press('Control+m');await page.keyboard.type(marker);}
     await page.keyboard.press('Control+s');await wait(1200);row.keyboardMarker=marker;
   }
   const sid=host.url().split('/session/')[1].split('/')[0];const saved=await invoke('kb_onlyoffice_save',{sessionId:sid},45000);row.saved=saved;check(ext+'宿主签名保存回调完成',saved.saved>0,saved);
   if(saved.converted){check(ext+'旧原件字节保留',readFileSync(join(root,entry.relativeUri)).equals(before));check(ext+'新格式副本真实落盘',existsSync(join(root,saved.relativeUri)));}
   else{row.afterHash=hash(readFileSync(join(root,entry.relativeUri)));check(ext+'键入后原件字节发生修改',row.afterHash!==row.originalHash);const zip=await (await import('jszip')).default.loadAsync(readFileSync(join(root,entry.relativeUri)));let content='';for(const name of Object.keys(zip.files).filter(n=>n.endsWith('.xml')))content+=await zip.file(name).async('string');row.containsKeyboardMarker=content.includes(row.keyboardMarker);check(ext+'保存文件包含真实键入文字',row.containsKeyboardMarker);}
   row.screenshots.push(await screenshot(ext+'-saved'));await page.locator('.kb-mode-tabs button').first().click();const readBack=await settle();check(ext+'保存后切回真实只读',readBack==='reading'&&await page.locator('.kb-mode-tabs button').first().getAttribute('aria-selected')==='true',{readBack,notice:await js('document.querySelector(".kw-onlyoffice-notice")?.textContent'),session:await invoke('kb_onlyoffice_session',{sessionId:sid}).catch(e=>String(e))});row.readBack=readBack;row.screenshots.push(await screenshot(ext+'-readback'));
   if(readBack==='reading'){const url=await page.locator('.kw-onlyoffice-frame').getAttribute('src'),readHost=page.frames().find(f=>f.url()===url);check(ext+'内嵌回环地址且只有知识库窗口',url.startsWith('http://127.0.0.1:')&&browser.contexts()[0].pages().length===1);check(ext+'阅读内核明确禁用编辑',await readHost.evaluate(()=>config.editorConfig.mode==='view'&&config.document.permissions.edit===false));await page.locator('.kb-mode-tabs button').first().click();await wait(500);check(ext+'再次点击阅读不销毁内核',await page.locator('.kw-onlyoffice-frame').getAttribute('src')===url);}
   saveReport();
 }
 check('本轮指定格式全部完成真实阅读',rows.length===(formatFilter?.length??10)&&rows.every(r=>r.readingPhase==='reading'));
 await js('document.querySelector(".kw-activity-rail [data-activity=plugins]").click()');await page.getByRole('button',{name:'停止',exact:true}).click();await wait(500);check('停止后运行状态真实关闭',!(await invoke('kb_onlyoffice_state')).running);await page.getByRole('button',{name:'启动',exact:true}).click();await wait(1500);check('停止后能够重新启动',(await invoke('kb_onlyoffice_state')).running);
}catch(error){check('suite-exception',false,error.stack||String(error));files.push(await screenshot('failure').catch(()=>''));}finally{saveReport();await invoke('kb_onlyoffice_control',{action:'stop'},10000).catch(()=>{});ws?.close();proc.kill();}
if(checks.some(c=>!c.ok)||errors.length)process.exitCode=1;
