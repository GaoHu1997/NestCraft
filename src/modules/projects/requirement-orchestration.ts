import { invoke, type RequirementNode } from "@/api";
import { requestLocate } from "@/modules/locate";

export type RequirementScope = { kind: "epic" | "feature" | "story"; id: string; version?: string };
export type RequirementFlowInput = { projectId: string; scope: RequirementScope; name: string; requestId: string };
export type RequirementFlowBlocker = { storyId: string; reasons: string[] };
export type RequirementFlowResult = { flowId: string; scopeHash?: string; existing?: boolean; selectedStoryIds?: string[]; planningStoryIds?: string[]; eligibleStoryIds?: string[]; excluded?: RequirementFlowBlocker[]; executionBlockers?: RequirementFlowBlocker[] };
export type RequirementFlowPreview = { scopeHash: string; scopeVersion: string; title: string; selectedStoryIds?: string[]; planningStoryIds?: string[]; eligibleStoryIds: string[]; excluded: RequirementFlowBlocker[]; executionBlockers?: RequirementFlowBlocker[] };
type FrozenScope = { expectedScopeHash: string; scopeVersion: string };
type FrozenRequest = { digest: string; version: Promise<FrozenScope> };
const frozenRequests = new Map<string, FrozenRequest>();

export function requirementFlowActiveTasks(error: unknown): string[] {
  const message = error instanceof Error ? error.message : String(error);
  const match = /REQUIREMENT_ACTIVE_TASK(?:S)?:\s*(\[[^\]]*\]|[^\s:；，]+)/.exec(message);
  if (!match) return [];
  try {
    const values = match[1].startsWith("[") ? JSON.parse(match[1]) : [match[1]];
    return Array.isArray(values) ? values.filter((value): value is string => typeof value === "string" && /^[a-zA-Z0-9_-]+$/.test(value)) : [];
  } catch { return []; }
}

export function requirementScope(node: RequirementNode): RequirementScope | null {
  if (node.kind === "epic" || node.kind === "feature") return { kind: node.kind, id: node.entityId };
  if (node.kind === "story" || node.kind === "bug") return { kind: "story", id: node.entityId };
  return null;
}

export function requirementFlowRequestId() {
  return globalThis.crypto?.randomUUID?.() ?? `requirement-flow-${Date.now()}-${Math.random().toString(36).slice(2)}`;
}

export async function requirementDocumentVersion(content: string): Promise<string> {
  const digest = await globalThis.crypto.subtle.digest("SHA-256", new TextEncoder().encode(content));
  return `sha256:${Array.from(new Uint8Array(digest), byte => byte.toString(16).padStart(2, "0")).join("")}`;
}

export async function generateRequirementFlow(input: RequirementFlowInput): Promise<RequirementFlowResult> {
  if (!input.projectId || !input.scope.id || !["epic", "feature", "story"].includes(input.scope.kind) || !input.name.trim() || !input.requestId) {
    throw new Error("生成信息不完整，请保留当前选择并重新读取需求。");
  }
  const key = `${input.projectId}\u0000${input.requestId}`;
  const digest = JSON.stringify([input.projectId, input.scope.kind, input.scope.id, input.scope.version ?? null, input.name]);
  let request = frozenRequests.get(key);
  if (request && request.digest !== digest) throw new Error("该请求已绑定原需求与名称，请重新发起生成。");
  if (!request) {
    const version = invoke<RequirementFlowPreview>("requirement_orchestration_preview", { projectId: input.projectId, scope: input.scope }).then(preview => {
      if (!preview || typeof preview.scopeHash !== "string" || !preview.scopeHash || typeof preview.scopeVersion !== "string" || !preview.scopeVersion) {
        throw new Error("宿主未返回有效的需求版本，尚未生成流程。请重新读取需求后重试。");
      }
      return { expectedScopeHash: preview.scopeHash, scopeVersion: preview.scopeVersion };
    });
    request = { digest, version };
    frozenRequests.set(key, request);
  }
  let frozen: FrozenScope;
  try { frozen = await request.version; }
  catch (error) { if (frozenRequests.get(key) === request) frozenRequests.delete(key); throw error; }
  let result: RequirementFlowResult;
  try {
    result = await invoke<RequirementFlowResult>("requirement_orchestration_generate", { input: { ...input, scope: { ...input.scope, version: frozen.scopeVersion }, expectedScopeHash: frozen.expectedScopeHash } });
  } catch (error) {
    const active = requirementFlowActiveTasks(error);
    if (active.length === 1) requestLocate({ kind: "orchestration", projectId: input.projectId, taskId: active[0] });
    throw error;
  }
  if (!result || typeof result.flowId !== "string" || !result.flowId.trim()) {
    throw new Error("宿主没有返回有效的流程记录，请保留原请求并重试核对。");
  }
  return result;
}

export function locateExistingRequirementTask(projectId: string, taskId: string) {
  requestLocate({ kind: "orchestration", projectId, taskId });
}

export function requirementFlowFailure(error: unknown): { unavailable: boolean; sourceChanged: boolean; message: string } {
  const raw = error instanceof Error ? error.message : String(error);
  const unavailable = /AI_PLAN_(?:UNAVAILABLE|ROUTE|SECRET)|PLANNER_UNAVAILABLE|CAPABILITY_UNAVAILABLE|没有.*(?:规划|模型|CLI)|暂无.*规划/.test(raw);
  const message = raw.replace(/^[A-Z][A-Z0-9_]+\s*[：:]\s*/, "");
  return { unavailable, sourceChanged: /REQUIREMENT_BASELINE_CHANGED/.test(raw), message: `${unavailable ? "暂无可用规划能力" : "流程生成失败"}，已保留你的选择。${message}` };
}
