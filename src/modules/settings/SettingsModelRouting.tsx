import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { createPortal } from 'react-dom';
import * as api from '@/api';
import type { AutoRouteGroup, ModelCandidate, ModelDifficultyTier, ModelRouteMember, ModelRoutingStrategy } from '@/api';
import { useToast } from '@/components/ui';
import {
  autoAllMembers,
  identity,
  newCustomGroup,
  normalizeAutoGroup,
  normalizeCustomGroup,
  STRATEGIES,
  strategyLabel,
  TIER_META,
  TIERS,
  validateCustomDraft,
  type CustomRouteDraft,
} from './routing-cr161';

// UI-CR174-v2（继承 UI-CR168-v1 统一设置壳与 UI-SCROLL-001 700ms 按需滚动；零测试/试算入口）
type ModelRow = ModelCandidate & { valid: boolean };
type DrawerState =
  | { kind: 'auto'; focusTier: ModelDifficultyTier; draft: AutoRouteGroup }
  | { kind: 'custom'; isNew: boolean; draft: CustomRouteDraft };

function Toggle({ checked, label, disabled, onClick }: { checked: boolean; label: string; disabled?: boolean; onClick: () => void }) {
  return (
    <button
      type="button"
      className="switch"
      role="switch"
      aria-checked={checked}
      aria-label={label}
      disabled={disabled}
      onClick={onClick}
    />
  );
}

function MemberListEditor({
  members,
  models,
  speeds,
  scope,
  limit,
  showWeight,
  disabled,
  onChange,
}: {
  members: ModelRouteMember[];
  models: ModelRow[];
  speeds: Map<string, api.ModelRouteSpeed>;
  scope: string;
  limit: number;
  showWeight: boolean;
  disabled: boolean;
  onChange: (next: ModelRouteMember[]) => void;
}) {
  const [choice, setChoice] = useState('');
  const chosen = useMemo(() => new Set(members.map(identity)), [members]);
  const available = useMemo(() => models.filter(m => !chosen.has(identity(m))), [models, chosen]);
  const byId = useMemo(() => new Map(models.map(m => [identity(m), m])), [models]);
  const totalWeight = members.reduce((sum, m) => sum + Math.max(0, Number(m.weight) || 0), 0);

  const move = (index: number, offset: number) => {
    const next = [...members];
    const to = index + offset;
    if (to < 0 || to >= next.length) return;
    [next[index], next[to]] = [next[to], next[index]];
    onChange(next);
  };

  return (
    <>
      <div className="add-model-row">
        <select
          className="select"
          aria-label={`${scope}选择已配置模型`}
          value={choice}
          disabled={disabled || members.length >= limit}
          onChange={e => setChoice(e.target.value)}
        >
          <option value="">选择模型管理中已配置的文本模型…</option>
          {available.map(m => {
            const sp = speeds.get(identity(m));
            const fresh = sp && Date.now() - sp.measuredAt < 600_000;
            return (
              <option key={identity(m)} value={identity(m)} disabled={!m.valid}>
                {m.providerName} · {m.displayName}（{m.protocol.toUpperCase()} · {m.contextWindow ? `${Math.round(m.contextWindow / 1000)}K` : '窗口未知'}
                {fresh ? ` · ${Math.round(sp.tokensPerSecond)} tok/s` : ''}）{m.valid ? '' : ' [不可用]'}
              </option>
            );
          })}
        </select>
        <button
          className="btn sm"
          type="button"
          disabled={disabled || !choice || members.length >= limit}
          onClick={() => {
            const model = available.find(m => identity(m) === choice && m.valid);
            if (!model) return;
            onChange([...members, { providerId: model.providerId, modelId: model.modelId, weight: 50 }]);
            setChoice('');
          }}
        >
          ＋ 添加
        </button>
      </div>
      <div className="member-list" role="list" aria-label={`${scope}模型列表`}>
        {members.map((member, index) => {
          const model = byId.get(identity(member));
          const speed = speeds.get(identity(member));
          const fresh = speed && Date.now() - speed.measuredAt < 600_000;
          const weightVal = member.weight ?? 100;
          const pct = totalWeight > 0 ? Math.round((Math.max(0, Number(weightVal) || 0) / totalWeight) * 100) : 0;
          return (
            <div className={`member-row ${model?.valid ? '' : 'is-bad'}`} role="listitem" key={identity(member)}>
              <span className="member-idx">{index + 1}</span>
              <div className="member-info">
                <b title={model ? `${model.providerName} · ${model.displayName}` : member.modelId}>
                  {model ? `${model.providerName} · ${model.displayName}` : member.modelId}
                </b>
                <small>
                  {model?.valid ? (
                    <>
                      <span>{model.protocol.toUpperCase()}</span>
                      <span>{model.contextWindow ? `${Math.round(model.contextWindow / 1000)}K 窗口` : '窗口未知'}</span>
                      <span>{fresh ? `${Math.round(speed.tokensPerSecond)} tok/s` : '流速待采样'}</span>
                      {model.vision && <span>视觉</span>}
                    </>
                  ) : (
                    <span className="bad">已失效，请检查模型管理（运行时自动跳过）</span>
                  )}
                </small>
              </div>
              {showWeight && (
                <label className="weight-box">
                  权重
                  <input
                    className="input weight-input"
                    type="number"
                    min={1}
                    max={100}
                    step={1}
                    value={weightVal}
                    aria-label={`${scope}模型 ${index + 1} 权重`}
                    disabled={disabled}
                    onChange={e =>
                      onChange(members.map((m, i) => (i === index ? { ...m, weight: Number(e.target.value) } : m)))
                    }
                  />
                  <span className="weight-pct">{pct}%</span>
                </label>
              )}
              <div className="member-ops">
                <button
                  type="button"
                  className="icon-btn"
                  disabled={disabled || index === 0}
                  aria-label={`上移${scope}模型 ${index + 1}`}
                  onClick={() => move(index, -1)}
                >
                  ↑
                </button>
                <button
                  type="button"
                  className="icon-btn"
                  disabled={disabled || index === members.length - 1}
                  aria-label={`下移${scope}模型 ${index + 1}`}
                  onClick={() => move(index, 1)}
                >
                  ↓
                </button>
                <button
                  type="button"
                  className="icon-btn danger"
                  disabled={disabled}
                  aria-label={`移除${scope}模型 ${index + 1}`}
                  onClick={() => onChange(members.filter((_, i) => i !== index))}
                >
                  ×
                </button>
              </div>
            </div>
          );
        })}
        {!members.length && <div className="member-empty">尚未添加模型；从上方下拉选择一个已配置的文本模型加入。</div>}
      </div>
    </>
  );
}

