/* UI-CR232-v4 · 所有状态均为设计预览的内存副本 */
function check() {
  return FlowIO.validate(draft);
}
function issuesDialog(issues, saving) {
  const rows = issues
    .map((issue, index) => {
      const edge = connector(issue.edgeId);
      const target = edge
        ? node(edge.from)?.title + ' → ' + node(edge.to)?.title
        : node(issue.nodeId)?.title || '流程';
      return `<button class="issue-row" data-fix="${index}"><span><b>${esc(target)}</b><small>${esc(issue.message)}</small></span>${icon('chevron')}</button>`;
    })
    .join('');
  modal(
    (saving ? '保存前请修正 ' : '检查发现 ') + issues.length + ' 项问题',
    rows + '<p class="hint">点击问题可定位到对应配置。当前草稿已保留。</p>',
    '<button data-close>继续编辑</button>',
  );
}
function save() {
  const issues = check();
  if (issues.length) return issuesDialog(issues, true);
  if (params.get('state') === 'save-error')
    return modal(
      '保存失败',
      '<div class="error" role="alert">模拟存储暂不可用。已保留草稿，仍在使用 v' + rev + '。</div>',
      '<button data-close>返回编辑</button>',
    );
  if (!dirty()) return;
  saved = clone(draft);
  rev++;
  sync();
  notify('已保存 v' + rev + '，下次运行使用新版本');
}
function resetSelection() {
  if (selected.type === 'node' ? !node(selected.id) : !connector(selected.id))
    selected = { type: 'node', id: node('analyze') ? 'analyze' : draft.nodes[0].id };
}
$('#save').onclick = save;
$('#undo').onclick = undo;
$('#redo').onclick = redo;
$('#discard').onclick = () =>
  modal(
    '放弃未保存的修改？',
    `<p>恢复到生效版本 v${rev}。当前草稿中的节点、连线和配置修改都将丢弃。</p>`,
    '<button data-close autofocus>继续编辑</button><button class="danger-fill" id="confirmDiscard">放弃修改</button>',
  );
