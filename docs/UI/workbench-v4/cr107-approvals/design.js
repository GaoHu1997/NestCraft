(() => {
  const $ = (selector) => document.querySelector(selector);
  const list = $('#approval-list');
  const scenario = $('#scenario');
  const hostKey = 'SHA256:demo-only-not-a-real-host-key-fingerprint';
  const examples = [
    { id: 'appr_demo_107', host: '本地测试机', kind: '远程命令', request: 'AI 侧栏 · 申请 appr_demo_107', target: 'developer@127.0.0.1:2222', fingerprint: hostKey, command: 'systemctl restart demo.service', warning: '批准仅表示同意这次操作。应用会再次核对目标；退出码和执行结果会在完成后另行显示。', submitted: '09:41:08', state: 'pending' },
    { id: 'appr_demo_108', host: '本地测试机', kind: '单主机目录发布', request: '受管计划 · 申请 appr_demo_108', target: 'release@127.0.0.1:2222', fingerprint: hostKey, plan: '操作：单主机目录发布\n本地制品：dist/site.tar\n远端根目录：/srv/demo\n版本：release-20261127\nSHA256：' + 'a'.repeat(64) + '\n健康检查：http://127.0.0.1:8080/health\n失败恢复：恢复此前 current 符号链接', warning: '批准只授权此冻结发布计划。目标、制品或凭据变化时当前申请失效。', submitted: '09:42:16', state: 'pending' },
  ];
  const statuses = {
    pending: ['需审批', ''],
    busy: ['处理中', 'state'],
    invalidated: ['申请已失效', 'terminal'],
    succeeded: ['执行成功', 'terminal'],
    failed: ['执行失败', 'terminal'],
    unknown: ['结果未知', 'state'],
  };
  let mode = 'multi';
  function escape(value) { return String(value).replace(/[&<>"']/g, ch => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[ch]); }
  function card(item, state, globalBusy = false) {
    const [label, badge] = statuses[state];
    const pending = state === 'pending' || state === 'busy';
    const canApprove = pending && item.fingerprint && state === 'pending';
    const result = state === 'succeeded' ? '<p class="result success">SSH 执行已完成 · 退出码 0 · 结果已记录</p>'
      : state === 'failed' ? '<p class="result failed">远程操作失败 · 原申请已终态，不能重放</p>'
      : state === 'unknown' ? '<p class="result unknown">连接在执行后中断 · 是否产生副作用未知 · 禁止重试原申请</p>'
      : state === 'invalidated' ? '<p class="result failed">目标或凭据修订已变化 · 当前申请不能批准，需重新核对后发起新申请</p>'
      : '';
    return `<article class="approval" data-approval="${escape(item.id)}">
      <div class="approval-title"><div><b>${escape(item.host)} · ${escape(item.kind)}</b><span>${escape(item.request)}</span></div><i class="${badge}">${label}</i></div>
      <div class="field"><label>冻结目标</label><code>${escape(item.target)}</code></div>
      <div class="field"><label>SSH 主机指纹 · SHA256</label><code>${escape(item.fingerprint || '指纹缺失，当前申请不可执行')}</code></div>
      <div class="field"><label>${item.plan ? '冻结计划' : '申请命令'}</label><pre>${escape(item.plan || item.command)}</pre></div>
      <p class="risk">${escape(item.warning)}</p>
      ${result}
      <div class="card-actions"><span class="timing">提交于 ${escape(item.submitted)} · 10 分钟内有效</span>${pending ? `<button type="button" class="btn decision" data-decision="reject" data-id="${escape(item.id)}" ${globalBusy || state === 'busy' ? 'disabled' : ''}>拒绝此项</button><button type="button" class="btn primary danger decision" data-decision="approve" data-id="${escape(item.id)}" ${canApprove && !globalBusy ? '' : 'disabled'}>${state === 'busy' ? '处理中…' : '批准此项'}</button>` : ''}</div>
    </article>`;
  }
  function render(next = mode) {
    mode = next;
    const items = next === 'single' ? [examples[0]] : examples;
    let cards;
    if (['succeeded', 'failed', 'unknown', 'expired'].includes(next)) {
      const item = { ...examples[0], fingerprint: next === 'expired' ? hostKey : examples[0].fingerprint };
      cards = card(item, next === 'expired' ? 'invalidated' : next);
    } else if (next === 'missing') {
      cards = card({ ...examples[0], fingerprint: '' }, 'pending');
    } else if (next === 'busy') {
      cards = card(examples[0], 'busy', true) + card(examples[1], 'pending', true);
    } else {
      cards = items.map(item => card(item, 'pending')).join('');
    }
    list.innerHTML = cards;
    $('#queue-caption').textContent = `${['succeeded','failed','unknown','expired'].includes(next) ? '当前显示申请终态' : `AI 提交了 ${next === 'single' || next === 'missing' ? 1 : 2} 条请求，请逐项决定`}`;
  }
  list.addEventListener('click', event => {
    const button = event.target.closest('[data-decision]');
    if (!button || button.disabled) return;
    scenario.value = 'busy';
    render('busy');
  });
  scenario.addEventListener('change', () => render(scenario.value));
  $('#theme').addEventListener('click', () => { document.documentElement.dataset.theme = document.documentElement.dataset.theme === 'dark' ? 'light' : 'dark'; });
  $('.close').addEventListener('click', () => { $('#queue-caption').textContent = '关闭仅收起界面，不代表批准或拒绝'; });
  render();
})();
