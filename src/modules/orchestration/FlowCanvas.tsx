import { forwardRef, useEffect, useId, useImperativeHandle, useLayoutEffect, useMemo, useRef, useState } from "react";
import { Icon, type IconName } from "@/components/icons";
import type { FlowDefinition, FlowEdge, FlowNode, NodeRun, ValidationIssue } from "./types";
import { isParallelBranch, isSixStepReverse, nodeLabels, reworkTargetIds, statusLabels, usesExecutionCli } from "./types";
import { useStableOverflowGutter } from "./useStableOverflowGutter";

export interface FlowViewport {
  scale: number; left: number; top: number;
  horizontalOffset?: number; viewportWidth?: number; outerWidth?: number; worldWidth?: number;
}
export interface FlowCanvasHandle {
  zoom: (action: "in" | "out" | "fit") => void;
  focus: (id: string) => void;
  getViewport: () => FlowViewport;
  restoreViewport: (value: FlowViewport) => void;
}

interface Props {
  definition: FlowDefinition; selected: string | null; onSelect: (id: string | null) => void;
  onChange: (definition: FlowDefinition) => void; readonly?: boolean; runs?: NodeRun[]; issues?: ValidationIssue[];
  onInsertAfter?: (nodeId: string, edgeId: string, anchor: DOMRect) => void;
  onDelete?: (nodeId: string) => void; onNormalize?: (nodeId: string) => void;
  onScaleChange?: (percent: number) => void;
}

interface Position { node: FlowNode; x: number; y: number; width: number; height: number }
export const nodeIcons: Record<string, IconName> = { start: "play", exec: "terminal", review: "checkCircle", branch: "branch", join: "gitMerge", system: "sliders", human: "user", end: "check" };
const nodeSymbols: Record<string, string> = { start: "▶", exec: "›_", review: "✓", branch: "◇", join: "⑂", end: "■" };
const cliLabel = (cli: string) => ({ codex: "Codex", claude: "Claude", grok: "Grok" })[cli] ?? cli;

function computeLayout(definition: FlowDefinition) {
  const levels = new Map(definition.nodes.map(node => [node.id, 0]));
  const normal = definition.edges.filter(edge => edge.kind !== "return");
  for (let index = 0; index < definition.nodes.length; index++) {
    let changed = false;
    for (const edge of normal) {
      const level = levels.get(edge.from), target = levels.get(edge.to);
      if (level == null || target == null || level < target) continue;
      levels.set(edge.to, level + 1); changed = true;
    }
    if (!changed) break;
  }
  const groups = new Map<number, FlowNode[]>();
  definition.nodes.forEach(node => { const level = levels.get(node.id) ?? 0; groups.set(level, [...(groups.get(level) ?? []), node]); });
  const columns = Math.max(1, ...[...groups.values()].map(row => row.length));
  const reverse = isSixStepReverse(definition);
  const returns = definition.edges.filter(edge => edge.kind === "return").flatMap(edge => {
    const targets = reverse ? [...new Set(reworkTargetIds(definition.nodes.find(node => node.id === edge.from)))].filter(id => levels.has(id)) : [];
    return (targets.length ? targets : [edge.to]).map(to => ({ edge, to, directed: targets.length > 0 }));
  });
  const routes = [...normal.map(edge => ({ edge, to: edge.to, directed: false, lane: undefined })),
    ...returns.map((route, index) => ({ ...route, lane: reverse ? index : undefined }))];
  const width = Math.max(700, columns * 310 + 200) + (reverse ? Math.max(200, returns.length * 25 + 30) : 0);
  const positions: Position[] = [];
  let cursor = 20;
  for (const [, row] of [...groups.entries()].sort(([left], [right]) => left - right)) {
    row.forEach((node, index) => {
      const terminal = node.type === "start" || node.type === "end";
      const nodeWidth = terminal ? 148 : 258;
      positions.push({ node, x: width / 2 + (index - (row.length - 1) / 2) * 310 - nodeWidth / 2, y: cursor, width: nodeWidth, height: terminal ? 44 : 86 });
    });
    cursor += Math.max(...row.map(node => ["start", "end"].includes(node.type) ? 44 : 86)) + 53;
  }
  return { width, height: Math.max(250, cursor + 15), positions, routes, reverse, byId: new Map(positions.map(item => [item.node.id, item])) };
}

