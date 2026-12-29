import { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState } from "react";
import * as api from "@/api";
import type { Project, SessionMeta } from "@/api";
import { Icon } from "@/components/icons";
import { Modal, useToast } from "@/components/ui";
import { ChatPanel, type ChatController } from "@/modules/chat/ChatPanel";
import { draftInsertionIndex } from "@/modules/chat/HistoryBody";
import { notifyChatSessionsChanged, onChatSessionsChanged } from "@/modules/chat/sessionEvents";
import { copyText } from "@/modules/chat/clipboard";
import { requestOpenSession } from "@/modules/chat/sessionOpenIntent";
import { formatDur, getRuntime } from "@/modules/chat/sessionRuntime";
import { ToolHome, FileManager, emptyWorkbenchFileState, type WorkbenchFileState } from "@/modules/workbench/FileManager";
import { BrowserPane } from "@/modules/browser/BrowserPane";
import { officeFileList } from "@/modules/office/office-model";
import { ProjectFormModal } from "@/modules/projects/ProjectHome";
import { useApp } from "@/store/app";
import "@/modules/workbench/workbench.css";
import "./workspace.css";

/** CR-196：工作区。左侧“项目 -> 会话记录”二级树 + 中间复用 ChatPanel（同一份项目级会话数据）
 *  + 右侧沿用 AI 工作台工具卡片页 / 文件管理 / 浏览器。
 *  每个项目默认显示最近 5 条；执行中、当前选中与搜索命中会话始终可见。
 *  添加/移除项目只写工作区成员偏好（setting_default），不动项目与会话。 */

const WORKSPACE_KEY = "workspace.projects.v1";
const AUX_MIN_WIDTH = 1008;
const RECENT_LIMIT = 5;
/** CR-201：系统默认项目（固定置顶、不在项目管理显示、文件存放在 <数据根>/default-project）。 */
const DEFAULT_PROJECT_ID = "default";
const DEFAULT_PROJECT_FALLBACK: Project = {
  id: DEFAULT_PROJECT_ID,
  name: "默认项目",
  kind: "work",
  rootUri: "data/default-project",
  icon: "sparkles",
  iconColor: "blue",
  createdAt: 0,
  updatedAt: 0,
  owner: "",
  description: "系统默认项目，用于临时任务；文件保存在数据目录 default-project/",
  tags: [],
  storyTotal: 0,
  storyDone: 0,
  runningCount: 0,
};

type WsModal =
  | null
  | { type: "add"; selected: string[] }
  | { type: "remove"; projectId: string }
  | { type: "delete"; session: SessionMeta };

interface UndoToast { text: string; sessionId: string; projectId: string; }

const sortSessions = (list: SessionMeta[]): SessionMeta[] => [...list].sort((a, b) => {
  const pinDiff = ((b.pinnedAt ?? 0) > 0 ? 1 : 0) - ((a.pinnedAt ?? 0) > 0 ? 1 : 0);
  return pinDiff || b.updatedAt - a.updatedAt;
});

const errorText = (e: unknown) => (e instanceof Error ? e.message : String(e));

function fmtSessionTime(ts: number): string {
  if (!ts) return "—";
  const d = new Date(ts), now = new Date();
  const hm = `${String(d.getHours()).padStart(2, "0")}:${String(d.getMinutes()).padStart(2, "0")}`;
  if (d.toDateString() === now.toDateString()) return hm;
  if (d.toDateString() === new Date(now.getTime() - 86400000).toDateString()) return `昨天 ${hm}`;
  if (d.getFullYear() === now.getFullYear()) return `${d.getMonth() + 1}月${d.getDate()}日 ${hm}`;
  return `${d.getFullYear()}/${d.getMonth() + 1}/${d.getDate()}`;
}

