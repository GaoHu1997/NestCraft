import assert from 'node:assert/strict';
import { build } from 'esbuild';
import { createRequire } from 'node:module';
import { mkdir, readFile, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { pathToFileURL } from 'node:url';

const nodePaths = process.env.NODE_PATH?.split(path.delimiter).filter(Boolean);
const bundled = await build({stdin:{contents:`export {EditorState,Compartment} from '@codemirror/state';export {ensureSyntaxTree} from '@codemirror/language';export {highlightTree,classHighlighter} from '@lezer/highlight';export * from './src/modules/editor/syntax';export * from './scripts/editor-syntax-fixtures';`,resolveDir:process.cwd(),loader:'ts'},bundle:true,platform:'node',format:'esm',write:false,nodePaths});
const api = await import('data:text/javascript;base64,' + Buffer.from(bundled.outputFiles[0].contents).toString('base64'));
const checks = [];
const check = (name, actual, expected=true) => { assert.deepEqual(actual,expected,name); checks.push(name); };
for (const sample of api.syntaxSamples) {
  check(`${sample.path} 映射`,api.syntaxIdFor(sample.path),sample.id);
  const state=api.EditorState.create({doc:sample.text,extensions:[api.languageFor(sample.path)]});
  const tree=api.ensureSyntaxTree(state,state.doc.length,1000);
  const tokens=[];
  assert.ok(tree,`${sample.path} 解析树`);
  api.highlightTree(tree,api.classHighlighter,(from,to,classes)=>tokens.push({text:state.doc.sliceString(from,to),classes}));
  check(`${sample.path} 语法着色`,tokens.length>=2);
}
for(const [file,id] of api.syntaxAliases) check(`${file} 别名或兜底`,api.syntaxIdFor(file),id);
const compartment=new api.Compartment();
const yaml=api.syntaxSamples[0];
const state=api.EditorState.create({doc:yaml.text,selection:{anchor:5},extensions:[compartment.of(api.languageFor(yaml.path))]});
const next=state.update({effects:compartment.reconfigure(api.languageFor('pom.xml'))}).state;
check('重配不修改正文',next.doc.toString(),state.doc.toString());
check('重配不修改选区',next.selection.toJSON(),state.selection.toJSON());
console.log(`高亮核心 ${checks.length}/${checks.length} 通过`);

const require=createRequire(import.meta.url);
const {chromium}=require(process.env.PLAYWRIGHT_PATH);
const output='docs/Test/screenshots/editor-syntax-20261210/software';
const designOutput='docs/Test/screenshots/editor-syntax-20261210/design';
await mkdir(output,{recursive:true});
await mkdir(designOutput,{recursive:true});
const {outputFiles}=await build({entryPoints:['scripts/editor-reading-harness.tsx'],bundle:true,platform:'browser',format:'iife',outfile:'browser.js',write:false,define:{'process.env.NODE_ENV':'"production"'},nodePaths});
const files=new Map(outputFiles.map(file=>['/'+path.basename(file.path),file.contents]));
files.set('/ui/icon-sprite.svg',await readFile('public/ui/icon-sprite.svg'));
const server=await chromium.launchServer({executablePath:'C:/Program Files/Google/Chrome/Application/chrome.exe',headless:true,ignoreDefaultArgs:['--hide-scrollbars'],args:['--no-proxy-server']});
const rendered=[],errors=[];
const designChecks=[];
const designCheck=(name,actual,expected=true)=>{assert.deepEqual(actual,expected,name);designChecks.push(name);};
try {
  const browser=await chromium.connect(server.wsEndpoint());
  const designPage=await browser.newPage({viewport:{width:1280,height:820}});
  await designPage.goto(pathToFileURL(path.resolve('docs/UI/editor-reading-20261210/syntax.html')).href);
  await designPage.selectOption('#sample','application.yaml');
  designCheck('YAML可操作设计展示语言',await designPage.locator('#filename').textContent(),'application.yaml');
  await designPage.screenshot({path:`${designOutput}/yaml-light.png`});
  await designPage.selectOption('#sample','pom.xml');
  await designPage.evaluate(()=>document.documentElement.dataset.theme='dark');
  await designPage.screenshot({path:`${designOutput}/xml-dark.png`});
  await designPage.setViewportSize({width:390,height:844});
  await designPage.selectOption('#sample','application.yml');
  await designPage.screenshot({path:`${designOutput}/yaml-dark-narrow.png`});
  await designPage.selectOption('#sample','unknown.xyz');
  designCheck('设计未知类型不输出高亮标记',await designPage.locator('.keyword,.string,.comment,.tag,.attr').count(),0);
  await designPage.locator('#code').evaluate(element=>element.scrollTop=200);
  await designPage.waitForTimeout(120);
  designCheck('设计滚动显示',await designPage.locator('#code').evaluate(element=>element.classList.contains('scrollbar-active')));
  await designPage.waitForTimeout(850);
  designCheck('设计滚动停止隐藏',await designPage.locator('#code').evaluate(element=>!element.classList.contains('scrollbar-active')));
  await designPage.screenshot({path:`${designOutput}/unknown-scroll-stopped.png`});
  await writeFile(`${designOutput}/result.json`,JSON.stringify({checks:designChecks,design:'UI-CR094-v3',viewport:'1280x820 / 390x844',themes:['light','dark'],visualReview:'pending'},null,2));
  const page=await browser.newPage({viewport:{width:1280,height:820}});
  page.on('pageerror',error=>errors.push(error.message));
  await page.route('http://editor-syntax.test/**',route=>{
    const pathname=new URL(route.request().url()).pathname;
    if(pathname==='/')return route.fulfill({contentType:'text/html; charset=utf-8',body:'<!doctype html><html lang="zh-CN" data-theme="light"><meta charset="utf-8"><link rel="stylesheet" href="/browser.css"><style>#root{height:100dvh}</style><div id="root"></div><script src="/browser.js"></script></html>'});
    const content=files.get(pathname);
    return content?route.fulfill({contentType:pathname.endsWith('.js')?'text/javascript':pathname.endsWith('.css')?'text/css':'image/svg+xml',body:Buffer.from(content)}):route.fulfill({status:204});
  });
  await page.goto('http://editor-syntax.test/?syntax=1');
  async function open(file){
    await page.locator('.cda-tree-name').getByText(file,{exact:true}).dblclick();
    await page.waitForFunction(file=>document.querySelector('.cda-tab.active')?.title===file,file);
  }
  for(const theme of ['light','dark']){
    await page.evaluate(theme=>document.documentElement.dataset.theme=theme,theme);
    for(const sample of api.syntaxSamples.filter(sample=>sample.id!=='markdown')){
      await open(sample.path);
      await page.waitForFunction(()=>{
        const content=document.querySelector('.cm-content');
        const base=getComputedStyle(content).color;
        return new Set([...content.querySelectorAll('.cm-line span')].map(span=>getComputedStyle(span).color).filter(color=>color!==base)).size>=2;
      }).catch(async error=>{
        await page.screenshot({path:`${output}/failure.png`});
        const spans=await page.locator('.cm-content').evaluate(content=>({base:getComputedStyle(content).color,tokens:[...content.querySelectorAll('.cm-line span')].map(span=>({text:span.textContent,color:getComputedStyle(span).color}))}));
        throw new Error(`${theme} ${sample.path}: ${JSON.stringify(spans)}`,{cause:error});
      });
      const result=await page.evaluate(()=>{
        const content=document.querySelector('.cm-content'),base=getComputedStyle(content).color;
        return {colors:[...new Set([...content.querySelectorAll('.cm-line span')].map(span=>getComputedStyle(span).color).filter(color=>color!==base))],text:window.reading.view().state.doc.toString()};
      });
      check(`${theme} ${sample.path} 正文保持`,result.text,sample.text);
      rendered.push({theme,file:sample.path,colors:result.colors});
      if(['application.yaml','pom.xml','main.rs','query.sql'].includes(sample.path))await page.screenshot({path:`${output}/${sample.id}-${theme}.png`});
    }
    await open('unknown.xyz');
    check(`${theme} 未知文件纯文本`,await page.locator('.cm-line span').count(),0);
  }
  await open('application.yaml');
  await page.setViewportSize({width:390,height:844});
  await page.screenshot({path:`${output}/yaml-dark-narrow.png`});
  await page.setViewportSize({width:1280,height:820});
  const snapshot=()=>page.evaluate(()=>{const view=window.reading.view();return {text:view.state.doc.toString(),head:view.state.selection.main.head,width:view.scrollDOM.clientWidth};});
  await page.evaluate(()=>window.reading.view().dispatch({selection:{anchor:10}}));
  const before=await snapshot();
  await page.evaluate(()=>document.documentElement.dataset.theme='light');
  await page.waitForTimeout(150);
  check('切主题保持正文光标宽度',await snapshot(),before);
  await page.locator('.cm-content').click();
  await page.keyboard.press('Control+End');
  const savedCalls=await page.evaluate(()=>window.reading.calls.filter(cmd=>cmd.startsWith('fs_perf_save_')).length);
  const textBefore=await page.evaluate(()=>window.reading.view().state.doc.toString());
  await page.keyboard.type('x');
  await page.keyboard.press('Control+z');
  check('高亮不破坏撤销',await page.evaluate(()=>window.reading.view().state.doc.toString()),textBefore);
  check('输入撤销无额外保存',await page.evaluate(()=>window.reading.calls.filter(cmd=>cmd.startsWith('fs_perf_save_')).length),savedCalls);
  await page.evaluate(()=>{const view=window.reading.view();view.dispatch({changes:{from:view.state.doc.length,insert:'\n'+ '# 合成滚动样例\n'.repeat(100)}});});
  const beforeScroll=await snapshot();
  await page.locator('.cm-scroller').evaluate(element=>element.scrollTop=200);
  await page.waitForTimeout(120);
  check('滚动显示',await page.locator('.cm-scroller').evaluate(element=>element.classList.contains('scrollbar-active')));
  await page.screenshot({path:`${output}/scroll-active.png`});
  await page.waitForTimeout(850);
  check('停止隐藏',await page.locator('.cm-scroller').evaluate(element=>!element.classList.contains('scrollbar-active')));
  await page.screenshot({path:`${output}/scroll-stopped.png`});
  check('滚动保持正文选区宽度',await snapshot(),beforeScroll);
  check('页面无异常',errors,[]);
  await writeFile(`${output}/result.json`,JSON.stringify({checks,rendered,errors,desktop:'not-started',visualReview:'pending'},null,2));
  console.log(`高亮核心与组件 ${checks.length}/${checks.length} 通过；${rendered.length} 组格式/主题有实际着色`);
} finally { await server.kill(); }
