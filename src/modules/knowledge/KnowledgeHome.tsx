import { Icon } from "@/components/icons";
import { LibraryIconTile, ProjectIconTile, IconPopover, IconPopoverTrigger, anchorOf, libraryIconColor, type ProjectIconAnchor } from "@/components/icon-tiles";
import { useCallback, useEffect, useRef, useState } from "react";
import * as api from "@/api";
import type { KnowledgeLibrary, LibraryGrant, Project } from "@/api";
import { Confirm, Field, Modal, useToast } from "@/components/ui";
import { useApp } from "@/store/app";
import { MemoryPane } from "@/modules/memory/MemoryPane";
import "./knowledge.css";

function errText(e: unknown): string {
  return e instanceof Error ? e.message : String(e);
}

function isCardInteractiveTarget(target: EventTarget | null): boolean {
  return target instanceof Element && !!target.closest("button, a, input, select, textarea, summary, details, [role='menu']");
}

type KbFilter = "all" | "granted" | "private" | "disabled";

/** BUG-013 / UI-CR036-v4：库卡片与按库管理项目多选授权；权限仍由原 IPC 判定。
    FEAT-026 / STORY-109：知识库页新增「记忆」页签，挂载个人记忆管理界面。
    CR-159 / UI-CR159-KB-v1：知识库典藏书册卷宗重设计与 172px 定高卡片统一。 */
export function Home() {
  const [section, setSection] = useState<"libraries" | "memory">("libraries");
  return (
    <div className="kb-page">
      <div className="kb-page-tabs c159-kb-tabs" role="tablist" aria-label="知识库页面">
        <button type="button" className="c159-kb-tab" role="tab" aria-selected={section === "libraries"} onClick={() => setSection("libraries")}>
          <Icon name="bookOpen" size={14} />知识库
        </button>
        <button type="button" className="c159-kb-tab" role="tab" aria-selected={section === "memory"} onClick={() => setSection("memory")}>
          <Icon name="sparkles" size={14} />记忆
        </button>
      </div>
      <div className="kb-page-body">
        {section === "libraries" ? <HomeView /> : <MemoryPane />}
      </div>
    </div>
  );
}

