import { useEffect, useId, useLayoutEffect, useRef, useState } from "react";
import { Modal } from "@/components/ui";
import { ReviewView } from "./ReviewView";
import { DeliverableManifest } from "./Deliverables.tsx";
import { AssessmentReport } from "./AssessmentReportView";
import { assessmentLocation, assessmentReceipt } from "./assessmentReport";
import type { NodeMessageState } from "./NodeSession";
import type { FlowNode, NodeRun, RunDetail } from "./types";
import { dateTime, isActive, statusLabels } from "./types";
import { useStableOverflowGutter } from "./useStableOverflowGutter";

const failures: Record<string, [string, string]> = {
  config_missing: ["配置缺失", "检查该节点的 CLI、供应商和模型配置。"],
  permission_denied: ["权限不足", "核对项目文件范围和该节点的 CLI 权限。"],
  quota_or_model: ["额度或模型不可用", "核对供应商额度、连接和模型可用性。"],
  timeout: ["执行超时", "查看失败原因与会话记录后重试；可在重试时改配可用的 CLI 与模型。"],
  exec_failed: ["执行失败", "查看实际失败原因与会话记录。"],
  review_rejected: ["评审不通过", "核对评审意见与退回节点。"],
  tool_result_unknown: ["工具结果未知", "外部副作用状态无法确认，已禁止自动重放；请人工核对后再决定是否重试。"],
};

export function RunStatusBadge({ status }: { status: string }) {
  return <span className={`cr143-run-badge ${status}`}>{status === "rework" ? "返工中" : statusLabels[status] ?? status}</span>;
}

const asRecord = (value: unknown): Record<string, unknown> => value && typeof value === "object" && !Array.isArray(value) ? value as Record<string, unknown> : {};
const businessText = (value: unknown): string => {
  if (typeof value === "string") return value;
  if (Array.isArray(value)) return value.map(businessText).filter(Boolean).join("、");
  const record = asRecord(value);
  return [record.name, record.title, record.label, record.description, record.path].find(item => typeof item === "string") as string ?? "";
};

function inputDescription(node: NodeRun, run: RunDetail): string {
  const rows = Array.isArray(node.consumed) ? node.consumed : [];
  const actual = rows.map(value => {
    const item = asRecord(value);
    const producer = [...run.nodes, ...run.history].find(candidate => candidate.id === item.nodeRunId || candidate.nodeId === item.nodeId);
    return businessText(item.path) || (producer ? `${producer.title}${typeof item.attempt === "number" ? ` · 尝试 ${item.attempt}` : ""}` : businessText(item.label));
  }).filter(Boolean);
  if (actual.length) return [...new Set(actual)].join("、");
  const config = node.config;
  return businessText(config.inputMaterials ?? config.inputDescription ?? config.inputInfo ?? config.input ?? config.inputFiles) || run.definition.edges
    .filter(edge => edge.to === node.nodeId && (edge as typeof edge & { kind?: string }).kind !== "return")
    .map(edge => run.definition.nodes.find(item => item.id === edge.from)?.title).filter(Boolean).join("、") || "本次未记录输入资料";
}

function EndDecision({ disabled, onDecide }: { disabled: boolean; onDecide: (status: "succeeded" | "failed", reason: string) => Promise<void> }) {
  const inputId = useId();
  const [reason, setReason] = useState(""), [error, setError] = useState(""), [saving, setSaving] = useState(false);
  const pending = useRef(false), input = useRef<HTMLTextAreaElement>(null);
  const decide = async (status: "succeeded" | "failed") => {
    if (pending.current || disabled) return;
    if (!reason.trim()) { setError("请填写确认理由。"); input.current?.focus(); return; }
    pending.current = true; setSaving(true); setError("");
    try { await onDecide(status, reason.trim()); }
    catch (cause) { setError(String(cause)); }
    finally { pending.current = false; setSaving(false); }
  };
  return <section className="cr143-end-decision">
    <p className="orch-hint">该历史节点等待本机用户决定。</p>
    <div className="orch-field"><label htmlFor={inputId}>确认理由</label><textarea id={inputId} ref={input} value={reason} onChange={event => setReason(event.target.value)} disabled={disabled || saving} maxLength={4000} aria-invalid={!!error} /></div>
    {error && <p className="orch-error" role="alert">{error}</p>}
    <div className="cr143-popover-actions"><button type="button" className="orch-btn primary" disabled={disabled || saving} onClick={() => void decide("succeeded")}>确认成功</button><button type="button" className="orch-btn" disabled={disabled || saving} onClick={() => void decide("failed")}>确认失败</button></div>
    <p className="orch-hint">首次决定保留时间和理由；流程成功仍需业务验收。</p>
  </section>;
}

