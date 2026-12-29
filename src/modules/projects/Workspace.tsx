import { Icon } from "@/components/icons";
/** 项目工作区：需求贯通阅读 / 设计（UI/模型）/ 编码（文件/Git + 编辑器 + AI）；
 *  办公项目（CR-043）：文件树 + 文档查看器 + 统一 AI 侧栏。 */

import { lazy, Suspense, useCallback, useEffect, useMemo, useRef, useState, type ReactNode } from "react";
import * as api from "@/api";
import type { RequirementNode } from "@/api";
import { useApp } from "@/store/app";
import { Empty, Field, Modal, PanelSkeleton, extractToc, renderMarkdown, useToast } from "@/components/ui";
import { GitPanel } from "@/modules/git";
import { onLocate, takePendingLocate } from "@/modules/locate";
import { OfficeFileTree } from "@/modules/office/OfficeFileTree";
import { OfficeViewer } from "@/modules/office/OfficeViewer";
import { locateFile as officeLocateFile } from "@/modules/office/office-model";
import { ensureOfficeProjectSample, OfficeArtifacts } from "@/modules/office";
import { ProjectHome } from "./ProjectHome";
import { ReverseReview } from "./ReverseReview";
import type { ChatController } from "@/modules/chat/ChatPanel";
import { Workbench, emptyAuxState } from "@/modules/workbench/Workbench";
import type { AuxTarget, WorkbenchAuxState } from "@/modules/workbench/Workbench";
import { RequirementsReading } from "./RequirementsReading";
import * as editorPerf from "@/api/editor-performance";
import { readDesignModels, type DesignModel } from "./requirementModels";
import { DirectoryTreeSession, type TreeNode } from "@/modules/editor/directory-session";
import { virtualRange } from "@/modules/editor/performance-model";
import { WindowPreview } from "@/modules/editor/WindowPreview";
import { blankNodeForm, defaultRequirementBody, frontMatter, patchFrontMatter, stripFrontMatter, acSection, writeAcSection, NodeFields, KIND_DIR, type NodeForm } from "./requirementForm";
import { flattenRequirements, mergeRequirementSources, normalizedSource } from "./requirementSources";
import { loadRequirementManifest, loadRequirementTree } from "./requirementLoadCache";
import { PaneClose, PaneToggle, ResizeHandle, usePaneWidth } from "@/components/pane-resize";
import { TabMoreDropdown, TabMoreIcon, useTabOverflow } from "@/components/tab-overflow";
/* CR-163：编码区（CodeMirror + 15 种语言）与编排画布（LogicFlow）只在对应页签用到，
   原本随项目工作区一起打进 1.55MB 的主 chunk。改为按页签按需加载，进入项目时只解析首屏需要的代码。 */
const CodeArea = lazy(() => import("@/modules/editor").then(module => ({ default: module.CodeArea })));
const OrchestrationPanel = lazy(() => import("@/modules/orchestration/OrchestrationPanel").then(module => ({ default: module.OrchestrationPanel })));
import { OrchestrationArtifacts } from "@/modules/orchestration/OrchestrationArtifacts";
import type { FlowDirection } from "@/modules/orchestration/types";
import "./projects.css";
import "./task-navigation.css";
import { TaskExecutionDetail } from "./TaskExecutionDetail";
import { RequirementsDispatch } from "./RequirementsDispatch";
import { ReverseDispatchRuns } from "./TaskDispatchRunViews";
import { reverseReviewApi } from "@/api/reverse-review";
import type { RunView as LegacyReverseRun } from "@/api/reverse-review-types";
import { RequirementFlowPicker } from "./RequirementFlowPicker";
import { generateRequirementFlow, locateExistingRequirementTask, requirementDocumentVersion, requirementFlowActiveTasks, requirementFlowFailure, requirementFlowRequestId, requirementScope } from "./requirement-orchestration";
import "./requirement-flow.css";

import "@/modules/office/office.css";

type Tab = "workbench" | "requirements" | "design" | "tasks" | "code" | "orchestration";

/** UI-BUG023-v1：未访问页不执行其effect；首次进入后只隐藏，不销毁编辑与滚动实例。 */
function VisitedPane({ selected, active, children }: { selected: boolean; active: boolean; children: ReactNode }) {
  const [visited, setVisited] = useState(active);
  useEffect(() => { if (active) setVisited(true); }, [active]);
  return <section className="pw-pane" role="tabpanel" hidden={!selected}>{(active || visited) ? children : null}</section>;
}

export function ProjectWorkspace(props: { projectId: string; tab: Tab; visible?: boolean; initialProject?: api.Project | null; chatController?: ChatController | null; chatSlotRef?: (slot: HTMLDivElement | null) => void }) {
  const { go, route, aiVisible, setAiVisible } = useApp();
  const toast = useToast();
  /* CR-163：父级已持有项目快照时直接用于首帧，后台静默复核；不再阻塞子页签挂载。 */
  const [project, setProject] = useState<api.Project | null>(props.initialProject ?? null);
  const [loading, setLoading] = useState(!props.initialProject);
  const projectRequest = useRef(0);
  /* 首帧快照只用于挂载时省掉一次 IPC；放进 reload 依赖会与父级刷新互相触发。 */
  const initialProjectRef = useRef(props.initialProject ?? null);
  const [tab, setTab] = useState<Tab>(props.tab);
  const [reqFocus, setReqFocus] = useState<string | null>(null);
  /* UI-CR066 r2：从需求导图打开模型文档时，定位「设计 → 数据库」的对应文件。 */
  const [designFocus, setDesignFocus] = useState<{ section: DesignSection; path?: string; modelId?: string } | null>(null);
  const [dispatchTaskId, setDispatchTaskId] = useState<string | null>(null);
  const [taskEntry, setTaskEntry] = useState<{ projectId: string; direction: FlowDirection; template?: "forward" | "reverse" | "blank"; nonce: number } | null>(null);
  const [flowFocus, setFlowFocus] = useState<{ projectId: string; flowId: string; runId?: string; nonce: number } | null>(null);
  const [reverseDispatchFocus, setReverseDispatchFocus] = useState<{ projectId: string; runId: string } | null>(null);
  /* CR-054：辅助栏状态按项目记忆（切页签后仍保留）。 */
  const [auxByProject, setAuxByProject] = useState<Record<string, WorkbenchAuxState>>({});
  const auxState = auxByProject[props.projectId] ?? emptyAuxState();
  const setAuxState = useCallback((next: WorkbenchAuxState) => {
    setAuxByProject(prev => ({ ...prev, [props.projectId]: next }));
  }, [props.projectId]);
  const openInTab = useCallback((target: AuxTarget) => {
    if (target.kind === "requirement") { setReqFocus(target.key.replace(/^req:/, "")); changeTab("requirements"); return; }
    if (target.kind === "office-file") { changeTab("code"); return; }
    changeTab("code");
  }, [props.projectId, go]);
  const active = props.visible !== false && route.page === "project" && route.projectId === props.projectId;
  useEffect(() => setTab(props.tab), [props.tab]);

  const reload = useCallback(async () => {
    const seq = ++projectRequest.current;
    if (!initialProjectRef.current) setLoading(true);
    try {
      const list = await api.listProjects();
      if (projectRequest.current !== seq) return;
      setProject(list.find(p => p.id === props.projectId) ?? null);
    } catch (e) { if (projectRequest.current === seq) { setProject(null); toast(String(e), "err"); } }
    finally { if (projectRequest.current === seq) setLoading(false); }
  }, [props.projectId, toast]);
  /* CR-165：若顶层已透传对应 projectId 的最新快照则首帧直接采用，消除挂载瞬间重复的 list_projects。 */
  useEffect(() => {
    if (props.initialProject && props.initialProject.id === props.projectId) {
      setProject(props.initialProject);
      setLoading(false);
      return () => { projectRequest.current++; };
    }
    void reload();
    return () => { projectRequest.current++; };
  }, [props.initialProject, props.projectId, reload]);
  const changeTab = (next: Tab) => { setTab(next); go({ page: "project", projectId: props.projectId, tab: next }); };
  // CR-052 / UI-TAB-001：项目页签溢出统一走共享「更多」下拉；右侧 AI 入口固定不受收缩影响。
  /* CR-054：代码与办公两类项目都在最前加入「工作台」。
     CR-082：页签形态由纯图标改为「电脑（显示器）图标 + 文字『工作台』」。 */
  const pwTabList: [Tab, string][] = project?.kind === "code"
    ? [["workbench", "工作台"], ["requirements", "需求"], ["design", "设计"], ["tasks", "任务"], ["code", "编码"]]
    : [["workbench", "工作台"], ["code", "文档"], ["orchestration", "编排"], ["design", "成果"]];
  const pwTabItems = pwTabList.map(([key, label]) => ({ key, label, active: tab === key }));
  const pwTabSig = pwTabItems.map(item => `${item.key}:${item.label}:${item.active ? 1 : 0}`).join("|");
  const pwTabsOverflow = useTabOverflow({ tabSelector: ".pw-tab", items: pwTabItems, deps: [pwTabSig] });

  useEffect(() => {
    if (!project || !active || tab !== "tasks") return;
    const revealReverse = () => {
      const target = takePendingLocate(detail => detail.kind === "reverse-run" && detail.projectId === project.id);
      if (target?.kind !== "reverse-run") return;
      setDispatchTaskId(null);
      setReverseDispatchFocus({ projectId: project.id, runId: target.runId });
    };
    revealReverse();
    return onLocate(detail => { if (detail.kind === "reverse-run") revealReverse(); });
  }, [project, active, tab]);

  useEffect(() => {
    if (!project) return;
    return onLocate(d => {
      // FEAT-021：可见工作台由Workbench进辅助栏，不触发本区页签切换。
      if (active && tab === "workbench") return;
      if (d.kind === "file") {
        if ((d.projectId && d.projectId !== project.id) || (d.rootUri && normalizePath(d.rootUri) !== normalizePath(project.rootUri))) return;
        if (!d.projectId && !d.rootUri) return;
        setTab("code");
      } else if (d.kind === "requirement") {
        if (!active || project.kind !== "code" || (d.projectId && d.projectId !== project.id)) return;
        setReqFocus(d.entityId);
        setTab("requirements");
      } else if (d.kind === "office-file" && d.projectId === project.id && project.kind === "work") {
        officeLocateFile(project.id, d.fileId);
        setTab("code");
      }
    });
  }, [project, active, tab]);

  useEffect(() => {
    if (!project || !active) return;
    const reveal = () => {
      const target = takePendingLocate(detail => detail.kind === "orchestration" && detail.projectId === project.id);
      if (target?.kind !== "orchestration") return;
      if (target.taskId) { setFlowFocus(null); setDispatchTaskId(target.taskId); }
      else if (target.flowId) setFlowFocus({ projectId: project.id, flowId: target.flowId, runId: target.runId, nonce: Date.now() });
      else setTaskEntry({ projectId: project.id, direction: target.direction ?? "forward", nonce: Date.now() });
      const nextTab = project.kind === "code" ? "tasks" : "orchestration";
      setTab(nextTab);
      go({ page: "project", projectId: project.id, tab: nextTab });
    };
    reveal();
    return onLocate(detail => {
      if (detail.kind === "orchestration" && detail.projectId === project.id) reveal();
    });
  }, [project, active, go]);

  if (loading || (project && project.id !== props.projectId)) return <div className="pagebody"><Empty title="加载项目…" /></div>;
  if (!project) return <div className="pagebody"><Empty title="项目不存在或已删除" /></div>;
  const scope = JSON.stringify([project.id, project.rootUri]);
  return <div className="pw-shell">
    <div ref={pwTabsOverflow.barRef} className="pw-top" role="tablist" aria-label="项目页签">
      <div ref={pwTabsOverflow.hostRef} className="tab-overflow-host">
        {pwTabList.map(([key, label]) => (
          key === "workbench"
            ? <button key={key} className="pw-tab wb-tab-icon" role="tab" aria-selected={tab === key} aria-label={label} title={label} onClick={() => changeTab(key as Tab)}><Icon name="monitor" size={16} /><span>{label}</span></button>
            : <button key={key} className="pw-tab" role="tab" aria-selected={tab === key} onClick={() => changeTab(key as Tab)}>{label}</button>
        ))}
        <button {...pwTabsOverflow.moreProps}><TabMoreIcon /></button>
      </div>
      <span className="spacer" />
      {/* CR-096 R5：工作台页签已内含会话区，右上角不再显示 AI 侧栏开关（UI-CR096-v1）。
          其它页签保持原行为。侧栏偏好不被改写，切回其它页签即恢复。 */}
      {tab !== "workbench" && <button className={`pw-ai-toggle ${aiVisible ? "on" : ""}`} aria-label="AI 侧栏" aria-pressed={aiVisible} title={aiVisible ? "收起 AI 侧栏" : "展开 AI 侧栏"} onClick={() => setAiVisible(!aiVisible)}>
        <Icon name="aiSidebar" size={18} />
      </button>}
      {pwTabsOverflow.dropdownOpen && <TabMoreDropdown anchorRef={pwTabsOverflow.moreRef} items={pwTabItems} onPick={key => changeTab(key as Tab)} onClose={pwTabsOverflow.closeDropdown} />}
    </div>
    <div className="pw-body">
      {/* CR-054：工作台。两类项目共用；hidden 保留挂载，切页签不卸载会话（不新建、不中断）。 */}
      <section className="pw-pane" role="tabpanel" hidden={tab !== "workbench"}>
        <Workbench
          project={project}
          active={active && tab === "workbench"}
          aux={auxState}
          onAuxChange={setAuxState}
          onOpenInTab={openInTab}
          controller={props.chatController ?? null}
          chatSlotRef={props.chatSlotRef}
        />
      </section>
      {project.kind === "code" ? <>
        <VisitedPane key={`${scope}:requirements`} selected={tab === "requirements"} active={active && tab === "requirements"}>
          <RequirementsPane active={active && tab === "requirements"} project={project} focusEntityId={reqFocus} onFocusDone={() => setReqFocus(null)}
            onOpenOrchestration={() => { setTaskEntry({ projectId: project.id, direction: "forward", template: "blank", nonce: Date.now() }); changeTab("tasks"); }}
            onPrepared={flowId => { setReverseDispatchFocus(null); setDispatchTaskId(null); setFlowFocus({ projectId: project.id, flowId, nonce: Date.now() }); changeTab("tasks"); }}
            onOpenModel={model => { setDesignFocus({ section: "DB", modelId: model.id }); changeTab("design"); }} />
        </VisitedPane>
        <VisitedPane key={`${scope}:design`} selected={tab === "design"} active={active && tab === "design"}><DesignPane project={project} focus={designFocus} /></VisitedPane>
        <VisitedPane key={`${scope}:tasks`} selected={tab === "tasks"} active={active && tab === "tasks"}>
          <TaskViews project={project} active={active && tab === "tasks"} targetTaskId={dispatchTaskId}
            targetRun={reverseDispatchFocus?.projectId === project.id ? reverseDispatchFocus : null}
            targetFlow={flowFocus?.projectId === project.id ? flowFocus : null}
            onTaskLocated={() => setDispatchTaskId(null)} onRequirements={() => changeTab("requirements")}
            entry={taskEntry?.projectId === project.id ? taskEntry : null} onEntryHandled={() => setTaskEntry(null)} />
        </VisitedPane>
        <VisitedPane key={`${scope}:code`} selected={tab === "code"} active={active && tab === "code"}><CodePane project={project} visible={active && tab === "code"} /></VisitedPane>
      </> : <OfficeWorkspace project={project} tab={tab} active={active} flowFocus={flowFocus?.projectId === project.id ? flowFocus : null} onOpenFile={() => changeTab("code")} />}
    </div>
  </div>;
}