$('#validate').onclick = () => {
  const issues = check();
  if (issues.length) issuesDialog(issues, false);
  else notify('检查通过，流程结构和输入输出引用有效');
};
$('#theme').onclick = () => document.body.classList.toggle('dark');
$('#search').oninput = (event) => {
  const filter = event.target.value.toLowerCase().trim();
  for (const item of document.querySelectorAll('.palette-node'))
    item.hidden = !item.textContent.toLowerCase().includes(filter);
  for (const group of document.querySelectorAll('#library section'))
    group.hidden = !group.querySelector('button:not([hidden])');
  $('#noResults').hidden = !!$('#library button:not([hidden])');
};
function optimizedFor(n) {
  const inputs = n.inputs.map(
    (i) =>
      `• {{${i.alias}}}  ${kindLabels[i.kind]}${i.required ? '（必需）' : '（可选）'}${i.kind === 'memory' ? '，按需读取' + layerNames(i.layers) : ''}`,
  );
  const files = (n.files || []).map((f) => '• 本地附件  ' + f.name);
  const outputs = n.ports.map((p) => {
    const detail =
      p.kind === 'json'
        ? p.fields.map((f) => f.name + ' (' + f.type + ')').join('、')
        : p.kind === 'memory'
          ? layerNames(p.layers)
          : p.format || '';
    return `• ${p.name}（${purposeLabels[p.purpose]}${p.required ? '，必需' : '，可选'}）${detail}`;
  });
  if (n.coordinationRole === 'planner')
    outputs.push(
      '• 仅返回一份计划提案 JSON（PlanPatchV1），写明目标、理由、预留调用次数与局部变更。不得改动权限和人工确认步骤。',
    );
  const additions = [
    inputs.length || files.length ? '【输入】\n' + [...inputs, ...files].join('\n') : '',
    outputs.length ? '【交付要求】\n' + outputs.join('\n') : '',
    n.coordinationRole === 'planner'
      ? '提案须经人工批准，只针对本次运行。'
      : '核对必要输入和产物，标明材料出处，列出待确认项。',
  ]
    .filter(Boolean)
    .join('\n\n');
  const original = n.prompt.trimEnd();
  if (original.endsWith(additions)) return original;
  return [original, additions].filter(Boolean).join('\n\n');
}
function optimize() {
  const n = node(selected.id);
  pendingOptimization = optimizedFor(n);
  modal(
    '一键优化提示词',
    `<p class="hint">本地建议 · 根据当前输入和输出整理，可在采纳前编辑。</p>
 <div class="compare"><div><h3>原文</h3><pre>${esc(n.prompt)}</pre></div><div><h3>优化建议</h3><textarea id="candidate" class="scroll" aria-label="优化建议">${esc(pendingOptimization)}</textarea></div></div>`,
    '<button data-close>保留原文</button><button id="acceptOptimize" class="primary">采纳到草稿</button>',
    'wide',
  );
}
function previewHandoff(state = 'ready', inputId) {
  const n = node(selected.id),
    i = n.inputs.find((x) => x.id === inputId) || n.inputs.find((x) => x.kind === 'memory') || n.inputs[0];
  if (!i) return;
  const sources = i.sources.map((ref) => resolve(ref));
  const availableInputs = Object.fromEntries(
    n.inputs.map((input) => [
      input.id,
      kindLabels[input.kind] + ' · ' + input.alias + (input.required ? '（必需）' : '（可选）'),
    ]),
  );
  const issues = check().filter((issue) => issue.nodeId === n.id && issue.inputId === i.id);
  const messages = {
    ready: ['可用', '来源可用。读取前先固定生产尝试与产物版本。'],
    missing: ['来源缺失', i.required ? '缺少必需输入，暂停此节点。' : '可选输入缺失，继续并记录跳过。'],
    stale: ['版本失效', '曾使用尝试 1 的产物。尝试 2 有新版本，请重新校验后再运行。'],
    denied: ['无权读取', '暂停此节点，请核对来源授权。'],
    skipped: [
      '分支未激活',
      i.aggregation !== 'single'
        ? '仅收集已激活来源。'
        : i.required
          ? '唯一来源未激活，必需输入未满足。'
          : '跳过可选输入并记录。',
    ],
  };
  if (contract())
    Object.assign(messages, {
      offered: ['已提供', '上游已提供资料，尚无该输入的读取记录。'],
      delivered: ['已交付', '资料已交付给下游，尚不能证明已读取。'],
      unavailable: ['缺少回执', '执行器未提供读取证明，无法确认该输入是否已读。'],
      read: ['有读取记录', '该输入有读取记录，不能据此判定任务通过验收。'],
      invalid: ['原件不符', '原件校验不通过，暂停交接。请核对生产尝试与文件版本。'],
    });
  if (!Object.hasOwn(messages, state)) state = 'ready';
  const status = issues.length ? '请先修正输入配置。' + issues[0].message : messages[state][1];
  const version =
    !issues.length && ['read', 'stale'].includes(state)
      ? '本次运行 · 尝试 1 · 版本 1'
      : !issues.length && ['offered', 'delivered', 'unavailable'].includes(state)
        ? '未证明读取'
        : '尚未消费';
  const neutral = !issues.length && ['ready', 'offered', 'delivered', 'read', 'unavailable'].includes(state);
  modal(
    '输入检查 · 示例数据',
    `<label>选择输入<select id="previewInput" data-state="${state}">${options(availableInputs, i.id)}</select></label>
    <h4>模拟来源状态</h4><div class="state-buttons">${Object.entries(messages)
      .map(
        ([id, m]) =>
          `<button class="${id === state ? 'active' : ''}" data-handoff-state="${id}">${m[0]}</button>`,
      )
      .join('')}</div>
  <div class="${neutral ? 'formula' : 'error'}">${esc(status)}</div>
  <div class="receipt"><span>当前节点</span><b>${esc(n.title)}</b><span>来源</span><b>${sources.map((r) => (r ? esc([r.node.title, r.port.name, r.field?.name].filter(Boolean).join(' / ')) : '已失效')).join('<br>')}</b><span>消费版本</span><b>${version}</b>${i.layers ? '<span>记忆层</span><b>' + esc(layerNames(i.layers)) + '</b>' : ''}</div>`,
    '<button data-close>关闭</button>',
  );
}

