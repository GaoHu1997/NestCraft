// FEAT-012 / BUG-052：运行态定向回归；只加载真实模块，不调用CLI、网络或数据库。
import test from "node:test";
import assert from "node:assert/strict";
import { buildSync } from "esbuild";
import { fileURLToPath } from "node:url";

const compiled = buildSync({
  entryPoints: [fileURLToPath(new URL("./sessionRuntime.ts", import.meta.url))],
  bundle: true, platform: "node", format: "esm", write: false, logLevel: "silent",
});
const { retainSubagentMessages, upsertSubagent, getRuntime, hydrateSubagent } = await import(
  `data:text/javascript;base64,${Buffer.from(compiled.outputFiles[0].contents).toString("base64")}`
);
const ids = rows => rows.map(row => row.id);

test("BUG052 hydrate：冷缓存只恢复同轮同代事件，运行快照降为待确认", () => {
  const row = hydrateSubagent("bug052-hydrate-cold", { id: "native", task: "任务", status: "running", turnId: "turn", generation: 2 }, [
    { at: 1, kind: "text", text: "本代", messageId: "body", sequence: 1, generation: 2, turnId: "turn" },
    { at: 2, kind: "text", text: "错轮", generation: 2, turnId: "other" },
    { at: 3, kind: "text", text: "旧代", generation: 1, turnId: "turn" },
  ]);
  assert.equal(row.status, "待确认");
  assert.deepEqual(row.events.map(event => event.text), ["本代"]);
  assert.equal(row.lastSequence, 1);
});

test("BUG052 hydrate：持久完成快照不能覆盖更新代live", () => {
  const sid = "bug052-hydrate-live";
  upsertSubagent(sid, { id: "native", task: "任务", status: "running", turnId: "new", generation: 3, sequence: 1, content: "新内容", kind: "text", messageId: "new" });
  const row = hydrateSubagent(sid, { id: "native", task: "旧任务", status: "completed", output: "旧产出", turnId: "old", generation: 2 }, []);
  assert.equal(row.status, "运行中");
  assert.equal(row.turnId, "new");
  assert.equal(row.events.find(event => event.kind === "text").text, "新内容");
});

test("BUG052 hydrate：同代live不被同轮旧快照回滚", () => {
  const sid = "bug052-hydrate-same-live";
  upsertSubagent(sid, { id: "native", task: "任务", status: "completed", output: "新结果", turnId: "turn", generation: 1, sequence: 3 });
  const row = hydrateSubagent(sid, { id: "native", task: "任务", status: "running", turnId: "turn", generation: 1 }, []);
  assert.equal(row.status, "成功");
  assert.equal(row.output, "新结果");
});

test("BUG052 hydrate：同代部分快照可升级为较新持久终态，旧快照不回滚", () => {
  const sid = "bug052-hydrate-partial";
  const identity = { id: "native", task: "任务", turnId: "turn", generation: 1 };
  hydrateSubagent(sid, { ...identity, status: "running" }, [{ at: 1, kind: "text", text: "准备", sequence: 1, messageId: "first" }]);
  const row = hydrateSubagent(sid, { ...identity, status: "completed", output: "结果" }, [{ at: 2, kind: "text", text: "结果", sequence: 2, messageId: "last" }]);
  assert.equal(row.status, "成功");
  assert.deepEqual(row.events.filter(event => event.kind === "text").map(event => event.text), ["准备", "结果"]);
  const stale = hydrateSubagent(sid, { ...identity, status: "running", output: "旧" }, [{ at: 1, kind: "text", text: "旧", sequence: 1, messageId: "first" }]);
  assert.equal(stale.status, "成功");
  assert.equal(stale.output, "结果");
  assert.equal(stale.lastSequence, 2);
});

