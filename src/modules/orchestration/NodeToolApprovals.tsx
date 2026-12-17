import { useCallback, useEffect, useRef, useState } from "react";
import * as api from "./api";
import type { NodeRun, NodeToolApproval } from "./types";
import { isActive } from "./types";

export interface NodeToolApprovalState {
  approvals: NodeToolApproval[];
  loading: boolean;
  error: string;
  operationErrors: Record<string, string>;
  submitting: ReadonlySet<string>;
  refresh: () => void;
  decide: (approval: NodeToolApproval, decision: "approved" | "rejected") => Promise<void>;
}

export function approvalBelongsToAttempt(approval: NodeToolApproval, node: NodeRun): boolean {
  return approval.nodeRunId === node.id && approval.attempt === node.attempt &&
    !!node.executionAttemptId && approval.executionAttemptId === node.executionAttemptId;
}

export function canDecideNodeToolApproval(approval: NodeToolApproval, nodes: NodeRun[], now: number): boolean {
  return approval.decision === "pending" && Number.isFinite(approval.expiresAt) && approval.expiresAt > now &&
    nodes.some(node => approvalBelongsToAttempt(approval, node) && node.status === "running");
}

/** Only live requests bound to the node's current execution attempt appear in RunView. */
export function pendingApprovalsForRunNode(approvals: NodeToolApproval[], node: NodeRun, now: number): NodeToolApproval[] {
  if (node.status !== "running" || !node.executionAttemptId) return [];
  return approvals.filter(approval => approval.decision === "pending" && approval.expiresAt > now && approvalBelongsToAttempt(approval, node));
}

const decisionLabels: Record<NodeToolApproval["decision"] | "stale" | "submitting", string> = {
  pending: "等待审批",
  approved: "已允许一次",
  rejected: "已拒绝",
  expired: "已过期",
  cancelled: "已取消",
  consumed: "批准已使用",
  stale: "历史尝试",
  submitting: "提交中",
};

type ApprovalDisplayState = NodeToolApproval["decision"] | "stale";

function approvalDisplayState(approval: NodeToolApproval, node: NodeRun, now: number): ApprovalDisplayState {
  if (approval.decision === "pending" && approval.expiresAt <= now) return "expired";
  if (approval.decision === "pending" && !canDecideNodeToolApproval(approval, [node], now)) return "stale";
  return approval.decision;
}

export function NodeToolApprovalPanel({
  projectId, runId, taskName, node, state, active, readOnly, onViewSession,
}: {
  projectId: string; runId: string; taskName: string; node: NodeRun; state: NodeToolApprovalState; active: boolean; readOnly: boolean; onViewSession?: () => void;
}) {
  const rows = state.approvals.filter(approval => approval.projectId === projectId && approval.runId === runId &&
    approval.nodeRunId === node.id && approval.attempt === node.attempt);
  const now = Date.now();
  return <>
    {state.loading && !state.approvals.length && <p className="cr155-approval-query-loading" role="status">正在读取本次运行的工具审批…</p>}
    {state.error && <div className="cr155-approval-query-error" role="alert">
      <span>无法读取本次运行的工具审批：{state.error}</span>
      <button type="button" className="orch-btn" onClick={state.refresh}>重试</button>
    </div>}
    {rows.map(approval => {
      const displayState = approvalDisplayState(approval, node, now);
      const canDecide = active && !readOnly && canDecideNodeToolApproval(approval, [node], now);
      const submitting = state.submitting.has(approval.id);
      const operationError = state.operationErrors[approval.id];
      const filePath = typeof approval.arguments.path === "string" ? approval.arguments.path : null;
      let argumentsText = "";
      try {
        if (!approval.arguments || typeof approval.arguments !== "object" || Array.isArray(approval.arguments)) throw new Error("arguments must be an object");
        argumentsText = JSON.stringify(approval.arguments, null, 2) ?? "";
      }
      catch { argumentsText = "工具参数无法显示。"; }
      const argumentsReadable = argumentsText !== "工具参数无法显示。" && argumentsText.length > 0;
      const canApprove = canDecide && argumentsReadable;
      return <section className="cr155-approval-card" key={approval.id} data-approval-state={submitting ? "submitting" : displayState} aria-label="节点工具审批">
        <header className="cr155-approval-card-head">
          <div><span className="cr155-approval-eyebrow">工具调用需要审批</span><h2>{approval.toolName === "fs_edit" ? "编辑文件" : "写入文件"} <code>{approval.toolName}</code></h2></div>
          <span className="cr155-approval-badge">{submitting ? decisionLabels.submitting : decisionLabels[displayState]}</span>
        </header>
        <p className="cr155-approval-identity">{taskName} ／ {node.title} ／ 第 {approval.attempt} 次尝试</p>
        {filePath && <dl className="cr155-approval-target"><dt>目标文件</dt><dd><code>{filePath}</code></dd></dl>}
        <p className="cr155-approval-status" role="status">
          {submitting ? "正在提交决定，请稍候。" : displayState === "pending" ? "此工具调用正在等待你的决定；其它独立节点继续运行。" :
            displayState === "stale" ? "此请求不属于当前活动尝试，不能操作。" :
            displayState === "expired" ? "审批已过期，本次工具调用未执行。" :
            displayState === "approved" ? "本次审批已允许；工具结果请查看当前节点会话。" :
            displayState === "rejected" ? "本次工具调用已拒绝，未写入文件。" :
            displayState === "cancelled" ? "运行已停止，本次工具调用已取消。" :
            displayState === "consumed" ? "本次批准已用于调用；实际执行结果请查看工具结果。" : ""}
        </p>
        <details className="cr155-approval-params">
          <summary>完整工具参数与写入内容</summary>
          <p className="cr155-approval-muted">{argumentsReadable ? "以下为本次调用的完整参数，可选择和复制。" : "暂时无法读取完整工具参数；请重试，参数可完整核对前不能批准。"}</p>
          <pre tabIndex={0} aria-label="完整工具参数">{argumentsText}</pre>
        </details>
        {operationError && <p className="cr155-approval-inline-error" role="alert">{operationError}</p>}
        <footer className="cr155-approval-card-foot">
          {onViewSession && <button type="button" className="orch-btn" onClick={onViewSession}>查看节点会话</button>}
          <span className="cr155-approval-spacer" />
          <button type="button" className="orch-btn" disabled={!canDecide || submitting || !argumentsReadable} onClick={() => void state.decide(approval, "rejected")}>拒绝</button>
          <button type="button" className="orch-btn primary cr155-approval-primary" disabled={!canApprove || submitting} onClick={() => void state.decide(approval, "approved")}>{submitting ? "提交中…" : "允许一次"}</button>
        </footer>
      </section>;
    })}
  </>;
}

