// CR-141 / FEAT-012：正式组件的隔离合成夹具，不调用业务、模型或真实会话。
import React, { useRef, useState } from "react";
import { createRoot } from "react-dom/client";
import { hasSubagentRuntime, MessageList, mergeSubagentCalls, mkMsg, type UiMessage } from "@/modules/chat/MessageList";
import { AgentStatsMenu } from "@/modules/chat/AgentStatsMenu";
import { SubagentPanel } from "@/modules/chat/SubagentPanel";
import { ChatOverlayProvider, useChatOverlay } from "@/modules/chat/overlay";
import { getRuntime, retainSubagentMessages, upsertSubagent } from "@/modules/chat/sessionRuntime";
import { useReadingColumn } from "@/modules/chat/reading-column";
import { installScrollbarReveal } from "@/components/scrollbar";
import "@/theme/tokens.css";
import "@/theme/base.css";
import "@/theme/icons.css";
import "@/modules/chat/chat.css";
import "@/modules/chat/chat-reading-column.css";

installScrollbarReveal();
const sid = "cr144-f012-fixture";
const raw = Array.from({ length: 36 }, (_, i) => `合成过程 ${i + 1}：保持独立原始记录。`);
const call = (id: string, cli: string | undefined, taskName: string, result?: Record<string, unknown>, isError = false): UiMessage[] => [
  mkMsg({ id: `call-${id}`, role: "tool_use", toolId: id, toolName: "subagent", streaming: !result,
    inputJson: JSON.stringify({ ...(cli ? { cli } : {}), taskName, task: taskName, fixture: raw }, null, 2), createdAt: 2 }),
  ...(result ? [mkMsg({ id: `result-${id}`, role: "tool_result", toolId: id, content: JSON.stringify(result), isError, createdAt: 3 })] : []),
];
upsertSubagent(sid, { id: "running-grok", cli: "grok", taskName: "复核结果", task: "复核结果", status: "running", parentToolCallId: "grok", generation: 1, processStarted: true, actualCli: "grok" });
const detailSid = `${sid}-detail`;
upsertSubagent(detailSid, { id: "created", requestedCli: "claude", taskName: "创建态检查", task: "创建态检查", status: "dispatching", processStarted: false, generation: 1 });
upsertSubagent(detailSid, { id: "stopped", cli: "claude", taskName: "停止态检查", task: "停止态检查", status: "running", processStarted: true, generation: 1 });
upsertSubagent(detailSid, { id: "stopped", cli: "claude", task: "停止态检查", status: "stopped", generation: 1 });
upsertSubagent(detailSid, { id: "unknown", taskName: "未知历史检查", task: "未知历史检查", status: "failed", processStarted: false, generation: 1 });
upsertSubagent(detailSid, { id: "difference", cli: "grok", taskName: "差异检查", task: "差异检查", status: "running", processStarted: true, actualCli: "codex", generation: 1 });
upsertSubagent(detailSid, { id: "codex-native:fixture", cli: "grok", taskName: "原生身份检查", task: "原生身份检查", status: "dispatching", processStarted: false, generation: 1 });
upsertSubagent(detailSid, { id: "long-result", cli: "grok", taskName: "长输出复核", task: "逐条复核合成输出", status: "running", processStarted: true, generation: 1 });
upsertSubagent(detailSid, { id: "long-result", status: "completed", task: "逐条复核合成输出", generation: 1, output: Array(3).fill(raw.join("\n\n")).join("\n\n") });
const base = [
  mkMsg({ id: "user", role: "user", content: "调用三个 CLI 子智能体，并显示各自身份。", createdAt: 1, workDurationMs: 18000 }),
  ...call("codex", "codex", "核对需求"),
  ...call("claude", "claude", "检查代码", { status: "launch_failed", error: "CLI 配置不可用，尚未启动。" }, true),
  ...call("grok", "grok", "复核结果", { status: "async_launched", agentId: "running-grok", cli: "grok" }),
  mkMsg({ id: "unknown", role: "subagent", producerTask: "旧运行记录", sourceLabel: "身份未知", createdAt: 4 }),
  ...call("difference", "grok", "身份差异示例", { source: "nestcraft_dispatch", status: "failed", processStarted: true, actualCli: "codex", agentId: "difference-agent", output: "请求目标与实际执行器不符。" }, true),
  mkMsg({ id: "answer", role: "assistant", content: "派发目标已明确时即使用对应标志；执行状态单独显示，不把 Logo 当作启动成功证明。", createdAt: 10 }),
];
const longRows = Array.from({ length: 16 }, (_, index) => mkMsg({
  id: `long-row-${index}`, role: "subagent", requestedCli: "codex", producerTask: `长列表合成记录 ${index + 1}`, sourceLabel: "已完成", createdAt: 9,
}));
const matrixAgents = [
  ["running", "运行任务", "running"], ["success", "成功任务", "completed"], ["failed", "失败任务", "failed"], ["stopped", "停止任务", "stopped"], ["approval", "待审任务", "running"], ["noevents", "无事件任务", "completed"]
].map(([id, task, status]) => { upsertSubagent(sid, { id: "matrix-" + id, cli: "codex", taskName: task, task, status: "running", generation: 1, processStarted: true, parentToolCallId: "matrix-call-" + id }); return upsertSubagent(sid, { id: "matrix-" + id, status, generation: 1, output: id === "noevents" ? "最终输出：没有过程事件，保留已取得结果。" : id === "failed" ? "合成失败原因：命令退出码 1。" : id === "stopped" ? "合成结果：用户已停止。" : id === "approval" ? "等待审批；未执行待批准操作。" : "合成执行正文。" }); });
const matrixBase = [...matrixAgents.map(row => mkMsg({ id: "matrix-msg-" + row.id, role: "subagent", producerId: row.id, parentToolCallId: row.parentToolCallId, agentGeneration: row.generation, producerTask: row.task, sourceLabel: row.stateLabel, requestedCli: row.requestedCli })), ...call("history", "claude", "纯历史调用", { status: "launch_failed", error: "CLI 配置不可用，尚未启动。" }, true), mkMsg({ id: "stale", role: "subagent", producerId: "matrix-running", agentGeneration: 9, producerTask: "失效代次调用", sourceLabel: "已完成", requestedCli: "codex" })];
const longBase = [...base.slice(0, -1), ...longRows, base[base.length - 1]];

