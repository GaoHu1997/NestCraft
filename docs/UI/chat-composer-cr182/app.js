const $ = id => document.getElementById(id);
let opened = false;

const files = [
  ['src/modules/chat/ChatPanel.tsx', 128, 34],
  ['src/modules/chat/composer-hat.css', 12, 8],
  ['docs/PRD/BUG-068-会话阅读列拖宽下方会话框未同步改变.md', 86, 0],
  ['src/modules/chat/WorkspaceChangesBar.tsx', 19, 7],
];
const stats = {
  full: ['会话 12 轮 36 步 · 24 tok/s', 'Token 22K tok · 缓存 60%', '上下文 30%'],
  partial: ['会话 12 轮', 'Token 7K tok', '上下文 ~38.4K tok'],
  zero: ['会话 0 轮 0 步 · 0 tok/s', 'Token 0 tok · 缓存 0%', '上下文 0%'],
};

/* ---------- BUG-068：与 reading-column.tsx 同构的阅读列控制器（消息区与下方会话框同步） ---------- */
const READING_COLUMN_MAX = 780;
const READING_COLUMN_MIN = 520;
const WIDE = 900;
const MID = 620;
const SIDE_MIN = 44;
const NARROW_SIDE = 34;
const GAP = 14;
const RIGHT_MIN = 10;
const KEY_STEP = 8;
const KEY_STEP_LARGE = 32;

const clamp = (v, min, max) => Math.max(min, Math.min(max, v));
let preferredSides = null; // null = 自动 780px 居中；拖动后为 { left, right }

function getReadingColumn(width, preferred) {
  const measured = Number.isFinite(width) && width > 0 ? width : 0;
  const band = measured >= WIDE ? 'wide' : measured >= MID ? 'mid' : 'narrow';
  if (band === 'narrow') {
    return { band, left: NARROW_SIDE, right: GAP, resizable: false, maxLeft: NARROW_SIDE, maxRight: GAP, colWidth: Math.max(0, measured - NARROW_SIDE - GAP) };
  }
  if (band === 'mid') {
    return { band, left: SIDE_MIN, right: GAP, resizable: false, maxLeft: SIDE_MIN, maxRight: GAP, colWidth: Math.max(0, measured - SIDE_MIN - GAP) };
  }
  const maxLeft = Math.max(SIDE_MIN, measured - READING_COLUMN_MIN - RIGHT_MIN);
  const maxRight = Math.max(RIGHT_MIN, measured - READING_COLUMN_MIN - SIDE_MIN);
  if (!preferred) {
    const side = Math.max(SIDE_MIN, Math.round((measured - READING_COLUMN_MAX) / 2));
    return { band, left: side, right: side, resizable: true, maxLeft, maxRight, colWidth: Math.max(0, measured - side * 2) };
  }
  const left = clamp(Math.round(preferred.left), SIDE_MIN, maxLeft);
  const right = clamp(Math.round(preferred.right), RIGHT_MIN, Math.max(RIGHT_MIN, measured - READING_COLUMN_MIN - left));
  return { band, left, right, resizable: true, maxLeft, maxRight, colWidth: Math.max(0, measured - left - right) };
}

function syncScrollGutter() {
  const chat = $('chat');
  const scroller = $('messages');
  if (!chat || !scroller) return 0;
  const gutter = Math.max(0, Math.round(scroller.offsetWidth - scroller.clientWidth));
  chat.style.setProperty('--chat-scroll-gutter', `${gutter}px`);
  return gutter;
}

function applyReadingColumn() {
  const chat = $('chat');
  const scroller = $('messages');
  if (!chat || !scroller) return;
  const width = Math.round(chat.getBoundingClientRect().width);
  const layout = getReadingColumn(width, preferredSides);
  chat.style.setProperty('--chat-col-l', `${layout.left}px`);
  chat.style.setProperty('--chat-col-r', `${layout.right}px`);
  // 必须在写入新的左右留白之后再实测滚动条槽位，避免窄列出现滚动条、拉宽后滚动条消失时残留旧 10px 误差。
  const gutter = syncScrollGutter();
  const leftHandle = $('handle-left');
  const rightHandle = $('handle-right');
  if (leftHandle) {
    leftHandle.hidden = !layout.resizable;
    leftHandle.setAttribute('aria-valuemin', String(SIDE_MIN));
    leftHandle.setAttribute('aria-valuemax', String(layout.maxLeft));
    leftHandle.setAttribute('aria-valuenow', String(layout.left));
  }
  if (rightHandle) {
    rightHandle.hidden = !layout.resizable;
    rightHandle.setAttribute('aria-valuemin', String(RIGHT_MIN));
    rightHandle.setAttribute('aria-valuemax', String(layout.maxRight));
    rightHandle.setAttribute('aria-valuenow', String(layout.right));
  }
  const readout = $('col-readout');
  if (readout) readout.textContent = `${Math.max(0, layout.colWidth - gutter)}px`;
  if (opened) placePopover();
  return layout;
}

