// BUG-031：真实消息组件＋合成数据。开发验证专用，不导入生产入口、不调用业务。
import React from "react";
import {createRoot} from "react-dom/client";
import {MessageList,mkMsg,fromChatMessage} from "@/modules/chat/MessageList";
import {installScrollbarReveal} from "@/components/scrollbar";
import "@/theme/tokens.css";
import "@/theme/base.css";
import "@/modules/chat/chat.css";
installScrollbarReveal();
const query=new URLSearchParams(location.search);
document.documentElement.dataset.theme=query.get("theme")==="dark"?"dark":"light";
const width=Number(query.get("w")||780);
const long=query.get("long")==="1";
const summary="**子智能体执行回报（平台记录）**\n\n以下为各子任务的实际回报；执行结束及产物交付分别核验。\n\n**Codex · 生成电影感对决图：执行已结束 · 交付待核验**\n\n无生图工具，未创建文件。\n\n**Claude · 生成海报：执行已结束 · 交付待核验**\n\n无生图工具，未创建文件。\n\n**Grok · 生成动画插画：执行失败**\n\nCLI 终止原因 cancelled。\n";
const host=fromChatMessage({id:"host",sessionId:"fixture",role:"assistant",content:long?summary.repeat(10):summary,metaJson:'{"kind":"subagentSummary","source":"host"}',createdAt:3,refsJson:null,gitContextJson:null});
const msgs=[
  mkMsg({id:"user",role:"user",content:"派发三个 CLI 子智能体生成图片并交付。",createdAt:1}),
  mkMsg({id:"process",role:"assistant",content:"已派发三个子任务。",createdAt:2}),host,
  ...(query.get("success")==="1"?[]:[fromChatMessage({id:"failure",sessionId:"fixture",role:"system",content:"模型未返回正文",metaJson:'{"kind":"turnFailure","turnId":"fixture"}',createdAt:4,refsJson:null,gitContextJson:null})]),
];
createRoot(document.getElementById("root")!).render(<div style={{width,maxWidth:"100%",margin:"20px auto",height:"85vh",display:"flex",flexDirection:"column",background:"var(--paper)",color:"var(--ink)"}}><MessageList msgs={msgs} visible/><textarea aria-label="验证草稿保持" defaultValue="保留草稿与选区"/></div>);
