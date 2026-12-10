// CR141-NATIVE-V02：正式 MessageList 的独立合成审批等待夹具。
import React, { useRef, useState } from "react";
import { createRoot } from "react-dom/client";
import * as messageModule from "@/modules/chat/MessageList";
import { ComposerApproval } from "@/modules/chat/ComposerApproval";
import type { PendingApproval, ApprovalStatus } from "@/modules/chat/chatApprovals";
import { installScrollbarReveal } from "@/components/scrollbar";
import type { UiMessage } from "@/modules/chat/MessageList";
import type { SubagentRow } from "@/modules/chat/sessionRuntime";
import { useReadingColumn } from "@/modules/chat/reading-column";
import "@/theme/tokens.css";
import "@/theme/base.css";
import "@/theme/icons.css";
import "@/modules/chat/chat.css";
import "@/modules/chat/chat-reading-column.css";
import "@/modules/chat/chat-approval.css";

installScrollbarReveal();
const { MessageList, mergeSubagentCalls, mkMsg, fromChatMessage } = messageModule;
const sid = "cr141-f012-waitstate";
const turnId = "host-turn-cr141-waitstate";
const fixtureNow = Date.now();
const future = fixtureNow + 600_000;
const request: PendingApproval = {
  sessionId: sid, turnId, toolId: "grok-tool", requestId: "grok-approval", agentId: "grok-agent", generation: 1,
  toolName: "command", toolTitle: "生成随机数", agentTask: "生成随机数", inputJson: "Get-Random -Minimum 1 -Maximum 101", risk: "仅本次操作", source: "grok", expiresAt: future,
};
const raw = Array.from({ length: 36 }, (_, i) => `合成原始参数 ${i + 1}：审批等待不改变真实运行状态。`).join("\n");
const user = mkMsg({ id: "current-user", role: "user", turnId, content: "调用 Codex、Claude Code 和 Grok 各生成一个随机数，只返回结果。", createdAt: fixtureNow - 18_000 });
const card = (id: string, cli: string, state: string, generation = 1): UiMessage => mkMsg({
  id: `${id}-${generation}`, role: "subagent", producerId: id, producerTask: "生成随机数", sourceLabel: state,
  requestedCli: cli, actualCli: cli, agentGeneration: generation, parentToolCallId: `${id}-dispatch`,
  agentRawInput: raw, turnId, createdAt: 2,
});
const approval = (changes: Partial<PendingApproval> = {}, status: ApprovalStatus = "pending"): UiMessage => {
  const own = { ...request, ...changes };
  return mkMsg({ id: "approval", role: "system", kind: "grokApproval", approvalId: own.requestId, approvalStatus: status,
    approvalRequest: own, turnId: own.turnId, toolName: own.toolName, inputJson: own.inputJson, content: own.toolTitle ?? "" });
};
const base = [user, card("codex-agent", "codex", "已完成"), card("claude-agent", "claude", "已完成"), card("grok-agent", "grok", "运行中"), approval()];
const project = (msgs: UiMessage[], context: { sessionId?: string; working?: boolean; subagents?: readonly SubagentRow[]; now?: number } = {}) => {
  // 修前仍可运行，留下真实失败；修后调用正式纯投影函数。
  const exported = (messageModule as Record<string, unknown>).projectSubagentApprovals as undefined | ((rows: UiMessage[], context: unknown) => UiMessage[]);
  return exported ? exported(mergeSubagentCalls(msgs, context.subagents), { sessionId: sid, working: true, now: fixtureNow, ...context }) : mergeSubagentCalls(msgs, context.subagents);
};
const state = (msgs: UiMessage[], id = "grok-agent-1") => msgs.find(row => row.id === id)?.sourceLabel;

