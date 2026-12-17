import React, { createContext, useCallback, useContext, useEffect, useMemo, useRef, useState } from "react";
import * as api from "@/api";

export type Route =
  | { page: "workbench" }
  | { page: "projects" }
  | { page: "project"; projectId: string; tab: "workbench" | "requirements" | "design" | "tasks" | "code" | "orchestration" }
  | { page: "knowledge" }
  | { page: "knowledge-lib"; libId: string; noteId?: string }
  | { page: "servers" }
  | { page: "server"; hostId: string };

export interface WorkspaceWindow {
  key: string;
  route: Route;
  open?: boolean;
  /** CR-156：每次从入口「打开对象」自增；切换窗口页签（activateWindow）不变。 */
  openSeq?: number;
}

export function routeKey(route: Route): string {
  if (route.page === "project") return `project:${route.projectId}`;
  if (route.page === "knowledge-lib") return `knowledge:${route.libId}`;
  if (route.page === "server") return `server:${route.hostId}`;
  return "home";
}

export type ThemeMode = "system" | "light" | "dark";

interface AppState {
  route: Route;
  go: (route: Route) => void;
  openObject: (route: Route) => void;
  windows: WorkspaceWindow[];
  activateWindow: (key: string) => void;
  closeWindow: (key: string) => void;
  settingsOpen: boolean;
  setSettingsOpen: (value: boolean) => void;
  theme: "light" | "dark";
  /** CR-091：界面主题模式（含跟随系统）；theme 是解析后的实际色。 */
  themeMode: ThemeMode;
  setThemeMode: (mode: ThemeMode) => void;
  toggleTheme: () => void;
  aiVisible: boolean;
  setAiVisible: (value: boolean) => void;
  aiWidth: number;
  setAiWidth: (value: number) => void;
  /** UI-CR111-FEAT001-v1：项目侧栏在窄视口中显式开合。 */
  projectAiOverlay: boolean;
  /** CR-047：各项目当前选定的特性；仅用于显式新建执行会话，不自动改写已有会话。 */
  featureTargets: Record<string, { featureId: string; featureTitle: string } | null>;
  setFeatureTarget: (projectId: string, target: { featureId: string; featureTitle: string } | null) => void;
}

const AppCtx = createContext<AppState>(null as unknown as AppState);
export const useApp = () => useContext(AppCtx);

