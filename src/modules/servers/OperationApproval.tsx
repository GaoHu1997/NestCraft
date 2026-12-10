import { useId, useLayoutEffect, useRef } from "react";
import type { PendingApproval, DeploymentApprovalView } from "@/api";
import { DeploymentApprovalContent, DeploymentApprovalJob, softwareDeployment, deploymentApprovalResult } from "./DeploymentApprovalContent";
import "./OperationApproval.css";

const operationKinds: Record<string, string> = { upload: "上传文件", download: "下载文件", "static-site-release": "单主机目录发布" };

function operationLabel(operation: NonNullable<PendingApproval["operation"]>) {
  if (softwareDeployment(operation)) return "软件部署";
  const kind = operation.manifest.kind;
  return typeof kind === "string" && Object.prototype.hasOwnProperty.call(operationKinds, kind) ? operationKinds[kind] : "受管操作";
}

function manifestSummary(operation: NonNullable<PendingApproval["operation"]>) {
  const m = operation.manifest;
  return [
    ["操作", operationLabel(operation)], ["本地制品", m.localRelative], ["远端根目录", m.remoteRoot],
    ["远端相对路径", m.remoteRelative], ["版本", m.releaseId], ["SHA256", m.sha256],
    ["制品字节", m.bytes], ["健康检查", m.healthUrl], ["失败恢复", m.rollback],
  ].filter(([, value]) => value !== undefined && value !== null).map(([key, value]) => `${key}：${String(value)}`).join("\n");
}

const resultStates: Record<string, { label: string; tone: "success" | "failed" | "unknown"; message: string }> = {
  succeeded: { label: "执行成功", tone: "success", message: "SSH 执行已完成 · 退出码 0 · 结果已记录" },
  failed: { label: "执行失败", tone: "failed", message: "远程操作失败 · 原申请已终态，不能重放" },
  unknown: { label: "结果未知", tone: "unknown", message: "是否产生副作用未知 · 禁止重试原申请" },
  invalidated: { label: "申请已失效", tone: "failed", message: "当前申请不能批准，需重新核对后发起新申请" },
  expired: { label: "申请已过期", tone: "failed", message: "超过有效期 · 未执行" },
  rejected: { label: "已拒绝", tone: "failed", message: "已拒绝此项申请 · 未执行" },
  cancelled: { label: "申请已取消", tone: "failed", message: "已取消此项申请 · 未执行" },
};

export type ApprovalReceipt = { item: PendingApproval; status: string; message?: string; deployment?: DeploymentApprovalView | null };

export function reconcilePendingApprovals(previous: PendingApproval[], received: PendingApproval[], busyId: string | null): PendingApproval[] {
  const busy = busyId === null ? undefined : previous.find(item => item.id === busyId);
  const next = busy && !received.some(item => item.id === busyId) ? [...received, busy] : received;
  if (previous.length !== next.length) return next;
  if (next.length === 0 || previous === next) return previous;
  return JSON.stringify(previous) === JSON.stringify(next) ? previous : next;
}

const unconfirmed = { label: "结果未确认", tone: "unknown", message: "未收到可确认的审批结果，请核对实际状态。请勿重试原申请。" } as const;
const time = new Intl.DateTimeFormat("zh-CN", { hour: "2-digit", minute: "2-digit", second: "2-digit", hourCycle: "h23" });

