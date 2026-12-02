import { invoke } from './index';

/** Owner-only, revision-bound PDF bytes. This never changes AI indexing/grants. */
export interface KnowledgePreview {
  requestId: string;
  previewId: string;
  sourceRevision: string;
  sizeBytes: string;
  format: string;
  converted: boolean;
  rendererKind: 'pdf' | 'table';
  cacheDisposition: 'hit' | 'prepared' | 'direct';
  sheets: PreviewSheet[];
}
export interface PreviewSheet { id: number; name: string; rows: number; columns: number; merges: [number, number, number, number][]; }
export interface PreviewCell { row: number; column: number; text: string; numeric: boolean; bold: boolean; formulaMissing: boolean; }
export interface PreviewSheetWindow { sheetId: number; rowStart: number; columnStart: number; cells: PreviewCell[]; }
export interface KnowledgePreviewRange { base64: string; offset: string; eof: boolean; }
export const kbPreviewOpen = (libraryId: string, noteId: string, requestId: string) =>
  invoke<KnowledgePreview>('kb_preview_open', { libraryId, noteId, requestId });
export const kbPreviewRead = (libraryId: string, previewId: string, sourceRevision: string, offset: number, length: number) =>
  invoke<KnowledgePreviewRange>('kb_preview_read', { libraryId, previewId, sourceRevision, offset: String(offset), length });
export const kbPreviewClose = (libraryId: string, requestId: string) =>
  invoke<void>('kb_preview_close', { libraryId, requestId });
export const kbPreviewSheet = (libraryId: string, preview: KnowledgePreview, sheetId: number, rowStart: number, rowCount: number, columnStart: number, columnCount: number) =>
  invoke<PreviewSheetWindow>('kb_preview_sheet', { libraryId, previewId: preview.previewId, sourceRevision: preview.sourceRevision, sheetId, rowStart, rowCount, columnStart, columnCount });
export const kbPreviewWarm = (libraryId: string, noteIds: string[]) => invoke<void>('kb_preview_warm', { libraryId, noteIds });
export const kbPreviewValidate = (libraryId: string, preview: KnowledgePreview) =>
  invoke<void>('kb_preview_validate', { libraryId, previewId: preview.previewId, sourceRevision: preview.sourceRevision });

/** CR-097：本机受管 Office 转换组件的状态与首次准备（下载 + 行政解包，不安装）。 */
export interface OfficeState { installed: boolean; dir: string; version: string; error: string; }
export interface OfficePrepareResult { installed: boolean; dir?: string; version?: string; error?: string; }
export const kbOfficeState = () => invoke<OfficeState>('kb_office_state');
export const kbOfficePrepare = () => invoke<OfficePrepareResult>('kb_office_prepare');
