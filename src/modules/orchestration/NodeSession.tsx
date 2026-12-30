import { useEffect, useMemo, useRef, useState } from "react";
import type { ChatMessage } from "@/api";
import { MessageList, fromChatMessage, type UiMessage } from "@/modules/chat/MessageList";
import { classifyTool, presentToolInput } from "@/modules/chat/messagePresentation";
import { toolDisplayName } from "@/modules/chat/sessionRuntime";
import "@/modules/chat/chat.css";
import "@/modules/chat/chat-reading-column.css";
import * as api from "./api";
import type { NodeMessage, NodeRun } from "./types";
import { isActive } from "./types";
import { useStableOverflowGutter } from "./useStableOverflowGutter";
import { NodeToolApprovalPanel, type NodeToolApprovalState } from "./NodeToolApprovals";
import "./cr155-approvals.css";

export interface NodeMessageState {
  messages: NodeMessage[] | null;
  error: string;
  reload: () => void;
}

export function useNodeMessages(projectId: string, runId: string | null, node: NodeRun | null, active: boolean): NodeMessageState {
  const [result, setResult] = useState<{ key: string; messages: NodeMessage[] | null; error: string }>({ key: "", messages: null, error: "" });
  const [revision, setRevision] = useState(0);
  const request = useRef(0);
  const key = `${projectId}:${runId ?? ""}:${node?.id ?? ""}`;
  useEffect(() => {
    if (!active || !runId || !node) return;
    let live = true;
    let timer: number | undefined;
    const load = async () => {
      const sequence = ++request.current;
      try {
        const messages = await api.nodeMessages(projectId, runId, node.id);
        if (!live || request.current !== sequence) return;
        if (messages.some(message => message.runId !== runId || message.nodeRunId !== node.id)) throw new Error("节点会话不属于当前运行或尝试。");
        setResult({ key, messages: [...messages].sort((left, right) => left.seq - right.seq), error: "" });
      } catch (cause) {
        if (live && request.current === sequence) setResult(previous => ({ key, messages: previous.key === key ? previous.messages : null, error: String(cause) }));
      } finally {
        if (live && isActive(node.status)) timer = window.setTimeout(() => void load(), 1500);
      }
    };
    void load();
    return () => { live = false; request.current++; window.clearTimeout(timer); };
  }, [projectId, runId, node?.id, node?.status, key, active, revision]);
  return { messages: result.key === key ? result.messages : null, error: result.key === key ? result.error : "", reload: () => setRevision(value => value + 1) };
}

function nodeMessageRow(node: NodeRun, message: NodeMessage) {
  const meta: Record<string, unknown> = { cli: node.config.cli ?? null, ...message.meta };
  if (message.role === "tool_use") {
    meta.input = typeof message.meta.input === "string" ? message.meta.input : JSON.stringify(message.meta.input ?? {});
    meta.name = message.content;
  } else if (message.role === "tool_result") {
    meta.toolOutput = message.content;
  }
  const chat: ChatMessage = {
    id: message.id,
    sessionId: node.id,
    role: message.role,
    content: message.content,
    metaJson: JSON.stringify(meta),
    refsJson: null,
    gitContextJson: null,
    createdAt: message.createdAt,
  };
  return fromChatMessage(chat);
}

interface ArchivedTool {
  kind: "tool"; id: string; part: "call" | "result" | "both";
  call: UiMessage | null; result: UiMessage | null;
}
type ArchivedRow = { kind: "text"; message: UiMessage } | ArchivedTool;

/** 只在本次尝试内按真实 toolId 配对，分开回报仍保持原始顺序。 */
function archivedRows(messages: UiMessage[]): ArchivedRow[] {
  const rows: ArchivedRow[] = [], pending = new Map<string, ArchivedTool>();
  for (const message of messages) {
    if (message.role === "user") pending.clear();
    if (message.role === "tool_use") {
      const row: ArchivedTool = { kind: "tool", id: message.id, part: "call", call: message, result: null };
      rows.push(row); if (message.toolId) pending.set(message.toolId, row);
    } else if (message.role === "tool_result") {
      const call = message.toolId ? pending.get(message.toolId) : undefined;
      if (call) call.result = message;
      if (call && rows[rows.length - 1] === call) call.part = "both";
      else rows.push({ kind: "tool", id: message.id, part: "result", call: call?.call ?? null, result: message });
      if (message.toolId) pending.delete(message.toolId);
    } else rows.push({ kind: "text", message });
  }
  return rows;
}

function ArchivedText({ message, projectId, fallbackCli }: { message: UiMessage; projectId: string; fallbackCli: string }) {
  const messages = useMemo(() => [message], [message]);
  const source = message.role === "user" ? "任务指令" : displayCli(message.sourceLabel || fallbackCli || "CLI");
  return <article className={`cr143-archive-message ${message.role}`} data-message-id={message.id}>
    <h3>{source}{message.role === "user" && <small>本次启动时的提示词</small>}</h3>
    <MessageList msgs={messages} projectId={projectId} readOnly visible sessionKey={message.id} />
  </article>;
}

const cliNames = new Map([["codex", "Codex"], ["claude", "Claude"], ["grok", "Grok"]]);
function displayCli(cli: string): string { return cliNames.get(cli) ?? cli; }

