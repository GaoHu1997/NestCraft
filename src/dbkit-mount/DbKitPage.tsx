import { useEffect, useRef, useState } from "react";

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

/** 栖造「数据库管理」页面：挂载从参考项目直接复制的 NavKit 工作台（React 仅提供容器）。 */
export function DbKitPage({ mode = "manager", sourceId, onOpenSource }: DbKitPageProps) {
  const rootRef = useRef<HTMLDivElement>(null);
  const openSourceRef = useRef(onOpenSource);
  openSourceRef.current = onOpenSource;
  const hasOpenSource = typeof onOpenSource === "function";
  const [error, setError] = useState("");
  useEffect(() => {
    const container = rootRef.current;
    if (!container) return;
    const mountPoint = document.createElement("div");
    mountPoint.className = "dbkit-app-root";
    container.appendChild(mountPoint);
    let disposed = false;
    let dispose: (() => void) | undefined;
    void import("@/dbkit/mount")
      .then(module => module.mountDbkit(mountPoint, {
        initialSourceId: mode === "source" ? sourceId : undefined,
        showSourceBack: false,
        onOpenSource: hasOpenSource ? source => openSourceRef.current?.(source) : undefined,
      }))
      .then(handle => {
        if (disposed) handle.dispose();
        else dispose = handle.dispose;
      })
      .catch(e => {
        if (!disposed) setError(e instanceof Error ? e.message : String(e));
      });
    return () => {
      disposed = true;
      dispose?.();
      mountPoint.remove();
    };
  }, [mode, sourceId, hasOpenSource]);
  return <div className="dbkit-root" ref={rootRef}>
    {error && <div className="dbkit-boot-error" role="alert">数据库工作台加载失败：{error}</div>}
  </div>;
}
