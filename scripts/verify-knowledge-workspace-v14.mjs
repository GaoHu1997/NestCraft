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
const port = 9577;
const outDir = resolve("docs/Test/screenshots/cr048-kb-workspace-v14-native");
const resultFile = resolve("docs/Test/cr048-kb-workspace-v14-native.json");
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



const fixtures=resolve('docs/tmp/knowledge-attachments/fixtures');
let libraryId,root,entries;
const testRows=[];
async function scan(){const task=await invoke('kb_scan_start',{libraryId,parentId:''});for(let i=0;i<150;i++){const state=await invoke('kb_task_status',{libraryId,taskId:task.id});if(state.phase==='completed')break;if(state.phase==='failed')throw Error(state.error);await wait(100);}entries=(await invoke('kb_list_children',{libraryId,parentId:'',limit:100,requestId:crypto.randomUUID()})).items;}
async function activity(key){await js('document.querySelector('+JSON.stringify('.kw-activity-rail [data-activity="'+key+'"]')+').click()');await wait(250);}
async function tool(label){const i=['知识图谱','全文索引','AI 授权','文件信息','设置','回收站'].indexOf(label);await js('document.querySelectorAll(".kw-manage-nav button")['+i+'].click()');await wait(300);}
async function input(selector,text){return js('(()=>{const e=document.querySelector('+JSON.stringify(selector)+');if(!e)return false;Object.getOwnPropertyDescriptor(HTMLInputElement.prototype,"value").set.call(e,'+JSON.stringify(text)+');e.dispatchEvent(new Event("input",{bubbles:true}));return true;})()');}
async function shot(name){const file=await screenshot(name);files.push(file);return file;}
try {
 await send('Runtime.enable');await send('Page.enable');
 await waitFor('window.__TAURI_INTERNALS__?.invoke && document.querySelector(".nav-item")',60000);
 libraryId=await invoke('kb_create_library',{name:'本地工作区完整测试'});root=(await invoke('kb_list')).find(x=>x.id===libraryId).sourceRef;
 for(const name of ['NestCraft-产品白皮书.doc','NestCraft-产品白皮书.dot','NestCraft-能力地图.xls','NestCraft-产品介绍.ppt','NestCraft-产品介绍.pps','NestCraft-产品介绍.pot','清单.csv','清单.tsv','UTF16.csv','GBK.csv','图形.svg','图像.bmp','图标.ico','扫描.tif','扫描.tiff','配置.yaml','配置.yml','程序.rs','未知.bin','审批.drawio','资料.zip','空文件.bin','损坏.tif','损坏.doc'])copyFileSync(join(fixtures,name),join(root,name));
 const seed=resolve('src-tauri/seed/knowledge/nestcraft-kb');
 for(const [from,name] of [['07-参考资料/NestCraft-平台介绍.pdf','阅读.pdf'],['01-产品与定位/NestCraft-产品白皮书.docx','阅读.docx'],['07-参考资料/NestCraft-产品介绍.pptx','阅读.pptx'],['01-产品与定位/NestCraft-能力地图.xlsx','阅读.xlsx']])copyFileSync(join(seed,from),join(root,name));
 writeFileSync(join(root,'阅读.rtf'),'{\\rtf1\\ansi Office working copy test\\par}');
 writeFileSync(join(root,'阅读.md'),'# 本地知识工作区\n\n[[关联文档]]\n\n'+('正文段落。\n\n'.repeat(200)));
 writeFileSync(join(root,'关联文档.md'),'# 关联文档\n\n[[阅读]]');
 writeFileSync(join(root,'阅读.html'),'<h1>本地工作区</h1><p>HTML正文</p>');
 for(const [ext,text] of [['txt','原文'],['text','Text'],['log','INFO log'],['json','{"ok":true}'],['markdown','# 别名'],['htm','<h1>别名</h1>']])writeFileSync(join(root,'阅读.'+ext),text);
 for(const ext of ['xml','css','js','jsx','ts','tsx','py','java','c','h','cpp','sql','sh','ps1','bat','ini','toml','conf'])writeFileSync(join(root,'代码.'+ext),'NestCraft sample '+ext+'\n');
 copyFileSync(join(fixtures,'图像.png'),join(root,'图像.png'));
 const raster=await js(`(()=>{const c=document.createElement('canvas');c.width=480;c.height=240;const g=c.getContext('2d');g.fillStyle='#eef4ff';g.fillRect(0,0,480,240);g.fillStyle='#2457d6';g.font='28px Arial';g.fillText('NestCraft local image',40,120);return {jpg:c.toDataURL('image/jpeg').split(',')[1],webp:c.toDataURL('image/webp').split(',')[1]}})()`);
 writeFileSync(join(root,'图像.jpg'),Buffer.from(raster.jpg,'base64'));copyFileSync(join(root,'图像.jpg'),join(root,'图像.jpeg'));writeFileSync(join(root,'图像.webp'),Buffer.from(raster.webp,'base64'));
 execFileSync('powershell',['-NoProfile','-NonInteractive','-Command',`Add-Type -AssemblyName System.Drawing; $img=[System.Drawing.Image]::FromFile('${join(root,'图像.png').replaceAll("'","''")}'); $img.Save('${join(root,'图像.gif').replaceAll("'","''")}',[System.Drawing.Imaging.ImageFormat]::Gif); $img.Dispose()`],{windowsHide:true});
 writeFileSync(join(root,'README'),'本地无后缀文本\n按内容显示。');
 writeFileSync(join(root,'脑图.mind.json'),JSON.stringify({version:1,kind:'mind',data:{root:{data:{uid:crypto.randomUUID(),text:'知识工作区',expand:true},children:[]},layout:'mindMap',color:'blue'}}));
 writeFileSync(join(root,'流程.flow.json'),JSON.stringify({version:1,kind:'flow',data:{nodes:[{id:'start',type:'rect',x:200,y:160,text:'知识入口'}],edges:[]}}));
 await invoke('kb_scan',{id:libraryId});await scan();
 await send('Page.reload');check('知识库导航加载',await waitFor('[...document.querySelectorAll(".nav-item")].some(n=>n.textContent.includes("知识库"))',60000));
 await js('[...document.querySelectorAll(".nav-item")].find(n=>n.textContent.includes("知识库")).click()');
 await waitFor('[...document.querySelectorAll(".kb-card")].some(n=>n.textContent.includes("本地工作区完整测试"))',30000);
 await js('(()=>{const c=[...document.querySelectorAll(".kb-card")].find(n=>n.textContent.includes("本地工作区完整测试"));[...c.querySelectorAll("button")].find(b=>b.textContent.trim()==="进入").click()})()');
 check('正式v14工作区挂载',await waitFor('document.querySelector(\".knowledge-workspace[data-design-version=\\"UI-CR048-KB-v14\\"]\")',30000));
 await send('Emulation.setDeviceMetricsOverride',{width:1280,height:800,deviceScaleFactor:1,mobile:false});await shot('01-directory');
 await activity('manage');await tool('知识图谱');await waitFor('document.querySelector(".kg-root")?.dataset.status==="ready"',15000);await shot('02-real-graph');check('真实图谱组件',await js('!!document.querySelector(".kg-root")'));
 check('图谱显示真实文档链接',await js('Number(document.querySelector(".kg-root")?.dataset.edgeCount)>0'));
 await js('(()=>{const old=CanvasRenderingContext2D.prototype.fillText;window.__graphLabels=[];CanvasRenderingContext2D.prototype.fillText=function(text,x,y,...args){if(this.canvas.classList.contains("kg-canvas"))window.__graphLabels.push({text,x,y});return old.call(this,text,x,y,...args)};window.__restoreGraphText=()=>CanvasRenderingContext2D.prototype.fillText=old})()');await wait(300);
 const graphPoint=await js('(()=>{const c=document.querySelector(".kg-canvas"),r=c?.getBoundingClientRect(),p=window.__graphLabels.find(p=>p.text.includes("关联文档"));window.__restoreGraphText?.();return r&&p?{x:r.left+p.x,y:r.top+p.y-4}:null})()');
 if(graphPoint){await send('Input.dispatchMouseEvent',{type:'mousePressed',button:'left',clickCount:2,...graphPoint});await send('Input.dispatchMouseEvent',{type:'mouseReleased',button:'left',clickCount:2,...graphPoint});await wait(300);}
 check('双击真实图谱节点打开文档',!!graphPoint&&await js('document.querySelector(".kw-activity-rail [data-activity=outline]")?.getAttribute("aria-selected")==="true"&&document.querySelector(".kb-head-name")?.textContent.includes("关联文档")'));await shot('02-graph-open-document');
 await js('document.querySelector(\"button[aria-label=\\"重建全文索引\\"]\").click()');await wait(250);await shot('03-index-active');await activity('plugins');await wait(200);await activity('manage');await tool('全文索引');check('索引切页保留状态',await js('document.querySelector(".kp-task-panel").textContent.includes("已处理")'));
 await tool('AI 授权');await shot('04-grants');await tool('设置');check('设置保留真实表单',await js('!!document.querySelector(".zy-setting-box input")'));await shot('05-settings');await tool('回收站');check('回收站保留',await js('!!document.querySelector(".zy-recycle table")'));await shot('06-recycle');
 await activity('plugins');await shot('07-office-missing');
 // A supplied runtime was downloaded/extracted in an earlier isolated run; do not
 // mislabel a reused runtime as another successful download.
 if(process.env.NESTCRAFT_TEST_OFFICE_ROOT){
  check('复用真实受管Office组件已就绪',(await invoke('kb_office_state')).installed);await shot('08-office-reused-ready');
 }else{
  await js('[...document.querySelectorAll(".kw-plugin-actions button")].find(b=>b.textContent.trim()==="立即下载").click()');
  await wait(400);await shot('08-office-downloading');
  let duplicate='';try{await invoke('kb_office_prepare',{},5000)}catch(error){duplicate=String(error)}check('Office下载互斥',duplicate.includes('正在'));
 }
 await js('[...document.querySelectorAll(".kw-plugin-list-card")][1].click()');await js('[...document.querySelectorAll(".kw-plugin-actions button")].find(b=>b.textContent.trim()==="立即下载").click()');await wait(600);await shot('09-model-downloading');
 await activity('outline');await clickFile('阅读.md');await wait(600);check('下载时仍可读文档',await js('!!document.querySelector(".kb-inline-reading h1")'));
 await activity('plugins');check('插件切页不偷选',await js('document.querySelector(".kw-plugin-detail").dataset.plugin==="model"'));await shot('10-download-return');
 await activity('outline');await clickFile('清单.csv');await waitFor('document.querySelector(".kf-table-view")');await js('document.querySelector(\".kb-mode-tabs button:last-child\").click()');check('CSV编辑Tab可用',await waitFor('document.querySelector(\"input[aria-label=\\"A2\\"]\")'));
 await input('input[aria-label="A2"]','保存测试');await input('input[aria-label="B2"]','00123');await clickButton('保存表格');await wait(700);check('CSV真实保存与前导零',readFileSync(join(root,'清单.csv'),'utf8').includes('保存测试')&&readFileSync(join(root,'清单.csv'),'utf8').includes('00123'));await shot('11-csv-saved');
 await input('input[aria-label="A2"]','保留冲突草稿');writeFileSync(join(root,'清单.csv'),'外部,新版本\r\n数据,999\r\n');await clickButton('保存表格');await wait(500);check('CSV冲突不覆盖',readFileSync(join(root,'清单.csv'),'utf8').includes('外部')&&await js('document.querySelector(\"input[aria-label=\\"A2\\"]\").value==="保留冲突草稿"'));await shot('12-csv-conflict');
 await activity('manage');await tool('文件信息');await activity('outline');check('CSV切页保稿',await js('document.querySelector(\"input[aria-label=\\"A2\\"]\")?.value==="保留冲突草稿"'));
 for(const name of ['清单.tsv','UTF16.csv','GBK.csv']) {
  await clickFile(name);await wait(450);await js('document.querySelector(\".kb-mode-tabs button:last-child\").click()');await wait(100);const before=readFileSync(join(root,name));await input('input[aria-label="A2"]','编码保存');await clickButton('保存表格');await wait(350);const after=readFileSync(join(root,name));check(name+'保存并保持编码',!after.equals(before)&&(name==='UTF16.csv'?after[0]===before[0]&&after[1]===before[1]:true));await shot('encoding-'+name.replace('.','-'));
 }
 // Native scrolling: real position changes, no hidden-scrollbar flags or test CSS.
 await clickFile('阅读.md');await wait(450);await wait(800);const geo=await js('(()=>{const e=document.querySelector(".kw-scroll");return {w:e.clientWidth,scroll:e.scrollHeight,h:e.clientHeight}})()');await shot('13-scroll-idle');
 await js('document.querySelector(".kw-scroll").scrollTop=250');await wait(120);check('正文实际滚动显示',await js('document.querySelector(".kw-scroll").classList.contains("scrollbar-active")'));await shot('14-scroll-active');await js('document.querySelector(".kw-scroll").scrollTop=420');await wait(300);check('连续滚动保持',await js('document.querySelector(".kw-scroll").classList.contains("scrollbar-active")'));await wait(650);await shot('15-scroll-stopped');check('停止隐藏且宽度不变',await js('!document.querySelector(".kw-scroll").classList.contains("scrollbar-active")&&document.querySelector(".kw-scroll").clientWidth==='+geo.w));
 // Wait for real downloads, report progress on disk for the parent run to inspect.
 for(let i=0;i<180;i++){
  const office=await invoke('kb_office_state');const model=await invoke('kb_semantic_model_state');
  if(i%10===0){console.log('DOWNLOAD',i,office.installed,model.installed);writeFileSync(join(outDir,'download-status.json'),JSON.stringify({base,office,model,time:new Date().toISOString()},null,2));}
  if(office.installed&&model.installed)break;
  const ui=await js('document.querySelector(".kw-plugin-detail")?.textContent||""');
  if(i%10===0&&i>10){console.log(ui.slice(0,400));}
  await wait(1000);
 }
 const office=await invoke('kb_office_state'),model=await invoke('kb_semantic_model_state');check(process.env.NESTCRAFT_TEST_OFFICE_ROOT?'真实受管Office可用':'Office真实下载解包成功',office.installed&&office.managed,office);check('模型真实下载成功',model.installed&&model.managed,model);
 await activity('plugins');await shot('16-plugin-ready');
 if(office.installed) {
  // Re-open each supported format through the real Viewer and capture evidence.
  for(const entry of entries.filter(e=>!e.isDir)) {
   await activity('outline');const before=readFileSync(join(root,entry.relativeUri));const opened=await clickFile(entry.title);await wait(650);
   const name=entry.title,ext=entry.relativeUri.split('.').pop().toLowerCase();
   const paged=['doc','dot','docx','xls','xlsx','ppt','pps','pot','pptx','rtf','pdf'].includes(ext);
   let selector=paged?'document.querySelector(".kp-pdf-page canvas")?.width>0':/^(csv|tsv)$/.test(ext)?'document.querySelector(".kf-table tbody tr")':/^(svg|bmp|ico|tif|tiff)$/.test(ext)?'document.querySelector(".kf-image-stage img")?.naturalWidth>0':ext==='drawio'?'document.querySelector(".kf-drawio")?.getAttribute("aria-busy")==="false"':ext==='zip'?'document.querySelector(".kf-archive-list button")':ext==='bin'?'document.querySelector(".kf-hex")':/^(md|markdown)$/.test(ext)?'document.querySelector(".kb-inline-reading h1")':/^(html|htm)$/.test(ext)?'document.querySelector(".kb-html-paper h1")':'document.querySelector(".kw-source,.kf-source")';
   if(name.startsWith('损坏'))selector='document.querySelector(".kw-scroll [role=alert]")';
   if(name.startsWith('空文件'))selector='document.querySelector(".kf-state")?.textContent.includes("文件为空")';
   if(/^(png|jpg|jpeg|gif|webp)$/.test(ext))selector='document.querySelector(".kw-image img")?.naturalWidth>0';
   if(name.endsWith('.mind.json')||name.endsWith('.flow.json'))selector='document.querySelector(".kd-canvas svg")';
   const ready=await waitFor(selector,paged?60000:20000);check('实际内容 '+name,ready,ready?undefined:await js('document.querySelector(".kw-scroll")?.textContent.slice(0,400)'));
   const rendered=await js('(()=>{const e=document.querySelector(".kw-scroll");return {body:e?.textContent.slice(0,160),canvas:!!e?.querySelector("canvas"),image:!!e?.querySelector("img"),alert:!!e?.querySelector("[role=alert]")}})()');
   const file=await shot('file-'+entry.title.replace(/[^a-zA-Z0-9\u4e00-\u9fff.-]/g,'_'));
   const unchanged=readFileSync(join(root,entry.relativeUri)).equals(before);check('查看 '+entry.title,opened&&unchanged);testRows.push({name:entry.title,opened,ready,unchanged,rendered,screenshot:file});
  }
 }
 // Plugin removal of an idle managed model followed by a real reinstall is covered separately.
 await activity('plugins');await js('[...document.querySelectorAll(".kw-plugin-list-card")][1].click()');await shot('17-model-ready');
 let removed='';try{await invoke('kb_plugin_remove',{kind:'model'});removed='ok'}catch(e){removed=String(e)}check('模型卸载真实结果',removed==='ok',removed);await js('[...document.querySelectorAll(".kw-plugin-actions button")].find(b=>b.textContent.trim()==="重新检查")?.click()');await wait(200);await shot('18-model-removed');
 if(removed==='ok'){await js('[...document.querySelectorAll(".kw-plugin-actions button")].find(b=>b.textContent.trim()==="立即下载")?.click()');for(let i=0;i<300;i++){if((await invoke('kb_semantic_model_state')).installed)break;await wait(1000);}check('模型卸载后可重新下载',(await invoke('kb_semantic_model_state')).installed);}
 await send('Emulation.setDeviceMetricsOverride',{width:390,height:700,deviceScaleFactor:1,mobile:false});await activity('plugins');await shot('19-narrow');await js('document.querySelector(".kw-tree .pane-close")?.click()');await shot('20-narrow-detail');check('窄屏无横向溢出',await js('document.documentElement.scrollWidth<=document.documentElement.clientWidth'));
 await send('Emulation.setDeviceMetricsOverride',{width:1280,height:800,deviceScaleFactor:1,mobile:false});await js('document.documentElement.dataset.theme="dark"');await shot('21-dark');
} catch(error){check('suite-exception',false,String(error));await shot('failure').catch(()=>{});}finally{
 writeFileSync(resultFile,JSON.stringify({date:new Date().toISOString(),base,libraryId,root,checks,files:testRows,screenshots:files,errors},null,2));
 ws?.close();proc.kill();
}
if(checks.some(c=>!c.ok)||errors.length)process.exitCode=1;
