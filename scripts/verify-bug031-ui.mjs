// BUG-031：本地Chrome隔离验证；不连接模型、CLI或用户数据。
import {spawn} from 'node:child_process';
import {mkdtemp,mkdir,readFile,writeFile} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import {join,resolve} from 'node:path';
import {setTimeout as pause} from 'node:timers/promises';
const out=resolve('docs/Test/bug031-ui');await mkdir(out,{recursive:true});
const profile=await mkdtemp(join(tmpdir(),'bug031-chrome-'));
const chrome=spawn('C:/Program Files/Google/Chrome/Application/chrome.exe',['--headless=new','--no-first-run','--disable-gpu','--remote-debugging-port=0',`--user-data-dir=${profile}`,'about:blank'],{stdio:'ignore',windowsHide:true});
const checks=[],exceptions=[];let ws,seq=0;const pending=new Map();
try{
 let port;for(let i=0;i<150&&!port;i++){try{port=Number((await readFile(join(profile,'DevToolsActivePort'),'utf8')).split('\n')[0]);}catch{await pause(100);}}
 if(!port)throw Error('Chrome调试端口未就绪');
 const pages=await(await fetch(`http://127.0.0.1:${port}/json/list`)).json();
 ws=new WebSocket(pages.find(x=>x.type==='page').webSocketDebuggerUrl);
 ws.addEventListener('message',({data})=>{const m=JSON.parse(data);if(m.id){pending.get(m.id)?.(m);pending.delete(m.id);}if(m.method==='Runtime.exceptionThrown')exceptions.push(m.params.exceptionDetails.text);});
 await new Promise((r,j)=>{ws.addEventListener('open',r,{once:true});ws.addEventListener('error',j,{once:true});});
 const cdp=(method,params={})=>new Promise((r,j)=>{const id=++seq;const t=setTimeout(()=>j(Error(method+'超时')),25000);pending.set(id,m=>{clearTimeout(t);m.error?j(Error(JSON.stringify(m.error))):r(m.result)});ws.send(JSON.stringify({id,method,params}));});
 const js=async expression=>{const v=await cdp('Runtime.evaluate',{expression,returnByValue:true,awaitPromise:true});if(v.exceptionDetails)throw Error(v.exceptionDetails.text);return v.result.value;};
 const shot=async name=>{const s=await cdp('Page.captureScreenshot',{format:'png'});await writeFile(join(out,name+'.png'),Buffer.from(s.data,'base64'));};
 const check=(name,passed,evidence)=>{checks.push({name,passed,evidence});console.log(`${passed?'通过':'失败'} ${name}`);};
 await cdp('Runtime.enable');await cdp('Page.enable');
 for(const theme of ['light','dark'])for(const width of [1440,390]){
  await cdp('Emulation.setDeviceMetricsOverride',{width,height:900,deviceScaleFactor:1,mobile:false});
  const design=`http://127.0.0.1:5231/docs/UI/workbench-v4/bug031-subagent-summary.html`;
  await cdp('Page.navigate',{url:design});await pause(900);
  await js(`document.documentElement.dataset.theme=${JSON.stringify(theme)}`);
  check(`设计${theme}/${width}直接回报`,await js(`document.querySelector('#summary').textContent.includes('无生图工具')`));
  await shot(`design-${theme}-${width}`);
  await cdp('Page.navigate',{url:`http://127.0.0.1:5231/bug031-harness.html?theme=${theme}&w=${width===390?358:780}`});
  let ready=false;for(let i=0;i<100&&!ready;i++){ready=await js(`[...document.querySelectorAll('.chat-md')].some(x=>x.textContent.includes('子智能体执行回报'))`).catch(()=>false);if(!ready)await pause(200);}
  if(!ready)throw Error('真实消息组件未就绪');
  const visible=await js(`(()=>{const host=[...document.querySelectorAll('.chat-md')].find(x=>x.textContent.includes('子智能体执行回报'));return {exists:!!host,insideProcess:!!host?.closest('.chat-turn-process'),text:host?.textContent,overflow:document.documentElement.scrollWidth>innerWidth}})()`);
  check(`软件${theme}/${width}回报在折叠过程外`,visible.exists&&!visible.insideProcess,visible);
  check(`软件${theme}/${width}保留真实失败`,await js(`document.body.innerText.includes('模型未返回正文')`));
  check(`软件${theme}/${width}无整页横溢`,!visible.overflow);
  await shot(`software-${theme}-${width}`);
 }
 await cdp('Page.navigate',{url:'http://127.0.0.1:5231/bug031-harness.html?success=1&theme=light&w=780'});await pause(1200);
 check('正常答复与宿主回报均在过程外',await js(`(()=>{const a=[...document.querySelectorAll('.chat-md')];return a.some(x=>x.textContent.includes('已派发三个子任务')&&!x.closest('.chat-turn-process'))&&a.some(x=>x.textContent.includes('子智能体执行回报')&&!x.closest('.chat-turn-process'))})()`));
 await shot('software-success');
 await cdp('Page.navigate',{url:'http://127.0.0.1:5231/bug031-harness.html?long=1&theme=dark&w=358'});await pause(1200);
 await js(`(()=>{const t=document.querySelector('textarea');t.focus();t.setSelectionRange(2,5)})()`);
 const draft=await js(`(()=>{const t=document.querySelector('textarea');return [t.value,t.selectionStart,t.selectionEnd]})()`);
 check('初始滚动条隐藏',await js(`!document.querySelector('.chat-msgs').classList.contains('scrollbar-active')`));
 await js(`document.querySelector('.chat-msgs').scrollTop=100`);await pause(100);await shot('scroll-active');
 check('实际滚动显示',await js(`document.querySelector('.chat-msgs').classList.contains('scrollbar-active')`));
 await js(`document.querySelector('.chat-msgs').scrollTop=200`);await pause(350);
 check('连续滚动保持',await js(`document.querySelector('.chat-msgs').classList.contains('scrollbar-active')`));
 await pause(800);await shot('scroll-stopped');
 check('停止后隐藏',await js(`!document.querySelector('.chat-msgs').classList.contains('scrollbar-active')`));
 const after=await js(`(()=>{const t=document.querySelector('textarea');return [t.value,t.selectionStart,t.selectionEnd]})()`);
 check('草稿和选区保持',JSON.stringify(draft)===JSON.stringify(after),{draft,after});
 check('无页面JS异常',exceptions.length===0,exceptions);
 await cdp('Page.reload');await pause(1200);
 check('持久消息投影重新载入仍可见',await js(`[...document.querySelectorAll('.chat-md')].some(x=>x.textContent.includes('子智能体执行回报')&&!x.closest('.chat-turn-process'))`));
}catch(error){checks.push({name:'验证执行',passed:false,evidence:String(error)});console.error(error);}finally{
 await writeFile(join(out,'results.json'),JSON.stringify({date:new Date().toISOString(),scope:'真实React消息组件、合成数据；Chrome无隐藏滚动条参数',checks,exceptions},null,2));
 ws?.close();chrome.kill();
}
if(checks.some(x=>!x.passed))process.exitCode=1;
