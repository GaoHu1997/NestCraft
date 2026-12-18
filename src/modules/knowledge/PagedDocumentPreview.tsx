import { useEffect, useLayoutEffect, useRef, useState, useCallback, useMemo } from 'react';
import { getDocument, GlobalWorkerOptions, PDFDataRangeTransport, TextLayer, type PDFDocumentProxy, type RenderTask } from 'pdfjs-dist';
import workerUrl from 'pdfjs-dist/build/pdf.worker.min.mjs?url';
import { kbPreviewOpen, kbPreviewRead, kbPreviewClose, type KnowledgePreview } from '@/api/knowledge-preview';
import type { KnowledgeFileInfo } from '@/api';

import './document-preview.css';
import { DocumentOpenWait } from './DocumentOpenWait';

GlobalWorkerOptions.workerSrc = workerUrl;
const RANGE_SIZE = 256 * 1024;
const MAX_PDF_BYTES = 512 * 1024 * 1024;
export interface PreviewOutlineEntry { id: string; title: string; depth: number; page: number; fraction: number; }
export type PreviewOutlineStatus = 'loading' | 'ready' | 'empty' | 'error';
export interface PreviewNavigation {
  noteId: string; pages: number; page: number; outline: PreviewOutlineEntry[];
  outlineStatus: PreviewOutlineStatus; activeOutlineId: string | null;
}
export function isPagedDocument(info: KnowledgeFileInfo | undefined): boolean {
  return !!info && /\.pdf$/i.test(info.relativeUri);
}
function bytesOf(value: string): Uint8Array {
  const text = atob(value); return Uint8Array.from(text, char => char.charCodeAt(0));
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
async function readPdfOutline(pdf: PDFDocumentProxy, cancelled: () => boolean): Promise<PreviewOutlineEntry[]> {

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

  // CR-165：按 16 路并发分批解析 PDF 书签页码，替代最高 1200 次串行 getDestination/getPageIndex 等待。
  const BATCH = 16;
  for (let offset = 0; offset < pending.length; offset += BATCH) {
    if (cancelled()) return [];
    const slice = pending.slice(offset, offset + BATCH);
    const resolved = await Promise.all(slice.map(async item => {
      if (!item.title) return null;
      const target = await destination(pdf, item.dest);
      return target ? { id: item.id, title: item.title, depth: item.depth, ...target } : null;
    }));
    for (const entry of resolved) {
      if (entry) outline.push(entry);
    }
  }
  return outline;
}
export function previewFailure(error: unknown): { title: string; message: string; retry: boolean; download: boolean } {
  const raw = error instanceof Error ? error.message : String(error);
  if (/PASSWORD|PasswordException|password/i.test(raw)) return { title: '文件已加密', message: '当前不支持打开加密文件，可下载原件后使用本机应用查看。', retry: false, download: true };
  if (/SOURCE_CHANGED|SOURCE_INVALID|STALE/.test(raw)) return { title: '原件已变化或源不可用', message: '当前页面不再代表原件，请检查知识库源后重新读取。', retry: true, download: true };
  if (/MISSING|不存在/.test(raw)) return { title: '原件不存在', message: '文件可能已移动或删除，请刷新目录后重新选择。', retry: false, download: false };
  if (/ACCESS_DENIED|不可读取|权限|被占用/.test(raw)) return { title: '没有本机读取权限或文件被占用', message: '恢复本机文件读取权限或关闭占用程序后重试。', retry: true, download: false };
  if (/InvalidPDFException|Invalid PDF|CORRUPT|EMPTY_FILE/.test(raw)) return { title: 'PDF 无法解析', message: `原件保留。${raw.replace(/^[A-Z_]+:\s*/, '').slice(0, 240)}`, retry: true, download: true };
  if (/CANCELLED/.test(raw)) return { title: '已取消预览', message: '原件未改变，可重新开始。', retry: true, download: true };
  if (/UNSUPPORTED|FORMAT_UNSUPPORTED|TOO_LARGE/.test(raw)) return { title: '此文件暂不支持预览', message: raw.replace(/^[A-Z_]+:\s*/, ''), retry: false, download: true };
  return { title: /TIMEOUT/.test(raw) ? '预览超时' : 'PDF 读取失败', message: /TIMEOUT/.test(raw) ? 'PDF 页面读取超时，原件未改变，可重试。' : `PDF 无法解析。${raw.replace(/^[A-Z_]+:\s*/, '').slice(0, 240)}`, retry: true, download: true };
}

/** UI-CR048-KB-v7: continuous pages, bounded canvas window and IPC range reads. */
export function PagedDocumentPreview({ openedAt, libraryId, info, visible, exporting, onExport, onNavigation, requestedPage, onRefreshDirectory }: {
  openedAt?: number; libraryId: string; info: KnowledgeFileInfo; visible: boolean; exporting?: boolean; onExport: () => void;
  onNavigation: (state: PreviewNavigation | null) => void; requestedPage?: { page: number; fraction?: number; itemId?: string; sequence?: number; focus?: boolean };
  onRefreshDirectory: () => void;

}) {
  const [phase, setPhase] = useState<'loading' | 'painting' | 'ready' | 'failed'>('loading');
  const [startedAt, setStartedAt] = useState(() => openedAt ?? performance.now());
  const abortRef = useRef<() => void>(() => undefined);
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

  const cancel = useCallback(() => {
    abortRef.current();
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
    abortRef.current = () => { alive = false; range?.abort(); void loading?.destroy().catch(() => undefined); };
    setPhase('loading');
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
        queue: Array<{ begin: number; end: number }> = [];
        running = 0;
        constructor() { super(size, initial, true); }
        requestDataRange(begin: number, end: number) {
          // PDF.js resolves one requested range from one callback and marks the
          // range reader complete on that callback. Keep each IPC response
          // bounded, then return the assembled range exactly once.
          this.queue.push({ begin, end });
          this.pump();
        }
        pump() {
          while (!this.stopped && this.running < 8 && this.queue.length) {
            const { begin, end } = this.queue.shift()!;
            this.running += 1;
            void this.readRange(begin, end);
          }
        }
        async readRange(begin: number, end: number) {
          try {
            const chunks: Uint8Array[] = []; let total = 0;
            for (let from = begin; from < end && alive && !this.stopped; from += RANGE_SIZE) {
              const bytes = await read(from, Math.min(RANGE_SIZE, end - from));
              chunks.push(bytes); total += bytes.length;
            }
            if (!alive || this.stopped || requestRef.current !== requestId) return;
            const assembled = new Uint8Array(total); let offset = 0;
            for (const bytes of chunks) { assembled.set(bytes, offset); offset += bytes.length; }
            this.onDataRange(begin, assembled);
          } catch (error) {
            fail(error);
          } finally {
            this.running -= 1;
            this.pump();
          }
        }
        abort() { this.stopped = true; this.queue.length = 0; }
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
      documentRef.current = pdf; setPages(pdf.numPages); setPhase('painting');
      void readPdfOutline(pdf, () => !alive || requestRef.current !== requestId).then(entries => {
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
  useLayoutEffect(() => { if (phase === 'ready' && requestedPage) { outlineAnchor.current = requestedPage; jump(requestedPage.page, requestedPage.fraction); if (requestedPage.focus) stageRef.current?.focus({ preventScroll: true }); } }, [phase, requestedPage, jump]);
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
  const firstPaint = useCallback((ok: boolean) => { if (!requestRef.current) return; if (ok) setPhase('ready'); else { const requestId = requestRef.current; requestRef.current = ''; setPhase('failed'); setError('CORRUPT: PDF 首屏无法绘制'); abortRef.current(); void kbPreviewClose(libraryId, requestId).catch(() => undefined); } }, [libraryId]);
  const rememberSize = useCallback((number: number, size: PageSize) => setSizes(previous => previous[number]?.width === size.width && previous[number]?.height === size.height ? previous : { ...previous, [number]: size }), []);
  const numPages = useMemo(() => Array.from({ length: pages }, (_, i) => i + 1), [pages]);
  const changeZoom = (value: string) => {
    outlineAnchor.current = null;
    const stage = stageRef.current, slot = listRef.current?.children[page - 1];
    if (stage && slot) { const rect = slot.getBoundingClientRect(); zoomAnchor.current = { page, fraction: (stage.getBoundingClientRect().top - rect.top) / Math.max(1, rect.height) }; }
    setZoom(value);
  };
  const failure = previewFailure(error);

  const manualScroll = () => { outlineAnchor.current = null; };
  const waiting = phase === 'loading' || phase === 'painting';
  return <div className="kp-paged-document" data-design-version="UI-CR048-KB-v8" data-note-id={info.noteId}>
    <span className="kw-open-announcement" role="status" aria-live="polite">{waiting ? '正在读取文档…' : phase === 'ready' ? '文档已打开' : failure.title}</span>
    {waiting && <DocumentOpenWait title="正在读取文档…" detail={phase === 'painting' ? '正在绘制 PDF 首屏。' : '正在核对文件版本并读取页面…'} startedAt={startedAt} onCancel={cancel}/>}
    {phase === 'ready' && <div className="kp-preview-toolbar"><span>第 {page} / {pages} 页 · 连续阅读</span><select aria-label="缩放" value={zoom} onChange={event => changeZoom(event.target.value)}><option value="fit">适合宽度</option><option value="100">100%</option><option value="125">125%</option></select></div>}
    <div className="kp-preview-stage" ref={stageRef} tabIndex={0} onScroll={scrollState} onWheel={manualScroll} onTouchStart={manualScroll} onPointerDown={manualScroll} onKeyDown={event => { if (['ArrowDown', 'ArrowUp', 'PageDown', 'PageUp', 'Home', 'End', ' '].includes(event.key)) manualScroll(); }} aria-label="文档连续阅读区" aria-busy={waiting}>
      {(phase === 'ready' || phase === 'painting') && documentRef.current ? <div className="kp-continuous-pages" ref={listRef}>
        {numPages.map(number => {
          const size = scalePage(sizes[number] ?? sizes[1] ?? { width: 595, height: 842 });
          return <section className="kp-page-slot" key={number} data-page={number} aria-label={`第 ${number} 页`}>
            <div className="kp-pdf-page" style={{ width: size.width, height: size.height }}>
              {number >= windowPages.first && number <= windowPages.last && <ContinuousPage pdf={documentRef.current!} page={number} scalePage={scalePage} onSize={rememberSize} waitingForFirstPage={phase === 'painting'} onPaint={number === 1 && phase === 'painting' ? firstPaint : undefined} />}
            </div><div className="kp-page-number">第 {number} 页</div>
          </section>;
        })}
      </div> : phase === 'failed' ? <section className="kp-preview-state" role="alert"><h2>{failure.title}</h2><p>{failure.message}</p>{failure.retry && <button className="btn" onClick={() => { setStartedAt(performance.now()); setGeneration(value => value + 1); }}>重新打开文档</button>}{failure.download && <button className="btn" disabled={exporting} onClick={onExport}>下载原件</button>}{!failure.download && <button className="btn" onClick={onRefreshDirectory}>刷新目录</button>}</section> : null}
    </div>
  </div>;
}

type PageSize = { width: number; height: number };
function ContinuousPage({ pdf, page, scalePage, onSize, onPaint, waitingForFirstPage }: { pdf: PDFDocumentProxy; page: number; scalePage: (size: PageSize) => PageSize & { scale: number }; onSize: (page: number, size: PageSize) => void; onPaint?: (ok: boolean) => void; waitingForFirstPage: boolean }) {
  const canvas = useRef<HTMLCanvasElement>(null), text = useRef<HTMLDivElement>(null);
  const [state, setState] = useState<'loading' | 'ready' | 'error'>('loading');
  const [retry, setRetry] = useState(0);
  const paintCallback = useRef(onPaint); paintCallback.current = onPaint;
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
      await textLayer.render(); if (alive) { setState('ready'); paintCallback.current?.(true); }
    })().catch(() => { if (alive) { setState('error'); paintCallback.current?.(false); } });
    return () => { alive = false; paint?.cancel(); textLayer?.cancel(); element.width = 0; element.height = 0; };
  }, [pdf, page, scalePage, onSize, retry]);
  return <><canvas ref={canvas} aria-label={`第 ${page} 页内容`} style={{ visibility: state === 'ready' ? 'visible' : 'hidden' }} /><div ref={text} className="textLayer" />{state === 'loading' && !waitingForFirstPage && <div className="kp-page-loading" role="status">正在读取第 {page} 页…</div>}{state === 'error' && <div className="kp-page-loading" role="alert">第 {page} 页暂时无法显示 <button className="btn sm" onClick={() => setRetry(value => value + 1)}>重试</button></div>}</>;
}
