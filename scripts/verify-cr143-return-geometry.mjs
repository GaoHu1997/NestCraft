import assert from 'node:assert/strict';
import {createHash} from 'node:crypto';
import {existsSync} from 'node:fs';
import {mkdir,readFile,writeFile} from 'node:fs/promises';
import {createServer} from 'node:http';
import {homedir} from 'node:os';
import {extname,isAbsolute,join,resolve,sep} from 'node:path';
import {pathToFileURL} from 'node:url';
import {build} from 'esbuild';

const root = resolve(import.meta.dirname,'..');
const [phase,inputRoot] = process.argv.slice(2);
assert.ok(['before','after'].includes(phase));
const sourceRoot = inputRoot ? resolve(inputRoot) : root;
const output = resolve(process.env.CR143_GEOMETRY_EVIDENCE ?? join(root,'docs/Test/cr143-return-geometry'),phase);
await mkdir(output,{recursive:true});
const read = file => readFile(isAbsolute(file) ? file : join(root,file));
const sha = bytes => createHash('sha256').update(bytes).digest('hex');
const underTest = ['FlowCanvas.tsx','RunView.tsx'].map(file => `src/modules/orchestration/${file}`);
const source = new Map(await Promise.all(underTest.map(async path => [path,await read(join(sourceRoot,path))])));
const files = new Map();
const deps = new Set([import.meta.filename,join(root,'scripts/cr143-run-harness.html'),join(root,'public/ui/icon-sprite.svg')]);
for (const kind of ['run','canvas']) {
  const bundle = await build({absWorkingDir:root,entryPoints:[`scripts/cr143-${kind}-harness.tsx`],bundle:true,platform:'browser',format:'esm',jsx:'automatic',write:false,metafile:true,outdir:'.cr143-return-geometry',logLevel:'error',
    plugins:[{name:'exact-frozen-production',setup(plugin) {
      plugin.onLoad({filter:/[\\/](?:FlowCanvas|RunView)\.tsx$/},args => {
        const file = underTest.find(path => args.path.endsWith(path.replaceAll('/',sep)));
        if (file) return {contents:source.get(file),loader:'tsx',resolveDir:resolve(args.path,'..')};
      });
    }}],
  });
  for (const file of bundle.outputFiles) files.set('/'+file.path.split(/[\\/]/).at(-1),file.contents);
  for (const file of Object.keys(bundle.metafile.inputs)) {
    const frozen = underTest.find(path => file.replaceAll('\\','/').endsWith(path));
    deps.add(frozen ? join(sourceRoot,frozen) : resolve(root,file));
  }
}
const [parent,increment] = await Promise.all(['docs/Test/cr143-design/baseline.json','docs/Test/cr143-design-v1_1-baseline.json'].map(async file => {
  deps.add(join(root,file));
  return JSON.parse((await read(file)).toString());
}));
const designResources = new Map([...parent.primaryResources,...parent.inheritedResources,...increment.resources].map(row => [row.file,row.sha256]));
designResources.set('docs/UI/文档/UI-CR049-滚动条按需显示.md','a7cfe6449d07a76b0c83c9f3c6db280a3f42eb4afe00deb4d3882af7ea3fbd7c');
for (const [file,hash] of designResources) { assert.equal(sha(await read(file)),hash,file); deps.add(join(root,file)); }
const fingerprints = async () => Object.fromEntries(await Promise.all([...deps].sort().map(async file => [file,sha(await read(file))])));
const hashes = await fingerprints();
for (const [name,bytes] of [['verification-source.mjs',await read(import.meta.filename)], ...[...source].map(([path,bytes]) => [path.split('/').at(-1),bytes]), ...['run','canvas'].map(kind => [`cr143-${kind}-harness.tsx`,null])]) {
  await writeFile(join(output,name),bytes ?? await read(join(root,'scripts',name)));
}
const runHtml = await read('scripts/cr143-run-harness.html');
const canvasHtml = Buffer.from('<!doctype html><html><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><link rel="stylesheet" href="/cr143-canvas-harness.css"><div id="root"></div><script type="module" src="/cr143-canvas-harness.js"></script></html>');
await writeFile(join(output,'cr143-run-harness.html'),runHtml);
const uiRoot = join(root,'docs/UI');
const server = createServer(async (request,response) => {
  try {
    const path = decodeURIComponent(new URL(request.url,'http://localhost').pathname);
    const ui = path.startsWith('/docs/UI/') && resolve(uiRoot,path.slice(9));
    const body = path === '/fixture.html' ? runHtml : path === '/canvas.html' ? canvasHtml : path === '/ui/icon-sprite.svg' ? await read('public/ui/icon-sprite.svg') : files.get(path) ?? (ui && ui.startsWith(uiRoot+sep) ? await read(ui) : null);
    if (!body) return response.writeHead(404).end();
    const mime = {'.html':'text/html; charset=utf-8','.css':'text/css; charset=utf-8','.js':'text/javascript; charset=utf-8','.svg':'image/svg+xml','.png':'image/png'};
    response.writeHead(200,{'Content-Type':mime[extname(path)] ?? 'application/octet-stream'}).end(body);
  } catch {response.writeHead(404).end();}
});
await new Promise(done => server.listen(0,'127.0.0.1',done));
const origin = `http://127.0.0.1:${server.address().port}`;
const playwright = process.env.CR143_PLAYWRIGHT_MODULE ?? join(homedir(),'AppData/Local/npm-cache/_npx/e41f203b7505f1fb/node_modules/playwright/index.mjs');
const {chromium} = await import(existsSync(playwright) ? pathToFileURL(playwright).href : 'playwright');
const rows=[],errors=[],observations=[];
const projectId='cr143-isolated-project';
const at=Date.parse('2026-12-07T18:05:13+08:00');
const graph='.orch-flow-scroll',popover='.cr143-run-popover',node='[data-node-id=work]';
const sample = page => page.evaluate(({graph,node,popover}) => {
  const box = selector => {
    const el = document.querySelector(selector),r=el?.getBoundingClientRect();
    return el && {x:r.x,y:r.y,width:r.width,height:r.height,left:el.scrollLeft,top:el.scrollTop,clientWidth:el.clientWidth,clientHeight:el.clientHeight,scrollWidth:el.scrollWidth,scale:el.dataset.scale};
  };
  return {graph:box(graph),node:box(node),popover:box(popover),history:history.state?.cr143NodeSession?.viewport};
},{graph,node,popover});
const near = (a,b,label) => assert.ok(Math.abs(a-b)<1.1,`${label}: ${a} vs ${b}`);
async function frames(page) {await page.evaluate(() => new Promise(done => requestAnimationFrame(() => requestAnimationFrame(done))));}
const setScrollbar = (page,mode) => page.locator(graph).evaluate((el,value) => el.style.setProperty('scrollbar-width',value,'important'),mode);
const observe = async (name,page) => {const data=await sample(page); observations.push({name,data});return data;};
async function record(name,page,verify) {
  try {rows.push({name,status:'passed',detail:await verify()});console.log(`通过 ${name}`);}
  catch(error) {rows.push({name,status:'failed',error:String(error)});console.error(`失败 ${name} ${error}`);}
  await writeFile(join(output,'observations.json'),JSON.stringify(observations,null,2)+'\n');
}

