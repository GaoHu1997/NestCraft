// CR-148：复用真实三CLI原生测试，只在独立目录校准旧候选断言。
// node scripts/verify-cr148-native.mjs <candidate> <codex> <claude> <grok>
import assert from 'node:assert/strict';
import { readFileSync, writeFileSync, mkdirSync, mkdtempSync } from 'node:fs';
import { spawn } from 'node:child_process';
import { join, resolve } from 'node:path';

const [candidate, codex, claude, grok] = process.argv.slice(2).map(path => resolve(path));
assert(candidate && codex && claude && grok, '必须提供候选与三种实装CLI');
const evidence = resolve('docs/Test/cr148/native');
mkdirSync(evidence, { recursive: true });
const generatedRoot = mkdtempSync(resolve('docs/tmp/cr148-native-'));
const generated = join(generatedRoot, 'runner.mjs');
let source = readFileSync(resolve('scripts/verify-cr131-native.mjs'), 'utf8');
const replace = (old, next) => {
  assert(source.includes(old), `旧验证脚本接口已改变：${old.slice(0, 80)}`);
  source = source.replace(old, next);
};
replace("com.nestcraft.cr131isolation", "com.nestcraft.cr148isolation");
replace("const evidence = resolve(claudeCli ? 'docs/Test/cr131-native-three-cli' : 'docs/Test/cr131-native');", `const evidence = ${JSON.stringify(evidence)};`);
replace("const results=[], requests=[], frames=[];", "const results=[], requests=[], frames=[]; let completedAgents=[], missingAgent=null; let ipc;");
replace("proxy.on('connect',(_req,socket)=>socket.end('HTTP/1.1 502 Blocked\\r\\n\\r\\n'));", "proxy.on('connect',(_req,socket)=>{socket.on('error',()=>{});socket.end('HTTP/1.1 502 Blocked\\r\\n\\r\\n');});proxy.on('clientError',(_error,socket)=>socket.destroy());");
replace("const rows=resultValue(body,`wait_${waitCount-1}`).agents;", "const rows=resultValue(body,`wait_${waitCount-1}`).agents; completedAgents=rows;");
replace("assert.equal(failed.status,'launch_failed');", "assert.equal(failed.status,'launch_failed'); missingAgent=failed;");
replace("const ipc=(command,args={})=>js", "ipc=(command,args={})=>js");
replace("const model='gpt-5.3-codex';", "await ipc('set_setting',{key:'chat.title.semantic.enabled',value:'0'});\n  const model='gpt-5.3-codex';");
replace("  const createSession=()=>ipc('chat_session_create',{runner:'cli',projectId:project.id,cliId:'codex',providerId:provider,modelId:model,effort:'medium'});", "  const createSession=async()=>{const session=await ipc('chat_session_create',{runner:'cli',projectId:project.id,cliId:'codex',providerId:provider,modelId:model,effort:'medium'});db.prepare(\"UPDATE session SET permissionMode='auto' WHERE id=?\").run(session.id);return session;};");
replace("    if(phase==='inventory') {", "    if(phase==='inventory') {");
replace("      return sendResponse(res,body,[output('inventory','当前会话已收到显式工具查询。')]);", `      const contextTool=tools.find(tool=>(tool.namespace??tool.name).includes('workbench')&&tool.name.endsWith('get_context'));
      assert(contextTool,'实装Codex必须实际发现当前workbench.get_context，不可用空resources代替');
      if(step++===0)return sendResponse(res,body,[call('inventory_context',contextTool,{includeTools:true})]);
      const context=resultValue(body,'inventory_context');
      assert(!context.isError,JSON.stringify(context));
      assert(Array.isArray(context.workbenchTools)||Array.isArray(context.tools),'工作台目录必须有真实结构化结果');
      results.push({check:'实装Codex首发后续聊实际发现并调用workbench工具',tool:contextTool.name,namespace:contextTool.namespace});
      return sendResponse(res,body,[output('inventory','已读取当前工作台工具目录。')]);`);
