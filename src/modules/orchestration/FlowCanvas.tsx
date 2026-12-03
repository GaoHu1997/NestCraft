import { forwardRef, useEffect, useImperativeHandle, useMemo, useRef, useState } from "react";
import type { FlowDefinition, FlowEdge, FlowNode, NodeRun, ValidationIssue } from "./types";
import { nodeLabels, statusLabels } from "./types";

export interface FlowCanvasHandle {
  zoom: (action: "in" | "out" | "fit") => void;
  focus: (id: string) => void;
}

interface Props {
  definition: FlowDefinition;
  selected: string | null;
  onSelect: (id: string | null) => void;
  onChange: (definition: FlowDefinition) => void;
  readonly?: boolean;
  runs?: NodeRun[];
  issues?: ValidationIssue[];
  onInsertAfter?: (nodeId: string) => void;
}

interface PositionedNode {
  node: FlowNode;
  x: number;
  y: number;
  width: number;
  height: number;
  depth: number;
}

interface Layout {
  nodes: PositionedNode[];
  byId: Map<string, PositionedNode>;
  width: number;
  height: number;
  parallelLayers: Array<{ y: number; count: number }>;
}

const NODE_GAP = 26;
const LAYER_GAP = 70;

function nodeWidth(kind: string): number {
  return kind === "start" || kind === "end" ? 188 : kind === "branch" || kind === "join" ? 190 : 236;
}

function nodeHeight(kind: string): number {
  return kind === "start" || kind === "end" ? 56 : kind === "branch" || kind === "join" ? 92 : 136;
}

function computeLayout(definition: FlowDefinition): Layout {
  const nodes = definition.nodes;
  const indegree = new Map<string, number>();
  const outgoing = new Map<string, string[]>();
  for (const node of nodes) {
    indegree.set(node.id, 0);
    outgoing.set(node.id, []);
  }
  for (const edge of definition.edges) {
    if (!indegree.has(edge.from) || !indegree.has(edge.to)) continue;
    indegree.set(edge.to, (indegree.get(edge.to) ?? 0) + 1);
    outgoing.get(edge.from)?.push(edge.to);
  }
  const start = nodes.find(node => node.type === "start");
  const depth = new Map<string, number>();
  for (const node of nodes) depth.set(node.id, 0);
  const queue = nodes.filter(node => (indegree.get(node.id) ?? 0) === 0).map(node => node.id);
  if (start && !queue.includes(start.id)) queue.unshift(start.id);
  const visited = new Set<string>();
  while (queue.length) {
    const id = queue.shift() as string;
    if (visited.has(id)) continue;
    visited.add(id);
    for (const target of outgoing.get(id) ?? []) {
      depth.set(target, Math.max(depth.get(target) ?? 0, (depth.get(id) ?? 0) + 1));
      const next = (indegree.get(target) ?? 0) - 1;
      indegree.set(target, next);
      if (next <= 0) queue.push(target);
    }
  }
  nodes.forEach((node, index) => {
    if (!visited.has(node.id)) depth.set(node.id, index);
  });
  const layers = new Map<number, FlowNode[]>();
  for (const node of nodes) {
    const level = depth.get(node.id) ?? 0;
    const rows = layers.get(level) ?? [];
    rows.push(node);
    layers.set(level, rows);
  }
  for (const rows of layers.values()) {
    rows.sort((left, right) => left.x - right.x || left.title.localeCompare(right.title, "zh-CN"));
  }
  const maxColumns = Math.max(1, ...Array.from(layers.values(), rows => rows.length));
  const width = Math.max(620, maxColumns * (236 + NODE_GAP) + 112);
  const positioned: PositionedNode[] = [];
  const parallelLayers: Array<{ y: number; count: number }> = [];
  let cursor = 30;
  for (const [level, rows] of [...layers.entries()].sort((left, right) => left[0] - right[0])) {
    const maxHeight = Math.max(...rows.map(node => nodeHeight(node.type)));
    const ids = new Set(rows.map(node => node.id));
    const incoming = definition.edges.filter(edge => ids.has(edge.to));
    if (level > 0 && rows.length > 1 && incoming.length > 0 && incoming.every(edge => !edge.condition)) {
      parallelLayers.push({ y: cursor - 25, count: rows.length });
    }
    rows.forEach((node, index) => {
      const itemWidth = nodeWidth(node.type);
      const itemHeight = nodeHeight(node.type);
      positioned.push({
        node,
        x: width / 2 + (index - (rows.length - 1) / 2) * (236 + NODE_GAP) - itemWidth / 2,
        y: cursor + (maxHeight - itemHeight) / 2,
        width: itemWidth,
        height: itemHeight,
        depth: level,
      });
    });
    cursor += maxHeight + LAYER_GAP;
  }
  return {
    nodes: positioned,
    byId: new Map(positioned.map(item => [item.node.id, item])),
    width,
    height: Math.max(360, cursor + 34),
    parallelLayers,
  };
}

