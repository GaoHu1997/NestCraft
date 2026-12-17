import assert from "node:assert/strict";
import { build } from "esbuild";

const result = await build({
  stdin: { contents: 'export { approvalBelongsToAttempt, canDecideNodeToolApproval, pendingApprovalsForRunNode } from "./src/modules/orchestration/NodeToolApprovals.tsx";', resolveDir: process.cwd() },
  bundle: true, write: false, platform: "node", format: "esm", logLevel: "error",
});
const api = await import(`data:text/javascript;base64,${Buffer.from(result.outputFiles[0].contents).toString("base64")}`);
const node = { id: "node-run", attempt: 2, executionAttemptId: "execution-2", status: "running" };
const approval = { id: "approval", projectId: "project", runId: "run", nodeRunId: "node-run", attempt: 2, executionAttemptId: "execution-2", decision: "pending", expiresAt: 2000 };
const checks = [];
const check = (name, run) => { run(); checks.push(name); };
check("only exact current attempt may decide", () => {
  assert.equal(api.approvalBelongsToAttempt(approval, node), true);
  assert.equal(api.canDecideNodeToolApproval(approval, [node], 1000), true);
  assert.equal(api.canDecideNodeToolApproval(approval, [{ ...node, attempt: 3 }], 1000), false);
  assert.equal(api.canDecideNodeToolApproval(approval, [{ ...node, executionAttemptId: "other" }], 1000), false);
  assert.equal(api.canDecideNodeToolApproval(approval, [{ ...node, id: "other" }], 1000), false);
});
check("all settled decisions reject new approval", () => {
  for (const decision of ["approved", "rejected", "expired", "cancelled", "consumed"]) {
    assert.equal(api.canDecideNodeToolApproval({ ...approval, decision }, [node], 1000), false, decision);
  }
});
check("expiry and invalid timestamp fail closed", () => {
  assert.equal(api.canDecideNodeToolApproval(approval, [node], 2000), false);
  assert.equal(api.canDecideNodeToolApproval({ ...approval, expiresAt: NaN }, [node], 1000), false);
});
check("old terminal or absent nodes cannot decide", () => {
  for (const status of ["succeeded", "failed", "cancelled", "blocked", "ready"]) assert.equal(api.canDecideNodeToolApproval(approval, [{ ...node, status }], 1000), false);
  assert.equal(api.canDecideNodeToolApproval(approval, [], 1000), false);
  assert.equal(api.canDecideNodeToolApproval(approval, [{ ...node, executionAttemptId: null }], 1000), false);
});
check("run view only exposes current live attempt approvals", () => {
  assert.equal(api.pendingApprovalsForRunNode([approval], node, 1000).length, 1);
  assert.equal(api.pendingApprovalsForRunNode([{ ...approval, attempt: 1 }], node, 1000).length, 0);
  assert.equal(api.pendingApprovalsForRunNode([{ ...approval, executionAttemptId: "other" }], node, 1000).length, 0);
  assert.equal(api.pendingApprovalsForRunNode([{ ...approval, expiresAt: 999 }], node, 1000).length, 0);
  assert.equal(api.pendingApprovalsForRunNode([approval], { ...node, status: "succeeded" }, 1000).length, 0);
});
console.log(`CR155 approvals ${checks.length}/${checks.length} passed`);
