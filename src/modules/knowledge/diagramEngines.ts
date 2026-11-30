import type { Diagram, FlowNode, MindData } from "./diagramModel";
import { sanitizeFlow, sanitizeMindRoot } from "./diagramModel";

export const palette = { blue: "#2b6cf6", teal: "#0f9f8f", violet: "#7856d6" } as const;
export type ElementSelection = { id: string; text: string; kind: "node" | "edge"; root?: boolean };
export interface DiagramEngine {
  destroy(): void;
  resize(): void;
  read(): Diagram;
  flush?(): void;
  setReadonly(value: boolean): void;
  undo(): void;
  redo(): void;
  add(type: FlowNode["type"]): void;
  remove(): void;
  setText(value: string): void;
  setLayout?(layout: MindData["layout"]): void;
  setColor?(color: MindData["color"]): void;
  connect?(targetId: string): void;
  zoom(action: "in" | "out" | "fit"): void;
  exportImage(format: "svg" | "png"): Promise<Blob>;
}

async function rasterize(svg: Blob): Promise<Blob> {
  const url = URL.createObjectURL(svg);
  try {
    const img = new Image(); img.src = url; await img.decode();
    const scale = Math.min(2, 4096 / Math.max(img.naturalWidth, img.naturalHeight));
    const canvas = document.createElement("canvas");
    canvas.width = Math.max(1, Math.ceil(img.naturalWidth * scale)); canvas.height = Math.max(1, Math.ceil(img.naturalHeight * scale));
    const ctx = canvas.getContext("2d"); if (!ctx) throw new Error("无法生成 PNG");
    ctx.drawImage(img, 0, 0, canvas.width, canvas.height);
    return await new Promise<Blob>((resolve, reject) => canvas.toBlob(blob => blob ? resolve(blob) : reject(new Error("无法生成 PNG")), "image/png"));
  } finally { URL.revokeObjectURL(url); }
}