export function SettingsModelRouting() {
  const toast = useToast();
  const root = useRef<HTMLDivElement>(null);
  const drawerEl = useRef<HTMLElement>(null);
  const returnFocus = useRef<HTMLElement | null>(null);
  const alive = useRef(true);
  const sequence = useRef(0);
  const lock = useRef(false);
  const closingApproved = useRef(false);

  const [autoGroup, setAutoGroup] = useState<AutoRouteGroup>(() => normalizeAutoGroup());
  const [groups, setGroups] = useState<CustomRouteDraft[]>([]);
  const [models, setModels] = useState<ModelRow[]>([]);
  const [speeds, setSpeeds] = useState<api.ModelRouteSpeed[]>([]);
  const [loading, setLoading] = useState(true);
  const [readError, setReadError] = useState('');
  const [operationError, setOperationError] = useState('');
  const [busy, setBusy] = useState(false);
  const [search, setSearch] = useState('');
  /** CR-201：页面内展开状态（初始空集＝Auto 与全部自定义组默认折叠）；不持久化、不调接口。 */
  const [expanded, setExpanded] = useState<Set<string>>(() => new Set());
  const [drawer, setDrawer] = useState<DrawerState | null>(null);
  const [dirty, setDirty] = useState(false);
  const [confirm, setConfirm] = useState<{ title: string; message: string; ok: string; action: () => void } | null>(null);
  const [host, setHost] = useState<HTMLElement | null>(null);
  const [head, setHead] = useState<Element | null>(null);
  const [visible, setVisible] = useState(false);
  const [headHeight, setHeadHeight] = useState(68);

  const applyConfig = useCallback((config: api.ModelRouteConfig) => {
    setAutoGroup(normalizeAutoGroup(config.autoGroup));
    setGroups((config.groups || []).map(normalizeCustomGroup));
  }, []);

  const load = useCallback(async () => {
    const serial = ++sequence.current;
    setLoading(true);
    setReadError('');
    try {
      const [config, candidates, providers, samples] = await Promise.all([
        api.modelRoutingList(),
        api.modelCandidates(),
        api.providerList(),
        api.modelRoutingSpeeds(),
      ]);
      if (!alive.current || serial !== sequence.current) return;
      const real = candidates.filter(c => c.providerId !== '__route_groups__');
      setModels(
        providers.flatMap(p =>
          p.models
            .filter(m => m.text && !m.imageGen)
            .map(m => {
              const candidate = real.find(c => c.providerId === p.id && c.modelId === m.modelId);
              return {
                ...m,
                ...candidate,
                providerId: p.id,
                providerName: p.name,
                protocol: candidate?.protocol || p.protocol,
                modelRowId: m.id || `${p.id}:${m.modelId}`,
                valid: !!candidate,
              };
            }),
        ),
      );
      applyConfig(config);
      setSpeeds(samples);
    } catch (e) {
      if (alive.current && serial === sequence.current) setReadError(String(e));
    } finally {
      if (alive.current && serial === sequence.current) setLoading(false);
    }
  }, [applyConfig]);

  useEffect(() => {
    alive.current = true;
    void load();
    const changed = () => { void load(); };
    window.addEventListener('app:settings-changed', changed);
    return () => {
      alive.current = false;
      sequence.current++;
      window.removeEventListener('app:settings-changed', changed);
    };
  }, [load]);

  useEffect(() => {
    const body = root.current?.closest<HTMLElement>('.set-body');
    if (!body) return;
    setHost(body);
    const header = body.querySelector('.set-head');
    setHead(header);
    const resize = new ResizeObserver(() => setHeadHeight(header?.getBoundingClientRect().height || 68));
    if (header) resize.observe(header);
    const sync = () => setVisible(!root.current?.closest('[hidden]'));
    sync();
    const observer = new MutationObserver(sync);
    observer.observe(body, { subtree: true, attributes: true, attributeFilter: ['hidden'] });
    return () => {
      observer.disconnect();
      resize.disconnect();
    };
  }, []);

  // CR-201：切换页面再次进入（组件保活在设置中心内）或重新挂载时恢复默认全部折叠。
  useEffect(() => {
    if (visible) setExpanded(new Set());
  }, [visible]);

  const modelById = useMemo(() => new Map(models.map(m => [identity(m), m])), [models]);
  const speedById = useMemo(() => new Map(speeds.map(s => [identity(s), s])), [speeds]);

  const closeDrawer = useCallback(
    (force = false) => {
      if (lock.current) return;
      const finish = () => {
        setDrawer(null);
        setDirty(false);
        setOperationError('');
        returnFocus.current?.focus({ preventScroll: true });
      };
      if (!force && dirty) {
        setConfirm({
          title: '放弃未保存的改动？',
          message: '当前路由配置尚未保存，关闭将丢失本轮编辑草稿。',
          ok: '放弃并关闭',
          action: finish,
        });
      } else {
        finish();
      }
    },
    [dirty],
  );

  // 未保存改动时拦截关闭设置弹窗
  useEffect(() => {
    const dialog = root.current?.closest<HTMLDialogElement>('dialog');
    if (!dialog || !drawer || !dirty || !visible) return;
    const guard = (event: Event) => {
      if (closingApproved.current) return;
      const closeButton = event.target instanceof Element ? event.target.closest<HTMLButtonElement>('.set-close') : null;
      const outside =
        event instanceof MouseEvent &&
        event.type === 'mousedown' &&
        event.target === dialog &&
        (() => {
          const rect = dialog.getBoundingClientRect();
          return event.clientX < rect.left || event.clientX > rect.right || event.clientY < rect.top || event.clientY > rect.bottom;
        })();
      if (!closeButton && !outside) return;
      event.preventDefault();
      event.stopImmediatePropagation();
      if (lock.current) return;
      setConfirm({
        title: '放弃未保存的改动？',
        message: '当前路由配置尚未保存，关闭设置将丢失本轮编辑草稿。',
        ok: '放弃并关闭',
        action: () => {
          closingApproved.current = true;
          if (closeButton) closeButton.click();
          else dialog.dispatchEvent(new Event('cancel', { bubbles: false, cancelable: true }));
          closingApproved.current = false;
        },
      });
    };
    dialog.addEventListener('click', guard, true);
    dialog.addEventListener('mousedown', guard, true);
    return () => {
      dialog.removeEventListener('click', guard, true);
      dialog.removeEventListener('mousedown', guard, true);
    };
  }, [!!drawer, dirty, visible]);

  useEffect(() => {
    if (!drawer || !visible) return;
    drawerEl.current?.querySelector<HTMLElement>('button')?.focus({ preventScroll: true });
  }, [!!drawer, visible]);

  useEffect(() => {
    if (!drawer || !visible) return;
    const element = drawerEl.current;
    const key = (e: KeyboardEvent) => {
      if (e.key === 'Escape') {
        e.preventDefault();
        e.stopImmediatePropagation();
        if (confirm) setConfirm(null);
        else closeDrawer();
      }
      if (e.key === 'Tab' && element && !confirm) {
        const controls = [
          ...element.querySelectorAll<HTMLElement>('button:not(:disabled), input:not(:disabled), select:not(:disabled)'),
        ].filter(x => x.getClientRects().length);
        const first = controls[0];
        const last = controls[controls.length - 1];
        if (e.shiftKey && document.activeElement === first) {
          e.preventDefault();
          last?.focus();
        } else if (!e.shiftKey && document.activeElement === last) {
          e.preventDefault();
          first?.focus();
        }
      }
    };
    document.addEventListener('keydown', key, true);
    return () => document.removeEventListener('keydown', key, true);
  }, [!!drawer, visible, confirm, closeDrawer]);

  const mutate = async (work: () => Promise<api.ModelRouteConfig>, onSuccess: () => void) => {
    if (lock.current) return;
    lock.current = true;
    setBusy(true);
    setOperationError('');
    sequence.current++;
    try {
      const config = await work();
      if (!alive.current) return;
      applyConfig(config);
      setLoading(false);
      onSuccess();
      window.dispatchEvent(new CustomEvent('app:settings-changed', { detail: { routing: true } }));
    } catch (e) {
      if (alive.current) setOperationError(`操作失败，草稿已保留：${String(e)}`);
    } finally {
      lock.current = false;
      if (alive.current) setBusy(false);
    }
  };

  const openAutoDrawer = (focusTier: ModelDifficultyTier = 'medium') => {
    if (lock.current || readError) return;
    returnFocus.current = document.activeElement as HTMLElement;
    setDrawer({ kind: 'auto', focusTier, draft: structuredClone(autoGroup) });
    setDirty(false);
    setOperationError('');
  };

  const openCustomDrawer = (group?: CustomRouteDraft) => {
    if (lock.current || readError) return;
    returnFocus.current = document.activeElement as HTMLElement;
    setDrawer({ kind: 'custom', isNew: !group, draft: group ? structuredClone(group) : newCustomGroup() });
    setDirty(false);
    setOperationError('');
  };

  const updateAutoDraft = (change: (d: AutoRouteGroup) => AutoRouteGroup) => {
    if (lock.current) return;
    setDrawer(prev => (prev && prev.kind === 'auto' ? { ...prev, draft: change(prev.draft) } : prev));
    setDirty(true);
    setOperationError('');
  };

  const updateCustomDraft = (change: (d: CustomRouteDraft) => CustomRouteDraft) => {
    if (lock.current) return;
    setDrawer(prev => (prev && prev.kind === 'custom' ? { ...prev, draft: change(prev.draft) } : prev));
    setDirty(true);
    setOperationError('');
  };

  const saveDrawer = () => {
    if (!drawer) return;
    if (drawer.kind === 'auto') {
      void mutate(
        () => api.modelRoutingSaveAuto(drawer.draft),
        () => {
          setDrawer(null);
          setDirty(false);
          toast('默认 Auto 配置已保存');
          returnFocus.current?.focus({ preventScroll: true });
        },
      );
      return;
    }
    const err = validateCustomDraft(drawer.draft, groups);
    if (err) {
      setOperationError(err);
      return;
    }
    void mutate(
      () => api.modelRoutingSave({ ...drawer.draft, name: drawer.draft.name.trim(), description: drawer.draft.description.trim() }),
      () => {
        setDrawer(null);
        setDirty(false);
        toast('路由组已保存');
        returnFocus.current?.focus({ preventScroll: true });
      },
    );
  };

  const autoMembers = useMemo(() => autoAllMembers(autoGroup), [autoGroup]);
  const autoValidCount = autoMembers.filter(m => modelById.get(identity(m))?.valid).length;
  const autoInvalidCount = autoMembers.length - autoValidCount;

  const visibleGroups = useMemo(() => {
    const q = search.trim().toLowerCase();
    if (!q) return groups;
    return groups.filter(g => {
      const hay = [
        g.name,
        g.description,
        strategyLabel(g.strategy),
        ...g.members.map(m => {
          const model = modelById.get(identity(m));
          return model ? `${model.providerName} ${model.displayName} ${m.modelId}` : m.modelId;
        }),
      ]
        .join(' ')
        .toLowerCase();
      return hay.includes(q);
    });
  }, [groups, search, modelById]);

  const orderedForCard = (g: CustomRouteDraft) => {
    if (g.strategy !== 'speed') return g.members.map((m, idx) => ({ m, idx }));
    return g.members
      .map((m, idx) => {
        const model = modelById.get(identity(m));
        const sp = speedById.get(identity(m));
        const fresh = sp && Date.now() - sp.measuredAt < 600_000;
        const score = !model?.valid ? -2 : fresh ? sp.tokensPerSecond : -1;
        return { m, idx, score };
      })
      .sort((a, b) => b.score - a.score || a.idx - b.idx);
  };

  /** CR-201：只切换当前这一组的展开/收起，其他组保持各自状态；不改变启停与数据。 */
  const toggleExpanded = useCallback((id: string) => {
    setExpanded(prev => {
      const next = new Set(prev);
      if (next.has(id)) next.delete(id);
      else next.add(id);
      return next;
    });
  }, []);

  const autoExpanded = expanded.has(autoGroup.id);
  const autoSummary = useMemo(
    () =>
      TIERS.map(t => {
        const member = autoGroup.tiers[t][0];
        const model = member ? modelById.get(identity(member)) : undefined;
        return `${TIER_META[t].label.replace('难度', '')} ${model ? model.displayName || model.modelId : '未配置'}`;
      }).join(' · '),
    [autoGroup, modelById],
  );

  return (
    <div className="cr174-routing routing-page" ref={root}>
      {/* 页头仅保留单一主按钮「＋ 新增路由组」，零试算/测试入口 */}
      {visible &&
        head &&
        createPortal(
          <div className="cr174-routing set-head-actions">
            <button
              className="btn sm primary"
              type="button"
              disabled={busy || loading || !!readError || groups.length >= 64}
              onClick={() => openCustomDrawer()}
            >
              <svg width="13" height="13" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" aria-hidden="true">
                <path d="M12 5v14M5 12h14" />
              </svg>
              新增路由组
            </button>
          </div>,
          head,
        )}

      <div className="route-scroll">
        {loading && <p className="routing-note" role="status">读取模型路由…</p>}

        {readError && (
          <div className="route-alert-banner" role="alert">
            <div className="alert-main">
              <b>无法读取模型路由配置</b>
              <span>{readError}。已阻止覆盖原数据。</span>
            </div>
            <button className="btn sm" type="button" onClick={() => void load()}>
              重新读取
            </button>
          </div>
        )}

        {operationError && !drawer && (
          <div className="route-alert-banner" role="alert">
            <span>{operationError}</span>
          </div>
        )}

        {!readError && (
          <>
            {/* 区块 1：系统内置默认 Auto 组 */}
            <section className="route-section" aria-label="系统默认 Auto 分组">
              <div className="section-head">
                <div className="section-head-left">
                  <h3>默认分组</h3>
                  <span className="section-hint">系统内置，按任务复杂度（低 / 中 / 高）自动选用对应模型</span>
                </div>
              </div>

              <article
                className={`auto-card ${autoGroup.enabled ? '' : 'is-disabled'} ${autoInvalidCount > 0 ? 'has-warning' : ''} ${autoExpanded ? 'is-expanded' : 'is-collapsed'}`}
                data-group-id={autoGroup.id}
              >
                <div className="card-head">
                  <button
                    type="button"
                    className="card-head-main card-fold-btn"
                    aria-expanded={autoExpanded}
                    aria-controls={`route-details-${autoGroup.id}`}
                    onClick={() => toggleExpanded(autoGroup.id)}
                  >
                    <span className="card-title-row">
                      <span className="card-name">Auto</span>
                      <span className="badge sys">系统默认</span>
                      <span className={`badge state ${autoGroup.enabled ? 'on' : 'off'}`}>{autoGroup.enabled ? '已启用' : '已停用'}</span>
                      {autoValidCount === 0 && <span className="badge muted">待配置模型（暂不在选择器显示）</span>}
                      {autoValidCount > 0 && autoInvalidCount > 0 && (
                        <span className="badge warn">⚠ {autoInvalidCount} 个模型失效</span>
                      )}
                    </span>
                    <span className="card-desc">
                      {autoExpanded ? '自动识别任务难度（低 / 中 / 高）分发使用对应模型；同档首位不可用时自动换下一个。' : autoSummary}
                    </span>
                  </button>
                  <div className="card-head-ctl">
                    <button
                      className="icon-btn route-expand"
                      type="button"
                      aria-expanded={autoExpanded}
                      aria-controls={`route-details-${autoGroup.id}`}
                      aria-label={`${autoExpanded ? '折叠' : '展开'} Auto 路由详情`}
                      title={autoExpanded ? '折叠详情' : '展开详情'}
                      onClick={() => toggleExpanded(autoGroup.id)}
                    >
                      {autoExpanded ? '⌃' : '⌄'}
                    </button>
                    <Toggle
                      checked={autoGroup.enabled}
                      label="启用默认 Auto 路由组"
                      disabled={busy}
                      onClick={() =>
                        void mutate(
                          () => api.modelRoutingSaveAuto({ ...autoGroup, enabled: !autoGroup.enabled }),
                          () => toast(autoGroup.enabled ? '已停用默认 Auto 分组' : '已启用默认 Auto 分组'),
                        )
                      }
                    />
                  </div>
                </div>

                <div className="route-details" id={`route-details-${autoGroup.id}`} hidden={!autoExpanded}>
                  <div className="tier-grid">
                    {TIERS.map(t => {
                      const list = autoGroup.tiers[t];
                      const first = list[0];
                      const info = first ? modelById.get(identity(first)) : undefined;
                      const badCount = list.filter(m => !modelById.get(identity(m))?.valid).length;
                      const isEmpty = list.length === 0;
                      return (
                        <button
                          className={`tier-slot ${t} ${isEmpty ? 'is-empty' : ''}`}
                          type="button"
                          key={t}
                          disabled={busy}
                          aria-label={`配置 Auto ${TIER_META[t].label}模型`}
                          onClick={() => openAutoDrawer(t)}
                        >
                          <span className="tier-slot-top">
                            <span className={`tier-tag ${t}`}>{TIER_META[t].label}</span>
                            <span className="tier-role-hint">{TIER_META[t].hint}</span>
                          </span>
                          <span
                            className={`tier-model-name ${isEmpty ? 'is-empty' : ''}`}
                            title={info ? `${info.providerName} · ${info.displayName}` : first?.modelId || '未配置'}
                          >
                            {isEmpty ? '未配置模型' : info?.displayName || first.modelId}
                          </span>
                          <span className="tier-slot-foot">
                            <span>{isEmpty ? '运行时自动顺延' : info?.providerName || '未知供应商'}</span>
                            {badCount > 0 ? (
                              <span className="bad">{badCount} 失效</span>
                            ) : (
                              <span>{list.length > 1 ? `备选 +${list.length - 1}` : list.length === 1 ? '1 个模型' : '点击配置'}</span>
                            )}
                          </span>
                        </button>
                      );
                    })}
                  </div>

                  <div className="auto-foot">
                    <span>
                      档位顺延：{autoGroup.escalateOnExhausted ? '本档全不可用时自动升档（低 → 中 → 高）' : '仅使用当前难度档内模型'}
                    </span>
                    <span>固定默认组 · 不可删除</span>
                    <button className="btn xs" type="button" disabled={busy} onClick={() => openAutoDrawer('medium')}>
                      配置模型
                    </button>
                  </div>
                </div>
              </article>
            </section>

            {/* 区块 2：用户创建的自定义模型路由组 */}
            <section className="route-section" aria-label="自定义模型路由组">
              <div className="section-head">
                <div className="section-head-left">
                  <h3>自定义路由组</h3>
                  <span className="count-pill">{groups.length}</span>
                  <span className="section-hint">按规则选择首选模型，第 1 个不行自动换下一个，全部不可用再失败</span>
                </div>
                <div className="route-search-wrap">
                  <svg width="13" height="13" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" aria-hidden="true">
                    <circle cx="11" cy="11" r="8" />
                    <path d="m21 21-4.35-4.35" />
                  </svg>
                  <input
                    className="route-search"
                    type="search"
                    aria-label="搜索自定义路由组"
                    placeholder="搜索自定义分组或模型…"
                    value={search}
                    onChange={e => setSearch(e.target.value)}
                  />
                </div>
              </div>

              {visibleGroups.length > 0 ? (
                <div className="custom-list" role="list" aria-label="自定义模型路由组列表">
                  {visibleGroups.map(g => {
                    const invalidCount = g.members.filter(m => !modelById.get(identity(m))?.valid).length;
                    const ordered = orderedForCard(g);
                    const shown = ordered.slice(0, 5);
                    const more = ordered.length - shown.length;
                    const totalWeight = g.members.reduce((sum, m) => sum + (Number(m.weight) || 100), 0);
                    const isExpanded = expanded.has(g.id);
                    const lead = ordered[0] ? modelById.get(identity(ordered[0].m)) : undefined;
                    const summary = `${g.members.length} 个模型${lead ? ` · 首选 ${lead.displayName || lead.modelId}` : ''} · 失败自动切换`;

                    return (
                      <article
                        className={`route-card ${g.enabled ? '' : 'is-disabled'} ${invalidCount > 0 ? 'has-warning' : ''} ${isExpanded ? 'is-expanded' : 'is-collapsed'}`}
                        role="listitem"
                        key={g.id}
                        data-group-id={g.id}
                      >
                        <div className="card-head">
                          <button
                            type="button"
                            className="card-head-main card-fold-btn"
                            aria-expanded={isExpanded}
                            aria-controls={`route-details-${g.id}`}
                            onClick={() => toggleExpanded(g.id)}
                          >
                            <span className="card-title-row">
                              <span className="card-name">{g.name}</span>
                              <span className={`badge strat ${g.strategy}`}>{strategyLabel(g.strategy)}</span>
                              <span className={`badge state ${g.enabled ? 'on' : 'off'}`}>{g.enabled ? '已启用' : '已停用'}</span>
                              {invalidCount > 0 && <span className="badge warn">⚠ {invalidCount} 个模型失效</span>}
                            </span>
                            <span className="card-desc">
                              {isExpanded ? g.description || `${g.members.length} 个模型 · 失败时自动切换` : summary}
                            </span>
                          </button>
                          <div className="card-head-ctl">
                            <button
                              className="icon-btn route-expand"
                              type="button"
                              aria-expanded={isExpanded}
                              aria-controls={`route-details-${g.id}`}
                              aria-label={`${isExpanded ? '折叠' : '展开'} ${g.name} 路由详情`}
                              title={isExpanded ? '折叠详情' : '展开详情'}
                              onClick={() => toggleExpanded(g.id)}
                            >
                              {isExpanded ? '⌃' : '⌄'}
                            </button>
                            <Toggle
                              checked={g.enabled}
                              label={`启用路由组 ${g.name}`}
                              disabled={busy}
                              onClick={() =>
                                void mutate(
                                  () => api.modelRoutingSave({ ...g, enabled: !g.enabled }),
                                  () => toast(g.enabled ? `已停用「${g.name}」` : `已启用「${g.name}」`),
                                )
                              }
                            />
                          </div>
                        </div>

                        <div className="route-details" id={`route-details-${g.id}`} hidden={!isExpanded}>
                        <div className="chain-strip" aria-label="故障切换顺序">
                          {shown.map((item, pos) => {
                            const info = modelById.get(identity(item.m));
                            const valid = Boolean(info?.valid);
                            const sp = speedById.get(identity(item.m));
                            const fresh = sp && Date.now() - sp.measuredAt < 600_000;
                            const metaText = !valid
                              ? '已失效'
                              : g.strategy === 'weight'
                                ? `${totalWeight > 0 ? Math.round(((Number(item.m.weight) || 100) / totalWeight) * 100) : 0}%`
                                : g.strategy === 'speed' && fresh
                                  ? `${Math.round(sp.tokensPerSecond)} tok/s`
                                  : info?.protocol === 'anthropic'
                                    ? 'Anthropic'
                                    : 'OpenAI';
                            const prefix = g.strategy === 'speed' ? (pos === 0 ? '最快' : `#${pos + 1}`) : `#${pos + 1}`;
                            return (
                              <span key={identity(item.m)} style={{ display: 'inline-flex', alignItems: 'center', gap: 6, maxWidth: '100%' }}>
                                {pos > 0 && (
                                  <span className="chain-arrow" aria-hidden="true">
                                    →
                                  </span>
                                )}
                                <span
                                  className={`chain-chip ${pos === 0 && valid ? 'is-primary' : ''} ${valid ? '' : 'is-bad'}`}
                                  title={info ? `${info.providerName} · ${info.displayName}` : item.m.modelId}
                                >
                                  <em>{prefix}</em>
                                  <span className="chip-name">{info?.displayName || item.m.modelId}</span>
                                  <span className="chip-meta">{metaText}</span>
                                </span>
                              </span>
                            );
                          })}
                          {more > 0 && (
                            <>
                              <span className="chain-arrow" aria-hidden="true">
                                →
                              </span>
                              <span className="chain-chip">
                                <span className="chip-meta">+{more} 个备选</span>
                              </span>
                            </>
                          )}
                        </div>

                        <div className="card-foot">
                          <div className="card-foot-meta">
                            <span>{g.members.length} 个模型</span>
                            <span>第 1 个不行自动换下一个，全部不可用再失败</span>
                          </div>
                          <div className="card-foot-actions">
                            <button className="btn xs" type="button" disabled={busy} onClick={() => openCustomDrawer(g)}>
                              编辑
                            </button>
                            <button
                              className="icon-btn danger"
                              type="button"
                              aria-label={`删除路由组 ${g.name}`}
                              title="删除"
                              disabled={busy}
                              onClick={() =>
                                setConfirm({
                                  title: '删除路由组',
                                  message: `确认删除「${g.name}」？已绑定该组的会话将无法继续使用，不会自动回落至组外模型。`,
                                  ok: '确认删除',
                                  action: () => {
                                    void mutate(
                                      () => api.modelRoutingDelete(g.id),
                                      () => {
                                        setConfirm(null);
                                        toast(`已删除「${g.name}」`);
                                      },
                                    );
                                  },
                                })
                              }
                            >
                              ×
                            </button>
                          </div>
                        </div>
                        </div>
                      </article>
                    );
                  })}
                </div>
              ) : (
                !loading && (
                  <div className="route-empty">
                    <div className="empty-ico" aria-hidden="true">
                      <svg width="24" height="24" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.6">
                        <circle cx="5" cy="12" r="2.2" />
                        <circle cx="19" cy="6" r="2.2" />
                        <circle cx="19" cy="12" r="2.2" />
                        <circle cx="19" cy="18" r="2.2" />
                        <path d="M7.2 12h4.2c1.4 0 2.1-6 4-6h1.4M7.2 12h9.6M7.2 12h4.2c1.4 0 2.1 6 4 6h1.4" />
                      </svg>
                    </div>
                    <b>{groups.length ? '没有匹配的自定义路由组' : '尚无自定义路由组'}</b>
                    <p>
                      {groups.length
                        ? '尝试更换关键词，或清空搜索条件查看全部自定义分组。'
                        : '将多个已配置模型编成一个路由组，按顺序、流速、轮流或权重规则优先选用；首个不可用时自动换下一个。'}
                    </p>
                    <div className="empty-actions">
                      {groups.length ? (
                        <button className="btn sm" type="button" onClick={() => setSearch('')}>
                          清空搜索
                        </button>
                      ) : (
                        <button className="btn sm primary" type="button" onClick={() => openCustomDrawer()}>
                          ＋ 新增路由组
                        </button>
                      )}
                    </div>
                  </div>
                )
              )}
            </section>

            <p className="route-footnote">
              上下文完整保留 · 仅在首个输出前自动切换模型 · 不截断历史 · 不跨协议转换 · 模型选择器「路由组」下单行显示原组名
            </p>
          </>
        )}
      </div>

      {/* 内嵌右侧滑出抽屉（无子页签、零测试面板） */}
      {drawer &&
        visible &&
        host &&
        createPortal(
          <div className="cr174-routing-overlay">
            <div
              className="drawer-backdrop"
              style={{ top: headHeight }}
              onMouseDown={e => {
                if (e.target === e.currentTarget) closeDrawer();
              }}
            >
              <aside className="route-drawer" role="region" aria-label="路由组配置抽屉" ref={drawerEl}>
                <header className="drawer-head">
                  <div className="drawer-head-left">
                    <span className="drawer-crumb">
                      {drawer.kind === 'auto'
                        ? '模型路由 / 系统默认分组'
                        : drawer.isNew
                          ? '模型路由 / 新建自定义分组'
                          : '模型路由 / 编辑自定义分组'}
                    </span>
                    <h3>
                      {drawer.kind === 'auto'
                        ? 'Auto（按任务难度分发）'
                        : drawer.draft.name.trim() || '未命名路由组'}
                    </h3>
                  </div>
                  <div className="drawer-head-right">
                    {dirty && <span className="dirty-dot">未保存改动</span>}
                    <button
                      type="button"
                      className="icon-btn"
                      title="关闭"
                      aria-label="关闭配置抽屉"
                      disabled={busy}
                      onClick={() => closeDrawer()}
                    >
                      ×
                    </button>
                  </div>
                </header>

                <div className="drawer-scroll">
                  <fieldset className="routing-fieldset" disabled={busy}>
                    {drawer.kind === 'auto' ? (
                      <>
                        <div className="info-strip">
                          <b>Auto</b> 为系统默认分组，名称固定且不可删除。系统将自动识别任务复杂度并分发至对应难度档；同档配置多个模型时，第 1 个不行自动换下一个。
                        </div>
                        {TIERS.map(t => (
                          <section
                            className={`sec-block tier-box-${t} ${drawer.focusTier === t ? 'is-focused' : ''}`}
                            key={t}
                          >
                            <div className="sec-head">
                              <h4>
                                <span className={`tier-tag ${t}`}>{TIER_META[t].label}</span>
                                {TIER_META[t].hint}
                              </h4>
                              <span>{drawer.draft.tiers[t].length} 个模型 · 按顺序优先</span>
                            </div>
                            <MemberListEditor
                              members={drawer.draft.tiers[t]}
                              models={models}
                              speeds={speedById}
                              scope={`Auto ${TIER_META[t].label}`}
                              limit={16}
                              showWeight={false}
                              disabled={busy}
                              onChange={next =>
                                updateAutoDraft(d => ({
                                  ...d,
                                  tiers: { ...d.tiers, [t]: next },
                                }))
                              }
                            />
                          </section>
                        ))}
                        <div className="policy-row">
                          <div>
                            <b>本档模型全部不可用时，自动向上顺延（低 → 中 → 高）</b>
                            <span>目标档位未配置模型或全部失败时，自动交由更高难度档承接，全部不可用时再返回失败。</span>
                          </div>
                          <Toggle
                            checked={drawer.draft.escalateOnExhausted}
                            label="本档不可用时自动向上顺延"
                            disabled={busy}
                            onClick={() =>
                              updateAutoDraft(d => ({ ...d, escalateOnExhausted: !d.escalateOnExhausted }))
                            }
                          />
                        </div>
                      </>
                    ) : (
                      <>
                        <section className="sec-block">
                          <div className="sec-head">
                            <h4>基本信息</h4>
                            <span>组名将显示在会话模型选择器的「路由组」中</span>
                          </div>
                          <div className="form-grid-2">
                            <label className="field">
                              <span>路由组名称 *</span>
                              <input
                                className="input"
                                aria-label="路由组名称"
                                maxLength={80}
                                value={drawer.draft.name}
                                placeholder="例如：主力编码顺序池"
                                onChange={e => updateCustomDraft(d => ({ ...d, name: e.target.value }))}
                              />
                            </label>
                            <label className="field">
                              <span>说明（可选）</span>
                              <input
                                className="input"
                                aria-label="路由组说明"
                                maxLength={120}
                                value={drawer.draft.description}
                                placeholder="简述该路由组的用途"
                                onChange={e => updateCustomDraft(d => ({ ...d, description: e.target.value }))}
                              />
                            </label>
                          </div>
                        </section>

                        <section className="sec-block">
                          <div className="sec-head">
                            <h4>优先选择规则</h4>
                            <span>决定优先尝试哪个模型</span>
                          </div>
                          <div className="strategy-grid" role="radiogroup" aria-label="优先选择规则">
                            {STRATEGIES.map(s => (
                              <button
                                key={s.id}
                                type="button"
                                role="radio"
                                aria-checked={drawer.draft.strategy === s.id}
                                className={`strategy-opt ${drawer.draft.strategy === s.id ? 'active' : ''}`}
                                onClick={() =>
                                  updateCustomDraft(d => ({ ...d, strategy: s.id as ModelRoutingStrategy }))
                                }
                              >
                                <b>{s.label}</b>
                                <span>{s.desc}</span>
                              </button>
                            ))}
                          </div>
                        </section>

                        <section className="sec-block">
                          <div className="sec-head">
                            <h4>模型列表（按优先级依次故障切换）</h4>
                            <span>{drawer.draft.members.length} 个模型</span>
                          </div>
                          <MemberListEditor
                            members={drawer.draft.members}
                            models={models}
                            speeds={speedById}
                            scope="自定义分组"
                            limit={32}
                            showWeight={drawer.draft.strategy === 'weight'}
                            disabled={busy}
                            onChange={next => updateCustomDraft(d => ({ ...d, members: next }))}
                          />
                        </section>

                        <div className="failover-note">
                          运行时先按所选规则确定首位模型；若首个模型失败（未产生正文或工具输出前），自动依次切换下一个可用模型，组内全部模型都不行时再返回失败。
                        </div>
                      </>
                    )}
                  </fieldset>
                </div>

                <footer className="drawer-foot">
                  {operationError && (
                    <div className="drawer-foot-msg" role="alert">
                      {operationError}
                    </div>
                  )}
                  <div className="drawer-foot-actions">
                    <button type="button" className="btn sm" disabled={busy} onClick={() => closeDrawer()}>
                      取消
                    </button>
                    <button type="button" className="btn sm primary" disabled={busy} onClick={saveDrawer}>
                      {busy ? '保存中…' : drawer.kind === 'auto' ? '保存 Auto 配置' : '保存路由组'}
                    </button>
                  </div>
                </footer>
              </aside>
            </div>
          </div>,
          host,
        )}

      {/* 内联确认弹窗 */}
      {confirm &&
        visible &&
        host &&
        createPortal(
          <div className="cr174-routing-overlay">
            <div className="confirm-overlay">
              <div className="confirm-card" role="alertdialog" aria-modal="true" aria-labelledby="route-confirm-title">
                <h4 id="route-confirm-title">{confirm.title}</h4>
                <p>{confirm.message}</p>
                {operationError && !drawer && (
                  <p className="routing-warning" role="alert">
                    {operationError}
                  </p>
                )}
                <div className="confirm-actions">
                  <button type="button" className="btn sm" disabled={busy} onClick={() => setConfirm(null)}>
                    取消
                  </button>
                  <button
                    type="button"
                    className="btn sm danger"
                    disabled={busy}
                    onClick={() => {
                      const action = confirm.action;
                      if (drawer) setConfirm(null);
                      action();
                    }}
                  >
                    {confirm.ok}
                  </button>
                </div>
              </div>
            </div>
          </div>,
          host,
        )}
    </div>
  );
}
