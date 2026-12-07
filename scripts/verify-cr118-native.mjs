// CR-118 真Tauri IPC／持久化／平台调用；上游仅合成loopback，不使用真实用户配置或密钥。
import {spawn,execFileSync} from 'node:child_process';
import {createServer} from 'node:http';
import {mkdirSync,mkdtempSync,copyFileSync,writeFileSync,readFileSync} from 'node:fs';
import {join,resolve,relative,isAbsolute} from 'node:path';
import {tmpdir} from 'node:os';
import {createHash} from 'node:crypto';
const input=resolve(process.argv[2]||'src-tauri/target/debug/agent-workbench.exe');
const base=mkdtempSync(join(tmpdir(),'nestcraft-cr118-native-'));for(const d of ['roaming','local','temp','data'])mkdirSync(join(base,d));
const exe=join(base,'agent-workbench.exe');copyFileSync(input,exe);
const out=resolve('docs/Test/cr118-native');mkdirSync(out,{recursive:true});
const pause=ms=>new Promise(r=>setTimeout(r,ms));
const checks=[],errors=[],upstreamCalls=[],captures=[];const check=(name,ok,detail)=>{checks.push({name,ok:!!ok,detail});console.log(ok?'PASS':'FAIL',name);if(!ok)throw Error(name+': '+JSON.stringify(detail));};
const bind=s=>new Promise((r,j)=>{s.once('error',j);s.listen(0,'127.0.0.1',()=>r(s.address().port));});
let responseMode='ok';
const upstream=createServer(async(req,res)=>{
 let raw='';for await(const chunk of req)raw+=chunk;let body;try{body=JSON.parse(raw)}catch{res.writeHead(400);res.end();return;}
 upstreamCalls.push({path:req.url,body,auth:req.headers.authorization?'bearer':req.headers['x-api-key']?'x-api-key':'missing'});
 if(body.model.endsWith('-first')){res.writeHead(429,{'Content-Type':'application/json'});res.end('{"error":{"message":"fixture-upstream-secret"}}');return;}
 if(responseMode==='fail'){res.writeHead(503,{'Content-Type':'application/json'});res.end('{"error":{"message":"fixture-upstream-secret"}}');return;}
 const anthropic=req.url.includes('/messages');
 res.writeHead(200,{'Content-Type':'text/event-stream','Cache-Control':'no-cache'});
 const send=v=>res.write(`data: ${JSON.stringify(v)}\n\n`);
 if(anthropic){
  res.write('event: message_start\n');send({type:'message_start',message:{id:'msg_fixture',type:'message',role:'assistant',model:body.model,content:[],stop_reason:null,stop_sequence:null,usage:{input_tokens:30,output_tokens:0}}});
  res.write('event: content_block_start\n');send({type:'content_block_start',index:0,content_block:{type:'text',text:''}});
  res.write('event: content_block_delta\n');send({type:'content_block_delta',index:0,delta:{type:'text_delta',text:'路由验证完成'}});
  await pause(80);res.write('event: content_block_stop\n');send({type:'content_block_stop',index:0});
  res.write('event: message_delta\n');send({type:'message_delta',delta:{stop_reason:'end_turn',stop_sequence:null},usage:{output_tokens:8}});
  res.write('event: message_stop\n');send({type:'message_stop'});
 }else if(req.url.includes('/responses')){
  const response={id:'resp_fixture',object:'response',created_at:Math.floor(Date.now()/1000),status:'in_progress',model:body.model,output:[]};
  send({type:'response.created',response});send({type:'response.output_item.added',output_index:0,item:{id:'msg_fixture',type:'message',role:'assistant',status:'in_progress',content:[]}});
  send({type:'response.content_part.added',item_id:'msg_fixture',output_index:0,content_index:0,part:{type:'output_text',text:'',annotations:[]}});
  send({type:'response.output_text.delta',item_id:'msg_fixture',output_index:0,content_index:0,delta:'路由验证完成'});await pause(80);
  const part={type:'output_text',text:'路由验证完成',annotations:[]};const item={id:'msg_fixture',type:'message',role:'assistant',status:'completed',content:[part]};
  send({type:'response.output_text.done',item_id:'msg_fixture',output_index:0,content_index:0,text:'路由验证完成'});send({type:'response.content_part.done',item_id:'msg_fixture',output_index:0,content_index:0,part});send({type:'response.output_item.done',output_index:0,item});
  send({type:'response.completed',response:{...response,status:'completed',output:[item],usage:{input_tokens:30,output_tokens:8,total_tokens:38}}});
 }else{
  send({id:'chat_fixture',object:'chat.completion.chunk',created:1,model:body.model,choices:[{index:0,delta:{role:'assistant',content:'路由验证完成'},finish_reason:null}]});await pause(80);
  send({id:'chat_fixture',object:'chat.completion.chunk',created:1,model:body.model,choices:[{index:0,delta:{},finish_reason:'stop'}]});
  send({choices:[],usage:{prompt_tokens:30,completion_tokens:8,total_tokens:38}});res.write('data: [DONE]\n\n');
 }
 res.end();
});
const upstreamPort=await bind(upstream);const chooser=createServer();const cdpPort=await bind(chooser);await new Promise(r=>chooser.close(r));
const env={...process.env,APPDATA:join(base,'roaming'),LOCALAPPDATA:join(base,'local'),TEMP:join(base,'temp'),TMP:join(base,'temp'),TAURI_SMOKE:'1',SMOKE_KEEP_DB:'1',NESTCRAFT_EMBED_MODEL:join(base,'not-installed'),ORT_DYLIB_PATH:join(base,'not-installed-dll'),WEBVIEW2_USER_DATA_FOLDER:join(base,'webview2'),WEBVIEW2_ADDITIONAL_BROWSER_ARGUMENTS:`--remote-debugging-port=${cdpPort} --remote-allow-origins=*`};
for(const key of Object.keys(env))if(/^(OPENAI_|ANTHROPIC_|CLAUDE_CODE_USE_|CODEX_|XAI_|GROK_XAI_|SMOKE_AUTORUN)/.test(key))delete env[key];
let child,ws,seq=0,launch=0;const pending=new Map(),processLogs=[];
function stop(){ws?.close();if(child?.pid){try{execFileSync('taskkill.exe',['/PID',String(child.pid),'/T','/F'],{stdio:'ignore',windowsHide:true});}catch{}}}
async function start(){
 const runEnv={...env,WEBVIEW2_USER_DATA_FOLDER:join(base,'webview2-'+(++launch))};
 child=spawn(exe,[],{cwd:base,env:runEnv,windowsHide:true,stdio:['ignore','pipe','pipe']});child.stderr.on('data',d=>processLogs.push(d.toString()));let page;
 for(let n=0;n<200&&!page;n++){try{page=(await(await fetch(`http://127.0.0.1:${cdpPort}/json/list`)).json()).find(p=>p.type==='page')}catch{}if(!page)await pause(250);}
 if(!page)throw Error('隔离WebView未启动，进程退出='+child.exitCode);
 ws=new WebSocket(page.webSocketDebuggerUrl);await new Promise((r,j)=>{ws.addEventListener('open',r,{once:true});ws.addEventListener('error',j,{once:true});});
 ws.addEventListener('message',({data})=>{const m=JSON.parse(data);if(m.id){pending.get(m.id)?.(m);pending.delete(m.id);}else if(m.method==='Runtime.exceptionThrown')errors.push(m.params.exceptionDetails.exception?.description||m.params.exceptionDetails.text);});
 await cdp('Runtime.enable');await wait(`window.__TAURI_INTERNALS__?.invoke&&document.querySelector('.nav-item')`);
}
const cdp=(method,params={})=>new Promise((r,j)=>{const id=++seq;const timer=setTimeout(()=>{pending.delete(id);j(Error('CDP timeout '+method))},120000);pending.set(id,m=>{clearTimeout(timer);m.error?j(Error(m.error.message)):r(m.result)});ws.send(JSON.stringify({id,method,params}));});
const js=async expression=>{const r=await cdp('Runtime.evaluate',{expression,returnByValue:true,awaitPromise:true});if(r.exceptionDetails)throw Error(r.exceptionDetails.exception?.description||r.exceptionDetails.text);return r.result.value;};
const wait=async e=>{for(let n=0;n<200;n++){if(await js(`Boolean(${e})`).catch(()=>false))return;await pause(100);}throw Error('等待失败 '+e)};
const invoke=(cmd,args={})=>js(`window.__TAURI_INTERNALS__.invoke(${JSON.stringify(cmd)},${JSON.stringify(args)})`);
const shot=async name=>{const path=join(out,name+'.png');writeFileSync(path,Buffer.from((await cdp('Page.captureScreenshot',{format:'png'})).data,'base64'));captures.push(path)};
const send=async(sid,content,limit=60000)=>{
 await js(`(()=>{window.__cr118events=[];window.__cr118done=false;window.__cr118error=null;const id=window.__TAURI_INTERNALS__.transformCallback(raw=>{if(raw.message)window.__cr118events.push(raw.message);});window.__TAURI_INTERNALS__.invoke('chat_send',{payload:{sessionId:${JSON.stringify(sid)},content:${JSON.stringify(content)},refs:[],attachments:[],permissionId:'default'},channel:'__CHANNEL__:'+id}).then(()=>window.__cr118done=true,e=>{window.__cr118error=String(e);window.__cr118done=true;});})()`);
 const start=Date.now();while(Date.now()-start<limit){if(await js(`window.__cr118done&&(window.__cr118error||window.__cr118events.some(e=>e.type==='done'||e.type==='error'))`))return js(`({error:window.__cr118error||window.__cr118events.find(e=>e.type==='error')?.message,events:window.__cr118events})`);await pause(150);}
 await invoke('chat_abort',{sessionId:sid});throw Error('隔离模型发送超时 '+sid);
};
const routeId=()=>`route-${crypto.randomUUID()}`;
try{
 await start();const root=await invoke('app_data_dir');const rel=relative(base,root);check('真实Tauri数据根在隔离目录内',!!rel&&!rel.startsWith('..')&&!isAbsolute(rel),root);
 await invoke('set_setting',{key:'aiTools.enabled',value:'0'});
 await invoke('set_setting',{key:'memory.extract.enabled',value:'0'});
 // 首屏异步发现会更新技能／知识库元数据；先完成初始化再冻结上下文范围。
 await invoke('skill_list');await invoke('kb_list');await pause(1500);
 const ids={};
 for(const protocol of ['openai','anthropic']){
  const models=['first','second'].map(suffix=>({id:null,modelId:`fixture-${protocol}-${suffix}`,displayName:`${protocol} ${suffix}`,text:true,vision:false,imageGen:false,efforts:{},defaultEffort:null,contextWindow:1000000,maxTokens:64000}));
  const id=await invoke('provider_save',{draft:{id:null,name:`本地合成 ${protocol}`,protocol,apiMode:protocol==='openai'?'Chat':'Anthropic',disabled:false,headersJson:null,keys:[{id:null,alias:'不可执行占位',secret:'fixture-only-not-real',enabled:true,protocol:'',models:[]}],endpoints:[{id:null,protocol,baseUrl:`http://127.0.0.1:${upstreamPort}/v1`,enabled:true}],models}});
  ids[protocol]=id;const group={id:routeId(),name:`隔离路由 ${protocol}`,enabled:true,strategy:'order',members:models.map(m=>({providerId:id,modelId:m.modelId}))};
  const cfg=await invoke('model_routing_save',{routeGroup:group});check(`${protocol}真实IPC保存`,cfg.groups.some(g=>g.id===group.id));
  const candidates=await invoke('model_candidates');check(`${protocol}虚拟候选与模型身份`,candidates.some(m=>m.providerId==='__route_groups__'&&m.modelId===group.id+'::'+protocol));
  const session=await invoke('chat_session_create',{runner:'platform',providerId:'__route_groups__',modelId:group.id+'::'+protocol});
  const offset=upstreamCalls.length;const first=await send(session.id,'首轮完整上下文合成标记');check(`${protocol}平台完整IPC发送成功`,!first.error,first);
  const messages=await invoke('chat_messages',{sessionId:session.id});check(`${protocol}助手结果真实落库`,messages.some(m=>m.role==='assistant'&&m.content.includes('路由验证完成')));
  const attempts=upstreamCalls.slice(offset);check(`${protocol}429后跨成员且协议正确`,attempts.length===2&&attempts[0].body.model.endsWith('-first')&&attempts[1].body.model.endsWith('-second')&&attempts.every(c=>c.path===(protocol==='openai'?'/v1/chat/completions':'/v1/messages')),attempts.map(c=>({path:c.path,model:c.body.model})));
  const a=structuredClone(attempts[0].body),b=structuredClone(attempts[1].body);delete a.model;delete b.model;check(`${protocol}故障切换保持完整请求`,JSON.stringify(a)===JSON.stringify(b));
  const second=await send(session.id,'第二轮合成标记');check(`${protocol}多轮续聊成功`,!second.error,second.error);
  check(`${protocol}后续请求仍带前轮输入与助手结果`,JSON.stringify(upstreamCalls.at(-1).body).includes('首轮完整上下文合成标记')&&JSON.stringify(upstreamCalls.at(-1).body).includes('路由验证完成'));
  group.enabled=false;await invoke('model_routing_save',{routeGroup:group});const count=upstreamCalls.length;const disabled=await send(session.id,'停用后禁止调用');check(`${protocol}停用旧会话明确失败且没有上游调用`,!!disabled.error&&upstreamCalls.length===count,disabled.error);
  group.enabled=true;await invoke('model_routing_save',{routeGroup:group});
 }
 const speeds=await invoke('model_routing_speeds');check('真实成功流形成token流速样本',speeds.length>=2&&speeds.every(s=>s.tokensPerSecond>0),speeds);
 // 新建表单使用正式组件和IPC，非mock。
 await js(`document.querySelector('[aria-label="设置与账户"]').click()`);await wait(`document.querySelector('.set-modal')`);await js(`[...document.querySelectorAll('.set-nav-btn')].find(e=>e.textContent.includes('模型路由')).click()`);await wait(`document.querySelector('.routing-card')`);await shot('01-native-routes');
 const before=await invoke('model_routing_list');stop();await pause(1200);await start();const after=await invoke('model_routing_list');check('真实桌面重启回读路由配置',JSON.stringify(before)===JSON.stringify(after));
 // CLI检测仅本机版本，不发真实供应商请求；后续走隔离会话profile与占位密钥。
 const sdk=await invoke('sdk_detect_one',{sdkId:'claude',force:true});
 if(sdk.installState==='installed'){
  const group=after.groups.find(g=>g.name.includes('anthropic'));const session=await invoke('chat_session_create',{runner:'cli',cliId:'claude',providerId:'__route_groups__',modelId:group.id+'::anthropic'});
  const offset=upstreamCalls.length;const reply=await send(session.id,'请回复合成路由验证结果，不调用工具。',90000);check('实际Claude CLI经派发网关返回',!reply.error,reply.error||reply.events.filter(e=>e.type==='error'));
  const msgs=await invoke('chat_messages',{sessionId:session.id});check('实际Claude CLI响应落库且本地上游被调用',msgs.some(m=>m.role==='assistant'&&m.content.includes('路由验证完成'))&&upstreamCalls.length>offset,msgs.map(m=>({role:m.role,content:m.content.slice(0,200)})));
  const before=await invoke('chat_session_get',{id:session.id});const secondOffset=upstreamCalls.length;
  const again=await send(session.id,'继续，保留上一轮上下文。',90000);check('实际Claude CLI原生续聊成功',!again.error,again.error);
  const afterCli=await invoke('chat_session_get',{id:session.id});check('实际Claude CLI路由后线程身份保持',!!before.binding?.refFingerprint&&before.binding.refFingerprint===afterCli.binding?.refFingerprint,{before:before.binding,after:afterCli.binding});
  check('实际Claude CLI续聊请求包含前轮正文',upstreamCalls.length>secondOffset&&JSON.stringify(upstreamCalls.at(-1).body.messages).includes('路由验证完成'));
 }else check('本机Claude CLI可用',false,sdk);
 const codex=await invoke('sdk_detect_one',{sdkId:'codex',force:true});
 if(codex.installState==='installed'){
  const models=['first','second'].map(suffix=>({id:null,modelId:`fixture-responses-${suffix}`,displayName:`Responses ${suffix}`,text:true,vision:false,imageGen:false,efforts:{low:'low',medium:'medium',high:'high',xhigh:'xhigh'},defaultEffort:'medium',contextWindow:1000000,maxTokens:64000}));
  const providerId=await invoke('provider_save',{draft:{id:null,name:'本地合成 Responses',protocol:'openai',apiMode:'Responses',disabled:false,headersJson:null,keys:[{id:null,secret:'fixture-only-not-real',enabled:true,protocol:'Responses',models:[]}],endpoints:[{id:null,protocol:'openai',baseUrl:`http://127.0.0.1:${upstreamPort}/v1`,enabled:true}],models}});
  const group={id:routeId(),name:'隔离路由 Responses',enabled:true,strategy:'order',members:models.map(m=>({providerId,modelId:m.modelId}))};await invoke('model_routing_save',{routeGroup:group});
  const session=await invoke('chat_session_create',{runner:'cli',cliId:'codex',providerId:'__route_groups__',modelId:group.id+'::openai',effort:'medium'});const offset=upstreamCalls.length;
  const reply=await send(session.id,'请回复合成路由验证结果，不调用工具。',90000);check('实际Codex CLI经Responses路由返回',!reply.error,reply.error||reply.events.filter(e=>e.type==='error'));
  const msgs=await invoke('chat_messages',{sessionId:session.id});check('实际Codex响应落库且接口保持Responses',msgs.some(m=>m.role==='assistant'&&m.content.includes('路由验证完成'))&&upstreamCalls.slice(offset).some(c=>c.path==='/v1/responses'));
 }else check('本机Codex CLI可用',false,codex);
}catch(e){errors.push(String(e.stack||e));console.error(e);}finally{
 stop();upstream.closeAllConnections();await new Promise(r=>upstream.close(r));
 writeFileSync(join(out,'results.json'),JSON.stringify({date:new Date().toISOString(),base,exeSha256:createHash('sha256').update(readFileSync(input)).digest('hex'),checks,errors,captures,upstreamCalls,processLogs},null,2));
 if(errors.length||checks.some(c=>!c.ok))process.exitCode=1;
}
