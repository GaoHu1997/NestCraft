import { Icon, CliLogo } from "@/components/icons";
import { useEffect, useLayoutEffect, useMemo, useRef, useState } from "react";
import { listen } from "@tauri-apps/api/event";
import * as api from "@/api";
import type { AttachmentMeta, ChatEvent, ContextRef, ModelCandidate, SdkState, SessionMeta } from "@/api";
import { Confirm, Modal, useToast } from "@/components/ui";
import { SessionSearchGrant } from "./SessionSearchGrant";
import { MessageList, fromChatMessage, mkMsg } from "./MessageList";
import { ChatWelcome, type ChatProjectDisplay } from "./ChatWelcome";
import { dropLiveStats, liveStatsFor } from "./liveStats";
import { AgentStatsMenu } from "./AgentStatsMenu";
import { SessionMemoryMenu } from "./SessionMemoryMenu";
import type { OfficeFileRef, UiMessage } from "./MessageList";
import { Composer, migrateComposerDraft, clearComposerDraft, restoreComposerDraft } from "./Composer";
import { acceptSendDraftAttempt, bindSendDraftAttempt, composerDraftRevision, createSendDraftAttempt, getComposerDraft, hasComposerDraftExtras, restoreComposerDraftIfUnchanged, setComposerDraft, shouldRestoreSendDraft, subscribeComposerDraft } from "./sendDraftState";
import type { SendDraftAttempt } from "./sendDraftState";
import { SessionHistory, HistoryIcon } from "./SessionHistory";
import type { HistoryLoading } from "./SessionHistory";
import { SubagentPanel } from "./SubagentPanel";
import { ModelPicker, compatibleModels, effectiveEfforts } from "./ModelPicker";
import { cliDefaultPermission, lastModelPreference, platformPermissionChoice, platformSessionPermission } from "./sessionDefaults";
import { SessionSelectionFence } from "./sessionSelectionFence";
import { permissionOptions } from "@/modules/settings/cliCapabilities";
import type { PlatformPermissionId } from "./ModelPicker";
import { StatsBar } from "./StatsBar";
import { projectSessionStats, parseSessionStatsSnapshot } from "./sessionStats";
import type { PersistentSessionStats } from "./sessionStats";
import { GoalBar, TodoPanel } from "./ChatDock";
import { emptyPlan, projectPlan } from "./sessionPlan";
import type { PlanItem } from "./sessionPlan";
import { ChatOverlayProvider, useChatOverlay } from "./overlay";
import { ReadingColumnHandles, useReadingColumn } from "./reading-column";
import { notifyChatSessionsChanged, onChatSessionsChanged } from "./sessionEvents";
import { copyText } from "./clipboard";
import { OPEN_SESSION_INTENT_EVENT, takeOpenSessionIntent } from "./sessionOpenIntent";
import { addUsage, finishOnce, getRuntime, hydrateUsage, isCurrentTurn, liveTps, markFirstDelta, markStreamStart, noteLiveDelta, noteLiveToolArgs, outputTps, recordToolResult, recordToolUse, rebuildStepsFromPairs, clearEndedBackground, dropRuntime, setStatus, setGoal, updateGoalState, upsertSubagent, hydrateSubagent, hasBlockingChildren, settleSubagents, tickLiveRate, retainSubagentMessages, toolDisplayName } from "./sessionRuntime";
import type { SubagentEvent } from "./sessionRuntime";
import { formatElapsed } from "./ThinkingIndicator";
import { officeFileContentText } from "@/modules/office/office-model";
import { requestPanel } from "./panelRequest";
import type { PanelKind, PanelRequest } from "./panelRequest";
import { chatActionStatus } from "@/api/chat-actions";
import type { ChatActionStatus } from "@/api/chat-actions";
import { mergeMissingTerminalFailures, turnFailureMessageId } from "./chatErrors";
import { ComposerApproval } from "./ComposerApproval";
import { approvalForTurn, approvalKey, approvalMessageId, readServerApprovalFacts, type PendingApproval } from "./chatApprovals";
import { WorkspaceChangesBar } from "./WorkspaceChangesBar";
import {
  INJECT_AI_CONTEXT_EVENT,
  loadChatMessagesInitial,
  loadChatMessagesOlder,
  resolveVisionEnabled,
  safeCreateCheckpoint,
  safeListCheckpoints,
  type ChatTurnCheckpoint,
  type InjectAiContextDetail,
  type WorkspaceChangesSummary,
} from "./chat-checkpoints";
import "./chat.css";
import "./chat-actions.css";
// CR-100 / UI-CR100-v1：窄侧栏容器适配，必须在所有会话样式之后加载。
import "./chat-narrow.css";
// CR-116 / UI-CR116-v2：阅读列、过程图标与间距；须排在会话与窄栏样式之后，
// 以便用容器查询覆盖中／窄档留白。
import "./chat-reading-column.css";
import "./chat-approval.css";

interface ChatPanelProps {
  projectId?: string;
  /** CR-210：项目展示元信息（只读），用于输入框顶栏项目标识与简洁欢迎态上下文。 */
  projectInfo?: ChatProjectDisplay | null;
  serverId?: string;
  rootUri?: string;
  office?: boolean;
  officeFiles?: OfficeFileRef[];
  visible?: boolean;
  width?: number;
  height?: string;
  className?: string;
  /** CR-047：本工作区当前选定的特性；新建会话绑定它，已有会话保留原绑定。 */
  featureTarget?: { featureId: string; featureTitle: string } | null;
  /** CR-054：把本实例的会话数据与操作暴露给工作台左栏。
   *  工作台与 AI 侧栏共用同一 ChatPanel 实例，禁止另建第二个实例（会产生双订阅）。 */
  onController?: (controller: ChatController | null) => void;
  /** CR-054：工作台形态下隐藏侧栏自己的历史入口（左栏已常驻），其余行为不变。 */
  variant?: "sidebar" | "workbench";
}

/** CR-054：工作台左栏需要的只读视图与操作；全部指向同一 ChatPanel 实例。 */
export interface ChatController {
  sessions: SessionMeta[];
  currentId: string | null;
  /** CR-200/CR-209：当前是否为项目未发送新会话草稿态（含默认/办公项目；不写 session 行、不计入历史）。 */
  draftActive: boolean;
  /** CR-210：当前草稿态是否已有正文、引用或附件，用于左侧临时行副行状态提示。 */
  draftHasContent: boolean;
  runningIds: string[];
  total: number;
  hasMore: boolean;
  loading: HistoryLoading;
  error: string | null;
  keyword: string;
  openSession: (meta: SessionMeta) => void;
  newSession: () => void;
  loadMore: () => void;
  search: (q: string) => void;
  showAll: () => void;
  retry: () => void;
  remove: (id: string) => void;
  copyId: (meta: SessionMeta) => void;
  fork: (meta: SessionMeta) => void;
  pin: (meta: SessionMeta) => void;
  rename: (meta: SessionMeta, title: string) => void;
}
interface FirstSubmission {
  attempt: SendDraftAttempt;
  intent: number;
  preview: UiMessage[];
  meta?: SessionMeta;
  phase: "准备发送" | "等待模型响应" | "正在回复";
  cancelled: boolean;
  dispatched: boolean;
  promoting?: boolean;
  abortPending?: boolean;
  unknown?: string;
  reject: (reason?: string) => void;
  resolve: (accepted: boolean) => void;
}

interface PendingSend {
  first?: FirstSubmission;
  sid: string;
  text: string;
  refs: ContextRef[];
  atts: AttachmentMeta[];
  model: string | null;
  providerId: string | null;
  effort: string | null;
  runner: "cli" | "platform";
  /** CR-056：本轮 CLI，子智能体等派生行未单独上报时继承它。 */
  cliId: string | null;
  permissionId: string | null;
  worktreeExpected?: boolean;
  scope: string;
  /** CR-148：仅来自当前编辑区的提交携带移稿事务；重试/编辑及队列副本不清新稿。 */
  draftAttempt?: SendDraftAttempt;
}

/** BUG-024：技术绑定状态只在后端处理，不暴露原生线程和重建细节。 */
const continuationFailure = "暂时无法继续此会话，草稿已保留，请稍后重试或新建会话。";
const retiredExecutor = (cliId: string | null | undefined) => cliId === "zcode" || cliId === "antigravity";
const retiredExecutorText = "此前的会话内容仍可查看。请新建会话选择可用的执行器。";
/** CR-068 J11：发送失败要有可读的真实原因，不吞成空串/[object Object]。 */
const sendFailureText = (e: unknown): string => {
  if (e instanceof Error) return e.message || String(e);
  if (typeof e === "string") return e;
  if (e && typeof e === "object" && "message" in e) {
    const message = (e as { message?: unknown }).message;
    if (message != null && String(message).trim()) return String(message);
  }
  return String(e);
};
/** BUG-052：快照一次性恢复事件账本，不逐条重放生命周期；runtime保护真实live。 */
function hydrateNativeSubagent(sid: string, row: api.ChatMessage) {
  try {
    const meta = JSON.parse(row.metaJson ?? "{}");
    if (meta.kind !== "nativeSubagent" || typeof meta.producerId !== "string" || typeof meta.turnId !== "string"
      || !Number.isSafeInteger(meta.generation) || meta.generation < 1) return;
    const events: SubagentEvent[] = [];
    for (const raw of Array.isArray(meta.events) ? meta.events : []) {
      if (!raw || typeof raw !== "object") continue;
      const kind = raw.kind === "tool_use" ? "tool" : raw.kind === "tool_result" ? "result" : raw.kind ?? "status";
      if (!["status", "text", "thinking", "tool", "result", "output"].includes(kind)) continue;
      events.push({ ...raw, kind, at: typeof raw.at === "number" ? raw.at : row.createdAt,
        text: typeof raw.text === "string" ? raw.text : typeof raw.content === "string" ? raw.content : undefined,
        textMode: raw.textMode === "delta" ? "delta" : "snapshot" });
    }
    hydrateSubagent(sid, { id: meta.producerId, task: meta.producerTask ?? "", taskName: meta.producerTask,
      fullTask: meta.fullTask, status: meta.status ?? "awaiting_user", output: meta.output,
      cli: meta.cli, actualCli: meta.actualCli, requestedCli: meta.requestedCli,
      turnId: meta.turnId, generation: meta.generation, parentToolCallId: meta.parentToolCallId,
      originTurnId: meta.originTurnId, originToolCallId: meta.originToolCallId, messageSequence: meta.messageSequence,
      durationMs: meta.durationMs, tokens: meta.tokens }, events);
  } catch { /* 无效旧元数据不改变真实live。 */ }
}

interface Turn {
  sid: string;
  generation: number;
  hostTurnId?: string;
  request: PendingSend;
  buffer: { kind: "text" | "thinking"; text: string; messageId?: string; messageSequence?: number; turnId?: string } | null;
  streamTail: { kind: "text" | "thinking"; id: string } | null;
  streamRows: number;
  firstRow: number;
  /** CR-056：思考阶段计时（首段 thinking → 首段正文），用于折叠态显示"思考 持续 N 秒"。 */
  thinkStarted: number | null;
  thinkMs: number | null;
  msgs: UiMessage[];
  finished: boolean;
  accepted: boolean;
  titleChecked?: boolean;
  timer: number | null;
  startedAt: number;
  lastActivityAt: number;
  lastActivity: string | null;
  unsaved?: boolean;
}

function CliRunWatch({ turn, visible, onInspect }: { turn: Turn; visible: boolean; onInspect: () => void }) {
  const [clock, setClock] = useState(Date.now);
  useEffect(() => {
    if (!visible) return;
    let interval: number | null = null;
    let wakeup: number | null = null;
    const tick = () => setClock(Date.now());
    const now = Date.now();
    const waitQuiet = 5 * 60 * 1000 - (now - turn.lastActivityAt);
    const waitRun = 30 * 60 * 1000 - (now - turn.startedAt);
    const delay = Math.min(waitQuiet, waitRun);
    // CR-165：未达 5 分钟静默 / 30 分钟运行阈值前不开启每秒 setInterval 空转重绘，精准睡到阈值再唤醒。
    if (delay <= 0) {
      tick();
      interval = window.setInterval(tick, 1000);
    } else {
      wakeup = window.setTimeout(() => {
        tick();
        interval = window.setInterval(tick, 1000);
      }, delay + 20);
    }
    return () => {
      if (wakeup !== null) window.clearTimeout(wakeup);
      if (interval !== null) window.clearInterval(interval);
    };
  }, [visible, turn.lastActivityAt, turn.startedAt]);
  const idleMs = clock - turn.lastActivityAt;
  const runMs = clock - turn.startedAt;
  const quiet = idleMs >= 5 * 60 * 1000;
  if (!visible || (!quiet && runMs < 30 * 60 * 1000)) return null;
  return <div className="chat-runtime-watch">
    <span>仍在运行 · 已运行 {formatElapsed(runMs)}{quiet && ` · ${formatElapsed(idleMs)}没有新输出`}{turn.lastActivity && ` · 最近活动：${turn.lastActivity}`}</span>
    <button type="button" onClick={onInspect}>查看过程</button>
    <span>需要时可使用停止按钮</span>
  </div>;
}
const drafts = new Map<string, string>();
// CR-148：文本曾被编辑后即使删回空，也不能被迟到拒绝覆盖。
const draftVersions = new Map<string, number>();
const sessionScope = (props: ChatPanelProps) => `${props.office ? "office" : "chat"}:${props.projectId ?? ""}:${props.serverId ?? ""}`;

/** BUG-013：同一渲染器、同 scope 单一 overlay；宽度/拖动开关由 App 负责。 */
export function ChatPanel(props: ChatPanelProps) {
  // CR-062：主会话与子智能体只读详情共用一个侧栏位置；主会话保持挂载以保留草稿/运行轮次。
  const [agentView, setAgentView] = useState<{ parentId: string; agentId: string } | null>(null);
  const panelVisible = props.visible !== false && !agentView;
  const width = props.width ? Math.min(620, Math.max(320, props.width)) : undefined;
  return (
    <ChatOverlayProvider visible={panelVisible}>
      <Panel
        {...props}
        visible={panelVisible}
        onOpenAgent={(parentId, agentId) => setAgentView({ parentId, agentId })}
      />
      {agentView && (
        <SubagentPanel
          parentId={agentView.parentId}
          agentId={agentView.agentId}
          onBack={() => setAgentView(null)}
          visible={props.visible !== false}
          width={width}
          height={props.height}
        />
      )}
    </ChatOverlayProvider>
  );
}

interface PanelProps extends ChatPanelProps {
  /** CR-062：打开子智能体只读详情（主会话保持在后台运行）。 */
  onOpenAgent?: (parentId: string, agentId: string) => void;
}

/** CR-063：会话历史每批条数与分页状态。 */
const SESSION_PAGE_SIZE = 20;

interface SessionsPageState {
  scopeKey: string;
  total: number;
  hasMore: boolean;
  cursor: { pinnedAt: number; updatedAt: number; id: string } | null;
  keyword: string;
  loading: HistoryLoading;
  error: string | null;
}

const blankSessionsPage = (scopeKey: string): SessionsPageState => ({
  scopeKey, total: 0, hasMore: false, cursor: null, keyword: "", loading: "idle", error: null,
});

/** CR-063：与后端 chat_sessions_page 的作用域分支一一对应（含 server-only 不限制 projectId 的既有语义）。 */
export function inSessionScope(
  s: { projectId: string | null; serverId: string | null },
  projectId?: string,
  serverId?: string,
): boolean {
  if (projectId && serverId) return s.projectId === projectId && s.serverId === serverId;
  if (projectId) return s.projectId === projectId;
  if (serverId) return s.serverId === serverId;
  return !s.projectId && !s.serverId;
}

const EMPTY_TASK_CLI: Record<string, string> = {};

/**
 * CR-215：把仍待处理（pending）且已指定且当前可用的 CLI 的任务整理为随消息发送的文本指令块。
 * 任务编号与任务 dock 同序（含已完成任务占位）；任务文本截断 200 字符；无有效条目返回空串。
 */
export function buildTaskCliDirective(
  tasks: PlanItem[],
  assignments: Record<string, string>,
  availableCli: (cliId: string) => boolean = () => true,
): string {
  const lines: string[] = [];
  tasks.forEach((task, index) => {
    if (task.state !== "pending") return;
    const cliId = assignments[task.id];
    if (!cliId || !availableCli(cliId)) return;
    const text = task.text.length > 200 ? `${task.text.slice(0, 200)}…` : task.text;
    lines.push(`- 任务${index + 1}「${text}」：由 ${cliId} 执行`);
  });
  return lines.length ? `[任务执行 CLI 指定]\n${lines.join("\n")}` : "";
}

