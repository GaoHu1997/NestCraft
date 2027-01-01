import { flowTemplate } from "./templates";
import type {
  FlowDefinition,
  FlowEdge,
  FlowNode,
  OrchestrationExecutor,
  OrchestrationTemplateDetail,
} from "./types";

export type BuiltinKey = "forward" | "reverse" | "refactor-assessment";
export type BuiltinState = "current" | "legacy" | "unknown";

export interface BuiltinInspection {
  key: BuiltinKey | null;
  state: BuiltinState;
  label: string;
  version: string;
  reason: string;
}

export interface BuiltinAdaptation {
  inspection: BuiltinInspection;
  targetVersion: string | null;
  target: FlowDefinition | null;
  definition: FlowDefinition | null;
  changes: string[];
  blockers: string[];
}

const revisions: Record<BuiltinKey, number> = {
  forward: 2,
  reverse: 9,
  "refactor-assessment": 2,
};

const labels: Record<BuiltinKey, string> = {
  forward: "正向开发",
  reverse: "逆向整理",
  "refactor-assessment": "重构前重大问题分析",
};

const expectedNodes: Record<BuiltinKey, string[]> = {
  forward: ["start", "prepare", "work", "verify", "review", "decision", "end"],
  reverse: [
    "start",
    "scan",
    "evidence-interaction",
    "evidence-service",
    "evidence-integration",
    "extract",
    "prd",
    "lld",
    "db",
    "ui",
    "score",
    "end",
  ],
  "refactor-assessment": [
    "start",
    "baseline",
    "design",
    "defects",
    "merge",
    "report",
    "score",
    "decision",
    "end",
  ],
};

function clone<T>(value: T): T {
  return JSON.parse(JSON.stringify(value)) as T;
}

function record(value: unknown): value is Record<string, unknown> {
  return !!value && typeof value === "object" && !Array.isArray(value);
}

function startNode(definition: FlowDefinition): FlowNode | undefined {
  return definition.nodes.find(node => node.type === "start");
}

function inferKey(definition: FlowDefinition): BuiltinKey | null {
  const config = startNode(definition)?.config;
  if (!config) return null;
  if (config.builtinKey === "forward" || config.builtinKey === "reverse" || config.builtinKey === "refactor-assessment") {
    return config.builtinKey;
  }
  if (config.templateRef === "forward") return "forward";
  if (config.templateRef === "reverse") return "reverse";
  if (config.templateRef === "refactor-assessment") return "refactor-assessment";
  return null;
}

function shapeMatches(definition: FlowDefinition, key: BuiltinKey): boolean {
  const byId = new Map(definition.nodes.map(node => [node.id, node]));
  const required = key === "refactor-assessment"
    ? expectedNodes[key].filter(id => id !== "score")
    : expectedNodes[key];
  if (!required.every(id => byId.has(id))) return false;
  if (key === "forward") {
    const decision = byId.get("decision");
    const review = byId.get("review");
    return decision?.type === "branch"
      && decision.config.source === "review"
      && review?.type === "review"
      && definition.edges.some(edge => edge.from === "decision" && edge.to === "work" && edge.kind === "return");
  }
  if (key === "reverse") {
    return byId.get("scan")?.type === "exec"
      && byId.get("evidence-interaction")?.type === "exec"
      && byId.get("evidence-service")?.type === "exec"
      && byId.get("evidence-integration")?.type === "exec"
      && byId.get("extract")?.type === "exec"
      && byId.get("score")?.type === "exec"
      && definition.edges.some(edge => edge.from === "score" && edge.to === "end");
  }
  const decision = byId.get("decision");
  const score = byId.get("score");
  const report = byId.get("report");
  return decision?.type === "branch"
    && (decision.config.source === "score" || decision.config.source === "review")
    && (!score || score.type === "exec")
    && report?.type === "exec"
    && definition.edges.some(edge => edge.from === "decision" && edge.to === "merge" && edge.kind === "return");
}

