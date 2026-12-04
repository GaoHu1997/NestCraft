import assert from 'node:assert/strict';
import { build } from 'esbuild';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { pathToFileURL } from 'node:url';

const folder = mkdtempSync(join(tmpdir(), 'cr136-v2-graph-'));
const bundle = join(folder, 'flow-edit.mjs');
const templates = join(folder, 'templates.mjs');
await build({ entryPoints: [resolve('src/modules/orchestration/flow-edit.ts')], outfile: bundle, bundle: true, platform: 'node', format: 'esm', logLevel: 'silent' });
await build({ entryPoints: [resolve('src/modules/orchestration/templates.ts')], outfile: templates, bundle: true, platform: 'node', format: 'esm', logLevel: 'silent' });
const { insertOnEdge, branchRoutes, saveNodeDraft, removeFromFlow } = await import(pathToFileURL(bundle));
const { flowTemplate, newNode } = await import(pathToFileURL(templates));
let sequence = 0;
const create = kind => ({ ...newNode(kind, sequence++, [], [], []), title: `测试 ${kind}` });
const original = flowTemplate('blank', [], [], []);
const originalCopy = structuredClone(original);
const first = insertOnEdge(original, 'start-end', 'exec', create);
assert.deepEqual(original, originalCopy);
assert.equal(first.definition.edges.find(edge => edge.to === 'end').from, first.nodeId);
assert.equal(first.definition.edges.find(edge => edge.from === 'start').to, first.nodeId);
const restored = removeFromFlow(first.definition, first.nodeId);
assert.deepEqual(restored.nodes, original.nodes);
assert.deepEqual(restored.edges.map(edge => [edge.from, edge.to]), [['start', 'end']]);

const branched = insertOnEdge(original, 'start-end', 'branch', create);
const split = branched.definition.nodes.find(node => node.id === branched.nodeId);
assert.equal(branched.definition.nodes.length, 6);
assert.equal(branched.definition.edges.filter(edge => edge.from === split.id).length, 2);
const routes = branchRoutes(branched.definition, split);
const third = { edgeId: crypto.randomUUID(), label: '第三路', scope: '只读检查 src/config' };
const upstream = branched.definition.edges.filter(edge => edge.to === split.id).map(edge => edge.from);
const expanded = saveNodeDraft(branched.definition, split, upstream, [...routes, third], create);
assert.equal(expanded.nodes.length, 7);
assert.equal(expanded.edges.filter(edge => edge.to === split.config.joinId).length, 3);
const expandedSplit = expanded.nodes.find(node => node.id === split.id);
const reduced = saveNodeDraft(expanded, expandedSplit, upstream, branchRoutes(expanded, expandedSplit).slice(0, 2), create);
assert.equal(reduced.nodes.length, 6);
assert.equal(reduced.edges.filter(edge => edge.to === split.config.joinId).length, 2);
assert.deepEqual(removeFromFlow(expanded, split.id).edges.map(edge => [edge.from, edge.to]), [['start', 'end']]);
assert.throws(() => saveNodeDraft(expanded, expandedSplit, upstream, [third], create), /2～6/);
assert.throws(() => removeFromFlow(expanded, 'start'), /保留/);
assert.throws(() => insertOnEdge(original, 'gone', 'exec', create), /变化/);

const conditional = { ...original, nodes: [...original.nodes, { id: 'b', type: 'branch', title: '旧条件', config: { expression: 'verdict == "pass"', source: 'x' }, x: 0, y: 0 }], edges: [{ id: 'conditional', from: 'b', to: 'end', condition: 'false' }] };
const inserted = insertOnEdge(conditional, 'conditional', 'system', create);
assert.equal(inserted.definition.edges.find(edge => edge.from === 'b').condition, 'false');
assert.equal(inserted.definition.edges.find(edge => edge.from === inserted.nodeId).condition, undefined);
for (const direction of ['forward', 'reverse']) {
  const template = flowTemplate(direction, [], [], []);
  const ids = new Set(template.nodes.map(node => node.id));
  assert.equal(ids.size, template.nodes.length);
  assert.ok(template.edges.every(edge => ids.has(edge.from) && ids.has(edge.to)));
  assert.equal(template.nodes.filter(node => node.type === 'human').length, 1);
}
console.log('CR-136 v2 图编辑：19 项断言通过；原图保护、插入重连、分支增删、汇聚回接、旧条件保留。');
rmSync(folder, { recursive: true });
