import React from "react";
import {createRoot} from "react-dom/client";
import {SettingsCenter} from "../src/modules/settings";
import {AppProvider} from "../src/store/app";
import { ToastProvider } from "../src/components/ui";
import "../src/theme/tokens.css";
import "../src/theme/base.css";
import "../src/theme/workbench.css";
import "../src/theme/icons.css";
import "../src/theme/cr044.css";
import "../src/theme/cr051.css";
import "../src/theme/cr051-v6.css";
import "../src/modules/settings/settings.css";

import {installScrollbarReveal} from "../src/components/scrollbar";
import {installDesignPreview} from "../src/smoke/design-preview";
await installDesignPreview();
const native=window.__TAURI_INTERNALS__!;
const original=native.invoke.bind(native);
let cancelled=false;
const attr=(name:string)=>{
 const base={schemaVersion:2,consistency:"unknown",claimedFamily:"openai",executionState:"complete",attributionState:"ranked",validSamples:3,reference:{version:"fp-20261201",modelCount:78,sourceTier:"C",collectedAt:"2026-12-01"},reasonCodes:["REJECTION_UNVALIDATED"],note:"仅库内排名，库外识别与身份归因尚未独立验证。",candidates:[{name:"gpt-6.2-sol",family:"openai",rankScore:2.18,probability:.83},{name:"gpt-6.2-astra",family:"openai",rankScore:1.35,probability:.14}]};
 const cases:Record<string,any>={ranked:base,partial:{...base,executionState:"partial",validSamples:2,note:"样本不足：2 / 3 条有效；仅展示部分排名，无校准概率。",candidates:base.candidates.map(c=>({...c,probability:null}))},http:{...base,executionState:"failed",attributionState:"unavailable",validSamples:0,candidates:[],note:"接口拒绝采样参数，未生成候选；请核对接口兼容性。"},empty:{...base,executionState:"failed",attributionState:"unavailable",validSamples:0,candidates:[],note:"接口没有返回可见数字，无法归因。"},baseline:{...base,attributionState:"unavailable",candidates:[],note:"参考数据版本校验失败，已停止归因。"},ambiguous:{...base,attributionState:"ambiguous",note:"多条样本的首选候选不一致，无法接受身份归因。"},cancelled:{...base,executionState:"cancelled",validSamples:1,candidates:[],note:"指纹采样已停止；其余探针结果已保留。"},legacy:{consistency:"unknown",claimedFamily:"openai",candidates:[],note:"历史旧版"}};
 return cases[name]||base;
};
const items=Array.from({length:20},(_,i)=>({code:`P${i+1}`,name:i===19?"行为指纹与归因":`探针 ${i+1}`,status:i===19?"na":"pass",note:"合成场景，仅用于界面验证",ms:80}));
const report=(scene:string)=>({id:scene,historyId:scene,providerId:"p",providerName:"TierFlow",modelId:"gpt-6.2-sol",modelDisplayName:"GPT",protocol:"openai",score:100,grade:"S",verdict:"真实",channel:"聚合中转",summary:"合成设计样例；不代表真实模型检测。",durationMs:12000,items,attribution:attr(scene),createdAt:1700000000000});
const history=Object.keys({ranked:1,partial:1,http:1,empty:1,baseline:1,ambiguous:1,cancelled:1,legacy:1}).map(report);
native.invoke=async(cmd,args)=>{
 if(cmd==="provider_list")return [{id:"p",name:"TierFlow",protocol:"openai",disabled:false,keys:[],endpoints:[],models:[{id:"m",providerId:"p",modelId:"gpt-6.2-sol",displayName:"GPT",imageGen:false,text:true,vision:false,efforts:{},sortOrder:0}]}];
 if(cmd==="model_probe_history_list")return history;
 if(cmd==="model_probe_cancel_fingerprint"){cancelled=true;return true;}
 if(cmd==="model_probe_run"){
  cancelled=false;const a=args as any;const ch=a.channel;let id=typeof ch==="string"?Number(ch.split(":")[1]):ch.id;let index=0;
  const emit=(message:any)=>native.runCallback(id,{index:index++,message});
  emit({type:"probe",index:19,phase:"running",code:"P20",name:"行为指纹与归因"});
  await new Promise(r=>setTimeout(r,500));emit({type:"fingerprint",completed:1,valid:1});
  for(let i=0;i<15&&!cancelled;i++)await new Promise(r=>setTimeout(r,100));
  emit({type:"probe",index:19,phase:"settled",status:"na",code:"P20",name:"行为指纹与归因",note:"合成完成",ms:100});
  return report(cancelled?"cancelled":"ranked");
 }
 return original(cmd,args);
};
installScrollbarReveal();
createRoot(document.getElementById("root")!).render(<AppProvider><ToastProvider><SettingsCenter initialTab="probe" onOpenTab={()=>{}} onClose={()=>{}}/></ToastProvider></AppProvider>);
