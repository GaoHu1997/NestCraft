import { Icon } from "@/components/icons";
import { ProjectIconTile, IconPopover, IconPopoverTrigger, anchorOf } from "@/components/icon-tiles";
import type { ProjectIconAnchor } from "@/components/icon-tiles";
import { useCallback, useEffect, useRef, useState } from "react";
import * as api from "@/api";
import { useApp } from "@/store/app";
import { Confirm, Field, Modal, useToast } from "@/components/ui";
import "./projects.css";
import { requestLocate } from "@/modules/locate";
import { displayPath } from "@/utils/displayPath";

/** CR-072：负责人首字母圆（中文取首字，英文取首字母）。 */
function ownerInitial(owner: string): string {
  const t = owner.trim();
  return t ? t.slice(0, 1).toUpperCase() : "";
}

/** CR-158 / UI-CR158-v1：缩写形如 proj-<16位以上hex> 的自动生成长编号为 proj-<前6位>，完整 ID 保留在 title 与搜索中。 */
function formatShortProjectId(id: string): string {
  const m = /^proj-([0-9a-f]{16,})$/i.exec(id);
  return m ? `proj-${m[1].slice(0, 6).toLowerCase()}` : id;
}

function splitTags(raw: string): string[] {
  return raw.split(/[，,、\s]+/).map(s => s.trim()).filter(Boolean);
}

