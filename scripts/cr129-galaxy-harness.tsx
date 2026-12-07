import React, { useState } from 'react';
import { createRoot } from 'react-dom/client';
import { mockIPC } from '@tauri-apps/api/mocks';
import { EntityKnowledgeGraph } from '../src/modules/knowledge/EntityKnowledgeGraph';
import { installScrollbarReveal } from '../src/components/scrollbar';
import type { EntityEdge, EntityGraphData } from '../src/api/knowledge-entities';
import type { KnowledgeAutoStatus } from '../src/api/knowledge-performance';
import '../src/theme/tokens.css';
import '../src/theme/base.css';

const groups = [
  ['知识库', '技术架构', '知识图谱', 'AI 授权', '全文索引', '自动同步', '检索工具', '原文定位', '派生知识', '本地目录', '实体证据', '发布版本', '权限校验'],
  ['产品计划', '本周目标', '排期与分工', '需求验证', '迭代范围', '需求来源', '项目角色', '交付安排', '用户场景', '里程碑'],
  ['发布检查', '发布前检查', '版本记录', '构建验证', '运行环境', '差异检查', '发布条件', '恢复预案', '操作记录', '交付清单'],
  ['验收清单', '需求核对', '正常流程', '异常场景', '可用性', '布局检查', '权限回归', '主题检查', '节点查看', '同步状态'],
];
const nodes: EntityGraphData['nodes'] = [];
const edges: EntityEdge[] = [];
const addEdge = (source: string, target: string) => {
  edges.push({ id: `${source}-${target}`, predicate: '关联', source, target, origin: 'structure', directed: true, evidence: [] });
};
for (const [groupId, group] of groups.entries()) {
  const rootId = `g${groupId}-0`;
  group.forEach((label, index) => {
    const id = `g${groupId}-${index}`;
    nodes.push({ id, label, kind: index ? '章节' : groupId ? '文档' : '目录', qualifier: `${group[0]}.md`, noteId: `n${groupId}` });
    if (index) addEdge(rootId, id);
    if (index > 3 && (index - 1) % 3) addEdge(`g${groupId}-${index - 2}`, id);
  });
  if (groupId) addEdge('g0-0', rootId);
}
let state: 'ready' | 'running' | 'empty' | 'building' | 'denied' | 'error' = 'ready';
let generation = 1;
let queries: string[] = [];
let opened: { noteId: string; path: string } | null = null;
const requestedDelay = Number(new URLSearchParams(location.search).get('read-delay') || 0);
mockIPC(async (command, args) => {
  const libraryId = (args as { libraryId: string }).libraryId;
  if (command === 'kb_auto_status') {
    if (state === 'denied') throw Error('KB_ACCESS_DENIED');
    return { libraryId, state: ['running', 'building'].includes(state) ? 'running' : 'ready', entityGeneration: state === 'building' ? null : generation, activeGeneration: state === 'building' ? null : generation } satisfies Partial<KnowledgeAutoStatus>;
  }
  if (command === 'kb_entities_query') {
    if (requestedDelay) await new Promise(resolve => setTimeout(resolve, requestedDelay));
    queries.push(libraryId);
    if (state === 'denied') throw Error('KB_ACCESS_DENIED');
    if (state === 'error') throw Error('KB_ENTITY_GRAPH');
    const hasNodes = state !== 'empty' && state !== 'building';
    return { graph: { sourceRevision: String(generation), generation: state === 'building' ? 0 : generation, status: state === 'building' ? 'not-built' : state === 'empty' ? 'empty' : 'ready', nodes: hasNodes ? nodes.map((node, index) => libraryId === '第二库' && !index ? { ...node, label: '第二库图谱' } : node) : [], edges: hasNodes ? edges : [], message: '', truncated: false } satisfies EntityGraphData };
  }
  throw Error(`未预期的夹具命令 ${command}`);
});
installScrollbarReveal();

function Harness() {
  const [revision, setRevision] = useState(0);
  const [library, setLibrary] = useState('第一库');
  Object.assign(window, { graphFixture: {
    setState(value: typeof state, refresh = true) { state = value; if (refresh) setRevision(current => current + 1); },
    publish() { state = 'ready'; generation++; },
    setLibrary,
    queries: () => [...queries],
    opened: () => opened,
  } });
  return <main style={{ width: '100%', height: '100dvh' }}>
    <EntityKnowledgeGraph libraryId={library} revision={revision} onOpen={(noteId, path) => { opened = { noteId, path }; }} />
  </main>;
}
createRoot(document.getElementById('root')!).render(<Harness />);