export function OperationApprovals({ items, busy, receipts = [], decide, onClose, open = true, onOpenDeployment, loadState = "ready", onReload }: {
  items: PendingApproval[];
  busy: string | null;
  receipts?: ApprovalReceipt[];
  decide: (item: PendingApproval, decision: "approve" | "reject") => void;
  onClose: () => void;
  open?: boolean;
  loadState?: "loading" | "ready" | "error";
  onReload?: () => void;
  onOpenDeployment?: (value: DeploymentApprovalView) => void;
}) {
  const titleId = useId();
  const dialogRef = useRef<HTMLDialogElement>(null);
  const listRef = useRef<HTMLDivElement>(null);
  const byId = new Map(receipts.map(receipt => [receipt.item.id, receipt]));
  for (const item of items) {
    if (item.status && item.status !== "pending") byId.set(item.id,{item,status:item.status,deployment:item.deployment});
    else if (byId.has(item.id) && item.deployment) byId.set(item.id,{...byId.get(item.id)!,deployment:item.deployment});
  }
  const queueBusy = busy !== null || [...byId.values()].some(receipt => receipt.status === "executing");
  const pending = items.filter(item => !byId.has(item.id));
  const queue = [...pending, ...[...byId.values()].map(receipt => receipt.item)].sort((a, b) => b.createdAt - a.createdAt);
  const visible = queue.length > 0 || open;
  useLayoutEffect(() => {
    const dialog = dialogRef.current;
    if (!visible || !open || !dialog) return;
    const previous = document.activeElement;
    if (!dialog.open) dialog.showModal();
    dialog.setAttribute("aria-modal", "true");
    listRef.current?.focus({ preventScroll: true });
    return () => {
      dialog.removeAttribute("aria-modal");
      if (dialog.open) dialog.close();
      if (previous instanceof HTMLElement && previous.isConnected) previous.focus({ preventScroll: true });
    };
  }, [visible, open]);

  if (!visible) return null;
  return <div className="srv-operation-approvals"><dialog ref={dialogRef} className="modal nc-dialog nc-dialog-auto" aria-labelledby={titleId}
    onClose={event => { if (!event.currentTarget.open) event.currentTarget.removeAttribute("aria-modal"); }}
    onCancel={event => { event.preventDefault(); onClose(); }}>
    <header className="modal-head"><div><h2 id={titleId}>运维操作待审批</h2>
      <span>{pending.length ? `AI 提交了 ${pending.length} 条请求，请逐项决定` : receipts.some(receipt => receipt.status === "unconfirmed") ? "当前显示申请结果" : "当前显示申请终态"}</span></div>
      <button type="button" className="modal-close" onClick={onClose} aria-label="关闭">×</button>
    </header>
    <div ref={listRef} className="modal-body" tabIndex={0} aria-label="待审批操作列表">
      {loadState === "loading" && !queue.length && <p role="status">正在读取审批记录…</p>}
      {loadState === "error" && <div role="alert">审批记录读取失败；未推断远端状态。<button className="btn" onClick={onReload}>重新读取记录</button></div>}
      {loadState === "ready" && !queue.length && <p role="status">当前没有待审批或已载入的结果记录。</p>}
      {queue.map(item => {
        const receipt = byId.get(item.id);
        const deployment = softwareDeployment(item.operation);
        const dispatchView = item.deployment ?? receipt?.deployment;
        const result = receipt && (deployment ? deploymentApprovalResult(receipt.status) : undefined)
          || receipt && (Object.prototype.hasOwnProperty.call(resultStates, receipt.status) ? resultStates[receipt.status] : unconfirmed);
        const processing = !receipt && busy === item.id;
        const target = item.username && item.host && item.port ? `${item.username}@${item.host}:${item.port}` : null;
        return <article key={item.id} className="approval-card" data-approval={item.id}>
          <div className="srv-approval-heading"><div>
            <b>{item.hostName ?? item.hostId} · {item.operation ? operationLabel(item.operation) : "远程命令"}</b>
            <span>{item.operation ? "受管计划" : "AI 侧栏"} · 申请 {item.id}</span>
          </div><i className={result ? (result.tone === "unknown" ? "state" : "terminal") : processing ? "state" : undefined}>
            {result?.label ?? (processing ? (deployment ? "正在派发" : "处理中") : "需审批")}
          </i></div>
          <div className="srv-approval-field"><span>冻结目标</span><code>{target ?? "冻结目标缺失，当前申请不可执行"}</code></div>
          <div className="srv-approval-field"><span>SSH 主机指纹 · SHA256</span><code>{item.fingerprint || "指纹缺失，当前申请不可执行"}</code></div>
          {deployment && item.operation ? <DeploymentApprovalContent operation={item.operation} /> :
            <div className="srv-approval-field"><span>{item.operation ? "冻结计划" : "申请命令"}</span>
              <pre>{item.operation ? manifestSummary(item.operation) : item.command}</pre></div>}
          <p className="srv-approval-warning">{deployment ? "批准只授权此冻结配方的一次派发。安装、启动与健康由部署任务分别核查；断线或未知结果不能重新批准原申请。" : item.operation
            ? `批准只授权此冻结${item.operation.manifest.kind === "static-site-release" ? "发布" : "操作"}计划。目标、制品或凭据变化时当前申请失效。`
            : "批准仅表示同意这次操作。应用会再次核对目标；退出码和执行结果会在完成后另行显示。"}</p>
          {result && <p className={`srv-approval-result ${result.tone}`} role="status">{receipt?.message ? `${receipt.message} · ` : ""}{result.message}</p>}
          {deployment && dispatchView && <DeploymentApprovalJob view={dispatchView} onOpen={onOpenDeployment} />}
          <div className="srv-approval-actions"><span>提交于 {time.format(item.createdAt)} · 10 分钟内有效</span>
            {!receipt && <>
              <button type="button" className="btn decision" data-decision="reject" disabled={queueBusy} onClick={() => decide(item, "reject")}>拒绝此项</button>
              <button type="button" className="btn primary danger decision" data-decision="approve" disabled={queueBusy || !target || !item.fingerprint}
                onClick={() => decide(item, "approve")}>{processing ? (deployment ? "正在派发…" : "处理中…") : "批准此项"}</button>
            </>}
          </div>
        </article>;
      })}
    </div>
    <footer className="modal-foot"><span>每条申请独立决策 · 10 分钟后过期</span><button type="button" className="btn" onClick={onClose}>关闭</button></footer>
  </dialog></div>;
}
