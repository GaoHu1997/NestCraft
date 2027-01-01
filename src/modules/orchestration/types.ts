import type { ReviewSession } from "./review-types";
import type { ModelCandidate } from "@/api";

export type NodeKind = "start" | "exec" | "review" | "branch" | "join" | "system" | "human" | "end";
export type FlowDirection = "forward" | "reverse";
export type FlowOrigin = "manual" | "ai";
export const refactorAssessmentTemplateRef = "refactor-assessment";
export function isRefactorAssessmentFlow(definition: FlowDefinition | undefined): boolean {
  const start = definition?.nodes.find(node => node.type === "start");
  return start?.config.templateRef === refactorAssessmentTemplateRef;
}
export type ReverseMode = "augment-existing" | "source-only";
export const reverseAugmentationVersion = 1 as const;
export function isReverseAugmentationStart(node: FlowNode | undefined): boolean {
  return node?.type === "start" && node.config.templateRef === "reverse" && node.config.reverseAugmentationVersion === reverseAugmentationVersion;
}
export function reverseModeFor(config: Record<string, unknown>): ReverseMode | undefined {
  if (config.reverseMode === "augment-existing" || config.reverseMode === "source-only") return config.reverseMode;
  return undefined;
}
export interface FlowNode { id: string; type: NodeKind; title: string; x: number; y: number; config: Record<string, unknown> }
export interface FlowEdge { id: string; from: string; to: string; condition?: string | null; kind?: "normal" | "return" }
export interface FlowDefinition {
  schemaVersion: number;
  direction?: FlowDirection;
  origin?: FlowOrigin;
  nodes: FlowNode[];
  edges: FlowEdge[];
}
export interface ReverseDefaultDraft {
  definition: FlowDefinition;
  profile: Record<string, unknown>;
  sourceFileCount: number;
  truncated?: boolean;
  blockers?: string[];
}
export const reverseDefaultVersion = "reverse-default@3";
const reverseDefaultVersions = new Set(["reverse-default@3", "reverse-default@2", "reverse-default@1"]);
export function reverseDefaultConfig(definition: FlowDefinition | undefined): Record<string, unknown> | undefined {
  if (definition?.direction !== "reverse") return undefined;
  const start = definition.nodes.find(node => node.type === "start");
  const version = start?.config.templateId;
  return typeof version === "string" && reverseDefaultVersions.has(version) ? start?.config : undefined;
}
export const reversePortLabels: Record<string, string> = {
  r01: "codebase_context:v1", r02: "project_profile:v1", r08: "requirements_validation:v1",
  r10: "candidate_bundle:v1", r11_accept: "acceptance_report:v1", r11: "semantic_review:v1", r12: "人工核对记录",
};
export interface FlowSummary {
  id: string; projectId: string; scope: "code" | "work"; name: string; description: string;
  revision: number; enabled: boolean; publishedVersionId: string | null; versionNo: number | null;
  trigger: string; cron: string | null; nextRuns: number[]; lastStatus: string | null;
  lastStartedAt: number | null; updatedAt: number; direction: FlowDirection;
}
export interface FlowDetail extends FlowSummary { definition: FlowDefinition; publishedDefinition: FlowDefinition | null; draftPlanHash: string; publishedPlanHash: string | null }
export interface SaveFlowInput { projectId: string; scope: "code" | "work"; id: string | null; name: string; description: string; revision: number; definition: FlowDefinition }
export interface DesignerImportedFile { path: string; name: string; size: number }
export interface ValidationIssue { code: string; message: string; focus: string | null }
export interface ExecutorPermission { id: string; name: string; description: string }
/** 编排能力接口的同源执行器投影；模型与权限必须来自该执行器，不在前端按 CLI 猜测。 */
export interface OrchestrationExecutor {
  id: string;
  displayName: string;
  available: boolean;
  reason: string | null;
  models: ModelCandidate[];
  permissions: ExecutorPermission[];
  defaultPermission: string;
}
export interface Capabilities {
  authorized: boolean;
  root: string;
  scope: "code" | "work";
  reasons: string[];
  note: string;
  executors: OrchestrationExecutor[];
  /** 旧快照兼容字段；生产选择器不再据此推断评审品牌。 */
  reviewClis?: string[];
}
export interface SourceFile { path: string; size: number; modifiedAt: number }
export interface SourceScope {
  manifestHash: string; fileCount: number; totalBytes: number; paths: string[]; files: SourceFile[];
  excludedSources?: { path: string; rule: string; reason: string }[];
  truncated: boolean; excludedDirs: string[]; generatedAt: number; note: string;
}
export interface PlanExecutor { nodeId: string; title: string; kind: NodeKind; cli: string; providerId: string; model: string; effort: string; permission: string }
export interface PlanPrepare {
  projectId: string; flowId: string; direction: FlowDirection; planHash: string;
  publishedVersionId: string; versionNo: number; executors: PlanExecutor[]; sourceScope: SourceScope | null; blockers: string[];
}
export interface AiDraftInput {
  projectId: string; direction: FlowDirection; objective: string;
  providerId: string; modelId: string; protocol: string; maxNodes: number;
}
export interface AiDraftResult {
  definition: FlowDefinition; summary: string; providerId: string; modelId: string; elapsedMs: number; sourceScope: SourceScope;
}
export interface Usage { inputTokens: number | null; outputTokens: number | null; cacheTokens: number | null; cost: number | null }
export interface NodeRun {
  id: string; nodeId: string; title: string; type: NodeKind; status: string; attempt: number;
  reason: string | null; failureClass: string | null; startedAt: number | null; endedAt: number | null;
  executionTaskId: string | null; executionAttemptId: string | null; output: string | null; input: string | null;
  consumed: unknown; usage: Usage; config: Record<string, unknown>; artifact: Record<string, unknown> | null;
  review: ReviewSession | null;
}
export interface NodeMessage {
  id: string; runId: string; nodeRunId: string; seq: number;
  role: "user" | "assistant" | "tool_use" | "tool_result";
  content: string; meta: Record<string, unknown>; createdAt: number;
}
/** FEAT-031：宿主已登记的受控终端可信环境安全投影（不暴露本机绝对安装根）。 */
export interface NodeCommandInstallation {
  id: string;
  identityHash: string;
  version: string | null;
  createdAt: number;
  valid: boolean;
  blockers: string[];
}
export interface NodeCommandProgramIdentity {
  path: string;
  sha256: string;
  bytes: number;
}
/** FEAT-031：宿主发现并校验的常规构建／测试程序候选；program/identity.path 仅在宿主内部使用，前端只展示安全标识。 */
export interface NodeCommandProgram {
  alias: string;
  label: string;
  program: string | null;
  identity: NodeCommandProgramIdentity | null;
  valid: boolean;
  blockers: string[];
}
export interface NodeCommandCapabilities {
  projectId: string;
  installations: NodeCommandInstallation[];
  programs: NodeCommandProgram[];
  canRegister: boolean;
  selectedInstallationId: null;
  trustedPrograms: [];
  registryBlockers: string[];
  workDirectory: string;
  shellAllowed: boolean;
  network: string;
  permissionRequired: boolean;
  automaticTrust: boolean;
}
/** 工具执行回执投影（终端与非终端按 toolType 区分规则，不混套 exitCode/进程树）。 */
export interface NodeToolReceipt {
  status: string;
  phase?: string;
  exitCode?: number | null;
  stdout?: string;
  stderr?: string;
  outputComplete?: boolean;
  outputTruncated?: boolean;
  treeStopped?: boolean;
  executed?: boolean;
  isError?: boolean;
  automaticReplayAllowed?: boolean;
  unknownReason?: string | null;
  cleanupComplete?: boolean;
  cleanupError?: string | null;
  content?: string;
  toolType?: "file" | "platform" | "mcp" | "terminal";
}
export type NodeToolApprovalDecision =
  | "pending"
  | "approved"
  | "rejected"
  | "expired"
  | "cancelled"
  | "consumed"
  | "blocked"
  | "unknown"
  | "config_changed"
  | "completed"
  | "failed"
  | "error"
  | "policy_allowed";
