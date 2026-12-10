import { useEffect, useLayoutEffect, useRef, useState, type ReactNode } from "react";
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

function HistoryRecordViewport({ enabled, label, children }: { enabled: boolean; label: string; children: ReactNode }) {
  const viewport = useRef<HTMLDivElement>(null);
  useLayoutEffect(() => {
    const element = viewport.current;
    if (!element) return;
    if (!enabled) { element.removeAttribute("data-history-overflow"); return; }
    const measure = () => {
      if (!element.clientWidth || !element.clientHeight) return;
      let overflow = element.scrollHeight > element.clientHeight;
      if (overflow && element.hasAttribute("data-history-overflow")) {
        // 核对完整宽度，避免旧轨道造成的换行让已变短的正文继续占位。
        const probe = element.cloneNode(true) as HTMLDivElement;
        const bounds = element.getBoundingClientRect();
        probe.removeAttribute("data-history-overflow");
        probe.classList.remove("scrollbar-active");
        probe.setAttribute("aria-hidden", "true");
        probe.tabIndex = -1;
        Object.assign(probe.style, {
          position: "fixed", inset: "0 auto auto 0", width: `${bounds.width}px`, height: "auto", overflow: "visible",
          minWidth: "0", maxWidth: "none", maxHeight: "none", boxSizing: "border-box",
          visibility: "hidden", pointerEvents: "none", scrollbarGutter: "auto",
        });
        element.parentElement?.append(probe);
        try { overflow = probe.scrollHeight > element.clientHeight; }
        finally { probe.remove(); }
      }
      if (overflow !== element.hasAttribute("data-history-overflow")) element.toggleAttribute("data-history-overflow", overflow);
    };
    measure();
    const observer = new ResizeObserver(measure);
    observer.observe(element);
    for (const child of element.children) observer.observe(child);
    return () => observer.disconnect();
  }, [enabled, children]);
  return <div ref={viewport} className="task-reverse-run-events" tabIndex={0} aria-label={label}>{children}</div>;
}

