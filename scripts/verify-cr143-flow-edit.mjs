import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { execFileSync } from "node:child_process";
import { build } from "esbuild";

const importBundle = async (contents, resolveDir = process.cwd()) => {
  const result = await build({ stdin: { contents, resolveDir, loader: "ts" }, bundle: true, write: false, platform: "node", format: "esm", logLevel: "error" });
  return import(`data:text/javascript;base64,${Buffer.from(result.outputFiles[0].contents).toString("base64")}`);
};
const methods = await importBundle([
  'export * from "./src/modules/orchestration/flow-edit.ts";',
  'export * from "./src/modules/orchestration/templates.ts";',
  'export * from "./src/modules/orchestration/types.ts";',
  'export * from "./src/modules/orchestration/draft-save.ts";',
].join("\n"));

// Repository history supplies an actual saved-template fixture. Only the historical
// generator is loaded; all editing/identification assertions exercise today's helpers.
// This never rewrites production templates or treats historical Claude-only policy
// as the current CR-155 execution policy.
const historyRef = "5f305b0bc8d7d4d41a3834898931f865f2da88e8";
const historySource = execFileSync("git", ["show", `${historyRef}:src/modules/orchestration/templates.ts`], { encoding: "utf8", maxBuffer: 2 * 1024 * 1024 });
const history = await importBundle(historySource, path.resolve("src/modules/orchestration"));
const model = { protocol: "openai", providerId: "fixture", providerName: "Fixture", modelRowId: "fixture-row", modelId: "fixture-model", displayName: "Fixture model", defaultEffort: "medium", efforts: { off: null, medium: "medium" } };
const permissions = [{ id: "default", name: "默认", description: "原生默认" }, { id: "agent", name: "代理", description: "工作区写入" }];
const exact = ["grok", "kimi", "mimo"].map(id => ({ id, displayName: id, available: true, reason: null, models: [{ ...model, modelRowId: `${id}-row` }], permissions, defaultPermission: "default" }));
const make = kind => methods.newNode(kind, 0, [], [], [], exact);
const clone = value => structuredClone(value);
const checks = [];
const check = (name, work) => { work(); checks.push(name); };
const blank = methods.flowTemplate("blank", [], [], [], exact);
const flow = methods.insertOnEdge(blank, blank.edges[0].id, "exec", make).definition;
const work = flow.nodes.find(node => node.type === "exec");

