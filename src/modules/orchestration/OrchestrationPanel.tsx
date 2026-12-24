import { useCallback, useEffect, useMemo, useRef, useState, type ComponentType, type ReactNode } from "react";
import { listen } from "@tauri-apps/api/event";
import type { Project } from "@/api";
import { Icon } from "@/components/icons";
import { LoadingCaption, Modal, useDelayedFlag, useToast } from "@/components/ui";
import { useApp } from "@/store/app";
import { FlowCanvas, type FlowCanvasHandle, type FlowViewport } from "./FlowCanvas";
import { NodeConfigDrawer } from "./NodeConfigDrawer";
import { NodeTypeMenu } from "./NodeTypeMenu";
import { insertOnEdge, removeFromFlow } from "./flow-edit";
import { applySavedDraft, changedDraft, draftSaveInput, savedDraft, type FlowDraft } from "./draft-save";
import { RunView } from "./RunView";
import { flowTemplate, newNode, reverseTemplateDescription, type FlowTemplate } from "./templates";
import { readRequirementSource } from "./requirement-source";
import * as api from "./api";
import type { Capabilities, FlowDetail, FlowDirection, FlowSummary, InsertableKind, RunDetail, ValidationIssue } from "./types";
import { flowDateTime, isActive, statusLabels } from "./types";
import "./orchestration.css";
import "./cr143.css";

export interface RequirementScope { kind: "epic" | "feature" | "story"; id: string; version?: string }
export interface RequirementPickerProps { projectId: string; value: RequirementScope | null; onChange: (value: RequirementScope | null) => void; disabled: boolean }
export interface RequirementAdapter {
  Picker: ComponentType<RequirementPickerProps>;
  generate: (input: { projectId: string; scope: RequirementScope; name: string; requestId: string }) => Promise<{ flowId: string }>;
}
export interface LegacyFlowItem { id: string; name: string; status: string | null }
interface Props {
  project: Project; active?: boolean; runFocus?: { flowId: string; runId?: string; nonce?: number } | null;
  entry?: { direction: FlowDirection; template?: FlowTemplate; nonce: number } | null;
  requirementAdapter?: RequirementAdapter; legacyItems?: LegacyFlowItem[]; legacyDetail?: (id: string) => ReactNode;
  legacyFocus?: string | null; legacyFocusNonce?: number;
}

const errorText = (error: unknown) => typeof error === "string" ? error : error instanceof Error ? error.message : String(error);
const templateOptions: Array<[FlowTemplate, string, string]> = [["forward", "正向", "从目标到结果"], ["reverse", "逆向", "从源码生成待审需求；逐项增补，不覆盖本地修改"], ["blank", "空白", "自由搭建流程"]];

