import type { ModelCandidate, SdkState } from "@/api";
import type { FlowDefinition, FlowNode, NodeKind } from "./types";
import { nodeLabels } from "./types";

/** 用户主动选用的结构模板，不含运行结果、虚构模型或文件。 */
export function defaultConfig(kind: NodeKind, models: ModelCandidate[], clis: SdkState[], reviewClis: string[]): Record<string, unknown> {
  const cli = clis.find(item => item.enabled && item.installState === "installed" && models.some(model => model.protocol === (item.id === "claude" ? "anthropic" : "openai")))?.id ?? "";
  const model = models.find(item => item.protocol === (cli === "claude" ? "anthropic" : "openai"));
  if (kind === "start") return { trigger: "manual", cron: "0 18 * * 5", catchUp: "skip", overlap: "skip", queueLimit: 1, maxRunMinutes: 120, parallelism: 2 };
  if (kind === "exec") return { cli, providerId: model?.providerId ?? "", model: model?.modelId ?? "", effort: model?.defaultEffort ?? "", permission: cli === "grok" ? "default" : "plan", prompt: "", timeoutSec: 1800, retries: 0, inputFiles: [] };
  if (kind === "review") {
    const reviewers = clis.filter(item => reviewClis.includes(item.id) && item.enabled && item.installState === "installed" && models.some(model => model.protocol === (item.id === "claude" ? "anthropic" : "openai")));
    return { members: ["内容正确性", "风险与完整性"].map((role, index) => {
      const reviewer = reviewers[index % (reviewers.length || 1)]?.id ?? "";
      const reviewModel = models.find(item => item.protocol === (reviewer === "claude" ? "anthropic" : "openai"));
      return { id: crypto.randomUUID(), cli: reviewer, providerId: reviewModel?.providerId ?? "", model: reviewModel?.modelId ?? "", effort: reviewModel?.defaultEffort ?? "", role };
    }), rounds: 1, rule: "all_pass", timeoutSec: 300, inputFiles: [] };
  }
  if (kind === "branch") return { source: "", expression: 'verdict == "pass"' };
  if (kind === "end") return { status: "succeeded" };
  return {};
}
export function newNode(kind: NodeKind, count: number, models: ModelCandidate[], clis: SdkState[], reviewClis: string[]): FlowNode {
  return { id: crypto.randomUUID(), type: kind, title: nodeLabels[kind], x: 150 + count % 4 * 190, y: 150 + Math.floor(count / 4) * 130, config: defaultConfig(kind, models, clis, reviewClis) };
}
export function flowTemplate(template: "blank" | "weekly", models: ModelCandidate[], clis: SdkState[], reviewClis: string[]): FlowDefinition {
  const node = (id: string, type: NodeKind, title: string, x: number, y: number, extra: Record<string, unknown> = {}): FlowNode => ({ id, type, title, x, y, config: { ...defaultConfig(type, models, clis, reviewClis), ...extra } });
  if (template === "blank") return { schemaVersion: 1, nodes: [node("start", "start", "开始", 160, 220), node("end", "end", "结束", 500, 220)], edges: [{ id: "start-end", from: "start", to: "end" }] };
  return { schemaVersion: 1, nodes: [node("start", "start", "开始", 56, 248), node("summary", "exec", "汇总周资料", 174, 248, { prompt: "根据输入资料汇总本周进展、问题与下一步，不补写资料中不存在的事实。" }), node("review", "review", "双人评审", 298, 248), node("branch", "branch", "是否通过", 418, 248, { source: "review" }), node("draft", "exec", "保存成果草稿", 534, 154, { prompt: "根据已通过评审的资料，输出完整 Markdown 周报正文。保留事实来源与未决事项。", outputDraft: true }), node("passed", "end", "结束（通过）", 656, 154), node("rework", "exec", "返工修改", 534, 358, { prompt: "根据评审问题整理返工建议，输出修订说明。不将未通过内容标为正式成果。" }), node("failed", "end", "结束（未通过）", 656, 358, { status: "failed" })], edges: [
    { id: "e1", from: "start", to: "summary" }, { id: "e2", from: "summary", to: "review" }, { id: "e3", from: "review", to: "branch" }, { id: "e4", from: "branch", to: "draft", condition: "true" }, { id: "e5", from: "draft", to: "passed" }, { id: "e6", from: "branch", to: "rework", condition: "false" }, { id: "e7", from: "rework", to: "failed" },
  ] };
}