function Panel(props: PanelProps) {
  const toast = useToast();
  const overlay = useChatOverlay();
  const scope = sessionScope(props);
  const [sessions, setSessions] = useState<SessionMeta[]>([]);
  // CR-063：会话历史分页状态（分批、搜索、加载/失败）；挂载即开始首批加载，避免首帧误报 idle 触发假空草稿态。
  const [sessionsPage, setSessionsPage] = useState<SessionsPageState>(() => ({ ...blankSessionsPage(`${props.projectId ?? ""}|${props.serverId ?? ""}`), loading: "first" }));
  const sessionsReq = useRef(0);
  const sessionsPageRef = useRef(sessionsPage);
  sessionsPageRef.current = sessionsPage;
  const [cur, setCur] = useState<SessionMeta | null>(null);
  // CR-209：默认项目与 work（办公）项目同样走未发送新会话草稿态；office 仅保留作用域与办公文件能力。
  const ordinaryProjectDraft = Boolean(props.projectId && !props.featureTarget && !props.serverId);
  const defaultRunner: "cli" | "platform" = !props.featureTarget || props.projectId ? "platform" : "cli";
  const [runtimeDraft, setRuntimeDraft] = useState<{ scope: string; runner: "platform" } | { scope: string; runner: "cli"; cliId: string } | null>(null);
  const draftRuntime = runtimeDraft?.scope === scope ? runtimeDraft : null;
  // CR-200：项目新会话草稿（不落 session 表；空草稿离开丢弃，有内容按项目持久化）。
  const [projectDraftState, setProjectDraftState] = useState<{ scope: string; draft: api.NewSessionDraft | null } | null>(null);
  const projectDraft = projectDraftState?.scope === scope ? projectDraftState.draft : null;
  const projectDraftRef = useRef<{ scope: string; draft: api.NewSessionDraft | null } | null>(null);
  const projectDraftTimer = useRef<number | null>(null);
  const projectDraftSaveChain = useRef<Promise<unknown>>(Promise.resolve());
  const projectDraftActive = useRef(false);
  const projectDraftTouched = useRef(false);
  const projectDraftRevisions = useRef(new Map<string, number>());
  const projectDraftErrorShown = useRef(false);
  const projectDraftLoaded = useRef(false);
  /** CR-210：本次进入项目草稿态是否恢复了此前持久化保存的未发送草稿。 */
  const [draftRestored, setDraftRestored] = useState(false);
  const sessionsLoadedRef = useRef(false);
  const projectIdRef = useRef(props.projectId);
  projectIdRef.current = props.projectId;
  const draftMode = Boolean(ordinaryProjectDraft && projectDraft);
  const draftRunner: "cli" | "platform" = (draftMode && (projectDraft?.runner === "cli" || projectDraft?.runner === "platform") ? projectDraft.runner : null) ?? draftRuntime?.runner ?? defaultRunner;
  const currentRunner = cur ? cur.runner ?? "cli" : draftRunner;
  const currentCliId = cur
    ? cur.cliId
    : draftMode
      ? (draftRunner === "cli" ? projectDraft?.cliId ?? (draftRuntime?.runner === "cli" ? draftRuntime.cliId : null) : null)
      : draftRuntime?.runner === "cli" ? draftRuntime.cliId : null;
  const retiredSession = !!cur && currentRunner === "cli" && retiredExecutor(currentCliId);
  const [retiredDetails, setRetiredDetails] = useState(false);
  // CR-079：助理（平台主代理）专属权限档位，与 CLI 档位分开；默认受限。
  const [savedPlatformPermission, setSavedPlatformPermission] = useState<PlatformPermissionId | null>(null);
  const [savedCliPermissions, setSavedCliPermissions] = useState<Record<string, string>>({});
  const [lastModel, setLastModel] = useState<ReturnType<typeof lastModelPreference>>(null);
  const draftPlatformPermission = draftMode && projectDraft?.permissionId ? platformPermissionChoice(projectDraft.permissionId) : null;
  const platformPermission = cur ? platformSessionPermission(cur.permissionMode) : draftPlatformPermission ?? savedPlatformPermission;
  const currentPermission = cur?.permissionMode ?? (cur ? "default"
    : draftMode
      ? (draftRunner === "platform"
          ? draftPlatformPermission ?? savedPlatformPermission ?? "limited"
          : projectDraft?.permissionId ?? savedCliPermissions[currentCliId ?? ""] ?? "default")
      : savedCliPermissions[currentCliId ?? ""] ?? "default");

  const [worktreeSnapshot, setWorktreeSnapshot] = useState<{ key: string; view: api.ChatWorktreeStatus } | null>(null);
  const [worktreeFailureKey, setWorktreeFailureKey] = useState<string | null>(null);
  const worktreeRead = useRef(0);
  const worktreeKey = `${scope}:${cur?.id ?? "new"}`;
  const worktreeEligible = Boolean(props.projectId && !props.serverId && !props.office && !props.featureTarget
    && (!cur || cur.sessionRole === "ordinary" && !cur.featureId));
  const worktreeStatus = worktreeEligible && worktreeSnapshot?.key === worktreeKey ? worktreeSnapshot.view : null;
  const [workspaceGit, setWorkspaceGit] = useState<{ key: string; status: api.GitStatus; branches: api.BranchEntry[] } | null>(null);
  const gitWorkspacePath = !worktreeStatus || worktreeStatus.state === "unsupported" || worktreeStatus.state === "missing"
    ? null : worktreeStatus.state === "ready" ? worktreeStatus.path : props.rootUri;
  const gitWorkspaceKey = gitWorkspacePath ? `${worktreeKey}:${gitWorkspacePath}` : null;
  const visibleWorkspaceGit = workspaceGit?.key === gitWorkspaceKey ? workspaceGit : null;
  const [msgs, setMsgs] = useState<UiMessage[]>([]);
  const rawMessageCache = useRef(new Map<string, api.ChatMessage[]>());
  const [olderCursors, setOlderCursors] = useState<Record<string, { beforeCreatedAt: number; beforeRowId: number } | null>>({});
  const [loadingOlder, setLoadingOlder] = useState(false);
  const [checkpoints, setCheckpoints] = useState<ChatTurnCheckpoint[]>([]);
  const [wsChanges, setWsChanges] = useState<WorkspaceChangesSummary | null>(null);
  const [wsState, setWsState] = useState<{ loading: boolean; error: string | null }>({ loading: false, error: null });
  const wsRequest = useRef(0);
  const [restoreDialog, setRestoreDialog] = useState<{ userMsg: UiMessage; checkpoint: ChatTurnCheckpoint | null; restoreFiles: boolean; busy: boolean } | null>(null);
  const [statsSnapshot, setStatsSnapshot] = useState<PersistentSessionStats | null>(null);
  /** CR-101：生成中驱动统计条的实时流速刷新（节流 ≤4 次/秒），不写库、不改其它状态。 */
  const [liveTick, setLiveTick] = useState(0);
  const statsReq = useRef(0);
  const [draft, setDraft] = useState("");
  const sessionsListRef = useRef<SessionMeta[]>([]);
  const [runningIds, setRunningIds] = useState<string[]>([]);
  const [cliCands, setCliCands] = useState<SdkState[]>([]);
  const [models, setModels] = useState<ModelCandidate[]>([]);
  const draftSavedModel = draftMode && projectDraft?.providerId && projectDraft?.modelId
    ? { providerId: projectDraft.providerId, modelId: projectDraft.modelId, effort: projectDraft.effort ?? null }
    : null;
  const previewCandidates = !cur && !props.featureTarget ? compatibleModels(models, currentCliId, currentRunner, draftSavedModel ?? lastModel ?? undefined) : [];
  const initialModel = !cur && !props.featureTarget
    ? (draftSavedModel ?? lastModel ?? (previewCandidates[0] ? { providerId: previewCandidates[0].providerId, modelId: previewCandidates[0].modelId, effort: previewCandidates[0].defaultEffort ?? null } : null))
    : null;
  const matchedInitial = previewCandidates.find(m => m.providerId === initialModel?.providerId && m.modelId === initialModel?.modelId);
  const displayedProvider = cur?.providerId ?? initialModel?.providerId ?? null;
  const displayedModel = cur?.modelId ?? initialModel?.modelId ?? null;
  const displayedEffort = cur ? cur.effort
    : (initialModel?.effort && matchedInitial && effectiveEfforts(matchedInitial.efforts).includes(initialModel.effort)
      ? initialModel.effort
      : matchedInitial ? matchedInitial.defaultEffort ?? effectiveEfforts(matchedInitial.efforts)[0] ?? null : initialModel?.effort ?? null);
  const pendingApprovals = runningIds.includes(cur?.id ?? "") ? msgs.flatMap(row => row.approvalStatus === "pending" && row.approvalRequest?.sessionId === cur?.id && row.approvalRequest ? [row.approvalRequest] : []) : [];
  const currentApproval = pendingApprovals[0];
  const approvalDecisions = useRef(new Set<string>());
  const [approvalBusy, setApprovalBusy] = useState<Record<string, boolean>>({});
  const [approvalErrors, setApprovalErrors] = useState<Record<string, string>>({});
  const approvalFocus = useRef(new Map<string, { input: HTMLTextAreaElement; start: number; end: number; direction: "forward" | "backward" | "none"; scrollTop: number; focused: boolean }>());

  // CR-104：会话级搜索授权弹窗（默认项目根 + 本会话额外目录）。
  const [searchGrantOpen, setSearchGrantOpen] = useState(false);
  const [sendMode, setSendMode] = useState<"queue" | "immediate">("queue");
  const [queued, setQueued] = useState(0);
  // 队列面板：镜像本次会话的待发队列（真实来源仍是 queues.current），并支持暂停。
  const [queueRows, setQueueRows] = useState<PendingSend[]>([]);
  const [queuePaused, setQueuePaused] = useState(false);
  const queuePausedRef = useRef(false);
  // 编辑消息模式：把被编辑的用户文本填入 Composer，提交时作为新回合重新发送。
  const [editingMsg, setEditingMsg] = useState<{ id: string } | null>(null);
  const editingMsgRef = useRef<{ id: string } | null>(null);
  const editPrevDraft = useRef("");
  // 后端只读运行态横幅（待发恢复/配额/运行时退出）。
  const [actionStatus, setActionStatus] = useState<ChatActionStatus | null>(null);
  const actionReq = useRef(0);
  const [cfgBusy, setCfgBusy] = useState(false);
  const [bgOpenId, setBgOpenId] = useState<string | null>(null);
  // 非空会话切换 CLI 时保留另建会话确认。
  const [cliSwitchTarget, setCliSwitchTarget] = useState<{ cliId: string; sessionId: string } | null>(null);
  const [runtimeRevision, bump] = useState(0);
  const bumpRt = () => bump(v => v + 1);
  const currentIdRef = useRef<string | null>(null);
  const curRef = useRef<SessionMeta | null>(null);
  const scopeRef = useRef(scope);
  const visibleRef = useRef(props.visible !== false);
  const mounted = useRef(true);
  const epoch = useRef(0);
  const draftRef = useRef("");
  const draftTimer = useRef<number | null>(null);
  const draftsPending = useRef<Map<string, Promise<unknown>>>(new Map());
  const turns = useRef(new Map<string, Turn>());
  const queues = useRef(new Map<string, PendingSend[]>());
  const sendLock = useRef(false);
  const firstSubmissions = useRef(new Map<string, FirstSubmission>());
  const firstFeedback = useRef(new Map<string, { notice: string; retained: SendDraftAttempt[] }>());
  const pendingFirst = ordinaryProjectDraft && !cur ? firstSubmissions.current.get(scope) : undefined;
  const feedback = ordinaryProjectDraft && !cur && !pendingFirst ? firstFeedback.current.get(scope) : undefined;
  const cfgLock = useRef(false);
  const createPromise = useRef<Promise<SessionMeta> | null>(null);
  const loadSerial = useRef(0);
  const selectionFence = useRef(new SessionSelectionFence());
  const messageCache = useRef(new Map<string, UiMessage[]>());
  const manualTitleVersions = useRef(new Map<string, number>());
  const sidecarTitles = useRef(new Set<string>());
  const [backfilledTitles, setBackfilledTitles] = useState<ReadonlySet<string>>(new Set());
  const historyTitlesReady = useRef(false);
  // CR-141：读取修订保留到发布时，仅保护读请求发出后确认的标题。
  const readSessionSnapshot = async (sid: string) => {
    const readRevision = selectionFence.current.readRevision();
    return { meta: await api.chatSessionGet(sid), readRevision };
  };
  const composerFocusAfterClear = useRef<{ sid: string; scope: string } | null>(null);
  scopeRef.current = scope;
  visibleRef.current = props.visible !== false;
  curRef.current = cur;
  const viewing = (sid: string, targetScope = scope) => mounted.current && scopeRef.current === targetScope && currentIdRef.current === sid;
  const wsScopeKey = cur && props.projectId && !props.office ? `${scope}:${cur.id}` : "";
  const refreshWorkspaceChanges = (sid = cur?.id, targetScope = scope) => {
    if (!sid) return;
    const token = ++wsRequest.current;
    setWsState({ loading: true, error: null });
    void api.chatWorkspaceChanges(sid).then(result => {
      if (!viewing(sid, targetScope) || wsRequest.current !== token) return;
      setWsChanges(result && Array.isArray(result.files) ? result : null);
      setWsState({ loading: false, error: "无法读取工作区变更" });
    }).catch(() => {
      if (!viewing(sid, targetScope) || wsRequest.current !== token) return;
      setWsChanges(null);
      setWsState({ loading: false, error: "无法读取工作区变更" });
    });
  };
  useEffect(() => {
    ++wsRequest.current;
    setWsChanges(null);
    setWsState({ loading: Boolean(wsScopeKey), error: null });
    if (wsScopeKey) refreshWorkspaceChanges();
    return () => { ++wsRequest.current; };
  }, [wsScopeKey]);
  const rememberComposerSelection = (sid: string) => {
    const input = overlay.scopeRef.current?.querySelector<HTMLTextAreaElement>("textarea.chat-ta");
    if (!input || !input.getClientRects().length) return;
    approvalFocus.current.set(sid, { input, start: input.selectionStart, end: input.selectionEnd,
      direction: input.selectionDirection, scrollTop: input.scrollTop, focused: document.activeElement === input });
  };
  useLayoutEffect(() => {
    if (!cur?.id || props.visible === false) return;
    const saved = approvalFocus.current.get(cur.id);
    if (!saved) return;
    if (currentApproval) {
      if (saved.focused && (document.activeElement === saved.input || document.activeElement === document.body)) {
        overlay.scopeRef.current?.querySelector<HTMLElement>(".chat-composer-approval h3")?.focus({ preventScroll: true });
      }
      return;
    }
    approvalFocus.current.delete(cur.id);
    if (!saved.input.isConnected) return;
    saved.input.setSelectionRange(saved.start, saved.end, saved.direction);
    if (saved.focused && (document.activeElement === document.body || document.activeElement == null)) saved.input.focus({ preventScroll: true });
    saved.input.scrollTop = saved.scrollTop;
  }, [cur?.id, currentApproval?.requestId, props.visible]);
  const refreshSessionStats = async (sid: string, targetScope = scopeRef.current) => {
    const request = ++statsReq.current;
    try {
      const value = await api.chatSessionStats(sid);
      if (request === statsReq.current && viewing(sid, targetScope)) setStatsSnapshot(parseSessionStatsSnapshot(value, sid));
    } catch {
      if (request === statsReq.current && viewing(sid, targetScope)) setStatsSnapshot(null);
    }
  };
  useEffect(() => {
    ++statsReq.current;
    setStatsSnapshot(null);
    if (cur?.id) void refreshSessionStats(cur.id, scope);
    return () => { ++statsReq.current; };
  }, [cur?.id, scope]);
  /** 只读运行态横幅：随会话切换/运行状态变化刷新；失败即隐藏，不显示假成功。 */
  useEffect(() => {
    const sid = cur?.id ?? null;
    const request = ++actionReq.current;
    setActionStatus(null);
    if (!sid) return;
    void chatActionStatus(sid)
      .then(status => { if (request === actionReq.current && viewing(sid)) setActionStatus(status); })
      .catch(() => { if (request === actionReq.current) setActionStatus(null); });
    return () => { ++actionReq.current; };
  }, [cur?.id, scope, runningIds.length]);
  const curRt = cur ? getRuntime(cur.id) : null;
  // CR-215：任务→CLI 指定为当前会话内存状态（不落库、不改 runner/cliId/草稿/模型/权限，不跨重启恢复）。
  const taskCliStore = useRef(new Map<string, Record<string, string>>());
  const [, bumpTaskCli] = useState(0);
  const taskCliKey = cur?.id ?? `${scope}:new`;
  const taskCliAssignments = taskCliStore.current.get(taskCliKey) ?? EMPTY_TASK_CLI;
  const taskCliTasks: PlanItem[] = curRt ? [...curRt.plan.tasks.values(), ...curRt.plan.todos] : [];
  const taskCliTaskKey = taskCliTasks.map(task => task.id).join("\u0001");
  const assignTaskCli = (taskId: string, cliId: string | null) => {
    const stored = { ...(taskCliStore.current.get(taskCliKey) ?? {}) };
    if (cliId) stored[taskId] = cliId;
    else delete stored[taskId];
    if (Object.keys(stored).length) taskCliStore.current.set(taskCliKey, stored);
    else taskCliStore.current.delete(taskCliKey);
    bumpTaskCli(value => value + 1);
  };
  const openCliSettings = () => { window.dispatchEvent(new CustomEvent("app:open-settings", { detail: { tab: "sdk" } })); };
  // 任务从当前清单消失（投影变化或全部移除）时清理其指定；加载中的瞬时空清单不清理。
  useEffect(() => {
    const sid = cur?.id;
    const stored = sid ? taskCliStore.current.get(sid) : undefined;
    if (!sid || !stored) return;
    if (!taskCliTasks.length && msgs.length === 0) return;
    const valid = new Set(taskCliTasks.map(task => task.id));
    const kept = Object.fromEntries(Object.entries(stored).filter(([id]) => valid.has(id)));
    if (Object.keys(kept).length === Object.keys(stored).length) return;
    if (Object.keys(kept).length) taskCliStore.current.set(sid, kept);
    else taskCliStore.current.delete(sid);
    bumpTaskCli(value => value + 1);
  }, [cur?.id, taskCliTaskKey, msgs.length]);
  // 发送时按仍待处理任务的当前指定附加指令块；无有效指定时原样返回。
  const withTaskCliDirective = (text: string): string => {
    const sid = currentIdRef.current ?? curRef.current?.id ?? null;
    const runtime = sid ? getRuntime(sid) : null;
    if (!runtime) return text;
    const tasks = [...runtime.plan.tasks.values(), ...runtime.plan.todos];
    const assignments = taskCliStore.current.get(sid ?? "") ?? EMPTY_TASK_CLI;
    if (!tasks.length || !Object.keys(assignments).length) return text;
    const available = new Set(cliCands.map(candidate => candidate.id));
    const directive = buildTaskCliDirective(tasks, assignments, id => available.has(id));
    return directive ? `${text}\n\n${directive}` : text;
  };
  const taskCliLabel = (cliId: string) => cliCands.find(candidate => candidate.id === cliId)?.id ?? cliId;
  const running = !!cur && runningIds.includes(cur.id);
  const worktreeCreationFailed = worktreeStatus?.state === "planned" && worktreeFailureKey === worktreeKey && !running;
  // J08：working 绑定本轮发送代次；本轮已结算即收起，不等待后端彻底静止或 assistant 消息创建。
  const working = !!pendingFirst || running && !turns.current.get(cur?.id ?? "")?.finished;
  // BUG-024：线程恢复交给后端；历史会话始终允许编辑，实际发送失败时保留草稿。
  const composerLocked = cfgBusy || retiredSession;
  const executionLocked = !!pendingFirst || running || (cur ? hasBlockingChildren(cur.id) : false);

  // 清除会卸载 GoalBar 与 Confirm；等弹窗清理后仅恢复原会话的输入焦点。
  useEffect(() => {
    const request = composerFocusAfterClear.current;
    composerFocusAfterClear.current = null;
    if (!request || !visibleRef.current || !viewing(request.sid, request.scope)) return;
    overlay.scopeRef.current?.querySelector<HTMLTextAreaElement>("textarea.chat-ta")?.focus({ preventScroll: true });
  });

  /** STORY-011 AC-05 / AC-06：非空会话切 CLI → 确认后另建会话，保留原 CLI/模型配置与历史。 */
  const switchCliNewSession = async ({ cliId, sessionId }: { cliId: string; sessionId: string }) => {
    const meta = curRef.current;
    setCliSwitchTarget(null);
    if (meta?.id !== sessionId || cfgLock.current || sendLock.current || executionLocked || createPromise.current) return;
    cfgLock.current = true; setCfgBusy(true);
    try {
      await saveDraftNow();
      if (!viewing(sessionId) || await api.chatStatus(sessionId)) return;
      // CLI 有自己的权限档位，切换 CLI 的新会话沿用既有 CLI 默认行为。
      const readRevision = selectionFence.current.readRevision();
      const snapshot = await api.chatSessionCreate({
        runner: "cli",
        ordinaryDefaults: meta.sessionRole === "ordinary" && !meta.featureId,
        ...(props.projectId ? { projectId: props.projectId } : {}),
        ...(props.serverId ? { serverId: props.serverId } : {}),
        cliId,
        ...(meta.providerId ? { providerId: meta.providerId } : {}),
        ...(meta.modelId ? { modelId: meta.modelId } : {}),
        ...(meta.effort ? { effort: meta.effort } : {}),
        ...(meta.featureId ? { featureId: meta.featureId } : {}),
      });
      if (!mounted.current || scopeRef.current !== scope) return;
      const created = selectionFence.current.fromTitleRead(snapshot, readRevision);
      setSessions(prev => [created, ...prev.filter(s => s.id !== created.id)]);
      void loadSessionPage(sessionsPageRef.current.keyword, "first", scope);
      if (viewing(sessionId)) {
        ++loadSerial.current;
        setCurrent(created, drafts.get(`${scope}:${created.id}`) ?? created.draft ?? "");
        setMsgs(messageCache.current.get(created.id) ?? []);
      }
    } catch (e) { toast(String(e), "err"); }
    finally { cfgLock.current = false; setCfgBusy(false); }
  };

  const persistDraft = (sid: string, value: string) => {
    const prior = draftsPending.current.get(sid) ?? Promise.resolve();
    const next = prior.catch(() => {}).then(() => api.chatSessionUpdate({ id: sid, draft: value }));
    draftsPending.current.set(sid, next);
    return next.catch(() => {});
  };
  const saveDraftNow = (targetScope = scopeRef.current) => {
    if (draftTimer.current !== null) { window.clearTimeout(draftTimer.current); draftTimer.current = null; }
    const sid = currentIdRef.current;
    drafts.set(`${targetScope}:${sid ?? "new"}`, draftRef.current);
    return sid ? persistDraft(sid, draftRef.current) : Promise.resolve();
  };
  const fillProjectDraft = (draft: api.NewSessionDraft | null): api.NewSessionDraft => {
    const base = draft ?? { text: "", refs: [], atts: [], runner: null, cliId: null, providerId: null, modelId: null, effort: null, permissionId: null, revision: 0 };
    const runner: "cli" | "platform" = base.runner === "cli" || base.runner === "platform" ? base.runner : defaultRunner;
    const cliId = runner === "cli" ? base.cliId ?? null : null;
    const permissionId = base.permissionId ?? (runner === "platform" ? savedPlatformPermission ?? "limited" : savedCliPermissions[cliId ?? ""] ?? "default");
    return {
      text: typeof base.text === "string" ? base.text : "",
      refs: Array.isArray(base.refs) ? base.refs.map(item => ({ ...item })) : [],
      atts: Array.isArray(base.atts) ? base.atts.map(item => ({ ...item })) : [],
      runner,
      cliId,
      providerId: base.providerId ?? null,
      modelId: base.modelId ?? null,
      effort: base.effort ?? null,
      permissionId,
      revision: base.revision ?? 0,
    };
  };
  const getProjectDraft = (targetScope = scope): api.NewSessionDraft | null =>
    projectDraftRef.current?.scope === targetScope ? projectDraftRef.current.draft : null;
  const setProjectDraftValue = (draft: api.NewSessionDraft | null, targetScope = scope) => {
    const filled = draft ? fillProjectDraft(draft) : null;
    projectDraftRef.current = { scope: targetScope, draft: filled };
    setProjectDraftState(prev => ({ scope: targetScope, draft: filled }));
  };
  const hasDraftContent = (value: Pick<api.NewSessionDraft, "text" | "refs" | "atts"> | null | undefined) =>
    Boolean(value && (value.text.trim() || value.refs?.length || value.atts?.length));
  const currentDraftSnapshot = (targetScope = scope): api.NewSessionDraft | null => {
    if (!ordinaryProjectDraft) return null;
    const base = fillProjectDraft(getProjectDraft(targetScope));
    const extras = getComposerDraft(`${targetScope}:new`);
    return {
      ...base,
      text: draftRef.current,
      refs: extras.refs.map(item => ({ ...item })),
      atts: extras.atts.map(item => ({ ...item })),
    };
  };
  const cancelProjectDraftSave = () => {
    if (projectDraftTimer.current !== null) {
      window.clearTimeout(projectDraftTimer.current);
      projectDraftTimer.current = null;
    }
  };
  const persistProjectDraftNow = async (targetProjectId = props.projectId, targetScope = scope, submission?: api.NewSessionDraft): Promise<api.NewSessionDraft | null> => {
    if (!ordinaryProjectDraft || !targetProjectId || (!submission && firstSubmissions.current.has(targetScope))) return null;
    const payload = submission ?? currentDraftSnapshot(targetScope);
    if (!payload) return null;
    const run = async (): Promise<api.NewSessionDraft | null> => {
      try {
        // 同一保存链上可能已有防抖写入在途；只采用本地已确认的版本，不以无条件写入覆盖其他窗口。
        const expected = projectDraftRevisions.current.get(targetScope) ?? payload.revision;
        const saved = await api.chatNewDraftSave(targetProjectId, payload, expected);
        projectDraftRevisions.current.set(targetScope, saved?.revision ?? 0);
        if (projectIdRef.current === targetProjectId && scopeRef.current === targetScope && !firstSubmissions.current.has(targetScope)) {
          setProjectDraftValue(saved, targetScope);
          projectDraftErrorShown.current = false;
        }
        return saved;
      } catch (error) {
        if (submission) throw error;
        if (projectIdRef.current === targetProjectId && scopeRef.current === targetScope && !projectDraftErrorShown.current) {
          projectDraftErrorShown.current = true;
          toast(`项目草稿保存失败，当前输入仍保留：${sendFailureText(error)}`, "err");
        }
        return payload;
      }
    };
    const next = projectDraftSaveChain.current.catch(() => {}).then(run);
    projectDraftSaveChain.current = next.catch(() => {});
    return next;
  };
  const scheduleProjectDraftSave = () => {
    if (!ordinaryProjectDraft || firstSubmissions.current.has(scope)) return;
    cancelProjectDraftSave();
    projectDraftTimer.current = window.setTimeout(() => {
      projectDraftTimer.current = null;
      void persistProjectDraftNow();
    }, 600);
  };
  const updateDraftConfig = (patch: Partial<api.NewSessionDraft>) => {
    const base = fillProjectDraft(getProjectDraft());
    setProjectDraftValue({ ...base, ...patch }, scope);
    projectDraftTouched.current = true;
    scheduleProjectDraftSave();
  };
  const applyDraftView = (draft: api.NewSessionDraft | null, targetScope = scope, restored = false) => {
    const filled = fillProjectDraft(draft);
    setProjectDraftValue(filled, targetScope);
    setDraftRestored(restored && hasDraftContent(filled));
    setComposerDraft(`${targetScope}:new`, { refs: filled.refs.map(item => ({ ...item })), atts: filled.atts.map(item => ({ ...item })) });
    setCurrent(null, filled.text);
  };
  const onDraftChange = (value: string) => {
    setDraft(value); draftRef.current = value;
    const sid = currentIdRef.current;
    const key = `${scope}:${sid ?? "new"}`;
    drafts.set(key, value);
    draftVersions.set(key, (draftVersions.get(key) ?? 0) + 1);
    if (!sid && ordinaryProjectDraft) {
      projectDraftActive.current = true;
      projectDraftTouched.current = true;
      scheduleProjectDraftSave();
    }
    if (draftTimer.current !== null) window.clearTimeout(draftTimer.current);
    if (sid) draftTimer.current = window.setTimeout(() => {
      draftTimer.current = null;
      void persistDraft(sid, value); // 捕获 sid/value，不能读取其他会话的草稿
    }, 800);
  };
  /** 从真实队列镜像出可渲染行；sid 缺省取当前会话。 */
  const pendingQueueKey = (targetScope = scopeRef.current) => `${targetScope}:pending`;
  const syncQueue = (sid: string | null = currentIdRef.current) => {
    const rows = sid
      ? [...(queues.current.get(sid) ?? [])]
      : [...(queues.current.get(pendingQueueKey()) ?? [])];
    setQueueRows(rows.map(r => ({ ...r })));
    setQueued(rows.length);
  };
  const setCurrent = (meta: SessionMeta | null, value: string) => {
    const previousId = currentIdRef.current;
    if (previousId && previousId !== meta?.id) rememberComposerSelection(previousId);
    currentIdRef.current = meta?.id ?? null; curRef.current = meta;
    setCur(meta); setDraft(value); draftRef.current = value;
    syncQueue(meta?.id ?? null);
    setBgOpenId(null); setCliSwitchTarget(null); setGoalDraft(null); overlay.close(false);
  };
  const promotePendingQueue = (meta: SessionMeta, targetScope: string) => {
    const key = pendingQueueKey(targetScope);
    const pending = queues.current.get(key);
    if (!pending?.length) return;
    const runner = meta.runner ?? "cli";
    const permissionId = runner === "platform" ? platformSessionPermission(meta.permissionMode) : meta.permissionMode ?? "default";
    const promoted = pending.map(request => {
      if (request.draftAttempt && !request.draftAttempt.sessionId) {
        bindSendDraftAttempt(request.draftAttempt, meta.id, `${targetScope}:${meta.id}`);
      }
      return { ...request, sid: meta.id, model: meta.modelId, providerId: meta.providerId,
        effort: meta.effort, runner, cliId: meta.cliId ?? null, permissionId: permissionId ?? null };
    });
    queues.current.delete(key);
    queues.current.set(meta.id, [...(queues.current.get(meta.id) ?? []), ...promoted]);
    syncQueue(meta.id);
  };
  const mergeApprovalReceipt = (row: UiMessage, cached?: UiMessage): UiMessage => {
    if (!cached || row.kind !== "grokApproval" || !row.approvalRequest || !cached.approvalStatus) return row;
    if (cached.approvalStatus !== "pending" && (row.approvalStatus === "pending"
      || (row.approvalStatus === "unavailable" && cached.approvalStatus !== "ended"))) return cached;
    return row;
  };
  const filterSessions = (ss: SessionMeta[], project = props.projectId, server = props.serverId) => ss.filter(s =>
    project ? s.projectId === project && (!server || s.serverId === server) : server ? s.serverId === server : !s.projectId && !s.serverId
  );
  const syncMessages = (sid: string, snapshot: api.ChatMessage[]) => {
    const local = turns.current.get(sid);
    if (local?.unsaved) return local.msgs;
    const plan = emptyPlan();
    let ms: UiMessage[] = [];
    for (const row of snapshot) {
      const m = fromChatMessage(row);
      if (row.role === "system" && m.kind === "nativeSubagent") hydrateNativeSubagent(sid, row);
      if (m.role === "system" && m.kind === "planUpdate") {
        try { projectPlan(plan, { type: "planUpdate", items: JSON.parse(row.metaJson ?? "{}").items }); } catch { /* 无效快照不覆盖已有清单 */ }
        continue;
      }
      if (m.role === "user") projectPlan(plan, { type: "turn" });
      if (m.role === "tool_use" && m.toolId) projectPlan(plan, { type: "toolUse", toolId: m.toolId, name: m.toolName, inputJson: m.inputJson });
      if (m.role === "tool_result" && m.toolId) projectPlan(plan, { type: "toolResult", toolId: m.toolId, content: m.content, isError: m.isError });
      ms.push(m);
    }
    projectPlan(plan, { type: "turn" });
    getRuntime(sid).plan = plan;
    const cached = messageCache.current.get(sid) ?? [];
    const submitted = cached.find(row => row.role === "user" && row.submittedAt != null);
    if (submitted) ms = ms.map(row => row.id === submitted.id && row.role === "user" ? { ...row,
      content: submitted.content, refs: submitted.refs, attachments: submitted.attachments,
      submittedAt: submitted.submittedAt, submittedDurationMs: submitted.submittedDurationMs } : row);
    const priorApprovals = new Map(cached.filter(row => row.kind === "grokApproval").map(row => [row.id, row]));
    ms = ms.map(row => mergeApprovalReceipt(row, priorApprovals.get(row.id)));
    ms = ms.map(row => row.role === "subagent" && getRuntime(sid).subagents.some(agent => agent.id === row.producerId && !agent.hydrated)
      ? cached.find(prior => prior.id === row.id) ?? row : row);
    ms = retainSubagentMessages(ms, cached);
    ms = mergeMissingTerminalFailures(ms, cached);
    messageCache.current.set(sid, ms);
    const pairs: { toolId: string; name: string; isError: boolean; completed: boolean }[] = [];
    for (const m of ms) {
      if (m.role === "tool_use") pairs.push({ toolId: m.toolId ?? m.id, name: m.toolName ?? "工具", isError: false, completed: false });
      if (m.role === "tool_result") {
        const hit = [...pairs].reverse().find(p => p.toolId === m.toolId && !p.completed);
        if (hit) { hit.completed = true; hit.isError = m.isError; }
        else pairs.push({ toolId: m.toolId ?? m.id, name: "来源调用未记录", isError: m.isError, completed: true });
      }
    }
    rebuildStepsFromPairs(sid, pairs);
    const known = ms.some(m => m.usage);
    const withUsage = ms.filter(m => m.usage);
    const lastUsage = withUsage.length ? withUsage[withUsage.length - 1].usage : null;
    hydrateUsage(
      sid,
      withUsage.reduce((n, m) => n + (m.usage?.input ?? 0), 0),
      withUsage.reduce((n, m) => n + (m.usage?.output ?? 0), 0),
      known,
      undefined,
      // CR-068 J10：历史恢复的当前窗口取最近一条带 usage 的消息；0/未上报保持未知，不填 0。
      lastUsage && lastUsage.input > 0 ? lastUsage.input : null,
    );
    bumpRt();
    return ms;
  };
  const hasUnread = (value: string | null | undefined) => {
    const text = (value ?? "").trim().toLowerCase();
    return Boolean(text && text !== "none");
  };
  const markRead = async (meta: SessionMeta, targetScope = scope) => {
    if (!hasUnread(meta.unread) || !visibleRef.current || !viewing(meta.id, targetScope)) return;
    try {
      await api.chatSessionUpdate({ id: meta.id, unread: "" });
      if (mounted.current && scopeRef.current === targetScope) {
        setSessions(prev => prev.map(s => s.id === meta.id ? { ...s, unread: null } : s));
        setCur(prev => prev?.id === meta.id ? { ...prev, unread: null } : prev);
      }
      setStatus(meta.id, "read");
      notifyChatSessionsChanged({ projectId: meta.projectId ?? props.projectId, sessionId: meta.id, read: true });
    } catch { /* 后端仍保留未读，不假装已读 */ }
  };
  const openSession = async (meta: SessionMeta, automaticIntent?: number, titleReadRevision?: number) => {
    const fence = selectionFence.current;
    const readRevision = titleReadRevision ?? fence.readRevision();
    if (automaticIntent !== undefined && !fence.autoSelects(automaticIntent, currentIdRef.current, !!createPromise.current)) return;
    const intent = automaticIntent ?? fence.begin();
    const targetScope = scope, token = ++loadSerial.current;
    const accepts = () => mounted.current && scopeRef.current === targetScope && token === loadSerial.current && fence.accepts(intent)
      && (automaticIntent === undefined || fence.autoSelects(intent, currentIdRef.current, !!createPromise.current));
    const gen = getRuntime(meta.id).generation;
    const immediateRead = automaticIntent === undefined && visibleRef.current && hasUnread(meta.unread);
    const previousUnread = meta.unread ?? null;
    const readState = { cleared: false, failed: false };
    if (immediateRead) {
      readState.cleared = true;
      setSessions(prev => prev.map(s => s.id === meta.id ? { ...s, unread: null } : s));
      setCur(prev => prev?.id === meta.id ? { ...prev, unread: null } : prev);
      void api.chatSessionUpdate({ id: meta.id, unread: "" }).then(() => {
        setStatus(meta.id, "read");
        notifyChatSessionsChanged({ projectId: meta.projectId ?? props.projectId, sessionId: meta.id, read: true });
      }).catch(() => {
        readState.failed = true;
        if (mounted.current && scopeRef.current === targetScope) {
          setSessions(prev => prev.map(s => (s.id === meta.id && !hasUnread(s.unread) ? { ...s, unread: previousUnread } : s)));
          setCur(prev => (prev?.id === meta.id && !hasUnread(prev.unread) ? { ...prev, unread: previousUnread } : prev));
        }
        notifyChatSessionsChanged({ projectId: meta.projectId ?? props.projectId, sessionId: meta.id, unread: previousUnread });
      });
    }
    try {
      if (ordinaryProjectDraft && projectDraftActive.current) {
        cancelProjectDraftSave();
        await persistProjectDraftNow(props.projectId, targetScope);
        if (scopeRef.current !== targetScope || token !== loadSerial.current) return;
      }
      const page = await loadChatMessagesInitial(meta.id, 100, 65536);
      if (!accepts()) return;
      const ms = page.items;
      rawMessageCache.current.set(meta.id, ms);
      setOlderCursors(prev => ({
        ...prev,
        [meta.id]: page.hasMore && page.nextBeforeCreatedAt != null && page.nextBeforeRowId != null
          ? { beforeCreatedAt: page.nextBeforeCreatedAt, beforeRowId: page.nextBeforeRowId }
          : null,
      }));
      void saveDraftNow(targetScope);
      if (ordinaryProjectDraft && projectDraftActive.current) {
        projectDraftActive.current = false;
        setDraftRestored(false);
        cancelProjectDraftSave();
      }
      const baseMeta = fence.fromTitleRead(meta, readRevision);
      const selectedMeta = readState.cleared && !readState.failed ? { ...baseMeta, unread: null } : baseMeta;
      setCurrent(selectedMeta, drafts.get(`${targetScope}:${meta.id}`) ?? meta.draft ?? "");
      const local = turns.current.get(meta.id);
      if (local && (!local.finished || local.unsaved)) setMsgs(local.msgs);
      else if (getRuntime(meta.id).generation !== gen) setMsgs(messageCache.current.get(meta.id) ?? []);
      else setMsgs(syncMessages(meta.id, ms));
      if (props.projectId && !props.office) {
        void safeListCheckpoints(meta.id).then(list => { if (viewing(meta.id, targetScope)) setCheckpoints(list); });
      } else {
        setCheckpoints([]);
        setWsChanges(null);
      }
      const active = await api.chatStatus(meta.id);
      if (!viewing(meta.id, targetScope) || token !== loadSerial.current) return;
      if (active) setRunningIds(prev => prev.includes(meta.id) ? prev : [...prev, meta.id]);
      else setRunningIds(prev => prev.filter(id => id !== meta.id));
      if (!readState.cleared) await markRead(meta, targetScope);
      bumpRt();
    } catch (e) { if (accepts() || viewing(meta.id, targetScope) && token === loadSerial.current) toast(String(e), "err"); }
  };
  const createSession = (preserveNewDraft = false, featureId?: string | null, movingDraft?: SendDraftAttempt): Promise<SessionMeta> => {
    if (createPromise.current) return createPromise.current;
    const targetScope = scope;
    const intent = selectionFence.current.begin();
    ++loadSerial.current; // A new user intent invalidates an older automatic/history open immediately.
    const previous = curRef.current;
    const selection = preserveNewDraft && !previous ? draftRuntime : null;
    const runner = selection?.runner ?? defaultRunner;
    const cliId = selection?.runner === "cli" ? selection.cliId : runner === "cli" ? previous?.cliId ?? cliCands[0]?.id : undefined;
    const args: Parameters<typeof api.chatSessionCreate>[0] = {
      ...(props.projectId ? { projectId: props.projectId } : {}), ...(props.serverId ? { serverId: props.serverId } : {}),
      ...(cliId ? { cliId } : {}),
      ...(featureId && previous?.providerId ? { providerId: previous.providerId } : {}),
      ...(featureId && previous?.modelId ? { modelId: previous.modelId } : {}),
      ...(featureId && previous?.effort ? { effort: previous.effort } : {}),
      ordinaryDefaults: !featureId,
      ...(featureId ? { featureId } : {}),
      ...(runner === "platform" && platformPermission ? { permissionId: previous ? "limited" : platformPermission } : {}),
      runner,
    };
    const work = (async () => {
      await saveDraftNow(); // 新会话也必须先保存旧会话，包含空草稿
      const readRevision = selectionFence.current.readRevision();
      const snapshot = await api.chatSessionCreate(args);
      const meta = selectionFence.current.fromTitleRead(snapshot, readRevision);
      selectionFence.current.confirm(meta);
      notifyChatSessionsChanged({ projectId: props.projectId, sessionId: meta.id });
      if (mounted.current && scopeRef.current === targetScope && selectionFence.current.accepts(intent)) {
        // Reusing the same draft refreshes acknowledged metadata without rebuilding its composer.
        if (currentIdRef.current === meta.id) {
          curRef.current = meta;
          updateSessionRow(meta, targetScope);
          return meta;
        }
        ++loadSerial.current;
        setSessions(prev => [meta, ...prev.filter(s => s.id !== meta.id)]);
        void loadSessionPage(sessionsPageRef.current.keyword, "first", targetScope);
        let pendingDraft = drafts.get(`${targetScope}:${meta.id}`) ?? meta.draft ?? "";
        if (!previous && preserveNewDraft) {
          const newDraftKey = `${targetScope}:new`;
          pendingDraft = movingDraft?.draftKey === newDraftKey ? drafts.get(newDraftKey) ?? "" : pendingDraft || drafts.get(newDraftKey) || "";
          const sessionDraftKey = `${targetScope}:${meta.id}`;
          migrateComposerDraft(newDraftKey, sessionDraftKey);
          draftVersions.set(sessionDraftKey, draftVersions.get(newDraftKey) ?? 0);
          drafts.delete(newDraftKey);
          drafts.set(sessionDraftKey, pendingDraft);
          void persistDraft(meta.id, pendingDraft);
        }
        setCurrent(meta, pendingDraft); setMsgs(messageCache.current.get(meta.id) ?? []);
        promotePendingQueue(meta, targetScope);
      }
      return meta;
    })();
    createPromise.current = work;
    void work.finally(() => { if (createPromise.current === work) createPromise.current = null; }).catch(() => {});
    return work;
  };
  const enterDraft = async () => {
    if (!ordinaryProjectDraft) return;
    if (!curRef.current && projectDraftActive.current) return;
    const targetScope = scope;
    const intent = selectionFence.current.begin();
    ++loadSerial.current;
    await saveDraftNow();
    if (scopeRef.current !== targetScope || !selectionFence.current.accepts(intent)) return;
    const first = firstSubmissions.current.get(targetScope);
    if (first) {
      first.intent = intent;
      projectDraftActive.current = true;
      setCurrent(null, drafts.get(`${scope}:new`) ?? "");
      setMsgs([]);
      return;
    }
    if (!projectDraftLoaded.current && props.projectId) {
      try {
        const fetched = await api.chatNewDraftGet(props.projectId);
        if (scopeRef.current === targetScope && fetched) setProjectDraftValue(fetched, targetScope);
      } catch { /* 保留当前输入，保存失败时再提示 */ }
      projectDraftLoaded.current = true;
      if (scopeRef.current !== targetScope) return;
    }
    const filled = fillProjectDraft(getProjectDraft(targetScope));
    projectDraftActive.current = true;
    projectDraftTouched.current = false;
    applyDraftView(filled, targetScope, hasDraftContent(filled));
  };

  interface DraftSendConfig {
    runner: "cli" | "platform";
    cliId: string | null;
    providerId: string | null;
    modelId: string | null;
    effort: string | null;
    permissionId: string | null;
  }
  const resolveDraftSendConfig = (): DraftSendConfig => {
    const base = fillProjectDraft(getProjectDraft());
    const runner: "cli" | "platform" = base.runner === "cli" || base.runner === "platform" ? base.runner : defaultRunner;
    const cliId = runner === "cli" ? base.cliId ?? cliCands[0]?.id ?? null : null;
    const candidates = compatibleModels(models, cliId, runner, base.providerId && base.modelId ? { providerId: base.providerId, modelId: base.modelId } : lastModel ?? undefined);
    let providerId = base.providerId ?? null;
    let modelId = base.modelId ?? null;
    let effort = base.effort ?? null;
    if (!providerId || !modelId) {
      const fallback = lastModel ?? (candidates[0] ? { providerId: candidates[0].providerId, modelId: candidates[0].modelId, effort: candidates[0].defaultEffort ?? null } : null);
      if (fallback) {
        providerId = fallback.providerId;
        modelId = fallback.modelId;
        effort = effort ?? fallback.effort ?? null;
      }
    }
    const matched = candidates.find(m => m.providerId === providerId && m.modelId === modelId);
    if (matched && (!effort || !effectiveEfforts(matched.efforts).includes(effort))) {
      effort = matched.defaultEffort ?? effectiveEfforts(matched.efforts)[0] ?? null;
    }
    const permissionId = base.permissionId ?? (runner === "platform" ? savedPlatformPermission ?? "limited" : savedCliPermissions[cliId ?? ""] ?? "default");
    return { runner, cliId, providerId, modelId, effort, permissionId };
  };
  const validateDraftSendConfig = (cfg: DraftSendConfig): string | null => {
    if (cfg.runner !== "platform" && (!cfg.cliId || !cliCands.some(c => c.id === cfg.cliId))) {
      return "CLI 未配置或已失效，请重新选择已安装且启用的 CLI";
    }
    const model = compatibleModels(models, cfg.cliId, cfg.runner, { providerId: cfg.providerId, modelId: cfg.modelId })
      .find(m => m.providerId === cfg.providerId && m.modelId === cfg.modelId);
    if ((cfg.runner === "platform" || cfg.modelId) && !model) {
      return "会话模型未配置或已失效，请重新选择可用模型，草稿已保留";
    }
    if (model && Object.keys(model.efforts).length > 0 && effectiveEfforts(model.efforts).length === 0) {
      return "该模型没有可用的思考档位，请重新选择模型，草稿已保留";
    }
    if (model && cfg.effort && !effectiveEfforts(model.efforts).includes(cfg.effort)) {
      return "思考档位已失效，请在模型浮层重新选择";
    }
    const permissionId = cfg.runner === "platform" ? platformPermissionChoice(cfg.permissionId ?? "limited") : cfg.permissionId ?? "default";
    if (permissionId === null || (cfg.runner === "cli" && !permissionOptions(cfg.cliId ?? "").some(o => o.id === permissionId && o.enabled))) {
      return "请选择当前运行时支持的权限，草稿已保留";
    }
    return null;
  };
  const createSessionFromDraft = async (cfg: DraftSendConfig, expectedRevision: number): Promise<SessionMeta> => {
    const targetProject = props.projectId;
    if (!targetProject) throw new Error("缺少项目，无法新建会话");
    const readRevision = selectionFence.current.readRevision();
    const snapshot = await api.chatSessionPromoteDraft({
      projectId: targetProject, expectedRevision, ...cfg,
    });
    projectDraftRevisions.current.set(scope, 0);
    const meta = selectionFence.current.fromTitleRead(snapshot, readRevision);
    selectionFence.current.confirm(meta);
    return meta;
  };
  const [goalDraft, setGoalDraft] = useState<string | null>(null);
  const createGoal = async (text: string) => {
    const objective = text.trim();
    if (!objective) return;
    try {
      const meta = curRef.current ?? await createSession(true, props.featureTarget?.featureId);
      setGoal(meta.id, objective);
      if (viewing(meta.id)) { setGoalDraft(null); bumpRt(); }
    } catch (error) {
      if (mounted.current && scopeRef.current === scope) setGoalDraft(objective);
      toast(String(error), "err");
    }
  };
  const newSession = () => {
    if (!ordinaryProjectDraft) {
      void createSession(false, props.featureTarget?.featureId).catch(e => toast(String(e), "err"));
      return;
    }
    void enterDraft();
  };
  const deleteSession = async (id: string) => {
    try { await api.chatSessionDelete(id); }
    catch (e) { toast(String(e), "err"); return; }
    notifyChatSessionsChanged({ projectId: props.projectId, sessionId: id, deleted: true });
    turns.current.delete(id); queues.current.delete(id); messageCache.current.delete(id); approvalFocus.current.delete(id); dropRuntime(id); dropLiveStats(id);
    drafts.delete(`${scope}:${id}`);
    clearComposerDraft(`${scope}:${id}`);
    const wasListed = sessions.some(s => s.id === id);
    const rest = sessions.filter(s => s.id !== id);
    setSessions(rest); setRunningIds(prev => prev.filter(x => x !== id));
    // 搜索态只对命中项扣减；非搜索态删除钉住行（不在 items）也要扣减总数。
    setSessionsPage(prev => (wasListed || !prev.keyword ? { ...prev, total: Math.max(0, prev.total - 1) } : prev));
    if (currentIdRef.current === id) {
      setCurrent(null, ""); setMsgs([]);
      if (rest[0]) void openSession(rest[0]);
    }
  };
  /** CR-211：同步已加载会话列表的后端运行态；关闭项目 Tab 卸载后重开可即时接回所有仍在后台执行的会话。 */
  const runningIdsRef = useRef<string[]>([]);
  runningIdsRef.current = runningIds;
  const syncRunningStatuses = (items: SessionMeta[], targetScope: string, requestEpoch?: number) => {
    const ids = [...new Set(items.map(s => s.id))];
    if (!ids.length) return;
    void Promise.all(ids.map(async sid => [sid, await api.chatStatus(sid).catch(() => false)] as const)).then(entries => {
      if (!mounted.current || scopeRef.current !== targetScope) return;
      if (requestEpoch !== undefined && epoch.current !== requestEpoch) return;
      const checked = new Map(entries);
      const prevSet = new Set(runningIdsRef.current);
      const justFinished: string[] = [];
      for (const [sid, active] of checked) {
        const local = turns.current.get(sid);
        if (local && !local.finished) continue;
        if (!active && prevSet.has(sid)) justFinished.push(sid);
      }
      setRunningIds(prev => {
        const next = new Set(prev);
        for (const [sid, active] of checked) {
          const local = turns.current.get(sid);
          if (local && !local.finished) { next.add(sid); continue; }
          if (active) next.add(sid);
          else next.delete(sid);
        }
        const result = [...next];
        return result.length === prev.length && result.every((id, i) => prev[i] === id) ? prev : result;
      });
      // 若本次同步发现了原本运行中、现已结束的当前查看会话，补拉一次终态消息与统计，避免与轮询错开而漏掉最后回复。
      for (const sid of justFinished) {
        if (!viewing(sid, targetScope)) continue;
        void api.chatMessages(sid).then(finalSnapshot => {
          if (!mounted.current || scopeRef.current !== targetScope || !viewing(sid, targetScope)) return;
          rawMessageCache.current.set(sid, finalSnapshot);
          let finalRows = syncMessages(sid, finalSnapshot);
          if (finalRows.some(row => row.approvalStatus === "pending")) {
            finalRows = finalRows.map(row => row.approvalStatus === "pending" ? { ...row, approvalStatus: "ended" as const } : row);
            messageCache.current.set(sid, finalRows);
          }
          setMsgs(finalRows);
          void refreshSessionStats(sid, targetScope);
        }).catch(() => {});
      }
    });
  };
  const excludePendingFirst = (page: api.SessionPage, targetScope: string) => {
    const pendingId = firstSubmissions.current.get(targetScope)?.meta?.id;
    if (!pendingId || !page.items.some(row => row.id === pendingId)) return page;
    return { ...page, items: page.items.filter(row => row.id !== pendingId), total: Math.max(0, page.total - 1) };
  };
  /** CR-063：应用一页结果，替换已加载主体。 */
  const applySessionPage = (page: api.SessionPage, keyword: string, targetScope: string, readRevision: number) => {
    if (!mounted.current || scopeRef.current !== targetScope) return;
    page = excludePendingFirst(page, targetScope);
    const items = page.items.map(meta => selectionFence.current.fromRead(meta, readRevision));
    setSessions(items);
    setSessionsPage({
      scopeKey: `${props.projectId ?? ""}|${props.serverId ?? ""}`,
      total: page.total, hasMore: page.hasMore, cursor: page.nextCursor, keyword, loading: "idle", error: null,
    });
    setCur(prev => (prev ? items.find(s => s.id === prev.id) ?? prev : prev));
    const current = items.find(s => s.id === currentIdRef.current);
    if (current) void markRead(current, targetScope);
    // 列表同步后端运行态；仅新增或更新非当前正被轮询中的项，避免重置刚完成会话的终态刷新。
    syncRunningStatuses(items, targetScope);
  };

  /** CR-063：取值一页（首批或搜索首查）；keyword 为空即全部分批浏览。 */
  const loadSessionPage = async (keyword: string, mode: "first" | "search", targetScope = scope) => {
    const req = ++sessionsReq.current;
    const readRevision = selectionFence.current.readRevision();
    const trimmed = keyword.trim();
    setSessionsPage(prev => ({ ...prev, keyword: trimmed, loading: mode === "search" ? "search" : "first", error: null }));
    try {
      const page = await api.chatSessionsPage({
        ...(props.projectId ? { projectId: props.projectId } : {}),
        ...(props.serverId ? { serverId: props.serverId } : {}),
        ...(trimmed ? { keyword: trimmed } : {}),
        limit: SESSION_PAGE_SIZE,
      });
      if (req !== sessionsReq.current) return;
      applySessionPage(page, trimmed, targetScope, readRevision);
    } catch (e) {
      if (req !== sessionsReq.current) return;
      setSessionsPage(prev => ({ ...prev, loading: "idle", error: String(e) }));
    }
  };

  /** CR-063：追加下一页；按 id 去重，避免键集边界重复。 */
  const loadMoreSessions = async () => {
    const page = sessionsPageRef.current;
    if (page.loading !== "idle" || !page.hasMore || !page.cursor) return;
    const req = ++sessionsReq.current;
    const readRevision = selectionFence.current.readRevision();
    setSessionsPage(prev => ({ ...prev, loading: "more", error: null }));
    try {
      const next = await api.chatSessionsPage({
        ...(props.projectId ? { projectId: props.projectId } : {}),
        ...(props.serverId ? { serverId: props.serverId } : {}),
        ...(page.keyword ? { keyword: page.keyword } : {}),
        cursorPinnedAt: page.cursor.pinnedAt,
        cursorUpdatedAt: page.cursor.updatedAt,
        cursorId: page.cursor.id,
        limit: SESSION_PAGE_SIZE,
      });
      if (req !== sessionsReq.current) return;
      setSessions(prev => {
        const seen = new Set(prev.map(s => s.id));
        return [...prev, ...next.items.filter(s => !seen.has(s.id)).map(meta => selectionFence.current.fromRead(meta, readRevision))];
      });
      setSessionsPage(prev => ({ ...prev, total: next.total, hasMore: next.hasMore, cursor: next.nextCursor, loading: "idle" }));
      syncRunningStatuses(next.items, scope);
    } catch (e) {
      if (req !== sessionsReq.current) return;
      setSessionsPage(prev => ({ ...prev, loading: "idle", error: String(e) }));
    }
  };

  /** CR-063：搜索当前作用域全部会话标题。 */
  const searchSessions = (keyword: string) => {
    if (!keyword.trim()) { void loadSessionPage("", "first"); return; }
    void loadSessionPage(keyword, "search");
  };
  /** CR-063：「全部」/清除搜索：回到第 1 页按 20 条浏览。 */
  const showAllSessions = () => { void loadSessionPage("", "first"); };
  /** CR-063：失败重试；已有分页进度时继续追加，否则重取首页。 */
  const retrySessions = () => {
    const page = sessionsPageRef.current;
    if (page.hasMore && page.cursor) void loadMoreSessions();
    else void loadSessionPage(page.keyword, page.keyword ? "search" : "first");
  };

  /** CR-063：只更新单行，不重置分页（发送/标题/未读变化）。 */
  const updateSessionRow = (meta: Pick<SessionMeta, "id"> & Partial<SessionMeta>, targetScope = scope) => {
    if (!mounted.current || scopeRef.current !== targetScope) return;
    setSessions(prev => prev.map(s => (s.id === meta.id ? { ...s, ...meta } : s)));
    setCur(prev => (prev?.id === meta.id ? { ...prev, ...meta } : prev));
  };

  /* CR-196：工作区「在项目中打开」的会话选择意图；项目窗口 ChatPanel 挂载或收到事件后消费。
     外部归档/删除/恢复导致的会话集合变化也在这里同步重读列表。 */
  const openSessionRef = useRef(openSession);
  openSessionRef.current = openSession;
  const reloadSessionPageRef = useRef(loadSessionPage);
  reloadSessionPageRef.current = loadSessionPage;
  useEffect(() => {
    const tryOpen = () => {
      const projectId = props.projectId;
      if (!projectId) return;
      const id = takeOpenSessionIntent(projectId);
      if (!id) return;
      void api.chatSessionGet(id).then(meta => {
        if (mounted.current && scopeRef.current === scope && inSessionScope(meta, projectId, props.serverId)) void openSessionRef.current(meta);
      }).catch(() => {});
    };
    tryOpen();
    window.addEventListener(OPEN_SESSION_INTENT_EVENT, tryOpen);
    return () => window.removeEventListener(OPEN_SESSION_INTENT_EVENT, tryOpen);
  }, [scope, props.projectId, props.serverId]);
  useEffect(() => {
    return onChatSessionsChanged((detail) => {
      if (detail.projectId && detail.projectId !== props.projectId) return;
      const readOnlySync = Boolean(
        detail.sessionId
        && (detail.read || detail.unread !== undefined)
        && !detail.archived
        && !detail.deleted
        && !detail.restored
        && typeof detail.title !== "string",
      );
      if (readOnlySync && detail.sessionId) {
        const sid = detail.sessionId;
        const nextUnread = detail.read ? null : (detail.unread ?? null);
        setSessions(prev => prev.map(s => (s.id === sid ? { ...s, unread: nextUnread } : s)));
        setCur(prev => (prev?.id === sid ? { ...prev, unread: nextUnread } : prev));
        return;
      }
      if (detail.sessionId && typeof detail.title === "string") {
        const sid = detail.sessionId, title = detail.title;
        setSessions(prev => prev.map(s => (s.id === sid ? { ...s, title } : s)));
        setCur(prev => (prev?.id === sid ? { ...prev, title } : prev));
      }
      const droppedId = detail.sessionId && (detail.archived || detail.deleted) && currentIdRef.current === detail.sessionId ? detail.sessionId : null;
      if (droppedId) {
        ++loadSerial.current;
        turns.current.delete(droppedId); queues.current.delete(droppedId); messageCache.current.delete(droppedId); approvalFocus.current.delete(droppedId);
        dropRuntime(droppedId); dropLiveStats(droppedId);
        setCurrent(null, ""); setMsgs([]);
        setRunningIds(prev => prev.filter(x => x !== droppedId));
      }
      const targetScope = scope;
      void reloadSessionPageRef.current(sessionsPageRef.current.keyword, "first", targetScope).then(async () => {
        if (!droppedId || scopeRef.current !== targetScope) return;
        try {
          const page = await api.chatSessionsPage({
            ...(props.projectId ? { projectId: props.projectId } : {}),
            ...(props.serverId ? { serverId: props.serverId } : {}),
            limit: 1,
          });
          if (scopeRef.current === targetScope && page.items[0]) void openSessionRef.current(page.items[0]);
        } catch { /* 列表刷新失败时保留空态，不伪造会话 */ }
      });
    });
  }, [scope, props.projectId, props.serverId]);

  useEffect(() => {
    let disposed = false;
    let unlisten: (() => void) | undefined;
    void listen<string[]>("chat-history-titles-saved", ({ payload }) => {
      if (!disposed) setBackfilledTitles(previous => new Set([...previous, ...payload]));
    }).then(stop => {
      if (disposed) { stop(); return; }
      unlisten = stop;
      // 订阅建立前已提交的批次可能没有通知，重新核对正在显示的占位行。
      historyTitlesReady.current = false;
      setBackfilledTitles(previous => new Set(previous));
    }).catch(() => { /* 重新读取列表时仍取得已持久化标题。 */ });
    return () => { disposed = true; unlisten?.(); };
  }, []);

  useEffect(() => {
    let disposed = false;
    let unlisten: (() => void) | undefined;
    void listen<{ sessionId: string }>("chat-session-title-generated", ({ payload }) => {
      if (disposed || typeof payload?.sessionId !== "string") return;
      const sid = payload.sessionId;
      sidecarTitles.current.add(sid);
      const targetScope = scopeRef.current;
      const version = manualTitleVersions.current.get(sid);
      void readSessionSnapshot(sid).then(({ meta, readRevision }) => {
        if (disposed || !mounted.current || scopeRef.current !== targetScope || manualTitleVersions.current.get(sid) !== version) return;
        const { title } = selectionFence.current.fromTitleRead(meta, readRevision);
        selectionFence.current.confirmTitle(sid, title);
        updateSessionRow({ id: sid, title }, targetScope);
      }).catch(() => {});
    }).then(stop => { if (disposed) stop(); else unlisten = stop; }).catch(() => {});
    return () => { disposed = true; unlisten?.(); };
  }, []);

  useEffect(() => {
    const initial = !historyTitlesReady.current;
    const visible = [...new Map([...sessions, ...(cur ? [cur] : [])].map(row => [row.id, row])).values()];
    const pending = visible.filter(row => row.title === "新会话" || row.title === "待生成任务标题")
      .filter(row => initial || backfilledTitles.has(row.id));
    if (visible.length) historyTitlesReady.current = true;
    if (!pending.length) return;
    if (pending.some(row => backfilledTitles.has(row.id))) {
      setBackfilledTitles(previous => {
        const next = new Set(previous);
        for (const row of pending) next.delete(row.id);
        return next;
      });
    }
    for (const row of pending) {
      const version = manualTitleVersions.current.get(row.id);
      void readSessionSnapshot(row.id).then(({ meta, readRevision }) => {
        if (!mounted.current || scopeRef.current !== scope || manualTitleVersions.current.get(row.id) !== version) return;
        const { title } = selectionFence.current.fromTitleRead(meta, readRevision);
        if (title === row.title) return;
        selectionFence.current.confirmTitle(row.id, title);
        updateSessionRow({ id: row.id, title }, scope);
      }).catch(() => { /* 分页或切回会话后可重新读取。 */ });
    }
  }, [backfilledTitles, sessions, cur?.id, cur?.title, scope]);

  /** CR-063：新建会话插入列表；搜索态仅当命中关键词时插入并计数。 */
  const insertSessionRow = (meta: SessionMeta) => {
    const page = sessionsPageRef.current;
    const hit = !page.keyword || meta.title.toLowerCase().includes(page.keyword.toLowerCase());
    if (!hit) return;
    setSessions(prev => [meta, ...prev.filter(s => s.id !== meta.id)]);
    setSessionsPage(prev => ({ ...prev, total: prev.total + 1 }));
  };

  /** CR-065：复制会话 ID。 */
  const copySessionId = async (s: SessionMeta) => {
    const ok = await copyText(s.id);
    toast(ok ? "已复制会话 ID" : "复制失败，请手动复制", ok ? undefined : "err");
  };

  /** CR-065：分叉会话；新会话插入列表并切换过去。 */
  const forkSession = async (s: SessionMeta) => {
    try {
      const meta = await api.chatSessionFork(s.id);
      insertSessionRow(meta);
      await openSession(meta);
      toast("已分叉会话，上下文已保留");
    } catch (e) { toast(String(e), "err"); }
  };

  /** CR-065：置顶/取消置顶；重取首页保证排序与游标一致。 */
  const pinSession = async (s: SessionMeta) => {
    const next = !((s.pinnedAt ?? 0) > 0);
    try {
      await api.chatSessionPin(s.id, next);
      toast(next ? "已置顶会话" : "已取消置顶");
      const page = sessionsPageRef.current;
      await loadSessionPage(page.keyword, page.keyword ? "search" : "first");
    } catch (e) { toast(String(e), "err"); }
  };

  /** CR-065：重命名（原位编辑提交）；空标题拒绝。 */
  const renameSession = async (s: SessionMeta, title: string) => {
    const next = title.trim();
    if (!next) { toast("标题不能为空", "warn"); return; }
    const targetScope = scope;
    const version = (manualTitleVersions.current.get(s.id) ?? 0) + 1;
    manualTitleVersions.current.set(s.id, version);
    try {
      await api.chatSessionUpdate({ id: s.id, title: next });
      if (manualTitleVersions.current.get(s.id) !== version) return;
      // 也让手动保存途中启动的摘要失效，避免它的旧回执在保存完成后覆盖标题。
      manualTitleVersions.current.set(s.id, version + 1);
      selectionFence.current.confirmTitle(s.id, next);
      updateSessionRow({ id: s.id, title: next }, targetScope);
    } catch (e) { toast(String(e), "err"); }
  };

  /* FEAT-021 / CR-074：只有列表快照改变才发布，父布局重绘不产生发布环；
     动作身份稳定，但调用始终读取本次render的闭包（包含最新scope/featureTarget）。 */
  const onControllerRef = useRef(props.onController);
  onControllerRef.current = props.onController;
  type ControllerActions = Pick<ChatController, "openSession" | "newSession" | "loadMore" | "search" | "showAll" | "retry" | "remove" | "copyId" | "fork" | "pin" | "rename">;
  const latestActions: ControllerActions = {
    openSession: meta => { void openSession(meta); }, newSession,
    loadMore: () => { void loadMoreSessions(); }, search: searchSessions,
    showAll: showAllSessions, retry: retrySessions,
    remove: id => { void deleteSession(id); }, copyId: meta => { void copySessionId(meta); },
    fork: meta => { void forkSession(meta); }, pin: meta => { void pinSession(meta); },
    rename: (meta, title) => { void renameSession(meta, title); },
  };
  const controllerActionsRef = useRef(latestActions);
  controllerActionsRef.current = latestActions;
  const stableActions = useMemo<ControllerActions>(() => ({
    openSession: meta => controllerActionsRef.current.openSession(meta),
    newSession: () => controllerActionsRef.current.newSession(),
    loadMore: () => controllerActionsRef.current.loadMore(),
    search: keyword => controllerActionsRef.current.search(keyword),
    showAll: () => controllerActionsRef.current.showAll(),
    retry: () => controllerActionsRef.current.retry(),
    remove: id => controllerActionsRef.current.remove(id),
    copyId: meta => controllerActionsRef.current.copyId(meta),
    fork: meta => controllerActionsRef.current.fork(meta),
    pin: meta => controllerActionsRef.current.pin(meta),
    rename: (meta, title) => controllerActionsRef.current.rename(meta, title),
  }), []);
  const [draftExtrasTick, setDraftExtrasTick] = useState(0);
  const draftHasContent = useMemo(() => {
    if (!ordinaryProjectDraft || cur) return false;
    return Boolean(draft.trim() || hasComposerDraftExtras(`${scope}:new`));
  }, [ordinaryProjectDraft, cur, draft, scope, draftExtrasTick]);
  const controller = useMemo<ChatController>(() => {
    const emptyProjectDraftView = ordinaryProjectDraft && !cur && sessionsPage.loading !== "first" && sessions.length === 0;
    return {
      sessions, currentId: cur?.id ?? null, draftActive: Boolean(ordinaryProjectDraft && !cur && (projectDraft !== null || emptyProjectDraftView)), draftHasContent, runningIds,
      total: sessionsPage.total, hasMore: sessionsPage.hasMore,
      loading: sessionsPage.loading, error: sessionsPage.error, keyword: sessionsPage.keyword,
      ...stableActions,
    };
  }, [sessions, cur?.id, ordinaryProjectDraft, projectDraft, draftHasContent, runningIds, sessionsPage, stableActions]);
  sessionsListRef.current = sessions;
  useEffect(() => { onControllerRef.current?.(controller); }, [controller, props.onController]);
  useEffect(() => () => onControllerRef.current?.(null), []);

  useEffect(() => {
    mounted.current = true;
    return () => {
      void saveDraftNow();
      if (ordinaryProjectDraft && projectDraftActive.current) {
        cancelProjectDraftSave();
        void persistProjectDraftNow(props.projectId, scope);
      }
      mounted.current = false;
    };
  }, []);
  // CR-200：进入普通项目时读取该项目草稿；仅用户未开始输入/未主动进入草稿时采用，避免覆盖本地输入。
  useEffect(() => {
    projectDraftActive.current = false;
    projectDraftTouched.current = false;
    projectDraftLoaded.current = false;
    setDraftRestored(false);
    cancelProjectDraftSave();
    if (!ordinaryProjectDraft || !props.projectId) return;
    let alive = true;
    const targetScope = scope;
    void api.chatNewDraftGet(props.projectId).then(draft => {
      if (!alive || scopeRef.current !== targetScope) return;
      projectDraftLoaded.current = true;
      if (projectDraftTouched.current || projectDraftActive.current) return;
      const filled = draft ? fillProjectDraft(draft) : null;
      setProjectDraftValue(filled, targetScope);
      if (!curRef.current && sessionsLoadedRef.current && sessionsListRef.current.length === 0 && filled && hasDraftContent(filled)) {
        projectDraftActive.current = true;
        applyDraftView(filled, targetScope, true);
      }
    }).catch(() => { if (alive) projectDraftLoaded.current = true; });
    return () => { alive = false; };
  }, [scope, props.projectId, ordinaryProjectDraft]);
  // CR-200：Composer 引用/附件（sendDraftState）变化也同步到项目草稿（不含空白草稿）。
  useEffect(() => subscribeComposerDraft(() => {
    if (ordinaryProjectDraft && !curRef.current) {
      setDraftExtrasTick(v => v + 1);
      if (projectDraftActive.current && !firstSubmissions.current.has(scope)) {
        scheduleProjectDraftSave();
      }
    }
  }), [scope, ordinaryProjectDraft]);
  useEffect(() => {
    const requestEpoch = ++epoch.current;
    const initialIntent = selectionFence.current.begin();
    const readRevision = selectionFence.current.readRevision();
    ++loadSerial.current;
    const req = ++sessionsReq.current;
    const scopeKey = `${props.projectId ?? ""}|${props.serverId ?? ""}`;
    const oldScope = scope;
    const oldProjectId = props.projectId;
    const oldOrdinary = ordinaryProjectDraft;
    sessionsLoadedRef.current = false;
    setCurrent(null, drafts.get(`${scope}:new`) ?? ""); setMsgs([]); setSessions([]);
    setSessionsPage({ ...blankSessionsPage(scopeKey), loading: "first" });
    let alive = true;
    void (async () => {
      try {
        const initialPage = await api.chatSessionsPage({
          ...(props.projectId ? { projectId: props.projectId } : {}),
          ...(props.serverId ? { serverId: props.serverId } : {}),
          limit: SESSION_PAGE_SIZE,
        });
        if (!alive || epoch.current !== requestEpoch || req !== sessionsReq.current) return;
        const page = excludePendingFirst(initialPage, scope);
        const items = page.items.map(meta => selectionFence.current.fromRead(meta, readRevision));
        setSessions(items);
        setSessionsPage({ scopeKey, total: page.total, hasMore: page.hasMore, cursor: page.nextCursor, keyword: "", loading: "idle", error: null });
        sessionsLoadedRef.current = true;
        syncRunningStatuses(items, scope, requestEpoch);
        if (items[0] && !projectDraftActive.current && selectionFence.current.autoSelects(initialIntent, currentIdRef.current, !!createPromise.current)) {
          await openSession(items[0], initialIntent, readRevision);
        } else if (!items[0] && ordinaryProjectDraft && !curRef.current && !projectDraftTouched.current && !projectDraftActive.current) {
          const saved = getProjectDraft(scope);
          if (saved && hasDraftContent(saved)) {
            projectDraftActive.current = true;
            applyDraftView(saved, scope);
          }
        }
      } catch (e) {
        if (alive) {
          sessionsLoadedRef.current = true;
          toast(String(e), "err");
          setSessionsPage(prev => ({ ...prev, loading: "idle", error: String(e) }));
        }
      }
    })();
    return () => {
      alive = false;
      sessionsLoadedRef.current = false;
      void saveDraftNow(scope);
      if (oldOrdinary && projectDraftActive.current) {
        cancelProjectDraftSave();
        void persistProjectDraftNow(oldProjectId, oldScope);
      }
      projectDraftActive.current = false;
      projectDraftTouched.current = false;
    };
  }, [scope]);
  useEffect(() => {
    const create = (event: Event) => {
      const detail = (event as CustomEvent<{ projectId?: string; featureId?: string }>).detail;
      if (!detail?.featureId || detail.projectId !== props.projectId) return;
      void createSession(false, detail.featureId).catch(e => toast(String(e), "err"));
    };
    window.addEventListener("app:new-execution-session", create);
    return () => window.removeEventListener("app:new-execution-session", create);
  }, [createSession, props.projectId, toast]);
  useEffect(() => {
    let alive = true, inventoryGeneration = 0;
    const load = async () => {
      const gen = ++inventoryGeneration;
      const [clis, mds] = await Promise.all([api.sdkCliCandidates().catch(() => null), api.modelCandidates().catch(() => null)]);
      const [value, platform, recent, ...cliPrefs] = await Promise.all([
        api.getSetting("chat.sendMode").catch(() => null).then(mode => mode ?? api.getSetting("chat.sendBehavior").catch(() => null)),
        api.getSetting("chat.defaultPlatformPermission").then(mode => platformPermissionChoice(mode ?? "limited")).catch(() => null),
        api.getSetting("chat.lastModel").then(lastModelPreference).catch(() => null),
        ...(clis ?? []).map(async cli => [cli.id, cliDefaultPermission(await api.getSetting(`cli.preferences.${cli.id}`), cli.id)] as const).map(task => task.catch(() => null)),
      ]);
      if (!alive || gen !== inventoryGeneration) return;
      if (clis !== null) setCliCands(clis.filter(c => c.enabled && c.installState === "installed"));
      if (mds !== null) setModels(mds);
      setSendMode(value === "immediate" ? "immediate" : "queue");
      setSavedPlatformPermission(platform);
      setLastModel(recent);
      if (clis !== null) setSavedCliPermissions(Object.fromEntries(cliPrefs.filter(entry => entry !== null)));
    };
    const refresh = () => { void load().catch(() => {}); };
    refresh();
    window.addEventListener("app:settings-changed", refresh);
    return () => { alive = false; window.removeEventListener("app:settings-changed", refresh); };
  }, []);
  useEffect(() => { if (props.visible !== false && cur) void markRead(cur); }, [props.visible, cur?.id, cur?.unread]);
  // 已绑定工作树从自己的执行目录读 HEAD，不能复用项目根目录的当前分支。
  const branchOpen = overlay.activeOverlay === "branch";
  useEffect(() => {
    if (!gitWorkspacePath || !gitWorkspaceKey || props.visible === false) return;
    let active = true;
    let revision = 0;
    const refresh = () => {
      const current = ++revision;
      void Promise.all([
        api.gitStatus(gitWorkspacePath),
        api.gitBranches(gitWorkspacePath).catch(() => [] as api.BranchEntry[]),
      ]).then(([status, branches]) => {
        if (active && current === revision) setWorkspaceGit({ key: gitWorkspaceKey, status, branches: branches.filter(branch => branch.kind === "local") });
      }).catch(() => { if (active && current === revision) setWorkspaceGit(null); });
    };
    refresh();
    window.addEventListener("focus", refresh);
    return () => { active = false; window.removeEventListener("focus", refresh); };
  }, [gitWorkspacePath, gitWorkspaceKey, props.visible, running, branchOpen]);
  const refreshWorktree = async (project: string, sid: string | null, targetScope: string) => {
    const revision = ++worktreeRead.current;
    const key = `${targetScope}:${sid ?? "new"}`;
    try {
      const view = await api.chatWorktreeStatus(project, sid);
      if (mounted.current && scopeRef.current === targetScope && currentIdRef.current === sid && revision === worktreeRead.current) {
        setWorktreeSnapshot({ key, view });
      }
    } catch {
      // Retain a confirmed status across transient reads; the send boundary always rechecks it.
    }
  };
  useEffect(() => {
    if (worktreeEligible && props.projectId) void refreshWorktree(props.projectId, cur?.id ?? null, scope);
    return () => { ++worktreeRead.current; };
  }, [worktreeKey, worktreeEligible, props.projectId, props.rootUri, props.visible, running, cur?.messageCount]);
  const changeWorktree = async (next: boolean) => {
    const project = props.projectId;
    if (!project || !worktreeStatus?.canChange || executionLocked || cfgLock.current || sendLock.current) return;
    cfgLock.current = true; setCfgBusy(true);
    try {
      const meta = curRef.current ?? await createSession(true);
      if (!viewing(meta.id)) return;
      const view = await api.chatWorktreeSet(project, meta.id, next);
      if (!viewing(meta.id)) return;
      ++worktreeRead.current;
      setWorktreeSnapshot({ key: `${scope}:${meta.id}`, view });
      setWorktreeFailureKey(null);
    } catch (error) {
      if (mounted.current && scopeRef.current === scope) toast(sendFailureText(error), "err");
    } finally { cfgLock.current = false; setCfgBusy(false); }
  };
  const copyWorktree = async (path: string) => {
    const copied = await copyText(path);
    toast(copied ? "已复制 Worktree 路径" : `无法复制路径：${path}`, copied ? undefined : "err");
  };

  const publish = (turn: Turn) => {
    messageCache.current.set(turn.sid, turn.msgs);
    if (viewing(turn.sid, turn.request.scope)) setMsgs([...turn.msgs]);
  };
  const clearApprovalDecision = (key: string) => {
    approvalDecisions.current.delete(key);
    const remove = <T,>(previous: Record<string, T>) => {
      if (!(key in previous)) return previous;
      const next = { ...previous }; delete next[key]; return next;
    };
    setApprovalBusy(remove);
    setApprovalErrors(remove);
  };
  /** CR-141：摘要是独立后台任务，失败不阻断答复、统计或下一条排队消息。 */
  const generateTaskTitle = (sid: string, targetScope: string) => {
    const version = manualTitleVersions.current.get(sid) ?? 0;
    const readRevision = selectionFence.current.readRevision();
    void api.chatSessionGenerateTitle(sid).then(result => {
      if (!mounted.current || scopeRef.current !== targetScope || result.id !== sid || (manualTitleVersions.current.get(sid) ?? 0) !== version) return;
      result = selectionFence.current.fromTitleRead(result, readRevision);
      selectionFence.current.confirmTitle(sid, result.title);
      // 只合并标题，迟到摘要不得覆盖期间保存的模型、权限、未读和草稿快照。
      updateSessionRow({ id: sid, title: result.title }, targetScope);
    }).catch(error => { if (viewing(sid, targetScope)) toast(`任务标题暂未生成：${sendFailureText(error)}`, "warn"); });
  };
  const applyWorkTiming = (turn: Turn, duration: number | undefined, turnId?: string, startedAt?: number) => {
    const user = turn.msgs.find((message, index) => index >= turn.firstRow && message.role === "user");
    if (!user) return;
    if (turnId) user.turnId = turnId;
    if (startedAt != null && Number.isFinite(startedAt)) user.workStartedAt = startedAt;
    if (duration != null && Number.isFinite(duration) && duration >= 0) {
      user.workDurationMs = duration;
      user.workDurationSource = "host_monotonic";
    }
  };
  const flush = (turn: Turn) => {
    if (turn.timer !== null) { window.clearTimeout(turn.timer); turn.timer = null; }
    const chunk = turn.buffer;
    turn.buffer = null;
    if (!chunk?.text) return;
    markFirstDelta(turn.sid);
    const tail = turn.msgs[turn.msgs.length - 1];
    const thinking = chunk.kind === "thinking";
    if (turn.streamTail?.kind === chunk.kind && tail?.id === turn.streamTail.id
      && (chunk.messageId == null || tail.id === chunk.messageId) && tail.turnId === (chunk.turnId ?? turn.hostTurnId)) {
      turn.msgs[turn.msgs.length - 1] = thinking
        ? { ...tail, thinking: (tail.thinking ?? "") + chunk.text, thinkingMs: turn.thinkMs }
        : { ...tail, content: tail.content + chunk.text };
    } else {
      const id = chunk.messageId ?? `stream-${turn.sid}-${turn.generation}-${turn.streamRows++}`;
      turn.streamTail = { kind: chunk.kind, id };
      turn.msgs.push(mkMsg({ id, role: "assistant", streaming: true, model: turn.request.model,
        turnId: chunk.turnId ?? turn.hostTurnId, messageSequence: chunk.messageSequence,
        ...(chunk.messageId != null || chunk.messageSequence != null ? { isFinal: false } : {}),
        ...(thinking ? { thinking: chunk.text, thinkingMs: turn.thinkMs } : { content: chunk.text }), createdAt: Date.now() }));
    }
    publish(turn);
  };
  const waitSettled = async (sid: string) => {
    for (let i = 0; i < 60; i++) {
      if (!await api.chatStatus(sid)) return;
      await new Promise(r => window.setTimeout(r, 100));
    }
    throw new Error("当前请求尚未静止，请稍后重试；没有启动下一轮");
  };
  const restoreRejectedDraft = (attempt: SendDraftAttempt): boolean => {
    const key = attempt.draftKey;
    const current = { scope: attempt.scope, sessionId: attempt.sessionId, draftKey: key,
      text: drafts.get(key) ?? "",
      textRevision: draftVersions.get(key) ?? 0, composerRevision: composerDraftRevision(key),
      hasExtras: hasComposerDraftExtras(key) };
    if (!shouldRestoreSendDraft(attempt, current)
      || !restoreComposerDraftIfUnchanged(key, attempt.composerRevision, attempt.refs, attempt.atts)) return false;
    if (scopeRef.current === attempt.scope && currentIdRef.current === attempt.sessionId) onDraftChange(attempt.originalText);
    else {
      drafts.set(key, attempt.originalText);
      draftVersions.set(key, current.textRevision + 1);
    }
    if (attempt.sessionId) void persistDraft(attempt.sessionId, attempt.originalText);
    return true;
  };
  const retainRejectedAttempt = (attempt: SendDraftAttempt, meta?: SessionMeta): boolean => {
    if (attempt.accepted || attempt.retained) return false;
    const key = attempt.draftKey;
    const current = { scope: attempt.scope, sessionId: attempt.sessionId, draftKey: key,
      text: drafts.get(key) ?? "", textRevision: draftVersions.get(key) ?? 0,
      composerRevision: composerDraftRevision(key), hasExtras: hasComposerDraftExtras(key) };
    if (shouldRestoreSendDraft(attempt, current)) return false;
    attempt.retained = true;
    const runner = meta?.runner ?? currentRunner;
    const permissionId = runner === "platform" ? platformSessionPermission(meta?.permissionMode) : meta?.permissionMode ?? currentPermission ?? "default";
    const request: PendingSend = { sid: meta?.id ?? attempt.sessionId ?? "", text: attempt.originalText,
      refs: attempt.refs.map(ref => ({ ...ref })), atts: attempt.atts.map(att => ({ ...att })),
      model: meta?.modelId ?? null, providerId: meta?.providerId ?? null, effort: meta?.effort ?? null,
      runner, cliId: meta?.cliId ?? currentCliId, permissionId: permissionId ?? null,
      worktreeExpected: undefined, scope: attempt.scope, draftAttempt: attempt };
    const queueKey = request.sid || pendingQueueKey(attempt.scope);
    const list = queues.current.get(queueKey) ?? [];
    if (!list.some(item => item.draftAttempt === attempt)) list.push(request);
    queues.current.set(queueKey, list);
    queuePausedRef.current = true;
    setQueuePaused(true);
    if (scopeRef.current === attempt.scope && (request.sid ? currentIdRef.current === request.sid : currentIdRef.current === null)) syncQueue(request.sid || null);
    return true;
  };
  const restoreQueued = (request: PendingSend, message: string) => {
    if (request.draftAttempt) {
      const restored = restoreRejectedDraft(request.draftAttempt);
      if (!restored && !request.draftAttempt.accepted) {
        const retained = queues.current.get(request.sid) ?? [];
        if (!retained.includes(request)) retained.push(request);
        queues.current.set(request.sid, retained);
        queuePausedRef.current = true; setQueuePaused(true);
        if (viewing(request.sid, request.scope)) syncQueue(request.sid);
      }
      if (viewing(request.sid, request.scope)) toast(restored ? message : "当前草稿已变更；原消息保留在暂停队列，可编辑后重发", "err");
      return;
    }
    const key = `${request.scope}:${request.sid}`;
    const value = [drafts.get(key), request.text].filter(Boolean).join("\n");
    restoreComposerDraft(key, request.refs, request.atts);
    drafts.set(key, value); void persistDraft(request.sid, value);
    if (viewing(request.sid, request.scope)) { onDraftChange(value); toast(message, "err"); }
  };
  /** CR-037：发送在进入 CLI 前被绑定拒绝——只清理本轮 UI 状态，不写错误卡、不触发排队。 */
  const rejectBeforeSend = (turn: Turn) => {
    if (turn.finished || !isCurrentTurn(turn.sid, turn.generation)) return;
    turn.finished = true;
    liveStatsFor(turn.sid).finish(String(turn.generation));
    finishOnce(turn.sid, turn.generation, "failed");
    publish(turn);
    if (mounted.current) setRunningIds(prev => prev.filter(x => x !== turn.sid));
  };
  const finalize = async (turn: Turn, error?: string, stopped = false, failure?: { turnId?: string; detail?: string | null }) => {
    if (turn.finished || !isCurrentTurn(turn.sid, turn.generation)) return;
    liveStatsFor(turn.sid).finish(String(turn.generation));
    flush(turn);
    const failedTool = getRuntime(turn.sid).steps.some(s => s.state === "failed");
    if (!finishOnce(turn.sid, turn.generation, error || stopped || failedTool ? "failed" : "success")) return;
    turn.finished = true;
    for (const row of turn.msgs.slice(turn.firstRow)) {
      if (row.approvalStatus === "pending" && row.approvalRequest) clearApprovalDecision(approvalKey(row.approvalRequest));
    }
    projectPlan(getRuntime(turn.sid).plan, { type: "turn" });
    if (turn.thinkMs === null && turn.thinkStarted !== null) turn.thinkMs = Date.now() - turn.thinkStarted;
    turn.msgs = turn.msgs.map((m, i) => i < turn.firstRow ? m : {
      ...m,
      streaming: false,
      ...(m.kind === "grokApproval" && m.approvalStatus === "pending" ? { approvalStatus: "ended" as const } : {}),
      ...(m.submittedAt != null ? { submittedDurationMs: Math.max(0, Date.now() - m.submittedAt) } : {}),
      ...(m.thinking && m.thinkingMs == null ? { thinkingMs: turn.thinkMs } : {}),
    });
    // CR-062：本轮结束仍未收到子智能体终态时标“待确认/已停止”，不替它宣布成功。
    if (settleSubagents(turn.sid, stopped)) bumpRt();
    if (error || stopped) {
      const turnId = stopped ? undefined : failure?.turnId;
      turn.msgs.push(mkMsg({
        id: turnId ? turnFailureMessageId(turnId) : `error-${turn.sid}-${turn.generation}`,
        role: "error",
        content: error ?? "已停止本次生成",
        isError: true,
        ...(turnId ? { kind: "turnFailure", turnId } : {}),
        ...(failure?.detail ? { errorDetail: failure.detail } : {}),
        createdAt: Date.now(),
      }));
    }
    publish(turn); bumpRt();
    try {
      await waitSettled(turn.sid); // done可能早于后端移除RUNNING；绝不能抢跑下一轮
      // 完成/失败/停止均只刷新独立统计，保护原正文、error卡及队列处理。
      void refreshSessionStats(turn.sid, turn.request.scope);
      if (getRuntime(turn.sid).generation !== turn.generation) return;
      // 主动停止先结束流式 UI，宿主完成进程回收后再读取最终实测值。
      if (error || stopped) {
        const snapshot = (await api.chatMessages(turn.sid)).map(fromChatMessage);
        const savedUser = [...snapshot].reverse().find(row => row.role === "user");
        if (getRuntime(turn.sid).generation !== turn.generation) return;
        if (savedUser && savedUser.content === turn.request.text && savedUser.workDurationMs != null) {
          applyWorkTiming(turn, savedUser.workDurationMs, savedUser.turnId ?? undefined);
        }
        const settled = new Map(snapshot.filter(row => row.kind === "grokApproval" && row.approvalStatus !== "pending").map(row => [row.id, row]));
        turn.msgs = turn.msgs.map(row => settled.get(row.id) ?? row);
        publish(turn);
      }
      if (!error && !stopped) {
        const page = await loadChatMessagesInitial(turn.sid, 100, 65536);
        if (getRuntime(turn.sid).generation !== turn.generation) return;
        const ms = page.items;
        rawMessageCache.current.set(turn.sid, ms);
        setOlderCursors(prev => ({
          ...prev,
          [turn.sid]: page.hasMore && page.nextBeforeCreatedAt != null && page.nextBeforeRowId != null
            ? { beforeCreatedAt: page.nextBeforeCreatedAt, beforeRowId: page.nextBeforeRowId }
            : null,
        }));
        const ui = syncMessages(turn.sid, ms);
        if (viewing(turn.sid, turn.request.scope)) setMsgs(ui);
      }
      if (props.projectId && !props.office && viewing(turn.sid, turn.request.scope)) {
        void safeListCheckpoints(turn.sid).then(list => { if (viewing(turn.sid, turn.request.scope)) setCheckpoints(list); });
        refreshWorkspaceChanges(turn.sid, turn.request.scope);
      }
      const { meta: snapshot, readRevision } = await readSessionSnapshot(turn.sid);
      updateSessionRow(selectionFence.current.fromTitleRead(snapshot, readRevision), turn.request.scope);
      // B 方案：后端按本轮结果写 session.unread；若用户正在看该会话，立即清空为已读，避免切走后反弹未读点。
      if (viewing(turn.sid, turn.request.scope)) {
        try {
          await api.chatSessionUpdate({ id: turn.sid, unread: "" });
          updateSessionRow({ id: turn.sid, unread: null }, turn.request.scope);
          notifyChatSessionsChanged({ projectId: props.projectId, sessionId: turn.sid, read: true });
        }
        catch { /* 清空失败：保留后端未读，不假装已读 */ }
      } else if (hasUnread(snapshot.unread)) {
        notifyChatSessionsChanged({ projectId: props.projectId, sessionId: turn.sid, unread: snapshot.unread });
      }
      const meta = selectionFence.current.fromTitleRead(snapshot, readRevision);
      if (turn.accepted && !turn.titleChecked && (meta.sessionRole ?? "ordinary") === "ordinary" && !meta.featureId
        && (meta.title === "新会话" || meta.title === "待生成任务标题")) generateTaskTitle(turn.sid, turn.request.scope);
    } catch (e) {
      // 静止状态未知时阻止自动排队，不假设后端已经停下。
      if (viewing(turn.sid, turn.request.scope)) toast(String(e), "warn");
      return;
    }
    if (mounted.current) setRunningIds(prev => prev.filter(x => x !== turn.sid));
    const queue = queues.current.get(turn.sid);
    let next = queue?.shift();
    if (queue && !queue.length) queues.current.delete(turn.sid);
    // 队列暂停：把刚取出的一条放回队首，本轮结束后不自动发送下一条。
    if (next && queuePausedRef.current) {
      const list = queues.current.get(turn.sid) ?? [];
      list.unshift(next);
      queues.current.set(turn.sid, list);
      next = undefined;
    }
    if (viewing(turn.sid, turn.request.scope)) syncQueue(turn.sid);
    if (next) {
      try { if (!await dispatch(next)) restoreQueued(next, "排队消息发送失败，内容已保留为该会话草稿"); }
      catch (e) { restoreQueued(next, String(e)); }
    }
  };
  const dispatch = async (request: PendingSend): Promise<boolean> => {
    const first = request.first;
    if (!canDispatch(first)) return false;
    await waitSettled(request.sid);
    if (!canDispatch(first)) return false;
    let acceptedBaseline = statsSnapshot?.sessionId === request.sid ? statsSnapshot.acceptedRounds ?? 0 : 0;
    try { acceptedBaseline = parseSessionStatsSnapshot(await api.chatSessionStats(request.sid), request.sid)?.acceptedRounds ?? acceptedBaseline; } catch { /* 离线时仅使用已观测覆盖范围 */ }
    if (!canDispatch(first)) return false;
    const generation = markStreamStart(request.sid);
    const { plan } = getRuntime(request.sid);
    projectPlan(plan, { type: "turn" });
    const msgs = [...(messageCache.current.get(request.sid) ?? [])];
    const now = Date.now();
    liveStatsFor(request.sid).begin(String(generation), now, acceptedBaseline);
    const turn: Turn = { sid: request.sid, generation, request, buffer: null, streamTail: null, streamRows: 0,
      firstRow: msgs.length, thinkStarted: null, thinkMs: null, msgs, finished: false, accepted: false, timer: null,
      startedAt: now, lastActivityAt: now, lastActivity: null,
      unsaved: turns.current.get(request.sid)?.unsaved };
    turns.current.set(request.sid, turn);
    const titleVersion = manualTitleVersions.current.get(request.sid);
    const uid = first?.attempt.attemptId ?? `user-${request.sid}-${generation}`;
    if (props.projectId && !props.office) {
      void safeCreateCheckpoint(request.sid, uid, request.text.trim().slice(0, 48) || "对话回合前快照").then(cp => {
        if (cp && viewing(request.sid, request.scope)) {
          setCheckpoints(prev => [cp, ...prev.filter(x => x.id !== cp.id)]);
        }
      });
    }
    turn.msgs.push(first?.preview[0] ?? mkMsg({ id: uid, role: "user", content: request.text, refs: request.refs, attachments: request.atts, createdAt: Date.now() }));
    if (!first) { publish(turn); setRunningIds(prev => prev.includes(request.sid) ? prev : [...prev, request.sid]); bumpRt(); }
    const onEvent = (ev: ChatEvent) => {
      if (first && (turns.current.get(request.sid) !== turn || (!turn.accepted && !ownsFirst(first)))) return;
      if (ev.type === "turnAccepted" && isCurrentTurn(request.sid, generation)) {
        if (first) {
          if (turn.accepted || !ev.userMessageId || turn.finished) return;
          acceptFirst(turn, ev.userMessageId);
        }
        turn.accepted = true;
        if (request.draftAttempt) acceptSendDraftAttempt(request.draftAttempt);
        turn.titleChecked = ev.generatedTitle !== undefined;
        if (ev.generatedTitle && !sidecarTitles.current.has(request.sid) && mounted.current && scopeRef.current === request.scope && manualTitleVersions.current.get(request.sid) === titleVersion) {
          selectionFence.current.confirmTitle(request.sid, ev.generatedTitle);
          updateSessionRow({ id: request.sid, title: ev.generatedTitle }, request.scope);
        }
      }
      if (first && !turn.accepted && (ev.type === "error" || ev.type === "done")) {
        void checkRejectedFirst(first, ev.type === "error" ? ev.message : undefined);
        return;
      }
      if (first && !turn.finished && (ev.type === "delta" || ev.type === "thinking" ? !!ev.delta
        : ["toolUse", "toolResult", "planUpdate", "subagent", "hostSummary"].includes(ev.type))) first.phase = "正在回复";
      // 停止会先结束本地turn；后端闭合/持久通知仍须刷新，不回放正文。
      if (ev.type === "sessionStats" && ev.sessionId === request.sid) {
        void refreshSessionStats(request.sid, request.scope); return;
      }
      if (isCurrentTurn(request.sid, generation) && (ev.type === "done" || ev.type === "error")) {
        applyWorkTiming(turn, ev.workDurationMs, ev.turnId);
        if (turn.finished) publish(turn);
      }
      if (ev.type === "approvalSettled") {
        // 停止先关闭本地流式显示。同一代的真实回执仍可更新只读记录。
        if (turns.current.get(request.sid) !== turn || getRuntime(request.sid).generation !== generation
          || !approvalForTurn(ev, request.sid, turn.hostTurnId)) return;
        const id = approvalMessageId(ev);
        const key = approvalKey(ev);
        clearApprovalDecision(key);
        const reconcile = (rows: UiMessage[]) => rows.map(row => row.id === id && (row.approvalStatus === "pending" || (row.approvalStatus === "ended" && !row.approvalDetail && !row.approvalFacts))
          ? { ...row, approvalStatus: ev.status, approvalDetail: ev.detail,
              ...(row.approvalRequest?.source === "server" && ev.source === "server" ? { approvalFacts: readServerApprovalFacts(ev) } : {}) } : row);
        turn.msgs = reconcile(turn.msgs);
        if (turn.finished) {
          const cached = reconcile(messageCache.current.get(turn.sid) ?? turn.msgs);
          messageCache.current.set(turn.sid, cached);
          if (viewing(turn.sid, turn.request.scope)) setMsgs(cached);
        } else {
          publish(turn);
        }
        bumpRt();
        return;
      }
      if (turn.finished || !isCurrentTurn(request.sid, generation)) return;
      liveStatsFor(request.sid).event(String(generation), ev);
      if (ev.type === "turnAccepted") {
        turn.accepted = true;
        if (request.draftAttempt) acceptSendDraftAttempt(request.draftAttempt);
        void refreshSessionStats(request.sid, request.scope);
        bumpRt();
        return;
      }
      if (ev.type === "generationStep") { bumpRt(); return; }
      if (ev.type === "toolUse") turn.lastActivity = toolDisplayName(ev.name);
      else if (ev.type === "thinking") turn.lastActivity = "收到思考内容";
      else if (ev.type === "delta") turn.lastActivity = "收到回复内容";
      else if (ev.type === "subagent") turn.lastActivity = "收到子智能体更新";
      if (["toolUse", "toolResult", "toolUpdate", "thinking", "delta", "subagent", "planUpdate", "retrying"].includes(ev.type)) {
        turn.lastActivityAt = Date.now();
      }
      // CR-102：重连成功（收到任一后续输出/结束事件）后，把进行中的重连提示转为灰色恢复留痕（SC-102-04）。
      // 终态 error 不转：错误卡紧随其后给出真实失败原因，重连行保留最后状态不冒充恢复。
      if (ev.type !== "retrying" && ev.type !== "error") {
        const r = turn.msgs.find(m => m.kind === "retrying");
        if (r) { r.kind = "recovered"; publish(turn); bumpRt(); }
      }
      switch (ev.type) {
        case "turnStarted":
          turn.hostTurnId = ev.turnId;
          applyWorkTiming(turn, undefined, ev.turnId, ev.startedAt);
          publish(turn); break;
        case "delta": case "thinking": {
          if (!ev.delta) break;
          const kind = ev.type === "thinking" ? "thinking" : "text";
          // CR-101：正文与思考都属于输出 tokens，按码点密度累加进本轮实时估算。
          noteLiveDelta(request.sid, ev.delta);
          if (kind === "thinking" && turn.thinkStarted === null) turn.thinkStarted = Date.now();
          if (kind === "text" && turn.thinkMs === null && turn.thinkStarted !== null) turn.thinkMs = Date.now() - turn.thinkStarted;
          if (turn.buffer?.kind !== kind || turn.buffer.messageId !== ev.messageId || turn.buffer.turnId !== ev.turnId) flush(turn);
          if (turn.buffer) turn.buffer.text += ev.delta;
          else turn.buffer = { kind, text: ev.delta, messageId: ev.messageId, messageSequence: ev.messageSequence, turnId: ev.turnId };
          if (turn.timer === null) turn.timer = window.setTimeout(() => {
            turn.timer = null;
            if (!turn.finished && isCurrentTurn(turn.sid, turn.generation)) flush(turn);
          }, 50);
          break;
        }
        case "toolUse": {
          if (turn.msgs.some(m => m.id === (ev.messageId ?? `tu-${generation}-${ev.toolId}`))) break;
          flush(turn); recordToolUse(request.sid, ev.toolId, ev.name);
          // CR-101：工具调用参数同样计入输出 tokens（provider 的 outputTokens 包含它们）。
          noteLiveToolArgs(request.sid, ev.inputJson);
          projectPlan(plan, ev);
          // CR-054 / STORY-073：AI 通过 workbench.open_panel 真实请求打开右栏。
          // 是否真正打开、用户关闭后是否重开、跨项目拒绝都交给 panelRequest 规则；
          // 不在这里写文件或扩授权。
          if (props.projectId && ev.name === "mcp__workbench__open_panel") {
            const request = panelRequestFromToolInput(ev.inputJson);
            if (request) {
              const result = requestPanel(props.projectId, request, { currentProjectId: props.projectId, turn: String(generation) });
              if (!result.ok && result.code !== "declined_by_user") {
                // 非法/不支持/跨项目：如实提示，不静默吞掉。
                toast(`右栏请求未生效：${result.message}`, "warn");
              }
            }
          }
          turn.msgs.push(mkMsg({ id: ev.messageId ?? `tu-${generation}-${ev.toolId}`, turnId: ev.turnId ?? turn.hostTurnId, messageSequence: ev.messageSequence, role: "tool_use", toolId: ev.toolId, toolName: ev.name, inputJson: ev.inputJson, streaming: true, createdAt: Date.now() }));
          publish(turn); bumpRt(); break;
        }
        case "toolUpdate": {
          const at = turn.msgs.findIndex(m => m.id === (ev.messageId ?? `tu-${generation}-${ev.toolId}`));
          if (at >= 0) {
            turn.msgs[at] = { ...turn.msgs[at], toolOutput: ev.content };
            publish(turn);
          }
          break;
        }
        case "planUpdate":
          flush(turn);
          turn.streamTail = null;
          projectPlan(plan, ev);
          bumpRt(); break;
        case "toolResult": {
          flush(turn);
          const resultId = ev.messageId ?? `tr-${generation}-${ev.toolId}`;
          if (turn.msgs.some(m => m.id === resultId)) break;
          recordToolResult(request.sid, ev.toolId, ev.isError);
          projectPlan(plan, ev);
          turn.msgs.push(mkMsg({ id: resultId, turnId: ev.turnId ?? turn.hostTurnId, messageSequence: ev.messageSequence, role: "tool_result", content: ev.content, toolId: ev.toolId, isError: ev.isError, exitCode: ev.exitCode, createdAt: Date.now() }));
          publish(turn); bumpRt(); break;
        }
        case "usage": addUsage(request.sid, ev.inputTokens, ev.outputTokens, ev.cacheReadTokens, String(generation)); bumpRt(); break;
        case "subagent": {
          flush(turn);
          const row = upsertSubagent(request.sid, ev);
          // 迟到的旧代次事件仍进入只读记录，不覆盖当前代次卡片的终态。
          if (ev.generation != null && ev.generation !== row.generation) { publish(turn); bumpRt(); break; }
          const cardId = `subagent-${ev.id}-${row.generation ?? 1}`;
          const existing = turn.msgs.find(m => m.id === cardId);
          // 在记录所属代次冻结宿主确认的身份，历史卡与当前运行态均可独立读取。
          const card = { content: row.output || row.title, sourceLabel: row.stateLabel ?? row.status, producerTask: row.title, producerId: row.id,
             cli: row.cli, requestedCli: row.requestedCli, actualCli: row.startedCli,
             fullTask: row.fullTask, parentToolCallId: row.parentToolCallId,
             turnId: row.turnId ?? ev.turnId ?? turn.hostTurnId, messageSequence: row.messageSequence ?? ev.messageSequence,
             originTurnId: row.originTurnId ?? ev.originTurnId, originToolCallId: row.originToolCallId ?? ev.originToolCallId, agentGeneration: row.generation, agentDuration: row.duration, agentTokens: row.tokens,
             isError: row.status === "失败" };
          if (existing) {
            Object.assign(existing, card);
          } else {
            turn.msgs.push(mkMsg({ id: cardId, role: "subagent", ...card, createdAt: Date.now() }));
          }
          publish(turn); bumpRt(); break;
        }
        case "approvalRequest": {
          flush(turn);
          if (!approvalForTurn(ev, request.sid, turn.hostTurnId) || !ev.toolName || !ev.inputJson) {
            if (ev.sessionId == null && !turn.msgs.some(m => m.id === `approval-unavailable-${ev.requestId}`)) {
              turn.msgs.push(mkMsg({ id: `approval-unavailable-${ev.requestId}`, role: "system", kind: "grokApproval",
                approvalStatus: "channel_error", content: ev.toolName, approvalDetail: "当前适配器未提供可用的人工审批通道。" }));
              publish(turn);
            }
            break;
          }
          const id = approvalMessageId(ev);
          if (turn.msgs.some(row => row.id === id)) break;
          if (viewing(turn.sid, turn.request.scope) && !turn.msgs.some(row => row.approvalStatus === "pending")) {
            rememberComposerSelection(turn.sid);
            overlay.close(false);
          }
          setStatus(request.sid, "pending");
          turn.msgs.push(mkMsg({ id, role: "system", kind: "grokApproval", turnId: ev.turnId,
            approvalId: ev.requestId, approvalRequest: ev, approvalStatus: "pending", toolName: ev.toolName,
            inputJson: ev.inputJson, producerTask: ev.agentTask, content: ev.toolTitle ?? ev.toolName, createdAt: Date.now() }));
          publish(turn); bumpRt(); break;
        }

        case "retrying": {
          // CR-102：每轮单实例 upsert——无色块一行「正在重试 n/m · 原因」，原始错误进折叠详情。
          flush(turn);
          const id = `retrying-${request.sid}-${generation}`;
          const detail = ev.detail ?? ev.reason;
          const msg = mkMsg({ id, role: "system", kind: "retrying", content: ev.reason, retryAttempt: ev.attempt, retryMax: ev.maxAttempts, retryDetail: ev.delayMs != null ? `${detail}\n平台将在 ${ev.delayMs}ms 后自动重试` : detail, createdAt: Date.now() });
          const at = turn.msgs.findIndex(m => m.id === id);
          if (at >= 0) turn.msgs[at] = msg; else turn.msgs.push(msg);
          publish(turn); bumpRt(); break;
        }
        case "hostSummary": {
          flush(turn);
          const id = ev.messageId ?? `summary-${ev.turnId}`;
          const summary = mkMsg({ id, role: "assistant", kind: "subagentSummary", turnId: ev.turnId, messageSequence: ev.messageSequence, ...(ev.messageId != null || ev.messageSequence != null ? { finalSource: "host" as const, isFinal: false } : {}), sourceLabel: "host", content: ev.content, createdAt: Date.now() });
          const at = turn.msgs.findIndex(m => m.id === id);
          if (at >= 0) turn.msgs[at] = summary; else turn.msgs.push(summary);
          publish(turn); break;
        }
        case "error":
          turn.unsaved = turn.unsaved || ev.persisted === false;
          void finalize(turn, ev.message, false, ev.turnId || ev.detail ? { turnId: ev.turnId, detail: ev.detail } : undefined); break;
        case "done":
          flush(turn);
          if (Object.prototype.hasOwnProperty.call(ev, "finalMessageId")) {
            for (const message of turn.msgs.slice(turn.firstRow)) {
              if (message.role !== "assistant") continue;
              message.isFinal = ev.finalMessageId != null && message.id === ev.finalMessageId;
              if (message.isFinal) message.finalSource = ev.finalSource ?? (message.kind === "subagentSummary" ? "host" : "model");
            }
          }
          // CR-068 J11：原生续接失败不再按成功收尾（后端 done 带 blocked 时显式失败 + 真实原因）。
          if (ev.blocked) void finalize(turn, continuationFailure);
          else {
            // 适配器静默换线不是正常续接：明确告知并保留消息流断点卡，不静默 fresh。
            if (ev.freshContext) toast("CLI 未回到原线程，已写入上下文断点卡；历史保留，不再自动送入模型", "warn");
            void finalize(turn);
          }
          break;
      }
    };
    try {
      const { meta: snapshot, readRevision } = await readSessionSnapshot(request.sid);
      if (!canDispatch(first)) return false;
      const current = selectionFence.current.fromTitleRead(snapshot, readRevision);
      updateSessionRow(current, request.scope);
      if ((current.runner ?? "cli") !== request.runner || current.cliId !== request.cliId ||
        current.providerId !== request.providerId || current.modelId !== request.model || current.effort !== request.effort) {
        throw new Error("会话运行时或模型已变更，请检查配置后重新发送");
      }
      const permissionId = request.permissionId;
      if (first) {
        if (current.id !== request.sid || current.projectId !== props.projectId || current.messageCount > 0) throw new Error("会话状态已变更，未发送");
        first.dispatched = true;
        first.phase = "等待模型响应";
        bumpRt();
      }
      await api.chatSend({ sessionId: request.sid, content: request.text, refs: request.refs, attachments: request.atts, ...(permissionId ? { permissionId } : {}) }, onEvent, request.worktreeExpected);
      if (first && !turn.accepted) {
        if (ownsFirst(first)) {
          try {
            const rows = (await api.chatMessages(request.sid)).filter(row => row.role === "user");
            if (ownsFirst(first) && rows.length === 1) onEvent({ type: "turnAccepted", userMessageId: rows[0].id });
          } catch { /* 通道回执仍可按本次提交接管。 */ }
          if (ownsFirst(first)) { first.unknown = "发送状态待核对，未删除或重发。"; bumpRt(); }
        }
        return turn.accepted;
      }
      setWorktreeFailureKey(previous => previous === `${request.scope}:${request.sid}` ? null : previous);
      if (props.projectId && viewing(request.sid, request.scope)) void refreshWorktree(props.projectId, request.sid, request.scope);
      // 兼容旧宿主没有 turnAccepted；新宿主始终使用已持久化 user 身份。
      if (!turn.accepted) liveStatsFor(request.sid).event(String(generation), { type: "turnAccepted", userMessageId: uid });
      turn.accepted = true;
      if (request.draftAttempt) acceptSendDraftAttempt(request.draftAttempt);
      bumpRt();
      return true;
    } catch (e) {
      const msg = sendFailureText(e);
      // 受理后的模型/通道失败仍是已发送回合，不能移除用户消息或复原成待发稿。
      if (turn.accepted) {
        if (request.draftAttempt) acceptSendDraftAttempt(request.draftAttempt);
        void finalize(turn, msg);
        return true;
      }
      if (first) {
        await checkRejectedFirst(first, msg);
        return false;
      }
      // 被拒绝的原稿保留在本轮失败消息前，供有新稿时回查/编辑，不冒充已受理。
      if (!request.draftAttempt) turn.msgs = turn.msgs.filter(m => m.id !== uid);
      // 宿主在受理消息前报创建错误，模型或其他发送错误不改变工作区展示。
      if (request.worktreeExpected && !turn.accepted && viewing(request.sid, request.scope)
        && msg.startsWith("无法创建 Worktree。")) setWorktreeFailureKey(`${request.scope}:${request.sid}`);
      if (/BINDING_(?:FRESH_REQUIRED|BLOCKED)\|/.test(msg)) {
        rejectBeforeSend(turn);
        try {
          const { meta, readRevision } = await readSessionSnapshot(request.sid);
          updateSessionRow(selectionFence.current.fromTitleRead(meta, readRevision), request.scope);
        } catch { /* 保留草稿 */ }
        toast(continuationFailure, "err");
        return false;
      }
      // CR-068 J11：拒绝由发送事务恢复原稿；错误卡保留真实失败原因。
      void finalize(turn, `${msg}（草稿已保留，可修改后重试）`);
      return false;
    }
  };

  const enrichSendRefs = async (baseText: string, refs: ContextRef[]): Promise<{ ok: true; text: string; refs: ContextRef[] } | { ok: false; message: string }> => {
    let text = baseText;
    const enriched: ContextRef[] = [];
    for (const ref of refs) {
      if (ref.objectId.startsWith("office:")) {
        if (!props.projectId || !props.officeFiles?.some(f => `office:${f.id}` === ref.objectId)) return { ok: false, message: "办公引用不属于当前项目，未发送" };
        const content = officeFileContentText(props.projectId, ref.objectId.slice(7));
        if (!content) return { ok: false, message: `引用不可读取：${ref.display}，草稿已保留` };
        enriched.push({ ...ref, content: content.slice(0, 12000) });
      } else if (ref.kind === "session") {
        const sourceMeta = await api.chatSessionGet(ref.objectId).catch(() => null);
        if (!sourceMeta || !inSessionScope(sourceMeta, props.projectId, props.serverId)) return { ok: false, message: "引用会话不属于当前项目，未发送" };
        const source = await api.chatMessages(ref.objectId);
        text += `\n\n[引用当前项目会话：${ref.display}]\n${source.filter(m => m.role === "user" || m.role === "assistant").map(m => `${m.role}: ${m.content}`).join("\n").slice(0, 12000)}`;
      } else enriched.push(ref);
    }
    return { ok: true, text, refs: enriched };
  };
  const ownsFirst = (first: FirstSubmission) => firstSubmissions.current.get(first.attempt.scope) === first;
  const canDispatch = (first?: FirstSubmission) => !first || ownsFirst(first) && !first.cancelled;
  const abortFirst = async (first: FirstSubmission) => {
    const sid = first.meta?.id;
    if (!sid || first.abortPending || !first.dispatched) return;
    const turn = turns.current.get(sid);
    if (!turn || turn.finished || turn.request.first !== first) return;
    first.abortPending = true;
    const accepted = turn.accepted;
    try {
      await api.chatAbort(sid);
      // 无运行项时宿主也会返回成功；仅以本轮终态结算，不能在此标记已停止。
    } catch (error) {
      if (!turn.finished && scopeRef.current === first.attempt.scope) toast(sendFailureText(error), "err");
    } finally {
      first.abortPending = false;
      if (!accepted && turn.accepted && !turn.finished) void abortFirst(first);
    }
  };
  const acceptFirst = (turn: Turn, userMessageId: string) => {
    const first = turn.request.first;
    if (!first || !first.meta || !ownsFirst(first) || turn.finished || !userMessageId) return;
    const { attempt, meta } = first;
    const key = `${attempt.scope}:${meta.id}`;
    const oldKey = attempt.draftKey;
    const nextDraft = drafts.get(oldKey) ?? "";
    const selected = mounted.current && scopeRef.current === attempt.scope && currentIdRef.current === null
      && selectionFence.current.accepts(first.intent);
    turn.accepted = true;
    acceptSendDraftAttempt(attempt);
    bindSendDraftAttempt(attempt, meta.id, key);
    turn.msgs[turn.firstRow] = { ...turn.msgs[turn.firstRow], id: userMessageId };
    if (first.phase === "准备发送") first.phase = "等待模型响应";
    drafts.set(key, nextDraft);
    draftVersions.set(key, draftVersions.get(oldKey) ?? 0);
    drafts.delete(oldKey);
    migrateComposerDraft(oldKey, key);
    firstSubmissions.current.delete(attempt.scope);
    if (nextDraft) void persistDraft(meta.id, nextDraft);
    if (mounted.current && scopeRef.current === attempt.scope) {
      cancelProjectDraftSave();
      projectDraftActive.current = false;
      projectDraftTouched.current = false;
      setProjectDraftValue(null, attempt.scope);
      setDraftRestored(false);
      const accepted = { ...meta, messageCount: Math.max(1, meta.messageCount) };
      if (selected) {
        setCurrent(accepted, nextDraft);
        promotePendingQueue(accepted, attempt.scope);
      }
      setRunningIds(prev => prev.includes(meta.id) ? prev : [...prev, meta.id]);
      void loadSessionPage(sessionsPageRef.current.keyword, "first", attempt.scope);
    }
    publish(turn);
    notifyChatSessionsChanged({ projectId: meta.projectId ?? undefined, sessionId: meta.id });
    first.resolve(true);
    if (first.cancelled) void abortFirst(first);
  };
  const checkRejectedFirst = async (first: FirstSubmission, reason?: string) => {
    if (!ownsFirst(first)) return;
    const sid = first.meta?.id;
    if (sid) {
      let rows: api.ChatMessage[];
      let busy: boolean;
      try {
        rows = await api.chatMessages(sid);
        if (!ownsFirst(first)) return;
        busy = await api.chatStatus(sid);
        if (!ownsFirst(first)) return;
      } catch (error) {
        if (!ownsFirst(first)) return;
        first.unknown = `发送状态待核对，未删除或重发。${sendFailureText(error)}`;
        bumpRt();
        return;
      }
      const turn = turns.current.get(sid);
      const ownedTurn = turn?.request.first === first && !turn.finished ? turn : undefined;
      const savedUser = rows.find(row => row.role === "user");
      if (savedUser) {
        if (!ownedTurn || !first.dispatched) {
          first.unknown = "发送状态待核对，未删除或重发。会话已有用户记录，请核对后继续。";
          bumpRt();
          return;
        }
        // 已回读到本轮持久化用户消息：接管为正式回合，不能把它当空会话删除或再发送一次。
        acceptFirst(ownedTurn, savedUser.id);
        if (!busy) void finalize(ownedTurn, rows.some(row => row.role === "assistant" && row.content) ? undefined : reason ?? "发送已中断，消息已保留");
        return;
      }
      if (rows.length || busy) {
        first.unknown = "发送状态待核对，未删除或重发。会话已有记录或仍在运行，请核对后继续。";
        bumpRt();
        return;
      }
      try { await api.chatSessionDelete(sid); } catch (error) {
        if (!ownsFirst(first)) return;
        first.unknown = `发送状态待核对，未删除或重发。${sendFailureText(error)}`;
        bumpRt();
        return;
      }
      if (!ownsFirst(first)) return;
      if (turn?.request.first === first) {
        rejectBeforeSend(turn);
        turns.current.delete(sid);
        messageCache.current.delete(sid);
        dropRuntime(sid); dropLiveStats(sid);
      }
      if (mounted.current && scopeRef.current === first.attempt.scope) void loadSessionPage(sessionsPageRef.current.keyword, "first", first.attempt.scope);
    }
    first.reject(reason);
  };
  const submitFirst = (text: string, refs: ContextRef[], atts: AttachmentMeta[]): Promise<boolean> => {
    const key = `${scope}:new`;
    if (sendLock.current || cfgLock.current || firstSubmissions.current.has(scope) || scopeRef.current !== scope
      || currentIdRef.current !== null || createPromise.current || !text.trim() && !atts.length || draftRef.current.trim() !== text.trim()) return Promise.resolve(false);
    const cfg = resolveDraftSendConfig();
    const invalid = validateDraftSendConfig(cfg);
    if (invalid) { toast(invalid, "err"); return Promise.resolve(false); }
    const attempt = createSendDraftAttempt({ scope, sessionId: null, draftKey: key, originalText: draftRef.current,
      refs, atts, textRevision: 0, composerRevision: 0 });
    const payload = { ...fillProjectDraft(getProjectDraft()), ...cfg, text: attempt.originalText, refs: attempt.refs, atts: attempt.atts };
    const input = overlay.scopeRef.current?.querySelector<HTMLTextAreaElement>("textarea.chat-ta");
    const selection = input && { start: input.selectionStart, end: input.selectionEnd, direction: input.selectionDirection, top: input.scrollTop };
    return new Promise<boolean>(resolve => {
      const first: FirstSubmission = {
        attempt, intent: selectionFence.current.begin(), phase: "准备发送", cancelled: false, dispatched: false, resolve,
        preview: [mkMsg({ role: "user", id: attempt.attemptId, content: attempt.originalText, refs: attempt.refs,
          attachments: attempt.atts, createdAt: attempt.submittedAt, submittedAt: attempt.submittedAt })],
        reject: reason => {
          if (!ownsFirst(first)) return;
          const restored = restoreRejectedDraft(attempt);
          const retained = firstFeedback.current.get(scope)?.retained ?? [];
          if (!restored) retained.push(attempt);
          firstFeedback.current.set(scope, { retained, notice: first.cancelled ? "已停止，消息未发送。" : "发送失败，消息未写入。" });
          firstSubmissions.current.delete(scope);
          const current = { ...payload, text: drafts.get(key) ?? "", ...getComposerDraft(key),
            revision: projectDraftRevisions.current.get(scope) ?? payload.revision };
          if (mounted.current && scopeRef.current === scope) {
            setProjectDraftValue(current, scope);
            if (!currentIdRef.current) {
              projectDraftActive.current = true;
              projectDraftTouched.current = true;
              if (reason && !first.cancelled) toast(reason, "err");
              const version = draftVersions.get(key);
              if (restored && input && selection) requestAnimationFrame(() => {
                if (!input.isConnected || scopeRef.current !== scope || currentIdRef.current || !selectionFence.current.accepts(first.intent)
                  || draftVersions.get(key) !== version || document.activeElement !== input) return;
                input.setSelectionRange(selection.start, selection.end, selection.direction);
                input.scrollTop = selection.top;
              });
            }
          }
          if (first.meta || !restored) void persistProjectDraftNow(props.projectId, scope, current).catch(error => {
            if (scopeRef.current === scope) toast(`草稿仅保留在本地：${sendFailureText(error)}`, "err");
          });
          resolve(false);
        },
      };
      firstSubmissions.current.set(scope, first);
      if (!clearComposerDraft(key, { refs, atts })) { firstSubmissions.current.delete(scope); resolve(false); return; }
      ++loadSerial.current;
      cancelProjectDraftSave();
      onDraftChange("");
      attempt.textRevision = draftVersions.get(key) ?? 0;
      attempt.composerRevision = composerDraftRevision(key);
      bumpRt();
      void (async () => {
        const saved = await persistProjectDraftNow(props.projectId, scope, payload);
        if (!canDispatch(first)) return;
        if (!saved) throw new Error("项目草稿保存失败，未发送");
        const prepared = await enrichSendRefs(withTaskCliDirective(text), attempt.refs);
        if (!canDispatch(first)) return;
        if (!prepared.ok) throw new Error(prepared.message);
        first.promoting = true;
        try { first.meta = await createSessionFromDraft(cfg, saved.revision); }
        finally { first.promoting = false; }
        if (!canDispatch(first)) return checkRejectedFirst(first);
        const meta = first.meta;
        const runner = meta.runner ?? "cli";
        const permissionId = runner === "platform" ? platformSessionPermission(meta.permissionMode) : meta.permissionMode ?? "default";
        if (permissionId == null) throw new Error("请选择当前运行时支持的权限，草稿已保留");
        const worktreeExpected = worktreeStatus ? ["planned", "ready", "missing"].includes(worktreeStatus.state) : undefined;
        await dispatch({ first, draftAttempt: attempt, scope, sid: meta.id, runner, permissionId, worktreeExpected,
          text: prepared.text, refs: prepared.refs, atts: attempt.atts, model: meta.modelId, providerId: meta.providerId,
          effort: meta.effort, cliId: meta.cliId ?? null });
      })().catch(error => { if (ownsFirst(first)) void checkRejectedFirst(first, sendFailureText(error)); });
    });
  };
  /**
   * 发送核心：校验 CLI/模型/引用 → 组装请求 → 运行中按发送模式排队或打断 → 派发。
   * accept 回调只做“本次发送已受理”的善后，由调用方决定；
   * 重试/编辑重发传入空回调，避免影响当前草稿。
   */
  const performSend = async (
    text: string,
    refs: ContextRef[],
    atts: AttachmentMeta[],
    accept: (meta: SessionMeta) => void,
    draftAttempt?: SendDraftAttempt,
  ): Promise<boolean> => {
    if (curRef.current && (curRef.current.runner ?? "cli") === "cli" && retiredExecutor(curRef.current.cliId)) {
      toast(`此执行器已移除。${retiredExecutorText}`, "warn"); return false;
    }
    if ((!text.trim() && !atts.length) || sendLock.current || cfgLock.current) return false;
    sendLock.current = true;
    const targetScope = scope;
    let sendMeta: SessionMeta | undefined;
    try {
      const creating = !curRef.current;
      if (creating && ordinaryProjectDraft) return false;
      const meta = curRef.current ?? await createSession(true, props.featureTarget?.featureId, draftAttempt);
      sendMeta = meta;
      if (draftAttempt && !draftAttempt.sessionId) {
        if (drafts.has(draftAttempt.draftKey)) return false;
        bindSendDraftAttempt(draftAttempt, meta.id, `${targetScope}:${meta.id}`);
      }
      if (scopeRef.current !== targetScope) return false;
      if (creating && draftRuntime && ((meta.runner ?? "cli") !== draftRuntime.runner ||
        draftRuntime.runner === "cli" && meta.cliId !== draftRuntime.cliId)) {
        toast("已保留原草稿配置，请核对运行时后重新发送", "warn"); return false;
      }
      const sessionRunner = meta.runner ?? "cli";
      const permissionId = sessionRunner === "platform" ? platformSessionPermission(meta.permissionMode) : meta.permissionMode ?? "default";
      const invalid = validateDraftSendConfig({ ...meta, runner: sessionRunner, permissionId: permissionId ?? null });
      if (invalid || permissionId === null) { toast(invalid ?? "请选择当前运行时支持的权限，草稿已保留", "err"); return false; }
      const refsResult = await enrichSendRefs(text, refs);
      if (!refsResult.ok) { toast(refsResult.message, "err"); return false; }
      const { text: requestText, refs: enriched } = refsResult;
      // CR-104：优先沿用本会话已持久化的权限档位，再回退到前端最近一次选择。
      const worktreeExpected = worktreeStatus ? ["planned", "ready", "missing"].includes(worktreeStatus.state) : undefined;
      const request: PendingSend = { sid: meta.id, text: requestText, refs: enriched.map(r => ({ ...r })), atts: atts.map(a => ({ ...a })), model: meta.modelId, providerId: meta.providerId, effort: meta.effort, runner: sessionRunner, cliId: meta.cliId ?? null, permissionId: permissionId ?? null, worktreeExpected, scope: targetScope, draftAttempt };

      const active = turns.current.get(meta.id);
      if ((active && !active.finished) || await api.chatStatus(meta.id)) {
        if (sendMode === "queue") {
          const list = queues.current.get(meta.id) ?? []; list.push(request); queues.current.set(meta.id, list);
          if (viewing(meta.id, targetScope)) syncQueue(meta.id);
          accept(meta);
          return true;
        }
        const cancelled = queues.current.get(meta.id) ?? [];
        queues.current.delete(meta.id);
        if (viewing(meta.id, targetScope)) syncQueue(meta.id);
        for (const pending of cancelled) restoreQueued(pending, "立即发送取消了旧排队，内容已保留");
        const aborting = api.chatAbort(meta.id);
        const finishing = active && !active.finished ? finalize(active, undefined, true) : Promise.resolve();
        await aborting;
        await finishing;
        await waitSettled(meta.id);
      }
      const accepted = await dispatch(request);
      if (accepted) accept(meta);
      return accepted;
    } catch (e) {
      if (draftAttempt && !draftAttempt.accepted) {
        const retained = retainRejectedAttempt(draftAttempt, sendMeta);
        if (!retained) restoreRejectedDraft(draftAttempt);
        if (viewing(draftAttempt.sessionId ?? currentIdRef.current ?? "", targetScope) || draftAttempt.sessionId == null) {
          toast(retained ? "发送未受理；原稿已保留在暂停待发队列，可回查或编辑后重发" : "发送失败，草稿已恢复", "err");
        }
      } else toast(String(e), "err");
      return false;
    }
    finally { sendLock.current = false; }
  };
  const startSend = async (text: string, refs: ContextRef[], atts: AttachmentMeta[]): Promise<boolean> => {
    if (sendLock.current || cfgLock.current || scopeRef.current !== scope || (!text.trim() && !atts.length)) return false;
    const targetScope = scope;
    const sid = currentIdRef.current;
    const key = `${targetScope}:${sid ?? "new"}`;
    const originalDraft = draftRef.current;
    if (originalDraft.trim() !== text.trim()) return false;
    const input = overlay.scopeRef.current?.querySelector<HTMLTextAreaElement>("textarea.chat-ta");
    const selection = input ? { start: input.selectionStart, end: input.selectionEnd, direction: input.selectionDirection, scrollTop: input.scrollTop, focused: document.activeElement === input } : null;
    // 普通项目的首条提交走独立的、同步预显的事务；此处只处理续聊和非项目草稿。
    const snapshot = createSendDraftAttempt({ scope: targetScope, sessionId: sid, draftKey: key,
      originalText: originalDraft, refs, atts, textRevision: 0, composerRevision: 0 });
    if (!clearComposerDraft(key, { refs, atts })) return false;
    onDraftChange("");
    snapshot.textRevision = draftVersions.get(key) ?? 0;
    snapshot.composerRevision = composerDraftRevision(key);
    void saveDraftNow(targetScope);
    const ok = await performSend(withTaskCliDirective(text), snapshot.refs, snapshot.atts, () => {}, snapshot);
    if (ok || snapshot.accepted) return true;
    const targetKey = snapshot.draftKey;
    const current = { scope: snapshot.scope, sessionId: snapshot.sessionId, draftKey: targetKey,
      text: drafts.get(targetKey) ?? "", textRevision: draftVersions.get(targetKey) ?? 0,
      composerRevision: composerDraftRevision(targetKey), hasExtras: hasComposerDraftExtras(targetKey) };
    if (!snapshot.retained && shouldRestoreSendDraft(snapshot, current)
      && restoreComposerDraftIfUnchanged(targetKey, snapshot.composerRevision, snapshot.refs, snapshot.atts)) {
      drafts.set(targetKey, snapshot.originalText);
      draftVersions.set(targetKey, current.textRevision + 1);
      if (mounted.current && scopeRef.current === targetScope && currentIdRef.current === snapshot.sessionId) {
        onDraftChange(snapshot.originalText);
        const version = draftVersions.get(targetKey);
        requestAnimationFrame(() => {
          if (!selection || !input?.isConnected || scopeRef.current !== targetScope || currentIdRef.current !== snapshot.sessionId
            || draftVersions.get(targetKey) !== version) return;
          input.setSelectionRange(selection.start, selection.end, selection.direction);
          if (selection.focused && (document.activeElement === input || document.activeElement === document.body)) input.focus({ preventScroll: true });
          input.scrollTop = selection.scrollTop;
        });
      }
      if (snapshot.sessionId) void persistDraft(snapshot.sessionId, snapshot.originalText);
    }
    return false;
  };
  /** 消息级“重试”：从出错消息回溯到上一轮用户输入，用同一发送链路作为新回合重发。 */
  const retryTurn = async (errorMsgId: string) => {
    const at = msgs.findIndex(m => m.id === errorMsgId);
    const from = at >= 0 ? at : msgs.length;
    let user: UiMessage | null = null;
    for (let i = from - 1; i >= 0; i -= 1) {
      if (msgs[i].role === "user") { user = msgs[i]; break; }
    }
    if (!user) { toast("找不到对应的上一轮用户输入，无法重试", "warn"); return; }
    const ok = await performSend(user.content ?? "", user.refs ?? [], user.attachments ?? [], () => {});
    if (!ok) toast("重试未发送成功，请检查提示后重试", "warn");
  };
  /** 消息级“编辑重发”：填入 Composer 并标记编辑中；提交时按编辑后文本作为新回合发送。 */
  const onEditUserMessage = (msgId: string, text: string) => {
    const target = msgs.find(m => m.id === msgId && m.role === "user");
    if (!target) { toast("找不到要编辑的用户消息", "warn"); return; }
    editPrevDraft.current = draftRef.current;
    onDraftChange(text ?? target.content ?? "");
    if (target.refs?.length || target.attachments?.length) {
      restoreComposerDraft(`${scope}:${cur?.id ?? "new"}`, target.refs ?? [], target.attachments ?? []);
    }
    const state = { id: msgId };
    editingMsgRef.current = state; setEditingMsg(state);
    requestAnimationFrame(() => {
      if (visibleRef.current) overlay.scopeRef.current?.querySelector<HTMLTextAreaElement>("textarea.chat-ta")?.focus({ preventScroll: true });
    });
  };
  const cancelEditUserMessage = () => {
    editingMsgRef.current = null; setEditingMsg(null);
    onDraftChange(editPrevDraft.current);
  };
  const stopSend = async () => {
    const sid = currentIdRef.current;
    const first = sid ? turns.current.get(sid)?.request.first : firstSubmissions.current.get(scope);
    if (first && !first.attempt.accepted) {
      first.cancelled = true;
      if (first.dispatched) await abortFirst(first);
      else if (!first.promoting) await checkRejectedFirst(first);
      return;
    }
    if (!sid) return;
    // 用户停止也取消待发送队列，保留文本到原会话；不能停完立即又自动发送。
    const pending = queues.current.get(sid) ?? [];
    queues.current.delete(sid); syncQueue(sid);
    for (const request of pending) restoreQueued(request, "已取消排队，内容已恢复到草稿");
    const turn = turns.current.get(sid);
    if (first && turn && !turn.finished) {
      first.cancelled = true;
      await abortFirst(first);
      return;
    }
    try {
      const aborting = api.chatAbort(sid);
      const finishing = turn && !turn.finished ? finalize(turn, undefined, true) : Promise.resolve();
      await aborting;
      await finishing;
      // 重新打开的轮次由状态轮询读取宿主终态以及原审批回执。
    } catch (e) { toast(String(e), "err"); }
  };
  const decideApproval = async (approval: PendingApproval, decision: "allowOnce" | "deny") => {
    const key = approvalKey(approval);
    const owned = messageCache.current.get(approval.sessionId)?.some(row => row.id === approvalMessageId(approval) && row.approvalStatus === "pending");
    if (!viewing(approval.sessionId) || !owned || approvalDecisions.current.has(key) || approval.expiresAt != null && Date.now() >= approval.expiresAt) return;
    approvalDecisions.current.add(key);
    setApprovalBusy(previous => ({ ...previous, [key]: true }));
    setApprovalErrors(previous => { if (!(key in previous)) return previous; const next = { ...previous }; delete next[key]; return next; });
    try {
      if (approval.source === "server") {
        await api.serverDecideChatApproval(approval.requestId, decision === "allowOnce" ? "approve" : "reject",
          approval.sessionId, approval.turnId, approval.toolId);
      } else {
        await api.chatApproveTool(approval.requestId, decision, approval.sessionId, approval.turnId, approval.toolId);
      }
    } catch (error) {
      if (!approvalDecisions.current.has(key)) return;
      clearApprovalDecision(key);
      setApprovalErrors(previous => ({ ...previous, [key]: `提交审批失败：${sendFailureText(error)}` }));
    }
  };

  /* ---------- 队列面板操作（真实作用于 queues.current；后端未提供队列持久化） ---------- */
  const removeQueued = (index: number) => {
    const sid = currentIdRef.current; if (!sid) return;
    const list = queues.current.get(sid) ?? [];
    if (index < 0 || index >= list.length) return;
    list.splice(index, 1);
    if (!list.length) queues.current.delete(sid);
    syncQueue(sid);
  };
  const editQueued = (index: number, text: string) => {
    const sid = currentIdRef.current; if (!sid) return;
    const next = text.trim();
    if (!next) { toast("排队消息不能为空", "warn"); return; }
    const list = queues.current.get(sid) ?? [];
    if (!list[index]) return;
    const request = list[index];
    list[index] = { ...request, text: next, ...(request.draftAttempt ? { draftAttempt: { ...request.draftAttempt, originalText: next } } : {}) };
    syncQueue(sid);
  };
  const toggleQueuePause = () => {
    const next = !queuePausedRef.current;
    queuePausedRef.current = next; setQueuePaused(next);
    if (!next) void drainQueue();
  };
  /** 恢复暂停后若当前会话已静止，补发队首一条。 */
  const drainQueue = async () => {
    const sid = currentIdRef.current;
    if (!sid || queuePausedRef.current || sendLock.current) return;
    const active = turns.current.get(sid);
    try {
      if ((active && !active.finished) || await api.chatStatus(sid)) return; // 运行中，等本轮收尾再续
    } catch { return; }
    const list = queues.current.get(sid) ?? [];
    const next = list.shift();
    if (!next) return;
    if (!list.length) queues.current.delete(sid); else queues.current.set(sid, list);
    syncQueue(sid);
    try { if (!await dispatch(next)) restoreQueued(next, "队列消息发送失败，内容已恢复为草稿"); }
    catch (e) { restoreQueued(next, String(e)); }
    syncQueue(sid);
  };
  /** 立即发送某条排队消息：先按停止语义收尾当前回合，再派发该条；其余保持排队。 */
  const sendQueuedNow = async (index: number) => {
    const sid = currentIdRef.current;
    if (!sid || sendLock.current) return;
    const list = queues.current.get(sid) ?? [];
    const item = list[index];
    if (!item) return;
    list.splice(index, 1);
    if (!list.length) queues.current.delete(sid); else queues.current.set(sid, list);
    syncQueue(sid);
    sendLock.current = true;
    const prevPaused = queuePausedRef.current;
    queuePausedRef.current = true; // 收尾当前回合时不自动再发下一条
    try {
      const active = turns.current.get(sid);
      if ((active && !active.finished) || await api.chatStatus(sid)) {
        const aborting = api.chatAbort(sid);
        const finishing = active && !active.finished ? finalize(active, undefined, true) : Promise.resolve();
        await aborting; await finishing; await waitSettled(sid);
      }
      queuePausedRef.current = prevPaused;
      try { if (!await dispatch(item)) restoreQueued(item, "立即发送失败，内容已恢复为草稿"); }
      catch (e) { restoreQueued(item, String(e)); }
      if (!queuePausedRef.current) void drainQueue();
    } catch (e) {
      restoreQueued(item, String(e));
    } finally {
      queuePausedRef.current = prevPaused;
      sendLock.current = false;
      syncQueue(sid);
    }
  };

  // 恢复的运行没有本地 Channel 时，从宿主读取审批与终态。
  const runningIdsKey = runningIds.join(",");
  useEffect(() => {
    if (!runningIds.length) return;
    let alive = true;
    const inFlight = new Set<string>();
    const timer = window.setInterval(() => {
      for (const sid of runningIds) {
        const local = turns.current.get(sid);
        if (local && !local.finished || inFlight.has(sid)) continue;
        const token = loadSerial.current, generation = getRuntime(sid).generation;
        const current = () => alive && mounted.current && scopeRef.current === scope
          && generation === getRuntime(sid).generation && turns.current.get(sid) === local;
        const selected = () => current() && token === loadSerial.current && viewing(sid, scope);
        inFlight.add(sid);
        void api.chatStatus(sid).then(async busy => {
          if (!current() || (busy && (local || !selected()))) return;
          if (selected()) {
            const snapshot = await api.chatMessages(sid);
            if (!selected()) return;
            rawMessageCache.current.set(sid, snapshot);
            const previous = messageCache.current.get(sid) ?? [];
            let rows = syncMessages(sid, snapshot);
            if (!busy && rows.some(row => row.approvalStatus === "pending")) {
              rows = rows.map(row => row.approvalStatus === "pending" ? { ...row, approvalStatus: "ended" as const } : row);
              messageCache.current.set(sid, rows);
            }
            if (!previous.some(row => row.approvalStatus === "pending") && rows.some(row => row.approvalStatus === "pending")) {
              rememberComposerSelection(sid);
              overlay.close(false);
            }
            for (const row of rows) {
              if (row.approvalRequest && row.approvalStatus !== "pending") clearApprovalDecision(approvalKey(row.approvalRequest));
            }
            setMsgs(rows);
          }
          if (!busy && current()) {
            setRunningIds(prev => prev.filter(x => x !== sid));
            // CR-211：若刚结束的会话正是当前查看会话，再拉一次终态消息，防止与 busy 轮询或旧列表回执交错时漏掉最后回复。
            if (viewing(sid, scope)) {
              try {
                const finalSnapshot = await api.chatMessages(sid);
                if (mounted.current && scopeRef.current === scope && viewing(sid, scope)) {
                  rawMessageCache.current.set(sid, finalSnapshot);
                  let finalRows = syncMessages(sid, finalSnapshot);
                  if (finalRows.some(row => row.approvalStatus === "pending")) {
                    finalRows = finalRows.map(row => row.approvalStatus === "pending" ? { ...row, approvalStatus: "ended" as const } : row);
                    messageCache.current.set(sid, finalRows);
                  }
                  setMsgs(finalRows);
                }
              } catch { /* 读取终态消息失败时保留当前显示 */ }
            }
            try {
              const { meta, readRevision } = await readSessionSnapshot(sid);
              if (mounted.current && scopeRef.current === scope) {
                const fresh = selectionFence.current.fromTitleRead(meta, readRevision);
                updateSessionRow(fresh, scope);
                if (viewing(sid, scope)) {
                  void refreshSessionStats(sid, scope);
                  void markRead(fresh, scope);
                }
              }
            } catch { /* 读取元信息失败时保留最新列表快照 */ }
            notifyChatSessionsChanged({ projectId: props.projectId, sessionId: sid });
          }
        }).catch(() => {}).finally(() => inFlight.delete(sid));
      }
    }, 1000);
    return () => { alive = false; window.clearInterval(timer); };
  }, [runningIdsKey, scope]);

  const publishConfiguration = (snapshot: SessionMeta, readRevision: number) => {
    if (!mounted.current || scopeRef.current !== scope) return;
    const meta = selectionFence.current.fromTitleRead(snapshot, readRevision);
    selectionFence.current.confirm(meta);
    if (curRef.current?.id === meta.id) curRef.current = meta;
    updateSessionRow(meta);
  };

  const switchRuntime = async (target: Parameters<Parameters<typeof ModelPicker>[0]["onRuntimeChange"]>[0]) => {
    if (retiredSession) { toast(retiredExecutorText, "warn"); return; }
    if (cfgLock.current || sendLock.current || executionLocked || createPromise.current) {
      toast("当前会话配置暂时锁定，请稍后重试", "warn"); return;
    }
    const meta = curRef.current;
    if (!meta) {
      if (ordinaryProjectDraft) {
        const base = fillProjectDraft(getProjectDraft());
        const cliId = target.runner === "cli" ? target.cliId : null;
        const permissionId = target.runner === "platform"
          ? platformPermissionChoice(base.permissionId) ?? savedPlatformPermission ?? "limited"
          : savedCliPermissions[cliId ?? ""] ?? "default";
        const candidates = compatibleModels(models, cliId, target.runner);
        const next = candidates[0] ?? null;
        updateDraftConfig({
          runner: target.runner,
          cliId,
          providerId: next?.providerId ?? null,
          modelId: next?.modelId ?? null,
          effort: next ? (next.defaultEffort ?? effectiveEfforts(next.efforts)[0] ?? null) : null,
          permissionId,
        });
        return;
      }
      setRuntimeDraft({ ...target, scope }); return;
    }
    const sameRunner = target.runner === (meta.runner ?? "cli");
    if (sameRunner && (target.runner === "platform" || target.cliId === meta.cliId)) return;
    if (meta.messageCount > 0 || meta.binding) {
      if (sameRunner && target.runner === "cli") setCliSwitchTarget({ cliId: target.cliId, sessionId: meta.id });
      else toast("已有消息或绑定的会话不能切换运行时；请新建会话", "warn");
      return;
    }
    cfgLock.current = true; setCfgBusy(true);
    try {
      const readRevision = selectionFence.current.readRevision();
      if ((meta.sessionRole ?? "ordinary") === "ordinary" && !meta.featureId) {
        publishConfiguration(await api.chatSessionConfigure({ id: meta.id, ...target }), readRevision);
      } else {
        await api.chatSessionUpdate({ id: meta.id, ...target });
        const snapshot = await readSessionSnapshot(meta.id);
        publishConfiguration(snapshot.meta, snapshot.readRevision);
      }
    } catch (e) { toast(String(e), "warn"); }
    finally { cfgLock.current = false; setCfgBusy(false); }
  };

  const applyCfg = async (patch: { providerId?: string; modelId?: string; effort?: string; permissionId?: string; expectedProviderId?: string; expectedModelId?: string }): Promise<boolean> => {
    if (retiredSession) { toast(retiredExecutorText, "warn"); return false; }
    if (cfgLock.current || sendLock.current || executionLocked || createPromise.current) {
      toast("当前会话仍有运行中的请求或子任务，配置已锁定；完成后再调整", "warn"); return false;
    }
    cfgLock.current = true; setCfgBusy(true);
    try {
      if (!curRef.current && ordinaryProjectDraft) {
        if (patch.permissionId !== undefined) {
          const valid = currentRunner === "platform"
            ? platformPermissionChoice(patch.permissionId) !== null
            : currentCliId !== null && permissionOptions(currentCliId).some(option => option.id === patch.permissionId && option.enabled);
          if (!valid) throw new Error("已保留原草稿运行时，请重新选择会话权限");
          updateDraftConfig({ permissionId: patch.permissionId });
          return true;
        }
        const base = fillProjectDraft(getProjectDraft());
        const providerId = patch.providerId ?? base.providerId ?? null;
        const modelId = patch.modelId ?? base.modelId ?? null;
        if (!providerId || !modelId) throw new Error("请先选择可用模型");
        const candidate = compatibleModels(models, currentCliId, currentRunner, { providerId, modelId })
          .find(m => m.providerId === providerId && m.modelId === modelId);
        if (!candidate) throw new Error("会话模型已失效，请重新选择可用模型");
        const efforts = effectiveEfforts(candidate.efforts);
        const sameModel = base.providerId === providerId && base.modelId === modelId;
        let effort: string | null = patch.effort !== undefined
          ? patch.effort
          : (sameModel && base.effort && efforts.includes(base.effort) ? base.effort : candidate.defaultEffort ?? efforts[0] ?? null);
        if (effort && !efforts.includes(effort)) {
          if (patch.effort !== undefined) throw new Error("思考档位已失效，请重新选择");
          effort = null;
        }
        updateDraftConfig({ providerId, modelId, effort });
        return true;
      }
      const meta = curRef.current ?? await createSession(true, props.featureTarget?.featureId);
      const selection = selectionFence.current.current();
      const accepts = () => viewing(meta.id, scope) && selectionFence.current.accepts(selection);
      if (!accepts()) return false;
      const readRevision = selectionFence.current.readRevision();
      const { permissionId, ...modelPatch } = patch;
      if (permissionId !== undefined) {
        const isPlatform = meta.runner === "platform";
        const permissionMatchesRunner = isPlatform
          ? platformPermissionChoice(permissionId) !== null && currentRunner === "platform"
          : currentRunner === "cli" && meta.cliId === currentCliId;
        if (!permissionMatchesRunner) throw new Error("已保留原草稿运行时，请重新选择会话权限");
        const updated = await api.chatSessionSetPermission(meta.id, permissionId);
        if (!accepts()) return false;
        publishConfiguration(updated, readRevision);
      } else if ((meta.sessionRole ?? "ordinary") === "ordinary" && !meta.featureId) {
        const updated = await api.chatSessionConfigure({ id: meta.id, ...modelPatch });
        if (!accepts()) return false;
        publishConfiguration(updated, readRevision);
        window.dispatchEvent(new CustomEvent("app:settings-changed", { detail: { keys: ["chat.lastModel"] } }));
      } else {
        await api.chatSessionUpdate({ id: meta.id, ...modelPatch });
        if (!accepts()) return false;
        const snapshot = await readSessionSnapshot(meta.id);
        if (!accepts()) return false;
        publishConfiguration(snapshot.meta, snapshot.readRevision);
      }
      return true;
    } catch (e) { toast(String(e), "warn"); return false; }
    finally { cfgLock.current = false; setCfgBusy(false); }
  };

  // CR-101 R-CR101-8：生成中按 1s 节拍采样实时流速（与 DSH 统计行同一节拍）。
  // 每次 tick 先 observe 再触发重渲染，保证渲染读到的是刚推进的发布值；
  // 停止/结束时清定时器，终态不再增长（markStreamEnd 已清中间态）。
  useEffect(() => {
    if (!running || !cur?.id) return;
    const sid = cur.id;
    const beat = () => {
      tickLiveRate(sid);
      setLiveTick(n => n + 1);
    };
    beat();
    const timer = window.setInterval(beat, 1_000);
    return () => window.clearInterval(timer);
  }, [running, cur?.id]);

  const statsData = useMemo(() => {
    const model = models.find(m => m.providerId === cur?.providerId && m.modelId === cur?.modelId);
    // DSH turns 只由权威 closed step 投影；当前消息未保留该元信息时为未知。
    const persisted = statsSnapshot?.sessionId === cur?.id ? statsSnapshot : null;
    const closedStats = persisted ?? projectSessionStats(msgs, { sessionId: cur?.id });
    // CR-101 R-CR101-10/11：只在生成中给实时流速；闭合后 markStreamEnd 已清空中间态，
    // 这里再按运行态兜底，避免历史残留被当成实时值。
    const live = curRt && running ? liveTps(curRt) : null;
    const observed = cur ? liveStatsFor(cur.id).project() : null;
    const cli = (cur?.runner ?? "cli") === "cli";
    return {
      rounds: Math.max(persisted?.acceptedRounds ?? 0, observed?.rounds ?? 0) || closedStats.rounds,
      steps: running ? observed?.steps ?? closedStats.steps : closedStats.steps ?? observed?.steps ?? null,
      activeSteps: observed?.activeSteps ?? 0, running,
      scopeLabel: observed?.rounds ? observed.scope : undefined,
      statsSource: closedStats.source, msgs: msgs.length,
      modelMs: running ? observed?.modelMs ?? null : persisted?.modelMs ?? observed?.modelMs ?? null,
      toolMs: observed?.toolMs ?? (curRt?.timingKnown ? curRt.toolMs : null),
      ttftMs: running ? observed?.ttftMs ?? null : observed?.ttftMs ?? persisted?.ttftMs ?? null,
      timingSource: persisted ? "平台逐生成步骤测量；模型用时仅完整覆盖才累计，TTFT/TPS取最近闭合步骤" : "权威生成计时未上报",
      // CR-068 J10：TPS 只在「本轮输出 tokens + 生成窗口」都已知时给值，否则保持未知。
      tps: running ? null : persisted?.tps ?? null,
      liveTps: live?.tps ?? null, liveEstimated: live?.estimated ?? false,
      tokensIn: curRt?.usageKnown ? curRt.tokensIn : null, tokensOut: curRt?.usageKnown ? curRt.tokensOut : null,
      cacheRead: curRt?.cacheKnown ? curRt.cacheRead : null,
      // 上下文是最近一次请求上报的当前窗口占用，不是累计 tokens；上限只认模型声明的 contextWindow。
      contextUsed: curRt?.lastPromptTokens ?? null,
      contextLimit: model?.contextWindow ?? null,
    };
  }, [msgs, statsSnapshot, cur?.id, cur?.providerId, cur?.modelId, models, running, runtimeRevision, liveTick, curRt?.tokensIn, curRt?.tokensOut, curRt?.cacheRead, curRt?.timingKnown, curRt?.ttftMs, curRt?.lastPromptTokens, curRt?.lastOutTokens, curRt?.lastGenMs]);
  const agentRows = curRt?.subagents ?? [], bgRows = curRt?.background ?? [];
  const bgCount = bgRows.length;
  const activeTurn = cur ? turns.current.get(cur.id) : undefined;
  const showRunWatch = working && !!activeTurn && (currentRunner === "cli" || agentRows.some(row => row.status === "运行中"));
  const newButton = <button className="chat-iconbtn" title="新会话" aria-label="新会话" onClick={newSession}><Icon name="plus" /></button>;
  // 后端只读横幅：配额文本；无真实配额时 actionStatus.quota 为 null，不渲染。
  const quotaText = actionStatus?.quota
    ? (actionStatus.quota.used != null && actionStatus.quota.limit != null
      ? `${actionStatus.quota.used} / ${actionStatus.quota.limit} ${actionStatus.quota.label}`
      : actionStatus.quota.detail ?? actionStatus.quota.label)
    : "";
  /* CR-171：跨模块一键投喂上下文（编码区 Ctrl+L 选区 / 需求页引用 / 服务器终端报错日志）。 */
  useEffect(() => {
    const onInject = (event: Event) => {
      const detail = (event as CustomEvent<InjectAiContextDetail>).detail;
      if (!detail) return;
      if (detail.projectId && detail.projectId !== props.projectId) return;
      if (detail.serverId && detail.serverId !== props.serverId) return;
      if (!detail.projectId && !detail.serverId && (props.projectId || props.serverId)) return;
      const draftKey = `${scope}:${curRef.current?.id ?? "new"}`;
      if (detail.ref) {
        restoreComposerDraft(draftKey, [detail.ref], []);
      }
      if (detail.appendText) {
        const nextText = draftRef.current
          ? `${draftRef.current.replace(/\s+$/, "")}\n${detail.appendText.replace(/^\n+/, "")}`
          : detail.appendText.replace(/^\n+/, "");
        onDraftChange(nextText);
      }
      if (detail.focus !== false) {
        window.requestAnimationFrame(() => {
          const ta = overlay.scopeRef.current?.querySelector<HTMLTextAreaElement>("textarea.chat-ta");
          if (ta) {
            ta.focus({ preventScroll: true });
            const len = ta.value.length;
            ta.setSelectionRange(len, len);
          }
        });
      }
    };
    window.addEventListener(INJECT_AI_CONTEXT_EVENT, onInject);
    return () => window.removeEventListener(INJECT_AI_CONTEXT_EVENT, onInject);
  });

  const loadOlderMessages = async () => {
    const sid = cur?.id;
    if (!sid || loadingOlder) return;
    const cursor = olderCursors[sid];
    if (!cursor) return;
    setLoadingOlder(true);
    try {
      const page = await loadChatMessagesOlder(sid, cursor.beforeCreatedAt, cursor.beforeRowId, 80, 65536);
      if (!viewing(sid, scope)) return;
      const existing = rawMessageCache.current.get(sid) ?? [];
      const seen = new Set(existing.map(m => m.id));
      const merged = [...page.items.filter(m => !seen.has(m.id)), ...existing];
      rawMessageCache.current.set(sid, merged);
      setOlderCursors(prev => ({
        ...prev,
        [sid]: page.hasMore && page.nextBeforeCreatedAt != null && page.nextBeforeRowId != null
          ? { beforeCreatedAt: page.nextBeforeCreatedAt, beforeRowId: page.nextBeforeRowId }
          : null,
      }));
      setMsgs(syncMessages(sid, merged));
    } catch (e) {
      toast(sendFailureText(e), "warn");
    } finally {
      setLoadingOlder(false);
    }
  };

  const confirmRestoreTurn = async () => {
    if (!restoreDialog || !cur || restoreDialog.busy) return;
    const { userMsg, checkpoint, restoreFiles } = restoreDialog;
    setRestoreDialog(prev => prev ? { ...prev, busy: true } : null);
    try {
      const fallbackCp = checkpoint ?? checkpoints.find(cp => cp.createdAt <= (userMsg.createdAt ?? Infinity)) ?? checkpoints[0] ?? null;
      if (restoreFiles && !fallbackCp) {
        toast("未找到可用的 Git 代码检查点，请改选「仅回退对话」", "warn");
        setRestoreDialog(prev => prev ? { ...prev, busy: false } : null);
        return;
      }
      const res = await api.chatCheckpointRestore({
        sessionId: cur.id,
        checkpointId: fallbackCp?.id ?? "",
        restoreFiles: Boolean(restoreFiles && fallbackCp),
        truncateMessagesFrom: userMsg.id,
      });
      setRestoreDialog(null);
      onDraftChange(userMsg.content);
      if (userMsg.refs?.length) {
        restoreComposerDraft(`${scope}:${cur.id}`, userMsg.refs, []);
      }
      const page = await loadChatMessagesInitial(cur.id, 100, 65536);
      rawMessageCache.current.set(cur.id, page.items);
      setMsgs(syncMessages(cur.id, page.items));
      const { meta: refreshed, readRevision } = await readSessionSnapshot(cur.id);
      updateSessionRow(selectionFence.current.fromTitleRead(refreshed, readRevision), scope);
      if (props.projectId && !props.office) {
        void safeListCheckpoints(cur.id).then(setCheckpoints);
        refreshWorkspaceChanges(cur.id, scope);
      }
      toast(
        res.restoredFiles
          ? `已回退到此轮之前并恢复代码文件（原发言已放回输入框，已自动保存回退前备份快照）`
          : `已回退对话记录（已移除 ${res.deletedMessages} 条后续消息，原发言已放回输入框）`,
        "info",
      );
    } catch (e) {
      toast(sendFailureText(e), "err");
      setRestoreDialog(prev => prev ? { ...prev, busy: false } : null);
    }
  };

  const activeModelObj = useMemo(
    () => compatibleModels(models, currentCliId, currentRunner, { providerId: displayedProvider, modelId: displayedModel })
      .find(m => m.providerId === displayedProvider && m.modelId === displayedModel) ?? null,
    [models, currentCliId, currentRunner, displayedProvider, displayedModel],
  );
  const dynamicVisionEnabled = useMemo(
    () => resolveVisionEnabled(currentRunner, currentCliId, activeModelObj),
    [currentRunner, currentCliId, activeModelObj],
  );

  // 消息级交互回调：MessageList 按契约读取这三个可选 prop；此处仅提供，未在本文件改动其实现。
  const messageActions = {
    sessionKey: cur?.id ?? undefined,
    readOnly: retiredSession,
    onRetryTurn: (msgId: string) => { void retryTurn(msgId); },
    onEditUserMessage: (msgId: string, text: string) => { onEditUserMessage(msgId, text); },
    hasOlderMessages: Boolean(cur?.id && olderCursors[cur.id]),
    loadingOlderMessages: loadingOlder,
    onLoadOlderMessages: () => { void loadOlderMessages(); },
    checkpoints,
    onRestoreTurn: props.projectId && !props.office ? (userMsg: UiMessage, cp: ChatTurnCheckpoint | null) => {
      const matched = cp ?? checkpoints.find(item => item.createdAt <= (userMsg.createdAt ?? Infinity)) ?? null;
      setRestoreDialog({ userMsg, checkpoint: matched, restoreFiles: Boolean(matched), busy: false });
    } : undefined,
  };
  const waitingElsewhere = [...turns.current.values()].filter(turn => turn.sid !== cur?.id && turn.request.scope === scope && !turn.finished)
    .flatMap(turn => turn.msgs.flatMap(row => row.approvalStatus === "pending" && row.approvalRequest ? [row.approvalRequest] : []));
  const locateApproval = async () => {
    const target = waitingElsewhere[0];
    if (!target) return;
    const selection = loadSerial.current;
    try {
      const { meta, readRevision } = await readSessionSnapshot(target.sessionId);
      if (mounted.current && scopeRef.current === scope && selection === loadSerial.current && inSessionScope(meta, props.projectId, props.serverId)) void openSession(meta, undefined, readRevision);
    } catch (error) { toast(sendFailureText(error), "warn"); }
  };
  const draftView = Boolean(ordinaryProjectDraft && !cur && (projectDraft !== null || (sessionsPage.loading !== "first" && sessions.length === 0)));
  // CR-116：阅读列控制器（宽档可拖左右留白；中／窄档由容器宽度固定）。值仅存内存。
  const readingColumn = useReadingColumn(overlay.scopeRef);
  return <div ref={overlay.scopeRef} className={`chat-panel ${props.className ?? ""}`} hidden={props.visible === false} aria-label="AI 会话" data-ai-scope={scope} style={{ height: props.height ?? "100%", ...(props.width ? { width: Math.min(620, Math.max(320, props.width)) } : {}), ...readingColumn.style }}>
    <div className="chat-head">
      {props.variant !== "workbench" && <button className={`chat-iconbtn ${overlay.activeOverlay === "history" ? "active" : ""}`} data-chat-overlay-trigger="history" title="会话历史" aria-label="会话历史" aria-expanded={overlay.activeOverlay === "history"} onClick={e => { if (overlay.activeOverlay !== "history") void loadSessionPage("", "first"); overlay.toggle("history", e.currentTarget); }}><HistoryIcon /></button>}
      <AgentStatsMenu msgs={msgs} agents={agentRows} onOpen={id => { if (cur) props.onOpenAgent?.(cur.id, id); }} />
      {bgCount > 0 && <div className="chat-drop-wrap"><button className="chat-count-btn" data-chat-overlay-trigger="bg" aria-expanded={overlay.activeOverlay === "bg"} onClick={e => overlay.toggle("bg", e.currentTarget)}><Icon name="terminal" size={14} />{bgCount} 后台任务 <Icon name="chevronDown" size={12} /></button>
        {overlay.activeOverlay === "bg" && cur && <div className="chat-drop chat-drop-bg" data-chat-overlay="bg" role="dialog" aria-label="后台任务"><div className="chat-drop-h"><b>后台任务</b><span className="chat-drop-cap">仅本会话</span></div><div className="chat-drop-list">{[true, false].map(active => { const rows = bgRows.filter(b => (b.state === "运行中") === active); return <div className="chat-bg-group" key={String(active)}><div className="chat-bg-group-h"><span>{active ? "进行中" : "已结束"} {rows.length}</span>{!active && <button className="chat-bg-clear" disabled={!rows.length} onClick={() => { clearEndedBackground(cur.id); setBgOpenId(null); if (!getRuntime(cur.id).background.length) overlay.close(false); bumpRt(); }}>清空已结束</button>}</div>{!rows.length && <div className="chat-bg-empty">暂无记录</div>}{rows.map(b => <div className="chat-bg-row" key={b.id}><button className="chat-bg-head" aria-expanded={bgOpenId === b.id} onClick={() => setBgOpenId(prev => prev === b.id ? null : b.id)}><span className={`chat-bg-dot ${b.state === "运行中" ? "run" : b.state === "完成" ? "ok" : "fail"}`} /><span className="chat-bg-main"><b>{b.cmd}</b><span>{b.state} · 退出码 {b.exit} · {b.duration}</span></span><Icon name="chevronDown" size={12} /></button>{bgOpenId === b.id && <div className="chat-bg-detail"><span className="chat-bg-jobid">jobId {b.id}</span><pre>{b.output || "暂无输出"}</pre></div>}</div>)}</div>; })}</div><div className="chat-drop-f">{curRt?.recordsDemo ? "合成演示 · " : ""}只清展示，不终止任务</div></div>}
      </div>}
      <span className="spacer" />{cur?.sessionRole === "executor" && cur.featureId && <span className="chat-scope-tag" title={`执行特性：${cur.featureTitle ?? cur.featureId}；本会话仅实现该Feature`} aria-label={`执行特性：${cur.featureTitle ?? cur.featureId}，单特性执行会话`}>FEAT · <b>{cur.featureId}</b></span>}{draftView && <span className="chat-draft-badge" data-chat-draft-badge role="status">草稿</span>}<SessionMemoryMenu sessionId={cur?.id ?? null} projectId={props.projectId} messageCount={msgs.length} />{props.variant !== "workbench" && newButton}
    </div>
    <div className="chat-fade" />
    {/* 后端只读运行态横幅：仅在有真实数据时显示，空则不渲染。 */}
    {actionStatus && (actionStatus.runtimeExit || actionStatus.quota || actionStatus.pendingCommands.length > 0) && <div className="chat-action-banners" aria-label="运行状态横幅">
      {actionStatus.runtimeExit && <div className="chat-action-banner runtime-exit" role="alert"><b>运行时已退出</b><span>{actionStatus.runtimeExit.reason}：{actionStatus.runtimeExit.detail}</span></div>}
      {actionStatus.quota && <div className="chat-action-banner quota" role="status"><b>配额</b><span>{quotaText}</span></div>}
      {actionStatus.pendingCommands.length > 0 && <div className="chat-action-banner pending" role="status"><b>待发命令恢复</b><span>{actionStatus.pendingCommands.length} 条待发命令已由后端恢复</span></div>}
    </div>}
    {overlay.activeOverlay === "history" && <SessionHistory
      scopeId={scope}
      items={sessions}
      current={cur}
      currentId={cur?.id ?? null}
      draftRow={draftView ? { active: true, hasContent: draftHasContent } : null}
      total={sessionsPage.total}
      hasMore={sessionsPage.hasMore}
      loading={sessionsPage.loading}
      error={sessionsPage.error}
      keyword={sessionsPage.keyword}
      runningIds={runningIds}
      onLoadMore={() => void loadMoreSessions()}
      onSearch={searchSessions}
      onShowAll={showAllSessions}
      onRetry={retrySessions}
      onSwitch={openSession}
      onDelete={id => void deleteSession(id)}
      onCopyId={s => void copySessionId(s)}
      onFork={s => void forkSession(s)}
      onPin={s => void pinSession(s)}
      onRename={(s, title) => void renameSession(s, title)}
      onClose={() => overlay.close(true)}
    />}
    {draftView && !pendingFirst ? <div className="chat-msgs-wrap" data-chat-draft-welcome>
      <div className="chat-msgs chat-zcode-messages">
        <ChatWelcome projectInfo={props.projectInfo} office={props.office} restoredDraft={draftRestored} />
      </div>
      <ReadingColumnHandles controller={readingColumn} />
    </div> : <MessageList {...messageActions} projectInfo={props.projectInfo} office={props.office} stepsSlot={retiredSession ? <div className="chat-error-strip" role="status" aria-label="此执行器已移除">
      <div className="chat-error-strip-head"><span className="chat-error-strip-icon" aria-hidden>!</span>
        <div className="chat-error-strip-main"><span className="chat-error-strip-title">此执行器已移除</span><span className="chat-error-strip-desc">{retiredExecutorText}</span></div>
        <button type="button" className="chat-error-strip-toggle" aria-label="查看移除详情" aria-expanded={retiredDetails} onClick={() => setRetiredDetails(value => !value)}><span>›</span></button>
      </div>
      <div className="chat-error-strip-detail" hidden={!retiredDetails}><pre>{currentCliId === "antigravity" ? "CLI_CANCELLED" : "CLI_RETIRED"}</pre></div>
    </div> : undefined} msgs={pendingFirst?.preview ?? msgs} firstPhase={pendingFirst?.phase ?? activeTurn?.request.first?.phase} subagents={agentRows} subagentRevision={runtimeRevision} projectId={props.projectId} rootUri={props.rootUri} officeFiles={props.officeFiles} visible={props.visible} working={working} onOpenAgent={id => { if (cur) props.onOpenAgent?.(cur.id, id); }} columnHandles={<ReadingColumnHandles controller={readingColumn} />} />}
    <div className="chat-composer-wrap">
      {pendingFirst?.unknown && <div className="first-draft-feedback" role="status">{pendingFirst.unknown}</div>}
      {feedback && <div className="first-draft-feedback" role="status">{feedback.notice}
        {feedback.retained.length > 0 && <button type="button" disabled={!!draft || draftHasContent} onClick={() => {
          if (scopeRef.current !== scope || currentIdRef.current || draftRef.current || hasComposerDraftExtras(`${scope}:new`) || firstSubmissions.current.has(scope)) return;
          const original = feedback.retained.shift();
          if (!original) return;
          if (!feedback.retained.length) firstFeedback.current.delete(scope);
          setComposerDraft(`${scope}:new`, { refs: original.refs, atts: original.atts });
          onDraftChange(original.originalText);
        }}>恢复首发原稿</button>}
      </div>}
      {waitingElsewhere.length > 0 && <div className="chat-approval-locator" role="status">其他会话有 {waitingElsewhere.length} 项待审批。<button type="button" onClick={() => void locateApproval()}>查看待审批会话</button></div>}
      {showRunWatch && activeTurn && <CliRunWatch key={activeTurn.generation} turn={activeTurn} visible={props.visible !== false} onInspect={() => {
        const blocks = overlay.scopeRef.current?.querySelectorAll<HTMLDetailsElement>(".chat-turn-process");
        const process = blocks?.[blocks.length - 1];
        if (process) { process.open = true; process.scrollIntoView({ block: "nearest" }); }
      }} />}
      {cur && curRt && <>
        <TodoPanel items={[...curRt.plan.tasks.values(), ...curRt.plan.todos]} expanded={curRt.todoExpanded} onToggle={() => { curRt.todoExpanded = !curRt.todoExpanded; bumpRt(); }} assignments={taskCliAssignments} cliLabel={taskCliLabel} />
        {curRt.goal && curRt.goal.state !== "cancelled" && curRt.goal.state !== "complete" && <GoalBar key={curRt.goal.id} goal={curRt.goal} disarmed={!curRt.goalArmed} onEdit={text => { setGoal(cur.id, text); bumpRt(); }} onStateChange={state => { updateGoalState(cur.id, state); bumpRt(); }} onCleared={() => { composerFocusAfterClear.current = { sid: cur.id, scope }; }} />}
      </>}
      {queued > 0 && <ChatQueuePanel
        rows={queueRows}
        paused={queuePaused}
        folded={curRt?.queueFolded ?? false}
        onToggleFold={() => { if (curRt) { curRt.queueFolded = !curRt.queueFolded; bumpRt(); } }}
        onRemove={removeQueued}
        onEdit={editQueued}
        onSendNow={index => { void sendQueuedNow(index); }}
        onTogglePause={toggleQueuePause}
      />}
      {editingMsg && <div className="chat-edit-banner" role="status">
        <span>正在编辑用户消息；发送后将以编辑后的文本作为新回合提交，原历史保留。</span>
        <button type="button" onClick={cancelEditUserMessage}>取消编辑</button>
      </div>}
      {currentApproval && <ComposerApproval key={approvalKey(currentApproval)} request={currentApproval} count={pendingApprovals.length}
        pendingDecision={!!approvalBusy[approvalKey(currentApproval)]} error={approvalErrors[approvalKey(currentApproval)]}
        onDecide={decision => void decideApproval(currentApproval, decision)} onStop={() => void stopSend()} />}
      <div className="chat-composer-input" hidden={!!currentApproval}>
        <Composer taskCli={{ tasks: taskCliTasks, assignments: taskCliAssignments, cliCandidates: cliCands, sessionRunner: currentRunner, onAssignTaskCli: assignTaskCli, onOpenCliSettings: openCliSettings }} visionEnabled={dynamicVisionEnabled} scopeKey={`${scope}:${cur?.id ?? "new"}`} rootUri={props.rootUri} projectId={props.projectId} office={props.office} officeFiles={props.officeFiles} sessions={sessions} serverId={props.serverId} value={draft} streaming={running || !!pendingFirst} firstPending={!!pendingFirst} disabled={composerLocked} suspended={!!currentApproval} editingMessage={!!editingMsg} runner={currentRunner} workspaceChanges={cur && props.projectId && !props.office ? <WorkspaceChangesBar sessionId={cur.id} projectId={props.projectId} rootUri={props.rootUri} summary={wsChanges} loading={wsState.loading} error={wsState.error} onRefresh={() => refreshWorkspaceChanges(cur.id, scope)} /> : undefined} hat={{ gitStatus: visibleWorkspaceGit?.status, branches: visibleWorkspaceGit?.branches ?? [], worktree: worktreeStatus, projectTag: props.projectInfo ?? null, creating: running && worktreeStatus?.state === "planned", creationFailed: worktreeCreationFailed, locked: executionLocked || cfgBusy, onWorktreeChange: changeWorktree, onCopyWorktree: copyWorktree }} cliId={currentCliId} onCreateGoal={text => { void createGoal(text); }} onOpenGoal={() => setGoalDraft("")} onOpenSearchGrant={() => setSearchGrantOpen(true)} onChange={onDraftChange} onSend={async (text, refs, atts) => { const ok = await (ordinaryProjectDraft && !currentIdRef.current ? submitFirst : startSend)(text, refs, atts); if (ok && editingMsgRef.current) { editingMsgRef.current = null; setEditingMsg(null); } return ok; }} onStop={stopSend} renderControls={({ add, send }) => <ModelPicker addControl={add} sendControl={send} cliId={currentCliId} providerId={displayedProvider} modelId={displayedModel} effort={displayedEffort} cliCandidates={cliCands} models={models} permissionId={currentPermission} locked={executionLocked || cfgBusy || retiredSession} onChange={applyCfg} runner={currentRunner} onRuntimeChange={target => { void switchRuntime(target); }} platformPermission={platformPermission} onPlatformPermissionChange={permissionId => { void applyCfg({ permissionId }); }} />} onSessionSearch={async (q: string) => (await api.chatSessionsPage({ ...(props.projectId ? { projectId: props.projectId } : {}), ...(props.serverId ? { serverId: props.serverId } : {}), ...(q.trim() ? { keyword: q.trim() } : {}), limit: 20 })).items} />
      </div>

      {goalDraft !== null && <Modal title="创建目标" onClose={() => setGoalDraft(null)} footer={<>
        <button type="button" className="btn" onClick={() => setGoalDraft(null)}>取消</button>
        <button type="submit" form="chat-goal-create" className="btn primary" disabled={!goalDraft.trim()}>创建目标</button>
      </>}>
        <form id="chat-goal-create" className="chat-goal-create" onSubmit={e => { e.preventDefault(); void createGoal(goalDraft); }}>
          <textarea aria-label="目标内容" ref={element => element?.setAttribute("autofocus", "")} rows={3} value={goalDraft} onChange={e => setGoalDraft(e.target.value)} />
        </form>
      </Modal>}
      {cliSwitchTarget && <Confirm
        title="切换 CLI 将另建会话"
        message={`当前会话已有消息或原生绑定，不能原地更换 CLI。将另建一个会话继续（携带原模型配置，CLI 改为 ${cliSwitchTarget.cliId}）；本会话的历史与绑定保留不变。`}
        danger
        onOk={() => void switchCliNewSession(cliSwitchTarget)}
        onCancel={() => setCliSwitchTarget(null)}
      />}
      {searchGrantOpen && cur && <Modal title="搜索授权（本会话）" onClose={() => setSearchGrantOpen(false)}>
        <SessionSearchGrant sessionId={cur.id} />
      </Modal>}
      {restoreDialog && (
        <Modal
          title="回退到此轮之前"
          width={500}
          onClose={() => { if (!restoreDialog.busy) setRestoreDialog(null); }}
          footer={
            <>
              <button type="button" className="btn" disabled={restoreDialog.busy} onClick={() => setRestoreDialog(null)}>取消</button>
              <button type="button" className="btn primary" disabled={restoreDialog.busy} onClick={() => void confirmRestoreTurn()}>
                {restoreDialog.busy ? "正在回退…" : "确认回退"}
              </button>
            </>
          }
        >
          <div className="chat-restore-options">
            <p style={{ margin: "0 0 4px", fontSize: 12.5, color: "var(--ink-2)" }}>
              回退后，该轮及之后的对话将被清理，该轮用户指令会自动放回输入框供您重新编辑发送：
            </p>
            <button
              type="button"
              className={`chat-restore-choice ${!restoreDialog.restoreFiles ? "selected" : ""}`}
              onClick={() => setRestoreDialog(prev => prev ? { ...prev, restoreFiles: false } : null)}
            >
              <Icon name="message" size={16} />
              <div>
                <b>仅回退对话上下文</b>
                <small>只截断该轮及之后的聊天记录，完整保留工作目录中现有的代码文件修改。</small>
              </div>
            </button>
            <button
              type="button"
              className={`chat-restore-choice ${restoreDialog.restoreFiles ? "selected" : ""}`}
              disabled={!restoreDialog.checkpoint && checkpoints.length === 0}
              onClick={() => setRestoreDialog(prev => prev ? { ...prev, restoreFiles: true } : null)}
            >
              <Icon name="undo" size={16} />
              <div>
                <b>同时回退对话与工作区代码文件</b>
                <small>
                  {restoreDialog.checkpoint || checkpoints.length > 0
                    ? "将工作区代码文件恢复到该轮发送前的 Git 快照（执行前会自动创建一份保护备份快照）。"
                    : "当前会话暂无可用的 Git 代码检查点，仅支持回退对话。"}
                </small>
              </div>
            </button>
          </div>
        </Modal>
      )}
      <StatsBar data={statsData} />
      {!currentApproval && worktreeCreationFailed && <div className="chat-workspace-feedback" role="alert">
        Worktree 创建失败，草稿已保留。可重试，或切回本地。
      </div>}
      {!currentApproval && worktreeStatus?.state === "missing" && <div className="chat-workspace-feedback" role="alert">
        工作目录不可用。请恢复原目录，或新建会话。
      </div>}
    </div>
  </div>;
}