/** 宿主绑定真实运行／节点尝试的工具审批；身份字段不可由客户端改写。 */
export interface NodeToolApproval {
  id: string;
  projectId: string;
  runId: string;
  nodeRunId: string;
  attempt: number;
  executionAttemptId: string;
  toolCallId: string;
  toolName: string;
  arguments: Record<string, unknown>;
  finalArgsHash: string;
  decision: NodeToolApprovalDecision;
  createdAt: number;
  expiresAt: number;
  receipt?: NodeToolReceipt | null;
  error?: string | null;
  configurationChanged?: boolean;
  permission?: string | null;
  network?: string | null;
  serverAlias?: string | null;
  sensitiveRedacted?: boolean;
  policyBypass?: boolean;
}
export interface AcceptanceIssue {
  issueId?: string; kind?: string; producerNodeId?: string; expectedChange?: string;
  evidenceRefs?: unknown[]; entityIds?: string[];
}
export interface AcceptanceRound {
  roundNo: number; roundId?: string; maxAcceptanceRounds?: number; snapshotId?: string;
  candidateNodeRunId?: string; candidateRevision?: number | string; candidateHash: string;
  status: string; complete?: boolean; reportHash?: string; report: Record<string, unknown>;
  receipt?: Record<string, unknown>; plan?: Record<string, unknown> | null;
  createdAt?: number; updatedAt?: number;
}
export interface AcceptanceState {
  runId: string; rounds: AcceptanceRound[]; latest: AcceptanceRound | null;
  nextRoundNo: number; maxAcceptanceRounds: number; limitReached: boolean;
}
/** 原生候选查询：历史候选可附对应候选哈希的最新验收回执。 */
export interface ReverseCandidateItem {
  runId: string; nodeRunId: string; attempt: number; status: string;
  validationError?: unknown; requirements: Record<string, unknown>;
  acceptanceReport?: AcceptanceRound & { acceptanceRoundCount?: number };
}
export interface ReverseCandidatePage { items: ReverseCandidateItem[]; offset: number; limit: number; total: number; hasMore: boolean }
export interface ReverseReconcileFields {
  title: string;
  content: string;
  acceptanceCriteria: string[];
}
export type ReverseReconcileFieldPath = "title" | "content" | "acceptanceCriteria" | `acceptanceCriteria:${string}`;
export interface ReverseReconcileField {
  path: ReverseReconcileFieldPath;
  baselineCode?: unknown;
  baselineLocal?: unknown;
  local: unknown;
  code: unknown;
  state: string;
  differenceHash: string;
  decision: string | null;
  selectedValue?: unknown;
}
export interface ReverseReconcileItem {
  candidateKey: string;
  candidateAnchor: string;
  mappingId: string | null;
  identityId: string;
  kind: "epic" | "feature" | "story";
  parentKey: string | null;
  parentEntityId: string | null;
  localEntityId: string | null;
  localSourceUri: string | null;
  localDocumentHash: string | null;
  matchState: string;
  matchReason: string;
  matchScore: number;
  candidateDifferenceHash: string;
  candidateDecision: string | null;
  fields: ReverseReconcileField[];
  evidenceIds: string[];
  candidate: ReverseReconcileFields;
  local: ReverseReconcileFields;
  evidence: Array<{ id: string; path: string; startLine: number; endLine: number }>;
}
export interface ReverseReconcileSnapshot {
  projectId: string;
  runId: string;
  candidateHash: string;
  sourceManifestHash: string;
  localManifestHash: string;
  reviewHash: string;
  items: ReverseReconcileItem[];
  readOnly: boolean;
  blockReasons: string[];
}
export interface ReverseReconcileDecision {
  identityId: string;
  path: ReverseReconcileFieldPath | "$candidate";
  differenceHash: string;
  choice: "keep_local" | "accept_code" | "manual_merge" | "defer" | "reject_candidate";
  selectedValue?: unknown;
}
export interface ReverseReconcileTarget {
  targetId: string;
  identityId?: string;
  entityId: string;
  kind: "epic" | "feature" | "story";
  path: string;
  action: "create" | "update";
  expectedHash?: string | null;
  newHash: string;
  content: string;
  fields: ReverseReconcileFields;
  codeFields: ReverseReconcileFields;
  parentEntityId?: string | null;
  candidateAnchor: string;
}
export interface ReverseReconcilePlan {
  projectId: string;
  runId: string;
  planId: string;
  planHash: string;
  reviewHash: string;
  candidateHash: string;
  sourceManifestHash: string;
  localManifestHash: string;
  targets: ReverseReconcileTarget[];
  state: "prepared" | string;
}
export interface ReverseReconcileReceipt {
  projectId: string;
  runId: string;
  planId: string;
  planHash: string;
  reviewHash: string;
  candidateHash: string;
  state: string;
  error: string | null;
  targets: Array<{ targetId: string; entityId: string; kind: string; path: string; action: string; expectedHash: string | null; newHash: string; state: string }>;
}
export interface ReviewedFieldTargetInput {
  targetId: string;
  relativePath: string;
  expectedDocumentHash: string;
  proposedContent: string;
}
export interface ReviewedFieldPlanInput {
  projectId: string;
  planId: string;
  planHash: string;
  targets: ReviewedFieldTargetInput[];
}
export interface ReviewedFieldTargetView {
  targetId: string;
  relativePath: string;
  baseHash: string;
  newHash: string;
  state: string;
}
export interface ReviewedFieldPlanView {
  projectId: string;
  planId: string;
  planHash: string;
  patchHash: string;
  state: string;
  revision: number;
  targets: ReviewedFieldTargetView[];
}
export interface RunSummary {
  id: string; projectId: string; flowId: string; name: string; versionId: string; versionNo: number;
  trigger: string; status: string; completionLevel: "complete" | "partial"; plannedAt: number | null; startedAt: number | null; endedAt: number | null;
  createdAt: number; reason: string | null; completed: number; total: number; tokens: number | null; cost: number | null;
}
export interface RunEvent { seq: number; type: string; payload: Record<string, unknown>; createdAt: number }
export interface RunDetail extends RunSummary { definition: FlowDefinition; nodes: NodeRun[]; history: NodeRun[]; events: RunEvent[]; edges: Record<string, string>; acceptance?: AcceptanceState | null }
export interface ProjectFile { path: string; name: string }
export interface Artifact { runId: string; nodeRunId: string; path: string; createdAt: number; kind: "draft" }

