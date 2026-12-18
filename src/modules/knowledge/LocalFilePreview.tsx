import { useEffect, useRef, useState } from 'react';
import DOMPurify from 'dompurify';
import type { KnowledgeFileInfo } from '@/api';
import { kbPreviewRead, kbPreviewClose, type KnowledgePreview } from '@/api/knowledge-preview';
import { openFileView, listArchive, readArchive, type ArchivePage } from '@/api/knowledge-file-view';
import { CsvPreview } from './CsvPreview';
import './file-view.css';

const TEXT_EXT = /\.(txt|text|log|yaml|yml|json|xml|md|markdown|html?|css|js|jsx|ts|tsx|py|rs|java|c|h|cpp|sql|sh|ps1|bat|ini|toml|conf)$/i;
const IMAGE_EXT = /\.(svg|bmp|ico|tiff?|png|jpe?g|gif|webp)$/i;
export function bytesFromBase64(value: string) { return Uint8Array.from(atob(value), c => c.charCodeAt(0)); }
export function decodeFileText(bytes: Uint8Array) {
  let encoding = 'utf-8';
  if (bytes[0] === 0xff && bytes[1] === 0xfe) encoding = 'utf-16le';
  else if (bytes[0] === 0xfe && bytes[1] === 0xff) encoding = 'utf-16be';
  try { return new TextDecoder(encoding, { fatal: true }).decode(bytes); }
  catch { return new TextDecoder('gbk', { fatal: true }).decode(bytes); }
}
function hexText(bytes: Uint8Array, offset = 0) {
  return Array.from({ length: Math.ceil(bytes.length / 16) }, (_, row) => {
    const part = bytes.subarray(row * 16, row * 16 + 16);
    return (offset + row * 16).toString(16).padStart(8, '0') + '  ' + [...part].map(b => b.toString(16).padStart(2, '0')).join(' ').padEnd(47) + '  ' + [...part].map(b => b >= 32 && b <= 126 ? String.fromCharCode(b) : '.').join('');
  }).join('\n');
}

