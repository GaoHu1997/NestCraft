// Run the compiled app under a separate exe directory, APPDATA and LOCALAPPDATA.
// Only synthetic knowledge created here is read or written. No legacy smoke suites.
import {spawn} from 'node:child_process';
import {mkdtempSync,mkdirSync,copyFileSync,writeFileSync,readFileSync} from 'node:fs';
import {join,resolve} from 'node:path';import {tmpdir} from 'node:os';
const base=mkdtempSync(resolve('docs/tmp/nestcraft-story119-native-'));
mkdirSync(join(base,'roaming'));mkdirSync(join(base,'local'));mkdirSync(join(base,'temp'));mkdirSync(resolve('docs/Test/screenshots/story119'),{recursive:true});
const exe=join(base,'agent-workbench.exe');copyFileSync(resolve('src-tauri/target/debug/agent-workbench.exe'),exe);
const proc=spawn(exe,[],{cwd:base,windowsHide:true,stdio:'ignore',env:{...process.env,TEMP:join(base,'temp'),TMP:join(base,'temp'),APPDATA:join(base,'roaming'),LOCALAPPDATA:join(base,'local'),WEBVIEW2_USER_DATA_FOLDER:join(base,'webview2'),TAURI_SMOKE:'1',WEBVIEW2_ADDITIONAL_BROWSER_ARGUMENTS:'--remote-debugging-port=9520 --remote-allow-origins=*'}});
const wait=ms=>new Promise(r=>setTimeout(r,ms));let ws;
for(let i=0;i<120;i++){try{const pages=await(await fetch('http://127.0.0.1:9520/json/list')).json();ws=new WebSocket(pages.find(p=>p.type==='page').webSocketDebuggerUrl);break}catch{}await wait(250)}
if(!ws){proc.kill();throw new Error('Native webview unavailable '+base)}
await new Promise(r=>ws.addEventListener('open',r,{once:true}));let serial=0;const pending=new Map(),checks=[],errors=[];
ws.onmessage=e=>{const m=JSON.parse(e.data);if(m.id){pending.get(m.id)?.(m);pending.delete(m.id)}if(m.method==='Runtime.exceptionThrown')errors.push(m.params.exceptionDetails.exception?.description||m.params.exceptionDetails.text)};
const send=(method,params={})=>new Promise((res,rej)=>{const id=++serial;const timeout=setTimeout(()=>{pending.delete(id);rej(new Error('CDP timed out '+method))},15000);pending.set(id,m=>{clearTimeout(timeout);m.error?rej(new Error(m.error.message)):res(m.result)});ws.send(JSON.stringify({id,method,params}))});
const js=async expression=>{const r=await send('Runtime.evaluate',{expression,awaitPromise:true,returnByValue:true});if(r.exceptionDetails)throw new Error(r.exceptionDetails.exception?.description||'JS exception');return r.result.value};
const check=(name,ok,detail)=>{checks.push({name,ok:!!ok,detail});console.log(ok?'PASS':'FAIL',name,detail??'')};
const click=async text=>js(`(()=>{const b=[...document.querySelectorAll('button,a,.nav-item')].find(e=>e.textContent.trim()===${JSON.stringify(text)});if(!b)return false;b.click();return true})()`);
const shot=async name=>{try{const r=await send('Page.captureScreenshot',{format:'png'});writeFileSync(resolve('docs/Test/screenshots/story119/'+name+'.png'),Buffer.from(r.data,'base64'));return true}catch(e){return String(e)}};
try{
  await send('Runtime.enable');await send('Page.enable');await wait(2000);
  check('isolated app IPC',await js(`!!window.__TAURI_INTERNALS__&&!window.__DESIGN_PREVIEW__`));
  const libId=await js(`window.__TAURI_INTERNALS__.invoke('kb_create_library',{name:'绘图验证库'})`);
  await send('Page.reload');await wait(2000);
  await js(`window.testLibraryId=${JSON.stringify(libId)};window.storyInvoke=(cmd,args={})=>window.__TAURI_INTERNALS__.invoke(cmd,args)`);
  check('real managed library',await js(`storyInvoke('kb_list').then(l=>l.some(x=>x.id===testLibraryId&&x.sourceKind==='managed-directory'))`));
  check('click knowledge navigation',await js(`(()=>{const el=[...document.querySelectorAll('.nav-item')].find(e=>e.textContent.includes('知识库'));if(!el)return false;el.click();return true})()`));await wait(1500);
  check('open managed library',await click('进入'));await wait(1500);
  check('Reader loaded',await js(`!!document.querySelector('.kb-reader')`),await js(`document.body.innerText.slice(0,1800)`));
  await js(`document.querySelector('.zy-folder-bar button[aria-label="新建"]').click()`);
  check('unified new drawing entry',await click('新建绘图'));await wait(150);check('type chooser',await js(`document.body.textContent.includes('脑图 · 层级分支')&&document.body.textContent.includes('流程图 · 节点与连线')`));
  await click('脑图 · 层级分支');await wait(100);
  await js(`(()=>{const el=document.querySelector('.modal input');Object.getOwnPropertyDescriptor(HTMLInputElement.prototype,'value').set.call(el,'中文方案');el.dispatchEvent(new Event('input',{bubbles:true}))})()`);
  await click('确定');await wait(2500);
  check('new mind mounted',await js(`!!document.querySelector('.kd-canvas svg')`));
  check('new mind file on disk',await js(`storyInvoke('kb_list_children',{libraryId:testLibraryId,parentId:'',limit:100,requestId:crypto.randomUUID()}).then(x=>{window.mindEntry=x.items.find(e=>e.relativeUri.endsWith('.mind.json'));return !!mindEntry})`));
  await js(`document.querySelector('.kb-mode-tabs button:last-child')?.click()`);await wait(300);
  await click('＋ 添加节点');await wait(600);check('Reader dirty',await js(`document.querySelector('.kd-status').textContent.includes('未保存')`));
  const savedBefore=await js(`storyInvoke('kb_read_file',{id:testLibraryId,noteId:mindEntry.noteId})`);
  check('edit has not written original',JSON.parse(savedBefore.text).data.root.children.length===0);
  await click('保存');await wait(800);
  const persisted=await js(`storyInvoke('kb_read_file',{id:testLibraryId,noteId:mindEntry.noteId})`);
  check('Reader save reached real file',JSON.parse(persisted.text).data.root.children.length===1);
  await js(`window.mindSaved=${JSON.stringify(persisted)}`);
  // Save a second edit after the first (same engine mount, new revision).
  await click('＋ 添加节点');await wait(450);await click('保存');await wait(650);
  check('second save updated revision',await js(`storyInvoke('kb_read_file',{id:testLibraryId,noteId:mindEntry.noteId}).then(x=>{window.latestMind=x;const count=n=>1+n.children.reduce((a,c)=>a+count(c),0);return x.info.hash!==mindSaved.info.hash&&count(JSON.parse(x.text).data.root)===3})`));
  // Deliberately alter the original via real native save to simulate an external writer.
  await click('＋ 添加节点');await wait(350);
  await js(`storyInvoke('kb_save_diagram',{id:testLibraryId,noteId:mindEntry.noteId,relativeUri:mindEntry.relativeUri,expectedHash:latestMind.info.hash,content:latestMind.text.replace('中心主题','外部修改')})`);
  await click('保存');await wait(600);check('conflict shown, draft retained',await js(`document.querySelector('.kd-feedback').textContent.includes('冲突')&&document.querySelector('.kd-status').textContent.includes('未保存')`));
  check('external writer preserved',await js(`storyInvoke('kb_read_file',{id:testLibraryId,noteId:mindEntry.noteId}).then(x=>x.text.includes('外部修改'))`));
  check('native screenshot',await shot('native-conflict')===true);
  const flow=await js(`storyInvoke('kb_create_diagram',{id:testLibraryId,parentRelativeUri:'',name:'发布.flow.json',content:JSON.stringify({version:1,kind:'flow',data:{nodes:[{id:'start',type:'ellipse',x:150,y:140,text:'开始'}],edges:[]}})})`);
  await js(`window.flowEntry=${JSON.stringify(flow)}`);
  check('native flow persisted',await js(`storyInvoke('kb_read_file',{id:testLibraryId,noteId:flowEntry.noteId}).then(x=>JSON.parse(x.text).kind==='flow')`));
  check('no duplicate overwrite',await js(`storyInvoke('kb_create_diagram',{id:testLibraryId,parentRelativeUri:'',name:'发布.flow.json',content:flowEntry.content}).then(()=>false,()=>true)`));
  // Refresh metadata while a dirty mind map remains mounted, then switch files.
  await click('刷新目录');await wait(1600);check('flow tree selection',await js(`(()=>{const e=[...document.querySelectorAll('.kp-tree-label')].find(e=>e.textContent.trim()==='发布.flow.json');e?.click();return !!e})()`));await wait(1000);
  await js(`document.querySelector('.kb-mode-tabs button:last-child')?.click()`);await wait(300);
  check('flow editor from tree',await js(`document.querySelector('.kb-head-name')?.textContent.includes('发布.flow.json')`));
  check('flow initial baseline clean',await js(`document.querySelector('.kd-status').textContent.includes('与原件一致')`));
  await click('＋ 添加节点');await wait(400);await click('保存');await wait(500);
  check('flow UI save on disk',await js(`storyInvoke('kb_read_file',{id:testLibraryId,noteId:flowEntry.noteId}).then(x=>JSON.parse(x.text).data.nodes.length===2)`));
  await js(`[...document.querySelectorAll('.kp-tree-label')].find(e=>e.textContent.trim()==='中文方案.mind.json')?.click()`);await wait(500);
  await js(`document.querySelector('.kb-mode-tabs button:last-child')?.click()`);await wait(300);
  check('dirty mind survived switching',await js(`document.querySelector('.kd-foot').textContent.includes('4 个节点')&&document.querySelector('.kd-status').textContent.includes('未保存')`));
  // Close/reload in-process app and verify the committed flow graph reads from disk.
  await send('Page.reload');await wait(2000);
  await js(`window.storyInvoke=(cmd,args)=>window.__TAURI_INTERNALS__.invoke(cmd,args);window.testLibraryId=${JSON.stringify(libId)};window.flowNoteId=${JSON.stringify(flow.noteId)}`);
  check('native reopen from disk',await js(`storyInvoke('kb_read_file',{id:testLibraryId,noteId:flowNoteId}).then(x=>JSON.parse(x.text).data.nodes.length===2)`));
  check('native runtime exceptions',errors.length===0,errors);
}catch(e){check('native suite exception',false,String(e));await shot('native-failure')}
finally{writeFileSync(resolve('docs/Test/story119-native.json'),JSON.stringify({fixtureRoot:base,checks,errors},null,2));ws.close();proc.kill()}
if(checks.some(c=>!c.ok))process.exitCode=1;
