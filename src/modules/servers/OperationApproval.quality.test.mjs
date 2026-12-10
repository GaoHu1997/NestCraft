import assert from "node:assert/strict";
import test from "node:test";
import { fileURLToPath } from "node:url";
import { buildSync } from "esbuild";

const bundle = buildSync({
  entryPoints: [fileURLToPath(new URL("./OperationApproval.tsx", import.meta.url))],
  bundle: true, platform: "node", format: "esm", write: false, loader: { ".css": "empty" },
  alias: { "@": fileURLToPath(new URL("../../", import.meta.url)) },
});
const { reconcilePendingApprovals } = await import(`data:text/javascript;base64,${Buffer.from(bundle.outputFiles[0].contents).toString("base64")}`);
const previous = [{ id: "request", status: "pending", host: "host.example", risk: "review", fingerprint: "first", operation: { manifest: { releaseId: "v1" } }, deployment: { phase: "ready" } }];

test("轮询复用空队列或未变化的记录，但不忽略目标、清单与部署阶段", () => {
  const empty = [];
  assert.equal(reconcilePendingApprovals(empty, [], null), empty);
  assert.equal(reconcilePendingApprovals(previous, structuredClone(previous), null), previous);
  for (const update of [{ host: "other.example" }, { risk: "high" }, { fingerprint: "second" }, { operation: { manifest: { releaseId: "v2" } } }, { deployment: { phase: "running" } }]) {
    const received = [{ ...previous[0], ...update }];
    assert.equal(reconcilePendingApprovals(previous, received, null), received);
  }
});

test("审批进行中不会被空轮询移除，完成后按最新队列更新", () => {
  assert.equal(reconcilePendingApprovals(previous, [], "request"), previous);
  const received = [{ id: "other" }];
  assert.deepEqual(reconcilePendingApprovals(previous, received, "request"), [...received, previous[0]]);
  assert.equal(reconcilePendingApprovals(previous, received, null), received);
  const reordered = [...received, ...previous];
  assert.equal(reconcilePendingApprovals([...previous, ...received], reordered, "request"), reordered);
});
