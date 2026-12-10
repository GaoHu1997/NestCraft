import {useState} from 'react';import {createRoot} from 'react-dom/client';
import {CardGraph} from '../src/modules/knowledge/CardGraph';
import '../src/modules/knowledge/card-graph.css';
const q=new URLSearchParams(location.search);let fail=q.get('state')==='failed', cancelled=false;let runCount=0;
const body='把交付切成可独立验收的小段，每段结束都回到可运行状态，避免多团队在同一时间点集中集成。';
const card={cardId:'c1',libraryId:'lib',relativeUri:'.cards/c1.card.md',cardType:'method',subtype:'method/sop',title:'分阶段交付能降低集成风险',body:q.get('state')==='long'?body.repeat(18):body,qualifier:'多团队并行、接口冻结后',origin:'rule',status:q.get('state')==='stale'?'stale':'active',revision:0,createdAt:0,updatedAt:0,anchors:[{anchorId:'a1',noteId:'n1',relativeUri:'需求文档.md',chunkOrdinal:12,quote:'把交付切成可独立验收的小段，每段结束都回到可运行状态。',startByte:0,endByte:70,sourceHash:'h1',status:'current'}],entities:['分阶段交付','集成风险'],hubIds:[]};
const proposed={...card,cardId:'candidate',status:'proposed',origin:'model'};
let cards=q.get('state')==='empty'?[]:q.get('state')==='six'?[card,...(['claim','case','data','concept','question'] as const).map((cardType,index)=>({...card,cardId:'c'+(index+2),cardType,title:['证书轮换必须幂等','某银行双活切换演练','P95 延迟 84ms','枢纽卡：跨文档关系的许可证','离线缓存何时失效？'][index]}))]:[card];let callbacks=new Map<number,(data:any)=>void>();let id=1;
const summary=(done:number,remaining:number,created=done)=>({documentsTotal:67,documentsDone:done,documentsAttempted:done,documentsSkipped:0,documentsRemaining:remaining,created,skippedDuplicate:0,failed:[],cancelled:false});
(window as any).__test={calls:[],cards,summary,runCount:()=>runCount,card};
(window as any).__TAURI_INTERNALS__={
 transformCallback:(fn:any)=>{const key=id++;callbacks.set(key,fn);return key},unregisterCallback:(key:number)=>callbacks.delete(key),
 invoke:async(command:string,args:any)=>{
 (window as any).__test.calls.push({command,args:{...args,channel:undefined}});
 if(q.get('state')==='denied')throw 'KB_ACCESS_DENIED';
 if(command==='kb_cards_graph')return {cards,links:[],hubs:['c1']};
 if(command==='kb_card_review_queue')return [proposed];
 if(command==='kb_card_recheck'){if(q.get('state')==='recheck-failed')throw 'isolated recheck failure';return {checked:1,relocated:0,stale:0,failed:0};}
 if(command==='kb_cards_quality')return {total:1,active:1,proposed:1,stale:0,orphan:1,duplicateAssertions:0,anchorCurrentRate:1,hubCoverage:1,autoFailed:2,autoFailures:[{noteId:'failed',relativeUri:'失败文档A.pdf',reason:'正文解析尚未完成'}]};
 if(command==='kb_cards_auto_run'){
  if(args.action==='cancel'){cancelled=true;return summary(0,0,0)}
  runCount++;cancelled=false;
  const channel=args.channel;
  const emit=(s:any)=>channel.onmessage(s);
  emit(summary(0,67,0));
  if(['initial','long','stale'].includes(q.get('state')??''))return summary(0,0,0);
  const interval=setInterval(()=>emit(summary(3,64,3)),100);
  await new Promise(resolve=>setTimeout(resolve,q.get('state')==='running'?5000:1600));clearInterval(interval);
  if(cancelled)return {...summary(3,64,3),cancelled:true};
  if(fail)return {...summary(50,17,38),failed:[{noteId:'failed',relativeUri:'失败文档A.pdf',reason:'正文解析尚未完成'}]};
  return runCount>1?summary(17,0,17):summary(50,17,38);
 }
 if(command==='kb_card_set_status'){cards=[...cards,{...proposed,status:'active'}];return null;}
 return [];
 }};
function App(){const[visible,setVisible]=useState(true);const[revision,setRevision]=useState(0);return <><div className="bar"><b>真实CardGraph · 隔离合成IPC</b><button id="visibility" onClick={()=>setVisible(v=>!v)}>切换视图</button><button id="revision" onClick={()=>setRevision(v=>v+1)}>修订更新</button><button id="theme" onClick={()=>document.documentElement.dataset.theme=document.documentElement.dataset.theme==='dark'?'light':'dark'}>浅 / 深</button></div><main className="stage"><CardGraph libraryId="lib" visible={visible} revision={revision} noteId="n1" notePath="需求文档.md" onOpen={()=>{}} /></main></>}
createRoot(document.getElementById('root')!).render(<App/>);
