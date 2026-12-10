import { invoke } from '@tauri-apps/api/core';

const CHUNK_BYTES = 1024 * 1024;

export interface NativeOfficeView {
  sessionId: string;
  fileName: string;
  relativeUri: string;
  format: 'docx' | 'xlsx' | 'pptx';
  editing: boolean;
  sizeBytes: number;
  sourceHash: string;
  saved: number;
  dirty: boolean;
  warning: string | null;
}

interface NativeOfficeChunk {
  offset: number;
  eof: boolean;
  base64: string;
}

const checkAbort = (signal?: AbortSignal) => {
  if (signal?.aborted) throw signal.reason ?? new DOMException('操作已取消', 'AbortError');
};

function decodeBase64(value: string): Uint8Array {
  const binary = atob(value);
  const bytes = new Uint8Array(binary.length);
  for (let index = 0; index < binary.length; index += 1) bytes[index] = binary.charCodeAt(index);
  return bytes;
}

function encodeBase64(bytes: Uint8Array): string {
  let binary = '';
  const stride = 0x8000;
  for (let offset = 0; offset < bytes.length; offset += stride) {
    binary += String.fromCharCode(...bytes.subarray(offset, Math.min(offset + stride, bytes.length)));
  }
  return btoa(binary);
}

export async function openNativeOfficeSession(libraryId: string, noteId: string, editing: boolean, signal?: AbortSignal) {
  checkAbort(signal);
  return invoke<NativeOfficeView>('kb_native_office_open', { libraryId, noteId, editing });
}

export async function readNativeOfficeBytes(view: NativeOfficeView, signal?: AbortSignal) {
  checkAbort(signal);
  try {
    if (!Number.isSafeInteger(view.sizeBytes) || view.sizeBytes <= 0) throw new Error('Office 文件大小超出客户端支持范围。');
    const bytes = new Uint8Array(view.sizeBytes);
    let offset = 0;
    while (offset < bytes.byteLength) {
      checkAbort(signal);
      const chunk = await invoke<NativeOfficeChunk>('kb_native_office_read', {
        sessionId: view.sessionId,
        offset,
        length: Math.min(CHUNK_BYTES, bytes.byteLength - offset),
      });
      if (chunk.offset !== offset) throw new Error('Office 文件块偏移不连续。');
      const part = decodeBase64(chunk.base64);
      if (!part.length || part.length > CHUNK_BYTES || offset + part.length > bytes.byteLength) {
        throw new Error('Office 文件块长度与声明不匹配。');
      }
      bytes.set(part, offset);
      offset += part.length;
      if (chunk.eof !== (offset === bytes.byteLength)) throw new Error('Office 文件块结束标记与声明长度不匹配。');
    }
    checkAbort(signal);
    return bytes;
  } catch (error) {
    await invoke('kb_native_office_close', { sessionId: view.sessionId, discard: true }).catch(() => undefined);
    throw error;
  }
}

export async function openNativeOffice(libraryId: string, noteId: string, editing: boolean, signal?: AbortSignal) {
  const view = await openNativeOfficeSession(libraryId, noteId, editing, signal);
  try {
    const bytes = await readNativeOfficeBytes(view, signal);
    return { view, bytes };
  } catch (error) {
    await invoke('kb_native_office_close', { sessionId: view.sessionId, discard: true }).catch(() => undefined);
    throw error;
  }
}

export async function saveNativeOffice(view: NativeOfficeView, bytes: Uint8Array, signal?: AbortSignal) {
  if (!view.editing) throw new Error('当前文档为只读会话。');
  if (!bytes.byteLength) throw new Error('不能保存空的 Office 文档。');
  checkAbort(signal);
  const uploadId = await invoke<string>('kb_native_office_save_begin', {
    sessionId: view.sessionId,
    sizeBytes: bytes.byteLength,
  });
  try {
    for (let offset = 0; offset < bytes.byteLength; offset += CHUNK_BYTES) {
      checkAbort(signal);
      const end = Math.min(offset + CHUNK_BYTES, bytes.byteLength);
      const written = await invoke<number>('kb_native_office_save_write', {
        sessionId: view.sessionId,
        uploadId,
        offset,
        base64: encodeBase64(bytes.subarray(offset, end)),
      });
      if (written !== end) throw new Error('Office 保存分块未按预期写入。');
    }
    checkAbort(signal);
    return await invoke<NativeOfficeView>('kb_native_office_save_commit', { sessionId: view.sessionId, uploadId });
  } catch (error) {
    await invoke('kb_native_office_save_abort', { sessionId: view.sessionId, uploadId }).catch(() => undefined);
    throw error;
  }
}

export async function closeNativeOffice(view: NativeOfficeView, discard = false) {
  if (view.dirty && !discard) throw new Error('文档有未保存修改；请先保存或明确放弃。');
  await invoke<void>('kb_native_office_close', { sessionId: view.sessionId, discard });
}

export interface NativeXlsxSheet {
  name: string;
  rowCount: number;
  columnCount: number;
  dimensionKnown: boolean;
  hidden: boolean;
}

export interface NativeXlsxMeta {
  sheets: NativeXlsxSheet[];
  active: number;
  readOnlyReason: string | null;
}

export interface NativeXlsxCell {
  address: string;
  value: string;
  formula: string | null;
  style: number | null;
  kind: string;
}

export type NativeXlsxValue =
  | { kind: 'text'; value: string }
  | { kind: 'number'; value: string }
  | { kind: 'bool'; value: boolean }
  | { kind: 'formula'; value: string };

export async function readXlsxMeta(view: NativeOfficeView) {
  return invoke<NativeXlsxMeta>('kb_native_office_xlsx_meta', { sessionId: view.sessionId });
}

export async function readXlsxWindow(view: NativeOfficeView, sheet: number, top: number, left: number, height: number, width: number) {
  return invoke<NativeXlsxCell[]>('kb_native_office_xlsx_window', {
    sessionId: view.sessionId,
    sheet,
    top,
    left,
    height,
    width,
  });
}

export async function editXlsxCell(view: NativeOfficeView, sheet: number, address: string, value: NativeXlsxValue) {
  return invoke<NativeXlsxCell>('kb_native_office_xlsx_edit', {
    sessionId: view.sessionId,
    sheet,
    address,
    value,
  });
}

export async function discardXlsxEdits(view: NativeOfficeView) {
  return invoke<NativeOfficeView>('kb_native_office_xlsx_discard_edits', { sessionId: view.sessionId });
}

export async function saveXlsx(view: NativeOfficeView) {
  return invoke<NativeOfficeView>('kb_native_office_xlsx_save', { sessionId: view.sessionId });
}
