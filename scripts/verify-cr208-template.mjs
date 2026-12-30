import assert from "node:assert/strict";
import { build } from "esbuild";

const source = [
  'export * from "./src/modules/orchestration/templates.ts";',
  'export * from "./src/modules/orchestration/types.ts";',
].join("\n");
const result = await build({ stdin: { contents: source, resolveDir: process.cwd() }, bundle: true, write: false, platform: "node", format: "esm", logLevel: "error" });
const api = await import(`data:text/javascript;base64,${Buffer.from(result.outputFiles[0].contents).toString("base64")}`);
const checks = [];
const check = (name, fn) => { fn(); checks.push(name); };

const model = { providerId: "provider-a", providerName: "Fixture", protocol: "openai", modelRowId: "m1", modelId: "fixture-model", displayName: "Fixture", vision: false, defaultEffort: "medium", efforts: { off: null, medium: "medium" }, contextWindow: 32768, maxTokens: 4096 };
const permissions = [{ id: "plan", name: "只读", description: "只读" }, { id: "default", name: "默认", description: "原生默认" }, { id: "agent", name: "代理", description: "工作区写入" }];
const executors = ["codex", "claude", "grok"].map(id => ({ id, displayName: id, available: true, reason: null, models: [{ ...model, modelRowId: `${id}-row` }], permissions, defaultPermission: "plan" }));

const v7 = api.reverseTemplate([], [], [], 7, executors);
const v6 = api.reverseTemplate([], [], [], 6, executors);
const v5 = api.reverseTemplate([], [], [], 5, executors);
const score = v7.nodes.find(node => node.id === "score");
const joinIndex = v7.nodes.findIndex(node => node.id === "documents-merge");
const scoreIndex = v7.nodes.findIndex(node => node.id === "score");
const endIndex = v7.nodes.findIndex(node => node.id === "end");
const v6Ids = ["start", "scan", "evidence-interaction", "evidence-service", "evidence-integration", "extract", "documents-fork", "prd", "lld", "db", "ui", "documents-merge", "end"];

check("显式 reverse@7 保留 14 节点（CR-221 起默认新建版本为 reverse@8，v7 合同不变）", () => {
  assert.equal(v7.direction, "reverse");
  assert.equal(v7.nodes.length, 14);
  assert.equal(v7.nodes.find(node => node.id === "start").config.templateRef, "reverse");
  assert.equal(v7.nodes.find(node => node.id === "start").config.templateVersion, 7);
  assert.equal(v7.edges.some(edge => edge.kind === "return"), false);
});

check("reverse@7 在 join 之后、end 之前包含 score 节点", () => {
  assert.ok(score);
  assert.equal(score.type, "exec");
  assert.ok(score.title.includes("评分"));
  assert.ok(joinIndex >= 0 && joinIndex < scoreIndex && scoreIndex < endIndex);
  assert.ok(v7.edges.some(edge => edge.from === "documents-merge" && edge.to === "score"));
  assert.ok(v7.edges.some(edge => edge.from === "score" && edge.to === "end"));
  assert.equal(v7.edges.some(edge => edge.from === "documents-merge" && edge.to === "end"), false);
  assert.ok(score.y > v7.nodes[joinIndex].y && score.y < v7.nodes[endIndex].y);
});

check("score 节点声明非阻断且不携带文件/登记动作", () => {
  assert.equal(score.config.required, false);
  assert.equal(score.config.nonBlocking, true);
  assert.equal(score.config.scoreContract, "reverse-feature-score-v1");
  assert.equal(score.config.promptVersion, "reverse-score-v1");
  assert.equal(score.config.reverseContract, undefined);
  assert.equal(score.config.resultAction, undefined);
  assert.equal(score.config.reverseArtifactSource, undefined);
  assert.equal(score.config.retries, 0);
});

check("score 提示词契约包含 JSON 输出与禁止写需求/编造 Feature ID", () => {
  const prompt = score.config.prompt;
  for (const needle of ["scores", "featureId", "semantics", "summary", "宿主封存", "未提供的材料", "不得编造", "不得写需求", "0-100"]) {
    assert.ok(prompt.includes(needle), `缺少提示词约束：${needle}`);
  }
  assert.ok(prompt.includes('{"scores":[{"featureId":"FEAT-…","semantics":0-100,"summary":"≤200字"}]}'));
  assert.ok(prompt.includes("整批拒绝"));
});

check("reverse@6 显式版本保持 13 节点且无 score", () => {
  assert.equal(v6.nodes.length, 13);
  assert.equal(v6.nodes.find(node => node.id === "start").config.templateVersion, 6);
  assert.equal(v6.nodes.some(node => node.id === "score"), false);
  assert.deepEqual(v6.nodes.map(node => node.id), v6Ids);
  assert.ok(v6.edges.some(edge => edge.from === "documents-merge" && edge.to === "end"));
  assert.equal(v6.edges.some(edge => edge.from === "score" || edge.to === "score"), false);
});

check("reverse@5 及更早旧模板契约不变", () => {
  assert.equal(v5.nodes.length, 18);
  assert.equal(v5.nodes.some(node => node.id === "score"), false);
  assert.equal(v5.nodes.find(node => node.id === "start").config.templateVersion, 5);
});

check("isSixStepReverse 识别 reverse@6 与 reverse@7", () => {
  assert.equal(api.isSixStepReverse(v6), true);
  assert.equal(api.isSixStepReverse(v7), true);
});

console.log(JSON.stringify({ passed: checks.length, checks }, null, 2));
