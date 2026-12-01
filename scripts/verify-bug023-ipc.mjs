// 集成验证：只向独立宿主注册合成项目；现场目录只读元数据，不触碰安装版。
import {resolve} from 'node:path';
import {mkdir,writeFile} from 'node:fs/promises';
import assert from 'node:assert/strict';
const base='http://127.0.0.1:18626';
const output=resolve(process.env.BUG023_TEST_OUTPUT||'docs/Test/bug023-fix/final');
const result={at:new Date().toISOString(),checks:[],timings:[],projects:{}};
async function invoke(cmd,args={}) {
 const start=performance.now();
 const data=await(await fetch(base+'/invoke',{method:'POST',headers:{'content-type':'application/json'},body:JSON.stringify({cmd,args})})).json();
 const ms=Math.round(performance.now()-start);result.timings.push({cmd,args,ms,ok:data.ok,count:Array.isArray(data.value)?data.value.length:undefined});
 if(!data.ok)throw Error(data.error);return data.value;
}
function check(name,truth,details){result.checks.push({name,pass:!!truth,details});assert.ok(truth,name);console.log('PASS',name);}
try {
 for(const name of ['small','large'])result.projects[name]=await invoke('create_project',{name:'BUG023-'+name,kind:'code',rootUri:resolve('docs/tmp/bug023-ipc-host/projects',name)});
 const small=result.projects.small;
 const docs=await invoke('fs_list_tree',{rootUri:small.rootUri,maxDepth:20,relPath:'docs'});
 check('docs限定域且保留所有资料',docs.length>5&&docs.every(n=>n.path.replaceAll('\\','/').includes('/docs/')),{count:docs.length});
 const models=await invoke('fs_list_tree',{rootUri:small.rootUri,maxDepth:20,relPath:'docs/DB'});
 check('模型仅数据库目录',models.length===1&&models[0].name.startsWith('DB-001'));
 check('缺失资料域为空',(await invoke('fs_list_tree',{rootUri:small.rootUri,relPath:'docs/missing'})).length===0);
 for(const relPath of ['../outside',small.rootUri,'docs/PRD/PRD-BUG023.md']) {
  let error='';try{await invoke('fs_list_tree',{rootUri:small.rootUri,relPath});}catch(e){error=String(e)}check('非法范围明确失败 '+relPath,!!error,error);
 }
 const tree=await invoke('read_requirements',{projectId:small.id});check('需求异步命令名兼容且关系完整',tree.length===1&&tree[0].children[0]?.children[0]?.entityId==='STORY-001');
 const sources=await invoke('read_requirement_sources',{projectId:small.id});check('需求完整清单兼容',sources.sources.length===3,sources.sources.length);
 for(const [label,rootUri] of [['synthetic',result.projects.large.rootUri],['original','D:/github/tauri-navicat']]) {
  const marker=result.timings.length;
  const scan=invoke('fs_list_tree',{rootUri,maxDepth:20});
  await new Promise(r=>setTimeout(r,80));
  await Promise.all([invoke('ping'),invoke('list_projects'),invoke('chat_sessions_page',{projectId:small.id,limit:20})]);
  const value=await scan;
  const rows=result.timings.slice(marker);const probes=rows.filter(r=>r.cmd!=='fs_list_tree');
  check(label+'扫描期间无关IPC低于500ms',probes.every(r=>r.ms<500),rows);
  check(label+'全树未截断',value.length>10000,{count:value.length});
 }
 const docsOriginal=await invoke('fs_list_tree',{rootUri:'D:/github/tauri-navicat',maxDepth:20,relPath:'docs'});
 check('原现场docs读取成功且限域',docsOriginal.length===685&&docsOriginal.every(n=>n.path.replaceAll('\\','/').includes('/docs/')),{count:docsOriginal.length});
}catch(e){result.error=String(e.stack||e);process.exitCode=1;}finally{
 await mkdir(output,{recursive:true});await writeFile(resolve(output,'ipc-results.json'),JSON.stringify(result,null,2));
 console.log(JSON.stringify({passed:result.checks.filter(x=>x.pass).length,total:result.checks.length,error:result.error}));
}
