// FEAT-010 / BUG-052：真实MessageList投影与SSR回归；无CLI、浏览器、网络或数据库。
import test from "node:test";
import assert from "node:assert/strict";
import { buildSync } from "esbuild";
import { createRequire } from "node:module";
import { fileURLToPath } from "node:url";
import React from "react";
import { renderToStaticMarkup } from "react-dom/server";

const require = createRequire(import.meta.url);
const built = buildSync({
  entryPoints: [fileURLToPath(new URL("./MessageList.tsx", import.meta.url))],
  bundle: true, platform: "node", format: "cjs", packages: "external", write: false,
  alias: { "@": fileURLToPath(new URL("../../", import.meta.url)) },
  loader: { ".css": "empty" }, jsx: "automatic", logLevel: "silent",
});
const loaded = { exports: {} };
new Function("require", "module", "exports", built.outputFiles[0].text)(require, loaded, loaded.exports);
const { mkMsg, fromChatMessage, mergeSubagentCalls, hasSubagentRuntime, projectSubagentApprovals, MessageList } = loaded.exports;
const msg = (id, role, rest = {}) => mkMsg({ id, role, turnId: "t1", ...rest });
const user = (id = "u1", turnId = "t1") => msg(id, "user", { turnId, content: id });
const call = (id = "call", turnId = "t1", rest = {}) => msg(id, "tool_use", { turnId, toolId: "tool", toolName: "subagent", inputJson: '{"task":"检查","cli":"grok"}', ...rest });
const result = (id = "result", turnId = "t1", agentId = "agent", rest = {}) => msg(id, "tool_result", { turnId, toolId: "tool", content: JSON.stringify({ source: "nestcraft_dispatch", agentId, generation: 1, status: "done", processStarted: true, actualCli: "grok", output: agentId }), ...rest });
const child = (id = "live", rest = {}) => msg(id, "subagent", { producerId: "agent", producerTask: "检查", parentToolCallId: "tool", agentGeneration: 1, sourceLabel: "运行中", ...rest });
const html = (msgs, options = {}) => renderToStaticMarkup(React.createElement(MessageList, { msgs, ...options }));
const copyCount = markup => (markup.match(/title="复制这条回复的正文"/g) ?? []).length;

test("BUG052-01：final后补回执，显式final仍在过程折叠外且唯一", () => {
  const markup = html([user(), msg("progress", "assistant", { content: "中间说明", isFinal: false }), child(), msg("final", "assistant", { content: "正式交付", isFinal: true, finalSource: "model" }), call(), result()]);
  assert.equal(copyCount(markup), 1);
  const copyAt = markup.lastIndexOf('title="复制这条回复的正文"');
  const processAt = markup.indexOf('class="chat-turn-process"');
  const details = /<details\b|<\/details>/g;
  details.lastIndex = processAt;
  let depth = 1, end = processAt, match;
  while ((match = details.exec(markup))) {
    depth += match[0] === "</details>" ? -1 : 1;
    if (depth === 0) { end = details.lastIndex; break; }
  }
  assert.ok(copyAt > end && end > processAt, "最终复制动作必须在整个过程details之外");
});

test("FINAL052：未标final的中间正文不得向前提升，显式false尾条也不得提升", () => {
  assert.equal(copyCount(html([user(), msg("middle", "assistant", { content: "进展" }), call()])), 0);
  assert.equal(copyCount(html([user(), msg("middle", "assistant", { content: "进展", isFinal: false })])), 0);
});

test("FINAL052：旧历史严格assistant尾条兼容，工作或system尾不提升", () => {
  assert.equal(copyCount(html([user(), msg("legacy", "assistant", { content: "旧正文" })])), 1);
  assert.equal(copyCount(html([user(), msg("legacy", "assistant", { content: "旧正文" }), msg("system", "system", { content: "后置系统" })])), 0);
});

test("FINAL052：持久final及父顺序和追溯字段原样投影，generation沿旧meta名", () => {
  const projected = fromChatMessage({ id: "final", sessionId: "s", role: "assistant", content: "交付", refsJson: null, createdAt: 1, metaJson: JSON.stringify({ turnId: "t1", messageSequence: 7, isFinal: true, finalSource: "model", generation: 2, originTurnId: "old", originToolCallId: "spawn" }) });
  assert.equal(projected.messageSequence, 7);
  assert.equal(projected.isFinal, true);
  assert.equal(projected.finalSource, "model");
  assert.equal(projected.agentGeneration, 2);
  assert.equal(projected.originTurnId, "old");
  assert.equal(projected.originToolCallId, "spawn");
});

