import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import vm from 'node:vm';
import ts from 'typescript';

const source = fs.readFileSync(new URL('./queryTabs.ts', import.meta.url), 'utf8');
const exports = {};
vm.runInNewContext(ts.transpile(source, { target: ts.ScriptTarget.ES2021, module: ts.ModuleKind.CommonJS }), { exports });
const { createQueryTab, replaceQueryTab, removeQueryTab, queryTabDirty, queryTabNeedsCloseConfirmation, beginQueryTab, settleQueryTab, sqlToExecute } = exports;

test('多标签 SQL 与结果状态互相独立', () => {
  let tabs = [createQueryTab(1, '查询 1', 'select 1;'), createQueryTab(2, '查询 2')];
  tabs = replaceQueryTab(tabs, 1, { result: { rows: [[1]] } });
  tabs = replaceQueryTab(tabs, 2, { sql: 'select 2;' });
  assert.equal(tabs[0].sql, 'select 1;');
  assert.deepEqual(JSON.parse(JSON.stringify(tabs[0].result)), { rows: [[1]] });
  assert.equal(tabs[1].sql, 'select 2;');
  assert.equal(tabs[1].result, null);
  assert.equal(queryTabDirty(tabs[0]), false);
  assert.equal(queryTabDirty(tabs[1]), true);
});

test('重复请求阻止且不匹配的 request ID 不能回填结果', () => {
  let tabs = [createQueryTab(7, '查询 7', 'select 7;')];
  tabs = beginQueryTab(tabs, 7, 40);
  const duplicate = beginQueryTab(tabs, 7, 41);
  assert.equal(duplicate[0].requestId, 40);
  const stale = settleQueryTab(tabs, 7, 41, { rows: [['stale']] });
  assert.equal(stale[0].running, true);
  assert.equal(stale[0].result, null);
  tabs = settleQueryTab(tabs, 7, 40, { rows: [['new']] });
  assert.equal(tabs[0].running, false);
  assert.deepEqual(JSON.parse(JSON.stringify(tabs[0].result)), { rows: [['new']] });
});

test('关闭运行中标签被拒绝，关闭有内容标签需确认，最后标签替换为空白标签', () => {
  let tabs = [createQueryTab(1, '查询 1', 'select 1;')];
  tabs = replaceQueryTab(tabs, 1, { sql: 'select 2;' });
  assert.equal(queryTabNeedsCloseConfirmation(tabs[0]), true);
  tabs = beginQueryTab(tabs, 1, 1);
  const blocked = removeQueryTab(tabs, 1, 2);
  assert.equal(blocked.tabs, tabs);
  assert.equal(blocked.activeId, 1);
  tabs = settleQueryTab(tabs, 1, 1, { rows: [] });
  const closed = removeQueryTab(tabs, 1, 2);
  assert.equal(closed.tabs.length, 1);
  assert.equal(closed.tabs[0].id, 2);
  assert.equal(closed.tabs[0].sql, '');
  assert.equal(closed.tabs[0].result, null);
  assert.equal(queryTabNeedsCloseConfirmation(closed.tabs[0]), false);
});

test('关闭其中一项选择稳定相邻标签，错误只写回所属标签', () => {
  let tabs = [createQueryTab(1), createQueryTab(2), createQueryTab(3)];
  tabs = settleQueryTab(beginQueryTab(tabs, 2, 9), 2, 9, null, 'ODBC failed');
  assert.equal(tabs[1].error, 'ODBC failed');
  assert.equal(tabs[0].error, '');
  assert.equal(tabs[2].error, '');
  const closed = removeQueryTab(tabs, 2, 4);
  assert.deepEqual(Array.from(closed.tabs, tab => tab.id), [1, 3]);
  assert.equal(closed.activeId, 3);
});

test('有选区时仅返回选区 SQL，无选区时回退全文并拒绝空白语句', () => {
  const sql = ' SELECT id FROM projects;\nSELECT name FROM sessions; ';
  const start = sql.indexOf('SELECT name');
  assert.equal(sqlToExecute(sql, start, sql.length - 1), 'SELECT name FROM sessions;');
  assert.equal(sqlToExecute(sql, 0, 0), sql.trim());
  assert.equal(sqlToExecute(' \n\t ', 0, 0), null);
  assert.equal(sqlToExecute(sql, 4, 7), 'ECT');
  assert.equal(sqlToExecute(sql, 20, 10), sql.trim());
});

test('选区执行只保存执行快照，不能覆盖完整 SQL 草稿', () => {
  const sourceSql = 'SELECT id, name FROM projects;\nSELECT id FROM sessions;';
  let tabs = [createQueryTab(8, '查询 8', sourceSql)];
  tabs = beginQueryTab(tabs, 8, 12, 'SELECT id FROM sessions;', 'selection');
  assert.equal(tabs[0].sql, sourceSql);
  assert.equal(tabs[0].executedSql, 'SELECT id FROM sessions;');
  assert.equal(tabs[0].executionScope, 'selection');
  tabs = settleQueryTab(tabs, 8, 12, { columns: ['id'], rows: [['s1']], truncated: false });
  assert.equal(tabs[0].sql, sourceSql);
  assert.equal(tabs[0].executionScope, 'selection');
});