/** RunView owns one request stream; graph and node session share this state. */
export function useNodeToolApprovals(projectId: string, runId: string | null, nodes: NodeRun[], runStatus: string | null, active: boolean, readOnly: boolean): NodeToolApprovalState {
  const key = JSON.stringify([projectId, runId]);
  const [result, setResult] = useState<{ key: string; rows: NodeToolApproval[]; loading: boolean; error: string }>({ key: "", rows: [], loading: false, error: "" });
  const [revision, setRevision] = useState(0);
  const [operations, setOperations] = useState<{ key: string; submitting: Set<string>; errors: Record<string, string> }>({ key: "", submitting: new Set(), errors: {} });
  const request = useRef(0), operationEpoch = useRef(0), busy = useRef(new Set<string>());
  const scope = useRef({ key, projectId, runId, nodes, runStatus, active, readOnly });
  scope.current = { key, projectId, runId, nodes, runStatus, active, readOnly };
  useEffect(() => {
    operationEpoch.current++;
    busy.current.clear();
    setOperations({ key, submitting: new Set(), errors: {} });
    return () => { operationEpoch.current++; request.current++; busy.current.clear(); };
  }, [key]);
  useEffect(() => {
    if (!active || !runId) return;
    let live = true;
    let timer: number | undefined;
    const load = async () => {
      const sequence = ++request.current;
      setResult(previous => previous.key === key ? { ...previous, loading: previous.rows.length === 0 && !previous.error } : { key, rows: [], loading: true, error: "" });
      try {
        const rows = await api.nodeToolApprovals(projectId, runId);
        if (!live || sequence !== request.current || scope.current.key !== key) return;
        if (rows.some(row => row.projectId !== projectId || row.runId !== runId)) throw new Error("工具审批记录不属于当前项目或运行。");
        setResult({ key, rows, loading: false, error: "" });
      } catch (cause) {
        if (live && sequence === request.current && scope.current.key === key) setResult(previous => ({ key, rows: previous.key === key ? previous.rows : [], loading: false, error: String(cause) }));
      } finally {
        if (live && isActive(scope.current.runStatus ?? "")) timer = window.setTimeout(() => void load(), 1000);
      }
    };
    void load();
    return () => { live = false; request.current++; window.clearTimeout(timer); };
  }, [projectId, runId, key, active, runStatus, revision]);
  const refresh = useCallback(() => setRevision(value => value + 1), []);
  const decide = useCallback(async (approval: NodeToolApproval, decision: "approved" | "rejected") => {
    const current = scope.current;
    if (!current.active || current.readOnly || !current.runId || !isActive(current.runStatus ?? "") ||
        approval.projectId !== current.projectId || approval.runId !== current.runId ||
        !canDecideNodeToolApproval(approval, current.nodes, Date.now()) || busy.current.has(approval.id)) return;
    const sourceKey = current.key, epoch = operationEpoch.current;
    busy.current.add(approval.id);
    setOperations(previous => ({ key: sourceKey, submitting: new Set(busy.current), errors: previous.key === sourceKey ? { ...previous.errors, [approval.id]: "" } : {} }));
    try {
      const next = await api.decideNodeToolApproval(current.projectId, current.runId, approval.id, approval.finalArgsHash, decision);
      if (scope.current.key !== sourceKey || operationEpoch.current !== epoch) return;
      if (next.id !== approval.id || next.projectId !== current.projectId || next.runId !== current.runId || next.nodeRunId !== approval.nodeRunId || next.attempt !== approval.attempt || next.executionAttemptId !== approval.executionAttemptId || next.finalArgsHash !== approval.finalArgsHash) throw new Error("审批回执身份或参数已变化，请重新读取当前请求。");
      request.current++;
      setResult(previous => previous.key === sourceKey ? { ...previous, rows: previous.rows.map(row => row.id === next.id ? next : row) } : previous);
      refresh();
    } catch (cause) {
      if (scope.current.key === sourceKey && operationEpoch.current === epoch) setOperations(previous => ({ key: sourceKey, submitting: new Set(busy.current), errors: { ...(previous.key === sourceKey ? previous.errors : {}), [approval.id]: String(cause) } }));
    } finally {
      if (scope.current.key === sourceKey && operationEpoch.current === epoch) {
        busy.current.delete(approval.id);
        setOperations(previous => ({ key: sourceKey, submitting: new Set(busy.current), errors: previous.key === sourceKey ? previous.errors : {} }));
      }
    }
  }, [refresh]);
  return { approvals: result.key === key ? result.rows : [], loading: result.key !== key || result.loading, error: result.key === key ? result.error : "", operationErrors: operations.key === key ? operations.errors : {}, submitting: operations.key === key ? operations.submitting : new Set(), refresh, decide };
}
