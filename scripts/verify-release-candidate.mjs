// Release integration smoke: an explicit local candidate, fresh data/home, no GUI or model requests.
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { createHash } from 'node:crypto';
import { existsSync } from 'node:fs';
import { copyFile, mkdir, mkdtemp, readFile, rm, stat, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { basename, join, resolve } from 'node:path';

const executable = resolve(process.argv[2] || 'src-tauri/target/x86_64-pc-windows-msvc/release/agent-workbench.exe');
const reportPath = resolve(process.argv[3] || 'docs/Test/acceptance-20261219/final-mcp.json');
assert.ok(!existsSync(reportPath), 'Preserve prior acceptance evidence; select a new report path');
const isolated = await mkdtemp(join(tmpdir(), 'nestcraft-release-accept-'));
const candidate = join(isolated, 'NestCraft.exe');
const data = join(isolated, 'data');
await mkdir(join(data, 'db'), { recursive: true });
await copyFile(executable, candidate);
const checks = [];
let child;
let failure;
let stderrBytes = 0;
let exitStatus;
let forcedCleanup = false;
const pending = new Map();
const rejectPending = error => {
  for (const entry of pending.values()) { clearTimeout(entry.timer); entry.reject(error); }
  pending.clear();
};
const waitForExit = (exit, milliseconds) => new Promise(resolveExit => {
  const timer = setTimeout(() => resolveExit(null), milliseconds);
  exit.then(value => { clearTimeout(timer); resolveExit(value); });
});
try {
  child = spawn(candidate, ['--app-mcp-stdio', '--app-data-dir', data], {
    windowsHide: true,
    cwd: isolated,
    env: {
      PATH: process.env.PATH || '',
      SystemRoot: process.env.SystemRoot || 'C:\\Windows',
      WINDIR: process.env.WINDIR || 'C:\\Windows',
      TEMP: isolated, TMP: isolated, USERPROFILE: isolated,
      APPDATA: join(isolated, 'roaming'), LOCALAPPDATA: join(isolated, 'local'),
    },
    stdio: ['pipe', 'pipe', 'pipe'],
  });
  let buffer = '';
  child.stdout.setEncoding('utf8');
  child.stdout.on('data', text => {
    buffer += text;
    if (Buffer.byteLength(buffer, 'utf8') > 1024 * 1024) {
      rejectPending(new Error('Candidate returned an over-budget stdout frame'));
      return;
    }
    const lines = buffer.split('\n');
    buffer = lines.pop();
    for (const line of lines) {
      if (!line.trim()) continue;
      try {
        const message = JSON.parse(line);
        const entry = pending.get(message.id);
        if (entry) { pending.delete(message.id); clearTimeout(entry.timer); entry.resolve(message); }
      } catch { rejectPending(new Error('Candidate returned a non-JSON stdout frame')); }
    }
  });
  child.stderr.on('data', bytes => { stderrBytes += bytes.length; });
  const exit = new Promise(resolveExit => {
    child.once('error', error => { rejectPending(error); resolveExit({ code: null, signal: 'spawn-error' }); });
    child.once('close', (code, signal) => {
      exitStatus = { code, signal };
      rejectPending(new Error('Candidate exited before an outstanding RPC completed'));
      resolveExit(exitStatus);
    });
  });
  let nextId = 0;
  const request = (method, params = {}) => new Promise((resolveRpc, reject) => {
    const id = ++nextId;
    const timer = setTimeout(() => { pending.delete(id); reject(new Error(`${method} exceeded 20 seconds`)); }, 20_000);
    pending.set(id, { resolve: resolveRpc, reject, timer });
    child.stdin.write(JSON.stringify({ jsonrpc: '2.0', id, method, params }) + '\n', error => {
      if (error) { pending.delete(id); clearTimeout(timer); reject(error); }
    });
  });
  const initialized = await request('initialize', {
    protocolVersion: '2025-06-18', capabilities: {},
    clientInfo: { name: 'isolated-local-release-acceptance', version: '1' },
  });
  assert.ok(!initialized.error && initialized.result?.serverInfo?.version === '0.0.14');
  checks.push('initialize reports candidate version 0.0.14');
  child.stdin.write(JSON.stringify({ jsonrpc: '2.0', method: 'notifications/initialized' }) + '\n');
  assert.ok(!(await request('ping')).error);
  checks.push('ping completes');
  const listing = await request('tools/list');
  const tools = listing.result?.tools;
  assert.ok(!listing.error && Array.isArray(tools) && tools.length > 0);
  assert.equal(new Set(tools.map(tool => tool.name)).size, tools.length);
  assert.ok(tools.every(tool => typeof tool.name === 'string' && tool.inputSchema?.type === 'object'));
  checks.push(`tools/list contains ${tools.length} unique tools with object schemas`);
  const unknown = await request('tools/call', { name: '__acceptance_nonexistent_tool__', arguments: {} });
  assert.ok(unknown.error || unknown.result?.isError === true);
  checks.push('unknown tool fails closed without executing a business action');
  const badMethod = await request('__acceptance_nonexistent_method__');
  assert.equal(badMethod.error?.code, -32601);
  checks.push('unknown RPC method returns -32601');
  child.stdin.end();
  exitStatus = await waitForExit(exit, 5_000);
  assert.deepEqual(exitStatus, { code: 0, signal: null });
  checks.push('stdin EOF produces clean exit 0');
  assert.equal(stderrBytes, 0);
  checks.push('candidate emits no stderr');
} catch (error) {
  failure = String(error);
  process.exitCode = 1;
} finally {
  rejectPending(new Error('Acceptance runner finished'));
  if (child && child.exitCode === null && child.signalCode === null) {
    forcedCleanup = true;
    const closed = new Promise(resolveClose => child.once('close', resolveClose));
    child.kill();
    await waitForExit(closed, 5_000);
  }
  const bytes = await readFile(executable);
  await mkdir(resolve(reportPath, '..'), { recursive: true });
  const report = {
    checkedAt: new Date().toISOString(), executable, version: '0.0.14',
    bytes: (await stat(executable)).size, sha256: createHash('sha256').update(bytes).digest('hex'),
    status: failure ? 'failed' : 'passed', checks, failure: failure || null,
    stderrBytes, exitStatus, forcedCleanup,
    scope: 'isolated MCP stdio only; no GUI, user data, supplier, SSH, or managed-worker authority matrix',
  };
  await writeFile(reportPath, JSON.stringify(report, null, 2) + '\n', 'utf8');
  assert.ok(basename(isolated).startsWith('nestcraft-release-accept-'));
  await rm(isolated, { recursive: true, force: true });
  console.log(JSON.stringify({ ...report, reportPath }, null, 2));
}
