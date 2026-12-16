(() => {
  'use strict';
  const params = new URLSearchParams(location.search);
  const scene = params.get('scene');
  const isV5 = scene === 'reverse-v5';
  if (!['reverse-v5', 'reverse-reconcile'].includes(scene)) return;
  const scenarios = {
    create: '新建 v5', running: '正在取证', partial: '部分结果可审', failed: '一组失败',
    paused: '可继续补扫', limit: '已到三轮上限', stale: '源码已变化', unreadable: '源码无权限',
    noSource: '未选源码'
  };
  const domains = [
    { name: '预订入口与角色权限', path: 'src/modules/booking/reserve.tsx', complete: '6 个行为' },
    { name: '取消与退款处理', path: 'src-tauri/src/commands/booking.rs', complete: '4 个行为' },
    { name: '通知与异步回调', path: 'src-tauri/src/jobs/reminders.rs', complete: '未完成' },
    { name: '设置与共享能力', path: 'src/modules/settings/', complete: '待补扫' },
    { name: '时段容量与并发保护', path: 'src-tauri/src/commands/slots.rs', complete: '待核' },
    { name: '角色与组织关系', path: 'src/modules/members/', complete: '待核' },
    { name: '支付结果通知', path: 'src-tauri/src/jobs/payments.rs', complete: '待核' },
    { name: '外部日历同步', path: 'src-tauri/src/integrations/calendar.rs', complete: '待核' }
  ];
  const safe = value => String(value).replace(/[&<>"']/g, character => ({
    '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;'
  })[character]);
  const dialog = document.createElement('dialog');
  dialog.className = 'reverse-v5';
  dialog.setAttribute('aria-labelledby', 'v5Title');
  document.body.append(dialog);
  const launcher = document.createElement('button');
  launcher.className = 'reverse-v5-launch';
  launcher.textContent = 'v5 逆向设置';
  document.querySelector('.appbar .demo')?.insertAdjacentElement('afterend', launcher);
  launcher.addEventListener('click', () => { render(); dialog.showModal(); });
  let scenario = params.get('state') in scenarios ? params.get('state') : 'create';
  let round = 1;
  const q = selector => dialog.querySelector(selector);

  function setScenario(next) {
    scenario = next;
    if (next === 'create') round = 1;
    render();
  }

  function getDomains() {
    if (scenario === 'create') return domains.map((item, index) => ({ ...item, state: 'pending', index }));
    if (scenario === 'running') return domains.map((item, index) => ({ ...item, state: index < 2 ? 'done' : index === 2 ? 'running' : 'pending', index }));
    if (scenario === 'partial') return domains.map((item, index) => ({ ...item, state: index < 2 ? 'done' : index === 2 ? 'blocked' : 'pending', index }));
    if (scenario === 'failed') return domains.map((item, index) => ({ ...item, state: index === 1 ? 'blocked' : index < 1 ? 'done' : 'pending', index }));
    return domains.map((item, index) => ({ ...item, state: index < 3 ? 'done' : 'pending', index }));
  }

  function stateNotice() {
    const notices = {
      create: ['info', '默认使用 reverse@5。保存的 v4 流程维持原版本与节点；新建不会升级旧实例。'],
      running: ['info', '正在核实当前冻结源码。完整域会先保留为待审候选；未完成范围仍在总分母中。'],
      partial: ['alert', '第 1 轮已部分完成：已有 10 个可核实行为可审，通知回调与设置入口仍未核清。没有将部分结果标成全仓完成。'],
      failed: ['alert', '取消与退款域遇到读取失败。保留已封存入口；失败域不丢弃，也不生成无证据故事。'],
      paused: ['info', '上次停在第 2 轮。继续前先复核项目、分支、权限、源码与依赖；只复用重新核实过的事实。'],
      limit: ['alert', '本批已用 3/3 轮。已核场景可继续审核；剩余入口列在缺口中。可确认新批次，但会重新复核预算与权限。'],
      stale: ['alert', '源码清单或依赖已变化。旧事实未获复核，不能直接复用；先查看受影响入口并重新取证。'],
      unreadable: ['alert', '无法读取选定源码或确认权限。扫描已停止；不会把读取失败当作空项目或生成空需求树。'],
      noSource: ['alert', '尚未选择可发送的源码范围。选择范围并预览清单后才能开始。']
    };
    const [role, text] = notices[scenario];
    return `<div class="v5-notice" role="${role}">${safe(text)}</div>`;
  }

  function render() {
    const data = getDomains();
    const done = data.filter(item => item.state === 'done').length;
    const canReview = ['partial', 'failed', 'paused', 'limit'].includes(scenario);
    const canContinue = ['partial', 'failed', 'paused'].includes(scenario) && round < 3;
    const rows = data.map(item => `<div class="v5-domain" data-state="${item.state}"><i class="v5-dot" aria-hidden="true"></i><span><b>${safe(item.name)}</b><br><small>${safe(item.path)}</small></span><small>${safe(item.state === 'done' ? item.complete : item.state === 'running' ? '取证中' : item.state === 'blocked' ? '需处理' : '待核')}</small></div>`).join('');
    const files = ['src/modules/', 'src-tauri/src/', 'public/', '.github/workflows/', 'docs/（排除）', 'tests/（排除）'];
    const logs = scenario === 'create' ? '来源：预约服务 / 当前分支\n将冻结包含未提交修改的源码清单。\n排除：需求文档、测试记录、旧逆向候选与凭证。' : Array.from({ length: 16 }, (_, index) => `R-${String(round).padStart(2, '0')} · ${data[index % data.length].name} · ${index < done ? '事实已核实并封存' : '仍计入未核范围'}`).join('\n');
    dialog.innerHTML = `<header><div><h2 id="v5Title">多轮代码逆向</h2><small>来源冻结 · 候选分轮封存 · 人工审核后单独接纳</small></div><select class="v5-state" aria-label="演示页面状态">${Object.entries(scenarios).map(([key, label]) => `<option value="${key}" ${key === scenario ? 'selected' : ''}>演示：${label}</option>`).join('')}</select></header>
      <div class="v5-progress"><div><strong>${scenario === 'create' ? 'reverse@5 · 新建模板' : `当前批次 · 第 ${round} 轮`}</strong><p class="v5-muted">状态：${safe(scenarios[scenario])}　·　${scenario === 'create' ? '本次运行最多 3 轮（含首次）' : `${done} / ${data.length} 个范围已核实`}</p></div><button data-v5="review" ${canReview ? '' : 'disabled'}>查看待审候选</button></div>
      <div class="v5-rounds">${[1, 2, 3].map((value, index) => `<span data-state="${value < round || scenario === 'limit' && value <= 3 ? 'done' : ''}" ${value === round ? 'aria-current="step"' : ''}><i>${value < round || scenario === 'limit' ? '✓' : value}</i>第 ${value} 轮</span>${index < 2 ? '<small aria-hidden="true">→</small>' : ''}`).join('')}<small>完整即可提前结束</small></div>
      ${stateNotice()}
      <div class="v5-body"><section class="v5-pane"><div class="v5-card"><h3>新建模板与旧流程</h3><div class="v5-templates"><button class="v5-template" aria-pressed="true"><b>逆向 · reverse@5</b><small>默认版本 · 支持分轮取证与差异审核</small></button><button class="v5-template v5-disabled" aria-pressed="false" disabled><b>已保存流程 · reverse@4</b><small>保留原节点与登记行为；仅在原实例中继续</small></button></div></div><div class="v5-card"><h3>源码范围</h3><p>项目：预约服务　·　分支：当前工作区　·　未提交内容会包含在冻结清单</p><div class="v5-source-list" tabindex="0" aria-label="选中的源码目录">${files.map((file, index) => `<label><input type="checkbox" ${index < 3 ? 'checked' : ''} ${index >= 3 || scenario !== 'create' ? 'disabled' : ''}><code>${safe(file)}</code><span>${[274, 188, 32, 8, 0, 0][index]} 个文件</span></label>`).join('')}</div><div class="v5-source-meta"><span>合成清单 SHA-256 · 9c44…72ae</span><span>权限已核对</span><span>排除 docs/、tests/ 与凭证</span></div></div></section>
      <section class="v5-pane"><div class="v5-card"><h3>取证与缺口</h3><div class="v5-metrics"><div><b>${done}</b><small>已核实范围</small></div><div><b>${data.length - done}</b><small>未核／失败</small></div><div><b>${done ? done * 3 : 0}</b><small>待审行为</small></div></div></div><div class="v5-domain-list" tabindex="0" aria-label="业务范围进度">${rows}</div><div class="v5-log" tabindex="0" aria-label="运行与恢复记录">${safe(logs)}</div></section></div>
      <footer><span class="v5-footer-note">候选生成与评审不写正式需求；提交前逐项预览并复核。</span><button data-v5="close">关闭</button><button data-v5="continue" ${canContinue ? '' : 'disabled'}>${scenario === 'create' ? '开始首轮取证' : canContinue ? '复核后继续补扫' : '继续补扫'}</button></footer>`;
    q('.v5-state').addEventListener('change', event => { round = event.target.value === 'limit' ? 3 : ['paused', 'stale'].includes(event.target.value) ? 2 : 1; setScenario(event.target.value); });
    q('[data-v5="close"]').addEventListener('click', () => dialog.close());
    q('[data-v5="review"]').addEventListener('click', () => {
      const review = document.querySelector('.reverse-reconcile');
      dialog.close();
      if (review && !review.open) review.showModal();
    });
    q('[data-v5="continue"]').addEventListener('click', () => {
      if (scenario === 'create') { round = 1; setScenario('running'); }
      else if (round < 3) { round += 1; setScenario(round === 3 ? 'limit' : 'partial'); }
    });
  }

  render();
  if (isV5) dialog.showModal();
})();
