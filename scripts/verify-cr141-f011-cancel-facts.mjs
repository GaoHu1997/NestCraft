// FEAT-011：真实审批格式器的事实边界；不运行模型、CLI、服务器或付费服务。
import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { mkdir, readFile, writeFile } from "node:fs/promises";
import { resolve } from "node:path";
import { build } from "esbuild";

const phase = process.argv.includes("--before") ? "before" : "after";
const output = resolve(`docs/Test/cr141-f011-cancel/${phase}`);
await mkdir(output, { recursive: true });
const source = "src/modules/chat/chatApprovals.ts";
const module = await build({ entryPoints: [source], bundle: true, write: false, format: "esm", platform: "node", target: "node20", logLevel: "silent" });
const api = await import(`data:text/javascript;base64,${Buffer.from(module.outputFiles[0].contents).toString("base64")}`);
const results = [];
const check = (name, run) => {
  try { run(); results.push({ name, passed: true }); }
  catch (error) { results.push({ name, passed: false, error: error.message }); }
};
const receipt = (...args) => api.approvalReceiptText?.(...args) ?? api.approvalStatusText(args[0]);
const facts = value => api.readServerApprovalFacts?.(value) ?? {};
const reasons = ["cli-request-cancelled", "cli-connection-lost", "cli-run-ended", "cli-child-stopped", "parent-stopped"];
for (const reason of reasons) {
  check(`未派发／${reason}`, () => assert.equal(receipt("cancelled", "server", { serverStatus: "cancelled", executed: false, cancelReason: reason }), "请求已取消，原命令未执行"));
  check(`已派发未知／${reason}`, () => assert.equal(receipt("ended", "server", { serverStatus: "executing", executed: null, cancelReason: reason }), "原命令已派发，执行结果待核对"));
}
check("旧取消历史没有执行字段时保持未知", () => assert.equal(receipt("cancelled", "server", {}), api.approvalStatusText("ended")));
check("旧结束历史不猜派发事实", () => assert.equal(receipt("ended", "server", {}), api.approvalStatusText("ended")));
check("仅详情文案不能构成派发证明", () => assert.equal(receipt("ended", "server", { detail: "原命令已派发", executed: null }), api.approvalStatusText("ended")));
check("没有取消原因的executing保持原结束说明", () => assert.equal(receipt("ended", "server", { serverStatus: "executing", executed: null }), api.approvalStatusText("ended")));
check("非服务器Grok取消沿原文案", () => assert.equal(receipt("cancelled", "grok", { serverStatus: "cancelled", executed: false, cancelReason: "cli-child-stopped" }), api.approvalStatusText("cancelled")));
check("非服务器平台事件不能显示服务器派发", () => assert.equal(receipt("ended", "platform", { serverStatus: "executing", executed: null, cancelReason: "cli-child-stopped" }), api.approvalStatusText("ended")));
check("无来源历史不能被字段升级为服务器回执", () => assert.equal(receipt("ended", undefined, { serverStatus: "executing", executed: null, cancelReason: "cli-child-stopped" }), api.approvalStatusText("ended")));
check("显式false不能与已派发事实并用", () => assert.equal(receipt("ended", "server", { serverStatus: "executing", executed: false, cancelReason: "cli-request-cancelled" }), api.approvalStatusText("ended")));
check("已执行后的失败不被取消文案覆盖", () => assert.equal(receipt("ended", "server", { serverStatus: "failed", executed: true, cancelReason: "cli-child-stopped" }), api.approvalStatusText("ended")));
for (const status of ["allowed", "denied", "expired", "channel_error", "unavailable", "pending"]) {
  check(`既有终态／${status}`, () => assert.equal(receipt(status, "server", { serverStatus: "executing", executed: null, cancelReason: "cli-child-stopped" }), api.approvalStatusText(status)));
}
check("有效null与false保持不同", () => {
  assert.deepEqual(facts({ executed: null, serverStatus: "executing", cancelReason: "cli-connection-lost" }), { executed: null, serverStatus: "executing", cancelReason: "cli-connection-lost" });
  assert.deepEqual(facts({ executed: false, serverStatus: "cancelled", cancelReason: "parent-stopped" }), { executed: false, serverStatus: "cancelled", cancelReason: "parent-stopped" });
});
check("伪造字符串与原因不会进入显示事实", () => assert.deepEqual(facts({ executed: "false", serverStatus: "model-approved", cancelReason: "allow-everything" }), {}));
check("非法字段仅丢自身有效字段仍保留", () => assert.deepEqual(facts({ executed: false, serverStatus: {}, cancelReason: 2 }), { executed: false }));
check("缺字段与非对象保持未知", () => { for (const value of [null, undefined, 0, "已派发", []]) assert.deepEqual(facts(value), {}); });
const data = { date: new Date().toISOString(), phase, source, sha256: createHash("sha256").update(await readFile(source)).digest("hex"), results };
await writeFile(`${output}/facts-results.json`, JSON.stringify(data, null, 2) + "\n");
console.log(`审批回执事实 ${results.filter(row => row.passed).length}/${results.length}`);
for (const row of results.filter(row => !row.passed)) console.error(`${row.name}: ${row.error}`);
if (results.some(row => !row.passed)) process.exitCode = 1;
