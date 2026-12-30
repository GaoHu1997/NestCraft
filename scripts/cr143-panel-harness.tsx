import { useState } from "react";
import { createRoot } from "react-dom/client";
import { AppProvider } from "@/store/app";
import { ToastProvider } from "@/components/ui";
import { installScrollbarReveal } from "@/components/scrollbar";
import { OrchestrationPanel } from "@/modules/orchestration/OrchestrationPanel";
import { TemplateDraftCard } from "@/modules/chat/TemplateDraftCard";
import type { FlowDefinition, FlowDetail, RunDetail, SaveFlowInput } from "@/modules/orchestration/types";
import type { ModelCandidate, Project, SdkState } from "@/api";
import "@/theme/tokens.css";
import "@/theme/base.css";
import "@/theme/workbench.css";
import "@/theme/icons.css";

const query = new URLSearchParams(location.search), theme = query.get("theme") ?? "light", scene = query.get("scene") ?? "edit";
const refactorFixture = query.get("cr214") === "1";
const cr213Fixture = query.get("cr213") === "1";
const fixtureWindow = window as any;
const projectId = "cr143-panel-project";
const time = Date.UTC(2026, 11, 7, 10, 5, 13);
const models: ModelCandidate[] = [["openai", "GPT-5.2 Codex"], ["openai", "GPT-5.2"], ["anthropic", "Claude Sonnet 4.5"], ["anthropic", "Claude Opus 4.5"], ["openai", "Grok Code"]].map(([protocol, modelId]) => ({ providerId: protocol, providerName: "示例供应商", protocol, modelId, modelRowId: modelId, displayName: modelId, vision: false, defaultEffort: "", efforts: { low: "low", medium: "medium", high: "high" }, contextWindow: 128000, maxTokens: 8192 }));
const clis: SdkState[] = ["claude", "codex", "grok"].map(id => ({ id, package: "合成目录", enabled: true, installState: "installed", version: "fixture", path: null }));
const planPermission = (name = "规划模式") => ({ id: "plan", name, description: "只读执行边界，不落盘修改。" });
const cr214Executors = [
  { id: "claude", displayName: "Claude", available: true, reason: null, models: models.filter(model => model.protocol === "anthropic"), permissions: [{ id: "default", name: "默认模式", description: "默认" }, planPermission(), { id: "agent", name: "代理模式", description: "写入" }], defaultPermission: "agent" },
  { id: "codex", displayName: "Codex", available: true, reason: null, models: models.filter(model => model.protocol === "openai").slice(0, 2), permissions: [{ id: "default", name: "默认模式", description: "默认" }, planPermission(), { id: "agent", name: "代理模式", description: "写入" }], defaultPermission: "agent" },
  { id: "mimo", displayName: "MiMo", available: true, reason: null, models: models.filter(model => model.protocol === "openai").slice(2), permissions: [{ id: "default", name: "默认模式", description: "逐次审批" }], defaultPermission: "default" },
];
const calls: Array<{ command: string; args: any }> = [];
let flows: FlowDetail[] = [];
let failSave = scene === "save-error", failStart = false, saveDelay = 0, listDelay = scene === "focus-race" ? 650 : 0;
let startDelay = 0, generationFailure = scene === "generation-error", detailFailures = 0;
/* CR-227：节点输出按需读取的隔离替身控制（延迟/失败次数）。 */
let nodeDetailDelay = Number(query.get("nodeDetailDelay") ?? 0), nodeDetailFail = Number(query.get("nodeDetailFail") ?? 0);
let runGetDelay = Number(query.get("runGetDelay") ?? 0), runGetFail = Number(query.get("runGetFail") ?? 0);
let generationError = "隔离夹具：规划能力暂不可用";
const wait = (milliseconds: number) => new Promise(resolve => setTimeout(resolve, milliseconds));

