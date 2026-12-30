// CR-221 / FEAT-031：模板 reverse@8 全层评分合同，及 reverse@7 等历史版本保留回归。
// 运行：node scripts/verify-cr221-template.mjs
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

const v8 = api.reverseTemplate([], [], [], 8, executors);
const v8Explicit = api.reverseTemplate([], [], [], 8, executors);
const v7 = api.reverseTemplate([], [], [], 7, executors);
const v6 = api.reverseTemplate([], [], [], 6, executors);
const v5 = api.reverseTemplate([], [], [], 5, executors);
const score8 = v8.nodes.find(node => node.id === "score");
const score7 = v7.nodes.find(node => node.id === "score");
const joinIndex8 = v8.nodes.findIndex(node => node.id === "documents-merge");
const scoreIndex8 = v8.nodes.findIndex(node => node.id === "score");
const endIndex8 = v8.nodes.findIndex(node => node.id === "end");
const v6Ids = ["start", "scan", "evidence-interaction", "evidence-service", "evidence-integration", "extract", "documents-fork", "prd", "lld", "db", "ui", "documents-merge", "end"];

check("历史显式 reverse@8 保留 14 节点与原评分合同", () => {
  assert.equal(v8.direction, "reverse");
  assert.equal(v8.nodes.length, 14);
  assert.equal(v8.nodes.find(node => node.id === "start").config.templateRef, "reverse");
  assert.equal(v8.nodes.find(node => node.id === "start").config.templateVersion, 8);
  assert.equal(v8.edges.some(edge => edge.kind === "return"), false);
  assert.equal(JSON.stringify(v8), JSON.stringify(v8Explicit));
  assert.ok(api.reverseTemplateDescription.includes("reverse@8"));
  assert.ok(api.reverseTemplateDescription.includes("史诗") && api.reverseTemplateDescription.includes("用户故事"));
  assert.ok(api.reverseTemplateDescription.includes("reverse@7") && api.reverseTemplateDescription.includes("保持"));
});

check("reverse@8 在 join 之后、end 之前包含非阻断 score 节点并升级 v2 合同", () => {
  assert.ok(score8);
  assert.equal(score8.type, "exec");
  assert.ok(score8.title.includes("评分"));
  assert.ok(joinIndex8 >= 0 && joinIndex8 < scoreIndex8 && scoreIndex8 < endIndex8);
  assert.ok(v8.edges.some(edge => edge.from === "documents-merge" && edge.to === "score"));
  assert.ok(v8.edges.some(edge => edge.from === "score" && edge.to === "end"));
  assert.equal(v8.edges.some(edge => edge.from === "documents-merge" && edge.to === "end"), false);
  assert.ok(score8.y > v8.nodes[joinIndex8].y && score8.y < v8.nodes[endIndex8].y);
  assert.equal(score8.config.required, false);
  assert.equal(score8.config.nonBlocking, true);
  assert.equal(score8.config.retries, 0);
  assert.equal(score8.config.scoreContract, "reverse-requirement-score-v2");
  assert.equal(score8.config.promptVersion, "reverse-score-v2");
  assert.equal(score8.config.reverseContract, undefined);
  assert.equal(score8.config.resultAction, undefined);
  assert.equal(score8.config.reverseArtifactSource, undefined);
  assert.ok(score8.config.input.includes("Epic") && score8.config.input.includes("Feature") && score8.config.input.includes("Story"));
  assert.ok(score8.config.outputLabel.includes("史诗") && score8.config.outputLabel.includes("特性") && score8.config.outputLabel.includes("用户故事"));
  assert.equal(score8.config.prompt, api.reverseTemplate([], [], [], 8, executors).nodes.find(node => node.id === "score").config.prompt);
});