function logicChecks() {
  const checks: { name: string; passed: boolean }[] = [];
  const check = (name: string, passed: boolean) => checks.push({ name, passed });
  const active = project(base);
  check("同会话同父轮同子代审批显示等待审批", state(active) === "等待审批");
  check("其他完成子卡不被主待审污染", state(active, "codex-agent-1") === "已完成" && state(active, "claude-agent-1") === "已完成");
  check("投影保留请求目标实际Logo原参数和原生命周期", active[3].requestedCli === "grok" && active[3].actualCli === "grok" && active[3].agentRawInput === raw && base[3].sourceLabel === "运行中");
  check("重复投影不改写输入消息", state(project(base)) === "等待审批" && base[4].approvalStatus === "pending");
  for (const source of ["grok", "platform", "server"] as const) {
    check(`${source}可信审批共同按精确子身份显示`, state(project([...base.slice(0, -1), approval({ source })])) === "等待审批");
  }
  for (const status of ["allowed", "denied", "cancelled", "expired", "unavailable", "channel_error", "ended"] as const) {
    check(`审批${status}恢复真实运行态`, state(project([...base.slice(0, -1), approval({}, status)])) === "运行中");
  }
  check("同ID已结算快照不能被迟到pending唤醒", state(project([...base.slice(0, -1), approval({}, "allowed"), approval()])) === "运行中");
  check("同ID取消与pending同时存在时取消优先", state(project([...base, approval({}, "cancelled")])) === "运行中");
  check("同ID取消在前迟到pending也不能恢复待审", state(project([...base.slice(0, -1), approval({}, "cancelled"), approval()])) === "运行中");
  check("主会话审批无子身份不套给子卡", state(project([...base.slice(0, -1), approval({ agentId: null, generation: null })])) === "运行中");
  check("其他子运行审批不套给本卡", state(project([...base.slice(0, -1), approval({ agentId: "other-agent" })])) === "运行中");
  check("旧子代审批不套给当前代", state(project([...base.slice(0, -1), approval({ generation: 2 })])) === "运行中");
  check("旧父轮审批不套给当前轮", state(project([...base.slice(0, -1), approval({ turnId: "older-turn" })])) === "运行中");
  check("其他来源会话审批不套给本会话", state(project([...base.slice(0, -1), approval({ sessionId: "another-session" })])) === "运行中");
  check("父轮停止后不显示等待审批", state(project(base, { working: false })) === "运行中");
  check("缺来源会话不推断审批身份", state(project(base, { sessionId: undefined })) === "运行中");
  check("缺宿主父轮不按时间或文案猜测", state(project([{ ...user, turnId: undefined }, ...base.slice(1)])) === "运行中");
  check("缺子运行代次不默认成首代", state(project([...base.slice(0, 3), { ...base[3], agentGeneration: undefined }, base[4]])) === "运行中");
  check("审批缺代次不推断身份", state(project([...base.slice(0, -1), approval({ generation: undefined })])) === "运行中");
  check("审批消息父轮与请求不一致不投影", state(project([...base.slice(0, -1), { ...approval(), turnId: "other-turn" }])) === "运行中");
  check("审批消息ID与请求不一致不投影", state(project([...base.slice(0, -1), { ...approval(), approvalId: "other-request" }])) === "运行中");
  check("正文伪造审批字段不成为可信请求", state(project([...base.slice(0, -1), { ...approval(), role: "assistant" }])) === "运行中");
  check("非审批消息不成为可信请求", state(project([...base.slice(0, -1), { ...approval(), kind: "other" }])) === "运行中");
  check("已到期pending请求不投影", state(project([...base.slice(0, -1), approval({ expiresAt: fixtureNow - 1 })])) === "运行中");
  check("未知失效期限不能充当有效审批", state(project([...base.slice(0, -1), approval({ expiresAt: Number.NaN })])) === "运行中");
  check("旧轮历史审批不影响新轮子卡", state(project([user, approval(), mkMsg({ ...user, id: "next-user", turnId: "next-turn" }), { ...base[3], turnId: "next-turn" }])) === "运行中");
  check("同一子运行新代已存在时不唤醒旧代", state(project([...base, card("grok-agent", "grok", "运行中", 2)])) === "运行中");
  check("当前runtime已到新代时不唤醒旧卡", state(project(base, { subagents: [{ id: "grok-agent", cli: "grok", title: "次代", model: null, duration: null, tokens: null, status: "运行中", generation: 2 }] })) === "运行中");
  check("卡片自带其他父轮不借当前用户轮次", state(project([...base.slice(0, 3), { ...base[3], turnId: "other-turn" }, base[4]])) === "运行中");
  check("真实流卡未另写父轮仍以所属用户轮精确匹配", state(project([...base.slice(0, 3), { ...base[3], turnId: undefined }, base[4]])) === "等待审批");
  check("本轮真实失败时不让残留pending恢复待审", state(project([...base, mkMsg({ id: "failed-turn", role: "error", turnId, content: "原轮已失败" })])) === "运行中");
  const liveCall = [user,
    mkMsg({ id: "dispatch-call", role: "tool_use", toolId: "grok-agent-dispatch", toolName: "subagent", inputJson: '{"cli":"grok","taskName":"生成随机数"}', streaming: true }),
    { ...base[3], turnId: undefined }, approval(),
  ];
  const liveProjection = project(liveCall);
  check("真实工具调用与子事件合并后仍匹配审批", state(liveProjection, "dispatch-call") === "等待审批" && liveProjection.filter(row => row.role === "subagent").length === 1);
  const historyApproval = fromChatMessage({ id: "persisted-approval", sessionId: sid, role: "system", content: "生成随机数", refsJson: null, createdAt: 5,
    metaJson: JSON.stringify({ kind: "grokApproval", approvalId: request.requestId, approvalSessionId: sid, turnId, toolId: request.toolId, toolName: "command", input: request.inputJson,
      producerId: request.agentId, generation: request.generation, approvalStatus: "pending", approvalSource: "server", expiresAt: future }) });
  check("可信持久审批反序列化后按子身份匹配", state(project([...base.slice(0, -1), historyApproval])) === "等待审批");
  for (const terminal of ["已完成", "成功", "启动失败", "执行失败", "失败", "已停止", "未派发", "未执行"]) {
    check(`真实子终态${terminal}不恢复待审`, state(project([...base.slice(0, 3), { ...base[3], sourceLabel: terminal }, base[4]])) === terminal);
  }
  check("明确错误的子卡不恢复待审", state(project([...base.slice(0, 3), { ...base[3], isError: true }, base[4]])) === "运行中");
  check("宿主终态回执高于旧运行投影", state(project([...base.slice(0, 3), { ...base[3], agentRawResult: JSON.stringify({ source: "nestcraft_dispatch", status: "completed" }) }, base[4]])) === "运行中");
  check("原生spawn登记完成不等于子任务终态", state(project([...base.slice(0, 3), { ...base[3], agentRawResult: JSON.stringify({ status: "completed", agentId: "grok-agent" }) }, base[4]])) === "等待审批");
  check("同代并发一项结算另一项仍待审", state(project([...base, approval({ requestId: "grok-other-request", toolId: "other-tool" }, "allowed")])) === "等待审批");
  check("同代并发一项取消另一项仍待审", state(project([...base, approval({ requestId: "grok-other-request", toolId: "other-tool" }, "cancelled")])) === "等待审批");
  const concurrent = project([...base.slice(0, -1), card("other-agent", "claude", "运行中"), approval({}, "allowed"), approval({ agentId: "other-agent", requestId: "other-request", toolId: "other-tool" })]);
  check("并发子任务分别恢复运行或继续待审", state(concurrent) === "运行中" && state(concurrent, "other-agent-1") === "等待审批");
  return checks;
}