function ImageFile({ bytes, name }: { bytes: Uint8Array; name: string }) {
  const [url, setUrl] = useState(''), [error, setError] = useState(''), [page, setPage] = useState(0), [pages, setPages] = useState(1), [zoom, setZoom] = useState('fit'), [naturalWidth, setNaturalWidth] = useState(0);
  const worker = useRef<Worker>(), timer = useRef<ReturnType<typeof setTimeout>>();
  const latest = useRef('');
  const replace = (next: string) => { if (latest.current) URL.revokeObjectURL(latest.current); latest.current = next; setUrl(next); };
  useEffect(() => {
    let alive = true;
    setError(''); setPage(0); setPages(1);
    if (/\.tiff?$/i.test(name)) {
      const decoder = new Worker(new URL('./tiff.worker.ts', import.meta.url), { type: 'module' }); worker.current = decoder;
      decoder.onmessage = (event: MessageEvent<{ error?: string; rgba: Uint8Array; width: number; height: number; pages: number }>) => {
        clearTimeout(timer.current);
        if (!alive) return;
        const { error: reason, rgba, width, height, pages: total } = event.data;
        if (reason) { setError(reason); return; }
        const canvas = document.createElement('canvas'); canvas.width = width; canvas.height = height;
        canvas.getContext('2d')!.putImageData(new ImageData(new Uint8ClampedArray(rgba), width, height), 0, 0);
        canvas.toBlob(blob => { if (alive && blob) { replace(URL.createObjectURL(blob)); setPages(total); } }, 'image/png');
      };
      decoder.onerror = () => { if (alive) setError('TIFF解码失败'); };
      const buffer = new Uint8Array(bytes).buffer; decoder.postMessage({ bytes: buffer, page: 0 }, [buffer]);
      timer.current = setTimeout(() => { decoder.terminate(); setError('TIFF解码超时'); }, 10000);
    } else {
      let mime = /\.svg$/i.test(name) ? 'image/svg+xml' : /\.bmp$/i.test(name) ? 'image/bmp' : /\.ico$/i.test(name) ? 'image/x-icon' : /\.png$/i.test(name) ? 'image/png' : /\.jpe?g$/i.test(name) ? 'image/jpeg' : /\.gif$/i.test(name) ? 'image/gif' : 'image/webp';
      let data: BlobPart = new Uint8Array(bytes);
      if (mime === 'image/svg+xml') {
        const text = decodeFileText(bytes);
        const doc = new DOMParser().parseFromString(text, 'image/svg+xml');
        if (doc.documentElement.localName !== 'svg' || doc.querySelector('parsererror')) { setError('SVG内容无法解析'); return; }
        data = DOMPurify.sanitize(text, { USE_PROFILES: { svg: true, svgFilters: true }, FORBID_TAGS: ['foreignObject', 'script', 'style', 'a'], FORBID_ATTR: ['href', 'xlink:href'] });
      }
      replace(URL.createObjectURL(new Blob([data], { type: mime })));
    }
    return () => { alive = false; clearTimeout(timer.current); worker.current?.terminate(); worker.current = undefined; if (latest.current) URL.revokeObjectURL(latest.current); latest.current = ''; };
  }, [bytes, name]);
  const turn = (next: number) => { setPage(next); setUrl(''); worker.current?.postMessage({ page: next }); clearTimeout(timer.current); timer.current = setTimeout(() => { worker.current?.terminate(); setError('TIFF解码超时'); }, 10000); };
  return <section className="kf-image-view"><div className="kf-tools">{pages > 1 && <><button className="btn sm" disabled={page === 0} onClick={() => turn(page - 1)}>上一页</button><span>第 {page + 1} / {pages} 页</span><button className="btn sm" disabled={page + 1 === pages} onClick={() => turn(page + 1)}>下一页</button></>}<select aria-label="图片缩放" value={zoom} onChange={e => setZoom(e.target.value)}><option value="fit">适合宽度</option><option value="100">100%</option><option value="125">125%</option><option value="200">200%</option><option value="50">50%</option></select></div><div className="kf-image-stage" tabIndex={0}>{error ? <div className="kf-state" role="alert"><h2>无法显示图片</h2><p>{error}</p></div> : url ? <img src={url} alt="文件图像" style={{ maxWidth: zoom === 'fit' ? '100%' : undefined, width: zoom === 'fit' || !naturalWidth ? undefined : naturalWidth * Number(zoom) / 100 }} onLoad={event => setNaturalWidth(event.currentTarget.naturalWidth)} onError={() => setError('图片损坏或编码不支持')} /> : <p role="status">正在解码图像…</p>}</div></section>;
}

function DrawioFile({ bytes }: { bytes: Uint8Array }) {
  const frame = useRef<HTMLIFrameElement>(null), [error, setError] = useState(''), [ready, setReady] = useState(false);
  const xml = decodeFileText(bytes);
  useEffect(() => {
    const doc = new DOMParser().parseFromString(xml, 'text/xml');
    if (!['mxfile', 'mxGraphModel'].includes(doc.documentElement.localName) || doc.querySelector('parsererror')) { setError('Draw.io 文件不是有效图数据'); return; }
    const receive = (event: MessageEvent) => { if (event.source !== frame.current?.contentWindow) return; if (event.data?.type === 'drawio-error') setError(String(event.data.message)); if (event.data?.type === 'drawio-ready') setReady(true); };
    window.addEventListener('message', receive); return () => window.removeEventListener('message', receive);
  }, [xml]);
  return error ? <div className="kf-state" role="alert">{error}</div> : <iframe ref={frame} className="kf-drawio" title="Draw.io只读画布" aria-busy={!ready} sandbox="allow-scripts" src="/third-party/drawio-viewer/index.html" onLoad={() => frame.current?.contentWindow?.postMessage({ type: 'render-drawio', xml }, '*')} />;
}

