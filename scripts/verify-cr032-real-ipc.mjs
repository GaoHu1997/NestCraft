import { createRequire } from 'node:module';
import { spawn } from 'node:child_process';
import { createServer } from 'node:http';
import { mkdirSync, mkdtempSync, copyFileSync, cpSync, writeFileSync, readFileSync, existsSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { tmpdir } from 'node:os';
import { randomUUID, createHash } from 'node:crypto';

const { chromium } = createRequire(import.meta.url)(process.env.PLAYWRIGHT_MODULE ?? 'playwright');

const out = resolve('docs/Test/cr032-repair/real-ipc');
mkdirSync(out,{recursive:true});
const statePath = join(out,'state.json');
const pause = ms => new Promise(done=>setTimeout(done,ms));
const command = process.argv[2] ?? 'start';

async function connect(port) {
  for(let retry=0;retry<90;retry++) {
    try { const browser = await chromium.connectOverCDP(`http://127.0.0.1:${port}`); const page = browser.contexts().flatMap(context=>context.pages()).find(page=>/1420|tauri|localhost/.test(page.url())); if(page) { await page.waitForFunction(()=>!!window.__TAURI_INTERNALS__?.invoke,null,{timeout:15000}); return {browser,page,invoke:(name,args={})=>page.evaluate(({name,args})=>window.__TAURI_INTERNALS__.invoke(name,args),{name,args})}; } await browser.close(); } catch {}
    await pause(500);
  }
  throw new Error('隔离 WebView2 未就绪');
}

if(command==='start') {
  const modelKey=process.env.CR032_MODEL_KEY;
  if(!modelKey) throw new Error('请通过 CR032_MODEL_KEY 提供本次已授权的模型密钥');
  const root=mkdtempSync(join(tmpdir(),'nestcraft-cr032-repair-'));
  for(const name of ['data','roaming','local','temp','tiny/src']) mkdirSync(join(root,name),{recursive:true});
  const tiny='pub fn add(a: i32, b: i32) -> i32 { a + b }\npub fn divide(a: i32, b: i32) -> Result<i32, String> {\n    if b == 0 { return Err("division by zero".into()); }\n    Ok(a / b)\n}\n';
  writeFileSync(join(root,'tiny/src/lib.rs'),tiny);
  const executable=process.env.CR032_EXE ?? join(process.env.CARGO_TARGET_DIR ?? 'src-tauri/target','debug','agent-workbench.exe');
  if(!existsSync(executable)) throw new Error('先构建含修复代码的真实宿主');
  const exeSha256=createHash('sha256').update(readFileSync(executable)).digest('hex');
  copyFileSync(executable,join(root,'NestCraft.exe'));
  const server=createServer(); await new Promise(done=>server.listen(0,'127.0.0.1',done)); const port=server.address().port; await new Promise(done=>server.close(done));
  const child=spawn(join(root,'NestCraft.exe'),[],{cwd:root,detached:true,windowsHide:true,stdio:'ignore',env:{...process.env,TAURI_SMOKE:'1',SMOKE_KEEP_DB:'1',SMOKE_AUTORUN:'0',APPDATA:join(root,'roaming'),LOCALAPPDATA:join(root,'local'),TEMP:join(root,'temp'),TMP:join(root,'temp'),WEBVIEW2_USER_DATA_FOLDER:join(root,'webview2'),WEBVIEW2_ADDITIONAL_BROWSER_ARGUMENTS:`--remote-debugging-port=${port} --remote-allow-origins=*`}}); child.unref();
  if(existsSync(statePath)) copyFileSync(statePath,join(out,`state-${Date.now()}.json`));
  writeFileSync(statePath,JSON.stringify({root,port,pid:child.pid,exeSha256},null,2));
  const {browser,invoke}=await connect(port);
  try {
    const providerId=await invoke('provider_save',{draft:{name:'CR032 修复真实复测',protocol:'openai',apiMode:'Chat',disabled:false,headersJson:null,keys:[{alias:'用户授权本地服务',secret:modelKey,enabled:true,protocol:'',models:['group/glm-5.3-flash'],scopeSource:'manual'}],endpoints:[{protocol:'openai',baseUrl:'http://127.0.0.1:3425',enabled:true},{protocol:'anthropic',baseUrl:'http://127.0.0.1:3425',enabled:true}],models:[{modelId:'group/glm-5.3-flash',displayName:'GLM 5.3 Flash',text:true,vision:false,imageGen:false,efforts:{},defaultEffort:null,contextWindow:1000000,maxTokens:131072}]}});
    const provider=(await invoke('provider_list')).find(provider=>provider.id===providerId);
    const model=(await invoke('model_candidates')).find(model=>model.providerId===providerId&&model.modelId==='group/glm-5.3-flash');
    const project=await invoke('create_project',{name:`CR032 修复最小复测 ${Date.now()}`,kind:'code',rootUri:join(root,'tiny'),description:'独立空库、真实模型、5行源码，不含文档或基线',tags:['CR032','修复复测']});
    const selection={providerId,modelRowId:model.modelRowId,modelId:model.modelId,protocol:'openai',endpointId:provider.endpoints.find(endpoint=>endpoint.protocol==='openai').id,effort:null};
    const state={root,port,pid:child.pid,exeSha256,sourceFixture:process.env.CR032_SOURCE_FIXTURE??null,providerId,endpoints:Object.fromEntries(provider.endpoints.map(endpoint=>[endpoint.protocol,endpoint.id])),selection,projects:{tiny:project}};
    writeFileSync(statePath,JSON.stringify(state,null,2));
    console.log(JSON.stringify({root,port,pid:child.pid,projectId:project.id,model:model.modelId},null,2));
  } finally { await browser.close(); }
} else {
  const state=JSON.parse(readFileSync(statePath,'utf8'));
  const {browser,invoke}=await connect(state.port);
  try {
    const tag=process.argv[3]??'tiny';
    if(command==='run') {
      const protocol=process.argv[4]??'openai';
      if(tag==='full'&&!state.projects.full) {
        const fixture=process.env.CR032_SOURCE_FIXTURE??state.sourceFixture;
        if(!fixture||!existsSync(fixture)) throw new Error('通过 CR032_SOURCE_FIXTURE 指定已封存的纯源码输入');
        cpSync(fixture,join(state.root,'code-only'),{recursive:true});
        state.projects.full=await invoke('create_project',{name:`CR032 修复完整源码复测 ${Date.now()}`,kind:'code',rootUri:join(state.root,'code-only'),description:'复制前轮同一810文件纯源码输入，不读 docs 或基线',tags:['CR032','完整项目']});
      }
      const variants={
        'variant-business':'pub fn add(a: i32, b: i32) -> i32 { a + b }\npub fn divide(a: i32, b: i32) -> Result<i32, String> {\n    if b <= 0 { return Err("divisor must be positive".into()); }\n    Ok(a / b)\n}\n',
        'variant-refactor':'fn sum(left: i32, right: i32) -> i32 { left + right }\npub fn add(a: i32, b: i32) -> i32 { sum(a, b) }\npub fn divide(a: i32, b: i32) -> Result<i32, String> {\n    if b == 0 { return Err("division by zero".into()); }\n    Ok(a / b)\n}\n',
        'variant-deletion':'pub fn divide(a: i32, b: i32) -> Result<i32, String> {\n    if b == 0 { return Err("division by zero".into()); }\n    Ok(a / b)\n}\n',
      };
      if(variants[tag]&&!state.projects[tag]) {
        const root=join(state.root,tag);
        mkdirSync(join(root,'src'),{recursive:true});
        writeFileSync(join(root,'src/lib.rs'),variants[tag]);
        state.projects[tag]=await invoke('create_project',{name:`CR032 独立源码往返 ${tag} ${Date.now()}`,kind:'code',rootUri:root,description:'生成端只收到该版本源码；不继承原候选、映射或原文',tags:['CR032','往返']});
      }
      const project=state.projects[tag]; if(!project)throw new Error(`项目不存在 ${tag}`);
      const previous=state.runs?.[`${tag}-${protocol}`];
      if(previous) {
        const current=await invoke('reverse_analysis_process',{projectId:previous.projectId,runId:previous.runId});
        if(['queued','analyzing','validating'].includes(current.run.state)) throw new Error('同一复测仍在运行，先查询该运行结果');
      }
      const selection={...state.selection,protocol,endpointId:state.endpoints[protocol]};
      const preview=await invoke('reverse_analysis_preview',{projectId:project.id,selection,draftId:null,expectedProposalRevision:0});
      const requestId=randomUUID();
      const run=await invoke('reverse_analysis_start',{projectId:project.id,selection,expectedConfigHash:preview.target.configHash,expectedPlanHash:preview.planHash,requestId,draftId:null,expectedProposalRevision:0,sendConfirmed:true});
      state.runs??={};state.runs[`${tag}-${protocol}`]={projectId:project.id,runId:run.id,requestId,startedAt:Date.now()};
      state.runHistory??=[];state.runHistory.push({tag,protocol,...state.runs[`${tag}-${protocol}`]});
      writeFileSync(statePath,JSON.stringify(state,null,2));
      writeFileSync(join(out,`${tag}-${protocol}-preview.json`),JSON.stringify(preview,null,2));
      writeFileSync(join(out,`${run.id}-preview.json`),JSON.stringify(preview,null,2));
      console.log(JSON.stringify({tag,protocol,budget:preview.target.budget,run},null,2));
    } else if(command==='status'||command==='plan') {
      const protocol=process.argv[4]??'openai';
      const run=state.runs[`${tag}-${protocol}`];if(!run)throw new Error('先运行 run');
      const runProcess=await invoke('reverse_analysis_process',{projectId:run.projectId,runId:run.runId});
      writeFileSync(join(out,`${tag}-${protocol}-process.json`),JSON.stringify(runProcess,null,2));
      writeFileSync(join(out,`${run.runId}-process.json`),JSON.stringify(runProcess,null,2));
      if(runProcess.run.draftId) {
        const revision=await invoke('reverse_review_get',{projectId:run.projectId,draftId:runProcess.run.draftId,revision:runProcess.run.resultRevision});
        writeFileSync(join(out,`${tag}-${protocol}-proposal.json`),JSON.stringify(revision,null,2));
        writeFileSync(join(out,`${run.runId}-proposal.json`),JSON.stringify(revision,null,2));
        if(command==='plan') {
          const plan=await invoke('reverse_accept_prepare',{projectId:run.projectId,draftId:revision.draftId,revision:revision.revision,proposalHash:revision.proposalHash,manifestHash:revision.proposal.manifestHash,selection:revision.proposal.nodes.map(node=>node.localId),requestId:randomUUID()});
          writeFileSync(join(out,`${revision.draftId}-review-plan.json`),JSON.stringify(plan,null,2));
          console.log(JSON.stringify({planHash:plan.planHash,targets:plan.targets.map(target=>({kind:target.kind,path:target.relativePath,bytes:Buffer.byteLength(target.content)}))},null,2));
        }
      }
      console.log(JSON.stringify({run:runProcess.run,requests:runProcess.attempts.filter(attempt=>attempt.phase==='started').length,reads:runProcess.reads.length,lastEvent:runProcess.events.at(-1)},null,2));
    }
  } finally { await browser.close(); }
}
