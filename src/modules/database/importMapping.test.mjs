import test from 'node:test';
import assert from 'node:assert/strict';
import { autoMapColumns, buildImportPayload } from './importMapping.ts';

const targets = ['id', 'name', 'kind', 'created_at'];

test('自动映射按名称大小写不敏感匹配，重复字段只匹配一次', () => {
  assert.deepEqual(autoMapColumns(['ID', ' Name ', 'missing', 'name'], targets), [0, 1, null, null]);
  assert.deepEqual(autoMapColumns(['列 1'], targets), [null]);
});

test('写入载荷按目标表字段顺序排列并跳过未映射列', () => {
  const headers = ['kind', 'skip', 'id'];
  const rows = [['code', 'x', '1'], ['ops', '', '2']];
  const result = buildImportPayload(headers, rows, [2, null, 0], targets, true);
  assert.equal(result.ok, true);
  assert.deepEqual(result.payload.columns, ['id', 'kind']);
  assert.deepEqual(result.payload.rows, [['1', 'code'], ['2', 'ops']]);
  assert.equal(result.payload.mappedCount, 2);
  assert.equal(result.payload.skippedCount, 1);
});

test('空单元格按选项写为 NULL 或空字符串', () => {
  const headers = ['id', 'name'];
  const rows = [['1', ''], ['2', 'Ada']];
  const asNull = buildImportPayload(headers, rows, [0, 1], targets, true);
  assert.deepEqual(asNull.payload.rows, [['1', null], ['2', 'Ada']]);
  const asText = buildImportPayload(headers, rows, [0, 1], targets, false);
  assert.deepEqual(asText.payload.rows, [['1', ''], ['2', 'Ada']]);
});

test('拒绝空映射、重复目标字段、越界目标与长度不一致的映射', () => {
  assert.equal(buildImportPayload(['id'], [['1']], [null], targets, true).ok, false);
  assert.match(buildImportPayload(['id'], [['1']], [null], targets, true).error, /至少/);
  assert.match(buildImportPayload(['id', 'ID'], [['1', '2']], [0, 0], targets, true).error, /多个 CSV 列/);
  assert.match(buildImportPayload(['id'], [['1']], [9], targets, true).error, /无效/);
  assert.match(buildImportPayload(['id', 'name'], [['1', 'a']], [0], targets, true).error, /不一致/);
});
