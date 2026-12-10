// CR-148: actual ChatPanel and selectors with in-memory IPC only. No real services or data.
import React, { useState } from 'react';
import { createRoot } from 'react-dom/client';
import { ChatPanel, type ChatController } from '@/modules/chat/ChatPanel';
import { ToastProvider } from '@/components/ui';
import { AppProvider } from '@/store/app';
import { installDesignPreview } from '@/smoke/design-preview';
import { installScrollbarReveal } from '@/components/scrollbar';
import * as api from '@/api';
import '@/theme/tokens.css';
import '@/theme/base.css';
import '@/modules/workbench/workbench.css';
document.getElementById('test-errors')!.textContent='正在初始化合成IPC…';
await installDesignPreview();
installScrollbarReveal();
document.getElementById('test-errors')!.textContent='正在读取合成会话…';
const internals=window.__TAURI_INTERNALS__!, original=internals.invoke.bind(internals);
const seed=await api.chatSessionCreate({runner:'cli',cliId:'codex'});
const sessions=[{...seed,title:'输入与工具隔离测试',draft:'',runner:'cli' as const,cliId:'codex',permissionMode:'auto'}];
const messages=new Map<string,api.ChatMessage[]>();
let scenario='slow', active=false, serial=0, opened=false, controller:ChatController|null=null;
const observations:unknown[]=[];
internals.invoke=async(command,args:any={},options)=>{
  const sid=args.sessionId??args.id??seed.id;
  if(command==='chat_sessions_page')return{items:sessions,total:sessions.length,hasMore:false,nextCursor:null};
  if(command==='chat_sessions')return sessions;
  if(command==='chat_session_get')return{...(sessions.find(session=>session.id===sid)??sessions[0])};
  if(command==='chat_messages')return structuredClone(messages.get(sid)??[]);
  if(command==='chat_status')return active;
  if(command==='chat_running_sessions')return[];
  if(command==='chat_session_update'){const session=sessions.find(session=>session.id===sid)!;for(const key of ['draft','title','cliId','providerId','modelId','effort','runner'])if(args[key]!==undefined)(session as any)[key]=args[key];return null;}
  if(command==='chat_session_create')return{...sessions[0]};
  if(command==='chat_session_generate_title')return{...sessions[0]};
  if(command==='chat_abort'){active=false;return null;}
  if(command==='chat_send'){
    const payload=args.payload,channel=args.channel,id=typeof channel==='string'?Number(channel.split(':')[1]):channel.id;let index=0;
    const send=(message:any)=>(internals as any).runCallback(id,{index:index++,message});
    const generation=++serial;observations.push({kind:'send-entered',generation,text:payload.content,at:performance.now()});
    await new Promise(resolve=>setTimeout(resolve,1600));
    if(scenario==='reject'){observations.push({kind:'rejected',generation,at:performance.now()});throw Error('合成启动拒绝：CLI初始化未就绪');}
    active=true;
    messages.set(sid,[{id:`fixture-user-${generation}`,sessionId:sid,role:'user',content:payload.content,createdAt:Date.now(),metaJson:null,refsJson:null,gitContextJson:null}]);
    send({type:'turnAccepted',userMessageId:`fixture-user-${generation}`});
    send({type:'turnStarted',turnId:`fixture-turn-${generation}`,startedAt:Date.now()});
    setTimeout(()=>{
      const content='此处是正式组件的合成模型输出；子代理由原生隔离测试另行核验。';
      send({type:'delta',delta:content});active=false;
      messages.get(sid)!.push({id:`fixture-assistant-${generation}`,sessionId:sid,role:'assistant',content,createdAt:Date.now(),metaJson:JSON.stringify({isFinal:true,finalSource:'model'}),refsJson:null,gitContextJson:null});
      send({type:'done',turnId:`fixture-turn-${generation}`,workDurationMs:50,finalMessageId:`fixture-assistant-${generation}`,finalSource:'model'});
    },60);
    return null;
  }
  return original(command,args,options);
};
(window as any).__cr148={state:()=>({scenario,active,observations,currentId:controller?.currentId,sessions,messages:[...messages]}),controller:()=>controller};
function Harness(){
  const [key,setKey]=useState(0);
  return <><style>{`.fixture-bar{display:flex;gap:8px;padding:10px;flex-wrap:wrap;font-size:12px}.fixture-chat{max-width:900px;height:680px;margin:0 auto;border:1px solid var(--line);border-radius:12px;overflow:hidden}@media(max-width:600px){.fixture-chat{height:740px;margin:0 8px}.fixture-bar{font-size:11px}}`}</style>
    <header className="fixture-bar"><strong>CR-148 正式组件隔离验证</strong><button onClick={()=>scenario='slow'}>慢启动</button><button onClick={()=>scenario='reject'}>启动拒绝</button><button onClick={()=>{const theme=document.documentElement.dataset.theme;document.documentElement.dataset.theme=theme==='dark'?'light':'dark';}}>切换主题</button><button onClick={()=>{opened=false;setKey(value=>value+1);}}>重开组件</button></header>
    <main className="fixture-chat wb-conv"><ChatPanel key={key} className="wb-chat-panel" variant="workbench" height="100%" onController={React.useCallback((next:ChatController|null)=>{controller=next;if(next&&!opened){opened=true;void next.openSession(sessions[0]);}},[])}/></main></>;
}
document.getElementById('test-errors')!.textContent='正式组件已加载（合成IPC）';
createRoot(document.getElementById('root')!).render(<AppProvider><ToastProvider><Harness/></ToastProvider></AppProvider>);