function OfficeWorkspace({ project, tab, active, flowFocus, onOpenFile }: { project: api.Project; tab: Tab; active: boolean; flowFocus: { flowId: string; runId?: string } | null; onOpenFile: () => void }) {
  useEffect(() => { ensureOfficeProjectSample(project); }, [project.id, project.name]);
  const rootRef = useRef<HTMLDivElement>(null);
  const filePane = usePaneWidth(`project:${project.id}`, "office-files", { default: 260, min: 180, max: 480, side: "left", containerRef: rootRef, reserve: 0, minCenter: 320, disabled: !active || tab !== "code" });
  return <>
    <section className="pw-pane" hidden={tab !== "code"}>
      <div ref={rootRef} className="office-shell">
        <div {...filePane.paneProps} className={`office-tree-col ${filePane.paneProps.className}`}><OfficeFileTree projectId={project.id} projectName={project.name} /><ResizeHandle pane={filePane} label="办公文件" /></div>
        <div className="office-main-col"><OfficeViewer projectId={project.id} visible={active && tab === "code"} /></div>
        <div className="pane-controls"><PaneToggle pane={filePane} label="办公文件" /></div>
      </div>
    </section>
    <VisitedPane selected={tab === "orchestration"} active={active && tab === "orchestration"}><Suspense fallback={<PanelSkeleton title="加载编排画布…" />}><OrchestrationPanel project={project} active={active && tab === "orchestration"} runFocus={flowFocus} /></Suspense></VisitedPane>
    <section className="pw-pane" hidden={tab !== "design"}><OrchestrationArtifacts project={project} active={active && tab === "design"} /><OfficeArtifacts projectId={project.id} onOpenFile={fileId => { officeLocateFile(project.id, fileId); onOpenFile(); }} /></section>
  </>;
}

function TaskViews({ project, active, targetTaskId, targetRun, targetFlow, entry, onTaskLocated, onRequirements, onEntryHandled }: { project: api.Project; active: boolean; targetTaskId: string | null; targetRun: { runId: string } | null; targetFlow: { flowId: string; runId?: string; nonce: number } | null; entry?: { direction: FlowDirection; template?: "forward" | "reverse" | "blank"; nonce: number } | null; onTaskLocated: () => void; onRequirements: () => void; onEntryHandled: () => void }) {
  const [tasks, setTasks] = useState<api.ExecutionTask[]>([]);
  const [runs, setRuns] = useState<LegacyReverseRun[]>([]);
  const [names, setNames] = useState<Record<string, string>>({});
  const [phases, setPhases] = useState<Record<string, string>>({});
  const [historyError, setHistoryError] = useState<string | null>(null);
  const [historyRevision, setHistoryRevision] = useState(0);
  const [panelEntry, setPanelEntry] = useState<typeof entry>(null);
  const [legacyFocus, setLegacyFocus] = useState<string | null>(null);
  const [legacyFocusNonce, setLegacyFocusNonce] = useState(0);
  const [legacyReverseRunId, setLegacyReverseRunId] = useState<string | null>(null);
  const [inputPlan, setInputPlan] = useState<{ feature: RequirementNode; taskId: string } | null>(null);
  const focusLegacy = useCallback((id: string) => {
    setLegacyFocus(id);
    setLegacyFocusNonce(value => value + 1);
  }, []);
  useEffect(() => {
    if (!active) return;
    let current = true;
    const failed: string[] = [];
    const report = () => { if (current) setHistoryError(failed.length ? `${failed.join("；")}。已读取的记录继续保留。` : null); };
    /* CR-190：任务列表、逆向记录与需求标题各自独立上屏，任务列表不再等待需求树全量扫描。 */
    void api.invoke<api.ExecutionTask[]>("execution_forward_task_list", { projectId: project.id }).then(list => {
      if (!current) return;
      if (list.every(task => task.projectId === project.id)) setTasks(list);
      else failed.push("历史任务暂时无法读取");
      report();
    }).catch(() => { if (!current) return; failed.push("历史任务暂时无法读取"); report(); });
    void reverseReviewApi.runs(project.id).then(list => {
      if (!current) return;
      if (list.every(run => run.projectId === project.id)) setRuns(list);
      else failed.push("历史分析记录暂时无法读取");
      report();
    }).catch(() => { if (!current) return; failed.push("历史分析记录暂时无法读取"); report(); });
    void loadRequirementTree(project.id).then(tree => {
      if (current) setNames(Object.fromEntries(flattenRequirements(tree).map(node => [node.entityId, node.title])));
    }).catch(() => undefined);
    return () => { current = false; };
  }, [active, project.id, historyRevision]);
  useEffect(() => { if (targetTaskId) { focusLegacy(`task:${targetTaskId}`); onTaskLocated(); } }, [targetTaskId, onTaskLocated, focusLegacy]);
  useEffect(() => { if (targetRun) focusLegacy(`reverse:${targetRun.runId}`); }, [targetRun, focusLegacy]);
  useEffect(() => {
    if (!entry) return;
    setLegacyFocus(null);
    setPanelEntry(entry);
    onEntryHandled();
  }, [entry, onEntryHandled]);
  const legacyItems = useMemo(() => [
    ...tasks.map(task => ({ id: `task:${task.id}`, name: names[task.storyId] ?? task.storyId, status: phases[task.id] ?? (task.stopPending ? "stopping" : task.status) })),
    ...runs.map(run => ({ id: `reverse:${run.id}`, name: `分析记录 · ${run.id.replace(/^reverse-run-/, "").slice(0, 12)}`, status: run.state })),
  ], [tasks, runs, names, phases]);
  const updateTask = (fresh: api.ExecutionTask, phase: string) => {
    setTasks(prior => prior.map(task => task.id === fresh.id && task.projectId === fresh.projectId && fresh.revision >= task.revision && fresh.fencingToken >= task.fencingToken ? fresh : task));
    setPhases(prior => prior[fresh.id] === phase ? prior : { ...prior, [fresh.id]: phase });
  };
  const openNewInputPlan = async (task: api.ExecutionTask, isCurrent: () => boolean) => {
    if (task.projectId !== project.id || !task.featureId) throw new Error("原任务不属于当前项目或缺少执行特性。");
    const tree = await loadRequirementTree(project.id);
    if (!isCurrent()) return;
    const features = flattenRequirements(tree).filter(node => node.kind === "feature" && node.entityId === task.featureId);
    if (features.length !== 1) throw new Error("无法唯一核对原任务所属 Feature，请先修复需求关系。");
    setInputPlan({ feature: features[0], taskId: task.id });
  };
  const legacyDetail = (id: string) => {
    const task = tasks.find(item => id === `task:${item.id}`);
    if (task) return <div className="task-legacy-detail">
      <header className="task-legacy-header"><h2>{names[task.storyId] ?? task.storyId}</h2><span className={`task-badge ${taskStatus(task.status).cls}`}>{taskStatus(task.status).label}</span><p>历史任务记录 · {task.storyId} · {task.id}</p></header>
      <TaskExecutionDetail key={task.id} projectId={project.id} task={task} active={active} onTask={updateTask} onRequirements={onRequirements} onNewInputPlan={openNewInputPlan} statusLabel={taskStatus} describeEvent={eventDescription} />
      <LegacySyncRecords project={project} />
    </div>;
    const run = runs.find(item => id === `reverse:${item.id}`);
    return run ? <ReverseDispatchRuns key={run.id} projectId={project.id} active={active} targetRun={{ runId: run.id }} detailOnly onOpenOriginal={setLegacyReverseRunId} /> : <Empty title="历史记录暂未读取" action={<button className="btn" onClick={() => setHistoryRevision(value => value + 1)}>重新读取</button>} />;
  };
  return <div className="task-unified-host" data-ui-version="UI-CR143-v1">
    {historyError && <div className="task-unified-warning" role="alert"><span>{historyError}</span><button className="btn sm" onClick={() => setHistoryRevision(value => value + 1)}>重试</button></div>}
    <Suspense fallback={<PanelSkeleton title="加载编排画布…" />}><OrchestrationPanel project={project} active={active} runFocus={targetFlow} entry={panelEntry}
      requirementAdapter={{ Picker: RequirementFlowPicker, generate: generateRequirementFlow }}
      legacyItems={legacyItems} legacyDetail={legacyDetail} legacyFocus={legacyFocus} legacyFocusNonce={legacyFocusNonce} />
    </Suspense>
    {inputPlan && <RequirementsDispatch project={project} node={inputPlan.feature} feature={inputPlan.feature} newPlanFromTaskId={inputPlan.taskId}
      onClose={() => setInputPlan(null)} onPrepared={taskId => { setInputPlan(null); focusLegacy(`task:${taskId}`); setHistoryRevision(value => value + 1); }} />}
    {legacyReverseRunId && <Modal title="历史逆向候选（旧版记录）" width={1100} heightRatio={0.9} onClose={() => setLegacyReverseRunId(null)}>
      <ReverseReview project={project} active={active && !!legacyReverseRunId} runFocus={{ runId: legacyReverseRunId }} onOpenOrchestration={() => { setLegacyReverseRunId(null); setPanelEntry({ direction: "reverse", nonce: Date.now() }); }} onClose={() => setLegacyReverseRunId(null)} onAccepted={() => setLegacyReverseRunId(null)} onViewRun={() => { focusLegacy(`reverse:${legacyReverseRunId}`); setLegacyReverseRunId(null); }} />
    </Modal>}
  </div>;
}