function commitSide(side, nextValue) {
  const width = Math.round($('chat').getBoundingClientRect().width);
  const base = preferredSides || (() => {
    const auto = getReadingColumn(width, null);
    return { left: auto.left, right: auto.right };
  })();
  const candidate = side === 'left' ? { ...base, left: nextValue } : { ...base, right: nextValue };
  const applied = getReadingColumn(width, candidate);
  preferredSides = { left: applied.left, right: applied.right };
  applyReadingColumn();
}

function resetReadingColumn() {
  preferredSides = null;
  applyReadingColumn();
}

function bindHandle(el, side) {
  let drag = null;
  const finish = (commitVal) => {
    if (!drag) return;
    if (drag.frame) cancelAnimationFrame(drag.frame);
    const focusBack = drag.focusBack;
    drag = null;
    el.removeAttribute('data-dragging');
    document.body.classList.remove('chat-col-resizing');
    if (commitVal != null) commitSide(side, commitVal);
    if (focusBack && focusBack !== el && focusBack.isConnected) {
      try { focusBack.focus({ preventScroll: true }); } catch {}
    }
  };

  el.addEventListener('pointerdown', (event) => {
    if (event.button !== 0 || !event.isPrimary) return;
    const width = Math.round($('chat').getBoundingClientRect().width);
    const cur = getReadingColumn(width, preferredSides);
    if (!cur.resizable) return;
    event.preventDefault();
    const focusBack = document.activeElement instanceof HTMLElement ? document.activeElement : null;
    el.focus({ preventScroll: true });
    try { el.setPointerCapture(event.pointerId); } catch { return; }
    const startValue = side === 'left' ? cur.left : cur.right;
    const minBound = side === 'left' ? SIDE_MIN : RIGHT_MIN;
    const maxBound = side === 'left' ? cur.maxLeft : cur.maxRight;
    drag = { id: event.pointerId, startX: event.clientX, startValue, value: startValue, minBound, maxBound, frame: 0, focusBack };
    el.setAttribute('data-dragging', 'true');
    document.body.classList.add('chat-col-resizing');
  });

  el.addEventListener('pointermove', (event) => {
    if (!drag || drag.id !== event.pointerId) return;
    const delta = event.clientX - drag.startX;
    drag.value = clamp(Math.round(drag.startValue + (side === 'left' ? delta : -delta)), drag.minBound, drag.maxBound);
    if (drag.frame) return;
    drag.frame = requestAnimationFrame(() => {
      if (!drag) return;
      drag.frame = 0;
      $('chat').style.setProperty(side === 'left' ? '--chat-col-l' : '--chat-col-r', `${drag.value}px`);
      const width = Math.round($('chat').getBoundingClientRect().width);
      const other = side === 'left'
        ? parseFloat($('chat').style.getPropertyValue('--chat-col-r')) || 0
        : parseFloat($('chat').style.getPropertyValue('--chat-col-l')) || 0;
      const gutter = syncScrollGutter();
      if ($('col-readout')) $('col-readout').textContent = `${Math.max(0, width - drag.value - other - gutter)}px`;
      if (opened) placePopover();
    });
  });

  el.addEventListener('pointerup', (event) => {
    if (!drag || drag.id !== event.pointerId) return;
    finish(drag.value);
  });
  el.addEventListener('pointercancel', () => finish(null));
  el.addEventListener('lostpointercapture', () => finish(null));
  el.addEventListener('dblclick', (event) => {
    event.preventDefault();
    resetReadingColumn();
  });
  el.addEventListener('keydown', (event) => {
    if (event.altKey || event.ctrlKey || event.metaKey) return;
    if (event.key === 'Home') {
      event.preventDefault();
      resetReadingColumn();
      return;
    }
    if (event.key !== 'ArrowLeft' && event.key !== 'ArrowRight') return;
    const width = Math.round($('chat').getBoundingClientRect().width);
    const cur = getReadingColumn(width, preferredSides);
    if (!cur.resizable) return;
    const value = side === 'left' ? cur.left : cur.right;
    const minBound = side === 'left' ? SIDE_MIN : RIGHT_MIN;
    const maxBound = side === 'left' ? cur.maxLeft : cur.maxRight;
    const direction = event.key === 'ArrowRight' ? 1 : -1;
    const step = (event.shiftKey ? KEY_STEP_LARGE : KEY_STEP) * direction * (side === 'left' ? 1 : -1);
    event.preventDefault();
    commitSide(side, clamp(value + step, minBound, maxBound));
  });
}

