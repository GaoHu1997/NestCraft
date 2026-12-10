import React, { useEffect, useState } from "react";
import { createRoot } from "react-dom/client";
import * as api from "../src/api";
import { AppProvider, useApp } from "../src/store/app";
import { ToastProvider } from "../src/components/ui";
import { installScrollbarReveal } from "../src/components/scrollbar";
import { ProjectWorkspace } from "../src/modules/projects/Workspace";
import { RequirementFlowPicker } from "../src/modules/projects/RequirementFlowPicker";
import { generateRequirementFlow, requirementFlowActiveTasks, requirementFlowFailure, requirementScope, type RequirementScope } from "../src/modules/projects/requirement-orchestration";
import { requestLocate } from "../src/modules/locate";
import "../src/theme/tokens.css";
import "../src/theme/base.css";

const query = new URLSearchParams(location.search);
let mode = query.get("mode") ?? "success", version = "scope-v1", release: (() => void) | null = null, lost = false;
const theme = query.get("theme") ?? "light";
const project = { id: "cr143-f018-fixture", kind: "code", name: "预约服务", rootUri: "D:/isolated-cr143-f018", description: "合成界面与逻辑验证", tags: [] } as api.Project;
const makeNode = (entityId: string, kind: api.RequirementNode["kind"], parentId: string | null, title: string, children: api.RequirementNode[] = []): api.RequirementNode => ({ entityId, kind, parentId, title, children, status: "已就绪", owner: null, sourceUri: `docs/Plan/${entityId}.md` });
const story = makeNode("STORY-0104", "story", "FEAT-011", "取消预约与名额回补");
const feature = makeNode("FEAT-011", "feature", "EPIC-01", "预约主流程", [story]);
const epic = makeNode("EPIC-01", "epic", null, "可预约的社区活动", [feature]);
const extra = Array.from({ length: 36 }, (_, index) => makeNode(`STORY-EXTRA-${index}`, "story", "FEAT-011", `合成补充条目 ${index + 1}`));
const tree = [epic], all = [epic, feature, story];
const calls: Array<{ command: string; input: any }> = [];
const flow = { id: "generated-flow", projectId: project.id, scope: "code", direction: "forward", name: "取消预约与名额回补 · 编排", description: "依据当前选择生成，可继续修改。", revision: 1, enabled: false, publishedVersionId: null, versionNo: null, trigger: "manual", cron: null, nextRuns: [], lastStatus: null, lastStartedAt: null, updatedAt: 1796623200000, draftPlanHash: "fixture-plan", publishedPlanHash: null, publishedDefinition: null,
  definition: { schemaVersion: 1, direction: "forward", origin: "ai", nodes: [
    { id: "start", type: "start", title: "开始", x: 0, y: 0, config: { trigger: "manual", templateRef: "forward" } },
    { id: "work", type: "exec", title: "实现任务", x: 0, y: 100, config: { cli: "codex", providerId: "fixture", model: "fixture-model", permission: "default", prompt: "只实现取消预约与名额回补，保留原有行为并验证边界。", input: "当前用户故事", reference: "项目设计与约定", outputLabel: "实现记录" } },
    { id: "end", type: "end", title: "结束", x: 0, y: 200, config: { status: "succeeded" } },
  ], edges: [{ id: "a", source: "start", target: "work" }, { id: "b", source: "work", target: "end" }] },
};
let flows: any[] = [];
const historical = { id: "task-historical", projectId: project.id, batchId: "batch-legacy", storyId: story.entityId, featureId: feature.entityId, status: "succeeded", revision: 1, fencingToken: 1, currentAttemptId: null, activeKeyHeld: false, stopPending: false, finalBlocked: false, blockedReason: null };
const historicalRun = { id: "reverse-original", projectId: project.id, state: "completed", startedAt: 1796623100000, endedAt: 1796623120000, errorCode: null, draftId: null };
const models = [{ providerId: "fixture", providerName: "合成配置", protocol: "openai", modelRowId: "fixture-row", modelId: "fixture-model", displayName: "fixture-model", vision: false, efforts: {}, defaultEffort: null }];
const clis = ["codex", "claude"].map(id => ({ id, enabled: true, installState: "installed", path: "D:/isolated-fixture/cli.exe", package: "fixture" }));
const invoke = async (command: string, input: any = {}) => {
  calls.push({ command, input: structuredClone(input) });
  if (command === "get_theme") return theme;
  if (command === "list_projects") return [project];
  if (command === "read_requirements") return mode === "picker-long" ? [makeNode(epic.entityId, "epic", null, epic.title, [makeNode(feature.entityId, "feature", epic.entityId, feature.title, [story, ...extra])])] : tree;
  if (command === "read_requirement_sources") return { rootUri: project.rootUri, complete: true, sources: all.map(node => ({ sourceUri: node.sourceUri, node, documentHash: version, error: null, warning: null })), warnings: [] };
  if (command === "fs_list_tree" || command === "fs_list_dir") return [];
  if (command === "fs_read_file") return `# 当前目标\n\n${all.find(node => node.sourceUri === input.path)?.title ?? story.title}\n\n## 本次范围\n\n只处理当前选择，不扩大范围。\n\n## 验收要求\n\n正常、失败与重复请求均保持一致。\n\n${"输入资料与预期结果需保留来源。\n\n".repeat(60)}`;
  if (command === "requirement_orchestration_preview") {
    if (mode === "preview-failure") throw "REQUIREMENT_SOURCE_UNREADABLE：合成预检失败";
    if (mode === "strict-version" && input.scope.version && input.scope.version !== version) throw "REQUIREMENT_BASELINE_CHANGED：所选需求版本已变化";
    return { scopeHash: version, scopeVersion: version, title: all.find(node => node.entityId === input.scope.id)?.title ?? "所选范围", selectedStoryIds: [story.entityId], planningStoryIds: [story.entityId], eligibleStoryIds: mode === "planning-blocked" ? [] : [story.entityId], excluded: [], executionBlockers: mode === "planning-blocked" ? [{ storyId: story.entityId, reasons: ["缺少可执行设计场景"] }] : [] };
  }
  if (command === "requirement_orchestration_generate") {
    if (mode === "unavailable") throw "AI_PLAN_UNAVAILABLE：没有已配置规划模型";
    if (mode === "failure") throw "AI_PLAN_INVALID：合成模型输出无效";
    if (mode === "active") throw "REQUIREMENT_ACTIVE_TASK:task-historical";
    if (mode === "active-multiple") throw 'REQUIREMENT_ACTIVE_TASKS:["task-historical","task-second"]';
    if (mode === "baseline") throw "REQUIREMENT_BASELINE_CHANGED：合成版本已改变";
    if (mode === "slow") await new Promise<void>(resolve => { release = resolve; });
    flows = [{ ...structuredClone(flow), name: input.input.name }];
    if (mode === "lost" && !lost) { lost = true; throw "合成回执丢失"; }
    return { flowId: flow.id, scopeHash: input.input.expectedScopeHash, existing: lost, selectedStoryIds: [story.entityId], planningStoryIds: [story.entityId], eligibleStoryIds: mode === "planning-blocked" ? [] : [story.entityId], excluded: [], executionBlockers: mode === "planning-blocked" ? [{ storyId: story.entityId, reasons: ["缺少可执行设计场景"] }] : [] };
  }
  if (command === "model_candidates") return models;
  if (command === "sdk_cli_candidates") return clis;
  if (command === "orchestration_capabilities") return { authorized: true, root: project.rootUri, scope: "code", reasons: [], reviewClis: ["codex", "claude"], note: "合成配置" };
  if (command === "orchestration_flow_list") return structuredClone(flows);
  if (command === "orchestration_flow_get") return structuredClone(flows.find(item => item.id === input.flowId) ?? flow);
  if (command === "orchestration_flow_validate") return [];
  if (command === "orchestration_flow_save") { const saved = { ...flow, ...input.input, id: input.input.id ?? "blank-flow", revision: input.input.revision + 1 }; flows = [...flows.filter(item => item.id !== saved.id), saved]; return structuredClone(saved); }
  if (command === "orchestration_files") return [];
  if (command === "execution_forward_task_list") return mode === "history-long" ? Array.from({ length: 50 }, (_, index) => ({ ...historical, id: index ? `task-${index}` : historical.id, storyId: index ? `历史故事 ${index}` : story.entityId })) : [historical];
  if (command === "reverse_analysis_runs") return [historicalRun];
  if (command === "reverse_analysis_process") return { run: historicalRun, events: [{ sequence: 1, type: "completed", requestOrdinal: 1, attempt: 1, createdAt: historicalRun.startedAt, readBytes: 0, errorCode: null }], attempts: [], reads: [], plan: { target: { modelId: "历史模型", protocol: "openai" }, budget: { maxRounds: 1, maxToolCalls: 2, maxOutputTokens: 1000 }, scope: null } };
  if (command === "execution_worker_status") return { task: historical, worker: null, currentDelivery: { available: false } };
  if (command === "execution_task_package_preview") return { projectId: project.id, taskId: input.taskId, featureId: feature.entityId, taskRevision: 1, historyRevisions: [], currentRevision: null, displayedRevision: null, blockers: [], stories: [], packageState: "historical" };
  if (command === "execution_plan_task_status") return null;
  if (command === "execution_event_list" || command === "approval_pending" || command === "sync_batch_list") return [];
  if (command === "orchestration_run_list") return [];
  if (command.startsWith("plugin:event|")) return 1;
  throw `合成夹具未实现：${command}`;
};
(window as any).__TAURI_INTERNALS__ = { invoke, transformCallback: () => 1, unregisterCallback: () => undefined };
(window as any).__TAURI_EVENT_PLUGIN_INTERNALS__ = { unregisterListener: () => undefined };
(window as any).__cr143F018 = { calls, project, all, generate: generateRequirementFlow, requirementScope, requirementFlowFailure, requirementFlowActiveTasks, setMode: (value: string) => { mode = value; }, setVersion: (value: string) => { version = value; }, release: () => release?.(), locate: requestLocate, flows: () => flows };
installScrollbarReveal();
function WorkspaceFixture() {
  const { route, go } = useApp();
  useEffect(() => go({ page: "project", projectId: project.id, tab: query.get("tab") === "tasks" ? "tasks" : "requirements" }), [go]);
  return <ProjectWorkspace projectId={project.id} tab={route.page === "project" ? route.tab : "requirements"} visible />;
}
function PickerFixture() {
  const [value, setValue] = useState<RequirementScope | null>(null);
  return <div style={{ width: "min(500px, calc(100vw - 32px))", margin: "20px auto" }}><RequirementFlowPicker projectId={project.id} value={value} onChange={setValue} disabled={false} /><output>{JSON.stringify(value)}</output></div>;
}
createRoot(document.getElementById("root")!).render(<AppProvider><ToastProvider>{query.get("view") === "picker" ? <PickerFixture /> : <WorkspaceFixture />}</ToastProvider></AppProvider>);
