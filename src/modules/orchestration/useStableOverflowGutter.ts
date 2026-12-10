import { useLayoutEffect, type RefObject } from "react";

const overflowAttribute = "data-cr143-overflow";
const probeAttribute = "data-cr143-gutter-probe";

/** 仅为实际纵向溢出的编排容器预留原生轨道，保留正文和输入节点。 */
export function useStableOverflowGutter(root: RefObject<HTMLElement>, selector?: string): void {
  useLayoutEffect(() => {
    const host = root.current;
    if (!host) return;
    let measuring = false;
    const targets = new Set<HTMLElement>();
    const observed = new Set<Element>();
    const observer = new ResizeObserver(() => measure());
    const measure = () => {
      if (measuring) return;
      measuring = true;
      try {
        const current = selector ? Array.from(host.querySelectorAll<HTMLElement>(selector)) : [host];
        const live = new Set(current);
        const sized = new Set(current.flatMap(element => [element, ...element.children]));
        for (const element of observed) if (!sized.has(element)) {
          observer.unobserve(element); observed.delete(element);
        }
        for (const element of targets) if (!live.has(element)) {
          element.removeAttribute(overflowAttribute); targets.delete(element);
        }
        for (const element of current) {
          targets.add(element);
          for (const child of [element, ...element.children]) if (!observed.has(child)) {
            observer.observe(child); observed.add(child);
          }
          if (!element.clientWidth || !element.clientHeight) continue;
          let overflow = element.scrollHeight > element.clientHeight;
          if (overflow) {
            // 以无轨道时的完整宽度核对，避免轨道引起的换行使短正文继续占位。
            const bounds = element.getBoundingClientRect();
            const probe = element.cloneNode(true) as HTMLElement;
            probe.removeAttribute(overflowAttribute);
            probe.setAttribute(probeAttribute, "");
            probe.classList.remove("scrollbar-active");
            probe.setAttribute("aria-hidden", "true");
            probe.inert = true;
            Object.assign(probe.style, {
              position: "fixed", inset: "0 auto auto 0", width: `${bounds.width}px`, height: `${element.clientHeight}px`,
              minWidth: "0", minHeight: "0", maxWidth: "none", maxHeight: "none", overflow: "visible",
              flex: "none", boxSizing: "border-box", visibility: "hidden", pointerEvents: "none", scrollbarGutter: "auto",
            });
            element.parentElement?.append(probe);
            try { overflow = probe.scrollHeight > element.clientHeight; }
            finally { probe.remove(); }
          }
          if (overflow !== element.hasAttribute(overflowAttribute)) element.toggleAttribute(overflowAttribute, overflow);
        }
      } finally { measuring = false; }
    };
    const mutation = new MutationObserver(records => {
      const changed = records.some(record => {
        if (record.type === "attributes" && record.attributeName === "class" && record.target instanceof Element) {
          const withoutActive = (value: string | null) => value?.replace(/\bscrollbar-active\b/g, "").trim();
          return withoutActive(record.oldValue) !== withoutActive(record.target.getAttribute("class"));
        }
        if (record.type !== "childList") return true;
        return [...record.addedNodes, ...record.removedNodes].some(node => !(node instanceof Element && node.hasAttribute(probeAttribute)));
      });
      if (changed) measure();
    });
    measure();
    mutation.observe(host, { childList: true, subtree: true, characterData: true, attributes: true,
      attributeOldValue: true, attributeFilter: ["class", "style", "open", "hidden"] });
    return () => { observer.disconnect(); mutation.disconnect(); };
  });
}
