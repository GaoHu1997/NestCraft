import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { createHash, randomUUID } from 'node:crypto';
import { appendFileSync, existsSync, readFileSync, readdirSync, realpathSync, writeFileSync } from 'node:fs';
import { createServer } from 'node:http';
import { join } from 'node:path';
import { createInterface } from 'node:readline';
import { fileURLToPath } from 'node:url';

const prompts = { full: 'CR144-FULL：核对文件，并由子智能体读取合成 MCP 数据。', limited: 'CR144-LIMITED：请求打开合成文件。' };
const answers = { full: 'CR144-FULL：已执行并收到子智能体的 MCP 结果。', limited: 'CR144-LIMITED：原请求已拒绝，工具未执行。' };
const childTask = 'CR144-CHILD：调用已配置的只读 MCP 工具，回报实际结果。';
const providerKey = 'cr144-loopback-placeholder';
const toolName = 'read_fixture';
const serverName = 'cr144fixture';
const callId = 'call_cr144_fixture';

function fixtureReply(body, marker, methods) {
  assert.equal(body.jsonrpc, '2.0');
  methods.push({ method: body.method, name: body.params?.name });
  if (body.id === undefined) return null;
  const reply = result => ({ jsonrpc: '2.0', id: body.id, result });
  switch (body.method) {
    case 'initialize': return reply({ protocolVersion: body.params.protocolVersion, serverInfo: { name: serverName, version: '1.0.0' }, capabilities: { tools: {} } });
    case 'tools/list': return reply({ tools: [{ name: toolName, description: '读回本次测试随机的合成值，不访问任何文件。',
      inputSchema: { type: 'object', properties: {}, additionalProperties: false }, annotations: { readOnlyHint: true } }] });
    case 'tools/call':
      assert.equal(body.params.name, toolName);
      assert.deepEqual(body.params.arguments ?? {}, {});
      return reply({ content: [{ type: 'text', text: marker }] });
    case 'ping': return reply({});
    default: return { jsonrpc: '2.0', id: body.id, error: { code: -32601, message: '未知合成工具方法' } };
  }
}

const scriptPath = fileURLToPath(import.meta.url);
if (process.argv[2] === '--cr144-mcp-stdio' && realpathSync(process.argv[1]) === realpathSync(scriptPath)) {
  const [marker, tracePath] = process.argv.slice(3);
  assert.match(marker, /^CR144-MCP-[a-f0-9-]+$/);
  for await (const line of createInterface({ input: process.stdin })) {
    if (!line.trim()) continue;
    const methods = [];
    const result = fixtureReply(JSON.parse(line), marker, methods);
    for (const method of methods) appendFileSync(tracePath, `${JSON.stringify(method)}\n`);
    if (result) process.stdout.write(`${JSON.stringify(result)}\n`);
  }
}

async function readRequest(request) {
  const chunks = [];
  let bytes = 0;
  for await (const chunk of request) {
    bytes += chunk.length;
    assert(bytes <= 2 * 1024 * 1024, '合成服务请求超出限额');
    chunks.push(chunk);
  }
  return JSON.parse(Buffer.concat(chunks).toString('utf8'));
}

function replyJson(response, value) {
  response.writeHead(200, { 'content-type': 'application/json' }).end(JSON.stringify(value));
}

function replyChat(response, delta) {
  response.writeHead(200, { 'content-type': 'text/event-stream' });
  response.end(`data: ${JSON.stringify({ choices: [{ index: 0, delta, finish_reason: delta.tool_calls ? 'tool_calls' : 'stop' }] })}\n\ndata: [DONE]\n\n`);
}

