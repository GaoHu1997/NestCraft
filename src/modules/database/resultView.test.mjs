import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import vm from 'node:vm';
import ts from 'typescript';

const source = fs.readFileSync(new URL('./resultView.ts', import.meta.url), 'utf8');
const exports = {};
vm.runInNewContext(ts.transpile(source, { target: ts.ScriptTarget.ES2021, module: ts.ModuleKind.CommonJS }), { exports });
const { viewResultRows, nextResultSort } = exports;
const tabSource = fs.readFileSync(new URL('./queryTabs.ts', import.meta.url), 'utf8');
const tabExports = {};
vm.runInNewContext(ts.transpile(tabSource, { target: ts.ScriptTarget.ES2021, module: ts.ModuleKind.CommonJS }), { exports: tabExports });
const { createQueryTab, replaceQueryTab, beginQueryTab, settleQueryTab } = tabExports;
const rows = [['id-2', 'Database tools', 'code'], ['id-1', 'workspace', 'work'], ['id-3', null, 'code'], ['id-4', 'database model', 'data']];

test('结果筛选只匹配已加载单元格且不修改原行集', () => {
  const snapshot = rows.map(row => [...row]);
  assert.deepEqual(JSON.parse(JSON.stringify(viewResultRows(rows, ' DATABASE ', null, 'asc'))), [rows[0], rows[3]]);
  assert.deepEqual(JSON.parse(JSON.stringify(viewResultRows(rows, 'not-found', null, 'asc'))), []);
  assert.deepEqual(JSON.parse(JSON.stringify(rows)), snapshot);
});

test('列排序支持数值文本次序、方向反转与稳定平手', () => {
  const values = [['r2', '2'], ['r1', '1'], ['r3', '1'], ['r10', '10']];
  assert.deepEqual(JSON.parse(JSON.stringify(viewResultRows(values, '', 1, 'asc').map(row => row[0]))), ['r1', 'r3', 'r2', 'r10']);
  assert.deepEqual(JSON.parse(JSON.stringify(viewResultRows(values, '', 1, 'desc').map(row => row[0]))), ['r10', 'r2', 'r1', 'r3']);
});

test('NULL 作为空显示值；无效或越界列索引不重新排列行', () => {
  assert.deepEqual(JSON.parse(JSON.stringify(viewResultRows(rows.slice(0, 3), '', 1, 'asc').map(row => row[0]))), ['id-3', 'id-2', 'id-1']);
  assert.deepEqual(JSON.parse(JSON.stringify(viewResultRows(rows, '', 20, 'desc'))), JSON.parse(JSON.stringify(rows)));
  assert.deepEqual(JSON.parse(JSON.stringify(viewResultRows(rows, '', -1, 'desc'))), JSON.parse(JSON.stringify(rows)));
});

test('切换列从升序开始，同列再次点击反转方向', () => {
  assert.deepEqual(JSON.parse(JSON.stringify(nextResultSort(null, 'asc', 1))), { column: 1, direction: 'asc' });
  assert.deepEqual(JSON.parse(JSON.stringify(nextResultSort(1, 'asc', 1))), { column: 1, direction: 'desc' });
  assert.deepEqual(JSON.parse(JSON.stringify(nextResultSort(1, 'desc', 2))), { column: 2, direction: 'asc' });
});

test('过滤和排序状态按查询标签隔离，执行新结果后保留视图条件', () => {
  let tabs = [createQueryTab(1, '查询 1'), createQueryTab(2, '查询 2')];
  tabs = replaceQueryTab(tabs, 1, { resultFilter: 'Database', resultSortColumn: 1, resultSortDirection: 'desc', result: { columns: ['id', 'name', 'kind'], rows, truncated: false } });
  tabs = replaceQueryTab(tabs, 2, { resultFilter: 'work', resultSortColumn: null, resultSortDirection: 'asc', result: { columns: ['id', 'name', 'kind'], rows, truncated: false } });
  assert.deepEqual(JSON.parse(JSON.stringify(viewResultRows(tabs[0].result.rows, tabs[0].resultFilter, tabs[0].resultSortColumn, tabs[0].resultSortDirection).map(row => row[0]))), ['id-2', 'id-4']);
  assert.deepEqual(JSON.parse(JSON.stringify(viewResultRows(tabs[1].result.rows, tabs[1].resultFilter, tabs[1].resultSortColumn, tabs[1].resultSortDirection).map(row => row[0]))), ['id-1']);
  tabs = settleQueryTab(beginQueryTab(tabs, 1, 77, 'SELECT id, name, kind FROM projects;'), 1, 77, { columns: ['id', 'name', 'kind'], rows: [['z', 'Database', 'x'], ['a', 'Database', 'x']], truncated: false });
  assert.equal(tabs[0].resultFilter, 'Database');
  assert.equal(tabs[0].resultSortColumn, 1);
  assert.deepEqual(JSON.parse(JSON.stringify(viewResultRows(tabs[0].result.rows, tabs[0].resultFilter, tabs[0].resultSortColumn, tabs[0].resultSortDirection).map(row => row[0]))), ['z', 'a']);
  assert.deepEqual(JSON.parse(JSON.stringify(tabs[1].result.rows)), JSON.parse(JSON.stringify(rows)));
});
