/* UI-CR210-v1.2：合成交互状态机（仅设计原型演示，不连接真实后端或持久化接口）。 */
(() => {
  const ICONS = {
    sparkles: '<svg width="13" height="13" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round"><path d="M12 3l1.9 5.1L19 10l-5.1 1.9L12 17l-1.9-5.1L5 10l5.1-1.9L12 3z"/></svg>',
    folder: '<svg width="13" height="13" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round"><path d="M3 6.5A1.5 1.5 0 0 1 4.5 5h4.4l2 2.2h8.6A1.5 1.5 0 0 1 21 8.7v8.8a1.5 1.5 0 0 1-1.5 1.5h-15A1.5 1.5 0 0 1 3 17.5v-11z"/></svg>',
    chevronRight: '<svg width="11" height="11" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="m9 6 6 6-6 6"/></svg>',
    plus: '<svg width="13" height="13" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round"><path d="M12 5v14M5 12h14"/></svg>',
    more: '<svg width="13" height="13" viewBox="0 0 24 24" fill="currentColor"><circle cx="5" cy="12" r="1.7"/><circle cx="12" cy="12" r="1.7"/><circle cx="19" cy="12" r="1.7"/></svg>',
  };

  function seedProjects() {
    return [
      {
        id: 'default',
        name: '默认项目',
        kind: 'work',
        isDefault: true,
        git: false,
        rootUri: 'data/default-project',
        ctxLine: '默认项目 · 临时任务区 · 文件保存在 data/default-project',
      },
      {
        id: 'p-code',
        name: '预约服务',
        kind: 'code',
        isDefault: false,
        git: true,
        branch: 'main',
        changes: { files: 3, add: 42, del: 9 },
        rootUri: 'D:/workspace/booking-service',
        ctxLine: '编码项目 · 预约服务 · 可直接读改工作区文件并运行检查',
      },
      {
        id: 'p-work',
        name: '品牌发布方案',
        kind: 'work',
        isDefault: false,
        git: false,
        rootUri: 'D:/workspace/brand-launch',
        ctxLine: '办公项目 · 品牌发布方案 · 围绕项目资料整理文档与汇报',
      },
      {
        id: 'p-nongit',
        name: '脚本工具集',
        kind: 'code',
        isDefault: false,
        git: false,
        rootUri: 'D:/workspace/local-scripts',
        ctxLine: '编码项目 · 脚本工具集 · 本地目录（未初始化 Git 仓库）',
      },
      {
        id: 'p-long',
        name: '跨区域企业级多租户资金结算与对账平台核心服务',
        kind: 'code',
        isDefault: false,
        git: true,
        branch: 'feature/settlement-reconcile-v3',
        changes: { files: 12, add: 318, del: 47 },
        rootUri: 'D:/workspace/enterprise-settlement-core',
        ctxLine: '编码项目 · 跨区域企业级多租户资金结算与对账平台核心服务 · Git 仓库',
      },
    ];
  }

  function seedSessions() {
    return {
      default: [
        { id: 'def-1', projectId: 'default', title: '整理 Q4 工具选型对比表', pinned: false, unread: 'none', running: false, time: '昨天 19:20', msgs: [
          { role: 'user', text: '把这几个备选工具按离线支持和许可列个对比表。' },
          { role: 'assistant', text: '已整理离线能力、许可证与维护活跃度三栏对比，详见下方摘要。' },
        ] },
      ],
      'p-code': [
        { id: 'c-pin1', projectId: 'p-code', title: '修复登录会话超时问题', pinned: true, unread: 'none', running: false, time: '今天 09:40', msgs: [
          { role: 'user', text: '复现一下登录令牌提前过期的问题。' },
          { role: 'assistant', text: '已定位到刷新窗口与本地时钟偏差有关，建议把提前刷新阈值改为 90 秒。' },
        ] },
        { id: 'c-1', projectId: 'p-code', title: '梳理预约表单校验规则', pinned: false, unread: 'success', running: false, time: '今天 14:15', msgs: [
          { role: 'user', text: '核对一下预约表单的手机号与时段冲突校验。' },
          { role: 'assistant', text: '已核对 4 处前端校验与 2 处服务端兜底，发现跨日时段边界未校验。' },
        ] },
        { id: 'c-2', projectId: 'p-code', title: '排查库存扣减并发锁等待', pinned: false, unread: 'none', running: true, time: '今天 13:50', msgs: [
          { role: 'user', text: '查一下库存表的行锁争用日志。' },
          { role: 'assistant', text: '正在分析慢查询与事务持锁顺序……' },
        ] },
        { id: 'c-3', projectId: 'p-code', title: '补充退款回调幂等测试', pinned: false, unread: 'none', running: false, time: '昨天 17:10', msgs: [
          { role: 'user', text: '为重复回调补两条单测。' },
          { role: 'assistant', text: '已补充重复流水号与超时重试两条断言。' },
        ] },
      ],
      'p-work': [
        { id: 'w-1', projectId: 'p-work', title: '首轮发布会物料清单核对', pinned: true, unread: 'none', running: false, time: '昨天 16:00', msgs: [
          { role: 'user', text: '核对一下发布会物料台账的 12 份交付物。' },
          { role: 'assistant', text: '已完成 8 份核对，剩余 4 份待补充视觉定稿。' },
        ] },
        { id: 'w-2', projectId: 'p-work', title: '整理评审会纪要与结论', pinned: false, unread: 'none', running: false, time: '12月26日', msgs: [
          { role: 'user', text: '提炼昨天评审会的三条关键决定。' },
          { role: 'assistant', text: '已按背景、结论与待确认项输出一页摘要。' },
        ] },
      ],
      'p-nongit': [],
      'p-long': [
        { id: 'l-1', projectId: 'p-long', title: '核对跨币种汇率精度舍入', pinned: false, unread: 'none', running: false, time: '今天 11:05', msgs: [
          { role: 'user', text: '检查日元与美元混合对账时的四舍五入差异。' },
          { role: 'assistant', text: '已定位到中间态使用浮点导致 1 分尾差，建议统一改用整数最小货币单位。' },
        ] },
      ],
    };
  }

  let state = null;

  function makeInitialState() {
    return {
      view: 'workspace',
      scene: 'workspace-code-draft',
      activeProjectId: 'p-code',
      draftActive: true,
      selectedSessionId: null,
      worktreeMode: false,
      collapsed: new Set(['p-long']),
      expandedMore: new Set(),
      wsSearch: '',
      histSearch: '',
      projects: seedProjects(),
      sessionsByProject: seedSessions(),
      savedDrafts: {}, // { [projectId]: { text, refs, runtime, model } }
      liveText: '',
      liveRefs: [],
      liveRuntime: 'platform',
      liveModel: 'auto',
      restoredBanner: false,
      nextSeq: 100,
    };
  }

  const $ = (id) => document.getElementById(id);

  function currentProject() {
    return state.projects.find((p) => p.id === state.activeProjectId) || state.projects[1];
  }

  function currentSession() {
    if (!state.selectedSessionId) return null;
    for (const list of Object.values(state.sessionsByProject)) {
      const hit = list.find((s) => s.id === state.selectedSessionId);
      if (hit) return hit;
    }
    return null;
  }

  function hasLiveDraftContent() {
    return Boolean(state.liveText.trim() || state.liveRefs.length > 0);
  }

  function persistCurrentDraftIfNeeded() {
    if (!state.draftActive) {
      const s = currentSession();
      if (s?.first) s.nextDraft = { text: state.liveText, refs: state.liveRefs.slice() };
      return;
    }
    const pid = state.activeProjectId;
    if (hasLiveDraftContent() || state.savedDrafts[pid]?.retained) {
      state.savedDrafts[pid] = {
        ...state.savedDrafts[pid],
        text: state.liveText,
        refs: state.liveRefs.slice(),
        runtime: state.liveRuntime,
        model: state.liveModel,
      };
    } else {
      delete state.savedDrafts[pid];
    }
  }

  function enterDraft(projectId, opts = {}) {
    const pending = state.sessionsByProject[projectId].find((s) => s.pending);
    if (pending) return openSession(projectId, pending.id);
    if (state.draftActive && state.activeProjectId === projectId && !opts.forceReset) {
      state.collapsed.delete(projectId);
      render();
      return;
    }
    persistCurrentDraftIfNeeded();
    state.activeProjectId = projectId;
    state.draftActive = true;
    state.selectedSessionId = null;
    state.collapsed.delete(projectId);
    const saved = opts.forceReset ? null : state.savedDrafts[projectId];
    if (saved) {
      state.liveText = saved.text;
      state.liveRefs = saved.refs.slice();
      state.liveRuntime = saved.runtime;
      state.liveModel = saved.model;
      state.restoredBanner = true;
    } else {
      state.liveText = '';
      state.liveRefs = [];
      state.liveRuntime = 'platform';
      state.liveModel = 'auto';
      state.restoredBanner = false;
    }
    render();
    if (!opts.noFocus) $('chatInput').focus({ preventScroll: true });
  }

  function openSession(projectId, sessionId) {
    persistCurrentDraftIfNeeded();
    state.activeProjectId = projectId;
    state.draftActive = false;
    state.selectedSessionId = sessionId;
    state.restoredBanner = false;
    state.liveText = '';
    state.liveRefs = [];
    const list = state.sessionsByProject[projectId] || [];
    const hit = list.find((s) => s.id === sessionId);
    if (hit?.first) {
      state.liveText = hit.nextDraft?.text ?? '';
      state.liveRefs = hit.nextDraft?.refs.slice() ?? [];
      state.liveModel = hit.first.snapshot.model;
      state.liveRuntime = hit.first.snapshot.runtime;
    }
    if (hit && hit.unread !== 'none') hit.unread = 'none';
    document.body.dataset.mobileOpen = 'false';
    render();
  }

  function draftInsertIndex(list) {
    const idx = list.findIndex((s) => !s.pinned);
    return idx === -1 ? list.length : idx;
  }

  function countSaved(list) {
    return list.filter((s) => !s.pending).length;
  }

  function totalPersistedSessions() {
    return Object.values(state.sessionsByProject).reduce((sum, list) => sum + countSaved(list), 0);
  }

  function elapsed(first) {
    const ms = (first.end ?? performance.now()) - first.start;
    return first.end && ms < 1000 ? '不到 1 秒' : `${Math.floor(ms / 1000)} 秒`;
  }

  function settleFirst(s, result) {
    const first = s.first;
    if (!s.running) return;
    clearInterval(first.timer);
    first.end = performance.now();
    first.result = result;
    s.running = false;
    const here = currentSession() === s;
    if (s.pending) {
      const list = state.sessionsByProject[s.projectId];
      list.splice(list.indexOf(s), 1);
      const next = here ? { text: state.liveText, refs: state.liveRefs } : s.nextDraft;
      const changed = next && (next.text || next.refs.length);
      state.savedDrafts[s.projectId] = {
        ...first.snapshot, ...(changed ? next : {}),
        notice: result === '停止' ? '已停止，消息未发送。' : '发送失败，消息未写入。',
        retained: changed ? first.snapshot : null,
      };
      if (here) return enterDraft(s.projectId, { noFocus: true });
    } else if (!here) {
      s.unread = result === '失败' ? 'failed' : result === '完成' ? 'success' : 'none';
    }
    if (here) render();
    else { renderWorkspaceTree(); renderProjectHistory(); }
  }

  function beginFirst(s) {
    const first = s.first;
    first.timer = setInterval(() => {
      const ms = performance.now() - first.start;
      if (s.pending && ms >= 2000) {
        if (first.scenario === 'rejected') return settleFirst(s, '拒绝');
        s.pending = false;
        first.phase = '等待模型响应';
        if (currentSession() === s) render();
        else { renderWorkspaceTree(); renderProjectHistory(); }
      }
      if (ms >= 6000 && !first.responded) {
        if (first.scenario === 'failed') return settleFirst(s, '失败');
        first.responded = true;
        first.phase = '正在回复';
        s.msgs.push({ role: 'assistant', text: '已收到你的消息。' });
        if (currentSession() === s) renderWelcomeAndMessages();
      }
      if (ms >= 8000) return settleFirst(s, '完成');
      if (currentSession() === s) {
        const clock = $('firstClock');
        const value = elapsed(first);
        if (clock && clock.textContent !== value) clock.textContent = value;
      }
    }, 100);
  }

  function sendCurrentMessage() {
    const text = state.liveText.trim();
    if (!text || currentSession()?.first && currentSession().running) return;
    const proj = currentProject();
    if (state.draftActive) {
      const first = {
        start: performance.now(), phase: '准备发送', scenario: $('firstScenario').value,
        snapshot: { text: state.liveText, refs: state.liveRefs.slice(), model: state.liveModel, runtime: state.liveRuntime },
      };
      const id = `s-${++state.nextSeq}`;
      const newSession = {
        id,
        projectId: proj.id,
        title: '新会话',
        pinned: false,
        unread: 'none',
        first,
        pending: true,
        running: true,
        time: '刚刚',
        msgs: [{ role: 'user', text: first.snapshot.text, refs: first.snapshot.refs }],
      };
      const list = state.sessionsByProject[proj.id] || [];
      const pos = draftInsertIndex(list);
      list.splice(pos, 0, newSession);
      state.sessionsByProject[proj.id] = list;
      delete state.savedDrafts[proj.id];
      state.draftActive = false;
      state.selectedSessionId = id;
      state.liveText = '';
      state.liveRefs = [];
      state.restoredBanner = false;
      render();
      $('messageArea').scrollTop = $('messageArea').scrollHeight;
      beginFirst(newSession);
      return;
    }
    const sess = currentSession();
    if (!sess) return;
    sess.msgs.push({ role: 'user', text });
    sess.msgs.push({ role: 'assistant', text: `已记录追加消息（所属项目：${proj.name}）。` });
    sess.time = '刚刚';
    state.liveText = '';
    state.liveRefs = [];
    render();
  }

  function greetingText() {
    const h = new Date().getHours();
    if (h >= 5 && h < 9) return '早上好，今天从哪项任务开始？';
    if (h >= 9 && h < 12) return '上午好，准备推进什么？';
    if (h >= 12 && h < 14) return '中午好，需要一起处理什么？';
    if (h >= 14 && h < 18) return '下午好，想先推进哪件事？';
    if (h >= 18 && h < 23) return '晚上好，还有哪项工作要收尾？';
    return '夜深了，需要我帮你做什么？';
  }

  function renderMark(s) {
    if (s.running) return '<span class="ws-mk spin" role="status" aria-label="运行中" title="运行中"></span>';
    if (s.unread === 'success') return '<span class="ws-mk dot-good" role="img" aria-label="未读 · 成功" title="未读 · 成功"></span>';
    if (s.unread === 'failed') return '<span class="ws-mk dot-bad" role="img" aria-label="未读 · 失败" title="未读 · 失败"></span>';
    if (s.unread === 'pending') return '<span class="ws-mk dot-warn" role="img" aria-label="待处理" title="待处理"></span>';
    return '';
  }

  function renderWorkspaceTree() {
    const host = $('wsTree');
    const q = state.wsSearch.trim().toLowerCase();
    $('wsSearchClear').hidden = !q;
    $('wsProjectCount').textContent = `${state.projects.length} 个项目`;
    $('wsProjectCount').title = `${state.projects.length} 个项目 · ${totalPersistedSessions()} 个正式会话（临时新会话不计入）`;

    const buildGroup = (proj) => {
      const all = state.sessionsByProject[proj.id] || [];
      const expanded = q ? true : !state.collapsed.has(proj.id);
      const isDraftHere = !q && state.draftActive && state.activeProjectId === proj.id;
      const matched = q ? all.filter((s) => s.title.toLowerCase().includes(q) || proj.name.toLowerCase().includes(q)) : all;
      if (q && matched.length === 0 && !proj.name.toLowerCase().includes(q)) return '';

      const base = q ? matched : all.filter((s, i) => i < 5 || s.running || s.id === state.selectedSessionId);
      const isMore = state.expandedMore.has(proj.id);
      const shown = q ? matched : isMore ? all : base;
      const hiddenCount = q || isMore ? 0 : Math.max(0, all.length - base.length);
      const canCollapse = !q && isMore && all.length > base.length;

      const kindClass = proj.isDefault ? 'ws-proj--default' : proj.kind === 'work' ? 'ws-proj--work' : 'ws-proj--code';
      const iconHtml = proj.isDefault ? ICONS.sparkles : ICONS.folder;

      let rowsHtml = '';
      if (expanded) {
        if (q && shown.length === 0) {
          rowsHtml = '<div class="ws-proj-empty">项目名称匹配，当前没有有效会话</div>';
        } else if (!q && shown.length === 0 && !isDraftHere) {
          rowsHtml = '<div class="ws-proj-empty">暂无会话，点击项目右侧 + 新建会话</div>';
        } else {
          const items = shown.map((s) => ({ type: 'session', s }));
          if (isDraftHere) {
            const idx = draftInsertIndex(shown);
            items.splice(idx, 0, { type: 'draft' });
          }
          rowsHtml = items.map((entry) => {
            if (entry.type === 'draft') {
              const sub = hasLiveDraftContent() ? '草稿已暂存 · 未发送' : '未发送 · 离开不保留';
              return `<div class="ws-sess ws-sess-draft active" role="treeitem" tabindex="0" data-ws-draft="true" data-project="${proj.id}" aria-current="true">
                <span class="ws-sess-mark-slot" aria-hidden="true"></span>
                <div class="ws-sess-main">
                  <div class="ws-sess-title-row">
                    <span class="ws-sess-title ellipsis">新会话</span>
                    <span class="draft-pill">草稿</span>
                  </div>
                  <div class="ws-sess-meta">${sub}</div>
                </div>
              </div>`;
            }
            const s = entry.s;
            const active = !state.draftActive && state.selectedSessionId === s.id;
            return `<div class="ws-sess${active ? ' active' : ''}" role="treeitem" tabindex="0" data-session="${s.id}" data-project="${proj.id}" data-pinned="${s.pinned}" aria-current="${active ? 'true' : 'false'}">
              <span class="ws-sess-mark-slot">${renderMark(s)}</span>
              <div class="ws-sess-main">
                <div class="ws-sess-title-row">
                  <span class="ws-sess-title ellipsis" title="${s.title}">${s.pinned ? '<span class="ws-pin-ic" aria-hidden="true">↑</span>' : ''}${s.title}</span>
                </div>
                ${s.running ? '' : `<div class="ws-sess-meta">${s.time}</div>`}
              </div>
              <button type="button" class="ws-sess-more" ${s.pending ? 'hidden' : ''} tabindex="-1" aria-label="更多操作：${s.title}" title="更多操作">${ICONS.more}</button>
            </div>`;
          }).join('');
          if (hiddenCount > 0) {
            rowsHtml += `<button type="button" class="ws-more" data-act="more" data-project="${proj.id}">查看更多 · 还有 ${hiddenCount} 条</button>`;
          }
          if (canCollapse) {
            rowsHtml += `<button type="button" class="ws-more" data-act="less" data-project="${proj.id}">收起</button>`;
          }
        }
      }

      return `<div class="ws-proj ${kindClass}" data-project="${proj.id}">
        <div class="ws-proj-head">
          <button type="button" class="ws-proj-toggle" data-act="toggle" data-project="${proj.id}" aria-expanded="${expanded}">
            <span class="ws-chev">${ICONS.chevronRight}</span>
            <span class="ws-proj-ico">${iconHtml}</span>
            <span class="ws-proj-name ellipsis" title="${proj.name}">${proj.name}</span>
            ${proj.isDefault ? '<span class="ws-proj-badge">默认</span>' : ''}
          </button>
          <button type="button" class="ws-mini" data-act="new" data-project="${proj.id}" title="在「${proj.name}」新建会话" aria-label="在「${proj.name}」新建会话">${ICONS.plus}</button>
        </div>
        <div class="ws-sessions" ${expanded ? '' : 'hidden'}>${rowsHtml}</div>
      </div>`;
    };

    const defProj = state.projects.find((p) => p.isDefault);
    const ordProjs = state.projects.filter((p) => !p.isDefault);
    const defHtml = defProj ? buildGroup(defProj) : '';
    const ordHtml = ordProjs.map(buildGroup).filter(Boolean).join('');
    host.innerHTML = `${defHtml ? `<div class="ws-default-group">${defHtml}</div>` : ''}<div class="ws-proj-list">${ordHtml}</div>`;
  }

  function renderProjectHistory() {
    const proj = currentProject();
    const list = state.sessionsByProject[proj.id] || [];
    const q = state.histSearch.trim().toLowerCase();
    $('histSearchClear').hidden = !q;
    const filtered = q ? list.filter((s) => s.title.toLowerCase().includes(q)) : list;
    $('historyCount').textContent = `${countSaved(filtered)} / ${countSaved(list)}`;
    $('histFoot').textContent = `${proj.name} · 临时新会话不落库、不计数`;

    const isDraftHere = !q && state.draftActive;
    const items = filtered.map((s) => ({ type: 'session', s }));
    if (isDraftHere) {
      items.splice(draftInsertIndex(filtered), 0, { type: 'draft' });
    }

    const host = $('historyList');
    if (items.length === 0) {
      host.innerHTML = `<div class="hist-empty">${q ? '没有匹配的会话' : '暂无历史会话'}</div>`;
      return;
    }

    host.innerHTML = items.map((entry) => {
      if (entry.type === 'draft') {
        const sub = hasLiveDraftContent() ? '草稿已暂存 · 未发送' : '未发送 · 离开不保留';
        return `<div class="hist-row hist-row-draft active" role="listitem" tabindex="0" data-history-draft="true" aria-current="true">
          <span class="hist-mark-slot" aria-hidden="true"></span>
          <div class="hist-main">
            <div class="hist-title-row">
              <span class="hist-title ellipsis">新会话</span>
              <span class="draft-pill">草稿</span>
            </div>
            <div class="hist-meta">${sub}</div>
          </div>
        </div>`;
      }
      const s = entry.s;
      const active = !state.draftActive && state.selectedSessionId === s.id;
      return `<div class="hist-row${active ? ' active' : ''}" role="listitem" tabindex="0" data-session="${s.id}" data-pinned="${s.pinned}" aria-current="${active ? 'true' : 'false'}">
        <span class="hist-mark-slot">${renderMark(s)}</span>
        <div class="hist-main">
          <div class="hist-title-row">
            <span class="hist-title ellipsis" title="${s.title}">${s.pinned ? '<span class="ws-pin-ic" aria-hidden="true">↑</span>' : ''}${s.title}</span>
          </div>
          <div class="hist-meta">${s.running ? '运行中' : s.time}</div>
        </div>
        <button type="button" class="hist-more" ${s.pending ? 'hidden' : ''} tabindex="-1" aria-label="更多操作：${s.title}" title="更多操作">${ICONS.more}</button>
      </div>`;
    }).join('');
  }

  function renderComposerHat() {
    const proj = currentProject();
    const isGitCode = proj.kind === 'code' && proj.git;

    $('worktreeBtn').hidden = !isGitCode;
    $('hatSep').hidden = !isGitCode;
    $('worktreeBtn').dataset.worktree = String(state.worktreeMode);
    $('worktreeLabel').textContent = state.worktreeMode ? '工作树' : '本地';
    $('worktreeBtn').setAttribute('aria-label', `工作区：${state.worktreeMode ? '工作树' : '本地'}`);

    const hatProject = $('hatProject');
    const visualKind = proj.isDefault ? 'default' : proj.kind;
    hatProject.dataset.kind = visualKind;
    hatProject.title = `当前项目：${proj.name} · ${proj.rootUri}`;
    hatProject.setAttribute('aria-label', `当前项目：${proj.name}，目录 ${proj.rootUri}`);
    $('hatProjectIcon').innerHTML = proj.isDefault ? ICONS.sparkles : ICONS.folder;
    $('hatProjectName').textContent = proj.name;
    $('hatProjectTag').hidden = !proj.isDefault;

    const showDetail = isGitCode;
    $('hatDetail').hidden = !showDetail;
    if (showDetail) {
      const ch = proj.changes;
      $('hatChanges').hidden = !ch || state.draftActive;
      if (ch) {
        $('hatChanges').innerHTML = `<span>${ch.files}个文件已更改</span><span class="chg-add">+${ch.add}</span><span class="chg-del">-${ch.del}</span>`;
      }
      $('hatBranchLabel').textContent = proj.branch || 'main';
      $('hatBranch').title = `当前分支：${proj.branch || 'main'}`;
    }

    $('chatInput').placeholder = proj.isDefault
      ? '描述临时任务或想法，/ 调用指令，@ 引用资料或对话'
      : proj.kind === 'work'
        ? '描述办公意图，/ 调用指令，@ 项目资料或对话'
        : '描述你想构建的内容，/ 调用指令，@ 文件或对话';
  }

  function renderWelcomeAndMessages() {
    const proj = currentProject();
    const sess = currentSession();
    const showWelcome = state.draftActive || !sess || sess.msgs.length === 0;

    $('convTitle').textContent = state.draftActive ? '新会话' : (sess ? sess.title : '新会话');
    $('convDraftBadge').hidden = !state.draftActive;
    $('welcomeStage').hidden = !showWelcome;
    const draft = state.draftActive ? state.savedDrafts[proj.id] : null;
    $('firstDraftFeedback').hidden = !draft?.notice;
    $('firstDraftStatus').textContent = draft?.notice ?? '';
    $('restoreFirst').hidden = !draft?.retained;
    $('restoreFirst').disabled = hasLiveDraftContent();
    $('messages').hidden = showWelcome;

    if (showWelcome) {
      $('welcomeGreeting').textContent = greetingText();
      $('welcomeContext').textContent = proj.ctxLine;
      $('welcomeRestoredPill').hidden = !state.restoredBanner;
      $('statsSlot').innerHTML = '';
    } else {
      const first = sess.first;
      const area = $('messageArea');
      const scrollTop = area.scrollTop;
      const status = first ? (sess.running
        ? `<div class="first-status"><svg class="first-working" width="14" height="14" viewBox="0 0 24 24" aria-hidden="true"><path fill="currentColor" d="M12 2 4 16h8V2Zm2 5v9h6l-6-9ZM3 18l3 4h12l3-4H3Z"/></svg><span>工作中 <span id="firstClock" role="timer">${elapsed(first)}</span></span><span class="first-phase" role="status">${first.phase}</span></div>`
        : `<div class="first-status" role="status">${first.result === '失败' ? '连接模型失败，消息已保留' : first.result === '停止' ? '已停止，消息已保留' : '已工作'} <span class="first-phase">${elapsed(first)}</span></div>`) : '';
      $('messages').innerHTML = sess.msgs.map((m, i) => `
        <div class="msg ${m.role}">
          <span class="msg-av">${m.role === 'user' ? '我' : '栖'}</span>
          <div class="msg-body">${escapeHtml(m.text)}${(m.refs ?? []).map((ref) => `<div class="first-phase">${escapeHtml(ref)}</div>`).join('')}</div>
        </div>${first?.result === '完成' && i === 0 ? status : ''}`).join('') + (first?.result === '完成' ? '' : status);
      if (area.scrollTop !== scrollTop) area.scrollTop = scrollTop;
      $('statsSlot').innerHTML = sess.pending ? '' : `<span>本会话 · ${sess.msgs.length} 条消息${first ? '' : ' · 上下文 14%'}</span><span>所属项目：${proj.name}</span>`;
    }
  }

  function renderComposerInputs() {
    const ta = $('chatInput');
    if (ta.value !== state.liveText) ta.value = state.liveText;
    $('runtimeSel').value = state.liveRuntime;
    $('modelSel').value = state.liveModel;
    const s = currentSession();
    const working = s?.first && s.running;
    const label = working ? '停止本轮' : '发送消息';
    $('sendBtn').disabled = !working && !state.liveText.trim();
    $('sendBtn').title = label;
    $('sendBtn').setAttribute('aria-label', label);
    $('sendGlyph').setAttribute('d', working ? 'M6 6H18V18H6Z' : 'M12 19V5M5 12l7-7 7 7');
    $('sendGlyph').setAttribute('fill', working ? 'currentColor' : 'none');
    const chips = $('draftChips');
    chips.innerHTML = state.liveRefs.map((r, i) =>
      `<span class="chip"><span>${escapeHtml(r)}</span><button type="button" data-rm-ref="${i}" aria-label="移除 ${escapeHtml(r)}">×</button></span>`
    ).join('');
  }

  function escapeHtml(str) {
    return String(str).replace(/[&<>"']/g, (ch) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[ch]));
  }

  function render() {
    const isWorkspace = state.view === 'workspace';
    const proj = currentProject();
    $('workspaceSidebar').hidden = !isWorkspace;
    $('projectSidebar').hidden = isWorkspace;
    $('tabHome').classList.toggle('active', isWorkspace);
    $('tabProject').hidden = isWorkspace;
    $('tabProject').classList.toggle('active', !isWorkspace);
    $('tabProject').textContent = proj.name;

    document.querySelectorAll('[data-view-btn]').forEach((b) => {
      b.setAttribute('aria-pressed', String(b.dataset.viewBtn === state.view));
    });
    document.querySelectorAll('[data-scene-btn]').forEach((b) => {
      b.setAttribute('aria-pressed', String(b.dataset.sceneBtn === state.scene));
    });

    renderWorkspaceTree();
    renderProjectHistory();
    renderComposerHat();
    renderWelcomeAndMessages();
    renderComposerInputs();

    const persisted = totalPersistedSessions();
    const projPersisted = countSaved(state.sessionsByProject[proj.id] || []);
    document.body.dataset.view = state.view;
    document.body.dataset.scene = state.scene;
    document.body.dataset.draft = state.draftActive ? 'active' : 'idle';
    document.body.dataset.project = proj.id;
    document.body.dataset.selected = state.selectedSessionId || '';
    document.body.dataset.persistedTotal = String(persisted);
    document.body.dataset.projectPersisted = String(projPersisted);
    document.body.dataset.storedDraft = state.savedDrafts[proj.id] ? 'yes' : 'no';
    document.body.dataset.hatProject = proj.name;
    document.body.dataset.hatWorktreeVisible = String(proj.kind === 'code' && proj.git);

    $('evidence').textContent = `view=${state.view} · project=${proj.id} · draft=${state.draftActive ? 'active' : 'idle'} · 正式会话=${projPersisted}`;
  }

  function applyScene(scene) {
    if (state) {
      for (const s of Object.values(state.sessionsByProject).flat()) clearInterval(s.first?.timer);
    }
    state = makeInitialState();
    state.scene = scene;
    if (scene === 'workspace-code-draft') {
      state.view = 'workspace';
      enterDraft('p-code', { forceReset: true, noFocus: true });
    } else if (scene === 'workspace-default-draft') {
      state.view = 'workspace';
      enterDraft('default', { forceReset: true, noFocus: true });
    } else if (scene === 'workspace-office-draft') {
      state.view = 'workspace';
      enterDraft('p-work', { forceReset: true, noFocus: true });
    } else if (scene === 'workspace-nongit-draft') {
      state.view = 'workspace';
      enterDraft('p-nongit', { forceReset: true, noFocus: true });
    } else if (scene === 'workspace-longname-draft') {
      state.view = 'workspace';
      enterDraft('p-long', { forceReset: true, noFocus: true });
    } else if (scene === 'project-draft') {
      state.view = 'project';
      enterDraft('p-code', { forceReset: true, noFocus: true });
    } else if (scene === 'restored-draft') {
      state.view = 'workspace';
      state.savedDrafts['p-code'] = {
        text: '请检查预约表单校验逻辑并补充异常用例。',
        refs: ['@ src/modules/booking/validator.ts'],
        runtime: 'codex',
        model: 'claude-sonnet',
      };
      state.draftActive = false;
      enterDraft('p-code', { noFocus: true });
    } else if (scene === 'promoted-session') {
      state.view = 'workspace';
      enterDraft('p-code', { forceReset: true, noFocus: true });
      state.liveText = '帮我检查当前分支最近的代码改动与风险点。';
      sendCurrentMessage();
    } else if (scene === 'long-scroll') {
      state.view = 'project';
      const extra = [];
      for (let i = 1; i <= 26; i++) {
        extra.push({
          id: `long-${i}`,
          projectId: 'p-code',
          title: `历史会话记录 #${String(i).padStart(2, '0')} · 接口与边界排查`,
          pinned: false,
          unread: i === 2 ? 'success' : 'none',
          running: false,
          time: `12月${Math.max(1, 28 - i)}日`,
          msgs: Array.from({ length: 18 }, (_, k) => ({
            role: k % 2 === 0 ? 'user' : 'assistant',
            text: `第 ${k + 1} 段消息内容：用于在长消息与长历史列表场景中测试 UI-SCROLL-001 滚动条按需显示与嵌套隔离。`,
          })),
        });
      }
      state.sessionsByProject['p-code'] = [...state.sessionsByProject['p-code'], ...extra];
      openSession('p-code', 'long-1');
    } else {
      state.view = 'workspace';
      enterDraft('p-code', { forceReset: true, noFocus: true });
    }
  }

  /* 事件绑定 */
  document.addEventListener('click', (e) => {
    const viewBtn = e.target.closest('[data-view-btn]');
    if (viewBtn) {
      state.view = viewBtn.dataset.viewBtn;
      render();
      return;
    }
    const sceneBtn = e.target.closest('[data-scene-btn]');
    if (sceneBtn) {
      applyScene(sceneBtn.dataset.sceneBtn);
      return;
    }
    const toggleBtn = e.target.closest('[data-act="toggle"]');
    if (toggleBtn) {
      const pid = toggleBtn.dataset.project;
      if (state.collapsed.has(pid)) state.collapsed.delete(pid);
      else state.collapsed.add(pid);
      render();
      return;
    }
    const newBtn = e.target.closest('[data-act="new"]');
    if (newBtn) {
      enterDraft(newBtn.dataset.project);
      document.body.dataset.mobileOpen = 'false';
      return;
    }
    const moreBtn = e.target.closest('[data-act="more"]');
    if (moreBtn) {
      state.expandedMore.add(moreBtn.dataset.project);
      render();
      return;
    }
    const lessBtn = e.target.closest('[data-act="less"]');
    if (lessBtn) {
      state.expandedMore.delete(lessBtn.dataset.project);
      render();
      return;
    }
    const sessRow = e.target.closest('.ws-sess[data-session]');
    if (sessRow && !e.target.closest('.ws-sess-more')) {
      openSession(sessRow.dataset.project, sessRow.dataset.session);
      return;
    }
    const histRow = e.target.closest('.hist-row[data-session]');
    if (histRow && !e.target.closest('.hist-more')) {
      openSession(state.activeProjectId, histRow.dataset.session);
      return;
    }
    const rmRef = e.target.closest('[data-rm-ref]');
    if (rmRef) {
      state.liveRefs.splice(Number(rmRef.dataset.rmRef), 1);
      render();
      return;
    }
  });

  $('projectNewBtn').addEventListener('click', () => enterDraft(state.activeProjectId));
  $('convNewBtn').addEventListener('click', () => enterDraft(state.activeProjectId));
  $('worktreeBtn').addEventListener('click', () => {
    state.worktreeMode = !state.worktreeMode;
    renderComposerHat();
  });
  $('addRefBtn').addEventListener('click', () => {
    const ref = '@ README.md';
    if (!state.liveRefs.includes(ref)) state.liveRefs.push(ref);
    render();
  });
  $('chatInput').addEventListener('input', (e) => {
    state.liveText = e.currentTarget.value;
    renderWorkspaceTree();
    renderProjectHistory();
    $('restoreFirst').disabled = hasLiveDraftContent();
    if (!currentSession()?.first || !currentSession().running) $('sendBtn').disabled = !state.liveText.trim();
  });
  $('chatInput').addEventListener('keydown', (e) => {
    if (e.key === 'Enter' && !e.shiftKey && !e.isComposing) {
      e.preventDefault();
      sendCurrentMessage();
    }
  });
  $('runtimeSel').addEventListener('change', (e) => { state.liveRuntime = e.currentTarget.value; });
  $('modelSel').addEventListener('change', (e) => { state.liveModel = e.currentTarget.value; });
  $('sendBtn').addEventListener('click', (event) => {
    if (event.detail > 1) return;
    const s = currentSession();
    if (s?.first && s.running) settleFirst(s, '停止');
    else sendCurrentMessage();
  });
  $('restoreFirst').addEventListener('click', () => {
    const draft = state.savedDrafts[state.activeProjectId];
    if (!draft?.retained || hasLiveDraftContent()) return;
    state.savedDrafts[state.activeProjectId] = draft.retained;
    state.draftActive = false;
    enterDraft(state.activeProjectId);
  });
  $('wsSearchInput').addEventListener('input', (e) => { state.wsSearch = e.currentTarget.value; renderWorkspaceTree(); });
  $('wsSearchClear').addEventListener('click', () => { state.wsSearch = ''; $('wsSearchInput').value = ''; renderWorkspaceTree(); });
  $('histSearchInput').addEventListener('input', (e) => { state.histSearch = e.currentTarget.value; renderProjectHistory(); });
  $('histSearchClear').addEventListener('click', () => { state.histSearch = ''; $('histSearchInput').value = ''; renderProjectHistory(); });
  $('themeBtn').addEventListener('click', () => {
    const next = document.documentElement.dataset.theme === 'dark' ? 'light' : 'dark';
    document.documentElement.dataset.theme = next;
  });
  $('mobileListBtn').addEventListener('click', () => {
    document.body.dataset.mobileOpen = document.body.dataset.mobileOpen === 'true' ? 'false' : 'true';
  });

  /* 初始化 URL 参数 */
  const q = new URLSearchParams(location.search);
  const initTheme = q.get('theme');
  if (initTheme === 'dark' || initTheme === 'light') document.documentElement.dataset.theme = initTheme;
  const initScene = q.get('scene') || 'workspace-code-draft';
  applyScene(initScene);
  const initView = q.get('view');
  if (initView === 'workspace' || initView === 'project') {
    state.view = initView;
    render();
  }
})();
