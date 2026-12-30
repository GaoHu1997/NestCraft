import { useCallback, useEffect, useId, useLayoutEffect, useMemo, useRef, useState } from "react";
import * as api from "@/api";
import { Icon } from "@/components/icons";
import { Empty, LoadingCaption, renderMarkdown, useDelayedFlag } from "@/components/ui";
import { PaneToggle, ResizeHandle, usePaneWidth } from "@/components/pane-resize";
import { TabMoreDropdown, TabMoreIcon, useTabOverflow } from "@/components/tab-overflow";
import { useApp } from "@/store/app";
import { closeReadingTab, orderReadingSources, splitReadingFrontMatter, type ReadingSource } from "./requirementSources";
import { RequirementMindmapPane } from "./RequirementMindmapPane";
import { featureModelIdsFrom, readDesignModels, type DesignModel } from "./requirementModels";
import { deriveFeatureScoreView, indexReverseScores } from "./reverseScore";
import { ReverseScoreMark, ReverseScorePopover, REVERSE_SCORE_POPOVER_ID } from "./ReverseScoreView";

interface ReadState {
  state: "loading" | "ready" | "error";
  text?: string;
  html?: string;
  error?: string;
  /** CR-163：front-matter 拆分结果在读取时算一次，渲染时不再重复正则匹配。 */
  body?: string;
  metadata?: string | null;
}
type Mode = "document" | "preview" | "map";
/** UI-CR066：Vision 与下方 Epic／Feature／Story 同名同级，统一使用英文层级名。 */
const kindNames = { project: "项目", vision: "Vision", epic: "Epic", feature: "Feature", story: "Story", bug: "Bug", file: "文件", model: "模型" };
/** UI-CR073：导图新增下级的一级子类型（与 requirementMindmap 的 MINDMAP_CHILD_KIND 一致）。 */
const MINDMAP_CHILD: Record<string, "epic" | "feature" | "story"> = { vision: "epic", epic: "feature", feature: "story" };
const mindmapChildKind = (kind: string): api.RequirementNode["kind"] => MINDMAP_CHILD[kind] ?? "story";

