/**
 * CR-128：顶部窗口标签栏（Logo 右侧内嵌）折叠测量与「折叠标签页」下拉。
 * 设计基线：UI-CR128-v1，方案：LLD-CR128。
 *
 * 规则：
 * 1. 首页固定为第一个小房子图标（32×32），常驻可见、不可关闭；
 * 2. 后续对象标签依次横向展开；
 * 3. 定义固定「收起边界」＝右侧操作区左缘 − 标签区起点 − 窗口拖拽预留宽度：
 *    - 全部标签放得下时，折叠按钮不出现、不占位，标签区收缩到内容宽；
 *    - 标签排到边界溢出时，超出项折叠，容器固定到边界，折叠按钮靠右贴边界；
 * 4. 点击折叠按钮，下拉仅列出被折叠隐藏的标签页（未折叠的不出现），点选切换并提升到可见区。
 * UI-SCROLL-001：下拉列表超高时滚动条按需显示（共享 scrollbar 机制，不新增常显样式）。
 */
import { useCallback, useEffect, useLayoutEffect, useRef, useState } from "react";
import { createPortal } from "react-dom";
import { Icon } from "@/components/icons";

export interface TopWindowTabItem {
  /** 稳定键，同时作为下拉项 key 与 onPick 参数。 */
  key: string;
  /** 展示标题。 */
  label: string;
  /** 当前是否选中。 */
  active?: boolean;
  /** 对象类别：home / project / knowledge-lib / server，用于下拉行图标。 */
  kind?: string;
}

const TAB_GAP = 0; // UI-CR128-v4：相连式标签彼此贴合，分隔由 1px 竖线承担
const MORE_BTN_SPACE = 32; // 28px 按钮 + 4px 间距
const RAIL_PAD = 2; // UI-CR128-v4：标签槽左右内边距

function tabIconName(kind?: string): string {
  return kind === "project" ? "folder" : kind === "knowledge-lib" ? "book" : kind === "server" ? "server" : "home";
}

/** 计算「收起边界」像素值（随窗口宽度固定、不随标签数量变化）。 */
function computeBoundary(nav: HTMLElement): number {
  const header = nav.closest(".nc-topbar") as HTMLElement | null;
  if (!header) return 0;
  const actions = header.querySelector(".nc-topbar-actions") as HTMLElement | null;
  const navRect = nav.getBoundingClientRect();
  const rightLimit = actions ? actions.getBoundingClientRect().left : header.getBoundingClientRect().right - 16;
  const minDrag = window.innerWidth <= 720 ? 14 : 64;
  return Math.max(66, Math.floor(rightLimit - navRect.left - minDrag));
}

