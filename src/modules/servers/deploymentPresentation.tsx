import type {EventPage,FrozenPlan,Stage} from "./deploymentApi";

export const deploymentLabels:Record<string,string>={draft:"草稿",prepared:"计划已冻结",pending:"等待可信审批",rejected:"申请已拒绝",expired:"申请已过期",invalidated:"冻结目标已变化",claimed:"正在核验派发",dispatched:"已派发 · 尚未健康",terminal:"查看原任务结果",starting:"已派发 · 尚未健康","waiting-lock":"等待同目录部署锁",preflight:"检测目标环境",staging:"校验并传输制品",installing:"安装软件与依赖",configuring:"写入已审批配置",activating:"启动本版本服务",checking:"检查服务健康",succeeded:"部署健康成功",compensating:"健康失败 · 恢复中",failed:"部署失败","failed-restored":"失败 · 旧服务已恢复","failed-partial":"失败 · 有残留变更","recovery-failed":"失败 · 恢复未成功",cancelling:"等待当前安装步骤后取消",cancelled:"已确证取消",unknown:"结果未知 · 只核查原任务"};
const liveJobStates=new Set(["starting","waiting-lock","preflight","staging","installing","configuring","activating","checking","cancelling"]);
// A receipt stage may still say "running" after the job has reached a final state: the stage is then historical, not a live execution claim.
const finalStageLabel=(stage:Stage|undefined|null,jobState:string)=>{
 const s=stage?.state??"";
 if(s==="running"){
  if(jobState==="cancelled")return "取消后未确认";
  if(jobState==="unknown")return "尚未确认";
  return "阶段待核验";
 }
 if(jobState==="cancelled"&&s==="failed"&&stage?.reasonCode==="cancel_requested")return "随任务取消";
 return null;
};
export const stageLabel=(stage:Stage|undefined|null,jobState?:string)=>{
 const final=jobState&&!liveJobStates.has(jobState)?finalStageLabel(stage,jobState):null;
 return final??({"not-started":"未触发",running:"执行中",passed:"已核验",failed:"未通过",unknown:"尚未确认"}[stage?.state??""]??"尚未确认");
};
const reasonLabels:Record<string,string>={all_install_steps_passed:"安装步骤已核验",not_needed:"未触发恢复","not-needed":"未触发恢复",no_business_changes:"未产生业务变更",service_identity_passed:"本版本服务归属已核验",health_checks_passed:"健康检查已核验",health_passed:"健康检查已核验",health_identity_mismatch:"健康身份不符",health_old_process:"响应属于旧进程",health_run_mismatch:"运行记录不符",health_manifest_mismatch:"清单摘要不符",rollback_passed:"冻结恢复步骤已核验",compensation_passed:"冻结恢复步骤已核验",cancelled:"取消已确认",cancel_pending:"取消请求待确认",cancel_requested:"取消请求已确认，当前步骤停止",receipt_missing:"原任务回执缺失",target_changed:"冻结目标已变化",permission_denied:"当前操作权限不足",environment_blocked:"目标环境未通过",lock_busy:"等待原部署锁",dispatch_unknown:"派发回执尚未确认",install_failed:"安装步骤未通过",step_nonzero_or_timeout:"步骤非零退出或超时",step_timeout:"步骤达到时限，退出仍需核验",child_exit_unverified:"子进程退出尚未确证",recovery_failed:"恢复未通过",desktop_restart:"应用重启后等待核查"};
export const reasonLabel=(reason:string|null|undefined)=>reason?(Object.prototype.hasOwnProperty.call(reasonLabels,reason)?reasonLabels[reason]:"详见阶段记录"):"见阶段记录";
export const valueLabel=(value:unknown)=>({"current-user":"当前用户，不提权","sudo-noninteractive":"显式 sudo -n（需审批）",setsid:"独立进程组", "systemd-transient":"systemd 临时任务","systemd-user":"systemd 用户服务","systemd-system":"systemd 系统服务（需提权）",custom:"自定义启动 / 状态 / 停止脚本",preflight:"环境检测",install:"安装",configure:"配置",activate:"启动",release:"本次版本目录","remote-root":"远端工作根目录",reversible:"可逆",compensating:"按冻结策略补偿",irreversible:"不可逆变更","after-current-step":"当前步骤结束后停止","process-group":"仅本任务进程组","loopback-http":"远端回环 HTTP",script:"脚本核验"}[String(value)]??String(value??"尚未提供"));

