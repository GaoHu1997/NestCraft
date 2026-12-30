import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import * as api from "@/api";
import type { GlobalSearchHit } from "@/api";
import type { Route } from "@/store/app";
import { Icon, type IconName } from "@/components/icons";
import { requestLocate } from "@/modules/locate";
import "./command-palette.css";

export type CommandPaletteCategory = "all" | "project" | "requirement" | "knowledge" | "file" | "server" | "session" | "command";

interface PaletteEntry {
  key: string;
  category: Exclude<CommandPaletteCategory, "all">;
  icon: IconName;
  title: string;
  subtitle: string;
  badge?: string | null;
  run: () => void;
}

const CATEGORY_TABS: ReadonlyArray<{ id: CommandPaletteCategory; label: string; icon?: IconName }> = [
  { id: "all", label: "全部" },
  { id: "project", label: "项目", icon: "folder" },
  { id: "requirement", label: "需求", icon: "target" },
  { id: "knowledge", label: "知识库", icon: "book" },
  { id: "file", label: "代码文件", icon: "fileCode" },
  { id: "server", label: "服务器", icon: "server" },
  { id: "session", label: "AI 会话", icon: "message" },
  { id: "command", label: "快捷命令", icon: "command" },
];

const GROUP_LABELS: Record<Exclude<CommandPaletteCategory, "all">, string> = {
  command: "快捷命令",
  project: "项目空间",
  requirement: "研发需求",
  knowledge: "知识库与文档",
  file: "当前项目文件",
  server: "服务器与终端",
  session: "AI 会话历史",
};

function iconForCategory(category: string): IconName {
  switch (category) {
    case "project": return "folder";
    case "requirement": return "target";
    case "knowledge": return "bookOpen";
    case "file": return "fileCode";
    case "server": return "server";
    case "session": return "message";
    default: return "command";
  }
}