export function useTopWindowTabs(options: {
  tabSelector: string;
  items: TopWindowTabItem[];
  deps: React.DependencyList;
}) {
  const { tabSelector } = options;
  const navRef = useRef<HTMLElement | null>(null);
  const moreRef = useRef<HTMLButtonElement | null>(null);
  const [dropdownOpen, setDropdownOpen] = useState(false);
  const [hiddenKeys, setHiddenKeys] = useState<string[]>([]);
  const hiddenRef = useRef<string[]>([]);

  const applyHidden = useCallback((next: string[]) => {
    hiddenRef.current = next;
    setHiddenKeys(prev => (prev.length === next.length && prev.every((k, i) => k === next[i]) ? prev : next));
  }, []);

  const layout = useCallback(() => {
    const nav = navRef.current;
    const more = moreRef.current;
    if (!nav || !more) return;
    const tabs = Array.from(nav.querySelectorAll<HTMLElement>(`:scope > ${tabSelector}`));

    // 先解除固定宽度、全部展开测量自然宽度与边界
    nav.style.width = "";
    nav.style.flex = "";
    tabs.forEach(tab => {
      tab.hidden = false;
      if (tab.style.maxWidth) tab.style.maxWidth = "";
    });
    more.hidden = true;

    if (!tabs.length) {
      applyHidden([]);
      return;
    }
    const boundary = computeBoundary(nav);
    nav.dataset.boundary = String(boundary);

    const widths = tabs.map(tab => Math.ceil(tab.getBoundingClientRect().width));
    const total = widths.reduce((sum, w, i) => sum + w + (i > 0 ? TAB_GAP : 0), 0);

    // 全部放得下：不固定宽度（收缩到内容宽），折叠按钮不出现、不占位
    if (total <= boundary || tabs.length <= 1) {
      applyHidden([]);
      more.hidden = true;
      more.removeAttribute("data-hidden-count");
      setDropdownOpen(open => (open ? false : open));
      return;
    }

    // 触发折叠：标签区宽度固定到「收起边界」，折叠按钮靠右贴边界
    nav.style.flex = "0 0 auto";
    nav.style.width = boundary + "px";

    const usable = Math.max(widths[0] || 30, boundary - MORE_BTN_SPACE - RAIL_PAD * 2);
    const keep = new Set<number>([0]); // 索引 0 为首页小房子，始终保留
    let used = widths[0] || 32;

    const activeIdx = tabs.findIndex(tab => tab.classList.contains("active"));
    if (activeIdx > 0 && used + TAB_GAP + widths[activeIdx] <= usable) {
      keep.add(activeIdx);
      used += TAB_GAP + widths[activeIdx];
    }
    for (let i = 1; i < tabs.length; i++) {
      if (keep.has(i)) continue;
      if (used + TAB_GAP + widths[i] > usable) continue;
      keep.add(i);
      used += TAB_GAP + widths[i];
    }
    // 极端窄屏：当前激活项也放不下时，单独保留并截断其宽度
    if (activeIdx > 0 && !keep.has(activeIdx) && usable > widths[0] + TAB_GAP + 64) {
      keep.add(activeIdx);
      tabs[activeIdx].style.maxWidth = Math.max(64, usable - widths[0] - TAB_GAP) + "px";
    }

    const nextHidden: string[] = [];
    tabs.forEach((tab, i) => {
      const visible = keep.has(i);
      tab.hidden = !visible;
      if (!visible) {
        const key = tab.dataset.tabKey;
        if (key) nextHidden.push(key);
      }
    });

    applyHidden(nextHidden);
    if (!nextHidden.length) {
      more.hidden = true;
      more.removeAttribute("data-hidden-count");
      setDropdownOpen(open => (open ? false : open));
      return;
    }
    more.hidden = false;
    more.dataset.hiddenCount = String(nextHidden.length);
    const tip = `显示折叠的 ${nextHidden.length} 个标签页`;
    more.setAttribute("aria-label", tip);
    more.setAttribute("title", tip);
  }, [tabSelector, applyHidden]);

  useLayoutEffect(() => {
    layout();
    const raf = requestAnimationFrame(layout);
    // 字体加载后会改变标签自然宽度，加载完成后重算一次。
    document.fonts?.ready.then(() => layout()).catch(() => {});
    return () => cancelAnimationFrame(raf);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [layout, ...options.deps]);

  useEffect(() => {
    const nav = navRef.current;
    if (!nav || typeof ResizeObserver === "undefined") return;
    const observer = new ResizeObserver(() => layout());
    observer.observe(nav);
    const onResize = () => layout();
    window.addEventListener("resize", onResize);
    return () => {
      observer.disconnect();
      window.removeEventListener("resize", onResize);
    };
  }, [layout]);

  // 下拉打开期间：Escape / 外部按下 / 窗口缩放关闭。
  useEffect(() => {
    if (!dropdownOpen) return;
    const key = (event: KeyboardEvent) => {
      if (event.key === "Escape") {
        event.stopPropagation();
        setDropdownOpen(false);
      }
    };
    const press = (event: MouseEvent) => {
      const target = event.target as Node | null;
      if (target instanceof Element && target.closest(".nc-tabs-pop")) return;
      if (moreRef.current?.contains(target)) return;
      setDropdownOpen(false);
    };
    document.addEventListener("keydown", key, true);
    document.addEventListener("mousedown", press, true);
    const close = () => setDropdownOpen(false);
    window.addEventListener("blur", close);
    return () => {
      document.removeEventListener("keydown", key, true);
      document.removeEventListener("mousedown", press, true);
      window.removeEventListener("blur", close);
    };
  }, [dropdownOpen]);

  const moreProps = {
    ref: moreRef,
    className: "nc-tabs-more",
    type: "button" as const,
    "aria-haspopup": "menu" as const,
    "aria-expanded": dropdownOpen,
    onClick: (event: React.MouseEvent) => {
      event.preventDefault();
      event.stopPropagation();
      setDropdownOpen(open => !open);
    },
  };

  return {
    navRef,
    moreRef,
    moreProps,
    dropdownOpen,
    closeDropdown: useCallback(() => setDropdownOpen(false), []),
    hiddenKeys,
  };
}

/** 「折叠的标签页」下拉：仅渲染被折叠隐藏的标签页，支持点选切换与行内关闭。 */
export function TopWindowTabsDropdown({ anchorRef, items, onPick, onCloseTab, onClose }: {
  anchorRef: React.RefObject<HTMLElement | null>;
  items: TopWindowTabItem[];
  onPick: (key: string) => void;
  onCloseTab: (key: string) => void;
  onClose: () => void;
}) {
  const popRef = useRef<HTMLDivElement | null>(null);
  const [pos, setPos] = useState<{ left: number; top: number } | null>(null);

  useLayoutEffect(() => {
    const pop = popRef.current;
    const anchor = anchorRef.current;
    if (!pop || !anchor) return;
    const rect = anchor.getBoundingClientRect();
    const width = pop.offsetWidth;
    const height = pop.offsetHeight;
    const left = Math.max(8, Math.min(rect.right - width, window.innerWidth - width - 8));
    let top = rect.bottom + 6;
    if (top + height > window.innerHeight - 8) top = Math.max(8, rect.top - height - 6);
    setPos({ left, top });
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [items.length, anchorRef]);

  return createPortal(
    <div ref={popRef} className="nc-tabs-pop" role="menu" aria-label="折叠的标签页"
      style={pos ? { left: pos.left, top: pos.top } : { visibility: "hidden" }}>
      <div className="nc-tabs-pop-h"><span>折叠的标签页</span><span>{items.length}</span></div>
      {items.map(item => (
        <div key={item.key} className={`nc-tabs-pop-row ${item.active ? "on" : ""}`} data-tab-key={item.key}>
          <button type="button" className="nc-tabs-pop-pick" role="menuitem" title={item.label}
            onClick={() => { onPick(item.key); onClose(); }}>
            <Icon name={tabIconName(item.kind)} size={14} />
            <span className="ellipsis">{item.label}</span>
          </button>
          <button type="button" className="nc-tabs-pop-close" aria-label={`关闭 ${item.label}`} title={`关闭 ${item.label}`}
            onClick={() => { onClose(); onCloseTab(item.key); }}>
            <Icon name="close" size={12} />
          </button>
        </div>
      ))}
    </div>, document.body);
}