export const nodeLabels: Record<NodeKind, string> = { start: "开始", exec: "执行节点", review: "评审节点", branch: "判断", join: "汇聚", system: "系统步骤", human: "人工门", end: "结束" };
export const insertableKinds = ["exec", "review", "branch", "join", "system", "human"] as const;
export type InsertableKind = typeof insertableKinds[number];
/** CR-222：失败重试/续跑时对单个执行节点的运行级执行器覆盖（仅该运行自新尝试起生效）。 */
export interface NodeExecutorOverride {
  nodeId: string;
  cli: string;
  providerId: string;
  model: string;
  effort: string;
  permission?: string | null;
}
export const isParallelBranch = (node: FlowNode | undefined) => node?.type === "branch" && node.config.mode === "parallel";
export const isSixStepReverse = (definition: FlowDefinition) => definition.direction === "reverse" && definition.nodes.some(node =>
  node.type === "start" && node.config.templateRef === "reverse" && (node.config.templateVersion === 2 || node.config.templateVersion === 3 || node.config.templateVersion === 4 || node.config.templateVersion === 5 || node.config.templateVersion === 6 || node.config.templateVersion === 7 || node.config.templateVersion === 8 || node.config.templateVersion === 9));
export const reworkTargetIds = (node?: FlowNode) => Array.isArray(node?.config.reworkTargets)
  ? node.config.reworkTargets.filter((id): id is string => typeof id === "string") : [];
