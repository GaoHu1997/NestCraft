import {
  forwardRef,
  useEffect,
  useImperativeHandle,
  useMemo,
  useRef,
  useState,
  type DragEvent,
} from "react";
import { Icon } from "@/components/icons";
import type {
  FlowDefinition,
  FlowEdge,
  FlowNode,
  InsertableKind,
  OrchestrationExecutor,
  ValidationIssue,
} from "../types";
import { removeFromFlow } from "../flow-edit";
import type { FlowViewport } from "../FlowCanvas";
import { ConditionPanel } from "./ConditionPanel";
import { DesignerCanvas, type DesignerCanvasHandle } from "./DesignerCanvas";
import { DesignerDialog } from "./Dialog";
import { InputsPanel, type ImportedFile } from "./InputsPanel";
import { OutputPanel } from "./OutputPanel";
import { PromptPanel } from "./PromptPanel";
import { StructurePanel } from "./StructurePanel";
import { TypeIcon } from "./visual";
import {
  conditionLabel,
  encodeCondition,
  getIO,
  kindOf,
  layers,
  parseCondition,
  validationIssues,
  validateDesign,
  type DesignIssue,
  type IOPort,
} from "./model";
import { useScrolling } from "./useScrolling";
import "./designer.css";

type PaletteKind =
  | "task"
  | "review"
  | "output"
  | "gateway"
  | "parallel"
  | "join"
  | "human"
  | "system";
type PanelTab = "inputs" | "prompt" | "outputs";

const paletteGroups: Array<{ title: string; items: Array<{ kind: PaletteKind; label: string; detail: string }> }> = [
  {
    title: "任务节点",
    items: [
      { kind: "task", label: "AI 执行", detail: "读取上游并生成资料" },
      { kind: "review", label: "评审", detail: "独立检查与退回" },
      { kind: "output", label: "产出", detail: "整理最终交付" },
    ],
  },
  {
    title: "流程控制",
    items: [
      { kind: "gateway", label: "条件网关", detail: "在出线配置条件" },
      { kind: "parallel", label: "并行网关", detail: "同时启动 2～6 路" },
      { kind: "join", label: "汇聚网关", detail: "等待已激活分支" },
    ],
  },
  {
    title: "人工与系统",
    items: [
      { kind: "human", label: "人工门", detail: "等待人工确认" },
      { kind: "system", label: "系统步骤", detail: "执行宿主检查点" },
    ],
  },
];

const insertable: Record<PaletteKind, InsertableKind> = {
  task: "exec",
  review: "review",
  output: "exec",
  gateway: "branch",
  parallel: "branch",
  join: "join",
  human: "human",
  system: "system",
};

const iconForPalette: Record<PaletteKind, string> = {
  task: "sparkles",
  review: "checkCircle",
  output: "fileText",
  gateway: "branch",
  parallel: "gitMerge",
  join: "gitMerge",
  human: "user",
  system: "sliders",
};

export interface FlowDesignerHandle {
  focus: (id?: string) => void;
  zoom: (action: "in" | "out" | "fit") => void;
  getViewport: () => FlowViewport;
  restoreViewport: (value: FlowViewport) => void;
}

export interface FlowDesignerProps {
  definition: FlowDefinition;
  onChange: (definition: FlowDefinition) => void;
  disabled?: boolean;
  executors: OrchestrationExecutor[];
  projectId: string;
  scope: "code" | "work";
  createNode: (kind: InsertableKind) => FlowNode;
  onMoreSettings: (id: string) => void;
  onImportFile?: () => Promise<ImportedFile | null>;
  onUndo?: () => void;
  onRedo?: () => void;
  canUndo?: boolean;
  canRedo?: boolean;
  selected?: string | null;
  onSelect?: (id: string | null) => void;
  onIssues?: (issues: ValidationIssue[]) => void;
  onScaleChange?: (percent: number) => void;
}

