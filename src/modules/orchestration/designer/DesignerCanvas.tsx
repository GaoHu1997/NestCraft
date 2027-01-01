import { forwardRef, useEffect, useId, useImperativeHandle, useLayoutEffect, useMemo, useRef, useState, type PointerEvent } from "react";
import { Icon } from "@/components/icons";
import type { FlowDefinition, FlowNode } from "../types";
import type { FlowViewport } from "../FlowCanvas";
import { conditionLabel, getIO, kindOf, type DesignIssue } from "./model";
import { isCard, labels, sizeOf, TypeIcon } from "./visual";

export interface DesignerCanvasHandle { zoom: (action: "in" | "out" | "fit") => void; focus: (id: string) => void; getViewport: () => FlowViewport; restoreViewport: (value: FlowViewport) => void }
interface Props { definition: FlowDefinition; selected: string | null; onSelect: (id: string) => void; onChange: (definition: FlowDefinition) => void; onConnect: (from: string, to: string) => void; onAdd: (kind: string, x: number, y: number) => void; disabled?: boolean; issues: DesignIssue[]; onScaleChange?: (percent: number) => void }
type Gesture = { type: "move"; nodeId: string; fromX: number; fromY: number; x: number; y: number } | { type: "wire"; nodeId: string; x: number; y: number };

