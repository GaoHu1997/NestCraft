// BUG-024：真实ChatPanel + 受限内存IPC夹具；不进入生产入口，无真实CLI或用户数据。
import React,{useState} from "react";
import {createRoot} from "react-dom/client";
import {ChatPanel} from "@/modules/chat/ChatPanel";
import {ToastProvider} from "@/components/ui";
import {installDesignPreview} from "@/smoke/design-preview";
import {AppProvider} from "@/store/app";
import * as api from "@/api";
import {installScrollbarReveal} from "@/components/scrollbar";
import "@/theme/tokens.css";import "@/theme/base.css";
await installDesignPreview();installScrollbarReveal();
const internals=window.__TAURI_INTERNALS__!;const original=internals.invoke.bind(internals);
const meta=await api.chatSessionCreate({runner:"cli",cliId:"codex"});
let currentScene="stopped",long=false;
const msg=()=>[{id:"u1",sessionId:meta.id,role:"user",content:"逆向代码到史诗、特性和用户故事",createdAt:1},{id:"a1",sessionId:meta.id,role:"assistant",content:long?Array.from({length:35},(_,i)=>`${i+1}. 保留已有对话内容，继续整理需求。`).join("\n\n"):"我先读取文档索引和既有任务记录。\n\n[已停止]",createdAt:2}];
internals.invoke=async(cmd,args,options)=>{
 const target={...meta,messageCount:2,binding:currentScene==="recovered"?{state:"native",reasonCode:null,refFingerprint:"fixture",expectedRevision:1}:{state:"freshPending",reasonCode:"REF_MISSING",refFingerprint:null,expectedRevision:0}};
 if(cmd==="chat_sessions_page")return{items:[target],total:1,hasMore:false,nextCursor:null};
 if(cmd==="chat_sessions")return[target];if(cmd==="chat_session_get")return target;if(cmd==="chat_messages")return msg();
 if(cmd==="chat_send")throw Error("BINDING_FRESH_REQUIRED|REF_MISSING|0|引用缺失");
 return original(cmd,args,options);
};
function Harness(){const[key,setKey]=useState(0);const scene=(name:string)=>{currentScene=name;setKey(k=>k+1);};return <><div style={{padding:12,display:"flex",gap:8}}><span>BUG-024 · 正式组件隔离验证</span><button onClick={()=>document.documentElement.dataset.theme=document.documentElement.dataset.theme==="dark"?"light":"dark"}>浅色 / 深色</button>{["stopped","recovered","unavailable"].map(s=><button data-scene={s} key={s} onClick={()=>scene(s)}>{s}</button>)}<button id="long" onClick={()=>{long=true;setKey(k=>k+1)}}>长消息</button></div><main style={{maxWidth:700,margin:"24px auto",height:540}}><ChatPanel key={key} height="540px"/></main></>}
createRoot(document.getElementById("root")!).render(<AppProvider><ToastProvider><Harness/></ToastProvider></AppProvider>);
