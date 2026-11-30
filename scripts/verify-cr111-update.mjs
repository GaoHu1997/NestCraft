import {spawn} from "node:child_process";
import {once} from "node:events";
import {createHash} from "node:crypto";
import {DatabaseSync} from "node:sqlite";
import {copyFileSync, cpSync, existsSync, mkdirSync, mkdtempSync, readFileSync, writeFileSync} from "node:fs";
import {tmpdir} from "node:os";
import {join, resolve} from "node:path";
import {createServer} from 'node:http';

const pluginsOnly=false;
const recoveryOnly=process.argv.includes('--recovery');
let port=9593;
const outDir=resolve('docs/Test/screenshots/cr111-update-native');
const resultFile=resolve(recoveryOnly ? 'docs/Test/cr111-update-recovery-native.json' : 'docs/Test/cr111-update-native.json');
const base = mkdtempSync(join(tmpdir(), "nestcraft-cr111-update-"));
mkdirSync(join(base, "roaming"));
mkdirSync(join(base, "local"));
mkdirSync(outDir, {recursive: true});
if (process.env.NESTCRAFT_TEST_OFFICE_ROOT && existsSync(process.env.NESTCRAFT_TEST_OFFICE_ROOT)) {
  cpSync(process.env.NESTCRAFT_TEST_OFFICE_ROOT, join(base, "data", "office", "LibreOffice"), {recursive: true});
}

const exe = join(base, "agent-workbench.exe");
copyFileSync(resolve("src-tauri/target/debug/agent-workbench.exe"), exe);
const startHost = () => spawn(exe, [], {
  cwd: base,
  windowsHide: true,
  stdio: "ignore",
  env: {
    ...process.env,
    ...(pluginsOnly ? {NESTCRAFT_SOFFICE: join(base, "missing-office", "soffice.exe")} : {}),
    APPDATA: join(base, "roaming"),
    LOCALAPPDATA: join(base, "local"),
    TAURI_SMOKE: "1",
    ...(recoveryOnly ? {SMOKE_KEEP_DB: '1'} : {}),
    WEBVIEW2_USER_DATA_FOLDER: join(base, "webview2"),
    WEBVIEW2_ADDITIONAL_BROWSER_ARGUMENTS: `--remote-debugging-port=${port} --remote-allow-origins=*`,
  },
});

const wait = (ms) => new Promise((done) => setTimeout(done, ms));
const checks = [];
const files = [];
const errors = [];
let ws;
let proc;
let serial = 0;
const pending = new Map();
const receive = (event) => {
  const message = JSON.parse(event.data);
  if (message.id) {
    pending.get(message.id)?.(message);
    pending.delete(message.id);
  }
  if (message.method === "Runtime.exceptionThrown") {
    errors.push(message.params.exceptionDetails.exception?.description || message.params.exceptionDetails.text);
  }
};
const connectHost = async () => {
  proc = startHost();
  ws = undefined;
  for (let index = 0; index < 160; index++) {
    try {
      const pages = await (await fetch(`http://127.0.0.1:${port}/json/list`)).json();
      const page = pages.find((item) => item.type === 'page');
      if (page) { ws = new WebSocket(page.webSocketDebuggerUrl); break; }
    } catch {}
    await wait(250);
  }
  if (!ws) throw new Error(`无法连接隔离 WebView2：${base}`);
  await new Promise((done, fail) => {
    ws.addEventListener('open', done, {once: true});
    ws.addEventListener('error', fail, {once: true});
  });
  ws.onmessage = receive;
};

const send = (method, params = {}, timeout = 15000) => new Promise((done, fail) => {
  const id = ++serial;
  const timer = setTimeout(() => {
    pending.delete(id);
    fail(new Error(`CDP timeout: ${method}`));
  }, timeout);
  pending.set(id, (message) => {
    clearTimeout(timer);
    message.error ? fail(new Error(message.error.message)) : done(message.result);
  });
  ws.send(JSON.stringify({id, method, params}));
});

