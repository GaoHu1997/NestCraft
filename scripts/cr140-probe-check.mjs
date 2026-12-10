import { chromium } from 'file:///C:/Users/gaohu/AppData/Local/npm-cache/_npx/e41f203b7505f1fb/node_modules/playwright/index.mjs';
import fs from 'node:fs';
import assert from 'node:assert/strict';
import crypto from 'node:crypto';
import {build} from 'esbuild';
import http from 'node:http';
import path from 'node:path';
const out='docs/Test/cr140-probe';fs.mkdirSync(out,{recursive:true});
const bundle='docs/Test/cr140-probe-bundle';fs.mkdirSync(bundle,{recursive:true});
await build({entryPoints:['scripts/cr120-harness.tsx'],bundle:true,format:'esm',target:'es2022',outfile:`${bundle}/harness.js`,alias:{'@':path.resolve('src')},loader:{'.css':'css'},jsx:'automatic',logLevel:'warning',define:{'process.env.NODE_ENV':'"production"'}});
fs.writeFileSync(`${bundle}/index.html`,'<!doctype html><html lang="zh-CN"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><link rel="stylesheet" href="harness.css"></head><body><div id="root"></div><script type="module" src="harness.js"></script></body></html>');
const taskRoot=process.cwd(),mime={'.html':'text/html','.js':'text/javascript','.css':'text/css','.png':'image/png','.svg':'image/svg+xml'};
const server=http.createServer((req,res)=>{try{const f=path.resolve(taskRoot,'.'+decodeURIComponent(req.url.split('?')[0]));if(!f.startsWith(taskRoot+path.sep))throw Error('scope');res.setHeader('Content-Type',mime[path.extname(f)]||'text/plain');res.end(fs.readFileSync(f));}catch{res.writeHead(404);res.end('not found')}}).listen(8796,'127.0.0.1');
const browser=await chromium.launch({executablePath:'C:/Program Files/Google/Chrome/Application/chrome.exe',headless:true});
const results=[],errors=[];
const appHtml='<html lang="zh-CN"><head><meta name="viewport" content="width=device-width,initial-scale=1"></head><body><div id="root"></div><script type="module">import RefreshRuntime from "/@react-refresh";RefreshRuntime.injectIntoGlobalHook(window);window.$RefreshReg$=()=>{};window.$RefreshSig$=()=>type=>type;window.__vite_plugin_react_preamble_installed__=true;</script><script type="module" src="/scripts/cr120-harness.tsx"></script></body></html>';
try {
for(const [width,height,theme] of [[1440,900,'light'],[1440,900,'dark'],[1100,700,'light'],[390,844,'light'],[390,844,'dark']]) {
 for(const kind of (process.env.CR140_PROBE_KIND ? [process.env.CR140_PROBE_KIND] : ['design','software'])) {
  const p=await browser.newPage({viewport:{width,height}});p.on('pageerror',e=>errors.push({kind,width,message:e.message}));
  const target=kind==='design'?'http://127.0.0.1:8796/docs/UI/仿真原型UI.html?settings=probe':`http://127.0.0.1:8796/${bundle}/index.html?preview=design`;
  await p.goto(target,{waitUntil:'networkidle'});
  // Vite在首个动态依赖预优化后会失效旧hash；只重载夹具页面，不改服务/产品配置。
  if(kind==='software' && await toolbarMissing(p)) { await p.reload({waitUntil:'networkidle'}); errors.splice(0,errors.length,...errors.filter(e=>!e.message.includes('Failed to fetch dynamically imported module'))); }
  await p.evaluate(t=>{document.documentElement.dataset.theme=t;document.body.dataset.theme=t},theme);
  const toolbar=p.locator('.cr140-probe-toolbar');try { await toolbar.waitFor(); } catch(e) { await p.screenshot({path:`${out}/${kind}-failure.png`});fs.writeFileSync(`${out}/${kind}-failure.txt`,await p.locator('body').innerText());throw e; }
  const provider=p.getByLabel('选择供应商',{exact:true}), model=p.getByLabel('选择模型',{exact:true}), history=p.getByRole('button',{name:'历史记录',exact:true});
  const boxes=await Promise.all([provider.boundingBox(),model.boundingBox(),history.boundingBox(),toolbar.boundingBox()]);
  assert.equal(await p.locator('.probe-head').count(),0);
  if(width>=1100)assert.ok(Math.abs(boxes[0].y-boxes[2].y)<5,`${kind} desktop not same row`);
  assert.ok(Math.abs(boxes[2].x+boxes[2].width-boxes[3].x-boxes[3].width)<2,`${kind} history not right aligned`);
  const overflow=await p.evaluate(()=>document.documentElement.scrollWidth>innerWidth);assert.equal(overflow,false);
  await p.screenshot({path:`${out}/${kind}-${width}-${theme}-idle.png`});
  await history.click();await p.getByRole('listbox',{name:'历史检测记录',exact:true}).waitFor();
  const pop=p.locator('.probe-hist-pop'), popBox=await pop.boundingBox();assert.ok(popBox.x>=0&&popBox.x+popBox.width<=width+1);
  await p.screenshot({path:`${out}/${kind}-${width}-${theme}-history.png`});
  const option=p.locator('.probe-hist-item').first();if(await option.count())await option.click();
  else await history.click();
  assert.equal(await pop.count(),0);
  const scroll=p.locator('.probe-rows'), parent=p.locator('.set-scroll');
  await scroll.evaluate(e=>{e.scrollTop=0});await p.waitForTimeout(850);
  const snapshot=async()=>({top:await scroll.evaluate(e=>e.scrollTop),width:await scroll.evaluate(e=>e.clientWidth),active:await scroll.evaluate(e=>e.classList.contains('scrollbar-active')),parentActive:await parent.evaluate(e=>e.classList.contains('scrollbar-active')),provider:await provider.inputValue(),model:await model.inputValue()});
  await scroll.hover();await p.waitForTimeout(850);const before=await snapshot();assert.equal(before.active,false);
  await p.screenshot({path:`${out}/${kind}-${width}-${theme}-scroll-idle.png`});
  await p.mouse.wheel(0,100);await p.waitForTimeout(100);const active=await snapshot();assert.ok(active.top>0&&active.active&&!active.parentActive);
  await p.screenshot({path:`${out}/${kind}-${width}-${theme}-scroll-active.png`});
  await p.waitForTimeout(350);await p.mouse.wheel(0,100);await p.waitForTimeout(350);assert.ok((await snapshot()).active);
  await p.screenshot({path:`${out}/${kind}-${width}-${theme}-scroll-continuous.png`});
  await p.waitForTimeout(850);const after=await snapshot();assert.equal(after.active,false);assert.equal(after.width,before.width);assert.equal(after.provider,before.provider);assert.equal(after.model,before.model);
  await p.screenshot({path:`${out}/${kind}-${width}-${theme}-scroll-stopped.png`});
  if(kind==='software') {
   await provider.selectOption('p');await model.selectOption('gpt-6.2-sol');await p.getByRole('button',{name:'开始检测',exact:true}).click();await p.getByRole('button',{name:'停止指纹采样',exact:true}).waitFor();
   await p.screenshot({path:`${out}/${kind}-${width}-${theme}-running.png`});await p.getByRole('button',{name:'停止指纹采样',exact:true}).click();await p.waitForTimeout(700);assert.match(await p.getByLabel('指纹归因').innerText(),/已停止/);
   await history.click();await p.keyboard.press('Escape');assert.equal(await pop.count(),0);
   await history.click();await p.locator('.set-head h2').click();assert.equal(await pop.count(),0);
  }
  results.push({kind,width,height,theme,boxes,before,active,after,overflow});await p.close();
 }
}
assert.deepEqual(errors,[]);
} finally {
 await browser.close();
 server.close();
 fs.writeFileSync(`${out}/results.json`,JSON.stringify({results,errors,resources:Object.fromEntries(['docs/UI/workbench-v4/cr085-settings.js','docs/UI/workbench-v4/cr140-probe.css','src/modules/settings/SettingsModelProbe.tsx','src/modules/settings/cr120-probe.css'].map(f=>[f,crypto.createHash('sha256').update(fs.readFileSync(f)).digest('hex')]))},null,2));
}
console.log(`${results.length} layout/interaction/scroll scenes, ${errors.length} errors`);
async function toolbarMissing(p){await p.waitForTimeout(1000);return await p.locator('.cr140-probe-toolbar').count()===0;}