export function OrchestrationPanel({ project, active = true, runFocus, entry, requirementAdapter, legacyItems = [], legacyDetail, legacyFocus, legacyFocusNonce }: Props) {
  const toast = useToast(), { setSettingsOpen } = useApp();
  const [flows, setFlows] = useState<FlowSummary[]>([]), [drafts, setDrafts] = useState<Record<string, FlowDraft>>({});
  const draftsRef = useRef(drafts); draftsRef.current = drafts;
  const [selected, setSelected] = useState<string | null>(null), [legacySelected, setLegacySelected] = useState<string | null>(null);
  const [loading, setLoading] = useState(true), [detailLoading, setDetailLoading] = useState(false), [error, setError] = useState("");
  const [cap, setCap] = useState<Capabilities | null>(null), [capError, setCapError] = useState("");
  const [view, setView] = useState<"edit" | "run">("edit"), [runId, setRunId] = useState<string | null>(null);
  const [currentRun, setCurrentRun] = useState<RunDetail | null>(null);
  const [sessionOpen, setSessionOpen] = useState(false), [search, setSearch] = useState("");
  const [busy, setBusy] = useState(false), busyRef = useRef(false);
  const [nodeId, setNodeId] = useState<string | null>(null), [issues, setIssues] = useState<ValidationIssue[]>([]);
  const [addMenu, setAddMenu] = useState<{ nodeId: string; edgeId: string; x: number; y: number } | null>(null);
  const [createOpen, setCreateOpen] = useState(false), [newName, setNewName] = useState("新任务"), [template, setTemplate] = useState<FlowTemplate>("forward");
  const [requirement, setRequirement] = useState<RequirementScope | null>(null), [createError, setCreateError] = useState("");
  const [recheckRequired, setRecheckRequired] = useState(false);
  const canvas = useRef<FlowCanvasHandle>(null), editorViewport = useRef<FlowViewport | null>(null);
  const [zoom, setZoom] = useState(100);
  const projectRef = useRef(project.id); projectRef.current = project.id;
  const projectEpoch = useRef(0), selectionEpoch = useRef(0), focusedFlow = useRef<string | null>(null);
  const listRequest = useRef(0), detailRequest = useRef(0), capabilityRequest = useRef(0), handledEntry = useRef<number | null>(null);
  const [detailRetry, setDetailRetry] = useState(0);
  /* CR-190：骨架延迟约 150ms 显示，缓存/快速返回时不闪现。 */
  const showListLoading = useDelayedFlag(loading);
  const showDetailLoading = useDelayedFlag(loading || detailLoading);
  const pendingSaves = useRef(new Map<string, Promise<FlowDetail>>());
  const runRequests = useRef(new Map<string, string>()), createRequest = useRef<string | null>(null);
  const patchDrafts = useCallback((update: (current: Record<string, FlowDraft>) => Record<string, FlowDraft>) => {
    const next = update(draftsRef.current); draftsRef.current = next; setDrafts(next);
  }, []);
  const current = selected ? drafts[selected] : undefined;
  const definition = current?.detail.definition;
  const start = definition?.nodes.find(node => node.type === "start");
  const scheduled = start?.config.trigger === "cron";
  const requirementSource = readRequirementSource(start?.config.requirementSource);
  const hasRequirementBlockers = !!requirementSource?.blockers.length;
  const Picker = requirementAdapter?.Picker;

  const load = useCallback(async (quiet = false) => {
    const request = ++listRequest.current;
    if (!quiet) { setLoading(true); setError(""); }
    try {
      const result = await api.flowList(project.id, project.kind);
      if (request !== listRequest.current || projectRef.current !== project.id) return;
      if (result.some(flow => flow.projectId !== project.id || flow.scope !== project.kind)) throw new Error("任务列表不属于当前项目，请重新读取。");
      setFlows(current => {
        const focused = current.find(flow => flow.id === focusedFlow.current);
        return focused && !result.some(flow => flow.id === focused.id) ? [focused, ...result] : result;
      });
      if (!quiet) setError("");
      setSelected(id => id && (id === focusedFlow.current || result.some(flow => flow.id === id) || draftsRef.current[id]) ? id : result[0]?.id ?? null);
    } catch (cause) { if (request === listRequest.current && !quiet) setError(errorText(cause)); }
    finally { if (request === listRequest.current) setLoading(false); }
  }, [project.id, project.kind]);
  const loadCapabilities = useCallback(async () => {
    const request = ++capabilityRequest.current;
    const epoch = projectEpoch.current;
    const requestProject = project.id;
    const results = await Promise.allSettled([api.capabilities(project.id)]);
    if (projectRef.current !== requestProject || projectEpoch.current !== epoch || capabilityRequest.current !== request) return;
    const [capability] = results;
    if (capability.status === "fulfilled") {
      setCap(capability.value);
      setCapError("");
    }
    setCapError(results.flatMap(result => result.status === "rejected" ? [errorText(result.reason)] : []).join("；"));
  }, [project.id]);
  useEffect(() => {
    projectEpoch.current++; selectionEpoch.current++; focusedFlow.current = null; busyRef.current = false; setBusy(false);
    patchDrafts(() => ({})); setSelected(null); setLegacySelected(null); setNodeId(null); setView("edit"); setCap(null); setCapError(""); capabilityRequest.current++;
    setRunId(null); setCurrentRun(null); setSessionOpen(false); setSearch(""); setIssues([]);
    pendingSaves.current.clear(); runRequests.current.clear(); editorViewport.current = null;
    /* CR-190：执行能力统一由 active effect 触发，避免挂载时重复请求。 */
    void load();
    return () => { listRequest.current++; detailRequest.current++; };
  }, [load, loadCapabilities, patchDrafts]);
  useEffect(() => {
    if (!active) return;
    void loadCapabilities();
    const timer = window.setInterval(() => void load(true), 5000);
    return () => clearInterval(timer);
  }, [active, load, loadCapabilities]);
  useEffect(() => {
    if (!selected || draftsRef.current[selected] || legacySelected) { setDetailLoading(false); return; }
    const request = ++detailRequest.current; setDetailLoading(true);
    void api.flowGet(project.id, selected).then(detail => {
      if (request !== detailRequest.current || projectRef.current !== project.id) return;
      if (detail.projectId !== project.id || detail.id !== selected || detail.scope !== project.kind) throw new Error("任务详情不属于当前项目或流程，请重新读取。");
      patchDrafts(current => ({ ...current, [detail.id]: savedDraft(detail) }));
      setFlows(current => current.some(flow => flow.id === detail.id) ? current.map(flow => flow.id === detail.id ? detail : flow) : [detail, ...current]);
    }).catch(cause => { if (request === detailRequest.current) setError(errorText(cause)); }).finally(() => { if (request === detailRequest.current) setDetailLoading(false); });
    return () => { detailRequest.current++; };
  }, [project.id, project.kind, selected, legacySelected, patchDrafts, detailRetry]);
  useEffect(() => {
    if (!runFocus) return;
    focusedFlow.current = runFocus.flowId; selectionEpoch.current++;
    setLegacySelected(null); setSelected(runFocus.flowId); setRunId(runFocus.runId ?? null);
    setView(runFocus.runId ? "run" : "edit"); setCurrentRun(null); setNodeId(null); setSessionOpen(false); setCreateOpen(false); setIssues([]); setError("");
  }, [project.id, runFocus?.flowId, runFocus?.runId, runFocus?.nonce]);
  useEffect(() => {
    if (!legacyFocus) return;
    focusedFlow.current = null; selectionEpoch.current++;
    setLegacySelected(legacyFocus); setCreateOpen(false); setNodeId(null); setSessionOpen(false);
  }, [project.id, legacyFocus, legacyFocusNonce]);
  useEffect(() => {
    if (!entry || !active || handledEntry.current === entry.nonce) return;
    handledEntry.current = entry.nonce;
    setTemplate(entry.template ?? entry.direction); setCreateOpen(true); setCreateError(""); setRecheckRequired(false); setNewName("新任务"); setRequirement(null); createRequest.current = null;
  }, [entry, active]);
  useEffect(() => {
    if (!createOpen) return;
    const frame = requestAnimationFrame(() => { const input = document.getElementById("orch143-new-name") as HTMLInputElement | null; input?.focus({ preventScroll: true }); input?.select(); });
    return () => cancelAnimationFrame(frame);
  }, [createOpen]);
  useEffect(() => {
    let closed = false, unlisten: (() => void) | undefined;
    void listen<{ projectId: string; status: string }>("orchestration-notification", event => {
      if (event.payload.projectId !== project.id) return;
      void load(true);
      toast(`流程${statusLabels[event.payload.status] ?? event.payload.status}。可在运行记录查看。`, event.payload.status === "failed" ? "warn" : "info");
    }).then(stop => { if (closed) stop(); else unlisten = stop; }).catch(() => undefined);
    return () => { closed = true; unlisten?.(); };
  }, [project.id, load, toast]);

  const persist = useCallback((flowId: string): Promise<FlowDetail> => {
    const pending = pendingSaves.current.get(flowId);
    if (pending) return pending;
    const requestProject = project.id, epoch = projectEpoch.current;
    const operation = (async () => {
      while (projectRef.current === requestProject && projectEpoch.current === epoch) {
        const sent = draftsRef.current[flowId];
        if (!sent) throw new Error("任务草稿已变化，请重新打开。");
        if (!sent.dirty) return sent.detail;
        patchDrafts(current => ({ ...current, [flowId]: { ...current[flowId], status: "saving", error: "" } }));
        try {
          const saved = await api.flowSave(draftSaveInput(sent));
          if (projectRef.current !== requestProject || projectEpoch.current !== epoch) throw new Error("项目已切换，原任务保存结果保留于原项目。");
          patchDrafts(current => current[flowId] ? { ...current, [flowId]: applySavedDraft(current[flowId], sent, saved) } : current);
          setFlows(current => current.map(flow => flow.id === saved.id ? saved : flow));
        } catch (cause) {
          if (projectRef.current === requestProject && projectEpoch.current === epoch) patchDrafts(current => current[flowId] ? { ...current, [flowId]: { ...current[flowId], status: "error", error: errorText(cause) } } : current);
          throw cause;
        }
      }
      throw new Error("项目已切换。");
    })();
    pendingSaves.current.set(flowId, operation);
    void operation.finally(() => { if (pendingSaves.current.get(flowId) === operation) pendingSaves.current.delete(flowId); }).catch(() => undefined);
    return operation;
  }, [project.id, patchDrafts]);
  useEffect(() => {
    const timers = Object.entries(drafts).filter(([, draft]) => draft.dirty && draft.status === "pending").map(([id]) => window.setTimeout(() => { void persist(id).catch(() => undefined); }, 350));
    return () => timers.forEach(clearTimeout);
  }, [drafts, persist]);
  useEffect(() => {
    const guard = (event: BeforeUnloadEvent) => { if (Object.values(draftsRef.current).some(draft => draft.dirty)) { event.preventDefault(); event.returnValue = ""; } };
    window.addEventListener("beforeunload", guard); return () => window.removeEventListener("beforeunload", guard);
  }, []);
  useEffect(() => {
    if (view === "edit" && editorViewport.current) requestAnimationFrame(() => canvas.current?.restoreViewport(editorViewport.current!));
  }, [view]);

  const edit = (change: Partial<Pick<FlowDetail, "name" | "description" | "definition">>) => {
    if (!selected || busyRef.current) return;
    patchDrafts(current => current[selected] ? { ...current, [selected]: changedDraft(current[selected], { ...current[selected].detail, ...change }) } : current);
    setIssues([]); setError("");
  };
  const operate = async (action: () => Promise<void>) => {
    if (busyRef.current) return;
    const epoch = projectEpoch.current, selection = selectionEpoch.current;
    busyRef.current = true; setBusy(true); setError("");
    try { await action(); }
    catch (cause) {
      if (epoch !== projectEpoch.current || selection !== selectionEpoch.current) return;
      const message = errorText(cause); setError(message);
      try { const parsed: unknown = JSON.parse(message); if (Array.isArray(parsed)) setIssues(parsed as ValidationIssue[]); } catch {}
    } finally { if (epoch === projectEpoch.current) { busyRef.current = false; setBusy(false); } }
  };
  const choose = (id: string, legacy = false) => {
    focusedFlow.current = null; selectionEpoch.current++;
    if (canvas.current) editorViewport.current = canvas.current.getViewport();
    setLegacySelected(legacy ? id : null); if (!legacy) setSelected(id);
    setView("edit"); setRunId(null); setCurrentRun(null); setNodeId(null); setIssues([]); setError(""); setSessionOpen(false); editorViewport.current = null; setZoom(100);
  };
  const changeView = (next: "edit" | "run") => {
    if (next === view) return;
    if (canvas.current) editorViewport.current = canvas.current.getViewport();
    setView(next); setNodeId(null); setSessionOpen(false);
  };
  const executors = cap?.executors ?? [];
  const createNode = (kind: InsertableKind) => newNode(kind, definition?.nodes.length ?? 0, [], [], cap?.reviewClis ?? [], executors);
  const insert = (kind: InsertableKind) => {
    if (!definition || !addMenu) return;
    try { const result = insertOnEdge(definition, addMenu.edgeId, kind, createNode); edit({ definition: result.definition }); setAddMenu(null); setNodeId(result.nodeId); }
    catch (cause) { setError(errorText(cause)); }
  };
  const removeNode = (id: string) => {
    if (!definition) return;
    try { edit({ definition: removeFromFlow(definition, id) }); setNodeId(null); }
    catch (cause) { setError(errorText(cause)); }
  };
  const create = (recheck = false) => void operate(async () => {
    if (recheckRequired && !recheck) return;
    if (capError || !cap) { setCreateError(capError || "执行能力仍在读取，读取成功后才能创建流程。"); return; }
    if (recheck) createRequest.current = null;
    setCreateError("");
    if (!newName.trim()) { setCreateError("请输入任务名称。"); return; }
    const requestProject = project.id, epoch = projectEpoch.current;
    try {
      let detail: FlowDetail;
      if (template === "forward" && requirement) {
        if (!requirementAdapter) throw new Error("暂无可用需求规划能力，可稍后重试或从空白模板开始。");
        createRequest.current ??= crypto.randomUUID();
        const scope = recheck ? { kind: requirement.kind, id: requirement.id } : requirement;
        if (recheck) setRequirement(scope);
        const result = await requirementAdapter.generate({ projectId: project.id, scope, name: newName.trim(), requestId: createRequest.current });
        detail = await api.flowGet(project.id, result.flowId);
      } else {
        detail = await api.flowSave({ projectId: project.id, scope: project.kind, id: null, name: newName.trim(), description: template === "reverse" ? reverseTemplateDescription : "按当前目标完成工作，并复核输出结果。", revision: 0, definition: flowTemplate(template, [], [], cap?.reviewClis ?? [], executors) });
      }
      if (projectRef.current !== requestProject || projectEpoch.current !== epoch) return;
      patchDrafts(current => ({ ...current, [detail.id]: savedDraft(detail) }));
      setFlows(current => [detail, ...current.filter(flow => flow.id !== detail.id)]); choose(detail.id); setCreateOpen(false); createRequest.current = null;
    } catch (cause) { if (projectRef.current === requestProject && projectEpoch.current === epoch) { const message = errorText(cause); setCreateError(message); setRecheckRequired(/REQUIREMENT_(?:BASELINE|SCOPE)_CHANGED/.test(message)); } }
  });
  const runCurrent = async (rerunOf?: string, ownerIsCurrent = () => true): Promise<RunDetail | undefined> => {
    if (!selected) return;
    const epoch = projectEpoch.current, selection = selectionEpoch.current;
    const isCurrent = () => epoch === projectEpoch.current && selection === selectionEpoch.current && ownerIsCurrent();
    const detail = await persist(selected);
    if (!isCurrent()) return;
    const source = readRequirementSource(detail.definition.nodes.find(node => node.type === "start")?.config.requirementSource);
    if (source?.blockers.length && (rerunOf || !detail.enabled)) { setView("edit"); setError("关联需求暂未满足执行条件，草稿可继续修改。"); const id = detail.definition.nodes.find(node => node.type === "start")?.id; if (id) setNodeId(id); return; }
    const isSchedule = detail.definition.nodes.find(node => node.type === "start")?.config.trigger === "cron";
    if (!rerunOf && isSchedule && detail.enabled) {
      const key = `${detail.id}:${detail.revision}:pause`;
      const requestId = runRequests.current.get(key) ?? crypto.randomUUID(); runRequests.current.set(key, requestId);
      const saved = await api.scheduleCurrent(project.id, detail.id, detail.revision, requestId, false);
      runRequests.current.delete(key);
      if (!isCurrent()) return;
      patchDrafts(current => ({ ...current, [saved.id]: savedDraft(saved) })); setFlows(current => current.map(flow => flow.id === saved.id ? saved : flow));
      toast("定时已暂停。"); return;
    }
    const problems = await api.flowValidate(detail.definition);
    if (!isCurrent()) return;
    setIssues(problems);
    if (problems.length) {
      const registration = problems.find(problem => problem.code === "RESULT_NOT_CONNECTED");
      setView("edit"); setError(registration?.message ?? "请补全节点配置后再运行。");
      const focus = registration?.focus ?? problems[0].focus;
      if (focus) { setNodeId(focus); canvas.current?.focus(focus); }
      return;
    }
    const key = `${detail.id}:${detail.revision}:${rerunOf ? `rerun:${rerunOf}` : isSchedule ? detail.enabled ? "pause" : "schedule" : "run"}`;
    const requestId = runRequests.current.get(key) ?? crypto.randomUUID(); runRequests.current.set(key, requestId);
    if (isSchedule && !rerunOf) {
      const saved = await api.scheduleCurrent(project.id, detail.id, detail.revision, requestId, !detail.enabled);
      runRequests.current.delete(key);
      if (!isCurrent()) return;
      patchDrafts(current => ({ ...current, [saved.id]: savedDraft(saved) })); setFlows(current => current.map(flow => flow.id === saved.id ? saved : flow));
      toast(saved.enabled ? "定时已启用，仅在应用运行期间触发。" : "定时已暂停。");
    } else {
      const result = await api.startCurrent(project.id, detail.id, detail.revision, requestId, rerunOf);
      runRequests.current.delete(key);
      if (!isCurrent()) return;
      setRunId(result.id); changeView("run"); void load(true);
      return result;
    }
    runRequests.current.delete(key);
  };
  const run = () => void operate(async () => { await runCurrent(); });
  const rerun = async (original: RunDetail, ownerIsCurrent: () => boolean): Promise<RunDetail | null> => {
    if (busyRef.current) throw new Error("当前操作暂不可用。");
    if (original.projectId !== project.id || original.flowId !== selected || original.status !== "failed") throw new Error("该失败运行不属于当前任务。");
    const epoch = projectEpoch.current, selection = selectionEpoch.current;
    const isCurrent = () => epoch === projectEpoch.current && selection === selectionEpoch.current && ownerIsCurrent();
    busyRef.current = true; setBusy(true); setError("");
    try {
      const result = await runCurrent(original.id, ownerIsCurrent);
      if (!isCurrent()) return null;
      if (!result) throw new Error("请核对当前流程配置后再运行。");
      return result;
    } catch (cause) {
      if (!isCurrent()) return null;
      throw cause;
    } finally { if (epoch === projectEpoch.current) { busyRef.current = false; setBusy(false); } }
  };
  const stop = () => void operate(async () => { if (currentRun) { const epoch = projectEpoch.current, selection = selectionEpoch.current; const stopped = await api.runCancel(project.id, currentRun.id); if (epoch === projectEpoch.current && selection === selectionEpoch.current) setCurrentRun(stopped); } });
  const openNew = () => { setCreateOpen(true); setNewName("新任务"); setTemplate("forward"); setRequirement(null); setCreateError(""); setRecheckRequired(false); createRequest.current = null; };
  const list = useMemo(() => flows.map(flow => drafts[flow.id] ? { ...drafts[flow.id].detail, lastStatus: flow.lastStatus, lastStartedAt: flow.lastStartedAt } : flow), [flows, drafts]);
  const visibleList = list.filter(flow => flow.name.includes(search));
  const visibleLegacy = legacyItems.filter(item => item.name.includes(search));
  const selectedLegacy = legacyItems.find(item => item.id === legacySelected);
  const latestStatus = list.find(flow => flow.id === selected)?.lastStatus;
  const saveStatus = current?.status === "error" ? "保存失败" : current?.dirty ? "保存中…" : "✓ 已自动保存";

  return <div className={`orch-panel orch-cr143${sessionOpen ? " session-open" : ""}`}>
    <aside className="orch143-sidebar" aria-label="编排任务列表">
      <div className="orch143-sidebar-head"><h2>编排</h2><button className="orch-btn primary" onClick={openNew} disabled={busy}>＋ 新建</button></div>
      <div className="orch143-search"><input aria-label="搜索任务" placeholder="搜索任务" value={search} onChange={event => setSearch(event.target.value)} /></div>
      <div className="orch143-list">
        {loading && showListLoading && !visibleList.length && !visibleLegacy.length && <OrchListSkeleton />}
        {visibleList.map(flow => <button key={flow.id} className={`orch143-task${flow.id === selected && !legacySelected ? " on" : ""}`} title={flow.name} onClick={() => choose(flow.id)}><i className={`orch143-dot ${flow.lastStatus ?? ""}`} /><span>{flow.name || "未命名任务"}</span>{flow.trigger === "cron" && <Icon name="clock" size={12} />}</button>)}
        {visibleLegacy.map(item => <button key={`legacy-${item.id}`} className={`orch143-task${legacySelected === item.id ? " on" : ""}`} title={item.name} onClick={() => choose(item.id, true)}><i className={`orch143-dot ${item.status ?? ""}`} /><span>{item.name}</span></button>)}
        {!loading && !visibleList.length && !visibleLegacy.length && <p className="orch143-list-empty">{search ? "没有匹配的任务" : "暂无任务"}</p>}
      </div>
      <div className="orch143-sidebar-foot">所有任务统一在这里管理</div>
    </aside>
    <main className="orch143-main">
      {legacySelected ? <><header className="orch143-header"><div className="orch143-title-row"><h1>{selectedLegacy?.name ?? "历史记录暂未读取"}</h1><span className="orch-status">历史任务</span></div><p className="orch143-description">保留原始执行记录与来源。</p></header><div className="orch143-legacy">{legacyDetail?.(legacySelected) ?? <div className="orch-empty"><p>{selectedLegacy ? "请从任务来源打开该历史记录。" : "历史记录暂未读取，请在任务来源重新读取。"}</p></div>}</div></> : <>
        {current && <header className="orch143-header">
          <div className="orch143-title-row"><input className="orch143-title" aria-label="任务名称" style={{ width: `${Math.min(32, Math.max(10, (currentRun && view === "run" ? currentRun.name : current.detail.name).length + 1))}em` }} value={currentRun && view === "run" ? currentRun.name : current.detail.name} disabled={busy || view === "run"} maxLength={100} onChange={event => edit({ name: event.target.value })} /><button className="orch143-icon" title="复制任务编码" aria-label="复制任务编码" onClick={() => void navigator.clipboard.writeText(current.detail.id).then(() => toast("已复制任务编码。")).catch(() => toast("复制失败，请检查剪贴板权限。", "warn"))}><Icon name="copy" size={17} /></button>{view === "run" && currentRun && <span className={`orch-status ${currentRun.status}`}>{statusLabels[currentRun.status] ?? currentRun.status}</span>}<span className="orch-spacer" />{view === "run" && currentRun && isActive(currentRun.status) ? <button className="orch-btn orch143-primary" disabled={busy || currentRun.status === "stopping"} onClick={stop}>{busy || currentRun.status === "stopping" ? "停止中…" : "停止"}</button> : <button className="orch-btn primary orch143-primary" aria-describedby={hasRequirementBlockers ? "orch143-requirement-blocked" : undefined} disabled={busy || current.status === "error" || !!capError || !cap || hasRequirementBlockers && !current.detail.enabled} onClick={run}>{busy ? "处理中…" : scheduled ? current.detail.enabled ? "暂停定时" : "启用定时" : <>▶ 运行</>}</button>}</div>
          <div className="orch143-description">{view === "run" && currentRun ? <><span>开始于 {flowDateTime(currentRun.startedAt)}</span><span>· {currentRun.trigger === "cron" ? "定时触发" : "手动执行"}</span><span>· 运行版本 v{currentRun.versionNo}</span></> : <><input aria-label="任务说明" style={{ width: `${Math.min(46, Math.max(12, current.detail.description.length + 1))}em` }} value={current.detail.description} disabled={busy} onChange={event => edit({ description: event.target.value })} /><span>· {scheduled ? `定时${current.detail.enabled ? "已启用" : "未启用"}${current.detail.nextRuns[0] ? ` · 下次 ${flowDateTime(current.detail.nextRuns[0])}` : ""}` : "手动执行"}</span>{latestStatus && <span className={`orch-status ${latestStatus}`}>{statusLabels[latestStatus] ?? latestStatus}</span>}</>}</div>
          <div className="orch143-views"><button className={view === "edit" ? "on" : ""} onClick={() => changeView("edit")}>流程</button><button className={view === "run" ? "on" : ""} onClick={() => changeView("run")}>运行记录</button><span className={`orch143-save${current.status === "error" ? " error" : ""}`} role="status" title={current.error}>{saveStatus}{current.status === "error" && <button onClick={() => void persist(current.detail.id).catch(() => undefined)}>重试</button>}</span></div>
        </header>}
        {error && <div className="orch143-alert error" role="alert"><span>{error}</span><button className="orch143-icon" aria-label="关闭错误提示" onClick={() => setError("")}><Icon name="x" size={14} /></button></div>}
        {current?.status === "error" && <div className="orch143-alert error" role="alert">{current.error}。当前输入已保留，保存成功后才能执行。</div>}
        {loading || detailLoading ? (showDetailLoading ? <OrchDetailSkeleton /> : null) : !current ? <div className="orch-empty">{error ? <><b>暂时无法读取任务</b><p>已有草稿已保留，请重试。</p><button className="orch-btn" onClick={() => { setDetailRetry(value => value + 1); void load(); }}>重试</button></> : <><span className="orch143-empty-mark"><Icon name="workflow" size={26} /></span><h2>把目标变成一条流程</h2><p>点击左上方「新建」，从正向、逆向或空白模板开始。</p></>}</div> : view === "run" ? <RunView projectId={project.id} flows={list} initialFlowId={current.detail.id} initialRunId={runId} authorized active={active} onSessionChange={setSessionOpen} onRunChange={setCurrentRun} onRerun={rerun} /> : definition && <section className="orch143-canvas-shell">
          {(!!capError || !!cap?.reasons.length) && <div className="orch143-alert"><span>{capError || cap?.reasons.join("；")}</span><button className="orch-btn" onClick={() => setSettingsOpen(true)}>设置</button><button className="orch143-icon" title="重新读取执行能力" aria-label="重新读取执行能力" onClick={() => void loadCapabilities()}><Icon name="refresh" size={14} /></button></div>}
          {hasRequirementBlockers && <div className="orch143-alert error" id="orch143-requirement-blocked" role="alert"><span>关联需求暂未满足执行条件，草稿可继续修改。</span><button className="orch-btn" onClick={() => setNodeId(start?.id ?? null)}>查看开始节点</button></div>}
          {!!issues.length && <div className="orch-validation" role="alert">{issues.map((issue, index) => <button key={`${issue.code}:${index}`} onClick={() => { if (issue.focus) { setNodeId(issue.focus); canvas.current?.focus(issue.focus); } }}>{issue.message}</button>)}</div>}
          <div className="orch143-canvas-top"><small>点击节点配置 · 点击连线 ＋ 添加</small><div className="orch143-tools"><button onClick={() => canvas.current?.zoom("out")} aria-label="缩小画布">−</button><span>{zoom}%</span><button onClick={() => canvas.current?.zoom("in")} aria-label="放大画布">＋</button><button onClick={() => canvas.current?.zoom("fit")}>适应</button></div></div>
          <FlowCanvas key={current.detail.id} ref={canvas} definition={definition} selected={nodeId} onSelect={setNodeId} onChange={next => edit({ definition: next })} readonly={busy} issues={issues} onScaleChange={setZoom} onInsertAfter={(nodeId, edgeId, anchor) => setAddMenu({ nodeId, edgeId, x: anchor.right, y: anchor.top })} />
          <footer className="orch143-canvas-bottom"><span>模板内容均可修改，节点可自由添加</span><span>{definition.nodes.length} 个节点</span></footer>
        </section>}
      </>}
    </main>
    {definition && nodeId && view === "edit" && <NodeConfigDrawer key={`${selected}:${nodeId}`} projectId={project.id} scope={project.kind} definition={definition} node={definition.nodes.find(node => node.id === nodeId) ?? null} edge={definition.edges.find(edge => edge.id === nodeId) ?? null} disabled={busy} models={[]} clis={[]} executors={executors} capabilitiesLoading={!cap && !capError} reviewClis={cap?.reviewClis ?? []} createNode={createNode} onChange={next => edit({ definition: next })} onClose={() => setNodeId(null)} onDelete={removeNode} />}
    {definition && addMenu && <NodeTypeMenu anchor={addMenu} title={definition.nodes.find(node => node.id === addMenu.nodeId)?.title ?? "节点"} disabled={{}} onChoose={insert} onClose={() => setAddMenu(null)} />}
    {createOpen && <Modal title="新建编排" width={560} onClose={() => { if (!busy) setCreateOpen(false); }} footer={<><button className="orch-btn" disabled={busy} onClick={() => setCreateOpen(false)}>取消</button><button className="orch-btn primary" disabled={busy} onClick={() => create(recheckRequired)}>{busy ? requirement && template === "forward" ? "正在生成流程…" : "正在创建…" : recheckRequired ? "重新核对并生成" : "创建流程"}</button></>}>
      <div className="orch-dialog-content orch143-create"><div className="orch-field"><label htmlFor="orch143-new-name">任务名称</label><input id="orch143-new-name" aria-label="新任务名称" autoFocus disabled={busy} value={newName} maxLength={100} onChange={event => { setNewName(event.target.value); createRequest.current = null; setRecheckRequired(false); setCreateError(""); }} /></div><div className="orch-field"><label>从流程模板开始</label><div className="orch143-templates">{templateOptions.map(([id, title, description]) => <button key={id} disabled={busy} aria-pressed={template === id} className={template === id ? "on" : ""} onClick={() => { setTemplate(id); setCreateError(""); setRecheckRequired(false); createRequest.current = null; }}><b>{title}</b><small>{description}</small></button>)}</div></div>
        {template === "forward" && (Picker ? <Picker projectId={project.id} value={requirement} disabled={busy} onChange={scope => { setRequirement(scope); createRequest.current = null; setCreateError(""); setRecheckRequired(false); }} /> : <p className="orch-hint">可直接创建模板；从需求页派发可使用当前选中的需求范围。</p>)}
        <p className="orch-note">模板只是起点。节点、提示词和输入输出都可以修改；CLI 与模型在节点中选择。</p><p className="orch143-create-error orch-error" role={createError ? "alert" : undefined}>{createError}</p>
      </div>
    </Modal>}
  </div>;
}

