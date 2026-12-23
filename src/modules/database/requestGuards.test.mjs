import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import vm from 'node:vm';
import ts from 'typescript';

const source = fs.readFileSync(new URL('./requestGuards.ts', import.meta.url), 'utf8');
const exports = {};
vm.runInNewContext(ts.transpile(source, { target: ts.ScriptTarget.ES2021, module: ts.ModuleKind.CommonJS }), { exports });
const { isCurrentSourceRequest } = exports;

test('目录请求只接受当前 source 和最新 epoch', () => {
  assert.equal(isCurrentSourceRequest(2, 'source-b', 2, 'source-b'), true);
  assert.equal(isCurrentSourceRequest(1, 'source-a', 2, 'source-b'), false);
  assert.equal(isCurrentSourceRequest(2, 'source-a', 2, 'source-b'), false);
  assert.equal(isCurrentSourceRequest(3, 'source-b', 2, 'source-b'), false);
});

test('表数据与字段请求仅允许当前数据源和最新表选择回填', () => {
  assert.equal(isCurrentSourceRequest(8, 'source-b', 8, 'source-b'), true);
  assert.equal(isCurrentSourceRequest(7, 'source-b', 8, 'source-b'), false);
  assert.equal(isCurrentSourceRequest(8, 'source-a', 8, 'source-b'), false);
});
