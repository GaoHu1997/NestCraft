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
const port = pluginsOnly ? 9571 : sidebarOnly ? 9570 : headerLayoutOnly ? 9569 : headerOnly ? 9568 : outlinesOnly ? 9567 : focused ? 9564 : extra ? 9565 : recovery ? 9566 : 9563;
const outDir = resolve(pluginsOnly ? "docs/Test/screenshots/knowledge-plugins-cr048" : sidebarOnly ? "docs/Test/screenshots/knowledge-sidebar-cr048" : headerOnly ? "docs/Test/screenshots/knowledge-header-cr048" : outlinesOnly ? "docs/Test/screenshots/knowledge-outline-cr048" : recovery ? "docs/Test/screenshots/knowledge-recovery-cr048" : focused ? "docs/Test/screenshots/knowledge-edit-cr048" : extra ? "docs/Test/screenshots/knowledge-extra-cr048" : "docs/Test/screenshots/knowledge-modes-cr048");
const resultFile = resolve(pluginsOnly ? "docs/Test/cr048-kb-native-plugins.json" : sidebarOnly ? "docs/Test/cr048-kb-native-sidebar.json" : headerLayoutOnly ? "docs/Test/cr048-kb-native-header-layout.json" : headerOnly ? "docs/Test/cr048-kb-native-header.json" : outlinesOnly ? "docs/Test/cr048-kb-native-outline.json" : recovery ? "docs/Test/cr048-kb-native-recovery.json" : focused ? "docs/Test/cr048-kb-native-edit.json" : extra ? "docs/Test/cr048-kb-native-extra.json" : "docs/Test/cr048-kb-native-modes.json");
const base = mkdtempSync(join(tmpdir(), "nestcraft-cr048-modes-"));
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


const fixtures=resolve('docs/tmp/knowledge-attachments/fixtures');let libraryId,root;
const testRows=[];
// A self-contained PDF fixture: true nested PDF bookmarks, repeated labels,
// same-page destinations and one named destination. No renderer stubs.
function outlinePdfFixture(sectionCount=9) {
  const objects=[];const reserve=()=>{objects.push('');return objects.length};
  const put=(id,value)=>objects[id-1]=value;const catalog=reserve(),pages=reserve(),font=reserve();
  const pageIds=Array.from({length:4},reserve),streams=Array.from({length:4},reserve),outlineRoot=reserve();
  const groups=pageIds.map((page,index)=>({id:reserve(),page,index,children:Array.from({length:sectionCount},reserve)}));
  put(font,'<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica >>');
  put(pages,`<< /Type /Pages /Count 4 /Kids [${pageIds.map(id=>id+' 0 R').join(' ')}] >>`);
  put(catalog,`<< /Type /Catalog /Pages ${pages} 0 R /Outlines ${outlineRoot} 0 R /Names << /Dests << /Names [(chapter-one) [${pageIds[0]} 0 R /XYZ 50 750 0]] >> >> >>`);
  put(outlineRoot,`<< /Type /Outlines /Count ${4*(sectionCount+1)} /First ${groups[0].id} 0 R /Last ${groups.at(-1).id} 0 R >>`);
  groups.forEach(({id,page,index,children})=>{
    const commands=['BT /F1 20 Tf 50 730 Td (Chapter '+(index+1)+') Tj ET'];
    children.forEach((_,i)=>commands.push(`BT /F1 14 Tf 50 ${670-i*60} Td (Section ${index+1}.${i+1}) Tj ET`));
    const content=commands.join('\n');put(streams[index],`<< /Length ${Buffer.byteLength(content)} >>\nstream\n${content}\nendstream`);
    put(page,`<< /Type /Page /Parent ${pages} 0 R /MediaBox [0 0 595 842] /Resources << /Font << /F1 ${font} 0 R >> >> /Contents ${streams[index]} 0 R >>`);
    put(id,`<< /Title (Chapter ${index+1}) /Parent ${outlineRoot} 0 R /Count ${sectionCount} /First ${children[0]} 0 R /Last ${children.at(-1)} 0 R ${index?'/Prev '+groups[index-1].id+' 0 R':''} ${index<3?'/Next '+groups[index+1].id+' 0 R':''} /Dest ${index===0?'(chapter-one)':`[${page} 0 R /XYZ 50 750 0]`} >>`);
    children.forEach((child,i)=>put(child,`<< /Title (${i===1?'Repeated heading':'Section '+(index+1)+'.'+(i+1)}) /Parent ${id} 0 R ${i?'/Prev '+children[i-1]+' 0 R':''} ${i<sectionCount-1?'/Next '+children[i+1]+' 0 R':''} /Dest [${page} 0 R /XYZ 50 ${690-i*60} 0] >>`));
  });
  let text='%PDF-1.7\n', offsets=[0];for(let i=0;i<objects.length;i++){offsets.push(Buffer.byteLength(text));text+=`${i+1} 0 obj\n${objects[i]}\nendobj\n`;}
  const start=Buffer.byteLength(text);text+=`xref\n0 ${objects.length+1}\n0000000000 65535 f \n${offsets.slice(1).map(v=>String(v).padStart(10,'0')+' 00000 n \n').join('')}trailer\n<< /Size ${objects.length+1} /Root ${catalog} 0 R >>\nstartxref\n${start}\n%%EOF\n`;return Buffer.from(text);
}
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
 if(outlinesOnly||focused) {writeFileSync(join(root,'目录边界.pdf'),outlinePdfFixture());writeFileSync(join(root,'目录超限.pdf'),outlinePdfFixture(310));}
 if(sidebarOnly||pluginsOnly) writeFileSync(join(root,'右栏测试.md'),'# 右栏测试\n\n独立编辑样件，验证目录、管理与插件切换。\n');
 // Text indexing has its own 1MiB budget; directory registration and file viewing are independent.
 let indexError='';try{await invoke('kb_scan',{id:libraryId})}catch(e){indexError=String(e)}
 check('大文件索引预算单独反馈',indexError.includes('1 MiB'));
 if (extra) for(const ext of ['xml','css','js','jsx','ts','tsx','py','java','c','h','cpp','sql','sh','ps1','bat','ini','toml','conf']) writeFileSync(join(root,`配置样件.${ext}`),`NestCraft read-only sample for ${ext}\n`);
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
 const items=entries.filter(e=>!e.isDir&&(extra ? e.title.startsWith('配置样件.') : true));check('同一本地目录有全部样件',items.length===(extra?18:(sidebarOnly||pluginsOnly)?49:(outlinesOnly||focused)?48:46),items.length);
 if(!focused && !recovery && !outlinesOnly) for(const entry of items){
  const name=entry.title,ext=name.split('.').pop().toLowerCase();const paged=['pdf','doc','dot','docx','xls','xlsx','ppt','pptx','pps','pot','rtf'].includes(ext);
  const faulty=name.startsWith('损坏'),empty=name.startsWith('空文件');
  const original=readFileSync(join(root,name));let info=await invoke('kb_file_info',{id:libraryId,noteId:entry.noteId});
  check(name+' 目录选择',await clickFile(name));
  const selected=`document.querySelector('.kp-tree-entry[aria-selected=true] .kp-tree-label')?.textContent.trim()===${JSON.stringify(name)}`;
  let selector=paged?`document.querySelector('.kp-pdf-page canvas')?.width>0&&document.querySelector('.kp-pdf-page canvas')?.style.visibility==='visible'`:/^(csv|tsv)$/.test(ext)?`document.querySelector('.kf-table tbody tr')`:/^(svg|bmp|ico|tif|tiff)$/.test(ext)?`document.querySelector('.kf-image-stage img')?.naturalWidth>0`:ext==='drawio'?`document.querySelector('.kf-drawio')?.getAttribute('aria-busy')==='false'`:ext==='zip'?`document.querySelector('.kf-archive-list button')`:/^(yaml|yml|rs)$/.test(ext)?`document.querySelector('.kf-source')`:ext==='bin'?`document.querySelector('.kf-hex')`:ext==='md'||ext==='html'?`document.querySelector('#pageContentBox h1')`:`document.querySelector('.kw-source')`;
  if(extra)selector=`(document.querySelector('.kf-source,.kw-source')?.textContent ?? '').includes('NestCraft read-only sample')`;
  if(faulty)selector=`document.querySelector('.kw-scroll [role=alert]')`;
  if(empty)selector=`document.querySelector('.kf-state')?.textContent.includes('文件为空')`;
  if(/^(png|jpg|jpeg|gif|webp)$/.test(ext))selector=`document.querySelector('.kw-image img')?.naturalWidth>0`;
  if(ext==='htm'||ext==='markdown')selector=`document.querySelector('#pageContentBox h1')`;
  if(name==='README')selector=`document.querySelector('.kf-source')?.textContent.includes('本地无后缀文本')`;
  if(info.kind==='diagram')selector=`document.querySelector('.kd-canvas svg')&&document.querySelector('.kd-foot')?.textContent.includes('1 个节点')`;
  if(name==='超限.csv')selector=`document.querySelector('.kf-state')?.textContent.includes('内容解析预算')`;
  const canEdit = info.editable && ['markdown','html','diagram'].includes(info.kind);
  check(name+' 阅读 / 编辑 Tab',await waitFor(`document.querySelector('.kw-document-head[data-design-version="UI-CR048-KB-v7"]')&&document.querySelector('.kb-mode-tabs button:nth-child(1)')?.getAttribute('aria-selected')==='true'&&document.querySelector('.kb-mode-tabs button:nth-child(2)')?.disabled===${!canEdit}&&document.querySelector('.kb-doc-status')?.textContent!=='读取中'`,6500));
  const ready=await waitFor(`(${selected})&&(${selector})`,paged?60000:10000);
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
 if (pluginsOnly) await verifyPlugins();
 else if (sidebarOnly) await verifySidebar();
 if (focused && !headerLayoutOnly && !pluginsOnly) await verifyEditing();
 if (headerOnly) await verifyHeaderLayout();
 if ((focused || outlinesOnly) && !headerLayoutOnly && !pluginsOnly) await verifyOfficeOutlines();
 if (recovery) await verifyRecovery();
 if (!focused && !extra && !recovery && !outlinesOnly) {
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
 }
 check('桌面JS异常',errors.length===0,errors);
}catch(e){check('suite-exception',false,String(e));await screenshot('failure').catch(()=>{});}finally{writeFileSync(resultFile,JSON.stringify({date:new Date().toISOString(),scope:pluginsOnly?'isolated real Tauri WebView2 / bundled frontend, Office converter missing-state navigation, three-tab management and plugin scroll verification':'isolated real Tauri WebView2 / bundled frontend, individual mode and preview of each format',libraryId,checks,files:testRows,errors},null,2));ws?.close();proc.kill();}
if(checks.some(c=>!c.ok))process.exitCode=1;


