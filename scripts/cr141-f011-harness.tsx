// WP141-F011：正式ChatPanel的隔离宿主夹具。全部数据、审批与回执为合成，不执行模型/SSH/文件操作。
import React, { useState } from "react";
import { createRoot } from "react-dom/client";
import { mockIPC, mockWindows } from "@tauri-apps/api/mocks";
import { emit as emitEvent } from "@tauri-apps/api/event";
import { ChatPanel, type ChatController } from "@/modules/chat/ChatPanel";
import { SessionHistoryList } from "@/modules/chat/SessionList";
import { ToastProvider } from "@/components/ui";
import { AppProvider } from "@/store/app";
import { installScrollbarReveal } from "@/components/scrollbar";
import type { ChatEvent, ChatMessage, SessionMeta } from "@/api";
import "@/theme/tokens.css";
import "@/theme/base.css";
import "@/theme/icons.css";
import "@/modules/workbench/workbench.css";

type Request = Extract<ChatEvent, { type: "approvalRequest" }>;
type Settled = Extract<ChatEvent, { type: "approvalSettled" }>;
type Approval = Request & { status: Settled["status"] | "pending"; createdAt: number };
type Stream = { callback: number; index: number; turnId: string; round: number };
const copy = <T,>(value: T): T => structuredClone(value);
const mainId = "cr141-f011-main";
const otherId = "cr141-f011-other";
const fixtureNow = Date.now();
const sessions: SessionMeta[] = [mainId, otherId].map((id, index) => ({
  id, projectId: null, serverId: null, title: index ? "另一项任务" : "新会话", cliId: "grok", providerId: null,
  modelId: null, effort: null, draft: index ? "另一会话草稿" : "", unread: null, pinnedAt: 0,
  createdAt: fixtureNow - index, updatedAt: fixtureNow - index, messageCount: 0, featureId: null,
  sessionRole: "ordinary", binding: null, runner: "cli", permissionMode: "default",
}));
const rows = new Map(sessions.map(session => [session.id, [] as ChatMessage[]]));
const busy = new Set<string>();
const streams = new Map<string, Stream>();
const approvals = new Map<string, Approval>();
const calls: { command: string; args: Record<string, unknown> }[] = [];
const held = new Map<string, () => void>();
const decisionFailures = new Set<string>();
const readFailures = new Set<string>();
const delayedReplies = new Set<string>();
const replyWaiters = new Map<string, () => void>();
const renameFailures = new Set<string>();
const titleWaiters: { sid: string; resolve: (value: SessionMeta) => void; reject: (reason: Error) => void }[] = [];
let controller: ChatController | null = null;
let setVisible: (value: boolean) => void = () => {};
let remount: () => void = () => {};
let holdDecisions = false;
let deferAbortSettlement = false;
let titleMode: "success" | "failure" | "deferred" = "success";
let firstTitle: string | undefined;
let ordinal = 0;

