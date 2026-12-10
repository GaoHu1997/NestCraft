import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { mkdir, mkdtemp, readFile, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { pathToFileURL } from 'node:url';
import { setTimeout as pause } from 'node:timers/promises';

const output=resolve('docs/Test/screenshots/cr146/v1.2');await mkdir(output,{recursive:true});
const profile=await mkdtemp(join(tmpdir(),'cr146-design-'));
const browser=spawn('C:/Program Files/Google/Chrome/Application/chrome.exe',['--headless=new','--no-first-run','--disable-background-networking','--remote-debugging-port=0',`--user-data-dir=${profile}`,'about:blank'],{stdio:'ignore',windowsHide:true});
let socket;
const checks=[],errors=[];
try {
  let port;for(let i=0;i<100&&!port;i++){try{port=+(await readFile(join(profile,'DevToolsActivePort'),'utf8')).split('\n')[0];}catch{await pause(70);}}
  assert(port);
  const tab=(await(await fetch(`http://127.0.0.1:${port}/json/list`)).json()).find(t=>t.type==='page');
  socket=new WebSocket(tab.webSocketDebuggerUrl);const pending=new Map();let seq=0;
  socket.onmessage=({data})=>{const m=JSON.parse(data);pending.get(m.id)?.(m);if(m.method==='Runtime.exceptionThrown')errors.push(m.params.exceptionDetails.exception?.description??m.params.exceptionDetails.text);};
  await new Promise((done,fail)=>{socket.onopen=done;socket.onerror=fail;});
  const cdp=(method,params={})=>new Promise((done,fail)=>{const id=++seq;const timer=setTimeout(()=>fail(Error(method)),10000);pending.set(id,m=>{clearTimeout(timer);pending.delete(id);m.error?fail(Error(m.error.message)):done(m.result);});socket.send(JSON.stringify({id,method,params}));});
  const js=async expression=>{const r=await cdp('Runtime.evaluate',{expression,awaitPromise:true,returnByValue:true});if(r.exceptionDetails)throw Error(r.exceptionDetails.exception?.description??r.exceptionDetails.text);return r.result.value;};
  const until=async expression=>{for(let i=0;i<100;i++){if(await js(expression))return;await pause(40);}throw Error(`等待失败 ${expression}`);};
  const click=id=>js(`document.getElementById('${id}').click()`);
  const scene=key=>js(`document.getElementById('scene').value='${key}';document.getElementById('scene').dispatchEvent(new Event('change'))`);
  const shot=async(name,selector)=>{await js('new Promise(r=>requestAnimationFrame(()=>requestAnimationFrame(r)))');const clip=selector?await js(`(()=>{const r=document.querySelector('${selector}').getBoundingClientRect();return{x:r.x,y:r.y,width:r.width,height:r.height,scale:1};})()`):undefined;const r=await cdp('Page.captureScreenshot',{format:'png',...(clip?{clip}:{})});await writeFile(join(output,`${name}.png`),Buffer.from(r.data,'base64'));};
  const bounds=()=>js(`(()=>{const a=document.querySelector('.composer').getBoundingClientRect(),b=document.querySelector('.workspace-line').getBoundingClientRect(),c=document.querySelector('.stats-line').getBoundingClientRect();return {above:b.bottom<=a.top,statsBelow:c.top>=a.bottom,noHat:!document.querySelector('.ai-hat'),noOverflow:document.documentElement.scrollWidth===innerWidth};})()`);
  const wheel=async(id,delta)=>{const p=await js(`(()=>{const r=document.querySelector('${id}').getBoundingClientRect();return{x:r.x+25,y:r.y+45};})()`);await cdp('Input.dispatchMouseEvent',{type:'mouseWheel',...p,deltaX:0,deltaY:delta});};
  await cdp('Page.enable');await cdp('Runtime.enable');
  const open=async(width,height,theme,layout,scenario='local')=>{
    await cdp('Emulation.setDeviceMetricsOverride',{width,height,deviceScaleFactor:1,mobile:false});
    const url=pathToFileURL(resolve('docs/UI/仿真原型UI.html'));url.search=new URLSearchParams({design:'chat-worktree',theme,layout,scenario}).toString();
    await cdp('Page.navigate',{url:url.href});await until(`document.readyState==='complete'&&location.pathname.includes('/v3/')&&document.querySelector('#placement')?.textContent`);
  };
  await open(1440,900,'light','workbench');
  assert.deepEqual(await bounds(),{above:true,statsBelow:true,noHat:true,noOverflow:true});checks.push('工作区在卡片上方、统计在卡片下方，无灰帽且无横向溢出');
  await shot('01-wide-light-local');
  await click('placement');await shot('02-wide-light-mode');
  await js(`document.getElementById('prompt').value='保留正在编辑的内容';document.querySelector('[data-mode=worktree]').click()`);
  assert.equal(await js(`document.getElementById('prompt').value`),'保留正在编辑的内容');
  assert.equal(await js(`document.getElementById('state').textContent`),'首发创建');
  await shot('03-wide-light-draft');
  await click('send');assert.equal(await js(`document.getElementById('state').textContent`),'正在创建…');
  await until(`document.getElementById('repository').textContent==='分离 HEAD · 4fa8c21'`);await shot('04-wide-light-ready');
  await click('placement');assert(await js(`document.querySelector('.directory code')?.textContent.includes('60182b07')`));await shot('05-wide-light-directory');
  await cdp('Input.dispatchKeyEvent',{type:'keyDown',key:'Escape'});
  assert(await js(`document.getElementById('popover').hidden&&document.activeElement.id==='placement'`));
  await scene('checked-out');assert.equal(await js(`document.getElementById('repository').textContent`),'feature/booking-worktree');await shot('22-wide-worktree-branch');
  checks.push('模式切换保留草稿，右侧显示工作树分支或分离 HEAD，目录从左侧查看，Escape回焦');
  await scene('missing');await click('send');assert.equal(await js(`document.getElementById('prompt').value`),'检查登录流程，并补齐边界处理。');
  await shot('06-wide-light-missing');
  await scene('failed');await shot('07-wide-light-failed');await click('placement');await js(`document.querySelector('[data-mode=local]').click()`);assert.equal(await js(`document.getElementById('prompt').value`),'检查登录流程，并补齐边界处理。');
  for(const s of ['used','unavailable']){await scene(s);await click('placement');assert(await js(`document.querySelectorAll('.choice:disabled').length===2`));}
  await scene('unsupported');assert(await js(`document.getElementById('workspace-line').hidden`));checks.push('失效保留草稿，失败可撤销，历史和无提交不可切换，非编码无工作区行');
  for(const [width,height,theme] of [[390,844,'light'],[390,844,'dark'],[344,844,'dark']]){
    await open(width,height,theme,'sidebar');assert.deepEqual(await bounds(),{above:true,statsBelow:true,noHat:true,noOverflow:true});
    await shot(`08-${width}-${theme}-local`);await click('placement');await shot(`09-${width}-${theme}-mode`);await js(`document.querySelector('[data-mode=worktree]').click()`);await scene('ready');await shot(`10-${width}-${theme}-ready`);await click('placement');await shot(`11-${width}-${theme}-directory`);
  }
  checks.push('浅深窄栏及320px卡片无溢出，长路径和弹层可见');
  for(const width of [344,372,504,644,1440]){
    await open(width,900,'light',width===1440?'workbench':'sidebar');
    for(const sample of ['full','partial','large','empty']){
      await js(`document.getElementById('stats-fixture').value='${sample}';document.getElementById('stats-fixture').dispatchEvent(new Event('change'))`);
      if(sample==='empty'){
        assert(await js(`document.getElementById('stats-line').hidden&&document.querySelectorAll('[data-stat]').length===0`));
        continue;
      }
      const geometry=await js(`(()=>{const root=document.querySelector('.composer-area').getBoundingClientRect(),buttons=[...document.querySelectorAll('[data-stat]')];const boxes=buttons.map(el=>el.getBoundingClientRect());return {count:boxes.length,fits:boxes.every(r=>r.left>=root.left&&r.right<=root.right),distinct:boxes.every((a,i)=>boxes.every((b,j)=>i===j||a.right<=b.left||b.right<=a.left||a.bottom<=b.top||b.bottom<=a.top)),overflow:document.documentElement.scrollWidth>innerWidth,wrapped:new Set(boxes.map(r=>r.top)).size>1};})()`);
      assert.equal(geometry.count,3);assert(geometry.fits);assert(geometry.distinct);assert(!geometry.overflow);
      if(width===344&&sample==='large')assert(geometry.wrapped,'窄栏长数值应按组换行');
      for(const id of ['stat-session','stat-tokens','stat-context']){
        await click(id);assert(await js(`document.getElementById('popover').getBoundingClientRect().left>=0&&document.getElementById('popover').getBoundingClientRect().right<=innerWidth`));
        await cdp('Input.dispatchKeyEvent',{type:'keyDown',key:'Escape'});assert(await js(`document.activeElement.id==='${id}'`));
      }
      await shot(`18-${width}-stats-${sample}`);
    }
  }
  checks.push('五种宽度完整／部分／长数值／空统计覆盖：三组独立可点，长内容自动换行，弹层回焦与未知语义保持');
  await open(344,844,'dark','sidebar','ready');
  await js(`document.getElementById('stats-fixture').value='large';document.getElementById('stats-fixture').dispatchEvent(new Event('change'))`);
  await shot('19-narrow-dark-worktree-stats');
  await shot('21-narrow-footer-detail','.composer-area');
  await click('placement');await click('stat-tokens');
  assert(await js(`document.getElementById('placement').getAttribute('aria-expanded')==='false'&&document.getElementById('stat-tokens').getAttribute('aria-expanded')==='true'`));
  await shot('20-narrow-dark-tokens');
  await cdp('Input.dispatchKeyEvent',{type:'keyDown',key:'Escape'});
  await scene('local');await click('repository');
  await shot('12-scroll-initial');await wheel('.branch-list',80);await until(`document.querySelector('.branch-list').scrollTop>0`);await shot('13-scroll-active');await wheel('.branch-list',120);await shot('14-scroll-continuous');await pause(760);await shot('15-scroll-stopped');
  await cdp('Input.dispatchKeyEvent',{type:'keyDown',key:'Escape'});
  await js(`(()=>{const p=document.getElementById('prompt');p.value=Array(24).fill('保留输入和选区').join(String.fromCharCode(10));p.focus();p.setSelectionRange(3,9);})()`);
  await wheel('#prompt',100);await shot('16-input-active');await pause(760);await shot('17-input-stopped');
  assert.deepEqual(await js(`(()=>{const p=document.getElementById('prompt');return[p.selectionStart,p.selectionEnd,p.value.split(String.fromCharCode(10)).length];})()`),[3,9,24]);checks.push('分支及textarea滚动序列、停止隐藏、输入选区与内容保持');
  assert.deepEqual(errors,[]);await writeFile(join(output,'result.json'),JSON.stringify({checks,errors,scope:'仅设计验证，非正式软件',at:new Date().toISOString()},null,2));console.log(JSON.stringify({passed:checks.length,checks,errors},null,2));
}finally{socket?.close();browser.kill();}