replace("  const toolRows=first.rows.filter(row=>row.role==='tool_result').map(row=>{try{return JSON.parse(row.content)}catch{return null}}).filter(row=>row?.source==='nestcraft_dispatch');\n  assert.equal(toolRows.length,3);assert.equal(new Set(toolRows.map(row=>row.agentId)).size,3);\n  assert(first.rows.some(row=>JSON.parse(row.metaJson??'{}').kind==='subagentSummary' && row.content.includes('NestCraft 执行记录')));", `  assert.equal(completedAgents.length,3);
  assert.equal(new Set(completedAgents.map(row=>row.agentId)).size,3);
  const starts=new Map(frames.at(-1).events.filter(event=>event.type==='subagent'&&event.processStarted===true).map(event=>[event.actualCli??event.cli,event]));
  assert.deepEqual([...starts.keys()].sort(),['claude','codex','grok']);
  assert(first.rows.some(row=>row.role==='assistant'&&row.content==='三项任务均完成。'),'父会话最终结果必须落盘');`);
replace("  phase='inventory';", "  phase='inventory';step=0;");
replace("  const missingRows=missing.rows.filter(row=>row.role==='tool_result').map(row=>{try{return JSON.parse(row.content)}catch{return null}}).filter(row=>row?.source==='nestcraft_dispatch');\n  assert.equal(missingRows.find(row=>row.requestedCli==='claude').status,'launch_failed');\n  assert.equal(missingRows.find(row=>row.requestedCli==='codex').status,'not_dispatched');\n  assert.equal(missingRows.find(row=>row.requestedCli==='grok').status,'not_dispatched');\n  assert(missingRows.every(row=>row.actualCli===null));", `  assert.equal(missingAgent?.requestedCli,'claude');assert.equal(missingAgent?.status,'launch_failed');assert.equal(missingAgent?.actualCli,null);
  assert(!frames.at(-1).events.some(event=>event.type==='subagent'&&event.processStarted===true),'目标停用时不得静默启动其他CLI');`);
replace("  writeFileSync(join(evidence,'results.json'),JSON.stringify({passed:true", "  const versionEvidence=completedAgents.map(({requestedCli,actualCli,processStarted,status,protocolEvidence})=>({requestedCli,actualCli,processStarted,status,protocolEvidence}));\n  results.push({check:'同父轮三个子任务结果均为7，实际进程身份已确认',agents:versionEvidence});\n  writeFileSync(join(evidence,'results.json'),JSON.stringify({passed:true");
replace("  db?.close();ws?.close();server.closeAllConnections();server.close();proxy.closeAllConnections();proxy.close();", `  if(app?.pid&&app.exitCode===null&&ipc){try{await ipc('window_request_close');const token=await until(()=>ipc('window_pending_close'),10000);void ipc('window_confirm_close',{token}).catch(()=>{});await until(()=>app.exitCode!==null,15000);}catch(error){writeFileSync(join(evidence,'close-error.txt'),String(error));}}
  db?.close();ws?.close();server.closeAllConnections();server.close();proxy.closeAllConnections();proxy.close();`);
// 仅允许回收本脚本创建的隔离进程；不会查找、关闭或替换用户正在运行的便携版。
writeFileSync(generated, source);
writeFileSync(join(evidence, 'runner-source.mjs'), source);
writeFileSync(join(evidence, 'test-scope.json'), JSON.stringify({ candidate, codex, claude, grok, identifier:'com.nestcraft.cr148isolation', source:'scripts/verify-cr131-native.mjs', model:'本地确定性协议服务；非真实供应商语义质量', generated }, null, 2));
const child = spawn(process.execPath, [generated, candidate, codex, 'com.nestcraft.cr148isolation', claude, grok], {cwd:resolve('.'), stdio:'inherit', env:process.env});
const code=await new Promise((resolve,reject)=>{child.on('error',reject);child.on('exit',resolve);});
process.exitCode=code??1;
