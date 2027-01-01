/* UI-CR232-v4 节点与连线配置 */
function heading(text, action = '') {
  return `<div class="heading"><h3>${text}</h3>${action}</div>`;
}
function options(values, value) {
  return Object.entries(values)
    .map(
      ([key, label]) =>
        `<option value="${esc(key)}" ${key === String(value) ? 'selected' : ''}>${esc(label)}</option>`,
    )
    .join('');
}
function modal(title, body, actions, cls = '') {
  const d = $('#modal');
  d.className = cls;
  d.innerHTML = `<header><h2 id="dialogTitle">${esc(title)}</h2><button data-close class="icon" aria-label="关闭弹窗">${icon('close')}</button></header><div class="modal-body scroll">${body}</div><footer>${actions}</footer>`;
  if (!d.open) d.showModal();
}
function renderInput(n, i) {
  const sources = i.sources.map((s) => resolve(s));
  const refs = sources
    .map((r) =>
      r
        ? `<button class="source-link" data-locate-port="${r.node.id}|${r.port.id}" title="查看来源输出">${esc(r.node.title)} ${icon('chevron')} <strong>${esc(r.port.name)}${r.field ? ' · ' + esc(r.field.name) : ''}</strong></button>`
        : '<em>来源已失效，请重新绑定</em>',
    )
    .join('');
  const detail =
    i.kind === 'memory'
      ? `<div class="layer-chips">${i.layers.map((id) => badge(layerNames([id]), 'memory')).join('')}<small>按需回读</small></div>`
      : '';
  const note =
    i.aggregation === 'single'
      ? ''
      : `<small>${i.aggregation === 'collect' ? '收集已激活来源' : '按优先级取首个可用'} · ${i.sources.length} 项</small>`;
  return `<article data-input-id="${i.id}" class="input-item">
   <div class="item-head">${tone(i.kind)}<b>${kindLabels[i.kind]}</b>${badge(i.required ? '必需' : '可选', i.required ? 'neutral' : 'soft')}<span class="grow"></span>
   <button class="text-link" data-edit-input="${i.id}" aria-label="配置 ${esc(i.alias)}">配置 ${icon('chevron')}</button></div>
   <div class="item-main">${refs}${detail}${note}<div class="alias-line"><code>{{${esc(i.alias)}}}</code><small>${i.required ? '缺失时阻塞' : '缺失时跳过'}</small></div></div></article>`;
}
function inputsPanel(n) {
  return `
  ${heading('上游输入', '<button id="addInput" class="add">' + icon('plus') + '添加输入</button>')}
  ${n.inputs.map((i) => renderInput(n, i)).join('') || '<p class="empty">从已连接的上游选择数据、文档或记忆。</p>'}
  ${heading('本地文件')}
  ${(n.files || []).map((f, index) => `<div class="file-line">${icon('file')}<span>${esc(f.name)}</span><small>${Math.max(1, Math.round(f.size / 1024))} KB</small><button data-remove-file="${index}" class="icon" aria-label="移除 ${esc(f.name)}">${icon('close')}</button></div>`).join('')}
  <button id="addFile" class="drop-zone">${icon('upload')}添加本地文件</button>
  <details class="policy"><summary>读取范围与异常处理</summary>
   <p>仅使用本次运行的授权来源。文档、记忆先读索引，有需要时回读原件。跨节点交接仅传递工作资料，长期记忆沿用原有开关与授权。</p>
   <p>消费时固定上游尝试与产物版本。可选项缺失时记录跳过，读取失败或权限不足时需处理。</p>
  </details>${n.inputs.length ? '<button id="previewHandoff" class="text-link">' + icon('eye') + '预览输入检查</button>' : ''}`;
}
function promptPanel(n) {
  const planner = n.coordinationRole === 'planner';
  const executors = planner
    ? { Codex: 'Codex', Claude: 'Claude' }
    : { Codex: 'Codex', Claude: 'Claude', 平台主代理: '平台主代理' };
  return `
  ${roleChoice(n)}
  ${heading('任务提示词', '<button class="add" id="optimize">' + icon('spark') + '一键优化</button>')}
  <textarea class="scroll" id="prompt" aria-label="节点提示词" placeholder="描述任务目标和期望结果…">${esc(n.prompt)}</textarea>
  <div class="tokens">${n.inputs.map((i) => `<button type="button" data-insert-variable="${esc(i.alias)}" title="插入变量">{{${esc(i.alias)}}}</button>`).join('')}</div>
  ${heading('输出约定')}
  ${planner ? proposalLink() : n.ports.map((p) => `<button class="contract" data-locate-port="${n.id}|${p.id}">${tone(p.kind)}<span>${esc(p.name)}</span>${badge(purposeLabels[p.purpose])}${icon('chevron')}</button>`).join('') || '<p class="hint">可在输出页声明产物</p>'}
  ${heading('执行设置')}
  <div class="fields"><label>执行器<select data-node-field="cli">${options(executors, n.cli || 'Codex')}</select></label>
  <label>思考等级<select data-node-field="effort">${options({ 项目默认: '项目默认', 高: '高', 中: '中' }, n.effort || '项目默认')}</select></label></div>
  <label>模型<select data-node-field="model"><option>项目默认模型</option></select></label>`;
}