test("BUG052 hydrate：同块原始delta快照重复恢复不重复拼接", () => {
  const sid = "bug052-hydrate-delta-repeat";
  const input = { id: "native", task: "任务", turnId: "turn", generation: 1, status: "running" };
  const events = [
    { at: 1, kind: "text", text: "A", sequence: 1, eventId: "e1", messageId: "body", textMode: "delta" },
    { at: 2, kind: "text", text: "B", sequence: 2, eventId: "e2", messageId: "body", textMode: "delta" },
  ];
  const first = hydrateSubagent(sid, input, events);
  assert.equal(first.events.find(event => event.kind === "text").text, "AB");
  const repeated = hydrateSubagent(sid, input, events);
  assert.equal(repeated.events.find(event => event.kind === "text").text, "AB");
  assert.deepEqual(repeated.eventIds, ["e1", "e2"]);
  assert.equal(repeated.lastSequence, 2);
});

test("BUG052 hydrate：同块归一化首序不覆盖原始最大序号，旧快照不能回滚", () => {
  const sid = "bug052-hydrate-delta-old";
  const input = { id: "native", task: "任务", turnId: "turn", generation: 1, status: "running" };
  const events = [
    { at: 1, kind: "text", text: "A", sequence: 1, eventId: "e1", messageId: "body", textMode: "delta" },
    { at: 2, kind: "text", text: "B", sequence: 2, eventId: "e2", messageId: "body", textMode: "delta" },
  ];
  hydrateSubagent(sid, { ...input, status: "completed", output: "AB" }, events);
  const stale = hydrateSubagent(sid, { ...input, status: "failed", output: "A" }, events.slice(0, 1));
  assert.equal(stale.status, "成功");
  assert.equal(stale.output, "AB");
  assert.equal(stale.lastSequence, 2);
});

test("BUG052 hydrate：恢复后真实live接管，同代持久快照不能继续覆盖", () => {
  const sid = "bug052-hydrate-live-takeover";
  const identity = { id: "native", task: "任务", turnId: "turn", generation: 1 };
  hydrateSubagent(sid, { ...identity, status: "running" }, [{ at: 1, kind: "text", text: "部分", sequence: 1, messageId: "body" }]);
  upsertSubagent(sid, { ...identity, status: "completed", sequence: 3, output: "live完成" });
  const row = hydrateSubagent(sid, { ...identity, status: "failed", output: "旧失败" }, [{ at: 2, kind: "text", text: "旧失败", sequence: 4, messageId: "other" }]);
  assert.equal(row.status, "成功");
  assert.equal(row.output, "live完成");
  assert.equal(row.hydrated, false);
});

test("BUG052-04：同代错轮事件拒绝，新代父调用与origin分别保存", () => {
  const sid = "bug052-turn-generation";
  upsertSubagent(sid, { id: "native", task: "任务", status: "completed", turnId: "spawn-turn", parentToolCallId: "spawn", generation: 1, sequence: 3, output: "旧" });
  const rejected = upsertSubagent(sid, { id: "native", task: "错轮", status: "completed", turnId: "wrong", generation: 1, sequence: 4, output: "错误" });
  assert.equal(rejected.turnId, "spawn-turn");
  assert.equal(rejected.output, "旧");
  const row = upsertSubagent(sid, { id: "native", task: "续接", status: "running", turnId: "resume-turn", parentToolCallId: "send", generation: 2, sequence: 1, messageSequence: 5 });
  assert.equal(row.turnId, "resume-turn");
  assert.equal(row.parentToolCallId, "send");
  assert.equal(row.originTurnId, "spawn-turn");
  assert.equal(row.originToolCallId, "spawn");
  assert.equal(row.messageSequence, 5);
});
const child = overrides => ({ id: "child", role: "subagent", producerId: "native-child", agentGeneration: 1, turnId: "turn-1", parentToolCallId: "task", createdAt: 200, ...overrides });

test("BUG052-02：持久同ID卡优先，不重复插入内存卡", () => {
  const snapshot = [{ id: "user", role: "user" }, child({ createdAt: 100 }), { id: "final", role: "assistant" }];
  assert.deepEqual(ids(retainSubagentMessages(snapshot, [child({})])), ids(snapshot));
});

