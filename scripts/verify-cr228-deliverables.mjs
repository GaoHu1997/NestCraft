import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { readFile, writeFile } from "node:fs/promises";
import { resolve } from "node:path";
import { build } from "esbuild";

const root = resolve(import.meta.dirname, "..");
const entry = "src/modules/orchestration/deliverables.ts";
const result = await build({ absWorkingDir: root, entryPoints: [entry], bundle: true, write: false, format: "esm", platform: "node", logLevel: "error" });
const d = await import(`data:text/javascript;base64,${Buffer.from(result.outputFiles[0].contents).toString("base64")}`);
const checks = [];
const check = (name, test) => {
  try { assert.ok(test()); checks.push({ name, status: "passed" }); console.log(`PASS ${name}`); }
  catch (error) { checks.push({ name, status: "failed", error: String(error) }); console.error(`FAIL ${name}: ${error}`); }
};
const declaration = (patch = {}) => ({ name: "报告", type: "文档", storage: "session", location: "本次运行", purpose: "final", required: true, ...patch });
const source = (deliverables = undefined) => ({ id: "report", title: "报告节点", type: "exec", x: 0, y: 0, config: deliverables === undefined ? {} : { deliverables } });
const flow = node => ({ schemaVersion: 1, nodes: [node], edges: [] });
const attempt = (patch = {}) => ({ id: "nr2", nodeId: "report", title: "报告节点", type: "exec", attempt: 2, status: "succeeded", output: null, artifact: null, config: {}, reason: null, startedAt: 2, endedAt: 3, ...patch });
const run = (node, history = []) => ({ id: "run1", nodes: [node], history });
const ready = node => ({ [node.id]: { status: "ready", node } });
const project = (declarations, node, details = {}) => d.deliverableManifestEntries(flow(source(declarations)), run(node), details);
const invalid = (patch, code) => d.validateDeliverables(flow(source([declaration(patch)]))).some(issue => issue.code === code);
const mat = (patch = {}) => ({ runId: "run1", nodeRunId: "nr2", attempt: 2, resultAction: "write-design-documents", documentKind: "prd", documents: [{ path: "docs/report.md", hash: "abc", mode: "created" }], receipt: { readBack: true }, ...patch });

