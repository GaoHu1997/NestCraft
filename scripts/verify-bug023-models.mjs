// BUG-023：执行真实模型投影模块，IPC以可控夹具替代。
import assert from 'node:assert/strict';
import { readFileSync, writeFileSync } from 'node:fs';
import ts from 'typescript';
const calls = [];
let listing;
globalThis.__bug023ModelApi = {
  fsListTree: (...args) => { calls.push(args); return listing(...args); },
  fsReadFile: async (_root, path) => { if (path.endsWith('unreadable.md')) throw Error('FILE_BUSY'); return '# DB-001：项目模型'; },
};
const displayPathModule = { exports: {} };
new Function('module', 'exports', ts.transpileModule(readFileSync('src/utils/displayPath.ts', 'utf8'), { compilerOptions: { target: ts.ScriptTarget.ES2022, module: ts.ModuleKind.CommonJS } }).outputText)(displayPathModule, displayPathModule.exports);
globalThis.__bug023DisplayPath = displayPathModule.exports.displayPath;
const source = readFileSync('src/modules/projects/requirementModels.ts', 'utf8')
  .replace('import * as api from "@/api";', 'const api = globalThis.__bug023ModelApi;')
  .replace('import { displayPath } from "@/utils/displayPath";', 'const displayPath = globalThis.__bug023DisplayPath;');
const code = ts.transpileModule(source, { compilerOptions: { target: ts.ScriptTarget.ES2022, module: ts.ModuleKind.ES2022 } }).outputText;
const { readDesignModels, projectRelativePath } = await import('data:text/javascript;base64,' + Buffer.from(code).toString('base64'));
const results = [];
async function test(name, run) { await run(); results.push({ name, ok: true }); }
const file = path => ({ name: path.split('/').pop(), path, isDir: false, size: 32 });
await test('同根在途合并且仅请求docs/DB', async () => {
  let release; listing = () => new Promise(resolve => { release = resolve; });
  const first = readDesignModels('D:/project'), second = readDesignModels('d:\\project\\');
  assert.equal(first, second); assert.equal(calls.length, 1); assert.deepEqual(calls[0], ['D:/project', 20, 'docs/DB']);
  release([file('D:/project/docs/DB/DB-001.md'), file('D:/project/artifacts/ignored.md')]);
  assert.equal((await first).length, 1);
});
await test('终态释放后显式刷新再次读取', async () => {
  listing = async () => [];
  const before = calls.length; assert.deepEqual(await readDesignModels('D:/project'), []); assert.equal(calls.length, before + 1);
});
await test('不同项目并发结果隔离', async () => {
  const releases = new Map(); listing = root => new Promise(resolve => releases.set(root, resolve));
  const a = readDesignModels('D:/a'), b = readDesignModels('D:/b');
  releases.get('D:/b')([file('D:/b/docs/DB/B.md')]); releases.get('D:/a')([file('D:/a/docs/DB/A.md')]);
  assert.equal((await a)[0].relPath, 'docs/DB/A.md'); assert.equal((await b)[0].relPath, 'docs/DB/B.md');
});
await test('目录失败可见且可重试', async () => {
  listing = async () => { throw Error('DIRECTORY_UNREADABLE'); };
  await assert.rejects(readDesignModels('D:/failed'), /DIRECTORY_UNREADABLE/);
  listing = async () => []; assert.deepEqual(await readDesignModels('D:/failed'), []);
});
await test('文件失败不会返回伪空或虚构标题', async () => {
  listing = async () => [file('D:/project/docs/DB/unreadable.md')];
  await assert.rejects(readDesignModels('D:/project'), /FILE_BUSY/);
});
await test('扩展Windows路径仍正确识别资料域', async () => {
  assert.equal(projectRelativePath('D:/project', '\\\\?\\D:\\project\\docs\\DB\\A.md'), 'docs/DB/A.md');
  assert.equal(projectRelativePath('\\\\server\\share', '\\\\?\\UNC\\server\\share\\docs\\DB\\A.md'), 'docs/DB/A.md');
});
const report = { suite: 'BUG023-F3-models', executedAt: new Date().toISOString(), results };
writeFileSync('docs/Test/bug023-f3-models.json', JSON.stringify(report, null, 2) + '\n');
console.log(JSON.stringify(report, null, 2));
delete globalThis.__bug023ModelApi;
