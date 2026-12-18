import { Icon } from "@/components/icons";
import { useEffect, useLayoutEffect, useRef, useState, useSyncExternalStore } from "react";
import type { ReactNode } from "react";
import * as api from "@/api";
import type { AttachmentMeta, ContextRef, FileNode, KnowledgeLibrary, McpServer, NoteNode, SessionMeta, SkillEntry, ToolEntry } from "@/api";
import type { OfficeFileRef } from "./MessageList";
import { ChatConfigPopup, useChatOverlay } from "./overlay";

import { AttachmentImages, imageTypes, maxImages, readImage } from "./AttachmentImages";
import { ComposerHat } from "./ComposerHat";
import { getComposerDraft as getDraft, setComposerDraft as setDraft, subscribeComposerDraft as subscribe } from "./sendDraftState";
export { migrateComposerDraft, clearComposerDraft, restoreComposerDraft } from "./sendDraftState";
import "./composer-reference.css";

function detectTrigger(value: string, caret: number) {
  const before = value.slice(0, caret);
  const at = /(?:^|\s)@(?:"([^"\n]*)|([^\s@"]*))$/u.exec(before);
  if (at) return { kind: "@" as const, query: at[1] ?? at[2], from: at.index + at[0].indexOf("@") };
  const slash = /(?:^|[\s(\[{:：，、])\/([^\s/@]*)$/u.exec(before);
  if (!slash || /(?:\S:\/\/|https?:)\S*$/iu.test(before)) return null;
  return { kind: "/" as const, query: slash[1], from: slash.index + slash[0].indexOf("/") };
}

function visibleReferenceRows(root: ParentNode | null | undefined) {
  return Array.from(root?.querySelectorAll<HTMLButtonElement>("button.chat-ref-row:not(:disabled)") ?? []).filter(row => row.getClientRects().length && !row.closest("details:not([open])"));
}

export interface ComposerCapabilityStatus {
  /** 已知的会话工作目录状态；不把它当作子智能体能力注入快照。 */
  worktreeLabel?: string | null;
}

interface CapabilityView {
  state: "idle" | "loading" | "ready" | "partial";
  skills: { enabled: number; total: number; items: Pick<SkillEntry, "name" | "enabled">[] } | null;
  mcps: { enabled: number; httpAuthenticated: number; httpPending: number; items: Pick<McpServer, "name" | "enabled" | "transport" | "authStatus" | "authMode">[] } | null;
  tools: { enabled: number; total: number; items: Pick<ToolEntry, "name" | "enabled">[] } | null;
  search: { engines: string[]; projectRoot: boolean | null; extraDirs: number | null; extraDirPaths: string[]; tavilyConfigured: boolean; webFetch: boolean | null } | null;
}

const emptyCapabilityView = (): CapabilityView => ({ state: "idle", skills: null, mcps: null, tools: null, search: null });

export function Composer(props: {
  scopeKey: string;
  rootUri?: string;
  projectId?: string;
  office?: boolean;
  officeFiles?: OfficeFileRef[];
  sessions: SessionMeta[];
  serverId?: string;
  sessionId?: string | null;
  onSessionSearch?: (q: string) => Promise<SessionMeta[]>;
  value: string;
  streaming: boolean;
  disabled?: boolean;
  suspended?: boolean;
  /** 编辑消息模式：只影响占位提示，提交仍走 onSend（由 ChatPanel 负责按编辑后文本重发）。 */
  editingMessage?: boolean;
  controls?: ReactNode;
  renderControls?: (controls: { add: ReactNode; send: ReactNode }) => ReactNode;
  onChange: (v: string) => void;
  onSend: (text: string, refs: ContextRef[], atts: AttachmentMeta[]) => Promise<boolean>;
  onStop: () => void | Promise<void>;
  runner?: "cli" | "platform";
  hat?: Parameters<typeof ComposerHat>[0];
  cliId?: string | null;
  onCreateGoal?: (text: string) => void;
  onOpenGoal?: () => void;
  /** CR-104：打开当前会话的「搜索授权」弹窗（默认项目根 + 本会话额外目录）。 */
  onOpenSearchGrant?: () => void;
  /** CR-166：打开设置 → 能力管理；不在浮层内修改能力。 */
  onOpenCapabilitySettings?: () => void;
  /** CR-166：可确认的工作区事实；能力注入/连接状态只认后端快照。 */
  capabilityStatus?: ComposerCapabilityStatus;
  /** CR-171：按当前所选模型的真实视觉模态动态放开图片粘贴/拖拽/上传；未传时保持旧默认。 */
  visionEnabled?: boolean;
}) {
  const overlay = useChatOverlay();
  const draft = useSyncExternalStore(subscribe, () => getDraft(props.scopeKey));
  const [busy, setBusy] = useState(false);
  const [imageError, setImageError] = useState("");
  const [capabilityView, setCapabilityView] = useState<CapabilityView>(emptyCapabilityView);
  const [query, setQuery] = useState("");
  const textarea = useRef<HTMLTextAreaElement>(null);
  const composing = useRef(false);
  const fileInput = useRef<HTMLInputElement>(null);
  const range = useRef<{ from: number; to: number } | null>(null);
  const scope = useRef(props.scopeKey);
  const value = useRef(props.value);
  const sending = useRef(false);
  scope.current = props.scopeKey;
  value.current = props.value;
  const imageEnabled = props.visionEnabled !== undefined
    ? props.visionEnabled
    : (props.runner !== "platform" && props.cliId === "codex");
  const hasImages = draft.atts.some(a => Boolean(a.imageBase64));
  const canSend = Boolean(props.value.trim()) || hasImages;
  const stop = props.streaming && !canSend;
  const blockedImage = props.visionEnabled === false
    ? "当前所选模型或执行器未开启视觉输入，请切换支持视觉的模型或移除图片"
    : "当前通道暂不支持图片，请切换到支持视觉的模型/执行器或移除图片";
  useEffect(() => {
    composing.current = false;
    range.current = null;
    overlay.close(false);
    setQuery("");
    setImageError("");
    setCapabilityView(emptyCapabilityView());
  }, [props.scopeKey]);
  useLayoutEffect(() => {
    const ta = textarea.current;
    if (!ta || props.suspended) return;
    const scrollTop = ta.scrollTop;
    ta.style.height = "auto";
    ta.style.height = `${Math.max(44, Math.min(140, ta.scrollHeight))}px`;
    ta.scrollTop = scrollTop;
  }, [props.value, props.suspended]);
  // 打开系统文件选择器，把所选文件的完整绝对路径插入到光标处（只插路径，不上传/复制文件内容）。
  const insertLocalFiles = async () => {
    const ta = textarea.current;
    const from = range.current?.from ?? ta?.selectionStart ?? value.current.length;
    const to = range.current?.to ?? ta?.selectionEnd ?? value.current.length;
    overlay.close(false);
    range.current = null;
    let paths: string[];
    try { paths = await api.pickLocalFiles(); }
    catch (error) { setImageError(error instanceof Error ? error.message : "打开文件选择器失败"); return; }
    if (!paths.length) return;
    const token = paths.length === 1 ? `${paths[0]} ` : paths.join("\n") + "\n";
    props.onChange(value.current.slice(0, from) + token + value.current.slice(to));
    const key = props.scopeKey;
    requestAnimationFrame(() => {
      if (scope.current !== key) return;
      textarea.current?.focus({ preventScroll: true });
      const pos = from + token.length;
      textarea.current?.setSelectionRange(pos, pos);
    });
  };
  const doSend = async () => {
    const text = props.value.trim();
    if (!canSend || props.disabled || sending.current || composing.current) return;
    const goal = /^\/goal(?:\s+([\s\S]*))?$/.exec(text);
    if (goal) {
      const target = goal[1]?.trim();
      if (target && props.onCreateGoal) props.onCreateGoal(target);
      else if (!target && props.onOpenGoal) props.onOpenGoal();
      else return;
      overlay.close(false);
      props.onChange("");
      return;
    }
    if (hasImages && !imageEnabled) return;
    sending.current = true;
    setBusy(true);
    try {
      await props.onSend(text, draft.refs, draft.atts);
    } finally { sending.current = false; setBusy(false); }
  };
  const updateTrigger = (ta: HTMLTextAreaElement) => {
    if (composing.current) return;
    const caret = ta.selectionStart;
    const found = ta.selectionEnd === caret ? detectTrigger(ta.value, caret) : null;
    range.current = found ? { from: found.from, to: caret } : null;
    if (found) { setQuery(found.query); if (overlay.activeOverlay !== found.kind) overlay.open(found.kind, ta); }
    else if (overlay.activeOverlay === "@" || overlay.activeOverlay === "/") overlay.close(false);
  };
  const insertToken = (token: string) => {
    const caret = textarea.current?.selectionStart ?? value.current.length;
    const { from, to } = range.current ?? { from: caret, to: caret };
    overlay.close(false);
    range.current = null;
    props.onChange(value.current.slice(0, from) + token + value.current.slice(to));
    const key = props.scopeKey;
    requestAnimationFrame(() => {
      if (scope.current !== key) return;
      textarea.current?.focus({ preventScroll: true });
      textarea.current?.setSelectionRange(from + token.length, from + token.length);
    });
  };
  const pick = (ref: ContextRef, token = "") => {
    const current = getDraft(props.scopeKey);
    if (!current.refs.some(r => r.kind === ref.kind && r.objectId === ref.objectId && r.libraryId === ref.libraryId)) {
      setDraft(props.scopeKey, { ...current, refs: [...current.refs, ref] });
    }
    insertToken(token);
  };
  const addImages = async (files: File[]) => {
    if (!files.length || !imageEnabled || props.disabled) return;
    const key = props.scopeKey;
    const tooMany = "每条消息最多添加 8 张图片";
    setImageError("");
    try {
      if (getDraft(key).atts.length + files.length > maxImages) throw new Error(tooMany);
      const added = await Promise.all(files.map(readImage));
      const current = getDraft(key);
      if (current.atts.length + added.length > maxImages) throw new Error(tooMany);
      setDraft(key, { ...current, atts: [...current.atts, ...added] });
    } catch (error) {
      if (scope.current === key) setImageError(error instanceof Error ? error.message : "图片读取失败");
    }
  };
  const openMenu = (kind: "@" | "/") => {
    range.current = null;
    setQuery("");
    overlay.open(kind, textarea.current);
  };
  const isPicker = overlay.activeOverlay === "@" || overlay.activeOverlay === "/";
  const capabilitiesOpen = overlay.activeOverlay === "capabilities";
  const capabilityReadScope = useRef(props.scopeKey);
  useEffect(() => {
    const scopeChanged = capabilityReadScope.current !== props.scopeKey;
    capabilityReadScope.current = props.scopeKey;
    if (!capabilitiesOpen && capabilityView.state !== "idle" && capabilityView.state !== "loading" && !scopeChanged) return;
    let alive = true;
    if (capabilitiesOpen) setCapabilityView(prev => ({ ...prev, state: "loading" }));
    const read = <T,>(result: PromiseSettledResult<T>): T | null => result.status === "fulfilled" ? result.value : null;
    void Promise.allSettled([
      api.skillList(),
      api.mcpList(),
      api.toolList(),
      api.searchConfigGet(),
      props.sessionId ? api.searchSessionScopeGet(props.sessionId) : Promise.resolve(null),
    ]).then(results => {
      if (!alive) return;
      const skills = read(results[0]) as api.SkillEntry[] | null;
      const mcps = read(results[1]) as api.McpServer[] | null;
      const tools = read(results[2]) as api.ToolEntry[] | null;
      const searchConfig = read(results[3]) as api.SearchConfig | null;
      const searchScope = read(results[4]) as api.SearchSessionScope | null;
      const failures = results.filter(result => result.status === "rejected").length;
      setCapabilityView({
        state: failures > 0 ? "partial" : "ready",
        skills: skills ? { enabled: skills.filter(row => row.enabled).length, total: skills.length, items: skills.map(({ name, enabled }) => ({ name, enabled })) } : null,
        mcps: mcps ? {
          enabled: mcps.filter(row => row.enabled && !(row.transport === "http" && row.authMode !== "none" && row.authStatus !== "authenticated")).length,
          httpAuthenticated: mcps.filter(row => row.enabled && row.transport === "http" && row.authStatus === "authenticated").length,
          httpPending: mcps.filter(row => row.enabled && row.transport === "http" && row.authMode !== "none" && row.authStatus !== "authenticated").length,
          items: mcps.map(({ name, enabled, transport, authStatus, authMode }) => ({ name, enabled, transport, authStatus, authMode })),
        } : null,
        tools: tools ? { enabled: tools.filter(row => row.enabled).length, total: tools.length, items: tools.map(({ name, enabled }) => ({ name, enabled })) } : null,
        search: searchConfig || searchScope ? {
          engines: searchConfig?.engines ?? [],
          projectRoot: searchScope ? Boolean(searchScope.projectRoot) : null,
          extraDirs: searchScope ? searchScope.extraDirs.length : null,
          extraDirPaths: searchScope?.extraDirs ?? [],
          tavilyConfigured: Boolean(searchConfig?.hasTavilyKey),
          webFetch: searchConfig ? searchConfig.webFetch : null,
        } : null,
      });
    });
    return () => { alive = false; };
  }, [capabilitiesOpen, props.sessionId, props.scopeKey]);
  const workspaceComposer = props.hat?.worktree != null && props.hat.worktree.state !== "unsupported";
  const options = () => visibleReferenceRows(overlay.scopeRef.current?.querySelector(`[data-chat-overlay="${overlay.activeOverlay}"]`));
  const addControl = <button type="button" className="chat-ctl-chip icon-only" data-chat-overlay-trigger="+" title="添加" aria-label="添加" aria-expanded={overlay.activeOverlay === "+"} onClick={e => { overlay.toggle("+", e.currentTarget); }}><Icon name="plus" /></button>;
  const sendControl = <button type="button" className="chat-send" aria-label={stop ? "停止" : "发送"} title={stop ? "停止" : props.streaming ? "按设定立即发送或排队" : "发送"} disabled={busy || props.disabled || !canSend && !stop || hasImages && !imageEnabled} onClick={() => { if (stop) void props.onStop(); else void doSend(); }}><Icon name={stop ? "stop" : "arrowUp"} /></button>;
  const capabilityLabel = capabilityView.state === "loading"
    ? "能力 · 读取中…"
    : capabilityView.state === "idle"
      ? "能力 · 未上报"
      : capabilityView.skills || capabilityView.mcps || capabilityView.tools
        ? `能力 · ${capabilityView.skills ? `${capabilityView.skills.enabled} Skill` : "Skill未上报"}${capabilityView.mcps ? ` · ${capabilityView.mcps.enabled} MCP` : ""}${capabilityView.search ? " · 搜索" : ""}`
        : "能力 · 未上报";
  const capabilitySource = capabilityView.state === "partial" ? "能力管理配置（部分读取失败，未知项未补值）" : "能力管理配置（非本轮注入快照）；子智能体连接以本轮遥测为准";
  const capabilityControl = <button type="button" ref={button => overlay.registerTrigger("capabilities", button)} className={`chat-capability-pill${capabilitiesOpen ? " active" : ""}`} data-testid="chat-capability-trigger" data-chat-overlay-trigger="capabilities" aria-haspopup="dialog" aria-expanded={capabilitiesOpen} aria-label="当前能力状态" title="查看本会话能力管理配置（非本轮注入确认）" onClick={event => overlay.toggle("capabilities", event.currentTarget)}><Icon name="layers" size={13} /><span>{capabilityLabel}</span></button>;
  return <>
    {overlay.activeOverlay === "+" && <div className="chat-refpop chat-addpop" data-chat-overlay="+" role="dialog" aria-label="添加与指令">
      <div className="chat-refpop-body">
        <div className="chat-menu-section-head">添加</div>
        <MenuRow icon={<Icon name="file" size={15} />} label="文件" keyword="file" desc="插入本地文件完整路径" onClick={() => void insertLocalFiles()} />
        <MenuRow icon={<Icon name="image" size={15} />} label="图片" keyword="image" desc={imageEnabled ? "添加图片附件" : "当前通道不支持图片"} disabled={!imageEnabled || props.disabled} onClick={() => { overlay.close(true); fileInput.current?.click(); }} />
        {(props.onCreateGoal || props.onOpenGoal) && <MenuRow icon={<Icon name="target" size={15} />} label="目标" keyword="goal" desc="/目标 命令，设置或查看长期任务目标" onClick={() => insertToken("/goal ")} />}
        <div className="chat-menu-section-head">指令</div>
        <MenuRow icon={<Icon name="shield" size={15} />} label="权限" keyword="permission" desc="切换权限预设" disabled={overlay.getTrigger("perm")?.disabled} onClick={() => overlay.open("perm")} />
        <MenuRow icon={<Icon name="search" size={15} />} label="搜索授权" keyword="search" desc="为当前会话添加项目外的搜索目录" onClick={() => { overlay.close(true); props.onOpenSearchGrant?.(); }} />
        <MenuRow icon={<Icon name="cpu" size={15} />} label="模型" keyword="model" desc="选择本会话使用的模型" disabled={overlay.getTrigger("model")?.disabled} onClick={() => overlay.open("model")} />
        <MenuRow icon={<Icon name="command" size={15} />} label="能力与指令" keyword="commands" desc="进入 / 指令与技能列表" onClick={() => openMenu("/")} />
        <Unavailable name="下载日志" reason="ZIP 导出未接入" />
      </div>
    </div>}
    {(overlay.activeOverlay === "@" || overlay.activeOverlay === "/") && <ReferencePopover key={overlay.activeOverlay} trigger={overlay.activeOverlay} query={query} rootUri={props.rootUri} projectId={props.projectId} serverId={props.serverId} office={props.office} officeFiles={props.officeFiles} sessions={props.sessions} onSessionSearch={props.onSessionSearch} onPick={pick} onGoal={props.onCreateGoal || props.onOpenGoal ? () => insertToken("/goal ") : undefined} focusSearch={range.current === null} />}
    <div className={`chat-composer${workspaceComposer ? " chat-composer-workspace" : ""}`} onDragOver={e => { if (imageEnabled && e.dataTransfer.types.includes("Files")) e.preventDefault(); }} onDrop={e => { if (!imageEnabled || !e.dataTransfer.files.length) return; e.preventDefault(); void addImages(Array.from(e.dataTransfer.files)); }}>
      {props.hat ? <ComposerHat {...props.hat} capabilityControl={capabilityControl} /> : <div className="chat-workspace" role="group" aria-label="工作区与当前能力">{capabilityControl}</div>}
      {draft.refs.length > 0 && <div className="chat-chips">
        {draft.refs.map(r => <span className="chat-chip" key={`${r.kind}-${r.objectId}-${r.libraryId ?? ""}`}><span className="ellipsis">{r.display}</span><button type="button" className="chat-chip-x" aria-label={`移除引用 ${r.display}`} onClick={() => setDraft(props.scopeKey, { ...draft, refs: draft.refs.filter(x => x !== r) })}><Icon name="x" size={12} /></button></span>)}
      </div>}
      <AttachmentImages key={props.scopeKey} attachments={draft.atts} onRemove={i => { setDraft(props.scopeKey, { ...draft, atts: draft.atts.filter((_, j) => j !== i) }); setImageError(""); }} />
      {(imageError || hasImages && !imageEnabled) && <div className="chat-composer-error small" role="alert">{imageError || blockedImage}</div>}
      {capabilitiesOpen && <ChatConfigPopup name="capabilities" className="chat-cap-pop" label="当前能力">
          <div className="chat-cap-pop-head"><div><b>本会话能力配置</b><span className="chat-cap-source">{capabilitySource}</span></div><button type="button" className="chat-cap-pop-close" aria-label="关闭当前能力" onClick={() => overlay.close(true)}><Icon name="x" size={13} /></button></div>
          <div className="chat-cap-list" data-testid="chat-capability-popover">
            <section className="chat-cap-section"><div className="chat-cap-section-title">Skill 技能<span>{capabilityView.skills ? `启用 ${capabilityView.skills.enabled} · 停用 ${capabilityView.skills.total - capabilityView.skills.enabled}（不传递）` : "未上报"}</span></div><div className="chat-cap-items">{capabilityView.skills?.items.filter(item => item.enabled).map(item => <span key={item.name} className="chat-cap-badge"><i aria-hidden />/{item.name}</span>)}{capabilityView.skills?.enabled === 0 && <span className="chat-cap-badge muted">未启用 Skill</span>}</div></section>
            <section className="chat-cap-section"><div className="chat-cap-section-title">MCP 服务<span>{capabilityView.mcps ? `已启用 ${capabilityView.mcps.enabled}${capabilityView.mcps.httpPending ? ` · 待授权 ${capabilityView.mcps.httpPending}` : ""}` : "未上报"}</span></div><div className="chat-cap-items">{capabilityView.mcps?.items.filter(item => item.enabled).map(item => { const pending = item.transport === "http" && item.authMode !== "none" && item.authStatus !== "authenticated"; return <span key={item.name} className={`chat-cap-badge${pending ? " warn" : " muted"}`}><i aria-hidden />{item.name} ({pending ? "待授权·默认不注入" : item.transport === "http" && item.authStatus === "authenticated" ? "已认证配置" : "已启用配置"})</span>; })}{capabilityView.mcps?.items.filter(item => item.enabled).length === 0 && <span className="chat-cap-badge muted">未配置启用 MCP</span>}<span className="chat-cap-badge muted">能力管理配置，非本轮注入快照；实际派发能力请核对能力快照</span></div></section>
            <section className="chat-cap-section"><div className="chat-cap-section-title">内置工具 Tools<span>{capabilityView.tools ? `已启用 ${capabilityView.tools.enabled}/${capabilityView.tools.total}` : "未上报"}</span></div><div className="chat-cap-items"><span className="chat-cap-badge muted">只读子智能体（plan）的目录与调用均裁剪写工具</span></div></section>
            <section className="chat-cap-section"><div className="chat-cap-section-title">搜索范围 Search<span>{capabilityView.search?.extraDirs != null ? `${props.capabilityStatus?.worktreeLabel?.includes("工作树") ? "Worktree" : "项目根"} + ${capabilityView.search.extraDirs} 额外目录` : "范围未上报"}</span></div><div className="chat-cap-items"><span className="chat-cap-badge"><i aria-hidden />{props.capabilityStatus?.worktreeLabel?.includes("工作树") ? "Worktree 根（自动继承）" : props.capabilityStatus?.worktreeLabel || (capabilityView.search?.projectRoot ? "项目目录（自动继承）" : "工作目录未上报")}</span>{capabilityView.search?.extraDirPaths.map(dir => <span className="chat-cap-badge" key={dir}><i aria-hidden />{dir}</span>)}{capabilityView.search?.engines.length ? (capabilityView.search.engines.length <= 4 ? <span className="chat-cap-badge muted">联网搜索已启用：{capabilityView.search.engines.join(" / ")}（网络未测）</span> : capabilityView.search.engines.map(engine => <span className="chat-cap-badge muted" key={engine}>{engine}（按设置启用）</span>)) : null}{capabilityView.search?.webFetch ? <span className="chat-cap-badge muted">网页读取按设置启用（网络未测）</span> : null}</div><div className="chat-cap-note">当前配置不等于注入确认；本浮层不展示凭据或环境变量。</div></section>
          </div>
          <div className="chat-cap-actions">
            <button type="button" onClick={() => { overlay.close(false); props.onOpenSearchGrant?.(); }} disabled={!props.onOpenSearchGrant}>本会话搜索授权…</button>
            <button type="button" className="primary" onClick={() => { overlay.close(false); props.onOpenCapabilitySettings?.(); }} disabled={!props.onOpenCapabilitySettings}>管理能力 →</button>
          </div>
        </ChatConfigPopup>}
      <textarea ref={textarea} className="chat-ta" data-chat-overlay-trigger="input" rows={2}
        placeholder={props.editingMessage ? "正在编辑消息：修改后按 Enter 作为新回合发送" : props.office ? "描述办公意图，/ 调用指令，@ 项目资料或对话" : "输入消息；@ 引用文件或知识库，/ 调用技能，支持派发子智能体…"}
        value={props.value}
        onChange={e => { props.onChange(e.currentTarget.value); if (!composing.current && !(e.nativeEvent as InputEvent).isComposing) updateTrigger(e.currentTarget); }}
        onCompositionStart={() => { composing.current = true; }}
        onCompositionEnd={e => { composing.current = false; updateTrigger(e.currentTarget); }}
        onClick={e => updateTrigger(e.currentTarget)}
        onKeyUp={e => { if (!e.nativeEvent.isComposing && e.nativeEvent.keyCode !== 229 && ["ArrowLeft", "ArrowRight", "Home", "End"].includes(e.key)) updateTrigger(e.currentTarget); }}
        onPaste={e => {
          const files = Array.from(e.clipboardData.files).filter(file => file.type.startsWith("image/"));
          if (files.length && !e.clipboardData.getData("text/plain")) { e.preventDefault(); if (imageEnabled) void addImages(files); else setImageError(blockedImage); }
        }}
        onKeyDown={e => {
          if (composing.current || e.nativeEvent.isComposing || e.nativeEvent.keyCode === 229) { e.stopPropagation(); return; }
          if (isPicker && (e.key === "ArrowDown" || e.key === "ArrowUp")) {
            const rows = options();
            const row = e.key === "ArrowDown" ? rows[0] : rows[rows.length - 1];
            if (row) { e.preventDefault(); row.focus(); return; }
          }
          if (e.key === "Enter" && !e.shiftKey) {
            e.preventDefault();
            const row = isPicker && options()[0];
            if (row) row.click();
            else void doSend();
          }
        }} />
      <div className="chat-tools">
        {props.renderControls ? props.renderControls({ add: addControl, send: sendControl }) : <>{addControl}{props.controls}{sendControl}</>}
      </div>
    </div>
    <input type="file" accept={imageTypes.join(",")} multiple ref={fileInput} className="hidden-file-input" onChange={e => { const files = Array.from(e.currentTarget.files ?? []); e.currentTarget.value = ""; void addImages(files); }} />
  </>;
}

function Unavailable({ name, reason }: { name: string; reason: string }) { return <div className="chat-unavailable-row"><button className="chat-menu-row" disabled title={`不可用：${reason}`}>{name}<span className="chat-cap">不可用</span></button><span>{reason}</span></div>; }

/** DSH 式菜单行：左图标 + 名称 + 英文关键词 + 右侧说明；键盘/鼠标聚焦即高亮。 */
function MenuRow({ icon, label, keyword, desc, disabled, onClick }: { icon: ReactNode; label: string; keyword?: string; desc?: string; disabled?: boolean; onClick?: () => void }) {
  return <button type="button" className="chat-menu-row chat-menu-row-rich" disabled={disabled} onClick={onClick}>
    <span className="chat-menu-row-ico" aria-hidden>{icon}</span>
    <span className="chat-menu-row-label">{label}{keyword && <span className="chat-menu-row-kw">{keyword}</span>}</span>
    {desc && <span className="chat-menu-row-desc">{desc}</span>}
  </button>;
}

function ReferencePopover(props: {
  trigger: "@" | "/";
  query: string;
  rootUri?: string;
  projectId?: string;
  office?: boolean;
  officeFiles?: OfficeFileRef[];
  sessions: SessionMeta[];
  serverId?: string;
  onSessionSearch?: (q: string) => Promise<SessionMeta[]>;
  onPick: (ref: ContextRef, token?: string) => void;
  onGoal?: () => void;
  focusSearch: boolean;
}) {
  const [q, setQ] = useState(props.query);
  const searchComposing = useRef(false);
  const [dirEntries, setDirEntries] = useState<FileNode[]>([]);
  const [dirRel, setDirRel] = useState("");
  const [dirBusy, setDirBusy] = useState(false);
  const [skills, setSkills] = useState<SkillEntry[]>([]);
  const [mcps, setMcps] = useState<McpServer[]>([]);
  const [tools, setTools] = useState<ToolEntry[]>([]);
  const [libs, setLibs] = useState<KnowledgeLibrary[]>([]);
  const [notes, setNotes] = useState<{ lib: KnowledgeLibrary; note: NoteNode }[]>([]);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState("");
  useEffect(() => setQ(props.query), [props.query]);
  useEffect(() => {
    let alive = true;
    setLoading(true); setError("");
    const flatten = (nodes: NoteNode[]): NoteNode[] => nodes.flatMap(n => n.isDir ? flatten(n.children ?? []) : [n]);
    const load = async () => {
      try {
        if (props.trigger === "/") {
          const [ss, mm, tt] = await Promise.all([api.skillList(), api.mcpList(), api.toolList()]);
          if (alive) { setSkills(ss.filter(s => s.enabled)); setMcps(mm.filter(m => m.enabled)); setTools(tt.filter(t => t.enabled)); }
        } else {
          const libPromise = props.projectId ? Promise.all([api.kbList(), api.kbGrants(props.projectId)]).then(([ll, gg]) => {
            const allowed = new Set(gg.filter(g => g.readAllowed).map(g => g.libraryId));
            return ll.filter(l => l.enabled && allowed.has(l.id));
          }) : Promise.resolve([] as KnowledgeLibrary[]); // 无 project 身份默认拒绝
          const ll = await libPromise;
          const nn = (await Promise.all(ll.map(async lib => ({ lib, tree: await api.kbTree(lib.id) })))).flatMap(({ lib, tree }) => flatten(tree).map(note => ({ lib, note })));
          if (alive) { setLibs(ll); setNotes(nn); }
        }
      } catch (e) { if (alive) setError(String(e)); }
      finally { if (alive) setLoading(false); }
    };
    void load(); return () => { alive = false; };
  }, [props.trigger, props.projectId, props.rootUri, props.office]);
  // @ 项目文件：单层 fsListDir 逐层进入，避免一次平铺整棵树造成目录喧宾夺主。
  useEffect(() => {
    if (props.trigger !== "@" || props.office || !props.rootUri) { setDirEntries([]); return; }
    let alive = true; setDirBusy(true);
    api.fsListDir(props.rootUri, dirRel)
      .then(rows => { if (alive) setDirEntries(rows); })
      .catch(() => { if (alive) setDirEntries([]); })
      .finally(() => { if (alive) setDirBusy(false); });
    return () => { alive = false; };
  }, [props.trigger, props.office, props.rootUri, dirRel]);
  const match = (text: string) => text.toLowerCase().includes(q.toLowerCase());
  // CR-063：会话候选按关键词向后端查询，未加载的老会话也能被引用；查询失败退回本地列表。
  const [sessionHits, setSessionHits] = useState<SessionMeta[] | null>(null);
  const [sessionBusy, setSessionBusy] = useState(false);
  const searchRef = useRef(props.onSessionSearch);
  searchRef.current = props.onSessionSearch;
  useEffect(() => {
    const search = searchRef.current;
    if (props.trigger !== "@" || !search) return;
    let alive = true;
    const timer = window.setTimeout(() => {
      setSessionBusy(true);
      search(q.trim())
        .then(rows => { if (alive) setSessionHits(rows); })
        .catch(() => { if (alive) setSessionHits(null); })
        .finally(() => { if (alive) setSessionBusy(false); });
    }, 250);
    return () => { alive = false; window.clearTimeout(timer); };
  }, [q, props.trigger]);
  const mcpRows = mcps.flatMap(m => {
    if (match(m.name)) return [m];
    const matchingTools = m.tools.filter(t => match(t.name));
    return matchingTools.length ? [{ ...m, tools: matchingTools }] : [];
  });
  const officeRows = (props.officeFiles ?? []).filter(f => match(`${f.path} ${f.name}`));
  const fileEntries = dirEntries.filter(f => match(f.name));
  const localSessionRows = props.sessions.filter(s => props.projectId ? s.projectId === props.projectId : !s.projectId && !s.serverId).filter(s => match(s.title));
  const sessionRows = props.onSessionSearch && sessionHits !== null ? sessionHits : localSessionRows;
  return <div className="chat-refpop" data-chat-overlay={props.trigger} role="dialog" aria-busy={loading} aria-label={props.trigger === "@" ? "引用浮层" : "能力与指令"}>
    <div className="chat-refpop-head"><span>{props.trigger}</span><input autoFocus={props.focusSearch} aria-label="筛选引用或能力" value={q} placeholder={props.trigger === "@" ? "筛选项目文件、对话、已授权知识" : "筛选 Skill / MCP / Tool"} onChange={e => setQ(e.target.value)} onCompositionStart={() => { searchComposing.current = true; }} onCompositionEnd={e => { searchComposing.current = false; setQ(e.currentTarget.value); }} onKeyDown={e => { if (searchComposing.current || e.nativeEvent.isComposing || e.nativeEvent.keyCode === 229) { e.stopPropagation(); return; } if (e.key === "ArrowDown") { const first = visibleReferenceRows(e.currentTarget.closest(".chat-refpop"))[0]; if (first) { e.preventDefault(); first.focus(); } } }} /></div>
    <div className="chat-refpop-body" onKeyDown={e => { if (searchComposing.current || e.nativeEvent.isComposing || e.nativeEvent.keyCode === 229) { e.stopPropagation(); return; } if (e.key !== "ArrowDown" && e.key !== "ArrowUp") return; const target = e.target as HTMLElement; const current = target.closest<HTMLButtonElement>("button.chat-ref-row"); if (!current) return; const buttons = visibleReferenceRows(e.currentTarget); const index = buttons.indexOf(current); if (index < 0) return; const next = buttons[(index + (e.key === "ArrowDown" ? 1 : -1) + buttons.length) % buttons.length]; if (next) { e.preventDefault(); next.focus(); } }}>{loading && <div className="chat-menu-hint">加载中…</div>}{error && <div className="chat-menu-hint" role="alert">加载失败：{error}</div>}
      {props.trigger === "@" ? <>
        <div className="chat-ref-group-title">项目文件{!props.office && dirRel ? ` · ${dirRel}` : ""}</div>
        {props.office ? officeRows.map(f => <button className="chat-ref-row" key={f.id} onClick={() => props.onPick({ kind: "file", objectId: `office:${f.id}`, display: f.path })}><span className="name">{f.name}</span><span className="sub">{f.path}</span></button>) : <>
          {dirRel && <button className="chat-ref-row dir" onClick={() => setDirRel(dirRel.split("/").slice(0, -1).join("/"))}><span className="name">‹ 返回上级</span></button>}
          {fileEntries.map(f => f.isDir
            ? <button className="chat-ref-row" key={f.path} onClick={() => setDirRel(dirRel ? `${dirRel}/${f.name}` : f.name)}><span className="name">{f.name}/</span><span className="sub">进入目录</span></button>
            : <button className="chat-ref-row" key={f.path} onClick={() => props.onPick({ kind: "file", objectId: f.path, display: f.path })}><span className="name">{f.name}</span><span className="sub">{f.path}</span></button>)}
        </>}
        {!loading && !dirBusy && !(props.office ? officeRows : fileEntries).length && <div className="chat-menu-hint">暂无匹配{dirRel ? "文件" : "项目文件"}</div>}
        <div className="chat-ref-group-title">当前项目会话</div>{sessionRows.map(s => <button className="chat-ref-row" key={s.id} onClick={() => props.onPick({ kind: "session", objectId: s.id, display: s.title })}><span className="name">{s.title}</span><span className="sub">引用仅本项目会话正文</span></button>)}
        {props.trigger === "@" && sessionBusy && <div className="chat-menu-hint">搜索会话中…</div>}
        {!sessionRows.length && !sessionBusy && <div className="chat-menu-hint">暂无匹配会话</div>}
        <div className="chat-ref-group-title">已授权知识</div>{notes.filter(n => match(`${n.note.title} ${n.lib.name} ${n.note.relativeUri}`)).map(({ lib, note }) => <button className="chat-ref-row" key={`${lib.id}:${note.noteId}`} onClick={() => props.onPick({ kind: "knowledge", objectId: note.noteId, display: note.title, libraryId: lib.id })}><span className="name">{note.title}</span><span className="sub">{lib.name} · {note.relativeUri}</span></button>)}
        {!loading && !libs.length && <div className="chat-menu-hint">{props.projectId ? "当前项目无已授权知识库" : "未绑定项目身份，知识访问不可用"}</div>}
      </> : <>
        {props.onGoal && match("goal 会话目标") && <button type="button" className="chat-ref-row" onClick={props.onGoal}>/goal</button>}
        <div className="chat-ref-group-title">Skill</div>{skills.filter(s => match(`${s.name} ${s.description ?? ""}`)).map(s => <button className="chat-ref-row" key={s.id} onClick={() => props.onPick({ kind: "skill", objectId: s.name, display: `/${s.name}` }, `/${s.name} `)}><span className="name">{s.name}</span><span className="sub">已启用 · 随消息选择，不代表已执行</span></button>)}
        {!loading && !skills.length && <div className="chat-menu-hint">暂无启用 Skill</div>}
        <div className="chat-ref-group-title">MCP</div>{mcpRows.map(m => <div className="chat-ref-group" key={m.id}><details><summary>{m.name} · {m.tools.length} 个已发现工具</summary>{m.tools.map(t => <button className="chat-ref-row" key={t.name} onClick={() => props.onPick({ kind: "command", objectId: `mcp__${m.name}__${t.name}`, display: `/${m.name}/${t.name}` }, `请使用已启用的 MCP 工具 mcp__${m.name}__${t.name} `)}><span className="name">{t.name}</span><span className="sub">按消息请求，执行结果以真实事件为准</span></button>)}{!m.tools.length && <div className="chat-menu-hint">不可用：未发现工具；此处不启动服务器或伪调用。</div>}</details></div>)}
        {!loading && !mcps.length && <div className="chat-menu-hint">暂无启用 MCP</div>}
        <div className="chat-ref-group-title">Tool</div>{tools.filter(t => match(`${t.name} ${t.description ?? ""}`)).map(t => <button className="chat-ref-row" key={t.id} onClick={() => props.onPick({ kind: "command", objectId: t.name, display: `/${t.name}` }, `请使用已启用工具 ${t.name} `)}><span className="name">{t.name}</span><span className="sub">{t.risk}风险 · 请求不代表审批或已调用</span></button>)}
        {!loading && !tools.length && <div className="chat-menu-hint">暂无启用 Tool</div>}
        {!loading && !error && !(props.onGoal && match("goal 会话目标")) && !skills.some(s => match(`${s.name} ${s.description ?? ""}`)) && !mcpRows.length && !tools.some(t => match(`${t.name} ${t.description ?? ""}`)) && <div className="chat-menu-hint" role="status">没有匹配，换个关键词。</div>}
      </>}
    </div>
  </div>;
}
