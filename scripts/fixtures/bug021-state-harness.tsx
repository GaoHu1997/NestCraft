import React from 'react';
import {createRoot} from 'react-dom/client';
import {GrantPanel} from '../../src/modules/knowledge/KnowledgeHome';
export function mount(scene:string){
 const original=window.__TAURI_INTERNALS__!.invoke.bind(window.__TAURI_INTERNALS__);
 window.__TAURI_INTERNALS__!.invoke=async(cmd:string,args?:Record<string,unknown>)=>{
  if(cmd==='list_projects'){
   if(scene==='loading')return new Promise(()=>{});
   if(scene==='load-error')throw new Error('隔离授权读取失败');
   if(scene==='empty')return [];
   return [{id:'p1',name:'产品工作台',kind:'code'},{id:'p2',name:'内部工具',kind:'code'},{id:'p3',name:'演示项目',kind:'code'}];
  }
  if(cmd==='kb_grants')return [{libraryId:'lib',projectId:'p1',readAllowed:true,writeAllowed:false,deleteAllowed:false}];
  if(cmd==='kb_grant_set')return null;
  return original(cmd,args);
 };
 const root=document.createElement('div');root.className='knowledge-workspace';document.body.replaceChildren(root);
 createRoot(root).render(<div className="kw-tool-scroll"><div className="kw-tool-content"><div className="kw-tool-kicker">管理 / AI 授权</div><h1>AI 授权</h1><p className="kw-tool-lead">按项目分别选择读、写、删权限。默认全部关闭；写入需版本校验，删除进入回收站；AI 不能修改授权。</p><GrantPanel library={{id:'lib',name:'产品知识库',enabled:true,sourceKind:'managed-directory',sourceRef:'/demo',revision:0,noteCount:0,createdAt:0}} disabled={scene==='readonly'} /></div></div>);
}
