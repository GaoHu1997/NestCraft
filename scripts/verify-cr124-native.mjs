// CR-124 真实Tauri隔离集成：本地mock CLI停止→重启→resume。
import {spawn,execFileSync} from 'node:child_process';
import {createServer} from 'node:http';
import {mkdirSync,mkdtempSync,copyFileSync,writeFileSync,readFileSync} from 'node:fs';
import {join,resolve,relative,isAbsolute} from 'node:path';
import {tmpdir} from 'node:os';
const input=resolve(process.argv[2]||'src-tauri/target/debug/agent-workbench.exe');
const base=mkdtempSync(join(tmpdir(),'nestcraft-cr124-native-'));for(const d of ['roaming','local','temp','data'])mkdirSync(join(base,d));
const exe=join(base,'agent-workbench.exe');copyFileSync(input,exe);
const out=resolve('docs/Test/cr124-native');mkdirSync(out,{recursive:true});
const pause=ms=>new Promise(r=>setTimeout(r,ms));
const checks=[],errors=[],upstreamCalls=[],captures=[];const check=(name,ok,detail)=>{checks.push({name,ok:!!ok,detail});console.log(ok?'PASS':'FAIL',name);if(!ok)throw Error(name+': '+JSON.stringify(detail));};
const bind=s=>new Promise((r,j)=>{s.once('error',j);s.listen(0,'127.0.0.1',()=>r(s.address().port));});
const mockDir=join(base,'mockbin');mkdirSync(mockDir);copyFileSync(resolve('docs/tmp/cr124-codex.exe'),join(mockDir,'codex.exe'));
const chooser=createServer();const cdpPort=await bind(chooser);await new Promise(r=>chooser.close(r));
const env={...process.env,APPDATA:join(base,'roaming'),LOCALAPPDATA:join(base,'local'),TEMP:join(base,'temp'),TMP:join(base,'temp'),TAURI_SMOKE:'1',SMOKE_MOCKBIN:mockDir,SMOKE_KEEP_DB:'1',NESTCRAFT_EMBED_MODEL:join(base,'not-installed'),ORT_DYLIB_PATH:join(base,'not-installed-dll'),WEBVIEW2_USER_DATA_FOLDER:join(base,'webview2'),WEBVIEW2_ADDITIONAL_BROWSER_ARGUMENTS:`--remote-debugging-port=${cdpPort} --remote-allow-origins=*`};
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

const send=async(sid,content)=>{
 await js(`(()=>{window.__cr124events=[];window.__cr124error=null;const id=window.__TAURI_INTERNALS__.transformCallback(raw=>{if(raw.message)window.__cr124events.push(raw.message)});window.__TAURI_INTERNALS__.invoke('chat_send',{payload:{sessionId:${JSON.stringify(sid)},content:${JSON.stringify(content)},refs:[],attachments:[],permissionId:'default'},channel:'__CHANNEL__:'+id}).catch(e=>window.__cr124error=String(e));})()`);
};
async function waitForEvent(expr){for(let n=0;n<150;n++){if(await js(expr))return;await pause(100);}throw Error('等待超时 '+expr)}
try{
 await start();await invoke('set_setting',{key:'memory.extract.enabled',value:'0'});await invoke('set_setting',{key:'aiTools.enabled',value:'0'});
 const provider=await invoke('provider_save',{draft:{id:null,name:'本地停止续接夹具',protocol:'openai',apiMode:'Responses',disabled:false,headersJson:null,keys:[{id:null,alias:'不可执行占位',secret:'fixture-not-real',enabled:true,protocol:'',models:[]}],endpoints:[{id:null,protocol:'openai',baseUrl:'http://127.0.0.1:9/v1',enabled:true}],models:[{id:null,modelId:'fixture-model',displayName:'本地演示',text:true,vision:false,imageGen:false,efforts:{},defaultEffort:null,contextWindow:100000,maxTokens:1000}]}});

 const projectRoot=join(base,'project');mkdirSync(projectRoot);
 const project=await invoke('create_project',{name:'CR124本地隔离',kind:'code',rootUri:projectRoot});
 const session=await invoke('chat_session_create',{projectId:project.id,runner:'cli',cliId:'codex',providerId:provider,modelId:'fixture-model'});
 await invoke('chat_session_update',{id:session.id,draft:'保留草稿'});
 const ids=await js(`Promise.all(Array.from({length:6},()=>window.__TAURI_INTERNALS__.invoke('chat_session_create',{projectId:${JSON.stringify(project.id)},runner:'platform'}))).then(rows=>rows.map(r=>r.id))`);
 check('真实IPC并发创建复用同一草稿',ids.every(id=>id===session.id),ids);
 let meta=await invoke('chat_session_get',{id:session.id});check('复用保留CLI和草稿',meta.runner==='cli'&&meta.draft==='保留草稿');
 await send(session.id,'首轮失败回归');await waitForEvent(`window.__cr124error||window.__cr124events.some(e=>e.type==='error')`);
 check('失败前工具事件到达前端',await js(`!window.__cr124error&&window.__cr124events.some(e=>e.type==='toolUse')&&window.__cr124events.some(e=>e.type==='toolResult')`));
 check('失败已持久化事件',await js(`window.__cr124events.some(e=>e.type==='error'&&e.persisted===true)`));
 meta=await invoke('chat_session_get',{id:session.id});check('失败后线程绑定保留',meta.binding?.state==='native',meta.binding);
 let rows=await invoke('chat_messages',{sessionId:session.id});check('失败文本工具及失败原因落库',rows.length===5&&rows.some(r=>r.content.includes('失败前已产生输出'))&&rows.some(r=>r.role==='tool_result')&&rows.some(r=>r.metaJson?.includes('turnFailure')),rows.map(r=>r.role));
 const fingerprint=meta.binding.refFingerprint;const rowIds=rows.map(r=>r.id);stop();await pause(1000);await start();
 meta=await invoke('chat_session_get',{id:session.id});rows=await invoke('chat_messages',{sessionId:session.id});
 check('重启后消息身份及线程保持',meta.binding?.refFingerprint===fingerprint&&JSON.stringify(rows.map(r=>r.id))===JSON.stringify(rowIds));
 const draft=await invoke('chat_session_create',{projectId:project.id,runner:'cli',cliId:'codex'});check('已发送后创建下一草稿',draft.id!==session.id);
 await send(session.id,'第二轮继续');await waitForEvent(`window.__cr124error||window.__cr124events.some(e=>e.type==='done'||e.type==='error')`);
 check('失败后第二轮原生resume',await js(`!window.__cr124error&&window.__cr124events.some(e=>e.type==='done'&&e.nativeResumed===true)`),await js('window.__cr124error'));
 rows=await invoke('chat_messages',{sessionId:session.id});check('第二轮成功且旧失败记录保留',rows.some(r=>r.content.includes('失败后原线程恢复成功'))&&rows.some(r=>r.metaJson?.includes('turnFailure')));

}catch(e){errors.push(String(e.stack||e));}finally{stop();writeFileSync(join(out,'results.json'),JSON.stringify({checks,errors,base,date:new Date().toISOString()},null,2));console.log(JSON.stringify({passed:checks.filter(c=>c.ok).length,total:checks.length,errors}));if(errors.length||checks.some(c=>!c.ok))process.exitCode=1;}