test("BUG052-02：Claude持久nativeSubagent投影身份、状态、输出与CLI", () => {
  const projected = fromChatMessage({ id: "subagent-claude-native:task-1", sessionId: "s", role: "system", content: "原生任务", refsJson: null, createdAt: 1, metaJson: JSON.stringify({ kind: "nativeSubagent", producerId: "claude-native:task", producerTask: "检查", turnId: "t1", parentToolCallId: "task", generation: 1, status: "completed", output: "原生结果", actualCli: "claude", requestedCli: "claude", messageSequence: 3 }) });
  assert.equal(projected.role, "subagent");
  assert.equal(projected.id, "subagent-claude-native:task-1");
  assert.equal(projected.content, "原生结果");
  assert.equal(projected.sourceLabel, "已完成");
  assert.equal(projected.actualCli, "claude");
  assert.equal(projected.requestedCli, "claude");
  assert.equal(projected.parentToolCallId, "task");
});

test("BUG052-R01：两轮同toolId只配本轮结果", () => {
  const rows = mergeSubagentCalls([user(), call("c1"), result("r1", "t1", "first"), user("u2", "t2"), call("c2", "t2"), result("r2", "t2", "second")]);
  assert.equal(rows.find(row => row.id === "c1").content, "first");
  assert.equal(rows.find(row => row.id === "c2").content, "second");
  assert.equal(rows.filter(row => row.role === "tool_result").length, 0);
});

test("BUG052-R01：缺turn历史按user边界隔离", () => {
  const rows = mergeSubagentCalls([user("u1", null), call("c1", null), result("r1", null, "first"), user("u2", null), call("c2", null), result("r2", null, "second")]);
  assert.equal(rows.find(row => row.id === "c2").content, "second");
});

test("BUG052-01：回执原位确认实时卡，不移到晚来call处", () => {
  const rows = mergeSubagentCalls([user(), child(), msg("final", "assistant", { content: "交付", isFinal: true }), call(), result()]);
  assert.deepEqual(rows.map(row => row.id), ["u1", "live", "final"]);
  assert.equal(rows[1].agentRawResult, result().content);
});

test("BUG052-R01：重复乱序回执幂等，保留不同调用", () => {
  const c = call(); const r = result();
  const rows = mergeSubagentCalls([user(), r, child(), c, { ...r }, { ...c }, call("other", "t1", { toolId: "other" }), result("other-result", "t1", "other-agent", { toolId: "other" })]);
  assert.deepEqual(rows.map(row => row.id), ["u1", "live", "other"]);
  assert.equal(rows.filter(row => row.role === "subagent").length, 2);
});

test("BUG052-02：Claude Task调用与持久原生卡合为调用位置的一张卡", () => {
  const rows = mergeSubagentCalls([user(), call("task-call", "t1", { toolName: "Task", toolId: "task" }), child("native", { producerId: "claude-native:task", parentToolCallId: "task", kind: "nativeSubagent", content: "原生结果" }), result("task-result", "t1", "unused", { toolId: "task", content: "原生结果" })]);
  assert.deepEqual(rows.map(row => row.id), ["u1", "native"]);
  assert.equal(rows[1].role, "subagent");
  assert.equal(rows[1].content, "原生结果");
});

test("BUG052-R01：同身份同代跨轮runtime不覆盖旧轮，当前轮可更新", () => {
  const runtime = { id: "agent", title: "当前任务", parentToolCallId: "tool", generation: 1, turnId: "t2", messageSequence: 8, originTurnId: "origin-turn", originToolCallId: "origin-spawn", status: "运行中", output: "本轮输出", cli: "grok", model: null, duration: null, tokens: null };
  const rows = mergeSubagentCalls([user(), child("old", { content: "旧轮输出" }), user("u2", "t2"), child("new", { turnId: "t2" })], [runtime]);
  assert.equal(rows.find(row => row.id === "old").content, "旧轮输出");
  const latest = rows.find(row => row.id === "new");
  assert.equal(latest.content, "本轮输出");
  assert.equal(latest.turnId, "t2");
  assert.equal(latest.messageSequence, 8);
  assert.equal(latest.originTurnId, "origin-turn");
  assert.equal(latest.originToolCallId, "origin-spawn");
});

test("FINAL052：显式中间正文不升级，模型final与旧host回报和错误各保留", () => {
  const markup = html([user(), msg("final", "assistant", { content: "交付", isFinal: true, finalSource: "model" }), msg("middle", "assistant", { content: "迟来进展", isFinal: false }), msg("host", "assistant", { kind: "subagentSummary", content: "平台回报" }), msg("error", "error", { content: "真实失败" })]);
  assert.equal(copyCount(markup), 1);
  // Md通过effect异步生成HTML，SSR只核对三份独立正文槽位及真实错误，不能断言Markdown已显示。
  assert.equal((markup.match(/class="chat-md"/g) ?? []).length, 3);
  assert.match(markup, /真实失败/);
});

test("FINAL052：整轮有false语义时未知尾正文不兼容提升，working不外显final", () => {
  const msgs = [user(), msg("progress", "assistant", { content: "进展", isFinal: false }), msg("tail", "assistant", { content: "未确认正文" })];
  assert.equal(copyCount(html(msgs)), 0);
  assert.equal(copyCount(renderToStaticMarkup(React.createElement(MessageList, { msgs: [user(), msg("f", "assistant", { content: "交付", isFinal: true })], working: true }))), 0);
});