export const DesignerCanvas = forwardRef<DesignerCanvasHandle, Props>(function DesignerCanvas(props, ref) {
  const scroll = useRef<HTMLDivElement>(null);
  const world = useRef<HTMLDivElement>(null);
  const [scale, setScale] = useState(1);
  const [compact, setCompact] = useState(false);
  const [gesture, setGesture] = useState<Gesture | null>(null);
  const gestureRef = useRef(gesture); gestureRef.current = gesture;
  const [preview, setPreview] = useState<{ id: string; x: number; y: number } | null>(null);
  const markerId = useId().replace(/:/g, "");
  const returnMarkerId = `${markerId}-return`;
  const latest = useRef(props); latest.current = props;
  const nodes = props.definition.nodes;
  const horizontalRatio = compact ? .55 : 1;
  const visualBox = (node: FlowNode) => {
    const size = sizeOf(node);
    const width = compact && isCard(node) ? 166 : size.w;
    const x = Math.max(9, (node.x + size.w / 2) * horizontalRatio - width / 2);
    return { ...size, w: width, x, y: node.y };
  };
  const bounds = useMemo(() => ({
    width: Math.max(720 * horizontalRatio, ...nodes.map(node => {
      const box = visualBox(node);
      return box.x + box.w + (isCard(node) ? (compact ? 9 : 36) : 145);
    })),
    height: Math.max(710, ...nodes.map(node => node.y + sizeOf(node).h + 24)),
  }), [compact, horizontalRatio, nodes]);
  useLayoutEffect(() => {
    const element = scroll.current;
    if (!element) return;
    const update = () => setCompact(element.clientWidth <= 620);
    update();
    const observer = typeof ResizeObserver === "undefined" ? null : new ResizeObserver(update);
    observer?.observe(element);
    return () => observer?.disconnect();
  }, []);
  const changeScale = (value: number) => { const next = Math.max(.3, Math.min(1.8, value)); setScale(next); props.onScaleChange?.(Math.round(next * 100)); };
  const fit = () => {
    const box = scroll.current;
    if (!box) return;
    changeScale(Math.min(1, (box.clientWidth - 10) / bounds.width, (box.clientHeight - 6) / bounds.height));
    box.scrollTo(0, 0);
  };
  useEffect(() => {
    const frame = requestAnimationFrame(fit);
    return () => cancelAnimationFrame(frame);
  }, [compact]);
  useImperativeHandle(ref, () => ({ zoom(action) { if (action === "fit") fit(); else changeScale(scale + (action === "in" ? .1 : -.1)); }, focus(id) { const node = nodes.find(node => node.id === id); const box = scroll.current; if (box && node) { const target = visualBox(node); box.scrollTo({ left: Math.max(0, (target.x + target.w / 2) * scale - box.clientWidth / 2), top: Math.max(0, node.y * scale - 80), behavior: "smooth" }); } }, getViewport() { return { scale, left: scroll.current?.scrollLeft ?? 0, top: scroll.current?.scrollTop ?? 0 }; }, restoreViewport(view) { changeScale(view.scale); requestAnimationFrame(() => scroll.current?.scrollTo(view.left, view.top)); } }));
  const point = (clientX: number, clientY: number) => { const rect = world.current!.getBoundingClientRect(); return { x: (clientX - rect.left) / scale, y: (clientY - rect.top) / scale }; };
  const start = (event: PointerEvent, node: FlowNode) => {
    if (event.button !== 0 || props.disabled) return;
    event.preventDefault(); props.onSelect(node.id);
    const p = point(event.clientX, event.clientY);
    const wiring = (event.target as HTMLElement).closest("[data-connect]");
    const box = visualBox(node);
    setGesture(wiring ? { type: "wire", nodeId: node.id, ...p } : { type: "move", nodeId: node.id, fromX: p.x, fromY: p.y, x: box.x, y: node.y });
    event.currentTarget.setPointerCapture(event.pointerId);
  };
  const move = (event: PointerEvent) => {
    const g = gestureRef.current; if (!g || !world.current) return;
    const p = point(event.clientX, event.clientY);
    if (g.type === "wire") setGesture({ ...g, ...p });
    else setPreview({ id: g.nodeId, x: Math.max(10, Math.round(g.x + p.x - g.fromX)), y: Math.max(10, Math.round(g.y + p.y - g.fromY)) });
  };
  const end = (event: PointerEvent) => {
    const g = gestureRef.current; if (!g) return;
    if (g.type === "wire") { const target = document.elementFromPoint(event.clientX, event.clientY)?.closest<HTMLElement>("[data-node]")?.dataset.node; if (target && target !== g.nodeId) props.onConnect(g.nodeId, target); }
    else if (preview && (preview.x !== g.x || preview.y !== g.y)) props.onChange({
      ...props.definition,
      nodes: nodes.map(node => {
        if (node.id !== g.nodeId) return node;
        const size = sizeOf(node);
        const width = compact && isCard(node) ? 166 : size.w;
        const storedX = compact ? (preview.x + width / 2) / horizontalRatio - size.w / 2 : preview.x;
        return { ...node, x: Math.max(10, Math.round(storedX)), y: preview.y };
      }),
    });
    setGesture(null); setPreview(null);
    if (event.currentTarget.hasPointerCapture(event.pointerId)) event.currentTarget.releasePointerCapture(event.pointerId);
  };
  const boxOf = (node: FlowNode) => {
    const box = visualBox(node);
    return preview?.id === node.id ? { ...box, x: preview.x, y: preview.y } : box;
  };
  const edgeGeometry = (from: FlowNode, to: FlowNode, returning: boolean) => { const a = boxOf(from), b = boxOf(to); const ax = a.x + a.w / 2, ay = a.y + a.h, bx = b.x + b.w / 2, by = b.y; const mid = Math.max(ay + 22, (ay + by) / 2); if (returning || by < ay) { const outside = Math.max(a.x + a.w, b.x + b.w) + 65; return { path: `M${a.x + a.w} ${a.y + a.h / 2} H${outside} V${b.y + b.h / 2} H${b.x + b.w}`, x: outside, y: (ay + by) / 2 }; } return { path: `M${ax} ${ay} V${mid} H${bx} V${by}`, x: (ax + bx) / 2, y: mid }; };
  return <div ref={scroll} className="canvas-scroll scroll fd-canvas-scroll" aria-label="可滚动流程画布" onDragOver={event => { if (!props.disabled) { event.preventDefault(); event.dataTransfer.dropEffect = "copy"; } }} onDrop={event => { event.preventDefault(); if (!props.disabled && world.current) { const p = point(event.clientX, event.clientY); props.onAdd(event.dataTransfer.getData("application/x-nestcraft-node"), p.x, p.y); } }}>
    <div style={{ width: bounds.width * scale, height: bounds.height * scale, flexShrink: 0, position: "relative", marginInline: "auto" }}>
      <div ref={world} className="fd-world" style={{ width: bounds.width, height: bounds.height, transform: `scale(${scale})` }}>
        <svg className="fd-edges" aria-label="流程连线"><defs><marker id={markerId} markerUnits="userSpaceOnUse" viewBox="0 0 10 10" refX="9" refY="5" markerWidth="10" markerHeight="10" orient="auto"><path className="edge-arrow" d="M1 1L9 5L1 9" fill="none" stroke="var(--edge)" strokeWidth="1.7" /></marker><marker id={returnMarkerId} markerUnits="userSpaceOnUse" viewBox="0 0 10 10" refX="9" refY="5" markerWidth="10" markerHeight="10" orient="auto"><path className="edge-arrow edge-arrow-return" d="M1 1L9 5L1 9" fill="none" stroke="var(--orange)" strokeWidth="1.7" /></marker></defs>
          {props.definition.edges.map(edge => { const a = nodes.find(node => node.id === edge.from), b = nodes.find(node => node.id === edge.to); if (!a || !b) return null; const returning = edge.kind === "return"; const geo = edgeGeometry(a, b, returning); const condition = kindOf(a) === "gateway"; const label = conditionLabel(props.definition, edge); const text = label.length > 32 ? label.slice(0, 29) + "…" : label; const width = Math.max(108, Array.from(text).reduce((sum, c) => sum + (c.charCodeAt(0) > 127 ? 13 : 7.4), 16)); return <g key={edge.id} tabIndex={0} role="button" aria-label={`${a.title} → ${b.title}${condition ? "，" + label : ""}${returning ? "，退回线" : ""}`} data-edge={edge.id} className={`connection ${returning ? "returning" : ""} ${props.selected === edge.id ? "selected" : ""} ${props.issues.some(issue => issue.edgeId === edge.id) ? "has-error" : ""}`} onClick={() => props.onSelect(edge.id)} onKeyDown={event => { if (["Enter", " "].includes(event.key)) { event.preventDefault(); props.onSelect(edge.id); } }}><path className="edge-line" d={geo.path} markerEnd={`url(#${returning ? returnMarkerId : markerId})`} /><path className="edge-hit" d={geo.path} />{condition && <g className="edge-tag" transform={`translate(${geo.x - width / 2},${geo.y - 14})`}><title>{label}</title><rect width={width} height="28" rx="7" /><text x={width / 2} y="18" textAnchor="middle">{text}</text></g>}</g>; })}
        </svg>
        {nodes.map(node => { const kind = kindOf(node), box = boxOf(node), io = getIO(node), card = isCard(node), planner = node.config.coordinationRole === "planner", hostProjection = io.inputMode === "host" && io.outputMode === "host"; return <div key={node.id} role="button" tabIndex={0} aria-label={node.title} aria-pressed={props.selected === node.id} data-node={node.id} title={node.title} className={`flow-node ${kind} ${card ? "node-card" : ["start", "end"].includes(kind) ? "event-node" : "gateway-node"} ${hostProjection ? "host-node" : ""} ${props.selected === node.id ? "selected" : ""} ${props.issues.some(issue => issue.nodeId === node.id) ? "has-error" : ""}`} style={{ width: box.w, left: box.x, top: box.y }} onPointerDown={event => start(event, node)} onPointerMove={move} onPointerUp={end} onPointerCancel={() => { setGesture(null); setPreview(null); }} onClick={() => props.onSelect(node.id)} onKeyDown={event => { if (["Enter", " "].includes(event.key)) { event.preventDefault(); props.onSelect(node.id); } }}>
          {card ? <><TypeIcon kind={planner ? "planner" : kind} /><div className="node-text"><b>{node.title}</b><small>{planner ? "协调 · 提交计划提案" : hostProjection ? `宿主输入 · ${io.outputs.length} 个投影端口` : io.inputs.length || io.outputs.length ? `${io.inputs.length} 输入 · ${io.outputs.length} 输出` : labels[kind]}</small></div><div className="node-types">{[...new Set(io.outputs.map(port => port.kind))].map(kind => <TypeIcon key={kind} kind={kind} />)}</div></> : <><span className="symbol">{kind === "start" ? "▶" : kind === "end" ? "■" : kind === "gateway" ? "×" : "+"}</span><span className="node-label">{node.title}{node.type === "start" && node.config.collaboration ? " · 可靠协作" : ""}</span></>}
          {hostProjection && <span className="host-corner"><Icon name="shieldCheck" />宿主</span>}
          {!["start"].includes(kind) && <span className="port input" aria-hidden="true" />}{node.type !== "end" && <button className="port output" tabIndex={props.disabled ? -1 : 0} aria-label={`从${node.title}拖动连接线`} data-connect disabled={props.disabled} onClick={event => event.stopPropagation()} />}
        </div>; })}
        {gesture?.type === "wire" && (() => { const node = nodes.find(node => node.id === gesture.nodeId); if (!node) return null; const box = boxOf(node); return <svg className="fd-wire-layer" aria-hidden="true"><path className="fd-wire" d={`M${box.x + box.w / 2} ${box.y + box.h} V${gesture.y - 20} H${gesture.x} V${gesture.y}`} /></svg>; })()}
      </div>
    </div>
  </div>;
});
