import { useEffect, useRef, useState } from "react";
import type { NodeRun, RunDetail } from "./types";
import { assessmentReport } from "./api";
import { assessmentLocation, assessmentReceipt, assessmentRecord, assessmentScore } from "./assessmentReport";

export function AssessmentReport({ run, node }: { run: RunDetail; node: NodeRun }) {
  const [current, setCurrent] = useState(node), [busy, setBusy] = useState(false), [error, setError] = useState("");
  const sequence = useRef(0);
  useEffect(() => { sequence.current++; setCurrent(node); setError(""); setBusy(false); return () => { sequence.current++; }; }, [node.id, node.output, node.artifact]);
  const receipt = assessmentReceipt(run, current), location = assessmentLocation(run, current), score = assessmentScore(run, current);
  if (!receipt) return <pre className="cr143-recorded-output">{current.output}</pre>;
  const perform = async (save: boolean) => {
    if (busy) return;
    setBusy(true); setError("");
    const request = ++sequence.current;
    try {
      const value = await assessmentReport(run.projectId, run.id, current.id, save);
      if (sequence.current !== request) return;
      setCurrent(value);
      if (!save && assessmentLocation(run, value)) {
        const url = URL.createObjectURL(new Blob([value.output ?? ""], { type: "text/markdown;charset=utf-8" }));
        const anchor = document.createElement("a"); anchor.href = url; anchor.download = "业务流程重大问题评估报告-v" + value.attempt + ".md"; anchor.click();
        setTimeout(() => URL.revokeObjectURL(url), 1000);
      }
    } catch (cause) { if (sequence.current === request) setError(String(cause)); }
    finally { if (sequence.current === request) setBusy(false); }
  };
  const dimensions = assessmentRecord(score?.dimensions);
  return <section className="orch230-report" aria-label="业务流程评估报告">
    <dl className="cr143-run-info"><dt>报告版本</dt><dd>v{String(receipt.reportVersion)} · {receipt.coverage === "complete" ? "完整覆盖（仍待业务验收）" : receipt.coverage === "unavailable" ? "未能开展有效分析" : "部分覆盖"}</dd><dt>文件状态</dt><dd>{location ? "已生成并回读" : "文件未生成 · 正文已保留"}</dd><dt>实际位置</dt><dd className="cr143-output-path">{location ? "应用运行受管产物 → " + location : "未生成，无有效文件位置"}</dd><dt>报告评分</dt><dd>{score?.status === "scored" ? String(score.total) + " / 100（不影响交付）" : (score?.reason ? "未评分：" + String(score.reason) : "未评分／等待评分；报告可先阅读")}</dd></dl>
    {score?.status === "scored" && <><p>业务方向 {String(dimensions.business)}/30 · 影响根因 {String(dimensions.impact)}/25 · 证据披露 {String(dimensions.evidence)}/20 · 建议验收 {String(dimensions.actionability)}/15 · 结构覆盖 {String(dimensions.structure)}/10</p><p>{String(score.summary ?? "")}</p>{Array.isArray(score.suggestions) && <ul>{score.suggestions.map((suggestion, index) => <li key={index}>{String(suggestion)}</li>)}</ul>}</>}
    {!location && <p role="status">{String(receipt.error ?? "文件保存尚未完成，正文仍可读。")}</p>}
    <div className="cr143-popover-actions">{location && <button type="button" className="orch-btn" disabled={busy} onClick={() => void perform(false)}>下载报告</button>}{(!location || error) && <button type="button" className="orch-btn" disabled={busy} onClick={() => void perform(true)}>{busy ? "正在保存…" : "重试保存报告"}</button>}</div>
    {error && <p role="alert" className="orch-error">{error}；归档正文保留，保存重试不重新分析。</p>}
    <pre className="cr143-recorded-output" aria-label="完整业务流程报告正文">{current.output}</pre>
  </section>;
}
