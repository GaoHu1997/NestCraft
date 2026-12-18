import type { PDFDocumentProxy } from 'pdfjs-dist';
import type { KnowledgeFileInfo } from '@/api';
import type { PreviewNavigation as PdfNavigation } from './PagedDocumentPreview';

export function isPagedDocument(info: KnowledgeFileInfo | undefined): boolean {
  return !!info && /\.pdf$/i.test(info.relativeUri);
}

/** Only local page/coordinates survive parsing; PDF actions and zoom never reach UI. */
export interface OutlineDestination { page: number; left?: number; top?: number; }
export interface PreviewOutlineEntry { id: string; title: string; destination: OutlineDestination; children: PreviewOutlineEntry[]; }
export type OutlineStatus = 'loading' | 'ready' | 'empty' | 'error';
export interface PreviewNavigation {
  noteId: string; documentId: string; pages: number; page: number;
  outline: PreviewOutlineEntry[]; outlineStatus: OutlineStatus; activeOutlineId?: string;
}
export type PreviewNavigationState = PreviewNavigation | { noteId: string; status: 'waiting' | 'unavailable' };
export interface PreviewLocationRequest {
  noteId: string; documentId: string; sequence: number; page: number; outlineId?: string; focus?: boolean;
}

/** Adapt the current PDF renderer without changing its bounded page/byte pipeline. */
export function documentNavigation(source: PdfNavigation | null): PreviewNavigation | null {
  if (!source) return null;
  const outline: PreviewOutlineEntry[] = [];
  const parents: { depth: number; entry: PreviewOutlineEntry }[] = [];
  for (const item of source.outline) {
    const entry: PreviewOutlineEntry = { id: item.id, title: item.title, destination: { page: item.page }, children: [] };
    while (parents.length && parents[parents.length - 1].depth >= item.depth) parents.pop();
    (parents.length ? parents[parents.length - 1].entry.children : outline).push(entry);
    parents.push({ depth: item.depth, entry });
  }
  return { ...source, documentId: source.noteId, outline, activeOutlineId: source.activeOutlineId ?? undefined };
}

type OutlineDocument = Pick<PDFDocumentProxy, 'getOutline' | 'getDestination' | 'getPageIndex' | 'numPages'>;
const coordinate = (value: unknown): number | undefined => typeof value === 'number' && Number.isFinite(value) ? value : undefined;

export function flattenOutline(entries: PreviewOutlineEntry[]): PreviewOutlineEntry[] {
  return entries.flatMap(entry => [entry, ...flattenOutline(entry.children)]);
}

export async function readPdfOutline(pdf: OutlineDocument, isCurrent = () => true): Promise<PreviewOutlineEntry[]> {
  const raw = await pdf.getOutline();
  if (!isCurrent()) return [];
  const pageIndices = new Map<string, Promise<number>>();
  let count = 0;
  const resolve = async (value: unknown): Promise<OutlineDestination | null> => {
    try {
      const dest: unknown = typeof value === 'string' ? await pdf.getDestination(value) : value;
      if (!isCurrent() || !Array.isArray(dest) || dest.length < 2) return null;
      const ref = dest[0]; let index: number;
      if (Number.isInteger(ref)) index = ref;
      else if (ref && Number.isInteger(ref.num) && ref.num >= 0 && Number.isInteger(ref.gen) && ref.gen >= 0) {
        const key = `${ref.num}:${ref.gen}`;
        let task = pageIndices.get(key);
        if (!task) { task = pdf.getPageIndex(ref); pageIndices.set(key, task); }
        index = await task;
      } else return null;
      if (!isCurrent() || !Number.isInteger(index) || index < 0 || index >= pdf.numPages) return null;
      const result: OutlineDestination = { page: index + 1 };
      const mode = dest[1]?.name;
      if (mode === 'XYZ') { result.left = coordinate(dest[2]); result.top = coordinate(dest[3]); }
      else if (mode === 'FitH' || mode === 'FitBH') result.top = coordinate(dest[2]);
      else if (mode === 'FitV' || mode === 'FitBV') result.left = coordinate(dest[2]);
      else if (mode === 'FitR') { result.left = coordinate(dest[2]); result.top = coordinate(dest[5]); }
      return result;
    } catch { return null; } // A malformed local destination must not break other chapters.
  };
  const walk = async (items: unknown, prefix: string, depth: number): Promise<PreviewOutlineEntry[]> => {
    if (!Array.isArray(items) || !items.length || !isCurrent()) return [];
    if (depth > 32) throw new Error('OUTLINE_LIMIT');
    const entries: PreviewOutlineEntry[] = [];
    for (let index = 0; index < items.length && isCurrent(); index++) {
      if (++count > 2000) throw new Error('OUTLINE_LIMIT');
      const item = items[index]; if (!item || typeof item !== 'object') continue;
      const id = `${prefix}${index}`;
      const destination = item.url || item.unsafeUrl || item.action ? null : await resolve(item.dest);
      if (!isCurrent()) return [];
      const children = await walk(item.items, `${id}.`, depth + 1);
      const title = typeof item.title === 'string' ? item.title.replace(/[\u0000-\u001f]/g, ' ').trim().slice(0, 2048) : '';
      if (destination && title) entries.push({ id, title, destination, children });
      else entries.push(...children);
    }
    return entries;
  };
  return walk(raw, '', 0);
}

/** PDF.js viewport handles crop boxes, rotation and scale; never use pageHeight - y. */
export function outlineViewportPoint(destination: OutlineDestination, view: number[], viewport: {
  width: number; height: number; convertToViewportPoint: (x: number, y: number) => number[];
}): { left: number; top: number } {
  if (destination.left === undefined && destination.top === undefined) return { left: 0, top: 0 };
  const [x, y] = viewport.convertToViewportPoint(destination.left ?? view[0], destination.top ?? view[3]);
  return { left: Math.max(0, Math.min(viewport.width, x)), top: Math.max(0, Math.min(viewport.height, y)) };
}
