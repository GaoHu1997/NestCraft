import { useEffect, useId, useRef, useState } from 'react';
import { getAutoStatus, type KnowledgeAutoStatus } from '../../api/knowledge-performance';
import { entityQuery, type EntityEdge, type EntityEvidence, type EntityGraphData, type EntityNode } from '../../api/knowledge-entities';
import { EntityGalaxyScene } from './EntityGalaxyScene';
import './entity-knowledge-graph.css';

export interface EntityKnowledgeGraphProps {
  libraryId: string;
  noteId?: string | null;
  visible?: boolean;
  revision?: string | number;
  onOpen?: (noteId: string, path: string, evidence?: EntityEvidence) => void;
}

const stateText = {
  empty: '暂无知识图谱。',
  loading: '正在读取知识图谱…',
  building: '正在建立知识图谱…',
  error: '暂时无法读取知识图谱。',
  denied: '当前无权查看知识图谱。',
};
const originName = { structure: '本地结构', 'explicit-link': '显式引用', model: '模型候选，待核验', similarity: '语义相近，非事实' };
const isDenied = (error: unknown) => String(error).includes('KB_ACCESS_DENIED');
const isLocalNode = (node: EntityNode) => ['目录', '文档', '章节'].includes(node.kind);

async function readOverview(libraryId: string, isActive: () => boolean) {
  for (let attempt = 0; ; attempt++) {
    try {
      return (await entityQuery(libraryId, { kind: 'overview' })).graph;
    } catch (error) {
      const retryable = /KB_ENTITY_BUSY|KB_ENTITY_GENERATION_CHANGED/.test(String(error));
      if (!isActive() || !retryable || attempt >= 4) throw error;
      await new Promise(resolve => setTimeout(resolve, 120 * (attempt + 1)));
      if (!isActive()) throw error;
    }
  }
}

export function EntityKnowledgeGraph(props: EntityKnowledgeGraphProps) {
  // A library change drops the previous graph, status, focus and saved camera together.
  return <LibraryGalaxy key={props.libraryId} {...props} />;
}

function LibraryGalaxy({ libraryId, visible = true, revision, onOpen }: EntityKnowledgeGraphProps) {
  const [graph, setGraph] = useState<EntityGraphData | null>(null);
  const [auto, setAuto] = useState<KnowledgeAutoStatus | null>(null);
  const [readError, setReadError] = useState<'error' | 'denied' | null>(null);
  const [pending, setPending] = useState(true);
  const [refresh, setRefresh] = useState(0);
  const [selection, setSelection] = useState<{ node: string; edge?: string } | null>(null);
  const knownGeneration = useRef(0);
  const requestedGeneration = useRef(0);
  const returnFocus = useRef<HTMLElement | null>(null);
  const host = useRef<HTMLElement>(null);
  const closeButton = useRef<HTMLButtonElement>(null);
  const detailsBody = useRef<HTMLDivElement>(null);
  const titleId = useId();

  useEffect(() => {
    if (!visible) return;
    let alive = true;
    let timer: ReturnType<typeof setTimeout>;
    async function poll() {
      let delay = 3000;
      try {
        const status = await getAutoStatus(libraryId);
        if (!alive) return;
        if (status.libraryId === libraryId) {
          setAuto(status);
          delay = ['queued', 'running'].includes(status.state) ? 1000 : 4000;
          const generation = status.entityGeneration;
          if (generation && generation === status.activeGeneration && generation !== knownGeneration.current && generation !== requestedGeneration.current) {
            requestedGeneration.current = generation;
            setRefresh(value => value + 1);
          }
        }
      } catch (error) {
        if (!alive) return;
        setAuto(null);
        if (isDenied(error)) {
          setGraph(null);
          setSelection(null);
          setReadError('denied');
        }
      }
      if (alive) timer = setTimeout(poll, delay);
    }
    void poll();
    return () => { alive = false; clearTimeout(timer); };
  }, [libraryId, visible]);

  useEffect(() => {
    if (!visible) return;
    let alive = true;
    setReadError(null);
    setPending(true);
    void readOverview(libraryId, () => alive).then(next => {
      if (!alive) return;
      knownGeneration.current = next.generation;
      setGraph(next);
      setSelection(current => {
        if (!current || !next.nodes.some(node => node.id === current.node)) return null;
        if (current.edge && !next.edges.some(edge => edge.id === current.edge)) return { node: current.node };
        return current;
      });
    }).catch(error => {
      if (!alive) return;
      requestedGeneration.current = 0;
      setReadError(isDenied(error) ? 'denied' : 'error');
      // Never keep a previously displayed library graph on an access failure.
      if (isDenied(error)) {
        setGraph(null);
        setSelection(null);
      }
    }).finally(() => { if (alive) setPending(false); });
    return () => { alive = false; };
  }, [libraryId, visible, revision, refresh]);

  function openNode(node: string, trigger: HTMLElement) {
    returnFocus.current = trigger;
    setSelection({ node });
  }

  function closeDetails() {
    setSelection(null);
    const trigger = returnFocus.current;
    requestAnimationFrame(() => {
      const visibleTrigger = trigger?.isConnected && !trigger.hidden && getComputedStyle(trigger).display !== 'none';
      (visibleTrigger ? trigger : host.current?.querySelector('canvas'))?.focus({ preventScroll: true });
    });
  }

  useEffect(() => {
    if (!selection) return;
    if (detailsBody.current) detailsBody.current.scrollTop = 0;
    closeButton.current?.focus({ preventScroll: true });
  }, [selection]);

  const allowed = readError !== 'denied';
  const syncing = allowed && (auto?.state === 'running' || auto?.state === 'queued');
  const sceneGraph = allowed && graph?.nodes.length ? graph : null;
  const selectedNode = sceneGraph?.nodes.find(node => node.id === selection?.node);
  const selectedEdge = selectedNode && sceneGraph?.edges.find(edge => edge.id === selection?.edge);
  const state = sceneGraph ? null : readError ?? (syncing && !graph?.generation ? 'building' : pending ? 'loading' : graph?.status === 'not-built' ? 'building' : 'empty');

  return <section ref={host} className="entity-knowledge-graph" aria-label="知识图谱画布"
    onKeyDown={event => { if (event.key === 'Escape' && selectedNode) { event.stopPropagation(); closeDetails(); } }}>
    {sceneGraph && <EntityGalaxyScene libraryId={libraryId} graph={sceneGraph} visible={visible} selected={selectedNode?.id} onNode={openNode} />}
    {syncing && <div className="ekg-sync" role="status">自动同步中</div>}
    {state && <div className="ekg-state" role={state === 'error' || state === 'denied' ? 'alert' : 'status'}>
      <p>{stateText[state]}</p>
      {state === 'error' && <button type="button" className="btn sm" onClick={() => setRefresh(value => value + 1)}>重试</button>}
    </div>}
    {selectedNode && sceneGraph && <aside className="ekg-details" aria-labelledby={titleId}>
      <header><h2 id={titleId}>{selectedEdge ? '关系依据' : selectedNode.label}</h2><button ref={closeButton} className="btn sm" type="button" aria-label="关闭节点详情" onClick={closeDetails}>×</button></header>
      <div ref={detailsBody} className="ekg-detail-body" tabIndex={0} aria-label="节点详情内容">
        {selectedEdge ? <RelationDetails edge={selectedEdge} graph={sceneGraph} onBack={() => setSelection({ node: selectedNode.id })} onOpen={onOpen} /> :
          <NodeDetails node={selectedNode} graph={sceneGraph} onRelation={edge => setSelection({ node: selectedNode.id, edge })} onOpen={onOpen} />}
      </div>
    </aside>}
  </section>;
}