function Notice({title,body,tone=""}:{title:string;body:string;tone?:string}){return <div className={`notice ${tone}`}><strong>{title}</strong>{body}</div>;}
export function RunNotice({page}:{page:EventPage}){
 const {state,receipt}=page.job;
 const healthy=state==="succeeded"&&[receipt?.installResult,receipt?.serviceResult,receipt?.healthResult].every(s=>s?.state==="passed");
 const entries:Record<string,[string,string,string?]>={
  starting:["已批准并派发，尚未部署成功","审批只确认此冻结计划的执行许可。等待远端运行回执，不能将已启动当作健康。"],
  "waiting-lock":["等待同一目录的部署任务","不会抢占活动锁；获锁后重新核对环境和版本。"],
  compensating:["新版本健康失败，正在恢复","将按冻结策略恢复旧版本与服务配置，再核验旧健康；恢复结果尚未确认。","warning"],
  "failed-restored":["部署失败，旧版本已恢复","原失败记录保留。旧服务的恢复和健康以独立补偿回执为准。","warning"],
  "failed-partial":["部署失败，仍有残留变更","按下方回执处理残留；不能标记完整回滚。","danger"],
  "recovery-failed":["部署失败，恢复也未完成","停止自动重试并保留原记录；核查后创建明确恢复计划。","danger"],
  failed:["部署失败，未达到本版本健康","失败步骤和退出码分别保留，不以日志文字或派发回执宣布成功。","danger"],
  cancelling:["正在取消，等待原任务确认","按冻结取消策略等待子进程确证退出与适用补偿。关闭连接不等于取消完成。","warning"],
  cancelled:["取消已确认","原运行回执已确认取消；停止、补偿与旧服务结果分别保留，未核验的结果不补作通过。"],
  unknown:["部署结果未知","远端任务可能继续。只允许核查同一个运行记录；禁止重新执行原申请。","warning"],
  succeeded:healthy?["部署健康已确认",`安装、服务归属和健康检查分别通过，当前 release = ${page.plan.manifest.spec.releaseId}。`,"success"]:["部署结果需要核查","任务状态与安装、服务或健康分项未形成一致通过回执，尚不能确认本版本健康。","warning"]
 };
 const [title,body,tone]=entries[state]??[deploymentLabels[state]??"原任务阶段记录","部署仅按冻结步骤执行。阶段回执与真实退出码分别记录；当前尚未达到最终健康条件。"];
 return <Notice title={title} body={body} tone={tone}/>;
}
export function PlanNotice({state}:{state:string}){const notices:Record<string,[string,string,string]>={pending:["等待运维审批","此计划尚未执行。AI 不能自行批准；请在已有运维审批队列核对完整计划。","warning"],rejected:["此申请已被拒绝","没有派发安装任务。原申请不可重复决定；可从原计划新建草稿。","danger"],expired:["此申请已过期","旧审批不恢复为待审批；核对当前环境后创建新申请。","warning"],invalidated:["冻结目标已变化","执行已阻断；需重新冻结并审批。","danger"]};const n=notices[state];return n?<Notice title={n[0]} body={n[1]} tone={n[2]}/>:null;}
const phases=["preflight","staging","installing","configuring","activating","checking","succeeded"];
export function PhaseTrack({page}:{page:EventPage}){
 const state=page.job.state,receipt=page.job.receipt;
 // Only a verified receipt advances phase markers. Unknown observations retain the last verified phase.
 const verifiedState=receipt?.state??"";
 const complete=state==="succeeded"&&[receipt?.installResult,receipt?.serviceResult,receipt?.healthResult].every(s=>s?.state==="passed");
 const index=state==="succeeded"&&!complete?-1:phases.indexOf(state==="unknown"?verifiedState:state);
 return <div className="phase-track" aria-label="执行阶段">{["环境","制品","安装","配置","启动","健康","完成"].map((name,i)=><div key={name} className={`phase-cell ${complete||index>=0&&i<index?"done":i===index?"current":""}`}>{name}</div>)}</div>;
}
export function Outcomes({page}:{page:EventPage}){const r=page.job.receipt,jobState=page.job.state;const healthy=jobState==="succeeded"&&r?.installResult?.state==="passed"&&r?.serviceResult?.state==="passed"&&r?.healthResult?.state==="passed";return <div className="outcomes">
 <div className="outcome"><span>安装结果</span><strong>{stageLabel(r?.installResult,jobState)}</strong><small>{reasonLabel(r?.installResult?.reasonCode)}{r?.installResult?.exitCode!=null?` · 退出码 ${r.installResult.exitCode}`:""}</small></div>
 <div className="outcome"><span>服务归属与健康</span><strong>{healthy?"本版本健康":"尚未达到新版本健康"}</strong><small>服务：{stageLabel(r?.serviceResult,jobState)} · 健康：{stageLabel(r?.healthResult,jobState)}</small></div>
 <div className="outcome"><span>失败恢复</span><strong>{r?.residualChanges?.length?"有残留变更":stageLabel(r?.compensationResult)}</strong><small>{reasonLabel(r?.compensationResult?.reasonCode)} · 不承诺任意安装步骤可逆</small></div>
 </div>;}
