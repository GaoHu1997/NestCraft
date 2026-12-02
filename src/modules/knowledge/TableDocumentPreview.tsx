import { useEffect, useRef, useState } from 'react';
import type { KnowledgeFileInfo } from '@/api';
import { kbPreviewOpen, kbPreviewClose, kbPreviewSheet, kbPreviewValidate, type KnowledgePreview, type PreviewCell } from '@/api/knowledge-preview';
import { PreviewControls } from './PreviewChrome';
import { previewFailure } from './PagedDocumentPreview';

export interface SheetNavigation { noteId: string; sheets: { id: number; name: string }[]; sheet: number; }
export const isTableDocument = (info: KnowledgeFileInfo | undefined) => !!info && /\.(xlsx|csv)$/i.test(info.relativeUri);
function columnName(value: number): string { let name = ''; for (let n = value + 1; n; n = Math.floor((n - 1) / 26)) name = String.fromCharCode(65 + (n - 1) % 26) + name; return name; }
async function readCells(libraryId: string, preview: KnowledgePreview, sheet: number, row: number, rows: number, column: number, columns: number): Promise<PreviewCell[]> {
  try {
    const result = await kbPreviewSheet(libraryId, preview, sheet, row, rows, column, columns);
    if (result.sheetId !== sheet || result.rowStart !== row || result.columnStart !== column) throw new Error('SOURCE_CHANGED: 工作表窗口不一致');
    return result.cells;
  } catch (error) {
    if (!String(error).includes('INVALID_BUDGET') || (rows === 1 && columns === 1)) throw error;
    if (rows >= columns) {
      const split = Math.floor(rows / 2);
      return [...await readCells(libraryId, preview, sheet, row, split, column, columns), ...await readCells(libraryId, preview, sheet, row + split, rows - split, column, columns)];
    }
    const split = Math.floor(columns / 2);
    return [...await readCells(libraryId, preview, sheet, row, rows, column, split), ...await readCells(libraryId, preview, sheet, row, rows, column + split, columns - split)];
  }
}

