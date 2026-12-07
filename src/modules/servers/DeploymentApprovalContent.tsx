import type { PendingApproval, DeploymentApprovalView } from "@/api";
import "./DeploymentApprovalContent.css";

type Operation = NonNullable<PendingApproval["operation"]>;
const record = (value: unknown): Record<string, unknown> => value !== null && typeof value === "object" && !Array.isArray(value) ? value as Record<string, unknown> : {};
const list = (value: unknown): unknown[] => Array.isArray(value) ? value : [];
const text = (value: unknown) => typeof value === "string" || typeof value === "number" ? String(value) : "未提供";
export function softwareDeployment(operation: Operation | null | undefined) {
  return !!operation && record(operation.manifest.spec).kind === "software-deployment";
}

export function DeploymentApprovalContent({ operation }: { operation: Operation }) {
  const m = operation.manifest, spec = record(m.spec), requirements = record(spec.targetRequirements), rollback = record(spec.rollback);
  const health = list(spec.healthChecks).map(record), artifacts = list(m.artifacts).map(record);
  const rows = [
    ["部署计划", operation.planId], ["计划修订", m.planRevision ?? operation.planRevision], ["版本", spec.releaseId],
    ["清单SHA256", operation.manifestHash], ["执行器SHA256", m.runnerHash],
    ["权限", requirements.privilege === "sudo-noninteractive" ? "sudo非交互提权 · 无交互凭据" : "当前用户 · 无sudo、无交互凭据"],
    ["阶段", "环境检查 → 安装 → 配置 → 启动 → 身份健康检查"],
    ["制品", artifacts.map(a => `${text(a.sourcePath)} → ${text(a.relativePath)} · ${text(a.mode)}`).join("\n")],
    ["预算", `派发≤20秒，原认领≤60秒；任务总${text(spec.executionBudgetMs)}毫秒；健康连续${health.map(h => text(h.consecutiveSuccesses)).join("/")}次；恢复≤${text(rollback.timeoutMs)}毫秒`],
    ["健康身份", "service-identity-json-v1：本次release/run/manifest/nonce及独立PID/ticks/boot逐项匹配；仅HTTP200不能通过"],
    ["恢复边界", `${rollback.verifyPreviousHealth === true ? "恢复后核验旧服务健康" : "不承诺已恢复旧服务健康"}；${list(rollback.residualChanges).map(text).join("；")}；不承诺任意安装可逆`],
  ];
  // Only the full business spec + frozen artifacts are rendered; credential
  // revision hashes, executor epochs and private ticket fields never enter JSON.
  return <><dl className="srv-deployment-meta">{rows.map(([key,value]) => <div key={text(key)}><dt>{text(key)}</dt><dd>{text(value)}</dd></div>)}</dl>
    <details className="srv-deployment-recipe"><summary>查看完整冻结配方（只读）</summary><pre tabIndex={0}>{JSON.stringify({spec,artifacts},null,2)}</pre></details></>;
}

const jobMessages: Record<string,string> = {
  starting: "已登记，等待安装与健康结果", "waiting-lock": "等待原部署锁", preflight: "环境检查中", staging: "准备冻结制品中",
  installing: "安装中 · 尚未完成", configuring: "配置中 · 尚未完成", activating: "服务启动中 · 尚未完成", checking: "核查本实例身份及健康中",
  succeeded: "部署成功 · 本release/run/manifest及服务健康身份均已核查",
  compensating: "部署失败，正在按冻结配方恢复", failed: "部署失败 · 详情以原任务阶段记录为准",
  "failed-restored": "部署失败 · 旧版本及其健康已恢复", "failed-partial": "部署失败 · 仍有已声明残留",
  "recovery-failed": "部署失败 · 恢复未成功，当前服务健康未确认", unknown: "原任务结果未知 · 远端可能继续，禁止重新派发",
  cancelling: "停止请求待确认 · 远端可能继续", cancelled: "原任务停止事实已确认；详情以原任务记录为准",
};
export function DeploymentApprovalJob({view,onOpen}:{view:DeploymentApprovalView;onOpen?:(view:DeploymentApprovalView)=>void}) {
  if (!view.jobId || !view.remoteRunId) return <p className="srv-approval-result unknown" role="status">未获得可核查的任务绑定 · 不能确定是否已开始；禁止重放，不生成虚构任务链接。</p>;
  return <section className="srv-deployment-job" aria-label="此审批的唯一部署任务">
    <div className="job-state">{view.jobState ? jobMessages[view.jobState] ?? "未识别任务状态，请核查原任务记录" : "未读取到原任务，不能推断远端状态"}</div>
    <dl className="srv-deployment-meta"><div><dt>任务</dt><dd>{view.jobId}</dd></div><div><dt>远端run</dt><dd>{view.remoteRunId}</dd></div></dl>
    <button type="button" className="btn" disabled={!onOpen} onClick={()=>onOpen?.(view)}>查看部署任务</button>
  </section>;
}
export function deploymentApprovalResult(status:string) {
  const states:Record<string,{label:string;tone:"unknown"|"failed";message:string}> = {
    executing:{label:"正在派发",tone:"unknown",message:"批准决定已记录 · 正在进行有界派发，尚未确认远端安装或健康。"},
    dispatched:{label:"已派发",tone:"unknown",message:"一次派发已记录 · 审批不代表部署完成，原申请不能重放。"},
    unknown:{label:"派发结果未知",tone:"unknown",message:"派发回执未确认 · 远端可能继续，只能查询原任务，禁止重发安装。"},
    failed:{label:"派发失败",tone:"failed",message:"派发前检查明确失败 · 未执行安装 · 原申请不能重试，修正后须新申请。"},
  };
  return Object.prototype.hasOwnProperty.call(states,status) ? states[status] : undefined;
}