export const usesExecutionCli = (node: FlowNode) => node.type === "exec" || (node.type === "join" && node.config.mode === "model");
export const systemActions = { checkpoint: "记录检查点", source_manifest: "生成只读清单", input_snapshot: "冻结输入快照", require_input: "校验输入" };
export const statusLabels: Record<string, string> = {
  pending: "待执行", ready: "等待执行槽", queued: "排队中", running: "运行中", succeeded: "已成功", failed: "失败",
  cancelled: "已取消", partial: "部分完成", stopping: "停止中", skipped: "已跳过", blocked: "等待上游", waiting_human: "等待人工",
  rework: "返工中",
};
export const triggerLabels: Record<string, string> = { manual: "手动", cron: "定时", catchup: "补跑" };
export const isActive = (status: string) => ["running", "queued", "waiting_human", "stopping"].includes(status);
/** 编排设计中的本地日期呈现；底层仍使用毫秒时间戳。 */
export const flowDateTime = (time: number | null | undefined) => {
  if (time == null) return "—";
  const date = new Date(time), pad = (value: number) => String(value).padStart(2, "0");
  return `${date.getFullYear()}-${pad(date.getMonth() + 1)}-${pad(date.getDate())} ${pad(date.getHours())}:${pad(date.getMinutes())}`;
};
export const dateTime = (time: number | null | undefined) => time == null ? "—" : `${flowDateTime(time)}:${String(new Date(time).getSeconds()).padStart(2, "0")}`;
export const duration = (start: number | null, end: number | null) => {
  if (start == null) return "—";
  const seconds = Math.max(0, Math.floor(((end ?? Date.now()) - start) / 1000));
  return seconds < 60 ? `${seconds} 秒` : `${Math.floor(seconds / 60)} 分 ${seconds % 60} 秒`;
};

