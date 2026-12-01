// BUG-024 同条件设计/正式组件隔离验证：合成夹具，无真实 IPC、模型、密钥或磁盘业务操作。
import {mkdtemp,mkdir,readFile,writeFile} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import {join,resolve} from 'node:path';
import {pathToFileURL} from 'node:url';
import {spawn} from 'node:child_process';
import {setTimeout as delay} from 'node:timers/promises';
const mode=process.argv.includes('--software')?'software':'design';
const OUT=resolve(`docs/Test/screenshots/bug024-${mode}-full`);await mkdir(OUT,{recursive:true});
const profile=await mkdtemp(join(tmpdir(),'bug024-'+mode+'-'));
const chrome=spawn('C:/Program Files/Google/Chrome/Application/chrome.exe',['--headless=new','--disable-gpu','--no-first-run','--remote-debugging-port=0',`--user-data-dir=${profile}`,'about:blank'],{stdio:'ignore',windowsHide:true});
let socket,seq=0;const pending=new Map();const result={mode,checks:[],screenshots:[],errors:[],environment:{viewport:'1440x900',scope:'合成夹具，正式组件使用 mock IPC'}};
try{
 let port;for(let i=0;i<100&&!port;i++){try{port=Number((await readFile(join(profile,'DevToolsActivePort'),'utf8')).split('\n')[0]);}catch{await delay(100);}}
 const pages=await(await fetch(`http://127.0.0.1:${port}/json/list`)).json();socket=new WebSocket(pages.find(p=>p.type==='page').webSocketDebuggerUrl);
 socket.addEventListener('message',({data})=>{const m=JSON.parse(data);if(m.id){pending.get(m.id)?.(m);pending.delete(m.id);}if(m.method==='Runtime.exceptionThrown')result.errors.push(m.params.exceptionDetails.exception?.description||m.params.exceptionDetails.text);});
 await new Promise((r,j)=>{socket.addEventListener('open',r,{once:true});socket.addEventListener('error',j,{once:true});});
 const cdp=(method,params={})=>new Promise((r,j)=>{const id=++seq;const t=setTimeout(()=>j(Error(method+' timeout')),20000);pending.set(id,m=>{clearTimeout(t);m.error?j(Error(JSON.stringify(m.error))):r(m.result)});socket.send(JSON.stringify({id,method,params}));});
 const js=async expression=>{const r=await cdp('Runtime.evaluate',{expression,awaitPromise:true,returnByValue:true});if(r.exceptionDetails)throw Error(r.exceptionDetails.exception?.description||r.exceptionDetails.text);return r.result.value;};
 const check=(name,pass,detail)=>{result.checks.push({name,pass,detail});console.log(`${pass?'PASS':'FAIL'} ${name}`);if(!pass)throw Error(name+': '+JSON.stringify(detail));};
 const shot=async name=>{const r=await cdp('Page.captureScreenshot',{format:'png',captureBeyondViewport:false});await writeFile(join(OUT,name+'.png'),Buffer.from(r.data,'base64'));result.screenshots.push(name+'.png');};
 await cdp('Page.enable');await cdp('Runtime.enable');await cdp('Emulation.setDeviceMetricsOverride',{width:1440,height:900,deviceScaleFactor:1,mobile:false});
 await cdp('Page.navigate',{url:mode==='design'?pathToFileURL(resolve('docs/UI/仿真原型UI.html')).href+'?design=chat-continuity':'http://localhost:5199/docs/tmp/bug024-harness.html?preview=design'});await delay(3500);if(mode==='software'){await js(`document.querySelector('[title="发送"]')?.classList.add('send');`);}
 await shot('initial');
 for(const scene of ['stopped','recovered','unavailable']){
  await js(`document.querySelector('[data-scene="${scene}"]').click()`);await delay(mode==='software'?1000:200);if(mode==='software'){await js(`(()=>{const t=document.querySelector('.chat-ta');if('${scene}'==='unavailable'){Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype,'value').set.call(t,'继续整理用户故事');t.dispatchEvent(new Event('input',{bubbles:true}));}document.querySelector('button[title="发送"]')?.classList.add('send');})()`);await delay(150);}
  check(scene+' 无绑定横幅/标签/确认',await js(`!document.querySelector('.chat-block-banner,.chat-binding-pill,[aria-label="绑定阻塞横幅"]')&&!document.querySelector('[role=dialog]')`));
  check(scene+' 输入可编辑',await js(`!document.querySelector('.chat-ta').disabled`));
  if(scene==='unavailable'){await js(`(document.querySelector('.send')||document.querySelector('[aria-label="发送"]')).click()`);await delay(300);if(mode==='software')check('后端拒绝仅显示简洁错误',await js(`document.body.innerText.includes('暂时无法继续此会话，草稿已保留')&&!document.body.innerText.includes('BINDING_FRESH_REQUIRED')`));check('失败保留草稿',await js(`document.querySelector('.chat-ta').value==='继续整理用户故事'`));}
  await shot(scene+'-light');
 }
 await js(`document.documentElement.dataset.theme='dark'`);await shot('dark');await js(`document.documentElement.dataset.theme='light';document.querySelector('[data-scene="stopped"]').click();document.querySelector('#long').click()`);await delay(900);
 const metrics=()=>js(`(()=>{const e=document.querySelector('.chat-msgs'),t=document.querySelector('.chat-ta');return {top:e.scrollTop,overflow:e.scrollHeight>e.clientHeight,active:e.classList.contains('scrollbar-active'),color:getComputedStyle(e).scrollbarColor,width:e.getBoundingClientRect().width,draft:t.value,selection:t.selectionStart,same:t===window.__input,parentActive:e.parentElement.classList.contains('scrollbar-active')}})()`);
 await js(`(()=>{const t=document.querySelector('.chat-ta');Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype,'value').set.call(t,'保留草稿和选区');t.dispatchEvent(new Event('input',{bubbles:true}));t.focus();t.setSelectionRange(1,3);window.__input=t})()`);await delay(150);
 const start=await metrics();check('静止隐藏且有溢出',start.overflow&&!start.active,start);await shot('scroll-idle');
 const box=await js(`(()=>{const r=document.querySelector('.chat-msgs').getBoundingClientRect();return{x:r.x+r.width/2,y:r.y+r.height/2}})()`);
 await cdp('Input.dispatchMouseEvent',{type:'mouseMoved',...box});await delay(160);check('悬停不唤醒',!(await metrics()).active);
 await cdp('Input.dispatchMouseEvent',{type:'mouseWheel',...box,deltaX:0,deltaY:110});await delay(100);let m=await metrics();check('滚动显示且嵌套隔离',m.top>0&&m.active&&!m.parentActive,m);await shot('scroll-active');
 await delay(350);await cdp('Input.dispatchMouseEvent',{type:'mouseWheel',...box,deltaX:0,deltaY:110});await delay(350);check('连续滚动显示',(await metrics()).active);await shot('scroll-continuous');await delay(900);m=await metrics();check('停止隐藏宽度草稿选区保持',!m.active&&m.width===start.width&&m.draft===start.draft&&m.selection===1&&m.same,m);await shot('scroll-stopped');
 await cdp('Emulation.setDeviceMetricsOverride',{width:390,height:844,deviceScaleFactor:1,mobile:false});await delay(100);await shot('narrow');check('窄屏无横向溢出',await js('document.documentElement.scrollWidth<=innerWidth+1'));
}catch(e){try{result.page=await js('({text:document.body.innerText.slice(0,2500),url:location.href})')}catch{}result.errors.push(String(e.stack||e));}finally{socket?.close();chrome.kill();await writeFile(join(OUT,'results.json'),JSON.stringify(result,null,2)+'\n');console.log(JSON.stringify({mode,passed:result.checks.filter(c=>c.pass).length,total:result.checks.length,errors:result.errors}));if(result.errors.length||result.checks.some(c=>!c.pass))process.exitCode=1;}
