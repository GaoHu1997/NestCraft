// 正式Composer/StatsBar及运行时控件，隔离合成数据；不调用Git、CLI或模型。
import React, { useState } from "react";
import { createRoot } from "react-dom/client";
import { AppProvider } from "@/store/app";
import { ToastProvider } from "@/components/ui";
import { ChatOverlayProvider, useChatOverlay } from "@/modules/chat/overlay";
import { Composer } from "@/modules/chat/Composer";
import { StatsBar, type StatsData } from "@/modules/chat/StatsBar";
import { ModelPicker } from "@/modules/chat/ModelPicker";
import type { ChatWorktreeStatus } from "@/api";
import { installScrollbarReveal } from "@/components/scrollbar";
import "@/theme/tokens.css";
import "@/theme/base.css";
import "@/modules/chat/chat.css";
import "@/modules/chat/chat-narrow.css";
import "@/modules/chat/chat-reading-column.css";

const q = new URLSearchParams(location.search);
document.documentElement.dataset.theme = q.get("theme") ?? "light";
installScrollbarReveal();
const path = 'C:\\示例\\栖造\\chat-worktrees\\60182b07\\checkout';
const stats: Record<string, StatsData> = {
  full: {rounds:12,steps:36,msgs:24,modelMs:null,toolMs:null,ttftMs:null,tps:24,tokensIn:6000,cacheRead:9000,tokensOut:7000,contextUsed:38400,contextLimit:128000},
  partial: {rounds:12,steps:null,msgs:24,modelMs:null,toolMs:null,ttftMs:null,tps:null,tokensIn:null,cacheRead:null,tokensOut:7000,contextUsed:38400,contextLimit:null},
  large: {rounds:128,steps:1024,msgs:256,modelMs:null,toolMs:null,ttftMs:null,tps:null,liveTps:36,liveEstimated:true,tokensIn:10000,cacheRead:990000,tokensOut:200000,contextUsed:123400,contextLimit:128000},
  empty: {rounds:null,steps:null,msgs:0,modelMs:null,toolMs:null,ttftMs:null,tps:null,tokensIn:null,cacheRead:null,tokensOut:null,contextUsed:null,contextLimit:null},
  zero: {rounds:0,steps:0,msgs:0,modelMs:0,toolMs:0,ttftMs:0,tps:0,tokensIn:0,cacheRead:0,tokensOut:0,contextUsed:0,contextLimit:128000},
};
// CR-101 / CR-146 继承规则：按可信字段显示组；消息数、用时与窗口上限不凭空生成入口。
Object.assign(stats, {
  sessionOnly: {...stats.empty, rounds:4},
  tokensOnly: {...stats.empty, tokensOut:7000},
  contextOnly: {...stats.empty, contextUsed:38400},
  metadataOnly: {...stats.empty, msgs:24, modelMs:18000, toolMs:9000, contextLimit:128000},
});
const branch = "feature/booking-idempotency";
const models = [{providerId:"fixture",providerName:"示例",protocol:"openai",modelRowId:"fixture-model",modelId:"GPT-6.1",displayName:"GPT-6.1",vision:false,defaultEffort:"high",efforts:{high:"high"},contextWindow:128000,maxTokens:8192}];
const branches = [branch,"main",...Array.from({length:24},(_,i)=>`feature/iteration-${i+1}`)].map((name,i)=>({name,current:i===0}));
function Panel() {
  const overlay = useChatOverlay();
  const [value,setValue] = useState("");
  const [scene,setScene] = useState(q.get("scenario") ?? "local");
  const [sample,setSample] = useState(q.get("stats") ?? "full");
  const [width,setWidth] = useState(Number(q.get("width") ?? 320));
  const [copy,setCopy] = useState("");
  const [error,setError] = useState("");
  const selected = ["draft","creating","ready","missing","failed"].includes(scene);
  const wt: ChatWorktreeStatus = {state:scene === "unsupported" ? "unsupported" : scene === "unavailable" ? "unavailable" : selected ? ["draft","creating","failed"].includes(scene) ? "planned" : scene as "ready"|"missing" : "local",
    canChange:["local","draft","failed"].includes(scene),path:["ready","missing"].includes(scene)?path:null,baseCommit:scene==="ready"?"4fa8c21":null,
    reason:scene==="unavailable"?"项目需要至少一条 Git 提交。":scene==="used"?"已开始的会话不能切换工作区，请新建会话。":scene==="missing"?"会话的 Worktree 已失效，请恢复原目录或新建会话。":null};
  const change = (s:string) => {overlay.close(false);setScene(s);setError("");};
  Object.assign(window,{cr146Probe:{setScene:change,setWidth,setSample,get value(){return value;},get copy(){return copy;}}});
  return <>
    <header style={{padding:12,fontSize:12,color:"var(--muted)"}}>正式组件 · 合成数据
      <select aria-label="场景" value={scene} onChange={e=>change(e.target.value)}>{["local","draft","creating","ready","missing","failed","used","unavailable","unsupported"].map(s=><option key={s}>{s}</option>)}</select>
      <select aria-label="统计" value={sample} onChange={e=>setSample(e.target.value)}>{Object.keys(stats).map(s=><option key={s}>{s}</option>)}</select>
    </header>
    <div className="chat-panel" ref={overlay.scopeRef} style={{width,maxWidth:"calc(100vw - 24px)",margin:"20px auto",height:620}}>
      <div style={{flex:1}} />
      <div className="chat-composer-wrap">
        <div className="chat-composer-input">
          <Composer scopeKey="cr146-fixture" sessions={[]} value={value} onChange={setValue} streaming={scene==="creating"} disabled={scene==="creating"}
            hat={{gitStatus:scene==="ready"?{state:"detached",branch:null,headOid:"4fa8c21"}:{state:"ready",branch,headOid:"4fa8c21"},branches,worktree:wt,creating:scene==="creating",locked:scene==="creating",
              onWorktreeChange:next=>change(next?"draft":"local"),onCopyWorktree:setCopy}}
            onStop={()=>change("draft")} onSend={async()=>{if(scene==="missing"){setError("目录失效，草稿已保留。");return false;}if(scene==="failed"){change("draft");setError("创建失败，草稿已保留。");return false;}setValue("");change(selected?"ready":"used");return true;}}
            runner="platform" renderControls={({add,send})=><ModelPicker addControl={add} sendControl={send} runner="platform" cliId={null} providerId="fixture" modelId="GPT-6.1" effort="high" cliCandidates={[]}
              models={models} permissionId="limited" platformPermission="limited" onChange={()=>{}} onRuntimeChange={()=>{}} onPlatformPermissionChange={()=>{}}/>}/>
        </div>
        <StatsBar data={stats[sample] ?? stats.empty}/>
        {error&&<p role="alert">{error}</p>}
      </div>
    </div>
  </>;
}
createRoot(document.getElementById("root")!).render(<AppProvider><ToastProvider><ChatOverlayProvider><Panel/></ChatOverlayProvider></ToastProvider></AppProvider>);