const session = (sid: string) => {
  const value = sessions.find(value => value.id === sid);
  if (!value) throw Error("夹具会话不存在");
  return value;
};
const reply = <T,>(key: string, value: T): T | Promise<T> => {
  const snapshot = copy(value);
  if (!delayedReplies.delete(key)) return snapshot;
  return new Promise(resolve => replyWaiters.set(key, () => resolve(snapshot)));
};
const key = (value: Partial<Request>) => JSON.stringify([value.sessionId, value.turnId, value.toolId, value.requestId, value.agentId ?? null, value.generation ?? null]);
const add = (sid: string, role: ChatMessage["role"], content: string, meta: object = {}, id = `fixture-message-${++ordinal}`) => {
  const row = { id, sessionId: sid, role, content, metaJson: JSON.stringify(meta), refsJson: null, gitContextJson: null,
    createdAt: fixtureNow + ++ordinal };
  rows.get(sid)!.push(row);
  session(sid).messageCount = rows.get(sid)!.filter(row => row.role === "user" || row.role === "assistant").length;
  return row;
};
const emit = (sid: string, message: ChatEvent | Record<string, unknown>) => {
  const stream = streams.get(sid);
  if (!stream) throw Error("夹具尚未取得该会话流式通道");
  (window.__TAURI_INTERNALS__ as any).runCallback(stream.callback, { index: stream.index++, message });
};
const history = (sid: string) => [...rows.get(sid)!, ...[...approvals.values()].filter(row => row.sessionId === sid).map(row => ({
  id: `approval-${key(row)}`, sessionId: sid, role: "system" as const, content: row.toolTitle ?? row.toolName,
  metaJson: JSON.stringify({ kind: "grokApproval", approvalId: row.requestId, approvalStatus: row.status,
    approvalSessionId: row.sessionId, turnId: row.turnId, toolId: row.toolId, toolName: row.toolName, input: row.inputJson,
    producerId: row.agentId, generation: row.generation, producerTask: row.agentTask, risk: row.risk, expiresAt: row.expiresAt,
    approvalSource: row.source }),
  refsJson: null, gitContextJson: null, createdAt: row.createdAt,
}))].sort((left, right) => left.createdAt - right.createdAt);
const settle = (requestId: string, status: Settled["status"], sid = mainId) => {
  const request = [...approvals.values()].find(row => row.requestId === requestId && row.sessionId === sid);
  if (!request) throw Error(`夹具审批不存在：${requestId}`);
  if (request.status !== "pending") return;
  request.status = status;
  const { toolName: _name, inputJson: _input, risk: _risk, createdAt: _created, status: _status, ...identity } = request;
  emit(sid, { ...identity, type: "approvalSettled", status });
};
const request = (requestId: string, options: Partial<Request> & { source?: string } = {}, sid = mainId) => {
  const stream = streams.get(sid);
  if (!stream) throw Error("请先从正式Composer发送一条合成任务");
  const event: Request = { type: "approvalRequest", sessionId: sid, turnId: stream.turnId, toolId: `tool-${requestId}`,
    requestId, agentId: `agent-${requestId}`, generation: 1, toolName: "run_terminal_command", toolTitle: "生成随机数",
    agentTask: requestId.includes("second") ? "复核随机数" : "生成随机数", risk: "本次工具操作",
    inputJson: ["Get-Random -Minimum 1 -Maximum 101", "", ...Array.from({ length: 9 }, (_, i) => `合成审阅上下文 ${i + 1}：不会修改文件，仅返回一个随机数。`)].join("\n"),
    expiresAt: Date.now() + 300_000, ...options };
  if (!approvals.has(key(event))) approvals.set(key(event), { ...event, status: "pending", createdAt: fixtureNow + ++ordinal });
  emit(sid, event);
  return copy(event);
};
const finish = (sid = mainId, error?: string) => {
  const stream = streams.get(sid)!;
  const text = error ?? "已取得并核对本次随机数：47。";
  add(sid, "assistant", text, { turnId: stream.turnId });
  busy.delete(sid);
  session(sid).updatedAt = Date.now();
  if (error) emit(sid, { type: "error", message: error, turnId: stream.turnId, persisted: true, workDurationMs: 1800 });
  else { emit(sid, { type: "delta", delta: text }); emit(sid, { type: "done", turnId: stream.turnId, workDurationMs: 1800 }); }
};

