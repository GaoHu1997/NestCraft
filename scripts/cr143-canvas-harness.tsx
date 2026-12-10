import { useRef, useState } from "react";
import { createRoot } from "react-dom/client";
import { FlowCanvas, type FlowCanvasHandle, type FlowViewport } from "@/modules/orchestration/FlowCanvas";
import { installScrollbarReveal } from "@/components/scrollbar";
import type { FlowDefinition } from "@/modules/orchestration/types";
import "@/theme/tokens.css";
import "@/theme/base.css";
import "@/modules/orchestration/orchestration.css";
import "@/modules/orchestration/cr143.css";

document.documentElement.dataset.theme = new URLSearchParams(location.search).get("theme") ?? "light";
installScrollbarReveal();
const observerDelay = Number(new URLSearchParams(location.search).get("observerDelay") ?? 0);
if (observerDelay > 0) {
  const NativeResizeObserver = window.ResizeObserver;
  window.ResizeObserver = class extends NativeResizeObserver {
    constructor(callback: ResizeObserverCallback) { super((entries, observer) => { window.setTimeout(() => callback(entries, observer), observerDelay); }); }
  };
}
function fromDesign(task: any): FlowDefinition {
  const kinds: Record<string, string> = { execution: "exec", decision: "branch", merge: "join" };
  return { schemaVersion: 1, origin: "manual", direction: "forward", nodes: task.nodes.map((node: any) => ({ id: node.id, type: kinds[node.kind] ?? node.kind, title: node.title, x: 0, y: 0, config: { cli: node.cli?.toLowerCase(), model: node.model, prompt: node.prompt, source: "review" } })), edges: task.edges.map((edge: any, index: number) => ({ id: `edge-${index}`, from: edge.from, to: edge.to, condition: edge.type === "return" ? "false" : null, kind: edge.type === "return" ? "return" : "normal" })) } as FlowDefinition;
}
function Harness() {
  const [definition, setDefinition] = useState<FlowDefinition>({ schemaVersion: 1, origin: "manual", nodes: [], edges: [] });
  const [width, setWidth] = useState<number | undefined>(undefined);
  const [visible, setVisible] = useState(true);
  const [selected, setSelected] = useState<string | null>(null);
  const canvas = useRef<FlowCanvasHandle>(null);
  (window as any).CR143Canvas = { load: (task: any) => setDefinition(fromDesign(task)), container: setWidth, visible: setVisible,
    zoom: (action: "in" | "out" | "fit") => canvas.current?.zoom(action), viewport: () => canvas.current?.getViewport(), restore: (value: FlowViewport) => canvas.current?.restoreViewport(value) };
  return <><header style={{ height: 54, padding: "14px 20px", borderBottom: "1px solid var(--line)" }}>NestCraft · FEAT031真实画布组件隔离验证</header>
    <div style={{ width: width ?? "100%", height: "calc(100dvh - 54px)", display: visible ? "flex" : "none" }}>
      <main className="orch-cr143" style={{ gridTemplateColumns: "minmax(0,1fr)", width: "100%" }}>
        <FlowCanvas ref={canvas} definition={definition} selected={selected} onSelect={setSelected} onChange={setDefinition} />
      </main>
    </div>
  </>;
}
createRoot(document.getElementById("root")!).render(<Harness />);
