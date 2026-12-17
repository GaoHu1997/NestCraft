import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { createPortal } from 'react-dom';
import * as api from '@/api';
import type { ModelCandidate, ModelDifficultyTier, ModelRouteSimulationRequest, ModelRouteSimulationResult, ModelRouteTierPool, ModelRoutingStrategy } from '@/api';
import { useToast } from '@/components/ui';
import { allMembers, identity, newRoute, newRule, normalizeRoute, PRESETS, RULE_TYPES, STRATEGIES, TIERS, TIER_META, validateDraft, type RouteDraft } from './routing-cr161';

// UI-CR161-v1. Native inputs retain identity while editing. UI-SCROLL-001 is driven
// by the shared scroll listener (700ms); this component never redraws on scroll.
type ModelRow = ModelCandidate & { valid: boolean };
type DrawerTab = 'tiers' | 'rules' | 'simulator';
const EFFORTS = ['', 'off', 'minimal', 'low', 'medium', 'high', 'xhigh', 'max'];
const sampleInputs = [
  { label: '低难 · 概念问答', prompt: '什么是 HTTP 429 状态码？用两句话解释一下怎么避免触发。', estimatedTokens: 480, hasImage: false, hasTools: false, recentToolErrors: 0 },
  { label: '中难 · 编写组件与测试', prompt: '请帮我用 TypeScript 写一个带防抖和取消信号的 fetch 封装函数，并补充 3 条边界单元测试。', estimatedTokens: 4200, hasImage: false, hasTools: true, recentToolErrors: 0 },
  { label: '高难 · 并发死锁排障', prompt: '线上 Rust SQLite 连接池在知识库后台索引与供应商保存并发时出现 SQLITE_BUSY_SNAPSHOT 死锁。请分步骤进行根因分析：1. 对比 DEFERRED 与 IMMEDIATE 事务锁升级路径；2. 给出零数据丢失的重构架构方案与回归验证用例。```rust\nlet tx = conn.transaction()?;\n```', estimatedTokens: 18500, hasImage: false, hasTools: true, recentToolErrors: 0 },
  { label: '规则命中 · 工具连错+长上下文', prompt: '继续修复刚才失败的集成测试并核对全仓 12 个依赖模块的调用链。', estimatedTokens: 72000, hasImage: true, hasTools: true, recentToolErrors: 2 },
];
const shortStrategy = (id: string) => STRATEGIES.find(s => s.id === id)?.short || id;

function Toggle({ checked, label, disabled, onClick }: { checked: boolean; label: string; disabled?: boolean; onClick: () => void }) {
  return <button type="button" className="switch" role="switch" aria-checked={checked} aria-label={label} disabled={disabled} onClick={onClick} />;
}

function PoolEditor({ pool, models, speeds, scope, limit, disabled, onChange }: {
  pool: ModelRouteTierPool; models: ModelRow[]; speeds: Map<string, api.ModelRouteSpeed>; scope: string; limit: number; disabled: boolean; onChange: (pool: ModelRouteTierPool) => void;
}) {
  const [choice, setChoice] = useState('');
  const available = models.filter(m => !pool.members.some(x => identity(x) === identity(m)));
  const byId = new Map(models.map(m => [identity(m), m]));
  const move = (index: number, offset: number) => {
    const members = [...pool.members]; const to = index + offset;
    if (to < 0 || to >= members.length) return;
    [members[index], members[to]] = [members[to], members[index]]; onChange({ ...pool, members });
  };
  const totalWeight = pool.members.reduce((n, m) => n + (m.weight || 100), 0);
  return <>
    <div className="add-model-row"><select className="select sm" aria-label={`${scope}选择已配置模型`} value={choice} disabled={disabled || pool.members.length >= limit} onChange={e => setChoice(e.target.value)}>
      <option value="">选择模型管理中已配置的文本模型…</option>{available.map(m => <option key={identity(m)} value={identity(m)} disabled={!m.valid}>{m.providerName} · {m.displayName}（{m.protocol.toUpperCase()} · {m.contextWindow ? `${Math.round(m.contextWindow / 1000)}K` : '窗口未知'}）{m.valid ? '' : ' [不可用]'}</option>)}
    </select><button className="btn sm" type="button" disabled={disabled || !choice || pool.members.length >= limit} onClick={() => {
      const model = available.find(m => identity(m) === choice && m.valid); if (!model) return;
      onChange({ ...pool, members: [...pool.members, { providerId: model.providerId, modelId: model.modelId, weight: 50 }] }); setChoice('');
    }}>＋ 添加</button></div>
    <div className="member-list" role="list" aria-label={`${scope}模型成员`}>
      {pool.members.map((member, index) => {
        const model = byId.get(identity(member)); const speed = speeds.get(identity(member)); const fresh = speed && Date.now() - speed.measuredAt < 600000;
        return <div className="member-row" role="listitem" key={identity(member)}><span className="member-idx">{index + 1}</span>
          <div className="member-info"><b title={model ? `${model.providerName} · ${model.displayName}` : member.modelId}>{model ? `${model.providerName} · ${model.displayName}` : member.modelId}</b><small>{model?.valid ? <><span>{model.protocol.toUpperCase()}</span><span>{model.contextWindow ? `${Math.round(model.contextWindow / 1000)}K 窗口` : '窗口未知'}</span><span>{fresh ? `${speed.tokensPerSecond.toFixed(1)} tok/s` : '流速未知'}</span>{model.vision && <span>视觉</span>}</> : <span className="bad">已失效，请检查模型管理</span>}</small></div>
          {pool.strategy === 'weight' && <label className="weight-box">权重<input className="input weight-input" type="number" min={1} max={100} step={1} value={member.weight ?? 100} aria-label={`${scope}成员 ${index + 1} 权重`} disabled={disabled} onChange={e => onChange({ ...pool, members: pool.members.map((m, i) => i === index ? { ...m, weight: Number(e.target.value) } : m) })} /><span className="mono">{totalWeight > 0 ? Math.round((member.weight || 100) / totalWeight * 100) : 0}%</span></label>}
          <div className="member-ops"><button type="button" className="icon-btn" disabled={disabled || index === 0} aria-label={`上移${scope}模型 ${index + 1}`} onClick={() => move(index, -1)}>↑</button><button type="button" className="icon-btn" disabled={disabled || index === pool.members.length - 1} aria-label={`下移${scope}模型 ${index + 1}`} onClick={() => move(index, 1)}>↓</button><button type="button" className="icon-btn danger" disabled={disabled} aria-label={`移除${scope}模型 ${index + 1}`} onClick={() => onChange({ ...pool, members: pool.members.filter((_, i) => i !== index) })}>×</button></div>
        </div>;
      })}
      {!pool.members.length && <div className="member-empty">尚未添加模型；从上方下拉选择一个已配置的文本模型加入。</div>}
    </div>
  </>;
}

