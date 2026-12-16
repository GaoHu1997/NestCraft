import assert from "node:assert/strict";
import fs from "node:fs";
import { build } from "esbuild";
const result = await build({ stdin: { contents: 'export * from "./src/modules/orchestration/flow-edit.ts"; export * from "./src/modules/orchestration/templates.ts"; export * from "./src/modules/orchestration/types.ts"; export * from "./src/modules/orchestration/draft-save.ts";', resolveDir: process.cwd() }, bundle: true, write: false, platform: "node", format: "esm", logLevel: "error" });
const methods = await import(`data:text/javascript;base64,${Buffer.from(result.outputFiles[0].contents).toString("base64")}`);
const checks = [];
const check = (name, work) => { work(); checks.push(name); };
const make = kind => methods.newNode(kind, 0, [], [], []);
const blank = methods.flowTemplate("blank", [], [], []);
const flow = methods.insertOnEdge(blank, blank.edges[0].id, "exec", make).definition;
check("普通依赖环不能创建", () => assert.throws(() => methods.setDependencies(flow, "start", [flow.nodes.find(node => node.type === "exec").id]), /循环/));
check("开始与结束不能删除", () => { assert.throws(() => methods.removeFromFlow(flow, "start")); assert.throws(() => methods.removeFromFlow(flow, "end")); });
check("单列汇聚能插入和删除", () => { const joined = methods.insertOnEdge(flow, flow.edges.at(-1).id, "join", make); const removed = methods.removeFromFlow(joined.definition, joined.nodeId); assert.equal(removed.nodes.length, flow.nodes.length); assert.equal(methods.hasDependencyCycle(removed), false); });
let large = methods.flowTemplate("blank", [], [], []);
for (let index = 0; index < 130; index++) large = methods.insertOnEdge(large, large.edges.at(-1).id, "exec", make).definition;
check("130个业务节点不触发产品上限", () => assert.equal(large.nodes.length, 132));
check("模板实例不修改模板与其它实例", () => { const first = methods.flowTemplate("reverse", [], [], []), second = methods.flowTemplate("reverse", [], [], []); first.nodes[1].config.prompt = "独立修改"; assert.notEqual(second.nodes[1].config.prompt, first.nodes[1].config.prompt); assert.equal(second.nodes.some(node => node.type === "human"), false); });
check("默认评审路径显式退回且正常边无环", () => { const value = methods.flowTemplate("forward", [], [], []); assert.equal(value.edges.filter(edge => edge.kind === "return").length, 1); assert.equal(methods.hasDependencyCycle(value), false); });
const parallel = methods.insertOnEdge(flow, flow.edges.at(-1).id, "branch", make);
const parent = parallel.definition.nodes.find(node => node.id === parallel.nodeId);
let routes = methods.branchRoutes(parallel.definition, parent);
for (let index = 0; index < 9; index++) routes.push({ edgeId: crypto.randomUUID(), label: `新分支${index}`, scope: "" });
check("并行节点超过6分支仍可编辑", () => { const value = methods.saveNodeDraft(parallel.definition, parent, [flow.nodes.find(node => node.type === "exec").id], routes, make); assert.equal(methods.branchRoutes(value, parent).length, 11); assert.equal(methods.hasDependencyCycle(value), false); });
check("自动保存返回旧编辑时仍保留最新草稿与新revision", () => { const original = { id: "flow", projectId: "p", scope: "code", name: "旧", description: "", revision: 1, definition: blank }; const sent = methods.changedDraft(methods.savedDraft(original), { ...original, name: "已发送" }); const current = methods.changedDraft(sent, { ...sent.detail, name: "最新" }); const applied = methods.applySavedDraft(current, sent, { ...sent.detail, revision: 2 }); assert.equal(applied.detail.name, "最新"); assert.equal(applied.detail.revision, 2); assert.equal(applied.dirty, true); });
const reverse = methods.flowTemplate("reverse", [{ protocol: "anthropic", providerId: "fixture", modelId: "fixture-model" }], [{ id: "claude", enabled: true, installState: "installed" }], ["claude"]);
const reverseNode = id => reverse.nodes.find(node => node.id === id);
const categories = ["prd", "lld", "db", "ui"];
check("新版逆向模板六阶段、四路资料且不含测试资料节点", () => {
  assert.equal(reverse.direction, "reverse");
  assert.equal(reverseNode("start").config.templateVersion, 5);
  assert.equal(reverseNode("start").config.parallelism, 2);
  assert.equal(reverseNode("start").config.scanBatchVersion, 1);
  assert.equal(reverseNode("start").config.scanInventoryStrategy, "entry-map-delta-v1");
  assert.equal(reverseNode("start").config.reverseTransport, "frozen-facts-v1");
  assert.equal(reverseNode("start").config.reverseMode, "augment-existing");
  assert.equal(reverseNode("start").config.reverseAugmentationVersion, 1);
  assert.equal(reverse.nodes.length, 18);
  assert.equal(reverse.edges.length, 24);
  assert.deepEqual(reverse.nodes.filter(node => node.config.documentKind).map(node => node.config.documentKind), categories);
  const fork = reverseNode("documents-fork"), join = reverseNode(fork.config.joinId);
  assert.equal(fork.config.mode, "parallel");
  assert.deepEqual(reverse.edges.filter(edge => edge.from === fork.id).map(edge => edge.to), categories);
  assert.deepEqual(reverse.edges.filter(edge => edge.to === join.id).map(edge => edge.from), categories);
  assert.equal(methods.hasDependencyCycle(reverse), false);
});
check("两处评审独立并支持同一CLI，耗尽不改判通过", () => {
  for (const stage of ["requirements", "documents"]) {
    const review = reverseNode(`${stage}-review`), gate = reverseNode(`${stage}-gate`);
    assert.equal(review.config.rule, "all_pass");
    assert.equal(review.config.rounds, 1);
    assert.deepEqual(review.config.members.map(member => member.cli), ["claude", "claude"]);
    assert.equal(new Set(review.config.members.map(member => member.id)).size, 2);
    assert.equal(gate.config.source, review.id);
    assert.equal(gate.config.maxReturns, 2);
    assert.equal(gate.config.onReturnLimit, "continue");
    assert.equal(reverse.edges.filter(edge => edge.from === gate.id && edge.kind === "return").length, 1);
  }
});
check("新restricted默认仅选已验证Claude，无配置留空且不改旧评审", () => {
  const models = [{ protocol: "openai", providerId: "o", modelId: "codex-fixture" }, { protocol: "anthropic", providerId: "a", modelId: "claude-fixture" }];
  const clis = [{ id: "codex", enabled: true, installState: "installed" }, { id: "claude", enabled: true, installState: "installed" }];
  const both = methods.flowTemplate("reverse", models, clis, ["codex", "claude"]);
  assert.ok(both.nodes.filter(node => node.type === "review").every(node => node.config.members.every(member => member.cli === "claude" && member.model === "claude-fixture")));
  for (const [availableModels, availableClis, reviewClis] of [[models, clis.filter(cli => cli.id === "codex"), ["codex"]], [models.filter(model => model.protocol === "openai"), clis, ["codex", "claude"]], [models, clis, ["codex"]]]) {
    const blocked = methods.flowTemplate("reverse", availableModels, availableClis, reviewClis);
    assert.ok(blocked.nodes.filter(node => node.type === "review").every(node => node.config.members.every(member => member.cli === "" && member.model === "")));
  }
  const legacy = methods.defaultConfig("review", models, clis, ["codex"]);
  assert.ok(legacy.members.every(member => member.cli === "codex"));
});
check("v5候选封存契约与独立提示词且不自动登记", () => {
  assert.equal(reverseNode("extract").config.candidateMode, "review-before-acceptance");
  assert.equal(reverseNode("extract").config.resultAction, undefined);
  for (const category of categories) assert.equal(reverseNode(category).config.resultAction, "write-design-documents");
  const cliNodes = reverse.nodes.filter(node => node.type === "exec" || node.type === "review");
  assert.equal(new Set(cliNodes.map(node => node.config.prompt)).size, cliNodes.length);
  assert.ok(cliNodes.every(node => node.config.inputMode === "ancestors"));
  assert.ok(cliNodes.filter(node => node.type === "exec").every(node => node.config.permission === (node.config.reverseContract ? "agent" : "plan") && node.config.sourceScope === "project-source"));
  assert.ok(cliNodes.filter(node => node.type === "review").every(node => node.config.reviewInputMode === "restricted_artifact_read" && !node.config.prompt.includes("不调用工具")));
  assert.ok(reverseNode("extract").config.prompt.includes("不得登记、创建或修改任何史诗／特性／故事"));
  assert.ok(reverseNode("requirements-review").config.prompt.includes("不要求登记回执"));
});
check("资料退回共用并行入口，编辑目标不误挂其它阶段", () => {
  const gate = reverseNode("documents-gate"), fork = reverseNode("documents-fork");
  assert.deepEqual(gate.config.reworkTargets, categories);
  assert.deepEqual(methods.reworkTargetOptions(reverse, gate, fork.id).map(node => node.id), categories);
  assert.equal(reverse.edges.find(edge => edge.from === gate.id && edge.kind === "return").to, fork.id);
  const redirected = methods.setDecisionPaths(reverse, gate.id, "summary", "ui");
  assert.deepEqual(redirected.nodes.find(node => node.id === gate.id).config.reworkTargets, ["ui"]);
  const routes = methods.branchRoutes(reverse, fork).filter(route => route.label !== "DB资料");
  const reduced = methods.saveNodeDraft(reverse, fork, ["requirements-gate"], routes, make);
  assert.deepEqual(reduced.nodes.find(node => node.id === gate.id).config.reworkTargets, ["prd", "lld", "ui"]);
  assert.deepEqual(gate.config.reworkTargets, categories);
});
const evidenceIds = ["evidence-interaction", "evidence-service", "evidence-integration"];
const producers = ["scan", ...evidenceIds, "extract"];
check("三槽并行后归并，不绕过取证且入口完整可回补", () => {
  assert.deepEqual(reverse.edges.filter(edge => edge.from === "scan" && edge.kind !== "return").map(edge => edge.to), evidenceIds);
  assert.deepEqual(reverse.edges.filter(edge => edge.to === "extract" && edge.kind !== "return").map(edge => edge.from), evidenceIds);
  const gate = reverseNode("requirements-gate");
  assert.deepEqual(gate.config.reworkTargets, producers);
  assert.equal(reverse.edges.find(edge => edge.from === gate.id && edge.kind === "return").to, "scan");
  assert.deepEqual(methods.reworkTargetOptions(reverse, gate, "scan").map(node => node.id), producers);
});
check("文件合同不冒充旧官方模板，分页和结构化AC具备必要字段", () => {
  for (const [index, id] of producers.entries()) {
    const config = reverseNode(id).config;
    assert.equal(config.reverseContract, index === 0 ? "inventory" : id === "extract" ? "requirements" : "capability");
    assert.equal(config.reverseArtifactSource, "workspace_files");
    assert.equal(config.permission, "agent");
    assert.ok(config.prompt.includes("pagination:{pageNumber,totalPages}"));
    assert.ok(config.prompt.includes(".nestcraft-output/page-001.json"));
    assert.ok(config.prompt.includes("完整封套"));
    assert.ok(config.prompt.includes("实际加载全部必需原件"));
    assert.equal(config.reverseOutput, undefined);
    assert.equal(config.reverseRequiredFacet, undefined);
  }
  for (const id of evidenceIds) {
    const config = reverseNode(id).config;
    assert.equal(config.reverseFacet, id.replace("evidence-", ""));
    for (const field of ["nodeId", "recovery", "dispositions", "notApplicable"]) assert.ok(config.prompt.includes(field));
  }
  for (const field of ["checkedPaths", "unsupported", "excluded_with_reason", "unresolved"]) assert.ok(reverseNode("scan").config.prompt.includes(field));
  for (const field of ["acceptanceCriteria", "acceptanceCriteriaIds", "given,when,then", "coverage", "evidenceRefs", "parentId"]) assert.ok(reverseNode("extract").config.prompt.includes(field));
});
check("返工回执证据必须属于同页顶层证据表", () => {
  for (const id of producers) {
    const prompt = reverseNode(id).config.prompt;
    for (const text of [
      "每项回执的evidenceRefs至少含一个ID",
      "所有ID必须出现在同一页顶层evidenceRefs中",
      "回执与其证据放在同一页",
      "partial/blocked也必须附上本次可核实的证据",
      "没有返工任务时issueReceipts为空数组",
    ]) assert.ok(prompt.includes(text), `${id} 缺少回执证据合同：${text}`);
  }
});
check("v5空取证维度必须完成路径核查且工具合同区分CLI", () => {
  for (const id of evidenceIds) {
    const prompt = reverseNode(id).config.prompt;
    for (const text of ["宿主注入的允许surfaceId", "禁止新增、猜测或重编号", "全部冻结路径已checked", "仍有未核验路径时先续扫入口账本", "notApplicable:null"]) assert.ok(prompt.includes(text), `${id}缺少 ${text}`);
  }
  const prompt = reverseNode("scan").config.prompt;
  assert.ok(prompt.includes("Claude由--tools限定Read/Glob/Grep/Write/Edit"));
  assert.ok(prompt.includes("Codex使用会话实际工具"));
  assert.ok(prompt.includes("不宣称具备同等工具白名单"));
  assert.ok(!prompt.includes("工具仅Read/Glob/Grep/Write/Edit"));
});
check("v3所有producer明确ASCII编号、前缀、引用与分页小页预算合同", () => {
  const design = fs.readFileSync("docs/UI/orchestration-cr143/app.js", "utf8");
  const contract = [
    "surface/evidence/capability/Epic/Feature/Story/AC/domain ID仅1～120个ASCII",
    "[A-Za-z0-9_-]", "scan-S001", "scan-V001", "evidence-service-C001",
    "禁止点号(dot)、冒号(colon)、空格或中文", "仅限制ID，不限制中文标题或源码path",
    "新ID使用生产节点前缀", "逐字复用已有ID，未知映射不得猜修",
    "refs值仅用真实证据ID", "unknown无证据写unknowns，不造surface或虚构引用",
    "kind、schemaVersion:1及本合同所有必需数组每页不省", "totalPages一致",
    "不混用result.json与分页文件", "共享元数据仅首页声明或所有声明页完全一致",
    "分页条数由当前节点schema决定，不复制其他节点专属字段", "Write完整JSON正文目标<=16KiB",
    "现有8192输出预算", "超限继续新页或分次完整写，不截尾、不减少分母",
    "先保存并校验完整页再下一页", "全量key、refs、filePaths、page总数",
    "JSON完整只读派生视图", "原件hash绑定不变，视图不是摘要",
  ];
  assert.ok(design.includes("按其path/hash分页读全"));
  for (const id of producers) assert.match(reverseNode(id).config.prompt, /按其path\/hash(?:完整分页读取|分页读全)/);
  for (const text of contract) {
    assert.ok(design.includes(text), `设计缺合同：${text}`);
    for (const id of producers) {
      assert.ok(reverseNode(id).config.prompt.includes(text), `${id}缺合同：${text}`);
    }
  }
  for (const id of producers) assert.equal(reverseNode(id).config.timeoutSec, 1800);
  for (const id of ["requirements-review", "documents-review"]) assert.equal(reverseNode(id).config.timeoutSec, 300);
});
check("scan显式增量策略保留profile首页、完整路径分母及后继强取证", () => {
  const prompt = reverseNode("scan").config.prompt;
  const design = fs.readFileSync("docs/UI/orchestration-cr143/app.js", "utf8");
  for (const text of [
    "首域提供全局profile，其余域/页省略",
    "禁止逐域改变profile或替换schema", "业务domain放surfaces.domainId",
    "entry-map-delta-v1只输出pathUpdates增量，不写checkedPaths",
    "path从完整frozen source index逐字复制", "完整sourcePath账本与源码均保留",
    "未更新路径明确status=unresolved", "reason=入口扫描未核查此路径正文", "输出字段evidenceRefs:[]",
    "绝不默认checked", "空白、测试支撑、低排名及无surface路径均留在分母",
    "未读完整file不能因读过一个窗口标checked", "未选择新策略时仍严格要求完整checkedPaths",
    "scan只建立入口地图", "不在此阶段完整复做capability/Story/AC", "partial+gaps不是语义pass",
    "128–256KiB正文阅读是首轮规划目标、不是硬限", "导航锚点只用于定位、不是业务证据",
    "不硬裁surface、不删低排名path", "单次Write目标8KiB", "缺第9/11页继续拒绝", "原件raw hash不改",
    "宿主每域约1.25MiB目标", "原scan1800秒/run120分钟预算不重置",
  ]) { assert.ok(prompt.includes(text), text); assert.ok(design.includes(text), `设计缺合同：${text}`); }
  for (const text of [
    "除节点专用合同明确采用增量账本外，合并结果须覆盖全部分配范围",
    "扫描优先尽早提交能由源码确认的真实入口及其证据，不为穷尽本域全部源码路径而延迟保存已核结果",
    "未提交路径由宿主登记为unresolved并留给后续续扫",
    "若本轮预算内没有证实入口，也须写一页完整partial账本",
  ]) assert.ok(prompt.includes(text), `scan prompt缺少增量提交规则：${text}`);
  assert.ok(!prompt.includes("50个checkedPaths"));
  assert.ok(!prompt.includes("checkedPaths:[{path"));
  const capabilityPageContract = "checkedPaths 与 pathUpdates 是 surface_inventory 的入口账本处置字段，不得输出、复制或拆分到能力分片页";
  assert.ok(fs.readFileSync("docs/UI/orchestration-cr143/app.js", "utf8").includes(capabilityPageContract));
  for (const id of evidenceIds) {
    const prompt = reverseNode(id).config.prompt;
    assert.ok(prompt.includes(capabilityPageContract), `${id}缺能力分页字段边界`);
    assert.ok(!prompt.includes("每页建议最多50个checkedPaths"), `${id}仍收到入口账本分页提示`);
  }
});
check("已保存v2仍识别且不迁移，旧官方模板ID不冒充六步", () => {
  const legacy = structuredClone(reverse);
  legacy.nodes = legacy.nodes.filter(node => !evidenceIds.includes(node.id));
  legacy.edges = legacy.edges.filter(edge => !evidenceIds.includes(edge.from) && !evidenceIds.includes(edge.to));
  legacy.edges.push({ id: "e-scan-extract", from: "scan", to: "extract" });
  legacy.edges.find(edge => edge.from === "requirements-gate" && edge.kind === "return").to = "extract";
  const oldGate = legacy.nodes.find(node => node.id === "requirements-gate");
  delete oldGate.config.reworkTargets;
  legacy.nodes.find(node => node.id === "start").config.templateVersion = 2;
  for (const node of legacy.nodes) for (const key of ["reverseContract", "reverseFacet", "reverseArtifactSource", "reviewInputMode"]) delete node.config[key];
  assert.equal(legacy.nodes.length, 15);
  assert.equal(legacy.edges.length, 19);
  assert.equal(methods.hasDependencyCycle(legacy), false);
  const before = JSON.stringify(legacy);
  assert.equal(methods.isSixStepReverse(legacy), true);
  assert.equal(methods.isSixStepReverse(reverse), true);
  assert.equal(JSON.stringify(legacy), before);
  assert.equal(legacy.nodes.find(node => node.id === "start").config.templateVersion, 2);
  const official = structuredClone(legacy);
  official.nodes.find(node => node.id === "start").config = { templateId: "reverse-default@3" };
  assert.equal(methods.isSixStepReverse(official), false);
  assert.ok(methods.reverseDefaultConfig(official));
});
check("v4域调用及独立增补分页明确且旧v3识别保持", () => {
  const scan = reverseNode("scan").config.prompt;
  for (const text of ["最多12域", "最多14次CLI调用含共享2次修正", "128KiB是单次Read窗口", "b01-S001", "不能伪造checked"]) assert.ok(scan.includes(text), text);
  const extract = reverseNode("extract").config.prompt;
  for (const text of ["augmentation-plan-001.json", "mappingVersion:1", "每页最多10entries/Write目标8KiB", "candidateHash由宿主", "source-only不生成", "needs_review/ac_gap"]) assert.ok(extract.includes(text), text);
  for (const id of ["requirements-review", "documents-review"]) for (const text of ["候选状态", "awaiting_review", "canonical augmentation plan", "hash绑定", "incomplete"]) assert.ok(reverseNode(id).config.prompt.includes(text), `${id}缺少 ${text}`);
  const v3 = structuredClone(reverse);
  v3.nodes.find(node => node.id === "start").config = { templateRef: "reverse", templateVersion: 3 };
  assert.ok(methods.isSixStepReverse(v3));
  assert.equal(v3.nodes[0].config.scanBatchVersion, undefined);
});
check("前端新建 reverse@5 与原生兼容 reverse-default@4 均可识别", () => {
  const rust = fs.readFileSync("src-tauri/src/commands/orchestration/reverse_default.rs", "utf8").split("pub(super) fn six_step_template(")[1].split("pub(super) fn validate_definition(")[0];
  const specs = JSON.parse(rust.split("let specs = json!(")[1].split(");")[0]);
  assert.equal(reverseNode("start").config.templateVersion, 5);
  assert.equal(specs.length, 18);
  assert.equal(specs[0].config.templateVersion, 4);
  assert.equal(specs.find(spec => spec.id === "extract").config.resultAction, "register-requirements");
  assert.equal(specs.find(spec => spec.id === "extract").config.candidateMode, undefined);
  assert.ok(rust.includes('"id": "requirements-gate"'));
});
check("定向回补控件使用通用目标文案", () => {
  const source = fs.readFileSync("src/modules/orchestration/NodeInspector.tsx", "utf8");
  assert.ok(source.includes('htmlFor="orch-rework-targets">回补目标'));
  assert.ok(source.includes("其它目标保留原产物"));
});
console.log(JSON.stringify({ passed: checks.length, checks, unverified: ["后端图校验/执行", "完整桌面视觉", "UI-SCROLL-001动态与设计/软件成对证据"] }, null, 2));
