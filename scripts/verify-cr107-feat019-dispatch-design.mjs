import { spawn } from 'node:child_process';
import { mkdtemp, mkdir, readFile, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { setTimeout as wait } from 'node:timers/promises';
import { pathToFileURL } from 'node:url';

const out = 'docs/Test/screenshots/cr107-feat019-dispatch-design';
await mkdir(out,{recursive:true});
const profile = await mkdtemp(join(tmpdir(),'nc-dispatch-design-'));
const edge = spawn('C:/Program Files (x86)/Microsoft/Edge/Application/msedge.exe',[
  '--headless=new','--disable-gpu','--no-first-run','--disable-background-networking','--remote-debugging-port=0',`--user-data-dir=${profile}`,'about:blank',
],{stdio:'ignore',windowsHide:true});
const checks = [], exceptions = [], dynamic = [], artifacts = [], pending = new Map();
let ws, sequence=0, product;
try {
  let port;
  for(let i=0;i<80&&!port;i++) {
    try { port=Number((await readFile(join(profile,'DevToolsActivePort'),'utf8')).split('\n')[0]); }
    catch { await wait(100); }
  }
  const pages=await(await fetch(`http://127.0.0.1:${port}/json/list`)).json();
  ws=new WebSocket(pages.find(item=>item.type==='page').webSocketDebuggerUrl);
  ws.addEventListener('message',({data})=>{
    const msg=JSON.parse(data);
    if(msg.id) { pending.get(msg.id)?.(msg);pending.delete(msg.id); }
    if(msg.method==='Runtime.exceptionThrown') exceptions.push(msg.params.exceptionDetails.exception?.description||msg.params.exceptionDetails.text);
  });
  await new Promise((resolve,reject)=>{ws.addEventListener('open',resolve,{once:true});ws.addEventListener('error',reject,{once:true});});
  const cdp=(method,params={})=>new Promise((resolve,reject)=>{
    const id=++sequence, timeout=setTimeout(()=>reject(Error(method+' timeout')),12000);
    pending.set(id,msg=>{clearTimeout(timeout);msg.error?reject(Error(JSON.stringify(msg.error))):resolve(msg.result);});
    ws.send(JSON.stringify({id,method,params}));
  });
  const js=async expression=>{
    const result=await cdp('Runtime.evaluate',{expression,returnByValue:true,awaitPromise:true});
    if(result.exceptionDetails) throw Error(result.exceptionDetails.exception?.description||result.exceptionDetails.text);
    return result.result.value;
  };
  const check=(ok,label)=>{checks.push({label,passed:!!ok});if(!ok)throw Error(label);};
  const until=async (expr,label=expr)=>{
    for(let attempt=0;attempt<65;attempt++){if(await js(expr))return;await wait(30);}
    throw Error('Timeout: '+label);
  };
  const $=id=>`document.getElementById(${JSON.stringify(id)})`;
  const click=id=>js(`${$(id)}.click()`);
  const change=(id,value,input=false)=>js(`(()=>{ const el=${$(id)};el.value=${JSON.stringify(value)};el.dispatchEvent(new Event(${JSON.stringify(input?'input':'change')},{bubbles:true}));})()`);
  const read=(id,text)=>js(`${$(id)}?.innerText.includes(${JSON.stringify(text)})`);
  const disabled=id=>js(`${$(id)}?.disabled===true`);
  const shot=async name=>{
    const result=await cdp('Page.captureScreenshot',{format:'png'});
    const path=join(out,name+'.png');await writeFile(path,Buffer.from(result.data,'base64'));artifacts.push(path);
  };
  const escape=async ()=>{
    await cdp('Input.dispatchKeyEvent',{type:'rawKeyDown',key:'Escape',code:'Escape',windowsVirtualKeyCode:27});
    await cdp('Input.dispatchKeyEvent',{type:'keyUp',key:'Escape',code:'Escape',windowsVirtualKeyCode:27});
    await until(`!${$('dispatch-dialog')}.open`);
  };
  const open=async (target='feature',ready='prepare')=>{
    await js(`${$(`open-${target}`)}.focus()`);
    await click(`open-${target}`);
    await until(`Boolean(${$(ready)})`);
  };
  const applyDraft=async ({execute='041',scopeStory=false}={})=>{
    if(!scopeStory) await change('mode-STORY-'+execute,'execute');
    const postponed=execute==='041'?'059':'041';
    await change('mode-STORY-'+postponed,'deferred');await change('reason-STORY-'+postponed,'依据 DEMO-27：后续单独处理',true);
    await change('mode-STORY-068','notReady');await change('reason-STORY-068','设计正在评审，尚未就绪',true);
  };
  const submit=async target=>{
    await click('acknowledge');await click('prepare');
    await until(`Boolean(${$(target)})`);
  };
  const observe=id=>js(`(()=>{const el=${$(id)},rect=el.getBoundingClientRect(),field=${$('reason-STORY-059')};return {
    x:rect.left,y:rect.top,w:rect.width,h:rect.height,top:el.scrollTop,max:el.scrollHeight-el.clientHeight,gutter:el.offsetWidth-el.clientWidth,
    color:getComputedStyle(el).scrollbarColor,outer:${$('dispatch-main')}.scrollTop,nested:${$('dispatch-evidence')}.scrollTop,
    focus:document.activeElement?.id,value:field.value,start:field.selectionStart,end:field.selectionEnd,
    overflow:document.documentElement.scrollWidth>innerWidth||${$('dispatch-main')}.scrollWidth>${$('dispatch-main')}.clientWidth,
  };})()`);
  const scroll=async (id, name, outer) => {
    const initial=await observe(id);
    check(initial.max>100&&!initial.overflow&&initial.color.startsWith('rgba(0, 0, 0, 0)'),name+' starts hidden, no horizontal overflow');
    const x=Math.floor(initial.x+(outer?5:initial.w*.55)), y=Math.floor(initial.y+(outer?25:32));
    await cdp('Input.dispatchMouseEvent',{type:'mouseMoved',x,y});await wait(60);
    const hover=await observe(id);check(hover.top===initial.top&&hover.color===initial.color,name+' hover does not wake scrollbar');
    await shot(name+'-initial');
    const send=()=>cdp('Input.dispatchMouseEvent',{type:'mouseWheel',x,y,deltaX:0,deltaY:124});
    await send();await until(`${$(id)}.scrollTop>${initial.top}`);await wait(100);
    const active=await observe(id);check(active.color!==initial.color,name+' physical wheel displays thumb');await shot(name+'-active');
    await wait(220);await send();await until(`${$(id)}.scrollTop>${active.top}`);await wait(420);
    const continuous=await observe(id);check(continuous.color===active.color,name+' consecutive scroll resets delay');await shot(name+'-continuous');
    await wait(430);const idle=await observe(id);await shot(name+'-idle');
    check(idle.color===initial.color&&initial.w===idle.w&&initial.x===idle.x&&initial.gutter===idle.gutter&&continuous.top===idle.top,name+' stops and hides without moving layout or position');
    const unaffected=outer?'nested':'outer';
    check(initial[unaffected]===idle[unaffected]&&initial.focus===idle.focus&&initial.value===idle.value&&initial.start===idle.start&&initial.end===idle.end,name+' isolates scrolling and preserves draft, focus and selection');
    dynamic.push({name,initial,hover,active,continuous,idle});
  };
  const direct=pathToFileURL(join(process.cwd(),'docs/UI/task-execution-status/dispatch/index.html')).href;
  const entry=pathToFileURL(join(process.cwd(),'docs/UI/仿真原型UI.html')).href;
  const navigate=async (width,height,theme,useEntry=false)=>{
    await cdp('Emulation.setDeviceMetricsOverride',{width,height,deviceScaleFactor:1,mobile:false});
    await cdp('Page.navigate',{url:`${useEntry?entry:direct}?${useEntry?'design=cr107-dispatch-preparation&':''}theme=${theme}`});
    await until(`document.readyState==='complete' && Boolean(${$('open-feature')}) && document.documentElement.dataset.theme===${JSON.stringify(theme)}`);
  };
  product=(await cdp('Browser.getVersion')).product;
  await cdp('Runtime.enable');await cdp('Page.enable');
  for(const [width,height] of [[1280,720],[390,844]])for(const theme of ['light','dark']){
    const name=`${theme}-${width}`;
    await navigate(width,height,theme,process.argv.includes('--public-entry'));
    await open();
    check(await disabled('prepare'),name+' cannot prepare without every Story reviewed');
    check(await js(`${$('dispatch-dialog')}.getBoundingClientRect().width<=innerWidth-23`),name+' fits viewport');
    await applyDraft();
    check(await disabled('prepare')&&!(await disabled('acknowledge')),name+' review acknowledgement independent');
    await js(`${$('reason-STORY-059')}.focus({preventScroll:true});${$('reason-STORY-059')}.setSelectionRange(0,5)`);
    await scroll('dispatch-main',`${name}-modal`,true);
    await js(`${$('dispatch-evidence')}.scrollIntoView({block:'center'});${$('dispatch-evidence')}.scrollTop=0`);await wait(770);
    await scroll('dispatch-evidence',`${name}-evidence`,false);
    await js(`document.querySelector('.dispatch-source summary').click()`);
    check(await js(`document.querySelector('.dispatch-source').open && document.querySelector('.dispatch-source-content').innerText.includes('DesignDemo') && document.querySelector('.dispatch-source-content pre').innerText.includes('- AC-STORY-041-01：')`),name+' compact relative source expands to full original and path');
    await js(`document.getElementById('dispatch-evidence').scrollIntoView({block:'center'}); document.getElementById('dispatch-evidence').scrollTop=0`);await wait(770);
    await shot(`${name}-expanded-source`);await js(`document.querySelector('.dispatch-source summary').click()`);
    await escape();await until(`document.activeElement.id==='open-feature'`);
    await open();
    check(await js(`${$('reason-STORY-059')}.value.includes('DEMO-27') && ${$('mode-STORY-041')}.value==='execute'`),name+' Escape restores opener and same scope retains draft');
    await submit('receipt-title');
    check(await read('dispatch-main','工作包待确认')&&await read('dispatch-main','没有确认工作包、冻结计划、授予权限或启动执行')&&await read('dispatch-main','STORY-041')&&await read('dispatch-main','义务映射'),name+' receipt distinguishes preparation from later actions and retains coverage');
    await shot(`${name}-receipt`);await escape();
  }
  await navigate(390,844,'light',process.argv.includes('--public-entry'));
  await open('epic','scope-blocker');check(await read('scope-blocker','不能合并多个特性')&&!(await js(`Boolean(${$('prepare')})`)),'Epic never offers combined preparation');await shot('light-390-epic');await escape();
  await open('STORY-041');
  check(await js(`${$('mode-STORY-041')}.value==='execute' && ${$('mode-STORY-059')}.querySelector('[value=execute]').disabled && document.querySelectorAll('.dispatch-story').length===3`),'Story path restricts execution but keeps full Feature denominator');
  await applyDraft({scopeStory:true});
  await change('reason-STORY-059','汉'.repeat(670),true);
  check(await disabled('acknowledge')&&await read('review-issues','2000 字节'),'UTF-8 reason limit blocks invalid premise');
  await change('reason-STORY-059','范围外，延期',true);await submit('receipt-title');
  check(await read('dispatch-main','STORY-041')&&!(await read('dispatch-main','STORY-059')),'Story receipt creates one task only');await escape();
  await open('STORY-068');check(await disabled('prepare')&&await read('review-issues','尚未就绪'),'Non-ready selected Story cannot execute');await escape();
  for(const [fixture,text] of [['methods','缺少唯一验证方法'],['baseline','未提交变更'],['incomplete','权威源不完整']]){
    await change('fixture',fixture);await open();await applyDraft();
    check(await disabled('prepare')&&await disabled('acknowledge')&&await read('review-issues',text),fixture+' displays actionable gate');
    await js(`${$('review-issues')}.scrollIntoView({block:'end'})`);await shot(`light-390-${fixture}`);
    if(fixture==='methods'){
      check(await read('method-AC-STORY-041-01','缺少验证方法')&&await read('method-SC-DEMO-E19-101','不唯一'),'Method error keeps exact obligation and reason visible');
      await change('mode-STORY-041','deferred');await change('reason-STORY-041','另期处理',true);await change('mode-STORY-059','execute');
      check(!(await disabled('acknowledge'))&&await read('obligation-tag-AC-STORY-041-01','本次不适用'),'Non-executed obligations stay visible without blocking selected Story');
    }
    await escape();
  }
  await change('fixture','readError');await open('feature','dispatch-error');check(await read('dispatch-error','未准备批次'),'Read error does not report preparation');
  await click('recheck');await until(`Boolean(${$('prepare')})`);check(await disabled('prepare'),'Explicit read retry returns unreviewed preview');await escape();
  await change('fixture','changed');await open();await applyDraft();const before=await js(`${$('source-hash')}.textContent`);
  await submit('dispatch-error');check(await read('dispatch-error','请重新预检')&&!(await js(`Boolean(${$('open-tasks')})`)),'Source or baseline drift prevents receipt');await shot('light-390-changed');
  await click('recheck');await until(`Boolean(${$('prepare')})`);
  check(before!==await js(`${$('source-hash')}.textContent`)&&await disabled('prepare')&&await js(`${$('reason-STORY-059')}.value.includes('DEMO-27')`),'Recheck renders new fingerprint, keeps reason draft and resets acknowledgement');await escape();
  await change('fixture','denied');await open();await applyDraft();await submit('dispatch-error');check(await read('dispatch-error','当前窗口无权')&&!(await js(`Boolean(${$('open-tasks')})`)),'Permission failure offers no fabricated receipt');await escape();
  await change('fixture','active');await open();await applyDraft();await submit('dispatch-error');check(await read('dispatch-error','STORY-041 已有关联活动任务')&&!(await js(`Boolean(${$('open-tasks')})`)),'Active Story reveals existing task without creating a second batch');await shot('light-390-active');await escape();
  await change('fixture','unknown');await open();await applyDraft();await submit('resolve');
  check(await read('dispatch-main','原请求键、基线、来源指纹和完整 Story 处置重送相同内容')&&!(await js(`Boolean(${$('prepare')})`)),'Unknown response keeps original request and offers no second submission');await shot('light-390-unknown');
  const original=await js(`${$('original-request')}.textContent`);
  await escape();await cdp('Page.reload');await until(`document.readyState==='complete' && Boolean(${$('open-feature')}) && !${$('dispatch-dialog')}.open`);
  await open('STORY-059','resolve');
  check(await read('dispatch-main','已从本机恢复原请求')&&await read('dispatch-main','原提交的范围和完整内容')&&await read('dispatch-main','FEAT-019 · STORY-041')&&original===await js(`${$('original-request')}.textContent`)&&!(await js(`Boolean(${$('prepare')})`)),'Reload and another Story restore the original locked request through source drift');await shot('light-390-unknown-reopened');
  await click('resolve');await until(`Boolean(${$('receipt-title')})`);
  check(await read('dispatch-main','batch-00000000-0000-4000-8000-000000000001'),'Explicit original request reconciliation keeps first request identity');
  await escape();await change('fixture','storageFailure');await open();await applyDraft();await submit('dispatch-error');
  check(await read('dispatch-error','无法在本机保存原请求，本次未发送')&&!(await js(`Boolean(${$('open-tasks')})`)),'Storage write failure leaves no submission or receipt');await shot('light-390-storage-failure');await escape();
  await change('fixture','storageInvalid');await open('feature','dispatch-error');
  check(await read('dispatch-error','不兼容')&&!(await js(`Boolean(${$('prepare')}) || Boolean(${$('resolve')})`)),'Unrecoverable stored record blocks both new submission and replay');await click('recheck');await until(`Boolean(${$('dispatch-error')})`);await shot('light-390-storage-invalid');
  check(exceptions.length===0,'No uncaught browser exceptions');
} finally {
  const result={product,passed:checks.filter(item=>item.passed).length,total:checks.length,exceptions,checks,dynamic,artifacts};
  await writeFile('docs/Test/cr107-feat019-dispatch-design-result.json',JSON.stringify(result,null,2)+'\n');
  console.log(JSON.stringify({product,passed:result.passed,total:result.total,dynamic:dynamic.length,screenshots:artifacts.length,exceptions:exceptions.length}));
  ws?.close();edge.kill();
}