export function RequirementsReading({ project, sources, loading, errors: sourceErrors, warnings, complete, revision, focusEntityId, onFocusDone, onReload, onNew, onEdit, onDelete, onAddChild, onDispatch, onOpenModel, dispatching, dispatchNotice,
  panelEdit, panelEditForm, panelCreate, panelCreateForm, onPanelEdit, onPanelCreate }: {
  project: api.Project; sources: ReadingSource[]; loading: boolean; errors: string[]; warnings: string[]; complete: boolean; revision: number;
  focusEntityId?: string | null; onFocusDone?: () => void; onReload: () => void; onNew: () => void;
  onEdit: (node: api.RequirementNode) => void; onDelete: (node: api.RequirementNode) => void;
  onAddChild: (node: api.RequirementNode) => void; onDispatch: (node: api.RequirementNode, displayedContent?: string) => void;
  dispatching?: boolean;
  dispatchNotice?: React.ReactNode;
  /** UI-CR066 r2：打开数据库／领域设计模型文档（跳到「设计 → 数据库」）。 */
  onOpenModel?: (model: DesignModel) => void;
  /** UI-CR073：导图右侧就地编辑面板（编辑态）。 */
  panelEdit?: api.RequirementNode | null;
  panelEditForm?: React.ReactNode;
  /** UI-CR073：导图右侧就地新建面板（新建态，画布显示占位节点）。 */
  panelCreate?: { parent: api.RequirementNode | null; kind: api.RequirementNode["kind"] } | null;
  panelCreateForm?: React.ReactNode;
  onPanelEdit?: (node: api.RequirementNode) => void;
  onPanelCreate?: (parent: api.RequirementNode | null, kind: api.RequirementNode["kind"]) => void;
}) {
  const appCtx = useApp();
  const scope = useId().replace(/:/g, "");
  const rootRef = useRef<HTMLDivElement>(null), readerRef = useRef<HTMLElement>(null);
  const [mode, setMode] = useState<Mode>("document"), [query, setQuery] = useState("");
  const [tabs, setTabs] = useState<string[]>([]), [active, setActive] = useState<string | null>(null);
  const [collapsed, setCollapsed] = useState(new Set<string>()), [mapCollapsed, setMapCollapsed] = useState(new Set<string>());
  const [zoom, setZoom] = useState(1), [reads, setReads] = useState<Record<string, ReadState>>({});
  const [toc, setToc] = useState<{ id: string; text: string; level: number }[]>([]);
  /* UI-CR066：导图选中节点、目录折叠章节各自独立保存。 */
  const [mapSelected, setMapSelected] = useState<string | null>(null);
  const [tocCollapsed, setTocCollapsed] = useState<Set<string>>(new Set());
  /* CR-216：设计模型来自应用数据库（一表一模型）；Feature 关联由 design_model_feature 提供，不再解析 Feature 文档。 */
  const [models, setModels] = useState<DesignModel[]>([]);
  const [modelError, setModelError] = useState<string | null>(null);
  const [featureModelIds, setFeatureModelIds] = useState<Record<string, string[]> | null>(null);
  /* CR-208：逆向评分台账只读投影。查询失败/为空时静默降级（不显示标记），不阻塞需求树与正文。 */
  const [reverseScores, setReverseScores] = useState<Record<string, api.ReverseRequirementScoreItem>>({});
  /* CR-217：点击评分标记后在标记旁悬浮显示只读详情；不进入文档内容区。 */
  const [scorePopover, setScorePopover] = useState<{ entityId: string; anchor: HTMLButtonElement } | null>(null);
  const scorePopoverRef = useRef<{ entityId: string; anchor: HTMLButtonElement } | null>(null);
  const closeScorePopover = useCallback((restoreFocus = false) => {
    const previous = scorePopoverRef.current;
    scorePopoverRef.current = null;
    setScorePopover(null);
    if (restoreFocus && previous) previous.anchor.focus();
  }, []);
  const toggleScorePopover = useCallback((entityId: string, anchor: HTMLButtonElement) => {
    const current = scorePopoverRef.current;
    if (current && current.entityId === entityId && current.anchor === anchor) {
      closeScorePopover(false);
      return;
    }
    const next = { entityId, anchor };
    scorePopoverRef.current = next;
    setScorePopover(next);
  }, [closeScorePopover]);
  const errors = modelError ? [...sourceErrors, modelError] : sourceErrors;
  useEffect(() => {
    let alive = true;
    void api.reverseRequirementScoresList(project.id)
      .then(result => {
        if (!alive) return;
        if (!result || !Array.isArray(result.items)) { setReverseScores({}); return; }
        setReverseScores(indexReverseScores(result));
      })
      .catch(() => { if (alive) setReverseScores({}); });
    return () => { alive = false; };
  }, [project.id, revision]);
  useEffect(() => {
    closeScorePopover(false);
  }, [project.id, revision, mode, loading, closeScorePopover]);
  useEffect(() => {
    let alive = true;
    if (loading) return;
    /* CR-163：设计模型只出现在「全文预览」和「思维导图」；CR-216：改从应用 SQLite 读取（design_model_list），
     * 不再扫描项目 docs/DB 目录，也不解析 Feature 文档编号。默认「文档」模式零模型 I/O。 */
    if (mode !== "preview" && mode !== "map") return;
    setModelError(null);
    void readDesignModels(project.id).then(list => {
      if (!alive) return;
      setModels(list);
      /* 数据库中的 design_model_feature 是 Feature—模型关联的唯一来源。 */
      if (mode === "map") setFeatureModelIds(featureModelIdsFrom(list));
    }).catch(error => {
      if (!alive) return;
      setModels([]); setFeatureModelIds(mode === "map" ? {} : null);
      setModelError(`设计模型读取失败：${String(error)}`);
    });
    return () => { alive = false; };
  }, [project.id, revision, loading, mode]);

  const scrolls = useRef(new Map<string, number>());
  const generations = useRef(new Map<string, number>()), alive = useRef(true), rootSequence = useRef(0);
  const cache = useRef<Record<string, ReadState>>({}), revisionRef = useRef(revision);
  const [menu, setMenu] = useState<{ source: ReadingSource; left: number; top: number } | null>(null);
  const menuRef = useRef<HTMLDivElement>(null), menuTrigger = useRef<HTMLButtonElement | null>(null);
  const vision = sources.find(source => source.kind === "vision") ?? null;
  const displayRoot = useMemo<ReadingSource | null>(() => vision ? null : ({
    key: JSON.stringify([project.id, project.rootUri, "project-display-root"]), sourceUri: "README.md", node: null,
    title: project.name, kind: "project", entityId: null, error: null, warning: null, displayRoot: true,
  }), [vision, project.id, project.rootUri, project.name]);
  const root = vision ?? displayRoot;
  const displaySources = useMemo(() => displayRoot ? [displayRoot, ...sources] : sources, [displayRoot, sources]);
  const rows = useMemo(() => orderReadingSources(displaySources), [displaySources]);
  const byKey = useMemo(() => new Map(displaySources.map(source => [source.key, source])), [displaySources]);
  const current = active ? byKey.get(active) ?? null : null;
  /* CR-187：导图选中的需求节点（按实体编号或文件键匹配）；模型关联／未关联模型不匹配任何源文件。 */
  const mapSelectedSource = useMemo(() => {
    if (mode !== "map" || !mapSelected) return null;
    return displaySources.find(source => (source.entityId ?? source.key) === mapSelected || source.key === mapSelected) ?? null;
  }, [mode, mapSelected, displaySources]);
  const readerKey = mode === "preview" ? "preview" : active ?? "project-root-missing";
  const treePane = usePaneWidth(`project:${project.id}`, "requirements-tree", {
    default: 320, min: 200, max: 480, side: "left", containerRef: rootRef,
    reserve: 56, minCenter: 320, overlayInset: 56,
  });
  const tocPane = usePaneWidth(`project:${project.id}`, "requirements-toc", {
    default: 240, min: 160, max: 360, side: "right", containerRef: rootRef,
    reserve: 56 + (treePane.overlay ? 0 : treePane.effective), minCenter: 320, overlayInset: 56,
  });

  useEffect(() => {
    alive.current = true;
    return () => {
      alive.current = false;
      rootSequence.current++;
      if (flushTimer.current !== null) { window.clearTimeout(flushTimer.current); flushTimer.current = null; }
    };
  }, []);
  /* CR-190：加载骨架延迟约 150ms 显示，缓存命中时不闪现；阅读区仅在文档模式替代读取提示。 */
  const showTreeLoading = useDelayedFlag(loading);
  const currentReadState = current ? reads[current.key]?.state : undefined;
  const readerLoading = mode === "document" && (loading ? !current : !currentReadState || currentReadState === "loading");
  const showReaderLoading = useDelayedFlag(readerLoading);
  /* CR-163：全文预览会并发读取全部文档，原实现每篇两次 `setReads` 都触发整棵阅读区重渲染
   * （324 篇 ≈ 648 次），并连带触发 useLayoutEffect 的全 DOM 标题扫描。这里微批合并到
   * 50ms 窗口内的单次提交，渲染次数与批次数同阶（约 13 次）。 */
  const flushTimer = useRef<number | null>(null);
  const publish = useCallback((key: string, value: ReadState) => {
    cache.current = { ...cache.current, [key]: value };
    if (flushTimer.current !== null) return;
    flushTimer.current = window.setTimeout(() => {
      flushTimer.current = null;
      if (alive.current) setReads({ ...cache.current });
    }, 50);
  }, []);
  const load = useCallback(async (source: ReadingSource, force = false) => {
    if (!force && cache.current[source.key]) return;
    const seq = (generations.current.get(source.key) ?? 0) + 1, rootSeq = rootSequence.current;
    generations.current.set(source.key, seq); publish(source.key, { state: "loading" });
    const valid = () => alive.current && rootSequence.current === rootSeq && generations.current.get(source.key) === seq;
    try {
      let text: string;
      if (source.displayRoot) {
        const rootFiles = await api.fsListDir(project.rootUri, "");
        const readme = rootFiles.find(file => !file.isDir && file.name.toLowerCase() === "readme.md");
        text = readme ? await api.fsReadFile(project.rootUri, readme.path) : "";
      } else {
        text = await api.fsReadFile(project.rootUri, source.sourceUri);
      }
      const split = source.displayRoot ? { metadata: null, body: text } : splitReadingFrontMatter(text);
      const html = await renderMarkdown(split.body, { restrictResources: true });
      if (valid()) publish(source.key, { state: "ready", text, html, body: split.body, metadata: split.metadata });
    } catch (error) { if (valid()) publish(source.key, { state: "error", error: String(error) }); }
  }, [project.rootUri, publish]);
  useEffect(() => {
    if (revisionRef.current !== revision) {
      revisionRef.current = revision; rootSequence.current++; cache.current = {}; setReads({});
    }
    // Source completeness is independent of query, folding, dispatch eligibility and current selection.
    if (mode === "preview") {
      let cancelled = false, next = 0;
      const worker = async () => { while (!cancelled && next < displaySources.length) await load(displaySources[next++]); };
      void Promise.all(Array.from({ length: Math.min(4, displaySources.length) }, worker));
      return () => { cancelled = true; };
    }
    if (current) void load(current);
    if (mapSelectedSource) void load(mapSelectedSource);
  }, [revision, mode, current, displaySources, load, mapSelectedSource]);

  useEffect(() => {
    if (loading) return;
    const retained = tabs.filter(key => byKey.has(key));
    const next = retained.length ? retained : root ? [root.key] : [];
    if (next.length !== tabs.length || next.some((key, i) => tabs[i] !== key)) setTabs(next);
    if (!active || !next.includes(active)) setActive(next[0] ?? null);
  }, [loading, byKey, root, tabs, active]);
  const canCapture = () => mode === "preview" ? displaySources.every(source => reads[source.key]?.state === "ready" || reads[source.key]?.state === "error") : !current || reads[current.key]?.state === "ready" || reads[current.key]?.state === "error";
  const capture = () => { if (readerRef.current && canCapture()) scrolls.current.set(readerKey, readerRef.current.scrollTop); };
  const switchMode = (next: Mode) => { capture(); setMode(next); };
  const open = useCallback((source: ReadingSource) => {
    closeScorePopover(false);
    const readable = readerKey === "preview" ? displaySources.every(item => cache.current[item.key]?.state === "ready" || cache.current[item.key]?.state === "error") : cache.current[readerKey]?.state === "ready" || cache.current[readerKey]?.state === "error";
    if (readerRef.current && readable) scrolls.current.set(readerKey, readerRef.current.scrollTop);
    setTabs(previous => previous.includes(source.key) ? previous : [...previous, source.key]); setActive(source.key);
    setMode(previous => previous === "map" ? "map" : "document");
  }, [readerKey, displaySources, closeScorePopover]);
  useEffect(() => {
    if (!focusEntityId || loading) return;
    const source = sources.find(source => source.entityId === focusEntityId);
    if (source) open(source);
    onFocusDone?.();
  }, [focusEntityId, loading, sources, open, onFocusDone]);
  useLayoutEffect(() => {
    const reader = readerRef.current;
    if (!reader) return;
    reader.scrollTop = scrolls.current.get(readerKey) ?? 0;
    /* CR-163：预览模式的右侧目录来自 previewOutline（需求实体树），与正文标题无关。
       原实现对每篇文档加载都全量 querySelectorAll 并做两次 JSON.stringify，在预览下全属无效开销。 */
    if (mode === "preview") return;
    const headings = Array.from(reader.querySelectorAll<HTMLHeadingElement>("h1,h2,h3,h4,h5,h6"));
    const next = headings.map((heading, i) => {
      // IDs come from the rendered, sanitized DOM; namespacing prevents other kept-mounted pages matching.
      if (!heading.id) heading.id = `${scope}-section-${i}`;
      return { id: heading.id, text: heading.textContent ?? "", level: Number(heading.tagName.slice(1)) };
    });
    setToc(previous => JSON.stringify(previous) === JSON.stringify(next) ? previous : next);
  }, [scope, readerKey, reads, sources, mode, loading]);
  useEffect(() => {
    if (!menu) return;
    const outside = (event: MouseEvent) => { if (!menuRef.current?.contains(event.target as Node) && !menuTrigger.current?.contains(event.target as Node)) setMenu(null); };
    const escape = (event: KeyboardEvent) => { if (event.key === "Escape") { setMenu(null); menuTrigger.current?.focus(); } };
    window.addEventListener("mousedown", outside); window.addEventListener("keydown", escape);
    return () => { window.removeEventListener("mousedown", outside); window.removeEventListener("keydown", escape); };
  }, [menu]);
  const toggle = (key: string, setter: typeof setCollapsed) => setter(previous => { const next = new Set(previous); next.has(key) ? next.delete(key) : next.add(key); return next; });
  const close = (key: string) => { capture(); const next = closeReadingTab(tabs, active, key, root?.key ?? null); setTabs(next.tabs); setActive(next.active); };
  // CR-052 / UI-TAB-001：内部文档页签溢出统一走共享「更多」下拉，不出现横向滚动条。
  const reqTabItems = tabs.map(key => { const source = byKey.get(key); return source ? { key, sub: source.displayRoot ? "项目" : source.kind === "vision" ? "Vision" : source.entityId ?? "文件", label: source.title, active: active === key } : { key, label: key, active: active === key }; });
  const reqTabSig = reqTabItems.map(item => `${item.key}:${item.label}:${item.active ? 1 : 0}`).join("|");
  const reqTabsOverflow = useTabOverflow({ tabSelector: ".req-tab", items: reqTabItems, deps: [reqTabSig] });
  const matching = query.trim().toLowerCase();
  const hidden = new Set<string>();
  const visibleRows = rows.filter(row => {
    if (matching) return `${row.source.entityId ?? ""} ${row.source.title} ${row.source.sourceUri}`.toLowerCase().includes(matching);
    if (row.parentKey && (collapsed.has(row.parentKey) || hidden.has(row.parentKey))) { hidden.add(row.source.key); return false; }
    return true;
  });
  const children = new Map<string, typeof rows>();
  rows.forEach(row => { if (row.parentKey) children.set(row.parentKey, [...(children.get(row.parentKey) ?? []), row]); });
  const idFor = (source: ReadingSource) => `${scope}-${encodeURIComponent(source.key)}`;
  /* CR-029 分级：全文预览按实体层级排版（Vision H2 / Epic H3 / Feature H4 / Story H5），
     文档模式仍是当前文档标题 H1。预览的目录因此具备父子层级，可折叠子章节。 */
  const PREVIEW_HEADING: Record<string, "h2" | "h3" | "h4" | "h5"> = { project: "h2", vision: "h2", epic: "h3", feature: "h4", story: "h5", bug: "h5", file: "h2", model: "h2" };
  const document = (source: ReadingSource) => {
    const read = reads[source.key], node = source.node;
    const Heading = mode === "preview" ? PREVIEW_HEADING[source.kind] ?? "h2" : "h1";
    const bodyOnly = mode === "document" && ["epic", "feature", "story"].includes(source.kind);
    const displayRootOnly = Boolean(source.displayRoot);
    return <section key={source.key} className="req-entity" data-source-uri={displayRootOnly ? undefined : source.sourceUri} data-entity-id={source.entityId ?? undefined}>
      {!bodyOnly && !displayRootOnly && <><div className="req-entity-meta"><span>{kindNames[source.kind]}</span>{source.entityId && <span>{source.entityId}</span>}<span>{node?.status ?? "未登记状态"}</span></div>
      {mode === "document" && node && node.kind !== "vision" ? <div className="requirement-flow-title">
        <Heading id={`${idFor(source)}-title`}>{source.title}</Heading>
        <button className="btn primary" disabled={dispatching || read?.state !== "ready"} onClick={() => onDispatch(node, read?.text)}>{dispatching ? "生成中…" : "派发"}</button>
      </div> : <Heading id={`${idFor(source)}-title`}>{source.title}</Heading>}
      <p className="req-source">项目源文件：{source.sourceUri}</p></>}
      {displayRootOnly && <Heading id={`${idFor(source)}-title`}>{project.name}</Heading>}
      {source.warning && <p className="req-source-warning">{source.warning}</p>}
      {source.error && <div className="req-source-error" role="alert">源清单错误：{source.error}<button className="btn sm" onClick={onReload}>重新扫描源</button></div>}
      {read?.state === "error" ? <div className="req-source-error" role="alert"><b>{displayRootOnly ? "README 读取失败" : "读取文档失败"}</b><p>{read.error}</p><button className="btn sm" onClick={() => void load(source, true)}>重试读取</button></div>
        : read?.state === "ready" ? <><ReadingHtml html={read.html ?? ""} prefix={idFor(source)} baseLevel={mode === "preview" ? 2 : 1} />{!displayRootOnly && !(read.body ?? read.text ?? "").trim() && <p className="muted">此源文件没有 Markdown 正文；不生成虚构内容。</p>}
          {!bodyOnly && !displayRootOnly && read.metadata && <details className="req-source-field"><summary>源文件元数据</summary><pre>{read.metadata}</pre></details>}</>
        : !displayRootOnly ? <p className="req-source" role="status">读取文档中…</p> : null}
    </section>;
  };
  const menuAction = (action: (node: api.RequirementNode) => void) => { if (menu?.source.node) action(menu.source.node); setMenu(null); };
  /* UI-CR066：预览与导图是独立阅读方式，各有自己的导航；需求树只在「文档」模式出现。
     CR-188：导图不需要目录，画布占满剩余宽度；预览保留右侧全文目录。 */
  const isMap = mode === "map", isPreview = mode === "preview", showTree = !isMap && !isPreview;
  const toggleToc = (id: string) => setTocCollapsed(previous => { const next = new Set(previous); next.has(id) ? next.delete(id) : next.add(id); return next; });
  /* UI-CR066 r2：预览目录按 Vision／Epic／Feature／Story 四级实体树组织，模型作为项目级分支。
     实体内部小节仍可从正文标题进入，但目录主体是四层需求结构。 */
  const previewOutline = useMemo(() => {
    type OutlineItem = { id: string; kind: string; depth: number; title: string; hasKids: boolean };
    const items: OutlineItem[] = [];
    const kidsOf = new Map<string, typeof rows>();
    rows.forEach(row => { if (row.parentKey) kidsOf.set(row.parentKey, [...(kidsOf.get(row.parentKey) ?? []), row]); });
    const walk = (row: typeof rows[number], depth: number) => {
      const kids = kidsOf.get(row.source.key) ?? [];
      items.push({ id: row.source.key, kind: row.source.kind, depth, title: row.source.title, hasKids: kids.length > 0 });
      kids.forEach(child => walk(child, depth + 1));
    };
    rows.filter(row => !row.parentKey).forEach(row => walk(row, 0));
    /* 模型是项目级独立分支，与需求条目同列显示在目录末尾。 */
    models.forEach(model => items.push({ id: `model:${model.id}`, kind: "model", depth: 0, title: model.title, hasKids: false }));
    return items;
  }, [rows, models]);
  /* 预览目录折叠：被折叠条目的下级整体隐藏。 */
  const previewOutlineVisible = useMemo(() => {
    const visible: typeof previewOutline = [];
    let hiddenDepth = -1;
    previewOutline.forEach(item => {
      if (hiddenDepth >= 0 && item.depth > hiddenDepth) return;
      hiddenDepth = -1;
      visible.push(item);
      if (item.hasKids && tocCollapsed.has(item.id)) hiddenDepth = item.depth;
    });
    return visible;
  }, [previewOutline, tocCollapsed]);
  /* 目录按标题层级折叠子章节：父级被折叠时，其下级别条目整体隐藏。 */
  const tocVisible = useMemo(() => {
    const visible: typeof toc = [];
    let hiddenLevel = 0;
    toc.forEach(heading => {
      if (hiddenLevel && heading.level > hiddenLevel) return;
      hiddenLevel = 0;
      visible.push(heading);
      if (tocCollapsed.has(heading.id)) hiddenLevel = heading.level;
    });
    return visible;
  }, [toc, tocCollapsed]);
  const tocHasKids = (heading: { id: string; level: number }) => {
    const index = toc.findIndex(item => item.id === heading.id);
    return index >= 0 && toc.slice(index + 1).some(next => next.level > heading.level);
  };
  const jumpToHeading = (id: string) => {
    const reader = readerRef.current;
    const target = Array.from(reader?.querySelectorAll<HTMLElement>("[id]") ?? []).find(element => element.id === id);
    if (!reader || !target || !reader.contains(target)) return;
    reader.scrollTop += target.getBoundingClientRect().top - reader.getBoundingClientRect().top - 16;
    scrolls.current.set(readerKey, reader.scrollTop);
  };
  /* 预览目录跳到对应实体标题；模型跳到模型段落。 */
  const jumpToEntity = (item: { id: string; kind: string }) => {
    const reader = readerRef.current;
    if (!reader) return;
    const targetId = item.kind === "model" ? `${scope}-models-title` : `${idFor(byKey.get(item.id) ?? sources[0])}-title`;
    const target = Array.from(reader.querySelectorAll<HTMLElement>("[id]")).find(element => element.id === targetId);
    if (!target) return;
    reader.scrollTop += target.getBoundingClientRect().top - reader.getBoundingClientRect().top - 16;
    scrolls.current.set(readerKey, reader.scrollTop);
  };
  /* UI-CR073（用户第 6、8 项）：页签条与工具栏上移到 .req-main 顶部，横贯「正文＋目录」，
     不覆盖需求树；需求树/目录开关从左侧轨道移到各自标题行；面板隐藏后工具栏给出恢复入口；
     两处底部说明与树底部刷新按钮删除，刷新移到「+」左侧。 */
  const treeToggle = <PaneToggle pane={treePane} label="需求树" controls={`${scope}-tree`} className="icon-btn" aria-label="隐藏需求树" title="隐藏需求树"><Icon name="panelLeft" size={14} /></PaneToggle>;
  const tocToggle = <PaneToggle pane={tocPane} label="章节目录" controls={`${scope}-toc`} className="icon-btn" aria-label="隐藏目录" title="隐藏目录"><Icon name="panelRight" size={14} /></PaneToggle>;
  const restoreRest = <>
    {showTree && !treePane.visible && <button className="btn sm" aria-label="显示需求树" title="显示需求树" onClick={() => treePane.setVisible(true)}><Icon name="panelLeft" size={14} />需求树</button>}
    {!isMap && !tocPane.visible && <button className="btn sm" aria-label="显示目录" title="显示目录" onClick={() => tocPane.setVisible(true)}><Icon name="panelRight" size={14} />目录</button>}
  </>;
  const tabsBar = <div ref={reqTabsOverflow.barRef} className="req-tabs" role="tablist" aria-label="内部需求文档Tab">{tabs.map(key => { const source = byKey.get(key); if (!source) return null; return <div key={key} className={`req-tab ${active === key ? "on" : ""}`}><button role="tab" aria-selected={active === key} title={source.title} onClick={() => open(source)}><em className="req-tab-key">{source.displayRoot ? "项目" : source.kind === "vision" ? "Vision" : source.entityId ?? "文件"}</em><span className="req-tab-title">{source.title}</span></button><button className="req-tab-close" aria-label={`关闭${source.title}`} onClick={() => close(key)}><Icon name="x" size={14} /></button></div>; })}
    <button {...reqTabsOverflow.moreProps}><TabMoreIcon /></button>
  </div>;
  return <div ref={rootRef} className="req-workspace" data-ui-version="UI-CR073-r1" data-mode={mode}>
    <nav className="req-rail" aria-label="需求工作区">
      {([["document", "fileText", "文档", "需求文档"], ["preview", "eye", "全文", "全文预览"], ["map", "workflow", "导图", "思维导图"]] as const).map(([value, icon, label, title]) => <button key={value} className={`rail-btn ${mode === value ? "on" : ""}`} aria-label={title} aria-pressed={mode === value} title={title} onClick={() => switchMode(value)}><Icon name={icon} size={18} /><span>{label}</span></button>)}
    </nav>
    {showTree && <aside {...treePane.paneProps} id={`${scope}-tree`} className={`req-tree-pane ${treePane.paneProps.className}`}>
      <div className="req-tree-head">
        <b className="head-title">需求文档</b>
        <button className="icon-btn" aria-label="刷新需求源" title="刷新需求源" disabled={loading} onClick={onReload}><Icon name="refresh" size={14} /></button>
        <button className="icon-btn" aria-label="新增Epic" title="新增Epic" onClick={onNew}><Icon name="plus" size={14} /></button>
        {treeToggle}
      </div>
      <label className="req-search"><Icon name="search" size={14} /><input className="input" aria-label="搜索需求" placeholder="搜索编号、标题" value={query} onChange={event => setQuery(event.target.value)} /></label>
      <div className="req-tree-scroll" role="tree" aria-label="需求树">{visibleRows.map(({ source, depth }) => <div key={source.key} className={`req-tree-row ${active === source.key ? "on" : ""}`} style={{ "--req-depth": matching ? 0 : depth } as React.CSSProperties} role="treeitem" aria-selected={active === source.key} aria-expanded={children.has(source.key) ? !collapsed.has(source.key) : undefined}>
        {children.has(source.key) ? <button className="req-tree-caret" aria-label={`${collapsed.has(source.key) ? "展开" : "折叠"}${source.title}`} onClick={() => toggle(source.key, setCollapsed)}><Icon name={collapsed.has(source.key) ? "chevronRight" : "chevronDown"} size={14} /></button> : <span className="req-tree-caret" />}
        <div className="req-tree-main">
          <button className="req-tree-open" onClick={() => open(source)} title={`${source.displayRoot ? "项目" : source.entityId ?? "文件"} ${source.title}`}><span className={`req-kind ${source.kind}`}>{kindNames[source.kind]}</span><span className="ellipsis">{source.title}</span></button>
          {!source.displayRoot && <div className="req-tree-sub">
            <button className="req-tree-code" onClick={() => open(source)} title={`${source.entityId ?? source.sourceUri} ${source.title}`}><small>{source.entityId ?? source.sourceUri}</small></button>
            {["epic", "feature", "story"].includes(source.kind) && source.entityId && (() => {
              const view = deriveFeatureScoreView(reverseScores[source.entityId]);
              return view ? <ReverseScoreMark mark={view.mark} expanded={scorePopover?.entityId === source.entityId} controlsId={REVERSE_SCORE_POPOVER_ID} onActivate={anchor => toggleScorePopover(source.entityId!, anchor)} /> : null;
            })()}
          </div>}
        </div>
        {source.node && <button className="req-row-more" aria-label={`更多操作 ${source.entityId}`} aria-haspopup="menu" aria-expanded={menu?.source.key === source.key} onClick={event => { const r = event.currentTarget.getBoundingClientRect(); menuTrigger.current = event.currentTarget; setMenu(menu?.source.key === source.key ? null : { source, left: Math.max(8, Math.min(r.right - 184, window.innerWidth - 192)), top: Math.max(8, Math.min(r.bottom + 4, window.innerHeight - 196)) }); }}><Icon name="more" size={14} /></button>}
      </div>)}{loading ? (showTreeLoading ? <ReqTreeSkeleton /> : null) : !visibleRows.length && <Empty title={matching ? "没有匹配的需求" : "暂无需求文档"} desc="搜索与折叠不会限制全文预览。" />}</div>
      <ResizeHandle pane={treePane} label="需求树" controls={`${scope}-tree`} />
    </aside>}
    <div className="req-main">
      <div className="req-topbar">
        {tabsBar}
        {reqTabsOverflow.dropdownOpen && <TabMoreDropdown anchorRef={reqTabsOverflow.moreRef} items={reqTabItems} onPick={key => { const source = byKey.get(key); if (source) open(source); }} onClose={reqTabsOverflow.closeDropdown} />}
        <div className="req-toolbar">
          {isMap ? <span className="req-toolbar-caption">思维导图：{root?.displayRoot ? "项目" : "Vision"} → Epic → Feature → Story</span> : isPreview ? <span className="req-toolbar-caption">全项目需求全文</span> : null}
          <span className="spacer" />
          {(showTree && !treePane.visible) || (!isMap && !tocPane.visible) ? <span className="req-pane-restore">{restoreRest}</span> : null}
          {mode === "document" && current?.node && ["epic", "feature", "story"].includes(current.kind) && (
            <button
              type="button"
              className="btn sm"
              data-testid="requirement-send-to-ai"
              title="引用此需求到 AI 会话"
              onClick={() => {
                const node = current.node!;
                if (appCtx && !appCtx.aiVisible) appCtx.setAiVisible(true);
                window.dispatchEvent(new CustomEvent("app:inject-ai-context", {
                  detail: {
                    projectId: project.id,
                    ref: {
                      kind: "requirement",
                      objectId: node.entityId,
                      display: `${node.entityId} ${node.title}`,
                    },
                    focus: true,
                  },
                }));
              }}
            >
              <Icon name="sparkles" size={14} />发送到 AI
            </button>
          )}
          {current?.node && <button className="btn sm" onClick={() => onEdit(current.node!)}><Icon name="edit" size={14} />编辑</button>}
          {mode === "document" && current?.node && ["epic", "feature", "story"].includes(current.kind) && <button className="btn primary" disabled={dispatching || reads[current.key]?.state !== "ready"} onClick={() => onDispatch(current.node!, reads[current.key]?.text)}>{dispatching ? "生成中…" : "派发"}</button>}
        </div>
      </div>
      {dispatchNotice}
      <div className="req-body">
        {isMap
          ? <RequirementMindmapPane sources={sources} models={models} featureModelIds={featureModelIds ?? undefined} vision={root} zoom={zoom} collapsed={mapCollapsed} selectedId={mapSelected}
              reverseScores={reverseScores}
              selectedRead={mapSelectedSource ? reads[mapSelectedSource.key] ?? null : null}
              onRetryRead={mapSelectedSource ? () => void load(mapSelectedSource, true) : undefined}
              onZoom={setZoom}
              onToggleFold={id => { if (id === "__all__") { setMapCollapsed(new Set()); return; } toggle(id, setMapCollapsed); }}
              onSelect={setMapSelected}
              onCloseDetail={() => setMapSelected(null)}
              onAddChild={source => { if (source.node) onPanelCreate ? onPanelCreate(source.node, mindmapChildKind(source.kind)) : onAddChild(source.node); }}
              onOpenDoc={source => { open(source); setMode("document"); }}
              onOpenModel={model => onOpenModel?.(model)}
              onFit={ratio => { if (ratio === 1) { setZoom(1); setMapCollapsed(new Set()); } else { setZoom(ratio); } }}
              onEditNode={source => { if (source.node) onPanelEdit ? onPanelEdit(source.node) : onEdit(source.node); }}
              onReload={onReload}
              creating={panelCreate ? { parentId: panelCreate.parent?.entityId ?? (vision?.entityId ?? vision?.key ?? ""), kind: panelCreate.kind, title: "" } : null}
              createPanel={panelCreateForm}
              editPanel={panelEdit && panelEditForm ? panelEditForm : null}
            />
          : <section className="req-document-pane" aria-label={isPreview ? "全部需求全文" : "当前需求详情"}>
              {errors.length > 0 && <div className="req-source-error" role="alert">{errors.map(error => <p key={error}>{error}</p>)}<button className="btn sm" disabled={loading} onClick={onReload}>重试源清单</button></div>}
              <article ref={readerRef} className="req-reader kb-content" aria-label={isPreview ? "全部需求全文" : "当前需求详情"} onScroll={event => { if (canCapture()) scrolls.current.set(readerKey, event.currentTarget.scrollTop); }}>
                {isPreview ? <><header className="req-preview-intro"><h1 id={`${scope}-preview`}>全项目需求 · 全文预览</h1><p>{displaySources.length} 个项目展示文档，包含递归清单全部正文；不按搜索、折叠或派发资格过滤。{models.length > 0 && `另有 ${models.length} 个数据库／领域设计模型。`}{!complete && "源清单读取未完成，当前不能证明全文完整。"}</p>{warnings.map(warning => <p className="req-source-warning" key={warning}>{warning}</p>)}</header>{rows.map(row => document(row.source))}{models.length > 0 && <section className="req-entity req-model-entity" id={`${scope}-models`}>
                  <h2 id={`${scope}-models-title`}>数据库／领域设计模型</h2>
                  <p className="req-source">模型存于应用数据库的设计模型库（一个模型对应一张数据表，名称为「中文名（表名）」）；模型不是 Story 的第二父项。导图按数据库中登记的 Feature 关联挂接，未关联模型保留在项目级。</p>
                  {models.map(model => <div key={model.id} className="req-model-item">
                    <div className="req-entity-meta"><span>模型</span><span>{model.id}</span></div>
                    <h3>{model.title}</h3>
                    <p className="req-source">设计模型库 · 表 {model.tableName} · {model.fields.length} 个字段{model.featureIds.length ? ` · 关联特性 ${model.featureIds.join("、")}` : " · 未关联特性"}</p>
                    <button className="btn sm" onClick={() => onOpenModel?.(model)}><Icon name="database" size={14} />在设计页查看模型</button>
                  </div>)}
                </section>}</>
                  : current ? (readerLoading ? (showReaderLoading ? <ReqReaderSkeleton /> : null) : document(current)) : loading ? (showReaderLoading ? <ReqReaderSkeleton text="正在读取需求源…" /> : null) : <h1>{project.name}</h1>}
              </article>
            </section>}
        {!isMap && <aside {...tocPane.paneProps} id={`${scope}-toc`} className={`req-toc-pane ${tocPane.paneProps.className}`}>
          <ResizeHandle pane={tocPane} label="章节目录" controls={`${scope}-toc`} />
          <div className="req-toc-head"><b className="head-title">{isPreview ? "全文目录" : "本页目录"}</b><span>{isPreview ? previewOutline.length : toc.length}</span>{tocToggle}</div>
          <div className="req-toc-list">
            {isPreview ? previewOutlineVisible.map(item => {
              const shut = tocCollapsed.has(item.id);
              return <div key={item.id} className="req-toc-item" style={{ "--toc-level": item.depth + 1 } as React.CSSProperties}>
                {item.hasKids ? <button className="req-toc-caret" aria-expanded={!shut} aria-label={`${shut ? "展开" : "折叠"}${item.title}`} onClick={() => toggleToc(item.id)}><Icon name={shut ? "chevronRight" : "chevronDown"} size={14} /></button> : <span className="req-toc-caret" />}
                <button className="req-toc-link" onClick={() => jumpToEntity(item)} title={item.title}>
                  <span className={`req-kind ${item.kind}`}>{item.kind === "model" ? "模型" : kindNames[item.kind as keyof typeof kindNames] ?? item.kind}</span>
                  <span className="ellipsis">{item.title}</span>
                </button>
              </div>;
            }) : tocVisible.map(heading => {
              const shut = tocCollapsed.has(heading.id), foldable = tocHasKids(heading);
              return <div key={heading.id} className="req-toc-item" style={{ "--toc-level": heading.level } as React.CSSProperties}>
                {foldable ? <button className="req-toc-caret" aria-expanded={!shut} aria-label={`${shut ? "展开" : "折叠"}${heading.text}`} onClick={() => toggleToc(heading.id)}><Icon name={shut ? "chevronRight" : "chevronDown"} size={14} /></button> : <span className="req-toc-caret" />}
                <button className="req-toc-link" onClick={() => jumpToHeading(heading.id)}>{heading.text}</button>
              </div>;
            })}
            {!isPreview && !toc.length && <p className="muted small">无章节</p>}
            {isPreview && !previewOutline.length && <p className="muted small">暂无需求条目</p>}
          </div>
        </aside>}
      </div>
    </div>
    {menu && <div ref={menuRef} className="req-menu" role="menu" style={{ left: menu.left, top: menu.top }}>{["epic", "feature"].includes(menu.source.kind) && <button role="menuitem" onClick={() => menuAction(onAddChild)}><Icon name="plus" size={14} />{menu.source.kind === "epic" ? "新增特性" : "新增用户故事"}</button>}<button role="menuitem" onClick={() => menuAction(onEdit)}>编辑</button><div className="menu-sep" /><button role="menuitem" className="danger" disabled={menu.source.kind === "vision"} onClick={() => menuAction(onDelete)}>删除</button></div>}
    {scorePopover && reverseScores[scorePopover.entityId] && <ReverseScorePopover item={reverseScores[scorePopover.entityId]} anchor={scorePopover.anchor} onClose={closeScorePopover} />}
  </div>;
}

