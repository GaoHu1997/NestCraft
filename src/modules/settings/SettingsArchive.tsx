import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import * as api from "@/api";
import type { ArchivedProjectCount, ArchivedSession, ChatMessage, Project } from "@/api";
import { Icon } from "@/components/icons";
import { Modal, useToast } from "@/components/ui";
import { MessageList, fromChatMessage } from "@/modules/chat/MessageList";
import { notifyChatSessionsChanged, onChatSessionsChanged } from "@/modules/chat/sessionEvents";
import "@/modules/chat/chat.css";
import "@/modules/chat/chat-reading-column.css";
import "./cr196-archive.css";

/** CR-196 v1.2：设置 → 归档会话。项目下拉 + 会话名称标题搜索；默认全部收起，
 *  展开按每批 20 条懒加载；点击记录按需打开复用 MessageList 的只读详情对话框。 */

const PAGE_SIZE = 20;
const WORKSPACE_KEY = "workspace.projects.v1";
const UNASSIGNED_KEY = "__none__";
/** CR-201：系统默认项目不在 list_projects 中返回，归档分组/下拉遇到该 projectId 时映射为固定名称。 */
const DEFAULT_PROJECT_ID = "default";
const DEFAULT_PROJECT_NAME = "默认项目";

/** 归档页项目显示名：默认项目用固定名称，其它项目沿用既有「已移除的项目」回退。 */
const archivedProjectName = (projects: Project[], projectId: string): string => {
  if (projectId === DEFAULT_PROJECT_ID) return DEFAULT_PROJECT_NAME;
  return projects.find((p) => p.id === projectId)?.name ?? "已移除的项目";
};

const fmtTime = (ts: number): string => {
  if (!ts) return "—";
  const d = new Date(ts), now = new Date();
  const hm = `${String(d.getHours()).padStart(2, "0")}:${String(d.getMinutes()).padStart(2, "0")}`;
  if (d.toDateString() === now.toDateString()) return `今天 ${hm}`;
  if (d.toDateString() === new Date(now.getTime() - 86400000).toDateString()) return `昨天 ${hm}`;
  if (d.getFullYear() === now.getFullYear()) return `${d.getMonth() + 1}月${d.getDate()}日 ${hm}`;
  return `${d.getFullYear()}/${d.getMonth() + 1}/${d.getDate()}`;
};

const errorText = (e: unknown) => (e instanceof Error ? e.message : String(e));

interface ArchGroup {
  key: string;
  projectId: string | null;
  name: string;
  count: number;
}

function buildGroups(projects: Project[], counts: ArchivedProjectCount[], filter: string): ArchGroup[] {
  const countMap = new Map<string, number>();
  for (const item of counts) countMap.set(item.projectId ?? UNASSIGNED_KEY, item.count);
  const groups: ArchGroup[] = [];
  const seen = new Set<string>();
  for (const p of projects) {
    seen.add(p.id);
    groups.push({ key: p.id, projectId: p.id, name: p.name, count: countMap.get(p.id) ?? 0 });
  }
  for (const item of counts) {
    if (item.projectId && !seen.has(item.projectId)) {
      seen.add(item.projectId);
      groups.push({ key: item.projectId, projectId: item.projectId, name: archivedProjectName(projects, item.projectId), count: item.count });
    }
  }
  if (counts.some((item) => !item.projectId)) {
    groups.push({ key: UNASSIGNED_KEY, projectId: null, name: "未归属项目", count: countMap.get(UNASSIGNED_KEY) ?? 0 });
  }
  return filter ? groups.filter((g) => g.key === filter) : groups;
}

type GroupPhase = "loading" | "more" | "idle";

