// 仅调用正式纯投影与内存runtime；每条断言有独立故障结果。
import { fromChatMessage, mergeSubagentCalls, hasSubagentRuntime } from "../src/modules/chat/MessageList";
import { subagentMessages } from "../src/modules/chat/SubagentPanel";
import { dropRuntime, getRuntime, retainSubagentMessages, upsertSubagent } from "../src/modules/chat/sessionRuntime";
import { finalRows, reusedRows, nativeRows, nativeId, sid } from "./bug052-fixtures";
export function seedGrok(parent = sid) {
  const id = "grok-detail";
  const event = (sequence: number, extra: Record<string, unknown>) => upsertSubagent(parent, { id, cli: "grok", actualCli: "grok", processStarted: true, task: "GROK052：工具前后消息边界", taskName: "GROK052详情", status: "running", generation: 1, turnId: "grok-turn", parentToolCallId: "grok-parent", sequence, eventId: `grok:${sequence}`, ...extra });
  event(1, { kind: "text", content: "GROK052-BEFORE", messageId: "text-before", textMode: "delta" });
  event(2, { kind: "tool_use", toolName: "read_file", toolCallId: "grok-read", messageId: "tool-read", toolInput: { path: "fixture.txt" } });
  event(3, { kind: "tool_result", toolName: "read_file", toolCallId: "grok-read", messageId: "result-read", content: "GROK052-RESULT" });
  event(4, { kind: "thinking", messageId: "thinking-after", content: "GROK052-THINK", textMode: "delta" });
  event(5, { kind: "text", messageId: "text-after", content: "GROK052-AFTER", textMode: "delta" });
  event(6, { kind: "text", messageId: "text-after", content: "GROK052-AFTER", textMode: "snapshot" });
  return event(7, { status: "done", output: "GROK052-AFTER" });
}
export function seedCodex(parent = sid, generation = 1, late = false) {
  const id = "codex-native:opaque-fixture";
  const first = { id, cli: "codex", actualCli: "codex", processStarted: true, task: "CODEX052两代", taskName: "CODEX052续接", turnId: "codex-one", parentToolCallId: "spawn-first", generation: 1 };
  if (!getRuntime(parent).subagents.some(row => row.id === id)) {
    upsertSubagent(parent, { ...first, status: "running", sequence: 1, kind: "text", messageId: "one", content: "CODEX052-OLD", textMode: "delta" });
    upsertSubagent(parent, { ...first, status: "done", sequence: 2, output: "CODEX052-OLD" });
  }
  if (generation === 2) upsertSubagent(parent, { ...first, generation: 2, turnId: "codex-two", parentToolCallId: "send-input-second", originTurnId: "codex-one", originToolCallId: "spawn-first", status: "running", sequence: 1, eventId: "codex:2:1" });
  if (late) upsertSubagent(parent, { ...first, status: "done", sequence: 99, output: "CODEX052-LATE-MUST-NOT-WIN", kind: "text", messageId: "late-old", content: "CODEX052-LATE-MUST-NOT-WIN" });
  return getRuntime(parent).subagents.find(row => row.id === id)!;
}
export function checks() {
  const checks: { name: string; passed: boolean; actual?: unknown; error?: string }[] = [];
  const check = (name: string, run: () => unknown, expected: unknown = true) => { try { const actual = run(); checks.push({ name, passed: JSON.stringify(actual) === JSON.stringify(expected), actual }); } catch (e) { checks.push({ name, passed: false, error: String(e) }); } };
  const two = reusedRows.map(fromChatMessage), merged = mergeSubagentCalls(two);
  check("R01 第一轮只用第一轮工具结果", () => merged.find(m => m.id === "msg-round-one-1")?.content, "RESULT052-ONE");
  check("R01 第二轮同toolId不串第一轮结果", () => merged.find(m => m.id === "msg-round-two-1")?.content, "RESULT052-TWO");
  check("R01 两轮工具结果都被本轮卡片消费", () => merged.filter(m => m.role === "tool_result").length, 0);
  check("FINAL 显式最终身份经过持久投影", () => { const m = finalRows.map(fromChatMessage).find(m => m.isFinal); return [m?.id, m?.finalSource]; }, ["msg-dispatch-6", "model"]);
  const native = nativeRows.map(fromChatMessage), child = native.find(m => m.role === "subagent")!;
  check("NATIVE 后端system投影同live稳定ID", () => [child.id, child.producerId, child.turnId, child.messageSequence], [`subagent-${nativeId}-1`, nativeId, "native-turn", 2]);
  const missing = native.filter(m => m.role !== "subagent");
  check("SNAPSHOT 无卡快照保留原父锚点顺序", () => retainSubagentMessages(missing, native).map(m => m.id), native.map(m => m.id));
  check("SNAPSHOT 多次合并不重复不移尾", () => { const once = retainSubagentMessages(native, native); return retainSubagentMessages(once, native).map(m => m.id); }, native.map(m => m.id));
  const testSid = "bug052-pure-checks"; dropRuntime(testSid);
  const grok = seedGrok(testSid), projected = subagentMessages(grok);
  check("GROK text→tool→result→thinking→text保持边界", () => projected.filter(m => m.role !== "user").map(m => m.role === "assistant" ? m.thinking ? "thinking" : m.content : m.role), ["GROK052-BEFORE", "tool_use", "tool_result", "thinking", "GROK052-AFTER"]);
  check("GROK snapshot只确认同块无重复尾文", () => projected.filter(m => m.content === "GROK052-AFTER").length, 1);
  const g1 = structuredClone(seedCodex(testSid));
  const g2 = seedCodex(testSid, 2);
  check("CODEX 新代清除旧output并换本代父锚点", () => [g2.generation, g2.output, g2.turnId, g2.parentToolCallId], [2, null, "codex-two", "send-input-second"]);
  const beforeLate = JSON.stringify(g2), afterLate = seedCodex(testSid, 2, true);
  check("CODEX 旧代迟到不能污染新代", () => JSON.stringify(afterLate) === beforeLate);
  check("CODEX 原代事实保留在事件历史", () => g1.events?.some(e => e.text === "CODEX052-OLD") === true);
  check("RUNTIME 同agent同代不同turn不得关联历史", () => hasSubagentRuntime({ ...child, producerId: g2.id, agentGeneration: 2, parentToolCallId: g2.parentToolCallId, turnId: "wrong-turn" }, [g2]), false);
  dropRuntime(testSid);
  return checks;
}
