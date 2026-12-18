import { useCallback, useEffect, useRef, useState } from "react";
import { Icon } from "@/components/icons";
import { Modal, useToast } from "@/components/ui";
import {
  memoryDeleteItem,
  memoryListItems,
  memoryMoveItemScope,
  memoryUpdateItem,
  scopeTier,
  scopeTierLabel,
} from "@/api/memory";
import type { MemoryItem } from "@/api/memory";

const KIND_LABELS: Record<string, string> = {
  fact: "事实",
  preference: "偏好",
  goal: "目标",
  event: "事件",
  decision: "决策",
  relation: "关系",
};

const SOURCE_LABELS: Record<string, string> = {
  message: "对话",
  session: "会话沉淀",
  manual: "手动登记",
  doc: "文档",
};

export const MEMORY_KINDS = ["fact", "preference", "goal", "event", "decision", "relation"] as const;

type StatusFilter = "active" | "all" | "superseded";

export interface ScopeTargetOption {
  scope: string;
  label: string;
  tier: "session" | "project" | "personal";
}

function errText(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}

export function kindLabel(kind: string): string {
  return KIND_LABELS[kind] ?? kind;
}

function stars(importance: number): string {
  const count = Math.max(0, Math.min(5, Math.round(importance)));
  return "★".repeat(count) + "☆".repeat(5 - count);
}

function formatTime(value: number): string {
  if (!value) return "—";
  const date = new Date(value < 1_000_000_000_000 ? value * 1000 : value);
  if (Number.isNaN(date.getTime())) return "—";
  const pad = (part: number) => String(part).padStart(2, "0");
  return `${date.getFullYear()}-${pad(date.getMonth() + 1)}-${pad(date.getDate())} ${pad(date.getHours())}:${pad(date.getMinutes())}`;
}

function sourceText(item: MemoryItem): string {
  const source = SOURCE_LABELS[item.sourceType] ?? item.sourceType;
  return `来源：${source || "未知"}${item.sourceRef ? ` · ${item.sourceRef}` : ""}`;
}

function LoadingCards() {
  return (
    <div className="memory-loading" aria-busy="true" aria-label="记忆加载中">
      {[0, 1, 2].map(index => (
        <div className="memory-card memory-skeleton-card" key={index}>
          <div className="memory-skeleton memory-skeleton-head" />
          <div className="memory-skeleton memory-skeleton-body" />
          <div className="memory-skeleton memory-skeleton-meta" />
        </div>
      ))}
    </div>
  );
}

function DeleteDialog({ item, busy, onCancel, onConfirm }: {
  item: MemoryItem;
  busy: boolean;
  onCancel: () => void;
  onConfirm: (hard: boolean) => void;
}) {
  const isPersonal = scopeTier(item.scope) === "personal";
  return (
    <Modal
      title="删除记忆"
      width={520}
      onClose={() => { if (!busy) onCancel(); }}
      footer={<>
        <button type="button" className="memory-btn" disabled={busy} onClick={onCancel}>取消</button>
        <button type="button" className="memory-btn" disabled={busy} onClick={() => onConfirm(false)}>软删除</button>
        <button type="button" className="memory-btn memory-btn-danger" disabled={busy} onClick={() => onConfirm(true)}>彻底删除</button>
      </>}
    >
      <div className="memory-delete-dialog">
        <p>确定删除这条{scopeTierLabel(item.scope)}？</p>
        <blockquote className="memory-delete-quote">{item.content}</blockquote>
        <p className="memory-hint">
          {isPersonal
            ? "删除后将立即从「个人记忆知识库」中移除对应 Markdown 笔记与检索索引；软删除在数据库中保留历史记录，彻底删除物理移除且不可恢复。"
            : "软删除后列表不再显示但保留可追溯记录；彻底删除会物理移除且不可恢复。"}
        </p>
      </div>
    </Modal>
  );
}