const js = async (expression, timeout = 15000) => {
  const response = await send("Runtime.evaluate", {expression, awaitPromise: true, returnByValue: true}, timeout);
  if (response.exceptionDetails) {
    throw new Error(response.exceptionDetails.exception?.description || response.exceptionDetails.text);
  }
  return response.result.value;
};

const invokeOnce = async (command, args = {}, timeout = 15000) => {
  const result = await js(`(async () => {
    try {
      return {ok: true, value: await window.__TAURI_INTERNALS__.invoke(${JSON.stringify(command)},${JSON.stringify(args)})};
    } catch (error) {
      return {ok: false, error: error instanceof Error ? error.message : String(error)};
    }
  })()`, timeout);
  if (!result.ok) throw new Error(result.error);
  return result.value;
};
const sqliteBusy=[];
const invoke = async(command,args={},timeout=15000)=>{for(let attempt=0;attempt<40;attempt++){try{return await invokeOnce(command,args,timeout);}catch(error){if(!String(error).includes('database is locked'))throw error;sqliteBusy.push({command,attempt});await wait(150);}}throw Error(`persistent database is locked: ${command}`);};

const check = (name, ok, detail) => {
  checks.push({name, ok: !!ok, ...(detail === undefined ? {} : {detail})});
  console.log(ok ? "PASS" : "FAIL", name, detail === undefined ? "" : detail);
};

const screenshot = async (name) => {
  const image = await send("Page.captureScreenshot", {format: "png", captureBeyondViewport: false});
  const file = join(outDir, `${name}.png`);
  writeFileSync(file, Buffer.from(image.data, "base64"));
  return file;
};

const waitFor = async (expression, timeout = 20000) => {
  const deadline = Date.now() + timeout;
  while (Date.now() < deadline) {
    if (await js(`Boolean(${expression})`)) return true;
    await wait(200);
  }
  return false;
};

const clickButton = async (text) => js(`(() => {
  const item = [...document.querySelectorAll("button,a,.nav-item")]
    .find(element => element.textContent.trim() === ${JSON.stringify(text)});
  if (!item) return false;
  item.click();
  return true;
})()`);

const clickFile = async (title) => {
  for (let top = 0; top <= 12000; top += 300) {
    const clicked = await js(`(() => {
      const viewport = document.querySelector(".kp-tree-viewport");
      if (!viewport) return false;
      viewport.scrollTop = ${top};
      viewport.dispatchEvent(new Event("scroll", {bubbles: true}));
      return false;
    })()`);
    void clicked;
    await wait(80);
    const found = await js(`(() => {
      const button = [...document.querySelectorAll(".kp-tree-label")]
        .find(element => element.textContent.trim() === ${JSON.stringify(title)});
      if (!button) return false;
      button.click();
      return true;
    })()`);
    if (found) return true;
  }
  return false;
};