function normalizePath(path: string) { return path.replace(/\\/g, "/").replace(/^\/\/?\?\//, "").replace(/\/$/, "").toLowerCase(); }

function LegacySyncRecords({ project }: { project: api.Project }) {
  const [visited, setVisited] = useState(false);
  return <details className="dispatch-sync-records" onToggle={event => { if (event.currentTarget.open) setVisited(true); }}>
    <summary>同步记录</summary>
    <div className="dispatch-sync-content">{visited && <SyncPane project={project} />}</div>
  </details>;
}

/* ============ 需求 ============ */

function RequirementsPane(props: { project: api.Project; onOpenOrchestration: () => void; focusEntityId?: string | null; onFocusDone?: () => void; onPrepared: (taskId: string) => void; onOpenModel?: (model: import("./requirementModels").DesignModel) => void; active?: boolean }) {
  const { project } = props;
  const [tree, setTree] = useState<RequirementNode[]>([]);
  const [manifest, setManifest] = useState<api.RequirementSources | null>(null);
  const [loading, setLoading] = useState(true);
  const [errors, setErrors] = useState<string[]>([]);
  const [revision, setRevision] = useState(0);
  const request = useRef(0);
  const [editTarget, setEditTarget] = useState<RequirementNode | null>(null);
  const [createParent, setCreateParent] = useState<RequirementNode | null>(null);
  const [createOpen, setCreateOpen] = useState(false);
  const [delTarget, setDelTarget] = useState<RequirementNode | null>(null);
  const [generation, setGeneration] = useState<{ node: RequirementNode; name: string; requestId: string; sourceVersion?: string; state: "planning" | "failed" | "unavailable"; message: string; activeTaskIds?: string[]; sourceChanged?: boolean } | null>(null);
  const generationBusy = useRef(false);
  const generationEpoch = useRef(0);
  useEffect(() => () => { generationEpoch.current++; }, [project.id]);
  const generate = async (node: RequirementNode, original?: { name: string; requestId: string; sourceVersion?: string }, displayedContent?: string) => {
    if (generationBusy.current) return;
    const scope = requirementScope(node);
    if (!scope) return;
    const epoch = generationEpoch.current;
    const name = original?.name ?? Array.from(`${node.title} · 编排`).slice(0, 100).join("");
    const requestId = original?.requestId ?? requirementFlowRequestId();
    let sourceVersion = original?.sourceVersion;
    generationBusy.current = true;
    setGeneration({ node, name, requestId, state: "planning", message: "正在根据当前需求生成节点和提示词；完成后打开可编辑流程。" });
    try {
      sourceVersion ??= displayedContent === undefined ? undefined : await requirementDocumentVersion(displayedContent);
      if (epoch !== generationEpoch.current) return;
      const result = await generateRequirementFlow({ projectId: project.id, scope: { ...scope, ...(sourceVersion ? { version: sourceVersion } : {}) }, name, requestId });
      if (epoch !== generationEpoch.current) return;
      setGeneration(null);
      props.onPrepared(result.flowId);
    } catch (error) {
      if (epoch !== generationEpoch.current) return;
      const failure = requirementFlowFailure(error);
      const activeTaskIds = requirementFlowActiveTasks(error);
      const sourceChanged = failure.sourceChanged;
      setGeneration({ node, name, requestId, sourceVersion, state: failure.unavailable ? "unavailable" : "failed", message: activeTaskIds.length ? "当前范围已有活动任务，未重复生成或执行。请选择已有记录查看。" : failure.message, activeTaskIds, sourceChanged });
    } finally { if (epoch === generationEpoch.current) generationBusy.current = false; }
  };
  /* UI-CR066 r2：模型文档跳转到「设计 → 数据库」页签，定位到对应文件。 */
  const [designTarget, setDesignTarget] = useState<{ section: "PRD" | "UI" | "LLD" | "DB"; path: string } | null>(null);
  const addChild = (parent: RequirementNode | null) => { setCreateParent(parent); setCreateOpen(true); };
  /* CR-163：写文档后必须绕过共享缓存（force），单纯切页签/重进则复用上次结果。 */
  const reload = useCallback(async (force = false) => {
    const seq = ++request.current;
    setLoading(true);
    const results = await Promise.allSettled([loadRequirementTree(project.id, force), loadRequirementManifest(project.id, force)]);
    if (request.current !== seq) return;
    const [indexed, sources] = results, failures: string[] = [];
    if (indexed.status === "fulfilled") setTree(indexed.value);
    else { setTree([]); failures.push(`需求关系索引读取失败：${String(indexed.reason)}`); }
    if (sources.status === "fulfilled" && normalizedSource("", sources.value.rootUri) === normalizedSource("", project.rootUri)) setManifest(sources.value);
    else { setManifest(null); failures.push(sources.status === "rejected" ? `完整源清单读取失败：${String(sources.reason)}；不能证明全文完整。` : "源清单根目录与当前项目不一致，未读取该清单正文。"); }
    setErrors(failures); setRevision(value => value + 1); setLoading(false);
  }, [project.id, project.rootUri]);
  useEffect(() => { void reload(); return () => { request.current++; }; }, [reload]);
  const sources = useMemo(() => mergeRequirementSources(project.id, project.rootUri, tree, manifest), [project.id, project.rootUri, tree, manifest]);
  /* UI-CR073：导图右侧面板的就地编辑与新建（不再弹窗），与弹窗共用同一套表单与写回规则。 */
  const [panelEdit, setPanelEdit] = useState<RequirementNode | null>(null);
  const [panelCreate, setPanelCreate] = useState<{ parent: RequirementNode | null; kind: RequirementNode["kind"] } | null>(null);
  const closePanel = useCallback(() => { setPanelEdit(null); setPanelCreate(null); }, []);
  return <>
    <div style={{flex:1,minHeight:0,display:"contents"}}>
    <RequirementsReading key={JSON.stringify([project.id, project.rootUri])} project={project} sources={sources} loading={loading} errors={errors} warnings={manifest?.warnings ?? []} complete={manifest !== null} revision={revision}
      focusEntityId={props.focusEntityId} onFocusDone={props.onFocusDone} onReload={() => void reload(true)} onNew={() => addChild(null)} onAddChild={addChild} onEdit={setEditTarget} onDelete={setDelTarget} onDispatch={(node, content) => void generate(node, undefined, content)} onOpenModel={props.onOpenModel}
      dispatching={generation?.state === "planning"}
      dispatchNotice={generation && <div className={`requirement-flow-notice ${generation.state}`} role={generation.state === "planning" ? "status" : "alert"} aria-live="polite">
        <div><strong>{generation.state === "planning" ? "规划中" : generation.state === "unavailable" ? "规划能力不可用" : "生成失败"} · {generation.node.title}</strong><p>{generation.message}</p></div>
        {generation.activeTaskIds?.map(id => <button key={id} className="btn sm" onClick={() => locateExistingRequirementTask(project.id, id)}>查看任务 {id.replace(/^task-/, "").slice(0, 8)}</button>)}
        {generation.state !== "planning" && !generation.activeTaskIds?.length && <><button className="btn sm" onClick={() => void generate(generation.node, generation.sourceChanged ? undefined : generation)}>{generation.sourceChanged ? "重新核对并生成" : "重试"}</button><button className="btn sm" onClick={props.onOpenOrchestration}>从空白开始</button></>}
      </div>}
      panelEdit={panelEdit}
      panelEditForm={panelEdit ? <NodeEditorPanel project={project} node={panelEdit} onClose={closePanel} onSaved={() => { closePanel(); void reload(true); }} /> : null}
      panelCreate={panelCreate}
      panelCreateForm={panelCreate ? <NodeEditorPanel project={project} parent={panelCreate.parent} kind={panelCreate.kind} tree={tree} onClose={closePanel} onSaved={() => { closePanel(); void reload(true); }} /> : null}
      onPanelEdit={node => { setPanelCreate(null); setPanelEdit(node); }}
      onPanelCreate={(parent, kind) => { setPanelEdit(null); setPanelCreate({ parent, kind }); }}
    />
    </div>
    {editTarget && <DocEditModal project={project} node={editTarget} onClose={() => setEditTarget(null)} onSaved={() => { setEditTarget(null); void reload(true); }} />}
    {createOpen && <CreateNodeModal project={project} parent={createParent} tree={tree} onClose={() => setCreateOpen(false)} onCreated={() => { setCreateOpen(false); void reload(true); }} />}
    {delTarget && <DeleteNodeModal project={project} node={delTarget} onClose={() => setDelTarget(null)} onDeleted={() => { setDelTarget(null); void reload(true); }} />}
  </>;
}

/** CR-047：Story/Bug 沿父链找唯一Feature；父链缺失或父不是Feature时不猜测。 */
function findAncestorFeature(tree: RequirementNode[], entityId: string): RequirementNode | null {
  const flat = flattenRequirements(tree);
  const self = flat.find(n => n.entityId === entityId);
  if (!self) return null;
  const seen = new Set([self.entityId]);
  let parentId = self.parentId;
  while (parentId) {
    if (seen.has(parentId)) return null;
    seen.add(parentId);
    const parent = flat.find(n => n.entityId === parentId);
    if (!parent) return null;
    if (parent.kind === "feature") return parent;
    if (parent.kind !== "epic") return null;
    parentId = parent.parentId;
  }
  return null;
}

function statusTag(status: string | null) {
  if (!status) return null;
  const cls = status === "已完成" ? "good" : status === "阻塞" || status === "取消" ? "bad" : status === "待验收" ? "warn" : "blue";
  return <span className={`tag ${cls}`}>{status}</span>;
}

function TreeLine(props: {
  node: RequirementNode; depth: number; showChildren: boolean;
  onOpen: (n: RequirementNode) => void; onEdit: (n: RequirementNode) => void;
  onDelete: (n: RequirementNode) => void; onAddChild: (n: RequirementNode | null) => void;
  onDispatch: (n: RequirementNode) => void;
}) {
  const [open, setOpen] = useState(props.depth < 1);
  const [menu, setMenu] = useState<{ left: number; top: number } | null>(null);
  const menuRef = useRef<HTMLDivElement>(null);
  const triggerRef = useRef<HTMLButtonElement>(null);
  const { node } = props;
  const hasChildren = node.children.length > 0 && props.showChildren;
  useEffect(() => {
    if (!menu) return;
    const outside = (e: MouseEvent) => { if (!menuRef.current?.contains(e.target as Node) && !triggerRef.current?.contains(e.target as Node)) setMenu(null); };
    const key = (e: KeyboardEvent) => { if (e.key === "Escape") { setMenu(null); triggerRef.current?.focus(); } };
    window.addEventListener("mousedown", outside); window.addEventListener("keydown", key);
    return () => { window.removeEventListener("mousedown", outside); window.removeEventListener("keydown", key); };
  }, [menu]);
  const menuAction = (fn: () => void) => { setMenu(null); fn(); };
  return <div className="req-branch">
    <div className={`req-line row ${node.kind}`} style={{ paddingLeft: 8 + props.depth * 20 }} onDoubleClick={() => props.onOpen(node)}>
      {hasChildren ? <button className="req-caret" aria-label={open ? "折叠" : "展开"} aria-expanded={open} onClick={() => setOpen(!open)}><Icon name={open ? "chevronDown" : "chevronRight"} size={14} /></button> : <span className="req-caret req-caret-empty" />}
      <span className={`req-kind-dot ${node.kind}`} /><span className="req-id">{node.entityId}</span>
      <button className="req-title ellipsis" onClick={() => props.onOpen(node)} title={node.title}>{node.title}</button>
      {statusTag(node.status)}
      <button ref={triggerRef} className="req-more" aria-label={`更多操作 ${node.entityId}`} aria-haspopup="menu" aria-expanded={!!menu} onClick={e => {
        const r = e.currentTarget.getBoundingClientRect();
        setMenu(menu ? null : { left: Math.max(8, Math.min(r.right - 184, window.innerWidth - 192)), top: Math.max(8, Math.min(r.bottom + 4, window.innerHeight - 190)) });
      }}><Icon name="more" size={14} /></button>
    </div>
    {menu && <div ref={menuRef} className="req-menu" role="menu" style={menu}>
      {(node.kind === "epic" || node.kind === "feature") && <button role="menuitem" onClick={() => menuAction(() => props.onAddChild(node))}><Icon name="plus" size={14} /> {node.kind === "epic" ? "新增特性" : "新增用户故事"}</button>}
      <button role="menuitem" onClick={() => menuAction(() => props.onEdit(node))}>编辑</button>
      <button role="menuitem" disabled={node.kind === "vision"} onClick={() => menuAction(() => props.onDispatch(node))}>派发{node.kind === "story" || node.kind === "bug" ? "" : "范围"}</button>
      <div className="menu-sep" />
      <button role="menuitem" className="danger" disabled={node.kind === "vision"} onClick={() => menuAction(() => props.onDelete(node))}>删除</button>
    </div>}
    {open && hasChildren && node.children.map(c => <TreeLine key={c.entityId} {...props} node={c} depth={props.depth + 1} />)}
  </div>;
}

function DeleteNodeModal({ project, node, onClose }: { project: api.Project; node: RequirementNode; onClose: () => void; onDeleted: () => void }) {
  const reason = node.children.length ? `存在 ${node.children.length} 个直接子项，必须先处理子项，不能级联删除。` : "任务／设计引用关系尚不能完整核验，暂不允许删除文档。";
  return <Modal title="删除需求" onClose={onClose} width={460} heightRatio={0.3} footer={<><button className="btn" onClick={onClose}>取消</button><button className="btn danger" disabled>删除</button></>}>
    <p>删除「{node.entityId} {node.title}」？</p><div className="requirement-note">{reason}</div><div className="small muted">项目：{project.name}；不会移除磁盘文档或子项。</div>
  </Modal>;
}

function DispatchModal({ project, tree, node, newPlanFromTaskId, onClose, onPrepared }: { project: api.Project; tree: RequirementNode[]; node: RequirementNode; newPlanFromTaskId?: string; onClose: () => void; onPrepared: (taskId: string) => void }) {
  // CR-047：从所选范围直接解析唯一Feature；Story上溯Feature，Feature即自身；Epic/全范围不猜一个Feature。
  const feature = node.kind === "feature" ? node : node.kind === "story" || node.kind === "bug"
    ? findAncestorFeature(tree, node.entityId) : null;
  const featureBlocked = !feature || node.kind === "epic" || node.kind === "vision";
  if (featureBlocked || !feature) return <Modal title="派发预检" onClose={onClose} width={760} footer={<button className="btn primary" onClick={onClose}>返回需求</button>}>
    <div className="requirement-note" role="alert">{node.kind === "epic" ? "不能把多个 Feature 合并到一次受管执行。请选择单个 Feature 或它下面的 Story。" : "无法从当前 Story 确定唯一 Feature，请先修复需求父级关系。"}</div>
  </Modal>;
  return <RequirementsDispatch project={project} node={node} feature={feature} newPlanFromTaskId={newPlanFromTaskId} onClose={onClose} onPrepared={onPrepared} />;
}

function DocEditModal(props: { project: api.Project; node: RequirementNode; onClose: () => void; onSaved: () => void }) {
  const toast = useToast();
  const [text, setText] = useState<string | null>(null);
  const [form, setForm] = useState<NodeForm>(blankNodeForm);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  useEffect(() => {
    let alive = true;
    api.fsReadFile(props.project.rootUri, props.node.sourceUri).then(md => {
      if (!alive) return;
      setText(md);
      const fm = frontMatter(md), body = stripFrontMatter(md);
      setForm({ title: fm.title ?? props.node.title, status: fm.status ?? props.node.status ?? "待澄清", owner: fm.owner ?? "", summary: fm.summary ?? "", estimate: fm.estimate ?? "", acs: acSection(body), body });
    }).catch(e => { if (alive) setError(String(e)); });
    return () => { alive = false; };
  }, [props.node, props.project.rootUri]);
  const save = async () => {
    if (text === null || busy) return;
    if (!form.title.trim()) return toast("标题不能为空", "warn");
    setBusy(true);
    try {
      const latest = await api.fsReadFile(props.project.rootUri, props.node.sourceUri);
      if (latest !== text) return toast("磁盘文档已变化，请关闭并重新载入后合并；当前草稿保留。", "warn");
      let body = form.body;
      if ((props.node.kind === "story" || props.node.kind === "bug") && form.acs !== acSection(stripFrontMatter(text))) body = writeAcSection(body, form.acs);
      const originalFm = /^---\r?\n[\s\S]*?\r?\n---(?:\r?\n|$)/.exec(text)?.[0] ?? "";
      const content = patchFrontMatter(originalFm + body, { title: form.title.trim(), status: form.status, owner: form.owner, summary: form.summary, estimate: form.estimate });
      await api.fsWriteFile(props.project.rootUri, props.node.sourceUri, content);
      toast("已保存"); props.onSaved();
    } catch (e) { toast(String(e), "err"); } finally { setBusy(false); }
  };
  return <Modal title={`编辑 ${props.node.entityId}`} onClose={() => { if (!busy) props.onClose(); }} width={620} footer={<><button className="btn" disabled={busy} onClick={props.onClose}>取消</button><button className="btn primary" disabled={busy || text === null} onClick={save}>{busy ? "保存中…" : "保存"}</button></>}>
    {error ? <Empty title="读取文档失败" desc={error} /> : text === null ? <Empty title="加载中…" /> : <NodeFields kind={props.node.kind} form={form} setForm={setForm} parent={props.node.parentId ?? props.project.name} disabled={busy} />}
  </Modal>;
}


function CreateNodeModal(props: { project: api.Project; parent: RequirementNode | null; tree: RequirementNode[]; onClose: () => void; onCreated: () => void }) {
  const toast = useToast();
  const { parent } = props;
  const kind = parent === null ? "epic" : parent.kind === "epic" ? "feature" : "story";
  const [form, setForm] = useState<NodeForm>(() => ({ ...blankNodeForm(), body: defaultRequirementBody(kind) }));
  const [busy, setBusy] = useState(false);
  const create = async () => {
    if (!form.title.trim()) return toast("标题不能为空", "warn");
    if (busy) return;
    setBusy(true);
    try {
      const prefix = kind === "epic" ? "EPIC" : kind === "feature" ? "FEAT" : "STORY";
      const dir = `docs/Plan/${KIND_DIR[kind]}`;
      const siblings = await api.fsListDir(props.project.rootUri, dir);
      const ids = [...collectIds(await loadRequirementTree(props.project.id)), ...siblings.map(f => f.name.split(/[-：]/).slice(0, 2).join("-"))];
      const max = ids.filter(id => id.startsWith(`${prefix}-`)).reduce((m, id) => Math.max(m, Number(/(\d+)$/.exec(id)?.[1] ?? 0)), 0);
      const entityId = `${prefix}-${String(max + 1).padStart(3, "0")}`;
      const file = `${dir}/${entityId}.md`;
      if (siblings.some(f => f.name === `${entityId}.md`)) return toast("编号已被占用，请重试", "warn");
      const header = `# ${entityId}：${form.title.trim()}\n\n`;
      const acs = form.acs.split(/\r?\n/).filter(line => line.trim()).map((line, i) => /AC-/.test(line) ? line : `- AC-${entityId}-${String(i + 1).padStart(2, "0")}：${line}`).join("\n");
      const body = kind === "story" ? writeAcSection(header + form.body, acs) : header + form.body;
      const content = patchFrontMatter(body, { id: entityId, type: kind, ...(parent ? { parent: parent.entityId } : {}), status: form.status, owner: form.owner, title: form.title.trim(), summary: form.summary, estimate: form.estimate });
      await api.fsWriteFile(props.project.rootUri, file, content);
      toast(`已创建 ${entityId}`); props.onCreated();
    } catch (e) { toast(`创建失败：${String(e)}；请确认 docs/Plan/${KIND_DIR[kind]} 目录已存在。`, "err"); } finally { setBusy(false); }
  };
  return <Modal title={parent ? `在 ${parent.entityId} 下新建` : "新建史诗"} onClose={() => { if (!busy) props.onClose(); }} width={620} footer={<><button className="btn" disabled={busy} onClick={props.onClose}>取消</button><button className="btn primary" disabled={busy} onClick={create}>{busy ? "创建中…" : "创建"}</button></>}>
    <NodeFields kind={kind} form={form} setForm={setForm} parent={parent ? `${parent.entityId} · ${parent.title}` : props.project.name} disabled={busy} />
  </Modal>;
}


/** UI-CR073：导图右侧就地编辑／新建面板。
 *  与 DocEditModal、CreateNodeModal 共用 NodeFields 与 front matter 规则；
 *  不弹窗、不切换阅读方式，保存后由外层重新扫描需求源。 */
function NodeEditorPanel(props: {
  project: api.Project;
  node?: RequirementNode;
  parent?: RequirementNode | null;
  kind?: RequirementNode["kind"];
  tree?: RequirementNode[];
  onClose: () => void;
  onSaved: () => void;
}) {
  const toast = useToast();
  const editing = Boolean(props.node);
  const parent = props.parent ?? null;
  const kind: RequirementNode["kind"] = props.node?.kind ?? props.kind ?? (parent === null ? "epic" : parent.kind === "epic" ? "feature" : "story");
  const [text, setText] = useState<string | null>(editing ? null : "");
  const [form, setForm] = useState<NodeForm>(() => ({ ...blankNodeForm(), body: props.node ? "" : defaultRequirementBody(kind) }));
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    if (!props.node) return;
    let alive = true;
    api.fsReadFile(props.project.rootUri, props.node.sourceUri).then(md => {
      if (!alive) return;
      setText(md);
      const fm = frontMatter(md), body = stripFrontMatter(md);
      setForm({ title: fm.title ?? props.node!.title, status: fm.status ?? props.node!.status ?? "待澄清", owner: fm.owner ?? "", summary: fm.summary ?? "", estimate: fm.estimate ?? "", acs: acSection(body), body });
    }).catch(e => { if (alive) setError(String(e)); });
    return () => { alive = false; };
  }, [props.node, props.project.rootUri]);

  const save = async () => {
    if (busy) return;
    if (!form.title.trim()) return toast("标题不能为空", "warn");
    setBusy(true);
    try {
      if (props.node && props.node.sourceUri) {
        if (text === null) return;
        const latest = await api.fsReadFile(props.project.rootUri, props.node.sourceUri);
        if (latest !== text) return toast("磁盘文档已变化，请关闭面板重新载入后合并；当前草稿保留。", "warn");
        let body = form.body;
        if ((kind === "story" || kind === "bug") && form.acs !== acSection(stripFrontMatter(text))) body = writeAcSection(body, form.acs);
        const originalFm = /^---\r?\n[\s\S]*?\r?\n---(?:\r?\n|$)/.exec(text)?.[0] ?? "";
        const content = patchFrontMatter(originalFm + body, { title: form.title.trim(), status: form.status, owner: form.owner, summary: form.summary, estimate: form.estimate });
        await api.fsWriteFile(props.project.rootUri, props.node.sourceUri, content);
        toast("已保存");
      } else {
        const prefix = kind === "epic" ? "EPIC" : kind === "feature" ? "FEAT" : "STORY";
        const dir = `docs/Plan/${KIND_DIR[kind]}`;
        const siblings = await api.fsListDir(props.project.rootUri, dir);
        const ids = [...collectIds(await loadRequirementTree(props.project.id)), ...siblings.map(f => f.name.split(/[-：]/).slice(0, 2).join("-"))];
        const max = ids.filter(id => id.startsWith(`${prefix}-`)).reduce((m, id) => Math.max(m, Number(/(\d+)$/.exec(id)?.[1] ?? 0)), 0);
        const entityId = `${prefix}-${String(max + 1).padStart(3, "0")}`;
        const file = `${dir}/${entityId}.md`;
        if (siblings.some(f => f.name === `${entityId}.md`)) return toast("编号已被占用，请重试", "warn");
        const header = `# ${entityId}：${form.title.trim()}\n\n`;
        const acs = form.acs.split(/\r?\n/).filter(line => line.trim()).map((line, i) => /AC-/.test(line) ? line : `- AC-${entityId}-${String(i + 1).padStart(2, "0")}：${line}`).join("\n");
        const body = kind === "story" ? writeAcSection(header + form.body, acs) : header + form.body;
        const content = patchFrontMatter(body, { id: entityId, type: kind, ...(parent ? { parent: parent.entityId } : {}), status: form.status, owner: form.owner, title: form.title.trim(), summary: form.summary, estimate: form.estimate });
        await api.fsWriteFile(props.project.rootUri, file, content);
        toast(`已创建 ${entityId}`);
      }
      props.onSaved();
    } catch (e) {
      toast(`保存失败：${String(e)}${editing ? "" : `；请确认 docs/Plan/${KIND_DIR[kind]} 目录已存在。`}`, "err");
    } finally { setBusy(false); }
  };

  const title = editing ? `编辑 ${props.node!.entityId}` : parent ? `在 ${parent.entityId} 下新建${kind === "feature" ? "特性" : "用户故事"}` : "新建史诗";
  return <aside className="req-map-detail req-map-editor" role="dialog" aria-label={title} data-panel-kind={kind} data-panel-mode={editing ? "edit" : "create"}>
    <header className="req-map-detail-head">
      <span className={`req-kind ${kind}`}>{kind === "epic" ? "Epic" : kind === "feature" ? "Feature" : kind === "bug" ? "Bug" : "Story"}</span>
      <b>{editing ? props.node!.entityId : "新建"}</b>
      <span className="caption">{editing ? "编辑" : "未保存"}</span>
      <button className="icon-btn" aria-label="关闭面板" disabled={busy} onClick={props.onClose}><Icon name="x" size={14} /></button>
    </header>
    <div className="req-map-detail-scroll">
      {error ? <Empty title="读取文档失败" desc={error} />
        : editing && text === null ? <Empty title="加载中…" />
          : <NodeFields kind={kind} form={form} setForm={setForm} parent={parent ? `${parent.entityId} · ${parent.title}` : props.node?.parentId ?? props.project.name} disabled={busy} />}
    </div>
    <footer className="req-map-detail-foot">
      <button className="btn sm primary" disabled={busy || (editing && text === null)} onClick={save}>{busy ? "保存中…" : editing ? "保存" : "创建"}</button>
      <button className="btn sm" disabled={busy} onClick={props.onClose}>取消</button>
    </footer>
  </aside>;
}