function subtitle(node: FlowNode, definition: FlowDefinition): string {
  if (node.type === "branch" && !isParallelBranch(node)) {
    if (node.config.onReturnLimit === "continue") return `通过继续 · 最多${Number(node.config.maxReturns ?? 3) + 1}轮含首轮`;
    const target = definition.edges.find(edge => edge.from === node.id && edge.kind === "return");
    return `通过继续 · 不通过返回${definition.nodes.find(item => item.id === target?.to)?.title ?? "指定上游"}`;
  }
  if (node.type === "branch") return String(node.config.strategy || "全部分支并行执行");
  if (node.type === "join" && !usesExecutionCli(node)) return "等待所有上游完成";
  if (node.type === "system") return String(node.config.outputLabel || "按本地规则执行");
  if (node.type === "human") return "本机用户核对";
  const member = node.type === "review" && Array.isArray(node.config.members) ? node.config.members[0] as Record<string, unknown> | undefined : undefined;
  return `${cliLabel(String(member?.cli || node.config.cli || "待选择 CLI"))} · ${String(member?.model || node.config.model || "待选择模型")}`;
}

function pathFor(edge: FlowEdge, from: Position, to: Position, outside: number, lane?: number): string {
  if (edge.kind === "return") {
    if (lane !== undefined) return `M ${from.x + from.width} ${from.y + from.height / 2} H ${outside} V ${to.y - 21 - lane * 3} H ${to.x + to.width / 2} V ${to.y}`;
    return `M ${from.x + from.width} ${from.y + from.height / 2} H ${outside} V ${to.y + to.height / 2} H ${to.x + to.width}`;
  }
  const startX = from.x + from.width / 2, endX = to.x + to.width / 2;
  const middle = (from.y + from.height + to.y) / 2;
  return `M ${startX} ${from.y + from.height} V ${middle} H ${endX} V ${to.y}`;
}

