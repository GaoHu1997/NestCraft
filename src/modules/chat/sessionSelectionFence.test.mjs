import test from 'node:test';
import assert from 'node:assert/strict';
import { createRequire } from 'node:module';
import { runInNewContext } from 'node:vm';

const require = createRequire(import.meta.url);
const { buildSync } = require('esbuild');
const source = buildSync({ entryPoints: [new URL('./sessionSelectionFence.ts', import.meta.url).pathname.replace(/^\/(\w:)/, '$1')], bundle: true, platform: 'node', format: 'cjs', write: false });
const context = { module: { exports: {} } };
runInNewContext(source.outputFiles[0].text, context);
const { SessionSelectionFence } = context.module.exports;
const deferred = () => {
  let resolve;
  const promise = new Promise(done => { resolve = done; });
  return { promise, resolve };
};
const row = overrides => ({ id: 'draft-B', runner: 'platform', cliId: null, providerId: 'provider', modelId: 'model', effort: 'medium', permissionMode: null, draft: 'keep this draft', unread: null, title: 'new', ...overrides });

test('user create invalidates an auto-open already waiting for draft persistence', async () => {
  const fence = new SessionSelectionFence();
  const initialIntent = fence.begin();
  const persistDraft = deferred();
  let selected = null;
  assert.equal(fence.autoSelects(initialIntent, selected, false), true);
  const oldAutoOpen = persistDraft.promise.then(() => {
    if (fence.autoSelects(initialIntent, selected, false)) selected = 'stale-initial-row';
  });
  const creatingIntent = fence.begin();
  selected = 'created-draft';
  persistDraft.resolve();
  await oldAutoOpen;
  assert.equal(fence.accepts(creatingIntent), true);
  assert.equal(selected, 'created-draft');
});

test('initial response after a create intent cannot select its first row', async () => {
  const fence = new SessionSelectionFence();
  const intent = fence.begin();
  const initialRead = deferred();
  const autoOpen = initialRead.promise.then(() => fence.autoSelects(intent, null, false));
  fence.begin();
  initialRead.resolve();
  assert.equal(await autoOpen, false);
});

test('a later explicit history choice wins over an in-flight create', async () => {
  const fence = new SessionSelectionFence();
  const creation = fence.begin();
  const reply = deferred();
  const canPublish = reply.promise.then(() => fence.accepts(creation));
  const picked = fence.begin();
  reply.resolve();
  assert.equal(await canPublish, false);
  assert.equal(fence.accepts(picked), true);
});

test('stale page keeps list metadata but cannot roll back confirmed permissions or models', async () => {
  const fence = new SessionSelectionFence();
  const revision = fence.readRevision();
  const pageReply = deferred();
  const pendingPage = pageReply.promise.then(items => items.map(meta => fence.fromRead(meta, revision)));
  const saved = row({ permissionMode: 'platform:readonly', modelId: 'new-model' });
  fence.confirm(saved);
  pageReply.resolve([row({ title: 'new list title', unread: 'success' }), row({ id: 'other' })]);
  const items = await pendingPage;
  assert.equal(items.length, 2);
  assert.equal(items[0].permissionMode, 'platform:readonly');
  assert.equal(items[0].modelId, 'new-model');
  assert.equal(items[0].title, 'new list title');
  assert.equal(items[0].unread, 'success');
  assert.equal(items[1].id, 'other');
});

test('read begun after acknowledgement can refresh a changed external snapshot', () => {
  const fence = new SessionSelectionFence();
  fence.confirm(row({ permissionMode: 'platform:readonly' }));
  const revision = fence.readRevision();
  const latest = row({ permissionMode: 'platform:limited' });
  assert.equal(fence.fromRead(latest, revision), latest);
});

test('a confirmed title survives an older read without keeping old list data', async () => {
  const fence = new SessionSelectionFence();
  const read = fence.readRevision();
  const page = deferred();
  const pending = page.promise.then(items => items.map(meta => fence.fromRead(meta, read)));
  fence.confirmTitle('draft-B', '人工名称');
  page.resolve([row({ title: '旧标题', unread: 'success' }), row({ id: 'other', title: '其他会话' })]);
  const [selected, other] = await pending;
  assert.equal(selected.title, '人工名称');
  assert.equal(selected.unread, 'success');
  assert.equal(other.title, '其他会话');
  const fresh = row({ title: '宿主更新的名称' });
  assert.equal(fence.fromRead(fresh, fence.readRevision()), fresh);
});

test('title confirmations and configuration confirmations protect their own fields', () => {
  const fence = new SessionSelectionFence();
  const read = fence.readRevision();
  fence.confirmTitle('draft-B', '同名人工确认');
  fence.confirm(row({ title: '旧配置回执标题', modelId: 'new-model' }));
  const old = row({ title: '旧列表标题', modelId: 'old-model' });
  assert.equal(fence.fromRead(old, read).title, '同名人工确认');
  assert.equal(fence.fromRead(old, read).modelId, 'new-model');
  const titleOnly = fence.fromTitleRead(old, read);
  assert.equal(titleOnly.title, '同名人工确认');
  assert.equal(titleOnly.modelId, 'old-model');
});

test('same-id draft reuse can confirm metadata without changing selection or composer data', () => {
  const fence = new SessionSelectionFence();
  const intent = fence.begin();
  const read = fence.readRevision();
  const draftNode = { value: 'unsaved draft', selectionStart: 3, references: ['local-ref'] };
  const reference = draftNode.references;
  fence.confirm(row({ permissionMode: 'platform:readonly' }));
  assert.equal(fence.accepts(intent), true);
  assert.equal(fence.fromRead(row({}), read).permissionMode, 'platform:readonly');
  assert.equal(draftNode.value, 'unsaved draft');
  assert.equal(draftNode.selectionStart, 3);
  assert.equal(draftNode.references, reference);
});
