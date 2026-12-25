import { useCallback, useEffect, useId, useLayoutEffect, useRef, useState } from "react";
import { listen } from "@tauri-apps/api/event";
import { useToast } from "@/components/ui";
import { FlowCanvas, type FlowCanvasHandle, type FlowViewport } from "./FlowCanvas";
import { NodeSession, useNodeMessages } from "./NodeSession";
import { NodeToolApprovalPanel, pendingApprovalsForRunNode, useNodeToolApprovals } from "./NodeToolApprovals";
import { RunNodePopover, RunStatusBadge } from "./RunNodePopover";
import { ReverseReviewHost } from "./ReverseReviewHost";
import * as api from "./api";
import type { FlowSummary, NodeRun, RunDetail, RunSummary } from "./types";
import { dateTime, isActive, statusLabels, triggerLabels } from "./types";
import "./cr143-run.css";

interface SessionLocation {
  owner: string; projectId: string; flowId: string; runId: string; nodeId: string; nodeRunId: string;
  viewport: FlowViewport | null;
}

function sessionLocation(value: unknown): SessionLocation | null {
  if (!value || typeof value !== "object") return null;
  const item = (value as Record<string, unknown>).cr143NodeSession;
  if (!item || typeof item !== "object") return null;
  const location = item as Record<string, unknown>;
  return ["owner", "projectId", "flowId", "runId", "nodeId", "nodeRunId"].every(key => typeof location[key] === "string") ? item as SessionLocation : null;
}