check("空白模板只有开始结束及一条正常边", () => {
  assert.deepEqual(blank.nodes.map(node => node.type), ["start", "end"]);
  assert.equal(blank.edges.length, 1); assert.equal(methods.hasDependencyCycle(blank), false);
});
check("普通依赖环不能创建且拒绝操作不改变原图", () => {
  const before = JSON.stringify(flow);
  assert.throws(() => methods.setDependencies(flow, "start", [work.id]), /循环/);
  assert.equal(JSON.stringify(flow), before);
});
check("开始与结束不能删除", () => {
  assert.throws(() => methods.removeFromFlow(flow, "start"));
  assert.throws(() => methods.removeFromFlow(flow, "end"));
});
check("前置依赖拒绝自身、未知节点与结束节点", () => {
  for (const id of [work.id, "missing", "end"]) assert.throws(() => methods.setDependencies(flow, work.id, [id]), /前置节点无效/);
});
check("单列汇聚插入删除后保持连通且无环", () => {
  const joined = methods.insertOnEdge(flow, flow.edges.at(-1).id, "join", make);
  const removed = methods.removeFromFlow(joined.definition, joined.nodeId);
  assert.equal(removed.nodes.length, flow.nodes.length);
  assert.ok(removed.edges.some(edge => edge.from === work.id && edge.to === "end"));
  assert.equal(methods.hasDependencyCycle(removed), false);
});
check("退回线不能当作普通插入位置", () => {
  const forward = methods.flowTemplate("forward", [], [], [], exact);
  assert.throws(() => methods.insertOnEdge(forward, forward.edges.find(edge => edge.kind === "return").id, "exec", make), /退回线/);
});
check("130个业务节点不触发产品上限", () => {
  let large = blank;
  for (let index = 0; index < 130; index++) large = methods.insertOnEdge(large, large.edges.at(-1).id, "exec", make).definition;
  assert.equal(large.nodes.length, 132); assert.equal(methods.hasDependencyCycle(large), false);
});
check("模板实例不修改模板与其它实例", () => {
  const first = methods.flowTemplate("reverse", [], [], [], exact), second = methods.flowTemplate("reverse", [], [], [], exact);
  first.nodes[1].config.prompt = "独立修改";
  assert.notEqual(second.nodes[1].config.prompt, first.nodes[1].config.prompt);
  assert.equal(second.nodes.some(node => node.type === "human"), false);
});
check("默认评审路径显式退回且正常边无环", () => {
  const forward = methods.flowTemplate("forward", [], [], [], exact);
  assert.equal(forward.edges.filter(edge => edge.kind === "return").length, 1);
  assert.equal(methods.hasDependencyCycle(forward), false);
});
check("执行与评审默认取同一可用目录而非Claude专用名单", () => {
  const forward = methods.flowTemplate("forward", [], [], [], exact);
  assert.equal(forward.nodes.find(node => node.type === "exec").config.cli, "grok");
  assert.deepEqual(forward.nodes.find(node => node.type === "review").config.members.map(member => member.cli), ["grok", "kimi"]);
  const repeated = methods.defaultConfig("review", [], [], [], [exact[0]]);
  assert.deepEqual(repeated.members.map(member => member.cli), ["grok", "grok"]);
  assert.equal(new Set(repeated.members.map(member => member.id)).size, 2);
});

const parallel = methods.insertOnEdge(flow, flow.edges.at(-1).id, "branch", make);
const parent = parallel.definition.nodes.find(node => node.id === parallel.nodeId);
const originalRoutes = methods.branchRoutes(parallel.definition, parent);
check("并行插入含两条独立执行分支并汇聚", () => {
  assert.equal(originalRoutes.length, 2);
  const join = parallel.definition.nodes.find(node => node.id === parent.config.joinId);
  assert.equal(join.type, "join");
  for (const route of originalRoutes) {
    const target = parallel.definition.edges.find(edge => edge.id === route.edgeId).to;
    assert.ok(parallel.definition.edges.some(edge => edge.from === target && edge.to === join.id));
  }
});
check("并行节点超过6分支仍可编辑", () => {
  const routes = [...originalRoutes, ...Array.from({ length: 9 }, (_, index) => ({ edgeId: crypto.randomUUID(), label: `新分支${index}`, scope: `范围${index}` }))];
  const value = methods.saveNodeDraft(parallel.definition, parent, [work.id], routes, make);
  assert.equal(methods.branchRoutes(value, parent).length, 11);
  assert.equal(methods.hasDependencyCycle(value), false);
  assert.equal(methods.branchRoutes(parallel.definition, parent).length, 2);
});
check("并行分支不能少于两路或留空名称", () => {
  assert.throws(() => methods.saveNodeDraft(parallel.definition, parent, [work.id], originalRoutes.slice(0, 1), make), /至少需要 2/);
  assert.throws(() => methods.saveNodeDraft(parallel.definition, parent, [work.id], [{ ...originalRoutes[0], label: " " }, originalRoutes[1]], make), /名称/);
});
check("并行汇聚不能单独删除但分支整体可安全删除", () => {
  assert.throws(() => methods.removeFromFlow(parallel.definition, parent.config.joinId), /分支节点一起/);
  const removed = methods.removeFromFlow(parallel.definition, parent.id);
  assert.equal(removed.nodes.length, flow.nodes.length); assert.equal(methods.hasDependencyCycle(removed), false);
});
check("插入评审自动建立独立判断与退回目标", () => {
  const inserted = methods.insertOnEdge(flow, flow.edges.at(-1).id, "review", make);
  const gate = inserted.definition.nodes.find(node => node.config.source === inserted.nodeId);
  assert.ok(gate); assert.equal(gate.config.maxReturns, 3);
  assert.equal(inserted.definition.edges.find(edge => edge.from === gate.id && edge.kind === "return").to, work.id);
  const removed = methods.removeFromFlow(inserted.definition, inserted.nodeId);
  assert.equal(removed.nodes.some(node => node.id === gate.id), false);
});

