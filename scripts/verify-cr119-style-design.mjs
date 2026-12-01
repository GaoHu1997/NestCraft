import {chromium} from 'file:///C:/Users/gaohu/AppData/Local/npm-cache/_npx/e41f203b7505f1fb/node_modules/playwright/index.mjs';
import {mkdirSync,writeFileSync} from 'node:fs';import {resolve} from 'node:path';import {pathToFileURL} from 'node:url';import assert from 'node:assert/strict';
const out=resolve('docs/Test/cr119/style-v3');mkdirSync(out,{recursive:true});const checks=[],errors=[];
const browser=await chromium.launch({executablePath:'C:/Program Files/Google/Chrome/Application/chrome.exe',headless:true});
try{
 for(const [width,height,theme,panelWidth] of [[1440,900,'light',720],[1440,900,'dark',720],[1100,700,'light',400],[390,844,'light',360]]){
  const page=await browser.newPage({viewport:{width,height}});page.on('pageerror',e=>errors.push(e.message));
  for(const state of ['normal','empty','multiple','takeover','loading','error','evidence','records-empty','menu','modal']){
   await page.goto(pathToFileURL(resolve('docs/UI/browser-cr119/v3.html')).href+`?state=${state}&theme=${theme}&panelWidth=${panelWidth}`);await page.waitForTimeout(120);
   const metrics=await page.evaluate(()=>{const toolbar=document.querySelector('.browser-toolbar').getBoundingClientRect(),head=document.querySelector('.wb-aux-head').getBoundingClientRect();return {head:head.height,toolbar:toolbar.height,overflow:document.documentElement.scrollWidth>innerWidth}});
   assert.equal(metrics.head,42);assert.equal(metrics.toolbar,48);assert.equal(metrics.overflow,false);
   if(state==='takeover')assert.equal(await page.locator('#takeover').innerText(),'恢复 AI');
   if(state==='menu')assert.ok(await page.locator('.browser-more').isVisible());
   await page.screenshot({path:resolve(out,`${state}-${width}-${theme}-${panelWidth}.png`)});checks.push({width,height,theme,panelWidth,state,metrics});
  }await page.close();
 }
 const page=await browser.newPage({viewport:{width:1440,height:900}});await page.goto(pathToFileURL(resolve('docs/UI/browser-cr119/v3.html')).href);const frame=page.frames()[1];await frame.waitForSelector('#nested');
 await page.locator('iframe').screenshot({path:resolve('docs/UI/browser-cr119/evidence-v3.png')});
 const n=frame.locator('#nested');await n.hover();await page.mouse.wheel(0,100);await page.waitForTimeout(80);assert.ok(await n.evaluate(e=>e.classList.contains('__nc_scroll')));assert.equal(await frame.evaluate(()=>document.documentElement.classList.contains('__nc_scroll')),false);await page.screenshot({path:resolve(out,'nested-active.png')});await page.waitForTimeout(760);assert.equal(await n.evaluate(e=>e.classList.contains('__nc_scroll')),false);await page.screenshot({path:resolve(out,'nested-stopped.png')});checks.push({state:'nested-scroll'});await page.close();assert.deepEqual(errors,[]);
}finally{await browser.close();writeFileSync(resolve(out,'results.json'),JSON.stringify({checks,errors},null,2))}console.log(`${checks.length} 设计检查通过，${errors.length} 页面错误`);