function Simulation({ draft }: { draft: RouteDraft }) {
  const [input, setInput] = useState({ ...sampleInputs[2], protocol: 'openai' as 'openai' | 'anthropic' | 'any' });
  const [result, setResult] = useState<ModelRouteSimulationResult | null>(null);
  const [error, setError] = useState(''); const [loading, setLoading] = useState(false);
  useEffect(() => {
    let valid = true; setResult(null); setError(''); setLoading(true);
    const timer = window.setTimeout(() => {
      const request: ModelRouteSimulationRequest = { groupDraft: draft, ...input, protocol: input.protocol === 'any' ? null : input.protocol };
      api.modelRoutingSimulate(request).then(next => { if (valid) setResult(next); }).catch(e => { if (valid) setError(String(e)); }).finally(() => { if (valid) setLoading(false); });
    }, 220);
    return () => { valid = false; window.clearTimeout(timer); };
  }, [draft, input]);
  const evaluation = result?.evaluation;
  return <><section className="sec-block"><div className="sec-head"><h4>模拟任务输入（完全离线，不发起上游请求）</h4><span>一键切换典型样例或自由输入</span></div>
    <div className="sim-presets">{sampleInputs.map(sample => <button className="sim-chip" type="button" key={sample.label} onClick={() => setInput({ ...sample, protocol: input.protocol })}>{sample.label}</button>)}</div>
    <label className="field"><span>模拟提示词</span><textarea className="textarea" aria-label="模拟提示词" value={input.prompt} onChange={e => setInput({ ...input, prompt: e.target.value })} /></label>
    <div className="sim-signals"><label className="field"><span>估算上下文长度（tokens）</span><input className="input sm mono" type="number" min={0} step={500} aria-label="估算上下文长度" value={input.estimatedTokens} onChange={e => setInput({ ...input, estimatedTokens: Math.max(0, Number(e.target.value)) })} /></label>
      <label className="field"><span>模拟客户端协议</span><select className="select sm" aria-label="模拟客户端协议" value={input.protocol} onChange={e => setInput({ ...input, protocol: e.target.value as typeof input.protocol })}><option value="any">不限协议（平台双协议）</option><option value="openai">OpenAI（Codex / Grok）</option><option value="anthropic">Anthropic（Claude CLI）</option></select></label>
      <label className="sig-toggle"><span>包含图片附件（校验视觉能力）</span><input type="checkbox" checked={input.hasImage} onChange={e => setInput({ ...input, hasImage: e.target.checked })} /></label><label className="sig-toggle"><span>包含工具调用（Agent 模式）</span><input type="checkbox" checked={input.hasTools} onChange={e => setInput({ ...input, hasTools: e.target.checked })} /></label>
      <label className="field"><span>近期工具连续失败次数</span><input className="input sm mono" type="number" min={0} max={10} aria-label="近期工具连续失败次数" value={input.recentToolErrors} onChange={e => setInput({ ...input, recentToolErrors: Math.max(0, Number(e.target.value)) })} /></label></div>
  </section>
  {loading && <p className="routing-note" role="status">正在本地试算…</p>}{error && <div className="route-alert-banner" role="alert"><span>无法完成试算：{error}。请先完成组名与模型池配置。</span></div>}
  {result && <section className="sim-result" aria-label="路由试算决策轨迹"><div className="sim-result-head"><div className="sim-verdict">{result.tier ? <span className={`tier-tag ${result.tier}`}>判定：{TIER_META[result.tier].label}</span> : <span className="mode-badge flat">基础负载池</span>}<b>{result.selected ? `${result.selected.providerName} · ${result.selected.displayName}` : '无可用候选模型（将显式报错）'}</b></div><span className="sim-conf">{evaluation?.matchedRuleId ? '条件规则直达' : evaluation ? `置信度 ${Math.round(evaluation.confidence * 100)}%` : shortStrategy(result.strategy)}</span></div>
    <div className="sim-result-body">{evaluation && <><div className={`trace-step ${evaluation.matchedRuleId ? 'hit' : ''}`}><h5>第 1 步 · 条件覆写规则检查</h5><p>{evaluation.matchedRuleId ? `命中规则「${evaluation.matchedRuleName}」，短路定向至 ${TIER_META[evaluation.tier].label}档。` : `已按序检查 ${draft.rules.filter(r => r.enabled).length} 条启用规则，均未触发，进入本地多维难度评分。`}</p></div>
      <div className={`trace-step ${!evaluation.matchedRuleId ? 'hit' : ''}`}><h5>第 2 步 · 本地多维评分（综合得分 <span className="mono">{evaluation.totalScore}</span> · 分界 {evaluation.lowToMedium} / {evaluation.mediumToHigh}）</h5><p>{evaluation.ambiguousFallback ? `置信度 ${Math.round(evaluation.confidence * 100)}% 低于阈值 ${Math.round(evaluation.confidenceThreshold * 100)}%，已安全回落至模糊默认档（${TIER_META[evaluation.tier].label}）。` : `判定为 ${TIER_META[evaluation.tier].label}档（档内策略：${shortStrategy(result.strategy)}${result.defaultEffort ? ` · 建议思考 ${result.defaultEffort}` : ''}）。`}</p><div className="dim-bars">{evaluation.dims.map(dim => <div className="dim-item" key={dim.id}><div className="dim-item-top"><span>{dim.label}</span><span className="mono">{dim.contribution >= 0 ? '+' : ''}{dim.contribution}</span></div><div className="dim-track"><div className={`dim-fill ${dim.raw < 0 ? 'neg' : ''}`} style={{ width: `${Math.min(100, Math.round(Math.abs(dim.raw) * 100))}%` }} /></div></div>)}</div></div></>}
      <div className="trace-step hit"><h5>第 {evaluation ? '3' : '1'} 步 · 候选过滤与故障回退链</h5>{result.holdNotice && <p>{result.holdNotice}</p>}<div className="chain-list">{result.chain.map((c, i) => <span className="chain-pair" key={`${identity(c)}:${c.protocol}`}><span className="chain-arrow">{i ? '→' : ''}</span><span className={`chain-node ${i === 0 ? 'primary' : ''}`}>{i ? `备选 ${i} · ` : '首选 · '}{c.displayName}<small>({c.sourceTag})</small></span></span>)}{!result.chain.length && <span className="chain-node skipped">没有通过协议/窗口/能力校验的模型，请求将明确报错并保留草稿</span>}</div>{result.skipped.length > 0 && <p className="routing-warning">已跳过 {result.skipped.length} 个不满足硬约束的成员：{result.skipped.map(s => `${s.label}（${s.reason}）`).join('；')}</p>}</div>
    </div></section>}
  </>;
}

