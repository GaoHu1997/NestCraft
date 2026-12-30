import { Icon } from "@/components/icons";
import { useCallback, useEffect, useId, useMemo, useRef, useState, type ReactNode } from "react";
import * as perf from "@/api/editor-performance";
import * as fsOps from "@/api/fs-ops";
import { Confirm, Empty, useToast } from "@/components/ui";
import { FileContextMenu, type ContextMenuEntry } from "./FileContextMenu";
import { FileTypeIcon } from "./FileTypeIcon";
import { Icon as EditorIcon, fileIconName } from "./icons";
import { folderIconFor } from "./folder-icons";
import { copyNameCandidate, getFileClipboard, invalidNameReason, joinRel, ROOT, setFileClipboard, splitExtension, writeClipboardText } from "./file-ops";
import { virtualRange } from "./performance-model";
import { DirectoryTreeSession, type TreeNode } from "./directory-session";
import "./file-tree-menu.css";

type Node = TreeNode;
type Row = { kind: "node"; node: Node; depth: number } | { kind: "more"; parent: string; depth: number; loading: boolean; error?: string } | { kind: "inline"; depth: number };
interface InlineState { kind: "file" | "dir" | "rename"; parent: string; path?: string; value: string; error: string; isDir: boolean }
interface MenuState { x: number; y: number; node: Node | null }
const err = (e: unknown) => e instanceof Error ? e.message : String(e);
const rowKey = (row: Row) => row.kind === "node" ? row.node.path : row.kind === "more" ? `more:${row.parent}` : "inline";

function highlightQueryNodes(text: string, q: string): ReactNode[] {
  if (!q) return [text];
  const lower = text.toLowerCase();
  const needle = q.toLowerCase();
  const out: ReactNode[] = [];
  let from = 0, idx = 0;
  while (out.length < 80 && (idx = lower.indexOf(needle, from)) >= 0) {
    if (idx > from) out.push(text.slice(from, idx));
    out.push(<mark key={`${idx}`} className="cda-find-mark">{text.slice(idx, idx + needle.length)}</mark>);
    from = idx + needle.length;
  }
  if (from < text.length) out.push(text.slice(from));
  return out;
}

function displayRelative(rootUri: string, path: string): string {
  const norm = path.replace(/\\/g, "/");
  const base = rootUri.replace(/\\/g, "/").replace(/\/+$/, "");
  return base && norm.toLowerCase().startsWith(`${base.toLowerCase()}/`) ? norm.slice(base.length + 1) : norm;
}