export async function loadDiagramFactory(kind: Diagram["kind"]) {
  if (kind === "mind") {
    const [{ default: MindMap }, { default: Drag }] = await Promise.all([import("simple-mind-map"), import("simple-mind-map/src/plugins/Drag")]);
    MindMap.usePlugin(Drag);
    return (container: HTMLElement, doc: Diagram, readonly: boolean, update: () => void, selection: (value: ElementSelection | null) => void): DiagramEngine => {
      if (doc.kind !== "mind") throw new Error("绘图内核与文件类型不符");
      let { layout, color } = doc.data;
      const theme = () => {
        const dark = document.documentElement.dataset.theme === "dark";
        return { backgroundColor: "transparent", lineColor: dark ? "#7186a8" : "#a3b6d4", lineWidth: 2,
          root: { fillColor: palette[color], color: "#fff", borderColor: palette[color], fontSize: 16, borderRadius: 9 },
          second: { fillColor: dark ? "#242832" : "#fff", color: dark ? "#e8eaee" : "#1f2329", borderColor: dark ? "#58647a" : "#bdcbe2", borderWidth: 1, borderRadius: 8 },
          node: { fillColor: dark ? "#242832" : "#fff", color: dark ? "#e8eaee" : "#1f2329", borderColor: dark ? "#58647a" : "#bdcbe2", borderWidth: 1, borderRadius: 8 } };
      };
      const map = new MindMap({ el: container, data: doc.data.root, layout, themeConfig: theme(), readonly,
        fit: true, disabledClipboard: true, enableDblclickBackToRootNode: false, defaultInsertSecondLevelNodeText: "新分支", defaultInsertBelowSecondLevelNodeText: "新节点", maxHistoryCount: 50,
        beforeShortcutRun: () => !container.contains(document.activeElement) && !container.matches(":hover") });
      const active = () => map.renderer.activeNodeList[0] ?? map.renderer.root;
      let editing: { id: string; text: string } | null = null;
      const report = () => {
        const node = active();
        selection(node ? { id: String(node.getData("uid")), text: String(node.getData("text") ?? ""), kind: "node", root: node.isRoot } : null);
      };
      map.on("node_active", report); map.on("data_change", () => { report(); update(); });
      map.on("node_text_edit_change", ({ node, text }) => { editing = { id: String(node.getData("uid")), text }; update(); });
      map.on("hide_text_edit", () => { editing = null; update(); });
      map.on("node_tree_render_end", report);
      const themeObserver = new MutationObserver(() => map.setThemeConfig(theme()));
      themeObserver.observe(document.documentElement, { attributes: true, attributeFilter: ["data-theme"] });
      report();
      return {
        destroy: () => { themeObserver.disconnect(); map.destroy(); }, resize: () => map.resize(),
        read: () => {
          const root = sanitizeMindRoot(map.getData());
          if (editing) { const pending = [root]; while (pending.length) { const node = pending.pop()!; if (node.data.uid === editing.id) node.data.text = editing.text; pending.push(...node.children); } }
          return { version: 1, kind: "mind", data: { root: sanitizeMindRoot(root), layout, color } };
        },
        flush: () => map.renderer.textEdit.hideEditTextBox(),
        setReadonly: value => map.setMode(value ? "readonly" : "edit"), undo: () => map.execCommand("BACK"), redo: () => map.execCommand("FORWARD"),
        add: () => { const target = active(); if (target) map.execCommand("INSERT_CHILD_NODE", false, [target]); },
        remove: () => { const target = active(); if (target && !target.isRoot) map.execCommand("REMOVE_NODE", [target]); },
        setText: value => active()?.setText(value),
        setLayout: value => { layout = value; map.setLayout(value); map.view.fit(); update(); },
        setColor: value => { color = value; map.setThemeConfig(theme()); update(); },
        zoom: action => { if (action === "fit") map.view.fit(); else if (action === "in") map.view.enlarge(); else map.view.narrow(); },
        exportImage: async format => {
          map.renderer.textEdit.hideEditTextBox();
          const { svgHTML } = map.getSvgData({ paddingX: 24, paddingY: 24 });
          const svg = new Blob([svgHTML], { type: "image/svg+xml" });
          return format === "svg" ? svg : rasterize(svg);
        },
      };
    };
  }
  const [{ default: LogicFlow }, { Snapshot }] = await Promise.all([
    import("@logicflow/core"), import("@logicflow/extension/es/tools/snapshot"), import("@logicflow/core/dist/index.css"),
  ]);
  return (container: HTMLElement, doc: Diagram, readonly: boolean, update: () => void, selection: (value: ElementSelection | null) => void): DiagramEngine => {
    if (doc.kind !== "flow") throw new Error("绘图内核与文件类型不符");
    let selected: ElementSelection | null = null;
    const lf = new LogicFlow({ container, plugins: [Snapshot], edgeType: "polyline", isSilentMode: readonly, keyboard: { enabled: false }, grid: false });
    const applyTheme = () => {
      const dark = document.documentElement.dataset.theme === "dark";
      const base = { fill: dark ? "#242832" : "#fff", stroke: dark ? "#7186a8" : "#a3b6d4", strokeWidth: 1.5 };
      lf.setTheme({ rect: { ...base, radius: 8 }, ellipse: base, diamond: { ...base, fill: dark ? "#362e1c" : "#fff9e9" }, polyline: { stroke: dark ? "#93a6c7" : "#7588aa", strokeWidth: 2 }, nodeText: { color: dark ? "#e8eaee" : "#1f2329", fontSize: 13 }, edgeText: { color: dark ? "#e8eaee" : "#1f2329", fontSize: 12, textWidth: 120, background: { fill: base.fill } } });
    };
    applyTheme();
    const themeObserver = new MutationObserver(applyTheme);
    themeObserver.observe(document.documentElement, { attributes: true, attributeFilter: ["data-theme"] });
    const select = (kind: ElementSelection["kind"], data: { id: string; text?: string | { value: string } }) => {
      selected = { id: data.id, text: typeof data.text === "string" ? data.text : data.text?.value ?? "", kind }; selection(selected);
    };
    const clear = () => { selected = null; selection(null); };
    lf.on("node:click", ({ data }) => select("node", data));
    lf.on("edge:click", ({ data }) => select("edge", data));
    lf.on("blank:click", clear);
    lf.on("history:change,graph:updated,node:drop,edge:adjust,text:update", update);
    lf.render(doc.data); if (doc.data.nodes.length) lf.translateCenter();
    const inputUpdate = (event: Event) => { if (event.target instanceof Element && event.target.closest(".lf-text-input")) update(); };
    container.addEventListener("input", inputUpdate, true);
    const readFlow = () => {
      const data = sanitizeFlow(lf.getGraphRawData());
      const editing = lf.graphModel.textEditElement, input = container.querySelector<HTMLElement>(".lf-text-input");
      if (editing && input) {
        const element = [...data.nodes, ...data.edges].find(item => item.id === editing.id);
        if (element) { const value = input.innerText.replace(/(?:\r\n|\n)+$/, ""); element.text = typeof element.text === "object" ? { ...element.text, value } : value; }
      }
      return sanitizeFlow(data);
    };
    const flush = () => {
      const editing = lf.graphModel.textEditElement, input = container.querySelector<HTMLElement>(".lf-text-input");
      if (editing && input) { lf.updateText(editing.id, input.innerText.replace(/(?:\r\n|\n)+$/, "")); lf.graphModel.setElementStateById(editing.id, 1); }
    };
    let nextNode = 0;
    return {
      destroy: () => { container.removeEventListener("input", inputUpdate, true); themeObserver.disconnect(); lf.destroy(); }, resize: () => lf.resize(),
      read: () => ({ version: 1, kind: "flow", data: readFlow() }), flush,
      setReadonly: value => lf.updateEditConfig({ isSilentMode: value }),
      undo: () => { lf.undo(); clear(); }, redo: () => { lf.redo(); clear(); },
      add: type => {
        const offset = 90 + (nextNode++ % 6) * 30;
        const { x, y } = lf.getPointByClient(container.getBoundingClientRect().left + container.clientWidth / 2 + offset, container.getBoundingClientRect().top + container.clientHeight / 2 + offset).canvasOverlayPosition;
        const model = lf.addNode({ id: crypto.randomUUID(), type, x, y, text: type === "diamond" ? "判断条件" : type === "ellipse" ? "开始／结束" : "新步骤" });
        lf.selectElementById(model.id); select("node", model.getData());
      },
      remove: () => { if (selected?.kind === "node") lf.deleteNode(selected.id); else if (selected) lf.deleteEdge(selected.id); clear(); },
      setText: value => { if (selected) { lf.updateText(selected.id, value); selection(selected = { ...selected, text: value }); } },
      connect: targetId => {
        if (!selected || selected.kind !== "node" || selected.id === targetId) return;
        const edge = lf.addEdge({ type: "polyline", id: crypto.randomUUID(), sourceNodeId: selected.id, targetNodeId: targetId });
        lf.selectElementById(edge.id); select("edge", edge.getData());
      },
      zoom: action => { if (action === "fit") { if (lf.getGraphRawData().nodes.length) lf.fitView(40, 40); } else lf.zoom(action === "in"); },
      exportImage: async format => {
        flush();
        const snapshot = lf.extension.snapshot as unknown as InstanceType<typeof Snapshot>;
        snapshot.useGlobalRules = false;
        const result = await snapshot.getSnapshotBlob(undefined, "svg", { fileType: "svg", partial: false });
        if (!(result.data instanceof Blob) || result.data.size === 0) throw new Error("无法导出当前流程图");
        // Upstream SVG snapshots retain the viewport transform. Bound the exported
        // clone by actual graph geometry so panning/zooming cannot clip the file.
        const copy = new DOMParser().parseFromString(await result.data.text(), "image/svg+xml").documentElement;
        const graph = container.querySelector<SVGGraphicsElement>(".lf-canvas-overlay > g");
        if (!graph) throw new Error("流程图尚未完成绘制");
        const bounds = graph.getBBox(), width = Math.max(48, bounds.width + 48), height = Math.max(48, bounds.height + 48);
        const scale = Math.min(1, 4096 / Math.max(width, height));
        copy.querySelector("g")?.removeAttribute("transform");
        copy.querySelectorAll("*").forEach(node => {
          if (node.localName.toLowerCase() === "foreignobject") node.remove();
          else if (node.getAttribute("fill") === "currentColor") node.setAttribute("fill", node.getAttribute("color") ?? "#1f2329");
        });
        copy.setAttribute("viewBox", `${bounds.x - 24} ${bounds.y - 24} ${width} ${height}`);
        copy.setAttribute("width", String(Math.ceil(width * scale))); copy.setAttribute("height", String(Math.ceil(height * scale)));
        const svg = new Blob([new XMLSerializer().serializeToString(copy)], { type: "image/svg+xml" });
        return format === "svg" ? svg : rasterize(svg);
      },
    };
  };
}
