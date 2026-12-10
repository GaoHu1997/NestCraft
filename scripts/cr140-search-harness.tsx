import React from "react";
import {createRoot} from "react-dom/client";
import {SettingsSearch} from "../src/modules/settings/SettingsSearch";
import {ToastProvider} from "../src/components/ui";
import {installScrollbarReveal} from "../src/components/scrollbar";
import "../src/theme/tokens.css";
import "../src/theme/base.css";
import "../src/theme/workbench.css";
import "../src/modules/settings/settings.css";
const config={engines:["bing","ddg","tavily"],allEngines:["bing","ddg","tavily"],timeout:20,maxResults:10,cacheTtl:5,safeSearch:"off",market:"zh-CN",webFetch:true,tavilyBase:"https://api.tavily.com",hasTavilyKey:true};
const fixed=new URLSearchParams(location.search).get("fixture")==="partial";
const state={calls:[] as string[],saves:0,active:0,maxActive:0,delay:900};
(window as any).__searchHarness=state;
(window as any).__TAURI_INTERNALS__={invoke:async(cmd:string,args:any)=>{
 if(cmd==="search_config_get")return structuredClone(config);
 if(cmd==="search_config_set"){state.saves++;return null;}
 if(cmd==="search_engine_test"){
 state.calls.push(args.engine);state.active++;state.maxActive=Math.max(state.maxActive,state.active);
 await new Promise(r=>setTimeout(r,fixed?1:state.delay));state.active--;
 return args.engine==="ddg"?{engine:"ddg",ok:false,failureClass:"bot-wall",message:fixed?"被反爬拦截，请稍后重试":"被反爬拦截，请稍后重试"}:{engine:args.engine,ok:true,count:fixed&&args.engine==="bing"?10:8,elapsedMs:fixed?(args.engine==="bing"?820:1360):900,message:"成功"};
 }
 throw Error("未定义夹具命令："+cmd);
}};
document.documentElement.dataset.theme=new URLSearchParams(location.search).get("theme")==="dark"?"dark":"light";
installScrollbarReveal();
const root=createRoot(document.getElementById("root")!);
const app=<ToastProvider><dialog open className="set-modal" style={{position:"relative",margin:"80px auto",maxHeight:"calc(100vh - 110px)"}}><div className="set-shell"><nav className="set-nav" style={{width:224}}><div className="set-user"><span className="set-avatar">林</span><div><b>林澈</b><span>本机账户</span></div></div><div className="set-nav-list">{["通用","模型管理","模型路由","模型检测","SDK 与 CLI","能力管理"].map(t=><button className={"set-nav-btn "+(t==="能力管理"?"active":"")} key={t}>{t}</button>)}</div></nav><section className="set-body"><div className="set-head"><h2>能力管理</h2></div><div className="set-scroll"><div className="set-tabs" role="tablist">{["Skill","MCP","Tools","搜索"].map(t=><button role="tab" aria-selected={t==="搜索"} key={t}>{t}</button>)}</div><SettingsSearch/></div></section></div></dialog></ToastProvider>;
root.render(app);
(window as any).__searchUnmount=()=>root.unmount();

if(fixed){ const timer=setInterval(()=>{const button=document.querySelector<HTMLButtonElement>("#test-all");if(button){clearInterval(timer);button.click();}},20); }
