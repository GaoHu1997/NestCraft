import React, {useEffect,useState} from "react";
import {createRoot} from "react-dom/client";
import {ChatPanel, type ChatController} from "../src/modules/chat/ChatPanel";
import {ModelPicker} from "../src/modules/chat/ModelPicker";
import {ChatOverlayProvider,useChatOverlay} from "../src/modules/chat/overlay";
import {AppProvider} from "../src/store/app";
import {ToastProvider} from "../src/components/ui";
import {installDesignPreview} from "../src/smoke/design-preview";
import {installScrollbarReveal} from "../src/components/scrollbar";
import type {ChatMessage,SessionMeta,SdkState} from "../src/api";
import "../src/theme/tokens.css";
import "../src/theme/base.css";
import "../src/theme/workbench.css";

// 生产 ChatPanel，隔离合成 IPC；保留原历史身份、消息和草稿，禁止测试触发实际执行。
await installDesignPreview();
installScrollbarReveal();
const query=new URLSearchParams(location.search), time=Date.now();
document.documentElement.dataset.theme=query.get("theme")==="dark"?"dark":"light";
const retired:SessionMeta={id:"cr139-retired-session",projectId:null,serverId:null,title:"已退役执行器的历史会话",cliId:"zcode",providerId:null,modelId:null,effort:null,draft:"原会话中保留的草稿",unread:null,createdAt:time-3000,updatedAt:time,messageCount:2,runner:"cli",sessionRole:"ordinary",permissionMode:"default"};
const messages:ChatMessage[]=[{id:"history-user",sessionId:retired.id,role:"user",content:"记录这个项目的验收结果。",metaJson:null,refsJson:null,gitContextJson:null,createdAt:time-2000},{id:"history-assistant",sessionId:retired.id,role:"assistant",content:"历史正文仍可查看。前次验收结果已记录。",metaJson:null,refsJson:null,gitContextJson:null,createdAt:time-1000}];
const trace:{command:string,args:unknown}[]=[];
const host=window.__TAURI_INTERNALS__!, invoke=host.invoke.bind(host);
host.invoke=async(command,args:any={},options)=>{
 if(["chat_send","chat_session_update","chat_session_create","chat_session_fork"].includes(command))trace.push({command,args:structuredClone(args)});
 switch(command){
 case "chat_sessions_page":return {items:[retired],total:1,hasMore:false,nextCursor:null};
 case "chat_session_get":return structuredClone(retired);
 case "chat_messages":return structuredClone(messages);
 case "chat_running_sessions":return [];
 case "chat_status":return false;
 case "chat_session_update":return null;
 case "chat_send":throw new Error("隔离夹具拒绝任何实际发送");
 default:return invoke(command,args,options);
 }
};
const evidence={trace,retired:()=>structuredClone(retired),current:()=>null as string|null};
(window as any).__cr139Chat=evidence;
function Harness(){
 const [controller,setController]=useState<ChatController|null>(null);
 useEffect(()=>{if(controller&&!controller.currentId)controller.openSession(retired);evidence.current=()=>controller?.currentId??null;},[controller]);
 return <main style={{height:"100vh",width:"100vw",display:"flex",flexDirection:"column"}}><ChatPanel className="wb-chat-panel" variant="workbench" height="100%" onController={setController}/></main>;
}
function RuntimeLogoHarness(){
 const overlay=useChatOverlay();
 const candidates:SdkState[]=[["mimo","@mimo-ai/cli","0.1.18"],["kimi","@moonshot-ai/kimi-code","2.9.1"],["dsh","@deepseek-ai/dsh","0.2.2-rc.5"]].map(([id,pkg,version])=>({id,package:pkg,version,path:null,enabled:true,installState:"installed"}));
 return <div ref={overlay.scopeRef} className="chat-panel" style={{position:"absolute",bottom:12,right:16,width:"min(620px,calc(100vw - 32px))",padding:12}}><div className="chat-tools"><ModelPicker cliId="kimi" permissionId="default" modelId={null} providerId={null} effort={null} models={[]} cliCandidates={candidates} onChange={()=>{}} onRuntimeChange={()=>{}}/></div></div>;
}
createRoot(document.getElementById("root")!).render(<AppProvider><ToastProvider>{query.get("fixture")==="runtime-logo"?<ChatOverlayProvider><RuntimeLogoHarness/></ChatOverlayProvider>:<Harness/>}</ToastProvider></AppProvider>);
