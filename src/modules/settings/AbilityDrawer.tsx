import type { ReactNode } from "react";
import { SettingsIcon } from "./SettingsDialog";

/** CR-164：设置弹窗内嵌右侧滑出抽屉（不新建二级 <dialog>）。 */
export function AbilityDrawer({ crumb, title, children, footer, onClose, busy = false }: {
  crumb: string;
  title: string;
  children: ReactNode;
  footer?: ReactNode;
  onClose: () => void;
  busy?: boolean;
}) {
  return (
    <div className="cap-drawer-backdrop" onMouseDown={(e) => {
      if (e.target === e.currentTarget && !busy) onClose();
    }}>
      <aside className="cap-drawer" role="dialog" aria-modal="true" aria-label={title}>
        <header className="drawer-head">
          <div className="drawer-head-left">
            <span className="drawer-crumb">{crumb}</span>
            <h3 id="cap-drawer-title">{title}</h3>
          </div>
          <button type="button" className="cap-icon-btn" aria-label="关闭抽屉" disabled={busy} onClick={onClose}>
            <SettingsIcon name="close" />
          </button>
        </header>
        <div className="drawer-scroll">{children}</div>
        {footer && <footer className="drawer-foot">{footer}</footer>}
        {/* 供设置弹窗 Escape / 关闭优先收起抽屉使用；不可见，不进入 Tab 顺序。 */}
        <button type="button" className="cap-drawer-close-proxy" aria-hidden="true" tabIndex={-1}
          style={{ display: "none" }} onClick={() => { if (!busy) onClose(); }} />
      </aside>
    </div>
  );
}