function nodeSummary(node: FlowNode): string {
  const config = node.config;
  const prompt = String(config.prompt ?? "").replace(/\s+/g, " ").trim();
  const rationale = String(config.rationale ?? "").replace(/\s+/g, " ").trim();
  if (prompt) return prompt.slice(0, 96) + (prompt.length > 96 ? "…" : "");
  if (rationale) return rationale.slice(0, 96) + (rationale.length > 96 ? "…" : "");
  if (node.type === "start") return config.trigger === "cron" ? `定时 ${String(config.cron ?? "")}` : "手动触发 · 不调用模型";
  if (node.type === "end") return "仅在明确确认后完成，不代替需求验收";
  if (node.type === "review") {
    const members = Array.isArray(config.members) ? config.members.length : 0;
    return `${members || 2} 位评审 · ${String(config.rule ?? "all_pass")}`;
  }
  if (node.type === "branch") return String(config.expression ?? "等待设置条件");
  if (node.type === "join") return "等待全部被激活的上游完成";
  return "等待配置";
}

function executorLabel(node: FlowNode): string {
  const config = node.config;
  if (node.type === "exec") {
    return [String(config.cli ?? "待配置 CLI"), String(config.permission ?? "plan")].filter(Boolean).join(" · ");
  }
  if (node.type === "review") {
    const members = Array.isArray(config.members) ? config.members : [];
    return members.map(member => String((member as Record<string, unknown>).cli ?? "待配置")).join(" · ") || "待配置评审成员";
  }
  if (node.type === "start") return config.trigger === "cron" ? "系统 · 定时" : "系统 · 自动";
  if (node.type === "end") return "人工门";
  if (node.type === "branch") return "系统 · 条件";
  return "系统 · 汇聚";
}

function kindLabel(node: FlowNode): string {
  if (node.type === "exec") return "AI 执行";
  if (node.type === "review") return "AI 评审";
  if (node.type === "start" || node.type === "join" || node.type === "branch") return "系统步骤";
  return "人工门";
}

function edgePath(from: PositionedNode, to: PositionedNode): string {
  const startX = from.x + from.width / 2;
  const startY = from.y + from.height;
  const endX = to.x + to.width / 2;
  const endY = to.y;
  if (Math.abs(startX - endX) < 1) return `M ${startX} ${startY} V ${endY}`;
  const middleY = startY + Math.max(18, (endY - startY) / 2);
  return `M ${startX} ${startY} V ${middleY} H ${endX} V ${endY}`;
}

