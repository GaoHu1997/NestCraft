import { forwardRef, useEffect, useImperativeHandle, useRef } from "react";
import LogicFlow, { BezierEdge, BezierEdgeModel, HtmlNode, HtmlNodeModel } from "@logicflow/core";
import "@logicflow/core/dist/index.css";
import type { FlowDefinition, FlowNode, NodeRun, ValidationIssue } from "./types";
import { nodeLabels, statusLabels } from "./types";

const nodeSize = (kind: string) => [kind === "branch" || kind === "start" ? 96 : kind === "join" ? 120 : kind === "end" ? 100 : kind === "exec" ? 104 : 108, kind === "branch" ? 68 : kind === "join" ? 72 : kind === "review" ? 60 : 56];
class OrchestrationEdgeModel extends BezierEdgeModel {
  updatePoints() {
    const middle = (this.startPoint.x + this.endPoint.x) / 2;
    this.updatePath({ x: middle, y: this.startPoint.y }, { x: middle, y: this.endPoint.y });
  }
}
class OrchestrationNodeModel extends HtmlNodeModel {
  setAttributes() {
    const kind = String(this.properties.kind ?? "exec");
    [this.width, this.height] = nodeSize(kind);
    this.text.editable = false;
    this.text.draggable = false;
  }
  getDefaultAnchor() {
    return [{ x: this.x - this.width / 2, y: this.y, id: `${this.id}_left` }, { x: this.x + this.width / 2, y: this.y, id: `${this.id}_right` }];
  }
}
class OrchestrationNode extends HtmlNode {
  setHtml(root: SVGForeignObjectElement) {
    const model = this.props.model, p = model.properties;
    root.style.overflow = "visible";
    const kind = String(p.kind ?? "exec");
    const node = document.createElement("div");
    node.className = `orch-node type-${kind}${p.selected ? " sel" : ""}${p.invalid ? " invalid" : ""}`;
    node.dataset.nodeId = model.id;
    node.dataset.st = String(p.status ?? "");
    node.tabIndex = 0;
    node.setAttribute("role", "button");
    node.setAttribute("aria-label", `${nodeLabels[kind as keyof typeof nodeLabels]}：${String(p.title)}${p.status ? `，${statusLabels[String(p.status)] ?? String(p.status)}` : ""}`);
    node.setAttribute("aria-pressed", String(Boolean(p.selected)));
    const title = document.createElement("b"); title.className = "nt"; title.textContent = String(p.title ?? "节点"); node.append(title);
    if (p.subtitle) { const subtitle = document.createElement("span"); subtitle.className = "ns"; subtitle.textContent = String(p.subtitle); node.append(subtitle); }
    if (p.badge) { const badge = document.createElement("span"); badge.className = "badge"; badge.textContent = String(p.badge); node.append(badge); }
    if (p.status) { const state = document.createElement("span"); state.className = "state-tag"; state.textContent = statusLabels[String(p.status)] ?? String(p.status); node.append(state); }
    node.addEventListener("keydown", event => {
      if (event.key === "Enter" || event.key === " ") { event.preventDefault(); node.dispatchEvent(new CustomEvent("orchestration-node-select", { bubbles: true, detail: model.id })); }
    });
    root.replaceChildren(node);
  }
}
export interface FlowCanvasHandle { zoom: (action: "in" | "out" | "fit") => void; focus: (id: string) => void }
interface Props {
  definition: FlowDefinition; selected: string | null; onSelect: (id: string | null) => void;
  onChange: (definition: FlowDefinition) => void; readonly?: boolean; runs?: NodeRun[]; issues?: ValidationIssue[];
}
const shape = (node: FlowNode, props: Props) => {
  const config = node.config, members = Array.isArray(config.members) ? config.members.length : 0;
  const status = props.runs?.find(run => run.nodeId === node.id)?.status;
  return { kind: node.type, title: node.title, config, status, selected: props.selected === node.id,
    invalid: Boolean(props.issues?.some(issue => issue.focus === node.id)),
    subtitle: node.type === "start" ? (config.trigger === "cron" ? String(config.cron ?? "待配置 cron") : "手动触发") : node.type === "exec" ? String(config.cli ?? "待配置 CLI") : node.type === "review" ? (Array.isArray(config.members) ? config.members.map(member => String(member.cli ?? "待配置")).join(" · ") : "待配置成员") : "",
    badge: node.type === "review" ? `×${members}` : node.type === "start" && config.trigger === "cron" ? "cron" : "" };
};