export function ProjectHome({ initialProjects }: { initialProjects?: api.Project[] } = {}) {
  const { openObject } = useApp();
  const toast = useToast();
  /* CR-163：父级已加载过项目列表时用它做首帧（stale-while-revalidate），
     切到「项目管理」不再先闪骨架屏再重拉一次。 */
  const [projects, setProjects] = useState<api.Project[]>(initialProjects ?? []);
  const [loading, setLoading] = useState(!initialProjects?.length);
  /* 首帧快照只影响「是否显示骨架屏」，不参与 reload 依赖，避免父级刷新触发循环。 */
  const initialProjectsRef = useRef(initialProjects);
  const [error, setError] = useState<string | null>(null);
  const [createOpen, setCreateOpen] = useState(false);
  const [editTarget, setEditTarget] = useState<api.Project | null>(null);
  const [delTarget, setDelTarget] = useState<api.Project | null>(null);
  // CR-070：卡片图标悬浮层目标；CR-073：记录锚点矩形，悬浮层就近定位并限高。
  const [iconTarget, setIconTarget] = useState<{ project: api.Project; anchor: ProjectIconAnchor | null } | null>(null);
  const [filter, setFilter] = useState<"all" | "code" | "work">("all");
  const [keyword, setKeyword] = useState("");

  const reload = useCallback(async () => {
    if (!initialProjectsRef.current?.length) setLoading(true);
    setError(null);
    try {
      setProjects(await api.listProjects());
    } catch (e) {
      setError(String(e));
    } finally {
      setLoading(false);
    }
  }, []);

  // CR-070：悬浮层保存（成对传入；null=清空回类型默认）。
  const saveIcon = useCallback(async (target: api.Project, icon: string | null, color: string | null) => {
    try {
      await api.updateProject(target.id, target.name, target.rootUri, icon, color);
      window.dispatchEvent(new CustomEvent("app:projects-changed"));
      setIconTarget(null);
      void reload();
    } catch (e) {
      toast(String(e), "err");
      setIconTarget(null);
    }
  }, [reload, toast]);

  useEffect(() => { void reload(); }, [reload]);
  /* CR-196：工作区「新增项目」等其它入口创建/删除项目后同步刷新（本入口创建时由 onSaved 直接 reload，这里保留一致的刷新链路）。 */
  useEffect(() => {
    const onProjectsChanged = () => { void reload(); };
    window.addEventListener("app:projects-changed", onProjectsChanged);
    return () => window.removeEventListener("app:projects-changed", onProjectsChanged);
  }, [reload]);
  /* CR-054 / AC-STORY-071-01：两类项目新建窗口打开时都默认进入「工作台」。 */
  const openProject = (p: api.Project) => openObject({ page: "project", projectId: p.id, tab: "workbench" });
  const openCodeProject = (p: api.Project) => {
    void api.fsListDir(p.rootUri, "").then(entries => {
      if (!entries.length) { openProject(p); return; }
      requestLocate({ kind: "orchestration", projectId: p.id, direction: "reverse" });
      openObject({ page: "project", projectId: p.id, tab: "tasks" });
    }).catch(() => {
      toast("目录元数据不可读；项目绑定已保留，未读取源码或发送模型。", "err");
      openProject(p);
    });
  };
  const q = keyword.trim().toLowerCase();
  // CR-072：搜索范围含名称/编号/负责人/描述/标签/目录。
  const shown = projects.filter(p => (filter === "all" || p.kind === filter) && (!q ||
    `${p.name} ${p.id} ${p.owner} ${p.description} ${p.tags.join(" ")} ${p.rootUri}`.toLowerCase().includes(q)));

  const countAll = projects.length;
  const countCode = projects.filter(p => p.kind === "code").length;
  const countWork = projects.filter(p => p.kind === "work").length;
  const runningTotal = shown.reduce((sum, p) => sum + (p.runningCount > 0 ? p.runningCount : 0), 0);
  const isFiltered = filter !== "all" || q.length > 0;
  const summaryText = loading
    ? "正在读取…"
    : isFiltered
      ? `显示 ${shown.length} / ${countAll} 个项目`
      : `${countAll} 个项目`;

  return (
    <div className="pagebody project-home c158-projects-page" data-ui-version="UI-CR158-v1">
      <div className="project-page-head c158-head">
        <div className="titles">
          <h1>项目管理</h1>
          <p className="page-sub small muted">单击卡片或「打开」进入项目工作台；点击左侧图标砖可更换配色与图标，点击右侧编辑修改项目信息。</p>
        </div>
        <div className="c158-head-actions">
          <button type="button" className="btn primary" onClick={() => setCreateOpen(true)}><Icon name="plus" size={14} /> 新建项目</button>
        </div>
      </div>

      <div className="project-toolbar c158-toolbar">
        <div className="c158-seg" role="group" aria-label="项目分类">
          {([
            ["all", "全部", countAll],
            ["code", "编码", countCode],
            ["work", "办公", countWork],
          ] as const).map(([kind, label, n]) => (
            <button key={kind} type="button" aria-pressed={filter === kind} onClick={() => setFilter(kind)}>
              {label}<span className="c158-seg-n">{n}</span>
            </button>
          ))}
        </div>
        <label className="c158-search">
          <Icon name="search" size={14} />
          <input
            aria-label="搜索项目"
            placeholder="搜索项目、负责人或标签"
            value={keyword}
            onChange={e => setKeyword(e.target.value)}
          />
          {q ? (
            <button
              type="button"
              className="c158-search-clear"
              aria-label="清除搜索"
              title="清除搜索"
              onClick={e => { e.preventDefault(); setKeyword(""); }}
            >
              <Icon name="x" size={12} />
            </button>
          ) : null}
        </label>
        <div className="c158-summary">
          {!loading && !error && runningTotal > 0 && (
            <span className="c158-run-pill"><i className="c158-pulse" aria-hidden="true" />{runningTotal} 个运行中</span>
          )}
          <span>{summaryText}</span>
        </div>
      </div>

      {loading ? (
        <div className="proj-grid" aria-busy="true" aria-label="正在加载项目列表">
          {Array.from({ length: 6 }, (_, idx) => (
            <div key={idx} className="c158-skel-card" aria-hidden="true">
              <div className="c158-skel-head">
                <span className="c158-skel-bar c158-skel-tile" />
                <div className="c158-skel-titles">
                  <span className="c158-skel-bar" style={{ width: "68%", height: 14 }} />
                  <span className="c158-skel-bar" style={{ width: "42%", height: 11 }} />
                </div>
              </div>
              <div className="c158-skel-body">
                <span className="c158-skel-bar" style={{ width: "90%", height: 12 }} />
                <span className="c158-skel-bar" style={{ width: "56%", height: 12 }} />
              </div>
              <span className="c158-skel-bar" style={{ width: "100%", height: 28, borderRadius: 7 }} />
              <div className="c158-skel-foot">
                <span className="c158-skel-bar" style={{ width: "48%", height: 14 }} />
                <span className="c158-skel-bar" style={{ width: 52, height: 24, borderRadius: 6 }} />
              </div>
            </div>
          ))}
        </div>
      ) : error ? (
        <div className="c158-state-card" role="alert">
          <span className="c158-state-ico err"><Icon name="alert" size={20} /></span>
          <b>读取项目失败</b>
          <p>{error}</p>
          <div className="c158-state-acts">
            <button type="button" className="btn primary" onClick={() => void reload()}><Icon name="refresh" size={14} /> 重试</button>
          </div>
        </div>
      ) : projects.length === 0 ? (
        <div className="c158-state-card">
          <span className="c158-state-ico"><Icon name="folder" size={20} /></span>
          <b>还没有项目</b>
          <p>选择本机目录创建编码或办公项目；卡片将统一展示需求进度、运行状态与负责人。</p>
          <div className="c158-state-acts">
            <button type="button" className="btn primary" onClick={() => setCreateOpen(true)}><Icon name="plus" size={14} /> 新建项目</button>
          </div>
        </div>
      ) : shown.length === 0 ? (
        <div className="c158-state-card">
          <span className="c158-state-ico"><Icon name="search" size={20} /></span>
          <b>没有匹配的项目</b>
          <p>当前筛选条件下未找到结果，可尝试更换关键词或重置分类筛选。</p>
          <div className="c158-state-acts">
            <button type="button" className="btn" onClick={() => { setFilter("all"); setKeyword(""); }}>清空筛选条件</button>
          </div>
        </div>
      ) : (
        <div className="proj-grid">
          {shown.map(p => {
            const pct = p.storyTotal > 0 ? Math.min(100, Math.round(p.storyDone / p.storyTotal * 100)) : 0;
            const isDone = p.storyTotal > 0 && p.storyDone >= p.storyTotal;
            const isZero = p.storyTotal === 0;
            const descText = p.description?.trim() ?? "";
            const hasDesc = descText.length > 0;
            const cleanTags = (p.tags ?? []).map(t => t.trim()).filter(Boolean);
            const maxVisibleTags = p.runningCount > 0 ? 2 : 3;
            const visibleTags = cleanTags.slice(0, maxVisibleTags);
            const restTags = cleanTags.slice(maxVisibleTags);
            const hasTags = p.runningCount > 0 || cleanTags.length > 0;
            const bodyCls = hasDesc && hasTags ? "has-both" : (!hasDesc && !hasTags ? "is-bare" : "has-single");
            const ownerName = (p.owner ?? "").trim();
            const hasOwner = ownerName.length > 0;
            const updatedText = `更新于 ${new Date(p.updatedAt).toLocaleDateString()}`;

            return <article key={p.id} className="card proj-card" tabIndex={0} aria-label={`打开项目 ${p.name}`}
              onClick={() => openProject(p)}
              onDoubleClick={() => openProject(p)}
              onKeyDown={e => { if (e.target === e.currentTarget && (e.key === "Enter" || e.key === " ")) { e.preventDefault(); openProject(p); } }}>
              <div className="proj-card-h">
                <IconPopoverTrigger title="选择项目图标与颜色" onOpen={() => setIconTarget({ project: p, anchor: anchorOf(document.querySelector(`[data-icon-trigger="${p.id}"]`)) })}>
                  <span data-icon-trigger={p.id}><ProjectIconTile project={p} size={36} /></span>
                </IconPopoverTrigger>
                <div className="proj-card-t">
                  <b className="ellipsis" title={p.name}>{p.name}</b>
                  <div className="c158-submeta">
                    <span className={`c158-kind ${p.kind === "work" ? "work" : "code"}`}>{p.kind === "work" ? "办公" : "编码"}</span>
                    <span className="c158-dot" aria-hidden="true">·</span>
                    <span className="c158-id" title={p.id}>{formatShortProjectId(p.id)}</span>
                  </div>
                </div>
                <button type="button" className="c158-edit-btn" aria-label={`编辑项目 ${p.name}`} title="编辑项目" onClick={e => { e.stopPropagation(); setEditTarget(p); }}>
                  <Icon name="edit" size={14} />
                </button>
              </div>

              <div className={`c158-card-body ${bodyCls}`}>
                {hasDesc && <p className="proj-card-desc" title={p.description}>{p.description}</p>}
                {hasTags && (
                  <div className="proj-card-tags">
                    {p.runningCount > 0 && <span className="tag blue c158-tag-run"><i className="c158-pulse" aria-hidden="true" />{p.runningCount} 个运行</span>}
                    {visibleTags.map(t => <span key={t} className="tag" title={t}>{t}</span>)}
                    {restTags.length > 0 && <span className="tag c158-tag-more" title={`其余标签：${restTags.join("、")}`}>+{restTags.length}</span>}
                  </div>
                )}
              </div>

              <div className={`proj-progress c158-progress${isDone ? " is-done" : ""}${isZero ? " is-zero" : ""}`}>
                <span className="c158-progress-lbl">需求进度</span>
                <div className="proj-bar" aria-hidden="true"><i style={{ width: `${pct}%` }} /></div>
                <span className="num">{p.storyDone}/{p.storyTotal}</span>
              </div>

              <div className="proj-card-f">
                <div className="c158-foot-meta">
                  <span className={`proj-owner c158-owner${hasOwner ? "" : " is-unassigned"}`} title={hasOwner ? `负责人：${ownerName}` : "未分配负责人"}>
                    <span className="av c158-owner-av" aria-hidden="true">{hasOwner ? ownerInitial(ownerName) : <Icon name="user" size={11} />}</span>
                    <span className="c158-owner-name">{hasOwner ? ownerName : "未分配负责人"}</span>
                  </span>
                  <span className="c158-dot" aria-hidden="true">·</span>
                  <span className="c158-updated" title={updatedText}>{updatedText}</span>
                </div>
                <button type="button" className="c158-open-btn" onClick={e => { e.stopPropagation(); openProject(p); }}>打开</button>
              </div>
            </article>;
          })}
        </div>
      )}
      <div className="project-page-foot c158-foot"><span>项目数据来自本机工作台，不读取目录内容</span><span>共 {projects.length} 个项目</span></div>
      {createOpen && <ProjectFormModal onClose={() => setCreateOpen(false)} onSaved={p => { setCreateOpen(false); void reload(); if (p.kind === "code") openCodeProject(p); else openProject(p); }} />}
      {editTarget && <ProjectFormModal project={editTarget} onClose={() => setEditTarget(null)} onSaved={() => { setEditTarget(null); void reload(); }} onRequestDelete={p => { setEditTarget(null); setDelTarget(p); }} onIconChanged={p => { setEditTarget(p); void reload(); }} />}
      {delTarget && <Confirm title="删除项目" message={`确定删除项目「${delTarget.name}」？\n仅移除工作台内的项目记录与索引，不删除磁盘目录内容。`} danger onCancel={() => setDelTarget(null)} onOk={async () => {
        try { await api.deleteProject(delTarget.id); toast("已删除"); setDelTarget(null); void reload(); } catch (e) { toast(String(e), "err"); }
      }} />}
      {iconTarget && <IconPopover open title={iconTarget.project.name} kind="project"
        icon={iconTarget.project.icon} color={iconTarget.project.iconColor} anchor={iconTarget.anchor}
        onClose={() => setIconTarget(null)}
        onSave={(icon, color) => void saveIcon(iconTarget.project, icon, color)} />}
    </div>
  );
}

