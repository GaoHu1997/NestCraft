/** CR-121 评审组件验证夹具：仅此隔离入口使用合成数据，不接 IPC 或供应商。 */
import React, { useState } from "react";
import { createRoot } from "react-dom/client";
import { ReviewInspector } from "../src/modules/orchestration/ReviewInspector";
import { ReviewView } from "../src/modules/orchestration/ReviewView";
import type { ReviewConfig, ReviewMessage, ReviewSession } from "../src/modules/orchestration/review-types";
import type { ModelCandidate, SdkState } from "../src/api";
import { installScrollbarReveal } from "../src/components/scrollbar";
import "../src/theme/tokens.css";
import "../src/theme/base.css";

const query = new URLSearchParams(location.search);
document.documentElement.dataset.theme = query.get("theme") ?? "light";
const members = [
  { id: "a", cli: "claude", providerId: "local-fixture", model: "claude-sonnet", role: "实现正确性" },
  { id: "b", cli: "codex", providerId: "local-fixture", model: "gpt-5-codex", role: "安全与边界" },
  { id: "c", cli: "grok", providerId: "local-fixture", model: "fixture-c", role: "可维护性" },
];
const modelCandidates: ModelCandidate[] = members.map((member, index) => ({
  providerId: "local-fixture", providerName: "隔离夹具", protocol: index === 0 ? "anthropic" : "openai",
  modelRowId: `fixture-${index}`, modelId: member.model, displayName: member.model,
  vision: false, defaultEffort: null, efforts: {} as ModelCandidate["efforts"], contextWindow: null, maxTokens: null,
}));
const clis: SdkState[] = members.map(member => ({
  id: member.cli, package: "fixture", enabled: true, installState: "installed", version: "fixture", path: null,
}));
const text = [
  "实现与需求一致；仅一处空值分支缺测试。",
  "发现越权读取风险：路径未做授权复检，判定不通过。",
  "结构清晰，建议拆分超长函数；条件通过。",
  "补充证据：请求可传外部路径，未命中工作区白名单。",
  "认同安全意见，越权读取应阻断；我同意改为不通过。",
  "同意，安全优先；返工后再复核。",
];
const messageMembers = [members[0], members[1], members[2], members[1], members[0], members[2]];
const baseMessages: ReviewMessage[] = text.map((reason, index) => ({
  requestId: `fixture:${index}`, memberId: messageMembers[index].id, cli: messageMembers[index].cli,
  model: messageMembers[index].model, round: index < 3 ? 0 : 1,
  stage: index < 3 ? "independent" : "discussion", content: reason,
  opinion: { verdict: index === 0 || index === 2 ? "pass" : "fail", reasons: [reason], issues: [], stance: index < 3 ? null : index === 3 ? "supplement" : "agree" },
  tokens: 10, cost: null, createdAt: 1_796_115_600_000 + index,
}));

function sessionFor(state: string): ReviewSession {
  const review: ReviewSession = {
    id: "fixture-session", projectId: "fixture-project", runId: "fixture-run", nodeRunId: "fixture-node",
    phase: "done", config: { members, rounds: 1, rule: "all_pass", maxTokens: 120000 }, currentRound: 1,
    inputSnapshot: "仅本节点合成输入", pendingCalls: [], messages: baseMessages, absentMembers: [],
    usage: { tokens: 60, cost: 0, unknownTokens: 0, unknownCost: 6, calls: 6 },
    conclusion: { verdict: "fail", rule: "all_pass", summary: "安全成员发现越权读取风险，另两成员在讨论中认同并转为不通过。",
      issues: ["路径授权复检缺失", "空值分支缺测试"], dissent: [],
      votes: members.map(member => ({ memberId: member.id, cli: member.cli, verdict: "fail", reason: "补齐路径授权复检后再复审" })), absentMembers: [] },
    revision: 1, createdAt: 1_796_115_600_000, updatedAt: 1_796_115_700_000,
  };
  if (state === "scroll") review.messages = Array.from({ length: 6 }, (_, group) => baseMessages.map(message => ({ ...message, requestId: `${message.requestId}:${group}` }))).flat();
  if (state === "gathering") { review.phase = "gathering"; review.currentRound = 0; review.messages = []; review.conclusion = null; }
  if (state === "human") { review.phase = "waiting_human"; review.config.rule = "human"; review.conclusion!.verdict = "incomplete"; review.conclusion!.rule = "human"; }
  if (state === "budget") { review.phase = "failed"; review.conclusion!.verdict = "incomplete"; review.budgetStopReason = "第 1 轮达到预算或计量不可核实，已停止后续讨论。"; review.conclusion!.summary = review.budgetStopReason; }
  if (state === "absent") {
    review.absentMembers = [{ memberId: "b", reason: "调用超时", round: 1 }];
    review.conclusion!.absentMembers = review.absentMembers;
    review.conclusion!.votes[1].verdict = "absent";
    review.conclusion!.summary = "成员 codex 调用超时，无法满足全员通过规则。";
    review.messages = review.messages.map(message => message.memberId === "b" && message.round === 1 ? { ...message, opinion: null, failureClass: "timeout", reason: "调用超时，未返回本轮有效意见。" } : message);
  }
  return review;
}

function App() {
  const [review, setReview] = useState(() => sessionFor(query.get("state") ?? "normal"));
  const [config, setConfig] = useState<ReviewConfig>({ members: members.slice(0, 2), rounds: 1, rule: "all_pass", maxTokens: 120000 });
  const [calls, setCalls] = useState(0);
  (window as any).__reviewHarness = { config, review, calls };
  return <main className="fixture-shell">
    {query.get("view") === "config" ? <aside className="fixture-inspector"><h3>双人评审</h3><p>节点类型：评审</p><ReviewInspector value={config as unknown as Record<string, unknown>} onChange={value => setConfig(value as unknown as ReviewConfig)} models={query.get("models") === "empty" ? [] : modelCandidates} clis={query.get("clis") === "missing" ? [] : clis} reviewClis={query.get("reviewClis")?.split(",")} disabled={query.get("disabled") === "true"} /></aside> :
      <ReviewView review={review} onDecide={async (verdict, reason) => {
        if (query.get("decision") === "error") throw new Error("隔离夹具：保存失败");
        setCalls(calls + 1);
        setReview({ ...review, phase: "done", humanDecision: { verdict, reason, decidedBy: "本机用户", decidedAt: 1_796_115_800_000 }, conclusion: { ...review.conclusion!, verdict, summary: reason } });
      }} />}
  </main>;
}
installScrollbarReveal();
createRoot(document.getElementById("root")!).render(<App />);