function portUsers(n, p) {
  const inputs = FlowIO.consumers(draft, n.id, p.id).map((c) => ({
    label: c.node.title,
    description: '输入 · ' + c.input.alias,
    action: `data-locate-input="${c.node.id}|${c.input.id}"`,
  }));
  const conditions = draft.edges
    .filter((e) => !e.fallback && e.source?.nodeId === n.id && e.source.portId === p.id)
    .map((e) => ({
      label: node(e.from).title + ' → ' + node(e.to).title,
      description: '分支 · ' + conditionLabel(e),
      action: `data-select-edge="${e.id}"`,
    }));
  return [...inputs, ...conditions];
}
function jsonFields(p) {
  return `<div class="schema"><div class="schema-row labels"><span>字段名</span><span>类型</span><span>必填</span><span></span></div>
  ${p.fields
    .map(
      (field, index) => `<div class="schema-row">
   <input aria-label="字段 ${index + 1} 名称" data-field-id="${field.id}" data-field-key="name" value="${esc(field.name)}">
   <select aria-label="字段 ${index + 1} 类型" data-field-id="${field.id}" data-field-key="type">${options({ string: 'string', boolean: 'boolean', number: 'number', object: 'object', array: 'array' }, field.type)}</select>
   <input type="checkbox" data-field-id="${field.id}" data-field-key="required" ${field.required ? 'checked' : ''} aria-label="字段 ${index + 1} 必填">
   <button class="icon danger" data-delete-field="${field.id}" aria-label="删除字段 ${esc(field.name)}">${icon('close')}</button>
  </div>`,
    )
    .join('')}
  <button class="text-link" id="addField">${icon('plus')}添加字段</button></div>`;
}
function outputDetail(n, p) {
  const binding = portUsers(n, p);
  const basic = `<div class="fields"><label>输出名称<input aria-label="输出名称" data-port-field="name" value="${esc(p.name)}"></label><label>引用名<input aria-label="输出引用名" data-port-field="alias" value="${esc(p.alias)}"></label></div>`;
  const purpose =
    p.kind === 'memory'
      ? '<span class="scope">本次运行 · 节点交接</span>'
      : `<label>用途<select data-port-field="purpose" aria-label="输出用途">${options({ intermediate: '中间产物', final: '最终交付' }, p.purpose)}</select></label>`;
  const required = `<label class="check"><input type="checkbox" data-port-field="required" ${p.required ? 'checked' : ''}>必须产出</label>`;
  let config = '';
  if (p.kind === 'json') config = jsonFields(p);
  if (p.kind === 'memory')
    config = `<h4>写入的记忆层</h4><div class="layer-grid">${FlowIO.layers.map((l) => `<label class="layer ${p.layers.includes(l.id) ? 'chosen' : ''}"><input type="checkbox" data-output-layer="${l.id}" ${p.layers.includes(l.id) ? 'checked' : ''}><span>${l.title}<small>${l.detail}</small></span></label>`).join('')}</div><p class="hint">仅交接所选层的索引和原件引用。下游可按需选取。</p>`;
  if (p.kind === 'document')
    config = `<div class="fields"><label>文档格式<select aria-label="文档格式" data-port-field="format">${options({ Markdown: 'Markdown', DOCX: 'DOCX', PDF: 'PDF', HTML: 'HTML' }, p.format)}</select></label>
  <label>保存范围<select aria-label="保存范围" data-port-field="location">${options({ run: '本次运行', project: '项目授权目录' }, p.location)}</select></label></div>
  <label>预期相对路径<input data-port-field="path" aria-label="预期相对路径" value="${esc(p.path)}"></label>
  <p class="hint">${p.purpose === 'final' ? '此路径执行并生成文档后，列入最终交付。' : '供下游读取，结束时归入内部产物。'}</p>`;
  return `<section class="port-detail">${basic}<div class="fields purpose">${purpose}${required}</div>${config}
   <h4>使用位置 · ${binding.length}</h4>
   ${binding.map((u) => `<button class="consumer" ${u.action}><span>${esc(u.label)}</span><small>${esc(u.description)}</small>${icon('chevron')}</button>`).join('') || '<small>尚无下游引用</small>'}
   <button id="deletePort" class="danger text-link">${icon('delete')}删除此输出</button></section>`;
}
function outputsPanel(n) {
  if (n.coordinationRole === 'planner') return proposalPanel(n);
  const current = currentPort() || n.ports[0];
  expandedPort = current?.id;
  return (
    heading('节点产物', '<button class="add" id="addOutput">' + icon('plus') + '添加输出</button>') +
    `<div class="port-list">${
      n.ports
        .map((p) => {
          const description = {
            json: 'JSON · ' + p.fields?.length + ' 个字段',
            document: p.format,
            memory: '已选 ' + p.layers?.length + ' 层',
            text: '纯文本',
          }[p.kind];
          return `<button class="port-choice" data-expand-port="${p.id}" aria-pressed="${current === p}">${tone(p.kind)}<b>${esc(p.name)}</b><small>${description}</small>${badge(purposeLabels[p.purpose], p.purpose)}${icon('chevron')}</button>`;
        })
        .join('') || '<div class="empty">还没有输出，点击“添加输出”定义产物。</div>'
    }</div>` +
    (current ? outputDetail(n, current) : '')
  );
}