export function ProjectFormModal({ project, onClose, onSaved, onRequestDelete, onIconChanged, successToast, notice }: {
  project?: api.Project;
  onClose: () => void;
  onSaved: (p: api.Project) => void;
  onRequestDelete?: (p: api.Project) => void;
  /** CR-073：弹窗内改图标后回传最新项目，父级刷新卡片与侧栏。 */
  onIconChanged?: (p: api.Project) => void;
  /** CR-196：复用本表单时自定义创建成功提示；缺省保持「项目已创建」。 */
  successToast?: (saved: api.Project) => string;
  /** CR-196：复用本表单时的顶部说明（仅工作区新增项目传入）。 */
  notice?: string;
}) {
  const toast = useToast();
  const [name, setName] = useState(project?.name ?? "");
  const [projectId, setProjectId] = useState("");
  const [kind, setKind] = useState<"code" | "work">(project?.kind ?? "code");
  const [rootUri, setRootUri] = useState(project?.rootUri ?? "");
  const [owner, setOwner] = useState(project?.owner ?? "");
  const [description, setDescription] = useState(project?.description ?? "");
  const [tagsText, setTagsText] = useState((project?.tags ?? []).join("、"));
  const [busy, setBusy] = useState(false);
  const [picking, setPicking] = useState(false);
  /* CR-073：弹窗内图标悬浮层——名称行图标砖为入口，保存后立即回显新图标。 */
  const [iconAnchor, setIconAnchor] = useState<ProjectIconAnchor | null>(null);
  const [liveIcon, setLiveIcon] = useState<{ icon: string | null; color: string | null } | null>(null);
  const tileRef = useRef<HTMLButtonElement>(null);
  const pick = async () => {
    setPicking(true);
    try { const path = await api.pickProjectDirectory(); if (path) setRootUri(path); } catch (e) { toast(String(e), "err"); } finally { setPicking(false); }
  };
  /** CR-073：图标砖保存（成对写入），成功后同步弹窗内与列表卡片。 */
  const saveDialogIcon = async (icon: string | null, color: string | null) => {
    if (!project) return;
    try {
      await api.updateProject(project.id, project.name, undefined, icon, color);
      setLiveIcon({ icon, color });
      setIconAnchor(null);
      window.dispatchEvent(new CustomEvent("app:projects-changed"));
      onIconChanged?.({ ...project, icon, iconColor: color });
      toast("图标已保存");
    } catch (e) {
      setIconAnchor(null);
      toast(String(e), "err");
    }
  };
  const shownProject: Pick<api.Project, "icon" | "kind" | "iconColor"> = liveIcon
    ? { icon: liveIcon.icon, iconColor: liveIcon.color, kind }
    : { icon: project?.icon ?? null, iconColor: project?.iconColor ?? null, kind };
  const submit = async () => {
    if (!name.trim()) return toast("项目名称不能为空", "warn");
    if (!rootUri.trim()) return toast("必须选择项目目录", "warn");
    setBusy(true);
    try {
      const tags = splitTags(tagsText);
      const saved = project
        ? await api.updateProject(project.id, name.trim(), rootUri, undefined, undefined, owner.trim(), description.trim(), tags)
        : await api.createProject(name.trim(), kind, rootUri, owner.trim(), description.trim(), tags, projectId.trim() || undefined);
      toast(project ? "项目已保存" : (successToast?.(saved) ?? "项目已创建"));
      onSaved(saved);
      // 卡片、侧栏、授权弹窗三处同步：App 监听该事件统一刷新。
      window.dispatchEvent(new CustomEvent("app:projects-changed"));
    } catch (e) { toast(String(e), "err"); } finally { setBusy(false); }
  };
  return <Modal title={project ? "编辑项目" : "新建项目"} onClose={() => { if (!busy && !picking) onClose(); }} width={620}
    footer={<>{project && onRequestDelete ? <button className="btn danger" disabled={busy || picking} onClick={() => onRequestDelete(project)}>删除项目</button> : null}<span className="grow" /><button className="btn" disabled={busy || picking} onClick={onClose}>取消</button><button className="btn primary" disabled={busy || picking} onClick={submit}>{busy ? "保存中…" : project ? "保存" : "创建项目"}</button></>}>
    <div className="project-form-grid">
      {notice && <div className="project-form-note">{notice}</div>}
      {/* CR-073：项目名称与图标砖同一行；图标砖可点击直接改（无成员字段）。 */}
      <Field label="项目名称">
        <div className="project-name-row">
          {project
            ? <button type="button" ref={tileRef} className="project-name-tile" title="点击修改图标与颜色" aria-label="点击修改项目图标与颜色"
                onClick={() => setIconAnchor(anchorOf(tileRef.current))}>
                <ProjectIconTile project={shownProject} size={36} />
              </button>
            : <span className="project-name-tile"><ProjectIconTile project={{ icon: null, iconColor: null, kind }} size={36} /></span>}
          <input className="input" value={name} onChange={e => setName(e.target.value)} disabled={busy} placeholder="例如：活动签到" />
          {!project && <span className="caption">创建后可修改图标</span>}
        </div>
      </Field>
      <div className="form-two">
        <Field label={project ? "项目标识" : "项目标识（可选）"} hint={!project ? "1～64 位字母、数字、- 或 _，字母或数字开头；留空自动生成，创建后不可修改。" : undefined}>
          <input className="input" value={project?.id ?? projectId} onChange={e => setProjectId(e.target.value)} readOnly={!!project} disabled={busy} maxLength={64} placeholder={project ? undefined : "留空则自动生成"} />
        </Field>
        <Field label="类型"><select className="input" value={kind} disabled={!!project || busy} onChange={e => setKind(e.target.value as "code" | "work")}><option value="code">编码项目</option><option value="work">办公项目</option></select></Field>
      </div>
      <Field label="负责人"><input className="input" value={owner} onChange={e => setOwner(e.target.value)} disabled={busy} placeholder="填写负责人" /></Field>
      <Field label="项目描述"><textarea className="textarea" rows={3} value={description} onChange={e => setDescription(e.target.value)} disabled={busy} placeholder="一句话说明项目目标" /></Field>
      <Field label="项目标签" hint="用顿号或逗号分隔，例如：核心、基础设施、研究"><input className="input" value={tagsText} onChange={e => setTagsText(e.target.value)} disabled={busy} placeholder="核心、研究" /></Field>
      <Field label="本地目录" hint="从本机目录选择；取消选择后保留当前表单。">
        <div className="input-with-btn"><input className="input mono" value={displayPath(rootUri)} title={displayPath(rootUri)} placeholder="尚未选择" readOnly /><button className="btn" type="button" disabled={busy || picking} onClick={pick}>{picking ? "选择中…" : "浏览…"}</button></div>
      </Field>
    </div>
    {iconAnchor && project && <IconPopover open title={project.name} kind="project"
      icon={liveIcon ? liveIcon.icon : project.icon} color={liveIcon ? liveIcon.color : project.iconColor}
      anchor={iconAnchor}
      host={tileRef.current?.closest("dialog") ?? null}
      onClose={() => setIconAnchor(null)}
      onSave={(icon, color) => void saveDialogIcon(icon, color)} />}
  </Modal>;
}
