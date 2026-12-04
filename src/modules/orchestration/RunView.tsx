import { useCallback, useEffect, useRef, useState } from "react";
import { useToast } from "@/components/ui";
import { FlowCanvas } from "./FlowCanvas";
import { ReviewView } from "./ReviewView";
import * as api from "./api";
import type { FlowSummary, NodeRun, RunDetail, RunSummary } from "./types";
import { dateTime, duration, isActive, statusLabels, triggerLabels } from "./types";

const failures: Record<string, [string, string]> = {
  config_missing: ["配置缺失", "检查 CLI 安装状态及供应商、模型配置，再新建尝试。"],
  permission_denied: ["权限 / 授权不足", "核对项目执行授权、文件范围和 CLI 权限；明确授权后再重试。"],
  quota_or_model: ["额度或模型不可用", "检查供应商额度、连接与模型可用性，再重试。"],
  timeout: ["执行超时", "检查任务范围；可在新版本调整时长上限，再整体重跑。"],
  exec_failed: ["执行失败", "查看日志与失败原因，修复后重试。"],
  review_rejected: ["评审未通过", "查看评审意见与反对理由，修订输入后重新评审。"],
};
export function StatusBadge({ status }: { status: string }) { return <span className={`orch-status ${status}`}>{statusLabels[status] ?? status}</span>; }
function configuredReviewMembers(node: NodeRun): { cli: string; model: string }[] {
  if (node.review) return node.review.config.members;
  return Array.isArray(node.config.members) ? node.config.members.flatMap(member => member && typeof member === "object" && typeof member.cli === "string" && typeof member.model === "string" ? [{ cli: member.cli, model: member.model }] : []) : [];
}
function EndDecision({ disabled, onDecide }: { disabled: boolean; onDecide: (status: "succeeded" | "failed", reason: string) => Promise<void> }) {
  const [reason, setReason] = useState(""), [error, setError] = useState(""), [saving, setSaving] = useState(false);
  const pending = useRef(false), input = useRef<HTMLTextAreaElement>(null);
  const decide = async (status: "succeeded" | "failed") => {
    if (pending.current || disabled) return;
    if (!reason.trim()) { setError("请填写确认理由。"); input.current?.focus(); return; }
    pending.current = true; setSaving(true); setError("");
    try { await onDecide(status, reason.trim()); } catch (e) { setError(String(e)); } finally { pending.current = false; setSaving(false); }
  };
  return <div className="orch-end-confirm"><div className="orch-note warn">全部前置步骤已完成，等待本机用户确认结束结果。</div><div className="orch-field"><label htmlFor="orch-end-reason">确认理由</label><textarea id="orch-end-reason" ref={input} value={reason} onChange={e => setReason(e.target.value)} disabled={disabled || saving} maxLength={4000} aria-invalid={!!error} /></div>{error && <p className="orch-error" role="alert">{error}</p>}<button className="orch-btn primary" disabled={disabled || saving} onClick={() => void decide("succeeded")}>确认成功</button>{" "}<button className="orch-btn" disabled={disabled || saving} onClick={() => void decide("failed")}>确认失败</button><p className="orch-hint">记录决定人、时间和理由；确认后不能覆盖首次决定。流程成功不代替需求验收。</p></div>;
}
function NodeDetail({ node, run, authorized, busy, readOnly, onRetry, onReview, onEndDecide }: { node: NodeRun; run: RunDetail; authorized: boolean; busy: boolean; readOnly: boolean; onRetry: (mode: "retry" | "resume") => void; onReview: () => void; onEndDecide: (status: "succeeded" | "failed", reason: string) => Promise<void> }) {
  const failure = node.failureClass ? failures[node.failureClass] : null;
  const upstream = run.definition.edges.filter(edge => edge.to === node.nodeId).map(edge => ({ edge, node: run.nodes.find(item => item.nodeId === edge.from) }));
  let decision: { status: string; decidedAt: number; reason: string } | undefined;
  if (node.type === "end" && node.output) {
    try { const value: unknown = JSON.parse(node.output); if (value && typeof value === "object" && "humanDecision" in value) { const record = value.humanDecision; if (record && typeof record === "object" && "status" in record && "decidedAt" in record && "reason" in record && typeof record.status === "string" && typeof record.decidedAt === "number" && typeof record.reason === "string") decision = { status: record.status, decidedAt: record.decidedAt, reason: record.reason }; } } catch { /* 非人工结束的旧输出仍在日志中显示。 */ }
  }
  if (!readOnly && ["end", "human"].includes(node.type) && node.status === "waiting_human") return <div className="orch-card orch-node-detail"><h4>{node.title} · 尝试 {node.attempt}</h4>{["approvalScope", "passRule", "checklist"].map(key => node.config[key] ? <p className="orch-note" key={key}>{String(node.config[key])}</p> : null)}<EndDecision key={node.id} disabled={!authorized || busy || run.status !== "waiting_human"} onDecide={onEndDecide} /></div>;
  return <div className="orch-card orch-node-detail">
    <h4>{node.title} · 尝试 {node.attempt}</h4><StatusBadge status={node.status} />
    {decision && <div className="orch-note"><b>人工确认：{statusLabels[String(decision.status)] ?? node.status}</b><p>本机用户 · {dateTime(Number(decision.decidedAt))}</p><p>{String(decision.reason ?? "")}</p><span className="orch-hint">首次决定已留痕。</span></div>}
    <dl className="orch-dl"><dt>CLI / 模型</dt><dd>{node.type === "review" ? configuredReviewMembers(node).map(member => `${member.cli} / ${member.model}`).join("；") || "评审成员尚未配置" : `${String(node.config.cli ?? "—")} / ${String(node.config.model ?? "—")}`}</dd><dt>开始</dt><dd>{dateTime(node.startedAt)}</dd><dt>结束</dt><dd>{dateTime(node.endedAt)}</dd><dt>耗时 / 重试</dt><dd>{duration(node.startedAt, node.endedAt)} / {Math.max(0, node.attempt - 1)} 次</dd><dt>Token / 费用</dt><dd>{node.usage.inputTokens == null || node.usage.outputTokens == null ? "未知" : (node.usage.inputTokens + node.usage.outputTokens).toLocaleString()} / {node.usage.cost == null ? "未知" : node.usage.cost.toLocaleString()}</dd></dl>
    {!!upstream.length && <div className="orch-upstream"><b>依赖上游</b>{upstream.map(({ edge, node: upstreamNode }) => <div key={edge.id}><span>{upstreamNode?.title ?? edge.from}</span><StatusBadge status={upstreamNode?.status ?? "pending"} /><small>{run.edges[edge.id] === "skipped" ? "未选中，不参与汇聚" : run.edges[edge.id] === "pending" ? "分支选择未确定" : ""}</small></div>)}</div>}
    {node.reason && <div className={`orch-note ${node.failureClass ? "warn" : ""}`}>{node.reason}</div>}
    {failure && <div className="orch-error"><b>{failure[0]}</b><p>{failure[1]}</p></div>}
    {node.review?.conclusion?.verdict === "fail" && <div className="orch-note warn">评审不通过：协议已形成结论，可由分支进入返工；这不是调用执行失败。</div>}
    {node.review && !readOnly && <button className="orch-btn primary" onClick={onReview}>查看评审讨论{node.review.phase === "waiting_human" ? " / 人工终裁" : ""}</button>}
    {!readOnly && ["failed", "blocked", "cancelled"].includes(node.status) && <div className="orch-actions"><button className="orch-btn" disabled={!authorized || busy || isActive(run.status)} onClick={() => onRetry("retry")}>重跑当前节点</button><button className="orch-btn" disabled={!authorized || busy || isActive(run.status)} onClick={() => onRetry("resume")}>从该节点继续</button></div>}
    {!readOnly && <>
      <p className="orch-hint">重试追加新的尝试，保留原记录；消费的输入版本见下方快照。</p>
      <details><summary>固定输入与消费版本</summary><pre className="orch-log">{JSON.stringify(node.consumed, null, 2)}</pre>{node.input && <pre className="orch-log">{node.input}</pre>}</details>
      <details><summary>输出 / 日志</summary><pre className="orch-log">{node.output ?? "当前没有输出；未产生输出不代表执行成功。"}</pre></details>
    </>}
    <details open={!!node.artifact}><summary>产物引用{node.artifact?.kind === "draft" ? " · 草稿" : ""}</summary>{node.artifact ? <pre className="orch-log">{JSON.stringify(node.artifact, null, 2)}</pre> : <p className="orch-hint">当前节点尚无产物。</p>}</details>
  </div>;
}

