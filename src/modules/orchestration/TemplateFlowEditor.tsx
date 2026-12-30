import { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState } from "react";
import type { Project } from "@/api";
import { Modal } from "@/components/ui";
import * as api from "./api";
import { FlowCanvas, type FlowCanvasHandle } from "./FlowCanvas";
import { NodeConfigDrawer } from "./NodeConfigDrawer";
import { NodeTypeMenu } from "./NodeTypeMenu";
import { hasDependencyCycle, insertOnEdge, removeFromFlow } from "./flow-edit";
import { validateDeliverables, withTemplateDeliverableDefaults } from "./deliverables.ts";
import { newNode, refactorAssessmentExecutors } from "./templates";
import { isRefactorAssessmentFlow, isParallelBranch, type FlowDefinition, type InsertableKind, type OrchestrationExecutor, type OrchestrationTemplateDetail, type OrchestrationTemplateSummary, type TemplateScope, type ValidationIssue } from "./types";
import { useStableOverflowGutter } from "./useStableOverflowGutter";
import "./cr228.css";

export interface TemplateEditorState { dirty: boolean; busy: boolean; requestLeave: (onLeave?: () => void, onCancel?: () => void) => void }
interface TemplateDraft { name: string; description: string; scope: TemplateScope; definition: FlowDefinition }
interface RecoverableTemplateDraft { source: OrchestrationTemplateDetail; draft: TemplateDraft; selected: string | null; error: string; baseline: string; pending: Promise<OrchestrationTemplateDetail> | null }
const sessionDrafts = new Map<string, RecoverableTemplateDraft>();
interface Props {
  project: Project;
  template: OrchestrationTemplateSummary;
  mode: "edit" | "copy";
  executors: OrchestrationExecutor[];
  reviewClis: string[];
  onClose: () => void;
  onSaved: (detail: OrchestrationTemplateDetail) => void;
  onEditorStateChange?: (state: TemplateEditorState | null) => void;
}
const errorText = (cause: unknown) => typeof cause === "string" ? cause : cause instanceof Error ? cause.message : String(cause);

export function templateDefinitionIssues(definition: FlowDefinition): ValidationIssue[] {
  const issues: ValidationIssue[] = [];
  const add = (code: string, message: string, focus: string | null = null) => issues.push({ code, message, focus });
  const nodes = new Map(definition.nodes.map(node => [node.id, node]));
  if (definition.schemaVersion !== 1) add("SCHEMA", "流程版本格式不受支持。");
  const seenNodes = new Set<string>();
  for (const node of definition.nodes) {
    if (!node.id.trim() || seenNodes.has(node.id)) add("NODE_ID", "节点编号为空或重复。", node.id);
    seenNodes.add(node.id);
    if (!node.title.trim() || !Number.isFinite(node.x) || !Number.isFinite(node.y)) add("NODE_FIELD", "请填写有效的节点名称和坐标。", node.id);
  }
  const starts = definition.nodes.filter(node => node.type === "start");
  const ends = definition.nodes.filter(node => node.type === "end");
  if (starts.length !== 1) add("START", "需要且只能有一个开始节点。");
  if (!ends.length) add("END", "请保留至少一个结束节点。");
  const edgeIds = new Set<string>(), pairs = new Set<string>();
  for (const edge of definition.edges) {
    const pair = JSON.stringify([edge.from, edge.to]);
    if (!edge.id.trim() || edgeIds.has(edge.id) || pairs.has(pair)) add("EDGE_DUP", "连线编号或端点重复。", edge.id);
    edgeIds.add(edge.id); pairs.add(pair);
    if (!nodes.has(edge.from) || !nodes.has(edge.to) || edge.from === edge.to) add("EDGE_ENDPOINT", "连线端点不存在或连接自身，请修复断链。", edge.id);
    if (edge.kind !== "return" && nodes.get(edge.to)?.type === "start") add("START_EDGE", "开始节点不能有入边。", edge.id);
    if (edge.kind !== "return" && nodes.get(edge.from)?.type === "end") add("END_EDGE", "结束节点不能有出边。", edge.id);
  }
  if (hasDependencyCycle(definition)) add("CYCLE", "普通依赖不能形成循环，请修复连线。");
  const reachable = (seeds: string[], backwards: boolean) => {
    const found = new Set<string>(), pending = [...seeds];
    while (pending.length) {
      const id = pending.pop()!;
      if (found.has(id)) continue;
      found.add(id);
      for (const edge of definition.edges) if (edge.kind !== "return" && (backwards ? edge.to : edge.from) === id) pending.push(backwards ? edge.from : edge.to);
    }
    return found;
  };
  const fromStart = reachable(starts.map(node => node.id), false), toEnd = reachable(ends.map(node => node.id), true);
  for (const node of definition.nodes) if (!fromStart.has(node.id) || !toEnd.has(node.id)) add("UNREACHABLE", `「${node.title}」必须从开始可达并能到达结束。`, node.id);
  for (const edge of definition.edges.filter(item => item.kind === "return")) {
    const source = nodes.get(edge.from), target = nodes.get(edge.to);
    if (!source || !target) continue;
    if (source.type !== "branch" || isParallelBranch(source) || edge.condition !== "false") add("RETURN_SOURCE", "退回线必须来自判断节点的不通过出口。", edge.id);
    const ancestors = reachable([source.id], true);
    if (["start", "end", "human"].includes(target.type) || !ancestors.has(target.id)) add("RETURN_TARGET", "退回目标必须在当前判断的上游业务节点。", edge.id);
    const review = nodes.get(String(source.config.source ?? ""));
    if (review?.type !== "review" || !ancestors.has(review.id)) add("RETURN_REVIEW", "退回判断必须使用上游评审结论。", source.id);
    else if (!reachable([target.id], false).has(review.id)) add("RETURN_REVIEW_SCOPE", "退回目标必须能重新执行本次评审。", edge.id);
  }
  return [...issues, ...validateDeliverables(definition)];
}

