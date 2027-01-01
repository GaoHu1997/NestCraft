import { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState } from "react";
import type { Project } from "@/api";
import { Modal } from "@/components/ui";
import * as api from "./api";
import { FlowDesigner, type FlowDesignerHandle } from "./designer/FlowDesigner";
import { validationIssues, validateDesign } from "./designer/model";
import { useScrolling } from "./designer/useScrolling";
import { NodeConfigDrawer } from "./NodeConfigDrawer";
import { removeFromFlow } from "./flow-edit";
import { validateDeliverables, withTemplateDeliverableDefaults } from "./deliverables.ts";
import { newNode, refactorAssessmentExecutors } from "./templates";
import {
  adaptBuiltinTemplate,
  builtinKeyForTemplateId,
  inspectBuiltinTemplate,
  type BuiltinAdaptation,
  type BuiltinKey,
} from "./template-adaptation";
import {
  isRefactorAssessmentFlow,
  type FlowDefinition,
  type InsertableKind,
  type OrchestrationExecutor,
  type OrchestrationTemplateDetail,
  type OrchestrationTemplateSummary,
  type TemplateScope,
  type ValidationIssue,
} from "./types";
import { useStableOverflowGutter } from "./useStableOverflowGutter";
import "./cr228.css";

export interface TemplateEditorState {
  dirty: boolean;
  busy: boolean;
  requestLeave: (onLeave?: () => void, onCancel?: () => void) => void;
}

interface TemplateDraft {
  name: string;
  description: string;
  scope: TemplateScope;
  definition: FlowDefinition;
}

interface RecoverableTemplateDraft {
  source: OrchestrationTemplateDetail;
  draft: TemplateDraft;
  selected: string | null;
  error: string;
  baseline: string;
  pending: Promise<OrchestrationTemplateDetail> | null;
}

interface Props {
  project: Project;
  template: OrchestrationTemplateSummary;
  templates?: OrchestrationTemplateSummary[];
  mode: "edit" | "copy";
  executors: OrchestrationExecutor[];
  reviewClis: string[];
  onClose: () => void;
  onSaved: (detail: OrchestrationTemplateDetail) => void;
  onSwitchTemplate?: (template: OrchestrationTemplateSummary) => void;
  onEditorStateChange?: (state: TemplateEditorState | null) => void;
}

const sessionDrafts = new Map<string, RecoverableTemplateDraft>();
const historyLimit = 60;
const builtinMeta: Record<BuiltinKey, { short: string; purpose: string; mark: string }> = {
  forward: { short: "正向开发", purpose: "需求 → 实现 → 验证 → 评审", mark: "正" },
  reverse: { short: "逆向整理", purpose: "源码 → 需求 → 设计资料", mark: "逆" },
  "refactor-assessment": { short: "重构前重大问题分析", purpose: "取证 → 报告 → 非阻断评分", mark: "析" },
};

const errorText = (cause: unknown) => typeof cause === "string"
  ? cause
  : cause instanceof Error ? cause.message : String(cause);
const cloneDefinition = (definition: FlowDefinition) => JSON.parse(JSON.stringify(definition)) as FlowDefinition;

export function templateDefinitionIssues(definition: FlowDefinition): ValidationIssue[] {
  return [
    ...validationIssues(validateDesign(definition)),
    ...validateDeliverables(definition),
  ];
}

function nodeSummary(definition: FlowDefinition | null): string[] {
  if (!definition) return [];
  return definition.nodes.map(node => {
    const gateway = node.type === "branch"
      ? node.config.mode === "parallel" ? "并行网关" : "条件网关"
      : node.type === "join" ? "汇聚网关" : "";
    return gateway ? `${node.title}（${gateway}）` : node.title;
  });
}