export function WorkspaceHome() {
  const { openObject } = useApp();
  const toast = useToast();
  const [projects, setProjects] = useState<Project[]>([]);
  const [defaultProject, setDefaultProject] = useState<Project>(DEFAULT_PROJECT_FALLBACK);
  const [workspaceIds, setWorkspaceIds] = useState<string[] | null>(null);
  const [sessionsByProject, setSessionsByProject] = useState<Record<string, SessionMeta[]>>({});
  const [runningIds, setRunningIds] = useState<Set<string>>(new Set());
  const [selectedSessionId, setSelectedSessionId] = useState<string | null>(null);
  const [forcedProjectId, setForcedProjectId] = useState<string | null>(null);
  const [collapsed, setCollapsed] = useState<Set<string>>(new Set());
  const [expandedMore, setExpandedMore] = useState<Set<string>>(new Set());
  const [menuProject, setMenuProject] = useState<string | null>(null);
  const [addMenu, setAddMenu] = useState(false);
  const [createProjectOpen, setCreateProjectOpen] = useState(false);
  const [scrollToProjectId, setScrollToProjectId] = useState<string | null>(null);
  const [rowMenu, setRowMenu] = useState<string | null>(null);
  const [renameId, setRenameId] = useState<string | null>(null);
  const [renameValue, setRenameValue] = useState("");
  const [search, setSearch] = useState("");
  const [modal, setModal] = useState<WsModal>(null);
  const [undoToast, setUndoToast] = useState<UndoToast | null>(null);
  const [controller, setController] = useState<ChatController | null>(null);
  const [pendingNewProject, setPendingNewProject] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [auxOpen, setAuxOpen] = useState(false);
  const [auxTool, setAuxTool] = useState<"home" | "files" | "browser">("home");
  const [fileState, setFileState] = useState<WorkbenchFileState>(() => emptyWorkbenchFileState());
  const [auxOverlay, setAuxOverlay] = useState(false);
  const [mobileConv, setMobileConv] = useState(false);
  const [extraCounts, setExtraCounts] = useState<Record<string, number>>({});
  const rootRef = useRef<HTMLDivElement>(null);
  const undoToastTimer = useRef<number | null>(null);
  const workspaceIdsRef = useRef<string[] | null>(null);
  const sessionsRef = useRef<Record<string, SessionMeta[]>>({});
  const selectedRef = useRef<string | null>(null);
  const busyRef = useRef(false);
  const controllerProjectRef = useRef<string | null>(null);
  const intendedSessionRef = useRef<string | null>(null);
  const pendingReadIdsRef = useRef<Set<string>>(new Set());
  const renameInputRef = useRef<HTMLInputElement | null>(null);
  workspaceIdsRef.current = workspaceIds;
  sessionsRef.current = sessionsByProject;
  selectedRef.current = selectedSessionId;
  busyRef.current = busy;

  const allSessions = useMemo(() => Object.values(sessionsByProject).flat(), [sessionsByProject]);
  const selectedSession = useMemo(
    () => (selectedSessionId ? allSessions.find((s) => s.id === selectedSessionId) ?? null : null),
    [allSessions, selectedSessionId],
  );
  const chatProjectId = selectedSession?.projectId ?? forcedProjectId ?? null;
  const chatProject = useMemo(() => {
    if (!chatProjectId) return null;
    if (chatProjectId === DEFAULT_PROJECT_ID) return defaultProject;
    return projects.find((p) => p.id === chatProjectId) ?? null;
  }, [defaultProject, projects, chatProjectId]);
  const projectName = useCallback(
    (id: string | null) => {
      if (!id) return "项目";
      if (id === DEFAULT_PROJECT_ID) return defaultProject.name;
      return projects.find((p) => p.id === id)?.name ?? "项目";
    },
    [defaultProject.name, projects],
  );
  const controllerLiveRef = useRef<{ projectId: string | null; controller: ChatController } | null>(null);
  const handleController = useCallback((next: ChatController | null) => {
    if (next) {
      controllerLiveRef.current = { projectId: chatProjectId, controller: next };
      controllerProjectRef.current = chatProjectId;
      setController(next);
      return;
    }
    // CR-209：跨项目切换时旧 ChatPanel 的卸载通知可能晚到；只接受本项目实例的清空。
    if (controllerProjectRef.current === chatProjectId) {
      controllerLiveRef.current = null;
      controllerProjectRef.current = null;
      setController(null);
    }
  }, [chatProjectId]);

  const patchSessionUnread = useCallback((sessionId: string, unread: string | null) => {
    setSessionsByProject((prev) => {
      let changed = false;
      const next: Record<string, SessionMeta[]> = {};
      for (const [pid, list] of Object.entries(prev)) {
        let listChanged = false;
        const updated = list.map((s) => {
          if (s.id !== sessionId) return s;
          if ((s.unread ?? null) === unread) return s;
          listChanged = true;
          return { ...s, unread };
        });
        if (listChanged) {
          changed = true;
          next[pid] = updated;
        } else {
          next[pid] = list;
        }
      }
      return changed ? next : prev;
    });
  }, []);

  const markSessionReadImmediate = useCallback((session: SessionMeta) => {
    const raw = (session.unread ?? "").trim();
    if (!raw || raw.toLowerCase() === "none") return;
    if (pendingReadIdsRef.current.has(session.id)) return;
    const previousUnread = session.unread;
    pendingReadIdsRef.current.add(session.id);
    patchSessionUnread(session.id, null);
    void api.chatSessionUpdate({ id: session.id, unread: "" }).then(() => {
      pendingReadIdsRef.current.delete(session.id);
      notifyChatSessionsChanged({ projectId: session.projectId ?? undefined, sessionId: session.id, read: true });
    }).catch(() => {
      pendingReadIdsRef.current.delete(session.id);
      patchSessionUnread(session.id, previousUnread ?? null);
      notifyChatSessionsChanged({ projectId: session.projectId ?? undefined, sessionId: session.id, unread: previousUnread ?? null });
    });
  }, [patchSessionUnread]);

  const loadSessions = useCallback(async (ids: string[]): Promise<Record<string, SessionMeta[]>> => {
    const pairs = await Promise.all(ids.map(async (pid) => {
      try { return [pid, await api.chatSessions(pid)] as const; }
      catch { return [pid, [] as SessionMeta[]] as const; }
    }));
    const map: Record<string, SessionMeta[]> = {};
    for (const [pid, list] of pairs) {
      map[pid] = sortSessions(list.map((s) => (pendingReadIdsRef.current.has(s.id) ? { ...s, unread: null } : s)));
    }
    setSessionsByProject(map);
    const all = Object.values(map).flat();
    const statuses = await Promise.all(all.map(async (s) => [s.id, await api.chatStatus(s.id).catch(() => false)] as const));
    setRunningIds(new Set(statuses.filter(([, running]) => running).map(([id]) => id)));
    return map;
  }, []);

  const refreshSessions = useCallback(async () => {
    const ids = workspaceIdsRef.current;
    if (!ids) return;
    await loadSessions([...ids, DEFAULT_PROJECT_ID]);
  }, [loadSessions]);

  // 初次加载：项目列表 + 默认项目 + 工作区成员 + 各项目会话。
  useEffect(() => {
    let alive = true;
    void (async () => {
      const [ps, def, stored] = await Promise.all([
        api.listProjects().catch(() => [] as Project[]),
        api.workspaceDefaultProject().catch(() => DEFAULT_PROJECT_FALLBACK),
        api.getSetting(WORKSPACE_KEY).catch(() => null),
      ]);
      if (!alive) return;
      const ordinary = ps.filter((p) => p.id !== DEFAULT_PROJECT_ID);
      setProjects(ordinary);
      setDefaultProject(def && def.id === DEFAULT_PROJECT_ID ? { ...DEFAULT_PROJECT_FALLBACK, ...def } : DEFAULT_PROJECT_FALLBACK);
      let ids: string[] = [];
      if (stored) {
        try {
          const parsed = JSON.parse(stored);
          if (Array.isArray(parsed)) ids = parsed.filter((x): x is string => typeof x === "string");
        } catch { ids = []; }
      }
      ids = ids.filter((id) => id !== DEFAULT_PROJECT_ID && ordinary.some((p) => p.id === id));
      setWorkspaceIds(ids);
      const map = await loadSessions([...ids, DEFAULT_PROJECT_ID]);
      if (!alive) return;
      const current = selectedRef.current;
      const keepCurrent = Boolean(current && Object.values(map).some((list) => list.some((s) => s.id === current)));
      if (!keepCurrent) {
        const first = ids.map((pid) => map[pid]?.[0]).find((s): s is SessionMeta => Boolean(s)) ?? null;
        setSelectedSessionId(first?.id ?? null);
        if (first) markSessionReadImmediate(first);
      }
    })();
    return () => { alive = false; };
  }, [loadSessions, markSessionReadImmediate]);

  // 会话集合跨入口变更（工作区 / 项目窗口 / 设置归档）时刷新树与运行态。
  useEffect(() => {
    return onChatSessionsChanged((detail) => {
      const readOnlySync = Boolean(
        detail.sessionId
        && (detail.read || detail.unread !== undefined)
        && !detail.archived
        && !detail.deleted
        && !detail.restored
        && typeof detail.title !== "string",
      );
      if (readOnlySync && detail.sessionId) {
        patchSessionUnread(detail.sessionId, detail.read ? null : (detail.unread ?? null));
        return;
      }
      void refreshSessions();
      const restoredProject = detail.projectId;
      const restoredVisible = Boolean(restoredProject && (restoredProject === DEFAULT_PROJECT_ID || workspaceIdsRef.current?.includes(restoredProject)));
      if (detail.restored && detail.sessionId && restoredVisible && restoredProject) {
        intendedSessionRef.current = detail.sessionId;
        setSelectedSessionId(detail.sessionId);
        setForcedProjectId(restoredProject);
        setMobileConv(true);
        setCollapsed((prev) => {
          if (!prev.has(restoredProject)) return prev;
          const next = new Set(prev);
          next.delete(restoredProject);
          return next;
        });
      }
    });
  }, [patchSessionUnread, refreshSessions]);

  useEffect(() => {
    const onFocus = () => { void refreshSessions(); };
    window.addEventListener("focus", onFocus);
    return () => window.removeEventListener("focus", onFocus);
  }, [refreshSessions]);

  // 项目菜单外点 / Escape 关闭。
  useEffect(() => {
    if (!menuProject) return;
    const onDown = (event: PointerEvent) => {
      if (event.target instanceof Element && event.target.closest("[data-ws-project-menu]")) return;
      setMenuProject(null);
    };
    const onKey = (event: KeyboardEvent) => {
      if (event.key === "Escape") setMenuProject(null);
    };
    document.addEventListener("pointerdown", onDown, true);
    document.addEventListener("keydown", onKey, true);
    return () => {
      document.removeEventListener("pointerdown", onDown, true);
      document.removeEventListener("keydown", onKey, true);
    };
  }, [menuProject]);

  // 会话行「…」菜单外点 / Escape 关闭（互斥打开项目菜单）。
  useEffect(() => {
    if (!rowMenu) return;
    const onDown = (event: PointerEvent) => {
      if (event.target instanceof Element && event.target.closest("[data-ws-row-menu], [data-ws-row-menu-trigger]")) return;
      setRowMenu(null);
    };
    const onKey = (event: KeyboardEvent) => {
      if (event.key !== "Escape" || event.isComposing) return;
      event.stopPropagation();
      setRowMenu(null);
    };
    document.addEventListener("pointerdown", onDown, true);
    document.addEventListener("keydown", onKey, true);
    return () => {
      document.removeEventListener("pointerdown", onDown, true);
      document.removeEventListener("keydown", onKey, true);
    };
  }, [rowMenu]);

  // 添加项目选项菜单外点 / Escape 关闭。
  useEffect(() => {
    if (!addMenu) return;
    const onDown = (event: PointerEvent) => {
      if (event.target instanceof Element && event.target.closest("[data-ws-add-menu], [data-ws-add-menu-trigger]")) return;
      setAddMenu(false);
    };
    const onKey = (event: KeyboardEvent) => {
      if (event.key !== "Escape" || event.isComposing) return;
      event.stopPropagation();
      setAddMenu(false);
    };
    document.addEventListener("pointerdown", onDown, true);
    document.addEventListener("keydown", onKey, true);
    return () => {
      document.removeEventListener("pointerdown", onDown, true);
      document.removeEventListener("keydown", onKey, true);
    };
  }, [addMenu]);

  // 新建项目后滚动工作区树使新项目可见。
  useEffect(() => {
    if (!scrollToProjectId) return;
    const el = Array.from(rootRef.current?.querySelectorAll<HTMLElement>(".ws-proj") ?? []).find((x) => x.dataset.project === scrollToProjectId);
    if (el) el.scrollIntoView({ block: "nearest" });
    setScrollToProjectId(null);
  }, [scrollToProjectId, projects, workspaceIds, sessionsByProject]);

  // 重命名输入聚焦并把光标移到末尾。
  useEffect(() => {
    if (!renameId) return;
    const input = renameInputRef.current;
    if (!input) return;
    input.focus({ preventScroll: true });
    const n = input.value.length;
    try { input.setSelectionRange(n, n); } catch { /* 选区兼容 */ }
  }, [renameId]);

  // 底部会话行菜单空间不足时向上展开，避免被树滚动区裁切。
  useLayoutEffect(() => {
    if (!rowMenu) return;
    const root = rootRef.current;
    const menu = root?.querySelector<HTMLElement>(`.ws-sess[data-session="${rowMenu}"] .ws-row-menu`);
    const scroller = root?.querySelector<HTMLElement>(".ws-tree-scroll");
    if (!menu || !scroller) return;
    const mr = menu.getBoundingClientRect();
    const cr = scroller.getBoundingClientRect();
    const row = menu.parentElement?.getBoundingClientRect();
    menu.classList.toggle("up", Boolean(row && mr.bottom > cr.bottom - 4 && row.top - mr.height >= cr.top));
  });

  // 辅助栏：内容宽度不足以同时容纳 左树288 + 会话≥360 + 辅助栏360 时改为覆盖层。
  useLayoutEffect(() => {
    const el = rootRef.current;
    if (!el) return;
    const update = () => setAuxOverlay(el.clientWidth < AUX_MIN_WIDTH);
    update();
    const observer = typeof ResizeObserver !== "undefined" ? new ResizeObserver(update) : null;
    observer?.observe(el);
    window.addEventListener("resize", update);
    return () => { observer?.disconnect(); window.removeEventListener("resize", update); };
  }, []);

  // 切换项目时重置文件管理会话内状态（与 UI-CR195 按项目隔离一致）。
  useEffect(() => {
    setFileState(emptyWorkbenchFileState());
    setAuxTool((prev) => (prev === "files" ? "home" : prev));
  }, [chatProjectId]);

  // ChatPanel 当前会话 -> 树选中同步（新建草稿、项目窗口"在项目中打开"等）。
  useEffect(() => {
    if (!chatProject || controllerProjectRef.current !== chatProject.id) return;
    // CR-200：未发送新会话草稿态不新增树行、不计数、不选中历史行。
    if (controller?.draftActive) {
      // CR-209：新挂载 ChatPanel 首屏空态可能瞬时报告草稿态；用户已显式点击的目标会话优先。
      if (intendedSessionRef.current) return;
      intendedSessionRef.current = null;
      setSelectedSessionId((prev) => (prev === null ? prev : null));
      return;
    }
    const currentId = controller?.currentId;
    if (!currentId) return;
    const intended = intendedSessionRef.current;
    if (intended && intended !== currentId && (sessionsRef.current[chatProject.id] ?? []).some((s) => s.id === intended)) return;
    if (intended === currentId) intendedSessionRef.current = null;
    setSelectedSessionId((prev) => (prev === currentId ? prev : currentId));
    const meta = sessionsRef.current[chatProject.id]?.find((s) => s.id === currentId);
    if (meta) setForcedProjectId(meta.projectId);
  }, [controller?.currentId, controller?.draftActive, chatProject]);

  // 树选中 -> ChatPanel 打开指定会话（不另建会话数据；同一 ChatPanel 实例）。
  useEffect(() => {
    if (!chatProject || !controller || controller.loading === "first") return;
    if (controllerProjectRef.current !== chatProject.id) return;
    // 仅响应用户显式选择（树点击 / 恢复 / 添加后自动选中）；ChatPanel 内部新建草稿等由 sync effect 同步过来，不回推旧选中。
    const targetId = intendedSessionRef.current;
    if (!targetId || targetId === controller.currentId) return;
    const cached = sessionsRef.current[chatProject.id]?.find((s) => s.id === targetId);
    if (cached) {
      controller.openSession(cached);
      return;
    }
    let alive = true;
    void api.chatSessionGet(targetId).then((meta) => {
      if (alive && controller.currentId !== targetId) controller.openSession(meta);
    }).catch(() => {});
    return () => { alive = false; };
  }, [controller, controller?.currentId, controller?.loading, selectedSessionId, chatProject]);

  // 项目行「+」：确保该项目的 ChatPanel 就绪后复用 controller.newSession() 创建草稿会话。
  useEffect(() => {
    if (!pendingNewProject || !chatProject || chatProject.id !== pendingNewProject || !controller) return;
    if (controllerProjectRef.current !== chatProject.id) return;
    if (controller.loading === "first") return;
    const live = controllerLiveRef.current;
    if (!live || live.projectId !== pendingNewProject) return;
    const pid = pendingNewProject;
    setPendingNewProject(null);
    setForcedProjectId(pid);
    intendedSessionRef.current = null;
    setSelectedSessionId(null);
    live.controller.newSession();
  }, [pendingNewProject, chatProject, controller]);

  const showUndoToast = useCallback((next: UndoToast) => {
    if (undoToastTimer.current !== null) window.clearTimeout(undoToastTimer.current);
    setUndoToast(next);
    undoToastTimer.current = window.setTimeout(() => { undoToastTimer.current = null; setUndoToast(null); }, 6000);
  }, []);
  useEffect(() => () => { if (undoToastTimer.current !== null) window.clearTimeout(undoToastTimer.current); }, []);

  // 添加项目弹窗：读取尚未加入工作区项目的有效会话数（仅数量，不改变任何数据）。
  useEffect(() => {
    if (modal?.type !== "add") return;
    let alive = true;
    const inWorkspace = new Set(workspaceIds ?? []);
    const pending = projects.filter((p) => !inWorkspace.has(p.id));
    void Promise.all(pending.map(async (p) => {
      try { const list = await api.chatSessions(p.id); return [p.id, list.length] as const; }
      catch { return [p.id, 0] as const; }
    })).then((pairs) => {
      if (!alive) return;
      setExtraCounts(Object.fromEntries(pairs));
    });
    return () => { alive = false; };
  }, [modal?.type, projects, workspaceIds]);

  const persistWorkspace = useCallback(async (nextIds: string[]) => {
    setWorkspaceIds(nextIds);
    try { await api.setSetting(WORKSPACE_KEY, JSON.stringify(nextIds)); }
    catch (e) { toast(`保存工作区失败：${errorText(e)}`, "err"); }
  }, [toast]);

  const selectSession = useCallback((session: SessionMeta) => {
    intendedSessionRef.current = session.id;
    setSelectedSessionId(session.id);
    setForcedProjectId(session.projectId);
    markSessionReadImmediate(session);
    setMenuProject(null);
    setAddMenu(false);
    setRowMenu(null);
    setRenameId(null);
    setRenameValue("");
    setMobileConv(true);
  }, [markSessionReadImmediate]);

  const toggleProject = useCallback((projectId: string) => {
    setCollapsed((prev) => {
      const next = new Set(prev);
      if (next.has(projectId)) next.delete(projectId); else next.add(projectId);
      return next;
    });
  }, []);

  const createInProject = useCallback((projectId: string) => {
    setMenuProject(null);
    setCollapsed((prev) => { if (!prev.has(projectId)) return prev; const next = new Set(prev); next.delete(projectId); return next; });
    setForcedProjectId(projectId);
    setMobileConv(true);
    if (projectId === DEFAULT_PROJECT_ID) toast("已在「默认项目」新建临时会话（草稿），文件存放在 data/default-project");
    if (chatProject?.id === projectId && controller) {
      setPendingNewProject(null);
      intendedSessionRef.current = null;
      setSelectedSessionId(null);
      controller.newSession();
      return;
    }
    intendedSessionRef.current = null;
    setSelectedSessionId(null);
    setPendingNewProject(projectId);
  }, [chatProject?.id, controller, toast]);

  const openInProject = useCallback((projectId: string) => {
    setMenuProject(null);
    const chosen = selectedSession && selectedSession.projectId === projectId
      ? selectedSession
      : sessionsRef.current[projectId]?.[0] ?? null;
    if (chosen) requestOpenSession(projectId, chosen.id);
    openObject({ page: "project", projectId, tab: "workbench" });
  }, [openObject, selectedSession]);

  const nextAfterRemoval = useCallback((projectId: string | null, removedId: string): SessionMeta | null => {
    const same = (projectId ? sessionsRef.current[projectId] ?? [] : []).filter((s) => s.id !== removedId);
    if (same[0]) return same[0];
    for (const pid of [...(workspaceIdsRef.current ?? []), DEFAULT_PROJECT_ID]) {
      if (pid === projectId) continue;
      const candidate = (sessionsRef.current[pid] ?? []).find((s) => s.id !== removedId);
      if (candidate) return candidate;
    }
    return null;
  }, []);

  const archiveSession = useCallback(async (session: SessionMeta) => {
    if (busyRef.current) return;
    if (runningIds.has(session.id) || controller?.runningIds.includes(session.id)) return;
    try { await api.chatSessionArchive(session.id); }
    catch (e) { toast(errorText(e), "err"); return; }
    if (selectedRef.current === session.id) {
      const next = nextAfterRemoval(session.projectId, session.id);
      intendedSessionRef.current = next?.id ?? null;
      setSelectedSessionId(next?.id ?? null);
      if (next?.projectId) setForcedProjectId(next.projectId);
    }
    notifyChatSessionsChanged({ projectId: session.projectId ?? undefined, sessionId: session.id, archived: true });
    showUndoToast({ text: `已归档会话「${session.title || "未命名会话"}」`, sessionId: session.id, projectId: session.projectId ?? "" });
  }, [controller?.runningIds, nextAfterRemoval, runningIds, showUndoToast, toast]);

  const undoArchive = useCallback(async (sessionId: string, projectId: string) => {
    if (busyRef.current) return;
    setUndoToast(null);
    if (undoToastTimer.current !== null) { window.clearTimeout(undoToastTimer.current); undoToastTimer.current = null; }
    try { await api.chatSessionRestore(sessionId); }
    catch (e) { toast(errorText(e), "err"); return; }
    if (projectId && (projectId === DEFAULT_PROJECT_ID || workspaceIdsRef.current?.includes(projectId))) {
      intendedSessionRef.current = sessionId;
      setSelectedSessionId(sessionId);
      setForcedProjectId(projectId);
      setMobileConv(true);
    }
    notifyChatSessionsChanged({ projectId: projectId || undefined, sessionId, restored: true });
    toast("已撤销归档，会话回到原位置");
  }, [toast]);

  const copySessionId = useCallback(async (session: SessionMeta) => {
    setRowMenu(null);
    const ok = await copyText(session.id);
    toast(ok ? `已复制会话 ID：${session.id}` : "复制失败，请手动复制", ok ? undefined : "err");
  }, [toast]);

  const forkSession = useCallback(async (session: SessionMeta) => {
    setRowMenu(null);
    if (busyRef.current || runningIds.has(session.id) || controller?.runningIds.includes(session.id)) return;
    setBusy(true);
    try {
      const meta = await api.chatSessionFork(session.id);
      const pid = meta.projectId ?? session.projectId;
      if (pid) {
        setSessionsByProject((prev) => ({ ...prev, [pid]: sortSessions([meta, ...(prev[pid] ?? []).filter((x) => x.id !== meta.id)]) }));
        setCollapsed((prev) => { if (!prev.has(pid)) return prev; const next = new Set(prev); next.delete(pid); return next; });
        setForcedProjectId(pid);
      }
      intendedSessionRef.current = meta.id;
      setSelectedSessionId(meta.id);
      setMobileConv(true);
      notifyChatSessionsChanged({ projectId: pid ?? undefined, sessionId: meta.id });
      toast("已分叉会话，上下文已保留");
    } catch (e) {
      toast(errorText(e), "err");
    } finally {
      setBusy(false);
    }
  }, [controller?.runningIds, runningIds, toast]);

  const pinSession = useCallback(async (session: SessionMeta) => {
    setRowMenu(null);
    if (busyRef.current) return;
    const next = !((session.pinnedAt ?? 0) > 0);
    setBusy(true);
    try {
      const updated = await api.chatSessionPin(session.id, next);
      if (session.projectId) {
        setSessionsByProject((prev) => {
          const list = (prev[session.projectId as string] ?? []).map((x) => (x.id === session.id ? { ...x, ...updated } : x));
          return { ...prev, [session.projectId as string]: sortSessions(list) };
        });
      }
      notifyChatSessionsChanged({ projectId: session.projectId ?? undefined, sessionId: session.id });
      toast(next ? "已置顶会话" : "已取消置顶");
    } catch (e) {
      toast(errorText(e), "err");
    } finally {
      setBusy(false);
    }
  }, [toast]);

  const startRename = useCallback((session: SessionMeta) => {
    setRowMenu(null);
    setMenuProject(null);
    setRenameId(session.id);
    setRenameValue(session.title || "未命名会话");
  }, []);

  const commitRename = useCallback(async (session: SessionMeta) => {
    if (busyRef.current) return;
    const next = renameValue.trim();
    if (!next) { toast("标题不能为空", "warn"); return; }
    setBusy(true);
    try {
      await api.chatSessionUpdate({ id: session.id, title: next });
      if (session.projectId) {
        setSessionsByProject((prev) => ({
          ...prev,
          [session.projectId as string]: (prev[session.projectId as string] ?? []).map((x) => (x.id === session.id ? { ...x, title: next } : x)),
        }));
      }
      setRenameId(null);
      setRenameValue("");
      notifyChatSessionsChanged({ projectId: session.projectId ?? undefined, sessionId: session.id, title: next });
      toast("已重命名");
    } catch (e) {
      toast(errorText(e), "err");
    } finally {
      setBusy(false);
    }
  }, [renameValue, toast]);

  const confirmDelete = useCallback(async (session: SessionMeta) => {
    if (busyRef.current) return;
    setBusy(true);
    try {
      await api.chatSessionDelete(session.id);
      setModal(null);
      if (selectedRef.current === session.id) {
        const next = nextAfterRemoval(session.projectId, session.id);
        setSelectedSessionId(next?.id ?? null);
        if (next?.projectId) setForcedProjectId(next.projectId);
      }
      notifyChatSessionsChanged({ projectId: session.projectId ?? undefined, sessionId: session.id, deleted: true });
      toast(`已删除会话「${session.title || "未命名会话"}」`);
    } catch (e) {
      toast(errorText(e), "err");
    } finally {
      setBusy(false);
    }
  }, [nextAfterRemoval, toast]);

  const confirmAdd = useCallback(async () => {
    if (!modal || modal.type !== "add" || modal.selected.length === 0) return;
    const current = workspaceIdsRef.current ?? [];
    const ids = modal.selected.slice();
    const nextIds = [...current, ...ids.filter((id) => !current.includes(id))];
    setModal(null);
    await persistWorkspace(nextIds);
    const map = await loadSessions([...nextIds, DEFAULT_PROJECT_ID]);
    setCollapsed((prev) => { const next = new Set(prev); ids.forEach((id) => next.delete(id)); return next; });
    const currentSelected = selectedRef.current;
    if (!currentSelected || !Object.values(map).some((list) => list.some((s) => s.id === currentSelected))) {
      for (const id of ids) {
        const first = map[id]?.[0];
        if (first) { intendedSessionRef.current = first.id; setSelectedSessionId(first.id); setForcedProjectId(id); break; }
      }
    }
    toast(`已添加 ${ids.length} 个项目到工作区`);
  }, [loadSessions, modal, persistWorkspace, toast]);

  const confirmRemove = useCallback(async (projectId: string) => {
    if (projectId === DEFAULT_PROJECT_ID) {
      setModal(null);
      setMenuProject(null);
      toast("默认项目固定在工作区，不能移除", "warn");
      return;
    }
    const nextIds = (workspaceIdsRef.current ?? []).filter((id) => id !== projectId);
    setModal(null);
    setMenuProject(null);
    await persistWorkspace(nextIds);
    toast(`已从工作区移除「${projectName(projectId)}」，项目和会话记录不受影响`);
  }, [persistWorkspace, projectName, toast]);

  useEffect(() => {
    const onProjectsChanged = () => { api.listProjects().then((ps) => setProjects(ps.filter((p) => p.id !== DEFAULT_PROJECT_ID))).catch(() => {}); };
    window.addEventListener("app:projects-changed", onProjectsChanged);
    return () => window.removeEventListener("app:projects-changed", onProjectsChanged);
  }, []);

  const addCreatedProjectToWorkspace = useCallback(async (created: Project) => {
    setProjects((prev) => (prev.some((p) => p.id === created.id) ? prev.map((p) => (p.id === created.id ? created : p)) : [...prev, created]));
    const current = workspaceIdsRef.current ?? [];
    const nextIds = current.includes(created.id) ? current : [...current, created.id];
    setCollapsed((prev) => { if (!prev.has(created.id)) return prev; const next = new Set(prev); next.delete(created.id); return next; });
    await persistWorkspace(nextIds);
    await loadSessions([...nextIds, DEFAULT_PROJECT_ID]);
    setScrollToProjectId(created.id);
  }, [loadSessions, persistWorkspace]);

  const openAddMenu = useCallback(() => {
    setMenuProject(null);
    setRowMenu(null);
    setRenameId(null);
    setAddMenu(true);
  }, []);

  const q = search.trim().toLowerCase();
  const wsProjects = useMemo(
    () => (workspaceIds ?? []).map((id) => projects.find((p) => p.id === id)).filter((p): p is Project => Boolean(p)),
    [projects, workspaceIds],
  );
  const buildGroup = useCallback((project: Project) => {
    const all = sessionsByProject[project.id] ?? [];
    const projectMatches = Boolean(q) && project.name.toLowerCase().includes(q);
    const filtered = q ? (projectMatches ? all : all.filter((s) => s.title.toLowerCase().includes(q))) : all;
    return { project, all, filtered, projectMatches };
  }, [q, sessionsByProject]);
  const defaultGroup = useMemo(() => buildGroup(defaultProject), [buildGroup, defaultProject]);
  const defaultVisible = !q || defaultGroup.projectMatches || defaultGroup.filtered.length > 0;
  const ordinaryGroups = useMemo(
    () => wsProjects.map((project) => buildGroup(project)).filter((g) => !q || g.projectMatches || g.filtered.length > 0),
    [buildGroup, q, wsProjects],
  );
  const groups = useMemo(
    () => (defaultVisible ? [defaultGroup, ...ordinaryGroups] : ordinaryGroups),
    [defaultGroup, defaultVisible, ordinaryGroups],
  );
  const matchedCount = groups.reduce((n, g) => n + g.filtered.length, 0);
  const totalProjects = wsProjects.length + 1;
  const totalActiveSessions = useMemo(
    () => wsProjects.reduce((n, p) => n + (sessionsByProject[p.id]?.length ?? 0), (sessionsByProject[DEFAULT_PROJECT_ID] ?? []).length),
    [sessionsByProject, wsProjects],
  );

  const sessionMetaText = (s: SessionMeta): string => {
    const rt = getRuntime(s.id);
    const tokens = rt.tokensIn + rt.tokensOut;
    const dur = rt.modelMs + rt.toolMs;
    return [fmtSessionTime(s.updatedAt), tokens > 0 ? (tokens >= 10000 ? `${(tokens / 1000).toFixed(1)}k tok` : `${tokens} tok`) : "—", dur > 0 ? formatDur(dur) : "—"].join(" · ");
  };

  const renderSession = (s: SessionMeta) => {
    const running = runningIds.has(s.id) || Boolean(controller?.runningIds.includes(s.id));
    const active = selectedSessionId === s.id;
    const title = s.title || "未命名会话";
    const pinned = (s.pinnedAt ?? 0) > 0;
    const menuOpen = rowMenu === s.id;
    const editing = renameId === s.id;
    // CR-202：已读会话不显示灰点；仅未读会话显示状态点（运行中优先显示旋转标记）。
    const unreadValue = (s.unread ?? "").toLowerCase();
    const unreadTone = running ? null
      : !unreadValue || unreadValue === "none" ? null
      : ["success", "green", "done"].includes(unreadValue) ? "good"
      : ["failed", "failure", "error", "red"].includes(unreadValue) ? "bad"
      : "warn";
    const unreadLabel = unreadTone === "good" ? "未读 · 成功" : unreadTone === "bad" ? "未读 · 失败" : unreadTone === "warn" ? "待处理" : undefined;
    const closeMenu = () => setRowMenu(null);
    return (
      <div
        key={s.id}
        className={`ws-sess${active ? " active" : ""}${running ? " running" : ""}${menuOpen ? " menu-open" : ""}`}
        role="listitem"
        tabIndex={0}
        data-session={s.id}
        data-project={s.projectId}
        aria-current={active ? "true" : undefined}
        aria-label={`${title}${running ? "（执行中）" : unreadLabel ? `（${unreadLabel}）` : ""}`}
        onClick={() => selectSession(s)}
        onKeyDown={(event) => {
          if (event.target !== event.currentTarget || event.nativeEvent.isComposing) return;
          if (event.key === "Enter" || event.key === " ") { event.preventDefault(); selectSession(s); }
        }}
      >
        {running && <span className="ws-mk run" role="status" aria-label="运行中" title="运行中" />}
        {unreadTone && <span className={`ws-mk dot-${unreadTone}`} role="img" aria-label={unreadLabel} title={unreadLabel} data-ws-unread />}
        <div className="ws-sess-main">
          {editing ? (
            <input
              ref={renameInputRef}
              id="wsRenameInput"
              className="ws-rename-input"
              data-rename-id={s.id}
              value={renameValue}
              maxLength={200}
              aria-label="重命名会话标题"
              onClick={(event) => event.stopPropagation()}
              onChange={(event) => setRenameValue(event.currentTarget.value)}
              onBlur={() => { if (renameId === s.id && !busyRef.current) void commitRename(s); }}
              onKeyDown={(event) => {
                if (event.nativeEvent.isComposing) return;
                if (event.key === "Enter") { event.preventDefault(); event.stopPropagation(); void commitRename(s); }
                else if (event.key === "Escape") { event.preventDefault(); event.stopPropagation(); setRenameId(null); setRenameValue(""); }
              }}
            />
          ) : (
            <div className="ws-sess-title" title={title}>{pinned && <span className="ws-pin-ic" aria-hidden="true"><Icon name="arrowUp" size={11} /></span>}{title}</div>
          )}
          {!running && <div className="ws-sess-meta">{sessionMetaText(s)}</div>}
        </div>
        <div className="ws-sess-actions">
          <button
            type="button" className="ws-more-btn" data-ws-row-menu-trigger data-act="row-menu" data-session={s.id}
            aria-haspopup="menu" aria-expanded={menuOpen} title="更多操作" aria-label={`更多操作：${title}`}
            onClick={(event) => { event.stopPropagation(); setMenuProject(null); setRenameId(null); setRowMenu((prev) => (prev === s.id ? null : s.id)); }}
          ><Icon name="more" size={14} /></button>
        </div>
        {menuOpen && (
          <div className="ws-row-menu" role="menu" aria-label="会话操作" data-ws-row-menu onClick={(event) => event.stopPropagation()}>
            <button type="button" role="menuitem" data-act="copy-id" data-session={s.id} onClick={() => void copySessionId(s)}><Icon name="copy" size={13} />复制会话 ID</button>
            <button type="button" role="menuitem" data-act="fork-session" data-session={s.id} disabled={running} title={running ? "会话正在执行，结束或停止后再分叉" : undefined} onClick={() => { closeMenu(); void forkSession(s); }}><Icon name="branch" size={13} />分叉会话</button>
            <button type="button" role="menuitem" data-act="pin-session" data-session={s.id} onClick={() => { closeMenu(); void pinSession(s); }}><Icon name="arrowUp" size={13} />{pinned ? "取消置顶" : "置顶"}</button>
            <button type="button" role="menuitem" data-act="rename-session" data-session={s.id} onClick={() => startRename(s)}><Icon name="pen" size={13} />重命名</button>
            <div className="ws-row-menu-sep" aria-hidden="true" />
            <button type="button" role="menuitem" data-act="archive-session" data-session={s.id} disabled={running} title={running ? "会话正在执行，停止后可归档" : undefined} onClick={() => { closeMenu(); void archiveSession(s); }}><Icon name="inbox" size={13} />归档会话</button>
            <button type="button" role="menuitem" className="danger" data-act="ask-delete-session" data-session={s.id} disabled={running} title={running ? "会话正在执行，停止后可删除" : undefined} onClick={() => { closeMenu(); setModal({ type: "delete", session: s }); }}><Icon name="trash" size={13} />删除会话</button>
          </div>
        )}
      </div>
    );
  };

  const draftProjectId = !q && chatProject && controllerProjectRef.current === chatProject.id && controller?.draftActive
    ? chatProject.id
    : null;
  const draftHasContent = Boolean(draftProjectId && controller?.draftHasContent);

  const renderDraftRow = (projectId: string) => (
    <div
      key={`__ws-draft-${projectId}`}
      className="ws-sess ws-sess-draft active"
      role="listitem"
      tabIndex={0}
      data-ws-draft="true"
      data-project={projectId}
      aria-current="true"
    >
      <div className="ws-sess-main">
        <div className="ws-sess-title-row">
          <span className="ws-sess-title">新会话</span>
          <span className="ws-draft-pill">草稿</span>
        </div>
        <div className="ws-sess-meta">{draftHasContent ? "草稿已暂存 · 未发送" : "未发送 · 离开不保留"}</div>
      </div>
    </div>
  );

  const renderGroup = (g: { project: Project; all: SessionMeta[]; filtered: SessionMeta[]; projectMatches: boolean }) => {
    const { project, all, filtered } = g;
    const isDefault = project.id === DEFAULT_PROJECT_ID;
    const isDraftHere = draftProjectId === project.id;
    const expanded = q ? true : !collapsed.has(project.id);
    const base = all.filter((s, i) => i < RECENT_LIMIT || runningIds.has(s.id) || Boolean(controller?.runningIds.includes(s.id)) || s.id === selectedSessionId);
    const isMore = expandedMore.has(project.id);
    const shown = q ? filtered : isMore ? all : base;
    const hiddenCount = q || isMore ? 0 : Math.max(0, all.length - base.length);
    const canCollapse = !q && isMore && all.length > base.length;
    const menuOpen = !isDefault && menuProject === project.id;
    const newSessionLabel = isDefault ? "在默认项目新建临时会话" : `在「${project.name}」新建会话`;
    const draftIdx = isDraftHere ? draftInsertionIndex(shown) : -1;
    return (
      <div
        key={project.id}
        className={`ws-proj${isDefault ? " ws-proj--default" : ""}`}
        data-project={project.id}
        data-default-project={isDefault ? "true" : undefined}
      >
        <div className={`ws-proj-head${menuOpen ? " menu-open" : ""}`}>
          <button
            type="button" className="ws-proj-toggle" data-act="toggle-project" data-project={project.id}
            aria-expanded={expanded} aria-controls={`ws-sess-${project.id}`}
            title={isDefault ? "默认项目 · 临时任务文件存放在 data/default-project" : undefined}
            onClick={() => { if (!q) toggleProject(project.id); }}
          >
            <span className="ws-chev"><Icon name="chevronRight" size={12} /></span>
            <span className="ws-proj-ico"><Icon name={isDefault ? "sparkles" : "folder"} size={13} /></span>
            <span className="ws-proj-name" title={project.name}>{project.name}</span>
            {isDefault && <span className="ws-proj-badge">默认</span>}
          </button>
          <div className="ws-proj-actions">
            <button type="button" className="ws-mini" data-act="new-session" data-project={project.id} title={newSessionLabel} aria-label={newSessionLabel} onClick={() => createInProject(project.id)}><Icon name="plus" size={14} /></button>
            {!isDefault && (
              <button type="button" className="ws-mini" data-ws-project-menu data-act="project-menu" data-project={project.id} aria-haspopup="menu" aria-expanded={menuOpen} title="项目操作" aria-label={`「${project.name}」项目操作`} onClick={() => setMenuProject((prev) => (prev === project.id ? null : project.id))}><Icon name="more" size={14} /></button>
            )}
          </div>
        </div>
        {menuOpen && (
          <div className="ws-proj-menu" role="menu" aria-label={`「${project.name}」项目操作`} data-ws-project-menu>
            <button type="button" role="menuitem" data-act="open-project" onClick={() => openInProject(project.id)}><Icon name="monitor" size={13} />在项目中打开</button>
            <button type="button" role="menuitem" className="danger" data-act="ask-remove-project" onClick={() => { setMenuProject(null); setModal({ type: "remove", projectId: project.id }); }}><Icon name="x" size={13} />从工作区移除</button>
          </div>
        )}
        <div className="ws-sessions" id={`ws-sess-${project.id}`} role="list" aria-label={`${project.name} 的会话`} hidden={!expanded}>
          {!expanded ? null : q && shown.length === 0 ? (
            <div className="ws-proj-empty">项目名称匹配，当前没有有效会话</div>
          ) : !q && all.length === 0 && !isDraftHere ? (
            <div className="ws-proj-empty">暂无会话，点击项目右侧 + 新建会话</div>
          ) : (
            <>
              {isDraftHere ? (
                <>
                  {shown.slice(0, draftIdx).map((s) => renderSession(s))}
                  {renderDraftRow(project.id)}
                  {shown.slice(draftIdx).map((s) => renderSession(s))}
                </>
              ) : shown.map((s) => renderSession(s))}
              {hiddenCount > 0 && (
                <button type="button" className="ws-more" data-act="toggle-more" aria-expanded="false" onClick={() => setExpandedMore((prev) => new Set(prev).add(project.id))}>
                  <Icon name="chevronDown" size={12} />查看更多 · 还有 {hiddenCount} 条
                </button>
              )}
              {canCollapse && (
                <button type="button" className="ws-more" data-act="toggle-less" aria-expanded="true" onClick={() => setExpandedMore((prev) => { const next = new Set(prev); next.delete(project.id); return next; })}>
                  <Icon name="chevronUp" size={12} />收起
                </button>
              )}
            </>
          )}
        </div>
      </div>
    );
  };

  const loadingWorkspace = workspaceIds === null;
  const searchEmpty = Boolean(q) && groups.length === 0 && !loadingWorkspace;

  return (
    <>
      <div ref={rootRef} className="ws-shell" data-mobile-view={mobileConv ? "conv" : "tree"} data-ws-selected={selectedSessionId ?? ""} data-ws-controller={controller?.currentId ?? ""} data-ws-intended={intendedSessionRef.current ?? ""} data-ws-project={chatProject?.id ?? ""}>
        <aside className="ws-tree" aria-label="工作区会话">
          <div className="ws-tree-head">
            <span className="ws-tree-ico"><Icon name="workspace" size={15} /></span>
            <b>工作区</b>
            <span className="ws-count" title={`${totalProjects} 个项目 · ${totalActiveSessions} 个会话`}>{totalProjects} 个项目</span>
            <span className="ws-head-spacer" />
            <span className="ws-add-wrap">
              <button
                type="button" className="ws-add-btn" id="addProjectBtn" data-act="open-add-project" data-ws-add-menu-trigger
                aria-haspopup="menu" aria-expanded={addMenu} title="添加项目" aria-label="添加项目"
                onClick={() => { setMenuProject(null); setRowMenu(null); setRenameId(null); setAddMenu((prev) => !prev); }}
              ><Icon name="folderPlus" size={14} /></button>
              {addMenu && (
                <div className="ws-add-menu" role="menu" aria-label="添加项目" data-ws-add-menu>
                  <button type="button" role="menuitem" data-act="choose-existing-project" onClick={() => { setAddMenu(false); setModal({ type: "add", selected: [] }); }}>
                    <span className="ws-add-menu-ico" aria-hidden="true"><Icon name="folder" size={14} /></span>
                    <span><b>已有项目</b><small>从项目管理选择未加入的项目</small></span>
                  </button>
                  <button type="button" role="menuitem" data-act="choose-new-project" onClick={() => { setAddMenu(false); setCreateProjectOpen(true); }}>
                    <span className="ws-add-menu-ico" aria-hidden="true"><Icon name="folderPlus" size={14} /></span>
                    <span><b>新增项目</b><small>新建项目，同时显示在项目管理</small></span>
                  </button>
                </div>
              )}
            </span>
          </div>
          {!loadingWorkspace && (
            <div className="ws-search">
              <Icon name="search" size={13} />
              <input
                id="wsSearch" type="search" placeholder="搜索项目或会话" aria-label="搜索项目或会话"
                value={search} onChange={(event) => setSearch(event.currentTarget.value)} autoComplete="off" spellCheck={false}
              />
              {search && <button type="button" className="ws-search-clear" data-act="clear-search" aria-label="清空搜索" title="清空搜索" onClick={() => setSearch("")}><Icon name="x" size={11} /></button>}
            </div>
          )}
          <div className="ws-tree-scroll" id="wsTreeScroll" data-cr196-scroll>
            {loadingWorkspace ? (
              <div className="ws-empty"><b>读取工作区…</b></div>
            ) : searchEmpty ? (
              <div className="ws-empty">
                <span className="ws-empty-ico"><Icon name="search" size={22} /></span>
                <b>没有匹配「{search.trim()}」的项目或会话</b>
                <p>试试更短的关键词，或清空搜索查看全部项目。</p>
                <button type="button" className="btn sm" data-act="clear-search" onClick={() => setSearch("")}>清空搜索</button>
              </div>
            ) : (
              <>
                {q && <div className="ws-search-hint" role="status">搜索「{search.trim()}」· 找到 {matchedCount} 个会话，显示全部匹配</div>}
                {defaultVisible && (
                  <div className="ws-default-group" aria-label="系统默认项目">
                    {renderGroup(defaultGroup)}
                  </div>
                )}
                {q ? ordinaryGroups.map((g) => renderGroup(g)) : ordinaryGroups.length > 0 && (
                  <div className="ws-proj-list" aria-label="普通项目">
                    {ordinaryGroups.map((g) => renderGroup(g))}
                  </div>
                )}
                {!wsProjects.length && !q && (
                  <div className="ws-empty ws-empty--inline">
                    <b>尚未添加常用项目</b>
                    <p>默认项目用于临时任务；常用项目可通过右上角「添加项目」加入工作区。</p>
                    <button type="button" className="btn sm" data-act="open-add-project" onClick={openAddMenu}><Icon name="folderPlus" size={13} />添加项目</button>
                  </div>
                )}
              </>
            )}
          </div>
        </aside>
        {loadingWorkspace ? (
          <section className="wb-conv ws-conv ws-conv-empty" aria-label="当前会话">
            <header className="conv-empty-head"><div className="conv-title-row"><b>工作区</b></div><div className="conv-sub">正在读取…</div></header>
          </section>
        ) : chatProject ? (
          <section className="wb-conv ws-conv" aria-label="当前会话">
            <button type="button" className="chat-iconbtn ws-back-list" aria-label="返回会话列表" title="返回会话列表" onClick={() => setMobileConv(false)}><Icon name="arrowLeft" size={16} /></button>
            <button
              type="button" className="chat-iconbtn wb-open-tools"
              aria-label={auxOpen ? "关闭侧边栏" : "打开侧边栏"} title={auxOpen ? "关闭侧边栏" : "打开侧边栏"}
              aria-expanded={auxOpen} aria-controls="workspace-aux" onClick={() => setAuxOpen((v) => !v)}
            ><Icon name="panelRight" size={16} /></button>
            <ChatPanel
              key={chatProject.id}
              projectId={chatProject.id}
              projectInfo={{ id: chatProject.id, name: chatProject.name, kind: chatProject.kind, rootUri: chatProject.rootUri, isDefault: chatProject.id === DEFAULT_PROJECT_ID }}
              rootUri={chatProject.rootUri}
              office={chatProject.kind === "work"}
              officeFiles={chatProject.kind === "work" ? officeFileList(chatProject.id) : undefined}
              visible
              variant="workbench"
              className="wb-chat-panel"
              onController={handleController}
            />
          </section>
        ) : (
          <section className="wb-conv ws-conv ws-conv-empty" aria-label="当前会话">
            <header className="conv-empty-head"><div className="conv-title-row"><b>工作区会话</b></div><div className="conv-sub">未选择会话</div></header>
            <div className="ws-conv-welcome">
              <span className="ws-empty-ico"><Icon name="message" size={22} /></span>
              <b>从左侧选择一个会话</b>
              <p>默认项目用于临时任务，点击它右侧的 + 可新建临时会话；普通项目可通过右上角「添加项目」加入工作区。</p>
            </div>
          </section>
        )}
        {auxOpen && chatProject && !loadingWorkspace && (
          <aside className={`ws-aux${auxOverlay ? " is-overlay" : ""}`} id="workspace-aux" data-tool={auxTool} aria-label="辅助栏">
            {auxTool === "home" && <ToolHome onOpenFiles={() => setAuxTool("files")} onOpenBrowser={() => setAuxTool("browser")} onClose={() => setAuxOpen(false)} />}
            {auxTool === "files" && (
              <FileManager
                key={`${chatProject.id}:${chatProject.rootUri}`}
                project={chatProject}
                state={fileState}
                onStateChange={setFileState}
                onBackHome={() => setAuxTool("home")}
                onClose={() => setAuxOpen(false)}
                maximized={false}
                onMaximize={() => {}}
                onOpenFile={(file) => toast(`请在项目「${chatProject.name}」的编码页签打开 ${file.path}`)}
              />
            )}
            {auxTool === "browser" && (
              <>
                <div className="wb-aux-head">
                  <button type="button" className="chat-iconbtn" title="返回工具" aria-label="返回工具" onClick={() => setAuxTool("home")}><Icon name="arrowLeft" size={16} /></button>
                  <b>浏览器</b>
                  <span className="spacer" />
                  <button type="button" className="chat-iconbtn" title="关闭" aria-label="关闭辅助栏" onClick={() => setAuxOpen(false)}><Icon name="x" size={14} /></button>
                </div>
                <div className="ws-browser-body"><BrowserPane sessionId={controller?.currentId ?? null} visible={auxOpen && auxTool === "browser"} /></div>
              </>
            )}
          </aside>
        )}
      </div>
      {createProjectOpen && (
        <ProjectFormModal
          onClose={() => setCreateProjectOpen(false)}
          successToast={(saved) => `已创建项目「${saved.name}」并加入工作区，项目管理已同步出现`}
          notice="沿用项目管理「新建项目」表单：创建成功后项目会出现在「项目管理」中，并自动加入当前工作区。"
          onSaved={(saved) => { setCreateProjectOpen(false); void addCreatedProjectToWorkspace(saved); }}
        />
      )}
      {modal?.type === "add" && (() => {
        const avail = projects.filter((p) => !(workspaceIds ?? []).includes(p.id));
        const selected = modal.selected;
        const toggle = (id: string) => setModal((m) => (m?.type === "add"
          ? { type: "add", selected: m.selected.includes(id) ? m.selected.filter((x) => x !== id) : [...m.selected, id] }
          : m));
        return (
          <Modal
            title="添加项目到工作区" width={470} onClose={() => setModal(null)}
            footer={<>
              <button type="button" className="btn" onClick={() => setModal(null)}>取消</button>
              <button type="button" className="btn primary" disabled={selected.length === 0} onClick={() => void confirmAdd()}>{selected.length ? `添加（${selected.length}）` : "添加"}</button>
            </>}
          >
            <p className="ws-add-desc">选择要加入工作区左侧树的项目。添加只改变工作区的展示列表，不会移动、复制或删除任何项目和会话记录。</p>
            {avail.length === 0 ? <div className="ws-add-empty">所有项目都已加入工作区。</div> : (
              <div className="ws-add-list">
                {avail.map((p) => (
                  <label key={p.id} className="ws-add-row">
                    <input type="checkbox" data-add-project={p.id} checked={selected.includes(p.id)} onChange={() => toggle(p.id)} />
                    <span className="ws-add-ico"><Icon name="folder" size={14} /></span>
                    <span className="ws-add-main"><b>{p.name}</b><small title={p.rootUri}>{p.rootUri}</small></span>
                    <span className="ws-add-count">{extraCounts[p.id] === undefined ? "… 个会话" : `${extraCounts[p.id]} 个会话`}</span>
                  </label>
                ))}
              </div>
            )}
          </Modal>
        );
      })()}

      {modal?.type === "remove" && (() => {
        if (modal.projectId === DEFAULT_PROJECT_ID) return null;
        const p = projects.find((x) => x.id === modal.projectId);
        if (!p) return null;
        const list = sessionsByProject[p.id] ?? [];
        const running = list.filter((s) => runningIds.has(s.id));
        return (
          <Modal
            title={`从工作区移除「${p.name}」？`} width={470} onClose={() => setModal(null)}
            footer={<>
              <button type="button" className="btn" onClick={() => setModal(null)}>取消</button>
              <button type="button" className="btn danger-line" onClick={() => void confirmRemove(p.id)}>从工作区移除</button>
            </>}
          >
            <p className="ws-modal-p">只是把 <b>「{p.name}」</b>从左侧工作区列表移出。<b>项目和它的 {list.length} 条会话记录都会保留</b>，可随时通过「添加项目」重新加入。<b>项目管理中的项目不会被删除，会话记录也不做任何处理</b>；如需真正删除项目，请在「项目管理」中操作。</p>
            {running.length > 0 && (
              <div className="ws-warn-box">
                <Icon name="info" size={13} />
                <span>该项目有 {running.length} 个正在执行的会话（{running.map((s) => `「${s.title}」`).join("、")}）。移除后会话继续执行、不会被中断，可稍后在项目的 AI 工作台中查看。</span>
              </div>
            )}
          </Modal>
        );
      })()}

      {modal?.type === "delete" && (
        <Modal
          title="删除会话？" width={470} onClose={() => { if (!busy) setModal(null); }}
          footer={<>
            <button type="button" className="btn" disabled={busy} onClick={() => setModal(null)}>取消</button>
            <button type="button" className="btn danger" disabled={busy} onClick={() => void confirmDelete(modal.session)}>{busy ? "删除中…" : "删除会话"}</button>
          </>}
        >
          <p className="ws-modal-p">将永久删除会话 <b>「{modal.session.title || "未命名会话"}」</b> 及其全部消息，<b>无法恢复</b>。不会删除项目或其他会话；项目和项目的 AI 工作台历史中都会同步移除。</p>
          <div className="ws-hint-line"><Icon name="info" size={12} /><span>只想从历史记录里隐藏？可在会话行改用「归档会话」，之后可在「设置 → 归档会话」中查看或恢复。</span></div>
        </Modal>
      )}

      {undoToast && (
        <div className="ws-undo-toast" role="status" aria-live="polite">
          <span>{undoToast.text}</span>
          <button type="button" onClick={() => void undoArchive(undoToast.sessionId, undoToast.projectId)}>撤销</button>
        </div>
      )}
    </>
  );
}