check("trim绝对路径拦截", () => invalid({ storage: "file", location: "  D:/private/a.md " }, "deliverable_location"));
check("trim上级路径拦截", () => invalid({ storage: "managed", location: "  ../a " }, "deliverable_location"));
check("允许项目相对路径", () => !d.validateDeliverables(flow(source([declaration({ storage: "file", location: " docs/reports/a.md " })]))).length);
check("未知枚举不伪造", () => d.readDeliverables(source([{ storage: "alien", purpose: 12, required: "yes", name: 99 }]))[0].storage === null);
check("畸形列表阻止保存", () => d.validateDeliverables(flow(source({ oops: true }))).length === 1);
check("key节点ID加序号", () => d.readDeliverables(source([declaration()]))[0].key === "report:0");
check("设计态仅预期", () => d.deliverableManifestEntries(flow(source([declaration()])))[0].state === "expected");
check("light空值待核实", () => project([declaration()], attempt())[0].state === "unknown");
check("成功不等于生成文件", () => project([declaration({ storage: "file", location: "a.md" })], attempt({ output: "done" }))[0].state === "unknown");
check("完整读取无输出未生成", () => { const node = attempt(); return project([declaration()], node, ready(node))[0].state === "missing"; });
check("生成失败区分读取失败", () => { const node = attempt({ status: "failed", reason: "执行错误" }); return project([declaration()], node, ready(node))[0].state === "generation-failed"; });
check("读取失败不推断没生成", () => project([declaration()], attempt(), { nr2: { status: "error", error: "network" } })[0].state === "read-error");
check("读取中不提前生成", () => project([declaration()], attempt({ output: "text" }), { nr2: { status: "loading" } })[0].state === "loading");
check("多声明共用输出明确标记", () => { const rows = project([declaration(), declaration({ name: "第二项" })], attempt({ output: "报告正文" })); return rows.length === 2 && rows.every(row => row.state === "recorded-shared"); });
check("会话实际定位不借预期路径", () => project([declaration()], attempt({ output: "报告正文" }))[0].actualLocation === "本次运行 → 报告节点 → 输出结果");
check("不混入history旧成功", () => { const old = attempt({ id: "nr1", attempt: 1, output: "旧成功" }); return d.deliverableManifestEntries(flow(source([declaration()])), run(attempt({ status: "running" }), [old]), ready(old))[0].state === "unknown"; });
const handoff = { kind: "handoff", path: ".nestcraft/orchestration-runs/a", handoff: { path: ".nestcraft/orchestration-runs/a", hash: "abc" } };
check("handoff仅内部归档", () => { const rows = project(undefined, attempt({ artifact: handoff })); return rows.length === 1 && rows[0].purpose === "internal"; });
check("内部归档不能冒充项目文件", () => project([declaration({ storage: "file", location: "docs/report.md" })], attempt({ artifact: handoff }))[0].state === "unknown");
check("真实文件精确路径匹配", () => project([declaration({ storage: "file", location: "docs/report.md" })], attempt({ artifact: { materialization: mat() } }))[0].state === "generated");
check("错误路径不冒领", () => project([declaration({ storage: "file", location: "docs/other.md" })], attempt({ artifact: { materialization: mat() } }))[0].state === "unknown");
check("伪造outputJSON不认可文件", () => project([declaration({ storage: "file", location: "docs/report.md" })], attempt({ output: JSON.stringify(mat()) }))[0].state === "unknown");
for (const patch of [{ runId: "old" }, { nodeRunId: "old" }, { attempt: 1 }]) check(`物化身份不匹配拒绝${JSON.stringify(patch)}`, () => project([declaration({ storage: "file", location: "docs/report.md" })], attempt({ artifact: { materialization: mat(patch) } }))[0].state === "unknown");
const models = () => attempt({ artifact: { materialization: mat({ documentKind: "db", documents: [{ modelId: "model-1", title: "订单", state: "stored" }, { modelId: "model-2", title: "客户", state: "stored" }], receipt: { readBack: true, storage: "sqlite" } }) } });
check("多模型不按序号冒领", () => { const rows = project([declaration({ storage: "database", location: "当前项目 → 订单" }), declaration({ storage: "database", location: "当前项目 → 客户" })], models()); return rows.slice(0, 2).every(row => row.state === "unknown") && rows.filter(row => row.index === -1 && row.storage === "database").length === 2; });
check("重复file声明不共领单份回执且实际文件只列一次", () => {
  const declarations = [declaration({ storage: "file", location: "docs/report.md" }), declaration({ name: "另一报告", storage: "file", location: "  docs\\report.md " })];
  const rows = project(declarations, attempt({ artifact: { materialization: mat() } }));
  return rows.slice(0, 2).every(row => row.state === "unknown" && row.reason === "多项声明共用同一目标，未逐项核实；实际产物单列" && !row.actualLocation) && rows.filter(row => row.storage === "file" && row.state === "generated").length === 1;
});
check("重复DB声明不共领单份模型回执且实际模型只列一次", () => {
  const declarations = [declaration({ storage: "database", location: "model-1" }), declaration({ name: "另一模型", storage: "database", location: "  model-1 " })];
  const node = attempt({ artifact: { materialization: mat({ documentKind: "db", documents: [{ modelId: "model-1", title: "订单", state: "stored" }], receipt: { readBack: true, storage: "sqlite" } }) } });
  const rows = project(declarations, node);
  return rows.slice(0, 2).every(row => row.state === "unknown" && row.reason.includes("多项声明共用同一目标") && !row.actualLocation) && rows.filter(row => row.storage === "database" && row.state === "generated").length === 1;
});
check("重复managed声明不共领单份归档", () => {
  const declarations = [declaration({ storage: "managed", purpose: "internal", location: ".nestcraft/orchestration-runs/a" }), declaration({ storage: "managed", purpose: "internal", location: " .nestcraft\\orchestration-runs\\a " })];
  const rows = project(declarations, attempt({ artifact: handoff }));
  return rows.slice(0, 2).every(row => row.state === "unknown") && rows.filter(row => row.storage === "managed" && row.state === "generated").length === 1;
});
check("重复file声明单份draft只单列一次", () => {
  const declarations = [declaration({ storage: "file", location: ".nestcraft/draft/a.md" }), declaration({ storage: "file", location: " .nestcraft\\draft\\a.md " })];
  const rows = project(declarations, attempt({ artifact: { kind: "draft", path: ".nestcraft/draft/a.md" } }));
  return rows.slice(0, 2).every(row => row.state === "unknown") && rows.filter(row => row.storage === "file" && row.state === "generated").length === 1;
});
check("重复file声明light仍待核实且无伪实际行", () => {
  const rows = project([declaration({ storage: "file", location: "docs/a.md" }), declaration({ storage: "file", location: " docs/a.md " })], attempt());
  return rows.length === 2 && rows.every(row => row.state === "unknown" && row.reason.includes("多项声明共用同一目标"));
});
check("回执数组重复文件仍只单列一次", () => {
  const file = { path: "docs/report.md", hash: "abc", mode: "created" };
  const rows = project([declaration({ storage: "file", location: "docs/" })], attempt({ artifact: { materialization: mat({ documents: [file, file] }) } }));
  return rows.filter(row => row.storage === "file" && row.state === "generated").length === 1;
});
check("不同DB定位别名认领同模型时统一待核实并单列实际模型", () => {
  const declarations = [declaration({ storage: "database", location: "model-1" }), declaration({ name: "订单模型别名", storage: "database", location: "平台数据库 → 订单（model-1）" })];
  const node = attempt({ artifact: { materialization: mat({ documentKind: "db", documents: [{ modelId: "model-1", title: "订单", state: "stored" }], receipt: { readBack: true, storage: "sqlite" } }) } });
  const rows = project(declarations, node);
  return !d.validateDeliverables(flow(source(declarations))).length && rows.length === 3 && rows.slice(0, 2).every(row => row.state === "unknown" && !row.actualLocation && row.reason === "多项声明共用同一目标，未逐项核实；实际产物单列") && rows[2].index === -1 && rows[2].state === "generated" && rows[2].actualLocation === "平台数据库 → 订单（model-1）";
});
check("不同DB真实身份仍各自可确认", () => {
  const rows = project([declaration({ storage: "database", location: "model-1" }), declaration({ storage: "database", location: "平台数据库 → 客户（model-2）" })], models());
  return rows.length === 2 && rows.every(row => row.state === "generated") && new Set(rows.map(row => row.actualLocation)).size === 2;
});
check("模型ID可确切匹配", () => project([declaration({ storage: "database", location: "model-1" })], models())[0].state === "generated");
check("无声明实际模型仍展示", () => project(undefined, models()).filter(row => row.storage === "database").length === 2);
check("无声明真实会话仍展示", () => project(undefined, attempt({ output: "实际正文" })).some(row => row.storage === "session" && row.legacy));
check("有宿主依据的不适用", () => project([declaration({ storage: "file", location: "docs/ui.html" })], attempt({ artifact: { materialization: mat({ documentKind: "ui", documents: [], notApplicable: "没有界面" }) } }))[0].state === "not-applicable");