export function SettingsModelRouting() {
  const toast = useToast(); const root = useRef<HTMLDivElement>(null); const drawer = useRef<HTMLElement>(null); const returnFocus = useRef<HTMLElement | null>(null);
  const alive = useRef(true); const sequence = useRef(0); const lock = useRef(false);
  const closingApproved = useRef(false);
  const [groups, setGroups] = useState<RouteDraft[]>([]); const [models, setModels] = useState<ModelRow[]>([]); const [speeds, setSpeeds] = useState<api.ModelRouteSpeed[]>([]);
  const [loading, setLoading] = useState(true); const [readError, setReadError] = useState(''); const [operationError, setOperationError] = useState(''); const [busy, setBusy] = useState(false);
  const [filter, setFilter] = useState<'all' | 'tiered' | 'flat'>('all'); const [search, setSearch] = useState('');
  const [draft, setDraft] = useState<RouteDraft | null>(null); const [dirty, setDirty] = useState(false); const [tab, setTab] = useState<DrawerTab>('tiers'); const [tier, setTier] = useState<ModelDifficultyTier>('high');
  const [confirm, setConfirm] = useState<{ title: string; message: string; ok: string; action: () => void } | null>(null);
  const [host, setHost] = useState<HTMLElement | null>(null); const [head, setHead] = useState<Element | null>(null); const [visible, setVisible] = useState(false); const [headHeight, setHeadHeight] = useState(60);
  const load = useCallback(async () => {
    const serial = ++sequence.current; setLoading(true); setReadError('');
    try {
      const [config, candidates, providers, samples] = await Promise.all([api.modelRoutingList(), api.modelCandidates(), api.providerList(), api.modelRoutingSpeeds()]);
      if (!alive.current || serial !== sequence.current) return;
      const real = candidates.filter(c => c.providerId !== '__route_groups__');
      setModels(providers.flatMap(p => p.models.filter(m => m.text && !m.imageGen).map(m => {
        const candidate = real.find(c => c.providerId === p.id && c.modelId === m.modelId);
        return { ...m, ...candidate, providerId: p.id, providerName: p.name, protocol: candidate?.protocol || p.protocol, modelRowId: m.id, valid: !!candidate };
      })));
      setGroups(config.groups.map(normalizeRoute)); setSpeeds(samples);
    } catch (e) { if (alive.current && serial === sequence.current) setReadError(String(e)); }
    finally { if (alive.current && serial === sequence.current) setLoading(false); }
  }, []);
  useEffect(() => {
    alive.current = true; void load(); const changed = () => { void load(); }; window.addEventListener('app:settings-changed', changed);
    return () => { alive.current = false; sequence.current++; window.removeEventListener('app:settings-changed', changed); };
  }, [load]);
  useEffect(() => {
    const body = root.current?.closest<HTMLElement>('.set-body'); if (!body) return;
    setHost(body); const header = body.querySelector('.set-head'); setHead(header);
    const resize = new ResizeObserver(() => setHeadHeight(header?.getBoundingClientRect().height || 60));
    if (header) resize.observe(header);
    const sync = () => setVisible(!root.current?.closest('[hidden]'));
    sync(); const observer = new MutationObserver(sync); observer.observe(body, { subtree: true, attributes: true, attributeFilter: ['hidden'] });
    return () => { observer.disconnect(); resize.disconnect(); };
  }, []);
  const modelById = useMemo(() => new Map(models.map(m => [identity(m), m])), [models]);
  const speedById = useMemo(() => new Map(speeds.map(s => [identity(s), s])), [speeds]);
  const close = useCallback((force = false) => {
    if (lock.current) return;
    const finish = () => { setDraft(null); setDirty(false); setOperationError(''); returnFocus.current?.focus({ preventScroll: true }); };
    if (!force && dirty) setConfirm({ title: '放弃未保存的改动？', message: '当前路由组规则尚未保存，关闭将丢失本轮编辑草稿。', ok: '放弃并关闭', action: finish }); else finish();
  }, [dirty]);
  useEffect(() => {
    const dialog = root.current?.closest<HTMLDialogElement>('dialog');
    if (!dialog || !draft || !dirty || !visible) return;
    const guard = (event: Event) => {
      if (closingApproved.current) return;
      const closeButton = event.target instanceof Element ? event.target.closest<HTMLButtonElement>('.set-close') : null;
      const outside = event instanceof MouseEvent && event.type === 'mousedown' && event.target === dialog && (() => {
        const rect = dialog.getBoundingClientRect();
        return event.clientX < rect.left || event.clientX > rect.right || event.clientY < rect.top || event.clientY > rect.bottom;
      })();
      if (!closeButton && !outside) return;
      event.preventDefault(); event.stopImmediatePropagation();
      if (lock.current) return;
      setConfirm({ title: '放弃未保存的改动？', message: '当前路由组规则尚未保存，关闭设置将丢失本轮编辑草稿。', ok: '放弃并关闭', action: () => {
        closingApproved.current = true;
        if (closeButton) closeButton.click(); else dialog.dispatchEvent(new Event('cancel', { bubbles: false, cancelable: true }));
        closingApproved.current = false;
      } });
    };
    dialog.addEventListener('click', guard, true); dialog.addEventListener('mousedown', guard, true);
    return () => { dialog.removeEventListener('click', guard, true); dialog.removeEventListener('mousedown', guard, true); };
  }, [!!draft, dirty, visible]);
  useEffect(() => {
    if (!draft || !visible) return;
    drawer.current?.querySelector<HTMLElement>('button')?.focus({ preventScroll: true });
  }, [!!draft, visible]);
  useEffect(() => {
    if (!draft || !visible) return;
    const element = drawer.current;
    const key = (e: KeyboardEvent) => {
      if (e.key === 'Escape') { e.preventDefault(); e.stopImmediatePropagation(); if (confirm) setConfirm(null); else close(); }
      if (e.key === 'Tab' && element && !confirm) {
        const controls = [...element.querySelectorAll<HTMLElement>('button:not(:disabled), input:not(:disabled), select:not(:disabled), textarea:not(:disabled), summary')].filter(x => x.getClientRects().length);
        const first = controls[0], last = controls[controls.length - 1];
        if (e.shiftKey && document.activeElement === first) { e.preventDefault(); last?.focus(); } else if (!e.shiftKey && document.activeElement === last) { e.preventDefault(); first?.focus(); }
      }
    };
    document.addEventListener('keydown', key, true); return () => document.removeEventListener('keydown', key, true);
  }, [!!draft, visible, confirm, close]);
  const update = (change: (d: RouteDraft) => RouteDraft) => { if (lock.current) return; setDraft(d => d ? change(d) : d); setDirty(true); setOperationError(''); };
  const begin = (group?: RouteDraft, drawerTab: DrawerTab = 'tiers', selectedTier: ModelDifficultyTier = 'high') => {
    if (lock.current || readError) return;
    returnFocus.current = document.activeElement as HTMLElement;
    setDraft(group ? structuredClone(group) : newRoute()); setDirty(false); setOperationError(''); setTab(drawerTab); setTier(selectedTier);
  };
  const mutate = async (work: () => Promise<api.ModelRouteConfig>, success: () => void) => {
    if (lock.current) return; lock.current = true; setBusy(true); setOperationError(''); sequence.current++;
    try { const config = await work(); if (!alive.current) return; setGroups(config.groups.map(normalizeRoute)); setLoading(false); success(); window.dispatchEvent(new CustomEvent('app:settings-changed', { detail: { routing: true } })); }
    catch (e) { if (alive.current) setOperationError(`操作失败，草稿已保留：${String(e)}`); }
    finally { lock.current = false; if (alive.current) setBusy(false); }
  };
  const save = () => {
    if (!draft) return; const error = validateDraft(draft, groups); if (error) { setOperationError(error); return; }
    void mutate(() => api.modelRoutingSave({ ...draft, name: draft.name.trim() }), () => { setDraft(null); setDirty(false); toast('路由组已保存'); returnFocus.current?.focus({ preventScroll: true }); });
  };
  const changeMode = (mode: 'tiered' | 'flat') => update(d => {
    const next = { ...d, mode, tiers: { ...d.tiers } };
    if (mode === 'tiered' && !d.tiers.medium.members.length && d.members.length) next.tiers.medium = { ...d.tiers.medium, members: [...d.members] };
    if (mode === 'flat' && !d.members.length) next.members = [...(d.tiers.medium.members.length ? d.tiers.medium.members : d.tiers.high.members)];
    if (mode === 'flat' && tab === 'rules') setTab('tiers'); return next;
  });
  const poolChange = (t: ModelDifficultyTier, pool: ModelRouteTierPool) => update(d => ({ ...d, tiers: { ...d.tiers, [t]: pool } }));
  const visibleGroups = groups.filter(g => (filter === 'all' || g.mode === filter) && [g.name, g.description, ...g.rules.map(r => r.name), ...allMembers(g).map(m => { const model = modelById.get(identity(m)); return model ? `${model.providerName} ${model.displayName}` : m.modelId; })].join(' ').toLowerCase().includes(search.trim().toLowerCase()));

  const tiersPanel = draft && <>
    <section className="sec-block"><div className="sec-head"><h4>基本信息与路由模式</h4><span>组名将显示在会话模型选择器的「路由组」中</span></div><div className="form-grid-2"><label className="field"><span>路由组名称 *</span><input className="input sm" aria-label="路由组名称" value={draft.name} maxLength={80} disabled={busy} onChange={e => update(d => ({ ...d, name: e.target.value }))} placeholder="例如：日常编码智能路由" /></label><label className="field"><span>说明（可选）</span><input className="input sm" aria-label="路由组说明" maxLength={120} disabled={busy} value={draft.description} onChange={e => update(d => ({ ...d, description: e.target.value }))} placeholder="简述该路由组的适用场景" /></label></div>
      <div className="mode-picker" role="radiogroup" aria-label="路由模式">{(['tiered', 'flat'] as const).map(mode => <button className={`mode-opt ${draft.mode === mode ? 'active' : ''}`} type="button" role="radio" aria-checked={draft.mode === mode} disabled={busy} key={mode} onClick={() => changeMode(mode)}><b>{mode === 'tiered' ? '按任务难度分层（推荐）' : '基础负载池（CR-118）'}<span>{mode === 'tiered' ? '高 / 中 / 低' : '单池'}</span></b><span>{mode === 'tiered' ? '按复杂度自动把简单/常规/复杂任务分发到对应模型池，支持条件规则覆写与防抖。' : '所有请求共享一个模型池，按顺序 / 轮流 / 流速 / 权重直接分发与故障切换。'}</span></button>)}</div>
    </section>
    {draft.mode === 'flat' ? <section className="sec-block"><div className="sec-head"><h4>基础负载模型池</h4><span>{draft.members.length} 个成员</span></div><label className="field"><span>池内负载策略</span><select className="select sm" aria-label="池内负载策略" disabled={busy} value={draft.strategy} onChange={e => update(d => ({ ...d, strategy: e.target.value as ModelRoutingStrategy }))}>{STRATEGIES.map(s => <option key={s.id} value={s.id}>{s.label}</option>)}</select><small>{STRATEGIES.find(s => s.id === draft.strategy)?.desc}</small></label><PoolEditor scope="基础池" limit={32} disabled={busy} models={models} speeds={speedById} pool={{ strategy: draft.strategy, defaultEffort: '', members: draft.members }} onChange={pool => update(d => ({ ...d, members: pool.members }))} /></section> : <>
      <section className="sec-block"><div className="sec-head"><h4>高 / 中 / 低三档模型池</h4><span>点击切换难度档，各档独立配置模型与负载策略</span></div><div className="tier-switcher" role="tablist" aria-label="选择要编辑的难度档位">{TIERS.map(t => <button type="button" className={`tier-sw-btn ${t} ${tier === t ? 'active' : ''}`} role="tab" aria-selected={tier === t} key={t} onClick={() => setTier(t)}><span className="sw-top"><span className={`tier-tag ${t}`}>{TIER_META[t].short}</span><span className="sw-cnt">{draft.tiers[t].members.length} 模型 · {shortStrategy(draft.tiers[t].strategy)}</span></span><span className="sw-hint">{TIER_META[t].hint}</span></button>)}</div>
        <div className={`tier-pool-box ${tier}`}><div className="form-grid-2"><label className="field"><span>{TIER_META[tier].label}档内负载策略</span><select className="select sm" aria-label={`${TIER_META[tier].label}负载策略`} value={draft.tiers[tier].strategy} disabled={busy} onChange={e => poolChange(tier, { ...draft.tiers[tier], strategy: e.target.value as ModelRoutingStrategy })}>{STRATEGIES.map(s => <option key={s.id} value={s.id}>{s.label}</option>)}</select><small>{STRATEGIES.find(s => s.id === draft.tiers[tier].strategy)?.desc}</small></label><label className="field"><span>默认思考强度建议</span><select className="select sm" aria-label={`${TIER_META[tier].label}思考强度`} value={draft.tiers[tier].defaultEffort} disabled={busy} onChange={e => poolChange(tier, { ...draft.tiers[tier], defaultEffort: e.target.value })}>{EFFORTS.map(e => <option key={e} value={e}>{e || '跟随会话'}</option>)}</select><small>会话未手选思考档时应用，不覆盖用户显式手选。</small></label></div><PoolEditor key={tier} scope={TIER_META[tier].label} limit={16} disabled={busy} models={models} speeds={speedById} pool={draft.tiers[tier]} onChange={pool => poolChange(tier, pool)} /></div>
      </section><section className="sec-block"><div className="sec-head"><h4>跨档回退与全局兜底</h4><span>仅在首个输出前触发自动切换</span></div>{(['escalateOnExhausted', 'allowDowngrade'] as const).map((key, i) => <div className="policy-row" key={key}><div><b>{i ? '高档全不可用时允许降档保可用（高 → 中）' : '本档全不可用时向上升档（低 → 中 → 高）'}</b><span>{i ? '默认关闭，以防高难度任务静默降级；开启后优先保证响应成功率。' : '低档或中档限流/不可用时自动交给更高档位承接，避免任务中断。'}</span></div><Toggle checked={draft.fallbackPolicy[key]} label={i ? '允许高档降级' : '允许向上升档'} disabled={busy} onClick={() => update(d => ({ ...d, fallbackPolicy: { ...d.fallbackPolicy, [key]: !d.fallbackPolicy[key] } }))} /></div>)}<details className="adv-details"><summary><span>全局兜底模型池（可选 · 当前 {draft.fallbackPolicy.fallbackMembers.length} 个）</span><span>▾</span></summary><div className="adv-body"><PoolEditor scope="全局兜底" limit={8} disabled={busy} models={models} speeds={speedById} pool={{ strategy: 'order', defaultEffort: '', members: draft.fallbackPolicy.fallbackMembers }} onChange={pool => update(d => ({ ...d, fallbackPolicy: { ...d.fallbackPolicy, fallbackMembers: pool.members } }))} /></div></details></section>
    </>}
  </>;

  const rulesPanel = draft && <>
    <section className="sec-block"><div className="sec-head"><h4>难度判定灵敏度（本地多维评分 · &lt; 1ms 离线）</h4><span>未命中下方条件规则时生效</span></div><div className="preset-grid" role="radiogroup" aria-label="难度灵敏度预设">{PRESETS.map(p => <button className={`preset-card ${draft.classifier.preset === p.id ? 'active' : ''}`} role="radio" aria-checked={draft.classifier.preset === p.id} type="button" key={p.id} disabled={busy} onClick={() => update(d => ({ ...d, classifier: { ...d.classifier, preset: p.id, lowToMedium: p.low, mediumToHigh: p.high, confidenceThreshold: p.confidence } }))}><b>{p.label}</b><span>{p.desc}</span><span className="preset-range mono">低&lt;{p.low} · 高≥{p.high} · 置信≥{p.confidence}</span></button>)}</div><div className="form-grid-2"><label className="field"><span>置信度不足时的模糊默认档</span><select className="select sm" aria-label="模糊默认档" value={draft.classifier.ambiguousDefaultTier} disabled={busy} onChange={e => update(d => ({ ...d, classifier: { ...d.classifier, ambiguousDefaultTier: e.target.value as ModelDifficultyTier } }))}>{TIERS.map(t => <option value={t} key={t}>{TIER_META[t].label}{t === 'medium' ? '（稳妥推荐）' : ''}</option>)}</select></label><label className="field"><span>升至高难后防抖保持轮次</span><select className="select sm" aria-label="防抖保持轮次" disabled={busy} value={draft.classifier.holdTurnsAfterEscalate} onChange={e => update(d => ({ ...d, classifier: { ...d.classifier, holdTurnsAfterEscalate: Number(e.target.value) } }))}>{[0, 1, 2, 3, 4, 5].map(n => <option key={n} value={n}>{n ? `保持 ${n} 轮${n === 2 ? '（推荐）' : ''}` : '0 轮（关闭防抖）'}</option>)}</select></label></div>
      <details className="adv-details"><summary><span>高级设置：自定义阈值与可选小模型裁判（{draft.classifier.llmJudge.enabled ? '小模型裁判已开启' : '默认离线零费用'}）</span><span>▾</span></summary><div className="adv-body"><div className="form-grid-2">{(['lowToMedium', 'mediumToHigh', 'confidenceThreshold'] as const).map((key, i) => <label className="field" key={key}><span>{['低 → 中分界值', '中 → 高分界值', '置信度门槛'][i]}</span><input className="input sm mono" aria-label={['低中分界值', '中高分界值', '置信度门槛'][i]} type="number" step={.02} min={i === 2 ? .5 : -.5} max={i === 2 ? .95 : 1.5} disabled={busy} value={draft.classifier[key]} onChange={e => update(d => ({ ...d, classifier: { ...d.classifier, preset: 'custom', [key]: Number(e.target.value) } }))} /></label>)}</div><div className="policy-row"><div><b>低置信度时启用轻量小模型裁判（可选）</b><span>仅在本地评分置信度不足时发起短超时分类请求；超时或失败自动回落模糊默认档。</span></div><Toggle checked={draft.classifier.llmJudge.enabled} label="启用小模型裁判" disabled={busy} onClick={() => update(d => ({ ...d, classifier: { ...d.classifier, llmJudge: { ...d.classifier.llmJudge, enabled: !d.classifier.llmJudge.enabled } } }))} /></div>{draft.classifier.llmJudge.enabled && <div className="form-grid-2"><label className="field"><span>裁判小模型</span><select className="select sm" aria-label="选择裁判小模型" disabled={busy} value={draft.classifier.llmJudge.modelId ? identity(draft.classifier.llmJudge) : ''} onChange={e => { const m = models.find(m => identity(m) === e.target.value); update(d => ({ ...d, classifier: { ...d.classifier, llmJudge: { ...d.classifier.llmJudge, providerId: m?.providerId || '', modelId: m?.modelId || '' } } })); }}><option value="">选择快速廉价文本模型…</option>{models.filter(m => m.valid).map(m => <option key={identity(m)} value={identity(m)}>{m.providerName} · {m.displayName}</option>)}</select></label><label className="field"><span>超时保护（毫秒）</span><input className="input sm mono" type="number" aria-label="裁判超时保护" disabled={busy} min={500} max={5000} step={100} value={draft.classifier.llmJudge.timeoutMs} onChange={e => update(d => ({ ...d, classifier: { ...d.classifier, llmJudge: { ...d.classifier.llmJudge, timeoutMs: Number(e.target.value) } } }))} /></label></div>}</div></details>
    </section>
    <section className="sec-block"><div className="sec-head"><h4>条件覆写规则（优先级从上到下，首条命中生效）</h4><button className="btn xs" type="button" disabled={busy || draft.rules.length >= 24} onClick={() => update(d => ({ ...d, rules: [...d.rules, newRule()] }))}>＋ 新增规则</button></div><div className="rule-list">{draft.rules.map((r, index) => {
      const meta = RULE_TYPES.find(t => t.id === r.when.type); const changeRule = (patch: Partial<typeof r>) => update(d => ({ ...d, rules: d.rules.map(x => x.id === r.id ? { ...x, ...patch } : x) }));
      const move = (offset: number) => update(d => { const rules = [...d.rules]; const to = index + offset; [rules[index], rules[to]] = [rules[to], rules[index]]; return { ...d, rules }; });
      return <div className={`rule-card ${r.enabled ? '' : 'off'}`} key={r.id}><div className="rule-card-top"><span className="rule-order">#{index + 1}</span><input className="input sm rule-name-input" aria-label={`规则 ${index + 1} 名称`} value={r.name} disabled={busy} onChange={e => changeRule({ name: e.target.value })} /><Toggle checked={r.enabled} label={`启用规则 ${index + 1}`} disabled={busy} onClick={() => changeRule({ enabled: !r.enabled })} /><button type="button" className="icon-btn" aria-label={`上移规则 ${index + 1}`} disabled={busy || index === 0} onClick={() => move(-1)}>↑</button><button type="button" className="icon-btn" aria-label={`下移规则 ${index + 1}`} disabled={busy || index === draft.rules.length - 1} onClick={() => move(1)}>↓</button><button type="button" className="icon-btn danger" aria-label={`删除规则 ${index + 1}`} disabled={busy} onClick={() => update(d => ({ ...d, rules: d.rules.filter(x => x.id !== r.id) }))}>×</button></div><div className="rule-expr"><select className="select sm" aria-label={`规则 ${index + 1} 条件类型`} value={r.when.type} disabled={busy} onChange={e => { const next = RULE_TYPES.find(t => t.id === e.target.value)!; changeRule({ when: { type: next.id, ...(next.kind === 'number' ? { threshold: next.initial } : next.kind === 'text' ? { value: '' } : {}) } }); }}>{RULE_TYPES.map(t => <option value={t.id} key={t.id}>{t.label}</option>)}</select>{meta?.kind === 'number' ? <input className="input sm mono" type="number" min={1} disabled={busy} value={r.when.threshold ?? 0} aria-label={`规则 ${index + 1} 阈值`} onChange={e => changeRule({ when: { ...r.when, threshold: Number(e.target.value) } })} /> : meta?.kind === 'text' ? <input className="input sm" disabled={busy} value={r.when.value || ''} maxLength={r.when.type === 'regex' ? 256 : 512} placeholder={meta.hint} aria-label={`规则 ${index + 1} 匹配内容`} onChange={e => changeRule({ when: { ...r.when, value: e.target.value } })} /> : <span className="rule-arrow-tag">满足条件即触发</span>}<select className="select sm" disabled={busy} aria-label={`规则 ${index + 1} 目标档位`} value={r.action.tier} onChange={e => changeRule({ action: { ...r.action, tier: e.target.value as ModelDifficultyTier } })}>{[...TIERS].reverse().map(t => <option key={t} value={t}>→ {TIER_META[t].label}档</option>)}</select></div></div>;
    })}{!draft.rules.length && <div className="member-empty">尚未配置条件覆写规则，所有请求将直接由本地难度评分器评估。</div>}</div></section>
  </>;

  return <div className="cr161-routing routing-page" ref={root}>
    {visible && head?.querySelector('.set-head-title') && createPortal(<span className="set-head-sub cr161-route-head-sub">在模型选择器的「路由组」下统一选用，按任务难度（高/中/低）与规则自动负载</span>, head.querySelector('.set-head-title')!)}
    {visible && head && createPortal(<div className="cr161-routing set-head-actions"><button className="btn sm" type="button" disabled={busy || loading || !groups.length || !!readError} onClick={() => begin(groups.find(g => g.mode === 'tiered') || groups[0], 'simulator')}><svg width="13" height="13" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.9" aria-hidden="true"><path d="M5 3 19 12 5 21Z" /></svg>路由试算</button><button className="btn sm primary" type="button" disabled={busy || loading || !!readError || groups.length >= 64} onClick={() => begin()}><svg width="13" height="13" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" aria-hidden="true"><path d="M12 5v14M5 12h14" /></svg>新增路由组</button></div>, head)}
    <div className="route-toolbar"><div className="route-tabs" role="tablist" aria-label="路由组模式筛选">{(['all', 'tiered', 'flat'] as const).map((f, i) => <button className="route-tab" type="button" role="tab" aria-selected={filter === f} key={f} onClick={() => setFilter(f)}>{['全部', '难度分层', '基础负载'][i]}<span className="tab-count">{f === 'all' ? groups.length : groups.filter(g => g.mode === f).length}</span></button>)}</div><div className="route-search-wrap"><svg width="13" height="13" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" aria-hidden="true"><circle cx="11" cy="11" r="8" /><path d="m21 21-4.35-4.35" /></svg><input className="route-search" type="search" aria-label="搜索路由组" placeholder="搜索路由组名称、模型或规则…" value={search} onChange={e => setSearch(e.target.value)} /></div></div>
    <div className="route-scroll"><div className="route-guard-strip"><svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.9" aria-hidden="true"><path d="M12 22s8-4 8-10V5l-8-3-8 3v7c0 6 8 10 8 10z" /><path d="m9 12 2 2 4-4" /></svg><span><b>上下文无损路由：</b>仅在首个输出前自动选型与故障切换，不截断历史；容量不足或协议不兼容的模型自动跳过，不跨协议转换。</span><span className="guard-pill">本地评估 &lt; 1ms · 零额外费用</span></div>
      {loading && <p className="routing-note" role="status">读取模型路由…</p>}{readError && <div className="route-alert-banner" role="alert"><div className="alert-main"><b>无法读取模型路由配置</b><span>{readError}。已阻止覆盖原数据。</span></div><button className="btn sm" type="button" onClick={() => void load()}>重新读取</button></div>}{operationError && !draft && <div className="route-alert-banner" role="alert">{operationError}</div>}
      {!readError && <div className="route-list" role="list" aria-label="模型路由组列表">{visibleGroups.map(g => {
        const members = allMembers(g), invalid = members.filter(m => !modelById.get(identity(m))?.valid).length;
        return <article className={`rgroup-card ${g.enabled ? '' : 'is-disabled'} ${invalid ? 'has-warning' : ''}`} role="listitem" key={g.id} data-group-id={g.id}><div className="rgroup-head"><div className="rgroup-head-main"><div className="rgroup-title-row"><h3 className="rgroup-name">{g.name}</h3><span className={`mode-badge ${g.mode}`}>{g.mode === 'tiered' ? `难度分层 · ${PRESETS.find(p => p.id === g.classifier.preset)?.label || '自定义阈值'}` : `基础负载 · ${shortStrategy(g.strategy)}`}</span>{g.mode === 'tiered' && <><span className="meta-pill">{g.rules.filter(r => r.enabled).length} 条条件规则</span>{g.classifier.holdTurnsAfterEscalate > 0 && <span className="meta-pill">防抖 {g.classifier.holdTurnsAfterEscalate} 轮</span>}</>}{invalid > 0 && <span className="meta-pill warn">⚠ {invalid} 个模型失效</span>}</div><p className="rgroup-desc">{g.description || '在会话模型选择器的「路由组」下选用，自动按规则路由并保持完整上下文。'}</p></div><div className="rgroup-head-ctl"><Toggle checked={g.enabled} label={`启用路由组 ${g.name}`} disabled={busy} onClick={() => void mutate(() => api.modelRoutingSave({ ...g, enabled: !g.enabled }), () => toast(g.enabled ? `已停用「${g.name}」` : `已启用「${g.name}」`))} /></div></div>
          {g.mode === 'tiered' ? <div className="tier-matrix">{TIERS.map(t => { const pool = g.tiers[t], first = pool.members[0], model = first && modelById.get(identity(first)), speed = first && speedById.get(identity(first)), bad = pool.members.filter(m => !modelById.get(identity(m))?.valid).length; return <button className={`tier-lane ${t}`} type="button" key={t} disabled={busy} aria-label={`编辑${g.name}${TIER_META[t].label}模型池`} onClick={() => begin(g, 'tiers', t)}><span className="tier-lane-top"><span className={`tier-tag ${t}`}>{TIER_META[t].label}</span><span className="tier-strat">{shortStrategy(pool.strategy)}{pool.defaultEffort && ` · ${pool.defaultEffort}`}</span></span><span className={`tier-primary ${first ? '' : 'empty'}`}>{model?.displayName || first?.modelId || '未配置（将顺延）'}</span><span className="tier-sub"><span>{pool.members.length} 个模型</span>{bad ? <span className="bad">{bad} 失效</span> : <span>{speed && Date.now() - speed.measuredAt < 600000 ? `${speed.tokensPerSecond.toFixed(0)} tok/s` : '待采样'}</span>}</span></button>; })}</div> : <div className="flat-strip"><div className="flat-models">{g.members.map((m, i) => <span className={`flat-chip ${modelById.get(identity(m))?.valid ? '' : 'bad'}`} key={identity(m)}><em>#{i + 1}</em>{modelById.get(identity(m))?.displayName || m.modelId}</span>)}</div><button className="btn xs" type="button" disabled={busy} onClick={() => { begin(g, 'tiers', 'medium'); setDraft({ ...structuredClone(g), mode: 'tiered', tiers: { ...g.tiers, medium: { ...g.tiers.medium, members: [...g.members] } } }); setDirty(true); }}>升级为高/中/低分层</button></div>}
          <div className="rgroup-foot"><div className="rgroup-foot-meta"><span>共 {members.length} 个模型</span><span>{g.mode === 'tiered' ? `失败顺延：${g.fallbackPolicy.escalateOnExhausted ? '低→中→高' : '仅本档'}${g.fallbackPolicy.allowDowngrade ? ' · 允许高→中降级' : ''}` : '兼容 CR-118 单池策略'}</span></div><div className="rgroup-foot-actions"><button type="button" className="btn xs ghost" disabled={busy} onClick={() => begin(g, 'simulator')}>试算</button><button type="button" className="btn xs ghost" disabled={busy || groups.length >= 64} onClick={() => { const copy = { ...structuredClone(g), id: `route-${crypto.randomUUID()}`, name: `${g.name.slice(0, 60)}（副本）` }; begin(copy); setDirty(true); }}>复制</button><button type="button" className="btn xs" disabled={busy} onClick={() => begin(g)}>配置规则</button><button type="button" className="icon-btn danger" aria-label={`删除路由组 ${g.name}`} disabled={busy} onClick={() => setConfirm({ title: '删除路由组', message: `确认删除「${g.name}」？已绑定会话将无法继续使用该组，不会自动回落至组外模型。`, ok: '确认删除', action: () => { void mutate(() => api.modelRoutingDelete(g.id), () => { setConfirm(null); toast('路由组已删除'); }); } })}>×</button></div></div>
        </article>;
      })}</div>}
      {!loading && !readError && !visibleGroups.length && <div className="route-empty"><div className="empty-ico" aria-hidden="true"><svg width="26" height="26" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.6"><circle cx="5" cy="12" r="2.2" /><circle cx="19" cy="6" r="2.2" /><circle cx="19" cy="12" r="2.2" /><circle cx="19" cy="18" r="2.2" /><path d="M7.2 12h4.2c1.4 0 2.1-6 4-6h1.4M7.2 12h9.6M7.2 12h4.2c1.4 0 2.1 6 4 6h1.4" /></svg></div><b>{groups.length ? '没有匹配的路由组' : '尚无模型路由组'}</b><p>{groups.length ? '尝试调整筛选条件或清空搜索关键词。' : '创建路由组后，可在 AI 会话模型选择器的「路由组」下直接使用，系统将按任务难度（高/中/低）与条件规则自动分发请求。'}</p><div className="empty-actions"><button className={`btn sm ${groups.length ? '' : 'primary'}`} type="button" onClick={() => groups.length ? (setSearch(''), setFilter('all')) : begin()}>{groups.length ? '清除筛选' : '＋ 创建难度分层路由组'}</button></div></div>}
    </div>
    {draft && visible && host && createPortal(<div className="cr161-routing-overlay"><div className="drawer-backdrop" style={{ top: headHeight }} onMouseDown={e => { if (e.target === e.currentTarget) close(); }}><aside className="route-drawer" role="region" aria-label="路由组规则配置抽屉" ref={drawer}><header className="drawer-head"><div className="drawer-head-left"><span className="drawer-crumb">模型路由 / {groups.some(g => g.id === draft.id) ? '编辑路由组' : '新建路由组'} · {draft.mode === 'tiered' ? '难度分层' : '基础负载'}</span><h3>{draft.name.trim() || '未命名路由组'}</h3></div><div className="drawer-head-right">{dirty && <span className="dirty-dot">未保存改动</span>}<button type="button" className="icon-btn" aria-label="关闭配置抽屉" disabled={busy} onClick={() => close()}>×</button></div></header>
      <div className="drawer-subtabs" role="tablist" aria-label="路由配置分栏">{(['tiers', 'rules', 'simulator'] as const).filter(t => draft.mode !== 'flat' || t !== 'rules').map((t) => <button type="button" className="drawer-subtab" role="tab" key={t} aria-selected={tab === t} onClick={() => setTab(t)}>{({ tiers: '1. 难度分层与模型池', rules: '2. 条件规则与判定策略', simulator: '3. 路由试算' })[t]}{t === 'rules' && <span className="subtab-badge">{draft.rules.length}</span>}</button>)}</div>
      <div className="drawer-scroll"><fieldset className="routing-fieldset" disabled={busy}>{tab === 'tiers' ? tiersPanel : tab === 'rules' ? rulesPanel : <Simulation draft={draft} />}</fieldset></div><footer className="drawer-foot">{operationError && <div className="drawer-foot-msg" role="alert">{operationError}</div>}<div className="drawer-foot-actions"><button type="button" className="btn sm" disabled={busy} onClick={() => close()}>取消</button><button type="button" className="btn sm primary" disabled={busy} onClick={save}>{busy ? '保存中…' : '保存路由组'}</button></div></footer>
    </aside></div></div>, host)}
    {confirm && visible && host && createPortal(<div className="cr161-routing-overlay"><div className="confirm-overlay"><div className="confirm-card" role="alertdialog" aria-modal="true" aria-labelledby="route-confirm-title"><h4 id="route-confirm-title">{confirm.title}</h4><p>{confirm.message}</p>{operationError && !draft && <p className="routing-warning" role="alert">{operationError}</p>}<div className="confirm-actions"><button type="button" className="btn sm" disabled={busy} onClick={() => setConfirm(null)}>取消</button><button type="button" className="btn sm danger" disabled={busy} onClick={() => { const action = confirm.action; if (draft) setConfirm(null); action(); }}>{confirm.ok}</button></div></div></div></div>, host)}
  </div>;
}
