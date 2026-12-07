/* UI-CR116-v3：仅可操作设计，不接真实模型、CLI或业务文件。
   UI-SCROLL-001 / UI-CR049-v1：沿用 scrollbar.js，实际滚动显示，末次滚动700ms后隐藏。
   宽度只存页面内存；拖动不重绘消息或输入。 */
window.CR116 = (() => {
  'use strict';
  const SCROLL = '.ai-scroll, .wb-scroll';
  const state = { l: null, r: null };
  const icons = {
    think: '<path d="M3 4a2 2 0 0 1 2-2h6a2 2 0 0 1 2 2v5a2 2 0 0 1-2 2H7l-3 2v-2a2 2 0 0 1-1-2Z"/><path d="M5.5 6.5h.01M8 6.5h.01M10.5 6.5h.01"/>',
    agent: '<circle cx="8" cy="3.5" r="1.75"/><circle cx="3.5" cy="12" r="1.75"/><circle cx="12.5" cy="12" r="1.75"/><path d="m7 5-2.5 5.5M9 5l2.5 5.5M5.5 12h5"/>',
    tool: '<path d="M9.5 2.5a3.4 3.4 0 0 0-4 4.5L2.7 10a1.6 1.6 0 0 0 2.3 2.3L8 9.5a3.4 3.4 0 0 0 4.5-4l-2 2-2-.5-.5-2Z"/>',
    group: '<path d="m8 2 5.5 3L8 8 2.5 5ZM2.5 8 8 11l5.5-3M2.5 11 8 14l5.5-3"/>'
  };
  const esc = value => String(value).replace(/[&<>"']/g, c => ({'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&#39;'}[c]));
  const clamp = (v, min, max) => Math.max(min, Math.min(max, v));
  const pickScroll = () => [...document.querySelectorAll(SCROLL)].find(el => el.getClientRects().length);
  const turnsOf = scroll => [...scroll.querySelectorAll('.msg.user')].map((row, index) => ({
    index, n: index + 1, summary: row.querySelector('.msg-user-block')?.textContent.replace(/\s+/g, ' ').trim() || '（无文字消息）'
  }));

  function layout(scroll, host) {
    const width = scroll.clientWidth;
    const band = width >= 900 ? 'wide' : width >= 620 ? 'mid' : 'narrow';
    const automatic = Math.max(44, (width - 780) / 2);
    let left = band === 'wide' ? state.l ?? automatic : band === 'mid' ? 44 : 34;
    let right = band === 'wide' ? state.r ?? automatic : 14;
    if (band === 'wide') {
      left = clamp(left, 44, Math.max(44, width - 528));
      right = clamp(right, 10, Math.max(10, width - left - 520));
    }
    host.dataset.c116Band = band;
    host.style.setProperty('--c116-l', left + 'px');
    host.style.setProperty('--c116-r', right + 'px');
    host.style.setProperty('--c116-turns-w', left + 'px');
    host.style.setProperty('--c116-col', (width - left - right) + 'px');
    // 原生滚动占位保持固定；输入卡与消息列左、右边缘必须一致。
    host.style.setProperty('--c116-scroll-gutter', (scroll.offsetWidth - width) + 'px');
    return { width, left, right, band };
  }
  function paintIcons(scroll) {
    for (const [selector, type] of [
      ['.msg-think > summary > svg.message-brain','think'],
      ['.message-proto-agent > summary > .message-agent-dots:not([data-c116-icon])','agent'],
      ['.chat-proto-tool > summary > .ico','tool'],
      ['.chat-tool-group > summary > .ico','group']
    ]) scroll.querySelectorAll(selector).forEach(old => {
      const icon = document.createElement('span');
      icon.className = `c116-ico c116-ico-${type}`;
      icon.dataset.c116Icon = type;
      icon.setAttribute('aria-hidden','true');
      icon.innerHTML = `<svg viewBox="0 0 16 16">${icons[type]}</svg>`;
      if (/失败|error|failed/i.test(old.closest('summary')?.textContent || '')) icon.classList.add('is-fail');
      old.replaceWith(icon);
    });
  }
  function reset(host) {
    state.l = state.r = null;
    const scroll = host.querySelector(SCROLL);
    if (scroll) layout(scroll, host);
  }
  function bindGutters(overlay, host) {
    overlay.querySelectorAll('.c116-gutter').forEach(gutter => {
      const leftSide = gutter.classList.contains('c116-gutter-l');
      let drag;
      const apply = (left, right) => {
        const scroll = host.querySelector(SCROLL);
        const { width } = layout(scroll, host);
        state.l = clamp(left, 44, width - right - 520);
        state.r = clamp(right, 10, width - state.l - 520);
        layout(scroll, host);
      };
      const finish = () => {
        drag = null;
        gutter.classList.remove('is-drag');
        document.body.classList.remove('c116-resizing');
      };
      gutter.addEventListener('pointerdown', event => {
        if (event.button !== 0 || host.dataset.c116Band !== 'wide') return;
        const current = layout(host.querySelector(SCROLL), host);
        state.l = current.left; state.r = current.right;
        drag = { ...current, x: event.clientX };
        gutter.setPointerCapture(event.pointerId);
        gutter.classList.add('is-drag');
        document.body.classList.add('c116-resizing');
        event.preventDefault();
      });
      gutter.addEventListener('pointermove', event => {
        if (!drag) return;
        const delta = event.clientX - drag.x;
        apply(leftSide ? drag.left + delta : drag.left, leftSide ? drag.right : drag.right - delta);
      });
      for (const type of ['pointerup','pointercancel','lostpointercapture']) gutter.addEventListener(type, finish);
      gutter.addEventListener('dblclick', () => reset(host));
      gutter.addEventListener('keydown', event => {
        if (event.key === 'Home') { reset(host); event.preventDefault(); return; }
        if (!['ArrowLeft','ArrowRight'].includes(event.key)) return;
        const current = layout(host.querySelector(SCROLL), host);
        const step = (event.shiftKey ? 32 : 8) * (event.key === 'ArrowRight' ? 1 : -1);
        apply(leftSide ? current.left + step : current.left, leftSide ? current.right : current.right - step);
        event.preventDefault();
      });
    });
  }
  function setActive(overlay, scroll) {
    const top = scroll.getBoundingClientRect().top;
    let current = 0;
    [...scroll.querySelectorAll('.msg.user')].forEach((row, i) => {
      if (row.getBoundingClientRect().top - top <= 56) current = i;
    });
    overlay.querySelectorAll('[data-c116-turn]').forEach(button => {
      const on = Number(button.dataset.c116Turn) === current;
      button.classList.toggle('is-active', on);
      if (on) button.setAttribute('aria-current','true'); else button.removeAttribute('aria-current');
    });
  }
  function renderTurns(overlay, scroll) {
    const turns = turnsOf(scroll);
    const signature = JSON.stringify(turns);
    const nav = overlay.querySelector('.c116-ticks');
    if (overlay.dataset.turnSignature !== signature) {
      overlay.dataset.turnSignature = signature;
      nav.innerHTML = turns.map(turn => `<button type="button" class="c96-turnnav-item" data-c116-turn="${turn.index}" aria-label="第 ${turn.n} 轮：${esc(turn.summary)}"><span class="c96-turnnav-tick" aria-hidden="true"></span><span class="c96-turnnav-label" role="tooltip"><span class="c96-turnnav-idx">第 ${turn.n} 轮</span><span class="c96-turnnav-summary">${esc(turn.summary)}</span></span></button>`).join('');
      nav.querySelectorAll('.c96-turnnav-item').forEach(button => {
        const place = () => {
          const label = button.querySelector('.c96-turnnav-label');
          const r = button.getBoundingClientRect();
          const box = label.getBoundingClientRect();
          const w = box.width || 232, h = box.height || 60;
          label.style.left = Math.max(8,Math.min(r.right+10,innerWidth-w-8))+'px';
          label.style.top = Math.max(8,Math.min(r.top+r.height/2-h/2,innerHeight-h-8))+'px';
        };
        button.addEventListener('mouseenter',place);
        button.addEventListener('focus',place);
      });
    }
    setActive(overlay, scroll);
  }

  let observedScroll, resizeObserver;
  function mount() {
    if (observedScroll && !observedScroll.isConnected) document.body.classList.remove('c116-resizing');
    const scroll = pickScroll();
    if (!scroll) return;
    const host = scroll.parentElement;
    if (getComputedStyle(host).position === 'static') host.style.position = 'relative';
    layout(scroll, host);
    let overlay = host.querySelector(':scope > .c116-overlay');
    if (!overlay) {
      overlay = document.createElement('div');
      overlay.className = 'c116-overlay';
      overlay.innerHTML = '<nav class="c116-ticks" aria-label="轮次刻度"></nav><button type="button" class="c116-gutter c116-gutter-l" aria-label="调整左侧宽度" title="拖动调整左侧宽度；方向键微调；双击或Home恢复默认"></button><button type="button" class="c116-gutter c116-gutter-r" aria-label="调整右侧宽度" title="拖动调整右侧宽度；方向键微调；双击或Home恢复默认"></button>';
      host.appendChild(overlay);
      bindGutters(overlay, host);
      overlay.addEventListener('click', event => {
        const button = event.target.closest('[data-c116-turn]');
        const target = scroll.querySelectorAll('.msg.user')[Number(button?.dataset.c116Turn)];
        if (button && target) scroll.scrollTo({ top: scroll.scrollTop + target.getBoundingClientRect().top - scroll.getBoundingClientRect().top - 14, behavior: matchMedia('(prefers-reduced-motion: reduce)').matches ? 'auto' : 'smooth' });
      });
    }
    overlay.style.top = scroll.offsetTop + 'px';
    overlay.style.height = scroll.clientHeight + 'px';
    renderTurns(overlay, scroll);
    paintIcons(scroll);
    const header = host.querySelector('.wb-ch');
    if (header && !header.querySelector('.c116-sample')) {
      const button = document.createElement('button');
      button.type = 'button'; button.className = 'c116-sample';
      button.textContent = '布局样例'; button.title = '打开独立的合成设计样例，不调用模型或CLI';
      button.addEventListener('click', openSample);
      header.appendChild(button);
    }
    if (observedScroll !== scroll) {
      resizeObserver?.disconnect(); observedScroll = scroll;
      resizeObserver = new ResizeObserver(schedule);
      resizeObserver.observe(scroll);
      scroll.addEventListener('scroll', () => setActive(overlay,scroll), { passive: true });
    }
  }
  function openSample() {
    const id = 'DESIGN-CR116';
    if (!UI.D.ai.sessions.some(s => s.id === id)) UI.D.ai.sessions.unshift({
      id, runner:'platform', title:'会话布局评审 · 合成样例', status:'read', updated:'设计样例', tokens:'—', duration:'—',
      messages: [
        {role:'user',time:'14:20',text:'请整理 AI 会话工作区：消息和输入框收窄，左右可以拖动，轮次记录放在左边。'},
        {role:'assistant',time:'14:21',workMs:12400,thinking:'先检查工作台与侧栏的可用宽度，再让消息、输入和任务区共用相同的内容边缘。',thinkMs:'6 秒',text:'我会将消息与输入对齐成一条阅读列，保留两侧留白，再调整轮次导航和过程信息。',tools:[{name:'fs.read',arg:'docs/UI/会话设计.md',state:'完成',detail:'已读取合成设计说明'},{name:'code-search',arg:'会话布局',state:'完成',detail:'2 个合成布局位置'}]},
        {role:'user',time:'14:24',text:'把思考、子智能体和工具调用的图标也统一一下，展开后不要显得拥挤。'},
        {role:'assistant',time:'14:25',workMs:8600,thinking:'图标使用同一线宽；摘要与详情缩进跟随图标列。失败状态保留可读原因。',thinkMs:'4 秒',text:'已整理为统一的线性图标：思考气泡、子智能体节点、单工具扳手、工具组层叠。',tools:[{name:'fs.read',arg:'docs/UI/图标说明.md',state:'完成',detail:'类型与状态分别表达'}]},
        {role:'subagent',sourceLabel:'Codex · completed',producerId:'合成子智能体',producerTask:'核对宽度与过程信息',content:'合成检查结果：消息与输入同宽；左右边界独立可调；工具参数及输出保留。'},
        {role:'user',time:'14:28',text:'再检查一下窄侧栏、深色主题和很长的输出，调整宽度时保留我正在输入的草稿。'},
        {role:'assistant',time:'14:29',workMs:9100,thinking:'窄容器保留左侧小条；长输出在详情内滚动。拖宽只改布局，不替换输入节点。',thinkMs:'5 秒',text:'窄侧栏保持完整输入空间。长输出可在详情内滚动；静止后滚动条自动隐藏。这些内容仅为设计演示。',tools:[{name:'local-exec',arg:'design-check --preview',state:'失败',exitCode:1,detail:'合成失败示例：用于检查退出码和错误摘要的呈现，不执行真实命令。\n'+Array.from({length:25},(_,i)=>`合成输出 ${i+1}：检查布局与滚动保持。`).join('\n')}]}
      ]
    });
    AIPanel.switchSession(id);
  }
  let queued = false;
  function schedule() {
    if (queued) return;
    queued = true;
    requestAnimationFrame(() => { queued=false; mount(); });
  }
  function start() {
    new MutationObserver(schedule).observe(document.getElementById('app') || document.body, {childList:true,subtree:true});
    window.addEventListener('resize', schedule);
    schedule();
  }
  if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded',start,{once:true}); else start();
  return { mount, turnsOf, state, openSample };
})();

