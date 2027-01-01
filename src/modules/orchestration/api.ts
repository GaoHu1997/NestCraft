import { invoke } from "@tauri-apps/api/core";
import type { NodeCommandCapabilities, NodeExecutorOverride, NodeToolApproval } from "./types";
import type { AiDraftInput, AiDraftResult, Artifact, Capabilities, ConfirmTemplatePreviewInput, CreateFlowFromTemplateInput, DefaultTemplateInput, DesignerImportedFile, FlowDefinition, FlowDetail, FlowSummary, NodeMessage, NodeRun, OrchestrationTemplateDetail, OrchestrationTemplateSummary, PlanPrepare, ProjectFile, ReviewedFieldPlanInput, ReviewedFieldPlanView, ReverseDefaultDraft, ReverseReconcileDecision, ReverseReconcilePlan, ReverseReconcileReceipt, ReverseReconcileSnapshot, RunDetail, RunSummary, SaveFlowInput, SaveTemplateInput, SourceScope, ValidationIssue } from "./types";

export const capabilities = (projectId: string) => invoke<Capabilities>("orchestration_capabilities", { projectId });
export const nodeCommandCapabilities = (projectId: string) => invoke<NodeCommandCapabilities>("orchestration_node_command_capabilities", { projectId });
export const registerNodeCommandInstallation = (projectId: string, root: string) => invoke<string>("orchestration_node_command_register", { projectId, root });
export const pickNodeCommandInstallationDirectory = () => invoke<string | null>("pick_project_directory");
export const reverseDefault = (projectId: string, legacy = false) => invoke<ReverseDefaultDraft>("orchestration_reverse_default", { projectId, legacy });
export const authorize = (projectId: string, enabled: boolean, reason: string) => invoke<Capabilities>("orchestration_authorize", { projectId, enabled, reason });
export const flowList = (projectId: string, scope: "code" | "work") => invoke<FlowSummary[]>("orchestration_flow_list", { projectId, scope });
export const flowGet = (projectId: string, flowId: string) => invoke<FlowDetail>("orchestration_flow_get", { projectId, flowId });
export const flowValidate = (definition: FlowDefinition) => invoke<ValidationIssue[]>("orchestration_flow_validate", { definition });
export const flowSave = (input: SaveFlowInput) => invoke<FlowDetail>("orchestration_flow_save", { input });
export const flowSaveAndActivate = (input: SaveFlowInput, confirmPause: boolean) => invoke<FlowDetail>("orchestration_flow_save_and_activate", { input, confirmPause });
export const flowPublish = (projectId: string, flowId: string, revision: number) => invoke<FlowDetail>("orchestration_flow_publish", { projectId, flowId, revision });
export const flowSchedule = (projectId: string, flowId: string, enabled: boolean) => invoke<FlowDetail>("orchestration_flow_schedule", { projectId, flowId, enabled });
export const startCurrent = (projectId: string, flowId: string, expectedRevision: number, requestId: string, rerunOf?: string) =>
  invoke<RunDetail>("orchestration_start", { projectId, flowId, expectedRevision, requestId, rerunOf: rerunOf ?? null });
export const scheduleCurrent = (projectId: string, flowId: string, expectedRevision: number, requestId: string, enabled: boolean) =>
  invoke<FlowDetail>("orchestration_schedule_current", { projectId, flowId, expectedRevision, requestId, enabled });
export const sourceScope = (projectId: string, direction: "forward" | "reverse") => invoke<SourceScope>("orchestration_source_scope", { projectId, direction });
export const planPrepare = (projectId: string, flowId: string) => invoke<PlanPrepare>("orchestration_plan_prepare", { projectId, flowId });
export const aiDraft = (input: AiDraftInput) => invoke<AiDraftResult>("orchestration_ai_draft", { input });
export const cronPreview = (expression: string, timezone?: string, after?: number) => invoke<{ times: number[]; timezone: string; note: string }>("orchestration_cron_preview", { expression, timezone: timezone || null, after: after ?? null });
export const runNow = (projectId: string, flowId: string, requestId: string, planHash: string, sourceScopeHash?: string | null, sourceConsent = false) =>
  invoke<RunDetail>("orchestration_run_now", { projectId, flowId, requestId, planHash, sourceScopeHash: sourceScopeHash ?? null, sourceConsent });
