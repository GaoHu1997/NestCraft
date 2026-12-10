import {chromium} from 'file:///C:/Users/gaohu/AppData/Local/npm-cache/_npx/e41f203b7505f1fb/node_modules/playwright/index.mjs';import {execFileSync} from 'node:child_process';import fs from 'node:fs';import path from 'node:path';import http from 'node:http';import assert from 'node:assert/strict';import crypto from 'node:crypto';
execFileSync(process.execPath,['scripts/cr139-v3-sdk-bundle.mjs'],{stdio:'inherit'});
const root=process.cwd(),out='docs/Test/cr139-v3/software';fs.mkdirSync(out,{recursive:true});
const server=http.createServer((req,res)=>{try{const requestPath=decodeURIComponent(req.url.split('?')[0]);let f=path.resolve(root,(['/ui/','/brand/'].some(prefix=>requestPath.startsWith(prefix))?'public':'.')+requestPath);if(!f.startsWith(root+path.sep))throw Error();res.setHeader('Content-Type',({'.html':'text/html; charset=utf-8','.js':'application/javascript','.css':'text/css','.svg':'image/svg+xml','.ico':'image/vnd.microsoft.icon','.png':'image/png'})[path.extname(f)]||'text/plain');res.end(fs.readFileSync(f));}catch{res.writeHead(404);res.end();}});await new Promise(r=>server.listen(0,'127.0.0.1',r));
const browser=await chromium.launch({executablePath:'C:/Program Files/Google/Chrome/Application/chrome.exe',headless:true,ignoreDefaultArgs:['--hide-scrollbars']}),page=await browser.newPage({viewport:{width:1440,height:900}}),checks=[],errors=[],shots=[];
page.on('pageerror',e=>errors.push(e.message));const url=`http://127.0.0.1:${server.address().port}/docs/tmp/cr139-v3-sdk-bundle/index.html`;
const names={mimo:'MiMo Code',kimi:'Kimi Code',dsh:'DeepSeek Harness'};const card=id=>page.locator('.set-sdk-card').filter({has:page.locator('.set-sdk-info b',{hasText:names[id]})});
const check=async(name,fn)=>{try{await fn();checks.push({name,status:'passed'});}catch(e){checks.push({name,status:'failed',error:e.message});throw e;}};
const open=async(panel,id,fixture='ready',theme='light')=>{await page.goto(url+`?fixture=${fixture}&theme=${theme}`);await page.waitForSelector('.set-sdk-card');if(panel==='sdk')await page.getByRole('tab',{name:'SDK 管理',exact:true}).click();await card(id).locator('.set-sdk-select').click();await page.waitForTimeout(150);};
const shot=async(name)=>{await page.screenshot({path:path.join(out,name+'.png')});shots.push(name+'.png');};
try{
 for(const id of ['mimo','kimi','dsh']){
  await open('cli',id,'missing');await card(id).getByRole('tab',{name:'兜底模型',exact:true}).click();
  const model=card(id).locator('select').first();await check(id+'未安装也可配置模型',async()=>assert(await model.isEnabled()));
  const val='demo-'+id+'/'+id+'-fast';await model.selectOption(val);await card(id).getByRole('button',{name:'保存',exact:true}).click();await page.waitForTimeout(150);
  await check(id+'保存真实设置结构',async()=>{const s=await page.evaluate(id=>JSON.parse(window.__cr139Sdk.settings()['cli.preferences.'+id]),id);assert.equal(s.route.fallback.model,val);});
  await model.selectOption('demo-'+id+'/'+id+'-chat');await card(id).getByRole('button',{name:'放弃修改',exact:true}).click();await check(id+'放弃恢复已存值',async()=>assert.equal(await model.inputValue(),val));
  await page.evaluate(()=>window.__cr139Sdk.remount());await page.waitForTimeout(180);await card(id).locator('.set-sdk-select').click();await card(id).getByRole('tab',{name:'兜底模型',exact:true}).click();await check(id+'重挂载回读保留配置',async()=>assert.equal(await card(id).locator('select').first().inputValue(),val));
 }
 for(const id of ['mimo','kimi','dsh']){await open('sdk',id);await shot('sdk-'+id+'-ready');await check(id+'SDK安装操作与所有权',async()=>assert.equal(await card(id).getByRole('button',{name:'卸载',exact:true}).count(),1));}
 for(const [width,height] of [[1440,900],[1280,720],[390,844]])for(const theme of ['light','dark']){
  await page.setViewportSize({width,height});for(const panel of ['sdk','cli']){
   await open(panel,'mimo','missing',theme);if(panel==='cli')await card('mimo').getByRole('tab',{name:'兜底模型',exact:true}).click();await page.waitForTimeout(800);await shot(`${panel}-${width}-${theme}`);
   await check(`${panel}/${width}/${theme}不横向溢出`,async()=>assert(await page.locator('.set-scroll').evaluate(e=>e.scrollWidth<=e.clientWidth+2)));
  }
 }

 await page.setViewportSize({width:1440,height:900});
 await open('cli','kimi');
 await check('退役目标不进入正式设置目录',async()=>{assert.equal(await page.locator('.set-sdk-info b').filter({hasText:/ZCode|Antigravity/}).count(),0);});
 for(const id of ['mimo','kimi','dsh']){
  await open('sdk',id,'missing');if(id==='dsh')await card(id).getByLabel('dsh 版本通道').selectOption('prerelease');
  const install=card(id).getByRole('button',{name:/^安装/});await install.click();
  await check(id+'实际调用安装IPC带版本',async()=>{const call=await page.evaluate(id=>window.__cr139Sdk.trace.findLast(x=>x.cmd==='sdk_run_job'&&x.args.sdkId===id),id);assert.equal(call.args.kind,'install');assert(call.args.version);});
  await check(id+'处理中防止重复安装',async()=>assert(await card(id).locator('.btn.primary').first().isDisabled()));
  await page.waitForTimeout(1850);
  await check(id+'任务终态刷新安装状态',async()=>assert.equal(await card(id).getByRole('button',{name:'卸载',exact:true}).count(),1));
  await card(id).getByRole('button',{name:'卸载',exact:true}).click();
  await page.getByRole('button',{name:'确认',exact:true}).click();await page.waitForTimeout(1800);
  await check(id+'卸载IPC保留偏好',async()=>{const calls=await page.evaluate(()=>window.__cr139Sdk.trace);assert(calls.some(x=>x.cmd==='sdk_run_job'&&x.args.kind==='uninstall'&&x.args.sdkId===id));assert(await page.evaluate(id=>!!window.__cr139Sdk.settings()['cli.preferences.'+id],id));});
 }
 await open('sdk','kimi','install-failed');
 await card('kimi').getByLabel('kimi 目标版本').selectOption('2.9.0');await card('kimi').getByRole('button',{name:/^更新/}).click();await page.waitForTimeout(1850);
 await check('更新失败保留旧实例',async()=>{assert.equal((await page.evaluate(()=>window.__cr139Sdk.states().find(x=>x.id==='kimi'))).version,'2.9.1');assert.equal(await card('kimi').getByRole('button',{name:'卸载',exact:true}).count(),1);});
 await open('sdk','kimi','external');await check('外部安装无受管卸载入口',async()=>assert.equal(await card('kimi').getByRole('button',{name:'卸载',exact:true}).count(),0));
 await open('sdk','dsh','node-low');await card('dsh').getByLabel('dsh 版本通道').selectOption('prerelease');
 await check('Node不足禁止npm安装并保留更新提示',async()=>{assert(await card('dsh').locator('.btn.primary').first().isDisabled());assert.match(await card('dsh').innerText(),/更新 Node/);});await shot('sdk-node-low');
 await open('cli','kimi');await check('平台工具来源按稿显示',async()=>assert.match(await card('kimi').innerText(),/平台启用并授权的工具/));
 for(const theme of ['light','dark']){
  await open('cli','kimi','ready',theme);await card('kimi').getByRole('tab',{name:'兜底模型',exact:true}).click();await card('kimi').locator('summary').click();
  const scroll=page.locator('.set-scroll'),diag=card('kimi').locator('.set-cli-diagnostics-scroll');
  const state=e=>({top:e.scrollTop,width:e.clientWidth,active:e.classList.contains('scrollbar-active'),color:getComputedStyle(e).scrollbarColor,height:e.clientHeight,total:e.scrollHeight});
  await scroll.evaluate(e=>e.scrollTop=0);await page.waitForTimeout(800);const sequence=[];
  sequence.push({stage:'initial',root:await scroll.evaluate(state),nested:await diag.evaluate(state)});await shot('scroll-'+theme+'-initial');
  await scroll.hover();await check(theme+'静止悬停不唤醒',async()=>assert(!(await scroll.evaluate(state)).active));
  await scroll.evaluate(e=>e.scrollTop=150);await page.waitForTimeout(40);sequence.push({stage:'moving',root:await scroll.evaluate(state)});await shot('scroll-'+theme+'-moving');
  await scroll.evaluate(e=>e.scrollTop=170);await page.waitForTimeout(450);await scroll.evaluate(e=>e.scrollTop=200);await page.waitForTimeout(400);sequence.push({stage:'continuous',root:await scroll.evaluate(state)});await shot('scroll-'+theme+'-continuous');
  await page.waitForTimeout(800);sequence.push({stage:'stopped',root:await scroll.evaluate(state)});await shot('scroll-'+theme+'-stopped');
  await diag.scrollIntoViewIfNeeded();await page.waitForTimeout(800);await diag.evaluate(e=>e.scrollTop=60);await page.waitForTimeout(30);sequence.push({stage:'nested-moving',root:await scroll.evaluate(state),nested:await diag.evaluate(state)});await shot('scroll-'+theme+'-nested-moving');
  await page.waitForTimeout(800);sequence.push({stage:'nested-stopped',nested:await diag.evaluate(state)});await shot('scroll-'+theme+'-nested-stopped');
  await check(theme+'滚动显示连续保持停止隐藏',async()=>{assert(!sequence[0].root.active);assert(sequence[1].root.active);assert(sequence[2].root.active);assert(!sequence[3].root.active);assert.equal(sequence[0].root.width,sequence[1].root.width);assert.notEqual(sequence[0].root.color,sequence[1].root.color);assert.equal(sequence[0].root.color,sequence[3].root.color);assert(sequence[4].nested.active);assert(!sequence[4].root.active);assert(!sequence[5].nested.active);});
  const input=card('kimi').getByLabel('kimi 可执行入口');await input.fill(String.raw`C:\Demo Tools\保留草稿\kimi.cmd`);await input.evaluate(e=>{e.focus();e.setSelectionRange(4,12);});const before=await input.evaluate(e=>({value:e.value,start:e.selectionStart,end:e.selectionEnd}));
  await scroll.evaluate(e=>e.scrollTop-=50);await page.waitForTimeout(800);await check(theme+'滚动保留输入焦点草稿选区',async()=>{const after=await input.evaluate(e=>({value:e.value,start:e.selectionStart,end:e.selectionEnd,focused:document.activeElement===e}));assert.deepEqual({value:after.value,start:after.start,end:after.end},before);assert(after.focused);});
  fs.writeFileSync(out+'/scroll-'+theme+'.json',JSON.stringify(sequence,null,2));
 }
 if(process.env.CR139_CHECK_RETIRED==='1'){
  for(const [width,height,theme] of [[1440,900,'light'],[390,844,'dark']]){
   await page.setViewportSize({width,height});await page.goto(url.replace('/index.html','/chat.html')+`?preview=design&theme=${theme}`);
   await page.getByText('历史正文仍可查看。前次验收结果已记录。',{exact:true}).waitFor();
   await check(`退役历史/${width}/${theme}保留正文、身份和草稿`,async()=>{
    assert.equal(await page.evaluate(()=>window.__cr139Chat.current()),'cr139-retired-session');
    assert.equal(await page.evaluate(()=>window.__cr139Chat.retired().cliId),'zcode');
    assert.match(await page.locator('.chat-ta').inputValue(),/原会话中保留的草稿/);
   });
   await check(`退役历史/${width}/${theme}提示并禁发`,async()=>{
    assert(await page.getByText('此执行器已移除',{exact:true}).isVisible());
    assert(await page.getByRole('button',{name:'发送',exact:true}).isDisabled());
    assert.equal(await page.evaluate(()=>window.__cr139Chat.trace.filter(x=>x.command==='chat_send').length),0);
   });await shot('chat-retired-'+width+'-'+theme);
  }
 }
 const verifyBrand=async(scope,id,size)=>{
  const img=scope.locator(`[data-cli="${id}"] img`);
  const data=await img.evaluate(async e=>{await e.decode();return {name:new URL(e.src).pathname,box:e.getBoundingClientRect().width};});
  assert.equal(data.name,`/ui/brand-icons/${id}.${id==='mimo'?'ico':'svg'}`);assert.equal(data.box,size);
 };
 for(const theme of ['light','dark']){
  await page.setViewportSize({width:1440,height:900});
  for(const panel of ['sdk','cli']){
   await open(panel,'kimi','ready',theme);await card('kimi').locator('.set-sdk-select').click();
   await card('dsh').scrollIntoViewIfNeeded();await page.waitForTimeout(750);
   await check(`${theme} ${panel} 显示三款官方标识`,async()=>{for(const id of ['mimo','kimi','dsh'])await verifyBrand(card(id),id,24);});
   await shot(`${panel}-official-logos-${theme}`);
  }
  await page.goto(url.replace('/index.html','/chat.html')+`?preview=design&fixture=runtime-logo&theme=${theme}`);
  const trigger=page.getByRole('button',{name:'切换运行时：kimi'});await verifyBrand(trigger,'kimi',16);await trigger.click();
  const menu=page.getByRole('dialog',{name:'切换运行时'});
  await check(`${theme} 会话选择器使用同一组官方标识`,async()=>{for(const id of ['mimo','kimi','dsh'])await verifyBrand(menu,id,20);});
  await shot(`chat-official-logos-${theme}`);
 }
 await check('无页面异常',async()=>assert.deepEqual(errors,[]));
}catch(e){console.error(e.stack);fs.writeFileSync(out+'/failure.html',await page.content());await shot('failure');process.exitCode=1;}finally{fs.writeFileSync(out+'/results.json',JSON.stringify({scope:'生产组件，合成IPC；不证明Tauri/真实安装/模型端到端',browser:await browser.version(),checks,errors,shots,hashes:Object.fromEntries(['src/modules/settings/SettingsSdk.tsx','src/modules/settings/CliRoute.tsx'].map(f=>[f,crypto.createHash('sha256').update(fs.readFileSync(f)).digest('hex')]))},null,2));console.log(JSON.stringify({checks:checks.length,failed:checks.filter(x=>x.status==='failed'),errors,shots:shots.length}));await browser.close();server.close();}
