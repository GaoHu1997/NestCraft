// 可操作设计验证；只读文件与合成页面，不连接正式业务。
import { chromium } from 'file:///C:/Users/gaohu/AppData/Local/npm-cache/_npx/e41f203b7505f1fb/node_modules/playwright/index.mjs';
import { mkdirSync, writeFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { pathToFileURL } from 'node:url';
import assert from 'node:assert/strict';
const out=resolve('docs/Test/cr119/design-v2');mkdirSync(out,{recursive:true});
const browser=await chromium.launch({executablePath:'C:/Program Files/Google/Chrome/Application/chrome.exe',headless:true});
const checks=[],errors=[];
try{
  for(const [width,height,theme] of [[1440,900,'light'],[1440,900,'dark'],[390,844,'light']]){
    const page=await browser.newPage({viewport:{width,height}});page.on('pageerror',e=>errors.push(e.message));
    for(const state of ['normal','empty','loading','error','takeover','evidence','modal']){
      await page.goto(pathToFileURL(resolve('docs/UI/browser-cr119/index.html')).href+`?state=${state}&theme=${theme}`);
      await page.waitForTimeout(100);
      assert.equal(await page.locator('.panel').count(),1);
      if(state==='takeover')assert.match(await page.locator('#status').innerText(),/AI 已暂停/);
      if(state==='empty')assert.ok(await page.locator('.empty').isVisible());
      if(state==='modal'){assert.ok(await page.locator('.modal').isVisible());assert.ok(await page.locator('iframe').isHidden());}
      await page.screenshot({path:resolve(out,`${state}-${width}-${theme}.png`)});checks.push({width,height,theme,state});
    }
    await page.close();
  }
  const page=await browser.newPage({viewport:{width:1440,height:900}});
  await page.goto(pathToFileURL(resolve('docs/UI/browser-cr119/index.html')).href);
  const frame=page.frames()[1];await frame.waitForSelector('#nested');
  // 设计自有合成网页生成的演示图；不使用软件截图冒充预先设计。
  await page.locator('iframe').screenshot({path:resolve('docs/UI/browser-cr119/evidence.png')});
  await page.goto(pathToFileURL(resolve('docs/UI/browser-cr119/index.html')).href+'?state=evidence&filled=1');
  await page.screenshot({path:resolve(out,'evidence-filled.png')});checks.push({state:'evidence-filled'});
  await page.goto(pathToFileURL(resolve('docs/UI/browser-cr119/index.html')).href);const scrollFrame=page.frames()[1];await scrollFrame.waitForSelector('#nested');
  const nested=scrollFrame.locator('#nested');await nested.hover();await page.mouse.wheel(0,100);await page.waitForTimeout(80);
  assert.ok(await nested.evaluate(el=>el.classList.contains('__nc_scroll')));
  assert.equal(await scrollFrame.evaluate(()=>document.documentElement.classList.contains('__nc_scroll')),false);
  await page.screenshot({path:resolve(out,'nested-active.png')});await page.waitForTimeout(760);
  assert.equal(await nested.evaluate(el=>el.classList.contains('__nc_scroll')),false);
  await page.screenshot({path:resolve(out,'nested-stopped.png')});checks.push({state:'nested-scroll'});
  await page.close();assert.deepEqual(errors,[]);
}finally{await browser.close();writeFileSync(resolve(out,'results.json'),JSON.stringify({checks,errors},null,2));}
console.log(`${checks.length} 设计场景通过，${errors.length} 脚本错误`);
