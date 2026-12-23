import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import vm from 'node:vm';
import ts from 'typescript';

const source = fs.readFileSync(new URL('./index.ts', import.meta.url), 'utf8');
const compiled = ts.transpileModule(source, {
  compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022 },
}).outputText;

async function invokeWith(command, { reject = false } = {}) {
  const events = [];
  const window = {
    __TAURI_INTERNALS__: {},
    dispatchEvent: event => events.push(event),
  };
  class CustomEvent {
    constructor(type, init) { this.type = type; this.detail = init?.detail; }
  }
  const module = { exports: {} };
  const context = {
    window,
    CustomEvent,
    module,
    exports: module.exports,
    require: name => {
      assert.equal(name, '@tauri-apps/api/core');
      return { invoke: async () => {
        if (reject) throw new Error('synthetic invoke failure');
        return null;
      } };
    },
    setTimeout,
    Promise,
  };
  vm.runInNewContext(compiled, context, { filename: 'src/api/index.ts' });
  await module.exports.invoke(command);
  return events;
}

test('成功的 sdk_detect_one 通知已挂载设置消费者', async () => {
  const events = await invokeWith('sdk_detect_one');
  assert.deepEqual(events.map(event => event.type), ['app:settings-changed']);
  assert.equal(events[0].detail.command, 'sdk_detect_one');
});

test('失败的 sdk_detect_one 不广播设置变更', async () => {
  await assert.rejects(invokeWith('sdk_detect_one', { reject: true }), /synthetic invoke failure/);
});

test('只读 SDK 查询不广播设置变更', async () => {
  const events = await invokeWith('sdk_versions');
  assert.deepEqual(events, []);
});
