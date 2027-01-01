import assert from "node:assert/strict";
import type { ModelCandidate } from "@/api";
import {
  flowTemplate,
  refactorAssessmentLegacyTemplate,
} from "@/modules/orchestration/templates";
import {
  adaptBuiltinTemplate,
  inspectBuiltinTemplate,
  type BuiltinKey,
} from "@/modules/orchestration/template-adaptation";
import type {
  FlowDefinition,
  OrchestrationExecutor,
  OrchestrationTemplateDetail,
} from "@/modules/orchestration/types";
import { validateDesign } from "@/modules/orchestration/designer/model";

const model = {
  providerId: "openai",
  providerName: "OpenAI",
  protocol: "openai",
  modelRowId: "model-cr233",
  modelId: "gpt-5",
  displayName: "GPT-5",
  vision: true,
  defaultEffort: "medium",
  efforts: {
    low: { description: "快速" },
    medium: { description: "均衡" },
    high: { description: "深入" },
  },
  contextWindow: 200000,
  maxTokens: 32000,
} as unknown as ModelCandidate;

const executor: OrchestrationExecutor = {
  id: "codex",
  displayName: "Codex",
  available: true,
  reason: null,
  models: [model],
  permissions: [
    { id: "plan", name: "只读分析", description: "只读" },
    { id: "agent", name: "代理执行", description: "可写" },
  ],
  defaultPermission: "agent",
};
const executors = [executor];

function detail(key: BuiltinKey, definition: FlowDefinition): OrchestrationTemplateDetail {
  return {
    id: key,
    scope: "global",
    projectId: null,
    name: key,
    description: `${key} fixture`,
    direction: definition.direction ?? "forward",
    nodeCount: definition.nodes.length,
    steps: definition.nodes.map(node => node.title),
    createdAt: 1,
    updatedAt: 2,
    definition,
  };
}

function current(key: BuiltinKey): FlowDefinition {
  return flowTemplate(key, [], [], [], executors);
}

function downgrade(definition: FlowDefinition, revision: number): FlowDefinition {
  const next = structuredClone(definition);
  const start = next.nodes.find(node => node.type === "start");
  assert(start);
  start.config.templateVersion = revision;
  delete start.config.builtinKey;
  delete start.config.builtinRevision;
  for (const node of next.nodes) delete node.config.io;
  return next;
}

const cases: string[] = [];
const check = (label: string, run: () => void) => {
  console.log(`RUN ${label}`);
  run();
  cases.push(label);
};

check("三套当前模板结构及端口自校验通过", () => {
  for (const key of ["forward", "reverse", "refactor-assessment"] as const) {
    const definition = current(key);
    const inspection = inspectBuiltinTemplate(detail(key, definition));
    assert.equal(inspection.state, "current", key);
    assert.deepEqual(
      validateDesign(definition).map(issue => `${issue.code}:${issue.message}`),
      [],
      key,
    );
  }
});

check("正向退回线读取 review_result.passed 并默认结束", () => {
  const definition = current("forward");
  const returned = definition.edges.find(edge => edge.from === "decision" && edge.kind === "return");
  const normal = definition.edges.find(edge => edge.from === "decision" && edge.kind !== "return");
  assert(returned?.condition?.includes('"fieldId":"forward-review-passed"'));
  assert(returned?.condition?.includes('"value":"false"'));
  assert(normal?.condition?.includes('"fallback":true'));
});

check("重构退回线读取 score_projection.continue 并默认结束", () => {
  const definition = current("refactor-assessment");
  const returned = definition.edges.find(edge => edge.from === "decision" && edge.kind === "return");
  const normal = definition.edges.find(edge => edge.from === "decision" && edge.kind !== "return");
  assert(returned?.condition?.includes('"fieldId":"refactor-score-continue"'));
  assert(returned?.condition?.includes('"value":"false"'));
  assert(normal?.condition?.includes('"fallback":true'));
});

check("正向旧模板补端口和类型化条件并保留用户改动", () => {
  const legacy = downgrade(current("forward"), 1);
  legacy.nodes.find(node => node.id === "work")!.config.prompt = "用户保留的实现提示词";
  legacy.nodes.push({ id: "custom", type: "system", title: "用户检查", x: 500, y: 500, config: {} });
  const result = adaptBuiltinTemplate(detail("forward", legacy), legacy, executors);
  assert.equal(result.inspection.state, "legacy");
  assert.equal(result.targetVersion, "forward@2");
  assert.deepEqual(result.blockers, []);
  assert(result.definition);
  assert.equal(result.definition.nodes.find(node => node.id === "work")?.config.prompt, "用户保留的实现提示词");
  assert(result.definition.nodes.some(node => node.id === "custom"));
  assert(result.definition.nodes.find(node => node.id === "prepare")?.config.io);
  assert.equal(result.definition.nodes.find(node => node.type === "start")?.config.builtinRevision, 2);
  assert.deepEqual(validateDesign(result.definition), []);
});

