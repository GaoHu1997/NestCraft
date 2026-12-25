/* UI-CR174-v3：模型路由默认折叠交互（仅合成演示，不调用真实业务接口或读取真实数据） */
(() => {
  'use strict';

  const MODELS = [
    { providerId: 'prv-claude', providerName: 'Anthropic 官方', modelId: 'claude-opus-4', displayName: 'Claude Opus 4', protocol: 'anthropic', contextWindow: 200000, vision: true, speed: 62, valid: true },
    { providerId: 'prv-claude', providerName: 'Anthropic 官方', modelId: 'claude-sonnet-4', displayName: 'Claude Sonnet 4', protocol: 'anthropic', contextWindow: 200000, vision: true, speed: 108, valid: true },
    { providerId: 'prv-claude', providerName: 'Anthropic 官方', modelId: 'claude-haiku-4', displayName: 'Claude Haiku 4', protocol: 'anthropic', contextWindow: 200000, vision: true, speed: 168, valid: true },
    { providerId: 'prv-openai', providerName: 'OpenAI 中转', modelId: 'gpt-6.1-sol', displayName: 'GPT-6.1 Sol', protocol: 'openai', contextWindow: 256000, vision: true, speed: 78, valid: true },
    { providerId: 'prv-openai', providerName: 'OpenAI 中转', modelId: 'gpt-5.2-codex', displayName: 'GPT-5.2 Codex', protocol: 'openai', contextWindow: 200000, vision: true, speed: 95, valid: true },
    { providerId: 'prv-openai', providerName: 'OpenAI 中转', modelId: 'gpt-5-mini', displayName: 'GPT-5 Mini', protocol: 'openai', contextWindow: 128000, vision: true, speed: 185, valid: true },
    { providerId: 'prv-ds', providerName: 'DeepSeek', modelId: 'deepseek-v4', displayName: 'DeepSeek V4', protocol: 'openai', contextWindow: 128000, vision: false, speed: 132, valid: true },
    { providerId: 'prv-ds', providerName: 'DeepSeek', modelId: 'deepseek-v4.1-flash', displayName: 'DeepSeek V4.1 Flash', protocol: 'openai', contextWindow: 128000, vision: true, speed: 215, valid: true },
    { providerId: 'prv-local', providerName: '本地代理（已停用）', modelId: 'legacy-coder-32b', displayName: 'Legacy Coder 32B', protocol: 'openai', contextWindow: 64000, vision: false, speed: null, valid: false },
  ];

  const STRATEGIES = [
    { id: 'order', label: '顺序优先', short: '顺序优先', desc: '按列表顺序优先使用第 1 个模型，失败后依次切换下一个。' },
    { id: 'speed', label: '流速优先', short: '流速优先', desc: '优先选用近期实测输出最快的模型，失败后按速度次序切换。' },
    { id: 'rotate', label: '轮流均衡', short: '轮流均衡', desc: '在组内模型间轮流作为首选，失败后依次尝试其余模型。' },
    { id: 'weight', label: '权重分流', short: '权重分流', desc: '按各模型权重（1～100）分配首选比例，失败后依次换下一个。' },
  ];

  const TIERS = [
    { id: 'low', label: '低难度', hint: '简单问答 / 翻译 / 摘要' },
    { id: 'medium', label: '中难度', hint: '常规编码 / 修改 / 写测试' },
    { id: 'high', label: '高难度', hint: '复杂推理 / 架构设计 / 排障' },
  ];

  const clone = (v) => JSON.parse(JSON.stringify(v));
  const mKey = (m) => `${m.providerId}|${m.modelId}`;
  const findModel = (ref) => MODELS.find((m) => m.providerId === ref.providerId && m.modelId === ref.modelId) || null;
  const stratMeta = (id) => STRATEGIES.find((s) => s.id === id) || STRATEGIES[0];
  const esc = (s) => String(s ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));

  function seedDefault() {
    return {
      autoGroup: {
        id: 'route-auto',
        name: 'Auto',
        enabled: true,
        escalateOnExhausted: true,
        tiers: {
          low: [
            { providerId: 'prv-ds', modelId: 'deepseek-v4.1-flash' },
            { providerId: 'prv-openai', modelId: 'gpt-5-mini' },
          ],
          medium: [
            { providerId: 'prv-claude', modelId: 'claude-sonnet-4' },
            { providerId: 'prv-openai', modelId: 'gpt-5.2-codex' },
          ],
          high: [
            { providerId: 'prv-claude', modelId: 'claude-opus-4' },
            { providerId: 'prv-openai', modelId: 'gpt-6.1-sol' },
          ],
        },
      },
      groups: [
        {
          id: 'route-main-order',
          name: '主力编码顺序池',
          description: '首选 Claude Sonnet 4，限流或超时自动切到 Codex / DeepSeek。',
          enabled: true,
          strategy: 'order',
          members: [
            { providerId: 'prv-claude', modelId: 'claude-sonnet-4' },
            { providerId: 'prv-openai', modelId: 'gpt-5.2-codex' },
            { providerId: 'prv-ds', modelId: 'deepseek-v4' },
          ],
        },
        {
          id: 'route-fast-speed',
          name: '极速响应池',
          description: '按近期实测流速优先挑选最快节点，失败自动顺延。',
          enabled: true,
          strategy: 'speed',
          members: [
            { providerId: 'prv-ds', modelId: 'deepseek-v4.1-flash' },
            { providerId: 'prv-openai', modelId: 'gpt-5-mini' },
            { providerId: 'prv-claude', modelId: 'claude-haiku-4' },
            { providerId: 'prv-ds', modelId: 'deepseek-v4' },
            { providerId: 'prv-claude', modelId: 'claude-sonnet-4' },
            { providerId: 'prv-openai', modelId: 'gpt-5.2-codex' },
            { providerId: 'prv-openai', modelId: 'gpt-6.1-sol' },
            { providerId: 'prv-claude', modelId: 'claude-opus-4' },
          ],
        },
        {
          id: 'route-rotate-pool',
          name: '多供应商轮流均衡',
          description: '分散多个中转配额压力，含一条已停用供应商告警示例。',
          enabled: true,
          strategy: 'rotate',
          members: [
            { providerId: 'prv-openai', modelId: 'gpt-5.2-codex' },
            { providerId: 'prv-local', modelId: 'legacy-coder-32b' },
            { providerId: 'prv-ds', modelId: 'deepseek-v4' },
          ],
        },
        {
          id: 'route-flagship-backup',
          name: '旗舰权重分流',
          description: '按 65% / 35% 比例分配两款主力旗舰，首位不可用自动切另一款。',
          enabled: true,
          strategy: 'weight',
          members: [
            { providerId: 'prv-claude', modelId: 'claude-opus-4', weight: 65 },
            { providerId: 'prv-openai', modelId: 'gpt-6.1-sol', weight: 35 },
          ],
        },
      ],
    };
  }

  function seedEmpty() {
    return {
      autoGroup: {
        id: 'route-auto',
        name: 'Auto',
        enabled: true,
        escalateOnExhausted: true,
        tiers: { low: [], medium: [], high: [] },
      },
      groups: [],
    };
  }

  const state = {
    ...seedDefault(),
    search: '',
    expanded: new Set(),
    readError: false,
    drawer: null, // null | { kind: 'auto', focusTier: 'low'|'medium'|'high', draft } | { kind: 'custom', isNew: boolean, draft }
    dirty: false,
    drawerError: '',
    failNextSave: false,
    confirm: null,
  };

  let toastTimer = 0;
  function showToast(msg) {
    const el = document.getElementById('toast');
    el.textContent = msg;
    el.hidden = false;
    clearTimeout(toastTimer);
    toastTimer = setTimeout(() => { el.hidden = true; }, 2200);
  }

  function autoAllMembers(autoGroup) {
    return [...autoGroup.tiers.low, ...autoGroup.tiers.medium, ...autoGroup.tiers.high];
  }

  function renderAutoCard() {
    const mount = document.getElementById('auto-card-mount');
    const a = state.autoGroup;
    const all = autoAllMembers(a);
    const validCount = all.filter((m) => findModel(m)?.valid).length;
    const invalidCount = all.length - validCount;

    const statusBadge = validCount === 0
      ? '<span class="badge muted">待配置模型（暂不在选择器显示）</span>'
      : invalidCount > 0
        ? `<span class="badge warn">⚠ ${invalidCount} 个模型失效</span>`
        : '';

    const slotsHtml = TIERS.map((t) => {
      const list = a.tiers[t.id];
      const first = list[0];
      const info = first ? findModel(first) : null;
      const badCount = list.filter((m) => !findModel(m)?.valid).length;
      const isEmpty = list.length === 0;
      const extra = list.length > 1 ? `备选 +${list.length - 1}` : (list.length === 1 ? '1 个模型' : '点击配置');
      return `
        <button class="tier-slot ${t.id} ${isEmpty ? 'is-empty' : ''}" type="button" data-act="edit-auto" data-tier="${t.id}" aria-label="配置 Auto ${t.label}模型">
          <span class="tier-slot-top">
            <span class="tier-tag ${t.id}">${t.label}</span>
            <span class="tier-role-hint">${t.hint}</span>
          </span>
          <span class="tier-model-name ${isEmpty ? 'empty' : ''}" title="${esc(info ? `${info.providerName} · ${info.displayName}` : (first?.modelId || '未配置'))}">
            ${isEmpty ? '未配置模型' : esc(info ? info.displayName : first.modelId)}
          </span>
          <span class="tier-slot-foot">
            <span>${isEmpty ? '运行时自动顺延' : esc(info ? info.providerName : '未知供应商')}</span>
            ${badCount > 0 ? `<span class="bad">${badCount} 失效</span>` : `<span>${extra}</span>`}
          </span>
        </button>`;
    }).join('');

    const expanded = state.expanded.has('route-auto');
    const autoSummary = TIERS.map((tier) => {
      const member = a.tiers[tier.id][0];
      const model = member ? findModel(member) : null;
      return `${tier.label.replace('难度', '')} ${model ? model.displayName : '未配置'}`;
    }).join(' · ');

    mount.innerHTML = `
      <article class="auto-card ${a.enabled ? '' : 'is-disabled'} ${invalidCount > 0 ? 'has-warning' : ''} ${expanded ? 'is-expanded' : 'is-collapsed'}" data-group-id="route-auto">
        <div class="card-head">
          <button class="card-head-main card-fold-btn" type="button" data-act="toggle-expand" data-id="route-auto" aria-expanded="${expanded}">
            <span class="card-title-row">
              <span class="card-name">Auto</span>
              <span class="badge sys">系统默认</span>
              <span class="badge state ${a.enabled ? 'on' : 'off'}">${a.enabled ? '已启用' : '已停用'}</span>
              ${statusBadge}
            </span>
            <span class="card-desc">${expanded ? '自动识别任务难度（低 / 中 / 高）分发使用对应模型；同档首位不可用时自动换下一个。' : esc(autoSummary)}</span>
          </button>
          <div class="card-head-ctl">
            <button class="icon-btn route-expand" type="button" data-act="toggle-expand" data-id="route-auto" aria-expanded="${expanded}" aria-label="${expanded ? '折叠' : '展开'} Auto 路由详情" title="${expanded ? '折叠详情' : '展开详情'}">${expanded ? '⌃' : '⌄'}</button>
            <button class="switch" type="button" role="switch" aria-checked="${a.enabled}" aria-label="启用默认 Auto 路由组" data-act="toggle-auto"></button>
          </div>
        </div>
        <div class="route-details" ${expanded ? '' : 'hidden'}>
          <div class="tier-grid">${slotsHtml}</div>
          <div class="auto-foot">
            <span>档位顺延：${a.escalateOnExhausted ? '本档全不可用时自动升档（低 → 中 → 高）' : '仅使用当前难度档内模型'}</span>
            <span>固定默认组 · 不可删除</span>
            <button class="btn xs" type="button" data-act="edit-auto" data-tier="medium">配置模型</button>
          </div>
        </div>
      </article>`;
  }

  function orderedForDisplay(group) {
    if (group.strategy !== 'speed') return group.members.map((m, idx) => ({ m, idx }));
    return group.members
      .map((m, idx) => ({ m, idx, speed: findModel(m)?.valid ? (findModel(m)?.speed ?? -1) : -2 }))
      .sort((a, b) => b.speed - a.speed || a.idx - b.idx);
  }

  function renderCustomList() {
    const listEl = document.getElementById('custom-list');
    const emptyEl = document.getElementById('custom-empty');
    const q = state.search.trim().toLowerCase();

    const visible = state.groups.filter((g) => {
      if (!q) return true;
      const hay = [
        g.name,
        g.description || '',
        stratMeta(g.strategy).label,
        ...g.members.map((m) => {
          const info = findModel(m);
          return info ? `${info.providerName} ${info.displayName} ${m.modelId}` : m.modelId;
        }),
      ].join(' ').toLowerCase();
      return hay.includes(q);
    });

    document.getElementById('custom-count').textContent = String(state.groups.length);
    const totalActiveCount = (autoAllMembers(state.autoGroup).some((m) => findModel(m)?.valid) ? 1 : 0) + state.groups.length;
    document.getElementById('nav-route-count').textContent = String(Math.max(1, totalActiveCount));

    if (!visible.length) {
      listEl.innerHTML = '';
      emptyEl.hidden = false;
      const isSearch = state.groups.length > 0 && q.length > 0;
      document.getElementById('empty-title').textContent = isSearch ? '没有匹配的自定义路由组' : '尚无自定义路由组';
      document.getElementById('empty-desc').textContent = isSearch
        ? '尝试更换关键词，或清空搜索条件查看全部自定义分组。'
        : '将多个已配置模型编成一个路由组，按顺序、流速或轮流规则优先选用；首个不可用时自动换下一个。';
      document.getElementById('empty-new-btn').hidden = isSearch;
      document.getElementById('empty-reset-btn').hidden = !isSearch;
      return;
    }

    emptyEl.hidden = true;
    listEl.innerHTML = visible.map((g) => {
      const strat = stratMeta(g.strategy);
      const invalidCount = g.members.filter((m) => !findModel(m)?.valid).length;
      const ordered = orderedForDisplay(g);
      const maxChips = 5;
      const shown = ordered.slice(0, maxChips);
      const more = ordered.length - shown.length;
      const totalWeight = g.members.reduce((sum, m) => sum + (Number(m.weight) || 100), 0);

      const chipsHtml = shown.map((item, pos) => {
        const info = findModel(item.m);
        const valid = Boolean(info?.valid);
        const label = info ? info.displayName : item.m.modelId;
        const metaText = !valid
          ? '已失效'
          : g.strategy === 'weight'
            ? `${totalWeight > 0 ? Math.round(((Number(item.m.weight) || 100) / totalWeight) * 100) : 0}%`
            : (g.strategy === 'speed' && info.speed ? `${info.speed} tok/s` : (info.protocol === 'anthropic' ? 'Anthropic' : 'OpenAI'));
        const prefix = g.strategy === 'speed'
          ? (pos === 0 ? '最快' : `#${pos + 1}`)
          : `#${pos + 1}`;
        return `${pos > 0 ? '<span class="chain-arrow" aria-hidden="true">→</span>' : ''}
          <span class="chain-chip ${pos === 0 && valid ? 'is-primary' : ''} ${valid ? '' : 'is-bad'}" title="${esc(info ? `${info.providerName} · ${info.displayName}` : item.m.modelId)}">
            <em>${prefix}</em>
            <span class="chip-name">${esc(label)}</span>
            <span class="chip-meta">${esc(metaText)}</span>
          </span>`;
      }).join('') + (more > 0 ? `<span class="chain-arrow" aria-hidden="true">→</span><span class="chain-chip"><span class="chip-meta">+${more} 个备选</span></span>` : '');

      const expanded = state.expanded.has(g.id);
      const lead = ordered[0] ? findModel(ordered[0].m) : null;
      const summary = `${g.members.length} 个模型${lead ? ` · 首选 ${lead.displayName}` : ''} · 失败自动切换`;
      return `
        <article class="route-card ${g.enabled ? '' : 'is-disabled'} ${invalidCount > 0 ? 'has-warning' : ''} ${expanded ? 'is-expanded' : 'is-collapsed'}" role="listitem" data-group-id="${esc(g.id)}">
          <div class="card-head">
            <button class="card-head-main card-fold-btn" type="button" data-act="toggle-expand" data-id="${esc(g.id)}" aria-expanded="${expanded}">
              <span class="card-title-row">
                <span class="card-name">${esc(g.name)}</span>
                <span class="badge strat ${esc(g.strategy)}">${esc(strat.label)}</span>
                <span class="badge state ${g.enabled ? 'on' : 'off'}">${g.enabled ? '已启用' : '已停用'}</span>
                ${invalidCount > 0 ? `<span class="badge warn">⚠ ${invalidCount} 个模型失效</span>` : ''}
              </span>
              <span class="card-desc">${esc(expanded ? (g.description || `${g.members.length} 个模型 · 失败时自动切换`) : summary)}</span>
            </button>
            <div class="card-head-ctl">
              <button class="icon-btn route-expand" type="button" data-act="toggle-expand" data-id="${esc(g.id)}" aria-expanded="${expanded}" aria-label="${expanded ? '折叠' : '展开'} ${esc(g.name)} 路由详情" title="${expanded ? '折叠详情' : '展开详情'}">${expanded ? '⌃' : '⌄'}</button>
              <button class="switch" type="button" role="switch" aria-checked="${g.enabled}" aria-label="启用路由组 ${esc(g.name)}" data-act="toggle-custom" data-id="${esc(g.id)}"></button>
            </div>
          </div>

          <div class="route-details" ${expanded ? '' : 'hidden'}>
          <div class="chain-strip" aria-label="故障切换顺序">${chipsHtml}</div>

          <div class="card-foot">
            <div class="card-foot-meta">
              <span>${g.members.length} 个模型</span>
              <span>第 1 个不行自动换下一个，全部不可用再失败</span>
            </div>
            <div class="card-foot-actions">
              <button class="btn xs" type="button" data-act="edit-custom" data-id="${esc(g.id)}">编辑</button>
              <button class="icon-btn danger" type="button" aria-label="删除路由组 ${esc(g.name)}" title="删除" data-act="del-custom" data-id="${esc(g.id)}">×</button>
            </div>
          </div>
          </div>
        </article>`;
    }).join('');
  }

  function renderMemberEditorHtml(members, scopeKey, scopeLabel, limit, showWeight = false) {
    const chosen = new Set(members.map(mKey));
    const available = MODELS.filter((m) => !chosen.has(mKey(m)));
    const totalWeight = members.reduce((sum, m) => sum + Math.max(0, Number(m.weight) || 0), 0);
    const optionsHtml = available.map((m) => `
      <option value="${esc(mKey(m))}" ${m.valid ? '' : 'disabled'}>
        ${esc(m.providerName)} · ${esc(m.displayName)}（${m.protocol.toUpperCase()} · ${Math.round(m.contextWindow / 1000)}K${m.speed ? ` · ${m.speed} tok/s` : ''}）${m.valid ? '' : ' [已停用]'}
      </option>`).join('');

    const rowsHtml = members.length
      ? members.map((m, idx) => {
          const info = findModel(m);
          const valid = Boolean(info?.valid);
          const w = m.weight ?? 100;
          const pct = totalWeight > 0 ? Math.round((Math.max(0, Number(w) || 0) / totalWeight) * 100) : 0;
          return `
            <div class="member-row ${valid ? '' : 'is-bad'}" role="listitem">
              <span class="member-idx">${idx + 1}</span>
              <div class="member-info">
                <b title="${esc(info ? `${info.providerName} · ${info.displayName}` : m.modelId)}">${esc(info ? `${info.providerName} · ${info.displayName}` : m.modelId)}</b>
                <small>
                  ${valid
                    ? `<span>${info.protocol.toUpperCase()}</span><span>${Math.round(info.contextWindow / 1000)}K 窗口</span><span>${info.speed ? `${info.speed} tok/s` : '流速待采样'}</span>${info.vision ? '<span>视觉</span>' : ''}`
                    : '<span class="bad">已失效，请检查模型管理（运行时自动跳过）</span>'}
                </small>
              </div>
              ${showWeight ? `<label class="weight-box">权重<input class="input weight-input" type="number" min="1" max="100" step="1" value="${esc(w)}" data-mem-weight-idx="${idx}" aria-label="${esc(scopeLabel)}模型 ${idx + 1} 权重"><span class="weight-pct" data-mem-pct-idx="${idx}">${pct}%</span></label>` : ''}
              <div class="member-ops">
                <button class="icon-btn" type="button" data-mem-op="up" data-scope="${esc(scopeKey)}" data-idx="${idx}" aria-label="上移${esc(scopeLabel)}模型 ${idx + 1}" ${idx === 0 ? 'disabled' : ''}>↑</button>
                <button class="icon-btn" type="button" data-mem-op="down" data-scope="${esc(scopeKey)}" data-idx="${idx}" aria-label="下移${esc(scopeLabel)}模型 ${idx + 1}" ${idx === members.length - 1 ? 'disabled' : ''}>↓</button>
                <button class="icon-btn danger" type="button" data-mem-op="remove" data-scope="${esc(scopeKey)}" data-idx="${idx}" aria-label="移除${esc(scopeLabel)}模型 ${idx + 1}">×</button>
              </div>
            </div>`;
        }).join('')
      : `<div class="member-empty">尚未添加模型；从上方下拉选择一个已配置的文本模型加入。</div>`;

    return `
      <div class="add-model-row">
        <select class="select" data-mem-select="${esc(scopeKey)}" aria-label="${esc(scopeLabel)}选择已配置模型" ${members.length >= limit ? 'disabled' : ''}>
          <option value="">选择模型管理中已配置的文本模型…</option>
          ${optionsHtml}
        </select>
        <button class="btn sm" type="button" data-mem-add="${esc(scopeKey)}" ${members.length >= limit ? 'disabled' : ''}>＋ 添加</button>
      </div>
      <div class="member-list" role="list" aria-label="${esc(scopeLabel)}模型列表">${rowsHtml}</div>`;
  }

  function renderDrawer() {
    const backdrop = document.getElementById('drawer-backdrop');
    const scrollEl = document.getElementById('drawer-scroll');
    const errEl = document.getElementById('drawer-error');
    const dirtyEl = document.getElementById('dirty-indicator');

    if (!state.drawer) {
      scrollEl.innerHTML = '';
      scrollEl.scrollTop = 0;
      scrollEl.classList.remove('scrollbar-active');
      backdrop.hidden = true;
      return;
    }

    backdrop.hidden = false;
    dirtyEl.hidden = !state.dirty;
    errEl.hidden = !state.drawerError;
    errEl.textContent = state.drawerError;

    if (state.drawer.kind === 'auto') {
      const d = state.drawer.draft;
      document.getElementById('drawer-crumb').textContent = '模型路由 / 系统默认分组';
      document.getElementById('drawer-title').textContent = 'Auto（按任务难度分发）';
      document.getElementById('drawer-save-btn').textContent = '保存 Auto 配置';

      const tiersHtml = TIERS.map((t) => {
        const list = d.tiers[t.id];
        const focused = state.drawer.focusTier === t.id;
        return `
          <section class="sec-block tier-box-${t.id} ${focused ? 'is-focused' : ''}" data-tier-box="${t.id}">
            <div class="sec-head">
              <h4><span class="tier-tag ${t.id}">${t.label}</span>${t.hint}</h4>
              <span>${list.length} 个模型 · 按顺序优先</span>
            </div>
            ${renderMemberEditorHtml(list, `auto:${t.id}`, `Auto ${t.label}`, 16)}
          </section>`;
      }).join('');

      scrollEl.innerHTML = `
        <div class="info-strip">
          <b>Auto</b> 为系统默认分组，名称固定且不可删除。系统将自动识别任务复杂度并分发至对应难度档；同档配置多个模型时，第 1 个不行自动换下一个。
        </div>
        ${tiersHtml}
        <div class="policy-row">
          <div>
            <b>本档模型全部不可用时，自动向上顺延（低 → 中 → 高）</b>
            <span>目标档位未配置模型或全部失败时，自动交由更高难度档承接，全部不可用时再返回失败。</span>
          </div>
          <button class="switch" type="button" role="switch" aria-checked="${d.escalateOnExhausted}" aria-label="本档不可用时自动向上顺延" data-auto-field="escalateOnExhausted"></button>
        </div>`;
      return;
    }

    // 自定义路由组抽屉（纯模型路由，零难度分层、零试算）
    const d = state.drawer.draft;
    document.getElementById('drawer-crumb').textContent = state.drawer.isNew ? '模型路由 / 新建自定义分组' : '模型路由 / 编辑自定义分组';
    document.getElementById('drawer-title').textContent = d.name.trim() || '未命名路由组';
    document.getElementById('drawer-save-btn').textContent = '保存路由组';

    const stratHtml = STRATEGIES.map((s) => `
      <button class="strategy-opt ${d.strategy === s.id ? 'active' : ''}" type="button" role="radio" aria-checked="${d.strategy === s.id}" data-set-strategy="${s.id}">
        <b>${s.label}</b>
        <span>${s.desc}</span>
      </button>`).join('');

    scrollEl.innerHTML = `
      <section class="sec-block">
        <div class="sec-head">
          <h4>基本信息</h4>
          <span>组名将显示在会话模型选择器的「路由组」中</span>
        </div>
        <div class="form-grid-2">
          <label class="field">
            <span>路由组名称 *</span>
            <input class="input" data-custom-field="name" value="${esc(d.name)}" maxlength="80" placeholder="例如：主力编码顺序池" aria-label="路由组名称">
          </label>
          <label class="field">
            <span>说明（可选）</span>
            <input class="input" data-custom-field="description" value="${esc(d.description || '')}" maxlength="120" placeholder="简述该路由组的用途" aria-label="路由组说明">
          </label>
        </div>
      </section>

      <section class="sec-block">
        <div class="sec-head">
          <h4>优先选择规则</h4>
          <span>决定优先尝试哪个模型</span>
        </div>
        <div class="strategy-grid" role="radiogroup" aria-label="优先选择规则">${stratHtml}</div>
      </section>

      <section class="sec-block">
        <div class="sec-head">
          <h4>模型列表（按优先级依次故障切换）</h4>
          <span>${d.members.length} 个模型</span>
        </div>
        ${renderMemberEditorHtml(d.members, 'custom', '自定义分组', 32, d.strategy === 'weight')}
      </section>

      <div class="failover-note">
        运行时先按所选规则确定首位模型；若首个模型失败（未产生正文或工具输出前），自动依次切换下一个可用模型，组内全部模型都不行时再返回失败。
      </div>`;
  }

  function renderConfirm() {
    const el = document.getElementById('confirm-overlay');
    if (!state.confirm) {
      el.hidden = true;
      return;
    }
    el.hidden = false;
    document.getElementById('confirm-title').textContent = state.confirm.title;
    document.getElementById('confirm-desc').textContent = state.confirm.desc;
    document.getElementById('confirm-ok-btn').textContent = state.confirm.okLabel || '确认';
  }

  function renderAll() {
    document.getElementById('read-error-banner').hidden = !state.readError;
    document.getElementById('auto-section').hidden = state.readError;
    document.getElementById('custom-section').hidden = state.readError;
    document.getElementById('new-group-btn').disabled = state.readError;
    if (!state.readError) {
      renderAutoCard();
      renderCustomList();
    }
    renderDrawer();
    renderConfirm();
  }

  function openAutoDrawer(focusTier = 'medium') {
    state.drawer = { kind: 'auto', focusTier, draft: clone(state.autoGroup) };
    state.dirty = false;
    state.drawerError = '';
    renderDrawer();
  }

  function openCustomDrawer(group) {
    const isNew = !group;
    const draft = group
      ? clone(group)
      : { id: `route-demo-${Date.now()}`, name: '', description: '', enabled: true, strategy: 'order', members: [] };
    state.drawer = { kind: 'custom', isNew, draft };
    state.dirty = false;
    state.drawerError = '';
    renderDrawer();
  }

  function requestCloseDrawer(force = false) {
    if (!state.drawer) return;
    if (!force && state.dirty) {
      state.confirm = {
        title: '放弃未保存的改动？',
        desc: '当前路由配置尚未保存，关闭将丢失本轮编辑草稿。',
        okLabel: '放弃并关闭',
        onConfirm: () => {
          state.confirm = null;
          state.drawer = null;
          state.dirty = false;
          state.drawerError = '';
          renderAll();
        },
      };
      renderConfirm();
      return;
    }
    state.drawer = null;
    state.dirty = false;
    state.drawerError = '';
    renderDrawer();
  }

  function saveDrawer() {
    if (!state.drawer) return;
    if (state.failNextSave) {
      state.failNextSave = false;
      state.drawerError = '操作失败，草稿已保留：[DESIGN_PREVIEW] 合成保存故障（请重试）。';
      renderDrawer();
      return;
    }

    if (state.drawer.kind === 'auto') {
      state.autoGroup = clone(state.drawer.draft);
      state.drawer = null;
      state.dirty = false;
      state.drawerError = '';
      renderAll();
      showToast('默认 Auto 配置已保存（演示）');
      return;
    }

    const d = state.drawer.draft;
    const name = d.name.trim();
    if (!name) {
      state.drawerError = '请填写路由组名称。';
      renderDrawer();
      return;
    }
    if (name.toLowerCase() === 'auto') {
      state.drawerError = '「Auto」为系统保留默认分组名称，请使用其他名称。';
      renderDrawer();
      return;
    }
    if (state.groups.some((g) => g.id !== d.id && g.name.trim().toLowerCase() === name.toLowerCase())) {
      state.drawerError = '路由组名称不能与已有自定义分组重复。';
      renderDrawer();
      return;
    }
    if (!d.members.length) {
      state.drawerError = '请至少添加一个已配置的模型。';
      renderDrawer();
      return;
    }
    if (d.strategy === 'weight' && d.members.some((m) => !Number.isInteger(Number(m.weight)) || Number(m.weight) < 1 || Number(m.weight) > 100)) {
      state.drawerError = '权重分流模式下，每个模型的权重须为 1～100 的整数。';
      renderDrawer();
      return;
    }

    const saved = { ...clone(d), name };
    if (state.drawer.isNew) {
      state.groups.push(saved);
    } else {
      const idx = state.groups.findIndex((g) => g.id === saved.id);
      if (idx >= 0) state.groups[idx] = saved;
    }
    state.drawer = null;
    state.dirty = false;
    state.drawerError = '';
    renderAll();
    showToast('路由组已保存（演示）');
  }

  function mutatePool(scopeKey, fn) {
    if (!state.drawer) return;
    if (scopeKey.startsWith('auto:')) {
      const tier = scopeKey.slice(5);
      state.drawer.draft.tiers[tier] = fn(state.drawer.draft.tiers[tier]);
    } else {
      state.drawer.draft.members = fn(state.drawer.draft.members);
    }
    state.dirty = true;
    state.drawerError = '';
    const scrollTop = document.getElementById('drawer-scroll').scrollTop;
    renderDrawer();
    document.getElementById('drawer-scroll').scrollTop = scrollTop;
  }

  // 全局点击委派
  document.addEventListener('click', (e) => {
    const actEl = e.target.closest('[data-act]');
    if (actEl) {
      const act = actEl.dataset.act;
      if (act === 'edit-auto') {
        openAutoDrawer(actEl.dataset.tier || 'medium');
        return;
      }
      if (act === 'toggle-expand') {
        const id = actEl.dataset.id;
        if (state.expanded.has(id)) state.expanded.delete(id);
        else state.expanded.add(id);
        if (id === 'route-auto') renderAutoCard();
        else renderCustomList();
        return;
      }
      if (act === 'toggle-auto') {
        state.autoGroup.enabled = !state.autoGroup.enabled;
        renderAutoCard();
        showToast(state.autoGroup.enabled ? '已启用默认 Auto 分组' : '已停用默认 Auto 分组');
        return;
      }
      if (act === 'toggle-custom') {
        const g = state.groups.find((x) => x.id === actEl.dataset.id);
        if (g) {
          g.enabled = !g.enabled;
          renderCustomList();
          showToast(g.enabled ? `已启用「${g.name}」` : `已停用「${g.name}」`);
        }
        return;
      }
      if (act === 'edit-custom') {
        const g = state.groups.find((x) => x.id === actEl.dataset.id);
        if (g) openCustomDrawer(g);
        return;
      }
      if (act === 'del-custom') {
        const g = state.groups.find((x) => x.id === actEl.dataset.id);
        if (g) {
          state.confirm = {
            title: '删除路由组',
            desc: `确认删除「${g.name}」？已绑定该组的会话将无法继续使用，不会自动回落至组外模型。`,
            okLabel: '确认删除',
            onConfirm: () => {
              state.groups = state.groups.filter((x) => x.id !== g.id);
              state.confirm = null;
              renderAll();
              showToast(`已删除「${g.name}」`);
            },
          };
          renderConfirm();
        }
        return;
      }
    }

    const stratEl = e.target.closest('[data-set-strategy]');
    if (stratEl && state.drawer?.kind === 'custom') {
      state.drawer.draft.strategy = stratEl.dataset.setStrategy;
      state.dirty = true;
      state.drawerError = '';
      renderDrawer();
      return;
    }

    const autoField = e.target.closest('[data-auto-field]');
    if (autoField && state.drawer?.kind === 'auto') {
      const k = autoField.dataset.autoField;
      state.drawer.draft[k] = !state.drawer.draft[k];
      state.dirty = true;
      renderDrawer();
      return;
    }

    const addBtn = e.target.closest('[data-mem-add]');
    if (addBtn) {
      const scope = addBtn.dataset.memAdd;
      const sel = document.querySelector(`[data-mem-select="${CSS.escape(scope)}"]`);
      const val = sel?.value || '';
      if (!val) return;
      const sep = val.indexOf('|');
      const providerId = sep >= 0 ? val.slice(0, sep) : '';
      const modelId = sep >= 0 ? val.slice(sep + 1) : '';
      const m = MODELS.find((x) => x.providerId === providerId && x.modelId === modelId && x.valid);
      if (!m) return;
      mutatePool(scope, (arr) => [...arr, { providerId: m.providerId, modelId: m.modelId, weight: 50 }]);
      return;
    }

    const memOp = e.target.closest('[data-mem-op]');
    if (memOp) {
      const scope = memOp.dataset.scope;
      const idx = Number(memOp.dataset.idx);
      const op = memOp.dataset.memOp;
      mutatePool(scope, (arr) => {
        const next = [...arr];
        if (op === 'remove') next.splice(idx, 1);
        else if (op === 'up' && idx > 0) [next[idx - 1], next[idx]] = [next[idx], next[idx - 1]];
        else if (op === 'down' && idx < next.length - 1) [next[idx], next[idx + 1]] = [next[idx + 1], next[idx]];
        return next;
      });
    }
  });

  // 文本输入保持焦点与选区，不重绘整个抽屉
  document.addEventListener('input', (e) => {
    if (e.target.id === 'route-search') {
      state.search = e.target.value;
      renderCustomList();
      return;
    }
    const cf = e.target.dataset?.customField;
    if (cf && state.drawer?.kind === 'custom') {
      state.drawer.draft[cf] = e.target.value;
      state.dirty = true;
      state.drawerError = '';
      document.getElementById('dirty-indicator').hidden = false;
      document.getElementById('drawer-error').hidden = true;
      if (cf === 'name') {
        document.getElementById('drawer-title').textContent = e.target.value.trim() || '未命名路由组';
      }
      return;
    }
    if (e.target.dataset?.memWeightIdx != null && state.drawer?.kind === 'custom') {
      const idx = Number(e.target.dataset.memWeightIdx);
      const val = Number(e.target.value);
      if (state.drawer.draft.members[idx]) {
        state.drawer.draft.members[idx].weight = val;
        state.dirty = true;
        state.drawerError = '';
        document.getElementById('dirty-indicator').hidden = false;
        document.getElementById('drawer-error').hidden = true;
        const total = state.drawer.draft.members.reduce((sum, m) => sum + Math.max(0, Number(m.weight) || 0), 0);
        state.drawer.draft.members.forEach((m, i) => {
          const pctEl = document.querySelector(`[data-mem-pct-idx="${i}"]`);
          if (pctEl) pctEl.textContent = `${total > 0 ? Math.round((Math.max(0, Number(m.weight) || 0) / total) * 100) : 0}%`;
        });
      }
    }
  });

  document.getElementById('new-group-btn').addEventListener('click', () => openCustomDrawer(null));
  document.getElementById('empty-new-btn').addEventListener('click', () => openCustomDrawer(null));
  document.getElementById('empty-reset-btn').addEventListener('click', () => {
    state.search = '';
    state.expanded = new Set(scene === 'expanded' ? ['route-auto', ...base.groups.map((group) => group.id)] : []);
    document.getElementById('route-search').value = '';
    renderCustomList();
  });
  document.getElementById('retry-read-btn').addEventListener('click', () => {
    state.readError = false;
    renderAll();
    showToast('已重新读取路由配置');
  });
  document.getElementById('drawer-close-btn').addEventListener('click', () => requestCloseDrawer());
  document.getElementById('drawer-cancel-btn').addEventListener('click', () => requestCloseDrawer());
  document.getElementById('drawer-save-btn').addEventListener('click', () => saveDrawer());
  document.getElementById('drawer-backdrop').addEventListener('mousedown', (e) => {
    if (e.target === e.currentTarget) requestCloseDrawer();
  });
  document.getElementById('confirm-cancel-btn').addEventListener('click', () => {
    state.confirm = null;
    renderConfirm();
  });
  document.getElementById('confirm-ok-btn').addEventListener('click', () => {
    state.confirm?.onConfirm?.();
  });

  document.addEventListener('keydown', (e) => {
    if (e.key !== 'Escape') return;
    if (state.confirm) {
      state.confirm = null;
      renderConfirm();
    } else if (state.drawer) {
      requestCloseDrawer();
    }
  });

  function applyTheme(theme) {
    document.documentElement.dataset.theme = theme === 'dark' ? 'dark' : 'light';
  }

  function applyScene(scene) {
    const stage = document.getElementById('stage');
    stage.classList.remove('force-narrow');
    const base = seedDefault();
    state.autoGroup = base.autoGroup;
    state.groups = base.groups;
    state.search = '';
    document.getElementById('route-search').value = '';
    state.readError = false;
    state.drawer = null;
    state.dirty = false;
    state.drawerError = '';
    state.failNextSave = false;
    state.confirm = null;

    if (scene === 'dark') {
      applyTheme('dark');
    } else if (scene === 'narrow') {
      stage.classList.add('force-narrow');
    } else if (scene === 'auto-unconfigured') {
      const empty = seedEmpty();
      state.autoGroup = empty.autoGroup;
      state.groups = empty.groups;
    } else if (scene === 'drawer-auto') {
      renderAll();
      openAutoDrawer('medium');
      return;
    } else if (scene === 'drawer-new') {
      renderAll();
      openCustomDrawer(null);
      return;
    } else if (scene === 'drawer-edit') {
      renderAll();
      openCustomDrawer(state.groups[1]); // 极速响应池（8 成员，演示流速优先与长列表滚动）
      return;
    } else if (scene === 'drawer-weight') {
      renderAll();
      openCustomDrawer(state.groups[3]); // 旗舰权重分流（65% / 35%）
      return;
    } else if (scene === 'unsaved') {
      renderAll();
      openCustomDrawer(state.groups[0]);
      state.drawer.draft.name = '主力编码顺序池（未保存）';
      state.dirty = true;
      renderDrawer();
      requestCloseDrawer();
      return;
    } else if (scene === 'drawer-error') {
      renderAll();
      openCustomDrawer(state.groups[0]);
      state.drawer.draft.name = '主力编码顺序池（草稿保留）';
      state.dirty = true;
      state.failNextSave = true;
      saveDrawer();
      return;
    } else if (scene === 'read-error') {
      state.readError = true;
    }

    renderAll();
  }

  const sceneSel = document.getElementById('scene-select');
  sceneSel.addEventListener('change', (e) => applyScene(e.target.value));
  document.getElementById('theme-toggle').addEventListener('click', () => {
    applyTheme(document.documentElement.dataset.theme === 'dark' ? 'light' : 'dark');
  });

  // 初始化 URL 参数
  const params = new URLSearchParams(location.search);
  const initTheme = params.get('theme');
  const initScene = params.get('scene') || 'default';
  if (initTheme === 'dark' || initTheme === 'light') applyTheme(initTheme);
  if ([...sceneSel.options].some((o) => o.value === initScene)) sceneSel.value = initScene;
  applyScene(initScene);

  // 供设计验证脚本只读检查
  window.__CR174__ = { state, applyScene, applyTheme };
})();
