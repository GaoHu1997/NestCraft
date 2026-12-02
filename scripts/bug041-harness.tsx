// 隔离 IPC，仅合成协议事件，不启动 CLI 或请求模型。
import React from 'react';
import { createRoot } from 'react-dom/client';
import { ChatPanel, type ChatController } from '@/modules/chat/ChatPanel';
import { ToastProvider } from '@/components/ui';
import { installDesignPreview } from '@/smoke/design-preview';
import { AppProvider } from '@/store/app';
import { installScrollbarReveal } from '@/components/scrollbar';
import * as api from '@/api';
import '@/theme/tokens.css';
import '@/theme/base.css';
import '@/modules/workbench/workbench.css';
await installDesignPreview(); installScrollbarReveal();
const host = window.__TAURI_INTERNALS__!, original = host.invoke.bind(host);
const seed = await api.chatSessionCreate({ runner: 'cli', cliId: 'claude' });
const session = { ...seed, runner: 'cli', cliId: 'claude', draft: '', messageCount: 0 };
const blank = { ...session, id: `${seed.id}-blank`, title: '新会话' };
let controller: ChatController | null = null;
let busy = false, stage = 0, accepted = 0, generation = 0;
let emit: (event: any) => void = () => {};
let rows: api.ChatMessage[] = [];
const add = (role: string, content: string, meta: object = {}) => {
  const id = `fixture-${generation}-${rows.length}`;
  rows.push({ id, sessionId: seed.id, role: role as api.ChatMessage['role'], content, createdAt: Date.now(), metaJson: JSON.stringify(meta), refsJson: null, gitContextJson: null });
  return id;
};
const use = (id: string, cli: string) => {
  const inputJson = JSON.stringify({ cli, task: '示例任务', taskName: `任务 ${id}` });
  add('tool_use', 'codex_spawn_agent', { toolId: id, input: inputJson });
  emit({ type: 'toolUse', toolId: id, name: 'codex_spawn_agent', inputJson });
};
const result = (id: string, failed: boolean, agentId?: string) => {
  const content = JSON.stringify({ status: failed ? 'failed' : 'completed', cli: 'codex', agentId, error: failed ? '当前调度入口未启动该 CLI' : null });
  add('tool_result', content, { toolId: id, isError: failed });
  emit({ type: 'toolResult', toolId: id, content, isError: failed });
};
host.invoke = async (command, args: any = {}, options) => {
  if (command === 'chat_sessions_page') return { items: [session], total: 1, hasMore: false, nextCursor: null };
  if (command === 'chat_session_create') return blank;
  if (command === 'chat_session_get') return args.id === blank.id || args.sessionId === blank.id ? blank : session;
  if (command === 'chat_messages') return args.sessionId === blank.id ? [] : structuredClone(rows);
  if (command === 'chat_status') return args.sessionId === blank.id ? false : busy;
  if (command === 'chat_running_sessions') return busy ? [seed.id] : [];
  if (command === 'chat_session_stats') return { schema: 'dsh.session-stats.snapshot.v1', rule: 'dsh', source: 'unknown', sessionId: args.sessionId,
    observedTurns: 0, unobservedTurns: args.sessionId === blank.id ? 0 : accepted, complete: false, scope: 'unknown', acceptedRounds: args.sessionId === blank.id ? 0 : accepted,
    rounds: null, steps: null, modelMs: null, ttftMs: null, tps: null };
  if (command === 'chat_stop' || command === 'chat_abort') { busy = false; return null; }
  if (command === 'chat_session_update') return null;
  if (command === 'chat_send') {
    busy = true; stage = 0; accepted++; generation++;
    const id = typeof args.channel === 'string' ? Number(args.channel.split(':')[1]) : args.channel.id;
    let index = 0;
    emit = message => (host as any).runCallback(id, { index: index++, message });
    const userId = add('user', args.payload.content);
    emit({ type: 'turnAccepted', userMessageId: userId });
    return null;
  }
  return original(command, args, options);
};
const fixtures = {
  controller: () => controller,
  next: () => {
    stage++;
    if (stage === 1) {
      emit({ type: 'generationStep', id: 's1', phase: 'start' });
      for (const [id, cli] of [['one', 'codex'], ['two', 'claude'], ['three', 'grok']]) use(id, cli);
    } else if (stage === 2) {
      emit({ type: 'thinking', delta: '已开始执行核对。' });
      result('one', false, 'child'); result('two', true); result('three', true);
      emit({ type: 'subagent', id: 'codex-native:child', parentToolCallId: 'one', cli: 'codex', task: '示例任务', taskName: '任务 one', status: 'running' });
    } else if (stage === 3) {
      emit({ type: 'generationStep', id: 's1', phase: 'end', modelMs: 1000 });
      emit({ type: 'generationStep', id: 's2', phase: 'start' });
      emit({ type: 'subagent', id: 'codex-native:child', parentToolCallId: 'one', cli: 'codex', task: '示例任务', status: 'running', tokens: 480 });
    } else if (stage === 4) {
      emit({ type: 'generationStep', id: 's2', phase: 'end', modelMs: 1000 });
      emit({ type: 'subagent', id: 'codex-native:child', parentToolCallId: 'one', cli: 'codex', task: '示例任务', status: 'done', tokens: 640, output: '完成核对' });
      add('assistant', '完成核对。'); emit({ type: 'delta', delta: '完成核对。' }); busy = false; emit({ type: 'done' });
    }
  },
  long: () => { for (let i = 0; i < 18; i++) use(`extra-${i}`, 'codex'); },
  late: () => emit({ type: 'subagent', id: 'codex-native:child', parentToolCallId: 'one', cli: 'codex', task: '', status: 'running' }),
};
(window as any).__b041 = fixtures;
const sidebar = new URLSearchParams(location.search).get('sidebar') === '1';
createRoot(document.getElementById('root')!).render(<AppProvider><ToastProvider><div className={sidebar ? undefined : 'wb-conv'} style={{ height: '100vh', marginLeft: sidebar ? 'auto' : 0, width: sidebar ? 'min(520px,100vw)' : '100%' }}><ChatPanel className="wb-chat-panel" variant={sidebar ? undefined : 'workbench'} width={sidebar ? 520 : undefined} height="100%" onController={next => { controller = next; }} /></div></ToastProvider></AppProvider>);