function fromDesign(task: any, index: number): FlowDetail {
  const kinds: Record<string, string> = { execution: "exec", decision: "branch", merge: "join" };
  const definition = {
    schemaVersion: 1, direction: task.template === "reverse" ? "reverse" : "forward", origin: "manual",
    nodes: task.nodes.map((node: any) => ({ id: node.id, type: kinds[node.kind] ?? node.kind, title: node.title, x: 0, y: 0, config: {
      ...(node.kind === "start" ? { trigger: task.schedule.mode, cron: "0 9 * * 1,2,3,4,5", timezone: task.schedule.timezone, templateRef: task.template, schedule: { version: 1, ...task.schedule }, catchUp: "skip", overlap: "skip", maxRunMinutes: 120, parallelism: 2 } : {}),
      source: node.kind === "decision" ? "review" : undefined, expression: 'verdict == "pass"', maxReturns: node.maxReturns,
      cli: node.cli?.toLowerCase(), providerId: node.cli === "Claude" ? "anthropic" : "openai", model: node.model,
      effort: "", permission: "plan", prompt: node.prompt, input: node.input, reference: node.reference, outputLabel: node.output,
      members: node.reviewers?.map((member: any, position: number) => ({ id: `member-${position}`, cli: member.cli.toLowerCase(), providerId: member.cli === "Claude" ? "anthropic" : "openai", model: member.model, effort: "", role: member.prompt })), inputFiles: [],
    } })),
    edges: task.edges.map((edge: any, position: number) => ({ id: `edge-${position}`, from: edge.from, to: edge.to, kind: edge.type === "return" ? "return" : undefined, condition: edge.type === "return" ? "false" : task.nodes.find((node: any) => node.id === edge.from)?.kind === "decision" ? "true" : null })),
  } as FlowDefinition;
  return { id: `panel-flow-${index + 1}`, projectId, scope: "code", name: task.name, description: task.description, definition, direction: definition.direction ?? "forward", enabled: task.enabled, revision: task.revision, publishedVersionId: null, publishedDefinition: null, versionNo: null, draftPlanHash: "fixture", publishedPlanHash: null, trigger: task.schedule.mode, cron: null, nextRuns: [], lastStartedAt: null, lastStatus: null, updatedAt: time };
}
flows = (fixtureWindow.__CR143_DESIGN_TASKS__ ?? []).map(fromDesign);
type FixtureTemplate = { id: string; scope: "project" | "global"; projectId: string | null; name: string; description: string; direction: string; nodeCount: number; steps: string[]; createdAt: number; updatedAt: number; definition: FlowDefinition };
let templates: FixtureTemplate[] = [];
let runFixtures: RunDetail[] = [];
const templateSummary = (item: FixtureTemplate) => { const { definition: _definition, ...summary } = item; return summary; };
let draftPreview: any = null;
if (cr213Fixture && flows[0]) {
  const templateDefinition = structuredClone(flows[0].definition);
  const templateSteps = templateDefinition.nodes.filter(node => !["start", "end"].includes(node.type)).map(node => node.title);
  templates = [
    { id: "tpl-project-1", scope: "project", projectId, name: "需求交付七步", description: "项目模板：从需求理解到评审收口。", direction: "forward", nodeCount: templateDefinition.nodes.length, steps: templateSteps, createdAt: time, updatedAt: time, definition: templateDefinition },
    { id: "tpl-global-1", scope: "global", projectId: null, name: "跨项目接入检查", description: "全局模板：任一项目可管理同一份。", direction: "forward", nodeCount: templateDefinition.nodes.length, steps: templateSteps, createdAt: time, updatedAt: time, definition: structuredClone(templateDefinition) },
  ];
  const scope = query.get("scope") === "global" ? "global" : "project";
  draftPreview = {
    kind: "orchestration_template_preview", previewHash: "preview-hash-1", name: "AI 交付模板", scope,
    description: "由 AI 根据描述起草：收集、实现、评审。", steps: ["收集输入与约束", "实现任务", "评审结果", "汇总输出与未解决项"],
    definition: structuredClone(flows[0].definition), warnings: ["评审节点尚未配置评审 CLI；套用模板后请补全评审成员。"],
    scopeNotice: scope === "global" ? "保存为全局模板后，其他项目也可见、可用，有权限者可管理；只包含通用配置。" : "保存为项目模板后，仅当前项目可见、可用。",
  };
}
if (scene.startsWith("requirement-")) {
  const blockers = scene === "requirement-ready" ? [] : [{ storyId: "STORY-0104", title: "取消预约与名额回补", reasons: ["缺少可执行场景与界面设计，补齐后才能运行。"] }];
  const source = { schemaVersion: 2, scope: { kind: "feature", id: "FEAT-011", name: "预约主流程" }, storyIds: ["STORY-0104"], planningStoryIds: ["STORY-0104"], eligibleStoryIds: blockers.length ? [] : ["STORY-0104"], executionBlockers: blockers, excluded: [] };
  flows[0] = { ...structuredClone(flows[0]), name: "预约主流程 · 编排", description: "依据「预约主流程」生成，可继续调整流程。" };
  flows[0].definition.nodes.find(node => node.type === "start")!.config.requirementSource = source;
  if (scene === "requirement-long") source.executionBlockers = Array.from({ length: 35 }, (_, index) => ({ storyId: `STORY-${index + 1}`, title: `规划成员 ${index + 1}`, reasons: ["缺少可执行场景与界面设计，补齐后才能运行。"] }));
}
if (scene === "empty") flows = [];
const detached = flows[1] ? { ...structuredClone(flows[1]), id: "panel-generated", name: "刚生成的流程" } : undefined;
if (scene === "focus-race" && detached) flows.push(detached);
if (query.get("runs") === "1" && flows[0]) {
  const baseFlow = flows[0], baseDefinition = structuredClone(baseFlow.definition);
  const makeRun = (id: string, status: string, startedAt: number, endedAt: number | null, versionNo: number, trigger: string, completed: number, total: number, failedNodeId?: string) => {
    const failing = failedNodeId ? baseDefinition.nodes.findIndex(node => node.id === failedNodeId) : -1;
    const nodes = baseDefinition.nodes.map((node: any, index: number) => {
      let nodeStatus = "succeeded";
      if (status === "running") nodeStatus = index < 2 ? "succeeded" : index === 2 ? "running" : "pending";
      else if (status === "failed" && failedNodeId) nodeStatus = node.id === failedNodeId ? "failed" : index < failing ? "succeeded" : "skipped";
      else if (status === "cancelled") nodeStatus = index < 2 ? "succeeded" : "cancelled";
      return { id: `${id}-${node.id}`, nodeId: node.id, title: node.title, type: node.type, status: nodeStatus, attempt: 1, reason: nodeStatus === "failed" ? "隔离夹具：CLI 连接中断" : null, failureClass: nodeStatus === "failed" ? "exec_failed" : null, startedAt, endedAt: nodeStatus === "pending" || nodeStatus === "running" ? null : endedAt, executionTaskId: null, executionAttemptId: null, output: nodeStatus === "succeeded" ? `隔离夹具：${node.title} 输出正文` : nodeStatus === "failed" ? "隔离夹具：失败节点输出" : null, input: nodeStatus === "succeeded" ? `隔离夹具：${node.title} 输入正文` : null, consumed: nodeStatus === "succeeded" ? [{ nodeId: node.id, attempt: 1, path: `docs/${node.title}.md` }] : [], usage: {}, config: structuredClone(node.config), artifact: nodeStatus === "succeeded" ? { kind: "draft", name: `${node.title}.md`, path: `docs/${node.title}.md`, createdAt: startedAt } : null, review: null };
    });
    return { id, projectId, flowId: baseFlow.id, name: baseFlow.name, versionId: `ver-${id}`, versionNo, trigger, status, completionLevel: "complete", plannedAt: null, startedAt, endedAt, createdAt: startedAt, reason: status === "failed" ? "节点执行失败，下游已停止。点击失败节点查看原因。" : null, completed, total, tokens: null, cost: null, definition: structuredClone(baseDefinition), nodes, history: [], events: [], edges: {} } as unknown as RunDetail;
  };
  const failedNodeId = baseFlow.definition.nodes.find(node => node.type === "exec")?.id;
  const total = baseDefinition.nodes.length;
  runFixtures = [
    makeRun("run-latest", "running", time - 60000, null, 2, "manual", 2, total),
    makeRun("run-failed", "failed", time - 3600000, time - 3540000, 2, "manual", 1, total, failedNodeId),
    makeRun("run-success", "succeeded", time - 7200000, time - 7100000, 2, "cron", total, total),
    makeRun("run-cancelled", "cancelled", time - 10800000, time - 10770000, 1, "manual", 2, total),
    makeRun("run-success-older", "succeeded", time - 14400000, time - 14300000, 1, "manual", total, total),
    makeRun("run-failed-older", "failed", time - 18000000, time - 17970000, 1, "manual", 1, total, failedNodeId),
  ];
  baseFlow.lastStatus = "running"; baseFlow.lastStartedAt = time - 60000;
}
const invoke = async (command: string, args: any = {}) => {
  calls.push({ command, args: structuredClone(args) });
  if (command.startsWith("plugin:event|")) return 1;
  if (command === "get_theme") return theme;
  if (command === "model_candidates") return models;
  if (command === "sdk_cli_candidates") return clis;
  if (command === "orchestration_capabilities") return { authorized: true, root: "D:/isolated/cr143", scope: "code", reasons: [], reviewClis: ["claude", "codex"], note: "", ...(refactorFixture ? { executors: cr214Executors } : {}) };
  if (command === "orchestration_template_seed_defaults") {
    if (fixtureWindow.__CR220_TEMPLATE_SEEDED__) return false;
    for (const item of (args.defaults ?? []) as any[]) {
      if (templates.some(template => template.id === item.key || (template.scope === "global" && template.name === item.name))) continue;
      const definition = structuredClone(item.definition) as FlowDefinition;
      const steps = definition.nodes.filter(node => !["start", "end"].includes(node.type)).map(node => node.title);
      templates.push({ id: item.key, scope: "global", projectId: null, name: item.name, description: item.description ?? "", direction: definition.direction ?? "forward", nodeCount: definition.nodes.length, steps, createdAt: time, updatedAt: time, definition });
    }
    fixtureWindow.__CR220_TEMPLATE_SEEDED__ = true;
    return true;
  }
  if (command === "orchestration_template_list") return cr213Fixture || fixtureWindow.__CR220_TEMPLATE_SEEDED__ ? structuredClone(templates.map(templateSummary)) : [];
  if (command === "orchestration_template_get") {
    const found = templates.find(item => item.id === args.templateId && (item.scope === "global" || item.projectId === args.projectId));
    if (!found) throw new Error("隔离夹具：模板不存在或不属于当前项目");
    return structuredClone(found);
  }
  if (command === "orchestration_template_save") {
    const input = args.input as any;
    const existing = input.id ? templates.find(item => item.id === input.id) : undefined;
    if (input.id && !existing) throw new Error("隔离夹具：模板不存在");
    if (existing && existing.scope !== input.scope) throw new Error("模板适用范围创建后不可更改，请另存为新模板。");
    if (templates.some(item => item.id !== input.id && item.name === input.name.trim() && item.scope === input.scope && (input.scope === "global" || item.projectId === input.projectId))) throw new Error(`${input.scope === "global" ? "全局模板" : "项目模板"}中已存在同名模板「${input.name.trim()}」`);
    const definition = structuredClone(input.definition ?? existing?.definition);
    const steps = definition.nodes.filter((node: any) => !["start", "end"].includes(node.type)).map((node: any) => node.title);
    const saved: FixtureTemplate = { id: input.id ?? `tpl-created-${templates.length + 1}`, scope: input.scope, projectId: input.scope === "project" ? input.projectId : null, name: input.name.trim(), description: input.description ?? "", direction: definition.direction ?? "forward", nodeCount: definition.nodes.length, steps, createdAt: existing?.createdAt ?? time, updatedAt: time, definition };
    templates = existing ? templates.map(item => item.id === saved.id ? saved : item) : [...templates, saved];
    return structuredClone(saved);
  }
  if (command === "orchestration_template_delete") {
    const found = templates.find(item => item.id === args.templateId);
    if (!found) throw new Error("隔离夹具：模板不存在");
    if (flows.some(flow => (flow as any).templateId === args.templateId && (flow.enabled || flow.lastStatus === "running"))) throw new Error("任务正在运行或已启用定时，请先停止并关闭定时后再删除模板。");
    templates = templates.filter(item => item.id !== args.templateId);
    return null;
  }
  if (command === "orchestration_template_confirm_preview") {
    const input = args.input as any;
    if (input.previewHash !== "preview-hash-1") throw new Error("预览内容已变化，请重新生成预览后再确认保存。");
    const definition = structuredClone(input.payload.definition);
    const steps = input.payload.steps as string[];
    const saved: FixtureTemplate = { id: `tpl-ai-${templates.length + 1}`, scope: input.payload.scope, projectId: input.payload.scope === "project" ? (input.projectId ?? projectId) : null, name: input.payload.name, description: input.payload.description, direction: definition.direction ?? "forward", nodeCount: definition.nodes.length, steps, createdAt: time, updatedAt: time, definition };
    templates = [...templates, saved];
    return structuredClone(saved);
  }
  if (command === "orchestration_flow_create_from_template") {
    const input = args.input as any;
    const tpl = templates.find(item => item.id === input.templateId && (item.scope === "global" || item.projectId === input.projectId));
    if (!tpl) throw new Error("模板不存在或不属于当前项目");
    if (flows.some(flow => flow.name === input.name.trim())) throw new Error("已有同名任务，请更换任务名称。");
    const created: FlowDetail = { ...structuredClone(flows[0]), id: `flow-from-template-${flows.length + 1}`, projectId: input.projectId, scope: input.scope, name: input.name.trim(), description: tpl.description, definition: structuredClone(tpl.definition), direction: tpl.direction ?? "forward", enabled: false, revision: 1, publishedVersionId: null, publishedDefinition: null, versionNo: null, lastStatus: null, lastStartedAt: null, updatedAt: time, ...( { templateId: tpl.id } as any) };
    flows = [created, ...flows];
    return structuredClone(created);
  }
  if (command === "orchestration_flow_duplicate") {
    const source = flows.find(flow => flow.id === args.flowId && flow.projectId === args.projectId);
    if (!source) throw new Error("隔离夹具：任务不存在");
    let name = `${source.name} 副本`; let index = 2;
    while (flows.some(flow => flow.name === name)) name = `${source.name} 副本 ${index++}`;
    const duplicated: FlowDetail = { ...structuredClone(source), id: `flow-copy-${flows.length + 1}`, name, enabled: false, revision: 1, publishedVersionId: null, publishedDefinition: null, versionNo: null, lastStatus: null, lastStartedAt: null, updatedAt: time };
    flows = [duplicated, ...flows];
    return structuredClone(duplicated);
  }
  if (command === "orchestration_flow_delete") {
    const flow = flows.find(item => item.id === args.flowId && item.projectId === args.projectId);
    if (!flow) throw new Error("隔离夹具：任务不存在");
    if (flow.enabled) throw new Error("任务已启用定时，请先暂停定时后再删除。");
    if (flow.lastStatus === "running") throw new Error("任务正在运行（running），请先停止后再删除。");
    flows = flows.filter(item => item.id !== args.flowId);
    return null;
  }
  if (command === "orchestration_flow_list") {
    if (scene === "loading") return new Promise(() => {});
    if (scene === "error") throw new Error("隔离夹具：任务读取失败");
    const result = structuredClone(flows.filter(flow => flow.projectId === args.projectId && !(scene === "focus-race" && flow.id === "panel-generated")));
    if (listDelay) await wait(listDelay);
    return result;
  }
  if (command === "orchestration_flow_get") {
    if (detailFailures-- > 0) throw new Error("隔离夹具：详情读取失败");
    const flow = flows.find(item => item.id === args.flowId && item.projectId === args.projectId);
    if (!flow) throw new Error("隔离夹具：流程不存在");
    return structuredClone(flow);
  }
  if (command === "orchestration_flow_save") {
    const input = args.input as SaveFlowInput;
    if (saveDelay) await wait(saveDelay);
    if (failSave) throw new Error("隔离夹具：保存失败，草稿尚未写入");
    const existing = flows.find(flow => flow.id === input.id);
    if (existing && existing.revision !== input.revision) throw new Error("REVISION_CONFLICT：隔离夹具拒绝过期草稿");
    const start = input.definition.nodes.find(node => node.type === "start");
    const saved: FlowDetail = { ...(existing ?? flows[0]), ...structuredClone(input), id: input.id ?? `created-${flows.length + 1}`, revision: (existing?.revision ?? 0) + 1, enabled: false, nextRuns: [], trigger: String(start?.config.trigger ?? "manual"), direction: input.definition.direction ?? "forward", publishedDefinition: null, draftPlanHash: "fixture", publishedPlanHash: null, publishedVersionId: null, versionNo: null, lastStatus: null, lastStartedAt: null, cron: null, updatedAt: time };
    flows = [saved, ...flows.filter(flow => flow.id !== saved.id)];
    return structuredClone(saved);
  }
  if (command === "orchestration_flow_validate") {
    return args.definition.nodes.filter((node: any) => node.type === "exec" && !node.config.prompt?.trim()).map((node: any) => ({ code: "prompt", message: "请填写节点提示词。", focus: node.id }));
  }
  if (command === "orchestration_start") {
    if (startDelay) await wait(startDelay);
    if (failStart) throw new Error("隔离夹具：启动响应中断，可重试相同请求");
    const flow = flows.find(item => item.id === args.flowId && item.projectId === args.projectId)!;
    if (query.get("runs") === "1") {
      const id = `fixture-run-${runFixtures.length + 1}`, startedAt = time + runFixtures.length * 1000 + 1000;
      const definition = structuredClone(flow.definition);
      const nodes = definition.nodes.map((node: any, index: number) => ({ id: `${id}-${node.id}`, nodeId: node.id, title: node.title, type: node.type, status: index < 2 ? "succeeded" : index === 2 ? "running" : "pending", attempt: 1, reason: null, failureClass: null, startedAt: index < 3 ? startedAt : null, endedAt: index < 2 ? startedAt : null, executionTaskId: null, executionAttemptId: null, output: null, input: null, consumed: [], usage: {}, config: structuredClone(node.config), artifact: null, review: null }));
      const created: any = { id, projectId: args.projectId, flowId: flow.id, name: flow.name, versionId: `ver-${id}`, versionNo: 1, trigger: "manual", status: "running", completionLevel: "complete", plannedAt: null, startedAt, endedAt: null, createdAt: startedAt, reason: null, completed: 2, total: definition.nodes.length, tokens: null, cost: null, definition, nodes, history: [], events: [], edges: {} };
      runFixtures.unshift(created);
      flow.lastStatus = "running"; flow.lastStartedAt = startedAt;
      return structuredClone(created);
    }
    return { id: "fixture-run-1", projectId: args.projectId, flowId: flow.id, name: flow.name, definition: structuredClone(flow.definition), versionNo: 1, status: "running", nodes: [], history: [], events: [], edges: {}, trigger: "manual", startedAt: time, createdAt: time };
  }
  if (command === "orchestration_schedule_current") {
    const flow = flows.find(item => item.id === args.flowId)!;
    flow.enabled = args.enabled; flow.publishedDefinition = structuredClone(flow.definition); flow.publishedVersionId = "fixture-version";
    return structuredClone(flow);
  }
  if (command === "orchestration_files") return Array.from({ length: 50 }, (_, index) => ({ name: `资料-${index + 1}.md`, path: `docs/资料-${index + 1}.md` }));
  if (command === "orchestration_cron_preview") return { times: fixtureWindow.__CR143_PREVIEW_TIMES__ ?? [0, 1, 2, 3, 4].map(offset => time + (offset + 1) * 86400000), timezone: args.timezone ?? "Asia/Shanghai", note: "隔离合成预览" };
  if (command === "orchestration_run_list") {
    if (query.get("runs") !== "1") return [];
    return structuredClone(runFixtures.filter(run => !args.flowId || run.flowId === args.flowId).map(run => { const { definition: _definition, nodes: _nodes, history: _history, events: _events, edges: _edges, ...summary } = run as any; return summary; }));
  }
  if (command === "orchestration_run_get") {
    if (query.get("runs") !== "1") throw new Error("隔离夹具未创建实际执行记录");
    const found = runFixtures.find(run => run.id === args.runId && run.projectId === args.projectId);
    if (!found) throw new Error("隔离夹具：运行不存在或不属于当前项目");
    if (runGetDelay) await wait(runGetDelay);
    if (runGetFail > 0) { runGetFail--; throw new Error("隔离夹具：运行详情读取失败"); }
    const detail: any = structuredClone(found);
    if (args.view === "light") {
      const strip = (node: any) => ({ ...node, output: null, input: null, artifact: null, review: null });
      detail.nodes = detail.nodes.map(strip);
      detail.history = detail.history.map(strip);
      detail.events = [];
    }
    return detail;
  }
  if (command === "orchestration_run_node_get") {
    if (query.get("runs") !== "1") throw new Error("隔离夹具未创建实际执行记录");
    const found = runFixtures.find(run => run.id === args.runId && run.projectId === args.projectId);
    if (!found) throw new Error("隔离夹具：运行不存在或不属于当前项目");
    if (nodeDetailDelay) await wait(nodeDetailDelay);
    if (nodeDetailFail > 0) { nodeDetailFail--; throw new Error("隔离夹具：节点输出读取失败"); }
    const node = [...found.nodes, ...found.history].find(item => item.id === args.nodeRunId);
    if (!node) throw new Error("节点尝试不存在或不属于当前运行");
    return structuredClone(node);
  }
  if (command === "orchestration_node_messages") return [];
  if (command === "orchestration_tool_approvals") return [];
  throw new Error(`隔离夹具未开放命令：${command}`);
};
fixtureWindow.__TAURI_INTERNALS__ = { invoke, transformCallback: () => 1, unregisterCallback: () => undefined, convertFileSrc: (path: string) => path };
fixtureWindow.__TAURI_EVENT_PLUGIN_INTERNALS__ = { unregisterListener: () => undefined };
installScrollbarReveal();