function MoveScopeDialog({
  item,
  options,
  defaultTarget,
  busy,
  onCancel,
  onConfirm,
}: {
  item: MemoryItem;
  options: ScopeTargetOption[];
  defaultTarget: string;
  busy: boolean;
  onCancel: () => void;
  onConfirm: (targetScope: string) => void;
}) {
  const [target, setTarget] = useState(defaultTarget);
  const targetTier = scopeTier(target);
  const fromPersonal = scopeTier(item.scope) === "personal";
  return (
    <Modal
      title="调整记忆层级与归属范围"
      width={520}
      onClose={() => { if (!busy) onCancel(); }}
      footer={<>
        <button type="button" className="memory-btn" disabled={busy} onClick={onCancel}>取消</button>
        <button
          type="button"
          className="memory-btn memory-btn-primary"
          disabled={busy || !target || target === item.scope}
          onClick={() => onConfirm(target)}
        >
          {busy ? "迁移中…" : "确认迁移"}
        </button>
      </>}
    >
      <div className="memory-modal-form">
        <blockquote className="memory-delete-quote" style={{ margin: 0 }}>{item.content}</blockquote>
        <div className="memory-modal-field">
          <label htmlFor="mem-move-target">目标记忆层级 / 作用域</label>
          <select
            id="mem-move-target"
            className="memory-select"
            value={target}
            disabled={busy}
            onChange={e => setTarget(e.target.value)}
          >
            {options.map(opt => (
              <option key={opt.scope} value={opt.scope}>
                {opt.label}
              </option>
            ))}
          </select>
        </div>
        <div className="memory-tier-notice" data-tier={targetTier}>
          {targetTier === "personal"
            ? "迁入「全局个人记忆」后，该条目将对所有项目通用，并自动同步生成个人记忆知识库 Markdown 笔记。"
            : targetTier === "project"
            ? `${fromPersonal ? "将从个人记忆知识库移除对应 Markdown，改为" : ""}仅在所选项目内长期共享，不跨项目泄露。`
            : `${fromPersonal ? "将从个人记忆知识库移除对应 Markdown，降级为" : ""}仅在目标会话内生效的临时工作便签。`}
        </div>
      </div>
    </Modal>
  );
}

