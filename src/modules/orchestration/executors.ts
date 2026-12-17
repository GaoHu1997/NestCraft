import type { ModelCandidate } from "@/api";
import type { ExecutorPermission, OrchestrationExecutor } from "./types";

export interface ExecutorSelection {
  cli: string;
  providerId: string;
  model: string;
  effort: string;
  permission: string;
}

export interface ExecutorSelectionState {
  executor: OrchestrationExecutor | undefined;
  model: ModelCandidate | undefined;
  modelOptions: ModelCandidate[];
  effortOptions: string[];
  permissionOptions: ExecutorPermission[];
  defaultModel: ModelCandidate | undefined;
  defaultEffort: string;
  defaultPermission: string;
  staleCli: boolean;
  staleModel: boolean;
  staleEffort: boolean;
  stalePermission: boolean;
  available: boolean;
  reason: string | null;
}

/**
 * 仅从后端 exact executor 投影读取模型；不根据 cli 名称猜 protocol 或模型名单。
 * 模型返回顺序由会话能力服务决定，首项仅用于新节点默认值。
 */
export function executorModels(executor: OrchestrationExecutor | undefined): ModelCandidate[] {
  return executor?.models ?? [];
}

export function availableExecutors(executors: OrchestrationExecutor[]): OrchestrationExecutor[] {
  return executors.filter(executor => executor.available && executor.models.length > 0);
}

export function findExecutor(executors: OrchestrationExecutor[], id: string | null | undefined): OrchestrationExecutor | undefined {
  return typeof id === "string" ? executors.find(executor => executor.id === id) : undefined;
}

export function findExecutorModel(executor: OrchestrationExecutor | undefined, providerId: string | null | undefined, modelId: string | null | undefined): ModelCandidate | undefined {
  if (!executor || typeof providerId !== "string" || typeof modelId !== "string") return undefined;
  return executor.models.find(model => model.providerId === providerId && model.modelId === modelId);
}

/** 模型 efforts 的有效映射；不维护 CLI 原生等级固定表。 */
export function modelEfforts(model: ModelCandidate | undefined): string[] {
  if (!model?.efforts) return [];
  return Object.entries(model.efforts)
    .filter(([level, value]) => level.trim().length > 0 && (value === null || (typeof value === "string" && value.trim().length > 0)))
    .map(([level]) => level);
}

export function validModelEffort(model: ModelCandidate | undefined, effort: string | null | undefined): string {
  if (!effort || !modelEfforts(model).includes(effort)) return "";
  return effort;
}

export function defaultEffortForModel(model: ModelCandidate | undefined): string {
  return validModelEffort(model, model?.defaultEffort);
}

export function permissionOptions(executor: OrchestrationExecutor | undefined): ExecutorPermission[] {
  return executor?.permissions ?? [];
}

export function validPermission(executor: OrchestrationExecutor | undefined, permission: string | null | undefined): string {
  if (!permission || !executor?.permissions.some(option => option.id === permission)) return "";
  return permission;
}

export function defaultPermissionForExecutor(executor: OrchestrationExecutor | undefined): string {
  if (!executor) return "";
  return executor.defaultPermission;
}

export function defaultSelection(executors: OrchestrationExecutor[], preferredCli?: string): ExecutorSelection {
  const available = availableExecutors(executors);
  const executor = available.find(item => item.id === preferredCli) ?? available[0];
  const model = executor?.models[0];
  return {
    cli: executor?.id ?? "",
    providerId: model?.providerId ?? "",
    model: model?.modelId ?? "",
    effort: defaultEffortForModel(model),
    permission: defaultPermissionForExecutor(executor),
  };
}

/**
 * 计算选择器投影并保留用户已保存的 stale 值。
 * 调整 CLI 后不清除旧 model/effort/permission；调用方应显示 stale option 与对应错误，
 * 只有新节点／模板才使用 defaultSelection 的首个合法组合。
 */
export function selectionState(executors: OrchestrationExecutor[], saved: Partial<ExecutorSelection>): ExecutorSelectionState {
  const cli = typeof saved.cli === "string" ? saved.cli : "";
  const executor = findExecutor(executors, cli);
  const modelOptions = executorModels(executor);
  const providerId = typeof saved.providerId === "string" ? saved.providerId : "";
  const modelId = typeof saved.model === "string" ? saved.model : "";
  const model = findExecutorModel(executor, providerId, modelId);
  const effort = typeof saved.effort === "string" ? saved.effort : "";
  const permission = typeof saved.permission === "string" ? saved.permission : "";
  const staleCli = !!cli && !executor;
  const staleModel = !!(providerId || modelId) && !model;
  const staleEffort = !!effort && !modelEfforts(model).includes(effort);
  const stalePermission = !!permission && !validPermission(executor, permission);
  return {
    executor,
    model,
    modelOptions,
    effortOptions: modelEfforts(model),
    permissionOptions: permissionOptions(executor),
    defaultModel: modelOptions[0],
    defaultEffort: defaultEffortForModel(modelOptions[0]),
    defaultPermission: defaultPermissionForExecutor(executor),
    staleCli,
    staleModel,
    staleEffort,
    stalePermission,
    available: !!executor?.available && modelOptions.length > 0,
    reason: executor?.reason ?? (executor && !executor.available ? "当前执行器不可用。" : null),
  };
}

export function executorLabel(executor: OrchestrationExecutor | undefined, fallback = "请选择执行器"): string {
  return executor?.displayName || fallback;
}

export function modelLabel(model: ModelCandidate | undefined, fallback = "请选择模型"): string {
  return model ? (model.displayName || model.modelId) : fallback;
}

export function modelIdentity(model: Pick<ModelCandidate, "providerId" | "modelId">): string {
  return JSON.stringify([model.providerId, model.modelId]);
}

export function parseModelIdentity(raw: string): { providerId: string; modelId: string } | null {
  try {
    const value: unknown = JSON.parse(raw);
    if (Array.isArray(value) && typeof value[0] === "string" && typeof value[1] === "string") {
      return { providerId: value[0], modelId: value[1] };
    }
  } catch {
    // 由调用方显示原始 stale 值，不在解析失败时静默清空。
  }
  return null;
}
