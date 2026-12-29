// CR-216：数据库设计模型投影（design_model_list；内存 IPC 夹具，不读项目 docs/DB 文件）。
// 运行：node scripts/verify-bug023-models.mjs
import assert from 'node:assert/strict';
import { readFileSync, writeFileSync } from 'node:fs';
import ts from 'typescript';

let calls = 0;
let fail = null;
globalThis.__cr216ModelApi = {
  designModelList: (projectId) => {
    calls++;
    if (fail) return Promise.reject(Error(fail));
    return Promise.resolve({ projectId, items: [] });
  },
};
const source = readFileSync('src/modules/projects/requirementModels.ts', 'utf8')
  .replace('import * as api from "@/api";', 'const api = globalThis.__cr216ModelApi;');
const code = ts.transpileModule(source, { compilerOptions: { target: ts.ScriptTarget.ES2022, module: ts.ModuleKind.ES2022 } }).outputText;
const { readDesignModels, resolveDeclaredModels, featureModelIdsFrom, modelFieldsMarkdown } = await import('data:text/javascript;base64,' + Buffer.from(code).toString('base64'));
const results = [];
async function test(name, run) { await run(); results.push({ name, ok: true }); }

await test('同项目在途读取合并且只请求数据库接口 design_model_list（不扫描项目文件）', async () => {
  let release = () => {};
  globalThis.__cr216ModelApi.designModelList = (projectId) => { calls++; return new Promise(resolve => { release = resolve; }); };
  const first = readDesignModels('PRJ-1042'), second = readDesignModels('prj-1042');
  assert.equal(first, second); assert.equal(calls, 1);
  release({ projectId: 'PRJ-1042', items: [
    { id: 'DB-001', modelKey: 'booking', tableName: 'booking', chineseName: '预约主记录', title: '预约主记录（booking）', description: '', fields: [], featureIds: ['FEAT-011'], createdAt: '', updatedAt: '' },
  ] });
  const list = await first;
  assert.equal(list.length, 1); assert.equal(list[0].title, '预约主记录（booking）'); assert.equal(list[0].source, '设计模型库 · 表 booking');
});

await test('终态释放后刷新重新读取数据库', async () => {
  globalThis.__cr216ModelApi.designModelList = (projectId) => { calls++; return Promise.resolve({ projectId, items: [] }); };
  const before = calls;
  assert.deepEqual(await readDesignModels('PRJ-1042'), []); assert.equal(calls, before + 1);
});

await test('不同项目并发请求结果隔离', async () => {
  const releases = new Map();
  globalThis.__cr216ModelApi.designModelList = projectId => new Promise(resolve => releases.set(projectId, resolve));
  const a = readDesignModels('A'), b = readDesignModels('B');
  const reply = (projectId, tableName, chineseName) => ({ projectId, items: [{ id: 'DB-' + tableName, modelKey: tableName, tableName, chineseName, title: chineseName + '（' + tableName + '）', description: '', fields: [], featureIds: [], createdAt: '', updatedAt: '' }] });
  releases.get('B')(reply('B', 'slot', '活动时段')); releases.get('A')(reply('A', 'booking', '预约主记录'));
  assert.equal((await a)[0].tableName, 'booking'); assert.equal((await b)[0].tableName, 'slot');
});

await test('读取失败可见且可重试，不返回伪空', async () => {
  fail = 'DESIGN_MODEL_LIST_FAILED';
  globalThis.__cr216ModelApi.designModelList = () => Promise.reject(Error(fail));
  await assert.rejects(readDesignModels('FAILED'), /DESIGN_MODEL_LIST_FAILED/);
  fail = null; globalThis.__cr216ModelApi.designModelList = (projectId) => Promise.resolve({ projectId, items: [] });
  assert.deepEqual(await readDesignModels('FAILED'), []);
});

await test('接口返回结构无效时显式报错，不静默当作空模型', async () => {
  globalThis.__cr216ModelApi.designModelList = () => Promise.resolve({ projectId: 'X' });
  await assert.rejects(readDesignModels('X'), /设计模型查询结果无效/);
});

await test('展示名缺省时由中文名+表名生成；字段表格与 Feature 关联映射正确', async () => {
  const model = { id: 'DB-001', modelKey: 'booking', tableName: 'booking', chineseName: '预约主记录', title: '', description: '预约记录', fields: [
    { ordinal: 1, name: 'id', chineseName: '主键', type: 'UUID', required: true, note: '主键' },
    { ordinal: 2, name: 'status', chineseName: '状态', type: 'TEXT', required: true, note: 'p|q' },
  ], featureIds: ['FEAT-011', 'FEAT-012'], createdAt: '', updatedAt: '' };
  globalThis.__cr216ModelApi.designModelList = () => Promise.resolve({ projectId: 'P', items: [model] });
  const list = await readDesignModels('P');
  assert.equal(list[0].title, '预约主记录（booking）');
  assert.deepEqual(resolveDeclaredModels(list, 'DB-001').map(item => item.id), ['DB-001']);
  assert.deepEqual(resolveDeclaredModels(list, 'booking').map(item => item.id), ['DB-001']);
  assert.deepEqual(resolveDeclaredModels(list, 'DB-404'), []);
  assert.deepEqual(featureModelIdsFrom(list), { 'FEAT-011': ['DB-001'], 'FEAT-012': ['DB-001'] });
  const markdown = modelFieldsMarkdown(list[0]);
  assert.ok(markdown.includes('| 1 | id | 主键 | UUID | 是 | 主键 |'));
  assert.ok(markdown.includes('| 2 | status | 状态 | TEXT | 是 | p\\|q |'));
});

const report = { suite: 'CR216-DB-design-models', executedAt: new Date().toISOString(), results };
writeFileSync('docs/Test/cr216-models.json', JSON.stringify(report, null, 2) + '\n');
console.log(JSON.stringify(report, null, 2));
delete globalThis.__cr216ModelApi;