/* ---------- CR-190 / UI-CR190-v1：任务页加载骨架（TASK-LOAD-01／02） ---------- */

const ORCH_LIST_SKELETON_WIDTHS = [76, 58, 68, 50, 64, 44];
const ORCH_DETAIL_SKELETON_CARDS: string[][] = [["60%", "80%", "40%"], ["40%", "80%", "60%"], ["60%", "40%"]];

function OrchListSkeleton() {
  return <div className="orch-sk-list">
    <LoadingCaption text="正在读取任务…" />
    <div className="orch-sk-rows" aria-hidden="true">
      {ORCH_LIST_SKELETON_WIDTHS.map((width, index) => <div key={index} className="orch-sk-row">
        <span className="ui-skel orch-sk-dot" /><span className="ui-skel orch-sk-title" style={{ width: `${width}%` }} />
      </div>)}
    </div>
  </div>;
}

function OrchDetailSkeleton() {
  return <div className="orch-sk-detail">
    <LoadingCaption text="正在读取任务…" />
    <div className="orch-sk-body" aria-hidden="true">
      <span className="ui-skel orch-sk-h1" />
      <span className="ui-skel orch-sk-desc" />
      {ORCH_DETAIL_SKELETON_CARDS.map((bars, index) => <div key={index} className="orch-sk-card">
        {bars.map((width, i) => <span key={i} className="ui-skel" style={{ width }} />)}
      </div>)}
    </div>
  </div>;
}
