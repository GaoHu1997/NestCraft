import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { createRequire } from 'node:module';
import { runInNewContext } from 'node:vm';

const require = createRequire(import.meta.url);
const { buildSync, transformSync } = require('esbuild');
const ts = require('typescript');
const source = buildSync({ entryPoints: [fileURLToPath(new URL('./sendDraftState.ts', import.meta.url))], bundle: true, platform: 'node', format: 'cjs', write: false });
const helperContext = { module: { exports: {} } };
runInNewContext(source.outputFiles[0].text, helperContext);
const state = helperContext.module.exports;
const panel = readFileSync(new URL('./ChatPanel.tsx', import.meta.url), 'utf8');
const panelAst = ts.createSourceFile('ChatPanel.tsx', panel, ts.ScriptTarget.Latest, true, ts.ScriptKind.TSX);
function panelFunction(name, globals) {
  let initializer;
  function visit(node) {
    if (ts.isVariableDeclaration(node) && node.name.getText(panelAst) === name) initializer = node.initializer.getText(panelAst);
    ts.forEachChild(node, visit);
  }
  visit(panelAst);
  assert.ok(initializer, name);
  const code = transformSync('module.exports = ' + initializer, { loader: 'tsx', format: 'cjs', target: 'es2022' }).code;
  const context = { ...state, ...globals, module: { exports: {} } };
  runInNewContext(code, context);
  return context.module.exports;
}
function deferred() {
  let resolve;
  const promise = new Promise(done => { resolve = done; });
  return { promise, resolve };
}
let serial = 0;
function harness({ sid = 'session-A', original = '  原始草稿\n' } = {}) {
  const scope = 'chat:cr148-' + ++serial;
  const key = scope + ':' + (sid ?? 'new');
  const refs = [{ kind: 'file', objectId: 'src/example.ts', display: 'example.ts' }];
  const atts = [{ name: 'image.png', mimeType: 'image/png', imageBase64: 'synthetic' }];
  state.setComposerDraft(key, { refs, atts });
  const drafts = new Map([[key, original]]);
  const draftVersions = new Map([[key, 1]]);
  const scopeRef = { current: scope };
  const currentIdRef = { current: sid };
  const draftRef = { current: original };
  const sendLock = { current: false }, cfgLock = { current: false }, mounted = { current: true };
  const gate = deferred(), calls = [], changed = [], persisted = [], frames = [];
  const input = { selectionStart: 2, selectionEnd: 5, selectionDirection: 'backward', scrollTop: 17, isConnected: true,
    setSelectionRange(start, end, direction) { this.selectionStart = start; this.selectionEnd = end; this.selectionDirection = direction; },
    focus() {} };
  const document = { activeElement: input, body: {} };
  const onDraftChange = value => {
    const currentKey = scopeRef.current + ':' + (currentIdRef.current ?? 'new');
    draftRef.current = value;
    drafts.set(currentKey, value);
    draftVersions.set(currentKey, (draftVersions.get(currentKey) ?? 0) + 1);
    changed.push(value);
  };
  const globals = { scope, drafts, draftVersions, scopeRef, currentIdRef, draftRef, sendLock, cfgLock, mounted, document,
    overlay: { scopeRef: { current: { querySelector: () => input } } },
    onDraftChange,
    saveDraftNow: () => { persisted.push([currentIdRef.current, draftRef.current]); return Promise.resolve(); },
    persistDraft: (sessionId, value) => { persisted.push([sessionId, value]); return Promise.resolve(); },
    requestAnimationFrame: callback => { frames.push(callback); },
    performSend: (...args) => { calls.push(args); return gate.promise; } };
  const startSend = panelFunction('startSend', globals);
  return { ...globals, key, refs, atts, gate, calls, changed, persisted, input,
    send: () => startSend(original.trim(), refs, atts),
    flushFrames: () => frames.splice(0).forEach(callback => callback()),
    attempt: () => calls[0][4] };
}