/** Actual backend cell windows; DOM and IPC stay bounded regardless of worksheet dimensions. */
export function TableDocumentPreview({ libraryId, info, visible, controls, onExport, exporting, onInfo, onNavigation, requestedSheet }: {
  libraryId: string; info: KnowledgeFileInfo; visible: boolean; controls: HTMLElement | null; onExport: () => void; exporting?: boolean;
  onInfo: () => void; onNavigation: (nav: SheetNavigation | null) => void; requestedSheet?: { noteId: string; sheet: number };
}) {
  const [preview, setPreview] = useState<KnowledgePreview | null>(null); const [sheet, setSheet] = useState(0);
  const [error, setError] = useState(''); const [generation, setGeneration] = useState(0);
  const [position, setPosition] = useState({ row: 0, column: 0 }); const [cells, setCells] = useState<PreviewCell[]>([]);
  const [loadedWindow, setLoadedWindow] = useState(''); const [reading, setReading] = useState(false);
  const stage = useRef<HTMLDivElement>(null); const request = useRef(''); const nav = useRef(onNavigation); nav.current = onNavigation;
  const version = useRef(0); const currentRead = useRef(0);
  useEffect(() => {
    let alive = true; const epoch = ++version.current; setPreview(null); setCells([]); setLoadedWindow(''); setError(''); nav.current(null);
    if (!visible) return;
    const id = crypto.randomUUID(); request.current = id;
    void kbPreviewOpen(libraryId, info.noteId, id).then(result => {
      if (!alive || version.current !== epoch) return;
      if (result.requestId !== id || result.rendererKind !== 'table') throw new Error('SOURCE_CHANGED: 后端工作表身份不一致');
      setSheet(0); setPosition({ row: 0, column: 0 }); setPreview(result);
    }).catch(e => { if (alive) setError(String(e)); });
    return () => { alive = false; ++currentRead.current; request.current = ''; nav.current(null); void kbPreviewClose(libraryId, id).catch(() => undefined); };
  }, [libraryId, info.noteId, info.relativeUri, visible, generation]);
  useEffect(() => {
    if (!visible || !preview || error) return;
    let alive = true;
    const verify = () => void kbPreviewValidate(libraryId, preview).catch(e => {
      if (alive) { ++currentRead.current; setCells([]); setError(String(e)); nav.current(null); void kbPreviewClose(libraryId, preview.requestId).catch(() => undefined); }
    });
    const interval = window.setInterval(verify, 15_000); window.addEventListener('focus', verify);
    return () => { alive = false; window.clearInterval(interval); window.removeEventListener('focus', verify); };
  }, [libraryId, visible, preview, error]);
  useEffect(() => {
    if (preview && requestedSheet?.noteId === info.noteId && preview.sheets.some(s => s.id === requestedSheet.sheet)) setSheet(requestedSheet.sheet);
  }, [requestedSheet, preview, info.noteId]);
  useEffect(() => {
    setPosition({ row: 0, column: 0 }); setCells([]); setLoadedWindow('');
    if (stage.current) { stage.current.scrollTop = 0; stage.current.scrollLeft = 0; }
  }, [sheet]);
  useEffect(() => { if (preview) nav.current({ noteId: info.noteId, sheets: preview.sheets, sheet }); }, [preview, sheet, info.noteId]);
  const meta = preview?.sheets.find(s => s.id === sheet);
  const rh = 32, cw = 132, gutter = 42, header = 32;
  const height = Math.min(16_000_000, (meta?.rows ?? 0) * rh);
  // Enough overscan for a 4K viewport, while staying below the 4096-cell IPC budget.
  const rowCount = 112, colCount = 32;
  const row = Math.floor(position.row / 16) * 16, column = Math.floor(position.column / 8) * 8;
  const windowKey = `${preview?.previewId}:${sheet}:${row}:${column}`;
  useEffect(() => {
    if (!preview || !meta || !visible) return;
    let alive = true; const seq = ++currentRead.current; setReading(true);
    const rows = Math.min(rowCount, Math.max(1, meta.rows - row)), columns = Math.min(colCount, Math.max(1, meta.columns - column));
    void readCells(libraryId, preview, sheet, row, rows, column, columns).then(result => {
      if (!alive || seq !== currentRead.current) return;
      setCells(result); setLoadedWindow(windowKey); setReading(false);
      requestAnimationFrame(() => { if (alive) performance.mark('kb-preview-readable', { detail: { noteId: info.noteId, renderer: 'table', cache: preview.cacheDisposition } }); });
    }).catch(e => { if (alive) { setCells([]); setLoadedWindow(''); setError(String(e)); setReading(false); nav.current(null); void kbPreviewClose(libraryId, preview.requestId).catch(() => undefined); } });
    return () => { alive = false; };
  }, [libraryId, preview, sheet, row, column, visible, meta, windowKey, info.noteId]);
  const failure = previewFailure(error);
  const values = new Map(cells.map(cell => [`${cell.row}:${cell.column}`, cell]));
  const ready = !!meta && !error && loadedWindow === windowKey;
  const cancel = () => { ++version.current; ++currentRead.current; setPreview(null); setCells([]); setError('CANCELLED'); void kbPreviewClose(libraryId, request.current).catch(() => undefined); };
  const firstRow = row; const lastRow = Math.min(meta?.rows ?? 0, row + rowCount);
  const firstCol = column; const lastCol = Math.min(meta?.columns ?? 0, column + colCount);
  const rowTop = (r: number) => meta?.rows ? r / meta.rows * height : 0;
  return <div className="cr109-table-document" data-note-id={info.noteId} data-design-version="UI-CR109-v1">
    <PreviewControls target={controls} onInfo={onInfo} onExport={onExport} exporting={exporting} />
    {error ? <section className="kp-preview-state" role="alert"><h2>{failure.title}</h2><p>{failure.message}</p>{failure.retry && <button className="btn" onClick={() => setGeneration(v => v + 1)}>重试</button>}{failure.download && <button className="btn" onClick={onExport}>下载原件</button>}</section>
      : !preview ? <section className="kp-preview-state" role="status"><h2>正在准备表格</h2><p>在本机核对当前版本并读取工作表…</p><button className="btn" onClick={cancel}>取消</button></section>
      : <><div className="cr109-table-stage" ref={stage} tabIndex={0} role="grid" aria-label={`${meta?.name ?? '工作表'}只读表格`} aria-rowcount={meta?.rows ?? 0} aria-colcount={meta?.columns ?? 0} aria-busy={reading}
        onScroll={e => { const el = e.currentTarget; const rows = meta?.rows ?? 0;
          const r = height > 0 ? Math.floor(el.scrollTop / Math.max(1, height) * rows) : 0;
          const c = Math.floor(el.scrollLeft / cw);
          setPosition(p => p.row === r && p.column === c ? p : { row: Math.max(0, Math.min(rows - 1, r)), column: Math.max(0, Math.min((meta?.columns ?? 1) - 1, c)) });
        }}>
        <div className="cr109-sheet-surface" style={{ width: gutter + (meta?.columns ?? 0) * cw, height: header + Math.max(height, 80), fontSize: 12 }}>
          <div className="cr109-column-head" style={{ height: header, width: gutter + (meta?.columns ?? 0) * cw }}>
            {Array.from({ length: Math.max(0, lastCol - firstCol) }, (_, n) => firstCol + n).map(c => <div key={c} role="columnheader" style={{ left: gutter + c * cw, width: cw }}>{columnName(c)}</div>)}
          </div>
          {ready && Array.from({ length: Math.max(0, lastRow - firstRow) }, (_, n) => firstRow + n).map(r => <div key={r} role="row" aria-rowindex={r + 1} className="cr109-grid-row" style={{ top: header + rowTop(r), height: rh }}>
            <div role="rowheader" className="cr109-row-number" style={{ width: gutter }}>{r + 1}</div>
            {Array.from({ length: Math.max(0, lastCol - firstCol) }, (_, n) => firstCol + n).map(c => {
              const cell = values.get(`${r}:${c}`); const merge = meta?.merges.find(m => r >= m[0] && r <= m[2] && c >= m[1] && c <= m[3]);
              if (merge && (r !== Math.max(merge[0], firstRow) || c !== Math.max(merge[1], firstCol))) return null;
              const value = merge ? values.get(`${merge[0]}:${merge[1]}`) ?? cell : cell;
              return <div key={c} role="gridcell" tabIndex={0} aria-colindex={c + 1} aria-rowspan={merge ? merge[2] - merge[0] + 1 : undefined} aria-colspan={merge ? merge[3] - merge[1] + 1 : undefined}
                className={`cr109-grid-cell${value?.numeric ? ' numeric' : ''}`} title={value?.text ?? ''}
                style={{ left: gutter + c * cw, width: cw * (merge ? merge[3] - c + 1 : 1), height: rh * (merge ? merge[2] - r + 1 : 1), fontWeight: value?.bold ? 600 : undefined }}>
                {value?.text ?? ''}
              </div>;
            })}
          </div>)}
        </div>
        {!meta?.rows && <p className="cr109-empty-sheet">工作表没有单元格</p>}
        {reading && <span className="cr109-table-reading" role="status">读取单元格…</span>}
      </div><div className="cr109-sheet-tabs" role="tablist" aria-label="工作表">{preview.sheets.map(s => <button key={s.id} type="button" role="tab" aria-selected={s.id === sheet} onClick={() => setSheet(s.id)}>{s.name}</button>)}<span>{meta?.rows.toLocaleString() ?? 0} 行 × {meta?.columns.toLocaleString() ?? 0} 列</span></div></>}
  </div>;
}