const text=(target:Record<string,unknown>,...keys:string[])=>{for(const k of keys){if(target[k]!==undefined&&target[k]!==null)return String(target[k]);}return "未记录";};
function Facts({items}:{items:[string,unknown][]}){return <div className="fact-panel"><dl className="facts">{items.map(([label,value])=><span className="deployment-fact" key={label}><dt>{label}</dt><dd>{String(value??"未记录")}</dd></span>)}</dl></div>;}
export function FrozenDetails({plan,run=false}:{plan:FrozenPlan;run?:boolean}){const s=plan.manifest.spec,t=plan.manifest.target;return <>
 {!run&&<Notice title="计划内容已冻结" body="修改任一目标、制品或步骤都必须创建新版本并重新审批。旧申请不会被替换。"/>}
 <div className="section-heading"><h2>{run?"冻结目标与计划":"基本信息"}</h2><span>单主机 · 明确步骤</span></div>
 {!run&&<div className="fields-grid">{[["部署名称",s.name],["发布版本",s.releaseId],["远端工作根目录",s.remoteRoot],["权限范围",valueLabel(s.targetRequirements.privilege)]].map(([k,v])=><label className="field" key={k}><span>{k}</span><input readOnly value={v}/></label>)}</div>}
 <div className="section-heading"><h2>目标身份与环境</h2></div>
 <Facts items={[["冻结主机",`${text(t,"username","user")}@${text(t,"host")}:${text(t,"port")}${typeof t.name==="string"?` · ${t.name}`:""}`],["主机指纹",text(t,"hostKeyFingerprint","fingerprint")],["执行身份",valueLabel(s.targetRequirements.privilege)],["工作根目录",s.remoteRoot],["运行条件",`${s.targetRequirements.os} ${s.targetRequirements.architectures.join(" / ")} · ${s.targetRequirements.requiredTools.join(" / ")} · ${valueLabel(s.targetRequirements.supervisor)}`],["磁盘 / 时限",`至少 ${s.targetRequirements.minimumFreeBytes} bytes · 总计 ${s.executionBudgetMs/1000} 秒`],["冻结版本",`${s.releaseId} · 计划版本 ${plan.planRevision}`]]}/>
 <Facts items={[["计划 / revision",`${plan.planId} / ${plan.planRevision}`],["清单摘要",`SHA256 ${plan.manifestHash}`],["runner 摘要",`SHA256 ${plan.manifest.runnerHash}`],["目标版本绑定",`信任版本 ${text(t,"trustRevision")}${t.credentialRevision==null?"":` · 凭据版本 ${text(t,"credentialRevision")}`} · 操作版本 ${text(t,"operationEpoch")}`]]}/>
 <div className="section-heading"><h2>冻结制品</h2><span>{plan.manifest.artifacts.length} 个文件 · SHA256</span></div>
 <div className="artifact-list">{plan.manifest.artifacts.map(a=><div className="artifact-row" key={a.relativePath}><span className="artifact-icon" aria-hidden>▱</span><div className="artifact-copy"><b>{a.sourcePath} → {a.relativePath}</b><span>{a.sizeBytes} bytes · {a.mode} · 项目内普通文件</span><code>SHA256 {a.sha256}</code></div></div>)}</div>
 <div className="section-heading"><h2>服务、健康与失败恢复</h2></div>
 <Facts items={[["服务归属",`${s.service.identity} · ${valueLabel(s.service.kind)} · 归属版本 ${s.service.ownership.expectedReleaseId}`],["健康标准",s.healthChecks.map(h=>`${h.url??valueLabel(h.kind)} · ${h.expectedStatus??"脚本退出条件"} · ${h.identityProof} · 连续 ${h.consecutiveSuccesses} 次`).join("；")],["失败恢复",s.rollback.requireRollback?"要求可验证恢复；结果以原回执为准":"允许明确残留，按冻结策略处理"],["不可逆变更",s.rollback.residualChanges.length?s.rollback.residualChanges.join("；"):"冻结配方未声明残留；实际结果以回执为准"],["取消策略",[...new Set(s.steps.map(step=>valueLabel(step.cancelPolicy)))].join("；")]]}/>
 <div className="section-heading"><h2>执行步骤（只读）</h2><span>可展开查看完整原文</span></div>
 <div className="step-list">{s.steps.map((step,i)=><details className="deploy-step" key={step.stepId} open={step.phase==="install"}><summary>{i+1}. {valueLabel(step.phase)} · {step.stepId}<span>{step.timeoutMs/1000} 秒</span></summary><div className="step-body"><p className="step-rule">{step.changes} · {valueLabel(step.cwd)} · {valueLabel(step.reversibility)} · 允许退出码 {step.expectedExitCodes.join(" / ")}</p><pre className="script-block" tabIndex={0} aria-label={`${step.stepId}冻结脚本`}>{step.script}</pre></div></details>)}{[["服务定义",s.service.definition],["服务启动",s.service.startScript],["服务状态 / 归属",s.service.statusScript],["服务停止",s.service.stopScript],["健康检查",JSON.stringify(s.healthChecks,null,2)],["失败恢复",s.rollback.script],["非秘密环境变量",JSON.stringify(s.steps.map(step=>({stepId:step.stepId,env:step.env})),null,2)]].map(([label,value])=><details className="deploy-step" key={label}><summary>{label}</summary><div className="step-body"><pre className="script-block" tabIndex={0} aria-label={`${label}冻结原文`}>{value}</pre></div></details>)}</div>
 <p className="readonly-note">恢复 {s.rollback.timeoutMs/1000} 秒；结果保留 {s.retentionDays} 天。</p>
 <details className="deploy-step technical-details"><summary>技术详情（只读原始字段）</summary><div className="step-body"><pre className="script-block" tabIndex={0}>{JSON.stringify({planId:plan.planId,planRevision:plan.planRevision,manifestHash:plan.manifestHash,targetHash:plan.manifest.targetHash,runnerHash:plan.manifest.runnerHash,target:t},null,2)}</pre></div></details>
 </>;}
export function ReceiptDetails({page}:{page:EventPage}){return <details className="deploy-step technical-details"><summary>回执技术详情（只读原始状态与原因）</summary><div className="step-body"><pre className="script-block" tabIndex={0}>{JSON.stringify(page.job.receipt,null,2)}</pre></div></details>;}
