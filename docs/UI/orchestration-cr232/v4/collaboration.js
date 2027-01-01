/* UI-CR232-v4 · 继承 CR-231 的设计态设置。提案审批由运行详情负责。 */
const contract = () => draft.nodes.find((n) => n.kind === 'start')?.collaboration;
const coordinators = () => draft.nodes.filter((n) => n.coordinationRole === 'planner');
function startPanel(start) {
  const config = start.collaboration;
  const roles = coordinators();
  const check = (key, label, hint) =>
    `<label class="co-rule"><input type="checkbox" data-coop-field="${key}" id="${key}" ${config[key] ? 'checked' : ''}><span><b>${label}</b><small>${hint}</small></span></label>`;
  return `${heading('启动输入', badge('运行时提供'))}
  <div class="co-source">${tone('json')}<div><b>本次任务</b><code>{{start.request.text}}</code></div></div>
  <section class="co-block"><div class="co-heading"><div>${icon('scope')}<h3>可靠协作</h3></div>
  <label class="co-toggle"><span>${config ? '已开启' : '已关闭'}</span><input type="checkbox" role="switch" aria-label="启用可靠协作" id="enableCooperation" ${config ? 'checked' : ''}></label></div>
  <p class="hint">${config ? '保存后对新运行生效。正在执行的任务仍按原计划继续。' : '为新运行记录交接来源与版本，可配置安全恢复和计划提案。'}</p>
  ${
    config
      ? `<div class="fields co-fields"><label>特性编号<input aria-label="特性编号" id="featureId" data-coop-field="featureId" spellcheck="false" placeholder="如 FEAT-031" value="${esc(config.featureId)}"></label><label>累计调用上限（次）<input aria-label="累计调用上限" id="maxCalls" type="number" min="1" max="4096" step="1" data-coop-field="maxCalls" value="${esc(config.maxCalls)}"></label></div>
    <p class="hint">限定在一个特性内。重试和新增步骤共用调用额度。</p>
    ${check('autoRecovery', '允许安全恢复', '仅在原进程已停止、权限和输入有效且可安全重试时恢复。效果未知时暂停核对。')}
    ${check('dynamic', '允许提出后续计划', '协调节点可以建议调整未开始的步骤。提案需在运行详情中批准后才会执行。')}
    ${
      config.dynamic
        ? `<section class="co-list">${heading('协调节点', badge(String(roles.length)))}
     ${roles.map((n) => `<button class="contract" data-go-role="${n.id}"><span class="type-icon coord-icon">${icon('flow')}</span><span>${esc(n.title)}</span><small>计划提案</small>${icon('chevron')}</button>`).join('') || '<p class="hint">尚未指定。选择一个 AI 执行节点，在「提示词」中开启「协调后续计划」。</p>'}
     </section>`
        : ''
    }`
      : ''
  }
  </section>
  <div class="co-foot">${icon('layers')}<span>${config ? '保留交接原件、尝试版本与读取记录。' : '沿用当前流程的交接方式。'}历史运行保持原配置。</span></div>`;
}
function roleChoice(n) {
  if (n.kind !== 'task' || !contract()?.dynamic) return '';
  const planner = n.coordinationRole === 'planner';
  return `<section class="co-role ${planner ? 'selected' : ''}"><label class="co-rule"><input id="plannerRole" type="checkbox" ${planner ? 'checked' : ''}><span><b>协调后续计划</b><small>${planner ? '只提交计划提案。批准前不派发新增步骤。' : '协调节点只返回提案，不产生业务文档或分流字段。'}</small></span></label></section>`;
}
function proposalLink() {
  return `<button class="contract" data-tab="outputs"><span class="type-icon coord-icon">${icon('flow')}</span><span>后续计划提案</span>${badge('需人工批准', 'handoff')}${icon('chevron')}</button>`;
}
function proposalPanel(n) {
  const config = contract();
  return `${heading('固定输出', badge('需人工批准', 'handoff'))}
 <section class="co-proposal"><div class="co-source"><span class="type-icon coord-icon">${icon('flow')}</span><div><b>后续计划提案</b><small>JSON · PlanPatchV1</small></div></div>
 <p>只提交一份提案，不用作分支判断或最终交付。</p></section>
 ${heading('提案内容')}
 <dl class="co-grid"><dt>范围</dt><dd>${esc(config?.featureId || '待填写特性编号')} · 本次运行</dd><dt>变更说明</dt><dd>目标、理由、拟调整的步骤</dd><dt>调用预留</dt><dd>从本次运行的 ${esc(config?.maxCalls || '—')} 次上限中扣除</dd></dl>
 ${heading('可提出的调整')}
 <div class="co-permission"><b>追加执行步骤</b><p class="hint">仅限普通顺序路径，沿用已授权节点的执行器、模型、权限和资料范围。</p>
 <b>修订尚未开始的执行节点</b><p class="hint">只调整名称和提示词，保留所有人工确认步骤。</p></div>
 <div class="co-foot">${icon('scope')}<span>由运行详情审批，仅修改当次计划。拒绝后沿用原计划，流程定义不变。</span></div>
 <button class="text-link" data-go-role="${n.id}">编辑协调提示词 ${icon('chevron')}</button>`;
}
function showRoleConflict(n) {
  const count = n.ports.reduce((sum, p) => sum + portUsers(n, p).length, 0);
  modal(
    '已有业务输出，无法直接切换',
    `<p>「${esc(n.title)}」已有 ${n.ports.length} 项业务输出${count ? '，共 ' + count + ' 处引用' : ''}。协调节点只能提交计划提案。</p>
 <div class="co-impacts">${n.ports.map((p) => `<div>${tone(p.kind)}<b>${esc(p.name)}</b><small>${portUsers(n, p).length} 处引用</small></div>`).join('')}</div>
 <p class="hint">建议从左侧拖入一个新的 AI 执行节点，单独安排计划协调。已有输出和连线均已保留。</p>`,
    '<button data-close>返回</button><button class="primary" id="inspectOutputs">查看输出与引用</button>',
  );
}
function handleCooperation(el) {
  const selectedNode = node(selected.id);
  if (el.id === 'plannerRole') {
    if (el.checked && selectedNode.ports.length) {
      el.checked = false;
      showRoleConflict(selectedNode);
      return true;
    }
    if (el.checked && selectedNode.cli === '平台主代理') {
      el.checked = false;
      modal(
        '请先选择执行器',
        '<p>协调任务需要由已授权的 CLI 执行，请在执行设置中选择。</p>',
        '<button data-close>返回</button><button class="primary" id="chooseExecutor">去选择</button>',
      );
      return true;
    }
    mutate(() => {
      if (el.checked) selectedNode.coordinationRole = 'planner';
      else delete selectedNode.coordinationRole;
    });
    renderInspector(true);
    return true;
  }
  if (el.id !== 'enableCooperation' && el.id !== 'dynamic') return false;
  const roles = coordinators();
  if (!el.checked && roles.length) {
    el.checked = true;
    modal(
      '仍有 ' + roles.length + ' 个协调节点',
      `<p>先在以下节点取消「协调后续计划」，再关闭${el.id === 'dynamic' ? '计划提案' : '可靠协作'}。当前设置已保留。</p>
    <div class="co-impacts">${roles.map((n) => `<button class="contract" data-go-role="${n.id}">${icon('flow')}<span>${esc(n.title)}</span>前往设置 ${icon('chevron')}</button>`).join('')}</div>`,
      '<button data-close>返回</button>',
    );
    return true;
  }
  mutate(() => {
    if (el.id === 'dynamic') selectedNode.collaboration.dynamic = el.checked;
    else if (el.checked)
      selectedNode.collaboration = {
        version: 1,
        featureId: '',
        maxCalls: 64,
        autoRecovery: false,
        dynamic: false,
      };
    else delete selectedNode.collaboration;
  });
  renderInspector(true);
  if (el.id === 'enableCooperation' && el.checked) $('#featureId')?.focus();
  return true;
}
document.addEventListener('click', (event) => {
  const button = event.target.closest('button');
  if (!button) return;
  if (button.dataset.goRole) {
    $('#modal').close();
    jumpToNode(button.dataset.goRole, 'prompt');
  }
  if (button.id === 'inspectOutputs') {
    $('#modal').close();
    jumpToNode(selected.id, 'outputs');
  }
  if (button.id === 'chooseExecutor') {
    $('#modal').close();
    $('[data-node-field=cli]')?.focus();
  }
});
