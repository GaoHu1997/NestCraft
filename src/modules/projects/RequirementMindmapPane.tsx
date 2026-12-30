import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { Icon } from "@/components/icons";
import { Empty, renderMarkdown } from "@/components/ui";
import {
  MINDMAP_CHILD_KIND, buildMindmapChildIndex, layoutMindmap, mindmapChildren,
  mindmapFoldableIds, mindmapKindLabel, mindmapSource,
  type MindmapNode, type MindmapSourceNode,
} from "./requirementMindmap";
import type { ReverseRequirementScoreItem } from "@/api";
import type { ReadingSource } from "./requirementSources";
import { modelFieldsMarkdown, resolveDeclaredModels, type DesignModel } from "./requirementModels";
import { deriveFeatureScoreView } from "./reverseScore";
import { ReverseScoreMark, ReverseScorePopover, REVERSE_SCORE_POPOVER_ID } from "./ReverseScoreView";

/** UI-CR073：拖拽判定位移阈值（像素）。 */
const PAN_THRESHOLD = 4;

/** UI-CR066／CR-187／CR-188：标准层级思维导图面板。
 *  整块为画布 + 右侧悬浮详情；层级 Vision → Epic → Feature → Story，
 *  模型仅作为 Feature 显式关联的虚线附属节点与 Story 并列，未关联模型在独立区域。
 *  CR-188：导图不需要目录；折叠/展开后被操作节点自动定位回视口，隐藏的选中后代清空选中。
 *  UI-CR073：画布支持空白处拖拽平移与 Ctrl/⌘ + 滚轮缩放；右侧面板可查看详情或编辑，新建下级复用同一面板。 */

export interface MindmapDetailRead {
  state: "loading" | "ready" | "error";
  text?: string;
  body?: string;
  error?: string;
}

interface MindmapPaneProps {
  sources: ReadingSource[];
  models: DesignModel[];
  /** CR-187：Feature 实体编号 → Feature 源文档显式列出的 DB 模型编号。未加载完成时为 undefined。 */
  featureModelIds?: Record<string, string[]>;
  /** CR-208：逆向评分台账只读索引（entityId → 台账条目）；缺省/失败时按原结构展示，不阻塞导图。 */
  reverseScores?: Record<string, ReverseRequirementScoreItem>;
  vision: ReadingSource | null;
  zoom: number;
  collapsed: Set<string>;
  selectedId: string | null;
  /** CR-187：当前选中需求节点的源文件读取状态（与「需求 → 文档」同源）。 */
  selectedRead?: MindmapDetailRead | null;
  onRetryRead?: () => void;
  onZoom: (next: number) => void;
  onToggleFold: (id: string) => void;
  onSelect: (id: string) => void;
  onCloseDetail: () => void;
  onAddChild: (source: ReadingSource) => void;
  onOpenDoc: (source: ReadingSource) => void;
  onOpenModel: (model: DesignModel) => void;
  /** ratio=1 表示重置为 100%；ratio=0 表示按画布可用区域适应窗口。 */
  onFit: (ratio: number) => void;
  /** CR-073：右侧面板内的就地编辑（不弹窗）。 */
  onEditNode?: (source: ReadingSource) => void;
  /** CR-073：面板内保存后的重新扫描。 */
  onReload?: () => void;
  /** CR-073：进入"新建下级"草稿后，由外层提供的面板内容（新建态）。 */
  createPanel?: React.ReactNode;
  /** CR-073：编辑态面板内容（由外层提供，内部含表单与保存）。 */
  editPanel?: React.ReactNode;
  /** CR-073：是否处于新建草稿态（画布显示占位节点）。 */
  creating?: { parentId: string; kind: string; title: string } | null;
}

