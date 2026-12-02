// 用法：node scripts/verify-bug038-tool-inventory.mjs <NestCraft.exe> <codex.exe>
// 真实便携软件、CLI 和 MCP；Responses 上游为本地确定性夹具，仅记录协议证据。
import assert from 'node:assert/strict';
import { spawn, execFileSync } from 'node:child_process';
import { createServer } from 'node:http';
import { copyFileSync, existsSync, lstatSync, readdirSync, mkdirSync, mkdtempSync, writeFileSync, realpathSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { tmpdir, homedir } from 'node:os';
import { DatabaseSync } from 'node:sqlite';
import { setTimeout as pause } from 'node:timers/promises';

const [binary, cli] = process.argv.slice(2).map(p => realpathSync(resolve(p)));
assert(binary && cli, '请传入待验证的应用和真实 Codex CLI');
// Tauri 通过 Windows Known Folder 找到旧目录，重设子进程 APPDATA 无法隔离启动迁移。
// 只在所有可能被迁移的旧来源均为空时启动。遇到重定向或联接同样停止。
assert.equal(process.platform, 'win32');
const roaming=execFileSync('powershell.exe',['-NoProfile','-NonInteractive','-Command',"[Environment]::GetFolderPath('ApplicationData')"],{encoding:'utf8',windowsHide:true}).trim();
assert(roaming && realpathSync(roaming)===realpathSync(join(homedir(),'AppData','Roaming')), '请在隔离 Windows 测试账户运行');
const legacy=join(roaming,'com.agentworkbench.app');
function hasFiles(p) {
  if(!existsSync(p)) return false;
  const stat=lstatSync(p);
  return stat.isSymbolicLink() || !stat.isDirectory() || readdirSync(p).some(n=>hasFiles(join(p,n)));
}
if(existsSync(legacy)) {
  assert(!lstatSync(legacy).isSymbolicLink());
  const migrated=/^(skills|avatar|examples|editor-operations|kb-recycle|kb-index|smoke|secrets\.json|server-secrets\.json|git-credentials|office-demo|generated-images|workbench(?:-smoke)?\.db(?:-wal|-shm)?|.*-profiles)$/;
  assert(!readdirSync(legacy).some(n=>migrated.test(n)&&hasFiles(join(legacy,n))), '旧应用目录包含可迁移文件，请改用独立 Windows 测试账户');
}
const base = mkdtempSync(join(tmpdir(), 'nestcraft-bug038-'));
const exe = join(base, 'NestCraft.exe');
copyFileSync(binary, exe);
writeFileSync(join(base, 'portable.marker'), 'portable');
for (const dir of ['work', 'roaming', 'local', 'temp']) mkdirSync(join(base, dir));
mkdirSync(join(base,'data','semantic-model'),{recursive:true});
writeFileSync(join(base,'data','semantic-model','.disabled'),'fixture');
const question = '看看你有哪些工具可以使用';
let round = 0, step = 0, failure, app, ws, db;
const results = [];

function events(res, item, model) {
  const response = { id: `resp_${round}_${step}`, object: 'response', model, output: [] };
  let seq = 0;
  const send = event => res.write(`data: ${JSON.stringify({ ...event, sequence_number: seq++ })}\n\n`);
  res.writeHead(200, { 'content-type': 'text/event-stream' });
  send({ type: 'response.created', response: { ...response, status: 'in_progress' } });
  send({ type: 'response.output_item.added', output_index: 0, item: { ...item, status: 'in_progress', ...(item.type === 'message' ? {content: []} : {arguments: ''}) } });
  if (item.type === 'message') {
    const part = item.content[0];
    send({type:'response.content_part.added', item_id:item.id, output_index:0, content_index:0, part:{...part,text:''}});
    send({type:'response.output_text.delta', item_id:item.id, output_index:0, content_index:0, delta:part.text});
    send({type:'response.output_text.done', item_id:item.id, output_index:0, content_index:0, text:part.text});
    send({type:'response.content_part.done', item_id:item.id, output_index:0, content_index:0, part});
  }
  send({type:'response.output_item.done', output_index:0, item});
  send({type:'response.completed', response:{...response, status:'completed', output:[item], usage:{input_tokens:10,output_tokens:5,total_tokens:15}}});
  res.end();
}

const upstream = createServer(async (req, res) => {
  try {
    let raw = ''; for await (const chunk of req) raw += chunk;
    const body = JSON.parse(raw);
    const user = body.input.filter(x => x.role === 'user').at(-1);
    const prompt = JSON.stringify(user.content);
    assert(prompt.includes(question) && prompt.includes('includeTools') && prompt.includes('broken_fixture'));
    const tools = body.tools.flatMap(t => t.type === 'namespace' ? t.tools.map(tool => ({...tool, namespace:t.name})) : [t]);
    const workbench = tools.filter(t => t.namespace === 'mcp__workbench' || t.name?.startsWith('mcp__workbench__'));
    const names = workbench.map(t => t.name.replace(/^mcp__workbench__/, '')).sort();
    assert.equal(names.includes('generate_image'), round === 1);
    assert(!tools.some(t => `${t.namespace || ''} ${t.name}`.includes('mcp__broken_fixture')));
    assert(tools.some(t => (t.namespace || t.name || '').startsWith('mcp__notes_fixture')));
    const id = `bug038_${round}_${step}`;
    if (step < 2) {
      const tool = step === 0 ? tools.find(t => t.name === 'list_mcp_resources') : workbench.find(t => t.name.endsWith('get_context'));
      assert(tool, '运行时应提供被调用工具');
      if (step === 1) {
        assert(tool.parameters.properties.includeTools);
        const output = body.input.find(x => x.call_id === `bug038_${round}_0` && x.type === 'function_call_output');
        assert.deepEqual(JSON.parse(output.output).resources, []);
      }
      events(res, {type:'function_call', id:`fc_${id}`, name:tool.name, namespace:tool.namespace, call_id:id, arguments:JSON.stringify(step++ === 0 ? {} : {includeTools:true}), status:'completed'}, body.model);
    } else {
      const output = body.input.find(x => x.call_id === `bug038_${round}_1` && x.type === 'function_call_output');
      const text = Array.isArray(output.output) ? output.output.map(x => x.text).find(t => t?.startsWith('{')) : output.output;
      const context = JSON.parse(text);
      assert.deepEqual(context.workbenchTools.sort(), names);
      assert.equal(context.name, 'BUG038 夹具');
      results.push({round, tools:names.length, image:names.includes('generate_image'), emptyResources:true, missingServer:'broken_fixture', external:'notes_fixture'});
      events(res, {type:'message', id:`msg_${id}`, role:'assistant', status:'completed', content:[{type:'output_text',text:`工作台工具 ${names.join('、')}。notes_fixture 已发现。broken_fixture 未确认。`,annotations:[]}]}, body.model);
    }
  } catch (err) { failure = err; res.writeHead(400); res.end('fixture assertion failed'); }
});
const listen = server => new Promise(r => server.listen(0, '127.0.0.1', () => r(server.address().port)));
const port = await listen(upstream);
const probe = createServer(); const debugPort = await listen(probe); await new Promise(r => probe.close(r));
const env = {...process.env, APPDATA:join(base,'roaming'), LOCALAPPDATA:join(base,'local'), TEMP:join(base,'temp'), TMP:join(base,'temp'), WEBVIEW2_USER_DATA_FOLDER:join(base,'webview'), WEBVIEW2_ADDITIONAL_BROWSER_ARGUMENTS:`--remote-debugging-port=${debugPort}`};
for (const k of Object.keys(env)) if (/^(OPENAI_|CODEX_|TAURI_SMOKE|HTTP_PROXY|HTTPS_PROXY|ALL_PROXY|AGENT_WORKBENCH_)/i.test(k)) delete env[k];

async function until(fn, ms=60000) {
  const end = Date.now()+ms;
  while (Date.now() < end) { if (failure) throw failure; const result=await fn(); if(result) return result; await pause(200); }
  throw Error('验证等待超时');
}
try {
  app = spawn(exe, [], {cwd:base, env, windowsHide:true, stdio:'ignore'});
  const page = await until(async () => {
    if(app.exitCode !== null) throw Error(`隔离程序退出 ${app.exitCode}`);
    try {return (await (await fetch(`http://127.0.0.1:${debugPort}/json/list`)).json()).find(p => p.type === 'page');} catch {return null;}
  });
  ws = new WebSocket(page.webSocketDebuggerUrl); await new Promise((r,j)=>{ws.onopen=r; ws.onerror=j;});
  let seq=0; const pending=new Map();
  ws.onmessage=e=>{const m=JSON.parse(e.data); if(pending.has(m.id)){pending.get(m.id)(m);pending.delete(m.id);}};
  async function js(expression) {
    const id=++seq; const answer=new Promise(r=>pending.set(id,r));
    ws.send(JSON.stringify({id,method:'Runtime.evaluate',params:{expression,returnByValue:true,awaitPromise:true}}));
    const m=await answer;
    if(m.error || m.result.exceptionDetails) throw Error(JSON.stringify(m.error||m.result.exceptionDetails));
    return m.result.result.value;
  }
  await until(()=>js('!!window.__TAURI_INTERNALS__?.invoke'));
  const ipc=(cmd,args={})=>js(`window.__TAURI_INTERNALS__.invoke(${JSON.stringify(cmd)},${JSON.stringify(args)})`);
  const root=realpathSync(await ipc('app_data_dir')); assert.equal(root, realpathSync(join(base,'data')));
  db = new DatabaseSync(join(root,'db','workbench.db')); db.exec('PRAGMA busy_timeout=5000');
  db.prepare("INSERT OR REPLACE INTO cli_sdk(id,package,enabled,installState,version,path,updatedAt) VALUES('codex','@openai/codex',1,'installed','fixture',?,1)").run(cli);
  const addServer=db.prepare("INSERT INTO mcp_server(id,name,transport,command,argsJson,enabled,createdAt) VALUES(?,?,'stdio',?,?,1,1)");
  // 独立的 tools-only MCP，用于检验外部命名空间与失败来源。
  const notes=join(base,'notes.cjs');
  writeFileSync(notes,`require('readline').createInterface({input:process.stdin}).on('line',line=>{const m=JSON.parse(line);if(!('id' in m))return;const result=m.method==='initialize'?{protocolVersion:m.params.protocolVersion,serverInfo:{name:'notes',version:'1'},capabilities:{tools:{}}}:m.method==='tools/list'?{tools:[{name:'read_note',description:'fixture',inputSchema:{type:'object',properties:{}}}]}:{};console.log(JSON.stringify({jsonrpc:'2.0',id:m.id,result}));});`);
  addServer.run('notes','notes_fixture',process.execPath,JSON.stringify([notes]));
  addServer.run('broken','broken_fixture',join(base,'missing-server.exe'),'[]');
  await ipc('set_setting',{key:'memory.extract.enabled',value:'0'});
  const model='gpt-5.3-codex'; const provider=await ipc('provider_save',{draft:{name:'本地回归',protocol:'openai',apiMode:'Responses',disabled:false,keys:[{alias:'夹具',secret:'fixture-only',enabled:true,protocol:'',models:[]}],endpoints:[{protocol:'openai',baseUrl:`http://127.0.0.1:${port}/v1`,enabled:true}],models:[{modelId:model,displayName:'本地测试',text:true,vision:false,imageGen:false,efforts:{},contextWindow:100000,maxTokens:1000}]}});
  const project=await ipc('create_project',{name:'BUG038 夹具',kind:'code',rootUri:join(base,'work')});
  const session=await ipc('chat_session_create',{runner:'cli',projectId:project.id,cliId:'codex',providerId:provider,modelId:model});
  for(round=1;round<=2;round++) {
    step=0;
    if(round===2) await ipc('tool_set_enabled',{name:'workbench.generate_image',enabled:false});
    const payload={sessionId:session.id, content:question, refs:[], attachments:[], permissionId:'plan'};
    await js(`(()=>{window.terminal=null;const cb=window.__TAURI_INTERNALS__.transformCallback(raw=>{const e=raw.message;if(e?.type==='done'||e?.type==='error')window.terminal=e});window.__TAURI_INTERNALS__.invoke('chat_send',{payload:${JSON.stringify(payload)},channel:'__CHANNEL__:'+cb}).catch(e=>window.terminal={type:'error',message:String(e)})})()`);
    const terminal=await until(()=>js('window.terminal'),100000);
    assert.equal(terminal.type,'done',JSON.stringify(terminal));
    if(round===2) assert.equal(terminal.nativeResumed,true);
    assert.equal(results.length,round);
    const rows=await ipc('chat_messages',{sessionId:session.id});
    assert.deepEqual(rows.filter(r=>r.role==='user').map(r=>r.content),Array(round).fill(question));
    console.log(JSON.stringify(results.at(-1)));
  }
} finally {
  db?.close(); ws?.close(); upstream.closeAllConnections(); upstream.close();
  if(app?.pid && app.exitCode===null) { try { execFileSync('taskkill.exe',['/PID',String(app.pid),'/T','/F'],{stdio:'ignore',windowsHide:true}); } catch {} }
}
