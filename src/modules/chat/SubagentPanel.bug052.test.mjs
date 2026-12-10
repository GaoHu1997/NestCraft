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