async function verifyPlugins() {
  const choose=async tab=>{await js(`document.querySelector('[data-sidebar-tab="${tab}"]').click()`);await wait(60);};
  const open=async name=>{await clickFile(name);if(!await waitFor(`document.querySelector('.kb-head-name')?.textContent===${JSON.stringify(name)}`,15000))throw Error('无法打开 '+name);};
  await open('右栏测试.md');await waitFor(`document.querySelector('#pageContentBox h1')`);
  check('默认目录保持独立且其他Tab隐藏',await js(`document.querySelector('[data-sidebar-tab="outline"]').getAttribute('aria-selected')==='true'&&document.querySelector('[data-side-panel="manage"]').hidden&&document.querySelector('[data-side-panel="plugins"]').hidden`));await screenshot('plugins-directory-light');
  await choose('manage');
  check('管理仅含AI授权、全文索引与文件信息',await js(`!!document.querySelector('[data-side-panel="manage"] button')&&!!document.querySelector('[data-side-panel="manage"] .kp-task-panel')&&!document.querySelector('[data-side-panel="manage"] .kw-model-panel')&&!document.querySelector('[data-side-panel="manage"] .kp-office-card')`));await screenshot('plugins-management-light');
  await choose('plugins');
  check('插件面板同时保留Office组件及语义模型',await waitFor(`document.querySelector('.kp-office-card-management')?.dataset.officePhase==='missing'&&document.querySelector('.kw-model-tag')?.textContent!=='检测中'`));await screenshot('plugins-management-missing');
  check('两类插件缺失主按钮统一立即下载',await js(`document.querySelector('.kp-office-card-management button')?.textContent==='立即下载'&&document.querySelector('.kw-model-panel button')?.textContent==='立即下载'`));
  check('缺失组件的真实状态显示准备入口',await js(`document.querySelector('.kp-office-card-management .kp-office-tag')?.textContent==='未安装'&&Array.from(document.querySelectorAll('.kp-office-card-management button')).some(b=>b.textContent==='立即下载'&&!b.disabled)`));
  await js(`window.__pluginsOffice=document.querySelector('.kp-office-card-management');window.__pluginsModel=document.querySelector('.kw-model-panel');window.__pluginsIndex=document.querySelector('.kp-task-panel');void 0`);
  await choose('manage');await choose('plugins');
  check('三Tab切换不重挂插件与索引组件',await js(`window.__pluginsOffice===document.querySelector('.kp-office-card-management')&&window.__pluginsModel===document.querySelector('.kw-model-panel')&&window.__pluginsIndex===document.querySelector('.kp-task-panel')`));
  await open('阅读.docx');
  check('缺少Office转换器时原文展示缺失状态',await waitFor(`document.querySelector('.kp-office-card[data-office-phase="missing"]')?.textContent.includes('未检测到可用组件')`,12000));await screenshot('office-converter-missing');
  await clickButton('在插件中准备');
  check('正文入口直接打开插件Tab并定位统一管理',await waitFor(`document.querySelector('[data-sidebar-tab="plugins"]').getAttribute('aria-selected')==='true'&&!document.querySelector('[data-side-panel="plugins"]').hidden`,2000));await screenshot('office-missing-plugin-navigation');
  check('正文与插件卡引用相同组件准备入口',await js(`document.querySelector('.kp-office-card[data-office-phase="missing"] button')?.textContent==='在插件中准备'&&document.querySelector('.kp-office-card-management button')?.textContent==='立即下载'`));
  await choose('manage');
  const grants=await invoke('kb_grants');await clickButton('AI 授权管理');check('管理Tab仍可打开既有真实授权弹窗',await waitFor(`document.querySelector('dialog[open]')?.textContent.includes('授权知识库')`,5000));await screenshot('plugins-grant-dialog');await js(`Array.from(document.querySelectorAll('dialog[open] button')).find(b=>b.textContent==='取消')?.click()`);check('只打开并取消弹窗未改变授权',JSON.stringify(await invoke('kb_grants'))===JSON.stringify(grants));
  await js(`document.querySelector('[aria-label="文档更多"]').click()`);await js(`Array.from(document.querySelectorAll('[role=menuitem]')).find(b=>b.textContent==='文件信息').click()`);
  check('更多文件信息仍进入管理并展开',await waitFor(`document.querySelector('[data-sidebar-tab="manage"]').getAttribute('aria-selected')==='true'&&document.querySelector('.kw-managed-info').open`,2000));await screenshot('plugins-file-info');
  await js(`document.querySelector('[data-sidebar-tab="outline"]').click()`);await js(`document.querySelector('[data-sidebar-tab="outline"]').focus()`);await send('Input.dispatchKeyEvent',{type:'keyDown',key:'ArrowRight',code:'ArrowRight',windowsVirtualKeyCode:39});await send('Input.dispatchKeyEvent',{type:'keyUp',key:'ArrowRight',code:'ArrowRight',windowsVirtualKeyCode:39});check('左右键在三个Tab中循环并聚焦管理',await js(`document.activeElement===document.querySelector('[data-sidebar-tab="manage"]')&&document.activeElement.getAttribute('aria-selected')==='true'`));
  await send('Input.dispatchKeyEvent',{type:'keyDown',key:'End',code:'End',windowsVirtualKeyCode:35});await send('Input.dispatchKeyEvent',{type:'keyUp',key:'End',code:'End',windowsVirtualKeyCode:35});check('End直接选择插件Tab',await js(`document.activeElement===document.querySelector('[data-sidebar-tab="plugins"]')&&document.activeElement.getAttribute('aria-selected')==='true'`));
  await send('Emulation.setDeviceMetricsOverride',{width:390,height:360,deviceScaleFactor:1,mobile:false});await js(`document.documentElement.dataset.theme='dark'`);await wait(250);if(await js(`document.querySelector('.kw-toc').hidden`))await js(`document.querySelector('.kw-document-head .pane-toggle[aria-controls^="kb-toc-"]').click()`);await choose('plugins');
  check('窄屏三Tab及插件状态不横向溢出',await js(`document.documentElement.scrollWidth<=innerWidth&&[...document.querySelectorAll('.kw-sidebar-tabs [role=tab]')].every(el=>{const r=el.getBoundingClientRect();return r.left>=0&&r.right<=innerWidth})`));await screenshot('plugins-narrow-dark');
  const panel='[data-side-panel="plugins"]';const scrollable=await js(`(()=>{const e=document.querySelector('${panel}');return {height:e.clientHeight,scrollHeight:e.scrollHeight,scrollable:e.scrollHeight>e.clientHeight+1}})()`);
  if(scrollable.scrollable){await js(`document.querySelector('${panel}').scrollTop=0`);await wait(850);await screenshot('plugins-scroll-idle-before');const width=await js(`document.querySelector('${panel}').clientWidth`),point=await js(`(()=>{const r=document.querySelector('${panel}').getBoundingClientRect();return{x:r.left+r.width/2,y:r.top+Math.min(80,r.height/2)}})()`);await send('Input.dispatchMouseEvent',{type:'mouseMoved',...point});await wait(80);check('插件区悬停不唤醒滚动条',await js(`!document.querySelector('${panel}').classList.contains('scrollbar-active')`));await send('Input.dispatchMouseEvent',{type:'mouseWheel',...point,deltaY:130,deltaX:0});check('插件区实际滚动唤醒且隔离正文',await waitFor(`document.querySelector('${panel}').scrollTop>0&&document.querySelector('${panel}').classList.contains('scrollbar-active')&&!document.querySelector('.kw-scroll').classList.contains('scrollbar-active')`,650));await screenshot('plugins-scroll-active');await wait(760);await screenshot('plugins-scroll-idle-after');check('插件区停止隐藏且宽度不变',await js(`!document.querySelector('${panel}').classList.contains('scrollbar-active')&&document.querySelector('${panel}').clientWidth===${width}`));}else check('窄屏插件面板无内容溢出时无需滚动条',true,scrollable);
  await send('Emulation.setDeviceMetricsOverride',{width:1280,height:800,deviceScaleFactor:1,mobile:false});await js(`document.documentElement.dataset.theme='light'`);await wait(150);check('插件流程无桌面JS异常',errors.length===0,errors);
}

