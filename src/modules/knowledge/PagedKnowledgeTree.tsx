import { memo, forwardRef, useCallback, useEffect, useImperativeHandle, useLayoutEffect, useMemo, useRef, useState } from 'react';
import { listen } from '@tauri-apps/api/event';
import { Icon } from '@/components/icons';
import { FileTypeIcon, fileKindOf } from '@/components/file-type-icon';
import * as perf from '@/api/knowledge-performance';
import type { KnowledgeEntry } from '@/api/knowledge-performance';
import { DirectoryModel, directoryPathSegments, directoryUriAt, findDirectoryId, resolveTreeLead } from './performanceModel';
import { isLibraryDocumentPath } from './documentLinks';
import './knowledge-performance.css';
import './zy-doc.css';

const ROW = 35;
const message = (error: unknown) => error instanceof Error ? error.message : String(error);
const retryable = /BUSY_RETRY|DIRECTORY_CHANGED|database is locked/;
export interface KnowledgeTreeHandle {
  refresh: (parentUri?: string) => Promise<void>;
  resolveFile: (relativeUri: string, current: () => boolean) => Promise<KnowledgeEntry | null>;
}
export type DocCreateKind = "markdown" | "html" | "folder" | "diagram";
interface Props {
  libraryId: string; visible: boolean; model: DirectoryModel; selected: string | null; disabled?: boolean;
  onEntries: (parentId: string, entries: KnowledgeEntry[], complete: boolean) => void; onOpen: (entry: KnowledgeEntry) => void;
  onSourceError?: (error: string | null) => void;
  onFolder: (entry: KnowledgeEntry) => void; onCreateFolder: (uri: string) => void; onCreateDocument: (uri: string) => void;
  onCreate?: (parentUri: string, kind: DocCreateKind) => void;
  canCreateDiagram?: boolean;
  onRename?: (entry: KnowledgeEntry) => void;
  onDelete?: (entry: KnowledgeEntry) => void;
  onMove?: (entry: KnowledgeEntry, parentUri: string) => void;
  onImport?: (parentUri: string) => void;
  onUpload?: (parentUri: string) => void;
  onCopy?: (entry: KnowledgeEntry) => void;
  onMigrate?: (entry: KnowledgeEntry) => void;
}