function HomeView() {
  const { openObject } = useApp();
  const toast = useToast();
  const [libs, setLibs] = useState<KnowledgeLibrary[] | null>(null);
  const [loadError, setLoadError] = useState<string | null>(null);
  const [grants, setGrants] = useState<LibraryGrant[] | null>(null);
  const [grantError, setGrantError] = useState<string | null>(null);
  const [createOpen, setCreateOpen] = useState(false);
  const [grantTarget, setGrantTarget] = useState<KnowledgeLibrary | null>(null);
  // CR-051 / CR-070 / CR-073：卡片图标悬浮层目标与就近触发锚点。
  const [iconTarget, setIconTarget] = useState<{ library: KnowledgeLibrary; anchor: ProjectIconAnchor | null } | null>(null);
  const [delTarget, setDelTarget] = useState<KnowledgeLibrary | null>(null);
  // CR-072：编辑知识库信息（负责人/描述/名称）。
  const [metaTarget, setMetaTarget] = useState<KnowledgeLibrary | null>(null);
  const [projects, setProjects] = useState<Project[]>([]);
  const [filter, setFilter] = useState<KbFilter>("all");
  const [keyword, setKeyword] = useState("");
  const loadSeq = useRef(0);

  const reloadGrants = useCallback(async () => {
    try {
      setGrants(await api.kbGrants());
      setGrantError(null);
    } catch (e) {
      setGrants(null);
      setGrantError(errText(e));
    }
  }, []);

  const reload = useCallback(async () => {
    const seq = ++loadSeq.current;
    try {
      const rows = await api.kbList();
      if (seq !== loadSeq.current) return;
      setLibs(rows);
      setLoadError(null);
    } catch (e) {
      if (seq !== loadSeq.current) return;
      setLoadError(errText(e));
    }
  }, []);

  useEffect(() => {
    void reload();
    void reloadGrants();
    return () => { loadSeq.current += 1; };
  }, [reload, reloadGrants]);
  // CR-072：项目名映射（授权标签展示）。
  useEffect(() => { api.listProjects().then(setProjects).catch(() => {}); }, []);

  const doDelete = async () => {
    const t = delTarget;
    if (!t) return;
    setDelTarget(null);
    try {
      await api.kbDelete(t.id);
      toast("知识库已删除，本地原件保留");
      void reload();
      void reloadGrants();
    } catch (e) {
      toast("删除失败：" + errText(e), "err");
    }
  };

  // CR-070：知识库图标悬浮层保存（成对写入；null=清空回来源默认/默认青绿）。
  const saveIcon = async (target: KnowledgeLibrary, icon: string | null, color: string | null) => {
    try {
      await api.kbSetAppearance(target.id, icon, color);
      toast("知识库图标已保存" + (icon ? `：${icon}` : "（回来源默认）"));
    } catch (e) {
      toast("保存失败：" + errText(e), "err");
    } finally {
      setIconTarget(null);
      void reload();
    }
  };

  const allowedProjectsOf = useCallback(
    (lib: KnowledgeLibrary): LibraryGrant[] =>
      grants?.filter((g) => g.libraryId === lib.id && g.projectId && g.readAllowed) ?? [],
    [grants],
  );
  const projectName = useCallback(
    (id: string) => projects.find((p) => p.id === id)?.name ?? id,
    [projects],
  );

  const allLibs = libs ?? [];
  const cntAll = allLibs.length;
  const cntGranted = allLibs.filter((lib) => lib.enabled && allowedProjectsOf(lib).length > 0).length;
  const cntPrivate = allLibs.filter((lib) => lib.enabled && allowedProjectsOf(lib).length === 0).length;
  const cntDisabled = allLibs.filter((lib) => !lib.enabled).length;
  const totalDocs = allLibs.reduce((sum, lib) => sum + lib.noteCount, 0);
  const q = keyword.trim().toLowerCase();

  const shown = allLibs.filter((lib) => {
    const allowed = allowedProjectsOf(lib);
    if (filter === "granted" && !(lib.enabled && allowed.length > 0)) return false;
    if (filter === "private" && !(lib.enabled && allowed.length === 0)) return false;
    if (filter === "disabled" && lib.enabled) return false;
    if (!q) return true;
    const grantNames = allowed.map((g) => projectName(g.projectId as string)).join(" ");
    const hay = `${lib.name || ""} ${lib.description || ""} ${lib.owner || ""} ${grantNames}`.toLowerCase();
    return hay.includes(q);
  });

  const segments: ReadonlyArray<{ key: KbFilter; label: string; count: number }> = [
    { key: "all", label: "全部馆藏", count: cntAll },
    { key: "granted", label: "已授权项目", count: cntGranted },
    { key: "private", label: "仅本人", count: cntPrivate },
    { key: "disabled", label: "已停用", count: cntDisabled },
  ];

  return (
    <div className="kb-home c159-kb-page" data-ui-version="UI-CR159-KB-v1">
      <div className="kb-head c159-kb-head">
        <div className="titles grow">
          <h1 className="page-title">知识库</h1>
          <p className="page-sub">本地多格式文件为权威原件；按项目授予只读检索权后，AI 方可引用有界片段。双击书册卡片进入阅读器。</p>
        </div>
        <div className="row kb-page-actions page-actions">
          <button type="button" className="btn primary" onClick={() => setCreateOpen(true)}><Icon name="plus" size={14} /> 新建知识库</button>
        </div>
      </div>

      {libs && libs.length > 0 && !loadError && (
        <div className="c159-kb-toolbar">
          <div className="c159-kb-seg" role="group" aria-label="馆藏状态筛选">
            {segments.map((seg) => (
              <button
                key={seg.key}
                type="button"
                aria-pressed={filter === seg.key}
                onClick={() => setFilter(seg.key)}
              >
                {seg.label}<span className="c159-seg-n">{seg.count}</span>
              </button>
            ))}
          </div>

          <label className="c159-search">
            <Icon name="search" size={14} />
            <input
              aria-label="搜索知识库"
              placeholder="搜索馆藏名称、主题、维护人或授权项目"
              value={keyword}
              onChange={(e) => setKeyword(e.target.value)}
            />
            {q ? (
              <button
                type="button"
                className="c159-search-clear"
                aria-label="清除搜索"
                title="清除搜索"
                onClick={(e) => { e.preventDefault(); setKeyword(""); }}
              >
                <Icon name="x" size={12} />
              </button>
            ) : null}
          </label>

          <span className="c159-kb-total-pill">
            <Icon name="library" size={14} />{libs.length} 个馆藏库 · {totalDocs} 篇原件
          </span>
        </div>
      )}

      {loadError ? (
        <div className="c159-state-card" role="alert">
          <span className="c159-state-ico err"><Icon name="alert" size={20} /></span>
          <b>知识库馆藏列表加载失败</b>
          <p>{loadError}</p>
          <div className="c159-state-acts">
            <button type="button" className="btn primary" onClick={() => { void reload(); void reloadGrants(); }}>
              <Icon name="refresh" size={14} /> 重试加载
            </button>
          </div>
        </div>
      ) : libs === null ? (
        <div className="kb-cards kb-list" aria-busy="true" aria-label="知识库加载中">
          {[0, 1, 2, 3].map((i) => (
            <div key={i} className="c159-kb-skel" aria-hidden="true">
              <div className="c159-kb-skel-top">
                <span className="c159-shimmer c159-kb-skel-tile" />
                <div className="c159-kb-skel-titles">
                  <span className="c159-shimmer" style={{ width: "52%", height: 15 }} />
                  <span className="c159-shimmer" style={{ width: "82%", height: 12 }} />
                </div>
                <span className="c159-shimmer c159-kb-skel-stamp" />
              </div>
              <span className="c159-shimmer" style={{ width: "100%", height: 34, borderRadius: 7 }} />
              <div className="c159-kb-skel-foot">
                <span className="c159-shimmer" style={{ width: "44%", height: 14 }} />
                <span className="c159-shimmer" style={{ width: 136, height: 26, borderRadius: 6 }} />
              </div>
            </div>
          ))}
        </div>
      ) : libs.length === 0 ? (
        <div className="c159-state-card">
          <span className="c159-state-ico"><Icon name="bookOpen" size={20} /></span>
          <b>还没有知识库馆藏</b>
          <p>新建后将绑定本机明文文件夹；拷入 Markdown、Office 或 PDF 原件会自动建立全文索引与知识图谱。</p>
          <div className="c159-state-acts">
            <button type="button" className="btn primary" onClick={() => setCreateOpen(true)}>
              <Icon name="plus" size={14} /> 新建知识库
            </button>
          </div>
        </div>
      ) : shown.length === 0 ? (
        <div className="c159-state-card">
          <span className="c159-state-ico"><Icon name="search" size={20} /></span>
          <b>没有匹配的知识库</b>
          <p>未找到符合当前授权状态或关键词的馆藏卷宗。</p>
          <div className="c159-state-acts">
            <button type="button" className="btn" onClick={() => { setFilter("all"); setKeyword(""); }}>清空筛选条件</button>
          </div>
        </div>
      ) : (
        <div className="kb-cards kb-list">
          {shown.map((lib) => {
            const allowed = allowedProjectsOf(lib);
            const colorId = libraryIconColor(lib);
            const descText = lib.description?.trim() ?? "";
            const hasDesc = descText.length > 0;
            const sourceLabel = lib.sourceKind === "connector" ? "多源连接" : "本地原件目录";
            const ownerText = (lib.owner ?? "").trim();
            const metaText = `${sourceLabel}${ownerText ? ` · ${ownerText}` : ""}`;
            const visibleGrants = allowed.slice(0, 3);
            const restGrants = allowed.slice(3);

            return (
              <article
                key={lib.id}
                className={`card kb-card c159-spine-${colorId}${lib.enabled ? "" : " is-disabled"}`}
                title="双击进入知识库"
                onDoubleClick={(event) => {
                  if (!isCardInteractiveTarget(event.target)) openObject({ page: "knowledge-lib", libId: lib.id });
                }}
              >
                <div className="kb-card-top c159-kb-top">
                  <IconPopoverTrigger
                    title="选择知识库图标与颜色"
                    onOpen={() => setIconTarget({ library: lib, anchor: anchorOf(document.querySelector(`[data-kb-icon-trigger="${lib.id}"]`)) })}
                  >
                    <span data-kb-icon-trigger={lib.id}><LibraryIconTile library={lib} /></span>
                  </IconPopoverTrigger>
                  <div className="kb-main c159-kb-title-col">
                    <div className="kb-card-title c159-kb-title-row">
                      <b className="ellipsis" title={lib.name}>{lib.name}</b>
                    </div>
                    <p
                      className={`c159-kb-desc${hasDesc ? "" : " is-empty"}`}
                      title={hasDesc ? descText : "双击卡片空白处打开阅读与目录管理"}
                    >
                      {hasDesc ? descText : "本地多格式原件馆藏，支持全文、引用与卡片索引"}
                    </p>
                  </div>
                  <div className="c159-kb-stamp" aria-label="馆藏篇数与索引版本">
                    <span className="c159-kb-stamp-num">{lib.noteCount} <small>篇</small></span>
                    <span className="c159-kb-stamp-rev">索引 v{lib.revision}</span>
                  </div>
                </div>

                <div className="c159-kb-grant-band">
                  <span className="c159-kb-grant-lbl"><Icon name="shield" size={14} />AI 授权</span>
                  <div className="c159-kb-grant-chips">
                    {!lib.enabled ? (
                      <span className="tag">库已停用 · 暂停 AI 检索</span>
                    ) : grants === null ? (
                      <span className="tag">{grantError ? "授权状态未知" : "授权加载中…"}</span>
                    ) : allowed.length === 0 ? (
                      <span className="tag">仅本人可读（未授权项目）</span>
                    ) : (
                      <>
                        {visibleGrants.map((g) => {
                          const nm = projectName(g.projectId as string);
                          return (
                            <span key={g.projectId} className="tag blue" title={`已授权只读检索：${nm}`}>
                              {nm}
                            </span>
                          );
                        })}
                        {restGrants.length > 0 && (
                          <span
                            className="tag c159-more"
                            title={`其余授权项目：${restGrants.map((g) => projectName(g.projectId as string)).join("、")}`}
                          >
                            +{restGrants.length}
                          </span>
                        )}
                      </>
                    )}
                  </div>
                </div>

                <div className="kb-card-foot c159-kb-foot">
                  <div className="c159-kb-meta">
                    <span className={`c159-kb-state${lib.enabled ? "" : " off"}`}>{lib.enabled ? "已启用" : "已停用"}</span>
                    <span aria-hidden="true">·</span>
                    <span className="c159-kb-meta-text" title={metaText}>{metaText}</span>
                  </div>
                  <div className="kb-card-actions" onDoubleClick={(event) => event.stopPropagation()}>
                    <button type="button" className="btn sm" onClick={() => setGrantTarget(lib)}>授权</button>
                    <button type="button" className="btn sm primary" onClick={() => openObject({ page: "knowledge-lib", libId: lib.id })}>进入</button>
                    <details className="kb-card-more">
                      <summary className="icon-btn" aria-label="更多操作" title="更多操作"><Icon name="more" size={14} /></summary>
                      <div className="kb-card-menu" role="menu">
                        <button type="button" role="menuitem" onClick={(event) => { event.currentTarget.closest("details")?.removeAttribute("open"); setMetaTarget(lib); }}><Icon name="edit" size={14} />编辑</button>
                        <button type="button" role="menuitem" className="danger" onClick={(event) => { event.currentTarget.closest("details")?.removeAttribute("open"); setDelTarget(lib); }}><Icon name="trash" size={14} />删除</button>
                      </div>
                    </details>
                  </div>
                </div>
              </article>
            );
          })}
        </div>
      )}

      <div className="kb-page-foot c159-foot">
        <span>本地明文目录权威存储 · 缺少项目授权记录时默认拒绝 AI 读取</span>
        <span>{libs ? `${libs.length} 个库 · ${totalDocs} 篇原件` : "统计未知"}</span>
      </div>
      {metaTarget && <MetaDialog library={metaTarget} onClose={() => setMetaTarget(null)} onSaved={() => { void reload(); }} />}
      {createOpen && <CreateDialog onClose={() => setCreateOpen(false)} onCreated={() => { void reload(); void reloadGrants(); }} />}
      {iconTarget && (
        <IconPopover
          open
          title={iconTarget.library.name}
          kind="kb"
          icon={iconTarget.library.icon}
          color={iconTarget.library.iconColor}
          anchor={iconTarget.anchor}
          onClose={() => setIconTarget(null)}
          onSave={(icon, color) => void saveIcon(iconTarget.library, icon, color)}
        />
      )}
      {grantTarget && <GrantDialog library={grantTarget} onClose={() => setGrantTarget(null)} onSaved={() => void reloadGrants()} />}
      {delTarget && <div className="kb-dialog kb-confirm kb-dialog-fit"><Confirm title="删除知识库" message={`确定删除知识库「${delTarget.name}」？\n将移除该库及其索引记录；本地目录中的文件不受影响。`} onOk={() => void doDelete()} onCancel={() => setDelTarget(null)} danger /></div>}
    </div>
  );
}

