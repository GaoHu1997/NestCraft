/* UI-CR232-v3 绑定弹窗单独保留编辑副本 */
const aggregateNames = {
  single: '单一来源',
  collect: '收集已激活来源',
  first_available: '按顺序取首个可用',
};
function candidatesFor(i) {
  return available(selected.id).filter((x) => x.port.kind === i.kind);
}
function openInput(id) {
  const n = node(selected.id);
  const existing = n.inputs.find((i) => i.id === id);
  let index = 1;
  while (n.inputs.some((i) => i.alias === 'input_' + index)) index++;
  editingInput = existing
    ? clone(existing)
    : {
        id: uid('input'),
        alias: 'input_' + index,
        kind: 'json',
        sources: [],
        required: true,
        aggregation: 'single',
        read: 'value',
      };
  renderBinding();
}
function sourceChoices(i) {
  const candidates = candidatesFor(i),
    ids = i.sources.map(refKey);
  const choices = candidates
    .map((x, index) => {
      const priority = ids.indexOf(refKey(x.ref));
      return `<button class="source-option" data-pick-source="${index}" aria-pressed="${priority >= 0}">
      <span class="choose-mark">${priority < 0 ? '' : i.aggregation === 'single' ? icon('check') : priority + 1}</span>
      <span><b>${esc(x.node.title)} / ${esc(x.port.name)}${x.field ? ' · ' + esc(x.field.name) : ''}</b>
      <small>${esc(x.path)} · ${esc(x.type)}</small></span></button>`;
    })
    .join('');
  const sorted = i.sources
    .map((ref, index) => {
      const source = resolve(ref),
        invalid = !candidates.some((c) => refKey(c.ref) === refKey(ref));
      if (i.aggregation === 'single' && !invalid) return '';
      return `<div class="priority"><b>${index + 1}</b><span>${invalid ? '失效来源' : esc(source.path)}</span>
   <button data-move="-1" data-index="${index}" class="icon" aria-label="上移来源 ${index + 1}" ${index === 0 ? 'disabled' : ''}>↑</button>
   <button data-move="1" data-index="${index}" class="icon" aria-label="下移来源 ${index + 1}" ${index === i.sources.length - 1 ? 'disabled' : ''}>↓</button>
   <button data-remove-source="${index}" class="icon" aria-label="移除来源 ${index + 1}">${icon('close')}</button></div>`;
    })
    .join('');
  return `<section><h3>上游输出</h3><div class="source-list scroll">${choices || '<p class="empty">没有匹配的上游输出。请先连接上游并设置相应产物。</p>'}</div>
  ${sorted ? '<h4>引用顺序</h4>' + sorted : ''}
  <p class="hint">${i.aggregation === 'single' ? '仅列出已连接的上游输出。' : i.aggregation === 'collect' ? '按上方顺序收集已激活分支的结果，分别保留来源。' : '按优先级取首个可用结果。权限或读取异常需先处理。'}</p>
  ${i.kind === 'memory' ? requiredPolicy(i) : ''}</section>`;
}
function requiredPolicy(i) {
  return `<label class="check line-switch"><input id="bindingRequired" type="checkbox" ${i.required ? 'checked' : ''}>必需输入</label>
  <p class="hint">${i.required ? '输入缺失时，暂停节点并提示补齐。' : '缺失时跳过并保留记录。'}<br>无读取权限或版本失效时需处理。</p>`;
}
function bindingPolicy(i) {
  const memory = i.kind === 'memory';
  const layers =
    memory && i.sources.length
      ? FlowIO.layers.filter((l) => i.sources.every((ref) => resolve(ref)?.port.layers?.includes(l.id)))
      : [];
  const layerList = layers
    .map(
      (l) =>
        `<label class="layer ${i.layers.includes(l.id) ? 'chosen' : ''}"><input type="checkbox" data-input-layer="${l.id}" ${i.layers.includes(l.id) ? 'checked' : ''}><span>${l.title}<small>${l.detail}</small></span></label>`,
    )
    .join('');
  const normal = i.kind === 'json' ? '读取所选 JSON 值，保留字段类型。' : '固定产物版本，按需读取正文。';
  return `<section><h3>${memory ? '读取哪些记忆层' : '消费规则'}${memory ? badge('本次运行', 'memory') : ''}</h3>
  ${
    memory
      ? `<div class="layer-stack">${layerList || `<p class="empty">${i.sources.length ? '所选来源没有共同的记忆层，请分别绑定。' : '选择上游记忆后可勾选层级。'}</p>`}</div>
  <p class="hint">${i.sources.length > 1 ? '仅列出所有来源共同声明的层。' : ''}先读取所选层的索引，按需回读原件。仅限本次运行。</p>`
      : `<div class="formula">${normal}</div>`
  }
  ${memory ? '' : requiredPolicy(i)}
  </section>`;
}
function renderBinding() {
  const i = editingInput,
    n = node(selected.id),
    existing = n.inputs.some((x) => x.id === i.id);
  const scroll = $('#modal .modal-body')?.scrollTop || 0,
    list = $('.source-list')?.scrollTop || 0;
  const body = `<div class="fields binding-top">
  <label>输入变量名<input id="bindingAlias" value="${esc(i.alias)}"></label>
  <label>来源类型<select id="bindingKind">${options(kindLabels, i.kind)}</select></label>
  <label>多来源处理<select id="bindingAggregate">${options(aggregateNames, i.aggregation)}</select></label></div>
  <div class="binding-layout">${sourceChoices(i)}${bindingPolicy(i)}</div>`;
  const remove = existing
    ? '<button class="text-link danger" id="removeInput">' + icon('delete') + '移除输入</button>'
    : '';
  modal(
    (existing ? '配置' : '添加') + '输入 · ' + n.title,
    body,
    remove +
      '<span class="grow"></span><button data-close>取消</button><button class="primary" id="acceptBinding">应用到草稿</button>',
    'binding-dialog',
  );
  $('#modal .modal-body').scrollTop = scroll;
  $('.source-list').scrollTop = list;
}
function bindingError(i, n) {
  if (!/^[A-Za-z_]\w*$/.test(i.alias)) return '变量名以字母或下划线开头，只能包含字母、数字和下划线。';
  if (n.inputs.some((x) => x.id !== i.id && x.alias === i.alias)) return '变量名重复，请换一个名称。';
  if (!i.sources.length) return '请至少选择一个来源。';
  if (i.sources.some((s) => !candidatesFor(i).some((x) => refKey(x.ref) === refKey(s))))
    return '请移除失效来源，重新选择上游。';
  if (i.kind === 'memory' && !i.layers?.length) return '请至少选择一个记忆层。';
  if (
    i.kind === 'memory' &&
    i.layers.some((l) => i.sources.some((s) => !resolve(s)?.port.layers.includes(l)))
  )
    return '上游记忆层已变更，请重新选择。';
  return '';
}

