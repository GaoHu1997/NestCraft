(() => {
  'use strict';
  const params = new URLSearchParams(location.search);
  if (params.get('scene') !== 'reverse-v6') return;

  const scenarios = {
    create: '尚未开始',
    running: '自动取证与生成中',
    retrying: '模型请求自动重试中',
    partial: '部分完成并已自动写入',
    completed: '已完成并写入需求',
    authError: '认证失败，已自动降级',
    sourceChanged: '源码变化，已保留已完成结果'
  };
  const domains = [
    { name: '用户预约与角色权限', path: 'src/modules/booking/', state: 'done', count: '8 个场景' },
    { name: '取消、改期与规则校验', path: 'src-tauri/src/commands/booking.rs', state: 'done', count: '6 个场景' },
    { name: '提醒任务与异步回调', path: 'src-tauri/src/jobs/reminders.rs', state: 'pending', count: '等待重试' },
    { name: '容量保护与并发边界', path: 'src-tauri/src/commands/slots.rs', state: 'done', count: '4 个场景' },
    { name: '共享身份和组织权限', path: 'src/modules/members/', state: 'done', count: '3 个场景' }
  ];
  const labels = { done: '已取证', running: '处理中', retry: '自动重试', pending: '待处理', failed: '已跳过并记录' };
  const safe = value => String(value).replace(/[&<>"']/g, character => ({
    '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;'
  })[character]);
  const dialog = document.createElement('dialog');
  dialog.className = 'reverse-v6';
  dialog.setAttribute('aria-labelledby', 'v6Title');
  document.body.append(dialog);
  const toast = message => {
    const target = document.querySelector('#toast');
    if (target) {
      target.textContent = message;
      target.hidden = false;
      setTimeout(() => { target.hidden = true; }, 1800);
    }
  };
  let scenario = params.get('state') in scenarios ? params.get('state') : 'create';
  const query = selector => dialog.querySelector(selector);

  function domainRows() {
    return domains.map((domain, index) => {
      let state = scenario === 'create' ? 'pending' : domain.state;
      if (scenario === 'running' && index === 2) state = 'running';
      if (scenario === 'running' && index > 2) state = 'pending';
      if (scenario === 'retrying' && index === 2) state = 'retry';
      if (scenario === 'retrying' && index > 2) state = 'pending';
      if (scenario === 'partial' && index === 2) state = 'failed';
      if (scenario === 'authError' && index === 2) state = 'failed';
      if (scenario === 'sourceChanged' && index === 3) state = 'pending';
      return `<div class="v6-domain" data-state="${state}"><i aria-hidden="true"></i><span><b>${safe(domain.name)}</b><small>${safe(domain.path)}</small></span><strong>${safe(state === 'running' ? '生成中' : labels[state] || domain.count)}</strong></div>`;
    }).join('');
  }

  function notice() {
    const notices = {
      create: ['info', '运行结束后自动校验并写入可确定的 Epic、Feature、Story，并补齐 PRD、LLD、DB 与适用的 UI 资料；不等待人工审核或接纳。'],
      running: ['info', '完整取证的业务范围先独立校验和写入；未读范围继续保留在总清单中。'],
      retrying: ['alert', '模型返回 429。当前范围将在 8 秒后自动重试；其他独立范围继续运行，已封存结果不会重算。'],
      partial: ['alert', '一个范围连续失败后已跳过，其他结果已写入需求。失败范围和未核证据已记录，流程已结束。'],
      completed: ['success', '结构、证据、父链与本地修改保护均通过；新增和安全更新已写入，需求树回读一致；PRD、LLD、DB 与适用的 UI 资料已生成并通过回读。'],
      authError: ['alert', '认证错误不可重试。该范围已记录为未完成，其余范围继续并已写入；流程不会等待人工确认。'],
      sourceChanged: ['alert', '检测到源码指纹变化。受影响范围停止复用，已核验且写入的结果保留，其他未受影响范围可继续。']
    };
    const [kind, text] = notices[scenario];
    return `<div class="v6-notice" data-kind="${kind}" role="${kind === 'info' || kind === 'success' ? 'status' : 'alert'}">${safe(text)}</div>`;
  }

  function outcomes() {
    const counts = scenario === 'completed'
      ? [['新增 Epic / Feature / Story', '2 / 5 / 11'], ['已复用', '18'], ['安全更新', '3'], ['保留本地修改', '2']]
      : [['新增 Epic / Feature / Story', '1 / 3 / 8'], ['已复用', '12'], ['安全更新', '2'], ['保留本地修改', '2']];
    return counts.map(([label, value]) => `<div class="v6-outcome"><span>${safe(label)}</span><b>${safe(value)}</b></div>`).join('');
  }

  function render() {
    const isTerminal = ['partial', 'completed', 'authError', 'sourceChanged'].includes(scenario);
    const failed = ['partial', 'authError'].includes(scenario);
    const log = scenario === 'retrying'
      ? '09:42:11  booking/reserve.tsx · 证据已封存\n09:42:18  reminders.rs · HTTP 429 / rate_limit\n09:42:18  已保留 attempt 1；下次重试 09:42:26\n09:42:19  slots.rs · 证据已封存'
      : scenario === 'create'
        ? '结果写入模式：自动\n目标：当前项目需求树\n不覆盖：人工修改、人工删除、未选字段与历史记录'
        : '09:42:11  booking/reserve.tsx · 证据已封存\n09:42:16  slots.rs · 行为已校验\n09:42:20  需求树写入回执已验证\n09:42:21  运行结束：' + scenarios[scenario];
    const domainsMarkup = domainRows();
    dialog.innerHTML = `<header class="v6-header"><div><h2 id="v6Title">代码逆向与需求自动更新</h2><small>reverse@6 · 分范围取证 · 自动校验 · 自动写入 · 设计资料补齐</small></div><label class="v6-state-label">演示状态<select class="v6-state" aria-label="演示状态">${Object.entries(scenarios).map(([key, label]) => `<option value="${key}" ${key === scenario ? 'selected' : ''}>${safe(label)}</option>`).join('')}</select></label></header>
      <div class="v6-summary"><div><strong>${safe(scenarios[scenario])}</strong><p>${scenario === 'create' ? '同一运行最多三轮，达到完整或预算边界后自动结束' : '项目：预约服务　·　源码快照：a93c…37fd　·　运行：run-2026-12-16-014'}</p></div><span class="v6-auto-badge"><i></i>自动接纳已启用</span></div>
      ${notice()}
      <div class="v6-body"><section class="v6-pane" aria-label="源码与处理规则"><article class="v6-card"><div class="v6-card-title"><h3>本次源码范围</h3><small>冻结后不可被运行修改</small></div><div class="v6-source-list" tabindex="0" aria-label="源码路径范围">${['src/modules/booking/ · 274 文件', 'src-tauri/src/commands/ · 188 文件', 'src-tauri/src/jobs/ · 64 文件', 'public/ · 32 文件', 'docs/、tests/、凭据 · 排除'].map((item, index) => `<div><code>${safe(item)}</code><span>${index === 4 ? '安全排除' : '已绑定'}</span></div>`).join('')}</div><div class="v6-meta"><span>来源 hash 已固定</span><span>需求基线已读取</span><span>人工删除不会复活</span></div></article>
        <article class="v6-card"><div class="v6-card-title"><h3>自动对账规则</h3><small>仅处理可证明的差异</small></div><div class="v6-rule-list"><p><b>相同行为</b><span>复用原需求，零写入</span></p><p><b>代码新增或仅代码变化</b><span>通过证据和 CAS 后自动写入</span></p><p><b>本地人工修改</b><span>保留本地正文并记录差异</span></p><p><b>冲突或归属不明</b><span>保存待核记录，继续其他项</span></p></div></article>
        <article class="v6-card"><div class="v6-card-title"><h3>同时生成的追踪资料</h3><small>缺失视为未完成，不等待人工确认</small></div><div class="v6-rule-list"><p><b>PRD</b><span>业务目标、范围、流程、规则与待确认项</span></p><p><b>方案（LLD）</b><span>架构、模块、接口契约、调用关系与限制</span></p><p><b>数据模型（DB）</b><span>实体、字段、关系、约束、索引与迁移；无持久化可说明不适用</span></p><p><b>UI</b><span>页面、导航、交互与状态；无前端项目可省略 UI</span></p></div></article></section>
        <section class="v6-pane" aria-label="取证进度与写入结果"><article class="v6-card"><div class="v6-card-title"><h3>业务范围进度</h3><small>独立重试，不重跑已完成范围</small></div><div class="v6-domain-list" tabindex="0" aria-label="业务范围进度">${domainsMarkup}</div><div class="v6-retry-detail" ${scenario === 'retrying' ? '' : 'hidden'}><strong>429 · 正在自动退避</strong><span>第 2 / 5 次　·　Retry-After 未提供，8 秒后重试　·　原截止时间不变</span></div></article>
          ${isTerminal ? `<article class="v6-card"><div class="v6-card-title"><h3>需求树写入结果</h3><small>${failed ? '未完成范围保留在运行记录' : '写入后已从平台重新读取核对'}</small></div><div class="v6-outcomes">${outcomes()}</div><p class="v6-safe-note">${failed ? '1 个范围未完成；有效成果已写入。无需点击审核或接纳。' : '没有重复项；已有人工内容、状态和父链保持。'}</p></article>` : ''}
          <div class="v6-log" tabindex="0" aria-label="自动重试与写入日志">${safe(log)}</div></section></div>
      <footer><span>完成后直接到需求页查看需求与设计资料；不弹确认、不等待接纳。</span><button data-v6="close">关闭</button>${isTerminal ? '<button class="primary" data-v6="open">打开需求</button>' : `<button class="primary" data-v6="start">${scenario === 'create' ? '开始自动逆向' : '继续自动处理'}</button>`}</footer>`;
    query('.v6-state').addEventListener('change', event => { scenario = event.target.value; render(); });
    query('[data-v6="close"]').addEventListener('click', () => dialog.close());
    const open = query('[data-v6="open"]');
    if (open) open.addEventListener('click', () => {
      dialog.close();
      document.querySelector('[data-action="requirements"]')?.click();
    });
    const start = query('[data-v6="start"]');
    if (start) start.addEventListener('click', () => {
      scenario = 'running';
      render();
      setTimeout(() => {
        if (scenario === 'running') { scenario = 'completed'; render(); }
      }, 650);
    });
  }

  render();
  dialog.showModal();
})();