function collectIds(nodes: RequirementNode[]): string[] {
  const out: string[] = [];
  const walk = (ns: RequirementNode[]) => {
    for (const n of ns) {
      out.push(n.entityId);      walk(n.children);
    }
  };
  walk(nodes);
  return out;
}

/* ============ 设计 ============ */

const DESIGN_SECTIONS = [
  { key: "PRD", label: "PRD", title: "产品需求文档", icon: "fileText" },
  { key: "UI", label: "UI", title: "界面与交互设计", icon: "layers" },
  { key: "LLD", label: "方案", title: "技术实现方案", icon: "code" },
  { key: "DB", label: "模型", title: "数据库设计", icon: "database" },
] as const;
const DESIGN_FULL_READ_LIMIT = 1024 * 1024;
// 设计资料只在用户展开或滚动到底时续页；不再设置第二次字节上限，
// 避免单层目录超过 32 MiB 后又因前端缓存预算重现同一故障。
// DOM 仍由上面的虚拟行窗口限制，项目切换时四个会话统一释放。
const DESIGN_DIRECTORY_CACHE_BYTES = Number.POSITIVE_INFINITY;
type DesignSection = typeof DESIGN_SECTIONS[number]["key"];
interface DesignDraft { saved: string; text: string; editing: boolean }

