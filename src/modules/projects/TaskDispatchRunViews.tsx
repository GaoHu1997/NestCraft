import { useEffect, useState } from "react";
import { reverseReviewApi } from "@/api/reverse-review";
import type { AnalysisProcess, RunView as ReverseRun } from "@/api/reverse-review-types";
import * as orchestrationApi from "@/modules/orchestration/api";
import { RunView } from "@/modules/orchestration/RunView";
import type { FlowSummary, RunSummary } from "@/modules/orchestration/types";
import { dateTime } from "@/modules/orchestration/types";

const statuses: Record<string, string> = {
  queued: "已受理", analyzing: "分析中", validating: "校验中", awaiting_review: "候选待审核",
  completed: "分析完成", partial: "仅部分范围完成", failed: "执行失败", cancelled: "已停止", unknown: "结果未知",
};
const attemptPhases: Record<string, string> = { prepared: "已准备", started: "已发起", finished: "已结束" };
const remoteStates: Record<string, string> = {
  notSent: "未发送", possiblySent: "可能已发送", responseStarted: "已开始响应", completed: "远端已结束", cancelledUnknown: "远端停止结果未知",
};
const eventTypes: Record<string, string> = {
  preflight: "预检", requesting: "发起请求", retrying: "等待重试", reading: "读取源码", validating: "校验候选",
  cancelled: "停止分析", failed: "执行失败", completed: "完成分析",
};
const runState = (state: string) => statuses[state] ?? "状态未知";
const activeReverseRun = (state: string) => ["queued", "analyzing", "validating"].includes(state);