export const FlowCanvas = forwardRef<FlowCanvasHandle, Props>(function FlowCanvas(props, ref) {
  const scrollRef = useRef<HTMLDivElement>(null);
  const [scale, setScale] = useState(1);
  const autoFit = useRef(true);
  const layout = useMemo(() => computeLayout(props.definition), [props.definition]);
  const runs = useMemo(() => new Map((props.runs ?? []).map(run => [run.nodeId, run])), [props.runs]);
  const issueNodes = useMemo(() => new Set((props.issues ?? []).map(issue => issue.focus).filter(Boolean) as string[]), [props.issues]);
  const outgoing = useMemo(() => {
    const map = new Map<string, FlowEdge[]>();
    for (const edge of props.definition.edges) {
      map.set(edge.from, [...(map.get(edge.from) ?? []), edge]);
    }
    return map;
  }, [props.definition.edges]);
  const selectedEdge = props.definition.edges.find(edge => edge.id === props.selected) ?? null;

  const fit = () => {
    const element = scrollRef.current;
    if (!element) return;
    // 纵向流程优先保持可读的 100%，仅按宽度收缩，剩余高度交给画布滚动。
    const next = Math.min(1, Math.max(0.6, (element.clientWidth - 40) / layout.width));
    setScale(Number.isFinite(next) ? next : 1);
    element.scrollTo({ left: 0, top: 0, behavior: "smooth" });
  };

  useImperativeHandle(ref, () => ({
    zoom: action => {
      if (action === "fit") {
        autoFit.current = true;
        fit();
      } else {
        autoFit.current = false;
        setScale(current => Math.min(1.4, Math.max(0.5, current + (action === "in" ? 0.1 : -0.1))));
      }
    },
    focus: id => {
      const element = scrollRef.current?.querySelector<HTMLElement>(`[data-flow-id="${CSS.escape(id)}"]`);
      element?.scrollIntoView({ block: "center", inline: "center", behavior: "smooth" });
      element?.focus({ preventScroll: true });
    },
  }), [layout.height, layout.width]);

  useEffect(() => {
    if (!autoFit.current || !scrollRef.current) return;
    const frame = requestAnimationFrame(fit);
    return () => cancelAnimationFrame(frame);
  }, [layout.width, layout.height]);

  useEffect(() => {
    const element = scrollRef.current;
    if (!element) return;
    const observer = new ResizeObserver(() => {
      if (autoFit.current) fit();
    });
    observer.observe(element);
    return () => observer.disconnect();
  }, [layout.width, layout.height]);

  const scaledWidth = Math.max(1, layout.width * scale);
  const scaledHeight = Math.max(1, layout.height * scale);
  return <div className="orch-flow-scroll" ref={scrollRef} aria-label="纵向流程画布，可选择节点或连线查看属性">
    <div className="orch-flow-stage" style={{ width: scaledWidth, height: scaledHeight }}>
      <div className="orch-flow-canvas" style={{ width: layout.width, height: layout.height, transform: `scale(${scale})` }}
        onClick={event => { if (event.target === event.currentTarget) props.onSelect(null); }}>
        <svg className="orch-flow-edges" width={layout.width} height={layout.height} aria-hidden="true">
          <defs>
            <marker id="orch-flow-arrow" viewBox="0 0 10 10" refX="8" refY="5" markerWidth="6" markerHeight="6" orient="auto-start-reverse">
              <path d="M 0 0 L 10 5 L 0 10 z" className="orch-flow-arrow" />
            </marker>
          </defs>
          {props.definition.edges.map(edge => {
            const from = layout.byId.get(edge.from), to = layout.byId.get(edge.to);
            if (!from || !to) return null;
            const path = edgePath(from, to);
            const active = selectedEdge?.id === edge.id;
            return <g key={edge.id} className={`orch-flow-edge${active ? " on" : ""}`}>
              <path d={path} className="orch-flow-edge-hit" tabIndex={0} role="button" aria-label={`连线 ${from.node.title} 到 ${to.node.title}`}
                onClick={() => props.onSelect(edge.id)} onKeyDown={event => { if (event.key === "Enter" || event.key === " ") { event.preventDefault(); props.onSelect(edge.id); } }} />
              <path d={path} className="orch-flow-edge-line" markerEnd="url(#orch-flow-arrow)" />
            </g>;
          })}
        </svg>
        {layout.parallelLayers.map(layer => <div className="orch-flow-parallel" key={`parallel-${layer.y}`} style={{ top: layer.y, left: "50%" }}>
          <span>并行分片 {layer.count} 路 · 全部完成后合并</span>
        </div>)}
        {layout.nodes.map((item, index) => {
          const node = item.node;
          const run = runs.get(node.id);
          const status = run?.status;
          const selected = props.selected === node.id;
          const invalid = issueNodes.has(node.id);
          const edges = outgoing.get(node.id) ?? [];
          const canInsert = Boolean(props.onInsertAfter) && !props.readonly && node.type !== "end" && edges.length === 1 && edges[0].to !== "end";
          const cli = node.config.cli ? String(node.config.cli) : "";
          const permission = node.config.permission ? String(node.config.permission) : "";
          return <div className={`orch-flow-node-wrap type-${node.type}`} key={node.id} style={{ left: item.x, top: item.y, width: item.width, height: item.height }}>
            <button type="button" className={`orch-flow-node type-${node.type}${selected ? " sel" : ""}${invalid ? " invalid" : ""}${status ? ` st-${status}` : ""}`}
              data-flow-id={node.id} data-node-id={node.id} data-st={status ?? ""} aria-pressed={selected}
              aria-label={`${nodeLabels[node.type]}：${node.title}${status ? `，${statusLabels[status] ?? status}` : ""}`}
              onClick={() => props.onSelect(node.id)}>
              <span className="orch-flow-node-head"><b>{kindLabel(node)}</b><small>{executorLabel(node)}</small></span>
              <span className="orch-flow-node-title">{node.title}</span>
              <span className="orch-flow-node-summary">{nodeSummary(node)}</span>
              <span className="orch-flow-node-meta">
                <span className="orch-flow-step">#{index + 1}</span>
                {node.type === "exec" && <span className="orch-flow-tag ai">AI 建议</span>}
                {node.type === "review" && <span className="orch-flow-tag human">双人评审</span>}
                {node.type === "end" && <span className="orch-flow-tag human">人工确认</span>}
                {cli && <span className="orch-flow-tag cli">{cli}</span>}
                {permission && <span className="orch-flow-tag permission">{permission}</span>}
                {status && <span className="orch-flow-tag status">{statusLabels[status] ?? status}</span>}
              </span>
              {node.config.rationale ? <span className="orch-flow-rationale"><b>AI 选择</b> · {String(node.config.rationale).slice(0, 110)}</span> : null}
            </button>
            {canInsert && <button type="button" className="orch-flow-insert" title="在此节点后插入执行节点" aria-label={`在「${node.title}」之后插入节点`}
              onClick={() => props.onInsertAfter?.(node.id)}>＋</button>}
          </div>;
        })}
        {selectedEdge && (() => {
          const from = layout.byId.get(selectedEdge.from), to = layout.byId.get(selectedEdge.to);
          if (!from || !to) return null;
          return <div className="orch-flow-edge-label" style={{ left: to.x + to.width / 2 + 8, top: from.y + from.height + Math.max(18, (to.y - from.y - from.height) / 2) - 12 }}>
            <b>连线</b> {from.node.title} → {to.node.title}{selectedEdge.condition ? ` · ${selectedEdge.condition === "true" ? "通过" : "否则"}` : ""}
          </div>;
        })()}
      </div>
    </div>
  </div>;
});