/** 实体正文标题相对实体标题下沉一级：文档模式 h1→h2，预览模式随实体层级整体下沉。 */
function ReadingHtml({ html, prefix, baseLevel = 1 }: { html: string; prefix: string; baseLevel?: number }) {
  const namespaced = useMemo(() => {
    const doc = new DOMParser().parseFromString(html, "text/html"), ids = new Map<string, string>();
    /* 正文里的 h1 是源文件标题，应低于实体标题；其余标题保持原级别，映射到不越过 h6。 */
    const shift = (level: number) => Math.min(6, level + (baseLevel > 1 ? 1 : 0));
    doc.querySelectorAll("h1").forEach(heading => {
      const replacement = doc.createElement(`h${shift(1)}`);
      Array.from(heading.attributes).forEach(attribute => replacement.setAttribute(attribute.name, attribute.value));
      replacement.innerHTML = heading.innerHTML;
      heading.replaceWith(replacement);
    });
    doc.querySelectorAll<HTMLElement>("[id]").forEach(element => { const old = element.id, id = `${prefix}-${old}`; ids.set(old, id); element.id = id; });
    doc.querySelectorAll<HTMLAnchorElement>('a[href^="#"]').forEach(link => { const old = link.getAttribute("href")!.slice(1), id = ids.get(old); if (id) link.setAttribute("href", `#${id}`); else link.removeAttribute("href"); });
    return doc.body.innerHTML;
  }, [html, prefix, baseLevel]);
  return <div className="req-markdown" dangerouslySetInnerHTML={{ __html: namespaced }} />;
}

