/**
 * 编码区（CR-014 AC-09）：左文件树 + 右页签栏 + CodeMirror 6 编辑器。
 * - 语言按文件名由 syntax.ts 选择；行号由 basicSetup 默认开启。
 * - 修改 mark dirty；Ctrl+S = fsWriteFile(rootUri, path, content)，成功清脏标记并 toast。
 * - 非文本扩展名（png/jpg/pdf/zip/exe…）显示只读提示 Empty。
 * - 主题跟随 html[data-theme]（MutationObserver）：浅/深两套 IntelliJ Islands 风格配色（editor-theme.ts）。
 * - 字号读取 setting editor.fontSize（默认 13）。
 * - 多页签：切换时保存各自 EditorState、模式与阅读/编辑滚动位置，切回恢复。
 * - UI-CR045-v1 / SC-045-04：Markdown 默认阅读，阅读只投影当前缓冲，CodeMirror 保活。
 */
import { useCallback, useEffect, useId, useLayoutEffect, useMemo, useRef, useState } from "react";
import { EditorView, keymap } from "@codemirror/view";
import type { ViewUpdate } from "@codemirror/view";
import { Compartment, EditorState, Prec, StateEffect, StateField, Text, EditorSelection } from "@codemirror/state";
import type { Extension } from "@codemirror/state";
import { Decoration } from "@codemirror/view";
import type { DecorationSet } from "@codemirror/view";
import { onLocate, takePendingLocate } from "@/modules/locate";
import type { LocateDetail } from "@/modules/locate";
import { undoDepth, redoDepth } from "@codemirror/commands";
import { basicSetup } from "codemirror";
import { editorTheme } from "./editor-theme";
import { indentGuides } from "./indent-guides";
import * as api from "@/api";
import { directoryPage } from "@/api/editor-performance";
import { Icon } from "@/components/icons";
import { Confirm, Empty, renderMarkdown, useToast } from "@/components/ui";
import { PaneClose, PaneToggle, ResizeHandle, usePaneWidth, type PaneWidthController } from "@/components/pane-resize";
import { useApp } from "@/store/app";
import { FileTree } from "./FileTree";
import { EditorTabs, baseName, type TabCloseAction } from "./EditorTabs";
import { GotoPopup } from "./navigation/GotoPopup";
import { navigationExtension, onGotoPicker, onLspHover, closeLspHover, pickGotoTarget, closeGotoPicker, gotoDefinitionAt, gotoImplementationsAt, gotoSupertypesAt, invalidateNavigation } from "./navigation/goto";
import type { GotoPickerState, LspHoverTooltipState, GotoDeps } from "./navigation/goto";
import {
  isVirtualOrExternalUri,
  lspPrewarm,
  lspReadReadonlyDoc,
  lspShutdownRoot,
  lspStatus,
  lspSyncDocument,
  type LspStatusInfo,
} from "./navigation/lspClient";
import { requestOpenPluginSettings, type PluginKind } from "@/modules/settings/pluginStore";
import { inheritanceGutter } from "./navigation/InheritanceGutter";
import { languageInfoFor } from "./navigation/adapters/registry";
import { FileContextMenu, type ContextMenuEntry } from "./FileContextMenu";
import { sharedIndex, resetSharedIndex } from "./navigation/symbols";
import { historyBack, historyForward, clearHistory } from "./navigation/history";
import { DirtyTracker, SaveQueue } from "./performance-model";
import { loadDocument, DocumentSaveSession } from "./document-session";
import { lineEndings, preserveLineEndings } from "./line-endings";
import { WindowPreview } from "./WindowPreview";
import { DirectoryTreeSession } from "./directory-session";
import { languageFor, loadLanguageFor, syntaxIdFor } from "./syntax";
import "./CodeArea.css";

const DEFAULT_FONT_SIZE = 13;

/** 定位高亮（一次性）：目标行整行高亮，文档再次编辑即清除，避免陈旧标记。 */
const setLineHighlight = StateEffect.define<number | null>();
const lineHighlightField = StateField.define<number | null>({
  create: () => null,
  update(value, tr) {
    for (const e of tr.effects) if (e.is(setLineHighlight)) return e.value;
    if (tr.docChanged) return null;
    return value;
  },
  provide: f =>
    EditorView.decorations.from(f, (v): DecorationSet =>
      v == null ? Decoration.set([]) : Decoration.set([Decoration.line({ class: "cda-line-hl" }).range(v)])
    ),
});

function errMsg(e: unknown): string {
  if (typeof e === "string") return e;
  if (e instanceof Error) return e.message;
  return String(e);
}

/** 非文本扩展名集合（只读提示，不进编辑器）。 */
const BINARY_EXT = new Set([
  "png", "jpg", "jpeg", "gif", "bmp", "webp", "ico", "icns", "tif", "tiff", "pdf",
  "zip", "rar", "7z", "tar", "gz", "tgz", "bz2", "xz", "iso", "dmg", "img", "apk",
  "exe", "dll", "so", "dylib", "bin", "dat", "msi", "obj", "o", "a", "lib", "pdb",
  "woff", "woff2", "ttf", "otf", "eot", "mp3", "wav", "flac", "ogg", "mp4", "avi",
  "mov", "mkv", "webm", "db", "sqlite", "sqlite3", "jar", "class", "pyc", "pyo", "wasm",
  "doc", "docx", "xls", "xlsx", "ppt", "pptx", "odt", "ods", "odp", "rtf",
]);

function extOf(path: string): string {
  const b = baseName(path);
  const i = b.lastIndexOf(".");
  return i > 0 ? b.slice(i + 1).toLowerCase() : "";
}

const isBinaryPath = (path: string) => BINARY_EXT.has(extOf(path));
const isMarkdownPath = (path: string) => ["md", "markdown"].includes(extOf(path));

const fontTheme = (px: number): Extension => EditorView.theme({ "&": { fontSize: `${px}px`, lineHeight: "1.6" } });

/** 跟随 html[data-theme]（MutationObserver）。 */
function useHtmlTheme(): "light" | "dark" {
  const read = (): "light" | "dark" => (document.documentElement.dataset.theme === "dark" ? "dark" : "light");
  const [theme, setTheme] = useState<"light" | "dark">(read);
  useEffect(() => {
    const obs = new MutationObserver(() => setTheme(read()));
    obs.observe(document.documentElement, { attributes: true, attributeFilter: ["data-theme"] });
    return () => obs.disconnect();
  }, []);
  return theme;
}

/** EditorState carries undo/selection; scroll and mode are independent per file. */
interface Tab {
  path: string;
  saved: Text; // Immutable checkpoint; typing never creates a full string.
  tracker: DirtyTracker | null;
  queue: SaveQueue<EditorState> | null;
  saveSession?: DocumentSaveSession<EditorState>;
  savedState: EditorState | null;
  autoSaveTimer?: number;
  saving: boolean;
  saveError: string | null;
  hash: string;
  encoding: string;
  lineEnding: string;
  mixedLineEndings: boolean;
  preview: boolean;
  /** 预览页签（CR-090 SC-090-05）：斜体、可被下一次预览替换；与上面的「窗口预览」语义不同 */
  isPreview: boolean;
  windowOnly: boolean;
  sizeBytes: number;
  suspended: boolean;
  parkedSelection?: EditorSelection;
  notify: () => void;
  dirty: boolean;
  binary: boolean;
  state: EditorState | null;
  scroll: number;
  scrollLeft: number;
  readScroll: number;
  mode: "reading" | "editing";
  /** CR-160：外部依赖包 / 反编译虚拟只读页签（绝不写盘）。 */
  readonlyExternal?: boolean;
  displayName?: string;
  displayPath?: string;
  packageLabel?: string;
  sourceKind?: "external-file" | "jar-source" | "decompiled";
}

const parkedSessions = new Map<string, { tabs: Tab[]; active: string | null }>();
const liveSessions = new Map<symbol, () => Tab[]>();
const openingReservations = new Map<symbol, number>();
const modelCost = (tab: Tab) => tab.state ? tab.state.doc.length * 4 + tab.state.doc.lines * 16 : 0;

function emptyTab(path: string): Tab {
  return { path, saved: Text.empty, dirty: false, binary: false, state: null, scroll: 0, scrollLeft: 0, readScroll: 0, mode: "editing", tracker: null, queue: null, savedState: null, saving: false, saveError: null, hash: "", encoding: "utf-8", lineEnding: "\n", mixedLineEndings: false, preview: false, isPreview: false, windowOnly: false, sizeBytes: 0, suspended: false, notify: () => {} };
}