function fixture(task) {
  const kinds={start:'start',execution:'exec',review:'review',decision:'branch',merge:'join',end:'end'};
  const flow={id:'geometry-flow',projectId,name:task.name,scope:'code',description:task.description,trigger:'manual',revision:1,nextRuns:[]};
  const definition={schemaVersion:1,origin:'manual',nodes:task.nodes.map((n,index)=>({id:n.id,type:kinds[n.kind],title:n.title,x:0,y:index*125,config:{cli:n.cli,model:n.model,prompt:n.prompt,effort:n.effort,inputMaterials:n.input,referenceInfo:n.reference,outputName:n.output,source:'review'}})),edges:task.edges.map((e,index)=>({id:`edge-${index}`,from:e.from,to:e.to,kind:e.type==='return'?'return':'normal'}))};
  const nodes=definition.nodes.map(n=>({id:`attempt-${n.id}`,nodeId:n.id,title:n.title,type:n.type,config:n.config,status:'succeeded',attempt:1,startedAt:at,endedAt:at,input:null,consumed:[],usage:{},output:n.type==='exec'?'已有结果':null}));
  return {flows:[flow],runs:[{id:'geometry-run',projectId,flowId:flow.id,name:task.name,definition,nodes,history:[],events:[],edges:{},status:'succeeded',versionId:'v1',versionNo:1,trigger:'manual',startedAt:at,endedAt:at,createdAt:at,total:nodes.length,completed:nodes.length}],capturedAt:at};
}
let browser,version;
try {
  browser=await chromium.launch({executablePath:process.env.CR143_CHROME_PATH ?? 'C:/Program Files/Google/Chrome/Application/chrome.exe',headless:true,ignoreDefaultArgs:['--hide-scrollbars'],args:['--no-proxy-server','--disable-background-networking']});
  version=browser.version();
  const context=await browser.newContext({viewport:{width:390,height:844},timezoneId:'Asia/Shanghai',deviceScaleFactor:1});
  await context.route('**/*',route=>route.request().url().startsWith(origin+'/')?route.continue():route.abort());
  const page=await context.newPage();
  page.setDefaultTimeout(5000);page.on('pageerror',error=>errors.push(error.message));
  await page.goto(`${origin}/docs/UI/orchestration-cr143/index.html?scene=run&fresh=1`,{waitUntil:'domcontentloaded'});
  await page.waitForFunction(()=>window.CR143?.getState().tasks.length);
  const task=await page.evaluate(()=>window.CR143.getState().tasks[0]);
  await page.addInitScript(data=>window.__CR143_FIXTURE__=data,fixture(task));
  for (const theme of ['light','dark']) for (const action of ['button','browser']) {
    await record(`${theme}-${action}-same-outer-different-native-gutter`,page,async()=>{
      await page.goto(`${origin}/fixture.html?scene=success&theme=${theme}`,{waitUntil:'domcontentloaded'});
      await page.locator(node).waitFor();
      await page.getByRole('button',{name:'缩小画布'}).click();
      await page.locator(`${graph}[data-scale="90"]`).waitFor();
      await page.locator(node).click();
      await page.locator(popover).waitFor();
      await setScrollbar(page,'none');await frames(page);
      await page.locator(graph).evaluate(el=>{el.scrollLeft=157;el.scrollTop=130;});await frames(page);
      const before=await observe(`${theme}-${action}-before`,page);
      assert.equal(before.graph.clientWidth,390);
      await page.locator(`${popover} .cr143-run-popover-foot button.primary`).click();
      await page.locator('.cr143-archive-stream').waitFor();
      const frozen=await page.evaluate(()=>history.state.cr143NodeSession.viewport);
      await setScrollbar(page,'auto');
      if(action==='button')await page.locator('.cr143-session-head button').click();else await page.evaluate(()=>history.back());
      await page.locator(popover).waitFor();await frames(page);
      const returned=await observe(`${theme}-${action}-returned`,page);
      assert.equal(returned.graph.clientWidth,380);
      await setScrollbar(page,'none');await frames(page);
      const delayed=await observe(`${theme}-${action}-after-native-notification`,page);
      assert.equal(delayed.graph.clientWidth,390);
      for(const value of [returned,delayed]){
        for(const k of ['width','left','top'])near(value.graph[k],before.graph[k],`${theme}-${action}-${k}`);
        assert.equal(value.graph.scale,'90');
        for(const k of ['x','y','width','height'])near(value.node[k],before.node[k],`${theme}-${action}-node-${k}`);
      }
      if(phase==='after')near(frozen.outerWidth,before.graph.width,'saved outer width');
      return {before,frozen,returned,delayed};
    });
  }
  if(phase==='after')for(const theme of ['light','dark']){
    await record(`${theme}-real-resize-offset-and-legacy`,page,async()=>{
      await page.goto(`${origin}/canvas.html?theme=${theme}`,{waitUntil:'domcontentloaded'});
      await page.waitForFunction(()=>!!window.CR143Canvas);await page.evaluate(task=>window.CR143Canvas.load(task),task);
      await page.locator(node).waitFor();await frames(page);
      const first=await observe(`${theme}-first`,page);
      near(first.node.x+first.node.width/2,first.graph.clientWidth/2,'initial content center');
      await page.locator(graph).evaluate(el=>{el.scrollLeft+=40;el.scrollTop=100;});await frames(page);
      await page.evaluate(()=>window.CR143Canvas.zoom('out'));await frames(page);
      const narrow=await page.evaluate(()=>window.CR143Canvas.viewport());
      await page.evaluate(()=>window.CR143Canvas.visible(false));
      await page.setViewportSize({width:1440,height:900});
      await page.evaluate(value=>window.CR143Canvas.restore(value),narrow);
      await page.evaluate(()=>window.CR143Canvas.visible(true));await frames(page);
      const wide=await page.evaluate(()=>window.CR143Canvas.viewport());
      near(wide.horizontalOffset,narrow.horizontalOffset,'world offset through non-scrollable viewport');
      await page.evaluate(()=>window.CR143Canvas.visible(false));
      await page.setViewportSize({width:390,height:844});
      await page.evaluate(value=>window.CR143Canvas.restore(value),wide);
      await page.evaluate(()=>window.CR143Canvas.visible(true));await frames(page);
      const returned=await page.evaluate(()=>window.CR143Canvas.viewport());
      near(returned.left,narrow.left,'real wide/narrow return');
      await page.locator(graph).evaluate(el=>el.scrollLeft+=20);await frames(page);
      const manual=await page.evaluate(()=>window.CR143Canvas.viewport());
      near(manual.horizontalOffset,returned.horizontalOffset+20/.9,'manual offset updates after return');
      const old={...manual};delete old.outerWidth;
      await page.evaluate(value=>window.CR143Canvas.restore(value),old);await frames(page);
      const legacy=await page.evaluate(()=>window.CR143Canvas.viewport());
      near(legacy.left,manual.left,'legacy viewport-width fallback');
      await page.evaluate(()=>window.CR143Canvas.restore({scale:.9,left:150,top:44}));await frames(page);
      const oldest=await page.evaluate(()=>window.CR143Canvas.viewport());
      near(oldest.left,150,'legacy absolute horizontal position');near(oldest.top,44,'legacy absolute vertical position');
      return {first,narrow,wide,returned,manual,legacy,oldest};
    });
  }
}catch(error){errors.push(String(error));}finally{await browser?.close();await new Promise(done=>server.close(done));}
const sourceStable=JSON.stringify(await fingerprints())===JSON.stringify(hashes);
const result={phase,version,sourceStable,hashes,rows,errors,observations,fixture:'真实运行/画布组件与合成IPC；none只用于一次同外框轨道变化的隔离诊断，未产生UI-SCROLL-001正式截图',designVersion:increment.version,featureId:'FEAT-031'};
await writeFile(join(output,'results.json'),JSON.stringify(result,null,2)+'\n');
console.log(JSON.stringify({phase,passed:rows.filter(r=>r.status==='passed').length,total:rows.length,errors,sourceStable}));
process.exitCode=errors.length||!sourceStable||rows.some(r=>r.status==='failed')?1:0;
