// CR-142 WAIT-13 probe: single opaque wait layer over the ONLYOFFICE opening splash; wait ends at document-ready.
// Usage: node scripts/probe-cr142-wait-layer.mjs <candidate.exe> <base> --sha256=<reviewed>
import fs from 'node:fs';
import path from 'node:path';
import net from 'node:net';
import {spawn} from 'node:child_process';
import {createHash} from 'node:crypto';
const candidate=path.resolve(process.argv[2]??'');
const base=path.resolve(process.argv[3]??'docs/tmp/cr142-story180-desktop');
const sha=b=>createHash('sha256').update(b).digest('hex');
const shaFile=p=>sha(fs.readFileSync(p));
const expected=process.argv.find(a=>a.startsWith('--sha256='))?.slice(9)??'';
if(!fs.statSync(candidate).isFile())throw Error('candidate required');
if(!/^[a-f\d]{64}$/i.test(expected)||shaFile(candidate)!==expected.toLowerCase())throw Error('candidate hash mismatch');
if(!base.toLowerCase().startsWith(path.resolve('docs/tmp/cr142-story180-').toLowerCase()))throw Error('isolation base required');
const out=path.resolve('docs/Test/evidence-cr142/wait-layer/'+new Date().toISOString().replace(/[:.]/g,'-'));fs.mkdirSync(out,{recursive:true});
let browser,app,page,invoke;const report={startedAt:new Date().toISOString(),candidateSha256:shaFile(candidate),base,checks:[],errors:[]};const save=()=>fs.writeFileSync(path.join(out,'result.json'),JSON.stringify(report,null,2));
const pause=ms=>new Promise(r=>setTimeout(r,ms));
async function until(fn,label,ms=120000){const end=Date.now()+ms;while(Date.now()<end){const v=await fn();if(v)return v;await pause(100);}throw Error('timeout '+label);}
let pw;try{pw=await import('playwright');}catch{pw=await import('file:///C:/Users/gaohu/AppData/Local/npm-cache/_npx/e41f203b7505f1fb/node_modules/playwright/index.mjs');}
const port=await new Promise(r=>{const s=net.createServer();s.listen(0,'127.0.0.1',()=>{const p=s.address().port;s.close(()=>r(p));});});
const env={...process.env};for(const k of Object.keys(env))if(/^(SMOKE_|TAURI_SMOKE$|WEBVIEW2_|NESTCRAFT_|OPENAI_|ANTHROPIC_|CLAUDE_|CODEX_|XAI_|GROK_|TIERFLOW_|AGENT_WORKBENCH_|HTTP_PROXY$|HTTPS_PROXY$|ALL_PROXY$|NO_PROXY$)/i.test(k))delete env[k];
const webviewDir=path.join(base,'webview-wait-'+Date.now());fs.mkdirSync(webviewDir,{recursive:true});Object.assign(env,{APPDATA:path.join(base,'roaming'),LOCALAPPDATA:path.join(base,'local'),TEMP:path.join(base,'temp'),TMP:path.join(base,'temp'),TAURI_SMOKE:'1',SMOKE_KEEP_DB:'1',WEBVIEW2_USER_DATA_FOLDER:webviewDir,WEBVIEW2_ADDITIONAL_BROWSER_ARGUMENTS:`--remote-debugging-port=${port} --remote-allow-origins=*`});
try{
  const exe=path.join(base,'agent-workbench.exe');fs.copyFileSync(candidate,exe);if(shaFile(exe)!==report.candidateSha256)throw Error('copy mismatch');
  app=spawn(exe,[],{cwd:base,windowsHide:true,stdio:['ignore',fs.openSync(path.join(out,'app-stdout.log'),'a'),fs.openSync(path.join(out,'app-stderr.log'),'a')]});report.pid=app.pid;report.port=port;save();
  await until(async()=>{try{browser=await pw.chromium.connectOverCDP(`http://127.0.0.1:${port}`,{timeout:1000});return true;}catch{return false;}},'cdp');
  page=await until(async()=>browser.contexts().flatMap(c=>c.pages()).find(p=>p.url().includes('tauri.localhost')),'page');
  page.on('pageerror',e=>report.errors.push(e.message));
  await page.waitForFunction(()=>window.__TAURI_INTERNALS__?.invoke&&document.querySelector('.nav-item'),null,{timeout:90000});
  invoke=(cmd,args={})=>page.evaluate(([c,a])=>window.__TAURI_INTERNALS__.invoke(c,a),[cmd,args]);
  report.appData=await invoke('app_data_dir');
  if(path.resolve(report.appData).toLowerCase()!==path.join(base,'data').toLowerCase())throw Error('data root not isolated');
  report.checks.push({name:'isolation',passed:true});
  let lastStart=0;await until(async()=>{const s=await invoke('kb_onlyoffice_state');if(!s.running){if(s.phase!=='starting'&&Date.now()-lastStart>8000){lastStart=Date.now();try{await invoke('kb_onlyoffice_control',{action:'start'});}catch(e){if(!String(e).includes('插件正在'))throw e;}}return null;}return s;},'service',180000);
  report.checks.push({name:'service ready',passed:true});
  const lib=await invoke('kb_create_library',{name:'CR142 Wait Layer '+Date.now()});const tree=await invoke('kb_list');const root=tree.find(x=>x.id===lib).sourceRef;
  fs.copyFileSync(path.resolve('docs/tmp/cr142-native-fixtures/inert-host.docx'),path.join(root,'wait-layer.docx'));
  const scan=await invoke('kb_scan_start',{libraryId:lib,parentId:''});await until(async()=>{const t=await invoke('kb_task_status',{libraryId:lib,taskId:scan.id});if(t.phase==='failed')throw Error(t.error);return t.phase==='completed';},'scan',120000);
  await page.reload({waitUntil:'domcontentloaded'});await page.waitForFunction(()=>document.querySelector('.nav-item'),null,{timeout:90000});
  await page.locator('.nav-item').filter({hasText:'知识库'}).first().click();
  await page.locator('.kb-card').filter({hasText:'CR142 Wait Layer'}).getByRole('button',{name:'进入',exact:true}).click();
  await page.locator('.kb-reader').waitFor();
  await page.locator('button[data-activity="outline"]').press('Enter');
  const clickedAt=Date.now();
  await page.locator('.kp-tree-label').filter({hasText:'wait-layer.docx'}).press('Enter');
  const wait=await until(async()=>{const w=page.locator('.kw-onlyoffice-wait');return (await w.count())&&await w.isVisible()?w:null;},'wait visible',30000);
  report.clickToWaitMs=Date.now()-clickedAt;
  const style=await wait.evaluate(el=>{const s=getComputedStyle(el);const r=el.getBoundingClientRect();return {background:s.backgroundColor,backgroundImage:s.backgroundImage,opacity:s.opacity,zIndex:s.zIndex,width:r.width,height:r.height};});
  report.waitStyle=style;report.waitText=await wait.innerText();
  report.phases=[];const sample=async()=>{const v=await page.evaluate(()=>({t:performance.now(),phase:document.querySelector('.kw-onlyoffice')?.dataset.phase,wait:document.querySelectorAll('.kw-onlyoffice-wait').length,announce:document.querySelector('.kw-open-announcement')?.textContent}));if(!report.phases.length||report.phases.at(-1).phase!==v.phase)report.phases.push(v);};
  await sample();await page.screenshot({path:path.join(out,'wait-reading.png')});save();
  await until(async()=>{const p=await page.locator('.kw-onlyoffice').getAttribute('data-phase');await sample();return p==='idle'||p==='reading'&&await page.locator('.kw-onlyoffice-wait').count()===0;},'wait ended',180000);
  report.waitEndedMs=Date.now()-clickedAt;await sample();
  const frame=page.locator('.kw-onlyoffice-frame');await frame.waitFor({timeout:30000});const box=await frame.boundingBox();report.frameBox=box;
  await page.screenshot({path:path.join(out,'ready-content.png')});report.checks.push({name:'wait ended at ready',passed:true,detail:{waitEndedMs:report.waitEndedMs}});
  report.checks.push({name:'opaque wait background',passed:/^rgb\(/.test(style.background??'')&&!/rgba\([^)]*,\s*0?\.\d+\)/.test(style.background??''),detail:style});
  const visibleText=await frame.evaluate(el=>el?true:false).catch(()=>false);report.checks.push({name:'iframe mounted',passed:visibleText});
  report.passed=report.checks.filter(c=>c.passed).length;report.failed=report.checks.filter(c=>!c.passed).length;
}catch(e){report.error=e.stack??String(e);}finally{try{if(page)report.finalSamples=await page.evaluate(()=>document.querySelector('.kw-onlyoffice')?.dataset.phase??null);}catch{}try{if(invoke)await invoke('kb_onlyoffice_control',{action:'stop'});}catch{}if(app?.pid){const k=spawn('taskkill.exe',['/PID',String(app.pid),'/T','/F'],{windowsHide:true,stdio:'ignore'});await new Promise(r=>k.once('exit',r));}await browser?.close().catch(()=>{});report.finishedAt=new Date().toISOString();save();console.log(JSON.stringify({out,checks:report.checks,error:report.error?.slice(0,300)}));}
process.exitCode=report.error||report.checks.some(c=>!c.passed)?1:0;
