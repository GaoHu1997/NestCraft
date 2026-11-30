import { invoke } from './index';
import type { KnowledgePreview } from './knowledge-preview';

export const openFileView = (libraryId: string, noteId: string, requestId: string) =>
  invoke<KnowledgePreview>('kb_file_view_open', { libraryId, noteId, requestId });
export interface ArchiveEntry { index: number; name: string; sizeBytes: string; isDir: boolean; encrypted: boolean; }
export interface ArchivePage { items: ArchiveEntry[]; total: number; next: number | null; }
export interface ArchiveContent { name: string; base64: string; sizeBytes: string; }
export const listArchive = (libraryId: string, view: KnowledgePreview, offset: number) =>
  invoke<ArchivePage>('kb_archive_list', { libraryId, previewId: view.previewId, sourceRevision: view.sourceRevision, offset });
export const readArchive = (libraryId: string, view: KnowledgePreview, index: number) =>
  invoke<ArchiveContent>('kb_archive_read', { libraryId, previewId: view.previewId, sourceRevision: view.sourceRevision, index });
