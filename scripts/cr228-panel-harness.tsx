import { useState } from "react";
import { createRoot } from "react-dom/client";
import { AppProvider } from "@/store/app";
import { ToastProvider } from "@/components/ui";
import { installScrollbarReveal } from "@/components/scrollbar";
import { OrchestrationPanel } from "@/modules/orchestration/OrchestrationPanel";
import { RunView } from "@/modules/orchestration/RunView";
import { flowTemplate } from "@/modules/orchestration/templates";
import type { FlowDefinition, FlowDetail, OrchestrationExecutor, OrchestrationTemplateDetail, RunDetail } from "@/modules/orchestration/types";
import type { ModelCandidate, Project } from "@/api";
import "@/theme/tokens.css";
import "@/theme/base.css";
import "@/theme/workbench.css";
import "@/theme/icons.css";

const host = window as any, query = new URLSearchParams(location.search), theme = query.get("theme") ?? "light";
const projectId = "cr228-isolated-project", time = Date.UTC(2026, 11, 30, 10);
const clone = <T,>(value: T): T => structuredClone(value);
const models = ["Claude Sonnet 4.5", "GPT-5.2 Codex"].map((modelId, index) => ({ providerId: index ? "openai" : "anthropic", providerName: "合成供应商", protocol: index ? "openai" : "anthropic", modelId, modelRowId: modelId, displayName: modelId, vision: false, defaultEffort: "", efforts: { low: "low", medium: "medium", high: "high" }, contextWindow: 128000, maxTokens: 8192 })) as ModelCandidate[];
const executors: OrchestrationExecutor[] = models.map((model, index) => ({ id: index ? "codex" : "claude", displayName: index ? "Codex" : "Claude", available: true, reason: null, models: [model], permissions: [{ id: "plan", name: "规划模式", description: "只读" }, { id: "agent", name: "代理模式", description: "写入" }], defaultPermission: "agent" }));
const calls: Array<{ command: string; args: any }> = [];
const options = { getDelay: 0, getFail: 0, getDeny: false, templateSaveDelay: 0, templateSaveFail: 0, nodeDelay: 0, nodeFail: 0, failNodeId: "", runKind: query.get("receipt") ?? "generated" };
const wait = (ms: number) => new Promise(resolve => setTimeout(resolve, ms));
function fromDesign(task: any): FlowDefinition {
  const kinds: Record<string, string> = { execution: "exec", decision: "branch", merge: "join" };
  return { schemaVersion: 1, direction: "forward", origin: "manual", nodes: task.nodes.map((node: any) => ({ id: node.id, type: kinds[node.kind] ?? node.kind, title: node.title, x: 0, y: 0, config: {
    ...(node.kind === "start" ? { templateRef: "refactor-assessment", templateId: "refactor-assessment@1", templateVersion: 1, trigger: "manual", parallelism: 2 } : {}),
    ...(node.kind === "decision" ? { source: "review", expression: 'verdict == "pass"', maxReturns: 2, onReturnLimit: "continue" } : {}),
    cli: node.cli?.toLowerCase(), providerId: node.cli === "Claude" ? "anthropic" : "openai", model: node.model, effort: "", permission: "plan", sourceScope: "project-source", readOnlyAnalysis: true, outputDraft: false, retries: 0,
    prompt: node.prompt, input: node.input, reference: node.reference, outputLabel: node.output, inputFiles: [],
    ...(node.reviewers ? { members: node.reviewers.map((member: any, index: number) => ({ id: `member-${index}`, cli: member.cli.toLowerCase(), providerId: member.cli === "Claude" ? "anthropic" : "openai", model: member.model, permission: "plan", effort: "", role: member.prompt })) } : {}),
    ...(node.deliverables ? { deliverables: clone(node.deliverables) } : {}),
  } })), edges: task.edges.map((edge: any, index: number) => ({ id: `edge-${index}`, from: edge.from, to: edge.to, kind: edge.type === "return" ? "return" : undefined, condition: edge.type === "return" ? "false" : task.nodes.find((node: any) => node.id === edge.from)?.kind === "decision" ? "true" : null })) } as FlowDefinition;
}
const designTask = (host.__CR143_DESIGN_TASKS__ ?? []).find((task: any) => task.template === "refactor-assessment");
const definition = designTask ? fromDesign(designTask) : flowTemplate("refactor-assessment", [], [], [], executors);
const report = definition.nodes.find(node => node.id === "report")!;
report.config.deliverables = [{ name: "重构设计输入报告", type: "报告", storage: "session", location: "本次运行 → 重构设计输入报告 → 输出结果", purpose: "final", required: true }];
const makeTemplate = (id: string, scope: "global" | "project", name: string): OrchestrationTemplateDetail => ({ id, scope, projectId: scope === "project" ? projectId : null, name, description: designTask?.description ?? "只读分析重大问题，形成重构设计输入。", direction: "forward", nodeCount: definition.nodes.length, steps: definition.nodes.filter(node => !["start", "end"].includes(node.type)).map(node => node.title), createdAt: time, updatedAt: time, definition: clone(definition) });
let templates = [makeTemplate("refactor-assessment", "global", "重构前重大问题分析"), makeTemplate("project-template", "project", "项目分析模板")];
const flow: FlowDetail = { id: "cr228-existing-task", projectId, scope: "code", name: "已有分析任务", description: "保存模板不会回写此任务", revision: 1, enabled: false, publishedVersionId: null, versionNo: null, trigger: "manual", cron: null, nextRuns: [], lastStatus: null, lastStartedAt: null, updatedAt: time, direction: "forward", definition: clone(definition), publishedDefinition: null, draftPlanHash: "fixture", publishedPlanHash: null };
let flows = [flow];
function makeRun(): RunDetail {
  const def = clone(definition);
  const producer = def.nodes.find(node => node.id === "report")!;
  const rows: any[] = clone(producer.config.deliverables as any[]);
  if (options.runKind !== "session" && options.runKind !== "empty") rows.push({ name: "项目报告", type: "文档", storage: "file", location: "docs/reports/refactor-input.md", purpose: "final", required: true }, { name: "订单（orders）", type: "库内模型", storage: "database", location: "model-orders", purpose: "final", required: true });
  if (options.runKind === "empty") rows.length = 0;
  if (options.runKind === "internal") rows.push({ name: "合成中间材料", type: "归档", storage: "managed", location: "intermediate/refactor.json", purpose: "internal", required: false });
  producer.config.deliverables = rows;
  if (options.runKind === "long") producer.config.deliverables = Array.from({ length: 12 }, (_, index) => ({ name: `长清单报告 ${index + 1}`, type: "报告", storage: "session", location: `本次运行 → 重构设计输入报告 → 输出结果 → ${"可核对位置".repeat(16)} ${index + 1}`, purpose: "final", required: true }));
  const nodes = def.nodes.map(node => ({ id: `run228-${node.id}`, nodeId: node.id, title: node.title, type: node.type, status: "succeeded", attempt: 2, reason: null, failureClass: null, startedAt: time, endedAt: time + 1000, executionTaskId: null, executionAttemptId: null, output: node.id === "report" && options.runKind !== "missing" && options.runKind !== "empty" ? "合成归档报告正文：已核范围内的重大问题与证据。" : null, input: null, consumed: [], usage: { inputTokens: null, outputTokens: null, cacheTokens: null, cost: null }, config: clone(node.config), artifact: null, review: null }));
  const producerRun = nodes.find(node => node.nodeId === "report")!;
  if (["generated", "file"].includes(options.runKind)) (producerRun as any).artifact = { materialization: { runId: "cr228-run", nodeRunId: producerRun.id, attempt: 2, resultAction: "write-design-documents", documentKind: "prd", documents: [{ path: "docs/reports/refactor-input.md", hash: "fixture-sha256", mode: "created" }], receipt: { readBack: true, storage: "file" }, notApplicable: null } };
  if (options.runKind === "database") (producerRun as any).artifact = { materialization: { runId: "cr228-run", nodeRunId: producerRun.id, attempt: 2, resultAction: "write-design-documents", documentKind: "db", documents: [{ modelId: "model-orders", title: "订单（orders）", tableName: "orders", state: "stored" }], receipt: { readBack: true, storage: "sqlite" }, notApplicable: null } };
  if (options.runKind === "internal") (producerRun as any).artifact = { handoff: { path: "intermediate/refactor.json" } };
  if (options.runKind === "failed") { producerRun.status = "failed"; (producerRun as any).reason = "合成执行失败，无有效产物回执"; producerRun.output = null; }
  if (options.runKind === "race") { producerRun.status = "running"; producerRun.endedAt = null as any; producerRun.output = null; }
  return { id: "cr228-run", projectId, flowId: flow.id, name: "重构前重大问题分析", versionId: "ver228", versionNo: 1, trigger: "manual", status: options.runKind === "race" ? "running" : "succeeded", completionLevel: "complete", plannedAt: null, startedAt: time, endedAt: time + 1000, createdAt: time, reason: null, completed: nodes.length, total: nodes.length, tokens: null, cost: null, definition: def, nodes, history: [{ ...clone(producerRun), id: "run228-report-old", attempt: 1, output: "旧尝试不应泄漏", artifact: { kind: "draft", path: "docs/old-attempt.md" } } as any], events: [], edges: {} };
}
let run = makeRun();
const light = () => {
  const detail = { ...clone(run), nodes: run.nodes.map(node => ({ ...clone(node), output: null, input: null, artifact: null, review: null })), history: run.history.map(node => ({ ...clone(node), output: null, input: null, artifact: null, review: null })) };
  if (options.runKind === "node-ahead") { detail.status = "running"; const producer = detail.nodes.find(node => node.nodeId === "report")!; producer.status = "running"; producer.endedAt = null; }
  return detail;
};
const invoke = async (command: string, args: any = {}) => {
  calls.push({ command, args: clone(args) });
  if (command.startsWith("plugin:event|")) return 1;
  if (command === "get_theme") return theme;
  if (command === "orchestration_capabilities") return { authorized: true, root: "D:/isolated/cr228", scope: "code", reasons: [], note: "合成夹具", executors, reviewClis: executors.map(item => item.id) };
  if (command === "orchestration_template_seed_defaults") return false;
  if (command === "orchestration_template_list") return clone(templates.filter(item => item.scope === "global" || item.projectId === args.projectId).map(({ definition: _definition, ...summary }) => summary));
  if (command === "orchestration_template_get") {
    const item = clone(templates.find(item => item.id === args.templateId && (item.scope === "global" || item.projectId === args.projectId)));
    if (options.getDelay) await wait(options.getDelay);
    if (options.getDeny) throw new Error("无权管理此模板，不能保存或转存到其它范围。");
    if (options.getFail > 0) { options.getFail--; throw new Error("合成模板读取失败"); }
    if (!item) throw new Error("模板不存在或不属于当前项目");
    return item;
  }
  if (command === "orchestration_template_save") {
    const input = clone(args.input);
    if (options.templateSaveDelay) await wait(options.templateSaveDelay);
    if (options.templateSaveFail > 0) { options.templateSaveFail--; throw new Error("合成保存失败，草稿已保留"); }
    const existing = templates.find(item => item.id === input.id);
    if (existing && existing.scope !== input.scope) throw new Error("范围不可变");
    const next = { ...makeTemplate(input.id ?? `copy-${templates.length}`, input.scope, input.name), ...input, definition: clone(input.definition), updatedAt: time + 1 };
    templates = existing ? templates.map(item => item.id === next.id ? next : item) : [...templates, next];
    return clone(next);
  }
  if (command === "orchestration_flow_list") return clone(flows.filter(item => item.projectId === args.projectId));
  if (command === "orchestration_flow_get") return clone(flows.find(item => item.id === args.flowId));
  if (command === "orchestration_run_list") return [{ ...light(), definition: undefined, nodes: undefined, history: undefined, events: undefined, edges: undefined }];
  if (command === "orchestration_run_get") return args.view === "light" ? light() : clone(run);
  if (command === "orchestration_run_node_get") {
    const captured = clone([...run.nodes, ...run.history].find(node => node.id === args.nodeRunId));
    if (options.nodeDelay) await wait(options.nodeDelay);
    if (options.nodeFail > 0 && (!options.failNodeId || options.failNodeId === args.nodeRunId)) { options.nodeFail--; throw new Error("合成节点回执读取失败"); }
    if (!captured) throw new Error("节点尝试不存在");
    return captured;
  }
  if (["orchestration_node_messages", "orchestration_tool_approvals", "orchestration_files"].includes(command)) return [];
  if (command === "model_candidates") return models;
  if (command === "sdk_cli_candidates") return [];
  throw new Error(`CR228隔离夹具未开放命令：${command}`);
};
host.__TAURI_INTERNALS__ = { invoke, transformCallback: () => 1, unregisterCallback: () => undefined, convertFileSrc: (path: string) => path };
host.__TAURI_EVENT_PLUGIN_INTERNALS__ = { unregisterListener: () => undefined };
installScrollbarReveal();
const project: Project = { id: projectId, name: "预约服务", kind: "code", rootUri: "D:/isolated/cr228", icon: null, iconColor: null, createdAt: time, updatedAt: time, owner: "", description: "", tags: [], storyTotal: 0, storyDone: 0, runningCount: 0 };
function Fixture() {
  const [currentProject, setProject] = useState(project);
  const [active, setActive] = useState(true), [mounted, setMounted] = useState(true);
  host.CR228 = { calls, setActive, setMounted, completeProducer: () => { const node = run.nodes.find(node => node.nodeId === "report")!; node.status = "succeeded"; node.endedAt = time + 1000; node.output = "交错完成后的新输出"; run.status = "succeeded"; }, options: (value: any) => Object.assign(options, value), templates: () => clone(templates), flows: () => clone(flows), run: () => clone(run), switchProject: (id: string) => setProject({ ...project, id }), setTemplateDefinition: (value: FlowDefinition) => { templates[0].definition = clone(value); }, refreshRun: (kind: string) => { options.runKind = kind; run = makeRun(); } };
  return <><header className="fixture-appbar"><span className="fixture-brand"><img src="/docs/UI/brand-assets-v2/favicon.png" alt="" /><b>栖造</b></span><span className="fixture-project">预约服务</span><nav><button>需求</button><button className="on">任务</button></nav><span style={{ flex: 1 }} /><small>CR228 · 合成组件验证</small></header><div className="fixture-body">{!mounted ? null : query.get("view") === "run" ? <div className="orch-cr143" style={{ display: "flex", height: "100%" }}><RunView projectId={projectId} flows={flows} initialFlowId={flow.id} initialRunId={run.id} active={active} authorized /></div> : <OrchestrationPanel project={currentProject} />}</div></>;
}
createRoot(document.getElementById("root")!).render(<AppProvider><ToastProvider><Fixture /></ToastProvider></AppProvider>);
