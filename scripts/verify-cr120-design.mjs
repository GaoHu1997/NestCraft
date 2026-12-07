import {chromium} from 'file:///C:/Users/gaohu/AppData/Local/npm-cache/_npx/e41f203b7505f1fb/node_modules/playwright/index.mjs';
import fs from 'node:fs';import path from 'node:path';import {pathToFileURL} from 'node:url';import assert from 'node:assert/strict';import crypto from 'node:crypto';
const out='docs/Test/cr120-design';fs.mkdirSync(out,{recursive:true});const browser=await chromium.launch({executablePath:'C:/Program Files/Google/Chrome/Application/chrome.exe',headless:true,args:['--disable-features=OverlayScrollbar,OverlayScrollbarWinStyle,FluentOverlayScrollbar']});const checks=[],errors=[];
for(const [width,height,theme] of [[1440,900,'light'],[1440,900,'dark'],[390,844,'light']]){
 const page=await browser.newPage({viewport:{width,height}});page.on('pageerror',e=>errors.push(e.message));
 for(const scene of ['ranked','partial','http','empty','baseline','ambiguous','cancelled','legacy']){
 await page.goto('http://127.0.0.1:8767/docs/UI/workbench-v4/index.html'+'?settings=probe&cr120='+scene,{waitUntil:'domcontentloaded',timeout:30000});await page.waitForTimeout(450);if(theme==='dark')await page.evaluate(()=>{document.documentElement.dataset.theme='dark';document.body.dataset.theme='dark'});
 const line=page.locator('[aria-label="指纹归因"]').first();assert.equal(await line.count(),1);assert.ok(!(await line.innerText()).includes('基线库外'));await page.screenshot({path:`${out}/${scene}-${width}-${theme}.png`});checks.push({scene,width,theme,text:await line.innerText()});
 }
 const sc=page.locator('.probe-rows');await sc.evaluate(e=>{e.scrollTop=0});await page.waitForTimeout(850);await sc.hover();await page.waitForTimeout(100);assert.equal(await sc.evaluate(e=>e.classList.contains('scrollbar-active')),false);await page.screenshot({path:`${out}/initial-${width}-${theme}.png`});
 await page.mouse.wheel(0,120);await page.waitForTimeout(100);await page.screenshot({path:`${out}/scroll-${width}-${theme}.png`});
 await page.waitForTimeout(350);await page.mouse.wheel(0,120);await page.waitForTimeout(350);await page.screenshot({path:`${out}/continuous-${width}-${theme}.png`});
 await page.waitForTimeout(850);await page.screenshot({path:`${out}/stopped-${width}-${theme}.png`});await page.close();
}
await browser.close();assert.deepEqual(errors,[]);fs.writeFileSync(out+'/results.json',JSON.stringify({checks,errors,resources:Object.fromEntries(['docs/UI/workbench-v4/cr120.js','docs/UI/workbench-v4/cr099.js','docs/UI/workbench-v4/index.html'].map(f=>[f,crypto.createHash('sha256').update(fs.readFileSync(f)).digest('hex')]))},null,2));console.log(checks.length+' design scenes; '+errors.length+' errors');




