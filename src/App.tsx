import { Component, lazy, Suspense, useCallback, useEffect, useLayoutEffect, useRef, useState, type ReactNode } from "react";
import * as api from "@/api";
import { useApp, routeKey } from "@/store/app";
import type { Route } from "@/store/app";
import { Modal } from "@/components/ui";
import { Icon } from "@/components/icons";
import { CommandPalette, type CommandPaletteCategory } from "@/components/CommandPalette";
import { ActivityCenter, type ActivityFeedItem } from "@/components/ActivityCenter";
import { listen } from "@tauri-apps/api/event";
import { UserAvatar, normalizeAvatarStyle, type AvatarStyleId } from "@/components/icon-tiles";
import { usePaneWidth, ResizeHandle } from "@/components/pane-resize";
import { TopWindowTabsDropdown, useTopWindowTabs } from "@/components/top-window-tabs";
import { useWindowChrome } from "@/store/window-chrome";
import { OverviewHome } from "@/modules/overview/OverviewHome";
import type { ChatController } from "@/modules/chat/ChatPanel";
import { ProjectChatHost } from "@/modules/workbench/ProjectChatHost";
import { officeFileList } from "@/modules/office/office-model";
import { useOfficeVersion } from "@/modules/office/OfficeFileTree";
import { onLocate } from "@/modules/locate";
import { HostList, observeServerChanges } from "@/modules/servers/HostList";
import { osLabel, osLogoSrc } from "@/modules/servers/hostVisual";
import { OperationApprovals, reconcilePendingApprovals, type ApprovalReceipt } from "@/modules/servers/OperationApproval";
import { requestDeploymentSelection } from "@/modules/servers/deploymentSelection";
import { UpdateBadge } from "@/modules/update/UpdateBadge";
import "@/modules/servers/servers.css";

const ProjectHome = lazy(() => import("@/modules/projects/ProjectHome").then(module => ({ default: module.ProjectHome })));
const ProjectWorkspace = lazy(() => import("@/modules/projects/Workspace").then(module => ({ default: module.ProjectWorkspace })));
const KnowledgeHome = lazy(() => import("@/modules/knowledge/KnowledgeHome").then(module => ({ default: module.Home })));
const KnowledgeReader = lazy(() => import("@/modules/knowledge/Reader").then(module => ({ default: module.Reader })));
const ServerWorkbench = lazy(() => import("@/modules/servers").then(module => ({ default: module.Workbench })));
const DbKitPage = lazy(() => import("@/dbkit-mount/DbKitPage").then(module => ({ default: module.DbKitPage })));
const ChatPanel = lazy(() => import("@/modules/chat/ChatPanel").then(module => ({ default: module.ChatPanel })));
/* CR-163：设置中心默认关闭，其 10 个设置子页原本被打进首屏 App chunk（约 394KB 的主因之一）。
   改为按需加载：未打开设置时不下载，也不解析这些模块。 */
const SettingsCenter = lazy(() => import("@/modules/settings").then(module => ({ default: module.SettingsCenter })));
const WorkspaceHome = lazy(() => import("@/modules/workspace/WorkspaceHome").then(module => ({ default: module.WorkspaceHome })));

const NAV_GROUPS = [
  { label: "用量与日程", items: [
    { page: "usage", label: "用量统计", icon: "gauge" },
    { page: "workbench", label: "日程", icon: "calendar" },
  ] },
  { label: "工作与资源", items: [
    { page: "workspace", label: "工作区", icon: "workspace" },
    { page: "projects", label: "项目管理", icon: "folder" },
    { page: "knowledge", label: "知识库", icon: "book" },
    { page: "servers", label: "服务器管理", icon: "server" },
    { page: "database", label: "数据库管理", icon: "database" },
  ] },
] as const;

type NavItem = typeof NAV_GROUPS[number]["items"][number];