let libraryId, root, mode='success', providerId, graph, completed, inFlight=0;
const requests=[];
const fixture = createServer(async (request,response) => {
  let body='';for await(const part of request) body+=part;
  const payload=JSON.parse(body);const text=payload.messages?.find(m=>m.role==='user')?.content;
  requests.push({path:request.url,model:payload.model,text,tools:payload.tools??null,mode});inFlight++;
  if(mode==='hold') await wait(1800);
  if(mode==='crash') {
    // Leave the observed request pending until the test kills its own isolated host.
    response.on('close',()=>inFlight--);
    return;
  }
  if(mode==='fail'){response.writeHead(503,{'content-type':'application/json'});response.end('{"error":"explicit local fixture failure"}');inFlight--;return;}
  const quote='NestCraft 使用 SQLite 保存知识库索引。';
  const relations=typeof text==='string'&&text.includes(quote)?[{subject:{name:'NestCraft',kind:'软件',qualifier:'本项目'},predicate:'使用',object:{name:'SQLite',kind:'数据库',qualifier:'知识索引'},quote}]:[];
  response.writeHead(200,{'content-type':'application/json'});response.end(JSON.stringify({choices:[{finish_reason:'stop',message:{content:JSON.stringify({relations})}}]}));inFlight--;
});
await new Promise(done=>fixture.listen(0,'127.0.0.1',done));
const fixtureUrl=`http://127.0.0.1:${fixture.address().port}/v1`;
const config=()=>({providerId,modelId:'local-entity-fixture',protocol:'openai',sendBodyConsent:true,inputCharBudget:100000,outputTokenBudget:16000,maxRequests:16});
const shot=async name=>{const path=await screenshot(name);files.push(path);};
const start=async()=>{const requestId=crypto.randomUUID();for(let i=0;i<100;i++){try{return await invoke('kb_index_start',{libraryId,requestId});}catch(error){if(!String(error).includes('BUSY_RETRY'))throw error;await wait(150);}}throw Error('后台更新槽未释放');};
const taskState=task=>invoke('kb_index_status',{libraryId,taskId:task.id});
const finish=async task=>{for(let i=0;i<300;i++){const state=await taskState(task);if(['completed','failed','cancelled','interrupted'].includes(state.phase))return state;await wait(100);}throw Error('统一更新超时');};
const graphRead=()=>invoke('kb_entities_graph',{libraryId});
const search=()=>invoke('kb_search_indexed',{libraryId,query:'SQLite',requestId:crypto.randomUUID()});
const save=()=>writeFileSync(resultFile,JSON.stringify({date:new Date().toISOString(),hostSha256:createHash('sha256').update(readFileSync(exe)).digest('hex'),base,libraryId,root,checks,screenshots:files,errors,requests,sqliteBusy,scope:recoveryOnly?'真实隔离 Tauri 宿主重启和同一 SQLite 受管库；本机合成 HTTP 夹具；未发送私人正文':'真实隔离Tauri IPC及本机HTTP结构化抽取夹具；无付费模型、无私人库；授权失败为显式前端注入；未使用隐藏滚动条参数'},null,2));
const tool=async name=>{await js(`Array.from(document.querySelectorAll('.kw-manage-nav button')).find(b=>b.textContent.trim()===${JSON.stringify(name)}).click()`);await wait(200);};
const openHost = async () => {
  await connectHost();
  await send('Runtime.enable');await send('Page.enable');
  if(process.env.NESTCRAFT_TEST_FRONTEND_URL)await send('Page.navigate',{url:process.env.NESTCRAFT_TEST_FRONTEND_URL});
  if(!await waitFor('window.__TAURI_INTERNALS__?.invoke&&document.querySelector(".nav-item")',60000))throw Error('隔离宿主未加载工作台');
};
try{
  await openHost();
  libraryId=await invoke('kb_create_library',{name:'CR111 共同更新验证'});root=(await invoke('kb_list')).find(x=>x.id===libraryId).sourceRef;
  const text='NestCraft 使用 SQLite 保存知识库索引。';
  writeFileSync(join(root,'架构说明.md'),'# 架构说明\n\n'+text+'\n\n初始版本。');
  writeFileSync(join(root,'发布检查.md'),'# 发布检查\n\n按 [[架构说明]] 核对索引。');
  // There is deliberately no [[link]] in the natural-language entity source.
  check('实体来源正文没有双链',!readFileSync(join(root,'架构说明.md'),'utf8').includes('[['));
  const missing=await finish(await start());
  check('缺模型配置不伪报统一完成',missing.phase==='failed'&&!missing.snapshotEpoch&&missing.lastPhase==='entities',missing);
  providerId=await invoke('provider_save',{draft:{name:'CR111 本机合成抽取夹具',protocol:'openai',apiMode:'Chat',disabled:false,headersJson:null,keys:[{secret:'non-executable-local-fixture',alias:'合成密钥',enabled:true,protocol:'Chat',models:['local-entity-fixture']}],endpoints:[{protocol:'openai',baseUrl:fixtureUrl,enabled:true}],models:[{modelId:'local-entity-fixture',displayName:'本机结构化夹具',text:true,vision:false,imageGen:false,efforts:{},defaultEffort:null,contextWindow:32000,maxTokens:4000}]}});
  await invoke('kb_entities_config_save',{libraryId,config:config()});
  completed=await finish(await start());
  check('全文引用实体共同发布成功',completed.phase==='completed'&&completed.coordinated&&completed.linkCount===1&&!!completed.snapshotEpoch,completed);
  graph=await graphRead();const hits=await search();
  check('无双链正文产出实体谓词证据',graph.nodes.length===2&&graph.edges.length===1&&graph.edges[0].predicate==='使用'&&graph.edges[0].evidence[0].quote===text,graph);
  check('全文与实体共同版本可核对',hits.indexEpoch===completed.snapshotEpoch&&hits.hits.length===1&&graph.generation>0&&!!graph.sourceRevision,{indexEpoch:hits.indexEpoch,generation:graph.generation,revision:graph.sourceRevision});
  const tree=await invoke('kb_tree',{id:libraryId});const flat=nodes=>nodes.flatMap(n=>[n,...flat(n.children??[])]);const source=flat(tree).find(n=>n.relativeUri==='发布检查.md');
  const outgoing=await invoke('kb_links_outgoing',{libraryId,noteId:source.noteId});
  check('同轮真实引用解析成功',outgoing.length===1&&outgoing[0].state==='resolved',outgoing);
  if(recoveryOnly){
    const initialRequests=requests.length;
    check('首轮两份原件分别调用一次本机抽取',initialRequests===2,{requests:initialRequests});
    const repeated=await finish(await start());
    check('同样正文重新索引不重复调用模型',repeated.phase==='completed'&&requests.length===initialRequests,{requests:requests.length-initialRequests,phase:repeated.phase});
    const increment='唯一变化的正文：缓存增量验证。';
    writeFileSync(join(root,'架构说明.md'),'# 架构说明\n\n'+text+'\n\n'+increment);
    const updated=await finish(await start());
    const delta=requests.slice(initialRequests);
    check('单文档修改只提交变更文档片段',updated.phase==='completed'&&delta.length===1&&delta[0].text.includes(increment)&&!delta[0].text.includes('按 [[架构说明]] 核对索引。'),{requests:delta.length,phase:updated.phase});
    const priorGraph=await graphRead(),priorSearch=await search();
    const firstPid=proc.pid;
    mode='crash';
    const crashMarker='进程中断候选：不得发布。';
    writeFileSync(join(root,'架构说明.md'),'# 架构说明\n\n'+text+'\n\n'+crashMarker);
    const crashTask=await start();
    for(let i=0;i<200&&!requests.some(r=>r.mode==='crash'&&r.text.includes(crashMarker));i++)await wait(50);
    const before=await taskState(crashTask);
    check('强制终止前真实模型请求在途且旧快照仍可用',before.phase==='entities'&&inFlight===1&&(await search()).indexEpoch===priorSearch.indexEpoch,before);
    const exited=once(proc,'exit');
    if(!proc.kill())throw Error('无法结束测试进程');
    await exited;
    ws.close();
    fixture.closeAllConnections();
    mode='success';
    port=9592; // Reuse data, but never attach to the old WebView2 endpoint.
    await openHost();
    let oldOwnerDenied=false;
    try { await taskState(crashTask); } catch (error) { oldOwnerDenied=String(error).includes('TASK_NOT_FOUND'); }
    const db=new DatabaseSync(join(base,'data','db','workbench-smoke.db'),{readOnly:true});
    let recovered;
    try { recovered=db.prepare('SELECT phase, snapshotEpoch, coverage, lastPhase FROM kb_snap_job WHERE id=? AND libraryId=?').get(crashTask.id,libraryId); } finally { db.close(); }
    const recoveryGraph=await graphRead(), recoverySearch=await search();
    check('新宿主把原在途任务登记为中断，未伪报发布',proc.pid!==firstPid&&recovered?.phase==='interrupted'&&!recovered.snapshotEpoch&&recovered.coverage==='none'&&recovered.lastPhase==='entities',{firstPid,restartedPid:proc.pid,recovered});
    check('恢复后新窗口不能用旧任务 ID 越过所有者约束',oldOwnerDenied);
    check('宿主重启仍返回旧全文、实体代和显式引用',recoverySearch.indexEpoch===priorSearch.indexEpoch&&recoverySearch.hits.length===priorSearch.hits.length&&recoveryGraph.generation===priorGraph.generation&&recoveryGraph.sourceRevision===priorGraph.sourceRevision&&(await invoke('kb_links_outgoing',{libraryId,noteId:source.noteId})).length===outgoing.length,{epoch:recoverySearch.indexEpoch,generation:recoveryGraph.generation,revision:recoveryGraph.sourceRevision});
    // Query after the process restart using the same API the management page calls.
    let publication;
    try { publication=await invoke('kb_index_status',{libraryId,taskId:null}); } catch(error) { publication={error:String(error)}; }
    check('宿主重启后管理页仍可取得原有共同发布统计',publication?.snapshotEpoch===priorSearch.indexEpoch&&publication.processedFiles===2&&publication.linkCount===1&&!('id'in publication),publication);
    const requestsBeforeRetry=requests.length;
    const retry=await finish(await start());
    check('重启后可重新发布且仅重发未发布变更',retry.phase==='completed'&&retry.snapshotEpoch!==priorSearch.indexEpoch&&requests.length===requestsBeforeRetry+1&&requests.at(-1).text.includes(crashMarker),{phase:retry.phase,epoch:retry.snapshotEpoch,requests:requests.length-requestsBeforeRetry});
    check('零JS异常',errors.length===0,errors);
  } else {
  const publishedGeneration=graph.generation,publishedRevision=graph.sourceRevision,publishedEpoch=hits.indexEpoch;
  mode='fail';writeFileSync(join(root,'架构说明.md'),'# 架构说明\n\n'+text+'\n\n失败候选版本。');
  const failed=await finish(await start());
  check('抽取HTTP失败保留旧全文和实体发布版本',failed.phase==='failed'&&(await graphRead()).generation===publishedGeneration&&(await search()).indexEpoch===publishedEpoch,failed);
  mode='hold';writeFileSync(join(root,'架构说明.md'),'# 架构说明\n\n'+text+'\n\n取消候选版本。');
  const cancelled=await start();for(let i=0;i<200&&!inFlight;i++)await wait(50);
  await invoke('kb_index_cancel',{libraryId,taskId:cancelled.id});const stopped=await finish(cancelled);
  check('模型在途取消不发布混合版本',stopped.phase==='cancelled'&&(await graphRead()).sourceRevision===publishedRevision&&(await search()).indexEpoch===publishedEpoch,stopped);
  mode='success';await invoke('kb_entities_config_save',{libraryId,config:{...config(),sendBodyConsent:false}});
  const revoked=await finish(await start());
  check('撤回正文同意后更新失败保旧',revoked.phase==='failed'&&(await search()).indexEpoch===publishedEpoch,revoked);
  check('HTTP仅本机夹具且没有模型工具调用',requests.length>=3&&requests.every(r=>r.path==='/v1/chat/completions'&&r.model==='local-entity-fixture'&&r.tools===null));
  // Restore the source and extraction consent, then verify the actual UI page.
  await invoke('kb_entities_config_save',{libraryId,config:config()});writeFileSync(join(root,'架构说明.md'),'# 架构说明\n\n'+text+'\n\n初始版本。');
  await invoke('kb_scan',{id:libraryId});
  const projectRoot=join(base,'project');mkdirSync(projectRoot);
  const project=await invoke('create_project',{name:'CR111 授权项目',kind:'code',rootUri:projectRoot});
  for(let i=0;i<22;i++){const directory=join(base,`project-${i}`);mkdirSync(directory);await invoke('create_project',{name:`CR111 长授权列表 ${i+1}`,kind:'code',rootUri:directory});}
  await send('Page.reload');await waitFor('[...document.querySelectorAll(".nav-item")].some(n=>n.textContent.includes("知识库"))',60000);
  await js('[...document.querySelectorAll(".nav-item")].find(n=>n.textContent.includes("知识库")).click()');
  await waitFor('[...document.querySelectorAll(".kb-card")].some(n=>n.textContent.includes("CR111 共同更新验证"))');
  await js('(()=>{const c=[...document.querySelectorAll(".kb-card")].find(n=>n.textContent.includes("CR111 共同更新验证"));[...c.querySelectorAll("button")].find(b=>b.textContent.trim()==="进入").click()})()');
  await waitFor('document.querySelector(".kw-activity-rail [data-activity=manage]")');await js('document.querySelector(".kw-activity-rail [data-activity=manage]").click()');await tool('AI 授权');
  check('AI授权直接显示真实项目表单',await waitFor('document.querySelectorAll(".kb-grant-row input").length>=23'));
  const checkbox=()=>`[...document.querySelectorAll('.kb-grant-row')].find(r=>r.textContent.includes('CR111 授权项目')).querySelector('input')`;
  await js(`(${checkbox()}).click()`);await tool('知识库更新');await tool('AI 授权');
  check('切管理页保留未保存授权勾选',await js(`(${checkbox()}).checked`));
  await js('[...document.querySelectorAll(".kb-grant-box button")].find(b=>b.textContent.trim()==="取消修改").click()');
  check('取消恢复未授权且不写真实权限',!await js(`(${checkbox()}).checked`)&&!(await invoke('kb_grants')).some(g=>g.projectId===project.id&&g.libraryId===libraryId&&g.readAllowed));
  await js(`(${checkbox()}).click()`);await js('[...document.querySelectorAll(".kb-grant-box button")].find(b=>b.textContent.trim()==="保存授权").click()');
  check('直接保存授权生效并留在页面',await waitFor('document.querySelector(".kb-grant-box")?.textContent.includes("授权已保存")')&&(await invoke('kb_grants')).some(g=>g.projectId===project.id&&g.libraryId===libraryId&&g.readAllowed));
  await shot('01-grants-saved');
  await js(`window.__cr111OriginalFetch=window.fetch;window.__cr111GrantFailures=0;window.fetch=async(input,init)=>{
    const url=typeof input==='string'?input:input.url;
    if(url.startsWith('http://ipc.localhost/kb_grant_set')){window.__cr111GrantFailures++;return new Response(JSON.stringify('CR111 explicit grant failure'),{status:200,headers:{'content-type':'application/json','Tauri-Response':'error'}});}
    return window.__cr111OriginalFetch(input,init);
  }`);
  await js(`(${checkbox()}).click()`);await js('[...document.querySelectorAll(".kb-grant-box button")].find(b=>b.textContent.trim()==="保存授权").click()');
  check('授权失败保留草稿且真实权限不变',await waitFor('document.querySelector(".kb-grant-box [role=alert]")?.textContent.includes("CR111 explicit")')&&!await js(`(${checkbox()}).checked`)&&(await invoke('kb_grants')).some(g=>g.projectId===project.id&&g.readAllowed));
  check('授权故障fetch包装实际命中',await js('window.__cr111GrantFailures>0'));
  let grantReject=false;try{await invoke('kb_grant_set',{projectId:project.id,libraryId,readAllowed:false});}catch(error){grantReject=String(error).includes('CR111 explicit grant failure');}
  check('授权故障IPC实际reject',grantReject);await shot('02-grants-save-error');
  await js('window.fetch=window.__cr111OriginalFetch');
  const list='.kb-grant-list';await js(`document.querySelector('${list}').scrollTop=0`);await wait(850);await shot('03-grants-scroll-idle');
  check('授权清单初始滚动条隐藏',await js(`!document.querySelector('${list}').classList.contains('scrollbar-active')`));
  const width=await js(`document.querySelector('${list}').clientWidth`);
  const parentTop=await js(`document.querySelector('.kw-tool-scroll').scrollTop`);
  await js(`document.querySelector('${list}').scrollTop=120`);
  await waitFor(`document.querySelector('${list}').classList.contains('scrollbar-active')`,650);
  const activeScroll=await js(`(()=>{const child=document.querySelector('${list}'),parent=document.querySelector('.kw-tool-scroll');return {childActive:child.classList.contains('scrollbar-active'),parentActive:parent.classList.contains('scrollbar-active'),childTop:child.scrollTop,parentTop:parent.scrollTop}})()`);
  check('授权列表实际滚动显示且父区隔离',activeScroll.childActive&&activeScroll.childTop>0&&!activeScroll.parentActive&&activeScroll.parentTop===parentTop,activeScroll);
  await shot('04-grants-scroll-active');
  await js(`document.querySelector('${list}').scrollTop=220`);await wait(400);check('授权连续滚动续时',await js(`document.querySelector('${list}').classList.contains('scrollbar-active')`));await wait(450);await shot('05-grants-scroll-stopped');
  check('授权停止隐藏保宽度和草稿',await js(`!document.querySelector('${list}').classList.contains('scrollbar-active')&&document.querySelector('${list}').clientWidth===${width}&&!(${checkbox()}).checked`));
  await tool('知识库更新');
  check('空闲取消更新禁用，查看知识图谱可用',await js(`(()=>{const buttons=[...document.querySelectorAll('.kp-task-panel button')];return buttons.find(b=>b.textContent==='取消更新')?.disabled===true&&buttons.find(b=>b.textContent==='查看知识图谱')?.disabled===false})()`));
  await js(`[...document.querySelectorAll('.kp-task-panel button')].find(b=>b.textContent==='查看知识图谱').click()`);
  check('更新页查看知识图谱直接切换管理主区',await waitFor(`document.querySelector('.kw-tool-head b')?.textContent.trim()==='知识图谱'&&!document.querySelector('.kp-task-panel')?.checkVisibility()`));
  await tool('知识库更新');
  await js('[...document.querySelectorAll(".kp-task-panel button")].find(b=>b.textContent==="更新知识库").click()');
  check('页面真实更新显示共同发布和五阶段完成',await waitFor('document.querySelector(".kp-task-panel")?.textContent.includes("实体关系已共同发布")&&document.querySelectorAll(".kw-update-stages li[data-state=completed]").length===5',60000));
  await shot('06-update-page');
  check('统一更新页没有全文单独重建入口',await js('document.querySelectorAll(".kw-update-stages li").length===5&&[...document.querySelectorAll(".kp-task-panel button")].some(b=>b.textContent==="更新知识库")&&!document.querySelector(".kp-task-panel").textContent.includes("重建全文索引")'));
  await js('document.documentElement.dataset.theme="dark"');await shot('07-update-dark');await js('document.documentElement.dataset.theme="light"');
  await send('Emulation.setDeviceMetricsOverride',{width:390,height:844,deviceScaleFactor:1,mobile:false});await tool('AI 授权');await shot('08-grants-narrow');
  check('授权窄屏没有全局横向溢出',await js('document.documentElement.scrollWidth<=document.documentElement.clientWidth'));
  check('零JS异常',errors.length===0,errors);
  }
}catch(error){checks.push({name:'执行异常',ok:false,detail:String(error.stack||error)});console.error(error);}finally{save();fixture.closeAllConnections();await new Promise(done=>fixture.close(done));ws?.close();proc?.kill();}
if(checks.some(c=>!c.ok))process.exitCode=1;


