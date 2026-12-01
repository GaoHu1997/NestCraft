import { memo, forwardRef, useCallback, useEffect, useImperativeHandle, useLayoutEffect, useMemo, useRef, useState } from 'react';
import { Icon } from '@/components/icons';
import { FileTypeIcon, fileKindOf } from '@/components/file-type-icon';
import * as perf from '@/api/knowledge-performance';
import type { KnowledgeEntry } from '@/api/knowledge-performance';
import { DirectoryModel, directoryPathSegments, directoryUriAt, findDirectoryId, resolveTreeLead } from './performanceModel';
import './knowledge-performance.css';
import './zy-doc.css';

const ROW = 35;
const message = (error: unknown) => error instanceof Error ? error.message : String(error);
const terminal = new Set(['completed', 'cancelled', 'failed', 'interrupted']);
export interface KnowledgeTreeHandle { refresh: (parentUri?: string) => Promise<void>; }
export type DocCreateKind = "markdown" | "html" | "folder" | "diagram";
interface Props {
  libraryId: string; visible: boolean; model: DirectoryModel; selected: string | null; disabled?: boolean;
  onEntries: (parentId: string, entries: KnowledgeEntry[], complete: boolean) => void; onOpen: (entry: KnowledgeEntry) => void;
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
  const load = useCallback(async (parentId: string, append = false) => {
    if (!shown.current || !live.current) return;
    const page = model.page(parentId); if (page.loading || (append && !page.cursor)) return;
    const token = model.begin(parentId); refresh();
    try {
      const response = await perf.listChildren(libraryId, parentId, append ? page.cursor : null, 200, crypto.randomUUID());
      if (!live.current || !shown.current || page.request !== token) return;
      if (model.accept(parentId, token, response, append) && response.scanState === 'ready') callbacks.current.onEntries(parentId, response.items, response.complete && !append);
    } catch (error) { model.fail(parentId, token, message(error)); }
    refresh();
  }, [libraryId, model, refresh]);
  const rescan = useCallback(async (parentId: string) => {
    if (!live.current || callbacks.current.disabled) return;
    const page = model.page(parentId);
    if (page.taskId && !terminal.has(page.task?.phase ?? 'queued')) return;
    const token = model.begin(parentId); refresh();
    try {
      const task = await perf.scanDirectory(libraryId, parentId);
      if (!live.current || page.request !== token) return;
      if (task.libraryId !== libraryId || task.kind !== 'directory') throw new Error('目录任务身份不一致');
      page.taskId = task.id; page.task = task; page.state = 'pending'; page.loading = false; model.version++;
    } catch (error) {
      page.loading = false;
      page.error = message(error);
      page.errorKind = 'scan';
      model.version++;
    }
    refresh();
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
    if (parent === null) { await rescan(''); return; }
    if (!parent) {
      // Root refresh also revalidates every already-loaded subtree so source revisions propagate.
      for (const parentId of ['', ...[...model.pages.keys()].filter(id => id !== '')]) {
        await rescan(parentId);
      }
      return;
    }
    // The refreshed directory must be open so a newly created child row becomes visible.
    model.expanded.add(parent); model.version++; refresh();
    await rescan(parent);
  }, [locate, model, refresh, rescan]);
  useImperativeHandle(ref, () => ({ refresh: refreshTree }), [refreshTree]);

