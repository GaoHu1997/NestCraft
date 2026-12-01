// CR-124：正式组件 + 合成内存 IPC。仅验证入口，无模型、文件或生产业务执行。
import React,{useState} from "react";
import {createRoot} from "react-dom/client";
import {ChatPanel,type ChatController} from "@/modules/chat/ChatPanel";
import {SessionHistoryList} from "@/modules/chat/SessionList";
import {restoreComposerDraft} from "@/modules/chat/Composer";
import {ToastProvider} from "@/components/ui";
import {installDesignPreview} from "@/smoke/design-preview";
import {AppProvider} from "@/store/app";
import * as api from "@/api";
import {installScrollbarReveal} from "@/components/scrollbar";
import "@/theme/tokens.css";import "@/theme/base.css";
import "@/modules/workbench/workbench.css";
await installDesignPreview();installScrollbarReveal();
const internals=window.__TAURI_INTERNALS__!,original=internals.invoke.bind(internals);
const seed=await api.chatSessionCreate({runner:"cli",cliId:"codex"});
let scene="draft",serial=0,unavailable=false,busy=false,unsaved=false;
let sessions:api.SessionMeta[]=[],messages=new Map<string,api.ChatMessage[]>();
const mk=(role:string,content:string,meta:object={},at=2):api.ChatMessage=>({id:`m${++serial}`,sessionId:seed.id,role,content,createdAt:at,metaJson:JSON.stringify(meta),refsJson:null,gitContextJson:null});
const error="模型服务拒绝了本次请求，请检查模型配置后重试。";
function reset(name:string){scene=name;serial=0;unavailable=false;unsaved=false;messages=new Map();sessions=[{...seed,id:seed.id,title:name==="draft"?"新会话":"读取演示技能",draft:name==="draft"?"保留这段未发送草稿":"",messageCount:name==="draft"?0:6,runner:"cli",cliId:"codex"}];
 if(name!=="draft")messages.set(seed.id,[mk("user","读取演示技能并说明结果",{},1),mk("assistant","我先读取技能说明。"),mk("tool_use","mcp__workbench__read_skill",{toolId:"t1",input:'{"name":"demo"}'}),mk("tool_result","已读取演示技能。",{toolId:"t1",isError:false}),mk("assistant","已取得技能说明，正在整理结果。"),mk("system",error,{kind:"turnFailure",isError:true})]);
 if(name==="long"){
  messages.get(seed.id)!.splice(5,0,mk("assistant",Array.from({length:45},(_,i)=>`历史消息 ${i+1}：失败后仍保留已经完成的工具记录。`).join("\n\n")),mk("tool_use","mcp__workbench__read_file",{toolId:"long",input:'{"path":"demo"}'}),mk("tool_result",Array.from({length:60},(_,i)=>`结果 ${i+1}：已保存。`).join("\n"),{toolId:"long",isError:false}));
  sessions.push(...Array.from({length:35},(_,i)=>({...sessions[0],id:`old-${i}`,title:`已保存的会话 ${i+1}`,updatedAt:i,messageCount:1})));
 }
}
reset("draft");
internals.invoke=async(cmd,args:any={},options)=>{
 const sid=args.sessionId??args.id??seed.id;
 if(cmd==="chat_sessions_page")return{items:sessions.filter(s=>!args.keyword||s.title.includes(args.keyword)),total:sessions.length,hasMore:false,nextCursor:null};
 if(cmd==="chat_sessions")return sessions;
 if(cmd==="chat_session_get")return{...sessions.find(s=>s.id===sid)!};
 if(cmd==="chat_messages"){if(unavailable)throw Error("暂时无法加载会话，请重试。");return structuredClone(messages.get(sid)??[]);}
 if(cmd==="chat_status")return busy;
 if(cmd==="chat_running_sessions")return[];
 if(cmd==="chat_session_create"){
  const found=sessions.find(s=>!(messages.get(s.id)?.length));if(found)return{...found};
  const row={...seed,id:`new-${++serial}`,title:"新会话",draft:"",runner:args.runner??"platform",messageCount:0};sessions.unshift(row);return{...row};
 }
 if(cmd==="chat_session_update"){const s=sessions.find(s=>s.id===sid)!;for(const k of ["draft","title","runner","cliId","modelId","unread"])if(args[k]!=null)(s as any)[k]=args[k];return null;}
 if(cmd==="chat_send"){
  const p=args.payload,channel=args.channel,id=typeof channel==="string"?Number(channel.split(":")[1]):channel.id;let index=0;
  const emit=(message:any)=>(internals as any).runCallback(id,{index:index++,message});busy=true;
  messages.set(p.sessionId,[mk("user",p.content,{},1)]);
  setTimeout(()=>{emit({type:"delta",delta:"已产生但尚未保存的输出"});emit({type:"toolUse",toolId:"send-tool",name:"mcp__workbench__read_skill",inputJson:"{}"});emit({type:"toolResult",toolId:"send-tool",content:"已读取演示技能。",isError:false});busy=false;emit({type:"error",message:unsaved?"回复保存失败，流式内容保留但未持久化":error,persisted:!unsaved});},100);
  return null;
 }
 return original(cmd,args,options);
};
let controller:ChatController|null=null;
(window as any).__cr124={state:()=>({scene,sessions,messages:[...messages],currentId:controller?.currentId}),controller:()=>controller,setUnavailable:(v:boolean)=>unavailable=v,setUnsaved:(v:boolean)=>unsaved=v,
 seedExtras:()=>restoreComposerDraft(`chat:::${seed.id}`,[{kind:"file",objectId:"README.md",display:"README.md"}],[{name:"合成图片.png",mime:"image/png",byteSize:68,imageBase64:"iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+a6GkAAAAASUVORK5CYII="}])};