test("BUG052-02：相同时间落库后仍按同轮父调用锚定，不尾插至最终正文之后", () => {
  const snapshot = [
    { id: "user", role: "user", turnId: "turn-1", createdAt: 100 },
    { id: "call", role: "tool_use", toolId: "task", toolName: "Task", turnId: "turn-1", createdAt: 100 },
    { id: "result", role: "tool_result", toolId: "task", turnId: "turn-1", createdAt: 100 },
    { id: "final", role: "assistant", turnId: "turn-1", createdAt: 100 },
  ];
  assert.deepEqual(ids(retainSubagentMessages(snapshot, [snapshot[0], snapshot[1], child({})])), ["user", "call", "child", "result", "final"]);
});

test("BUG052-02：历史复用toolId只能锚定自己的父轮，child sequence不是父全局顺序", () => {
  const snapshot = [
    { id: "call-old", role: "tool_use", toolId: "task", turnId: "turn-1", createdAt: 100 },
    { id: "final-old", role: "assistant", turnId: "turn-1", createdAt: 100 },
    { id: "user-new", role: "user", turnId: "turn-2", createdAt: 110 },
    { id: "call-new", role: "tool_use", toolId: "task", turnId: "turn-2", createdAt: 110 },
    { id: "final-new", role: "assistant", turnId: "turn-2", createdAt: 110 },
  ];
  const message = child({ turnId: "turn-2", sequence: 1 });
  assert.deepEqual(ids(retainSubagentMessages(snapshot, [message])), ["call-old", "final-old", "user-new", "call-new", "child", "final-new"]);
});

test("BUG052-02：无turnId旧持久历史卡不被本轮复用父调用吸走", () => {
  const snapshot = [
    { id: "old-user", role: "user" },
    { id: "old-child", role: "subagent", parentToolCallId: "task" },
    { id: "old-final", role: "assistant" },
    { id: "new-user", role: "user" },
    { id: "new-call", role: "tool_use", toolId: "task" },
    { id: "new-final", role: "assistant" },
  ];
  assert.deepEqual(ids(retainSubagentMessages(snapshot, [])), ids(snapshot));
});

test("BUG052-02：父messageSequence决定父位置，子sequence只作代内顺序", () => {
  const snapshot = [
    { id: "user", role: "user", turnId: "turn-1", messageSequence: 1, createdAt: 100 },
    { id: "before", role: "assistant", turnId: "turn-1", messageSequence: 2, createdAt: 100 },
    { id: "final", role: "assistant", turnId: "turn-1", messageSequence: 5, createdAt: 100 },
  ];
  assert.deepEqual(ids(retainSubagentMessages(snapshot, [child({ messageSequence: 3, sequence: 999 })])), ["user", "before", "child", "final"]);
});

test("BUG052-02：平台快照缺逐行turnId时，缓存子代理卡按其轮用户消息归位，不尾插到后续轮次级结论之后", () => {
  const snapshot = [
    { id: "u1", role: "user", turnId: "u1", createdAt: 100 },
    { id: "call", role: "tool_use", toolId: "call-sub", toolName: "subagent", createdAt: 100 },
    { id: "result", role: "tool_result", toolId: "call-sub", createdAt: 100 },
    { id: "answer1", role: "assistant", createdAt: 100 },
    { id: "u2", role: "user", turnId: "u2", createdAt: 200 },
    { id: "answer2", role: "assistant", createdAt: 200 },
  ];
  const cached = [...snapshot, child({ id: "live-subagent", turnId: "u1", producerId: "agent-1", parentToolCallId: "call-sub", createdAt: 150 })];
  assert.deepEqual(ids(retainSubagentMessages(snapshot, cached)), ["u1", "call", "live-subagent", "result", "answer1", "u2", "answer2"]);
});

