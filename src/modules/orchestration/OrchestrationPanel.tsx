import { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState, type ComponentType, type ReactNode } from "react";
import { listen } from "@tauri-apps/api/event";
import type { Project } from "@/api";
import { Icon } from "@/components/icons";
import { LoadingCaption, Modal, useDelayedFlag, useToast } from "@/components/ui";
import { useApp } from "@/store/app";
import type { FlowViewport } from "./FlowCanvas";
import { NodeConfigDrawer } from "./NodeConfigDrawer";
import { removeFromFlow } from "./flow-edit";
import { FlowDesigner, type FlowDesignerHandle } from "./designer/FlowDesigner";
import { applySavedDraft, changedDraft, discardDraft, draftSaveInput, savedDraft, undoDraft, type FlowDraft } from "./draft-save";
import { RunView } from "./RunView";
import { flowTemplate, newNode, refactorAssessmentExecutors, refactorAssessmentTemplateDescription, reverseTemplateDescription, type FlowTemplate } from "./templates";
import { TemplateManager } from "./TemplateManager";
import type { TemplateEditorState } from "./TemplateFlowEditor";
import type { OrchestrationTemplateSummary, TemplateScope } from "./types";
import { readRequirementSource } from "./requirement-source";
import * as api from "./api";
import type { Capabilities, DefaultTemplateInput, FlowDetail, FlowDirection, FlowSummary, InsertableKind, RunDetail, ValidationIssue } from "./types";
import { flowDateTime, isActive, isRefactorAssessmentFlow, statusLabels } from "./types";
import "./orchestration.css";
import "./cr143.css";
import "./cr213.css";
import "./cr220.css";
import "./cr232.css";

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
const templateOptions: Array<[FlowTemplate, string, string]> = [["forward", "正向", "从目标到结果"], ["reverse", "逆向", "从源码生成待审需求；逐项增补，不覆盖本地修改"], ["refactor-assessment", "重构前重大问题分析", refactorAssessmentTemplateDescription], ["blank", "空白", "自由搭建流程"]];
/* CR-220：这三个原本就以全局模板身份存在（之前没有模板管理入口才被单列为内置）；首次使用时写入全局模板行，之后与其它全局模板完全一样可查看/编辑/复制/删除。 */
const defaultGlobalTemplates: Array<{ key: string; template: Exclude<FlowTemplate, "blank">; name: string; description: string }> = [
  { key: "forward", template: "forward", name: "正向开发", description: "从目标到结果：理解需求、实现任务、验证结果与评审。" },
  { key: "reverse", template: "reverse", name: "逆向整理", description: "从现有代码梳理业务需求与设计：六步取证、双向评审。" },
  { key: "refactor-assessment", template: "refactor-assessment", name: "重构前重大问题分析", description: "分析业务流程与规则的重大问题，先交完整报告再非阻断评分，不修改代码。" },
];
function TemplateIcon({ size = 16 }: { size?: number }) {
  return <svg className="cr220-tpl-icon" viewBox="0 0 24 24" width={size} height={size} fill="none" stroke="currentColor" strokeWidth={1.6} strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
    <path d="M7.6 7.4 L10.2 3.2 L20.2 6.8 L17.4 14.5" />
    <rect x="4.8" y="8.2" width="12.2" height="12.2" rx="0.6" />
    <path d="M10.9 10.7 L14.3 14.3 L10.9 17.9 L7.5 14.3 Z" />
  </svg>;
}

