import { useEffect, useLayoutEffect, useRef, useState, useCallback, useMemo } from 'react';
import { getDocument, GlobalWorkerOptions, PDFDataRangeTransport, TextLayer, type PDFDocumentProxy, type RenderTask } from 'pdfjs-dist';
import workerUrl from 'pdfjs-dist/build/pdf.worker.min.mjs?url';
import { kbPreviewOpen, kbPreviewRead, kbPreviewClose, type KnowledgePreview } from '@/api/knowledge-preview';
import type { KnowledgeFileInfo } from '@/api';
import { OfficeConverterCard } from './OfficeConverterCard';
import './document-preview.css';

GlobalWorkerOptions.workerSrc = workerUrl;
const RANGE_SIZE = 64 * 1024;
const MAX_PDF_BYTES = 512 * 1024 * 1024;
export interface PreviewOutlineEntry { id: string; title: string; depth: number; page: number; fraction: number; }
export type PreviewOutlineStatus = 'loading' | 'ready' | 'empty' | 'error';
export interface PreviewNavigation {
  noteId: string; pages: number; page: number; outline: PreviewOutlineEntry[];
  outlineStatus: PreviewOutlineStatus; activeOutlineId: string | null;
}
export function isPagedDocument(info: KnowledgeFileInfo | undefined): boolean {
  return !!info && /\.(pdf|docx?|dot|rtf|pptx?|pps|pot|xlsx?)$/i.test(info.relativeUri);
}
function bytesOf(value: string): Uint8Array {
  const text = atob(value); return Uint8Array.from(text, char => char.charCodeAt(0));
}
function previewLabel(info: KnowledgeFileInfo) {
  const ext = info.relativeUri.split('.').pop()?.toLowerCase() ?? '';
  return ext === 'pdf' ? 'PDF 原件' : /^xls/.test(ext) ? 'Excel · 打印页预览' : /^(ppt|pps|pot)/.test(ext) ? 'PPT · 转换预览' : 'Word · 转换预览';
}
function slideDeck(info: KnowledgeFileInfo) { return /\.(pptx?|pps|pot)$/i.test(info.relativeUri); }
function genericSlideTitle(title: string) { return /^(?:slide|幻灯片|第?\s*\d+\s*页?)\s*\d*$/i.test(title.replace(/\s+/g, ' ').trim()); }
async function inferredSlideTitle(pdf: PDFDocumentProxy, pageNumber: number): Promise<string | null> {
  const page = await pdf.getPage(pageNumber);
  const content = await page.getTextContent();
  const viewport = page.getViewport({ scale: 1 });
  const lines = new Map<number, { x: number; size: number; text: string }[]>();
  const sizes: number[] = [];
  for (const item of content.items) {
    if (!('str' in item) || !item.str) continue;
    const transform = item.transform;
    const size = Math.hypot(transform[0], transform[1]);
    const y = viewport.convertToViewportPoint(transform[4], transform[5])[1];
    if (!Number.isFinite(size) || !Number.isFinite(y)) continue;
    if (item.str.trim()) sizes.push(size);
    const key = Math.round(y / 3) * 3;
    const line = lines.get(key) ?? [];
    line.push({ x: transform[4], size, text: item.str }); lines.set(key, line);
  }
  if (!sizes.length) return null;
  const median = [...sizes].sort((a, b) => a - b)[Math.floor(sizes.length / 2)];
  const candidates = [...lines.entries()].map(([y, parts]) => {
    parts.sort((a, b) => a.x - b.x);
    return { y, size: Math.max(...parts.map(part => part.size)), text: parts.map(part => part.text).join('').replace(/\s+/g, ' ').trim() };
  }).filter(line => line.y < viewport.height * .62 && line.size >= Math.max(14, median * 1.35) && line.text.length >= 2 && line.text.length <= 160 && !genericSlideTitle(line.text));
  candidates.sort((a, b) => b.size - a.size || a.y - b.y);
  return candidates[0]?.text || null;
}
async function destination(pdf: PDFDocumentProxy, raw: string | unknown[] | null): Promise<{ page: number; fraction: number } | null> {
  try {
    const dest = typeof raw === 'string' ? await pdf.getDestination(raw) : raw;
    if (!Array.isArray(dest) || dest.length < 2) return null;
    const page = typeof dest[0] === 'number' ? dest[0] + 1 : await pdf.getPageIndex(dest[0]) + 1;
    if (!Number.isSafeInteger(page) || page < 1 || page > pdf.numPages) return null;
    const mode = typeof dest[1] === 'object' && dest[1] && 'name' in dest[1] ? String((dest[1] as { name: unknown }).name) : '';
    const y = mode === 'XYZ' ? dest[3] : mode === 'FitH' || mode === 'FitBH' ? dest[2] : mode === 'FitR' ? dest[5] : null;
    let fraction = 0;
    if (typeof y === 'number' && Number.isFinite(y)) {
      const viewport = (await pdf.getPage(page)).getViewport({ scale: 1 });
      fraction = Math.max(0, Math.min(1, viewport.convertToViewportPoint(0, y)[1] / Math.max(1, viewport.height)));
    }
    return { page, fraction };
  } catch { return null; }
}
async function readPdfOutline(pdf: PDFDocumentProxy, info: KnowledgeFileInfo, cancelled: () => boolean): Promise<PreviewOutlineEntry[]> {
  const slide = slideDeck(info);
  const raw = await pdf.getOutline();
  const outline: PreviewOutlineEntry[] = [];
  const pending: { id: string; title: string; depth: number; dest: string | unknown[] | null }[] = [];
  let visited = 0;
  const visit = (items: Awaited<ReturnType<PDFDocumentProxy['getOutline']>>, depth: number, prefix: string) => {
    visited += items.length;
    if (depth > 12 || visited > 1200) throw new Error('PDF outline exceeds the safe limit');
    items.forEach((item, index) => {
      const id = `${prefix}${index}`;
      if (item.title.trim()) pending.push({ id, title: item.title.trim(), depth, dest: item.dest });
      if (item.items?.length) visit(item.items, depth + 1, `${id}.`);
    });
  };
  visit(raw ?? [], 0, 'outline-');
  if (pending.length > 1200) throw new Error('PDF outline exceeds the safe limit');
  if (slide && !pending.length) {
    if (pdf.numPages > 240) return [];
    for (let page = 1; page <= pdf.numPages; page++) {
      if (cancelled()) return [];
      const title = await inferredSlideTitle(pdf, page);
      if (title) outline.push({ id: `slide-${page}`, title, depth: 0, page, fraction: 0 });
    }
    return outline;
  }
  for (const item of pending) {
    if (cancelled()) return [];
    let title = item.title;
    const target = await destination(pdf, item.dest);
    if (!target) continue;
    if (slide && genericSlideTitle(title)) title = await inferredSlideTitle(pdf, target.page) ?? '';
    if (!title) continue;
    outline.push({ id: item.id, title, depth: item.depth, ...target });
  }
  return outline;
}
export function previewFailure(error: unknown): { title: string; message: string; retry: boolean; download: boolean } {
  const raw = error instanceof Error ? error.message : String(error);
  if (/PASSWORD|PasswordException|password/i.test(raw)) return { title: '文件已加密', message: '当前不支持打开加密文件，可下载原件后使用本机应用查看。', retry: false, download: true };
  if (/CONVERTER_UNAVAILABLE/.test(raw)) return { title: '本机转换组件不可用', message: '未找到本机 Office 转换组件。组件就绪后可重试，也可下载原件。', retry: true, download: true };
  if (/SOURCE_CHANGED|SOURCE_INVALID|STALE/.test(raw)) return { title: '原件已变化或源不可用', message: '当前页面不再代表原件，请检查知识库源后重新读取。', retry: true, download: true };
  if (/MISSING|不存在/.test(raw)) return { title: '原件不存在', message: '文件可能已移动或删除，请刷新目录后重新选择。', retry: false, download: false };
  if (/ACCESS_DENIED|不可读取|权限|被占用/.test(raw)) return { title: '没有本机读取权限或文件被占用', message: '恢复本机文件读取权限或关闭占用程序后重试。', retry: true, download: false };
  if (/CANCELLED/.test(raw)) return { title: '已取消预览', message: '原件未改变，可重新开始。', retry: true, download: true };
  if (/UNSUPPORTED|FORMAT_UNSUPPORTED|TOO_LARGE/.test(raw)) return { title: '此文件暂不支持预览', message: raw.replace(/^[A-Z_]+:\s*/, ''), retry: false, download: true };
  return { title: /TIMEOUT/.test(raw) ? '预览超时' : '预览生成失败', message: /TIMEOUT/.test(raw) ? '本机转换或页面读取超时，原件未改变，可重试。' : `文件损坏或无法解析。${raw.replace(/^[A-Z_]+:\s*/, '').slice(0, 240)}`, retry: true, download: true };
}

