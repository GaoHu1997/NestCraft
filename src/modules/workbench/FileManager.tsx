import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import type { CSSProperties, KeyboardEvent as ReactKeyboardEvent, PointerEvent as ReactPointerEvent, ReactNode } from "react";
import * as apiNs from "@/api";
import type { Project, WorkbenchDirEntry, WorkbenchPreview } from "@/api";
import { Icon } from "@/components/icons";
import { FileTypeIcon, fileKindOf } from "@/components/file-type-icon";
import { renderMarkdown } from "@/components/ui";
import "./workbench-files.css";

/**
 * CR-195 / UI-CR195-v1：AI 工作台侧栏工具卡片页与文件管理（只读）。
 * 约束：只在项目根目录内只读浏览；不写文件、不扩权；目录逐层加载且单层 ≤200；
 * 单文件预览 ≤2 MB；滚动条沿用 UI-SCROLL-001 全局机制（src/components/scrollbar.ts）。
 */

export interface WorkbenchFileState {
  /** 已展开目录的相对路径；"" 表示项目根目录。 */
  expanded: string[];
  /** 当前打开文件的相对路径。 */
  selected: string | null;
  /** 目录树宽度 180–320px。 */
  treeWidth: number;
}

export const emptyWorkbenchFileState = (): WorkbenchFileState => ({
  expanded: [""],
  selected: null,
  treeWidth: 248,
});

export const WORKBENCH_TREE_MIN = 180;
export const WORKBENCH_TREE_MAX = 320;
const NARROW_MAX_WIDTH = 599;

/* ---------------- 工具卡片页 ---------------- */

export function ToolHome({ onOpenFiles, onOpenBrowser, onClose }: {
  onOpenFiles: () => void;
  onOpenBrowser: () => void;
  onClose: () => void;
}) {
  return <div className="wb-tool-home">
    <header className="wb-aux-head wb-tool-home-head">
      <b>工具</b><span className="wb-fm-tag">只读</span><span className="wb-fm-spacer" />
      <button type="button" className="wb-fm-iconbtn" onClick={onClose} aria-label="关闭辅助栏" title="关闭"><Icon name="x" size={14} /></button>
    </header>
    <div className="wb-tool-home-body">
      <div className="wb-tool-home-inner">
        <div className="wb-tool-hero">
          <span className="wb-tool-hero-tile"><Icon name="wrench" size={22} /></span>
          <b>工作台工具</b>
          <p>选择一个工具在侧栏打开，不会打断当前会话。</p>
        </div>
        <div className="wb-tool-cards" role="group" aria-label="可用工具">
          <button type="button" className="wb-tool-card" onClick={onOpenFiles} aria-label="打开文件管理">
            <span className="wb-tool-card-ico files"><Icon name="folder" size={19} /></span>
            <span className="wb-tool-card-text">
              <span className="wb-tool-card-title">文件管理</span>
              <span className="wb-tool-card-desc">浏览项目目录，点击文件在右侧只读预览</span>
            </span>
            <span className="wb-tool-card-arrow"><Icon name="chevronRight" size={16} /></span>
          </button>
          <button type="button" className="wb-tool-card" onClick={onOpenBrowser} aria-label="打开浏览器">
            <span className="wb-tool-card-ico browser"><Icon name="globe" size={19} /></span>
            <span className="wb-tool-card-text">
              <span className="wb-tool-card-title">浏览器</span>
              <span className="wb-tool-card-desc">在侧栏内打开网页，交给 AI 搜索与验证</span>
            </span>
            <span className="wb-tool-card-arrow"><Icon name="chevronRight" size={16} /></span>
          </button>
        </div>
        <div className="wb-tool-note"><Icon name="lock" size={11} />只读访问，不会修改项目文件</div>
      </div>
    </div>
  </div>;
}

/* ---------------- 本地状态与辅助 ---------------- */

type DirState =
  | { status: "loading"; entries: WorkbenchDirEntry[]; truncated: boolean }
  | { status: "ready"; entries: WorkbenchDirEntry[]; truncated: boolean }
  | { status: "error"; entries: WorkbenchDirEntry[]; truncated: boolean; message: string };

type PreviewState =
  | { status: "idle" }
  | { status: "loading"; path: string }
  | { status: "ready"; path: string; data: WorkbenchPreview }
  | { status: "error"; path: string; message: string };

type TreeRow =
  | { type: "entry"; entry: WorkbenchDirEntry; depth: number; expanded?: boolean; loading?: boolean }
  | { type: "note"; depth: number; text: string; key: string; loading?: boolean; tone?: "error"; retryPath?: string };

const clamp = (value: number, min: number, max: number) => Math.max(min, Math.min(max, value));
const maxTreeWidth = (rootWidth: number) => Math.min(WORKBENCH_TREE_MAX, Math.max(WORKBENCH_TREE_MIN, rootWidth - 1 - 300));
const baseName = (path: string) => path.split("/").filter(Boolean).pop() ?? path;
const parentPath = (path: string) => {
  const at = path.lastIndexOf("/");
  return at < 0 ? "" : path.slice(0, at);
};

