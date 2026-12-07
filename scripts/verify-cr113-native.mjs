import { spawn } from 'node:child_process';
import { createServer } from 'node:http';
import { DatabaseSync } from 'node:sqlite';
import { copyFileSync, existsSync, mkdirSync, mkdtempSync, readFileSync, realpathSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve, relative, isAbsolute, sep } from 'node:path';
import { createHash, randomUUID } from 'node:crypto';

// Run only against an isolated copy of a built desktop executable; do not point at user data.
const input=resolve(process.argv[2]??'src-tauri/target/release/agent-workbench.exe');
const base=mkdtempSync(join(tmpdir(),'nestcraft-cr113-ipc-'));
const out=resolve('docs/Test/cr113-native');mkdirSync(out,{recursive:true});
const exe=join(base,'agent-workbench.exe');copyFileSync(input,exe);
for(const dir of ['roaming','local','data','temp'])mkdirSync(join(base,dir),{recursive:true});
const wait=ms=>new Promise(done=>setTimeout(done,ms));
function bind(server){return new Promise((done,fail)=>{server.once('error',fail);server.listen(0,'127.0.0.1',()=>done(server.address().port));});}
const chooser=createServer();const cdpPort=await bind(chooser);await new Promise(done=>chooser.close(done));
let modelCalls=0;const model=createServer(async(req,res)=>{modelCalls++;for await(const _ of req){}res.writeHead(503,{'content-type':'application/json'});res.end('{}');});const modelPort=await bind(model);
const proc=spawn(exe,[],{cwd:base,windowsHide:true,stdio:'ignore',env:{...process.env,APPDATA:join(base,'roaming'),LOCALAPPDATA:join(base,'local'),TEMP:join(base,'temp'),TMP:join(base,'temp'),TAURI_SMOKE:'1',NESTCRAFT_EMBED_MODEL:join(base,'uninstalled-model'),ORT_DYLIB_PATH:join(base,'uninstalled-runtime'),WEBVIEW2_USER_DATA_FOLDER:join(base,'webview2'),WEBVIEW2_ADDITIONAL_BROWSER_ARGUMENTS:`--remote-debugging-port=${cdpPort} --remote-allow-origins=* --enable-unsafe-swiftshader`}});
const checks=[],errors=[],captures=[];let ws,seq=0;const pending=new Map();const check=(name,ok,detail)=>{checks.push({name,ok:!!ok,detail});console.log(ok?'PASS':'FAIL',name);};
const report=(failure='')=>writeFileSync(join(out,'results.json'),JSON.stringify({time:new Date().toISOString(),exeSha256:createHash('sha256').update(readFileSync(input)).digest('hex'),fixture:'Isolated Tauri smoke, no BGE installation, deterministic synthetic stored vectors, all provider calls confined to loopback counter',checks,errors,captures,modelCalls,failure},null,2));
try {
  let page;for(let n=0;n<160&&!page;n++){try{page=(await(await fetch(`http://127.0.0.1:${cdpPort}/json/list`)).json()).find(p=>p.type==='page')}catch{}if(!page)await wait(250);}
  if(!page)throw Error('隔离 WebView2 没有打开；需要内嵌前端的正式构建。');
  ws=new WebSocket(page.webSocketDebuggerUrl);await new Promise((done,fail)=>{ws.addEventListener('open',done,{once:true});ws.addEventListener('error',fail,{once:true});});
  ws.addEventListener('message',({data})=>{const m=JSON.parse(data);if(m.id){pending.get(m.id)?.(m);pending.delete(m.id);}else if(m.method==='Runtime.exceptionThrown')errors.push(m.params.exceptionDetails.exception?.description||m.params.exceptionDetails.text);});
  const cdp=(method,params={})=>new Promise((done,fail)=>{const id=++seq;const clock=setTimeout(()=>{pending.delete(id);fail(Error('CDP timeout: '+method));},18000);pending.set(id,m=>{clearTimeout(clock);m.error?fail(Error(m.error.message)):done(m.result);});ws.send(JSON.stringify({id,method,params}));});
  const js=async(expression)=>{let r=await cdp('Runtime.evaluate',{expression,returnByValue:true,awaitPromise:true});if(r.exceptionDetails)throw Error(r.exceptionDetails.exception?.description||r.exceptionDetails.text);return r.result.value;};
  const until=async (expression,label)=>{for(let n=0;n<100;n++){if(await js(`Boolean(${expression})`))return;await wait(100);}throw Error(label);};
  const invoke=async(cmd,args={})=>{ const r=await js(`(async()=>{try{return {ok:true,value:await window.__TAURI_INTERNALS__.invoke(${JSON.stringify(cmd)},${JSON.stringify(args)})}}catch(error){return {ok:false,error:String(error)}}})()`);if(!r.ok)throw Error(r.error);return r.value; };
  const shot=async(name)=>{const path=join(out,name+'.png');writeFileSync(path,Buffer.from((await cdp('Page.captureScreenshot',{format:'png'})).data,'base64'));captures.push(path);};
  await cdp('Runtime.enable');await cdp('Page.enable');await until('window.__TAURI_INTERNALS__?.invoke&&document.querySelector(".nav-item")','隔离软件未进入工作台');
  const libraryId=await invoke('kb_create_library',{name:'CR113 隔离图谱夹具'});
  const declared=(await invoke('kb_list')).find(l=>l.id===libraryId)?.sourceRef;
  if(!declared)throw Error('隔离知识库未返回受管路径');
  const source=realpathSync(declared), within=relative(realpathSync(join(base,'data')),source);
  if(!within||within==='..'||within.startsWith('..'+sep)||isAbsolute(within))throw Error('知识库超出隔离 data 根，拒绝写样件');
  mkdirSync(join(source,'技术'));
  const originals={'技术/架构.md':'\uFEFF# 架构说明\r\n\r\n## 知识存储\r\n\r\n合成正文；不含双链，不能凭向量造谓词。\r\n','退款.md':'# 退款流程\n\n## 申请审核\n\n参见 [[技术/架构]]，但 `[[退款]]` 不应产生边。\n\n'+Array.from({length:28},(_,i)=>`第${i+1}项合成核对：[[技术/架构]]。\n`).join(''),'独立.md':'只有普通正文，无标题也无链接。\n'};
  for(const [path,text] of Object.entries(originals))writeFileSync(join(source,path),text);
  const getConfig=()=>invoke('kb_entities_config_get',{libraryId});const graph=(query={})=>invoke('kb_entities_query',{libraryId,query});
  const update=async()=>{let started;for(let i=0;i<20&&!started;i++){try{started=await invoke('kb_index_start',{libraryId,requestId:randomUUID()});}catch(e){if(!String(e).includes('BUSY_RETRY'))throw e;await wait(100);}}
   if(!started)throw Error('不能启动更新');for(let i=0;i<240;i++){const task=await invoke('kb_index_status',{libraryId,taskId:started.id});if(['completed','failed','cancelled','interrupted'].includes(task.phase))return task;await wait(100);}throw Error('更新超时');};
  const initial=await getConfig();check('未配置供应商默认本地，未安装BGE路径',initial.strategy==='local'&&!initial.providerId&&!initial.modelId&&!initial.sendBodyConsent&&!existsSync(join(base,'uninstalled-model')));
  let t=await update();check('本地默认实体阶段与全文同代发布',t.phase==='completed'&&t.coordinated&&!!t.snapshotEpoch,t);const early=await graph();
  check('本地零向量仍有真实结构与显式引用',early.graph.nodes.some(n=>n.label==='知识存储')&&early.graph.nodes.some(n=>n.kind==='文档'&&n.qualifier==='独立.md')&&early.graph.edges.filter(e=>e.origin==='explicit-link').length===1&&early.graph.similarity.vectorChunks===0&&modelCalls===0);
  check('未开启增强没有模型谓词',early.graph.edges.every(e=>e.origin!=='model'));const denied=await invoke('kb_entities_query',{libraryId,projectId:'cr113-ungranted',query:{}}).then(()=>false,e=>String(e).includes('KB_ACCESS_DENIED'));check('无项目授权不返回图和计数',denied);
  const path=join(base,'data','db','workbench-smoke.db');const db=new DatabaseSync(path);db.exec('PRAGMA busy_timeout=1500');
  const versions=db.prepare('SELECT c.epoch,c.activeGeneration,a.generation,a.epoch AS entityEpoch,g.manifestDigest FROM kb_snap_control c JOIN kb_entity_active a ON a.libraryId=c.libraryId JOIN kb_snap_generation g ON g.id=c.activeGeneration AND g.libraryId=c.libraryId WHERE c.libraryId=?').get(libraryId);
  check('SQLite活动全文、图谱、任务及来源修订一致',versions?.activeGeneration===versions?.generation&&versions?.generation===early.graph.generation&&String(versions?.epoch)===String(t.snapshotEpoch)&&versions?.entityEpoch===versions?.epoch&&versions?.manifestDigest===early.graph.sourceRevision,versions);
  const rows=db.prepare('SELECT noteId,relativeUri,contentHash FROM knowledge_note_index WHERE libraryId=? ORDER BY relativeUri').all(libraryId);
  const insert=db.prepare('INSERT INTO kb_embed(libraryId,noteId,chunkKey,sourcePath,revision,modelId,modelVersion,dim,vector,preview,updatedAt) VALUES(?,?,?,?,?,?,?,?,?,?,?)');
  const fnv=bytes=>{let h=0xcbf29ce484222325n;for(const n of bytes)h=BigInt.asUintN(64,(h^BigInt(n))*0x100000001b3n);return 'fnv1a64:'+h.toString(16).padStart(16,'0');};
  for(const row of rows){const text=originals[row.relativeUri];const expected=fnv(Buffer.from(text));check('原字节FNV与发布一致 '+row.relativeUri,row.contentHash===expected);insert.run(libraryId,row.noteId,'b0000',row.relativeUri,row.relativeUri==='独立.md'?'sha256:'+createHash('sha256').update(text).digest('hex'):expected,'BAAI/bge-small-zh-v1.5','onnx-int8-v1',512,Buffer.alloc(512,1),'合成已存向量夹具',Date.now());}
  db.close();t=await update();check('已存向量不触发模型/服务调用',t.phase==='completed'&&modelCalls===0,t.phase);
  const response=await graph({includeSimilarity:true});const sim=response.graph.edges.find(e=>e.origin==='similarity');check('仅两个新鲜FNV匹配来源为无向相近，错误SHA跳过',response.graph.similarity.vectorDocuments===2&&response.graph.similarity.vectorChunks===2&&sim?.directed===false&&sim.score>=.82&&sim.evidence.length===2,response.graph.similarity);
  check('默认不显示相近层',!(await graph()).graph.edges.some(e=>e.origin==='similarity'));
  if(!sim)throw Error('无相近夹具边');const route=await graph({kind:'path',start:sim.source,end:sim.target,includeSimilarity:true,origin:'similarity'});check('相近不能进入有向路径',route.found===false&&route.pathEdges.length===0);
  const providerId=await invoke('provider_save',{draft:{name:'CR113 loopback canary',protocol:'openai',apiMode:'Chat',disabled:false,headersJson:null,keys:[{secret:'unused-fixture',alias:'fixture',enabled:true,protocol:'Chat',models:['fixture-3b']}],endpoints:[{protocol:'openai',baseUrl:`http://127.0.0.1:${modelPort}/v1`,enabled:true}],models:[{modelId:'fixture-3b',displayName:'合成3B',text:true,vision:false,imageGen:false,efforts:{},defaultEffort:null,contextWindow:32000,maxTokens:4000}]}});
  await invoke('kb_entities_config_save',{libraryId,config:{...initial,strategy:'model-enhanced',providerId,modelId:'fixture-3b',sendBodyConsent:false}});let revoked=await update();check('撤回同意不调用且保留上一代',revoked.phase==='failed'&&modelCalls===0&&(await graph()).graph.generation===response.graph.generation);
  await invoke('kb_entities_config_save',{libraryId,config:initial});
  const clickText=(selector,text)=>js(`(()=>{const node=[...document.querySelectorAll(${JSON.stringify(selector)})].find(x=>x.textContent.trim()===${JSON.stringify(text)});if(!node)return false;node.click();return true})()`);
  await clickText('.nav-item','知识库');await until('[...document.querySelectorAll(".kb-card")].some(c=>c.textContent.includes("CR113 隔离图谱夹具"))','知识库入口不可见');
  await js(`(()=>{const card=[...document.querySelectorAll('.kb-card')].find(c=>c.textContent.includes('CR113 隔离图谱夹具'));[...card.querySelectorAll('button')].find(b=>b.textContent.trim()==='进入').click()})()`);
  await until('document.querySelector(".kw-activity-rail [data-activity=manage]")','管理活动栏不可见');await js(`document.querySelector('.kw-activity-rail [data-activity=manage]').click()`);await clickText('.kw-manage-nav button','知识图谱');
  await until('document.querySelector(".ekg-galaxy-viewport[data-webgl=ready]")','正式组件 WebGL 不可用');check('正式WebGL本地结构及策略控件',await js(`document.querySelector('.entity-knowledge-graph')?.textContent.includes('无需模型')`));await shot('01-native-overview');
  await js(`document.querySelector('.ekg-similarity input').click()`);await until(`[...document.querySelectorAll('.ekg-relations button')].some(b=>b.textContent.includes('语义相近'))`,'正式组件未显示相近层');await js(`[...document.querySelectorAll('.ekg-relations button')].find(b=>b.textContent.includes('语义相近')).click()`);check('正式组件证据区明确无向、非事实及双端',await js(`(()=>{const p=document.querySelector('.ekg-galaxy-inspector');return p.textContent.includes('无方向／非事实')&&p.querySelectorAll('article').length===2})()`));await shot('02-native-similarity');
  await clickText('.ekg-actions button','关系构建设置');await until('document.querySelector(".ekg-config select")','正式策略设置不可见');check('本地模式无必选模型或禁用保存',await js(`document.querySelector('.ekg-config select').value==='local'&&!document.querySelector('.ekg-config button[type=submit]').disabled&&document.querySelectorAll('.ekg-config select').length===1`));await shot('03-native-config');
  await clickText('.ekg-actions button','关系构建设置');
  await js(`[...document.querySelectorAll('.ekg-relations button')].find(b=>b.textContent.includes('引用文档')).click()`);
  const inspector='document.querySelector(".ekg-galaxy-inspector")';
  await js(`${inspector}.scrollIntoView({block:'center'})`);await wait(850);
  const rect=await js(`(()=>{const p=${inspector},r=p.getBoundingClientRect();return {x:Math.round(r.left+35),y:Math.round(r.top+65),w:r.width}})()`);
  await cdp('Input.dispatchMouseEvent',{type:'mouseMoved',x:rect.x,y:rect.y});await wait(120);
  const active=()=>js(`${inspector}.classList.contains('scrollbar-active')`);
  check('静止悬停未唤醒正式证据栏',!(await active()));await shot('04-native-scroll-initial');
  const wheel=deltaY=>cdp('Input.dispatchMouseEvent',{type:'mouseWheel',x:rect.x,y:rect.y,deltaX:0,deltaY});
  await wheel(210);await wait(125);
  check('证据实际滚动，仅目标容器显示',await js(`(()=>{const p=${inspector};return p.scrollTop>0&&p.classList.contains('scrollbar-active')&&![...document.querySelectorAll('.scrollbar-active')].some(el=>el!==p&&el.contains(p))})()`));await shot('05-native-scroll-active');
  await wheel(220);await wait(360);check('正式证据连续滚动延续显示',await active());
  await wait(470);check('正式证据停止隐藏并保留宽度与选择',await js(`(()=>{const p=${inspector};return !p.classList.contains('scrollbar-active')&&p.getBoundingClientRect().width===${rect.w}&&p.textContent.includes('显式引用')})()`));await shot('06-native-scroll-stopped');
  for(const [width,height] of [[900,800],[390,844]]) {
    await cdp('Emulation.setDeviceMetricsOverride',{width,height,deviceScaleFactor:1,mobile:false});await wait(220);
    const fit=await js(`(()=>{const e=document.querySelector('.entity-knowledge-graph');return !!e&&e.scrollWidth<=e.clientWidth+1})()`);
    check(`正式图谱内容在${width}px无内部横向溢出`,fit);await shot(`07-native-${width}`);
  }
  await cdp('Emulation.clearDeviceMetricsOverride');
  writeFileSync(join(source,'技术/架构.md'),'# 变更后的正文\n');const stale=await graph({includeSimilarity:true});check('任一来源改动后相近整边失效',stale.graph.status==='stale'&&!stale.graph.edges.some(e=>e.origin==='similarity'));check('零页面异常',errors.length===0,errors);
  if(checks.some(c=>!c.ok))process.exitCode=1;report();
}catch(e){report(String(e));console.error(e);process.exitCode=1;}
finally{ws?.close();proc.kill();model.closeAllConnections();model.close();}
