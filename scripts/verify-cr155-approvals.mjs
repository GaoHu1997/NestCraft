import assert from "node:assert/strict";
import { build } from "esbuild";

const result = await build({
  stdin: { contents: 'export { approvalBelongsToAttempt, canDecideNodeToolApproval, pendingApprovalsForRunNode, classifyApprovalTarget, projectSafeApprovalArguments, resolveApprovalDisplayState } from "./src/modules/orchestration/NodeToolApprovals.tsx";', resolveDir: process.cwd() },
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
  for (const decision of ["approved", "rejected", "expired", "cancelled", "consumed", "blocked", "unknown", "config_changed", "completed", "failed", "error", "policy_allowed"]) {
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
check("four tool target types classify cleanly without leaking paths", () => {
  const fileTarget = api.classifyApprovalTarget({ ...approval, toolName: "fs_write", arguments: { path: "docs/交付说明.md", content: "ok" } }, node);
  assert.equal(fileTarget.type, "file");
  assert.equal(fileTarget.title, "文件工具");
  const platTarget = api.classifyApprovalTarget({ ...approval, toolName: "platform:write_requirement_doc", arguments: { parentEntityId: "FEAT-031" } }, node);
  assert.equal(platTarget.type, "platform");
  assert.equal(platTarget.title, "平台工具");
  const mcpTarget = api.classifyApprovalTarget({ ...approval, toolName: "mcp:mcp-demo-01:update_record", serverAlias: "user_mcp_4f0a", arguments: {} }, node);
  assert.equal(mcpTarget.type, "mcp");
  assert.equal(mcpTarget.title, "用户 MCP 工具");
  assert.ok(mcpTarget.target.includes("user_mcp_4f0a"));
  const termTarget = api.classifyApprovalTarget({ ...approval, toolName: "terminal:managed_command", permission: "full", arguments: { programAlias: "node", args: ["--version"] } }, node);
  assert.equal(termTarget.type, "terminal");
  assert.equal(termTarget.title, "受控终端／构建");
  assert.ok(termTarget.policy.includes("Allowed"));
  const termDefault = api.classifyApprovalTarget({ ...approval, toolName: "terminal:managed_command", permission: "default", arguments: { programAlias: "git", args: ["status"] } }, node);
  assert.ok(termDefault.policy.includes("Disabled"));
});
check("sensitive credentials and absolute paths redact and block approval", () => {
  const proj = api.projectSafeApprovalArguments({
    recordId: "r1",
    authorization: "Bearer top-secret",
    exportPath: "C:\\Private\\secret.json",
  });
  assert.equal(proj.readable, true);
  assert.equal(proj.complete, false);
  assert.equal(proj.text.includes("top-secret"), false);
  assert.equal(proj.text.includes("C:\\\\Private"), false);
  assert.equal(proj.text.includes("[已脱敏：凭据]"), true);
  assert.equal(proj.text.includes("[已隐藏：项目外绝对路径]"), true);
});
check("incomplete terminal receipt downgrades completed to failed", () => {
  const termApproval = {
    ...approval,
    toolName: "terminal:managed_command",
    decision: "completed",
    arguments: { programAlias: "node", args: ["--check"] },
    receipt: { status: "succeeded", executed: true, exitCode: 0, outputComplete: false, treeStopped: true, cleanupComplete: true },
  };
  const target = api.classifyApprovalTarget(termApproval, node);
  const proj = api.projectSafeApprovalArguments(termApproval.arguments);
  assert.equal(api.resolveApprovalDisplayState(termApproval, node, 1000, false, proj, target), "failed");
});
console.log(`CR155 approvals ${checks.length}/${checks.length} passed`);