function ArchivedToolRow({ row }: { row: ArchivedTool }) {
  const call = row.call, result = row.result;
  const failed = result?.isError || (result?.exitCode != null && result.exitCode !== 0);
  const category = classifyTool(call?.toolName ?? null);
  const title = category === "explore" ? "读取输入资料" : category === "change" ? "整理本次节点结果" : category === "run" ? "运行命令" : toolDisplayName(call?.toolName) || "工具结果";
  const status = !call ? "来源调用未记录" : row.part === "call" && result ? "结果见下方" : failed ? "失败" : result ? "完成" : "结果未返回";
  const input = presentToolInput(call?.inputJson ?? null);
  let summary = input.command;
  if (!summary && call?.inputJson) { try { const value = JSON.parse(call.inputJson); if (typeof value?.path === "string") summary = value.path; } catch {} }
  const output = row.part === "call" && result ? null : result?.content ?? call?.toolOutput;
  return <article className={`cr143-archive-tool${failed ? " failed" : ""}`} data-message-id={row.id} data-tool-id={call?.toolId ?? result?.toolId ?? undefined}>
    <details><summary aria-label="查看工具参数与结果" title="展开实际参数与结果"><div className="cr143-archive-tool-summary"><span aria-hidden="true">{failed ? "!" : result ? "✓" : "○"}</span> {title}<small>{status === "完成" ? "" : ` · ${status}`}</small></div>{summary && <small className="cr143-archive-tool-input">{summary}</small>}</summary>
      {call?.toolName && <p>{toolDisplayName(call.toolName)}</p>}
      {input.inputText != null && <pre aria-label="实际工具参数">{input.inputText}</pre>}
      {output != null && <pre aria-label="实际工具结果">{output || "（无输出）"}</pre>}
      {result?.exitCode != null && <p>退出码 {result.exitCode}</p>}
      {!result && <p>此调用尚未记录工具结果。</p>}
    </details>
  </article>;
}

export function NodeSession({ projectId, runId, taskName, node, messages, error, approvals, active, readOnly, onRetry, onBack, detailState = "ready", detailError = "", onRetryDetail }: {
  projectId: string; runId: string; taskName: string; node: NodeRun; messages: NodeMessage[] | null; error: string;
  approvals: NodeToolApprovalState; active: boolean; readOnly: boolean; onRetry: () => void; onBack: () => void;
  /* CR-227：节点最终输出按需读取的状态；缺省 ready 表示节点已完整（旧调用方与夹具兼容）。 */
  detailState?: "loading" | "error" | "ready"; detailError?: string; onRetryDetail?: () => void;
}) {
  const backButton = useRef<HTMLButtonElement>(null), root = useRef<HTMLElement>(null);
  useStableOverflowGutter(root, ".cr143-archive-stream");
  const rows = useMemo(() => messages?.map(message => nodeMessageRow(node, message)) ?? [], [messages, node.id, node.config.cli]);
  const archive = useMemo(() => archivedRows(rows), [rows]);
  const final = useMemo(() => node.output ? fromChatMessage({
    id: `${node.id}:recorded-final`, sessionId: node.id, role: "assistant", content: node.output,
    metaJson: JSON.stringify({ cli: node.config.cli ?? null, final: true }), refsJson: null,
    gitContextJson: null, createdAt: node.endedAt ?? node.startedAt ?? 0,
  }) : null, [node.id, node.output, node.config.cli, node.endedAt, node.startedAt]);
  useEffect(() => { backButton.current?.focus({ preventScroll: true }); }, [node.id]);
  const executors = node.type === "review" && Array.isArray(node.config.members)
    ? node.config.members.flatMap(value => value && typeof value === "object" ? [displayCli(String((value as Record<string, unknown>).cli ?? ""))].filter(Boolean) : []).join("、")
    : displayCli(String(node.config.cli ?? "未记录 CLI"));
  return <section className="cr143-session-page" ref={root} aria-label="节点只读 CLI 会话" data-node-run-id={node.id}>
    <header className="cr143-session-head">
      <button type="button" className="orch-btn" ref={backButton} onClick={onBack}><span>← 返回</span><span>编排</span></button>
      <div className="cr143-session-heading"><h1>{node.title} · CLI 会话</h1><small>{taskName} / {executors}{node.config.model ? ` · ${String(node.config.model)}` : ""} · 第 {node.attempt} 次尝试</small></div>
      <span className="orch-spacer" />
       <span className="cr143-readonly-badge">历史消息只读</span>
     </header>
     {error && <div className="cr143-run-alert error" role="alert">无法读取节点会话：{error}<button type="button" className="orch-btn" onClick={onRetry}>重试</button></div>}
     {detailState === "error" && <div className="cr143-run-alert error" role="alert">无法读取节点输出：{detailError || "未知错误"}<button type="button" className="orch-btn" onClick={onRetryDetail}>重试</button></div>}
    <div className="cr143-session-body cr143-archive-stream" data-session-key={node.id}>
      <NodeToolApprovalPanel projectId={projectId} runId={runId} taskName={taskName} node={node} state={approvals} active={active} readOnly={readOnly} />
      {detailState === "loading" ? <div className="cr143-run-empty" role="status">正在读取本次尝试的会话…</div>
        : messages === null ? !error && <div className="cr143-run-empty" role="status">正在读取本次尝试的会话…</div> : rows.length ? archive.map(row => row.kind === "text" ? <ArchivedText key={row.message.id} message={row.message} projectId={projectId} fallbackCli={executors} /> : <ArchivedToolRow key={row.id} row={row} />) : final ? <>
        <p className="cr143-session-notice">该尝试未记录中间过程，仅显示已有最终结果。</p>
        <ArchivedText message={final} projectId={projectId} fallbackCli={executors} />
      </> : detailState === "error" ? null : <div className="cr143-run-empty"><h2>该尝试没有会话记录</h2><p>当前没有会话记录。</p></div>}
    </div>
    <footer className="cr143-session-foot">节点会话由本次运行管理，可返回流程图继续查看。</footer>
  </section>;
}