export function SettingsArchive({ active }: { active: boolean }) {
  const toast = useToast();
  const [projects, setProjects] = useState<Project[]>([]);
  const [overallCounts, setOverallCounts] = useState<ArchivedProjectCount[] | null>(null);
  const [matchCounts, setMatchCounts] = useState<ArchivedProjectCount[]>([]);
  const [workspaceIds, setWorkspaceIds] = useState<string[]>([]);
  const [summaryLoading, setSummaryLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [keyword, setKeyword] = useState("");
  const [projectFilter, setProjectFilter] = useState("");
  const [expanded, setExpanded] = useState<Record<string, boolean>>({});
  const [itemsByKey, setItemsByKey] = useState<Record<string, ArchivedSession[]>>({});
  const [totalsByKey, setTotalsByKey] = useState<Record<string, number>>({});
  const [phaseByKey, setPhaseByKey] = useState<Record<string, GroupPhase | undefined>>({});
  const [refreshTick, setRefreshTick] = useState(0);
  const [viewing, setViewing] = useState<ArchivedSession | null>(null);
  const [messages, setMessages] = useState<ChatMessage[] | null>(null);
  const [messagesError, setMessagesError] = useState<string | null>(null);
  const [viewReload, setViewReload] = useState(0);
  const [confirmDelete, setConfirmDelete] = useState<ArchivedSession | null>(null);
  const [busy, setBusy] = useState(false);

  const querySeq = useRef(0);
  const groupToken = useRef<Record<string, number>>({});
  const expandedRef = useRef<Record<string, boolean>>({});
  const preserveExpansion = useRef(false);
  expandedRef.current = expanded;
  const trimmedKeyword = keyword.trim();

  const loadGroupPage = useCallback(async (group: ArchGroup, offset: number, append: boolean, seq: number, kw: string) => {
    const token = (groupToken.current[group.key] = (groupToken.current[group.key] ?? 0) + 1);
    setPhaseByKey((prev) => ({ ...prev, [group.key]: append ? "more" : "loading" }));
    try {
      const page = await api.chatArchivedSessions({
        ...(group.projectId ? { projectId: group.projectId } : { unassignedOnly: true }),
        ...(kw ? { keyword: kw } : {}),
        offset,
        limit: PAGE_SIZE,
      });
      if (seq !== querySeq.current || token !== groupToken.current[group.key]) return;
      setItemsByKey((prev) => ({ ...prev, [group.key]: append ? [...(prev[group.key] ?? []), ...page.items] : page.items }));
      setTotalsByKey((prev) => ({ ...prev, [group.key]: page.total }));
      setPhaseByKey((prev) => ({ ...prev, [group.key]: "idle" }));
    } catch (e) {
      if (seq !== querySeq.current || token !== groupToken.current[group.key]) return;
      setPhaseByKey((prev) => ({ ...prev, [group.key]: "idle" }));
      toast(errorText(e), "err");
    }
  }, [toast]);

  // 汇总 + 分组计数：默认收起；选择项目/关键字自动展开命中分组；恢复/删除后保留展开并重载首批。
  useEffect(() => {
    if (!active) return;
    const seq = ++querySeq.current;
    const kw = trimmedKeyword;
    const filter = projectFilter;
    const keep = preserveExpansion.current;
    preserveExpansion.current = false;
    setSummaryLoading(true);
    void (async () => {
      try {
        const [ps, overall, matched, stored] = await Promise.all([
          api.listProjects().catch(() => [] as Project[]),
          api.chatArchivedProjects(),
          kw ? api.chatArchivedProjects(kw) : Promise.resolve(null as ArchivedProjectCount[] | null),
          api.getSetting(WORKSPACE_KEY).catch(() => null),
        ]);
        if (seq !== querySeq.current) return;
        let wsIds: string[] = [];
        if (stored) {
          try {
            const parsed = JSON.parse(stored);
            if (Array.isArray(parsed)) wsIds = parsed.filter((x): x is string => typeof x === "string");
          } catch { wsIds = []; }
        }
        const matchedCounts = matched ?? overall;
        const candidate = buildGroups(ps, matchedCounts, filter).filter((g) => g.count > 0 || filter);
        const visible = filter ? candidate.filter((g) => g.key === filter) : candidate;
        const autoKeys = new Set<string>();
        if (filter || kw) {
          for (const g of visible) if (g.count > 0) autoKeys.add(g.key);
        } else if (keep) {
          for (const key of Object.keys(expandedRef.current)) {
            if (visible.some((g) => g.key === key && g.count > 0)) autoKeys.add(key);
          }
        }
        groupToken.current = {};
        setProjects(ps);
        setWorkspaceIds(wsIds);
        setOverallCounts(overall);
        setMatchCounts(matchedCounts);
        setError(null);
        setExpanded(Object.fromEntries([...autoKeys].map((k) => [k, true])));
        setItemsByKey({});
        setTotalsByKey(Object.fromEntries(visible.map((g) => [g.key, g.count])));
        setPhaseByKey(Object.fromEntries([...autoKeys].map((k) => [k, "loading" as const])));
        for (const g of visible) if (autoKeys.has(g.key)) void loadGroupPage(g, 0, false, seq, kw);
      } catch (e) {
        if (seq !== querySeq.current) return;
        setError(errorText(e));
      } finally {
        if (seq === querySeq.current) setSummaryLoading(false);
      }
    })();
  }, [active, projectFilter, trimmedKeyword, refreshTick, loadGroupPage]);

  useEffect(() => onChatSessionsChanged(() => {
    if (!active) return;
    preserveExpansion.current = true;
    setRefreshTick((n) => n + 1);
  }), [active]);

  // 查看已归档会话的历史消息（只读；不加载输入/发送入口）。
  useEffect(() => {
    if (!viewing) { setMessages(null); setMessagesError(null); return; }
    let alive = true;
    setMessages(null);
    setMessagesError(null);
    void api.chatMessages(viewing.id).then((list) => { if (alive) setMessages(list); }).catch((e) => {
      if (alive) setMessagesError(errorText(e));
    });
    return () => { alive = false; };
  }, [viewing?.id, viewReload]);

  useEffect(() => {
    if (!viewing) return;
    const onKey = (event: KeyboardEvent) => {
      if (event.key !== "Escape" || event.isComposing) return;
      if (confirmDelete) return;
      event.preventDefault();
      event.stopPropagation();
      setViewing(null);
    };
    document.addEventListener("keydown", onKey, true);
    return () => document.removeEventListener("keydown", onKey, true);
  }, [viewing, confirmDelete]);

  const overallTotal = overallCounts ? overallCounts.reduce((n, item) => n + item.count, 0) : null;
  const visibleGroups = useMemo(
    () => buildGroups(projects, matchCounts, projectFilter).filter((g) => g.count > 0),
    [projects, matchCounts, projectFilter],
  );
  const matchedTotal = visibleGroups.reduce((n, g) => n + g.count, 0);
  const projectOptions = useMemo(() => {
    const opts = projects.map((p) => ({ value: p.id, label: p.name }));
    for (const item of overallCounts ?? []) {
      if (item.projectId && !opts.some((o) => o.value === item.projectId)) opts.push({ value: item.projectId, label: archivedProjectName(projects, item.projectId) });
    }
    if ((overallCounts ?? []).some((item) => !item.projectId)) opts.push({ value: UNASSIGNED_KEY, label: "未归属项目" });
    return opts;
  }, [overallCounts, projects]);
  const selectedProjectName = projectFilter === UNASSIGNED_KEY
    ? "未归属项目"
    : projectFilter === DEFAULT_PROJECT_ID
      ? DEFAULT_PROJECT_NAME
      : projects.find((p) => p.id === projectFilter)?.name ?? "该项目";
  const summaryText = trimmedKeyword
    ? `搜索「${trimmedKeyword}」· 找到 ${matchedTotal} 条归档会话`
    : `共 ${matchedTotal} 条已归档会话 · ${visibleGroups.length} 个项目`;
  const inWorkspace = (projectId: string | null) => Boolean(projectId && (projectId === DEFAULT_PROJECT_ID || workspaceIds.includes(projectId)));

  const toggleGroup = (group: ArchGroup) => {
    if (expanded[group.key]) {
      groupToken.current[group.key] = (groupToken.current[group.key] ?? 0) + 1;
      setExpanded((prev) => ({ ...prev, [group.key]: false }));
      setItemsByKey((prev) => { const next = { ...prev }; delete next[group.key]; return next; });
      setPhaseByKey((prev) => ({ ...prev, [group.key]: "idle" }));
      return;
    }
    setExpanded((prev) => ({ ...prev, [group.key]: true }));
    setItemsByKey((prev) => ({ ...prev, [group.key]: [] }));
    setTotalsByKey((prev) => ({ ...prev, [group.key]: group.count }));
    void loadGroupPage(group, 0, false, querySeq.current, trimmedKeyword);
  };

  const loadMore = (group: ArchGroup) => {
    const phase = phaseByKey[group.key];
    if (phase === "loading" || phase === "more") return;
    const loaded = itemsByKey[group.key]?.length ?? 0;
    void loadGroupPage(group, loaded, true, querySeq.current, trimmedKeyword);
  };

  const closeViewer = () => setViewing(null);

  const restore = async (item: ArchivedSession) => {
    if (busy) return;
    setBusy(true);
    try {
      await api.chatSessionRestore(item.id);
      if (viewing?.id === item.id) setViewing(null);
      notifyChatSessionsChanged({ projectId: item.projectId ?? undefined, sessionId: item.id, restored: true });
      toast(`已恢复会话「${item.title}」到「${item.projectId ? archivedProjectName(projects, item.projectId) : "未归属项目"}」的历史中`);
    } catch (e) {
      toast(errorText(e), "err");
    } finally {
      setBusy(false);
    }
  };

  const removeConfirmed = async () => {
    const item = confirmDelete;
    if (!item || busy) return;
    setBusy(true);
    try {
      await api.chatSessionDelete(item.id);
      setConfirmDelete(null);
      if (viewing?.id === item.id) setViewing(null);
      notifyChatSessionsChanged({ projectId: item.projectId ?? undefined, sessionId: item.id, deleted: true });
      toast(`已永久删除归档会话「${item.title}」`);
    } catch (e) {
      toast(errorText(e), "err");
    } finally {
      setBusy(false);
    }
  };

  const openViewer = (item: ArchivedSession) => { if (!busy) setViewing(item); };

  if (error && (!overallCounts || overallTotal === 0)) {
    return (
      <div className="arch-page">
        <div className="arch-empty" role="alert">
          <span className="arch-empty-ico"><Icon name="alert" size={22} /></span>
          <b>无法读取归档会话</b>
          <p>{error}</p>
          <button type="button" className="btn sm" onClick={() => setRefreshTick((n) => n + 1)}>重试</button>
        </div>
      </div>
    );
  }
  if (!summaryLoading && overallCounts && overallTotal === 0) {
    return (
      <div className="arch-page">
        <div className="arch-empty">
          <span className="arch-empty-ico"><Icon name="inbox" size={22} /></span>
          <b>还没有归档的会话</b>
          <p>在工作区的会话列表中点击「归档会话」，会话会移到此处并按项目分组保存。</p>
        </div>
      </div>
    );
  }

  const initialLoading = overallCounts === null;

  return (
    <div className="arch-page">
      <div className="arch-toolbar">
        <select
          id="archProject" className="arch-select" aria-label="按项目筛选归档会话" value={projectFilter}
          onChange={(event) => { preserveExpansion.current = false; setViewing(null); setProjectFilter(event.currentTarget.value); }}
        >
          <option value="">全部项目</option>
          {projectOptions.map((o) => <option key={o.value} value={o.value}>{o.label}</option>)}
        </select>
        <div className="arch-search">
          <Icon name="search" size={13} />
          <input
            id="archSearch"
            type="search"
            autoComplete="off"
            spellCheck={false}
            placeholder="搜索归档会话名称"
            aria-label="搜索归档会话名称"
            value={keyword}
            onChange={(event) => { preserveExpansion.current = false; setViewing(null); setKeyword(event.currentTarget.value); }}
          />
          {keyword && <button type="button" className="arch-search-clear" data-act="clear-arch-search" aria-label="清空搜索" title="清空搜索" onClick={() => { preserveExpansion.current = false; setKeyword(""); }}><Icon name="x" size={11} /></button>}
        </div>
        <span className="arch-summary" role="status">{summaryLoading && initialLoading ? "读取归档会话…" : summaryText}</span>
      </div>
      <div className="arch-list-scroll" id="archListScroll" data-cr196-scroll>
        {initialLoading ? (
          <div className="arch-loading" role="status"><span className="spin" aria-hidden="true" />读取归档会话…</div>
        ) : trimmedKeyword && visibleGroups.length === 0 ? (
          <div className="arch-empty">
            <span className="arch-empty-ico"><Icon name="search" size={22} /></span>
            <b>没有匹配「{trimmedKeyword}」的归档会话</b>
            <p>试试更短的关键词，或清空搜索查看全部归档记录。</p>
            <button type="button" className="btn sm" data-act="clear-arch-search" onClick={() => { preserveExpansion.current = false; setKeyword(""); }}>清空搜索</button>
          </div>
        ) : !trimmedKeyword && projectFilter && visibleGroups.length === 0 ? (
          <div className="arch-empty">
            <span className="arch-empty-ico"><Icon name="inbox" size={22} /></span>
            <b>「{selectedProjectName}」暂无归档会话</b>
            <p>可选择其他项目，或切换为「全部项目」查看。</p>
            <button type="button" className="btn sm" data-act="clear-arch-project" onClick={() => { preserveExpansion.current = false; setProjectFilter(""); }}>查看全部项目</button>
          </div>
        ) : visibleGroups.map((group) => {
          const isExpanded = Boolean(expanded[group.key]);
          const rows = itemsByKey[group.key] ?? [];
          const phase = phaseByKey[group.key];
          const total = totalsByKey[group.key] ?? group.count;
          const remaining = Math.max(0, total - rows.length);
          return (
            <section className="arch-group" key={group.key} data-arch-project={group.projectId ?? ""} data-arch-key={group.key} aria-label={`${group.name} 的归档会话`}>
              <button
                type="button" className="arch-group-head" data-act="toggle-arch-group" data-group-key={group.key}
                aria-expanded={isExpanded} aria-controls={`arch-group-${group.key}`} onClick={() => toggleGroup(group)}
              >
                <span className="arch-group-chev" aria-hidden="true"><Icon name="chevronRight" size={12} /></span>
                <span className="arch-group-ico" aria-hidden="true"><Icon name="folder" size={12} /></span>
                <span className="arch-group-name" title={group.name}>{group.name}</span>
                {!inWorkspace(group.projectId) && <span className="tag">未加入工作区</span>}
                <span className="arch-group-count" title={`${group.count} 条已归档`}>{group.count}</span>
              </button>
              <div className="arch-group-body" id={`arch-group-${group.key}`} hidden={!isExpanded}>
                {isExpanded && phase === "loading" && rows.length === 0 ? (
                  <div className="arch-loading" role="status"><span className="spin" aria-hidden="true" />正在加载归档记录…</div>
                ) : null}
                {isExpanded && rows.map((item) => (
                  <div
                    key={item.id}
                    className="arch-row"
                    role="button"
                    tabIndex={0}
                    data-arch-id={item.id}
                    aria-label={`查看归档会话：${item.title}`}
                    onClick={() => openViewer(item)}
                    onKeyDown={(event) => {
                      if (event.target !== event.currentTarget || event.nativeEvent.isComposing) return;
                      if (event.key === "Enter" || event.key === " ") { event.preventDefault(); openViewer(item); }
                    }}
                  >
                    <div className="arch-row-main">
                      <div className="arch-row-title" title={item.title}>{item.title || "未命名会话"}</div>
                      <div className="arch-row-meta">归档于 {fmtTime(item.archivedAt)} · 最后更新 {fmtTime(item.updatedAt)} · {item.messageCount} 条消息</div>
                    </div>
                    <div className="arch-row-actions">
                      <button type="button" className="arch-action" data-act="open-archived" title="查看归档会话（只读）" aria-label={`查看归档会话：${item.title}`} onClick={(event) => { event.stopPropagation(); openViewer(item); }}><Icon name="eye" size={12} />查看</button>
                      <button type="button" className="arch-action" data-act="restore-archived" title="恢复到原项目历史" aria-label={`恢复会话：${item.title}`} disabled={busy} onClick={(event) => { event.stopPropagation(); void restore(item); }}><Icon name="undo" size={12} />恢复</button>
                      <button type="button" className="arch-trash" data-act="ask-delete-archived" title="永久删除" aria-label={`永久删除归档会话：${item.title}`} disabled={busy} onClick={(event) => { event.stopPropagation(); setConfirmDelete(item); }}><Icon name="trash" size={13} /></button>
                    </div>
                  </div>
                ))}
                {isExpanded && phase === "idle" && rows.length > 0 && remaining > 0 ? (
                  <button type="button" className="arch-load-more" data-act="load-more-archived" data-group-key={group.key} onClick={() => loadMore(group)}>
                    <Icon name="chevronDown" size={11} />加载更多 · 还有 {remaining} 条
                  </button>
                ) : null}
                {isExpanded && phase === "more" ? (
                  <div className="arch-loading" role="status"><span className="spin" aria-hidden="true" />正在加载更多…</div>
                ) : null}
              </div>
            </section>
          );
        })}
      </div>

      {viewing && (
        <div className="arch-modal-mask" onMouseDown={(event) => { if (event.target === event.currentTarget) closeViewer(); }}>
          <div className="arch-modal" role="dialog" aria-modal="true" aria-labelledby="archModalTitle">
            <header className="arch-modal-head">
              <div className="arch-modal-info">
                <div className="arch-v-title-row"><span className="arch-badge">已归档</span><b id="archModalTitle">{viewing.title || "未命名会话"}</b></div>
                <div className="arch-v-sub">
                  <span>{viewing.projectId ? archivedProjectName(projects, viewing.projectId) : "未归属项目"}</span><span className="sep">·</span>
                  <span>归档于 {fmtTime(viewing.archivedAt)}</span><span className="sep">·</span>
                  <span>最后更新 {fmtTime(viewing.updatedAt)}</span><span className="sep">·</span>
                  <span>{viewing.messageCount} 条消息</span>
                </div>
              </div>
              <div className="arch-modal-actions">
                <button type="button" className="btn primary sm" data-act="restore-archived" disabled={busy} onClick={() => void restore(viewing)}><Icon name="undo" size={13} />恢复会话</button>
                <button type="button" className="icon-btn arch-modal-close" data-act="close-archived" aria-label="关闭归档会话查看" title="关闭" onClick={closeViewer}><Icon name="x" size={15} /></button>
              </div>
            </header>
            <div className="arch-note"><Icon name="lock" size={12} />归档会话仅供只读查看；恢复后将回到「{viewing.projectId ? archivedProjectName(projects, viewing.projectId) : "未归属项目"}」的会话历史，可继续对话。</div>
            {messagesError ? (
              <div className="arch-empty arch-modal-state" role="alert">
                <span className="arch-empty-ico"><Icon name="alert" size={22} /></span>
                <b>无法读取归档会话内容</b><p>{messagesError}</p>
                <button type="button" className="btn sm" onClick={() => setViewReload((n) => n + 1)}>重试</button>
              </div>
            ) : messages === null ? (
              <div className="arch-loading arch-modal-state" role="status"><span className="spin" aria-hidden="true" />正在读取归档会话…</div>
            ) : (
              <div className="arch-modal-msgs">
                <MessageList msgs={messages.map(fromChatMessage)} projectId={viewing.projectId ?? undefined} readOnly visible sessionKey={viewing.id} />
              </div>
            )}
          </div>
        </div>
      )}

      {confirmDelete && (
        <Modal
          title="永久删除归档会话？"
          width={470}
          onClose={() => { if (!busy) setConfirmDelete(null); }}
          footer={<>
            <button type="button" className="btn" disabled={busy} onClick={() => setConfirmDelete(null)}>取消</button>
            <button type="button" className="btn danger" disabled={busy} onClick={() => void removeConfirmed()}>{busy ? "删除中…" : "永久删除"}</button>
          </>}
        >
          <div className="arch-confirm">
            <span className="arch-confirm-ico" aria-hidden="true"><Icon name="trash" size={15} /></span>
            <p>将永久删除归档会话 <b>「{confirmDelete.title}」</b> 及其全部消息，<b>无法恢复</b>。不会影响项目和其他会话。</p>
          </div>
        </Modal>
      )}
    </div>
  );
}