let logicRevision = 0;
function logicChecks() {
  const rows = getRuntime(sid).subagents.filter(row => !row.id.startsWith("matrix-"));
  const merged = mergeSubagentCalls(base, rows);
  const check = (name: string, value: boolean) => ({ name, passed: value });
  const native = mergeSubagentCalls([
    mkMsg({ id: "native", role: "tool_use", toolId: "native", toolName: "codex_spawn_agent", inputJson: '{"cli":"grok","taskName":"原生子线程"}', streaming: true }),
  ])[0];
  const restartSid = `${sid}-restart-${++logicRevision}`;
  upsertSubagent(restartSid, { id: "restart", cli: "claude", status: "running", task: "首代", generation: 1 });
  const next = upsertSubagent(restartSid, { id: "restart", cli: "grok", status: "failed", task: "次代", generation: 2, processStarted: false });
  const stopped = upsertSubagent(restartSid, { id: "stopped", cli: "claude", status: "running", task: "检查" });
  upsertSubagent(restartSid, { id: "stopped", cli: "claude", status: "stopped", task: "检查" });
  upsertSubagent(restartSid, { id: "unknown-target", cli: "claude", actualCli: "codex", processStarted: true, status: "running", task: "上代", generation: 1 });
  const unknownTarget = upsertSubagent(restartSid, { id: "unknown-target", status: "failed", task: "本代", generation: 2, processStarted: false });
  upsertSubagent(restartSid, { id: "null-target", cli: "claude", status: "running", task: "上代", generation: 1 });
  const nullTarget = upsertSubagent(restartSid, { id: "null-target", cli: null, requestedCli: null, status: "failed", task: "本代", generation: 2, processStarted: false });
  const explicitTarget = upsertSubagent(restartSid, { id: "explicit-target", cli: "grok", requestedCli: "claude", status: "dispatching", task: "结构化目标优先", generation: 1, processStarted: false });
  upsertSubagent(restartSid, { id: "explicit-target", status: "running", task: "同代进程启动", generation: 1, processStarted: true, actualCli: "claude" });
  const retainedTarget = upsertSubagent(restartSid, { id: "explicit-target", status: "completed", task: "同代已完成", generation: 1 });
  const nativeRuntime = upsertSubagent(restartSid, { id: "codex-native:runtime", cli: "grok", requestedCli: "claude", actualCli: "grok", status: "running", task: "原生线程", generation: 1, processStarted: true });
  const noStart = upsertSubagent(restartSid, { id: "no-start", cli: "codex", status: "running", task: "未确认启动", processStarted: false, generation: 1 });
  upsertSubagent(restartSid, { id: "stable-actual", cli: "claude", actualCli: "grok", processStarted: true, status: "running", task: "实际与目标不符", generation: 1 });
  const afterDelta = upsertSubagent(restartSid, { id: "stable-actual", cli: "claude", status: "running", task: "正常增量", content: "合成过程", generation: 1 });
  upsertSubagent(restartSid, { id: "legacy-conflict", cli: "grok", requestedCli: "claude", status: "dispatching", task: "结构化字段优先" });
  const afterLegacy = upsertSubagent(restartSid, { id: "legacy-conflict", cli: "grok", status: "running", task: "兼容字段", processStarted: false });
  const prelaunch = upsertSubagent(restartSid, { id: "prelaunch", requestedCli: "claude", status: "launch_failed", task: "未启动即失败", generation: 1 });
  const unknownFailure = upsertSubagent(restartSid, { id: "unknown-failure", status: "failed", task: "旧记录没有启动证据", generation: 1 });
  const standalone = mergeSubagentCalls([mkMsg({ id: "standalone", role: "subagent", producerId: "explicit-target", agentGeneration: 1 })], [retainedTarget])[0];
  const parentFallback = mergeSubagentCalls([mkMsg({ id: "parent-fallback", role: "subagent", cli: "codex", producerTask: "Grok任务" })])[0];
  const wait = mkMsg({ id: "wait", role: "tool_use", toolId: "wait", toolName: "subagent_wait", inputJson: '{"agentId":"running-grok"}' });
  const independentWait = mergeSubagentCalls([...base, wait], rows);
  const separateGenerations = mergeSubagentCalls([
    ...call("generation-one", "claude", "首代", { source: "nestcraft_dispatch", agentId: "same-agent", processStarted: true, actualCli: "claude", generation: 1, status: "done" }),
    mkMsg({ id: "generation-two", role: "subagent", producerId: "same-agent", parentToolCallId: "generation-one", agentGeneration: 2, requestedCli: "grok", sourceLabel: "派发中" }),
  ]);
  const alternateTarget = mergeSubagentCalls(call("explicit-result", "grok", "结构化回执目标与实际", {
    requestedCli: "claude", actualCli: "codex", agentId: "explicit-result", processStarted: true, status: "done", source: "nestcraft_dispatch",
  }))[0];
  const storedNative = mergeSubagentCalls([mkMsg({ id: "stored", role: "subagent", producerId: "codex-native:stored", requestedCli: "grok", actualCli: "grok" })])[0];
  const currentRun = upsertSubagent(restartSid, { id: "same-agent", requestedCli: "grok", status: "dispatching", task: "次代", parentToolCallId: "generation-one", generation: 2, processStarted: false });
  const stale = upsertSubagent(restartSid, { id: "unknown-target", cli: "claude", actualCli: "codex", processStarted: true, status: "running", task: "迟到上代", generation: 1, sequence: 50 });
  return [
    check("创建目标身份未冒充实际启动", merged.find(m => m.id === "call-codex")?.requestedCli === "codex" && !merged.find(m => m.id === "call-codex")?.actualCli),
    check("启动前失败保留目标身份及失败", merged.find(m => m.id === "call-claude")?.requestedCli === "claude" && !merged.find(m => m.id === "call-claude")?.actualCli && merged.find(m => m.id === "call-claude")?.isError === true),
    check("真实执行与请求目标分别保留", merged.find(m => m.id === "call-difference")?.actualCli === "codex" && merged.find(m => m.id === "call-difference")?.requestedCli === "grok"),
    check("未知历史未猜身份", !merged.find(m => m.id === "unknown")?.actualCli && !merged.find(m => m.id === "unknown")?.requestedCli),
    check("原生工具身份固定Codex", native.requestedCli === "codex" && !native.actualCli),
    check("次代启动前失败不继承实际执行器", !next.startedCli),
    check("停止不丢实际启动身份", stopped.startedCli === "claude"),
    check("同一次调用与运行事件只有一张卡", merged.filter(m => m.role === "subagent").length === 5),
    check("次代目标缺失不继承旧目标或旧实际执行器", !unknownTarget.cli && !unknownTarget.requestedCli && !unknownTarget.startedCli),
    check("次代明确空目标保持未知", !nullTarget.cli && !nullTarget.requestedCli && !nullTarget.startedCli),
    check("明确requestedCli优先于兼容cli", explicitTarget.requestedCli === "claude"),
    check("同代省略目标仍保留真实目标及实际执行器", retainedTarget.requestedCli === "claude" && retainedTarget.startedCli === "claude"),
    check("原生运行事件目标与实际固定Codex", nativeRuntime.requestedCli === "codex" && nativeRuntime.startedCli === "codex"),
    check("明确尚未启动不伪造实际执行器", noStart.requestedCli === "codex" && !noStart.startedCli),
    check("独立运行事件也投影明确目标", standalone.requestedCli === "claude" && standalone.actualCli === "claude"),
    check("父CLI回退和任务文案不成为目标身份", !parentFallback.requestedCli && !parentFallback.actualCli),
    check("等待工具保留独立原参数", independentWait.find(row => row.id === "wait")?.inputJson === wait.inputJson && independentWait.find(row => row.id === "wait")?.role === "tool_use"),
    check("同agent不同代次不合并", separateGenerations.filter(row => row.role === "subagent").length === 2),
    check("迟到旧代次不改本代未知身份与失败状态", stale.generation === 2 && !stale.requestedCli && !stale.startedCli && stale.status === "失败"),
    check("普通增量不改已确认的不同执行器", afterDelta.requestedCli === "claude" && afterDelta.startedCli === "grok"),
    check("兼容cli不能盖同代结构化请求目标", afterLegacy.requestedCli === "claude"),
    check("启动前失败保留目标并准确区分旧失败", prelaunch.requestedCli === "claude" && prelaunch.stateLabel === "启动失败" && !prelaunch.startedCli && unknownFailure.stateLabel === "失败"),
    check("宿主回执目标优先于工具输入兼容字段", alternateTarget.requestedCli === "claude" && alternateTarget.actualCli === "codex"),
    check("过期代次的只读入口不会误开本代记录", !hasSubagentRuntime(separateGenerations[0], [currentRun]) && hasSubagentRuntime(separateGenerations[1], [currentRun])),
    check("仅有结构化原生身份的历史也固定Codex", storedNative.requestedCli === "codex" && storedNative.actualCli === "codex"),
  ];
}

