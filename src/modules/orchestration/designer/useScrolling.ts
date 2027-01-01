import { useEffect, type RefObject } from "react";

/** UI-SCROLL-001 / UI-CR049-v1：只跟踪实际目标的原生滚动，不重绘编辑内容。 */
export function useScrolling(root: RefObject<HTMLElement>) {
  useEffect(() => {
    const element = root.current;
    if (!element) return;
    const timers = new Map<HTMLElement, ReturnType<typeof setTimeout>>();
    const positions = new WeakMap<HTMLElement, [number, number]>();
    const scroll = (event: Event) => {
      const target = event.target;
      if (!(target instanceof HTMLElement) || !element.contains(target)) return;
      const next: [number, number] = [target.scrollLeft, target.scrollTop];
      const previous = positions.get(target) ?? [0, 0];
      positions.set(target, next);
      if (previous[0] === next[0] && previous[1] === next[1]) return;
      target.classList.add("is-scrolling");
      clearTimeout(timers.get(target));
      timers.set(target, setTimeout(() => { target.classList.remove("is-scrolling"); timers.delete(target); }, 700));
    };
    element.addEventListener("scroll", scroll, true);
    return () => {
      element.removeEventListener("scroll", scroll, true);
      for (const [target, timer] of timers) { clearTimeout(timer); target.classList.remove("is-scrolling"); }
    };
  }, [root]);
}
