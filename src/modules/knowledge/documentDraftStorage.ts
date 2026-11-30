import type { KnowledgeDraft } from './knowledgeWorkspace';
import { dirty } from './knowledgeWorkspace';

// WebView storage is scoped to the desktop app profile. Identity and CAS are still
// checked by the original-file API; restoring a draft by itself never writes a file.
const prefix = (library: string) => `nestcraft:kb-edit:1:${encodeURIComponent(library)}:`;
const keyFor = (library: string, key: string) => `${prefix(library)}${key}`;
export function storeDraft(library: string, draft: KnowledgeDraft, previousKey = draft.key) {
  try {
    if (dirty(draft)) {
      const { key, noteId, parent, title, body, baseTitle, baseBody, expectedHash, kind, relativeUri, nameConfirmed } = draft;
      localStorage.setItem(keyFor(library, key), JSON.stringify({ key, noteId, parent, title, body, baseTitle, baseBody, expectedHash, kind, relativeUri, nameConfirmed }));
    } else localStorage.removeItem(keyFor(library, draft.key));
    if (previousKey !== draft.key) localStorage.removeItem(keyFor(library, previousKey));
    return '';
  } catch { return '本地草稿恢复空间不可用，请保留页面直至保存成功。'; }
}
export function forgetDraft(library: string, key: string) {
  try { localStorage.removeItem(keyFor(library, key)); } catch { /* Storage may be unavailable. */ }
}
export function loadDrafts(library: string): KnowledgeDraft[] {
  try {
    const entries: KnowledgeDraft[] = [];
    for (let i = 0; i < localStorage.length; i++) {
      const storageKey = localStorage.key(i);
      if (!storageKey?.startsWith(prefix(library))) continue;
      try {
        const value = JSON.parse(localStorage.getItem(storageKey) ?? 'null');
        if (!value || !['key','title','parent','body','baseTitle','baseBody'].every(k => typeof value[k] === 'string') || storageKey !== keyFor(library, value.key)) continue;
        if (value.noteId !== null && (value.noteId !== value.key || typeof value.expectedHash !== 'string' || typeof value.relativeUri !== 'string')) continue;
        if (!['markdown','html'].includes(value.kind) || (!value.noteId && value.kind !== 'markdown')) continue;
        entries.push({ ...value, editorKey: value.key, mode: 'read', saving: false, error: '', conflict: false, recovered: true, nameConfirmed: !!value.noteId });
      } catch { /* Corrupt entries do not stop another draft from recovering. */ }
    }
    return entries;
  } catch { return []; }
}
