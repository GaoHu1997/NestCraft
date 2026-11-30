import {execFileSync, spawn} from "node:child_process";
import {copyFileSync, cpSync, existsSync, mkdirSync, mkdtempSync, readFileSync, writeFileSync} from "node:fs";
import {tmpdir} from "node:os";
import {basename, join, resolve} from "node:path";

const port = 9549;
const outDir = resolve("docs/Test/screenshots/knowledge-files-cr110");
const resultFile = resolve("docs/Test/cr110-native.json");
const base = mkdtempSync(join(tmpdir(), "nestcraft-local-files-"));
mkdirSync(join(base, "roaming"));
mkdirSync(join(base, "local"));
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


const fixtures=resolve('docs/tmp/knowledge-attachments/fixtures');let libraryId,root;
const testRows=[];
try{
 await send('Runtime.enable');await send('Page.enable');await wait(2200);
 check('真实桌面IPC',await js('!!window.__TAURI_INTERNALS__&&!window.__DESIGN_PREVIEW__'));
 libraryId=await invoke('kb_create_library',{name:'本地文件查看测试'});const library=(await invoke('kb_list')).find(x=>x.id===libraryId);root=library.sourceRef;
 for(const name of ['NestCraft-产品白皮书.doc','NestCraft-产品白皮书.dot','NestCraft-能力地图.xls','NestCraft-产品介绍.ppt','NestCraft-产品介绍.pps','NestCraft-产品介绍.pot','清单.csv','清单.tsv','UTF16.csv','GBK.csv','图形.svg','图像.bmp','图标.ico','扫描.tif','扫描.tiff','配置.yaml','配置.yml','程序.rs','未知.bin','审批.drawio','资料.zip','空文件.bin','损坏.tif','损坏.doc'])copyFileSync(join(fixtures,name),join(root,name));
 copyFileSync(resolve('src-tauri/seed/knowledge/nestcraft-kb/07-参考资料/NestCraft-平台介绍.pdf'),join(root,'阅读.pdf'));
 copyFileSync(resolve('src-tauri/seed/knowledge/nestcraft-kb/01-产品与定位/NestCraft-产品白皮书.docx'),join(root,'阅读.docx'));
 copyFileSync(resolve('src-tauri/seed/knowledge/nestcraft-kb/07-参考资料/NestCraft-产品介绍.pptx'),join(root,'阅读.pptx'));
 copyFileSync(resolve('src-tauri/seed/knowledge/nestcraft-kb/01-产品与定位/NestCraft-能力地图.xlsx'),join(root,'阅读.xlsx'));
 writeFileSync(join(root,'阅读.rtf'),'{\\rtf1\\ansi Local files RTF preview\\par}');writeFileSync(join(root,'阅读.md'),'# 本地知识文件\n\n所有入口都选择同一查看器。');writeFileSync(join(root,'阅读.html'),'<h1>本地知识文件</h1><p>HTML原件</p>');writeFileSync(join(root,'阅读.txt'),'UTF-8 本地原文');
 copyFileSync(join(fixtures,'图像.png'),join(root,'图像.png'));
 const raster=await js(`(()=>{const c=document.createElement('canvas');c.width=480;c.height=240;const g=c.getContext('2d');g.fillStyle='#eef4ff';g.fillRect(0,0,480,240);g.fillStyle='#2457d6';g.font='28px Arial';g.fillText('NestCraft local image',40,120);return {jpg:c.toDataURL('image/jpeg').split(',')[1],webp:c.toDataURL('image/webp').split(',')[1]}})()`);
 writeFileSync(join(root,'图像.jpg'),Buffer.from(raster.jpg,'base64'));copyFileSync(join(root,'图像.jpg'),join(root,'图像.jpeg'));writeFileSync(join(root,'图像.webp'),Buffer.from(raster.webp,'base64'));
 execFileSync('powershell',['-NoProfile','-NonInteractive','-Command',`Add-Type -AssemblyName System.Drawing; $img=[System.Drawing.Image]::FromFile('${join(root,'图像.png').replaceAll("'","''")}'); $img.Save('${join(root,'图像.gif').replaceAll("'","''")}',[System.Drawing.Imaging.ImageFormat]::Gif); $img.Dispose()`],{windowsHide:true});
 for(const [n,body] of [['阅读.text','TEXT 本地原文'],['阅读.log','INFO 本地日志'],['阅读.json','{"name":"NestCraft"}'],['阅读.markdown','# 本地 Markdown 别名'],['阅读.htm','<h1>本地 HTML 别名</h1>'],['README','本地无后缀文本\n按文件内容查看。'],['超限.csv','名称,数值\n'+'条目,00123\n'.repeat(400000)]])writeFileSync(join(root,n),body);
 writeFileSync(join(root,'脑图.mind.json'),JSON.stringify({version:1,kind:'mind',data:{root:{data:{uid:crypto.randomUUID(),text:'本地知识文件',expand:true},children:[]},layout:'mindMap',color:'blue'}}));
 writeFileSync(join(root,'流程.flow.json'),JSON.stringify({version:1,kind:'flow',data:{nodes:[{id:'start',type:'rect',x:200,y:160,text:'本地文件入口'}],edges:[]}}));
 // Text indexing has its own 1MiB budget; directory registration and file viewing are independent.
 let indexError='';try{await invoke('kb_scan',{id:libraryId})}catch(e){indexError=String(e)}
 check('大文件索引预算单独反馈',indexError.includes('1 MiB'));
 const scan=await invoke('kb_scan_start',{libraryId,parentId:''});
 for(let i=0;i<100;i++){const state=await invoke('kb_task_status',{libraryId,taskId:scan.id});if(state.phase==='completed')break;if(state.phase==='failed')throw new Error(state.error);await wait(100);}
 await send('Page.reload');
 if(!await waitFor(`[...document.querySelectorAll('.nav-item')].some(n=>n.textContent.includes('知识库'))`,60000))throw new Error('知识库导航未加载');
 await js(`(()=>{const n=[...document.querySelectorAll('.nav-item')].find(n=>n.textContent.includes('知识库'));n.click()})()`);
 if(!await waitFor(`[...document.querySelectorAll('.kb-card')].some(n=>n.textContent.includes('本地文件查看测试'))`,30000))throw new Error('测试知识库卡片未加载');
 await js(`(()=>{const c=[...document.querySelectorAll('.kb-card')].find(n=>n.textContent.includes('本地文件查看测试'));[...c.querySelectorAll('button')].find(b=>b.textContent.trim()==='进入').click()})()`);
 if(!await waitFor('document.querySelector(".kb-reader")',30000))throw new Error('测试知识库未进入');await wait(1000);
 await send('Emulation.setDeviceMetricsOverride',{width:1280,height:800,deviceScaleFactor:1,mobile:false});
 const listing=await invoke('kb_list_children',{libraryId,parentId:'',limit:100,requestId:crypto.randomUUID()});const entries=listing.items;
 const items=entries.filter(e=>!e.isDir);check('同一本地目录有全部样件',items.length===46,items.length);
 for(const entry of items){
  const name=entry.title,ext=name.split('.').pop().toLowerCase();const paged=['pdf','doc','dot','docx','xls','xlsx','ppt','pptx','pps','pot','rtf'].includes(ext);
  const faulty=name.startsWith('损坏'),empty=name.startsWith('空文件');
  const original=readFileSync(join(root,name));let info=await invoke('kb_file_info',{id:libraryId,noteId:entry.noteId});
  check(name+' 目录选择',await clickFile(name));
  const selected=`document.querySelector('.kp-tree-entry[aria-selected=true] .kp-tree-label')?.textContent.trim()===${JSON.stringify(name)}`;
  let selector=paged?`document.querySelector('.kp-pdf-page canvas')?.width>0&&!document.querySelector('.kp-page-loading')`:/^(csv|tsv)$/.test(ext)?`document.querySelector('.kf-table tbody tr')`:/^(svg|bmp|ico|tif|tiff)$/.test(ext)?`document.querySelector('.kf-image-stage img')?.naturalWidth>0`:ext==='drawio'?`document.querySelector('.kf-drawio')?.getAttribute('aria-busy')==='false'`:ext==='zip'?`document.querySelector('.kf-archive-list button')`:/^(yaml|yml|rs)$/.test(ext)?`document.querySelector('.kf-source')`:ext==='bin'?`document.querySelector('.kf-hex')`:ext==='md'||ext==='html'?`document.querySelector('.zy-view-body')`:`document.querySelector('.kw-source')`;
  if(faulty)selector=`document.querySelector('.kw-scroll [role=alert]')`;
  if(empty)selector=`document.querySelector('.kf-state')?.textContent.includes('文件为空')`;
  if(/^(png|jpg|jpeg|gif|webp)$/.test(ext))selector=`document.querySelector('.kw-image img')?.naturalWidth>0`;
  if(ext==='htm'||ext==='markdown')selector=`document.querySelector('.zy-view-body')`;
  if(name==='README')selector=`document.querySelector('.kf-source')?.textContent.includes('本地无后缀文本')`;
  if(info.kind==='diagram')selector=`document.querySelector('.kd-canvas svg')&&document.querySelector('.kd-foot')?.textContent.includes('1 个节点')`;
  if(name==='超限.csv')selector=`document.querySelector('.kf-state')?.textContent.includes('内容解析预算')`;
  const ready=await waitFor(`(${selected})&&(${selector})`,paged?150000:20000);
  check(name+' 实际内容',ready,ready?undefined:await js(`document.querySelector('.kw-scroll')?.innerText?.slice(0,450)`));
  const shot=await screenshot(name.replaceAll('.','-'));check(name+' 精简外壳',await js(`document.querySelector('.kw-document-head')?.getBoundingClientRect().height===44&&!document.querySelector('.kw-toolbar,.kw-memory-note,.kp-preview-head,.zy-view-head')`));
  if((ext==='csv'||ext==='tsv')&&!name.startsWith('超限'))check(name+' 表格数据',await js(`document.querySelector('.kf-table')?.textContent.includes(${JSON.stringify(name.startsWith('清单')?'名称':'00123')})&&!document.querySelector('.kf-table script')`));
  if(name==='超限.csv'&&ready){await clickButton('查看源字节');check('解析超限仍可查看源字节',await waitFor(`document.querySelector('.kf-hex')?.textContent.startsWith('00000000')`));await screenshot('large-CSV-source');}
  if(ext==='tiff'&&!faulty&&ready){await js(`document.querySelector('.kf-image-view .kf-tools button:last-of-type').click()`);check('TIFF第2页',await waitFor(`document.querySelector('.kf-tools')?.textContent.includes('第 2 / 2 页')&&document.querySelector('.kf-image-stage img')?.naturalWidth>0`));await screenshot('TIFF-page2');}
  if(ext==='bin'&&!empty&&ready){await js(`document.querySelector('.kf-file-view .kf-tools button:last-of-type').click()`);check('未知文件第2字节页',await waitFor(`document.querySelector('.kf-hex')?.textContent.startsWith('00000400')`));await screenshot('binary-page2');}
  if(ext==='zip'&&ready){
   for(const child of ['清单.csv','图像.png','配置.yaml','扫描.tif']){
    await js(`[...document.querySelectorAll('.kf-archive-list button')].find(b=>b.textContent.startsWith(${JSON.stringify(child)})).click()`);
    const visible=child.endsWith('csv')?`document.querySelector('.kf-archive-body .kf-table td')`:child.endsWith('yaml')?`document.querySelector('.kf-archive-body .kf-source')?.textContent.includes('NestCraft')`:`document.querySelector('.kf-archive-body img')?.naturalWidth>0`;
    check('ZIP内 '+child,await waitFor(visible));await screenshot('ZIP-'+child.replace('.','-'));
   }
   const req=crypto.randomUUID(),view=await invoke('kb_file_view_open',{libraryId,noteId:entry.noteId,requestId:req});const dir=await invoke('kb_archive_list',{libraryId,previewId:view.previewId,sourceRevision:view.sourceRevision,offset:0});check('ZIP目录IPC',dir.items.length===5&&dir.total===5);await invoke('kb_preview_close',{libraryId,requestId:req});
   let after='';try{await invoke('kb_archive_read',{libraryId,previewId:view.previewId,sourceRevision:view.sourceRevision,index:0})}catch(e){after=String(e)}check('关闭租约拒绝读取',after.includes('SCOPE_MISMATCH'));
  }
  check(name+' 原件未改写',Buffer.compare(original,readFileSync(join(root,name)))===0);
  testRows.push({name,kind:info.kind,ready,screenshot:shot});
  if(paged){await clickFile('阅读.md');await wait(250);}
 }
 // Real CSV horizontal and vertical scrolling, theme and narrow-shell checks.
 await clickFile('清单.csv');await waitFor('document.querySelector(".kf-table")');await js(`document.documentElement.dataset.theme='dark'`);
 await send('Emulation.setDeviceMetricsOverride',{width:390,height:844,deviceScaleFactor:1,mobile:false});await wait(300);await screenshot('CSV-narrow-dark');
 const area='.kf-table-scroll';await wait(800);const width=await js(`document.querySelector('${area}').clientWidth`);
 const selection=await js(`(()=>{const t=document.querySelector('.kf-table td');const range=document.createRange();range.selectNodeContents(t);getSelection().removeAllRanges();getSelection().addRange(range);return getSelection().toString()})()`);
 const outer=await js(`document.querySelector('.kw-scroll').scrollTop`);
 await screenshot('CSV-scroll-initial');await js(`(()=>{const el=document.querySelector('${area}');el.scrollTop=180;el.scrollLeft=100;window.__cr110Scroll=setInterval(()=>{el.scrollTop+=4},60)})()`);await wait(100);
 check('真实表格横纵滚动',await js(`(()=>{const el=document.querySelector('${area}');return el.scrollTop>0&&el.scrollLeft>0&&el.classList.contains('scrollbar-active')})()`));await screenshot('CSV-scroll-active');await js('clearInterval(window.__cr110Scroll)');await wait(800);await screenshot('CSV-scroll-idle');check('真实滚动停止隐藏宽度保持',await js(`!document.querySelector('${area}').classList.contains('scrollbar-active')&&document.querySelector('${area}').clientWidth===${width}`));
 check('嵌套滚动不唤醒外层',await js(`document.querySelector('.kw-scroll').scrollTop===${outer}&&!document.querySelector('.kw-scroll').classList.contains('scrollbar-active')`));
 check('滚动保留文本选区',await js(`getSelection().toString()===${JSON.stringify(selection)}`));
 check('桌面JS异常',errors.length===0,errors);
}catch(e){check('suite-exception',false,String(e));await screenshot('failure').catch(()=>{});}finally{writeFileSync(resultFile,JSON.stringify({date:new Date().toISOString(),scope:'isolated real Tauri, local files same directory',libraryId,checks,files:testRows,errors},null,2));ws?.close();proc.kill();}
if(checks.some(c=>!c.ok))process.exitCode=1;