const detail = { id: "flow", projectId: "p", scope: "code", name: "旧", description: "原描述", revision: 1, enabled: true, nextRuns: [123], definition: blank };
check("自动保存返回旧编辑时保留最新草稿与新revision", () => {
  const sent = methods.changedDraft(methods.savedDraft(detail), { ...detail, name: "已发送" });
  const current = methods.changedDraft(sent, { ...sent.detail, name: "最新", description: "最新描述", definition: flow });
  const applied = methods.applySavedDraft(current, sent, { ...sent.detail, revision: 2 });
  assert.equal(applied.detail.name, "最新"); assert.equal(applied.detail.description, "最新描述");
  assert.deepEqual(applied.detail.definition, flow); assert.equal(applied.detail.revision, 2);
  assert.equal(applied.dirty, true); assert.equal(applied.status, "pending");
});
check("同一编辑保存成功时接受服务端结果且清dirty", () => {
  const sent = methods.changedDraft(methods.savedDraft(detail), { ...detail, name: "新名" });
  const applied = methods.applySavedDraft(sent, sent, { ...sent.detail, revision: 2 });
  assert.equal(applied.detail.revision, 2); assert.equal(applied.edit, sent.edit);
  assert.equal(applied.dirty, false); assert.equal(applied.status, "saved");
});
check("更改定时草稿暂停未来执行且保存输入保留revision", () => {
  const changed = methods.changedDraft(methods.savedDraft(detail), { ...detail, description: "编辑" });
  assert.equal(changed.detail.enabled, false); assert.deepEqual(changed.detail.nextRuns, []);
  const payload = methods.draftSaveInput(changed);
  assert.equal(payload.revision, 1); assert.equal(payload.projectId, "p"); assert.equal(payload.description, "编辑");
  assert.equal(payload.dirty, undefined); assert.equal(payload.status, undefined);
});

