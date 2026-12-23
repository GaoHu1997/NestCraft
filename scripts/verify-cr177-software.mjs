// CR-177 real components + fixed UI-CR177-v1 paired evidence, no paid CLI/user data.
import assert from 'node:assert/strict';
import { build } from 'esbuild';
import { createServer } from 'node:http';
import { mkdir, readFile, writeFile } from 'node:fs/promises';
import { resolve, extname } from 'node:path';
import { createHash } from 'node:crypto';
import { pathToFileURL } from 'node:url';

const root=resolve('.'), output=resolve('docs/Test/screenshots/cr177-software');
await mkdir(output,{recursive:true});
const checks=[], failures=[], errors=[], shots=[], metrics={}, assets=new Map();
const previousRun=await readFile(resolve('docs/Test/cr177-software-results.json'),'utf8').then(JSON.parse).then(r=>({at:r.at,status:r.status,passed:r.checks.filter(c=>c.status==='passed').length,failures:r.failures,errors:r.errors,shots:r.shots.length})).catch(()=>null);
const sourceHashes={};
for(const name of ['scripts/cr177-software-harness.tsx','src/modules/chat/MessageList.tsx','src/modules/chat/message-zcode.css','src/modules/chat/chat-reading-column.css','src/modules/chat/chat.css','src/modules/chat/SubagentPanel.tsx','src/modules/chat/AgentStatsMenu.tsx','src/modules/chat/overlay.tsx','src/modules/chat/sessionRuntime.ts','src/modules/chat/messagePresentation.ts','src/modules/chat/chatErrors.ts','src/modules/chat/AttachmentImages.tsx','src/modules/chat/imageSource.ts','src/modules/chat/toolImages.ts','src/components/scrollbar.ts','src/components/ui.tsx','src/theme/base.css','src/theme/tokens.css']) sourceHashes[name]=createHash('sha256').update(await readFile(name)).digest('hex');
const expected=['0c0dd4b102272e7720ad303e46ba951418d70e44a4dd4cb57d564a24565a317b','860c48844b6e5106a7d46d8df7d872b3237270c2371abed941649d7fdcd37b26','68efd98e7ff3b131d175f6f11a4476159c6c9c7329ba0ec0c72ef87944476854'];
for(const [i,name] of ['index.html','style.css','app.js'].entries()) assert.equal(createHash('sha256').update(await readFile(`docs/UI/chat-process-cr177/${name}`)).digest('hex'),expected[i]);
const bundle=await build({entryPoints:['scripts/cr177-software-harness.tsx'],bundle:true,format:'esm',platform:'browser',target:'es2022',jsx:'automatic',outdir:output,write:false,alias:{'@':resolve('src')},logLevel:'warning'});
for(const file of bundle.outputFiles) assets.set(`/fixture${extname(file.path)}`,file.contents);
assets.set('/fixture.html',Buffer.from('<!doctype html><html lang="zh-CN"><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><link rel="stylesheet" href="/fixture.css"><div id="root"></div><script type="module" src="/fixture.js"></script></html>'));
// Read-only fixture getter is added ONLY to the served JS response, not the design file.
// It exports plain structure/content, never design CSS into software.
const designJS=(await readFile('docs/UI/chat-process-cr177/app.js','utf8')).replace('  // 供设计验证脚本只读检查的接口','  window.CR177FixtureProbe = () => ({ data: getSceneData(), agents: SUBAGENTS_MAP });\n  // 供设计验证脚本只读检查的接口');
assets.set('/docs/UI/chat-process-cr177/app.js',Buffer.from(designJS));
const types={'.html':'text/html; charset=utf-8','.js':'text/javascript; charset=utf-8','.css':'text/css; charset=utf-8','.json':'application/json','.svg':'image/svg+xml','.png':'image/png'};
const server=createServer(async(req,res)=>{try{const name=decodeURIComponent(new URL(req.url,'http://localhost').pathname),file=resolve(root,`.${name.startsWith('/brand/')||name.startsWith('/ui/')?'/public'+name:name}`);if(!file.startsWith(root+'\\')&&!file.startsWith(root+'/'))throw Error('outside');const body=assets.get(name)??await readFile(file);res.writeHead(200,{'Content-Type':types[extname(name)]??'application/octet-stream','Cache-Control':'no-store'}).end(body);}catch{res.writeHead(404).end();}});
await new Promise(done=>server.listen(0,'127.0.0.1',done));const base=`http://127.0.0.1:${server.address().port}`;
const {chromium}=await import(pathToFileURL('C:/Users/gaohu/AppData/Local/npm-cache/_npx/e41f203b7505f1fb/node_modules/playwright/index.mjs').href);
const browser=await chromium.launch({headless:true,executablePath:'C:/Program Files (x86)/Microsoft/Edge/Application/msedge.exe',ignoreDefaultArgs:['--hide-scrollbars']});
const design=await browser.newPage({viewport:{width:1440,height:900}}), software=await browser.newPage({viewport:{width:1440,height:900}});
for(const [kind,page] of [['design',design],['software',software]]){page.on('pageerror',e=>errors.push({kind,message:e.message}));page.on('request',req=>{if(!req.url().startsWith(base)&&!req.url().startsWith('data:'))errors.push({kind,message:'unexpected external request '+req.url()});});}
const check=(name,condition,detail)=>{checks.push({name,status:condition?'passed':'failed',detail});if(!condition)failures.push({name,detail});};
const task=async(name,run)=>{try{await run();}catch(e){failures.push({name,error:e.stack});await software.screenshot({path:resolve(output,`failure-${failures.length}.png`)}).catch(()=>{});}};
const frame=page=>page.evaluate(()=>new Promise(done=>requestAnimationFrame(()=>requestAnimationFrame(done))));
const shot=async(page,name,selector)=>{const path=resolve(output,`${name}.png`);await (selector?page.locator(selector).first():page).screenshot({path});shots.push({name,path});};
const scenes=['screenshot-match','no-subagent','edge-states','expanded','scroll-long'];
const fixture={scenes:{},agents:{}};
for(const scene of scenes){await design.goto(`${base}/docs/UI/chat-process-cr177/index.html?scene=${scene}&layout=sidebar`);const v=await design.evaluate(()=>window.CR177FixtureProbe());fixture.scenes[scene]=v.data;Object.assign(fixture.agents,v.agents);}
assets.set('/cr177-fixture.json',Buffer.from(JSON.stringify(fixture)));
const open=async(page,kind,scene='screenshot-match',layout='sidebar',theme='light')=>{await page.goto(`${base}/${kind==='software'?'fixture.html':'docs/UI/chat-process-cr177/index.html'}?scene=${scene}&layout=${layout}&theme=${theme}`);if(kind==='software'){await page.waitForFunction(()=>window.CR177Software?.ready);await page.locator('#main-panel .chat-turn-process > summary').first().click();}await frame(page);if(scene==='expanded'||scene==='scroll-long')await page.evaluate(()=>{document.querySelectorAll('#main-panel .chat-thinking-block, #main-panel .chat-tool-detail').forEach(el=>el.open=true);});await page.locator('#main-panel .chat-msgs').evaluate(el=>el.scrollTop=0);await page.waitForTimeout(800);};
const rows=page=>page.evaluate(()=>{
 const body=document.querySelector('#main-panel .chat-turn-process-body'),blocks=[];
 for(const child of body.children){const parts=child.matches('.chat-msg.assistant')?[...child.querySelector('.chat-card').children]:[child];for(const part of parts){const r=part.getBoundingClientRect();if(r.height)blocks.push({cls:part.className,top:r.top,bottom:r.bottom,height:r.height});}}
 const summaries=[...body.querySelectorAll('.chat-thinking-block > summary,.chat-tool-detail > summary,.chat-tool-group > summary,.chat-agent-event-head,.chat-agent-event-row')].filter(el=>el.getBoundingClientRect().height).map(el=>({cls:el.className,height:el.getBoundingClientRect().height}));
  const stream=document.querySelector('#main-panel .chat-msgs'),head=document.querySelector('#main-panel .chat-turn-process > summary');return {count:blocks.length,gaps:blocks.slice(1).map((b,i)=>b.top-blocks[i].bottom),topGap:blocks.length?blocks[0].top-head.getBoundingClientRect().bottom:null,summaries,overflow:stream.scrollWidth>stream.clientWidth+1,emptyMd:body.querySelectorAll('.chat-md:empty').length};
});
try{
 await task('same-condition matrix',async()=>{
  for(const theme of ['light','dark'])for(const layout of ['workbench','sidebar','narrow'])for(const scene of ['screenshot-match',...(layout==='workbench'?[]:['expanded'])]){
   await open(design,'design',scene,layout,theme);await open(software,'software',scene,layout,theme);
   const m=await rows(software),d=await rows(design),key=`${scene}-${layout}-${theme}`;metrics[key]={software:m,design:d};
    check(`${key}: all visual gaps 10±1`,m.gaps.every(g=>Math.abs(g-10)<=1),m);
    check(`${key}: process header to first item gap10±1`,m.topGap!=null&&Math.abs(m.topGap-10)<=1,m.topGap);
   check(`${key}: summary boxes 26±1`,m.summaries.every(s=>Math.abs(s.height-26)<=1),m.summaries);
   check(`${key}: no empty Markdown slot/no horizontal overflow`,!m.emptyMd&&!m.overflow,m);
   check(`${key}: identical fixture visual block count`,m.count===d.count,{software:m.count,design:d.count});
   await shot(design,`${key}-design`,'#main-panel .chat-msgs');await shot(software,`${key}-software`,'#main-panel .chat-msgs');
   if(scene==='expanded'){const indent=await software.locator('#main-panel .chat-thinking-content').first().evaluate(el=>{const r=el.getBoundingClientRect(),s=el.parentElement.querySelector('summary').getBoundingClientRect();return {left:r.left-s.left,top:r.top-s.bottom,bottom:getComputedStyle(el).marginBottom};});check(`${key}: thinking indent27/top6/bottom0`,Math.abs(indent.left-27)<=1&&Math.abs(indent.top-6)<=1&&indent.bottom==='0px',indent);}
  }
 });
 await task('buttons/keyboard/four returns and keepalive',async()=>{
   await open(software,'software');const buttons=software.locator('#main-panel button.chat-agent-event-row');check('3 runtime rows are buttons, no inline detail or raw JSON',await buttons.count()===3&&await software.locator('#main-panel .chat-agent-details').count()===0&&!(await software.locator('#main-panel').innerText()).includes('MUST_NOT_INLINE'));
   check('ordinary fixture tool remains a tool summary, real subagent rows remain real rows',await software.locator('#main-panel .chat-tool-summary').filter({hasText:'工具记录 1 项'}).count()===2&&await software.locator('#main-panel button.chat-agent-event-row').count()===3);
  const returns=['.chat-agent-back','.chat-crumb-link','.chat-agent-readonly button','Escape'];
  for(const [i,back] of returns.entries()){
   const btn=buttons.nth(i%3);await btn.scrollIntoViewIfNeeded();await software.locator('#composer-draft').evaluate(el=>{el.value='保留这条草稿以及光标选区';el.setSelectionRange(4,10);});const before=await software.locator('#main-panel .chat-msgs').evaluate(el=>el.scrollTop);
   if(i===1){await btn.focus();await software.keyboard.press('Enter');}else if(i===2){await btn.focus();await software.keyboard.press('Space');}else await btn.click();
   await software.locator('.chat-agent-panel').waitFor();check(`open ${i}: correct existing SubagentPanel`,await software.locator('.chat-agent-panel').getAttribute('data-agent-view')===fixture.scenes['screenshot-match'].topAgents[i%3].id);
   if(back==='Escape')await software.keyboard.press('Escape');else await software.locator(back).click();await software.locator('#main-panel').waitFor({state:'visible'});
   const after=await software.locator('#main-panel .chat-msgs').evaluate(el=>el.scrollTop),state=await software.locator('#composer-draft').evaluate(el=>[el.value,el.selectionStart,el.selectionEnd]);check(`return ${back}: draft/selection/scroll unchanged`,after===before&&state[0]==='保留这条草稿以及光标选区'&&state[1]===4&&state[2]===10,{before,after,state});
  }
  await software.locator('.chat-count-btn').click();await software.locator('.chat-drop button.chat-agent-row').nth(1).click();await software.locator('.chat-agent-panel').waitFor();check('top menu same-source jump',await software.locator('.chat-agent-panel').getAttribute('data-agent-view')==='sa-codex');await shot(software,'subagent-detail-software','.chat-agent-panel');await open(design,'design');await design.locator('#main-panel button.chat-agent-event-row').nth(1).click();await shot(design,'subagent-detail-design','#subagent-panel');
 });
 await task('without-subagent / tool group',async()=>{
  await open(software,'software','no-subagent');await open(design,'design','no-subagent');
  for(const p of [software,design])await p.locator('#main-panel .chat-tool-group > summary').click();
  const m=await rows(software);check('no-subagent rows keep10/26',m.gaps.every(g=>Math.abs(g-10)<=1)&&m.summaries.every(s=>Math.abs(s.height-26)<=1),m);
  const group=await software.locator('.chat-tool-group-body').evaluate(el=>{const bs=[...el.children].map(c=>c.getBoundingClientRect());return {gap:bs[1].top-bs[0].bottom,left:getComputedStyle(el).paddingLeft,top:getComputedStyle(el).paddingTop};});check('expanded tool group gap10/indent27/top6',Math.abs(group.gap-10)<=1&&group.left==='27px'&&group.top==='6px',group);
  await shot(design,'no-subagent-group-design','#main-panel .chat-msgs');await shot(software,'no-subagent-group-software','#main-panel .chat-msgs');
 });
 await task('edge states and stale generation',async()=>{
  await open(software,'software','edge-states');await open(design,'design','edge-states');
  check('edge states exactly 3 runtime buttons',await software.locator('#main-panel button.chat-agent-event-row').count()===3);
  check('dispatching/history rows static without arrow',await software.locator('#main-panel .is-static').count()===2&&await software.locator('#main-panel .is-static .chat-agent-chevron').count()===0);
   await software.locator('#main-panel .is-launch-fail > summary').click();const reason=await software.locator('.chat-agent-fail-detail').innerText(),launchDom=await software.locator('#main-panel').innerText();check('launch failure falls back from empty detail to short redacted summary',reason.length<=240&&await software.locator('.chat-agent-panel').count()===0&&!reason.includes('MUST_NOT_INLINE')&&reason.includes('[已隐藏]'),reason);check('quoted JSON plain secrets are absent from rendered launch failure',!launchDom.includes('plain synthetic secret 177')&&!launchDom.includes('token synthetic value')&&launchDom.includes('[已隐藏]'),launchDom.slice(0,900));
  await design.locator('#main-panel .is-launch-fail > summary').click();await shot(design,'edge-states-design','#main-panel .chat-msgs');await shot(software,'edge-states-software','#main-panel .chat-msgs');
  await open(software,'software');await software.evaluate(()=>window.CR177Software.injectCrossGeneration());await frame(software);const stale=software.locator('[data-agent-generation="0"]');check('cross generation stale row cannot jump or inline',await stale.locator('button').count()===0&&await stale.locator('.is-static').count()===1&&!(await stale.innerText()).includes('旧代原文'));
 });
 await task('streaming geometry',async()=>{await open(software,'software');for(const text of ['流式开始','流式变化：'+fixture.agents['sa-claude'].task.repeat(8)]){await software.evaluate(v=>window.CR177Software.setStreaming(v),text);await software.waitForTimeout(150);const m=await rows(software);check('streaming thinking stays26/gaps10/no empty Md',m.gaps.every(g=>Math.abs(g-10)<=1)&&m.summaries.every(s=>Math.abs(s.height-26)<=1)&&!m.overflow&&!m.emptyMd,m);}await shot(software,'streaming-software','#main-panel .chat-msgs');});
 // Each real wheel region has 4 design/software frames, actual positions + native scrollbar colors.
 const scroll=async(page,kind,region,label,parent)=>{
  await region.scrollIntoViewIfNeeded();await region.evaluate(el=>el.scrollTop=0);await page.waitForTimeout(850);const box=await region.boundingBox();assert(box&&box.height>50);
  const draft=page.locator('#composer-draft');const draftBefore=await draft.evaluate(el=>{el.setSelectionRange(4,10);return[el.value,el.selectionStart,el.selectionEnd];});
  const probe=()=>region.evaluate(el=>{const r=el.getBoundingClientRect();return{top:el.scrollTop,width:el.clientWidth,x:r.x,active:el.classList.contains('scrollbar-active'),color:getComputedStyle(el).scrollbarColor,overflow:el.scrollHeight>el.clientHeight};});
  const initial=await probe();await page.mouse.move(box.x+box.width/2,box.y+Math.min(40,box.height/2));await page.waitForTimeout(100);check(`${kind}/${label}: initial and hover hidden/real overflow`,initial.overflow&&!initial.active&&!(await probe()).active,initial);await shot(page,`scroll-${label}-${kind}-idle`,kind==='software'?(label==='subagent'?'.chat-agent-panel':'#main-panel'):(label==='subagent'?'#subagent-panel':'#main-panel'));
  await page.mouse.wheel(0,60);await page.waitForTimeout(100);const active=await probe();check(`${kind}/${label}: real wheel reveals/width stable`,active.top>0&&active.active&&active.width===initial.width,active);await shot(page,`scroll-${label}-${kind}-active`,kind==='software'?(label==='subagent'?'.chat-agent-panel':'#main-panel'):(label==='subagent'?'#subagent-panel':'#main-panel'));
  await page.waitForTimeout(250);await page.mouse.wheel(0,40);await page.waitForTimeout(100);const continuous=await probe();check(`${kind}/${label}: continuous remains visible`,continuous.active&&continuous.top>active.top,continuous);await shot(page,`scroll-${label}-${kind}-continuous`,kind==='software'?(label==='subagent'?'.chat-agent-panel':'#main-panel'):(label==='subagent'?'#subagent-panel':'#main-panel'));
  if(parent)check(`${kind}/${label}: nested isolation`,!(await parent.evaluate(el=>el.classList.contains('scrollbar-active'))));await page.waitForTimeout(820);const stopped=await probe();check(`${kind}/${label}: stops700ms hides/position,width stable`,!stopped.active&&stopped.top===continuous.top&&stopped.width===initial.width&&stopped.x===initial.x,stopped);check(`${kind}/${label}: test-shell draft and selection preserved`,JSON.stringify(await draft.evaluate(el=>[el.value,el.selectionStart,el.selectionEnd]))===JSON.stringify(draftBefore));await shot(page,`scroll-${label}-${kind}-stopped`,kind==='software'?(label==='subagent'?'.chat-agent-panel':'#main-panel'):(label==='subagent'?'#subagent-panel':'#main-panel'));metrics[`${kind}/${label}`]={initial,active,continuous,stopped};
 };
 for(const kind of ['design','software'])for(const label of ['main','thinking','tool','subagent','top-list'])await task(`${kind}/${label} scroll`,async()=>{
  const p=kind==='design'?design:software;await open(p,kind,'scroll-long');const main=p.locator('#main-panel .chat-msgs');
  if(label==='main')await scroll(p,kind,main,label);
  if(label==='thinking')await scroll(p,kind,p.locator('#main-panel .chat-thinking-content').first(),label,main);
  if(label==='tool')await scroll(p,kind,p.locator('#main-panel .chat-tool-detail pre').filter({hasText:'[row 01]'}).first(),label,main);
  if(label==='subagent'){await p.locator('#main-panel button.chat-agent-event-row').first().click();await p.locator(kind==='software'?'.chat-agent-panel':'#subagent-panel').waitFor();if(kind==='software')await p.locator('.chat-agent-panel .chat-turn-process > summary').click();await scroll(p,kind,p.locator(kind==='software'?'.chat-agent-panel .chat-msgs':'#subagent-panel .chat-msgs'),label);}
  if(label==='top-list'){await p.locator('.chat-count-btn').click();await scroll(p,kind,p.locator('.chat-drop-list'),label,main);}
 });
}finally{
 const endSourceHashes={};for(const name of Object.keys(sourceHashes))endSourceHashes[name]=createHash('sha256').update(await readFile(name)).digest('hex');
 const sourceStable=Object.keys(sourceHashes).every(name=>sourceHashes[name]===endSourceHashes[name]);if(!sourceStable)failures.push({name:'source hashes stable during verification',start:sourceHashes,end:endSourceHashes});
 const result={status:failures.length||errors.length?'failed':'partial',automatedStatus:failures.length||errors.length?'failed':'passed',visualStatus:'unverified',feature:'FEAT-010',story:'STORY-124',cr:'CR-177',at:new Date().toISOString(),environment:{browser:await browser.version(),base,viewport:{width:1440,height:900},widths:[1196,468,372],zoom:1,theme:['light','dark'],nativeTauri:false},designHashes:expected,sourceHashes,sourceHashesEnd:endSourceHashes,sourceStable,checks,failures,errors,shots,metrics,previousRun,fixtureAdapters:[{id:'CR177-TEST-FIXTURE-01',description:'原型将独立工具命名为“subagent”仅作合成语义标签；软件侧映射为fixture_tool（普通未知工具），保留一个工具、同一行数/类别和原文，避免触发真实生产subagent协议投影。该适配只在测试夹具构建中执行。'}],knownDifferences:[{id:'CR177-TEST-SHELL-01',status:'out-of-scope',description:'测试壳非完整ChatPanel/Composer；主面板初始用户时间槽、旧壳高度与思考/工具详情maxHeight是测试壳/设计继承差异，属于不改范围。本CR只判过程行、10px、26px、27px及新交互；未加载设计CSS掩盖差异，也不把它们判作本CR失败。'}],limits:['真实ChatPanel/Composer未执行，简单textarea仅证明测试壳隐藏挂载保持；不声称真实Composer回归','原生Tauri/WebView2、真实CLI/供应商、用户会话/真实数据、IME/撤销/超高输入未执行','截图采集和DOM几何不等于视觉验收，需逐对目视审阅；软件不加载设计CSS','仅浅色侧栏五区域动态全序列，深色静态与展开矩阵已采集，深色动态未执行','设计响应仅加只读fixture getter，设计原文件hash保持固定；不修改设计行为或CSS']};
 await writeFile(resolve('docs/Test/cr177-software-results.json'),JSON.stringify(result,null,2));console.log(JSON.stringify({status:result.status,passed:checks.filter(c=>c.status==='passed').length,failed:failures.length,errors:errors.length,shots:shots.length,failures},null,2));await browser.close();await new Promise(done=>server.close(done));if(failures.length||errors.length)process.exitCode=1;
}
