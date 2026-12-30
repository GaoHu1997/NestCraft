import { useState } from "react";
import { createRoot } from "react-dom/client";
import { Modal } from "@/components/ui";
import { installScrollbarReveal } from "@/components/scrollbar";
import { AssessmentReport } from "@/modules/orchestration/AssessmentReportView";
import { DeliverableManifest } from "@/modules/orchestration/Deliverables.tsx";
import { flowTemplate } from "@/modules/orchestration/templates";
import type { NodeRun, RunDetail } from "@/modules/orchestration/types";
import "@/theme/tokens.css";
import "@/theme/base.css";
import "@/theme/workbench.css";
import "@/modules/orchestration/orchestration.css";
import "@/modules/orchestration/cr143-run.css";
import "@/modules/orchestration/cr228.css";

const host = window as any, query = new URLSearchParams(location.search), scenario = query.get("scene") ?? "low";
document.documentElement.dataset.theme = query.get("theme") ?? "light";
document.documentElement.style.colorScheme = query.get("theme") ?? "light";
const definition = flowTemplate("refactor-assessment", [], [], []);
const reportSpec = definition.nodes.find(node => node.id === "report")!;
const headings = ["执行摘要", "范围、依据与方法", "核心业务流程地图", "重大业务流程与规则问题", "优化方向、备选与风险", "推进顺序与业务验收", "未核范围、待核实与争议", "证据索引与技术附录", "版本、补充记录与报告评分"];
const body = "# 业务流程重大问题评估报告（隔离合成夹具）\n\n" + headings.map((heading, index) => "## " + (index + 1) + "、" + heading + "\n\n" + (scenario === "unavailable" ? "无有效可读材料，本章未能分析；请补充授权业务范围与规则，不据空清单判断无问题。" : "合成情景：份额登记的确认与更正交接闭环待核，不是真实项目发现。业务目标、预期依据、影响、流程根因、反证、优化备选、风险及业务验收均需结合授权材料核实。".repeat(4))).join("\n\n");
const locationFor = (version: number) => "reports/refactor-assessment/cr230-run/v" + version + "/业务流程重大问题评估报告.md";
function report(version: number, saved = true): NodeRun {
  return { id: "report-" + version, nodeId: "report", title: reportSpec.title, type: "exec", status: "succeeded", attempt: version, reason: null, failureClass: null, startedAt: 1, endedAt: 2, executionTaskId: null, executionAttemptId: null, input: null, consumed: [], usage: { inputTokens: null, outputTokens: null, cacheTokens: null, cost: null }, config: reportSpec.config, output: body + "\n本版：v" + version, artifact: { kind: "assessment_report", report: { runId: "cr230-run", nodeRunId: "report-" + version, attempt: version, reportVersion: version, contentHash: "fixture-hash-" + version, coverage: scenario === "unavailable" ? "unavailable" : "partial", status: saved ? "generated" : "body_only", readBack: saved, relativePath: saved ? locationFor(version) : null, error: saved ? null : "合成文件保存失败，正文保留" } }, review: null };
}
const latest = report(scenario === "history" ? 3 : 1, scenario !== "save-failed");
const scoring = { ...report(latest.attempt), id: "score-" + latest.attempt, nodeId: "score", config: { assessmentStage: "score" }, output: null, artifact: { kind: "assessment_report_score", reportNodeRunId: latest.id, score: { runId: "cr230-run", reportVersion: latest.attempt, contentHash: "fixture-hash-" + latest.attempt, status: scenario === "score-failed" ? "not_scored" : "scored", reason: "合成供应商超时", total: 18, dimensions: { business: 8, impact: 4, evidence: 2, actionability: 2, structure: 2 }, summary: "报告仅18分仍完整可读；评分不控制交付", suggestions: ["补充业务规则依据与反证"] } } } as NodeRun;
const run = { id: "cr230-run", projectId: "cr230-fixture", flowId: "flow", name: "隔离报告", status: "succeeded", definition, nodes: scenario === "pending" ? [latest] : [latest, scoring], history: scenario === "history" ? [report(1), report(2)] : [] } as unknown as RunDetail;
const calls: any[] = []; let saveFailure = true;
host.__TAURI_INTERNALS__ = { invoke: async (command: string, args: any) => {
  calls.push({ command, args });
  if (command !== "orchestration_assessment_report") throw new Error("意外调用：" + command);
  await new Promise(resolve => setTimeout(resolve, 180));
  if (args.save && saveFailure) { saveFailure = false; throw new Error("合成首次保存被拒绝"); }
  return report(Number(args.nodeRunId.split("-").at(-1)));
}, transformCallback: () => 1, unregisterCallback: () => undefined };
host.CR230 = { calls };
installScrollbarReveal();
function Harness() {
  const [version, setVersion] = useState(latest.attempt);
  const [, setRefresh] = useState(0); host.CR230.refresh = () => setRefresh(value => value + 1);
  const selected = [...run.nodes, ...run.history].find(node => node.id === "report-" + version)!;
  return <main className="cr143-run-root"><p>CR230 软件组件隔离 · 合成夹具，不连接模型与用户库</p><DeliverableManifest definition={definition} run={run} /><Modal title="输出结果" onClose={() => undefined} width={560} footer={<button className="cr143-output-close" type="button">关闭</button>}><div className="cr143-output-detail"><h3>{reportSpec.title}</h3><p>来源节点：{reportSpec.title}</p>
    {scenario === "history" && <label>报告尝试<select aria-label="报告尝试" value={version} onChange={event => setVersion(Number(event.target.value))}>{[3, 2, 1].map(value => <option key={value} value={value}>v{value}</option>)}</select></label>}
    <AssessmentReport key={selected.id} run={run} node={{ ...selected }} />
  </div></Modal></main>;
}
createRoot(document.getElementById("root")!).render(<Harness />);