function updateLayers() {
  const i = editingInput;
  if (i.kind === 'memory')
    i.layers = (i.layers || []).filter(
      (l) => i.sources.length && i.sources.every((s) => resolve(s)?.port.layers?.includes(l)),
    );
}
$('#modal').addEventListener('input', (event) => {
  if (event.target.id === 'bindingAlias') editingInput.alias = event.target.value;
  $('#bindingError')?.remove();
});
$('#modal').addEventListener('change', (event) => {
  const el = event.target,
    i = editingInput;
  if (el.id === 'previewInput') return previewHandoff(el.dataset.state, el.value);
  if (!i) return;
  if (el.id === 'bindingKind') {
    i.kind = el.value;
    i.sources = [];
    i.read = i.kind === 'json' ? 'value' : 'on_demand';
    if (i.kind === 'memory') i.layers = [];
    else delete i.layers;
    renderBinding();
  }
  if (el.id === 'bindingAggregate') {
    i.aggregation = el.value;
    if (el.value === 'single') {
      delete i.activeOnly;
      i.sources = i.sources.slice(0, 1);
    } else i.activeOnly = true;
    updateLayers();
    renderBinding();
  }
  if (el.id === 'bindingRequired') {
    i.required = el.checked;
    renderBinding();
  }
  if (el.dataset.inputLayer) {
    i.layers = Array.from(
      document.querySelectorAll('[data-input-layer]:checked'),
      (box) => box.dataset.inputLayer,
    );
    el.closest('label').classList.toggle('chosen', el.checked);
  }
});
$('#modal').addEventListener('click', (event) => {
  const button = event.target.closest('button'),
    i = editingInput;
  if (!button || !i) return;
  const n = node(selected.id),
    data = button.dataset;
  if (data.pickSource != null) {
    const { ref } = candidatesFor(i)[Number(data.pickSource)];
    if (i.aggregation === 'single') i.sources = [ref];
    else {
      const idx = i.sources.findIndex((s) => refKey(s) === refKey(ref));
      if (idx === -1) i.sources.push(ref);
      else i.sources.splice(idx, 1);
    }
    updateLayers();
    renderBinding();
  }
  if (data.move) {
    const index = Number(data.index),
      next = index + Number(data.move);
    if (next >= 0 && next < i.sources.length) {
      [i.sources[index], i.sources[next]] = [i.sources[next], i.sources[index]];
      renderBinding();
    }
  }
  if (data.removeSource != null) {
    i.sources.splice(Number(data.removeSource), 1);
    updateLayers();
    renderBinding();
  }
  if (button.id === 'acceptBinding') {
    i.alias = i.alias.trim();
    updateLayers();
    const error = bindingError(i, n);
    if (error) {
      $('#bindingError')?.remove();
      $('#modal footer').insertAdjacentHTML(
        'beforebegin',
        `<div class="error" id="bindingError" role="alert">${esc(error)}</div>`,
      );
      return;
    }
    FlowIO.rememberTypes(draft, i);
    const idx = n.inputs.findIndex((x) => x.id === i.id);
    const before = idx >= 0 ? n.inputs[idx] : null;
    if (JSON.stringify(before) !== JSON.stringify(i))
      mutate(() => {
        if (!before) n.inputs.push(clone(i));
        else {
          FlowIO.renameInput(n, before.alias, i.alias);
          n.inputs[idx] = clone(i);
        }
      });
    if (before && before.alias !== i.alias) notify('已同步更新提示词中的变量引用');
    $('#modal').close();
    renderInspector(true);
  }
  if (button.id === 'removeInput') {
    mutate(() => (n.inputs = n.inputs.filter((x) => x.id !== i.id)));
    $('#modal').close();
    renderInspector();
    if (n.prompt?.includes('{{' + i.alias + '}}')) notify('提示词仍引用此输入，可撤销或修改提示词');
  }
});
$('#modal').addEventListener('close', () => {
  editingInput = null;
});