test('actual startSend removes text, refs and attachments synchronously before slow preparation', async () => {
  const h = harness();
  const pending = h.send();
  assert.equal(h.draftRef.current, '');
  assert.equal(h.drafts.get(h.key), '');
  assert.equal(state.hasComposerDraftExtras(h.key), false);
  assert.equal(h.calls.length, 1);
  assert.equal(h.calls[0][0], '原始草稿');
  assert.equal(h.attempt().originalText, '  原始草稿\n');
  await Promise.resolve();
  assert.equal(h.draftRef.current, '');
  h.gate.resolve(true);
  assert.equal(await pending, true);
  assert.equal(h.draftRef.current, '');
});
test('pre-accept rejection restores exact text, refs, attachments and original selection', async () => {
  const h = harness();
  const pending = h.send();
  h.gate.resolve(false);
  assert.equal(await pending, false);
  h.flushFrames();
  assert.equal(h.draftRef.current, '  原始草稿\n');
  assert.equal(state.getComposerDraft(h.key).refs[0].objectId, h.refs[0].objectId);
  assert.equal(state.getComposerDraft(h.key).atts[0].imageBase64, 'synthetic');
  assert.equal(h.input.selectionStart, 2);
  assert.equal(h.input.selectionEnd, 5);
  assert.equal(h.input.selectionDirection, 'backward');
  assert.equal(h.persisted.at(-1)[1], '  原始草稿\n');
});
test('typing another draft during slow preparation survives both rejection and acceptance', async () => {
  for (const accepted of [false, true]) {
    const h = harness();
    const pending = h.send();
    h.onDraftChange('下一稿');
    h.gate.resolve(accepted);
    assert.equal(await pending, accepted);
    assert.equal(h.draftRef.current, '下一稿');
    assert.equal(state.hasComposerDraftExtras(h.key), false);
  }
});
test('a draft edited and deleted back to empty is still protected from late rejection', async () => {
  const h = harness();
  const pending = h.send();
  h.onDraftChange('后来编辑');
  h.onDraftChange('');
  h.gate.resolve(false);
  await pending;
  assert.equal(h.draftRef.current, '');
  assert.equal(state.hasComposerDraftExtras(h.key), false);
});
test('new attachment/reference without text blocks restoration instead of merging sent extras', async () => {
  const h = harness();
  const pending = h.send();
  state.setComposerDraft(h.key, { refs: [{ kind: 'file', objectId: 'next.md', display: 'next' }], atts: [{ name: 'new.png' }] });
  h.gate.resolve(false);
  await pending;
  assert.equal(h.draftRef.current, '');
  assert.equal(state.getComposerDraft(h.key).refs[0].objectId, 'next.md');
  assert.equal(state.getComposerDraft(h.key).atts.length, 1);
  assert.equal(state.getComposerDraft(h.key).atts[0].name, 'new.png');
});
test('adding then removing attachments is a newer draft even when extras become empty', async () => {
  const h = harness();
  const pending = h.send();
  state.setComposerDraft(h.key, { refs: [], atts: [{ name: 'new.png' }] });
  state.clearComposerDraft(h.key);
  h.gate.resolve(false);
  await pending;
  assert.equal(h.draftRef.current, '');
  assert.equal(state.hasComposerDraftExtras(h.key), false);
});
test('switching session restores only original session draft, leaving current session unchanged', async () => {
  const h = harness();
  const pending = h.send();
  h.currentIdRef.current = 'session-B';
  h.onDraftChange('B 的草稿');
  h.gate.resolve(false);
  await pending;
  assert.equal(h.draftRef.current, 'B 的草稿');
  assert.equal(h.drafts.get(h.key), '  原始草稿\n');
  assert.equal(h.drafts.get(h.scope + ':session-B'), 'B 的草稿');
  assert.equal(state.getComposerDraft(h.scope + ':session-B').atts.length, 0);
  assert.equal(h.persisted.at(-1)[0], 'session-A');
});
test('switching project scope cannot write original draft into another project', async () => {
  const h = harness();
  const pending = h.send();
  h.scopeRef.current = 'other-project';
  h.currentIdRef.current = 'session-B';
  h.onDraftChange('其他项目');
  h.gate.resolve(false);
  await pending;
  assert.equal(h.draftRef.current, '其他项目');
  assert.equal(h.drafts.get(h.key), '  原始草稿\n');
  assert.equal(h.drafts.get('other-project:session-B'), '其他项目');
});
test('real acceptance followed by model/transport rejection never restores sent draft', async () => {
  const h = harness();
  const pending = h.send();
  state.acceptSendDraftAttempt(h.attempt());
  h.gate.resolve(false);
  assert.equal(await pending, true);
  assert.equal(h.draftRef.current, '');
  assert.equal(state.hasComposerDraftExtras(h.key), false);
});
test('clear uses original-array identity and cannot clear newer composer extras', () => {
  const h = harness();
  state.setComposerDraft(h.key, { refs: [...h.refs], atts: h.atts });
  assert.equal(state.clearComposerDraft(h.key, { refs: h.refs, atts: h.atts }), false);
  assert.equal(state.hasComposerDraftExtras(h.key), true);
});
test('new-to-session migration deletes old extras and keeps recovery revision', () => {
  const h = harness({ sid: null });
  const version = state.composerDraftRevision(h.key);
  const target = h.scope + ':created';
  state.migrateComposerDraft(h.key, target);
  assert.equal(state.hasComposerDraftExtras(h.key), false);
  assert.equal(state.getComposerDraft(target).atts.length, 1);
  assert.equal(state.composerDraftRevision(target), version);
  state.clearComposerDraft(target);
  assert.equal(state.hasComposerDraftExtras(target), false);
  assert.equal(state.hasComposerDraftExtras(h.key), false);
});
test('first-send rejection after migration restores only the created session', async () => {
  const h = harness({ sid: null });
  const pending = h.send();
  const target = h.scope + ':created';
  state.migrateComposerDraft(h.key, target);
  h.drafts.set(target, h.drafts.get(h.key));
  h.drafts.delete(h.key);
  h.draftVersions.set(target, h.draftVersions.get(h.key));
  h.currentIdRef.current = 'created';
  state.bindSendDraftAttempt(h.attempt(), 'created', target);
  h.gate.resolve(false);
  await pending;
  assert.equal(h.draftRef.current, '  原始草稿\n');
  assert.equal(state.hasComposerDraftExtras(h.key), false);
  assert.equal(state.getComposerDraft(target).atts.length, 1);
});
test('successful queued submission keeps recovery pending without clearing later input', async () => {
  const h = harness();
  const pending = h.send();
  // performSend queue path receives the existing empty accept callback.
  h.calls[0][3]({ id: 'session-A' });
  h.gate.resolve(true);
  assert.equal(await pending, true);
  assert.equal(h.attempt().accepted, false);
  h.onDraftChange('排队后的新稿');
  const canRestore = state.shouldRestoreSendDraft(h.attempt(), { scope: h.scope, sessionId: 'session-A', draftKey: h.key,
    text: h.draftRef.current, textRevision: h.draftVersions.get(h.key), composerRevision: state.composerDraftRevision(h.key), hasExtras: false });
  assert.equal(canRestore, false);
  assert.equal(h.draftRef.current, '排队后的新稿');
});
test('queue cancellation with a new draft retains original in paused queue without modifying composer', () => {
  const h = harness();
  const request = { sid: 'session-A', scope: h.scope, text: '排队原文', draftAttempt: { accepted: false } };
  const queues = { current: new Map() }, queuePausedRef = { current: false };
  const restoreQueued = panelFunction('restoreQueued', { queues, queuePausedRef, setQueuePaused() {}, syncQueue() {},
    restoreRejectedDraft: () => false, viewing: () => true, toast() {} });
  restoreQueued(request, '失败');
  restoreQueued(request, '重复失败');
  assert.equal(queues.current.get('session-A').length, 1);
  assert.equal(queues.current.get('session-A')[0], request);
  assert.equal(queuePausedRef.current, true);
  assert.equal(h.draftRef.current, '  原始草稿\n');
});
test('actual retry passes empty cleanup callback and leaves current draft unchanged', async () => {
  const h = harness();
  const sent = [];
  const retry = panelFunction('retryTurn', { msgs: [{ id: 'u', role: 'user', content: '旧轮文本', refs: h.refs, attachments: h.atts }, { id: 'error', role: 'error' }],
    performSend: async (...args) => { sent.push(args); args[3]({ id: 'session-A' }); return true; }, toast() {} });
  await retry('error');
  assert.equal(sent[0][0], '旧轮文本');
  assert.equal(sent[0].length, 4);
  assert.equal(h.draftRef.current, '  原始草稿\n');
  assert.equal(state.hasComposerDraftExtras(h.key), true);
});
test('edit-resend uses same send transaction and does not clear next draft on late success', async () => {
  const h = harness({ original: '编辑后的重发文本' });
  const pending = h.send();
  h.onDraftChange('重发后下一稿');
  h.gate.resolve(true);
  assert.equal(await pending, true);
  assert.equal(h.calls[0][0], '编辑后的重发文本');
  assert.equal(h.draftRef.current, '重发后下一稿');
});
test('a stale text snapshot and a locked send cannot clear current draft', async () => {
  const h = harness();
  h.sendLock.current = true;
  assert.equal(await h.send(), false);
  assert.equal(h.draftRef.current, '  原始草稿\n');
  h.sendLock.current = false;
  h.draftRef.current = '刚刚改过';
  assert.equal(await h.send(), false);
  assert.equal(h.draftRef.current, '刚刚改过');
  assert.equal(h.calls.length, 0);
});
test('async create rejection with a new draft retains the original in a paused pending queue', () => {
  const h = harness({ sid: null });
  const attempt = h.attempt;
  const sendAttempt = state.createSendDraftAttempt({ scope: h.scope, sessionId: null, draftKey: h.key,
    originalText: '  原始草稿\n', refs: h.refs, atts: h.atts, textRevision: 2, composerRevision: state.composerDraftRevision(h.key) });
  state.clearComposerDraft(h.key, { refs: h.refs, atts: h.atts });
  h.draftRef.current = '';
  h.drafts.set(h.key, '新稿');
  h.draftRef.current = '新稿';
  h.draftVersions.set(h.key, 3);
  const queues = { current: new Map() };
  const queuePausedRef = { current: false };
  const retained = panelFunction('retainRejectedAttempt', {
    scope: h.scope, currentRunner: 'platform', currentPermission: 'default', currentCliId: null, platformSessionPermission: value => value ?? 'default',
    scopeRef: h.scopeRef, currentIdRef: h.currentIdRef, drafts: h.drafts, draftVersions: h.draftVersions,
    pendingQueueKey: scope => `${scope}:pending`, queues, queuePausedRef, setQueuePaused: value => { queuePausedRef.current = value; }, syncQueue() {},
  });
  assert.equal(retained(sendAttempt), true);
  assert.equal(sendAttempt.retained, true);
  assert.equal(queuePausedRef.current, true);
  assert.equal(queues.current.get(h.scope + ':pending').length, 1);
  assert.equal(queues.current.get(h.scope + ':pending')[0].sid, '');
  assert.equal(h.draftRef.current, '新稿');
  assert.equal(h.drafts.get(h.key), '新稿');
  assert.equal(state.getComposerDraft(h.key).refs.length, 0);
});
test('async create rejection with no new draft takes the existing CAS restore path', () => {
  const h = harness({ sid: null });
  const sendAttempt = state.createSendDraftAttempt({ scope: h.scope, sessionId: null, draftKey: h.key,
    originalText: '  原始草稿\n', refs: h.refs, atts: h.atts, textRevision: 2, composerRevision: state.composerDraftRevision(h.key) });
  state.clearComposerDraft(h.key, { refs: h.refs, atts: h.atts });
  h.drafts.set(h.key, '');
  h.draftRef.current = '';
  h.draftVersions.set(h.key, 2);
  sendAttempt.composerRevision = state.composerDraftRevision(h.key);
  const queues = { current: new Map() };
  const queuePausedRef = { current: false };
  const retained = panelFunction('retainRejectedAttempt', {
    scope: h.scope, currentRunner: 'platform', currentPermission: 'default', currentCliId: null, platformSessionPermission: value => value ?? 'default',
    scopeRef: h.scopeRef, currentIdRef: h.currentIdRef, drafts: h.drafts, draftVersions: h.draftVersions,
    pendingQueueKey: scope => `${scope}:pending`, queues, queuePausedRef, setQueuePaused() {}, syncQueue() {},
  });
  assert.equal(retained(sendAttempt), false);
  assert.notEqual(sendAttempt.retained, true);
  assert.equal(state.shouldRestoreSendDraft(sendAttempt, { scope: h.scope, sessionId: null, draftKey: h.key,
    text: '', textRevision: h.draftVersions.get(h.key), composerRevision: state.composerDraftRevision(h.key), hasExtras: false }), true);
});