export type NodeDetailState = "loading" | "error" | "ready";

export function RunNodePopover({ run, node, snapshot, attempts, anchor, messages, disabled, readOnly, busy, detailState = "ready", detailError = "", onRetryDetail, deliverableDetails, onSelectSource, onRetrySource, onClose, onAttempt, onSession, onRetry, onReview, onEndDecide }: {
  run: RunDetail; node: NodeRun | null; snapshot: FlowNode; attempts: NodeRun[]; anchor: HTMLElement | null;
  messages: NodeMessageState; disabled: boolean; readOnly: boolean; busy: boolean;
  /* CR-227：节点输出正文、产物与评审会话按需读取的加载状态；缺省 ready 表示节点已完整（旧调用方与夹具兼容）。 */
  detailState?: NodeDetailState; detailError?: string; onRetryDetail?: () => void;
  deliverableDetails?: Record<string, { status: NodeDetailState; node?: NodeRun; error?: string }>;
  onSelectSource?: (nodeId: string) => void; onRetrySource?: (nodeId: string) => void;
  onClose: () => void; onAttempt: (id: string) => void; onSession: () => void;
  onRetry: (mode: "retry" | "resume") => void;
  onReview: (verdict: "pass" | "fail", reason: string) => Promise<void>;
  onEndDecide: (status: "succeeded" | "failed", reason: string) => Promise<void>;
}) {
  const popover = useRef<HTMLElement>(null), closeButton = useRef<HTMLButtonElement>(null);
  useStableOverflowGutter(popover, ".cr143-run-popover-body, .modal-body:has(> .cr143-output-detail)");
  const [position, setPosition] = useState({ left: 12, top: 65, maxHeight: 560 });
  const headingId = useId();
  const config = node?.config ?? snapshot.config;
  const assessmentV2 = run.definition.nodes.find(item => item.type === "start")?.config.templateId === "refactor-assessment@2";
  const status = node?.status ?? "pending";
  const [showOutput, setShowOutput] = useState(false);
  useLayoutEffect(() => {
    const place = () => {
      const bounds = anchor?.getBoundingClientRect();
      const width = Math.min(350, window.innerWidth - 24);
      const left = !bounds || window.innerWidth <= 720 ? 12 : bounds.right + 14 + width <= window.innerWidth - 12 ? bounds.right + 14 : Math.max(12, bounds.left - width - 14);
      const top = Math.max(12, Math.min(bounds?.top ?? 65, Math.max(12, window.innerHeight - 560)));
      const maxHeight = Math.max(160, window.innerHeight - top - 16);
      setPosition(previous => previous.left === left && previous.top === top && previous.maxHeight === maxHeight ? previous : { left, top, maxHeight });
    };
    // 会话返回的父布局、画布缩放与视口滚动会晚于浮层挂载，按实际布局变化重测锚点。
    const observer = new ResizeObserver(place);
    for (let element = anchor; element; element = element.parentElement) observer.observe(element);
    place(); window.addEventListener("resize", place); document.addEventListener("scroll", place, true);
    return () => { observer.disconnect(); window.removeEventListener("resize", place); document.removeEventListener("scroll", place, true); };
  }, [anchor, snapshot.id]);
  useEffect(() => {
    closeButton.current?.focus({ preventScroll: true });
  }, [snapshot.id, onClose]);
  useEffect(() => {
    // 结果弹窗在顶层时，由原生对话框处理 Escape 和遮罩点击。
    if (showOutput) return;
    const escape = (event: KeyboardEvent) => { if (event.key === "Escape" && !event.defaultPrevented) { event.preventDefault(); onClose(); } };
    const outside = (event: PointerEvent) => {
      if (!(event.target instanceof Node) || popover.current?.contains(event.target) || event.target instanceof Element && event.target.closest("[data-node-id]")) return;
      onClose();
    };
    window.addEventListener("keydown", escape); document.addEventListener("pointerdown", outside);
    return () => { window.removeEventListener("keydown", escape); document.removeEventListener("pointerdown", outside); };
  }, [onClose, showOutput]);
  useEffect(() => { setShowOutput(false); }, [node?.id]);
  const closeOutput = () => setShowOutput(false);
  const current = !!node && run.nodes.some(item => item.id === node.id);
  const failure = node?.failureClass && ["failed", "blocked"].includes(status) ? failures[node.failureClass] : undefined;
  const reason = status === "cancelled" ? node?.reason?.replace(/^cancelled\s*[:：]\s*/i, "") : node?.reason;
  const members = node?.review?.config.members ?? (Array.isArray(config.members) ? config.members.map(asRecord) : []);
  const cliNode = ["exec", "review"].includes(snapshot.type) || snapshot.type === "join" && config.mode === "model";
  // CR-227：节点详情按需读取未完成或失败时，不把「尚未读取」误判为「没有输出/没有会话」。
  const detailPending = detailState !== "ready";
  const hasSession = !!node && !detailPending && (!!messages.messages?.length || cliNode && !!node.output);
  const output = asRecord(node?.artifact);
  const handoff = asRecord(output.handoff);
  const outputPath = businessText(output.path ?? handoff.path);
  const outputName = businessText(output.name ?? output.filename ?? config.outputLabel ?? config.outputName ?? config.outputTarget) || outputPath.replace(/\\/g, "/").split("/").slice(-1)[0] || "节点执行结果";
  const outputDescription = businessText(output.description ?? output.note ?? config.outputDescription) || "该尝试已经归档的输出。";
  const outputTime = typeof output.createdAt === "number" ? output.createdAt : typeof handoff.createdAt === "number" ? handoff.createdAt : node?.endedAt;
  const reference = businessText(config.referenceInfo ?? config.referenceInformation ?? config.reference ?? config.references ?? config.referenceFiles) || "本次未配置参考信息";
  const memberPrompt = (member: unknown) => { const value = asRecord(member); return businessText(value.role ?? value.prompt); };
  const waitingDecision = !!node && ["end", "human"].includes(node.type) && status === "waiting_human";
  const decision = (() => { try { return asRecord(asRecord(JSON.parse(node?.output ?? "null")).humanDecision); } catch { return {}; } })();
  const outgoing = run.definition.edges.filter(edge => edge.from === snapshot.id);
  const returnEdge = outgoing.find(edge => (edge as typeof edge & { kind?: string }).kind === "return");
  const returnTo = run.definition.nodes.find(item => item.id === returnEdge?.to)?.title;
  return <aside className="cr143-run-popover" ref={popover} role="dialog" aria-labelledby={headingId} style={position}>
    <header className="cr143-run-popover-head"><b id={headingId}>{snapshot.title}</b><RunStatusBadge status={status} /><button type="button" className="cr143-icon-button" ref={closeButton} aria-label="关闭节点信息" onClick={onClose}>×</button></header>
    <div className="cr143-run-popover-body">
      {attempts.length > 1 && <div className="orch-field"><label htmlFor={`${headingId}-attempt`}>本次尝试</label><select id={`${headingId}-attempt`} aria-label="选择节点尝试" value={node?.id ?? ""} onChange={event => onAttempt(event.target.value)}>{attempts.map(item => <option value={item.id} key={item.id}>第 {item.attempt} 次 · {statusLabels[item.status] ?? item.status}</option>)}</select></div>}
      {!node && <p className="orch-hint">该节点没有尝试记录，以下为本次运行保存的配置。</p>}
      {["exec", "review"].includes(snapshot.type) || snapshot.type === "join" && config.mode === "model" ? <>
        <dl className="cr143-run-info">
          <dt>CLI</dt><dd>{snapshot.type === "review" ? members.map(member => businessText(member.cli)).filter(Boolean).join("、") || "未记录" : businessText(config.cli) || "未记录"}</dd>
          <dt>模型</dt><dd>{snapshot.type === "review" ? members.map(member => businessText(member.model)).filter(Boolean).join("、") || "未记录" : businessText(config.model) || "未记录"}</dd>
          <dt>思考等级</dt><dd>{snapshot.type === "review" ? members.map(member => businessText(member.effort) || "默认").join("、") || "默认" : businessText(config.effort) || "默认"}</dd>
          <dt>本次尝试</dt><dd>{node ? `第 ${node.attempt} 次` : "尚未执行"}</dd>
          <dt>输入资料</dt><dd>{node ? inputDescription(node, run) : businessText(config.inputMaterials ?? config.inputFiles) || "尚未消费输入"}</dd>
          <dt>参考信息</dt><dd>{reference}</dd>
        </dl>
        <h3 className="cr143-popover-section">提示词</h3><div className="cr143-prompt-preview">{businessText(config.prompt) || "本次快照没有提示词记录。"}</div>
        {snapshot.type === "review" && members.some(member => memberPrompt(member)) && <div className="cr143-reviewer-prompts">{members.map((member, index) => memberPrompt(member) ? <details key={businessText(member.id) || index}><summary>{businessText(member.cli) || `成员 ${index + 1}`} · 提示词</summary><div className="cr143-prompt-preview">{memberPrompt(member)}</div></details> : null)}</div>}
      </> : snapshot.type === "start" ? <><p>{config.trigger === "cron" ? "定时执行" : "手动执行"}</p>{config.trigger === "cron" && <p>{String(config.cron ?? "未记录规则")}</p>}<p className="orch-hint">时区：{businessText(config.timezone) || "本地时区"}</p></> : snapshot.type === "branch" && config.mode !== "parallel" ? <>
        {assessmentV2 && snapshot.id === "decision" ? <p>宿主仅据授权范围内的具体缺口与新进展安排补充，最多两次；无可补材料或额度耗尽则结束，低分与未评分均不扣留报告。</p> : <><p>通过：继续执行后续节点。</p><p>不通过：{returnTo ? `返回「${returnTo}」。` : "按本次配置的分支执行。"}</p>{returnEdge && <p className="orch-hint">最多返工 {String(config.maxReturns ?? 3)} 次。</p>}</>}
      </> : snapshot.type === "end" ? <p>流程结束仅记录本次执行结果。</p> : <><p>{businessText(config.description ?? config.outputLabel) || "按本次运行保存的配置执行。"}</p>{node && <dl className="cr143-run-info"><dt>输入资料</dt><dd>{inputDescription(node, run)}</dd></dl>}</>}
      {reason && <p className={`cr143-node-reason${failure ? " error" : ""}`}>{reason}</p>}
      {failure && <p className="orch-error"><b>{failure[0]}</b>：{failure[1]}</p>}
      <h3 className="cr143-popover-section">输出结果</h3>
      {detailState === "loading" ? <p className="orch-hint" role="status">正在读取节点输出…</p>
        : detailState === "error" ? <p className="orch-error" role="alert">节点输出读取失败：{detailError || "未知错误"}。<button type="button" className="cr143-text-button" onClick={onRetryDetail}>重试</button></p>
        : node?.output || outputPath ? <article className="cr143-output-card">
        <b>{outputName}</b><p>{outputDescription}</p>
        <p>来源：{snapshot.title}{node ? ` · 第 ${node.attempt} 次尝试` : ""}</p>
        <p>{node && assessmentReceipt(run, node) ? assessmentLocation(run, node) ? "报告文件已生成并回读" : "完整正文已保留 · 文件未生成" : node?.status === "succeeded" ? "已生成" : "已记录"}{output.validationError ? " · 需要核对" : ""} · {outputTime == null ? "未记录时间" : dateTime(outputTime)}</p>
        <button type="button" className="cr143-text-button" aria-haspopup="dialog" onClick={event => {
          event.currentTarget.focus({ preventScroll: true });
          setShowOutput(true);
        }}>查看结果</button>
      </article> : <p className="orch-hint">本次尚未记录输出结果。</p>}
      {(snapshot.type === "end" || snapshot.id === "summary" || snapshot.id === "report" || config.resultSummary === true || Array.isArray(config.deliverables) && config.deliverables.length > 0) && <DeliverableManifest definition={run.definition} run={run} details={deliverableDetails} onSelectNode={onSelectSource} onRetryNode={onRetrySource} />}
      {!!Object.keys(decision).length && <div className="cr143-node-reason"><b>已记录人工决定</b><p>{businessText(decision.reason)}</p><small>{typeof decision.decidedAt === "number" ? dateTime(decision.decidedAt) : "未记录时间"}</small></div>}
      {node?.review && <details className="cr143-review-discussion"><summary>评审讨论与结论</summary><ReviewView review={node.review} disabled={disabled || busy || !current || readOnly} onDecide={current && !readOnly ? onReview : undefined} /></details>}
      {waitingDecision && current && !readOnly && <EndDecision key={node.id} disabled={disabled || busy || run.status !== "waiting_human"} onDecide={onEndDecide} />}
      {current && !readOnly && node && ["failed", "blocked", "cancelled"].includes(node.status) && <div className="cr143-popover-actions"><button type="button" className="orch-btn" disabled={disabled || busy || isActive(run.status)} onClick={() => onRetry("retry")}>重跑当前节点</button><button type="button" className="orch-btn" disabled={disabled || busy || isActive(run.status)} onClick={() => onRetry("resume")}>从该节点继续</button></div>}
    </div>
    <footer className="cr143-run-popover-foot">
      {detailState === "loading" ? <small role="status">正在读取节点详情…</small>
        : detailState === "error" ? <><small>节点详情读取失败</small><button type="button" className="orch-btn" onClick={onRetryDetail}>重试</button></>
        : <><small>{messages.error ? "会话读取失败" : !node ? "尚未记录执行尝试" : messages.messages === null ? "正在读取会话…" : hasSession ? "本次运行的配置快照" : "此节点暂无 CLI 会话"}</small>
          {messages.error ? <button type="button" className="orch-btn" onClick={messages.reload}>重试</button> : hasSession && <button type="button" className="orch-btn primary" onClick={onSession}>查看会话 ↗</button>}</>}
    </footer>
    {showOutput && (node?.output || outputPath) && <Modal title="输出结果" onClose={closeOutput} width={560} footer={
      <button type="button" className="cr143-output-close" onClick={closeOutput}>关闭</button>
    }>
      <div className="cr143-output-detail">
        <h3>{outputName}</h3>
        <p>来源节点：{snapshot.title}</p>
        {outputPath && <p>文件地址：<span className="cr143-output-path">{outputPath}</span></p>}
        {node?.output ? node.artifact?.kind === "assessment_report" ? <AssessmentReport run={run} node={node} /> : <pre className="cr143-recorded-output" aria-label="本次记录的输出结果">{node.output}</pre> : <p>已记录文件引用，未归档正文。</p>}
      </div>
    </Modal>}
  </aside>;
}
