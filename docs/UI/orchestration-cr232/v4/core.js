/* UI-CR232-v4：仅设计资源，不连接业务、CLI、网络或正式数据库。 */
const $ = (s, root = document) => root.querySelector(s);
const esc = (value) =>
  String(value ?? '').replace(
    /[&<>"']/g,
    (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[c],
  );
const clone = (value) => JSON.parse(JSON.stringify(value));
const icon = (name) => `<svg aria-hidden="true"><use href="#i-${name}"/></svg>`;
const params = new URLSearchParams(location.search);
const scene = params.get('scene');
const base = FlowIO.fixture(
  ['collaboration', 'planner', 'proposal', 'handoff', 'conflict'].includes(scene),
);
let draft = clone(base),
  saved = clone(base),
  selected = { type: 'node', id: 'analyze' },
  past = [],
  future = [],
  rev = 12,
  scale = 1,
  tab = 'inputs',
  expandedPort = 'analysis';
let toastTimer,
  pendingOptimization = '',
  editingInput = null;
const names = {
  task: 'AI 执行',
  review: '评审',
  output: '产出',
  gateway: '条件网关',
  parallel: '并行网关',
  join: '汇聚网关',
  start: '开始',
  end: '结束',
};
const kindLabels = { json: 'JSON 数据', document: '文档', memory: '分层记忆', text: '纯文本' };
const purposeLabels = { intermediate: '中间产物', final: '最终交付', handoff: '节点交接' };
// 节点属性的写入顺序不构成修改；来源与路径的数组顺序有业务含义。
const definition = (graph) =>
  JSON.stringify(graph, (_, value) =>
    value && typeof value === 'object' && !Array.isArray(value)
      ? Object.fromEntries(
          Object.keys(value)
            .sort()
            .map((key) => [key, value[key]]),
        )
      : value,
  );
const dirty = () => definition(saved) !== definition(draft);
const node = (id) => draft.nodes.find((n) => n.id === id);
const dimensions = (n) =>
  ['start', 'end'].includes(n.kind)
    ? { w: 42, h: 42 }
    : ['gateway', 'parallel', 'join'].includes(n.kind)
      ? { w: 50, h: 50 }
      : { w: 242, h: 78 };
const upstream = (id) => FlowIO.upstream(draft, id);
const resolve = (source) => FlowIO.resolve(draft, source);
const available = (id) => FlowIO.sources(draft, id);
const currentPort = () => node(selected.id)?.ports.find((p) => p.id === expandedPort);
const compactCanvas = matchMedia('(max-width: 620px)');
const horizontalRatio = () => (compactCanvas.matches ? 0.55 : 1);
function visualBox(n) {
  const size = dimensions(n);
  const w = compactCanvas.matches && isTask(n) ? 166 : size.w;
  const x = (n.x + size.w / 2) * horizontalRatio() - w / 2;
  return { x: Math.max(9, x), y: n.y, w, h: size.h };
}

const kindIcon = { document: 'file', json: 'json', memory: 'layers', text: 'text' };
const namesByKind = {
  task: 'spark',
  review: 'task',
  output: 'file',
  gateway: 'branch',
  join: 'flow',
  parallel: 'flow',
  start: 'route',
  end: 'scope',
};
const isTask = (n) => n && ['task', 'review', 'output'].includes(n.kind);
const connector = (id) => draft.edges.find((e) => e.id === id);
const refKey = (s) => [s.nodeId, s.portId, s.fieldId || ''].join('|');
const layerNames = (ids) =>
  (ids || []).map((id) => FlowIO.layers.find((l) => l.id === id)?.title || id).join('、');
const badge = (title, kind = 'neutral') => `<span class="badge ${kind}">${esc(title)}</span>`;
const tone = (k) => `<span class="type-icon ${k}">${icon(kindIcon[k] || namesByKind[k])}</span>`;
const uid = (kind) => kind + '_' + crypto.randomUUID().slice(0, 8);
function notify(message) {
  $('#toast').textContent = message;
  $('#toast').hidden = false;
  clearTimeout(toastTimer);
  toastTimer = setTimeout(() => ($('#toast').hidden = true), 2600);
}
function snapshot() {
  return { graph: clone(draft), focus: { ...selected }, tab, expandedPort };
}
function remember() {
  past.push(snapshot());
  if (past.length > 60) past.shift();
  future = [];
}
function mutate(fn, repaint = true) {
  remember();
  fn();
  if (repaint) renderGraph();
  sync();
}
function restore(entry) {
  draft = entry.graph;
  selected = entry.focus;
  tab = entry.tab;
  expandedPort = entry.expandedPort;
  render();
}
function undo() {
  if (past.length) {
    future.push(snapshot());
    restore(past.pop());
  }
}
function redo() {
  if (future.length) {
    past.push(snapshot());
    restore(future.pop());
  }
}
function sync() {
  const changed = dirty();
  $('#version').textContent = 'v' + rev;
  $('#saveState').textContent = changed ? '未保存' : '已生效';
  $('#saveState').classList.toggle('saved', !changed);
  $('#save').disabled = $('#discard').disabled = !changed;
  $('#undo').disabled = !past.length;
  $('#redo').disabled = !future.length;
  $('#counts').textContent = `${draft.nodes.length} 个节点 · ${draft.edges.length} 条连线`;
  const issues = FlowIO.validate(draft);
  showIssues(issues);
  $('#validate').classList.toggle('invalid', !!issues.length);
  $('#validate span').textContent = issues.length ? issues.length + ' 项待修正' : '检查流程';
  for (const el of document.querySelectorAll('[data-node]'))
    el.classList.toggle(
      'has-error',
      issues.some((i) => i.nodeId === el.dataset.node),
    );
  for (const el of document.querySelectorAll('[data-edge]'))
    el.classList.toggle(
      'has-error',
      issues.some((i) => i.edgeId === el.dataset.edge),
    );
  for (const item of document.querySelectorAll('.palette-node')) {
    item.disabled =
      ['start', 'end'].includes(item.dataset.kind) && draft.nodes.some((n) => n.kind === item.dataset.kind);
    item.draggable = !item.disabled;
    if (item.disabled) item.title = '流程中已有' + names[item.dataset.kind] + '节点';
  }
}
function center(n) {
  const d = visualBox(n);
  return { x: d.x + d.w / 2, y: d.y + d.h / 2 };
}
function pathFor(a, b) {
  const ca = center(a),
    cb = center(b),
    da = visualBox(a),
    db = visualBox(b);
  const dx = cb.x - ca.x,
    dy = cb.y - ca.y,
    sign = Math.sign(dx) || 1;
  if (Math.abs(dy) < (da.h + db.h) / 2 + 24 && Math.abs(dx) > (da.w + db.w) / 2 + 16) {
    const x1 = ca.x + (sign * da.w) / 2,
      x2 = cb.x - (sign * db.w) / 2,
      mid = (x1 + x2) / 2;
    return {
      path: `M${x1} ${ca.y} C${mid} ${ca.y} ${mid} ${cb.y} ${x2} ${cb.y}`,
      x: mid,
      y: (ca.y + cb.y) / 2,
    };
  }
  const direction = dy >= 0 ? 1 : -1,
    x1 = ca.x,
    y1 = ca.y + (direction * da.h) / 2,
    x2 = cb.x,
    y2 = cb.y - (direction * db.h) / 2;
  const mid = (y1 + y2) / 2,
    r = Math.min(10, Math.abs(dx) / 2, Math.abs(y2 - y1) / 2);
  let path = `M${x1} ${y1} L${x2} ${y2}`;
  if (r > 0)
    path = `M${x1} ${y1} V${mid - direction * r} Q${x1} ${mid} ${x1 + sign * r} ${mid} H${x2 - sign * r} Q${x2} ${mid} ${x2} ${mid + direction * r} V${y2}`;
  return { path, x: x2, y: mid };
}
function conditionLabel(e) {
  if (e.fallback) return '其余情况 · 默认';
  const r = resolve(e.source);
  if (!r?.field) return e.source ? '字段已失效' : '设置条件';
  return `${r.field.name} ${e.op === 'eq' ? '=' : e.op === 'ne' ? '≠' : e.op === 'gte' ? '≥' : '包含'} ${e.value}`;
}

function renderGraph() {
  $('#nodes').innerHTML = draft.nodes
    .map((n) => {
      const event = ['start', 'end'].includes(n.kind),
        task = isTask(n),
        active = selected.type === 'node' && selected.id === n.id;
      const planner = n.coordinationRole === 'planner';
      const info = planner
        ? '协调 · 提交计划提案'
        : task
          ? `${n.inputs.length + (n.files?.length || 0)} 输入 · ${n.ports.length} 输出`
          : '';
      const outputs = [...new Set(n.ports.map((p) => p.kind))]
        .map((k) => `<span title="${kindLabels[k]}" class="${k}">${icon(kindIcon[k])}</span>`)
        .join('');
      const card = `${planner ? '<span class="type-icon coord-icon">' + icon('flow') + '</span>' : tone(n.kind)}<div class="node-text"><b>${esc(n.title) || '未命名'}</b><small>${info}</small></div><div class="node-types">${outputs}</div>`;
      const mark = event ? (n.kind === 'end' ? '■' : '▶') : n.kind === 'gateway' ? '×' : '+';
      const shape = `<span class="symbol">${mark}</span><span class="node-label">${esc(n.title)}${n.kind === 'start' && n.collaboration ? ' · 可靠协作' : ''}</span>`;
      const ports =
        n.kind === 'end'
          ? ''
          : ['top', 'right', 'bottom', 'left']
              .map((side) => `<span class="port" data-port="${side}" title="拖到目标节点建立连线"></span>`)
              .join('');
      const box = visualBox(n);
      return `<div role="button" tabindex="0" data-node="${n.id}" aria-label="${esc(n.title)}" title="${esc(n.title)}" aria-pressed="${active}" class="flow-node ${n.kind} ${task ? 'node-card' : event ? 'event-node' : 'gateway-node'} ${active ? 'selected' : ''}" style="width:${box.w}px;left:${box.x}px;top:${box.y}px">${task ? card : shape}${ports}</div>`;
    })
    .join('');
  const w = Math.max(
    720 * horizontalRatio(),
    ...draft.nodes.map((n) => {
      const box = visualBox(n);
      return box.x + box.w + (isTask(n) ? (compactCanvas.matches ? 9 : 36) : 145);
    }),
  );
  const h = Math.max(710, ...draft.nodes.map((n) => n.y + dimensions(n).h + 24));
  $('#world').style.width = w + 'px';
  $('#world').style.height = h + 'px';
  const markers = ['normal', 'on']
    .map(
      (type) =>
        `<marker id="arrow-${type}" markerUnits="userSpaceOnUse" viewBox="0 0 10 10" refX="9" refY="5" markerWidth="10" markerHeight="10" orient="auto"><path d="M1 1 L9 5 L1 9" fill="none" stroke="var(--${type === 'on' ? 'teal' : 'edge'})" stroke-width="1.7"/></marker>`,
    )
    .join('');
  $('#edges').innerHTML =
    '<defs>' +
    markers +
    '</defs>' +
    draft.edges
      .map((e) => {
        const a = node(e.from),
          b = node(e.to);
        if (!a || !b) return '';
        const { path, x, y } = pathFor(a, b);
        const active = selected.type === 'edge' && selected.id === e.id;
        const condition = a.kind === 'gateway';
        const label = conditionLabel(e),
          short = label.length > 32 ? label.slice(0, 29) + '…' : label;
        const width = Math.max(
          108,
          16 + Array.from(short).reduce((total, c) => total + (c.charCodeAt(0) > 127 ? 13 : 7.4), 0),
        );
        const tag = condition
          ? `<g class="edge-tag ${e.fallback ? 'fallback' : ''}" transform="translate(${x - width / 2},${y - 14})"><title>${esc(label)}</title><rect width="${width}" height="28" rx="7"/><text x="${width / 2}" y="18" text-anchor="middle">${esc(short)}</text></g>`
          : '';
        const description = a.title + ' → ' + b.title + (condition ? '，' + label : '');
        return `<g tabindex="0" role="button" aria-label="${esc(description)}" data-edge="${e.id}" class="connection ${active ? 'selected' : ''}"><path class="edge-line" d="${path}" marker-end="url(#arrow-${active ? 'on' : 'normal'})"/><path class="edge-hit" d="${path}"/>${tag}</g>`;
      })
      .join('');
}
function renderLibrary() {
  const groups = [
    ['任务节点', ['task', 'review', 'output']],
    ['流程控制', ['gateway', 'parallel', 'join']],
    ['事件', ['start', 'end']],
  ];
  $('#library').innerHTML = groups
    .map(
      ([title, items]) =>
        `<section><h3>${title}</h3>${items
          .map((kind) => {
            const symbol = ['task', 'review', 'output'].includes(kind)
              ? tone(kind)
              : `<span class="mini ${kind}"><span>${{ gateway: '×', parallel: '+', join: '+', start: '▶', end: '■' }[kind]}</span></span>`;
            return `<button class="palette-node" data-kind="${kind}" draggable="true" title="拖入画布或点击添加">${symbol}${names[kind]}<span class="grip" aria-hidden="true"></span></button>`;
          })
          .join('')}</section>`,
    )
    .join('');
}
renderLibrary();