export const runList = (projectId: string, flowId?: string, status?: string) => invoke<RunSummary[]>("orchestration_run_list", { projectId, flowId: flowId ?? null, status: status || null, limit: 100 });
/* CR-227：`view="light"` 返回轻量运行详情（节点输出/产物/评审为 null、events 为空），缺省保持完整返回。 */
export const runGet = (projectId: string, runId: string, view?: "light") => invoke<RunDetail>("orchestration_run_get", { projectId, runId, view: view ?? null });
export interface CollaborationView {
  legacy: boolean; revision: number; knownCost: number | null; unknownUsage: number;
  nodes: { nodeRunId: string; bindingId: string; handoffId: string | null; schema: string | null; originalVerified: boolean; deliveryStage: string | null; producerRevision: number | null; unresolvedCount: number | null; binding: { sourceAttempt: string; traceId: string } }[];
  proposals: { id: string; nodeRunId: string; baseRevision: number; status: "pending" | "approved" | "rejected" | "expired"; reasonCode: string | null; patch: { objective: string; reason: string; reserveCalls: number; operations: Record<string, unknown>[] } }[];
}
export const collaborationGet = (projectId: string, runId: string) => invoke<CollaborationView>("orchestration_collaboration_get", { projectId, runId });
export const planPatchDecide = (projectId: string, runId: string, proposalId: string, expectedRevision: number, approve: boolean) => invoke<{ status: string; revision: number }>("orchestration_plan_patch_decide", { projectId, runId, proposalId, expectedRevision, approve });
/* CR-227：按节点尝试读取完整详情（输出正文、产物与评审会话），供节点浮层与会话按需加载。 */
export const runNodeGet = (projectId: string, runId: string, nodeRunId: string) => invoke<NodeRun>("orchestration_run_node_get", { projectId, runId, nodeRunId });
export const assessmentReport = (projectId: string, runId: string, nodeRunId: string, save = false) => invoke<NodeRun>("orchestration_assessment_report", { projectId, runId, nodeRunId, save });
export const nodeMessages = (projectId: string, runId: string, nodeRunId: string) => invoke<NodeMessage[]>("orchestration_node_messages", { projectId, runId, nodeRunId });
export const runCancel = (projectId: string, runId: string) => invoke<RunDetail>("orchestration_run_cancel", { projectId, runId });
export const runRetry = (projectId: string, runId: string, nodeId: string, mode: "retry" | "resume" | "rerun", overrides: NodeExecutorOverride[] = []) => invoke<RunDetail>("orchestration_run_retry", { projectId, runId, nodeId, mode, overrides });
export const runContinue = (projectId: string, runId: string, overrides: NodeExecutorOverride[] = []) => invoke<RunDetail>("orchestration_run_continue", { projectId, runId, overrides });
export const reviewDecide = (projectId: string, runId: string, nodeRunId: string, verdict: "pass" | "fail", reason: string) => invoke<RunDetail>("orchestration_review_decide", { projectId, runId, nodeRunId, verdict, reason });
export const endDecide = (projectId: string, runId: string, nodeRunId: string, status: "succeeded" | "failed", reason: string) => invoke<RunDetail>("orchestration_end_decide", { projectId, runId, nodeRunId, status, reason });
export const reverseFieldWritePrepare = (input: ReviewedFieldPlanInput) => invoke<ReviewedFieldPlanView>("reverse_field_write_prepare", { input });
export const reverseFieldWriteApply = (projectId: string, planId: string, expectedPlanHash: string) => invoke<ReviewedFieldPlanView>("reverse_field_write_apply", { projectId, planId, expectedPlanHash });
export const reverseFieldWriteReconcile = (projectId: string, planId: string, expectedPlanHash: string) => invoke<ReviewedFieldPlanView>("reverse_field_write_reconcile", { projectId, planId, expectedPlanHash });
export const reverseReconcileCompare = (projectId: string, runId: string) => invoke<ReverseReconcileSnapshot>("orchestration_reverse_reconcile_compare", { projectId, runId });
export const reverseReconcileSave = (projectId: string, runId: string, reviewHash: string, decisions: ReverseReconcileDecision[]) =>
  invoke<ReverseReconcileSnapshot>("orchestration_reverse_reconcile_save", { projectId, runId, reviewHash, decisions });
export const reverseReconcilePrepare = (projectId: string, runId: string, reviewHash: string, decisions: ReverseReconcileDecision[]) =>
  invoke<ReverseReconcilePlan>("orchestration_reverse_reconcile_prepare", { projectId, runId, reviewHash, decisions });
export const reverseReconcileApply = (projectId: string, planId: string, expectedPlanHash: string) =>
  invoke<ReverseReconcileReceipt>("orchestration_reverse_reconcile_apply", { projectId, planId, expectedPlanHash });
export const reverseReconcile = (projectId: string, planId: string, expectedPlanHash: string) =>
  invoke<ReverseReconcileReceipt>("orchestration_reverse_reconcile_reconcile", { projectId, planId, expectedPlanHash });
export const projectFiles = (projectId: string) => invoke<ProjectFile[]>("orchestration_files", { projectId });
export const importDesignerFile = (projectId: string) => invoke<DesignerImportedFile | null>("orchestration_designer_import_file", { projectId });
export const artifacts = (projectId: string) => invoke<Artifact[]>("orchestration_artifacts", { projectId });
export const nodeToolApprovals = (projectId: string, runId: string) =>
  invoke<NodeToolApproval[]>("orchestration_tool_approvals", { projectId, runId });
export const decideNodeToolApproval = (projectId: string, runId: string, approvalId: string, expectedArgsHash: string, decision: "approved" | "rejected") =>
  invoke<NodeToolApproval>("orchestration_tool_approval_decide", { projectId, runId, approvalId, expectedArgsHash, decision });

/* CR-213：模板管理与任务行操作。 */
export const templateSeedDefaults = (defaults: DefaultTemplateInput[]) => invoke<boolean>("orchestration_template_seed_defaults", { defaults });
export const templateList = (projectId: string) => invoke<OrchestrationTemplateSummary[]>("orchestration_template_list", { projectId });
export const templateGet = (projectId: string, templateId: string) => invoke<OrchestrationTemplateDetail>("orchestration_template_get", { projectId, templateId });
export const templateSave = (input: SaveTemplateInput) => invoke<OrchestrationTemplateDetail>("orchestration_template_save", { input });
export const templateDelete = (projectId: string, templateId: string) => invoke<void>("orchestration_template_delete", { projectId, templateId });
export const templateConfirmPreview = (input: ConfirmTemplatePreviewInput) => invoke<OrchestrationTemplateDetail>("orchestration_template_confirm_preview", { input });
export const flowCreateFromTemplate = (input: CreateFlowFromTemplateInput) => invoke<FlowDetail>("orchestration_flow_create_from_template", { input });
export const flowDelete = (projectId: string, flowId: string) => invoke<void>("orchestration_flow_delete", { projectId, flowId });
export const flowDuplicate = (projectId: string, flowId: string) => invoke<FlowDetail>("orchestration_flow_duplicate", { projectId, flowId });