check("逆向旧模板补宿主 JSON、文档和记忆端口", () => {
  const legacy = downgrade(current("reverse"), 8);
  const result = adaptBuiltinTemplate(detail("reverse", legacy), legacy, executors);
  assert.deepEqual(result.blockers, []);
  assert(result.definition);
  const scanPorts = result.definition.nodes.find(node => node.id === "scan")?.config.io as {
    outputs?: Array<{ kind?: string; alias?: string }>;
  };
  assert(scanPorts.outputs?.some(port => port.alias === "surface_projection"));
  assert(scanPorts.outputs?.some(port => port.kind === "memory" && port.alias === "scan_memory"));
  const scorePorts = result.definition.nodes.find(node => node.id === "score")?.config.io as {
    outputs?: Array<{ kind?: string; alias?: string }>;
  };
  assert(scorePorts.outputs?.some(port => port.alias === "score_projection"));
  assert(scorePorts.outputs?.some(port => port.kind === "memory" && port.alias === "acceptance_memory"));
  assert.deepEqual(validateDesign(result.definition), []);
});

check("已带新版本号但端口合同不完整的逆向模板仍进入草稿适配", () => {
  const partial = current("reverse");
  const prd = partial.nodes.find(node => node.id === "prd");
  assert(prd);
  const io = prd.config.io as { outputs: Array<{ alias?: string }> };
  io.outputs = io.outputs.filter(port => port.alias !== "prd_document");
  const inspection = inspectBuiltinTemplate(detail("reverse", partial));
  assert.equal(inspection.state, "legacy");
  const result = adaptBuiltinTemplate(detail("reverse", partial), partial, executors);
  assert.deepEqual(result.blockers, []);
  assert(result.definition);
  const repaired = result.definition.nodes.find(node => node.id === "prd")?.config.io as {
    outputs: Array<{ alias?: string; kind?: string }>;
  };
  assert(repaired.outputs.some(port => port.alias === "prd_document" && port.kind === "document"));
  assert(repaired.outputs.some(port => port.alias === "prd_receipt" && port.kind === "json"));
  assert.deepEqual(validateDesign(result.definition), []);
});

check("重构旧模板只在内存草稿中迁移评分结构并保留提示词", () => {
  const legacy = refactorAssessmentLegacyTemplate([], [], [], executors);
  legacy.nodes.find(node => node.id === "report")!.config.prompt = "用户保留的重构报告提示词";
  const before = JSON.stringify(legacy);
  const result = adaptBuiltinTemplate(
    detail("refactor-assessment", legacy),
    legacy,
    executors,
  );
  assert.equal(result.inspection.state, "legacy");
  assert.deepEqual(result.blockers, []);
  assert(result.definition);
  assert.equal(JSON.stringify(legacy), before, "适配不得原地写回生效模板");
  assert(!result.definition.nodes.some(node => node.id === "review"));
  assert(result.definition.nodes.some(node => node.id === "score"));
  assert(result.definition.edges.some(edge => edge.from === "report" && edge.to === "score"));
  assert.equal(result.definition.nodes.find(node => node.id === "decision")?.config.source, "score");
  assert.equal(
    result.definition.nodes.find(node => node.id === "report")?.config.prompt,
    "用户保留的重构报告提示词",
  );
  const issues = validateDesign(result.definition);
  if (issues.length) {
    console.error(JSON.stringify(result.definition.edges, null, 2));
    console.error(JSON.stringify(result.definition.nodes.map(node => ({
      id: node.id,
      source: node.config.source,
      conditionMode: node.config.conditionMode,
    })), null, 2));
  }
  assert.deepEqual(issues, []);
});

check("正向网关出现无法映射的自定义出线时阻断适配", () => {
  const legacy = downgrade(current("forward"), 1);
  legacy.nodes.push({ id: "custom", type: "system", title: "自定义路径", x: 500, y: 500, config: {} });
  legacy.edges.push({ id: "e-decision-custom", from: "decision", to: "custom" });
  const result = adaptBuiltinTemplate(detail("forward", legacy), legacy, executors);
  assert.equal(result.definition, null);
  assert(result.blockers.some(message => message.includes("无法无损映射")));
});

check("重构旧模板报告结束线被改动时不静默覆盖", () => {
  const legacy = refactorAssessmentLegacyTemplate([], [], [], executors);
  legacy.edges = legacy.edges.filter(edge => !(edge.from === "report" && edge.to === "end"));
  const result = adaptBuiltinTemplate(
    detail("refactor-assessment", legacy),
    legacy,
    executors,
  );
  assert.equal(result.definition, null);
  assert(result.blockers.some(message => message.includes("标准评审、报告或判断连线已被改动")));
});

check("身份相似但结构缺失的模板不提供自动适配", () => {
  const legacy = downgrade(current("reverse"), 8);
  legacy.nodes = legacy.nodes.filter(node => node.id !== "evidence-service");
  const result = adaptBuiltinTemplate(detail("reverse", legacy), legacy, executors);
  assert.equal(result.inspection.state, "unknown");
  assert.equal(result.definition, null);
  assert(result.blockers.length > 0);
});

console.log(`CR-233 template verification: ${cases.length}/${cases.length}`);
for (const item of cases) console.log(`PASS ${item}`);