export function FileBytesContent({ bytes, name, offset = 0, raw = false }: { bytes: Uint8Array; name: string; offset?: number; raw?: boolean }) {
  try {
    if (raw) return <pre className="kf-hex" aria-label="文件字节">{hexText(bytes, offset)}</pre>;
    if (IMAGE_EXT.test(name)) return <ImageFile bytes={bytes} name={name} />;
    if (/\.drawio$/i.test(name)) return <DrawioFile bytes={bytes} />;
    if (/\.(csv|tsv)$/i.test(name)) return <CsvPreview text={decodeFileText(bytes)} tsv={/\.tsv$/i.test(name)} />;
    if (TEXT_EXT.test(name)) return <pre className="kf-source" aria-label="文件原文">{decodeFileText(bytes)}</pre>;
    if (!/\.[^/\\.]+$/.test(name) && bytes.length && !bytes.some(b => b < 32 && ![9, 10, 13].includes(b))) {
      try {
        const text = new TextDecoder('utf-8', { fatal: true }).decode(bytes, { stream: true });
        return <pre className="kf-source" aria-label="文件原文片段">{text}</pre>;
      } catch { /* A binary file without an extension still has a byte view. */ }
    }
    return <pre className="kf-hex" aria-label="文件字节">{hexText(bytes, offset)}</pre>;
  } catch (error) { return <div className="kf-state" role="alert">无法读取文件内容：{error instanceof Error ? error.message : String(error)}</div>; }
}

const PREVIEW_CHUNK_BYTES = 256 * 1024;
async function readBytes(libraryId: string, view: KnowledgePreview, offset: number, length: number, alive: () => boolean) {
  const bytes = new Uint8Array(length);
  for (let done = 0; done < length; done += PREVIEW_CHUNK_BYTES) {
    if (!alive()) throw new Error('CANCELLED');
    const expected = Math.min(PREVIEW_CHUNK_BYTES, length - done);
    const result = await kbPreviewRead(libraryId, view.previewId, view.sourceRevision, offset + done, expected);
    const chunk = bytesFromBase64(result.base64);
    if (chunk.length !== expected) throw new Error('源字节范围不完整');
    bytes.set(chunk, done);
  }
  return bytes;
}

function ArchiveView({ libraryId, view }: { libraryId: string; view: KnowledgePreview }) {
  const [page, setPage] = useState<ArchivePage>(), [offset, setOffset] = useState(0), [error, setError] = useState(''), [item, setItem] = useState<{ bytes: Uint8Array; name: string }>(), [loading, setLoading] = useState(false), [selected, setSelected] = useState<number>();
  const sequence = useRef(0);
  useEffect(() => { let alive = true; setError(''); void listArchive(libraryId, view, offset).then(data => { if (alive) setPage(data); }).catch(reason => { if (alive) setError(String(reason)); }); return () => { alive = false; }; }, [libraryId, view, offset]);
  useEffect(() => () => { sequence.current++; }, []);
  const choose = async (index: number) => { const seq = ++sequence.current; setSelected(index); setItem(undefined); setError(''); setLoading(true); try { const data = await readArchive(libraryId, view, index); if (seq === sequence.current) setItem({ bytes: bytesFromBase64(data.base64), name: data.name }); } catch (reason) { if (seq === sequence.current) setError(String(reason)); } finally { if (seq === sequence.current) setLoading(false); } };
  return <><div className="kf-tools"><button className="btn sm" disabled={!offset} onClick={() => setOffset(n => Math.max(0, n - 100))}>上一页</button><span>{page?.total ?? '…'} 个项目 · 第 {offset / 100 + 1} 页</span><button className="btn sm" disabled={page?.next == null} onClick={() => setOffset(page!.next!)}>下一页</button></div><div className="kf-archive"><nav className="kf-archive-list" aria-label="压缩包目录">{page?.items.map(entry => <button key={entry.index} disabled={entry.isDir} aria-selected={selected === entry.index} onClick={() => void choose(entry.index)}>{entry.isDir ? '▸ ' : ''}{entry.name}<small>{entry.sizeBytes} B{entry.encrypted ? ' · 已加密' : ''}</small></button>)}</nav><div className="kf-archive-body">{error ? <div className="kf-state" role="alert">{error}</div> : loading ? <div className="kf-state" role="status">正在读取压缩包项目…</div> : item ? <FileBytesContent key={item.name} {...item} /> : <div className="kf-state">{page?.total === 0 ? '压缩包为空' : '选择压缩包中的文件查看'}</div>}</div></div></>;
}

