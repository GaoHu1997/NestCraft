/** CR-141：审批投影只接受宿主本轮身份；队列和消息使用同一完整身份键。 */
export type ApprovalStatus = "pending" | "allowed" | "denied" | "expired" | "cancelled" | "unavailable" | "channel_error" | "ended";
export type ApprovalSource = "grok" | "platform" | "server";
export type ServerApprovalCancelReason = "cli-request-cancelled" | "cli-connection-lost" | "cli-run-ended" | "cli-child-stopped" | "parent-stopped";
export interface ServerApprovalFacts {
  /** false=尚未执行；null=执行结果未知，不能按 false 显示。 */
  executed?: boolean | null;
  serverStatus?: string;
  cancelReason?: ServerApprovalCancelReason;
}
export function readServerApprovalFacts(value: unknown): ServerApprovalFacts {
  if (!value || typeof value !== "object" || Array.isArray(value)) return {};
  const source = value as Record<string, unknown>, facts: ServerApprovalFacts = {};
  if (source.executed === null || typeof source.executed === "boolean") facts.executed = source.executed;
  if (typeof source.serverStatus === "string" && ["pending", "approved", "executing", "dispatched", "succeeded", "failed", "rejected", "expired", "cancelled", "invalidated", "unknown"].includes(source.serverStatus)) facts.serverStatus = source.serverStatus;
  if (typeof source.cancelReason === "string" && ["cli-request-cancelled", "cli-connection-lost", "cli-run-ended", "cli-child-stopped", "parent-stopped"].includes(source.cancelReason)) facts.cancelReason = source.cancelReason as ServerApprovalCancelReason;
  return facts;
}
export interface ApprovalIdentity {
  requestId: string;
  sessionId?: string;
  turnId?: string;
  toolId?: string;
  agentId?: string | null;
  generation?: number | null;
}
export interface PendingApproval extends ApprovalIdentity {
  sessionId: string;
  turnId: string;
  toolId: string;
  toolName: string;
  inputJson: string;
  risk: string;
  toolTitle?: string;
  agentTask?: string | null;
  expiresAt?: number;
  source?: ApprovalSource;
}
const valid = (value: unknown): value is string => typeof value === "string" && value.length > 0 && value.length <= 256 && !/[\u0000-\u001f\u007f]/.test(value);
export const approvalKey = (value: ApprovalIdentity) => JSON.stringify([value.sessionId, value.turnId, value.toolId, value.requestId, value.agentId ?? null, value.generation ?? null]);
export const approvalMessageId = (value: ApprovalIdentity) => `approval-${approvalKey(value)}`;
export function approvalForTurn<T extends ApprovalIdentity>(value: T, sessionId: string, turnId: string | null | undefined): value is T & Required<Pick<ApprovalIdentity, "requestId" | "sessionId" | "turnId" | "toolId">> {
  return valid(value.requestId) && valid(value.sessionId) && valid(value.turnId) && valid(value.toolId)
    && value.sessionId === sessionId && value.turnId === turnId
    && (value.agentId == null && value.generation == null || valid(value.agentId) && Number.isSafeInteger(value.generation) && (value.generation ?? 0) > 0);
}
export const approvalSource = (requestId: string, source?: unknown): ApprovalSource =>
  source === "server" ? "server" : requestId.startsWith("platform-") ? "platform" : "grok";
export const isApprovalStatus = (status: unknown): status is ApprovalStatus =>
  typeof status === "string" && ["pending", "allowed", "denied", "expired", "cancelled", "unavailable", "channel_error", "ended"].includes(status);
export function approvalStatusText(status: ApprovalStatus): string {
  switch (status) {
    case "pending": return "等待你的审批";
    case "allowed": return "已允许一次，原调用继续执行";
    case "denied": return "你拒绝了本次操作，操作未执行";
    case "expired": return "审批已过期，操作未执行";
    case "cancelled": return "本轮已停止，未执行的操作已取消";
    case "channel_error": return "审批通知未送达，操作未执行";
    case "unavailable": return "审批通道已失效，操作未执行";
    default: return "该请求已结束，未记录为用户拒绝";
  }
}

/** 只对可信服务器回执解释派发事实；旧历史缺字段时保持未知。 */
export function approvalReceiptText(status: ApprovalStatus, source?: ApprovalSource, value?: ServerApprovalFacts): string {
  if (source !== "server") return approvalStatusText(status);
  const facts = readServerApprovalFacts(value);
  if (status === "cancelled") return facts.executed === false ? "请求已取消，原命令未执行" : approvalStatusText("ended");
  if (status === "ended" && facts.serverStatus === "executing" && facts.executed === null && facts.cancelReason) {
    return "原命令已派发，执行结果待核对";
  }
  return approvalStatusText(status);
}
