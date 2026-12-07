// CR-121：隔离应用、真实Tauri IPC/Windows子进程，模型回复为合成夹具。
import { chromium } from 'file:///C:/Users/gaohu/AppData/Local/npm-cache/_npx/e41f203b7505f1fb/node_modules/playwright/index.mjs';
import {spawn,execFileSync} from 'node:child_process';import {createServer} from 'node:http';
import {mkdtempSync,mkdirSync,copyFileSync,writeFileSync,readFileSync,readdirSync,existsSync} from 'node:fs';
import {join,resolve} from 'node:path';import {tmpdir} from 'node:os';import {createHash,randomUUID} from 'node:crypto';
const root=mkdtempSync(join(tmpdir(),'nestcraft-cr121-ui-')),out=resolve('docs/Test/cr121/native-ui');mkdirSync(out,{recursive:true});
if(existsSync(join(out,'results.json')))copyFileSync(join(out,'results.json'),join(out,`previous-${Date.now()}.json`));
for(const name of ['data','roaming','local','temp','project','office','mockbin','calls'])mkdirSync(join(root,name));
mkdirSync(join(root,'office','资料'));writeFileSync(join(root,'office','资料','本周资料.md'),'冻结原文第一版');
const checks=[],errors=[],logs=[],pageErrors=[];const pause=ms=>new Promise(r=>setTimeout(r,ms));
const check=(name,ok,detail)=>{checks.push({name,ok:!!ok,detail});console.log(ok?'PASS':'FAIL',name);if(!ok)throw Error(name+': '+JSON.stringify(detail));};
const choose=createServer();await new Promise(r=>choose.listen(0,'127.0.0.1',r));const port=choose.address().port;await new Promise(r=>choose.close(r));
const exe=join(root,'agent-workbench.exe');copyFileSync(resolve(process.argv[2]||'src-tauri/target/debug/agent-workbench.exe'),exe);
execFileSync('C:/Windows/Microsoft.NET/Framework64/v4.0.30319/csc.exe',['/nologo','/r:System.Web.Extensions.dll','/out:'+join(root,'mockbin','claude.exe'),resolve('scripts/cr121-mock-cli.cs')],{windowsHide:true});
for(const cli of ['codex','grok'])copyFileSync(join(root,'mockbin','claude.exe'),join(root,'mockbin',cli+'.exe'));
const env={...process.env,APPDATA:join(root,'roaming'),LOCALAPPDATA:join(root,'local'),TEMP:join(root,'temp'),TMP:join(root,'temp'),TAURI_SMOKE:'1',SMOKE_KEEP_DB:'1',SMOKE_MOCKBIN:join(root,'mockbin'),CR121_MOCK_LOG:join(root,'calls'),WEBVIEW2_USER_DATA_FOLDER:join(root,'webview2'),WEBVIEW2_ADDITIONAL_BROWSER_ARGUMENTS:`--remote-debugging-port=${port} --remote-allow-origins=*`};delete env.SMOKE_AUTORUN;
let child,browser,page,vite;const report=()=>writeFileSync(join(out,'results.json'),JSON.stringify({root,exeHash:createHash('sha256').update(readFileSync(exe)).digest('hex'),checks,errors,pageErrors,logs,date:new Date().toISOString()},null,2));
const invoke=(name,args={})=>page.evaluate(({name,args})=>window.__TAURI_INTERNALS__.invoke(name,args),{name,args});
const calls=()=>readdirSync(join(root,'calls')).filter(n=>n.endsWith('.json')).map(n=>JSON.parse(readFileSync(join(root,'calls',n),'utf8')));
async function until(read,accept,timeout=30000){const end=Date.now()+timeout;let value;while(Date.now()<end){value=await read();if(accept(value))return value;await pause(150);}throw Error('等待超时 '+JSON.stringify(value));}
const runGet=(pid,id)=>invoke('orchestration_run_get',{projectId:pid,runId:id});
const terminal=(pid,id)=>until(()=>runGet(pid,id),r=>['succeeded','failed','cancelled','waiting_human'].includes(r.status));
const node=(id,type,config={},x=80,y=150)=>({id,type,title:id,x,y,config});const edges=(pairs)=>pairs.map(([from,to,condition],i)=>({id:'edge'+i,from,to,condition:condition??null}));
const definition=(nodes,pairs)=>({schemaVersion:1,nodes,edges:edges(pairs)});
let project,office,anthropic,openai;
const execConfig=(cli='claude',prompt='汇总合成文本',extra={})=>({cli,providerId:cli==='claude'?anthropic:openai,model:cli==='claude'?'fixture-claude':'fixture-codex',permission:'plan',prompt,timeoutSec:8,retries:0,...extra});
const reviewConfig=(extra={})=>({members:[{id:'member-a',cli:'claude',providerId:anthropic,model:'fixture-claude',role:'正确性'},{id:'member-b',cli:'codex',providerId:openai,model:'fixture-codex',role:'安全性'}],rounds:1,rule:'all_pass',timeoutSec:8,...extra});
async function saved(pid,name,def,scope='code'){let f=await invoke('orchestration_flow_save',{input:{projectId:pid,scope,id:null,name,description:'CR121隔离合成数据',revision:0,definition:def}});return invoke('orchestration_flow_publish',{projectId:pid,flowId:f.id,revision:f.revision});}
async function start(pid,f,requestId=randomUUID()){return invoke('orchestration_run_now',{projectId:pid,flowId:f.id,requestId});}
async function rejects(name,fn,pattern){let value='';try{await fn()}catch(e){value=String(e)}check(name,!!value&&(!pattern||pattern.test(value)),value);}
try{
  try{await fetch('http://127.0.0.1:1420')}catch{vite=spawn(process.execPath,['node_modules/vite/bin/vite.js','--host','127.0.0.1'],{cwd:resolve('.'),windowsHide:true,stdio:'ignore'});await pause(1500);}
  child=spawn(exe,[],{cwd:root,env,windowsHide:true,stdio:['ignore','pipe','pipe']});child.stderr.on('data',d=>logs.push(d.toString()));
  await until(async()=>{try{return await(await fetch(`http://127.0.0.1:${port}/json/version`)).json()}catch{return null}},v=>!!v,45000);
  browser=await chromium.connectOverCDP(`http://127.0.0.1:${port}`);
  logs.push({pages:browser.contexts().flatMap(c=>c.pages().map(p=>p.url()))});
  page=await until(async()=>browser.contexts().flatMap(c=>c.pages()).find(p=>/1420|tauri/.test(p.url())),Boolean,45000);
  page.on('pageerror',e=>pageErrors.push(e.message));page.on('requestfailed',r=>logs.push({request:r.url(),failure:r.failure()}));
  await page.waitForFunction(()=>window.__TAURI_INTERNALS__?.invoke,null,{timeout:30000});
  // 复用已构建的正式前端，避开并行Vite优化缓存阻塞；仍运行于实际WebView2及原Tauri来源。
  const dist=resolve('src-tauri/dist'),origin=new URL(page.url()).origin;logs.push({originalUrl:page.url(),origin});
  await page.route(origin+'/**',async route=>{
    const name=decodeURIComponent(new URL(route.request().url()).pathname);const file=resolve(dist,'.'+(name==='/'?'/index.html':name));
    if(!file.startsWith(dist)||!existsSync(file)){await route.fulfill({status:404,body:'not found'});return;}
    const mime=file.endsWith('.js')?'text/javascript':file.endsWith('.css')?'text/css':file.endsWith('.html')?'text/html; charset=utf-8':file.endsWith('.svg')?'image/svg+xml':'application/octet-stream';
    await route.fulfill({contentType:mime,body:readFileSync(file)});
  });
  await page.goto(origin+'/?cr121-native=1',{waitUntil:'domcontentloaded'});await page.waitForSelector('.nav-item');
  await invoke('set_setting',{key:'memory.extract.enabled',value:'0'});
  project=await invoke('create_project',{name:'CR121 编排隔离验证',kind:'code',rootUri:join(root,'project')});office=await invoke('create_project',{name:'CR121 办公隔离验证',kind:'work',rootUri:join(root,'office')});
  const provider=async(protocol)=>invoke('provider_save',{draft:{id:null,name:'CR121 '+protocol+' 合成供应商',protocol,apiMode:protocol==='anthropic'?'Anthropic':'Responses',disabled:false,headersJson:null,keys:[{id:null,alias:'不可执行测试占位',secret:'fixture-not-a-real-secret',enabled:true,protocol:'',models:[]}],endpoints:[{id:null,protocol,baseUrl:'http://127.0.0.1:9',enabled:true}],models:[{id:null,modelId:protocol==='anthropic'?'fixture-claude':'fixture-codex',displayName:protocol+'夹具',text:true,vision:false,imageGen:false,efforts:{},defaultEffort:null,contextWindow:128000,maxTokens:4096}]}});
  anthropic=await provider('anthropic');openai=await provider('openai');
  for(const p of [project,office])await invoke('orchestration_authorize',{projectId:p.id,enabled:true,reason:'仅本次隔离UI验证'});
  const human=await saved(project.id,'人工结束验证',definition([node('s','start'),node('e','end',{status:'waiting_human'},540,220)],[['s','e']]));
  let humanRun=await terminal(project.id,(await start(project.id,human)).id);check('结束节点进入等待人工',humanRun.status==='waiting_human');
  const firstHuman=humanRun.nodes.find(n=>n.nodeId==='e');
  await rejects('结束确认拒绝空理由',()=>invoke('orchestration_end_decide',{projectId:project.id,runId:humanRun.id,nodeRunId:firstHuman.id,status:'succeeded',reason:' '}),/理由/);
  await rejects('结束确认跨项目拒绝',()=>invoke('orchestration_end_decide',{projectId:office.id,runId:humanRun.id,nodeRunId:firstHuman.id,status:'succeeded',reason:'跨项目测试'}),/不属于|不存在/);
  for(let i=0;i<15;i++)await saved(project.id,'滚动流程 '+String(i).padStart(2,'0'),definition([node('s','start'),node('e','end')],[['s','e']]));
  const editable=await saved(project.id,'原生草稿保活',definition([node('s','start',{trigger:'cron',cron:'0 18 * * 5'},48,248),node('a','exec',execConfig('claude','原生初始提示词'),220,248),node('e','end',{},540,248)],[['s','a'],['a','e']]));
  writeFileSync(join(root,'office','资料','本周资料.md'),'# 流程成果验证\n\n'+Array.from({length:100},(_,i)=>'第'+i+'行：隔离合成资料，草稿不覆盖原件。').join('\n'));
  const oflow=await saved(office.id,'办公新草稿验证',definition([node('s','start'),node('a','exec',execConfig('claude','仅依据资料生成草稿',{inputFiles:['资料/本周资料.md'],outputDraft:true})),node('e','end')],[['s','a'],['a','e']]),'work');
  let r=await terminal(office.id,(await start(office.id,oflow)).id);check('办公草稿创建成功',r.status==='succeeded'&&r.nodes.some(n=>n.artifact));
  const navigate=async p=>{await page.locator('.home-tab .nc-tab-focus').click();await page.getByText('项目管理',{exact:true}).first().click();await page.getByLabel('打开项目 '+p.name).click();};
  await page.reload({waitUntil:'domcontentloaded'});await page.waitForSelector('.nav-item');await navigate(project);await page.getByRole('tab',{name:'任务',exact:true}).click();await page.locator('.orch-task-nav button').filter({hasText:'编排'}).click();await page.waitForSelector('.orch-panel:visible');
  if(await page.getByRole('button',{name:'AI 侧栏',exact:true}).getAttribute('aria-pressed')==='true')await page.getByRole('button',{name:'AI 侧栏',exact:true}).click();await page.locator('.orch-flow-select').filter({hasText:'原生草稿保活'}).click();await page.locator('[data-node-id="a"]').click();await page.locator('#orch-prompt').fill('原生UI未保存草稿\n'+Array.from({length:60},(_,i)=>'编辑保持第'+i+'行').join('\n'));
  const draft=await page.locator('#orch-prompt').inputValue();
  const taskMenu=page.getByRole('navigation',{name:'任务二级菜单'});
  await taskMenu.getByRole('button',{name:'派发',exact:true}).click();
  check('任务侧栏只有派发与编排',(await taskMenu.getByRole('button').allTextContents()).join('/')==='派发/编排');
  check('派发内容保留只读',await page.locator('.task-dispatch-workspace').getByRole('button',{name:/^(派发|派发范围|派发任务|开始派发)$/}).count()===0);
  await taskMenu.getByRole('button',{name:'编排',exact:true}).click();
  check('任务页切换保持未保存草稿',(await page.locator('#orch-prompt').inputValue())===draft);
  await page.screenshot({path:join(out,'code-edit.png')});
  const scroll=async(selector,name)=>{const loc=page.locator(selector+':visible').first();await loc.hover();await pause(800);const before=await loc.evaluate(e=>({w:e.clientWidth,top:e.scrollTop,active:e.classList.contains('scrollbar-active')}));check(name+'静止隐藏',!before.active);await loc.screenshot({path:join(out,name+'-idle.png')});await loc.evaluate(e=>e.scrollTop+=35);await pause(80);check(name+'滚动显示',await loc.evaluate(e=>e.classList.contains('scrollbar-active')));await loc.screenshot({path:join(out,name+'-active.png')});for(let i=0;i<3;i++){await pause(180);await loc.evaluate(e=>e.scrollTop+=15)}await loc.screenshot({path:join(out,name+'-continuous.png')});await pause(850);check(name+'停止隐藏且宽度保持',await loc.evaluate((e,w)=>!e.classList.contains('scrollbar-active')&&e.clientWidth===w,before.w));await loc.screenshot({path:join(out,name+'-stopped.png')});};
  await scroll('.orch-flow-list','list-light');await scroll('#orch-prompt','textarea-light');check('原生编辑滚动后内容保持',(await page.locator('#orch-prompt').inputValue())===draft);
  await page.locator('.orch-view-switch button').filter({hasText:'运行'}).click();await page.getByLabel('按流程筛选运行').selectOption('');await page.locator('.orch-run-card').filter({hasText:'人工结束验证'}).first().click();await page.waitForFunction(()=>document.body.innerText.includes('确认成功'));await page.getByLabel('确认理由').fill('原生界面核对后确认');await page.screenshot({path:join(out,'end-human.png')});await page.getByRole('button',{name:'确认成功',exact:true}).click();await page.getByText('流程成功。可在运行记录查看详情。',{exact:true}).first().waitFor({state:'visible',timeout:5000});check('人工结束实际应用内提示显示',true);humanRun=await terminal(project.id,humanRun.id);check('真实UI确认结束成功',humanRun.status==='succeeded');check('人工结束通知保持未读',humanRun.events.some(e=>e.type==='notification_available'&&e.payload.status==='succeeded'&&e.payload.read===false));await rejects('首次结束决定不可覆盖',()=>invoke('orchestration_end_decide',{projectId:project.id,runId:humanRun.id,nodeRunId:firstHuman.id,status:'failed',reason:'重复决定'}),/等待|确认|决定|终态/);writeFileSync(join(out,'end-run.json'),JSON.stringify(humanRun,null,2));
  await navigate(office);await page.getByRole('tab',{name:'编排',exact:true}).click();await page.waitForSelector('.orch-panel:visible');check('办公真实编排入口且无需求术语',!/Story|派发|AC-/.test(await page.locator('.orch-panel:visible').innerText()));await page.screenshot({path:join(out,'office-entry.png')});await page.getByRole('tab',{name:'成果',exact:true}).click();await page.getByRole('button',{name:'查看正文',exact:true}).first().click();await page.waitForSelector('.orch-artifact-preview');check('草稿正文真实文件读取',/流程成果验证/.test(await page.locator('.orch-artifact-preview').innerText()));await page.screenshot({path:join(out,'office-preview.png')});await scroll('.orch-artifact-preview','artifact-light');await page.getByRole('button',{name:'关闭',exact:true}).last().click();await pause(100);check('草稿关闭焦点返回',await page.evaluate(()=>document.activeElement?.textContent==='查看正文'));
  const failed=await terminal(project.id,(await start(project.id,human)).id);await invoke('orchestration_end_decide',{projectId:project.id,runId:failed.id,nodeRunId:failed.nodes.find(n=>n.nodeId==='e').id,status:'failed',reason:'隔离失败路径'});check('人工失败保持失败终态',(await terminal(project.id,failed.id)).status==='failed');
  const cancelled=await terminal(project.id,(await start(project.id,human)).id);await invoke('orchestration_run_cancel',{projectId:project.id,runId:cancelled.id});await terminal(project.id,cancelled.id);await rejects('取消后拒绝迟到人工结束',()=>invoke('orchestration_end_decide',{projectId:project.id,runId:cancelled.id,nodeRunId:cancelled.nodes.find(n=>n.nodeId==='e').id,status:'succeeded',reason:'迟到'}),/等待|取消|终态/);
  const holder=await saved(project.id,'并发低上限',definition([node('s','start',{parallelism:2}),node('a','exec',execConfig('claude','[SLOW] 占用槽A',{timeoutSec:25})),node('b','exec',execConfig('codex','[SLOW] 占用槽B',{timeoutSec:25})),node('j','join'),node('e','end')],[['s','a'],['s','b'],['a','j'],['b','j'],['j','e']]));
  const occupied=await start(project.id,holder);await until(()=>runGet(project.id,occupied.id),v=>v.nodes.filter(n=>n.status==='running'&&n.type==='exec').length===2);
  const wide=await saved(project.id,'并发高上限评审',definition([node('s','start',{parallelism:8}),node('r','review',reviewConfig()),node('e','end')],[['s','r'],['r','e']]));
  const reviewing=await start(project.id,wide);const waiting=await until(()=>runGet(project.id,reviewing.id),v=>v.nodes.some(n=>n.nodeId==='r'&&/等待项目并发槽/.test(n.reason||'')));const waitingNode=waiting.nodes.find(n=>n.nodeId==='r');
  check('跨流程高阈值评审等待共享槽',waitingNode.status==='ready'&&waitingNode.startedAt==null,waitingNode);check('等待槽期间尚未创建评审进程',calls().filter(c=>c.review).length===0);writeFileSync(join(out,'slot-wait.json'),JSON.stringify(waiting,null,2));
  check('低上限既有调用正常完成',(await terminal(project.id,occupied.id)).status==='succeeded');const reviewed=await terminal(project.id,reviewing.id);check('槽释放后双成员评审继续完成',reviewed.status==='succeeded'&&reviewed.nodes.find(n=>n.nodeId==='r').review.messages.length===4);writeFileSync(join(out,'slot-review.json'),JSON.stringify(reviewed,null,2));
  const humanReview=await saved(project.id,'人工评审通知验证',definition([node('s','start'),node('r','review',reviewConfig({rule:'human'})),node('e','end')],[['s','r'],['r','e']]));let decided=await terminal(project.id,(await start(project.id,humanReview)).id);const reviewNode=decided.nodes.find(n=>n.nodeId==='r');check('真实进程评审进入人工等待',decided.status==='waiting_human');
  decided=await invoke('orchestration_review_decide',{projectId:project.id,runId:decided.id,nodeRunId:reviewNode.id,verdict:'pass',reason:'通知路径隔离核查'});check('人工评审直接结束写唯一未读通知',decided.status==='succeeded'&&decided.events.filter(e=>e.type==='notification_available'&&e.payload.status==='succeeded'&&e.payload.read===false).length===1);await pause(1500);decided=await runGet(project.id,decided.id);check('调度后不重复记录同一完成通知',decided.events.filter(e=>e.type==='notification_available'&&e.payload.status==='succeeded').length===1);writeFileSync(join(out,'review-decided.json'),JSON.stringify(decided,null,2));
  check('原生页面无脚本异常',pageErrors.length===0,pageErrors);
}catch(e){errors.push(String(e.stack||e));console.error(e);try{writeFileSync(join(out,'failure-dom.txt'),await page.locator('body').innerText());await page.screenshot({path:join(out,'failure.png')});writeFileSync(join(out,'calls.json'),JSON.stringify(calls(),null,2));}catch{}}
finally{if(browser)await browser.close().catch(()=>{});if(child?.pid)try{execFileSync('taskkill.exe',['/PID',String(child.pid),'/T','/F'],{stdio:'ignore',windowsHide:true})}catch{}vite?.kill();report();console.log(JSON.stringify({checks:checks.length,passed:checks.filter(c=>c.ok).length,errors}));if(errors.length)process.exitCode=1;}