export default function App() {
  const { route, go, openObject, windows, activateWindow, closeWindow, settingsOpen, setSettingsOpen, theme, toggleTheme } = useApp();
  const chrome = useWindowChrome();
  const [settingsTab, setSettingsTab] = useState("general");
  const [settingsPlugin, setSettingsPlugin] = useState<import("@/modules/settings/pluginStore").PluginKind | null>(null);
  const [settingsOpenConfig, setSettingsOpenConfig] = useState(false);
  useEffect(() => {
    const onOpenSettings = (event: Event) => {
      const detail = (event as CustomEvent<{ tab?: string; plugin?: import("@/modules/settings/pluginStore").PluginKind; openConfig?: boolean }>).detail;
      if (!detail?.tab) return;
      setSettingsTab(detail.tab);
      setSettingsPlugin(detail.plugin ?? null);
      setSettingsOpenConfig(Boolean(detail.openConfig));
      setSettingsOpen(true);
    };
    window.addEventListener("app:open-settings", onOpenSettings);
    return () => window.removeEventListener("app:open-settings", onOpenSettings);
  }, [setSettingsOpen]);
  /* BUG-075：启动后空闲预取数据库模块（页面组件 + dbkit 工作台），首次点击「数据库管理」不再承担
     整份入口包的取块、解析与求值；预取失败静默，点击时仍按既有懒加载正常加载。 */
  useEffect(() => {
    let cancelled = false;
    const preload = () => {
      if (cancelled) return;
      void import("@/dbkit-mount/DbKitPage")
        .then(() => import("@/dbkit/mount"))
        .catch(() => {});
    };
    const idle = window as typeof window & {
      requestIdleCallback?: (cb: () => void, opts?: { timeout: number }) => number;
      cancelIdleCallback?: (id: number) => void;
    };
    if (typeof idle.requestIdleCallback === "function") {
      const id = idle.requestIdleCallback(preload, { timeout: 3500 });
      return () => { cancelled = true; idle.cancelIdleCallback?.(id); };
    }
    const timer = window.setTimeout(preload, 1200);
    return () => { cancelled = true; window.clearTimeout(timer); };
  }, []);
  const [projects, setProjects] = useState<api.Project[]>([]);
  const [libraries, setLibraries] = useState<api.KnowledgeLibrary[]>([]);
  const [hosts, setHosts] = useState<api.ServerHost[]>([]);
  const [profile, setProfile] = useState({ name: "未设置", email: "", role: "个人工作台" });
  // CR-051：头像风格偏好（a–e，缺省 b）与自定义头像，作用于顶栏、侧栏与设置三处。
  const [avatarStyle, setAvatarStyle] = useState<AvatarStyleId>("b");
  const [avatarPhoto, setAvatarPhoto] = useState<string | null>(null);
  const [searchOpen, setSearchOpen] = useState(false);
  const [searchMode, setSearchMode] = useState<CommandPaletteCategory>("all");
  const [notificationsOpen, setNotificationsOpen] = useState(false);
  const [activityFeed, setActivityFeed] = useState<ActivityFeedItem[]>([]);
  /* CR-059 二期：内置 AI 工具（ssh_exec）的高风险命令跨进程审批。
     工具进程把待批请求写入共享 SQLite，这里轮询并在界面弹出审批卡片。 */
  const [approvals, setApprovals] = useState<api.PendingApproval[]>([]);
  const [approvalBusy, setApprovalBusy] = useState<string | null>(null);
  const [approvalQueueOpen, setApprovalQueueOpen] = useState(false);
  const [approvalReceipts, setApprovalReceipts] = useState<ApprovalReceipt[]>([]);
  const [approvalLoadState, setApprovalLoadState] = useState<"loading" | "ready" | "error">("loading");
  const [approvalReload, setApprovalReload] = useState(0);
  const approvalInFlight = useRef<string | null>(null);
  const approvalRevision = useRef(0);
  const observedApprovals = useRef(new Set<string>());
  const bodyRef = useRef<HTMLDivElement>(null);
  const navigation = usePaneWidth("home", "navigation", { default: 224, min: 176, max: 320, side: "left", containerRef: bodyRef, minCenter: 480, disabled: routeKey(route) !== "home" });
  /* CR-196：主菜单普通（224px）/ 极窄（64px）两形态；偏好持久化在 setting_default(global)。
     ≤960px 视口固定极窄图标栏（沿用现有窄屏限制，不提供展开）。 */
  /* 主菜单默认极窄（64px）；仅当用户显式保存过 normal 才展开为 224px。 */
  const [navMode, setNavMode] = useState<"normal" | "narrow">("narrow");
  const [narrowViewport, setNarrowViewport] = useState(() => typeof window !== "undefined" && window.innerWidth <= 960);
  useEffect(() => {
    let alive = true;
    api.getSetting("ui.mainNav.mode").then((value) => { if (alive) setNavMode(value === "normal" ? "normal" : "narrow"); }).catch(() => {});
    return () => { alive = false; };
  }, []);
  useEffect(() => {
    const onResize = () => setNarrowViewport(window.innerWidth <= 960);
    window.addEventListener("resize", onResize);
    return () => window.removeEventListener("resize", onResize);
  }, []);
  const compactNav = navMode === "narrow" || narrowViewport;
  const toggleNavMode = useCallback(() => {
    setNavMode((prev) => {
      const next = prev === "narrow" ? "normal" : "narrow";
      void api.setSetting("ui.mainNav.mode", next).catch(() => {});
      return next;
    });
  }, []);
  /* 极窄图标栏的悬浮提示：自绘快速浮层（60ms 出现），替代浏览器原生 title 的秒级延迟。 */
  const [navTip, setNavTip] = useState<{ text: string; top: number; left: number } | null>(null);
  const navTipTimer = useRef<number | null>(null);
  const hideNavTip = useCallback(() => {
    if (navTipTimer.current !== null) { window.clearTimeout(navTipTimer.current); navTipTimer.current = null; }
    setNavTip(null);
  }, []);
  const showNavTip = useCallback((target: HTMLElement, text: string) => {
    if (navTipTimer.current !== null) window.clearTimeout(navTipTimer.current);
    navTipTimer.current = window.setTimeout(() => {
      navTipTimer.current = null;
      const rect = target.getBoundingClientRect();
      const nav = target.closest("#mainNav")?.getBoundingClientRect();
      const anchorRight = Math.max(rect.right, nav ? nav.right : 0);
      setNavTip({ text, top: Math.round(rect.top + rect.height / 2), left: Math.round(anchorRight + 10) });
    }, 60);
  }, []);
  useEffect(() => () => { if (navTipTimer.current !== null) window.clearTimeout(navTipTimer.current); }, []);
  useEffect(() => { if (!compactNav) hideNavTip(); }, [compactNav, hideNavTip]);
  const navCounts = { projects: projects.length, knowledge: libraries.length, servers: hosts.length };
  const navAriaLabel = (item: NavItem) => item.page === "projects" ? `项目管理（${projects.length} 个项目）`
    : item.page === "knowledge" ? `知识库（${libraries.length} 个知识库）`
      : item.page === "servers" ? `服务器管理（${hosts.length} 台服务器）` : item.label;

  const hostRefreshSequence = useRef(0);
  const hostRefreshTimer = useRef<number | null>(null);
  /* CR-163：挂载时 `refresh()` 与 `observeServerChanges` 的订阅对账会各发一次
     `server_list`。150ms 去抖把同一批刷新合并成一次请求。 */
  const refreshHosts = useCallback(() => {
    if (hostRefreshTimer.current !== null) window.clearTimeout(hostRefreshTimer.current);
    hostRefreshTimer.current = window.setTimeout(() => {
      hostRefreshTimer.current = null;
      const sequence = ++hostRefreshSequence.current;
      void api.serverList().then(list => {
        if (sequence === hostRefreshSequence.current) setHosts(list);
      }).catch(() => {});
    }, 150);
  }, []);

  useEffect(() => {
    const stop = observeServerChanges(refreshHosts);
    return () => { stop(); hostRefreshSequence.current++; };
  }, [refreshHosts]);

  const refresh = useCallback(() => {
    api.listProjects().then(setProjects).catch(() => {});
    api.kbList().then(setLibraries).catch(() => {});
    refreshHosts();
    api.getAvatarStyle().then(style => setAvatarStyle(normalizeAvatarStyle(style))).catch(() => {});
    api.getAvatarImage().then(img => setAvatarPhoto(api.avatarPhotoSrc(img?.path))).catch(() => {});
    Promise.all([api.getSetting("user.name"), api.getSetting("user.email"), api.getSetting("user.role")])
      .then(([name, email, role]) => setProfile({ name: name || "未设置", email: email || "", role: role || "个人工作台" })).catch(() => {});
  }, [refreshHosts]);

  useEffect(() => {
    refresh();
    const onProjectsChanged = () => { api.listProjects().then(setProjects).catch(() => {}); };
    const onAvatarChanged = () => {
      api.getAvatarStyle().then(style => setAvatarStyle(normalizeAvatarStyle(style))).catch(() => {});
      api.getAvatarImage().then(img => setAvatarPhoto(api.avatarPhotoSrc(img?.path))).catch(() => {});
    };
    /* CR-165：精细化过滤 app:settings-changed；如聊天框切换模型（keys: ["chat.lastModel"]）
       与顶层项目/知识库/主机列表无关，不再无差别重拉全套快照。 */
    const onSettingsChanged = (event: Event) => {
      const detail = (event as CustomEvent<{ keys?: string[]; profile?: { name: string; email: string; role?: string } }>).detail;
      if (detail?.keys && detail.keys.length > 0) {
        const touchesUser = detail.keys.some(k => k.startsWith("user."));
        const touchesStorage = detail.keys.some(k => k.startsWith("storage."));
        if (touchesStorage) { refresh(); return; }
        if (touchesUser) {
          Promise.all([api.getSetting("user.name"), api.getSetting("user.email"), api.getSetting("user.role")])
            .then(([name, email, role]) => setProfile({ name: name || "未设置", email: email || "", role: role || "个人工作台" })).catch(() => {});
        }
        return;
      }
      refresh();
    };
    window.addEventListener("app:settings-changed", onSettingsChanged);
    window.addEventListener("app:projects-changed", onProjectsChanged);
    window.addEventListener("app:avatar-changed", onAvatarChanged);
    return () => {
      window.removeEventListener("app:settings-changed", onSettingsChanged);
      window.removeEventListener("app:projects-changed", onProjectsChanged);
      window.removeEventListener("app:avatar-changed", onAvatarChanged);
    };
  }, [refresh]);

  useEffect(() => {
    /* CR-163：已播种时 `ensureOfficeDemoProjects()` 解析为 false，不再触发整屏 refresh。 */
    void import("@/modules/office/office-seed")
      .then(module => module.ensureOfficeDemoProjects())
      .then(changed => { if (changed) refresh(); })
      .catch(() => {});
  }, [refresh]);

  useEffect(() => onLocate(detail => {
    if ((detail.kind === "file" || detail.kind === "requirement") && detail.projectId) {
      const key = `project:${detail.projectId}`;
      const window = windows.find(window => window.key === key);
      if (window?.route.page === "project" && window.route.tab === "workbench" && routeKey(route) === key) return;
      const targetTab = detail.kind === "file" ? "code" : "requirements";
      if (window?.route.page === "project") {
        activateWindow(key);
        go({ ...window.route, tab: targetTab });
      } else {
        openObject({ page: "project", projectId: detail.projectId, tab: targetTab });
      }
    } else if (detail.kind === "office-file" && detail.projectId) {
      const key = `project:${detail.projectId}`;
      if (windows.some(w => w.key === key)) activateWindow(key);
      else openObject({ page: "project", projectId: detail.projectId, tab: "code" });
    } else if (detail.kind === "knowledge" && detail.libraryId) {
      openObject({ page: "knowledge-lib", libId: detail.libraryId, noteId: detail.noteId });
    }
  }), [windows, activateWindow, go, openObject, route]);

  useEffect(() => {
    const listener = (event: KeyboardEvent) => {
      const key = event.key.toLowerCase();
      if ((event.ctrlKey || event.metaKey) && key === "k") {
        event.preventDefault();
        setSearchMode(event.shiftKey ? "command" : "all");
        setSearchOpen(true);
      } else if ((event.ctrlKey || event.metaKey) && !event.shiftKey && key === "p") {
        event.preventDefault();
        setSearchMode(route.page === "project" ? "file" : "all");
        setSearchOpen(true);
      }
    };
    window.addEventListener("keydown", listener);
    return () => window.removeEventListener("keydown", listener);
  }, [route.page]);

  /* CR-171：订阅后台语义模型进度、错误及编排状态事件，汇入顶栏活动与通知中心。 */
  useEffect(() => {
    if (!window.__TAURI_INTERNALS__) return;
    let disposed = false;
    const pushItem = (item: ActivityFeedItem) => {
      if (disposed) return;
      setActivityFeed(prev => [item, ...prev.filter(x => x.id !== item.id)].slice(0, 24));
    };
    const stops = Promise.all([
      listen<{ phase?: string; done?: number; total?: number }>("kb-semantic-progress", event => {
        const { phase = "", done = 0, total = 0 } = event.payload ?? {};
        if (phase === "done") {
          pushItem({
            id: "kb-semantic",
            kind: "info",
            icon: "sparkles",
            title: "本地语义检索模型已就绪",
            detail: "知识库现已支持本地中文向量语义检索。",
            timestamp: Date.now(),
          });
        } else {
          const pct = total > 0 ? Math.round((done / total) * 100) : null;
          pushItem({
            id: "kb-semantic",
            kind: "progress",
            icon: "download",
            title: "正在准备知识库语义模型",
            detail: `${phase}${pct !== null ? ` (${pct}%)` : ""}`,
            progressPct: pct,
            timestamp: Date.now(),
          });
        }
      }).catch(() => () => {}),
      listen<{ error?: string }>("kb-semantic-error", event => {
        pushItem({
          id: "kb-semantic-err",
          kind: "warn",
          icon: "alert",
          title: "语义模型下载未完成（已回退关键词检索）",
          detail: String(event.payload?.error ?? "网络不可用"),
          timestamp: Date.now(),
        });
      }).catch(() => () => {}),
      listen<{ projectId?: string; runId?: string; status?: string }>("orchestration-changed", event => {
        const { projectId, status } = event.payload ?? {};
        if (!status || !["succeeded", "failed", "completed"].includes(status)) return;
        const proj = projects.find(p => p.id === projectId);
        pushItem({
          id: `orch:${event.payload?.runId ?? Date.now()}`,
          kind: status === "failed" ? "err" : "info",
          icon: "workflow",
          title: `${proj ? `${proj.name} · ` : ""}编排任务${status === "failed" ? "执行失败" : "执行完成"}`,
          detail: status === "failed" ? "点击前往项目查看失败节点与诊断信息。" : "自动化编排流程已结束。",
          timestamp: Date.now(),
          ...(projectId ? {
            actionLabel: "查看项目",
            onAction: () => openObject({ page: "project", projectId, tab: "tasks" }),
          } : {}),
        });
      }).catch(() => () => {}),
    ]);
    return () => {
      disposed = true;
      void stops.then(fns => fns.forEach(fn => fn()));
    };
  }, [openObject, projects]);

  /* CR-059 二期：轮询待审批命令。失败静默——审批不是主流程，不打扰用户。
     CR-163：原实现无条件每 3 秒查询一次 SQLite（后端还会顺带做过期清理写操作）。
     现在窗口不可见时跳过，队列为空时降到 10 秒，恢复可见立刻补一次。 */
  useEffect(() => {
    let alive = true;
    let requested = 0;
    let applied = 0;
    let timer: number | null = null;
    const schedule = (delay: number) => { if (alive) timer = window.setTimeout(() => poll(), delay); };
    function poll() {
      timer = null;
      if (document.visibilityState === "hidden") { schedule(5000); return; }
      const sequence = ++requested;
      const revision = approvalRevision.current;
      api.serverPendingApprovals()
        .then(pending => {
          if (!alive || sequence <= applied || revision !== approvalRevision.current) return;
          applied = sequence;
          setApprovalLoadState("ready");
          const list = pending.filter(item => item.approvalRoute !== "chat");
          if (list.some(item => !observedApprovals.current.has(item.id))) setApprovalQueueOpen(true);
          observedApprovals.current = new Set(list.map(item => item.id));
          setApprovals(previous => reconcilePendingApprovals(previous, list, approvalInFlight.current));
          schedule(list.length ? 3000 : 10000);
        })
        .catch(() => { if (alive) { setApprovalLoadState("error"); schedule(10000); } });
    }
    const onVisible = () => {
      if (!alive || document.visibilityState !== "visible") return;
      if (timer !== null) { window.clearTimeout(timer); timer = null; }
      poll();
    };
    poll();
    document.addEventListener("visibilitychange", onVisible);
    return () => {
      alive = false;
      if (timer !== null) window.clearTimeout(timer);
      document.removeEventListener("visibilitychange", onVisible);
    };
  }, [approvalReload]);

  const decideApproval = async (item: api.PendingApproval, decision: "approve" | "reject") => {
    if (approvalInFlight.current) return;
    approvalInFlight.current = item.id;
    setApprovalBusy(item.id);
    let receipt: ApprovalReceipt;
    try {
      const outcome = await api.serverDecideApproval(item.id, decision);
      const result = outcome.result as { message?: unknown; exitCode?: unknown } | null | undefined;
      const message = typeof result?.message === "string" ? result.message
        : outcome.status === "failed" && typeof result?.exitCode === "number" ? `退出码 ${result.exitCode}` : undefined;
      receipt = { item, status: outcome.status, message, deployment: outcome.deployment };
    } catch (e) {
      const message = String(e instanceof Error ? e.message : e);
      // 未返回结构化结果时不推断远端执行状态，也不在界面提供重试。
      receipt = { item, status: message === "主机目标、信任或凭据已变化，旧审批失效；请重新申请" ? "invalidated" : "unconfirmed", message };
    } finally {
      approvalRevision.current += 1;
      approvalInFlight.current = null;
      setApprovalBusy(null);
    }
    setApprovals(previous => previous.filter(entry => entry.id !== item.id));
    setApprovalReceipts(previous => [receipt, ...previous.filter(entry => entry.item.id !== item.id)].slice(0, 20));
  };

  const closeApprovalQueue = () => {
    setApprovalQueueOpen(false);
    // Keep the queue DOM and receipts: closing is not a decision or deletion.
  };

  const activePage = route.page === "project" ? "projects" : route.page === "knowledge-lib" ? "knowledge" : route.page === "server" ? "servers" : route.page === "database-source" ? "database" : route.page;
  const windowTitle = (item: Route) => item.page === "project" ? projects.find(project => project.id === item.projectId)?.name ?? "项目"
    : item.page === "knowledge-lib" ? libraries.find(library => library.id === item.libId)?.name ?? "知识库"
    : item.page === "server" ? hosts.find(host => host.id === item.hostId)?.name ?? "服务器"
      : item.page === "database-source" ? item.sourceName ?? "数据库工作区" : item.page === "database" ? "数据库管理" : "概览";
  // CR-128：窗口标签页内嵌顶栏 Logo 右侧，移除原面包屑与下方独立页签行；
  // 定义固定「收起边界」，标签排到该边界溢出时折叠按钮固定贴右端边界、仅列出被折叠的标签页。
  const openWindows = windows.filter(window => window.open !== false);
  const windowTabItems = openWindows.map(window => ({
    key: window.key,
    label: window.key === "home" ? "首页" : windowTitle(window.route),
    active: routeKey(route) === window.key,
    kind: window.key === "home" ? "home" : window.route.page,
  }));
  const windowTabSig = windowTabItems.map(item => `${item.key}:${item.label}:${item.active ? 1 : 0}`).join("|");
  const topTabs = useTopWindowTabs({ tabSelector: ".nc-window-tab", items: windowTabItems, deps: [windowTabSig] });
  const hiddenTabItems = windowTabItems.filter(item => topTabs.hiddenKeys.includes(item.key));
  const tabServerVisual = (item: typeof openWindows[number]) => {
    if (item.route.page !== "server") return null;
    const hostId = item.route.hostId;
    const os = hosts.find(host => host.id === hostId)?.os;
    const logo = osLogoSrc(os);
    return logo
      ? <img className="nc-tab-server-os" src={logo} alt={`${osLabel(os)} 标识`} />
      : <span className="nc-tab-server-os unknown" role="img" aria-label="系统未知"><Icon name="server" size={14} /></span>;
  };

  const preview = (window as Window & { __DESIGN_PREVIEW__?: boolean }).__DESIGN_PREVIEW__ === true;
  const detail = routeKey(route) !== "home";

  return (
    <div className={`nc-app ${detail ? "object-detail" : ""} ${chrome.focused ? "" : "window-unfocused"}`} data-preview={preview || undefined} data-avatar-style={avatarStyle}>
      <header className="topbar nc-topbar">
        <div className="brand nc-brand" aria-label="栖造 NestCraft">
          <span className="brand-mark"><img src="/brand/logo-sail.png" alt="栖造青绿色帆船 Logo" /></span>
          <span className="brand-copy"><b>栖造</b><span>NESTCRAFT</span></span>
        </div>
        <span className="nc-top-sep" />
        {/* CR-128：窗口标签栏移至 Logo 右侧（首页仅小房子图标）；原顶栏面包屑与下方独立页签行已移除。 */}
        <nav ref={topTabs.navRef} className="nc-window-tabs" aria-label="首页与打开的对象">
          {openWindows.map(window => (
            <div key={window.key} data-tab-key={window.key} className={`nc-window-tab ${window.key === "home" ? "home-tab" : "object-tab"} ${routeKey(route) === window.key ? "active" : ""}`}>
              <button className="nc-tab-focus" onClick={() => activateWindow(window.key)} title={window.key === "home" ? "首页" : windowTitle(window.route)} aria-label={window.key === "home" ? "首页" : undefined} aria-current={routeKey(route) === window.key ? "page" : undefined}>
                {tabServerVisual(window) ?? <Icon name={window.key === "home" ? "home" : window.route.page === "project" ? "folder" : window.route.page === "knowledge-lib" ? "book" : window.route.page === "database-source" || window.route.page === "database" ? "database" : "server"} size={window.key === "home" ? 15 : 14} />}
                <span className="nc-tab-label">{window.key === "home" ? "首页" : windowTitle(window.route)}</span>
              </button>
              {window.key !== "home" && <button className="nc-tab-close" aria-label={`关闭 ${windowTitle(window.route)}`} title="关闭" onClick={() => closeWindow(window.key)}><Icon name="close" size={12} /></button>}
            </div>
          ))}
          <button {...topTabs.moreProps}><Icon name="chevronsDown" size={14} /></button>
        </nav>
        <div className="nc-window-drag" title={chrome.native ? "拖动窗口；双击最大化或还原" : "窗口拖动热区（预览）"} onPointerDown={event => { if (event.button === 0 && event.detail < 2) void chrome.act("drag"); }} onDoubleClick={() => void chrome.act("maximize")} />
        <div className="nc-topbar-actions">
          <button
            className="chat-iconbtn"
            aria-label="全局搜索与命令 (Ctrl+K)"
            title="全局搜索与命令 (Ctrl+K)"
            data-testid="topbar-global-search"
            onClick={() => { setSearchMode("all"); setSearchOpen(true); }}
          >
            <Icon name="search" />
          </button>
          <UpdateBadge />
          <button className="chat-iconbtn" aria-label="切换主题" title="切换主题" onClick={toggleTheme}><Icon name={theme === "dark" ? "sun" : "moon"} /></button>
          <span className="nc-bell-wrap">
            <button
              className="chat-iconbtn"
              aria-label="通知"
              title="活动与系统通知"
              data-testid="topbar-activity-bell"
              onClick={() => {
                if (approvals.length > 0) setApprovalQueueOpen(true);
                else setNotificationsOpen(v => !v);
              }}
            >
              <Icon name="bell" />
            </button>
            {(approvals.length > 0 || projects.some(p => p.runningCount > 0) || activityFeed.some(a => a.kind === "progress" || a.kind === "err")) && (
              <span className={`nc-bell-dot ${approvals.length > 0 ? "urgent" : ""}`} aria-hidden="true" />
            )}
          </span>
          {/* CR-070：顶栏右上角头像删除；设置与头像编辑统一走侧栏底部头像入口。 */}
          <span className="nc-window-sep" />
          <div className="nc-window-controls" aria-label={chrome.native ? "窗口控制" : "窗口控制（预览）"}>
            <button className="nc-window-control" aria-label="最小化" title="最小化" onClick={() => void chrome.act("minimize")}><Icon name="minimize" size={14} /></button>
            <button className="nc-window-control" aria-label={chrome.maximized ? "还原" : "最大化"} title={chrome.maximized ? "还原" : "最大化"} onClick={() => void chrome.act("maximize")}><Icon name={chrome.maximized ? "restore" : "maximize"} size={14} /></button>
            <button className="nc-window-control window-close" aria-label="关闭窗口" title="关闭" onClick={() => void chrome.act("close")}><Icon name="close" size={14} /></button>
          </div>
        </div>
      </header>
      {topTabs.dropdownOpen && hiddenTabItems.length > 0 && <TopWindowTabsDropdown anchorRef={topTabs.moreRef} items={hiddenTabItems} onPick={key => activateWindow(key)} onCloseTab={key => closeWindow(key)} onClose={topTabs.closeDropdown} />}

      <div className="nc-body pane-container" ref={bodyRef}>
        <aside
          {...(compactNav ? {} : navigation.paneProps)}
          id="mainNav"
          className={`${compactNav ? "resizable-pane" : navigation.paneProps.className} sidebar nc-sidebar${compactNav ? " nc-nav-narrow" : ""}`}
          hidden={detail || (!compactNav && !navigation.visible)}
          style={compactNav ? { width: 64, minWidth: 0, maxWidth: "none", flexShrink: 0, flexBasis: 64 } : { ...navigation.style, flexBasis: navigation.width }}
        >
          {/* 主菜单折叠开关已移至底部头像上方；顶部仅保留「工作空间」标题（极窄时隐藏）。 */}
          <div className="nc-nav-head">
            <span className="nav-label">工作空间</span>
          </div>
          <nav className="nc-nav-list" aria-label="工作空间导航" onScroll={hideNavTip}>
            {NAV_GROUPS.map(group => (
              <div key={group.label} className="nc-nav-group" role="group" aria-label={group.label}>
                {group.items.map(item => (
                  <button
                    key={item.page}
                    className={`nav-item ${activePage === item.page ? "active" : ""}`}
                    onClick={() => { hideNavTip(); go({ page: item.page }); }}
                    title={compactNav ? undefined : navAriaLabel(item)}
                    aria-label={navAriaLabel(item)}
                    aria-current={activePage === item.page ? "page" : undefined}
                    onMouseEnter={compactNav ? event => showNavTip(event.currentTarget, navAriaLabel(item)) : undefined}
                    onMouseLeave={compactNav ? hideNavTip : undefined}
                    onFocus={compactNav ? event => showNavTip(event.currentTarget, navAriaLabel(item)) : undefined}
                    onBlur={compactNav ? hideNavTip : undefined}
                  >
                    <Icon name={item.icon} /><span>{item.label}</span>
                    {(item.page === "projects" || item.page === "knowledge" || item.page === "servers") && <span className="nc-nav-count">{navCounts[item.page]}</span>}
                  </button>
                ))}
              </div>
            ))}
          </nav>
          {/* CR-070：侧栏「当前项目」「快捷入口」分区删除；仅保留工作空间导航与底部头像入口。 */}
          <div className="nc-nav-foot">
            <button
              type="button" className="nc-nav-toggle" id="navToggle"
              aria-label={navMode === "narrow" ? "展开主菜单" : "收起主菜单"}
              aria-expanded={navMode === "narrow" ? "false" : "true"}
              aria-controls="mainNav"
              onClick={() => { hideNavTip(); toggleNavMode(); }}
              onMouseEnter={compactNav ? event => showNavTip(event.currentTarget, "展开主菜单") : undefined}
              onMouseLeave={compactNav ? hideNavTip : undefined}
              onBlur={compactNav ? hideNavTip : undefined}
            ><NavChevrons dir={navMode === "narrow" ? "right" : "left"} /></button>
            <span className="cr51-avatar-frame nc-side-avatar-frame">
              <button
                className="nc-side-user"
                onClick={() => { hideNavTip(); setSettingsPlugin(null); setSettingsOpenConfig(false); setSettingsOpen(true); }}
                aria-label="设置与账户"
                onMouseEnter={compactNav ? event => showNavTip(event.currentTarget, "设置与账户") : undefined}
                onMouseLeave={compactNav ? hideNavTip : undefined}
                onBlur={compactNav ? hideNavTip : undefined}
              >
                <UserAvatar size={30} photo={avatarPhoto} /><span className="grow"><b>{profile.name}</b><small>{profile.role}</small></span><Icon name="settings" size={15} />
              </button>
            </span>
          </div>
          {!compactNav && <ResizeHandle pane={navigation} label="管理导航" />}
        </aside>
        <main className="main nc-main">
          <div className="nc-window-content">
            {windows.map(window => <section key={window.key} className="nc-window-pane" hidden={routeKey(route) !== window.key}>
              <WindowContent route={window.route} visible={routeKey(route) === window.key} projects={projects} />
            </section>)}
          </div>
          {preview && <div className="nc-preview-note">合成仿真 · 隔离内存数据，不连接真实 CLI／SSH／供应商</div>}
        </main>
      </div>
      {settingsOpen && <Suspense fallback={null}><SettingsCenter initialTab={settingsTab} initialPlugin={settingsPlugin} initialOpenConfig={settingsOpenConfig} onOpenTab={setSettingsTab} onClose={() => { setSettingsPlugin(null); setSettingsOpenConfig(false); setSettingsOpen(false); }} /></Suspense>}
      <CommandPalette
        open={searchOpen}
        initialMode={searchMode}
        activeProjectId={route.page === "project" ? route.projectId : null}
        projects={projects}
        libraries={libraries}
        hosts={hosts}
        theme={theme}
        onClose={() => setSearchOpen(false)}
        onGo={go}
        onOpenObject={openObject}
        onToggleTheme={toggleTheme}
        onOpenSettings={tab => {
          setSettingsTab(tab);
          setSettingsPlugin(null);
          setSettingsOpenConfig(false);
          setSettingsOpen(true);
        }}
        onOpenActivity={() => setNotificationsOpen(true)}
      />
      {chrome.closeToken && <Modal title="退出栖造？" width={380} onClose={() => void chrome.cancelClose()} footer={<><button className="btn" onClick={() => void chrome.cancelClose()}>取消</button><button className="btn danger" onClick={() => void chrome.confirmClose()}>退出</button></>}><p>退出将结束所有运行中的任务。</p>{chrome.error && <p role="alert">{chrome.error}</p>}</Modal>}
      {chrome.error && !chrome.closeToken && <div className="nc-window-error" role="status">{chrome.error}<button aria-label="关闭窗口操作提示" onClick={chrome.clearError}><Icon name="close" size={14} /></button></div>}
      <ActivityCenter
        open={notificationsOpen}
        onClose={() => setNotificationsOpen(false)}
        pendingApprovalsCount={approvals.length}
        onOpenApprovals={() => setApprovalQueueOpen(true)}
        activeProjects={projects}
        onOpenProject={projectId => openObject({ page: "project", projectId, tab: "workbench" })}
        items={activityFeed}
        onClearHistory={() => setActivityFeed(prev => prev.filter(x => x.kind === "progress"))}
      />
      <OperationApprovals items={approvals} busy={approvalBusy} receipts={approvalReceipts} open={approvalQueueOpen}
        loadState={approvalLoadState} onReload={() => {setApprovalLoadState("loading");setApprovalReload(n=>n+1);}}
        onOpenDeployment={view => {if (!view.jobId || !view.remoteRunId) return;
          // FEAT016 owns this stored, one-consumer readonly intent and Workbench guard.
          if (![view.requestId,view.projectId,view.sessionId,view.hostId,view.planId,view.jobId].every(v=>typeof v==="string"&&v.length>0&&v.length<=128)) {
            throw new Error("部署任务缺少原审批项目及会话绑定，无法定位");
          }
          requestDeploymentSelection({requestId:view.requestId,projectId:view.projectId,sessionId:view.sessionId,
            hostId:view.hostId,planId:view.planId,jobId:view.jobId});
          setApprovalQueueOpen(false);openObject({page:"server",hostId:view.hostId});}}
        decide={(item, decision) => void decideApproval(item, decision)} onClose={closeApprovalQueue} />
      {navTip && compactNav && <div className="nc-nav-tip" role="tooltip" style={{ top: navTip.top, left: navTip.left }}>{navTip.text}</div>}
    </div>
  );
}