function Harness(){const[key,setKey]=useState(0);const[c,setC]=useState<ChatController|null>(null);
 const choose=(name:string)=>{reset(name);setKey(k=>k+1);};
 return <><style>{`.fixture-bar{display:flex;gap:8px;flex-wrap:wrap;padding:8px;font-size:12px}.fixture-main{display:flex;max-width:1180px;height:720px;margin:12px auto;border:1px solid var(--line)}.fixture-history{width:240px;position:relative;flex-shrink:0}.fixture-history .wb-history{position:relative;inset:auto;width:100%;height:100%}.fixture-chat{flex:1;min-width:0}@media(max-width:600px){.fixture-history{display:none}.fixture-main{height:740px;margin:0}}`}</style><div className="fixture-bar"><strong>CR-124 正式组件隔离验证</strong>{["draft","failure","long"].map(s=><button data-scene={s} key={s} onClick={()=>choose(s)}>{s}</button>)}<button id="reopen" onClick={()=>setKey(k=>k+1)}>重开会话</button></div><main className="fixture-main"><aside className="fixture-history wb-hist">{c&&<SessionHistoryList items={c.sessions} currentId={c.currentId} runningIds={c.runningIds} total={c.total} hasMore={c.hasMore} loading={c.loading} error={c.error} keyword={c.keyword} onNew={c.newSession} onSwitch={c.openSession} onLoadMore={c.loadMore} onSearch={c.search} onShowAll={c.showAll} onRetry={c.retry} onDelete={c.remove} onCopyId={c.copyId} onFork={c.fork} onPin={c.pin} onRename={c.rename}/>}</aside><section className="fixture-chat wb-conv"><ChatPanel className="wb-chat-panel" key={key} variant="workbench" height="100%" onController={React.useCallback((next:ChatController|null)=>{controller=next;setC(next)},[])}/></section></main></>;
}
createRoot(document.getElementById("root")!).render(<AppProvider><ToastProvider><Harness/></ToastProvider></AppProvider>);