test("CR166：当前工作轮最后一条 assistant thinking 以思考中和流式摘要呈现且不改原消息", () => {
  const thought = msg("live-thought", "assistant", { thinking: "正在核对当前工作树与会话搜索授权。", content: "", streaming: false, isFinal: false });
  const markup = html([user(), thought], { working: true });
  assert.match(markup, /<span>思考中<\/span><span class="chat-think-live"[^>]*>正在核对当前工作树与会话搜索授权。<\/span>/);
  assert.equal(thought.streaming, false);
  assert.equal(thought.thinking, "正在核对当前工作树与会话搜索授权。");
});

test("BUG052-R01：同toolId逆序结果按代次隔离，显式异轮结果不能配对", () => {
  const rows = mergeSubagentCalls([user(), call("g1", "t1", { agentGeneration: 1 }), call("g2", "t1", { agentGeneration: 2 }),
    result("g2-r", "t1", "second", { content: '{"source":"nestcraft_dispatch","generation":2,"agentId":"second","output":"第二代","status":"done"}' }),
    result("g1-r", "t1", "first", { content: '{"source":"nestcraft_dispatch","generation":1,"agentId":"first","output":"第一代","status":"done"}' }),
    call("foreign-call", "t1", { toolId: "foreign" }), result("foreign-result", "t2", "wrong", { toolId: "foreign" }),
  ]);
  assert.equal(rows.find(row => row.id === "g1").content, "第一代");
  assert.equal(rows.find(row => row.id === "g2").content, "第二代");
  assert.equal(rows.find(row => row.id === "foreign-call").agentRawResult, null);
  assert.ok(rows.some(row => row.id === "foreign-result"));
});

test("COMPAT052：普通平台工具、旧hostSummary、失败与审批不被合并改写", () => {
  const records = [user(), call("ordinary", "t1", { toolName: "Read" }), result("ordinary-result"), msg("host", "assistant", { kind: "subagentSummary", content: "平台记录", isFinal: true, finalSource: "host" }), msg("failure", "error", { kind: "turnFailure", content: "失败事实" }), msg("approval", "system", { kind: "grokApproval", approvalId: "approval", approvalStatus: "allowed", content: "审批事实" })];
  assert.deepEqual(mergeSubagentCalls(records), records);
  const markup = html(records);
  assert.equal(copyCount(markup), 0);
  assert.match(markup, /data-approval-receipt="approval"/);
  assert.match(markup, /失败事实/);
  const pending = msg("pending", "system", { kind: "grokApproval", approvalId: "r", approvalStatus: "pending", approvalRequest: { requestId: "r", sessionId: "s", turnId: "t1", toolId: "tool", toolName: "Read", inputJson: "{}", risk: "", toolTitle: "读取", agentId: "agent", generation: 1 } });
  const projected = projectSubagentApprovals([user(), child(), pending], { sessionId: "s", working: true });
  assert.equal(projected.find(row => row.id === "live").sourceLabel, "等待审批");
});

test("BUG052-R01：旧无turn运行态的只读入口仅关联最新轮唯一卡", () => {
  const runtime = { id: "agent", title: "当前任务", parentToolCallId: "tool", generation: 1, status: "运行中", cli: "grok", model: null, duration: null, tokens: null };
  const old = child("old"), latest = child("latest", { turnId: "t2" });
  const records = [user(), old, user("u2", "t2"), latest];
  assert.equal(hasSubagentRuntime(old, [runtime], records), false);
  assert.equal(hasSubagentRuntime(latest, [runtime], records), true);
  assert.equal(hasSubagentRuntime(latest, [runtime], [...records, child("ambiguous", { turnId: "t2" })]), false);
});

test("BUG052-04：Codex新代只锚本代send_input，origin字段不参与旧spawn合并", () => {
  const rows = mergeSubagentCalls([
    user(), call("spawn", "t1", { toolId: "spawn", toolName: "codex_spawn_agent" }),
    result("spawn-result", "t1", "thread", { toolId: "spawn", content: '{"agentId":"thread","generation":1,"status":"completed"}' }),
    child("old", { producerId: "codex-native:thread", parentToolCallId: "spawn", content: "旧结果", sourceLabel: "成功" }),
    call("send", "t1", { toolId: "send", toolName: "codex_send_input", agentGeneration: 2 }),
    child("new", { producerId: "codex-native:thread", parentToolCallId: "send", agentGeneration: 2, content: "", sourceLabel: "运行中", originToolCallId: "spawn" }),
  ]);
  const cards = rows.filter(row => row.role === "subagent");
  assert.equal(cards.length, 2);
  assert.equal(cards[0].content, "旧结果");
  assert.equal(cards[1].parentToolCallId, "send");
  assert.equal(cards[1].agentGeneration, 2);
  assert.equal(cards[1].content, "");
  assert.equal(cards[1].sourceLabel, "运行中");
});
