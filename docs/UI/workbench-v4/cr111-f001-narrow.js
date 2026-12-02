/* UI-CR111-FEAT001-v1：窄屏开合时恢复设计稿要求的AI草稿焦点与选区。 */
(() => {
  let draftSelection = null;
  const rememberDraftSelection = () => {
    const input = document.getElementById("ai-input");
    if (!input) return;
    draftSelection = {
      value: input.value,
      start: input.selectionStart,
      end: input.selectionEnd,
      direction: input.selectionDirection
    };
  };
  const restoreDraftSelection = () => {
    const input = document.getElementById("ai-input");
    if (!input) return;
    if (draftSelection && input.value === draftSelection.value) {
      input.setSelectionRange(draftSelection.start, draftSelection.end, draftSelection.direction);
    }
    input.focus({ preventScroll: true });
  };

  /* resize capture precedes the existing responsive collapse and render. */
  window.addEventListener("resize", rememberDraftSelection, true);
  document.addEventListener("pointerdown", event => {
    if (event.target.closest('[data-act="ai-toggle"]') && UI.store.aiOpen) rememberDraftSelection();
  }, true);
  document.addEventListener("select", event => {
    if (event.target.id === "ai-input") rememberDraftSelection();
  }, true);
  document.addEventListener("selectionchange", () => {
    if (document.activeElement?.id === "ai-input") rememberDraftSelection();
  }, true);
  document.addEventListener("click", event => {
    const toggle = event.target.closest('[data-act="ai-toggle"]');
    if (!toggle) return;
    const opening = !UI.store.aiOpen;
    if (!opening && document.activeElement?.id === "ai-input") rememberDraftSelection();
    requestAnimationFrame(() => {
      if (opening && UI.store.aiOpen) restoreDraftSelection();
    });
  }, true);
})();
