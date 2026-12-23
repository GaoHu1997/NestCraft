import { useEffect, useRef, useState } from "react";

/** 栖造「数据库管理」页面：挂载从参考项目直接复制的 NavKit 工作台（React 仅提供容器）。 */
export function DbKitPage() {
  const rootRef = useRef<HTMLDivElement>(null);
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
      .then(module => module.mountDbkit(mountPoint))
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
  }, []);
  return <div className="dbkit-root" ref={rootRef}>
    {error && <div className="dbkit-boot-error" role="alert">数据库工作台加载失败：{error}</div>}
  </div>;
}
