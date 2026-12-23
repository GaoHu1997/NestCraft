import { CliLogo, Icon } from "@/components/icons";
import { useEffect, useMemo, useRef, useState } from "react";
import type { SubagentRow } from "./sessionRuntime";
import { findSubagent, presentSubagentIdentity, requestedSubagentCli } from "./sessionRuntime";
import { MessageList, mkMsg, type UiMessage } from "./MessageList";
import { useReadingColumn } from "./reading-column";
import "./chat.css";

/**
 * CR-062 / UI-CR062：子智能体只读详情（复用侧栏位置，不新建会话）。
 * - 顶部：返回图标 + 面包屑「主会话 / 子任务名」+ 状态；不显示子智能体/后台任务计数。
 * - 内容：子智能体本次运行的过程记录（状态、正文、工具、结果、产出），未知保持未知。
 * - 底部：只读提示与返回；子智能体由主会话派发，本视图不提供输入框。
 * - 记录只来自本进程运行时；刷新或重启后不承诺恢复，界面注明。
 */

const TONE: Record<string, "green" | "red" | "amber" | "gray"> = {
  运行中: "amber",
  待确认: "amber",
  成功: "green",
  失败: "red",
  已停止: "gray",
};

/** CR-122：结构化子事件投影到主会话消息模型，不制造丢失的工具关联。 */
export function subagentMessages(row: SubagentRow): UiMessage[] {
  const result: UiMessage[] = [];
  const events = [...(row.events ?? [])].sort((a, b) => (a.generation ?? 1) - (b.generation ?? 1) || (a.sequence != null && b.sequence != null ? a.sequence - b.sequence : a.at - b.at));
  const generations = [...new Set(events.map(ev => ev.generation ?? 1))];
  if (!generations.length) generations.push(row.generation ?? 1);
  for (const generation of generations) {
    const own = events.filter(ev => (ev.generation ?? 1) === generation);
    const task = own.find(ev => ev.kind === "status" && ev.fullTask)?.fullTask || (generation === (row.generation ?? 1) ? row.fullTask : undefined);
    const turnId = own.find(ev => ev.turnId)?.turnId ?? (generation === (row.generation ?? 1) ? row.turnId : null);
    const active = row.status === "运行中" && generation === (row.generation ?? 1);
    const statuses = own.filter(ev => ev.kind === "status");
    const success = generation === (row.generation ?? 1) ? row.status === "成功" : statuses[statuses.length - 1]?.status === "成功";
    const first = result.length;
    if (task) result.push(mkMsg({ id: `${row.id}:${generation}:task`, role: "user", content: task, turnId, createdAt: own[0]?.at ?? row.startedAt }));
    const messages = new Map<string, UiMessage>();
    const hasText = own.some(ev => ev.kind === "text" && !!ev.text);
    for (const [index, ev] of own.entries()) {
      if (ev.kind === "status" || (ev.kind === "output" && hasText)) continue;
      const key = `${row.id}:${generation}:${ev.kind}:${ev.messageId ?? ev.eventId ?? `legacy-${index}`}`;
      if (ev.kind === "text" || ev.kind === "thinking" || ev.kind === "output") {
        let message = messages.get(key);
        if (!message) {
          message = mkMsg({ id: key, role: "assistant", turnId, streaming: active, isFinal: false, createdAt: ev.at });
          messages.set(key, message);
          result.push(message);
        }
        if (ev.kind === "thinking") message.thinking = ev.text ?? "";
        else message.content = ev.text ?? "";
      } else {
        // 没有原生ID时给单侧记录独立键，只让它显示“来源/结果未记录”。
        const toolId = ev.toolCallId ? `${row.id}:${generation}:tool:${ev.toolCallId}` : `${key}:${ev.kind}:unpaired`;
        result.push(mkMsg({
          id: `${key}:${ev.kind}`, role: ev.kind === "tool" ? "tool_use" : "tool_result", toolId, turnId,
          toolName: ev.toolName ?? null, inputJson: ev.kind === "tool" ? ev.toolInput === undefined ? ev.text ?? null : typeof ev.toolInput === "string" ? ev.toolInput : JSON.stringify(ev.toolInput) : null,
          content: ev.kind === "result" ? ev.text ?? "" : "", isError: ev.isError ?? false, exitCode: ev.exitCode, createdAt: ev.at,
          streaming: active,
        }));
      }
    }
    if (generation === (row.generation ?? 1) && !hasText && !own.some(ev => ev.kind === "output") && row.output) {
      result.push(mkMsg({ id: `${row.id}:${generation}:output`, role: row.status === "失败" ? "error" : "assistant", content: row.output, turnId, streaming: active, isFinal: false, createdAt: row.endedAt }));
    }
    // 子CLI成功终态只确认最后工具边界之后的正文；中间进展不提升为最终交付。
    const ownMessages = result.slice(first);
    const lastTool = ownMessages.reduce((last, message, index) => message.role === "tool_use" || message.role === "tool_result" ? index : last, -1);
    const candidates = success ? ownMessages.slice(lastTool + 1).filter(message => message.role === "assistant" && !!message.content) : [];
    const final = candidates[candidates.length - 1];
    if (final) { final.isFinal = true; final.finalSource = "model"; }
  }
  return result;
}