export const PagedKnowledgeTree = memo(forwardRef<KnowledgeTreeHandle, Props>(function PagedKnowledgeTree(props, ref) {
  const { libraryId, visible, model } = props;
  const callbacks = useRef(props); callbacks.current = props;
  const live = useRef(false), shown = useRef(visible); shown.current = visible;
  const [, setVersion] = useState(0);
  const [top, setTop] = useState(model.scrollTop), [height, setHeight] = useState(400), [focusKey, setFocusKey] = useState('');
  const [openMenu, setOpenMenu] = useState<{ key: string; kind: "add" | "more" } | null>(null);
  const leadIndex = useRef(0);
  const viewport = useRef<HTMLDivElement>(null);
  const refresh = useCallback(() => { if (live.current) setVersion(v => v + 1); }, []);
  const requests = useRef(new Map<string, Promise<void>>());
  const session = useRef(crypto.randomUUID());
  const load = useCallback((parentId: string, append = false): Promise<void> => {
    if (!shown.current || !live.current) return Promise.resolve();
    const existing = requests.current.get(parentId);
    if (existing) return existing;
    const page = model.page(parentId);
    if (append && !page.cursor) return Promise.resolve();
    const uri = parentId ? model.entries.get(parentId)?.relativeUri : '';
    if (uri === undefined) return Promise.resolve();
    const token = model.begin(parentId);
    const valid = () => live.current && shown.current && page.request === token;
    const request = (async () => {
      const read = async (cursor: string | null) => {
        for (let retry = 0; ; retry++) {
          try { return await perf.readLiveDirectory(libraryId, uri, cursor, session.current); }
          catch (error) {
            if (!valid() || retry >= 4 || !retryable.test(message(error))) throw error;
            await new Promise(resolve => window.setTimeout(resolve, 35 * (2 ** retry)));
          }
        }
      };
      try {
        let response;
        const wanted = page.ids.length + (append ? 1 : 0);
        try { response = await read(append ? page.cursor : null); }
        catch (error) {
          if (!append || !message(error).includes('CURSOR_EXPIRED') || !valid()) throw error;
          append = false;
          response = await read(null);
        }
        if (response.scanState !== 'ready') throw new Error(response.error ?? 'DIRECTORY_READ_FAILED');
        if (!append) {
          const items = [...response.items];
          while (valid() && response.nextCursor && items.length < wanted) {
            const next = await read(response.nextCursor);
            if (next.directoryRevision !== response.directoryRevision) throw new Error('DIRECTORY_CHANGED');
            items.push(...next.items);
            response = next;
          }
          response = { ...response, items };
        }
        if (!valid()) return;
        if (parentId === '') callbacks.current.onSourceError?.(null);
        const same = !append && page.ids.length === response.items.length && page.ids.every((id, i) => {
          const entry = model.entries.get(id), next = response.items[i];
          return entry?.id === next.id && entry.noteId === next.noteId && entry.relativeUri === next.relativeUri && entry.sourceRevision === next.sourceRevision;
        });
        const alreadyReady = page.state === 'ready';
        if (model.accept(parentId, token, response, append) && (!same || !alreadyReady)) {
          callbacks.current.onEntries(parentId, response.items, response.complete && !append);
          refresh();
        }
      } catch (error) {
        if (!valid()) return;
        const failure = message(error);
        model.fail(parentId, token, failure);
        if (parentId === '' && /SOURCE_UNAVAILABLE|LIBRARY_UNAVAILABLE|SOURCE_CHANGED/.test(failure)) {
          if (/LIBRARY_UNAVAILABLE|SOURCE_CHANGED/.test(failure)) {
            for (const id of [...page.ids]) model.removeSubtree(id);
            page.ids = []; page.cursor = null;
          }
          callbacks.current.onSourceError?.(failure);
        }
        refresh();
      }
    })().finally(() => {
      if (requests.current.get(parentId) === request) requests.current.delete(parentId);
    });
    requests.current.set(parentId, request);
    return request;
  }, [libraryId, model, refresh]);
  /** Resolve an arbitrary directory URI to its loaded page id, loading parents page by page. */
  const locate = useCallback(async (uri: string): Promise<string | null> => {
    const segments = directoryPathSegments(uri);
    let parentId = '';
    for (let index = 0; index < segments.length; index++) {
      if (model.page(parentId).state !== 'ready') {
        await load(parentId);
        if (model.page(parentId).state !== 'ready') return null;
      }
      const currentUri = directoryUriAt(segments, index);
      let found = findDirectoryId(model.entries.values(), currentUri);
      // A large directory may place the child on a later page; follow the cursor a bounded number of times.
      for (let pageCount = 0; !found && model.page(parentId).cursor && pageCount < 25; pageCount++) {
        if (model.page(parentId).loading) break;
        const before = model.page(parentId).cursor;
        await load(parentId, true);
        found = findDirectoryId(model.entries.values(), currentUri);
        if (model.page(parentId).cursor === before) break;
      }
      if (!found) return null;
      parentId = found;
    }
    return parentId;
  }, [load, model]);
  const refreshTree = useCallback(async (parentUri = '') => {
    const parent = await locate(parentUri);
    if (parent === null) { await load(''); return; }
    if (parent) { model.expanded.add(parent); model.version++; refresh(); }
    await load(parent);
  }, [load, locate, model, refresh]);
  // BUG-055: walk the same filtered parent chain/cursors as the visible tree. No guessed IDs,
  // fuzzy basename fallback, arbitrary-parent IPC or second live-directory watcher.
  const resolveFile = useCallback(async (uri: string, current: () => boolean): Promise<KnowledgeEntry | null> => {
    if (!isLibraryDocumentPath(uri)) throw new Error('链接路径受限');
    let parentId = '';
    const segments = uri.split('/');
    for (let index = 0; index < segments.length; index++) {
      if (!current() || !live.current || !shown.current) return null;
      const wanted = segments.slice(0, index + 1).join('/');
      if (model.page(parentId).state !== 'ready' || model.page(parentId).error) await load(parentId);
      if (requests.current.has(parentId)) await requests.current.get(parentId);
      let found: KnowledgeEntry | undefined;
      let rechecked = false;
      for (let pages = 0; pages <= 50; pages++) {
        if (!current() || !live.current || !shown.current) return null;
        const page = model.page(parentId);
        if (page.error || page.state !== 'ready') throw new Error(page.error ?? '目录尚未就绪');
        found = page.ids.map(id => model.entries.get(id)).find(entry => entry?.relativeUri === wanted);
        if (found) break;
        if (!page.cursor) {
          // A ready page may predate a just-created/external file; confirm against the live
          // directory once before declaring it missing, awaiting shared in-flight refreshes.
          if (rechecked) break;
          rechecked = true; await load(parentId); continue;
        }
        if (pages === 50) throw new Error('目标目录分页超出本次查找预算，请从文件树定位');
        const cursor = page.cursor;
        await load(parentId, true);
        if (model.page(parentId).cursor === cursor) throw new Error('目录分页未取得进展，请重试');
      }
      if (!found) return null;
      if (index === segments.length - 1) return found.isDir ? null : found;
      if (!found.isDir) return null;
      parentId = found.id;
    }
    return null;
  }, [load, model]);
  useImperativeHandle(ref, () => ({ refresh: refreshTree, resolveFile }), [refreshTree, resolveFile]);

  useEffect(() => {
    const entry = [...model.entries.values()].find(item => item.noteId === props.selected && !item.isDir);
    if (!entry) return;
    let parent = model.parents.get(entry.id), changed = false;
    while (parent) {
      if (!model.expanded.has(parent)) { model.expanded.add(parent); changed = true; }
      parent = model.parents.get(parent);
    }
    if (changed) { model.version++; refresh(); }
  }, [props.selected, model, model.version, refresh]);

  useEffect(() => {
    live.current = true;
    const token = session.current;
    return () => {
      live.current = false;
      model.invalidateRequests();
      requests.current.clear();
      void perf.closeLiveDirectory(libraryId, token).catch(() => undefined);
    };
  }, [libraryId, model]);
  useEffect(() => {
    if (!visible) { model.invalidateRequests(); requests.current.clear(); return; }
    let alive = true;
    let timer = 0;
    let pending: Set<string> | null = new Set();
    const recheck = async (parents: Set<string> | null, fallback = false) => {
      const targets = [...model.pages.keys()].filter(id => {
        if (id && !model.expanded.has(id)) return false;
        const uri = id ? model.entries.get(id)?.relativeUri : '';
        // At fallback cadence also re-arm watches that were lost while the root was unavailable.
        return uri !== undefined && (parents === null || parents.has(uri));
      });
      if ((parents === null || parents.has('')) && !targets.includes('')) targets.unshift('');
      for (const id of targets) {
        if (!alive || !shown.current) return;
        if (!fallback && requests.current.has(id)) await requests.current.get(id);
        if (alive && shown.current) await load(id);
      }
    };
    const focus = () => { void recheck(null); };
    const subscription = listen<{ libraryId: string; parents: string[] | null }>('kb-live-directory', ({ payload }) => {
      if (!alive || payload.libraryId !== libraryId) return;
      if (payload.parents === null) pending = null;
      else if (pending) for (const parent of payload.parents) pending.add(parent);
      window.clearTimeout(timer);
      timer = window.setTimeout(() => { const changes = pending; pending = new Set(); void recheck(changes); }, 85);
    });
    void subscription.catch(() => undefined).then(() => { if (alive) void recheck(null); });
    window.addEventListener('focus', focus);
    const fallback = window.setInterval(() => { if (document.visibilityState !== 'hidden') void recheck(null, true); }, 5000);
    return () => {
      alive = false;
      window.clearTimeout(timer);
      window.clearInterval(fallback);
      window.removeEventListener('focus', focus);
      void subscription.then(unlisten => unlisten()).catch(() => undefined);
    };
  }, [visible, libraryId, model, load]);
  useLayoutEffect(() => {
    const element = viewport.current; if (!element) return;
    element.scrollTop = model.scrollTop;
    const observer = new ResizeObserver(() => setHeight(element.clientHeight || 400)); observer.observe(element);
    return () => observer.disconnect();
  }, [model]);

  const rows = useMemo(() => model.rows(), [model, model.version]);
  // R05: resolve the keyboard lead by stable node key, never by a stale index.
  const lead = useMemo(() => resolveTreeLead(rows, focusKey, leadIndex.current), [rows, focusKey]);
  useEffect(() => {
    if (!lead) return;
    leadIndex.current = lead.index;
    // Paging and file events can update the logical keyboard lead. Only an
    // explicit navigation action should scroll it into view.
    if (focusKey && lead.key !== focusKey) setFocusKey(lead.key);
  }, [lead, focusKey]);
  const start = Math.max(0, Math.floor(top / ROW) - 5), end = Math.min(rows.length, Math.ceil((top + height) / ROW) + 5);
  // CR-123: directory pagination follows the viewport instead of a "load more" row.
  useEffect(() => {
    if (!visible) return;
    let cancelled = false;
    const run = async () => {
      while (!cancelled && live.current && shown.current) {
        const currentRows = model.rows();
        if (!currentRows.length) break;
        const reachable = new Set<string>(['']);
        for (const row of currentRows) if (row.entry?.isDir && model.expanded.has(row.entry.id)) reachable.add(row.entry.id);
        const element = viewport.current;
        const scrollTop = element?.scrollTop ?? model.scrollTop;
        const viewHeight = element?.clientHeight ?? height;
        let nextParent: string | null = null;
        for (const parentId of reachable) {
          const page = model.page(parentId);
          if (!page.cursor || page.loading || page.error) continue;
          let last = -1;
          for (let index = currentRows.length - 1; index >= 0; index--) if (currentRows[index].parentId === parentId) { last = index; break; }
          if (last >= 0 && (last + 1) * ROW <= scrollTop + viewHeight + ROW * 4) { nextParent = parentId; break; }
        }
        if (nextParent === null) break;
        const before = model.page(nextParent).cursor;
        await load(nextParent, true);
        if (model.page(nextParent).cursor === before) break;
      }
    };
    const timer = window.setTimeout(() => { void run(); }, 0);
    return () => { cancelled = true; window.clearTimeout(timer); };
  }, [visible, model, model.version, load, top, height]);
  const toggle = (entry: KnowledgeEntry) => {
    if (model.expanded.has(entry.id)) model.expanded.delete(entry.id);
    else { model.expanded.add(entry.id); void load(entry.id); }
    model.version++; refresh(); callbacks.current.onFolder(entry);
  };
  const reveal = (key: string) => {
    const at = rows.findIndex(r => r.key === key);
    if (at < 0) return;
    leadIndex.current = at; setFocusKey(key);
    const element = viewport.current;
    if (!element) return;
    if (at * ROW < element.scrollTop) element.scrollTop = at * ROW;
    else if ((at + 1) * ROW > element.scrollTop + element.clientHeight) element.scrollTop = (at + 1) * ROW - element.clientHeight;
  };
  const root = model.page('');
  return <div className="kp-tree-panel">
    <div className="zy-folder-bar">
      <span className="label">空间目录</span>
      {!props.disabled && <span className="zy-menu">
        <button type="button" aria-label="新建" title="新建" onClick={() => setOpenMenu(current => current?.key === "" && current.kind === "add" ? null : { key: "", kind: "add" })}><Icon name="plus" size={14} /></button>
        {openMenu?.key === "" && openMenu.kind === "add" && <span className="zy-menu-pop" role="menu">
          <button type="button" onClick={() => { setOpenMenu(null); callbacks.current.onCreate?.("", "html"); }}><Icon name="fileHtml" size={14} style={{ color: "#498ba7" }} /> 新建富文本</button>
          <button type="button" onClick={() => { setOpenMenu(null); callbacks.current.onCreate?.("", "markdown"); }}><Icon name="fileMarkdown" size={14} style={{ color: "#558ff2" }} /> 新建Markdown</button>
          {props.canCreateDiagram && <button type="button" onClick={() => { setOpenMenu(null); callbacks.current.onCreate?.("", "diagram"); }}><Icon name="branch" size={14} /> 新建绘图</button>}
          <button type="button" onClick={() => { setOpenMenu(null); callbacks.current.onCreate?.("", "folder"); }}><Icon name="folderOpen" size={14} style={{ color: "#ffd149" }} /> 新建文件夹</button>
          <button type="button" onClick={() => { setOpenMenu(null); callbacks.current.onUpload?.(""); }}><Icon name="upload" size={14} /> 上传</button>
        </span>}
      </span>}
    </div>
    <div ref={viewport} className="kp-tree-viewport" role="tree" tabIndex={0} aria-label="知识文件树（按目录分页）" aria-busy={root.loading || root.state === 'pending'}
      aria-activedescendant={lead && rows.slice(start, end).some(r => r.key === lead.key) ? `kp-row-${encodeURIComponent(libraryId)}-${encodeURIComponent(lead.key)}` : undefined}
      onScroll={event => { model.scrollTop = event.currentTarget.scrollTop; setTop(model.scrollTop); }}
      onKeyDown={event => {
        if (event.target !== event.currentTarget || !rows.length) return;
        const resolved = resolveTreeLead(rows, focusKey, leadIndex.current);
        const at = focusKey && resolved ? resolved.index : -1;
        const active = at >= 0 ? rows[at] : undefined;
        const focusable = (from: number, direction: number) => {
          for (let index = from + direction; index >= 0 && index < rows.length; index += direction) if (rows[index].kind !== 'status') return index;
          return -1;
        };
        const edge = (fromEnd: boolean) => {
          for (let index = fromEnd ? rows.length - 1 : 0; index >= 0 && index < rows.length; index += fromEnd ? -1 : 1) if (rows[index].kind !== 'status') return index;
          return -1;
        };
        let next = at;
        if (event.key === 'ArrowDown') next = focusable(at, 1);
        else if (event.key === 'ArrowUp') next = at < 0 ? edge(false) : focusable(at, -1);
        else if (event.key === 'Home') next = edge(false);
        else if (event.key === 'End') next = edge(true);
        else if (event.key === 'ArrowRight' && active?.entry?.isDir) { event.preventDefault(); if (!model.expanded.has(active.entry.id)) toggle(active.entry); return; }
        else if (event.key === 'ArrowLeft' && active) { event.preventDefault(); const entry = active.entry; if (entry?.isDir && model.expanded.has(entry.id)) toggle(entry); else if (active.parentId) reveal(active.parentId); return; }
        else if (event.key === 'Enter' && active) { event.preventDefault(); if (active.entry) active.entry.isDir ? toggle(active.entry) : callbacks.current.onOpen(active.entry); return; }
        else return;
        if (next < 0) { event.preventDefault(); return; }
        event.preventDefault(); reveal(rows[next].key);
      }}>
      <div className="kp-tree-spacer" style={{ height: rows.length * ROW }}>
        {rows.slice(start, end).map((row, offset) => {
          const entry = row.entry;
          return <div className={`kp-tree-slot ${focusKey === row.key ? 'keyboard-focus' : ''}`} key={row.key} style={{ top: (start + offset) * ROW, paddingLeft: row.depth * 14 }}>
            {entry ? (() => {
              const createParent = entry.isDir ? entry.relativeUri : entry.relativeUri.includes("/") ? entry.relativeUri.slice(0, entry.relativeUri.lastIndexOf("/")) : "";
              return <div id={`kp-row-${encodeURIComponent(libraryId)}-${encodeURIComponent(row.key)}`} className={`kp-tree-entry ${props.selected === entry.noteId ? "selected" : ""}`} role="treeitem" aria-level={row.depth + 1} aria-selected={props.selected === entry.noteId} aria-expanded={entry.isDir ? model.expanded.has(entry.id) : undefined}
                draggable={!props.disabled} onDragStart={event => { event.dataTransfer.setData("application/x-zy-doc", entry.relativeUri); event.dataTransfer.effectAllowed = "move"; }}
                onDragOver={event => { if (entry.isDir) { event.preventDefault(); event.currentTarget.classList.add("zy-drop-target"); } }}
                onDragLeave={event => event.currentTarget.classList.remove("zy-drop-target")}
                onDrop={event => { event.preventDefault(); event.currentTarget.classList.remove("zy-drop-target"); const from = event.dataTransfer.getData("application/x-zy-doc"); const source = [...model.entries.values()].find(item => item.relativeUri === from); if (entry.isDir && source && source.relativeUri !== entry.relativeUri) callbacks.current.onMove?.(source, entry.relativeUri); }}>
                <button className="kp-tree-label" tabIndex={-1} title={entry.relativeUri} onClick={() => { reveal(row.key); viewport.current?.focus({ preventScroll: true }); entry.isDir ? toggle(entry) : callbacks.current.onOpen(entry); }}>
                  {entry.isDir && <Icon name={model.expanded.has(entry.id) ? "chevronDown" : "chevronRight"} size={11} />}
                  <FileTypeIcon className="zy-doc-icon" kind={entry.isDir ? "folder" : fileKindOf(entry.relativeUri)} size={15} />
                  <span>{entry.title}</span>
                </button>
                {!props.disabled && <div className="zy-page-action" onClick={event => event.stopPropagation()}>
                  <span className="zy-menu">
                    <button type="button" aria-label="新建" title="新建" onClick={() => setOpenMenu(current => current?.key === row.key && current.kind === "add" ? null : { key: row.key, kind: "add" })}><Icon name="plus" size={14} /></button>
                    {openMenu?.key === row.key && openMenu.kind === "add" && <span className="zy-menu-pop" role="menu">
                      <button type="button" onClick={() => { setOpenMenu(null); callbacks.current.onCreate?.(createParent, "html"); }}><Icon name="fileHtml" size={14} style={{ color: "#498ba7" }} /> 新建富文本</button>
                      <button type="button" onClick={() => { setOpenMenu(null); callbacks.current.onCreate?.(createParent, "markdown"); }}><Icon name="fileMarkdown" size={14} style={{ color: "#558ff2" }} /> 新建Markdown</button>
                      {props.canCreateDiagram && <button type="button" onClick={() => { setOpenMenu(null); callbacks.current.onCreate?.(createParent, "diagram"); }}><Icon name="branch" size={14} /> 新建绘图</button>}
                      <button type="button" onClick={() => { setOpenMenu(null); callbacks.current.onCreate?.(createParent, "folder"); }}><Icon name="folderOpen" size={14} style={{ color: "#ffd149" }} /> 新建文件夹</button>
                      <button type="button" onClick={() => { setOpenMenu(null); callbacks.current.onUpload?.(createParent); }}><Icon name="upload" size={14} /> 上传</button>
                    </span>}
                  </span>
                  <span className="zy-menu">
                    <button type="button" aria-label="更多" title="更多" onClick={() => setOpenMenu(current => current?.key === row.key && current.kind === "more" ? null : { key: row.key, kind: "more" })}><Icon name="more" size={14} /></button>
                    {openMenu?.key === row.key && openMenu.kind === "more" && <span className="zy-menu-pop zy-more-pop" role="menu">
                      <button type="button" onClick={() => { setOpenMenu(null); callbacks.current.onRename?.(entry); }}><Icon name="edit" size={13} /> 重命名</button>
                      <span className="zy-submenu">
                        <button type="button"><Icon name="branch" size={13} /> 移动文档</button>
                        <span className="zy-submenu-pop">
                          <button type="button" onClick={() => { setOpenMenu(null); callbacks.current.onCopy?.(entry); }}><Icon name="copy" size={13} /> 复制文档</button>
                          <button type="button" onClick={() => { setOpenMenu(null); callbacks.current.onMigrate?.(entry); }}><Icon name="arrowRight" size={13} /> 迁移文档</button>
                        </span>
                      </span>
                      <button type="button" className="danger" onClick={() => { setOpenMenu(null); callbacks.current.onDelete?.(entry); }}><Icon name="trash" size={13} /> 删除</button>
                    </span>}
                  </span>
                </div>}
              </div>;
            })() : null}
          </div>;
        })}
      </div>
    </div>
  </div>;
}));