function NavChevrons({ dir }: { dir: "left" | "right" }) {
  return (
    <svg className="nc-nav-chevrons" width={16} height={16} viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth={1.8} strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
      {dir === "left"
        ? <><path d="M13 6l-6 6 6 6" /><path d="M19 6l-6 6 6 6" /></>
        : <><path d="M11 6l6 6-6 6" /><path d="M5 6l6 6-6 6" /></>}
    </svg>
  );
}

function ContentLoading({ failed = false }: { failed?: boolean }) {
  return <div className="startup-screen" data-scope="pane" data-state={failed ? "error" : "loading"} role="status" aria-busy={!failed}>
    <div className="startup-content">
      {!failed && <div className="startup-indicator" aria-hidden="true" />}
      <h1 className="startup-name">栖造 NestCraft</h1>
      <p className="startup-message">{failed ? "工作台加载失败，请重新加载。" : "正在打开工作台…"}</p>
      {failed && <button className="startup-retry" type="button" onClick={() => window.location.reload()}>重新加载</button>}
    </div>
  </div>;
}

class DeferredContent extends Component<{ children: ReactNode }, { failed: boolean }> {
  state = { failed: false };

  static getDerivedStateFromError() {
    return { failed: true };
  }

  render() {
    return this.state.failed ? <ContentLoading failed /> : <Suspense fallback={<ContentLoading />}>{this.props.children}</Suspense>;
  }
}

