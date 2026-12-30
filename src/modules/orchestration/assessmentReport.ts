import type { NodeRun, RunDetail } from "./types";

export const assessmentRecord = (value: unknown): Record<string, unknown> => value !== null && typeof value === "object" && !Array.isArray(value) ? value as Record<string, unknown> : {};
export function assessmentReceipt(run: RunDetail, node: NodeRun): Record<string, unknown> | null {
  const artifact = assessmentRecord(node.artifact), report = assessmentRecord(artifact.report);
  if (artifact.kind !== "assessment_report" || report.runId !== run.id || report.nodeRunId !== node.id || report.attempt !== node.attempt || report.reportVersion !== node.attempt || typeof report.contentHash !== "string" || !report.contentHash || !node.output?.trim()) return null;
  return report;
}
export function assessmentLocation(run: RunDetail, node: NodeRun): string {
  const report = assessmentReceipt(run, node);
  const expected = "reports/refactor-assessment/" + run.id + "/v" + node.attempt + "/业务流程重大问题评估报告.md";
  return /^[a-zA-Z0-9_-]{1,160}$/.test(run.id) && report?.status === "generated" && report.readBack === true && report.relativePath === expected ? expected : "";
}
export function assessmentScore(run: RunDetail, node: NodeRun): Record<string, unknown> | null {
  const report = assessmentReceipt(run, node);
  if (!report) return null;
  for (const candidate of [...run.nodes, ...run.history]) {
    const artifact = assessmentRecord(candidate.artifact), score = assessmentRecord(artifact.score);
    if (artifact.kind === "assessment_report_score" && artifact.reportNodeRunId === node.id && score.runId === run.id && score.reportVersion === report.reportVersion && score.contentHash === report.contentHash) return score;
  }
  return null;
}
