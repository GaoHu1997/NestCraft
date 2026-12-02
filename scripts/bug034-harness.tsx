import React from 'react';
import {createRoot} from 'react-dom/client';
import {ChatPanel,type ChatController} from '@/modules/chat/ChatPanel';
import {ToastProvider} from '@/components/ui';
import {installDesignPreview} from '@/smoke/design-preview';
import {AppProvider} from '@/store/app';
import {installScrollbarReveal} from '@/components/scrollbar';
import * as api from '@/api';
import '@/theme/tokens.css';import '@/theme/base.css';import '@/modules/workbench/workbench.css';
await installDesignPreview();installScrollbarReveal();
const host=window.__TAURI_INTERNALS__!,original=host.invoke.bind(host);
const seed=await api.chatSessionCreate({runner:'cli',cliId:'codex'});
const session={...seed,runner:'cli',cliId:'codex',draft:'',messageCount:0};
let controller:ChatController|null=null;
let busy=false;let emit:(message:any)=>void=()=>{};let rows:api.ChatMessage[]=[];
let advance=0;const realNow=Date.now;Date.now=()=>realNow()+advance;
const add=(role:string,content:string,meta:object={})=>rows.push({id:`fixture-${rows.length}`,sessionId:seed.id,role,content,createdAt:Date.now(),metaJson:JSON.stringify(meta),refsJson:null,gitContextJson:null});
const use=(id:string,name:string,fields:object)=>{const inputJson=JSON.stringify(fields);add('tool_use',name,{toolId:id,input:inputJson});emit({type:'toolUse',toolId:id,name,inputJson});};
const result=(id:string,fields:object,isError=false)=>{const content=JSON.stringify(fields);add('tool_result',content,{toolId:id,isError});emit({type:'toolResult',toolId:id,content,isError});};
host.invoke=async(cmd,args:any={},options)=>{
 if(cmd==='chat_sessions_page')return {items:[session],total:1,hasMore:false,nextCursor:null};
 if(cmd==='chat_session_get'||cmd==='chat_session_create')return session;
 if(cmd==='chat_messages')return structuredClone(rows);
 if(cmd==='chat_status')return busy;
 if(cmd==='chat_running_sessions')return busy?[seed.id]:[];
 if(cmd==='chat_stop'){busy=false;return null;}
 if(cmd==='chat_session_update')return null;
 if(cmd==='chat_send'){
   busy=true;const id=typeof args.channel==='string'?Number(args.channel.split(':')[1]):args.channel.id;let index=0;emit=message=>(host as any).runCallback(id,{index:index++,message});
   add('user',args.payload.content);emit({type:'thinking',delta:'正在检查任务。'});
   use('failed','codex_spawn_agent',{cli:'codex',task:'失败尝试'});result('failed',{status:'failed'},true);
   for(let n=1;n<=3;n++){
     const task=`Codex 任务 ${n}`,toolId=`spawn-${n}`,agentId=`child-${n}`;
     use(toolId,'codex_spawn_agent',{cli:'codex',task,taskName:task});result(toolId,{cli:'codex',status:'completed',agentId});
     emit({type:'subagent',id:`codex-native:${agentId}`,cli:'codex',task,taskName:task,fullTask:task,parentToolCallId:toolId,status:'running'});
   }
   use('read','mcp__workbench__browser_snapshot',{value:'fixture'});
   return null;
 }
 return original(cmd,args,options);
};
(window as any).__b034={long:()=>{for(let n=4;n<=16;n++){const task=`Codex 长任务 ${n}`;use(`spawn-${n}`,'codex_spawn_agent',{cli:'codex',task,taskName:task,fixture:Array.from({length:50},(_,i)=>`参数行 ${i} - 保留原始数据`)});result(`spawn-${n}`,{cli:'codex',status:'completed',agentId:`child-${n}`});emit({type:'subagent',id:`codex-native:child-${n}`,cli:'codex',task,taskName:task,parentToolCallId:`spawn-${n}`,status:'running'});}},controller:()=>controller,active:()=>busy,advance:(ms:number)=>advance+=ms,progress:()=>emit({type:'thinking',delta:'已收到新进展。'}),finish:()=>{
 result('read',{ok:true});use('wait','codex_wait_agent',{targets:['child-1','child-2','child-3']});result('wait',{status:'completed'});
 for(let n=1;n<=3;n++)emit({type:'subagent',id:`codex-native:child-${n}`,cli:'codex',task:`Codex 任务 ${n}`,parentToolCallId:`spawn-${n}`,status:'done',output:'7'});
 add('assistant','完成');emit({type:'delta',delta:'完成'});busy=false;emit({type:'done'});
}};
createRoot(document.getElementById('root')!).render(<AppProvider><ToastProvider><div style={{height:'100vh'}}><ChatPanel className="wb-chat-panel" variant="workbench" height="100%" onController={next=>{controller=next;}}/></div></ToastProvider></AppProvider>);