mockWindows("main");
mockIPC(async (command, raw: any = {}) => {
  const args = raw ?? {};
  if (!["get_setting", "chat_status", "chat_session_stats", "chat_action_status", "chat_messages"].includes(command)) {
    calls.push({ command, args: copy(Object.fromEntries(Object.entries(args).filter(([name]) => name !== "channel"))) });
  }
  if (command === "get_theme") return new URLSearchParams(location.search).get("theme") === "dark" ? "dark" : "light";
  if (command === "set_theme") return null;
  if (command === "get_setting") {
    if (args.key === "chat.sendMode") return "queue";
    if (args.key === "chat.defaultPlatformPermission") return "limited";
    if (String(args.key).startsWith("cli.preferences.")) return '{"permission":"default"}';
    return null;
  }
  if (command === "set_setting") return null;
  if (command === "sdk_cli_candidates") return [{ id: "grok", enabled: true, installState: "installed", version: "fixture", path: "/fixture/grok" }];
  if (command === "model_candidates") return [];
  if (command === "chat_sessions_page") {
    const items = sessions.filter(row => !args.keyword || row.title.includes(args.keyword));
    return reply("page", { items, total: items.length, hasMore: false, nextCursor: null });
  }
  if (command === "chat_session_get") return reply(`get:${args.id}`, session(args.id));
  if (command === "chat_messages") {
    if (readFailures.delete(args.sessionId)) throw Error("合成历史读取失败");
    return reply(`messages:${args.sessionId}`, history(args.sessionId));
  }
  if (command === "chat_status") return busy.has(args.id);
  if (command === "chat_running_sessions") return [...busy];
  if (command === "chat_session_stats") return null;
  if (command === "chat_action_status") return { sessionId: args.sessionId, updatedAt: 0, running: busy.has(args.sessionId), quota: null, runtimeExit: null, pendingCommands: [] };
  if (command === "chat_platform_operations") return [];
  if (command === "chat_session_update") {
    const value = session(args.id);
    if (args.title !== undefined && renameFailures.delete(args.id)) throw Error("合成名称保存失败");
    if (args.title !== undefined) value.title = args.title;
    if (args.draft !== undefined) value.draft = args.draft;
    if (args.unread !== undefined) value.unread = args.unread || null;
    const result = args.ordinaryConfiguration ? copy(value) : null;
    return args.title !== undefined ? reply(`rename:${args.id}`, result)
      : args.unread !== undefined ? reply(`unread:${args.id}`, result) : result;
  }
  if (command === "server_decide_approval" || command === "chat_approve_tool") {
    const target = [...approvals.values()].find(row => row.requestId === args.requestId && row.sessionId === args.sessionId
      && row.turnId === args.turnId && row.toolId === args.toolId && row.status === "pending");
    if (!target || !busy.has(args.sessionId) || target.turnId !== streams.get(args.sessionId)?.turnId) throw Error("审批来源不匹配或已结束");
    const server = command === "server_decide_approval";
    if (server !== (target.source === "server")) throw Error("审批来源路由错误");
    if (!(server ? ["approve", "reject"] : ["allowOnce", "deny"]).includes(args.decision)) throw Error("合成审批决定无效");
    if (decisionFailures.delete(args.requestId)) throw Error("合成回执暂时无法提交");
    return new Promise(resolve => {
      const complete = () => {
        settle(args.requestId, ["allowOnce", "approve"].includes(args.decision) ? "allowed" : "denied", args.sessionId);
        resolve(server ? { status: target.status } : undefined);
      };
      if (holdDecisions) held.set(args.requestId, complete); else complete();
    });
  }
  if (command === "chat_session_generate_title") {
    if (titleMode === "failure") throw Error("合成标题保存失败");
    if (titleMode === "deferred") return new Promise<SessionMeta>((resolve, reject) => titleWaiters.push({ sid: args.id, resolve, reject }));
    const value = session(args.id);
    if (["新会话", "待生成任务标题"].includes(value.title)) value.title = "生成随机数";
    return copy(value);
  }
  if (command === "chat_send") {
    const sid = String(args.payload.sessionId);
    const channel = args.channel;
    const callback = typeof channel === "string" ? Number(channel.split(":")[1]) : channel.id;
    const round = (streams.get(sid)?.round ?? 0) + 1;
    const turnId = `fixture-turn-${sid}-${round}`;
    streams.set(sid, { callback, index: 0, round, turnId }); busy.add(sid);
    const user = add(sid, "user", args.payload.content, { turnId });
    const generatedTitle = firstTitle;
    if (generatedTitle) session(sid).title = generatedTitle;
    emit(sid, { type: "turnAccepted", userMessageId: user.id, generatedTitle });
    emit(sid, { type: "turnStarted", turnId, startedAt: Date.now() });
    emit(sid, { type: "thinking", delta: "正在等待子任务的实际工具结果。" });
    return null;
  }
  if (command === "chat_abort") {
    const sid = String(args.sessionId); busy.delete(sid);
    if (!deferAbortSettlement) {
      for (const row of approvals.values()) if (row.sessionId === sid && row.status === "pending") settle(row.requestId, "cancelled", sid);
    }
    return null;
  }
  if (["project_ui_preference_get", "pane_preferences_get", "window_ui_get"].includes(command)) return null;
  if (command.endsWith("_save") || command.endsWith("_set")) return null;
  // 不提供真实宿主回退；未知IPC在隔离环境明确失败。
  throw Error(`CR141-F011夹具未实现IPC：${command}`);
}, { shouldMockEvents: true });
installScrollbarReveal();

