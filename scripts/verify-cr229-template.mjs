import assert from "node:assert/strict";
import fs from "node:fs/promises";
import { build } from "esbuild";

const result = await build({ stdin: { contents: 'export * from "./src/modules/orchestration/templates.ts"; export * from "./src/modules/orchestration/types.ts";', resolveDir: process.cwd() }, bundle: true, write: false, platform: "node", format: "esm", logLevel: "error" });
const api = await import(`data:text/javascript;base64,${Buffer.from(result.outputFiles[0].contents).toString("base64")}`);
const checks = [];
const check = (name, verify) => { verify(); checks.push(name); };
const current = api.flowTemplate("reverse", [], [], [], []);
const explicit = api.reverseTemplate([], [], [], 9, []);
const previous = api.reverseTemplate([], [], [], 8, []);
const savedPrevious = JSON.stringify(previous);
const start = definition => definition.nodes.find(node => node.id === "start").config;
check("前端默认/显式reverse@9一致且保留14节点", () => {
  assert.deepEqual(current, explicit);
  assert.equal(current.nodes.length, 14);
  assert.equal(start(current).templateVersion, 9);
  assert.equal(start(current).reverseQualityContract, "reverse-quality-v1");
  assert.equal(start(current).reverseTransport, "frozen-facts-v1");
});
check("扫描包含逐动作合同与写入反查", () => {
  const prompt = current.nodes.find(node => node.id === "scan").config.prompt;
  for (const term of ["insert/update/delete", "actions:[", "businessObject", "entryRefs", "无界面写接口", "新增/修改covered"]) assert.ok(prompt.includes(term), term);
});
check("取证/构树包含动作映射、非占位名称和聚合正反例", () => {
  for (const node of current.nodes.filter(node => node.id.startsWith("evidence-") || node.id === "extract")) {
    for (const term of ["actionDispositions", "actionIds", "禁止待核验", "新建订单页面", "审批退款", "审计全量", "merge/retain"]) assert.ok(node.config.prompt.includes(term), `${node.id}:${term}`);
  }
});
check("三层评分继续非阻断且不新增模型汇总节点", () => {
  const score = current.nodes.find(node => node.id === "score");
  assert.equal(score.config.scoreContract, "reverse-requirement-score-v2");
  assert.equal(score.config.nonBlocking, true);
  assert.equal(score.config.required, false);
  assert.equal(current.nodes.some(node => node.id === "summary"), false);
});
check("v8及以前不自动迁移/注入质量字段", () => {
  api.reverseTemplate([], [], [], 9, []);
  assert.equal(JSON.stringify(previous), savedPrevious);
  for (const version of [5, 6, 7, 8]) {
    const legacy = api.reverseTemplate([], [], [], version, []);
    assert.equal(start(legacy).templateVersion, version);
    assert.equal(start(legacy).reverseQualityContract, undefined);
    assert.equal(legacy.nodes.find(node => node.id === "scan").config.prompt.includes("reverse@9："), false);
  }
});
const rust = await fs.readFile("src-tauri/src/commands/orchestration/runtime.rs", "utf8");
const facts = await fs.readFile("src-tauri/src/commands/orchestration/reverse_facts.rs", "utf8");
const run = await fs.readFile("src-tauri/src/commands/orchestration/run.rs", "utf8");
check("生产接线存在（静态检查，不冒充端到端模型执行）", () => {
  for (const call of ["reverse_facts::prepare_v9", "reverse_synthesis::synthesize_candidate_v9", "reverse_synthesis::validate_candidate_v9"]) assert.ok(rust.includes(call));
  for (const term of ["convert_quality_facts", "action_dispositions_incomplete", "action_fact_evidence_or_surface_mismatch"]) assert.ok(facts.includes(term));
  for (const term of ["persist_requirement_summary", "requirementSummaryArtifact", "read_back != summary"]) assert.ok(run.includes(term));
});
console.log(JSON.stringify({ passed: checks.length, total: checks.length, checks }, null, 2));