function normalizeLocalTabKey(pathOrUri: string): string {
  if (isVirtualOrExternalUri(pathOrUri)) return pathOrUri;
  return pathOrUri.replace(/\\/g, "/").replace(/^\/\/?\?\//, "").toLowerCase();
}

function sameTabPath(a: string, b: string): boolean {
  return a === b || normalizeLocalTabKey(a) === normalizeLocalTabKey(b);
}

function toRelativeEditorPath(rootUri: string, filePath: string): string {
  const normFile = filePath.replace(/\\/g, "/").replace(/^\/\/?\?\//, "").replace(/^\/+/, "");
  const normRoot = rootUri.replace(/^file:\/\//i, "").replace(/\\/g, "/").replace(/^\/\/?\?\//, "").replace(/\/+$/, "").replace(/^\/+/, "");
  if (normRoot && normFile.toLowerCase().startsWith(normRoot.toLowerCase() + "/")) {
    return normFile.slice(normRoot.length + 1);
  }
  return filePath.replace(/\\/g, "/").replace(/^\.?\//, "");
}

function readSelectionLineSpan(state: EditorState): { startLine: number; endLine: number } | null {
  const { from, to } = state.selection.main;
  if (from >= to) return null;
  const startLine = state.doc.lineAt(from).number;
  const endLineInfo = state.doc.lineAt(to);
  const endLine = endLineInfo.from === to ? Math.max(startLine, endLineInfo.number - 1) : endLineInfo.number;
  return { startLine, endLine };
}

const CONFIGURABLE_LSP_IDS = new Set(["lsp-java", "lsp-dotnet", "lsp-python", "lsp-clangd"]);

function MarkdownReading({ tab, source }: { tab: Tab; source: string }) {
  const readerRef = useRef<HTMLElement | null>(null);
  const [result, setResult] = useState<{ source: string; html: string; error?: string } | null>(null);
  useEffect(() => {
    let alive = true;
    renderMarkdown(source, { restrictResources: true })
      .then(html => { if (alive) setResult({ source, html }); })
      .catch(error => { if (alive) setResult({ source, html: "", error: errMsg(error) }); });
    return () => { alive = false; };
  }, [source]);
  const current = result?.source === source ? result : null;
  useLayoutEffect(() => {
    if (readerRef.current && current) readerRef.current.scrollTop = tab.readScroll;
  }, [current, tab]);
  return <article ref={readerRef} className="cda-md-reader" tabIndex={0} aria-label={`${baseName(tab.path)} 阅读正文`} aria-busy={!current}
    onScroll={event => { if (current) tab.readScroll = event.currentTarget.scrollTop; }}
    onClick={event => {
      const anchor = (event.target as Element).closest<HTMLAnchorElement>("a[href]");
      if (!anchor) return;
      // Heading navigation stays in this document; never resolves another app panel's IDs.
      event.preventDefault();
      const href = anchor.getAttribute("href");
      if (!href?.startsWith("#")) return;
      let id: string;
      try { id = decodeURIComponent(href.slice(1)); } catch { return; }
      const heading = Array.from(event.currentTarget.querySelectorAll<HTMLElement>("h1,h2,h3,h4,h5,h6"))
        .find(element => element.id === id);
      if (heading) event.currentTarget.scrollTop += heading.getBoundingClientRect().top - event.currentTarget.getBoundingClientRect().top;
    }}>
    {current?.error && <p className="cda-reading-error" role="alert">阅读渲染失败：{current.error}。当前草稿仍完整保留，可切回编辑。</p>}
    {current && !current.error ? <div dangerouslySetInnerHTML={{ __html: current.html }} /> : <pre className="cda-reading-source">{source}</pre>}
  </article>;
}

/* ---------- CodeArea ---------- */

export function CodeArea({ rootUri, projectId, className, hideTree = false, visible = true, leftPane }: { rootUri: string; projectId?: string; className?: string; hideTree?: boolean; visible?: boolean; leftPane?: PaneWidthController }) {
  const toast = useToast();
  const appCtx = useApp();
  const containerRef = useRef<HTMLDivElement | null>(null);
  const treeId = useId();
  const ownTreePane = usePaneWidth(`code:${projectId ?? rootUri}:${rootUri}`, "files", {
    default: 351, min: 180, max: 480, side: "left", containerRef, minCenter: 320,
    visible: hideTree ? false : undefined, disabled: !visible || hideTree,
  });
  // CR-156：编码区文件树与 Git 管理共用同一左侧栏宽度控制器（同一默认值与手动宽度）。
  const treePane = leftPane ?? ownTreePane;
  const [closeTarget, setCloseTarget] = useState<{ tabs: Tab[]; reviewed: Map<Tab, Text | undefined>; batch: boolean } | null>(null);
  const [openingStatus, setOpeningStatus] = useState<string | null>(null);
  const [discardTarget, setDiscardTarget] = useState<string | null>(null);
  const visibleRef = useRef(visible);
  visibleRef.current = visible;
  const openingRef = useRef(new Map<string, Promise<void>>());
  const openingSerialRef = useRef<Promise<void>>(Promise.resolve());
  const fileRequestRef = useRef(0);
  const [, setVer] = useState(0);
  const rerender = useCallback(() => setVer(v => v + 1), []);

  const hostRef = useRef<HTMLDivElement | null>(null);
  const viewRef = useRef<EditorView | null>(null);
  const tabsRef = useRef<Tab[]>([]);
  const activeRef = useRef<string | null>(null);
  const rootUriRef = useRef(rootUri);
  const sessionOwner = useRef(Symbol("editor-session")).current;
  const activeScope = useRef("");
  const openFileRef = useRef<(path: string, opts?: { preview?: boolean }) => Promise<void>>(async () => {});
  /** locateTarget 的转发 ref：编辑器扩展在渲染期创建，早于 locateTarget 定义（CR-090 导航）。 */
  const locateTargetRef = useRef<(path: string, line?: number, col?: number) => Promise<void>>(async () => {});
  const [picker, setPicker] = useState<GotoPickerState>({ open: false, title: "", targets: [] });
  const [lspHoverTip, setLspHoverTip] = useState<LspHoverTooltipState>({ open: false, x: 0, y: 0, engineLabel: "", signature: "", documentation: "" });
  const [lspInfo, setLspInfo] = useState<LspStatusInfo | null>(null);
  const lspSyncTimerRef = useRef<number | null>(null);
  const [editorMenu, setEditorMenu] = useState<{ x: number; y: number; offset: number } | null>(null);
  const [selectionSpan, setSelectionSpan] = useState<{ startLine: number; endLine: number } | null>(null);
  const sendToAiRef = useRef<() => boolean>(() => false);
  const [singleClickOpen, setSingleClickOpen] = useState<boolean>(() => {
    try { return localStorage.getItem("cda.singleClickOpen") === "1"; } catch { return false; }
  });
  // 会话实例由CodeArea而非文件树DOM持有，折叠/切页复用；根或项目变化隔离并释放旧I/O。
  const directorySession = useMemo(() => new DirectoryTreeSession((path, cursor) => directoryPage(rootUri, path, cursor)), [rootUri, projectId]);
  useEffect(() => () => directorySession.dispose(), [directorySession]);
  const changeSingleClickOpen = (value: boolean) => {
    setSingleClickOpen(value);
    try { localStorage.setItem("cda.singleClickOpen", value ? "1" : "0"); } catch { /* 忽略存储失败 */ }
  };

  const langComp = useRef(new Compartment()).current;
  const themeComp = useRef(new Compartment()).current;
  const fontComp = useRef(new Compartment()).current;
  const themeRef = useRef<"light" | "dark">("light");
  const fontRef = useRef(DEFAULT_FONT_SIZE);

  const theme = useHtmlTheme();

  /* ---------- 保存（Ctrl+S）/ 脏标记 ---------- */

  const saveTab = useCallback((tab: Tab, retry = false) => {
    window.clearTimeout(tab.autoSaveTimer);
    if (tab.readonlyExternal || (!tab.dirty && !tab.saveSession?.unresolved) || !tab.state || !tab.queue || (tab.saveError && !retry)) return;
    if (retry) tab.saveError = null;
    void tab.queue.request(tab.state).catch(e => {
      tab.saveError = errMsg(e); tab.notify();
    });
  }, [rerender]);
  const saveActive = useCallback(async () => {
    const tab = tabsRef.current.find(t => t.path === activeRef.current);
    if (!tab || tab.binary || tab.windowOnly || tab.readonlyExternal) return;
    if (viewRef.current) tab.state = viewRef.current.state;
    saveTab(tab, true);
  }, [saveTab]);

  // Reading has no focused CodeMirror; keep Ctrl+S scoped to the visible active buffer.
  useEffect(() => {
    const onSave = (event: KeyboardEvent) => {
      if (!visibleRef.current || !(event.ctrlKey || event.metaKey) || event.altKey || event.shiftKey || event.key.toLowerCase() !== "s") return;
      const tab = tabsRef.current.find(t => t.path === activeRef.current);
      if (!tab || tab.binary || tab.mode !== "reading") return;
      const target = event.target instanceof Element ? event.target : null;
      if (target?.closest("input,textarea,[contenteditable='true'],[role='dialog']")) return;
      if (document.querySelector("dialog[open],[role='dialog']")) return;
      event.preventDefault();
      void saveActive();
    };
    window.addEventListener("keydown", onSave);
    return () => window.removeEventListener("keydown", onSave);
  }, [saveActive]);

  const onUpdate = useCallback(
    (u: ViewUpdate) => {
      const path = activeRef.current;
      const tab = path ? tabsRef.current.find(t => t.path === path) : null;
      if (!tab || tab.binary || tab.windowOnly || tab.suspended) return;
      if (u.selectionSet || u.docChanged) {
        const nextSpan = readSelectionLineSpan(u.state);
        setSelectionSpan(prev =>
          prev?.startLine === nextSpan?.startLine && prev?.endLine === nextSpan?.endLine ? prev : nextSpan
        );
      }
      if (tab.readonlyExternal) {
        tab.state = u.state;
        return;
      }
      tab.state = u.state;
      if (!u.docChanged) return;
      if (lspSyncTimerRef.current != null) window.clearTimeout(lspSyncTimerRef.current);
      const snapRoot = rootUriRef.current;
      const snapPath = tab.path;
      // CR-165：持有不可变 CodeMirror Text 引用（O(1)），仅在 250ms 防抖到期时执行一次 doc.toString()，
      // 消除编辑数千行大文件时每次敲键都同步拼接整份字符串引起的卡顿与 GC 抖动。
      const snapDoc = u.state.doc;
      lspSyncTimerRef.current = window.setTimeout(() => {
        void lspSyncDocument(snapRoot, snapPath, snapDoc.toString(), false);
      }, 250);
      tab.tracker?.update(u.state.doc);
      window.clearTimeout(tab.autoSaveTimer);
      if (tab.dirty && !tab.saveError) tab.autoSaveTimer = window.setTimeout(() => saveTab(tab), 1000);
    },
    [rerender, saveTab]
  );

  /* ---------- 扩展（创建一次；语言/主题/字号走 Compartment） ---------- */

  // CR-090：导航扩展只创建一次（内含 StateField），notify 走 ref，避免因 toast 引用变化重建。
  const toastRef = useRef(toast);
  toastRef.current = toast;
  const navExt = useMemo(
    () => navigationExtension({
      rootUri: () => rootUriRef.current,
      openAt: (p, l, c) => { void locateTargetRef.current(p, l, c); },
      notify: (msg, kind) => toastRef.current(msg, kind === "warn" ? "warn" : "info"),
      currentPath: () => activeRef.current,
    }),
    []
  );

  /** CR-094：继承跳转（Ctrl+Alt+B / Ctrl+U / gutter / 右键菜单）共用的依赖；用 ref 保持稳定。 */
  const navDepsRef = useRef<GotoDeps | null>(null);
  navDepsRef.current = {
    index: () => sharedIndex(rootUriRef.current),
    openAt: (p, l, c) => { void locateTargetRef.current(p, l, c); },
    notify: (msg, kind) => toastRef.current(msg, kind === "warn" ? "warn" : "info"),
    currentPath: () => activeRef.current,
    currentScope: () => rootUriRef.current,
    currentText: () => viewRef.current?.state.doc.toString() ?? null,
  };

  const gutterExt = useMemo(
    () => inheritanceGutter({
      index: () => sharedIndex(rootUriRef.current).catch(() => null),
      currentPath: () => activeRef.current,
      openAt: (p, l, c) => { void locateTargetRef.current(p, l, c); },
      navigate: (kind, offset) => {
        const deps = navDepsRef.current;
        if (deps) void (kind === "implementation" ? gotoImplementationsAt : gotoSupertypesAt)(deps, offset);
      },
    }),
    []
  );

  const sendActiveToAi = useCallback((): boolean => {
    const path = activeRef.current;
    const tab = path ? tabsRef.current.find(t => t.path === path) : null;
    if (!tab || tab.binary) return false;
    const rawRelPath = tab.readonlyExternal
      ? (tab.displayPath || tab.displayName || tab.path)
      : toRelativeEditorPath(rootUriRef.current, tab.path);
    const relPath = rawRelPath.replace(/\\/g, "/");
    const state = viewRef.current?.state ?? tab.state;
    const canReadEditorSelection = tab.mode === "editing" && !tab.windowOnly && !tab.suspended && state != null;
    const span = canReadEditorSelection && state ? readSelectionLineSpan(state) : null;
    if (appCtx && !appCtx.aiVisible) {
      appCtx.setAiVisible(true);
    }
    if (span && state) {
      const { from, to } = state.selection.main;
      const selectedText = state.doc.sliceString(from, Math.min(to, from + 6000));
      const { startLine, endLine } = span;
      window.dispatchEvent(new CustomEvent("app:inject-ai-context", {
        detail: {
          projectId,
          ref: {
            kind: "file",
            objectId: relPath,
            display: startLine === endLine ? `${baseName(relPath)}:${startLine}` : `${baseName(relPath)}:${startLine}-${endLine}`,
          },
          appendText: selectedText ? `\n\`\`\`${extOf(relPath)}\n// ${relPath}:${startLine}-${endLine}\n${selectedText}\n\`\`\`\n` : undefined,
          focus: true,
        },
      }));
    } else {
      window.dispatchEvent(new CustomEvent("app:inject-ai-context", {
        detail: {
          projectId,
          ref: {
            kind: "file",
            objectId: relPath,
            display: baseName(relPath),
          },
          appendText: undefined,
          focus: true,
        },
      }));
    }
    return true;
  }, [appCtx, projectId]);
  sendToAiRef.current = sendActiveToAi;

  // Reading / WindowPreview mode has no focused CodeMirror; keep Ctrl+L / Cmd+L available whenever an active text file is open.
  useEffect(() => {
    const onSendKey = (event: KeyboardEvent) => {
      if (!visibleRef.current || event.defaultPrevented) return;
      if (!(event.ctrlKey || event.metaKey) || event.altKey || event.shiftKey || event.key.toLowerCase() !== "l") return;
      if (document.querySelector("dialog[open],[role='dialog']")) return;
      const target = event.target instanceof Element ? event.target : null;
      if (target?.closest("input,textarea,[role='textbox']") && !target.closest(".cm-content")) return;
      if (sendToAiRef.current()) {
        event.preventDefault();
      }
    };
    window.addEventListener("keydown", onSendKey);
    return () => window.removeEventListener("keydown", onSendKey);
  }, []);

  const extensions = useMemo<Extension[]>(
    () => [
      basicSetup,
      indentGuides,
      Prec.highest(keymap.of([
        { key: "Mod-s", run: () => { if (!visibleRef.current) return false; void saveActive(); return true; } },
        { key: "Mod-l", run: () => { if (!visibleRef.current) return false; return sendToAiRef.current(); } },
      ])),
      EditorView.updateListener.of(onUpdate),
      EditorView.domEventHandlers({ blur: () => { const tab = tabsRef.current.find(t => t.path === activeRef.current); if (tab) saveTab(tab); return false; } }),
      lineHighlightField,
      navExt,
      gutterExt,
      langComp.of([]),
      themeComp.of([]),
      fontComp.of(fontTheme(DEFAULT_FONT_SIZE)),
    ],
    [saveActive, saveTab, onUpdate, langComp, themeComp, fontComp, navExt, gutterExt]
  );

  /** 对当前视图重配语言 / 主题 / 字号（切页签或主题字号变化后调用；未缓存语言异步按需加载并无感热更新）。 */
  const applyCompartments = useCallback(
    (view: EditorView, path: string | null) => {
      const tab = path ? tabsRef.current.find(t => t.path === path) : null;
      const syntaxPath = tab?.displayName && tab.readonlyExternal ? tab.displayName.replace(/\.class$/i, ".java") : path;
      const syncLang = syntaxPath ? languageFor(syntaxPath) : [];
      view.dispatch({
        effects: [
          langComp.reconfigure(syncLang),
          themeComp.reconfigure(editorTheme(themeRef.current)),
          fontComp.reconfigure(fontTheme(fontRef.current)),
        ],
      });
      if (syntaxPath && syntaxIdFor(syntaxPath) !== "plain" && Array.isArray(syncLang) && syncLang.length === 0) {
        const targetPath = path;
        void loadLanguageFor(syntaxPath).then(ext => {
          if (Array.isArray(ext) && ext.length === 0) return;
          if (viewRef.current === view && activeRef.current === targetPath) {
            view.dispatch({ effects: langComp.reconfigure(ext) });
          }
        });
      }
    },
    [langComp, themeComp, fontComp]
  );

  /* ---------- 编辑器生命周期 / 设置 ---------- */

  useEffect(() => {
    const host = hostRef.current;
    if (!host) return;
    const view = new EditorView({ state: EditorState.create({ doc: "", extensions }), parent: host });
    viewRef.current = view;
    const rememberScroll = () => {
      const tab = tabsRef.current.find(t => t.path === activeRef.current);
      if (!tab || tab.binary || tab.mode !== "editing") return;
      tab.scroll = view.scrollDOM.scrollTop;
      tab.scrollLeft = view.scrollDOM.scrollLeft;
    };
    view.scrollDOM.addEventListener("scroll", rememberScroll, { passive: true });
    return () => {
      view.scrollDOM.removeEventListener("scroll", rememberScroll);
      view.destroy();
      if (viewRef.current === view) viewRef.current = null;
    };
  }, [extensions]);

  // 主题变化 → 重配主题 compartment
  useEffect(() => {
    themeRef.current = theme;
    const view = viewRef.current;
    if (view) applyCompartments(view, activeRef.current);
  }, [theme, applyCompartments]);

  // 字号设置读取（默认 13，限 10–28）
  useEffect(() => {
    let alive = true;
    api.getSetting("editor.fontSize")
      .then(v => {
        if (!alive) return;
        const n = v == null ? NaN : Number.parseInt(v, 10);
        const px = Number.isFinite(n) && n >= 10 && n <= 28 ? n : DEFAULT_FONT_SIZE;
        fontRef.current = px;
        const view = viewRef.current;
        if (view) applyCompartments(view, activeRef.current);
      })
      .catch(() => {});
    return () => {
      alive = false;
    };
  }, [applyCompartments]);

  // Scope ownership survives project navigation/unmount without discarding failed drafts.
  useEffect(() => {
    const key = JSON.stringify([projectId ?? "", rootUri]); activeScope.current = key;
    rootUriRef.current = rootUri; fileRequestRef.current++; openingRef.current.clear();
    setCloseTarget(null); setDiscardTarget(null); setOpeningStatus(null);
    const parked = parkedSessions.get(key); parkedSessions.delete(key);
    tabsRef.current = parked?.tabs ?? []; activeRef.current = parked?.active ?? null;
    liveSessions.set(sessionOwner, () => tabsRef.current);
    for (const tab of tabsRef.current) {
      tab.notify = () => { if (activeScope.current === key) rerender(); };
      const rebind = (state: EditorState | null) => state ? state.update({ effects: StateEffect.reconfigure.of([...extensions, preserveLineEndings(state.field(lineEndings), tab.lineEnding)]) }).state : null;
      tab.state = rebind(tab.state); tab.savedState = rebind(tab.savedState);
    }
    const active = tabsRef.current.find(t => t.path === activeRef.current);
    const view = viewRef.current;
    if (view) { view.setState(active?.state ?? EditorState.create({ doc: "", extensions })); applyCompartments(view, active?.path ?? null); }
    if (active?.suspended) queueMicrotask(() => void openFileRef.current(active.path));
    rerender();
    return () => {
      fileRequestRef.current++; activeScope.current = "";
      for (const tab of tabsRef.current) { window.clearTimeout(tab.autoSaveTimer); tab.notify = () => {}; saveTab(tab); }
      parkedSessions.set(key, { tabs: tabsRef.current, active: activeRef.current }); liveSessions.delete(sessionOwner);
    };
  }, [rootUri, projectId, sessionOwner, extensions, applyCompartments, rerender, saveTab]);

  /* ---------- 页签操作 ---------- */

  /** 切换活动页签：先保存旧页签状态与滚动，再恢复目标页签。 */
  const activate = useCallback(
    (path: string | null) => {
      const view = viewRef.current;
      const cur = activeRef.current;
      if (cur === path && view) { const same = tabsRef.current.find(t => t.path === path); if (same?.state && same.state !== view.state) view.setState(same.state); applyCompartments(view, path); rerender(); return; }
      if (cur && cur !== path && view) {
        const curTab = tabsRef.current.find(t => t.path === cur);
        if (curTab && !curTab.binary && !curTab.windowOnly) {
          curTab.state = view.state;
          saveTab(curTab);
          if (curTab.mode === "editing") {
            curTab.scroll = view.scrollDOM.scrollTop;
            curTab.scrollLeft = view.scrollDOM.scrollLeft;
          }
        }
      }
      activeRef.current = path;
      const tab = path ? tabsRef.current.find(t => t.path === path) : null;
      if (view) {
        if (tab && !tab.binary && !tab.windowOnly) {
          const nextState = tab.state ?? EditorState.create({ doc: tab.saved, extensions });
          view.setState(nextState);
          setSelectionSpan(readSelectionLineSpan(nextState));
          applyCompartments(view, path);
          const top = tab.scroll;
          const left = tab.scrollLeft;
          requestAnimationFrame(() => {
            if (viewRef.current === view && activeRef.current === path && tab.mode === "editing") {
              view.scrollDOM.scrollTop = top;
              view.scrollDOM.scrollLeft = left;
              view.requestMeasure();
            }
          });
        } else {
          // 无页签或二进制页签：编辑器清空并隐藏
          view.setState(EditorState.create({ doc: "", extensions }));
          setSelectionSpan(null);
          applyCompartments(view, path);
        }
      }
      rerender();
    },
    [extensions, applyCompartments, rerender, saveTab]
  );

  const openFile = useCallback(async (path: string, opts?: { preview?: boolean }) => {
    const seq = ++fileRequestRef.current;
    const root = rootUriRef.current;
    const existing = tabsRef.current.find(t => sameTabPath(t.path, path));
    if (existing && !existing.suspended) { existing.isPreview = !!opts?.preview; activate(existing.path); return; }
    if (opts?.preview) {
      // 预览页签只占一个槽位：先移除旧的无脏预览页签（CR-090 SC-090-05）。
      const oldIdx = tabsRef.current.findIndex(t => t.isPreview && !t.dirty);
      if (oldIdx >= 0) {
        const old = tabsRef.current[oldIdx];
        old.tracker?.dispose(); old.queue?.dispose();
        tabsRef.current = tabsRef.current.filter((_, i) => i !== oldIdx);
      }
    }
    if (isBinaryPath(path)) {
      if (isVirtualOrExternalUri(path)) {
        // 虚拟/外部 URI（如 jdt://.../RestTemplate.class）走受控只读反编译通道，不按本地二进制拦截
      } else {
        const tab = emptyTab(path); tab.binary = true; tab.isPreview = !!opts?.preview; tabsRef.current.push(tab); activate(path); return;
      }
    }
    if (isVirtualOrExternalUri(path)) {
      setOpeningStatus("正在只读加载外部依赖源码…");
      try {
        const payload = await lspReadReadonlyDoc(root, path);
        if (rootUriRef.current !== root || fileRequestRef.current !== seq || !viewRef.current) return;
        const tab = existing ?? emptyTab(path);
        tab.suspended = false;
        tab.readonlyExternal = true;
        tab.displayName = payload.displayName;
        tab.displayPath = payload.displayPath;
        tab.packageLabel = payload.packageLabel;
        tab.sourceKind = payload.sourceKind;
        tab.saved = Text.of(payload.content.split(/\r?\n/));
        tab.state = EditorState.create({
          doc: tab.saved,
          extensions: [...extensions, EditorState.readOnly.of(true), EditorView.editable.of(false)],
        });
        tab.savedState = tab.state;
        tab.mode = "editing";
        tab.dirty = false;
        if (!existing) tabsRef.current.push(tab);
        void lspSyncDocument(root, path, payload.content, false);
        rerender();
        activate(path);
      } catch (e) {
        if (rootUriRef.current === root) toast(errMsg(e), "warn");
      } finally {
        if (fileRequestRef.current === seq) setOpeningStatus(null);
      }
      return;
    }
    let pending: Promise<void>;
    {
      setOpeningStatus("正在准备 " + baseName(path) + "…");
      pending = openingSerialRef.current.catch(() => {}).then(() => {
        if (fileRequestRef.current !== seq) throw new Error("OPEN_CANCELLED");
        return loadDocument(root, path, () => rootUriRef.current === root && fileRequestRef.current === seq && !!viewRef.current, (bytes, total) => {
        if (fileRequestRef.current === seq) setOpeningStatus("正在准备 " + baseName(path) + " · " + Math.round(bytes / 1024) + " / " + Math.round(total / 1024) + " KiB");
        }, size => {
          const all = new Set([...tabsRef.current, ...Array.from(liveSessions.values()).flatMap(get => get()), ...Array.from(parkedSessions.values()).flatMap(session => session.tabs)]);
          let retained = Array.from(all).reduce((sum, tab) => sum + modelCost(tab), 0) + Array.from(openingReservations.entries()).filter(([owner]) => owner !== sessionOwner).reduce((sum, [, bytes]) => sum + bytes, 0);
          if (retained + size * 4 > 512 * 1024 * 1024) {
            for (const session of parkedSessions.values()) for (const tab of session.tabs) {
              if (retained + size * 4 <= 512 * 1024 * 1024) break;
              if (!tab.state || tab.dirty || tab.saveError || tab.saving || tab.queue?.busy || undoDepth(tab.state) || redoDepth(tab.state)) continue;
              retained -= modelCost(tab); tab.parkedSelection = tab.state.selection; tab.tracker?.dispose(); tab.queue?.dispose();
              tab.state = null; tab.savedState = null; tab.saved = Text.empty; tab.tracker = null; tab.queue = null; tab.suspended = true;
            }
          }
          if (retained + size * 4 > 512 * 1024 * 1024) throw new Error("MODEL_BUDGET: 完整编辑内存预算不足，请先关闭不需要的文档；当前草稿未丢弃，也未自动切成只读");
          openingReservations.set(sessionOwner, size * 4);
        });
      }).then(loaded => {
        if (rootUriRef.current !== root || fileRequestRef.current !== seq || !viewRef.current || tabsRef.current.some(t => t.path === path && !t.suspended)) return;
        const tab = existing ?? emptyTab(path);
        tab.suspended = false; const key = activeScope.current; tab.notify = () => { if (activeScope.current === key) rerender(); };
        tab.isPreview = !!opts?.preview;
        if ("windowOnly" in loaded) { tab.windowOnly = true; tab.preview = true; }
        else {
          tab.saved = loaded.doc; tab.hash = loaded.hash; tab.encoding = loaded.encoding; tab.lineEnding = loaded.lineEnding; tab.mixedLineEndings = loaded.mixedLineEndings; tab.sizeBytes = loaded.sizeBytes;
          tab.state = EditorState.create({ doc: loaded.doc, extensions: [...extensions, preserveLineEndings(loaded.endings, loaded.lineEnding)] }); tab.savedState = tab.state;
          if (!existing) tab.mode = isMarkdownPath(path) ? "reading" : "editing";
          if (tab.parkedSelection) { const ranges = tab.parkedSelection.ranges.map(range => EditorSelection.range(Math.min(range.anchor, loaded.doc.length), Math.min(range.head, loaded.doc.length))); tab.state = tab.state.update({ selection: EditorSelection.create(ranges, tab.parkedSelection.mainIndex) }).state; }
          tab.tracker = new DirtyTracker(loaded.doc, dirty => { tab.dirty = dirty; if (!dirty) window.clearTimeout(tab.autoSaveTimer); tab.notify(); });
          const saveSession = tab.saveSession = new DocumentSaveSession<EditorState>(snapshot => ({ doc: snapshot.doc, endings: snapshot.field(lineEndings) }));
          tab.queue = new SaveQueue(async snapshot => {
            tab.saving = true; tab.saveError = null; tab.notify();
            try {
              for (;;) {
                const result = await saveSession.save(root, path, snapshot, tab);
                // A status retry may confirm an older frozen state, never the newer queued state.
                tab.hash = result.sourceHash; tab.sizeBytes = Number(result.sourceBytes);
                tab.savedState = result.snapshot; tab.saved = result.snapshot.doc; tab.tracker?.savedSnapshot(result.snapshot.doc);
                tab.notify();
                if (snapshot.doc === result.snapshot.doc && snapshot.field(lineEndings) === result.snapshot.field(lineEndings)) break;
              }
            } catch (e) { tab.saveError = errMsg(e); throw e; }
            finally { tab.saving = false; tab.notify(); }
          }, () => {
            // Checkpoints are acknowledged above using the returned frozen state, not SaveQueue's input.
            if (tab.dirty && !tab.saveError) { window.clearTimeout(tab.autoSaveTimer); tab.autoSaveTimer = window.setTimeout(() => saveTab(tab), 1000); }
            tab.notify();
          });
        }
        if (!existing) tabsRef.current.push(tab); rerender();
        if (!("windowOnly" in loaded)) {
          void lspSyncDocument(root, path, loaded.doc.toString(), false);
        }
      }).finally(() => { openingReservations.delete(sessionOwner); if (openingRef.current.get(path) === pending) openingRef.current.delete(path); if (fileRequestRef.current === seq) setOpeningStatus(null); });
      openingSerialRef.current = pending.catch(() => {});
      openingRef.current.set(path, pending);
    }
    try { await pending; if (rootUriRef.current === root && fileRequestRef.current === seq && tabsRef.current.some(t => t.path === path)) activate(path); }
    catch (e) { if (rootUriRef.current === root && errMsg(e) !== "OPEN_CANCELLED") toast(errMsg(e), "err"); }
  }, [activate, toast, rerender, extensions, saveTab, sessionOwner]);

  openFileRef.current = openFile;

  const changeMode = useCallback((mode: Tab["mode"]) => {
    const path = activeRef.current;
    const tab = tabsRef.current.find(t => t.path === path);
    const view = viewRef.current;
    if (!tab || !view || !isMarkdownPath(tab.path) || tab.mode === mode) return;
    tab.state = view.state;
    if (tab.mode === "editing") {
      tab.scroll = view.scrollDOM.scrollTop;
      tab.scrollLeft = view.scrollDOM.scrollLeft;
    }
    tab.mode = mode;
    rerender();
  }, [rerender]);

  const savePending = (tab: Tab) => !!(tab.saving || tab.queue?.busy || tab.saveSession?.unresolved);
  const hasDraft = (tab: Tab) => tab.dirty || !!tab.saveError;

  const removeTabs = useCallback((targets: Tab[]) => {
    const original = tabsRef.current;
    const removing = new Set(targets);
    if (!targets.length || targets.some(tab => !original.includes(tab))) return;
    if (targets.some(savePending)) {
      toast("文件保存尚未结束，页签和草稿已保留", "warn");
      return;
    }
    const index = original.findIndex(tab => tab.path === activeRef.current);
    for (const tab of targets) {
      window.clearTimeout(tab.autoSaveTimer);
      tab.tracker?.dispose();
      tab.queue?.dispose();
      if (!tab.binary && !tab.windowOnly) {
        void lspSyncDocument(rootUriRef.current, tab.path, "", true);
      }
    }
    tabsRef.current = original.filter(tab => !removing.has(tab));
    if (index >= 0 && removing.has(original[index])) {
      const next = original.slice(index + 1).find(tab => !removing.has(tab))
        ?? original.slice(0, index).reverse().find(tab => !removing.has(tab));
      activeRef.current = null;
      activate(next?.path ?? null);
      if (next?.suspended) void openFileRef.current(next.path);
    } else {
      rerender();
    }
  }, [activate, rerender, toast]);

  const removeTab = useCallback((path: string) => {
    const tab = tabsRef.current.find(item => item.path === path);
    if (tab) removeTabs([tab]);
  }, [removeTabs]);

  const requestClose = (path: string, action: TabCloseAction = "close") => {
    const tabs = tabsRef.current;
    const index = tabs.findIndex(tab => tab.path === path);
    if (index < 0) return;
    let targets: Tab[];
    switch (action) {
      case "close": targets = [tabs[index]]; break;
      case "others": targets = tabs.filter((_, i) => i !== index); break;
      case "left": targets = tabs.slice(0, index); break;
      case "right": targets = tabs.slice(index + 1); break;
      case "all": targets = tabs.slice(); break;
      case "unmodified": targets = tabs.filter(tab => !hasDraft(tab) && !savePending(tab)); break;
    }
    if (targets.some(savePending)) {
      toast("文件保存尚未结束，页签和草稿已保留", "warn");
      return;
    }
    const reviewed = new Map(targets.filter(hasDraft).map(tab => [tab, tab.state?.doc]));
    if (reviewed.size) setCloseTarget({ tabs: targets, reviewed, batch: action !== "close" });
    else removeTabs(targets);
  };

  const confirmClose = () => {
    if (!closeTarget) return;
    const changed = closeTarget.tabs.some(tab => hasDraft(tab)
      && (!closeTarget.reviewed.has(tab) || closeTarget.reviewed.get(tab) !== tab.state?.doc));
    if (changed) toast("未保存内容已变化，请重新选择关闭操作", "warn");
    else removeTabs(closeTarget.tabs);
    setCloseTarget(null);
  };

  /* ---------- CR-090：页签重排 / 预览转正 / 文件增删改联动 ---------- */

  const reorderTabs = useCallback((from: number, to: number) => {
    const arr = tabsRef.current.slice();
    if (from < 0 || from >= arr.length || to < 0 || to >= arr.length || from === to) return;
    const [moved] = arr.splice(from, 1);
    arr.splice(to, 0, moved);
    tabsRef.current = arr;
    rerender();
  }, [rerender]);

  const keepTab = useCallback((path: string) => {
    const tab = tabsRef.current.find(t => t.path === path);
    if (!tab || !tab.isPreview) return;
    tab.isPreview = false;
    rerender();
  }, [rerender]);

  const handlePathsRemoved = useCallback((paths: string[]) => {
    for (const p of paths) {
      const tab = tabsRef.current.find(t => t.path === p);
      if (!tab) continue;
      if (hasDraft(tab) || savePending(tab)) toast(`「${baseName(p)}」有未保存修改，已保留页签`, "warn");
      else removeTab(p);
    }
  }, [removeTab, toast]);

  const handlePathRenamed = useCallback((from: string, to: string) => {
    const tab = tabsRef.current.find(t => t.path === from);
    if (!tab) return;
    tab.path = to;
    if (activeRef.current === from) activeRef.current = to;
    rerender();
  }, [rerender]);

  // 索引与导航历史随项目切换重置；建索引放后台，首屏不抢资源。
  useEffect(() => {
    resetSharedIndex();
    invalidateNavigation();
    clearHistory();
    const timer = window.setTimeout(() => { void sharedIndex(rootUri).catch(() => {}); }, 800);
    // 含 Java 构建标记的项目在本机后台预热语言服务，导入完成前用户点击也不会误入坏绑定。
    void lspPrewarm(rootUri).catch(() => {});
    return () => {
      window.clearTimeout(timer);
      if (lspSyncTimerRef.current != null) window.clearTimeout(lspSyncTimerRef.current);
      void lspShutdownRoot(rootUri);
    };
  }, [rootUri]);

  // 多目标选择器：goto.ts 通过订阅驱动，只有 pickGotoTarget 才记录历史并跳转。
  useEffect(() => onGotoPicker(setPicker), []);
  useEffect(() => onLspHover(setLspHoverTip), []);

  // CR-160：切换活动文件时刷新当前语言的 LSP 静态分析引擎状态（用于底部状态条）。
  const activePathForStatus = activeRef.current;
  const [lspConfigTick, setLspConfigTick] = useState(0);
  useEffect(() => {
    const onCfgChanged = () => setLspConfigTick(n => n + 1);
    window.addEventListener("lsp:plugin-config-changed", onCfgChanged);
    return () => window.removeEventListener("lsp:plugin-config-changed", onCfgChanged);
  }, []);
  useEffect(() => {
    if (!rootUri || !activePathForStatus) {
      setLspInfo(null);
      return;
    }
    let alive = true;
    void lspStatus(rootUri, activePathForStatus).then((info) => {
      if (alive) setLspInfo(info);
    });
    return () => { alive = false; };
  }, [rootUri, activePathForStatus, lspConfigTick]);

  // CR-094：Ctrl+Alt+B 跳实现、Ctrl+U 跳父类型（IntelliJ 键位）。
  // 允许 CodeMirror 的 contenteditable 接收，但排除真实输入框与已打开的弹窗。
  useEffect(() => {
    const onKey = (event: KeyboardEvent) => {
      if (!visibleRef.current) return;
      if (document.querySelector("dialog[open],[role='dialog']")) return;
      const el = event.target instanceof Element ? event.target : null;
      if (el?.closest("input,textarea,[role='textbox']") && !el.closest(".cm-content")) return;
      const view = viewRef.current;
      if (!view) return;
      const deps = navDepsRef.current;
      if (!deps) return;
      const offset = view.state.selection.main.head;
      if ((event.ctrlKey || event.metaKey) && event.altKey && !event.shiftKey && event.key.toLowerCase() === "b") {
        event.preventDefault();
        void gotoImplementationsAt(deps, offset);
        return;
      }
      if ((event.ctrlKey || event.metaKey) && !event.altKey && !event.shiftKey && event.key.toLowerCase() === "u") {
        event.preventDefault();
        void gotoSupertypesAt(deps, offset);
      }
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, []);

  // CR-094：编辑器右键菜单（跳转到实现 / 父类型）。
  useEffect(() => {
    if (!visible) return;
    const host = hostRef.current;
    if (!host) return;
    const onContextMenu = (event: MouseEvent) => {
      const view = viewRef.current;
      const deps = navDepsRef.current;
      if (!view || !deps) return;
      const pos = view.posAtCoords({ x: event.clientX, y: event.clientY });
      const offset = pos ?? view.state.selection.main.head;
      event.preventDefault();
      setEditorMenu({ x: event.clientX, y: event.clientY, offset });
    };
    host.addEventListener("contextmenu", onContextMenu);
    return () => host.removeEventListener("contextmenu", onContextMenu);
  }, [visible]);

  const editorMenuEntries: ContextMenuEntry[] = [
    { kind: "item", key: "definition", label: "跳转到定义", icon: "code" },
    { kind: "item", key: "impl", label: "跳转到实现", icon: "steps" },
    { kind: "item", key: "super", label: "跳转到父类型", icon: "arrowUp" },
  ];

  const runEditorMenu = (key: string) => {
    const menu = editorMenu;
    const deps = navDepsRef.current;
    setEditorMenu(null);
    if (!menu || !deps) return;
    if (key === "definition") void gotoDefinitionAt(deps, menu.offset);
    else if (key === "impl") void gotoImplementationsAt(deps, menu.offset);
    else if (key === "super") void gotoSupertypesAt(deps, menu.offset);
  };

  useEffect(() => {
    const onKey = (event: KeyboardEvent) => {
      if (!event.altKey || event.ctrlKey || event.metaKey || event.shiftKey) return;
      if (event.key !== "ArrowLeft" && event.key !== "ArrowRight") return;
      if (!visibleRef.current) return;
      const target = event.target instanceof Element ? event.target : null;
      if (target?.closest("input,textarea,[contenteditable='true'],[role='dialog']")) return;
      if (document.querySelector("dialog[open],[role='dialog']")) return;
      const open = (p: string, l: number, c?: number) => { void locateTargetRef.current(p, l, c); };
      const ok = event.key === "ArrowLeft" ? historyBack(open) : historyForward(open);
      if (ok) event.preventDefault();
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, []);


  /* ---------- 会话答复定位（STORY-062 AC-08~11）：打开文件并滚动到目标行 ---------- */

  const locateTarget = useCallback(
    async (path: string, line?: number, col?: number) => {
      if (isBinaryPath(path) && !isVirtualOrExternalUri(path)) {
        toast(`${baseName(path)} 为非文本文件，无法定位到行`, "err");
        return;
      }
      await openFile(path); // 读取失败已在 openFile 内提示，且不改变当前已打开文件
      const activeCur = activeRef.current;
      if (line == null || !activeCur || !sameTabPath(activeCur, path)) return;
      if (tabsRef.current.find(t => sameTabPath(t.path, path))?.windowOnly) { toast("大文件行索引尚未建立，暂不能按行跳转；已打开真实原件窗口，不使用隐藏编辑器的行号", "warn"); return; }
      changeMode("editing");
      requestAnimationFrame(() => {
        const view = viewRef.current;
        if (!view || !activeRef.current || !sameTabPath(activeRef.current, path)) return;
        const total = view.state.doc.lines;
        const ln = Math.min(Math.max(1, line), total);
        if (line > total) toast(`目标行超出文件范围（共 ${total} 行），已定位到末行`, "warn");
        const lineInfo = view.state.doc.line(ln);
        const ch = col ? Math.min(Math.max(0, col - 1), lineInfo.length) : 0;
        view.dispatch({
          effects: setLineHighlight.of(lineInfo.from),
          selection: { anchor: lineInfo.from + ch },
          scrollIntoView: true,
        });
        if (visibleRef.current) view.focus();
      });
    },
    [openFile, changeMode, toast]
  );

  locateTargetRef.current = locateTarget;

  const matchesScope = useCallback((d: LocateDetail) => {
    if (d.kind !== "file" || (!d.projectId && !d.rootUri)) return false;
    if (d.projectId && d.projectId !== projectId) return false;
    const normalize = (path: string) => path.replace(/\\/g, "/").replace(/^\/\/?\?\//, "").replace(/\/$/, "").toLowerCase();
    return !d.rootUri || normalize(d.rootUri) === normalize(rootUri);
  }, [projectId, rootUri]);

  useEffect(() => {
    const run = (d: LocateDetail) => {
      if (!matchesScope(d) || d.kind !== "file") return;
      takePendingLocate(p => p === d);
      void locateTarget(d.path, d.line, d.col);
    };
    const unsub = onLocate(run);
    const pending = takePendingLocate(matchesScope);
    if (pending?.kind === "file") void locateTarget(pending.path, pending.line, pending.col);
    return unsub;
  }, [locateTarget, matchesScope]);

  useEffect(() => { if (visible) viewRef.current?.requestMeasure(); }, [visible, hideTree]);

  /* ---------- 渲染 ---------- */

  const tabs = tabsRef.current;
  const active = activeRef.current;
  const activeTab = active ? tabs.find(t => t.path === active) ?? null : null;
  const canEdit = activeTab != null && !activeTab.binary && !activeTab.windowOnly && !activeTab.suspended;
  const showWindow = !!activeTab?.preview && !activeTab.binary;
  const isMarkdown = !!activeTab && canEdit && isMarkdownPath(activeTab.path);
  const showReading = isMarkdown && activeTab?.mode === "reading" && !showWindow;
  const showEditor = canEdit && !showReading && !showWindow;
  const readingSource = showReading ? viewRef.current?.state.doc.toString() ?? activeTab?.state?.doc.toString() ?? activeTab?.saved.toString() ?? "" : "";

  useLayoutEffect(() => {
    if (!visible || !showEditor || !activeTab) return;
    const view = viewRef.current;
    if (!view) return;
    view.scrollDOM.scrollTop = activeTab.scroll;
    view.scrollDOM.scrollLeft = activeTab.scrollLeft;
    view.requestMeasure();
  }, [visible, showEditor, activeTab]);

  return (
    <div ref={containerRef} className={`cda ${className ?? ""}`} data-ui-version="UI-CR132-v1">
      <aside {...treePane.paneProps} hidden={hideTree || !treePane.visible} aria-hidden={hideTree || !treePane.visible ? true : undefined} id={treeId} className={`cda-aside ${treePane.paneProps.className}`} aria-label="文件树">
        {treePane.overlay && <PaneClose pane={treePane} label="文件树" className="cda-tree-close btn sm" />}
        <FileTree
          rootUri={rootUri}
          onOpenFile={(p, opts) => void openFile(p, opts)}
          onLocateFile={(p, line) => void locateTargetRef.current(p, line)}
          onPathRemoved={handlePathsRemoved}
          onPathRenamed={handlePathRenamed}
          singleClickOpen={singleClickOpen}
          previewOpen={singleClickOpen}
          onSingleClickOpenChange={changeSingleClickOpen}
          session={directorySession}
        />
        <ResizeHandle pane={treePane} label="编码文件栏" controls={treeId} title="拖动调整；方向键8px，Shift32px；Home/End到边界，双击恢复351px" onKeyDown={event => {
          if (treePane.disabled || event.altKey || event.ctrlKey || event.metaKey || !["ArrowLeft", "ArrowRight"].includes(event.key)) return;
          event.preventDefault(); event.stopPropagation();
          const step = event.shiftKey ? 32 : 8;
          treePane.setWidth(Math.max(treePane.min, Math.min(treePane.max, treePane.effective + (event.key === "ArrowRight" ? step : -step))));
        }} />
      </aside>
      <section className="cda-main">
        <div className="cda-tabs-wrap"><EditorTabs
          key={JSON.stringify([projectId, rootUri])}
          visible={visible}
          tabs={tabs.map(tab => ({
            path: tab.path, dirty: hasDraft(tab), preview: tab.isPreview,
            label: tab.readonlyExternal ? tab.displayName : undefined,
            readonlyBadge: tab.readonlyExternal
              ? (tab.sourceKind === "decompiled" ? "反编译只读" : tab.sourceKind === "jar-source" ? "JAR 只读" : "外部库只读")
              : undefined,
            title: tab.readonlyExternal ? (tab.displayPath || tab.path) : undefined,
            canCloseClean: !hasDraft(tab) && !savePending(tab),
            canPreview: !tab.binary && !tab.windowOnly && !tab.suspended && !tab.readonlyExternal,
            showingPreview: tab.preview,
            canDiscard: !tab.readonlyExternal && hasDraft(tab) && !savePending(tab) && !!tab.state,
          }))}
          active={active}
          onSelect={path => {
            const tab = tabsRef.current.find(item => item.path === path);
            if (tab) void openFile(path, { preview: tab.isPreview });
          }}
          onClose={requestClose}
          onReorder={reorderTabs}
          onKeep={keepTab}
          onTogglePreview={path => {
            const tab = tabsRef.current.find(item => item.path === path);
            if (!tab || tab.binary || tab.windowOnly || tab.suspended) return;
            tab.preview = !tab.preview;
            activate(path);
          }}
          onDiscard={setDiscardTarget}
          onShowTree={!hideTree && !treePane.visible ? () => treePane.setVisible(true) : undefined}
        />
          {activeTab && !activeTab.binary && (
            <button
              type="button"
              className={`cda-send-ai-btn${selectionSpan && showEditor ? " has-selection" : ""}`}
              data-testid="editor-send-to-ai"
              title={
                selectionSpan && showEditor
                  ? `将选中代码（第 ${selectionSpan.startLine}${selectionSpan.endLine > selectionSpan.startLine ? `-${selectionSpan.endLine}` : ""} 行）发送到 AI (Ctrl+L)`
                  : `将当前文件 ${baseName(activeTab.displayName || activeTab.path)} 发送到 AI (Ctrl+L)`
              }
              onClick={() => { sendToAiRef.current(); }}
            >
              <Icon name="sparkles" size={13} />
              <span>
                {selectionSpan && showEditor
                  ? `发送到 AI · L${selectionSpan.startLine}${selectionSpan.endLine > selectionSpan.startLine ? `-${selectionSpan.endLine}` : ""}`
                  : "发送到 AI"}
              </span>
              <kbd className="cda-send-ai-kbd">Ctrl+L</kbd>
            </button>
          )}
          {!hideTree && !treePane.visible && <PaneToggle pane={treePane} label="文件树" controls={treeId} className="btn sm cda-tree-toggle" />}
        </div>
        {isMarkdown && <div className="cda-mode-bar"><span>Markdown</span><span className="spacer" /><div className="segment cda-mode" role="group" aria-label="Markdown模式">
          <button type="button" aria-pressed={showReading} onClick={() => changeMode("reading")}>阅读</button>
          <button type="button" aria-pressed={showEditor} onClick={() => changeMode("editing")}>编辑</button>
        </div></div>}
        {isMarkdown && <div className="cda-reading-note">当前编辑缓冲 · 不执行HTML／脚本，不自动读取本地或外联资源</div>}
        {openingStatus && <div className="cda-perf-notice" role="status">{openingStatus} · 当前文档仍可编辑</div>}
        {activeTab?.saveError && <div className="cda-perf-notice error cda-save-error">
          <span role="alert">{activeTab.saveError} · 当前草稿已保留。</span>
          <button className="btn sm" type="button" onClick={() => void saveActive()}>重试</button>
        </div>}
        <div className="cda-stage">
          <div className={`cda-editor ${showEditor ? "" : "hide"}`} ref={hostRef} aria-hidden={!showEditor} />
          {showWindow && activeTab && <WindowPreview key={activeTab.path} rootUri={rootUri} path={activeTab.path} buffer={activeTab.windowOnly ? undefined : activeTab.state?.doc} onClose={() => { if (activeTab.windowOnly) removeTab(activeTab.path); else { activeTab.preview = false; rerender(); } }} />}
          {showReading && activeTab && <MarkdownReading key={activeTab.path} tab={activeTab} source={readingSource} />}
          {!active && (
            <div className="cda-empty-fill">
              <Empty title="未打开文件" desc="从左侧文件树选择文件，修改后自动保存；Ctrl+S 立即保存" />
            </div>
          )}
          {activeTab?.binary && (
            <div className="cda-empty-fill">
              <Empty title="二进制文件" desc={`${baseName(activeTab.path)} 为非文本文件，编辑器仅支持文本格式`} />
            </div>
          )}
        </div>
        {showEditor && active && activeTab?.readonlyExternal && (
          <div className="cda-nav-precision cda-ro-bar" role="status">
            <span className="cda-tab-ro-badge">{activeTab.sourceKind === "decompiled" ? "反编译只读" : "外部库只读"}</span>
            <span>{activeTab.packageLabel || activeTab.displayPath || active}（可继续 Ctrl+左键链式跳转，禁止编辑）</span>
            <span className="cda-lsp-status-actions">
              <button
                type="button"
                className="btn sm"
                onClick={() => {
                  const open = (p: string, l: number, c?: number) => { void locateTargetRef.current(p, l, c); };
                  historyBack(open);
                }}
              >← 返回来源 (Alt+←)</button>
            </span>
          </div>
        )}
        {showEditor && active && !activeTab?.readonlyExternal && (lspInfo?.supported || languageInfoFor(active)) && (
          <div className="cda-nav-precision" role="status">
            <span className={`cda-lsp-dot ${lspInfo?.status === "ready" ? "ready" : lspInfo?.status === "indexing" || lspInfo?.status === "starting" ? "indexing" : lspInfo?.status === "needs_config" ? "needs-config" : lspInfo?.status === "degraded" ? "degraded" : ""}`} />
            <span>
              {lspInfo?.supported && lspInfo.status === "ready"
                ? `${lspInfo.pluginName} · 静态只读 LSP 就绪（支持包内类与方法级实现，不启动运行时）`
                : lspInfo?.supported && lspInfo.status === "needs_config"
                  ? `${lspInfo.pluginName} · ${lspInfo.progressMessage || "待配置环境与本地仓库路径（不使用默认 .m2）"}`
                : lspInfo?.supported && (lspInfo.status === "indexing" || lspInfo.status === "starting")
                  ? `${lspInfo.pluginName} · ${lspInfo.progressMessage || "正在静态索引依赖…"}${lspInfo.progressPercent != null ? ` (${lspInfo.progressPercent}%)` : ""}（当前由语法索引兜底）`
                  : languageInfoFor(active)
                    ? `${languageInfoFor(active)!.name} · 基于语法索引，可能不全（安装语言插件可精准跳包内类与方法实现）`
                    : `${lspInfo?.pluginName ?? "当前语言"} · 未安装静态分析插件`}
            </span>
            <span className="cda-lsp-status-actions">
              {lspInfo?.supported && lspInfo.status === "needs_config" && lspInfo.pluginId && (
                <button
                  type="button"
                  className="btn sm primary"
                  data-open-lsp-config={lspInfo.pluginId}
                  onClick={() => requestOpenPluginSettings(lspInfo.pluginId as PluginKind, true)}
                >配置插件</button>
              )}
              {lspInfo?.supported && (lspInfo.status === "ready" || lspInfo.status === "degraded" || lspInfo.status === "indexing") && lspInfo.pluginId && CONFIGURABLE_LSP_IDS.has(lspInfo.pluginId) && (
                <button
                  type="button"
                  className="btn sm"
                  data-open-lsp-config={lspInfo.pluginId}
                  onClick={() => requestOpenPluginSettings(lspInfo.pluginId as PluginKind, true)}
                >插件配置</button>
              )}
              {lspInfo?.supported && lspInfo.status === "uninstalled" && lspInfo.pluginId && (
                <button
                  type="button"
                  className="btn sm primary"
                  onClick={() => requestOpenPluginSettings(lspInfo.pluginId as PluginKind)}
                >安装语言插件</button>
              )}
              {languageInfoFor(active) && (
                <button
                  type="button"
                  className="btn sm"
                  title={languageInfoFor(active)!.precisionNote}
                  onClick={() => toast(languageInfoFor(active)!.precisionNote, "info")}
                >语言限制</button>
              )}
            </span>
          </div>
        )}
      </section>
      {lspHoverTip.open && !picker.open && (
        <div
          className="cda-lsp-hover"
          style={{ left: lspHoverTip.x, top: lspHoverTip.y }}
          role="tooltip"
          onMouseLeave={closeLspHover}
        >
          <div className="cda-lsp-hover-meta">{lspHoverTip.engineLabel} · 静态语义摘要</div>
          {lspHoverTip.signature && <pre className="cda-lsp-hover-sig">{lspHoverTip.signature}</pre>}
          {lspHoverTip.documentation && <div className="cda-lsp-hover-doc">{lspHoverTip.documentation}</div>}
        </div>
      )}
      <GotoPopup open={picker.open} title={picker.title} sourceNote={picker.sourceNote} targets={picker.targets} onPick={pickGotoTarget} onClose={closeGotoPicker} />
      {editorMenu && (
        <FileContextMenu
          x={editorMenu.x}
          y={editorMenu.y}
          entries={editorMenuEntries}
          onSelect={runEditorMenu}
          onClose={() => setEditorMenu(null)}
        />
      )}
      {closeTarget && visible && <Confirm
        title={closeTarget.batch ? "关闭多个未保存文件" : "关闭未保存文件"}
        message={`将丢弃 ${closeTarget.reviewed.size} 个文件的未保存草稿：${[...closeTarget.reviewed.keys()].slice(0, 5).map(tab => baseName(tab.path)).join("、")}${closeTarget.reviewed.size > 5 ? ` 等 ${closeTarget.reviewed.size} 个文件` : ""}。取消会完整保留内容、选区和滚动位置。`}
        danger onCancel={() => setCloseTarget(null)} onOk={confirmClose}
      />}
      {discardTarget && visible && <Confirm title="取消文件修改" message={`丢弃「${baseName(discardTarget)}」的未保存修改并恢复已保存内容？`} danger onCancel={() => setDiscardTarget(null)} onOk={() => {
        const tab = tabsRef.current.find(t => t.path === discardTarget);
        if (tab && savePending(tab)) { toast("文件仍在保存，请等待结果；草稿已保留", "warn"); }
        else if (tab && hasDraft(tab)) { window.clearTimeout(tab.autoSaveTimer); tab.state = tab.savedState ?? EditorState.create({ doc: tab.saved, extensions }); tab.tracker?.update(tab.saved); tab.saveError = null; tab.dirty = false; if (activeRef.current === tab.path && viewRef.current) { viewRef.current.setState(tab.state); applyCompartments(viewRef.current, tab.path); } rerender(); }
        setDiscardTarget(null);
      }} />}
    </div>
  );
}