/** 独立画布实例：属性输入只更新节点属性，不重建编辑表单或原生输入。 */
export const FlowCanvas = forwardRef<FlowCanvasHandle, Props>(function FlowCanvas(props, ref) {
  const host = useRef<HTMLDivElement>(null), engine = useRef<LogicFlow | null>(null);
  const current = useRef(props); current.current = props;
  const syncing = useRef(false);
  const signature = useRef("");
  const autoFit = useRef(true);
  const fit = () => {
    const lf = engine.current, element = host.current; if (!lf || !element) return;
    const nodes = current.current.definition.nodes;
    const left = Math.min(0, ...nodes.map(node => node.x - nodeSize(node.type)[0] / 2)), top = Math.min(0, ...nodes.map(node => node.y - nodeSize(node.type)[1] / 2));
    const right = Math.max(720, ...nodes.map(node => node.x + nodeSize(node.type)[0] / 2)), bottom = Math.max(500, ...nodes.map(node => node.y + nodeSize(node.type)[1] / 2));
    const scale = Math.min(1, element.clientWidth / (right - left), element.clientHeight / (bottom - top));
    const transform = lf.graphModel.transformModel;
    lf.zoom(scale, [0, 0]);
    transform.translate(-left * scale - transform.TRANSLATE_X, -top * scale - transform.TRANSLATE_Y);
  };
  const sync = () => {
    const lf = engine.current; if (!lf) return;
    const p = current.current;
    const next = JSON.stringify([p.definition.nodes.map(node => [node.id, node.type]), p.definition.edges]);
    syncing.current = true;
    if (next !== signature.current) {
      lf.render({ nodes: p.definition.nodes.map(node => ({ id: node.id, type: "orchestration", x: node.x, y: node.y, text: "", properties: shape(node, p) })),
        edges: p.definition.edges.map(edge => ({ id: edge.id, type: "orchestration-edge", sourceNodeId: edge.from, targetNodeId: edge.to, sourceAnchorId: `${edge.from}_right`, targetAnchorId: `${edge.to}_left`, text: edge.condition === "true" ? "通过" : edge.condition === "false" ? "不通过" : "", properties: { condition: edge.condition ?? null } })) });
      if (!signature.current && p.definition.nodes.length) requestAnimationFrame(fit);
      signature.current = next;
    } else for (const node of p.definition.nodes) {
      lf.setProperties(node.id, shape(node, p));
      const model = lf.getNodeModelById(node.id);
      if (model && (model.x !== node.x || model.y !== node.y)) model.moveTo(node.x, node.y);
    }
    lf.updateEditConfig({ isSilentMode: Boolean(p.readonly), nodeTextEdit: false, edgeTextEdit: false });
    syncing.current = false;
  };
  useImperativeHandle(ref, () => ({
    zoom: action => { const lf = engine.current; if (!lf) return; autoFit.current = action === "fit"; if (action === "fit") fit(); else lf.zoom(action === "in"); },
    focus: id => { engine.current?.focusOn({ id }); requestAnimationFrame(() => host.current?.querySelector<HTMLElement>(`[data-node-id="${CSS.escape(id)}"]`)?.focus({ preventScroll: true })); },
  }), []);
  useEffect(() => {
    if (!host.current) return;
    const lf = new LogicFlow({ container: host.current, grid: { visible: true, size: 18, type: "dot", config: { color: "var(--or-line)", thickness: 1 } }, background: { backgroundColor: "transparent" }, edgeType: "orchestration-edge", keyboard: { enabled: false }, history: false, nodeTextEdit: false, edgeTextEdit: false, stopScrollGraph: true });
    lf.register({ type: "orchestration", view: OrchestrationNode, model: OrchestrationNodeModel });
    lf.register({ type: "orchestration-edge", view: BezierEdge, model: OrchestrationEdgeModel });
    engine.current = lf;
    const theme = () => {
      const dark = document.documentElement.dataset.theme === "dark";
      lf.setTheme({ bezier: { stroke: dark ? "#333a46" : "#d3d9e3", strokeWidth: 1.6 }, edgeText: { color: dark ? "#9aa4b2" : "#6b7685", fontSize: 10.5, textWidth: 120, background: { fill: dark ? "#181c23" : "#fff" } }, outline: { stroke: "transparent" }, anchor: { r: 4, fill: dark ? "#181c23" : "#fff", stroke: "#2f6fed" } });
    };
    theme(); const themeObserver = new MutationObserver(theme); themeObserver.observe(document.documentElement, { attributes: true, attributeFilter: ["data-theme"] });
    const changed = () => {
      if (syncing.current || current.current.readonly) return;
      const graph = lf.getGraphRawData();
      const previous = current.current.definition;
      const nodes = graph.nodes.flatMap(data => {
        const saved = previous.nodes.find(node => node.id === data.id);
        return saved ? [{ ...saved, x: data.x, y: data.y }] : [];
      });
      const edges = graph.edges.map(edge => ({ id: edge.id, from: edge.sourceNodeId, to: edge.targetNodeId, condition: (edge.properties?.condition as string | null) ?? previous.edges.find(item => item.id === edge.id)?.condition ?? null }));
      current.current.onChange({ ...previous, nodes, edges });
    };
    lf.on("node:click", ({ data }) => current.current.onSelect(data.id));
    const keyboardSelect = (event: Event) => current.current.onSelect((event as CustomEvent<string>).detail);
    host.current.addEventListener("orchestration-node-select", keyboardSelect);
    const container = host.current;
    lf.on("edge:click", ({ data }) => current.current.onSelect(data.id));
    lf.on("blank:click", () => current.current.onSelect(null));
    lf.on("node:drop,edge:add,edge:delete,edge:adjust,node:delete", changed);
    sync();
    const resize = new ResizeObserver(() => { lf.resize(); if (autoFit.current) fit(); }); resize.observe(host.current);
    return () => { container.removeEventListener("orchestration-node-select", keyboardSelect); themeObserver.disconnect(); resize.disconnect(); lf.destroy(); engine.current = null; signature.current = ""; };
  }, []);
  useEffect(sync, [props.definition, props.selected, props.readonly, props.runs, props.issues]);
  return <div className="orch-canvas" ref={host} aria-label="流程画布，可选择节点查看属性" />;
});