export function TemplateFlowEditor({ project, template, mode, executors, reviewClis, onClose, onSaved, onEditorStateChange }: Props) {
  const root = useRef<HTMLElement>(null), canvas = useRef<FlowCanvasHandle>(null);
  const settings = useRef<HTMLDetailsElement>(null), nameInput = useRef<HTMLInputElement>(null);
  useStableOverflowGutter(root, ".orch228-flow-head, .orch228-flow-settings textarea, .orch-drawer-body, .modal-body");
  const [source, setSource] = useState<OrchestrationTemplateDetail | null>(null);
  const [draft, setDraft] = useState<TemplateDraft | null>(null);
  const [reading, setReading] = useState(true), [readError, setReadError] = useState("");
  const [busy, setBusy] = useState(false), busyRef = useRef(false);
  const [saveError, setSaveError] = useState(""), [issues, setIssues] = useState<ValidationIssue[]>([]);
  const [selected, setSelected] = useState<string | null>(null), [zoom, setZoom] = useState(100);
  const [addMenu, setAddMenu] = useState<{ nodeId: string; edgeId: string; x: number; y: number } | null>(null);
  const [leaveOpen, setLeaveOpen] = useState(false), [recovered, setRecovered] = useState(false);
  const cleared = useRef(false);
  const keepEditing = useRef<HTMLButtonElement>(null);
  useEffect(() => {
    if (!leaveOpen) return;
    const frame = requestAnimationFrame(() => keepEditing.current?.focus({ preventScroll: true }));
    return () => cancelAnimationFrame(frame);
  }, [leaveOpen]);
  const baseline = useRef(""), request = useRef(0);
  const context = JSON.stringify([project.id, template.id, mode]);
  const contextRef = useRef(context); contextRef.current = context;
  const callbacks = useRef({ onClose, onSaved, onEditorStateChange }); callbacks.current = { onClose, onSaved, onEditorStateChange };
  const dirty = useMemo(() => !!draft && (mode === "copy" || JSON.stringify(draft) !== baseline.current), [draft, mode]);
  const dirtyRef = useRef(dirty); dirtyRef.current = dirty;
  const pendingLeave = useRef<{ onLeave?: () => void; onCancel?: () => void } | null>(null);
  const requestLeave = useCallback((onLeave?: () => void, onCancel?: () => void) => {
    if (busyRef.current) return;
    if (dirtyRef.current) { pendingLeave.current = { onLeave, onCancel }; setLeaveOpen(true); }
    else { callbacks.current.onClose(); onLeave?.(); }
  }, []);
  const cancelLeave = useCallback(() => {
    const pending = pendingLeave.current;
    pendingLeave.current = null;
    setLeaveOpen(false);
    pending?.onCancel?.();
  }, []);
  const discardAndLeave = useCallback(() => {
    if (busyRef.current) return;
    const pending = pendingLeave.current;
    pendingLeave.current = null;
    cleared.current = true;
    sessionDrafts.delete(contextRef.current);
    callbacks.current.onClose();
    pending?.onLeave?.();
  }, []);
  useLayoutEffect(() => {
    if (cleared.current || !source || !draft) return;
    if (!dirty && !busyRef.current) { sessionDrafts.delete(context); return; }
    const existing = sessionDrafts.get(context);
    sessionDrafts.set(context, { source, draft, selected, error: saveError, baseline: baseline.current, pending: existing?.pending ?? null });
  }, [context, source, draft, dirty, selected, saveError]);
  useLayoutEffect(() => { callbacks.current.onEditorStateChange?.({ dirty, busy, requestLeave }); }, [dirty, busy, requestLeave]);
  useEffect(() => () => { request.current++; callbacks.current.onEditorStateChange?.(null); }, []);
  useEffect(() => {
    const guard = (event: BeforeUnloadEvent) => { if (dirtyRef.current || busyRef.current) { event.preventDefault(); event.returnValue = ""; } };
    window.addEventListener("beforeunload", guard);
    return () => window.removeEventListener("beforeunload", guard);
  }, []);

  const load = useCallback(async () => {
    const token = ++request.current;
    setReading(true); setReadError("");
    const cached = sessionDrafts.get(context);
    try {
      const detail = await api.templateGet(project.id, template.id);
      if (request.current !== token || contextRef.current !== context) return;
      if (detail.id !== template.id || (detail.scope !== "global" && (detail.scope !== "project" || detail.projectId !== project.id))) throw new Error("模板不存在或不属于当前项目，请重新读取。");
      if (!detail.definition || !Array.isArray(detail.definition.nodes) || !Array.isArray(detail.definition.edges)) throw new Error("模板流程定义损坏，请重新读取；不会用空白流程替代。");
      if (cached) {
        baseline.current = cached.baseline;
        setSource(cached.source); setDraft(cached.draft); setSelected(cached.selected); setSaveError(cached.error); setRecovered(true);
        if (cached.pending) {
          busyRef.current = true; setBusy(true);
          try {
            const saved = await cached.pending;
            if (request.current !== token || contextRef.current !== context) return;
            cleared.current = true; dirtyRef.current = false;
            callbacks.current.onSaved(saved); callbacks.current.onClose();
          } catch (cause) {
            if (request.current === token && contextRef.current === context) setSaveError(errorText(cause));
          } finally { if (request.current === token && contextRef.current === context) { busyRef.current = false; setBusy(false); } }
        }
      } else {
        const next: TemplateDraft = { name: mode === "copy" ? `${detail.name} · 副本` : detail.name, description: detail.description, scope: mode === "copy" ? "project" : detail.scope, definition: withTemplateDeliverableDefaults(JSON.parse(JSON.stringify(detail.definition)) as FlowDefinition) };
        baseline.current = JSON.stringify(next);
        setSource(detail); setDraft(next);
      }
    } catch (cause) {
      if (request.current === token && contextRef.current === context) setReadError(errorText(cause));
    } finally { if (request.current === token && contextRef.current === context) setReading(false); }
  }, [project.id, template.id, mode, context]);
  useEffect(() => { void load(); return () => { request.current++; }; }, [load]);

  const edit = (change: Partial<TemplateDraft>) => {
    if (busyRef.current) return;
    setDraft(current => current ? { ...current, ...change } : current);
    setSaveError(""); setIssues([]);
  };
  const createNode = (kind: InsertableKind) => {
    const readOnlyAnalysis = isRefactorAssessmentFlow(draft?.definition);
    const node = newNode(kind, draft?.definition.nodes.length ?? 0, [], [], reviewClis, readOnlyAnalysis ? refactorAssessmentExecutors(executors) : executors);
    if (!readOnlyAnalysis || !["exec", "review"].includes(kind)) return node;
    return { ...node, config: { ...node.config, permission: "plan", sourceScope: "project-source", readOnlyAnalysis: true, outputDraft: false, retries: 0,
      ...(kind === "review" && Array.isArray(node.config.members) ? { members: (node.config.members as Record<string, unknown>[]).map(member => ({ ...member, permission: "plan" })) } : {}),
    } };
  };
  const insert = (kind: InsertableKind) => {
    if (!draft || !addMenu || busyRef.current) return;
    try { const result = insertOnEdge(draft.definition, addMenu.edgeId, kind, createNode); edit({ definition: result.definition }); setAddMenu(null); setSelected(result.nodeId); }
    catch (cause) { setSaveError(errorText(cause)); }
  };
  const removeNode = (id: string) => {
    if (!draft || busyRef.current) return;
    try { edit({ definition: removeFromFlow(draft.definition, id) }); setSelected(null); }
    catch (cause) { setSaveError(errorText(cause)); }
  };
  const focusIssue = (issue: ValidationIssue) => { if (issue.focus) { setSelected(issue.focus); canvas.current?.focus(issue.focus); } };
  const save = async () => {
    if (!draft || !source || busyRef.current || sessionDrafts.get(context)?.pending) return;
    if (!draft.name.trim() || draft.name.trim().length > 100) {
      setSaveError("请填写 1～100 字的模板名称。");
      if (settings.current) settings.current.open = true;
      nameInput.current?.focus();
      return;
    }
    const problems = templateDefinitionIssues(draft.definition);
    setIssues(problems);
    if (problems.length) { setSaveError("请修复流程中的问题后再保存，当前草稿已保留。"); focusIssue(problems[0]); return; }
    busyRef.current = true; setBusy(true); setSaveError("");
    const token = request.current, sentContext = context;
    const entry: RecoverableTemplateDraft = { source, draft, selected, error: "", baseline: baseline.current, pending: null };
    const operation = api.templateSave({ projectId: project.id, scope: mode === "edit" ? source.scope : draft.scope, ...(mode === "edit" ? { id: source.id } : {}), name: draft.name.trim(), description: draft.description.trim(), definition: draft.definition }).then(saved => {
      sessionDrafts.delete(sentContext);
      return saved;
    }, cause => {
      const current = sessionDrafts.get(sentContext);
      if (current) { current.pending = null; current.error = errorText(cause); }
      throw cause;
    });
    entry.pending = operation;
    sessionDrafts.set(sentContext, entry);
    try {
      const saved = await operation;
      if (request.current !== token || contextRef.current !== sentContext) return;
      cleared.current = true; dirtyRef.current = false;
      callbacks.current.onSaved(saved);
      callbacks.current.onClose();
    } catch (cause) {
      if (request.current !== token || contextRef.current !== sentContext) return;
      const message = errorText(cause);
      let parsed: unknown;
      try { parsed = JSON.parse(message); } catch {}
      if (Array.isArray(parsed) && parsed.every(issue => issue && typeof issue.message === "string" && typeof issue.code === "string")) {
        const problems = parsed as ValidationIssue[]; setIssues(problems); setSaveError(problems.map(issue => issue.message).join("；"));
      } else setSaveError(message);
    } finally {
      if (request.current === token && contextRef.current === sentContext) { busyRef.current = false; setBusy(false); }
    }
  };

  if (!draft) {
    const denied = /无权|权限|未授权|permission denied|forbidden|unauthorized/i.test(readError);
    return <section ref={root} className="orch213-templates orch228-flow-read" aria-label="模板流程">
      <header className="orch213-templates-head"><h1>模板流程</h1></header>
      <div className="orch228-flow-note" role={readError ? "alert" : "status"}>{reading ? "正在读取模板流程…" : <><p>{denied ? "无权管理此模板，不能保存或转存到其它范围。" : "模板流程读取失败，未创建空白草稿。"}</p><p>{readError}</p></>}</div>
      <div className="orch228-read-actions"><button type="button" className="orch-btn" onClick={() => requestLeave()}>返回模板管理</button>{readError && !denied && <button type="button" className="orch-btn" onClick={() => void load()}>重试</button>}</div>
    </section>;
  }

  return <section ref={root} className="orch228-template-flow" aria-label={mode === "copy" ? "复制模板流程" : "编辑模板流程"} data-template-mode={mode}>
    <header className="orch228-flow-head">
      <div className="orch228-flow-top">
        <button type="button" className="orch-btn" disabled={busy} onClick={() => requestLeave()}>← 返回模板管理</button>
        <span className={`orch213-scope-tag ${draft?.scope ?? template.scope}`}>{(draft?.scope ?? template.scope) === "global" ? "全局" : "项目"}</span>
        {dirty && <span className="orch228-unsaved">未保存</span>}<span className="orch-spacer" />
        <button type="button" className="orch-btn" disabled={busy} onClick={() => requestLeave()}>取消</button>
        <button type="button" className="orch-btn primary" disabled={busy || !draft || !!readError} onClick={() => void save()}>{busy ? "保存中…" : mode === "copy" ? "保存副本" : "保存模板"}</button>
      </div>
      <h1>{mode === "copy" ? "复制模板 · 调整流程" : "编辑模板流程"}</h1>
      <p className="orch228-flow-name">{draft?.name ?? template.name}</p>
      {recovered && <p className="orch228-flow-note" role="status">已恢复当前应用会话中的未保存草稿，请核对后显式保存。{busy && " 原保存请求仍在处理中，结果尚未确认；不能重复提交副本。"}</p>}
      <p className="orch228-flow-note">{mode === "copy" ? "副本尚未保存，原模板保持不变。" : "仅编辑独立工作副本，点击保存后才更新模板。"} 不创建任务、不运行流程、不启用定时。{(draft?.scope ?? template.scope) === "global" && <span> 此模板由所有项目共享；保存影响后续选择，不回写已创建任务与历史运行。</span>}</p>
      {draft && <details ref={settings} className="orch228-flow-settings">
        <summary>模板设置 · 名称、说明与范围</summary>
        <div className="orch228-flow-settings-body">
          <div className="orch-field"><label htmlFor="orch228-template-name">模板名称</label><input ref={nameInput} id="orch228-template-name" maxLength={100} disabled={busy} value={draft.name} onChange={event => edit({ name: event.target.value })} /></div>
          <div className="orch-field"><label htmlFor="orch228-template-description">模板说明</label><textarea id="orch228-template-description" maxLength={2000} disabled={busy} value={draft.description} onChange={event => edit({ description: event.target.value })} /></div>
          <div className="orch-field"><label htmlFor="orch228-template-scope">模板范围</label>{mode === "edit" ? <input id="orch228-template-scope" readOnly value={draft.scope === "global" ? "全局模板" : "项目模板"} /> : <select id="orch228-template-scope" disabled={busy} value={draft.scope} onChange={event => edit({ scope: event.target.value as TemplateScope })}><option value="project">项目模板</option><option value="global">全局模板</option></select>}<small>{mode === "edit" ? "编辑时范围锁定；如需更改范围，请复制模板。" : `复制默认当前项目「${project.name}」；可另存为全局模板。`}全局模板保存后影响所有项目的后续选择。</small></div>
        </div>
      </details>}
      <div className={`orch228-flow-status${saveError ? " error" : ""}`} role={saveError ? "alert" : "status"}>{saveError ? <><span>{saveError}</span><button type="button" className="orch-btn" disabled={busy} onClick={() => void save()}>重试</button></> : busy ? "保存中，请稍候；当前草稿将保留至保存完成。" : dirty ? "流程有未保存修改" : draft ? "可直接点击节点和连线调整流程" : ""}</div>
      {!!issues.length && <div className="orch-validation" aria-label="模板校验问题">{issues.map((issue, index) => <button type="button" key={`${issue.code}:${index}`} onClick={() => focusIssue(issue)}>{issue.message}</button>)}</div>}
    </header>
    <section className="orch143-canvas-shell">
      <div className="orch143-canvas-top"><small>点击节点配置 · 点击连线 ＋ 添加</small><div className="orch143-tools"><button type="button" onClick={() => canvas.current?.zoom("out")} aria-label="缩小画布">−</button><span>{zoom}%</span><button type="button" onClick={() => canvas.current?.zoom("in")} aria-label="放大画布">＋</button><button type="button" onClick={() => canvas.current?.zoom("fit")}>适应</button></div></div>
      <FlowCanvas ref={canvas} definition={draft.definition} selected={selected} onSelect={setSelected} onChange={definition => edit({ definition })} readonly={busy} issues={issues} onScaleChange={setZoom} onInsertAfter={(nodeId, edgeId, anchor) => { if (!busyRef.current) setAddMenu({ nodeId, edgeId, x: anchor.right, y: anchor.top }); }} />
      <footer className="orch143-canvas-bottom"><span>仅修改模板草稿，显式保存后生效</span><span>{draft.definition.nodes.length} 个节点</span></footer>
    </section>
    {draft && selected && <NodeConfigDrawer key={selected} projectId={project.id} scope={project.kind} definition={draft.definition} node={draft.definition.nodes.find(node => node.id === selected) ?? null} edge={draft.definition.edges.find(edge => edge.id === selected) ?? null} disabled={busy} executors={executors} reviewClis={reviewClis} createNode={createNode} templateMode onSelectNode={setSelected} onChange={definition => edit({ definition })} onClose={() => setSelected(null)} onDelete={removeNode} />}
    {draft && addMenu && <NodeTypeMenu anchor={addMenu} title={draft.definition.nodes.find(node => node.id === addMenu.nodeId)?.title ?? "节点"} disabled={{}} onChoose={insert} onClose={() => setAddMenu(null)} />}
    {leaveOpen && <Modal title="放弃未保存的模板修改？" width={480} onClose={cancelLeave} footer={<><button type="button" className="orch-btn" ref={keepEditing} autoFocus onClick={cancelLeave}>继续编辑</button><button type="button" className="orch-btn danger" disabled={busy} onClick={discardAndLeave}>放弃修改</button></>}>
      <div className="orch143-create orch228-leave-confirm"><p>当前模板工作副本尚未保存。放弃后原模板保持不变，复制草稿不会生成副本。</p></div>
    </Modal>}
  </section>;
}