function hostOutput(
  definition: FlowDefinition,
  nodeId: string,
  alias: string,
  kind?: string,
): boolean {
  const node = definition.nodes.find(item => item.id === nodeId);
  const io = node?.config.io;
  if (!record(io) || io.inputMode !== "host" || io.outputMode !== "host" || !Array.isArray(io.outputs)) return false;
  return io.outputs.some(port => record(port) && port.alias === alias && (!kind || port.kind === kind));
}

function declaredInput(definition: FlowDefinition, nodeId: string, alias: string): boolean {
  const node = definition.nodes.find(item => item.id === nodeId);
  const io = node?.config.io;
  if (!record(io) || io.inputMode !== "declared" || io.outputMode !== "model" || !Array.isArray(io.inputs)) return false;
  return io.inputs.some(input => record(input) && input.alias === alias);
}

function currentContractMatches(definition: FlowDefinition, key: BuiltinKey): boolean {
  if (key === "forward") {
    const decision = definition.nodes.find(node => node.id === "decision");
    return declaredInput(definition, "work", "requirements")
      && declaredInput(definition, "verify", "implementation_document")
      && declaredInput(definition, "verify", "implementation_memory")
      && !!definition.nodes.find(node => node.id === "review")?.config.io
      && decision?.config.conditionMode === "edges";
  }
  if (key === "reverse") {
    return hostOutput(definition, "scan", "surface_projection", "json")
      && hostOutput(definition, "scan", "scan_memory", "memory")
      && ["interaction", "service", "integration"].every(facet =>
        hostOutput(definition, `evidence-${facet}`, "capability_projection", "json")
        && hostOutput(definition, `evidence-${facet}`, "evidence_memory", "memory"))
      && hostOutput(definition, "extract", "registration_projection", "json")
      && hostOutput(definition, "extract", "requirements_memory", "memory")
      && ["prd", "lld", "db", "ui"].every(id =>
        hostOutput(definition, id, `${id}_document`, "document")
        && hostOutput(definition, id, `${id}_receipt`, "json")
        && hostOutput(definition, id, "design_memory", "memory"))
      && hostOutput(definition, "score", "score_projection", "json")
      && hostOutput(definition, "score", "acceptance_memory", "memory");
  }
  const decision = definition.nodes.find(node => node.id === "decision");
  return hostOutput(definition, "report", "assessment_report", "document")
    && hostOutput(definition, "report", "report_receipt", "json")
    && hostOutput(definition, "score", "score_projection", "json")
    && decision?.config.conditionMode === "edges"
    && definition.edges.some(edge => edge.from === "report" && edge.to === "score");
}

export function inspectBuiltinTemplate(detail: OrchestrationTemplateDetail): BuiltinInspection {
  const definition = detail.definition;
  const key = inferKey(definition);
  const start = startNode(definition);
  if (!key) {
    return {
      key: null,
      state: "unknown",
      label: "普通模板",
      version: "自定义",
      reason: "没有可信的内建模板身份标记。",
    };
  }
  const revision = start?.config.builtinRevision;
  const current = start?.config.builtinKey === key
    && revision === revisions[key]
    && currentContractMatches(definition, key);
  if (current) {
    return {
      key,
      state: "current",
      label: labels[key],
      version: `${key}@${revisions[key]}`,
      reason: "已使用当前新编排合同。",
    };
  }
  if (shapeMatches(definition, key)) {
    return {
      key,
      state: "legacy",
      label: labels[key],
      version: `${key}@${key === "refactor-assessment" && start?.config.templateVersion === 1 ? 1 : revisions[key] - 1}`,
      reason: "已按稳定标记与已知节点／网关结构识别为旧编排，可先预览再转为未保存草稿。",
    };
  }
  return {
    key,
    state: "unknown",
    label: labels[key],
    version: "结构已变化",
    reason: "只有名称或来源标记相近，但节点、网关或退回结构不匹配；不会自动覆盖。",
  };
}

function generatedFor(key: BuiltinKey, executors: OrchestrationExecutor[]): FlowDefinition {
  return flowTemplate(key, [], [], [], executors);
}

function edgeDescription(edge: FlowEdge): string {
  if (edge.kind === "return") return `退回路径 ${edge.from} → ${edge.to}`;
  return `路径 ${edge.from} → ${edge.to}`;
}