export function RunView({ projectId, flows, initialFlowId, initialRunId, authorized, active = true, readOnly = false, onOpenOriginal }: { projectId: string; flows: FlowSummary[]; initialFlowId: string | null; initialRunId: string | null; authorized: boolean; active?: boolean; readOnly?: boolean; onOpenOriginal?: (run: RunSummary) => void }) {
  const toast = useToast();
  const [flowId, setFlowId] = useState(initialFlowId ?? ""), [status, setStatus] = useState("");
  const [runs, setRuns] = useState<RunSummary[]>([]), [runId, setRunId] = useState(initialRunId), [run, setRun] = useState<RunDetail | null>(null);
  const [selected, setSelected] = useState<string | null>(null), [reviewNode, setReviewNode] = useState<string | null>(null);
  const [error, setError] = useState(""), [loading, setLoading] = useState(true), [busy, setBusy] = useState(false);
  const [detailError, setDetailError] = useState("");
  const [detailReload, setDetailReload] = useState(0);
  const request = useRef(0), detailRequest = useRef(0);
  useEffect(() => { setFlowId(initialFlowId ?? ""); setReviewNode(null); if (initialRunId) { setStatus(""); setRunId(initialRunId); } }, [initialFlowId, initialRunId]);
  const refresh = useCallback(async (quiet = false) => {
    const seq = ++request.current;
    if (!quiet) setLoading(true);
    try {
      const list = await api.runList(projectId, flowId || undefined, status);
      if (seq !== request.current) return;
      if (list.some(item => item.projectId !== projectId)) throw new Error("流程运行项目不匹配");
      setRuns(list); setError("");
      setRunId(previous => previous ?? list[0]?.id ?? null);
    }
    catch (e) { if (seq === request.current) setError(String(e)); }
    finally { if (seq === request.current) setLoading(false); }
  }, [projectId, flowId, status]);
  useEffect(() => {
    if (!active) return;
    let live = true;
    let timer: number | undefined;
    const load = async (quiet = false) => {
      await refresh(quiet);
      if (live) timer = window.setTimeout(() => void load(true), 1500);
    };
    void load();
    return () => { live = false; request.current++; window.clearTimeout(timer); };
  }, [active, refresh]);
  useEffect(() => {
    if (!runId) { setRun(null); setDetailError(""); return; }
    if (!active) return;
    let live = true;
    let timer: number | undefined;
    const load = async () => {
      const seq = ++detailRequest.current;
      try {
        const value = await api.runGet(projectId, runId);
        if (!live || seq !== detailRequest.current) return;
        if (value.id !== runId || value.projectId !== projectId) throw new Error("流程运行身份不匹配");
        setRun(value); setDetailError("");
        setSelected(old => old && value.nodes.some(node => node.nodeId === old) ? old : value.nodes.find(node => ["running", "failed", "waiting_human"].includes(node.status))?.nodeId ?? value.nodes[0]?.nodeId ?? null);
      } catch (e) { if (live && seq === detailRequest.current) setDetailError(String(e)); }
      finally { if (live) timer = window.setTimeout(() => void load(), 1500); }
    };
    setDetailError(""); void load();
    return () => { live = false; detailRequest.current++; window.clearTimeout(timer); };
  }, [projectId, runId, active, detailReload]);
  const changeRun = (next: RunDetail) => { setRunId(next.id); setRun(next); void refresh(true); };
  const action = async (call: () => Promise<RunDetail>) => { if (busy || readOnly) return; setBusy(true); setError(""); try { changeRun(await call()); } catch (e) { setError(String(e)); toast(String(e), "err"); } finally { setBusy(false); } };
  const currentRun = run?.id === runId && run.projectId === projectId ? run : null;
  const selectedNode = currentRun?.nodes.find(node => node.nodeId === selected) ?? null;
  const review = currentRun?.nodes.find(node => node.nodeId === reviewNode);
  const reverseRun = currentRun?.definition.direction === "reverse";
  return <div className="orch-runs" data-testid="orchestration-runs">
    <div className="orch-run-filters"><label>流程 <select aria-label="按流程筛选运行" value={flowId} onChange={e => { setFlowId(e.target.value); setRunId(null); }}><option value="">全部流程</option>{flows.map(flow => <option key={flow.id} value={flow.id}>{flow.name}</option>)}</select></label><label>状态 <select aria-label="按状态筛选运行" value={status} onChange={e => { setStatus(e.target.value); setRunId(null); }}><option value="">全部状态</option>{["running", "queued", "waiting_human", "succeeded", "failed", "stopping", "cancelled"].map(value => <option key={value} value={value}>{statusLabels[value]}</option>)}</select></label><button className="orch-btn" onClick={() => void refresh()}>刷新</button></div>
    {error && <div className="orch-banner" role="alert">运行记录读取或操作失败：{error}</div>}
    <div className="orch-run-layout">
      <div className="orch-run-list" aria-label="流程运行历史">
        {loading ? <p className="orch-hint" role="status">读取运行记录…</p> : !runs.length ? !error && <div className="orch-empty"><b>暂无匹配的运行</b><p>发布流程后可立即运行，或启用定时调度。</p></div> : runs.map(item => <button className={`orch-run-card ${item.id === runId ? "on" : ""}`} aria-pressed={item.id === runId} key={item.id} onClick={() => { setReviewNode(null); setRunId(item.id); }}><b>{item.name} · v{item.versionNo}</b><StatusBadge status={item.status} /><span>{triggerLabels[item.trigger] ?? item.trigger} · {item.completed}/{item.total} 节点</span><span>开始：{dateTime(item.startedAt)}</span><span>结束：{dateTime(item.endedAt)} · {duration(item.startedAt, item.endedAt)}</span><span>Token {item.tokens == null ? "未知" : item.tokens.toLocaleString()} · 费用 {item.cost == null ? "未知" : item.cost.toLocaleString()}</span></button>)}
      </div>
      <div className="orch-runwrap">
        {detailError && <div className="orch-banner" role="alert">无法读取运行详情：{detailError}<button className="orch-btn" onClick={() => setDetailReload(value => value + 1)}>重试</button></div>}
        {!currentRun || !run ? !detailError && <div className="orch-empty"><b>{runId ? "读取运行详情…" : "选择一次运行"}</b></div> : review?.review ? <><button className="orch-btn" onClick={() => setReviewNode(null)}>← 返回运行详情</button><ReviewView review={review.review} disabled={busy || !authorized} onDecide={async (verdict, reason) => { const next = await api.reviewDecide(projectId, run.id, review.id, verdict, reason); changeRun(next); }} /></> : <>
          <div className="orch-run-head"><h2>{run.name} · {run.id}</h2><StatusBadge status={run.status} /><div className="orch-kv"><span>触发：{triggerLabels[run.trigger]}</span><span>开始：{dateTime(run.startedAt)}</span><span>版本：v{run.versionNo}</span></div><div className="orch-spacer" />{readOnly ? onOpenOriginal && <button className="orch-btn" onClick={() => onOpenOriginal(run)}>查看原运行</button> : isActive(run.status) && run.status !== "stopping" && <button className="orch-btn" disabled={busy} onClick={() => void action(() => api.runCancel(projectId, run.id))}>取消运行</button>}</div>
          <div className="orch-run-summary"><span>计划：{dateTime(run.plannedAt)} · 实际：{dateTime(run.startedAt)} · 偏差：{run.plannedAt == null || run.startedAt == null ? "—" : `${Math.round((run.startedAt - run.plannedAt) / 1000)} 秒`} · 节点 {run.completed} / {run.total}</span>{!readOnly && <button className="orch-btn" disabled={busy || !authorized || isActive(run.status) || reverseRun} title={reverseRun ? "逆向运行必须回编排页重新确认计划与源码发送范围" : "使用当前发布版本重新创建运行"} onClick={() => void action(() => api.runRetry(projectId, run.id, "", "rerun"))}>整体重跑</button>}</div>
          {reverseRun && <p className="orch-hint">逆向运行不能整体重跑；请回「任务 → 编排」重新确认计划、执行器和源码发送范围。</p>}
          <p className="orch-hint">本次运行使用固定 v{run.versionNo}。编辑草稿或发布新版本不会改变此运行。</p>
          {run.reason && <div className="orch-note warn">{run.reason}</div>}
          <div className="orch-rundetail"><div className="orch-card"><h4>{readOnly ? "AI 执行过程" : "节点进度"}</h4>{run.nodes.map((node, index) => <button className={`orch-node-row ${selected === node.nodeId ? "on" : ""}`} aria-pressed={selected === node.nodeId} key={node.id} onClick={() => setSelected(node.nodeId)}><span className="idx">{index + 1}</span><span><b>{node.title}</b><small>{node.reason || (node.type === "start" ? `${triggerLabels[run.trigger]}触发` : `尝试 ${node.attempt}`)}</small></span><small className="orch-row-cli">{String(node.config.cli ?? (node.type === "review" ? configuredReviewMembers(node).map(member => member.cli).join(" / ") || "多成员评审" : "—"))}</small><StatusBadge status={node.status} /></button>)}{isActive(run.status) && <div className="orch-note orch-run-progress-note">{run.status === "waiting_human" && run.nodes.some(node => node.type === "end" && node.status === "waiting_human") ? run.nodes.every(node => node.type === "end" || ["succeeded", "skipped"].includes(node.status)) ? "全部前置步骤已完成，结束节点等待人工确认。" : "结束节点等待人工确认；其他并行节点状态见上方。" : "汇聚／分支未放行节点保持等待，不显示为成功。"}</div>}</div>{selectedNode && <NodeDetail key={selectedNode.id} node={selectedNode} run={run} authorized={authorized} busy={busy} readOnly={readOnly} onRetry={mode => void action(() => api.runRetry(projectId, run.id, selectedNode.nodeId, mode))} onReview={() => setReviewNode(selectedNode.nodeId)} onEndDecide={async (status, reason) => changeRun(await api.endDecide(projectId, run.id, selectedNode.id, status, reason))} />}</div>
          <details className="orch-card"><summary>{readOnly ? "查看原计划与运行状态" : "依赖图与运行状态"}</summary><div className="orch-run-canvas"><FlowCanvas definition={run.definition} selected={selected} onSelect={setSelected} onChange={() => undefined} runs={run.nodes} readonly /></div></details>
          {!!run.history.length && <details className="orch-card"><summary>历史尝试（{run.history.length}）</summary>{run.history.map(node => <div className="orch-history" key={node.id}><b>{node.title} · 尝试 {node.attempt}</b><StatusBadge status={node.status} /><span>{dateTime(node.endedAt)}</span>{!readOnly && <details><summary>原输入与输出</summary><pre className="orch-log">{JSON.stringify({ consumed: node.consumed, input: node.input, output: node.output, reason: node.reason }, null, 2)}</pre></details>}</div>)}</details>}
          <details className="orch-card"><summary>事件时间线</summary><pre className="orch-log">{run.events.map(event => `${dateTime(event.createdAt)} ${event.type}${readOnly ? "" : `\n${JSON.stringify(event.payload)}`}`).join("\n\n") || "暂无事件"}</pre></details>
        </>}
      </div>
    </div>
  </div>;
}
