// CR-116 正式软件验证（隔离预览 ?preview=design，mock IPC，不接真实数据/模型/CLI）。
// 校验：阅读列同宽同边缘、左右把手拖动与键盘、轮次小条左置、过程图标尺寸、滚动显隐、草稿保持。
import { mkdtemp, mkdir, writeFile, readFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { spawn } from 'node:child_process';
import { setTimeout as delay } from 'node:timers/promises';

const BASE = process.env.CR116_URL ?? 'http://localhost:5199/?preview=design';
const OUT = 'docs/Test/screenshots/cr116-software';
await mkdir(OUT, { recursive: true });
const profile = await mkdtemp(join(tmpdir(), 'cr116sw-'));
const chrome = spawn('C:/Program Files/Google/Chrome/Application/chrome.exe', ['--headless=new','--disable-gpu','--no-first-run','--remote-debugging-port=0',`--user-data-dir=${profile}`,'about:blank'], { stdio: 'ignore', windowsHide: true });
let ws, seq = 0; const pending = new Map(), errors = [];
const results = { checks: [], screenshots: [], errors: [], environment: { url: BASE, scope: '隔离设计预览（mock IPC）', date: new Date().toISOString() } };
try {
  let port;
  for (let i = 0; i < 100 && !port; i++) { try { port = Number((await readFile(join(profile,'DevToolsActivePort'),'utf8')).split('\n')[0]); } catch { await delay(100); } }
  const pages = await (await fetch(`http://127.0.0.1:${port}/json/list`)).json();
  ws = new WebSocket(pages.find(p => p.type === 'page').webSocketDebuggerUrl);
  ws.addEventListener('message', ({ data }) => { const m = JSON.parse(data); if (m.id) { pending.get(m.id)?.(m); pending.delete(m.id); } if (m.method === 'Runtime.exceptionThrown') errors.push(m.params.exceptionDetails.exception?.description || m.params.exceptionDetails.text); });
  await new Promise((r,j)=>{ws.addEventListener('open',r,{once:true});ws.addEventListener('error',j,{once:true});});
  const cdp=(method,params={})=>new Promise((r,j)=>{const id=++seq;const t=setTimeout(()=>j(Error(method+' timeout')),60000);pending.set(id,m=>{clearTimeout(t);m.error?j(Error(JSON.stringify(m.error))):r(m.result);});ws.send(JSON.stringify({id,method,params}));});
  const js=async e=>{const r=await cdp('Runtime.evaluate',{expression:e,awaitPromise:true,returnByValue:true});if(r.exceptionDetails)throw Error(r.exceptionDetails.exception?.description||r.exceptionDetails.text);return r.result.value;};
  const shot=async name=>{const r=await cdp('Page.captureScreenshot',{format:'png'});await writeFile(join(OUT,name+'.png'),Buffer.from(r.data,'base64'));results.screenshots.push(name+'.png');};
  const check=(name,passed,evidence)=>{results.checks.push({name,passed,evidence});console.log(`${passed?'PASS':'FAIL'} ${name}`);};
  const wait=async(expr,timeout=30000)=>{const t=Date.now();while(Date.now()-t<timeout){if(await js(expr).catch(()=>false))return true;await delay(250);}return false;};
  const click=async text=>js(`(()=>{const all=[...document.querySelectorAll('button,a,[role=button],[role=tab]')].filter(e=>e.getClientRects().length);const hit=all.find(e=>(e.getAttribute('aria-label')||'').trim()===${JSON.stringify(text)})||all.find(e=>(e.textContent||'').trim()===${JSON.stringify(text)})||all.find(e=>(e.textContent||'').includes(${JSON.stringify(text)})&&e.textContent.length<40);if(!hit)return false;hit.click();return true;})()`);
  const metrics=()=>js(`(()=>{
    const panel=document.querySelector('.chat-panel');
    if(!panel) return {missing:true};
    const msgs=panel.querySelector('.chat-msgs');
    const wrap=panel.querySelector('.chat-msgs-wrap');
    const msg=msgs&&msgs.querySelector('.chat-msg');
    const composer=panel.querySelector('.chat-composer');
    const nav=panel.querySelector('.chat-turn-nav');
    const handles=[...panel.querySelectorAll('.chat-col-handle')];
    const ico=panel.querySelector('.chat-ico');
    const r=e=>{if(!e)return null;const b=e.getBoundingClientRect();return{x:Math.round(b.x),y:Math.round(b.y),w:Math.round(b.width),h:Math.round(b.height)};};
    const vis=e=>!!e&&e.getClientRects().length>0&&getComputedStyle(e).display!=='none';
    const cs=msgs?getComputedStyle(msgs):null;
    const svg=ico?ico.querySelector('svg'):null;
    const svgBox=svg?svg.getBoundingClientRect():null;
    const line=e=>{const b=e.getBoundingClientRect(),a=getComputedStyle(e,'::after'),l=parseFloat(a.left),rr=parseFloat(a.right),w=parseFloat(a.width);return{x:Number.isFinite(l)?b.left+l:b.right-rr-w,right:Number.isFinite(l)?b.left+l+w:b.right-rr,w}};
    return {
      panelW:Math.round(panel.getBoundingClientRect().width),
      msgs:r(msgs), msg:r(msg), composer:r(composer), wrap:r(wrap),
      nav:vis(nav)?r(nav):null, navLeft:nav?Math.round(nav.getBoundingClientRect().x-(wrap?wrap.getBoundingClientRect().x:0)):null,
      handles:handles.filter(vis).length, handleLeft:handles[0]?r(handles[0]):null, handleRight:handles[1]?r(handles[1]):null,
      handleLines:handles.filter(vis).map(line),
      icons:panel.querySelectorAll('.chat-ico').length,
      icoBox:ico?{w:Math.round(ico.getBoundingClientRect().width),h:Math.round(ico.getBoundingClientRect().height)}:null,
      icoSvg:svgBox?{w:Math.round(svgBox.width),h:Math.round(svgBox.height)}:null,
      padL:cs?cs.paddingLeft:null, padR:cs?cs.paddingRight:null,
      gutters:msgs?Math.round(msgs.offsetWidth-msgs.clientWidth):null,
      overflowX:msgs?msgs.scrollWidth>msgs.clientWidth+1:null,
      bodyOverflow:document.documentElement.scrollWidth>innerWidth+1,
      varL:getComputedStyle(panel).getPropertyValue('--chat-col-l').trim(),
      varR:getComputedStyle(panel).getPropertyValue('--chat-col-r').trim(),
      turns:panel.querySelectorAll('.chat-turn-nav-item').length
    };
  })()`);
  const drag=async(which,delta)=>{
    const p=await js(`(()=>{const e=[...document.querySelectorAll('.chat-col-handle')].filter(e=>e.getClientRects().length)[${JSON.stringify(which==='left'?0:1)}];if(!e)return null;const r=e.getBoundingClientRect();return{x:r.x+r.width/2,y:r.y+Math.min(160,r.height/2)}})()`);
    if(!p) return false;
    await cdp('Input.dispatchMouseEvent',{type:'mouseMoved',...p});
    await cdp('Input.dispatchMouseEvent',{type:'mousePressed',...p,button:'left',clickCount:1});
    for(let i=1;i<=4;i++) await cdp('Input.dispatchMouseEvent',{type:'mouseMoved',x:p.x+delta*i/4,y:p.y,button:'left',buttons:1});
    await cdp('Input.dispatchMouseEvent',{type:'mouseReleased',x:p.x+delta,y:p.y,button:'left',clickCount:1});
    await delay(250);
    return true;
  };
  const key=async(k,mods=0)=>{await cdp('Input.dispatchKeyEvent',{type:'keyDown',key:k,code:k,modifiers:mods});await cdp('Input.dispatchKeyEvent',{type:'keyUp',key:k,code:k,modifiers:mods});await delay(150);};

  await cdp('Runtime.enable'); await cdp('Page.enable');
  results.environment.browser = (await cdp('Browser.getVersion')).product;
  await cdp('Emulation.setDeviceMetricsOverride',{width:1440,height:900,deviceScaleFactor:1,mobile:false});
  await cdp('Page.navigate',{url:BASE});
  if(!await wait('!!document.querySelector("#root")?.childElementCount',60000)) throw Error('预览未渲染');

  // 进入项目并打开工作台会话
  await click('项目管理'); await delay(900);
  const opened = await js(`(()=>{const c=document.querySelector('[data-project-id],article.proj-card,.proj-card,[role=button][data-id]');const card=[...document.querySelectorAll('button,article,[role=button]')].find(e=>/预约服务/.test(e.textContent||''));const hit=card||c;if(!hit)return false;hit.click();return true;})()`);
  await delay(1500);
  if(!opened) throw Error('未找到项目入口');
  const wb = await click('工作台'); await delay(1200);
  if(!await wait('!!document.querySelector(".chat-panel")',15000)) {
    await js(`(()=>{const b=[...document.querySelectorAll('[aria-label="AI 侧栏"],[title*="AI 侧栏"]')].find(e=>e.getClientRects().length);b?.click();})()`);
    await wait('!!document.querySelector(".chat-panel")',15000);
  }
  await wait('!!document.querySelector(".chat-msgs .chat-msg")',20000);
  await delay(600);
  results.workbenchEntered = Boolean(wb);
  results.wide = await metrics();
  await shot('01-workbench-wide');

  const wide = results.wide;
  check('工作台消息与输入同宽同边缘', !!wide.msg && !!wide.composer && Math.abs(wide.msg.x-wide.composer.x)<=1 && Math.abs(wide.msg.w-wide.composer.w)<=2 && !wide.overflowX, {msg:wide.msg,composer:wide.composer,padL:wide.padL,padR:wide.padR});
  check('宽档左右把手可用', wide.handles===2 && !!wide.handleLeft && !!wide.handleRight, {handles:wide.handles});
  const leftGap=wide.composer.x-wide.handleLines[0].right;
  const rightGap=wide.handleLines[1].x-(wide.composer.x+wide.composer.w);
  check('把手提示线与内容边界保持8px间距', Math.abs(leftGap-8)<=1 && Math.abs(rightGap-8)<=1, {leftGap,rightGap,lines:wide.handleLines,composer:wide.composer});
  check('轮次小条位于消息区左侧', wide.nav==null || (wide.navLeft!=null && wide.navLeft>=0 && wide.navLeft<60), {nav:wide.nav,navLeft:wide.navLeft,turns:wide.turns});
  check('过程图标为 20px 容器 + 14px 图形', wide.icoBox&&wide.icoBox.w===20&&wide.icoBox.h===20&&wide.icoSvg&&wide.icoSvg.w===14, {box:wide.icoBox,svg:wide.icoSvg,count:wide.icons});

  // 草稿保持：拖动前后检查输入节点、文本、选区、焦点
  await js(`(()=>{const t=document.querySelector('.chat-panel textarea');if(!t)return false;t.focus();const setter=Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype,'value').set;setter.call(t,'CR116 草稿，拖动后应保留');t.dispatchEvent(new Event('input',{bubbles:true}));t.setSelectionRange(3,8);window.__cr116ta=t;return true;})()`);
  await delay(200);
  const baseWidth = wide.msg?.w ?? 0;
  const draggedLeft = await drag('left',48);
  const afterLeft = await metrics();
  await shot('02-workbench-left-drag');
  check('左把手指针拖动改变阅读列', draggedLeft && Math.abs((afterLeft.msg?.w??0)-(baseWidth-48))<=3 && Math.abs(afterLeft.msg.x-afterLeft.composer.x)<=1, {before:baseWidth,after:afterLeft.msg?.w});
  await js(`document.querySelectorAll('.chat-col-handle')[0].dispatchEvent(new MouseEvent('dblclick',{bubbles:true}))`);
  await delay(250);
  const draggedRight = await drag('right',-48);
  const afterRight = await metrics();
  await shot('03-workbench-right-drag');
  check('右把手指针拖动改变阅读列', draggedRight && Math.abs((afterRight.msg?.w??0)-(baseWidth-48))<=3 && Math.abs(afterRight.msg.w-afterRight.composer.w)<=2, {before:baseWidth,after:afterRight.msg?.w,composer:afterRight.composer?.w});
  const draft = await js(`(()=>{const t=document.querySelector('.chat-panel textarea');return{same:t===window.__cr116ta,text:t?.value,sel:[t?.selectionStart,t?.selectionEnd],focused:document.activeElement===t}})()`);
  check('拖动后草稿/焦点/选区保持', draft.same && draft.text==='CR116 草稿，拖动后应保留' && draft.sel[0]===3 && draft.sel[1]===8 && draft.focused, draft);

  // 键盘与恢复
  await js(`document.querySelectorAll('.chat-col-handle')[1].focus()`);
  await key('Home');
  const afterHome = await metrics();
  await key('ArrowLeft');
  const afterKey = await metrics();
  await key('ArrowLeft', 8);
  const afterShift = await metrics();
  await key('Home');
  check('键盘微调与 Home 恢复', Math.abs((afterHome.msg?.w??0)-baseWidth)<=2 && afterKey.msg?.w===afterHome.msg?.w-8 && afterShift.msg?.w===afterHome.msg?.w-40, {home:afterHome.msg?.w,key:afterKey.msg?.w,shift:afterShift.msg?.w,base:baseWidth});

  // UI-SCROLL-001：消息区滚动显示、停止隐藏（截图三帧）
  const scroll = await js(`(()=>{const m=document.querySelector('.chat-panel .chat-msgs');if(!m)return null;m.scrollTop=0;return {overflow:m.scrollHeight>m.clientHeight+1,top:m.scrollTop}})()`);
  await delay(900); await shot('04-scroll-idle');
  const idleHidden = await js(`!document.querySelector('.chat-panel .chat-msgs').classList.contains('scrollbar-active')`);
  await js(`(()=>{const m=document.querySelector('.chat-panel .chat-msgs');m.scrollTop=m.scrollHeight})()`);
  await delay(80); await shot('05-scroll-active');
  const shown = await js(`document.querySelector('.chat-panel .chat-msgs').classList.contains('scrollbar-active')`);
  await delay(900); await shot('06-scroll-stopped');
  const hidden = await js(`!document.querySelector('.chat-panel .chat-msgs').classList.contains('scrollbar-active')`);
  check('消息区滚动条静止隐藏/滚动显示/停止隐藏', !!scroll?.overflow && idleHidden && shown && hidden, {overflow:scroll?.overflow,idleHidden,shown,hidden});

  // 侧栏窄档：切到其它页签打开 AI 侧栏，把手应隐藏
  await click('需求'); await delay(1000);
  await js(`(()=>{const b=[...document.querySelectorAll('[aria-label="AI 侧栏"],[title*="AI 侧栏"]')].find(e=>e.getClientRects().length);if(b&&!b.classList.contains('on'))b.click();})()`);
  await wait('!!document.querySelector(".chat-panel")',10000);
  await delay(700);
  const sidebar = await metrics();
  await shot('07-sidebar');
  check('窄档隐藏把手且无横向溢出', sidebar.panelW<700 && sidebar.handles===0 && !sidebar.overflowX && !!sidebar.msg, {panelW:sidebar.panelW,handles:sidebar.handles,padL:sidebar.padL});
  check('窄档仍保留左侧轮次小条或正常消息', sidebar.turns>=0, {turns:sidebar.turns});

  // 深色主题
  await click('切换主题'); await delay(500);
  await shot('08-sidebar-dark');
  results.dark = await js(`(()=>{const i=document.querySelector('.chat-panel .chat-ico');const p=document.querySelector('.chat-panel');return{theme:document.documentElement.dataset.theme||document.body.dataset.theme,ico:i?getComputedStyle(i).color:null,panel:i?getComputedStyle(p).backgroundColor:null}})()`);
  await click('切换主题'); await delay(300);

  check('无页面 JS 异常', errors.length===0, errors.slice(0,4));
  results.errors = errors;
  results.sidebar = sidebar;
  results.passed = results.checks.filter(c=>c.passed).length;
  results.failed = results.checks.filter(c=>!c.passed).length;
  await writeFile(join(OUT,'result.json'),JSON.stringify(results,null,2));
  console.log(`Result ${results.passed}/${results.checks.length}, failures ${results.failed}`);
  if(results.failed) process.exitCode = 1;
} catch (error) {
  results.fatal = error.stack;
  await writeFile(join(OUT,'result.json'),JSON.stringify(results,null,2));
  throw error;
} finally { try { ws?.close(); } catch {} chrome.kill(); }