async function verifySidebar() {
  const choose=async tab=>{await js(`document.querySelector('[data-sidebar-tab="${tab}"]').click()`);await wait(60);};
  const open=async name=>{await clickFile(name);if(!await waitFor(`document.querySelector('.kb-head-name')?.textContent===${JSON.stringify(name)}`,15000))throw Error('无法打开 '+name);};
  await open('右栏测试.md');await waitFor(`document.querySelector('#pageContentBox h1')`);
  check('默认目录Tab、管理隐藏、目录不混入操作',await js(`document.querySelector('[data-sidebar-tab="outline"]').getAttribute('aria-selected')==='true'&&document.querySelector('[data-side-panel="manage"]').hidden&&!document.querySelector('[data-side-panel="outline"] .kw-manage-section')`));await screenshot('sidebar-directory-light');
  await choose('manage');check('管理有授权、索引及真实模型状态',await waitFor(`!document.querySelector('[data-side-panel="manage"]').hidden&&document.querySelector('[data-side-panel="outline"]').hidden&&document.querySelector('.kw-model-tag')?.textContent!=='检测中'`));await screenshot('sidebar-management-light');
  const grants=await invoke('kb_grants');
  await clickButton('AI 授权管理');check('管理Tab可打开既有真实授权弹窗',await waitFor(`document.querySelector('dialog[open]')?.textContent.includes('授权知识库')`,5000));await screenshot('sidebar-grant-dialog');
  await js(`Array.from(document.querySelectorAll('dialog[open] button')).find(b=>b.textContent==='取消')?.click()`);
  check('只打开取消授权未改变授权',JSON.stringify(await invoke('kb_grants'))===JSON.stringify(grants));
  await js(`window.__sidebarModel=document.querySelector('.kw-model-panel');window.__sidebarIndex=document.querySelector('.kp-task-panel');void 0`);
  await choose('outline');await choose('manage');check('切换Tab不重挂任务与模型组件',await js(`window.__sidebarModel===document.querySelector('.kw-model-panel')&&window.__sidebarIndex===document.querySelector('.kp-task-panel')`));
  await clickButton('重建全文索引');check('管理Tab启动真实索引任务并显示后端状态',await waitFor(`document.querySelector('.kp-task-panel')?.textContent.includes('已处理')`,12000));
  await choose('outline');await wait(900);await choose('manage');
  check('切换Tab没有取消或重置真实索引状态',await js(`window.__sidebarIndex===document.querySelector('.kp-task-panel')&&window.__sidebarIndex.textContent.includes('已处理')&&!window.__sidebarIndex.textContent.includes('已取消')`),await js(`document.querySelector('.kp-task-panel').textContent`));
  await screenshot('sidebar-index-real-status');
  await choose('outline');await js(`document.querySelector('.kb-mode-tabs button:nth-child(2)').click()`);await waitFor(`document.querySelector('.ProseMirror')?.isContentEditable`);
  await js(`(()=>{const el=document.querySelector('.ProseMirror h1');el.closest('[contenteditable=true]').focus();const r=document.createRange();r.selectNodeContents(el);getSelection().removeAllRanges();getSelection().addRange(r);})()`);await send('Input.insertText',{text:'右栏Tab编辑验证'});
  await js(`window.__sidebarEditor=document.querySelector('.ProseMirror');window.__sidebarBody=window.__sidebarEditor.textContent;document.querySelector('.kw-scroll').scrollTop=40`);
  const scrollBefore=await js(`document.querySelector('.kw-scroll').scrollTop`);await choose('manage');await choose('outline');
  check('侧栏Tab保持正文DOM、滚动和编辑模式',await js(`window.__sidebarEditor===document.querySelector('.ProseMirror')&&window.__sidebarBody===window.__sidebarEditor.textContent&&window.__sidebarEditor.isContentEditable&&document.querySelector('.kw-scroll').scrollTop===${scrollBefore}`));
  check('Tab切换后真实自动保存仍可用',await waitFor(`document.querySelector('.kb-doc-status')?.textContent.includes('已自动保存')`,8000)&&readFileSync(join(root,'右栏测试.md'),'utf8').includes('右栏Tab编辑验证'));
  await js(`document.querySelector('[data-sidebar-tab="outline"]').focus()`);await send('Input.dispatchKeyEvent',{type:'keyDown',key:'ArrowRight',code:'ArrowRight',windowsVirtualKeyCode:39});await send('Input.dispatchKeyEvent',{type:'keyUp',key:'ArrowRight',code:'ArrowRight',windowsVirtualKeyCode:39});
  check('侧栏Tab键盘选择与焦点',await js(`document.activeElement===document.querySelector('[data-sidebar-tab="manage"]')&&document.activeElement.getAttribute('aria-selected')==='true'`));
  await js(`document.querySelector('[aria-label="文档更多"]').click()`);await js(`Array.from(document.querySelectorAll('[role=menuitem]')).find(b=>b.textContent==='文件信息').click()`);
  check('更多文件信息进入管理展开',await waitFor(`document.querySelector('[data-sidebar-tab="manage"]').getAttribute('aria-selected')==='true'&&document.querySelector('.kw-managed-info').open`,2000));await screenshot('sidebar-file-info');
  await open('阅读.docx');await choose('outline');check('Word真实目录仍只在目录Tab',await waitFor(`document.querySelector('[data-side-panel="outline"] .kp-outline-item')&&document.querySelector('.kp-pdf-page canvas')?.style.visibility==='visible'`,45000));await screenshot('sidebar-word-directory');
  await choose('manage');await open('清单.csv');check('切文件保留管理、CSV仍表格显示',await waitFor(`document.querySelector('.kf-table')&&document.querySelector('[data-sidebar-tab="manage"]').getAttribute('aria-selected')==='true'`));await choose('outline');check('CSV无目录不伪造且仍可管理',await js(`document.querySelector('[data-side-panel="outline"]').textContent.includes('没有可用目录')`));
  await send('Emulation.setDeviceMetricsOverride',{width:390,height:600,deviceScaleFactor:1,mobile:false});await js(`document.documentElement.dataset.theme='dark'`);await wait(250);
  if(await js(`document.querySelector('.kw-toc').hidden`))await js(`document.querySelector('.kw-document-head .pane-toggle[aria-controls^="kb-toc-"]').click()`);await choose('manage');
  check('窄屏Tab位于贯通顶部栏下方且无横溢',await js(`document.querySelector('.kw-toc').getBoundingClientRect().top===document.querySelector('.kw-document-head').getBoundingClientRect().bottom&&document.documentElement.scrollWidth<=innerWidth`));
  const panel='[data-side-panel="manage"]';await js(`document.querySelector('${panel}').scrollTop=0`);await wait(850);await screenshot('management-scroll-idle-before');
  const width=await js(`document.querySelector('${panel}').clientWidth`),point=await js(`(()=>{const r=document.querySelector('${panel}').getBoundingClientRect();return{x:r.left+r.width/2,y:r.top+80}})()`);
  await send('Input.dispatchMouseEvent',{type:'mouseMoved',...point});await wait(80);check('管理悬停不显示滑块',await js(`!document.querySelector('${panel}').classList.contains('scrollbar-active')`));
  await send('Input.dispatchMouseEvent',{type:'mouseWheel',...point,deltaY:180,deltaX:0});check('管理真实滚动显示滑块',await waitFor(`document.querySelector('${panel}').scrollTop>0&&document.querySelector('${panel}').classList.contains('scrollbar-active')`,650));await screenshot('management-scroll-active');
  await wait(300);await send('Input.dispatchMouseEvent',{type:'mouseWheel',...point,deltaY:30,deltaX:0});await wait(350);check('管理连续滚动且正文隔离',await js(`document.querySelector('${panel}').classList.contains('scrollbar-active')&&!document.querySelector('.kw-scroll').classList.contains('scrollbar-active')`));
  await wait(450);await screenshot('management-scroll-idle-after');check('管理停止隐藏宽度不变且Tab固定',await js(`!document.querySelector('${panel}').classList.contains('scrollbar-active')&&document.querySelector('${panel}').clientWidth===${width}&&document.querySelector('[data-sidebar-tab="manage"]').getBoundingClientRect().top>=document.querySelector('.kw-toc').getBoundingClientRect().top`));
  const top=await js(`document.querySelector('${panel}').scrollTop`);await choose('outline');await choose('manage');check('管理滚动切换Tab保留',await js(`document.querySelector('${panel}').scrollTop===${top}`));await screenshot('sidebar-management-narrow-dark');
  await send('Emulation.setDeviceMetricsOverride',{width:1280,height:800,deviceScaleFactor:1,mobile:false});await js(`document.documentElement.dataset.theme='light'`);await wait(250);
  if(await js(`document.querySelector('[data-pane="kb-tree"]').hidden`))await js(`document.querySelector('.kw-document-head .pane-toggle[aria-controls^="kb-tree-"]').click()`);await choose('outline');
  await js(`document.querySelector('.kb-mode-tabs button').click()`);await wait(250);
}