// 默认模板已升级为 reverse@8（CR-221）；此段保留 reverse@6 显式版本的原契约回归。
const reverse = methods.reverseTemplate([], [], [], 6, exact);
const reverseNode = id => reverse.nodes.find(node => node.id === id);
const evidenceIds = ["evidence-interaction", "evidence-service", "evidence-integration"];
const producers = ["scan", ...evidenceIds, "extract"];
check("当前reverse@6自动登记并补齐四类设计资料且不含人工评审门", () => {
  assert.equal(reverse.direction, "reverse"); assert.equal(reverseNode("start").config.templateVersion, 6);
  assert.equal(reverse.nodes.length, 13); assert.equal(reverse.edges.length, 17);
  assert.equal(reverse.nodes.some(node => ["review", "human"].includes(node.type)), false);
  assert.deepEqual(reverse.nodes.filter(node => node.config.documentKind).map(node => node.config.documentKind), ["prd", "lld", "db", "ui"]);
  assert.equal(reverseNode("extract").config.candidateMode, "auto-register");
  assert.equal(reverseNode("extract").config.resultAction, "register-requirements");
  assert.equal(methods.isSixStepReverse(reverse), true); assert.equal(methods.hasDependencyCycle(reverse), false);
});
check("reverse@6三槽边界与设计资料并行汇聚依赖完整", () => {
  assert.deepEqual(reverse.edges.filter(edge => edge.from === "scan").map(edge => edge.to), evidenceIds);
  assert.deepEqual(reverse.edges.filter(edge => edge.to === "extract").map(edge => edge.from), evidenceIds);
  assert.equal(reverse.edges.some(edge => edge.from === "scan" && edge.to === "extract"), false);
  assert.ok(reverse.edges.some(edge => edge.from === "extract" && edge.to === "documents-fork"));
  assert.deepEqual(reverse.edges.filter(edge => edge.from === "documents-fork").map(edge => edge.to), ["prd", "lld", "db", "ui"]);
  assert.deepEqual(reverse.edges.filter(edge => edge.to === "documents-merge").map(edge => edge.from), ["prd", "lld", "db", "ui"]);
  assert.ok(reverse.edges.some(edge => edge.from === "documents-merge" && edge.to === "end"));
});
check("reverse@6设计资料缺交视为未完成且无前端可省UI", () => {
  for (const id of ["prd", "lld", "db", "ui"]) {
    const config = reverseNode(id).config;
    assert.equal(config.resultAction, "write-design-documents");
    for (const text of ["本资料是本次逆向运行的必需交付", "缺失必交资料视为本次运行未完成", "PRD、LLD 必须产出正文", "UI 仅在项目确认没有前端时才可为空"]) assert.ok(config.prompt.includes(text), `${id}: ${text}`);
  }
});
check("reverse@6沿用完整冻结域与原始预算标识", () => {
  const start = reverseNode("start").config;
  for (const [key, expected] of Object.entries({ parallelism: 2, scanBatchVersion: 1, scanInventoryStrategy: "entry-map-delta-v1", reverseTransport: "frozen-facts-v1", reverseMode: "augment-existing", reverseAugmentationVersion: 1 })) assert.equal(start[key], expected);
  for (const id of producers) { assert.equal(reverseNode(id).config.timeoutSec, 3600); assert.equal(reverseNode(id).config.retries, 0); }
});
check("当前producer权限与模型默认值来自exact目录", () => {
  for (const id of producers) {
    const config = reverseNode(id).config;
    assert.equal(config.cli, "grok"); assert.equal(config.permission, "default"); assert.equal(config.effort, "medium");
    assert.equal(config.sourceScope, "project-source"); assert.equal(config.inputMode, "ancestors");
  }
});
check("文件合同分页和结构化AC具备必要字段", () => {
  for (const [index, id] of producers.entries()) {
    const config = reverseNode(id).config;
    assert.equal(config.reverseContract, index === 0 ? "inventory" : id === "extract" ? "requirements" : "capability");
    assert.equal(config.reverseArtifactSource, "workspace_files");
    for (const text of ["pagination:{pageNumber,totalPages}", ".nestcraft-output/page-001.json", "完整封套", "实际加载全部必需原件"]) assert.ok(config.prompt.includes(text), `${id}: ${text}`);
    assert.equal(config.reverseOutput, undefined); assert.equal(config.reverseRequiredFacet, undefined);
  }
  for (const id of evidenceIds) {
    assert.equal(reverseNode(id).config.reverseFacet, id.replace("evidence-", ""));
    for (const text of ["nodeId", "recovery", "dispositions", "notApplicable"]) assert.ok(reverseNode(id).config.prompt.includes(text));
  }
  for (const text of ["acceptanceCriteria", "acceptanceCriteriaIds", "given,when,then", "coverage", "evidenceRefs", "parentId"]) assert.ok(reverseNode("extract").config.prompt.includes(text));
});
check("返工回执证据属于同页顶层证据表", () => {
  for (const id of producers) for (const text of ["每项回执的evidenceRefs至少含一个ID", "所有ID必须出现在同一页顶层evidenceRefs中", "回执与其证据放在同一页", "partial/blocked也必须附上本次可核实的证据", "没有返工任务时issueReceipts为空数组"]) assert.ok(reverseNode(id).config.prompt.includes(text), `${id}: ${text}`);
});
check("取证空维度必须有完整路径核查而非猜测不存在业务", () => {
  for (const id of evidenceIds) for (const text of ["宿主注入的允许surfaceId", "禁止新增、猜测或重编号", "全部冻结路径已checked", "仍有未核验路径时先续扫入口账本", "notApplicable:null"]) assert.ok(reverseNode(id).config.prompt.includes(text), `${id}: ${text}`);
});
check("producer保留ASCII编号前缀引用和小页预算合同", () => {
  const contract = ["surface/evidence/capability/Epic/Feature/Story/AC/domain ID仅1～120个ASCII", "[A-Za-z0-9_-]", "scan-S001", "scan-V001", "evidence-service-C001", "禁止点号(dot)、冒号(colon)、空格或中文", "仅限制ID，不限制中文标题或源码path", "新ID使用生产节点前缀", "逐字复用已有ID，未知映射不得猜修", "refs值仅用真实证据ID", "unknown无证据写unknowns，不造surface或虚构引用", "kind、schemaVersion:1及本合同所有必需数组每页不省", "totalPages一致", "不混用result.json与分页文件", "共享元数据仅首页声明或所有声明页完全一致", "分页条数由当前节点schema决定，不复制其他节点专属字段", "Write完整JSON正文目标<=16KiB", "现有8192输出预算", "超限继续新页或分次完整写，不截尾、不减少分母", "先保存并校验完整页再下一页", "全量key、refs、filePaths、page总数", "JSON完整只读派生视图", "原件hash绑定不变，视图不是摘要"];
  const design = fs.readFileSync("docs/UI/orchestration-cr143/app.js", "utf8");
  for (const text of contract) {
    assert.ok(design.includes(text), `现有设计缺合同: ${text}`);
    for (const id of producers) assert.ok(reverseNode(id).config.prompt.includes(text), `${id}: ${text}`);
  }
  for (const id of producers) assert.match(reverseNode(id).config.prompt, /按其path\/hash(?:完整分页读取|分页读全)/);
});
check("scan增量处置保留完整路径分母和未核状态", () => {
  const prompt = reverseNode("scan").config.prompt;
  for (const text of ["首域提供全局profile，其余域/页省略", "禁止逐域改变profile或替换schema", "业务domain放surfaces.domainId", "entry-map-delta-v1只输出pathUpdates增量，不写checkedPaths", "path从完整frozen source index逐字复制", "完整sourcePath账本与源码均保留", "未更新路径明确status=unresolved", "reason=入口扫描未核查此路径正文", "输出字段evidenceRefs:[]", "绝不默认checked", "空白、测试支撑、低排名及无surface路径均留在分母", "未读完整file不能因读过一个窗口标checked", "未选择新策略时仍严格要求完整checkedPaths", "scan只建立入口地图", "不在此阶段完整复做capability/Story/AC", "partial+gaps不是语义pass", "128–256KiB正文阅读是首轮规划目标、不是硬限", "导航锚点只用于定位、不是业务证据", "不硬裁surface、不删低排名path", "单次Write目标8KiB", "缺第9/11页继续拒绝", "原件raw hash不改", "宿主每域约1.25MiB目标", "重试沿用原始deadline与预算"]) assert.ok(prompt.includes(text), text);
  assert.ok(!prompt.includes("50个checkedPaths")); assert.ok(!prompt.includes("checkedPaths:[{path"));
});
check("scan提前交付完整小页并保留未完成范围", () => {
  for (const text of ["除节点专用合同明确采用增量账本外，合并结果须覆盖全部分配范围", "扫描优先尽早提交能由源码确认的真实入口及其证据，不为穷尽本域全部源码路径而延迟保存已核结果", "未提交路径由宿主登记为unresolved并留给后续续扫", "若本轮预算内没有证实入口，也须写一页完整partial账本"]) assert.ok(reverseNode("scan").config.prompt.includes(text));
});
check("能力分页不接收入库入口账本字段", () => {
  const text = "checkedPaths 与 pathUpdates 是 surface_inventory 的入口账本处置字段，不得输出、复制或拆分到能力分片页";
  for (const id of evidenceIds) { assert.ok(reverseNode(id).config.prompt.includes(text)); assert.ok(!reverseNode(id).config.prompt.includes("每页建议最多50个checkedPaths")); }
});
check("域调用与独立增补计划合同不丢失", () => {
  for (const text of ["最多12域", "最多14次CLI调用含共享2次修正", "128KiB是单次Read窗口", "b01-S001", "不能伪造checked"]) assert.ok(reverseNode("scan").config.prompt.includes(text));
  for (const text of ["augmentation-plan-001.json", "mappingVersion:1", "每页最多10entries/Write目标8KiB", "candidateHash由宿主", "source-only不生成", "needs_review/ac_gap"]) assert.ok(reverseNode("extract").config.prompt.includes(text));
});

