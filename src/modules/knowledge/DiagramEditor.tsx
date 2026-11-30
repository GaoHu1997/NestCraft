import { useEffect, useLayoutEffect, useMemo, useRef, useState } from "react";
import { Modal } from "@/components/ui";
import { diagramLabel, parseDiagram, type Diagram, type DiagramKind, type FlowNode } from "./diagramModel";
import { loadDiagramFactory, palette, type DiagramEngine, type ElementSelection } from "./diagramEngines";
import "./knowledge-diagram.css";

type ExportFormat = "png" | "svg";
const errorMessage = (error: unknown) => error instanceof Error ? error.message : String(error);
export function DiagramEditor({ kind, name, source, baseline, readOnly, onDraft, onSave, onDiscard }: {
  kind: DiagramKind; name: string; source: string; baseline: string; readOnly: boolean;
  onDraft: (source: string | null) => void; onSave: (source: string) => Promise<void>; onDiscard: () => void;
}) {
  const [loaded] = useState(() => {
    try { return { value: parseDiagram(source, kind), base: JSON.stringify(parseDiagram(baseline, kind)), error: "" }; }
    catch (error) { return { value: null, base: "", error: `无法打开图文件：${errorMessage(error)}。原件仍可导出。` }; }
  });
  const base = useRef(loaded.base);
  const host = useRef<HTMLDivElement>(null), engine = useRef<DiagramEngine | null>(null);
  const [current, setCurrent] = useState<Diagram | null>(loaded.value);
  const [selection, setSelection] = useState<ElementSelection | null>(null);
  const [text, setText] = useState("");
  const [nodeType, setNodeType] = useState<FlowNode["type"]>("rect");
  const [target, setTarget] = useState("");
  const [status, setStatus] = useState(loaded.error);
  const [error, setError] = useState(!!loaded.error);
  const [ready, setReady] = useState(false);
  const [busy, setBusy] = useState(false);
  const [exportOpen, setExportOpen] = useState(false);
  const [exporting, setExporting] = useState(false);
  const [properties, setProperties] = useState(true);
  const props = useRef({ readOnly, onDraft }); props.current = { readOnly, onDraft };
  const alive = useRef(false);
  const update = () => {
    if (!engine.current || !alive.current) return;
    try {
      const diagram = engine.current.read(), next = JSON.stringify(diagram);
      setCurrent(diagram);
      if (props.current.readOnly) return;
      const changed = next !== base.current;
      props.current.onDraft(changed ? next : null);
    } catch (error) { setStatus(errorMessage(error)); setError(true); }
  };
  const updateRef = useRef(update); updateRef.current = update;
  useEffect(() => {
    const container = host.current;
    if (!container || !loaded.value) return;
    alive.current = true;
    let canceled = false, observer: ResizeObserver | undefined;
    loadDiagramFactory(kind).then(factory => {
      if (canceled) return;
      engine.current = factory(container, loaded.value!, props.current.readOnly, () => updateRef.current(), setSelection);
      // Engines normalize labels/geometry on render. A clean open establishes that
      // normalized representation as baseline instead of reporting an initial edit.
      if (JSON.stringify(loaded.value) === loaded.base) base.current = JSON.stringify(engine.current.read());
      observer = new ResizeObserver(() => { if (container.clientWidth && container.clientHeight) engine.current?.resize(); });
      observer.observe(container);
      setReady(true); updateRef.current();
    }).catch(error => { if (!canceled) { setStatus(errorMessage(error)); setError(true); } });
    return () => { canceled = true; alive.current = false; observer?.disconnect(); engine.current?.destroy(); engine.current = null; };
  }, [kind, loaded]);
  useLayoutEffect(() => {
    if (readOnly) engine.current?.flush?.();
    engine.current?.setReadonly(readOnly || busy);
  }, [readOnly, busy, ready]);
  useEffect(() => { setText(selection?.text ?? ""); setTarget(""); }, [selection?.id, selection?.text]);
  const dirty = !!current && JSON.stringify(current) !== base.current;
  const report = (message: string, failed = false) => { setStatus(message); setError(failed); };
  const edit = (run: (api: DiagramEngine) => void) => {
    if (!engine.current || readOnly || busy) return;
    try { run(engine.current); update(); } catch (error) { report(errorMessage(error), true); }
  };
  const save = async () => {
    const api = engine.current;
    if (!api || busy || readOnly) return;
    setBusy(true); report("");
    try {
      api.flush?.();
      const updated = api.read(), submitted = JSON.stringify(updated);
      parseDiagram(submitted, kind);
      await onSave(submitted);
      base.current = submitted;
      if (alive.current) { setCurrent(updated); report("已保存到知识库"); }
    } catch (error) { if (alive.current) report(errorMessage(error), true); }
    finally { if (alive.current) setBusy(false); }
  };
  const exportImage = async (format: ExportFormat) => {
    if (!engine.current || exporting) return;
    setExporting(true);
    try {
      const blob = await engine.current.exportImage(format);
      const url = URL.createObjectURL(blob), anchor = document.createElement("a");
      anchor.href = url; anchor.download = name.replace(/\.(mind|flow)\.json$/i, "") + `.${format}`;
      anchor.click(); window.setTimeout(() => URL.revokeObjectURL(url), 10_000);
      setExportOpen(false); report(`${format.toUpperCase()} 导出已生成`);
    } catch (error) { setExportOpen(false); report(`导出失败：${errorMessage(error)}`, true); }
    finally { setExporting(false); }
  };
  const nodes = current?.kind === "flow" ? current.data.nodes : [];
  const count = useMemo(() => {
    if (!current) return 0;
    if (current.kind === "flow") return current.data.nodes.length;
    const queue = [current.data.root]; let size = 0;
    while (queue.length) { size++; queue.push(...queue.pop()!.children); }
    return size;
  }, [current]);
  const locked = !ready || readOnly || busy;
  return <section className="kd-editor" aria-label={`${diagramLabel(kind)}编辑器`} onKeyDown={event => {
    if (event.nativeEvent.isComposing || !(event.ctrlKey || event.metaKey) || event.key.toLowerCase() !== "s") return;
    event.preventDefault(); event.stopPropagation(); void save();
  }}>
    <header className="kd-head">
      <div className="kd-toolbar" aria-label="绘图工具栏">
        {!readOnly && <><button className="btn sm" type="button" aria-label="撤销" title="撤销" disabled={locked} onClick={() => edit(api => api.undo())}>↶</button>
        <button className="btn sm" type="button" aria-label="重做" title="重做" disabled={locked} onClick={() => edit(api => api.redo())}>↷</button>
        <button className="btn sm" type="button" disabled={locked} onClick={() => edit(api => api.add(nodeType))}>＋ 添加节点</button>
        <button className="btn sm" type="button" aria-pressed={properties} onClick={() => setProperties(value => !value)}>属性</button>
        <button className="btn sm primary" type="button" disabled={locked || !dirty} onClick={() => void save()}>{busy ? "保存中…" : "保存"}</button></>}
        <button className="btn sm" type="button" disabled={!ready || exporting} onClick={() => setExportOpen(true)}>导出 ▾</button>
      </div>
    </header>
    {!readOnly && <div className="kd-status" role="status"><i className={dirty ? "dirty" : ""} />{dirty ? "有未保存的修改" : "与原件一致"}{dirty && !busy && <button className="backlink" type="button" onClick={() => {
      if (!window.confirm("放弃当前图的未保存修改，并重新读取原件？")) return;
      onDiscard();
    }}>放弃修改并重载</button>}</div>}
    {status && <div className={`kd-feedback${error ? " error" : ""}`} role={error ? "alert" : "status"}>{status}</div>}
    {loaded.value && <><div className="kd-stage" data-properties={properties && !readOnly}>
      <div className="kd-canvas-wrap"><div className="kd-canvas" ref={host} aria-label="绘图画布" />
        {!ready && !error && <span className="kd-gesture">正在载入绘图编辑器…</span>}
        {ready && count === 0 && <span className="kd-gesture">{readOnly ? "画布为空" : "画布为空 · 添加节点开始"}</span>}
        {ready && count > 0 && <span className="kd-gesture">{readOnly ? "滚轮缩放 · 拖动画布" : kind === "mind" ? "选择节点 · 双击编辑 · 滚轮缩放" : "双击编辑 · 拖动端点连接节点"}</span>}</div>
      {properties && !readOnly && <aside className="kd-properties" aria-label="绘图属性">
        <header><b>检查器</b><button className="icon-btn" type="button" aria-label="关闭属性面板" onClick={() => setProperties(false)}>×</button></header>
        {current?.kind === "mind" ? <>
          <label>布局<select className="input" value={current.data.layout} disabled={locked} onChange={event => { const value = event.currentTarget.value as typeof current.data.layout; edit(api => api.setLayout?.(value)); }}><option value="mindMap">思维导图</option><option value="logicalStructure">逻辑结构</option></select></label>
          <div className="kd-palette" aria-label="脑图颜色">{(Object.keys(palette) as (keyof typeof palette)[]).map((color, i) => <button key={color} type="button" disabled={locked} title={["蓝色", "青绿", "紫色"][i]} aria-label={["蓝色", "青绿", "紫色"][i]} aria-pressed={current.data.color === color} style={{ background: palette[color] }} onClick={() => edit(api => api.setColor?.(color))} />)}</div>
        </> : <label>新节点形状<select className="input" disabled={locked} value={nodeType} onChange={event => setNodeType(event.currentTarget.value as FlowNode["type"])}><option value="rect">流程步骤</option><option value="diamond">判断</option><option value="ellipse">开始／结束</option></select></label>}
        {selection ? <>
          <form onSubmit={event => { event.preventDefault(); edit(api => api.setText(text)); }}><label>{selection.kind === "edge" ? "连线文字" : "节点文字"}<input className="input" value={text} maxLength={320} disabled={locked} onChange={event => setText(event.target.value)} /></label><button className="btn sm" type="submit" disabled={locked || text === selection.text}>应用文字</button></form>
          {kind === "flow" && selection.kind === "node" && <label>连接至<select className="input" value={target} disabled={locked} onChange={event => setTarget(event.currentTarget.value)}><option value="">请选择目标节点</option>{nodes.filter(n => n.id !== selection.id).map((n, i) => <option key={n.id} value={n.id}>{typeof n.text === "string" ? n.text : n.text?.value || `节点 ${i + 1}`}</option>)}</select><button type="button" className="btn sm" disabled={locked || !target} onClick={() => edit(api => api.connect?.(target))}>添加连线</button></label>}
          <button type="button" className="btn sm danger" disabled={locked || selection.root} onClick={() => edit(api => api.remove())}>{selection.kind === "edge" ? "删除当前连线" : "删除当前节点"}</button>
        </> : <p className="caption">选择节点或连线后可编辑属性。</p>}
      </aside>}
    </div><footer className="kd-foot"><span>{count} 个节点{kind === "flow" && current?.kind === "flow" ? ` · ${current.data.edges.length} 条连线` : ""}</span><div>{(["out", "fit", "in"] as const).map((action, i) => <button className="btn sm" key={action} type="button" disabled={!ready} aria-label={["缩小", "适合窗口", "放大"][i]} onClick={() => engine.current?.zoom(action)}>{["−", "适合窗口", "＋"][i]}</button>)}</div></footer></>}
    {exportOpen && <Modal title="导出当前图" onClose={() => { if (!exporting) setExportOpen(false); }} width={440}><div className="kd-choices"><p className="caption">导出图片副本，图文件保留。</p><button className="btn" type="button" disabled={exporting} onClick={() => void exportImage("svg")}>SVG 矢量图</button><button className="btn" type="button" disabled={exporting} onClick={() => void exportImage("png")}>PNG 图片</button>{exporting && <p role="status">正在生成图片…</p>}</div></Modal>}
  </section>;
}
