// 真实Codex CLI与本地合成上游；本脚本的时间窗口仅用于验证夹具，不传入产品CLI生命周期。
import {spawn} from 'node:child_process';
import {createServer} from 'node:http';
import {mkdtempSync,mkdirSync,writeFileSync} from 'node:fs';
import {join,resolve} from 'node:path';
import {tmpdir} from 'node:os';
const base=mkdtempSync(resolve('docs/tmp/nestcraft-collab-fixture-'));
for(const d of ['codex','work','appdata','local'])mkdirSync(join(base,d));
const out=resolve('docs/Test/bug034-codex');mkdirSync(out,{recursive:true});
const requests=[],errors=[];
const agentText='合成子线程选择数字 7。';
function sendResponse(res,body,id,items){
 res.writeHead(200,{'content-type':'text/event-stream'});
 let seq=0;const send=(event)=>res.write(`data: ${JSON.stringify({...event,sequence_number:seq++})}\n\n`);
 const response={id:`resp_${id}`,object:'response',status:'in_progress',model:body.model,output:[]};
 send({type:'response.created',response});
 items.forEach((item,i)=>{
  const output_index=i;
  if(item.type==='function_call'){
   send({type:'response.output_item.added',output_index,item:{...item,arguments:'',status:'in_progress'}});
   send({type:'response.function_call_arguments.delta',item_id:item.id,output_index,delta:item.arguments});
   send({type:'response.function_call_arguments.done',item_id:item.id,output_index,arguments:item.arguments});
  } else {
   const [part]=item.content;
   send({type:'response.output_item.added',output_index,item:{...item,content:[],status:'in_progress'}});
   send({type:'response.content_part.added',item_id:item.id,output_index,content_index:0,part:{...part,text:''}});
   send({type:'response.output_text.delta',item_id:item.id,output_index,content_index:0,delta:part.text});
   send({type:'response.output_text.done',item_id:item.id,output_index,content_index:0,text:part.text});
   send({type:'response.content_part.done',item_id:item.id,output_index,content_index:0,part});
  }
  send({type:'response.output_item.done',output_index,item});
 });
 send({type:'response.completed',response:{...response,status:'completed',output:items,usage:{input_tokens:15,output_tokens:5,total_tokens:20}}});res.end();
}
const output=(id,text)=>({id:`msg_${id}`,type:'message',role:'assistant',status:'completed',content:[{type:'output_text',text,annotations:[]}]});
const call=(id,name,namespace,args)=>({type:'function_call',id:`fc_${id}`,name,namespace,call_id:`call_${id}`,arguments:JSON.stringify(args),status:'completed'});
let parentStep=0;
const server=createServer(async(req,res)=>{
 try{
  console.log('LOCAL',req.method,req.url);let raw='';for await(const c of req)raw+=c;
  const body=JSON.parse(raw),id=requests.length+1;
  const tools=body.tools??[],input=body.input??[];
  const flat=tools.flatMap(tool=>tool.type==='namespace'?(tool.tools??[]).map(t=>({name:t.name,namespace:tool.name})): [{name:tool.name}]);
  const user=input.filter(x=>x.type==='message'&&x.role==='user').map(x=>JSON.stringify(x.content)).join(' ');
  requests.push({id,child:user.includes('CHILD_FIXTURE'),names:flat.map(t=>t.name)});
  if(user.includes('CHILD_FIXTURE'))return sendResponse(res,body,id,[output(id,agentText)]);
  const tool=(...names)=>flat.find(x=>names.includes(x.name));
  if(parentStep===0){
   parentStep++; const t=tool('spawn_agent');if(!t)throw Error('spawn_agent 未启用');
   return sendResponse(res,body,id,[0,1,2].map(i=>call(`spawn_${i}`,t.name,t.namespace,{message:`CHILD_FIXTURE ${i}: choose a number`,fork_context:false})));
  }
  if(parentStep===1){
   parentStep++;const t=tool('wait_agent','wait'); if(!t)throw Error('wait_agent 未启用');
   const targets=input.filter(x=>x.type==='function_call_output'&&x.call_id.startsWith('call_spawn_')).flatMap(result=>{try{return [JSON.parse(result.output).agent_id]}catch{return[]}}).filter(Boolean);
   if(targets.length!==3)throw Error(`少于三个成功代理，实际 ${targets.length}`);
   return sendResponse(res,body,id,[call('wait',t.name,t.namespace,{targets,timeout_ms:30000})]);
  }
  return sendResponse(res,body,id,[output(id,'已总结三项合成派发。')]);
 }catch(e){errors.push(String(e));res.writeHead(400,{'content-type':'application/json'});res.end(JSON.stringify({error:{message:String(e)}}));}
});
await new Promise(r=>server.listen(0,'127.0.0.1',r));const port=server.address().port;
const childEnv={...process.env,CODEX_HOME:join(base,'codex'),APPDATA:join(base,'appdata'),LOCALAPPDATA:join(base,'local'),BUG034_FIXTURE_KEY:'fixture-not-a-credential'};
for(const key of Object.keys(childEnv))if(/^(OPENAI_|ANTHROPIC_|CLAUDE_|XAI_|GROK_|AGENT_WORKBENCH_PROVIDER|HTTP_PROXY|HTTPS_PROXY|ALL_PROXY)/i.test(key))delete childEnv[key];
const codex='D:/devlop/node-v24.8.0/node_modules/@openai/codex/node_modules/@openai/codex-win32-x64/vendor/x86_64-pc-windows-msvc/bin/codex.exe';
const args=['exec','--json','--skip-git-repo-check','--ignore-user-config','--sandbox','danger-full-access','-c','approval_policy="never"','-c','model="gpt-5.3-codex"','-c','model_reasoning_effort="medium"','-c','model_provider="fixture"','-c','features.remote_models=false','-c','features.responses_websockets=false','-c','features.responses_websockets_v2=false','-c','project_doc_max_bytes=0','-c','features.plugins=false','-c','features.apps=false','-c','features.multi_agent=true','-c','features.multi_agent_v2=false','-c','model_providers.fixture.name="local fixture"','-c',`model_providers.fixture.base_url="http://127.0.0.1:${port}/v1"`,'-c','model_providers.fixture.env_key="BUG034_FIXTURE_KEY"','-c','model_providers.fixture.wire_api="responses"','-c','model_providers.fixture.request_max_retries=0','-c','model_providers.fixture.stream_max_retries=0','-'];
const cli=spawn(codex,args,{cwd:join(base,'work'),env:childEnv,stdio:['pipe','pipe','pipe'],windowsHide:true});let stdout='',stderr='';cli.stdout.on('data',d=>stdout+=d);cli.stderr.on('data',d=>stderr+=d);cli.stdin.end('PARENT_FIXTURE: dispatch children and summarize.\n');
const timer=setTimeout(()=>{errors.push('合成协议探针超出测试窗口');cli.kill()},180000);
const exit=await new Promise(r=>{cli.on('close',r);cli.on('error',e=>{errors.push(String(e));r(-1)})});clearTimeout(timer);server.closeAllConnections();server.close();
const frames=stdout.split('\n').flatMap(l=>{try{return [JSON.parse(l)]}catch{return[]}}),collab=frames.filter(v=>v.item?.type==='collab_tool_call');
writeFileSync(join(out,'frames.jsonl'),frames.map(v=>JSON.stringify(v)).join('\n')+'\n');
writeFileSync(join(out,'stderr.log'),stderr);writeFileSync(join(out,'result.json'),JSON.stringify({exit,errors,requests,collab},null,2));console.log(JSON.stringify({exit,errors,requests:requests.length,collab:collab.map(e=>[e.type,e.item.id,e.item.tool,e.item.status,e.item.receiver_thread_ids.length])}));
if(exit!==0||errors.length||collab.filter(e=>e.type==='item.completed'&&e.item.tool==='spawn_agent'&&e.item.status==='completed').length!==3)process.exitCode=1;
