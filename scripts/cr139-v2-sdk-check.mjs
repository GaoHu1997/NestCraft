import {chromium} from 'file:///C:/Users/gaohu/AppData/Local/npm-cache/_npx/e41f203b7505f1fb/node_modules/playwright/index.mjs';import {execFileSync} from 'node:child_process';import fs from 'node:fs';import path from 'node:path';import http from 'node:http';import assert from 'node:assert/strict';import crypto from 'node:crypto';
execFileSync(process.execPath,['scripts/cr139-v2-sdk-bundle.mjs'],{stdio:'inherit'});
const root=process.cwd(),out='docs/Test/cr139-v2/software';fs.mkdirSync(out,{recursive:true});
const server=http.createServer((req,res)=>{try{let f=path.resolve(root,'.'+decodeURIComponent(req.url.split('?')[0]));if(!f.startsWith(root+path.sep))throw Error();res.setHeader('Content-Type',({'.html':'text/html; charset=utf-8','.js':'application/javascript','.css':'text/css','.svg':'image/svg+xml','.png':'image/png'})[path.extname(f)]||'text/plain');res.end(fs.readFileSync(f));}catch{res.writeHead(404);res.end();}});await new Promise(r=>server.listen(0,'127.0.0.1',r));
const browser=await chromium.launch({executablePath:'C:/Program Files/Google/Chrome/Application/chrome.exe',headless:true,ignoreDefaultArgs:['--hide-scrollbars']}),page=await browser.newPage({viewport:{width:1440,height:900}}),checks=[],errors=[],shots=[];
page.on('pageerror',e=>errors.push(e.message));const url=`http://127.0.0.1:${server.address().port}/docs/tmp/cr139-v2-sdk-bundle/index.html`;
const names={mimo:'MiMo Code',zcode:'ZCode',dsh:'DeepSeek Harness'};const card=id=>page.locator('.set-sdk-card').filter({has:page.locator('.set-sdk-info b',{hasText:names[id]})});
const check=async(name,fn)=>{try{await fn();checks.push({name,status:'passed'});}catch(e){checks.push({name,status:'failed',error:e.message});throw e;}};
const open=async(panel,id,fixture='ready',theme='light')=>{await page.goto(url+`?fixture=${fixture}&theme=${theme}`);await page.waitForSelector('.set-sdk-card');if(panel==='sdk')await page.getByRole('tab',{name:'SDK 管理',exact:true}).click();await card(id).locator('.set-sdk-select').click();await page.waitForTimeout(150);};
const shot=async(name)=>{await page.screenshot({path:path.join(out,name+'.png')});shots.push(name+'.png');};
try{
 for(const id of ['mimo','zcode','dsh']){
  await open('cli',id,'missing');await card(id).getByRole('tab',{name:'兜底模型',exact:true}).click();
  const model=card(id).locator('select').first();await check(id+'未安装也可配置模型',async()=>assert(await model.isEnabled()));
  const val='demo-'+id+'/'+id+'-fast';await model.selectOption(val);await card(id).getByRole('button',{name:'保存',exact:true}).click();await page.waitForTimeout(150);
  await check(id+'保存真实设置结构',async()=>{const s=await page.evaluate(id=>JSON.parse(window.__cr139Sdk.settings()['cli.preferences.'+id]),id);assert.equal(s.route.fallback.model,val);});
  await model.selectOption('demo-'+id+'/'+id+'-chat');await card(id).getByRole('button',{name:'放弃修改',exact:true}).click();await check(id+'放弃恢复已存值',async()=>assert.equal(await model.inputValue(),val));
  await page.evaluate(()=>window.__cr139Sdk.remount());await page.waitForTimeout(180);await card(id).locator('.set-sdk-select').click();await card(id).getByRole('tab',{name:'兜底模型',exact:true}).click();await check(id+'重挂载回读保留配置',async()=>assert.equal(await card(id).locator('select').first().inputValue(),val));
 }
 for(const id of ['mimo','zcode','dsh']){await open('sdk',id);await shot('sdk-'+id+'-ready');await check(id+'SDK安装操作与所有权',async()=>assert.equal(await card(id).getByRole('button',{name:'卸载',exact:true}).count(),1));}
 for(const [width,height] of [[1440,900],[1280,720],[390,844]])for(const theme of ['light','dark']){
  await page.setViewportSize({width,height});for(const panel of ['sdk','cli']){
   await open(panel,'mimo','missing',theme);if(panel==='cli')await card('mimo').getByRole('tab',{name:'兜底模型',exact:true}).click();await page.waitForTimeout(800);await shot(`${panel}-${width}-${theme}`);
   await check(`${panel}/${width}/${theme}不横向溢出`,async()=>assert(await page.locator('.set-scroll').evaluate(e=>e.scrollWidth<=e.clientWidth+2)));
  }
 }
 await check('无页面异常',async()=>assert.deepEqual(errors,[]));
}catch(e){console.error(e.stack);process.exitCode=1;}finally{fs.writeFileSync(out+'/results.json',JSON.stringify({scope:'生产组件，合成IPC；不证明Tauri/真实安装/模型端到端',browser:await browser.version(),checks,errors,shots,hashes:Object.fromEntries(['src/modules/settings/SettingsSdk.tsx','src/modules/settings/CliRoute.tsx'].map(f=>[f,crypto.createHash('sha256').update(fs.readFileSync(f)).digest('hex')]))},null,2));console.log(JSON.stringify({checks:checks.length,failed:checks.filter(x=>x.status==='failed'),errors,shots:shots.length}));await browser.close();server.close();}