function Conversation() {
  const panel = useRef<HTMLDivElement>(null);
  const reading = useReadingColumn(panel);
  const overlay = useChatOverlay();
  const [revision, rerender] = useState(0);
  const [msgs, setMsgs] = useState(new URLSearchParams(location.search).has("matrix") ? matrixBase : base);
  const [detail, setDetail] = useState<{ parentId: string; agentId: string } | null>(null);
  const agents = getRuntime(sid).subagents.filter(row => msgs === matrixBase ? row.id.startsWith("matrix-") : !row.id.startsWith("matrix-"));
  (window as any).__cr141F012 = {
    logic: logicChecks,
    matrix: () => setMsgs(matrixBase),
    expired: () => setDetail({ parentId: sid, agentId: "missing-record" }),
    merged: () => mergeSubagentCalls(msgs, agents),
    reload: () => { setMsgs(current => retainSubagentMessages(base.filter(row => row.role !== "subagent").map(row => ({ ...row })), current)); rerender(n => n + 1); },
    long: () => setMsgs(longBase),
    detail: (id: boolean | string) => setDetail(id === true ? { parentId: sid, agentId: "running-grok" } : id ? { parentId: detailSid, agentId: String(id) } : null),
  };
  return <div style={{ display: "flex", height: "100vh", width: "100%" }}>
    <div ref={panel} className="chat-panel" hidden={!!detail} style={{ height: "100%", width: "100%", ...reading.style }}>
      <div className="chat-head" ref={overlay.scopeRef}>
        <b className="chat-head-title">核对并行子任务</b>
        <AgentStatsMenu msgs={msgs} agents={agents} onOpen={agentId => setDetail({ parentId: sid, agentId })} />
      </div>
      <MessageList msgs={msgs} subagents={agents} subagentRevision={revision} visible={!detail} onOpenAgent={agentId => setDetail({ parentId: sid, agentId })} />
      <div className="chat-composer-wrap">
        <textarea aria-label="验证草稿保持" defaultValue="保留草稿与选区" style={{ height: 58, width: "100%", background: "var(--paper)", color: "var(--ink)" }} />
      </div>
    </div>
    {detail && <SubagentPanel parentId={detail.parentId} agentId={detail.agentId} onBack={() => setDetail(null)} width={window.innerWidth} />}
  </div>;
}

createRoot(document.getElementById("root")!).render(<ChatOverlayProvider><Conversation /></ChatOverlayProvider>);
