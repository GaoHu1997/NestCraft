import { useEffect, useRef, useState } from "react";
import { CliLogo, Icon } from "@/components/icons";
import { hasSubagentRuntime, mergeSubagentCalls, type UiMessage } from "./MessageList";
import { presentSubagentIdentity, subagentActivitySummary, subagentCapabilitiesSummary, type SubagentRow } from "./sessionRuntime";
import { useChatOverlay } from "./overlay";

const startedStates = new Set(["运行中", "成功", "已完成", "执行失败"]);
const notStartedStates = new Set(["派发中", "启动失败", "未派发", "派发已取消"]);

/** 顶部和消息过程均使用 mergeSubagentCalls 的同一投影。 */
export function AgentStatsMenu({ msgs, agents, onOpen }: { msgs: UiMessage[]; agents: SubagentRow[]; onOpen: (id: string) => void }) {
  const overlay = useChatOverlay();
  const exitTimer = useRef<number>();
  const menuOpen = overlay.activeOverlay === "agents";
  const [, tick] = useState(0);
  useEffect(() => () => window.clearTimeout(exitTimer.current), [menuOpen]);
  useEffect(() => {
    if (!agents.some(row => row.status === "运行中")) return;
    const timer = window.setInterval(() => tick(n => n + 1), 1000);
    return () => window.clearInterval(timer);
  }, [agents, agents.filter(row => row.status === "运行中").length]);
  const projected = mergeSubagentCalls(msgs, agents);
  const rows = projected.filter(row => row.role === "subagent");
  // 独立上报的子智能体没有派发调用卡时，也保留既有顶部入口。
  for (const agent of agents) {
    if (!rows.some(row => row.producerId === agent.id && (row.turnId ?? null) === (agent.turnId ?? null) && (row.agentGeneration ?? 1) === (agent.generation ?? 1))) {
      const standalone = mergeSubagentCalls([{ id: `agent-${agent.id}`, role: "subagent", producerId: agent.id, parentToolCallId: agent.parentToolCallId, agentGeneration: agent.generation, turnId: agent.turnId, content: "" } as UiMessage], [agent]);
      rows.push(...standalone);
      projected.push(...standalone);
    }
  }
  // 派发中或启动失败的记录也可能已有 ID，不能仅凭 ID 当作已启动。
  const startedIds = new Set<string>();
  for (const row of rows) {
    const state = row.sourceLabel ?? "";
    if (row.producerId && !notStartedStates.has(state) && (row.actualCli || startedStates.has(state))) {
      startedIds.add(row.producerId);
    }
  }
  const started = startedIds.size;
  const { close } = overlay;
  useEffect(() => {
    if (!started && menuOpen) close(false);
  }, [started, menuOpen, close]);
  if (!started) return null;
  const pending = rows.filter(row => row.sourceLabel === "派发中").length;
  const failed = rows.filter(row => row.sourceLabel === "启动失败").length;
  const label = `${started} 个子智能体`;
  const statusCounts = [pending ? `${pending} 派发中` : "", failed ? `${failed} 启动失败` : ""].filter(Boolean).join(" · ");
  return <div className="chat-drop-wrap chat-agent-anchor chat-live-agents"
    onPointerEnter={event => { if (event.pointerType === "mouse") window.clearTimeout(exitTimer.current); }}
    onPointerLeave={event => {
      if (event.pointerType !== "mouse" || !menuOpen) return;
      window.clearTimeout(exitTimer.current);
      exitTimer.current = window.setTimeout(() => overlay.close(false), 180);
    }}>
    <button className="chat-count-btn" data-chat-overlay-trigger="agents" aria-expanded={menuOpen} onClick={event => overlay.toggle("agents", event.currentTarget)}><Icon name="users" size={14} />{label}<Icon name="chevronDown" size={12} /></button>
    {menuOpen && <div className="chat-drop" data-chat-overlay="agents" role="dialog" aria-label="子智能体">
      <div className="chat-drop-h"><b>子智能体</b><span className="chat-drop-cap">{statusCounts || "仅本会话"}</span></div>
      <div className="chat-drop-list">{rows.map(row => {
        const identity = presentSubagentIdentity(row.actualCli, row.requestedCli);
        const state = row.sourceLabel;
        const tone = row.isError ? "bad" : state === "运行中" || state === "派发中" ? "warn" : state === "成功" || state === "已完成" ? "good" : "";
        const knownNotStarted = notStartedStates.has(state ?? "");
        const runtimeId = hasSubagentRuntime(row, agents, projected) ? row.producerId : null;
        const activity = subagentActivitySummary({ activity: row.activity, stateLabel: state, status: state, hasRuntime: !!runtimeId });
        const capabilities = subagentCapabilitiesSummary(row.capabilitiesSnapshot);
        const key = JSON.stringify([row.turnId, row.id]);
        const content = <>
            {identity.displayCli ? <span className="chat-agent-brand-mark" data-display-cli={identity.displayCli}><CliLogo id={identity.displayCli} size={25} /></span> : <Icon name="users" size={25} />}
            <span className="chat-agent-main">
              <b title={row.producerTask ?? undefined}>{row.producerTask}</b>
              <span className="chat-agent-list-identity" title={identity.description}>
                {identity.shortDescription} · <span className={`chat-agent-list-state ${tone}`}>{state}</span>
              </span>
              <span className="chat-agent-list-activity" title={activity}>{activity}</span>
              <span className="chat-agent-list-capabilities" title={capabilities}>{capabilities}</span>
            </span>
            <span className="chat-agent-usage">
              <span>{row.agentTokens != null ? `${row.agentTokens} tok` : "未上报"}</span>
              <span>{row.agentDuration ?? (knownNotStarted ? "未启动" : "耗时未知")}</span>
            </span>
        </>;
        return runtimeId
          ? <button key={key} type="button" className="chat-agent-row" aria-label={`查看子会话 ${row.producerTask}`} onClick={() => {
            overlay.close(false);
            onOpen(runtimeId);
          }}>{content}<Icon name="chevronRight" size={12} /></button>
          : <div key={key} className="chat-agent-row">{content}</div>;
      })}</div>
    </div>}
  </div>;
}