function conditionPanel(e) {
  const r = resolve(e.source),
    choices = available(e.from).filter((x) => x.field && ['string', 'number', 'boolean'].includes(x.type));
  const fields = choices
    .map(
      (x) =>
        `<option value="${refKey(x.ref)}" ${e.source && refKey(x.ref) === refKey(e.source) ? 'selected' : ''}>${esc(x.node.title)} / ${esc(x.port.alias)}.${esc(x.field.name)} · ${x.type}</option>`,
    )
    .join('');
  const type = r?.type;
  const ops =
    type === 'number'
      ? { eq: '等于', ne: '不等于', gte: '大于或等于' }
      : type === 'string'
        ? { eq: '等于', ne: '不等于', contains: '包含' }
        : { eq: '等于', ne: '不等于' };
  const invalidType = r && e.expectedType !== type;
  const control =
    type === 'boolean'
      ? `<select aria-label="条件值" data-edge-field="value">${options({ false: 'false', true: 'true' }, e.value)}</select>`
      : `<input aria-label="条件值" data-edge-field="value" value="${esc(e.value)}">`;
  return `<div class="route"><b>${esc(node(e.from).title)}</b>${icon('arrow')}<b>${esc(node(e.to).title)}</b></div>
  <label class="check line-switch"><input type="checkbox" data-edge-field="fallback" ${e.fallback ? 'checked' : ''}>设为默认分支</label>
  ${
    e.fallback
      ? '<p class="hint">所有条件都未命中时，进入这条路径。</p>'
      : `
  <label>上游 JSON 字段<select aria-label="条件字段" data-edge-field="source"><option value="">选择上游标量字段</option>${fields}</select></label>
  ${invalidType ? '<button class="add" id="rebindType">按新类型重设条件</button>' : ''}
  <div class="fields"><label>比较方式<select aria-label="比较方式" data-edge-field="op">${options(ops, e.op)}</select></label><label>条件值${control}</label></div>
  <h4>条件预览</h4><div class="formula"><code id="expression">${esc(expressionFor(e))}</code></div>
  ${r ? `<button class="text-link" data-locate-port="${r.node.id}|${r.port.id}">${icon('json')}查看来源字段</button>` : ''}
  <p class="hint">字段缺失时暂停判断。若要依据文档或记忆分流，请先让上游输出相应的 JSON 字段。</p>`
  }
  ${heading('同一网关的其他路径')}
  ${branches(node(e.from), e.id)}`;
}
function expressionFor(e) {
  const r = resolve(e.source);
  if (!r?.field) return '请选择有效的上游字段';
  const v = r.type === 'string' ? JSON.stringify(e.value) : e.value;
  return `{{${r.path}}} ${e.op === 'eq' ? '==' : e.op === 'ne' ? '!=' : e.op === 'gte' ? '>=' : 'contains'} ${v}`;
}
function branches(n, exclude) {
  return (
    draft.edges
      .filter((e) => e.from === n.id && e.id !== exclude)
      .sort((a, b) => Number(!!a.fallback) - Number(!!b.fallback))
      .map(
        (e) =>
          `<button class="route-choice" data-select-edge="${e.id}"><b>${esc(node(e.to)?.title)}</b><small>${esc(conditionLabel(e))}</small>${icon('chevron')}</button>`,
      )
      .join('') || '<p class="hint">从网关拖出连线添加分支。</p>'
  );
}
function deliveryPanel() {
  const all = draft.nodes.filter((n) => n.kind !== 'start').flatMap((n) => n.ports.map((p) => ({ n, p })));
  const final = all.filter((x) => x.p.purpose === 'final'),
    internal = all.filter((x) => x.p.purpose !== 'final');
  function row({ n, p }) {
    const branch = draft.edges.find((e) => e.to === n.id && node(e.from)?.kind === 'gateway');
    return `<button class="delivery" data-locate-port="${n.id}|${p.id}">${tone(p.kind)}<span><b>${esc(p.name)}</b><small>${esc(n.title)} ${branch ? ' · ' + esc(conditionLabel(branch)) : ''}</small>${p.path ? `<small>${esc(p.path)}</small>` : ''}</span>${icon('chevron')}</button>`;
  }
  return `${heading('预期交付', badge('尚未运行'))}
 <p class="hint">只交付命中路径实际生成的产物。互斥分支只走其中一条。</p>
 <h4>最终交付 · ${final.length} 项声明</h4>${final.map(row).join('') || '<p class="empty">尚无最终交付声明</p>'}
 <details class="internal"><summary>内部产物与交接 · ${internal.length} 项</summary>${internal.map(row).join('')}</details>`;
}
function structurePanel(n) {
  if (n.kind === 'start') return startPanel(n);
  if (n.kind === 'end') return deliveryPanel();
  if (n.kind === 'gateway')
    return (
      heading('分支路径') +
      branches(n) +
      '<p class="hint">按顺序匹配第一条满足条件的出线，其余情况走默认分支。点连线编辑条件。</p>'
    );
  if (n.kind === 'join')
    return (
      heading('汇聚输入', '<button id="addInput" class="add">' + icon('plus') + '添加输入</button>') +
      '<p class="hint">等待所有已激活分支成功，跳过的分支无需等待。</p>' +
      n.inputs.map((i) => renderInput(n, i)).join('')
    );
  if (n.kind === 'parallel')
    return heading('并行执行') + '<p class="hint">同时激活 2～6 条无条件出线，并发数受项目资源限制。</p>';
  return '';
}