function replyResponses(response, model, item) {
  response.writeHead(200, { 'content-type': 'text/event-stream' });
  let sequence = 0;
  const send = (type, fields) => response.write(`data: ${JSON.stringify({ type, ...fields, sequence_number: sequence++ })}\n\n`);
  const meta = { id: `resp_${item.id}`, object: 'response', model, status: 'in_progress', output: [] };
  send('response.created', { response: meta });
  if (item.type === 'function_call') {
    send('response.output_item.added', { output_index: 0, item: { ...item, status: 'in_progress', arguments: '' } });
    send('response.function_call_arguments.delta', { output_index: 0, item_id: item.id, delta: item.arguments });
    send('response.function_call_arguments.done', { output_index: 0, item_id: item.id, arguments: item.arguments });
  } else {
    const [part] = item.content;
    send('response.output_item.added', { output_index: 0, item: { ...item, status: 'in_progress', content: [] } });
    send('response.content_part.added', { item_id: item.id, output_index: 0, content_index: 0, part: { ...part, text: '' } });
    send('response.output_text.delta', { item_id: item.id, output_index: 0, content_index: 0, delta: part.text });
    send('response.output_text.done', { item_id: item.id, output_index: 0, content_index: 0, text: part.text });
    send('response.content_part.done', { item_id: item.id, output_index: 0, content_index: 0, part });
  }
  send('response.output_item.done', { output_index: 0, item });
  send('response.completed', { response: { ...meta, status: 'completed', output: [item], usage: { input_tokens: 20, output_tokens: 8, total_tokens: 28 } } });
  response.end();
}

function replyAnthropic(response, model, invocation, text) {
  response.writeHead(200, { 'content-type': 'text/event-stream' });
  const send = (type, fields = {}) => response.write(`event: ${type}\ndata: ${JSON.stringify({ type, ...fields })}\n\n`);
  send('message_start', { message: { id: `msg_${invocation?.id ?? 'cr144_final'}`, type: 'message', role: 'assistant', model,
    content: [], usage: { input_tokens: 20, output_tokens: 0 }, stop_reason: null, stop_sequence: null } });
  send('content_block_start', { index: 0, content_block: invocation ? { type: 'tool_use', id: invocation.id, name: invocation.name, input: {} } : { type: 'text', text: '' } });
  send('content_block_delta', { index: 0, delta: invocation ? { type: 'input_json_delta', partial_json: JSON.stringify(invocation.input) } : { type: 'text_delta', text } });
  send('content_block_stop', { index: 0 });
  send('message_delta', { delta: { stop_reason: invocation ? 'tool_use' : 'end_turn', stop_sequence: null }, usage: { output_tokens: 8 } });
  send('message_stop');
  response.end();
}

