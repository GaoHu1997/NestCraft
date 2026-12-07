import { useEffect, useLayoutEffect, useMemo, useRef, useState, type KeyboardEvent } from 'react';
import { Icon } from '@/components/icons';
import { clampTocLead, tocMoveTarget, tocScrollTarget } from './performanceModel';
export interface TocEntry { level: number; text: string; id: string; }
const ROW = 28;
type TocNode = TocEntry & { children: TocNode[] };
type TocRow = { entry: TocNode; depth: number; hasChildren: boolean };

function tocTree(entries: TocEntry[]): TocNode[] {
  const roots: TocNode[] = [], stack: TocNode[] = [];
  for (const entry of entries) {
    const node: TocNode = { ...entry, children: [] };
    while (stack.length && stack[stack.length - 1].level >= node.level) stack.pop();
    (stack.length ? stack[stack.length - 1].children : roots).push(node);
    stack.push(node);
  }
  return roots;
}

function flattenToc(nodes: TocNode[], collapsed: Set<string>, depth = 0, rows: TocRow[] = []): TocRow[] {
  for (const node of nodes) {
    rows.push({ entry: node, depth, hasChildren: node.children.length > 0 });
    if (node.children.length && !collapsed.has(node.id)) flattenToc(node.children, collapsed, depth + 1, rows);
  }
  return rows;
}

function allParents(nodes: TocNode[], parents = new Set<string>()): Set<string> {
  for (const node of nodes) if (node.children.length) { parents.add(node.id); allParents(node.children, parents); }
  return parents;
}