export function OrchestrationPanel({ project: requestedProject, active = true, runFocus, entry, requirementAdapter, legacyItems = [], legacyDetail, legacyFocus, legacyFocusNonce }: Props) {
  const toast = useToast(), { setSettingsOpen } = useApp();
  const [heldProject, setHeldProject] = useState(requestedProject);
  const requestedProjectRef = useRef(requestedProject); requestedProjectRef.current = requestedProject;
  const project = heldProject.id === requestedProject.id ? requestedProject : heldProject;
  const [templateNavigationVersion, setTemplateNavigationVersion] = useState(0);
  const [flows, setFlows] = useState<FlowSummary[]>([]), [drafts, setDrafts] = useState<Record<string, FlowDraft>>({});
  const draftsRef = useRef(drafts); draftsRef.current = drafts;
  const [selected, setSelected] = useState<string | null>(null), [legacySelected, setLegacySelected] = useState<string | null>(null);
  const [loading, setLoading] = useState(true), [detailLoading, setDetailLoading] = useState(false), [error, setError] = useState("");
  const [cap, setCap] = useState<Capabilities | null>(null), [capError, setCapError] = useState("");
  const [view, setView] = useState<"edit" | "run">("edit"), [runId, setRunId] = useState<string | null>(null), [runViewNonce, setRunViewNonce] = useState(0);
  const [currentRun, setCurrentRun] = useState<RunDetail | null>(null);
  /* CR-227：启动/重试返回的轻量运行详情，直接交给运行详情首屏渲染，避免进入详情后重新拉取。 */
  const [pendingRun, setPendingRun] = useState<RunDetail | null>(null);
  const [sessionOpen, setSessionOpen] = useState(false), [search, setSearch] = useState("");
  const [busy, setBusy] = useState(false), busyRef = useRef(false);
  const [nodeId, setNodeId] = useState<string | null>(null), [advancedId, setAdvancedId] = useState<string | null>(null), [issues, setIssues] = useState<ValidationIssue[]>([]);
  const [discardOpen, setDiscardOpen] = useState(false), [savePauseOpen, setSavePauseOpen] = useState(false);
  const [createOpen, setCreateOpen] = useState(false), [newName, setNewName] = useState("新任务"), [template, setTemplate] = useState<string>("");
  const [section, setSection] = useState<"tasks" | "templates">("tasks");
  const templateEditorState = useRef<TemplateEditorState | null>(null);
  const updateTemplateEditorState = useCallback((state: TemplateEditorState | null) => {
    const previous = templateEditorState.current;
    templateEditorState.current = state;
    if (!!previous !== !!state || previous?.busy !== state?.busy) setTemplateNavigationVersion(value => value + 1);
  }, []);
  useEffect(() => {
    if (requestedProject.id === heldProject.id) return;
    const editor = templateEditorState.current;
    if (editor?.busy) return;
    const apply = () => setHeldProject(requestedProjectRef.current);
    if (editor) editor.requestLeave(apply);
    else apply();
  }, [requestedProject.id, heldProject.id, templateNavigationVersion]);
  const changeSection = (next: "tasks" | "templates") => {
    const editor = templateEditorState.current;
    if (section === "templates" && editor) { editor.requestLeave(); return; }
    setSection(next); setRowMenu(null);
  };
  const [templates, setTemplates] = useState<OrchestrationTemplateSummary[]>([]), [templatesLoading, setTemplatesLoading] = useState(false), [templatesError, setTemplatesError] = useState("");
  const [rowMenu, setRowMenu] = useState<string | null>(null);
  const [deleteFlowTarget, setDeleteFlowTarget] = useState<FlowSummary | null>(null), [flowOpError, setFlowOpError] = useState("");
  const [taskTemplate, setTaskTemplate] = useState<{ name: string; description: string; scope: TemplateScope; definition: import("./types").FlowDefinition; error: string } | null>(null);
  const [requirement, setRequirement] = useState<RequirementScope | null>(null), [createError, setCreateError] = useState("");
  const [recheckRequired, setRecheckRequired] = useState(false);
  const canvas = useRef<FlowDesignerHandle>(null), editorViewport = useRef<FlowViewport | null>(null);
  const titleInputRef = useRef<HTMLInputElement>(null), templateSeedAttempted = useRef(false);
  const [titleWidth, setTitleWidth] = useState<number | null>(null);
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
  const loadTemplates = useCallback(async () => {
    const requestProject = project.id;
    setTemplatesLoading(true); setTemplatesError("");
    try {
      const list = await api.templateList(project.id);
      if (projectRef.current === requestProject) setTemplates(list);
    } catch (cause) {
      if (projectRef.current === requestProject) setTemplatesError(errorText(cause));
    } finally {
      if (projectRef.current === requestProject) setTemplatesLoading(false);
    }
  }, [project.id]);
  useEffect(() => {
    projectEpoch.current++; selectionEpoch.current++; focusedFlow.current = null; busyRef.current = false; setBusy(false);
    patchDrafts(() => ({})); setSelected(null); setLegacySelected(null); setNodeId(null); setAdvancedId(null); setDiscardOpen(false); setSavePauseOpen(false); setView("edit"); setCap(null); setCapError(""); capabilityRequest.current++;
    setRunId(null); setCurrentRun(null); setPendingRun(null); setSessionOpen(false); setSearch(""); setIssues([]);
    setSection("tasks"); setTemplates([]); setTemplatesError(""); setRowMenu(null); setDeleteFlowTarget(null); setFlowOpError(""); setTaskTemplate(null);
    pendingSaves.current.clear(); runRequests.current.clear(); editorViewport.current = null;
    /* CR-190：执行能力统一由 active effect 触发，避免挂载时重复请求。 */
    void load();
    return () => { listRequest.current++; detailRequest.current++; };
  }, [load, loadCapabilities, patchDrafts]);
  useEffect(() => {
    if (!active) return;
    void loadCapabilities();
    void loadTemplates();
    const timer = window.setInterval(() => void load(true), 5000);
    return () => clearInterval(timer);
  }, [active, load, loadCapabilities, loadTemplates]);
  useEffect(() => {
    if (!active || templateSeedAttempted.current) return;
    if (!cap && !capError) return;
    templateSeedAttempted.current = true;
    const requestProject = project.id;
    const defaults: DefaultTemplateInput[] = defaultGlobalTemplates.map(item => ({
      key: item.key, name: item.name, description: item.description,
      definition: flowTemplate(item.template, [], [], cap?.reviewClis ?? [], cap?.executors ?? []),
    }));
    void api.templateSeedDefaults(defaults).then(seeded => {
      if (projectRef.current === requestProject && seeded) void loadTemplates();
    }).catch(cause => {
      if (projectRef.current === requestProject) setTemplatesError(errorText(cause));
    });
  }, [active, cap, capError, loadTemplates, project.id]);
  useEffect(() => {
    if (!rowMenu) return;
    const close = (event: MouseEvent) => {
      const target = event.target as HTMLElement | null;
      if (!target?.closest(".orch213-row-menu") && !target?.closest(".orch213-task-more")) setRowMenu(null);
    };
    const key = (event: KeyboardEvent) => { if (event.key === "Escape") setRowMenu(null); };
    document.addEventListener("mousedown", close);
    document.addEventListener("keydown", key);
    return () => { document.removeEventListener("mousedown", close); document.removeEventListener("keydown", key); };
  }, [rowMenu]);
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
    setPendingRun(null);
    setView(runFocus.runId ? "run" : "edit"); setCurrentRun(null); setNodeId(null); setAdvancedId(null); setSessionOpen(false); setCreateOpen(false); setIssues([]); setError("");
  }, [project.id, runFocus?.flowId, runFocus?.runId, runFocus?.nonce]);
  useEffect(() => {
    if (!legacyFocus) return;
    focusedFlow.current = null; selectionEpoch.current++;
    setLegacySelected(legacyFocus); setCreateOpen(false); setNodeId(null); setAdvancedId(null); setSessionOpen(false);
  }, [project.id, legacyFocus, legacyFocusNonce]);
  useEffect(() => {
    if (!entry || !active || handledEntry.current === entry.nonce) return;
    handledEntry.current = entry.nonce;
    setTemplate(entry.template === "blank" ? "" : entry.template ?? entry.direction); setCreateOpen(true); setCreateError(""); setRecheckRequired(false); setNewName("新任务"); setRequirement(null); createRequest.current = null;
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

  const persist = useCallback((flowId: string, confirmPause = false): Promise<FlowDetail> => {
    const pending = pendingSaves.current.get(flowId);
    if (pending) return pending;
    const requestProject = project.id, epoch = projectEpoch.current;
    const operation = (async () => {
      if (projectRef.current !== requestProject || projectEpoch.current !== epoch) throw new Error("项目已切换。");
      const sent = draftsRef.current[flowId];
      if (!sent) throw new Error("任务草稿已变化，请重新打开。");
      if (!sent.dirty) return sent.detail;
      patchDrafts(current => ({ ...current, [flowId]: { ...current[flowId], status: "saving", error: "" } }));
      try {
        const saved = await api.flowSaveAndActivate(draftSaveInput(sent), confirmPause);
        if (projectRef.current !== requestProject || projectEpoch.current !== epoch) throw new Error("项目已切换，原任务保存结果保留于原项目。");
        patchDrafts(current => current[flowId] ? { ...current, [flowId]: applySavedDraft(current[flowId], sent, saved) } : current);
        setFlows(current => current.map(flow => flow.id === saved.id ? saved : flow));
        return saved;
      } catch (cause) {
        if (projectRef.current === requestProject && projectEpoch.current === epoch) patchDrafts(current => current[flowId] ? { ...current, [flowId]: { ...current[flowId], status: "error", error: errorText(cause) } } : current);
        throw cause;
      }
    })();
    pendingSaves.current.set(flowId, operation);
    void operation.finally(() => { if (pendingSaves.current.get(flowId) === operation) pendingSaves.current.delete(flowId); }).catch(() => undefined);
    return operation;
  }, [project.id, patchDrafts]);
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
  const saveDraft = () => {
    if (!selected) return;
    void operate(async () => {
      const draft = draftsRef.current[selected];
      if (!draft?.dirty) return;
      const start = draft.detail.definition.nodes.find(node => node.type === "start");
      if (start?.config.trigger === "cron" && draft.detail.enabled) {
        setSavePauseOpen(true);
        return;
      }
      await persist(selected, false);
      setIssues([]);
      setAdvancedId(null);
      toast("流程已保存并生效。");
    });
  };
  const confirmSaveWithPause = () => {
    if (!selected) return;
    setSavePauseOpen(false);
    void operate(async () => {
      await persist(selected, true);
      setIssues([]);
      setAdvancedId(null);
      toast("新版本已保存并生效，原定时已暂停；需要时请重新启用。");
    });
  };
  const discardChanges = () => {
    if (!selected || busyRef.current) return;
    patchDrafts(current => current[selected] ? { ...current, [selected]: discardDraft(current[selected]) } : current);
    setDiscardOpen(false);
    setIssues([]);
    setError("");
    setAdvancedId(null);
    toast("已恢复到当前生效版本。");
  };
  const history = (redo = false) => {
    if (!selected || busyRef.current) return;
    patchDrafts(current => current[selected] ? { ...current, [selected]: undoDraft(current[selected], redo) } : current);
    setIssues([]);
    setError("");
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
    setView("edit"); setRunId(null); setCurrentRun(null); setPendingRun(null); setNodeId(null); setAdvancedId(null); setIssues([]); setError(""); setSessionOpen(false); setDiscardOpen(false); setSavePauseOpen(false); editorViewport.current = null; setZoom(100);
  };
  const changeView = (next: "edit" | "run", targetRunId: string | null = null, targetRun: RunDetail | null = null) => {
    if (next === "edit" && view === "edit") return;
    if (canvas.current) editorViewport.current = canvas.current.getViewport();
    setView(next); setRunId(next === "run" ? targetRunId : null); setNodeId(null); setAdvancedId(null); setSessionOpen(false);
    setPendingRun(next === "run" ? targetRun : null);
    if (next === "run") setRunViewNonce(value => value + 1);
  };
  const executors = cap?.executors ?? [];
  const createNode = (kind: InsertableKind) => {
    const readOnlyAnalysis = isRefactorAssessmentFlow(definition);
    const node = newNode(kind, definition?.nodes.length ?? 0, [], [], cap?.reviewClis ?? [], readOnlyAnalysis ? refactorAssessmentExecutors(executors) : executors);
    if (!readOnlyAnalysis || !["exec", "review"].includes(kind)) return node;
    return {
      ...node,
      config: {
        ...node.config,
        permission: "plan", sourceScope: "project-source", readOnlyAnalysis: true, outputDraft: false, retries: 0,
        ...(kind === "review" && Array.isArray(node.config.members)
          ? { members: (node.config.members as Record<string, unknown>[]).map(member => ({ ...member, permission: "plan" })) }
          : {}),
      },
    };
  };
  const removeNode = (id: string) => {
    if (!definition) return;
    try {
      edit({ definition: removeFromFlow(definition, id) });
      setAdvancedId(null);
      setNodeId(null);
    } catch (cause) {
      setError(errorText(cause));
    }
  };
  const create = (recheck = false) => void operate(async () => {
    if (recheckRequired && !recheck) return;
    if (capError || !cap) { setCreateError(capError || "执行能力仍在读取，读取成功后才能创建流程。"); return; }
    if (template === "refactor-assessment" && !refactorAssessmentExecutors(executors).length) {
      setCreateError("没有支持规划模式（只读）的可用执行器；请先在设置中配置可用 CLI 与模型。");
      return;
    }
    if (recheck) createRequest.current = null;
    setCreateError("");
    if (!newName.trim()) { setCreateError("请输入任务名称。"); return; }
    const requestProject = project.id, epoch = projectEpoch.current;
    const selectedTemplate = templates.find(item => item.id === template);
    try {
      let detail: FlowDetail;
      if (template === "forward" && requirement) {
        if (!requirementAdapter) throw new Error("暂无可用需求规划能力，可稍后重试或从空白模板开始。");
        createRequest.current ??= crypto.randomUUID();
        const scope = recheck ? { kind: requirement.kind, id: requirement.id } : requirement;
        if (recheck) setRequirement(scope);
        const result = await requirementAdapter.generate({ projectId: project.id, scope, name: newName.trim(), requestId: createRequest.current });
        detail = await api.flowGet(project.id, result.flowId);
      } else if (selectedTemplate) {
        detail = await api.flowCreateFromTemplate({ projectId: project.id, scope: project.kind, templateId: selectedTemplate.id, name: newName.trim() });
      } else {
        const track: FlowTemplate = template === "reverse" || template === "refactor-assessment" ? template : template === "forward" ? "forward" : "blank";
        detail = await api.flowSave({ projectId: project.id, scope: project.kind, id: null, name: newName.trim(), description: track === "reverse" ? reverseTemplateDescription : track === "refactor-assessment" ? refactorAssessmentTemplateDescription : track === "blank" ? "从空白开始，可继续添加节点与连接。" : "按当前目标完成工作，并复核输出结果。", revision: 0, definition: flowTemplate(track, [], [], cap?.reviewClis ?? [], executors) });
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
    const draft = draftsRef.current[selected];
    if (!draft) throw new Error("任务草稿尚未读取，请稍后重试。");
    if (draft.dirty) throw new Error("当前有未保存修改。请先点击「保存并生效」，再运行或启用定时。");
    const detail = draft.detail;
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
      changeView("run", result.id, result); void load(true);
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
  const openNew = () => { setCreateOpen(true); setNewName("新任务"); setTemplate(""); setRequirement(null); setCreateError(""); setRecheckRequired(false); createRequest.current = null; };
  const list = useMemo(() => flows.map(flow => drafts[flow.id] ? { ...drafts[flow.id].detail, lastStatus: flow.lastStatus, lastStartedAt: flow.lastStartedAt } : flow), [flows, drafts]);
  const visibleList = list.filter(flow => flow.name.includes(search));
  const visibleLegacy = legacyItems.filter(item => item.name.includes(search));
  const selectedLegacy = legacyItems.find(item => item.id === legacySelected);
  const latestStatus = list.find(flow => flow.id === selected)?.lastStatus;
  const titleValue = view === "run" && currentRun ? currentRun.name : current?.detail.name ?? "";
  const titleStatus = view === "run" && currentRun ? currentRun.status : latestStatus;
  useLayoutEffect(() => {
    const input = titleInputRef.current;
    const row = input?.closest<HTMLElement>(".orch143-title-row");
    if (!input || !row) { setTitleWidth(null); return; }
    const fit = () => {
      const style = getComputedStyle(input);
      const canvas = document.createElement("canvas");
      const context = canvas.getContext("2d");
      if (!context) return;
      context.font = `${style.fontStyle} ${style.fontWeight} ${style.fontSize} ${style.fontFamily}`;
      (context as unknown as { letterSpacing?: string }).letterSpacing = style.letterSpacing;
      const textWidth = context.measureText(input.value).width;
      const badge = row.querySelector<HTMLElement>("[data-orch-status]");
      const action = row.querySelector<HTMLElement>(".orch143-primary");
      const reserved = (badge?.offsetWidth ?? 0) + (badge ? 8 : 0) + (action?.offsetWidth ?? 0) + (action ? 8 : 0) + 24;
      const maxWidth = Math.max(60, Math.min(row.clientWidth - reserved, 640));
      const next = Math.min(Math.max(24, Math.ceil(textWidth) + 6), maxWidth);
      setTitleWidth(previous => previous === next ? previous : next);
    };
    fit();
    window.addEventListener("resize", fit);
    const observer = typeof ResizeObserver !== "undefined" ? new ResizeObserver(fit) : null;
    observer?.observe(row);
    return () => { window.removeEventListener("resize", fit); observer?.disconnect(); };
  }, [titleValue, titleStatus, view, currentRun?.id, currentRun?.status, latestStatus, busy]);
  const saveStatus = current?.status === "error" ? "保存失败" : current?.status === "saving" ? "保存中…" : current?.dirty ? "未保存" : "✓ 已生效";
  const duplicateFlow = async (flow: FlowSummary) => {
    if (busyRef.current) return;
    busyRef.current = true; setBusy(true);
    try {
      const detail = await api.flowDuplicate(project.id, flow.id);
      patchDrafts(existing => ({ ...existing, [detail.id]: savedDraft(detail) }));
      setFlows(existing => [detail, ...existing.filter(item => item.id !== detail.id)]);
      choose(detail.id);
      toast(`已复制为独立任务「${detail.name}」。`);
    } catch (cause) { toast(errorText(cause), "warn"); }
    finally { busyRef.current = false; setBusy(false); }
  };
  const startTemplateFromFlow = async (flow: FlowSummary) => {
    if (busyRef.current) return;
    busyRef.current = true; setBusy(true);
    try {
      const detail = draftsRef.current[flow.id]?.detail ?? await api.flowGet(project.id, flow.id);
      setTaskTemplate({ name: `${flow.name} · 模板`, description: `由任务「${flow.name}」创建，仅保留节点、连线与脱敏提示词。`, scope: "project", definition: detail.definition, error: "" });
    } catch (cause) { toast(errorText(cause), "warn"); }
    finally { busyRef.current = false; setBusy(false); }
  };
  const saveTaskTemplate = async () => {
    if (!taskTemplate || busyRef.current) return;
    const name = taskTemplate.name.trim();
    if (!name) { setTaskTemplate({ ...taskTemplate, error: "请填写模板名称。" }); return; }
    busyRef.current = true; setBusy(true);
    try {
      await api.templateSave({ projectId: project.id, scope: taskTemplate.scope, name, description: taskTemplate.description.trim(), definition: taskTemplate.definition });
      const savedScope = taskTemplate.scope;
      setTaskTemplate(null); await loadTemplates();
      toast(`已保存${savedScope === "global" ? "全局模板" : "项目模板"}「${name}」。`);
    } catch (cause) {
      setTaskTemplate(current => current ? { ...current, error: errorText(cause) } : current);
    } finally { busyRef.current = false; setBusy(false); }
  };
  const confirmDeleteFlow = async () => {
    if (!deleteFlowTarget || busyRef.current) return;
    busyRef.current = true; setBusy(true); setFlowOpError("");
    try {
      const id = deleteFlowTarget.id;
      await api.flowDelete(project.id, id);
      if (selected === id) {
        selectionEpoch.current++; focusedFlow.current = null;
        setSelected(null); setLegacySelected(null); setNodeId(null); setAdvancedId(null); setDiscardOpen(false); setSavePauseOpen(false); setView("edit"); setCurrentRun(null); setRunId(null); setPendingRun(null);
      }
      patchDrafts(existing => { const next = { ...existing }; delete next[id]; return next; });
      setFlows(existing => existing.filter(item => item.id !== id));
      setDeleteFlowTarget(null);
      await load(true);
      toast("任务已删除；历史运行记录保留用于追溯。");
    } catch (cause) { setFlowOpError(errorText(cause)); }
    finally { busyRef.current = false; setBusy(false); }
  };
  const templateDescription = (() => {
    const selected = templates.find(item => item.id === template);
    if (selected) return `${selected.scope === "global" ? "全局模板" : "项目模板"} · ${selected.description || selected.steps.join(" → ") || "可编辑流程起点"}`;
    return templateOptions.find(([id]) => id === template)?.[2] ?? "从空白开始：只有开始与结束节点，不预填业务流程。";
  })();

  return <div className={`orch-panel orch-cr143 orch213${sessionOpen ? " session-open" : ""}${section === "templates" ? " orch213-templates-mode" : ""}`}>
    {!sessionOpen && <nav className="orch213-rail" aria-label="任务区菜单">
      <button type="button" className={section === "tasks" ? "on" : ""} aria-current={section === "tasks" ? "page" : undefined} onClick={() => changeSection("tasks")}><span aria-hidden="true">⑂</span><b>编排</b></button>
      <button type="button" className={section === "templates" ? "on" : ""} aria-current={section === "templates" ? "page" : undefined} onClick={() => changeSection("templates")}><span aria-hidden="true"><TemplateIcon /></span><b>模板</b></button>
    </nav>}
    {section === "templates" ? <TemplateManager project={project} templates={templates} loading={templatesLoading} error={templatesError} onReload={loadTemplates} executors={executors} reviewClis={cap?.reviewClis ?? []} onEditorStateChange={updateTemplateEditorState} /> : <>
    <aside className="orch143-sidebar" aria-label="编排任务列表">
      <div className="orch143-sidebar-head"><h2>编排</h2><button className="orch-btn primary" onClick={openNew} disabled={busy}>＋ 新建</button></div>
      <div className="orch143-search"><input aria-label="搜索任务" placeholder="搜索任务" value={search} onChange={event => setSearch(event.target.value)} /></div>
      <div className="orch143-list">
        {loading && showListLoading && !visibleList.length && !visibleLegacy.length && <OrchListSkeleton />}
        {visibleList.map(flow => <div key={flow.id} className={`orch213-task-row${flow.id === selected && !legacySelected ? " on" : ""}`}>
          <button className={`orch143-task${flow.id === selected && !legacySelected ? " on" : ""}`} title={flow.name} onClick={() => choose(flow.id)}><i className={`orch143-dot ${flow.lastStatus ?? ""}`} /><span>{flow.name || "未命名任务"}</span>{flow.trigger === "cron" && <Icon name="clock" size={12} />}</button>
          <button type="button" className="orch213-task-more" aria-label={`任务操作：${flow.name || "未命名任务"}`} aria-haspopup="menu" aria-expanded={rowMenu === flow.id} onClick={event => { event.stopPropagation(); setRowMenu(rowMenu === flow.id ? null : flow.id); }}><span aria-hidden="true">⋯</span></button>
          {rowMenu === flow.id && <div className="orch213-row-menu" role="menu" aria-label="任务操作">
            <button type="button" role="menuitem" onClick={() => { setRowMenu(null); void navigator.clipboard.writeText(flow.id).then(() => toast("已复制任务 ID。")).catch(() => toast("复制失败，请检查剪贴板权限。", "warn")); }}><span aria-hidden="true">#</span>复制任务 ID</button>
            <button type="button" role="menuitem" disabled={busy} onClick={() => { setRowMenu(null); void duplicateFlow(flow); }}><span aria-hidden="true">⧉</span>复制任务</button>
            <button type="button" role="menuitem" disabled={busy} onClick={() => { setRowMenu(null); void startTemplateFromFlow(flow); }}><span aria-hidden="true"><TemplateIcon size={14} /></span>创建为模板</button>
            <hr />
            <button type="button" role="menuitem" className="danger" disabled={busy} onClick={() => { setRowMenu(null); setFlowOpError(""); setDeleteFlowTarget(flow); }}><span aria-hidden="true">✕</span>删除任务</button>
          </div>}
        </div>)}
        {visibleLegacy.map(item => <button key={`legacy-${item.id}`} className={`orch143-task${legacySelected === item.id ? " on" : ""}`} title={item.name} onClick={() => choose(item.id, true)}><i className={`orch143-dot ${item.status ?? ""}`} /><span>{item.name}</span></button>)}
        {!loading && !visibleList.length && !visibleLegacy.length && <p className="orch143-list-empty">{search ? "没有匹配的任务" : "暂无任务"}</p>}
      </div>
      <div className="orch143-sidebar-foot">所有任务统一在这里管理</div>
    </aside>
    <main className="orch143-main">
      {legacySelected ? <><header className="orch143-header"><div className="orch143-title-row"><h1>{selectedLegacy?.name ?? "历史记录暂未读取"}</h1><span className="orch-status">历史任务</span></div><p className="orch143-description">保留原始执行记录与来源。</p></header><div className="orch143-legacy">{legacyDetail?.(legacySelected) ?? <div className="orch-empty"><p>{selectedLegacy ? "请从任务来源打开该历史记录。" : "历史记录暂未读取，请在任务来源重新读取。"}</p></div>}</div></> : <>
        {current && <header className="orch143-header">
          <div className="orch143-title-row"><input ref={titleInputRef} className="orch143-title" aria-label="任务名称" style={titleWidth != null ? { width: `${titleWidth}px` } : undefined} value={titleValue} disabled={busy || (view === "run" && !!currentRun)} maxLength={100} onChange={event => edit({ name: event.target.value })} />{titleStatus && <span className={`orch-status ${titleStatus}`} data-orch-status>{statusLabels[titleStatus] ?? titleStatus}</span>}<span className="orch-spacer" />{view === "run" && currentRun && isActive(currentRun.status) ? <button className="orch-btn orch143-primary" disabled={busy || currentRun.status === "stopping"} onClick={stop}>{busy || currentRun.status === "stopping" ? "停止中…" : "停止"}</button> : <button className="orch-btn primary orch143-primary" title={current.dirty ? "请先保存并生效，再运行或启用定时" : undefined} aria-describedby={hasRequirementBlockers ? "orch143-requirement-blocked" : undefined} disabled={busy || current.status === "error" || current.dirty || !!capError || !cap || hasRequirementBlockers && !current.detail.enabled} onClick={run}>{busy ? "处理中…" : scheduled ? current.detail.enabled ? "暂停定时" : "启用定时" : <>▶ 运行</>}</button>}</div>
          <div className="orch143-description">{view === "run" && currentRun ? <><span>开始于 {flowDateTime(currentRun.startedAt)}</span><span>· {currentRun.trigger === "cron" ? "定时触发" : "手动执行"}</span><span>· 运行版本 v{currentRun.versionNo}</span></> : <><input aria-label="任务说明" style={{ width: `${Math.min(46, Math.max(12, (current?.detail.description ?? "").length + 1))}em` }} value={current?.detail.description ?? ""} disabled={busy} onChange={event => edit({ description: event.target.value })} /><span>· {scheduled ? `定时${current.detail.enabled ? "已启用" : "未启用"}${current.detail.nextRuns[0] ? ` · 下次 ${flowDateTime(current.detail.nextRuns[0])}` : ""}` : "手动执行"}</span></>}</div>
          <div className="orch143-views"><button className={view === "edit" ? "on" : ""} onClick={() => changeView("edit")}>流程</button><button className={view === "run" ? "on" : ""} onClick={() => changeView("run")}>运行记录</button>{view === "edit" && <><span className="orch-spacer"/><button type="button" className="orch232-discard" disabled={!current.dirty || busy || current.status === "saving"} onClick={() => setDiscardOpen(true)}>放弃修改</button><button type="button" className="orch232-save" disabled={!current.dirty || busy || current.status === "saving"} onClick={saveDraft}><Icon name="save" size={14}/>{current.status === "saving" ? "保存中…" : "保存并生效"}</button></>}<span className={`orch143-save${current.status === "error" ? " error" : ""}`} role="status" title={current.error}>{saveStatus}{current.status === "error" && <button onClick={saveDraft}>重试</button>}</span></div>
        </header>}
        {error && <div className="orch143-alert error" role="alert"><span>{error}</span><button className="orch143-icon" aria-label="关闭错误提示" onClick={() => setError("")}><Icon name="x" size={14} /></button></div>}
        {current?.status === "error" && <div className="orch143-alert error" role="alert">{current.error}。当前输入已保留，保存成功后才能执行。</div>}
        {loading || detailLoading ? (showDetailLoading ? <OrchDetailSkeleton /> : null) : !current ? <div className="orch-empty">{error ? <><b>暂时无法读取任务</b><p>已有草稿已保留，请重试。</p><button className="orch-btn" onClick={() => { setDetailRetry(value => value + 1); void load(); }}>重试</button></> : <><span className="orch143-empty-mark"><Icon name="workflow" size={26} /></span><h2>把目标变成一条流程</h2><p>点击左上方「新建」，从正向、逆向、重构前分析或空白模板开始。</p></>}</div> : view === "run" ? <RunView key={`${current.detail.id}:${runViewNonce}`} projectId={project.id} flows={list} initialFlowId={current.detail.id} initialRunId={runId} initialRun={pendingRun} initialRunNonce={runViewNonce} authorized active={active} executors={executors} onSessionChange={setSessionOpen} onRunChange={setCurrentRun} onRerun={rerun} /> : definition && <section className="orch143-canvas-shell">
          {(!!capError || !!cap?.reasons.length) && <div className="orch143-alert"><span>{capError || cap?.reasons.join("；")}</span><button className="orch-btn" onClick={() => setSettingsOpen(true)}>设置</button><button className="orch143-icon" title="重新读取执行能力" aria-label="重新读取执行能力" onClick={() => void loadCapabilities()}><Icon name="refresh" size={14} /></button></div>}
          {hasRequirementBlockers && <div className="orch143-alert error" id="orch143-requirement-blocked" role="alert"><span>关联需求暂未满足执行条件，草稿可继续修改。</span><button className="orch-btn" onClick={() => setNodeId(start?.id ?? null)}>查看开始节点</button></div>}
          {!!issues.length && <div className="orch-validation" role="alert">{issues.map((issue, index) => <button key={`${issue.code}:${index}`} onClick={() => { if (issue.focus) { setNodeId(issue.focus); requestAnimationFrame(() => canvas.current?.focus(issue.focus!)); } }}>{issue.message}</button>)}</div>}
          <FlowDesigner
            key={current.detail.id}
            ref={canvas}
            definition={definition}
            onChange={next => edit({ definition: next })}
            disabled={busy || current.status === "saving"}
            executors={executors}
            projectId={project.id}
            scope={project.kind}
            createNode={createNode}
            onMoreSettings={setAdvancedId}
            onImportFile={() => api.importDesignerFile(project.id)}
            onUndo={() => history(false)}
            onRedo={() => history(true)}
            canUndo={current.past.length > 0}
            canRedo={current.future.length > 0}
            selected={nodeId}
            onSelect={setNodeId}
            onScaleChange={setZoom}
          />
        </section>}
      </>}
    </main>
    </>}
    {definition && advancedId && view === "edit" && <NodeConfigDrawer key={`${selected}:${advancedId}`} projectId={project.id} scope={project.kind} definition={definition} node={definition.nodes.find(node => node.id === advancedId) ?? null} edge={definition.edges.find(edge => edge.id === advancedId) ?? null} disabled={busy || current?.status === "saving"} models={[]} clis={[]} executors={executors} capabilitiesLoading={!cap && !capError} reviewClis={cap?.reviewClis ?? []} createNode={createNode} onSelectNode={id => { setNodeId(id); setAdvancedId(id); }} onChange={next => edit({ definition: next })} onClose={() => setAdvancedId(null)} onDelete={removeNode} />}
    {savePauseOpen && <Modal title="保存后将暂停定时执行" width={500} onClose={() => { if (!busy) setSavePauseOpen(false); }} footer={<><button type="button" className="orch-btn" disabled={busy} onClick={() => setSavePauseOpen(false)}>继续编辑</button><button type="button" className="orch-btn primary" disabled={busy} onClick={confirmSaveWithPause}>{busy ? "正在保存…" : "保存并暂停定时"}</button></>}>
      <div className="orch-dialog-content">
        <p>新版本保存并生效时会清空下次触发，并暂停当前定时。正在运行的任务继续使用原版本。</p>
        <p className="orch-note">保存成功后需要重新启用定时，系统不会自动恢复。取消不会写入任何修改。</p>
      </div>
    </Modal>}
    {discardOpen && <Modal title="放弃未保存修改？" width={480} onClose={() => { if (!busy) setDiscardOpen(false); }} footer={<><button type="button" className="orch-btn" autoFocus disabled={busy} onClick={() => setDiscardOpen(false)}>继续编辑</button><button type="button" className="orch-btn danger" disabled={busy} onClick={discardChanges}>放弃修改</button></>}>
      <div className="orch-dialog-content">
        <p>草稿将恢复到当前生效版本 v{current?.detail.versionNo ?? "—"}。未保存的节点、连线、提示词和输入输出调整都会丢弃。</p>
        <p className="orch-note">已生成的文档、历史运行与记忆不会删除。</p>
      </div>
    </Modal>}
    {createOpen && <Modal title="新建编排" width={560} onClose={() => { if (!busy) setCreateOpen(false); }} footer={<><button className="orch-btn" disabled={busy} onClick={() => setCreateOpen(false)}>取消</button><button className="orch-btn primary" disabled={busy} onClick={() => create(recheckRequired)}>{busy ? requirement && template === "forward" ? "正在生成流程…" : "正在创建…" : recheckRequired ? "重新核对并生成" : "创建流程"}</button></>}>
      <div className="orch-dialog-content orch143-create"><div className="orch-field"><label htmlFor="orch143-new-name">任务名称</label><input id="orch143-new-name" aria-label="新任务名称" autoFocus disabled={busy} value={newName} maxLength={100} onChange={event => { setNewName(event.target.value); createRequest.current = null; setRecheckRequired(false); setCreateError(""); }} /></div><div className="orch-field"><label htmlFor="orch143-template">流程模板</label><select id="orch143-template" aria-label="流程模板" disabled={busy} value={template} onChange={event => { setTemplate(event.target.value); setCreateError(""); setRecheckRequired(false); createRequest.current = null; }}>
          <option value="">无模板</option>
          {templates.some(item => item.scope === "project") && <optgroup label={`项目模板 · ${project.name}`}>{templates.filter(item => item.scope === "project").map(item => <option key={item.id} value={item.id}>{item.name}</option>)}</optgroup>}
          {templates.some(item => item.scope === "global") && <optgroup label="全局模板">{templates.filter(item => item.scope === "global").map(item => <option key={item.id} value={item.id}>{item.name}</option>)}</optgroup>}
        </select><small id="orch143-template-desc">{templateDescription}</small></div>
        {template === "forward" && (Picker ? <Picker projectId={project.id} value={requirement} disabled={busy} onChange={scope => { setRequirement(scope); createRequest.current = null; setCreateError(""); setRecheckRequired(false); }} /> : <p className="orch-hint">可直接创建模板；从需求页派发可使用当前选中的需求范围。</p>)}
        <p className="orch-note">模板只是起点。节点、提示词和输入输出都可以修改；CLI 与模型在节点中选择。</p><p className="orch143-create-error orch-error" role={createError ? "alert" : undefined}>{createError}</p>
      </div>
    </Modal>}
    {taskTemplate && <Modal title="创建为模板" width={560} onClose={() => { if (!busy) setTaskTemplate(null); }} footer={<><button type="button" className="orch-btn" disabled={busy} onClick={() => setTaskTemplate(null)}>取消</button><button type="button" className="orch-btn primary" disabled={busy} onClick={() => void saveTaskTemplate()}>{busy ? "正在保存…" : "保存模板"}</button></>}>
      <div className="orch-dialog-content orch143-create">
        <div className="orch-field"><label htmlFor="orch213-task-tpl-name">模板名称</label><input id="orch213-task-tpl-name" aria-label="模板名称" autoFocus maxLength={100} disabled={busy} value={taskTemplate.name} onChange={event => setTaskTemplate({ ...taskTemplate, name: event.target.value, error: "" })} /></div>
        <div className="orch-field"><label htmlFor="orch213-task-tpl-desc">说明（可选）</label><textarea id="orch213-task-tpl-desc" aria-label="模板说明" rows={3} maxLength={2000} disabled={busy} value={taskTemplate.description} onChange={event => setTaskTemplate({ ...taskTemplate, description: event.target.value })} /></div>
        <div className="orch-field"><label>适用范围</label><div className="orch213-scope-choice" role="radiogroup" aria-label="模板范围">
          {(["project", "global"] as TemplateScope[]).map(value => <label key={value} className={taskTemplate.scope === value ? "on" : ""}><input type="radio" name="orch213-task-tpl-scope" value={value} checked={taskTemplate.scope === value} disabled={busy} onChange={() => setTaskTemplate({ ...taskTemplate, scope: value, error: "" })} />{value === "global" ? "全局模板" : "项目模板"}</label>)}
        </div><small>{taskTemplate.scope === "global" ? "全局模板：所有项目可见、可用，有权限者可管理。" : "项目模板仅当前项目可见、可用。"}</small></div>
        <p className="orch-note">沿用所选任务的节点、连线与脱敏提示词；不包含任务身份、运行记录、日志、产物、审批、凭证或已启用的定时。套用后是独立副本。</p>
        {taskTemplate.error && <p className="orch-error" role="alert">{taskTemplate.error}</p>}
      </div>
    </Modal>}
    {deleteFlowTarget && <Modal title="删除任务" width={480} onClose={() => { if (!busy) setDeleteFlowTarget(null); }} footer={<><button type="button" className="orch-btn" disabled={busy} onClick={() => setDeleteFlowTarget(null)}>取消</button><button type="button" className="orch-btn danger" disabled={busy} onClick={() => void confirmDeleteFlow()}>{busy ? "正在删除…" : "删除任务"}</button></>}>
      <div className="orch-dialog-content orch143-create">
        <p>删除任务「{deleteFlowTarget.name}」？</p>
        <p className="orch-note">任务将从列表移除，历史运行记录保留用于追溯；其他任务不受影响。</p>
        {flowOpError && <p className="orch-error" role="alert">{flowOpError}</p>}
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
