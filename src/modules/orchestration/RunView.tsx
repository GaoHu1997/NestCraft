import { useCallback, useEffect, useId, useLayoutEffect, useMemo, useRef, useState } from "react";
import { listen } from "@tauri-apps/api/event";
import { useToast } from "@/components/ui";
import { FlowCanvas, type FlowCanvasHandle, type FlowViewport } from "./FlowCanvas";
import { NodeSession, useNodeMessages } from "./NodeSession";
import { NodeToolApprovalPanel, pendingApprovalsForRunNode, useNodeToolApprovals } from "./NodeToolApprovals";
import { RunNodePopover, RunStatusBadge } from "./RunNodePopover";
import { RunRetryDialog, type RetryTargetRow } from "./RunRetryDialog";
import { CollaborationRunPanel } from "./CollaborationRunPanel";
import { ReverseReviewHost } from "./ReverseReviewHost";
import * as api from "./api";
import type { FlowSummary, NodeExecutorOverride, NodeRun, OrchestrationExecutor, RunDetail, RunSummary } from "./types";
import { dateTime, duration, isActive, statusLabels, triggerLabels, usesExecutionCli } from "./types";
import "./cr143-run.css";

/* CR-227：节点输出正文、产物与评审会话按节点尝试按需读取的状态。 */
type NodeDetail = { status: "loading" | "error" | "ready"; node?: NodeRun; error?: string };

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

