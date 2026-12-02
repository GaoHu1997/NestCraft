import { Icon } from "@/components/icons";
import { LibraryIconTile, ProjectIconTile, IconPopover, IconPopoverTrigger } from "@/components/icon-tiles";
import { useCallback, useEffect, useRef, useState } from "react";
import * as api from "@/api";
import type { KnowledgeLibrary, LibraryGrant, Project } from "@/api";
import { Confirm, Empty, Field, Modal, useToast } from "@/components/ui";
import { useApp } from "@/store/app";
import { MemoryPane } from "@/modules/memory/MemoryPane";
import "./knowledge.css";

function errText(e: unknown): string {
  return e instanceof Error ? e.message : String(e);
}

function isCardInteractiveTarget(target: EventTarget | null): boolean {
  return target instanceof Element && !!target.closest("button, a, input, select, textarea, summary, details, [role='menu']");
}

/** BUG-013 / UI-CR036-v4：库卡片与按库管理项目多选授权；权限仍由原 IPC 判定。
    FEAT-026 / STORY-109：知识库页新增「记忆」页签，挂载个人记忆管理界面。 */
export function Home() {
  const [section, setSection] = useState<"libraries" | "memory">("libraries");
  return (
    <div className="kb-page">
      <div className="kb-page-tabs" role="tablist" aria-label="知识库页面">
        <button type="button" role="tab" aria-selected={section === "libraries"} onClick={() => setSection("libraries")}>知识库</button>
        <button type="button" role="tab" aria-selected={section === "memory"} onClick={() => setSection("memory")}>记忆</button>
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
  // CR-051：库图标选择弹窗目标。CR-070：改为卡片图标悬浮层。
  const [iconTarget, setIconTarget] = useState<KnowledgeLibrary | null>(null);
  const [delTarget, setDelTarget] = useState<KnowledgeLibrary | null>(null);
  // CR-072：编辑知识库信息（负责人/描述/名称）。
  const [metaTarget, setMetaTarget] = useState<KnowledgeLibrary | null>(null);
  const [projects, setProjects] = useState<Project[]>([]);
  const [scanningId, setScanningId] = useState<string | null>(null);
  const scanBusy = useRef(false);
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

  const rescan = async (lib?: KnowledgeLibrary) => {
    if (scanBusy.current || !libs) return;
    scanBusy.current = true;
    let failed = 0;
    for (const item of lib ? [lib] : libs) {
      setScanningId(item.id);
      try {
        const n = await api.kbScan(item.id);
        toast(`「${item.name}」已索引 ${n} 篇 Markdown`);
      } catch (e) {
        failed += 1;
        toast(`「${item.name}」扫描失败：${errText(e)}`, "err");
      }
    }
    scanBusy.current = false;
    setScanningId(null);
    void reload();
    if (failed) toast(`${failed} 个库扫描失败，原件未修改`, "warn");
  };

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

  return (
    <div className="kb-home">
      <div className="kb-head">
        <div className="grow">
          <h1>知识库</h1>
          <p className="muted small">本地多格式文件为原件；授权到项目后，AI 才能检索并读取有界片段。</p>
        </div>
        <div className="row kb-page-actions">
          <button className="btn" disabled={!libs?.length || scanningId !== null} onClick={() => void rescan()}>
            {scanningId ? "索引中…" : "重新索引"}
          </button>
          <button className="btn primary" onClick={() => setCreateOpen(true)}>新建知识库</button>
        </div>
      </div>
      {loadError ? (
        <Empty title="知识库列表加载失败" desc={loadError} action={<button className="btn" onClick={() => void reload()}>重试</button>} />
      ) : libs === null ? (
        <div className="kb-cards kb-list" aria-label="知识库加载中">
          {[0, 1, 2].map((i) => <div key={i} className="card kb-card kb-skel-card"><div className="kb-skel" /><div className="kb-skel" /></div>)}
        </div>
      ) : libs.length === 0 ? (
        <Empty title="还没有知识库" desc="新建后会在数据目录的 knowledge/名称 下建立明文文件夹。直接拷入文件，刷新目录即可使用。" action={<button className="btn primary" onClick={() => setCreateOpen(true)}>新建知识库</button>} />
      ) : (
        <div className="kb-cards kb-list">
          {libs.map((lib) => {
            const allowed = grants?.filter((g) => g.libraryId === lib.id && g.projectId && g.readAllowed) ?? [];
            const projectName = (id: string) => projects.find((p) => p.id === id)?.name ?? id;
            return (
              <div key={lib.id} className="card kb-card" title="双击进入知识库" onDoubleClick={(event) => {
                if (!isCardInteractiveTarget(event.target)) openObject({ page: "knowledge-lib", libId: lib.id });
              }}>
                <div className="kb-card-top">
                  <IconPopoverTrigger title="选择知识库图标与颜色" onOpen={() => setIconTarget(lib)}>
                    <LibraryIconTile library={lib} />
                  </IconPopoverTrigger>
                  <div className="kb-main">
                    <div className="kb-card-title"><b className="ellipsis" title={lib.name}>{lib.name}</b><span className={`tag ${lib.enabled ? "good" : "bad"}`}>{lib.enabled ? "已启用" : "已停用"}</span></div>
                    <p className="kb-sub ellipsis" title={`${lib.description}${lib.owner ? " · " + lib.owner : ""}`}>{lib.description || "暂无描述"}{lib.owner ? ` · ${lib.owner}` : ""}</p>
                    <div className="kb-tags">
                      {grants ? (allowed.length ? allowed.map((g) => <span key={g.projectId} className="tag blue">{projectName(g.projectId as string)}</span>) : <span className="tag gray">未授权</span>) : <span className="tag">{grantError ? "授权状态未知" : "授权加载中…"}</span>}
                    </div>
                  </div>
                </div>
                <div className="kb-card-foot">
                  <span className="kb-card-meta">{lib.noteCount} 篇 · 索引版本 {lib.revision}</span>
                  <div className="kb-card-actions" onDoubleClick={(event) => event.stopPropagation()}>
                    <button className="btn sm" onClick={() => setGrantTarget(lib)}>授权</button>
                    <button className="btn sm primary" onClick={() => openObject({ page: "knowledge-lib", libId: lib.id })}>进入</button>
                    <details className="kb-card-more">
                      <summary className="icon-btn" aria-label="更多操作" title="更多操作"><Icon name="more" size={14} /></summary>
                      <div className="kb-card-menu" role="menu">
                        <button type="button" role="menuitem" onClick={(event) => { event.currentTarget.closest("details")?.removeAttribute("open"); setMetaTarget(lib); }}><Icon name="edit" size={13} />编辑</button>
                        <button type="button" role="menuitem" disabled={scanningId !== null} onClick={(event) => { event.currentTarget.closest("details")?.removeAttribute("open"); void rescan(lib); }}><Icon name="refresh" size={13} />{scanningId === lib.id ? "扫描中…" : "重新扫描"}</button>
                        <button type="button" role="menuitem" className="danger" onClick={(event) => { event.currentTarget.closest("details")?.removeAttribute("open"); setDelTarget(lib); }}><Icon name="trash" size={13} />删除</button>
                      </div>
                    </details>
                  </div>
                </div>
              </div>
            );
          })}
        </div>
      )}
      <div className="kb-page-foot"><span>检索为本地索引仿真，不调用模型嵌入；缺少授权记录默认拒绝。</span><span>{libs ? `${libs.length} 个库 · ${libs.reduce((n, l) => n + l.noteCount, 0)} 篇 Markdown` : "统计未知"}</span></div>
      {metaTarget && <MetaDialog library={metaTarget} onClose={() => setMetaTarget(null)} onSaved={() => { void reload(); }} />}
      {createOpen && <CreateDialog onClose={() => setCreateOpen(false)} onCreated={() => { void reload(); void reloadGrants(); }} />}
      {iconTarget && <IconPopover open title={iconTarget.name} kind="kb"
        icon={iconTarget.icon} color={iconTarget.iconColor}
        onClose={() => setIconTarget(null)}
        onSave={(icon, color) => void saveIcon(iconTarget, icon, color)} />}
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
  const [createdId, setCreatedId] = useState<string | null>(null);
  const [root, setRoot] = useState("");
  const busy = useRef(false);
  const canSave = name.trim().length > 0 && !saving;
  useEffect(() => { api.storageDataDir().then(location => setRoot(location.knowledgeRoot)).catch(() => setRoot("")); }, []);

  const submit = async () => {
    if (!canSave || busy.current) return;
    busy.current = true;
    setSaving(true);
    let id = createdId;
    try {
      id = id ?? await api.kbCreateLibrary(name.trim());
      setCreatedId(id);
      onCreated();
      const n = await api.kbScan(id);
      toast(`知识库已创建，已索引 ${n} 篇 Markdown`);
      onCreated();
      onClose();
    } catch (e) {
      toast((id ? "知识库已创建，但扫描失败；重试不会重复创建：" : "创建失败：") + errText(e), "err");
    } finally {
      busy.current = false;
      setSaving(false);
    }
  };
  return (
    <div className="kb-dialog"><Modal title="新建知识库" onClose={() => { if (!busy.current) onClose(); }} width={620} heightRatio={0.42} footer={<><button className="btn" disabled={saving} onClick={onClose}>取消</button><button className="btn primary" disabled={!canSave} onClick={() => void submit()}>{saving ? "扫描中…" : createdId ? "重试扫描" : "创建并扫描"}</button></>}>
      <div className="col"><Field label="名称"><input className="input" value={name} disabled={saving || !!createdId} onChange={(e) => setName(e.target.value)} placeholder="例如：产品协作约定" autoFocus /></Field><p className="muted small">明文目录：{root || "数据目录/knowledge"}/{name.trim() || "名称"}。直接把文件拷进该文件夹，刷新目录即可使用，不必走上传。</p></div>
    </Modal></div>
  );
}
