import { useId, useRef, useState } from 'react';
import { flattenOutline, type PreviewNavigation, type PreviewOutlineEntry } from './previewOutline';
import './reader-cr109.css';

/** UI-CR109-v2: chapters and pages are deliberately separate navigation modes. */
export function DocumentOutline({ navigation, unavailable, slides, onJump }: {
  navigation: PreviewNavigation | null; unavailable?: boolean; slides: boolean;
  onJump: (page: number, outlineId?: string) => void;
}) {
  const [mode, setMode] = useState<'outline' | 'pages'>('outline');
  const [collapsed, setCollapsed] = useState<Set<string>>(new Set());
  const id = useId();
  const tabs = useRef<HTMLDivElement>(null);
  const selectMode = (next: typeof mode, focus = false) => {
    setMode(next);
    if (focus) tabs.current?.querySelector<HTMLButtonElement>(`[data-mode="${next}"]`)?.focus();
  };
  const samePage = navigation ? flattenOutline(navigation.outline).filter(item => item.destination.page === navigation.page) : [];
  const active = navigation?.activeOutlineId ?? (samePage.length === 1 ? samePage[0].id : undefined);
  const list = (items: PreviewOutlineEntry[]) => <ul className="cr109-outline-list">{items.map(item => {
    const expanded = !collapsed.has(item.id);
    return <li key={item.id}><div className="cr109-outline-entry">
      {item.children.length ? <button type="button" className="cr109-outline-branch" aria-label={`${expanded ? '折叠' : '展开'} ${item.title}`} aria-expanded={expanded} aria-controls={`${id}-branch-${item.id}`} onClick={() => setCollapsed(previous => {
        const next = new Set(previous); if (next.has(item.id)) next.delete(item.id); else next.add(item.id); return next;
      })}>{expanded ? '▾' : '▸'}</button> : <span className="cr109-outline-spacer" aria-hidden="true" />}
      <button type="button" className="cr109-outline-jump" aria-label={item.title} aria-current={active === item.id ? 'location' : undefined} onClick={() => onJump(item.destination.page, item.id)}><span>{item.title}</span><span className="cr109-outline-page" aria-hidden="true">{item.destination.page}</span></button>
    </div>{item.children.length > 0 && <div id={`${id}-branch-${item.id}`} hidden={!expanded}>{list(item.children)}</div>}</li>;
  })}</ul>;
  if (!navigation) return <p className="cr109-outline-state" role="status">{unavailable ? '当前没有可用的预览导航。' : '等待当前版本预览就绪…'}</p>;
  const status = navigation.outlineStatus;
  return <div className="cr109-outline" data-design-version="UI-CR109-v2">
    <div className="cr109-nav-tabs" ref={tabs} role="tablist" aria-label="文档导航方式" onKeyDown={event => {
      if (!['ArrowLeft', 'ArrowRight', 'Home', 'End'].includes(event.key)) return;
      event.preventDefault(); selectMode(event.key === 'Home' ? 'outline' : event.key === 'End' ? 'pages' : mode === 'outline' ? 'pages' : 'outline', true);
    }}>{(['outline', 'pages'] as const).map(value => <button type="button" key={value} id={`${id}-${value}`} data-mode={value} role="tab" tabIndex={mode === value ? 0 : -1} aria-selected={mode === value} aria-controls={`${id}-panel`} onClick={() => selectMode(value)}>{value === 'outline' ? '目录' : '页码'}</button>)}</div>
    <div className="cr109-navigation-scroll" id={`${id}-panel`} role="tabpanel" aria-labelledby={`${id}-${mode}`} tabIndex={0}>
      {mode === 'pages' ? <nav className="kp-page-navigation" aria-label="页面导航">{Array.from({ length: navigation.pages }, (_, index) => <button type="button" key={index} aria-current={navigation.page === index + 1 ? 'page' : undefined} onClick={() => onJump(index + 1)}>{slides ? `幻灯片 ${index + 1}` : `第 ${index + 1} 页`}</button>)}</nav>
        : status === 'ready' ? list(navigation.outline) : <div className="cr109-outline-state" role="status"><strong>{status === 'loading' ? '正在读取文档目录…' : status === 'error' ? '目录暂时无法读取' : '没有可定位的文档目录'}</strong><p>可继续阅读正文，也可按页码定位。</p><button type="button" className="cr109-outline-fallback" onClick={() => selectMode('pages', true)}>查看页码</button></div>}
    </div>
  </div>;
}
