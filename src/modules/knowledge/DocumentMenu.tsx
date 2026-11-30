import { useEffect, useRef, useState } from 'react';
import { Icon } from '@/components/icons';

export interface DocumentMenuItem {
  id: string;
  label: string;
  disabled?: boolean;
  danger?: boolean;
  run: () => void;
}

/** Knowledge reader actions share one menu; opening it never remounts document content. */
export function DocumentMenu({ items, documentKey, visible }: { items: DocumentMenuItem[]; documentKey: string | null; visible: boolean }) {
  const [open, setOpen] = useState(false);
  const root = useRef<HTMLDivElement>(null);
  const trigger = useRef<HTMLButtonElement>(null);
  const close = (restore = false) => {
    setOpen(false);
    if (restore) trigger.current?.focus({ preventScroll: true });
  };
  useEffect(() => { setOpen(false); }, [documentKey, visible]);
  useEffect(() => {
    if (!open) return;
    const outside = (event: PointerEvent) => { if (!root.current?.contains(event.target as Node)) setOpen(false); };
    document.addEventListener('pointerdown', outside);
    return () => document.removeEventListener('pointerdown', outside);
  }, [open]);
  const focusItem = (last = false) => {
    const buttons = root.current?.querySelectorAll<HTMLButtonElement>('[role="menuitem"]:not(:disabled)');
    if (buttons?.length) buttons[last ? buttons.length - 1 : 0].focus();
  };
  useEffect(() => { if (open) focusItem(); }, [open]);
  return <div className="kw-document-menu" ref={root} onKeyDown={event => {
    if (event.key === 'Escape' && open) { event.preventDefault(); event.stopPropagation(); close(true); }
    else if (event.key === 'Tab') close();
    else if (open && ['ArrowDown', 'ArrowUp', 'Home', 'End'].includes(event.key)) {
      event.preventDefault();
      const buttons = Array.from(root.current?.querySelectorAll<HTMLButtonElement>('[role="menuitem"]:not(:disabled)') ?? []);
      const index = buttons.indexOf(document.activeElement as HTMLButtonElement);
      const next = event.key === 'Home' ? 0 : event.key === 'End' ? buttons.length - 1 : (index + (event.key === 'ArrowDown' ? 1 : -1) + buttons.length) % buttons.length;
      buttons[next]?.focus();
    }
  }}>
    <button ref={trigger} type="button" className="icon-btn" aria-label="文档更多" title="更多" aria-haspopup="menu" aria-expanded={open} onClick={() => open ? close(true) : setOpen(true)} onKeyDown={event => {
      if (event.key === 'ArrowDown' || event.key === 'ArrowUp') { event.preventDefault(); if (open) focusItem(event.key === 'ArrowUp'); else setOpen(true); }
    }}><Icon name="more" size={16} /></button>
    {open && <div className="kw-document-menu-pop" role="menu" aria-label="文档操作">
      {items.map(item => <button key={item.id} type="button" role="menuitem" disabled={item.disabled} className={item.danger ? 'danger' : undefined} onClick={() => { close(true); item.run(); }}>{item.label}</button>)}
    </div>}
  </div>;
}
