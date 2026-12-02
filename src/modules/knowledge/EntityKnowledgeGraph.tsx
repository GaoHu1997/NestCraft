import React, { useEffect, useMemo, useRef, useState } from 'react';
import { modelCandidates, type ModelCandidate } from '../../api';
import { getAutoStatus, type KnowledgeAutoStatus } from '../../api/knowledge-performance';
import { entityConfigGet, entityConfigSave, entityQuery, type EntityConfig, type EntityEvidence, type EntityGraphData, type EntityNode, type EntityOrigin, type EntityQuery, type EntityQueryResult } from '../../api/knowledge-entities';
import { KnowledgeGraph } from './KnowledgeGraph';
import { EntityGalaxyScene, entityKindColor } from './EntityGalaxyScene';
import './entity-knowledge-graph.css';

export interface EntityKnowledgeGraphProps {
  libraryId: string;
  noteId?: string | null;
  visible?: boolean;
  revision?: string | number;
  onOpen?: (noteId: string, path: string, evidence?: EntityEvidence) => void;
}
const defaultConfig: EntityConfig = { strategy: 'local', providerId: '', modelId: '', protocol: 'openai', sendBodyConsent: false, inputCharBudget: 100000, outputTokenBudget: 16000, maxRequests: 16 };
const modelKey = (m: Pick<ModelCandidate, 'providerId' | 'modelId' | 'protocol'>) => JSON.stringify([m.providerId, m.modelId, m.protocol]);
const unhighlighted: string[] = [];
const originName = (origin?: EntityOrigin) => ({ structure: '本地结构 · 确定性规则', 'explicit-link': '显式引用 · 确定性解析', model: '正文模型抽取 · 待核验', similarity: '语义相近 · 无方向／非事实' }[origin ?? 'model']);
const isLocalNode = (node: EntityNode) => ['目录', '文档', '章节'].includes(node.kind);
const queryWithRetry = async (libraryId: string, query: EntityQuery, active: () => boolean) => {
  for (let attempt = 0; ; attempt++) {
    try { return await entityQuery(libraryId, query); }
    catch (error) {
      if (!active() || attempt >= 4 || !String(error).includes('KB_ENTITY_BUSY')) throw error;
      await new Promise(resolve => setTimeout(resolve, 120 * (attempt + 1)));
      if (!active()) throw error;
    }
  }
};

/** UI-CR111-v3. All content is escaped React text. Shared scroll activity driver
 * preserves gutters and form drafts; no local hover/scrollbar override. */
