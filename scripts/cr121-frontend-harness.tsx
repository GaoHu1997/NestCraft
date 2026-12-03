/** FEAT-031 隔离 UI 夹具。正式组件、替身 IPC；不启动 CLI、不写用户数据。 */
import React, { useEffect } from "react";
import { createRoot } from "react-dom/client";
import { AppProvider, useApp } from "../src/store/app";
import { ToastProvider } from "../src/components/ui";
import { installScrollbarReveal } from "../src/components/scrollbar";
import { OrchestrationPanel } from "../src/modules/orchestration/OrchestrationPanel";
import { OrchestrationArtifacts } from "../src/modules/orchestration/OrchestrationArtifacts";
import { ProjectWorkspace } from "../src/modules/projects/Workspace";
import { flowTemplate } from "../src/modules/orchestration/templates";
import type { FlowDetail, RunDetail } from "../src/modules/orchestration/types";
import type { ModelCandidate, Project, SdkState } from "../src/api";
import "../src/theme/tokens.css";
import "../src/theme/base.css";

const query = new URLSearchParams(location.search), scenario = query.get("state") ?? "normal", theme = query.get("theme") ?? "light";
const scope = query.get("scope") === "work" ? "work" : "code";
const fullVisual = query.get("visual") === "full";
const project = { id: "fixture-project", name: "隔离编排验证项目", kind: scope, rootUri: "D:/isolated-cr121-fixture" } as Project;
const models = [{ providerId: "fixture-provider", providerName: "本地替身", protocol: "anthropic", modelRowId: "fixture-model", modelId: "fixture-model", displayName: "测试模型", vision: false, defaultEffort: null, efforts: {}, contextWindow: null, maxTokens: null }] as ModelCandidate[];
if (fullVisual) { models[0] = { ...models[0], providerName: "本地替身", modelId: "claude-sonnet", displayName: "claude-sonnet" }; models.push({ ...models[0], providerId: "fixture-openai", protocol: "openai", modelRowId: "codex-model", modelId: "gpt-5-codex", displayName: "gpt-5-codex" }); }
const clis = ["claude", "codex", "grok"].map(id => ({ id, package: "fixture", enabled: true, installState: "installed", version: "fixture", path: `D:/isolated-fixture/${id}.exe` })) as SdkState[];
const now = 1_796_115_600_000;
let authorized = scenario !== "readonly";
const definition = flowTemplate("weekly", models, clis, ["claude"]);
definition.nodes[0].config.trigger = "cron";
const sample: FlowDetail = { id: "fixture-flow", projectId: project.id, scope, name: "周报流水线", description: "隔离 UI 合成夹具", revision: 2, enabled: true, publishedVersionId: "fixture-v1", versionNo: 1, trigger: "cron", cron: "0 18 * * 5", nextRuns: [now + 86400000], lastStatus: "failed", lastStartedAt: now, updatedAt: now, definition, publishedDefinition: structuredClone(definition) };
if (fullVisual) {
  sample.lastStatus = "succeeded"; sample.lastStartedAt = Date.parse("2026-11-27T18:00:00+08:00"); sample.nextRuns = [Date.parse("2026-12-04T18:00:00+08:00")];
  const summary = definition.nodes.find(node => node.id === "summary")!; summary.config.prompt = "汇总本周项目资料，输出结构化摘要与要点清单。"; summary.config.retries = 1;
  const draft = definition.nodes.find(node => node.id === "draft")!; draft.title = "保存成果"; draft.config.cli = "codex"; draft.config.providerId = "fixture-openai"; draft.config.model = "gpt-5-codex";
  const review = definition.nodes.find(node => node.id === "review")!; review.config.members = [{ id: "claude", cli: "claude", providerId: models[0].providerId, model: "claude-sonnet", role: "实现正确性" }, { id: "codex", cli: "codex", providerId: "fixture-openai", model: "gpt-5-codex", role: "安全与边界" }];
}
let flows: FlowDetail[] = scenario === "empty" ? [] : [sample];
if (fullVisual) flows.push({ ...structuredClone(sample), id: "fixture-parallel", name: "资料并行汇总", enabled: false, trigger: "manual", cron: null, lastStatus: "failed", lastStartedAt: Date.parse("2026-11-29T10:12:00+08:00"), nextRuns: [] });
if (scenario === "scroll") flows = Array.from({ length: 30 }, (_, index) => ({ ...structuredClone(sample), id: `fixture-flow-${index}`, name: `流程 ${index + 1} · 周报流水线` }));
let run: RunDetail = {
  id: "fixture-run", projectId: project.id, flowId: sample.id, name: sample.name, versionId: "fixture-v1", versionNo: 1, trigger: "cron", status: "failed", plannedAt: now - 3000, startedAt: now, endedAt: now + 30000, createdAt: now, reason: "执行节点超时", completed: 2, total: definition.nodes.length, tokens: null, cost: null, definition,
  nodes: definition.nodes.map((node, index) => ({ id: `nr-${node.id}`, nodeId: node.id, title: node.title, type: node.type, status: index === 0 ? "succeeded" : index === 1 ? "failed" : "blocked", attempt: 1, reason: index === 1 ? "超过 30 秒未返回完成帧" : index > 1 ? "等待上游：汇总周资料失败" : null, failureClass: index === 1 ? "timeout" : null, startedAt: index < 2 ? now : null, endedAt: index < 2 ? now + 30000 : null, executionTaskId: index === 1 ? "fixture-task" : null, executionAttemptId: index === 1 ? "fixture-attempt" : null, output: index === 1 ? "测试进程输出\n".repeat(30) : null, input: "冻结资料版本 v1", consumed: [{ path: "资料/周进展.md", hash: "fixture-hash", capturedAt: now }], usage: { inputTokens: null, outputTokens: null, cacheTokens: null, cost: null }, config: node.config, artifact: null, review: null })), history: [], events: [{ seq: 1, type: "run_started", createdAt: now, payload: { trigger: "cron", plannedAt: now - 3000 } }], edges: Object.fromEntries(definition.edges.map(edge => [edge.id, "blocked"])),
};
if (fullVisual) {
  const started = Date.parse("2026-12-01T18:00:03+08:00");
  run = { ...run, id: "RUN-20261201-0007", versionNo: 6, status: "running", startedAt: started, endedAt: null, plannedAt: started - 3000, reason: null, total: 6, completed: 2 };
  run.nodes = run.nodes.slice(0, 6).map((node, index) => ({ ...node, title: index === 2 ? "三方评审" : node.title, status: index < 2 ? "succeeded" : index === 2 ? "running" : "pending", failureClass: null, startedAt: index < 3 ? started + (index === 2 ? 45000 : 0) : null, endedAt: index < 2 ? started + (index === 1 ? 42000 : 0) : null, reason: ["cron 触发（计划 18:00）", "产物：资料摘要·v3", "第 1 轮讨论中（2/3 已回复）", "等待上游评审结论", "等待「通过」分支", "—"][index] }));
  const currentReview = run.nodes[2];
  const runMembers = [...(currentReview.config.members as { id: string; cli: string; providerId: string; model: string; role: string }[]), { id: "grok", cli: "grok", providerId: "fixture-openai", model: "grok-code", role: "可维护性" }];
  currentReview.config = { ...currentReview.config, members: runMembers };
  currentReview.review = { id: "fixture-review", projectId: project.id, runId: run.id, nodeRunId: currentReview.id, phase: "discussing", config: { members: runMembers, rounds: 1, rule: "all_pass" }, currentRound: 1, inputSnapshot: "资料摘要 v3", messages: [], pendingCalls: [], absentMembers: [], usage: { tokens: 0, cost: 0, unknownTokens: 0, unknownCost: 0, calls: 0 }, conclusion: null, revision: 1, createdAt: started, updatedAt: started + 45000 };
  run.history = [structuredClone(run.nodes[1])]; run.nodes[1].attempt = 2;
  run.definition = { ...definition, nodes: definition.nodes.slice(0, 6), edges: definition.edges.slice(0, 5) };
  run.edges = Object.fromEntries(run.definition.edges.map((edge, index) => [edge.id, index < 2 ? "active" : "pending"]));
}
if (scenario === "end-human" || scenario === "end-error") {
  run.status = "waiting_human"; run.endedAt = null; run.reason = null;
  run.nodes = run.nodes.map(node => ({ ...node, status: node.nodeId === "passed" ? "waiting_human" : "succeeded", title: node.title, reason: node.nodeId === "passed" ? "等待本机用户确认" : "前置步骤已完成", failureClass: null, config: node.nodeId === "passed" ? { status: "waiting_human" } : node.config }));
  run.completed = run.nodes.length - 1;
  if (run.nodes[2]?.review) run.nodes[2].review.phase = "done";
}
const calls: { cmd: string; args: any }[] = [];
let failValidation = false;
(window as any).cr121Fixture = { calls, invalidate: () => { failValidation = true; }, getFlows: () => flows, getRun: () => run };
const capability = () => ({ authorized, root: project.rootUri, scope, reasons: authorized ? [] : ["项目编排执行已撤销或授权目录已变更；请在编排页重新授权"], reviewClis: ["claude"], note: "仅在应用运行期间触发" });
const invoke = async (cmd: string, args: any = {}) => {
  calls.push({ cmd, args: structuredClone(args) });
  if (cmd === "get_theme") return theme;
  if (cmd === "list_projects") return [structuredClone(project)];
  if (cmd === "execution_forward_task_list") return [];
  if (cmd === "execution_task_list") return [{ id: "internal-flow-task", storyId: "flow:fixture:attempt:call", projectId: project.id, batchId: "flow-batch", status: "succeeded" }];
  if (cmd === "execution_event_list" || cmd === "approval_pending") return [];
  if (cmd.startsWith("plugin:event|")) return 1;
  if (cmd === "model_candidates") return scenario === "no-model" ? [] : structuredClone(models);
  if (cmd === "sdk_cli_candidates") return scenario === "no-cli" ? [] : structuredClone(clis);
  if (cmd === "orchestration_capabilities") return capability();
  if (cmd === "orchestration_authorize") { if (!args.reason?.trim()) throw "授权理由为空"; authorized = args.enabled; return capability(); }
  if (cmd === "orchestration_flow_list") { if (scenario === "error") throw "隔离夹具：数据库暂不可读"; if (scenario === "loading") return new Promise(() => {}); return structuredClone(flows); }
  if (cmd === "orchestration_flow_get") { const flow = flows.find(item => item.id === args.flowId); if (!flow) throw "流程不存在"; return structuredClone(flow); }
  if (cmd === "orchestration_flow_validate") return failValidation ? [{ code: "CYCLE", message: "流程有环，不能保存", focus: "summary" }] : [];
  if (cmd === "orchestration_flow_save") { const input = args.input; const previous = flows.find(item => item.id === input.id); const saved: FlowDetail = { ...sample, ...input, id: input.id || `saved-${flows.length}`, revision: input.revision + 1, publishedVersionId: previous?.publishedVersionId ?? null, versionNo: previous?.versionNo ?? null, publishedDefinition: previous?.publishedDefinition ?? null, enabled: previous?.enabled ?? false }; flows = [...flows.filter(item => item.id !== saved.id), saved]; return structuredClone(saved); }
  if (cmd === "orchestration_flow_publish") { const value = flows.find(item => item.id === args.flowId)!; value.versionNo = (value.versionNo ?? 0) + 1; value.publishedVersionId = `fixture-v${value.versionNo}`; value.publishedDefinition = structuredClone(value.definition); value.enabled = false; return structuredClone(value); }
  if (cmd === "orchestration_flow_schedule") { const value = flows.find(item => item.id === args.flowId)!; value.enabled = args.enabled; return structuredClone(value); }
  if (cmd === "orchestration_cron_preview") { if (String(args.expression).split(/\s+/).length !== 5) throw "需要 5 个字段：分 时 日 月 周"; return { times: Array.from({ length: 5 }, (_, index) => fullVisual ? Date.parse("2026-12-04T18:00:00+08:00") + index * 7 * 86400000 : now + index * 86400000), timezone: "Asia/Shanghai", note: "合成时间，仅用于界面验证" }; }
  if (cmd === "orchestration_files") { if (scenario === "files-error") throw "项目目录不可读取，请核对授权"; if (scenario === "files-empty") return []; return query.get("visual") === "design" ? [{ path: "资料/本周资料.md", name: "本周资料.md" }, { path: "资料/项目台账.csv", name: "项目台账.csv" }, { path: "项目说明.txt", name: "项目说明.txt" }] : [...Array.from({ length: 32 }, (_, index) => ({ path: `资料/周进展-${index + 1}.md`, name: `周进展-${index + 1}.md` })), { path: "资料/归档/上周.md", name: "上周.md" }, { path: "项目说明.txt", name: "项目说明.txt" }]; }
  if (cmd === "orchestration_run_list") {
    const historical = { ...structuredClone(run), id: "RUN-20261127-0006", versionNo: 5, trigger: "manual", status: "succeeded", startedAt: Date.parse("2026-11-27T18:00:00+08:00"), endedAt: Date.parse("2026-11-27T18:03:10+08:00"), completed: 6, total: 6, tokens: 12600 };
    return (fullVisual ? [structuredClone(run), historical] : [structuredClone(run)]).filter(item => !args.status || args.status === item.status);
  }
  if (cmd === "orchestration_run_get") return structuredClone(run);
  if (cmd === "orchestration_run_now") { run = { ...run, status: "running", endedAt: null }; return structuredClone(run); }
  if (cmd === "orchestration_run_cancel") { run = { ...run, status: "stopping", reason: "正在停止执行进程" }; return structuredClone(run); }
  if (cmd === "orchestration_run_retry") { run = { ...run, status: "running", endedAt: null, history: [structuredClone(run.nodes[1])] }; run.nodes[1] = { ...run.nodes[1], id: "nr-summary-2", attempt: 2, status: "running" }; return structuredClone(run); }
  if (cmd === "orchestration_end_decide") { if (scenario === "end-error") throw "合成保存失败，请重试"; if (!args.reason?.trim()) throw "请填写确认理由"; const node = run.nodes.find(node => node.id === args.nodeRunId)!; if (node.status !== "waiting_human") throw "该节点已确认"; node.status = args.status; node.output = JSON.stringify({ humanDecision: { status: args.status, reason: args.reason, decidedBy: "local-user", decidedAt: now } }); run.status = args.status; run.completed = run.nodes.length; run.endedAt = now; return structuredClone(run); }
  if (cmd === "orchestration_artifacts") { if (scenario === "error") throw "无法读取草稿，请重试。"; if (scenario === "loading") return new Promise(() => {}); if (scenario === "empty") return []; return [{ runId: "fixture-run", nodeRunId: "nr-draft", path: query.get("visual") === "design" ? "流程草稿／周报-本次运行.md" : ".nestcraft/drafts/weekly-fixture.md", createdAt: query.get("visual") === "design" ? Date.parse("2026-12-01T18:03:00+08:00") : now, kind: "draft" }]; }
  if (cmd === "fs_read_file") return scenario === "scroll" ? "# 长正文草稿\n\n原件未覆盖。\n".repeat(60) : "# 隔离流程成果草稿\n\n原件未覆盖。";
  throw `隔离夹具未实现命令：${cmd}`;
};
(window as any).__TAURI_INTERNALS__ = { invoke, transformCallback: () => 1, unregisterCallback: () => undefined };
(window as any).__TAURI_EVENT_PLUGIN_INTERNALS__ = { unregisterListener: () => undefined };
installScrollbarReveal();
function WorkspaceFixture() {
  const { route, go } = useApp();
  useEffect(() => go({ page: "project", projectId: project.id, tab: project.kind === "work" ? "orchestration" : "tasks" }), [go]);
  return <ProjectWorkspace projectId={project.id} tab={route.page === "project" ? route.tab : "tasks"} visible />;
}
createRoot(document.getElementById("root")!).render(<AppProvider><ToastProvider>{query.get("view") === "workspace" ? <WorkspaceFixture /> : query.get("view") === "artifacts" ? <OrchestrationArtifacts project={project} active /> : <OrchestrationPanel project={project} />}</ToastProvider></AppProvider>);
