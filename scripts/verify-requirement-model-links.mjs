// CR-187 修订：Feature—模型关联解析（链接目标登记、无冒号标题、文件名别名、重名编号多文档）。
// 运行：node scripts/verify-requirement-model-links.mjs
import assert from 'node:assert/strict';
import { readFileSync, writeFileSync } from 'node:fs';
import ts from 'typescript';

let listingFiles = [];
const readText = new Map();
globalThis.__linkModelApi = {
  fsListTree: async () => listingFiles,
  fsReadFile: async (_root, path) => { if (!readText.has(path)) throw Error('MISSING:' + path); return readText.get(path); },
};
const displayPathModule = { exports: {} };
new Function('module', 'exports', ts.transpileModule(readFileSync('src/utils/displayPath.ts', 'utf8'), { compilerOptions: { target: ts.ScriptTarget.ES2022, module: ts.ModuleKind.CommonJS } }).outputText)(displayPathModule, displayPathModule.exports);
globalThis.__linkDisplayPath = displayPathModule.exports.displayPath;

const modelsSource = readFileSync('src/modules/projects/requirementModels.ts', 'utf8')
  .replace('import * as api from "@/api";', 'const api = globalThis.__linkModelApi;')
  .replace('import { displayPath } from "@/utils/displayPath";', 'const displayPath = globalThis.__linkDisplayPath;');
const modelsCode = ts.transpileModule(modelsSource, { compilerOptions: { target: ts.ScriptTarget.ES2022, module: ts.ModuleKind.ES2022 } }).outputText;
const modelsModule = await import('data:text/javascript;base64,' + Buffer.from(modelsCode).toString('base64'));
globalThis.__linkModels = modelsModule;

const mindmapSource = readFileSync('src/modules/projects/requirementMindmap.ts', 'utf8');
const mindmapCode = ts.transpileModule(mindmapSource, { compilerOptions: { target: ts.ScriptTarget.ES2022, module: ts.ModuleKind.ES2022 } }).outputText;
const mindmap = await import('data:text/javascript;base64,' + Buffer.from(mindmapCode).toString('base64'));

const { parseModelTitle, declaredModelIds, resolveDeclaredModels, readDesignModels } = modelsModule;
const results = [];
async function test(name, run) { await run(); results.push({ name, ok: true }); }

await test('链接目标中的 DB 编号算显式登记，代码围栏与 URL 不算', async () => {
  const md = '见 [DB](../../DB/DB-CR174-模型路由精简配置设计.md) 与 [数据](../DB/DB-CR078-日程表与用量聚合.md)，外链 https://example.com/DB-FAKE-9 不算。\n```\nDB-CR999\n```\n正文 DB-CR200。';
  assert.deepEqual(declaredModelIds(md), ['DB-CR174', 'DB-CR078', 'DB-CR200']);
});

await test('有冒号标题行为保持：DB-编号：标题', async () => {
  const model = parseModelTitle('# DB-CR055-v2：性能目录与索引发布设计\n', 'docs/DB/DB-CR055-性能目录与索引发布设计.md');
  assert.equal(model.id, 'DB-CR055-v2');
  assert.equal(model.title, '性能目录与索引发布设计');
  assert.deepEqual(model.aliasIds, ['DB-CR055']);
});

await test('无冒号标题可解析：DB-编号 标题', async () => {
  const model = parseModelTitle('# DB-CR130 新会话默认值数据契约\n', 'docs/DB/DB-CR130-新会话默认值.md');
  assert.equal(model.id, 'DB-CR130');
  assert.equal(model.title, '新会话默认值数据契约');
  assert.deepEqual(model.aliasIds, []);
});

await test('斜杠分隔标题可解析，文件名复合编号记为别名', async () => {
  const model = parseModelTitle('# DB-CR136 / FEAT-031：验收轮次与有限返工数据增量\n', 'docs/DB/DB-CR136-FEAT031-验收轮次与返工.md');
  assert.equal(model.id, 'DB-CR136');
  assert.ok(model.title.includes('验收轮次与有限返工数据增量'));
  assert.deepEqual(model.aliasIds, ['DB-CR136-FEAT031']);
});

await test('标题编号与文件名不一致时可按文件名编号解析', async () => {
  const model = parseModelTitle('# DB-CR086：知识库链接索引\n', 'docs/DB/DB-CR088-知识库链接索引.md');
  assert.equal(model.id, 'DB-CR086');
  assert.deepEqual(model.aliasIds, ['DB-CR088']);
  assert.deepEqual(resolveDeclaredModels([model], 'DB-CR088').map(item => item.id), ['DB-CR086']);
  assert.deepEqual(resolveDeclaredModels([model], 'DB-CR086').map(item => item.id), ['DB-CR086']);
  assert.deepEqual(resolveDeclaredModels([model], 'DB-NOPE'), []);
});

await test('重名编号的多篇模型文档各自保留并被同一编号同时命中', async () => {
  const files = ['D:/p/docs/DB/DB-CR032-逆向分片检查点.md', 'D:/p/docs/DB/DB-CR032-同步基线与语义追踪.md'];
  listingFiles = files.map(path => ({ name: path.split('/').pop(), path, isDir: false, size: 10 }));
  readText.set(files[0], '# DB-CR032：逆向分片检查点与证据回执\n');
  readText.set(files[1], '# DB-CR032：同步基线与语义追踪\n');
  const models = await readDesignModels('D:/p');
  assert.deepEqual(models.map(model => model.id).sort(), ['DB-CR032', 'DB-CR032#2']);
  const matched = resolveDeclaredModels(models, 'DB-CR032');
  assert.equal(matched.length, 2);
  assert.deepEqual(matched.map(model => model.title).sort(), ['同步基线与语义追踪', '逆向分片检查点与证据回执']);
});

