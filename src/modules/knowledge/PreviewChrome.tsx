import { useEffect, useRef, useState, type ReactNode } from 'react';
import { createPortal } from 'react-dom';
import { Icon } from '@/components/icons';
import './reader-cr109.css';

export function PreviewControls({ target, children, zoom, onZoom, onExport, exporting, onInfo }: {
  target: HTMLElement | null; children?: ReactNode; zoom?: string; onZoom?: (value: string) => void;
  onExport: () => void; exporting?: boolean; onInfo: () => void;
}) {
  const [open, setOpen] = useState(false);
  const root = useRef<HTMLDivElement>(null); const trigger = useRef<HTMLButtonElement>(null);
  useEffect(() => {
    if (!open) return;
    const outside = (event: PointerEvent) => { if (!root.current?.contains(event.target as Node)) setOpen(false); };
    document.addEventListener('pointerdown', outside); return () => document.removeEventListener('pointerdown', outside);
  }, [open]);
  if (!target) return null;
  const zoomOptions = <><option value="fit">适合宽度</option><option value="100">100%</option><option value="125">125%</option></>;
  return createPortal(<>{children}{onZoom && <select className="cr109-zoom" aria-label="缩放" value={zoom} onChange={e => onZoom(e.target.value)}>{zoomOptions}</select>}
    <div className="cr109-more" ref={root} onKeyDown={event => { if (event.key === 'Escape' && open) { event.stopPropagation(); setOpen(false); trigger.current?.focus(); } }}>
      <button type="button" className="icon-btn" ref={trigger} aria-label="更多文件操作" aria-haspopup="menu" aria-expanded={open} onClick={() => setOpen(v => !v)}><Icon name="more" size={17} /></button>
      {open && <div className="cr109-popover" role="menu" aria-label="阅读操作">
        <button type="button" role="menuitem" disabled={exporting} onClick={() => { setOpen(false); onExport(); }}>{exporting ? '下载中…' : '下载原件'}</button>
        <button type="button" role="menuitem" onClick={() => { setOpen(false); onInfo(); }}>文件信息</button>
        {onZoom && <label>缩放<select aria-label="更多中的缩放" value={zoom} onChange={e => onZoom(e.target.value)}>{zoomOptions}</select></label>}
      </div>}
    </div></>, target);
}