/* ---------- 既有 CR-182 工作区变更浮层与统计预留 ---------- */
function placePopover() {
  const pop = $('changes-popover');
  const r = $('changes').getBoundingClientRect();
  pop.style.left = `${Math.max(12, Math.min(innerWidth - pop.offsetWidth - 12, r.right - pop.offsetWidth))}px`;
  const h = pop.offsetHeight;
  pop.style.top = `${Math.max(12, r.top - h - 8)}px`;
}
function close() {
  opened = false;
  $('changes').setAttribute('aria-expanded', 'false');
  $('changes-popover').hidden = true;
}
function renderFileList() {
  $('changes-popover').innerHTML = '<h2>工作区变更 · 106 个文件</h2>' + files.map(([name, add, del]) =>
    `<button class="change-row" type="button" data-file="${name}"><code>${name}</code><span class="delta"><span class="delta-add">+${add}</span> <span class="delta-del">-${del}</span></span></button>`
  ).join('');
}
function openChanges() {
  if (opened) { close(); return; }
  opened = true;
  $('changes').setAttribute('aria-expanded', 'true');
  $('changes-popover').hidden = false;
  renderFileList();
  placePopover();
  $('changes-popover').querySelector('button')?.focus({ preventScroll: true });
}
function renderState() {
  const value = $('state-select').value;
  const btn = $('changes');
  btn.hidden = value !== 'changed';
  $('workspace-line').classList.toggle('state-error', value === 'error');
  $('changes-label').innerHTML = value === 'loading'
    ? '读取中…'
    : value === 'error'
      ? '变更读取失败'
      : '106个文件已更改 <span class="delta-add">+13.1k</span> <span class="delta-del">-23</span>';
}
function renderStats() {
  const value = $('stats-select').value;
  const box = $('stats-line');
  box.hidden = value === 'empty';
  box.innerHTML = value === 'empty' ? '' : stats[value].map(x => `<button class="stat" type="button">${x}</button>`).join('');
}
function renderView() {
  const welcome = $('view-select').value === 'welcome';
  $('record-stream').hidden = welcome;
  $('welcome-view').hidden = !welcome;
  $('messages').classList.toggle('is-welcome', welcome);
  $('session-title').textContent = welcome ? '新会话' : '预订幂等与超时回滚排查';
  requestAnimationFrame(applyReadingColumn);
}

$('changes').onclick = openChanges;
$('state-select').onchange = renderState;
$('stats-select').onchange = renderStats;
$('view-select').onchange = renderView;
$('handle-select').onchange = e => document.querySelectorAll('.handle').forEach(x => x.classList.toggle('active', e.target.value === 'active'));
$('reset-col').onclick = resetReadingColumn;
$('theme').onclick = () => {
  const dark = document.documentElement.dataset.theme === 'dark';
  document.documentElement.dataset.theme = dark ? 'light' : 'dark';
  $('theme').textContent = dark ? '切换深色' : '切换浅色';
};

$('changes-popover').onclick = e => {
  if (e.target.closest('[data-back]')) { renderFileList(); placePopover(); return; }
  const row = e.target.closest('[data-file]');
  if (!row) return;
  const pop = $('changes-popover');
  pop.innerHTML = `<h2>${row.dataset.file}</h2><div class="diff"><span class="del">- max-width: 860px; padding-inline: 24px;</span>\n<span class="add">+ padding-left: var(--chat-col-l);</span>\n<span class="add">+ padding-right: calc(var(--chat-col-r) + var(--chat-scroll-gutter, 0px));</span></div><button class="change-row" type="button" data-back>← 返回文件清单</button>`;
};

document.addEventListener('pointerdown', e => {
  if (opened && !$('changes-popover').contains(e.target) && !$('changes').contains(e.target)) close();
});
document.addEventListener('keydown', e => {
  if (opened && e.key === 'Escape') { e.preventDefault(); close(); $('changes').focus(); }
  if (e.target.matches('[data-back]') && (e.key === 'Enter' || e.key === ' ')) { e.preventDefault(); renderFileList(); placePopover(); }
});
window.addEventListener('resize', () => {
  applyReadingColumn();
  if (opened) placePopover();
});
if (typeof ResizeObserver !== 'undefined') {
  new ResizeObserver(() => applyReadingColumn()).observe($('chat'));
}

bindHandle($('handle-left'), 'left');
bindHandle($('handle-right'), 'right');

const query = new URLSearchParams(location.search);
if (query.get('theme') === 'dark') {
  document.documentElement.dataset.theme = 'dark';
  $('theme').textContent = '切换浅色';
} else {
  document.documentElement.dataset.theme = 'light';
}
if (['clean', 'loading', 'error', 'changed'].includes(query.get('state'))) $('state-select').value = query.get('state');
if (['empty', 'full', 'partial', 'zero'].includes(query.get('stats'))) $('stats-select').value = query.get('stats');
if (['record', 'welcome'].includes(query.get('view'))) $('view-select').value = query.get('view');
if (query.get('handles') === 'active') {
  $('handle-select').value = 'active';
  document.querySelectorAll('.handle').forEach(x => x.classList.add('active'));
}
renderState();
renderStats();
renderView();
applyReadingColumn();