function addPort() {
  const detail = {
    json: '字段可供下游和分支使用',
    document: '中间文档或最终交付',
    text: '向下游传递整段文本',
    memory: '交接本次运行的指定记忆层',
  };
  const items = Object.entries(kindLabels)
    .map(
      ([kind, label]) =>
        `<button data-new-kind="${kind}">${tone(kind)}<b>${label}</b><small>${detail[kind]}</small></button>`,
    )
    .join('');
  modal('添加输出', '<div class="type-grid">' + items + '</div>', '<button data-close>取消</button>');
}
function newOutput(kind) {
  const n = node(selected.id);
  let index = n.ports.length + 1;
  while (n.ports.some((p) => p.alias === 'output_' + index)) index++;
  const name = kind === 'document' ? '文档' + index + '.md' : kindLabels[kind] + ' ' + index;
  const p = {
    id: uid('port'),
    name,
    kind,
    alias: 'output_' + index,
    required: true,
    purpose: kind === 'memory' ? 'handoff' : 'intermediate',
  };
  if (kind === 'memory') p.layers = ['90-handoffs'];
  if (kind === 'document')
    Object.assign(p, { format: 'Markdown', location: 'run', path: '中间文档/' + name });
  if (kind === 'json') p.fields = [{ id: uid('field'), name: 'result', type: 'string', required: true }];
  mutate(() => n.ports.push(p));
  expandedPort = p.id;
  renderInspector();
  $('#modal').close();
  $('.port-choice[aria-pressed=true]')?.scrollIntoView({ block: 'nearest' });
}
function jumpToNode(id, openTab, portId) {
  select('node', id, openTab, portId);
  $('[data-node="' + id + '"]').scrollIntoView({ block: 'nearest', inline: 'nearest' });
}
function locate(issue) {
  if (!issue) return;
  if (issue.edgeId && connector(issue.edgeId)) {
    select('edge', issue.edgeId);
    $('[data-edge="' + issue.edgeId + '"]').scrollIntoView({ block: 'nearest', inline: 'nearest' });
  } else if (node(issue.nodeId)) {
    jumpToNode(issue.nodeId, issue.tab, issue.portId);
    if (issue.control) $('#' + issue.control)?.focus();
    if (issue.inputId) $('[data-edit-input="' + issue.inputId + '"]')?.focus();
    if (issue.tab === 'prompt') $('#prompt')?.focus();
  }
}
$('#inspector').addEventListener('click', (event) => {
  const button = event.target.closest('button');
  if (!button) return;
  const n = node(selected.id),
    p = currentPort(),
    data = button.dataset;
  if (data.tab) {
    tab = data.tab;
    renderInspector();
    return;
  }
  if (data.editInput) openInput(data.editInput);
  if (data.expandPort) {
    expandedPort = data.expandPort;
    renderInspector(true);
  }
  if (data.locatePort) {
    const [id, pid] = data.locatePort.split('|');
    jumpToNode(id, 'outputs', pid);
  }
  if (data.locateInput) {
    const [id, inputId] = data.locateInput.split('|');
    locate({ nodeId: id, tab: 'inputs', inputId });
  }
  if (data.selectEdge) locate({ edgeId: data.selectEdge });
  if (data.insertVariable) {
    const t = $('#prompt'),
      token = '{{' + data.insertVariable + '}}';
    t.setRangeText(token, t.selectionStart, t.selectionEnd, 'end');
    mutate(() => (n.prompt = t.value), false);
    t.focus();
  }
  if (data.deleteField) {
    mutate(() => (p.fields = p.fields.filter((f) => f.id !== data.deleteField)));
    renderInspector(true);
  }
  if (data.removeFile != null) {
    mutate(() => n.files.splice(Number(data.removeFile), 1));
    renderInspector(true);
  }
  switch (button.id) {
    case 'addInput':
      openInput('');
      break;
    case 'addFile':
      $('#filePicker').click();
      break;
    case 'previewHandoff':
      previewHandoff();
      break;
    case 'addOutput':
      addPort();
      break;
    case 'optimize':
      optimize();
      break;
    case 'hideInspector':
      showPanel(false);
      break;
    case 'rename':
      modal(
        '重命名节点',
        `<label>节点名称<input id="nodeName" autofocus value="${esc(n.title)}" maxlength="48"></label>`,
        '<button data-close>取消</button><button class="primary" id="renameApply">应用到草稿</button>',
      );
      break;
    case 'addField': {
      let idx = p.fields.length + 1;
      while (p.fields.some((f) => f.name === 'field_' + idx)) idx++;
      mutate(() =>
        p.fields.push({ id: uid('field'), name: 'field_' + idx, type: 'string', required: false }),
      );
      renderInspector(true);
      $('#addField').scrollIntoView({ block: 'nearest' });
      break;
    }
    case 'deletePort': {
      const uses = portUsers(n, p);
      modal(
        '删除输出声明？',
        `<p>${esc(p.name)}${uses.length ? ' 仍有 ' + uses.length + ' 处引用，删除后需修正才能保存。' : ' 将从草稿中移除。'}</p>${uses.map((u) => `<p class="hint">${esc(u.label)} · ${esc(u.description)}</p>`).join('')}<p class="hint">已有文件和历史运行记录会保留。</p>`,
        '<button data-close>取消</button><button class="danger-fill" id="confirmDeletePort">删除到草稿</button>',
      );
      break;
    }
    case 'deleteNode':
      modal(
        '删除“' + n.title + '”？',
        '<p>同时移除该节点的 ' +
          draft.edges.filter((e) => e.from === n.id || e.to === n.id).length +
          ' 条连线。可撤销此操作。</p>',
        '<button data-close>取消</button><button id="confirmDeleteNode" class="danger-fill">删除到草稿</button>',
      );
      break;
    case 'deleteEdge': {
      const e = connector(selected.id);
      mutate(() => (draft.edges = draft.edges.filter((x) => x.id !== e.id)));
      select('node', e.from);
      break;
    }
    case 'rebindType':
      applyField(connector(selected.id), $('[data-edge-field=source]').value);
      break;
  }
});