export function ReverseDispatchRuns({ projectId, active, targetRun, onOpenOriginal, detailOnly = false }: { projectId: string; active: boolean; targetRun: { runId: string } | null; onOpenOriginal: (runId: string) => void; detailOnly?: boolean }) {
  const [runs, setRuns] = useState<ReverseRun[]>([]);
  const [selected, setSelected] = useState<string | null>(null);
  const [process, setProcess] = useState<AnalysisProcess | null>(null);
  const [listState, setListState] = useState<"loading" | "ready" | "failed">("loading");
  const [processState, setProcessState] = useState<"loading" | "ready" | "failed">("loading");
  const [reload, setReload] = useState(0);
  useEffect(() => { if (targetRun) setSelected(targetRun.runId); }, [targetRun]);

  useEffect(() => {
    if (!active || detailOnly) return;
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
  }, [active, detailOnly, projectId, reload]);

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
  const displayedRun = detail?.run ?? selectedRun;
  const refresh = () => setReload(value => value + 1);
  return <section className={detailOnly ? "task-legacy-detail" : "task-reverse-runs"} aria-label="历史分析记录">
    {detailOnly ? <header className="task-legacy-header"><h2>分析记录</h2><button className="btn sm" onClick={refresh}>刷新</button><p>历史记录仅显示已保存的原过程；未记录流程图和节点会话。</p></header> : <header className="task-reverse-runs-head"><h3>派发记录</h3><button className="btn sm" onClick={refresh}>刷新</button></header>}
    <div className={detailOnly ? "task-legacy-body" : "task-reverse-runs-body"}>
      {!detailOnly && <div className="task-reverse-runs-list" aria-label="逆向运行列表">
        {listState === "loading" && <p className="muted" role="status">读取运行记录…</p>}
        {listState === "failed" && <p role="alert">无法读取逆向运行记录。<button className="btn sm" onClick={refresh}>重试</button></p>}
        {listState === "ready" && !runs.length && !selected && <p className="muted">暂无运行</p>}
        {runs.map(run => <button className="btn task-reverse-run" aria-pressed={run.id === selected} key={run.id} onClick={() => setSelected(run.id)}>
          <strong>{run.id}</strong><span>{runState(run.state)} · {dateTime(run.startedAt)}</span>
        </button>)}
      </div>}
      {selected && <article className="task-reverse-run-detail" aria-label="AI 执行过程">
        <h3>AI 执行过程</h3>
        {displayedRun && <p className="muted">{runState(displayedRun.state)} · {dateTime(displayedRun.startedAt)}{displayedRun.endedAt != null && ` → ${dateTime(displayedRun.endedAt)}`}</p>}
        {(detail?.run.errorCode || selectedRun?.errorCode) && <p>{detail?.run.errorCode || selectedRun?.errorCode}</p>}
        {processState === "loading" && !detail && <p role="status">读取执行过程…</p>}
        {processState === "failed" && <p role="alert">无法读取此运行的执行过程。<button className="btn sm" onClick={refresh}>重试</button></p>}
        {detail && <>
          <HistoryRecordViewport enabled={detailOnly} label="事件与尝试">
            {detail.events.length ? <ol>{detail.events.map(event => <li key={event.sequence}>
              <time dateTime={new Date(event.createdAt).toISOString()}>{dateTime(event.createdAt)}</time> · {eventTypes[event.type] ?? event.type}
              {event.requestOrdinal > 0 && ` · 请求 ${event.requestOrdinal} / 尝试 ${event.attempt}`}
              {event.readBytes > 0 && ` · 读取 ${event.readBytes.toLocaleString()} 字节`}{event.errorCode && ` · ${event.errorCode}`}
            </li>)}</ol> : <p className="muted">暂无事件记录</p>}
            {detail.attempts.length ? <ul>{detail.attempts.map(attempt => <li key={`${attempt.requestOrdinal}:${attempt.attempt}:${attempt.phase}`}>
              请求 {attempt.requestOrdinal} / 尝试 {attempt.attempt} · {attemptPhases[attempt.phase]} · {remoteStates[attempt.remoteState] ?? "远端状态未知"}
              {` · ${dateTime(attempt.endedAtMs ?? attempt.startedAtMs)}`}
            </li>)}</ul> : <p className="muted">暂无请求回执</p>}
          </HistoryRecordViewport>
          <details className="task-reverse-run-plan">
            <summary>源码读取记录</summary>
            {detail.reads?.length ? <HistoryRecordViewport enabled={detailOnly} label="已记录的源码读取">
              <ol>{detail.reads.map(read => <li key={read.sequence}>
                {read.relativePath ?? (read.sourceRead ? "原路径未留存" : "源码清单")}
                {read.startLine != null && read.endLine != null && ` · 第 ${read.startLine}–${read.endLine} 行`}
                {` · 读取 ${read.returnedBytes.toLocaleString()} 字节 · ${read.sendState === "response" ? "已收到模型响应" : read.sendState === "possiblySent" ? "可能已发送" : "未发送"}`}
                {read.truncated && " · 已截断"}
              </li>)}</ol>
            </HistoryRecordViewport> : <p className="muted">暂无源码读取记录</p>}
          </details>
          <details className="task-reverse-run-plan">
            <summary>查看原计划</summary>
            <p>模型 {detail.plan.target.modelId} · {detail.plan.target.protocol}</p>
            <p>最多 {detail.plan.budget.maxRounds} 轮 · {detail.plan.budget.maxToolCalls} 次工具调用 · {detail.plan.budget.maxOutputTokens.toLocaleString()} 输出 Token</p>
            {detail.plan.scope ? <HistoryRecordViewport enabled={detailOnly} label="原计划允许和排除的源码路径">
              <ul>{detail.plan.scope.paths.map(path => <li key={path}>{path}</li>)}</ul>
              {detail.plan.scope.omissions.length > 0 && <ul>{detail.plan.scope.omissions.map(({ path, reason }) => <li key={`${path}:${reason}`}>排除 {path} · {reason}</li>)}</ul>}
            </HistoryRecordViewport> : <p className="muted">原计划的路径范围未留存</p>}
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