/** 去掉源 Markdown 的首个标题（面板已单独展示标题）与前置 front matter。 */
function sourceBodyMarkdown(raw: string): string {
  return raw
    .replace(/^\uFEFF?---\r?\n[\s\S]*?\r?\n---(?:\r?\n|$)/, "")
    .replace(/^\s*#\s+[^\r\n]*(?:\r?\n|$)/, "")
    .trimStart();
}

/** Story／Bug 的验收条目从正文的「验收标准」小节拆出，避免与正文重复展示。 */
function extractAcceptance(markdown: string): { id: string; text: string }[] {
  const section = /(?:^|\n)##\s+验收标准[^\n]*\n([\s\S]*?)(?=\n##\s|$)/.exec(markdown)?.[1] ?? "";
  return section.split(/\r?\n/).map(line => line.trim()).filter(Boolean).map((line, index) => {
    const hit = /^[-*]\s*(AC-[\w-]+)\s*[：:]\s*(.*)$/.exec(line) ?? /^(AC-[\w-]+)\s*[：:]\s*(.*)$/.exec(line);
    return hit ? { id: hit[1], text: hit[2] } : { id: `AC-${String(index + 1).padStart(2, "0")}`, text: line.replace(/^[-*]\s*/, "") };
  });
}

function stripAcceptanceSection(markdown: string): string {
  return markdown.replace(/\n?^##\s+验收标准[^\n]*\n[\s\S]*?(?=\n##\s|$)/m, "\n").trim();
}

/** 详情 Markdown 渲染后处理：宽表放进局部横滚容器，并给锚点加面板前缀避免与正文页冲突。 */
function prepareDetailHtml(html: string): string {
  if (typeof DOMParser === "undefined") return html;
  const doc = new DOMParser().parseFromString(html, "text/html");
  doc.querySelectorAll("table").forEach(table => {
    if (table.parentElement?.classList.contains("req-model-table-scroll")) return;
    const wrapper = doc.createElement("div");
    wrapper.className = "req-model-table-scroll";
    table.replaceWith(wrapper);
    wrapper.appendChild(table);
  });
  doc.querySelectorAll("[id]").forEach(element => { element.id = `req-map-detail-${element.id}`; });
  doc.querySelectorAll<HTMLAnchorElement>('a[href^="#"]').forEach(link => {
    const href = link.getAttribute("href") ?? "";
    if (href.length > 1) link.setAttribute("href", `#req-map-detail-${href.slice(1)}`);
  });
  return doc.body.innerHTML;
}

function useDetailMarkdown(key: string | null, markdown: string | null) {
  const [state, setState] = useState<{ key: string; markdown: string; status: "ready" | "loading" | "error"; html?: string; error?: string }>({ key: "", markdown: "", status: "ready", html: "" });
  useEffect(() => {
    if (!key || markdown == null) {
      setState({ key: key ?? "", markdown: "", status: "ready", html: "" });
      return;
    }
    let alive = true;
    setState({ key, markdown, status: "loading" });
    renderMarkdown(markdown, { restrictResources: true })
      .then(html => { if (alive) setState({ key, markdown, status: "ready", html: prepareDetailHtml(html) }); })
      .catch(error => { if (alive) setState({ key, markdown, status: "error", error: String(error) }); });
    return () => { alive = false; };
  }, [key, markdown]);
  return state;
}

export function RequirementMindmapPane(props: MindmapPaneProps) {
  const { sources, models, featureModelIds, vision, zoom, collapsed, selectedId } = props;
  const canvasRef = useRef<HTMLDivElement>(null);
  const [locate, setLocate] = useState<string | null>(null);
  const [panOffset, setPanOffset] = useState({ x: 0, y: 0 });
  /* CR-189：未关联模型默认收起，由顶部按钮展开／收起底部网格面板。 */
  const [unlinkedOpen, setUnlinkedOpen] = useState(false);
  /* 画布滚动位置按项目保留；切换阅读方式回来时回到原处。 */
  const scrollRef = useRef<[number, number]>([0, 0]);
  /* CR-217：导图节点评分标记点击后悬浮显示只读详情；不改变选中节点与右侧文档详情。 */
  const [scorePopover, setScorePopover] = useState<{ nodeId: string; anchor: HTMLButtonElement } | null>(null);
  const scorePopoverRef = useRef<{ nodeId: string; anchor: HTMLButtonElement } | null>(null);
  const closeScorePopover = useCallback((restoreFocus = false) => {
    const previous = scorePopoverRef.current;
    scorePopoverRef.current = null;
    setScorePopover(null);
    if (restoreFocus && previous) previous.anchor.focus();
  }, []);
  const toggleScorePopover = useCallback((nodeId: string, anchor: HTMLButtonElement) => {
    const current = scorePopoverRef.current;
    if (current && current.nodeId === nodeId && current.anchor === anchor) {
      closeScorePopover(false);
      return;
    }
    const next = { nodeId, anchor };
    scorePopoverRef.current = next;
    setScorePopover(next);
  }, [closeScorePopover]);
  useEffect(() => {
    closeScorePopover(false);
  }, [selectedId, collapsed, props.creating, props.editPanel, closeScorePopover]);

  const nodes = useMemo<MindmapSourceNode[]>(() => {
    const entries = mindmapSource(sources, models, featureModelIds);
    if (vision?.displayRoot) entries.push({ id: vision.key, kind: "project", parentId: null, title: vision.title });
    return entries;
  }, [sources, models, vision, featureModelIds]);
  const byId = useMemo(() => {
    const entries = new Map(sources.map(source => [source.entityId ?? source.key, source]));
    if (vision?.displayRoot) entries.set(vision.key, vision);
    return entries;
  }, [sources, vision]);
  const modelById = useMemo(() => new Map(models.map(model => [model.id, model])), [models]);

  /* CR-163：关系索引一次 O(N) 预编译；布局、折叠点共用，避免 O(N²) 重算。 */
  const childIndex = useMemo(() => buildMindmapChildIndex(nodes), [nodes]);
  const rootId = vision ? vision.entityId ?? vision.key : "";
  const foldableIds = useMemo(
    () => (vision ? mindmapFoldableIds(childIndex, rootId, vision.kind) : new Set<string>()),
    [childIndex, vision, rootId],
  );

  const layout = useMemo(() => {
    if (!vision) return null;
    return layoutMindmap(
      { id: rootId, kind: vision.kind, title: vision.title },
      nodes,
      collapsed,
      childIndex,
    );
  }, [vision, nodes, collapsed, childIndex, rootId]);

  /* CR-187／CR-189：没有显式 Feature 关联的模型收纳在默认收起的「未关联模型」面板；关系来源未加载完前不误归为未关联。
   * CR-187 修订：按解析后的实际模型身份判断已关联（含文件名别名与重名编号多文档），避免已悬挂的模型仍出现在未关联面板。 */
  const unlinkedModels = useMemo(() => {
    if (featureModelIds === undefined) return [];
    const referenced = new Set<string>();
    for (const ids of Object.values(featureModelIds)) for (const id of ids) for (const model of resolveDeclaredModels(models, id)) referenced.add(model.id);
    return models.filter(model => !referenced.has(model.id));
  }, [models, featureModelIds]);
  const showUnlinked = featureModelIds !== undefined && unlinkedModels.length > 0;

  const selectedNode: MindmapNode | null = selectedId ? layout?.nodes.find(node => node.id === selectedId) ?? null : null;
  const selectedSource = selectedNode && selectedNode.kind !== "model" ? byId.get(selectedNode.id) ?? null : null;
  const selectedRelation = selectedNode?.kind === "model" && selectedNode.relationFeatureId ? selectedNode : null;
  const selectedModel = selectedRelation ? (selectedRelation.modelId ? modelById.get(selectedRelation.modelId) ?? null : null) : null;
  const selectedMissingModel = selectedRelation && !selectedModel ? selectedRelation : null;
  const selectedUnlinked = selectedId ? unlinkedModels.find(model => model.id === selectedId) ?? null : null;
  const detailModel = selectedModel ?? selectedUnlinked;
  const readingSourceDetail = selectedSource && !props.creating && !props.editPanel;

  /* CR-187／CR-188：折叠/展开或源重载后，被隐藏的选中节点作废（未关联模型不在树内，另行保留）。 */
  useEffect(() => {
    if (!selectedId || !layout || props.creating || props.editPanel) return;
    const inLayout = layout.nodes.some(node => node.id === selectedId);
    const unlinked = unlinkedModels.some(model => model.id === selectedId);
    if (!inLayout && !unlinked) props.onCloseDetail();
  }, [selectedId, layout, props.creating, props.editPanel, unlinkedModels, props.onCloseDetail]);

  /* CR-187：需求节点详情与「需求 → 文档」同源，读取状态由阅读容器提供。 */
  const selectedRead = readingSourceDetail ? props.selectedRead ?? null : null;
  const sourceReady = Boolean(readingSourceDetail && selectedRead?.state === "ready");
  const rawSourceBody = sourceReady ? sourceBodyMarkdown(selectedRead?.body ?? selectedRead?.text ?? "") : "";
  const storyLike = readingSourceDetail && (selectedSource!.kind === "story" || selectedSource!.kind === "bug");
  const pageAcs = storyLike ? extractAcceptance(rawSourceBody) : [];
  const sourceDisplayMarkdown = sourceReady ? (storyLike ? stripAcceptanceSection(rawSourceBody) : rawSourceBody) : "";
  const sourceBodyEmpty = sourceReady && !(selectedRead?.body ?? selectedRead?.text ?? "").trim();
  /* CR-216：模型来自应用数据库（一表一模型），详情由结构化字段渲染为表格；无字段时如实提示。 */
  const modelDisplayMarkdown = detailModel ? modelFieldsMarkdown(detailModel) : "";
  const detailKey = readingSourceDetail && selectedSource
    ? `source:${selectedSource.key}`
    : detailModel
      ? `model:${detailModel.id}`
      : null;
  const detailMarkdown = readingSourceDetail && selectedSource
    ? (sourceReady ? sourceDisplayMarkdown : null)
    : detailModel
      ? modelDisplayMarkdown
      : null;
  const detailRender = useDetailMarkdown(detailKey, detailMarkdown);
  const detailRenderCurrent = detailRender.key === detailKey && detailRender.markdown === (detailMarkdown ?? "");
  const detailRenderError = detailRender.status === "error" && detailRenderCurrent;
  const detailRenderLoading = !detailRenderError && !(detailRender.status === "ready" && detailRenderCurrent);

  /* 自动定位：折叠/展开后让被操作节点完整落入视口并尽量居中；根节点折叠后仍可见。 */
  useEffect(() => {
    if (!locate) return;
    const canvas = canvasRef.current;
    const target = canvas?.querySelector<HTMLElement>(`[data-node-id="${CSS.escape(locate)}"]`);
    if (!canvas || !target) { setLocate(null); return; }
    const scale = zoom || 1;
    const left = Math.max(0, target.offsetLeft * scale + panOffset.x - canvas.clientWidth / 2 + target.offsetWidth * scale / 2);
    const top = Math.max(0, target.offsetTop * scale + panOffset.y - canvas.clientHeight / 2 + target.offsetHeight * scale / 2);
    canvas.scrollTo({ left, top });
    scrollRef.current = [canvas.scrollLeft, canvas.scrollTop];
    setLocate(null);
  }, [locate, zoom, panOffset, layout]);

  /* 恢复上次滚动位置（首次渲染不覆盖默认位置）。 */
  useEffect(() => {
    const canvas = canvasRef.current;
    if (!canvas) return;
    canvas.scrollLeft = scrollRef.current[0];
    canvas.scrollTop = scrollRef.current[1];
  }, []);

  /* UI-CR073：画布拖拽平移。只在空白处（未命中节点、折叠点、面板）开始；
     位移小于 PAN_THRESHOLD 视为点击，平移结束后抑制一次点击，避免误选节点。 */
  const panRef = useRef<{ id: number; x: number; y: number; offsetX: number; offsetY: number; moved: boolean } | null>(null);
  const [panning, setPanning] = useState(false);
  const onCanvasPointerDown = (event: React.PointerEvent<HTMLDivElement>) => {
    if (event.button !== 0) return;
    const target = event.target as Element;
    if (target.closest(".req-map-node, .req-map-foldpoint, .req-map-detail, .req-map-controls, .req-map-unlinked, a, input, textarea, select")) return;
    const canvas = event.currentTarget;
    panRef.current = { id: event.pointerId, x: event.clientX, y: event.clientY, offsetX: panOffset.x, offsetY: panOffset.y, moved: false };
    try { canvas.setPointerCapture?.(event.pointerId); } catch { /* 合成事件或浏览器不支持捕获时仍处理画布内拖动。 */ }
  };
  const onCanvasPointerMove = (event: React.PointerEvent<HTMLDivElement>) => {
    const pan = panRef.current;
    if (!pan || pan.id !== event.pointerId) return;
    const dx = event.clientX - pan.x, dy = event.clientY - pan.y;
    if (!pan.moved && Math.abs(dx) < PAN_THRESHOLD && Math.abs(dy) < PAN_THRESHOLD) return;
    if (!pan.moved) { pan.moved = true; setPanning(true); }
    setPanOffset({ x: pan.offsetX + dx, y: pan.offsetY + dy });
  };
  const onCanvasPointerUp = (event: React.PointerEvent<HTMLDivElement>) => {
    const pan = panRef.current;
    const canvas = event.currentTarget;
    if (pan && pan.moved) {
      /* UI-CR073：只抑制「平移结束随即产生」的那一次点击，避免误选节点；
         不能用常驻 once 监听，否则会吞掉用户稍后的正常点击。 */
      const swallow = (e: MouseEvent) => { e.stopPropagation(); e.preventDefault(); };
      canvas.addEventListener("click", swallow, { capture: true, once: true });
      window.setTimeout(() => canvas.removeEventListener("click", swallow, { capture: true }), 0);
    }
    try { if (pan && canvas.hasPointerCapture?.(pan.id)) canvas.releasePointerCapture(pan.id); } catch { /* 已释放 */ }
    panRef.current = null;
    setPanning(false);
  };
  /* React delegates wheel as a passive listener in some browsers. Bind natively so
     Ctrl/⌘ zoom can prevent page zoom and keep the pointer's map point anchored. */
  useEffect(() => {
    const canvas = canvasRef.current;
    if (!canvas) return;
    const onWheel = (event: WheelEvent) => {
      if (!(event.ctrlKey || event.metaKey) || event.deltaY === 0) return;
      event.preventDefault();
      const delta = event.deltaY > 0 ? -0.1 : 0.1;
      const next = Math.max(0.5, Math.min(1.8, Math.round((zoom + delta) * 10) / 10));
      if (next === zoom) return;
      const rect = canvas.getBoundingClientRect();
      const anchorX = event.clientX - rect.left + canvas.scrollLeft;
      const anchorY = event.clientY - rect.top + canvas.scrollTop;
      setPanOffset(current => ({
        x: anchorX - ((anchorX - current.x) / zoom) * next,
        y: anchorY - ((anchorY - current.y) / zoom) * next,
      }));
      props.onZoom(next);
    };
    canvas.addEventListener("wheel", onWheel, { passive: false });
    return () => canvas.removeEventListener("wheel", onWheel);
  }, [zoom, props.onZoom]);

  if (!vision || !layout) {
    return <section className="req-map-area"><div className="req-map-controls"><b>思维导图</b></div>
      <Empty title="愿景源未提供" desc="项目没有可识别的真实愿景文件，无法绘制 Vision → Epic → Feature → Story 层级；不会用项目名称合成愿景关系。" /></section>;
  }

  const scaledWidth = Math.round(layout.width * zoom), scaledHeight = Math.round(layout.height * zoom);

  /* 适应窗口：按画布可用区域计算缩放比例，保证整图可见。 */
  const fitToView = () => {
    const canvas = canvasRef.current;
    if (!canvas || !layout.width || !layout.height) return;
    const availableW = canvas.clientWidth - 48, availableH = canvas.clientHeight - 48;
    if (availableW <= 0 || availableH <= 0) return;
    const ratio = Math.min(1, availableW / layout.width, availableH / layout.height);
    setPanOffset({ x: 0, y: 0 });
    props.onFit(Math.max(0.4, Math.round(ratio * 20) / 20));
  };

  /* CR-188：折叠/展开前清除残余平移并设置定位目标；根节点折叠后不会被旧偏移留在视口外。 */
  const toggleFold = (id: string) => {
    setPanOffset({ x: 0, y: 0 });
    setLocate(id === "__all__" ? rootId : id);
    props.onToggleFold(id);
  };

  const toggleUnlinked = () => {
    const next = !unlinkedOpen;
    setUnlinkedOpen(next);
    if (!next && selectedUnlinked) props.onCloseDetail();
  };

  const canEdit = Boolean(selectedSource?.node);
  const detailPanel = (() => {
    if (props.creating) return props.createPanel;
    if (props.editPanel) return props.editPanel;

    if (selectedSource && readingSourceDetail) {
      const source = selectedSource;
      const node = source.node;
      const read = selectedRead;
      const stateError = source.error ?? null;
      return <aside className="req-map-detail" role="dialog" aria-label={`${source.title}详情`}>
        <header className="req-map-detail-head">
          <span className={`req-kind ${source.kind}`}>{mindmapKindLabel(source.kind)}</span>
          <b>{source.entityId ?? "文件"}</b>
          <span className="caption">详细内容</span>
          <button className="icon-btn" aria-label="关闭面板" onClick={props.onCloseDetail}><Icon name="x" size={14} /></button>
        </header>
        <div className="req-map-detail-scroll">
          <h3>{source.title}</h3>
          {source.warning && <p className="req-source-warning">{source.warning}</p>}
          {stateError && <div className="req-source-error" role="alert">{stateError}</div>}
          {read?.state === "error"
            ? <div className="req-source-error" role="alert"><b>读取文档失败</b><p>{read.error}</p>{props.onRetryRead && <button className="btn sm" onClick={props.onRetryRead}>重试读取</button>}</div>
            : !read || read.state === "loading"
              ? <p className="req-map-detail-empty" role="status">读取文档中…</p>
              : sourceBodyEmpty
                ? <p className="req-map-detail-empty">此源文件没有 Markdown 正文；不生成虚构内容。</p>
                : <>
                  {sourceDisplayMarkdown.trim() && <>
                    <h4>正文</h4>
                    {detailRenderError
                      ? <div className="req-source-error" role="alert">正文渲染失败：{detailRender.error}</div>
                      : detailRenderLoading
                        ? <p className="req-map-detail-empty" role="status">正文渲染中…</p>
                        : <div className="req-map-doc-body" dangerouslySetInnerHTML={{ __html: detailRender.html ?? "" }} />}
                  </>}
                  {pageAcs.length > 0 && <><h4>验收标准</h4><div className="req-map-detail-acs">
                    {pageAcs.map(ac => <div className="req-ac" key={ac.id}><b>{ac.id}</b><p>{ac.text}</p></div>)}
                  </div></>}
                </>}
          <dl className="req-map-detail-meta">
            <dt>状态</dt><dd>{node?.status ?? "未登记状态"}</dd>
            <dt>负责人</dt><dd>{node?.owner ?? "未提供"}</dd>
            <dt>来源</dt><dd className="req-map-detail-uri">{source.sourceUri}</dd>
          </dl>
        </div>
        <footer className="req-map-detail-foot">
          {canEdit && <button className="btn sm primary" onClick={() => props.onEditNode?.(source)}><Icon name="edit" size={14} />编辑</button>}
          <button className="btn sm" onClick={() => props.onOpenDoc(source)}><Icon name="fileText" size={14} />在文档中打开</button>
        </footer>
      </aside>;
    }

    if (selectedMissingModel) {
      return <aside className="req-map-detail" role="dialog" aria-label={`${selectedMissingModel.modelId ?? "模型"}待核对`}>
        <header className="req-map-detail-head">
          <span className="req-kind model">模型</span>
          <b>{selectedMissingModel.modelId ?? "模型"}</b>
          <span className="caption">待核对</span>
          <button className="icon-btn" aria-label="关闭面板" onClick={props.onCloseDetail}><Icon name="x" size={14} /></button>
        </header>
        <div className="req-map-detail-scroll">
          <h3>未找到模型文档（待核对）</h3>
          <p className="req-map-detail-empty">Feature {selectedMissingModel.relationFeatureId} 的源文档显式列出模型编号 {selectedMissingModel.modelId}，但在该项目的设计模型库中未找到对应记录；不按名称推测或合成内容。</p>
          <dl className="req-map-detail-meta">
            <dt>模型编号</dt><dd>{selectedMissingModel.modelId}</dd>
            <dt>关联特性</dt><dd>{selectedMissingModel.relationFeatureId}（附属关联，非父子层级）</dd>
          </dl>
        </div>
        <footer className="req-map-detail-foot" />
      </aside>;
    }

    const model = detailModel;
    if (model) {
      const relationFeatureId = selectedModel ? selectedRelation?.relationFeatureId ?? null : null;
      const modelBodyEmpty = model.fields.length === 0;
      return <aside className="req-map-detail" role="dialog" aria-label={`${model.title}详情`}>
        <header className="req-map-detail-head">
          <span className="req-kind model">模型</span>
          <b>{model.id}</b>
          <span className="caption">详细内容</span>
          <button className="icon-btn" aria-label="关闭面板" onClick={props.onCloseDetail}><Icon name="x" size={14} /></button>
        </header>
        <div className="req-map-detail-scroll">
          <h3>{model.title}</h3>
          {model.description && <p className="req-map-detail-summary">{model.description}</p>}
          {modelBodyEmpty
            ? <p className="req-map-detail-empty">设计模型库未登记该表的字段结构。</p>
            : <>
              <h4>表结构（{model.fields.length} 个字段）</h4>
              {detailRenderError
                ? <div className="req-source-error" role="alert">字段表格渲染失败：{detailRender.error}</div>
                : detailRenderLoading
                  ? <p className="req-map-detail-empty" role="status">字段表格渲染中…</p>
                  : <div className="req-map-doc-body" dangerouslySetInnerHTML={{ __html: detailRender.html ?? "" }} />}
            </>}
          <dl className="req-map-detail-meta">
            <dt>模型编号</dt><dd>{model.id}</dd>
            <dt>数据表</dt><dd>{model.tableName}</dd>
            <dt>中文名</dt><dd>{model.chineseName}</dd>
            <dt>来源</dt><dd className="req-map-detail-uri">{model.source}</dd>
            {relationFeatureId
              ? <><dt>关联特性</dt><dd>{relationFeatureId}（附属关联，非父子层级）</dd></>
              : <><dt>关联</dt><dd>项目级未关联模型</dd></>}
          </dl>
        </div>
        <footer className="req-map-detail-foot">
          <button className="btn sm" onClick={() => props.onOpenModel(model)}><Icon name="database" size={14} />在设计页查看模型</button>
        </footer>
      </aside>;
    }
    return null;
  })();

  return <>
    <section className="req-map-area" data-mode="map">
      <div className="req-map-controls">
        <b>思维导图</b>
        <button className="btn sm" aria-label="缩小" onClick={() => props.onZoom(Math.max(.5, Math.round((zoom - .1) * 10) / 10))}>−</button>
        <span className="req-map-zoom">{Math.round(zoom * 100)}%</span>
        <button className="btn sm" aria-label="放大" onClick={() => props.onZoom(Math.min(1.8, Math.round((zoom + .1) * 10) / 10))}>+</button>
        <button className="btn sm" onClick={() => { setPanOffset({ x: 0, y: 0 }); props.onFit(1); }}>重置</button>
        <button className="btn sm" onClick={fitToView}>适应窗口</button>
        <button className="btn sm" onClick={() => toggleFold("__all__")}>全部展开</button>
        {showUnlinked && <button type="button" className={`btn sm req-map-unlinked-toggle${unlinkedOpen ? " on" : ""}`} aria-expanded={unlinkedOpen} aria-controls="req-map-unlinked-panel" onClick={toggleUnlinked}>
          <Icon name="database" size={14} />未关联模型 <span className="req-map-count">{unlinkedModels.length}</span>
        </button>}
        <span className="spacer" />
        <span className="caption">空白处拖动平移 · Ctrl+滚轮缩放</span>
        {!vision.displayRoot && <button className="btn sm" onClick={() => { const source = byId.get(vision.entityId ?? vision.key); if (source) props.onAddChild(source); }}><Icon name="plus" size={14} />新增 Epic</button>}
      </div>
      <div className="req-map-stage">
        <div ref={canvasRef}
          className={`req-map-scroll${panning ? " is-panning" : ""}`}
          onScroll={event => { const el = event.currentTarget; scrollRef.current = [el.scrollLeft, el.scrollTop]; }}
          onPointerDown={onCanvasPointerDown}
          onPointerMove={onCanvasPointerMove}
          onPointerUp={onCanvasPointerUp}
          onPointerCancel={onCanvasPointerUp}>
          <div className="req-map-scaled" style={{ width: scaledWidth, height: scaledHeight }}>
            <div className="req-map-inner" style={{ width: layout.width, height: layout.height, transform: `translate(${panOffset.x}px, ${panOffset.y}px) scale(${zoom})`, transformOrigin: "top left" }}>
              <svg className="req-map-edges" width={layout.width} height={layout.height} aria-hidden="true">
                {layout.edges.map(edge => <path key={`${edge.from}->${edge.to}`} className={`req-map-edge${edge.dashed ? " dashed" : ""}${edge.lantern ? " lantern" : ""}`} d={edge.d} />)}
              </svg>
              {layout.nodes.map(node => {
                const source = byId.get(node.id);
                const model = node.relationFeatureId && node.modelId ? modelById.get(node.modelId) ?? null : null;
                const relation = Boolean(node.relationFeatureId);
                const childKind = MINDMAP_CHILD_KIND[node.kind];
                const on = selectedId === node.id;
                const labelKind = relation ? "模型关联" : mindmapKindLabel(node.kind);
                const displayId = relation ? node.modelId ?? "" : node.kind !== "project" && node.id ? node.id : "";
                /* CR-221：AI 逆向来源的 Epic／Feature／Story 均显示评分标记；模型、Vision、本地人工条目不显示。 */
                const scoreView = ["epic", "feature", "story"].includes(node.kind) ? deriveFeatureScoreView(props.reverseScores?.[node.id]) : null;
                return <div key={node.id} className={`req-map-node ${node.kind}${relation ? " relation" : ""}${node.lantern ? " lantern" : ""}${node.missingModel ? " missing" : ""}${on ? " on" : ""}${node.broken ? " broken" : ""}`}
                  data-node-id={node.id}
                  style={{ left: node.x, top: node.y, width: node.width, height: node.height }}
                  tabIndex={0} role="treeitem" aria-selected={on}
                  aria-label={`${labelKind} ${displayId} ${node.title}`}>
                  <button className="req-map-node-hit" onClick={() => { if (source?.displayRoot) props.onOpenDoc(source); else props.onSelect(node.id); }}>
                    <small>{labelKind}{displayId ? ` · ${displayId}` : ""}</small>
                    <b>{node.title}</b>
                  </button>
                  {scoreView && <ReverseScoreMark mark={scoreView.mark} className="req-map-score" expanded={scorePopover?.nodeId === node.id} controlsId={REVERSE_SCORE_POPOVER_ID} onActivate={anchor => toggleScorePopover(node.id, anchor)} />}
                  <span className="req-map-node-tools">
                    {childKind && source && <button aria-label={`在${node.title}下新增${mindmapKindLabel(childKind)}`} title={`新增${mindmapKindLabel(childKind)}`} onClick={() => props.onAddChild(source)}><Icon name="plus" size={14} /></button>}
                    {source && <button aria-label={`在文档中打开${node.title}`} title="在文档中打开" onClick={() => props.onOpenDoc(source)}><Icon name="fileText" size={14} /></button>}
                    {model && <button aria-label={`在设计页查看模型${node.title}`} title="在设计页查看模型" onClick={() => props.onOpenModel(model)}><Icon name="database" size={14} /></button>}
                  </span>
                </div>;
              })}
              {/* UI-CR073：新建下级草稿——画布先出现虚线占位节点（不落盘）。 */}
              {props.creating && (() => {
                const parent = layout.nodes.find(node => node.id === props.creating!.parentId);
                if (!parent) return null;
                return <div className="req-map-node req-map-draft" data-draft-kind={props.creating.kind}
                  style={{ left: parent.x + parent.width + 58, top: parent.y + parent.height + 16, width: 200, height: 46 }}
                  aria-label={`新建${mindmapKindLabel(props.creating.kind)}占位`}>
                  <span className="req-map-draft-tag">未保存</span>
                  <span className="req-map-node-hit"><small>{mindmapKindLabel(props.creating.kind)} · 新建</small><b>{props.creating.title || "填写标题后保存"}</b></span>
                </div>;
              })()}
              {/* UI-CR066 r2：折叠控件落在父子连线的连接处，悬浮才显示，避免与新增图标冲突。 */}
              {layout.nodes.map(node => {
                if (!foldableIds.has(node.id)) return null;
                const shut = collapsed.has(node.id);
                return <button key={`fold-${node.id}`} className="req-map-foldpoint" data-for={node.id} aria-expanded={!shut}
                  aria-label={`${shut ? "展开" : "折叠"}${node.title}的子级`} title={shut ? "展开子级" : "折叠子级"}
                  style={{ left: node.x + node.width, top: node.y + node.height / 2 }}
                  onClick={() => toggleFold(node.id)}>
                  <Icon name={shut ? "plus" : "minimize"} size={12} />
                </button>;
              })}
            </div>
          </div>
        </div>
        {detailPanel}
      </div>
      {showUnlinked && unlinkedOpen && <div className="req-map-unlinked" id="req-map-unlinked-panel" role="region" aria-label="未关联模型列表">
        <div className="req-map-unlinked-grid">
          {unlinkedModels.map(model => <button type="button" key={model.id} className={`req-map-unlinked-item${selectedId === model.id ? " on" : ""}`} data-model-id={model.id} title={`${model.chineseName}（${model.tableName}）`} onClick={() => props.onSelect(model.id)}>
            <Icon name="database" size={14} /><b>{model.id}</b><span className="ellipsis">{model.title}</span>
          </button>)}
        </div>
      </div>}
      <div className="req-map-help">需求实线：{vision.displayRoot ? "项目名称" : "Vision"} → Epic → Feature → Story；模型虚线：Feature 下方灯笼式附属悬挂（不是需求子级）。点击节点查看源正文；点击「编辑」后修改需求。</div>
    </section>
    {scorePopover && props.reverseScores?.[scorePopover.nodeId] && <ReverseScorePopover item={props.reverseScores[scorePopover.nodeId]} anchor={scorePopover.anchor} onClose={closeScorePopover} repositionKey={zoom} />}
  </>;
}