function cssEscape(value: string): string {
  const css = (window as unknown as { CSS?: { escape?: (value: string) => string } }).CSS;
  return css?.escape ? css.escape(value) : value.replace(/["\\]/g, "\\$&");
}

function sanitizeError(error: unknown, rootUri: string, fallback: string): string {
  let text = typeof error === "string"
    ? error
    : error instanceof Error ? error.message : String(error ?? "");
  text = text.replace(/^Error:\s*/i, "").trim();
  if (rootUri) {
    const normalizedRoot = rootUri.replace(/\\/g, "/").replace(/\/+$/, "");
    if (normalizedRoot) text = text.split(rootUri).join("项目目录").split(normalizedRoot).join("项目目录");
  }
  text = text.replace(/\b[A-Za-z]:[\\/][^\s，。；;]*/g, "项目目录");
  return text || fallback;
}

const TYPE_LABELS: Record<string, string> = {
  ts: "TypeScript", tsx: "TypeScript React", mts: "TypeScript", cts: "TypeScript",
  js: "JavaScript", jsx: "JavaScript React", mjs: "JavaScript", cjs: "JavaScript",
  css: "CSS", scss: "SCSS", less: "Less", html: "HTML", htm: "HTML", xml: "XML", svg: "SVG",
  json: "JSON", jsonc: "JSON", json5: "JSON", md: "Markdown", markdown: "Markdown", mdx: "MDX",
  yml: "YAML", yaml: "YAML", toml: "TOML", ini: "INI", conf: "配置", cfg: "配置", env: "文本",
  py: "Python", rb: "Ruby", go: "Go", rs: "Rust", java: "Java", kt: "Kotlin", cs: "C#", php: "PHP",
  c: "C", h: "C Header", cc: "C++", cpp: "C++", hpp: "C++", sh: "Shell", bash: "Shell", zsh: "Shell",
  ps1: "PowerShell", bat: "Batch", cmd: "Batch", sql: "SQL", vue: "Vue", svelte: "Svelte",
  csv: "CSV", tsv: "TSV", txt: "文本", text: "文本", log: "日志", lock: "文本", example: "文本",
  png: "PNG", jpg: "JPEG", jpeg: "JPEG", gif: "GIF", webp: "WebP", bmp: "BMP",
  pdf: "PDF", doc: "Word", docx: "Word", xls: "Excel", xlsx: "Excel", ppt: "PowerPoint", pptx: "PowerPoint",
  zip: "压缩包", rar: "压缩包", "7z": "压缩包", tar: "压缩包", gz: "压缩包",
};

function typeLabel(name: string): string {
  const lower = name.toLowerCase();
  const at = lower.lastIndexOf(".");
  // 无扩展名或仅以点开头的隐藏文件（.gitignore / .gitkeep 等）按文本显示，不把名字当扩展名。
  if (at <= 0) return "文本";
  const ext = lower.slice(at + 1);
  return TYPE_LABELS[ext] ?? ext.toUpperCase();
}

function formatBytes(bytes: number): string {
  if (bytes < 1024) return `${bytes} B`;
  const fmt = (value: number) => (Number.isInteger(value) ? String(value) : value.toFixed(1));
  if (bytes < 1024 * 1024) return `${fmt(bytes / 1024)} KB`;
  return `${fmt(bytes / (1024 * 1024))} MB`;
}

function formatLimit(limit: number): string {
  if (limit >= 1024 * 1024 && limit % (1024 * 1024) === 0) return `${limit / (1024 * 1024)} MB`;
  return formatBytes(limit);
}

function imageTypeLabel(mime: string): string {
  return ({ "image/png": "PNG", "image/jpeg": "JPEG", "image/gif": "GIF", "image/webp": "WebP", "image/bmp": "BMP" } as Record<string, string>)[mime] ?? "图片";
}

function isMarkdownName(name: string): boolean {
  const lower = name.toLowerCase();
  return lower.endsWith(".md") || lower.endsWith(".markdown") || lower.endsWith(".mdx");
}

/* ---------------- 轻量代码着色（文本节点，不使用 innerHTML） ---------------- */

const CODE_TOKEN_RE = /(\/\/.*$)|("(?:\\.|[^"\\])*"|'(?:\\.|[^'\\])*'|`(?:\\.|[^`\\])*`)|\b(import|from|export|interface|type|function|return|const|let|if|else|for|while|new|async|await|extends|implements|class|default|null|undefined|true|false|void|throw|try|catch|number|string|boolean|readonly)\b|\b(\d+(?:\.\d+)?)\b|([A-Za-z_$][\w$]*)(?=\s*\()/g;

function highlightLine(line: string): ReactNode[] {
  const out: ReactNode[] = [];
  let last = 0;
  let index = 0;
  let match: RegExpExecArray | null;
  CODE_TOKEN_RE.lastIndex = 0;
  while ((match = CODE_TOKEN_RE.exec(line))) {
    if (match.index > last) out.push(line.slice(last, match.index));
    const className = match[1] ? "wb-tok-comment" : match[2] ? "wb-tok-string" : match[3] ? "wb-tok-keyword" : match[4] ? "wb-tok-number" : "wb-tok-function";
    out.push(<span className={className} key={`t${index++}`}>{match[0]}</span>);
    last = match.index + match[0].length;
    if (match[0].length === 0) CODE_TOKEN_RE.lastIndex += 1;
  }
  if (last < line.length) out.push(line.slice(last));
  return out.length ? out : [" "];
}

function MarkName({ name, query }: { name: string; query: string }) {
  if (!query) return <>{name}</>;
  const lower = name.toLowerCase();
  const at = lower.indexOf(query);
  if (at < 0) return <>{name}</>;
  return <>{name.slice(0, at)}<mark className="wb-fm-mark">{name.slice(at, at + query.length)}</mark>{name.slice(at + query.length)}</>;
}

/* ---------------- 文件管理 ---------------- */

export function FileManager({
  project, state, onStateChange, onBackHome, onClose, maximized, onMaximize, onOpenFile,
}: {
  project: Project;
  state: WorkbenchFileState;
  onStateChange: (next: WorkbenchFileState) => void;
  onBackHome: () => void;
  onClose: () => void;
  maximized: boolean;
  onMaximize: () => void;
  onOpenFile: (file: { path: string; name: string }) => void;
}) {
  const rootUri = project.rootUri ?? "";
  const rootRef = useRef<HTMLDivElement | null>(null);
  const searchInputRef = useRef<HTMLInputElement | null>(null);
  const expandedSet = useMemo(() => new Set(state.expanded), [state.expanded]);
  const [treeWidth, setTreeWidth] = useState(() => clamp(state.treeWidth || 248, WORKBENCH_TREE_MIN, WORKBENCH_TREE_MAX));
  const [rootWidth, setRootWidth] = useState(720);
  const [narrowView, setNarrowView] = useState<"tree" | "preview">("tree");
  const [query, setQuery] = useState("");
  const [focusPath, setFocusPath] = useState<string>(() => state.selected ?? "");
  const [dirs, setDirs] = useState<Record<string, DirState>>({});
  const [reloadNonce, setReloadNonce] = useState(0);
  const [refreshing, setRefreshing] = useState(false);
  const [preview, setPreview] = useState<PreviewState>(() => (state.selected ? { status: "loading", path: state.selected } : { status: "idle" }));
  const [mdView, setMdView] = useState<"preview" | "source">("preview");
  const [mdHtml, setMdHtml] = useState<string | null>(null);
  const [mdError, setMdError] = useState(false);
  const [imgDims, setImgDims] = useState<{ key: string; w: number; h: number } | null>(null);
  const [imgErrorKey, setImgErrorKey] = useState<string | null>(null);
  const [copied, setCopied] = useState<"idle" | "ok" | "fail">("idle");

  const genRef = useRef(0);
  const attemptedRef = useRef<Set<string>>(new Set());
  const inflightRef = useRef<Map<string, number>>(new Map());
  const loadedPreviewRef = useRef<string | null>(null);
  const previewSeqRef = useRef(0);
  const copyTimerRef = useRef<number | undefined>(undefined);
  const prevNarrowRef = useRef<boolean | null>(null);

  const narrow = rootWidth > 0 && rootWidth < NARROW_MAX_WIDTH;
  const selected = state.selected;
  const displayName = selected ? baseName(selected) : "";

  /* 侧栏内容宽度：由真实 DOM 量测（覆盖桌面拖宽与 ≤960 抽屉）；<599（外框 <600）转单栏。 */
  useEffect(() => {
    const element = rootRef.current;
    if (!element) return;
    const measure = () => {
      const width = element.getBoundingClientRect().width;
      if (width > 0) setRootWidth(width);
    };
    measure();
    const observer = typeof ResizeObserver !== "undefined" ? new ResizeObserver(measure) : null;
    observer?.observe(element);
    window.addEventListener("resize", measure);
    return () => { observer?.disconnect(); window.removeEventListener("resize", measure); };
  }, []);

  useEffect(() => {
    const wasNarrow = prevNarrowRef.current;
    prevNarrowRef.current = narrow;
    if (narrow && wasNarrow === false) setNarrowView("tree");
  }, [narrow]);

  useEffect(() => {
    setTreeWidth((width) => {
      const next = clamp(width, WORKBENCH_TREE_MIN, maxTreeWidth(rootWidth));
      return next === width ? width : next;
    });
  }, [rootWidth]);

  /* ---- 目录逐层加载 ---- */
  const loadDir = useCallback((path: string) => {
    if (!rootUri) return;
    const gen = genRef.current;
    if (inflightRef.current.get(path) === gen) return;
    inflightRef.current.set(path, gen);
    setDirs((prev) => ({
      ...prev,
      [path]: { status: "loading", entries: prev[path]?.entries ?? [], truncated: prev[path]?.truncated ?? false },
    }));
    apiNs.workbenchListFiles(rootUri, path).then((result) => {
      if (genRef.current !== gen) return;
      setDirs((prev) => ({ ...prev, [path]: { status: "ready", entries: result.entries, truncated: result.truncated } }));
    }).catch((error) => {
      if (genRef.current !== gen) return;
      setDirs((prev) => ({
        ...prev,
        [path]: { status: "error", entries: [], truncated: false, message: sanitizeError(error, rootUri, "无法读取目录，请稍后重试") },
      }));
    }).finally(() => {
      if (inflightRef.current.get(path) === gen) inflightRef.current.delete(path);
    });
  }, [rootUri]);

  const expandedKey = state.expanded.join("\u0001");
  useEffect(() => {
    if (!rootUri) return;
    const needed = [""];
    for (const path of state.expanded) if (path !== "" && !needed.includes(path)) needed.push(path);
    for (const path of needed) {
      if (attemptedRef.current.has(path)) continue;
      attemptedRef.current.add(path);
      loadDir(path);
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps -- expandedKey 代表 state.expanded 内容
  }, [rootUri, expandedKey, reloadNonce, loadDir]);

  useEffect(() => {
    if (!refreshing) return;
    const needed = [""];
    for (const path of state.expanded) if (path !== "" && !needed.includes(path)) needed.push(path);
    const settled = needed.every((path) => {
      const dir = dirs[path];
      return dir !== undefined && dir.status !== "loading";
    });
    if (settled) setRefreshing(false);
  }, [refreshing, dirs, state.expanded]);

  const refresh = useCallback(() => {
    if (!rootUri) return;
    genRef.current += 1;
    attemptedRef.current.clear();
    inflightRef.current.clear();
    setDirs({});
    setRefreshing(true);
    setReloadNonce((nonce) => nonce + 1);
  }, [rootUri]);

  const retryDir = useCallback((path: string) => {
    attemptedRef.current.delete(path);
    inflightRef.current.delete(path);
    loadDir(path);
  }, [loadDir]);

  /* ---- 预览读取 ---- */
  const loadPreview = useCallback((path: string) => {
    if (!rootUri) {
      loadedPreviewRef.current = path;
      setPreview({ status: "error", path, message: "当前项目没有可浏览的本地目录" });
      return;
    }
    loadedPreviewRef.current = path;
    const seq = ++previewSeqRef.current;
    setPreview({ status: "loading", path });
    apiNs.workbenchReadFile(rootUri, path).then((data) => {
      if (seq !== previewSeqRef.current) return;
      setPreview({ status: "ready", path, data });
    }).catch((error) => {
      if (seq !== previewSeqRef.current) return;
      setPreview({ status: "error", path, message: sanitizeError(error, rootUri, "无法读取文件，请稍后重试") });
    });
  }, [rootUri]);

  useEffect(() => {
    if (!selected) {
      previewSeqRef.current += 1;
      loadedPreviewRef.current = null;
      setPreview({ status: "idle" });
      return;
    }
    if (loadedPreviewRef.current !== selected) loadPreview(selected);
  }, [selected, loadPreview]);

  const activePreview: PreviewState = selected
    ? (preview.status !== "idle" && preview.path === selected ? preview : { status: "loading", path: selected })
    : { status: "idle" };

  /* ---- Markdown 安全渲染（marked + DOMPurify；禁止外部资源） ---- */
  const readyText = activePreview.status === "ready" && activePreview.data.kind === "text" ? activePreview.data.text : null;
  const markdown = !!selected && isMarkdownName(displayName);
  useEffect(() => {
    if (!markdown || mdView !== "preview" || readyText === null) {
      setMdHtml(null);
      setMdError(false);
      return;
    }
    let alive = true;
    setMdError(false);
    renderMarkdown(readyText, { restrictResources: true }).then((html) => {
      if (alive) setMdHtml(html);
    }).catch(() => {
      if (alive) setMdError(true);
    });
    return () => { alive = false; };
  }, [markdown, mdView, readyText]);

  useEffect(() => () => { window.clearTimeout(copyTimerRef.current); }, []);

  /* ---- 选中文件 / 展开目录 ---- */
  const selectFile = (path: string) => {
    const nextExpanded = new Set(state.expanded);
    nextExpanded.add("");
    let acc = "";
    for (const part of path.split("/").slice(0, -1)) {
      acc = acc ? `${acc}/${part}` : part;
      nextExpanded.add(acc);
    }
    setFocusPath(path);
    setMdView("preview");
    if (narrow) setNarrowView("preview");
    onStateChange({ ...state, selected: path, expanded: Array.from(nextExpanded) });
    loadPreview(path);
  };

  const toggleDir = (path: string) => {
    const next = new Set(state.expanded);
    if (next.has(path)) next.delete(path); else next.add(path);
    onStateChange({ ...state, expanded: Array.from(next) });
  };

  const handleEntryClick = (entry: WorkbenchDirEntry) => {
    setFocusPath(entry.path);
    if (entry.isDir) toggleDir(entry.path);
    else selectFile(entry.path);
  };

  const focusRow = useCallback((path: string) => {
    setFocusPath(path);
    const row = rootRef.current?.querySelector<HTMLElement>(`.wb-fm-row[data-path="${cssEscape(path)}"]`);
    row?.focus({ preventScroll: false });
  }, []);

  const backToTree = useCallback(() => {
    setNarrowView("tree");
    const row = rootRef.current?.querySelector<HTMLElement>('.wb-fm-row[aria-current="true"]');
    row?.focus({ preventScroll: true });
  }, []);

  useEffect(() => {
    if (!(narrow && narrowView === "preview" && selected)) return;
    const onKey = (event: KeyboardEvent) => {
      if (event.key === "Escape" && !event.defaultPrevented) {
        event.preventDefault();
        backToTree();
      }
    };
    document.addEventListener("keydown", onKey);
    return () => document.removeEventListener("keydown", onKey);
  }, [narrow, narrowView, selected, backToTree]);

  /* ---- 目录树数据装配（正常 / 筛选） ---- */
  const trimmedQuery = query.trim();
  const q = trimmedQuery.toLowerCase();
  const rootState = dirs[""];

  const { rows, searchMiss } = useMemo(() => {
    const out: TreeRow[] = [];
    const rootEntry: WorkbenchDirEntry = { name: project.name || "项目根目录", path: "", isDir: true, size: null };
    const appendAll = (dirPath: string, depth: number, entries: WorkbenchDirEntry[], truncated: boolean) => {
      if (entries.length === 0) {
        out.push({ type: "note", depth, text: "空文件夹", key: `empty:${dirPath}` });
        return;
      }
      for (const entry of entries) {
        const dirState = entry.isDir ? dirs[entry.path] : undefined;
        const isExpanded = entry.isDir && expandedSet.has(entry.path);
        const loading = isExpanded && (!dirState || dirState.status === "loading");
        out.push({ type: "entry", entry, depth, expanded: isExpanded, loading });
        if (!entry.isDir || !isExpanded) continue;
        if (loading) {
          out.push({ type: "note", depth: depth + 1, text: "正在读取目录…", loading: true, key: `load:${entry.path}` });
        } else if (dirState && dirState.status === "error") {
          out.push({ type: "note", depth: depth + 1, text: dirState.message, tone: "error", retryPath: entry.path, key: `err:${entry.path}` });
        } else if (dirState && dirState.status === "ready") {
          appendAll(entry.path, depth + 1, dirState.entries, dirState.truncated);
        }
      }
      if (truncated) out.push({ type: "note", depth, text: "仅显示前面的条目，目录内容过多", key: `trunc:${dirPath}` });
    };
    const filterInto = (dirPath: string, depth: number, entries: WorkbenchDirEntry[], target: TreeRow[], forceAll: boolean): boolean => {
      let any = false;
      for (const entry of entries) {
        const self = forceAll || entry.name.toLowerCase().includes(q);
        if (entry.isDir) {
          const dirState = dirs[entry.path];
          const kids = dirState && dirState.status !== "error" ? dirState.entries : [];
          if (self) {
            target.push({ type: "entry", entry, depth, expanded: true });
            any = true;
            if (dirState && dirState.status === "ready") filterInto(entry.path, depth + 1, kids, target, true);
          } else {
            const sub: TreeRow[] = [];
            const hit = filterInto(entry.path, depth + 1, kids, sub, false);
            if (hit) {
              target.push({ type: "entry", entry, depth, expanded: true });
              target.push(...sub);
              any = true;
            }
          }
        } else if (self) {
          target.push({ type: "entry", entry, depth });
          any = true;
        }
      }
      return any;
    };

    if (!q) {
      const rootExpanded = expandedSet.has("");
      const rootLoading = !rootState || (rootState.status === "loading" && rootState.entries.length === 0);
      out.push({ type: "entry", entry: rootEntry, depth: 0, expanded: rootExpanded, loading: rootLoading });
      if (rootExpanded && rootState && rootState.status !== "error") {
        if (rootState.status === "ready" || rootState.entries.length > 0) appendAll("", 1, rootState.entries, rootState.truncated);
      }
      return { rows: out, searchMiss: false };
    }

    out.push({ type: "entry", entry: rootEntry, depth: 0, expanded: true });
    const rootEntries = rootState && rootState.status !== "error" ? rootState.entries : [];
    const matched = filterInto("", 1, rootEntries, out, false);
    if (rootState?.truncated) out.push({ type: "note", depth: 1, text: "仅显示前面的条目，目录内容过多", key: "trunc:root" });
    if (!matched) return { rows: [] as TreeRow[], searchMiss: true };
    return { rows: out, searchMiss: false };
  }, [dirs, expandedSet, project.name, q, rootState]);

  const effectiveFocus = useMemo(() => {
    if (rows.some((row) => row.type === "entry" && row.entry.path === focusPath)) return focusPath;
    if (rows.some((row) => row.type === "entry" && row.entry.path === "")) return "";
    return "";
  }, [rows, focusPath]);

  /* ---- 键盘树导航 ---- */
  const handleTreeKey = (event: ReactKeyboardEvent<HTMLDivElement>) => {
    const container = event.currentTarget;
    const rowNodes = Array.from(container.querySelectorAll<HTMLElement>(".wb-fm-row"));
    const current = (event.target as HTMLElement | null)?.closest<HTMLElement>(".wb-fm-row") ?? null;
    const index = current ? rowNodes.indexOf(current) : -1;
    if (index < 0) return;
    const path = current!.dataset.path ?? "";
    const isDir = current!.dataset.type === "dir";
    if (event.key === "ArrowDown" || event.key === "ArrowUp" || event.key === "Home" || event.key === "End") {
      event.preventDefault();
      const nextIndex = event.key === "ArrowDown" ? Math.min(rowNodes.length - 1, index + 1)
        : event.key === "ArrowUp" ? Math.max(0, index - 1)
          : event.key === "Home" ? 0 : rowNodes.length - 1;
      const nextPath = rowNodes[nextIndex]?.dataset.path;
      if (nextPath !== undefined) focusRow(nextPath);
      return;
    }
    if (event.key === "ArrowRight" && isDir) {
      event.preventDefault();
      if (current!.getAttribute("aria-expanded") !== "true") toggleDir(path);
      else if (rowNodes[index + 1]?.dataset.path !== undefined) focusRow(rowNodes[index + 1].dataset.path!);
      return;
    }
    if (event.key === "ArrowLeft") {
      event.preventDefault();
      if (isDir && current!.getAttribute("aria-expanded") === "true") toggleDir(path);
      else focusRow(parentPath(path));
      return;
    }
    if (event.key === "Enter" || event.key === " ") {
      event.preventDefault();
      const entry = rows.find((row): row is Extract<TreeRow, { type: "entry" }> => row.type === "entry" && row.entry.path === path)?.entry;
      if (entry) handleEntryClick(entry);
    }
  };

  /* ---- 分隔条（内侧目录树宽度） ---- */
  const dividerRef = useRef<HTMLDivElement | null>(null);
  const dividerDragRef = useRef<{ startX: number; startWidth: number } | null>(null);
  const commitTreeWidth = (width: number) => {
    const next = clamp(Math.round(width), WORKBENCH_TREE_MIN, maxTreeWidth(rootWidth));
    setTreeWidth(next);
    return next;
  };
  const onDividerPointerDown = (event: ReactPointerEvent<HTMLDivElement>) => {
    if (narrow) return;
    event.preventDefault();
    event.currentTarget.setPointerCapture?.(event.pointerId);
    event.currentTarget.classList.add("dragging");
    dividerDragRef.current = { startX: event.clientX, startWidth: treeWidth };
  };
  const onDividerPointerMove = (event: ReactPointerEvent<HTMLDivElement>) => {
    const drag = dividerDragRef.current;
    if (!drag) return;
    commitTreeWidth(drag.startWidth + (event.clientX - drag.startX));
  };
  const endDividerDrag = (event: ReactPointerEvent<HTMLDivElement>) => {
    if (!dividerDragRef.current) return;
    dividerDragRef.current = null;
    event.currentTarget.classList.remove("dragging");
    try { event.currentTarget.releasePointerCapture?.(event.pointerId); } catch { /* 指针已释放 */ }
    onStateChange({ ...state, treeWidth });
  };
  const onDividerKeyDown = (event: ReactKeyboardEvent<HTMLDivElement>) => {
    let next = treeWidth;
    if (event.key === "ArrowLeft") next = treeWidth - 12;
    else if (event.key === "ArrowRight") next = treeWidth + 12;
    else if (event.key === "Home") next = WORKBENCH_TREE_MIN;
    else if (event.key === "End") next = maxTreeWidth(rootWidth);
    else return;
    event.preventDefault();
    const clamped = commitTreeWidth(next);
    onStateChange({ ...state, treeWidth: clamped });
  };

  /* ---- 预览渲染辅助 ---- */
  const imageDims = imgDims && imgDims.key === selected ? imgDims : null;
  const imgFailed = !!selected && imgErrorKey === selected;
  const metaText = (() => {
    if (!selected) return "";
    if (activePreview.status === "loading" || activePreview.status === "idle") return "读取中…";
    if (activePreview.status === "error") return `${typeLabel(displayName)} · 无法读取`;
    const data = activePreview.data;
    if (data.kind === "empty") return `${typeLabel(displayName)} · 0 字节`;
    if (data.kind === "unsupported") return `${typeLabel(displayName)} · ${formatBytes(data.bytes)}`;
    if (data.kind === "tooLarge") return `${typeLabel(displayName)} · ${formatBytes(data.bytes)}`;
    if (data.kind === "image") return `${imageTypeLabel(data.mime)} · ${imageDims ? `${imageDims.w} × ${imageDims.h} · ` : ""}${formatBytes(data.bytes)}`;
    const content = data.text.endsWith("\n") ? data.text.slice(0, -1) : data.text;
    const lines = content === "" ? 1 : content.split("\n").length;
    return `${typeLabel(displayName)} · ${lines} 行 · ${formatBytes(data.bytes)}`;
  })();

  const copyPath = () => {
    if (!selected) return;
    const done = (ok: boolean) => {
      setCopied(ok ? "ok" : "fail");
      window.clearTimeout(copyTimerRef.current);
      copyTimerRef.current = window.setTimeout(() => setCopied("idle"), 1800);
    };
    const clipboard = typeof navigator !== "undefined" ? navigator.clipboard : undefined;
    if (clipboard?.writeText) clipboard.writeText(selected).then(() => done(true)).catch(() => done(false));
    else done(false);
  };

  const renderNote = (row: Extract<TreeRow, { type: "note" }>) => (
    <div
      key={row.key}
      className={`wb-fm-note${row.tone === "error" ? " error" : ""}`}
      style={{ "--wb-depth": row.depth } as CSSProperties}
      role={row.tone === "error" ? "alert" : row.loading ? "status" : undefined}
    >
      {row.loading && <span className="wb-fm-spin" aria-hidden="true" />}
      <span>{row.text}</span>
      {row.retryPath !== undefined && <button type="button" className="wb-fm-link danger" onClick={() => retryDir(row.retryPath!)}>重试</button>}
    </div>
  );

  const renderEntryRow = (row: Extract<TreeRow, { type: "entry" }>) => {
    const { entry, depth, expanded, loading } = row;
    const isDir = entry.isDir;
    const isSelected = !isDir && entry.path === selected;
    const tabbable = entry.path === effectiveFocus && !q ? true : q ? entry.path === effectiveFocus : false;
    const className = `wb-fm-row${isDir ? " dir" : ""}${entry.path === "" ? " root" : ""}${isSelected ? " selected" : ""}`;
    return <div
      key={`entry:${entry.path}`}
      className={className}
      style={{ "--wb-depth": depth } as CSSProperties}
      role="treeitem"
      aria-level={depth + 1}
      aria-expanded={isDir ? !!expanded : undefined}
      aria-selected={isSelected ? true : undefined}
      aria-current={isSelected ? "true" : undefined}
      tabIndex={tabbable ? 0 : -1}
      data-path={entry.path}
      data-type={isDir ? "dir" : "file"}
      title={entry.name}
      onClick={() => handleEntryClick(entry)}
    >
      <span className="wb-fm-chev" aria-hidden="true">{isDir ? <Icon name="chevronRight" size={12} /> : null}</span>
      <FileTypeIcon kind={isDir ? "folder" : fileKindOf(entry.name)} size={16} />
      <span className="wb-fm-name">{q ? <MarkName name={entry.name} query={q} /> : entry.name}</span>
      {loading && <span className="wb-fm-row-spin" aria-hidden="true" />}
    </div>;
  };

  const renderPreviewBody = () => {
    if (activePreview.status === "loading" || activePreview.status === "idle") {
      const widths = [72, 54, 86, 64, 78, 48, 82, 60, 70, 44];
      return <div className="wb-fm-skeleton" role="status" aria-label={`正在读取 ${displayName}`}>
        {widths.map((width, index) => (
          <div className="wb-fm-skel-row" key={index}><span className="wb-fm-skel-ln" /><span className="wb-fm-skel-bar" style={{ width: `${width}%` }} /></div>
        ))}
      </div>;
    }
    if (activePreview.status === "error") {
      return <div className="wb-fm-state error" role="alert">
        <span className="wb-fm-state-ico"><Icon name="alert" size={22} /></span>
        <b>无法读取这个文件</b>
        <p>{activePreview.message}</p>
        <button type="button" className="wb-fm-btn sm" onClick={() => selected && loadPreview(selected)}><Icon name="refresh" size={12} />重试</button>
      </div>;
    }
    const data = activePreview.data;
    if (data.kind === "empty") {
      return <div className="wb-fm-state">
        <span className="wb-fm-state-ico"><Icon name="fileText" size={22} /></span>
        <b>这是一个空文件</b>
        <p>文件内容为空（0 字节），没有可显示的内容。</p>
      </div>;
    }
    if (data.kind === "tooLarge") {
      return <div className="wb-fm-state info">
        <span className="wb-fm-state-ico"><FileTypeIcon kind={fileKindOf(displayName)} size={24} /></span>
        <b>文件较大，未在侧栏预览</b>
        <p>文件大小 {formatBytes(data.bytes)}，超过侧栏 {formatLimit(data.limit)} 的只读预览上限；可在编码区打开查看。</p>
      </div>;
    }
    if (data.kind === "unsupported") {
      return <div className="wb-fm-state info">
        <span className="wb-fm-state-ico"><FileTypeIcon kind={fileKindOf(displayName)} size={24} /></span>
        <b>暂不支持在侧栏预览此文件</b>
        <p>{typeLabel(displayName)} 等二进制文件不会在侧栏加载；请在编码页签或对应系统应用中打开。</p>
      </div>;
    }
    if (data.kind === "image") {
      if (imgFailed) {
        return <div className="wb-fm-state error" role="alert">
          <span className="wb-fm-state-ico"><Icon name="alert" size={22} /></span>
          <b>图片无法解码或文件已损坏</b>
          <p>侧栏无法显示这张图片；可在编码页签或系统应用中打开。</p>
          <button type="button" className="wb-fm-btn sm" onClick={() => { setImgErrorKey(null); setImgDims(null); if (selected) loadPreview(selected); }}><Icon name="refresh" size={12} />重试</button>
        </div>;
      }
      return <div className="wb-fm-img-view">
        <div className="wb-fm-img-canvas">
          <img
            key={selected ?? "image"}
            src={data.dataUrl}
            alt={`${displayName} 图片预览`}
            onLoad={(event) => setImgDims({ key: selected ?? "", w: event.currentTarget.naturalWidth, h: event.currentTarget.naturalHeight })}
            onError={() => setImgErrorKey(selected ?? "")}
          />
        </div>
        <div className="wb-fm-img-caption"><Icon name="image" size={12} />图片预览 · 只读显示</div>
      </div>;
    }
    if (markdown) {
      if (mdView === "source") {
        const source = data.text.endsWith("\n") ? data.text.slice(0, -1) : data.text;
        return <pre className="wb-fm-md-source" aria-label={`${displayName} 源码`}>{source}</pre>;
      }
      if (mdError) {
        const source = data.text.endsWith("\n") ? data.text.slice(0, -1) : data.text;
        return <><div className="wb-fm-md-error" role="alert">Markdown 渲染失败，已显示源码</div><pre className="wb-fm-md-source" aria-label={`${displayName} 源码`}>{source}</pre></>;
      }
      if (mdHtml === null) return <div className="wb-fm-md-loading" role="status">正在渲染 Markdown…</div>;
      // renderMarkdown 已用 marked + DOMPurify 清洗并移除外部资源（restrictResources），此处仅挂载安全 HTML。
      return <div className="wb-fm-md" role="document" aria-label={`${displayName} 渲染预览`} dangerouslySetInnerHTML={{ __html: mdHtml }} />;
    }
    const content = data.text.endsWith("\n") ? data.text.slice(0, -1) : data.text;
    const lines = content.split("\n");
    return <div className="wb-fm-code" role="region" aria-label={`${displayName} 代码内容`}>
      {lines.map((line, index) => (
        <div className="wb-fm-code-line" key={index}>
          <span className="wb-fm-ln">{index + 1}</span>
          <span className="wb-fm-lc">{highlightLine(line)}</span>
        </div>
      ))}
    </div>;
  };

  const showNarrowPreview = narrow && narrowView === "preview" && !!selected;
  const openLabel = project.kind === "work" ? "在文档中打开" : "在编码中打开";
  const parents = selected ? selected.split("/").slice(0, -1) : [];
  const crumb = selected ? [project.name || "项目根目录", ...parents].join(" / ") : "";
  const treeBodyLoading = !rootUri
    ? null
    : !rootState
      ? "loading"
      : rootState.status === "error"
        ? "error"
        : rootState.status === "loading" && rootState.entries.length === 0
          ? "loading"
          : "ready";

  return <div
    ref={rootRef}
    className="wb-fm"
    data-narrow={narrow ? "true" : "false"}
    data-narrow-view={showNarrowPreview ? "preview" : "tree"}
    aria-label="文件管理"
  >
    <header className="wb-aux-head wb-fm-head">
      <button type="button" className="wb-fm-iconbtn wb-fm-back" onClick={onBackHome} aria-label="返回工具" title="返回工具"><Icon name="arrowLeft" size={16} /></button>
      <span className="wb-fm-head-ico"><Icon name="folder" size={14} /></span>
      <b className="wb-fm-head-title">文件管理</b>
      <span className="wb-fm-root" title={`项目根目录：${project.name}`}><Icon name="folder" size={11} /><span>{project.name}</span></span>
      <span className="wb-fm-spacer" />
      <button type="button" className={`wb-fm-iconbtn${refreshing ? " is-spinning" : ""}`} onClick={refresh} disabled={!rootUri} aria-label="刷新目录" title="刷新目录"><Icon name="refresh" size={15} /></button>
      <button type="button" className="wb-fm-iconbtn" onClick={onMaximize} aria-label={maximized ? "还原文件管理" : "最大化文件管理"} title={maximized ? "还原" : "最大化"}><Icon name={maximized ? "restore" : "maximize"} size={15} /></button>
      <button type="button" className="wb-fm-iconbtn" onClick={onClose} aria-label="关闭辅助栏" title="关闭"><Icon name="x" size={14} /></button>
    </header>

    <div className="wb-fm-body" style={{ "--wb-tree-w": `${treeWidth}px` } as CSSProperties}>
      <section className="wb-fm-tree-pane" aria-label="项目文件目录树">
        <div className="wb-fm-tree-toolbar">
          <label className="wb-fm-search">
            <Icon name="search" size={13} />
            <input
              ref={searchInputRef}
              type="search"
              autoComplete="off"
              spellCheck={false}
              placeholder="筛选文件名"
              aria-label="筛选文件名"
              value={query}
              onChange={(event) => { setQuery(event.target.value); setFocusPath(""); }}
            />
            {query && <button type="button" className="wb-fm-search-clear" onClick={() => { setQuery(""); setFocusPath(""); searchInputRef.current?.focus(); }} aria-label="清空筛选" title="清空筛选"><Icon name="x" size={11} /></button>}
          </label>
        </div>
        <div className="wb-fm-tree-scroll">
          {!rootUri && <div className="wb-fm-tree-message" role="status">
            <span className="wb-fm-tree-message-ico"><Icon name="folder" size={20} /></span>
            <b>当前项目没有可浏览的本地目录</b>
            <span>此项目未绑定本地根目录，无法使用文件管理。</span>
          </div>}
          {rootUri && treeBodyLoading === "loading" && <div className="wb-fm-tree-skeleton" role="status" aria-label="正在读取项目目录">
            {[68, 46, 58, 74, 50, 62, 44].map((width, index) => <div className="wb-fm-tree-sk-row" key={index}><span className="wb-fm-tree-sk-ico" /><span className="wb-fm-tree-sk-bar" style={{ width: `${width}%` }} /></div>)}
          </div>}
          {rootUri && treeBodyLoading === "error" && rootState?.status === "error" && <div className="wb-fm-tree-error" role="alert">
            <span className="wb-fm-err-ico"><Icon name="alert" size={20} /></span>
            <b>无法读取项目目录</b>
            <span>{rootState.message}。请确认项目根目录仍然可用，然后重试。</span>
            <button type="button" className="wb-fm-btn sm" onClick={() => { attemptedRef.current.delete(""); inflightRef.current.delete(""); loadDir(""); }}><Icon name="refresh" size={12} />重试</button>
          </div>}
          {rootUri && treeBodyLoading === "ready" && (searchMiss
            ? <div className="wb-fm-search-empty"><b>没有匹配「{trimmedQuery}」的文件</b>试试更短的关键词，或清空筛选查看全部目录。</div>
            : <div className="wb-fm-tree-list" role="tree" aria-label={`${project.name} 目录树`} onKeyDown={handleTreeKey}>
              {rows.map((row) => (row.type === "note" ? renderNote(row) : renderEntryRow(row)))}
            </div>)}
        </div>
      </section>

      {!narrow && <>
        <div
          ref={dividerRef}
          className="wb-fm-split"
          role="separator"
          aria-orientation="vertical"
          aria-label="调整目录树宽度"
          aria-valuemin={WORKBENCH_TREE_MIN}
          aria-valuemax={maxTreeWidth(rootWidth)}
          aria-valuenow={treeWidth}
          tabIndex={0}
          onPointerDown={onDividerPointerDown}
          onPointerMove={onDividerPointerMove}
          onPointerUp={endDividerDrag}
          onPointerCancel={endDividerDrag}
          onKeyDown={onDividerKeyDown}
        />
      </>}

      <section className="wb-fm-preview" aria-label="文件预览">
        {!selected && <div className="wb-fm-preview-empty">
          <div className="wb-fm-empty-inner">
            <span className="wb-fm-empty-ico"><Icon name="fileText" size={24} /></span>
            <b>选择文件查看内容</b>
            <p>从左侧目录树点击文件，将在这里只读显示；不会修改原件。</p>
            <small><Icon name="lock" size={11} />只读预览</small>
          </div>
        </div>}
        {selected && <>
          <header className="wb-fm-preview-head">
            <button type="button" className="wb-fm-iconbtn wb-fm-pv-back" onClick={backToTree} aria-label="返回目录" title="返回目录"><Icon name="arrowLeft" size={16} /></button>
            <span className="wb-fm-pv-ico"><FileTypeIcon kind={fileKindOf(displayName)} size={18} /></span>
            <div className="wb-fm-pv-titles">
              <b className="wb-fm-pv-name" title={displayName}>{displayName}</b>
              <span className="wb-fm-pv-path" title={crumb}>{crumb}</span>
            </div>
            <div className="wb-fm-pv-tools">
              {markdown && activePreview.status === "ready" && activePreview.data.kind === "text" && (
                <div className="wb-fm-seg" role="group" aria-label="Markdown 显示方式">
                  <button type="button" aria-pressed={mdView === "preview"} onClick={() => setMdView("preview")}>预览</button>
                  <button type="button" aria-pressed={mdView === "source"} onClick={() => setMdView("source")}>源码</button>
                </div>
              )}
              {activePreview.status === "ready" && activePreview.data.kind !== "unsupported" && activePreview.data.kind !== "tooLarge" && activePreview.data.kind !== "empty" && <span className="wb-fm-tag">只读</span>}
              <button type="button" className="wb-fm-iconbtn" onClick={copyPath} aria-label="复制文件路径" title="复制路径"><Icon name="copy" size={14} /></button>
            </div>
          </header>
          <div className="wb-fm-preview-body">{renderPreviewBody()}</div>
          <footer className="wb-fm-preview-foot">
            <span className="wb-fm-meta" title={metaText}>{metaText}</span>
            <span className="wb-fm-sr" role="status" aria-live="polite">{copied === "ok" ? "已复制路径" : copied === "fail" ? "复制失败，请手动复制" : ""}</span>
            <button type="button" className="wb-fm-btn sm" onClick={() => selected && onOpenFile({ path: selected, name: displayName })}><Icon name="external" size={12} />{openLabel}</button>
          </footer>
        </>}
      </section>
    </div>
  </div>;
}

export type { WorkbenchDirEntry, WorkbenchPreview };