export function RunView({ projectId, flows, initialFlowId, initialRunId, initialRun = null, initialRunNonce = 0, authorized, active = true, readOnly = false, executors = [], onOpenOriginal, onSessionChange, onRunChange, onRerun }: {
  projectId: string; flows: FlowSummary[]; initialFlowId: string | null; initialRunId: string | null;
  /* CR-227：启动/重试等操作返回的轻量运行详情，直接作为首屏数据渲染，不再等待重新拉取。 */
  initialRun?: RunDetail | null; initialRunNonce?: number;
  authorized: boolean; active?: boolean; readOnly?: boolean; executors?: OrchestrationExecutor[]; onOpenOriginal?: (run: RunSummary) => void;
  onSessionChange?: (open: boolean) => void; onRunChange?: (run: RunDetail | null) => void;
  onRerun?: (original: RunDetail, isCurrent: () => boolean) => Promise<RunDetail | null>;
}) {
  const toast = useToast(), owner = useId();
  const [flowId, setFlowId] = useState(initialFlowId ?? "");
  const [runs, setRuns] = useState<RunSummary[]>([]), [runId, setRunId] = useState(initialRunId), [run, setRun] = useState<RunDetail | null>(null);
  /* CR-227：节点输出正文、产物与评审会话按节点尝试按需读取；缓存按 nodeRunId 复用。 */
  const [nodeDetails, setNodeDetails] = useState<Record<string, NodeDetail>>({});
  const nodeDetailsRef = useRef(nodeDetails); nodeDetailsRef.current = nodeDetails;
  const nodeSeq = useRef<Record<string, number>>({});
  const staleRetries = useRef<Record<string, string>>({});
  const latestRunRef = useRef(run); latestRunRef.current = run;
  const [nodeDetailRevision, setNodeDetailRevision] = useState(0);
  const consumedInitial = useRef<string | null>(null);
  const [selected, setSelected] = useState<string | null>(null), [attemptId, setAttemptId] = useState<string | null>(null), [popoverOpen, setPopoverOpen] = useState(false);
  const [session, setSession] = useState<SessionLocation | null>(null);
  const [error, setError] = useState(""), [loading, setLoading] = useState(true), [busy, setBusy] = useState(false);
  const [retryDialog, setRetryDialog] = useState<{ mode: "continue" | "retry" | "resume"; nodeId?: string } | null>(null);
  const [retryError, setRetryError] = useState(""), [retryBusy, setRetryBusy] = useState(false);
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
  /* CR-227：轻量运行详情 + 已读取的节点详情 → 视图使用的完整尝试；轮询刷新不会清空已加载的节点输出。 */
  const viewRun = useMemo(() => {
    if (!run) return null;
    const hasDetail = run.nodes.some(item => nodeDetails[item.id]?.status === "ready") || run.history.some(item => nodeDetails[item.id]?.status === "ready");
    if (!hasDetail) return run;
    const merge = (item: NodeRun): NodeRun => {
      const detail = nodeDetails[item.id];
      if (!detail || detail.status !== "ready" || !detail.node || detail.node.status !== item.status || detail.node.endedAt !== item.endedAt) return item;
      return { ...item, title: detail.node.title, output: detail.node.output, input: detail.node.input, consumed: detail.node.consumed, usage: detail.node.usage, config: detail.node.config, artifact: detail.node.artifact, review: detail.node.review };
    };
    return { ...run, nodes: run.nodes.map(merge), history: run.history.map(merge) };
  }, [run, nodeDetails]);
  const currentRun = viewRun?.id === runId && viewRun.projectId === projectId && (!flowId || viewRun.flowId === flowId) ? viewRun : null;
  const reportRefreshRun = useRef(currentRun); reportRefreshRun.current = currentRun;
  const flowScoped = Boolean(initialFlowId);
  const sortedRuns = useMemo(() => [...runs].sort((left, right) => (right.startedAt ?? right.createdAt) - (left.startedAt ?? left.createdAt)), [runs]);
  const currentRunNumber = currentRun ? (() => { const index = sortedRuns.findIndex(item => item.id === currentRun.id); return index >= 0 ? sortedRuns.length - index : null; })() : null;
  const formatRunDuration = (item: RunSummary) => {
    if (["running", "rework", "queued", "waiting_human", "stopping"].includes(item.status)) return "进行中";
    if (item.startedAt == null || item.endedAt == null) return "—";
    return duration(item.startedAt, item.endedAt);
  };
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
    nodeSeq.current = {}; setNodeDetails({}); consumedInitial.current = null;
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
      setRunId(previous => previous ?? (flowScoped ? null : list[0]?.id ?? null));
    } catch (cause) {
      if (sequence === request.current) setError(String(cause));
    } finally {
      if (sequence === request.current) setLoading(false);
    }
  }, [projectId, flowId, flowScoped]);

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

  /* CR-227：运行详情一律请求轻量视图；启动/重试返回的 light 详情直接作为首屏数据。 */
  const detailScope = useRef({ projectId, flowId, runId, active });
  detailScope.current = { projectId, flowId, runId, active };
  const loadDetailLight = useCallback(async () => {
    const scope = detailScope.current;
    if (!scope.active || !scope.runId) return;
    const sequence = ++detailRequest.current;
    try {
      const value = await api.runGet(scope.projectId, scope.runId, "light");
      const current = detailScope.current;
      if (sequence !== detailRequest.current || current.runId !== scope.runId || current.projectId !== scope.projectId) return;
      if (value.id !== scope.runId || value.projectId !== scope.projectId || scope.flowId && value.flowId !== scope.flowId) throw new Error("运行详情不属于当前项目或流程。");
      setRun(value); setDetailError("");
    } catch (cause) {
      if (sequence === detailRequest.current && detailScope.current.runId === scope.runId) setDetailError(String(cause));
    }
  }, []);

  useEffect(() => {
    if (!runId || !active) { setRun(null); setDetailError(""); return; }
    const matchesInitial = initialRun && initialRun.id === runId && initialRun.projectId === projectId && (!flowId || initialRun.flowId === flowId);
    const initialKey = matchesInitial ? `${initialRun.id}:${initialRunNonce}` : null;
    setDetailError("");
    if (initialKey && consumedInitial.current !== initialKey) {
      consumedInitial.current = initialKey;
      setRun(initialRun);
      return;
    }
    void loadDetailLight();
    return () => { detailRequest.current++; };
  }, [projectId, flowId, runId, active, detailReload, initialRun, initialRunNonce, loadDetailLight]);

  useEffect(() => {
    if (!active || !runId || !shouldPollDetail) return;
    const timer = window.setInterval(() => {
      if (typeof document !== "undefined" && document.visibilityState === "hidden") return;
      void loadDetailLight();
    }, 4000);
    return () => window.clearInterval(timer);
  }, [active, runId, shouldPollDetail, loadDetailLight]);

  useEffect(() => {
    if (!active || !runId || typeof document === "undefined") return;
    const onVisibility = () => { if (document.visibilityState === "visible") void loadDetailLight(); };
    document.addEventListener("visibilitychange", onVisibility);
    return () => document.removeEventListener("visibilitychange", onVisibility);
  }, [active, runId, loadDetailLight]);

  /* CR-227：按节点尝试读取完整详情，并在缓存命中后复用；仅当浮层或会话需要输出时触发。 */
  const ensureNodeDetail = useCallback((attempt: NodeRun | null, force = false) => {
    if (!attempt || !runId || !active) return;
    const key = attempt.id;
    const existing = nodeDetailsRef.current[key];
    if (!force && (existing?.status === "loading" || existing?.status === "ready" && existing.node?.status === attempt.status && existing.node?.endedAt === attempt.endedAt)) return;
    const sequence = (nodeSeq.current[key] ?? 0) + 1;
    nodeSeq.current[key] = sequence;
    nodeDetailsRef.current = { ...nodeDetailsRef.current, [key]: { status: "loading" } };
    setNodeDetails(nodeDetailsRef.current);
    return api.runNodeGet(projectId, runId, key).then(node => {
      if (nodeSeq.current[key] !== sequence || detailScope.current.projectId !== projectId || detailScope.current.runId !== runId || !detailScope.current.active) return;
      if (node.id !== key || node.nodeId !== attempt.nodeId) throw new Error("节点详情不属于当前尝试。");
      const latest = [...(latestRunRef.current?.nodes ?? []), ...(latestRunRef.current?.history ?? [])].find(item => item.id === key);
      if (latest && (latest.status !== node.status || latest.endedAt !== node.endedAt)) {
        const signature = `${latest.status}:${latest.endedAt}:${node.status}:${node.endedAt}`;
        if (isActive(latest.status) && !isActive(node.status) || staleRetries.current[key] === signature) {
          const next: Record<string, NodeDetail> = { ...nodeDetailsRef.current, [key]: { status: "error", error: "节点状态正在同步，尚未采用不一致的产物回执，请重试。" } };
          nodeDetailsRef.current = next; setNodeDetails(next);
          void loadDetailLight();
        } else {
          staleRetries.current[key] = signature;
          const next = { ...nodeDetailsRef.current }; delete next[key]; nodeDetailsRef.current = next; setNodeDetails(next);
          setNodeDetailRevision(value => value + 1);
        }
        return;
      }
      delete staleRetries.current[key];
      setNodeDetails(previous => ({ ...previous, [key]: { status: "ready", node } }));
    }).catch(cause => {
      if (nodeSeq.current[key] !== sequence || detailScope.current.projectId !== projectId || detailScope.current.runId !== runId || !detailScope.current.active) return;
      setNodeDetails(previous => ({ ...previous, [key]: { status: "error", error: String(cause) } }));
    });
  }, [projectId, runId, active, loadDetailLight]);

  useEffect(() => {
    if (active) return;
    const pending = Object.entries(nodeDetailsRef.current).filter(([, detail]) => detail.status === "loading");
    if (!pending.length) return;
    const next = { ...nodeDetailsRef.current };
    for (const [key] of pending) { nodeSeq.current[key] = (nodeSeq.current[key] ?? 0) + 1; delete next[key]; }
    nodeDetailsRef.current = next; setNodeDetails(next);
  }, [active]);

  useEffect(() => {
    if (!active || !selectedAttempt) return;
    if (!popoverOpen && !session) return;
    ensureNodeDetail(selectedAttempt);
  }, [active, popoverOpen, session, selectedAttempt?.id, selectedAttempt?.status, selectedAttempt?.endedAt, nodeDetailRevision, ensureNodeDetail]);

  const resultNode = snapshot?.type === "end" || snapshot?.id === "summary" || snapshot?.id === "report" || snapshot?.config.resultSummary === true;
  const resultAttemptKey = currentRun?.nodes.map(item => `${item.id}:${item.status}:${item.endedAt}`).join(";");
  useEffect(() => {
    if (!active || !popoverOpen || !resultNode || !currentRun) return;
    let cancelled = false;
    const relatedHistory = selectedAttempt?.config.assessmentStage === "report" ? currentRun.history.filter(item => item.config.assessmentStage === "score" && item.attempt === selectedAttempt.attempt) : [];
    const pending = [...currentRun.nodes.filter(item => ["exec", "review", "join", "system"].includes(item.type)), ...relatedHistory];
    const worker = async () => {
      while (!cancelled && pending.length) {
        const item = pending.shift()!;
        if (nodeDetailsRef.current[item.id]?.status === "error") continue;
        await ensureNodeDetail(item);
      }
    };
    void Promise.all(Array.from({ length: Math.min(4, pending.length) }, worker));
    return () => { cancelled = true; };
  }, [active, popoverOpen, resultNode, currentRun?.id, resultAttemptKey, selectedAttempt?.id, nodeDetailRevision, ensureNodeDetail]);

  const selectedDetail = selectedAttempt ? nodeDetails[selectedAttempt.id] : undefined;
  const selectedDetailState: "loading" | "error" | "ready" = !selectedAttempt || !selectedDetail ? (selectedAttempt ? "loading" : "ready") : selectedDetail.status === "ready" && (selectedDetail.node?.status !== selectedAttempt.status || selectedDetail.node?.endedAt !== selectedAttempt.endedAt) ? "loading" : selectedDetail.status;
  const selectedDetailError = selectedDetail?.status === "error" ? selectedDetail.error ?? "" : "";
  const retryNodeDetail = useCallback(() => { if (selectedAttempt) ensureNodeDetail(selectedAttempt, true); }, [ensureNodeDetail, selectedAttempt]);

  useEffect(() => {
    if (!active) return;
    let closed = false, unlisten: (() => void) | undefined, timer: number | undefined, reportChanged = false;
    const schedule = () => {
      if (timer !== undefined) return;
      timer = window.setTimeout(() => {
        timer = undefined;
        if (closed) return;
        void refresh(true);
        void loadDetailLight();
        if (reportChanged) {
          reportChanged = false;
          const latest = reportRefreshRun.current;
          if (latest) for (const node of [...latest.nodes, ...latest.history.filter(node => nodeDetailsRef.current[node.id])]) if (["report", "score"].includes(String(node.config.assessmentStage))) void ensureNodeDetail(node, true);
        }
      }, 300);
    };
    try {
      void Promise.resolve(listen<{ projectId?: string; runId?: string; assessmentReportChanged?: boolean }>("orchestration-changed", event => {
        if (closed) return;
        const payload = event?.payload;
        if (payload?.projectId && payload.projectId !== projectId) return;
        if (payload?.runId && payload.runId !== runId) return;
        if (payload?.assessmentReportChanged) reportChanged = true;
        schedule();
      })).then(stop => { if (closed) stop(); else unlisten = stop; }).catch(() => undefined);
    } catch {
      // 非 Tauri 浏览器预览环境下回退至兜底轮询，不抛异常
    }
    return () => { closed = true; unlisten?.(); if (timer !== undefined) window.clearTimeout(timer); };
  }, [active, projectId, runId, refresh, loadDetailLight, ensureNodeDetail]);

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
  /** CR-222：失败续跑/节点重跑的改配清单——只列出本次将重新执行且使用执行 CLI 的节点。 */
  const retryTargets = (dialog: { mode: "continue" | "retry" | "resume"; nodeId?: string }): RetryTargetRow[] => {
    if (!currentRun) return [];
    const targets = dialog.mode === "continue"
      ? currentRun.nodes.filter(node => ["failed", "blocked", "cancelled"].includes(node.status)).map(node => node.nodeId)
      : dialog.nodeId ? [dialog.nodeId] : [];
    return targets.flatMap(nodeId => {
      const snapshot = currentRun.definition.nodes.find(node => node.id === nodeId);
      const current = currentRun.nodes.find(node => node.nodeId === nodeId);
      return snapshot && current && usesExecutionCli(snapshot) ? [{ snapshot, current }] : [];
    });
  };
  const openRetryDialog = (next: { mode: "continue" | "retry" | "resume"; nodeId?: string }) => {
    setRetryError(""); setRetryBusy(false); setRetryDialog(next);
  };
  const closeRetryDialog = () => { if (retryBusy) return; setRetryDialog(null); setRetryError(""); };
  const submitRetry = async (overrides: NodeExecutorOverride[]) => {
    if (!currentRun || !retryDialog || retryBusy) return;
    const dialog = retryDialog;
    setRetryBusy(true); setRetryError("");
    try {
      await operate(() => dialog.mode === "continue"
        ? api.runContinue(projectId, currentRun.id, overrides)
        : api.runRetry(projectId, currentRun.id, dialog.nodeId ?? "", dialog.mode, overrides));
      setRetryDialog(null);
    } catch (cause) { setRetryError(String(cause)); }
    finally { setRetryBusy(false); }
  };
  const changeZoom = (action: "in" | "out" | "fit") => {
    canvas.current?.zoom(action);
    window.requestAnimationFrame(() => setZoom(Math.round((canvas.current?.getViewport().scale ?? 1) * 100)));
  };
  const graphLabels = [["pending", "待执行"], ["running", "运行中"], ["succeeded", "成功"], ["failed", "失败"], ["skipped", "跳过"], ["cancelled", "取消"], ["rework", "返工"]];
  if (flowScoped && !runId) return <div className="cr143-run-root cr220-run-list-root" ref={root} data-testid="orchestration-runs" data-ui-version="UI-CR220-v1">
    <section className="cr220-run-list-view" aria-label="运行记录列表">
      <div className="cr220-run-list-head"><div><h2>运行记录</h2><p>共 {runs.length} 条 · 按开始时间倒序</p></div></div>
      {error && <div className="cr143-run-alert error" role="alert">运行记录读取或操作失败：{error}<button type="button" className="orch-btn" onClick={() => void refresh()}>重试</button></div>}
      {loading && !runs.length ? <div className="cr143-run-empty" role="status"><h2>正在读取运行记录…</h2></div>
        : !runs.length ? <div className="cr143-run-empty" role={error ? undefined : "status"}><h2>还没有运行记录</h2>{!error && <p>配置好流程后点击「运行」，或等待已启用的定时任务触发。</p>}</div>
          : <div className="cr220-run-list" role="table" aria-label="运行记录">
            <div className="cr220-run-line head" role="row"><span role="columnheader">运行</span><span role="columnheader">状态</span><span role="columnheader">开始时间</span><span role="columnheader">耗时</span><span role="columnheader">节点进度</span><span role="columnheader" className="cr220-run-ops-head">操作</span></div>
            {sortedRuns.map((item, index) => {
              const sequence = sortedRuns.length - index;
              return <div className="cr220-run-line" role="row" key={item.id} data-run-id={item.id} data-run-status={item.status}>
                <div className="cr220-run-name" role="cell"><b>运行 {sequence}</b><small>v{item.versionNo} · {triggerLabels[item.trigger] ?? item.trigger}触发</small></div>
                <span className="cr220-run-state" role="cell"><i className={`cr143-run-dot ${item.status}`} />{statusLabels[item.status] ?? item.status}</span>
                <span className="cr220-run-time" role="cell">{dateTime(item.startedAt)}</span>
                <span className="cr220-run-duration" role="cell">{formatRunDuration(item)}</span>
                <span className="cr220-run-progress" role="cell">{item.completed} / {item.total} 节点</span>
                <span className="cr220-run-actions" role="cell"><button type="button" className="orch-btn cr220-run-detail" data-run-detail={item.id} aria-label={`查看运行 ${sequence} 详情`} onClick={() => selectRun(item.id)}>详情</button></span>
              </div>;
            })}
          </div>}
    </section>
  </div>;
  return <div className="cr143-run-root" ref={root} data-testid="orchestration-runs" data-ui-version="UI-CR143-v1">
    <div className="cr143-run-graph-view" hidden={sessionOpen}>
      {flowScoped && <div className="cr220-run-crumb"><button type="button" className="cr220-run-back" onClick={() => selectRun(null)}>← 返回运行记录</button><span className="cr220-run-sep">/</span><span className="cr220-run-crumb-title">{currentRun ? `运行 ${currentRunNumber ?? ""} · ${dateTime(currentRun.startedAt)}` : runId ? "正在读取运行详情…" : ""}</span></div>}
      {!onRunChange && currentRun && <header className="cr143-run-context">
        <div><strong>{currentRun.name}</strong><small>{triggerLabels[currentRun.trigger] ?? currentRun.trigger} · {dateTime(currentRun.startedAt)} · v{currentRun.versionNo}</small></div><RunStatusBadge status={currentRun.status} /><span className="orch-spacer" />
        {readOnly ? onOpenOriginal && <button type="button" className="orch-btn" onClick={() => onOpenOriginal(currentRun)}>查看原运行</button> : isActive(currentRun.status) && currentRun.status !== "stopping" && <button type="button" className="orch-btn" disabled={busy} onClick={() => void operate(() => api.runCancel(projectId, currentRun.id)).catch(() => undefined)}>停止</button>}
      </header>}
      {error && <div className="cr143-run-alert error" role="alert">运行记录读取或操作失败：{error}<button type="button" className="orch-btn" onClick={() => void refresh()}>重试</button></div>}
      {detailError && <div className="cr143-run-alert error" role="alert">无法读取运行详情：{detailError}<button type="button" className="orch-btn" onClick={() => setDetailReload(value => value + 1)}>重试</button></div>}
      {currentRun?.status === "failed" && <div className="cr143-run-alert error" role="alert"><span>节点执行失败，下游已停止。点击红色节点查看原因。</span>{!readOnly && <div className="cr143-run-alert-actions"><button type="button" className="orch-btn primary" disabled={!authorized || busy} onClick={() => openRetryDialog({ mode: "continue" })}>从失败节点续跑</button><button type="button" className="orch-btn" disabled={!authorized || busy || !onRerun} onClick={() => { if (onRerun) void operate(isCurrent => onRerun(currentRun, isCurrent)).catch(() => undefined); }}>重新运行</button></div>}</div>}
      {runReason && <div className={`cr143-run-alert${currentRun?.status === "failed" ? " error" : ""}`}>{runReason}</div>}
      {currentRun && currentRun.nodes.filter(node => node.status === "running" && node.executionAttemptId).flatMap(node => {
        const approvals = pendingApprovalsForRunNode(nodeToolApprovals.approvals, node, Date.now());
        return approvals.length ? [<NodeToolApprovalPanel key={`${node.id}:${node.attempt}`} projectId={projectId} runId={currentRun.id} taskName={currentRun.name} node={node} state={{ ...nodeToolApprovals, approvals }} active={active} readOnly={readOnly} onViewSession={() => openApprovalSession(node)} />] : [];
      })}
      {!!(currentRun || runs.length) && <div className="cr143-run-toolbar">
        <div className="cr143-run-legend" aria-label="运行状态说明">{graphLabels.map(([value, title]) => <span key={value}><i className={`cr143-run-dot ${value}`} />{title}</span>)}</div>
        <div className="cr143-run-tools">
          {!initialFlowId && <select aria-label="按流程筛选运行" value={flowId} onChange={event => { setFlowId(event.target.value); selectRun(null); }}><option value="">全部任务</option>{flows.map(flow => <option key={flow.id} value={flow.id}>{flow.name}</option>)}</select>}
          {!flowScoped && <select aria-label="选择运行记录" value={runId ?? ""} disabled={loading && !runs.length} onChange={event => selectRun(event.target.value || null)}>
            {!runs.length && <option value="">{loading ? "读取运行记录…" : "暂无运行记录"}</option>}
            {!!runId && !runs.some(item => item.id === runId) && <option value={runId}>当前运行</option>}
            {runs.map((item, index) => <option value={item.id} key={item.id}>{item.name} · {statusLabels[item.status] ?? item.status}</option>)}
          </select>}
          <button type="button" className="orch-btn" aria-label="缩小画布" disabled={!currentRun} onClick={() => changeZoom("out")}>−</button><span className="cr143-zoom-label">{zoom}%</span><button type="button" className="orch-btn" aria-label="放大画布" disabled={!currentRun} onClick={() => changeZoom("in")}>＋</button><button type="button" className="orch-btn" disabled={!currentRun} onClick={() => changeZoom("fit")}>适应</button>
          {reverseV5 && <button ref={reverseReviewButton} type="button" className="orch-btn cr151-review-open" aria-pressed={reverseReviewOpen} onClick={() => setReverseReviewOpen(true)}>逆向结果审核</button>}
        </div>
      </div>}
      {currentRun?.definition.nodes.some(node => node.type === "start" && !!node.config.collaboration) && <CollaborationRunPanel projectId={projectId} run={currentRun} authorized={authorized} readOnly={readOnly} active={active} onChanged={() => setDetailReload(value => value + 1)} />}
      {currentRun ? <div className="cr143-run-graph" aria-label="运行流程图"><FlowCanvas key={currentRun.id} ref={canvas} definition={currentRun.definition} selected={selected} onSelect={selectNode} onChange={() => undefined} runs={currentRun.nodes} readonly /></div> : !detailError && <div className="cr143-run-empty" role={loading || runId ? "status" : undefined}><h2>{runId ? "正在读取运行详情…" : loading ? "正在读取运行记录…" : "还没有运行记录"}</h2>{!loading && !runId && !error && <p>配置好流程后点击「运行」，或等待已启用的定时任务触发。</p>}</div>}
      {currentRun && <footer className="cr143-run-footer"><span>点击节点查看配置和会话</span><span>本次运行使用 v{currentRun.versionNo}</span></footer>}
      {popoverOpen && !session && snapshot && currentRun && <RunNodePopover key={`${currentRun.id}:${snapshot.id}`} run={currentRun} node={selectedAttempt} snapshot={snapshot} attempts={attempts} anchor={target} messages={messages} disabled={!authorized} readOnly={readOnly} busy={busy} detailState={selectedDetailState} detailError={selectedDetailError} onRetryDetail={retryNodeDetail} deliverableDetails={nodeDetails} onSelectSource={id => { selectNode(id); canvas.current?.focus(id); }} onRetrySource={id => { const item = currentRun.nodes.find(candidate => candidate.id === id); if (item) ensureNodeDetail(item, true); }} onClose={closePopover} onAttempt={setAttemptId} onSession={openSession}
        onRetry={mode => { if (selectedAttempt) openRetryDialog({ mode, nodeId: selectedAttempt.nodeId }); }}
        onReview={(verdict, reason) => selectedAttempt ? operate(() => api.reviewDecide(projectId, currentRun.id, selectedAttempt.id, verdict, reason)) : Promise.reject(new Error("节点尝试不存在。"))}
        onEndDecide={(status, reason) => selectedAttempt ? operate(() => api.endDecide(projectId, currentRun.id, selectedAttempt.id, status, reason)) : Promise.reject(new Error("节点尝试不存在。"))} />}
    </div>
    {retryDialog && currentRun && <RunRetryDialog key={`${currentRun.id}:${retryDialog.mode}:${retryDialog.nodeId ?? "all"}`} mode={retryDialog.mode} rows={retryTargets(retryDialog)} executors={executors} busy={busy || retryBusy} error={retryError} onCancel={closeRetryDialog} onSubmit={submitRetry} />}
    {currentRun && reverseV5 && <dialog ref={reverseReviewDialog} className="cr151-review-dialog" aria-label="逆向候选审核" onCancel={event => { event.preventDefault(); closeReverseReview(); }}>
      <header className="cr151-review-toolbar"><div><strong>逆向结果</strong><small>{currentRun.name} · reverse@5 · {currentRun.id}</small></div><RunStatusBadge status={currentRun.status} /><button ref={reverseReviewCloseButton} type="button" className="orch-btn cr151-review-close" aria-label="关闭逆向审核" onClick={closeReverseReview}>×</button></header>
      <div className="cr151-review-host"><ReverseReviewHost key={`${projectId}:${currentRun.id}`} projectId={projectId} runId={currentRun.id} visible={reverseReviewOpen} readOnly={readOnly} /></div>
    </dialog>}
    {session && (sessionVisible && selectedAttempt && currentRun ?
      <NodeSession projectId={projectId} runId={currentRun.id} taskName={currentRun.name} node={selectedAttempt} messages={messages.messages} error={messages.error} approvals={nodeToolApprovals} active={active} readOnly={readOnly} onRetry={messages.reload} onBack={closeSession} detailState={selectedDetailState} detailError={selectedDetailError} onRetryDetail={retryNodeDetail} /> :
      <section className="cr143-session-page"><header className="cr143-session-head"><button type="button" className="orch-btn" onClick={closeSession}>← 返回编排</button></header><div className="cr143-run-empty" role="status">{detailError || (currentRun ? "该尝试的会话记录无法找到。" : "正在读取节点会话…")}</div></section>)}
  </div>;
}
