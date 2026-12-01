// CR-118 同条件设计/正式组件隔离验证：合成夹具，无真实 IPC、模型、密钥或磁盘业务操作。
import {mkdtemp,mkdir,readFile,writeFile} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import {join,resolve} from 'node:path';
import {pathToFileURL} from 'node:url';
import {spawn} from 'node:child_process';
import {setTimeout as delay} from 'node:timers/promises';
const mode=process.argv.includes('--software')?'software':'design';
const OUT=resolve(`docs/Test/screenshots/cr118-${mode}-full`);await mkdir(OUT,{recursive:true});
const profile=await mkdtemp(join(tmpdir(),'cr118-'+mode+'-'));
const chrome=spawn('C:/Program Files/Google/Chrome/Application/chrome.exe',['--headless=new','--disable-gpu','--no-first-run','--remote-debugging-port=0',`--user-data-dir=${profile}`,'about:blank'],{stdio:'ignore',windowsHide:true});
let socket,seq=0;const pending=new Map();const result={mode,checks:[],screenshots:[],errors:[],environment:{viewport:'1440x900',scope:'合成夹具，正式组件使用 mock IPC'}};
try{
 let port;for(let i=0;i<100&&!port;i++){try{port=Number((await readFile(join(profile,'DevToolsActivePort'),'utf8')).split('\n')[0]);}catch{await delay(100);}}
 const pages=await(await fetch(`http://127.0.0.1:${port}/json/list`)).json();socket=new WebSocket(pages.find(p=>p.type==='page').webSocketDebuggerUrl);
 socket.addEventListener('message',({data})=>{const m=JSON.parse(data);if(m.id){pending.get(m.id)?.(m);pending.delete(m.id);}if(m.method==='Runtime.exceptionThrown')result.errors.push(m.params.exceptionDetails.exception?.description||m.params.exceptionDetails.text);});
 await new Promise((r,j)=>{socket.addEventListener('open',r,{once:true});socket.addEventListener('error',j,{once:true});});
 const cdp=(method,params={})=>new Promise((r,j)=>{const id=++seq;const timeout=setTimeout(()=>j(Error(method+' timeout')),20000);pending.set(id,m=>{clearTimeout(timeout);m.error?j(Error(JSON.stringify(m.error))):r(m.result);});socket.send(JSON.stringify({id,method,params}));});
 const js=async expression=>{const r=await cdp('Runtime.evaluate',{expression,awaitPromise:true,returnByValue:true});if(r.exceptionDetails)throw Error(r.exceptionDetails.exception?.description||r.exceptionDetails.text);return r.result.value;};
 const check=(name,pass,detail)=>{result.checks.push({name,pass,detail});console.log(`${pass?'PASS':'FAIL'} ${name}`);if(!pass)throw Error(name+': '+JSON.stringify(detail));};
 const wait=async(expr)=>{for(let i=0;i<400;i++){if(await js(expr).catch(()=>false))return;await delay(150);}result.page=await js('({url:location.href,title:document.title,text:document.body.innerText.slice(0,1800)})');throw Error('等待失败 '+expr);};
 const shot=async name=>{const r=await cdp('Page.captureScreenshot',{format:'png',captureBeyondViewport:false});await writeFile(join(OUT,name+'.png'),Buffer.from(r.data,'base64'));result.screenshots.push(name+'.png');};
 const click=async text=>js(`(()=>{const e=[...document.querySelectorAll('button,a,[role=button]')].filter(e=>e.getClientRects().length).find(e=>e.getAttribute('aria-label')===${JSON.stringify(text)}||e.textContent.trim()===${JSON.stringify(text)}||e.textContent.trim().startsWith(${JSON.stringify(text)}+' '));if(!e)throw Error('未找到 '+${JSON.stringify(text)});e.click();})()`);
 const set=async(selector,value)=>js(`(()=>{const e=document.querySelector(${JSON.stringify(selector)});Object.getOwnPropertyDescriptor(e.tagName==='SELECT'?HTMLSelectElement.prototype:HTMLInputElement.prototype,'value').set.call(e,${JSON.stringify(value)});e.dispatchEvent(new Event(e.tagName==='SELECT'?'change':'input',{bubbles:true}));})()`);
 await cdp('Page.enable');await cdp('Runtime.enable');await cdp('Emulation.setDeviceMetricsOverride',{width:1440,height:900,deviceScaleFactor:1,mobile:false});
 const url=mode==='design'?pathToFileURL(resolve('docs/UI/仿真原型UI.html')).href+'?design=model-routing':'http://127.0.0.1:5198/?preview=design';
 await cdp('Page.navigate',{url}).catch(()=>{});
 if(mode==='software'){await wait(`!!window.__CR118_FIXTURE__`);await click('设置与账户');await click('模型路由');}else await wait(`!!document.querySelector('.routing-page')`);
 await wait(`!!document.querySelector('.routing-page') && !document.querySelector('.routing-page [role=status]')`);
 check('模型管理下方出现模型路由及空态',await js(`document.querySelector('.routing-page').innerText.includes('尚无路由组')`));await shot('01-empty-light');
 if(mode==='design')await js(`CR118.state.loading=true;Screens.refreshSettings()`);else await js(`window.__CR118_FIXTURE__.readState(1500,true);window.dispatchEvent(new Event('app:settings-changed'))`);
 await wait(`!!document.querySelector('.routing-page [role=status]')`);await shot('01a-loading');check('加载状态可见',true);
 if(mode==='design')await js(`CR118.state.loading=false;CR118.state.readError=true;Screens.refreshSettings()`);
 await wait(`document.querySelector('.routing-page').innerText.includes('合成读取故障')`);await shot('01b-read-error');check('读取失败可重试',true);await click('重试');await wait(`!document.querySelector('.routing-page [role=status]')&&!document.querySelector('.routing-page [role=alert]')`);
 await click('＋ 新增路由组');await wait(`!!document.querySelector('[aria-label="路由组名称"]')`);
 await click('保存路由组');check('空名称拒绝保存',await js(`document.querySelector('.routing-page').innerText.includes('请填写路由组名称')`));
 await set('[aria-label="路由组名称"]','会话稳定组');await click('保存路由组');check('空成员拒绝保存',await js(`document.querySelector('.routing-page').innerText.includes('请至少添加一个模型')`));
 await set('[aria-label="路由规则"]','speed');
 for(let i=0;i<2;i++){const value=await js(`(()=>{const a=[...document.querySelectorAll('[aria-label="添加已配置模型"] option:not([value=""]):not([disabled])')];return (a.find(e=>e.textContent.includes('TierFlow'))||a[0]).value})()`);await set('[aria-label="添加已配置模型"]',value);await click('添加模型');await delay(60);}
 check('编辑规则与添加成员',await js(`document.querySelectorAll('.routing-member').length===2 && document.querySelector('[aria-label="路由规则"]').value==='speed'`));
 await click('下移模型 1');await click('上移模型 2');
 {await js(mode==='software'?`window.__CR118_FIXTURE__.failNextSave()`:`CR118.state.failNextSave=true`);await click('保存路由组');await wait(`document.querySelector('.routing-page').innerText.includes('合成保存故障')`);check('保存故障保留草稿',await js(`document.querySelector('[aria-label="路由组名称"]').value==='会话稳定组'&&document.querySelectorAll('.routing-member').length===2`));await shot('02-save-error');}
 await set('[aria-label="路由组名称"]','会话稳定组x');await set('[aria-label="路由组名称"]','会话稳定组');await shot('03-editor-speed-light');await click('保存路由组');await wait(`!document.querySelector('[aria-label="路由组名称"]')`);await shot('04-saved-list-light');
 const group=await js(mode==='software'?`window.__CR118_FIXTURE__.groups()[0]`:`CR118.state.groups[0]`);check('保存后组状态',group.name==='会话稳定组'&&group.strategy==='speed'&&group.members.length===2,group);
 await click('＋ 新增路由组');await set('[aria-label="路由组名称"]','会话稳定组');await click('保存路由组');check('重复组名拒绝',await js(`document.querySelector('.routing-page').innerText.includes('路由组名称不能重复')`));await click('取消');
 await click('启用路由组 会话稳定组');await delay(100);check('停用组保留条目',await js(`document.querySelector('[aria-label="启用路由组 会话稳定组"]').getAttribute('aria-checked')==='false'`));await click('启用路由组 会话稳定组');await delay(100);
 if(mode==='software'){
  await click('关闭设置');await js(`document.querySelectorAll('.nav-item')[1].click()`);await wait(`!!document.querySelector('article.proj-card')`);await js(`document.querySelector('article.proj-card').click()`);await wait(`!!document.querySelector('.chat-panel')`);await click('新会话');await delay(300);
  await js(`document.querySelector('.chat-panel [data-chat-overlay-trigger="model"]').click()`);await wait(`!!document.querySelector('.chat-provider-row')`);
  await js(`(()=>{const b=[...document.querySelectorAll('.chat-provider-row')].find(e=>e.textContent.includes('路由组'));if(!b)throw Error('没有路由组供应商');b.click();})()`);
  await wait(`document.querySelector('.chat-model-list').innerText.includes('会话稳定组')`);await shot('04a-model-picker-route');
  await js(`document.querySelector('.chat-model-row').click()`);await delay(250);await js(`document.querySelector('[aria-label="关闭模型选择"]')?.click()`);
  check('模型选择列出并保存路由组身份',await js(`document.querySelector('.chat-panel [data-chat-overlay-trigger="model"]').innerText.includes('路由组')&&document.querySelector('.chat-panel [data-chat-overlay-trigger="model"]').innerText.includes('会话稳定组')`));
  await js(`document.querySelector('.chat-panel [data-chat-overlay-trigger="cli"]').click()`);await wait(`!!document.querySelector('.chat-cli-pop')`);await js(`(()=>{const a=[...document.querySelectorAll('.chat-cli-pop .chat-menu-row')];a[a.length-1].click()})()`);await click('模型路由');await wait(`!!document.querySelector('.routing-card')`);
 }
 if(mode==='design')await js(`document.querySelector('[data-routing="edit"]').click()`);else await click('编辑路由组 会话稳定组');
 // 长列表夹具扩展不改变真实供应商，不调用任何真实网络端点。
 if(mode==='design')await js(`(()=>{const p=UI.D.settings.providers[0],template=p.models[0];for(let i=0;i<25;i++)p.models.push({...structuredClone(template),id:'route-extra-'+i,name:'演示模型 '+(i+1),modalities:['文本']});Screens.refreshSettings();})()`);
 else{await js(`window.__CR118_FIXTURE__.seedLongList();window.dispatchEvent(new Event('app:settings-changed'))`);await delay(350);}
 for(let i=0;i<16;i++){const value=await js(`(()=>{const a=[...document.querySelectorAll('[aria-label="添加已配置模型"] option:not([value=""]):not([disabled])')];return (a.find(e=>e.textContent.includes('TierFlow'))||a[0]).value})()`);await set('[aria-label="添加已配置模型"]',value);await click('添加模型');await delay(40);}
 await wait(`document.querySelectorAll('.routing-member').length===18`);
 await delay(900);
 const metrics=()=>js(`(()=>{const m=document.querySelector('.routing-members'),p=m.closest('.set-scroll')||m.closest('.set-body'),cs=getComputedStyle(m);return{top:m.scrollTop,overflow:m.scrollHeight>m.clientHeight,active:m.classList.contains('scrollbar-active'),color:cs.scrollbarColor,width:m.getBoundingClientRect().width,offset:m.offsetWidth,client:m.clientWidth,parentActive:p?.classList.contains('scrollbar-active'),name:document.querySelector('[aria-label="路由组名称"]').value,selection:document.querySelector('[aria-label="路由组名称"]').selectionStart,sameNode:document.querySelector('[aria-label="路由组名称"]')===window.__cr118input}})()`);
 let m=await metrics();check('长列表静止隐藏且允许原生滚动',m.overflow&&!m.active&&m.color.includes('0, 0, 0, 0'),m);await shot('05-scroll-idle');
 const box=await js(`(()=>{const r=document.querySelector('.routing-members').getBoundingClientRect();return{x:r.x+r.width/2,y:r.y+r.height/2}})()`);
 await cdp('Input.dispatchMouseEvent',{type:'mouseMoved',...box});await delay(180);check('悬停不显示',!(await metrics()).active);
 await js(`(()=>{const e=document.querySelector('[aria-label="路由组名称"]');e.focus();e.setSelectionRange(1,3);window.__cr118input=e})()`);
 await cdp('Input.dispatchMouseEvent',{type:'mouseWheel',...box,deltaX:0,deltaY:110});await delay(100);m=await metrics();check('实际滚动显示且嵌套隔离',m.top>0&&m.active&&!m.parentActive,m);await shot('06-scroll-active');
 await delay(400);await cdp('Input.dispatchMouseEvent',{type:'mouseWheel',...box,deltaX:0,deltaY:110});await delay(400);m=await metrics();check('连续滚动保持显示与选区',m.active&&m.name==='会话稳定组'&&m.selection===1&&m.sameNode,m);await shot('07-scroll-continuous');
 await delay(900);m=await metrics();check('停止后隐藏且宽度不变',!m.active&&m.width===result.checks.find(c=>c.name==='长列表静止隐藏且允许原生滚动').detail.width&&m.selection===1&&m.sameNode,m);await shot('08-scroll-stopped');
 if(mode==='design')await js(`(()=>{const member=CR118.state.groups[0].members[0];UI.D.settings.providers.find(p=>p.id===member.providerId).enabled=false;Screens.refreshSettings()})()`);else{await js(`window.__CR118_FIXTURE__.invalidateFirstMember();window.dispatchEvent(new Event('app:settings-changed'))`);await delay(250);}
 check('失效成员保留引用并明确提示',await js(`document.querySelector('.routing-members').innerText.includes('已失效，请检查模型管理')&&document.querySelectorAll('.routing-member').length===18`));await js(`document.querySelector('.routing-members').scrollTop=0`);await delay(900);await shot('08a-invalid-member');
 await js(`document.documentElement.dataset.theme='dark'`);await shot('09-editor-dark');await js(`document.documentElement.dataset.theme='light'`);
 await cdp('Emulation.setDeviceMetricsOverride',{width:900,height:900,deviceScaleFactor:1,mobile:false});await delay(100);await shot('10-editor-900');
 await cdp('Emulation.setDeviceMetricsOverride',{width:390,height:844,deviceScaleFactor:1,mobile:false});await delay(150);await shot('11-editor-390');
 check('窄屏无页面横向溢出',await js(`document.documentElement.scrollWidth<=innerWidth+1`));
 await cdp('Emulation.setDeviceMetricsOverride',{width:1440,height:900,deviceScaleFactor:1,mobile:false});await click('取消');await click('删除路由组 会话稳定组');await shot('12-delete-confirm');
 await click('确认');await wait(`document.querySelector('.routing-page').innerText.includes('尚无路由组')`);check('删除后恢复空态',true);
 if(mode==='software'){
  await js(`window.__CR118_FIXTURE__.seedRouteList();window.dispatchEvent(new Event('app:settings-changed'))`);await delay(200);await click('关闭设置');
  await js(`document.querySelector('.chat-panel [data-chat-overlay-trigger="model"]').click()`);await wait(`!!document.querySelector('.chat-provider-row')`);await js(`[...document.querySelectorAll('.chat-provider-row')].find(e=>e.textContent.includes('路由组')).click()`);
 }else{
  await js(`(()=>{UI.D.settings.providers[0].enabled=true;const m=CR118.options().find(m=>m.providerId===UI.D.settings.providers[0].id&&m.valid);for(let i=0;i<35;i++)CR118.state.groups.push({id:'route-list-'+i,name:'长列表路由 '+(i+1),enabled:true,strategy:'order',members:[{providerId:m.providerId,modelId:m.modelId}]});document.querySelector('.settings-close').click();UI.openWindow('project','PRJ-1042','预约服务');UI.store.aiOpen=true;UI.store.projectTab='requirements';UI.render();})()`);
  await js(`document.querySelector('#ai-anchor-model').click()`);await wait(`!!document.querySelector('.model-providers .provider-row[data-name="路由组"]')`);await js(`document.querySelector('.model-providers .provider-row[data-name="路由组"]').click()`);
 }
 const listSelector=mode==='software'?'.chat-model-list':'.model-list';
 await wait(`document.querySelector(${JSON.stringify(listSelector)})?.scrollHeight>document.querySelector(${JSON.stringify(listSelector)})?.clientHeight`);await delay(900);
 const listState=()=>js(`(()=>{const e=document.querySelector(${JSON.stringify(listSelector)});return{top:e.scrollTop,active:e.classList.contains('scrollbar-active'),color:getComputedStyle(e).scrollbarColor,width:e.getBoundingClientRect().width}})()`);
 let ls=await listState();const originalWidth=ls.width;check('模型长清单静止隐藏',!ls.active&&ls.color.includes('0, 0, 0, 0'),ls);await shot('13-picker-scroll-idle');
 const lb=await js(`(()=>{const r=document.querySelector(${JSON.stringify(listSelector)}).getBoundingClientRect();return{x:r.x+r.width/2,y:r.y+r.height/2}})()`);
 await cdp('Input.dispatchMouseEvent',{type:'mouseMoved',...lb});await delay(150);check('模型长清单悬停不唤醒',!(await listState()).active);
 await cdp('Input.dispatchMouseEvent',{type:'mouseWheel',...lb,deltaX:0,deltaY:100});await delay(80);ls=await listState();check('模型长清单实际滚动显示',ls.active&&ls.top>0,ls);await shot('14-picker-scroll-active');
 await delay(400);await cdp('Input.dispatchMouseEvent',{type:'mouseWheel',...lb,deltaX:0,deltaY:100});await delay(400);check('模型长清单连续滚动保持', (await listState()).active);await shot('15-picker-scroll-continuous');
 await delay(900);ls=await listState();check('模型长清单停止隐藏且宽度保持',!ls.active&&ls.width===originalWidth,ls);await shot('16-picker-scroll-stopped');
 await js(`document.documentElement.dataset.theme='dark'`);await shot('17-picker-dark');
 result.environment.chrome=(await cdp('Browser.getVersion')).product;result.environment.date=new Date().toISOString();
}catch(e){result.errors.push(String(e.stack||e));}finally{socket?.close();chrome.kill();await writeFile(join(OUT,'results.json'),JSON.stringify(result,null,2)+'\n');console.log(JSON.stringify({mode,passed:result.checks.filter(c=>c.pass).length,total:result.checks.length,errors:result.errors}));if(result.errors.length||result.checks.some(c=>!c.pass))process.exitCode=1;}

