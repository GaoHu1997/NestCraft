import { Icon, CliLogo } from "@/components/icons";
import { useApp } from "@/store/app";
import { ResizeHandle, usePaneWidth } from "@/components/pane-resize";
import { cloneElement, isValidElement, useEffect, useLayoutEffect, useMemo, useRef, useState } from "react";
import type { EffortMap, ModelCandidate, SdkState } from "@/api";
import { EFFORT_ORDER, protocolAllowed } from "@/modules/settings/modelCapacity";
import { permissionLabel, permissionOptions as cliPermissionOptions, type PermissionId } from "@/modules/settings/cliCapabilities";
import type { ReactNode } from "react";
import "./model-picker.css";
import { ChatConfigPopup, useChatOverlay } from "./overlay";

/** 展示名不改变保存的原始 key 或 wire 映射。未知自定义档位保留，不推断其强弱。 */
const EFFORT_ALIASES: Record<string, string> = { "关闭": "off", "低": "low", "中": "medium", "高": "high", "极高": "xhigh", "最高": "max", none: "off" };
const EFFORT_LABELS: Record<string, string> = { off: "Off", minimal: "Minimal", low: "Low", medium: "Medium", high: "High", xhigh: "XHigh", max: "Max" };
function effortKind(value: string): string { return EFFORT_ALIASES[value.toLowerCase()] ?? value.toLowerCase(); }
export function displayEffort(value: string): string { return EFFORT_LABELS[effortKind(value)] ?? value; }
/** null 是“不下发参数”的有效档位；仅排序有效声明，未知档位稳定放在已知阶梯之后。 */
export function effectiveEfforts(efforts?: EffortMap): string[] {
  const rank = (key: string) => { const index = (EFFORT_ORDER as readonly string[]).indexOf(effortKind(key)); return index < 0 ? EFFORT_ORDER.length : index; };
  return Object.keys(efforts ?? {}).filter(k => k.length > 0 && (efforts![k] === null || typeof efforts![k] === "string" && !!efforts![k]?.trim())).sort((a, b) => rank(a) - rank(b));
}
export function supportsThinking(efforts?: EffortMap): boolean {
  return effectiveEfforts(efforts).some(k => k.toLowerCase() !== "off" && typeof efforts![k] === "string" && !!efforts![k]?.trim());
}
/** BUG-035：对话框权限与「设置 → SDK 与 CLI」同源（cliCapabilities），不再维护第二份表。 */
export type { PermissionId };
export { permissionSupported } from "@/modules/settings/cliCapabilities";

/** CR-079：助理（平台主代理）专属权限档位，由平台工具白名单与运行策略决定，与 CLI 档位分开。 */
export type PlatformPermissionId = "readonly" | "limited" | "full";
export const PLATFORM_PERMISSIONS: { id: PlatformPermissionId; name: string; desc: string }[] = [
  { id: "readonly", name: "只读", desc: "仅读取/查询类工具，不写文件、不执行命令" },
  { id: "limited", name: "受限", desc: "白名单工具可读，写入与命令需逐次确认" },
  { id: "full", name: "完全访问", desc: "白名单内全部工具【谨慎使用】" },
];

/** 不扩大可用性：先过滤通道资格，再按模型／稳定组身份展示；保留合法已选路由协议。 */
export function compatibleModels(candidates: ModelCandidate[], cliId: string | null, runner: "cli" | "platform" = "cli", selected?: { providerId: string | null; modelId: string | null }): ModelCandidate[] {
  const models = new Map<string, ModelCandidate>();
  for (const m of candidates) {
    const extra = m as ModelCandidate & { image?: boolean; imageGen?: boolean; text?: boolean; modalities?: string[] };
    if (!protocolAllowed(m.protocol, runner === "platform" ? null : cliId)) continue;
    if (extra.image || extra.imageGen || extra.text === false || extra.modalities?.includes("生图")) continue;
    const route = m.providerId === "__route_groups__";
    const modelIdentity = route ? m.modelId.replace(/::(?:openai|anthropic)$/, "") : m.modelId;
    const identity = `${m.providerId}\u0000${modelIdentity}`;
    // 后端顺序保留上游偏好；当前协议有效时替换同组候选，不改变组的列表位置。
    if (!models.has(identity) || (route && m.providerId === selected?.providerId && m.modelId === selected?.modelId)) models.set(identity, m);
  }
  return [...models.values()];
}

