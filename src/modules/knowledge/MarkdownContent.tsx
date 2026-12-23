import { memo, useEffect, useMemo, useRef, useState } from 'react';
import DOMPurify from 'dompurify';
import type { TocEntry } from './TocPanel';
import { allocateHeadingIds } from './performanceModel';
import { decorateLinks } from './linkRender';
import type { OutLink } from '@/api/knowledge-links';
import { safeMarkdownDataImage } from './markdownImages';
import { findDocumentAnchor, type DocumentLink } from './documentLinks';
import './markdown-reading.css';
import './markdown-extensions.css';

interface Props { resolveImage?: (source: string) => Promise<string>; source: string; documentKey: string; compact?: boolean; active?: boolean; onToc: (toc: TocEntry[]) => void; onRetention?: (info: { blocks: number; nodes: number; htmlChars: number } | null) => void; links?: OutLink[]; onLinkClick?: (link: DocumentLink) => void; onLocalNavigation?: () => void; }
interface ReadingResult { source: string; key: string; blocks: string[]; toc: TocEntry[]; done: boolean; limited: boolean; fallback: string; nodes: number; htmlChars: number; }
interface SanitizedBatch { input: string; priorHeadings: string; html: string; nodes: number; toc: TocEntry[]; }
const initial = (source: string, key: string): ReadingResult => ({ source, key, blocks: [], toc: [], done: false, limited: false, fallback: '', nodes: 0, htmlChars: 0 });
/** CR-112-v2: preserve complete Markdown semantics across scheduling batches. */
export const MarkdownContent = memo(function MarkdownContent({ source, documentKey, compact, active = true, onToc, onRetention, links, onLinkClick, onLocalNavigation, resolveImage }: Props) {
  const [result, setResult] = useState<ReadingResult>(() => initial(source, documentKey));
  const [view, setView] = useState<'reading' | 'source'>('reading');
  const [themeTick, setThemeTick] = useState(0);
  const [zoom, setZoom] = useState<{ title: string; svg: string } | null>(null);
  const [zoomScale, setZoomScale] = useState(1);
  const root = useRef<HTMLDivElement>(null);
  const workerRef = useRef<Worker | null>(null);
  const batchCache = useRef<{ key: string; batches: Map<number, SanitizedBatch> }>({ key: documentKey, batches: new Map() });
  const onTocRef = useRef(onToc); onTocRef.current = onToc;
  const onRetentionRef = useRef(onRetention); onRetentionRef.current = onRetention;
  const onLinkClickRef = useRef(onLinkClick); onLinkClickRef.current = onLinkClick;
  // Before effects run, never render a previously selected document's blocks or completion label.
  const current = result.source === source && result.key === documentKey ? result : initial(source, documentKey);
  const raw = view === 'source' || !!current.fallback;

  useEffect(() => { setView('reading'); }, [source, documentKey]);
  useEffect(() => () => { workerRef.current?.terminate(); workerRef.current = null; }, []);
  useEffect(() => {
    const observer = new MutationObserver(() => setThemeTick(value => value + 1));
    observer.observe(document.documentElement, { attributes: true, attributeFilter: ['data-theme'] });
    return () => observer.disconnect();
  }, []);
  useEffect(() => {
    if (!zoom) return;
    const onKey = (event: KeyboardEvent) => { if (event.key === 'Escape') setZoom(null); };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [zoom]);
  useEffect(() => {
    let alive = true, settled = false, timer: ReturnType<typeof setTimeout> | undefined, worker: Worker | undefined;
    const requestId = crypto.randomUUID(), toc: TocEntry[] = [];
    let mountedNodes = 0, mountedChars = 0, ordinal = 0, headingSignature = '';
    if (batchCache.current.key !== documentKey) batchCache.current = { key: documentKey, batches: new Map() };
    const batches = batchCache.current.batches;
    setResult(initial(source, documentKey));
    const fallback = (reason: string) => {
      if (!alive || settled) return;
      settled = true;
      clearTimeout(timer);
      // Release the prefix, not the original source. No incomplete formatted DOM is left as success.
      setResult({ ...initial(source, documentKey), fallback: reason });
    };
    try {
      worker = workerRef.current ??= new Worker(new URL('./markdown.worker.ts', import.meta.url), { type: 'module' });
      worker.onerror = event => {
        event.preventDefault();
        worker?.terminate(); workerRef.current = null;
        fallback('排版解析失败，已改用原文阅读。');
      };
      worker.onmessage = event => {
        const data = event.data as { type: string; requestId: string; html?: string; message?: string; limited?: boolean };
        if (!alive || settled || data.requestId !== requestId) return;
        if (data.type === 'error') { fallback('排版解析失败，已改用原文阅读。'); return; }
        if (data.type === 'done') {
          settled = true;
          setResult(previous => ({ ...previous, done: true, toc: [...toc] })); return;
        }
        if (data.type !== 'chunk' || typeof data.html !== 'string') { fallback('排版结果无效，已改用原文阅读。'); return; }
        let batch = batches.get(ordinal);
        try {
          if (batch?.input !== data.html || batch.priorHeadings !== headingSignature) {
            const inert = document.createElement('template'); inert.innerHTML = data.html;
            inert.content.querySelectorAll('img').forEach(image => { image.dataset.mdSource = image.getAttribute('src') ?? ''; image.removeAttribute('src'); });
            const fragment = DOMPurify.sanitize(inert.innerHTML, { RETURN_DOM_FRAGMENT: true, FORBID_TAGS: ['video', 'audio', 'iframe', 'object', 'embed', 'source', 'svg', 'form', 'style'], FORBID_ATTR: ['style', 'src', 'srcset', 'background'] });
             fragment.querySelectorAll<HTMLAnchorElement>('a[href]').forEach(anchor => {
              const href = anchor.getAttribute('href') ?? '';
              // Keep navigation data, never an executable local/external browser destination.
              if (!href.startsWith('#')) {
                anchor.dataset.mdHref = href; anchor.removeAttribute('href');
                anchor.setAttribute('role', 'link'); anchor.tabIndex = 0;
                anchor.classList.add('kb-md-file-link'); anchor.title = href;
              }
            });
            // Account for every retained node, including wrappers, in the shared cache ledger.
            const nodes = fragment.querySelectorAll('*').length + 1;
            fragment.querySelectorAll<HTMLInputElement>('input[type="checkbox"]').forEach(input => {
              input.disabled = true;
              const item = input.closest<HTMLElement>('li');
              if (item) item.classList.add('kb-task-item');
              if (item?.parentElement) item.parentElement.classList.add('kb-task-list');
            });
            const headings = [...fragment.querySelectorAll<HTMLElement>('h1,h2,h3,h4,h5,h6')];
            const sourceHeadingIds = headings.map(heading => heading.id);
            // 脚注 & 脚注引用等非标题锚点由 worker 暂存到 data-md-anchor，去重后再恢复为真实 id。
            const anchorTargets = [...fragment.querySelectorAll<HTMLElement>('[data-md-anchor]')].flatMap(element => {
              const id = element.getAttribute('data-md-anchor');
              if (!id || id.includes(' ')) return [];
              element.removeAttribute('data-md-anchor');
              return [[element, id] as const];
            });
            const reservedSet = new Set<string>();
            fragment.querySelectorAll<HTMLElement>('[id]').forEach(element => { if (element.id) reservedSet.add(element.id); });
            anchorTargets.forEach(([, id]) => reservedSet.add(id));
            const reservedIds = [...reservedSet];
            fragment.querySelectorAll('[id]').forEach(element => element.removeAttribute('id'));
            const allocated = allocateHeadingIds(headings.map(heading => heading.textContent ?? ''), [...toc.map(item => item.id), ...reservedIds]);
            const sourceToAllocated = new Map<string, string>();
            const newToc: TocEntry[] = [];
            headings.forEach((heading, n) => {
              const text = heading.textContent ?? '', id = allocated[n];
              if (sourceHeadingIds[n]) sourceToAllocated.set(sourceHeadingIds[n], id);
              heading.id = id; newToc.push({ level: Number(heading.tagName.slice(1)), text, id });
            });
            anchorTargets.forEach(([element, id]) => { element.id = id; sourceToAllocated.set(id, id); });
            fragment.querySelectorAll<HTMLAnchorElement>('a[href^="#"]').forEach(anchor => {
              const target = anchor.getAttribute('href')?.slice(1) ?? '', mapped = sourceToAllocated.get(target);
              if (mapped) anchor.setAttribute('href', `#${mapped}`);
            });
            const holder = document.createElement('div'); holder.append(fragment);
            batch = { input: data.html, priorHeadings: headingSignature, html: holder.innerHTML, nodes, toc: newToc };
            if (ordinal < 64 && data.html.length <= 32_768 && batch.html.length <= 32_768) batches.set(ordinal, batch);
            else batches.delete(ordinal);
          }
          ordinal++;
          mountedNodes += batch.nodes;
          mountedChars += batch.html.length;
          toc.push(...batch.toc);
          for (const heading of batch.toc) headingSignature += `${heading.id}\u0000`;
          const { html } = batch;
          const nodes = mountedNodes, htmlChars = mountedChars;
          setResult(previous => ({ ...previous, blocks: [...previous.blocks, html], limited: previous.limited || !!data.limited, nodes, htmlChars }));
          // At most one semantic HTML batch is outstanding; yield before requesting the next.
          timer = setTimeout(() => { if (alive) worker?.postMessage({ type: 'ack', requestId }); }, 0);
        } catch { fallback('安全排版失败，已改用原文阅读。'); }
      };
      worker.postMessage({ type: 'start', requestId, source });
    } catch { fallback('排版组件不可用，已改用原文阅读。'); }
    return () => { alive = false; clearTimeout(timer); };
  }, [source, documentKey]);

  useEffect(() => {
    if (active) onTocRef.current(raw ? [] : current.toc);
    onRetentionRef.current?.(raw
      ? { blocks: 1, nodes: 1, htmlChars: source.length }
      : { blocks: current.blocks.length, nodes: current.nodes, htmlChars: current.htmlChars });
  }, [active, raw, current.toc, current.blocks.length, current.nodes, current.htmlChars, source.length]);
  useEffect(() => () => { onRetentionRef.current?.(null); }, []);
  const anchorSignature = current.toc.map(item => `${item.id}|${item.text}`).join('\u0000');
  const decorated = useMemo(() => new Map<string, string>(), [documentKey, source, links, anchorSignature]);
  const blocks = useMemo(() => current.blocks.map(html => {
    if (!html.includes('[[')) return html;
    const cached = decorated.get(html);
    if (cached !== undefined) return cached;
    const holder = document.createElement('div'); holder.innerHTML = html;
    decorateLinks(holder, links ?? [], { anchors: current.toc });
    const rendered = holder.innerHTML;
    decorated.set(html, rendered);
    return rendered;
  }), [current.blocks, decorated, links, anchorSignature]);
  const imageCache = useMemo(() => new Map<string, Promise<string | null>>(), [documentKey, source, resolveImage]);
  useEffect(() => {
    if (raw) return;
    let active = true;
    const images = Array.from(root.current?.querySelectorAll<HTMLImageElement>('img[data-md-source]:not([src])') ?? []);
    const show = async (image: HTMLImageElement) => {
      const source = image.dataset.mdSource ?? '';
      const fail = () => {
        if (!root.current?.contains(image)) return;
        const placeholder = document.createElement('span'); placeholder.className = 'kb-md-image-failure'; placeholder.setAttribute('role', 'status');
        placeholder.textContent = `图片暂不可读取 · ${image.alt ? image.alt + ' · ' : ''}${source}`; image.replaceWith(placeholder);
      };
      try {
        let pending = imageCache.get(source);
        if (!pending && imageCache.size < 16) {
          pending = Promise.resolve().then(async () => {
            const direct = safeMarkdownDataImage(source);
            if (direct) return direct;
            if (!resolveImage || !source || /^(?:[a-z][a-z\d+.-]*:|[\\/])/i.test(source)) return null;
            return resolveImage(source);
          }).then(src => src && src.length <= 3 * 1024 * 1024 ? src : null).catch(() => null);
          imageCache.set(source, pending);
        }
        const src = await pending;
        if (!root.current?.contains(image)) return;
        if (!src || !safeMarkdownDataImage(src)) { fail(); return; }
        image.onerror = fail; image.src = src; image.classList.add('kb-md-inline-image');
      } catch { fail(); }
    };
    // Bound IPC concurrency even for an image-heavy document.
    let next = 0;
    const run = async () => { while (active && next < images.length) await show(images[next++]); };
    void Promise.all(Array.from({ length: Math.min(4, images.length) }, run));
    return () => { active = false; };
  }, [blocks, imageCache, raw, resolveImage]);
  useEffect(() => {
    if (raw || !root.current) return;
    let cancelled = false;
    void import('./markdownEnhancements')
      .then(({ enhanceMarkdownRoot, markdownTheme }) => enhanceMarkdownRoot(root.current!, markdownTheme(), () => cancelled))
      .catch(() => {});
    return () => { cancelled = true; };
  }, [blocks, raw, themeTick]);
  const coverage = raw
    ? `完整原文已加载 · ${source.length} 个 UTF-16 字符 · 已到文件末尾`
    : current.done ? `全文已加载 · ${current.toc.length} 个章节` : `正在后台解析正文… 已显示 ${current.blocks.length} 个段组；全文尚未加载完成。`;
  const flashCopied = (button: HTMLElement) => {
    const previous = button.textContent;
    button.textContent = '已复制';
    window.setTimeout(() => { if (button.isConnected) button.textContent = previous; }, 1400);
  };
  return <div className="cr084-markdown" ref={root} data-design-version="UI-CR112-v2" data-document-key={documentKey} data-reading-mode={raw ? 'source' : 'reading'}>
    {(current.fallback || current.limited) && <div className="cr084-markdown-notice" role="status">
      <span>{current.fallback || '个别内容无法排版，已在原位置保留原文；其它正文仍按排版阅读。'}</span>
      <button type="button" onClick={() => setView('source')}>查看完整原文</button>
    </div>}
    {(!compact || raw) && <div className="cr084-markdown-tools" role="group" aria-label="正文阅读方式">
      <button type="button" className="btn sm" disabled={!!current.fallback} aria-pressed={!raw} onClick={() => setView('reading')}>阅读</button>
      <button type="button" className="btn sm" aria-pressed={raw} onClick={() => setView('source')}>原文</button>
    </div>}
    {raw ? <pre className="cr084-markdown-source" data-source-start={0} data-source-end={source.length} data-source-eof="true">{source}</pre>
      : <article className="kb-content kw-markdown kp-markdown" aria-busy={!current.done} onKeyDown={event => {
        if (event.key === 'Enter' && (event.target as Element).matches('a[role="link"]')) {
          event.preventDefault(); (event.target as HTMLElement).click();
        }
      }} onClick={event => {
        const target = event.target as Element;
        const action = target.closest<HTMLElement>('[data-md-diagram-mode],[data-md-diagram-zoom],[data-md-diagram-copy],[data-md-code-copy],[data-md-fm-toggle]');
        if (action) {
          event.preventDefault();
          const card = action.closest<HTMLElement>('[data-md-diagram="mermaid"]');
          if (action.hasAttribute('data-md-diagram-mode') && card) {
            const showCode = action.getAttribute('data-md-diagram-mode') === 'code';
            const stage = card.querySelector<HTMLElement>('[data-md-diagram-stage]');
            const sourceBox = card.querySelector<HTMLElement>('[data-md-diagram-source]');
            const failed = card.getAttribute('data-md-diagram-state') === 'error';
            if (stage && sourceBox) { stage.hidden = showCode || failed; sourceBox.hidden = !(showCode || failed); }
            card.querySelectorAll<HTMLElement>('[data-md-diagram-mode]').forEach(button => button.setAttribute('aria-selected', String(button === action)));
            return;
          }
          if (action.hasAttribute('data-md-diagram-zoom') && card) {
            const svg = card.querySelector<SVGSVGElement>('[data-md-diagram-stage] svg');
            if (svg) { setZoomScale(1); setZoom({ title: `${card.getAttribute('data-md-diagram-label') ?? 'Mermaid 图'} · Mermaid`, svg: svg.outerHTML }); }
            return;
          }
          if (action.hasAttribute('data-md-diagram-copy') && card) {
            const code = card.querySelector<HTMLElement>('[data-md-diagram-source]')?.textContent ?? '';
            void navigator.clipboard?.writeText(code).catch(() => {});
            flashCopied(action);
            return;
          }
          if (action.hasAttribute('data-md-code-copy')) {
            const code = action.closest<HTMLElement>('[data-md-code]')?.querySelector<HTMLElement>('code')?.textContent ?? '';
            void navigator.clipboard?.writeText(code).catch(() => {});
            flashCopied(action);
            return;
          }
          if (action.hasAttribute('data-md-fm-toggle')) {
            const expanded = action.getAttribute('aria-expanded') === 'true';
            action.setAttribute('aria-expanded', String(!expanded));
            if (!action.dataset.label) action.dataset.label = action.textContent ?? '';
            action.textContent = expanded ? (action.dataset.label ?? '展开全部') : '收起属性';
            action.closest<HTMLElement>('[data-md-frontmatter]')?.querySelectorAll<HTMLElement>('.kb-md-fm-extra').forEach(row => { row.hidden = expanded; });
            return;
          }
        }
        const fileLink = target.closest<HTMLAnchorElement>('a[data-md-href]');
        if (fileLink) {
          event.preventDefault();
          onLinkClickRef.current?.({ syntax: 'markdown', name: fileLink.dataset.mdHref ?? '', heading: null, state: 'unresolved', targetPath: null, targetNoteId: null });
          return;
        }
        const wikilink = target.closest<HTMLAnchorElement>('a.kw-link');
        if (wikilink) {
          event.preventDefault();
          onLinkClickRef.current?.({ name: wikilink.dataset.name ?? '', heading: wikilink.dataset.heading ?? null, state: wikilink.dataset.state ?? 'unresolved', targetPath: wikilink.dataset.targetPath ?? null, targetNoteId: wikilink.dataset.targetNoteId ?? null });
          return;
        }
        const anchor = (event.target as Element).closest<HTMLAnchorElement>('a[href]'); if (!anchor) return;
        event.preventDefault(); const href = anchor.getAttribute('href'); if (!href?.startsWith('#')) return;
        try {
          onLocalNavigation?.();
          findDocumentAnchor(event.currentTarget, decodeURIComponent(href.slice(1)))?.scrollIntoView({ block: 'start' });
        } catch { /* Invalid fragment remains inert. */ }
      }}>
        {blocks.map((html, n) => <div className="kp-markdown-block" key={`${documentKey}:${n}`} dangerouslySetInnerHTML={{ __html: html }} />)}
        {current.done && current.blocks.length === 0 && <p className="muted">空文档</p>}
      </article>}
    {(!compact || raw || !current.done) && <div className="cr084-markdown-coverage" role="status" aria-live="polite">{coverage}</div>}
    {zoom && <div className="kb-md-zoom-backdrop" role="dialog" aria-modal="true" aria-label={zoom.title} onClick={event => { if (event.target === event.currentTarget) setZoom(null); }}>
      <div className="kb-md-zoom-modal">
        <div className="kb-md-zoom-head">
          <span className="kb-md-zoom-title">{zoom.title}</span><span className="spacer" />
          {[0.75, 1, 1.35].map(scale => <button type="button" className="btn sm" key={scale} aria-pressed={zoomScale === scale} onClick={() => setZoomScale(scale)}>{Math.round(scale * 100)}%</button>)}
          <button type="button" className="icon-btn" aria-label="关闭" title="关闭" onClick={() => setZoom(null)}>✕</button>
        </div>
        <div className="kb-md-zoom-body"><div className="kb-md-zoom-canvas" style={{ transform: `scale(${zoomScale})`, transformOrigin: 'top center' }} dangerouslySetInnerHTML={{ __html: zoom.svg }} /></div>
      </div>
    </div>}
  </div>;
});
