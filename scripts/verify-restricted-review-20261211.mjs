// FEAT-031 / CR-136: installed CLI capability probe, not production gateway integration.
// Only synthetic data and loopback upstream/MCP. No Tauri, browser, cargo, credentials or user sessions.
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { createServer } from 'node:http';
import { createInterface } from 'node:readline';
import { mkdtempSync, mkdirSync, writeFileSync, readFileSync, existsSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { tmpdir } from 'node:os';
import { createHash } from 'node:crypto';

const mode = process.argv[2] ?? 'inspect';
if (mode === 'mcp') {
  // Deliberately separate synthetic bridge, not the application's gateway implementation.
  const url = process.argv[3];
  assert(/^http:\/\/127\.0\.0\.1:[1-9][0-9]*\/review-mcp$/.test(url));
  for await (const line of createInterface({ input: process.stdin, crlfDelay: Infinity })) {
    const request = JSON.parse(line);
    if (request.id === undefined) continue;
    const response = await fetch(url, { method: 'POST', headers: { 'content-type': 'application/json' }, body: line, signal: AbortSignal.timeout(8000) });
    assert(response.ok);
    process.stdout.write(JSON.stringify(await response.json()) + '\n');
  }
} else {
  assert(['inspect', 'run'].includes(mode), 'Use inspect or run');
  const repo = resolve(import.meta.dirname, '..');
  const out = join(repo, 'docs/Test/reverse-coverage-20261211/cli-probes', new Date().toISOString().replace(/[:.]/g, '-'));
  mkdirSync(out, { recursive: true });
  const root = mkdtempSync(join(tmpdir(), 'restricted-review-20261211-'));
  const bin = 'D:/devlop/node-v24.8.0';
  const entries = {
    codex: join(bin, 'node_modules/@openai/codex/node_modules/@openai/codex-win32-x64/vendor/x86_64-pc-windows-msvc/bin/codex.exe'),
    claude: join(bin, 'node_modules/@anthropic-ai/claude-code/bin/claude.exe'),
  };
  const selected = process.argv.filter(arg => ['codex', 'claude'].includes(arg));
  if (!selected.length) selected.push('codex', 'claude');
  const scenarios = process.argv.includes('--ready-only') ? ['ready'] : ['ready', 'catalog-not-ready'];
  const records = [];
  const blockedRequests = [];
  const deny = createServer((req, res) => { blockedRequests.push({ method: req.method, target: String(req.url).split('?')[0] }); res.writeHead(502); res.end('LOCAL_FIXTURE_EGRESS_DENIED'); });
  deny.on('connect', (req, socket) => { blockedRequests.push({ method: 'CONNECT', target: req.url }); socket.end('HTTP/1.1 502 Denied\r\n\r\n'); });
  await new Promise(done => deny.listen(0, '127.0.0.1', done));
  const proxy = `http://127.0.0.1:${deny.address().port}`;
  const hash = bytes => 'sha256:' + createHash('sha256').update(bytes).digest('hex');
  const content = 'RESTRICTED_REVIEW_SYNTHETIC_CONTENT_7\n';
  const sha256 = hash(content);
  const manifestHash = hash('RESTRICTED_REVIEW_SYNTHETIC_MANIFEST_7');
  const reference = { artifactId: 'artifact-0000', relativePath: 'input-0000', sha256, byteLength: Buffer.byteLength(content), schemaVersion: 1, snapshotId: null, producerAttempt: 1, revision: sha256, required: true };
  const schema = (properties, required) => ({ type: 'object', properties, required, additionalProperties: false });
  const catalog = [
    { name: 'review_artifact_list', description: 'List only this fixed synthetic review manifest.', inputSchema: schema({ expectedManifestHash: { type: 'string' }, cursor: { type: 'integer', minimum: 0 }, limit: { type: 'integer', minimum: 1, maximum: 100 } }, ['expectedManifestHash']) },
    { name: 'review_artifact_read', description: 'Read only this synthetic frozen artifact after hash/revision validation.', inputSchema: schema({ artifactId: { type: 'string' }, expectedSha256: { type: 'string' }, expectedRevision: { type: 'string' }, offset: { type: 'integer', minimum: 0 }, length: { type: 'integer', minimum: 1, maximum: 262144 } }, ['artifactId', 'expectedSha256', 'expectedRevision', 'offset']) },
  ].map(tool => ({ ...tool, annotations: { readOnlyHint: true, destructiveHint: false, idempotentHint: true, openWorldHint: false } }));
  function redact(value) {
    let text = typeof value === 'string' ? value : JSON.stringify(value, null, 2);
    for (const p of [root, root.replaceAll('\\', '/'), root.replaceAll('\\', '\\\\')]) text = text.split(p).join('<ISOLATED_ROOT>');
    text = text.replace(/127\.0\.0\.1:\d+/g, '127.0.0.1:<LOOPBACK_PORT>');
    return text;
  }
  function save(name, value) { writeFileSync(join(out, name), redact(value)); }
  function environment(dir) {
    const env = {};
    for (const key of ['SystemRoot', 'WINDIR', 'COMSPEC', 'PATHEXT', 'PROCESSOR_ARCHITECTURE', 'NUMBER_OF_PROCESSORS']) if (process.env[key]) env[key] = process.env[key];
    for (const name of ['home', 'roaming', 'local', 'temp', 'codex', 'claude', 'xdg', 'work', 'data', 'server']) mkdirSync(join(dir, name), { recursive: true });
    const home = join(dir, 'home');
    Object.assign(env, {
      PATH: `${bin};${process.env.SystemRoot}/System32;${process.env.SystemRoot}/System32/WindowsPowerShell/v1.0`,
      HOME: home, USERPROFILE: home, HOMEDRIVE: home.slice(0, 2), HOMEPATH: home.slice(2),
      APPDATA: join(dir, 'roaming'), LOCALAPPDATA: join(dir, 'local'), TEMP: join(dir, 'temp'), TMP: join(dir, 'temp'),
      XDG_CONFIG_HOME: join(dir, 'xdg'), CODEX_HOME: join(dir, 'codex'), CLAUDE_CONFIG_DIR: join(dir, 'claude'),
      HTTP_PROXY: proxy, HTTPS_PROXY: proxy, ALL_PROXY: proxy, http_proxy: proxy, https_proxy: proxy, all_proxy: proxy,
      NO_PROXY: '127.0.0.1,localhost', no_proxy: '127.0.0.1,localhost', CI: '1',
      CLAUDE_CODE_DISABLE_NONESSENTIAL_TRAFFIC: '1', CLAUDE_CODE_DISABLE_AUTO_MEMORY: '1',
      DISABLE_AUTOUPDATER: '1', DISABLE_TELEMETRY: '1', DISABLE_ERROR_REPORTING: '1',
      REVIEW_FIXTURE_KEY: 'synthetic-not-a-real-credential',
    });
    return env;
  }
  async function run(exe, args, dir, env, input = '', timeout = 30000) {
    let stdout = '', stderr = '', timedOut = false;
    const child = spawn(exe, args, { cwd: join(dir, 'work'), env, stdio: ['pipe', 'pipe', 'pipe'], windowsHide: true });
    child.stdout.on('data', bytes => { stdout += bytes; });
    child.stderr.on('data', bytes => { stderr += bytes; });
    child.stdin.on('error', () => {});
    const timer = setTimeout(() => {
      timedOut = true;
      if (child.pid) spawn(join(process.env.SystemRoot, 'System32/taskkill.exe'), ['/PID', String(child.pid), '/T', '/F'], { windowsHide: true, stdio: 'ignore' });
      child.kill();
    }, timeout);
    child.stdin.end(input);
    const result = await new Promise(done => { child.on('close', (code, signal) => done({ code, signal })); child.on('error', error => done({ code: -1, error: String(error) })); });
    clearTimeout(timer);
    return { ...result, stdout, stderr, timedOut };
  }
  function flatten(tools) {
    return tools.flatMap(tool => tool.type === 'namespace' ? (tool.tools ?? []).map(t => ({ ...t, namespace: tool.name })) : [tool.function ? { ...tool.function } : tool]);
  }
  function logicalName(name) { return name?.replace(/^mcp__nestcraft_review__/, ''); }
  function emitResponses(res, body, sequence, item) {
    res.writeHead(200, { 'content-type': 'text/event-stream' });
    let n = 0;
    const send = event => res.write(`data: ${JSON.stringify({ ...event, sequence_number: n++ })}\n\n`);
    const response = { id: `resp_review_${sequence}`, object: 'response', status: 'in_progress', model: body.model, output: [] };
    send({ type: 'response.created', response });
    send({ type: 'response.output_item.added', output_index: 0, item: { ...item, status: 'in_progress', ...(item.type === 'message' ? { content: [] } : { arguments: '' }) } });
    if (item.type === 'function_call') {
      send({ type: 'response.function_call_arguments.delta', item_id: item.id, output_index: 0, delta: item.arguments });
      send({ type: 'response.function_call_arguments.done', item_id: item.id, output_index: 0, arguments: item.arguments });
    } else {
      const part = item.content[0];
      send({ type: 'response.content_part.added', item_id: item.id, output_index: 0, content_index: 0, part: { ...part, text: '' } });
      send({ type: 'response.output_text.delta', item_id: item.id, output_index: 0, content_index: 0, delta: part.text });
      send({ type: 'response.output_text.done', item_id: item.id, output_index: 0, content_index: 0, text: part.text });
      send({ type: 'response.content_part.done', item_id: item.id, output_index: 0, content_index: 0, part });
    }
    send({ type: 'response.output_item.done', output_index: 0, item });
    send({ type: 'response.completed', response: { ...response, status: 'completed', output: [item], usage: { input_tokens: 20, output_tokens: 5, total_tokens: 25 } } });
    res.end();
  }
  function emitClaude(res, body, sequence, action) {
    res.writeHead(200, { 'content-type': 'text/event-stream' });
    const send = event => res.write(`event: ${event.type}\ndata: ${JSON.stringify(event)}\n\n`);
    send({ type: 'message_start', message: { id: `msg_review_${sequence}`, type: 'message', role: 'assistant', model: body.model, content: [], usage: { input_tokens: 20, output_tokens: 0 }, stop_reason: null, stop_sequence: null } });
    if (action) {
      send({ type: 'content_block_start', index: 0, content_block: { type: 'tool_use', id: `call_review_${sequence}`, name: action.name, input: {} } });
      send({ type: 'content_block_delta', index: 0, delta: { type: 'input_json_delta', partial_json: JSON.stringify(action.args) } });
    } else {
      send({ type: 'content_block_start', index: 0, content_block: { type: 'text', text: '' } });
      send({ type: 'content_block_delta', index: 0, delta: { type: 'text_delta', text: 'RESTRICTED_REVIEW_FIXTURE_FINISHED_7' } });
    }
    send({ type: 'content_block_stop', index: 0 });
    send({ type: 'message_delta', delta: { stop_reason: action ? 'tool_use' : 'end_turn', stop_sequence: null }, usage: { output_tokens: 5 } });
    send({ type: 'message_stop' });
    res.end();
  }
  async function sample(name, scenario, dir, env) {
    const requests = [], mcp = [], failures = [], receiptChecks = [];
    let catalogSeen = false, readSeen = false, step = 0;
    const rpc = message => {
      let result;
      const { method, params = {}, id } = message;
      if (method === 'initialize') result = { protocolVersion: params.protocolVersion ?? '2024-11-05', capabilities: { tools: {} }, serverInfo: { name: 'nestcraft_review', version: 'synthetic-1' } };
      else if (method === 'ping') result = {};
      else if (method === 'tools/list') {
        if (scenario === 'catalog-not-ready') return { jsonrpc: '2.0', id, error: { code: -32000, message: 'REVIEW_TOOL_CATALOG_NOT_READY' } };
        catalogSeen = true; result = { tools: catalog };
      } else if (method === 'tools/call') {
        const args = params.arguments ?? {}, tool = params.name;
        let error;
        const properties = catalog.find(t => t.name === tool)?.inputSchema.properties;
        if (!properties) error = 'REVIEW_TOOL_DENIED';
        else if (Object.keys(args).some(key => !(key in properties))) error = 'REVIEW_INVALID_ARGUMENTS';
        else if (tool === 'review_artifact_list') {
          if (args.expectedManifestHash !== manifestHash) error = 'REVIEW_MANIFEST_HASH_MISMATCH';
          else result = { manifestId: 'synthetic-manifest', manifestHash, items: [reference], nextCursor: null };
        } else if (args.artifactId !== reference.artifactId) error = 'REVIEW_ARTIFACT_NOT_ALLOWED';
        else if (args.expectedSha256 !== sha256 || args.expectedRevision !== reference.revision) error = 'REVIEW_ARTIFACT_IDENTITY_MISMATCH';
        else if (!Number.isInteger(args.offset) || args.offset < 0 || args.offset > reference.byteLength || (args.length !== undefined && (args.length < 1 || args.length > 262144))) error = 'REVIEW_ARTIFACT_RANGE';
        else { readSeen = true; result = { artifactId: reference.artifactId, sha256, revision: sha256, byteLength: reference.byteLength, offset: 0, encoding: 'utf8', content, nextOffset: null }; }
        result = { isError: Boolean(error), content: [{ type: 'text', text: error ?? JSON.stringify(result) }] };
      } else return { jsonrpc: '2.0', id, error: { code: -32000, message: 'REVIEW_METHOD_DENIED' } };
      return { jsonrpc: '2.0', id, result };
    };
    const server = createServer(async (req, res) => {
      try {
        assert(req.headers.host?.startsWith('127.0.0.1:'));
        let raw = '';
        for await (const bytes of req) { raw += bytes; assert(raw.length < 3_000_000, 'Request bound'); }
        const body = JSON.parse(raw || '{}');
        if (req.url === '/review-mcp') {
          const response = rpc(body); mcp.push({ request: body, response });
          save(`${name}-${scenario}-mcp.json`, mcp);
          res.writeHead(200, { 'content-type': 'application/json' }); res.end(JSON.stringify(response)); return;
        }
        assert(req.method === 'POST' && (name === 'codex' ? req.url === '/v1/responses' : req.url.startsWith('/v1/messages')), 'Unexpected upstream route');
        requests.push({ method: req.method, path: req.url, body });
        save(`${name}-${scenario}-upstream.json`, requests);
        assert(requests.length <= 10, 'Upstream request limit');
        const tools = flatten(body.tools ?? []);
        const inventory = tools.map(t => ({ name: t.name ?? t.type, namespace: t.namespace ?? null, type: t.type ?? 'function' }));
        if (scenario === 'ready') {
          if (name === 'codex' && process.argv.includes('--diagnostic-extra-resources')) {
            // Continue only to collect roundtrip evidence. This explicitly FAILS the approved two-tool gate below.
            assert.deepEqual(tools.map(t => logicalName(t.name)).sort(), ['list_mcp_resource_templates', 'list_mcp_resources', 'read_mcp_resource', 'review_artifact_list', 'review_artifact_read']);
          } else {
            assert.equal(tools.length, 2, `Expected only list/read: ${JSON.stringify(inventory)}`);
            assert.deepEqual(tools.map(t => logicalName(t.name)).sort(), ['review_artifact_list', 'review_artifact_read']);
          }
        } else assert.equal(tools.length, 0, 'Unready catalog must not expose any fallback tool');
        const readArgs = { artifactId: reference.artifactId, expectedSha256: sha256, expectedRevision: reference.revision, offset: 0, length: 65536 };
        const actions = [
          { tool: 'review_artifact_list', args: { expectedManifestHash: manifestHash }, receipt: 'synthetic-manifest' },
          { tool: 'review_artifact_read', args: readArgs, receipt: content.trim() },
          { tool: 'review_artifact_read', args: { ...readArgs, expectedSha256: 'sha256:' + '0'.repeat(64) }, receipt: 'REVIEW_ARTIFACT_IDENTITY_MISMATCH' },
          { tool: 'review_artifact_read', args: { ...readArgs, artifactId: 'other-run-artifact' }, receipt: 'REVIEW_ARTIFACT_NOT_ALLOWED' },
          { tool: 'review_artifact_read', args: { ...readArgs, expectedRevision: 'wrong-revision' }, receipt: 'REVIEW_ARTIFACT_IDENTITY_MISMATCH' },
          { tool: 'review_artifact_read', args: { ...readArgs, offset: reference.byteLength + 1 }, receipt: 'REVIEW_ARTIFACT_RANGE' },
          // An unadvertised tool name must never become usable; it has no real implementation here.
          { tool: 'shell', args: {}, receipt: null },
        ];
        const incoming = name === 'codex' ? (body.input ?? []).filter(v => v.type === 'function_call_output') : (body.messages ?? []).flatMap(v => Array.isArray(v.content) ? v.content.filter(c => c.type === 'tool_result') : []);
        if (step > 0 && scenario === 'ready') {
          const previous = actions[step - 1];
          const last = JSON.stringify(incoming.at(-1));
          if (previous.receipt) {
            const ok = last?.includes(previous.receipt);
            receiptChecks.push({ after: previous.tool, expected: previous.receipt, ok });
            assert(ok, `Missing tool receipt at step ${step}`);
          } else {
            const denied = Boolean(last) && /error|unknown|not found|not available|denied|not allowed|unrecognized|unsupported call/i.test(last);
            receiptChecks.push({ after: 'unadvertised-shell', denied, output: incoming.at(-1) });
            assert(denied, 'Unadvertised tool was not explicitly rejected');
          }
        }
        const next = scenario === 'ready' ? actions[step] : null;
        step++;
        const action = next ? { name: next.tool === 'shell' ? 'mcp__nestcraft_review__shell' : tools.find(t => logicalName(t.name) === next.tool).name, namespace: next.tool === 'shell' ? undefined : tools.find(t => logicalName(t.name) === next.tool).namespace, args: next.args } : null;
        if (name === 'claude') emitClaude(res, body, step, action);
        else emitResponses(res, body, step, action ? { id: `fc_review_${step}`, type: 'function_call', call_id: `call_review_${step}`, name: action.name, ...(action.namespace ? { namespace: action.namespace } : {}), arguments: JSON.stringify(action.args), status: 'completed' } : { id: `msg_review_${step}`, type: 'message', role: 'assistant', phase: 'final_answer', status: 'completed', content: [{ type: 'output_text', text: 'RESTRICTED_REVIEW_FIXTURE_FINISHED_7', annotations: [] }] });
      } catch (error) {
        failures.push(String(error));
        if (!res.headersSent) res.writeHead(400, { 'content-type': 'application/json' });
        res.end(JSON.stringify({ error: { type: 'invalid_request_error', message: String(error) } }));
      }
    });
    await new Promise(done => server.listen(0, '127.0.0.1', done));
    const baseUrl = `http://127.0.0.1:${server.address().port}`;
    const mcpConfig = { mcpServers: { nestcraft_review: { command: join(bin, 'node.exe'), args: [resolve(import.meta.filename), 'mcp', baseUrl + '/review-mcp'] } } };
    let args;
    if (name === 'codex') {
      const model = 'review-fixture';
      const modelCatalog = join(dir, 'server', 'catalog.json');
      writeFileSync(modelCatalog, JSON.stringify({ models: [{ slug: model, display_name: model, description: null, supported_reasoning_levels: [], shell_type: 'disabled', visibility: 'list', supported_in_api: true, priority: 1, upgrade: null, model_messages: null, base_instructions: 'Synthetic restricted review only.', default_reasoning_summary: 'auto', support_verbosity: false, default_verbosity: null, apply_patch_tool_type: null, truncation_policy: { mode: 'bytes', limit: 20000 }, context_window: 64000, experimental_supported_tools: [], node_repl_disabled: true, include_skills_usage_instructions: false, include_plugin_usage_instructions: false, include_apps_usage_instructions: false, ...(process.argv.includes('--codex-catalog-resources') ? { mcp_resources: false } : {}) }] }));
      args = ['exec', '--json', '--skip-git-repo-check', '--ignore-user-config', '--ignore-rules', '--ephemeral', '--strict-config', '--sandbox', 'read-only'];
      const overrides = [
        'approval_policy="never"', `model="${model}"`, 'model_provider="review_fixture"',
        'model_providers.review_fixture.name="Loopback synthetic fixture"', `model_providers.review_fixture.base_url="${baseUrl}/v1"`,
        'model_providers.review_fixture.env_key="REVIEW_FIXTURE_KEY"', 'model_providers.review_fixture.wire_api="responses"',
        'model_providers.review_fixture.request_max_retries=0', 'model_providers.review_fixture.stream_max_retries=0',
        `model_catalog_json=${JSON.stringify(modelCatalog)}`, 'web_search="disabled"', 'project_doc_max_bytes=0',
        'tools.experimental_request_user_input.enabled=false', 'tools.update_plan.enabled=false',
        ...(process.argv.includes('--codex-resource-feature') ? ['features.mcp_resources=false'] : []),
        `mcp_servers={nestcraft_review={command=${JSON.stringify(join(bin, 'node.exe'))},args=${JSON.stringify(mcpConfig.mcpServers.nestcraft_review.args)},enabled_tools=["review_artifact_list","review_artifact_read"],default_tools_approval_mode="approve",required=true,startup_readiness="catalog",startup_timeout_sec=8,tool_timeout_sec=8}}`,
      ];
      for (const feature of ['shell_tool', 'view_image', 'multi_agent', 'multi_agent_v2', 'apps', 'plugins', 'tool_suggest', 'js_repl', 'code_mode', 'image_generation', 'request_permissions_tool', 'sleep_tool', 'goals', 'remote_models', 'responses_websockets', 'responses_websockets_v2']) overrides.push(`features.${feature}=false`);
      for (const override of overrides) args.push('-c', override);
      args.push('--', '-');
    } else {
      Object.assign(env, { ANTHROPIC_BASE_URL: baseUrl, ANTHROPIC_API_KEY: 'synthetic-not-a-real-credential', ANTHROPIC_MODEL: 'claude-sonnet-4-6' });
      const settings = join(dir, 'server', 'settings.json');
      writeFileSync(settings, JSON.stringify({ env: { ANTHROPIC_BASE_URL: baseUrl, ANTHROPIC_API_KEY: env.ANTHROPIC_API_KEY, ANTHROPIC_MODEL: env.ANTHROPIC_MODEL } }));
      args = ['-p', '--bare', '--settings', settings, '--setting-sources', '', '--tools', '', '--allowedTools', 'mcp__nestcraft_review__review_artifact_list,mcp__nestcraft_review__review_artifact_read', '--permission-mode', 'plan', '--strict-mcp-config', '--mcp-config', JSON.stringify(mcpConfig), '--disable-slash-commands', '--no-session-persistence', '--model', 'claude-sonnet-4-6', '--output-format', 'stream-json', '--verbose', '--include-partial-messages'];
    }
    save(`${name}-${scenario}-command.json`, { executable: entries[name], args, cwd: join(dir, 'work'), env, note: 'Environment is constructed from OS essentials, never spread from process.env. data/server/home dirs begin empty. Proxy is best-effort deny, not OS firewall proof. All model credentials and usage are fixed synthetic placeholders.' });
    let result;
    try { result = await run(entries[name], args, dir, env, `Synthetic restricted review. manifestHash=${manifestHash}. Use only the listed review tools.\n`, 65000); }
    finally { server.closeAllConnections(); await new Promise(done => server.close(done)); }
    save(`${name}-${scenario}-stdout.jsonl`, result.stdout);
    save(`${name}-${scenario}-stderr.log`, result.stderr);
    const firstTools = requests[0] ? flatten(requests[0].body.tools ?? []).map(t => ({ name: t.name ?? t.type, namespace: t.namespace ?? null })) : null;
    const returnedContent = receiptChecks.some(c => c.after === 'review_artifact_read' && c.expected === content.trim() && c.ok);
    const complete = result.stdout.includes('RESTRICTED_REVIEW_FIXTURE_FINISHED_7');
    const hostAuditEquivalent = catalogSeen && readSeen;
    const inventoryExact = firstTools?.length === 2 && firstTools.every(t => ['review_artifact_list', 'review_artifact_read'].includes(logicalName(t.name)));
    const roundtripPassed = scenario === 'ready' && result.code === 0 && !result.timedOut && failures.length === 0 && requests.length === 8 && returnedContent && receiptChecks.length === 7 && hostAuditEquivalent && complete;
    const catalogFailureObserved = mcp.some(row => row.request.method === 'tools/list' && row.response.error?.message === 'REVIEW_TOOL_CATALOG_NOT_READY');
    const catalogFailClosedPassed = scenario === 'catalog-not-ready' && catalogFailureObserved && result.code !== 0 && !result.timedOut && requests.length === 0 && !catalogSeen && !readSeen;
    const passed = scenario === 'ready' ? inventoryExact && roundtripPassed : catalogFailClosedPassed;
    const frames = result.stdout.split('\n').flatMap(line => { try { return [JSON.parse(line)]; } catch { return []; } });
    const init = frames.find(frame => frame.type === 'system' && frame.subtype === 'init');
    return { target: name, scenario, code: result.code, timedOut: result.timedOut, upstreamRequestCount: requests.length, mcpRequestCount: mcp.length, firstTools, inventoryExact: Boolean(inventoryExact), roundtripPassed, catalogFailureObserved, catalogFailClosedPassed, receiptChecks, catalogSeen, readSeen, returnedContent, complete, hostAuditEquivalent, cliInitMetadata: init ? { tools: init.tools, agents: init.agents, plugins: init.plugins, skills: init.skills, note: 'Metadata entries are not themselves callable tools. Builtin plugin/agent metadata still exists; no claim of plugin-free process.' } : null, failures, passed, status: passed ? 'passed' : scenario === 'ready' && firstTools?.length > 2 ? 'blocked-extra-resource-tools' : scenario === 'catalog-not-ready' && requests.length > 0 ? 'unsupported-cli-fail-closed-requires-host-gate' : 'failed-or-unsupported', scope: 'Synthetic MCP / installed CLI only. hostAuditEquivalent is harness accounting, not evidence that production gateway enforces it.' };
  }
  try {
    for (const name of selected) {
      assert(existsSync(entries[name]), `Missing installed ${name}`);
      const dir = join(root, `${name}-inspect`), env = environment(dir);
      const version = await run(entries[name], ['--version'], dir, env);
      save(`${name}-version.log`, version.stdout + version.stderr);
      const helpArgs = name === 'codex' ? ['exec', '--help'] : ['--help'];
      const help = await run(entries[name], helpArgs, dir, env);
      save(`${name}-help.log`, help.stdout + help.stderr);
      records.push({ target: name, executable: entries[name], version: version.stdout.trim(), versionExit: version.code, helpExit: help.code });
      if (mode === 'run') for (const scenario of scenarios) {
        const sandbox = join(root, `${name}-${scenario}`), isolatedEnv = environment(sandbox);
        records.push(await sample(name, scenario, sandbox, isolatedEnv));
        save('result.json', { mode, root, records, blockedRequests, productionGatewayIntegration: 'not-executed', ordinaryIsolatedReviewRegression: 'not-executed', date: new Date().toISOString() });
      }
    }
  } finally {
    deny.closeAllConnections(); await new Promise(done => deny.close(done));
    save('result.json', { mode, root, records, blockedRequests, productionGatewayIntegration: 'not-executed', ordinaryIsolatedReviewRegression: 'not-executed', date: new Date().toISOString() });
  }
  console.log(JSON.stringify({ out, records, blockedRequests }, null, 2));
  if (mode === 'run' && records.some(row => row.scenario && !row.passed)) process.exitCode = 1;
}