function WindowContent({ route, visible, projects }: { route: Route; visible: boolean; projects: api.Project[] }) {
  const { openObject } = useApp();
  /* CR-163：把顶层已加载的项目快照直接传给窗口，避免进入项目时再发一次 `list_projects`
     才能挂载页签（原实现 App / ProjectWindow / ProjectWorkspace 各拉一次，形成串行瀑布流）。 */
  if (route.page === "project") return <DeferredContent><ProjectWindow projectId={route.projectId} tab={route.tab} visible={visible} initialProject={projects.find(project => project.id === route.projectId) ?? null} /></DeferredContent>;
  if (route.page === "knowledge-lib") return <DeferredContent><KnowledgeReader libId={route.libId} noteId={route.noteId} visible={visible} /></DeferredContent>;
  if (route.page === "server") return <DeferredContent><ServerWorkbench hostId={route.hostId} visible={visible} /></DeferredContent>;
  if (route.page === "database-source") return <DeferredContent><DbKitPage mode="source" sourceId={route.sourceId} /></DeferredContent>;
  if (route.page === "database") return <DeferredContent><DbKitPage mode="manager" onOpenSource={source => openObject({ page: "database-source", sourceId: source.id, sourceName: source.name })} /></DeferredContent>;
  return <HomeWindow page={route.page} projects={projects} />;
}