/** UI-CR055-FEAT007-v1: one directory page per expansion, viewport-only DOM. */
export function FileTree({ rootUri, onOpenFile, onLocateFile, onPathRemoved, onPathRenamed, singleClickOpen = false, previewOpen = false, onSingleClickOpenChange, session }: {
  rootUri: string;
  onOpenFile: (path: string, opts?: { preview?: boolean }) => void;
  onLocateFile?: (path: string, line: number) => void;
  onPathRemoved?: (paths: string[]) => void;
  onPathRenamed?: (from: string, to: string) => void;
  singleClickOpen?: boolean;
  previewOpen?: boolean;
  onSingleClickOpenChange?: (value: boolean) => void;
  session?: DirectoryTreeSession;
}) {
  const toast = useToast();
  const treeId = useId();
  const tree = useMemo(() => session ?? new DirectoryTreeSession((path, cursor) => perf.directoryPage(rootUri, path, cursor)), [rootUri, session]);
  const store = { current: tree.nodes };
  const root = { current: tree.root };
  const generation = useRef(0);
  const [version, setVersion] = useState(0);
  const [scrollTop, setScrollTop] = useState(0);
  const [height, setHeight] = useState(600);
  const [selected, setSelected] = useState<string | null>(null);
  const [focusKey, setFocusKey] = useState<string | null>(null);
  const viewport = useRef<HTMLDivElement>(null);
  const [searchOpen, setSearchOpen] = useState(false);
  const [query, setQuery] = useState("");
  const [searchedQuery, setSearchedQuery] = useState("");
  const [hits, setHits] = useState<perf.SearchHit[]>([]);
  const [searchInfo, setSearchInfo] = useState("输入关键词后按 Enter 或点击搜索");
  const [searching, setSearching] = useState(false);
  const searchInputRef = useRef<HTMLInputElement>(null);
  const [inline, setInline] = useState<InlineState | null>(null);
  const [menu, setMenu] = useState<MenuState | null>(null);
  const [deleteTarget, setDeleteTarget] = useState<Node | null>(null);
  const inlineRef = useRef<HTMLInputElement>(null);
  const singleOpens = singleClickOpen || previewOpen;
  const request = useRef<{ id: string; root: string } | null>(null);
  const pollTimer = useRef<ReturnType<typeof setTimeout>>();
  const refresh = useCallback(() => setVersion(v => v + 1), []);

  const load = useCallback((parent: string, reset = false) => reset ? tree.refresh(parent) : tree.next(parent), [tree]);

  const cancelSearch = useCallback((feedback = true) => {
    clearTimeout(pollTimer.current);
    const old = request.current; request.current = null;
    if (old) void perf.cancel(old.root, old.id).catch(() => {});
    if (feedback) { setSearching(false); setSearchInfo("已请求取消 · 保留已返回结果"); }
  }, []);

  useEffect(() => {
    generation.current++;
    const unsubscribe = tree.subscribe(refresh);
    setScrollTop(tree.view.scrollTop); setFocusKey(tree.view.focusKey); setSelected(tree.view.selected);
    setSearchOpen(false); setHits([]); setQuery(""); setSearchedQuery(""); setSearching(false);
    setInline(null); setMenu(null); setDeleteTarget(null);
    if (viewport.current) viewport.current.scrollTop = tree.view.scrollTop;
    void tree.ensure(ROOT);
    return () => { generation.current++; unsubscribe(); cancelSearch(false); if (!session) tree.dispose(); };
  }, [tree, session, refresh, cancelSearch]);
  useEffect(() => { tree.view.scrollTop = scrollTop; tree.view.selected = selected; tree.view.focusKey = focusKey; }, [tree, scrollTop, selected, focusKey]);
  useEffect(() => {
    const element = viewport.current; if (!element) return;
    const measure = () => setHeight(element.clientHeight || 600);
    const observer = new ResizeObserver(measure); observer.observe(element); measure(); return () => observer.disconnect();
  }, [searchOpen]);

  useEffect(() => {
    if (!inline) return;
    const element = inlineRef.current; if (!element) return;
    element.focus();
    if (inline.kind === "rename") {
      const base = splitExtension(element.value).base;
      try { element.setSelectionRange(0, base.length); } catch { /* 选区不可用则忽略 */ }
    }
    // 仅在开始行内输入（类型/父目录/路径变化）时聚焦并预选主名，输入过程中不重复聚焦。
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [inline?.kind, inline?.parent, inline?.path]);

  const buildRows = useCallback((current: InlineState | null): Row[] => {
    const out: Row[] = [];
    const walk = (parent: string, depth: number) => {
      const d = parent === ROOT ? root.current : store.current.get(parent); if (!d) return;
      if (current && current.kind !== "rename" && current.parent === parent) out.push({ kind: "inline", depth });
      for (const id of d.children) {
        const n = store.current.get(id); if (!n) continue;
        if (current && current.kind === "rename" && current.path === n.path) { out.push({ kind: "inline", depth }); continue; }
        out.push({ kind: "node", node: n, depth });
        if (n.isDir && n.expanded) walk(n.path, depth + 1);
      }
      if (d.cursor || (parent !== ROOT && (d.loading || d.error))) out.push({ kind: "more", parent, depth, loading: d.loading, error: d.error });
    };
    walk(ROOT, 0);
    // 刷新删除目标或用户折叠祖先时，仍保留同一个输入节点与正在编辑的名称。
    if (current && !out.some(row => row.kind === "inline")) out.unshift({ kind: "inline", depth: 0 });
    return out;
  }, [tree]);
  const rows = useMemo(() => buildRows(inline), [buildRows, version, inline]);
  const focus = Math.max(0, rows.findIndex(row => rowKey(row) === focusKey));
  const baseRange = virtualRange(rows.length, scrollTop, height);
  const inlineRowIndex = inline ? rows.findIndex(row => row.kind === "inline") : -1;
  const range = baseRange;
  // 编辑行只额外挂载自身，不能把它与可视区域之间的数千行都展开。
  const indices = Array.from({ length: range.end - range.start }, (_, n) => range.start + n);
  if (inlineRowIndex >= 0 && !indices.includes(inlineRowIndex)) indices.push(inlineRowIndex);
  const refreshTree = () => tree.refreshLoaded();
  const toggle = (n: Node) => { tree.setExpanded(n.path, !n.expanded); if (n.expanded) void tree.ensure(n.path); };
  const pickMore = async (row: Row) => {
    if (row.kind !== "more" || row.loading) return;
    const d = row.parent === ROOT ? root.current : store.current.get(row.parent);
    const before = d?.children.length ?? 0;
    await load(row.parent, !!row.error);
    const first = d?.children[row.error ? 0 : before]; if (first) setFocusKey(first);
  };
  const selectedNode = () => {
    if (selected) { const n = store.current.get(selected); if (n) return n; }
    const row = rows[focus]; return row && row.kind === "node" ? row.node : null;
  };
  const removeSubtree = (path: string, parent: string) => tree.removeSubtree(path, parent);
  const validateName = (name: string, parent: string, renameFrom?: string) => {
    const reason = invalidNameReason(name);
    if (reason) return reason;
    const d = parent === ROOT ? root.current : store.current.get(parent);
    if (d) for (const id of d.children) { const n = store.current.get(id); if (!n || n.path === renameFrom) continue; if (n.name === name) return "该目录已存在同名项"; }
    return "";
  };
  const startInline = (next: InlineState) => {
    const idx = buildRows(next).findIndex(r => r.kind === "inline");
    const el = viewport.current;
    if (el && idx >= 0) {
      const top = idx * 26;
      if (top < el.scrollTop) el.scrollTop = top;
      else if (top + 26 > el.scrollTop + el.clientHeight) el.scrollTop = top + 26 - el.clientHeight;
      setScrollTop(el.scrollTop);
    }
    setInline(next);
  };
  const beginCreate = (parent: string, kind: "file" | "dir") => {
    setMenu(null);
    if (parent !== ROOT) {
      const d = store.current.get(parent);
      if (d) { if (!d.expanded) d.expanded = true; if (!d.loaded && !d.loading) void load(parent); refresh(); }
    }
    startInline({ kind, parent, value: "", error: "", isDir: kind === "dir" });
  };
  const beginRename = (node: Node) => {
    setMenu(null);
    startInline({ kind: "rename", parent: node.parent, path: node.path, value: node.name, error: "", isDir: node.isDir });
  };
  const cancelInline = () => setInline(null);
  const commitInline = async () => {
    const s = inline; if (!s) return;
    const operationGeneration = generation.current;
    const current = () => generation.current === operationGeneration;
    const error = validateName(s.value, s.parent, s.kind === "rename" ? s.path : undefined);
    if (error) { setInline({ ...s, error }); inlineRef.current?.focus(); return; }
    const rel = joinRel(s.parent, s.value);
    if (s.kind === "rename") {
      const from = s.path ?? "";
      if (rel === from) { setInline(null); return; }
      const name = s.value;
      try {
        await fsOps.renamePath(rootUri, from, rel);
        if (!current()) return;
        setInline(null);
        tree.removeSubtree(from, s.parent);
        await tree.refreshParents([s.parent]);
        if (!current()) return;
        setSelected(rel); setFocusKey(rel);
        onPathRenamed?.(from, rel);
        toast(`已重命名为 ${name}`, "info");
      } catch (e) { if (current()) { setInline({ ...s, error: err(e) }); inlineRef.current?.focus(); } }
    } else {
      const name = s.value;
      try {
        if (s.kind === "dir") await fsOps.createDir(rootUri, rel); else await fsOps.createFile(rootUri, rel);
        if (!current()) return;
        setInline(null);
        await tree.refreshParents([s.parent]);
        if (!current()) return;
        setSelected(rel); setFocusKey(rel);
        if (s.kind === "file") onOpenFile(rel);
        toast(s.kind === "dir" ? `已新建文件夹 ${name}` : `已新建文件 ${name}`, "info");
      } catch (e) { if (current()) { setInline({ ...s, error: err(e) }); inlineRef.current?.focus(); } }
    }
  };
  const openDelete = (node: Node) => { setMenu(null); setDeleteTarget(node); };
  const confirmDelete = async () => {
    const node = deleteTarget; if (!node) return;
    const operationGeneration = generation.current;
    setDeleteTarget(null);
    try {
      await fsOps.deletePath(rootUri, node.path);
      if (generation.current !== operationGeneration) return;
      removeSubtree(node.path, node.parent);
      await tree.refreshParents([node.parent]);
      if (generation.current !== operationGeneration) return;
      if (selected === node.path) setSelected(null);
      onPathRemoved?.([node.path]);
      toast(`已删除 ${node.path}`, "info");
    } catch (e) {
      if (generation.current !== operationGeneration) return;
      const message = err(e);
      toast(message.includes("目录非空") ? `目录非空：只能删除空目录（${node.path}）` : `删除失败：${message}`, "err");
    }
  };
  const parentOf = (path: string) => { const i = path.lastIndexOf("/"); return i < 0 ? ROOT : path.slice(0, i); };
  const absolutePath = (rel: string) => {
    if (/^(?:[A-Za-z]:[\\/]|\\\\|\/)/.test(rel)) return rel;
    const base = rootUri.replace(/[\\/]+$/, "");
    const sep = base.includes("\\") ? "\\" : "/";
    return rel ? `${base}${sep}${rel.replace(/\//g, sep)}` : base;
  };
  const copyNode = (node: Node, mode: "copy" | "cut") => {
    setFileClipboard({ mode, path: node.path, name: node.name, isDir: node.isDir });
  };
  const copyNodeText = async (kind: "abs" | "rel" | "name", node: Node) => {
    const text = kind === "abs" ? absolutePath(node.path) : kind === "rel" ? node.path : node.name;
    const ok = await writeClipboardText(text);
    toast(ok ? `已复制：${text}` : "复制失败：系统剪贴板不可用", ok ? "info" : "warn");
  };
  const revealNode = async (node: Node) => {
    try { await fsOps.revealPath(rootUri, node.path); }
    catch (e) { toast(`无法在资源管理器中显示：${err(e)}`, "err"); }
  };
  const collapseAll = () => {
    for (const n of tree.nodes.values()) if (n.isDir && n.expanded) n.expanded = false;
    tree.publish();
    refresh();
  };
  const nextAvailableName = async (parent: string, name: string, isDir: boolean) => {
    for (let i = 0; i < 200; i++) {
      const candidate = copyNameCandidate(name, isDir, i);
      let exists = false;
      try { exists = await fsOps.pathExists(rootUri, joinRel(parent, candidate)); } catch { exists = false; }
      if (!exists) return candidate;
    }
    throw new Error("目标目录存在过多同名副本");
  };
  const performPaste = async (targetDir: string) => {
    const clip = getFileClipboard();
    if (!clip) { toast("剪贴板为空", "info"); return; }
    if (clip.isDir && (clip.path === targetDir || targetDir.startsWith(`${clip.path}/`))) {
      toast("不能将目录移动或复制到其自身或其子目录中", "warn");
      return;
    }
    const sourceParent = parentOf(clip.path);
    if (clip.mode === "cut" && targetDir === sourceParent) {
      setFileClipboard(null); toast("已在当前目录，无需移动", "info"); return;
    }
    const operationGeneration = generation.current;
    const current = () => generation.current === operationGeneration;
    try {
      const destName = await nextAvailableName(targetDir, clip.name, clip.isDir);
      if (!current()) return;
      const destRel = joinRel(targetDir, destName);
      if (clip.mode === "cut") {
        await fsOps.renamePath(rootUri, clip.path, destRel);
        if (!current()) return;
        setFileClipboard(null);
        tree.removeSubtree(clip.path, sourceParent);
        await tree.refreshParents([sourceParent, targetDir]);
        if (!current()) return;
        onPathRenamed?.(clip.path, destRel);
        toast(`已移动到 ${destRel}`, "info");
      } else {
        await fsOps.copyPath(rootUri, clip.path, destRel);
        if (!current()) return;
        await tree.refreshParents([targetDir]);
        if (!current()) return;
        toast(`已复制到 ${destRel}`, "info");
      }
      setSelected(destRel); setFocusKey(destRel);
    } catch (e) {
      if (current()) toast(clip.mode === "cut" ? `移动失败：${err(e)}` : `复制失败：${err(e)}`, "err");
    }
  };
  const menuEntries = (node: Node | null): ContextMenuEntry[] => {
    const hasClip = !!getFileClipboard();
    const pathItems: ContextMenuEntry[] = [
      { kind: "item", key: "copyAbs", label: "复制绝对路径", icon: "copy" },
      { kind: "item", key: "copyRel", label: "复制相对路径", icon: "copy" },
      { kind: "item", key: "copyName", label: "复制文件名", icon: "copy" },
    ];
    if (!node) return [
      ...(onSingleClickOpenChange ? [{ kind: "item" as const, key: "singleOpen", label: "单击打开", icon: "check", checked: singleClickOpen }, { kind: "sep" as const }] : []),
      { kind: "item", key: "newFile", label: "新建文件", icon: "filePlus" },
      { kind: "item", key: "newDir", label: "新建文件夹", icon: "folderPlus" },
      { kind: "sep" },
      { kind: "item", key: "paste", label: "粘贴", disabled: !hasClip },
      { kind: "sep" },
      { kind: "item", key: "collapseAll", label: "全部折叠", icon: "collapse" },
      { kind: "item", key: "refresh", label: "刷新", icon: "refresh" },
    ];
    if (!node.isDir) return [
      { kind: "item", key: "openFile", label: "在编辑器中打开", icon: "external" },
      { kind: "sep" },
      { kind: "item", key: "cut", label: "剪切" },
      { kind: "item", key: "copy", label: "复制", icon: "copy" },
      ...pathItems,
      { kind: "sep" },
      { kind: "item", key: "rename", label: "重命名", icon: "edit" },
      { kind: "item", key: "delete", label: "删除", icon: "trash", danger: true },
      { kind: "sep" },
      { kind: "item", key: "reveal", label: "在资源管理器中显示", icon: "external" },
      { kind: "item", key: "reload", label: "从磁盘重新加载", icon: "refresh" },
    ];
    return [
      { kind: "item", key: "newFile", label: "新建文件", icon: "filePlus" },
      { kind: "item", key: "newDir", label: "新建文件夹", icon: "folderPlus" },
      { kind: "sep" },
      { kind: "item", key: "cut", label: "剪切" },
      { kind: "item", key: "copy", label: "复制", icon: "copy" },
      { kind: "item", key: "paste", label: "粘贴", disabled: !hasClip },
      ...pathItems,
      { kind: "sep" },
      { kind: "item", key: "rename", label: "重命名", icon: "edit" },
      { kind: "item", key: "delete", label: "删除", icon: "trash", danger: true },
      { kind: "sep" },
      { kind: "item", key: "reveal", label: "在资源管理器中显示", icon: "external" },
      { kind: "item", key: "reload", label: "从磁盘重新加载", icon: "refresh" },
    ];
  };
  const handleMenuSelect = (key: string) => {
    const node = menu?.node ?? null;
    setMenu(null);
    if (!node) {
      if (key === "singleOpen") onSingleClickOpenChange?.(!singleClickOpen);
      else if (key === "newFile") beginCreate(ROOT, "file");
      else if (key === "newDir") beginCreate(ROOT, "dir");
      else if (key === "paste") void performPaste(ROOT);
      else if (key === "collapseAll") collapseAll();
      else if (key === "refresh") void refreshTree();
      return;
    }
    if (key === "openFile") onOpenFile(node.path);
    else if (key === "newFile") beginCreate(node.isDir ? node.path : node.parent, "file");
    else if (key === "newDir") beginCreate(node.isDir ? node.path : node.parent, "dir");
    else if (key === "paste") void performPaste(node.isDir ? node.path : node.parent);
    else if (key === "cut") copyNode(node, "cut");
    else if (key === "copy") copyNode(node, "copy");
    else if (key === "copyAbs" || key === "copyRel" || key === "copyName") void copyNodeText(key === "copyAbs" ? "abs" : key === "copyRel" ? "rel" : "name", node);
    else if (key === "rename") beginRename(node);
    else if (key === "delete") openDelete(node);
    else if (key === "reveal") void revealNode(node);
    else if (key === "refresh" || key === "reload") void load(node.isDir ? node.path : node.parent, true);
  };
  const reveal = (index: number) => {
    const next = Math.max(0, Math.min(rows.length - 1, index)); if (rows[next]) setFocusKey(rowKey(rows[next]));
    const el = viewport.current; if (!el) return;
    if (next * 26 < el.scrollTop) el.scrollTop = next * 26;
    else if ((next + 1) * 26 > el.scrollTop + el.clientHeight) el.scrollTop = (next + 1) * 26 - el.clientHeight;
  };
  const runSearch = async () => {
    const q = query.trim(); if (!q) return;
    cancelSearch(false); setHits([]); setSearchedQuery(q); setSearchInfo("搜索中…"); setSearching(true);
    const current = { id: crypto.randomUUID(), root: rootUri }; request.current = current;
    let ack: number | null = null;
    try { await perf.searchStart(rootUri, q, current.id); }
    catch (e) { if (request.current === current) { request.current = null; setSearching(false); setSearchInfo(`搜索失败：${err(e)}`); } return; }
    if (request.current !== current) { void perf.cancel(current.root, current.id); return; }
    const poll = async () => {
      if (request.current !== current) return;
      try {
        const result = await perf.searchPoll(current.root, current.id, ack);
        if (request.current !== current) return;
        const batch = result.batches.filter(b => ack === null || b.seq > ack);
        if (batch.length) { ack = batch[batch.length - 1].seq; setHits(old => [...old, ...batch.flatMap(b => b.hits)]); }
        const coverage = result.limited || result.skipped > 0;
        setSearchInfo(`${result.status === "running" ? "搜索中…" : result.status === "cancelled" ? "已取消" : "搜索完成"} · 已检查 ${result.files} 个文件${coverage ? ` · 部分范围（${result.skipped} 项读取失败或不支持${result.limited ? "，已达结果/深度上限" : ""}）` : ""}`);
        if (result.status === "running") pollTimer.current = setTimeout(() => void poll(), 50);
        else { setSearching(false); request.current = null; if (ack !== null) void perf.searchPoll(current.root, current.id, ack).catch(() => {}); }
      } catch (e) { if (request.current === current) { cancelSearch(false); setSearching(false); setSearchInfo(`搜索失败：${err(e)}；已返回结果保留`); } }
    };
    void poll();
  };
  const hitGroups = useMemo(() => {
    const groups: Array<{ path: string; rel: string; name: string; dir: string; hits: perf.SearchHit[] }> = [];
    const map = new Map<string, (typeof groups)[number]>();
    for (const hit of hits) {
      let group = map.get(hit.path);
      if (!group) {
        const rel = displayRelative(rootUri, hit.path);
        const cut = rel.lastIndexOf("/");
        group = { path: hit.path, rel, name: cut >= 0 ? rel.slice(cut + 1) : rel, dir: cut >= 0 ? rel.slice(0, cut) : "", hits: [] };
        map.set(hit.path, group);
        groups.push(group);
      }
      group.hits.push(hit);
    }
    return groups;
  }, [hits, rootUri]);

  return <>
    <div className="cda-tree-head"><span className="cda-tree-title">文件</span><span className="spacer" />
      <button className="btn icon sm ghost" aria-label="搜索文件内容" title="搜索文件内容" onClick={() => { if (searchOpen) cancelSearch(); setSearchOpen(v => !v); }}><Icon name="search" size={14} /></button>
      <button className="btn icon sm ghost" aria-label="刷新目录" title="刷新目录" onClick={() => void refreshTree()}><Icon name="refresh" size={14} /></button>
      <button className="btn icon sm ghost" aria-label="文件树更多操作" title="更多操作" aria-haspopup="menu" aria-expanded={!!menu && !menu.node} onClick={e => { const r = e.currentTarget.getBoundingClientRect(); setMenu({ x: r.right - 196, y: r.bottom + 4, node: null }); }}><Icon name="more" size={14} /></button>
    </div>
    {root.current.loaded && (root.current.loading || root.current.error) && <div className={`cda-tree-feedback${root.current.error ? " error" : ""}`} role={root.current.error ? "alert" : "status"}>{root.current.error ? <>读取目录失败 · 保留上次结果 <button className="btn sm" onClick={() => void load(ROOT, true)}>重试</button></> : "正在刷新目录…"}</div>}
    {searchOpen && <div className="cda-find" role="region" aria-label="在项目中查找">
      <div className="cda-find-box">
        <Icon name="search" size={14} />
        <input ref={searchInputRef} className="cda-find-input" autoFocus value={query} aria-label="在项目中查找" placeholder="在项目中查找" spellCheck={false}
          onChange={e => setQuery(e.target.value)}
          onKeyDown={e => {
            if (e.nativeEvent.isComposing) return;
            if (e.key === "Enter") { e.preventDefault(); void runSearch(); }
            else if (e.key === "Escape") { e.preventDefault(); cancelSearch(); setSearchOpen(false); }
          }} />
        {query && <button type="button" className="cda-find-clear" aria-label="清空查找内容" title="清空" onClick={() => { cancelSearch(false); setQuery(""); setHits([]); setSearchedQuery(""); setSearchInfo(""); searchInputRef.current?.focus(); }}><Icon name="x" size={12} /></button>}
        {searching ? <button type="button" className="btn sm" onClick={() => cancelSearch()}>取消</button> : <button type="button" className="btn sm primary" disabled={!query.trim()} onClick={() => void runSearch()}>搜索</button>}
      </div>
      <div className="cda-find-status" role="status">{searchInfo}{hits.length > 0 ? ` · ${hits.length} 处匹配` : ""}</div>
      <div className="cda-find-results">
        {hitGroups.length === 0
          ? <div className="cda-find-empty">{searching ? "正在搜索…" : searchedQuery ? "没有找到匹配项" : "输入关键词搜索项目文本；结果按文件分组，点击定位到对应行"}</div>
          : hitGroups.map(group => <div key={group.path} className="cda-find-group">
              <div className="cda-find-group-head" title={group.rel}>
                <FileTypeIcon path={group.name} size={15} />
                <span className="cda-find-file ellipsis">{group.name}</span>
                {group.dir && <span className="cda-find-dir ellipsis">{group.dir}</span>}
                <span className="cda-find-count">{group.hits.length}</span>
              </div>
              {group.hits.map(hit => <button type="button" key={`${hit.path}:${hit.lineNo}`} className="cda-find-hit" title={`${group.rel}:${hit.lineNo}`}
                onClick={() => { if (onLocateFile) onLocateFile(hit.path, hit.lineNo); else onOpenFile(hit.path); }}>
                <span className="cda-find-line">{hit.lineNo}</span>
                <code className="cda-find-code">{highlightQueryNodes(hit.lineText.trim(), searchedQuery)}</code>
              </button>)}
            </div>)}
      </div>
    </div>}
    <div ref={viewport} hidden={searchOpen} className="cda-tree-body cda-virtual-tree" role="tree" tabIndex={0} aria-label="项目文件" aria-activedescendant={focus >= range.start && focus < range.end ? `${treeId}-${focus}` : undefined} onScroll={e => setScrollTop(e.currentTarget.scrollTop)} onContextMenu={e => { e.preventDefault(); setMenu({ x: e.clientX, y: e.clientY, node: null }); }} onKeyDown={e => {
      if ((e.target as HTMLElement).tagName === "INPUT") return;
      if (!rows.length || e.nativeEvent.isComposing) return;
      const mod = e.ctrlKey || e.metaKey;
      if (mod && !e.altKey) {
        const lower = e.key.toLowerCase();
        const targetNode = selectedNode();
        if (lower === "c" && targetNode) { e.preventDefault(); if (e.shiftKey) void copyNodeText("abs", targetNode); else copyNode(targetNode, "copy"); return; }
        if (lower === "x" && targetNode && !e.shiftKey) { e.preventDefault(); copyNode(targetNode, "cut"); return; }
        if (lower === "v" && !e.shiftKey) { e.preventDefault(); void performPaste(targetNode ? (targetNode.isDir ? targetNode.path : targetNode.parent) : ROOT); return; }
      }
      if (["ArrowDown", "ArrowUp", "Home", "End", "PageDown", "PageUp"].includes(e.key)) { e.preventDefault(); reveal(e.key === "Home" ? 0 : e.key === "End" ? rows.length - 1 : focus + (e.key === "ArrowDown" ? 1 : e.key === "ArrowUp" ? -1 : Math.max(1, Math.floor(height / 26)) * (e.key === "PageDown" ? 1 : -1))); }
      const row = rows[focus]; if (!row) return;
      if (e.key === "Enter" || e.key === " ") {
        e.preventDefault();
        if (row.kind === "more") void pickMore(row);
        else if (row.kind === "node") { setSelected(row.node.path); if (row.node.isDir) toggle(row.node); else onOpenFile(row.node.path); }
        return;
      }
      if (e.key === "F2") { e.preventDefault(); const n = selectedNode(); if (n) beginRename(n); return; }
      if (e.key === "F5") { e.preventDefault(); void refreshTree(); return; }
      if (e.key === "Delete") { e.preventDefault(); const n = selectedNode(); if (n) openDelete(n); return; }
      if (row.kind === "node" && e.key === "ArrowRight") { e.preventDefault(); if (row.node.isDir && !row.node.expanded) toggle(row.node); }
      if (row.kind === "node" && e.key === "ArrowLeft") { e.preventDefault(); if (row.node.isDir && row.node.expanded) toggle(row.node); else reveal(rows.findIndex(r => r.kind === "node" && r.node.path === row.node.parent)); }
    }}>
      {root.current.error && !root.current.loaded ? <Empty title="读取目录失败" desc={root.current.error} action={<button className="btn sm" onClick={() => void load(ROOT, true)}>重试</button>} /> : !root.current.loaded ? <div className="cda-search-note muted small">加载目录…</div> : rows.length === 0 ? <Empty title="空目录" desc="项目根目录没有可见文件" /> : <div className="cda-virtual-space" style={{ height: range.totalHeight }}>{indices.map(i => {
        const row = rows[i];
        if (row.kind === "inline") return <div key="ft-inline" id={`${treeId}-${i}`} className={`cda-tree-row cda-virtual-row ft-inline-row ${inline?.isDir ? "dir" : "file"}`} style={{ top: i * 26, paddingLeft: 8 + row.depth * 14 }}>
          <span className="cda-chevron leaf"><Icon name="chevronRight" size={12} /></span><EditorIcon name={inline?.isDir ? "folder" : fileIconName(inline?.value || "file")} size={16} />
          <span className="ft-inline-wrap">
            <input ref={inlineRef} className={`ft-inline-input${inline?.error ? " invalid" : ""}`} value={inline?.value ?? ""} aria-label={inline?.kind === "rename" ? "重命名" : inline?.isDir ? "新建文件夹名称" : "新建文件名称"} spellCheck={false} autoComplete="off"
              onChange={e => { const value = e.target.value; setInline(s => s ? { ...s, value, error: "" } : s); }}
              onKeyDown={e => { if (e.nativeEvent.isComposing) return; if (e.key === "Enter") { e.preventDefault(); void commitInline(); } else if (e.key === "Escape") { e.preventDefault(); cancelInline(); } }} />
            {inline?.error && <span className="ft-inline-err" role="alert">{inline.error}</span>}
          </span>
        </div>;
        return row.kind === "more" ? <button key={`more:${row.parent}`} id={`${treeId}-${i}`} role="treeitem" tabIndex={-1} className="cda-tree-row cda-virtual-row cda-more" style={{ top: i * 26, paddingLeft: 8 + row.depth * 14 }} onClick={() => { setFocusKey(rowKey(row)); viewport.current?.focus(); void pickMore(row); }} disabled={row.loading} title={row.error}>{row.loading ? "加载目录…" : row.error ? "读取失败 · 点击重新加载目录" : "加载更多文件…"}</button> : <div key={row.node.path} id={`${treeId}-${i}`} role="treeitem" aria-level={row.depth + 1} aria-expanded={row.node.isDir ? row.node.expanded : undefined} aria-selected={row.node.path === selected} className={`cda-tree-row cda-virtual-row clickable ${row.node.isDir ? "dir" : "file"} ${row.node.path === selected ? "active" : ""} ${i === focus ? "keyboard-lead" : ""}`} style={{ top: i * 26, paddingLeft: 8 + row.depth * 14 }} title={row.node.path}
          onClick={e => { setFocusKey(rowKey(row)); setSelected(row.node.path); viewport.current?.focus(); if (row.node.isDir) { if (e.detail === 1) toggle(row.node); } else if (singleOpens && e.detail === 1) onOpenFile(row.node.path, previewOpen ? { preview: true } : undefined); }}
          onDoubleClick={() => { if (!row.node.isDir && !singleOpens) onOpenFile(row.node.path); }}
          onContextMenu={e => { e.preventDefault(); e.stopPropagation(); setMenu({ x: e.clientX, y: e.clientY, node: row.node }); }}>
          <span className={`cda-chevron ${row.node.isDir ? "" : "leaf"}`}><Icon name={row.node.expanded ? "chevronDown" : "chevronRight"} size={12} /></span>{row.node.isDir ? <EditorIcon name={folderIconFor(row.node.path)} size={16} /> : <FileTypeIcon path={row.node.name} />}<span className="cda-tree-name ellipsis">{row.node.name}</span>{row.node.loading && <span className="cda-loading">…</span>}
        </div>;
      })}</div>}
    </div>
    {menu && <FileContextMenu x={menu.x} y={menu.y} entries={menuEntries(menu.node)} onSelect={handleMenuSelect} onClose={() => setMenu(null)} />}
    {deleteTarget && <Confirm title="确认删除" message={`将删除：\n${deleteTarget.path}\n\n此操作不可撤销；目录只能删除空目录。`} danger onOk={() => void confirmDelete()} onCancel={() => setDeleteTarget(null)} />}
  </>;
}
