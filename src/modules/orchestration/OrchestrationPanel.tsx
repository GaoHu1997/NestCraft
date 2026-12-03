import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { listen } from "@tauri-apps/api/event";
import type { ModelCandidate, Project, SdkState } from "@/api";
import { modelCandidates, sdkCliCandidates } from "@/api";
import { Modal, useToast } from "@/components/ui";
import { ResizeHandle, usePaneWidth } from "@/components/pane-resize";
import { useApp } from "@/store/app";
import { FlowCanvas } from "./FlowCanvas";
import type { FlowCanvasHandle } from "./FlowCanvas";
import { NodeInspector } from "./NodeInspector";
import { RunView } from "./RunView";
import { flowTemplate, newNode } from "./templates";
import * as api from "./api";
import type { Capabilities, FlowDefinition, FlowDetail, FlowDirection, FlowSummary, NodeKind, PlanPrepare, ValidationIssue } from "./types";
import { flowDateTime, nodeLabels, statusLabels } from "./types";
import "./orchestration.css";

interface Draft { detail: FlowDetail; dirty: boolean; isNew: boolean; history: FlowDefinition[] }
const clone = <T,>(value: T): T => structuredClone(value);
const errorText = (e: unknown) => typeof e === "string" ? e : e instanceof Error ? e.message : String(e);

