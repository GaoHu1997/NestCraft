// BUG052 合成合同夹具：不读真实会话，不连接后端；时间仅表示本次合成记录发生时间。
import type { ChatMessage } from "../src/api";
export const sid = "bug052-integration-isolated";
const row = (id: string, role: ChatMessage["role"], content: string, meta: Record<string, unknown> = {}): ChatMessage => ({
  id, sessionId: sid, role, content, metaJson: JSON.stringify(meta), refsJson: null, gitContextJson: null, createdAt: Date.now(),
});
const msg = (turnId: string, n: number, role: ChatMessage["role"], content: string, meta: Record<string, unknown> = {}) => row(`msg-${turnId}-${n}`, role, content, { turnId, messageSequence: n, ...meta });
const call = (turn: string, n: number, toolId: string, cli: string, task: string) => msg(turn, n, "tool_use", "subagent", { toolId, input: JSON.stringify({ cli, taskName: task, task }) });
const receipt = (turn: string, n: number, toolId: string, agentId: string, output: string, extra: Record<string, unknown> = {}) => msg(turn, n, "tool_result", JSON.stringify({ source: "nestcraft_dispatch", status: "done", agentId, output, generation: 1, processStarted: true, actualCli: "grok", ...extra }), { toolId });
export const finalRows = [
  msg("dispatch", 0, "user", "按实际受理顺序运行 Grok 和 Claude，并给出最终答复。", { workDurationMs: 1200 }),
  msg("dispatch", 1, "assistant", "PROCESS052：先检查原始证据。", { isFinal: false }),
  call("dispatch", 2, "dispatch-grok", "grok", "ORDER052-A：先受理Grok"),
  receipt("dispatch", 3, "dispatch-grok", "grok-fixture", "Grok任务完成"),
  call("dispatch", 4, "dispatch-claude", "claude", "ORDER052-B：后受理Claude"),
  receipt("dispatch", 5, "dispatch-claude", "claude-fixture", "Claude任务完成", { actualCli: "claude" }),
  msg("dispatch", 6, "assistant", "FINAL052：两项任务已按受理顺序完成。", { isFinal: true, finalSource: "model" }),
  msg("dispatch", 7, "assistant", "HOST052：宿主确认原调用终态，不替换模型最终正文。", { kind: "subagentSummary", source: "host" }),
];
export const reusedRows = [
  msg("round-one", 0, "user", "第一轮复用工具ID"), call("round-one", 1, "reused-tool", "grok", "ROUND052-ONE"),
  receipt("round-one", 2, "reused-tool", "round-one-agent", "RESULT052-ONE"),
  msg("round-one", 3, "assistant", "FINAL052-ONE", { isFinal: true, finalSource: "model" }),
  msg("round-two", 0, "user", "第二轮使用相同工具ID"), call("round-two", 1, "reused-tool", "claude", "ROUND052-TWO"),
  receipt("round-two", 2, "reused-tool", "round-two-agent", "RESULT052-TWO", { actualCli: "claude" }),
  msg("round-two", 3, "assistant", "FINAL052-TWO", { isFinal: true, finalSource: "model" }),
];
export const nativeId = "claude-native:native-turn:native-task";
export const nativeRows = [
  msg("native-turn", 0, "user", "验证 Claude 原生卡片冷重开顺序"),
  msg("native-turn", 1, "tool_use", "Task", { toolId: "native-task", input: '{"description":"NATIVE052：原生任务","prompt":"只读合成任务"}' }),
  row(`subagent-${nativeId}-1`, "system", "", { kind: "nativeSubagent", producerId: nativeId, producerTask: "NATIVE052：原生任务", output: "NATIVE052-OUTPUT", status: "done", actualCli: "claude", requestedCli: "claude", parentToolCallId: "native-task", turnId: "native-turn", messageSequence: 2, generation: 1 }),
  msg("native-turn", 3, "tool_result", "NATIVE052任务完成", { toolId: "native-task" }),
  msg("native-turn", 4, "assistant", "FINAL052-NATIVE：卡片仍在原Task之后。", { isFinal: true, finalSource: "model" }),
];
export const platformRows = [
  msg("platform", 0, "user", "平台回归：保留工具、错误、宿主来源"),
  msg("platform", 1, "tool_use", "read_file", { toolId: "platform-read", input: '{"path":"fixture.txt"}' }),
  msg("platform", 2, "tool_result", "PLATFORM052：只读合成内容", { toolId: "platform-read" }),
  msg("platform", 3, "assistant", "FINAL052-PLATFORM：平台正常答复。", { isFinal: true, finalSource: "model" }),
];
export const stoppedRows = [
  msg("stopped", 0, "user", "中途停止，不得提升过程正文"),
  msg("stopped", 1, "assistant", "PROCESS052-STOP：仍在检查，没有最终结论。", { isFinal: false }),
  msg("stopped", 2, "assistant", "HOST052-STOP：任务已停止，未确认模型最终答复。", { kind: "subagentSummary", source: "host", isFinal: true, finalSource: "host" }),
];
export const longRows = [
  ...finalRows.slice(0, -2),
  msg("dispatch", 6, "tool_use", "read_file", { toolId: "long-read", input: '{"path":"long-fixture.txt"}' }),
  msg("dispatch", 7, "tool_result", Array.from({ length: 150 }, (_, i) => `SCROLL052 第${i + 1}行：原始工具输出与正文宽度保持。`).join("\n"), { toolId: "long-read" }),
  msg("dispatch", 8, "assistant", "FINAL052-LONG：长工具输出完成。", { isFinal: true, finalSource: "model" }),
];