function configureAddedNode(base: FlowNode, kind: PaletteKind, x: number, y: number): FlowNode {
  const node: FlowNode = {
    ...base,
    x: Math.max(20, Math.round(x)),
    y: Math.max(20, Math.round(y)),
    config: { ...base.config },
  };
  if (kind === "task") {
    node.title = "AI 执行节点";
    node.config = { ...node.config, io: { version: 1, inputMode: "declared", outputMode: "model", inputs: [], outputs: [] } };
  } else if (kind === "review") {
    node.title = "评审节点";
    node.config = { ...node.config, io: { version: 1, inputMode: "declared", outputMode: "model", inputs: [], outputs: [] } };
  } else if (kind === "output") {
    node.title = "产出节点";
    node.config = { ...node.config, designerKind: "output", io: { version: 1, inputMode: "declared", outputMode: "model", inputs: [], outputs: [] } };
  } else if (kind === "gateway") {
    node.title = "条件网关";
    node.config = { ...node.config, mode: "sequential", conditionMode: "edges", io: { version: 1, inputMode: "declared", outputMode: "model", inputs: [], outputs: [] } };
  } else if (kind === "parallel") {
    node.title = "并行网关";
    node.config = { ...node.config, mode: "parallel", io: { version: 1, inputMode: "declared", outputMode: "model", inputs: [], outputs: [] } };
  } else if (kind === "join") {
    node.title = "汇聚网关";
    node.config = { ...node.config, io: { version: 1, inputMode: "declared", outputMode: "model", inputs: [], outputs: [] } };
  }
  return node;
}

function isStructuredGateway(node: FlowNode | undefined, definition: FlowDefinition): boolean {
  return !!node
    && node.type === "branch"
    && node.config.mode !== "parallel"
    && (node.config.conditionMode === "edges"
      || definition.edges.some(edge => edge.from === node.id && edge.condition?.trim().startsWith("{")));
}

function wouldCreateCycle(definition: FlowDefinition, from: string, to: string): boolean {
  if (from === to) return true;
  const seen = new Set<string>();
  const pending = [to];
  while (pending.length) {
    const current = pending.pop()!;
    if (current === from) return true;
    if (seen.has(current)) continue;
    seen.add(current);
    for (const edge of definition.edges) {
      if (edge.from === current && edge.kind !== "return") pending.push(edge.to);
    }
  }
  return false;
}

function tabFor(node: FlowNode, preferred?: PanelTab): PanelTab {
  const card = ["task", "review", "output"].includes(kindOf(node));
  if (!card) return "inputs";
  return preferred ?? "inputs";
}