export function RunView({ projectId, flows, initialFlowId, initialRunId, authorized, active = true, readOnly = false, onOpenOriginal, onSessionChange, onRunChange, onRerun }: {
  projectId: string; flows: FlowSummary[]; initialFlowId: string | null; initialRunId: string | null;
  authorized: boolean; active?: boolean; readOnly?: boolean; onOpenOriginal?: (run: RunSummary) => void;
  onSessionChange?: (open: boolean) => void; onRunChange?: (run: RunDetail | null) => void;
  onRerun?: (original: RunDetail, isCurrent: () => boolean) => Promise<RunDetail | null>;
}) {
  const toast = useToast(), owner = useId();
  const [flowId, setFlowId] = useState(initialFlowId ?? "");
  const [runs, setRuns] = useState<RunSummary[]>([]), [runId, setRunId] = useState(initialRunId), [run, setRun] = useState<RunDetail | null>(null);
  const [selected, setSelected] = useState<string | null>(null), [attemptId, setAttemptId] = useState<string | null>(null), [popoverOpen, setPopoverOpen] = useState(false);
  const [session, setSession] = useState<SessionLocation | null>(null);
  const [error, setError] = useState(""), [loading, setLoading] = useState(true), [busy, setBusy] = useState(false);
  const [detailError, setDetailError] = useState(""), [detailReload, setDetailReload] = useState(0);
  const [zoom, setZoom] = useState(100);
  const [reverseReviewOpen, setReverseReviewOpen] = useState(false);
  const canvas = useRef<FlowCanvasHandle>(null), root = useRef<HTMLDivElement>(null);
  const reverseReviewButton = useRef<HTMLButtonElement>(null), reverseReviewCloseButton = useRef<HTMLButtonElement>(null);
  const reverseReviewDialog = useRef<HTMLDialogElement>(null);
  const request = useRef(0), detailRequest = useRef(0), busyRef = useRef(false);
  const operationEpoch = useRef(0);
  const sessionRef = useRef<SessionLocation | null>(null), pendingRestore = useRef<SessionLocation | null>(null);
  const callbacks = useRef({ onSessionChange, onRunChange });
  callbacks.current = { onSessionChange, onRunChange };
  const currentRun = run?.id === runId && run.projectId === projectId && (!flowId || run.flowId === flowId) ? run : null;
  const nodeToolApprovals = useNodeToolApprovals(projectId, currentRun?.id ?? null, currentRun?.nodes ?? [], currentRun?.status ?? null, active, readOnly);
  const reverseV5 = currentRun?.definition.direction === "reverse" && currentRun.definition.nodes.some(node =>
    node.type === "start" && node.config.templateRef === "reverse" && node.config.templateVersion === 5 &&
    (node.config.reverseMode === "source-only" || node.config.reverseMode === "augment-existing"));
  const snapshot = currentRun?.definition.nodes.find(node => node.id === selected) ?? null;
  const attempts = currentRun ? [...new Map([...currentRun.history, ...currentRun.nodes].filter(node => node.nodeId === selected).map(node => [node.id, node])).values()].sort((left, right) => right.attempt - left.attempt) : [];
  const selectedAttempt = attempts.find(node => node.id === attemptId) ?? attempts[0] ?? null;
  const target = selected ? root.current?.querySelector<HTMLElement>(`[data-node-id="${CSS.escape(selected)}"]`) ?? null : null;
  const messages = useNodeMessages(projectId, currentRun?.id ?? null, selectedAttempt, active && (popoverOpen || !!session));
  const sessionVisible = !!session && session.runId === currentRun?.id && session.nodeRunId === selectedAttempt?.id;
  const runReason = currentRun?.status === "cancelled" && currentRun.reason === "正在停止运行中的进程" ? null : currentRun?.reason;

  useLayoutEffect(() => {
    operationEpoch.current++; busyRef.current = false; setBusy(false);
    return () => { operationEpoch.current++; busyRef.current = false; };
  }, [projectId, initialFlowId, initialRunId, active]);

  useEffect(() => {
    setFlowId(initialFlowId ?? ""); setRunId(initialRunId); setRun(null);
    setSelected(null); setAttemptId(null); setPopoverOpen(false); setSession(null); sessionRef.current = null; setReverseReviewOpen(false);
  }, [projectId, initialFlowId, initialRunId]);
  useEffect(() => {
    const dialog = reverseReviewDialog.current;
    if (!dialog) return;
    if (reverseReviewOpen && !dialog.open) dialog.showModal();
    if (!reverseReviewOpen && dialog.open) dialog.close();
  }, [reverseReviewOpen]);
  useEffect(() => {
    if (!reverseReviewOpen) return;
    const frame = window.requestAnimationFrame(() => reverseReviewCloseButton.current?.focus({ preventScroll: true }));
    return () => { window.cancelAnimationFrame(frame); };
  }, [reverseReviewOpen]);

  const refresh = useCallback(async (quiet = false) => {
    const sequence = ++request.current;
    if (!quiet) setLoading(true);
    try {
      const list = await api.runList(projectId, flowId || undefined);
      if (sequence !== request.current) return;
      if (list.some(item => item.projectId !== projectId || flowId && item.flowId !== flowId)) throw new Error("运行记录不属于当前项目或流程。");
      setRuns(list); setError("");
      setRunId(previous => previous ?? list[0]?.id ?? null);
    } catch (cause) {
      if (sequence === request.current) setError(String(cause));
    } finally {
      if (sequence === request.current) setLoading(false);
    }
  }, [projectId, flowId]);

  useEffect(() => {
    if (!active) return;
    let live = true;
    let timer: number | undefined;
    const load = async (quiet = false) => {
      await refresh(quiet);
      if (live) timer = window.setTimeout(() => void load(true), 4000);
    };
    void load();
    return () => { live = false; request.current++; window.clearTimeout(timer); };
  }, [active, refresh]);

  const shouldPollDetail = !currentRun || isActive(currentRun.status) || Boolean(detailError);

  useEffect(() => {
    if (!runId || !active) { setRun(null); setDetailError(""); return; }
    let live = true;
    const load = async () => {
      const sequence = ++detailRequest.current;
      try {
        const value = await api.runGet(projectId, runId);
        if (!live || sequence !== detailRequest.current) return;
        if (value.id !== runId || value.projectId !== projectId || flowId && value.flowId !== flowId) throw new Error("运行详情不属于当前项目或流程。");
        setRun(value); setDetailError("");
      } catch (cause) {
        if (live && sequence === detailRequest.current) setDetailError(String(cause));
      }
    };
    setDetailError(""); void load();
    return () => { live = false; detailRequest.current++; };
  }, [projectId, flowId, runId, active, detailReload]);

  useEffect(() => {
    if (!active || !runId || !shouldPollDetail) return;
    let live = true;
    const timer = window.setInterval(() => {
      const sequence = ++detailRequest.current;
      void api.runGet(projectId, runId).then(value => {
        if (!live || sequence !== detailRequest.current) return;
        if (value.id !== runId || value.projectId !== projectId || flowId && value.flowId !== flowId) return;
        setRun(value); setDetailError("");
      }).catch(cause => {
        if (live && sequence === detailRequest.current) setDetailError(String(cause));
      });
    }, 4000);
    return () => { live = false; window.clearInterval(timer); };
  }, [active, projectId, flowId, runId, shouldPollDetail]);

  useEffect(() => {
    if (!active) return;
    let closed = false, unlisten: (() => void) | undefined;
    try {
      void Promise.resolve(listen<{ projectId?: string; runId?: string }>("orchestration-changed", event => {
        if (closed) return;
        const payload = event?.payload;
        if (payload?.projectId && payload.projectId !== projectId) return;
        void refresh(true);
        if (runId && (!payload?.runId || payload.runId === runId)) {
          const sequence = ++detailRequest.current;
          void api.runGet(projectId, runId).then(value => {
            if (closed || sequence !== detailRequest.current) return;
            if (value.id !== runId || value.projectId !== projectId || flowId && value.flowId !== flowId) return;
            setRun(value); setDetailError("");
          }).catch(() => undefined);
        }
      })).then(stop => { if (closed) stop(); else unlisten = stop; }).catch(() => undefined);
    } catch {
      // 非 Tauri 浏览器预览环境下回退至兜底轮询，不抛异常
    }
    return () => { closed = true; unlisten?.(); };
  }, [active, projectId, flowId, runId, refresh]);

  const sessionOpen = !!session;
  useLayoutEffect(() => { callbacks.current.onSessionChange?.(sessionOpen); }, [sessionOpen]);
  useEffect(() => { callbacks.current.onRunChange?.(currentRun); }, [currentRun]);
  useEffect(() => () => {
    callbacks.current.onSessionChange?.(false);
    callbacks.current.onRunChange?.(null);
    if (sessionLocation(window.history.state)?.owner === owner) {
      const next = { ...window.history.state }; delete next.cr143NodeSession;
      window.history.replaceState(next, "");
    }
  }, [owner]);

  useEffect(() => {
    const navigate = (event: PopStateEvent) => {
      const location = sessionLocation(event.state);
      if (location?.owner === owner && location.projectId === projectId) {
        sessionRef.current = location; setFlowId(location.flowId); setRunId(location.runId);
        setSelected(location.nodeId); setAttemptId(location.nodeRunId); setPopoverOpen(true); setSession(location);
      } else if (sessionRef.current) {
        const previous = sessionRef.current; sessionRef.current = null;
        pendingRestore.current = previous; setFlowId(previous.flowId); setRunId(previous.runId);
        setSelected(previous.nodeId); setAttemptId(previous.nodeRunId); setPopoverOpen(true); setSession(null);
      }
    };
    window.addEventListener("popstate", navigate);
    return () => window.removeEventListener("popstate", navigate);
  }, [owner, projectId]);

  useEffect(() => {
    if (session || !pendingRestore.current || !currentRun || pendingRestore.current.runId !== currentRun.id) return;
    const location = pendingRestore.current;
    const frame = window.requestAnimationFrame(() => {
      if (location.viewport) { canvas.current?.restoreViewport(location.viewport); setZoom(Math.round(location.viewport.scale * 100)); }
      pendingRestore.current = null;
      root.current?.querySelector<HTMLElement>(".cr143-run-popover [aria-label='关闭节点信息']")?.focus({ preventScroll: true });
    });
    return () => window.cancelAnimationFrame(frame);
  }, [session, currentRun?.id]);

  const closePopover = useCallback(() => {
    setPopoverOpen(false);
    if (selected) root.current?.querySelector<HTMLElement>(`[data-node-id="${CSS.escape(selected)}"]`)?.focus({ preventScroll: true });
  }, [selected]);
  const selectNode = (id: string | null) => {
    const exists = currentRun?.definition.nodes.some(node => node.id === id);
    setSelected(exists ? id : null); setAttemptId(null); setPopoverOpen(!!exists);
  };
  const selectRun = (id: string | null) => {
    operationEpoch.current++; busyRef.current = false; setBusy(false);
    setRunId(id); setSelected(null); setAttemptId(null); setPopoverOpen(false); setSession(null); sessionRef.current = null; setZoom(100); setReverseReviewOpen(false);
  };
  const closeReverseReview = () => {
    setReverseReviewOpen(false);
    window.requestAnimationFrame(() => reverseReviewButton.current?.focus({ preventScroll: true }));
  };
  const openSession = () => {
    if (!currentRun || !selectedAttempt || !selected) return;
    const location: SessionLocation = { owner, projectId, flowId, runId: currentRun.id, nodeId: selected, nodeRunId: selectedAttempt.id, viewport: canvas.current?.getViewport() ?? null };
    sessionRef.current = location;
    window.history.pushState({ ...window.history.state, cr143NodeSession: location }, "");
    setAttemptId(selectedAttempt.id); setSession(location);
  };
  const openApprovalSession = (node: NodeRun) => {
    if (!currentRun) return;
    const snapshotNode = currentRun.definition.nodes.find(item => item.id === node.nodeId);
    if (!snapshotNode) return;
    const location: SessionLocation = { owner, projectId, flowId, runId: currentRun.id, nodeId: node.nodeId, nodeRunId: node.id, viewport: canvas.current?.getViewport() ?? null };
    sessionRef.current = location;
    window.history.pushState({ ...window.history.state, cr143NodeSession: location }, "");
    setSelected(node.nodeId); setAttemptId(node.id); setPopoverOpen(false); setSession(location);
  };
  const closeSession = () => {
    if (sessionLocation(window.history.state)?.owner === owner) window.history.back();
    else { pendingRestore.current = sessionRef.current; sessionRef.current = null; setSession(null); }
  };
  const operate = async (call: (isCurrent: () => boolean) => Promise<RunDetail | null>) => {
    if (busyRef.current || readOnly) throw new Error("当前操作暂不可用。");
    const epoch = operationEpoch.current, isCurrent = () => operationEpoch.current === epoch;
    busyRef.current = true; setBusy(true); setError("");
    try {
      const next = await call(isCurrent);
      if (!isCurrent() || !next) return;
      if (next.projectId !== projectId || flowId && next.flowId !== flowId) throw new Error("操作结果不属于当前项目或流程。");
      detailRequest.current++;
      setRunId(next.id); setRun(next); void refresh(true);
    } catch (cause) { if (isCurrent()) { setError(String(cause)); toast(String(cause), "err"); throw cause; } }
    finally { if (isCurrent()) { busyRef.current = false; setBusy(false); } }
  };
  const changeZoom = (action: "in" | "out" | "fit") => {
    canvas.current?.zoom(action);
    window.requestAnimationFrame(() => setZoom(Math.round((canvas.current?.getViewport().scale ?? 1) * 100)));
  };
  const graphLabels = [["pending", "待执行"], ["running", "运行中"], ["succeeded", "成功"], ["failed", "失败"], ["skipped", "跳过"], ["cancelled", "取消"], ["rework", "返工"]];
  return <div className="cr143-run-root" ref={root} data-testid="orchestration-runs" data-ui-version="UI-CR143-v1">
    <div className="cr143-run-graph-view" hidden={sessionOpen}>
      {!onRunChange && currentRun && <header className="cr143-run-context">
        <div><strong>{currentRun.name}</strong><small>{triggerLabels[currentRun.trigger] ?? currentRun.trigger} · {dateTime(currentRun.startedAt)} · v{currentRun.versionNo}</small></div><RunStatusBadge status={currentRun.status} /><span className="orch-spacer" />
        {readOnly ? onOpenOriginal && <button type="button" className="orch-btn" onClick={() => onOpenOriginal(currentRun)}>查看原运行</button> : isActive(currentRun.status) && currentRun.status !== "stopping" && <button type="button" className="orch-btn" disabled={busy} onClick={() => void operate(() => api.runCancel(projectId, currentRun.id)).catch(() => undefined)}>停止</button>}
      </header>}
      {error && <div className="cr143-run-alert error" role="alert">运行记录读取或操作失败：{error}<button type="button" className="orch-btn" onClick={() => void refresh()}>重试</button></div>}
      {detailError && <div className="cr143-run-alert error" role="alert">无法读取运行详情：{detailError}<button type="button" className="orch-btn" onClick={() => setDetailReload(value => value + 1)}>重试</button></div>}
      {currentRun?.status === "failed" && <div className="cr143-run-alert error" role="alert"><span>节点执行失败，下游已停止。点击红色节点查看原因。</span>{!readOnly && <div className="cr143-run-alert-actions"><button type="button" className="orch-btn primary" disabled={!authorized || busy} onClick={() => { void operate(() => api.runContinue(projectId, currentRun.id)).catch(() => undefined); }}>从失败节点续跑</button><button type="button" className="orch-btn" disabled={!authorized || busy || !onRerun} onClick={() => { if (onRerun) void operate(isCurrent => onRerun(currentRun, isCurrent)).catch(() => undefined); }}>重新运行</button></div>}</div>}
      {runReason && <div className={`cr143-run-alert${currentRun?.status === "failed" ? " error" : ""}`}>{runReason}</div>}
      {currentRun && currentRun.nodes.filter(node => node.status === "running" && node.executionAttemptId).flatMap(node => {
        const approvals = pendingApprovalsForRunNode(nodeToolApprovals.approvals, node, Date.now());
        return approvals.length ? [<NodeToolApprovalPanel key={`${node.id}:${node.attempt}`} projectId={projectId} runId={currentRun.id} taskName={currentRun.name} node={node} state={{ ...nodeToolApprovals, approvals }} active={active} readOnly={readOnly} onViewSession={() => openApprovalSession(node)} />] : [];
      })}
      {!!(currentRun || runs.length) && <div className="cr143-run-toolbar">
        <div className="cr143-run-legend" aria-label="运行状态说明">{graphLabels.map(([value, title]) => <span key={value}><i className={`cr143-run-dot ${value}`} />{title}</span>)}</div>
        <div className="cr143-run-tools">
          {!initialFlowId && <select aria-label="按流程筛选运行" value={flowId} onChange={event => { setFlowId(event.target.value); selectRun(null); }}><option value="">全部任务</option>{flows.map(flow => <option key={flow.id} value={flow.id}>{flow.name}</option>)}</select>}
          <select aria-label="选择运行记录" value={runId ?? ""} disabled={loading && !runs.length} onChange={event => selectRun(event.target.value || null)}>
            {!runs.length && <option value="">{loading ? "读取运行记录…" : "暂无运行记录"}</option>}
            {!!runId && !runs.some(item => item.id === runId) && <option value={runId}>当前运行</option>}
            {runs.map((item, index) => <option value={item.id} key={item.id}>{initialFlowId ? `运行 ${runs.length - index}` : item.name} · {statusLabels[item.status] ?? item.status}</option>)}
          </select>
          <button type="button" className="orch-btn" aria-label="缩小画布" disabled={!currentRun} onClick={() => changeZoom("out")}>−</button><span className="cr143-zoom-label">{zoom}%</span><button type="button" className="orch-btn" aria-label="放大画布" disabled={!currentRun} onClick={() => changeZoom("in")}>＋</button><button type="button" className="orch-btn" disabled={!currentRun} onClick={() => changeZoom("fit")}>适应</button>
          {reverseV5 && <button ref={reverseReviewButton} type="button" className="orch-btn cr151-review-open" aria-pressed={reverseReviewOpen} onClick={() => setReverseReviewOpen(true)}>逆向结果审核</button>}
        </div>
      </div>}
      {currentRun ? <div className="cr143-run-graph" aria-label="运行流程图"><FlowCanvas key={currentRun.id} ref={canvas} definition={currentRun.definition} selected={selected} onSelect={selectNode} onChange={() => undefined} runs={currentRun.nodes} readonly /></div> : !detailError && <div className="cr143-run-empty" role={loading || runId ? "status" : undefined}><h2>{runId ? "正在读取运行详情…" : loading ? "正在读取运行记录…" : "还没有运行记录"}</h2>{!loading && !runId && !error && <p>配置好流程后点击「运行」，或等待已启用的定时任务触发。</p>}</div>}
      {currentRun && <footer className="cr143-run-footer"><span>点击节点查看配置和会话</span><span>本次运行使用 v{currentRun.versionNo}</span></footer>}
      {popoverOpen && !session && snapshot && currentRun && <RunNodePopover key={`${currentRun.id}:${snapshot.id}`} run={currentRun} node={selectedAttempt} snapshot={snapshot} attempts={attempts} anchor={target} messages={messages} disabled={!authorized} readOnly={readOnly} busy={busy} onClose={closePopover} onAttempt={setAttemptId} onSession={openSession}
        onRetry={mode => { if (selectedAttempt) void operate(() => api.runRetry(projectId, currentRun.id, selectedAttempt.nodeId, mode)).catch(() => undefined); }}
        onReview={(verdict, reason) => selectedAttempt ? operate(() => api.reviewDecide(projectId, currentRun.id, selectedAttempt.id, verdict, reason)) : Promise.reject(new Error("节点尝试不存在。"))}
        onEndDecide={(status, reason) => selectedAttempt ? operate(() => api.endDecide(projectId, currentRun.id, selectedAttempt.id, status, reason)) : Promise.reject(new Error("节点尝试不存在。"))} />}
    </div>
    {currentRun && reverseV5 && <dialog ref={reverseReviewDialog} className="cr151-review-dialog" aria-label="逆向候选审核" onCancel={event => { event.preventDefault(); closeReverseReview(); }}>
      <header className="cr151-review-toolbar"><div><strong>逆向结果</strong><small>{currentRun.name} · reverse@5 · {currentRun.id}</small></div><RunStatusBadge status={currentRun.status} /><button ref={reverseReviewCloseButton} type="button" className="orch-btn cr151-review-close" aria-label="关闭逆向审核" onClick={closeReverseReview}>×</button></header>
      <div className="cr151-review-host"><ReverseReviewHost key={`${projectId}:${currentRun.id}`} projectId={projectId} runId={currentRun.id} visible={reverseReviewOpen} readOnly={readOnly} /></div>
    </dialog>}
    {session && (sessionVisible && selectedAttempt && currentRun ?
      <NodeSession projectId={projectId} runId={currentRun.id} taskName={currentRun.name} node={selectedAttempt} messages={messages.messages} error={messages.error} approvals={nodeToolApprovals} active={active} readOnly={readOnly} onRetry={messages.reload} onBack={closeSession} /> :
      <section className="cr143-session-page"><header className="cr143-session-head"><button type="button" className="orch-btn" onClick={closeSession}>← 返回编排</button></header><div className="cr143-run-empty" role="status">{detailError || (currentRun ? "该尝试的会话记录无法找到。" : "正在读取节点会话…")}</div></section>)}
  </div>;
}