export function MemoryList({
  scope,
  projects,
  sessions,
  preferredProjectId,
  onEditingChange,
  refreshToken,
  onChanged,
}: {
  scope: string;
  projects: Array<{ id: string; name: string }>;
  sessions: Array<{ id: string; title: string; projectId?: string | null }>;
  preferredProjectId?: string | null;
  onEditingChange: (v: boolean) => void;
  refreshToken: number;
  onChanged: () => void;
}) {
  const toast = useToast();
  const [items, setItems] = useState<MemoryItem[] | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [query, setQuery] = useState("");
  const [kindFilter, setKindFilter] = useState("");
  const [statusFilter, setStatusFilter] = useState<StatusFilter>("active");
  const [editingId, setEditingId] = useState<string | null>(null);
  const [draft, setDraft] = useState("");
  const [draftImportance, setDraftImportance] = useState(3);
  const [saving, setSaving] = useState(false);
  const [deleteTarget, setDeleteTarget] = useState<MemoryItem | null>(null);
  const [deleting, setDeleting] = useState(false);
  const [moveModal, setMoveModal] = useState<{ item: MemoryItem; defaultTarget: string } | null>(null);
  const [movingId, setMovingId] = useState<string | null>(null);
  const loadSeq = useRef(0);

  const load = useCallback(async () => {
    if (!scope) {
      setItems([]);
      return;
    }
    const seq = ++loadSeq.current;
    setError(null);
    try {
      const rows = await memoryListItems({ scope, limit: 500 });
      if (seq !== loadSeq.current) return;
      setItems(rows);
    } catch (loadError) {
      if (seq !== loadSeq.current) return;
      setError(errText(loadError));
    }
  }, [scope]);

  useEffect(() => {
    setItems(null);
    setEditingId(null);
    void load();
  }, [load, refreshToken]);

  useEffect(() => () => { loadSeq.current += 1; }, []);
  useEffect(() => {
    onEditingChange(editingId !== null || saving || deleting || movingId !== null);
  }, [editingId, saving, deleting, movingId, onEditingChange]);

  const tier = scopeTier(scope);
  const needle = query.trim().toLowerCase();
  const rows = (items ?? [])
    .filter(item => item.status !== "deleted")
    .filter(item => statusFilter === "all" || item.status === statusFilter)
    .filter(item => !kindFilter || item.kind === kindFilter)
    .filter(item => {
      if (!needle) return true;
      return item.content.toLowerCase().includes(needle)
        || (item.memKey ?? "").toLowerCase().includes(needle)
        || (item.sourceRef ?? "").toLowerCase().includes(needle);
    })
    .sort((left, right) => Number(left.trust === "external") - Number(right.trust === "external"));
  const filtersActive = Boolean(needle) || Boolean(kindFilter) || statusFilter !== "active";

  const targetOptionsFor = (item: MemoryItem): ScopeTargetOption[] => {
    const list: ScopeTargetOption[] = [];
    if (item.scope !== "global") {
      list.push({ scope: "global", label: "全局个人记忆（跨项目通用 · 同步个人知识库）", tier: "personal" });
    }
    for (const p of projects) {
      const s = `project:${p.id}`;
      if (s !== item.scope) {
        list.push({ scope: s, label: `项目长期记忆 · ${p.name}`, tier: "project" });
      }
    }
    for (const sess of sessions.slice(0, 25)) {
      const s = `session:${sess.id}`;
      if (s !== item.scope) {
        list.push({ scope: s, label: `会话临时记忆 · ${sess.title || sess.id}`, tier: "session" });
      }
    }
    return list;
  };

  const executeMove = async (item: MemoryItem, targetScope: string) => {
    if (movingId) return;
    setMovingId(item.id);
    try {
      const res = await memoryMoveItemScope(item.id, targetScope);
      setMoveModal(null);
      setItems(prev => prev?.filter(row => row.id !== item.id) ?? prev);
      const destName = scopeTierLabel(res.toScope);
      toast(
        res.toScope === "global"
          ? `已提炼为「${destName}」并同步至个人记忆知识库`
          : scopeTier(item.scope) === "personal"
          ? `已移出个人知识库，归入「${destName}」`
          : `已迁移至「${destName}」`,
      );
      onChanged();
      void load();
    } catch (moveErr) {
      toast(`迁移失败：${errText(moveErr)}`, "err");
    } finally {
      setMovingId(null);
    }
  };

  const quickPromoteToProject = (item: MemoryItem) => {
    const sessId = item.scope.startsWith("session:") ? item.scope.slice(8) : null;
    const boundProj = sessId ? sessions.find(s => s.id === sessId)?.projectId : null;
    const candidateProj = boundProj || preferredProjectId || (projects.length === 1 ? projects[0].id : null);
    if (candidateProj && projects.some(p => p.id === candidateProj) && projects.length === 1) {
      void executeMove(item, `project:${candidateProj}`);
      return;
    }
    const defaultScope = candidateProj && projects.some(p => p.id === candidateProj)
      ? `project:${candidateProj}`
      : projects[0]
      ? `project:${projects[0].id}`
      : "global";
    setMoveModal({ item, defaultTarget: defaultScope });
  };

  const openMoveDialog = (item: MemoryItem, preferredTier?: "personal" | "project" | "session") => {
    const opts = targetOptionsFor(item);
    if (opts.length === 0) {
      toast("暂无可迁移的其他项目或会话范围", "warn");
      return;
    }
    const matched = preferredTier ? opts.find(o => o.tier === preferredTier) : opts[0];
    setMoveModal({ item, defaultTarget: matched?.scope ?? opts[0].scope });
  };

  const beginEdit = (item: MemoryItem) => {
    setEditingId(item.id);
    setDraft(item.content);
    setDraftImportance(Math.max(1, Math.min(5, item.importance || 3)));
  };

  const cancelEdit = () => {
    if (saving) return;
    setEditingId(null);
    setDraft("");
  };

  const saveEdit = async (item: MemoryItem) => {
    const content = draft.trim();
    if (!content || saving) return;
    setSaving(true);
    try {
      await memoryUpdateItem(item.id, content, draftImportance);
      setItems(previous => previous?.map(row => row.id === item.id
        ? { ...row, content, importance: draftImportance, updatedAt: Date.now() }
        : row) ?? previous);
      setEditingId(null);
      setDraft("");
      toast(scopeTier(item.scope) === "personal" ? "个人记忆已更新并同步知识库" : "记忆已更新");
      onChanged();
      void load();
    } catch (saveError) {
      toast(`保存失败：${errText(saveError)}`, "err");
    } finally {
      setSaving(false);
    }
  };

  const confirmDelete = async (hard: boolean) => {
    const target = deleteTarget;
    if (!target || deleting) return;
    setDeleting(true);
    try {
      await memoryDeleteItem(target.id, hard);
      setItems(previous => previous?.filter(row => row.id !== target.id) ?? previous);
      setDeleteTarget(null);
      if (editingId === target.id) setEditingId(null);
      toast(hard ? "记忆已彻底删除" : "记忆已移除");
      onChanged();
      void load();
    } catch (deleteError) {
      toast(`删除失败：${errText(deleteError)}`, "err");
    } finally {
      setDeleting(false);
    }
  };

  const emptyMessage = tier === "session"
    ? "当前会话暂无临时记忆。单次调试线索、待办假设与临时工作便签会保存在此，绝不污染项目与个人记忆知识库。"
    : tier === "project"
    ? "当前项目暂无项目级记忆。属于本项目的技术栈规范、架构决策与模块边界将沉淀在此，跨会话共享但不跨项目。"
    : "全局个人记忆库保持克制——仅存放跨项目通用的身份角色、沟通风格与长期偏好，并同步至个人记忆知识库。";

  return (
    <>
      <div className="memory-toolbar">
        <div className="memory-search">
          <Icon name="search" size={14} />
          <input
            value={query}
            onChange={event => setQuery(event.target.value)}
            placeholder="搜索记忆正文、去重键或来源…"
            aria-label="搜索记忆"
          />
        </div>
        <select
          className="memory-select"
          value={kindFilter}
          onChange={event => setKindFilter(event.target.value)}
          aria-label="按类型筛选"
        >
          <option value="">全部类型</option>
          {MEMORY_KINDS.map(kind => <option key={kind} value={kind}>{kindLabel(kind)}</option>)}
        </select>
        <select
          className="memory-select"
          value={statusFilter}
          onChange={event => setStatusFilter(event.target.value as StatusFilter)}
          aria-label="按状态筛选"
        >
          <option value="active">生效中</option>
          <option value="all">全部状态</option>
          <option value="superseded">已被取代</option>
        </select>
      </div>

      {error ? (
        <div className="memory-error" role="alert">
          <b>记忆加载失败</b>
          <p>{error}</p>
          <button type="button" className="memory-btn" onClick={() => { setItems(null); void load(); }}>重试</button>
        </div>
      ) : items === null ? (
        <LoadingCards />
      ) : rows.length === 0 ? (
        <div className="memory-empty" role="status">
          <div className="memory-empty-icon" aria-hidden="true">
            <Icon name={tier === "session" ? "clock" : tier === "project" ? "briefcase" : "sparkles"} size={22} />
          </div>
          <div className="memory-empty-title">{filtersActive ? "没有匹配的记忆条目" : `暂无${scopeTierLabel(scope)}`}</div>
          <div className="memory-hint">
            {filtersActive ? "调整搜索词或筛选条件后再试。" : emptyMessage}
          </div>
        </div>
      ) : (
        <div className="memory-scroll" aria-label="记忆列表">
          {rows.map(item => {
            const editing = editingId === item.id;
            const itemTier = scopeTier(item.scope);
            const busyMove = movingId === item.id;
            return (
              <article className="memory-card" data-tier={itemTier} key={item.id}>
                <div className="memory-card-head">
                  <span className={`memory-badge memory-badge-tier-${itemTier}`}>
                    {scopeTierLabel(item.scope)}
                  </span>
                  <span className={`memory-badge memory-badge-${item.kind}`}>{kindLabel(item.kind)}</span>
                  <span className="memory-stars" title={`重要度 ${item.importance}/5`} aria-label={`重要度 ${item.importance}/5`}>
                    {stars(item.importance)}
                  </span>
                  {itemTier === "personal" && (
                    <span className="memory-badge" title="已同步生成个人记忆知识库 Markdown">知识库同步</span>
                  )}
                  {item.status === "superseded" && <span className="memory-badge">已被取代</span>}
                  {item.trust === "external" && <span className="memory-badge" title="外部来源，低信任">外部低信任</span>}
                  {!editing && (
                    <div className="memory-row-actions">
                      {itemTier === "session" && projects.length > 0 && item.status === "active" && (
                        <button
                          type="button"
                          className="memory-mini memory-mini-promote"
                          disabled={busyMove}
                          title="提炼晋升为项目长期记忆（跨会话共享，不进个人知识库）"
                          onClick={() => quickPromoteToProject(item)}
                        >
                          <Icon name="arrowUp" size={12} />提炼到项目
                        </button>
                      )}
                      {itemTier !== "personal" && item.status === "active" && (
                        <button
                          type="button"
                          className="memory-mini memory-mini-promote"
                          disabled={busyMove}
                          title="升格为跨项目全局个人记忆，并同步写入个人记忆知识库"
                          onClick={() => void executeMove(item, "global")}
                        >
                          <Icon name="sparkles" size={12} />升为个人
                        </button>
                      )}
                      {itemTier === "personal" && (projects.length > 0 || sessions.length > 0) && item.status === "active" && (
                        <button
                          type="button"
                          className="memory-mini memory-mini-promote"
                          disabled={busyMove}
                          title="移出个人记忆知识库，降级归入指定项目或会话"
                          onClick={() => openMoveDialog(item, projects.length > 0 ? "project" : "session")}
                        >
                          <Icon name="layers" size={12} />降级归属
                        </button>
                      )}
                      <button type="button" className="memory-mini" disabled={busyMove} onClick={() => beginEdit(item)}>编辑</button>
                      <button type="button" className="memory-mini memory-mini-danger" disabled={busyMove} onClick={() => setDeleteTarget(item)}>删除</button>
                    </div>
                  )}
                </div>

                {editing ? (
                  <div className="memory-edit">
                    <textarea
                      value={draft}
                      maxLength={2048}
                      autoFocus
                      disabled={saving}
                      onChange={event => setDraft(event.target.value)}
                      aria-label="编辑记忆内容"
                    />
                    <div className="memory-edit-foot">
                      <label className="memory-importance">
                        重要度
                        <select
                          className="memory-select"
                          value={draftImportance}
                          disabled={saving}
                          onChange={event => setDraftImportance(Number(event.target.value))}
                          aria-label="重要度"
                        >
                          {[1, 2, 3, 4, 5].map(value => <option key={value} value={value}>{value} 星</option>)}
                        </select>
                      </label>
                      <span className="memory-edit-count">{draft.length}/2048</span>
                      <button type="button" className="memory-btn" disabled={saving} onClick={cancelEdit}>取消</button>
                      <button type="button" className="memory-btn memory-btn-primary" disabled={saving || !draft.trim()} onClick={() => void saveEdit(item)}>
                        {saving ? "保存中…" : "保存"}
                      </button>
                    </div>
                  </div>
                ) : (
                  <>
                    <div className="memory-card-body">{item.content}</div>
                    <div className="memory-meta">
                      {item.memKey && <span className="memory-key-tag" title="去重合并键">{item.memKey}</span>}
                      <span>{sourceText(item)}</span>
                      <span>{formatTime(item.updatedAt || item.createdAt)}</span>
                    </div>
                  </>
                )}
              </article>
            );
          })}
        </div>
      )}

      {moveModal && (
        <MoveScopeDialog
          item={moveModal.item}
          options={targetOptionsFor(moveModal.item)}
          defaultTarget={moveModal.defaultTarget}
          busy={movingId === moveModal.item.id}
          onCancel={() => { if (!movingId) setMoveModal(null); }}
          onConfirm={targetScope => void executeMove(moveModal.item, targetScope)}
        />
      )}

      {deleteTarget && (
        <DeleteDialog
          item={deleteTarget}
          busy={deleting}
          onCancel={() => { if (!deleting) setDeleteTarget(null); }}
          onConfirm={hard => void confirmDelete(hard)}
        />
      )}
    </>
  );
}