export async function verifyPlatformChain({ page, invoke, check, until, base, output, chainCli, chainExe, environment, listen }) {
  const transport = process.env.CR144_CHAIN_TRANSPORT ?? 'stdio';
  assert(['stdio', 'http'].includes(transport));
  const childModel = chainCli === 'claude' ? 'claude-sonnet-4-6' : 'cr144-codex-fixture';
  const stdioTrace = join(output, 'platform-mcp-stdio.jsonl');
  const marker = `CR144-MCP-${randomUUID()}`;
  const evidence = { startedAt: new Date().toISOString(), scriptSha256: createHash('sha256').update(readFileSync(new URL(import.meta.url))).digest('hex'),
    scope: '隔离 smoke 宿主，实装 CLI、平台所配外部 MCP、合成本机模型；不覆盖普通启动或内置自动注入', transport,
    cli: chainCli, cliExe: chainExe, cliVersion: null, parentRequests: [], childRequests: [], mcp: [], errors: [], turns: {} };
  const readMcpTrace = () => {
    if (transport === 'stdio' && existsSync(stdioTrace)) {
      evidence.mcp = readFileSync(stdioTrace, 'utf8').split('\n').filter(Boolean).map(line => JSON.parse(line));
    }
    return evidence.mcp;
  };
  const server = createServer(async (request, response) => {
    try {
      if (request.url === '/mcp') {
        if (request.method !== 'POST') return response.writeHead(405).end();
        assert.equal(transport, 'http');
        assert.equal(request.headers.authorization, undefined, '明确免认证的工具不得意外带入凭据');
        const result = fixtureReply(await readRequest(request), marker, evidence.mcp);
        return result ? replyJson(response, result) : response.writeHead(202).end();
      }
      const endpoint = new URL(request.url, 'http://127.0.0.1').pathname;
      if (request.method !== 'POST' || !['/v1/chat/completions', '/v1/responses', '/v1/messages'].includes(endpoint)) return response.writeHead(404).end();
      assert(request.headers.authorization === `Bearer ${providerKey}` || request.headers['x-api-key'] === providerKey, '只允许合成供应商凭据');
      const body = await readRequest(request);
      if (endpoint === '/v1/messages') {
        assert.equal(chainCli, 'claude');
        assert.equal(body.model, childModel);
        assert(JSON.stringify(body.messages).includes(childTask));
        const name = `mcp__${serverName}__${toolName}`;
        const tools = body.tools ?? [];
        const tool = tools.find(entry => entry.name === name);
        const search = tools.find(entry => entry.name === 'ToolSearch' && entry.input_schema?.properties?.query);
        const results = body.messages.flatMap(message => Array.isArray(message.content) ? message.content : []).filter(item => item.type === 'tool_result');
        const receipt = results.find(item => item.tool_use_id === callId);
        const discovery = results.find(item => item.tool_use_id === 'call_cr144_search');
        evidence.childRequests.push({ model: body.model, tool: tool?.name, toolNames: tools.map(entry => entry.name), discovery: discovery?.content, receipt: receipt?.content });
        if (!tool && search && evidence.childRequests.length === 1) {
          return replyAnthropic(response, body.model, { id: 'call_cr144_search', name: search.name, input: { query: `select:${name}` } });
        }
        assert(tool || JSON.stringify(discovery?.content ?? '').includes(name), 'Claude 的直接或延迟工具目录未提供平台工具');
        if (!receipt) {
          assert.equal(evidence.childRequests.length, discovery ? 2 : 1);
          return replyAnthropic(response, body.model, { id: callId, name, input: {} });
        }
        assert.equal(readMcpTrace().filter(entry => entry.method === 'tools/call').length, 1, 'Claude 未向 MCP 发送恰好一次实际调用');
        assert(JSON.stringify(receipt.content).includes(marker));
        return replyAnthropic(response, body.model, null, marker);
      }
      if (endpoint === '/v1/responses') {
        assert.equal(chainCli, 'codex');
        assert.equal(body.model, childModel);
        assert(JSON.stringify(body.input).includes(childTask));
        const tools = (body.tools ?? []).flatMap(entry => entry.type === 'namespace'
          ? entry.tools.map(member => ({ name: member.name, namespace: entry.name })) : [{ name: entry.name }]);
        const tool = tools.find(entry => entry.name === `mcp__${serverName}__${toolName}`
          || entry.name === toolName && new RegExp(`^mcp__${serverName}_*$`).test(entry.namespace ?? ''));
        const receipt = body.input.find(item => item.type === 'function_call_output' && item.call_id === callId);
        evidence.childRequests.push({ model: body.model, tool, receipt: receipt?.output });
        assert(tool, '子 CLI 的真实模型请求缺少平台所配工具');
        if (!receipt) {
          assert.equal(evidence.childRequests.length, 1);
          return replyResponses(response, body.model, { type: 'function_call', id: 'fc_cr144', ...tool, call_id: callId, arguments: '{}', status: 'completed' });
        }
        assert.equal(readMcpTrace().filter(entry => entry.method === 'tools/call').length, 1, '子 CLI 未向 MCP 发送恰好一次实际调用');
        assert(JSON.stringify(receipt.output).includes(marker));
        return replyResponses(response, body.model, { type: 'message', id: 'msg_cr144', status: 'completed', role: 'assistant',
          content: [{ type: 'output_text', text: marker, annotations: [] }] });
      }

      const user = body.messages.filter(message => message.role === 'user').map(message => JSON.stringify(message.content));
      const lane = Object.keys(prompts).find(key => user.some(text => text.includes(prompts[key])));
      assert(lane, '平台合成模型不处理无关请求');
      const receipts = Object.fromEntries(body.messages.filter(message => message.role === 'tool').map(message => [message.tool_call_id, message.content]));
      const tools = (body.tools ?? []).map(tool => tool.function?.name);
      evidence.parentRequests.push({ lane, receipts });
      const emitTool = (id, name, args) => {
        assert(tools.includes(name), `平台模型请求缺少实际工具 ${name}`);
        replyChat(response, { tool_calls: [{ index: 0, id, type: 'function', function: { name, arguments: JSON.stringify(args) } }] });
      };
      const panelId = `cr144-panel-${lane}`;
      if (!(panelId in receipts)) return emitTool(panelId, 'open_panel', { kind: 'file', key: 'fixture.txt', title: '合成文件' });
      if (lane === 'limited') {
        assert.match(receipts[panelId], /拒绝/);
        return replyChat(response, { content: answers.limited });
      }
      assert.equal(JSON.parse(receipts[panelId]).requested, true);
      if (!receipts['cr144-dispatch']) return emitTool('cr144-dispatch', 'subagent', { cli: chainCli, task: childTask, taskName: '核对合成工具结果' });
      const dispatch = JSON.parse(receipts['cr144-dispatch']);
      assert.equal(dispatch.status, 'async_launched');
      assert.equal(dispatch.requestedCli, chainCli);
      if (!receipts['cr144-wait']) return emitTool('cr144-wait', 'wait_subagent', { agentIds: [dispatch.agentId], timeoutMs: 45000 });
      assert.match(receipts['cr144-wait'], /CR144-MCP-/);
      const [child] = JSON.parse(receipts['cr144-wait']);
      assert.equal(child.id, dispatch.agentId);
      assert.equal(child.status, 'completed');
      assert(child.output.includes(marker));
      return replyChat(response, { content: answers.full });
    } catch (error) {
      evidence.errors.push({ endpoint: request.url, error: error.message });
      response.writeHead(400).end('本机合成请求校验失败');
    }
  });

  const port = await listen(server);
  let project;
  let parentProvider;
  const setting = (key, value) => invoke('set_setting', { key, value });
  const baseUrl = `http://127.0.0.1:${port}`;
  const provider = (name, modelId, apiMode, protocol = 'openai') => invoke('provider_save', { draft: {
    name, protocol, apiMode, disabled: false,
    endpoints: [{ protocol, baseUrl: protocol === 'anthropic' ? baseUrl : `${baseUrl}/v1`, enabled: true }],
    keys: [{ alias: '仅用于回环夹具', secret: providerKey, enabled: true, protocol: '', models: [] }],
    models: [{ modelId, displayName: name, text: true, vision: false, imageGen: false, efforts: { medium: 'medium' }, defaultEffort: 'medium', contextWindow: 131072, maxTokens: 2048 }],
  } });

  async function sendTurn(lane) {
    const session = await invoke('chat_session_create', { projectId: project.id, runner: 'platform', providerId: parentProvider, modelId: 'cr144-parent-fixture', ordinaryDefaults: true });
    const snapshot = await invoke('chat_session_set_permission', { id: session.id, permissionId: lane });
    assert.equal(snapshot.permissionMode, `platform:${lane}`);
    const report = { sessionId: session.id, permission: snapshot.permissionMode };
    evidence.turns[lane] = report;
    const errorOffset = evidence.errors.length;
    await page.evaluate(({ sessionId, content }) => {
      const api = window.__TAURI_INTERNALS__;
      const state = window.__cr144ChainTurn = { frames: [], error: null };
      const id = api.transformCallback(envelope => {
        if ('end' in envelope) api.unregisterCallback(id);
        else if (envelope.message) state.frames.push(envelope.message);
      });
      void api.invoke('chat_send', { payload: { sessionId, content, refs: [], attachments: [] }, channel: `__CHANNEL__:${id}` })
        .catch(error => { state.error = String(error); });
    }, { sessionId: session.id, content: prompts[lane] });
    const poll = () => page.evaluate(() => window.__cr144ChainTurn);
    try {
      let approved = false;
      const messages = await until(async () => {
        const state = await poll();
        report.frames = state.frames;
        assert(!state.error, state.error);
        const errors = evidence.errors.slice(errorOffset);
        assert.equal(errors.length, 0, JSON.stringify(errors));
        const approvals = state.frames.filter(frame => frame.type === 'approvalRequest');
        if (lane === 'full') assert.equal(approvals.length, 0, '显式完全访问的普通操作不应请求审批');
        if (lane === 'limited' && approvals.length && !approved) {
          assert.equal(approvals.length, 1);
          const [pending] = approvals;
          assert.equal(pending.sessionId, session.id);
          assert.equal(pending.toolId, 'cr144-panel-limited');
          await invoke('chat_approve_tool', { requestId: pending.requestId, decision: 'deny', sessionId: pending.sessionId, turnId: pending.turnId, toolId: pending.toolId });
          approved = true;
        }
        if (await invoke('chat_status', { id: session.id })) return false;
        const rows = await invoke('chat_messages', { sessionId: session.id });
        report.messages = rows;
        return rows.some(row => row.role === 'assistant' && row.content === answers[lane]) && rows;
      }, `原始父会话 ${lane} 完成合成轮次`, 75000);
      if (lane === 'limited') assert(approved);
      return { messages, report };
    } finally {
      if (await invoke('chat_status', { id: session.id })) {
        await invoke('chat_abort', { sessionId: session.id });
        await until(async () => !await invoke('chat_status', { id: session.id }), '正常停止隔离父轮', 20000);
      }
    }
  }

  try {
    evidence.cliVersion = execFileSync(chainExe, ['--version'], { encoding: 'utf8', env: environment, cwd: base, windowsHide: true, timeout: 20000 }).trim();
    const sdk = await invoke('sdk_detect_one', { sdkId: chainCli, force: true });
    assert.equal(realpathSync(sdk.path), chainExe, '只允许使用钉住的实装 CLI');
    await setting('memory.extract.enabled', '0');
    await setting('aiTools.enabled', '1');
    parentProvider = await provider('CR144 模拟父模型', 'cr144-parent-fixture', 'Chat');
    const childProvider = chainCli === 'claude' ? await provider('CR144 模拟子模型', childModel, 'Anthropic', 'anthropic')
      : await provider('CR144 模拟子模型', childModel, 'Responses');
    await setting(`cli.preferences.${chainCli}`, JSON.stringify({ permission: 'plan', route: { slots: [], fallback: { model: `${childProvider}/${childModel}`, effort: 'medium' } } }));
    const connection = transport === 'stdio'
      ? { command: process.execPath, args: [scriptPath, '--cr144-mcp-stdio', marker, stdioTrace] }
      : { url: `${baseUrl}/mcp`, args: [] };
    const externalMcp = await invoke('mcp_save', { draft: { name: serverName, transport, env: {}, enabled: true, authMode: 'none', ...connection } });
    const rootUri = join(base, 'project-description');
    writeFileSync(join(rootUri, 'fixture.txt'), 'CR-144 合成内容');
    project = await invoke('create_project', { name: 'CR144 回环链路', kind: 'code', rootUri });
    evidence.saved = { projectId: project.id, parentProvider, childProvider, externalMcp, cliPermission: 'plan' };

    await check(`完全访问普通操作免询，实装 ${chainCli} 按保存权限继承平台 ${transport} MCP 后回原父轮`, async () => {
      const { report } = await sendTurn('full');
      const dispatch = report.frames.find(frame => frame.type === 'subagent' && frame.status === 'dispatching');
      assert(dispatch);
      assert.equal(dispatch.parentToolCallId, 'cr144-dispatch');
      assert.equal(dispatch.permission, 'plan');
      assert(report.frames.some(frame => frame.type === 'subagent' && frame.id === dispatch.id && frame.actualCli === chainCli && frame.processStarted));
      let runtime;
      if (chainCli === 'codex') {
        const profile = join(base, 'data', 'chat', 'codex-profiles', dispatch.id, 'sessions');
        const contexts = readdirSync(profile, { recursive: true }).filter(file => file.endsWith('.jsonl')).flatMap(file =>
          readFileSync(join(profile, file), 'utf8').split('\n').filter(Boolean).map(line => JSON.parse(line)).filter(item => item.type === 'turn_context'));
        runtime = contexts.find(item => item.payload?.model === childModel)?.payload;
        assert.equal(runtime?.sandbox_policy?.type, 'read-only');
        assert.equal(runtime?.approval_policy, 'never');
      }
      const methods = readMcpTrace().map(entry => entry.method);
      for (const method of ['initialize', 'tools/list', 'tools/call']) assert(methods.includes(method));
      assert.equal(evidence.childRequests.length, evidence.childRequests.some(request => request.discovery) ? 3 : 2);
      return { parentSessionId: report.sessionId, parentTurnId: dispatch.turnId, childId: dispatch.id, generation: dispatch.generation,
        cliVersion: evidence.cliVersion, permission: dispatch.permission, sandbox: runtime?.sandbox_policy?.type, approval: runtime?.approval_policy, methods };
    });
    await check('相同普通操作在受限会话继续需要原会话审批', async () => {
      const { report } = await sendTurn('limited');
      assert.equal(report.frames.filter(frame => frame.type === 'approvalRequest').length, 1);
      assert.equal(report.frames.some(frame => frame.type === 'subagent'), false);
      return { parentSessionId: report.sessionId, decision: 'deny', permission: report.permission };
    });
  } finally {
    await new Promise(done => { server.close(done); server.closeAllConnections(); });
    readMcpTrace();
    evidence.finishedAt = new Date().toISOString();
    writeFileSync(join(output, 'platform-chain.json'), JSON.stringify(evidence, null, 2));
  }
}
