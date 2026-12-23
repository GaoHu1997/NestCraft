// CR-183 isolated software verification: real OnlyOfficeDocument React component + production host CSS.
// IPC is stubbed; the cross-origin/native OnlyOffice editor is intentionally not claimed as verified.
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import http from 'node:http';
import { createRequire } from 'node:module';
import { pathToFileURL } from 'node:url';
const require = createRequire(import.meta.url);
const esbuild = require('esbuild');
const { chromium } = await import(pathToFileURL('C:/Users/gaohu/AppData/Local/npm-cache/_npx/e41f203b7505f1fb/node_modules/playwright/index.mjs').href);
const edgePath = ['C:/Program Files (x86)/Microsoft/Edge/Application/msedge.exe','C:/Program Files/Microsoft/Edge/Application/msedge.exe'].find(fs.existsSync);
assert.ok(edgePath, 'Edge executable must exist');

const root = process.cwd();
const outDir = path.resolve('docs/tmp/cr183-software-build');
const shotDir = path.resolve('docs/Test/screenshots/cr183-software');
fs.mkdirSync(outDir, { recursive: true });
fs.mkdirSync(shotDir, { recursive: true });
const harnessSource = `
import React from 'react';
import { createRoot } from 'react-dom/client';
import { OnlyOfficeDocument } from '@/modules/knowledge/OnlyOfficeDocument';
import '@/theme/tokens.css';
import '@/theme/base.css';
import '@/modules/knowledge/knowledge-cr045.css';
import '@/modules/knowledge/document-preview.css';
import '@/modules/knowledge/knowledge-workbench.css';
const params = new URLSearchParams(location.search);
const kind = params.get('kind') || 'docx';
const mode = params.get('mode') || 'ready';
window.__crMode = mode;
const info = { noteId: 'isolated-note', title: kind.toUpperCase() + ' sample', relativeUri: 'isolated.' + kind, kind: 'office' };
function View() { return <main style={{height:'100vh',width:'100vw',display:'flex',overflow:'hidden'}}><div className="knowledge-workspace" style={{height:'100%',width:'100%',display:'flex'}}><div className="kw-reading-area"><header className="kw-document-head" style={{height:44,flex:'none'}}>CR-183 isolated Reader</header><div className="kw-reading-body"><section className="kb-main kw-document" data-pane="kb-document" style={{display:'flex',flexDirection:'column',flex:'1 1 320px',minWidth:0,minHeight:0,overflow:'hidden'}}><div className="kw-doc-pane"><div className="kw-scroll"><OnlyOfficeDocument libraryId="isolated" info={info} editing={false} visible={true} onCommitted={()=>{}} onPlugins={()=>{}} onExport={()=>{}} /></div></div></section></div></div></div></main>; }
createRoot(document.getElementById('root')).render(<View/>);
`;
fs.writeFileSync(path.join(outDir, 'harness.tsx'), harnessSource, 'utf8');
fs.writeFileSync(path.join(outDir, 'harness-no-preview.tsx'), harnessSource.replace("import '@/modules/knowledge/document-preview.css';\n", ''), 'utf8');
const stubs = {
  'cr183-api': `export async function invoke(command, args) { const mode=window.__crMode||'ready'; if(command==='kb_onlyoffice_state') return mode==='missing'?{installed:false,running:false,error:''}:mode==='error'?{installed:true,running:false,phase:'failed',error:'isolated failure'}:{installed:true,running:true,error:''}; if(command==='kb_onlyoffice_open') { if(mode==='error') throw new Error('isolated open failure'); const url=mode==='empty'?'about:blank':mode==='short'?'data:text/html,<html><body style="margin:0;background:%23fafafa"><p style="margin:8px">Short sample</p></body></html>':'data:text/html,<html><body style="margin:0;background:%23fafafa"><div style="padding:24px;font:16px sans-serif">Isolated Office viewport</div></body></html>'; return {sessionId:'isolated-session',url,phase:'saved',error:'',relativeUri:'isolated',hash:'fixture',saved:0,converted:false,ready:true}; } if(command==='kb_onlyoffice_close'||command==='kb_onlyoffice_cancel_open')return true; if(command==='kb_onlyoffice_session')return {sessionId:'isolated-session',url:'about:blank',phase:'saved',error:'',relativeUri:'isolated',hash:'fixture',saved:0,converted:false,ready:true}; throw new Error('Unexpected IPC '+command); }`,
};
const stubPlugin = { name:'cr183-stub-api', setup(build) { build.onResolve({filter:/^@\/api$/},()=>({path:'cr183-api',namespace:'cr183'})); build.onLoad({filter:/.*/,namespace:'cr183'},args=>({contents:stubs[args.path],loader:'js',resolveDir:root})); } };
await esbuild.build({entryPoints:[path.join(outDir,'harness.tsx'),path.join(outDir,'harness-no-preview.tsx')],bundle:true,outdir:outDir,entryNames:'[name]',format:'esm',jsx:'automatic',loader:{'.css':'css','.woff':'file','.woff2':'file','.ttf':'file','.png':'file','.svg':'file'},assetNames:'[name]',plugins:[stubPlugin],define:{'process.env.NODE_ENV':'"development"'},logLevel:'silent'});
fs.writeFileSync(path.join(outDir,'index.html'),'<!doctype html><html data-theme="light"><head><meta charset="utf-8"><title>CR-183 software harness</title><link rel="stylesheet" href="harness.css"></head><body style="margin:0"><div id="root"></div><script type="module" src="harness.js"></script></body></html>','utf8');
fs.writeFileSync(path.join(outDir,'index-no-preview.html'),'<!doctype html><html data-theme="light"><head><meta charset="utf-8"><title>CR-183 software harness without lazy preview CSS</title><link rel="stylesheet" href="harness-no-preview.css"></head><body style="margin:0"><div id="root"></div><script type="module" src="harness-no-preview.js"></script></body></html>','utf8');
const server=http.createServer((req,res)=>{const pathname=decodeURIComponent(new URL(req.url||'/', 'http://127.0.0.1').pathname);if(pathname==='/favicon.ico'){res.statusCode=204;res.end();return;}const file=path.join(outDir,pathname==='/'?'index.html':pathname.replace(/^\//,''));try{const data=fs.readFileSync(file);const ext=path.extname(file);res.setHeader('content-type',ext==='.js'?'text/javascript':ext==='.css'?'text/css':ext==='.svg'?'image/svg+xml':'text/html');res.end(data);}catch{res.statusCode=404;res.end('not found');}});
await new Promise(resolve=>server.listen(0,'127.0.0.1',resolve));
const browser=await chromium.launch({executablePath:edgePath,headless:true,ignoreDefaultArgs:['--hide-scrollbars']});
const page=await browser.newPage({viewport:{width:1440,height:900},deviceScaleFactor:1});
const errors=[];page.on('console',message=>{if(message.type()==='error')errors.push(message.text());});page.on('pageerror',error=>errors.push(String(error)));
const base=`http://127.0.0.1:${server.address().port}/`;
const checks=[];
try {
  await page.goto(`${base}index-no-preview.html?kind=docx`,{waitUntil:'load'});
  await page.waitForSelector('.kw-onlyoffice-frame');
  const firstOpen=await page.evaluate(()=>{const host=document.querySelector('.kw-onlyoffice').getBoundingClientRect(),slot=document.querySelector('.kw-scroll').getBoundingClientRect(),style=getComputedStyle(document.querySelector('.kw-scroll'));return {slotBottomGap:Math.round(slot.bottom-host.bottom),scrollSlotDisplay:style.display,scrollSlotOverflow:style.overflow,previewStylesheetLoaded:Array.from(document.styleSheets).some(sheet=>sheet.href?.includes('harness.css'))};});
  assert.equal(firstOpen.slotBottomGap,0,'first Office open without preview CSS fills the real Reader scroll slot');
  assert.equal(firstOpen.scrollSlotDisplay,'flex','first Office open has flex height transfer');
  assert.equal(firstOpen.scrollSlotOverflow,'auto','first Office open keeps native scroll overflow');
  checks.push({name:'first-open (no document-preview.css): real nested slot flex-fills with overflow:auto',metrics:firstOpen});
  const beforeCss=await page.evaluate(()=>{const style=document.createElement('style');style.id='cr183-historical-before-css';style.textContent='.knowledge-workspace .kw-onlyoffice {height:calc(100vh - 200px)!important;min-height:640px!important;flex:0 0 auto!important}.knowledge-workspace .kw-onlyoffice-frame {min-height:500px!important}';document.head.appendChild(style);const host=document.querySelector('.kw-onlyoffice').getBoundingClientRect(),slot=document.querySelector('.kw-scroll').getBoundingClientRect();return {slotHeight:slot.height,hostHeight:host.height,bottomGap:Math.round(slot.bottom-host.bottom)};});
  assert.ok(beforeCss.bottomGap>100 && beforeCss.bottomGap<200,`historical CSS should reproduce a large gap: ${JSON.stringify(beforeCss)}`);
  await page.screenshot({path:path.join(shotDir,'docx-1440-before-css-baseline.png')});
  checks.push({name:'historical pre-fix CSS on same Reader DOM reproduces >100px bottom gap',metrics:beforeCss});
  for(const kind of ['docx','pptx','xlsx']) {
    await page.setViewportSize({width:1440,height:900});
    await page.goto(`${base}?kind=${kind}`,{waitUntil:'load'});
    await page.waitForSelector('.kw-onlyoffice-frame');
    await page.waitForTimeout(80);
    const metrics=await page.evaluate(()=>{const host=document.querySelector('.kw-onlyoffice'),frame=document.querySelector('.kw-onlyoffice-frame'),slot=document.querySelector('.kw-scroll'),r=host.getBoundingClientRect(),s=slot.getBoundingClientRect(),f=frame.getBoundingClientRect(),slotStyle=getComputedStyle(slot);return {hostHeight:r.height,slotBottomGap:Math.round(s.bottom-r.bottom),iframeHeight:f.height,iframeBottomGap:Math.round(r.bottom-f.bottom),horizontalOverflow:document.documentElement.scrollWidth-document.documentElement.clientWidth,hostMinHeight:getComputedStyle(host).minHeight,frameMinHeight:getComputedStyle(frame).minHeight,scrollSlotDisplay:slotStyle.display,scrollSlotOverflow:slotStyle.overflow,realReaderChain:slot.parentElement?.classList.contains('kw-doc-pane')&&host.parentElement===slot};});
    assert.ok(metrics.hostHeight>400,`${kind}: host fills reader slot`);
    assert.equal(metrics.slotBottomGap,0,`${kind}: host reaches parent slot bottom`);
    assert.ok(metrics.iframeHeight>300,`${kind}: iframe fills usable host region`);
    assert.equal(metrics.iframeBottomGap,0,`${kind}: iframe reaches available host bottom`);
    assert.equal(metrics.horizontalOverflow,0,`${kind}: no horizontal page overflow`);
    assert.equal(metrics.hostMinHeight,'0px');assert.equal(metrics.frameMinHeight,'0px');
    assert.equal(metrics.scrollSlotDisplay,'flex',`${kind}: actual kw-scroll is a flex column`);assert.equal(metrics.scrollSlotOverflow,'auto',`${kind}: Reader scroll slot retains native auto overflow`);
    assert.equal(metrics.realReaderChain,true,`${kind}: DOM chain matches .kw-doc-pane > .kw-scroll > OnlyOfficeDocument`);
    await page.screenshot({path:path.join(shotDir,`${kind}-1440-light.png`)});
    checks.push({name:`${kind}: host and iframe fill parent geometry, bottom gap 0`,metrics});
  }
  for(const mode of ['short','empty']) {
    await page.setViewportSize({width:1440,height:900});
    await page.goto(`${base}?kind=docx&mode=${mode}`,{waitUntil:'load'});
    await page.waitForSelector('.kw-onlyoffice-frame');
    const state=await page.evaluate(()=>{const host=document.querySelector('.kw-onlyoffice').getBoundingClientRect(),slot=document.querySelector('.kw-scroll').getBoundingClientRect(),frame=document.querySelector('.kw-onlyoffice-frame'),rect=frame.getBoundingClientRect(),style=getComputedStyle(document.querySelector('.kw-scroll'));return {slotBottomGap:Math.round(slot.bottom-host.bottom),iframeBottomGap:Math.round(host.bottom-rect.bottom),iframeHeight:rect.height,src:frame.getAttribute('src'),scrollSlotDisplay:style.display,scrollSlotOverflow:style.overflow};});
    assert.equal(state.slotBottomGap,0,`${mode}: host fills reader slot`);assert.equal(state.iframeBottomGap,0,`${mode}: empty/short frame keeps bottom aligned`);assert.ok(state.iframeHeight>300);assert.equal(state.scrollSlotDisplay,'flex');assert.equal(state.scrollSlotOverflow,'auto');
    if(mode==='empty') assert.equal(state.src,'about:blank','empty state uses blank isolated frame');
    await page.screenshot({path:path.join(shotDir,`${mode}-1440-light.png`)});
    checks.push({name:`${mode}: synthetic Office frame retains full host geometry`,metrics:state});
  }
  await page.setViewportSize({width:390,height:844});
  await page.goto(`${base}?kind=xlsx`,{waitUntil:'load'});await page.waitForSelector('.kw-onlyoffice-frame');
  const narrow=await page.evaluate(()=>({viewport:document.documentElement.clientWidth,documentWidth:document.documentElement.scrollWidth,host:document.querySelector('.kw-onlyoffice').getBoundingClientRect().toJSON(),frame:document.querySelector('.kw-onlyoffice-frame').getBoundingClientRect().toJSON(),slot:document.querySelector('.kw-scroll').getBoundingClientRect().toJSON()}));
  assert.equal(narrow.documentWidth,narrow.viewport,'390px: no page horizontal overflow');assert.equal(Math.round(narrow.slot.bottom-narrow.host.bottom),0);assert.equal(Math.round(narrow.host.bottom-narrow.frame.bottom),0);
  await page.screenshot({path:path.join(shotDir,'xlsx-390-light.png')});checks.push({name:'390px Excel: no page overflow, host/iframe bottom gaps 0',metrics:narrow});
  await page.setViewportSize({width:900,height:700});await page.goto(`${base}?kind=docx`,{waitUntil:'load'});await page.waitForSelector('.kw-onlyoffice-frame');
  const compact=await page.evaluate(()=>({client:document.documentElement.clientWidth,scroll:document.documentElement.scrollWidth,host:document.querySelector('.kw-onlyoffice').getBoundingClientRect().toJSON(),frame:document.querySelector('.kw-onlyoffice-frame').getBoundingClientRect().toJSON(),slot:document.querySelector('.kw-scroll').getBoundingClientRect().toJSON()}));
  assert.equal(compact.client,compact.scroll);assert.equal(Math.round(compact.slot.bottom-compact.host.bottom),0);assert.equal(Math.round(compact.host.bottom-compact.frame.bottom),0);checks.push({name:'900x700 Word: no overflow and bottom gaps 0',metrics:compact});
  for(const mode of ['missing','error']){await page.setViewportSize({width:390,height:844});await page.goto(`${base}?kind=docx&mode=${mode}`,{waitUntil:'load'});await page.waitForSelector('.kw-onlyoffice');await page.waitForTimeout(80);const state=await page.evaluate(()=>{const h=document.querySelector('.kw-onlyoffice'),s=document.querySelector('.kw-scroll');return {phase:h.dataset.phase,slotGap:Math.round(s.getBoundingClientRect().bottom-h.getBoundingClientRect().bottom),hasAction:!!h.querySelector('button'),overflow:document.documentElement.scrollWidth-document.documentElement.clientWidth};});assert.equal(state.slotGap,0,`${mode}: state fills slot`);assert.equal(state.overflow,0,`${mode}: no horizontal overflow`);assert.ok(state.hasAction,`${mode}: recovery/action control remains visible`);await page.screenshot({path:path.join(shotDir,`${mode}-390-light.png`)});checks.push({name:`${mode}: status fills slot, action remains visible, no overflow`,metrics:state});}
  await page.setViewportSize({width:1440,height:900});await page.goto(`${base}?kind=pptx`,{waitUntil:'load'});await page.waitForSelector('.kw-onlyoffice-frame');await page.evaluate(()=>document.documentElement.dataset.theme='dark');await page.screenshot({path:path.join(shotDir,'pptx-1440-dark.png')});
  assert.deepEqual(errors,[],'no browser errors');
  const report={feature:'FEAT-009',change:'CR-183',design:'UI-CR048-KB-v15.2',checks:checks.length,passed:checks.length,failed:0,checkDetails:checks,pageErrors:errors,scroll:{outerReaderHostGeometry:'covered only for host layout',onlyOfficeIframeInternal700msAndNestedScroll:'not verified: isolated cross-origin iframe/native editor unavailable'},screenshots:fs.readdirSync(shotDir).filter(name=>name.endsWith('.png')).sort(),boundary:'Real OnlyOfficeDocument React component mounted with stubbed IPC and production host CSS; not Tauri/WebView2 or real OnlyOffice kernel.'};
  fs.writeFileSync(path.resolve('docs/Test/cr183-software-results.json'),JSON.stringify(report,null,2)+'\n','utf8');
  console.log(`CR-183 software: ${checks.length}/${checks.length} passed, ${errors.length} page errors; OnlyOffice iframe internal dynamic scroll not verified.`);
} finally {await browser.close();server.close();}