for (const storage of ["session", "database", "file", "managed"]) {
  check(`${storage}拒绝本机绝对位置`, () => invalid({ storage, location: "  D:/private/report.md " }, "deliverable_local_path"));
  check(`${storage}拒绝嵌入本机绝对位置`, () => invalid({ storage, location: "实际位置（C:\\private\\report.md）" }, "deliverable_local_path"));
  check(`${storage}拒绝控制字符`, () => invalid({ storage, location: "实体\u0085位置" }, "deliverable_local_path"));
}
check("拒绝home位置", () => invalid({ storage: "session", location: "入口 ~/private" }, "deliverable_local_path"));
check("拒绝fileURI", () => invalid({ storage: "database", location: "file:///private/report.md" }, "deliverable_local_path"));
for (const [label, location] of [
  ["中文冒号盘符", "位置：C:\\Users\\alice\\secret.md"],
  ["书名引号盘符", "位置《C:\\Users\\alice\\secret.md》"],
  ["中文引号盘符", "位置“C:\\Users\\alice\\secret.md”"],
  ["紧邻中文盘符", "位置C:\\Users\\alice\\secret.md"],
  ["中文冒号UNC", "位置：\\\\server\\share\\secret.md"],
  ["中文引号UNC", "位置“\\\\server\\share\\secret.md”"],
  ["中文冒号fileURI", "位置：file:///Users/alice/secret.md"],
  ["书名引号fileURI", "位置《file:///Users/alice/secret.md》"],
  ["中文冒号Unix", "位置：/Users/alice/secret.md"],
  ["书名引号Unix", "位置《/home/alice/secret.md》"],
  ["中文引号Unix", "位置“/var/private/secret.md”"],
]) for (const storage of ["session", "database", "file", "managed"]) check(`${storage}拒绝${label}`, () => invalid({ storage, location }, "deliverable_local_path"));
for (const storage of ["file", "managed", "database"]) check(`${storage}拒绝trim及分隔符规范后重复目标`, () => d.validateDeliverables(flow(source([declaration({ storage, location: "docs/reports/a.md" }), declaration({ storage, name: "另一产物", location: "  docs\\reports\\a.md " })]))).some(issue => issue.code === "deliverable_duplicate_target"));
check("session允许相同目标且共用输出标记", () => { const declarations = [declaration(), declaration({ name: "第二报告" })]; return !d.validateDeliverables(flow(source(declarations))).length && project(declarations, attempt({ output: "共同正文" })).every(row => row.state === "recorded-shared"); });
check("同位置不同storage不判重复", () => !d.validateDeliverables(flow(source([declaration({ storage: "file", location: "docs/a.md" }), declaration({ storage: "managed", location: "docs/a.md" })]))).length);
check("不同节点同目标不判重复", () => !d.validateDeliverables({ schemaVersion: 1, nodes: [source([declaration({ storage: "file", location: "docs/a.md" })]), { ...source([declaration({ storage: "file", location: "docs/a.md" })]), id: "other" }], edges: [] }).length);
for (const storage of ["file", "managed", "session"]) for (const location of ["文档/report.md", "docs/报告/result.md", "位置/home/alice/secret.md"]) check(`${storage}允许Unicode相对目录${location}`, () => !d.validateDeliverables(flow(source([declaration({ storage, location })]))).length && d.isDeliverableRelativePath(location));
check("Unicode相对文件回执仍可匹配", () => {
  const location = "文档/报告/result.md";
  const rows = project([declaration({ storage: "file", location })], attempt({ artifact: { materialization: mat({ documents: [{ path: location, hash: "abc", mode: "created" }] }) } }));
  return rows.length === 1 && rows[0].state === "generated" && rows[0].actualLocation === `项目根目录 → ${location}`;
});
check("中文描述相对路径不误拒", () => !invalid({ storage: "session", location: "位置：docs/reports/a.md" }, "deliverable_local_path"));
check("原始name长度含空白", () => invalid({ name: ` ${"报".repeat(100)}` }, "deliverable_length"));
check("原始type长度含空白", () => invalid({ type: ` ${"类".repeat(100)}` }, "deliverable_length"));
check("原始location长度含空白", () => invalid({ location: ` ${"位".repeat(2000)}` }, "deliverable_length"));
check("边界字符长度100及2000有效", () => !d.validateDeliverables(flow(source([declaration({ name: "报".repeat(100), type: "类".repeat(100), location: "位".repeat(2000) })]))).length);
check("Unicode字符数与后端chars一致", () => !invalid({ name: "😀".repeat(100) }, "deliverable_length") && invalid({ name: "😀".repeat(101) }, "deliverable_length"));
check("100项有效101项拒绝", () => !d.validateDeliverables(flow(source(Array.from({ length: 100 }, () => declaration())))).length && d.validateDeliverables(flow(source(Array.from({ length: 101 }, () => declaration())))).some(issue => issue.code === "deliverables_count"));
check("缓存旧status失效", () => { const node = attempt(); return project([declaration()], node, ready({ ...node, status: "running", output: "旧内容" }))[0].state === "unknown"; });
check("缓存旧endedAt失效", () => { const node = attempt(); return project([declaration()], node, ready({ ...node, endedAt: null, output: "旧内容" }))[0].state === "unknown"; });
check("缓存旧attempt失效", () => { const node = attempt(); return project([declaration()], node, ready({ ...node, attempt: 1, output: "旧内容" }))[0].state === "unknown"; });
check("运行中只使用本次最新尝试", () => { const latest = attempt({ status: "running", endedAt: null }); const old = attempt({ id: "nr1", attempt: 1, output: "旧内容" }); return d.deliverableManifestEntries(flow(source([declaration()])), { id: "run1", nodes: [old, latest], history: [] }, ready(old))[0].state === "unknown"; });
check("失败会话有正文仅已记录", () => { const node = attempt({ status: "failed", output: "已输出部分报告" }); return project([declaration()], node, ready(node))[0].state === "recorded"; });
check("legacy读取失败不伪空", () => { const node = attempt({ output: "正文" }); const rows = project(undefined, node, { nr2: { status: "error", error: "读取失败" } }); return rows.length === 1 && rows[0].state === "read-error"; });
check("light旧缓存不提供实际条目", () => { const node = attempt(); return !project(undefined, node, ready({ ...node, status: "running", endedAt: null, output: "旧内容" })).length; });
check("目录预期不冒认多个实际文件", () => { const rows = project([declaration({ storage: "file", location: "docs/PRD/" })], attempt({ artifact: { materialization: mat({ documents: [{ path: "docs/PRD/a.md", hash: "a", mode: "created" }, { path: "docs/PRD/b.md", hash: "b", mode: "created" }] }) } })); return rows[0].state === "unknown" && rows.filter(row => row.index === -1 && row.storage === "file").length === 2; });

