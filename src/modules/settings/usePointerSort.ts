import { useEffect, useRef, useState } from "react";
import type { PointerEvent as ReactPointerEvent } from "react";

export interface SortTarget { group: string; id: string; after: boolean }
export interface SortSource { group: string; id: string }
type Commit = (group: string, source: string, target: string, after: boolean) => void | Promise<void>;

/** Keep native input focus/selection and the current scroll position through keyed DOM moves. */
export async function preserveSortFocus(action: () => void | Promise<void>) {
  const active = document.activeElement as HTMLElement | null;
  const input = active instanceof HTMLInputElement || active instanceof HTMLTextAreaElement ? active : null;
  const selection = input && [input.selectionStart, input.selectionEnd, input.selectionDirection] as const;
  const scroll = active?.closest(".set-scroll");
  const top = scroll?.scrollTop, left = scroll?.scrollLeft;
  try { await action(); }
  finally {
    requestAnimationFrame(() => {
      if (active?.isConnected && !(active as HTMLButtonElement).disabled) {
        active.focus({ preventScroll: true });
        if (input && selection && selection[0] != null && selection[1] != null) {
          try { input.setSelectionRange(selection[0], selection[1], selection[2] || undefined); } catch { /* non-text input */ }
        }
      }
      if (scroll && top != null && left != null) { scroll.scrollTop = top; scroll.scrollLeft = left; }
    });
  }
}

/** Pointer capture works in WebView2 without HTML drag/drop or DataTransfer. */
export function usePointerSort(commit: Commit) {
  const [target, setTarget] = useState<SortTarget | null>(null);
  const [source, setSource] = useState<SortSource | null>(null);
  const commitRef = useRef(commit); commitRef.current = commit;
  const cancelRef = useRef<(() => void) | null>(null);
  useEffect(() => () => cancelRef.current?.(), []);

  const begin = (event: ReactPointerEvent<HTMLButtonElement>, group: string, source: string) => {
    if (event.button !== 0 || !event.isPrimary || event.currentTarget.disabled) return;
    cancelRef.current?.();
    // Prevent taking focus from an open editor; only the handle opts out of native touch gestures.
    event.preventDefault(); event.stopPropagation();
    const handle = event.currentTarget, pointer = event.pointerId;
    const startX = event.clientX, startY = event.clientY;
    let x = startX, y = startY, dragging = false, drop: SortTarget | null = null, frame = 0, ended = false;
    let sourceShown = false;
    const scroll = handle.closest<HTMLElement>(".set-scroll");
    const indicate = (next: SortTarget | null) => {
      if (drop?.id === next?.id && drop?.group === next?.group && drop?.after === next?.after) return;
      drop = next; setTarget(next);
    };
    const hit = () => {
      const head = document.elementFromPoint(x, y)?.closest<HTMLElement>("[data-sort-head]");
      if (!head || head.dataset.sortGroup !== group || !head.dataset.sortId) { indicate(null); return; }
      const rect = head.getBoundingClientRect();
      indicate({ group, id: head.dataset.sortId, after: y > rect.top + rect.height / 2 });
    };
    const tick = () => {
      if (ended) return;
      if (dragging && scroll?.isConnected) {
        const r = scroll.getBoundingClientRect();
        if (x >= r.left && x <= r.right && y >= r.top && y <= r.bottom) {
          const step = y < r.top + 36 ? -Math.ceil((r.top + 36 - y) / 3) : y > r.bottom - 36 ? Math.ceil((y - r.bottom + 36) / 3) : 0;
          if (step) { scroll.scrollTop += step; hit(); }
        }
      }
      frame = requestAnimationFrame(tick);
    };
    const cleanup = () => {
      if (ended) return;
      ended = true; cancelAnimationFrame(frame);
      window.removeEventListener("pointermove", move); window.removeEventListener("pointerup", up);
      window.removeEventListener("pointercancel", cancel); window.removeEventListener("blur", cancel);
      window.removeEventListener("keydown", key);
      handle.removeEventListener("lostpointercapture", cancel);
      try { if (handle.hasPointerCapture(pointer)) handle.releasePointerCapture(pointer); } catch { /* disconnected */ }
      setTarget(null); setSource(null); cancelRef.current = null;
    };
    const cancel = () => cleanup();
    const key = (e: KeyboardEvent) => { if (e.key === "Escape") { e.preventDefault(); cleanup(); } };
    const move = (e: PointerEvent) => {
      if (e.pointerId !== pointer) return;
      x = e.clientX; y = e.clientY;
      if (!dragging && Math.hypot(x - startX, y - startY) >= 5) {
        dragging = true;
        if (!sourceShown) { sourceShown = true; setSource({ group, id: source }); }
      }
      if (dragging) { e.preventDefault(); hit(); }
    };
    const up = (e: PointerEvent) => {
      if (e.pointerId !== pointer) return;
      x = e.clientX; y = e.clientY;
      if (dragging) hit();
      const selected = dragging ? drop : null;
      cleanup();
      if (selected) void preserveSortFocus(() => commitRef.current(group, source, selected.id, selected.after));
    };
    cancelRef.current = cleanup;
    window.addEventListener("pointermove", move, { passive: false }); window.addEventListener("pointerup", up);
    window.addEventListener("pointercancel", cancel); window.addEventListener("blur", cancel); window.addEventListener("keydown", key);
    handle.addEventListener("lostpointercapture", cancel);
    try { handle.setPointerCapture(pointer); } catch { /* window listeners still provide a safe cancellation path */ }
    frame = requestAnimationFrame(tick);
  };
  return { target, source, begin, cancel: () => cancelRef.current?.() };
}