export function LocalFilePreview({ libraryId, info, visible }: { libraryId: string; info: KnowledgeFileInfo; visible: boolean }) {
  const [view, setView] = useState<KnowledgePreview>(), [bytes, setBytes] = useState<Uint8Array>(), [error, setError] = useState(''), [page, setPage] = useState(0), [retry, setRetry] = useState(0), [raw, setRaw] = useState(false);
  const structured = !raw && (TEXT_EXT.test(info.relativeUri) || IMAGE_EXT.test(info.relativeUri) || /\.(drawio|csv|tsv)$/i.test(info.relativeUri));
  const archive = /\.zip$/i.test(info.relativeUri);
  useEffect(() => {
    let alive = true; const request = crypto.randomUUID(); setView(undefined); setBytes(undefined); setError('');
    if (!visible || info.sizeBytes === 0) return;
    void openFileView(libraryId, info.noteId, request).then(async opened => {
      if (!alive) return;
      const size = Number(opened.sizeBytes);
      if (structured && size > (IMAGE_EXT.test(info.relativeUri) ? 25 * 1024 * 1024 : 4 * 1024 * 1024)) throw new Error('文件超过内容解析预算，可切换源字节查看');
      setView(opened);
      if (!archive) {
        const offset = structured ? 0 : page * 1024, count = Math.min(structured ? size : 1024, size - offset);
        const content = await readBytes(libraryId, opened, offset, count, () => alive);
        if (alive) setBytes(content);
      }
    }).catch(reason => { if (alive) setError(String(reason)); });
    return () => { alive = false; void kbPreviewClose(libraryId, request).catch(() => undefined); };
  }, [libraryId, info.noteId, info.relativeUri, info.sizeBytes, visible, structured, archive, page, retry]);
  const size = Number(view?.sizeBytes ?? info.sizeBytes), pages = Math.max(1, Math.ceil(size / 1024));
  return <section className="kf-file-view" data-design-version="UI-CR110-v2" aria-label="本地文件查看器">{archive && view ? <ArchiveView libraryId={libraryId} view={view} /> : <>
    {!structured && <div className="kf-tools"><button className="btn sm" disabled={!page} onClick={() => setPage(n => n - 1)}>上一页</button><span>源字节 {page * 1024}–{Math.min((page + 1) * 1024, size)} / {size}</span><button className="btn sm" disabled={page + 1 >= pages} onClick={() => setPage(n => n + 1)}>下一页</button></div>}
    {error ? <div className="kf-state" role="alert"><h2>无法读取文件</h2><p>{error}</p><button className="btn sm" onClick={() => setRetry(n => n + 1)}>重试</button>{error.includes('内容解析预算') && <button className="btn sm" onClick={() => { setPage(0); setRaw(true); }}>查看源字节</button>}</div> : info.sizeBytes === 0 ? <div className="kf-state">文件为空</div> : bytes ? <div className="kf-file-stage"><FileBytesContent bytes={bytes} name={info.relativeUri} offset={page * 1024} raw={raw} /></div> : <div className="kf-state" role="status">正在读取本地文件…</div>}
  </>}</section>;
}