export function DesignPane({ project, focus }: { project: api.Project; focus?: { section: DesignSection; path?: string; modelId?: string } | null }) {
  const toast = useToast();
  const [section, setSection] = useState<DesignSection>("PRD");
  const [currentBySection, setCurrentBySection] = useState<Partial<Record<DesignSection, string>>>({});
  const [browseBySection, setBrowseBySection] = useState<Partial<Record<DesignSection, string>>>({});
  const [drafts, setDrafts] = useState<Record<string, DesignDraft>>({});
  const [reading, setReading] = useState(false);
  const [readError, setReadError] = useState<string | null>(null);
  const [windowOnly, setWindowOnly] = useState(false);
  const [html, setHtml] = useState("");
  const [directoryVersion, setDirectoryVersion] = useState(0);
  const [fileViewport, setFileViewport] = useState({ top: 0, height: 360 });
  const rootRef = useRef<HTMLDivElement>(null);
  const tocPane = usePaneWidth(`project:${project.id}`, "design-toc", { default: 240, min: 160, max: 360, side: "right", containerRef: rootRef, reserve: 56, minCenter: 320, overlayInset: 56 });
  const [busy, setBusy] = useState(false);
  /* CR-216：设计「模型」分区不再读项目 docs/DB 文件，改为读取应用 SQLite 的设计模型库（一表一模型）。 */
  const [models, setModels] = useState<DesignModel[]>([]);
  const [modelState, setModelState] = useState<"idle" | "loading" | "ready" | "error">("idle");
  const [modelError, setModelError] = useState<string | null>(null);
  const [modelSelected, setModelSelected] = useState<string | null>(null);
  const [modelReload, setModelReload] = useState(0);
  /* UI-CR073：HTML 设计文件的预览／源码切换（预览为默认）。 */
  const [sourceView, setSourceView] = useState(false);
  const docRef = useRef<HTMLDivElement>(null);
  const fileListRef = useRef<HTMLDivElement>(null);
  const sessions = useMemo(() => {
    const result = {} as Record<DesignSection, DirectoryTreeSession>;
    for (const item of DESIGN_SECTIONS) {
      const rootPath = `docs/${item.key}`;
      result[item.key] = new DirectoryTreeSession((path, cursor) => {
        const target = path ? projectRelativePath(project.rootUri, path) : rootPath;
        const normalizedRoot = normalizePath(rootPath), normalizedTarget = normalizePath(target);
        if (normalizedTarget !== normalizedRoot && !normalizedTarget.startsWith(`${normalizedRoot}/`)) {
          return Promise.reject(new Error("设计资料目录超出当前分区"));
        }
        return editorPerf.directoryPage(project.rootUri, target, cursor, true);
      }, { maxDirectories: 32, maxBytes: DESIGN_DIRECTORY_CACHE_BYTES });
    }
    return result;
  }, [project.rootUri]);
  useEffect(() => () => { for (const session of Object.values(sessions)) session.dispose(); }, [sessions]);
  const tree = sessions[section];
  useEffect(() => {
    /* CR-216：模型分区读取应用数据库（design_model_list），不再列出或读取项目 docs/DB 文件。 */
    if (section === "DB") return;
    const unsubscribe = tree.subscribe(() => setDirectoryVersion(value => value + 1));
    if (!tree.root.loaded && !tree.root.loading) void tree.ensure("");
    return unsubscribe;
  }, [tree, section]);
  const requestedBrowsePath = browseBySection[section] ?? "";
  const requestedNode = requestedBrowsePath ? tree.nodes.get(requestedBrowsePath) : undefined;
  const activeDirectory = requestedBrowsePath && !requestedNode?.isDir ? tree.root : requestedNode ?? tree.root;
  const browsePath = activeDirectory === tree.root ? "" : requestedBrowsePath;
  const entries = useMemo(() => (activeDirectory?.children ?? []).flatMap(path => {
    const node = tree.nodes.get(path);
    return node ? [node] : [];
  }), [activeDirectory?.children, tree, directoryVersion]);
  const fileRange = virtualRange(entries.length, fileViewport.top, fileViewport.height, 28, 8);
  const visibleEntries = entries.slice(fileRange.start, fileRange.end);
  useEffect(() => {
    if (!requestedBrowsePath || requestedNode?.isDir) return;
    setBrowseBySection(previous => ({ ...previous, [section]: "" }));
    void tree.ensure("");
  }, [requestedBrowsePath, requestedNode, section, tree]);
  useEffect(() => {
    if (!fileListRef.current) return;
    fileListRef.current.scrollTop = 0;
    setFileViewport(current => ({ ...current, top: 0 }));
  }, [browsePath, section]);
  useEffect(() => {
    const element = fileListRef.current;
    if (!element || typeof ResizeObserver === "undefined") return;
    const observer = new ResizeObserver(() => setFileViewport(current => current.height === element.clientHeight ? current : { ...current, height: element.clientHeight }));
    observer.observe(element);
    setFileViewport(current => ({ ...current, height: element.clientHeight || current.height }));
    return () => observer.disconnect();
  }, []);
  useEffect(() => {
    if (section !== "DB") return;
    let alive = true;
    setModelState("loading"); setModelError(null);
    void readDesignModels(project.id).then(list => {
      if (!alive) return;
      setModels(list); setModelState("ready");
      setModelSelected(previous => previous && list.some(model => model.id === previous) ? previous : list[0]?.id ?? null);
    }).catch(error => {
      if (!alive) return;
      setModels([]); setModelState("error"); setModelError(String(error));
    });
    return () => { alive = false; };
  }, [section, project.id, modelReload]);
  /* CR-216：从需求导图/预览打开模型时切到「模型」分区并选数据库中的该条模型；其它分区仍定位文件。 */
  useEffect(() => {
    if (!focus) return;
    setSection(focus.section);
    if (focus.section === "DB") {
      if (focus.modelId) setModelSelected(focus.modelId);
      setModelReload(value => value + 1);
      return;
    }
    if (focus.path) setCurrentBySection(previous => ({ ...previous, [focus.section]: focus.path! }));
  }, [focus]);
  const current = currentBySection[section] ?? null;
  useEffect(() => {
    if (current || !activeDirectory?.loaded) return;
    const first = entries.find(entry => !entry.isDir);
    if (first) setCurrentBySection(previous => previous[section] ? previous : ({ ...previous, [section]: first.path }));
  }, [activeDirectory?.loaded, current, entries, section]);
  useEffect(() => { setSourceView(false); }, [current]);
  const draft = current ? drafts[current] : null;
  useEffect(() => {
    setWindowOnly(false);
    if (!current || drafts[current]) { setReading(false); setReadError(null); return; }
    const knownSize = tree.nodes.get(current)?.size;
    if (knownSize !== null && knownSize !== undefined && knownSize > DESIGN_FULL_READ_LIMIT) {
      setReading(false);
      setReadError(null);
      setWindowOnly(true);
      return;
    }
    let alive = true;
    setReading(true); setReadError(null);
    api.fsReadFile(project.rootUri, current).then(text => {
      if (alive) setDrafts(prev => ({ ...prev, [current]: { saved: text, text, editing: false } }));
    }).catch(e => {
      if (!alive) return;
      const detail = String(e);
      if (detail.includes("LEGACY_FILE_TOO_LARGE")) setWindowOnly(true);
      else setReadError(detail);
    }).finally(() => { if (alive) setReading(false); });
    return () => { alive = false; };
  }, [current, project.rootUri, drafts]);
  const body = stripFrontMatter(draft?.text ?? "");
  const markdown = !!current && /\.(md|markdown)$/i.test(current);
  /* UI-CR073：HTML 设计文件走沙箱页面预览（不是源码）。 */
  const htmlPreview = !!current && /\.html?$/i.test(current);
  useEffect(() => {
    let alive = true;
    if (!markdown || !draft) { setHtml(""); return; }
    renderMarkdown(body).then(result => { if (alive) setHtml(result); }).catch(e => { if (alive) setReadError(String(e)); });
    return () => { alive = false; };
  }, [body, markdown]);
  const toc = markdown ? extractToc(body) : [];
  const fm = frontMatter(draft?.text ?? "");
  const patch = (update: Partial<DesignDraft>) => { if (current && draft) setDrafts(prev => ({ ...prev, [current]: { ...prev[current], ...update } })); };
  const save = async () => {
    if (!current || !draft || busy) return;
    setBusy(true);
    try {
      if (await api.fsReadFile(project.rootUri, current) !== draft.saved) return toast("磁盘文档已变化，当前草稿保留；请合并后再保存。", "warn");
      const content = draft.text;
      await api.fsWriteFile(project.rootUri, current, content);
      setDrafts(prev => ({ ...prev, [current]: { ...prev[current], saved: content, editing: false } }));
      toast("文档已保存到项目目录");
    } catch (e) { toast(String(e), "err"); } finally { setBusy(false); }
  };
  const exportDoc = () => {
    if (!draft || !current) return;
    const url = URL.createObjectURL(new Blob([draft.text], { type: "text/plain;charset=utf-8" }));
    const a = document.createElement("a"); a.href = url; a.download = current.split(/[\\/]/).pop() ?? "document.md"; a.click(); URL.revokeObjectURL(url);
  };
  const openDirectory = async (node: TreeNode) => {
    setBrowseBySection(previous => ({ ...previous, [section]: node.path }));
    await tree.ensure(node.path);
  };
  const goParent = () => {
    if (!browsePath) return;
    const parent = browsePath.replace(/[\\/][^\\/]+$/, "");
    const relative = projectRelativePath(project.rootUri, parent);
    const atRoot = normalizePath(relative) === normalizePath(`docs/${section}`);
    setBrowseBySection(previous => ({ ...previous, [section]: atRoot ? "" : parent }));
  };
  const extendDirectory = async () => {
    if (!activeDirectory?.cursor || activeDirectory.loading) return;
    const ok = await tree.next(browsePath);
    if (!ok && /CURSOR_EXPIRED|DIRECTORY_CHANGED/.test(activeDirectory.error ?? "")) await tree.refresh(browsePath);
  };
  const refreshDirectory = async () => {
    const ok = await tree.refresh(browsePath);
    if (!ok && activeDirectory.error) toast(activeDirectory.error, "err");
  };
  const browseLabel = browsePath ? `${projectRelativePath(project.rootUri, browsePath)}/` : `docs/${section}/`;
  const directoryError = activeDirectory?.error ?? null;
  const directoryLoading = Boolean(activeDirectory?.loading);
  const directoryLoaded = Boolean(activeDirectory?.loaded);
  const selectedModel = models.find(model => model.id === modelSelected) ?? null;
  if (section === "DB") {
    /* CR-216：模型区只读展示数据库中的设计模型（一表一模型，名称为「中文名（表名）」）。 */
    return <div ref={rootRef} className="design-shell">
      <nav className="design-rail" aria-label="设计资料">
        {DESIGN_SECTIONS.map(item => <button key={item.key} className={`rail-btn ${section === item.key ? "active" : ""}`} aria-label={item.title} aria-pressed={section === item.key} title={item.title} onClick={() => setSection(item.key)}><Icon name={item.icon} size={16} aria-hidden="true" /><span>{item.label}</span></button>)}
      </nav>
      <section className="design-main">
        <div className="design-topbar">
          <button className="btn sm design-current-path" title={selectedModel ? `${selectedModel.chineseName}（${selectedModel.tableName}）` : "设计模型库"} disabled={!selectedModel} onClick={() => tocPane.setVisible(true)}>
            <Icon name="database" size={14} /><span className="ellipsis">{selectedModel ? `${selectedModel.chineseName}（${selectedModel.tableName}）` : "设计模型库"}</span>
          </button>
          <span className="spacer" />
          <button className="btn sm" disabled={modelState === "loading"} onClick={() => setModelReload(value => value + 1)}><Icon name="refresh" size={14} />刷新模型</button>
          <PaneToggle pane={tocPane} label="模型列表" className="btn sm"><Icon name="panelRight" size={14} />模型列表</PaneToggle>
        </div>
        {modelState === "loading" && !selectedModel ? <Empty title="读取设计模型…" /> : modelState === "error" ? <Empty title="设计模型读取失败" desc={modelError ?? "未知错误"} action={<button className="btn sm" onClick={() => setModelReload(value => value + 1)}>重试</button>} /> : !selectedModel ? <Empty title="暂无设计模型" desc="设计模型存于应用数据库（一个模型对应一张数据表）；逆向流程写入模型后在此显示，不再读取项目 docs/DB 文件。" /> : (
          <article className="design-doc kb-content req-model-library" aria-label={`${selectedModel.title} 模型详情`}>
            <h2>{selectedModel.title}</h2>
            <p className="req-source">设计模型库 · 表 {selectedModel.tableName} · 一个模型对应一张数据表</p>
            {selectedModel.description && <p>{selectedModel.description}</p>}
            <h3>字段结构（{selectedModel.fields.length} 个字段）</h3>
            {selectedModel.fields.length ? <div className="req-model-table-scroll"><table>
              <thead><tr><th>序号</th><th>字段名</th><th>中文名</th><th>类型</th><th>是否必填</th><th>备注</th></tr></thead>
              <tbody>{[...selectedModel.fields].sort((a, b) => a.ordinal - b.ordinal).map(field => <tr key={field.ordinal}>
                <td>{field.ordinal}</td><td><code>{field.name}</code></td><td>{field.chineseName}</td><td><code>{field.type}</code></td><td>{field.required ? "是" : "否"}</td><td>{field.note || "—"}</td>
              </tr>)}</tbody>
            </table></div> : <p className="muted">设计模型库未登记该表的字段结构。</p>}
            <dl className="req-map-detail-meta">
              <dt>模型编号</dt><dd>{selectedModel.id}</dd>
              <dt>数据表</dt><dd>{selectedModel.tableName}</dd>
              <dt>中文名</dt><dd>{selectedModel.chineseName}</dd>
              <dt>关联特性</dt><dd>{selectedModel.featureIds.length ? selectedModel.featureIds.join("、") : "未关联特性"}</dd>
              <dt>更新时间</dt><dd>{selectedModel.updatedAt || "未登记"}</dd>
            </dl>
          </article>
        )}
      </section>
      <aside {...tocPane.paneProps} className={`design-toc ${tocPane.paneProps.className}`}>
        <ResizeHandle pane={tocPane} label="模型列表" />
        <section className="design-file-browser">
          <div className="design-file-head"><b>设计模型</b><span className="spacer" /><button className="icon-button" title="刷新模型列表" aria-label="刷新模型列表" disabled={modelState === "loading"} onClick={() => setModelReload(value => value + 1)}><Icon name="refresh" size={13} /></button><PaneClose pane={tocPane} label="模型列表" className="design-file-pane-close"><Icon name="x" size={14} /></PaneClose></div>
          <div className="design-browse-path mono" title="应用数据库 · design_model">设计模型库 · {models.length} 张表</div>
          <div className="design-file-list" role="tree" aria-label="设计模型列表">
            {models.map(model => <button key={model.id} role="treeitem" data-model-id={model.id} aria-selected={model.id === modelSelected} className={`design-browser-row ${model.id === modelSelected ? "selected" : ""}`} title={`${model.title} · ${model.id}`} onClick={() => setModelSelected(model.id)}><Icon name="database" size={14} /><span className="ellipsis">{model.title}</span></button>)}
            {modelState === "ready" && !models.length && <div className="design-browser-message">当前项目暂无设计模型</div>}
            {modelState === "loading" && <div className="design-browser-message" aria-live="polite">读取中…</div>}
          </div>
        </section>
        <div className="design-toc-info"><b>模型信息</b>
          <div className="meta-row"><span>编号</span><b>{selectedModel?.id || "未选择"}</b></div>
          <div className="meta-row"><span>数据表</span><b>{selectedModel?.tableName || "未登记"}</b></div>
          <div className="meta-row"><span>字段数</span><b>{selectedModel ? selectedModel.fields.length : "—"}</b></div>
          <div className="meta-row"><span>关联特性</span><b>{selectedModel?.featureIds.length ? selectedModel.featureIds.join("、") : "未关联"}</b></div>
          <span className="small muted">设计模型只存储于应用数据库；不再从项目 docs/DB 文件读取。</span>
        </div>
      </aside>
    </div>;
  }
  return <div ref={rootRef} className="design-shell">
    {/* UI-CR073（用户第 10 项）：左轨只保留四个分区入口；「关联需求」「目录」移出。 */}
    <nav className="design-rail" aria-label="设计资料">
      {DESIGN_SECTIONS.map(item => <button key={item.key} className={`rail-btn ${section === item.key ? "active" : ""}`} aria-label={item.title} aria-pressed={section === item.key} title={item.title} onClick={() => setSection(item.key)}><Icon name={item.icon} size={16} aria-hidden="true" /><span>{item.label}</span></button>)}
    </nav>
    <section className="design-main">
      <div className="design-topbar">
        <button className="btn sm design-current-path" title={current ? projectRelativePath(project.rootUri, current) : `docs/${section}/`} disabled={!current} onClick={() => tocPane.setVisible(true)}>
          <Icon name={current ? "fileText" : "folderOpen"} size={14} /><span className="ellipsis">{current ? projectRelativePath(project.rootUri, current) : `docs/${section}/`}</span>
        </button>
        <span className="spacer" />
        {/* UI-CR073：目录显隐移到顶部文档操作区（原先在左轨）。 */}
        <PaneToggle pane={tocPane} label="资料目录" className="btn sm"><Icon name="panelRight" size={14} />资料目录</PaneToggle>
        <button className="btn sm" disabled={!draft || busy || htmlPreview} onClick={() => patch({ editing: !draft?.editing })}>{draft?.editing ? "预览" : "编辑"}</button>
        <button className="btn sm" disabled={!draft} onClick={exportDoc}>导出</button>
      </div>
      {!current && !directoryLoaded && directoryLoading ? <Empty title="读取设计资料…" /> : !current && directoryError && !entries.length ? <Empty title="读取目录失败" desc={directoryError} action={<button className="btn sm" onClick={() => void refreshDirectory()}>重试</button>} /> : !current ? <Empty title={directoryLoaded && !entries.length ? "暂无设计文档" : "选择一个设计文档"} desc={directoryLoaded && !entries.length ? `项目 ${browseLabel} 下没有可列出的文件。不会载入示例或生成虚构版本。` : "从右侧资料目录选择文件；已有精确文档路径仍可直接打开。"} /> : windowOnly ? (
        <div className="design-large-document"><WindowPreview key={`${project.rootUri}:${current}`} rootUri={project.rootUri} path={current} onClose={() => setWindowOnly(false)} showClose={false} /></div>
      ) : readError ? <Empty title="无法读取此文档" desc={readError} /> : reading || !draft ? <Empty title="读取文档…" /> : htmlPreview ? (
        /* UI-CR073（用户第 9 项）：.html 设计文件渲染页面预览（沙箱 iframe），不再默认显示源码。 */
        <div className="design-preview-host">
          <div className="design-preview-bar">
            <span>页面预览（沙箱渲染，只读）</span><span className="spacer" />
            <button className="btn sm" onClick={() => setSourceView(prev => !prev)}>{sourceView ? "预览" : "源码"}</button>
          </div>
          {sourceView
            ? <pre className="design-source mono" style={{ flex: "1 1 auto", overflow: "auto", margin: 0, padding: 16 }}>{draft.text}</pre>
            : <iframe className="design-preview-frame" title={`设计页面预览：${projectRelativePath(project.rootUri, current)}`} sandbox="" referrerPolicy="no-referrer" srcDoc={draft.text} />}
          <div className="design-preview-note">预览不执行脚本、不加载外部资源；相对路径的资源不会显示。</div>
        </div>
      ) : draft.editing ? (
        <div className="design-edit"><textarea className="textarea mono" spellCheck={false} value={draft.text} disabled={busy} onChange={e => patch({ text: e.target.value })} />
          <div className="row"><button className="btn primary sm" disabled={busy} onClick={save}>{busy ? "保存中…" : "保存"}</button><button className="btn sm" disabled={busy} onClick={() => patch({ text: draft.saved, editing: false })}>取消</button><span className="small muted">{draft.text === draft.saved ? "无未保存修改" : "未保存草稿"}</span></div>
        </div>
      ) : markdown ? <div ref={docRef} className="design-doc kb-content" dangerouslySetInnerHTML={{ __html: html }} /> : <div className="design-doc"><div className="small muted">源码阅读；不执行脚本、不加载外部资源。</div><pre className="design-source mono">{draft.text}</pre></div>}
    </section>
    <aside {...tocPane.paneProps} className={`design-toc ${tocPane.paneProps.className}`}>
      <ResizeHandle pane={tocPane} label="设计目录" />
      <section className="design-file-browser">
        <div className="design-file-head"><b>设计文件</b><span className="spacer" /><button className="icon-button" title="刷新当前目录" aria-label="刷新当前目录" disabled={directoryLoading} onClick={() => void refreshDirectory()}><Icon name="refresh" size={13} /></button><PaneClose pane={tocPane} label="资料目录" className="design-file-pane-close"><Icon name="x" size={14} /></PaneClose></div>
        <div className="design-browse-path mono" title={browseLabel}>{browseLabel}</div>
        {browsePath && <button className="design-browser-row parent" onClick={goParent}><Icon name="arrowUp" size={13} /><span className="ellipsis">返回上级</span></button>}
        <div ref={fileListRef} className="design-file-list" role="tree" aria-label={`${section} 设计文件`} data-loaded-count={entries.length} data-rendered-count={visibleEntries.length} onScroll={event => {
          const element = event.currentTarget;
          setFileViewport(current => ({ top: element.scrollTop, height: element.clientHeight || current.height }));
          if (!directoryError && element.scrollHeight - element.scrollTop - element.clientHeight < 48) void extendDirectory();
        }}>
          <div className="design-file-virtual-space" style={{ height: fileRange.totalHeight }}>
            {visibleEntries.map((node, offset) => {
              const index = fileRange.start + offset;
              return <button key={node.path} role="treeitem" className={`design-browser-row virtual ${node.isDir ? "directory" : "file"} ${current === node.path ? "selected" : ""}`} style={{ top: index * 28 }} title={node.name} onClick={() => {
                if (node.isDir) void openDirectory(node);
                else { setCurrentBySection(previous => ({ ...previous, [section]: node.path })); setReadError(null); }
              }}><Icon name={node.isDir ? "folder" : "fileText"} size={14} /><span className="ellipsis">{node.name}{node.isDir ? "/" : ""}</span></button>;
            })}
          </div>
          {directoryLoading && <div className="design-browser-message" aria-live="polite">读取中…</div>}
          {directoryLoaded && !entries.length && <div className="design-browser-message">当前目录为空</div>}
          {activeDirectory?.cursor && !directoryLoading && <button className="design-browser-more" onClick={() => void extendDirectory()}>加载更多…</button>}
        </div>
        {directoryError && <div className={`design-browser-message ${entries.length ? "warning" : "error"}`} role="status">{entries.length ? `刷新失败，已保留现有列表：${directoryError}` : directoryError}</div>}
      </section>
      <div className="design-toc-info"><b>文档信息</b>
        <div className="meta-row"><span>版本</span><b>{fm.version || "未登记"}</b></div>
        <div className="meta-row"><span>更新</span><b>{fm.updated || fm.updatedAt || "未登记"}</b></div>
        <div className="meta-row"><span>负责人</span><b>{fm.owner || "未登记"}</b></div>
        <div className="meta-row"><span>关联 Story</span><b>{[...new Set((draft?.text ?? "").match(/STORY-\d+/g) ?? [])].join("、") || "未登记"}</b></div>
        <button className="btn sm" disabled={directoryLoading} onClick={() => void refreshDirectory()}>刷新资料目录</button><span className="small muted">同步设计依据未接入，不标记已同步。</span>
      </div>
      <div className="design-toc-list"><div className="small muted">本页目录</div>{toc.map((t, i) => <button key={i} className="toc-line" style={{ paddingLeft: 8 + (t.level - 1) * 12 }} onClick={() => docRef.current?.querySelector(`[id="${t.id}"]`)?.scrollIntoView({ behavior: "smooth", block: "start" })}>{t.text}</button>)}{!toc.length && <span className="small muted">无章节</span>}</div>
    </aside>
  </div>;
}