check("reverse@8 提示词覆盖 Epic/Feature/Story、严格 JSON 契约、历史不回溯与观测声明", () => {
  const prompt = score8.config.prompt;
  for (const needle of ["scores", "entityId", "kind", "EPIC-…|FEAT-…|STORY-…", "epic|feature|story", "semantics", "summary", "宿主封存", "未提供的材料", "不回溯历史遗留条目", "create/update/reconciled", "仅允许 entityId/kind/semantics/summary 四个字段", "不得写需求", "0-100", "整批拒绝", "未列出的目标由宿主记未评分", "Epic 聚合"]) {
    assert.ok(prompt.includes(needle), `缺少提示词约束：${needle}`);
  }
  assert.ok(prompt.includes('{"scores":[{"entityId":"EPIC-…|FEAT-…|STORY-…","kind":"epic|feature|story","semantics":0-100,"summary":"≤200字"}]}'));
  assert.equal(prompt.includes("featureId"), false);
  for (const oldOnly of ["仅对本次逆向自动登记（create/update）的 Feature 做观测性评分", "Feature 的能力完整性"]) assert.equal(prompt.includes(oldOnly), false);
});

check("reverse@7 显式版本保留 14 节点与 Feature-only v1 合同（不自动迁移）", () => {
  assert.equal(v7.direction, "reverse");
  assert.equal(v7.nodes.length, 14);
  assert.equal(v7.nodes.find(node => node.id === "start").config.templateVersion, 7);
  assert.ok(score7);
  assert.equal(score7.config.required, false);
  assert.equal(score7.config.nonBlocking, true);
  assert.equal(score7.config.retries, 0);
  assert.equal(score7.config.scoreContract, "reverse-feature-score-v1");
  assert.equal(score7.config.promptVersion, "reverse-score-v1");
  assert.ok(v7.edges.some(edge => edge.from === "documents-merge" && edge.to === "score"));
  assert.ok(v7.edges.some(edge => edge.from === "score" && edge.to === "end"));
  assert.equal(v7.edges.some(edge => edge.from === "documents-merge" && edge.to === "end"), false);
  const prompt = score7.config.prompt;
  for (const needle of ["scores", "featureId", "semantics", "summary", "宿主封存", "未提供的材料", "不得编造", "不得写需求", "0-100", "整批拒绝"]) assert.ok(prompt.includes(needle), `v1 缺少提示词约束：${needle}`);
  assert.ok(prompt.includes('{"scores":[{"featureId":"FEAT-…","semantics":0-100,"summary":"≤200字"}]}'));
  assert.equal(prompt.includes("entityId"), false);
  assert.ok(score7.config.input.includes("已登记 Feature") && !score7.config.input.includes("Epic"));
  assert.ok(score7.config.outputLabel.includes("Feature") && !score7.config.outputLabel.includes("史诗"));
});

check("reverse@8 与 reverse@7 除 score 节点合同外节点结构与连线保持一致", () => {
  assert.deepEqual(v8.nodes.map(node => node.id), v7.nodes.map(node => node.id));
  assert.deepEqual(v8.edges.map(edge => [edge.from, edge.to, edge.condition ?? null, edge.kind ?? null]), v7.edges.map(edge => [edge.from, edge.to, edge.condition ?? null, edge.kind ?? null]));
  const strip = (node) => { const copy = JSON.parse(JSON.stringify(node)); if (copy.id === "start") delete copy.config.templateVersion; return JSON.stringify(copy); };
  for (const id of v8.nodes.map(node => node.id).filter(id => id !== "score")) {
    const a = v8.nodes.find(node => node.id === id);
    const b = v7.nodes.find(node => node.id === id);
    assert.equal(strip(a), strip(b), `非评分节点 ${id} 除 start.templateVersion 外应保持`);
  }
  assert.equal(v8.nodes.find(node => node.id === "start").config.templateVersion, 8);
  assert.equal(v7.nodes.find(node => node.id === "start").config.templateVersion, 7);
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

check("isSixStepReverse 识别 reverse@6、reverse@7 与 reverse@8", () => {
  assert.equal(api.isSixStepReverse(v6), true);
  assert.equal(api.isSixStepReverse(v7), true);
  assert.equal(api.isSixStepReverse(v8), true);
  assert.equal(api.isSixStepReverse(api.flowTemplate("forward", [], [], [], executors)), false);
});

console.log(JSON.stringify({ passed: checks.length, checks }, null, 2));
