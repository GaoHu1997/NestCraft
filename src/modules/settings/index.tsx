import { useEffect, useMemo, useRef, useState } from "react";
import type { ReactNode } from "react";
import { getSetting } from "@/api";
import { UserAvatar } from "@/components/icon-tiles";
import { useAvatarPhoto } from "@/components/avatar";
import { usePaneWidth, ResizeHandle } from "@/components/pane-resize";
import { SettingsGeneral } from "./SettingsGeneral";
import { SettingsModels } from "./SettingsModels";
import { SettingsModelRouting } from "./SettingsModelRouting";
import { SettingsModelProbe } from "./SettingsModelProbe";
import { SettingsSdk } from "./SettingsSdk";
import { SettingsSkill } from "./SettingsSkill";
import { SettingsMcp } from "./SettingsMcp";
import { SettingsTool } from "./SettingsTool";
import { SettingsSearch } from "./SettingsSearch";
import { SettingsPlugins } from "./SettingsPlugins";
import { SettingsArchive } from "./SettingsArchive";
import { SettingsConfirm, SettingsIcon } from "./SettingsDialog";
import { AbilityChromeContext, type AbilityChromeApi, type AbilityKind } from "./abilityChrome";
import {
  activePluginTaskCount, ensurePluginListeners, getPluginsSnapshot, refreshAllPlugins, subscribePlugins,
  type PluginKind,
} from "./pluginStore";
import "./settings.css";
import "./cr085-abilities.css";
import "./cr118-routing.css";
import "./cr164-abilities.css";
import "./cr168-unified.css";

const TABS = [
  { id: "general", label: "通用设置", icon: "settings", sub: "用户信息、代码样式与服务器默认值。" },
  // CR-196：归档会话（位于通用之后，可搜索查看/恢复/永久删除已归档会话）。
  { id: "archive", label: "归档会话", icon: "inbox", sub: "已归档的会话不会出现在项目与工作区的历史记录中；可在此按项目搜索、查看、恢复或永久删除。" },
  { id: "models", label: "模型管理", icon: "cpu", sub: "供应商、密钥、端点与模型配置。" },
  { id: "routes", label: "模型路由", icon: "layers", sub: "默认 Auto 按任务难度自动分发；自定义分组按顺序、流速等规则选模并依次故障切换" },
  { id: "probe", label: "模型检测", icon: "shield", sub: "三道整数挑战取样，比对指纹库列出最可能的模型。" },
  { id: "sdk", label: "SDK 与 CLI", icon: "terminal", sub: "CLI 管理与 SDK 管理。" },
  // CR-099：Skill / MCP / Tools / 搜索 合并为「能力管理」内的四个页签。
  { id: "abilities", label: "能力管理", icon: "layers", sub: "统一管理智能体可用的技能、MCP 服务、内置工具与联网搜索" },
  // CR-157：应用级受管插件统一在设置中管理，知识库不再单独提供插件页。
  { id: "plugins", label: "插件管理", icon: "puzzle", sub: "本机受管插件、下载进度与安装位置。" },
];
const ABILITY_TABS = [
  { id: "skill", label: "Skill", icon: "sparkles" },
  { id: "mcp", label: "MCP", icon: "link" },
  { id: "tool", label: "Tools", icon: "wrench" },
  { id: "search", label: "搜索", icon: "globe" },
] as const;
type AbilityTab = typeof ABILITY_TABS[number]["id"];
const ABILITY_IDS = ABILITY_TABS.map(t => t.id) as readonly string[];
/** 旧链接兼容：能力相关页签归到「能力管理」，并记住具体子页。 */
const normalizeTab = (tab: string) => {
  const alias: Record<string, string> = { cli: "sdk", skills: "skill", tools: "tool" };
  const next = alias[tab] || tab;
  if (next === "abilities") return "abilities";
  if (ABILITY_IDS.includes(next)) return "abilities";
  return TABS.some(t => t.id === next) ? next : "general";
};
const abilityFromTab = (tab: string): AbilityTab => {
  const alias: Record<string, string> = { skills: "skill", tools: "tool" };
  const next = alias[tab] || tab;
  return (ABILITY_IDS.includes(next) ? next : "skill") as AbilityTab;
};

