import { useEffect, useId, useMemo, useState } from "react";
import type { ReviewMessage, ReviewSession } from "./review-types";
import { reviewRuleLabels, reviewVerdictLabels } from "./review-types";
import "./review.css";

export interface ReviewViewProps {
  review: ReviewSession;
  onDecide?: (verdict: "pass" | "fail", reason: string) => Promise<void>;
  disabled?: boolean;
}
const phases: Record<ReviewSession["phase"], string> = {
  gathering: "独立评审", discussing: "讨论中", concluding: "汇总结论", waiting_human: "等待人工终裁", done: "评审结束", failed: "评审未完成",
};
const stanceLabels: Record<string, string> = { agree: "同意", disagree: "反驳", supplement: "补充" };
function messageText(message: ReviewMessage) {
  if (message.failureClass || !message.opinion) return message.reason ?? "成员未返回有效意见";
  return message.opinion.reasons.join("；");
}

export function ReviewView({ review, onDecide, disabled = false }: ReviewViewProps) {
  const inputId = useId();
  const [reason, setReason] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  useEffect(() => { setReason(""); setError(""); }, [review.id]);
  const messages = useMemo(() => [...review.messages].sort((a, b) => a.round - b.round || a.createdAt - b.createdAt), [review.messages]);
  const decide = async (verdict: "pass" | "fail") => {
    if (busy || disabled || !onDecide) return;
    if (!reason.trim()) { setError("请填写决策理由。"); document.getElementById(inputId)?.focus(); return; }
    setBusy(true); setError("");
    try { await onDecide(verdict, reason.trim()); }
    catch (error) { setError(String(error)); }
    finally { setBusy(false); }
  };
  const conclusion = review.conclusion;
  const votes = conclusion?.votes ?? [];
  const compactResult = !!review.budgetStopReason || review.absentMembers.length > 0;
  const voteTags = <div className="orch-review-votes">{votes.map(vote => <span className="orch-review-vote" title={vote.reason} aria-label={`${vote.cli} · ${reviewVerdictLabels[vote.verdict]}：${vote.reason}`} key={vote.memberId}>{vote.cli} · {reviewVerdictLabels[vote.verdict]}</span>)}</div>;
  return <section className="orch-review" aria-label="评审讨论与结论" data-testid="review-view">
    {review.budgetStopReason && <div className="orch-review-banner" role="status">结论：未完成。{review.budgetStopReason}</div>}
    {review.absentMembers.length > 0 && <div className="orch-review-banner" role="status">{review.absentMembers.map(absent => {
      const member = review.config.members.find(member => member.id === absent.memberId);
      return <div key={absent.memberId}>成员 {member?.cli ?? absent.memberId} 缺席：{absent.reason}（{absent.round === 0 ? "独立评审" : `第 ${absent.round} 轮`}）；缺席不算赞成。</div>;
    })}</div>}
    {review.phase === "waiting_human" && <div className="orch-review-card orch-review-human">
      <h3>等待人工终裁</h3><p>模型意见与人工决定分别留痕。</p>
      <label htmlFor={inputId}>决策理由</label><textarea id={inputId} value={reason} maxLength={16000} onChange={event => { setReason(event.target.value); setError(""); }} disabled={disabled || busy} aria-required="true" />
      {error && <div className="orch-review-error" role="alert">{error}</div>}
      <div className="orch-review-actions"><button type="button" className="orch-review-button primary" onClick={() => void decide("pass")} disabled={disabled || busy || !onDecide}>{busy ? "保存中…" : "通过"}</button><button type="button" className="orch-review-button" onClick={() => void decide("fail")} disabled={disabled || busy || !onDecide}>不通过</button></div>
      {!onDecide && <p className="orch-review-hint">请在当前运行中处理人工终裁。</p>}
    </div>}
    <header className="orch-review-head">
      <h2>{review.config.members.length} 方评审 · {review.currentRound > 0 ? `第 ${review.currentRound} 轮讨论 · ` : ""}{phases[review.phase]}</h2>
      <div className="orch-review-meta">规则：{reviewRuleLabels[review.config.rule]}　成员：{review.config.members.length}　调用上限：{review.config.members.length * (review.config.rounds + 1)} 次</div>
    </header>
    <div className="orch-review-members">{review.config.members.map((member, index) => <article className="orch-review-member-card" key={member.id}>
      <div className="orch-review-who" title={`成员 ${index + 1} · ${member.model}`}><span className={`orch-review-logo cli-${member.cli}`} aria-hidden="true">{member.cli.slice(0, 1).toUpperCase()}</span>{member.cli}</div>
      <div className="orch-review-role">角色：{member.role}</div>
    </article>)}</div>
    <div className="orch-review-thread" tabIndex={0} aria-label="评审消息，可滚动查看">
      {messages.length === 0 && <p className="orch-review-meta">正在等待独立评审结果，各成员本阶段互不可见。</p>}
      {messages.map(message => <article className="orch-review-message" key={message.requestId}>
        <span className={`orch-review-logo cli-${message.cli}`} aria-hidden="true">{message.cli.slice(0, 1).toUpperCase()}</span>
        <div className="orch-review-bubble"><div className="orch-review-message-head"><b>{message.cli}</b><span>{message.round === 0 ? "独立评审" : `第 ${message.round} 轮讨论`}</span>
          {message.opinion?.stance && <span className={`orch-review-stance ${message.opinion.stance}`}>{stanceLabels[message.opinion.stance]}</span>}
          <span className={`orch-review-message-verdict ${message.opinion?.verdict ?? "absent"}`}>{reviewVerdictLabels[message.opinion?.verdict ?? "absent"]}</span>
        </div><div>{messageText(message)}</div>
          {!!message.opinion?.issues.length && <div className="orch-review-issues">遗留问题：{message.opinion.issues.join("；")}</div>}
        </div>
      </article>)}
    </div>
    {conclusion && review.phase !== "waiting_human" && compactResult && <details className="orch-review-card orch-review-result">
      <summary>结构化结果 · {reviewVerdictLabels[conclusion.verdict]}</summary>
      <div className="orch-review-result-body">
        <p>综合理由：{conclusion.summary}</p>
        <p>遗留问题：{conclusion.issues.length ? conclusion.issues.join("；") : "无"}</p>
        <p>反对意见：{conclusion.dissent.length ? conclusion.dissent.join("；") : "无"}</p>
        {voteTags}
        <p className="orch-review-meta">{conclusion.verdict === "incomplete" ? "本次未形成完整结论，不放行下游。" : `该结论可驱动「${reviewVerdictLabels[conclusion.verdict]}」分支。`} 已有意见及投票保留供追溯。</p>
      </div>
    </details>}
    {conclusion && review.phase !== "waiting_human" && !compactResult && <div className={`orch-review-verdict ${conclusion.verdict}`}>
      <h3>结论：{reviewVerdictLabels[conclusion.verdict]}（{reviewRuleLabels[conclusion.rule]}）</h3>
      <div>综合理由：{conclusion.summary}</div>
      <div className="orch-review-detail">遗留问题：{conclusion.issues.length ? conclusion.issues.join("；") : "无"}</div>
      <div className="orch-review-detail">反对意见：{conclusion.dissent.length ? conclusion.dissent.join("；") : "无"}</div>
      {voteTags}
      <div className="orch-review-meta orch-review-detail">{conclusion.verdict === "incomplete" ? "本次未形成完整结论，不放行下游。" : `该结论可驱动「${reviewVerdictLabels[conclusion.verdict]}」分支。`}</div>
    </div>}
    {review.humanDecision && <div className="orch-review-card orch-review-decision"><h3>人工决定：{reviewVerdictLabels[review.humanDecision.verdict]}</h3><p>{review.humanDecision.decidedBy} · {new Date(review.humanDecision.decidedAt).toLocaleString()}</p><p>{review.humanDecision.reason}</p><div className="orch-review-meta">模型投票与人工决定分别保留，人工决定不等于项目验收。</div></div>}
  </section>;
}