function projectRelativePath(root: string, path: string): string {
  const normalized = path.replace(/\\/g, "/").replace(/^\/\/?\?\//, "");
  const base = root.replace(/\\/g, "/").replace(/^\/\/?\?\//, "").replace(/\/$/, "");
  return normalized.toLowerCase().startsWith(`${base.toLowerCase()}/`) ? normalized.slice(base.length + 1) : normalized;
}

const TASK_STATUS: Record<string, { label: string; cls: string }> = {
  stopping: { label: "停止中", cls: "wait" },
  stopped: { label: "已确认停止", cls: "queued" },
  unknown: { label: "结果未知", cls: "fail" },
  queued: { label: "排队", cls: "queued" },
  awaiting_confirmation: { label: "待确认", cls: "wait" },
  waiting_dependency: { label: "等待依赖", cls: "wait" },
  waiting_resource: { label: "等待资源", cls: "wait" },
  preparing: { label: "准备中", cls: "run" },
  running: { label: "运行中", cls: "run" },
  verifying: { label: "待验证", cls: "verify" },
  integrating: { label: "集成中", cls: "verify" },
  succeeded: { label: "已完成", cls: "ok" },
  retry_wait: { label: "等待重试", cls: "wait" },
  blocked: { label: "阻塞", cls: "block" },
  paused: { label: "已暂停", cls: "queued" },
  cancelled: { label: "已取消", cls: "queued" },
  failed: { label: "失败", cls: "fail" },
};

function taskStatus(phase: string) {
  return TASK_STATUS[phase] ?? { label: phase, cls: "queued" };
}

function eventDescription(event: api.ExecutionEvent): string {
  switch (event.eventType) {
    case "task.claimed":
      return "执行者领取任务，登记租约与 fence";
    case "task.running":
      return "进入运行";
    case "task.verifying":
      return "进入验证，等待证据";
    case "task.succeeded":
      return "完成并通过当前门槛";
    case "task.failed":
      return "失败，保留证据";
    case "task.blocked":
      return "阻塞，需人工处理";
    case "task.checkpoint":
      return "写入检查点";
    case "task.recovery_resume":
      return "受控恢复，fencingToken 前进";
    case "approval.requested":
      return "登记工具审批请求";
    case "approval.decided":
      return "审批已决定";
    case "approval.expired":
      return "审批已过期";
    default:
      return event.payloadJson ?? "";
  }
}

function TasksPane({ project, onRequirements, active, targetTaskId, onTaskLocated }: { project: api.Project; onRequirements: () => void; active: boolean; targetTaskId: string | null; onTaskLocated: () => void }) {
  const [inputPlan, setInputPlan] = useState<{ tree: RequirementNode[]; feature: RequirementNode; taskId: string } | null>(null);
  const openNewInputPlan = async (task: api.ExecutionTask, isCurrent: () => boolean) => {
    if (task.projectId !== project.id || !task.featureId) throw new Error("原任务不属于当前项目或缺少执行特性。");
    const tree = await loadRequirementTree(project.id);
    if (!isCurrent()) return;
    const features = flattenRequirements(tree).filter(node => node.kind === "feature" && node.entityId === task.featureId);
    if (features.length !== 1) throw new Error("无法唯一核对原任务所属 Feature，请先修复需求关系。");
    setInputPlan({ tree, feature: features[0], taskId: task.id });
  };
  const [syncVisited, setSyncVisited] = useState(false);
  const rootRef = useRef<HTMLDivElement>(null), detailRef = useRef<HTMLElement>(null), listRef = useRef<HTMLElement>(null);
  const detailPane = usePaneWidth(`project:${project.id}`, "task-detail", { default: 360, min: 240, max: 520, side: "right", containerRef: rootRef, visible: true, reserve: 0, minCenter: 320 });

  const [tasks, setTasks] = useState<api.ExecutionTask[]>([]);
  const [selected, setSelected] = useState<string | null>(null);
  const [phases, setPhases] = useState<Record<string, string>>({});
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [reloadKey, refresh] = useState(0);

  useEffect(() => {
    if (!active) return;
    let alive = true;
    setLoading(true); setError(null);
    api.invoke<api.ExecutionTask[]>("execution_forward_task_list", { projectId: project.id }).then(list => {
      if (!alive) return;
      setTasks(list);
      setPhases({});
      setSelected(prev => targetTaskId && list.some(t => t.id === targetTaskId) ? targetTaskId : prev && list.some(t => t.id === prev) ? prev : list[0]?.id ?? null);
      if (targetTaskId && list.some(t => t.id === targetTaskId)) { detailPane.setVisible(true); onTaskLocated(); }
      else if (targetTaskId) setError("本次回执对应的任务尚未出现在账本列表中，请重新读取；未替换为其他任务。");
    }).catch(e => { if (alive) setError(String(e)); }).finally(() => { if (alive) setLoading(false); });
    return () => { alive = false; };
  }, [active, project.id, reloadKey, targetTaskId]);

  const updateTask = useCallback((fresh: api.ExecutionTask, phase: string) => {
    setTasks(list => list.map(t => t.id === fresh.id && t.projectId === fresh.projectId && fresh.revision >= t.revision && fresh.fencingToken >= t.fencingToken ? fresh : t));
    setPhases(prev => prev[fresh.id] === phase ? prev : { ...prev, [fresh.id]: phase });
  }, []);

  const batches = useMemo(() => {
    const map = new Map<string, api.ExecutionTask[]>();
    for (const task of tasks) {
      const list = map.get(task.batchId) ?? [];
      list.push(task);
      map.set(task.batchId, list);
    }
    return [...map.entries()];
  }, [tasks]);

  const counts = useMemo(() => ({
    batches: batches.length,
    tasks: tasks.length,
    running: tasks.filter(t => ["preparing", "running", "stopping", "verifying", "integrating"].includes(phases[t.id] ?? t.status)).length,
    waiting: tasks.filter(t => ["queued", "waiting_dependency", "waiting_resource", "retry_wait"].includes(t.status)).length,
    done: tasks.filter(t => t.status === "succeeded").length,
  }), [tasks, batches.length, phases]);

  const current = !loading && !error ? tasks.find(t => t.id === selected) ?? null : null;

  const focusDetail = () => {
    requestAnimationFrame(() => {
      detailRef.current?.focus({ preventScroll: true });
      if (rootRef.current && rootRef.current.clientWidth <= 650) detailRef.current?.scrollIntoView({ block: "nearest" });
    });
  };

  return <div ref={rootRef} className="task-workspace task-dispatch-workspace" data-ui-version="UI-CR126-v1">

    <div className="tasks-pane">
      <div className="task-stats">
        {([["派发批次", counts.batches], ["任务", counts.tasks], ["运行中", counts.running], ["等待", counts.waiting], ["已完成", counts.done]] as const).map(([label, value]) => (
          <div key={label}><span className="small muted">{label}</span><b>{loading || error ? "—" : value}</b></div>
        ))}
      </div>
      <div className="task-body">
        <section ref={listRef} className="task-list-pane" tabIndex={-1}>
          <div className="task-pane-head"><h3>派发树</h3><span className="small muted">{project.name}</span></div>
          {loading ? <Empty title="正在读取任务…" /> : error ? (
            <Empty title="无法读取任务" desc={error} action={<button className="btn sm" onClick={() => refresh(v => v + 1)}>重试</button>} />
          ) : !tasks.length ? (
            <Empty
              title="该项目还没有任务"
              desc="从需求页选择就绪的 Story 派发后，回到这里核对执行计划。"
              action={<button className="btn primary" onClick={onRequirements}>查看需求</button>}
            />
          ) : (
            <div className="task-batch-list">
              {batches.map(([batchId, list]) => (
                <div className="task-batch" key={batchId}>
                  <div className="task-batch-head"><span>{batchId}</span><span className="small muted">{list.length} 任务</span></div>
                  {list.map(task => {
                    const meta = taskStatus(phases[task.id] ?? (task.stopPending ? "stopping" : task.status));
                    return <button
                      key={task.id}
                      className={`task-row ${task.id === selected ? "sel" : ""}`}
                      aria-pressed={task.id === selected}
                      data-task-id={task.id}
                      onClick={() => { setSelected(task.id); focusDetail(); }}

                    >
                      <span className="task-id">{task.id.replace(/^task-/, "").slice(0, 8)}</span>
                      <strong className="task-name">{task.storyId}</strong>
                      <span className={`task-badge ${meta.cls}`}>{meta.label}</span>
                    </button>;
                  })}
                </div>
              ))}
            </div>
          )}
        </section>
        <aside {...detailPane.paneProps} ref={detailRef} className={`task-detail-pane ${detailPane.paneProps.className}`} tabIndex={-1}>
          <ResizeHandle pane={detailPane} label="任务详情" />
          <button className="btn sm task-detail-back" onClick={() => {
            const selectedRow = listRef.current?.querySelector<HTMLButtonElement>('[aria-pressed="true"]');
            (selectedRow ?? listRef.current)?.scrollIntoView({ block: "nearest" });
            (selectedRow ?? listRef.current)?.focus({ preventScroll: true });
          }}>返回派发列表</button>
          {current ? <TaskExecutionDetail key={current.id} projectId={project.id} task={current} active={active} onTask={updateTask} onRequirements={onRequirements} onNewInputPlan={openNewInputPlan} statusLabel={taskStatus} describeEvent={eventDescription} /> : <div className="te-empty"><strong>未选择任务</strong><p className="muted">从派发树选择任务后查看详情。</p></div>}

        </aside>
      </div>
      <details className="dispatch-sync-records" onToggle={e => { if (e.currentTarget.open) setSyncVisited(true); }}>
        <summary>同步记录</summary>
        <div className="dispatch-sync-content">{syncVisited && <SyncPane project={project} />}</div>
      </details>
    </div>
    {inputPlan && <DispatchModal project={project} tree={inputPlan.tree} node={inputPlan.feature} newPlanFromTaskId={inputPlan.taskId} onClose={() => setInputPlan(null)} onPrepared={taskId => { setInputPlan(null); setSelected(taskId); refresh(value => value + 1); }} />}
  </div>;
}

const SYNC_STATE: Record<string, { label: string; cls: string }> = {
  prepared: { label: "待应用", cls: "wait" },
  applied_pending_reconcile: { label: "待对账", cls: "run" },
  reconciled: { label: "已对账", cls: "ok" },
  conflict: { label: "冲突", cls: "fail" },
  rejected: { label: "已拒绝", cls: "queued" },
  cancelled: { label: "已取消", cls: "queued" },
  failed: { label: "失败", cls: "fail" },
};

const TARGET_STATE: Record<string, { label: string; cls: string }> = {
  staged: { label: "待写入", cls: "wait" },
  applied: { label: "已应用", cls: "ok" },
  pending: { label: "待重试", cls: "wait" },
  conflict: { label: "冲突", cls: "fail" },
  compensated: { label: "已补偿", cls: "queued" },
};

function SyncPane({ project }: { project: api.Project }) {
  const [batches, setBatches] = useState<api.SyncBatchSummary[]>([]);
  const [batchId, setBatchId] = useState<string | null>(null);
  const [detail, setDetail] = useState<api.SyncBatchDetail | null>(null);
  const [targetId, setTargetId] = useState<string | null>(null);
  const [preview, setPreview] = useState<api.SyncTargetPreview | null>(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);

  const load = useCallback(() => {
    setLoading(true);
    setError(null);
    api.syncBatchList(project.id)
      .then(list => {
        setBatches(list);
        setBatchId(prev => (prev && list.some(b => b.id === prev) ? prev : (list[0]?.id ?? null)));
      })
      .catch(e => setError(String(e)))
      .finally(() => setLoading(false));
  }, [project.id]);

  useEffect(() => { load(); }, [load]);

  useEffect(() => {
    if (!batchId) { setDetail(null); setTargetId(null); return; }
    let alive = true;
    api.syncBatchGet(project.id, batchId)
      .then(d => {
        if (!alive) return;
        setDetail(d);
        setTargetId(prev => (prev && d.targets.some(t => t.targetId === prev) ? prev : (d.targets[0]?.targetId ?? null)));
      })
      .catch(e => { if (alive) setError(String(e)); });
    return () => { alive = false; };
  }, [project.id, batchId]);

  useEffect(() => {
    if (!batchId || !targetId) { setPreview(null); return; }
    let alive = true;
    api.syncTargetPreview(project.id, batchId, targetId)
      .then(p => { if (alive) setPreview(p); })
      .catch(() => { if (alive) setPreview(null); });
    return () => { alive = false; };
  }, [project.id, batchId, targetId]);

  const reconcile = async () => {
    setBusy(true);
    try {
      await api.syncReconcilePending(project.id);
      load();
      if (batchId) setDetail(await api.syncBatchGet(project.id, batchId));
    } catch (e) {
      setError(String(e));
    } finally {
      setBusy(false);
    }
  };

  const publish = async () => {
    if (!batchId) return;
    setBusy(true);
    try {
      await api.syncPublishBaseline(project.id, batchId);
      load();
      setDetail(await api.syncBatchGet(project.id, batchId));
    } catch (e) {
      setError(String(e));
    } finally {
      setBusy(false);
    }
  };

  const targets = detail?.targets ?? [];
  const pendingCount = targets.filter(t => t.applyState !== "applied").length;
  const conflictCount = targets.filter(t => t.applyState === "conflict").length;
  const appliedCount = targets.filter(t => t.applyState === "applied").length;
  const oldLines = preview ? preview.diff.filter(line => line.kind !== "add") : [];
  const newLines = preview ? preview.diff.filter(line => line.kind !== "remove") : [];

  return <>
    <div className="task-stats">
      <div><span className="small muted">批次</span><b>{batches.length}</b></div>
      <div><span className="small muted">待对账目标</span><b>{pendingCount}</b></div>
      <div><span className="small muted">冲突</span><b>{conflictCount}</b></div>
      <div><span className="small muted">已应用</span><b>{appliedCount}</b></div>
    </div>
    <div className="sync-body">
      <aside className="sync-batch-list">
        {loading ? <p className="small muted">读取批次…</p> : error ? <p className="small muted">{error}</p> : !batches.length ? (
          <div className="empty" style={{ padding: "24px 8px" }}>
            <h3>还没有同步批次</h3>
            <p>同步批次由文档或代码变更提案创建；发布唯一共同基线后才能开始增量同步。</p>
          </div>
        ) : batches.map(batch => (
          <button
            key={batch.id}
            className={`sync-batch ${batch.id === batchId ? "sel" : ""}`}
            onClick={() => setBatchId(batch.id)}
          >
            <div className="sync-batch-head"><span>{batch.id}</span><span className="small muted">{batch.origin === "document" ? "文档 → 代码" : batch.origin === "code" ? "代码 → 文档" : "逆向"}</span></div>
            <div className="sync-batch-meta">
              <span>{batch.targetCount} 个目标 · {batch.conflictCount} 冲突</span>
              <span className={`task-badge ${(SYNC_STATE[batch.state] ?? { cls: "queued" }).cls}`}>{(SYNC_STATE[batch.state] ?? { label: batch.state }).label}</span>
            </div>
          </button>
        ))}
      </aside>
      <section className="sync-detail">
        {!detail ? <Empty title="选择一个批次" desc="从左侧选择同步批次查看目标对账。" /> : (<>
          <div className="task-detail-head">
            <div><h3>{detail.id}</h3><p className="small muted">{detail.origin} · revision {detail.revision}</p></div>
            <span className={`task-badge ${(SYNC_STATE[detail.state] ?? { cls: "queued" }).cls}`}>{(SYNC_STATE[detail.state] ?? { label: detail.state }).label}</span>
          </div>
          <div className="sync-targets">
            {targets.map(target => {
              const meta = TARGET_STATE[target.applyState] ?? { label: target.applyState, cls: "queued" };
              return <button
                key={target.targetId}
                className={`sync-target ${target.targetId === targetId ? "sel" : ""}`}
                onClick={() => setTargetId(target.targetId)}
              >
                <span className="task-name">{target.targetId}</span>
                <span className={`task-badge ${meta.cls}`}>{meta.label}</span>
                <span className="small muted sync-target-hash">{target.applyState === "conflict" ? "第三方内容" : `${target.newHash.slice(0, 16)}…`}</span>
              </button>;
            })}
            {!targets.length && <p className="small muted" style={{ padding: 10 }}>该批次还没有登记目标。</p>}
          </div>
          {preview ? (<>
            <div className="sync-semantic">
              {preview.semantic.addedHeadings.length > 0 && <span>新增章节：{preview.semantic.addedHeadings.join("、")}</span>}
              {preview.semantic.removedHeadings.length > 0 && <span>删除章节：{preview.semantic.removedHeadings.join("、")}</span>}
              {preview.semantic.addedAcs.length > 0 && <span>新增 AC：{preview.semantic.addedAcs.join("、")}</span>}
              {preview.semantic.removedAcs.length > 0 && <span>删除 AC：{preview.semantic.removedAcs.join("、")}</span>}
            </div>
            <div className="sync-diff-head"><span>当前内容（人工稿）</span><span>提案内容</span></div>
            <div className="sync-diff">
              <div className="sync-diff-col">{oldLines.map((line, i) => (
                <div key={i} className={`sync-diff-line ${line.kind}`}><span className="no">{i + 1}</span><span>{line.text}</span></div>
              ))}</div>
              <div className="sync-diff-col">{newLines.map((line, i) => (
                <div key={i} className={`sync-diff-line ${line.kind}`}><span className="no">{i + 1}</span><span>{line.text}</span></div>
              ))}</div>
            </div>
            {!preview.diff.length && <p className="small muted">暂无可显示的差异（内容缺失或被截断）。</p>}
          </>) : <p className="small muted">选择目标查看当前与提案差异。</p>}
          {conflictCount > 0 && <div className="task-callout warn">冲突目标未被覆盖：磁盘内容既不是基线也不是提案，系统保留人工稿，等待核对或重新生成提案。</div>}
          <div className="row">
            <button className="btn sm" onClick={reconcile} disabled={busy}>{busy ? "对账中…" : "重新对账"}</button>
            <button
              className="btn sm"
              onClick={publish}
              disabled={busy || !detail || detail.state !== "reconciled" || conflictCount > 0}
            >完成并发布基线</button>
          </div>
        </>)}
      </section>
    </div>
  </>;
}

function WorkspaceIcon({ name }: { name: string }) {
  return <Icon name={name} size={18} />;
}

/* ============ 编码 ============ */

function CodePane({ project, visible }: { project: api.Project; visible: boolean }) {
  const [leftTab, setLeftTab] = useState<"file" | "git">("file");
  const rootRef = useRef<HTMLDivElement>(null);
  // CR-156：资源管理与 Git 管理共用同一左侧栏宽度设置（默认 351px，与文件管理一致，拖动后切换菜单不变）。
  // 复用原文件树的 usePaneWidth 键，已有手动宽度偏好不丢失。
  const leftPane = usePaneWidth(`code:${project.id}:${project.rootUri}`, "files", { default: 351, min: 180, max: 480, side: "left", containerRef: rootRef, reserve: 56, minCenter: 320, overlayInset: 56, disabled: !visible });
  return <div ref={rootRef} className="code-shell">
    <nav className="code-rail" aria-label="编码管理">
      <button className={`rail-btn ${leftTab === "file" ? "active" : ""}`} aria-label="资源管理" title="资源管理" aria-pressed={leftTab === "file"} onClick={() => setLeftTab("file")}><WorkspaceIcon name="folder" /></button>
      <button className={`rail-btn ${leftTab === "git" ? "active" : ""}`} aria-label="Git 管理" title="Git 管理" aria-pressed={leftTab === "git"} onClick={() => setLeftTab("git")}><WorkspaceIcon name="git" /></button>
      <button className="rail-btn" aria-label="外部编辑器尚未接入" title="外部编辑器尚未接入" disabled><WorkspaceIcon name="external" /></button>
    </nav>
    <div className={`code-left ${leftTab === "git" ? "git-active" : ""}`}>
      <div {...leftPane.paneProps} className={`code-git-panel ${leftPane.paneProps.className}`} hidden={leftTab !== "git"}><GitPanel repoPath={project.rootUri} /><ResizeHandle pane={leftPane} label="Git 管理" /></div>
      <Suspense fallback={<Empty title="加载编码区…" />}><CodeArea rootUri={project.rootUri} projectId={project.id} hideTree={leftTab === "git"} visible={visible} leftPane={leftPane} /></Suspense>
    </div>
  </div>;
}

export { ProjectHome };