function applyField(e, key) {
  const match = available(e.from).find((x) => refKey(x.ref) === key);
  mutate(() => {
    e.source = match?.ref;
    e.expectedType = match?.type;
    e.op = 'eq';
    e.value = match?.type === 'boolean' ? 'false' : match?.type === 'number' ? '0' : '';
  });
  renderInspector(true);
}
function outputValue(p, key, value) {
  if (key === 'format') {
    const ext = { Markdown: '.md', HTML: '.html', PDF: '.pdf', DOCX: '.docx' }[value];
    for (const prop of ['path', 'name']) p[prop] = p[prop].replace(/\.(md|docx|pdf|html)$/i, ext);
  }
  p[key] = value;
}
function editForm(el) {
  const d = el.dataset,
    n = node(selected.id),
    p = currentPort(),
    e = connector(selected.id);
  const value = el.type === 'checkbox' ? el.checked : el.value;
  if (el.id === 'prompt') n.prompt = value;
  else if (d.coopField)
    n.collaboration[d.coopField] = el.type === 'number' && value !== '' ? Number(value) : value;
  else if (d.nodeField) n[d.nodeField] = value;
  else if (d.portField) outputValue(p, d.portField, value);
  else if (d.outputLayer)
    p.layers = Array.from(
      document.querySelectorAll('[data-output-layer]:checked'),
      (box) => box.dataset.outputLayer,
    );
  else if (d.fieldId) p.fields.find((f) => f.id === d.fieldId)[d.fieldKey] = value;
  else if (d.edgeField) e[d.edgeField] = value;
}
$('#inspector').addEventListener('input', (event) => {
  const el = event.target;
  if (!el.matches('input:not([type=checkbox]),textarea')) return;
  if (!el.dataset.editing) {
    remember();
    el.dataset.editing = 'yes';
  }
  editForm(el);
  if (el.id !== 'prompt') renderGraph();
  sync();
  if (el.dataset.edgeField && $('#expression'))
    $('#expression').textContent = expressionFor(connector(selected.id));
});
$('#inspector').addEventListener('focusout', (event) => {
  const el = event.target;
  if (!el.dataset.editing) return;
  delete el.dataset.editing;
  if (el.dataset.portField === 'name') $('.port-choice[aria-pressed=true] b').textContent = el.value;
});
$('#inspector').addEventListener('change', (event) => {
  const el = event.target;
  if (!el.matches('select,input[type=checkbox]')) return;
  if (handleCooperation(el)) return;
  if (el.dataset.edgeField === 'source') return applyField(connector(selected.id), el.value);
  mutate(() => editForm(el));
  renderInspector(true);
});
$('#modal').addEventListener('click', (event) => {
  const button = event.target.closest('button');
  if (!button) return;
  const n = node(selected.id),
    d = $('#modal'),
    data = button.dataset;
  if (data.close != null) d.close();
  if (data.newKind) newOutput(data.newKind);
  if (data.fix != null) {
    const issue = check()[Number(data.fix)];
    d.close();
    locate(issue);
  }
  if (data.handoffState) previewHandoff(data.handoffState, $('#previewInput').value);
  switch (button.id) {
    case 'confirmDiscard':
      draft = clone(saved);
      past = [];
      future = [];
      resetSelection();
      d.close();
      render();
      notify('已恢复到 v' + rev);
      break;
    case 'acceptOptimize':
      mutate(() => (n.prompt = $('#candidate').value));
      renderInspector();
      d.close();
      notify('已采纳到草稿，可撤销');
      break;
    case 'renameApply': {
      const title = $('#nodeName').value.trim();
      if (!title) {
        $('#nodeName').focus();
        return;
      }
      if (n.title !== title) mutate(() => (n.title = title));
      renderInspector(true);
      d.close();
      break;
    }
    case 'confirmDeleteNode': {
      const id = n.id;
      mutate(() => {
        draft.nodes = draft.nodes.filter((x) => x.id !== id);
        draft.edges = draft.edges.filter((e) => e.from !== id && e.to !== id);
      });
      d.close();
      select('node', 'start');
      break;
    }
    case 'confirmDeletePort':
      mutate(() => (n.ports = n.ports.filter((p) => p.id !== expandedPort)));
      expandedPort = n.ports[0]?.id;
      renderInspector();
      d.close();
      break;
  }
});
$('#filePicker').onchange = (event) => {
  const files = Array.from(event.target.files, (f) => ({ name: f.name, size: f.size, type: f.type }));
  if (!files.length) return;
  mutate(() => {
    const n = node(selected.id);
    n.files ??= [];
    n.files.push(...files);
  });
  renderInspector(true);
  notify('已添加本地文件引用');
  event.target.value = '';
};
function showPanel(show) {
  document.body.classList.toggle('hide-inspector', !show);
  if (show) document.body.classList.remove('open-palette');
}
$('#showInspector').onclick = () => showPanel(true);
$('#showPalette').onclick = () => {
  if (innerWidth <= 1180) {
    document.body.classList.toggle('open-palette');
    if (innerWidth <= 820) showPanel(false);
  } else document.body.classList.remove('hide-palette');
};
$('#hidePalette').onclick = () => {
  document.body.classList.remove('open-palette');
  document.body.classList.add('hide-palette');
};
function addNode(kind, p) {
  if (!Object.hasOwn(names, kind) || ['start', 'end'].includes(kind)) return;
  const id = uid(kind),
    d = dimensions({ kind }),
    n = {
      id,
      kind,
      title: '新建' + names[kind],
      x: Math.max(12, Math.round(p.x / horizontalRatio() - d.w / 2)),
      y: Math.max(12, Math.round(p.y - d.h / 2)),
      prompt: '',
      cli: 'Codex',
      effort: '项目默认',
      inputs: [],
      ports: [],
      files: [],
    };
  mutate(() => draft.nodes.push(n));
  jumpToNode(id, 'inputs');
  notify('已加入草稿，请拖动连接点连线');
}
for (const item of document.querySelectorAll('.palette-node')) {
  item.ondragstart = (event) => {
    event.dataTransfer.setData('text/plain', item.dataset.kind);
    event.dataTransfer.effectAllowed = 'copy';
  };
  item.onclick = () =>
    addNode(item.dataset.kind, {
      x: 152,
      y: Math.max(...draft.nodes.map((n) => n.y + dimensions(n).h)) + 80,
    });
}
const worldPoint = (x, y) => {
  const rect = $('#world').getBoundingClientRect();
  return { x: (x - rect.left) / scale, y: (y - rect.top) / scale };
};
$('#canvasScroll').ondragover = (event) => event.preventDefault();
$('#canvasScroll').ondrop = (event) => {
  event.preventDefault();
  addNode(event.dataTransfer.getData('text/plain'), worldPoint(event.clientX, event.clientY));
};

