import { useEffect, useRef, useState } from "react";
import type { Project } from "@/api";
import { Modal, useToast } from "@/components/ui";
import * as api from "./api";
import { flowTemplate, type FlowTemplate } from "./templates";
import { refactorAssessmentTemplateRef } from "./types";
import { TemplateFlowEditor, type TemplateEditorState } from "./TemplateFlowEditor";
import type { OrchestrationExecutor, OrchestrationTemplateDetail, OrchestrationTemplateSummary, TemplateScope } from "./types";

const scopeLabel = (scope: TemplateScope) => scope === "global" ? "全局模板" : "项目模板";
const originLabel = (detail: OrchestrationTemplateDetail) => {
  const start = detail.definition.nodes.find(node => node.type === "start");
  const ref = start?.config.templateRef;
  if (ref === "reverse") return "逆向";
  if (ref === refactorAssessmentTemplateRef) return "重构前分析";
  return detail.direction === "reverse" ? "逆向" : "正向";
};
const errorText = (cause: unknown) => typeof cause === "string" ? cause : cause instanceof Error ? cause.message : String(cause);

type DialogState =
  | { mode: "new" }
  | { mode: "view"; detail: OrchestrationTemplateDetail };

export function TemplateManager({ project, templates, loading, error, onReload, executors, reviewClis, onEditorStateChange }: {
  project: Project;
  templates: OrchestrationTemplateSummary[];
  loading: boolean;
  error: string;
  onReload: () => void | Promise<void>;
  executors: OrchestrationExecutor[];
  reviewClis: string[];
  onEditorStateChange?: (state: TemplateEditorState | null) => void;
}) {
  const toast = useToast();
  const [dialog, setDialog] = useState<DialogState | null>(null);
  const [editor, setEditor] = useState<{ projectId: string; mode: "edit" | "copy"; template: OrchestrationTemplateSummary } | null>(null);
  const projectRef = useRef(project.id); projectRef.current = project.id;
  const detailRequest = useRef(0), busyRef = useRef(false);
  const [name, setName] = useState("");
  const [description, setDescription] = useState("");
  const [scope, setScope] = useState<TemplateScope>("project");
  const [track, setTrack] = useState<FlowTemplate>("forward");
  const [formError, setFormError] = useState("");
  const [busy, setBusy] = useState(false);
  const [deleteTarget, setDeleteTarget] = useState<OrchestrationTemplateSummary | null>(null);
  const [deleteError, setDeleteError] = useState("");
  const [menu, setMenu] = useState<string | null>(null);

  useEffect(() => {
    detailRequest.current++; busyRef.current = false;
    setDialog(null); setEditor(null); setBusy(false); setMenu(null); setDeleteTarget(null);
    setFormError(""); setDeleteError("");
    return () => { detailRequest.current++; };
  }, [project.id]);

  useEffect(() => {
    if (!menu) return;
    const close = (event: MouseEvent) => {
      const target = event.target as HTMLElement | null;
      if (!target?.closest(".orch220-tpl-menu") && !target?.closest(".orch220-tpl-more")) setMenu(null);
    };
    const key = (event: KeyboardEvent) => {
      if (event.key !== "Escape") return;
      const current = menu;
      setMenu(null);
      rootFocus(current);
    };
    document.addEventListener("mousedown", close);
    document.addEventListener("keydown", key);
    return () => { document.removeEventListener("mousedown", close); document.removeEventListener("keydown", key); };
  }, [menu]);
  const rootFocus = (id: string) => document.querySelector<HTMLElement>(`[data-template-menu="${CSS.escape(id)}"]`)?.focus({ preventScroll: true });

  const openNew = () => { setDialog({ mode: "new" }); setName(""); setDescription(""); setScope("project"); setTrack("forward"); setFormError(""); };
  const openEditor = (template: OrchestrationTemplateSummary, mode: "edit" | "copy") => {
    if (busyRef.current) return;
    setMenu(null); setDialog(null);
    setEditor({ projectId: project.id, mode, template });
  };
  const openView = async (template: OrchestrationTemplateSummary) => {
    if (busyRef.current) return;
    const token = ++detailRequest.current, requestProject = project.id;
    setMenu(null); busyRef.current = true; setBusy(true);
    try {
      const detail = await api.templateGet(requestProject, template.id);
      if (token !== detailRequest.current || projectRef.current !== requestProject) return;
      if (detail.id !== template.id || (detail.scope !== "global" && detail.projectId !== requestProject)) throw new Error("模板不存在或不属于当前项目。");
      setDialog({ mode: "view", detail });
    } catch (cause) { if (token === detailRequest.current && projectRef.current === requestProject) toast(errorText(cause), "warn"); }
    finally { if (token === detailRequest.current && projectRef.current === requestProject) { busyRef.current = false; setBusy(false); } }
  };

  const save = async () => {
    if (!dialog || busyRef.current || dialog.mode !== "new") return;
    const trimmed = name.trim();
    if (!trimmed) { setFormError("请填写模板名称。"); return; }
    const token = detailRequest.current, requestProject = project.id;
    busyRef.current = true; setBusy(true); setFormError("");
    try {
      const definition = flowTemplate(track, [], [], reviewClis, executors);
      await api.templateSave({ projectId: project.id, scope, name: trimmed, description: description.trim(), definition });
      if (token !== detailRequest.current || projectRef.current !== requestProject) return;
      setDialog(null); await onReload(); toast(`已保存${scopeLabel(scope)}「${trimmed}」。`);
    } catch (cause) {
      if (token === detailRequest.current && projectRef.current === requestProject) setFormError(errorText(cause));
    } finally { if (token === detailRequest.current && projectRef.current === requestProject) { busyRef.current = false; setBusy(false); } }
  };

  const remove = async () => {
    if (!deleteTarget || busyRef.current) return;
    const token = detailRequest.current, requestProject = project.id;
    busyRef.current = true; setBusy(true); setDeleteError("");
    try {
      await api.templateDelete(project.id, deleteTarget.id);
      if (token !== detailRequest.current || projectRef.current !== requestProject) return;
      const label = deleteTarget.name;
      setDeleteTarget(null); await onReload(); toast(`模板「${label}」已删除，已有任务不受影响。`);
    } catch (cause) {
      if (token === detailRequest.current && projectRef.current === requestProject) setDeleteError(errorText(cause));
    } finally { if (token === detailRequest.current && projectRef.current === requestProject) { busyRef.current = false; setBusy(false); } }
  };

  const row = (template: OrchestrationTemplateSummary) => <div className="orch213-tpl-line orch220-tpl-line" role="row" key={template.id} data-template-id={template.id} data-template-scope={template.scope}>
    <div className="orch220-tpl-name" role="cell"><b title={template.name}>{template.name}</b></div>
    <span className="orch220-tpl-type" role="cell"><span className={`orch213-scope-tag ${template.scope}`}>{template.scope === "global" ? "全局" : "项目"}</span></span>
    <div className="orch220-tpl-desc" role="cell" title={template.description || ""}>{template.description || "暂无说明"}</div>
    <div className="orch220-tpl-actions" role="cell">
      <button type="button" className="orch220-tpl-more" data-template-menu={template.id} aria-label={`模板操作：${template.name}`} aria-haspopup="menu" aria-expanded={menu === template.id} disabled={busy} onClick={event => { event.stopPropagation(); setMenu(menu === template.id ? null : template.id); }}><span aria-hidden="true">⋯</span></button>
      {menu === template.id && <div className="orch213-row-menu orch220-tpl-menu" role="menu" aria-label="模板操作">
        <button type="button" role="menuitem" onClick={() => void openView(template)}><span aria-hidden="true">◉</span>查看模板</button>
        <button type="button" role="menuitem" onClick={() => openEditor(template, "edit")}><span aria-hidden="true">✎</span>编辑模板</button>
        <button type="button" role="menuitem" onClick={() => openEditor(template, "copy")}><span aria-hidden="true">⧉</span>复制模板</button>
        <hr />
        <button type="button" role="menuitem" className="danger" onClick={() => { setMenu(null); setDeleteError(""); setDeleteTarget(template); }}><span aria-hidden="true">✕</span>删除模板</button>
      </div>}
    </div>
  </div>;

  if (editor && editor.projectId === project.id) return <TemplateFlowEditor
    key={`${editor.projectId}:${editor.template.id}:${editor.mode}`}
    project={project}
    template={editor.template}
    templates={templates}
    mode={editor.mode}
    executors={executors}
    reviewClis={reviewClis}
    onEditorStateChange={onEditorStateChange}
    onClose={() => setEditor(null)}
    onSwitchTemplate={next => setEditor(current => current ? { ...current, template: next } : current)}
    onSaved={detail => {
    toast(editor.mode === "copy" ? `副本已保存为${scopeLabel(detail.scope)}「${detail.name}」，原模板保持不变。` : `模板已保存「${detail.name}」。`);
    void Promise.resolve().then(onReload).catch(cause => toast(`模板已保存，但列表刷新失败：${errorText(cause)}`, "warn"));
    }}
  />;

  return <section className="orch213-templates" aria-label="模板管理">
    <header className="orch213-templates-head">
      <div><h1>模板管理</h1><p>项目模板只在本项目可见、可用、可管理；全局模板所有项目共享，任一项目可管理同一份，修改影响后续选择，不回写已创建的任务。</p></div>
      <span className="orch-spacer" />
      <button type="button" className="orch-btn primary" onClick={openNew} disabled={busy}>＋ 新建模板</button>
    </header>
    {error && <div className="orch213-alert error" role="alert"><span>{error}</span><button type="button" className="orch-btn" onClick={() => void onReload()}>重试</button></div>}
    {loading && !templates.length && <p className="orch213-tpl-empty">正在读取模板…</p>}
    {(!loading || templates.length > 0) && <div className="orch213-tpl-table orch220-tpl-table" role="table" aria-label="模板列表">
      <div className="orch213-tpl-line orch220-tpl-line head" role="row"><span role="columnheader">模板名称</span><span role="columnheader">模板类型</span><span role="columnheader">模板描述</span><span role="columnheader" className="orch220-tpl-ops-head">操作</span></div>
      {templates.length ? templates.map(row) : <div className="orch213-tpl-empty">还没有模板。可以新建、从任务「创建为模板」，或让 AI 起草。</div>}
    </div>}
    {dialog && dialog.mode === "view" && <Modal title="查看模板" width={560} onClose={() => setDialog(null)} footer={<button type="button" className="orch-btn" onClick={() => setDialog(null)}>关闭</button>}>
      <div className="orch-dialog-content orch143-create orch213-template-dialog orch220-tpl-view">
        <dl className="orch220-tpl-kv">
          <dt>模板名称</dt><dd>{dialog.detail.name}</dd>
          <dt>模板类型</dt><dd>{dialog.detail.scope === "global" ? "全局模板 · 所有项目共享，有权限者可管理" : `项目模板 · 仅 ${project.name} 可见、可用`}</dd>
          <dt>起点类型</dt><dd>{originLabel(dialog.detail)}</dd>
          <dt>模板描述</dt><dd>{dialog.detail.description || "暂无说明"}</dd>
        </dl>
        <h3 className="orch220-tpl-steps-title">流程步骤（只读）</h3>
        <ol className="orch220-tpl-steps">{dialog.detail.definition.nodes.map(node => <li key={node.id}>{node.title}</li>)}</ol>
        <p className="orch-note">只读查看，不创建或运行任务，也不改写模板。</p>
      </div>
    </Modal>}
    {dialog && dialog.mode === "new" && <Modal title="新建模板" width={560} onClose={() => { if (!busyRef.current) setDialog(null); }} footer={<><button type="button" className="orch-btn" disabled={busy} onClick={() => setDialog(null)}>取消</button><button type="button" className="orch-btn primary" disabled={busy} onClick={() => void save()}>{busy ? "正在保存…" : "保存模板"}</button></>}>
      <div className="orch-dialog-content orch143-create orch213-template-dialog" data-dialog-mode={dialog.mode}>
        <div className="orch-field"><label htmlFor="orch213-tpl-name">模板名称</label><input id="orch213-tpl-name" aria-label="模板名称" autoFocus maxLength={100} disabled={busy} value={name} onChange={event => { setName(event.target.value); setFormError(""); }} /></div>
        <div className="orch-field"><label htmlFor="orch213-tpl-desc">说明（可选）</label><textarea id="orch213-tpl-desc" aria-label="模板说明" rows={3} maxLength={2000} disabled={busy} value={description} onChange={event => setDescription(event.target.value)} /></div>
        <div className="orch-field"><label>适用范围</label><div className="orch213-scope-choice" role="radiogroup" aria-label="模板范围">
          {(["project", "global"] as TemplateScope[]).map(value => <label key={value} className={scope === value ? "on" : ""}><input type="radio" name="orch213-tpl-scope" value={value} checked={scope === value} disabled={busy} onChange={() => setScope(value)} />{value === "global" ? "全局模板" : "项目模板"}</label>)}
        </div><small>{scope === "global" ? "全局模板：所有项目可见、可用，有权限者可管理。" : "项目模板仅当前项目可见、可用。"}</small></div>
        <div className="orch-field"><label htmlFor="orch213-tpl-track">起点</label><select id="orch213-tpl-track" aria-label="模板起点" disabled={busy} value={track} onChange={event => setTrack(event.target.value as FlowTemplate)}>
          <option value="forward">正向开发</option><option value="reverse">逆向整理</option><option value="refactor-assessment">重构前重大问题分析</option>
        </select></div>
        {formError && <p className="orch-error" role="alert">{formError}</p>}
      </div>
    </Modal>}
    {deleteTarget && <Modal title="删除模板" width={480} onClose={() => { if (!busy) setDeleteTarget(null); }} footer={<><button type="button" className="orch-btn" disabled={busy} onClick={() => setDeleteTarget(null)}>取消</button><button type="button" className="orch-btn danger" disabled={busy} onClick={() => void remove()}>{busy ? "正在删除…" : "删除模板"}</button></>}>
      <div className="orch-dialog-content orch143-create orch213-template-dialog">
        <p>删除{scopeLabel(deleteTarget.scope)}「{deleteTarget.name}」？</p>
        <p className="orch-note">{deleteTarget.scope === "global" ? "删除后其他项目的模板管理与新建下拉都不再提供它。" : "删除后本项目的模板管理与新建下拉都不再提供它。"}已创建的任务继续保留原配置，不受影响。</p>
        {deleteError && <p className="orch-error" role="alert">{deleteError}</p>}
      </div>
    </Modal>}
  </section>;
}