export function SubagentPanel(props: { parentId: string; agentId: string; onBack: () => void; visible?: boolean; width?: number; height?: string }) {
  const [, force] = useState(0);
  const backRef = useRef<HTMLButtonElement | null>(null);
  const panelRef = useRef<HTMLDivElement | null>(null);
  const readingColumn = useReadingColumn(panelRef);
  const row: SubagentRow | null = findSubagent(props.parentId, props.agentId);
  const status = row?.status;

  // 子智能体事件在 Panel 隐藏期间仍持续写入运行态；这里按固定节拍复读，不上报、不改状态。
  useEffect(() => {
    if (props.visible === false) return;
    const timer = window.setInterval(() => force(v => v + 1), 500);
    return () => window.clearInterval(timer);
  }, [props.visible]);

  useEffect(() => {
    backRef.current?.focus({ preventScroll: true });
  }, [props.agentId]);

  useEffect(() => {
    if (props.visible === false) return;
    const onKey = (event: KeyboardEvent) => {
      if (event.key !== "Escape" || event.defaultPrevented) return;
      if (document.querySelector('dialog[open], [aria-modal="true"]')) return;
      // 浮层打开时由浮层消费 Escape；到达这里说明没有更高优先级层。
      event.preventDefault();
      props.onBack();
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [props.onBack, props.visible]);

  // 只有正文和运行状态改变时才重算，保留只读详情的阅读位置。
  const generation = row?.generation;
  const eventRevision = row?.eventRevision;
  const output = row?.output;
  const fullTask = row?.fullTask;
  const messages = useMemo(() => row ? subagentMessages(row) : [], [row, status, generation, eventRevision, output, fullTask]);
  const tone = status ? TONE[status] ?? "gray" : "gray";
  const identity = row ? presentSubagentIdentity(row.startedCli, requestedSubagentCli(row)) : null;

  return (
    <div ref={panelRef} className="chat-panel chat-agent-panel" hidden={props.visible === false} aria-label="子智能体只读详情" data-agent-view={props.agentId} style={{ height: props.height ?? "100%", ...(props.width ? { width: props.width } : {}), ...readingColumn.style }}>
      <div className="chat-head chat-agent-head">
        <button ref={backRef} type="button" className="chat-iconbtn chat-agent-back" title="返回主会话" aria-label="返回主会话" onClick={props.onBack}>
          <Icon name="arrowLeft" size={16} />
        </button>
        <nav className="chat-crumb" aria-label="会话位置">
          <button type="button" className="chat-crumb-link" onClick={props.onBack} title="返回主会话">主会话</button>
          <span className="chat-crumb-sep" aria-hidden>/</span>
          <span className="chat-crumb-current ellipsis" title={row?.title ?? "子智能体任务"}>{row?.title ?? "子智能体任务"}</span>
        </nav>
        <span className="spacer" />
        {row && (
          <span className={`chat-agent-state st-${tone}`} role="status">
            <span className={`chat-agent-dot dot-${tone}`} aria-hidden />
            {row.stateLabel ?? row.status}
          </span>
        )}
      </div>
      {row ? (
        <>
          <div className="chat-agent-meta-bar">
            {identity?.displayCli ? <span className="chat-agent-brand-mark" data-display-cli={identity.displayCli}><CliLogo id={identity.displayCli} size={16} /></span> : <Icon name="users" size={16} />}
            <span className="chat-agent-meta-cli">{identity?.description ?? "CLI 未知"}</span>
            <span className="chat-agent-meta-sep" aria-hidden>·</span>
            <span>{row.model ?? "模型未知"}</span>
            <span className="chat-agent-meta-sep" aria-hidden>·</span>
            <span>{row.duration ?? "耗时未知"}</span>
            <span className="chat-agent-meta-sep" aria-hidden>·</span>
            <span>{row.tokens ? `${row.tokens} tokens` : "tokens 未知"}</span>
            {row.taskId && <span className="chat-agent-task-tag" title={`任务 ${row.taskId}`}>任务 {row.taskId}</span>}
          </div>
          <MessageList msgs={messages} readOnly visible={props.visible} working={row.status === "运行中"} sessionKey={`subagent:${props.parentId}:${props.agentId}`} />
        </>
      ) : (
        <div className="chat-agent-missing" role="alert">
          <div className="chat-agent-missing-title">该子智能体记录已不可用</div>
          <p>可能已随会话运行态清理，或所在会话已关闭。返回主会话后可重新进入。</p>
          <button type="button" className="btn sm primary" onClick={props.onBack}>返回主会话</button>
        </div>
      )}
      <div className="chat-agent-readonly" role="note">
        <Icon name="eye" size={14} />
        <span>子智能体由主会话派发，这里只读；输入与发送在主会话进行。</span>
        <button type="button" className="btn sm" onClick={props.onBack}>返回主会话</button>
      </div>
    </div>
  );
}
