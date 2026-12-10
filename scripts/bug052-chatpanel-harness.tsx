// 真正ChatPanel + 官方Tauri mock IPC。仅显式preview=design可安装；无真实后端/会话/模型。
import React, { useState } from "react";
import { createRoot } from "react-dom/client";
import { ChatPanel, type ChatController } from "../src/modules/chat/ChatPanel";
import { AppProvider } from "../src/store/app";
import { ToastProvider } from "../src/components/ui";
import { installDesignPreview } from "../src/smoke/design-preview";
import { installScrollbarReveal } from "../src/components/scrollbar";
import { getRuntime } from "../src/modules/chat/sessionRuntime";
import * as api from "../src/api";
import "../src/theme/tokens.css";
import "../src/theme/base.css";
import "../src/modules/workbench/workbench.css";
await installDesignPreview();
installScrollbarReveal();
const host = window.__TAURI_INTERNALS__!, original = host.invoke.bind(host);
const seed = await api.chatSessionCreate({ runner: "cli", cliId: "claude" });
const platformSeed = await api.chatSessionCreate({ runner: "platform" });
let session: api.SessionMeta = { ...seed, title: "BUG052 IPC 合成隔离会话", runner: "cli", cliId: "claude", draft: "", messageCount: 0 };
let mode: "contract" | "legacy-platform" = "contract";
let rejectSnapshot = false, rejectSave = false, rejectArmed = false;
const failures = { snapshots: 0, saves: 0 };
let checkpointStart = 0;
let controller: ChatController | null = null;
let busy = false, channelIndex = 0, stage = 0, round = 0;
let emit: (event: Record<string, unknown>) => void = () => {};
let rows: api.ChatMessage[] = [];
const log: Record<string, unknown>[] = [];
(window as any).__bug052Published = [];
const add = (id: string, role: api.ChatMessage["role"], content: string, meta: Record<string, unknown>) => {
  const at = rows.findIndex(row => row.id === id);
  const row = { id, role, content, sessionId: session.id, createdAt: Date.now(), metaJson: JSON.stringify(meta), refsJson: null, gitContextJson: null };
  if (at >= 0) rows[at] = { ...row, createdAt: rows[at].createdAt }; else rows.push(row);
};
let turn = "";
const identity = (n: number) => ({ turnId: turn, messageId: `msg-${turn}-${n}`, messageSequence: n });
const text = (n: number, value: string, thinking = false) => {
  const previous = rows.find(row => row.id === identity(n).messageId);
  add(identity(n).messageId, "assistant", thinking ? "" : (previous?.content ?? "") + value, { turnId: turn, messageSequence: n, isFinal: false, ...(thinking ? { thinking: value } : {}) });
  emit({ type: thinking ? "thinking" : "delta", ...identity(n), delta: value });
};
host.invoke = async (cmd, args: any = {}, options) => {
  if (cmd === "chat_sessions_page") return { items: [session], total: 1, hasMore: false, nextCursor: null };
  if (cmd === "chat_session_get" || cmd === "chat_session_create") return session;
  if (cmd === "chat_messages") {
    if (rejectArmed && rejectSnapshot) { failures.snapshots++; throw new Error("BUG052_FIXTURE_SNAPSHOT_REJECT"); }
    return structuredClone(rows);
  }
  if (cmd === "chat_status") return busy;
  if (cmd === "chat_running_sessions") return busy ? [session.id] : [];
  if (cmd === "chat_session_update") {
    if (rejectArmed && rejectSave) { failures.saves++; throw new Error("BUG052_FIXTURE_SAVE_REJECT"); }
    return null; // 隔离夹具不让上一会话迟到metadata写回覆盖当前fixture身份。
  }
  if (cmd === "chat_stop") { busy = false; return null; }
  if (cmd === "chat_send") {
    checkpointStart = (window as any).__bug052Published.length;
    rejectArmed = false;
    busy = true; stage = 0; channelIndex = 0; turn = `ipc-round-${++round}`;
    const channel = typeof args.channel === "string" ? Number(args.channel.split(":")[1]) : args.channel.id;
    emit = event => { log.push(structuredClone(event)); (host as any).runCallback(channel, { index: channelIndex++, message: event }); };
    add(`user-${turn}`, "user", args.payload.content, { turnId: turn });
    emit({ type: "turnAccepted", turnId: turn, userMessageId: `user-${turn}` });
    emit({ type: "turnStarted", turnId: turn, startedAt: Date.now() });
    return null;
  }
  return original(cmd, args, options);
};
function step() {
  if (!busy) return "请先在真实ChatPanel输入并发送，再推进事件。";
  if (mode === "legacy-platform") {
    if (stage++ === 0) {
      emit({ type: "thinking", delta: "LEGACY052-THINK" });
      emit({ type: "delta", delta: "LEGACY052-PROCESS" });
      emit({ type: "toolUse", toolId: "legacy-read", name: "read_file", inputJson: '{"path":"fixture.txt"}' });
      emit({ type: "toolResult", toolId: "legacy-read", content: "LEGACY052-RESULT", isError: false });
      return "已推送平台旧事件，无messageId/messageSequence/final字段。";
    }
    emit({ type: "delta", delta: "LEGACY052-FINAL:" });
    emit({ type: "delta", delta: "旧平台尾片必须保留在折叠外。" });
    emit({ type: "hostSummary", turnId: turn, content: "LEGACY052-HOST:旧宿主摘要不能锁定模型final语义" });
    rejectArmed = true;
    busy = false;
    emit({ type: "done" });
    return "旧done无finalMessageId/finalSource；已按配置拒绝终态快照/保存，持久夹具无最终正文可回填。";
  }
  if (stage++ === 0) {
    text(0, "IPC052-THINK", true);
    text(1, "IPC052-PROCESS-A:"); text(1, "同块第二片段");
    text(2, "IPC052-PROCESS-B:相邻不同messageId不可合并");
    const toolId = "reused-native-task";
    add(identity(3).messageId, "tool_use", "Task", { turnId: turn, messageSequence: 3, toolId, input: '{"description":"IPC052-NATIVE","prompt":"合成检查"}' });
    emit({ type: "toolUse", ...identity(3), toolId, name: "Task", inputJson: '{"description":"IPC052-NATIVE","prompt":"合成检查"}' });
    const id = `claude-native:${turn}:${toolId}`;
    add(`subagent-${id}-1`, "system", "", { kind: "nativeSubagent", producerId: id, producerTask: "IPC052-NATIVE", parentToolCallId: toolId, generation: 1, turnId: turn, messageSequence: 4, status: "running", actualCli: "claude", requestedCli: "claude", output: "" });
    emit({ type: "subagent", ...identity(4), id, cli: "claude", actualCli: "claude", requestedCli: "claude", processStarted: true, task: "IPC052-NATIVE", taskName: "IPC052-NATIVE", parentToolCallId: toolId, status: "running", generation: 1, sequence: 1, eventId: `${turn}:child:1` });
    return "已推送同ID增量、相邻不同ID正文、工具调用及子卡；尚无最终正文。";
  }
  const toolId = "reused-native-task", id = `claude-native:${turn}:${toolId}`;
  add(identity(5).messageId, "tool_result", "IPC052-TOOL-RESULT", { turnId: turn, messageSequence: 5, toolId });
  emit({ type: "toolResult", ...identity(5), toolId, content: "IPC052-TOOL-RESULT", isError: false });
  text(6, "IPC052-FINAL:最终正文"); text(6, "末片段必须在done前flush。");
  add(`subagent-${id}-1`, "system", "", { kind: "nativeSubagent", producerId: id, producerTask: "IPC052-NATIVE", parentToolCallId: toolId, generation: 1, turnId: turn, messageSequence: 4, status: "done", actualCli: "claude", requestedCli: "claude", output: "IPC052-CHILD-DONE" });
  emit({ type: "subagent", ...identity(4), id, cli: "claude", actualCli: "claude", task: "IPC052-NATIVE", parentToolCallId: toolId, status: "done", output: "IPC052-CHILD-DONE", generation: 1, sequence: 2, eventId: `${turn}:child:2` });
  add(identity(7).messageId, "assistant", "IPC052-HOST:收尾回执不得取代final", { turnId: turn, messageSequence: 7, kind: "subagentSummary", source: "host" });
  emit({ type: "hostSummary", ...identity(7), content: "IPC052-HOST:收尾回执不得取代final" });
  const final = rows.find(row => row.id === identity(6).messageId)!;
  final.metaJson = JSON.stringify({ ...JSON.parse(final.metaJson!), isFinal: true, finalSource: "model" });
  busy = false;
  emit({ type: "done", turnId: turn, finalMessageId: final.id, finalSource: "model" });
  return "已发送最终缓冲片段、子终态、hostSummary及done.finalMessageId；可快照重开比较。";
}
function checkPublished() {
  const checkpoints = ((window as any).__bug052Published as { msgs: any[] }[]).slice(checkpointStart);
  if (mode === "legacy-platform") {
    const latest = checkpoints[checkpoints.length - 1]?.msgs ?? [];
    const finals = latest.filter(message => message.content === "LEGACY052-FINAL:旧平台尾片必须保留在折叠外。");
    const final = finals[0];
    const hostNotes = latest.filter(message => message.kind === "subagentSummary" && message.content === "LEGACY052-HOST:旧宿主摘要不能锁定模型final语义");
    return { kind: "actual legacy platform publish checkpoints with snapshot/save rejection; not click/visual", mode, turn, checkpoints: checkpoints.length, failures: { ...failures }, results: [
      { name: "LEGACY final delta buffer flushed before old done", passed: finals.length === 1, actual: finals },
      { name: "LEGACY final is not explicitly demoted false", passed: !!final && final.isFinal !== false, actual: final?.isFinal ?? "undefined legacy compatibility" },
      { name: "LEGACY final retains stable unique ID", passed: !!final?.id && new Set(latest.map(message => message.id)).size === latest.length, actual: latest.map(message => message.id) },
      { name: "LEGACY model finalSource not manufactured", passed: !!final && final.finalSource === undefined, actual: final?.finalSource ?? "undefined" },
      { name: "LEGACY old hostSummary does not create explicit final semantics", passed: hostNotes.length === 1 && hostNotes[0].isFinal === undefined && hostNotes[0].finalSource === undefined, actual: hostNotes },
      { name: "LEGACY hostSummary wire lacks new identity and final fields", passed: log.some(event => event.type === "hostSummary" && !("messageId" in event) && !("messageSequence" in event) && !("finalSource" in event)), actual: log.filter(event => event.type === "hostSummary") },
      { name: "LEGACY snapshot rejection actually exercised", passed: !rejectSnapshot || failures.snapshots > 0, actual: failures.snapshots },
      { name: "LEGACY no prebuilt final available", passed: !rows.some(message => message.content.includes("LEGACY052-FINAL")), actual: rows.map(message => message.content) },
      { name: "LEGACY old done omits new final fields", passed: log.some(event => event.type === "done" && !("finalMessageId" in event) && !("finalSource" in event)), actual: log.filter(event => event.type === "done") },
    ] };
  }
  const own = checkpoints.filter(point => point.msgs.some(message => message.id === `msg-${turn}-1`));
  const latest = own[own.length - 1]?.msgs ?? [];
  const find = (n: number) => latest.find(message => message.id === `msg-${turn}-${n}`);
  const index = (id: string) => latest.findIndex(message => message.id === id);
  const childId = `subagent-claude-native:${turn}:reused-native-task-1`;
  const check = (name: string, passed: boolean, actual?: unknown) => ({ name, passed, actual });
  return { kind: "actual ChatPanel publish checkpoints before persisted snapshot; not real click/visual", turn, checkpoints: own.length, results: [
    check("LIVE stable same-ID delta merged once", find(1)?.content === "IPC052-PROCESS-A:同块第二片段", find(1)),
    check("LIVE adjacent different-ID text kept separate", find(2)?.content === "IPC052-PROCESS-B:相邻不同messageId不可合并", find(2)),
    check("LIVE thinking stable identity", find(0)?.thinking === "IPC052-THINK", find(0)),
    check("LIVE original tool call/result stable IDs", find(3)?.role === "tool_use" && find(5)?.role === "tool_result", [find(3)?.id, find(5)?.id]),
    check("LIVE child anchored before final", index(childId) > index(`msg-${turn}-3`) && index(childId) < index(`msg-${turn}-6`), latest.map(message => message.id)),
    check("LIVE terminal flush retains final last fragment", find(6)?.content === "IPC052-FINAL:最终正文末片段必须在done前flush。", find(6)?.content),
    check("LIVE done selects explicit original final", find(6)?.isFinal === true && find(6)?.finalSource === "model", [find(6)?.isFinal, find(6)?.finalSource]),
    check("LIVE host summary cannot replace model final", latest.filter(message => message.turnId === turn && message.isFinal === true && message.finalSource === "model").length === 1 && find(7)?.kind === "subagentSummary", find(7)),
    check("LIVE IDs unique", new Set(latest.map(message => message.id)).size === latest.length, latest.map(message => message.id)),
  ] };
}
function configure(next: "contract" | "legacy-platform", options: { rejectSnapshot?: boolean; rejectSave?: boolean } = {}) {
  if (busy) throw new Error("BUG052 fixture refuses to switch while streaming");
  mode = next; rejectSnapshot = options.rejectSnapshot ?? next === "legacy-platform"; rejectSave = options.rejectSave ?? next === "legacy-platform"; rejectArmed = false;
  failures.snapshots = 0; failures.saves = 0; rows = []; log.length = 0; (window as any).__bug052Published = []; checkpointStart = 0;
  session = { ...(next === "legacy-platform" ? platformSeed : seed), title: `BUG052 ${next}`, draft: "", messageCount: 0 };
  controller?.openSession(session);
  return { mode, sessionId: session.id, runner: session.runner, rejectSnapshot, rejectSave };
}
(window as any).__bug052IPC = { configure, event: (event: Record<string, unknown>) => { if (event.type === "done") { rejectArmed = true; busy = false; } emit(event); }, open: () => controller?.openSession(session), step, checkPublished, inspect: () => ({ fixture: "synthetic memory-only IPC", mode, rejectSnapshot, rejectSave, rejectArmed, failures: { ...failures }, sessionId: session.id, currentId: controller?.currentId, busy, turn, stage, rows: structuredClone(rows), events: structuredClone(log), runtime: structuredClone(getRuntime(session.id)) }) };
function Harness() {
  const [note, setNote] = useState("先点打开隔离会话，再在真实输入框发送。所有后端响应来自本页内存夹具。");
  return <div style={{ height: "100vh", display: "flex", flexDirection: "column" }}>
    <div style={{ padding: 8, display: "flex", gap: 8, flexWrap: "wrap" }} aria-label="BUG052 IPC控制台">
      <b>BUG052 ChatPanel真实事件管线</b><button onClick={() => { controller?.openSession(session); setNote("已请求打开隔离内存会话；请在真实输入框发送。"); }}>打开隔离会话</button>
      <button onClick={() => setNote(step())}>推进IPC阶段</button><button onClick={() => { controller?.openSession(session); setNote("已请求真实ChatPanel快照重开。"); }}>快照重开IPC会话</button>
      <button onClick={() => setNote(JSON.stringify(configure("contract")))}>合同新事件模式</button>
      <button onClick={() => setNote(JSON.stringify(configure("legacy-platform", { rejectSnapshot: true, rejectSave: false })))}>平台旧事件/拒绝快照</button>
      <button onClick={() => setNote(JSON.stringify(configure("legacy-platform", { rejectSnapshot: true, rejectSave: true })))}>平台旧事件/拒绝保存及快照</button>
      <button onClick={() => setNote(JSON.stringify(checkPublished(), null, 2))}>检查真实publish</button>
      <button onClick={() => setNote(JSON.stringify((window as any).__bug052IPC.inspect(), null, 2))}>查看IPC记录</button>
      <a href="./index.html">返回组件夹具</a>
    </div><pre role="status" style={{ margin: 0, padding: 8, maxHeight: 150, overflow: "auto", flex: "0 0 auto", whiteSpace: "pre-wrap" }}>{note}</pre>
    <div style={{ flex: "1 1 auto", minHeight: 0 }}><ChatPanel className="wb-chat-panel" variant="workbench" height="100%" onController={value => { controller = value; }} /></div>
  </div>;
}
createRoot(document.getElementById("root")!).render(<AppProvider><ToastProvider><Harness /></ToastProvider></AppProvider>);
