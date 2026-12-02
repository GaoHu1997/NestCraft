/** CR-126：正式React组件＋隔离IPC；不调用真实CLI／数据库，不改用户数据。 */
import { build } from 'esbuild';
import { createServer } from 'node:http';
import { chromium } from 'file:///C:/Users/gaohu/AppData/Local/npm-cache/_npx/e41f203b7505f1fb/node_modules/playwright/index.mjs';
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { pathToFileURL } from 'node:url';
import { createHash } from 'node:crypto';
import assert from 'node:assert/strict';

const out = resolve('docs/Test/cr126/implementation');
mkdirSync(out, { recursive: true });
const bundleDir = resolve('docs/tmp/cr126-implementation/bundle');
await build({entryPoints:['scripts/cr121-frontend-harness.tsx'],bundle:true,format:'esm',outdir:bundleDir,alias:{'@':resolve('src')},loader:{'.woff2':'dataurl','.woff':'dataurl','.ttf':'dataurl','.png':'dataurl','.svg':'dataurl'},define:{'process.env.NODE_ENV':'"development"'},target:'chrome120',logLevel:'warning'});
const bundleJs = readFileSync(resolve(bundleDir,'cr121-frontend-harness.js'));
const bundleCss = readFileSync(resolve(bundleDir,'cr121-frontend-harness.css'));
const html = '<!doctype html><html lang="zh-CN"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><link rel="stylesheet" href="/bundle.css"><style>html,body,#root{margin:0;height:100%;width:100%;min-height:0}#root{display:flex;flex-direction:column}</style></head><body><div id="root"></div><script type="module" src="/bundle.js"></script></body></html>';
const server = createServer((req,res)=>{
  const pathname = new URL(req.url,'http://127.0.0.1').pathname;
  if (pathname === '/ui/icon-sprite.svg' || /^\/ui\/brand-icons\/[a-z]+\.svg$/.test(pathname)) {
    try { res.setHeader('Content-Type','image/svg+xml');res.end(readFileSync(resolve('public','.'+pathname))); }
    catch { res.statusCode=404;res.end(); }
    return;
  }
  res.setHeader('Content-Type',pathname==='/bundle.js'?'text/javascript; charset=utf-8':pathname==='/bundle.css'?'text/css; charset=utf-8':'text/html; charset=utf-8');
  res.end(pathname==='/bundle.js'?bundleJs:pathname==='/bundle.css'?bundleCss:html);
});
await new Promise(resolve=>server.listen(0,'127.0.0.1',resolve));
const base = `http://127.0.0.1:${server.address().port}/__cr126?view=workspace`;
console.log('CR126隔离预览：'+base);
const browser = await chromium.launch({executablePath:'C:/Program Files/Google/Chrome/Application/chrome.exe',headless:true,ignoreDefaultArgs:['--hide-scrollbars'],args:['--no-proxy-server']});
const checks=[],errors=[],failures=[],scroll=[];
const page = await browser.newPage({viewport:{width:1440,height:900}});
page.on('pageerror',e=>errors.push(e.message));
await page.addInitScript(() => {
  window.__TAURI_EVENT_PLUGIN_INTERNALS__ = { unregisterListener: () => undefined };
  let internals;
  Object.defineProperty(window,'__TAURI_INTERNALS__',{configurable:true,get:()=>internals,set(value){
    const original=value.invoke;
    value.invoke=async(cmd,args={})=>{
      const query=new URLSearchParams(location.search), mode=query.get('tasks')||'normal';
      const record=()=>window.cr121Fixture.calls.push({cmd,args:structuredClone(args)});
      if(cmd==='execution_task_list'){
        record();if(mode==='error')throw '隔离夹具：任务读取失败';if(mode==='loading')return new Promise(()=>{});if(mode==='empty')return [];
        return [...Array.from({length:mode==='scroll'?45:3},(_,i)=>({id:`task-${i+1}`,projectId:'fixture-project',batchId:i<2?'batch-1':'batch-2',storyId:`STORY-${String(i+1).padStart(3,'0')}`,featureId:'FEAT-031',status:i===1?'blocked':'running',revision:1,fencingToken:1,currentAttemptId:`attempt-${i+1}`,activeKeyHeld:i!==1,stopPending:false,finalBlocked:false,blockedReason:i===1?'等待上游验证通过':null})),{id:'internal-flow-task',storyId:'flow:fixture:attempt:call',projectId:'fixture-project',batchId:'flow-batch',status:'succeeded'}];
      }
      if(cmd==='execution_event_list'){
        record();return Array.from({length:mode==='scroll'?70:3},(_,i)=>({seq:i+1,eventId:`event-${i}`,eventType:'task.checkpoint',taskId:args.taskId,attemptId:'attempt-1',taskRevision:1,taskFence:1,payloadJson:'合成隔离事件',createdAt:1796115600000+i*1000}));
      }
      if(cmd==='execution_plan_task_status'){record();return null;}
      if(cmd==='sync_batch_list'){record();return [{id:'B-2402',origin:'document',state:'conflict',revision:3,createdAt:1796115600000,updatedAt:1796115600000,targetCount:3,conflictCount:1},{id:'B-2401',origin:'code',state:'reconciled',revision:2,createdAt:1796115600000,updatedAt:1796115600000,targetCount:1,conflictCount:0}];}
      if(cmd==='sync_batch_get'){
        record();return {id:args.batchId,origin:'document',state:args.batchId==='B-2402'?'conflict':'reconciled',revision:3,createdAt:1796115600000,updatedAt:1796115600000,targetCount:3,conflictCount:1,baseId:'base-1',documentConsistency:'pending',codeReconcileState:'pending',targets:['STORY-018','LLD-CR032','TEST-CR032'].map((id,i)=>({targetId:id,kind:'document',baseHash:'old-hash',newHash:'new-hash',applyState:i===0&&args.batchId==='B-2402'?'conflict':'applied',targetUri:null}))};
      }
      if(cmd==='sync_target_preview'){
        record();return {targetId:args.targetId,targetUri:null,baseHash:'old-hash',newHash:'new-hash',applyState:'conflict',currentHash:'user-hash',currentMatchesBase:false,currentMatchesNew:false,currentText:'人工稿',stagedText:'提案',diff:Array.from({length:mode==='scroll'?50:3},(_,i)=>({kind:i===1?'remove':i===2?'add':'same',text:`第${i+1}行：冲突时保留人工稿，等待核对。`})),semantic:{addedHeadings:['新章节'],removedHeadings:[],addedAcs:['AC-2'],removedAcs:[]},truncated:false};
      }
      if(cmd==='sync_reconcile_pending'){record();return {checked:3,applied:1,pending:1,conflict:1,skipped:0};}
      return original(cmd,args);
    };
    internals=value;
  }});
});
const nav=()=>page.getByRole('navigation',{name:'任务二级菜单'});
const menu=name=>nav().getByRole('button',{name,exact:true});
const open=async(query='')=>{await page.goto(base+'&'+query,{waitUntil:'domcontentloaded',timeout:60000});await page.waitForSelector('.task-dispatch-workspace');};
const shot=async name=>page.screenshot({path:resolve(out,name+'.png'),timeout:7000});
const check=async(name,fn)=>{try{await fn();checks.push(name);}catch(e){failures.push({name,error:e.message});throw e;}};
async function scrollCheck(selector,name){
  const locator=page.locator(selector);await locator.scrollIntoViewIfNeeded();await locator.hover();await locator.evaluate(el=>{el.scrollTop=0});await page.waitForTimeout(800);
  const sample=()=>locator.evaluate(el=>({top:el.scrollTop,width:el.clientWidth,height:el.clientHeight,total:el.scrollHeight,active:el.classList.contains('scrollbar-active'),color:getComputedStyle(el).scrollbarColor}));
  const initial=await sample();assert.ok(initial.total>initial.height,selector+'须实际溢出');assert.equal(initial.active,false);await shot(name+'-idle');
  await locator.evaluate(el=>{el.scrollTop=60});await page.waitForTimeout(80);const active=await sample();assert.equal(active.active,true);await shot(name+'-active');
  await page.waitForTimeout(420);await locator.evaluate(el=>{el.scrollTop+=60});await page.waitForTimeout(420);assert.equal((await sample()).active,true);await shot(name+'-continuous');
  await page.waitForTimeout(350);const idle=await sample();assert.equal(idle.active,false);assert.equal(initial.width,idle.width);await shot(name+'-stopped');
  const ancestors=await locator.evaluate(el=>[el.parentElement,el.parentElement?.parentElement].filter(Boolean).filter(p=>p.classList.contains('scrollbar-active')).length);assert.equal(ancestors,0);scroll.push({selector,initial,active,idle,ancestors});
}

