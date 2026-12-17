/** CR-121 / FEAT-032：与 review.rs 的 camelCase 线格式一致。 */
export type ReviewRule = "all_pass" | "majority" | "chair" | "human";
export interface ReviewMember {
  id: string; cli: string; providerId: string; model: string; role: string; effort?: string; permission?: string;
}
export interface ReviewConfig {
  members: ReviewMember[]; rounds: number; rule: ReviewRule; chairId?: string | null;
  maxTokens?: number | null; maxCost?: number | null; timeoutSec?: number;
}
export interface ReviewOpinion {
  verdict: "pass" | "fail" | "abstain"; reasons: string[]; issues: string[];
  stance?: "agree" | "disagree" | "supplement" | null;
}
export interface ReviewMessage {
  requestId: string; memberId: string; cli: string; model: string; round: number;
  stage: "independent" | "discussion" | "verdict"; content: string;
  opinion?: ReviewOpinion | null; failureClass?: string | null; reason?: string | null;
  tokens?: number | null; cost?: number | null; executionTaskId?: string | null;
  executionAttemptId?: string | null; createdAt: number;
}
export interface ReviewVote { memberId: string; cli: string; verdict: "pass" | "fail" | "abstain" | "absent"; reason: string }
export interface AbsentMember { memberId: string; reason: string; round: number }
export interface ReviewConclusion {
  verdict: "pass" | "fail" | "incomplete"; rule: ReviewRule; summary: string;
  issues: string[]; dissent: string[]; votes: ReviewVote[]; absentMembers: AbsentMember[];
}
export interface ReviewSession {
  id: string; projectId: string; runId: string; nodeRunId: string;
  phase: "gathering" | "discussing" | "concluding" | "waiting_human" | "done" | "failed";
  config: ReviewConfig; currentRound: number; inputSnapshot: string;
  messages: ReviewMessage[]; pendingCalls: { requestId: string; memberId: string; round: number }[];
  absentMembers: AbsentMember[];
  usage: { tokens: number; cost: number; unknownTokens: number; unknownCost: number; calls: number };
  budgetStopReason?: string | null; conclusion?: ReviewConclusion | null;
  humanDecision?: { verdict: "pass" | "fail"; reason: string; decidedBy: string; decidedAt: number } | null;
  revision: number; createdAt: number; updatedAt: number;
}
export const reviewRuleLabels: Record<ReviewRule, string> = {
  all_pass: "全员通过", majority: "多数通过", chair: "主席裁决", human: "人工终裁",
};
export const reviewVerdictLabels: Record<string, string> = {
  pass: "通过", fail: "不通过", incomplete: "未完成", abstain: "弃权", absent: "缺席",
};
