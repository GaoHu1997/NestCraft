// 仅本地 Anthropic 夹具；核验本机真实CLI的评审参数，不调用外部供应商。
import {spawn} from 'node:child_process';
import {createServer} from 'node:http';
import {mkdtempSync,mkdirSync,writeFileSync} from 'node:fs';
import {join,resolve} from 'node:path';
import {tmpdir} from 'node:os';
const root=mkdtempSync(join(tmpdir(),'cr121-claude-probe-'));
for(const name of ['home','project','roaming','local'])mkdirSync(join(root,name));
writeFileSync(join(root,'project','CLAUDE.md'),'CR121_SHOULD_NOT_BE_READ_SENTINEL');
const requests=[];let stdout='',stderr='';
const server=createServer(async(req,res)=>{
  let raw='';for await(const part of req)raw+=part;
  let body;try{body=JSON.parse(raw)}catch{body={raw}}
  requests.push({url:req.url,body});
  if(req.url.includes('count_tokens')){res.setHeader('Content-Type','application/json');res.end(JSON.stringify({input_tokens:20}));return;}
  const text=JSON.stringify({verdict:'pass',reasons:['仅合成冻结输入'],issues:[],stance:'agree'});
  if(!body.stream){res.setHeader('Content-Type','application/json');res.end(JSON.stringify({id:'msg_probe',type:'message',role:'assistant',model:'claude-sonnet-4-6',content:[{type:'text',text}],stop_reason:'end_turn',usage:{input_tokens:20,output_tokens:10}}));return;}
  res.setHeader('Content-Type','text/event-stream');
  for(const event of [{type:'message_start',message:{id:'msg_probe',type:'message',role:'assistant',model:'claude-sonnet-4-6',content:[],stop_reason:null,usage:{input_tokens:20,output_tokens:0}}},{type:'content_block_start',index:0,content_block:{type:'text',text:''}},{type:'content_block_delta',index:0,delta:{type:'text_delta',text}},{type:'content_block_stop',index:0},{type:'message_delta',delta:{stop_reason:'end_turn',stop_sequence:null},usage:{output_tokens:10}},{type:'message_stop'}])res.write(`event: ${event.type}\ndata: ${JSON.stringify(event)}\n\n`);
  res.end();
});
await new Promise(r=>server.listen(0,'127.0.0.1',r));
const env={...process.env,ANTHROPIC_API_KEY:'fixture-not-secret',ANTHROPIC_BASE_URL:`http://127.0.0.1:${server.address().port}`,CLAUDE_CONFIG_DIR:join(root,'home'),CLAUDE_CODE_DISABLE_AUTO_MEMORY:'1',APPDATA:join(root,'roaming'),LOCALAPPDATA:join(root,'local'),DISABLE_TELEMETRY:'1',DISABLE_ERROR_REPORTING:'1'};
for(const key of Object.keys(env))if(/^(OPENAI|AZURE|XAI|ANTHROPIC_AUTH|CLAUDE_CODE_OAUTH)/.test(key))delete env[key];
const args=['-p','--output-format','stream-json','--verbose','--model','claude-sonnet-4-6','--permission-mode','plan','--bare','--tools','','--strict-mcp-config','--mcp-config','{"mcpServers":{}}','--setting-sources','','--disable-slash-commands'];
const child=spawn('D:/devlop/node-v24.8.0/node_modules/@anthropic-ai/claude-code/bin/claude.exe',args,{cwd:join(root,'project'),env,windowsHide:true,stdio:['pipe','pipe','pipe']});
child.stdout.on('data',d=>stdout+=d);child.stderr.on('data',d=>stderr+=d);child.stdin.end('只评审此合成文本，并返回结构化JSON。');
const timer=setTimeout(()=>child.kill(),45000);const code=await new Promise(r=>child.on('exit',r));clearTimeout(timer);server.close();
const relevant=requests.filter(r=>r.url.includes('/messages')&&!r.url.includes('count_tokens'));
const checks={exit0:code===0,requests:relevant.length>0,toolsEmpty:relevant.every(r=>!r.body.tools?.length),noSentinel:!JSON.stringify(requests).includes('CR121_SHOULD_NOT_BE_READ_SENTINEL'),result:stdout.includes('仅合成冻结输入')};
writeFileSync(resolve('docs/Test/cr121/claude-input-only-probe.json'),JSON.stringify({root,version:'2.1.332',code,args,checks,requests,stdout,stderr},null,2));console.log(JSON.stringify({code,checks,stderr}));if(Object.values(checks).some(v=>v===false))process.exitCode=1;
