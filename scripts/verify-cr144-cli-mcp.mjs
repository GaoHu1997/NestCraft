import assert from 'node:assert/strict';
import { execFileSync, spawn, spawnSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { appendFileSync, copyFileSync, existsSync, mkdirSync, mkdtempSync, readFileSync, realpathSync, writeFileSync } from 'node:fs';
import { createServer } from 'node:http';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { createInterface } from 'node:readline';
import { DatabaseSync } from 'node:sqlite';
import { fileURLToPath } from 'node:url';

function parseLines(text) {
  return text.split(/\r?\n/).filter(Boolean).map(line => JSON.parse(line));
}

function traceStdio(executable, dataDir, tracePath) {
  const child = spawn(executable, ['--app-mcp-stdio', '--app-data-dir', dataDir], { windowsHide: true });
  for (const [direction, stream] of [['request', process.stdin], ['response', child.stdout]]) {
    createInterface({ input: stream }).on('line', line => {
      const frame = JSON.parse(line);
      appendFileSync(tracePath, `${JSON.stringify({ direction, frame })}\n`);
    });
  }
  process.stdin.pipe(child.stdin);
  child.stdout.pipe(process.stdout);
  child.stderr.pipe(process.stderr);
  child.stdin.on('error', error => {
    if (error.code !== 'EPIPE') throw error;
  });
  child.on('error', error => { console.error(error.message); process.exitCode = 1; });
  child.on('close', code => { process.stdin.destroy(); process.exitCode = code ?? 1; });
}

function sendResponse(response, model, id, item) {
  response.writeHead(200, { 'Content-Type': 'text/event-stream' });
  let sequence = 0;
  const send = value => response.write(`data: ${JSON.stringify({ ...value, sequence_number: sequence++ })}\n\n`);
  const meta = { id: `resp_${id}`, object: 'response', model, status: 'in_progress', output: [] };
  const output_index = 0;
  send({ type: 'response.created', response: meta });
  if (item.type === 'function_call') {
    send({ type: 'response.output_item.added', output_index, item: { ...item, status: 'in_progress', arguments: '' } });
    send({ type: 'response.function_call_arguments.delta', output_index, item_id: item.id, delta: item.arguments });
    send({ type: 'response.function_call_arguments.done', output_index, item_id: item.id, arguments: item.arguments });
  } else {
    const [part] = item.content;
    send({ type: 'response.output_item.added', output_index, item: { ...item, status: 'in_progress', content: [] } });
    send({ type: 'response.content_part.added', item_id: item.id, output_index, content_index: 0, part: { ...part, text: '' } });
    send({ type: 'response.output_text.delta', item_id: item.id, output_index, content_index: 0, delta: part.text });
    send({ type: 'response.output_text.done', item_id: item.id, output_index, content_index: 0, text: part.text });
    send({ type: 'response.content_part.done', item_id: item.id, output_index, content_index: 0, part });
  }
  send({ type: 'response.output_item.done', output_index, item });
  send({ type: 'response.completed', response: { ...meta, status: 'completed', output: [item], usage: { input_tokens: 20, output_tokens: 8, total_tokens: 28 } } });
  response.end();
}

function reportedTools(tools) {
  return tools.flatMap(tool => tool.type === 'namespace'
    ? (tool.tools ?? []).map(member => ({ name: member.name, namespace: tool.name }))
    : [{ name: tool.name }]);
}

function findWorkbenchTool(tools, name) {
  return tools.find(tool => tool.name === `mcp__workbench__${name}`
    || tool.name === name && /^mcp__workbench_*$/.test(tool.namespace ?? ''));
}

function startServer(server) {
  return new Promise((done, fail) => {
    server.once('error', fail);
    server.listen(0, '127.0.0.1', () => done(server.address().port));
  });
}

function closeServer(server) {
  server.closeAllConnections();
  return new Promise(done => server.close(done));
}

async function verify(candidate, cli, reportRoot) {
  const startedAt = new Date().toISOString();
  const candidateSha256 = createHash('sha256').update(readFileSync(candidate)).digest('hex');
  if (process.env.CR144_CLI_EXPECTED_SHA256) {
    assert.equal(candidateSha256, process.env.CR144_CLI_EXPECTED_SHA256.toLowerCase(), '候选文件指纹不符');
  }
  const output = mkdtempSync(join(reportRoot, 'run-'));
  const base = mkdtempSync(join(tmpdir(), 'nestcraft-cr144-cli-'));
  const pathFor = folder => join(base, folder);
  for (const folder of ['data/db', 'work', 'home', 'roaming', 'local', 'temp']) mkdirSync(pathFor(folder), { recursive: true });
  const copy = pathFor('NestCraft.exe');
  const dataDir = pathFor('data');
  copyFileSync(candidate, copy);
  assert.equal(createHash('sha256').update(readFileSync(copy)).digest('hex'), candidateSha256, '候选在复制期间发生变化');
  const proxy = createServer((_request, response) => response.writeHead(502).end());
  proxy.on('connect', (_request, socket) => socket.end('HTTP/1.1 502 Blocked\r\n\r\n'));
  const proxyPort = await startServer(proxy);
  const env = Object.fromEntries(Object.entries(process.env).filter(([name]) =>
    /^(path|systemroot|windir|systemdrive|comspec|pathext|programfiles(?:\(x86\))?|programdata|processor_architecture|number_of_processors)$/i.test(name)));
  const home = pathFor('home');
  Object.assign(env, {
    HOME: home, USERPROFILE: home, HOMEDRIVE: home.slice(0, 2), HOMEPATH: home.slice(2),
    APPDATA: pathFor('roaming'), LOCALAPPDATA: pathFor('local'), TEMP: pathFor('temp'), TMP: pathFor('temp'),
    TAURI_SMOKE: '1', CR144_LOCAL_KEY: 'cr144-fixture-not-a-credential',
    HTTP_PROXY: `http://127.0.0.1:${proxyPort}`, HTTPS_PROXY: `http://127.0.0.1:${proxyPort}`,
    ALL_PROXY: `http://127.0.0.1:${proxyPort}`, NO_PROXY: '127.0.0.1,localhost',
  });
  const scriptSha256 = createHash('sha256').update(readFileSync(fileURLToPath(import.meta.url))).digest('hex');
  const evidence = { startedAt, candidate, candidateSha256, scriptSha256, cli, cliVersion: null, base, output, cases: [], controls: [] };
  const configArg = (key, value) => ['-c', `${key}=${JSON.stringify(value)}`];

  async function runCase(disabled) {
    const id = disabled ? 'disabled' : 'enabled';
    const toolName = disabled ? 'read_skill' : 'get_context';
    const marker = `CR144-${id}: WORKBENCH_MCP_OK`;
    const callId = `call_cr144_${id}`;
    const requests = [];
    const errors = [];
    const result = { id, toolName, requests, errors, checks: [], exitCode: null, passed: false };
    evidence.cases.push(result);
    const tracePath = join(output, `${id}-stdio.jsonl`);
    const server = createServer(async (request, response) => {
      try {
        assert.equal(request.url, '/v1/responses');
        const chunks = [];
        for await (const chunk of request) chunks.push(chunk);
        const body = JSON.parse(Buffer.concat(chunks).toString('utf8'));
        assert.equal(body.model, 'cr144-local');
        const tools = reportedTools(body.tools ?? []);
        const receipt = body.input.find(item => item.type === 'function_call_output' && item.call_id === callId);
        requests.push({ toolNames: tools.map(tool => [tool.namespace, tool.name].filter(Boolean).join('.')), receipt: receipt?.output });
        const tool = findWorkbenchTool(tools, toolName);
        assert(tool, `真实模型请求缺少工作台工具 ${toolName}`);
        if (disabled) assert.equal(findWorkbenchTool(tools, 'get_context'), undefined, '关闭的工作台工具仍在模型请求中');
        if (requests.length === 1) {
          sendResponse(response, body.model, `${id}_call`, { type: 'function_call', id: `fc_${id}`, ...tool, call_id: callId, arguments: '{}', status: 'completed' });
        } else {
          assert.equal(requests.length, 2);
          assert(receipt, '真实工具结果未进入下一次模型请求');
          assert.match(JSON.stringify(receipt.output), disabled ? /skills/ : /projectsTotal/);
          sendResponse(response, body.model, `${id}_final`, {
            type: 'message', id: `msg_${id}`, status: 'completed', role: 'assistant',
            content: [{ type: 'output_text', text: marker, annotations: [] }],
          });
        }
      } catch (error) {
        errors.push(error.message);
        response.writeHead(400, { 'Content-Type': 'application/json' }).end(JSON.stringify({ error: { message: error.message } }));
      }
    });
    const port = await startServer(server);
    try {
      const codexHome = pathFor(`codex-${id}`);
      mkdirSync(codexHome);
      writeFileSync(join(codexHome, 'config.toml'), '');
      const transportArgs = [fileURLToPath(import.meta.url), '--mcp-stdio', copy, dataDir, tracePath];
      const mcp = `mcp_servers.workbench={command=${JSON.stringify(process.execPath)},args=${JSON.stringify(transportArgs)},enabled=true,required=true,enabled_tools=["get_context","read_skill"],default_tools_approval_mode="approve"}`;
      const args = ['exec', '--json', '--skip-git-repo-check', '--ignore-user-config', '--sandbox', 'read-only',
        ...configArg('approval_policy', 'never'), ...configArg('model', 'cr144-local'), ...configArg('model_provider', 'cr144'),
        ...configArg('model_providers.cr144.name', 'local fixture'), ...configArg('model_providers.cr144.base_url', `http://127.0.0.1:${port}/v1`),
        ...configArg('model_providers.cr144.env_key', 'CR144_LOCAL_KEY'), ...configArg('model_providers.cr144.wire_api', 'responses'),
        '-c', 'model_providers.cr144.request_max_retries=0', '-c', 'model_providers.cr144.stream_max_retries=0',
        '-c', 'analytics.enabled=false', '-c', mcp, '-'];
      const child = spawn(cli, args, { cwd: pathFor('work'), env: { ...env, CODEX_HOME: codexHome }, windowsHide: true });
      let stdout = '';
      let stderr = '';
      child.stdout.on('data', data => { stdout += data.toString('utf8'); });
      child.stderr.on('data', data => { stderr += data.toString('utf8'); });
      child.stdin.on('error', error => errors.push(error.message));
      child.stdin.end('这是本地合成测试。请调用当前工作台只读工具并核对结果。\n');
      const deadline = setTimeout(() => { errors.push('CLI 等待超时'); child.kill(); }, 45000);
      result.exitCode = await new Promise(done => {
        child.once('close', done);
        child.once('error', error => { errors.push(error.message); done(-1); });
      });
      clearTimeout(deadline);
      writeFileSync(join(output, `${id}-codex.jsonl`), stdout);
      writeFileSync(join(output, `${id}-stderr.log`), stderr);
      const frames = parseLines(stdout);
      const trace = existsSync(tracePath) ? parseLines(readFileSync(tracePath, 'utf8')) : [];
      const calls = trace.filter(entry => entry.direction === 'request').map(entry => entry.frame);
      const replies = trace.filter(entry => entry.direction === 'response').map(entry => entry.frame);
      const replyFor = call => call && replies.find(reply => reply.id === call.id)?.result;
      const initialize = replyFor(calls.find(frame => frame.method === 'initialize'));
      const list = replyFor(calls.find(frame => frame.method === 'tools/list'));
      const call = replyFor(calls.find(frame => frame.method === 'tools/call' && frame.params.name === toolName));
      const check = (name, passed) => result.checks.push({ name, passed: Boolean(passed) });
      check('真实工作台握手成功', initialize?.serverInfo?.name === 'workbench' && initialize.protocolVersion);
      check('工作台工具目录遵循启停配置', list?.tools?.some(tool => tool.name === toolName)
        && list.tools.some(tool => tool.name === 'get_context') === !disabled);
      check('真实调用返回成功', call && !call.isError && call.content?.length);
      check('Codex 记录同一工作台调用完成', frames.some(frame => frame.type === 'item.completed'
        && frame.item?.type === 'mcp_tool_call' && frame.item.server === 'workbench'
        && frame.item.tool === toolName && frame.item.status === 'completed' && !frame.item.error));
      check('MCP 结果回本机模型并完成回复', requests.length === 2 && requests[1].receipt
        && frames.some(frame => frame.item?.type === 'agent_message' && frame.item.text === marker));
      check('真实 CLI 正常退出', result.exitCode === 0 && errors.length === 0);
      result.passed = result.checks.every(entry => entry.passed);
    } finally {
      await closeServer(server);
    }
  }

  function probeControl(extraArgs, toolName) {
    const frames = [
      { jsonrpc: '2.0', id: 1, method: 'initialize', params: { protocolVersion: '2025-06-18', capabilities: {}, clientInfo: { name: 'cr144-fixture', version: '1' } } },
      { jsonrpc: '2.0', method: 'notifications/initialized' },
      { jsonrpc: '2.0', id: 2, method: 'tools/call', params: { name: toolName, arguments: {} } },
    ];
    const result = spawnSync(copy, ['--app-mcp-stdio', '--app-data-dir', dataDir, ...extraArgs], {
      cwd: pathFor('work'), env, windowsHide: true, encoding: 'utf8', timeout: 12000,
      input: `${frames.map(frame => JSON.stringify(frame)).join('\n')}\n`,
    });
    if (result.error) throw result.error;
    return { status: result.status, stderr: result.stderr, responses: parseLines(result.stdout) };
  }

  try {
    evidence.cliVersion = execFileSync(cli, ['--version'], { cwd: pathFor('work'), env, windowsHide: true, encoding: 'utf8', timeout: 20000 }).trim();
    await runCase(false);
    if (evidence.cases[0].passed) {
      const db = new DatabaseSync(join(dataDir, 'db', 'workbench.db'));
      try {
        db.prepare(`INSERT INTO capability(id,kind,name,enabled,createdAt) VALUES(?, 'tool', 'workbench.get_context', 0, 1)
          ON CONFLICT(kind,name) DO UPDATE SET enabled=excluded.enabled`).run('cr144-disable-get-context');
      } finally { db.close(); }
      await runCase(true);
      const disabled = probeControl([], 'get_context');
      evidence.controls.push({ name: '直接请求已关闭工具时执行层拒绝', ...disabled,
        passed: disabled.status === 0 && disabled.responses.some(frame => frame.id === 2 && frame.result?.isError === true) });
      const missingIdentity = probeControl(['--require-child-scope'], 'read_skill');
      evidence.controls.push({ name: '缺少可信子身份时拒绝 MCP 初始化', ...missingIdentity,
        passed: missingIdentity.status === 1 && missingIdentity.responses.length === 0 && /缺少宿主授权/.test(missingIdentity.stderr) });
    }
  } catch (error) {
    evidence.error = error.message;
  } finally {
    await closeServer(proxy);
    evidence.completedAt = new Date().toISOString();
    evidence.passed = !evidence.error && evidence.cases.length === 2 && evidence.cases.every(item => item.passed)
      && evidence.controls.length === 2 && evidence.controls.every(item => item.passed);
    const resultPath = join(output, 'results.json');
    writeFileSync(resultPath, `${JSON.stringify(evidence, null, 2)}\n`);
    console.log(JSON.stringify({ resultPath, passed: evidence.passed, error: evidence.error,
      cases: evidence.cases.map(({ id, passed, checks, errors }) => ({ id, passed, checks, errors })),
      controls: evidence.controls.map(({ name, passed }) => ({ name, passed })) }));
    if (!evidence.passed) process.exitCode = 1;
  }
}

if (process.argv[2] === '--mcp-stdio') {
  traceStdio(...process.argv.slice(3));
} else {
  const [candidate, cli, evidenceRoot = 'docs/Test/cr144-cli-mcp'] = process.argv.slice(2);
  assert(candidate && cli, '用法：node scripts/verify-cr144-cli-mcp.mjs <候选 exe> <真实 codex.exe> [记录目录]');
  const reportRoot = resolve(evidenceRoot);
  mkdirSync(reportRoot, { recursive: true });
  await verify(realpathSync(resolve(candidate)), realpathSync(resolve(cli)), reportRoot);
}