test("BUG052-02：平台快照缺逐行turnId且无父调用锚点时，缓存子代理卡仍留在所属轮次内而非列表末尾", () => {
  const snapshot = [
    { id: "u1", role: "user", turnId: "u1", createdAt: 100 },
    { id: "tool", role: "tool_use", toolId: "call-other", toolName: "fs_read", createdAt: 100 },
    { id: "answer1", role: "assistant", createdAt: 100 },
    { id: "u2", role: "user", turnId: "u2", createdAt: 200 },
    { id: "answer2", role: "assistant", createdAt: 200 },
  ];
  const cached = [...snapshot, child({ id: "live-subagent", turnId: "u1", producerId: "agent-1", parentToolCallId: "missing-call", createdAt: 150 })];
  assert.deepEqual(ids(retainSubagentMessages(snapshot, cached)), ["u1", "tool", "answer1", "live-subagent", "u2", "answer2"]);
});

test("BUG052-02：旧缓存缺新字段时使用相邻稳定消息身份保序", () => {
  const snapshot = [
    { id: "user", role: "user", createdAt: 100 },
    { id: "progress", role: "assistant", createdAt: 100 },
    { id: "final", role: "assistant", createdAt: 100 },
  ];
  const cached = [snapshot[0], snapshot[1], { id: "legacy-child", role: "subagent", createdAt: 200 }, snapshot[2]];
  assert.deepEqual(ids(retainSubagentMessages(snapshot, cached)), ["user", "progress", "legacy-child", "final"]);
});

test("BUG052-04：显式新代恢复运行，清除旧产出和旧统计，保留旧代历史", () => {
  const sid = "bug052-generation-reset";
  upsertSubagent(sid, { id: "codex-native:thread", task: "任务", status: "completed", generation: 1, sequence: 4, output: "旧产出", durationMs: 1000, tokens: 8 });
  const row = upsertSubagent(sid, { id: "codex-native:thread", task: "续接", status: "running", generation: 2, sequence: 1 });
  assert.equal(row.status, "运行中");
  assert.equal(row.output, null);
  assert.equal(row.duration, null);
  assert.equal(row.tokens, null);
  assert.equal(row.endedAt, undefined);
  assert.equal(row.generation, 2);
  assert.ok(row.events.some(event => event.generation === 1 && event.text === "旧产出"));
});

test("BUG052-04：同代迟到running不能唤醒已完成任务", () => {
  const sid = "bug052-same-generation-late";
  upsertSubagent(sid, { id: "codex-native:thread", task: "任务", status: "completed", generation: 1, sequence: 4, output: "完成" });
  const row = upsertSubagent(sid, { id: "codex-native:thread", task: "任务", status: "running", generation: 1, sequence: 5 });
  assert.equal(row.status, "成功");
  assert.equal(row.output, "完成");
});

test("BUG052-04：新代收到后旧代终态不能覆盖当前运行与产出", () => {
  const sid = "bug052-old-generation-isolation";
  upsertSubagent(sid, { id: "codex-native:thread", task: "任务", status: "completed", generation: 1, sequence: 4, output: "旧产出" });
  upsertSubagent(sid, { id: "codex-native:thread", task: "续接", status: "running", generation: 2, sequence: 1 });
  upsertSubagent(sid, { id: "codex-native:thread", task: "旧任务", status: "completed", generation: 1, sequence: 9, output: "迟到旧产出" });
  const row = getRuntime(sid).subagents[0];
  assert.equal(row.generation, 2);
  assert.equal(row.status, "运行中");
  assert.equal(row.output, null);
  assert.equal(row.lastSequence, 1);
});

test("BUG052-04：丢失新代running帧时新代终态使用本代结束时间", () => {
  const sid = "bug052-generation-terminal-time";
  const originalNow = Date.now;
  try {
    Date.now = () => 1000;
    upsertSubagent(sid, { id: "codex-native:thread", task: "任务", status: "completed", generation: 1, sequence: 4, output: "旧产出" });
    Date.now = () => 2000;
    const row = upsertSubagent(sid, { id: "codex-native:thread", task: "续接", status: "completed", generation: 2, sequence: 2, output: "新产出" });
    assert.equal(row.endedAt, 2000);
    assert.equal(row.output, "新产出");
  } finally {
    Date.now = originalNow;
  }
});