type GrantRights = {readAllowed:boolean;writeAllowed:boolean;deleteAllowed:boolean};
const emptyRights = ():GrantRights => ({readAllowed:false,writeAllowed:false,deleteAllowed:false});
const sameRights = (a:GrantRights,b:GrantRights) => a.readAllowed===b.readAllowed&&a.writeAllowed===b.writeAllowed&&a.deleteAllowed===b.deleteAllowed;
/** 每项目三项同事务保存；部分失败保留未保存草稿。 */
export function GrantPanel({ library, onSaved, visible = true, disabled = false, onCancel, onCompleted, onBusyChange }: { library: KnowledgeLibrary; onSaved?: () => void; visible?: boolean; disabled?: boolean; onCancel?: () => void; onCompleted?: () => void; onBusyChange?: (busy: boolean) => void }) {
  const [projects, setProjects] = useState<Project[] | null>(null);
  const [baseline, setBaseline] = useState<Map<string,GrantRights>>(new Map());
  const [selected, setSelected] = useState<Map<string,GrantRights>>(new Map());
  const [error, setError] = useState<string | null>(null);
  const [saving, setSaving] = useState(false);
  const [saved, setSaved] = useState(false);
  const [cancelled, setCancelled] = useState(false);
  const [pendingOperations, setPendingOperations] = useState<api.KnowledgePendingOperation[]>([]);
  const [pendingTotal, setPendingTotal] = useState(0);
  const [pendingError, setPendingError] = useState<string | null>(null);
  type ReviewDecision = "verified-no-effect" | "verified-result";
  const [reviewing, setReviewing] = useState<{ key: string; decision: ReviewDecision } | null>(null);
  const reviewBusy = useRef(false);
  const busy = useRef(false);
  const visibility = useRef(visible);
  visibility.current = visible;
  const loaded = useRef(false);
  const generation = useRef(0);

  const loadPending = useCallback(async (seq = generation.current) => {
    setPendingError(null);
    try {
      const pending = await api.kbOperationsPending(library.id);
      if (generation.current !== seq) return;
      setPendingOperations(pending.items);
      setPendingTotal(pending.total);
    } catch (e) {
      if (generation.current === seq) setPendingError("待核对操作加载失败：" + errText(e));
    }
  }, [library.id]);

  const load = useCallback(async () => {
    if (!visibility.current) return;
    const seq = ++generation.current;
    setProjects(null);
    setError(null);
    void loadPending(seq);
    try {
      const [ps, gs] = await Promise.all([api.listProjects(), api.kbGrants()]);
      if (generation.current !== seq) return;
      const granted = new Map(gs.filter((g) => g.libraryId === library.id && g.projectId).map((g) => [g.projectId as string, {readAllowed:g.readAllowed,writeAllowed:!!g.writeAllowed,deleteAllowed:!!g.deleteAllowed}] as const));
      loaded.current = true;
      setProjects(ps);
      setBaseline(granted);
      setSelected(new Map(granted));
    } catch (e) {
      if (generation.current === seq) setError("授权状态加载失败，未更改任何权限：" + errText(e));
    }
  }, [library.id, loadPending]);
  useEffect(() => {
    loaded.current = false;
    busy.current = false;
    reviewBusy.current = false;
    setReviewing(null);
    setPendingOperations([]);
    setPendingTotal(0);
    setPendingError(null);
    setSaving(false);
    setSaved(false);
    setCancelled(false);
    return () => { generation.current += 1; };
  }, [library.id]);
  useEffect(() => { if (visible && !loaded.current) void load(); }, [load, visible]);

  const save = async () => {
    if (busy.current || reviewBusy.current || !projects || !visibility.current || disabled || !library.enabled) return;
    busy.current = true;
    setSaving(true);
    onBusyChange?.(true);
    setError(null);
    setSaved(false);
    setCancelled(false);
    const seq = generation.current;
    const next = new Map(baseline);
    const failures: string[] = [];
    // 只处理本次列出的现有项目；不创建通配权限，不将缺失记录当授权。
    for (const p of projects) {
      const allowed = selected.get(p.id) ?? emptyRights();
      if (sameRights(allowed,baseline.get(p.id) ?? emptyRights())) continue;
      try {
        await api.kbGrantSet(p.id, library.id, allowed.readAllowed, allowed.writeAllowed, allowed.deleteAllowed);
        next.set(p.id, {...allowed});
      } catch (e) {
        failures.push(`${p.name}：${errText(e)}`);
      }
    }
    if (generation.current !== seq) return;
    setBaseline(next);
    setSaving(false);
    busy.current = false;
    onBusyChange?.(false);
    onSaved?.();
    if (failures.length) setError("部分项目保存失败；成功项已生效，失败项保留勾选，可重试：\n" + failures.join("\n"));
    else { setSaved(true); onCompleted?.(); }
  };

  const unavailable = disabled || !library.enabled;
  const reconcile = async (operation: api.KnowledgePendingOperation, decision: ReviewDecision) => {
    if (reviewBusy.current || busy.current || unavailable || !visibility.current) return;
    reviewBusy.current = true;
    onBusyChange?.(true);
    setReviewing({ key: `${operation.projectId}:${operation.requestId}`, decision });
    setError(null);
    const seq = generation.current;
    try {
      await api.kbOperationReconcile(operation, decision);
      if (generation.current !== seq) return;
      setPendingOperations((items) => items.filter((item) => item.projectId !== operation.projectId || item.requestId !== operation.requestId));
      setPendingTotal((total) => Math.max(0, total - 1));
      await loadPending(seq);
    } catch (e) {
      if (generation.current === seq) setError("核对未完成，操作仍保持阻断：" + errText(e));
    } finally {
      if (generation.current === seq) {
        reviewBusy.current = false;
        setReviewing(null);
        onBusyChange?.(false);
      }
    }
  };

  const dirty = !!projects?.some((p) => !sameRights(selected.get(p.id) ?? emptyRights(),baseline.get(p.id) ?? emptyRights()));
  const inline = !onCancel;
  const cancel = () => { if (!busy.current && !reviewBusy.current) { setSelected(new Map(baseline)); setError(null); setSaved(false); setCancelled(true); onCancel?.(); } };
  if (!visible) return null;
  return (
        <section className="kb-grant-box kw-tool-info-card" aria-label="项目授权">
          <h2>项目授权</h2>
          {!inline && <p className="muted small">按项目分别选择读、写、删权限。默认全部关闭；写入需版本校验，删除进入回收站；AI 不能修改授权。</p>}
          {unavailable && <p role="status">当前无管理权限，可查看授权，无法修改。</p>}
          {projects === null ? (error ? <><p className="kb-form-error" role="alert">{error}</p><button className="btn sm" onClick={() => void load()}>重试</button></> : <p className="muted small" role="status">正在读取项目与授权…</p>) : projects.length === 0 ? <p className="kb-grant-empty">还没有可授权的项目。</p> : (
            <div className="kb-grant-list" role="group" aria-label="可授权的项目列表">
              {projects.map((p) => { const rights=selected.get(p.id)??emptyRights(), savedRights=baseline.get(p.id)??emptyRights();return <div key={p.id} className="kb-grant-row">
                {!inline && <ProjectIconTile project={p} size={26} />}<span className="kb-grant-main"><b>{p.name}</b><span>{p.kind === "work" ? "办公" : "编码"}项目</span></span>
                <div className="kb-grant-permissions">{([['readAllowed','读'],['writeAllowed','写'],['deleteAllowed','删']] as const).map(([key,label])=><label key={key}><input type="checkbox" aria-label={`${p.name} ${label}`} checked={rights[key]} disabled={saving||unavailable} onChange={e=>{const checked=e.target.checked;setSaved(false);setCancelled(false);setSelected(prev=>{const next=new Map(prev);next.set(p.id,{...(prev.get(p.id)??emptyRights()),[key]:checked});return next;});}}/>{label}</label>)}</div>
                <span className="muted small">{Object.values(savedRights).some(Boolean)?"已有独立授权":"未授权"}</span>
              </div>;})}
            </div>
          )}
          {pendingError && <><p className="kb-form-error" role="alert">{pendingError}</p><button className="btn sm" disabled={!!reviewing} onClick={() => void loadPending()}>重试读取待核对操作</button></>}
          {pendingOperations.length > 0 && <section className="kb-pending-operations" aria-label="待核对操作"><h3>待核对操作</h3><p className="muted small">此项目在本库的 AI 写入已暂停。请先核对原件与回收站；核对只解除阻断，不重试旧操作。</p>
            {pendingOperations.map((operation) => {
              const key = `${operation.projectId}:${operation.requestId}`;
              const active = reviewing?.key === key ? reviewing.decision : null;
              return <article className="kb-pending-operation" key={key} aria-busy={!!active}>
                <b>{operation.projectName} · {({ create: "创建文档", update: "更新文档", recycle: "回收文档", restore: "恢复文档" } as Record<string, string>)[operation.operation] ?? operation.operation}</b>
                <small>请求 {operation.requestId}{operation.relativeUri && ` · ${operation.relativeUri}`}</small>
                <p>{operation.note}</p>
                <div className="kb-pending-actions">
                  <button className="btn" disabled={!!reviewing || saving || unavailable} onClick={() => void reconcile(operation, "verified-no-effect")}>{active === "verified-no-effect" ? "核对中…" : "已确认未发生"}</button>
                  <button className="btn" disabled={!!reviewing || saving || unavailable} onClick={() => void reconcile(operation, "verified-result")}>{active === "verified-result" ? "核对中…" : "已核对实际结果"}</button>
                </div>
              </article>;
            })}
            {pendingTotal > pendingOperations.length && <p className="muted small">还有 {pendingTotal - pendingOperations.length} 条待核对操作，处理当前列表后继续显示。</p>}
          </section>}
          {(!!projects?.length || !inline) && <div className={inline ? "kw-cr111-actions" : "row"}><button className="btn primary" disabled={saving || !!reviewing || unavailable || !projects?.length || (!inline && !dirty)} onClick={() => void save()}>{saving ? "正在保存…" : "保存授权"}</button><button className="btn" disabled={saving || !!reviewing || (inline && unavailable)} onClick={cancel}>取消修改</button></div>}
          {error && projects !== null ? <p className="kb-form-error kb-grant-feedback" role="alert">{error}</p> : <p role="status" className="muted small kb-grant-feedback">{saved ? "授权已保存" : cancelled ? "已取消修改，原授权保持。" : dirty && !saving ? "有未保存的授权修改" : ""}</p>}
        </section>
  );
}
/** 首页入口复用同一表单；管理主区直接挂载 GrantPanel。 */
export function GrantDialog({ library, onClose, onSaved, visible = true }: { library: KnowledgeLibrary; onClose: () => void; onSaved?: () => void; visible?: boolean }) {
  const [busy, setBusy] = useState(false);
  if (!visible) return null;
  return <div className="kb-dialog kb-dialog-fit"><Modal title="授权知识库" width={620} onClose={() => { if (!busy) onClose(); }}><GrantPanel library={library} onSaved={onSaved} onCancel={onClose} onCompleted={onClose} onBusyChange={setBusy} /></Modal></div>;
}
/* CR-070：知识库图标选择改由卡片图标悬浮层（icon-tiles.tsx IconPopover）承接；
   旧 LibraryIconDialog 独立弹窗移除，保存语义不变（kbSetAppearance 成对写入）。 */


