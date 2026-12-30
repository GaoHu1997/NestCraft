import { useEffect, useRef, useState } from "react";
import type { CSSProperties } from "react";

export interface DbKitSourceRef {
  id: string;
  name: string;
}

export interface DbKitPageProps {
  /** CR-199：manager=首页的数据源管理卡片页；source=数据源对象标签内的单数据源工作区。 */
  mode?: "manager" | "source";
  sourceId?: string;
  onOpenSource?: (source: DbKitSourceRef) => void;
}

/* dbkit 样式随工作台代码懒加载；挂载前先用等价的内联布局保证轻量加载提示可见（BUG-075）。 */
const rootStyle: CSSProperties = {
  position: "relative", flex: "1 1 auto", width: "100%", height: "100%", minWidth: 0, minHeight: 0,
  display: "flex", flexDirection: "column", overflow: "hidden",
};
const loadingStyle: CSSProperties = {
  position: "absolute", inset: 0, display: "flex", alignItems: "center", justifyContent: "center",
  color: "var(--muted, #86909c)", fontSize: 12.5, userSelect: "none", pointerEvents: "none",
};
const errorStyle: CSSProperties = {
  padding: 24, color: "#c62828", fontSize: 13, whiteSpace: "pre-wrap",
};

/** 栖造「数据库管理」页面：挂载从参考项目直接复制的 NavKit 工作台（React 仅提供容器）。 */
export function DbKitPage({ mode = "manager", sourceId, onOpenSource }: DbKitPageProps) {
  const rootRef = useRef<HTMLDivElement>(null);
  const mountRef = useRef<HTMLDivElement>(null);
  const openSourceRef = useRef(onOpenSource);
  openSourceRef.current = onOpenSource;
  const hasOpenSource = typeof onOpenSource === "function";
  const [error, setError] = useState("");
  const [loading, setLoading] = useState(true);
  useEffect(() => {
    const container = mountRef.current;
    if (!container) return;
    let disposed = false;
    let dispose: (() => void) | undefined;
    setError("");
    setLoading(true);
    void import("@/dbkit/mount")
      .then(module => module.mountDbkit(container, {
        initialSourceId: mode === "source" ? sourceId : undefined,
        showSourceBack: false,
        onOpenSource: hasOpenSource ? source => openSourceRef.current?.(source) : undefined,
      }))
      .then(handle => {
        if (disposed) handle.dispose();
        else {
          dispose = handle.dispose;
          setLoading(false);
        }
      })
      .catch(e => {
        if (!disposed) {
          setLoading(false);
          setError(e instanceof Error ? e.message : String(e));
        }
      });
    return () => {
      disposed = true;
      dispose?.();
      container.innerHTML = "";
    };
  }, [mode, sourceId, hasOpenSource]);
  return <div className="dbkit-root" ref={rootRef} style={rootStyle}>
    {loading && !error && <div className="dbkit-loading" role="status" style={loadingStyle}>正在加载数据源…</div>}
    {/* 挂载期间保留布局测量但隐藏工作台骨架，避免加载提示旁露出半初始化界面；挂载完成后显示。 */}
    <div className="dbkit-app-root" ref={mountRef} style={{ flex: "1 1 auto", minHeight: 0, minWidth: 0, visibility: loading && !error ? "hidden" : "visible" }} />
    {error && <div className="dbkit-boot-error" role="alert" style={errorStyle}>数据库工作台加载失败：{error}</div>}
  </div>;
}