let drag = null,
  connect = null;
$('#world').addEventListener('pointerdown', (event) => {
  if (event.button !== 0) return;
  const target = event.target.closest('[data-node]');
  if (!target) return;
  const id = target.dataset.node,
    at = worldPoint(event.clientX, event.clientY);
  if (event.target.closest('[data-port]')) {
    connect = { id, at };
    document.body.classList.add('connecting');
  } else {
    const n = node(id);
    drag = { id, at, x: n.x, y: n.y, moved: false };
  }
  event.preventDefault();
});
window.addEventListener('pointermove', (event) => {
  if (!connect && !drag) return;
  const pt = worldPoint(event.clientX, event.clientY);
  if (connect) $('#wire').setAttribute('d', `M${connect.at.x} ${connect.at.y} L${pt.x} ${pt.y}`);
  if (!drag) return;
  const dx = (pt.x - drag.at.x) / horizontalRatio(),
    dy = pt.y - drag.at.y;
  if (!drag.moved && Math.abs(dx) + Math.abs(dy) > 4) {
    remember();
    drag.moved = true;
  }
  if (drag.moved) {
    const n = node(drag.id);
    n.x = Math.max(12, Math.round(drag.x + dx));
    n.y = Math.max(12, Math.round(drag.y + dy));
    renderGraph();
    sync();
  }
});
function clearDrag() {
  drag = null;
  connect = null;
  $('#wire').setAttribute('d', '');
  document.body.classList.remove('connecting');
}
function connectNodes(from, to) {
  if (from === to || upstream(from).has(to)) return notify('无法连接，普通依赖形成了环');
  if (node(from).kind === 'end' || node(to).kind === 'start') return notify('请从开始节点连向后续节点');
  if (draft.edges.some((e) => e.from === from && e.to === to)) return notify('这两个节点已连接');
  const id = uid('edge');
  mutate(() => draft.edges.push({ id, from, to }));
  select('edge', id);
}
window.addEventListener('pointerup', (event) => {
  const target = document.elementFromPoint(event.clientX, event.clientY)?.closest('[data-node]');
  if (connect && target) connectNodes(connect.id, target.dataset.node);
  if (drag && (drag.moved || target?.dataset.node === drag.id)) {
    const same = selected.type === 'node' && selected.id === drag.id;
    select('node', drag.id, same ? tab : undefined, same ? expandedPort : undefined);
  }
  clearDrag();
});
window.addEventListener('pointercancel', clearDrag);
$('#edges').addEventListener('click', (event) => {
  const choice = event.target.closest('[data-edge]');
  if (choice) select('edge', choice.dataset.edge);
});
$('#world').onkeydown = (event) => {
  if (event.key !== 'Enter' && event.key !== ' ') return;
  event.preventDefault();
  const el = event.target.closest('[data-node],[data-edge]');
  if (!el) return;
  if (el.dataset.node) select('node', el.dataset.node);
  else select('edge', el.dataset.edge);
};
function zoom(value) {
  scale = Math.max(0.45, Math.min(1.6, value));
  $('#world').style.zoom = scale;
  $('#zoom').textContent = Math.round(scale * 100) + '%';
}
function fit() {
  const area = $('#canvasScroll'),
    world = $('#world');
  zoom(
    Math.min(1, (area.clientWidth - 10) / world.offsetWidth, (area.clientHeight - 6) / world.offsetHeight),
  );
  area.scrollTo(0, 0);
}
$('#zoomOut').onclick = () => zoom(scale - 0.1);
$('#zoomIn').onclick = () => zoom(scale + 0.1);
$('#zoom').onclick = () => zoom(1);
$('#fit').onclick = fit;
compactCanvas.addEventListener('change', () => {
  renderGraph();
  sync();
  fit();
});
document.addEventListener('keydown', (event) => {
  if (event.key === 'Escape' && !$('#modal').open) {
    clearDrag();
    document.body.classList.remove('open-palette');
    if (innerWidth <= 820) showPanel(false);
  }
  if (!event.ctrlKey && !event.metaKey) return;
  const key = event.key.toLowerCase();
  if (key === 's') {
    event.preventDefault();
    if (!$('#modal').open && dirty()) save();
  }
  if (key === 'z' && !$('#modal').open && !event.target.closest('input,textarea,select')) {
    event.preventDefault();
    event.shiftKey ? redo() : undo();
  }
});
// UI-SCROLL-001 / UI-CR049-v1：真实 scroll 事件、目标容器独立计时700ms，不因 hover/focus唤醒。
const scrollTimers = new WeakMap();
document.addEventListener(
  'scroll',
  (event) => {
    const el = event.target;
    if (!(el instanceof HTMLElement)) return;
    el.classList.add('is-scrolling');
    clearTimeout(scrollTimers.get(el));
    scrollTimers.set(
      el,
      setTimeout(() => el.classList.remove('is-scrolling'), 700),
    );
  },
  true,
);
window.addEventListener('beforeunload', (event) => {
  if (dirty()) {
    event.preventDefault();
    event.returnValue = '';
  }
});
if (params.get('theme') === 'dark') document.body.classList.add('dark');
if (scene === 'start' || scene === 'collaboration') selected = { type: 'node', id: 'start' };
if (scene === 'planner' || scene === 'proposal') {
  selected = { type: 'node', id: 'plan' };
  tab = scene === 'planner' ? 'prompt' : 'outputs';
}
if (scene === 'conflict') tab = 'prompt';
if (scene === 'outputs' || scene === 'document') {
  tab = 'outputs';
  expandedPort = 'analysis';
}
if (scene === 'memory') {
  tab = 'outputs';
  expandedPort = 'context';
}
if (scene === 'json') {
  tab = 'outputs';
  expandedPort = 'decision';
}
if (scene === 'prompt' || scene === 'optimize') tab = 'prompt';
if (scene === 'condition') selected = { type: 'edge', id: 'e4' };
if (scene === 'end') selected = { type: 'node', id: 'end' };
if (scene === 'join') selected = { type: 'node', id: 'join' };
render();
if (innerWidth <= 820 && !scene) showPanel(false);
fit();
if (scene === 'optimize') optimize();
if (scene === 'binding') openInput('context');
if (scene === 'states') previewHandoff(params.get('state') || 'ready');
if (scene === 'handoff') previewHandoff(params.get('state') || 'offered');
if (scene === 'conflict') showRoleConflict(node('analyze'));
