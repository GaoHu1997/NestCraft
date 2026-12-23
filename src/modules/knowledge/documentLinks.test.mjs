import test from 'node:test';
import assert from 'node:assert/strict';
import { build } from 'esbuild';
const output = await build({ entryPoints: ['src/modules/knowledge/documentLinks.ts'], bundle: true, write: false, platform: 'node', format: 'esm' });
const { resolveRelativeDocumentLink: parse, isLibraryDocumentPath: safe, findDocumentAnchor: anchor } = await import('data:text/javascript;base64,' + Buffer.from(output.outputFiles[0].text).toString('base64'));
const source = '项目/指南/入口.md';
for (const [href, path, heading] of [
  ['发布.md', '项目/指南/发布.md', null], ['./发布.md#回滚步骤', '项目/指南/发布.md', '回滚步骤'],
  ['../索引.md#build-state', '项目/索引.md', 'build-state'], ['../../附件/说明.pdf', '附件/说明.pdf', null],
  ['../接口%20约定.md#字段%20边界', '项目/接口 约定.md', '字段 边界'], ['../%E4%B8%AD%E6%96%87.md', '项目/中文.md', null],
  ['./含%23号.md', '项目/指南/含#号.md', null], ['#本页', '', '本页'], ['./a/../b.md', '项目/指南/b.md', null],
  ['./100%25.md', '项目/指南/100%.md', null],
]) test(`精确相对路径 ${href}`, () => assert.deepEqual(parse(href, source), { path, heading }));
for (const href of [
  '../../../outside.md', '/absolute.md', '//server/file', '\\server\\file', 'C:/x.md', 'https://example.invalid',
  'file:///c:/x', 'javascript:alert(1)', 'data:text/html,x', './bad%ZZ.md', './bad%2fsecret.md', './bad%5csecret.md',
  './bad%00.md', './x.md?download=1', '../../.git/config', '../../NODE_MODULES/a.md', '../../.cards/x.md',
  '../../.ai-md/x.md', './.nestcraft-kb-save-x', './NUL.txt', './tail.', './trailing%20', './a//b.md',
]) test(`拒绝危险／模糊路径 ${JSON.stringify(href)}`, () => assert.throws(() => parse(href, source)));
test('后端canonical路径不二次解码', () => { assert.ok(safe('目录/100%.md')); assert.ok(safe('目录/含#号.md')); assert.ok(!safe('../x.md')); assert.ok(!safe('.Ai-Md/x.md')); });
test('现有id、标题文字、通用slug、重复slug、脚注正确匹配', () => {
  const el = (id, tagName, textContent) => ({ id, tagName, textContent });
  const elements = [el('h-发布流程', 'H1', '发布流程'), el('h-回滚步骤', 'H2', '回滚步骤'), el('h-Build-State', 'H2', 'Build State'), el('h-Build-State-1', 'H2', 'Build State'), el('kb-fn-1', 'LI', 'note')];
  const root = { querySelectorAll: () => elements };
  assert.equal(anchor(root, 'h-回滚步骤'), elements[1]); assert.equal(anchor(root, '回滚步骤'), elements[1]);
  assert.equal(anchor(root, 'build-state'), elements[2]); assert.equal(anchor(root, 'build-state-1'), elements[3]);
  assert.equal(anchor(root, 'kb-fn-1'), elements[4]); assert.equal(anchor(root, '缺失章节'), null);
});
