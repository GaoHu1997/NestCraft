import fs from 'node:fs';
import path from 'node:path';
import {createRequire} from 'node:module';
import {pathToFileURL} from 'node:url';
import {createHash} from 'node:crypto';
const require=createRequire(import.meta.url);
const {chromium}=require('C:/Users/gaohu/AppData/Local/npm-cache/_npx/e41f203b7505f1fb/node_modules/playwright');
const out=path.resolve('docs/Test/screenshots/cr231-design');fs.mkdirSync(out,{recursive:true});
const browser=await chromium.launch({channel:'msedge',headless:true,ignoreDefaultArgs:['--hide-scrollbars']});
const page=await browser.newPage({viewport:{width:1440,height:900}});const checks=[],errors=[];
page.on('pageerror',e=>errors.push(e.message));
const check=(name,pass)=>{checks.push({name,pass:!!pass});console.log((pass?'通过':'失败')+'：'+name)};
try{
 for(const theme of ['light','dark']){
  const url=pathToFileURL(path.resolve('docs/UI/仿真原型UI.html'));url.searchParams.set('design','collaboration-cr231');url.searchParams.set('theme',theme);await page.goto(url.href);await page.locator('#history .cr231-row').last().waitFor();
  check(theme+'：公开入口直接打开内部稿',page.url().includes('collaboration-cr231/index.html'));
  await page.check('#enabled');check(theme+'：显式新合同设置可操作',await page.locator('#settings').isVisible());
  for(const state of ['loading','error','expired','forbidden','blocked','legacy']){await page.selectOption('#scene',state);check(theme+'：'+state+'不允许执行',await page.locator('#approve').isDisabled());await page.screenshot({path:path.join(out,theme+'-'+state+'.png')})}
  await page.selectOption('#scene','ready');await page.click('#approve');check(theme+'：批准产生新修订',(await page.locator('#revision').innerText())==='计划 r2');
  await page.click('#refresh');await page.click('#reject');check(theme+'：拒绝保留旧计划',(await page.locator('#revision').innerText())==='计划 r1'&&(await page.locator('#decision').innerText()).includes('已拒绝'));
  await page.click('#refresh');
  await page.locator('#history').hover();await page.waitForTimeout(800);check(theme+'：hover不唤醒',!await page.locator('#history').evaluate(e=>e.classList.contains('scrollbar-active')));
  const width=await page.locator('#history').evaluate(e=>e.clientWidth);
  await page.screenshot({path:path.join(out,theme+'-idle.png')});
  await page.locator('#history').evaluate(e=>e.scrollTop=60);await page.waitForTimeout(80);check(theme+'：实际滚动显示且嵌套隔离',await page.locator('#history').evaluate(e=>e.classList.contains('scrollbar-active')&&!e.closest('article').classList.contains('scrollbar-active')));
  await page.locator('#history').evaluate(e=>{window.cr231Scroll=setInterval(()=>e.scrollTop+=1,90)});await page.screenshot({path:path.join(out,theme+'-scrolling.png')});await page.evaluate(()=>clearInterval(window.cr231Scroll));await page.waitForTimeout(400);await page.locator('#history').evaluate(e=>e.scrollTop=120);await page.waitForTimeout(400);check(theme+'：连续滚动续时',await page.locator('#history').evaluate(e=>e.classList.contains('scrollbar-active')));
  await page.waitForTimeout(400);await page.screenshot({path:path.join(out,theme+'-stopped.png')});check(theme+'：700ms后隐藏且宽度不变',await page.locator('#history').evaluate((e,w)=>!e.classList.contains('scrollbar-active')&&e.clientWidth===w,width));
  await page.locator('#draft').evaluate(e=>{e.value=Array.from({length:30},(_,i)=>'草稿'+i).join('\n');e.focus();e.setSelectionRange(2,4);e.scrollTop=100});await page.waitForTimeout(800);check(theme+'：原生编辑草稿及选区保留',await page.locator('#draft').evaluate(e=>e.selectionStart===2&&e.selectionEnd===4&&e.value.includes('草稿29')));
 }
 await page.setViewportSize({width:390,height:844});check('窄屏没有页面横向溢出',await page.evaluate(()=>document.documentElement.scrollWidth<=innerWidth));await page.screenshot({path:path.join(out,'narrow.png'),fullPage:true});
 check('无页面异常',errors.length===0);
}finally{const files=['index.html','style.css','app.js'].map(f=>'docs/UI/collaboration-cr231/'+f);fs.writeFileSync('docs/Test/cr231-design-results.json',JSON.stringify({time:new Date().toISOString(),checks,errors,hashes:Object.fromEntries(files.map(f=>[f,createHash('sha256').update(fs.readFileSync(f)).digest('hex')]))},null,2));await browser.close()}
if(checks.some(c=>!c.pass)||errors.length)process.exitCode=1;