export function EntityKnowledgeGraph({ libraryId, noteId, visible = true, revision, onOpen }: EntityKnowledgeGraphProps) {
  const [view, setView] = useState<'entities' | 'documents'>('entities');
  const [lastResult, setResult] = useState<{ libraryId: string; revision: typeof revision; value: EntityQueryResult } | null>(null);
  const [pathOutcome, setPathOutcome] = useState<EntityQueryResult | null>(null);
  // Same-publication queries keep the scene mounted while the response is in
  // flight. A different library/revision must never render this result.
  const result = lastResult?.libraryId === libraryId && lastResult.revision === revision ? lastResult.value : null;
  const publishedIdentity = useRef('');
  const data = result?.graph ?? null;
  const [query, setQuery] = useState<EntityQuery>({ kind: 'overview' });
  const [direction, setDirection] = useState<'in' | 'out' | 'both'>('both');
  const [predicate, setPredicate] = useState('');
  const [origin, setOrigin] = useState<EntityOrigin | ''>('');
  const [includeSimilarity, setIncludeSimilarity] = useState(false);
  const [autoRotate, setAutoRotate] = useState(false);
  const [selectedNode, setSelectedNode] = useState<string | null>(null);
  const [knownNodes, setKnownNodes] = useState<Map<string, EntityNode>>(new Map());
  const [search, setSearch] = useState('');
  const [searchResults, setSearchResults] = useState<EntityNode[]>([]);
  const [searchMessage, setSearchMessage] = useState('');
  const [pathStart, setPathStart] = useState('');
  const [pathEnd, setPathEnd] = useState('');
  const [fit, setFit] = useState(0);
  const fitOnResult = useRef(false);
  const [error, setError] = useState('');
  const [loading, setLoading] = useState(true);
  const [selected, setSelected] = useState<string | null>(null);
  const [reload, setReload] = useState(0);
  const [showConfig, setShowConfig] = useState(false);
  const [config, setConfig] = useState<EntityConfig>(defaultConfig);
  const [models, setModels] = useState<ModelCandidate[]>([]);
  const [configState, setConfigState] = useState<'loading' | 'ready' | 'saving' | 'error'>('loading');
  const [configMessage, setConfigMessage] = useState('');
  const [auto, setAuto] = useState<KnowledgeAutoStatus | null>(null);
  const autoIdentity = useRef('');
  const identity = useRef(libraryId); identity.current = libraryId;
  useEffect(() => { fitOnResult.current = false; setView('entities'); setSelected(null); setSelectedNode(null); setShowConfig(false); setResult(null); setPathOutcome(null); setConfig(defaultConfig); setConfigMessage(''); setQuery({ kind: 'overview' }); setKnownNodes(new Map()); setSearch(''); setSearchResults([]); setPathStart(''); setPathEnd(''); setOrigin(''); setIncludeSimilarity(false); setAutoRotate(false); setPredicate(''); setDirection('both'); publishedIdentity.current = ''; autoIdentity.current = ''; setAuto(null); }, [libraryId]);
  useEffect(() => {
    if (!visible) return;
    let alive = true;
    let timer: ReturnType<typeof setTimeout> | undefined;
    const load = async () => {
      try {
        const next = await getAutoStatus(libraryId);
        if (!alive) return;
        setAuto(next);
        const identity = `${next.activeGeneration ?? 0}:${next.entityGeneration ?? 0}:${next.state}`;
        if (next.state === 'ready' && next.activeGeneration && next.entityGeneration === next.activeGeneration && autoIdentity.current !== identity) {
          autoIdentity.current = identity;
          setReload(value => value + 1);
        }
        timer = setTimeout(load, next.state === 'queued' || next.state === 'running' ? 1_000 : 4_000);
      } catch {
        if (alive) timer = setTimeout(load, 3_000);
      }
    };
    void load();
    return () => { alive = false; if (timer) clearTimeout(timer); };
  }, [libraryId, visible]);
  useEffect(() => {
    if (!visible) return;
    let alive = true; setLoading(true); setError(''); setPathOutcome(null);
    queryWithRetry(libraryId, { ...query, origin, includeSimilarity }, () => alive).then(value => { if (alive) {
      const nextIdentity = JSON.stringify([libraryId, value.graph.generation, value.graph.sourceRevision]);
      const changed = publishedIdentity.current !== nextIdentity; publishedIdentity.current = nextIdentity;
      if (value.scope === 'path') setPathOutcome(value);
      if (value.scope === 'path' && !value.found && !changed && result && result.graph.status === value.graph.status) {
        // An empty path is a result for the selected pair, not an empty graph.
        // Keep the preceding authorized view and its own scope/coverage.
        fitOnResult.current = false;
        return;
      }
      if (fitOnResult.current) { fitOnResult.current = false; setFit(n => n + 1); }
      setResult({ libraryId, revision, value }); setSelected(id => !changed && value.graph.edges.some(e => e.id === id) ? id : null);
      setKnownNodes(previous => new Map([...(changed ? [] : previous), ...value.graph.nodes.map(n => [n.id, n] as const)]));
      setSelectedNode(id => !changed && value.graph.nodes.some(n => n.id === id) ? id : value.graph.nodes[0]?.id ?? null);
      setPathStart(id => !changed && id || value.graph.nodes[0]?.id || ''); setPathEnd(id => !changed && id || value.graph.nodes[value.graph.nodes.length - 1]?.id || '');
    } })
      .catch(e => { if (alive) { if (String(e).includes('KB_ENTITY_GENERATION_CHANGED')) { setQuery({ kind: 'overview' }); setKnownNodes(new Map()); setSelected(null); setPathStart(''); setPathEnd(''); } else setError(String(e)); setResult(null); } }).finally(() => { if (alive) setLoading(false); });
    return () => { alive = false; };
  }, [libraryId, visible, revision, reload, query, origin, includeSimilarity]);
  useEffect(() => {
    if (!visible || !search.trim() || !data) { setSearchResults([]); setSearchMessage(''); return; }
    let alive = true; setSearchMessage('正在检索实体…');
    const timer = setTimeout(() => { queryWithRetry(libraryId, { kind: 'search', search, expectedGeneration: data.generation, expectedRevision: data.sourceRevision, nodeLimit: 100, origin, includeSimilarity }, () => alive).then(value => { if (alive) { setSearchResults(value.graph.nodes); setKnownNodes(previous => new Map([...previous, ...value.graph.nodes.map(n => [n.id, n] as const)])); setSearchMessage(value.graph.nodes.length ? `找到${value.matchedNodes}个实体${value.graph.truncated ? '，显示前100个' : ''}` : '没有匹配实体'); } }).catch(e => { if (alive) { setSearchResults([]); setSearchMessage(String(e)); } }); }, 200);
    return () => { alive = false; clearTimeout(timer); };
  }, [libraryId, visible, search, data?.generation, data?.sourceRevision, revision, origin, includeSimilarity]);
  useEffect(() => {
    if (!visible || !showConfig) return;
    let alive = true; setConfigState('loading'); setConfigMessage('');
    Promise.all([entityConfigGet(libraryId), modelCandidates().catch(() => [] as ModelCandidate[])]).then(([saved, candidates]) => {
      if (alive) { setConfig(saved); setModels(candidates); setConfigState('ready'); }
    }).catch(e => { if (alive) { setConfigState('error'); setConfigMessage(String(e)); } });
    return () => { alive = false; };
  }, [libraryId, visible, showConfig]);

  const edge = data?.edges.find(e => e.id === selected);
  const label = (id: string) => knownNodes.get(id)?.label ?? id;
  const selectedEntity = selectedNode ? knownNodes.get(selectedNode) : null;
  const types = useMemo(() => [...new Set(data?.nodes.map(n => n.kind))], [data]);
  const queryIdentity = () => ({ expectedGeneration: data?.generation, expectedRevision: data?.sourceRevision });
  const currentPath = data && pathOutcome && pathOutcome.graph.generation === data.generation && pathOutcome.graph.sourceRevision === data.sourceRevision ? pathOutcome : null;
  const focus = (id: string, depth = 1, nextDirection = direction) => { setSelectedNode(id); setSelected(null); fitOnResult.current = true; setQuery({ kind: 'neighborhood', center: id, direction: nextDirection, depth, predicate, ...queryIdentity() }); };
  const saveConfig = async (event: React.FormEvent<HTMLFormElement>) => {
    event.preventDefault(); if (configState !== 'ready') return;
    const requestedLibrary = libraryId; setConfigState('saving'); setConfigMessage('');
    try {
      await entityConfigSave(requestedLibrary, config);
      if (identity.current !== requestedLibrary) return;
      setConfigState('ready'); setConfigMessage('构建设置已保存；系统会自动同步，无需手动更新。'); setReload(n => n + 1);
    } catch (e) { if (identity.current === requestedLibrary) { setConfigState('ready'); setConfigMessage(`保存失败，已保留配置草稿：${String(e)}`); } }
  };
  const chooseModel = (key: string) => { const chosen = models.find(m => modelKey(m) === key); setConfig(c => ({ ...c, providerId: chosen?.providerId ?? '', modelId: chosen?.modelId ?? '', protocol: chosen?.protocol ?? 'openai', sendBodyConsent: false })); };

  return <section className="entity-knowledge-graph" aria-label="知识图谱">
    <div className="ekg-view-tabs" role="tablist" aria-label="图谱内容">
      <button type="button" role="tab" aria-selected={view === 'entities'} onClick={() => setView('entities')}>关系探索</button>
      <button type="button" role="tab" aria-selected={view === 'documents'} onClick={() => setView('documents')}>文档引用</button>
    </div>
    {view === 'documents' ? <KnowledgeGraph libraryId={libraryId} noteId={noteId} mode="all" workspace onOpen={onOpen} /> : <div className="ekg-detail">
      <div className="ekg-kicker">管理 / 知识图谱</div><h1>知识图谱</h1>
      <p>先用本地结构和显式引用探索知识；需要正文事实时，再选择模型增强。</p>
      <div className="ekg-banner"><b>本地关系 · 无需模型</b>　结构与显式引用可追溯；正文模型增强可选，候选待核验。BGE 只用于语义相近，不抽取事实谓词。</div>
      {auto && (auto.state === 'queued' || auto.state === 'running') && <div className="ekg-banner" role="status"><b>自动同步中</b>　{auto.phase === 'entities' ? '正在构建实体关系与三维图谱' : auto.phase === 'links' ? '正在解析文档引用' : '正在扫描并更新知识版本'}；无需手动更新。</div>}
      {auto?.state === 'failed' && <div className="ekg-banner" role="status"><b>自动同步等待重试</b>　系统会按退避自动重试并保留上一有效版本。{auto.lastError}</div>}
      {auto?.modelState === 'retrying' && <div className="ekg-banner" role="status"><b>本地图谱已可用，模型增强等待自动重试</b>　{auto.modelError}{auto.modelRetryAt ? ` 预计 ${new Date(auto.modelRetryAt).toLocaleTimeString()} 再次尝试。` : ''}</div>}
      {auto?.modelState === 'paused' && <div className="ekg-banner" role="status"><b>模型增强已暂停</b>　未同意发送正文，保留本地结构与引用图。</div>}
      {auto?.modelState === 'unavailable' && <div className="ekg-banner" role="status"><b>本地图谱已可用</b>　模型增强当前不可用；请检查模型配置、预算或输出格式。</div>}
      <div className="ekg-actions">
        <button type="button" className="btn" aria-expanded={showConfig} onClick={() => setShowConfig(s => !s)}>关系构建设置</button>
      </div>
      {showConfig && <form className="ekg-config" aria-label="关系构建设置" onSubmit={saveConfig}>
        <h2>关系构建设置</h2><p>目录、文档、章节与显式引用由本地规则解析，不是自然语言事实抽取。模型增强兼容本机小型文本模型。</p>
        {configState === 'loading' ? <p role="status">正在读取模型配置…</p> : configState === 'error' ? <div role="alert"><p>{configMessage}</p><button type="button" className="btn" onClick={() => { setShowConfig(false); }}>关闭后重新打开</button></div> : <>
          <label className="ekg-model-field">构建方式<select className="select" disabled={configState === 'saving'} value={config.strategy ?? (config.providerId || config.modelId ? 'model-enhanced' : 'local')} onChange={e => setConfig(c => ({ ...c, strategy: e.target.value as 'local' | 'model-enhanced' }))}><option value="local">本地关系（默认，无模型调用）</option><option value="model-enhanced">本地关系 + 正文模型增强</option></select></label>
          {config.strategy === 'model-enhanced' && <>
          <label className="ekg-model-field">抽取模型<select className="select" required disabled={configState === 'saving'} value={models.some(m => modelKey(m) === modelKey(config)) ? modelKey(config) : ''} onChange={e => chooseModel(e.target.value)}>
            <option value="">{models.length ? '请选择模型' : '暂无可用文本模型，请先在设置中配置供应商'}</option>
            {models.map(m => <option key={modelKey(m)} value={modelKey(m)}>{m.providerName} / {m.displayName || m.modelId} / {m.protocol}</option>)}
          </select></label>
          <div className="ekg-budget-fields">
            <label>每轮正文字数上限<input className="input" type="number" min={1} max={2000000} required disabled={configState === 'saving'} value={config.inputCharBudget} onChange={e => setConfig(c => ({ ...c, inputCharBudget: e.target.valueAsNumber }))} /></label>
            <label>每轮输出 token 上限<input className="input" type="number" min={256} max={262144} required disabled={configState === 'saving'} value={config.outputTokenBudget} onChange={e => setConfig(c => ({ ...c, outputTokenBudget: e.target.valueAsNumber }))} /></label>
            <label>每轮最多请求数<input className="input" type="number" min={1} max={128} required disabled={configState === 'saving'} value={config.maxRequests} onChange={e => setConfig(c => ({ ...c, maxRequests: e.target.valueAsNumber }))} /></label>
          </div>
          <p className="ekg-config-hint">本地结构与显式引用始终自动构建。模型增强超出预算或服务失败时，本轮已生成的本地图谱照常发布，不会被模型问题拖垮；系统不会连发付费重试。实际费用按所选服务价格收取，输出 token 按请求分配。取消勾选并保存可撤回正文发送同意。</p>
          <label className="ekg-consent"><input type="checkbox" disabled={configState === 'saving'} checked={config.sendBodyConsent} onChange={e => setConfig(c => ({ ...c, sendBodyConsent: e.target.checked }))} /><span>同意将本知识库参与索引的正文片段发送至所选供应商端点，仅用于实体关系抽取。</span></label>
          </>}
          <div className="ekg-actions"><button className="btn primary" type="submit" disabled={configState === 'saving' || (config.strategy === 'model-enhanced' && !models.length)}>{configState === 'saving' ? '正在保存…' : '保存构建设置'}</button><button className="btn" type="button" disabled={configState === 'saving'} onClick={() => setShowConfig(false)}>取消</button></div>
          <p role="status">{configMessage}</p>
        </>}
      </form>}
      {!result && loading ? <div className="ekg-empty" role="status"><h2>正在读取实体关系…</h2></div> : error ? <div className="ekg-empty" role="alert"><h2>实体关系读取失败</h2><p>{error}</p><button className="btn" onClick={() => setReload(n => n + 1)}>重试</button></div> : data && result && <>
        {data.status === 'stale' && <div className="ekg-banner" role="status">{data.message}</div>}
        {data.status === 'empty' ? <div className="ekg-empty"><h2>知识库尚无可展示的正文文档</h2><p>添加可解析正文后系统会自动建图。无需配置模型；未解析格式不冒充已覆盖。</p></div> : !data.generation ? <div className="ekg-empty"><h2>{auto?.state === 'queued' || auto?.state === 'running' ? '正在自动建立知识图谱' : auto?.state === 'failed' ? '自动同步等待重试' : '知识图谱准备中'}</h2><p>{data.message}</p></div> : <div className="ekg-galaxy-detail" aria-busy={loading}>
          <h2>关系空间</h2><p className="ekg-revision">当前代际 {data.generation} · {data.nodes.length} / {result.totalNodes} 个节点 · {data.edges.length} / {result.totalEdges} 条关系 · 来源分类与依据可追溯</p>
          <div className="ekg-galaxy-toolbar">
            <input className="input" type="search" value={search} onChange={e => setSearch(e.target.value)} placeholder="搜索文档、章节或实体" aria-label="搜索图谱实体" maxLength={200}/>
            <select className="select" value={direction} aria-label="展开方向" onChange={e => { const d = e.target.value as 'in' | 'out' | 'both'; setDirection(d); if (selectedNode) focus(selectedNode, query.depth ?? 1, d); }}><option value="both">双向关系</option><option value="out">出向关系</option><option value="in">入向关系</option></select>
            <select className="select" value={predicate} aria-label="关系类型" onChange={e => { setPredicate(e.target.value); setQuery(q => ({ ...q, predicate: e.target.value, ...queryIdentity() })); }}><option value="">全部关系类型</option>{result.predicates.map(p => <option key={p}>{p}</option>)}</select>
            <select className="select" value={origin} aria-label="关系来源" onChange={e => { setOrigin(e.target.value as EntityOrigin | ''); setQuery({ kind: 'overview' }); }}><option value="">全部关系来源</option><option value="structure">本地结构</option><option value="explicit-link">显式引用</option><option value="model">模型候选</option><option value="similarity">语义相近（非事实）</option></select>
            <button className="btn" disabled={!selectedNode} onClick={() => selectedNode && focus(selectedNode, Math.min(5, query.kind === 'neighborhood' ? (query.depth ?? 1) + 1 : 1))}>展开一层</button>
            <button className="btn" onClick={() => { fitOnResult.current = true; setQuery({ kind: 'overview', predicate }); setSearch(''); }}>全库总览</button>
            <button className="btn" onClick={() => setFit(n => n + 1)}>适应视图</button>
            <button className="btn" aria-pressed={autoRotate} onClick={() => setAutoRotate(value => !value)}>{autoRotate ? '停止旋转' : '自动旋转'}</button>
          </div>
          <div className="ekg-similarity"><label><input type="checkbox" checked={includeSimilarity} onChange={e => { setIncludeSimilarity(e.target.checked); setQuery({ kind: 'overview' }); }} />显示已有向量的语义相近</label><p className="ekg-muted">{data.similarity?.message || '此代未包含已存向量相近信息。无新鲜向量不触发新推理、下载或索引任务。'} 无方向／非事实，阈值是筛选参数，不是准确率。</p></div>
          {searchMessage && <p className="ekg-muted" role="status">{searchMessage}</p>}
          <div className="ekg-node-list" aria-label={search.trim() ? '实体搜索结果' : '当前范围实体清单'}>{(search.trim() ? searchResults : data.nodes).map(n => <button className="btn sm" type="button" key={n.id} aria-pressed={selectedNode === n.id} onClick={() => focus(n.id)}>{n.label} · {n.kind}</button>)}</div>
          <div className="ekg-path"><span>关系路径</span><select className="select" aria-label="路径起点" value={pathStart} onChange={e => setPathStart(e.target.value)}><option value="">选择起点</option>{[...knownNodes.values()].map(n => <option key={n.id} value={n.id}>{n.label} · {n.kind}</option>)}</select><span>→</span><select className="select" aria-label="路径终点" value={pathEnd} onChange={e => setPathEnd(e.target.value)}><option value="">选择终点</option>{[...knownNodes.values()].map(n => <option key={n.id} value={n.id}>{n.label} · {n.kind}</option>)}</select><button className="btn" disabled={!pathStart || !pathEnd} onClick={() => { fitOnResult.current = true; setQuery({ kind: 'path', start: pathStart, end: pathEnd, predicate, ...queryIdentity() }); }}>查找有向路径</button><span role="status">{currentPath ? currentPath.found ? `${currentPath.pathEdges.length} 跳 · ${currentPath.pathNodes.map(label).join(' → ')}` : currentPath.budgetExhausted ? '遍历预算耗尽，无法判断有向路径是否存在' : '当前筛选与发布代际中未发现有向路径' : ''}</span></div>
          <p className="ekg-muted">有向路径仅表示连接，不代表因果或传递事实；无向相近边不参与路径。</p>
          <div className="ekg-galaxy-layout"><div>
            {visible && <EntityGalaxyScene libraryId={libraryId} graph={data} selected={selectedNode} pathEdges={currentPath?.found ? currentPath.pathEdges : unhighlighted} fit={fit} autoRotate={autoRotate} onNode={id => { setSelectedNode(id); setSelected(null); }} onEdge={id => setSelected(id)}/>}
            <div className="ekg-legend">{types.map(kind => <span key={kind}><i style={{ background: entityKindColor(kind) }}/>{kind}</span>)}<span>节点越大连接越多</span><span>有向细线的小三角指向目标</span><span>相近虚线无箭头／非事实</span><span>黄色表示查询路径</span></div>
            <p className="ekg-muted">{result.coverage}{data.truncated && ' 实体搜索和有向路径仍查询完整发布图。'}</p><p className="ekg-muted">{result.scope === 'neighborhood' ? `以所选实体为中心 · 深度 ${result.depth}` : result.scope === 'path' ? '关系路径查询' : '全库查询'}；原件未参与本轮解析的范围不在此图中，画面没有连线不代表不存在关系。</p>
          </div><aside className="ekg-galaxy-inspector" aria-label="节点与关系证据">
            {edge ? <><h2>关系依据</h2><p><b>{label(edge.source)} — {edge.predicate} {edge.directed === false ? '↔' : '→'} {label(edge.target)}</b></p><p className="ekg-muted">{originName(edge.origin)}{edge.score != null && ` · 余弦 ${edge.score.toFixed(3)} ≥ 0.82`}</p>{edge.evidence.map((e, i) => <article key={`${e.chunkId}-${i}`}><p className="ekg-muted">{e.status === 'stale' ? '来源过期' : originName(edge.origin)}<br/>原文版本 {data.generation} · 规则 {e.ruleVersion}</p>{e.quote && <blockquote>{e.quote}</blockquote>}<p>{e.relativeUri}{e.heading ? ` › ${e.heading}` : ''}</p><button type="button" className="btn" disabled={!onOpen} onClick={() => onOpen?.(e.noteId, e.relativeUri, e.kind === 'vector' || e.kind === 'path' ? undefined : e)}>{e.kind === 'vector' || e.kind === 'path' ? '打开来源文件' : '查看原文位置'}</button><details><summary>来源与规则信息</summary>{e.modelId && <p>模型：{e.providerId ? e.providerId + ' / ' : ''}{e.modelId}</p>}<p>文件ID：{e.noteId}；片段：{e.chunkId}</p>{e.kind !== 'path' && e.kind !== 'vector' && <p>片段内引用字节区间：{e.quoteStartByte}–{e.quoteEndByte}</p>}<p>来源修订：{e.sourceRevision}；原件指纹：{e.sourceHash}</p><p>{edge.origin === 'model' ? '模型候选待核验；逐字原句真实不等于谓词正确。' : edge.origin === 'similarity' ? '已有向量相近，不是事实或置信概率；双端来源必须有效，不参与有向路径。' : '本地确定性结构／显式引用，不代表正文语义事实。'} 来源定位能力按当前格式提供。</p></details></article>)}</> : <><h2>{selectedEntity?.label ?? '选择节点或关系'}</h2>{selectedEntity && <><p>{selectedEntity.kind} · 当前范围入向 {data.edges.filter(e => e.directed !== false && e.target === selectedEntity.id).length} · 出向 {data.edges.filter(e => e.directed !== false && e.source === selectedEntity.id).length}</p><p className="ekg-muted">{isLocalNode(selectedEntity) ? '本地结构信息 · 不冒充正文事实' : '模型抽取候选 · 待核验'}<br/>{selectedEntity.qualifier}<br/>原文版本 {data.generation}</p><h2>关联关系</h2>{data.edges.filter(e => e.source === selectedEntity.id || e.target === selectedEntity.id).map(e => <button className="btn sm" type="button" key={e.id} onClick={() => setSelected(e.id)}>{label(e.source)} — {e.predicate} {e.directed === false ? '↔' : '→'} {label(e.target)}</button>)}<p className="ekg-muted">点击关系查看对应依据。同名不代表同一实体；计数只覆盖当前查询范围。</p></>}</>}
          </aside></div>
          <div className="ekg-relations" aria-label="抽取关系清单">{data.edges.map(e => <button type="button" key={e.id} aria-pressed={edge?.id === e.id} onClick={() => setSelected(e.id)}>{label(e.source)} <span>{e.predicate} {e.directed === false ? '↔' : '→'}</span> {label(e.target)}</button>)}</div>
          {!data.nodes.length && <p role="status">{result.scope === 'path' ? '当前查询没有可展示的路径；可恢复全库总览。' : data.message}</p>}
        </div>}
      </>}
    </div>}
  </section>;
}