const template = (templateRef, nodes) => ({ schemaVersion: 1, nodes: [{ id: "start", type: "start", title: "开始", x: 0, y: 0, config: { templateRef } }, ...nodes], edges: [] });
check("refactor只补report会话声明且不改原件", () => { const input = template("refactor-assessment", [source(), { ...source(), id: "verify" }]); const before = JSON.stringify(input); const next = d.withTemplateDeliverableDefaults(input); return JSON.stringify(input) === before && next !== input && next.nodes[1] !== input.nodes[1] && next.nodes[1].config.deliverables[0].name === "重构设计输入报告" && next.nodes[1].config.deliverables[0].location === "本次运行 → 报告节点 → 输出结果" && !next.nodes[2].config.deliverables; });
check("forward只补verify", () => { const next = d.withTemplateDeliverableDefaults(template("forward", [source(), { ...source(), id: "verify" }])); return !next.nodes[1].config.deliverables && next.nodes[2].config.deliverables[0].name === "验证报告"; });
check("已有显式空列表不覆盖", () => { const original = source([]); const next = d.withTemplateDeliverableDefaults(template("refactor-assessment", [original])); return next.nodes[1] === original && next.nodes[1].config.deliverables.length === 0; });
check("已有非空声明不覆盖", () => { const original = source([declaration({ name: "用户声明" })]); const next = d.withTemplateDeliverableDefaults(template("refactor-assessment", [original])); return next.nodes[1] === original && next.nodes[1].config.deliverables[0].name === "用户声明"; });
check("已有undefined或异常属性不覆盖", () => [undefined, null, "invalid"].every(value => { const original = { ...source(), config: { deliverables: value } }; return d.withTemplateDeliverableDefaults(template("refactor-assessment", [original])).nodes[1] === original; }));
for (const templateRef of ["blank", "custom", undefined]) check(`${templateRef ?? "unknown"}不猜默认声明`, () => { const input = template(templateRef, [source(), { ...source(), id: "verify" }]); return d.withTemplateDeliverableDefaults(input) === input; });
check("reverse目录和数据库定位不伪文件名", () => { const nodes = ["prd", "lld", "ui", "db"].map(kind => ({ ...source(), id: kind, config: { resultAction: "write-design-documents", documentKind: kind } })); const next = d.withTemplateDeliverableDefaults(template("reverse", nodes)); return ["docs/PRD/", "docs/LLD/", "docs/UI/", "应用模型库 → 当前项目 → 运行后按回执确认"].every((location, index) => next.nodes[index + 1].config.deliverables[0].location === location) && next.nodes[4].config.deliverables[0].storage === "database"; });
check("reverse非明确action或kind不猜", () => { const nodes = [{ ...source(), config: { documentKind: "prd" } }, { ...source(), id: "other", config: { resultAction: "write-design-documents", documentKind: "other" } }]; return d.withTemplateDeliverableDefaults(template("reverse", nodes)).nodes.slice(1).every(node => !node.config.deliverables); });
check("helper幂等且默认声明通过校验", () => { const first = d.withTemplateDeliverableDefaults(template("refactor-assessment", [source()])); const second = d.withTemplateDeliverableDefaults(first); return JSON.stringify(first) === JSON.stringify(second) && !d.validateDeliverables(first).length; });

const failed = checks.filter(check => check.status === "failed").length;
const report = { featureId: "FEAT-031", changeId: "CR-228", executedAt: new Date().toISOString(), command: "node scripts/verify-cr228-deliverables.mjs", source: entry, sourceSha256: createHash("sha256").update(await readFile(resolve(root, entry))).digest("hex"), scope: "纯函数回归；esbuild仅内存转译，不构建产品，不包含UI视觉或动态滚动验收", total: checks.length, passed: checks.length - failed, failed, checks };
await writeFile(resolve(root, "docs/Test/cr228-deliverables-results.json"), `${JSON.stringify(report, null, 2)}\n`);
console.log(`TOTAL ${report.passed}/${report.total}, failed ${failed}`);
if (failed) process.exitCode = 1;
