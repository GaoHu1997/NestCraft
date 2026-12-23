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
const html = msgs => renderToStaticMarkup(React.createElement(MessageList, { msgs }));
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

// CR-177：SSR只检查结构与可信跳转资格；浏览器交互/行距另由真实组件脚本验证。
const runtime177 = (rest = {}) => ({ id: "agent", title: "检查", parentToolCallId: "tool", generation: 1,
  turnId: "t1", status: "成功", stateLabel: "成功", startedCli: "grok", cli: "grok", model: null,
  duration: null, tokens: null, output: "子会话原文不可内联", ...rest });
const render177 = (msgs, subagents = []) => renderToStaticMarkup(React.createElement(MessageList,
  { msgs, subagents, onOpenAgent: () => {}, sessionKey: "s" }));

for (const state of ["运行中", "成功", "已完成", "等待审批", "执行失败", "已停止"]) {
  test(`CR177-01：${state}有同轮运行态时为整行跳转按钮，无子原文或JSON展开`, () => {
    const markup = render177([user(), child("c", { fullTask: "任务全文不可内联", agentRawInput: "原参数不可内联", agentRawResult: "原回执不可内联" })],
      [runtime177({ stateLabel: state, status: state === "执行失败" ? "失败" : state })]);
    assert.match(markup, /<button[^>]*class="chat-agent-event-head chat-agent-event-row is-clickable"/);
    assert.match(markup, /aria-label="查看子会话 检查"/);
    assert.doesNotMatch(markup, /子会话原文不可内联|任务全文不可内联|原参数不可内联|原回执不可内联|chat-agent-details|chat-agent-output|原始调用与结果/);
  });
}

for (const state of ["派发中", "已完成", "已停止", "执行失败"]) {
  test(`CR177-02：${state}只有producerId无运行态不产生无效跳转`, () => {
    const markup = render177([user(), child("c", { sourceLabel: state, content: "历史原文不可内联" })]);
    assert.match(markup, /class="chat-agent-event-head chat-agent-event-row is-static"/);
    assert.doesNotMatch(markup, /is-clickable|chat-agent-chevron|历史原文不可内联/);
  });
}

test("CR177-02：异轮/异代运行态不可作为当前卡片跳转依据", () => {
  for (const other of [{ turnId: "t2" }, { generation: 2 }]) {
    const markup = render177([user(), child()], [runtime177(other)]);
    assert.match(markup, /chat-agent-event-row is-static/);
    assert.doesNotMatch(markup, /is-clickable/);
  }
});

test("CR177-02：启动前失败仅保留有界脱敏摘要，无任务全文与原始参数", () => {
  const markup = render177([user(), child("failure", { sourceLabel: "启动失败", isError: true,
    content: "CLI 未安装 authorization=Bearer-secret-123 api_key=sk-secret987654 " + "失败原因".repeat(120),
    fullTask: "不得内联任务全文", agentRawInput: "不得内联参数", agentRawResult: "不得内联回执" })]);
  assert.match(markup, /<details class="chat-agent-event is-launch-fail"/);
  assert.match(markup, /CLI 未安装/);
  assert.doesNotMatch(markup, /Bearer-secret-123|sk-secret987654|不得内联|is-clickable/);
  const text = markup.match(/class="chat-agent-fail-detail">([^<]*)/)[1];
  assert.ok(text.length <= 240);
});

test("CR177-02：仅errorDetail的启动失败仍有具体脱敏摘要", () => {
  const markup = render177([user(), child("failure", { sourceLabel: "启动失败", isError: true,
    content: "", errorDetail: "未检测到CLI token=synthetic-token-123" })]);
  assert.match(markup, /未检测到CLI/);
  assert.doesNotMatch(markup, /synthetic-token-123/);
});

test("CR177-03：纯思考不挂空Md；同消息思考和正文保留独立槽位", () => {
  const thinking = msg("think", "assistant", { thinking: "思考原文", content: "", isFinal: false });
  const pure = render177([user(), thinking]);
  assert.match(pure, /chat-thinking-block/);
  assert.doesNotMatch(pure, /class="chat-md"/);
  const both = render177([user(), { ...thinking, content: "过程正文" }]);
  assert.match(both, /chat-thinking-block/);
  assert.equal((both.match(/class="chat-md"/g) ?? []).length, 1);
});

test("CR177-02：空白errorDetail不掩盖有效content中的失败原因", () => {
  const markup = render177([user(), child("failure", { sourceLabel: "启动失败", isError: true,
    content: "CLI启动检查未通过", errorDetail: "   " })]);
  assert.match(markup, /is-launch-fail/);
  assert.match(markup, /CLI启动检查未通过/);
});

for (const secret of ['{"api_key":"synthetic-secret-177"}', '{"token":"synthetic-secret-177"}',
  '{"Authorization":"Bearer synthetic-secret-177"}', "{'password':'synthetic-secret-177'}",
  '{"secret":"escaped\\\"synthetic-secret-177"}', '{"access_token":123456789}',
  'https://fixture:synthetic-secret-177@example.invalid/endpoint']) {
  test(`CR177-02：结构化或URL凭证不进入启动失败摘要 ${secret.split(':')[0]}`, () => {
    const markup = render177([user(), child("failure", { sourceLabel: "启动失败", isError: true,
      content: `CLI启动检查未通过 ${secret}` })]);
    assert.match(markup, /CLI启动检查未通过/);
    assert.doesNotMatch(markup, /synthetic-secret-177|123456789/);
  });
}