export const FlowDesigner = forwardRef<FlowDesignerHandle, FlowDesignerProps>(function FlowDesigner(props, ref) {
  const root = useRef<HTMLDivElement>(null);
  const canvas = useRef<DesignerCanvasHandle>(null);
  const [internalSelected, setInternalSelected] = useState<string | null>(() => props.definition.nodes.find(node => node.type !== "start")?.id ?? null);
  const selected = props.selected === undefined ? internalSelected : props.selected;
  const [tab, setTab] = useState<PanelTab>("inputs");
  const [expandedPort, setExpandedPort] = useState("");
  const [search, setSearch] = useState("");
  const [paletteCollapsed, setPaletteCollapsed] = useState(false);
  const [paletteOverlay, setPaletteOverlay] = useState(false);
  const [inspectorCollapsed, setInspectorCollapsed] = useState(false);
  const [inspectorOverlayOpen, setInspectorOverlayOpen] = useState(false);
  const [issuesOpen, setIssuesOpen] = useState(false);
  const [removingNode, setRemovingNode] = useState(false);
  const [notice, setNotice] = useState("");
  const [zoom, setZoom] = useState(100);
  const noticeTimer = useRef<ReturnType<typeof setTimeout> | null>(null);
  useScrolling(root);

  const issues = useMemo(() => validateDesign(props.definition), [props.definition]);
  const node = props.definition.nodes.find(item => item.id === selected) ?? null;
  const edge = props.definition.edges.find(item => item.id === selected) ?? null;
  const selectedIO = node ? getIO(node) : null;
  const card = node ? ["task", "review", "output"].includes(kindOf(node)) : false;
  const planner = node?.config.coordinationRole === "planner";

  const choose = (id: string | null, nextTab?: PanelTab, portId?: string) => {
    setInternalSelected(id);
    props.onSelect?.(id);
    const nextNode = id ? props.definition.nodes.find(item => item.id === id) : null;
    if (nextNode) {
      setTab(tabFor(nextNode, nextTab));
      if (portId) setExpandedPort(portId);
      else if (nextTab === "outputs") setExpandedPort("");
      setInspectorCollapsed(false);
    } else if (id) {
      setExpandedPort("");
    }
  };

  const closeInspector = () => {
    setInspectorCollapsed(true);
    setInspectorOverlayOpen(false);
  };

  const showInspector = () => {
    setInspectorCollapsed(false);
    setInspectorOverlayOpen(true);
    setPaletteOverlay(false);
  };

  const showPalette = () => {
    setPaletteCollapsed(false);
    setPaletteOverlay(true);
    if ((root.current?.clientWidth ?? Number.POSITIVE_INFINITY) <= 820) {
      setInspectorCollapsed(true);
      setInspectorOverlayOpen(false);
    }
  };

  useEffect(() => {
    if (selected && !node && !edge) choose(null);
  }, [edge, node, selected]);

  useEffect(() => {
    props.onIssues?.(validationIssues(issues));
  }, [issues, props.onIssues]);

  useEffect(() => {
    if (!notice) return;
    if (noticeTimer.current) clearTimeout(noticeTimer.current);
    noticeTimer.current = setTimeout(() => setNotice(""), 2600);
    return () => {
      if (noticeTimer.current) clearTimeout(noticeTimer.current);
    };
  }, [notice]);

  useEffect(() => {
    if (node && !card && tab !== "inputs") setTab("inputs");
  }, [card, node, tab]);

  useImperativeHandle(ref, () => ({
    focus(id) {
      if (id || selected) canvas.current?.focus(id ?? selected!);
      root.current?.focus();
    },
    zoom(action) {
      canvas.current?.zoom(action);
    },
    getViewport() {
      return canvas.current?.getViewport() ?? { scale: 1, left: 0, top: 0 };
    },
    restoreViewport(value) {
      canvas.current?.restoreViewport(value);
    },
  }));

  const updateNode = (next: FlowNode) => {
    props.onChange({
      ...props.definition,
      nodes: props.definition.nodes.map(item => item.id === next.id ? next : item),
    });
  };

  const updateEdge = (next: FlowEdge) => {
    props.onChange({
      ...props.definition,
      edges: props.definition.edges.map(item => item.id === next.id ? next : item),
    });
  };

  const addNode = (paletteKind: string, x: number, y: number) => {
    const kind = paletteKind as PaletteKind;
    if (!(kind in insertable) || props.disabled) return;
    const created = configureAddedNode(props.createNode(insertable[kind]), kind, x, y);
    props.onChange({ ...props.definition, nodes: [...props.definition.nodes, created] });
    choose(created.id, kind === "gateway" || kind === "parallel" || kind === "join" ? "inputs" : "inputs");
    setPaletteOverlay(false);
    setNotice(`已添加「${created.title}」，继续拖线并配置输入输出`);
  };

  const addByClick = (kind: PaletteKind) => {
    const count = props.definition.nodes.length;
    addNode(kind, 110 + (count % 3) * 285, 90 + Math.floor(count / 3) * 125);
  };

  const connect = (fromId: string, toId: string) => {
    if (props.disabled) return;
    const from = props.definition.nodes.find(item => item.id === fromId);
    const to = props.definition.nodes.find(item => item.id === toId);
    if (!from || !to) return;
    if (to.type === "start") return setNotice("开始节点不能有入线");
    if (from.type === "end") return setNotice("结束节点不能有出线");
    if (props.definition.edges.some(edge => edge.from === fromId && edge.to === toId && edge.kind !== "return")) {
      return setNotice("这两个节点已经连接");
    }
    if (wouldCreateCycle(props.definition, fromId, toId)) return setNotice("该连线会形成普通依赖环，请改用评审退回配置");
    let condition: string | null = null;
    if (from.type === "branch" && from.config.mode !== "parallel") {
      if (!isStructuredGateway(from, props.definition)) return setNotice("旧条件网关请通过「更多设置」调整判断路径");
      const existing = props.definition.edges.filter(edge => edge.from === from.id);
      const hasFallback = existing.some(edge => parseCondition(edge)?.fallback);
      condition = encodeCondition(existing.length === 0 || !hasFallback
        ? { version: 1, fallback: true }
        : { version: 1, fallback: false });
    }
    const next: FlowEdge = {
      id: crypto.randomUUID(),
      from: fromId,
      to: toId,
      kind: "normal",
      ...(condition ? { condition } : {}),
    };
    props.onChange({ ...props.definition, edges: [...props.definition.edges, next] });
    choose(next.id);
    setNotice(from.type === "branch" && from.config.mode !== "parallel" ? "连线已建立，请点击连线配置条件" : "连线已建立");
  };

  const deleteSelected = () => {
    if (!selected) return;
    if (edge) {
      props.onChange({ ...props.definition, edges: props.definition.edges.filter(item => item.id !== edge.id) });
      choose(null);
      return;
    }
    if (!node || ["start", "end"].includes(node.type)) return;
    try {
      const next = removeFromFlow(props.definition, node.id);
      props.onChange(next);
      choose(null);
      setNotice("节点已从草稿移除；保存前仍可撤销");
    } catch (cause) {
      setNotice(cause instanceof Error ? cause.message : String(cause));
    } finally {
      setRemovingNode(false);
    }
  };

  const locateIssue = (issue: DesignIssue) => {
    setIssuesOpen(false);
    if (issue.edgeId) choose(issue.edgeId);
    else if (issue.nodeId) {
      choose(issue.nodeId, issue.tab, issue.portId);
      requestAnimationFrame(() => canvas.current?.focus(issue.nodeId!));
    }
  };

  const renderInspector = () => {
    if (!node && !edge) {
      return <>
        <header className="inspector-head">
          <TypeIcon kind="task" /><h2>配置</h2><span className="grow" />
          <button type="button" className="icon" aria-label="收起配置" onClick={closeInspector}><Icon name="panelRight" /></button>
        </header>
        <div className="fd-empty-selection">
          <Icon name="workflow" size={28} />
          <b>选择节点或连线</b>
          <span>从左侧拖入节点，悬浮节点后从连接点拖出连线。</span>
        </div>
      </>;
    }
    if (edge) {
      const from = props.definition.nodes.find(item => item.id === edge.from);
      return <>
        <header className="inspector-head">
          <TypeIcon kind={from && kindOf(from) === "gateway" ? "gateway" : "task"} />
          <h2>{from && kindOf(from) === "gateway" ? "分支条件" : "顺序连线"}</h2>
          <span className="grow" />
          <button type="button" className="icon" aria-label="收起配置" onClick={closeInspector}><Icon name="panelRight" /></button>
        </header>
        <div className="fd-inspector-body scroll">
          <SelectionIssues issues={issues} edgeId={edge.id} />
          <ConditionPanel edge={edge} definition={props.definition} disabled={props.disabled} onChange={updateEdge} onSelect={choose} onMoreSettings={props.onMoreSettings} />
        </div>
        <footer className="inspector-foot">
          <button type="button" className="text-link danger" disabled={props.disabled} onClick={deleteSelected}><Icon name="trash" />删除连线</button>
          <span className="grow" /><small>条件随流程一起保存</small>
        </footer>
      </>;
    }
    if (!node) return null;
    const editableTitle = !["start", "end"].includes(node.type);
    const tabs: Array<{ id: PanelTab; label: string; count?: number }> = card
      ? [
          { id: "inputs", label: "输入", count: (selectedIO?.inputs.length ?? 0) + (Array.isArray(node.config.inputFiles) ? node.config.inputFiles.length : 0) },
          { id: "prompt", label: "提示词" },
          { id: "outputs", label: "输出", count: planner ? 1 : selectedIO?.outputs.length ?? 0 },
        ]
      : [{ id: "inputs", label: kindOf(node) === "join" ? "汇聚输入" : "结构" }];
    return <>
      <header className="inspector-head">
        <TypeIcon kind={planner ? "planner" : kindOf(node)} />
        {editableTitle
          ? <input className="fd-title-input" aria-label="节点名称" value={node.title} disabled={props.disabled} onChange={event => updateNode({ ...node, title: event.target.value })} />
          : <h2>{node.title}</h2>}
        <span className="grow" />
        <button type="button" className="icon" aria-label="收起配置" onClick={closeInspector}><Icon name="panelRight" /></button>
      </header>
      <div className="tabs">{tabs.map(item => <button type="button" key={item.id} aria-pressed={tab === item.id} onClick={() => setTab(item.id)}>{item.label}{item.count !== undefined && <> <span>{item.count}</span></>}</button>)}</div>
      <div className="fd-inspector-body scroll">
        <SelectionIssues issues={issues} nodeId={node.id} tab={card ? tab : undefined} />
        {tab === "prompt"
          ? <PromptPanel node={node} definition={props.definition} executors={props.executors} disabled={props.disabled} onChange={updateNode} onSelect={choose} onMoreSettings={props.onMoreSettings} />
          : tab === "outputs"
            ? <OutputPanel node={node} definition={props.definition} disabled={props.disabled} onChange={updateNode} onSelect={choose} expandedPort={expandedPort} onExpandedPortChange={setExpandedPort} />
            : card || node.type === "join"
              ? <InputsPanel node={node} definition={props.definition} disabled={props.disabled} projectId={props.projectId} onChange={updateNode} onSelect={choose} onImportFile={props.onImportFile} />
              : <StructurePanel node={node} definition={props.definition} disabled={props.disabled} projectId={props.projectId} onChange={updateNode} onSelect={choose} onImportFile={props.onImportFile} />}
      </div>
      <footer className="inspector-foot">
        {!["start", "end"].includes(node.type) && <button type="button" className="text-link danger" disabled={props.disabled} onClick={() => setRemovingNode(true)}><Icon name="trash" />删除节点</button>}
        <span className="grow" />
        <button type="button" className="text-link" onClick={() => props.onMoreSettings(node.id)}>更多设置 <Icon name="chevronRight" /></button>
        <small>保存流程后生效</small>
      </footer>
    </>;
  };

  return <div ref={root} className={`flow-designer ${paletteCollapsed ? "palette-collapsed" : ""} ${paletteOverlay ? "palette-open" : ""} ${inspectorCollapsed ? "inspector-collapsed" : ""} ${inspectorOverlayOpen ? "inspector-open" : ""}`} tabIndex={-1} aria-label={`${props.scope === "code" ? "代码项目" : "工作任务"}流程设计器`}>
    <main className="fd-workspace">
      <aside className="fd-palette" aria-label="节点库">
        <header>
          <h2>节点库</h2>
          <button type="button" className="icon" aria-label="收起节点库" onClick={() => { setPaletteCollapsed(true); setPaletteOverlay(false); }}><Icon name="panelLeft" /></button>
        </header>
        <div className="palette-body scroll">
          <label className="search"><Icon name="search" /><input type="search" aria-label="搜索节点" placeholder="搜索节点" value={search} onChange={event => setSearch(event.target.value)} /></label>
          {paletteGroups.map(group => {
            const items = group.items.filter(item => `${item.label}${item.detail}`.toLowerCase().includes(search.trim().toLowerCase()));
            return items.length ? <section key={group.title}><h3>{group.title}</h3>{items.map(item => <button
              type="button"
              className="palette-node"
              key={item.kind}
              draggable={!props.disabled}
              disabled={props.disabled}
              title={`${item.detail}；拖入画布或点击添加`}
              onDragStart={(event: DragEvent<HTMLButtonElement>) => {
                event.dataTransfer.setData("application/x-nestcraft-node", item.kind);
                event.dataTransfer.effectAllowed = "copy";
              }}
              onClick={() => addByClick(item.kind)}
            ><span className="type-icon"><Icon name={iconForPalette[item.kind]} /></span>{item.label}<span className="grip" aria-hidden="true" /></button>)}</section> : null;
          })}
          {!paletteGroups.some(group => group.items.some(item => `${item.label}${item.detail}`.toLowerCase().includes(search.trim().toLowerCase()))) && <p className="empty">未找到匹配节点</p>}
          <div className="palette-help"><b>画布操作</b><p>拖入节点；悬浮节点后，从底部连接点拖到目标节点。</p><p>条件只在这类网关的出线上配置。</p></div>
        </div>
      </aside>
      <section className="fd-canvas" aria-label="流程画布">
        <div className="canvas-tools">
          <button type="button" className="icon fd-show-palette" aria-label="打开节点库" title="打开节点库" onClick={showPalette}><Icon name="panelLeft" /></button>
          <button type="button" className="icon" aria-label="撤销 Ctrl+Z" title="撤销 Ctrl+Z" disabled={props.disabled || !props.canUndo} onClick={props.onUndo}><Icon name="undo" /></button>
          <button type="button" className="icon" aria-label="重做 Ctrl+Shift+Z" title="重做 Ctrl+Shift+Z" disabled={props.disabled || !props.canRedo} onClick={props.onRedo}><Icon name="redo" /></button>
          <span className="divider" />
          <button type="button" className={`flat fd-validate ${issues.length ? "invalid" : ""}`} onClick={() => issues.length ? setIssuesOpen(true) : setNotice("检查通过：流程结构与输入输出引用有效")}><Icon name="shieldCheck" /><span>{issues.length ? `${issues.length} 项待修正` : "检查流程"}</span></button>
          <span className="grow" />
          <button type="button" className="icon" aria-label="缩小画布" onClick={() => canvas.current?.zoom("out")}>−</button>
          <button type="button" className="flat fd-zoom" title="恢复原始大小" onClick={() => canvas.current?.restoreViewport({ ...(canvas.current?.getViewport() ?? { left: 0, top: 0, scale: 1 }), scale: 1 })}>{zoom}%</button>
          <button type="button" className="icon" aria-label="放大画布" onClick={() => canvas.current?.zoom("in")}>+</button>
          <button type="button" className="icon" aria-label="适应画布" title="适应画布" onClick={() => canvas.current?.zoom("fit")}><Icon name="expand" /></button>
          <button type="button" className="icon fd-show-inspector" aria-label="显示配置" title="显示配置" onClick={showInspector}><Icon name="panelRight" /></button>
        </div>
        <DesignerCanvas
          ref={canvas}
          definition={props.definition}
          selected={selected}
          onSelect={id => choose(id)}
          onChange={props.onChange}
          onConnect={connect}
          onAdd={addNode}
          disabled={props.disabled}
          issues={issues}
          onScaleChange={value => { setZoom(value); props.onScaleChange?.(value); }}
        />
        <footer className="canvas-status">
          <span>{props.definition.nodes.length} 个节点 · {props.definition.edges.length} 条连线</span>
          <span className="grow" />
          {issues.length > 0 ? <button type="button" className="fd-panel-trigger fd-issues-count" onClick={() => setIssuesOpen(true)}>{issues.length} 项待修正</button> : <span>结构与引用检查通过</span>}
        </footer>
      </section>
      <aside className="fd-inspector" aria-label="节点配置">{renderInspector()}</aside>
    </main>
    {issuesOpen && <DesignerDialog title={`检查流程 · ${issues.length} 项待修正`} className="wide" onClose={() => setIssuesOpen(false)}>
      <p className="hint">问题按保存合同定位。修正完成后会随草稿即时更新；保存仍以宿主校验结果为准。</p>
      <div className="fd-input-list">{issues.map((issue, index) => <button type="button" className="issue-row" key={`${issue.code}-${issue.edgeId ?? issue.nodeId ?? index}`} onClick={() => locateIssue(issue)}><b>{issue.message}</b><small>{issue.tab ? { inputs: "输入", prompt: "提示词", outputs: "输出" }[issue.tab] : issue.edgeId ? "连线" : "节点"}</small><span><Icon name="chevronRight" /></span></button>)}</div>
    </DesignerDialog>}
    {removingNode && node && <DesignerDialog title="删除这个节点？" onClose={() => setRemovingNode(false)} actions={<><button type="button" onClick={() => setRemovingNode(false)}>取消</button><button type="button" className="danger-fill" onClick={deleteSelected}>删除节点</button></>}>
      <p>「{node.title}」及其画布连线会从草稿移除。普通前后路径将由宿主按现有规则修复；存在分支、退回或共享依赖时会提示先调整。保存前可撤销，历史运行与产物不受影响。</p>
    </DesignerDialog>}
    {notice && <div className="fd-toast" role="status">{notice}</div>}
  </div>;
});

function SelectionIssues({ issues, nodeId, edgeId, tab }: { issues: DesignIssue[]; nodeId?: string; edgeId?: string; tab?: PanelTab }) {
  const current = issues.filter(issue => edgeId
    ? issue.edgeId === edgeId
    : nodeId && issue.nodeId === nodeId && (!tab || !issue.tab || issue.tab === tab));
  return current.length ? <div className="error fd-form-error" role="alert">{current.map(issue => issue.message).join(" · ")}</div> : null;
}

