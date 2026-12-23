import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import vm from 'node:vm';
import ts from 'typescript';

const source = fs.readFileSync(new URL('./queryBuilder.ts', import.meta.url), 'utf8');
const exports = {};
vm.runInNewContext(ts.transpile(source, { target: ts.ScriptTarget.ES2021, module: ts.ModuleKind.CommonJS }), { exports, TextEncoder });
const { buildSelectQuery, queryDialect } = exports;

const table = { schema: 'app', name: 'projects', columns: ['id', 'name', 'kind', 'price', 'active'] };
const filter = (overrides = {}) => ({ column: 'name', operator: '=', value: 'demo', valueKind: 'text', join: 'AND', ...overrides });

test('方言映射覆盖七类数据源', () => {
  assert.equal(queryDialect('mysql'), 'mysql');
  assert.equal(queryDialect('tidb'), 'mysql');
  assert.equal(queryDialect('postgresql'), 'postgres');
  assert.equal(queryDialect('kingbase'), 'postgres');
  assert.equal(queryDialect('sqlserver'), 'mssql');
  assert.equal(queryDialect('oracle'), 'oracle');
  assert.equal(queryDialect('dameng'), 'oracle');
});

test('MySQL 生成反引号标识符、字段/排序/LIMIT 与十六进制文本字面量', () => {
  const sql = buildSelectQuery('mysql', table, {
    columns: ['id', 'name'],
    filters: [filter({ value: "a'b" })],
    orderBy: [{ column: 'id', descending: true }],
    limit: 50,
  });
  assert.equal(sql, "SELECT `id`, `name`\nFROM `app`.`projects`\nWHERE `name` = CONVERT(X'612762' USING utf8mb4)\nORDER BY `id` DESC\nLIMIT 50");
});

test('PostgreSQL 使用 E 字符串转义单引号与反斜杠', () => {
  const sql = buildSelectQuery('postgres', table, {
    columns: ['id'],
    filters: [filter({ value: "O'Reilly\\x" })],
    orderBy: [],
    limit: 25,
  });
  assert.ok(sql.includes('WHERE "name" = E\'O\'\'Reilly\\\\x\''));
  assert.ok(sql.endsWith('\nLIMIT 25'));
  assert.ok(sql.includes('FROM "app"."projects"'));
});

test('SQL Server 使用 TOP、方括号与 N 字符串，布尔转为 1/0', () => {
  const sql = buildSelectQuery('mssql', table, {
    columns: ['id', 'active'],
    filters: [filter({ column: 'active', operator: '=', value: 'true', valueKind: 'boolean' }), filter({ column: 'price', operator: '>=', value: '10.5', valueKind: 'number', join: 'OR' })],
    orderBy: [{ column: 'price', descending: false }],
    limit: 10,
  });
  assert.equal(sql, 'SELECT TOP 10 [id], [active]\nFROM [app].[projects]\nWHERE [active] = 1\n  OR [price] >= 10.5\nORDER BY [price] ASC');
});

test('Oracle 使用双引号与 FETCH FIRST，LIKE 保留通配符', () => {
  const sql = buildSelectQuery('oracle', { schema: 'HR', name: 'EMP', columns: ['ID', 'NAME'] }, {
    columns: ['ID', 'NAME'],
    filters: [filter({ column: 'NAME', operator: 'LIKE', value: "A'B%" })],
    orderBy: [{ column: 'ID', descending: false }],
    limit: 100,
  });
  assert.equal(sql, 'SELECT "ID", "NAME"\nFROM "HR"."EMP"\nWHERE "NAME" LIKE \'A\'\'B%\'\nORDER BY "ID" ASC\nFETCH FIRST 100 ROWS ONLY');
});

test('IN / NOT IN 与 IS NULL 条件正确生成', () => {
  const sql = buildSelectQuery('postgres', table, {
    columns: ['id'],
    filters: [filter({ column: 'kind', operator: 'IN', value: 'code, data , ops' }), filter({ column: 'price', operator: 'IS NULL', value: '', valueKind: 'number', join: 'OR' })],
    orderBy: [],
    limit: 5,
  });
  assert.ok(sql.includes('WHERE "kind" IN (E\'code\', E\'data\', E\'ops\')\n  OR "price" IS NULL'));
});

test('非法输入被拒绝：未知字段、空字段、重复字段、越界 limit、非法数字与非文本 LIKE', () => {
  assert.throws(() => buildSelectQuery('mysql', table, { columns: ['missing'], filters: [], orderBy: [], limit: 10 }), /不在当前表结构/);
  assert.throws(() => buildSelectQuery('mysql', table, { columns: [], filters: [], orderBy: [], limit: 10 }), /至少选择一个/);
  assert.throws(() => buildSelectQuery('mysql', table, { columns: ['id', 'id'], filters: [], orderBy: [], limit: 10 }), /不能重复/);
  assert.throws(() => buildSelectQuery('mysql', table, { columns: ['id'], filters: [], orderBy: [], limit: 0 }), /最大行数/);
  assert.throws(() => buildSelectQuery('mysql', table, { columns: ['id'], filters: [], orderBy: [], limit: 100001 }), /最大行数/);
  assert.throws(() => buildSelectQuery('mysql', table, { columns: ['id'], filters: [filter({ column: 'price', operator: '=', value: '1; DROP TABLE x', valueKind: 'number' })], orderBy: [], limit: 10 }), /有限数字/);
  assert.throws(() => buildSelectQuery('mysql', table, { columns: ['id'], filters: [filter({ operator: 'LIKE', valueKind: 'number', value: '1' })], orderBy: [], limit: 10 }), /LIKE/);
  assert.throws(() => buildSelectQuery('mysql', table, { columns: ['id'], filters: [filter({ column: 'id', operator: 'IN', value: ' , ' })], orderBy: [], limit: 10 }), /至少一个值/);
  assert.throws(() => buildSelectQuery('mysql', table, { columns: ['id'], filters: [], orderBy: [{ column: 'ghost', descending: false }], limit: 10 }), /不在当前表结构/);
  assert.throws(() => buildSelectQuery('mysql', table, { columns: ['id'], filters: [], orderBy: [], limit: 1.5 }), /最大行数/);
});
