import { useEffect, useState } from "react";
import { CliLogo, Icon } from "@/components/icons";
import { mergeSubagentCalls, type UiMessage } from "./MessageList";
import type { SubagentRow } from "./sessionRuntime";
import { useChatOverlay } from "./overlay";

/** 顶部和消息过程均使用 mergeSubagentCalls 的同一投影。 */
export function AgentStatsMenu({ msgs, agents, onOpen }: { msgs: UiMessage[]; agents: SubagentRow[]; onOpen: (id: string) => void }) {
  const overlay = useChatOverlay();
  const [selected, setSelected] = useState<string | null>(null);
  const [, tick] = useState(0);
  useEffect(() => {
    if (!agents.some(row => row.status === "运行中")) return;
    const timer = window.setInterval(() => tick(n => n + 1), 1000);
    return () => window.clearInterval(timer);
  }, [agents, agents.filter(row => row.status === "运行中").length]);
  const rows = mergeSubagentCalls(msgs, agents).filter(row => row.role === "subagent");
  // 独立上报的子智能体没有派发调用卡时，也保留既有顶部入口。
  for (const agent of agents) {
    if (!rows.some(row => row.producerId === agent.id && (row.agentGeneration ?? 1) === (agent.generation ?? 1))) {
      rows.push(...mergeSubagentCalls([{ id: `agent-${agent.id}`, role: "subagent", producerId: agent.id, agentGeneration: agent.generation, content: "" } as UiMessage], [agent]));
    }
  }
  if (!rows.length) return null;
  const started = new Set(rows.flatMap(row => row.producerId ? [row.producerId] : [])).size;
  const pending = rows.filter(row => row.sourceLabel === "派发中").length;
  const failed = rows.filter(row => row.sourceLabel === "启动失败").length;
  const label = [started ? `${started} 子智能体` : "", pending ? `${pending} 派发中` : "", failed ? `${failed} 启动失败` : ""].filter(Boolean).join(" · ") || `${rows.length} 派发记录`;
  const detail = rows.find(row => row.id === selected);
  return <div className="chat-drop-wrap chat-agent-anchor chat-live-agents">
    <button className="chat-count-btn" data-chat-overlay-trigger="agents" aria-expanded={overlay.activeOverlay === "agents"} onClick={event => overlay.toggle("agents", event.currentTarget)}><Icon name="users" size={14} />{label}<Icon name="chevronDown" size={12} /></button>
    {overlay.activeOverlay === "agents" && <div className="chat-drop" data-chat-overlay="agents" role="dialog" aria-label="子智能体">
      <div className="chat-drop-h"><b>子智能体</b><span className="chat-drop-cap">{label}</span></div>
      <div className="chat-drop-list">{rows.map(row => <button key={row.id} type="button" className="chat-agent-row" aria-label={`查看派发 ${row.producerTask}`} onClick={() => {
        if (row.producerId && agents.some(agent => agent.id === row.producerId)) { overlay.close(false); onOpen(row.producerId); }
        else setSelected(row.id);
      }}>
        {row.actualCli || row.cli ? <CliLogo id={row.actualCli ?? row.cli!} size={25} /> : <Icon name="users" size={25} />}
        <span className="chat-agent-main"><b title={row.producerTask ?? undefined}>{row.producerTask}</b><span>{row.actualCli ?? row.cli ?? (row.requestedCli ? `请求 ${row.requestedCli}` : "执行器未确认")} · <span className={`chat-agent-list-state ${row.isError ? "bad" : row.sourceLabel === "运行中" || row.sourceLabel === "派发中" ? "warn" : row.sourceLabel === "成功" ? "good" : ""}`}>{row.sourceLabel}</span></span></span>
        <span className="chat-agent-usage"><span>{row.agentTokens != null ? `${row.agentTokens} tok` : "未上报"}</span><span>{row.agentDuration ?? (row.producerId ? "耗时未知" : "未启动")}</span></span><Icon name="chevronRight" size={12} />
      </button>)}</div>
      {detail && <details className="chat-agent-dispatch-detail" open><summary>派发详情</summary><p>{detail.producerTask} · {detail.sourceLabel}</p><pre>{detail.agentRawResult || detail.agentRawInput || "尚未上报派发结果"}</pre></details>}
    </div>}
  </div>;
}
