import React, { useCallback, useLayoutEffect, useMemo, useRef, useState } from "react";
import "./chat-reading-column.css";

/**
 * CR-116 / STORY-124 AC-01～08：会话阅读列。
 *
 * 含义：AI 会话面板（侧栏与工作台共用 `.chat-panel`）内，消息列、输入卡与统计行
 * 共用一条可读列；列两侧留白由本控制器给出，宽档可用左右把手各自动调整。
 *
 * 约束：
 * - 宽度只存在本组件内存，不落盘、不进设置（UI-CR116-v2 §4）。
 * - 拖动只写 CSS 变量，不重建输入节点、不改滚动容器宽度，草稿/光标/选区保持。
 * - UI-SCROLL-001：不新增 overflow:hidden、不切换滚动条宽度；原生滚动占位由
 *   `--chat-scroll-gutter` 计入右边缘对齐，滚动条显隐仍由 src/components/scrollbar.ts 负责。
 * - 把手视觉沿用 CR-045 `.pane-handle` 约定（静息透明、hover/focus/拖动 1px 主色、
 *   无外描边焦点框，BUG-006），但因语义是「内容列留白边界」而非侧栏宽度，使用独立类名，
 *   避免继承 pane 的 left/right 定位。
 */

/** 自动布局上限：宽档消息列不超过该值。 */
export const READING_COLUMN_MAX = 780;
/** 可读列下限：拖动时不允许把正文压到更窄。 */
export const READING_COLUMN_MIN = 520;
const WIDE = 900;
const MID = 620;
const SIDE_MIN = 44;
const NARROW_SIDE = 34;
const GAP = 14;
const RIGHT_MIN = 10;
const KEY_STEP = 8;
const KEY_STEP_LARGE = 32;

export type ReadingColumnBand = "wide" | "mid" | "narrow";

export interface ReadingColumnSides {
  left: number;
  right: number;
}

export interface ReadingColumnLayout {
  band: ReadingColumnBand;
  left: number;
  right: number;
  resizable: boolean;
  /** 供 aria-valuenow/min/max 使用的当前侧值与边界。 */
  maxLeft: number;
  maxRight: number;
}

const clamp = (value: number, min: number, max: number) => Math.max(min, Math.min(max, value));

/**
 * 纯布局计算：给定面板宽度与用户偏好（null＝自动），返回左右留白。
 * 宽档自动值让两侧等宽、内容列 ≤ 780；拖动后固定值，并保证内容列 ≥ 520。
 */
export function getReadingColumn(width: number, preferred: ReadingColumnSides | null): ReadingColumnLayout {
  const measured = Number.isFinite(width) && width > 0 ? width : 0;
  const band: ReadingColumnBand = measured >= WIDE ? "wide" : measured >= MID ? "mid" : "narrow";
  if (band === "narrow") {
    return { band, left: NARROW_SIDE, right: GAP, resizable: false, maxLeft: NARROW_SIDE, maxRight: GAP };
  }
  if (band === "mid") {
    return { band, left: SIDE_MIN, right: GAP, resizable: false, maxLeft: SIDE_MIN, maxRight: GAP };
  }
  const maxLeft = Math.max(SIDE_MIN, measured - READING_COLUMN_MIN - RIGHT_MIN);
  const maxRight = Math.max(RIGHT_MIN, measured - READING_COLUMN_MIN - SIDE_MIN);
  if (!preferred) {
    const side = Math.max(SIDE_MIN, Math.round((measured - READING_COLUMN_MAX) / 2));
    return { band, left: side, right: side, resizable: true, maxLeft, maxRight };
  }
  const left = clamp(Math.round(preferred.left), SIDE_MIN, maxLeft);
  const right = clamp(Math.round(preferred.right), RIGHT_MIN, Math.max(RIGHT_MIN, measured - READING_COLUMN_MIN - left));
  return { band, left, right, resizable: true, maxLeft, maxRight };
}

export interface ReadingColumnController extends ReadingColumnLayout {
  style: React.CSSProperties;
  /** 拖动中的即时预览：只写 DOM 变量，不触发 React 重渲染，保证 1:1 跟手。 */
  preview: (side: "left" | "right", value: number) => void;
  /** 结束拖动时提交到状态（React 渲染后写回同一值，不产生跳动）。 */
  commit: (side: "left" | "right", value: number) => void;
  reset: () => void;
}