export function OrchestrationPanel({ project, active = true, runFocus, entry }: { project: Project; active?: boolean; runFocus?: { flowId: string; runId: string } | null; entry?: { direction: FlowDirection; nonce: number } | null }) {
  const toast = useToast(), { setSettingsOpen } = useApp();
  const [flows, setFlows] = useState<FlowSummary[]>([]), [selectedFlow, setSelectedFlow] = useState<string | null>(null);
  const [drafts, setDrafts] = useState<Record<string, Draft>>({}), draftsRef = useRef(drafts); draftsRef.current = drafts;
  const [cap, setCap] = useState<Capabilities | null>(null), [models, setModels] = useState<ModelCandidate[]>([]), [clis, setClis] = useState<SdkState[]>([]);
  const [loading, setLoading] = useState(true), [detailLoading, setDetailLoading] = useState(false), [error, setError] = useState(""), [capError, setCapError] = useState("");
  const [busy, setBusy] = useState(false), [view, setView] = useState<"edit" | "run">("edit"), [runId, setRunId] = useState<string | null>(null);
  useEffect(() => {
    if (!runFocus) return;
    setSelectedFlow(runFocus.flowId);
    setRunId(runFocus.runId);
    setView("run");
  }, [runFocus]);
  useEffect(() => {
    if (!entry) return;
    setDirection(entry.direction);
    setAiObjective(entry.direction === "reverse" ? "识别现有源码中的业务能力、证据与未知项，产出可人工确认的需求候选。" : "按已确认需求完成实现、验证、文档同步与交叉评审。");
    setAiError("");
    setAiOpen(true);
  }, [entry?.nonce]);
  const [selectedNode, setSelectedNode] = useState<string | null>(null), [issues, setIssues] = useState<ValidationIssue[]>([]);
  const [create, setCreate] = useState(false), [newName, setNewName] = useState(""), [template, setTemplate] = useState<"blank" | "weekly" | FlowDirection>("blank");
  const [direction, setDirection] = useState<FlowDirection>("forward");
  const [plans, setPlans] = useState<Record<string, PlanPrepare>>({});
  const [confirmations, setConfirmations] = useState<Record<string, { planHash: string; sourceConsent: boolean }>>({});
  const [aiOpen, setAiOpen] = useState(false), [aiObjective, setAiObjective] = useState(""), [aiMaxNodes, setAiMaxNodes] = useState(9);
  const [aiProvider, setAiProvider] = useState(""), [aiModel, setAiModel] = useState(""), [aiProtocol, setAiProtocol] = useState("");
  const [aiBusy, setAiBusy] = useState(false), [aiError, setAiError] = useState("");
  useEffect(() => {
    if (!aiOpen || models.length === 0) return;
    if (models.some(model => model.providerId === aiProvider && model.modelId === aiModel && model.protocol === aiProtocol)) return;
    const first = models.find(model => model.protocol === "openai") ?? models[0];
    setAiProvider(first.providerId);
    setAiModel(first.modelId);
    setAiProtocol(first.protocol);
  }, [aiOpen, models, aiProvider, aiModel, aiProtocol]);
  const [auth, setAuth] = useState(false), [authReason, setAuthReason] = useState(""), [authError, setAuthError] = useState("");
  const [connect, setConnect] = useState(false), [from, setFrom] = useState(""), [to, setTo] = useState(""), [condition, setCondition] = useState("");
  const [drawer, setDrawer] = useState(false), [compact, setCompact] = useState(false), [narrow, setNarrow] = useState(false);
  const root = useRef<HTMLDivElement>(null), editor = useRef<HTMLDivElement>(null), canvas = useRef<FlowCanvasHandle>(null);
  const request = useRef(0), detailRequest = useRef(0), busyRef = useRef(false);
  const listPane = usePaneWidth(`orchestration:${project.id}`, "flows", { default: 248, min: 200, max: 440, side: "left", containerRef: editor, visible: true, reserve: compact ? 0 : 320, minCenter: 260, disabled: narrow });
  const inspectorPane = usePaneWidth(`orchestration:${project.id}`, "inspector", { default: 320, min: 280, max: 520, side: "right", containerRef: editor, visible: true, reserve: listPane.width, minCenter: 260, disabled: compact });
  const draft = selectedFlow ? drafts[selectedFlow] : undefined;
  const definition = draft?.detail.definition;
  const draftDirection = draft?.detail.direction ?? direction;
  const authorized = cap?.authorized === true;
  const authLoaded = cap !== null;
  const authClass = !authLoaded ? "loading" : authorized ? "on" : "off";
  const cliReady = clis.some(cli => cli.enabled && cli.installState === "installed" && models.some(model => model.protocol === (cli.id === "claude" ? "anthropic" : "openai")));
  const reviewReady = clis.some(cli => cap?.reviewClis.includes(cli.id) && cli.enabled && cli.installState === "installed" && models.some(model => model.protocol === (cli.id === "claude" ? "anthropic" : "openai")));
  const blockers = useMemo(() => [...new Set([...(cap?.reasons ?? []), ...(capError ? [capError] : []), ...(!cliReady ? ["没有已安装并启用且配置可用模型的 CLI"] : [])])], [cap, capError, cliReady]);
  const canExecute = authorized && cliReady && !capError && !(cap?.reasons.length);
  const selectedPlan = selectedFlow ? plans[selectedFlow] ?? null : null;
  const selectedConfirmation = selectedFlow ? confirmations[selectedFlow] ?? null : null;
  const planConfirmed = Boolean(selectedConfirmation && selectedPlan && selectedConfirmation.planHash === selectedPlan.planHash && selectedConfirmation.planHash === draft?.detail.publishedPlanHash && !draft?.dirty && !draft?.isNew);
  const sourceScope = selectedPlan?.sourceScope ?? null;
  const planBlocked = Boolean(selectedPlan?.blockers.length);
  const canConfirmPlan = Boolean(authorized && draft && selectedFlow && !draft.isNew && !draft.dirty && draft.detail.publishedVersionId && !busy);
  const canStartRun = Boolean(canExecute && planConfirmed && selectedPlan && !planBlocked && (draftDirection !== "reverse" || selectedConfirmation?.sourceConsent));
  const flowList = useMemo(() => [...Object.values(drafts).filter(item => item.isNew).map(item => item.detail), ...flows], [drafts, flows]);

  const load = useCallback(async (quiet = false) => {
    const seq = ++request.current; if (!quiet) { setLoading(true); setError(""); }
    try { const value = await api.flowList(project.id, project.kind); if (seq !== request.current) return; setFlows(value); setError(""); setSelectedFlow(id => id && (value.some(flow => flow.id === id) || draftsRef.current[id]) ? id : value[0]?.id ?? null); }
    catch (e) { if (seq === request.current) setError(errorText(e)); }
    finally { if (seq === request.current) setLoading(false); }
  }, [project.id, project.kind]);
  const loadCapabilities = useCallback(async () => {
    const result = await Promise.allSettled([api.capabilities(project.id), modelCandidates(), sdkCliCandidates()]);
    const [capability, candidates, sdk] = result;
    if (capability.status === "fulfilled") setCap(capability.value); else setCap(null);
    if (candidates.status === "fulfilled") setModels(candidates.value); else setModels([]);
    if (sdk.status === "fulfilled") setClis(sdk.value); else setClis([]);
    setCapError(result.flatMap(item => item.status === "rejected" ? [errorText(item.reason)] : []).join("；"));
  }, [project.id]);
  useEffect(() => { void load(); void loadCapabilities(); return () => { request.current++; }; }, [load, loadCapabilities]);
  useEffect(() => { if (!active) return; void loadCapabilities(); const timer = window.setInterval(() => void load(true), 5000); return () => clearInterval(timer); }, [active, load, loadCapabilities]);
  useEffect(() => {
    if (!selectedFlow || draftsRef.current[selectedFlow]) { setDetailLoading(false); return; }
    const seq = ++detailRequest.current; setDetailLoading(true); setIssues([]); setSelectedNode(null);
    void api.flowGet(project.id, selectedFlow).then(detail => { if (seq !== detailRequest.current) return; setDrafts(old => ({ ...old, [detail.id]: { detail, dirty: false, isNew: false, history: [] } })); setSelectedNode(detail.definition.nodes[0]?.id ?? null); }).catch(e => { if (seq === detailRequest.current) setError(errorText(e)); }).finally(() => { if (seq === detailRequest.current) setDetailLoading(false); });
    return () => { detailRequest.current++; };
  }, [project.id, selectedFlow]);
  useEffect(() => { if (!root.current) return; const observer = new ResizeObserver(([entry]) => { setCompact(entry.contentRect.width < 980); setNarrow(entry.contentRect.width < 650); }); observer.observe(root.current); return () => observer.disconnect(); }, []);
  useEffect(() => {
    if (!drawer || !compact) return;
    const close = (event: KeyboardEvent) => { if (event.key === "Escape") { event.preventDefault(); setDrawer(false); if (selectedNode) canvas.current?.focus(selectedNode); } };
    window.addEventListener("keydown", close); return () => window.removeEventListener("keydown", close);
  }, [drawer, compact, selectedNode]);
  useEffect(() => {
    let ended = false; const stops: (() => void)[] = [];
    void listen<{ projectId: string; runId: string; status: string }>("orchestration-notification", event => {
      if (event.payload.projectId !== project.id) return;
      toast(`流程${statusLabels[event.payload.status] ?? event.payload.status}。可在运行记录查看详情。`, event.payload.status === "failed" ? "warn" : "info"); void load(true);
    }).then(stop => { if (ended) stop(); else stops.push(stop); }).catch(() => undefined);
    return () => { ended = true; stops.forEach(stop => stop()); };
  }, [project.id, load, toast]);

  const selectFlow = (id: string) => { setSelectedFlow(id); setIssues([]); const selected = drafts[id]?.detail ?? flows.find(flow => flow.id === id); if (selected?.direction) setDirection(selected.direction); setSelectedNode(drafts[id]?.detail.definition.nodes[0]?.id ?? null); setDrawer(false); };
  const invalidatePlan = (id: string | null | undefined) => {
    if (!id) return;
    setPlans(old => { const next = { ...old }; delete next[id]; return next; });
    setConfirmations(old => { const next = { ...old }; delete next[id]; return next; });
  };
  const updateDefinition = (next: FlowDefinition) => {
    if (!selectedFlow || !authorized) return;
    setDrafts(old => { const value = old[selectedFlow]; if (!value || JSON.stringify(next) === JSON.stringify(value.detail.definition)) return old; return { ...old, [selectedFlow]: { ...value, detail: { ...value.detail, definition: next }, dirty: true, history: [...value.history.slice(-29), clone(value.detail.definition)] } }; });
    invalidatePlan(selectedFlow);
    setIssues([]);
  };
  const updateName = (name: string) => { if (selectedFlow) { setDrafts(old => ({ ...old, [selectedFlow]: { ...old[selectedFlow], detail: { ...old[selectedFlow].detail, name }, dirty: true } })); invalidatePlan(selectedFlow); } };
  const selectNode = (id: string | null) => { setSelectedNode(id); if (id) setDrawer(true); };
  const adopt = (detail: FlowDetail, previousId = selectedFlow) => { setDrafts(old => { const next = { ...old }; if (previousId && previousId !== detail.id) delete next[previousId]; next[detail.id] = { detail, dirty: false, isNew: false, history: old[previousId ?? ""]?.history ?? [] }; return next; }); invalidatePlan(detail.id); setSelectedFlow(detail.id); setDirection(detail.direction); void load(true); };
  const save = async (): Promise<FlowDetail | null> => {
    if (!draft || !selectedFlow) return null;
    const problems = await api.flowValidate(draft.detail.definition); setIssues(problems);
    if (!draft.detail.name.trim()) { setError("请输入流程名称。"); return null; }
    if (problems.length) { setError("流程存在校验问题，请点击问题定位并修复后保存。"); if (problems[0].focus) selectNode(problems[0].focus); return null; }
    const detail = await api.flowSave({ projectId: project.id, scope: project.kind, id: draft.isNew ? null : draft.detail.id, name: draft.detail.name, description: draft.detail.description, revision: draft.isNew ? 0 : draft.detail.revision, definition: draft.detail.definition }); adopt(detail); return detail;
  };
  const operate = async (fn: () => Promise<void>) => {
    if (busyRef.current) return; busyRef.current = true; setBusy(true); setError("");
    try { await fn(); } catch (e) { const text = errorText(e); setError(text); try { const parsed: unknown = JSON.parse(text); if (Array.isArray(parsed)) setIssues(parsed as ValidationIssue[]); } catch { /* 保留原错误 */ } toast(text, "err"); }
    finally { busyRef.current = false; setBusy(false); }
  };
  const schedule = (flow: FlowSummary) => void operate(async () => { const detail = await api.flowSchedule(project.id, flow.id, !flow.enabled); setFlows(old => old.map(item => item.id === detail.id ? detail : item)); setDrafts(old => { const local = old[detail.id]; return local ? { ...old, [detail.id]: { ...local, detail: { ...local.detail, enabled: detail.enabled, nextRuns: detail.nextRuns } } } : old; }); toast(detail.enabled ? "定时调度已启用；仅在应用运行期间触发。" : "调度已暂停，历史运行保留。"); });
  const add = (kind: NodeKind) => { if (!definition) return; const node = newNode(kind, definition.nodes.length, models, clis, cap?.reviewClis ?? []); updateDefinition({ ...definition, nodes: [...definition.nodes, node] }); selectNode(node.id); };
  const remove = () => { if (!definition || !selectedNode) return; updateDefinition({ ...definition, nodes: definition.nodes.filter(node => node.id !== selectedNode), edges: definition.edges.filter(edge => edge.id !== selectedNode && edge.from !== selectedNode && edge.to !== selectedNode) }); setSelectedNode(null); };
  const undo = () => { if (!selectedFlow) return; setDrafts(old => { const value = old[selectedFlow], prior = value.history[value.history.length - 1]; return prior ? { ...old, [selectedFlow]: { ...value, detail: { ...value.detail, definition: prior }, history: value.history.slice(0, -1), dirty: true } } : old; }); invalidatePlan(selectedFlow); setIssues([]); };
  const createFlow = () => {
    const id = `local:${crypto.randomUUID()}`, definition = flowTemplate(template, models, clis, cap?.reviewClis ?? []);
    const detail: FlowDetail = { id, projectId: project.id, scope: project.kind, name: newName.trim(), description: "", revision: 0, enabled: false, publishedVersionId: null, versionNo: null, trigger: "manual", cron: null, nextRuns: [], lastStatus: null, lastStartedAt: null, updatedAt: Date.now(), direction: definition.direction ?? "forward", definition, publishedDefinition: null, draftPlanHash: "", publishedPlanHash: null };
    setDrafts(old => ({ ...old, [id]: { detail, dirty: true, isNew: true, history: [] } })); setSelectedFlow(id); setSelectedNode(definition.nodes[0]?.id ?? null); setCreate(false); setView("edit"); setIssues([]);
    setDirection(definition.direction ?? "forward");
  };
  const openNew = (next: FlowDirection | "blank" | "weekly" = direction) => { setTemplate(next); setNewName(project.kind === "work" || next === "weekly" ? "办公流程" : next === "reverse" ? "源码逆向编排" : next === "forward" ? "正向开发编排" : "新流程"); setCreate(true); };
  const insertAfter = (nodeId: string) => {
    if (!definition) return;
    const node = newNode("exec", definition.nodes.length, models, clis, cap?.reviewClis ?? []);
    node.title = "新执行节点";
    const outgoing = definition.edges.filter(edge => edge.from === nodeId);
    if (outgoing.length !== 1) {
      updateDefinition({ ...definition, nodes: [...definition.nodes, node] });
      selectNode(node.id);
      return;
    }
    const original = outgoing[0];
    const edges = definition.edges.map(edge => edge.id === original.id ? { ...edge, from: node.id } : edge);
    edges.push({ id: crypto.randomUUID(), from: nodeId, to: node.id, condition: null });
    updateDefinition({ ...definition, nodes: [...definition.nodes, node], edges });
    selectNode(node.id);
  };
  const setDependencies = (nodeId: string, upstreamIds: string[]) => {
    if (!definition) return;
    const existing = definition.edges.filter(edge => edge.to === nodeId);
    const kept = existing.filter(edge => upstreamIds.includes(edge.from));
    const additions = upstreamIds
      .filter(id => !existing.some(edge => edge.from === id))
      .map(id => ({ id: crypto.randomUUID(), from: id, to: nodeId, condition: null }));
    updateDefinition({ ...definition, edges: [...definition.edges.filter(edge => edge.to !== nodeId), ...kept, ...additions] });
  };
  const generateAiDraft = async () => {
    if (aiBusy) return;
    if (!aiProvider || !aiModel || !aiProtocol) {
      setAiError("请选择可用的规划模型。");
      return;
    }
    setAiBusy(true); setAiError("");
    try {
      const result = await api.aiDraft({
        projectId: project.id, direction, objective: aiObjective.trim(),
        providerId: aiProvider, modelId: aiModel, protocol: aiProtocol, maxNodes: aiMaxNodes,
      });
      const id = `local:${crypto.randomUUID()}`;
      const detail: FlowDetail = {
        id, projectId: project.id, scope: project.kind,
        name: direction === "reverse" ? "源码逆向编排 · AI 草案" : "正向开发编排 · AI 草案",
        description: result.summary, revision: 0, enabled: false, publishedVersionId: null, versionNo: null,
        trigger: "manual", cron: null, nextRuns: [], lastStatus: null, lastStartedAt: null, updatedAt: Date.now(),
        direction: result.definition.direction ?? direction, definition: result.definition, publishedDefinition: null,
        draftPlanHash: "", publishedPlanHash: null,
      };
      setDrafts(old => ({ ...old, [id]: { detail, dirty: true, isNew: true, history: [] } }));
      setSelectedFlow(id); setDirection(detail.direction); setSelectedNode(result.definition.nodes[0]?.id ?? null);
      setView("edit"); setIssues([]); setAiOpen(false);
      toast(`AI 已生成 ${result.definition.nodes.length} 个节点的草稿；尚未保存、发布或运行。`);
    } catch (error) {
      const text = errorText(error);
      setAiError(text); toast(text, "err");
    } finally {
      setAiBusy(false);
    }
  };
  const confirmPlan = () => void operate(async () => {
    if (!draft || !selectedFlow) return;
    if (draft.isNew || draft.dirty || !draft.detail.publishedVersionId) {
      throw new Error("请先保存并发布当前草稿，再确认执行计划。");
    }
    const prepared = await api.planPrepare(project.id, draft.detail.id);
    setPlans(old => ({ ...old, [draft.detail.id]: prepared }));
    if (prepared.planHash !== draft.detail.publishedPlanHash) {
      throw new Error("PLAN_NOT_CONFIRMED：服务端返回的计划 hash 与当前发布版本不一致，请重新载入。");
    }
    setConfirmations(old => ({ ...old, [draft.detail.id]: { planHash: prepared.planHash, sourceConsent: false } }));
    toast(prepared.blockers.length ? `计划已生成，但有 ${prepared.blockers.length} 项阻塞；暂不能开始。` : "计划已确认；请核对执行目标与源码范围。");
  });
  const changeSourceConsent = (checked: boolean) => {
    if (!selectedFlow) return;
    setConfirmations(old => {
      const current = old[selectedFlow];
      return current ? { ...old, [selectedFlow]: { ...current, sourceConsent: checked } } : old;
    });
  };
  const startRun = () => void operate(async () => {
    if (!draft || !selectedFlow || !selectedPlan || !selectedConfirmation) return;
    if (!planConfirmed) throw new Error("PLAN_NOT_CONFIRMED：计划未确认或已修改，请重新确认。");
    if (selectedPlan.blockers.length) throw new Error(selectedPlan.blockers.join("；"));
    if (draft.detail.direction === "reverse" && !selectedConfirmation.sourceConsent) throw new Error("请先勾选源码发送确认。");
    const run = await api.runNow(project.id, draft.detail.id, crypto.randomUUID(), selectedPlan.planHash, selectedPlan.sourceScope?.manifestHash ?? null, selectedConfirmation.sourceConsent);
    invalidatePlan(selectedFlow);
    setRunId(run.id); setView("run");
    toast("已按确认计划创建运行；执行记录进入运行视图。");
  });
  const currentNode = definition?.nodes.find(node => node.id === selectedNode) ?? null, currentEdge = definition?.edges.find(edge => edge.id === selectedNode) ?? null;
  const closeDrawer = () => { setDrawer(false); if (selectedNode) canvas.current?.focus(selectedNode); };
  const openAuthDialog = () => { setAuthReason(""); setAuthError(""); setAuth(true); };
  const openAiDialog = () => {
    setAiError("");
    if (!aiObjective.trim()) setAiObjective(direction === "reverse" ? "识别现有源码中的业务能力、证据与未知项，产出可人工确认的需求候选。" : "按已确认需求完成实现、验证、文档同步与交叉评审。");
    setAiOpen(true);
  };
  const planStatusLabel = !draft ? "" : draft.isNew ? "草稿 · 未保存" : draft.dirty ? "有未确认修改" : planConfirmed ? "计划已确认" : selectedPlan ? "计划已生成 · 待确认" : draft.detail.publishedVersionId ? "已发布 · 待确认" : "未发布";
  const planTone = draft ? (draft.isNew || draft.dirty ? "invalid" : planConfirmed ? "confirmed" : "") : "";
  const planHashText = selectedPlan?.planHash ?? draft?.detail.publishedPlanHash ?? draft?.detail.draftPlanHash ?? "";
  const executorRows = selectedPlan ? Object.entries(selectedPlan.executors.reduce<Record<string, number>>((acc, row) => { const key = `${row.cli}${row.model ? ` / ${row.model}` : ""}`; acc[key] = (acc[key] ?? 0) + 1; return acc; }, {})).map(([key, count]) => `${key} × ${count}`) : [];

  return <div className={`orch-panel ${compact ? "compact" : ""} ${narrow ? "narrow" : ""}`} ref={root} data-ui-version="UI-CR136-v1" data-testid="orchestration-panel">
    <div className="orch-top"><h2>编排</h2>{project.kind === "code" && <div className="orch-direction-switch" role="group" aria-label="编排方向"><button className={direction === "forward" ? "on" : ""} aria-pressed={direction === "forward"} onClick={() => { setDirection("forward"); setTemplate("forward"); }}>正向</button><button className={direction === "reverse" ? "on" : ""} aria-pressed={direction === "reverse"} onClick={() => { setDirection("reverse"); setTemplate("reverse"); }}>逆向</button></div>}<div className="orch-view-switch" role="group" aria-label="编排视图"><button className={view === "edit" ? "on" : ""} onClick={() => setView("edit")}>流程</button><button className={view === "run" ? "on" : ""} onClick={() => setView("run")}>运行</button></div><span className="orch-spacer" /><div className={`orch-auth-control ${authClass}`} role="group" aria-label="项目编排授权" title={!authLoaded ? "正在读取授权状态" : authorized ? "编排执行默认已授权；撤销后阻止新的执行" : "编排执行已撤销；授权后恢复"}><span className="orch-auth-state"><span className="orch-auth-dot" aria-hidden="true" />{!authLoaded ? "读取授权…" : authorized ? "已授权" : "未授权"}</span><button className="orch-btn" disabled={!authLoaded} onClick={openAuthDialog}>{!authLoaded ? "授权…" : authorized ? "撤销授权" : "授权执行"}</button></div><button className="orch-btn ghost" onClick={() => { void load(); void loadCapabilities(); }}>刷新</button></div>
    {view === "run" ? <RunView projectId={project.id} flows={flows} initialFlowId={selectedFlow?.startsWith("local:") ? null : selectedFlow} initialRunId={runId} authorized={authorized} active={active} /> : <div className="orch-editor" ref={editor}>
      <aside className="orch-list-col" style={narrow ? undefined : listPane.style}>
        <div className="orch-list-head"><h3>流程</h3><button className="orch-btn primary" onClick={() => openNew()} disabled={busy}>＋ 新建</button></div>
        <button className="orch-btn" disabled={busy} onClick={() => openNew("weekly")}>从周报模板新建</button>
        <button className="orch-btn orch-ai-entry" disabled={busy || !canExecute} title={!canExecute ? blockers.join("；") : "只生成可编辑草稿，不启动任务"} onClick={openAiDialog}>AI 生成编排</button>
        <div className="orch-flow-list" aria-label="流程列表">
          {loading ? <p className="orch-hint" role="status">读取流程…</p> : error && !flowList.length ? <div className="orch-empty"><b>无法读取流程</b><p>{error}</p><button className="orch-btn" onClick={() => void load()}>重试</button></div> : !flowList.length ? <div className="orch-empty"><b>还没有流程</b><p>新建流程，或从周报模板开始。</p><button className="orch-btn" onClick={() => openNew()}>新建流程</button></div> : flowList.map(flow => <div className={`orch-flow-card ${selectedFlow === flow.id ? "on" : ""}`} key={flow.id}>
            <button className="orch-flow-select" onClick={() => selectFlow(flow.id)} aria-pressed={selectedFlow === flow.id}><h3>{drafts[flow.id]?.detail.name ?? flow.name}<span className={`orch-pill ${flow.enabled ? "ok" : "idle"}`}>{flow.enabled ? "启用" : "暂停"}</span>{drafts[flow.id]?.dirty && <span title="未保存草稿" className="orch-dirty">●</span>}</h3><div className="orch-flow-meta"><span className={`orch-pill ${flow.direction === "reverse" ? "reverse" : "forward"}`}>{flow.direction === "reverse" ? "逆向" : "正向"}</span><span className={`orch-pill ${flow.trigger === "cron" ? "cron" : ""}`}>{flow.trigger === "cron" ? `cron ${flow.cron}` : "手动触发"}</span><span className={`orch-pill ${flow.lastStatus === "succeeded" ? "ok" : flow.lastStatus === "failed" ? "err" : "idle"}`}>上次 {flow.lastStatus ? statusLabels[flow.lastStatus] ?? flow.lastStatus : "尚未运行"}</span></div></button>
            <div className="orch-flow-meta orch-flow-times"><span>上次：{flowDateTime(flow.lastStartedAt)}</span><span>{flow.enabled ? "下次" : "预览"}：{flow.nextRuns.length ? flowDateTime(flow.nextRuns[0]) : "—"}</span>{flow.trigger === "cron" && flow.publishedVersionId && <button className="orch-btn ghost" disabled={busy || (!flow.enabled && !canExecute)} aria-label={flow.enabled ? "暂停调度" : "启用调度"} title={!canExecute && !flow.enabled ? blockers.join("；") : flow.enabled ? "定时调度已启用" : "定时调度已暂停"} onClick={() => schedule(flow)}>{flow.enabled ? "暂停" : "恢复"}</button>}</div>
          </div>)}
        </div>
        {!narrow && <ResizeHandle pane={listPane} label="流程列表" />}
      </aside>
      <main className="orch-main">
        {blockers.length > 0 && <div className="orch-banner"><div>{blockers.map((reason, index) => <div key={index}>{reason}</div>)}</div><button className="orch-btn" onClick={() => setSettingsOpen(true)}>前往设置</button></div>}
        {error && flowList.length > 0 && <div className="orch-banner" role="alert">{error}</div>}
        {detailLoading ? <div className="orch-empty" role="status">读取流程详情…</div> : !draft || !definition ? <div className="orch-empty"><b>选择或新建流程</b><p>在画布编排节点，并查看真实运行记录。</p><button className="orch-btn primary" onClick={() => openNew()}>新建流程</button></div> : <>
          <div className={`orch-plan-strip ${planTone}`} aria-live="polite">
            <div className="orch-plan-strip-main"><span className="orch-plan-status">{planStatusLabel}</span><strong>{draft.isNew ? "尚未保存或发布" : `${definition.nodes.length} 个节点 · ${draftDirection === "reverse" ? "源码逆向" : "正向开发"}`}</strong><span className="orch-hint">{draftDirection === "reverse" ? "确认计划与源码发送分离；确认不会启动任务。" : "确认计划后才可开始；修改、保存或发布都会使确认失效。"}</span></div>
            <div className="orch-plan-actions"><button className="orch-btn" disabled={busy || !canExecute} title={!canExecute ? blockers.join("；") : "只生成可编辑草稿"} onClick={openAiDialog}>AI 生成编排</button><button className="orch-btn primary" disabled={!canConfirmPlan} title={!canConfirmPlan ? "请先保存并发布，且确保当前没有未保存修改" : "服务端重新计算计划 hash"} onClick={confirmPlan}>{planConfirmed ? "重新确认计划" : "确认计划"}</button></div>
          </div>
          <div className="orch-canvas-bar"><input className="orch-flow-name" aria-label="流程名称" value={draft.detail.name} disabled={!authorized || busy} maxLength={100} onChange={e => updateName(e.target.value)} /><span className="orch-hint">{draft.isNew ? "未保存" : `草稿 r${draft.detail.revision}`} · {draft.detail.versionNo ? `已发布 v${draft.detail.versionNo}` : "未发布"}{draft.dirty ? " · 有更改" : ""}</span><span className="orch-spacer" />
            <button className="orch-btn" disabled={busy || !authorized} onClick={() => void operate(async () => { if (await save()) toast("草稿已保存。"); })}>{issues.length ? "修复后保存" : "保存"}</button>
            <button className="orch-btn primary" disabled={busy || !authorized} onClick={() => void operate(async () => { const saved = draft.dirty || draft.isNew ? await save() : draft.detail; if (!saved) return; const published = await api.flowPublish(project.id, saved.id, saved.revision); adopt(published, saved.id); toast(`已发布 v${published.versionNo}；已有运行仍使用原版本。`); })}>发布</button>
            <button className="orch-btn primary" disabled={busy || !canStartRun} title={!canExecute ? blockers.join("；") : !planConfirmed ? "请先确认计划" : planBlocked ? selectedPlan?.blockers.join("；") : draftDirection === "reverse" && !selectedConfirmation?.sourceConsent ? "请先勾选源码发送确认" : "按已确认计划创建运行"} onClick={startRun}>{draftDirection === "reverse" ? "开始逆向" : "开始执行"}</button>
          </div>
          <div className="orch-canvas-tools">{(Object.keys(nodeLabels) as NodeKind[]).map(kind => <button className="orch-btn" key={kind} disabled={!authorized || busy || kind === "exec" && !canExecute || kind === "review" && (!canExecute || !reviewReady)} title={kind === "exec" && !canExecute ? blockers.join("；") : kind === "review" && !reviewReady ? "没有已核实工具隔离的评审 CLI" : ""} onClick={() => add(kind)}>＋ {nodeLabels[kind]}</button>)}<button className="orch-btn" disabled={!authorized || busy || !draft.history.length} onClick={undo}>撤销</button><button className="orch-btn" aria-label="删除" disabled={!authorized || busy || !selectedNode} onClick={remove}>删除选中</button><button className="orch-btn" disabled={!authorized || busy || definition.nodes.length < 2} onClick={() => { setFrom(currentNode?.id ?? definition.nodes[0]?.id ?? ""); setTo(definition.nodes.find(node => node.id !== currentNode?.id)?.id ?? ""); setCondition(""); setConnect(true); }}>连线</button><button className="orch-btn" onClick={() => canvas.current?.zoom("fit")}>适应画布</button><button className="orch-btn" aria-label="缩小画布" onClick={() => canvas.current?.zoom("out")}>−</button><button className="orch-btn" aria-label="放大画布" onClick={() => canvas.current?.zoom("in")}>＋</button>{compact && <button className="orch-btn" disabled={!selectedNode} onClick={() => setDrawer(true)}>属性</button>}</div>
          {!!issues.length && <div className="orch-validation" role="alert"><b>校验问题（{issues.length}）</b>{issues.map((issue, index) => <button key={`${issue.code}:${index}`} onClick={() => { if (issue.focus) { selectNode(issue.focus); canvas.current?.focus(issue.focus); } }}>{issue.message}</button>)}</div>}
          <div className="orch-canvas-wrap"><FlowCanvas key={draft.detail.id} ref={canvas} definition={definition} selected={selectedNode} onSelect={selectNode} onChange={updateDefinition} readonly={!authorized || busy} issues={issues} onInsertAfter={insertAfter} /></div>
          {selectedPlan && !!selectedPlan.blockers.length && <div className="orch-plan-blockers" role="alert"><b>确认前仍有阻塞</b>{selectedPlan.blockers.map((reason, index) => <span key={index}>{reason}</span>)}</div>}
          {selectedPlan && planConfirmed && draftDirection === "reverse" && selectedPlan.sourceScope && <div className="orch-send-confirm">
            <div className="orch-send-copy"><b>源码发送确认</b><p>本次允许 {selectedPlan.sourceScope.fileCount.toLocaleString()} 个源码文件，共 {Math.round(selectedPlan.sourceScope.totalBytes / 1024).toLocaleString()} KiB；排除 {selectedPlan.sourceScope.excludedDirs.slice(0, 6).join("、")}{selectedPlan.sourceScope.excludedDirs.length > 6 ? " 等" : ""}。服务端开始前会重新计算范围 hash。</p></div>
            <div className="orch-send-targets" aria-label="源码发送目标">{executorRows.map(row => <span key={row}>{row}</span>)}</div>
            <label className="orch-send-consent"><input type="checkbox" checked={selectedConfirmation?.sourceConsent ?? false} onChange={event => changeSourceConsent(event.currentTarget.checked)} />我确认向所示目标发送本次允许的源码</label>
          </div>}
          <div className="orch-plan-footer"><span className="orch-plan-hash" title={planHashText}>plan: {planHashText ? `${planHashText.replace(/^sha256:/, "").slice(0, 18)}…` : "未生成"}</span><span>执行器：{executorRows.length ? executorRows.join(" · ") : "确认计划后显示"}</span><span className="orch-spacer" /><span>{selectedPlan ? (planConfirmed ? "计划已冻结 · 未执行" : "计划待确认 · 未执行") : "尚未确认"}</span></div>
        </>}
      </main>
      {definition && <aside className={`orch-inspector ${compact ? "drawer" : ""} ${drawer ? "open" : ""}`} style={compact ? undefined : inspectorPane.style} aria-label="节点属性" hidden={compact && !drawer}>
        {compact ? <button className="orch-btn orch-inspector-close" onClick={closeDrawer}>关闭属性</button> : <ResizeHandle pane={inspectorPane} label="节点属性" />}
        <NodeInspector projectId={project.id} scope={project.kind} node={currentNode} edge={currentEdge} definition={definition} onChange={node => updateDefinition({ ...definition, nodes: definition.nodes.map(item => item.id === node.id ? node : item) })} onEdgeChange={edge => updateDefinition({ ...definition, edges: definition.edges.map(item => item.id === edge.id ? edge : item) })} onDependenciesChange={setDependencies} disabled={!authorized || busy} models={models} clis={clis} reviewClis={cap?.reviewClis ?? []} issues={issues} />
      </aside>}
    </div>}
    {create && <Modal title="新建编排草稿" onClose={() => setCreate(false)} width={460} footer={<><button className="orch-btn" onClick={() => setCreate(false)}>取消</button><button className="orch-btn primary" disabled={!newName.trim() || template === "weekly" && (!canExecute || !reviewReady)} onClick={createFlow}>创建草稿</button></>}><div className="orch-dialog-content"><div className="orch-field"><label htmlFor="orch-new-name">流程名称</label><input id="orch-new-name" autoFocus value={newName} maxLength={100} onChange={e => setNewName(e.target.value)} /></div><div className="orch-field"><label htmlFor="orch-template">方向预设</label><select id="orch-template" value={template} onChange={e => setTemplate(e.target.value as "blank" | "weekly" | FlowDirection)}><option value="blank">空白流程</option><option value="forward">正向：需求快照 → 实现 → 验证 → 同步 → 人工验收</option><option value="reverse">逆向：源码范围 → 并行调研 → 合并 → 评审 → 人工接入</option><option value="weekly" disabled={!canExecute || !reviewReady}>周报：资料汇总 → 评审 → 成果草稿</option></select></div><p className="orch-hint">模板只创建可编辑的节点、CLI、模型与连线，不保存、不发布、不执行。AI 生成走独立入口。</p>{(!canExecute || !reviewReady) && <p className="orch-error">周报模板需要项目执行授权、可用模型与受限评审 CLI。</p>}</div></Modal>}
    {aiOpen && <Modal title="AI 生成编排草稿" onClose={() => { if (!aiBusy) setAiOpen(false); }} width={560} footer={<><button className="orch-btn" disabled={aiBusy} onClick={() => setAiOpen(false)}>取消</button><button className="orch-btn primary" disabled={aiBusy || !aiProvider || !aiModel || models.length === 0} onClick={() => void generateAiDraft()}>{aiBusy ? "规划中…" : "生成草稿"}</button></>}><div className="orch-dialog-content">
      <div className="orch-ai-boundary"><b>只生成草稿，不执行</b><p>规划模型只读取项目元数据、CLI／模型能力和源码路径摘要，不读取源码正文；生成、保存、发布都不会启动 CLI 或创建运行。</p></div>
      <div className="orch-field"><label>编排方向</label><div className="orch-ai-direction" role="group" aria-label="AI 编排方向"><button type="button" className={direction === "forward" ? "on" : ""} onClick={() => setDirection("forward")}>正向开发</button><button type="button" className={direction === "reverse" ? "on" : ""} onClick={() => setDirection("reverse")}>源码逆向</button></div><span className="orch-hint">方向只换预设节点、输入范围、默认权限和输出契约；共用同一编排器与运行账本。</span></div>
      <div className="orch-field"><label htmlFor="orch-ai-objective">本次目标（可选）</label><textarea id="orch-ai-objective" rows={3} value={aiObjective} onChange={event => setAiObjective(event.currentTarget.value)} maxLength={4000} /></div>
      <div className="orch-field"><label htmlFor="orch-ai-model">规划模型</label><select id="orch-ai-model" value={`${aiProvider}|${aiModel}|${aiProtocol}`} onChange={event => { const [providerId, modelId, protocol] = event.currentTarget.value.split("|"); setAiProvider(providerId); setAiModel(modelId); setAiProtocol(protocol); }} disabled={models.length === 0}>{models.map(model => <option key={`${model.providerId}:${model.modelId}:${model.protocol}:${model.modelRowId}`} value={`${model.providerId}|${model.modelId}|${model.protocol}`}>{model.protocol} · {model.providerName} / {model.displayName || model.modelId}</option>)}</select><span className="orch-hint">规划模型不获得工具权限，不执行节点；执行节点 CLI 由生成后的草稿决定，仍可修改。</span></div>
      <div className="orch-field"><label htmlFor="orch-ai-limit">节点上限</label><select id="orch-ai-limit" value={aiMaxNodes} onChange={event => setAiMaxNodes(Number(event.currentTarget.value))}><option value={5}>最小 · 最多 5 个</option><option value={9}>标准 · 最多 9 个</option><option value={12}>深度 · 最多 12 个</option></select></div>
      {models.length === 0 && <p className="orch-error">没有可用模型；请到设置 → 模型管理配置供应商、密钥与模型。</p>}
      {aiError && <p className="orch-error" role="alert">{aiError}</p>}
      <p className="orch-hint">若无可用 CLI、模型路由或真实规划模型，生成会直接失败；不会用规则草稿冒充 AI，也不会静默切换 CLI。</p>
    </div></Modal>}
    {auth && <Modal title={authorized ? "撤销项目编排授权" : "授权项目编排执行"} onClose={() => setAuth(false)} width={480} footer={<><button className="orch-btn" disabled={busy} onClick={() => setAuth(false)}>取消</button><button className="orch-btn primary" disabled={busy || !authReason.trim()} onClick={() => void operate(async () => { try { const next = await api.authorize(project.id, !authorized, authReason.trim()); setCap(next); setAuth(false); void loadCapabilities(); toast(next.authorized ? "本项目编排执行已授权。" : "本项目编排执行授权已撤销。"); } catch (e) { setAuthError(errorText(e)); throw e; } })}>{authorized ? "确认撤销" : "确认授权"}</button></>}><div className="orch-dialog-content"><p>项目：<b>{project.name}</b></p><p className="orch-path">范围：{cap?.root || project.rootUri}</p><p>{authorized ? "本项目默认已授权编排执行。撤销后阻止新的手动与 cron 执行；正在进行的运行可在运行记录中停止；历史记录保留，可随时重新授权。" : "本项目编排执行当前已撤销。授权后允许已发布流程按手动或 cron 触发。CLI 按节点已选权限执行，授权不会扩大文件范围或升级 CLI 权限。"}</p><p>仅在应用运行期间触发；模型费用由本机已配置供应商产生。费用未上报时显示未知。</p><div className="orch-field"><label htmlFor="orch-auth-reason">{authorized ? "撤销" : "授权"}理由（必填）</label><textarea id="orch-auth-reason" autoFocus value={authReason} onChange={e => setAuthReason(e.target.value)} rows={3} /></div>{authError && <p className="orch-error" role="alert">{authError}</p>}</div></Modal>}
    {connect && definition && <Modal title="连接节点" onClose={() => setConnect(false)} width={440} footer={<><button className="orch-btn" onClick={() => setConnect(false)}>取消</button><button className="orch-btn primary" disabled={!from || !to || from === to || definition.edges.some(edge => edge.from === from && edge.to === to) || definition.nodes.find(node => node.id === from)?.type === "branch" && !condition} onClick={() => { const edge = { id: crypto.randomUUID(), from, to, condition: definition.nodes.find(node => node.id === from)?.type === "branch" ? condition : null }; updateDefinition({ ...definition, edges: [...definition.edges, edge] }); setConnect(false); selectNode(edge.id); }}>连接</button></>}><div className="orch-dialog-content"><div className="orch-field"><label htmlFor="orch-from">上游节点</label><select id="orch-from" value={from} onChange={e => setFrom(e.target.value)}>{definition.nodes.map(node => <option key={node.id} value={node.id}>{node.title}</option>)}</select></div><div className="orch-field"><label htmlFor="orch-to">下游节点</label><select id="orch-to" value={to} onChange={e => setTo(e.target.value)}>{definition.nodes.map(node => <option key={node.id} value={node.id}>{node.title}</option>)}</select></div>{definition.nodes.find(node => node.id === from)?.type === "branch" && <div className="orch-field"><label htmlFor="orch-condition">分支条件</label><select id="orch-condition" value={condition} onChange={e => setCondition(e.target.value)}><option value="">请选择</option><option value="true">条件成立</option><option value="false">否则</option></select></div>}<p className="orch-hint">保存时检查环、不可达节点和分支条件；禁止自身连接或重复连接。</p></div></Modal>}
  </div>;
}