try{
  await open();
  await check('唯一任务菜单派发／编排，默认派发',async()=>{assert.deepEqual(await nav().getByRole('button').allTextContents(),['派发','编排']);assert.equal(await menu('派发').getAttribute('aria-current'),'page');assert.equal(await page.locator('.task-dispatch-workspace .req-rail').count(),0);assert.equal(await nav().locator('select').count(),0);assert.equal(await page.getByRole('button',{name:'任务记录',exact:true}).count(),0);});
  await page.waitForSelector('.task-row');await shot('software-dispatch-light');await nav().screenshot({path:resolve(out,'software-menu-light.png')});
  await check('保留原任务数据、直接详情和编排内部节点隔离',async()=>{assert.equal(await page.locator('.task-row').count(),3);await page.locator('[data-task-id="task-2"]').click();assert.match(await page.locator('.task-detail-head').first().innerText(),/STORY-002/);assert.match(await page.locator('.task-detail').innerText(),/等待上游验证通过/);assert.equal(await page.getByRole('button',{name:'立即派发',exact:true}).count(),0);});
  await check('同步按需挂载完整原组件及冲突禁用',async()=>{assert.equal(await page.evaluate(()=>window.cr121Fixture.calls.filter(c=>c.cmd==='sync_batch_list').length),0);await page.locator('.dispatch-sync-records>summary').click();await page.waitForSelector('.sync-target');assert.equal(await page.locator('.sync-batch').count(),2);assert.equal(await page.locator('.sync-target').count(),3);await page.locator('.sync-batch').nth(1).click();await page.waitForFunction(()=>document.querySelector('.sync-detail h3')?.textContent==='B-2401');await page.locator('.sync-batch').first().click();await page.waitForFunction(()=>document.querySelector('.sync-detail h3')?.textContent==='B-2402');assert.equal(await page.getByRole('button',{name:'完成并发布基线',exact:true}).isDisabled(),true);await shot('software-sync-light');});
  await menu('编排').click();await page.waitForSelector('[data-node-id="summary"]');await page.locator('[data-node-id="summary"]').click();const prompt=page.getByLabel('角色 / 提示词');await prompt.fill('切换两菜单保留草稿');const promptNode=await prompt.elementHandle();
  await check('切换两菜单保留选择、同步展开与编排草稿DOM',async()=>{await menu('派发').click();assert.equal(await page.locator('[data-task-id="task-2"]').getAttribute('aria-pressed'),'true');assert.equal(await page.locator('.dispatch-sync-records').getAttribute('open'),'');await menu('编排').click();assert.equal(await prompt.inputValue(),'切换两菜单保留草稿');assert.equal(await promptNode.evaluate(el=>el.isConnected),true);});
  await shot('software-orchestration-light');
  await check('菜单键盘可达且不新增执行调用',async()=>{await menu('派发').focus();await page.keyboard.press('Enter');await page.keyboard.press('Tab');await page.keyboard.press('Enter');assert.equal(await menu('编排').getAttribute('aria-current'),'page');assert.equal(await page.evaluate(()=>window.cr121Fixture.calls.filter(c=>['orchestration_run_now','execution_create_batch'].includes(c.cmd)).length),0);});
  await check('编排嵌套编辑滚动保留正文与选区',async()=>{await prompt.fill('原生输入状态\n'.repeat(60));await prompt.focus();await prompt.evaluate(el=>el.setSelectionRange(2,8));await scrollCheck('#orch-prompt','software-editor-scroll');assert.equal(await prompt.inputValue(),'原生输入状态\n'.repeat(60));assert.deepEqual(await prompt.evaluate(el=>[el.selectionStart,el.selectionEnd]),[2,8]);});
  await page.setViewportSize({width:1100,height:700});await menu('派发').click();await check('1100布局两菜单及任务详情可见',async()=>{assert.equal(await menu('派发').isVisible(),true);assert.equal(await page.locator('.task-detail-pane').isVisible(),true);assert.ok(await page.evaluate(()=>document.documentElement.scrollWidth<=innerWidth));await shot('software-1100');});
  await page.setViewportSize({width:390,height:844});await check('390两菜单横排，详情满宽并返回原任务行',async()=>{const boxes=await Promise.all([menu('派发').boundingBox(),menu('编排').boundingBox()]);assert.equal(Math.round(boxes[0].y),Math.round(boxes[1].y));const detail=await page.locator('.task-detail-pane').boundingBox();assert.ok(detail.width>=380);assert.ok(await page.evaluate(()=>document.documentElement.scrollWidth<=innerWidth));await page.locator('.dispatch-sync-records>summary').click();await page.locator('[data-task-id="task-2"]').click();await page.getByRole('button',{name:'返回派发列表',exact:true}).click();assert.equal(await page.evaluate(()=>document.activeElement?.dataset.taskId),'task-2');await shot('software-dispatch-mobile');});
  await menu('编排').click();await check('390编排保留抽屉与输入草稿',async()=>{assert.equal(await page.locator('[data-testid="orchestration-panel"]').isVisible(),true);if(!await page.locator('.orch-inspector.drawer.open').isVisible())await page.locator('[data-node-id="summary"]').click();await page.waitForSelector('.orch-inspector.drawer.open');assert.equal(await prompt.inputValue(),'原生输入状态\n'.repeat(60));await shot('software-orchestration-mobile');await page.getByRole('button',{name:'关闭属性',exact:true}).click();await page.waitForFunction(()=>document.activeElement?.getAttribute('data-node-id')==='summary');});
  await page.setViewportSize({width:1440,height:900});
  for(const theme of ['light','dark']){
    await open(`tasks=scroll&theme=${theme}`);await page.waitForSelector('.task-row');
    await check(`派发列表与详情滚动四态-${theme}`,async()=>{await scrollCheck('.task-list-pane',`software-list-${theme}`);await scrollCheck('.task-detail',`software-detail-${theme}`);});
    if(theme==='dark'){await shot('software-dispatch-dark');await nav().screenshot({path:resolve(out,'software-menu-dark.png')});}
  }
  await page.locator('.dispatch-sync-records>summary').click();await page.waitForSelector('.sync-diff-col');await check('同步差异滚动四态及父区隔离',async()=>scrollCheck('.sync-diff-col:first-child','software-sync-scroll'));
  for(const mode of ['empty','loading','error']){await open('tasks='+mode);await check(`派发${mode}状态保留两菜单`,async()=>{assert.equal(await nav().getByRole('button').count(),2);assert.equal(await page.locator('.task-row').count(),0);assert.match(await page.locator('.tasks-pane').innerText(),mode==='empty'?/没有可读取的运行/:mode==='loading'?/读取任务/:/无法读取任务/);await shot('software-'+mode);});}
  await page.goto(base+'&scope=work');await page.waitForSelector('[data-node-id="start"]');await check('办公入口与完整编排保持',async()=>{assert.equal(await page.getByRole('navigation',{name:'任务二级菜单'}).count(),0);assert.match(await page.getByRole('tablist',{name:'项目页签'}).innerText(),/文档[\s\S]*编排[\s\S]*成果/);});
  // 同条件截图只对本次菜单区域；原任务正文数据／字段沿用既有正式实现，不冒充全页一致。
  const design=await browser.newPage({viewport:{width:1440,height:900}});
  for(const theme of ['light','dark']){await design.goto(pathToFileURL(resolve('docs/UI/workbench-v4/index.html')).href+'?task-navigation=1&theme='+theme);await design.waitForSelector('.task-navigation-menu');await design.locator('.task-navigation-menu').screenshot({path:resolve(out,`design-menu-${theme}.png`)});}
  await design.close();
  await check('页面脚本无异常',async()=>assert.deepEqual(errors,[]));
}catch(e){console.error(e);await shot('failure').catch(error=>failures.push({name:'失败截图',error:error.message}));process.exitCode=1;}
finally{
  const files=['src/modules/projects/Workspace.tsx','src/modules/projects/task-navigation.css','docs/UI/task-navigation-cr126/task-navigation.css','docs/UI/文档/UI-CR049-滚动条按需显示.md','docs/PRD/CR-049-滚动条仅在滚动时显示.md'];
  writeFileSync(resolve(out,'results.json'),JSON.stringify({executedAt:new Date().toISOString(),checks,errors,failures,scroll,boundary:'正式React组件，真实API形状的隔离IPC；无真实Tauri、数据库、CLI或用户数据操作。视觉限定本次菜单与布局。',hashes:Object.fromEntries(files.map(p=>[p,createHash('sha256').update(readFileSync(p)).digest('hex')]))},null,2));
  console.log({passed:checks.length,errors,failures});await browser.close();await new Promise(resolve=>server.close(resolve));
}