/** Headings come from the same sanitized Markdown fragments, not a second full-document DOM parse. */
export function TocPanel({ toc, onJump }: { toc: TocEntry[]; onJump: (id: string) => void }) {
  const viewport = useRef<HTMLDivElement>(null);
  const list = useRef<HTMLElement>(null);
  const [top, setTop] = useState(0), [height, setHeight] = useState(420);
  const [collapsed, setCollapsed] = useState<Set<string>>(() => new Set());
  const [leadKey, setLeadKey] = useState(toc[0]?.id ?? "");
  const focusWanted = useRef(false), focusInside = useRef(false);
  const identity = toc.map(item => `${item.id}:${item.text}:${item.level}`).join('\u0000');
  const tree = useMemo(() => tocTree(toc), [identity]);
  const parentIds = useMemo(() => allParents(tree), [tree]);
  const rows = useMemo(() => flattenToc(tree, collapsed), [tree, collapsed]);
  const total = rows.length;
  const active = Math.max(0, rows.findIndex(row => row.entry.id === leadKey));
  const activeRow = rows[active];

  useLayoutEffect(() => {
    const host = viewport.current ?? list.current;
    // Runs before the next DOM mutation, so it records focus on the still-mounted item.
    return () => { focusInside.current = !!host?.contains(document.activeElement); };
  });
  useEffect(() => {
    setCollapsed(current => {
      const next = new Set([...current].filter(id => parentIds.has(id)));
      return next.size === current.size ? current : next;
    });
  }, [parentIds]);
  useEffect(() => {
    if (leadKey && rows.some(row => row.entry.id === leadKey)) return;
    const next = rows[0]?.entry.id ?? "";
    setLeadKey(next);
    if (focusInside.current && next) focusWanted.current = true;
  }, [rows, leadKey]);
  useEffect(() => {
    const element = viewport.current; if (!element) return;
    const observer = new ResizeObserver(() => setHeight(element.clientHeight || 420)); observer.observe(element);
    const max = Math.max(0, total * ROW - element.clientHeight);
    const clamped = Math.min(Math.max(0, element.scrollTop), max);
    if (element.scrollTop !== clamped) element.scrollTop = clamped;
    setTop(clamped);
    return () => observer.disconnect();
  }, [identity, total]);
  // R08: after the virtual window moves, focus the mounted item instead of a stale index.
  useEffect(() => {
    if (!focusWanted.current) return;
    const host = viewport.current ?? list.current;
    const button = Array.from(host?.querySelectorAll<HTMLButtonElement>('[data-toc-key]') ?? []).find(item => item.dataset.tocKey === leadKey);
    if (!button) return;
    focusWanted.current = false;
    button.focus({ preventScroll: true });
  }, [active, top, identity, total, leadKey]);
  if (!toc.length) return <div className="kb-toc-panel"><p className="muted small kb-toc-empty" role="status">此文件没有可用目录。</p></div>;

  /** Moves the lead and keeps it inside the virtual window, so unmounted headings stay reachable. */
  const move = (index: number) => {
    const next = tocMoveTarget(total, index, 0);
    if (next < 0) return;
    focusWanted.current = true;
    setLeadKey(rows[next].entry.id);
    const element = viewport.current;
    if (!element) return;
    const desired = tocScrollTarget(total, next, element.clientHeight || 420, ROW);
    element.scrollTop = desired; setTop(desired);
  };
  const keyDown = (event: KeyboardEvent) => {
    const step = event.key === 'ArrowDown' ? 1 : event.key === 'ArrowUp' ? -1 : 0;
    if (step) { event.preventDefault(); move(clampTocLead(total, active + step)); return; }
    if (event.key === 'Home') { event.preventDefault(); move(0); }
    if (event.key === 'End') { event.preventDefault(); move(total - 1); }
    if (event.key === 'Enter' || event.key === ' ') {
      if (event.target instanceof Element && event.target.closest('.kb-toc-toggle')) return;
      event.preventDefault(); onJump(activeRow?.entry.id ?? '');
    }
  };
  const toggle = (node: TocNode) => {
    const closing = !collapsed.has(node.id);
    setCollapsed(prev => {
      const next = new Set(prev);
      if (closing) next.add(node.id); else next.delete(node.id);
      return next;
    });
    setLeadKey(node.id);
  };
  const item = (row: TocRow, index: number, virtual: boolean) => {
    const expanded = !collapsed.has(row.entry.id);
    return <div key={row.entry.id} id={`kp-toc-row-${index}`} className={`kb-toc-row${index === active ? ' kb-toc-lead' : ''}`} role="treeitem"
      aria-level={row.depth + 1} aria-expanded={row.hasChildren ? expanded : undefined} aria-selected={index === active}
      style={virtual ? { top: index * ROW, paddingInlineStart: row.depth * 12 } : { paddingInlineStart: row.depth * 12 }}>
      {row.hasChildren ? <button type="button" className="kb-toc-toggle" aria-label={`${expanded ? '折叠' : '展开'} ${row.entry.text}`} aria-expanded={expanded} onClick={() => toggle(row.entry)}><Icon name={expanded ? 'chevronDown' : 'chevronRight'} size={11} /></button>
        : <span className="kb-toc-toggle kb-toc-toggle-empty" aria-hidden="true" />}
      <button type="button" data-toc-key={row.entry.id} data-toc-index={index} className="kb-toc-item ellipsis" title={row.entry.text}
        tabIndex={index === active ? 0 : -1} aria-current={index === active ? 'true' : undefined}
        onFocus={() => { focusInside.current = true; setLeadKey(row.entry.id); }} onClick={() => onJump(row.entry.id)}>{row.entry.text}</button>
    </div>;
  };

  if (total <= 100) return <div className="kb-toc-panel">
    <nav ref={list} className="kb-toc-tree" role="tree" aria-label="正文标题目录" onKeyDown={keyDown}>{rows.map((row, index) => item(row, index, false))}</nav>
  </div>;

  const start = Math.max(0, Math.floor(top / ROW) - 5), end = Math.min(total, Math.ceil((top + height) / ROW) + 5);
  return <div className="kb-toc-panel">
    <div className="kp-toc-viewport" ref={viewport} tabIndex={0} role="tree" aria-label={`正文标题目录，${total} 个可见标题`}
      aria-activedescendant={active >= start && active < end ? `kp-toc-row-${active}` : undefined}
      onScroll={event => setTop(event.currentTarget.scrollTop)}
      onKeyDown={keyDown}>
      <div className="kp-toc-spacer" style={{ height: total * ROW }} role="presentation">
        {rows.slice(start, end).map((row, index) => item(row, start + index, true))}
      </div>
    </div>
  </div>;
}