async function verifyHeaderLayout() {
  const toggle=()=>js(`document.querySelector('.kw-document-head .pane-toggle[aria-controls^="kb-toc-"]').click()`);
  const geometry=()=>js(`(()=>{const box=s=>{const b=document.querySelector(s).getBoundingClientRect();return {left:b.left,right:b.right,top:b.top,bottom:b.bottom,height:b.height,width:b.width}};return {head:box('.kw-document-head'),body:box('.kw-reading-body'),toc:box('.kw-toc'),area:box('.kw-reading-area')}})()`);
  for(const name of ['阅读.md','阅读.html','阅读.docx','阅读.pptx','阅读.xlsx','阅读.pdf','清单.csv','脑图.mind.json','流程.flow.json','图像.png','配置.yaml','资料.zip','审批.drawio','未知.bin']) {
    await clickFile(name);if(!await waitFor(`document.querySelector('.kb-head-name')?.textContent===${JSON.stringify(name)}`,15000))throw Error('布局文件未打开 '+name);await wait(250);
    const g=await geometry();check(name+' 共享顶栏边界',g.head.right===g.area.right&&g.head.height===44&&g.body.top===g.head.bottom,g);
    if(await js(`!document.querySelector('.kw-toc').hidden`))check(name+' 目录下移',g.toc.top===g.head.bottom);
    if(name==='阅读.docx'){
      await screenshot('header-office-wide');
      if(await waitFor(`document.querySelector('.kp-outline-item')&&document.querySelector('.kp-pdf-page canvas')?.style.visibility==='visible'`,45000))await screenshot('header-office-ready');
    }
  }
  await clickFile('阅读.md');await waitFor(`document.querySelector('#pageContentBox h1')`);
  await js(`document.querySelector('.kb-mode-tabs button:nth-child(2)').click()`);await waitFor(`document.querySelector('.ProseMirror')?.isContentEditable`);
  await js(`window.__headerEditor=document.querySelector('.ProseMirror');window.__headerText=window.__headerEditor.textContent`);
  if(await js(`document.querySelector('.kw-toc').hidden`))await toggle();
  await send('Page.bringToFront');await wait(100);
  const before=await geometry();
  await js(`(()=>{window.__headerDragTrace=[];for(const type of ['pointerdown','pointermove','pointerup','lostpointercapture'])document.addEventListener(type,e=>window.__headerDragTrace.push({type,x:e.clientX,id:e.pointerId,primary:e.isPrimary,buttons:e.buttons,target:e.target.className}),true);})()`);
  const point=await js(`(()=>{const el=document.querySelector('.kw-toc .pane-handle');const r=el.getBoundingClientRect();return{x:r.right-1,y:r.top+50}})()`);
  check('目录拖宽把手可被真实指针命中',await js(`document.elementFromPoint(${point.x},${point.y})===document.querySelector('.kw-toc .pane-handle')`));
  await send('Input.dispatchMouseEvent',{type:'mouseMoved',...point});
  await send('Input.dispatchMouseEvent',{type:'mousePressed',button:'left',buttons:1,clickCount:1,...point});
  await wait(80);
  check('目录拖宽手势开始',await js(`document.body.classList.contains('pane-dragging')`),await js(`({hidden:document.hidden,handle:document.querySelector('.kw-toc .pane-handle').className,max:document.querySelector('.kw-toc .pane-handle').getAttribute('aria-valuemax')})`));
  await send('Input.dispatchMouseEvent',{type:'mouseMoved',button:'left',buttons:1,x:point.x-45,y:point.y});
  await wait(100);
  await send('Input.dispatchMouseEvent',{type:'mouseReleased',button:'left',buttons:0,clickCount:1,x:point.x-45,y:point.y});await wait(200);
  const after=await geometry();check('真实拖宽目录不缩短顶栏',after.toc.width>before.toc.width&&after.head.width===before.head.width&&after.toc.top===after.head.bottom,{before,after,trace:await js(`window.__headerDragTrace`),style:await js(`document.querySelector('.kw-toc').getAttribute('style')`)});
  await toggle();const collapsed=await geometry();check('收起目录顶栏仍贯通',collapsed.head.width===after.head.width&&await js(`document.querySelector('.kw-toc').hidden`));await toggle();
  check('拖宽收展不重挂编辑器、不丢正文',await js(`document.querySelector('.ProseMirror')===window.__headerEditor&&window.__headerEditor.textContent===window.__headerText&&window.__headerEditor.isContentEditable`));
  await screenshot('header-markdown-edit-wide');
  await js(`document.querySelector('[aria-label="文档更多"]').click()`);await wait(100);await screenshot('header-more-menu');
  check('更多菜单在窗口内',await js(`(()=>{const r=document.querySelector('.kw-document-menu-pop').getBoundingClientRect();return r.right<=innerWidth&&r.bottom<=innerHeight})()`));
  await js(`Array.from(document.querySelectorAll('[role=menuitem]')).find(b=>b.textContent==='文件信息').click()`);await wait(150);
  check('文件信息位于共享顶栏下面',await js(`document.querySelector('[data-sidebar-tab="manage"]').getAttribute('aria-selected')==='true'&&document.querySelector('.kw-managed-info').open`)&&(await geometry()).toc.top===(await geometry()).head.bottom);await screenshot('header-file-info');
  for(const width of [900,390]){
    await send('Emulation.setDeviceMetricsOverride',{width,height:844,deviceScaleFactor:1,mobile:false});await wait(250);
    if(await js(`document.querySelector('.kw-toc').hidden`))await toggle();
    const g=await geometry();check(width+'窄屏顶栏及右栏位置',g.head.right===g.area.right&&g.toc.top===g.head.bottom&&await js(`document.documentElement.scrollWidth<=innerWidth`),g);await screenshot('header-markdown-'+width);
  }
  await js(`document.documentElement.dataset.theme='dark'`);await screenshot('header-markdown-390-dark');
  await toggle();await js(`document.querySelector('[aria-label="文档更多"]').click()`);await screenshot('header-more-390-dark');
  check('窄屏菜单与模式按钮可用',await js(`document.querySelector('.kw-document-menu-pop').getBoundingClientRect().right<=innerWidth&&document.querySelector('.kb-mode-tabs').getBoundingClientRect().right<innerWidth`));
  if(await js(`document.querySelector('.kw-toc').hidden`))await toggle();
  const menuPoint=await js(`(()=>{const b=Array.from(document.querySelectorAll('[role=menuitem]')).find(b=>b.textContent==='文件信息');const r=b.getBoundingClientRect();return{x:r.left+r.width/2,y:r.top+r.height/2}})()`);
  check('窄屏目录不遮挡更多菜单',await js(`(()=>{const b=Array.from(document.querySelectorAll('[role=menuitem]')).find(b=>b.textContent==='文件信息');return b.contains(document.elementFromPoint(${menuPoint.x},${menuPoint.y}))})()`));
  await screenshot('header-menu-over-outline-390-dark');
  await send('Input.dispatchMouseEvent',{type:'mousePressed',button:'left',buttons:1,clickCount:1,...menuPoint});
  await send('Input.dispatchMouseEvent',{type:'mouseReleased',button:'left',buttons:0,clickCount:1,...menuPoint});
  check('窄屏真实点击文件信息可用',await waitFor(`!document.querySelector('.kw-document-menu-pop')&&document.querySelector('.kw-managed-info')?.open&&!document.querySelector('[data-side-panel="manage"]').hidden`,2000));
  await send('Emulation.setDeviceMetricsOverride',{width:1280,height:800,deviceScaleFactor:1,mobile:false});await js(`document.documentElement.dataset.theme='light'`);await wait(250);
  if(await js(`document.querySelector('[data-pane="kb-tree"]').hidden`))await js(`document.querySelector('.kw-document-head .pane-toggle[aria-controls^="kb-tree-"]').click()`);
  await js(`document.querySelector('[data-sidebar-tab="outline"]').click()`);
  await wait(250);
}

