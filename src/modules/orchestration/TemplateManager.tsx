import { useState } from "react";
import type { Project } from "@/api";
import { Modal, useToast } from "@/components/ui";
import * as api from "./api";
import { flowTemplate, type FlowTemplate } from "./templates";
import type { OrchestrationExecutor, OrchestrationTemplateSummary, TemplateScope } from "./types";

const builtins: Array<{ id: FlowTemplate; name: string; description: string }> = [
  { id: "forward", name: "正向开发", description: "从目标到结果：理解需求、实现任务、验证结果与评审。" },
  { id: "reverse", name: "逆向整理", description: "从现有代码梳理业务需求与设计：六步取证、双向评审。" },
  { id: "refactor-assessment", name: "重构前重大问题分析", description: "只读分析当前代码中的重大设计问题与重大缺陷，形成重构输入。" },
];
const directionLabel = (value: string) => value === "reverse" ? "逆向" : "正向";
const scopeLabel = (scope: TemplateScope) => scope === "global" ? "全局模板" : "项目模板";

type DialogState =
  | { mode: "new" }
  | { mode: "edit"; template: OrchestrationTemplateSummary }
  | { mode: "copy-builtin"; builtinId: FlowTemplate; name: string; description: string };

export function TemplateManager({ project, templates, loading, error, onReload, executors, reviewClis }: {
  project: Project;
  templates: OrchestrationTemplateSummary[];
  loading: boolean;
  error: string;
  onReload: () => void | Promise<void>;
  executors: OrchestrationExecutor[];
  reviewClis: string[];
}) {
  const toast = useToast();
  const [dialog, setDialog] = useState<DialogState | null>(null);
  const [name, setName] = useState("");
  const [description, setDescription] = useState("");
  const [scope, setScope] = useState<TemplateScope>("project");
  const [track, setTrack] = useState<FlowTemplate>("forward");
  const [formError, setFormError] = useState("");
  const [busy, setBusy] = useState(false);
  const [deleteTarget, setDeleteTarget] = useState<OrchestrationTemplateSummary | null>(null);
  const [deleteError, setDeleteError] = useState("");

  const projectTemplates = templates.filter(item => item.scope === "project");
  const globalTemplates = templates.filter(item => item.scope === "global");

  const openNew = () => { setDialog({ mode: "new" }); setName(""); setDescription(""); setScope("project"); setTrack("forward"); setFormError(""); };
  const openEdit = (template: OrchestrationTemplateSummary) => { setDialog({ mode: "edit", template }); setName(template.name); setDescription(template.description); setScope(template.scope); setFormError(""); };
  const openCopyBuiltin = (builtin: typeof builtins[number]) => { setDialog({ mode: "copy-builtin", builtinId: builtin.id, name: `${builtin.name} · 我的模板`, description: builtin.description }); setName(`${builtin.name} · 我的模板`); setDescription(builtin.description); setScope("project"); setFormError(""); };

  const save = async () => {
    if (!dialog || busy) return;
    const trimmed = name.trim();
    if (!trimmed) { setFormError("请填写模板名称。"); return; }
    setBusy(true); setFormError("");
    try {
      if (dialog.mode === "edit") {
        await api.templateSave({ projectId: project.id, scope: dialog.template.scope, id: dialog.template.id, name: trimmed, description: description.trim() });
      } else {
        const definition = dialog.mode === "copy-builtin"
          ? flowTemplate(dialog.builtinId, [], [], reviewClis, executors)
          : flowTemplate(track, [], [], reviewClis, executors);
        await api.templateSave({ projectId: project.id, scope, name: trimmed, description: description.trim(), definition });
      }
      setDialog(null); await onReload();
      toast(dialog.mode === "edit" ? `已更新${scopeLabel(dialog.template.scope)}「${trimmed}」。` : `已保存${scopeLabel(scope)}「${trimmed}」。`);
    } catch (cause) {
      setFormError(typeof cause === "string" ? cause : cause instanceof Error ? cause.message : String(cause));
    } finally { setBusy(false); }
  };

  const remove = async () => {
    if (!deleteTarget || busy) return;
    setBusy(true); setDeleteError("");
    try {
      await api.templateDelete(project.id, deleteTarget.id);
      const label = deleteTarget.name;
      setDeleteTarget(null); await onReload(); toast(`模板「${label}」已删除，已有任务不受影响。`);
    } catch (cause) {
      setDeleteError(typeof cause === "string" ? cause : cause instanceof Error ? cause.message : String(cause));
    } finally { setBusy(false); }
  };

  const row = (template: OrchestrationTemplateSummary) => <div className="orch213-tpl-line" key={template.id} data-template-id={template.id}>
    <div className="orch213-tpl-name"><b>{template.name}</b><span className={`orch213-scope-tag ${template.scope}`}>{template.scope === "global" ? "全局" : "项目"}</span><small>{template.description || "暂无说明"}</small></div>
    <span>{directionLabel(template.direction)}</span>
    <span>{template.scope === "global" ? "所有项目共享" : `仅 ${project.name}`}</span>
    <div className="orch213-tpl-actions"><button type="button" className="orch-btn" disabled={busy} onClick={() => openEdit(template)}>编辑</button><button type="button" className="orch-btn danger" disabled={busy} onClick={() => { setDeleteError(""); setDeleteTarget(template); }}>删除</button></div>
  </div>;

  return <section className="orch213-templates" aria-label="模板管理">
    <header className="orch213-templates-head">
      <div><h1>模板管理</h1><p>项目模板只在本项目可见可用；全局模板可在任一项目的模板管理中管理，修改影响后续选择，不回写已创建的任务。</p></div>
      <span className="orch-spacer" />
      <button type="button" className="orch-btn primary" onClick={openNew} disabled={busy}>＋ 新建模板</button>
    </header>
    {error && <div className="orch213-alert error" role="alert"><span>{error}</span><button type="button" className="orch-btn" onClick={() => void onReload()}>重试</button></div>}
    {loading && !templates.length && <p className="orch213-tpl-empty">正在读取模板…</p>}
    <section className="orch213-tpl-group" data-scope-group="project">
      <div className="orch213-tpl-group-head"><h2>项目模板</h2><small>仅 {project.name} 可见、可用、可管理</small></div>
      <div className="orch213-tpl-table">
        <div className="orch213-tpl-line head"><span>模板</span><span>起点</span><span>可见范围</span><span>操作</span></div>
        {projectTemplates.length ? projectTemplates.map(row) : <div className="orch213-tpl-empty">还没有项目模板。可以新建，或在任务行菜单选择「创建为模板」。</div>}
      </div>
    </section>
    <section className="orch213-tpl-group" data-scope-group="global">
      <div className="orch213-tpl-group-head"><h2>全局模板</h2><small>任一项目可管理同一份，变更对其他项目的后续选择生效</small></div>
      <div className="orch213-tpl-table">
        <div className="orch213-tpl-line head"><span>模板</span><span>起点</span><span>可见范围</span><span>操作</span></div>
        {globalTemplates.length ? globalTemplates.map(row) : <div className="orch213-tpl-empty">还没有全局模板。新建时把范围选为「全局模板」即可共享。</div>}
      </div>
    </section>
    <section className="orch213-tpl-group" data-scope-group="builtin">
      <div className="orch213-tpl-group-head"><h2>内置起点</h2><small>只读预设，保留为可选起点；不可直接改写</small></div>
      <div className="orch213-tpl-table">
        <div className="orch213-tpl-line head"><span>模板</span><span>起点</span><span>可见范围</span><span>操作</span></div>
        {builtins.map(builtin => <div className="orch213-tpl-line" key={builtin.id}>
          <div className="orch213-tpl-name"><b>{builtin.name}</b><span className="orch213-scope-tag">内置</span><small>{builtin.description}</small></div>
          <span>{builtin.id === "reverse" ? "逆向" : builtin.id === "refactor-assessment" ? "重构前分析" : "正向"}</span>
          <span>只读预设</span>
          <div className="orch213-tpl-actions"><button type="button" className="orch-btn" disabled={busy} onClick={() => openCopyBuiltin(builtin)}>另存为模板</button></div>
        </div>)}
      </div>
    </section>
    {dialog && <Modal title={dialog.mode === "edit" ? "编辑模板" : "新建模板"} width={560} onClose={() => { if (!busy) setDialog(null); }} footer={<><button type="button" className="orch-btn" disabled={busy} onClick={() => setDialog(null)}>取消</button><button type="button" className="orch-btn primary" disabled={busy} onClick={() => void save()}>{busy ? "正在保存…" : "保存模板"}</button></>}>
      <div className="orch-dialog-content orch143-create orch213-template-dialog">
        <div className="orch-field"><label htmlFor="orch213-tpl-name">模板名称</label><input id="orch213-tpl-name" aria-label="模板名称" autoFocus maxLength={100} disabled={busy} value={name} onChange={event => { setName(event.target.value); setFormError(""); }} /></div>
        <div className="orch-field"><label htmlFor="orch213-tpl-desc">说明（可选）</label><textarea id="orch213-tpl-desc" aria-label="模板说明" rows={3} maxLength={2000} disabled={busy} value={description} onChange={event => setDescription(event.target.value)} /></div>
        {dialog.mode === "edit" ? <p className="orch-note">适用范围：{scopeLabel(dialog.template.scope)}。{dialog.template.scope === "global" ? "任一项目都管理同一份，修改名称或说明后其他项目看到同一份更新。" : "仅当前项目可见、可用。"}</p> : <>
          <div className="orch-field"><label>适用范围</label><div className="orch213-scope-choice" role="radiogroup" aria-label="模板范围">
            {(["project", "global"] as TemplateScope[]).map(value => <label key={value} className={scope === value ? "on" : ""}><input type="radio" name="orch213-tpl-scope" value={value} checked={scope === value} disabled={busy} onChange={() => setScope(value)} />{value === "global" ? "全局模板" : "项目模板"}</label>)}
          </div><small>{scope === "global" ? "全局模板：所有项目可见、可用，有权限者可管理。" : "项目模板仅当前项目可见、可用。"}</small></div>
          {dialog.mode === "new" && <div className="orch-field"><label htmlFor="orch213-tpl-track">起点</label><select id="orch213-tpl-track" aria-label="模板起点" disabled={busy} value={track} onChange={event => setTrack(event.target.value as FlowTemplate)}>
            <option value="forward">正向开发</option><option value="reverse">逆向整理</option><option value="refactor-assessment">重构前重大问题分析</option>
          </select></div>}
          {dialog.mode === "copy-builtin" && <p className="orch-note">将以内置起点「{builtins.find(item => item.id === dialog.builtinId)?.name}」创建可编辑模板；内置预设本身保持不变。</p>}
        </>}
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
