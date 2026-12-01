// CLI 0.172.0 → 便携版真实 workbench MCP → 本地合成 Responses 服务续写。
// 临时数据根、隔离 CLI HOME、不可执行占位密钥；没有真实模型调用。
import {spawn} from 'node:child_process';import {createServer} from 'node:http';
import {mkdtempSync,mkdirSync,writeFileSync} from 'node:fs';import {join,resolve} from 'node:path';import {tmpdir} from 'node:os';
const base=mkdtempSync(join(tmpdir(),'nestcraft-cr124-mcp-')),out=resolve('docs/Test/cr124-cli-mcp');mkdirSync(out,{recursive:true});
for(const d of ['codex-home','data','work','roaming','local'])mkdirSync(join(base,d));
mkdirSync(join(base,'data','db'));
writeFileSync(join(base,'codex-home/config.toml'),'');
const codex='D:/devlop/node-v24.8.0/node_modules/@openai/codex/node_modules/@openai/codex-win32-x64/vendor/x86_64-pc-windows-msvc/bin/codex.exe';
const exe='D:/devlop/NestCraft_portable/NestCraft.exe';
const requests=[],checks=[],errors=[];let sent=false;
const server=createServer(async(req,res)=>{
 try{
  let raw='';for await(const c of req)raw+=c;const body=JSON.parse(raw);
  const tools=body.tools??[],names=tools.flatMap(t=>t.type==='namespace'?(t.tools??[]).map(n=>`${t.name}.${n.name}`):[t.name]);
  const outputs=(body.input??[]).filter(x=>x.type==='function_call_output');
  requests.push({path:req.url,toolNames:names,outputCount:outputs.length,output:outputs.map(x=>({call_id:x.call_id,output:x.output}))});
  if(!sent){
   const ns=tools.find(t=>t.type==='namespace'&&(t.tools??[]).some(x=>x.name==='read_skill'));
   const flat=tools.find(t=>t.name?.endsWith('read_skill'));
   if(!ns&&!flat)throw Error('请求没有read_skill工具');
   sent=true;res.writeHead(200,{'Content-Type':'text/event-stream'});let seq=0;const send=v=>res.write(`data: ${JSON.stringify({...v,sequence_number:seq++})}\n\n`);
   const response={id:'resp_cr124_call',object:'response',status:'in_progress',model:body.model,output:[]};
   const item={id:'fc_cr124',type:'function_call',call_id:'call_cr124',name:ns?'read_skill':flat.name,...(ns?{namespace:ns.name}:{}),arguments:'{}',status:'completed'};
   send({type:'response.created',response});send({type:'response.output_item.added',output_index:0,item:{...item,arguments:'',status:'in_progress'}});
   send({type:'response.function_call_arguments.delta',item_id:item.id,output_index:0,delta:'{}'});send({type:'response.function_call_arguments.done',item_id:item.id,output_index:0,arguments:'{}'});send({type:'response.output_item.done',output_index:0,item});send({type:'response.completed',response:{...response,status:'completed',output:[item],usage:{input_tokens:10,output_tokens:3,total_tokens:13}}});res.end();
  }else{
   if(!outputs.some(x=>x.call_id==='call_cr124'&&JSON.stringify(x.output).includes('skills')))throw Error('没有收到平台工具结果');
   res.writeHead(200,{'Content-Type':'text/event-stream'});let seq=0;const send=v=>res.write(`data: ${JSON.stringify({...v,sequence_number:seq++})}\n\n`);
   const text='平台技能工具已读取，结果已用于本轮续写。',part={type:'output_text',text,annotations:[]},item={id:'msg_cr124',type:'message',role:'assistant',status:'completed',content:[part]};const response={id:'resp_cr124_final',object:'response',status:'in_progress',model:body.model,output:[]};
   send({type:'response.created',response});send({type:'response.output_item.added',output_index:0,item:{...item,status:'in_progress',content:[]}});send({type:'response.content_part.added',item_id:item.id,output_index:0,content_index:0,part:{...part,text:''}});send({type:'response.output_text.delta',item_id:item.id,output_index:0,content_index:0,delta:text});send({type:'response.output_text.done',item_id:item.id,output_index:0,content_index:0,text});send({type:'response.content_part.done',item_id:item.id,output_index:0,content_index:0,part});send({type:'response.output_item.done',output_index:0,item});send({type:'response.completed',response:{...response,status:'completed',output:[item],usage:{input_tokens:20,output_tokens:8,total_tokens:28}}});res.end();
  }
 }catch(e){errors.push(String(e));res.writeHead(400,{'Content-Type':'application/json'});res.end(JSON.stringify({error:{message:String(e)}}))}
});
await new Promise(r=>server.listen(0,'127.0.0.1',r));const port=server.address().port;
const env={...process.env,CODEX_HOME:join(base,'codex-home'),APPDATA:join(base,'roaming'),LOCALAPPDATA:join(base,'local'),CR124_LOCAL_KEY:'fixture-not-a-credential'};
for(const k of Object.keys(env))if(/^(OPENAI_|ANTHROPIC_|CLAUDE_|XAI_|GROK_|AGENT_WORKBENCH_PROVIDER|HTTP_PROXY|HTTPS_PROXY|ALL_PROXY)/i.test(k))delete env[k];
const mcp=`mcp_servers.workbench={command=${JSON.stringify(exe)},args=["--app-mcp-stdio","--app-data-dir",${JSON.stringify(join(base,'data').replaceAll('\\','/'))}],enabled=true}`;
const args=['exec','--json','--skip-git-repo-check','--ignore-user-config','--sandbox','danger-full-access','-c','approval_policy="never"','-c','model="cr124-local"','-c','model_provider="cr124"','-c','model_providers.cr124.name="local fixture"','-c',`model_providers.cr124.base_url="http://127.0.0.1:${port}/v1"`,'-c','model_providers.cr124.env_key="CR124_LOCAL_KEY"','-c','model_providers.cr124.wire_api="responses"','-c','model_providers.cr124.request_max_retries=0','-c','model_providers.cr124.stream_max_retries=0','-c',mcp,'-'];
const child=spawn(codex,args,{cwd:join(base,'work'),env,windowsHide:true,stdio:['pipe','pipe','pipe']});let stdout='',stderr='';child.stdout.on('data',d=>stdout+=d);child.stderr.on('data',d=>stderr+=d);child.stdin.end('读取平台技能目录并说明结果，这是本地合成验证。\n');
const timer=setTimeout(()=>{errors.push('CLI超时');child.kill()},55000);
const exit=await new Promise(r=>{child.on('close',r);child.on('error',e=>{errors.push(String(e));r(-1)})});clearTimeout(timer);server.closeAllConnections();server.close();
const frames=stdout.split('\n').flatMap(l=>{try{return[JSON.parse(l)]}catch{return[]}});
checks.push({name:'真实CLI正常结束',pass:exit===0},{name:'真实MCP开始与完成事件',pass:frames.some(v=>v.type==='item.started'&&v.item?.type==='mcp_tool_call')&&frames.some(v=>v.type==='item.completed'&&v.item?.type==='mcp_tool_call'&&v.item.status==='completed'&&!v.item.error)},{name:'工具结果回传合成上游并续写',pass:requests.length===2&&frames.some(v=>v.item?.type==='agent_message'&&v.item.text.includes('平台技能工具已读取'))});
writeFileSync(join(out,'frames.jsonl'),frames.map(v=>JSON.stringify(v)).join('\n'));writeFileSync(join(out,'stderr.log'),stderr);writeFileSync(join(out,'results.json'),JSON.stringify({base,cliVersion:'0.172.0',mcpBinary:exe,scope:'平台工具使用现有安装版；模型为本地合成服务，非真实供应商验证',checks,errors,requests,exit},null,2));
console.log(JSON.stringify({checks,errors,exit}));if(errors.length||checks.some(c=>!c.pass))process.exitCode=1;
