// BUG052: 正式MessageList/SubagentPanel隔离验证入口；所有记录均为本地合成夹具。
import React, { useRef, useState } from "react";
import { createRoot } from "react-dom/client";
import { fromChatMessage, MessageList, type UiMessage } from "../src/modules/chat/MessageList";
import { SubagentPanel } from "../src/modules/chat/SubagentPanel";
import { ChatOverlayProvider } from "../src/modules/chat/overlay";
import { dropRuntime, getRuntime, retainSubagentMessages } from "../src/modules/chat/sessionRuntime";
import { useReadingColumn } from "../src/modules/chat/reading-column";
import { installScrollbarReveal } from "../src/components/scrollbar";
import { finalRows, reusedRows, nativeRows, platformRows, stoppedRows, longRows, sid } from "./bug052-fixtures";
import { checks, seedCodex, seedGrok } from "./bug052-checks";
import "../src/theme/tokens.css";
import "../src/theme/base.css";
import "../src/theme/icons.css";
import "../src/modules/chat/chat.css";
import "../src/modules/chat/chat-reading-column.css";
installScrollbarReveal();
const cases = { final: finalRows, reused: reusedRows, native: nativeRows, platform: platformRows, stopped: stoppedRows, long: longRows };
type Case = keyof typeof cases;
function Harness() {
  const [scenario, setScenario] = useState<Case>("final");
  const [messages, setMessages] = useState(() => finalRows.map(fromChatMessage));
  const [revision, setRevision] = useState(0);
  const [detail, setDetail] = useState<string | null>(null);
  const [result, setResult] = useState<ReturnType<typeof checks> | null>(null);
  const [snapshot, setSnapshot] = useState("持久合同投影");
  const panel = useRef<HTMLDivElement>(null), reading = useReadingColumn(panel);
  const select = (value: Case) => { dropRuntime(sid); setScenario(value); setMessages(cases[value].map(fromChatMessage)); setDetail(null); setSnapshot("持久合同投影"); setRevision(n => n + 1); };
  const reload = (cold = false) => { if (cold) dropRuntime(sid); setMessages(previous => cold ? cases[scenario].map(fromChatMessage) : retainSubagentMessages(cases[scenario].filter(row => row.role !== "system" || JSON.parse(row.metaJson || "{}").kind !== "nativeSubagent").map(fromChatMessage), previous)); setSnapshot(cold ? "冷重开：只读持久记录，无runtime" : "无卡快照＋cached保留投影"); setRevision(n => n + 1); };
  const openGrok = () => { seedGrok(sid); setDetail("grok-detail"); setRevision(n => n + 1); };
  const codex = (generation: number, late = false) => { const row = seedCodex(sid, generation, late); setDetail(row.id); setRevision(n => n + 1); };
  (window as any).__bug052UI = { select, reload, grok: openGrok, codex, checks, inspect: () => ({ scenario, messages: structuredClone(messages), runtime: structuredClone(getRuntime(sid)), detail, snapshot }) };
  return <main style={{ height: "100vh", display: "flex", flexDirection: "column" }}>
    <div aria-label="BUG052验证控制台" style={{ padding: 8, borderBottom: "1px solid var(--line)", display: "flex", gap: 6, flexWrap: "wrap", flex: "0 0 auto" }}>
      <strong>BUG052 本地合成集成夹具</strong>
      {([ ["final", "最终正文/受理顺序"], ["reused", "跨轮复用工具ID"], ["native", "Claude原生快照"], ["stopped", "停止/宿主兜底"], ["platform", "平台工具回归"], ["long", "长输出/滚动"] ] as [Case, string][]).map(([key, label]) => <button key={key} onClick={() => select(key)} aria-pressed={scenario === key}>{label}</button>)}
      <button onClick={() => reload()}>快照合并</button><button onClick={() => reload(true)}>冷重开</button>
      <button onClick={openGrok}>Grok详情</button><button onClick={() => codex(1)}>Codex首代</button><button onClick={() => codex(2)}>Codex次代运行</button><button onClick={() => codex(2, true)}>注入旧代迟到</button>
      <button onClick={() => { setDetail(null); setRevision(n => n + 1); }}>返回消息</button>
      <button onClick={() => setResult(checks())}>运行纯投影断言</button>
      <button onClick={() => { document.documentElement.dataset.theme = document.documentElement.dataset.theme === "dark" ? "light" : "dark"; }}>切换浅深主题</button>
    </div>
    <div role="status" style={{ padding: "4px 8px", fontSize: 12 }}>场景 {scenario} · {snapshot} · {detail ? `只读详情 ${detail}` : "正式MessageList"} · 合成记录，不代表后端事件生成/数据库/原生宿主通过；visual未验。</div>
    {result && <details open style={{ maxHeight: 180, overflow: "auto", flex: "0 0 auto" }}><summary>纯投影断言：{result.filter(r => r.passed).length}/{result.length}</summary><pre id="bug052-check-results">{JSON.stringify(result, null, 2)}</pre></details>}
    <div style={{ flex: "1 1 auto", minHeight: 0, position: "relative" }}>
      <div ref={panel} className="chat-panel" hidden={!!detail} style={{ height: "100%", width: "100%", ...reading.style }}>
        <MessageList msgs={messages} subagents={getRuntime(sid).subagents} subagentRevision={revision} visible={!detail} sessionKey={`bug052:${scenario}`} onOpenAgent={setDetail} />
        <div className="chat-composer-wrap"><textarea aria-label="BUG052验证草稿和选区" defaultValue={"DRAFT052：保留草稿与选区\n" + Array.from({ length: 20 }, (_, i) => `合成草稿第${i + 1}行`).join("\n")} style={{ width: "100%", height: 64, resize: "vertical", color: "var(--ink)", background: "var(--paper)" }} /></div>
      </div>
      {detail && <SubagentPanel parentId={sid} agentId={detail} onBack={() => setDetail(null)} width={window.innerWidth} />}
    </div>
  </main>;
}
createRoot(document.getElementById("root")!).render(<ChatOverlayProvider><Harness /></ChatOverlayProvider>);
