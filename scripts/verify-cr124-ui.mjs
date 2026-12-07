// 同条件设计／正式组件验证，原生滚轮与截图序列；不注入隐藏滚动条样式。
import {mkdtemp,mkdir,readFile,writeFile} from 'node:fs/promises';
import {tmpdir} from 'node:os';import {join,resolve} from 'node:path';
import {pathToFileURL} from 'node:url';import {spawn} from 'node:child_process';
import {setTimeout as delay} from 'node:timers/promises';
const mode=process.argv.includes('--design')?'design':'software',dark=process.argv.includes('--dark'),out=resolve(`docs/Test/cr124-${mode}-verified${dark?'-dark':''}`);
await mkdir(out,{recursive:true});const profile=await mkdtemp(join(tmpdir(),'cr124-ui-'));
const chrome=spawn('C:/Program Files/Google/Chrome/Application/chrome.exe',['--headless=new','--disable-gpu','--no-first-run','--remote-debugging-port=0',`--user-data-dir=${profile}`,'about:blank'],{stdio:'ignore',windowsHide:true});
let ws,seq=0,js;const pending=new Map(),result={mode,checks:[],screenshots:[],errors:[]};
try{
 let port;for(let i=0;i<100&&!port;i++){try{port=Number((await readFile(join(profile,'DevToolsActivePort'),'utf8')).split('\n')[0]);}catch{await delay(100);}}
 const pages=await(await fetch(`http://127.0.0.1:${port}/json/list`)).json();ws=new WebSocket(pages.find(p=>p.type==='page').webSocketDebuggerUrl);
 ws.addEventListener('message',({data})=>{const m=JSON.parse(data);if(m.id){pending.get(m.id)?.(m);pending.delete(m.id);}if(m.method==='Runtime.exceptionThrown')result.errors.push(m.params.exceptionDetails.exception?.description||m.params.exceptionDetails.text)});
 await new Promise((r,j)=>{ws.addEventListener('open',r,{once:true});ws.addEventListener('error',j,{once:true})});
 const cdp=(method,params={})=>new Promise((r,j)=>{const id=++seq,t=setTimeout(()=>j(Error(method+' timeout')),20000);pending.set(id,m=>{clearTimeout(t);m.error?j(Error(JSON.stringify(m.error))):r(m.result)});ws.send(JSON.stringify({id,method,params}))});
 js=async expression=>{const r=await cdp('Runtime.evaluate',{expression,awaitPromise:true,returnByValue:true});if(r.exceptionDetails)throw Error(r.exceptionDetails.exception?.description||r.exceptionDetails.text);return r.result.value};
 const check=(name,pass,detail)=>{result.checks.push({name,pass,detail});console.log(pass?'PASS':'FAIL',name);if(!pass)throw Error(name+': '+JSON.stringify(detail))};
 const shot=async name=>{await writeFile(join(out,name+'.png'),Buffer.from((await cdp('Page.captureScreenshot',{format:'png',captureBeyondViewport:false})).data,'base64'));result.screenshots.push(name+'.png')};
 const click=async selector=>{await js(`document.querySelector(${JSON.stringify(selector)}).click()`);await delay(250)};
 const text=async value=>{await js(`(()=>{const t=document.querySelector('.chat-ta');Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype,'value').set.call(t,${JSON.stringify(value)});t.dispatchEvent(new Event('input',{bubbles:true}));t.focus();t.setSelectionRange(1,3);window.__input=t})()`);await delay(100)};
 await cdp('Page.enable');await cdp('Runtime.enable');await cdp('Emulation.setDeviceMetricsOverride',{width:1440,height:900,deviceScaleFactor:1,mobile:false});
 await cdp('Page.navigate',{url:mode==='design'?pathToFileURL(resolve('docs/UI/仿真原型UI.html')).href+'?design=chat-history':'http://127.0.0.1:5199/docs/tmp/cr124-harness.html?preview=design'});await delay(3000);
 if(mode==='software'){
  for(let i=0;i<150&&!await js(`Boolean(window.__cr124?.controller())`);i++)await delay(200);
  await js(`window.__cr124.controller().openSession(window.__cr124.state().sessions[0])`);
 }await delay(500);
 await text('保留草稿和选区');
 if(mode==='software')await js(`window.__cr124.seedExtras()`);await delay(100);
 for(let i=0;i<4;i++)await click('[aria-label="新会话"]');
 check('多次新建仍为一个草稿',await js(mode==='design'?`document.querySelectorAll('.history-row').length===1`:`window.__cr124.state().sessions.length===1&&window.__cr124.controller().total===1`));
 check('草稿节点与选区保持',await js(`document.querySelector('.chat-ta')===window.__input&&window.__input.value==='保留草稿和选区'&&window.__input.selectionStart===1`));
 check('CLI 选择保持',await js(mode==='design'?`document.querySelector('.runtime-select').value==='codex'`:`window.__cr124.state().sessions[0].runner==='cli'&&window.__cr124.state().sessions[0].cliId==='codex'`));await shot('draft-light');
 if(mode==='software')check('复用保留引用与附件',await js(`Boolean(document.querySelector('[aria-label="移除引用 README.md"]'))&&Boolean(document.querySelector('img[alt="合成图片.png"]'))`));
 if(mode==='software'){
  await js(`window.__cr124.setUnsaved(true)`);await click('button[title="发送"]');await delay(1500);
  await js(`document.querySelectorAll('.chat-turn-process,.chat-tool-detail').forEach(e=>e.open=true)`);
  check('持久化失败输出仍显示',await js(`document.body.innerText.includes('已产生但尚未保存的输出')`));
  await click('[aria-label="新会话"]');
  check('首发后允许另一个草稿',await js(`window.__cr124.state().sessions.length===2`));
  await js(`window.__cr124.controller().openSession(window.__cr124.state().sessions.find(s=>s.messageCount===0&&s.id!==window.__cr124.state().currentId)||window.__cr124.state().sessions[1])`);await delay(400);
  await js(`document.querySelectorAll('.chat-turn-process,.chat-tool-detail').forEach(e=>e.open=true)`);
  check('切换后不以空快照覆盖未保存输出',await js(`document.body.innerText.includes('已产生但尚未保存的输出')`));
  await js(`window.__cr124.setUnsaved(false)`);await text('下一轮');await click('button[title="发送"]');await delay(900);
  await js(`window.__cr124.controller().openSession(window.__cr124.state().sessions[1])`);await delay(300);
  check('后续轮结束仍保留此前未保存输出',await js(`(document.body.textContent.match(/已产生但尚未保存的输出/g)||[]).length===2`));
 }
 await click('[data-scene="failure"]');if(mode==='software')await js(`window.__cr124.controller().openSession(window.__cr124.state().sessions[0])`);await delay(500);
 if(mode==='software')await js(`document.querySelectorAll('.chat-turn-process,.chat-tool-detail').forEach(e=>e.open=true)`);
 for(const label of ['我先读取技能说明。','已取得技能说明，正在整理结果。','模型服务拒绝了本次请求'])check('失败历史包含 '+label,await js(`document.body.innerText.includes(${JSON.stringify(label)})`));
 await shot('failure-light');await click('#reopen');if(mode==='software')await js(`window.__cr124.controller().openSession(window.__cr124.state().sessions[0])`);await delay(400);
 check('重开保留失败历史',await js(`document.body.textContent.includes('已取得技能说明，正在整理结果。')&&document.body.textContent.includes('模型服务拒绝')`));
 if(mode==='software'){
  await text('加载失败保留草稿');await js(`window.__cr124.setUnavailable(true);window.__cr124.controller().openSession(window.__cr124.state().sessions[0])`);await delay(400);
  check('历史读取失败保持草稿',await js(`document.querySelector('.chat-ta').value==='加载失败保留草稿'`));await js(`window.__cr124.setUnavailable(false)`);
 }
 await js(`document.documentElement.dataset.theme='dark'`);await shot('failure-dark');
 await js(`document.documentElement.dataset.theme='${dark?'dark':'light'}'`);await click('[data-scene="long"]');if(mode==='software')await js(`window.__cr124.controller().openSession(window.__cr124.state().sessions[0])`);await delay(1000);
 if(mode==='software')await js(`document.querySelectorAll('.chat-turn-process').forEach(e=>e.open=true)`);
 await text(Array.from({length:18},(_,i)=>`草稿第${i+1}行保留`).join('\n'));
 const scroll=async(selector,name)=>{
  await js(`(()=>{const e=document.querySelector(${JSON.stringify(selector)});e.scrollTop=0})()`);await delay(800);
  const metrics=()=>js(`(()=>{const e=document.querySelector(${JSON.stringify(selector)}),t=document.querySelector('.chat-ta'),r=e.getBoundingClientRect();return {top:e.scrollTop,overflow:e.scrollHeight>e.clientHeight,active:e.classList.contains('scrollbar-active'),width:r.width,x:r.right-12,y:r.top+Math.min(r.height/2,80),draft:t.value,selection:t.selectionStart,same:t===window.__input,parentActive:e.parentElement.classList.contains('scrollbar-active')}})()`);
  const initial=await metrics();check(name+' 有滚动且静止隐藏',initial.overflow&&!initial.active,initial);await shot(name+'-idle');
  await cdp('Input.dispatchMouseEvent',{type:'mouseMoved',x:initial.x,y:initial.y});await delay(100);check(name+' 悬停隐藏',!(await metrics()).active);
  await cdp('Input.dispatchMouseEvent',{type:'mouseWheel',x:initial.x,y:initial.y,deltaX:0,deltaY:85});await delay(100);
  let m=await metrics();check(name+' 实际滚动显示并隔离父容器',m.top>0&&m.active&&!m.parentActive,m);await shot(name+'-active');
  await delay(200);await cdp('Input.dispatchMouseEvent',{type:'mouseWheel',x:initial.x,y:initial.y,deltaX:0,deltaY:-35});await delay(200);check(name+' 连续滚动显示',(await metrics()).active);await shot(name+'-continuous');await delay(850);
  m=await metrics();check(name+' 停止隐藏且宽度草稿选区保持',!m.active&&m.width===initial.width&&m.draft===initial.draft&&m.selection===initial.selection&&m.same,m);await shot(name+'-stopped');
 };
 await scroll(mode==='design'?'.messages':'.chat-msgs','messages');
 await scroll(mode==='design'?'.history-list':'.chat-history-list','history');
 await scroll('.chat-ta','textarea');
 // 工具详情使用正式展开按钮；仅展开既有控件，不替换正文或样式。
 if(mode==='software')await js(`document.querySelectorAll('.chat-turn-process,.chat-tool-group,.chat-tool-detail').forEach(e=>e.open=true)`);
 const toolSelector='[data-cr124-long-tool]';
 await js(`(()=>{const list=[...document.querySelectorAll(${JSON.stringify(mode==='design'?'.call-details pre':'.chat-tool-detail pre')})];const e=list.find(e=>e.scrollHeight>e.clientHeight);if(e){e.dataset.cr124LongTool='true';e.scrollIntoView({block:'center'})}})()`);await delay(900);
 const toolExists=await js(`Boolean(document.querySelector(${JSON.stringify(toolSelector)}))`);
 if(toolExists)await scroll(toolSelector,'tool');else result.checks.push({name:'工具详情滚动',pass:false,detail:'选择器未找到，需补查'});
 await cdp('Emulation.setDeviceMetricsOverride',{width:390,height:844,deviceScaleFactor:1,mobile:false});await delay(200);await shot('narrow');check('窄屏无横向溢出',await js(`document.documentElement.scrollWidth<=innerWidth+1`));
}catch(e){result.errors.push(String(e.stack||e));try{result.page=await js(`({text:document.body.innerText.slice(0,4000),url:location.href,tools:[...document.querySelectorAll('[class*="tool"]')].map(e=>({tag:e.tagName,class:e.className})).slice(0,45)})`)}catch{}}
finally{ws?.close();chrome.kill();await writeFile(join(out,'results.json'),JSON.stringify(result,null,2));console.log(JSON.stringify({mode,passed:result.checks.filter(c=>c.pass).length,total:result.checks.length,errors:result.errors}));if(result.errors.length||result.checks.some(c=>!c.pass))process.exitCode=1}
