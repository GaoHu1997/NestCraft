/* UI-CR108: simulated supplier and model order; no IPC, network or filesystem writes. */
(() => {
  const { D, store, toast } = UI;
  const failureDemo = new URLSearchParams(location.search).get("sortDemo") === "failure";
  const selectors = {
    provider: { handle: "[data-drag-provider]", row: "[data-provider-card]", head: ".provider-h", key: "providerCard" },
    model: { handle: "[data-drag-model]", row: "[data-model-card]", head: ".model-head", key: "modelCard" },
  };
  let drag, frame;

  function sourceOf(element) {
    for (const [kind, { handle, row, head, key }] of Object.entries(selectors)) {
      const button = element.closest?.(handle);
      const node = button?.closest(row);
      if (node && node.closest(".settings-dialog .set-scroll") && !button.disabled) {
        return { kind, button, node, parent: node.parentElement, row, head, key };
      }
    }
  }

  function commit(source, target, after) {
    const { kind, node, parent, row, key } = source;
    const members = Array.from(parent.children).filter(child => child.matches(row));
    const from = members.indexOf(node), dest = members.indexOf(target);
    if (from < 0 || dest < 0 || from === dest || from === dest + Number(after) - Number(from < dest)) return;
    const providerDraft = kind === "model" && parent.closest("[data-c99-draft]");
    const provider = D.settings.providers.find(p => p.id === store.providerOpen);
    const list = kind === "provider" ? D.settings.providers : providerDraft ? store.cr099?.draft?.models : provider?.models;
    if (!list) return;
    const ids = new Set(members.map(n => n.dataset[key]));
    const positions = list.flatMap((item, i) => ids.has(item.id) ? [i] : []);
    if (positions.length !== members.length) return;
    const sorted = positions.map(i => list[i]);
    const sourceId = node.dataset[key], targetId = target.dataset[key];
    const [item] = sorted.splice(sorted.findIndex(m => m.id === sourceId), 1);
    sorted.splice(sorted.findIndex(m => m.id === targetId) + Number(after), 0, item);
    const order = sorted.map(item => item.id);
    const canSave = kind === "provider" || (!providerDraft && window.CR085Settings.canSortModels(provider.id, order));
    const label = kind === "provider" ? "供应商" : "模型";
    if (canSave && failureDemo) { toast(`${label}排序失败，已恢复原顺序（演示）`, "alert"); return; }

    positions.forEach((pos, i) => { list[pos] = sorted[i]; });
    if (canSave && kind === "model") window.CR085Settings.saveModelOrder(provider.id, order);
    const before = after ? target.nextSibling : target;
    if (typeof parent.moveBefore === "function") parent.moveBefore(node, before);
    else {
      const active = document.activeElement;
      parent.insertBefore(node, before);
      if (node.contains(active)) active.focus({ preventScroll: true });
    }
    toast(canSave ? `${label}顺序已保存（演示）` : "模型草稿顺序已更新，保存供应商后生效");
  }

  function clear() {
    cancelAnimationFrame(frame);
    if (!drag) return;
    drag.target?.classList.remove("drop-before", "drop-after");
    const { button, pointer } = drag;
    drag = null;
    if (button.hasPointerCapture(pointer)) button.releasePointerCapture(pointer);
  }

  function update(d) {
    d.target?.classList.remove("drop-before", "drop-after");
    d.target = null;
    const hit = document.elementFromPoint(d.x, d.y);
    const head = hit?.closest(d.head);
    const target = head?.closest(d.row);
    if (!target || target === d.node || target.parentElement !== d.parent) return;
    const rect = head.getBoundingClientRect();
    d.target = target;
    d.after = d.y > rect.top + rect.height / 2;
    target.classList.add(d.after ? "drop-after" : "drop-before");
  }

  function tick() {
    if (!drag?.moved) return;
    if (!drag.node.isConnected) { clear(); return; }
    const rect = drag.scroll.getBoundingClientRect();
    if (drag.x >= rect.left && drag.x <= rect.right && drag.y >= rect.top && drag.y <= rect.bottom) {
      if (drag.y < rect.top + 22) drag.scroll.scrollTop -= 8;
      else if (drag.y > rect.bottom - 22) drag.scroll.scrollTop += 8;
    }
    update(drag);
    frame = requestAnimationFrame(tick);
  }

  document.addEventListener("pointerdown", e => {
    const source = sourceOf(e.target);
    if (!source || !e.isPrimary || e.button !== 0) return;
    clear();
    drag = { ...source, pointer: e.pointerId, startY: e.clientY, scroll: source.node.closest(".set-scroll") };
    source.button.setPointerCapture(e.pointerId);
    e.preventDefault();
  });
  document.addEventListener("pointermove", e => {
    if (!drag || e.pointerId !== drag.pointer) return;
    drag.x = e.clientX; drag.y = e.clientY;
    if (!drag.moved && Math.abs(e.clientY - drag.startY) > 4) { drag.moved = true; tick(); }
    else if (drag.moved) update(drag);
  });
  document.addEventListener("pointerup", e => {
    if (!drag || e.pointerId !== drag.pointer) return;
    const d = drag;
    if (d.moved) { d.x = e.clientX; d.y = e.clientY; update(d); }
    clear();
    if (d.moved && d.target) commit(d, d.target, d.after);
  });
  for (const event of ["pointercancel", "lostpointercapture"]) {
    document.addEventListener(event, e => { if (drag?.pointer === e.pointerId) clear(); }, true);
  }
  window.addEventListener("blur", clear);
  document.addEventListener("keydown", e => {
    if (drag && e.key === "Escape") { e.preventDefault(); e.stopImmediatePropagation(); clear(); return; }
    if (!e.altKey || !["ArrowUp", "ArrowDown"].includes(e.key)) return;
    const source = sourceOf(e.target);
    if (!source) return;
    e.preventDefault();
    const down = e.key === "ArrowDown";
    const target = down ? source.node.nextElementSibling : source.node.previousElementSibling;
    if (target?.matches(source.row)) commit(source, target, down);
    source.button.focus({ preventScroll: true });
  }, true);
})();
