import {execFileSync, spawn} from "node:child_process";
import {copyFileSync, cpSync, existsSync, mkdirSync, mkdtempSync, readFileSync, writeFileSync, statSync} from "node:fs";
import {tmpdir} from "node:os";
import {basename, join, resolve} from "node:path";

const pluginsOnly=false;
const port=9591;
const outDir=resolve('docs/Test/screenshots/cr111-reader-native');
const resultFile=resolve('docs/Test/cr111-reader-native.json');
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


let libraryId,root,entries=[];
const shot=async name=>{const file=await screenshot(name);files.push(file);return file;};
const activity=async name=>{await js(`document.querySelector('.kw-activity-rail [data-activity="${name}"]').click()`);await wait(150);};
const file=async title=>{check('打开 '+title,await clickFile(title));await waitFor(`document.querySelector('.kb-head-name')?.textContent===${JSON.stringify(title)}&&!document.querySelector('.kp-reading-state')`);await wait(450);};
const tool=async name=>{await js(`Array.from(document.querySelectorAll('.kw-manage-nav button')).find(b=>b.textContent.trim()===${JSON.stringify(name)}).click()`);await wait(250);};
const save=()=>writeFileSync(resultFile,JSON.stringify({date:new Date().toISOString(),exeLastModified:statSync(exe).mtime.toISOString(),base,libraryId,root,checks,screenshots:files,errors,scope:'真实隔离Tauri IPC；空/多引用走真实索引，错误及延迟为明确注入，未使用隐藏滚动条参数。'},null,2));
try {
 await send('Runtime.enable');await send('Page.enable');
 if(process.env.NESTCRAFT_TEST_FRONTEND_URL)await send('Page.navigate',{url:process.env.NESTCRAFT_TEST_FRONTEND_URL});
 await waitFor('window.__TAURI_INTERNALS__?.invoke&&document.querySelector(".nav-item")',60000);
 libraryId=await invoke('kb_create_library',{name:'CR111 正文引用验证'});root=(await invoke('kb_list')).find(x=>x.id===libraryId).sourceRef;
 writeFileSync(join(root,'产品计划.md'),'# 产品计划\n\n## 本周目标\n\n完成知识库。\n\n## 排期与分工\n\n'+('正文段落用于滚动验证。\n\n'.repeat(85)));
 writeFileSync(join(root,'发布检查.md'),'# 发布检查\n\n## 发布前检查\n\n按 [[产品计划#排期与分工]] 执行发布前检查。');
 writeFileSync(join(root,'验收清单.md'),'# 验收清单\n\n## 需求核对\n\n按 [[产品计划#本周目标]] 核对交付范围。');
 writeFileSync(join(root,'长目录.md'),Array.from({length:150},(_,i)=>`## 章节 ${i+1}\n\n正文。\n`).join('\n'));
 writeFileSync(join(root,'无引用.md'),'# 无引用\n\n这篇文档没有其他文件引用。');
 await invoke('kb_scan',{id:libraryId});const task=await invoke('kb_scan_start',{libraryId,parentId:''});for(let i=0;i<150;i++){const state=await invoke('kb_task_status',{libraryId,taskId:task.id});if(state.phase==='completed')break;if(state.phase==='failed')throw Error(state.error);await wait(100);}
 entries=(await invoke('kb_list_children',{libraryId,parentId:'',limit:100,requestId:crypto.randomUUID()})).items;
 await invoke('kb_links_rebuild',{libraryId});
 await send('Page.reload');await waitFor('[...document.querySelectorAll(".nav-item")].some(n=>n.textContent.includes("知识库"))',60000);
 await js('[...document.querySelectorAll(".nav-item")].find(n=>n.textContent.includes("知识库")).click()');
 await waitFor('[...document.querySelectorAll(".kb-card")].some(n=>n.textContent.includes("CR111 正文引用验证"))');
 await js('(()=>{const c=[...document.querySelectorAll(".kb-card")].find(n=>n.textContent.includes("CR111 正文引用验证"));[...c.querySelectorAll("button")].find(b=>b.textContent.trim()==="进入").click()})()');
 check('UI-CR111-v2正式工作区',await waitFor('document.querySelector(".knowledge-workspace[data-design-version=UI-CR111-v2]")',30000));
 await send('Emulation.setDeviceMetricsOverride',{width:1440,height:900,deviceScaleFactor:1,mobile:false});
 await file('产品计划.md');await waitFor('document.querySelectorAll(".kw-reference-row").length===2');
 check('真实引用显示两条来源和片段',await js('document.querySelectorAll(".kw-reference-row").length===2&&document.querySelector(".kw-references-card").textContent.includes("发布检查.md")'));
 check('目录仅章节无链接Tab',await js('!document.querySelector(".kw-link-tabs")&&!!document.querySelector(".kb-toc .kt-list,.kb-toc .toc-list,.kb-toc button")'));
 check('引用卡独立于原文/编辑器',await js('!!document.querySelector(".kw-scroll > .kw-references-card")&&!document.querySelector("#pageContentBox .kw-references-card,[contenteditable] .kw-references-card")'));
 check('模式控件无嵌套边框阴影',await js('(()=>{const c=getComputedStyle(document.querySelector(".kb-mode-tabs")),s=getComputedStyle(document.querySelector(".kb-mode-tabs [aria-selected=true]"));return c.borderTopWidth==="0px"&&c.backgroundColor==="rgba(0, 0, 0, 0)"&&s.boxShadow==="none"})()'));
 await js('document.querySelector(".kw-scroll").scrollTop=1e6');await wait(850);await shot('01-references-light');await js('document.documentElement.dataset.theme="dark"');await shot('01-references-dark');await js('document.documentElement.dataset.theme="light"');
 const original=readFileSync(join(root,'产品计划.md'),'utf8');
 await js('document.querySelector(".kw-reference-row").click()');check('点击来源打开并定位真实引用',await waitFor('!!document.querySelector(".kw-reference-target")',6000));await shot('02-source-location');
 await file('无引用.md');check('无引用显示空状态',await waitFor('document.querySelector(".kw-references-card")?.textContent.includes("暂无文档引用本文")'));
 await js('window.__originalFetch=window.fetch;window.__backlinkFaultHits=0;window.fetch=(input,init)=>{const u=String(input instanceof Request?input.url:input);if(u.includes("ipc.localhost/kb_links_backlinks")){window.__backlinkFaultHits++;return Promise.resolve(new Response(JSON.stringify("CR111 injected read failure"),{status:200,headers:{"content-type":"application/json","Tauri-Response":"error"}}));}return window.__originalFetch(input,init)}');
 const rejected=await js(`window.__TAURI_INTERNALS__.invoke('kb_links_backlinks',{libraryId:${JSON.stringify(libraryId)},noteId:${JSON.stringify(entries.find(e=>e.title==='产品计划.md')?.noteId??entries[0].noteId)}}).then(()=>false,e=>String(e).includes('CR111 injected'))`);check('故障包装命中且真实IPC拒绝',rejected&&await js('window.__backlinkFaultHits>0'));
 await file('产品计划.md');check('引用失败不冒充零条',await waitFor('document.querySelector(".kw-references-card [role=alert]")?.textContent.includes("CR111 injected")'));await shot('03-reference-error');
 await js('window.fetch=window.__originalFetch;document.querySelector(".kw-references-card button").click()');check('重试恢复真实引用',await waitFor('document.querySelectorAll(".kw-reference-row").length===2'));
 await js('window.__backlinkDelayHits=0;window.fetch=async(input,init)=>{const r=await window.__originalFetch(input,init);if(String(input instanceof Request?input.url:input).includes("ipc.localhost/kb_links_backlinks")){window.__backlinkDelayHits++;await new Promise(done=>setTimeout(done,900));}return r}');
 await file('无引用.md');await clickFile('产品计划.md');await wait(100);await clickFile('无引用.md');await wait(1300);
 check('快速切文档不回填旧引用',await js('document.querySelector(".kb-head-name").textContent==="无引用.md"&&document.querySelectorAll(".kw-reference-row").length===0&&window.__backlinkDelayHits>0'));
 await js('window.fetch=window.__originalFetch');
 await file('产品计划.md');await js('document.querySelector(".kb-mode-tabs button:last-child").click()');await wait(400);
 check('编辑卡不进入可编辑DOM',await js('!document.querySelector("[contenteditable] .kw-references-card,.cm-content .kw-references-card")'));
 await js('document.querySelector(".kb-mode-tabs button:first-child").click()');await wait(300);
 check('引用导航未写入原文',readFileSync(join(root,'产品计划.md'),'utf8')===original);
 await js('document.querySelector(".kb-mode-tabs button:last-child").click()');await waitFor('!!document.querySelector(".ProseMirror[contenteditable=true]")');
 await js('(()=>{const e=document.querySelector(".ProseMirror");e.focus();const r=document.createRange();r.selectNodeContents(e);r.collapse(false);getSelection().removeAllRanges();getSelection().addRange(r);window.__editorNode=e})()');await send('Input.insertText',{text:'CR111草稿保留'});await wait(150);
 const selection=await js('(()=>{const s=getSelection();return {offset:s.anchorOffset,text:s.anchorNode?.textContent}})()');
 await js('document.querySelector(".kw-scroll").scrollTop=200');await wait(100);await shot('12-editor-scroll-active');await wait(850);check('编辑滚动显隐保留DOM和光标',await js('document.querySelector(".ProseMirror")===window.__editorNode&&getSelection().anchorOffset==='+selection.offset+'&&getSelection().anchorNode?.textContent==='+JSON.stringify(selection.text)));await shot('13-editor-scroll-stopped');
 await activity('manage');await activity('outline');check('切管理保留编辑草稿',await js('document.querySelector(".ProseMirror")===window.__editorNode&&document.querySelector(".ProseMirror").textContent.includes("CR111草稿保留")'));
 await js('document.querySelector(".kb-mode-tabs button:first-child").click()');await wait(500);check('原件仅含用户输入无引用卡',readFileSync(join(root,'产品计划.md'),'utf8').includes('CR111草稿保留')&&!readFileSync(join(root,'产品计划.md'),'utf8').includes('哪些文档引用了这篇内容'));
 await activity('manage');check('管理只保留四项',await js('Array.from(document.querySelectorAll(".kw-manage-nav button"),b=>b.textContent.trim()).join("|")==="知识图谱|知识库更新|AI 授权|回收站"'));
 await tool('AI 授权');check('授权表单直接展示',await waitFor('!!document.querySelector(".kb-grant-box")&&!Array.from(document.querySelectorAll(".kw-tool-content button")).some(b=>b.textContent.trim()==="管理授权")'));await shot('04-direct-grants');
 await activity('outline');check('目录底部没有设置入口',await js('!document.querySelector(".wiki-page-footer").textContent.includes("设置")'));
 await file('产品计划.md');await js('document.querySelector(".kw-scroll").scrollTop=0');await wait(850);const width=await js('document.querySelector(".kw-scroll").clientWidth');await shot('05-scroll-idle');
 check('正文初始滚动条隐藏',await js('!document.querySelector(".kw-scroll").classList.contains("scrollbar-active")'));
 await js('document.querySelector(".kw-scroll").scrollTop=200');await wait(80);check('实际滚动显示',await js('document.querySelector(".kw-scroll").classList.contains("scrollbar-active")'));await shot('06-scroll-active');
 await js('document.querySelector(".kw-scroll").scrollTop=420');await wait(400);check('连续滚动保持显示',await js('document.querySelector(".kw-scroll").classList.contains("scrollbar-active")'));await wait(500);await shot('07-scroll-stopped');
 check('停止后隐藏且正文宽度不变',await js('!document.querySelector(".kw-scroll").classList.contains("scrollbar-active")&&document.querySelector(".kw-scroll").clientWidth==='+width));
 await file('长目录.md');await waitFor('!!document.querySelector(".kp-toc-viewport")');await js('document.querySelector(".kp-toc-viewport").scrollTop=0');await wait(850);await shot('09-nested-idle');
 await js('document.querySelector(".kp-toc-viewport").scrollTop=200');await wait(80);check('长目录嵌套滚动隔离',await js('document.querySelector(".kp-toc-viewport").classList.contains("scrollbar-active")&&!document.querySelector(".kw-sidebar-scroll").classList.contains("scrollbar-active")&&!document.querySelector(".kw-scroll").classList.contains("scrollbar-active")'));await shot('10-nested-active');await wait(850);check('长目录停止隐藏',await js('!document.querySelector(".kp-toc-viewport").classList.contains("scrollbar-active")'));await shot('11-nested-stopped');
 await file('产品计划.md');await js('document.querySelector("button[aria-label=文档更多]").click()');check('文档更多无文件信息',await js('!document.querySelector(".kw-document-menu-pop").textContent.includes("文件信息")'));await js('document.querySelector("button[aria-label=文档更多]").click()');
 await send('Emulation.setDeviceMetricsOverride',{width:390,height:844,deviceScaleFactor:1,mobile:false});await wait(250);await shot('08-narrow');check('窄屏无全局横向溢出',await js('document.documentElement.scrollWidth<=document.documentElement.clientWidth'));
 check('零JS异常',errors.length===0,errors);
} catch(error){checks.push({name:'执行异常',ok:false,detail:String(error.stack||error)});console.error(error);} finally {save();ws?.close();proc.kill();}
if(checks.some(c=>!c.ok))process.exitCode=1;
