import { chromium } from 'file:///C:/Users/gaohu/AppData/Local/npm-cache/_npx/e41f203b7505f1fb/node_modules/playwright/index.mjs';
import fs from 'node:fs';import path from 'node:path';import http from 'node:http';import assert from 'node:assert/strict';import crypto from 'node:crypto';
const root=process.cwd(),out=path.resolve('docs/Test/cr139-v3/design');fs.mkdirSync(out,{recursive:true});
const server=http.createServer((req,res)=>{try{let f=path.resolve(root,'.'+decodeURIComponent(req.url.split('?')[0]));if(!f.startsWith(root+path.sep))throw Error();res.setHeader('Content-Type',({'.html':'text/html; charset=utf-8','.js':'application/javascript','.css':'text/css','.svg':'image/svg+xml','.png':'image/png'})[path.extname(f)]||'text/plain');res.end(fs.readFileSync(f));}catch{res.writeHead(404);res.end();}});await new Promise(r=>server.listen(0,'127.0.0.1',r));
const browser=await chromium.launch({executablePath:'C:/Program Files/Google/Chrome/Application/chrome.exe',headless:true,ignoreDefaultArgs:['--hide-scrollbars']});const page=await browser.newPage({viewport:{width:1440,height:900}});const errors=[],checks=[],shots=[];page.on('pageerror',e=>errors.push(e.message));
const base=`http://127.0.0.1:${server.address().port}/docs/UI/${encodeURIComponent('仿真原型UI.html')}?design=cli-integration`;
const action=(name,id)=>page.locator(`[data-cr138-settings-action="${name}"][data-id="${id}"]`);
const check=(name,fn)=>Promise.resolve().then(fn).then(()=>checks.push({name,status:'passed'})).catch(e=>{checks.push({name,status:'failed',error:e.message});throw e;});
const open=async(panel,id,fixture='ready',theme='light')=>{await page.goto(`${base}&panel=${panel}&executor=${id}&fixture=${fixture}&theme=${theme}`);await page.waitForSelector(`[data-cr138-${panel}="${id}"]`);await page.waitForTimeout(800);};
const shot=async(name)=>{await page.screenshot({path:path.join(out,name+'.png')});shots.push(name+'.png');};
const scrollState=el=>({top:el.scrollTop,width:el.clientWidth,height:el.clientHeight,scrollHeight:el.scrollHeight,thumb:getComputedStyle(el).scrollbarColor,active:el.className});
try{
 for(const [width,height] of [[1440,900],[1280,720],[390,844]])for(const theme of ['light','dark']){
  await page.setViewportSize({width,height});
  for(const panel of ['sdk','cli']){
   await open(panel,'kimi','missing',theme);
   if(panel==='cli')await action('route-toggle','kimi').click();
   await page.waitForTimeout(800);await shot(`${panel}-${width}-${theme}`);
   await check(`${panel}/${width}/${theme}横向布局`,async()=>assert(await page.locator('.set-scroll').evaluate(e=>e.scrollWidth<=e.clientWidth+2)));
  }
 }
 await page.setViewportSize({width:1440,height:900});
 for(const id of ['mimo','kimi','dsh']){
  await open('sdk',id,'missing');
  await check(`${id}安装入口`,async()=>assert.equal(await action('install',id).count(),1));
  if(id==='dsh'){
   await check('DSH稳定通道不显示rc安装',async()=>assert(await action('install',id).isDisabled()));
   await action('channel',id).selectOption('preview');
  }
  await action('install',id).click();await check(`${id}安装中可取消`,async()=>assert(await action('cancel-task',id).isVisible()));
  await action('cancel-task',id).click();await check(`${id}取消保留未安装`,async()=>assert.equal((await page.evaluate(id=>CR139Settings.projections(id),id)).installed,false));
  await action('install',id).click();await page.waitForTimeout(1250);
  await check(`${id}演示安装成功仍未冒充可用于会话`,async()=>{const p=await page.evaluate(id=>CR139Settings.projections(id),id);assert(p.installed);assert(!p.ready);});
  await action('uninstall-ask',id).click();await page.locator(`[data-cr138-settings-action="uninstall-confirm"][data-id="${id}"]`).click();await page.waitForTimeout(1250);
  await check(`${id}受管卸载`,async()=>assert.equal((await page.evaluate(id=>CR139Settings.projections(id),id)).installed,false));
 }
 await open('sdk','kimi','source-unavailable');await check('发行源不可用明确禁用',async()=>{assert(await action('install','kimi').isDisabled());assert.match(await page.locator('[data-cr138-sdk=kimi]').innerText(),/官方发行源暂不可用/);});await shot('kimi-source-unavailable');
 await open('sdk','mimo','external');await check('外部安装不提供卸载',async()=>assert.equal(await action('uninstall-ask','mimo').count(),0));
 await open('sdk','dsh','node-low');await action('channel','dsh').selectOption('preview');await check('DSH没有合格Node时阻止安装并提示更新',async()=>assert(await action('install','dsh').isDisabled()));
 for(const id of ['mimo','kimi','dsh']){
  await open('cli',id,'ready');await action('route-toggle',id).click();
  await check(`${id}兜底模型可编辑`,async()=>assert(await action('model',id).isEnabled()));
  await action('model',id).selectOption(`${id}-fast`);await action('save',id).click();
  await action('model',id).selectOption(`${id}-chat`);await action('discard',id).click();
  await check(`${id}保存后放弃恢复`,async()=>assert.equal(await action('model',id).inputValue(),`${id}-fast`));
  for(let i=0;i<5;i++)await action('route-add',id).click();
  await check(`${id}模型槽上限5`,async()=>{assert.equal(await action('route-add',id).count(),0);assert.equal(await action('route-remove',id).count(),5);});
  await action('discard',id).click();await check(`${id}放弃未保存槽位`,async()=>assert.equal(await action('route-remove',id).count(),0));
 }
 await open('cli','kimi','ready');await page.locator('[data-cr138-details=kimi] summary').click();await page.waitForTimeout(800);
 const scroll=page.locator('.set-scroll'),diag=page.locator('[data-cr138-scroll="diagnostics:kimi"]');
 await scroll.evaluate(e=>e.scrollTop=0);await page.waitForTimeout(800);const states=[];
 states.push({stage:'initial',root:await scroll.evaluate(scrollState),nested:await diag.evaluate(scrollState)});await shot('scroll-initial');
 await scroll.evaluate(e=>e.scrollTop=180);await page.waitForTimeout(40);states.push({stage:'moving',root:await scroll.evaluate(scrollState)});await shot('scroll-moving');
 await scroll.evaluate(e=>e.scrollTop=220);await page.waitForTimeout(450);await scroll.evaluate(e=>e.scrollTop=250);await page.waitForTimeout(400);states.push({stage:'continuous',root:await scroll.evaluate(scrollState)});await shot('scroll-continuous');
 await page.waitForTimeout(800);states.push({stage:'stopped',root:await scroll.evaluate(scrollState)});await shot('scroll-stopped');
 await diag.scrollIntoViewIfNeeded();await page.waitForTimeout(800);await diag.evaluate(e=>e.scrollTop=70);await page.waitForTimeout(30);states.push({stage:'nested-moving',root:await scroll.evaluate(scrollState),nested:await diag.evaluate(scrollState)});await shot('scroll-nested-moving');await page.waitForTimeout(800);states.push({stage:'nested-stopped',nested:await diag.evaluate(scrollState)});await shot('scroll-nested-stopped');
 const input=action('path','kimi');await input.fill('C:\\Demo Tools\\保留草稿\\mimo.exe');await input.evaluate(e=>{e.focus();e.setSelectionRange(4,12);});const before=await input.evaluate(e=>({value:e.value,start:e.selectionStart,end:e.selectionEnd}));await scroll.evaluate(e=>e.scrollTop+=40);await page.waitForTimeout(800);const after=await input.evaluate(e=>({value:e.value,start:e.selectionStart,end:e.selectionEnd,focused:document.activeElement===e}));
 await check('滚动保留输入草稿焦点和选区',async()=>{assert.deepEqual({value:after.value,start:after.start,end:after.end},before);assert(after.focused);});
 await check('滚动不改变容器宽度',async()=>assert.equal(states[0].root.width,states[1].root.width));
 fs.writeFileSync(out+'/scroll-sequence.json',JSON.stringify(states,null,2));
 for(const id of ['mimo','kimi','dsh']){await open('sdk',id,'ready');await shot('sdk-'+id+'-ready');await open('cli',id,'ready');if(id!=='antigravity')await action('route-toggle',id).click();await page.waitForTimeout(750);await shot('cli-'+id+'-ready');}
 await open('sdk','mimo','missing');await action('version','mimo').selectOption('0.1.17');await action('install','mimo').click();await page.waitForTimeout(1250);await check('MiMo按目标版本安装',async()=>assert.equal((await page.evaluate(()=>CR139Settings.projections('mimo'))).version,'0.1.17'));
 await open('sdk','mimo','update');await page.evaluate(()=>CR139Settings.failNext('mimo','install','模拟发行下载失败'));await action('install','mimo').click();await page.waitForTimeout(1250);await check('失败保留旧成功版本',async()=>assert.equal((await page.evaluate(()=>CR139Settings.projections('mimo'))).version,'0.0.1'));await shot('sdk-update-failed');
 await open('cli','kimi','ready','dark');await page.locator('[data-cr138-details=kimi] summary').click();await diag.scrollIntoViewIfNeeded();await page.waitForTimeout(800);await shot('scroll-dark-initial');await diag.evaluate(e=>e.scrollTop=70);await page.waitForTimeout(30);await shot('scroll-dark-moving');await diag.evaluate(e=>e.scrollTop=90);await page.waitForTimeout(400);await shot('scroll-dark-continuous');await page.waitForTimeout(800);await shot('scroll-dark-stopped');
 await open('cli','kimi','ready');await check('Kimi工具明确取平台授权',async()=>assert.match(await page.locator('[data-cr138-cli=kimi]').innerText(),/平台启用并授权的工具/));
 await check('Antigravity不保留占位卡',async()=>assert.equal(await page.locator('[data-cr138-cli=antigravity]').count(),0));
 await check('ZCode不出现在CLI或SDK活跃目录',async()=>{assert.equal(await page.locator('[data-cr138-cli=zcode]').count(),0);await open('sdk','kimi');assert.equal(await page.locator('[data-cr138-sdk=zcode]').count(),0);});
 await page.goto(base+'&panel=chat&scenario=retired&theme=light');
 await page.waitForSelector('#cr138-chat-scenario');
 await check('退役历史仍可打开且不可发送',async()=>{assert.equal(await page.locator('#cr138-chat-scenario').inputValue(),'retired');assert(await page.locator('.ai-send').first().isDisabled());assert(await page.getByText('此执行器已移除',{exact:true}).isVisible());});await shot('chat-retired');
 for(const theme of ['light','dark']){
  await open('sdk','kimi','ready',theme);
  await check(`${theme} SDK三款官方标识均可解码`,async()=>{for(const id of ['mimo','kimi','dsh']){
   const img=page.locator(`[data-cr138-sdk="${id}"] img[data-cli-asset="${id}"]`);await img.evaluate(e=>e.decode());assert(await img.isVisible());
  }});await shot('sdk-official-logos-'+theme);
  await open('cli','kimi','ready',theme);
  await check(`${theme} CLI三款官方标识均可解码`,async()=>{for(const id of ['mimo','kimi','dsh']){
   const img=page.locator(`[data-cr138-cli="${id}"] img[data-cli-asset="${id}"]`);await img.evaluate(e=>e.decode());assert(await img.isVisible());
  }});await shot('cli-official-logos-'+theme);
  await page.goto(base+`&panel=chat&scenario=kimi&theme=${theme}`);await page.waitForSelector('#ai-anchor-cli [data-cli-asset="kimi"]');
  await page.locator('#ai-anchor-cli').click();await check(`${theme} 会话运行时菜单使用同组标识`,async()=>{for(const id of ['mimo','kimi','dsh']){
   const img=page.locator(`[data-act="ai-cli-set"][data-id="${id}"] img[data-cli-asset="${id}"]`);await img.evaluate(e=>e.decode());assert(await img.isVisible());
  }});await shot('chat-official-logos-'+theme);
 }
 await check('无页面异常',async()=>assert.deepEqual(errors,[]));
} catch(e){console.error(e.stack);process.exitCode=1;}finally{
 const files=['docs/UI/workbench-v4/core.js','docs/UI/workbench-v4/brand-icons/NOTICE.json','docs/UI/workbench-v4/brand-icons/mimo.ico','docs/UI/workbench-v4/brand-icons/kimi.svg','docs/UI/workbench-v4/brand-icons/dsh.svg','docs/UI/workbench-v4/cr138-settings.js','docs/UI/workbench-v4/cr138-settings.css','docs/UI/workbench-v4/cr138-chat.js','docs/UI/仿真原型UI.html','docs/UI/文档/UI-CR049-滚动条按需显示.md','docs/PRD/CR-049-滚动条仅在滚动时显示.md'];
 fs.writeFileSync(out+'/results.json',JSON.stringify({date:'2026-12-09',browser:await browser.version(),scope:'纯设计演示，不证明正式软件或真实CLI',checks,errors,shots,resources:Object.fromEntries(files.map(f=>[f,crypto.createHash('sha256').update(fs.readFileSync(f)).digest('hex')]))},null,2));console.log(JSON.stringify({checks:checks.length,failed:checks.filter(x=>x.status==='failed'),errors,shots:shots.length}));await browser.close();server.close();
}
