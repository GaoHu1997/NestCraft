// STORY-119: real engines/editor in isolated browser, plus the independent UI design.
import { spawn } from 'node:child_process';
import { mkdirSync, writeFileSync } from 'node:fs';
import { resolve, join } from 'node:path';
import { tmpdir } from 'node:os';
const out=resolve('docs/Test/screenshots/story119');mkdirSync(out,{recursive:true});
const edge=spawn('C:/Program Files (x86)/Microsoft/Edge/Application/msedge.exe',['--headless=new','--remote-debugging-port=9519','--remote-allow-origins=*',`--user-data-dir=${join(tmpdir(),'nestcraft-story119-'+Date.now())}`,'--no-first-run','--disable-extensions','about:blank'],{stdio:'ignore'});
const wait=ms=>new Promise(r=>setTimeout(r,ms));let ws;
for(let i=0;i<80;i++){try{const pages=await(await fetch('http://127.0.0.1:9519/json/list')).json();ws=new WebSocket(pages.find(p=>p.type==='page').webSocketDebuggerUrl);break}catch{}await wait(150)}
if(!ws)throw new Error('browser unavailable');await new Promise(r=>ws.addEventListener('open',r,{once:true}));
let serial=0;const pending=new Map(),errors=[],checks=[];
ws.addEventListener('message',e=>{const m=JSON.parse(e.data);if(m.id){pending.get(m.id)?.(m);pending.delete(m.id)}if(m.method==='Runtime.exceptionThrown')errors.push(m.params.exceptionDetails.exception?.description||m.params.exceptionDetails.text);if(m.method==='Log.entryAdded'&&m.params.entry.level==='error')console.log('BROWSER',m.params.entry.text,m.params.entry.url||'')});
const send=(method,params={})=>new Promise((res,rej)=>{const id=++serial;pending.set(id,m=>m.error?rej(new Error(m.error.message)):res(m.result));ws.send(JSON.stringify({id,method,params}))});
const js=async expression=>{const r=await send('Runtime.evaluate',{expression,awaitPromise:true,returnByValue:true});if(r.exceptionDetails)throw new Error(r.exceptionDetails.exception?.description||'JS error');return r.result.value};
const check=(name,ok,detail)=>{checks.push({name,ok:!!ok,detail});console.log(`${ok?'PASS':'FAIL'} ${name}${detail?' '+JSON.stringify(detail):''}`)};
const shot=async name=>{const r=await send('Page.captureScreenshot',{format:'png'});writeFileSync(join(out,name+'.png'),Buffer.from(r.data,'base64'))};
const viewport=(width,height)=>send('Emulation.setDeviceMetricsOverride',{width,height,deviceScaleFactor:1,mobile:false});
const nav=async path=>{await send('Page.navigate',{url:'http://127.0.0.1:1420/'+path});await wait(1500)};
await send('Page.enable');await send('Runtime.enable');await send('Log.enable');
try {
  for(const [width,height] of [[1440,900],[1100,700],[390,844]]){
    await viewport(width,height);await nav('docs/UI/knowledge-diagrams/index.html');
    check(`design ${width} initialized`,await js(`document.querySelectorAll('#diagram [data-node]').length===5`));
    await shot(`design-${width}-light-mind`);
    await js(`document.getElementById('theme').click();document.querySelector('[data-file="flow"]').click()`);await wait(150);await shot(`design-${width}-dark-flow`);
  }
  if(process.argv.includes('--design-only')){check('design JS errors',errors.length===0,errors);}
  else {
    await viewport(1440,900);await nav('docs/Test/story119-harness.html');
    for(let i=0;i<40;i++){if(await js('typeof window.runEngineChecks === "function"'))break;await wait(300)}
    check('real editor ready',await js(`!!document.querySelector('.kd-canvas svg')`));
    // Run the underlying production engine for deterministic, full data checks.
    check('engine module suite',await js(`window.runEngineChecks().then(x=>{window.engineResults=x;return x.every(r=>r.ok)})`),await js('window.engineResults'));
    for(const kind of ['mind','flow']){writeFileSync(join(out,`export-${kind}.svg`),await js(`window.${kind}Svg`));writeFileSync(join(out,`export-${kind}.png`),Buffer.from(await js(`window.${kind}Png`),'base64'));}
    await nav('docs/Test/story119-harness.html');await wait(1500);
    await js(`Array.from(document.querySelectorAll('button')).find(b=>b.textContent.includes('添加节点')).click()`);await wait(500);
    check('brain add retains draft',await js(`window.diagramHarness.draft?.includes('新分支')`));
    await shot('software-1440-light-mind-dirty');
    await js(`Array.from(document.querySelectorAll('button')).find(b=>b.textContent==='保存').click()`);await wait(200);
    check('save callback current JSON',await js(`!!window.diagramHarness.saved&&window.diagramHarness.saved===window.diagramHarness.draftAtSave`));
    await js('window.diagramHarness.reopen()');await wait(700);
    check('reopen preserves nodes',await js(`document.querySelector('.kd-foot').textContent.includes('2 个节点')`));
    await js(`window.diagramHarness.failSave=true;Array.from(document.querySelectorAll('button')).find(b=>b.textContent.includes('添加节点')).click()`);await wait(400);
    await js(`Array.from(document.querySelectorAll('button')).find(b=>b.textContent==='保存').click()`);await wait(150);
    check('failed save preserves draft',await js(`!!window.diagramHarness.draft&&document.querySelector('.kd-status').textContent.includes('未保存')&&document.querySelector('.kd-feedback').textContent.includes('基线冲突')`));
    await shot('software-conflict');
    await js(`window.diagramHarness.flow()`);await wait(1500);await shot('software-1440-light-flow');
    await js(`document.documentElement.dataset.theme='dark'`);await wait(150);await shot('software-1440-dark-flow');
    await viewport(390,844);await wait(250);await shot('software-390-dark-flow');
    await js(`Array.from(document.querySelectorAll('button')).find(b=>b.textContent.includes('添加节点')).click()`);await wait(300);
    const before=await js(`(()=>{const p=document.querySelector('.kd-properties');p.style.height='140px';const i=p.querySelector('input');if(i){i.focus();i.value='滚动保留';i.setSelectionRange(1,3)}return {width:p.clientWidth,active:p.classList.contains('scrollbar-active'),height:p.clientHeight,scrollHeight:p.scrollHeight}})()`);
    await wait(800);check('scroll idle hidden',await js(`!document.querySelector('.kd-properties').classList.contains('scrollbar-active')`));
    await js(`document.querySelector('.kd-properties').scrollTop=60`);await wait(100);
    check('scroll only target active',await js(`document.querySelector('.kd-properties').classList.contains('scrollbar-active')&&!document.querySelector('.kd-editor').classList.contains('scrollbar-active')`),await js(`({panel:document.querySelector('.kd-properties').className,editor:document.querySelector('.kd-editor').className})`));
    await shot('software-scroll-active');
    await wait(450);await js(`document.querySelector('.kd-properties').scrollTop=90`);await wait(400);
    check('continuous scroll active',await js(`document.querySelector('.kd-properties').classList.contains('scrollbar-active')`));
    await wait(400);await shot('software-scroll-idle');
    check('scroll hide maintains input/layout',await js(`(()=>{const p=document.querySelector('.kd-properties'),i=p.querySelector('input');return !p.classList.contains('scrollbar-active')&&p.clientWidth===${before.width}&&(!i||i.value==='滚动保留'&&i.selectionStart===1&&i.selectionEnd===3)})()`));
    await js(`document.querySelector('.kd-properties').style.height=''`);
    await viewport(1100,700);await wait(250);await shot('software-1100-dark-flow');
    await js('window.diagramHarness.readonly()');await wait(500);
    check('readonly edits disabled',await js(`document.querySelector('.kd-toolbar .primary').disabled&&document.querySelector('.kd-status').textContent.includes('只读')`));await shot('software-readonly');
    await js('window.diagramHarness.invalid()');await wait(150);check('invalid fails closed',await js(`document.querySelector('.kd-feedback').textContent.includes('无法打开')&&!document.querySelector('.kd-canvas')`));await shot('software-invalid');
    await viewport(1440,900);await js(`document.documentElement.dataset.theme='light';window.diagramHarness.paired()`);await wait(700);await shot('software-1440-paired-mind');
    check('runtime exceptions',errors.length===0,errors);
  }
} catch(e){check('suite exception',false,String(e));await shot('failure')}
finally{writeFileSync(resolve(`docs/Test/story119-${process.argv.includes('--design-only')?'design':'browser'}.json`),JSON.stringify({checks,errors},null,2));ws.close();edge.kill()}
if(checks.some(c=>!c.ok))process.exitCode=1;