function Fixture() {
  const panel = useRef<HTMLDivElement>(null);
  const reading = useReadingColumn(panel);
  const [status, setStatus] = useState<ApprovalStatus>("pending");
  const [working, setWorking] = useState(true);
  const [withSibling, setSibling] = useState(false);
  const [messages, setMessages] = useState(base);
  const rows = [...messages.slice(0, -1), approval({}, status), ...(withSibling ? [card("other-agent", "claude", "运行中")] : [])];
  (window as any).__cr141Waitstate = {
    logic: logicChecks,
    state: () => state(project(rows, { working })),
    settle: (next: ApprovalStatus) => setStatus(next),
    stop: () => setWorking(false),
    resume: () => { setStatus("pending"); setWorking(true); },
    sibling: () => setSibling(true),
    long: () => setMessages([...base.slice(0, -1), ...Array.from({ length: 24 }, (_, i) => card(`long-${i}`, "codex", "已完成")), base[4]]),
  };
  return <div ref={panel} className="chat-panel" style={{ width: "100%", height: "100vh", ...reading.style }}>
    <div className="chat-head"><b>三个 CLI 分别生成随机数</b></div>
    <MessageList msgs={rows} working={working} sessionKey={sid} />
    <div className="chat-composer-wrap"><textarea aria-label="验证草稿保持" defaultValue="保留草稿与反向选区" style={{ width: "100%", height: 60, background: "var(--paper)", color: "var(--ink)" }} />
      {status === "pending" && working && <ComposerApproval request={request} count={1} pendingDecision={false} onDecide={decision => setStatus(decision === "allowOnce" ? "allowed" : "denied")} onStop={() => setWorking(false)} />}
    </div>
  </div>;
}
createRoot(document.getElementById("root")!).render(<Fixture />);