/* ---------- CR-190 / UI-CR190-v1：需求页加载骨架（REQ-LOAD-01／02） ---------- */

/** 骨架行：[左缩进 px, 标题条宽度 %]，模拟 Vision → Epic → Feature → Story 的层级。 */
const REQ_TREE_SKELETON_ROWS: Array<[number, number]> = [[0, 72], [14, 64], [14, 78], [28, 58], [28, 70], [28, 62], [14, 66], [28, 54]];

function ReqTreeSkeleton() {
  return <div className="req-sk-tree">
    <LoadingCaption text="正在读取需求源…" />
    <div className="req-sk-rows" aria-hidden="true">
      {REQ_TREE_SKELETON_ROWS.map(([indent, width], index) => <div key={index} className="req-sk-row" style={{ paddingLeft: indent + 8 }}>
        <span className="ui-skel req-sk-kind" /><span className="ui-skel req-sk-title" style={{ width: `${width}%` }} />
      </div>)}
    </div>
  </div>;
}

function ReqReaderSkeleton({ text = "正在读取文档…" }: { text?: string }) {
  return <div className="req-sk-reader">
    <LoadingCaption text={text} />
    <div className="req-sk-body" aria-hidden="true">
      <div className="req-sk-meta"><span className="ui-skel" /><span className="ui-skel" style={{ width: 56 }} /></div>
      <span className="ui-skel req-sk-h1" />
      <span className="ui-skel req-sk-src" />
      <div className="req-sk-para"><span className="ui-skel" style={{ width: "100%" }} /><span className="ui-skel" style={{ width: "94%" }} /><span className="ui-skel" style={{ width: "62%" }} /></div>
      <div className="req-sk-para"><span className="ui-skel" style={{ width: "100%" }} /><span className="ui-skel" style={{ width: "88%" }} /><span className="ui-skel" style={{ width: "74%" }} /><span className="ui-skel" style={{ width: "46%" }} /></div>
      <div className="req-sk-para"><span className="ui-skel" style={{ width: "96%" }} /><span className="ui-skel" style={{ width: "58%" }} /></div>
    </div>
  </div>;
}
