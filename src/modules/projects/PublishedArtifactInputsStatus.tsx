import { useEffect, useId, useRef, useState } from "react";
import { executionWorkerStatus, type ExecutionTask, type ExecutionWorkerStatus } from "@/api";
import { canReadInstalled, copyReadInput, executionTaskPublishedInputRead, executionTaskPublishedInputsStatus, type InstalledInput, type PublishedInputsStatus } from "@/api/published-input-consumption";
import { readDispatchRecovery, withDispatchLock, type DispatchRecovery } from "./dispatchRecovery";
import "./requirements-dispatch.css";
import "./published-artifact-inputs.css";
type PublishedFile=Extract<InstalledInput,{inputKind:"publishedRevision"}>;
const stateLabels={notInstalled:"尚未安装",installed:"安装核验通过",unknown:"停止或副作用未知",invalid:"安装核验失败"};
const message=(e:unknown)=>e instanceof Error?e.message:String(e);
const allErrors=(s:PublishedInputsStatus)=>[...s.errors,...s.prepared.errors,...s.frozen.errors,...s.installation.errors,...s.publications.flatMap(p=>p.errors)];
function Full({value}:{value:unknown}){return <details className="rd-published-source"><summary>展开完整身份与文件字段</summary><pre className="rd-cons-json" tabIndex={0}>{JSON.stringify(value,null,2)}</pre></details>}
type NewPlanRoute = (task: ExecutionTask, isCurrent: () => boolean) => Promise<void>;
type CheckedTask = { worker: ExecutionWorkerStatus; recovery: DispatchRecovery };
function newPlanBlocker(data: PublishedInputsStatus | null, checked: CheckedTask | null, featureId: string | null | undefined) {
 if (!data || !checked) return "未能核对原任务，当前不能更换输入。";
 if (checked.recovery.kind === "pending") return "原准备结果未知；请从需求派发入口核对原提交，不能另建计划。";
 if (checked.recovery.kind === "blocked") return checked.recovery.error;
 const {task,worker}=checked.worker, binding=data.installation.installation?.binding;
 if (task.projectId!==data.projectId || task.id!==data.taskId || !featureId || task.featureId!==featureId) return "原任务与当前项目或特性不一致，不能更换输入。";
 if (worker?.unknownSideEffects || worker?.state === "unknown" || data.installation.state === "unknown") return "原任务副作用未知，须先核对原任务。";
 const terminal = worker && ((task.status === "succeeded" && worker.state === "verifying")
   || (task.status === "cancelled" && worker.state === "cancelled") || (task.status === "failed" && worker.state === "blocked"));
 if (!terminal || task.activeKeyHeld || task.stopPending || !Number.isInteger(worker.exitCode)) return "原任务可能仍在运行，须确认结束后才能更换输入。";
 if (!binding || !canReadInstalled(data) || !data.frozen.inputs.length || !data.installation.installation?.files.some(f=>f.inputKind==="publishedRevision")
   || data.frozen.inputs.some(input=>input.consumerFeatureId!==featureId||input.consumerPlanHash!==binding.planHash||input.consumerAuthorizationId!==binding.authorizationId)
   || worker.id!==data.installation.receiptId || worker.attemptId!==binding.attemptId || worker.taskFence!==binding.taskFence
   || task.currentAttemptId!==binding.attemptId || task.fencingToken!==binding.taskFence) return "原任务冻结或副本绑定未核验，当前不能更换输入。";
 return "";
}
export function PublishedArtifactInputsStatus({projectId,taskId,featureId,onNewPlan}:{projectId:string;taskId:string;active:boolean;featureId?:string|null;onNewPlan?:NewPlanRoute}){
 const [open,setOpen]=useState(false),[data,setData]=useState<PublishedInputsStatus|null>(null),[error,setError]=useState(""),[busy,setBusy]=useState(false),[readBusy,setReadBusy]=useState(false),[copy,setCopy]=useState<{file:PublishedFile;text:string;next:number|null}|null>(null);
 const [checked,setChecked]=useState<CheckedTask|null>(null),routeRunning=useRef(false);
 const generation=useRef(0),dialog=useRef<HTMLDialogElement>(null),opener=useRef<HTMLElement|null>(null),heading=useRef<HTMLHeadingElement>(null),id=useId(),readDecoder=useRef(new TextDecoder());
 useEffect(()=>{generation.current++;setData(null);setChecked(null);setCopy(null);setError("");setBusy(false);setReadBusy(false);setOpen(false);return()=>{generation.current++}},[projectId,taskId,featureId]);
 useEffect(()=>{if(!open)return;const d=dialog.current;opener.current=document.activeElement as HTMLElement;d?.showModal();heading.current?.focus({preventScroll:true});return()=>{d?.close();if(opener.current?.isConnected)opener.current.focus({preventScroll:true})}},[open]);
 const readFacts=async(recoveryRead:Promise<DispatchRecovery>)=>{
  const [inputs,worker,recovery]=await Promise.all([executionTaskPublishedInputsStatus(projectId,taskId),executionWorkerStatus(projectId,taskId),recoveryRead]);
  if(worker.task.projectId!==projectId||worker.task.id!==taskId)throw Error("宿主返回的执行状态不属于当前任务。");
  return {inputs,checked:{worker,recovery}};
 };
 const refresh=async()=>{const gen=++generation.current;setBusy(true);setData(null);setChecked(null);setCopy(null);setError("");setReadBusy(false);try{const s=await readFacts(withDispatchLock(projectId,()=>readDispatchRecovery(projectId)).catch((e):DispatchRecovery=>({kind:"blocked",error:message(e)})));if(gen===generation.current){setData(s.inputs);setChecked(s.checked)}}catch(e){if(gen===generation.current){setData(null);setChecked(null);setError(message(e))}}finally{if(gen===generation.current)setBusy(false)}};
 const show=()=>{setOpen(true);void refresh()};
 const close=()=>{generation.current++;setBusy(false);setReadBusy(false);setOpen(false)};
 const beginNewPlan=async()=>{
  if(!onNewPlan||busy||readBusy||routeRunning.current||newPlanBlocker(data,checked,featureId))return;
  const gen=++generation.current,current=()=>gen===generation.current;routeRunning.current=true;setBusy(true);setError("");
  try{await withDispatchLock(projectId,async()=>{
   const latest=await readFacts(readDispatchRecovery(projectId));if(!current())return;
   setData(latest.inputs);setChecked(latest.checked);
   const blocker=newPlanBlocker(latest.inputs,latest.checked,featureId);if(blocker)throw Error(blocker);
   // UI-CR111-FEAT019-CONS-v2.2: the effective design closes the task-input dialog before the
   // dispatch preflight opens. Close it before the asynchronous requirement read as well, so the
   // stale dialog is never the visible surface while the new-plan route is still resolving.
   setOpen(false);
   await onNewPlan(latest.checked.worker.task,current);if(current())close();
  })}catch(e){if(current()){setChecked(null);setError(message(e));setOpen(true)}}finally{routeRunning.current=false;if(current())setBusy(false)}
 };
 const read=async(file:PublishedFile,more=false)=>{if(!data||readBusy)return;const gen=generation.current,offset=more&&copy?.file===file?copy.next:0;if(offset===null)return;setReadBusy(true);setError("");try{const input=copyReadInput(data,file,offset,32768),chunk=await executionTaskPublishedInputRead(input,file);if(gen!==generation.current)return;const bytes=Uint8Array.from(atob(chunk.content),c=>c.charCodeAt(0));const decoder=more?readDecoder.current:new TextDecoder("utf-8",{fatal:false});readDecoder.current=decoder;const text=decoder.decode(bytes,{stream:chunk.nextOffset!==null});setCopy({file,text:(more?copy?.text??"":"")+text,next:chunk.nextOffset})}catch(e){if(gen===generation.current){setCopy(null);setError(message(e));setData(s=>s?{...s,installation:{...s.installation,state:"invalid",errors:[...s.installation.errors,message(e)]}}:s)}}finally{if(gen===generation.current)setReadBusy(false)}};
 const installed=data?.installation.installation;
 const blocker=newPlanBlocker(data,checked,featureId);
 return <section className="te-panel rd-installed-panel"><header className="te-section-head"><h2>前置产物实际输入</h2><span className="task-badge queued">{data?stateLabels[data.installation.state]:"按原任务核对"}</span></header><p className="small muted">{projectId} / {taskId} · 运行状态由宿主核对</p><button type="button" className="btn" onClick={show}>查看实际输入</button>
 {open&&<dialog ref={dialog} className="rd-dialog rd-cons-dialog" aria-labelledby={id} onCancel={e=>{e.preventDefault();close()}}><div className="rd-shell"><header className="rd-head"><h2 ref={heading} id={id} tabIndex={-1}>任务前置输入</h2><button type="button" className="rd-close" aria-label="关闭任务输入" onClick={close}>×</button></header><div className="rd-cons-main" tabIndex={0}>
 {busy&&<p role="status">正在只读核对准备、冻结与副本安装…</p>}
 {!busy&&<p className="rd-cons-plan-reason">{blocker||"原任务已结束。可为新计划重新选择输入，原冻结记录保持只读。"}</p>}
 {error&&<p className="rd-message error" role="alert">{error}</p>}
 {data&&<><section className="rd-cons-row"><h3>准备选择</h3><p>精确选择与历史确认已保存；准备不代表冻结或授权。</p><code>{data.prepared.selectionHash??"尚无发布选择 hash"}</code>{data.prepared.selections.map(s=><div key={JSON.stringify(s)}><b>{s.predecessorStoryId} / {s.artifactKey} → {s.successorStoryId}</b><p>{s.publicationId} · {s.expectedPublicationHash} · {s.expectedRevision} · 历史确认 {s.historicalAcknowledged?"已确认":"否"}</p></div>)}<Full value={data.prepared}/></section>
 <section className="rd-cons-row"><h3>计划冻结</h3><p>{data.frozen.inputs.length?"原计划与发布绑定保持只读":"尚无当前计划发布冻结事实"}</p><code>{data.frozen.planHash??"尚无计划 hash"}</code><Full value={data.frozen}/></section>
 <section className="rd-cons-row"><h3>副本安装</h3><strong>{stateLabels[data.installation.state]}</strong><p>{data.installation.state==="notInstalled"?"没有安装 receipt，候选和冻结输入不构成安装事实。":data.installation.state==="installed"?"宿主核验当前 receipt、attempt、fence、计划、完整清单及副本；每次读取仍重新核验。":"原持久清单仅供核对；当前核验未通过，禁止读取，不自动更换或重装。"}</p><dl><dt>receipt</dt><dd>{data.installation.receiptId??"无"}</dd><dt>attempt / fence</dt><dd>{installed?`${installed.binding.attemptId} / ${installed.binding.taskFence}`:"无当前安装绑定"}</dd><dt>plan / manifest</dt><dd>{installed?.binding.planHash}<br/>{installed?.manifestHash}</dd><dt>只读</dt><dd>{data.installation.readOnly===null?"未核验":data.installation.readOnly?"已核验只读":"否"}</dd></dl><Full value={data.installation}/>
 {installed&&<div className="rd-published-files" tabIndex={0}>{installed.files.map((f,i)=><div key={`${f.relativeUri}-${i}`}><b>{f.relativeUri}</b><span>{f.inputKind==="publishedRevision"?`${f.frozen.publication.producerStoryId} / ${f.frozen.publication.producerFeatureId} / ${f.frozen.publication.producerBatchId} / ${f.frozen.publication.producerTaskId} · ${f.entry.sha256} · ${f.entry.bytes} B`:`同批实时输入 · ${f.revision.revisionId}`}</span><Full value={f}/>{f.inputKind==="publishedRevision"&&<button type="button" className="btn" disabled={busy||readBusy||!canReadInstalled(data)} onClick={()=>void read(f)}>读取已核验副本（32KiB 分块）</button>}</div>)}</div>}</section>
 <section className="rd-cons-row"><h3>当前发布核验</h3>{data.publications.map((p,i)=><div key={i}><p>{p.selection.publicationId} · {p.current?`${p.current.status} / 源 ${p.current.sourceCurrency} / 封存 ${p.current.archiveIntegrity}`:"当前发布不可读取"}</p><p>{p.current?.historicalReason}</p><Full value={p}/></div>)}</section>
 {!!allErrors(data).length&&<div className="rd-message warning" role="alert">{allErrors(data).map((e,i)=><span key={i}>{e}</span>)}</div>}
 <p className="rd-hint">只读导出数据，不加载生产者完整源码、知识或历史。当前核验结论不代替启动／运行／结束三阶段验证或用户验收。</p>
 {copy&&<section className="rd-cons-row"><h3>已核验副本 · 有界读取</h3><p>{copy.file.entry.fileId} · {copy.file.relativeUri}</p><pre className="rd-cons-copy" tabIndex={0}>{copy.text}</pre>{copy.next!==null&&<button type="button" className="btn" disabled={readBusy||copy.text.length>=1024*1024||!canReadInstalled(data)} onClick={()=>void read(copy.file,true)}>继续读取下一块（偏移 {copy.next}）</button>}<p className="rd-hint">{copy.next===null?"本文件已读至结尾":copy.text.length>=1024*1024?"界面已达到 1MiB 展示上限，剩余正文未读取。":"后续内容未读取"}</p></section>}</>}
 </div><footer className="rd-footer"><button type="button" className="btn" disabled={busy||readBusy} onClick={()=>void refresh()}>重新核对原任务</button><button type="button" className="btn" disabled={busy||readBusy||!!blocker||!onNewPlan} onClick={()=>void beginNewPlan()}>以新计划更换输入</button><button type="button" className="btn primary" onClick={close}>关闭</button></footer></div></dialog>}</section>;
}
