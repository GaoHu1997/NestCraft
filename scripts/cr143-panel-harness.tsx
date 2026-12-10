import { useState } from "react";
import { createRoot } from "react-dom/client";
import { AppProvider } from "@/store/app";
import { ToastProvider } from "@/components/ui";
import { installScrollbarReveal } from "@/components/scrollbar";
import { OrchestrationPanel } from "@/modules/orchestration/OrchestrationPanel";
import type { FlowDefinition, FlowDetail, SaveFlowInput } from "@/modules/orchestration/types";
import type { ModelCandidate, Project, SdkState } from "@/api";
import "@/theme/tokens.css";
import "@/theme/base.css";
import "@/theme/workbench.css";
import "@/theme/icons.css";

const query = new URLSearchParams(location.search), theme = query.get("theme") ?? "light", scene = query.get("scene") ?? "edit";
const fixtureWindow = window as any;
const projectId = "cr143-panel-project";
const time = Date.UTC(2026, 11, 7, 10, 5, 13);
const models: ModelCandidate[] = [["openai", "GPT-5.2 Codex"], ["openai", "GPT-5.2"], ["anthropic", "Claude Sonnet 4.5"], ["anthropic", "Claude Opus 4.5"], ["openai", "Grok Code"]].map(([protocol, modelId]) => ({ providerId: protocol, providerName: "示例供应商", protocol, modelId, modelRowId: modelId, displayName: modelId, vision: false, defaultEffort: "", efforts: { low: "low", medium: "medium", high: "high" }, contextWindow: 128000, maxTokens: 8192 }));
const clis: SdkState[] = ["claude", "codex", "grok"].map(id => ({ id, package: "合成目录", enabled: true, installState: "installed", version: "fixture", path: null }));
const calls: Array<{ command: string; args: any }> = [];
let flows: FlowDetail[] = [];
let failSave = scene === "save-error", failStart = false, saveDelay = 0, listDelay = scene === "focus-race" ? 650 : 0;
let startDelay = 0, generationFailure = scene === "generation-error", detailFailures = 0;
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
const invoke = async (command: string, args: any = {}) => {
  calls.push({ command, args: structuredClone(args) });
  if (command.startsWith("plugin:event|")) return 1;
  if (command === "get_theme") return theme;
  if (command === "model_candidates") return models;
  if (command === "sdk_cli_candidates") return clis;
  if (command === "orchestration_capabilities") return { authorized: true, root: "D:/isolated/cr143", scope: "code", reasons: [], reviewClis: ["claude", "codex"], note: "" };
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
    return { id: "fixture-run-1", projectId: args.projectId, flowId: flow.id, name: flow.name, definition: structuredClone(flow.definition), versionNo: 1, status: "running", nodes: [], history: [], events: [], edges: {}, trigger: "manual", startedAt: time, createdAt: time };
  }
  if (command === "orchestration_schedule_current") {
    const flow = flows.find(item => item.id === args.flowId)!;
    flow.enabled = args.enabled; flow.publishedDefinition = structuredClone(flow.definition); flow.publishedVersionId = "fixture-version";
    return structuredClone(flow);
  }
  if (command === "orchestration_files") return Array.from({ length: 50 }, (_, index) => ({ name: `资料-${index + 1}.md`, path: `docs/资料-${index + 1}.md` }));
  if (command === "orchestration_cron_preview") return { times: fixtureWindow.__CR143_PREVIEW_TIMES__ ?? [0, 1, 2, 3, 4].map(offset => time + (offset + 1) * 86400000), timezone: args.timezone ?? "Asia/Shanghai", note: "隔离合成预览" };
  if (command === "orchestration_run_list") return [];
  if (command === "orchestration_run_get") throw new Error("隔离夹具未创建实际执行记录");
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
  fixtureWindow.CR143Panel = { calls, flows: () => structuredClone(flows), status: (id: string, status: string) => { const flow = flows.find(item => item.id === id); if (flow) flow.lastStatus = status; }, focus: setRunFocus, legacyFocus: (id: string, repeat = false) => { setLegacyFocus(id); if (repeat) setLegacyFocusNonce(value => value + 1); }, rerender: () => { setRunFocus((focus: any) => focus ? { ...focus } : null); setRevision(value => value + 1); }, switchProject: (id: string) => setProject({ ...project, id }), options: (value: any) => { if (value.failSave !== undefined) failSave = value.failSave; if (value.saveDelay !== undefined) saveDelay = value.saveDelay; if (value.failStart !== undefined) failStart = value.failStart; if (value.startDelay !== undefined) startDelay = value.startDelay; if (value.listDelay !== undefined) listDelay = value.listDelay; if (value.detailFailures !== undefined) detailFailures = value.detailFailures; generationFailure = value.generationFailure ?? generationFailure; generationError = value.generationError ?? generationError; }, add: (count: number) => { flows.push(...Array.from({ length: count }, (_, index) => ({ ...structuredClone(flows[0]), id: `extra-${revision}-${index}`, name: `合成任务 ${index + 1}` }))); } };
  return <><header className="fixture-appbar"><span className="fixture-brand"><img src="/docs/UI/brand-assets-v2/favicon.png" alt="" /><b>栖造</b></span><span className="fixture-project">预约服务</span><nav><button>需求</button><button className="on">任务</button></nav><span style={{ flex: 1 }} /><small>组件验证 · 合成样例</small><button className="fixture-theme" aria-label="主题">◐</button></header><div className="fixture-body"><OrchestrationPanel project={currentProject} runFocus={runFocus} legacyFocus={legacyFocus} legacyFocusNonce={legacyFocusNonce} requirementAdapter={{ Picker, generate: async input => { calls.push({ command: "fixture_requirement_generate", args: structuredClone(input) }); if (generationFailure) throw new Error(generationError); if (!detached) throw new Error("隔离夹具无设计任务"); flows.push(detached); return { flowId: detached.id }; } }} legacyItems={scene === "legacy" ? [{ id: "legacy-1", name: "历史派发记录", status: "succeeded" }] : []} legacyDetail={id => id === "legacy-1" ? <article data-legacy={id}>历史记录只读内容，保留原始尝试与来源。</article> : null} /></div></>;
}
createRoot(document.getElementById("root")!).render(<AppProvider><ToastProvider><Fixture /></ToastProvider></AppProvider>);
