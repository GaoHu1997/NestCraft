// FEAT-010 / STORY-124 / CR-177 isolated real-component test shell.
// No production CSS overrides: inline styles below size only the test host/textarea.
import React, { useEffect, useRef, useState } from "react";
import { createRoot } from "react-dom/client";
import { ToastProvider } from "../src/components/ui";
import { installScrollbarReveal } from "../src/components/scrollbar";
import { MessageList, mkMsg, type UiMessage } from "../src/modules/chat/MessageList";
import { AgentStatsMenu } from "../src/modules/chat/AgentStatsMenu";
import { SubagentPanel } from "../src/modules/chat/SubagentPanel";
import { ChatOverlayProvider, useChatOverlay } from "../src/modules/chat/overlay";
import { getRuntime, type SubagentRow } from "../src/modules/chat/sessionRuntime";
import { useReadingColumn } from "../src/modules/chat/reading-column";
import "../src/theme/tokens.css";
import "../src/theme/base.css";
import "../src/modules/chat/chat.css";
import "../src/modules/chat/chat-reading-column.css";

const params = new URLSearchParams(location.search);
const fixture = await fetch("/cr177-fixture.json").then(response => response.json());
const scene = params.get("scene") || "screenshot-match";
const data = fixture.scenes[scene];
const layout = params.get("layout") || "sidebar";
const width = layout === "workbench" ? 1196 : layout === "narrow" ? 372 : 468;
document.documentElement.dataset.theme = params.get("theme") || "light";
const parentId = "cr177-synthetic-parent";
const stamp = 1797858000000;
let seq = 0;
const message = (p: Partial<UiMessage> & Pick<UiMessage, "role">) => mkMsg({ id: `cr177-${++seq}`, createdAt: stamp, messageSequence: seq, isFinal: false, ...p });
const agents: SubagentRow[] = data.topAgents.filter((a: any) => a.hasRuntime).map((a: any) => {
  const events: any[] = [{ kind: "status", status: a.status, fullTask: a.task, at: stamp, sequence: 0, generation: 1, turnId: "child-turn" }];
  for (const [i, st] of (a.steps || []).entries()) {
    const base = { at: stamp + i + 1, sequence: i + 1, generation: 1, turnId: "child-turn", messageId: `step-${i}` };
    if (st.type === "tool") {
      events.push({ ...base, sequence: events.length, kind: "tool", toolName: st.toolName, toolCallId: `child-tool-${i}`, toolInput: {} });
      events.push({ ...base, sequence: events.length, kind: "result", toolName: st.toolName, toolCallId: `child-tool-${i}`, text: st.output });
    } else events.push({ ...base, sequence: events.length, kind: st.type === "thinking" ? "thinking" : "text", text: st.text });
  }
  if (scene === "scroll-long") for (let i = 0; i < 14; i++) events.push({ kind: "text", text: `合成长流记录 ${i + 1}：核对细分渠道、投入周期及交付边界，仅用于子详情滚动压力验证，不是实际 CLI 回报。`, at: stamp + i + 200, sequence: i + 200, generation: 1, turnId: "child-turn", messageId: `long-${i}` });
  if (a.final) events.push({ kind: "text", text: a.final, at: stamp + 500, sequence: 500, generation: 1, turnId: "child-turn", messageId: "final" });
  return { id: a.id, title: a.title, cli: a.cli, requestedCli: a.cli, startedCli: a.cli, model: a.model, duration: a.duration, tokens: a.tokens, status: a.status === "执行失败" ? "失败" : a.status === "等待审批" ? "待确认" : a.status, stateLabel: a.status, parentId, parentToolCallId: `dispatch-${a.id}`, turnId: "turn-1", generation: 1, fullTask: a.task, output: a.final, events, eventRevision: 1, startedAt: stamp, endedAt: stamp + 796000 };
});
getRuntime(parentId).subagents = agents;
const msgs: UiMessage[] = [];
function addTool(st: any, turnId: string) {
  const toolId = `tool-${++seq}`;
  msgs.push(message({ role: "tool_use", toolId, toolName: st.toolName, inputJson: null, turnId }));
  msgs.push(message({ role: "tool_result", toolId, toolName: st.toolName, content: st.output, turnId }));
}
for (const turn of data.turns) {
  const minutes = Number(turn.workLabel.match(/(\d+)\s*分/)?.[1] || 0);
  const seconds = Number(turn.workLabel.match(/(\d+)\s*秒/)?.[1] || 0);
  msgs.push(message({ role: "user", content: turn.user, turnId: turn.id, workDurationMs: (minutes * 60 + seconds) * 1000, workDurationSource: "synthetic_fixture" }));
  for (const st of turn.steps) {
    if (st.kind === "subagent") {
      const a = fixture.agents[st.agentId];
      const launchPayload = '{"error":"启动前检查失败","api_key":"plain synthetic secret 177","token":"token synthetic value"}';
      msgs.push(message({ role: "subagent", turnId: turn.id, producerId: a.id, producerTask: a.title, parentToolCallId: `dispatch-${a.id}`, agentGeneration: 1, actualCli: a.hasRuntime ? a.cli : null, requestedCli: a.cli, sourceLabel: a.status, isError: a.isLaunchFail || a.status === "执行失败", content: a.isLaunchFail ? launchPayload : a.final || "", errorDetail: a.isLaunchFail ? "" : null, fullTask: a.task, agentRawInput: "SYNTHETIC_RAW_INPUT_MUST_NOT_INLINE", agentRawResult: "SYNTHETIC_RAW_RESULT_MUST_NOT_INLINE" }));
    } else if (st.kind === "assistant") msgs.push(message({ role: "assistant", turnId: turn.id, content: st.text || "", thinking: st.thinking?.text || null, thinkingMs: st.thinking?.duration ? Number.parseInt(st.thinking.duration) * 1000 : null }));
    else if (st.kind === "tool") addTool({ ...st, toolName: st.toolName === "subagent" ? "fixture_tool" : st.toolName }, turn.id);
    else if (st.kind === "tool-group") for (const item of st.items) addTool(item, turn.id);
  }
  if (turn.final) msgs.push(message({ role: "assistant", turnId: turn.id, content: turn.final, isFinal: true, finalSource: "model" }));
}

