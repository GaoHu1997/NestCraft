// CR-116：只验证设计原型。实际 CDP 指针/键盘、响应式、动态滚动截图；不启动正式软件。
import { mkdtemp, mkdir, writeFile, readFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { pathToFileURL } from 'node:url';
import { spawn } from 'node:child_process';
import { setTimeout as delay } from 'node:timers/promises';
const OUT='docs/Test/screenshots/cr116-design';
await mkdir(OUT,{recursive:true});
const profile=await mkdtemp(join(tmpdir(),'cr116-'));
const chrome=spawn('C:/Program Files/Google/Chrome/Application/chrome.exe',['--headless=new','--disable-gpu','--no-first-run','--disable-background-networking','--remote-debugging-port=0',`--user-data-dir=${profile}`,'about:blank'],{stdio:'ignore',windowsHide:true});
let ws,seq=0;const pending=new Map(),errors=[],results={checks:[],screenshots:[],environment:{date:new Date().toISOString(),scope:'仅设计原型',sample:'显式点击布局样例载入合成三轮会话，不调用模型/CLI'}};
try {
  let port;
  for(let i=0;i<100&&!port;i++){try{port=Number((await readFile(join(profile,'DevToolsActivePort'),'utf8')).split('\n')[0]);}catch{await delay(100);}}
  const pages=await(await fetch(`http://127.0.0.1:${port}/json/list`)).json();
  ws=new WebSocket(pages.find(p=>p.type==='page').webSocketDebuggerUrl);
  ws.addEventListener('message',({data})=>{const m=JSON.parse(data);if(m.id){pending.get(m.id)?.(m);pending.delete(m.id);}if(m.method==='Runtime.exceptionThrown')errors.push(m.params.exceptionDetails.exception?.description||m.params.exceptionDetails.text);});
  await new Promise((r,j)=>{ws.addEventListener('open',r,{once:true});ws.addEventListener('error',j,{once:true});});
  const cdp=(method,params={})=>new Promise((r,j)=>{const id=++seq;const t=setTimeout(()=>j(Error(method+' timeout')),20000);pending.set(id,m=>{clearTimeout(t);m.error?j(Error(JSON.stringify(m.error))):r(m.result);});ws.send(JSON.stringify({id,method,params}));});
  const js=async expression=>{const r=await cdp('Runtime.evaluate',{expression,awaitPromise:true,returnByValue:true});if(r.exceptionDetails)throw Error(r.exceptionDetails.exception?.description||r.exceptionDetails.text);return r.result.value;};
  const shot=async name=>{const r=await cdp('Page.captureScreenshot',{format:'png'});await writeFile(join(OUT,name+'.png'),Buffer.from(r.data,'base64'));results.screenshots.push(name+'.png');};
  const check=(name,passed,evidence)=>{results.checks.push({name,passed,evidence});console.log(`${passed?'PASS':'FAIL'} ${name}`);};
  const wait=async expr=>{for(let i=0;i<100;i++){if(await js(expr))return;await delay(100);}throw Error('wait '+expr);};
  const viewport=async(width,height)=>{await cdp('Emulation.setDeviceMetricsOverride',{width,height,deviceScaleFactor:1,mobile:false});await delay(350);};
  const metrics=()=>js(`(()=>{const s=[...document.querySelectorAll('.wb-scroll,.ai-scroll')].find(e=>e.getClientRects().length),h=s.parentElement,m=s.querySelector('.msg'),c=h.querySelector('.ai-composer'),o=h.querySelector('.c116-overlay'),vis=e=>!!e&&e.getClientRects().length>0&&getComputedStyle(e).display!=='none',r=e=>{const b=e.getBoundingClientRect();return{x:b.x,y:b.y,w:b.width,h:b.height}};const line=e=>{const b=e.getBoundingClientRect(),a=getComputedStyle(e,'::after'),l=parseFloat(a.left),rr=parseFloat(a.right),w=parseFloat(a.width);return{x:Number.isFinite(l)?b.left+l:b.right-rr-w,right:Number.isFinite(l)?b.left+l+w:b.right-rr,w}};return{band:h.dataset.c116Band,width:s.clientWidth,message:m?r(m):null,card:r(c),scroll:r(s),overlay:r(o),turns:vis(o.querySelector('.c116-turns')),ticks:vis(o.querySelector('.c116-ticks')),handles:[...o.querySelectorAll('.c116-gutter')].map(vis),gutterLines:[...o.querySelectorAll('.c116-gutter')].map(line),overflow:s.scrollWidth>s.clientWidth+1,bodyOverflow:document.documentElement.scrollWidth>innerWidth+1,users:s.querySelectorAll('.msg.user').length,records:o.querySelectorAll('.c96-turnnav-item').length,icons:['think','agent','tool','group'].map(t=>s.querySelectorAll('.c116-ico-'+t).length)}})()`);
  const key=async(key,code=key,modifiers=0)=>{await cdp('Input.dispatchKeyEvent',{type:'keyDown',key,code,modifiers});await cdp('Input.dispatchKeyEvent',{type:'keyUp',key,code,modifiers});await delay(100);};
  const drag=async(side,delta)=>{
    const p=await js(`(()=>{const e=document.querySelector('.c116-gutter-${side}'),r=e.getBoundingClientRect();return{x:r.x+r.width/2,y:r.y+90}})()`);
    await cdp('Input.dispatchMouseEvent',{type:'mouseMoved',...p});
    await cdp('Input.dispatchMouseEvent',{type:'mousePressed',...p,button:'left',clickCount:1});
    for(let i=1;i<=4;i++)await cdp('Input.dispatchMouseEvent',{type:'mouseMoved',x:p.x+delta*i/4,y:p.y,button:'left',buttons:1});
    await cdp('Input.dispatchMouseEvent',{type:'mouseReleased',x:p.x+delta,y:p.y,button:'left',clickCount:1});
    await delay(150);
  };
  await cdp('Runtime.enable');await cdp('Page.enable');results.environment.browser=(await cdp('Browser.getVersion')).product;
  await viewport(1440,900);
  await cdp('Page.navigate',{url:pathToFileURL(resolve('docs/UI/仿真原型UI.html')).href});
  await wait('!!window.UI&&!!window.AIPanel&&!!window.CR116');
  await wait('!!document.querySelector("[data-page=projects]")');
  await js(`document.querySelector('[data-page="projects"]').click()`);await delay(300);
  await js(`document.querySelector('.proj-card').click()`);await delay(400);
  await js(`document.querySelector('[data-act="wb-tab"]')?.click();const tab=[...document.querySelectorAll('.ws-tab')].find(e=>e.textContent.includes('工作台'));tab?.click()`);await delay(350);
  await wait('!!document.querySelector(".c116-sample")');
  // 样例通过真实设计入口载入，无头窗口之外的用户草稿不受影响。
  await js(`document.querySelector('.c116-sample').click()`);await delay(450);
  await js(`document.querySelector('#wb-scroll').scrollTop=0`);await delay(850);
  const base=await metrics();results.wide=base;
  check('宽屏消息与输入同宽同边缘',Math.abs(base.message.w-base.card.w)<1&&Math.abs(base.message.x-base.card.x)<1&&base.message.w<=780&&!base.overflow,base);
  const leftGap=base.message.x-base.gutterLines[0].right;
  const rightGap=base.gutterLines[1].x-(base.message.x+base.message.w);
  check('把手提示线与正文保持8px间距',Math.abs(leftGap-8)<=1&&Math.abs(rightGap-8)<=1,{leftGap,rightGap,lines:base.gutterLines});
  check('三轮左侧小条及四类图标',base.users===3&&base.records===3&&!base.turns&&base.ticks&&base.icons.every(n=>n>0),base.icons);
  await shot('01-wide-workbench');
  const tickPoint=await js(`(()=>{const b=document.querySelector('.c116-ticks .c96-turnnav-item'),r=b.getBoundingClientRect();return{x:r.x+r.width/2,y:r.y+r.height/2}})()`);
  await cdp('Input.dispatchMouseEvent',{type:'mouseMoved',...tickPoint});await delay(180);
  const tooltip=await js(`(()=>{const b=document.querySelector('.c116-ticks .c96-turnnav-item'),e=b.querySelector('.c96-turnnav-label'),r=e.getBoundingClientRect(),t=b.querySelector('.c96-turnnav-tick').getBoundingClientRect();return{visible:getComputedStyle(e).visibility==='visible',left:r.left,right:r.right,top:r.top,bottom:r.bottom,text:e.textContent,tick:{width:t.width,height:t.height}}})()`);
  check('原样小条悬停摘要不越界',tooltip.visible&&tooltip.left>=0&&tooltip.right<=1440&&tooltip.top>=0&&tooltip.bottom<=900&&tooltip.text.includes('第 1 轮'),tooltip);
  await shot('01-hover-summary');
  await cdp('Input.dispatchMouseEvent',{type:'mouseMoved',x:900,y:150});

  await js(`(()=>{const i=document.querySelector('#ai-input');i.value='设计验证草稿，拖动后应保留';i.focus();i.setSelectionRange(2,7);window.__c116Input=i})()`);
  await drag('l',48);const left=await metrics();await shot('02-left-drag');
  check('左把手实际指针拖动48px',Math.abs(left.message.w-(base.message.w-48))<2&&Math.abs(left.message.x-left.card.x)<1,{before:base.message,after:left.message,card:left.card});
  await js(`document.querySelector('.c116-gutter-l').dispatchEvent(new MouseEvent('dblclick',{bubbles:true}))`);await delay(100);
  await drag('r',-48);const right=await metrics();await shot('03-right-drag');
  check('右把手实际指针拖动48px',Math.abs(right.message.w-(base.message.w-48))<2&&Math.abs(right.message.w-right.card.w)<1,right);
  const draft=await js(`(()=>{const i=document.querySelector('#ai-input');return{same:i===window.__c116Input,text:i.value,selection:[i.selectionStart,i.selectionEnd],focused:document.activeElement===i}})()`);
  check('双侧拖动不丢输入节点草稿选区',draft.same&&draft.text==='设计验证草稿，拖动后应保留'&&draft.selection[0]===2&&draft.selection[1]===7&&draft.focused,draft);
  await js(`document.querySelector('.c116-gutter-r').focus()`);await key('Home');const reset=await metrics();
  await key('ArrowLeft');const keyboard=await metrics();
  await key('ArrowLeft','ArrowLeft',8);const large=await metrics();
  await key('Tab');const nextFocus=await js(`document.activeElement.getAttribute('aria-label')`);
  check('方向键8px/Shift32px/Home恢复',Math.abs(reset.message.w-base.message.w)<1&&Math.abs(keyboard.message.w-(base.message.w-8))<1&&Math.abs(large.message.w-(base.message.w-40))<1,{reset:reset.message.w,small:keyboard.message.w,big:large.message.w,nextFocus});
  await js(`document.querySelector('.c116-gutter-l').dispatchEvent(new MouseEvent('dblclick',{bubbles:true}))`);await delay(100);
  await js(`document.querySelector('.c96-turnnav-item[data-c116-turn="0"]').click()`);await delay(850);
  const jump=await js(`(()=>{const s=document.querySelector('#wb-scroll'),r=s.querySelectorAll('.msg.user')[0];return{offset:r.getBoundingClientRect().top-s.getBoundingClientRect().top,active:document.querySelector('.c116-ticks .c96-turnnav-item.is-active')?.dataset.c116Turn}})()`);
  check('点击首轮小条跳转',Math.abs(jump.offset-14)<2&&jump.active==='0',jump);
  // 展开真实合成过程，逐图核对图标、缩进和状态。
  await js(`document.querySelectorAll('#wb-scroll details').forEach(e=>e.open=true);document.querySelector('#wb-scroll').scrollTop=0`);await delay(250);await shot('04-process-expanded');
  await js(`document.documentElement.dataset.theme='dark';document.querySelectorAll('#wb-scroll details').forEach(e=>e.open=false);document.querySelector('#wb-scroll').scrollTop=0`);await delay(250);await shot('05-workbench-dark');
  await js(`document.documentElement.dataset.theme='light';document.querySelectorAll('#wb-scroll .chat-turn-process').forEach(e=>e.open=true)`);await delay(150);
  // 真实滚动序列：截图期间不使用隐藏样式，700ms按共享规范；程序滚动只改变位置。
  const scrollCycle=async(selector,prefix,inject=false)=>{
    if(inject)await js(`(()=>{const e=document.querySelector(${JSON.stringify(selector)});window.__c116Extra=[];for(let i=4;i<=24;i++){const b=document.createElement('button');b.className='c96-turnnav-item';b.innerHTML='<span class="c96-turnnav-tick"></span>';b.setAttribute('aria-label','合成轮次'+i);e.appendChild(b);window.__c116Extra.push(b)}})()`);
    await js(`document.querySelector(${JSON.stringify(selector)}).scrollTop=0`);await delay(850);await shot(prefix+'-idle');
    const idle=await js(`!document.querySelector(${JSON.stringify(selector)}).classList.contains('scrollbar-active')`);
    await js(`(()=>{const e=document.querySelector(${JSON.stringify(selector)});e.scrollTop=Math.min(50,e.scrollHeight-e.clientHeight)})()`);await delay(50);
    const active=await js(`document.querySelector(${JSON.stringify(selector)}).classList.contains('scrollbar-active')`);
    await shot(prefix+'-scroll');
    await delay(400);await js(`(()=>{const e=document.querySelector(${JSON.stringify(selector)});e.scrollTop=e.scrollTop>0?0:Math.min(50,e.scrollHeight-e.clientHeight)})()`);await delay(400);
    const continuous=await js(`document.querySelector(${JSON.stringify(selector)}).classList.contains('scrollbar-active')`);
    await delay(450);await shot(prefix+'-stopped');
    const after=await js(`!document.querySelector(${JSON.stringify(selector)}).classList.contains('scrollbar-active')`);
    const overflow=await js(`(()=>{const e=document.querySelector(${JSON.stringify(selector)});return e.scrollHeight>e.clientHeight})()`);
    if(inject)await js(`window.__c116Extra.forEach(e=>e.remove())`);
    return{idle,active,continuous,after,overflow,syntheticExtraRows:inject};
  };
  results.messageScroll=await scrollCycle('#wb-scroll','06-message');
  results.turnScroll=await scrollCycle('.c116-ticks','07-turns',true);
  check('消息与轮次动态滚动三帧及连续滚动',Object.values(results.messageScroll).slice(0,5).every(Boolean)&&Object.values(results.turnScroll).slice(0,5).every(Boolean),{message:results.messageScroll,turns:results.turnScroll});
  await js(`(()=>{const s=document.querySelector('#wb-scroll');s.querySelectorAll('details').forEach(e=>e.open=true);const p=[...s.querySelectorAll('.chat-proto-tool-body pre')].find(p=>p.textContent.length>400);p.id='c116-long-output';s.scrollTop+=p.getBoundingClientRect().top-s.getBoundingClientRect().top-40})()`);await delay(850);
  results.nested=await scrollCycle('#c116-long-output','08-output');
  const isolated=await js(`!document.querySelector('#wb-scroll').classList.contains('scrollbar-active')`);
  check('工具长输出可滚动且停止隐藏',Object.values(results.nested).slice(0,5).every(Boolean)&&isolated,{...results.nested,parentIdle:isolated});
  // 容器档位使用实际工作台宽度，960px整窗触发历史抽屉降级。
  results.responsive=[];
  for(const width of [1180,960,390]){
    await viewport(width,844);const m=await metrics();results.responsive.push({viewport:width,...m});
    check('视口 '+width+' 无横向溢出',!m.overflow&&!m.bodyOverflow,m);
    await shot('09-width-'+width);
  }
  await viewport(1440,900);
  await js(`(()=>{const t=[...document.querySelectorAll('.ws-tab')].find(e=>e.textContent.trim()==='需求');t.click()})()`);await delay(300);
  await js(`if(!document.querySelector('.ai-scroll'))document.querySelector('[data-act="ai-toggle"]').click()`);await delay(350);
  await shot('10-sidebar');
  results.sidebar=[];
  for(const width of [320,372,480,620]){
    await js(`document.querySelector('.ai-panel').style.width='${width}px'`);await delay(200);const m=await metrics();results.sidebar.push({requested:width,...m});
    check('侧栏 '+width+' 无横向溢出',!m.overflow,m);
  }
  await js(`document.querySelector('.ai-panel').style.width='372px';document.documentElement.dataset.theme='dark'`);await delay(250);await shot('11-sidebar-dark');
  // 空会话状态也必须可查看。
  await js(`AIPanel.newSession()`);await delay(350);const empty=await metrics();check('空会话不造轮次',empty.users===0&&empty.records===0,empty);await shot('12-empty');
  check('页面无JS异常',errors.length===0,errors);results.errors=errors;
  results.passed=results.checks.filter(c=>c.passed).length;results.failed=results.checks.filter(c=>!c.passed).length;
  await writeFile(join(OUT,'result.json'),JSON.stringify(results,null,2));
  console.log(`Result ${results.passed}/${results.checks.length}, failures ${results.failed}`);
  if(results.failed)process.exitCode=1;
} catch(error){results.fatal=error.stack;await writeFile(join(OUT,'result.json'),JSON.stringify(results,null,2));throw error;}
finally{ws?.close();chrome.kill();}
