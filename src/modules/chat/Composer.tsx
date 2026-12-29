import { Icon, CliLogo } from "@/components/icons";
import { useEffect, useLayoutEffect, useMemo, useRef, useState, useSyncExternalStore } from "react";
import type { ReactNode } from "react";
import * as api from "@/api";
import type { AttachmentMeta, ContextRef, FileNode, KnowledgeLibrary, McpServer, NoteNode, SdkState, SessionMeta, SkillEntry, ToolEntry } from "@/api";
import type { OfficeFileRef } from "./MessageList";
import type { PlanItem } from "./sessionPlan";
import { useChatOverlay } from "./overlay";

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
  if (slash && !/(?:\S:\/\/|https?:)\S*$/iu.test(before)) return { kind: "/" as const, query: slash[1], from: slash.index + slash[0].indexOf("/") };
  // CR-215：行首或空白后 ! 触发任务 CLI 指定浮层；句末感叹号（如「完成了!」）前为文字不触发。
  const excl = /(?:^|[\s(\[{:：，、])!([^\s!]*)$/u.exec(before);
  if (excl) return { kind: "!" as const, query: excl[1], from: excl.index + excl[0].indexOf("!") };
  return null;
}

function visibleReferenceRows(root: ParentNode | null | undefined) {
  return Array.from(root?.querySelectorAll<HTMLButtonElement>("button.chat-ref-row:not(:disabled)") ?? []).filter(row => row.getClientRects().length && !row.closest("details:not([open])"));
}

/** CR-215：任务级 CLI 指定（会话内存状态由 ChatPanel 持有；不落库、不改 runner/cliId）。 */
export interface TaskCliConfig {
  tasks: PlanItem[];
  assignments: Record<string, string>;
  cliCandidates: SdkState[];
  sessionRunner: "cli" | "platform";
  onAssignTaskCli: (taskId: string, cliId: string | null) => void;
  onOpenCliSettings?: () => void;
}

const TASK_CLI_STATE_LABEL: Record<string, string> = {
  pending: "待处理", running: "进行中", completed: "已完成", failed: "失败", cancelled: "已取消", awaiting_user: "待用户处理",
};

export function Composer(props: {
  scopeKey: string;
  rootUri?: string;
  projectId?: string;
  office?: boolean;
  officeFiles?: OfficeFileRef[];
  sessions: SessionMeta[];
  serverId?: string;
  onSessionSearch?: (q: string) => Promise<SessionMeta[]>;
  value: string;
  streaming: boolean;
  firstPending?: boolean;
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
  workspaceChanges?: ReactNode;
  cliId?: string | null;
  onCreateGoal?: (text: string) => void;
  onOpenGoal?: () => void;
  /** CR-104：打开当前会话的「搜索授权」弹窗（默认项目根 + 本会话额外目录）。 */
  onOpenSearchGrant?: () => void;
  /** CR-171：按当前所选模型的真实视觉模态动态放开图片粘贴/拖拽/上传；未传时保持旧默认。 */
  visionEnabled?: boolean;
  /** CR-215：任务 CLI 指定数据与回调（只读任务清单 + 会话内存指定）。 */
  taskCli?: TaskCliConfig;
}) {
  const overlay = useChatOverlay();
  const draft = useSyncExternalStore(subscribe, () => getDraft(props.scopeKey));
  const [busy, setBusy] = useState(false);
  const [imageError, setImageError] = useState("");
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
  const stop = props.firstPending || (props.streaming && !canSend);
  const sendDisabled = !props.firstPending && (busy || props.disabled || (!canSend && !stop) || (hasImages && !imageEnabled));
  const blockedImage = props.visionEnabled === false
    ? "当前所选模型或执行器未开启视觉输入，请切换支持视觉的模型或移除图片"
    : "当前通道暂不支持图片，请切换到支持视觉的模型/执行器或移除图片";
  useEffect(() => {
    composing.current = false;
    range.current = null;
    overlay.close(false);
    setQuery("");
    setImageError("");
  }, [props.scopeKey]);
  useLayoutEffect(() => {
    const ta = textarea.current;
    if (!ta || props.suspended) return;
    const scrollTop = ta.scrollTop;
    ta.style.height = "auto";
    ta.style.height = `${Math.max(36, Math.min(336, ta.scrollHeight))}px`;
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
    if (props.firstPending || !canSend || props.disabled || sending.current || composing.current) return;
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
    else if (overlay.activeOverlay === "@" || overlay.activeOverlay === "/" || overlay.activeOverlay === "!") overlay.close(false);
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
  // CR-215：选定任务 CLI／不指定后，仅移除输入中的 ! 触发片段，关闭浮层并回焦输入框；不自动发送。
  const assignTaskCli = (taskId: string, cliId: string | null) => {
    const caret = textarea.current?.selectionStart ?? value.current.length;
    const { from, to } = range.current ?? { from: caret, to: caret };
    overlay.close(false);
    range.current = null;
    props.taskCli?.onAssignTaskCli(taskId, cliId);
    if (from !== to) props.onChange(value.current.slice(0, from) + value.current.slice(to));
    const key = props.scopeKey;
    requestAnimationFrame(() => {
      if (scope.current !== key) return;
      textarea.current?.focus({ preventScroll: true });
      textarea.current?.setSelectionRange(from, from);
    });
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
  const isPicker = overlay.activeOverlay === "@" || overlay.activeOverlay === "/" || overlay.activeOverlay === "!";
  const workspaceComposer = props.hat?.worktree != null && props.hat.worktree.state !== "unsupported";
  const taskCliName = (cliId: string) => props.taskCli?.cliCandidates.find(candidate => candidate.id === cliId)?.id ?? cliId;
  const taskCliChips = (props.taskCli?.tasks ?? []).flatMap((task, index) => {
    const cliId = props.taskCli?.assignments[task.id];
    return cliId ? [{ task, index, cliId }] : [];
  });
  const options = () => visibleReferenceRows(overlay.scopeRef.current?.querySelector(`[data-chat-overlay="${overlay.activeOverlay}"]`));
  const addControl = <button type="button" className="chat-ctl-chip icon-only" data-chat-overlay-trigger="+" title="添加" aria-label="添加" aria-expanded={overlay.activeOverlay === "+"} onClick={e => { overlay.toggle("+", e.currentTarget); }}><Icon name="plus" /></button>;
  const sendControl = <button type="button" className="chat-send" aria-label={stop ? "停止" : "发送"} title={stop ? "停止" : props.streaming ? "按设定立即发送或排队" : "发送"}
    disabled={sendDisabled} onClick={e => {
      if (props.firstPending && e.detail > 1) return;
      if (stop) void props.onStop();
      else void doSend();
    }}><Icon name={stop ? "stop" : "arrowUp"} /></button>;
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
    {overlay.activeOverlay === "!" && props.taskCli && <TaskCliPopover taskCli={props.taskCli} onAssign={assignTaskCli} onClose={() => overlay.close(true)} />}
    {props.hat && <ComposerHat {...props.hat} {...(props.workspaceChanges !== undefined ? { workspaceChanges: props.workspaceChanges } : {})} />}
    <div className={`chat-composer${workspaceComposer ? " chat-composer-workspace" : ""}`} onDragOver={e => { if (imageEnabled && e.dataTransfer.types.includes("Files")) e.preventDefault(); }} onDrop={e => { if (!imageEnabled || !e.dataTransfer.files.length) return; e.preventDefault(); void addImages(Array.from(e.dataTransfer.files)); }}>
      <div className="chat-task-chips" hidden={taskCliChips.length === 0}>
        {taskCliChips.map(({ task, index, cliId }) => {
          const cliName = taskCliName(cliId);
          return <span className="chat-task-chip" key={task.id} data-chip-task={task.id} data-chip-cli={cliId} title={`任务已指定由 ${cliName} 执行`} aria-label={`任务已指定由 ${cliName} 执行`}>
            <b>!</b><span className="chip-task">任务{index + 1} · {task.text}</span><span aria-hidden="true">→</span><span className="chip-cli">{cliName}</span>
            <button type="button" className="chat-task-chip-x" data-chip-remove={task.id} aria-label={`清除任务${index + 1}的 CLI 指定`} onClick={() => props.taskCli?.onAssignTaskCli(task.id, null)}>×</button>
          </span>;
        })}
      </div>
      {draft.refs.length > 0 && <div className="chat-chips">
        {draft.refs.map(r => <span className="chat-chip" key={`${r.kind}-${r.objectId}-${r.libraryId ?? ""}`}><span className="ellipsis">{r.display}</span><button type="button" className="chat-chip-x" aria-label={`移除引用 ${r.display}`} onClick={() => setDraft(props.scopeKey, { ...draft, refs: draft.refs.filter(x => x !== r) })}><Icon name="x" size={12} /></button></span>)}
      </div>}
      <AttachmentImages key={props.scopeKey} attachments={draft.atts} onRemove={i => { setDraft(props.scopeKey, { ...draft, atts: draft.atts.filter((_, j) => j !== i) }); setImageError(""); }} />
      {(imageError || hasImages && !imageEnabled) && <div className="chat-composer-error small" role="alert">{imageError || blockedImage}</div>}
      <textarea ref={textarea} className="chat-ta" data-chat-overlay-trigger="input" rows={1}
        placeholder={props.editingMessage ? "正在编辑消息：修改后按 Enter 作为新回合发送" : props.office ? "描述办公意图，/ 调用指令，@ 项目资料或对话" : workspaceComposer ? "描述你想构建的内容…" : "描述你想构建的内容，/ 调用指令，@ 文件或对话"}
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
  const [treeFiles, setTreeFiles] = useState<FileNode[]>([]);
  const [scope, setScope] = useState("");
  const [treeBusy, setTreeBusy] = useState(false);
  const [treeError, setTreeError] = useState("");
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
  // CR-215：@ 项目文件一次加载有界目录树（fs_list_tree），客户端按关键词递归检索文件名与相对路径；不再要求逐层进入目录。
  useEffect(() => {
    if (props.trigger !== "@" || props.office || !props.rootUri) { setTreeFiles([]); setTreeError(""); setTreeBusy(false); return; }
    let alive = true;
    setTreeBusy(true); setTreeError("");
    api.fsListTree(props.rootUri, 12)
      .then(rows => { if (alive) setTreeFiles(rows.filter(r => !r.isDir)); })
      .catch(e => { if (alive) { setTreeFiles([]); setTreeError(String(e)); } })
      .finally(() => { if (alive) setTreeBusy(false); });
    return () => { alive = false; };
  }, [props.trigger, props.office, props.rootUri]);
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
  const localSessionRows = props.sessions.filter(s => props.projectId ? s.projectId === props.projectId : !s.projectId && !s.serverId).filter(s => match(s.title));
  const sessionRows = props.onSessionSearch && sessionHits !== null ? sessionHits : localSessionRows;
  const knowledgeRows = notes.filter(n => match(`${n.note.title} ${n.lib.name} ${n.note.relativeUri}`));
  const skillRows = skills.filter(s => match(`${s.name} ${s.description ?? ""}`));
  const toolRows = tools.filter(t => match(`${t.name} ${t.description ?? ""}`));
  const goalRow = Boolean(props.onGoal && match("goal 会话目标"));
  // CR-215：项目目录树归一化与相对路径派生（兼容 Windows 分隔符与盘符大小写）。
  const normPath = (value: string) => value.replace(/\\/g, "/").replace(/\/+$/, "");
  const rootNorm = props.rootUri ? normPath(props.rootUri) : "";
  const fileIndex = useMemo(() => {
    if (!rootNorm) return [] as { node: FileNode; rel: string }[];
    const lowerRoot = rootNorm.toLowerCase();
    const out: { node: FileNode; rel: string }[] = [];
    for (const node of treeFiles) {
      const p = normPath(node.path);
      let rel = "";
      if (p.startsWith(rootNorm + "/")) rel = p.slice(rootNorm.length + 1);
      else if (p.toLowerCase().startsWith(lowerRoot + "/")) rel = p.slice(rootNorm.length + 1);
      if (rel) out.push({ node, rel });
    }
    return out;
  }, [treeFiles, rootNorm]);
  const ql = q.trim().toLowerCase();
  const scoped = scope ? fileIndex.filter(x => x.rel.startsWith(`${scope}/`)) : fileIndex;
  const dirs = (() => {
    if (ql) return [] as string[];
    const set = new Set<string>();
    const base = scope ? `${scope}/` : "";
    for (const x of scoped) {
      const rest = x.rel.slice(base.length);
      const cut = rest.indexOf("/");
      if (cut > 0) set.add(base + rest.slice(0, cut));
    }
    return Array.from(set).sort();
  })();
  const fileMatches = (() => {
    if (!ql) return scoped.slice().sort((a, b) => a.rel.localeCompare(b.rel));
    const rank = (rel: string) => {
      const lower = rel.toLowerCase();
      const name = lower.split("/").pop() ?? "";
      if (name === ql) return 0;
      if (name.startsWith(ql)) return 1;
      if (name.includes(ql)) return 2;
      return lower.slice(0, lower.length - name.length).includes(ql) ? 3 : 4;
    };
    return scoped.filter(x => x.rel.toLowerCase().includes(ql)).sort((a, b) => rank(a.rel) - rank(b.rel) || a.rel.length - b.rel.length || a.rel.localeCompare(b.rel));
  })();
  const MAX_FILE_ROWS = 80;
  const shownFiles = fileMatches.slice(0, MAX_FILE_ROWS);
  const hiddenFileCount = fileMatches.length - shownFiles.length;
  const busy = loading || (props.trigger === "@" && !props.office && Boolean(props.rootUri) && treeBusy);
  const errText = error || (props.trigger === "@" && !props.office ? treeError : "");
  const fileRowCount = props.office ? officeRows.length : shownFiles.length;
  const atTotal = fileRowCount + (props.office ? 0 : dirs.length) + sessionRows.length + knowledgeRows.length;
  const slashTotal = (goalRow ? 1 : 0) + skillRows.length + mcpRows.length + toolRows.length;
  const atWaiting = props.trigger === "@" && sessionBusy && atTotal === 0;
  const showEmpty = !busy && !errText && !atWaiting && (props.trigger === "@" ? atTotal === 0 : slashTotal === 0);
  return <div className="chat-refpop" data-chat-overlay={props.trigger} role="dialog" aria-busy={busy || (props.trigger === "@" && sessionBusy)} aria-label={props.trigger === "@" ? "引用浮层" : "能力与指令"}>
    <div className="chat-refpop-head"><span>{props.trigger}</span><input autoFocus={props.focusSearch} aria-label="筛选引用或能力" value={q} placeholder={props.trigger === "@" ? "筛选项目文件、对话、已授权知识" : "筛选 Skill / MCP / Tool"} onChange={e => setQ(e.target.value)} onCompositionStart={() => { searchComposing.current = true; }} onCompositionEnd={e => { searchComposing.current = false; setQ(e.currentTarget.value); }} onKeyDown={e => { if (searchComposing.current || e.nativeEvent.isComposing || e.nativeEvent.keyCode === 229) { e.stopPropagation(); return; } if (e.key === "ArrowDown") { const first = visibleReferenceRows(e.currentTarget.closest(".chat-refpop"))[0]; if (first) { e.preventDefault(); first.focus(); } } }} /></div>
    {props.trigger === "@" && !props.office && scope && !busy && !errText && <div className="chat-refpop-scope"><button type="button" className="scope-back" onClick={() => setScope("")}>‹ 返回全部目录</button><span>仅显示 <code>{scope}</code> 内的文件</span></div>}
    <div className="chat-refpop-body" onKeyDown={e => { if (searchComposing.current || e.nativeEvent.isComposing || e.nativeEvent.keyCode === 229) { e.stopPropagation(); return; } if (e.key !== "ArrowDown" && e.key !== "ArrowUp") return; const target = e.target as HTMLElement; const current = target.closest<HTMLButtonElement>("button.chat-ref-row"); if (!current) return; const buttons = visibleReferenceRows(e.currentTarget); const index = buttons.indexOf(current); if (index < 0) return; const next = buttons[(index + (e.key === "ArrowDown" ? 1 : -1) + buttons.length) % buttons.length]; if (next) { e.preventDefault(); next.focus(); } }}>
      {busy || atWaiting ? <div className="chat-menu-hint">加载中…</div>
        : errText ? <div className="chat-menu-hint" role="alert">加载失败：{errText}</div>
        : showEmpty ? <div className="chat-ref-empty" role="status" aria-live="polite">没有匹配项</div>
        : props.trigger === "@" ? <>
          {fileRowCount > 0 && <>
            <div className="chat-ref-group-title">项目文件{!props.office && scope ? ` · ${scope}` : ""}</div>
            {props.office
              ? officeRows.map(f => <button className="chat-ref-row" key={f.id} onClick={() => props.onPick({ kind: "file", objectId: `office:${f.id}`, display: f.path })}><span className="name">{f.name}</span><span className="sub">{f.path}</span></button>)
              : <>
                {dirs.map(d => <button className="chat-ref-row dir" key={d} onClick={() => setScope(d)}><span className="name">{d.split("/").pop()}/</span><span className="sub">进入目录</span></button>)}
                {shownFiles.map(({ node, rel }) => {
                  const name = rel.split("/").pop() ?? rel;
                  const dir = rel.slice(0, rel.length - name.length);
                  return <button className="chat-ref-row" key={node.path} onClick={() => props.onPick({ kind: "file", objectId: node.path, display: rel })}><span className="name">{name}</span><span className="sub">{dir}</span></button>;
                })}
                {hiddenFileCount > 0 && <div className="chat-menu-hint">还有 {hiddenFileCount} 项匹配，请输入更具体的关键词</div>}
              </>}
          </>}
          {sessionRows.length > 0 && <>
            <div className="chat-ref-group-title">当前项目会话</div>
            {sessionRows.map(s => <button className="chat-ref-row" key={s.id} onClick={() => props.onPick({ kind: "session", objectId: s.id, display: s.title })}><span className="name">{s.title}</span><span className="sub">引用仅本项目会话正文</span></button>)}
          </>}
          {knowledgeRows.length > 0 && <>
            <div className="chat-ref-group-title">已授权知识</div>
            {knowledgeRows.map(({ lib, note }) => <button className="chat-ref-row" key={`${lib.id}:${note.noteId}`} onClick={() => props.onPick({ kind: "knowledge", objectId: note.noteId, display: note.title, libraryId: lib.id })}><span className="name">{note.title}</span><span className="sub">{lib.name} · {note.relativeUri}</span></button>)}
          </>}
        </> : <>
          {goalRow && <button type="button" className="chat-ref-row" onClick={props.onGoal}>/goal</button>}
          {skillRows.length > 0 && <>
            <div className="chat-ref-group-title">Skill</div>
            {skillRows.map(s => <button className="chat-ref-row" key={s.id} onClick={() => props.onPick({ kind: "skill", objectId: s.name, display: `/${s.name}` }, `/${s.name} `)}><span className="name">{s.name}</span><span className="sub">已启用 · 随消息选择，不代表已执行</span></button>)}
          </>}
          {mcpRows.length > 0 && <>
            <div className="chat-ref-group-title">MCP</div>
            {mcpRows.map(m => <div className="chat-ref-group" key={m.id}><details open><summary>{m.name} · {m.tools.length} 个已发现工具</summary>{m.tools.map(t => <button className="chat-ref-row" key={t.name} onClick={() => props.onPick({ kind: "command", objectId: `mcp__${m.name}__${t.name}`, display: `/${m.name}/${t.name}` }, `请使用已启用的 MCP 工具 mcp__${m.name}__${t.name} `)}><span className="name">{t.name}</span><span className="sub">按消息请求，执行结果以真实事件为准</span></button>)}{!m.tools.length && <div className="chat-menu-hint">不可用：未发现工具；此处不启动服务器或伪调用。</div>}</details></div>)}
          </>}
          {toolRows.length > 0 && <>
            <div className="chat-ref-group-title">Tool</div>
            {toolRows.map(t => <button className="chat-ref-row" key={t.id} onClick={() => props.onPick({ kind: "command", objectId: t.name, display: `/${t.name}` }, `请使用已启用工具 ${t.name} `)}><span className="name">{t.name}</span><span className="sub">{t.risk}风险 · 请求不代表审批或已调用</span></button>)}
          </>}
        </>}
    </div>
  </div>;
}

/** CR-215：! 两步浮层——先选任务（与任务 dock 同源同序），再为该任务选择已启用且已安装的 CLI 或不指定。 */
function TaskCliPopover(props: { taskCli: TaskCliConfig; onAssign: (taskId: string, cliId: string | null) => void; onClose: () => void }) {
  const { tasks, assignments, cliCandidates, sessionRunner } = props.taskCli;
  const [step, setStep] = useState<"tasks" | "clis">("tasks");
  const [taskId, setTaskId] = useState<string | null>(null);
  const bodyRef = useRef<HTMLDivElement>(null);
  const stepped = useRef(false);
  useEffect(() => {
    if (!stepped.current) return;
    bodyRef.current?.querySelector<HTMLButtonElement>("button.chat-ref-row:not(:disabled)")?.focus({ preventScroll: true });
  }, [step, taskId]);
  const cliName = (id: string) => cliCandidates.find(candidate => candidate.id === id)?.id ?? id;
  const chosen = tasks.find(task => task.id === taskId) ?? tasks[0] ?? null;
  const chosenIndex = chosen ? tasks.findIndex(task => task.id === chosen.id) : -1;
  const locked = sessionRunner !== "platform";
  const title = locked || step === "tasks" || !chosen ? "为任务指定 CLI" : `任务${chosenIndex + 1} · 选择 CLI`;
  const subtitle = locked ? "CLI 主会话" : step === "tasks" ? (tasks.length ? "选择要指定 CLI 的任务" : "") : chosen ? `为「${chosen.text}」选择执行 CLI` : "";
  const current = chosen ? assignments[chosen.id] ?? null : null;
  return <div className="chat-refpop chat-taskclipop" data-chat-overlay="!" role="dialog" aria-label="为任务指定 CLI">
    <div className="chat-refpop-head">
      <span>!</span>
      <b className="excl-title">{title}</b>
      <span className="excl-sub">{subtitle}</span>
      <button type="button" className="chat-refpop-close" aria-label="关闭任务 CLI 指定" onClick={props.onClose}>×</button>
    </div>
    <div ref={bodyRef} className="chat-refpop-body" onKeyDown={e => {
      if (e.nativeEvent.isComposing || e.nativeEvent.keyCode === 229) { e.stopPropagation(); return; }
      if (e.key !== "ArrowDown" && e.key !== "ArrowUp") return;
      const row = (e.target as HTMLElement).closest<HTMLButtonElement>("button.chat-ref-row");
      if (!row) return;
      const buttons = visibleReferenceRows(e.currentTarget);
      const index = buttons.indexOf(row);
      if (index < 0) return;
      const next = buttons[(index + (e.key === "ArrowDown" ? 1 : -1) + buttons.length) % buttons.length];
      if (next) { e.preventDefault(); next.focus(); }
    }}>
      {locked
        ? <div className="excl-lock" role="status">当前会话由 CLI 直接执行，不支持按任务指定其他 CLI 子智能体；请新建栖造 NestCraft 会话</div>
        : !tasks.length
          ? <div className="chat-ref-empty" role="status" aria-live="polite">当前会话还没有任务；先让 AI 列出任务后再用 ! 指定</div>
          : step === "tasks"
            ? tasks.map((task, index) => {
              const stateLabel = TASK_CLI_STATE_LABEL[task.state] ?? task.state;
              const assignedId = assignments[task.id];
              const assignedName = assignedId ? cliName(assignedId) : "";
              return <button type="button" className="chat-ref-row task-row" key={task.id} data-task-choose={task.id}
                aria-label={`任务${index + 1}：${task.text}，${stateLabel}${assignedName ? `，已指定 ${assignedName}` : "，未指定 CLI"}`}
                onClick={() => { stepped.current = true; setTaskId(task.id); setStep("clis"); }}>
                <span className="task-num">任务{index + 1}</span>
                <span className="task-main"><b>{task.text}</b><span>{stateLabel}{task.state === "completed" || task.state === "cancelled" ? " · 不再派发" : ""}</span></span>
                {assignedName && <span className="task-assigned"><b>!</b>{assignedName}</span>}
                <span className="task-arrow" aria-hidden="true">›</span>
              </button>;
            })
            : chosen && <>
              <button type="button" className="excl-back" data-excl-action="back" onClick={() => { stepped.current = true; setStep("tasks"); }}>‹ 返回任务列表</button>
              {cliCandidates.length === 0
                ? <>
                  <div className="chat-ref-empty" role="status">未配置可用 CLI</div>
                  <button type="button" className="chat-ref-row" data-excl-action="settings" onClick={() => props.taskCli.onOpenCliSettings?.()}><span className="name">前往 CLI 配置管理</span><span className="sub">设置 → SDK 与 CLI</span></button>
                </>
                : <>
                  {cliCandidates.map(candidate => {
                    const selected = current === candidate.id;
                    return <button type="button" className="chat-ref-row excl-row" key={candidate.id} data-cli-choose={candidate.id} aria-pressed={selected} onClick={() => props.onAssign(chosen.id, candidate.id)}>
                      <CliLogo id={candidate.id} size={20} />
                      <span className="excl-main"><b>{candidate.id}{selected && <small>当前指定</small>}</b><span>{candidate.version ? `版本 ${candidate.version}` : "版本未知"} · 已启用并已安装</span></span>
                      <span className="excl-state">{selected && <span className="excl-check" aria-label="当前选中">✓</span>}</span>
                    </button>;
                  })}
                  <div className="excl-cancel">
                    <button type="button" className="chat-ref-row excl-row" data-cli-clear="1" aria-pressed={current === null} onClick={() => props.onAssign(chosen.id, null)}>
                      <span className="cli-logo excl-any" aria-hidden="true">↺</span>
                      <span className="excl-main"><b>不指定（由平台主代理决定）{current === null && <small>当前</small>}</b><span>不绑定 CLI，由平台主代理按实际情况决定是否派发子智能体</span></span>
                      <span className="excl-state">{current === null && <span className="excl-check" aria-label="当前选中">✓</span>}</span>
                    </button>
                  </div>
                </>}
            </>}
    </div>
  </div>;
}