function Main({ active, open, messages, revision }: { active: boolean; open: (id: string) => void; messages: UiMessage[]; revision: number }) {
  const overlay = useChatOverlay();
  const ref = useRef<HTMLDivElement>(null);
  const reading = useReadingColumn(ref);
  return <div id="main-panel" ref={node => { (ref as any).current = node; (overlay.scopeRef as any).current = node; }} className="chat-panel" hidden={!active} style={{ width, height: "100%", ...reading.style }}>
    <div className="chat-head"><span className="chat-head-title">{data.title}</span><AgentStatsMenu msgs={messages} agents={agents} onOpen={open} /></div>
    <MessageList msgs={messages} subagents={agents} subagentRevision={revision} onOpenAgent={open} visible={active} sessionKey={parentId} />
    <div style={{ flex: "0 0 162px", padding: "12px" }}><textarea id="composer-draft" aria-label="测试壳草稿（非真实Composer）" defaultValue="等三个子智能体汇总后，再帮我做一版投入产出对比表" style={{ width: "100%", height: 60, resize: "none" }} /><small>CR-177 合成夹具；真实 MessageList / SubagentPanel / AgentStatsMenu；非完整 ChatPanel / Composer。</small></div>
  </div>;
}
function Harness() {
  const [view, setView] = useState<string | null>(null);
  const [messages, setMessages] = useState(msgs);
  const [revision, setRevision] = useState(0);
  useEffect(() => {
    (window as any).CR177Software = {
      ready: true, scene, agents, getMessages: () => messages,
      setStreaming: (value: string) => { setMessages(previous => previous.map(m => m.thinking ? { ...m, thinking: value, streaming: true } : m)); setRevision(x => x + 1); },
      injectCrossGeneration: () => { const a = agents[0]; setMessages(previous => [...previous.slice(0, 1), message({ role: "subagent", turnId: "turn-1", producerId: a.id, producerTask: "跨代旧记录不可误跳", parentToolCallId: a.parentToolCallId, agentGeneration: 0, sourceLabel: "成功", content: "旧代原文不得内联" }), ...previous.slice(1)]); },
      getView: () => view,
    };
  }, [messages, view]);
  return <ToastProvider><ChatOverlayProvider visible={!view}><Main active={!view} open={setView} messages={messages} revision={revision} />{view && <SubagentPanel parentId={parentId} agentId={view} onBack={() => setView(null)} width={width} />}</ChatOverlayProvider></ToastProvider>;
}
installScrollbarReveal();
const host = document.getElementById("root")!;
// UI-CR177 design review bar occupies 68px above its 832px stage at 1440×900.
// Match the actual component host and crop position without importing design CSS.
host.style.cssText = `display:flex;justify-content:flex-end;height:calc(100vh - 68px);width:100%;margin-top:68px;`;
createRoot(host).render(<Harness />);