/** CR-072：编辑知识库名称/负责人/描述。 */
function MetaDialog({ library, onClose, onSaved }: { library: KnowledgeLibrary; onClose: () => void; onSaved: () => void }) {
  const toast = useToast();
  const [name, setName] = useState(library.name);
  const [owner, setOwner] = useState(library.owner ?? "");
  const [description, setDescription] = useState(library.description ?? "");
  const [busy, setBusy] = useState(false);
  const submit = async () => {
    if (!name.trim() || busy) return;
    setBusy(true);
    try {
      await api.kbUpdateMeta(library.id, { name: name.trim(), owner: owner.trim(), description: description.trim() });
      toast("知识库信息已保存");
      onSaved();
      onClose();
    } catch (e) { toast(String(e), "err"); } finally { setBusy(false); }
  };
  return (
    <div className="kb-dialog"><Modal title="编辑知识库信息" width={560} onClose={() => { if (!busy) onClose(); }}
      footer={<><button className="btn" disabled={busy} onClick={onClose}>取消</button><button className="btn primary" disabled={busy} onClick={() => void submit()}>{busy ? "保存中…" : "保存"}</button></>}>
      <div className="col">
        <Field label="名称"><input className="input" value={name} onChange={(e) => setName(e.target.value)} disabled={busy} /></Field>
        <Field label="负责人"><input className="input" value={owner} onChange={(e) => setOwner(e.target.value)} disabled={busy} placeholder="例如：陈雨" /></Field>
        <Field label="描述"><textarea className="textarea" rows={3} value={description} onChange={(e) => setDescription(e.target.value)} disabled={busy} placeholder="一句话说明知识库内容" /></Field>
      </div>
    </Modal></div>
  );
}