export function AppProvider({ children }: { children: React.ReactNode }) {
  const [windows, setWindows] = useState<WorkspaceWindow[]>([{ key: "home", route: { page: "workbench" } }]);
  const [activeKey, setActiveKey] = useState("home");
  const [settingsOpen, setSettingsOpen] = useState(false);
  const [themeMode, setThemeModeState] = useState<ThemeMode>("system");
  const [systemDark, setSystemDark] = useState(() =>
    typeof window !== "undefined" && window.matchMedia ? window.matchMedia("(prefers-color-scheme: dark)").matches : false);
  const theme: "light" | "dark" = themeMode === "system" ? (systemDark ? "dark" : "light") : themeMode;
  const [aiPreferences, setAiPreferences] = useState<Record<string, { visible: boolean; width: number }>>({});
  const [projectAiOverlay, setProjectAiOverlay] = useState(() => typeof window !== "undefined" && window.innerWidth <= 960);
  const [featureTargets, setFeatureTargets] = useState<Record<string, { featureId: string; featureTitle: string } | null>>({});
  const route = windows.find(window => window.key === activeKey)?.route ?? windows[0].route;
  const defaultAiVisible = !(activeKey.startsWith("project:") && projectAiOverlay);
  const aiPreference = aiPreferences[activeKey] ?? { visible: defaultAiVisible, width: 468 };

  useEffect(() => {
    let wasNarrow = window.innerWidth <= 960;
    const onResize = () => {
      const narrow = window.innerWidth <= 960;
      if (narrow && !wasNarrow) {
        setAiPreferences(preferences => Object.fromEntries(Object.entries(preferences).map(([key, preference]) =>
          [key, key.startsWith("project:") ? { ...preference, visible: false } : preference])));
      }
      wasNarrow = narrow;
      setProjectAiOverlay(narrow);
    };
    window.addEventListener("resize", onResize);
    onResize();
    return () => window.removeEventListener("resize", onResize);
  }, []);

  useEffect(() => {
    api.getTheme().then(value => {
      const next: ThemeMode = value === "dark" || value === "light" ? value : "system";
      setThemeModeState(next);
    }).catch(() => {});
  }, []);

  /* CR-091：跟随系统时监听系统深浅色变化。 */
  useEffect(() => {
    if (!window.matchMedia) return;
    const query = window.matchMedia("(prefers-color-scheme: dark)");
    const onChange = (event: MediaQueryListEvent) => setSystemDark(event.matches);
    query.addEventListener("change", onChange);
    return () => query.removeEventListener("change", onChange);
  }, []);

  useEffect(() => {
    document.documentElement.dataset.theme = theme;
  }, [theme]);

  const setThemeMode = useCallback((mode: ThemeMode) => {
    setThemeModeState(mode);
    api.setThemeCmd(mode).catch(() => {});
  }, []);

  const openSeqCounter = useRef(0);
  const go = useCallback((next: Route) => {
    const key = routeKey(next);
    setWindows(previous => {
      const existing = previous.find(window => window.key === key);
      if (!existing) return [...previous, { key, route: next, open: true }];
      return previous.map(window => window.key === key ? { ...window, route: next, open: true } : window);
    });
    setActiveKey(key);
  }, []);

  const openObject = useCallback((next: Route) => {
    const key = routeKey(next);
    /* CR-156：只有从入口「打开对象」才记一次打开序号；窗口页签切换（activateWindow）不增加。 */
    const openSeq = ++openSeqCounter.current;
    setWindows(previous => {
      const existing = previous.find(window => window.key === key);
      if (!existing) return [...previous, { key, route: next, open: true, openSeq }];
      return previous.map(window => window.key === key ? { ...window, open: true, openSeq } : window);
    });
    setActiveKey(key);
  }, []);
  const activateWindow = useCallback((key: string) => setActiveKey(key), []);
  const closeWindow = useCallback((key: string) => {
    if (key === "home") return;
    /* CR-075：关闭服务器工作台页签即断开该主机；切换页签不触发，断开失败不影响界面状态。 */
    if (key.startsWith("server:")) {
      const hostId = key.slice("server:".length);
      if (hostId) void api.serverDisconnect(hostId).catch(() => {});
    }
    // 关闭可见Tab，保留内存实例；不隐式停止后台或销毁未保存内容。
    setWindows(previous => previous.map(window => window.key === key ? { ...window, open: false } : window));
    setActiveKey(previous => previous === key ? "home" : previous);
  }, []);

  const setAiVisible = useCallback((visible: boolean) => {
    setAiPreferences(previous => ({
      ...previous,
      [activeKey]: { width: previous[activeKey]?.width ?? 468, visible },
    }));
  }, [activeKey]);
  const setAiWidth = useCallback((width: number) => {
    setAiPreferences(previous => ({
      ...previous,
      [activeKey]: { visible: previous[activeKey]?.visible ?? defaultAiVisible, width: Math.min(620, Math.max(320, width)) },
    }));
  }, [activeKey, defaultAiVisible]);
  const setFeatureTarget = useCallback((projectId: string, target: { featureId: string; featureTitle: string } | null) => {
    setFeatureTargets(previous => ({ ...previous, [projectId]: target }));
  }, []);
  /* CR-091：顶栏切换在跟随系统时按当前实际色切到相反固定值，避免「按了没反应」。 */
  const toggleTheme = useCallback(() => {
    setThemeMode(theme === "light" ? "dark" : "light");
  }, [theme, setThemeMode]);

  const value = useMemo(() => ({
    route, go, openObject, windows, activateWindow, closeWindow, settingsOpen, setSettingsOpen,
    theme, themeMode, setThemeMode, toggleTheme, aiVisible: aiPreference.visible, setAiVisible,
    aiWidth: aiPreference.width, setAiWidth, projectAiOverlay,
    featureTargets, setFeatureTarget,
  }), [route, go, openObject, windows, activateWindow, closeWindow, settingsOpen, theme, themeMode, setThemeMode, toggleTheme, aiPreference.visible, setAiVisible, aiPreference.width, setAiWidth, projectAiOverlay, featureTargets, setFeatureTarget]);

  return <AppCtx.Provider value={value}>{children}</AppCtx.Provider>;
}