/** UI-CR048-KB-v7: continuous pages, bounded canvas window and IPC range reads. */
export function PagedDocumentPreview({ libraryId, info, visible, exporting, onExport, onNavigation, requestedPage, onRefreshDirectory, onOpenPlugins }: {
  libraryId: string; info: KnowledgeFileInfo; visible: boolean; exporting?: boolean; onExport: () => void;
  onNavigation: (state: PreviewNavigation | null) => void; requestedPage?: { page: number; fraction?: number; itemId?: string };
  onRefreshDirectory: () => void;
  onOpenPlugins?: () => void;
}) {
  const [phase, setPhase] = useState<'loading' | 'converting' | 'ready' | 'failed'>('loading');
  const [error, setError] = useState('');
  const [page, setPage] = useState(1); const [pages, setPages] = useState(0);
  const [outline, setOutline] = useState<{ status: PreviewOutlineStatus; entries: PreviewOutlineEntry[] }>({ status: 'loading', entries: [] });
  const [activeOutlineId, setActiveOutlineId] = useState<string | null>(null);
  const [zoom, setZoom] = useState('fit');
  const [generation, setGeneration] = useState(0); const [width, setWidth] = useState(760);
  const [windowPages, setWindowPages] = useState({ first: 1, last: 2 });
  const [sizes, setSizes] = useState<Record<number, PageSize>>({});
  const documentRef = useRef<PDFDocumentProxy | null>(null);
  const listRef = useRef<HTMLDivElement>(null);
  const outlineAnchor = useRef<{ page: number; fraction?: number; itemId?: string } | null>(null);
  const zoomAnchor = useRef<{ page: number; fraction: number } | null>(null);
  const stageRef = useRef<HTMLDivElement>(null); const requestRef = useRef('');
  const navRef = useRef(onNavigation); navRef.current = onNavigation;
  const label = previewLabel(info);
  const cancel = useCallback(() => {
    const request = requestRef.current; requestRef.current = '';
    if (request) void kbPreviewClose(libraryId, request).catch(() => undefined);
    documentRef.current = null; setPhase('failed'); setError('CANCELLED'); setOutline({ status: 'error', entries: [] }); navRef.current(null);
  }, [libraryId]);

  useEffect(() => {
    navRef.current(null); outlineAnchor.current = null; setPages(0); setPage(1); setActiveOutlineId(null); setOutline({ status: 'loading', entries: [] }); setWindowPages({ first: 1, last: 2 }); setSizes({}); setError('');
    if (!visible) return;
    let alive = true; let range: PDFDataRangeTransport | undefined;
    let loading: ReturnType<typeof getDocument> | undefined;
    const requestId = crypto.randomUUID(); requestRef.current = requestId;
    const fail = (reason: unknown) => {
      if (!alive || requestRef.current !== requestId) return;
      alive = false; range?.abort(); documentRef.current = null;
      setError(reason instanceof Error ? reason.message : String(reason)); setPhase('failed');
      setOutline({ status: 'error', entries: [] }); navRef.current(null); void loading?.destroy().catch(() => undefined);
      void kbPreviewClose(libraryId, requestId).catch(() => undefined);
    };
    setPhase(/\.pdf$/i.test(info.relativeUri) ? 'loading' : 'converting');
    void (async () => {
      const preview: KnowledgePreview = await kbPreviewOpen(libraryId, info.noteId, requestId);
      if (!alive || requestRef.current !== requestId) { await kbPreviewClose(libraryId, requestId); return; }
      const size = Number(preview.sizeBytes);
      if (!Number.isSafeInteger(size) || size <= 0 || size > MAX_PDF_BYTES) throw new Error('TOO_LARGE: PDF 预览大小无效或超过512 MiB');
      const read = async (begin: number, length: number) => {
        const response = await kbPreviewRead(libraryId, preview.previewId, preview.sourceRevision, begin, length);
        const bytes = bytesOf(response.base64);
        if (response.offset !== String(begin) || bytes.length !== length) throw new Error('SOURCE_CHANGED: 预览字节范围不完整');
        return bytes;
      };
      const initial = await read(0, Math.min(RANGE_SIZE, size));
      if (!alive || requestRef.current !== requestId) return;
      class RangeTransport extends PDFDataRangeTransport {
        stopped = false;
        constructor() { super(size, initial, true); }
        requestDataRange(begin: number, end: number) {
          // PDF.js resolves one requested range from one callback and marks the
          // range reader complete on that callback. Keep each IPC response
          // bounded, then return the assembled range exactly once.
          void (async () => {
            const chunks: Uint8Array[] = []; let total = 0;
            for (let from = begin; from < end && alive && !this.stopped; from += RANGE_SIZE) {
              const bytes = await read(from, Math.min(RANGE_SIZE, end - from));
              chunks.push(bytes); total += bytes.length;
            }
            if (!alive || this.stopped || requestRef.current !== requestId) return;
            const assembled = new Uint8Array(total); let offset = 0;
            for (const bytes of chunks) { assembled.set(bytes, offset); offset += bytes.length; }
            this.onDataRange(begin, assembled);
          })().catch(fail);
        }
        abort() { this.stopped = true; }
      }
      range = new RangeTransport();
      loading = getDocument({ range, rangeChunkSize: RANGE_SIZE, disableAutoFetch: true, disableStream: true,
        isEvalSupported: false, enableXfa: false, useSystemFonts: true, cMapUrl: new URL('knowledge-pdf/cmaps/', document.baseURI).href,
        cMapPacked: true, standardFontDataUrl: new URL('knowledge-pdf/standard_fonts/', document.baseURI).href,
      });
      loading.onPassword = () => fail(new Error('PASSWORD_REQUIRED'));
      const pdf = await loading.promise;
      if (!alive || requestRef.current !== requestId) { await pdf.destroy(); return; }
      if (!pdf.numPages || pdf.numPages > 10000) throw new Error('TOO_LARGE: 页数为空或超过10000页');
      documentRef.current = pdf; setPages(pdf.numPages); setPhase('ready');
      void readPdfOutline(pdf, info, () => !alive || requestRef.current !== requestId).then(entries => {
        if (!alive || requestRef.current !== requestId) return;
        setOutline({ status: entries.length ? 'ready' : 'empty', entries });
      }).catch(() => {
        if (!alive || requestRef.current !== requestId) return;
        setOutline({ status: 'error', entries: [] });
      });
    })().catch(fail);
    return () => {
      alive = false; range?.abort(); documentRef.current = null;
      if (requestRef.current === requestId) requestRef.current = '';
      void loading?.destroy().catch(() => undefined);
      void kbPreviewClose(libraryId, requestId).catch(() => undefined); navRef.current(null);
    };
  }, [libraryId, info.noteId, info.relativeUri, visible, generation]);
  useEffect(() => {
    if (phase === 'ready') navRef.current({ noteId: info.noteId, pages, page, outline: outline.entries, outlineStatus: outline.status, activeOutlineId });
    if (phase === 'failed') navRef.current({ noteId: info.noteId, pages: 0, page: 0, outline: [], outlineStatus: 'error', activeOutlineId: null });
  }, [phase, page, pages, info.noteId, outline, activeOutlineId]);
  const scalePage = useCallback((native: PageSize) => {
    const scale = zoom === 'fit' ? Math.min(760, width) / native.width : Number(zoom) / 100;
    return { width: native.width * scale, height: native.height * scale, scale };
  }, [width, zoom]);
  const scrollState = useCallback(() => {
    const stage = stageRef.current, list = listRef.current;
    if (!stage || !list || !pages) return;
    const origin = stage.getBoundingClientRect().top;
    const at = (point: number) => {
      let lo = 0, hi = pages - 1;
      while (lo < hi) {
        const mid = (lo + hi) >>> 1;
        if (list.children[mid].getBoundingClientRect().bottom < origin + point) lo = mid + 1; else hi = mid;
      }
      return lo + 1;
    };
    const first = at(0), last = at(stage.clientHeight);
    setPage(at(stage.clientHeight * 0.4));
    if (outline.entries.length) {
      const threshold = origin + Math.min(120, stage.clientHeight * .4);
      let furthest = -Infinity;
      let active: string | null = null;
      for (const entry of outline.entries) {
        const slot = list.children[entry.page - 1] as HTMLElement | undefined;
        const paper = slot?.querySelector('.kp-pdf-page');
        if (paper) {
          const position = paper.getBoundingClientRect().top + paper.getBoundingClientRect().height * entry.fraction;
          if (position <= threshold && position >= furthest) { active = entry.id; furthest = position; }
        }
      }
      if (!active) active = outline.entries[0].id;
      active = outlineAnchor.current?.itemId ?? active;
      setActiveOutlineId(previous => previous === active ? previous : active);
    }
    // Only render a few pages near the viewport; distant shells retain page positions.
    const lead = Math.max(1, first - 1), tail = Math.min(pages, first + 5, last + 1);
    setWindowPages(prior => prior.first === lead && prior.last === tail ? prior : { first: lead, last: tail });
  }, [pages, outline]);
  const jump = useCallback((number: number, fraction = 0) => {
    const stage = stageRef.current, slot = listRef.current?.children[number - 1];
    if (!stage || !slot) return;
    const rect = (slot.querySelector('.kp-pdf-page') ?? slot).getBoundingClientRect();
    stage.scrollTop += rect.top - stage.getBoundingClientRect().top + rect.height * fraction - 12;
    scrollState();
  }, [scrollState]);
  useLayoutEffect(() => { if (phase === 'ready' && requestedPage) { outlineAnchor.current = requestedPage; jump(requestedPage.page, requestedPage.fraction); } }, [phase, requestedPage, jump]);
  useLayoutEffect(() => {
    if (zoomAnchor.current) { const anchor = zoomAnchor.current; zoomAnchor.current = null; jump(anchor.page, anchor.fraction); }
    else if (outlineAnchor.current) jump(outlineAnchor.current.page, outlineAnchor.current.fraction);
    else scrollState();
  }, [phase, zoom, width, sizes, jump, scrollState]);
  useEffect(() => {
    const stage = stageRef.current; if (!stage) return;
    const observer = new ResizeObserver(() => {
      const style = getComputedStyle(stage);
      setWidth(Math.max(180, stage.clientWidth - parseFloat(style.paddingLeft) - parseFloat(style.paddingRight)));
      scrollState();
    });
    observer.observe(stage); return () => observer.disconnect();
  }, [phase, scrollState]);
  const rememberSize = useCallback((number: number, size: PageSize) => setSizes(previous => previous[number]?.width === size.width && previous[number]?.height === size.height ? previous : { ...previous, [number]: size }), []);
  const numPages = useMemo(() => Array.from({ length: pages }, (_, i) => i + 1), [pages]);
  const changeZoom = (value: string) => {
    outlineAnchor.current = null;
    const stage = stageRef.current, slot = listRef.current?.children[page - 1];
    if (stage && slot) { const rect = slot.getBoundingClientRect(); zoomAnchor.current = { page, fraction: (stage.getBoundingClientRect().top - rect.top) / Math.max(1, rect.height) }; }
    setZoom(value);
  };
  const failure = previewFailure(error);
  const converterMissing = phase === 'failed' && /CONVERTER_UNAVAILABLE/.test(error);
  const manualScroll = () => { outlineAnchor.current = null; };
  return <div className="kp-paged-document" data-design-version="UI-CR048-KB-v8" data-note-id={info.noteId}>
    {phase === 'ready' && <div className="kp-preview-toolbar"><span>第 {page} / {pages} 页 · 连续阅读</span><select aria-label="缩放" value={zoom} onChange={event => changeZoom(event.target.value)}><option value="fit">适合宽度</option><option value="100">100%</option><option value="125">125%</option></select>{label.startsWith('Excel') && <span className="caption">按原件打印范围</span>}</div>}
    <div className="kp-preview-stage" ref={stageRef} tabIndex={0} onScroll={scrollState} onWheel={manualScroll} onTouchStart={manualScroll} onPointerDown={manualScroll} onKeyDown={event => { if (['ArrowDown', 'ArrowUp', 'PageDown', 'PageUp', 'Home', 'End', ' '].includes(event.key)) manualScroll(); }} aria-label="文档连续阅读区" aria-busy={phase === 'loading' || phase === 'converting'}>
      {converterMissing ? <OfficeConverterCard fileName={info.title} exporting={exporting} onRetry={() => setGeneration(value => value + 1)} onExport={onExport} onRefreshDirectory={onRefreshDirectory} onOpenPlugins={onOpenPlugins} /> : phase === 'ready' && documentRef.current ? <div className="kp-continuous-pages" ref={listRef}>
        {numPages.map(number => {
          const size = scalePage(sizes[number] ?? sizes[1] ?? { width: 595, height: 842 });
          return <section className="kp-page-slot" key={number} data-page={number} aria-label={`第 ${number} 页`}>
            <div className="kp-pdf-page" style={{ width: size.width, height: size.height }}>
              {number >= windowPages.first && number <= windowPages.last && <ContinuousPage pdf={documentRef.current!} page={number} scalePage={scalePage} onSize={rememberSize} />}
            </div><div className="kp-page-number">第 {number} 页</div>
          </section>;
        })}
      </div> : <section className="kp-preview-state" role={phase === 'failed' ? 'alert' : 'status'}><h2>{phase === 'converting' ? '正在准备转换预览' : phase === 'loading' ? '正在读取原件' : failure.title}</h2><p>{phase === 'converting' ? '本机正在处理文档，当前总页数未知。' : phase === 'loading' ? '正在核对文件版本并读取页面…' : failure.message}</p>{phase !== 'failed' ? <button className="btn" onClick={cancel}>取消</button> : <>{failure.retry && <button className="btn" onClick={() => setGeneration(value => value + 1)}>重试</button>}{failure.download && <button className="btn" disabled={exporting} onClick={onExport}>下载原件</button>}{!failure.download && <button className="btn" onClick={onRefreshDirectory}>刷新目录</button>}</>}</section>}
    </div>
  </div>;
}