const project: Project = { id: projectId, name: "预约服务", kind: "code", rootUri: "D:/isolated/cr143", icon: null, iconColor: null, createdAt: time, updatedAt: time, owner: "", description: "", tags: [], storyTotal: 0, storyDone: 0, runningCount: 0 };
const scopes = [{ kind: "epic", id: "EPIC-01", name: "可预约的社区活动" }, { kind: "feature", id: "FEAT-011", name: "预约主流程" }, { kind: "story", id: "STORY-0104", name: "取消预约与名额回补" }] as const;
function Picker({ value, onChange, disabled }: any) {
  const [kind, setKind] = useState(value?.kind ?? "feature");
  return <div className="requirement-flow-picker"><div className="requirement-flow-fields"><label>层级<select aria-label="需求层级" value={kind} disabled={disabled} onChange={event => { setKind(event.target.value); onChange(null); }}><option value="epic">史诗</option><option value="feature">特性</option><option value="story">用户故事</option></select></label><label>范围（可选）<select aria-label="关联需求" value={value?.id ?? ""} disabled={disabled} onChange={event => { const scope = scopes.find(scope => scope.id === event.target.value); onChange(scope ? { ...scope, version: "fixture-old-version" } : null); }}><option value="">暂不关联</option>{scopes.filter(scope => scope.kind === kind).map(scope => <option key={scope.id} value={scope.id}>{scope.name}</option>)}</select></label></div></div>;
}
function Fixture() {
  const [runFocus, setRunFocus] = useState<any>(scene === "focus-race" ? { flowId: "panel-generated" } : null);
  const [legacyFocus, setLegacyFocus] = useState<string | null>(null);
  const [legacyFocusNonce, setLegacyFocusNonce] = useState(0);
  const [currentProject, setProject] = useState(project);
  const [revision, setRevision] = useState(0);
  fixtureWindow.CR143Panel = { calls, flows: () => structuredClone(flows), status: (id: string, status: string) => { const flow = flows.find(item => item.id === id); if (flow) flow.lastStatus = status; }, focus: setRunFocus, legacyFocus: (id: string, repeat = false) => { setLegacyFocus(id); if (repeat) setLegacyFocusNonce(value => value + 1); }, rerender: () => { setRunFocus((focus: any) => focus ? { ...focus } : null); setRevision(value => value + 1); }, switchProject: (id: string) => setProject({ ...project, id }), options: (value: any) => { if (value.failSave !== undefined) failSave = value.failSave; if (value.saveDelay !== undefined) saveDelay = value.saveDelay; if (value.failStart !== undefined) failStart = value.failStart; if (value.startDelay !== undefined) startDelay = value.startDelay; if (value.listDelay !== undefined) listDelay = value.listDelay; if (value.detailFailures !== undefined) detailFailures = value.detailFailures; if (value.nodeDetailDelay !== undefined) nodeDetailDelay = value.nodeDetailDelay; if (value.nodeDetailFail !== undefined) nodeDetailFail = value.nodeDetailFail; if (value.runGetDelay !== undefined) runGetDelay = value.runGetDelay; if (value.runGetFail !== undefined) runGetFail = value.runGetFail; generationFailure = value.generationFailure ?? generationFailure; generationError = value.generationError ?? generationError; }, add: (count: number) => { flows.push(...Array.from({ length: count }, (_, index) => ({ ...structuredClone(flows[0]), id: `extra-${revision}-${index}`, name: `合成任务 ${index + 1}` }))); } };
  fixtureWindow.CR213Panel = { templates: () => structuredClone(templates), setFlowEnabled: (id: string, enabled: boolean) => { const flow = flows.find(item => item.id === id); if (flow) flow.enabled = enabled; }, setFlowStatus: (id: string, status: string) => { const flow = flows.find(item => item.id === id); if (flow) flow.lastStatus = status; } };
  if (query.get("draft") === "1" && draftPreview) return <><header className="fixture-appbar"><span className="fixture-brand"><b>栖造</b></span><span className="fixture-project">预约服务</span></header><div className="fixture-body" style={{ padding: 24, overflow: "auto" }}><TemplateDraftCard preview={draftPreview} projectId={projectId} /></div></>;
  return <><header className="fixture-appbar"><span className="fixture-brand"><img src="/docs/UI/brand-assets-v2/favicon.png" alt="" /><b>栖造</b></span><span className="fixture-project">预约服务</span><nav><button>需求</button><button className="on">任务</button></nav><span style={{ flex: 1 }} /><small>组件验证 · 合成样例</small><button className="fixture-theme" aria-label="主题">◐</button></header><div className="fixture-body"><OrchestrationPanel project={currentProject} runFocus={runFocus} legacyFocus={legacyFocus} legacyFocusNonce={legacyFocusNonce} requirementAdapter={{ Picker, generate: async input => { calls.push({ command: "fixture_requirement_generate", args: structuredClone(input) }); if (generationFailure) throw new Error(generationError); if (!detached) throw new Error("隔离夹具无设计任务"); flows.push(detached); return { flowId: detached.id }; } }} legacyItems={scene === "legacy" ? [{ id: "legacy-1", name: "历史派发记录", status: "succeeded" }] : []} legacyDetail={id => id === "legacy-1" ? <article data-legacy={id}>历史记录只读内容，保留原始尝试与来源。</article> : null} /></div></>;
}
createRoot(document.getElementById("root")!).render(<AppProvider><ToastProvider><Fixture /></ToastProvider></AppProvider>);
