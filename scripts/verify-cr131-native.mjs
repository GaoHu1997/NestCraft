// node scripts/verify-cr131-native.mjs <候选 NestCraft.exe> <真实 codex.exe> [隔离应用标识] [claude.exe grok.exe]
// 隔离 Tauri + 真实父/子 Codex + Claude/Grok 协议进程夹具 + 本地确定性 Responses。
import assert from 'node:assert/strict';
import { spawn, execFileSync } from 'node:child_process';
import { createServer } from 'node:http';
import { copyFileSync, existsSync, lstatSync, readdirSync, mkdirSync, mkdtempSync, writeFileSync, realpathSync, readFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { tmpdir, homedir } from 'node:os';
import { DatabaseSync } from 'node:sqlite';
import { setTimeout as pause } from 'node:timers/promises';

assert.equal(process.platform, 'win32');
const [binary, cli] = process.argv.slice(2, 4).map(path => realpathSync(resolve(path)));
assert(binary && cli, '请提供候选应用与真实 Codex 路径');
const [claudeCli, grokCli] = process.argv.slice(5, 7).map(path => realpathSync(resolve(path)));
assert(Boolean(claudeCli) === Boolean(grokCli), '使用真实三 CLI 时需同时提供 Claude Code 和 Grok');
const roaming = execFileSync('powershell.exe', ['-NoProfile', '-NonInteractive', '-Command', "[Environment]::GetFolderPath('ApplicationData')"], {encoding:'utf8',windowsHide:true}).trim();
assert.equal(realpathSync(roaming), realpathSync(join(homedir(),'AppData','Roaming')));
const identifier = process.argv[4] ?? 'com.agentworkbench.app';
assert(/^[a-z0-9.-]+$/.test(identifier));
if (identifier !== 'com.agentworkbench.app') {
  assert(identifier === 'com.nestcraft.cr131isolation' && readFileSync(binary).includes(identifier), '候选程序必须以指定隔离标识构建');
}
const legacy = join(roaming, identifier);
function hasFiles(path) {
  if (!existsSync(path)) return false;
  const stat=lstatSync(path);
  return stat.isSymbolicLink() || !stat.isDirectory() || readdirSync(path).some(name => hasFiles(join(path,name)));
}
if (existsSync(legacy)) {
  assert(!lstatSync(legacy).isSymbolicLink());
  const migrate = /^(skills|avatar|examples|editor-operations|kb-recycle|kb-index|smoke|secrets\.json|server-secrets\.json|git-credentials|office-demo|generated-images|workbench(?:-smoke)?\.db(?:-wal|-shm)?|.*-profiles)$/;
  assert(!readdirSync(legacy).some(name => migrate.test(name) && hasFiles(join(legacy,name))), '旧应用目录有可迁移内容，停止以保护用户数据');
}

const evidence = resolve(claudeCli ? 'docs/Test/cr131-native-three-cli' : 'docs/Test/cr131-native'); mkdirSync(evidence,{recursive:true});
const base = mkdtempSync(join(tmpdir(),'nestcraft-cr131-'));
const exe = join(base,'NestCraft.exe'); copyFileSync(binary,exe);
writeFileSync(join(base,'portable.marker'),'portable');
for (const dir of ['work','roaming','local','temp','home']) mkdirSync(join(base,dir));
mkdirSync(join(base,'data','semantic-model'),{recursive:true});
writeFileSync(join(base,'data','semantic-model','.disabled'),'fixture');
const fixture = join(base,'cli-protocol-fixture.exe');
execFileSync('rustc',['--edition=2021',resolve('src-tauri/tests/fixtures/cr115_cli.rs'),'-o',fixture],{windowsHide:true,stdio:'pipe'});
const cliPaths = {codex:cli,claude:fixture,grok:fixture};
if (claudeCli) {
  const wrapperSource=join(base,'isolated_child.rs');
  const wrapper=join(base,'isolated_child.exe');
  writeFileSync(wrapperSource,`use std::{env,fs,process::{self,Command}};
fn main() {
    let exe = env::current_exe().unwrap();
    let real = fs::read_to_string(exe.with_extension("path")).unwrap();
    let home = exe.parent().unwrap().join("home");
    let home_text = home.to_string_lossy();
    let code = Command::new(real.trim()).args(env::args_os().skip(1))
        .env("USERPROFILE", &home).env("HOMEDRIVE", &home_text[..2]).env("HOMEPATH", &home_text[2..])
        .status().unwrap().code().unwrap_or(1);
    process::exit(code);
}`);
  execFileSync('rustc',['--edition=2021',wrapperSource,'-o',wrapper],{windowsHide:true,stdio:'pipe'});
  for (const [name, path] of Object.entries({claude:claudeCli,grok:grokCli})) {
    cliPaths[name]=join(base,`isolated-${name}.exe`);
    copyFileSync(wrapper,cliPaths[name]);
    writeFileSync(join(base,`isolated-${name}.path`),path);
  }
}
const results=[], requests=[], frames=[];
let app, ws, db, failure, step=0, phase='dispatch', waitCount=0;
const argsFor = cli => ({cli,taskName:`核对 ${cli} 合成结果`,task:cli === 'codex' || claudeCli ? `CR131_CHILD_FIXTURE_${cli}：只返回 7。` : `label=CR131_${cli}\ndelay=80`});
function output(id,text) { return {type:'message',id:`msg_${id}`,role:'assistant',status:'completed',content:[{type:'output_text',text,annotations:[]}]}; }
function call(id,tool,args) { return {type:'function_call',id:`fc_${id}`,name:tool.name,namespace:tool.namespace,call_id:id,arguments:JSON.stringify(args),status:'completed'}; }
function sendResponse(res,body,items) {
  res.writeHead(200,{'content-type':'text/event-stream'});
  let sequence_number=0;
  const send=value=>res.write(`data: ${JSON.stringify({...value,sequence_number:sequence_number++})}\n\n`);
  const response={id:`resp_${phase}_${step}_${requests.length}`,object:'response',status:'in_progress',model:body.model,output:[]};
  send({type:'response.created',response});
  items.forEach((item,output_index)=>{
    send({type:'response.output_item.added',output_index,item:{...item,status:'in_progress',...(item.type==='message'?{content:[]}:{arguments:''})}});
    if(item.type==='message') {
      const part=item.content[0];
      send({type:'response.content_part.added',item_id:item.id,output_index,content_index:0,part:{...part,text:''}});
      send({type:'response.output_text.delta',item_id:item.id,output_index,content_index:0,delta:part.text});
      send({type:'response.output_text.done',item_id:item.id,output_index,content_index:0,text:part.text});
      send({type:'response.content_part.done',item_id:item.id,output_index,content_index:0,part});
    } else {
      send({type:'response.function_call_arguments.delta',item_id:item.id,output_index,delta:item.arguments});
      send({type:'response.function_call_arguments.done',item_id:item.id,output_index,arguments:item.arguments});
    }
    send({type:'response.output_item.done',output_index,item});
  });
  send({type:'response.completed',response:{...response,status:'completed',output:items,usage:{input_tokens:30,output_tokens:8,total_tokens:38}}});
  res.end();
}
function resultValue(body,id) {
  const row=body.input.find(row=>row.type==='function_call_output' && row.call_id===id);
  assert(row,`缺工具回执 ${id}`);
  const raw=typeof row.output==='string'?row.output:row.output.map(part=>part.text??'').join('\n');
  let value;
  for (const text of [raw, ...raw.split('\n').map(line => line.replace(/^Output:\s*/, '').trim())]) {
    try { const parsed=JSON.parse(text); if (parsed && typeof parsed === 'object') { value=parsed; break; } } catch {}
  }
  assert(value, `无法找到结构化工具回执 ${id}: ${raw.slice(0, 1200)}`);
  if(value.structuredContent) return value.structuredContent;
  if(Array.isArray(value.content)) {
    const text=value.content.filter(part=>part.type==='text').map(part=>part.text).join('\n');
    try {return JSON.parse(text)} catch {return {isError:value.isError,text}}
  }
  return value;
}
const server = createServer(async(req,res)=>{
  try {
    let raw=''; for await(const chunk of req) raw+=chunk;
    const body=JSON.parse(raw);
    if (req.url.includes('/messages')) {
      assert(claudeCli && raw.includes('CR131_CHILD_FIXTURE_claude'));
      requests.push({phase,child:true,protocol:'anthropic'});
      res.writeHead(200,{'content-type':'text/event-stream'});
      const event = value => res.write(`event: ${value.type}\ndata: ${JSON.stringify(value)}\n\n`);
      event({type:'message_start',message:{id:'msg_cr131_claude',type:'message',role:'assistant',model:body.model,content:[],usage:{input_tokens:30,output_tokens:0},stop_reason:null,stop_sequence:null}});
      event({type:'content_block_start',index:0,content_block:{type:'text',text:''}});
      event({type:'content_block_delta',index:0,delta:{type:'text_delta',text:'7'}});
      event({type:'content_block_stop',index:0});
      event({type:'message_delta',delta:{stop_reason:'end_turn',stop_sequence:null},usage:{output_tokens:1}});
      event({type:'message_stop'});res.end();return;
    }
    if (req.url.includes('/chat/completions')) {
      assert(grokCli);
      requests.push({phase,child:true,protocol:'chat',task:raw.includes('CR131_CHILD_FIXTURE_grok')});
      res.writeHead(200,{'content-type':'text/event-stream'});
      const chunk = {id:'cr131-grok',object:'chat.completion.chunk',created:1,model:body.model,choices:[{index:0,delta:{role:'assistant',content:'7'},finish_reason:'stop'}],usage:{prompt_tokens:30,completion_tokens:1,total_tokens:31}};
      res.end(`data: ${JSON.stringify(chunk)}\n\ndata: [DONE]\n\n`);return;
    }
    const users=body.input.filter(row=>row.role==='user');
    const user=JSON.stringify(users.at(-1)?.content??[]);
    const tools=(body.tools??[]).flatMap(tool=>tool.type==='namespace'?tool.tools.map(row=>({...row,namespace:tool.name})):[tool]);
    const names=tools.map(tool=>[tool.namespace,tool.name].filter(Boolean).join('.'));
    const child=user.includes('CR131_CHILD_FIXTURE');
    requests.push({phase,child,toolNames:names});
    if(child) {
      assert(!names.some(name=>name.includes('nestcraft_dispatch')), '子 CLI 不继承本轮派发权限');
      return sendResponse(res,body,[output(`child_${requests.length}`,'7')]);
    }
    if(phase==='inventory') {
      assert(user.includes('<nestcraft_tool_inventory>') && user.includes('includeTools'));
      assert(!names.some(name=>name.includes('nestcraft_dispatch')));
      return sendResponse(res,body,[output('inventory','当前会话已收到显式工具查询。')]);
    }
    assert(!user.includes('在 NestCraft 中回答'), '普通任务不得携带工具盘点指南');
    if(phase==='ordinary') {
      assert(!names.some(name=>name.includes('nestcraft_dispatch')), '续接普通任务不得沿用上一轮派发权限');
      return sendResponse(res,body,[output(`ordinary_${requests.length}`,'普通任务完成。')]);
    }
    assert(!tools.some(tool=>tool.name==='spawn_agent'), '明确跨 CLI 轮禁用原生同 CLI 派发');
    const dispatch=tools.find(tool=>(tool.namespace??tool.name).includes('nestcraft_dispatch') && tool.name.endsWith('dispatch_cli'));
    const wait=tools.find(tool=>(tool.namespace??tool.name).includes('nestcraft_dispatch') && tool.name.endsWith('wait_cli'));
    assert(dispatch && wait,'本轮应发现宿主派发入口');
    if(phase==='missing') {
      if(step++===0) return sendResponse(res,body,[call('missing_claude',dispatch,argsFor('claude'))]);
      const failed=resultValue(body,'missing_claude');
      assert.equal(failed.requestedCli,'claude'); assert.equal(failed.actualCli,null);
      assert.equal(failed.status,'launch_failed');
      return sendResponse(res,body,[output('missing_final','Claude Code 未能启动。')]);
    }
    if(step===0) {step++; return sendResponse(res,body,[call('launch_codex',dispatch,argsFor('codex'))]);}
    if(step===1) {step++; const first=resultValue(body,'launch_codex');assert(first.agentId,JSON.stringify(first));return sendResponse(res,body,[call('duplicate_codex',dispatch,argsFor('codex'))]);}
    if(step===2) {step++;assert.equal(resultValue(body,'duplicate_codex').agentId,resultValue(body,'launch_codex').agentId);return sendResponse(res,body,[call('launch_claude',dispatch,argsFor('claude'))]);}
    if(step===3) {step++;return sendResponse(res,body,[call('launch_grok',dispatch,argsFor('grok'))]);}
    if(step===4) {step++;return sendResponse(res,body,[call(`wait_${waitCount++}`,wait,{timeoutMs:30000})]);}
    const rows=resultValue(body,`wait_${waitCount-1}`).agents;
    if(rows.some(row=>!['completed','failed','stopped','launch_failed'].includes(row.status))) {
      assert(waitCount<6,'等待子进程终态超出测试窗口');
      return sendResponse(res,body,[call(`wait_${waitCount++}`,wait,{timeoutMs:30000})]);
    }
    for(const name of ['codex','claude','grok']) {
      const row=rows.find(row=>row.requestedCli===name); assert(row);
      assert.equal(row.actualCli,name,JSON.stringify(row)); assert.equal(row.processStarted,true);assert.equal(row.status,'completed',JSON.stringify(row));
    }
    assert.equal(rows.find(row=>row.requestedCli==='codex').output.trim(),'7');
    if (claudeCli) {
      assert(requests.some(request=>request.protocol==='anthropic'));
      assert(requests.some(request=>request.protocol==='chat'&&request.task));
      for (const row of rows) assert.equal(row.output.trim(),'7');
    }
    results.push({check:claudeCli?'真实三个 CLI 均连接本地上游并返回，重复请求复用身份':'真实父/子Codex与两种协议子进程均有实际启动证据，重复请求复用相同身份',agents:rows.map(({requestedCli,actualCli,processStarted,status})=>({requestedCli,actualCli,processStarted,status}))});
    return sendResponse(res,body,[output('dispatch_final','三项任务均完成。')]);
  } catch(error) {failure=error;res.writeHead(400);res.end('local fixture failed');}
});
const listen=server=>new Promise(resolve=>server.listen(0,'127.0.0.1',()=>resolve(server.address().port)));
const port=await listen(server),probe=createServer(),debugPort=await listen(probe);await new Promise(resolve=>probe.close(resolve));
const proxy = createServer((_req,res)=>{res.writeHead(502);res.end();});
proxy.on('connect',(_req,socket)=>socket.end('HTTP/1.1 502 Blocked\r\n\r\n'));
const proxyPort=await listen(proxy);
const env={...process.env,APPDATA:join(base,'roaming'),LOCALAPPDATA:join(base,'local'),TEMP:join(base,'temp'),TMP:join(base,'temp'),WEBVIEW2_USER_DATA_FOLDER:join(base,'webview'),WEBVIEW2_ADDITIONAL_BROWSER_ARGUMENTS:`--remote-debugging-port=${debugPort}`};
for(const key of Object.keys(env))if(/^(OPENAI_|CODEX_|ANTHROPIC_|CLAUDE_|GROK_|XAI_|TAURI_SMOKE|HTTP_PROXY|HTTPS_PROXY|ALL_PROXY|NO_PROXY|AGENT_WORKBENCH_)/i.test(key))delete env[key];
Object.assign(env,{HTTP_PROXY:`http://127.0.0.1:${proxyPort}`,HTTPS_PROXY:`http://127.0.0.1:${proxyPort}`,ALL_PROXY:`http://127.0.0.1:${proxyPort}`,NO_PROXY:'127.0.0.1,localhost',CLAUDE_CODE_DISABLE_NONESSENTIAL_TRAFFIC:'1',DISABLE_AUTOUPDATER:'1',GROK_NO_AUTO_UPDATE:'1'});
for(const vendor of ['CLAUDE','CURSOR','CODEX']) for(const resource of ['SKILLS','RULES','AGENTS','MCPS','HOOKS','SESSIONS']) env[`GROK_${vendor}_${resource}_ENABLED`]='false';
async function until(fn,ms=100000) {
  const end=Date.now()+ms;
  while(Date.now()<end) {if(failure)throw failure;const value=await fn();if(value)return value;await pause(200);}
  throw Error('隔离验证超出测试等待窗口');
}
try {
  app=spawn(exe,[],{cwd:base,env,windowsHide:true,stdio:['ignore','ignore','pipe']});
  let diagnostics='';
  app.stderr.on('data',chunk=>{diagnostics=(diagnostics+chunk.toString()).slice(-8000);});
  app.on('close',()=>writeFileSync(join(evidence,'diagnostics.log'),diagnostics));
  const page=await until(async()=>{
    if(app.exitCode!==null)throw Error(`候选应用退出 ${app.exitCode}`);
    try{return (await(await fetch(`http://127.0.0.1:${debugPort}/json/list`)).json()).find(page=>page.type==='page')}catch{return null}
  });
  ws=new WebSocket(page.webSocketDebuggerUrl);await new Promise((resolve,reject)=>{ws.onopen=resolve;ws.onerror=reject});
  let seq=0;const pending=new Map();
  ws.onmessage=event=>{const value=JSON.parse(event.data);pending.get(value.id)?.(value);pending.delete(value.id)};
  async function js(expression) {
    const id=++seq;const answer=new Promise(resolve=>pending.set(id,resolve));
    ws.send(JSON.stringify({id,method:'Runtime.evaluate',params:{expression,returnByValue:true,awaitPromise:true}}));
    const value=await answer;
    if(value.error||value.result.exceptionDetails)throw Error(JSON.stringify(value.error??value.result.exceptionDetails));
    return value.result.result.value;
  }
  await until(()=>js('!!window.__TAURI_INTERNALS__?.invoke'));
  const ipc=(command,args={})=>js(`window.__TAURI_INTERNALS__.invoke(${JSON.stringify(command)},${JSON.stringify(args)})`);
  assert.equal(realpathSync(await ipc('app_data_dir')),realpathSync(join(base,'data')));
  db=new DatabaseSync(join(base,'data','db','workbench.db'));db.exec('PRAGMA busy_timeout=5000');
  const saveCli=db.prepare("INSERT OR REPLACE INTO cli_sdk(id,package,enabled,installState,version,path,updatedAt) VALUES(?,?,1,'installed','fixture',?,1)");
  saveCli.run('codex','@openai/codex',cliPaths.codex);saveCli.run('claude',claudeCli?'@anthropic-ai/claude-code':'fixture-claude',cliPaths.claude);saveCli.run('grok',grokCli?'@xai-official/grok':'fixture-grok',cliPaths.grok);
  await ipc('set_setting',{key:'memory.extract.enabled',value:'0'});
  const model='gpt-5.3-codex';
  const endpoints=[{protocol:'openai',baseUrl:`http://127.0.0.1:${port}/v1`,enabled:true},{protocol:'anthropic',baseUrl:`http://127.0.0.1:${port}/anthropic`,enabled:true}];
  const keys=[{alias:'夹具',secret:'fixture-only',enabled:true,protocol:'',models:[]}];
  const models=[{modelId:model,displayName:'本地测试',text:true,vision:false,imageGen:false,efforts:{medium:'medium'},contextWindow:100000,maxTokens:1000}];
  const provider=await ipc('provider_save',{draft:{name:'CR131 本地上游',protocol:'openai',apiMode:'Responses',disabled:false,keys,endpoints,models}});
  if (grokCli) {
    const chat=await ipc('provider_save',{draft:{name:'CR131 本地 Chat',protocol:'openai',apiMode:'Chat',disabled:false,keys,endpoints,models}});
    const id=`route-cr131-${Date.now()}`;
    await ipc('model_routing_save',{routeGroup:{id,name:'CR131 隔离路由',enabled:true,strategy:'order',members:[{providerId:chat,modelId:model},{providerId:provider,modelId:model}]}});
    await ipc('set_setting',{key:'cli.preferences.grok',value:JSON.stringify({route:{slots:[],fallback:{model:`__route_groups__/${id}::openai`,effort:'off'}}})});
  }
  const project=await ipc('create_project',{name:'CR131 隔离夹具',kind:'code',rootUri:join(base,'work')});
  const createSession=()=>ipc('chat_session_create',{runner:'cli',projectId:project.id,cliId:'codex',providerId:provider,modelId:model,effort:'medium'});
  async function send(session,text) {
    const payload={sessionId:session.id,content:text,refs:[],attachments:[],permissionId:'auto'};
    await js(`(()=>{window.terminal=null;window.cr131Frames=[];const cb=window.__TAURI_INTERNALS__.transformCallback(raw=>{const e=raw.message;if(e){window.cr131Frames.push(e);if(e.type==='done'||e.type==='error')window.terminal=e}});window.__TAURI_INTERNALS__.invoke('chat_send',{payload:${JSON.stringify(payload)},channel:'__CHANNEL__:'+cb}).catch(e=>window.terminal={type:'error',message:String(e)})})()`);
    const terminal=await until(()=>js('window.terminal'),180000);
    const events=await js('window.cr131Frames');frames.push({phase,events});
    assert.equal(terminal.type,'done',JSON.stringify(terminal));
    assert(Number.isFinite(terminal.workDurationMs));
    const rows=await ipc('chat_messages',{sessionId:session.id});
    const user=rows.filter(row=>row.role==='user').at(-1),meta=JSON.parse(user.metaJson??'{}');
    assert.equal(meta.workDurationMs,terminal.workDurationMs);
    return {rows,terminal};
  }
  const session=await createSession();
  const first=await send(session,'派发codex/calude/grok 三个子代理，从 1-10选择一个随机数，然后汇报给我');
  const toolRows=first.rows.filter(row=>row.role==='tool_result').map(row=>{try{return JSON.parse(row.content)}catch{return null}}).filter(row=>row?.source==='nestcraft_dispatch');
  assert.equal(toolRows.length,3);assert.equal(new Set(toolRows.map(row=>row.agentId)).size,3);
  assert(first.rows.some(row=>JSON.parse(row.metaJson??'{}').kind==='subagentSummary' && row.content.includes('NestCraft 执行记录')));
  phase='ordinary';step=0;
  const resumed=await send(session,'现在只回复普通任务完成。');assert.equal(resumed.terminal.nativeResumed,true);
  results.push({check:'首轮结束耗时持久化，续接普通任务撤销派发入口',durationMs:first.terminal.workDurationMs});
  phase='inventory';
  assert.equal((await send(session,'你当前有哪些可用工具？')).terminal.nativeResumed,true);
  phase='ordinary';
  assert.equal((await send(session,'继续上一个普通任务，只说完成。')).terminal.nativeResumed,true);
  results.push({check:'显式询问才附工具核对材料，之后续接普通任务时不沿用'});
  phase='missing';step=0;db.prepare("UPDATE cli_sdk SET enabled=0 WHERE id='claude'").run();
  const missing=await send(await createSession(),'派发codex/claude/grok 三个子代理，执行核对并汇报。');
  const missingRows=missing.rows.filter(row=>row.role==='tool_result').map(row=>{try{return JSON.parse(row.content)}catch{return null}}).filter(row=>row?.source==='nestcraft_dispatch');
  assert.equal(missingRows.find(row=>row.requestedCli==='claude').status,'launch_failed');
  assert.equal(missingRows.find(row=>row.requestedCli==='codex').status,'not_dispatched');
  assert.equal(missingRows.find(row=>row.requestedCli==='grok').status,'not_dispatched');
  assert(missingRows.every(row=>row.actualCli===null));
  results.push({check:'缺配置/停用不替代CLI，未调用目标明确未派发'});
  writeFileSync(join(evidence,'results.json'),JSON.stringify({passed:true,base,binary,cli,claudeCli,grokCli,fixtureSource:claudeCli?null:'src-tauri/tests/fixtures/cr115_cli.rs',results,requests},null,2));
} catch(error) {
  writeFileSync(join(evidence,'results.json'),JSON.stringify({passed:false,base,error:String(error),stack:error.stack,results,requests},null,2));
  throw error;
} finally {
  writeFileSync(join(evidence,'frames.json'),JSON.stringify(frames,null,2));
  db?.close();ws?.close();server.closeAllConnections();server.close();proxy.closeAllConnections();proxy.close();
  if(app?.pid&&app.exitCode===null)try{execFileSync('taskkill.exe',['/PID',String(app.pid),'/T','/F'],{stdio:'ignore',windowsHide:true})}catch{}
}
console.log(JSON.stringify(results));