export function SettingsCenter(props: { initialTab: string; initialPlugin?: PluginKind | null; initialOpenConfig?: boolean; onOpenTab: (tab: string) => void; onClose: () => void }) {
  const initialNormalized = normalizeTab(props.initialTab);
  const [tab, setTab] = useState(initialNormalized);
  // CR-165：按需挂载已访问的一级分类并在首次挂载后 hidden 保活，避免打开默认「通用」设置时
  // 同时挂载全部 10 个子页并发起 35+ 次 IPC 与 6 路 npm 检测子进程。
  const [visitedTabs, setVisitedTabs] = useState<Set<string>>(() => new Set([initialNormalized]));
  if (!visitedTabs.has(tab)) {
    const next = new Set(visitedTabs);
    next.add(tab);
    setVisitedTabs(next);
  }
  // CR-099：能力管理内的当前子页（Skill／MCP／Tools／搜索）。
  const [abilityTab, setAbilityTab] = useState<AbilityTab>(abilityFromTab(props.initialTab));
  // CR-164：能力工作台统一壳——四页签实时计数、页头上下文操作与工具栏右侧筛选区。
  const [abilityCounts, setAbilityCounts] = useState<Record<AbilityKind, string>>({ skill: "…", mcp: "…", tool: "…", search: "…" });
  const [abilityActions, setAbilityActions] = useState<Partial<Record<AbilityKind, ReactNode>>>({});
  const [abilityTools, setAbilityTools] = useState<Partial<Record<AbilityKind, ReactNode>>>({});
  const [abilityFoot, setAbilityFoot] = useState<Partial<Record<AbilityKind, ReactNode>>>({});
  const abilityChrome = useMemo<AbilityChromeApi>(() => ({
    setCount: (kind, text) => setAbilityCounts(prev => (prev[kind] === text ? prev : { ...prev, [kind]: text })),
    setActions: (kind, node) => setAbilityActions(prev => (prev[kind] === node ? prev : { ...prev, [kind]: node })),
    setTools: (kind, node) => setAbilityTools(prev => (prev[kind] === node ? prev : { ...prev, [kind]: node })),
    setFoot: (kind, node) => setAbilityFoot(prev => (prev[kind] === node ? prev : { ...prev, [kind]: node })),
  }), []);
  // CR-157：从知识库缺失态或其他入口打开指定插件详情。
  const [pluginTarget, setPluginTarget] = useState<PluginKind | null>(props.initialPlugin ?? null);
  const [pluginOpenConfig, setPluginOpenConfig] = useState<boolean>(Boolean(props.initialOpenConfig));
  const [pluginTasks, setPluginTasks] = useState(0);
  // CR-091：通用页有未保存改动时，关闭设置前先确认。
  const [generalDirty, setGeneralDirty] = useState({ dirty: false, count: 0 });
  const [confirmClose, setConfirmClose] = useState(false);
  useEffect(() => {
    const onDirty = (event: Event) => {
      const detail = (event as CustomEvent<{ dirty?: boolean; count?: number }>).detail;
      setGeneralDirty({ dirty: Boolean(detail?.dirty), count: Number(detail?.count ?? 0) });
    };
    window.addEventListener("settings:general-dirty", onDirty);
    return () => window.removeEventListener("settings:general-dirty", onDirty);
  }, []);
  const requestClose = () => {
    // CR-157：详情抽屉打开时，Escape / 关闭只收起抽屉，避免连设置弹窗一起关闭。
    if (dialogRef.current?.querySelector(".plug-drawer-backdrop .plug-drawer")) {
      window.dispatchEvent(new CustomEvent("settings-plugins:close-drawer"));
      return;
    }
    // CR-164：能力管理的内嵌抽屉打开时，Escape / 关闭只收起抽屉。
    const capDrawerClose = dialogRef.current?.querySelector<HTMLElement>(".cap-drawer-close-proxy");
    if (capDrawerClose) { capDrawerClose.click(); return; }
    if (tab === "general" && generalDirty.dirty) setConfirmClose(true);
    else props.onClose();
  };
  const [profile, setProfile] = useState({ name: "", email: "" });
  // 设置左栏头像与通用页/弹窗同源（自定义照片优先，默认品牌 Logo）。
  const settingsPhoto = useAvatarPhoto();
  const dialogRef = useRef<HTMLDialogElement>(null);
  const layoutRef = useRef<HTMLDivElement>(null);
  // CR-068 S01：左分类导航常驻（不再提供右下角收展按钮），会话内残留的折叠状态不再生效。
  const navigation = usePaneWidth("settings", "navigation", { default: 224, min: 176, max: 320, side: "left", containerRef: layoutRef, minCenter: 320, visible: true });
  useEffect(() => { setTab(normalizeTab(props.initialTab)); setAbilityTab(abilityFromTab(props.initialTab)); setPluginTarget(props.initialPlugin ?? null); setPluginOpenConfig(Boolean(props.initialOpenConfig)); }, [props.initialTab, props.initialPlugin, props.initialOpenConfig]);
  useEffect(() => {
    let alive = true;
    const sync = () => { if (alive) setPluginTasks(activePluginTaskCount()); };
    sync();
    const unsubscribe = subscribePlugins(sync);
    void ensurePluginListeners().then(() => {
      if (initialNormalized === "plugins" || activePluginTaskCount() > 0) {
        return refreshAllPlugins().then(sync);
      }
    }).catch(() => {});
    return () => { alive = false; unsubscribe(); };
  }, []);
  useEffect(() => {
    if (tab === "plugins") void refreshAllPlugins().catch(() => {});
  }, [tab]);
  useEffect(() => {
    const dialog = dialogRef.current;
    // CR-068 S02：关闭后焦点回到打开前的入口（X／Escape／遮罩三条路径共用）。
    const returnFocus = document.activeElement instanceof HTMLElement ? document.activeElement : null;
    dialog?.showModal();
    return () => {
      if (dialog?.open) dialog.close();
      if (returnFocus?.isConnected) returnFocus.focus({ preventScroll: true });
    };
  }, []);
  useEffect(() => {
    let alive = true;
    Promise.all([getSetting("user.name"), getSetting("user.email")]).then(([name, email]) => {
      if (alive) setProfile({ name: name || "", email: email || "" });
    }).catch(() => {});
    const changed = (event: Event) => {
      const detail = (event as CustomEvent<{ profile?: { name: string; email: string } }>).detail;
      if (detail?.profile) setProfile({ name: detail.profile.name, email: detail.profile.email });
    };
    window.addEventListener("app:settings-changed", changed);
    return () => { alive = false; window.removeEventListener("app:settings-changed", changed); };
  }, []);
  const selected = TABS.find(t => t.id === tab)!;
  const open = (id: string) => { setTab(id); if (id !== "plugins") { setPluginTarget(null); setPluginOpenConfig(false); } props.onOpenTab(id); };
  useEffect(() => {
    const listener = (e: Event) => {
      const detail = (e as CustomEvent<{ tab?: string; plugin?: PluginKind; openConfig?: boolean }>).detail;
      const next = detail?.tab;
      if (!next) return;
      setTab(normalizeTab(next));
      setAbilityTab(abilityFromTab(next));
      setPluginTarget(detail?.plugin ?? null);
      setPluginOpenConfig(Boolean(detail?.openConfig));
      props.onOpenTab(normalizeTab(next));
    };
    window.addEventListener('settings:open-tab', listener);
    return () => window.removeEventListener('settings:open-tab', listener);
  }, [props.onOpenTab]);
  return <dialog ref={dialogRef} className="set-modal" aria-label="设置与账户" onCancel={(e) => { e.preventDefault(); requestClose(); }} onMouseDown={(e) => {
    if (e.target !== e.currentTarget) return;
    const rect = e.currentTarget.getBoundingClientRect();
    if (e.clientX < rect.left || e.clientX > rect.right || e.clientY < rect.top || e.clientY > rect.bottom) requestClose();
  }}>
    <AbilityChromeContext.Provider value={abilityChrome}>
    <div className="set-shell pane-container" ref={layoutRef}>
      <nav {...navigation.paneProps} className={`${navigation.paneProps.className} set-nav`} style={navigation.style} aria-label="设置分类">
        <div className="set-user"><UserAvatar size={34} photo={settingsPhoto} /><div><b>{profile.name || "未设置名称"}</b><span>{profile.email || "未设置邮箱"}</span></div></div>
        <div className="set-nav-list">{TABS.map(t => <button key={t.id} data-tab={t.id} className={`set-nav-btn ${tab === t.id ? "active" : ""}`} aria-current={tab === t.id ? "page" : undefined} onClick={() => open(t.id)}><SettingsIcon name={t.icon} />{t.label}{t.id === "plugins" && pluginTasks > 0 && <span className="set-nav-badge" aria-label={`${pluginTasks} 个下载任务`}>{pluginTasks}</span>}</button>)}</div>
        <ResizeHandle pane={navigation} label="设置分类" />
      </nav>
      <section className="set-body">
        {/* CR-068 S01/S04：头部只放标题与说明。模型页生图图标若接到本行，按设计位于最右业务位（CSS margin-left:auto），
            头部右侧预留 58px，右上 X 独立定位在 14px，两者不重叠。 */}
        <div className="set-head cr164-set-head">
          <div className="set-head-title"><h2>{selected.label}</h2>
            <span className="set-head-sub">{selected.sub}</span>
          </div>
          {/* CR-099：新增供应商已移到列表下方，头部只留生图配置。 */}
          {tab === "models" && <div className="row cr085-head-actions"><button type="button" className="set-icon-btn set-head-imagegen" onClick={() => window.dispatchEvent(new CustomEvent("settings:open-imagegen"))} title="生图配置" aria-label="生图配置"><SettingsIcon name="image" /></button></div>}
          {tab === "plugins" && <div className="set-head-actions"><button type="button" className="btn sm" onClick={() => void refreshAllPlugins()}>刷新状态</button></div>}
          {tab === "abilities" && <div className="set-head-actions cr164-head-actions">{abilityActions[abilityTab]}</div>}
        </div>
        <div className={`set-scroll${tab === "plugins" ? " set-plugins-scroll" : ""}`} hidden={tab === "abilities" || tab === "archive"}>
          {(tab === "general" || visitedTabs.has("general")) && <div hidden={tab !== "general"}><SettingsGeneral /></div>}
          {(tab === "models" || visitedTabs.has("models")) && <div hidden={tab !== "models"}><SettingsModels /></div>}
          {(tab === "routes" || visitedTabs.has("routes")) && <div hidden={tab !== "routes"}><SettingsModelRouting /></div>}
          {/* CR-058：模型检测十九针探针（左栏「模型管理」下方独立页签）。 */}
          {(tab === "probe" || visitedTabs.has("probe")) && <div hidden={tab !== "probe"}><SettingsModelProbe /></div>}
          {(tab === "sdk" || visitedTabs.has("sdk")) && <div hidden={tab !== "sdk"}><SettingsSdk /></div>}
          {/* CR-157：应用级插件统一管理，常驻挂载保持下载/详情状态。 */}
          {(tab === "plugins" || visitedTabs.has("plugins") || pluginTarget !== null) && <div hidden={tab !== "plugins"}><SettingsPlugins initialKind={pluginTarget} initialOpenConfig={pluginOpenConfig} onConsumeInitialKind={() => { setPluginTarget(null); setPluginOpenConfig(false); }} /></div>}
        </div>
        {/* CR-196：归档会话（默认归档记录列表 + 按需只读查看对话框）。 */}
        {(tab === "archive" || visitedTabs.has("archive")) && <div className="arch-workspace" hidden={tab !== "archive"}><SettingsArchive active={tab === "archive"} /></div>}
        {/* CR-164 / CR-175：能力管理统一工作台——标题区、独立页签行、操作行、主滚动区、内嵌抽屉挂载点。
            UI-CR164-v4：页签行只放四页签，搜索/筛选操作行独立置于页签下方（右对齐）。
            进入「能力管理」后四子页常驻挂载，保证四页签实时计数完整，切换只切显隐。 */}
        <div className="cap-workspace" hidden={tab !== "abilities"}>
          <div className="cap-toolbar">
            <div className="cap-tabs" role="tablist" aria-label="能力管理分类">
              {ABILITY_TABS.map(t => <button key={t.id} type="button" role="tab" className="cap-tab" aria-selected={abilityTab === t.id}
                aria-controls={`ability-panel-${t.id}`} onClick={() => setAbilityTab(t.id)}>
                <SettingsIcon name={t.icon} /><span>{t.label}</span><span className="cap-tab-count">{abilityCounts[t.id]}</span>
              </button>)}
            </div>
          </div>
          <div className="cap-filterbar" role="region" aria-label="搜索与筛选">{abilityTools[abilityTab]}</div>
          <div className="cap-scroll set-scroll" id={`ability-panel-${abilityTab}`} role="tabpanel">
            {(tab === "abilities" || visitedTabs.has("abilities")) && <>
              <div hidden={abilityTab !== "skill"}><SettingsSkill /></div>
              <div hidden={abilityTab !== "mcp"}><SettingsMcp /></div>
              <div hidden={abilityTab !== "tool"}><SettingsTool /></div>
              <div hidden={abilityTab !== "search"}><SettingsSearch /></div>
            </>}
          </div>
          {abilityTab === "search" && <div className="cap-dock-foot">{abilityFoot.search}</div>}
          <div className="cap-drawer-root" id="ability-drawer-root" />
        </div>
      </section>
      {/* CR-068 S01/S02：右上角 X 关闭；左栏不再有「设置与账户」文案与关闭按钮。 */}
      <button type="button" className="set-icon-btn set-close" aria-label="关闭设置" title="关闭" onClick={requestClose}><SettingsIcon name="close" /></button>
      {confirmClose && <SettingsConfirm title="放弃未保存的更改？" message={`通用设置有 ${generalDirty.count} 项更改尚未保存，关闭后不会写入。`}
        onCancel={() => setConfirmClose(false)}
        onOk={() => { setConfirmClose(false); props.onClose(); }} />}
    </div>
    </AbilityChromeContext.Provider>
  </dialog>;
}
