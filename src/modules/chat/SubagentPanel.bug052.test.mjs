// FEAT-012 / BUG052：真实Panel投影函数，不运行浏览器或模型。
import test from "node:test";
import assert from "node:assert/strict";
import { buildSync } from "esbuild";
import { fileURLToPath } from "node:url";

const compiled = buildSync({
  entryPoints: [fileURLToPath(new URL("./SubagentPanel.tsx", import.meta.url))],
  bundle: true, platform: "node", format: "esm", write: false, logLevel: "silent",
  alias: { "@": fileURLToPath(new URL("../../", import.meta.url)) },
  loader: { ".css": "empty" },
});
const { subagentMessages } = await import(`data:text/javascript;base64,${Buffer.from(compiled.outputFiles[0].contents).toString("base64")}`);
const runtimeCompiled = buildSync({
  entryPoints: [fileURLToPath(new URL("./sessionRuntime.ts", import.meta.url))],
  bundle: true, platform: "node", format: "esm", write: false, logLevel: "silent",
});
const { upsertSubagent, settleSubagents, getRuntime } = await import(`data:text/javascript;base64,${Buffer.from(runtimeCompiled.outputFiles[0].contents).toString("base64")}`);
const row = events => ({ id: "child", title: "任务", cli: "grok", model: null, duration: null, tokens: null, status: "成功", turnId: "parent", generation: 1, events });
const event = (sequence, kind, text, extra = {}) => ({ at: 100, sequence, generation: 1, kind, text, turnId: "parent", ...extra });

test("BUG052-03：工具前后正文保持原位且只末块成为final", () => {
  const messages = subagentMessages(row([
    event(1, "text", "准备", { messageId: "text-1" }),
    event(2, "tool", "调用", { toolCallId: "tool", toolName: "shell" }),
    event(3, "result", "结果", { toolCallId: "tool" }),
    event(4, "text", "最终", { messageId: "text-2" }),
  ]));
  assert.deepEqual(messages.map(message => message.role), ["assistant", "tool_use", "tool_result", "assistant"]);
  assert.deepEqual(messages.filter(message => message.isFinal).map(message => message.content), ["最终"]);
});

test("BUG052-03：成功但末尾仅工具时不能提升中间正文", () => {
  const messages = subagentMessages(row([event(1, "text", "准备", { messageId: "text-1" }), event(2, "tool", "调用", { toolCallId: "tool" }), event(3, "result", "结果", { toolCallId: "tool" })]));
  assert.equal(messages.some(message => message.isFinal), false);
});

test("BUG052-04：仅当前运行代streaming，旧代final保持独立", () => {
  const input = row([
    event(1, "text", "旧结果", { messageId: "old" }),
    event(2, "status", "", { status: "成功" }),
    event(1, "text", "新内容", { generation: 2, messageId: "new", turnId: "resume" }),
  ]);
  input.status = "运行中";
  input.generation = 2;
  input.turnId = "resume";
  const messages = subagentMessages(input);
  assert.equal(messages[0].content, "旧结果");
  assert.equal(messages[0].isFinal, true);
  assert.equal(messages[0].streaming, false);
  assert.equal(messages[1].content, "新内容");
  assert.equal(messages[1].streaming, true);
  assert.equal(messages[1].turnId, "resume");
  assert.equal(messages[1].isFinal, false);
});

for (const stopped of [false, true]) {
  test(`BUG052 settle ${stopped ? "stop" : "done"}只结算本代，首代成功正文仍final`, () => {
    const sid = `bug052-settle-${stopped}`;
    upsertSubagent(sid, { id: "native", task: "任务", status: "completed", generation: 1, turnId: "first", parentToolCallId: "spawn", sequence: 1, kind: "text", content: "A", messageId: "a" });
    upsertSubagent(sid, { id: "native", task: "续接", status: "running", generation: 2, turnId: "second", parentToolCallId: "send", messageSequence: 7, sequence: 1, kind: "text", content: "新进展", messageId: "b" });
    assert.equal(settleSubagents(sid, stopped), 1);
    const current = getRuntime(sid).subagents[0];
    const messages = subagentMessages(current);
    assert.equal(messages.find(message => message.content === "A").isFinal, true);
    assert.equal(messages.find(message => message.content === "新进展").isFinal, false);
    assert.equal(current.status, stopped ? "已停止" : "待确认");
    const last = current.events[current.events.length - 1];
    assert.equal(last.generation, 2);
    assert.equal(last.turnId, "second");
    assert.equal(last.parentToolCallId, "send");
    assert.equal(last.messageSequence, 7);
    assert.equal(last.originTurnId, "first");
  });
}