async function verifyEditing() {
  const open = async (name, ready) => {
    if (!await clickFile(name) || !await waitFor(`document.querySelector('.kb-head-name')?.textContent===${JSON.stringify(name)}&&(${ready})`, 45000)) throw new Error('无法打开 '+name);
  };
  const edit = async selector => {
    await js("document.querySelector('.kb-mode-tabs button:nth-child(2)').click()");
    if (!await waitFor(`document.querySelector(${JSON.stringify(selector)})?.isContentEditable`, 8000)) throw new Error('未进入正文编辑 '+selector);
  };
  const select = selector => js(`(()=>{const node=document.querySelector(${JSON.stringify(selector)});node.closest('[contenteditable=true]').focus();const range=document.createRange();range.selectNodeContents(node);getSelection().removeAllRanges();getSelection().addRange(range);})()`);
  const input = text => send('Input.insertText', {text});
  const keypress = async (key, code, modifiers = 0, windowsVirtualKeyCode = 0) => { await send('Input.dispatchKeyEvent',{type:'keyDown',key,code,modifiers,windowsVirtualKeyCode}); await send('Input.dispatchKeyEvent',{type:'keyUp',key,code,modifiers,windowsVirtualKeyCode}); };
  const read = name => readFileSync(join(root,name),'utf8');
  const disk = async (name, test, timeout = 10000) => { const end=Date.now()+timeout;while(Date.now()<end){try{if(test(read(name)))return true;}catch{}await wait(90);}return false; };
  const filename = '阅读.md';
  const original = '# 产品计划\r\n\r\n本地排版正文 **粗体**。\r\n\r\n> 滚动与编辑同时保留。\r\n\r\n- 第一项\r\n- 第二项\r\n\r\n| 项目 | 状态 |\r\n| --- | --- |\r\n| 行一 | 完成 |\r\n\r\n```js\r\nconst local = true;\r\n```\r\n\r\n<div>保留扩展原字节</div>\r\n\r\n'+Array.from({length:32},(_,i)=>'段落 '+(i+1)+'：用于连续阅读和滚动。').join('\r\n\r\n')+'\r\n';
  writeFileSync(join(root,filename),original);
  await open('阅读.txt',"document.querySelector('.kw-source')");
  await open(filename,"document.querySelector('#pageContentBox h1')?.textContent==='产品计划'");
  await screenshot('markdown-read-light');
  check('阅读锁定正文', await js(`!document.querySelector('#pageContentBox')?.isContentEditable&&!document.querySelector('.ProseMirror[contenteditable=true]')`));
  await edit('.ProseMirror'); await screenshot('markdown-edit-light');
  check('排版编辑器保留表格、代码及扩展块', await js(`['h1','blockquote','ul','table','pre','.kb-md-protected'].every(s=>document.querySelector('.ProseMirror '+s))&&!document.querySelector('.kw-scroll textarea')`));
  check('仅打开编辑不写原件',read(filename)===original);
  await select('.ProseMirror h1'); await input('产品计划新标题');
  check('停笔自动保存／CRLF 与原块原样保留',await disk(filename,s=>s===original.replace('产品计划','产品计划新标题')));
  check('保存后仍在编辑，目录更新',await js(`document.querySelector('.kb-mode-tabs button:nth-child(2)')?.getAttribute('aria-selected')==='true'&&document.querySelector('.kw-toc')?.textContent.includes('产品计划新标题')`));
  await keypress('z','KeyZ',2,90);
  check('撤销跨自动保存',await disk(filename,s=>s===original));
  await keypress('y','KeyY',2,89);
  check('重做跨自动保存',await disk(filename,s=>s===original.replace('产品计划','产品计划新标题')));
  await select('.ProseMirror td');await input('表格新值');await js("document.querySelector('.kb-mode-tabs button').click()");
  check('切阅读提交表格改动并保留排版',await disk(filename,s=>s.includes('表格新值'))&&await waitFor("document.querySelector('#pageContentBox table')?.textContent.includes('表格新值')"));
  await edit('.ProseMirror');
  await js(`document.querySelector('.ProseMirror').dispatchEvent(new CompositionEvent('compositionstart',{bubbles:true}))`);
  const base = read(filename); await select('.ProseMirror h1');await input('中文组合草稿');await wait(1150);
  check('输入法组合中不提交', read(filename)===base);
  await js(`document.querySelector('.ProseMirror').dispatchEvent(new CompositionEvent('compositionend',{bubbles:true}))`);
  check('组合结束后提交',await disk(filename,s=>s.includes('中文组合草稿')));
  await select('.ProseMirror h1'); await input('切换文件自动提交');
  await clickFile('阅读.json');
  check('切换文件时提交独立正文草稿',await disk(filename,s=>s.includes('切换文件自动提交')));
  await clickFile(filename);
  if (!await waitFor(`document.querySelector('.ProseMirror h1')?.textContent==='切换文件自动提交'`,8000)) throw new Error('切回原Markdown后正文草稿未保留');
  const scroll = await js(`(()=>{const s=document.querySelector('.kw-scroll');return {width:s.clientWidth,height:s.scrollHeight}})()`);
  await wait(800);await screenshot('markdown-scroll-idle-before');
  await js(`document.querySelector('.kw-scroll').scrollTop=260`);
  check('Markdown 滚动时滑块激活',await waitFor(`document.querySelector('.kw-scroll').classList.contains('scrollbar-active')`,650));await screenshot('markdown-scroll-active');
  await wait(800);await screenshot('markdown-scroll-idle-after');
  check('Markdown 停止时隐藏并保持宽度',await js(`!document.querySelector('.kw-scroll').classList.contains('scrollbar-active')&&document.querySelector('.kw-scroll').clientWidth===${scroll.width}`));
  writeFileSync(join(root,filename),'# 外部最新版本\r\n');await select('.ProseMirror h1'); await input('保留本机草稿');
  check('外部冲突不覆盖原件', await waitFor("document.querySelector('.kw-conflict')?.textContent.includes('保存冲突')")&&read(filename)==='# 外部最新版本\r\n');
  check('冲突三份正文存在',await js("document.querySelector('.kw-conflict')?.textContent.includes('切换文件自动提交')&&document.querySelector('.kw-conflict')?.textContent.includes('保留本机草稿')&&document.querySelector('.kw-conflict')?.textContent.includes('外部最新版本')"));
  await screenshot('markdown-conflict');
  await open('阅读.html',"document.querySelector('#pageContentBox h1')");await edit('.w-e-text-container [contenteditable]');await select('.w-e-text-container h1');await input('HTML 就地编辑');
  check('HTML 真实自动保存',await disk('阅读.html',s=>s.includes('HTML 就地编辑')));await screenshot('html-edit-light');
  await js("document.querySelector('.kb-mode-tabs button').click()");check('HTML阅读锁定',await waitFor("document.querySelector('#pageContentBox h1')?.textContent.includes('HTML 就地编辑')"));await screenshot('html-read-light');
  for(const name of ['脑图.mind.json','流程.flow.json']){
    await open(name,"document.querySelector('.kd-canvas svg')&&document.querySelector('.kd-foot')?.textContent.includes('1 个节点')");
    const graph = read(name);check(name+' 默认阅读无编辑动作',await js("!Array.from(document.querySelectorAll('.kd-toolbar button')).some(b=>b.textContent.includes('添加节点'))"));await screenshot(name+'-read');
    await js("document.querySelector('.kb-mode-tabs button:nth-child(2)').click()"); await clickButton('＋ 添加节点');
    check(name+' 添加后原件未自动保存',read(name)===graph&&await waitFor("document.querySelector('.kd-foot')?.textContent.includes('2 个节点')"));
    await js("document.querySelector('.kb-mode-tabs button').click()");check(name+' 回阅读保留草稿',await js("document.querySelector('.kd-foot')?.textContent.includes('2 个节点')&&!document.querySelector('.kd-properties')"));
    await js("document.querySelector('.kb-mode-tabs button:nth-child(2)').click()");await screenshot(name+'-edit');
    await js("Array.from(document.querySelectorAll('.kd-toolbar button')).find(b=>b.textContent==='保存').click()");
    check(name+' 显式保存后写入原件',await disk(name,s=>s!==graph));
  }
  await js("document.querySelector('.kp-tree-toolbar [aria-label=新建]')?.click()||document.querySelector('.kp-docs [aria-label=新建]')?.click()");
  if(await clickButton('新建Markdown')) {
    if(!await waitFor("document.querySelector('.kb-new-name')&&document.querySelector('.ProseMirror')?.isContentEditable",8000)) throw new Error("新建入口未打开未命名排版草稿");
    await js("document.querySelector('.ProseMirror').focus()");await input('命名前的正文草稿');await wait(1050);
    check('新文档未命名不创建', !existsSync(join(root,'自动命名验证.md')));
    await js(`document.querySelector('.kb-new-name').focus()`);await input('自动命名验证.md');
    await keypress('Enter','Enter',0,13);
    check('合法命名后以新文件落盘',await disk('自动命名验证.md',s=>s.includes('命名前的正文草稿')));
    await screenshot('markdown-new');
  } else check('新建Markdown入口',false);
  for (const name of ['阅读.docx','阅读.pptx','阅读.xlsx','阅读.pdf']) {
    const originalBytes = readFileSync(join(root, name));
    await open(name,"document.querySelector('.kp-pdf-page canvas')?.style.visibility==='visible'");
    const pageCount=await js("document.querySelectorAll('.kp-page-slot').length");
    check(name+' 连续页与无前后按钮', pageCount>1 && await js("!document.querySelector('.kp-preview-toolbar button')&&!!document.querySelector('.kp-preview-toolbar select')"),pageCount);
    if (pageCount < 2) continue;
    await wait(800);await screenshot(name+'-scroll-idle-before');
    const target=await js(`(()=>{const stage=document.querySelector('.kp-preview-stage');const rect=stage.getBoundingClientRect();const second=document.querySelector('.kp-page-slot[data-page="2"]');return {x:rect.left+rect.width/2,y:rect.top+rect.height/2,deltaY:second.getBoundingClientRect().top-rect.top-75};})()`);
    await send('Input.dispatchMouseEvent',{type:'mouseWheel',...target,deltaX:0});
    check(name+' 滚轮连续滚动激活滑块',await waitFor(`document.querySelector('.kp-preview-stage').scrollTop>0&&document.querySelector('.kp-preview-stage').classList.contains('scrollbar-active')`,650));await screenshot(name+'-scroll-active');
    check(name+' 滚动进入第2页',await waitFor(`document.querySelector('.kp-page-slot[data-page="2"] canvas')?.style.visibility==='visible'&&document.querySelector('.kp-preview-toolbar').textContent.includes('第 2 /')`,7500));
    await wait(800);await screenshot(name+'-scroll-idle-after');
    check(name+' 页滚动停止隐藏',await js("!document.querySelector('.kp-preview-stage').classList.contains('scrollbar-active')"));
    if (name === '阅读.docx') {
      await js(`(()=>{const zoom=document.querySelector('.kp-preview-toolbar select');zoom.value='125';zoom.dispatchEvent(new Event('change',{bubbles:true}));})()`);
      check('Word 缩放后仍在第2页',await waitFor(`document.querySelector('.kp-preview-toolbar select').value==='125'&&document.querySelector('.kp-preview-toolbar').textContent.includes('第 2 /')&&document.querySelector('.kp-page-slot[data-page="2"] canvas')?.style.visibility==='visible'`,7500));
    }
    if (name === '阅读.pptx') {
      await waitFor(`document.querySelector('.kp-outline-item:last-child')`,12000);
      await js(`document.querySelector('.kp-outline-item:last-child').click()`);
      check('PPT 独立定位末页并加载邻近页面',await waitFor(`document.querySelector('.kp-page-slot[data-page="${pageCount}"] canvas')?.style.visibility==='visible'&&!document.querySelector('.kp-page-slot[data-page="1"] canvas')`,7500));
    }
    await js(`(()=>{const nav=document.querySelector('.kp-outline-item:first-child');if(nav)nav.click();else document.querySelector('.kp-preview-stage').scrollTop=0;})()`);
    check(name+' 页面导航回第一页',await waitFor("document.querySelector('.kp-preview-toolbar').textContent.includes('第 1 /')",2500));
    check(name+' 连续阅读未写原件',readFileSync(join(root,name)).equals(originalBytes));
  }
}


