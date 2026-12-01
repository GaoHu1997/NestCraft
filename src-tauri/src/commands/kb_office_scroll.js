/* NestCraft UI-SCROLL-001 adapter for managed ONLYOFFICE 10.0.0.169.
 * Independent application code; the vendor bundle and its copyright stay intact.
 * Canvas geometry, hit testing, editor content and focus are never replaced. */
(() => {
  'use strict';
  const key = '__nestcraftOfficeScroll';
  if (window[key]) return;
  const records = new Set();
  const timers = new WeakMap();
  const state = window[key] = { version: 'UI-CR112-v3', supported: [], failures: [], records,
    snapshot: () => [...records].filter(r => r.canvas.isConnected).map(r => ({
      id: r.canvas.parentElement?.id || r.canvas.id, kind: r.kind,
      x: r.x, y: r.y, changedAt: r.changedAt, opacity: getComputedStyle(r.canvas).opacity,
      width: r.canvas.getBoundingClientRect().width, height: r.canvas.getBoundingClientRect().height
    })) };
  function activity(element) {
    element.setAttribute('data-nestcraft-scroll-active', 'true');
    clearTimeout(timers.get(element));
    timers.set(element, setTimeout(() => element.removeAttribute('data-nestcraft-scroll-active'), 700));
  }
  const style = document.createElement('style');
  style.dataset.nestcraftScroll = state.version;
  style.textContent = `
    canvas[data-nestcraft-scroll-canvas]{opacity:0!important}
    canvas[data-nestcraft-scroll-canvas][data-nestcraft-scroll-active]{opacity:1!important}
    .ps-scrollbar-x-rail,.ps-scrollbar-y-rail,.ps__rail-x,.ps__rail-y{opacity:0!important}
    [data-nestcraft-scroll-active]>.ps-scrollbar-x-rail,[data-nestcraft-scroll-active]>.ps-scrollbar-y-rail,
    [data-nestcraft-scroll-active]>.ps__rail-x,[data-nestcraft-scroll-active]>.ps__rail-y{opacity:1!important}
    *{scrollbar-color:transparent transparent}
    [data-nestcraft-scroll-active]{scrollbar-color:#a4abb5 transparent}
    ::-webkit-scrollbar-thumb,::-webkit-scrollbar-track{background:transparent!important}
    [data-nestcraft-scroll-active]::-webkit-scrollbar-thumb{background:#a4abb5!important}
  `;
  (document.head || document.documentElement).appendChild(style);
  // SDK callbacks include forced layout notifications. Compare positions so those
  // events, hover redraws and focus changes cannot wake a stationary scrollbar.
  for (const [kind, name, xKey, yKey, eventKey] of [
    ['word', 'P2b', 'oVa', 'Ssa', 'qOa'],
    ['cell', 'Acg', 'tJb', 'r0a', 'grk'],
    ['slide', 'oNc', 'yub', 'QIa', 'Myc']
  ]) {
    const original = window.AscCommon?.[name];
    if (typeof original !== 'function') continue;
    if (typeof original.prototype.bind !== 'function') { state.failures.push(`${kind}:bind`); continue; }
    window.AscCommon[name] = new Proxy(original, {
      construct(target, args, newTarget) {
        const instance = Reflect.construct(target, args, newTarget);
        const canvas = instance.canvas;
        if (!(canvas instanceof HTMLCanvasElement)) { state.failures.push(`${kind}:canvas`); return instance; }
        canvas.setAttribute('data-nestcraft-scroll-canvas', kind);
        const record = { kind, canvas, x: Number(instance[xKey]) || 0, y: Number(instance[yKey]) || 0, changedAt: 0 };
        records.add(record);
        for (const [event, axis] of [['scrollhorizontal', 'x'], ['scrollvertical', 'y']]) {
          instance.bind(`${event}.nestcraft`, value => {
            const position = Number(value?.[eventKey]);
            if (!Number.isFinite(position) || position === record[axis]) return;
            record[axis] = position;
            record.changedAt = Date.now();
            activity(canvas);
          });
        }
        return instance;
      }
    });
    state.supported.push(kind);
  }
  if (!state.supported.length) state.failures.push('SDK_SCROLL_CONTRACT_UNAVAILABLE');
  const positions = new WeakMap();
  document.addEventListener('scroll', event => {
    const element = event.target === document ? document.scrollingElement : event.target;
    if (!(element instanceof Element)) return;
    const next = `${element.scrollLeft}:${element.scrollTop}`;
    const prior = positions.get(element) || '0:0';
    positions.set(element, next);
    if (next !== prior) activity(element);
  }, true);
  // Release detached canvas references without touching editor nodes or state.
  setInterval(() => { for (const record of records) if (!record.canvas.isConnected) records.delete(record); }, 10000);
})();