/**
 * 待发队列面板（CR-103）：展示当前会话的排队消息。
 * 数据来自 ChatPanel 的 queues.current（本机内存）；暂停/继续、编辑、删除、立即发送
 * 都是前端真实操作。后端目前没有队列持久化命令，所以没有“跨设备/重启恢复”。
 * CR-103 密度调整：每条消息固定单行（超宽截断省略，完整内容悬浮 title），操作收进行内；
 * 引用/附件以 🔗n/📎n 小标内联，暂停态由头部按钮统一表达；头部 ▾/▸ 可折叠
 * （折叠状态存 SessionRuntime.queueFolded，会话内记忆）；列表限高滚动，滚动条按
 * UI-SCROLL-001 由共享机制（src/components/scrollbar.ts）按需显示。
 */
function ChatQueuePanel(props: {
  rows: PendingSend[];
  paused: boolean;
  folded: boolean;
  onToggleFold: () => void;
  onRemove: (index: number) => void;
  onEdit: (index: number, text: string) => void;
  onSendNow: (index: number) => void;
  onTogglePause: () => void;
}) {
  const [editing, setEditing] = useState<{ index: number; text: string } | null>(null);
  if (!props.rows.length) return null;
  return <div className={`chat-queue-panel ${props.folded ? "folded" : ""}`} role="region" aria-label="待发队列">
    <div className="chat-queue-head">
      <span className="chat-queue-hleft">
        <button type="button" className="chat-queue-fold" aria-expanded={!props.folded} aria-label={props.folded ? "展开待发队列" : "收起待发队列"} title={props.folded ? "展开队列" : "收起队列"} onClick={props.onToggleFold}>{props.folded ? "▸" : "▾"}</button>
        <span className="chat-queue-title">待发队列 <b>{props.rows.length}</b></span>
      </span>
      <button type="button" className={`chat-queue-pause ${props.paused ? "paused" : ""}`} aria-pressed={props.paused} title={props.paused ? "继续自动发送队列" : "暂停自动发送队列"} onClick={props.onTogglePause}>{props.paused ? "继续" : "暂停"}</button>
    </div>
    {!props.folded && <ol className="chat-queue-list">
      {props.rows.map((row, index) => editing?.index === index ? <li key={`edit-${row.sid}-${index}`} className="chat-queue-item editing">
        <div className="chat-queue-edit">
          <textarea aria-label="编辑排队消息" value={editing.text} rows={2} onChange={e => setEditing({ index, text: e.target.value })} />
          <div className="chat-queue-edit-actions">
            <button type="button" onClick={() => { const text = editing.text.trim(); if (!text) return; props.onEdit(index, text); setEditing(null); }}>保存</button>
            <button type="button" onClick={() => setEditing(null)}>取消</button>
          </div>
        </div>
      </li> : <li key={`${row.sid}-${index}`} className="chat-queue-item">
        {(row.refs.length > 0 || row.atts.length > 0) && <span className="chat-queue-meta">
          {row.refs.length > 0 && <span title={`${row.refs.length} 个引用`}>🔗{row.refs.length}</span>}
          {row.atts.length > 0 && <span title={`${row.atts.length} 个附件`}>📎{row.atts.length}</span>}
        </span>}
        <span className="chat-queue-text" title={row.text}>{row.text}</span>
        <span className="chat-queue-actions">
          <button type="button" onClick={() => setEditing({ index, text: row.text })}>编辑</button>
          <button type="button" onClick={() => props.onSendNow(index)}>立即发送</button>
          <button type="button" className="danger" onClick={() => props.onRemove(index)}>删除</button>
        </span>
      </li>)}
    </ol>}
    {!props.folded && <div className="chat-queue-note">队列仅保存在本机内存；关闭窗口或切换会话前请先发送或保存。后端暂无队列持久化。</div>}
  </div>;
}

/**
 * CR-054 / STORY-073：把 workbench.open_panel 的 tool_use 输入解析成右栏请求。
 * 输入可能是完整 JSON 或 CLI 给的截断/字符串化版本；解析失败返回 null（不抛错、不影响本轮）。
 */
function panelRequestFromToolInput(inputJson: string | null | undefined): PanelRequest | null {
  if (!inputJson) return null;
  let parsed: unknown;
  try { parsed = JSON.parse(inputJson); } catch { return null; }
  if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) return null;
  const value = parsed as Record<string, unknown>;
  const kind = typeof value.kind === "string" ? value.kind.trim() : "";
  const key = typeof value.key === "string" ? value.key.trim() : "";
  if (!kind || !key) return null;
  return { kind: kind as PanelKind, key };
}
