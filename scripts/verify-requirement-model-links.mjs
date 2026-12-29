// CR-216：数据库设计模型与 Feature 关联投影（design_model_list + design_model_feature）。
// 运行：node scripts/verify-requirement-model-links.mjs
import assert from 'node:assert/strict';
import { readFileSync, writeFileSync } from 'node:fs';
import ts from 'typescript';

const models = [
  { id: 'DB-001', modelKey: 'booking', tableName: 'booking', chineseName: '预约主记录', title: '预约主记录（booking）', description: '预约记录', fields: [{ ordinal: 1, name: 'id', chineseName: '主键', type: 'UUID', required: true, note: '主键' }], featureIds: ['FEAT-011', 'FEAT-012'], createdAt: '', updatedAt: '' },
  { id: 'DB-002', modelKey: 'slot', tableName: 'slot', chineseName: '活动时段', title: '活动时段（slot）', description: '时段容量', fields: [{ ordinal: 1, name: 'capacity', chineseName: '容量', type: 'INTEGER', required: true, note: '>=0' }], featureIds: ['FEAT-012'], createdAt: '', updatedAt: '' },
  { id: 'DB-003', modelKey: 'user_role', tableName: 'user_role', chineseName: '用户与角色权限', title: '用户与角色权限（user_role）', description: '', fields: [], featureIds: [], createdAt: '', updatedAt: '' },
];
globalThis.__cr216LinkApi = { designModelList: async (projectId) => ({ projectId, items: models }) };
const modelsSource = readFileSync('src/modules/projects/requirementModels.ts', 'utf8')
  .replace('import * as api from "@/api";', 'const api = globalThis.__cr216LinkApi;');
const modelsCode = ts.transpileModule(modelsSource, { compilerOptions: { target: ts.ScriptTarget.ES2022, module: ts.ModuleKind.ES2022 } }).outputText;
const modelsModule = await import('data:text/javascript;base64,' + Buffer.from(modelsCode).toString('base64'));
const mindmapSource = readFileSync('src/modules/projects/requirementMindmap.ts', 'utf8');
const mindmapCode = ts.transpileModule(mindmapSource, { compilerOptions: { target: ts.ScriptTarget.ES2022, module: ts.ModuleKind.ES2022 } }).outputText;
const mindmap = await import('data:text/javascript;base64,' + Buffer.from(mindmapCode).toString('base64'));
const { readDesignModels, featureModelIdsFrom } = modelsModule;
const results = [];
async function test(name, run) { await run(); results.push({ name, ok: true }); }

await test('模型读取来自数据库命令；一表一模型（模型标题=中文名（表名））', async () => {
  const list = await readDesignModels('PRJ-1042');
  assert.equal(list.length, 3);
  assert.deepEqual(list.map(model => model.title), ['预约主记录（booking）', '活动时段（slot）', '用户与角色权限（user_role）']);
  assert.ok(list.every(model => model.tableName && model.chineseName && model.source.startsWith('设计模型库')));
});

await test('Feature 关联来自 design_model_feature（featureIds），不解析 Feature 文档编号', async () => {
  const list = await readDesignModels('PRJ-1042');
  assert.deepEqual(featureModelIdsFrom(list), { 'FEAT-011': ['DB-001'], 'FEAT-012': ['DB-001', 'DB-002'] });
  const sources = [
    { key: 'f1', sourceUri: 'docs/Plan/Feature/FEAT-011-a.md', kind: 'feature', entityId: 'FEAT-011', title: 'A', node: { entityId: 'FEAT-011', kind: 'feature', title: 'A', parentId: 'EPIC-001' }, error: null, warning: null },
    { key: 'f2', sourceUri: 'docs/Plan/Feature/FEAT-012-b.md', kind: 'feature', entityId: 'FEAT-012', title: 'B', node: { entityId: 'FEAT-012', kind: 'feature', title: 'B', parentId: 'EPIC-001' }, error: null, warning: null },
  ];
  const nodes = mindmap.mindmapSource(sources, list, featureModelIdsFrom(list));
  const modelNodes = nodes.filter(node => node.kind === 'model');
  assert.deepEqual(modelNodes.map(node => node.id).sort(), ['MODEL-LINK:FEAT-011:DB-001', 'MODEL-LINK:FEAT-012:DB-001', 'MODEL-LINK:FEAT-012:DB-002']);
  assert.equal(modelNodes.find(node => node.id === 'MODEL-LINK:FEAT-011:DB-001').title, '预约主记录（booking）');
  assert.equal(modelNodes.find(node => node.id === 'MODEL-LINK:FEAT-012:DB-002').title, '活动时段（slot）');
  const referenced = new Set(modelNodes.map(node => node.modelId));
  assert.deepEqual(list.filter(model => !referenced.has(model.id)).map(model => model.title), ['用户与角色权限（user_role）']);
});

await test('灯笼布局仍挂在 Feature 正下方（回归）', async () => {
  const list = await readDesignModels('PRJ-1042');
  const sources = [
    { key: 'v1', sourceUri: 'docs/Plan/Vision/VISION-001.md', kind: 'vision', entityId: 'VIS-1', title: 'V', node: { entityId: 'VIS-1', kind: 'vision', title: 'V', parentId: null }, error: null, warning: null },
    { key: 'f1', sourceUri: 'docs/Plan/Feature/FEAT-011-a.md', kind: 'feature', entityId: 'FEAT-011', title: 'A', node: { entityId: 'FEAT-011', kind: 'feature', title: 'A', parentId: 'VIS-1' }, error: null, warning: null },
  ];
  const nodes = mindmap.mindmapSource(sources, list, featureModelIdsFrom(list));
  const layout = mindmap.layoutMindmap({ id: 'VIS-1', kind: 'vision', title: 'V' }, nodes, new Set());
  const feature = layout.nodes.find(node => node.id === 'FEAT-011');
  const lantern = layout.nodes.find(node => node.kind === 'model');
  assert.ok(feature && lantern && lantern.lantern);
  assert.ok(lantern.y > feature.y + feature.height);
  assert.ok(Math.abs(lantern.x + lantern.width / 2 - (feature.x + feature.width / 2)) <= 0.5);
  assert.ok(layout.edges.some(edge => edge.lantern && edge.dashed && edge.from === 'FEAT-011' && edge.to === lantern.id));
});

await test('缺失模型关系不静默消失：对应占位待核对（仅关联引用不存在模型时）', async () => {
  const sources = [{ key: 'f1', sourceUri: 'docs/Plan/Feature/FEAT-001-a.md', kind: 'feature', entityId: 'FEAT-001', title: 'A', node: { entityId: 'FEAT-001', kind: 'feature', title: 'A', parentId: 'EPIC-001' }, error: null, warning: null }];
  const nodes = mindmap.mindmapSource(sources, [], { 'FEAT-001': ['DB-MISSING'] });
  const missing = nodes.find(node => node.missingModel);
  assert.ok(missing && missing.id === 'MODEL-LINK:FEAT-001:DB-MISSING' && missing.title === '未找到设计模型（待核对）');
});

const report = { suite: 'CR216-model-links', executedAt: new Date().toISOString(), results };
writeFileSync('docs/Test/cr216-model-links.json', JSON.stringify(report, null, 2) + '\n');
console.log(JSON.stringify(report, null, 2));
delete globalThis.__cr216LinkApi;