export function CommandPalette(props: {
  open: boolean;
  initialMode?: CommandPaletteCategory;
  activeProjectId?: string | null;
  projects: api.Project[];
  libraries: api.KnowledgeLibrary[];
  hosts: api.ServerHost[];
  theme: "light" | "dark";
  onClose: () => void;
  onGo: (route: Route) => void;
  onOpenObject: (route: Route) => void;
  onToggleTheme: () => void;
  onOpenSettings: (tab: string) => void;
  onOpenActivity: () => void;
}) {
  const {
    open, initialMode = "all", activeProjectId, projects, libraries, hosts, theme,
    onClose, onGo, onOpenObject, onToggleTheme, onOpenSettings, onOpenActivity,
  } = props;
  const [query, setQuery] = useState("");
  const [category, setCategory] = useState<CommandPaletteCategory>(initialMode);
  const [remoteHits, setRemoteHits] = useState<GlobalSearchHit[]>([]);
  const [elapsedMs, setElapsedMs] = useState<number | null>(null);
  const [loading, setLoading] = useState(false);
  const [selectedIndex, setSelectedIndex] = useState(0);
  const inputRef = useRef<HTMLInputElement | null>(null);
  const listRef = useRef<HTMLDivElement | null>(null);
  const reqSeq = useRef(0);
  const restoreFocusRef = useRef<HTMLElement | null>(null);

  useEffect(() => {
    if (!open) return;
    const prev = document.activeElement;
    restoreFocusRef.current = prev instanceof HTMLElement && prev !== document.body ? prev : null;
    setQuery("");
    setCategory(initialMode);
    setSelectedIndex(0);
    const raf = window.requestAnimationFrame(() => inputRef.current?.focus());
    return () => {
      window.cancelAnimationFrame(raf);
      const target = restoreFocusRef.current;
      if (target && target.isConnected) target.focus({ preventScroll: true });
    };
  }, [open, initialMode]);

  const rawTrimmed = query.trim();
  const commandPrefix = rawTrimmed.startsWith(">");
  const effectiveQuery = commandPrefix ? rawTrimmed.slice(1).trim() : rawTrimmed;
  const effectiveCategory: CommandPaletteCategory = commandPrefix ? "command" : category;

  // 调用后端统一混合搜索；若处于隔离组件预览或后端未返回则平滑回退本地快照过滤
  useEffect(() => {
    if (!open || commandPrefix) {
      setLoading(false);
      return;
    }
    const seq = ++reqSeq.current;
    setLoading(true);
    const timer = window.setTimeout(() => {
      api.globalSearch({
        query: effectiveQuery,
        activeProjectId: activeProjectId ?? undefined,
        limit: 48,
      })
        .then(res => {
          if (seq !== reqSeq.current) return;
          setRemoteHits(Array.isArray(res?.hits) ? res.hits : []);
          setElapsedMs(typeof res?.elapsedMs === "number" ? res.elapsedMs : null);
        })
        .catch(() => {
          if (seq !== reqSeq.current) return;
          setRemoteHits([]);
          setElapsedMs(null);
        })
        .finally(() => {
          if (seq === reqSeq.current) setLoading(false);
        });
    }, effectiveQuery ? 90 : 0);
    return () => window.clearTimeout(timer);
  }, [open, commandPrefix, effectiveQuery, activeProjectId]);

  const builtInCommands = useMemo<PaletteEntry[]>(() => {
    const cmds: PaletteEntry[] = [
      {
        key: "cmd:overview",
        category: "command",
        icon: "layout",
        title: "前往概览（日程与全平台 Token 用量）",
        subtitle: "主导航 · 首页概览",
        badge: "导航",
        run: () => { onClose(); onGo({ page: "workbench" }); },
      },
      {
        key: "cmd:projects",
        category: "command",
        icon: "folder",
        title: "前往项目管理列表",
        subtitle: `共 ${projects.length} 个项目`,
        badge: "导航",
        run: () => { onClose(); onGo({ page: "projects" }); },
      },
      {
        key: "cmd:knowledge",
        category: "command",
        icon: "book",
        title: "前往知识库管理",
        subtitle: `共 ${libraries.length} 个知识库`,
        badge: "导航",
        run: () => { onClose(); onGo({ page: "knowledge" }); },
      },
      {
        key: "cmd:servers",
        category: "command",
        icon: "server",
        title: "前往服务器管理",
        subtitle: `共 ${hosts.length} 台主机`,
        badge: "导航",
        run: () => { onClose(); onGo({ page: "servers" }); },
      },
      {
        key: "cmd:theme",
        category: "command",
        icon: theme === "dark" ? "sun" : "moon",
        title: theme === "dark" ? "切换为浅色主题（Light）" : "切换为深色主题（Dark）",
        subtitle: "外观与界面配色",
        badge: "外观",
        run: () => { onToggleTheme(); onClose(); },
      },
      {
        key: "cmd:settings-models",
        category: "command",
        icon: "cpu",
        title: "打开设置 → 模型与供应商",
        subtitle: "配置大模型 API 密钥、端点与视觉能力",
        badge: "设置",
        run: () => { onClose(); onOpenSettings("models"); },
      },
      {
        key: "cmd:settings-routing",
        category: "command",
        icon: "workflow",
        title: "打开设置 → 模型路由（高/中/低难度分层）",
        subtitle: "配置任务难度负载池与条件路由规则",
        badge: "设置",
        run: () => { onClose(); onOpenSettings("routing"); },
      },
      {
        key: "cmd:settings-abilities",
        category: "command",
        icon: "puzzle",
        title: "打开设置 → 能力管理（Skill / MCP / Tools / 搜索）",
        subtitle: "管理 Agent 技能、MCP 连接与联网搜索引擎",
        badge: "设置",
        run: () => { onClose(); onOpenSettings("abilities"); },
      },
      {
        key: "cmd:settings-plugins",
        category: "command",
        icon: "code",
        title: "打开设置 → 插件管理（多语言 LSP 与文档引擎）",
        subtitle: "管理 Java / Python / C# / TS 等代码语义分析插件",
        badge: "设置",
        run: () => { onClose(); onOpenSettings("plugins"); },
      },
      {
        key: "cmd:activity",
        category: "command",
        icon: "bell",
        title: "打开活动与通知中心",
        subtitle: "查看待审批队列、后台语义模型与更新进度",
        badge: "系统",
        run: () => { onClose(); onOpenActivity(); },
      },
    ];
    if (activeProjectId) {
      cmds.unshift(
        {
          key: "cmd:proj-code",
          category: "command",
          icon: "code",
          title: "当前项目：切换到编码与 Git 页签",
          subtitle: "在当前打开的项目中直达代码编辑器",
          badge: "当前项目",
          run: () => { onClose(); onGo({ page: "project", projectId: activeProjectId, tab: "code" }); },
        },
        {
          key: "cmd:proj-req",
          category: "command",
          icon: "target",
          title: "当前项目：切换到需求阅读与导图页签",
          subtitle: "查看 Epic / Feature / Story 需求树",
          badge: "当前项目",
          run: () => { onClose(); onGo({ page: "project", projectId: activeProjectId, tab: "requirements" }); },
        },
      );
    }
    return cmds;
  }, [activeProjectId, hosts.length, libraries.length, onClose, onGo, onOpenActivity, onOpenSettings, onToggleTheme, projects.length, theme]);

  const openHit = useCallback((hit: GlobalSearchHit) => {
    onClose();
    if (hit.category === "project" && (hit.projectId || hit.id)) {
      onOpenObject({ page: "project", projectId: hit.projectId ?? hit.id, tab: "workbench" });
      return;
    }
    if (hit.category === "requirement" && hit.projectId && hit.entityId) {
      onOpenObject({ page: "project", projectId: hit.projectId, tab: "requirements" });
      window.setTimeout(() => requestLocate({ kind: "requirement", projectId: hit.projectId!, entityId: hit.entityId! }), 30);
      return;
    }
    if (hit.category === "file" && hit.projectId && hit.path) {
      const proj = projects.find(p => p.id === hit.projectId);
      onOpenObject({ page: "project", projectId: hit.projectId, tab: "code" });
      window.setTimeout(() => requestLocate({ kind: "file", projectId: hit.projectId!, rootUri: proj?.rootUri, path: hit.path! }), 30);
      return;
    }
    if (hit.category === "knowledge" && hit.libraryId) {
      onOpenObject({ page: "knowledge-lib", libId: hit.libraryId, noteId: hit.entityId ?? hit.path ?? undefined });
      return;
    }
    if (hit.category === "server" && (hit.hostId || hit.id)) {
      onOpenObject({ page: "server", hostId: hit.hostId ?? hit.id });
      return;
    }
    if (hit.category === "session") {
      if (hit.projectId) {
        onOpenObject({ page: "project", projectId: hit.projectId, tab: "workbench" });
      } else if (hit.hostId) {
        onOpenObject({ page: "server", hostId: hit.hostId });
      } else {
        onGo({ page: "workbench" });
      }
    }
  }, [onClose, onGo, onOpenObject, projects]);

  const entries = useMemo<PaletteEntry[]>(() => {
    const qLower = effectiveQuery.toLowerCase();
    const matchedCommands = builtInCommands.filter(cmd =>
      !qLower || cmd.title.toLowerCase().includes(qLower) || cmd.subtitle.toLowerCase().includes(qLower) || (cmd.badge ?? "").toLowerCase().includes(qLower),
    );

    if (effectiveCategory === "command") {
      return matchedCommands;
    }

    // 将后端混合检索结果映射为统一条目；若后端尚无返回（例如纯前端离线仿真），回退本地 projects/libraries/hosts 列表
    let dataEntries: PaletteEntry[] = [];
    if (remoteHits.length > 0) {
      dataEntries = remoteHits
        .filter(hit => effectiveCategory === "all" || hit.category === effectiveCategory)
        .map(hit => ({
          key: `hit:${hit.category}:${hit.id}`,
          category: (["project", "requirement", "knowledge", "file", "server", "session"].includes(hit.category) ? hit.category : "project") as Exclude<CommandPaletteCategory, "all">,
          icon: iconForCategory(hit.category),
          title: hit.title,
          subtitle: hit.subtitle,
          badge: hit.badge,
          run: () => openHit(hit),
        }));
    } else {
      const localProjects: PaletteEntry[] = (effectiveCategory === "all" || effectiveCategory === "project")
        ? projects
            .filter(p => !qLower || p.name.toLowerCase().includes(qLower) || p.rootUri.toLowerCase().includes(qLower))
            .slice(0, 10)
            .map(p => ({
              key: `local-proj:${p.id}`,
              category: "project",
              icon: "folder",
              title: p.name,
              subtitle: p.rootUri || (p.kind === "code" ? "研发项目" : "办公项目"),
              badge: p.kind === "code" ? "研发" : "办公",
              run: () => { onClose(); onOpenObject({ page: "project", projectId: p.id, tab: "workbench" }); },
            }))
        : [];
      const localLibs: PaletteEntry[] = (effectiveCategory === "all" || effectiveCategory === "knowledge")
        ? libraries
            .filter(l => !qLower || l.name.toLowerCase().includes(qLower))
            .slice(0, 8)
            .map(l => ({
              key: `local-kb:${l.id}`,
              category: "knowledge",
              icon: "book",
              title: l.name,
              subtitle: "知识库",
              badge: l.enabled ? "已启用" : "已停用",
              run: () => { onClose(); onOpenObject({ page: "knowledge-lib", libId: l.id }); },
            }))
        : [];
      const localHosts: PaletteEntry[] = (effectiveCategory === "all" || effectiveCategory === "server")
        ? hosts
            .filter(h => !qLower || h.name.toLowerCase().includes(qLower) || h.host.toLowerCase().includes(qLower))
            .slice(0, 8)
            .map(h => ({
              key: `local-srv:${h.id}`,
              category: "server",
              icon: "server",
              title: h.name,
              subtitle: `${h.username}@${h.host}:${h.port}`,
              badge: h.os || "SSH",
              run: () => { onClose(); onOpenObject({ page: "server", hostId: h.id }); },
            }))
        : [];
      dataEntries = [...localProjects, ...localLibs, ...localHosts];
    }

    if (effectiveCategory === "all") {
      return qLower ? [...dataEntries, ...matchedCommands.slice(0, 5)] : [...dataEntries, ...matchedCommands.slice(0, 6)];
    }
    return dataEntries;
  }, [builtInCommands, effectiveCategory, effectiveQuery, hosts, libraries, onClose, onOpenObject, openHit, projects, remoteHits]);

  useEffect(() => {
    setSelectedIndex(0);
  }, [effectiveQuery, effectiveCategory, entries.length]);

  useEffect(() => {
    const container = listRef.current;
    if (!container) return;
    const activeEl = container.querySelector<HTMLElement>(`[data-cmdk-idx="${selectedIndex}"]`);
    activeEl?.scrollIntoView({ block: "nearest" });
  }, [selectedIndex]);

  if (!open) return null;

  const grouped: Array<{ cat: Exclude<CommandPaletteCategory, "all">; items: Array<{ entry: PaletteEntry; flatIdx: number }> }> = [];
  entries.forEach((entry, idx) => {
    const last = grouped[grouped.length - 1];
    if (last && last.cat === entry.category) {
      last.items.push({ entry, flatIdx: idx });
    } else {
      grouped.push({ cat: entry.category, items: [{ entry, flatIdx: idx }] });
    }
  });

  const handleKeyDown = (e: React.KeyboardEvent) => {
    if (e.key === "Escape") {
      e.preventDefault();
      e.stopPropagation();
      onClose();
      return;
    }
    if (e.key === "ArrowDown") {
      e.preventDefault();
      if (entries.length > 0) setSelectedIndex(i => (i + 1) % entries.length);
      return;
    }
    if (e.key === "ArrowUp") {
      e.preventDefault();
      if (entries.length > 0) setSelectedIndex(i => (i - 1 + entries.length) % entries.length);
      return;
    }
    if (e.key === "Enter" && entries[selectedIndex]) {
      e.preventDefault();
      entries[selectedIndex].run();
    }
  };

  return (
    <div
      className="nc-cmdk-backdrop"
      data-testid="command-palette-backdrop"
      onMouseDown={e => { if (e.target === e.currentTarget) onClose(); }}
    >
      <div
        className="nc-cmdk-dialog"
        role="dialog"
        aria-modal="true"
        aria-label="全局搜索与快捷命令"
        data-testid="command-palette"
        onKeyDown={handleKeyDown}
      >
        <div className="nc-cmdk-input-bar">
          <Icon name="search" size={16} className="nc-cmdk-search-icon" />
          <input
            ref={inputRef}
            className="nc-cmdk-input"
            data-testid="command-palette-input"
            value={query}
            onChange={e => setQuery(e.target.value)}
            placeholder="搜索项目、需求(STORY-xxx)、知识库文档、代码文件、主机，输入 > 执行命令…"
            aria-label="全局搜索输入"
          />
          {loading && <span className="nc-cmdk-kbd">检索中…</span>}
          <span className="nc-cmdk-kbd">ESC</span>
        </div>

        <div className="nc-cmdk-filters" role="tablist" aria-label="检索范围筛选">
          {CATEGORY_TABS.map(tab => {
            const active = effectiveCategory === tab.id;
            return (
              <button
                key={tab.id}
                type="button"
                role="tab"
                aria-selected={active}
                className={`nc-cmdk-chip ${active ? "active" : ""}`}
                onClick={() => {
                  if (commandPrefix && tab.id !== "command") {
                    setQuery(effectiveQuery);
                  }
                  setCategory(tab.id);
                  inputRef.current?.focus();
                }}
              >
                {tab.icon && <Icon name={tab.icon} size={12} />}
                <span>{tab.label}</span>
              </button>
            );
          })}
        </div>

        <div className="nc-cmdk-list" ref={listRef} role="listbox" aria-label="检索结果">
          {entries.length === 0 ? (
            <div className="nc-cmdk-empty">
              {loading ? "正在跨模块检索…" : "未找到匹配的项目、需求、文档或命令"}
            </div>
          ) : (
            grouped.map(group => (
              <div key={group.cat}>
                <div className="nc-cmdk-group-title">{GROUP_LABELS[group.cat]}</div>
                {group.items.map(({ entry, flatIdx }) => {
                  const selected = flatIdx === selectedIndex;
                  return (
                    <button
                      key={entry.key}
                      type="button"
                      role="option"
                      aria-selected={selected}
                      data-cmdk-idx={flatIdx}
                      className={`nc-cmdk-item ${selected ? "selected" : ""}`}
                      onMouseEnter={() => setSelectedIndex(flatIdx)}
                      onClick={() => entry.run()}
                    >
                      <span className="nc-cmdk-item-icon">
                        <Icon name={entry.icon} size={15} />
                      </span>
                      <span className="nc-cmdk-item-body">
                        <span className="nc-cmdk-item-title-row">
                          <span className="nc-cmdk-item-title">{entry.title}</span>
                        </span>
                        <span className="nc-cmdk-item-sub">{entry.subtitle}</span>
                      </span>
                      {entry.badge && <span className="nc-cmdk-badge">{entry.badge}</span>}
                    </button>
                  );
                })}
              </div>
            ))
          )}
        </div>

        <div className="nc-cmdk-foot">
          <div className="nc-cmdk-foot-hints">
            <span className="nc-cmdk-foot-hint"><span className="nc-cmdk-kbd">↑↓</span> 选择</span>
            <span className="nc-cmdk-foot-hint"><span className="nc-cmdk-kbd">↵</span> 直达</span>
            <span className="nc-cmdk-foot-hint"><span className="nc-cmdk-kbd">&gt;</span> 命令模式</span>
            <span className="nc-cmdk-foot-hint"><span className="nc-cmdk-kbd">Ctrl+P</span> 搜代码文件</span>
          </div>
          <span className="nc-cmdk-foot-meta">
            {entries.length} 项结果{elapsedMs !== null ? ` · ${elapsedMs}ms` : ""}
          </span>
        </div>
      </div>
    </div>
  );
}