  useEffect(() => {
    live.current = true;
    return () => { live.current = false; model.invalidateRequests(); };
  }, [model]);
  useEffect(() => {
    if (!visible) { model.invalidateRequests(); return; }
    if (!model.pages.get('')?.taskId) void load('');
    let alive = true, timer: ReturnType<typeof setTimeout>;
    const poll = async () => {
      for (const [parentId, page] of model.pages) {
        if (!alive || !shown.current) break;
        if (!page.taskId || (page.task && terminal.has(page.task.phase))) continue;
        const taskId = page.taskId;
        try {
          const task = await perf.getTask(libraryId, taskId);
          if (!alive || !live.current || page.taskId !== taskId) continue;
          if (task.libraryId !== libraryId || task.id !== taskId || task.kind !== 'directory') throw new Error('返回的目录任务身份不一致');
          page.task = task; model.version++; refresh();
          if (task.phase === 'completed') {
            if (task.completedCoverage !== 'directory') { page.error = '任务未确认目录发布，请重试。'; page.errorKind = 'scan'; refresh(); }
            else { page.taskId = null; page.loading = false; await load(parentId); }
          } else if (terminal.has(task.phase)) {
            page.loading = false; page.error = task.error || (task.phase === 'cancelled' ? '目录盘点已取消，未发布新目录。' : '目录盘点未完成，请重试。'); page.errorKind = 'scan'; refresh();
          }
        } catch (error) { if (alive && live.current) { page.error = `任务状态读取失败：${message(error)}`; page.errorKind = 'scan'; refresh(); } }
      }
      if (alive && shown.current) timer = setTimeout(poll, 500);
    };
    void poll();
    return () => { alive = false; clearTimeout(timer); };
  }, [visible, libraryId, model, load, refresh]);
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
    if (focusKey && lead.key !== focusKey) { setFocusKey(lead.key); return; }
    const element = viewport.current;
    if (!focusKey || !element) return;
    if (lead.index * ROW < element.scrollTop) element.scrollTop = lead.index * ROW;
    else if ((lead.index + 1) * ROW > element.scrollTop + element.clientHeight) element.scrollTop = (lead.index + 1) * ROW - element.clientHeight;
  }, [lead, focusKey]);
  const start = Math.max(0, Math.floor(top / ROW) - 5), end = Math.min(rows.length, Math.ceil((top + height) / ROW) + 5);
  /** CR-123: a failed directory retries its failed stage; no text row or external retry button. */
  const retryDirectory = async (parentId: string) => {
    const page = model.page(parentId);
    if (page.loading) return;
    if (page.errorKind === 'scan') await rescan(parentId);
    else await load(parentId);
  };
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
        if (!nextParent) break;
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
    else { model.expanded.add(entry.id); if (!model.pages.has(entry.id)) void load(entry.id); }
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
  const rootBusy = root.loading || root.state === 'pending';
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
    <div className="kp-tree-tools"><span>已加载 {model.entries.size} 项</span><button type="button" className={`icon-btn kp-tree-refresh${root.error ? " error" : ""}`} aria-label="刷新目录" title={root.error ?? (rootBusy ? "正在刷新目录" : "刷新目录")} disabled={props.disabled || rootBusy} onClick={() => void refreshTree('')}><Icon name={rootBusy ? "loader" : root.error ? "alert" : "refresh"} size={14} className={rootBusy ? "kp-spin" : undefined} /></button></div>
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
              const childPage = entry.isDir && model.expanded.has(entry.id) ? model.pages.get(entry.id) : undefined;
              const childBusy = !!childPage && (childPage.loading || childPage.state === 'pending');
              return <div id={`kp-row-${encodeURIComponent(libraryId)}-${encodeURIComponent(row.key)}`} className={`kp-tree-entry ${props.selected === entry.noteId ? "selected" : ""}`} role="treeitem" aria-level={row.depth + 1} aria-selected={props.selected === entry.noteId} aria-expanded={entry.isDir ? model.expanded.has(entry.id) : undefined}
                draggable={!props.disabled} onDragStart={event => { event.dataTransfer.setData("application/x-zy-doc", entry.relativeUri); event.dataTransfer.effectAllowed = "move"; }}
                onDragOver={event => { if (entry.isDir) { event.preventDefault(); event.currentTarget.classList.add("zy-drop-target"); } }}
                onDragLeave={event => event.currentTarget.classList.remove("zy-drop-target")}
                onDrop={event => { event.preventDefault(); event.currentTarget.classList.remove("zy-drop-target"); const from = event.dataTransfer.getData("application/x-zy-doc"); const source = [...model.entries.values()].find(item => item.relativeUri === from); if (entry.isDir && source && source.relativeUri !== entry.relativeUri) callbacks.current.onMove?.(source, entry.relativeUri); }}>
                <button className="kp-tree-label" tabIndex={-1} title={entry.relativeUri} onClick={() => { reveal(row.key); viewport.current?.focus(); entry.isDir ? toggle(entry) : callbacks.current.onOpen(entry); }}>
                  {entry.isDir && <Icon name={model.expanded.has(entry.id) ? "chevronDown" : "chevronRight"} size={11} />}
                  <FileTypeIcon className="zy-doc-icon" kind={entry.isDir ? "folder" : fileKindOf(entry.relativeUri)} size={15} />
                  <span>{entry.title}</span>
                </button>
                {entry.isDir && childPage?.error ? <button type="button" className="kp-row-state error" title={childPage.error} aria-label={`目录读取失败，点击重试：${childPage.error}`} disabled={props.disabled} onClick={() => void retryDirectory(entry.id)}><Icon name="alert" size={12} /></button>
                  : entry.isDir && childBusy ? <span className="kp-row-state" role="status" title="正在读取目录" aria-label="正在读取目录"><Icon name="loader" size={12} className="kp-spin" /></span> : null}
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
