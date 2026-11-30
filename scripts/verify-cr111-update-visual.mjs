import { spawn } from 'node:child_process';
import { createHash } from 'node:crypto';
import { copyFileSync, mkdirSync, mkdtempSync, readFileSync, writeFileSync } from 'node:fs';
import { createServer } from 'node:http';
import { createRequire } from 'node:module';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { pathToFileURL } from 'node:url';
const { chromium } = createRequire(import.meta.url)(process.env.NESTCRAFT_TEST_PLAYWRIGHT || 'C:/Program Files/WindowsApps/OpenAI.CodexPrimaryRuntime.v26-1123-915-0_26.1123.915.0_x64__3k8sg7r9htsxt/dependencies/node/node_modules/playwright');
const port = 9593, endpoint = `http://127.0.0.1:${port}`;
const statusOnly = process.argv.includes('--status-only');
const base = mkdtempSync(join(tmpdir(), 'nestcraft-cr111-update-visual-'));
const out = resolve(statusOnly ? 'docs/Test/screenshots/cr111-update-badge' : 'docs/Test/screenshots/cr111-update-visual');
mkdirSync(out, { recursive:true });
for (const d of ['roaming','local']) mkdirSync(join(base,d));
const exe = join(base,'agent-workbench.exe');
copyFileSync(resolve('src-tauri/target/debug/agent-workbench.exe'),exe);
const proc = spawn(exe,[],{cwd:base,windowsHide:true,stdio:'ignore',env:{...process.env,APPDATA:join(base,'roaming'),LOCALAPPDATA:join(base,'local'),TAURI_SMOKE:'1',WEBVIEW2_USER_DATA_FOLDER:join(base,'webview2'),WEBVIEW2_ADDITIONAL_BROWSER_ARGUMENTS:`--remote-debugging-port=${port} --remote-allow-origins=*`}});
const pause = ms => new Promise(done=>setTimeout(done,ms));
const checks=[],pairs=[],errors=[];
const check=(name,ok,detail)=>{checks.push({name,ok:!!ok,detail});console.log(ok?'PASS':'FAIL',name);};
let modelReply='ok';
const server=createServer((request,response)=>{request.resume();request.on('end',async()=>{const reply=modelReply;if(reply==='hold'||reply==='deny')await pause(2600);if(response.destroyed)return;if(reply==='deny'){response.writeHead(503,{'content-type':'application/json'});response.end('{"error":"隔离抽取测试失败"}');return;}response.writeHead(200,{'content-type':'application/json'});response.end(JSON.stringify({choices:[{finish_reason:'stop',message:{content:'{"relations":[]}'}}]}));});});
await new Promise(done=>server.listen(0,'127.0.0.1',done));
const sha=p=>createHash('sha256').update(readFileSync(p)).digest('hex');
const desktop={width:1440,height:900};
const labelFor={grant:'AI 授权',index:'知识库更新',graph:'知识图谱'};
let designBrowser,appBrowser,design,app,cdp,libraryId;
try {
  for(let n=0;n<120;n++){try{if((await fetch(endpoint+'/json/list')).ok)break;}catch{}await pause(250);}
  appBrowser=await chromium.connectOverCDP(endpoint,{timeout:6000});
  const context=appBrowser.contexts()[0];app=context.pages()[0];cdp=await context.newCDPSession(app);
  designBrowser=await chromium.launch({headless:true,channel:'msedge',ignoreDefaultArgs:['--hide-scrollbars']});
  design=await designBrowser.newPage({viewport:desktop,deviceScaleFactor:1});
  app.on('pageerror',e=>errors.push('software: '+e.message));design.on('pageerror',e=>errors.push('design: '+e.message));
  if(process.env.NESTCRAFT_TEST_FRONTEND_URL)await app.goto(process.env.NESTCRAFT_TEST_FRONTEND_URL);
  const invoke=async(cmd,args={})=>{for(let n=0;;n++){try{return await app.evaluate(([cmd,args])=>window.__TAURI_INTERNALS__.invoke(cmd,args),[cmd,args]);}catch(e){if(n>=18||!/database is locked|BUSY_RETRY/.test(String(e)))throw e;await pause(220);}}};
  const visible=(page,selector)=>page.locator(selector).first().waitFor({state:'visible',timeout:12000});
  const text=(page,selector,value)=>page.waitForFunction(([s,v])=>document.querySelector(s)?.textContent.includes(v),[selector,value],{timeout:12000});
  const click=(p,s)=>p.locator(s).first().evaluate(e=>e.click());
  await visible(app,'.nav-item');
  libraryId=await invoke('kb_create_library',{name:'产品知识库'});
  const root=(await invoke('kb_list')).find(x=>x.id===libraryId).sourceRef;
  for(const [name,body] of Object.entries({'产品计划.md':'# 产品计划\n\n## 本周目标\n\n核对交付。\n\n## 排期与分工\n\n安排发布。','发布检查.md':'# 发布检查\n\n## 发布前检查\n\n按《产品计划》的排期与分工执行发布前检查。\n\n[[产品计划#排期与分工]]','验收清单.md':'# 验收清单\n\n## 需求核对\n\n按《产品计划》的本周目标逐项核对交付范围。\n\n[[产品计划#本周目标]]','技术架构.md':'# 技术架构\n\n## 知识处理\n\n栖造提供知识库。知识库包含全文索引。文档解析为全文索引提供正文。实体关系图谱从文档解析结果中抽取关系。'}))writeFileSync(join(root,name),body);
  const pids=[];
  for(const [i,name] of ['产品工作台','内部工具','演示项目'].entries()){const dir=join(base,'project-'+i);mkdirSync(dir);pids.push((await invoke('create_project',{name,kind:'code',rootUri:dir})).id);await pause(12);}
  await invoke('kb_grant_set',{projectId:pids[0],libraryId,readAllowed:true});
  const model='local-entity-fixture';
  const providerId=await invoke('provider_save',{draft:{name:'CR111 本机合成抽取夹具',protocol:'openai',apiMode:'Chat',disabled:false,headersJson:null,keys:[{secret:'local-fixture-only',alias:'合成',enabled:true,protocol:'Chat',models:[model]}],endpoints:[{protocol:'openai',baseUrl:`http://127.0.0.1:${server.address().port}/v1`,enabled:true}],models:[{modelId:model,displayName:'本机夹具',text:true,vision:false,imageGen:false,efforts:{},defaultEffort:null,contextWindow:32000,maxTokens:4000}]}});
  await invoke('kb_entities_config_save',{libraryId,config:{providerId,modelId:model,protocol:'openai',sendBodyConsent:true,inputCharBudget:100000,outputTokenBudget:16000,maxRequests:16}});
  const designEntry=pathToFileURL(resolve('docs/UI/仿真原型UI.html')).href+'?design=knowledge-inline-markdown';
  const fresh=async()=>{await design.goto(designEntry);await design.waitForFunction(()=>!!window.kbReview);};
  const onlyFixtureProjects=()=>app.evaluate(ids=>{
    const original=window.fetch.bind(window);
    window.fetch=async(input,init)=>{const res=await original(input,init);
      const url=new URL(typeof input==='string'?input:input.url,location.href);
      if(url.hostname!=='ipc.localhost'||url.pathname!=='/list_projects'||res.headers.get('Tauri-Response')!=='ok')return res;
      const projects=await res.json();
      return new Response(JSON.stringify(ids.map(id=>projects.find(project=>project.id===id)).filter(Boolean)),{status:200,headers:{'content-type':'application/json','Tauri-Response':'ok'}});
    };
  },pids);
  const appOpen=async()=>{await app.reload();await onlyFixtureProjects();await app.locator('.nav-item').filter({hasText:'知识库'}).click();await app.locator('.kb-card').filter({hasText:'产品知识库'}).getByRole('button',{name:'进入',exact:true}).click();await visible(app,'.knowledge-workspace');};
  const openDesign=view=>design.evaluate(view=>window.knowledgeDesign.openManage(view),view);
  const openSoftware=async view=>{await click(app,'.kw-activity-rail [data-activity=manage]');await app.locator('.kw-manage-nav button').filter({hasText:labelFor[view]}).first().evaluate(e=>e.click());};
  let viewport=desktop,color='light';
  const size=async(v,c)=>{viewport=v;color=c;await Promise.all([design.setViewportSize(v),cdp.send('Emulation.setDeviceMetricsOverride',{...v,deviceScaleFactor:1,mobile:false})]);await Promise.all([design,app].map(p=>p.evaluate(c=>document.documentElement.dataset.theme=c,c)));};
  const dismissNarrow=async()=>{if(viewport.width>640)return;await design.locator('#left-close').evaluate(e=>e.click());const closer=app.locator('.kw-left .pane-close,.knowledge-workspace [data-pane=kb-tree] .pane-close').first();if(await closer.count())await closer.evaluate(e=>e.click());await pause(230);};
  const open=async view=>{await Promise.all([openDesign(view),openSoftware(view)]);await dismissNarrow();};
  const snap=async(scenario,note)=>{const name=`${viewport.width}-${color}-${scenario}`;const d=join(out,name+'-design.png'),a=join(out,name+'-software.png');const sizes=await Promise.all([design,app].map(p=>p.evaluate(()=>[innerWidth,innerHeight,devicePixelRatio])));if(sizes.some(([w,h,s])=>w!==viewport.width||h!==viewport.height||Math.abs(s-1)>1e-6))throw Error('视口条件不一致 '+JSON.stringify(sizes));await Promise.all([design.screenshot({path:d,timeout:10000}),cdp.send('Page.captureScreenshot',{format:'png',captureBeyondViewport:false}).then(v=>writeFileSync(a,Buffer.from(v.data,'base64')))]);pairs.push({scenario,viewport,color,design:d,software:a,note});};
  const select=async(selector,value)=>design.locator(selector).evaluate((e,v)=>{e.value=v;e.dispatchEvent(new Event('change'));},value);
  const checkbox=i=>app.locator('.kb-grant-row').filter({has:app.getByText(['产品工作台','内部工具','演示项目'][i],{exact:true})}).first().locator('input');
  const grantButton=name=>app.locator('.kb-grant-box button').getByText(name,{exact:true});
  const updateButton=name=>app.locator('.kp-task-panel button').getByText(name,{exact:true});
  const loadingModes=async({command,mode,delay=850})=>app.evaluate(({command,mode,delay,libraryId})=>{
    window.__cr111Visual ??= {original:window.fetch.bind(window),hits:0};
    const fixture=window.__cr111Visual;fixture.hits=0;
    window.fetch=async(input,init)=>{const url=new URL(typeof input==='string'?input:input.url,location.href);if(url.hostname!=='ipc.localhost'||url.pathname!==`/${command}`)return fixture.original(input,init);
      fixture.hits++;if(mode==='delay'){await new Promise(done=>setTimeout(done,delay));return fixture.original(input,init);}
      const error=mode==='error';const result=error?'合成失败，请重试。':mode==='empty'?[]:mode==='disabled'? (await (await fixture.original(input,init)).json()).map(x=>x.id===libraryId?{...x,enabled:false}:x):null;
      return new Response(JSON.stringify(result),{status:200,headers:{'content-type':'application/json','Tauri-Response':error?'error':'ok'}});
    };
  },{command,mode,delay,libraryId});
  const hits=()=>app.evaluate(()=>window.__cr111Visual?.hits??0);
  const restore=()=>app.evaluate(()=>{if(window.__cr111Visual)window.fetch=window.__cr111Visual.original;});
  if (statusOnly) {
    const badge = '[data-index-status]';
    const indexButton = app.getByRole('button',{name:'知识库更新',exact:true});
    const getBadge = (value) => text(app,badge,value);
    const verifyBadge = async (value, scenario, note) => {
      await getBadge(value);
      check('管理导航显示 '+value,await indexButton.count()===1 && await app.locator(badge).innerText()===value);
      if (await design.locator('#side-index-status').innerText()===value) await snap(scenario,note);
    };
    const watchSummaryRequests=()=>app.evaluate(()=>{
      const original=window.fetch.bind(window);
      const calls={summaries:0,task:0,denySummary:false};window.__cr111BadgeCalls=calls;
      window.fetch=(input,init)=>{
        const url=new URL(typeof input==='string'?input:input.url,location.href);
        if(url.hostname==='ipc.localhost'&&url.pathname==='/kb_index_status'){
          if(JSON.parse(init?.body||'{}').taskId){calls.task++;}
          else {calls.summaries++;if(calls.denySummary)return Promise.resolve(new Response(JSON.stringify('库不可用'),{status:200,headers:{'content-type':'application/json','Tauri-Response':'error'}}));}
        }
        return original(input,init);
      };
    });
    const getCalls=()=>app.evaluate(()=>({...window.__cr111BadgeCalls}));
    const statusDesign=()=>design.locator('#side-index-status').innerText();
    await fresh();
    await app.reload();await watchSummaryRequests();await app.locator('.nav-item').filter({hasText:'知识库'}).click();await app.locator('.kb-card').filter({hasText:'产品知识库'}).getByRole('button',{name:'进入',exact:true}).click();
    await size(desktop,'light');await open('index');await select('#update-scene','never');
    await verifyBadge('尚未更新','never','真实库级摘要返回空；原型首次未建。');
    const startupRequests=(await getCalls()).summaries;
    await design.clock.install();await design.clock.pauseAt(new Date(Date.now()+1000));
    modelReply='hold';
    await select('#update-scene','success');
    await Promise.all([click(design,'#unified-start'),updateButton('更新知识库').evaluate(e=>e.click())]);
    await open('grant');
    await verifyBadge('更新中','running','真实任务在后台继续，切换至授权页仍显示状态。');
    await design.clock.runFor(3250);
    await verifyBadge('已同步','synced','首轮四文档两引用真实共同发布。');
    await open('index');
    writeFileSync(join(root,'技术架构.md'),'# 技术架构\n\n变化候选，用于真实取消检查。');
    await Promise.all([click(design,'#unified-start'),updateButton('更新知识库').evaluate(e=>e.click())]);
    await getBadge('更新中');
    await Promise.all([click(design,'#unified-cancel'),updateButton('取消更新').evaluate(e=>e.click())]);
    await verifyBadge('已取消','cancelled','真实取消，不发布部分结果。');
    modelReply='deny';await select('#update-scene','failed');
    await Promise.all([click(design,'#unified-start'),updateButton('更新知识库').evaluate(e=>e.click())]);
    await design.clock.runFor(1950);
    await verifyBadge('需重试','retry','实际模型端点 503；原型模拟链接失败，使用同一需重试徽标。');
    const counts=await getCalls();
    check('管理导航复用原有读取和轮询，切授权页不重复查询库级摘要',startupRequests===counts.summaries && counts.task>0,counts);
    await select('#update-scene','success');await appOpen();await open('index');
    await verifyBadge('已就绪','ready','WebView 页面重新载入，从真实库级已发布摘要恢复，无前一页面任务。');
    await app.reload();await watchSummaryRequests();await app.evaluate(()=>{window.__cr111BadgeCalls.denySummary=true;});await app.locator('.nav-item').filter({hasText:'知识库'}).click();await app.locator('.kb-card').filter({hasText:'产品知识库'}).getByRole('button',{name:'进入',exact:true}).click();await openSoftware('index');
    await app.waitForFunction(()=>window.__cr111BadgeCalls.summaries>0);
    await text(app,'.kw-update-status','尚未确认共同发布版本');
    check('库级读取被拒绝不伪造徽标',await app.locator(badge).count()===0&&await indexButton.count()===1);
    check('徽标定向验证无页面异常',errors.length===0,errors);
  } else {
  await fresh();await appOpen();await size(desktop,'light');await open('index');await select('#update-scene','never');await snap('update-first','首次未建，两个取消按钮均禁用；版本为未知。');
  await select('#update-scene','success');await click(design,'#unified-start');await updateButton('更新知识库').evaluate(e=>e.click());
  await text(app,'.kp-task-panel','实体关系已共同发布');await text(design,'#unified-update-status','更新完成');
  check('四文档两引用真实共同发布',await app.locator('.kw-index-stats b').allTextContents().then(v=>v[0]==='4'&&v[1]==='2'));
  for(const v of [desktop,{width:900,height:800},{width:390,height:844}])for(const c of ['light','dark']){await size(v,c);await open('index');await snap('update-completed','同四文档两引用；真实与合成发布版本号独立。');await open('grant');await visible(app,'.kb-grant-list');await snap('grant-normal','项目名称与只读授权完全同源；软件项目类型取真实项目字段。');check(`${v.width} ${c} 无全局横向溢出`,await app.evaluate(()=>document.documentElement.scrollWidth<=innerWidth));}
  await size(desktop,'light');await open('index');
  // Hold the design's timer, and supply explicit transient task phases over the test transport.
  // The first successful update above is real; this path only exposes otherwise fleeting visual states.
  await design.clock.install();await design.clock.pauseAt(new Date(Date.now()+1000));
  await app.evaluate(libraryId=>{
    const original=window.fetch.bind(window),t={phase:'discovering',lastPhase:'discovering',hits:0};
    window.__cr111Stages={original,t};
    window.fetch=(input,init)=>{
      const url=new URL(typeof input==='string'?input:input.url,location.href);
      if(url.hostname!=='ipc.localhost'||!['/kb_index_start','/kb_index_status','/kb_index_cancel'].includes(url.pathname))return original(input,init);
      if(url.pathname==='/kb_index_status'&&!JSON.parse(init?.body||'{}').taskId)return original(input,init);
      t.hits++;if(url.pathname==='/kb_index_cancel'){t.phase='cancelled';}
      return Promise.resolve(new Response(JSON.stringify({id:'visual-stage-fixture',libraryId,kind:'index',phase:t.phase,lastPhase:t.lastPhase,processedFiles:4,processedBytes:'1200',totalBytes:null,cancelRequested:false,error:t.phase==='failed'?'文档链接解析失败。':null,coverage:'none',snapshotEpoch:null,updatedAt:Date.now(),coordinated:true,linkCount:2}),{status:200,headers:{'content-type':'application/json','Tauri-Response':'ok'}}));
    };
  },libraryId);
  const stage=phase=>app.evaluate(phase=>{Object.assign(window.__cr111Stages.t,{phase,lastPhase:phase});},phase);
  await Promise.all([click(design,'#unified-start'),updateButton('更新知识库').evaluate(e=>e.click())]);
  for(const [i,phase,marker] of [[0,'discovering','扫描原件中'],[1,'building','更新全文索引中'],[2,'links','解析文档链接中'],[3,'entities','抽取实体与关系中'],[4,'validating','校验共同版本中']]) {
    if(i){await stage(phase);await design.clock.runFor(650);}
    await text(app,'.kw-update-status',marker);
    check(`阶段 ${phase} 保持旧共同发布`,(await app.locator('.kw-index-stats b').last().innerText())==='v1'&&await app.locator('.kp-task-panel .primary').isDisabled());
    await snap('update-stage-'+phase,'设计定时状态；软件测试传输固定瞬时任务阶段，旧版本统计来自真实发布。');
    if(i===3){await open('grant');await open('index');await text(app,'.kw-update-status',marker);check('切页不终止抽取中的任务呈现',await app.locator('.kw-update-stages li[data-state=active]').count()===1);}
  }
  await Promise.all([click(design,'#unified-cancel'),updateButton('取消更新').evaluate(e=>e.click())]);await text(app,'.kw-update-status','本轮更新已取消');await snap('update-cancelled','两侧显示取消，旧版本统计仍可见。');
  await select('#update-scene','failed');await stage('discovering');await Promise.all([click(design,'#unified-start'),updateButton('更新知识库').evaluate(e=>e.click())]);await design.clock.runFor(1950);
  await app.evaluate(()=>Object.assign(window.__cr111Stages.t,{phase:'failed',lastPhase:'links'}));await text(app,'.kw-update-status','更新失败');
  check('任务模拟传输命中且失败保留真实上一版',await app.evaluate(()=>window.__cr111Stages.t.hits>=7)&&(await app.locator('.kw-index-stats b').last().innerText())==='v1');
  await snap('update-failed','对应文档链接失败／重试表现；真实失败保旧另见原生功能报告。');
  await app.evaluate(()=>{window.fetch=window.__cr111Stages.original;});await design.clock.resume();
  await size(desktop,'light');await open('grant');
  await loadingModes({command:'kb_grant_set',mode:'error'});await grantButton('保存授权').evaluate(e=>e.click());
  await text(app,'.kb-grant-box','授权已保存');check('清洁状态保存可操作但不发送写入命令',await hits()===0);await restore();
  await click(design,'[data-grant-project=p2]');await checkbox(1).evaluate(e=>e.click());await snap('grant-draft','有未保存勾选，基线未生效。');
  await open('index');await open('grant');check('切页后两端草稿保留',await checkbox(1).isChecked()&&await design.locator('[data-grant-project=p2]').isChecked());
  await click(design,'#grant-cancel');await grantButton('取消修改').evaluate(e=>e.click());await snap('grant-cancelled','取消还原原授权并显示反馈。');
  await loadingModes({command:'kb_grant_set',mode:'delay'});await click(design,'[data-grant-project=p2]');await checkbox(1).evaluate(e=>e.click());await Promise.all([click(design,'#grant-save'),grantButton('保存授权').evaluate(e=>e.click())]);await snap('grant-saving','软件实际写操作前延迟，原型固有 450ms。');check('在途延迟生效',await hits()===1);await text(app,'.kb-grant-box','授权已保存');await restore();await snap('grant-saved','真实保存与合成保存均成功。');
  await select('#grant-scene','save-error');await loadingModes({command:'kb_grant_set',mode:'error'});
  let rejects=false;try{await invoke('kb_grant_set',{projectId:pids[2],libraryId,readAllowed:true});}catch(e){rejects=String(e).includes('合成失败');}
  check('失败夹具实际拒绝 IPC',rejects&&await hits()===1);
  await click(design,'[data-grant-project=p3]');await checkbox(2).evaluate(e=>e.click());await Promise.all([click(design,'#grant-save'),grantButton('保存授权').evaluate(e=>e.click())]);
  try{await text(app,'.kb-grant-box','合成失败');}catch(e){throw Error(`授权保存失败未呈现：命中 ${await hits()}，当前位置 ${await app.locator('.kb-grant-box').innerText()}`,{cause:e});}
  await text(design,'#grant-feedback','保存失败');check('保存失败已命中实际 IPC 且保稿',await hits()===2&&await checkbox(2).isChecked());await snap('grant-save-failed','失败注入命中，并保留第三项草稿。');await restore();await click(design,'#grant-cancel');await grantButton('取消修改').evaluate(e=>e.click());
  const reopen=async()=>{await appOpen();};
  for(const [scene,mode,expected] of [['loading','delay','正在读取项目与授权'],['empty','empty','还没有可授权'],['load-error','error','加载失败']]) {
    await reopen();await select('#grant-scene',scene);await loadingModes({command:'list_projects',mode,delay:2500});await openSoftware('grant');await text(app,'.kb-grant-box',expected);check(`授权 ${scene} 实际 IPC 命中`,(await hits())>0);await snap('grant-'+scene,'精确项目数据 IPC 故障或延迟注入。');await restore();
    if(scene==='load-error'){await click(design,'#grant-retry');await grantButton('重试').evaluate(e=>e.click());await visible(app,'.kb-grant-list');await snap('grant-retry','恢复真实请求后正常显示项目。');}
  }
  await app.reload();await onlyFixtureProjects();await visible(app,'.nav-item');await loadingModes({command:'kb_list',mode:'disabled'});
  // Enter a fresh reader after installing the wrapper, so its own library read observes the fixture.
  await app.locator('.nav-item').filter({hasText:'知识库'}).evaluate(e=>e.click());
  await app.locator('.kb-card').filter({hasText:'产品知识库'}).getByRole('button',{name:'进入',exact:true}).evaluate(e=>e.click());
  await select('#grant-scene','readonly');await open('grant');await text(app,'.kb-grant-box','当前无管理权限');
  await visible(app,'.kb-grant-row');
  const readonly=await app.locator('.kb-grant-row input').evaluateAll(inputs=>inputs.length>0&&inputs.every(i=>i.disabled));
  check('无管理权限夹具命中且禁止勾选',(await hits())>0&&readonly);if(readonly)await snap('grant-readonly','隔离IPC仅将本库标记停用；项目与授权保持真实。');await restore();
  await reopen();await openSoftware('grant');await select('#grant-scene','long');
  for(let n=1;n<=20;n++){const dir=join(base,'extra-'+n);mkdirSync(dir);pids.push((await invoke('create_project',{name:'演示项目 '+n,kind:'code',rootUri:dir})).id);}
  await reopen();await openSoftware('grant');await visible(app,'.kb-grant-list');
  await click(design,'[data-grant-project=p2]');await checkbox(1).evaluate(e=>e.click());
  const draftBeforeScroll=await Promise.all([design.locator('[data-grant-project=p2]').isChecked(),checkbox(1).isChecked()]);
  const surfaces=[[design,'.grant-list','.workspace-detail'],[app,'.kb-grant-list','.kw-tool-scroll']];
  const meter=()=>Promise.all(surfaces.map(([p,l,o])=>p.evaluate(([l,o])=>{const a=document.querySelector(l),b=document.querySelector(o);return {width:a.clientWidth,top:a.scrollTop,height:a.clientHeight,scrollHeight:a.scrollHeight,active:a.classList.contains('scrollbar-active'),parentTop:b.scrollTop,parentActive:b.classList.contains('scrollbar-active')};},[l,o])));
  await Promise.all(surfaces.map(([p,l])=>p.locator(l+' input').first().focus()));await pause(850);await Promise.all(surfaces.map(([p,l])=>p.locator(l).hover()));const idle=await meter();await snap('grant-scroll-idle','静止悬停和键盘焦点不唤醒滑块。');
  await Promise.all(surfaces.map(([p])=>p.mouse.wheel(0,120)));await pause(85);const scrolling=await meter();await snap('grant-scroll-active','真实滚轮改变目标滚动位置，父区不动。');
  await Promise.all(surfaces.map(([p])=>p.mouse.wheel(0,120)));await pause(380);const continuous=await meter();await snap('grant-scroll-continuous','实际连续滚动重新计时。');await pause(800);const stopped=await meter();await snap('grant-scroll-stopped','停止后滑块隐藏且原宽不变。');
  const draftAfterScroll=await Promise.all([design.locator('[data-grant-project=p2]').isChecked(),checkbox(1).isChecked()]);
  check('UI-SCROLL-001 长清单初始／出现／连续／停止、父区隔离与草稿保持',idle.every((v,i)=>v.scrollHeight>v.height&&!v.active&&scrolling[i].active&&scrolling[i].top>v.top&&!scrolling[i].parentActive&&scrolling[i].parentTop===v.parentTop&&continuous[i].active&&!stopped[i].active&&stopped[i].width===v.width)&&draftAfterScroll.every((v,i)=>v===draftBeforeScroll[i]),{idle,scrolling,continuous,stopped,draftBeforeScroll,draftAfterScroll});
  await select('#update-scene','success');await size({width:390,height:844},'light');await open('index');
  await Promise.all([click(design,'#unified-start'),updateButton('更新知识库').evaluate(e=>e.click())]);
  await text(app,'.kp-task-panel','实体关系已共同发布');await text(design,'#unified-update-status','更新完成');
  const parents=[[design,'.workspace-detail'],[app,'.kw-tool-scroll']];
  const parentState=()=>Promise.all(parents.map(([p,s])=>p.locator(s).evaluate(e=>({top:e.scrollTop,width:e.clientWidth,max:e.scrollHeight-e.clientHeight,active:e.classList.contains('scrollbar-active')}))));
  await Promise.all(parents.map(([p,s])=>p.locator(s).evaluate(e=>{e.scrollTop=0;})));await pause(810);
  await Promise.all(parents.map(async([p,s])=>{const b=await p.locator(s).boundingBox();await p.mouse.move(b.x+b.width-16,b.y+70);}));
  const parentIdle=await parentState();await snap('update-scroll-idle','窄屏更新主区已有滚动溢出，静止悬停不唤醒。');
  await Promise.all(parents.map(([p])=>p.mouse.wheel(0,18)));await pause(85);const parentActive=await parentState();await snap('update-scroll-active','窄屏更新主区实际滚动显示。');
  await Promise.all(parents.map(([p])=>p.mouse.wheel(0,18)));await pause(370);const parentContinuous=await parentState();await pause(800);const parentStopped=await parentState();await snap('update-scroll-stopped','窄屏更新主区停止滚动隐藏，内容宽度不变。');
  check('UI-SCROLL-001 窄屏更新主区动态行为',parentIdle.every((v,i)=>v.max>18&&!v.active&&parentActive[i].active&&parentActive[i].top>v.top&&parentContinuous[i].active&&!parentStopped[i].active&&parentStopped[i].width===v.width),{parentIdle,parentActive,parentContinuous,parentStopped});
  check('设计与软件零页面错误',errors.length===0,errors);
  }
}catch(e){check('执行异常',false,String(e.stack||e));console.error(e);}
finally {
  const paths=['docs/UI/knowledge-inline-markdown/review-cr111.js','docs/UI/knowledge-inline-markdown/review-cr111.css','docs/UI/knowledge-inline-markdown/workbench.css','src/modules/knowledge/Reader.tsx','src/modules/knowledge/KnowledgeIndexStatus.tsx','src/modules/knowledge/KnowledgeHome.tsx','src/modules/knowledge/knowledge-cr111-update-grant.css'];
  writeFileSync(statusOnly?'docs/Test/cr111-update-badge.json':'docs/Test/cr111-update-visual.json',JSON.stringify({at:new Date().toISOString(),hostSha256:sha(exe),designVersion:'UI-CR111-v2（v4 保留场景）',sourceHashes:Object.fromEntries(paths.map(path=>[path,sha(path)])),scrollRule:sha('docs/UI/文档/UI-CR049-滚动条按需显示.md'),designBrowser:designBrowser?.version(),softwareBrowser:appBrowser?.version(),checks,pairs,errors,base},null,2));
  await designBrowser?.close();await appBrowser?.close();proc.kill();server.closeAllConnections();await new Promise(done=>server.close(done));
}
if(checks.some(x=>!x.ok))process.exitCode=1;

