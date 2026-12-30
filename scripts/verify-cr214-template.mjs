import assert from "node:assert/strict";
import { build } from "esbuild";

const result = await build({
  stdin: { contents: 'export * from "./src/modules/orchestration/templates.ts"; export * from "./src/modules/orchestration/types.ts";', resolveDir: process.cwd() },
  bundle: true, write: false, platform: "node", format: "esm", logLevel: "error",
});
const api = await import(`data:text/javascript;base64,${Buffer.from(result.outputFiles[0].contents).toString("base64")}`);
const checks = [];
const check = (name, run) => { run(); checks.push(name); };

const model = id => ({ protocol: "openai", providerId: "provider", providerName: "Fixture", modelRowId: `${id}-row`, modelId: id, displayName: id, defaultEffort: "medium", efforts: { off: null, medium: "medium" } });
const permission = (id, name) => ({ id, name, description: name });
const executors = [
  { id: "writable", displayName: "Writable", available: true, reason: null, models: [model("write-model")], permissions: [permission("default", "默认"), permission("agent", "代理")], defaultPermission: "agent" },
  { id: "reader", displayName: "Reader", available: true, reason: null, models: [model("read-model")], permissions: [permission("default", "默认"), permission("plan", "规划模式")], defaultPermission: "agent" },
];
const definition = api.refactorAssessmentLegacyTemplate([], [], [], executors);
const nodes = new Map(definition.nodes.map(node => [node.id, node]));
const normal = definition.edges.filter(edge => edge.kind !== "return"), returns = definition.edges.filter(edge => edge.kind === "return");

check("template ref and manual default", () => {
  assert.equal(definition.direction, "forward");
  assert.equal(definition.origin, "manual");
  assert.equal(nodes.get("start").config.templateRef, "refactor-assessment");
  // BUG-074：内置模板标识不得被默认逆向模板校验误判；该值须保持 refactor-assessment 前缀。
  assert.equal(nodes.get("start").config.templateId, "refactor-assessment@1");
  assert.equal(nodes.get("start").config.templateVersion, 1);
  assert.equal(nodes.get("start").config.trigger, "manual");
});
check("nine-node analysis topology", () => {
  assert.deepEqual([...nodes.keys()], ["start", "baseline", "design", "defects", "merge", "review", "decision", "report", "end"]);
  assert.equal(definition.nodes.length, 9);
  assert.equal(normal.length, 9);
  assert.equal(returns.length, 1);
  assert.equal(normal.filter(edge => edge.from === "baseline").length, 2);
  assert.equal(returns[0].from, "decision");
  assert.equal(returns[0].to, "merge");
  assert.equal(returns[0].condition, "false");
  assert.equal(nodes.get("decision").config.source, "review");
});
check("analysis runs on frozen source with plan permission", () => {
  for (const id of ["baseline", "design", "defects", "merge", "review", "report"]) {
    assert.equal(nodes.get(id).config.sourceScope, "project-source", id);
    assert.equal(nodes.get(id).config.readOnlyAnalysis, true, id);
  }
  for (const id of ["baseline", "design", "defects", "merge", "report"]) assert.equal(nodes.get(id).config.permission, "plan", id);
  for (const id of ["baseline", "design", "defects", "merge", "report"]) assert.equal(nodes.get(id).config.outputDraft, false, id);
});
check("only plan-capable executor is selected", () => {
  assert.equal(api.refactorAssessmentExecutors(executors).map(item => item.id).join(","), "reader");
  for (const id of ["baseline", "design", "defects", "merge", "report"]) assert.equal(nodes.get(id).config.cli, "reader", id);
  assert.equal(nodes.get("review").config.members.every(member => member.cli === "reader" && member.permission === "plan" && member.role.trim()), true);
});
check("review and decision stay bounded and independent", () => {
  assert.equal(nodes.get("review").config.rule, "all_pass");
  assert.equal(nodes.get("review").config.members.length, 2);
  assert.equal(new Set(nodes.get("review").config.members.map(member => member.id)).size, 2);
  assert.equal(nodes.get("decision").config.maxReturns, 2);
  assert.equal(nodes.get("decision").config.onReturnLimit, "continue");
});
check("prompts keep the severity gate and report boundaries", () => {
  const design = String(nodes.get("design").config.prompt);
  const defects = String(nodes.get("defects").config.prompt);
  const report = String(nodes.get("report").config.prompt);
  assert.match(design, /文件大|命名|代码写法/);
  assert.match(defects, /核心流程不可用|数据损坏/);
  assert.match(report, /未核范围/);
  assert.match(report, /不自动写入项目或需求/);
});
check("existing templates retain their topology", () => {
  assert.deepEqual(api.flowTemplate("blank", [], [], [], executors).nodes.map(node => node.type), ["start", "end"]);
  const forward = api.flowTemplate("forward", [], [], [], executors);
  assert.equal(forward.nodes.length, 7);
  assert.equal(forward.edges.filter(edge => edge.kind === "return").length, 1);
});
check("template instances are independent", () => {
  const first = api.flowTemplate("refactor-assessment", [], [], [], executors);
  const second = api.flowTemplate("refactor-assessment", [], [], [], executors);
  first.nodes.find(node => node.id === "design").config.prompt = "独立修改";
  assert.notEqual(second.nodes.find(node => node.id === "design").config.prompt, "独立修改");
});
check("non-plan executors alone cannot provide a writable fallback", () => {
  const writableOnly = api.flowTemplate("refactor-assessment", [], [], [], [executors[0]]);
  assert.equal(api.refactorAssessmentExecutors([executors[0]]).length, 0);
  assert.equal(writableOnly.nodes.find(node => node.id === "baseline").config.cli, "");
  assert.equal(writableOnly.nodes.find(node => node.id === "baseline").config.permission, "plan");
});

console.log(JSON.stringify({ checks: checks.length, passed: true, names: checks }));
