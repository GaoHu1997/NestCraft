// 隔离本地 Tauri、SQLite、假模型端点和真实子进程夹具；不访问安装版数据。
import {spawn,execFileSync} from 'node:child_process';
import {createServer} from 'node:http';
import {mkdtempSync,mkdirSync,copyFileSync,writeFileSync} from 'node:fs';
import {resolve,join} from 'node:path';
import {createRequire} from 'node:module';
import {pathToFileURL} from 'node:url';
const {chromium}=createRequire(import.meta.url)(process.env.CR115_PLAYWRIGHT || 'playwright');
const out=resolve('docs/Test/cr115-native');mkdirSync(out,{recursive:true});
const base=mkdtempSync(resolve('docs/tmp/cr115-native-'));
for(const dir of ['roaming','local','temp','project','bin'])mkdirSync(join(base,dir));
const fixture=join(base,'bin','fixture.exe');
execFileSync('rustc',['--edition=2021','src-tauri/tests/fixtures/cr115_cli.rs','-o',fixture],{windowsHide:true});
for(const cli of ['claude','codex','grok'])copyFileSync(fixture,join(base,'bin',cli+'.exe'));
const exe=join(base,'agent-workbench.exe');copyFileSync(process.env.CR115_EXE || resolve(process.env.CARGO_TARGET_DIR || 'src-tauri/target','debug/agent-workbench.exe'),exe);
const checks=[],errors=[],requests=[];const pause=ms=>new Promise(r=>setTimeout(r,ms));
const check=(name,ok,detail)=>{checks.push({name,ok:!!ok,detail});console.log(ok?'PASS':'FAIL',name,detail??'');};
let batch=0;
function replyFor(body){
  requests.push(body);
  const ms=body.messages||[];
  const outputs=ms.filter(m=>m.role==='tool').map(m=>{try{return JSON.parse(m.content)}catch{return null}}).filter(Boolean);
  const launched=outputs.filter(m=>m.status==='async_launched');
  const call=(name,args,id)=>({id,type:'function',function:{name,arguments:JSON.stringify(args)}});
  if(!launched.length){
    const seed=String(++batch);
    return {tool_calls:['claude','codex','grok'].map((cli,i)=>call('subagent',{cli,task:`label=${cli}\ndelay=${[4000,2000,1800][i]}\n${cli==='grok'?'status=error':''}`},`spawn-${seed}-${i}`)),content:null};
  }
  const last=ms.at(-1);
  if(last?.role==='tool'&&!ms.some(m=>m.role==='assistant'&&m.tool_calls?.some(t=>t.function?.name==='send_message')))return {content:null,tool_calls:[
    call('send_message',{agentId:launched.find(m=>m.cli==='codex').agentId,message:'label=continued\ndelay=200\nstatus=long'},'continuation-'+batch),
    call('stop_subagent',{agentId:launched.find(m=>m.cli==='claude').agentId},'stop-'+batch),
  ]};
  if(!ms.some(m=>typeof m.content==='string'&&m.content.includes('label=continued')))return {content:'后台仍在执行，准备汇总。'};
  return {content:'已收回三个 CLI 子智能体结果，并确认续接消息返回。'};
}
const server=createServer((req,res)=>{let data='';req.on('data',c=>data+=c);req.on('end',()=>{
  const body=JSON.parse(data);const message=replyFor(body);
  if(message.tool_calls)message.tool_calls=message.tool_calls.map((call,index)=>({index,...call}));
  res.writeHead(200,{'content-type':'text/event-stream'});
  res.end(`data: ${JSON.stringify({choices:[{delta:message,finish_reason:message.tool_calls?'tool_calls':'stop'}],usage:{prompt_tokens:12,completion_tokens:7}})}\n\ndata: [DONE]\n\n`);
});});
await new Promise(r=>server.listen(0,'127.0.0.1',r));const modelPort=server.address().port;
const proc=spawn(exe,[],{cwd:base,windowsHide:true,stdio:['ignore','ignore','pipe'],env:{...process.env,SMOKE_MOCKBIN:join(base,'bin'),PATH:join(base,'bin')+';'+process.env.PATH,TEMP:join(base,'temp'),TMP:join(base,'temp'),APPDATA:join(base,'roaming'),LOCALAPPDATA:join(base,'local'),TAURI_SMOKE:'1',WEBVIEW2_USER_DATA_FOLDER:join(base,'webview2'),WEBVIEW2_ADDITIONAL_BROWSER_ARGUMENTS:'--remote-debugging-port=9538 --remote-allow-origins=*'}});
let browser,page,cdp,designBrowser;let stderr='';proc.stderr.on('data',c=>{stderr=(stderr+c).slice(-18000);});
const shot=async (name,target=page)=>{await target.screenshot({path:join(out,name+'.png')});};
const models=['cr115-parent','cr115-claude','cr115-codex','cr115-grok'];
async function scrollSequence(target,selector,prefix) {
  const element=target.locator(selector); const measure=()=>element.evaluate(el=>({
    top:el.scrollTop,max:el.scrollHeight-el.clientHeight,width:el.clientWidth,
    active:el.classList.contains('scrollbar-active'),color:getComputedStyle(el).scrollbarColor,
    ancestorActive:!!el.parentElement.closest('.scrollbar-active'),
  }));
  await element.evaluate(el=>el.scrollTop=0);await pause(800);await element.hover();
  const idle=await measure();await shot(prefix+'-idle',target);
  await target.mouse.wheel(0,115);await pause(100);const active=await measure();await shot(prefix+'-active',target);
  await pause(330);await target.mouse.wheel(0,115);await pause(280);const continuous=await measure();await shot(prefix+'-continuous',target);
  await pause(480);const ended=await measure();await shot(prefix+'-hidden',target);
  check(prefix+' dynamic scrollbar',idle.max>230&&!idle.active&&active.active&&active.top>idle.top&&continuous.active&&continuous.top>active.top&&!ended.active&&idle.width===ended.width&&!active.ancestorActive&&active.color!==idle.color&&ended.color===idle.color,{idle,active,continuous,ended});
}
try{
  for(let i=0;i<160;i++){try{if((await fetch('http://127.0.0.1:9538/json/list')).ok)break;}catch{}await pause(200);}
  browser=await chromium.connectOverCDP('http://127.0.0.1:9538',{timeout:10000});page=browser.contexts()[0].pages()[0];
  page.on('pageerror',e=>errors.push(e.message));cdp=await page.context().newCDPSession(page);await cdp.send('Emulation.setDeviceMetricsOverride',{width:1440,height:900,deviceScaleFactor:1,mobile:false});
  await page.waitForFunction(()=>!!window.__TAURI_INTERNALS__);await pause(1700);
  const invoke=(cmd,args={})=>page.evaluate(([cmd,args])=>window.__TAURI_INTERNALS__.invoke(cmd,args),[cmd,args]);
  await invoke('set_theme',{theme:'light'});
  for(const cli of ['claude','codex','grok']) {
    const sdk=await invoke('sdk_detect_one',{sdkId:cli,force:true});
    check('SDK fixture pinned '+cli,sdk.installState==='installed'&&sdk.path===join(base,'bin',cli+'.exe'));
  }
  const project=await invoke('create_project',{name:'CLI子智能体验证',kind:'code',rootUri:join(base,'project')});
  await invoke('provider_save',{draft:{id:null,createId:'cr115-provider',name:'本地隔离测试',protocol:'openai',disabled:false,headersJson:null,keys:[{id:null,alias:'不可执行占位',secret:'test-only-key',enabled:true,protocol:'Chat',models:[]},{id:null,alias:'不可执行占位',secret:'test-only-key',enabled:true,protocol:'Anthropic',models:[]}],endpoints:[{id:null,protocol:'openai',baseUrl:`http://127.0.0.1:${modelPort}/v1`,enabled:true},{id:null,protocol:'anthropic',baseUrl:`http://127.0.0.1:${modelPort}`,enabled:true}],models:models.map(modelId=>({id:null,modelId,displayName:modelId,text:true,vision:false,imageGen:false,efforts:{},defaultEffort:null,contextWindow:65536,maxTokens:4096}))}});
  for(const cli of ['claude','codex','grok'])await invoke('set_setting',{key:`cli.preferences.${cli}`,value:JSON.stringify({route:{slots:[],fallback:{model:`cr115-provider/cr115-${cli}`,effort:'off'}}})});
  await invoke('set_setting',{key:'memory.extract.enabled',value:'0'});
  const providers=await invoke('provider_list');const provider=providers.find(p=>p.name==='本地隔离测试');
  const session=await invoke('chat_session_create',{projectId:project.id,providerId:provider.id,modelId:'cr115-parent',runner:'platform'});
  await invoke('chat_session_update',{id:session.id,title:'CLI验证会话'});
  await page.reload();await pause(1800);
  await page.getByText('项目管理',{exact:true}).first().click();await pause(900);
  await page.locator('[aria-label="打开项目 CLI子智能体验证"]').dblclick();await pause(1800);
  await page.getByRole('tab',{name:'需求',exact:true}).click();
  const sidebar=page.getByRole('button',{name:'AI 侧栏',exact:true});
  if(await sidebar.getAttribute('aria-pressed')!=='true')await sidebar.click();
  await cdp.send('Emulation.setDeviceMetricsOverride',{width:1440,height:900,deviceScaleFactor:1,mobile:false});
  // 使用原有表单发送，让生产 onmessage / runtime / MessageList / SubagentPanel 真正处理后端事件。
  const input=page.locator('textarea.chat-ta:visible').first();
  await input.fill('并行派发三个 CLI，并续接 Codex。');
  await page.getByRole('button',{name:'发送',exact:true}).click();
  await page.locator('.chat-count-btn').filter({hasText:'3 子智能体'}).waitFor({timeout:16000});
  check('native platform launches three CLI rows',true);
  await shot('running');
  await page.waitForFunction(()=>document.body.innerText.includes('已收回三个 CLI 子智能体结果'),null,{timeout:25000});
  check('parent consumes notifications and queued continuation',requests.some(b=>JSON.stringify(b).includes('label=continued')));
  await pause(800);const messages=await invoke('chat_messages',{sessionId:session.id});
  check('reply persisted without extra-user transcript error',messages.some(m=>m.role==='assistant'&&m.content.includes('已收回'))&&!messages.some(m=>m.role==='user'&&m.content.includes('task-notification')));
  check('unknown stderr never forwarded',!JSON.stringify(messages).includes('PRIVATE_STDERR'));
  const draft='CR-115 草稿与选区保持验证';
  await input.fill(draft);await input.evaluate(el=>el.setSelectionRange(3,8));
  await page.locator('.chat-count-btn').filter({hasText:'3 子智能体'}).click();await shot('dropdown');
  const rows=page.locator('.chat-agent-row');
  const rowTexts=await rows.allTextContents();
  check('dropdown has success, failure, stop and unknown usage',rowTexts.some(s=>s.includes('成功'))&&rowTexts.some(s=>s.includes('失败')&&s.includes('tokens 未知'))&&rowTexts.some(s=>s.includes('已停止')),rowTexts);
  check('per-CLI models shown from actual events',['claude','codex','grok'].every(cli=>rowTexts.some(s=>s.includes('cr115-'+cli))));
  await rows.filter({hasText:'codex'}).first().click();
  await page.locator('.chat-agent-timeline').evaluate(el=>el.scrollTop=0);await pause(800);await shot('codex-detail');
  check('real tool/result/output timeline categories',await page.locator('.chat-agent-timeline .ev-tool').count()>0&&await page.locator('.chat-agent-timeline .ev-result').count()>0&&await page.locator('.chat-agent-timeline .ev-output').count()>0);
  check('native continuation returned in timeline',(await page.locator('.chat-agent-timeline').innerText()).includes('label=continued'));
  const detail=page.locator('[data-agent-view]:visible');
  const sample=await detail.evaluate(el=>({
    width:Math.round(el.getBoundingClientRect().width),title:el.querySelector('.chat-crumb-current').textContent,
    status:el.querySelector('.chat-agent-state').textContent.trim(),
    meta:[...el.querySelectorAll('.chat-agent-meta-bar > .chat-agent-meta-cli,.chat-agent-meta-bar > .chat-agent-meta-cli ~ span:not([aria-hidden])')].map(x=>x.textContent),
    events:[...el.querySelectorAll('.chat-agent-ev')].map(row=>({
      kind:row.className.match(/\bev-(status|text|tool|result|output)\b/)?.[1],
      status:row.querySelector('.chat-agent-ev-status')?.textContent,
      toolName:row.querySelector('.chat-agent-ev-tool')?.textContent,
      text:row.querySelector('.chat-agent-ev-text')?.textContent,isError:row.classList.contains('ev-error'),
    })),
  }));
  check('side panel read-only and no horizontal overflow',await detail.locator('textarea').count()===0&&await page.locator('.chat-agent-timeline').evaluate(el=>el.scrollWidth<=el.clientWidth));
  await scrollSequence(page,'.chat-agent-timeline','software-scroll');
  await page.getByRole('button',{name:'切换主题',exact:true}).click();
  await page.locator('.chat-agent-timeline').evaluate(el=>el.scrollTop=0);await pause(800);await shot('software-dark');
  await page.getByRole('button',{name:'切换主题',exact:true}).click();
  const handle=page.getByRole('separator',{name:'调整AI 侧栏宽度',exact:true});
  await handle.press('Home');
  await page.waitForFunction(()=>Math.abs(document.querySelector('[data-agent-view]:not([hidden])')?.getBoundingClientRect().width-320)<1.5,null,{timeout:5000});
  const narrow=await page.locator('.chat-agent-timeline').evaluate(el=>({scroll:el.scrollWidth,client:el.clientWidth}));
  check('320px native sidebar keeps read-only content',narrow.scroll<=narrow.client,narrow);
  await page.locator('.chat-agent-timeline').evaluate(el=>el.scrollTop=0);await pause(800);
  await shot('software-narrow');
  await handle.press('ArrowLeft');await handle.press('ArrowLeft');await handle.press('ArrowLeft');await handle.press('ArrowLeft');await handle.press('ArrowLeft');
  await page.getByRole('button',{name:'返回主会话',exact:true}).first().click();
  check('draft preserved across read-only detail',await input.inputValue()===draft);
  const selection=await input.evaluate(el=>[el.selectionStart,el.selectionEnd]);
  check('selection preserved across read-only detail',selection[0]===3&&selection[1]===8,selection);
  const process=page.locator('details.chat-turn-process:visible').last();
  if(await process.getAttribute('open')===null)await process.locator(':scope > summary').click();
  const agentCard=page.locator('details.chat-agent-event:visible').filter({hasText:'label=codex'}).first();
  if(await agentCard.getAttribute('open')===null)await agentCard.locator(':scope > summary').click();
  check('message card completed state matches live row',(await agentCard.locator(':scope > summary').innerText()).includes('已完成')&&(await agentCard.locator('.chat-agent-source').innerText()).includes('来源：成功'));
  const card=agentCard.locator('.chat-agent-open:visible');
  check('message card has read-only detail entry',await card.count()>0);
  if(await card.count()) {await shot('software-card');await card.click();await detail.waitFor();await page.keyboard.press('Escape');await input.waitFor();}
  await shot('finished');

  designBrowser=await chromium.launch({channel:'msedge',headless:true,ignoreDefaultArgs:['--hide-scrollbars']});
  const dpr=await page.evaluate(()=>window.devicePixelRatio);
  const design=await designBrowser.newPage({viewport:{width:1440,height:900},deviceScaleFactor:dpr});
  await design.goto(pathToFileURL(resolve('docs/UI/仿真原型UI.html')).href);
  await design.waitForFunction(()=>window.UI?.D?.ai && window.AIPanel);
  await design.evaluate(({width,title,status,meta,events})=>{
    const {D,store,openWindow,render}=window.UI;
    const project=D.projects.find(p=>p.kind==='code')||D.projects[0];
    openWindow('project',project.id,project.name);store.projectTab='requirements';store.aiOpen=true;store.aiWidth=width;
    D.ai.subagents=[{id:'cr115-design-claude',title:'label=claude',status:'已停止',cli:'claude',model:'cr115-claude'},
      {id:'cr115-design-codex',title,status,cli:meta[0],model:meta[1],duration:meta[2],tokens:meta[3],events},
      {id:'cr115-design-grok',title:'label=grok',status:'失败',cli:'grok',model:'cr115-grok'}];
    store.aiAgent=null;store.aiTop='agents';render();
  },sample);
  await design.locator('.agent-row').first().waitFor();await shot('design-dropdown',design);
  await design.locator('[data-agent-id="cr115-design-codex"]').click();
  await design.locator('.ai-agent-timeline').evaluate(el=>el.scrollTop=0);await pause(800);await shot('design-detail',design);
  await scrollSequence(design,'.ai-agent-timeline','design-scroll');
  await design.evaluate(()=>{document.documentElement.dataset.theme='dark';UI.store.theme='dark';});
  await design.locator('.ai-agent-timeline').evaluate(el=>el.scrollTop=0);await pause(800);await shot('design-dark',design);
  await design.evaluate(()=>{document.documentElement.dataset.theme='light';UI.store.theme='light';UI.store.aiWidth=320;UI.render();});
  await design.locator('.ai-agent-timeline').evaluate(el=>el.scrollTop=0);await pause(800);
  await shot('design-narrow',design);
  check('no runtime exceptions',errors.length===0,errors);
}catch(e){check('native suite exception',false,String(e));if(page){await shot('failure').catch(()=>{});writeFileSync(join(out,'failure-dom.txt'),await page.locator('body').innerText({timeout:3000}).catch(()=>''));}}
finally{writeFileSync(join(out,'results.json'),JSON.stringify({base,checks,errors,requests:requests.map(r=>({messages:r.messages,tools:r.tools?.map(t=>t.function.name)})),stderr},null,2));await designBrowser?.close();await browser?.close();proc.kill();server.close();}
if(checks.some(c=>!c.ok))process.exitCode=1;