function CreateDialog({ onClose, onCreated }: { onClose: () => void; onCreated: () => void }) {  const toast = useToast();  const [name, setName] = useState("");
  const [saving, setSaving] = useState(false);
  const [root, setRoot] = useState("");
  const busy = useRef(false);
  const canSave = name.trim().length > 0 && !saving;
  useEffect(() => { api.storageDataDir().then(location => setRoot(location.knowledgeRoot)).catch(() => setRoot("")); }, []);

  const submit = async () => {
    if (!canSave || busy.current) return;
    busy.current = true;
    setSaving(true);
    try {
      await api.kbCreateLibrary(name.trim());
      onCreated();
      toast("知识库已创建，自动同步已在后台开始");
      onClose();
    } catch (e) {
      toast("创建失败：" + errText(e), "err");
    } finally {
      busy.current = false;
      setSaving(false);
    }
  };
  return (
    <div className="kb-dialog"><Modal title="新建知识库" onClose={() => { if (!busy.current) onClose(); }} width={620} heightRatio={0.42} footer={<><button className="btn" disabled={saving} onClick={onClose}>取消</button><button className="btn primary" disabled={!canSave} onClick={() => void submit()}>{saving ? "创建中…" : "创建知识库"}</button></>}>
      <div className="col"><Field label="名称"><input className="input" value={name} disabled={saving} onChange={(e) => setName(e.target.value)} placeholder="例如：产品协作约定" autoFocus /></Field><p className="muted small">明文目录：{root || "数据目录/knowledge"}/{name.trim() || "名称"}。直接把文件拷进该文件夹，系统会自动同步全文、引用与知识图谱，不必上传或手动更新。</p></div>
    </Modal></div>
  );
}