async function verifyOfficeOutlines() {
  const cases = [['阅读.docx',['一、产品定位','二、核心能力','三、技术架构','四、数据与安全边界']],['阅读.pptx',['栖造 NestCraft','为什么需要它','一张图看平台']],['阅读.xlsx',['能力地图','统计']],['NestCraft-产品白皮书.doc',['一、产品定位','二、核心能力','三、技术架构']],['NestCraft-产品白皮书.dot',['一、产品定位','二、核心能力','三、技术架构']],['NestCraft-产品介绍.ppt',['栖造 NestCraft','为什么需要它','一张图看平台']],['NestCraft-产品介绍.pps',['栖造 NestCraft','为什么需要它','一张图看平台']],['NestCraft-产品介绍.pot',['栖造 NestCraft','为什么需要它','一张图看平台']],['NestCraft-能力地图.xls',['能力地图','统计']]];
  const originalBytes=new Map(cases.map(([name])=>[name,readFileSync(join(root,name))]));
  originalBytes.set('阅读.pdf',readFileSync(join(root,'阅读.pdf')));
  for(const [name, expected] of cases) {
    await clickFile(name);
    if(name==='阅读.docx'&&!headerOnly&&!sidebarOnly){check('目录加载状态不残留旧标题',await waitFor(`document.querySelector('.kp-outline-state')?.textContent.includes('正在读取目录')&&!document.querySelector('.kp-outline-item')`,1500));await screenshot('outline-loading');}
    if(!await waitFor(`document.querySelector('.kp-paged-document')&&document.querySelector('.kp-pdf-page canvas')?.style.visibility==='visible'`,60000)) throw new Error(name+'预览未就绪');
    check(name+' 从实际转换PDF目录提取语义标题',await waitFor(`document.querySelectorAll('.kp-outline-item').length>=${expected.length}`,12000));
    const titles=await js(`Array.from(document.querySelectorAll('.kp-outline-item')).slice(0,${expected.length}).map(b=>b.textContent.trim())`);
    check(name+' 标题与文档语义一致',expected.every((title,index)=>titles[index]===title),titles);
    await screenshot(name+'-outline');
    await js(`(()=>{const item=Array.from(document.querySelectorAll('.kp-outline-item')).find(b=>b.textContent.trim()===${JSON.stringify(expected[1])});item?.click()})()`);
    check(name+' 目录项点击定位真实目标',await waitFor(`document.querySelector('.kp-outline-item[aria-current="location"]')?.textContent.trim()===${JSON.stringify(expected[1])}`,12000));
    const titleToJump = /\.(docx?|dot)$/.test(name) ? expected[2] : expected[1];
    await js(`Array.from(document.querySelectorAll('.kp-outline-item')).find(b=>b.textContent.trim()===${JSON.stringify(titleToJump)})?.click()`);
    check(name+' 目录目标页内位置与实际锚点吻合',await waitFor(`(()=>{const item=document.querySelector('.kp-outline-item[aria-current="location"]');if(!item||item.textContent.trim()!==${JSON.stringify(titleToJump)})return false;const page=Number(item.dataset.page),fraction=Number(item.dataset.fraction);const stage=document.querySelector('.kp-preview-stage');const paper=document.querySelector('.kp-page-slot[data-page="'+page+'"] .kp-pdf-page');const target=paper.getBoundingClientRect().top+paper.getBoundingClientRect().height*fraction-stage.getBoundingClientRect().top;return Math.abs(target-12)<4 || stage.scrollTop+stage.clientHeight>=stage.scrollHeight-2})()`,12000));
    await screenshot(name+'-outline-target');
    check(name+' 目录和连续阅读未写原件',readFileSync(join(root,name)).equals(originalBytes.get(name)));
  }
  await clickFile('阅读.pdf');
  if(!await waitFor(`document.querySelector('.kp-paged-document')&&document.querySelector('.kp-pdf-page canvas')?.style.visibility==='visible'`,60000)) throw new Error('PDF预览未就绪');
  check('PDF无书签时如实为空而不造页码目录',await waitFor(`document.querySelector('.kp-outline-state')?.textContent.includes('没有书签')&&!document.querySelector('.kp-outline-item')`,9000));
  check('PDF空目录仍保持多页内容可读',await js(`document.querySelectorAll('.kp-page-slot').length===3&&document.querySelector('canvas')?.style.visibility==='visible'`));
  await screenshot('pdf-no-bookmarks');
  check('PDF查看未写源文件',readFileSync(join(root,'阅读.pdf')).equals(originalBytes.get('阅读.pdf')));
  // Ask the actual preview IPC for a read-only derived PDF, then import those
  // exact bytes as a second PDF fixture. This verifies real bookmark handling.
  const requestId=crypto.randomUUID(), word=entriesForOutline();
  async function entriesForOutline(){ const rows=await invoke('kb_list_children',{libraryId,parentId:'',limit:100,requestId:crypto.randomUUID()});return rows.items.find(x=>x.title==='阅读.docx'); }
  const entry=await word;
  const preview=await invoke('kb_preview_open',{libraryId,noteId:entry.noteId,requestId},120000);
  const chunks=[];for(let from=0;from<Number(preview.sizeBytes);from+=65536){const part=await invoke('kb_preview_read',{libraryId,previewId:preview.previewId,sourceRevision:preview.sourceRevision,offset:String(from),length:Math.min(65536,Number(preview.sizeBytes)-from)});chunks.push(Buffer.from(part.base64,'base64'));}
  await invoke('kb_preview_close',{libraryId,requestId});
  const fixture=Buffer.concat(chunks);writeFileSync(join(root,'章节书签.pdf'),fixture);
  const scan=await invoke('kb_scan_start',{libraryId,parentId:''});
  for(let i=0;i<100;i++){const state=await invoke('kb_task_status',{libraryId,taskId:scan.id});if(state.phase==='completed')break;if(state.phase==='failed')throw new Error(state.error);await wait(100);}
  await send('Page.reload');await waitFor(`[...document.querySelectorAll('.nav-item')].some(n=>n.textContent.includes('知识库'))`,30000);
  await js(`Array.from(document.querySelectorAll('.nav-item')).find(n=>n.textContent.includes('知识库'))?.click()`);
  await waitFor(`[...document.querySelectorAll('.kb-card')].some(n=>n.textContent.includes('本地文件查看测试'))`);
  await js(`Array.from(Array.from(document.querySelectorAll('.kb-card')).find(n=>n.textContent.includes('本地文件查看测试')).querySelectorAll('button')).find(b=>b.textContent.trim()==='进入').click()`);
  await waitFor(`document.querySelector('.kb-reader')`);
  await clickFile('章节书签.pdf');
  check('真实PDF读取原文件章节书签',await waitFor(`document.querySelector('.kp-outline-item')?.textContent==='一、产品定位'`,30000));
  await js(`Array.from(document.querySelectorAll('.kp-outline-item')).find(b=>b.textContent==='三、技术架构')?.click()`);
  check('PDF书签与Word章节位置一致',await waitFor(`document.querySelector('.kp-outline-item[aria-current="location"]')?.textContent==='三、技术架构'`,12000));
  await screenshot('pdf-real-bookmark-target');check('PDF书签浏览不写原件',readFileSync(join(root,'章节书签.pdf')).equals(fixture));
  await clickFile('目录边界.pdf');check('PDF层级目录含40个真实书签',await waitFor(`document.querySelectorAll('.kp-outline-item').length===40`,20000));
  check('层级缩进与同名独立锚点',await js(`document.querySelectorAll('.kp-outline-item[data-depth="1"]').length===36&&Array.from(document.querySelectorAll('.kp-outline-item')).filter(b=>b.textContent==='Repeated heading').length===4`));
  await wait(850);await screenshot('outline-scroll-idle-before');
  const width=await js(`document.querySelector('[data-side-panel="outline"]').clientWidth`),outerTop=await js(`document.querySelector('.kp-preview-stage').scrollTop`);
  const tocRect=await js(`(()=>{const r=document.querySelector('.kw-toc').getBoundingClientRect();return {x:r.left+r.width/2,y:r.top+180}})()`);
  await send('Input.dispatchMouseEvent',{type:'mouseMoved',...tocRect});await wait(100);
  check('目录静止悬停不显示滑块',await js(`!document.querySelector('[data-side-panel="outline"]').classList.contains('scrollbar-active')`));
  await send('Input.dispatchMouseEvent',{type:'mouseWheel',...tocRect,deltaY:350,deltaX:0});
  check('目录实际滚动显示滑块',await waitFor(`document.querySelector('[data-side-panel="outline"]').scrollTop>0&&document.querySelector('[data-side-panel="outline"]').classList.contains('scrollbar-active')`,650));await screenshot('outline-scroll-active');
  await wait(350);await send('Input.dispatchMouseEvent',{type:'mouseWheel',...tocRect,deltaY:150,deltaX:0});await wait(400);
  check('目录连续滚动延长显示且不滚正文',await js(`document.querySelector('[data-side-panel="outline"]').classList.contains('scrollbar-active')&&document.querySelector('.kp-preview-stage').scrollTop===${outerTop}`));
  await wait(450);await screenshot('outline-scroll-idle-after');check('目录停止隐藏宽度不变',await js(`!document.querySelector('[data-side-panel="outline"]').classList.contains('scrollbar-active')&&document.querySelector('[data-side-panel="outline"]').clientWidth===${width}`));
  await js(`Array.from(document.querySelectorAll('.kp-outline-item')).find(b=>b.textContent==='Section 3.5')?.click()`);
  check('深层书签可跨页定位',await waitFor(`document.querySelector('.kp-outline-item[aria-current="location"]')?.textContent==='Section 3.5'`,12000));await screenshot('outline-nested-target');
  const point=await js(`(()=>{const r=document.querySelector('.kp-preview-stage').getBoundingClientRect();return{x:r.left+r.width/2,y:r.top+r.height/2}})()`);
  await send('Input.dispatchMouseEvent',{type:'mouseWheel',...point,deltaY:160,deltaX:0});
  check('继续滚动按实际阅读位置同步目录',await waitFor(`document.querySelector('.kp-outline-item[aria-current="location"]')?.textContent==='Section 3.8'`,3000));
  check('复杂书签浏览原件不变',readFileSync(join(root,'目录边界.pdf')).equals(outlinePdfFixture()));
  await js(`document.documentElement.dataset.theme='dark'`);await send('Emulation.setDeviceMetricsOverride',{width:390,height:844,deviceScaleFactor:1,mobile:false});await wait(250);
  await js(`document.querySelector('.kw-document-head .pane-toggle[aria-controls^="kb-toc-"]')?.click()`);
  if(!await waitFor(`document.querySelector('.kw-toc.pane-overlay')&&!document.querySelector('.kw-toc').hidden`,1500))await js(`document.querySelector('[aria-controls^="kb-toc-"]')?.click()`);
  check('窄屏可展开真实目录',await waitFor(`!document.querySelector('.kw-toc').hidden&&document.querySelector('.kw-toc').getBoundingClientRect().width>0`,1500));await screenshot('outline-narrow-dark');
  await js(`Array.from(document.querySelectorAll('.kp-outline-item')).find(b=>b.textContent==='Section 4.5')?.click()`);
  check('窄屏点目录定位后收起',await waitFor(`document.querySelector('.kw-toc').hidden`,2500));
  await send('Emulation.setDeviceMetricsOverride',{width:1280,height:800,deviceScaleFactor:1,mobile:false});await js(`document.documentElement.dataset.theme='light'`);await wait(250);
  if(await js(`document.querySelector('.kw-toc').hidden`))await js(`document.querySelector('[aria-controls^="kb-toc-"]')?.click()`);
  if(await js(`!document.querySelector('.kp-tree-viewport')||document.querySelector('[data-pane="kb-tree"]')?.hidden`))await js(`document.querySelector('.pane-toggle[aria-controls^="kb-tree-"]')?.click()`);
  await wait(300);
  check('恢复常用视口后能选择目录异常样件',await clickFile('目录超限.pdf'));
  check('目录解析超限如实报错且正文仍可阅读',await waitFor(`document.querySelector('.kp-outline-state')?.textContent.includes('目录暂时无法读取')&&document.querySelector('.kp-pdf-page canvas')?.style.visibility==='visible'&&!document.querySelector('.kp-outline-item')`,20000));await screenshot('outline-error-content-readable');
  await clickFile('阅读.rtf');check('无章节RTF如实空目录且正文可读',await waitFor(`document.querySelector('.kb-head-name')?.textContent==='阅读.rtf'&&document.querySelector('.kp-outline-state')?.textContent.includes('没有可用目录')&&document.querySelector('.kp-pdf-page canvas')?.style.visibility==='visible'`,30000));await screenshot('rtf-no-outline');
}

