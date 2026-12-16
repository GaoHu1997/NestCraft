(() => {
  'use strict';
  const scene = new URLSearchParams(location.search).get('scene');
  if (!['reverse-reconcile', 'reverse-v5'].includes(scene)) return;

  const scenarios = {
    existing: '已有需求', empty: '从零开始', epic: '仅有史诗', scope: '史诗和特性差异', first: '首次比对', unchanged: '没有变化',
    edited: '仅本地修改', deleted: '本地已删除', unreadable: '本地需求读取失败',
    drift: '提交前被修改', readonly: '仅可查看', stalled: '取证中断', limit: '补漏到达上限',
    ambiguous: '归属不明确', budget: '预算耗尽',
    loading: '正在扫描', missing: '没有源码'
  };
  const scope = ['取消预约', '预约改期', '时段容量'];
  const parents = ['EPIC-01　可预约的社区活动', 'FEAT-011　预约主流程'];
  const scopeFields = [
    { key: 'outcome', id: 'EPIC-01', title: '史诗 · 服务对象', base: '社区居民', local: '已登记的社区居民', target: '社区居民与受邀访客',
      source: 'access/participant.ts · 8–9 行', code: 'return isResident(user) || hasInvitation(user);' },
    { key: 'ability', id: 'FEAT-011', title: '特性 · 预约范围', base: '仅限本人预约', local: '仅限本人预约', target: '允许本人和监护人代约',
      source: 'booking/owner.ts · 21–23 行', code: 'return isSelf(actor, attendee) ||\n  isGuardian(actor, attendee);' }
  ];
  const evidence = {
    cancel: ['booking/cancel.ts · 42–47 行', 'const hoursUntilStart = (activity.startsAt - clock.now()) / (60 * 60 * 1000);\nif (hoursUntilStart < cutoffHours) {\n  return reject("已过取消时限");\n}\nreturn releaseBooking(booking);'],
    move: ['booking/change.ts · 18–25 行', 'if (!target.hasSpace()) return reject("名额不足");\nreturn transfer(booking, target);'],
    full: ['booking/reserve.ts · 31–36 行', 'if (slot.remaining === 0) {\n  return reject("名额不足");\n}\nreturn createBooking(slot);']
  };
  const escapeHtml = text => String(text).replace(/[&<>"']/g, character => ({
    '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;'
  })[character]);
  const hours = count => `活动开始前至少 ${count} 小时可取消`;
  const brief = text => escapeHtml(text.replace(/^活动开始前至少 (\d+ 小时)可取消$/, '$1'));
  const dialog = document.createElement('dialog');
  dialog.className = 'reverse-reconcile';
  dialog.setAttribute('aria-labelledby', 'reverseTitle');
  document.body.append(dialog);
  const launcher = document.createElement('button');
  launcher.className = 'reconcile-launch';
  launcher.textContent = '逆向结果演示';
  launcher.addEventListener('click', () => dialog.showModal());
  document.querySelector('.appbar .demo')?.insertAdjacentElement('afterend', launcher);
  const find = selector => dialog.querySelector(selector);
  let state;

  function reset(scenario) {
    const empty = ['empty', 'epic'].includes(scenario);
    const aligned = ['unchanged', 'scope', 'edited', 'deleted'].includes(scenario);
    const round = aligned || ['limit', 'readonly', 'drift', 'ambiguous'].includes(scenario) ? 3 : scenario === 'stalled' ? 2 : 1;
    state = {
      scenario, round, checked: ['loading', 'missing', 'unreadable'].includes(scenario) ? 0 : ['limit', 'stalled'].includes(scenario) ? 1 : round,
      base: scenario === 'first' || empty ? null : { code: aligned ? 6 : 24, local: hours(aligned ? 6 : 24) },
      current: 6, local: empty ? null : hours(aligned && scenario !== 'edited' ? 6 : 12),
      haveEpic: scenario !== 'empty', haveFeature: !empty, haveMove: aligned && scenario !== 'deleted', haveBooking: !empty, haveCapacity: aligned,
      choices: {}, decisions: {}, drafts: {}, draftChanged: false, scopeFields: scopeFields.map(item => ({ ...item })),
      selected: scenario === 'scope' ? 'outcome' : ['ambiguous', 'deleted'].includes(scenario) ? 'move' : 'cancel',
      preview: false, message: '', blocked: false
    };
    render();
  }

  function rows() {
    const items = [];
    if (state.scenario === 'scope') {
      for (const field of state.scopeFields) {
        items.push({ ...field, kind: 'change', label: field.base === field.local ? '代码变更' : '双方修改' });
      }
    }
    const localOnly = state.base?.code === state.current && state.base.local !== state.local;
    const cancelLabel = state.base === null ? '首次差异' : localOnly ? '仅本地修改' : state.base.local !== state.local ? '双方修改' : '代码变更';
    if (state.checked) items.push({
      key: 'cancel', id: 'STORY-0104', title: state.local ? '取消预约时限' : '取消预约与名额回补',
      kind: !state.local ? 'create' : state.local === hours(state.current) ? 'same' : localOnly ? 'preserved' : 'change',
      label: cancelLabel, target: hours(state.current),
      story: '参与者希望取消自己的有效预约，让其他人可以使用空出的名额。',
      criterion: `给定有效预约，当距开始还有至少 ${state.current} 小时且参与者取消时，则取消成功并释放名额。`
    });
    if (state.checked >= 2) items.push({
      key: 'move', id: state.scenario === 'ambiguous' ? '待定位' : 'STORY-0106', title: '改期到其他时段',
      kind: state.scenario === 'ambiguous' ? 'unknown' : state.scenario === 'deleted' ? 'deleted' : state.haveMove ? 'same' : 'create',
      story: '参与者希望更换预约时段，保留原有预约信息。',
      criterion: '给定已有预约，当参与者改到有余位的新时段，则占用新时段并释放原时段。目标已满时保留原预约。'
    });
    if (state.checked >= 3) items.push({
      key: 'full', id: 'STORY-0105', title: state.haveBooking ? '满额时拒绝预约' : '选择时段并预约',
      kind: state.haveCapacity ? 'same' : state.haveBooking ? 'append' : 'create',
      story: '参与者希望预约有余位的时段，在时段已满时得到明确提示。',
      criterion: `${state.haveBooking ? '' : '给定时段有余位，当参与者提交预约，则创建预约。'}给定时段已满，当参与者提交预约，则提示名额不足，不创建预约。`
    });
    if (state.checked === 3 && !['empty', 'epic', 'unchanged', 'scope', 'edited', 'deleted'].includes(state.scenario)) {
      items.push({ key: 'local', id: 'STORY-0107', title: '预约前短信提醒', kind: 'local' });
    }
    return items.map(item => {
      if (state.decisions[item.key]) return { ...item, kind: 'handled', label: state.decisions[item.key] };
      return { ...item, label: { create: '新增故事', append: '补验收条件', local: '本地独有', same: '已复用', unknown: '待核实', deleted: '本地已删除' }[item.kind] || item.label };
    });
  }

  const actionable = item => ['change', 'create', 'append'].includes(item.kind);
  const selection = () => rows().filter(item => actionable(item) && state.choices[item.key]);
  const locked = () => state.scenario === 'readonly' || state.blocked;
  const chosenText = item => state.choices[item.key] === 'merge' ? state.drafts[item.key].trim() : item.target;
  const localText = item => item.local ?? state.local;
  function counts(items) {
    const choices = items.map(item => state.choices[item.key]);
    const addedStories = choices.filter(choice => choice === 'create').length;
    const created = addedStories + (addedStories ? Number(!state.haveEpic) + Number(!state.haveFeature) : 0);
    const updates = choices.filter(choice => ['adopt', 'merge', 'append'].includes(choice)).length;
    const kept = choices.filter(choice => ['keep', 'reject'].includes(choice)).length;
    return `新增 ${created} 项 · 调整 ${updates} 处 · 保留或拒绝 ${kept} 项`;
  }

  function progress() {
    if (state.scenario === 'unreadable') return '<section class="rc-progress"><div><b>无法比对本地需求</b><p>本地需求未能完整读取。请检查项目路径与读取权限，再重新比对。</p></div></section>';
    const stopped = ['stalled', 'limit', 'missing', 'loading', 'budget'].includes(state.scenario);
    const remaining = scope.slice(state.checked).join('、');
    const note = {
      loading: '正在核实入口与实现，暂时没有可审结果。', missing: '没有可读取的产品源码。请核对项目目录与授权范围。',
      stalled: '改期证据缺页，本轮未取得新进展。请核实缺页后再补扫改期和时段容量。', limit: '已到本批上限。下次增补优先核查改期和时段容量。',
      budget: '预算已用完。已核结果保留，改期和时段容量等待后续授权。',
      readonly: '当前权限仅可查看，无法提交变更。'
    }[state.scenario] || (remaining ? `待查 ${remaining}。继续时保留已有选择。` : '已核对入口与故事。未见实现的本地需求会保留。');
    return `<section class="rc-progress"><div><b>${state.scenario === 'missing' ? '无法开始' : `第 ${state.round} / 3 轮`}</b><span>${state.scenario === 'missing' ? '' : `已核 ${state.checked} / 3 个业务范围`}</span>
      <p>${note}</p></div>${state.scenario === 'limit' ? '<button data-rc="continue-batch">模拟另开一批</button>' : state.checked < 3 ? `<button data-rc="next" ${stopped ? 'disabled' : ''}>继续补漏</button>` :
      `<div class="rc-rerun"><button data-rc="repeat">${state.blocked ? '重新比对' : '同版本复查'}</button>${state.current === 6 && !state.blocked ? '<button data-rc="update">模拟代码改为 2 小时</button>' : ''}</div>`}</section>`;
  }

  function rowButton(item) {
    const picked = state.choices[item.key];
    const badge = { keep: '保留本地', adopt: '采用建议', merge: '手工合并', create: '已选新增', append: '已选追加', reject: '不新增' }[picked];
    return `<button data-row="${item.key}" aria-pressed="${state.selected === item.key}"><span class="rc-type ${item.kind}">${badge || item.label}</span>
      <strong>${item.title}</strong><small>${item.kind === 'create' ? '拟用 ' : ''}${item.id}</small></button>`;
  }

  function decisionControls(item) {
    const options = item.kind === 'change' ? [['keep', '保留本地'], ['adopt', '采用代码规则'], ['merge', '手工合并']] :
      item.kind === 'create' ? [['create', '新增故事'], ['reject', '不新增']] : [['append', '只追加这条条件'], ['keep', '保留本地']];
    const current = state.choices[item.key] || '';
    return `<fieldset ${locked() ? 'disabled' : ''}><legend>如何处理</legend>
      ${item.key === 'cancel' && state.draftChanged ? '<p>比对依据已变化。手工稿已保留，请重新核对并选择处理方式。</p>' : ''}
      <div class="rc-options">${[...options, ['', '暂缓']].map(([value, label]) =>
      `<label><input name="decision" type="radio" value="${value}" ${current === value ? 'checked' : ''}>${label}</label>`).join('')}</div>
      ${current === 'merge' ? `<label class="rc-edit">合并后的内容<textarea rows="3" aria-label="合并后的内容">${escapeHtml(state.drafts[item.key])}</textarea><small>只修改所选字段。请输入与原文不同的内容。</small></label>` : ''}</fieldset>`;
  }

  function detail(item) {
    if (item.source) {
      const path = item.key === 'outcome' ? parents[0] : parents.join('　›　');
      const summary = `<small class="rc-path">${path}</small><h3>${item.title}</h3>`;
      if (!actionable(item)) return `${summary}<p>${item.label}。本地现值为「${escapeHtml(item.local)}」。保留所有下级编号和原有关系。</p>`;
      return `${summary}<p>仅核对本字段。代码体现了当前允许的参与方式，请确认是否符合产品要求。下级条目保持原样。</p>
        <div class="rc-versions"><div><small>上次确认</small><strong>${item.base}</strong></div>
        <div><small>本地需求</small><strong>${escapeHtml(item.local)}</strong></div><div><small>代码支持的范围</small><strong>${item.target}</strong></div></div>
        <details><summary>查看代码证据　${item.source}</summary><pre>${escapeHtml(item.code)}</pre><small>合成源码片段，仅演示证据定位</small></details>${decisionControls(item)}`;
    }
    const trail = `${parents.join('　›　')}　›　${item.id}`;
    const prefix = state.haveFeature ? '' : state.haveEpic ? '复用史诗，新增特性　' : '拟新增　';
    const header = `<small class="rc-path">${prefix}${trail}</small><h3>${item.title}</h3>`;
    if (item.kind === 'local') return `${header}<p>本地计划在预约前发送短信。当前范围没找到可核实的发送逻辑。保留原文、编号和状态，无需执行删除操作。</p>`;
    const [location, source] = evidence[item.key];
    const snippet = item.key === 'cancel' ? `const cutoffHours = ${state.current};\n${source}` : source;
    const proof = `<details><summary>查看代码证据　${location}</summary><pre>${escapeHtml(snippet)}</pre><small>合成源码片段，仅演示证据定位</small></details>`;
    if (item.kind === 'deleted') return `<small>上次关联　${trail}</small><h3>${item.title}</h3><p>这条故事已从本地删除。代码仍支持改期，原编号仅供核实。请核查删除记录与业务范围，本次不会重建故事。</p>${proof}`;
    if (item.kind === 'unknown') return `<small>待确认归属</small><h3>${item.title}</h3><p>「用户自助改期」和「客服代办改期」都使用这一处理逻辑。现有证据无法确认发起人。下一步需要核查调用入口和角色权限。</p><p>本项暂不新增、不合并。其他已核实的差异仍可单独处理。</p>${proof}`;
    if (!actionable(item) && item.kind !== 'preserved') return `${header}<p>${item.label}。${item.key === 'cancel' ? `当前本地规则为「${escapeHtml(state.local || '未登记')}」。` : ''}同一差异无需再次处理。</p>${proof}`;
    let comparison;
    if (item.kind === 'change' || item.kind === 'preserved') {
      const previous = !state.base ? '无记录' : state.base.local === hours(state.base.code) ? `${state.base.code} 小时` : `本地 ${brief(state.base.local)}\n代码 ${state.base.code} 小时`;
      const reason = item.kind === 'preserved' ? '只有本地规则发生了修改，代码与上次相同。保留人工稿，无需再确认。' :
        state.base === null ? '首次比对，没有上次确认记录，无法判断哪边发生过修改。' : state.base.local !== state.local ? '双方修改了同一条取消规则，请决定本地需求保留哪个版本。' : '代码中的取消时限有变化，确认后才能调整本地规则。';
      comparison = `<p>${reason}</p>
        <div class="rc-versions"><div><small>上次确认</small><strong>${previous}</strong></div>
        <div><small>本地需求</small><strong>${brief(state.local)}</strong></div><div><small>当前代码</small><strong>${state.current} 小时</strong></div></div>
        <p>活动开始前至少预留的时间。人工备注「客服需留存取消原因」与历史验收记录保持原样。</p>`;
    } else {
      comparison = `<p>${item.story}</p>${item.kind === 'append' ? '<p>原故事已覆盖有余位时的预约，仅缺满额分支。</p>' : ''}
        <div class="rc-criterion"><b>${item.kind === 'append' ? '建议追加的验收条件' : '验收条件'}</b><p>${item.criterion}</p></div>`;
    }
    return `${header}${comparison}${proof}${actionable(item) ? decisionControls(item) : ''}`;
  }

  function previewLine(item) {
    const choice = state.choices[item.key];
    const description = {
      keep: '保留本地，记录这次决定，原文不变。', reject: '不新增，只记录这次决定。',
      create: `新增至 FEAT-011。${item.story} ${item.criterion}`, append: `追加验收条件。${item.criterion}`,
      adopt: `${localText(item)} → ${chosenText(item)}`, merge: `${localText(item)} → ${chosenText(item)}`
    }[choice];
    return `<article><b>${item.id}　${item.title}</b><p>${escapeHtml(description)}</p></article>`;
  }

  function treePreview(items) {
    const changed = items.filter(item => !['keep', 'reject'].includes(state.choices[item.key]));
    if (!changed.length) return '';
    const parentAction = (key, exists) => !exists ? '新增' : changed.some(item => item.key === key) ? '调整字段' : '复用';
    const branches = changed.filter(item => !item.source).map(item => {
      const action = { create: '新增', append: '追加条件', adopt: '调整规则', merge: '合并规则' }[state.choices[item.key]];
      return `<li><span>${action}</span>${item.id}　${item.title}</li>`;
    }).join('');
    const feature = branches || changed.some(item => item.key === 'ability') ?
      `<ul><li><span>${parentAction('ability', state.haveFeature)}</span> ${parents[1]}<ul>${branches}</ul></li></ul>` : '';
    return `<section class="rc-tree" aria-label="选中项的父子关系"><b>本次涉及的需求层级</b>
      <ul><li><span>${parentAction('outcome', state.haveEpic)}</span> ${parents[0]}${feature}</li></ul></section>`;
  }

  function render() {
    const items = rows();
    const open = items.filter(actionable);
    const settled = items.filter(item => ['handled', 'same', 'preserved'].includes(item.kind));
    const current = items.find(item => item.key === state.selected) || items[0];
    const selected = selection();
    const header = `<header><div><h2 id="reverseTitle">${state.preview ? '确认所选差异' : '逆向结果'}</h2><small>预约服务 · 合成演示</small></div>
      <select aria-label="切换演示场景" ${state.preview ? 'disabled' : ''}>${Object.entries(scenarios).map(([value, label]) => `<option value="${value}" ${state.scenario === value ? 'selected' : ''}>${label}</option>`).join('')}</select>
      <button class="icon-button" data-rc="theme" aria-label="切换明暗主题">◐</button><button class="icon-button" data-rc="close" aria-label="关闭逆向结果">×</button></header>`;
    const notice = state.message ? `<div class="rc-notice" ${state.blocked ? 'role="alert"' : 'role="status"'}>${escapeHtml(state.message)}</div>` : '';
    if (state.preview) {
      dialog.innerHTML = `${header}<div class="rc-preview"><h3>${counts(selected)}</h3><p>只处理本次选择。编号、未选内容和历史保留。演示不会写入项目。</p>
        ${treePreview(selected)}${selected.map(previewLine).join('')}</div>
        <footer><button data-rc="back">返回调整</button><button class="primary" data-rc="confirm">确认应用（演示）</button></footer>`;
      return;
    }
    const emptyMessage = { missing: '没有生成候选，已有需求保持原样。', unreadable: '无法确定已有条目。已暂停增补，不会按空树新建需求。' }[state.scenario];
    const panel = items.length ? `<div class="rc-columns"><nav aria-label="逆向差异"><h3>待处理 ${open.length} 项</h3>
      ${items.filter(item => !settled.includes(item)).map(rowButton).join('')}
      ${state.checked < 3 ? scope.slice(state.checked).map(title => `<p class="rc-wait">${title}　待核实</p>`).join('') : ''}
      ${settled.length ? `<details ${settled.includes(current) ? 'open' : ''}><summary>已处理或复用 ${settled.length} 项</summary>${settled.map(rowButton).join('')}</details>` : ''}
      </nav><section class="rc-detail" aria-label="差异详情">${detail(current)}</section></div>` : `<div class="rc-empty">${emptyMessage || '扫描中，正在读取业务入口…'}</div>`;
    dialog.innerHTML = `${header}${progress()}${notice}${panel}<footer><span>${counts(selected)}</span><button data-rc="preview" class="primary">预览所选（${selected.length}）</button></footer>`;
    find('[aria-pressed="true"]')?.scrollIntoView({ block: 'nearest' });
    updatePreview();
  }

  function updatePreview() {
    const selected = selection();
    find('[data-rc="preview"]').disabled = locked() || !selected.length || selected.some(item =>
      state.choices[item.key] === 'merge' && (!chosenText(item) || chosenText(item) === localText(item)));
  }

  function applyPreview() {
    state.preview = false;
    if (state.scenario === 'drift') {
      state.blocked = true;
      state.message = '预览后本地原件已被修改。本次没有写入，请重新比对后再选。';
      return;
    }
    const selected = selection();
    state.message = `演示已应用。${counts(selected)}。未选内容保持原样。`;
    for (const item of selected) {
      const choice = state.choices[item.key];
      if (choice === 'create') state.haveEpic = state.haveFeature = true;
      if (item.source && ['adopt', 'merge'].includes(choice)) state.scopeFields.find(field => field.key === item.key).local = chosenText(item);
      if (item.key === 'move' && choice === 'create') state.haveMove = true;
      if (item.key === 'full' && ['create', 'append'].includes(choice)) state.haveBooking = state.haveCapacity = true;
      if (item.key === 'cancel') {
        if (['adopt', 'merge', 'create'].includes(choice)) state.local = chosenText(item);
        if (state.local) state.base = { code: state.current, local: state.local };
        state.draftChanged = false;
      }
      delete state.drafts[item.key];
      state.decisions[item.key] = { keep: '已保留本地', reject: '已拒绝新增', create: '已新增', adopt: '已调整', merge: '已合并', append: '已追加' }[choice];
    }
    state.choices = {};
    state.selected = rows().find(actionable)?.key || 'cancel';
  }

  dialog.addEventListener('input', event => {
    if (event.target.matches('textarea')) {
      state.drafts[state.selected] = event.target.value;
      updatePreview();
    }
  });
  dialog.addEventListener('change', event => {
    if (event.target.matches('select')) return reset(event.target.value);
    if (event.target.name !== 'decision') return;
    state.choices[state.selected] = event.target.value;
    if (event.target.value === 'merge') state.drafts[state.selected] ??= localText(rows().find(item => item.key === state.selected));
    state.message = '';
    const scrollTop = find('.rc-detail').scrollTop;
    const expanded = find('.rc-detail details').open;
    render();
    find('.rc-detail details').open = expanded;
    find('.rc-detail').scrollTop = scrollTop;
    find('input:checked').focus({ preventScroll: true });
  });
  dialog.addEventListener('click', event => {
    const button = event.target.closest('button');
    if (!button || button.disabled) return;
    const action = button.dataset.rc;
    if (action === 'close') return dialog.close();
    if (action === 'theme') {
      const root = document.documentElement;
      root.dataset.theme = root.dataset.theme === 'dark' ? 'light' : 'dark';
      return;
    }
    if (button.dataset.row) state.selected = button.dataset.row;
    if (action === 'continue-batch') {
      state.scenario = 'existing';
      state.round = 1;
      state.checked = 2;
      state.selected = 'move';
      state.message = '演示已核对版本与可用预算。新批次复用取消预约证据，补出改期，原批消耗保留。';
    }
    if (action === 'next') {
      state.round++;
      state.checked++;
      state.selected = state.checked === 2 ? 'move' : 'full';
      state.message = state.checked === 2 ? '本轮补出一条改期故事，已核实的取消规则保持原样。' : '本轮反查了时段已满的路径。';
    }
    if (action === 'preview') state.preview = true;
    if (action === 'back') state.preview = false;
    if (action === 'confirm') applyPreview();
    if (action === 'repeat' || action === 'update') {
      if (state.blocked) {
        state.blocked = false;
        state.local = hours(10);
        state.scenario = 'existing';
        state.choices = {};
        state.draftChanged = !!state.drafts.cancel;
      }
      if (action === 'update') {
        state.current = 2;
        delete state.decisions.cancel;
        delete state.choices.cancel;
        state.draftChanged = !!state.drafts.cancel;
      }
      state.selected = action === 'repeat' && state.scenario === 'deleted' ? 'move' : 'cancel';
      const count = rows().filter(actionable).length;
      const pending = { ambiguous: '另有 1 项待核实归属。', deleted: '本地已删除的故事未重建。' }[state.scenario] || '';
      state.message = action === 'update' ? '取消时限变为 2 小时，已重新比对这条规则。其他决定保留。' :
        `重新比对完成。新增 0 项，修改 0 处。${count ? `仍有 ${count} 项待处理。` : '没有新的可应用差异。'}${pending}`;
    }
    render();
    if (button.dataset.row) find(`[data-row="${state.selected}"]`).focus({ preventScroll: true });
    else (find(state.preview ? '[data-rc="back"]' : '[data-rc="preview"]:enabled') || find('select')).focus({ preventScroll: true });
  });
  reset('existing');
  if (scene === 'reverse-reconcile') dialog.showModal();
})();