type PageSize = { width: number; height: number };
function ContinuousPage({ pdf, page, scalePage, onSize }: { pdf: PDFDocumentProxy; page: number; scalePage: (size: PageSize) => PageSize & { scale: number }; onSize: (page: number, size: PageSize) => void }) {
  const canvas = useRef<HTMLCanvasElement>(null), text = useRef<HTMLDivElement>(null);
  const [state, setState] = useState<'loading' | 'ready' | 'error'>('loading');
  const [retry, setRetry] = useState(0);
  useEffect(() => {
    const element = canvas.current, layer = text.current;
    if (!element || !layer) return;
    let alive = true;
    let paint: RenderTask | undefined, textLayer: TextLayer | undefined;
    setState('loading'); layer.replaceChildren();
    void (async () => {
      const data = await pdf.getPage(page); if (!alive) return;
      const native = data.getViewport({ scale: 1 });
      onSize(page, { width: native.width, height: native.height });
      const size = scalePage(native), viewport = data.getViewport({ scale: size.scale });
      const area = viewport.width * viewport.height;
      if (!Number.isFinite(area) || area <= 0 || area > 24_000_000) throw new Error('单页尺寸过大');
      const ratio = Math.min(window.devicePixelRatio || 1, 2, Math.sqrt(8_000_000 / area));
      element.width = Math.max(1, Math.floor(viewport.width * ratio)); element.height = Math.max(1, Math.floor(viewport.height * ratio));
      element.style.width = `${viewport.width}px`; element.style.height = `${viewport.height}px`;
      layer.style.setProperty('--scale-factor', String(size.scale));
      layer.style.setProperty('--total-scale-factor', String(size.scale));
      const context = element.getContext('2d'); if (!context) throw new Error('无法绘制页面');
      paint = data.render({ canvasContext: context, viewport, transform: ratio === 1 ? undefined : [ratio, 0, 0, ratio, 0, 0] });
      await paint.promise; if (!alive) return;
      const textContentSource = await data.getTextContent(); if (!alive) return;
      textLayer = new TextLayer({ textContentSource, container: layer, viewport });
      await textLayer.render(); if (alive) setState('ready');
    })().catch(() => { if (alive) setState('error'); });
    return () => { alive = false; paint?.cancel(); textLayer?.cancel(); element.width = 0; element.height = 0; };
  }, [pdf, page, scalePage, onSize, retry]);
  return <><canvas ref={canvas} aria-label={`第 ${page} 页内容`} style={{ visibility: state === 'ready' ? 'visible' : 'hidden' }} /><div ref={text} className="textLayer" />{state === 'loading' && <div className="kp-page-loading" role="status">正在读取第 {page} 页…</div>}{state === 'error' && <div className="kp-page-loading" role="alert">第 {page} 页暂时无法显示 <button className="btn sm" onClick={() => setRetry(value => value + 1)}>重试</button></div>}</>;
}
