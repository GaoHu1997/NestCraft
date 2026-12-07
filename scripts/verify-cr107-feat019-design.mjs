import { mkdtemp, mkdir, writeFile, readFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { pathToFileURL } from 'node:url';
import { spawn } from 'node:child_process';
import { setTimeout as delay } from 'node:timers/promises';
const out='docs/Test/screenshots/cr107-feat019-v2';
await mkdir(out,{recursive:true});
const profile=await mkdtemp(join(tmpdir(),'nc-feat019-design-'));
const edge=spawn('C:/Program Files (x86)/Microsoft/Edge/Application/msedge.exe',['--headless=new','--disable-gpu','--no-first-run','--disable-background-networking','--remote-debugging-port=0',`--user-data-dir=${profile}`,'about:blank'],{stdio:'ignore',windowsHide:true});
let ws,seq=0,passed=0; const pending=new Map(),exceptions=[],evidence=[],checks=[];
try {
 let port;for(let i=0;i<80&&!port;i++){try{port=Number((await readFile(join(profile,'DevToolsActivePort'),'utf8')).split('\n')[0]);}catch{await delay(100);}}
 const pages=await(await fetch(`http://127.0.0.1:${port}/json/list`)).json();
 ws=new WebSocket(pages.find(p=>p.type==='page').webSocketDebuggerUrl);
 ws.addEventListener('message',({data})=>{
  const m=JSON.parse(data);if(m.id){pending.get(m.id)?.(m);pending.delete(m.id);}
  if(m.method==='Runtime.exceptionThrown')exceptions.push(m.params.exceptionDetails.exception?.description||m.params.exceptionDetails.text);
 });
 await new Promise((r,j)=>{ws.addEventListener('open',r,{once:true});ws.addEventListener('error',j,{once:true});});
 const cdp=(method,params={})=>new Promise((r,j)=>{const id=++seq,t=setTimeout(()=>j(Error(method+' timeout')),12000);pending.set(id,m=>{clearTimeout(t);m.error?j(Error(JSON.stringify(m.error))):r(m.result)});ws.send(JSON.stringify({id,method,params}));});
 const js=async expression=>{const r=await cdp('Runtime.evaluate',{expression,awaitPromise:true,returnByValue:true});if(r.exceptionDetails)throw Error(r.exceptionDetails.exception?.description||r.exceptionDetails.text);return r.result.value;};
 const wait=async expression=>{for(let i=0;i<90;i++){if(await js(expression))return;await delay(28);}throw Error('timeout '+expression);};
 const test=(value,label)=>{checks.push({label,passed:!!value});if(!value)throw Error(label);passed++;};
 const shot=async name=>{const r=await cdp('Page.captureScreenshot',{format:'png'});await writeFile(join(out,name+'.png'),Buffer.from(r.data,'base64'));};
 const click=id=>js(`document.getElementById(${JSON.stringify(id)}).click()`);
 const select=(id,v)=>js(`(()=>{const e=document.getElementById(${JSON.stringify(id)});e.value=${JSON.stringify(v)};e.dispatchEvent(new Event('change',{bubbles:true}));})()`);
 const detail=()=>js(`document.querySelector('[data-view=detail]').click()`);
 const fixture=async (name,open=true)=>{await select('fixture',name);if(open)await detail();};
 const read=id=>`document.getElementById(${JSON.stringify(id)})`;
 const includes=(id,text)=>js(`${read(id)}.innerText.includes(${JSON.stringify(text)})`);
 const disabled=id=>js(`${read(id)}?.disabled === true`);
 const missing=id=>js(`!${read(id)}`);
 const esc=async()=>{await cdp('Input.dispatchKeyEvent',{type:'rawKeyDown',key:'Escape',code:'Escape',windowsVirtualKeyCode:27});await cdp('Input.dispatchKeyEvent',{type:'keyUp',key:'Escape',code:'Escape',windowsVirtualKeyCode:27});await wait(`!document.getElementById('dialog').open`);};
 const hydrate=async (width,height,theme)=>{
  await cdp('Emulation.setDeviceMetricsOverride',{width,height,deviceScaleFactor:1,mobile:false});
  const direct=pathToFileURL(join(process.cwd(),'docs/UI/task-execution-status/cr107/index.html')).href;
  await cdp('Page.navigate',{url:direct+`?theme=${theme}`});
  await wait(`document.readyState==='complete' && ${read('review')} && document.documentElement.dataset.theme===${JSON.stringify(theme)}`);
 };
 const observe=id=>js(`(()=>{const e=${read(id)},r=e.getBoundingClientRect(),s=getComputedStyle(e),n=e.parentElement;return {id:e.id,x:r.left,y:r.top,w:r.width,h:r.height,scroll:e.scrollTop,max:e.scrollHeight-e.clientHeight,gutter:e.offsetWidth-e.clientWidth,color:s.scrollbarColor,display:s.display,parent:n.scrollTop,focus:document.activeElement?.id,selection:String(getSelection()),body:document.documentElement.scrollWidth>innerWidth};})()`);
 async function scroll(id,name,{edgeX=false,wheel=45,inside=false}={}) {
  const initial=await observe(id);
  test(initial.max>0&&!initial.body&&initial.color.startsWith('rgba(0, 0, 0, 0)'),`${name} starts hidden and has no page horizontal overflow (${JSON.stringify(initial)})`);
  const x=Math.round(initial.x+(edgeX?6:initial.w*.55));const y=Math.round(initial.y+(inside?Math.min(initial.h-8,50):initial.h*.55));
  await cdp('Input.dispatchMouseEvent',{type:'mouseMoved',x,y});await delay(50);
  const hover=await observe(id);test(hover.color===initial.color&&hover.scroll===initial.scroll,`${name} hover/focus does not awaken`);
  await shot(name+'-initial');
  const send=()=>cdp('Input.dispatchMouseEvent',{type:'mouseWheel',deltaX:0,deltaY:Math.sign(wheel)*Math.max(Math.abs(wheel),120),x,y});
  for(let n=0;n<5;n++){await send();await delay(60);if((await observe(id)).scroll>initial.scroll)break;}
  await wait(`${read(id)}.scrollTop>${initial.scroll}`);
  const active=await observe(id);test(active.color!==initial.color,`${name} actual wheel reveals thumb`);await shot(name+'-active');
  await delay(275);await send();await delay(90);
  if((await observe(id)).scroll<=active.scroll)await send();
  await wait(`${read(id)}.scrollTop>${active.scroll}`);await delay(450);
  const continuous=await observe(id);await shot(name+'-continuous');
  test(continuous.color===active.color&&continuous.scroll>active.scroll,`${name} consecutive input resets timer`);
  await delay(390);const idle=await observe(id);await shot(name+'-idle');
  test(initial.color===idle.color&&initial.w===idle.w&&initial.x===idle.x&&initial.gutter===idle.gutter&&continuous.scroll===idle.scroll,`${name} returns hidden without shifting layout`);
  test(initial.parent===idle.parent&&initial.focus===idle.focus&&initial.selection===idle.selection,`${name} isolates parent and retains focus/selection`);
  evidence.push({name,initial,hover,active,continuous,idle});
 }
 await cdp('Runtime.enable');await cdp('Page.enable');
 for(const [width,height] of [[1280,720],[390,844]]) for(const theme of ['light','dark']) {
  const caseName=`${theme}-${width}`;
  await hydrate(width,height,theme);
  await scroll('task-list',`${caseName}-list`,{wheel:45});
  await fixture('exit');await shot(`${caseName}-exit-verifying`);
  await scroll('task-detail',`${caseName}-detail`,{wheel:32});
  await fixture('ready');await click('review');
  await js(`${read('obligations')}.scrollIntoView({block:'center'});${read('obligations')}.focus({preventScroll:true});(()=>{const n=${read('obligations')}.querySelector('strong').firstChild;getSelection().setBaseAndExtent(n,0,n,14);})()`);
  await delay(770);
  await scroll('obligations',`${caseName}-obligations`,{wheel:32,inside:true});
  await js(`${read('dialog-main')}.scrollTop=0;getSelection().removeAllRanges();${read('dialog-title')}.focus({preventScroll:true})`);await delay(760);
  if((await observe('dialog-main')).max>=45)await scroll('dialog-main',`${caseName}-dialog`,{edgeX:true,wheel:20});
  await esc();await wait(`document.activeElement?.id==='review'`);
  test(true,`${caseName} Escape restores preview trigger focus`);
  await click('review');await click('confirm');
  test(await missing('start')&&await missing('authorize'),`${caseName} package confirmation does not freeze or grant`);
  await click('choose');
  test(await disabled('freeze'),`${caseName} chooser requires registered combination`);
  await select('provider','relay');await select('model','model-b');await select('effort','高');await esc();await click('choose');
  const draft=await js(`['provider','model','effort'].map(id=>document.getElementById(id)?.value)`);
  test(JSON.stringify(draft)===JSON.stringify(['relay','model-b','高']),`${caseName} modal cancel and reopen retains native selection draft ${JSON.stringify(draft)}`);
  await shot(`${caseName}-freeze`);await click('freeze');
  test(await includes('task-detail','工程模型 B')&&await includes('task-detail','尚未授权')&&await missing('start'),`${caseName} freeze separate from authorization and execution`);
  await click('authorize');test(await disabled('grant'),`${caseName} explicit checkbox needed`);await shot(`${caseName}-authorize`);
  await click('approval-check');await click('grant');test(await includes('auth-fact','有效')&&await includes('task-detail','尚未启动'),`${caseName} grant does not launch`);
  await click('start');await wait(`${read('task-detail')}.innerText.includes('准备中')`);await wait(`${read('task-detail')}.innerText.includes('运行中')`);
  await click('stop');await click('stop-confirm');await wait(`${read('task-detail')}.innerText.includes('停止中')`);await shot(`${caseName}-stop-requested`);
  await wait(`${read('task-detail')}.innerText.includes('已确认停止')`);test(await missing('start')&&await includes('task-detail','释放'),`${caseName} confirmed stop after pending, releases key without restart`);
 }
 await hydrate(390,844,'light');
 await fixture('empty',false);await click('requirements-button');test(await js(`!${read('requirements')}.hidden&&${read('tasks')}.hidden`),'empty returns to requirements');
 await js(`document.querySelector('#requirements [data-page=tasks]').click()`);
 test(await includes('task-list','还没有任务'),'requirements return preserves empty task state');
 await fixture('error',false);test(await includes('task-list','无法读取任务'),'read error stays explicit');await click('reload');
 test(await includes('task-list','正在读取任务'),'retry exposes loading');await wait(`${read('task-list')}.innerText.includes('隔离执行与故障恢复')`);
 await fixture('blocked');await click('review');test(await disabled('confirm')&&await includes('dialog-main','缺少验证方法')&&await includes('dialog-main','无法读取已引用的源')&&await includes('dialog-main','执行授权不可用'),'source/method/permission blockers fail closed and are named');
 await shot('light-390-blocked');await click('fix-source');await wait(`!${read('requirements')}.hidden`);
 await js(`document.querySelector('#requirements [data-page=tasks]').click()`);
 await fixture('stale');await click('review');test(await disabled('confirm')&&await includes('dialog-main','历史 r2 只读'),'old r2 readonly and cannot approve');
 await click('revision-current');test(!(await disabled('confirm'))&&await includes('dialog-main','WP-DEMO-019 / r3'),'current r3 can be selected independently');await esc();
 await fixture('catalog');await click('choose');test(await disabled('provider')&&await disabled('freeze')&&await includes('dialog-main','没有受管执行支持的登记组合'),'no registered runtime retains blocker');await esc();
 for(const [label,message] of [['revoked','已撤回'],['expired','已过期']]){
  await fixture(label);test(await includes('auth-fact',message)&&await disabled('authorize')&&await missing('start'),`${label} authorization blocks existing plan`);
  await click('choose'); await select('provider','edge');await select('model','model-c');await click('freeze');
  test(await includes('auth-fact','尚未授权')&&await missing('start'),`${label} new plan does not inherit approval`);
 }
 await fixture('unknown');test(await disabled('restart')&&await missing('start')&&await includes('task-detail','持有'),'unknown old writer retains lock and cannot restart');
 await click('inspect');test(await includes('dialog-main','未证实')&&await missing('grant'),'unknown dialog read only');await shot('light-390-unknown');await esc();
 await fixture('exit');test(await includes('task-detail','验证未执行')&&!(await includes('task-detail','已完成'))&&await missing('start'),'physical exit is not validation or acceptance');
 test(exceptions.length===0,'no uncaught JS exceptions');
 const version=await cdp('Browser.getVersion');
 console.log(JSON.stringify({passed,scrollCases:evidence.length,exceptions,product:version.product}));
} catch(e) { console.error(e.stack);process.exitCode=1; }
finally { await writeFile('docs/Test/cr107-feat019-task-design-v2-result.json',JSON.stringify({passed,checks,exceptions,evidence},null,2));ws?.close();edge.kill(); }
