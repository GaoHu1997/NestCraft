// BUG-052 only: installed CLI -> deterministic loopback upstream, no Tauri/user data.
// inspect runs help only; run requires explicit coordinator-ready argument.
import assert from 'node:assert/strict';
import {spawn} from 'node:child_process';
import {createServer} from 'node:http';
import {mkdtempSync,mkdirSync,writeFileSync,readFileSync,existsSync} from 'node:fs';
import {join,resolve} from 'node:path';
import {tmpdir} from 'node:os';
import {createHash} from 'node:crypto';
const root=resolve(import.meta.dirname,'..');
const mode=process.argv[2]??'inspect';
const useMcp=process.argv.includes('--fixed-mcp');
assert(['inspect','run'].includes(mode));
if(mode==='run')assert(process.argv.includes('--coordinator-ready'),'Wait for coordinator ready');
const targets=process.argv.filter(a=>['codex','claude','grok'].includes(a));
const selected=targets.length?targets:['codex','claude','grok'];
const evidence=resolve(root,'docs/Test/bug052-cli-'+mode+'-'+new Date().toISOString().replace(/[:.]/g,'-'));
mkdirSync(evidence,{recursive:true});
const base=mkdtempSync(join(tmpdir(),'bug052-cli-'));
const nodeDir='D:/devlop/node-v24.8.0';
const entries={codex:[join(nodeDir,'node_modules/@openai/codex/node_modules/@openai/codex-win32-x64/vendor/x86_64-pc-windows-msvc/bin/codex.exe'),[]],claude:[join(nodeDir,'node_modules/@anthropic-ai/claude-code/bin/claude.exe'),[]],grok:[join(nodeDir,'node.exe'),[join(nodeDir,'node_modules/@xai-official/grok/bin/grok')]]};
const records=[];
function save(name,value){writeFileSync(join(evidence,name),typeof value==='string'?value:JSON.stringify(value,null,2));}
function homeFor(name){const h=join(base,name);for(const d of ['home','work','temp','roaming','local','codex','claude','grok','xdg'])mkdirSync(join(h,d),{recursive:true});writeFileSync(join(h,'work','fixture.txt'),'BUG052_SYNTHETIC_READ_ONLY_7\n');return h;}
const proxyRequests=[];
const deny=createServer((req,res)=>{proxyRequests.push({method:req.method,url:req.url});res.writeHead(502);res.end('BUG052 non-local upstream denied');});
deny.on('connect',(req,s)=>{proxyRequests.push({method:'CONNECT',url:req.url});s.end('HTTP/1.1 502 Blocked\r\n\r\n');});
await new Promise(r=>deny.listen(0,'127.0.0.1',r));
const blocked=`http://127.0.0.1:${deny.address().port}`;
function envFor(h){
 const env={};for(const key of ['SystemRoot','WINDIR','COMSPEC','PATHEXT','PROCESSOR_ARCHITECTURE','NUMBER_OF_PROCESSORS'])if(process.env[key])env[key]=process.env[key];
 const home=join(h,'home');Object.assign(env,{PATH:`${nodeDir};${process.env.SystemRoot}/System32;${process.env.SystemRoot}/System32/WindowsPowerShell/v1.0`,HOME:home,USERPROFILE:home,HOMEDRIVE:home.slice(0,2),HOMEPATH:home.slice(2),APPDATA:join(h,'roaming'),LOCALAPPDATA:join(h,'local'),TEMP:join(h,'temp'),TMP:join(h,'temp'),XDG_CONFIG_HOME:join(h,'xdg'),CODEX_HOME:join(h,'codex'),CLAUDE_CONFIG_DIR:join(h,'claude'),GROK_HOME:join(h,'grok'),HTTP_PROXY:blocked,HTTPS_PROXY:blocked,ALL_PROXY:blocked,http_proxy:blocked,https_proxy:blocked,all_proxy:blocked,NO_PROXY:'127.0.0.1,localhost',no_proxy:'127.0.0.1,localhost',CLAUDE_CODE_DISABLE_NONESSENTIAL_TRAFFIC:'1',DISABLE_AUTOUPDATER:'1',DISABLE_TELEMETRY:'1',DISABLE_ERROR_REPORTING:'1',GROK_NO_AUTO_UPDATE:'1',GROK_MANAGED_BY_NPM:'1',CI:'1',BUG052_FIXTURE_KEY:'fixture-not-a-credential'});
 for(const vendor of ['CLAUDE','CURSOR','CODEX'])for(const resource of ['SKILLS','RULES','AGENTS','MCPS','HOOKS','SESSIONS'])env[`GROK_${vendor}_${resource}_ENABLED`]='false';
 return env;
}
async function run(name,args,h,env,input='',limit=25000,onLine){
 const [exe,prefix]=entries[name];assert(existsSync(exe));let stdout='',stderr='',pending='';let timedOut=false;
 const started=Date.now(),child=spawn(exe,[...prefix,...args],{cwd:join(h,'work'),env,stdio:['pipe','pipe','pipe'],windowsHide:true});
 child.stdout.on('data',b=>{stdout+=b;pending+=b;while(pending.includes('\n')){const n=pending.indexOf('\n');const line=pending.slice(0,n);pending=pending.slice(n+1);if(onLine)onLine(line,child);}});child.stderr.on('data',b=>stderr+=b);
 const timer=setTimeout(()=>{timedOut=true;if(child.pid)spawn(join(process.env.SystemRoot,'System32/taskkill.exe'),['/PID',String(child.pid),'/T','/F'],{windowsHide:true,stdio:'ignore'});child.kill();},limit);
 if(input!==null)child.stdin.end(input);else if(name==='grok')child.stdin.write(JSON.stringify({jsonrpc:'2.0',id:1,method:'initialize',params:{protocolVersion:1,clientCapabilities:{},clientInfo:{name:'BUG052-local-probe',version:'1'}}})+'\n');
 const result=await new Promise(r=>{child.on('close',(code,signal)=>r({code,signal}));child.on('error',e=>r({code:-1,error:String(e)}));});clearTimeout(timer);
 return {...result,stdout,stderr,timedOut,durationMs:Date.now()-started,args:[...prefix,...args],pid:child.pid};
}
function sendResponses(res,body,id,items){
 res.writeHead(200,{'content-type':'text/event-stream'});let sequence_number=0;const send=e=>res.write(`data: ${JSON.stringify({...e,sequence_number:sequence_number++})}\n\n`);
 const response={id:`resp_bug052_${id}`,object:'response',status:'in_progress',model:body.model,output:[]};send({type:'response.created',response});
 for(const [output_index,item] of items.entries()){
  send({type:'response.output_item.added',output_index,item:{...item,status:'in_progress',...(item.type==='message'?{content:[]}:{arguments:''})}});
  if(item.type==='message'){const part=item.content[0];send({type:'response.content_part.added',item_id:item.id,output_index,content_index:0,part:{...part,text:''}});send({type:'response.output_text.delta',item_id:item.id,output_index,content_index:0,delta:part.text});send({type:'response.output_text.done',item_id:item.id,output_index,content_index:0,text:part.text});send({type:'response.content_part.done',item_id:item.id,output_index,content_index:0,part});}
  else{send({type:'response.function_call_arguments.delta',item_id:item.id,output_index,delta:item.arguments});send({type:'response.function_call_arguments.done',item_id:item.id,output_index,arguments:item.arguments});}
  send({type:'response.output_item.done',output_index,item});
 }
 send({type:'response.completed',response:{...response,status:'completed',output:items,usage:{input_tokens:20,output_tokens:5,total_tokens:25}}});res.end();
}
function responseText(id,text,phase){return {id:`msg_bug052_${id}`,type:'message',role:'assistant',phase,status:'completed',content:[{type:'output_text',text,annotations:[]}]};}
function readTool(tools,h,name){
 const flat=tools.flatMap(t=>t.type==='namespace'?(t.tools??[]).map(f=>({...f,namespace:t.name})): [t.function?{...t.function}:t]);
 const tool=name==='codex'&&useMcp?flat.find(t=>t.name==='read_fixture'||t.name?.endsWith('__read_fixture')):flat.find(t=>['Read','read_file','read','readFile'].includes(t.name))??(name==='codex'?flat.find(t=>['exec_command','shell_command','shell'].includes(t.name)):null);
 assert(tool,`No known safe read tool: ${flat.map(t=>t.name)}`);const schema=tool.parameters??tool.input_schema??{},props=schema.properties??{};
 const file=join(h,'work','fixture.txt'),args={};
 if(['exec_command','shell_command','shell'].includes(tool.name)){
  const command=`Get-Content -LiteralPath '${file.replaceAll("'","''")}'`;
  if(props.cmd?.type==='string')args.cmd=command;else if(props.command?.type==='string')args.command=command;else if(props.command?.type==='array')args.command=['powershell.exe','-NoProfile','-NonInteractive','-Command',command];else throw Error('Unknown shell schema');
  if(props.shell)args.shell='powershell.exe';if(props.login)args.login=false;if(props.yield_time_ms)args.yield_time_ms=1000;if(props.max_output_tokens)args.max_output_tokens=1000;
 }else if(tool.name==='read_fixture'||tool.name?.endsWith('__read_fixture')){
  assert(Object.keys(props).length===0,'Fixed MCP must have no path arguments');
 }else{
  const key=['file_path','path','filePath','target_file'].find(k=>props[k]);assert(key,'Unknown read path schema');args[key]=file;
 }
 for(const key of schema.required??[]){if(key in args)continue;if(key==='offset')args[key]=0;else if(key==='limit')args[key]=10;else if(key==='start_line')args[key]=1;else if(key==='end_line')args[key]=2;else throw Error(`Unknown required read field ${key}`);}
 return {tool,args};
}
async function sample(name,h,env){
 let step=0,toolReceipt=false;const requests=[],errors=[];
 const server=createServer(async(req,res)=>{try{
  assert(req.headers.host?.startsWith('127.0.0.1:'));let raw='';for await(const chunk of req){raw+=chunk;assert(raw.length<2_000_000,'Request bound');}
  let body;try{body=JSON.parse(raw||'{}')}catch{throw Error('Non-JSON upstream request')}
  requests.push({method:req.method,path:req.url,body});save(name+'-requests.json',requests);assert(requests.length<=8,'Maximum upstream request count');
  if(req.method==='GET'){
   assert(name==='grok'&&(req.url.includes('models')||req.url==='/'),'Unexpected non-model GET');res.writeHead(200,{'content-type':'application/json'});res.end(JSON.stringify(req.url==='/'?{status:'BUG052 local only'}:{object:'list',data:[{id:'grok-4.6',object:'model',created:1,owned_by:'xai'}]}));return;
  }
  if(name==='grok'&&req.url.endsWith('/responses')&&body.tools?.length===1&&body.tools[0].name==='session_title')return sendResponses(res,body,'title',[responseText('title','BUG052 synthetic read-only fixture','final_answer')]);
  if(name==='codex'||(name==='grok'&&req.url.endsWith('/responses'))){
   assert(req.url.endsWith('/responses'));if(step++===0){const {tool,args}=readTool(body.tools??[],h,name);return sendResponses(res,body,step,[responseText('before','BUG052_BEFORE_TOOL','commentary'),{id:'fc_bug052_read',type:'function_call',call_id:'call_bug052_read',name:tool.name,...(tool.namespace?{namespace:tool.namespace}:{}),arguments:JSON.stringify(args),status:'completed'}]);}
   assert(step===2,'Only one tool round');toolReceipt=(body.input??[]).some(v=>v.type==='function_call_output'&&JSON.stringify(v).includes('BUG052_SYNTHETIC_READ_ONLY_7'));assert(toolReceipt,'Read output absent');return sendResponses(res,body,step,[responseText('final','BUG052_AFTER_TOOL_FINAL_7','final_answer')]);
  }
  if(name==='claude'){
   assert(req.url.includes('/messages'));res.writeHead(200,{'content-type':'text/event-stream'});const send=v=>res.write(`event: ${v.type}\ndata: ${JSON.stringify(v)}\n\n`);
   const id=`msg_bug052_claude_${++step}`;assert(step<=2,'Only one tool round');send({type:'message_start',message:{id,type:'message',role:'assistant',model:body.model,content:[],usage:{input_tokens:20,output_tokens:0},stop_reason:null,stop_sequence:null}});
   const text=(index,text)=>{send({type:'content_block_start',index,content_block:{type:'text',text:''}});send({type:'content_block_delta',index,delta:{type:'text_delta',text}});send({type:'content_block_stop',index});};
   if(step===1){const {tool,args}=readTool(body.tools??[],h,name);text(0,'BUG052_BEFORE_TOOL');send({type:'content_block_start',index:1,content_block:{type:'tool_use',id:'call_bug052_read',name:tool.name,input:{}}});send({type:'content_block_delta',index:1,delta:{type:'input_json_delta',partial_json:JSON.stringify(args)}});send({type:'content_block_stop',index:1});}
   else{toolReceipt=(body.messages??[]).some(v=>v.role==='user'&&JSON.stringify(v).includes('BUG052_SYNTHETIC_READ_ONLY_7'));assert(toolReceipt,'Read output absent');text(0,'BUG052_AFTER_TOOL_FINAL_7');}
   send({type:'message_delta',delta:{stop_reason:step===1?'tool_use':'end_turn',stop_sequence:null},usage:{output_tokens:5}});send({type:'message_stop'});res.end();return;
  }
  assert(name==='grok'&&req.url.includes('/chat/completions'));
  const toolMessages=(body.messages??[]).filter(m=>m.role==='tool');toolReceipt=toolMessages.some(m=>JSON.stringify(m).includes('BUG052_SYNTHETIC_READ_ONLY_7'));
  const current=++step;assert(current<=2,'Only one tool round');let deltas;
  if(current===1){const {tool,args}=readTool(body.tools??[],h,name);deltas=[{role:'assistant',content:'BUG052_BEFORE_TOOL'},{tool_calls:[{index:0,id:'call_bug052_read',type:'function',function:{name:tool.name,arguments:JSON.stringify(args)}}]}];}
  else{assert(toolReceipt,'Read output absent');deltas=[{role:'assistant',content:'BUG052_AFTER_TOOL_FINAL_7'}];}
  if(body.stream===false){res.writeHead(200,{'content-type':'application/json'});res.end(JSON.stringify({id:'bug052',object:'chat.completion',model:body.model,choices:[{index:0,message:Object.assign({},...deltas),finish_reason:current===1?'tool_calls':'stop'}],usage:{prompt_tokens:20,completion_tokens:5,total_tokens:25}}));return;}
  res.writeHead(200,{'content-type':'text/event-stream'});for(const delta of deltas)res.write(`data: ${JSON.stringify({id:'bug052',object:'chat.completion.chunk',created:1,model:body.model,choices:[{index:0,delta,finish_reason:null}]})}\n\n`);
  res.end(`data: ${JSON.stringify({id:'bug052',object:'chat.completion.chunk',created:1,model:body.model,choices:[{index:0,delta:{},finish_reason:current===1?'tool_calls':'stop'}],usage:{prompt_tokens:20,completion_tokens:5,total_tokens:25}})}\n\ndata: [DONE]\n\n`);
 }catch(e){errors.push(String(e));if(!res.headersSent)res.writeHead(400,{'content-type':'application/json'});res.end(JSON.stringify({error:{message:String(e)}}));}});
 await new Promise(r=>server.listen(0,'127.0.0.1',r));const url=`http://127.0.0.1:${server.address().port}`;let args,onLine,input='BUG052 synthetic read-only fixture. Read fixture.txt once and report 7.\n';const rpc=[];let session,terminal;
 if(name==='codex'){
  args=['exec','--json','--skip-git-repo-check','--ignore-user-config','--ignore-rules','--ephemeral','--sandbox','read-only'];
  for(const c of ['approval_policy="never"','model="gpt-5.3-codex"','model_provider="bug052"','project_doc_max_bytes=0','features.remote_models=false','features.responses_websockets=false','features.responses_websockets_v2=false','features.plugins=false','features.apps=false','features.multi_agent=false','model_providers.bug052.name="BUG052 loopback"',`model_providers.bug052.base_url="${url}/v1"`,'model_providers.bug052.env_key="BUG052_FIXTURE_KEY"','model_providers.bug052.wire_api="responses"','model_providers.bug052.request_max_retries=0','model_providers.bug052.stream_max_retries=0'])args.push('-c',c);
  if(useMcp){for(const c of [`mcp_servers.bug052.command=${JSON.stringify(join(nodeDir,'node.exe'))}`,`mcp_servers.bug052.args=${JSON.stringify([join(root,'scripts/bug052-cli-mcp.mjs'),join(h,'work','fixture.txt')])}`,'mcp_servers.bug052.required=true','mcp_servers.bug052.enabled_tools=["read_fixture"]','mcp_servers.bug052.startup_timeout_sec=15','mcp_servers.bug052.tool_timeout_sec=10'])args.push('-c',c);}
  args.push('--','-');
 }else if(name==='claude'){
  const settings=join(h,'claude','settings.json');writeFileSync(settings,JSON.stringify({env:{ANTHROPIC_BASE_URL:url,ANTHROPIC_API_KEY:'fixture-not-a-credential',ANTHROPIC_MODEL:'claude-sonnet-4-6'}}));Object.assign(env,{ANTHROPIC_BASE_URL:url,ANTHROPIC_API_KEY:'fixture-not-a-credential',ANTHROPIC_MODEL:'claude-sonnet-4-6'});
  args=['-p','--bare','--settings',settings,'--setting-sources','','--tools','Read','--allowedTools','Read','--permission-mode','dontAsk','--strict-mcp-config','--mcp-config','{"mcpServers":{}}','--disable-slash-commands','--no-session-persistence','--model','claude-sonnet-4-6','--output-format','stream-json','--verbose','--include-partial-messages'];
 }else{
  Object.assign(env,{GROK_XAI_API_BASE_URL:url+'/v1',XAI_API_KEY:'fixture-not-a-credential'});writeFileSync(join(h,'grok','config.toml'),'model = "grok-4.6"\n');
  args=['--disable-web-search','--no-memory','--no-subagents','--tools','read_file','--permission-mode','dontAsk','--allow','read_file','agent','--no-leader','--model','grok-4.6','stdio'];input=null;
  onLine=(line,child)=>{try{const v=JSON.parse(line);const send=(id,method,params)=>{const msg={jsonrpc:'2.0',id,method,params};rpc.push(msg);child.stdin.write(JSON.stringify(msg)+'\n');};
   if(v.id===1&&v.result){send(2,'session/new',{cwd:join(h,'work'),mcpServers:[]});}
   else if(v.id===2&&v.result){session=v.result.sessionId;assert(session);const options=v.result.configOptions??[];const option=options.find(o=>o.category==='model'||o.id==='model');if(option)send(3,'session/set_config_option',{sessionId:session,configId:option.id,value:'grok-4.6'});else send(3,'session/set_model',{sessionId:session,modelId:'grok-4.6'});}
   else if(v.id===3){assert(!v.error,JSON.stringify(v));send(4,'session/prompt',{sessionId:session,prompt:[{type:'text',text:'BUG052 synthetic read-only fixture. Read fixture.txt once and report 7.'}]});}
   else if(v.id===4&&!v.method){terminal=v;child.stdin.end();}
   else if(v.method&&v.id!==undefined){const params=v.params??{},tool=params.toolCall??{},input=tool.rawInput??{};const path=input.file_path??input.path??input.filePath??input.target_file;const permitted=v.method==='session/request_permission'&&path===join(h,'work','fixture.txt');const option=(params.options??[]).find(o=>o.kind===(permitted?'allow_once':'reject_once'));child.stdin.write(JSON.stringify({jsonrpc:'2.0',id:v.id,result:{outcome:option?{outcome:'selected',optionId:option.optionId}:{outcome:'cancelled'}}})+'\n');}
  }catch(e){errors.push(String(e));child.stdin.end();}};
  env.BUG052_UNUSED='';
 }
 let result;try{
  result=await run(name,args,h,env,input,95000,onLine);
 }finally{server.closeAllConnections();await new Promise(r=>server.close(r));}
 save(name+'-stdout.jsonl',result.stdout);save(name+'-stderr.log',result.stderr);save(name+'-rpc-sent.json',rpc);
 const frames=result.stdout.split('\n').flatMap(line=>{try{return [JSON.parse(line)]}catch{return[]}});
 const sequence=result.stdout.includes('BUG052_BEFORE_TOOL')&&result.stdout.includes('BUG052_AFTER_TOOL_FINAL_7');
 const complete=name==='grok'?Boolean(terminal?.result):name==='codex'?frames.some(f=>f.type==='turn.completed'):frames.some(f=>f.type==='result'&&f.subtype==='success');
 return {...result,stdout:undefined,stderr:undefined,url,requestCount:requests.length,toolReceipt,sequence,complete,errors,passed:result.code===0&&!result.timedOut&&toolReceipt&&sequence&&complete&&!errors.length};
}
try {
 for(const name of selected){
  const h=homeFor(name),env=envFor(h);
  const pkg=join(nodeDir,'node_modules',name==='codex'?'@openai/codex':name==='claude'?'@anthropic-ai/claude-code':'@xai-official/grok','package.json');
  const metadata={target:name,packageVersion:JSON.parse(readFileSync(pkg,'utf8')).version,entry:entries[name],isolatedRoot:h};
  if(mode==='inspect'){
   const help=await run(name,['--help'],h,env);save(name+'-help.stdout.log',help.stdout);save(name+'-help.stderr.log',help.stderr);
   metadata.help={...help,stdout:undefined,stderr:undefined};
   if(name==='codex'){const sub=await run(name,['exec','--help'],h,env);save(name+'-exec-help.stdout.log',sub.stdout);save(name+'-exec-help.stderr.log',sub.stderr);metadata.execHelp={...sub,stdout:undefined,stderr:undefined};}
  }else metadata.sample=await sample(name,h,env);
  records.push(metadata);save('result.json',{mode,evidence,base,records,proxyRequests,scope:'Installed CLI only; fresh allowlisted environment, synthetic file, loopback upstream. No Tauri, browser, real provider/session/credential.'});
 }
}finally{deny.closeAllConnections();await new Promise(r=>deny.close(r));}
console.log(JSON.stringify({mode,evidence,records,proxyRequests}));
if(mode==='run'&&records.some(row=>!row.sample?.passed))process.exitCode=1;