/* CR-213：任务模板（项目模板/全局模板）与 AI 预览确认。 */
export type TemplateScope = "project" | "global";
export interface OrchestrationTemplateSummary {
  id: string;
  scope: TemplateScope;
  projectId: string | null;
  name: string;
  description: string;
  direction: FlowDirection;
  nodeCount: number;
  steps: string[];
  createdAt: number;
  updatedAt: number;
}
export interface OrchestrationTemplateDetail extends OrchestrationTemplateSummary {
  definition: FlowDefinition;
}
export interface SaveTemplateInput {
  projectId?: string | null;
  scope: TemplateScope;
  id?: string | null;
  name: string;
  description?: string;
  definition?: FlowDefinition;
  /** 编辑既有模板时的乐观锁；缺省只用于兼容旧调用。 */
  expectedUpdatedAt?: number | null;
}
/** CR-220：既有全局模板（正向开发/逆向整理/重构前重大问题分析）的一次性初始化输入。 */
export interface DefaultTemplateInput {
  key: string;
  name: string;
  description: string;
  definition: FlowDefinition;
}
export interface CreateFlowFromTemplateInput {
  projectId: string;
  scope: "code" | "work";
  templateId: string;
  name: string;
}
export interface TemplatePreviewPayload {
  name: string;
  scope: TemplateScope;
  description: string;
  steps: string[];
  definition: FlowDefinition;
}
export interface TemplateDraftPreview extends TemplatePreviewPayload {
  kind: "orchestration_template_preview";
  previewHash: string;
  warnings: string[];
  scopeNotice: string;
}
export interface ConfirmTemplatePreviewInput {
  projectId?: string | null;
  payload: TemplatePreviewPayload;
  previewHash: string;
}
