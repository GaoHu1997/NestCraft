import React from 'react';
import {createRoot} from 'react-dom/client';
import {SettingsSdk} from '../src/modules/settings/SettingsSdk';
import {trackJob, recordInstant} from '../src/modules/settings/sdkTaskTracker';
import {ToastProvider} from '../src/components/ui';
import {installScrollbarReveal} from '../src/components/scrollbar';
import '../src/theme/tokens.css';import '../src/theme/base.css';import '../src/theme/icons.css';
import '../src/theme/workbench.css';import '../src/modules/settings/settings.css';

// 生产组件隔离验证：所有 IPC、任务及凭据均为合成回执，不安装软件或访问真实模型。
const query=new URLSearchParams(location.search),fixture=query.get('fixture')||'ready';
const ids=['claude','codex','grok','mimo','kimi','dsh'];
const names:Record<string,string>={claude:'Claude Code',codex:'Codex',grok:'Grok CLI',mimo:'MiMo Code',kimi:'Kimi Code',dsh:'DSH'};
const versions:Record<string,string>={claude:'2.1.318',codex:'0.166.0',grok:'0.1.4',mimo:'0.1.18',kimi:'2.9.1',dsh:'0.2.2-rc.5'};
const pkgs:Record<string,string>={claude:'@anthropic-ai/claude-code',codex:'@openai/codex',grok:'@xai-official/grok',mimo:'@mimo-ai/cli',kimi:'@moonshot-ai/kimi-code',dsh:'@deepseek-ai/dsh'};
const installed=Object.fromEntries(ids.map(id=>[id,ids.indexOf(id)<3||!['missing','node-low','source-unavailable'].includes(fixture)]));
const enabled=Object.fromEntries(ids.map(id=>[id,installed[id]]));
const settings=new Map<string,string>();settings.set('npmRegistry','https://registry.npmjs.org');
const model=(id:string,fast=false)=>({providerId:'demo-'+id,providerName:names[id],modelId:id+(fast?'-fast':'-chat'),displayName:names[id]+(fast?' 快速模型':' 对话模型'),protocol:'openai',modelRowId:'row-'+id+(fast?'-fast':''),vision:false,contextWindow:128000,maxTokens:8192,efforts:fast?{}:{low:'low',medium:'medium',high:'high'},defaultEffort:fast?null:'medium',modelApis:['openai-chat-completions']});
const models=fixture==='empty'?[]:ids.flatMap(id=>[model(id),model(id,true)]);
for(const id of ids)settings.set('cli.preferences.'+id,JSON.stringify({route:{fallback:{model:'demo-'+id+'/'+id+'-chat',effort:'medium'},slots:[]},permission:'default'}));
const owned=(id:string)=>fixture!=='external';
const stateOf=(id:string)=>({id,package:pkgs[id],enabled:enabled[id],installState:installed[id]?'installed':'not-installed',version:installed[id]?versions[id]:null,path:installed[id]?`C:\\Demo Tools\\${names[id]}\\${id+'.cmd'}`:null});
const instanceOf=(id:string)=>installed[id]?{instanceId:'instance-'+id,executorId:id,path:stateOf(id).path,entryKind:'nodeScript',nodePath:'C:\\Demo Tools\\node.exe',packageVersion:versions[id],entryHash:'fixture-entry-hash',version:versions[id],platform:'windows',arch:'x86_64',profile:id==='dsh'?'acp':'workbench',configurationScope:'isolated-demo',installSource:owned(id)?'platformManaged':'userManaged',platformOwned:owned(id),checkedAt:Date.now()}:null;
const readinessOf=(id:string)=>({executorId:id,instanceId:installed[id]?'instance-'+id:null,revision:1,nodeReady:fixture!=='node-low',nodeReason:fixture==='node-low'?'要求 Node.js ≥ 24.9.0；请更新 Node 后重新检测。':null,enabled:enabled[id],install:installed[id]?'detected':'missing',adapter:'unverified',auth:'unknown',provider:'unknown',reasonCodes:['adapterUnverified'],checkedAt:Date.now(),instance:instanceOf(id)});
const descriptorOf=(id:string)=>({id,displayName:names[id],installChannels:[{kind:'managedNpm',package:pkgs[id]||null,officialUrl:'https://example.invalid/official',pinnedVersion:null,minimumNode:id==='dsh'?'24.9.0':id==='kimi'?'22.19.0':'20.10.0',prerelease:id==='dsh'}],binaryCandidates:[id],adapterKey:'acp',supportedSurfaces:['ordinaryChat'],testedVersionRanges:[]});
const permissions=(id:string)=>[{id:'default',nativeId:id==='kimi'?'default':id==='dsh'?'':'build',name:'逐次审批',description:'需要授权的操作由你逐次批准。'}];
const capabilityOf=(id:string)=>({schemaVersion:1,executorId:id,controlProtocol:'acp',availableForChat:false,reasonCodes:['adapterUnverified'],features:{},modelApis:[],permissions:[],configurationModelApis:['openai-chat-completions'],configurationModels:models.filter(m=>m.providerId==='demo-'+id),configurationPermissions:permissions(id)});
const jobs=new Map<string,any>();let jobSequence=0,mountGeneration=0;
const trace:{cmd:string,args:any}[]=[];
const harness:any={trace,settings:()=>Object.fromEntries(settings),fixture,states:()=>ids.map(stateOf),resetTrace:()=>trace.splice(0),jobs:()=>[...jobs.values()]};
harness.beginJob=async(sdkId:string,kind:'install'|'uninstall')=>{
 const id='controlled-job-'+(++jobSequence);
 jobs.set(id,{id,sdkId,kind,phase:'queued',logs:Array.from({length:100},(_,index)=>`合成安装日志 ${index+1}`),updatedAt:Date.now(),error:null});
 await trackJob(sdkId,id,kind,kind==='install'?versions[sdkId]:null);
};
harness.recordRefresh=()=>recordInstant('grok','refresh');
(window as any).__cr139Sdk=harness;
(window as any).__TAURI_INTERNALS__={invoke:async(cmd:string,args:any={})=>{
 trace.push({cmd,args:structuredClone(args)});
 switch(cmd){
 case 'get_setting':return settings.get(args.key)??null;
 case 'set_setting':settings.set(args.key,args.value);return null;
 case 'model_candidates':return models;
 case 'sdk_snapshot':return {states:ids.map(stateOf),checkedAt:Date.now(),catalogVersion:'executor-catalog-v1',descriptors:ids.map(descriptorOf),readiness:['mimo','kimi','dsh'].map(readinessOf)};
 case 'sdk_detect_one':if(args.configuredPath?.includes('missing'))throw new Error('入口不存在（合成回执）');return stateOf(args.sdkId);
 case 'executor_capability_snapshot':return capabilityOf(args.executorId);
 case 'sdk_versions':if(fixture==='source-unavailable'&&args.sdkId==='kimi')throw new Error('官方发行源暂不可用');return args.sdkId==='dsh'?(args.channel==='prerelease'?['0.2.2-rc.5','0.2.2-rc.4','0.2.2-rc.3']:[]):args.sdkId==='mimo'?['0.1.18','0.1.17','0.1.16']:args.sdkId==='kimi'?['2.9.1','2.9.0']:[versions[args.sdkId]];
 case 'sdk_set_enabled':enabled[args.sdkId]=args.enabled;return null;
 case 'sdk_run_job':{
  const id='demo-job-'+(++jobSequence),job={id,sdkId:args.sdkId,kind:args.kind,phase:'running',logs:['开始处理（合成任务）'],updatedAt:Date.now(),error:null};jobs.set(id,job);
  setTimeout(()=>{if(job.phase!=='running')return;if(fixture==='install-failed'){job.phase='failed';job.error='下载失败（合成回执）';job.logs.push(job.error);}else{installed[args.sdkId]=args.kind==='install';job.phase='done';job.logs.push('操作成功（合成回执）');}job.updatedAt=Date.now();},650);return id;
 }
 case 'sdk_job':return jobs.get(args.jobId)??null;
 case 'sdk_cancel':{const job=jobs.get(args.jobId);if(job){job.phase='cancelled';job.logs.push('已取消（合成回执）');}return null;}
 case 'sdk_list':return ids.map(stateOf);
 default:throw new Error('未定义IPC夹具：'+cmd);
 }
}};
document.documentElement.dataset.theme=query.get('theme')==='dark'?'dark':'light';installScrollbarReveal();
const root=createRoot(document.getElementById('root')!);
function render(){root.render(<ToastProvider><dialog open className="set-modal" style={{position:'relative',margin:'max(12px, calc((100vh - 700px) / 2)) auto',width:'min(1040px,calc(100vw - 24px))',height:'min(700px,calc(100vh - 24px))'}}><div className="set-shell"><nav className="set-nav"><div className="set-user"><span className="set-avatar">林</span><div><b>林澈</b><span>lin.che@example.invalid</span></div></div><div className="set-nav-list">{['通用','模型管理','模型路由','模型检测','SDK 与 CLI','能力管理'].map(t=><button key={t} className={'set-nav-btn '+(t==='SDK 与 CLI'?'active':'')}>{t}</button>)}</div></nav><section className="set-body"><div className="set-head"><h2>SDK 与 CLI</h2></div><div className="set-scroll"><SettingsSdk key={mountGeneration}/></div></section></div></dialog></ToastProvider>);}
harness.remount=()=>{mountGeneration++;render();};render();