function Fixture() {
  const [activeController, assignController] = useState<ChatController | null>(null);
  const [historyOpen, setHistoryOpen] = useState(false);
  const [visible, show] = useState(true);
  const [instance, reset] = useState(0);
  controller = activeController;
  setVisible = show;
  remount = () => reset(value => value + 1);
  return <AppProvider><ToastProvider><div style={{ height: "100dvh", display: "flex", flexDirection: "column", minHeight: 0 }}>
    <div style={{ flex: "0 0 34px", display: "flex", alignItems: "center", gap: 12, padding: "0 14px", borderBottom: "1px solid var(--line)", color: "var(--muted)", fontSize: 11 }}>
      <span>CR-141 · FEAT-011 · 合成宿主验证</span><span id="fixture-current">{activeController?.currentId ?? "正在载入"}</span>
      <button type="button" onClick={() => setHistoryOpen(value => !value)} aria-expanded={historyOpen}>历史抽屉</button>
    </div>
    <div className={`wb-shell${historyOpen ? " wb-drawer-left" : ""}`}>
      <aside className="wb-hist" style={{ width: 252 }}>
        {activeController && <SessionHistoryList items={activeController.sessions} currentId={activeController.currentId} runningIds={activeController.runningIds}
          total={activeController.total} hasMore={activeController.hasMore} loading={activeController.loading} error={activeController.error} keyword={activeController.keyword}
          onSwitch={activeController.openSession} onLoadMore={activeController.loadMore} onSearch={activeController.search} onShowAll={activeController.showAll} onRetry={activeController.retry}
          onDelete={activeController.remove} onCopyId={activeController.copyId} onFork={activeController.fork} onPin={activeController.pin} onRename={activeController.rename} onNew={activeController.newSession} />}
      </aside>
      <main className="wb-conv"><ChatPanel key={instance} variant="workbench" className="wb-chat-panel" height="100%" visible={visible} onController={assignController} /></main>
    </div>
  </div></ToastProvider></AppProvider>;
}

(window as any).__cr141F011 = {
  mainId, otherId,
  controller: () => controller,
  state: () => ({ currentId: controller?.currentId, busy: [...busy], sessions: copy(sessions), calls: copy(calls),
    approvals: copy([...approvals.values()]), titlePending: titleWaiters.length, held: [...held.keys()], heldReplies: [...replyWaiters.keys()] }),
  request, settle, emit, finish,
  open: (sid: string) => controller?.openSession(copy(session(sid))),
  visible: (value: boolean) => setVisible(value),
  remount: () => remount(),
  hold: (value: boolean) => { holdDecisions = value; },
  deferAbort: () => { deferAbortSettlement = true; readFailures.add(mainId); },
  rejectOnce: (requestId: string) => decisionFailures.add(requestId),
  release: (requestId: string) => { const finish = held.get(requestId); held.delete(requestId); finish?.(); },
  rename: (sid: string, title: string) => controller?.rename(copy(session(sid)), title),
  holdReply: (key: string) => delayedReplies.add(key),
  releaseReply: (key: string) => { const release = replyWaiters.get(key); replyWaiters.delete(key); release?.(); },
  failRename: (sid = mainId) => renameFailures.add(sid),
  patchSession: (sid: string, patch: Partial<SessionMeta>) => Object.assign(session(sid), patch),
  firstTitle: (value: string) => { firstTitle = value; },
  backfillTitle: (sid: string, title: string) => {
    session(sid).title = title;
    return emitEvent("chat-history-titles-saved", [sid]);
  },
  sidecarTitle: (sid: string, title: string, stale = false) => {
    if (!stale) session(sid).title = title;
    return emitEvent("chat-session-title-generated", { sessionId: sid, title });
  },
  longHistory: () => {
    for (let at = 1; at <= 35; at++) {
      sessions.push({ ...copy(sessions[1]), id: `history-${at}`, title: `历史会话 ${at}` });
    }
    controller?.showAll();
  },
  title: (mode: typeof titleMode) => { titleMode = mode; },
  resolveTitle: (title = "生成随机数", stale = false) => {
    const pending = titleWaiters.splice(0);
    for (const waiter of pending) {
      const value = session(waiter.sid);
      if (stale) waiter.resolve({ ...copy(value), title });
      else { if (["新会话", "待生成任务标题"].includes(value.title)) value.title = title; waiter.resolve(copy(value)); }
    }
  },
  failTitle: () => { for (const waiter of titleWaiters.splice(0)) waiter.reject(Error("合成标题保存失败")); },
  longMessages: (count = 22, sid = mainId) => {
    const content = Array.from({ length: count }, (_, index) => `合成长文 ${index + 1}：保持主会话独立滚动与输入状态。`).join("\n\n");
    add(sid, "assistant", content, { turnId: streams.get(sid)?.turnId }); emit(sid, { type: "delta", delta: content });
  },
};
createRoot(document.getElementById("root")!).render(<Fixture />);