export function ReverseDispatchRuns({ projectId, active, targetRun, onOpenOriginal }: { projectId: string; active: boolean; targetRun: { runId: string } | null; onOpenOriginal: (runId: string) => void }) {
  const [runs, setRuns] = useState<ReverseRun[]>([]);
  const [selected, setSelected] = useState<string | null>(null);
  const [process, setProcess] = useState<AnalysisProcess | null>(null);
  const [listState, setListState] = useState<"loading" | "ready" | "failed">("loading");
  const [processState, setProcessState] = useState<"loading" | "ready" | "failed">("loading");
  const [reload, setReload] = useState(0);
  useEffect(() => { if (targetRun) setSelected(targetRun.runId); }, [targetRun]);

  useEffect(() => {
    if (!active) return;
    let current = true;
    let timer: number | undefined;
    setListState("loading");
    const load = async () => {
      try {
        const next = await reverseReviewApi.runs(projectId);
        if (!current) return;
        if (next.some(run => run.projectId !== projectId)) throw new Error("逆向运行项目不匹配");
        setRuns(next);
        setSelected(prior => prior ?? next[0]?.id ?? null);
        setListState("ready");
      } catch {
        if (current) setListState("failed");
      } finally {
        if (current) timer = window.setTimeout(() => void load(), 3000);
      }
    };
    void load();
    return () => { current = false; window.clearTimeout(timer); };
  }, [active, projectId, reload]);

  const selectedRun = runs.find(run => run.id === selected);
  const selectedState = selectedRun?.state;
  useEffect(() => {
    if (!active || !selected) return;
    let current = true;
    let timer: number | undefined;
    setProcessState("loading");
    const load = async () => {
      try {
        const next = await reverseReviewApi.process(projectId, selected);
        if (!current) return;
        if (next.run.projectId !== projectId || next.run.id !== selected) throw new Error("逆向过程身份不匹配");
        setProcess(next);
        setProcessState("ready");
        if (activeReverseRun(next.run.state)) timer = window.setTimeout(() => void load(), 2000);
      } catch {
        if (current) setProcessState("failed");
      }
    };
    void load();
    return () => { current = false; window.clearTimeout(timer); };
  }, [active, projectId, reload, selected, selectedState]);

  const detail = process?.run.id === selected && process.run.projectId === projectId ? process : null;
  const refresh = () => setReload(value => value + 1);
  return <section className="task-reverse-runs" aria-label="源码逆向派发记录">
    <header className="task-reverse-runs-head"><h3>派发记录</h3><button className="btn sm" onClick={refresh}>刷新</button></header>
    <div className="task-reverse-runs-body">
      <div className="task-reverse-runs-list" aria-label="逆向运行列表">
        {listState === "loading" && <p className="muted" role="status">读取运行记录…</p>}
        {listState === "failed" && <p role="alert">无法读取逆向运行记录。<button className="btn sm" onClick={refresh}>重试</button></p>}
        {listState === "ready" && !runs.length && !selected && <p className="muted">暂无运行</p>}
        {runs.map(run => <button className="btn task-reverse-run" aria-pressed={run.id === selected} key={run.id} onClick={() => setSelected(run.id)}>
          <strong>{run.id}</strong><span>{runState(run.state)} · {dateTime(run.startedAt)}</span>
        </button>)}
      </div>
      {selected && <article className="task-reverse-run-detail" aria-label="AI 执行过程">
        <h3>AI 执行过程</h3>
        {selectedRun && <p className="muted">{runState(detail?.run.state ?? selectedRun.state)} · {dateTime(selectedRun.startedAt)}{selectedRun.endedAt != null && ` → ${dateTime(selectedRun.endedAt)}`}</p>}
        {(detail?.run.errorCode || selectedRun?.errorCode) && <p>{detail?.run.errorCode || selectedRun?.errorCode}</p>}
        {processState === "loading" && !detail && <p role="status">读取执行过程…</p>}
        {processState === "failed" && <p role="alert">无法读取此运行的执行过程。<button className="btn sm" onClick={refresh}>重试</button></p>}
        {detail && <>
          <div className="task-reverse-run-events" tabIndex={0} aria-label="事件与尝试">
            {detail.events.length ? <ol>{detail.events.map(event => <li key={event.sequence}>
              <time dateTime={new Date(event.createdAt).toISOString()}>{dateTime(event.createdAt)}</time> · {eventTypes[event.type] ?? event.type}
              {event.requestOrdinal > 0 && ` · 请求 ${event.requestOrdinal} / 尝试 ${event.attempt}`}
              {event.readBytes > 0 && ` · 读取 ${event.readBytes.toLocaleString()} 字节`}{event.errorCode && ` · ${event.errorCode}`}
            </li>)}</ol> : <p className="muted">暂无事件记录</p>}
            {detail.attempts.length ? <ul>{detail.attempts.map(attempt => <li key={`${attempt.requestOrdinal}:${attempt.attempt}:${attempt.phase}`}>
              请求 {attempt.requestOrdinal} / 尝试 {attempt.attempt} · {attemptPhases[attempt.phase]} · {remoteStates[attempt.remoteState] ?? "远端状态未知"}
              {` · ${dateTime(attempt.endedAtMs ?? attempt.startedAtMs)}`}
            </li>)}</ul> : <p className="muted">暂无请求回执</p>}
          </div>
          <details className="task-reverse-run-plan">
            <summary>源码读取记录</summary>
            {detail.reads?.length ? <div className="task-reverse-run-events" tabIndex={0} aria-label="已记录的源码读取">
              <ol>{detail.reads.map(read => <li key={read.sequence}>
                {read.relativePath ?? (read.sourceRead ? "原路径未留存" : "源码清单")}
                {read.startLine != null && read.endLine != null && ` · 第 ${read.startLine}–${read.endLine} 行`}
                {` · 读取 ${read.returnedBytes.toLocaleString()} 字节 · ${read.sendState === "response" ? "已收到模型响应" : read.sendState === "possiblySent" ? "可能已发送" : "未发送"}`}
                {read.truncated && " · 已截断"}
              </li>)}</ol>
            </div> : <p className="muted">暂无源码读取记录</p>}
          </details>
          <details className="task-reverse-run-plan">
            <summary>查看原计划</summary>
            <p>模型 {detail.plan.target.modelId} · {detail.plan.target.protocol}</p>
            <p>最多 {detail.plan.budget.maxRounds} 轮 · {detail.plan.budget.maxToolCalls} 次工具调用 · {detail.plan.budget.maxOutputTokens.toLocaleString()} 输出 Token</p>
            {detail.plan.scope ? <div className="task-reverse-run-events" tabIndex={0} aria-label="原计划允许和排除的源码路径">
              <ul>{detail.plan.scope.paths.map(path => <li key={path}>{path}</li>)}</ul>
              {detail.plan.scope.omissions.length > 0 && <ul>{detail.plan.scope.omissions.map(({ path, reason }) => <li key={`${path}:${reason}`}>排除 {path} · {reason}</li>)}</ul>}
            </div> : <p className="muted">原计划的路径范围未留存</p>}
          </details>
          {detail.run.draftId && detail.run.resultRevision !== null && <button className="btn sm" onClick={() => onOpenOriginal(detail.run.id)}>查看关联候选</button>}
        </>}
      </article>}
    </div>
  </section>;
}

export function FlowDispatchRuns({ projectId, active, onOpenOriginal }: { projectId: string; active: boolean; onOpenOriginal: (run: RunSummary) => void }) {
  const [flows, setFlows] = useState<FlowSummary[]>([]);
  useEffect(() => {
    if (!active) return;
    let current = true;
    void orchestrationApi.flowList(projectId, "code").then(items => {
      if (current) setFlows(items.filter(item => item.projectId === projectId));
    }).catch(() => { if (current) setFlows([]); });
    return () => { current = false; };
  }, [active, projectId]);
  return <div className="orch-panel task-flow-runs">
    <RunView projectId={projectId} flows={flows} initialFlowId={null} initialRunId={null} authorized={false} active={active} readOnly onOpenOriginal={onOpenOriginal} />
  </div>;
}