export function TemplateFlowEditor({
  project,
  template,
  templates = [],
  mode,
  executors,
  reviewClis,
  onClose,
  onSaved,
  onSwitchTemplate,
  onEditorStateChange,
}: Props) {
  const root = useRef<HTMLElement>(null);
  const canvas = useRef<FlowDesignerHandle>(null);
  const settings = useRef<HTMLDetailsElement>(null);
  const nameInput = useRef<HTMLInputElement>(null);
  useScrolling(root);
  useStableOverflowGutter(
    root,
    ".orch228-flow-head, .orch228-template-tabs, .orch228-adapt-scroll, .orch-drawer-body, .modal-body",
  );

  const [source, setSource] = useState<OrchestrationTemplateDetail | null>(null);
  const [draft, setDraft] = useState<TemplateDraft | null>(null);
  const draftRef = useRef<TemplateDraft | null>(null);
  draftRef.current = draft;
  const [reading, setReading] = useState(true);
  const [readError, setReadError] = useState("");
  const [busy, setBusy] = useState(false);
  const busyRef = useRef(false);
  const [saveError, setSaveError] = useState("");
  const [issues, setIssues] = useState<ValidationIssue[]>([]);
  const [selected, setSelected] = useState<string | null>(null);
  const [advancedId, setAdvancedId] = useState<string | null>(null);
  const [history, setHistory] = useState<FlowDefinition[]>([]);
  const historyRef = useRef<FlowDefinition[]>([]);
  const [future, setFuture] = useState<FlowDefinition[]>([]);
  const futureRef = useRef<FlowDefinition[]>([]);
  const [adaptation, setAdaptation] = useState<BuiltinAdaptation | null>(null);
  const [leaveOpen, setLeaveOpen] = useState(false);
  const [recovered, setRecovered] = useState(false);
  const cleared = useRef(false);
  const keepEditing = useRef<HTMLButtonElement>(null);
  const baseline = useRef("");
  const request = useRef(0);
  const context = JSON.stringify([project.id, template.id, mode]);
  const contextRef = useRef(context);
  contextRef.current = context;
  const callbacks = useRef({ onClose, onSaved, onEditorStateChange });
  callbacks.current = { onClose, onSaved, onEditorStateChange };

  const dirty = useMemo(
    () => !!draft && (mode === "copy" || JSON.stringify(draft) !== baseline.current),
    [draft, mode],
  );
  const dirtyRef = useRef(dirty);
  dirtyRef.current = dirty;
  const inspection = useMemo(
    () => source && draft ? inspectBuiltinTemplate({ ...source, definition: draft.definition }) : null,
    [source, draft],
  );
  const builtinTemplates = useMemo(() => {
    const known = templates.filter(item => builtinKeyForTemplateId(item.id));
    if (!known.some(item => item.id === template.id) && builtinKeyForTemplateId(template.id)) known.push(template);
    const order: Record<BuiltinKey, number> = { forward: 0, reverse: 1, "refactor-assessment": 2 };
    return known.sort((left, right) => {
      const leftKey = builtinKeyForTemplateId(left.id)!;
      const rightKey = builtinKeyForTemplateId(right.id)!;
      return order[leftKey] - order[rightKey];
    });
  }, [template, templates]);

  const pendingLeave = useRef<{ onLeave?: () => void; onCancel?: () => void } | null>(null);
  const requestLeave = useCallback((onLeave?: () => void, onCancel?: () => void) => {
    if (busyRef.current) return;
    if (dirtyRef.current) {
      pendingLeave.current = { onLeave, onCancel };
      setLeaveOpen(true);
    } else {
      callbacks.current.onClose();
      onLeave?.();
    }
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

  useEffect(() => {
    if (!leaveOpen) return;
    const frame = requestAnimationFrame(() => keepEditing.current?.focus({ preventScroll: true }));
    return () => cancelAnimationFrame(frame);
  }, [leaveOpen]);

  useLayoutEffect(() => {
    if (cleared.current || !source || !draft) return;
    if (!dirty && !busyRef.current) {
      sessionDrafts.delete(context);
      return;
    }
    const existing = sessionDrafts.get(context);
    sessionDrafts.set(context, {
      source,
      draft,
      selected,
      error: saveError,
      baseline: baseline.current,
      pending: existing?.pending ?? null,
    });
  }, [context, source, draft, dirty, selected, saveError]);

  useLayoutEffect(() => {
    callbacks.current.onEditorStateChange?.({ dirty, busy, requestLeave });
  }, [dirty, busy, requestLeave]);
  useEffect(() => () => {
    request.current++;
    callbacks.current.onEditorStateChange?.(null);
  }, []);

  useEffect(() => {
    const guard = (event: BeforeUnloadEvent) => {
      if (!dirtyRef.current && !busyRef.current) return;
      event.preventDefault();
      event.returnValue = "";
    };
    window.addEventListener("beforeunload", guard);
    return () => window.removeEventListener("beforeunload", guard);
  }, []);

  const load = useCallback(async () => {
    const token = ++request.current;
    setReading(true);
    setReadError("");
    const cached = sessionDrafts.get(context);
    try {
      const detail = await api.templateGet(project.id, template.id);
      if (request.current !== token || contextRef.current !== context) return;
      if (detail.id !== template.id || (detail.scope !== "global" && (detail.scope !== "project" || detail.projectId !== project.id))) {
        throw new Error("模板不存在或不属于当前项目，请重新读取。");
      }
      if (!detail.definition || !Array.isArray(detail.definition.nodes) || !Array.isArray(detail.definition.edges)) {
        throw new Error("模板流程定义损坏，请重新读取；不会用空白流程替代。");
      }
      if (cached) {
        baseline.current = cached.baseline;
        draftRef.current = cached.draft;
        setSource(cached.source);
        setDraft(cached.draft);
        setSelected(cached.selected);
        setSaveError(cached.error);
        setRecovered(true);
        setHistory([]);
        historyRef.current = [];
        setFuture([]);
        futureRef.current = [];
        if (cached.pending) {
          busyRef.current = true;
          setBusy(true);
          try {
            const saved = await cached.pending;
            if (request.current !== token || contextRef.current !== context) return;
            cleared.current = true;
            dirtyRef.current = false;
            callbacks.current.onSaved(saved);
            callbacks.current.onClose();
          } catch (cause) {
            if (request.current === token && contextRef.current === context) setSaveError(errorText(cause));
          } finally {
            if (request.current === token && contextRef.current === context) {
              busyRef.current = false;
              setBusy(false);
            }
          }
        }
      } else {
        const next: TemplateDraft = {
          name: mode === "copy" ? `${detail.name} · 副本` : detail.name,
          description: detail.description,
          scope: mode === "copy" ? "project" : detail.scope,
          definition: withTemplateDeliverableDefaults(cloneDefinition(detail.definition)),
        };
        baseline.current = JSON.stringify(next);
        draftRef.current = next;
        setSource(detail);
        setDraft(next);
        setSelected(next.definition.nodes.find(node => node.type !== "start")?.id ?? null);
        setHistory([]);
        historyRef.current = [];
        setFuture([]);
        futureRef.current = [];
      }
    } catch (cause) {
      if (request.current === token && contextRef.current === context) setReadError(errorText(cause));
    } finally {
      if (request.current === token && contextRef.current === context) setReading(false);
    }
  }, [context, mode, project.id, template.id]);

  useEffect(() => {
    void load();
    return () => { request.current++; };
  }, [load]);

  const edit = (change: Partial<TemplateDraft>) => {
    const current = draftRef.current;
    if (busyRef.current || !current) return;
    const next = { ...current, ...change };
    draftRef.current = next;
    setDraft(next);
    setSaveError("");
    setIssues([]);
  };

  const clearEditorErrors = () => {
    setSaveError("");
    setIssues([]);
  };

  const applyDefinition = (definition: FlowDefinition) => {
    const current = draftRef.current;
    if (busyRef.current || !current || JSON.stringify(current.definition) === JSON.stringify(definition)) return;
    historyRef.current = [...historyRef.current.slice(-(historyLimit - 1)), cloneDefinition(current.definition)];
    setHistory(historyRef.current);
    futureRef.current = [];
    setFuture([]);
    const next = { ...current, definition };
    draftRef.current = next;
    setDraft(next);
    clearEditorErrors();
  };

  const undo = useCallback(() => {
    const current = draftRef.current;
    const previous = historyRef.current[historyRef.current.length - 1];
    if (busyRef.current || !current || !previous) return;
    historyRef.current = historyRef.current.slice(0, -1);
    setHistory(historyRef.current);
    futureRef.current = [cloneDefinition(current.definition), ...futureRef.current].slice(0, historyLimit);
    setFuture(futureRef.current);
    const next = { ...current, definition: previous };
    draftRef.current = next;
    setDraft(next);
    clearEditorErrors();
  }, []);

  const redo = useCallback(() => {
    const current = draftRef.current;
    const nextDefinition = futureRef.current[0];
    if (busyRef.current || !current || !nextDefinition) return;
    futureRef.current = futureRef.current.slice(1);
    setFuture(futureRef.current);
    historyRef.current = [...historyRef.current.slice(-(historyLimit - 1)), cloneDefinition(current.definition)];
    setHistory(historyRef.current);
    const next = { ...current, definition: nextDefinition };
    draftRef.current = next;
    setDraft(next);
    clearEditorErrors();
  }, []);

  useEffect(() => {
    const key = (event: KeyboardEvent) => {
      const target = event.target;
      if (target instanceof HTMLElement && (
        target.isContentEditable
        || ["INPUT", "TEXTAREA", "SELECT"].includes(target.tagName)
      )) return;
      if (!(event.ctrlKey || event.metaKey) || event.altKey) return;
      if (event.key.toLowerCase() !== "z") return;
      event.preventDefault();
      if (event.shiftKey) redo();
      else undo();
    };
    window.addEventListener("keydown", key);
    return () => window.removeEventListener("keydown", key);
  }, [redo, undo]);

  const createNode = (kind: InsertableKind) => {
    const current = draftRef.current;
    const readOnlyAnalysis = isRefactorAssessmentFlow(current?.definition);
    const node = newNode(
      kind,
      current?.definition.nodes.length ?? 0,
      [],
      [],
      reviewClis,
      readOnlyAnalysis ? refactorAssessmentExecutors(executors) : executors,
    );
    if (!readOnlyAnalysis || !["exec", "review"].includes(kind)) return node;
    return {
      ...node,
      config: {
        ...node.config,
        permission: "plan",
        sourceScope: "project-source",
        readOnlyAnalysis: true,
        outputDraft: false,
        retries: 0,
        ...(kind === "review" && Array.isArray(node.config.members)
          ? { members: (node.config.members as Record<string, unknown>[]).map(member => ({ ...member, permission: "plan" })) }
          : {}),
      },
    };
  };

  const focusIssue = (issue: ValidationIssue) => {
    if (!issue.focus) return;
    setSelected(issue.focus);
    canvas.current?.focus(issue.focus);
  };

  const openAdaptation = () => {
    if (!source || !draft || busyRef.current) return;
    setAdaptation(adaptBuiltinTemplate(source, draft.definition, executors));
  };

  const confirmAdaptation = () => {
    if (!adaptation?.definition || adaptation.blockers.length || busyRef.current) return;
    applyDefinition(adaptation.definition);
    setAdaptation(null);
  };

  const save = async () => {
    const current = draftRef.current;
    if (!current || !source || busyRef.current || sessionDrafts.get(context)?.pending) return;
    if (inspection?.state === "legacy") {
      setSaveError("此模板仍使用旧编排。请先打开适配预览，确认转换结果后再保存；当前草稿会保留。");
      return;
    }
    if (!current.name.trim() || current.name.trim().length > 100) {
      setSaveError("请填写 1～100 字的模板名称。");
      if (settings.current) settings.current.open = true;
      nameInput.current?.focus();
      return;
    }
    const problems = templateDefinitionIssues(current.definition);
    setIssues(problems);
    if (problems.length) {
      setSaveError("请修复流程中的问题后再保存，当前草稿已保留。");
      focusIssue(problems[0]);
      return;
    }
    busyRef.current = true;
    setBusy(true);
    setSaveError("");
    const token = request.current;
    const sentContext = context;
    const entry: RecoverableTemplateDraft = {
      source,
      draft: current,
      selected,
      error: "",
      baseline: baseline.current,
      pending: null,
    };
    const operation = api.templateSave({
      projectId: project.id,
      scope: mode === "edit" ? source.scope : current.scope,
      ...(mode === "edit" ? { id: source.id, expectedUpdatedAt: source.updatedAt } : {}),
      name: current.name.trim(),
      description: current.description.trim(),
      definition: current.definition,
    }).then(saved => {
      sessionDrafts.delete(sentContext);
      return saved;
    }, cause => {
      const retained = sessionDrafts.get(sentContext);
      if (retained) {
        retained.pending = null;
        retained.error = errorText(cause);
      }
      throw cause;
    });
    entry.pending = operation;
    sessionDrafts.set(sentContext, entry);
    try {
      const saved = await operation;
      if (request.current !== token || contextRef.current !== sentContext) return;
      cleared.current = true;
      dirtyRef.current = false;
      callbacks.current.onSaved(saved);
      callbacks.current.onClose();
    } catch (cause) {
      if (request.current !== token || contextRef.current !== sentContext) return;
      const message = errorText(cause);
      let parsed: unknown;
      try { parsed = JSON.parse(message); } catch {}
      if (Array.isArray(parsed) && parsed.every(issue => issue && typeof issue.message === "string" && typeof issue.code === "string")) {
        const problems = parsed as ValidationIssue[];
        setIssues(problems);
        setSaveError(problems.map(issue => issue.message).join("；"));
      } else {
        setSaveError(message);
      }
    } finally {
      if (request.current === token && contextRef.current === sentContext) {
        busyRef.current = false;
        setBusy(false);
      }
    }
  };

  const switchTemplate = (next: OrchestrationTemplateSummary) => {
    if (busyRef.current || next.id === template.id) return;
    const current = draftRef.current;
    if (source && current) {
      const existing = sessionDrafts.get(context);
      sessionDrafts.set(context, {
        source,
        draft: current,
        selected,
        error: saveError,
        baseline: baseline.current,
        pending: existing?.pending ?? null,
      });
    }
    onSwitchTemplate?.(next);
  };

  const removeNode = (id: string) => {
    const current = draftRef.current;
    if (!current || busyRef.current) return;
    try {
      applyDefinition(removeFromFlow(current.definition, id));
      setSelected(null);
      setAdvancedId(null);
    } catch (cause) {
      setSaveError(errorText(cause));
    }
  };

  if (!draft) {
    const denied = /无权|权限|未授权|permission denied|forbidden|unauthorized/i.test(readError);
    return <section ref={root} className="orch213-templates orch228-flow-read" aria-label="模板流程">
      <header className="orch213-templates-head"><h1>模板流程</h1></header>
      <div className="orch228-flow-note" role={readError ? "alert" : "status"}>
        {reading ? "正在读取模板流程…" : <>
          <p>{denied ? "无权管理此模板，不能保存或转存到其它范围。" : "模板流程读取失败，未创建空白草稿。"}</p>
          <p>{readError}</p>
        </>}
      </div>
      <div className="orch228-read-actions">
        <button type="button" className="orch-btn" onClick={() => requestLeave()}>返回模板管理</button>
        {readError && !denied && <button type="button" className="orch-btn" onClick={() => void load()}>重试</button>}
      </div>
    </section>;
  }

  const advancedNode = draft.definition.nodes.find(node => node.id === advancedId) ?? null;
  const advancedEdge = draft.definition.edges.find(edge => edge.id === advancedId) ?? null;
  const inspectionTone = inspection?.state === "legacy" ? "legacy" : inspection?.state === "unknown" ? "unknown" : "current";
  const inspectionText = inspection?.state === "current"
    ? `新编排 · ${inspection.version}`
    : inspection?.state === "legacy"
      ? `待适配 · ${inspection.version}`
      : inspection?.state === "unknown"
        ? "结构已变化"
        : "普通模板";

  return <section
    ref={root}
    className="orch228-template-flow orch228-template-designer"
    aria-label={mode === "copy" ? "复制模板流程" : "编辑模板流程"}
    data-template-mode={mode}
  >
    <header className="orch228-flow-head">
      <div className="orch228-flow-top">
        <button type="button" className="orch-btn" disabled={busy} onClick={() => requestLeave()}>← 返回模板管理</button>
        <span className={`orch213-scope-tag ${draft.scope}`}>{draft.scope === "global" ? "全局" : "项目"}</span>
        <span className={`orch228-builtin-state ${inspectionTone}`}>{inspectionText}</span>
        {dirty && <span className="orch228-unsaved">未保存</span>}
        <span className="orch-spacer" />
        <button type="button" className="orch-btn" disabled={busy} onClick={() => requestLeave()}>取消</button>
        <button
          type="button"
          className="orch-btn primary"
          disabled={busy || !dirty || inspection?.state === "legacy"}
          title={inspection?.state === "legacy" ? "请先完成适配预览" : "保存模板"}
          onClick={() => void save()}
        >
          {busy ? "保存中…" : mode === "copy" ? "保存副本" : "保存模板"}
        </button>
      </div>

      {builtinTemplates.length > 1 && <nav className="orch228-template-strip" aria-label="全局内建模板">
        <div className="orch228-template-strip-label"><b>全局模板</b><span>{builtinTemplates.length} 个</span></div>
        <div className="orch228-template-tabs" role="tablist" aria-label="选择流程模板">
          {builtinTemplates.map(item => {
            const key = builtinKeyForTemplateId(item.id)!;
            const meta = builtinMeta[key];
            const active = item.id === template.id;
            const status = active
              ? dirty ? "未保存" : inspection?.state === "legacy" ? "待适配" : inspection?.state === "unknown" ? "需核对" : "新编排"
              : "可切换";
            return <button
              key={item.id}
              type="button"
              role="tab"
              aria-selected={active}
              disabled={busy}
              onClick={() => switchTemplate(item)}
            >
              <span className={`orch228-template-mark ${key}`} aria-hidden="true">{meta.mark}</span>
              <span className="orch228-template-copy"><b>{item.name || meta.short}</b><small>{meta.purpose}</small></span>
              <em className={status === "待适配" ? "legacy" : active && dirty ? "dirty" : ""}>{status}</em>
            </button>;
          })}
        </div>
      </nav>}

      <div className="orch228-template-title">
        <div>
          <h1>{mode === "copy" ? "复制模板 · 调整流程" : draft.name || template.name}</h1>
          <p>{draft.description || "使用同一画布配置输入、提示词、输出条件与宿主运行投影。"}</p>
        </div>
        <span className="orch228-template-version" title="当前已保存模板版本">v{source?.updatedAt ?? template.updatedAt}</span>
      </div>

      {recovered && <p className="orch228-flow-note" role="status">
        已恢复当前应用会话中的未保存草稿，请核对后显式保存。{busy && " 原保存请求仍在处理中，结果尚未确认；不能重复提交副本。"}
      </p>}
      <p className="orch228-flow-note">
        所有操作只修改当前工作副本；点击“保存模板”并经宿主校验后才生效。切换三套内建模板会保留各自草稿，不会立即写入。
      </p>

      {inspection?.state === "legacy" && <div className="orch228-legacy-banner" role="status">
        <div><b>此模板仍使用旧编排</b><span>{inspection.reason} 保存前先预览适配，确认后仍只会生成未保存草稿。</span></div>
        <button type="button" className="orch-btn" disabled={busy} onClick={openAdaptation}>预览适配</button>
      </div>}
      {inspection?.state === "unknown" && <div className="orch228-legacy-banner unknown" role="status">
        <div><b>模板结构已变化</b><span>{inspection.reason} 可以继续人工编辑，但不会自动猜测或覆盖端口。</span></div>
      </div>}

      <details ref={settings} className="orch228-flow-settings">
        <summary>模板设置 · 名称、说明与范围</summary>
        <div className="orch228-flow-settings-body">
          <div className="orch-field">
            <label htmlFor="orch228-template-name">模板名称</label>
            <input ref={nameInput} id="orch228-template-name" maxLength={100} disabled={busy} value={draft.name} onChange={event => edit({ name: event.target.value })} />
          </div>
          <div className="orch-field">
            <label htmlFor="orch228-template-description">模板说明</label>
            <textarea id="orch228-template-description" maxLength={2000} disabled={busy} value={draft.description} onChange={event => edit({ description: event.target.value })} />
          </div>
          <div className="orch-field">
            <label htmlFor="orch228-template-scope">模板范围</label>
            {mode === "edit"
              ? <input id="orch228-template-scope" readOnly value={draft.scope === "global" ? "全局模板" : "项目模板"} />
              : <select id="orch228-template-scope" disabled={busy} value={draft.scope} onChange={event => edit({ scope: event.target.value as TemplateScope })}>
                  <option value="project">项目模板</option>
                  <option value="global">全局模板</option>
                </select>}
            <small>
              {mode === "edit"
                ? "编辑时范围锁定；如需更改范围，请复制模板。"
                : `副本默认属于项目「${project.name}」；全局模板保存后影响所有项目的后续选择。`}
            </small>
          </div>
        </div>
      </details>

      <div className={`orch228-flow-status${saveError ? " error" : ""}`} role={saveError ? "alert" : "status"}>
        {saveError
          ? <><span>{saveError}</span>{inspection?.state !== "legacy" && <button type="button" className="orch-btn" disabled={busy} onClick={() => void save()}>重试</button>}</>
          : busy
            ? "保存中，请稍候；当前草稿将保留至保存完成。"
            : dirty ? "流程有未保存修改；保存成功前不会生效" : "已载入当前生效模板"}
      </div>
      {!!issues.length && <div className="orch-validation" aria-label="模板校验问题">
        {issues.map((issue, index) => <button type="button" key={`${issue.code}:${index}`} onClick={() => focusIssue(issue)}>{issue.message}</button>)}
      </div>}
    </header>

    <FlowDesigner
      ref={canvas}
      definition={draft.definition}
      onChange={applyDefinition}
      disabled={busy || (inspection?.state === "legacy" && !dirty)}
      executors={executors}
      projectId={project.id}
      scope={project.kind}
      createNode={createNode}
      onMoreSettings={setAdvancedId}
      onImportFile={() => api.importDesignerFile(project.id)}
      onUndo={undo}
      onRedo={redo}
      canUndo={history.length > 0}
      canRedo={future.length > 0}
      selected={selected}
      onSelect={setSelected}
      onIssues={setIssues}
    />

    {advancedId && <NodeConfigDrawer
      key={advancedId}
      projectId={project.id}
      scope={project.kind}
      definition={draft.definition}
      node={advancedNode}
      edge={advancedEdge}
      disabled={busy}
      executors={executors}
      reviewClis={reviewClis}
      createNode={createNode}
      templateMode
      onSelectNode={setSelected}
      onChange={applyDefinition}
      onClose={() => setAdvancedId(null)}
      onDelete={removeNode}
    />}

    {adaptation && <Modal
      title={`适配预览 · ${builtinMeta[adaptation.inspection.key ?? "forward"].short}`}
      width={920}
      onClose={() => setAdaptation(null)}
      footer={<>
        <button type="button" className="orch-btn" onClick={() => setAdaptation(null)}>取消</button>
        <button
          type="button"
          className="orch-btn primary"
          disabled={!adaptation.definition || !!adaptation.blockers.length || busy}
          onClick={confirmAdaptation}
        >
          确认并生成未保存草稿
        </button>
      </>}
    >
      <div className="orch228-adapt-modal orch228-adapt-scroll scroll">
        <p className="orch228-adapt-summary">
          将按稳定节点身份和已知内建结构补齐新编排端口与类型化网关。名称、说明、提示词、执行器、模型、权限及用户自定义节点继续保留；此操作不会写库。
        </p>
        <div className="orch228-adapt-compare">
          <section>
            <header><b>当前结构</b><span>{source?.name}</span></header>
            <ol>{nodeSummary(source?.definition ?? null).map((item, index) => <li key={`${item}:${index}`}>{item}</li>)}</ol>
          </section>
          <section className="target">
            <header><b>目标结构</b><span>{adaptation.targetVersion ?? "当前版本"}</span></header>
            <ol>{nodeSummary(adaptation.target).map((item, index) => <li key={`${item}:${index}`}>{item}</li>)}</ol>
          </section>
        </div>
        <section className="orch228-adapt-findings">
          <div>
            <h3>将自动调整</h3>
            {adaptation.changes.length
              ? <ul>{adaptation.changes.map((item, index) => <li key={`${item}:${index}`}>{item}</li>)}</ul>
              : <p>没有可自动补齐的差异。</p>}
          </div>
          <div className={adaptation.blockers.length ? "blocked" : "ready"}>
            <h3>{adaptation.blockers.length ? "需要人工处理" : "适配检查通过"}</h3>
            {adaptation.blockers.length
              ? <ul>{adaptation.blockers.map((item, index) => <li key={`${item}:${index}`}>{item}</li>)}</ul>
              : <p>确认后只替换当前内存草稿。流程仍需通过校验并点击“保存模板”才会生效。</p>}
          </div>
        </section>
      </div>
    </Modal>}

    {leaveOpen && <Modal
      title="放弃未保存的模板修改？"
      width={480}
      onClose={cancelLeave}
      footer={<>
        <button type="button" className="orch-btn" ref={keepEditing} autoFocus onClick={cancelLeave}>继续编辑</button>
        <button type="button" className="orch-btn danger" disabled={busy} onClick={discardAndLeave}>放弃修改</button>
      </>}
    >
      <div className="orch143-create orch228-leave-confirm">
        <p>当前模板工作副本尚未保存。放弃后原模板保持不变，复制草稿不会生成副本。</p>
      </div>
    </Modal>}
  </section>;
}