function renderInspector(keepPosition = false) {
  const position = keepPosition ? $('#inspectorBody')?.scrollTop : 0;
  const n = selected.type === 'node' ? node(selected.id) : null,
    e = selected.type === 'edge' ? connector(selected.id) : null;
  const condition = e && node(e.from)?.kind === 'gateway';
  let body = '',
    tabs = '';
  if (e)
    body = condition
      ? conditionPanel(e)
      : `<div class="route">${esc(node(e.from).title)} ${icon('arrow')} ${esc(node(e.to).title)}</div><p class="hint">上游成功后启动下游。需要传递的资料可在下游输入中选择。</p><button class="text-link" data-locate-input="${e.to}|">打开下游配置 ${icon('arrow')}</button>`;
  if (n) {
    if (isTask(n)) {
      tabs = `<div class="tabs">${[
        ['inputs', '输入', n.inputs.length + (n.files?.length || 0)],
        ['prompt', '提示词'],
        ['outputs', '输出', n.coordinationRole === 'planner' ? 1 : n.ports.length],
      ]
        .map(
          ([key, title, count]) =>
            `<button data-tab="${key}" aria-pressed="${tab === key}">${title} ${count == null ? '' : `<span>${count}</span>`}</button>`,
        )
        .join('')}</div>`;
      body = tab === 'prompt' ? promptPanel(n) : tab === 'outputs' ? outputsPanel(n) : inputsPanel(n);
    } else body = structurePanel(n);
  }
  const title = e ? (condition ? '分支条件' : '顺序连线') : n?.title || '未命名节点';
  const editable = n && !['start', 'end'].includes(n.kind);
  const remove = e
    ? '<button id="deleteEdge" class="text-link danger">' + icon('delete') + '删除连线</button>'
    : editable
      ? '<button id="deleteNode" class="text-link danger">' + icon('delete') + '删除节点</button>'
      : '';
  $('#inspector').innerHTML = `<header class="inspector-head">
  ${n?.coordinationRole === 'planner' ? '<span class="type-icon coord-icon">' + icon('flow') + '</span>' : tone(e ? 'gateway' : n?.kind)}<h2 title="${esc(title)}">${esc(title)}</h2>
  ${editable ? '<button id="rename" aria-label="重命名节点" class="icon">' + icon('edit') + '</button>' : ''}
  <span class="grow"></span><button class="icon" id="hideInspector" aria-label="收起配置">${icon('right')}</button>
  </header>${tabs}
  <div id="inspectorBody" class="scroll">
    <div class="error" id="selectionErrors" role="alert" hidden></div>${body}
  </div><footer class="inspector-foot">${remove}<span class="grow"></span><small>保存流程后生效</small></footer>`;
  showIssues(check());
  if (position) $('#inspectorBody').scrollTop = position;
}
function showIssues(issues) {
  const box = $('#selectionErrors');
  if (!box) return;
  const current = issues.filter((issue) =>
    selected.type === 'edge'
      ? issue.edgeId === selected.id
      : issue.nodeId === selected.id && (!issue.tab || !isTask(node(selected.id)) || issue.tab === tab),
  );
  const content = current.map((i) => i.message).join(' · ');
  if (box.textContent !== content) box.textContent = content;
  box.hidden = !content;
}
function render() {
  renderGraph();
  renderInspector();
  sync();
}
function select(type, id, openTab, portId) {
  selected = { type, id };
  if (type === 'node') {
    tab = openTab || 'inputs';
    const n = node(id);
    expandedPort =
      portId ||
      n.ports.find((p) => p.kind === 'document' && p.purpose === 'intermediate')?.id ||
      n.ports[0]?.id;
  }
  showPanel(true);
  render();
}