export const FlowCanvas = forwardRef<FlowCanvasHandle, Props>(function FlowCanvas(props, ref) {
  const scroll = useRef<HTMLDivElement>(null);
  useStableOverflowGutter(scroll);
  const [scale, setScale] = useState(1);
  const scaleRef = useRef(scale); scaleRef.current = scale;
  const horizontalOffset = useRef(0);
  const viewport = useRef<{ width: number; outerWidth: number; worldWidth: number; worldHeight: number; scale: number; left: number; visible: boolean } | null>(null);
  const pendingRestore = useRef<FlowViewport | null>(null);
  const marker = useId().replace(/:/g, "");
  const layout = useMemo(() => computeLayout(props.definition), [props.definition]);
  const worldWidth = useRef(layout.width); worldWidth.current = layout.width;
  const runs = useMemo(() => new Map((props.runs ?? []).map(run => [run.nodeId, run])), [props.runs]);
  const invalid = useMemo(() => new Set((props.issues ?? []).map(issue => issue.focus)), [props.issues]);
  const alignViewport = () => {
    const element = scroll.current;
    if (!element) return;
    const width = element.clientWidth;
    if (!width) { if (viewport.current) viewport.current.visible = false; return; }
    const outerWidth = element.getBoundingClientRect().width;
    const currentScale = scaleRef.current, currentWorldWidth = worldWidth.current;
    const centeredLeft = Math.max(0, (currentWorldWidth * currentScale - width) / 2);
    const restore = pendingRestore.current;
    if (restore && restore.scale === currentScale) {
      const hasAnchor = typeof restore.horizontalOffset === "number" && Number.isFinite(restore.horizontalOffset);
      const sameWidth = restore.outerWidth === undefined ? restore.viewportWidth === width : restore.outerWidth === outerWidth;
      const sameGeometry = sameWidth && restore.worldWidth === currentWorldWidth;
      element.scrollLeft = hasAnchor && !sameGeometry ? centeredLeft + restore.horizontalOffset! * currentScale : restore.left;
      element.scrollTop = restore.top;
      horizontalOffset.current = hasAnchor ? restore.horizontalOffset! : (element.scrollLeft - centeredLeft) / currentScale;
      pendingRestore.current = null;
    } else {
      const previous = viewport.current;
      if (previous && previous.outerWidth === outerWidth && previous.worldWidth === currentWorldWidth && previous.worldHeight === layout.height && previous.scale === currentScale) {
        if (previous.visible && previous.width === width) return;
        // 原生滚动轨道变化或画布重新显示时，沿用原滚动位置。
        element.scrollLeft = previous.left;
      } else {
        // 布局或图发生变化时，按图中心恢复世界坐标中的水平偏移。
        element.scrollLeft = Math.max(0, Math.min(element.scrollWidth - width, centeredLeft + horizontalOffset.current * currentScale));
      }
    }
    viewport.current = { width, outerWidth, worldWidth: currentWorldWidth, worldHeight: layout.height, scale: currentScale, left: element.scrollLeft, visible: true };
  };
  const alignViewportRef = useRef(alignViewport); alignViewportRef.current = alignViewport;
  const rememberHorizontalScroll = () => {
    const element = scroll.current, previous = viewport.current;
    if (!element || !previous?.visible || !element.clientWidth || previous.width !== element.clientWidth || previous.scale !== scaleRef.current || previous.worldWidth !== worldWidth.current) return;
    if (element.scrollLeft === previous.left || element.getBoundingClientRect().width !== previous.outerWidth) return;
    const centeredLeft = Math.max(0, (worldWidth.current * scaleRef.current - element.clientWidth) / 2);
    horizontalOffset.current = (element.scrollLeft - centeredLeft) / scaleRef.current;
    previous.left = element.scrollLeft;
  };
  const fit = () => setScale(Math.min(1, Math.max(.4, ((scroll.current?.clientWidth ?? layout.width) - 16) / layout.width)));
  useEffect(() => { props.onScaleChange?.(Math.round(scale * 100)); }, [scale, props.onScaleChange]);
  useImperativeHandle(ref, () => ({
    zoom: action => { if (action === "fit") fit(); else setScale(value => Math.min(1.5, Math.max(.4, value + (action === "in" ? .1 : -.1)))); },
    focus: id => {
      const element = scroll.current?.querySelector<HTMLElement>(`[data-node-id="${CSS.escape(id)}"]`);
      element?.scrollIntoView({ block: "center", inline: "center", behavior: "smooth" });
      element?.focus({ preventScroll: true });
    },
    getViewport: () => {
      alignViewportRef.current();
      rememberHorizontalScroll();
      return { scale: scaleRef.current, left: scroll.current?.scrollLeft ?? 0, top: scroll.current?.scrollTop ?? 0,
        horizontalOffset: horizontalOffset.current, viewportWidth: scroll.current?.clientWidth ?? 0,
        outerWidth: scroll.current?.getBoundingClientRect().width, worldWidth: worldWidth.current };
    },
    restoreViewport: value => {
      pendingRestore.current = value;
      setScale(value.scale);
      if (scaleRef.current === value.scale) alignViewportRef.current();
    },
  }), [layout.width]);
  // 父容器从会话隐藏态恢复时scale/图宽可能不变，提交后就消费恢复请求，不等待Observer通知。
  useLayoutEffect(() => { alignViewportRef.current(); });
  useEffect(() => {
    const element = scroll.current;
    if (!element) return;
    const observer = new ResizeObserver(() => alignViewportRef.current());
    observer.observe(element);
    return () => observer.disconnect();
  }, []);
  return <div className="orch-flow-scroll" ref={scroll} tabIndex={0} data-scale={Math.round(scale * 100)} onScroll={rememberHorizontalScroll} aria-label={props.readonly ? "运行流程图" : "流程编辑画布"}>
    <div className="orch-flow-stage" style={{ width: layout.width * scale, height: layout.height * scale }}>
      <div className="orch-flow-canvas" style={{ width: layout.width, height: layout.height, transform: `scale(${scale})` }} onClick={event => { if (event.target === event.currentTarget) props.onSelect(null); }}>
        <svg className="orch-flow-edges" width={layout.width} height={layout.height} aria-label="节点依赖与评审退回连线">
          <defs>{["normal", "return", "passed"].map(kind => <marker key={kind} id={`${marker}-${kind}`} markerWidth="7" markerHeight="7" refX="6" refY="3.5" orient="auto"><path d="M0 0 L7 3.5 L0 7" className={`orch-flow-arrow ${kind}`} /></marker>)}</defs>
          {layout.routes.map(({ edge, to: target, directed, lane }) => {
            const from = layout.byId.get(edge.from), to = layout.byId.get(target);
            if (!from || !to) return null;
            const kind = edge.kind === "return" ? "return" : from.node.type === "branch" && !isParallelBranch(from.node) ? "passed" : "normal";
            const outside = lane === undefined ? Math.max(from.x + from.width, to.x + to.width) + 65 : layout.width - 25 * (lane + 1);
            const path = pathFor(edge, from, to, outside, lane);
            const selected = props.selected === edge.id;
            const middle = (from.y + from.height + to.y) / 2;
            const outcome = edge.condition === "true" ? from.node.config.onReturnLimit === "continue" ? "通过／耗尽携问题继续" : "通过" : "不通过";
            const returnLabel = directed ? `未到上限 · 补${to.node.title}` : from.node.config.onReturnLimit === "continue" ? "未到上限 · 返回补充" : "不通过 · 返回修改";
            return <g key={`${edge.id}:${target}`} className={`orch-flow-edge ${kind}${selected ? " on" : ""}`}>
              {!props.readonly && <path d={path} className="orch-flow-edge-hit" role="button" tabIndex={0} aria-label={`连线 ${from.node.title} 到 ${to.node.title}`} onClick={() => props.onSelect(directed ? from.node.id : edge.id)} onKeyDown={event => { if (event.key === "Enter" || event.key === " ") { event.preventDefault(); props.onSelect(directed ? from.node.id : edge.id); } }} />}
              <path d={path} className="orch-flow-edge-line" markerEnd={`url(#${marker}-${kind})`} />
              {kind === "return" ? <text className="orch-flow-edge-text" x={outside + 9} y={from.y - 15} transform={`rotate(-90 ${outside + 9} ${from.y - 15})`}>{returnLabel}</text> : edge.condition && <text className="orch-flow-edge-text" x={to.x + to.width / 2 + 13} y={middle + 4}>{outcome}</text>}
            </g>;
          })}
        </svg>
        {layout.reverse && [["scan", "阶段一 · 需求取证与评审"], ["documents-fork", "阶段二 · 追踪资料并行生成与评审"]].map(([id, title]) => {
          const position = layout.byId.get(id);
          return position && <span key={id} className="orch-reverse-stage" style={{ top: position.y - 27, left: position.x - 75 }}>{title}</span>;
        })}
        {layout.positions.map(item => {
          const node = item.node, run = runs.get(node.id);
          const state = run?.attempt && run.attempt > 1 && ["running", "ready", "pending"].includes(run.status) ? "rework" : run?.status;
          const terminal = node.type === "start" || node.type === "end";
          const title = terminal ? nodeLabels[node.type] : node.title;
          const accessibleTitle = terminal && node.title !== title ? `${title}，${node.title}` : title;
          return <div key={node.id} className={`orch-flow-node-wrap type-${node.type}`} style={{ left: item.x, top: item.y, width: item.width, height: item.height }}>
            <button type="button" data-flow-id={node.id} data-node-id={node.id} data-st={state ?? ""} title={terminal ? node.title : undefined} aria-pressed={props.selected === node.id} aria-label={`${accessibleTitle}${state ? `，${statusLabels[state] ?? state}` : ""}`} className={`orch-flow-node type-${node.type}${terminal ? " terminal" : ""}${props.selected === node.id ? " sel" : ""}${invalid.has(node.id) ? " invalid" : ""}${state ? ` st-${state}` : ""}`} onClick={() => props.onSelect(node.id)}>
              <span className="orch-flow-node-head"><span className="orch-flow-kind-icon">{nodeSymbols[node.type] ? <span>{nodeSymbols[node.type]}</span> : <Icon name={nodeIcons[node.type]} size={14} />}</span><span className="orch-flow-node-title">{title}</span>{state && <span className="orch-flow-state">{statusLabels[state] ?? state}</span>}</span>
              {!terminal && <span className="orch-flow-node-sub">{subtitle(node, props.definition)}</span>}
            </button>
          </div>;
        })}
        {!props.readonly && props.onInsertAfter && props.definition.edges.filter(edge => edge.kind !== "return").map(edge => {
          const from = layout.byId.get(edge.from), to = layout.byId.get(edge.to);
          if (!from || !to) return null;
          return <button key={`insert-${edge.id}`} className="orch-flow-insert" style={{ left: to.x + to.width / 2 - 10.5, top: (from.y + from.height + to.y) / 2 - 10.5 }} aria-label={`在「${from.node.title}」之后插入节点`} onClick={event => props.onInsertAfter?.(from.node.id, edge.id, event.currentTarget.getBoundingClientRect())}>＋</button>;
        })}
      </div>
    </div>
  </div>;
});