await test('导图投影：每个命中模型各成一条灯笼，重名多文档与别名都挂上，真正缺文档才待核对', async () => {
  const records = [
    ['D:/p2/docs/DB/DB-CR032-逆向分片检查点.md', '# DB-CR032：逆向分片检查点与证据回执\n'],
    ['D:/p2/docs/DB/DB-CR032-同步基线与语义追踪.md', '# DB-CR032：同步基线与语义追踪\n'],
    ['D:/p2/docs/DB/DB-CR088-知识库链接索引.md', '# DB-CR086：知识库链接索引\n'],
    ['D:/p2/docs/DB/DB-CR999-未引用.md', '# DB-CR999：未被引用的模型\n'],
  ];
  listingFiles = records.map(([path]) => ({ name: path.split('/').pop(), path, isDir: false, size: 10 }));
  for (const [path, text] of records) readText.set(path, text);
  const models = await readDesignModels('D:/p2');
  const sources = [
    { key: 'f1', sourceUri: 'docs/Plan/Feature/FEAT-001-a.md', kind: 'feature', entityId: 'FEAT-001', title: 'A', node: { entityId: 'FEAT-001', kind: 'feature', title: 'A', parentId: 'EPIC-001' }, error: null, warning: null },
    { key: 'f2', sourceUri: 'docs/Plan/Feature/FEAT-002-b.md', kind: 'feature', entityId: 'FEAT-002', title: 'B', node: { entityId: 'FEAT-002', kind: 'feature', title: 'B', parentId: 'EPIC-001' }, error: null, warning: null },
  ];
  const featureModelIds = { 'FEAT-001': ['DB-CR032', 'DB-CR088', 'DB-MISSING'], 'FEAT-002': ['DB-CR032'] };
  const nodes = mindmap.mindmapSource(sources, models, featureModelIds);
  const modelNodes = nodes.filter(node => node.kind === 'model');
  const ids = modelNodes.map(node => node.id).sort();
  assert.deepEqual(ids, [
    'MODEL-LINK:FEAT-001:DB-CR032', 'MODEL-LINK:FEAT-001:DB-CR032#2', 'MODEL-LINK:FEAT-001:DB-CR086', 'MODEL-LINK:FEAT-001:DB-MISSING', 'MODEL-LINK:FEAT-002:DB-CR032', 'MODEL-LINK:FEAT-002:DB-CR032#2',
  ]);
  assert.equal(modelNodes.find(node => node.id === 'MODEL-LINK:FEAT-001:DB-CR086').title, '知识库链接索引');
  assert.equal(modelNodes.find(node => node.id === 'MODEL-LINK:FEAT-001:DB-MISSING').missingModel, true);
  assert.equal(modelNodes.filter(node => node.missingModel).length, 1);
  const referenced = new Set();
  for (const declared of Object.values(featureModelIds)) for (const id of declared) for (const model of resolveDeclaredModels(models, id)) referenced.add(model.id);
  assert.deepEqual(models.filter(model => !referenced.has(model.id)).map(model => model.title), ['未被引用的模型']);
});

await test('灯笼布局仍挂在 Feature 正下方（回归）', async () => {
  const records = [['D:/p3/docs/DB/DB-CR088-知识库链接索引.md', '# DB-CR086：知识库链接索引\n']];
  listingFiles = records.map(([path]) => ({ name: path.split('/').pop(), path, isDir: false, size: 10 }));
  for (const [path, text] of records) readText.set(path, text);
  const models = await readDesignModels('D:/p3');
  const sources = [{ key: 'v1', sourceUri: 'docs/Plan/VISION-001.md', kind: 'vision', entityId: 'VIS-1', title: 'V', node: { entityId: 'VIS-1', kind: 'vision', title: 'V', parentId: null }, error: null, warning: null }, { key: 'f1', sourceUri: 'docs/Plan/Feature/FEAT-001-a.md', kind: 'feature', entityId: 'FEAT-001', title: 'A', node: { entityId: 'FEAT-001', kind: 'feature', title: 'A', parentId: 'VIS-1' }, error: null, warning: null }];
  const nodes = mindmap.mindmapSource(sources, models, { 'FEAT-001': ['DB-CR088'] });
  const layout = mindmap.layoutMindmap({ id: 'VIS-1', kind: 'vision', title: 'V' }, nodes, new Set());
  const feature = layout.nodes.find(node => node.id === 'FEAT-001');
  const lantern = layout.nodes.find(node => node.kind === 'model');
  assert.ok(feature && lantern && lantern.lantern);
  assert.ok(lantern.y > feature.y + feature.height);
  assert.ok(Math.abs(lantern.x + lantern.width / 2 - (feature.x + feature.width / 2)) <= 0.5);
  assert.ok(layout.edges.some(edge => edge.lantern && edge.dashed && edge.from === 'FEAT-001' && edge.to === lantern.id));
});

const report = { suite: 'CR187-model-link-resolution', executedAt: new Date().toISOString(), results };
writeFileSync('docs/Test/requirement-model-links.json', JSON.stringify(report, null, 2) + '\n');
console.log(JSON.stringify(report, null, 2));
delete globalThis.__linkModelApi; delete globalThis.__linkDisplayPath; delete globalThis.__linkModels;