type HomePage = NavItem["page"];

function HomeWindow({ page, projects }: { page: HomePage; projects: api.Project[] }) {
  /* CR-198：冷启动默认首页为工作区；其它首页级页面首次进入时才挂载并保活。 */
  const [visited, setVisited] = useState<HomePage[]>(["workspace"]);
  const { openObject } = useApp();
  if (!visited.includes(page)) setVisited([...visited, page]);
  return <div className="nc-home-window">
    {visited.includes("workbench") && <section hidden={page !== "workbench"}><OverviewHome page="schedule" /></section>}
    {visited.includes("usage") && <section hidden={page !== "usage"}><OverviewHome page="usage" /></section>}
    {/* CR-196：工作区（首页级页面；左侧项目→会话树 + 复用 ChatPanel + 辅助栏）。 */}
    {visited.includes("workspace") && <section hidden={page !== "workspace"}><DeferredContent><WorkspaceHome /></DeferredContent></section>}
    {visited.includes("projects") && <section hidden={page !== "projects"}><DeferredContent><ProjectHome initialProjects={projects} /></DeferredContent></section>}
    {visited.includes("knowledge") && <section hidden={page !== "knowledge"}><DeferredContent><KnowledgeHome /></DeferredContent></section>}
    {visited.includes("servers") && <section hidden={page !== "servers"}><HostList /></section>}
    {visited.includes("database") && <section hidden={page !== "database"}><DeferredContent><DbKitPage mode="manager" onOpenSource={source => openObject({ page: "database-source", sourceId: source.id, sourceName: source.name })} /></DeferredContent></section>}
  </div>;
}