export function useReadingColumn(panelRef: React.RefObject<HTMLElement | null>): ReadingColumnController {
  const [width, setWidth] = useState(0);
  const [preferred, setPreferred] = useState<ReadingColumnSides | null>(null);
  const latest = useRef({ width: 0, preferred: null as ReadingColumnSides | null });
  latest.current = { width, preferred };

  useLayoutEffect(() => {
    const el = panelRef.current;
    if (!el) return;
    let frame = 0;
    const measure = () => {
      if (frame) return;
      frame = requestAnimationFrame(() => {
        frame = 0;
        setWidth(Math.round(el.getBoundingClientRect().width));
        // 原生滚动条占位按实测写入（覆盖式滚动条平台为 0）。消息区可能在首帧之后才挂载，
        // 因此除 ResizeObserver 外还观察子树，滚动区出现后重测，避免右边缘错 10px。
        const scroller = el.querySelector<HTMLElement>(".chat-msgs");
        const gutter = scroller ? Math.max(0, Math.round(scroller.offsetWidth - scroller.clientWidth)) : 0;
        el.style.setProperty("--chat-scroll-gutter", `${gutter}px`);
      });
    };
    measure();
    const resize = typeof ResizeObserver === "undefined" ? null : new ResizeObserver(measure);
    resize?.observe(el);
    const mutation = typeof MutationObserver === "undefined" ? null : new MutationObserver(measure);
    mutation?.observe(el, { childList: true, subtree: true });
    window.addEventListener("resize", measure);
    return () => {
      if (frame) cancelAnimationFrame(frame);
      resize?.disconnect();
      mutation?.disconnect();
      window.removeEventListener("resize", measure);
    };
  }, [panelRef]);

  const layout = useMemo(() => getReadingColumn(width, preferred), [width, preferred]);

  const write = useCallback((side: "left" | "right", value: number) => {
    const el = panelRef.current;
    if (!el) return;
    el.style.setProperty(side === "left" ? "--chat-col-l" : "--chat-col-r", `${value}px`);
    // BUG-068：列宽缩放导致消息区文字换行触发或消除原生纵向滚动条时，外层面板尺寸不变（ResizeObserver 不触发），
    // 须在写入新留白后即时重测槽位，避免下方会话框与上方消息列产生 10px 右边缘偏差。
    const scroller = el.querySelector<HTMLElement>(".chat-msgs");
    const gutter = scroller ? Math.max(0, Math.round(scroller.offsetWidth - scroller.clientWidth)) : 0;
    el.style.setProperty("--chat-scroll-gutter", `${gutter}px`);
  }, [panelRef]);

  const preview = useCallback((side: "left" | "right", value: number) => write(side, value), [write]);

  const commit = useCallback((side: "left" | "right", value: number) => {
    const measured = latest.current.width;
    const base = latest.current.preferred ?? (() => {
      const auto = getReadingColumn(measured, null);
      return { left: auto.left, right: auto.right };
    })();
    const next = side === "left" ? { ...base, left: value } : { ...base, right: value };
    const applied = getReadingColumn(measured, next);
    setPreferred({ left: applied.left, right: applied.right });
    write("left", applied.left);
    write("right", applied.right);
  }, [write]);

  const reset = useCallback(() => {
    // 不能对 React 管理的 style 变量调用 removeProperty：React 会认为「值没变」而不再写回，
    // 变量回退到 CSS 默认值，列宽被永久放大。改为立即写入自动值，再让状态收敛到 null。
    const automatic = getReadingColumn(latest.current.width, null);
    setPreferred(null);
    write("left", automatic.left);
    write("right", automatic.right);
  }, [write]);

  const style = useMemo(() => ({
    "--chat-col-l": `${layout.left}px`,
    "--chat-col-r": `${layout.right}px`,
  }) as React.CSSProperties, [layout.left, layout.right]);

  return { ...layout, style, preview, commit, reset };
}

interface HandleProps {
  side: "left" | "right";
  controller: ReadingColumnController;
}