for (const status of ["失败", "已停止", "待确认", "运行中"]) {
  test(`BUG052：${status}尾正文明确非final，不能触发旧tail回退`, () => {
    const input = row([event(1, "text", "仅中间进展", { messageId: "progress" })]);
    input.status = status;
    const messages = subagentMessages(input);
    assert.equal(messages[0].isFinal, false);
    assert.equal(messages[0].streaming, status === "运行中");
  });
}

test("BUG052-03：相同原生ID的思考与正文不混成同一消息", () => {
  const messages = subagentMessages(row([event(1, "thinking", "思考", { messageId: "same" }), event(2, "text", "正文", { messageId: "same" })]));
  assert.equal(messages.length, 2);
  assert.equal(messages[0].thinking, "思考");
  assert.equal(messages[1].content, "正文");
});

test("CR166：思考时长只由同代有序相邻事件的可信时间戳计算", () => {
  const timed = subagentMessages(row([
    event(1, "thinking", "思考", { at: 1000, messageId: "timed-think" }),
    event(2, "tool", "调用", { at: 4200, toolCallId: "timed-tool" }),
  ]));
  assert.equal(timed.find(message => message.id.includes("timed-think"))?.thinkingMs, 3200);

  const unknownCases = [
    [event(1, "thinking", "无后续", { at: 1000, messageId: "no-next" })],
    [event(1, "thinking", "缺时间", { at: 1000, messageId: "missing-next-time" }), event(2, "tool", "调用", { at: undefined, toolCallId: "missing-time" })],
    [event(1, "thinking", "非法时间", { at: 1000, messageId: "invalid-next-time" }), event(2, "tool", "调用", { at: Number.NaN, toolCallId: "invalid-time" })],
    [event(1, "thinking", "倒退时间", { at: 1000, messageId: "backwards-next-time" }), event(2, "tool", "调用", { at: 999, toolCallId: "backwards-time" })],
    [event(1, "thinking", "跨代不可配", { at: 1000, messageId: "foreign-generation" }), event(2, "tool", "另一代", { at: 4200, generation: 2, toolCallId: "foreign-tool" })],
  ];
  for (const events of unknownCases) {
    const messages = subagentMessages(row(events));
    assert.equal(messages.find(message => message.role === "assistant" && message.thinking)?.thinkingMs ?? null, null);
  }
});

test("CR166：运行态保留有效源时间戳，缺失或非法时间不补为当前时间", () => {
  const base = { id: "timed-child", task: "时间边界", status: "running", generation: 1, turnId: "timed-turn" };
  const known = upsertSubagent("cr166-known-event-time", { ...base, kind: "thinking", content: "先核对", messageId: "think", sequence: 1, at: 1000 });
  upsertSubagent("cr166-known-event-time", { ...base, kind: "tool_use", toolName: "fs_read", toolCallId: "read", sequence: 2, at: 4200 });
  assert.equal(subagentMessages(known).find(message => message.thinking)?.thinkingMs, 3200);
  for (const at of [undefined, null, Number.NaN, Number.POSITIVE_INFINITY, -1]) {
    const sid = `cr166-unknown-event-time-${String(at)}`;
    const unknown = upsertSubagent(sid, { ...base, kind: "thinking", content: "先核对", messageId: "think", sequence: 1, at: 1000 });
    upsertSubagent(sid, { ...base, kind: "tool_use", toolName: "fs_read", toolCallId: "read", sequence: 2, at });
    assert.equal(unknown.events.find(event => event.kind === "tool").at, null);
    assert.equal(subagentMessages(unknown).find(message => message.thinking)?.thinkingMs, null);
  }
});