function relationLabel(edge: EntityEdge, nodes: Map<string, EntityNode>) {
  const source = nodes.get(edge.source)?.label ?? '';
  const target = nodes.get(edge.target)?.label ?? '';
  return `${source} ${edge.predicate} ${edge.directed === false ? '↔' : '→'} ${target}`;
}

function NodeDetails({ node, graph, onRelation, onOpen }: { node: EntityNode; graph: EntityGraphData; onRelation: (edge: string) => void; onOpen: EntityKnowledgeGraphProps['onOpen'] }) {
  const nodes = new Map(graph.nodes.map(item => [item.id, item]));
  const related = graph.edges.filter(edge => edge.source === node.id || edge.target === node.id);
  const neighbors = new Set(related.map(edge => edge.source === node.id ? edge.target : edge.source).filter(id => id !== node.id));
  const evidence = related.flatMap(edge => edge.evidence).find(item => item.noteId === node.noteId && item.status !== 'stale');
  const path = evidence?.relativeUri || (isLocalNode(node) && node.noteId ? node.qualifier : '');

  return <>
    <p>{node.kind} · {neighbors.size} 个相邻节点</p>
    {(path || node.qualifier) && <p>{path || node.qualifier}</p>}
    {graph.status === 'stale' && <p>正在使用上一版本的图谱，来源待核验。</p>}
    <h3>关联节点</h3>
    {related.length ? <ul>{related.map(edge => <li key={edge.id}>
      <button className="ekg-relation" type="button" onClick={() => onRelation(edge.id)}>{relationLabel(edge, nodes)}</button>
    </li>)}</ul> : <p>当前图中没有相邻节点。</p>}
    {onOpen && node.noteId && path && <button className="btn sm ekg-source" type="button" onClick={() => onOpen(node.noteId, path)}>打开来源文档</button>}
  </>;
}

function RelationDetails({ edge, graph, onBack, onOpen }: { edge: EntityEdge; graph: EntityGraphData; onBack: () => void; onOpen: EntityKnowledgeGraphProps['onOpen'] }) {
  const nodes = new Map(graph.nodes.map(item => [item.id, item]));
  return <>
    <p><b>{relationLabel(edge, nodes)}</b></p>
    <p>{originName[edge.origin ?? 'model']}</p>
    {edge.evidence.map((item, i) => <article key={`${item.noteId}:${item.chunkId}:${i}`}>
      <p>{item.relativeUri}{item.heading ? ` › ${item.heading}` : ''}</p>
      {item.status === 'stale' ? <p>来源已过期</p> : <>
        {item.quote && <blockquote>{item.quote}</blockquote>}
        {onOpen && <button className="btn sm ekg-source" type="button" onClick={() => {
          const locate = item.kind !== 'path' && item.kind !== 'vector' && Boolean(item.quote);
          onOpen(item.noteId, item.relativeUri, locate ? item : undefined);
        }}>{item.kind !== 'path' && item.kind !== 'vector' && item.quote ? '查看原文位置' : '打开来源文档'}</button>}
      </>}
    </article>)}
    <button className="btn sm ekg-source" type="button" onClick={onBack}>返回节点详情</button>
  </>;
}
