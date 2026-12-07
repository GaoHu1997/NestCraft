// FEAT-030. Start a disposable desktop executable with only synthetic page/model input.
import { spawn } from 'node:child_process';
import { createServer } from 'node:http';
import { copyFile, mkdtemp, mkdir, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import assert from 'node:assert/strict';

const root = await mkdtemp(join(tmpdir(), 'nestcraft-sidebar-fixture-'));
const exe = join(root, 'agent-workbench.exe');
await copyFile(resolve(process.argv[2]), exe);
for (const dir of ['data/semantic-model', 'local', 'roaming', 'temp']) {
  await mkdir(join(root, dir), { recursive: true });
}
await writeFile(join(root, 'data/semantic-model/.disabled'), 'fixture');
const listen = (server) => new Promise((ok, fail) => {
  server.once('error', fail);
  server.listen(0, '127.0.0.1', () => ok(server.address().port));
});
const scenario = process.argv[3] ?? 'normal';
assert.ok(['normal', 'sensitive', 'takeover', 'cross-session', 'focus-changed', 'cancel', 'wait-timeout', 'readonly', 'deny', 'nested-button', 'revoke-tool', 'revoke-master'].includes(scenario));
const interruptedWait = ['cancel', 'wait-timeout', 'revoke-tool', 'revoke-master'].includes(scenario);
let clickCount = 0;
const pageServer = createServer((req, res) => {
  if (req.url === '/applied') {
    clickCount++;
    res.writeHead(204).end();
    return;
  }
  res.writeHead(200, { 'content-type': 'text/html; charset=utf-8' });
  res.end(`<!doctype html><title>Sidebar fixture</title>
  <label>First <input aria-label="First"></label><br>
  <label>Second <input aria-label="Second"></label><br>
  <label>Secret <input type="password" aria-label="Secret"></label><br>
  <button>${scenario === 'nested-button' ? '<span style="display:block;padding:20px">Apply sample</span>' : 'Apply sample'}</button><p id="result"></p>
  <script>
  ${scenario === 'focus-changed' ? "document.querySelectorAll('input')[0].onfocus = () => document.querySelectorAll('input')[2].focus();" : ''}
  document.querySelector('button').onclick = () => {
    void fetch('/applied', { method: 'POST' });
    if (${interruptedWait}) return;
    setTimeout(() => {
      const values = Array.from(document.querySelectorAll('input')).slice(0,2).map(input => input.value);
      document.querySelector('#result').textContent = 'Saved ' + values.join(' ');
    },120);
  };</script>`);
});
const pageUrl = `http://127.0.0.1:${await listen(pageServer)}/fixture`;
const cases = new Map();
const lastToolResult = (body) => JSON.parse(body.messages.filter((m) => m.role === 'tool').at(-1).content);
const modelServer = createServer(async (req, res) => {
  try {
    let raw = '';
    for await (const chunk of req) raw += chunk;
    const body = JSON.parse(raw);
    const spec = cases.get(body.model);
    if (!spec) throw Error(`unknown fixture model ${body.model}`);
    const step = spec.calls++;
    const delta = {};
    let reason = 'stop';
    const tools = body.tools ?? [];
    const masterRevoked = scenario === 'revoke-master' && step >= 2;
    assert.equal(tools.some(def => def.function?.name === 'browser_batch'), scenario !== 'readonly' && !masterRevoked);
    assert.equal(tools.some(def => def.function?.name === 'browser_snapshot'), !masterRevoked);
    if (scenario === 'readonly') {
      for (const name of ['browser_act', 'browser_navigate', 'browser_tabs', 'browser_screenshot']) {
        assert.equal(body.tools.some(def => def.function?.name === name), false, name);
      }
    }
    if (step === 0 || (step === 1 && scenario !== 'readonly')) {
      let name = 'browser_snapshot';
      let args = { tabId: spec.tabId };
      if (step === 1) {
        const snapshot = lastToolResult(body);
        spec.snapshotBytes = Buffer.byteLength(JSON.stringify(snapshot));
        const ref = name => snapshot.nodes.find(node => node.name === name && node.ref).ref;
        name = 'browser_batch';
        if (spec.foreignTab) args.tabId = spec.foreignTab;
        args = { ...args, snapshotId: snapshot.snapshotId, steps: spec.reject
          ? [{ action: 'fill', node: ref('Secret'), text: 'test-value' }, { action: 'snapshot' }]
          : [{ action: 'fill', node: ref('First'), text: 'Alpha' },
             { action: 'fill', node: ref('Second'), text: 'Beta' },
             { action: 'click', node: ref('Apply sample') },
             { action: 'wait', text: 'Saved Alpha Beta' }, { action: 'snapshot' }] };
      }
      delta.tool_calls = [{ index: 0, id: `${body.model}-${step}`, type: 'function', function: { name, arguments: JSON.stringify(args) } }];
      reason = 'tool_calls';
    } else {
      spec.upstreamReceipt = body.messages.filter(m => m.role === 'tool').at(-1)?.content;
      delta.content = 'Fixture finished';
    }
    res.writeHead(200, { 'content-type': 'text/event-stream' });
    res.end(`data: ${JSON.stringify({ choices: [{ delta, finish_reason: reason }] })}\n\ndata: [DONE]\n\n`);
  } catch (error) {
    res.writeHead(500);
    res.end(String(error));
  }
});
const modelUrl = `http://127.0.0.1:${await listen(modelServer)}`;
const pickPort = createServer();
const debugPort = await listen(pickPort);
await new Promise(ok => pickPort.close(ok));
const env = { ...process.env, APPDATA: join(root, 'roaming'), LOCALAPPDATA: join(root, 'local'), TEMP: join(root, 'temp'), TMP: join(root, 'temp'),
  TAURI_SMOKE: '1', WEBVIEW2_USER_DATA_FOLDER: join(root, 'host-profile'),
  WEBVIEW2_ADDITIONAL_BROWSER_ARGUMENTS: `--remote-debugging-port=${debugPort}` };
delete env.SMOKE_AUTORUN;
const child = spawn(exe, [], { cwd: root, env, stdio: ['ignore', 'ignore', 'inherit'], windowsHide: true });
const pause = ms => new Promise(ok => setTimeout(ok, ms));
async function until(probe, label) {
  for (let retry = 0; retry < 140; retry++) {
    const value = await probe();
    if (value) return value;
    if (child.exitCode !== null) throw Error(`desktop exited ${child.exitCode}`);
    await pause(150);
  }
  throw Error(`timeout: ${label}`);
}
let ws;
try {
  const socketUrl = await until(async () => {
    try {
      const targets = await (await fetch(`http://127.0.0.1:${debugPort}/json/list`)).json();
      return targets.find(target => target.type === 'page' && /tauri\.localhost/.test(target.url))?.webSocketDebuggerUrl;
    } catch { return false; }
  }, 'desktop sidebar host');
  ws = new WebSocket(socketUrl);
  await new Promise((ok, fail) => { ws.onopen = ok; ws.onerror = fail; });
  let id = 0;
  const pending = new Map();
  ws.onmessage = ({ data }) => {
    const response = JSON.parse(data);
    if (!pending.has(response.id)) return;
    pending.get(response.id)(response);
    pending.delete(response.id);
  };
  const js = (expression) => new Promise((ok, fail) => {
    const query = ++id;
    const timeout = setTimeout(() => { pending.delete(query); fail(Error('desktop IPC timeout')); }, 13000);
    pending.set(query, response => {
      clearTimeout(timeout);
      if (response.error || response.result.exceptionDetails) {
        fail(Error(JSON.stringify(response.error ?? response.result.exceptionDetails)));
      } else { ok(response.result.result.value); }
    });
    ws.send(JSON.stringify({ id: query, method: 'Runtime.evaluate', params: { expression, awaitPromise: true, returnByValue: true } }));
  });
  const invoke = (cmd, args = {}) => js(`window.__TAURI_INTERNALS__.invoke(${JSON.stringify(cmd)}, ${JSON.stringify(args)})`);
  await until(async () => {
    try { return typeof await invoke('chat_status', { id: 'sidebar-fixture-ready' }) === 'boolean'; }
    catch { return false; }
  }, 'workbench IPC ready');
  console.log(JSON.stringify({ scenario, root, phase: 'host-ready' }));
  await invoke('set_setting', { key: 'memory.extract.enabled', value: '0' });
  {
    const model = 'sidebar-fixture';
    const reject = scenario === 'sensitive';
    const providerId = await invoke('provider_save', { draft: { name: model, protocol: 'openai', apiMode: 'Chat', disabled: false,
      keys: [{ alias: 'fixture', secret: 'not-real', enabled: true, protocol: '', models: [] }],
      endpoints: [{ protocol: 'openai', baseUrl: modelUrl, enabled: true }],
      models: [{ modelId: model, displayName: model, text: true, vision: false, imageGen: false, efforts: {}, contextWindow: 1000000, maxTokens: 4096 }] } });
    const session = await invoke('chat_session_create', { runner: 'platform', providerId, modelId: model });
    const permissionId = scenario === 'readonly' ? 'readonly' : 'limited';
    await invoke('chat_session_set_permission', { id: session.id, permissionId });
    const browser = (command) => invoke('browser_command', { sessionId: session.id, command });
    const { tabId } = await browser({ action: 'new', url: pageUrl });
    await browser({ action: 'layout', tabId, visible: true, bounds: { x: 680, y: 100, width: 640, height: 500 } });
    await until(async () => (await browser({ action: 'snapshot', tabId })).nodes.some(n => n.name === 'First'), 'fixture AX controls');
    const spec = { tabId, reject, calls: 0 };
    if (scenario === 'cross-session') {
      const other = await invoke('chat_session_fork', { id: session.id });
      assert.notEqual(other.id, session.id);
      const foreign = await invoke('browser_command', { sessionId: other.id, command: { action: 'new', url: pageUrl } });
      spec.foreignTab = foreign.tabId;
    }
    cases.set(model, spec);
    await js(`(() => {
      window.fixtureEvents = [];
      window.fixtureError = null;
      const desktop = window.__TAURI_INTERNALS__;
      const id = desktop.transformCallback(raw => { if (raw.message) window.fixtureEvents.push(raw.message); });
      desktop.invoke('chat_send', {payload:${JSON.stringify({sessionId: session.id, content: 'Run the synthetic form', permissionId, refs: [], attachments: []})}, channel:'__CHANNEL__:'+id})
        .catch(error => { window.fixtureError = String(error); });
    })()`);
    if (scenario === 'readonly') {
      await until(async () => {
        const state = await js('({ events: window.fixtureEvents, error: window.fixtureError })');
        if (state.error || state.events.some(event => event.type === 'error')) {
          throw Error(JSON.stringify({ error: state.error, events: state.events.slice(-8) }));
        }
        return spec.upstreamReceipt;
      }, 'readonly snapshot received');
      assert.ok(JSON.parse(spec.upstreamReceipt).nodes.some(node => node.name === 'First'));
      assert.equal((await js('window.fixtureEvents')).filter(event => event.type === 'approvalRequest').length, 0);
      assert.equal(clickCount, 0);
      await browser({ action: 'close', tabId });
      console.log(JSON.stringify({ scenario, result: 'snapshot_without_approval', modelRequests: spec.calls }));
    } else {
    const approval = await until(async () => {
      const state = await js('({ events: window.fixtureEvents, error: window.fixtureError })');
      if (state.error) throw Error(state.error);
      return state.events.find(event => event.type === 'approvalRequest');
    }, 'one batch approval');
    assert.equal(approval.toolName, 'browser_batch');
    assert.equal(approval.sessionId, session.id);
    if (scenario === 'takeover') await browser({ action: 'takeover', tabId, visible: true });
    await invoke('chat_approve_tool', { sessionId: session.id, requestId: approval.requestId, decision: scenario === 'deny' ? 'reject' : 'approve' });
    if (interruptedWait) {
      await until(() => clickCount === 1, 'page confirms click dispatch');
      if (scenario === 'cancel') await invoke('chat_abort', { sessionId: session.id });
      if (scenario === 'revoke-tool') await invoke('tool_set_enabled', { name: 'browser.act', enabled: false });
      if (scenario === 'revoke-master') await invoke('set_setting', { key: 'aiTools.enabled', value: '0' });
    }
    const terminal = await until(async () => {
      const state = await js('({ events: window.fixtureEvents, error: window.fixtureError })');
      const receipt = state.events.find(event => event.type === 'toolResult' && event.toolId === `${model}-1`);
      if (receipt) return receipt;
      if (state.error || state.events.some(event => event.type === 'error')) {
        throw Error(JSON.stringify({ error: state.error, events: state.events.slice(-8) }));
      }
    }, 'batch tool result');
    if (scenario === 'deny') {
      assert.match(terminal.content, /拒绝/);
      assert.equal(clickCount, 0);
      console.log(JSON.stringify({ scenario, result: 'blocked_by_user' }));
    } else if (scenario === 'takeover' || scenario === 'cross-session') {
      assert.match(terminal.content, /stale_snapshot|scope_denied/);
      if (scenario === 'takeover') await browser({ action: 'takeover', tabId, visible: false });
      const current = await browser({ action: 'snapshot', tabId });
      assert.ok(!current.nodes.some(node => node.name === 'Saved Alpha Beta'));
      console.log(JSON.stringify({ scenario, result: 'blocked_before_input' }));
    } else {
      const result = JSON.parse(terminal.content);
      const expected = interruptedWait ? 'partial' : scenario === 'focus-changed' ? 'unknown' : reject ? 'failed' : 'completed';
      assert.equal(result.status, expected);
      if (interruptedWait) {
        assert.deepEqual(result.receipts.map(item => item.status), ['dispatched', 'dispatched', 'dispatched', 'failed']);
        assert.equal(result.receipts[3].code, scenario === 'cancel' ? 'cancelled' : scenario.startsWith('revoke-') ? 'tool_revoked' : 'timeout');
        assert.equal(result.skipped, 1);
        assert.equal(result.observation, null);
        await until(async () => !await invoke('chat_status', { id: session.id }), 'original turn settled');
        const rows = await invoke('chat_platform_operations', { sessionId: session.id });
        assert.ok(rows.some(row => row.tool === 'browser_batch' && row.state === 'unknown' && row.confirmedAt === null));
        assert.equal(clickCount, 1);
      } else if (scenario === 'focus-changed') {
        assert.equal(result.receipts[0].code, 'target_changed');
        assert.equal(result.skipped, 4);
      } else if (reject) {
        assert.equal(result.receipts[0].code, 'manual_required');
        assert.equal(result.skipped, 1);
      } else {
        assert.deepEqual(result.receipts.map(item => item.status), ['dispatched', 'dispatched', 'dispatched', 'condition_met', 'observed']);
        assert.ok(result.observation.nodes.some(node => node.name === 'Saved Alpha Beta'));
      }
      if (scenario !== 'cancel') await until(() => spec.upstreamReceipt, 'upstream receipt');
      assert.equal((await js('window.fixtureEvents')).filter(event => event.type === 'approvalRequest').length, 1);
      console.log(JSON.stringify({ scenario, result: result.status, snapshotBytes: spec.snapshotBytes,
        steps: result.receipts.length, batchMs: result.elapsedMs, approvals: 1, modelRequests: spec.calls, clickCount }));
    }
    await browser({ action: 'close', tabId });
    }
  }
} finally {
  ws?.close();
  if (child.exitCode === null) child.kill();
  pageServer.closeAllConnections();
  modelServer.closeAllConnections();
  pageServer.close();
  modelServer.close();
}
