import { useEffect, useId, useRef, type ReactNode } from "react";
import { Icon } from "@/components/icons";

export function DesignerDialog({ title, children, actions, onClose, className = "" }: { title: string; children: ReactNode; actions?: ReactNode; onClose: () => void; className?: string }) {
  const element = useRef<HTMLDialogElement>(null);
  const titleId = useId();
  const close = useRef(onClose); close.current = onClose;
  useEffect(() => {
    const previous = document.activeElement;
    element.current?.showModal();
    return () => { element.current?.close(); if (previous instanceof HTMLElement && previous.isConnected) previous.focus({ preventScroll: true }); };
  }, []);
  return <dialog ref={element} className={`fd-modal ${className}`} aria-labelledby={titleId} onCancel={event => { event.preventDefault(); close.current(); }}
    onKeyDown={event => { if ((event.ctrlKey || event.metaKey) && event.key.toLowerCase() === "s") { event.preventDefault(); event.stopPropagation(); } }}>
    <header><h2 id={titleId}>{title}</h2><button type="button" className="icon" aria-label="关闭弹窗" onClick={onClose}><Icon name="x" /></button></header>
    <div className="modal-body scroll">{children}</div>
    <footer>{actions ?? <button type="button" className="primary" onClick={onClose}>关闭</button>}</footer>
  </dialog>;
}
