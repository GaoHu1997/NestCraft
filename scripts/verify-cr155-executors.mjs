import assert from "node:assert/strict";
import { build } from "esbuild";

const source = [
  'export * from "./src/modules/orchestration/executors.ts";',
  'export * from "./src/modules/orchestration/templates.ts";',
  'export * from "./src/modules/orchestration/types.ts";',
].join("\n");
const result = await build({ stdin: { contents: source, resolveDir: process.cwd() }, bundle: true, write: false, platform: "node", format: "esm", logLevel: "error" });
const api = await import(`data:text/javascript;base64,${Buffer.from(result.outputFiles[0].contents).toString("base64")}`);
const checks = [];
const check = (name, fn) => { fn(); checks.push(name); };
const model = (id, effort = "medium") => ({ providerId: "provider-a", providerName: "Fixture", protocol: "openai", modelRowId: id, modelId: id, displayName: id, vision: false, defaultEffort: effort, efforts: { off: null, medium: effort }, contextWindow: 32768, maxTokens: 4096 });
const permissions = [{ id: "plan", name: "规划模式", description: "只读" }];
const executors = [
  { id: "codex", displayName: "Codex", available: true, reason: null, models: [model("codex-model")], permissions, defaultPermission: "plan" },
  { id: "claude", displayName: "Claude", available: true, reason: null, models: [model("claude-model")], permissions, defaultPermission: "plan" },
  { id: "grok", displayName: "Grok", available: false, reason: "认证未完成", models: [model("grok-model")], permissions, defaultPermission: "plan" },
];
check("null effort mapping exposes off", () => assert.deepEqual(api.modelEfforts(executors[0].models[0]), ["off", "medium"]));
check("invalid backend default permission remains empty", () => {
  const executor = { ...executors[0], defaultPermission: "" };
  assert.equal(api.defaultPermissionForExecutor(executor), "");
  assert.equal(api.defaultSelection([executor]).permission, "");
});
check("preferred unavailable executor is not selected", () => assert.equal(api.defaultSelection(executors, "grok").cli, "codex"));
check("exact executor owns model options", () => {
  assert.equal(api.selectionState(executors, { cli: "codex", providerId: "provider-a", model: "claude-model" }).staleModel, true);
  assert.equal(api.selectionState(executors, { cli: "codex", providerId: "provider-a", model: "codex-model", effort: "off" }).staleEffort, false);
});
check("stale selections are preserved", () => {
  const state = api.selectionState(executors, { cli: "missing", providerId: "p", model: "old", effort: "xhigh", permission: "full" });
  assert.equal(state.staleCli, true); assert.equal(state.staleModel, true); assert.equal(state.staleEffort, true); assert.equal(state.stalePermission, true);
});
check("reverse@8 auto-registers requirements, generates four design documents and appends non-blocking score", () => {
  const flow = api.flowTemplate("reverse", [], [], [], executors);
  assert.equal(flow.direction, "reverse");
  assert.equal(flow.nodes.length, 14);
  assert.equal(flow.nodes.find(node => node.id === "start").config.templateVersion, 8);
  assert.equal(flow.nodes.find(node => node.id === "extract").config.resultAction, "register-requirements");
  assert.deepEqual(flow.nodes.filter(node => node.config.documentKind).map(node => node.config.documentKind), ["prd", "lld", "db", "ui"]);
  assert.equal(flow.nodes.filter(node => node.type === "review").length, 0);
  const score = flow.nodes.find(node => node.id === "score");
  assert.ok(score);
  assert.equal(score.config.required, false);
  assert.ok(flow.edges.some(edge => edge.from === "documents-merge" && edge.to === "score"));
  assert.ok(flow.edges.some(edge => edge.from === "score" && edge.to === "end"));
});
check("reverse@6 explicit version keeps 13 nodes without score", () => {
  const flow = api.reverseTemplate([], [], [], 6, executors);
  assert.equal(flow.nodes.length, 13);
  assert.equal(flow.nodes.find(node => node.id === "start").config.templateVersion, 6);
  assert.equal(flow.nodes.some(node => node.id === "score"), false);
  assert.ok(flow.edges.some(edge => edge.from === "documents-merge" && edge.to === "end"));
});
check("new review template uses same executor source", () => {
  const flow = api.flowTemplate("forward", [], [], [], executors);
  const review = flow.nodes.find(node => node.type === "review");
  assert.ok(review);
  assert.equal(review.config.members[0].cli, "codex");
  assert.equal(review.config.members[1].cli, "claude");
  assert.equal(new Set(review.config.members.map(member => member.id)).size, 2);
});
check("isSixStepReverse recognizes reverse@6, reverse@7 and reverse@8", () => {
  assert.equal(api.isSixStepReverse(api.flowTemplate("reverse", [], [], [], executors)), true);
  assert.equal(api.isSixStepReverse(api.reverseTemplate([], [], [], 7, executors)), true);
  assert.equal(api.isSixStepReverse(api.reverseTemplate([], [], [], 6, executors)), true);
});
console.log(`CR155 executors ${checks.length}/${checks.length} passed`);
