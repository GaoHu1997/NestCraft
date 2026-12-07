import type { ModelCandidate, SdkState } from "@/api";
import type { FlowDefinition, FlowDirection, FlowNode, NodeKind } from "./types";
import { nodeLabels } from "./types";

/** 用户主动选用的结构模板，不含运行结果、虚构模型或文件。 */
export function defaultConfig(kind: NodeKind, models: ModelCandidate[], clis: SdkState[], reviewClis: string[]): Record<string, unknown> {
  const cli = clis.find(item => item.enabled && item.installState === "installed" && models.some(model => model.protocol === (item.id === "claude" ? "anthropic" : "openai")))?.id ?? "";
  const model = models.find(item => item.protocol === (cli === "claude" ? "anthropic" : "openai"));
  if (kind === "start") return { trigger: "manual", cron: "0 18 * * 5", catchUp: "skip", overlap: "skip", queueLimit: 1, maxRunMinutes: 120, parallelism: 2 };
  if (kind === "exec") return { cli, providerId: model?.providerId ?? "", model: model?.modelId ?? "", effort: "", permission: cli === "grok" ? "default" : "plan", prompt: "", timeoutSec: 1800, retries: 0, inputFiles: [] };
  if (kind === "review") {
    const reviewers = clis.filter(item => reviewClis.includes(item.id) && item.enabled && item.installState === "installed" && models.some(model => model.protocol === (item.id === "claude" ? "anthropic" : "openai")));
    return { members: ["内容正确性", "风险与完整性"].map((role, index) => {
      const reviewer = reviewers[index % (reviewers.length || 1)]?.id ?? "";
      const reviewModel = models.find(item => item.protocol === (reviewer === "claude" ? "anthropic" : "openai"));
      return { id: crypto.randomUUID(), cli: reviewer, providerId: reviewModel?.providerId ?? "", model: reviewModel?.modelId ?? "", effort: reviewModel?.defaultEffort ?? "", role };
    }), rounds: 1, rule: "all_pass", timeoutSec: 300, inputFiles: [] };
  }
  if (kind === "branch") return { source: "", expression: 'verdict == "pass"' };
  if (kind === "join") return { mode: "local" };
  if (kind === "system") return { action: "checkpoint", outputLabel: "", inputFiles: [] };
  if (kind === "human") return { approvalScope: "", passRule: "", checklist: "" };
  if (kind === "end") return { status: "succeeded" };
  return {};
}
export function newNode(kind: NodeKind, count: number, models: ModelCandidate[], clis: SdkState[], reviewClis: string[]): FlowNode {
  return { id: crypto.randomUUID(), type: kind, title: nodeLabels[kind], x: 150 + count % 4 * 190, y: 150 + Math.floor(count / 4) * 130, config: defaultConfig(kind, models, clis, reviewClis) };
}
export function flowTemplate(template: "blank" | "weekly" | "forward" | "reverse", models: ModelCandidate[], clis: SdkState[], reviewClis: string[]): FlowDefinition {
  const node = (id: string, type: NodeKind, title: string, x: number, y: number, extra: Record<string, unknown> = {}): FlowNode => ({ id, type, title, x, y, config: { ...defaultConfig(type, models, clis, reviewClis), ...extra } });
  if (template === "blank") return { schemaVersion: 1, direction: "forward", origin: "manual", nodes: [node("start", "start", "开始", 160, 40), node("end", "end", "结束", 160, 260)], edges: [{ id: "start-end", from: "start", to: "end" }] };
  if (template === "reverse") {
    const readOnly = { permission: "plan" };
    return { schemaVersion: 1, direction: "reverse", origin: "manual", nodes: [
      node("start", "start", "开始", 120, 20),
      node("scope", "system", "冻结源码清单", 120, 100, { action: "source_manifest", outputLabel: "本次允许的只读源码清单" }),
      node("map", "exec", "生成模块地图", 120, 160, { ...readOnly, prompt: "只读调研项目目录、入口、依赖与业务域关系，按目录和证据整理模块地图。只做调研，不修改文件；保留原始路径、证据路径和不确定项。", rationale: "先建立全局结构，再由分片深入，避免按文件数量机械拆分。" }),
      node("split", "branch", "按业务域分流", 120, 240, { mode: "parallel", strategy: "按业务域与路径", joinId: "merge", routes: { "e-split-space": { label: "项目空间", scope: "项目、空间、元数据与文件定位" }, "e-split-task": { label: "任务编排", scope: "任务、编排、运行与派发" } } }),
      node("space", "exec", "并行分片 A · 项目与空间", 40, 320, { ...readOnly, parallelGroup: "reverse-shards", prompt: "只读调研项目、空间、元数据和文件定位相关目录；与分片 B 同时执行，不修改文件。保留 `src-tauri` 或 `src` 等原始路径，输出证据路径、候选能力与未知项。" }),
      node("task", "exec", "并行分片 B · 任务与执行", 260, 320, { ...readOnly, parallelGroup: "reverse-shards", prompt: "只读调研任务、编排、运行、派发与执行账本相关目录；与分片 A 同时执行，不修改文件。保留事件名、状态码和原始路径，输出证据与未知项。" }),
      node("merge", "join", "合并业务能力与场景", 120, 480, { ...defaultConfig("exec", models, clis, reviewClis), ...readOnly, mode: "model", prompt: "等待全部分片完成，合并业务能力、场景与证据；按证据去重，保留冲突和未知项。只读，不修改文件，不补造无证据事实。" }),
      node("review", "review", "证据与覆盖评审", 120, 620),
      node("approve", "human", "人工审核候选", 120, 780, { passRule: "核对范围、排除项、证据与未知项后决定是否通过。" }),
      node("end", "end", "结束", 120, 860),
    ], edges: [
      { id: "e-start-scope", from: "start", to: "scope" },
      { id: "e-scope-map", from: "scope", to: "map" },
      { id: "e-map-split", from: "map", to: "split" },
      { id: "e-split-space", from: "split", to: "space" },
      { id: "e-split-task", from: "split", to: "task" },
      { id: "e-space-merge", from: "space", to: "merge" },
      { id: "e-task-merge", from: "task", to: "merge" },
      { id: "e-merge-review", from: "merge", to: "review" },
      { id: "e-review-approve", from: "review", to: "approve" },
      { id: "e-approve-end", from: "approve", to: "end" },
    ] };
  }
  if (template === "forward") {
    return { schemaVersion: 1, direction: "forward", origin: "manual", nodes: [
      node("start", "start", "开始", 120, 20),
      node("freeze", "system", "冻结需求与验收", 120, 90, { action: "input_snapshot", outputLabel: "已引用的需求与验收文件快照" }),
      node("impl", "exec", "实现已确认范围", 120, 160, { prompt: "按冻结需求、验收标准与设计实现本次范围，记录改动和验证入口。不要修改范围外文件，不更新未授权需求。", rationale: "实现节点先冻结需求，避免执行中扩张范围。" }),
      node("review", "review", "独立复核验证证据", 120, 310),
      node("sync", "exec", "同步需求、设计与验证记录", 120, 460, { prompt: "同步需求、设计、验证记录与状态；保留未验项和用户验收边界，不擅自升级完成状态。" }),
      node("approve", "human", "人工验收", 120, 610, { passRule: "核对验收标准、验证结果和未完成项。" }),
      node("end", "end", "结束", 120, 770),
    ], edges: [
      { id: "e-start-freeze", from: "start", to: "freeze" },
      { id: "e-freeze-impl", from: "freeze", to: "impl" },
      { id: "e-impl-review", from: "impl", to: "review" },
      { id: "e-review-sync", from: "review", to: "sync" },
      { id: "e-sync-approve", from: "sync", to: "approve" },
      { id: "e-approve-end", from: "approve", to: "end" },
    ] };
  }
  return { schemaVersion: 1, direction: "forward", origin: "manual", nodes: [node("start", "start", "开始", 56, 248), node("summary", "exec", "汇总周资料", 174, 248, { prompt: "根据输入资料汇总本周进展、问题与下一步，不补写资料中不存在的事实。" }), node("review", "review", "双人评审", 298, 248), node("branch", "branch", "是否通过", 418, 248, { source: "review" }), node("draft", "exec", "保存成果草稿", 534, 154, { prompt: "根据已通过评审的资料，输出完整 Markdown 周报正文。保留事实来源与未决事项。", outputDraft: true }), node("passed", "end", "结束（通过）", 656, 154), node("rework", "exec", "返工修改", 534, 358, { prompt: "根据评审问题整理返工建议，输出修订说明。不将未通过内容标为正式成果。" }), node("failed", "end", "结束（未通过）", 656, 358, { status: "failed" })], edges: [
    { id: "e1", from: "start", to: "summary" }, { id: "e2", from: "summary", to: "review" }, { id: "e3", from: "review", to: "branch" }, { id: "e4", from: "branch", to: "draft", condition: "true" }, { id: "e5", from: "draft", to: "passed" }, { id: "e6", from: "branch", to: "rework", condition: "false" }, { id: "e7", from: "rework", to: "failed" },
  ] };
}

export function directionPreset(direction: FlowDirection, models: ModelCandidate[], clis: SdkState[], reviewClis: string[]): FlowDefinition {
  return flowTemplate(direction, models, clis, reviewClis);
}