const historicalV5 = history.flowTemplate("reverse", [{ protocol: "anthropic", providerId: "fixture", modelId: "fixture-model" }], [{ id: "claude", enabled: true, installState: "installed" }], ["claude"]);
const oldNode = id => historicalV5.nodes.find(node => node.id === id);
const categories = ["prd", "lld", "db", "ui"];
check("已保存v5真实夹具仍为18节点四资料结构且可识别", () => {
  assert.equal(oldNode("start").config.templateVersion, 5); assert.equal(historicalV5.nodes.length, 18); assert.equal(historicalV5.edges.length, 24);
  assert.deepEqual(historicalV5.nodes.filter(node => node.config.documentKind).map(node => node.config.documentKind), categories);
  const before = JSON.stringify(historicalV5);
  assert.equal(methods.isSixStepReverse(historicalV5), true); assert.equal(methods.hasDependencyCycle(historicalV5), false);
  assert.equal(JSON.stringify(historicalV5), before);
});
check("已保存v5两阶段三轮预算及原结论策略不被迁移", () => {
  for (const stage of ["requirements", "documents"]) {
    const review = oldNode(`${stage}-review`), gate = oldNode(`${stage}-gate`);
    assert.equal(review.config.rule, "all_pass"); assert.equal(review.config.rounds, 1);
    assert.equal(new Set(review.config.members.map(member => member.id)).size, 2);
    assert.equal(gate.config.source, review.id); assert.equal(gate.config.maxReturns, 2); assert.equal(gate.config.onReturnLimit, "continue");
  }
});
check("已保存v5候选先审核及四资料登记合同保持原件", () => {
  assert.equal(oldNode("extract").config.candidateMode, "review-before-acceptance"); assert.equal(oldNode("extract").config.resultAction, undefined);
  for (const id of categories) assert.equal(oldNode(id).config.resultAction, "write-design-documents");
  const cliNodes = historicalV5.nodes.filter(node => ["exec", "review"].includes(node.type));
  assert.equal(new Set(cliNodes.map(node => node.config.prompt)).size, cliNodes.length);
  assert.ok(cliNodes.every(node => node.config.inputMode === "ancestors"));
  assert.ok(oldNode("extract").config.prompt.includes("不得登记、创建或修改任何史诗／特性／故事"));
  for (const id of ["requirements-review", "documents-review"]) for (const text of ["awaiting_review", "canonical augmentation plan", "hash绑定", "incomplete"]) assert.ok(oldNode(id).config.prompt.includes(text));
});
check("已保存资料回退编辑只保留合法责任目标", () => {
  const gate = oldNode("documents-gate"), fork = oldNode("documents-fork");
  assert.deepEqual(gate.config.reworkTargets, categories);
  assert.deepEqual(methods.reworkTargetOptions(historicalV5, gate, fork.id).map(node => node.id), categories);
  const redirected = methods.setDecisionPaths(historicalV5, gate.id, "summary", "ui");
  assert.deepEqual(redirected.nodes.find(node => node.id === gate.id).config.reworkTargets, ["ui"]);
  const routes = methods.branchRoutes(historicalV5, fork).filter(route => route.label !== "DB资料");
  const reduced = methods.saveNodeDraft(historicalV5, fork, ["requirements-gate"], routes, make);
  assert.deepEqual(reduced.nodes.find(node => node.id === gate.id).config.reworkTargets, ["prd", "lld", "ui"]);
  assert.deepEqual(gate.config.reworkTargets, categories);
});
check("已保存需求回补包含scan三槽及extract完整责任集", () => {
  const gate = oldNode("requirements-gate");
  assert.deepEqual(gate.config.reworkTargets, producers);
  assert.deepEqual(methods.reworkTargetOptions(historicalV5, gate, "scan").map(node => node.id), producers);
  assert.equal(historicalV5.edges.find(edge => edge.from === gate.id && edge.kind === "return").to, "scan");
});
check("已保存15节点v2及18节点v3v4v5识别不改写版本", () => {
  for (const version of [3, 4, 5]) {
    const saved = clone(historicalV5); saved.nodes.find(node => node.id === "start").config.templateVersion = version;
    const before = JSON.stringify(saved); assert.equal(methods.isSixStepReverse(saved), true); assert.equal(JSON.stringify(saved), before);
  }
  const v2 = clone(historicalV5);
  v2.nodes = v2.nodes.filter(node => !evidenceIds.includes(node.id));
  v2.edges = v2.edges.filter(edge => !evidenceIds.includes(edge.from) && !evidenceIds.includes(edge.to));
  v2.edges.push({ id: "e-scan-extract", from: "scan", to: "extract" });
  v2.edges.find(edge => edge.from === "requirements-gate" && edge.kind === "return").to = "extract";
  delete v2.nodes.find(node => node.id === "requirements-gate").config.reworkTargets;
  v2.nodes.find(node => node.id === "start").config.templateVersion = 2;
  for (const node of v2.nodes) for (const key of ["reverseContract", "reverseFacet", "reverseArtifactSource", "reviewInputMode"]) delete node.config[key];
  assert.equal(v2.nodes.length, 15); assert.equal(v2.edges.length, 19); assert.equal(methods.hasDependencyCycle(v2), false);
  const before = JSON.stringify(v2); assert.equal(methods.isSixStepReverse(v2), true); assert.equal(JSON.stringify(v2), before);
  const official = clone(v2); official.nodes.find(node => node.id === "start").config = { templateId: "reverse-default@3" };
  assert.equal(methods.isSixStepReverse(official), false); assert.ok(methods.reverseDefaultConfig(official));
});
check("定向回补控件保留通用目标文案", () => {
  const source = fs.readFileSync("src/modules/orchestration/NodeInspector.tsx", "utf8");
  assert.ok(source.includes('htmlFor="orch-rework-targets">回补目标'));
  assert.ok(source.includes("其它目标保留原产物"));
});

console.log(JSON.stringify({ passed: checks.length, checks, historyFixture: historyRef,
  coverageChanges: [
    "旧默认reverse@5的18节点/四资料/两阶段回补改为已保存历史夹具兼容测试；reverse@6显式版本保留13节点自动登记并补齐四类设计资料，默认reverse@7新增非阻断评分节点（见 verify-cr208-template.mjs），不倒退模板。",
    "旧Claude-only受限评审默认断言由当前exact执行器同源及重复席位测试替代，不恢复已废弃的品牌门禁。",
    "旧1800秒producer默认与原生reverse-default@4源文本解析不作为当前默认要求；当前3600秒/重试预算/自动登记及历史v2-v5无迁移测试取代。",
  ], unverified: ["后端图校验/执行", "完整桌面视觉", "UI-SCROLL-001动态与设计/软件成对证据"] }, null, 2));