function validModePair(value: unknown): boolean {
  if (!record(value)) return false;
  return value.version === 1
    && ((value.inputMode === "declared" && value.outputMode === "model")
      || (value.inputMode === "host" && value.outputMode === "host"));
}

/**
 * 仅对已证明身份的旧内建模板做可逆内存转换。生成器只用于取得当前稳定
 * 端口和类型化路径；名称、说明、提示词、执行器、模型及用户自定义字段原样保留。
 */
export function adaptBuiltinTemplate(
  detail: OrchestrationTemplateDetail,
  current: FlowDefinition,
  executors: OrchestrationExecutor[],
): BuiltinAdaptation {
  const inspection = inspectBuiltinTemplate(detail);
  const target = inspection.key ? generatedFor(inspection.key, executors) : null;
  const targetVersion = inspection.key ? `${inspection.key}@${revisions[inspection.key]}` : null;
  if (inspection.state === "current") {
    return { inspection, targetVersion, target, definition: clone(current), changes: [], blockers: [] };
  }
  if (!inspection.key || inspection.state !== "legacy") {
    return {
      inspection,
      targetVersion,
      target,
      definition: null,
      changes: [],
      blockers: [inspection.reason],
    };
  }

  const next = clone(current);
  if (!target) {
    return {
      inspection,
      targetVersion,
      target: null,
      definition: null,
      changes: [],
      blockers: ["无法生成目标内建模板结构，请重新载入模板后再试。"],
    };
  }
  const targetNodes = new Map(target.nodes.map(node => [node.id, node]));
  const currentNodes = new Map(next.nodes.map(node => [node.id, node]));
  const changes: string[] = [];
  const blockers: string[] = [];

  const start = startNode(next);
  const targetStart = startNode(target);
  const sourceTemplateVersion = start?.config.templateVersion;
  if (!start || !targetStart) {
    blockers.push("开始节点缺失，无法绑定内建模板身份。");
  } else {
    start.config = {
      ...start.config,
      templateRef: targetStart.config.templateRef,
      templateVersion: targetStart.config.templateVersion,
      builtinKey: inspection.key,
      builtinRevision: revisions[inspection.key],
    };
    changes.push(`标记 ${inspection.key}@${revisions[inspection.key]}，保留现有触发与运行设置`);
  }

  // refactor@1 的稳定合同在评审后直接生成报告；当前版本把报告作为冻结输入，
  // 在其后增加非阻断宿主评分，再决定是否定向补充。这个演进可由内建版本精确识别，
  // 只有旧版的固定内置节点与边仍完整时才迁移；用户改动过的结构保持阻断。
  if (
    inspection.key === "refactor-assessment"
    && sourceTemplateVersion === 1
    && !currentNodes.has("score")
  ) {
    const targetScore = targetNodes.get("score");
    const reportEnd = next.edges.filter(edge => edge.from === "report" && edge.to === "end" && edge.kind !== "return");
    const decisionReport = next.edges.filter(edge => edge.from === "decision" && edge.to === "report" && edge.kind !== "return");
    const decisionMerge = next.edges.filter(edge => edge.from === "decision" && edge.to === "merge" && edge.kind === "return");
    const mergeReview = next.edges.filter(edge => edge.from === "merge" && edge.to === "review" && edge.kind !== "return");
    const reviewDecision = next.edges.filter(edge => edge.from === "review" && edge.to === "decision" && edge.kind !== "return");
    const review = currentNodes.get("review");
    const reviewIncident = next.edges.filter(edge => edge.from === "review" || edge.to === "review");
    const decisionIncident = next.edges.filter(edge => edge.from === "decision");
    const mergeReport = next.edges.filter(edge => edge.from === "merge" && edge.to === "report" && edge.kind !== "return");
    const legacyShape = !!targetScore
      && reportEnd.length === 1
      && decisionReport.length === 1
      && decisionMerge.length === 1
      && mergeReview.length === 1
      && reviewDecision.length === 1
      && reviewIncident.length === 2
      && decisionIncident.length === 2
      && mergeReport.length === 0
      && !!review
      && review.type === "review"
      && review.title === "独立证据复核";
    if (!legacyShape) {
      blockers.push("重构前分析旧版的标准评审、报告或判断连线已被改动，无法无损迁移到含非阻断评分的新结构。");
    } else if (targetScore) {
      const removed = new Set([
        reportEnd[0].id,
        decisionReport[0].id,
        ...(review ? [mergeReview[0].id, reviewDecision[0].id] : []),
      ]);
      next.edges = next.edges.filter(edge => !removed.has(edge.id));
      if (review) next.nodes = next.nodes.filter(node => node.id !== review.id);
      const score = clone(targetScore);
      next.nodes.push(score);
      currentNodes.delete("review");
      currentNodes.set("score", score);
      next.edges.push(
        { id: "e-merge-report", from: "merge", to: "report", kind: "normal" },
        { id: "e-report-score", from: "report", to: "score", kind: "normal" },
        { id: "e-score-decision", from: "score", to: "decision", kind: "normal" },
        { id: "e-decision-end", from: "decision", to: "end", kind: "normal" },
      );
      const decision = currentNodes.get("decision");
      if (decision) {
        decision.config = {
          ...decision.config,
          source: "score",
          expression: "continue == false",
        };
      }
      changes.push("移除旧版内置证据复核节点，保留用户修改到其它稳定节点；报告后增加宿主评分，并把继续判断接回结束路径");
    }
  }

  for (const generatedNode of target.nodes) {
    const generatedIO = generatedNode.config.io;
    if (!generatedIO) continue;
    const node = currentNodes.get(generatedNode.id);
    if (!node) {
      blockers.push(`缺少稳定节点「${generatedNode.title}」（${generatedNode.id}），不能推断替代位置。`);
      continue;
    }
    if (node.config.io === undefined) {
      node.config = { ...node.config, io: clone(generatedIO) };
      changes.push(`为「${node.title}」补充宿主端口与冻结回执读取规则`);
    } else if (!validModePair(node.config.io)) {
      blockers.push(`「${node.title}」已有无法识别的 I/O 配置，不能覆盖。`);
    } else if (record(node.config.io) && record(generatedIO)) {
      const existingMode = `${String(node.config.io.inputMode)}/${String(node.config.io.outputMode)}`;
      const targetMode = `${String(generatedIO.inputMode)}/${String(generatedIO.outputMode)}`;
      if (existingMode !== targetMode) {
        blockers.push(`「${node.title}」的 I/O 模式为 ${existingMode}，与目标 ${targetMode} 不一致。`);
      } else {
        const liveIO = node.config.io;
        const generatedOutputs = Array.isArray(generatedIO.outputs) ? generatedIO.outputs : [];
        const generatedInputs = Array.isArray(generatedIO.inputs) ? generatedIO.inputs : [];
        const obsoleteAliases = new Set<string>();
        if (inspection.key === "reverse" && ["prd", "lld", "db", "ui"].includes(node.id)) {
          obsoleteAliases.add("document_projection");
        }
        if (inspection.key === "refactor-assessment" && node.id === "report") {
          obsoleteAliases.add("report_projection");
        }
        let outputs = (Array.isArray(liveIO.outputs) ? liveIO.outputs : [])
          .filter(item => !(record(item) && obsoleteAliases.has(String(item.alias))));
        const inputs = [...(Array.isArray(liveIO.inputs) ? liveIO.inputs : [])];
        const hostMode = targetMode === "host/host";
        const targetAliases = new Set(generatedOutputs
          .filter(record)
          .map(item => String(item.alias)));
        if (hostMode) {
          const extraOutputs = outputs.filter(item =>
            !record(item) || !targetAliases.has(String(item.alias)));
          if (extraOutputs.length) {
            blockers.push(`「${node.title}」已有 ${extraOutputs.length} 个宿主无法派生的自定义输出，请先人工核对。`);
          }
          if (inputs.length) {
            blockers.push(`「${node.title}」的宿主输入必须由执行链装配，现有 ${inputs.length} 个普通输入不能无损迁移。`);
          }
        }
        const appendMissing = (live: unknown[], generated: unknown[], label: string) => {
          for (const candidate of generated) {
            if (!record(candidate)) continue;
            const byId = live.find(item => record(item) && item.id === candidate.id);
            const byAlias = live.find(item => record(item) && item.alias === candidate.alias);
            if (byId && byAlias && byId !== byAlias) {
              blockers.push(`「${node.title}」的${label} ${String(candidate.alias)} 身份发生冲突。`);
            } else if (byId || byAlias) {
              const existing = (byId ?? byAlias)!;
              if (!record(existing) || existing.alias !== candidate.alias || existing.kind !== candidate.kind) {
                blockers.push(`「${node.title}」的${label} ${String(candidate.alias)} 已改变，不能静默覆盖。`);
              }
            } else {
              live.push(clone(candidate));
              changes.push(`为「${node.title}」补充${label} ${String(candidate.name ?? candidate.alias)}`);
            }
          }
        };
        appendMissing(outputs, generatedOutputs, "输出端口");
        appendMissing(inputs, generatedInputs, "输入绑定");
        outputs = outputs.filter(item => !(record(item) && obsoleteAliases.has(String(item.alias))));
        node.config.io = { ...liveIO, outputs, inputs };
      }
    }
  }

  for (const branch of target.nodes.filter(node => node.type === "branch" && node.config.conditionMode === "edges")) {
    const currentBranch = currentNodes.get(branch.id);
    if (!currentBranch || currentBranch.type !== "branch") {
      blockers.push(`条件网关「${branch.title}」不存在或类型已变化。`);
      continue;
    }
    const targetEdges = target.edges.filter(edge => edge.from === branch.id);
    const currentEdges = next.edges.filter(edge => edge.from === branch.id);
    const targetPairs = new Set(targetEdges.map(edge => `${edge.to}:${edge.kind === "return" ? "return" : "normal"}`));
    const extras = currentEdges.filter(edge => !targetPairs.has(`${edge.to}:${edge.kind === "return" ? "return" : "normal"}`));
    if (extras.length) {
      blockers.push(`「${branch.title}」含 ${extras.length} 条无法无损映射的自定义出线，请先人工核对。`);
    }
    for (const generatedEdge of targetEdges) {
      const edge = currentEdges.find(candidate => candidate.to === generatedEdge.to
        && (candidate.kind === "return" ? "return" : "normal") === (generatedEdge.kind === "return" ? "return" : "normal"));
      if (!edge) {
        blockers.push(`「${branch.title}」缺少目标路径「${targetNodes.get(generatedEdge.to)?.title ?? generatedEdge.to}」。`);
        continue;
      }
      const typed = typeof edge.condition === "string" && edge.condition.trimStart().startsWith("{");
      if (!typed) {
        edge.condition = generatedEdge.condition ?? null;
        edge.kind = generatedEdge.kind;
        changes.push(`${edgeDescription(edge)}改为${generatedEdge.kind === "return" ? "类型化退回" : "类型化默认"}条件`);
      }
    }
    if (currentBranch.config.conditionMode !== "edges") {
      currentBranch.config = {
        ...currentBranch.config,
        conditionMode: "edges",
        ...(targetNodes.get(branch.id)?.config.maxReturns !== undefined
          ? { maxReturns: targetNodes.get(branch.id)!.config.maxReturns }
          : {}),
        ...(targetNodes.get(branch.id)?.config.onReturnLimit !== undefined
          ? { onReturnLimit: targetNodes.get(branch.id)!.config.onReturnLimit }
          : {}),
      };
      changes.push(`「${branch.title}」切换为线上类型化条件`);
    }
  }

  if (blockers.length) {
    return { inspection, targetVersion, target, definition: null, changes, blockers };
  }
  return { inspection, targetVersion, target, definition: next, changes, blockers: [] };
}

export function builtinKeyForTemplateId(id: string): BuiltinKey | null {
  return id === "forward" || id === "reverse" || id === "refactor-assessment" ? id : null;
}