function ProjectWindow({ projectId, tab, visible, initialProject }: { projectId: string; tab: Extract<Route, { page: "project" }>["tab"]; visible: boolean; initialProject: api.Project | null }) {
  const { aiVisible, projectAiOverlay, featureTargets } = useApp();
  const [project, setProject] = useState<api.Project | null>(initialProject);
  const officeVersion = useOfficeVersion();
  const [chatController, setChatController] = useState<ChatController | null>(null);
  const [workbenchChatSlot, setWorkbenchChatSlot] = useState<HTMLDivElement | null>(null);
  const [sidebarChatSlot, setSidebarChatSlot] = useState<HTMLDivElement | null>(null);
  const layoutRef = useRef<HTMLDivElement>(null);
  const sidebarDraftSelection = useRef<{ element: HTMLTextAreaElement; value: string; start: number; end: number; direction: "forward" | "backward" | "none" } | null>(null);
  const restoreSidebarDraft = useRef(false);
  const rememberSidebarDraft = useCallback(() => {
    const element = layoutRef.current?.querySelector<HTMLTextAreaElement>(".project-chat-surface textarea.chat-ta");
    if (element) sidebarDraftSelection.current = { element, value: element.value, start: element.selectionStart, end: element.selectionEnd, direction: element.selectionDirection };
  }, []);
  useEffect(() => {
    window.addEventListener("resize", rememberSidebarDraft, true);
    return () => window.removeEventListener("resize", rememberSidebarDraft, true);
  }, [rememberSidebarDraft]);
  const preferencesRef = useRef({ visible: aiVisible });
  if (visible) preferencesRef.current = { visible: aiVisible };
  const preferences = preferencesRef.current;
  const ai = usePaneWidth(`project:${projectId}`, "ai", { default: 468, min: 320, max: 620, side: "right", containerRef: layoutRef, minCenter: 376,
    overlay: projectAiOverlay, overlayInset: projectAiOverlay ? 70 : 16,
    maxAvailable: projectAiOverlay ? () => Math.min(window.innerWidth <= 720 ? 372 : 392, Math.max(0, window.innerWidth - 70)) : undefined,
    visible: preferences.visible, disabled: !visible });
  useEffect(() => {
    if (initialProject) { setProject(initialProject); return; }
    let alive = true;
    api.listProjects().then(projects => { if (alive) setProject(projects.find(project => project.id === projectId) ?? null); }).catch(() => {});
    return () => { alive = false; };
  }, [projectId, initialProject]);
  const officeFiles = project?.kind === "work" ? officeFileList(project.id) : undefined;
  void officeVersion;
  /* FEAT-021 / CR-074：ProjectWindow持有唯一持久ChatPanel；工作台与侧栏
     只改变同一portal容器的位置，隐藏页面与关闭侧栏不卸载会话。 */
  const onWorkbench = tab === "workbench";
  const showSidebar = preferences.visible && ai.visible && !onWorkbench;
  useLayoutEffect(() => {
    if (!visible || !showSidebar || !restoreSidebarDraft.current) return;
    restoreSidebarDraft.current = false;
    const frame = window.requestAnimationFrame(() => {
      const snapshot = sidebarDraftSelection.current;
      if (!snapshot) return;
      const element = snapshot.element;
      if (!element.isConnected || !element.getClientRects().length) return;
      if (element.value === snapshot.value) element.setSelectionRange(snapshot.start, snapshot.end, snapshot.direction);
      element.focus({ preventScroll: true });
    });
    return () => window.cancelAnimationFrame(frame);
  }, [visible, showSidebar]);
  return (
    <div className="nc-project-window pane-container" ref={layoutRef}
      onPointerDownCapture={event => {
        if (event.target instanceof Element && event.target.closest(".pw-ai-toggle") && showSidebar) rememberSidebarDraft();
      }}
      onClickCapture={event => {
        if (event.target instanceof Element && event.target.closest(".pw-ai-toggle")) {
          if (showSidebar) rememberSidebarDraft();
          restoreSidebarDraft.current = !showSidebar;
        }
      }}>
      <div className="nc-project-content"><ProjectWorkspace projectId={projectId} tab={tab} visible={visible} initialProject={project} chatController={chatController} chatSlotRef={setWorkbenchChatSlot} /></div>
      {project && <aside {...ai.paneProps} hidden={!showSidebar} className={`${ai.paneProps.className} nc-chat-host`} style={ai.style}>
        <ResizeHandle pane={ai} label="AI 侧栏" />
        <div ref={setSidebarChatSlot} className="project-chat-slot" data-project-chat-slot="sidebar" />
      </aside>}
      {project && <ProjectChatHost layout={onWorkbench ? "workbench" : showSidebar ? "sidebar" : "parked"} workbenchSlot={workbenchChatSlot} sidebarSlot={sidebarChatSlot} visible={visible && (onWorkbench || showSidebar)}>
        <ChatPanel projectId={project.id} projectInfo={{ id: project.id, name: project.name, kind: project.kind, rootUri: project.rootUri, isDefault: project.id === "default" }} rootUri={project.rootUri} office={project.kind === "work"} officeFiles={officeFiles}
          visible={visible && (onWorkbench || showSidebar)} width={onWorkbench ? undefined : ai.width}
          variant={onWorkbench ? "workbench" : "sidebar"} className={onWorkbench ? "wb-chat-panel" : undefined}
          onController={setChatController} featureTarget={featureTargets[project.id] ?? null} />
      </ProjectChatHost>}
    </div>
  );
}