async function verifyRecovery() {
  const path = join(root,'阅读.md');
  if (!await clickFile('阅读.md') || !await waitFor(`document.querySelector('#pageContentBox h1')`)) throw new Error('恢复测试原件未打开');
  await js(`document.querySelector('.kb-mode-tabs [role=tab]:last-child').click()`);
  if (!await waitFor(`document.querySelector('.ProseMirror h1')`)) throw new Error('未进入编辑');
  const external = '# 独立应用写入\n';
  writeFileSync(path, external);
  await js(`(()=>{const node=document.querySelector('.ProseMirror h1');node.closest('.ProseMirror').focus();const range=document.createRange();range.selectNodeContents(node);getSelection().removeAllRanges();getSelection().addRange(range)})()`);
  await send('Input.insertText',{text:'中断后应该恢复的草稿'});
  check('冲突前的草稿已记录到隔离 WebView',await waitFor(`Object.keys(localStorage).some(key=>key.startsWith('nestcraft:kb-edit:1:')&&localStorage.getItem(key).includes('中断后应该恢复的草稿'))`));
  await send('Page.reload');
  await waitFor(`[...document.querySelectorAll('.nav-item')].some(n=>n.textContent.includes('知识库'))`);
  await js(`(()=>{[...document.querySelectorAll('.nav-item')].find(n=>n.textContent.includes('知识库'))?.click()})()`);
  const card=`[...document.querySelectorAll('.kb-card')].find(n=>n.textContent.includes('本地文件查看测试'))`;
  if(!await waitFor(card))throw new Error('无法回到隔离知识库');
  await js(`Array.from((${card}).querySelectorAll('button')).find(b=>b.textContent.trim()==='进入').click()`);
  if(!await waitFor(`document.querySelector('.kb-reader')`)||!await clickFile('阅读.md'))throw new Error('重载后无法选择原件');
  check('WebView 重载恢复草稿并检测外部冲突',await waitFor(`document.querySelector('#pageContentBox h1')?.textContent==='中断后应该恢复的草稿'&&document.querySelector('.kw-conflict')?.textContent.includes('独立应用写入')`));
  check('恢复不会覆盖原件',readFileSync(path,'utf8')===external);
  await screenshot('recovered-conflict');
}
