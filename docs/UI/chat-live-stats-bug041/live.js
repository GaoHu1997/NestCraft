/* UI-BUG041-v1。使用固定合成事件，所有计时仅用于评审。 */
(() => {
  const $ = (selector) => document.querySelector(selector);
  const symbols = {
    agents: 'M16 21v-2a4 4 0 0 0-4-4H6a4 4 0 0 0-4 4v2M16 3a4 4 0 0 1 0 8M22 21v-2a4 4 0 0 0-3-4M13 7a4 4 0 1 1-8 0 4 4 0 0 1 8 0Z',
    gauge: 'M3 18a10 10 0 1 1 18 0M12 12l5-5',
    plus: 'M12 5v14M5 12h14', stop: 'M7 7h10v10H7Z',
    down: 'm6 9 6 6 6-6', right: 'm9 6 6 6-6 6',
  };
  const icon = (name) => `<svg viewBox="0 0 24 24" aria-hidden="true"><path d="${symbols[name]}"/></svg>`;
  document.querySelectorAll('[data-symbol]').forEach((node) => { node.innerHTML = icon(node.dataset.symbol); });

  const scenario = $('#scenario');
  const agentMenu = $('#agent-menu');
  const statMenu = $('#stat-popup');
  const agentTrigger = $('#agent-trigger');
  const statTrigger = $('#stats-trigger');
  const taskTitles = ['读取示例配置', '核对接口字段', '检查测试范围'];
  const stages = ['已受理发送，等待首个生成事件。', '开始生成第一步。', '已收到首个生成增量。', '已闭合第一步，后续生成仍在运行。', '本轮已闭合。'];
  let phase = 0;
  let since = performance.now();
  let finishedAt = null;
  let stoppedAt = null;
  let boundaries = [];
  let replay;
  let selected;

  const seconds = (ms) => `${Math.floor(ms / 1000)} 秒`;
  const elapsed = () => stoppedAt ?? finishedAt ?? performance.now() - since;
  const complete = () => phase === 4 && stoppedAt === null;
  const active = () => phase < 4 && stoppedAt === null;

  function rows() {
    if (!['dispatch', 'long'].includes(scenario.value) || phase === 0) return [];
    const first = {
      title: taskTitles[0], source: phase >= 2 ? 'Codex' : '请求 Codex', started: phase >= 2,
      status: complete() ? '成功' : stoppedAt !== null ? (phase >= 2 ? '已停止' : '派发已取消') : phase >= 2 ? '运行中' : '派发中',
      tokens: complete() ? '640 tok' : phase >= 3 ? '480 tok · 已上报' : '未上报',
      duration: phase >= 2 ? seconds(Math.max(0, elapsed() - boundaries[2])) : '未启动',
      tone: complete() ? 'good' : active() ? 'running' : '',
    };
    const extra = { status: phase >= 2 ? '启动失败' : stoppedAt !== null ? '派发已取消' : '派发中',
      duration: '未启动', tokens: '未上报', tone: phase >= 2 ? 'bad' : 'running' };
    const base = [first, { ...extra, title: taskTitles[1], source: '请求 Claude' }, { ...extra, title: taskTitles[2], source: '请求 Grok' }];
    return scenario.value === 'long' ? base.concat(Array.from({length: 14}, (_, i) => ({ ...extra, title: `示例派发 ${i + 4}`, source: '请求 CLI' }))) : base;
  }

  function renderAgents(updateLists) {
    const agents = rows();
    const started = agents.filter((row) => row.started).length;
    const pending = agents.filter((row) => row.status === '派发中').length;
    const failed = agents.filter((row) => row.status === '启动失败').length;
    $('.agent-anchor').hidden = !agents.length;
    const summary = [started ? `${started} 子智能体` : '', pending ? `${pending} 派发中` : '', failed ? `${failed} 启动失败` : ''].filter(Boolean).join(' · ');
    $('#agent-count').textContent = summary || `${agents.length} 派发记录`;
    $('#agent-summary').textContent = summary || '仅本会话';
    if (updateLists) {
      const list = $('.agent-list');
      const offset = list.scrollTop;
      const focused = document.activeElement?.dataset.agent;
      const opened = [...document.querySelectorAll('#calls details[open]')].map((node) => node.dataset.call);
      list.innerHTML = agents.map((row, i) => `<button type="button" class="agent-row" data-agent="${i}"><span class="cli-badge" aria-hidden="true">${row.started ? '<img src="../workbench-v4/brand-icons/codex.svg" alt="">' : icon('agents')}</span><span class="agent-main"><b>${row.title}</b><small>${row.source} <span class="state ${row.tone}">· ${row.status}</span></small></span><span class="agent-usage"><b>${row.tokens}</b><span data-duration="${i}"></span></span>${icon('right')}</button>`).join('');
      list.scrollTop = offset;
      if (focused != null) list.querySelector(`[data-agent="${focused}"]`)?.focus({ preventScroll: true });
      $('#calls').innerHTML = agents.map((row, i) => `<details class="agent-card" data-call="${i}" ${opened.includes(String(i)) ? 'open' : ''}><summary><span class="glyph">${icon('agents')}</span><span>子智能体调用</span><span class="task-name">${row.title}</span><span class="state ${row.tone}">${row.status}</span>${icon('right')}</summary><div class="call-details">${row.source} · ${row.status === '启动失败' ? '当前调度入口未启动该 CLI' : row.tokens}</div></details>`).join('');
    }
    document.querySelectorAll('[data-duration]').forEach((node, i) => { node.textContent = agents[i]?.duration ?? ''; });
    if (selected != null && agents[selected]) {
      const row = agents[selected];
      $('.agent-detail span').textContent = `${row.title} · ${row.source} · ${row.status} · ${row.status === '启动失败' ? '当前调度入口未启动该 CLI' : `${row.duration} · ${row.tokens}`}`;
    }
  }

  function renderStats() {
    const limited = scenario.value === 'limited';
    const empty = scenario.value === 'empty';
    const steps = limited ? null : phase >= 4 ? 2 : phase >= 3 ? 1 : 0;
    const flow = complete() && !limited ? '83 tok/s' : active() && phase >= 2 ? '~96 tok/s' : '';
    const toolMs = !limited && phase >= 2 ? (boundaries[3] ?? elapsed()) - boundaries[2] : null;
    const duration = phase >= 1 && !limited ? seconds(Math.max(0, elapsed() - boundaries[1] - (toolMs ?? 0))) : null;
    const stats = [
      ['会话轮次', `1 轮${active() ? '（本轮进行中）' : ''}`],
      ['执行步数', steps === null ? '未上报' : `${steps} 步${active() ? `已闭合${phase > 0 ? ' · 1 步进行中' : ''}` : ''}`],
      ['模型用时', duration ? `${duration}${active() ? '（已观测）' : ''}` : '未上报'],
      ['工具调用用时', toolMs === null ? '未上报' : `${seconds(toolMs)}${phase === 2 && active() ? '（观测中）' : '（已观测）'}`],
      ['本轮首 token（TTFT）', phase >= 2 && !limited ? `${(boundaries[2] / 1000).toFixed(1)} 秒` : '未上报'],
      ['输出速度（TPS）', flow ? `${flow}${active() ? '（生成中估算）' : '（本轮测量）'}` : '未上报'],
    ];
    $('.stats').hidden = empty;
    $('#stat-inline').textContent = ['1 轮', steps === null ? '' : `${steps} 步`, flow].filter(Boolean).join(' · ');
    $('#stat-scope').textContent = active() ? '本轮可观测 · 运行中' : '本轮可观测';
    const list = $('.stat-rows');
    if (!list.children.length) list.innerHTML = stats.map(([label]) => `<div><dt>${label}</dt><dd></dd></div>`).join('');
    list.querySelectorAll('dd').forEach((node, i) => { node.textContent = stats[i][1]; });
  }

  function render(updateLists = false) {
    const empty = scenario.value === 'empty';
    $('.messages').hidden = empty;
    $('#stop').disabled = empty || !active();
    $('#next').disabled = empty || !active();
    $('#play').disabled = empty;
    $('#work-state').textContent = active() ? `工作中 ${seconds(elapsed())}` : stoppedAt === null ? `已工作 ${seconds(elapsed())}` : '已停止';
    $('.user-bubble').textContent = ['dispatch', 'long'].includes(scenario.value) ? '派发 CLI 子智能体核对三个示例任务。' : '读取示例配置并汇报。';
    $('#activity').textContent = stoppedAt === null ? stages[phase] : '本轮已停止。';
    $('#reply').hidden = !complete();
    $('#reply').textContent = '示例任务已完成。';
    renderAgents(updateLists);
    renderStats();
  }

  function reset() {
    clearInterval(replay);
    phase = 0;
    since = performance.now();
    finishedAt = null;
    stoppedAt = null;
    boundaries = [];
    selected = null;
    $('.agent-detail').hidden = true;
    closeMenus();
    render(true);
  }

  function advance() {
    if (!active()) return;
    phase++;
    boundaries[phase] = elapsed();
    if (complete()) {
      finishedAt = boundaries[phase];
      clearInterval(replay);
    }
    render(true);
  }

  function closeMenus() {
    for (const [menu, trigger] of [[agentMenu, agentTrigger], [statMenu, statTrigger]]) {
      menu.hidden = true;
      trigger.setAttribute('aria-expanded', 'false');
    }
  }

  for (const [menu, trigger] of [[agentMenu, agentTrigger], [statMenu, statTrigger]]) {
    trigger.addEventListener('click', () => {
      const open = menu.hidden;
      closeMenus();
      menu.hidden = !open;
      trigger.setAttribute('aria-expanded', String(open));
    });
  }
  agentMenu.addEventListener('click', (event) => {
    const button = event.target.closest('[data-agent]');
    if (!button) return;
    selected = Number(button.dataset.agent);
    $('.agent-detail').hidden = false;
    $('.agent-detail').open = true;
    renderAgents(false);
  });
  document.addEventListener('click', (event) => {
    if (!event.target.closest('.agent-anchor, .popover, .stats, #next')) closeMenus();
  });
  document.addEventListener('keydown', (event) => {
    if (event.key !== 'Escape' || event.isComposing) return;
    const trigger = !agentMenu.hidden ? agentTrigger : !statMenu.hidden ? statTrigger : null;
    if (trigger) { closeMenus(); trigger.focus({ preventScroll: true }); }
  });
  $('#theme').onclick = (event) => {
    const dark = document.documentElement.dataset.theme === 'light';
    document.documentElement.dataset.theme = dark ? 'dark' : 'light';
    event.currentTarget.textContent = dark ? '浅色' : '深色';
  };
  $('#layout').onclick = (event) => {
    const workspace = $('.workspace');
    const sidebar = workspace.dataset.layout === 'workbench';
    workspace.dataset.layout = sidebar ? 'sidebar' : 'workbench';
    event.currentTarget.textContent = sidebar ? '切换工作台' : '切换侧栏';
  };
  $('#next').onclick = advance;
  $('#play').onclick = () => { reset(); replay = setInterval(advance, 2000); };
  $('#stop').onclick = () => { stoppedAt = elapsed(); clearInterval(replay); render(true); };
  scenario.onchange = reset;
  reset();
  setInterval(() => { if (active()) render(); }, 1000);
})();
