/* UI-CR135：供应商与模型拖动落点视觉反馈（设计演示）。
   只标记来源与目标，不接管排序、不写数据；排序仍由 CR-108 完成。 */
(() => {
  const root = document.documentElement;
  const providerRow = "[data-provider-card]";
  const modelRow = "[data-model-card]";
  const providerHandle = "[data-drag-provider]";
  const modelHandle = "[data-drag-model]";
  let drag = null;
  let pendingFrame = 0;

  function clearTarget() {
    document.querySelectorAll("[data-cr135-target]").forEach(node => {
      delete node.dataset.cr135Target;
    });
  }

  function findTarget(x, y, rowSelector) {
    const hit = document.elementFromPoint(x, y)?.closest(rowSelector);
    if (!hit || hit === drag?.row) return null;
    return hit;
  }

  function updateAt(x, y) {
    if (!drag) return;
    const row = findTarget(x, y, drag.rowSelector);
    clearTarget();
    drag.x = x;
    drag.y = y;
    if (!row) {
      drag.after = false;
      drag.target = null;
      return;
    }
    const rect = row.getBoundingClientRect();
    const after = y > rect.top + rect.height / 2;
    drag.target = row;
    drag.after = after;
    row.dataset.cr135Target = after ? "after" : "before";
  }

  function cleanup() {
    cancelAnimationFrame(pendingFrame);
    pendingFrame = 0;
    root.classList.remove("cr135-sorting");
    drag?.row?.classList.remove("cr135-sort-source");
    clearTarget();
    drag = null;
  }

  document.addEventListener("pointerdown", event => {
    if (!event.isPrimary || event.button !== 0) return;
    const provider = event.target.closest?.(providerHandle);
    const model = event.target.closest?.(modelHandle);
    const handle = provider || model;
    if (!handle) return;
    const rowSelector = provider ? providerRow : modelRow;
    const row = handle.closest(rowSelector);
    if (!row || !row.closest(".settings-dialog .set-scroll")) return;
    cleanup();
    drag = {
      pointer: event.pointerId,
      row,
      rowSelector,
      startX: event.clientX,
      startY: event.clientY,
      x: event.clientX,
      y: event.clientY,
      moved: false,
      target: null,
      after: false,
    };
    row.classList.add("cr135-sort-source");
    root.classList.add("cr135-sorting");
  }, true);

  document.addEventListener("pointermove", event => {
    if (!drag || event.pointerId !== drag.pointer) return;
    if (!drag.moved && Math.hypot(event.clientX - drag.startX, event.clientY - drag.startY) >= 5) {
      drag.moved = true;
    }
    if (!drag.moved) return;
    event.preventDefault();
    cancelAnimationFrame(pendingFrame);
    pendingFrame = requestAnimationFrame(() => updateAt(event.clientX, event.clientY));
  }, { capture: true, passive: false });

  document.addEventListener("pointerup", event => {
    if (drag?.pointer === event.pointerId) cleanup();
  }, true);

  for (const type of ["pointercancel", "lostpointercapture"]) {
    document.addEventListener(type, event => {
      if (drag?.pointer === event.pointerId) cleanup();
    }, true);
  }

  window.addEventListener("blur", cleanup);

  document.addEventListener("keydown", event => {
    if (event.key === "Escape" && drag) cleanup();
  }, true);
})();