function fmtCtx(n: number | null): string {
  if (n == null || !Number.isFinite(n) || n <= 0) return "—";
  if (n >= 1_000_000) return `${Number.isInteger(n / 1_000_000) ? n / 1_000_000 : (n / 1_000_000).toFixed(1)}M`;
  return n >= 1000 ? `${Math.round(n / 1000)}k` : String(n);
}

type ModelSelectionPatch = { providerId?: string; modelId?: string; effort?: string; expectedProviderId?: string; expectedModelId?: string };

export function ModelPicker(props: {
  addControl?: ReactNode;
  sendControl?: ReactNode;
  cliId: string | null;
  providerId: string | null;
  modelId: string | null;
  effort: string | null;
  permissionId?: string;
  cliCandidates: SdkState[];
  models: ModelCandidate[];
  locked?: boolean;
  onChange: (patch: ModelSelectionPatch & { cliId?: string; permissionId?: PermissionId }) => boolean | void | Promise<boolean | void>;
  /** CR-069：会话运行通道（缺省 cli）。 */
  runner?: "cli" | "platform";
  onRuntimeChange: (target: { runner: "platform" } | { runner: "cli"; cliId: string }) => void;
  /** CR-079：助理专属权限档位。 */
  platformPermission?: PlatformPermissionId | null;
  onPlatformPermissionChange?: (next: PlatformPermissionId) => void;
}) {
  const overlay = useChatOverlay();
  const { setSettingsOpen } = useApp();
  const cliRef = useRef<HTMLButtonElement>(null);
  const permissionRef = useRef<HTMLButtonElement>(null);
  const modelRef = useRef<HTMLButtonElement>(null);
  const modelGridRef = useRef<HTMLDivElement>(null);
  const [narrowModelMenu, setNarrowModelMenu] = useState(() => window.matchMedia("(max-width: 720px)").matches);
  useEffect(() => {
    const media = window.matchMedia("(max-width: 720px)");
    const update = () => setNarrowModelMenu(media.matches);
    update();
    media.addEventListener("change", update);
    return () => media.removeEventListener("change", update);
  }, []);
  const providerPane = usePaneWidth(overlay.scopeId, "model-providers", {
    default: narrowModelMenu ? 105 : 120, min: 96, max: 180, side: "left", containerRef: modelGridRef,
    minCenter: 140, visible: true, disabled: props.locked,
  });
  const { registerTrigger } = overlay;
  useLayoutEffect(() => {
    registerTrigger("cli", cliRef.current);
    registerTrigger("perm", permissionRef.current);
    registerTrigger("model", modelRef.current);
    return () => { registerTrigger("cli", null); registerTrigger("perm", null); registerTrigger("model", null); };
  }, [registerTrigger]);
  const [query, setQuery] = useState("");
  const [provider, setProvider] = useState(props.providerId);
  const [modelSaveError, setModelSaveError] = useState("");
  const modelSaveAttempt = useRef(0);
  const runner = props.runner ?? "cli";
  const platformRunner = runner === "platform";
  // 同组只展示一项；已选内部协议精确匹配，失效时不冒充其他协议已选。
  const models = useMemo(() => compatibleModels(props.models, props.cliId, runner, { providerId: props.providerId, modelId: props.modelId }), [props.models, props.cliId, runner, props.providerId, props.modelId]);
  const curModel = models.find(m => m.providerId === props.providerId && m.modelId === props.modelId) ?? null;
  const lastSelectedModel = useRef<ModelCandidate | null>(null);
  const previous = lastSelectedModel.current;
  const previousSelected = previous?.providerId === props.providerId && previous.modelId === props.modelId ? previous : null;
  const effortKeys = effectiveEfforts(curModel?.efforts);
  const noLegalEffort = !!curModel && Object.keys(curModel.efforts).length > 0 && !effortKeys.length;
  useLayoutEffect(() => {
    if (curModel && (!noLegalEffort || !previousSelected)) lastSelectedModel.current = curModel;
  }, [curModel, noLegalEffort, previousSelected]);
  // 候选接口只返回可用项。当前项失效时，保留同一已知项作为只读行，绝不回填可用候选。
  const unavailableModel = !curModel ? previousSelected : null;
  const groups = useMemo(() => {
    const map = new Map<string, { id: string; name: string; models: ModelCandidate[] }>();
    for (const m of models) {
      if (!map.has(m.providerId)) map.set(m.providerId, { id: m.providerId, name: m.providerName, models: [] });
      map.get(m.providerId)!.models.push(m);
    }
    if (unavailableModel) {
      const group = map.get(unavailableModel.providerId);
      if (group) group.models.unshift(unavailableModel);
      else map.set(unavailableModel.providerId, { id: unavailableModel.providerId, name: unavailableModel.providerName, models: [unavailableModel] });
    }
    return [...map.values()];
  }, [models, unavailableModel]);
  useEffect(() => {
    if (overlay.activeOverlay === "model") { setProvider(props.providerId ?? groups[0]?.id ?? null); setQuery(""); }
    setModelSaveError("");
    return () => { modelSaveAttempt.current += 1; };
  }, [overlay.activeOverlay]);
  const platformOk = props.models.length > 0;
  const runtimeLabel = platformRunner ? "栖造 NestCraft" : props.cliId ?? "未配置";
  const selectedEffort = props.effort || curModel?.defaultEffort || "";
  const effortStale = !!selectedEffort && !!curModel && !effortKeys.includes(selectedEffort);
  const cliStale = !!props.cliId && !props.cliCandidates.some(c => c.id === props.cliId);
  const modelStale = !!props.modelId && !curModel;
  const effortLabel = noLegalEffort ? "无合法档位" : effortStale ? `${displayEffort(selectedEffort)}（失效）`
    : !curModel ? previousSelected && selectedEffort ? displayEffort(selectedEffort) : "未配置"
      : effortKeys.length ? selectedEffort ? displayEffort(selectedEffort) : "未选择档位" : "默认";
  const providerLabel = curModel?.providerName ?? unavailableModel?.providerName ?? props.models.find(m => m.providerId === props.providerId)?.providerName ?? (props.providerId === "__route_groups__" ? "路由组" : props.providerId) ?? "未配置";
  const selectedModelName = curModel?.displayName || unavailableModel?.displayName || (props.providerId === "__route_groups__" ? "已失效的路由组" : props.modelId) || "未配置";
  const modelLabel = `${selectedModelName}${modelStale || !curModel && platformRunner ? "（不可用）" : ""}`;
  const triggerEffortLabel = noLegalEffort ? "需重选" : effortLabel;
  const fullModelLabel = `${providerLabel} · ${modelLabel} ${triggerEffortLabel}`;
  const currentProvider = groups.find(g => g.id === provider) ?? groups[0];
  const searchQuery = query.trim().toLowerCase();
  const rows = currentProvider?.models.filter(m => `${m.displayName} ${m.modelId}`.toLowerCase().includes(searchQuery)) ?? [];
  const currentPermission = props.permissionId ?? "default";
  // BUG-035：只取当前 CLI 已验证的档位；不可用项不出现（与设置页 PermissionSelect 同源）。
  const permissions = cliPermissionOptions(props.cliId).filter(p => p.enabled);
  const selectedPermission = permissions.find(p => p.id === currentPermission) ?? null;
  const permissionStale = props.permissionId !== undefined && !selectedPermission;
  const permissionName = selectedPermission?.name ?? "请选择权限";
  const nativePermission = selectedPermission?.desc ?? (permissionStale ? "当前档位不属于该 CLI，请重新选择" : "当前 CLI 没有已验证的权限档位");
  const permissionDisabled = props.locked || !permissions.length;
  const platformPermissionId = props.platformPermission === undefined ? "limited" : props.platformPermission;
  const platformPermission = PLATFORM_PERMISSIONS.find(p => p.id === platformPermissionId);
  const activePermissionName = platformRunner ? platformPermission?.name ?? "请选择权限" : permissionName;
  const activePermissionHint = platformRunner ? platformPermission?.desc : nativePermission;
  const configurationInvalid = modelStale || effortStale || noLegalEffort || platformRunner && !curModel;
  const sendControl = configurationInvalid && isValidElement<{ disabled?: boolean; "aria-label"?: string }>(props.sendControl)
    && props.sendControl.props["aria-label"] === "发送"
    ? cloneElement(props.sendControl, { disabled: true }) : props.sendControl;
  const saveModelSelection = async (patch: ModelSelectionPatch, failure: string) => {
    const attempt = ++modelSaveAttempt.current;
    setModelSaveError("");
    try {
      if (await props.onChange(patch) !== false) return;
    } catch { /* 回调拒绝与返回失败使用相同的菜单反馈。 */ }
    if (attempt === modelSaveAttempt.current) setModelSaveError(failure);
  };
  const changeEffort = (effort: string) => saveModelSelection({ effort,
    ...(props.providerId && props.modelId ? { expectedProviderId: props.providerId, expectedModelId: props.modelId } : {}),
  }, "思考等级保存失败，仍使用上次保存的档位；请重试。");
  const modelFeedback = modelSaveError || (modelStale ? "当前选定模型不可用，请重新选择；不会静默切换模型。"
    : noLegalEffort ? "当前模型没有有效思考档位，请重新选择模型。"
    : effortStale ? "当前思考档位已失效，请重新选择。" : "");
  const visibleEfforts = modelStale || noLegalEffort ? effectiveEfforts(previousSelected?.efforts) : effortKeys;
  const levelDisabled = props.locked || modelStale || noLegalEffort;
  return <>
    <div className="chat-controls-leading">
      {props.addControl}
      {props.addControl && <span className="chat-controls-divider" aria-hidden="true" />}
    <button type="button" ref={cliRef} className={`chat-ctl-chip cli ${!platformRunner && cliStale ? "stale" : ""}`} data-chat-overlay-trigger="cli" aria-haspopup="dialog" aria-controls={`${overlay.scopeId}-config-cli`} disabled={props.locked} aria-label={`切换运行时：${runtimeLabel}`} title={`切换运行时：${runtimeLabel}${!platformRunner && cliStale ? "（已失效）" : ""}${props.locked ? " · 运行快照已锁定" : ""}`} aria-expanded={overlay.activeOverlay === "cli"} onClick={e => overlay.toggle("cli", e.currentTarget)}>
      {platformRunner ? <NestCraftLogo size={16} /> : <CliLogo id={props.cliId ?? "unknown"} size={16} />}
    </button>
    {platformRunner
      ? <button ref={permissionRef} className={`chat-ctl-chip perm${platformPermission ? "" : " stale"}`} data-chat-overlay-trigger="perm" aria-haspopup="dialog" aria-controls={`${overlay.scopeId}-config-perm`} disabled={props.locked} aria-label={`助理权限：${activePermissionName}`} title={[activePermissionName, activePermissionHint, props.locked && "运行快照已锁定"].filter(Boolean).join(" · ")} aria-expanded={overlay.activeOverlay === "perm"} onClick={e => overlay.toggle("perm", e.currentTarget)}><ShieldIcon /><span className="chat-permission-caption">{activePermissionName}</span></button>
      : <button ref={permissionRef} className={`chat-ctl-chip perm ${permissionStale ? "stale" : ""}`} data-chat-overlay-trigger="perm" aria-haspopup="dialog" aria-controls={`${overlay.scopeId}-config-perm`} disabled={permissionDisabled} aria-label={`权限模式：${activePermissionName}`} title={[activePermissionName, activePermissionHint, props.locked && "运行快照已锁定"].filter(Boolean).join(" · ")} aria-expanded={overlay.activeOverlay === "perm"} onClick={e => overlay.toggle("perm", e.currentTarget)}><ShieldIcon /><span className="chat-permission-caption">{activePermissionName}</span></button>}
    </div>
    <div className="chat-controls-trailing">
    <button ref={modelRef} className={`chat-ctl-chip model ${modelStale || effortStale || noLegalEffort ? "stale" : ""}`} data-chat-overlay-trigger="model" aria-haspopup="dialog" aria-controls={`${overlay.scopeId}-config-model`} disabled={props.locked} aria-label={`选择模型：${fullModelLabel}`} title={`${fullModelLabel}${props.locked ? " · 运行／审批快照已锁定" : ""}`} aria-expanded={overlay.activeOverlay === "model"} onClick={e => overlay.toggle("model", e.currentTarget)}>
      <span className="chat-model-name ellipsis"><span className="chat-model-provider">{providerLabel} · </span>{modelLabel}</span><span className="chat-model-effort">{triggerEffortLabel}</span><Icon name="chevronDown" size={12} />
    </button>
      {sendControl}
    </div>
    {overlay.activeOverlay === "cli" && <ChatConfigPopup name="cli" className="chat-cli-pop" label="切换运行时">
      <div className="chat-pop-head">运行时<button className="chat-iconbtn chat-pop-close" aria-label="关闭运行时选择" onClick={() => overlay.close(true)}><Icon name="x" size={14} /></button></div>
      <button type="button" className={`chat-menu-row ${platformRunner ? "sel" : ""}`} aria-pressed={platformRunner} disabled={props.locked} onClick={() => { overlay.close(true); props.onRuntimeChange({ runner: "platform" }); }}>
        <NestCraftLogo size={20} /><span className="chat-menu-main"><b>栖造 NestCraft</b><span>{platformOk ? "内置运行时" : "未配置可用模型"}</span></span>{platformRunner && <Icon name="check" size={14} />}
      </button>
      {props.cliCandidates.map(c => {
        const selected = !platformRunner && c.id === props.cliId;
        return <button type="button" className={`chat-menu-row ${selected ? "sel" : ""}`} aria-pressed={selected} key={c.id} disabled={props.locked} onClick={() => { overlay.close(true); props.onRuntimeChange({ runner: "cli", cliId: c.id }); }}><CliLogo id={c.id} size={20} /><span className="chat-menu-main"><b>{c.id}</b><span>{c.version ?? "版本未知"}</span></span>{selected && <Icon name="check" size={14} />}</button>;
      })}
      {!platformOk && <button type="button" className="chat-menu-row" onClick={() => { overlay.close(false); setSettingsOpen(true); }}><Icon name="settings" size={14} /><span className="chat-menu-main"><b>配置模型供应商</b><span>设置 → 模型管理</span></span></button>}
      <button type="button" className="chat-menu-row" onClick={() => { overlay.close(false); setSettingsOpen(true); }}><Icon name="settings" size={14} /><span className="chat-menu-main"><b>CLI 配置管理</b><span>设置 → SDK 管理</span></span></button>
    </ChatConfigPopup>}
    {overlay.activeOverlay === "perm" && <ChatConfigPopup name="perm" className="chat-perm-pop" label={platformRunner ? "助理权限" : "权限模式"}><div className="chat-pop-head">{platformRunner ? "助理权限" : "权限模式"}<button className="chat-iconbtn chat-pop-close" aria-label="关闭权限选择" onClick={() => overlay.close(true)}><Icon name="x" size={14} /></button></div>
      {platformRunner
        ? PLATFORM_PERMISSIONS.map(p => <button className={`chat-menu-row perm ${p.id === platformPermissionId ? "sel" : ""}`} key={p.id} disabled={props.locked} title={p.desc} onClick={() => { props.onPlatformPermissionChange?.(p.id); overlay.close(true); }}><ShieldIcon /><span className="chat-menu-main"><b>{p.name}</b><span>{p.desc}</span></span>{p.id === platformPermissionId && <Icon name="check" size={14} />}</button>)
        : permissions.map(p => <button className={`chat-menu-row perm ${p.id === currentPermission ? "sel" : ""}`} key={p.id} disabled={props.locked} title={p.desc} onClick={() => { void props.onChange({ permissionId: p.id }); overlay.close(true); }}><ShieldIcon /><span className="chat-menu-main"><b>{p.name}</b><span>{p.desc}</span></span>{p.id === currentPermission && <Icon name="check" size={14} />}</button>)}
      {platformRunner && !platformPermission && <div className="chat-menu-hint" role="status">请选择平台会话权限。</div>}
      {!platformRunner && permissionStale && <div className="chat-menu-hint" role="status">{currentPermission ? `当前档位「${permissionLabel(props.cliId, currentPermission)}」不属于该 CLI，请重新选择。` : "请选择当前 CLI 的会话权限。"}</div>}
      {!platformRunner && !permissions.length && <div className="chat-menu-hint">当前 CLI 没有已验证的权限档位。</div>}
      <div className="chat-menu-hint">{platformRunner ? "助理权限由平台工具白名单与运行策略决定；不套用 CLI 档位。" : "按当前 CLI 已验证的档位显示；不支持的档位不出现。"}</div>
    </ChatConfigPopup>}
    {overlay.activeOverlay === "model" && <ChatConfigPopup name="model" className="chat-model-pop" label="选择模型">
      <header className="chat-pop-head">
        <b>模型</b><span title={fullModelLabel}>{selectedModelName} · {triggerEffortLabel}</span>
        <button className="chat-pop-close" type="button" aria-label="关闭模型选择" onClick={() => overlay.close(true)}>×</button>
      </header>
      <input className="chat-model-search" type="search" value={query} onChange={e => setQuery(e.target.value)} placeholder="搜索模型…" aria-label="搜索模型" />
      <div ref={modelGridRef} className="chat-model-grid pane-container">
        <div className={`chat-model-provider-pane ${providerPane.paneProps.className}`} style={providerPane.style}
          data-pane-side="left" data-pane-scope={providerPane.scope} data-pane-name={providerPane.pane}>
          <div id={`${overlay.scopeId}-model-providers`} className="chat-model-providers" aria-label="模型供应商">
            {groups.map(g => <button type="button" className={`chat-provider-row ${g.id === currentProvider?.id ? "on" : ""}`} key={g.id}
              aria-pressed={g.id === currentProvider?.id} disabled={props.locked} onClick={() => setProvider(g.id)}>
              <span className="ellipsis">{g.name}</span><span>{g.models.length}</span>
            </button>)}
          </div>
          <ResizeHandle pane={providerPane} label="模型供应商列" controls={`${overlay.scopeId}-model-providers`} />
        </div>
        <div className="chat-model-list" aria-label="可用模型">
          {rows.map(m => {
            const selected = m.providerId === props.providerId && m.modelId === props.modelId;
            const unavailable = m === unavailableModel;
            const canThink = supportsThinking(m.efforts);
            const context = fmtCtx(m.contextWindow);
            return <button type="button" className={`chat-model-row ${selected ? "on" : ""}`} key={`${m.modelRowId}:${m.protocol}`}
              disabled={props.locked || unavailable} aria-pressed={selected} title={m.modelId}
              onClick={() => { void saveModelSelection({ providerId: m.providerId, modelId: m.modelId }, "模型保存失败，仍使用原模型；请重试。"); }}>
              <span className="mr-name ellipsis">{m.displayName || m.modelId}{unavailable && "（不可用）"}</span>
              <span className="mr-caps">
                <span className="m-cap ctx" role="img" title={`上下文 ${context}`} aria-label={`上下文 ${context}`}>{context}</span>
                <span className={`m-cap vision ${m.vision ? "on" : "off"}`} role="img" title={`视觉：${m.vision ? "支持" : "不支持"}`} aria-label={`视觉：${m.vision ? "支持" : "不支持"}`}><EyeIcon /></span>
                <span className={`m-cap think ${canThink ? "on" : "off"}`} role="img" title={`思考：${canThink ? "支持" : "未声明"}`} aria-label={`思考：${canThink ? "支持" : "未声明"}`}><ThinkingIcon /></span>
              </span>
            </button>;
          })}
          {!rows.length && <p className="chat-model-empty">{groups.length ? "没有匹配模型" : "无可用模型；请在设置中配置模型。"}</p>}
        </div>
      </div>
      <div className="chat-model-level" data-unavailable={modelStale || noLegalEffort}>
        <div className="chat-level-head"><b>思考等级</b><span>{effortLabel}</span></div>
        {(visibleEfforts.length > 0 || modelStale || noLegalEffort) && <>
          <input className="chat-effort-range" type="range" min={0} max={Math.max(1, visibleEfforts.length - 1)} step={1}
            value={noLegalEffort ? 0 : Math.max(0, visibleEfforts.indexOf(selectedEffort))} disabled={levelDisabled || visibleEfforts.length <= 1}
            aria-label="思考等级" aria-valuetext={effortLabel} onChange={e => { void changeEffort(effortKeys[Number(e.target.value)]); }} />
          <div className="chat-level-labels">{visibleEfforts.map(k => <button type="button" key={k} className={!noLegalEffort && k === selectedEffort ? "on" : ""}
            disabled={levelDisabled} aria-pressed={!noLegalEffort && k === selectedEffort}
            title={levelDisabled ? undefined : curModel?.efforts[k] === null ? "有效档位：不下发思考参数" : `下发 ${curModel?.efforts[k]}`}
            onClick={() => { void changeEffort(k); }}>{displayEffort(k)}</button>)}</div>
        </>}
      </div>
      {modelFeedback && <p className="chat-model-feedback" role="status">{modelFeedback}</p>}
    </ChatConfigPopup>}
  </>;
}
function NestCraftLogo({ size }: { size: number }) {
  return <img src="/brand/logo-sail.png" alt="" width={size} height={size} style={{ objectFit: "contain" }} />;
}
function EyeIcon() { return <span aria-hidden="true">◉</span>; }
function ThinkingIcon() { return <span aria-hidden="true">✦</span>; }
export function ShieldIcon() { return <Icon name="shield" size={13} />; }
