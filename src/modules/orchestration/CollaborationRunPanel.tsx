import { useEffect, useRef, useState } from "react";
import * as api from "./api";
import type { RunDetail } from "./types";
import "./collaboration.css";

export function CollaborationRunPanel({ projectId, run, authorized, readOnly, active = true, onChanged }: { projectId: string; run: RunDetail; authorized: boolean; readOnly: boolean; active?: boolean; onChanged?: () => void }) {
  const [data, setData] = useState<api.CollaborationView | null>(null), [error, setError] = useState(""), [loading, setLoading] = useState(true), [busy, setBusy] = useState(false), [reload, setReload] = useState(0);
  const sequence = useRef(0), busyRef = useRef(false);
  const canOperate=authorized&&!readOnly&&active&&["running","waiting_human"].includes(run.status);
  useEffect(() => {
    const current = ++sequence.current; setData(null); setError(""); setLoading(true); setBusy(false); busyRef.current = false;
    if (!active || !authorized) { setLoading(false); return; }
    let cancelled = false;
    void api.collaborationGet(projectId, run.id).then(value => { if (!cancelled && sequence.current === current) setData(value); }).catch(reason => { if (!cancelled && sequence.current === current) setError(String(reason)); }).finally(() => { if (!cancelled && sequence.current === current) setLoading(false); });
    return () => { cancelled = true; sequence.current++; };
  }, [projectId, run.id, authorized, active, reload, run.status, run.completed]);
  const decide = async (proposal: api.CollaborationView["proposals"][number], approve: boolean) => {
    if (!data || busyRef.current || !canOperate) return;
    const current = sequence.current; busyRef.current = true; setBusy(true); setError("");
    try { await api.planPatchDecide(projectId, run.id, proposal.id, data.revision, approve); if (sequence.current === current) { setReload(value => value + 1); onChanged?.(); } }
    catch (reason) { if (sequence.current === current) setError(String(reason)); }
    finally { if (sequence.current === current) { busyRef.current = false; setBusy(false); } }
  };
  return <section className="cr231-panel" data-ui-version="UI-CR231-v1" aria-label="可靠协作">
    <div className="cr231-heading"><h2>可靠协作</h2><span>计划 r{data?.revision ?? "…"}</span><button type="button" className="orch-btn" disabled={loading || busy || !authorized} onClick={() => setReload(value => value + 1)}>刷新</button></div>
    {!authorized ? <p className="cr231-notice" role="status">当前没有该项目的操作权限。</p> : loading ? <p role="status">正在读取协作记录…</p> : null}
    {error && <p className="cr231-notice" role="alert">协作记录读取或操作失败：{error}。点击刷新重试。</p>}
    {data?.legacy ? <p className="cr231-notice">此运行使用旧合同，按原方式显式继续；未自动升级。</p> : data && <>
      <p className="cr231-meta">单特性 {String((run.definition.nodes.find(node => node.type === "start")?.config.collaboration as Record<string, unknown> | undefined)?.featureId ?? "")} · 已知费用 {data.knownCost === null ? "未知" : "¥" + data.knownCost.toFixed(2)}{data.unknownUsage > 0 ? " · 部分 usage 未知" : ""}</p>
      <div className="cr231-list" tabIndex={0} aria-label="交接与恢复记录">{data.nodes.length ? data.nodes.map(item => {
        const node = [...run.nodes, ...run.history].find(candidate => candidate.id === item.nodeRunId);
        return <div className="cr231-row" key={item.bindingId}><div>{node?.title ?? "节点"}<small>尝试 {item.binding.sourceAttempt} · {item.schema ?? "待发布"} · 生产版本 {item.producerRevision ?? "—"}</small><small>{item.originalVerified ? "原件 hash 已校验" : "原件待核对"} · 未决问题 {item.unresolvedCount ?? "未知"}</small></div><span>{node?.failureClass === "recovery_unknown" ? "恢复阻塞，效果未知" : item.deliveryStage === "delivered" ? "已交付，未证明读取" : item.deliveryStage === "read" || item.deliveryStage === "validated" ? "有读取记录" : item.deliveryStage === "offered" ? "已提供，未证明读取" : item.handoffId ? "已发布交接" : "等待封存产物"}</span></div>;
      }) : <p>尚无协作交接记录。</p>}</div>
      {data.proposals.map(proposal => <section className="cr231-proposal" key={proposal.id}>
        <h3>后续计划提案</h3><p title={proposal.patch.reason}>{proposal.patch.objective} · 提案 {proposal.id} · 基于 r{proposal.baseRevision}</p>
        <div className="cr231-diff" tabIndex={0} aria-label="计划差异">{proposal.patch.operations.map((operation,index)=>(operation.op==="replace"?"~ ":"+ ")+String(operation.title??"步骤 "+(index+1))).join("\n")}</div>
        <p>预留 {proposal.patch.reserveCalls} 次模型调用 · 根调用上限 {String((run.definition.nodes.find(node => node.type === "start")?.config.collaboration as Record<string, unknown> | undefined)?.maxCalls ?? "—")} · 不修改现有人工门</p>
        {proposal.reasonCode && <p className="cr231-notice">提案尚未满足批准边界：{proposal.reasonCode}；不会派发。</p>}
        <div className="cr231-actions"><button type="button" className="orch-btn primary" disabled={busy || !canOperate || proposal.status !== "pending" || !!proposal.reasonCode} onClick={() => void decide(proposal, true)}>批准并应用</button><button type="button" className="orch-btn" disabled={busy || !canOperate || proposal.status !== "pending"} onClick={() => void decide(proposal, false)}>拒绝提案</button></div>
        <p role="status">{proposal.status === "approved" ? "已批准并应用；原计划及历史尝试保留。" : proposal.status === "rejected" ? "已拒绝；保留原计划。" : proposal.status === "expired" ? "计划已更新，本提案过期；请重新生成。" : "尚未批准，不会派发新增节点。"}</p>
      </section>)}
    </>}
  </section>;
}
