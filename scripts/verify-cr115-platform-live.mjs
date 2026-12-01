// 显式启用后，以平台已保存配置启动真实 CLI。只查询配置；不读取消息、不写安装版数据。
import {spawn,execFileSync} from 'node:child_process';
import {once} from 'node:events';
import {createServer} from 'node:http';
import {mkdtempSync,mkdirSync,copyFileSync,writeFileSync,realpathSync,rmSync} from 'node:fs';
import {resolve,join,dirname,basename} from 'node:path';
import {createRequire} from 'node:module';

if(process.env.CR115_PLATFORM_LIVE!=='1')throw Error('需要显式 CR115_PLATFORM_LIVE=1');
const sourceRoot=process.env.CR115_PLATFORM_DATA;
if(!sourceRoot)throw Error('需要平台数据根目录');
const {chromium}=createRequire(import.meta.url)(process.env.CR115_PLAYWRIGHT||'playwright');
const config=JSON.parse(execFileSync('python',['-c',String.raw`
import sqlite3,json,sys
from pathlib import Path
root=Path(sys.argv[1]).resolve();c=sqlite3.connect((root/'db/workbench.db').as_uri()+'?mode=ro',uri=True);c.row_factory=sqlite3.Row
parent=c.execute("SELECT providerId,modelId,effort FROM session WHERE runner='platform' AND providerId IS NOT NULL AND modelId IS NOT NULL ORDER BY updatedAt DESC LIMIT 1").fetchone()
preferences={};referenced={parent['providerId']} if parent else set()
for cli in ['claude','codex','grok']:
 row=c.execute("SELECT value FROM setting_default WHERE scope='global' AND key=?",['cli.preferences.'+cli]).fetchone();pref=json.loads(row[0]) if row and row[0] else {};preferences[cli]=pref
 route=pref.get('route',pref)
 for entry in [*route.get('slots',[]),route.get('fallback',{})]:
  key=str(entry.get('model','') or '')
  if '/' in key:referenced.add(key.split('/',1)[0])
secrets=json.loads((root/'secrets/secrets.json').read_text(encoding='utf-8-sig'))
providers=[]
for p in c.execute('SELECT id,name,protocol,disabled,headersJson FROM provider WHERE disabled=0'):
 if p['id'] not in referenced:continue
 d=dict(p);d['disabled']=bool(d['disabled']);d['keys']=[]
 for key in c.execute('SELECT secretRef,protocol,modelsJson FROM provider_key WHERE providerId=? AND enabled=1 ORDER BY createdAt,id',[p['id']]):
  if key['secretRef'] in secrets:d['keys'].append(dict(id=None,alias='隔离验证',secret=secrets[key['secretRef']],enabled=True,protocol=key['protocol'],models=json.loads(key['modelsJson'] or '[]')))
 d['endpoints']=[dict(id=None,protocol=e['protocol'],baseUrl=e['baseUrl'],enabled=bool(e['enabled'])) for e in c.execute('SELECT protocol,baseUrl,enabled FROM provider_endpoint WHERE providerId=?',[p['id']])]
 d['models']=[dict(id=None,modelId=m['modelId'],displayName=m['displayName'],text=bool(m['text']),vision=bool(m['vision']),imageGen=bool(m['imageGen']),efforts=json.loads(m['effortsJson'] or '{}'),defaultEffort=m['defaultEffort'],contextWindow=m['contextWindow'],maxTokens=m['maxTokens']) for m in c.execute('SELECT * FROM model WHERE providerId=?',[p['id']])]
 providers.append(d)
print(json.dumps(dict(parent=dict(parent) if parent else None,providers=providers,preferences=preferences)))
`,sourceRoot],{encoding:'utf8',windowsHide:true,maxBuffer:4*1024*1024}));
const scratch=realpathSync(resolve('docs/tmp'));
const base=mkdtempSync(join(scratch,'cr115-platform-live-'));
for(const dir of ['roaming','local','temp','project'])mkdirSync(join(base,dir));
const exe=join(base,'agent-workbench.exe');copyFileSync(process.env.CR115_EXE,exe);
const out=resolve('docs/Test/cr115-platform-live.json');const results=[];const launches=new Map();
const pause=ms=>new Promise(r=>setTimeout(r,ms));
const clis=['claude','codex','grok'];
const resumes=new Set();
function reason(text){
  if(/平台模型不可用/.test(text))return /密钥/.test(text)?'平台模型缺少适用协议密钥':/端点/.test(text)?'平台模型缺少适用协议端点':'平台模型资格不符';
  if(/未安装|未启用/.test(text))return 'CLI 未安装或未启用';
  if(/超时|timed?\s*out/i.test(text))return '超时';
  if(/\b(401|403|404|429|502|503)\b/.test(text))return '上游 HTTP '+text.match(/\b(401|403|404|429|502|503)\b/)[1];
  return '无可用结果';
}
const server=createServer((req,res)=>{let text='';req.on('data',c=>text+=c);req.on('end',()=>{
  const body=JSON.parse(text),ms=body.messages||[],tools=ms.filter(m=>m.role==='tool');
  let message;
  if(!tools.length)message={content:null,tool_calls:clis.map((cli,index)=>({index,id:'live-'+cli,type:'function',function:{name:'subagent',arguments:JSON.stringify({cli,permission:cli==='grok'?'agent':'plan',timeoutSec:70,task:'这是集成测试。请取一个1到10的整数，仅回复该整数。不得使用工具、读取或修改文件、创建子代理。记住整数，稍后会询问。'})}}))};
  else {
    for(const m of tools){
      const cli=clis.find(c=>m.tool_call_id==='live-'+c);
      if(!cli||launches.has(cli))continue;
      let value;try{value=JSON.parse(m.content)}catch{}
      launches.set(cli,value?.status==='async_launched'?{agentId:value.agentId}:{reason:reason(m.content)});
    }
    const notices=ms.filter(m=>m.role==='user'&&typeof m.content==='string').flatMap(m=>m.content.match(/<task-notification>[\s\S]*?<\/task-notification>/g)||[]);
    if(!notices.length)message={content:'等待后台结果。'};
    else {
      const calls=[...launches].filter(([cli,a])=>cli!=='grok'&&a.agentId&&!resumes.has(cli)&&notices.some(note=>note.includes(`task-id: ${a.agentId}\n`)&&note.includes('status: completed')));
      if(calls.length)message={content:null,tool_calls:calls.map(([cli,a],index)=>{resumes.add(cli);return {index,id:'resume-'+cli,type:'function',function:{name:'send_message',arguments:JSON.stringify({agentId:a.agentId,message:'只回复上一轮你选定的整数。不使用工具，不读写文件。'})}};})};
      else message={content:'平台配置注入验证已收回结果。'};
    }
  }
  res.writeHead(200,{'content-type':'text/event-stream'});res.end(`data: ${JSON.stringify({choices:[{delta:message,finish_reason:message.tool_calls?'tool_calls':'stop'}],usage:{prompt_tokens:4,completion_tokens:3}})}\n\ndata: [DONE]\n\n`);
});});
await new Promise(r=>server.listen(0,'127.0.0.1',r));
const modelPort=server.address().port;
const environment={...process.env,APPDATA:join(base,'roaming'),LOCALAPPDATA:join(base,'local'),TEMP:join(base,'temp'),TMP:join(base,'temp'),TAURI_SMOKE:'1',WEBVIEW2_USER_DATA_FOLDER:join(base,'webview'),WEBVIEW2_ADDITIONAL_BROWSER_ARGUMENTS:'--remote-debugging-port=9539'};
delete environment.SMOKE_MOCKBIN;
const proc=spawn(exe,[],{cwd:base,windowsHide:true,stdio:'ignore',env:environment});
let browser,stage='启动隔离桌面';
try{
  for(let i=0;i<150;i++){try{if((await fetch('http://127.0.0.1:9539/json/list')).ok)break}catch{}await pause(200)}
  browser=await chromium.connectOverCDP('http://127.0.0.1:9539');const page=browser.contexts()[0].pages()[0];
  await page.waitForFunction(()=>!!window.__TAURI_INTERNALS__);await pause(1500);
  const invoke=(cmd,args={})=>page.evaluate(([cmd,args])=>window.__TAURI_INTERNALS__.invoke(cmd,args),[cmd,args]);
  const project=await invoke('create_project',{name:'CR115平台模型实测',kind:'code',rootUri:join(base,'project')});
  await invoke('set_setting',{key:'memory.extract.enabled',value:'0'});
  stage='探测真实 CLI';
  for(const cli of clis)await invoke('sdk_detect_one',{sdkId:cli,force:true});
  stage='载入隔离验证配置';
  for(const provider of config.providers){const {id,...rest}=provider;await invoke('provider_save',{draft:{...rest,id:null,createId:id}})}
  await invoke('provider_save',{draft:{id:null,createId:'cr115-live-parent',name:'隔离父模型',protocol:'openai',disabled:false,headersJson:null,keys:[{id:null,alias:'测试',secret:'local-only',enabled:true,protocol:'Chat',models:[]}],endpoints:[{id:null,protocol:'openai',baseUrl:`http://127.0.0.1:${modelPort}/v1`,enabled:true}],models:[{id:null,modelId:'fixture-parent',displayName:'fixture',text:true,vision:false,imageGen:false,efforts:{},contextWindow:65536,maxTokens:4096}]}});
  // 父模型使用本地服务，但兜底“跟随主 agent”在隔离验证中固定到实际平台当前选择。
  for(const cli of clis){
    const preferences=structuredClone(config.preferences[cli]);preferences.route??={slots:preferences.slots||[],fallback:preferences.fallback||{}};preferences.route.fallback??={};
    if(!preferences.route.fallback.model&&config.parent)preferences.route.fallback={model:`${config.parent.providerId}/${config.parent.modelId}`,effort:config.parent.effort||'off'};
    await invoke('set_setting',{key:'cli.preferences.'+cli,value:JSON.stringify(preferences)});
  }
  stage='派发并采集真实 CLI 结果';
  const session=await invoke('chat_session_create',{projectId:project.id,providerId:'cr115-live-parent',modelId:'fixture-parent',runner:'platform'});
  await page.evaluate(sessionId=>{
    window.__cr115Events=[];
    const callback=window.__TAURI_INTERNALS__.transformCallback(packet=>{
      if(packet.message)window.__cr115Events[packet.index]=packet.message;
      if(packet.end)window.__cr115End=packet.index;
    },false);
    window.__TAURI_INTERNALS__.invoke('chat_send',{payload:{sessionId,content:'通过平台已配置的模型调用三个 CLI，取数并验证原生续接。',refs:[],attachments:[]},channel:`__CHANNEL__:${callback}`}).catch(()=>{window.__cr115IpcFailed=true;});
  },session.id);
  await page.waitForFunction(()=>window.__cr115IpcFailed||(Number.isInteger(window.__cr115End)&&window.__cr115Events.filter(Boolean).length===window.__cr115End),null,{timeout:160000}).catch(()=>{});
  const events=(await page.evaluate(()=>window.__cr115Events)).filter(Boolean);
  for(const cli of clis){
    const launch=launches.get(cli);
    const rows=events.filter(e=>e.type==='subagent'&&e.id===launch?.agentId&&['done','failed','stopped'].includes(e.status));
    const numbers=rows.map(r=>String(r.output||'').trim());
    const ok=rows.length===(cli==='grok'?1:2)&&rows.every(r=>r.status==='done')&&numbers.every(n=>/^(?:[1-9]|10)$/.test(n))&&new Set(numbers).size===1&&new Set(rows.map(r=>r.model)).size===1;
    const result={cli,ok,launched:!!launch?.agentId,resumeRequested:resumes.has(cli),reason:launch?.reason,
      executions:rows.map(r=>({model:r.model,status:r.status,validReply:/^(?:[1-9]|10)$/.test(String(r.output||'').trim()),reason:r.status==='done'?undefined:reason(String(r.output||r.content||'')),durationMs:r.durationMs}))};
    results.push(result);console.log(ok?'PASS':'FAIL',JSON.stringify(result));if(!ok)process.exitCode=1;
  }
  if(!events.some(e=>e.type==='done')||events.some(e=>e.type==='error')){results.push({stage,reason:'父轮未正常结束'});process.exitCode=1;}
}catch{results.push({stage,reason:'验证阶段失败'});console.log('FAIL',stage);process.exitCode=1;}
finally{
  await browser?.close().catch(()=>{});
  if(proc.pid&&proc.exitCode===null&&proc.signalCode===null){const exited=once(proc,'exit');proc.kill();await exited;}
  server.close();
  let cleaned=false,credentialsCleaned=false;
  try{
    const target=realpathSync(base);
    if(dirname(target)!==scratch||!/^cr115-platform-live-[A-Za-z0-9]{6}$/.test(basename(target)))throw Error('隔离目录路径校验失败');
    // 先清除凭证，再尝试移除可能仍被 WebView2 占用的缓存目录。
    rmSync(join(target,'data','secrets','secrets.json'),{force:true});credentialsCleaned=true;
    rmSync(target,{recursive:true,force:true,maxRetries:8,retryDelay:250});cleaned=true;
  }catch{console.error('FAIL 清理隔离验证目录',base);process.exitCode=1;}
  mkdirSync(resolve('docs/Test'),{recursive:true});writeFileSync(out,JSON.stringify({date:new Date().toISOString(),environment:'隔离桌面；来源配置只读，不读历史消息',credentialsCleaned,cleaned,results},null,2));
}