function ReadingColumnHandle({ side, controller }: HandleProps) {
  const drag = useRef<{ id: number; startX: number; startValue: number; value: number; frame: number; focusBack: HTMLElement | null } | null>(null);
  const value = side === "left" ? controller.left : controller.right;
  const bound = side === "left" ? controller.maxLeft : controller.maxRight;
  const minBound = side === "left" ? SIDE_MIN : RIGHT_MIN;

  const finish = (el: HTMLElement, commitValue: number | null) => {
    const state = drag.current;
    if (!state) return;
    if (state.frame) cancelAnimationFrame(state.frame);
    drag.current = null;
    el.removeAttribute("data-dragging");
    document.body.classList.remove("chat-col-resizing");
    if (commitValue != null) controller.commit(side, commitValue);
    // 指针拖动会把焦点移到把手上；结束后还给原来的可编辑元素，
    // 保证「拖宽不打断输入」——草稿、光标与选区仍在原处。
    const back = state.focusBack;
    if (back && back !== el && back.isConnected) {
      try { back.focus({ preventScroll: true }); } catch { /* 元素已不可聚焦时保持把手焦点 */ }
    }
  };

  const keyboard = (event: React.KeyboardEvent<HTMLDivElement>) => {
    if (event.altKey || event.ctrlKey || event.metaKey) return;
    if (event.key === "Home") {
      event.preventDefault();
      controller.reset();
      return;
    }
    if (event.key !== "ArrowLeft" && event.key !== "ArrowRight") return;
    const direction = event.key === "ArrowRight" ? 1 : -1;
    // 两侧都映射到「留白增减」：左把手向右推＝留白变大，右把手向右推＝留白变小。
    const step = (event.shiftKey ? KEY_STEP_LARGE : KEY_STEP) * direction * (side === "left" ? 1 : -1);
    event.preventDefault();
    controller.commit(side, clamp(value + step, minBound, bound));
  };

  return <div
    className={`chat-col-handle ${side}`}
    role="separator"
    tabIndex={0}
    aria-orientation="vertical"
    aria-label={side === "left" ? "调整会话左侧留白" : "调整会话右侧留白"}
    aria-valuemin={minBound}
    aria-valuemax={bound}
    aria-valuenow={value}
    data-chat-col-handle={side}
    style={side === "left" ? { left: "var(--chat-col-l)" } : { right: "calc(var(--chat-col-r) + var(--chat-scroll-gutter, 0px))" }}
    title="拖动调整阅读宽度；方向键微调，Shift 加速；双击或 Home 恢复默认"
    onPointerDown={event => {
      if (event.button !== 0 || !event.isPrimary) return;
      const el = event.currentTarget;
      event.preventDefault();
      const focusBack = document.activeElement instanceof HTMLElement ? document.activeElement : null;
      el.focus({ preventScroll: true });
      try { el.setPointerCapture(event.pointerId); } catch { return; }
      drag.current = { id: event.pointerId, startX: event.clientX, startValue: value, value, frame: 0, focusBack };
      el.setAttribute("data-dragging", "true");
      document.body.classList.add("chat-col-resizing");
    }}
    onPointerMove={event => {
      const state = drag.current;
      if (!state || state.id !== event.pointerId) return;
      const delta = event.clientX - state.startX;
      state.value = clamp(state.startValue + (side === "left" ? delta : -delta), minBound, bound);
      if (state.frame) return;
      state.frame = requestAnimationFrame(() => {
        const live = drag.current;
        if (!live) return;
        live.frame = 0;
        controller.preview(side, live.value);
      });
    }}
    onPointerUp={event => {
      const state = drag.current;
      if (!state || state.id !== event.pointerId) return;
      finish(event.currentTarget, state.value);
    }}
    onPointerCancel={event => finish(event.currentTarget, null)}
    onLostPointerCapture={event => finish(event.currentTarget, null)}
    onDoubleClick={event => { event.preventDefault(); controller.reset(); }}
    onKeyDown={keyboard}
  />;
}

/** 宽档才渲染把手；中／窄档由 CSS 与控制器同时保证不可拖。 */
export function ReadingColumnHandles({ controller }: { controller: ReadingColumnController }) {
  if (!controller.resizable) return null;
  return (
    <>
      <ReadingColumnHandle side="left" controller={controller} />
      <ReadingColumnHandle side="right" controller={controller} />
    </>
  );
}

export default ReadingColumnHandles;
