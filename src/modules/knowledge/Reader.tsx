import { Icon } from "@/components/icons";
import { FileTypeIcon, fileKindOf } from "@/components/file-type-icon";
import { Suspense, lazy, useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState, type CSSProperties } from "react";
import * as api from "@/api";
import * as performanceApi from '@/api/knowledge-performance';
import type { KnowledgeEntry, KnowledgeSearchResult } from '@/api/knowledge-performance';
import { PagedKnowledgeTree, type DocCreateKind, type KnowledgeTreeHandle } from './PagedKnowledgeTree';
import { exportKnowledgeWord, safeKnowledgeHtml } from './knowledgeHtmlUtils';
import { forgetDraft, loadDrafts, storeDraft } from './documentDraftStorage';
import { DocumentMenu } from './DocumentMenu';
import { CsvPreview } from './CsvPreview';
import { DocumentOpenWait } from './DocumentOpenWait';
import { OfficeDocument as OnlyOfficeDocument } from './OfficeDocument';
import { LocalFilePreview } from './LocalFilePreview';
import { MarkdownContent } from './MarkdownContent';
import { ContinuousMarkdownDocument } from './ContinuousMarkdownDocument';
import type { PreviewNavigation } from './PagedDocumentPreview';
import { DocumentOutline } from './DocumentOutline';
import { documentNavigation, isPagedDocument } from './previewOutline';

import { WindowDocument } from './WindowDocument';
import { KnowledgeIndexStatus } from './KnowledgeIndexStatus';
import { KnowledgeTransferPanel, useKnowledgeTransfer } from './KnowledgeTransfer';
import { TRANSFER_LARGE_FILE } from './transferModel';
import type { KnowledgeFileData, KnowledgeFileInfo, KnowledgeHit, KnowledgeLibrary, NoteNode, Project } from "@/api";
import { Empty, Modal } from "@/components/ui";
import { PaneClose, PaneToggle, ResizeHandle, usePaneWidth } from "@/components/pane-resize";
import { useApp } from "@/store/app";
import { GrantPanel } from "./KnowledgeHome";
import { DocumentReferences } from "./DocumentReferences";
import { TocPanel, type TocEntry } from "./TocPanel";
import * as linksApi from '@/api/knowledge-links';
import { prefetchCardGraph } from '@/api/knowledge-cards';
import type { EntityEvidence } from '@/api/knowledge-entities';
import './knowledge-workbench.css';
import type { Backlink, OutLink, LinkCandidate } from '@/api/knowledge-links';
import { findDocumentAnchor, isLibraryDocumentPath, resolveRelativeDocumentLink, type DocumentLink } from './documentLinks';
import "./kb-links.css";
import { CACHE_PRESSURE_NOTICE, cacheKnowledgeFile, canAdmitKnowledgeFile, clearKnowledgeDocumentRetention, getKnowledgeFile, trimKnowledgeCache, acceptSavedMarkdown, checkFileIdentity, dirty, errorText, expandParents, fileType, findNode, flattenTree, isConflict, isMarkdown, knowledgeSession, markdownName, nameError, nextDraftKey, parentOf, pathTaken, readableKind, recordKnowledgeDocumentRetention, renderKnowledgeMarkdown, safeImageSource, type KnowledgeDraft } from "./knowledgeWorkspace";
import { draftReleaseConfirmed, externalChangeNotice, reachableNoteIds, reconcileKnownEntries, REFRESH_DIRECTORY_LABEL, sourceRevisionDecision, unlistedSelectionAction, type ReaderNoticeAction } from './performanceModel';
import "./knowledge.css";
import "./knowledge-cr045.css";
import type { ZoomItem } from "./ImageZoomViewer";
import { diagramKind, diagramLabel, newDiagram, type DiagramKind } from "./diagramModel";

const ZyDocEditor = lazy(() => import('./ZyDocEditor').then(m => ({ default: m.ZyDocEditor })));
const MarkdownInlineEditor = lazy(() => import('./MarkdownInlineEditor').then(m => ({ default: m.MarkdownInlineEditor })));
const CsvEditor = lazy(() => import('./CsvEditor').then(m => ({ default: m.CsvEditor })));
const PagedDocumentPreview = lazy(() => import('./PagedDocumentPreview').then(m => ({ default: m.PagedDocumentPreview })));
const CardGraph = lazy(() => import('./CardGraph').then(m => ({ default: m.CardGraph })));
const DiagramEditor = lazy(() => import('./DiagramEditor').then(m => ({ default: m.DiagramEditor })));
const ImageZoomViewer = lazy(() => import('./ImageZoomViewer').then(m => ({ default: m.ImageZoomViewer })));

const DIRECT_TEXT_LIMIT = 1024 * 1024;
const DIRECT_IMAGE_LIMIT = 25 * 1024 * 1024;
function directReadKind(relativeUri: string, sizeBytes: number): 'text' | 'image' | null {
  if (!Number.isFinite(sizeBytes) || sizeBytes < 0) return null;
  if (/\.(png|jpe?g|gif|webp)$/i.test(relativeUri) && sizeBytes <= DIRECT_IMAGE_LIMIT) return 'image';
  if ((/\.(md|markdown|html?|txt|text|json|csv|tsv|log)$/i.test(relativeUri) || diagramKind(relativeUri) !== null) && sizeBytes <= DIRECT_TEXT_LIMIT) return 'text';
  return null;
}

export { fileType } from "./knowledgeWorkspace";
/** CR-080：文件类型彩色图标（B 淡底描边）；目录用 folder 类型。 */
function FileGlyph({ type, folder = false, size = 15 }: { type: string; folder?: boolean; size?: number }) {
  return <span className="kb-tree-file" aria-hidden><FileTypeIcon kind={folder ? "folder" : fileKindOf(type)} size={size} /></span>;
}
const depthStyle = (depth: number) => ({ "--kw-depth": depth }) as CSSProperties;

/**
 * CR-068 K02：后端用稳定前缀区分源失效／索引身份／文件缺失；这里只做呈现分类，
 * 不把「父目录不可读」「权限不足」等其它失败笼统说成文件不存在。
 */
type ReaderFailureKind = "missing" | "identity" | "source" | "other";
type ReaderFailure = { kind: ReaderFailureKind; text: string };
type FailureTarget = { noteId: string; relativeUri?: string; title?: string };
const ERROR_CODE = /^KB_(?:FILE_MISSING|INDEX_IDENTITY|SOURCE_INVALID)\s*[:：]\s*/;
function classifyReaderFailure(error: unknown): ReaderFailure {
  const raw = errorText(error);
  const text = raw.replace(ERROR_CODE, "");
  if (/KB_FILE_MISSING|文件不存在/.test(raw)) return { kind: "missing", text };
  if (/KB_INDEX_IDENTITY|索引身份|身份不一致|身份冲突/.test(raw)) return { kind: "identity", text };
  // 目录/根不可访问、库停用等属于源失效；旧版 SOURCE_CHANGED/LIBRARY_UNAVAILABLE 一并识别。
  if (/KB_SOURCE_INVALID|LIBRARY_UNAVAILABLE|SOURCE_CHANGED|知识库源不可用|知识库根|知识库不存在|知识库目录不可访问|已禁用|不受管/.test(raw)) return { kind: "source", text };
  return { kind: "other", text };
}
function failureTargetText(target: FailureTarget | null): string {
  if (!target) return "当前所选文件";
  const where = target.relativeUri ? `（${target.relativeUri}｜ID ${target.noteId}）` : `（ID ${target.noteId}）`;
  return `${target.title || "所选文件"}${where}`;
}
/** 三类失败各自给出可检查的身份与出路；任何一类都不表示已改用其它文件或已清草稿。 */
function failureText(failure: ReaderFailure, target: FailureTarget | null): string {
  const identity = failureTargetText(target);
  const detail = failure.text ? `；后端说明：${failure.text}` : "";
  if (failure.kind === "missing") return `所选文件不存在：${identity}。未切换到其它文件，也未清除草稿；可刷新目录重新核对。${detail}`;
  if (failure.kind === "identity") return `知识索引身份不一致：${identity}。为避免读错文件，未自动改用其它文件；草稿保留，请刷新目录后重试。${detail}`;
  if (failure.kind === "source") return `知识库源不可用：${identity} 与草稿均保留，未改用其它文件。请检查知识库目录或启用状态；恢复后系统会自动核对。${detail}`;
  return `读取失败：${failure.text || "未提供原因"}`;
}

export function Reader(props: { libId: string; noteId?: string; visible?: boolean }) {
  return <ReaderView key={props.libId} libId={props.libId} initialNoteId={props.noteId} visible={props.visible ?? true} />;
}

function ReaderView({ libId, initialNoteId, visible }: { libId: string; initialNoteId?: string; visible: boolean }) {
  const { go } = useApp();
  const session = useMemo(() => {
    const state = knowledgeSession(libId);
    for (const draft of loadDrafts(libId)) if (!state.drafts.has(draft.key)) state.drafts.set(draft.key, draft);
    return state;
  }, [libId]);
  const [revision, setRevision] = useState(0);
  const [library, setLibrary] = useState<KnowledgeLibrary | null>(null);
  const [libraries, setLibraries] = useState<KnowledgeLibrary[]>([]);
  const [docPanel, setDocPanel] = useState<"doc" | "recycle">("doc");
  const [recycleItems, setRecycleItems] = useState<api.KnowledgeRecycleItem[]>([]);
  const [migrate, setMigrate] = useState<KnowledgeEntry | null>(null);
  const [tree, setTree] = useState<NoteNode[] | null>(null);
  const [treeError, setTreeError] = useState<string | null>(null);
  const [directorySourceError, setDirectorySourceError] = useState<string | null>(null);
  const openingAction = useRef({ noteId: initialNoteId ?? '', startedAt: performance.now(), pending: true });
  const [noteLoading, setNoteLoading] = useState(false);
  const [noteError, setNoteError] = useState<string | null>(null);
  const [toc, setToc] = useState<TocEntry[]>([]);
  const updateToc = useCallback((entries: TocEntry[]) => setToc(entries), []);
  const directoryHandle = useRef<KnowledgeTreeHandle>(null);
  type KnownNode = NoteNode & { sourceRevision?: string; parentUri?: string; external?: boolean };
  const knownEntries = useRef(new Map<string, KnownNode>());
  const [coverage, setCoverage] = useState<KnowledgeSearchResult | null>(null);
  const [searching, setSearching] = useState(false);
  const [searchEpoch, setSearchEpoch] = useState(0);
  const indexPublished = useCallback(() => {
    setSearchEpoch(value => value + 1);
  }, []);
  const [query, setQuery] = useState("");
  const [hits, setHits] = useState<KnowledgeHit[] | null>(null);
  const [searchError, setSearchError] = useState<string | null>(null);
  const [scanning, setScanning] = useState(false);
  const [exporting, setExporting] = useState(false);
  const [refOpen, setRefOpen] = useState(false);
  const [activity, setActivity] = useState<'outline'|'manage'>('outline');
  const [manageView, setManageView] = useState<'graph'|'grant'|'recycle'>('graph');
  const [graphMounted, setGraphMounted] = useState(false);
  const openTool = (view: typeof manageView) => {if(view==='graph')setGraphMounted(true);setActivity('manage');setManageView(view);treePane.setVisible(true);setDocPanel(view==='recycle'?'recycle':'doc');if(view==='recycle')void loadRecycle();};
  const officeHandle=useRef<{close:()=>Promise<boolean>}|null>(null);
  const [fileEditingId,setFileEditingId]=useState<string|null>(null);
  const [officeRevision,setOfficeRevision]=useState(0);
  const [diagramEditingId, setDiagramEditingId] = useState<string | null>(null);
  const saveTimers = useRef(new WeakMap<KnowledgeDraft, number>());
  const recoveryTimers = useRef(new WeakMap<KnowledgeDraft, number>());
  const markdownFlush = useRef(new WeakMap<KnowledgeDraft, () => boolean>());
  const flushActive = useRef<() => void>(() => undefined);
  const openDraft = useRef<() => void>(() => undefined);
  const canSaveDocument = useRef(false);
  const [folderMenu, setFolderMenu] = useState<string | null>(null);
  const [confirm, setConfirm] = useState<"discard" | "latest" | "reload-original" | null>(null);
  /** v1.4：notice 条的动作按钮只由模型决定；close 或动作完成后清除，不在组件里另造一套状态源。 */
  const [noticeAction, setNoticeAction] = useState<ReaderNoticeAction | null>(null);
  /** v1.4：所选文件已不存在时只给刷新入口，不跳转、不清草稿。 */
  const [selectionGone, setSelectionGone] = useState(false);
  /** CR-068 K02：区分源失效／索引身份／文件缺失；只有 missing 才显示「刷新目录」出路。 */
  const [noteErrorKind, setNoteErrorKind] = useState<ReaderFailureKind | null>(null);
  /** 定位失败时目录可能已经丢弃该节点，仍用最后确认的稳定 ID 与路径说明身份。 */
  const lastSelected = useRef<FailureTarget | null>(null);
  const pendingEdit = useRef<string | null>(null);
  const [namePrompt, setNamePrompt] = useState<{ title: string; label: string; value: string; error: string; run: (value: string) => Promise<string> } | null>(null);
  const [diagramParent, setDiagramParent] = useState<string | null>(null);
  const [diagramReload, setDiagramReload] = useState(0);
  const diagramCreateBusy = useRef(false);
  /** CR-097：图片查看器（缩放／平移／同目录多图）；打开前不写任何原件。 */
  const [zoomView, setZoomView] = useState<{ items: ZoomItem[]; index: number; origin: HTMLElement | null } | null>(null);
  const [imageError, setImageError] = useState(false);
  /** CR-084：PDF／Office 只读预览的当前页与总页数；只在真实预览就绪后出现。 */
  const [previewNav, setPreviewNav] = useState<PreviewNavigation | null>(null);
  const [previewPage, setPreviewPage] = useState<{ page: number; fraction?: number; itemId?: string; sequence?: number; focus?: boolean } | undefined>(undefined);
  const previewJumpSequence = useRef(0);
  const outlineNavigation = useMemo(() => documentNavigation(previewNav), [previewNav]);
  /** CR-088：双链索引状态；链接只用于阅读导航，不扩大 AI 可读范围。 */
  const [outLinks, setOutLinks] = useState<OutLink[]>([]);
  const [referenceTarget, setReferenceTarget] = useState<{ sourceId: string; targetId: string; heading?: string | null; snippet: string } | null>(null);
  const [entitySourceTarget, setEntitySourceTarget] = useState<{ noteId: string; path: string; evidence: EntityEvidence } | null>(null);
  const [linkCandidates, setLinkCandidates] = useState<{ items: LinkCandidate[]; heading: string | null; source: string; intent: number } | null>(null);
  const [linkNotice, setLinkNotice] = useState('');
  const linkIntent = useRef(0);
  const stagedLinkFile = useRef<{ nodeId: string; file: KnowledgeFileData; revision?: string } | null>(null);
  const [linkAnchor, setLinkAnchor] = useState<{ noteId: string; heading: string; intent: number } | null>(null);
  const linkSelect = useRef<(key: string, heading: string | null) => void>(() => undefined);
  const cancelLinkNavigation = useCallback(() => {
    linkIntent.current++; stagedLinkFile.current = null; setLinkAnchor(null); setLinkCandidates(null);
  }, []);
  /** refreshParent 在下方才定义，用 ref 承接避免前置引用。 */
  const refreshParentRef = useRef<(uri: string) => void>(() => undefined);
  const mounted = useRef(false);
  const visibleRef = useRef(visible); visibleRef.current = visible;
  const requestSeq = useRef(0);
  const treeSeq = useRef(0);
  const scanBusy = useRef(false);
  const uploadBusy = useRef(false);
  const exportBusy = useRef(false);
  const mainRef = useRef<HTMLDivElement | null>(null);
  const workspaceRef = useRef<HTMLDivElement | null>(null);
  const treeRef = useRef<HTMLElement | null>(null);
  const tocRef = useRef<HTMLElement | null>(null);
  const inlineWidth = (element: HTMLElement | null) => element && !element.hidden && !element.classList.contains("pane-overlay") ? element.offsetWidth : 0;
  // Give the tree first claim; only TOC reserves the measured inline tree width.
  // Mutual neighbour reserves oscillate when both panes approach their minimums.
  const treePane = usePaneWidth(`knowledge:${libId}`, "tree", { default: 260, min: 180, max: 480, side: "left", containerRef: workspaceRef, reserve: 0, minCenter: 320, disabled: !visible });
  const tocPane = usePaneWidth(`knowledge:${libId}`, "toc", { default: 220, min: 160, max: 360, side: "right", containerRef: workspaceRef, reserve: () => inlineWidth(treeRef.current), minCenter: 320, disabled: !visible });
  const compactPanes = () => (workspaceRef.current?.clientWidth ?? Infinity) <= 760;
  const menuRef = useRef<HTMLDivElement | null>(null);
  const menuTrigger = useRef<HTMLButtonElement | null>(null);
  const refresh = useCallback(() => { if (mounted.current) setRevision(value => value + 1); }, []);
  const current = session.current;
  useEffect(() => { setPreviewPage(undefined); setPreviewNav(null); }, [current]);
  const draft = current ? session.drafts.get(current) : undefined;
  const data = current ? getKnowledgeFile(session, draft?.noteId ?? current) : undefined;
  const info = data?.info;
  const previewOutlineLabel = /\.pdf$/i.test(info?.relativeUri ?? "") ? "PDF书签" : /\.(pptx?|pps|pot)$/i.test(info?.relativeUri ?? "") ? "幻灯片目录" : /\.xlsx?$/i.test(info?.relativeUri ?? "") ? "工作表" : "章节目录";
  const diagramDraft = current ? session.diagramDrafts.get(current) : undefined;
  const selected = current ? knownEntries.current.get(draft?.noteId ?? current) ?? null : null;
  const selectedRevision = (selected as (NoteNode & { sourceRevision?: string }) | null)?.sourceRevision;
  const title = draft?.title || info?.title || selected?.title || session.selectedFolder || "知识工作区";
  const uri = info?.relativeUri ?? selected?.relativeUri;
  const type = fileType(uri ?? (draft ? markdownName(draft.title) : ""));
  const body = draft?.body ?? data?.text;
  const imageSources = useMemo(() => new Map<string, Promise<string>>(), [libId, info?.noteId, info?.hash, searchEpoch]);
  const resolveMarkdownImage = useCallback(async (source: string) => {
    if (!info?.noteId || !source || /^(?:[a-z][a-z\d+.-]*:|[\\/])/i.test(source)) throw new Error('图片来源受限');
    let pending = imageSources.get(source);
    if (!pending) {
      if (imageSources.size >= 16) throw new Error('正文图片超过16种来源预算');
      pending = api.invoke<KnowledgeFileData>('kb_preview_image', { libraryId: libId, noteId: info.noteId, source }).then(resolved => safeImageSource(resolved.info, resolved.base64));
      imageSources.set(source, pending);
    }
    return pending;
  }, [libId, info?.noteId, imageSources]);
  const md = (draft && draft.kind !== "html") || (!!info && info.kind === "markdown" && isMarkdown(info.relativeUri) && typeof body === "string");
  const paged = !!info && isPagedDocument(info);
  const richDocument = !!draft || (!!info && (info.kind === 'markdown' || info.kind === 'html') && typeof body === 'string');
  useLayoutEffect(() => { setDiagramEditingId(null);setFileEditingId(null); }, [current]);
  useEffect(() => { if (activity === 'manage' && manageView === 'graph') setGraphMounted(true); }, [activity, manageView]);
  useEffect(() => { setPreviewNav(null); setPreviewPage(undefined); }, [info?.noteId, info?.relativeUri]);
  useEffect(() => { setOutLinks([]); setLinkCandidates(null); }, [info?.noteId]);
  useEffect(() => {
    if (!md || !info?.noteId || !visible) return;
    let alive = true;
    const load = async () => {
      try {
        const outgoing = await linksApi.kbLinksOutgoing(libId, info.noteId);
        if (!alive) return;
        setOutLinks(outgoing);
      } catch { if (alive) { setOutLinks([]); } }
    };
    void load();
    return () => { alive = false; };
  }, [md, info?.noteId, info?.hash, libId, visible, searchEpoch]);

  const openDocumentLink = useCallback((link: DocumentLink) => {
    if (!visibleRef.current || !session.current || !info?.relativeUri) return;
    const source = session.current, intent = ++linkIntent.current;
    setLinkAnchor(null); setLinkCandidates(null); setLinkNotice('');
    const valid = () => mounted.current && visibleRef.current && session.current === source && linkIntent.current === intent;
    const fail = (error: unknown) => { if (valid()) setLinkNotice(`链接未打开：${errorText(error)}。来源文档与滚动位置保留。`); };
    void (async () => {
      let targetPath = link.targetPath, targetNoteId = link.targetNoteId, heading = link.heading;
      if (link.syntax === 'markdown') {
        const parsed = resolveRelativeDocumentLink(link.name, info.relativeUri);
        heading = parsed.heading;
        if (!parsed.path) {
          if (heading) setLinkAnchor({ noteId: source, heading, intent });
          return;
        }
        const handle = directoryHandle.current;
        if (!handle) throw new Error('文件目录尚未就绪，请重试');
        const entry = await handle.resolveFile(parsed.path, valid);
        if (!valid()) return;
        if (!entry) throw new Error(`目标文件不存在：${parsed.path}`);
        targetPath = entry.relativeUri; targetNoteId = entry.noteId;
      } else if (link.state !== 'resolved' || !targetPath || !targetNoteId) {
        // Preserve wiki precedence. A late/empty outgoing index must not trigger creation.
        if (!isLibraryDocumentPath(link.name)) throw new Error('双链路径受限');
        const resolution = await linksApi.kbLinksResolve(libId, link.name, info.relativeUri);
        if (!valid()) return;
        if (resolution.state === 'ambiguous') {
          if (!resolution.candidates.length) throw new Error('同名候选暂不可用，请补充完整路径');
          setLinkCandidates({ items: resolution.candidates, heading, source, intent }); return;
        }
        if (resolution.state === 'unresolved') {
          if (!canSaveDocument.current) throw new Error('目标不存在，当前知识库不可新建');
          const base = parentOf(info.relativeUri), parts = link.name.split('/');
          const name = markdownName(parts.pop()!), parent = [base, ...parts].filter(Boolean).join('/');
          if (!isLibraryDocumentPath([parent, name].filter(Boolean).join('/'))) throw new Error('新建路径受限');
          if (!window.confirm(`目标《${link.name}》还不存在，现在按该路径新建吗？`)) return;
          if (!valid()) return;
          const node = await api.kbCreateMarkdown(libId, parent, name, '');
          if (!valid()) return;
          await directoryHandle.current?.refresh(parent);
          if (!valid()) return;
          targetPath = node.relativeUri; targetNoteId = node.noteId;
        } else { targetPath = resolution.targetPath ?? null; targetNoteId = resolution.targetNoteId ?? null; }
      }
      if (!targetPath || !targetNoteId || !isLibraryDocumentPath(targetPath)) throw new Error('链接目标身份或路径无效');
      const verifiedEntry = await directoryHandle.current?.resolveFile(targetPath, valid);
      if (!valid()) return;
      if (!verifiedEntry) throw new Error(`目标文件不存在或目录不可用：${targetPath}`);
      targetNoteId = verifiedEntry.noteId;
      if (targetNoteId === source) {
        if (heading) setLinkAnchor({ noteId: source, heading, intent });
        return;
      }
      const metadata = await api.kbFileInfo(libId, targetNoteId);
      if (!valid()) return;
      const node: KnownNode = { noteId: targetNoteId, relativeUri: targetPath, title: metadata.title, isDir: false, children: [], external: true };
      checkFileIdentity(metadata, node);
      // Pre-read small/editable text before touching the selected identity. Failure leaves A mounted.
      let prepared: KnowledgeFileData = { info: metadata };
      if (!session.drafts.has(targetNoteId) && readableKind(metadata) && !(['markdown', 'text'].includes(metadata.kind) && metadata.sizeBytes > DIRECT_TEXT_LIMIT && !metadata.editable)) {
        const cached = getKnowledgeFile(session, targetNoteId);
        if (cached?.info.relativeUri === targetPath && metadata.hash && cached.info.hash === metadata.hash && (typeof cached.text === 'string' || !!cached.base64)) prepared = cached;
        else {
          if (!canAdmitKnowledgeFile(session, targetNoteId, Math.max(1024, Math.ceil(metadata.sizeBytes * 11 / 4)))) throw new Error(CACHE_PRESSURE_NOTICE);
          prepared = await api.kbReadFile(libId, targetNoteId);
        }
        if (!valid()) return;
        checkFileIdentity(prepared.info, node);
        if (prepared.info.kind !== metadata.kind) throw new Error('读取期间目标文件类型已变化，请重试');
        if (['markdown', 'text', 'html', 'diagram'].includes(prepared.info.kind) && typeof prepared.text !== 'string') throw new Error('目标正文未返回');
        if (prepared.info.kind === 'image') safeImageSource(prepared.info, prepared.base64);
      }
      if (!valid()) return;
      if (!session.drafts.has(targetNoteId)) {
        const weight = 1024 + 2 * (prepared.info.title.length + prepared.info.relativeUri.length + prepared.info.noteId.length + (prepared.text?.length ?? 0) + (prepared.base64?.length ?? 0));
        if (!canAdmitKnowledgeFile(session, targetNoteId, weight)) throw new Error(CACHE_PRESSURE_NOTICE);
      }
      node.sourceRevision = verifiedEntry.sourceRevision;
      knownEntries.current.set(targetNoteId, node);
      if (!session.drafts.has(targetNoteId)) stagedLinkFile.current = { nodeId: targetNoteId, file: prepared, revision: verifiedEntry.sourceRevision };
      linkSelect.current(targetNoteId, heading);
    })().catch(fail);
  }, [libId, info?.relativeUri, info?.noteId, session]);
  const ownerDisabled = library !== null && !library.enabled;
  const canWriteDiagram = library?.enabled === true && library.sourceKind === "managed-directory";
  canSaveDocument.current = !ownerDisabled && library?.enabled === true;
  useLayoutEffect(() => { if (!visible) flushActive.current(); }, [visible]);
  useLayoutEffect(() => () => flushActive.current(), []);
  useLayoutEffect(() => { if (docPanel !== 'doc') flushActive.current(); }, [docPanel]);


  useEffect(() => {
    mounted.current = true;
    return () => { mounted.current = false; requestSeq.current += 1; treeSeq.current += 1; };
  }, []);

  // R02: the mounted document reports its conservative DOM retention to the shared ledger.
  const reportRetention = useCallback((info: { blocks: number; nodes: number; htmlChars: number } | null) => {
    const previousPressure = session.cachePressure;
    recordKnowledgeDocumentRetention(session, current ?? 'empty', info);
    // The ledger is updated on every batch; only a pressure change needs a full re-render.
    if (session.cachePressure !== previousPressure) refresh();
  }, [session, current, refresh]);

  const loadFile = useCallback(async (node: NoteNode, knownMeta?: KnowledgeFileInfo) => {
    const staged = stagedLinkFile.current;
    if (staged?.nodeId === node.noteId && session.current === node.noteId) {
      stagedLinkFile.current = null;
      if (!cacheKnowledgeFile(session, node.noteId, staged.file, staged.revision ?? null)) {
        setNoteError(CACHE_PRESSURE_NOTICE); setNoteErrorKind('other'); setNoteLoading(false); refresh(); return;
      }
      lastSelected.current = { noteId: node.noteId, relativeUri: node.relativeUri, title: node.title };
      setNoteError(null); setNoteErrorKind(null); setSelectionGone(false); setNoteLoading(false); refresh();
      return;
    }
    const knownRev = (node as KnownNode).sourceRevision ?? session.directory.entries.get(node.noteId)?.sourceRevision;
    const cached = getKnowledgeFile(session, node.noteId);
    if (!knownMeta && cached && knownRev && session.fileRevisions.get(node.noteId) === knownRev) {
      lastSelected.current = { noteId: node.noteId, relativeUri: node.relativeUri, title: node.title };
      setNoteError(null); setNoteErrorKind(null); setSelectionGone(false); setNoteLoading(false);
      refresh();
      return;
    }
    if (!openingAction.current.pending || openingAction.current.noteId !== node.noteId) openingAction.current = { noteId: node.noteId, startedAt: performance.now(), pending: true };
    openingAction.current.pending = false;
    if (!visibleRef.current) return;
    const seq = ++requestSeq.current;
    lastSelected.current = { noteId: node.noteId, relativeUri: node.relativeUri, title: node.title };
    setNoteError(null); setNoteErrorKind(null); setNoteLoading(true); setSelectionGone(false);
    try {
      const retryBusy=async<T,>(read:()=>Promise<T>):Promise<T>=>{for(let retry=0;;retry++){try{return await read();}catch(error){if(retry>=4||!String(error).includes('BUSY_RETRY')||seq!==requestSeq.current)throw error;await new Promise(resolve=>setTimeout(resolve,100*(retry+1)));}}};
      const dirEntry = session.directory.entries.get(node.noteId);
      const fastKind = !knownMeta && dirEntry && typeof dirEntry.sizeBytes === 'number'
        ? directReadKind(node.relativeUri || dirEntry.relativeUri, dirEntry.sizeBytes)
        : null;
      let result: KnowledgeFileData;
      if (fastKind && dirEntry && typeof dirEntry.sizeBytes === 'number') {
        const estimated = Math.max(1024, Math.ceil(dirEntry.sizeBytes * 11 / 4));
        if (!canAdmitKnowledgeFile(session, node.noteId, estimated)) {
          session.cachePressure = true;
          session.notice = CACHE_PRESSURE_NOTICE;
          setNoticeAction(null);
          throw new Error('CACHE_BUDGET: 阅读缓存预算不足，未载入新的正文');
        }
        result = await retryBusy(() => api.kbReadFile(libId, node.noteId));
        if (seq !== requestSeq.current || !mounted.current || !visibleRef.current) return;
        checkFileIdentity(result.info, node);
        if (["markdown", "text"].includes(result.info.kind) && result.info.sizeBytes <= DIRECT_TEXT_LIMIT && typeof result.text !== "string") {
          throw new Error("接口未返回文本正文，不使用空字符串替代");
        }
        if (result.info.kind === "image") safeImageSource(result.info, result.base64);
      } else {
        const metadata = knownMeta ?? await retryBusy(()=>api.kbFileInfo(libId, node.noteId));
        if (seq !== requestSeq.current || !mounted.current || !visibleRef.current) return;
        checkFileIdentity(metadata, node);
        result = { info: metadata };
        if (readableKind(metadata) && !(['markdown', 'text'].includes(metadata.kind) && metadata.sizeBytes > 1024 * 1024 && !metadata.editable)) {
          // Conservative: base64/JS retention can be ~8/3 of raw bytes; 2.75x avoids admitting a file
          // only to have its real weight evicted immediately after reading.
          const estimated = Math.max(1024, Math.ceil(metadata.sizeBytes * 11 / 4));
          if (!canAdmitKnowledgeFile(session, node.noteId, estimated)) {
            session.cachePressure = true;
            session.notice = CACHE_PRESSURE_NOTICE;
            setNoticeAction(null);
            throw new Error('CACHE_BUDGET: 阅读缓存预算不足，未载入新的正文');
          }
          result = await retryBusy(()=>api.kbReadFile(libId, node.noteId));
          if (seq !== requestSeq.current || !mounted.current || !visibleRef.current) return;
          checkFileIdentity(result.info, node);
          if (result.info.kind !== metadata.kind || !readableKind(result.info)) throw new Error("读取期间文件类型已改变，请重试");
          if (["markdown", "text"].includes(result.info.kind) && typeof result.text !== "string") throw new Error("接口未返回文本正文，不使用空字符串替代");
          if (result.info.kind === "image") safeImageSource(result.info, result.base64);
        }
      }
      if (seq !== requestSeq.current || !mounted.current || !visibleRef.current) return;
      cacheKnowledgeFile(session, node.noteId, result, knownRev ?? null);
      if (result.info.kind === "diagram" && !session.diagramDrafts.has(node.noteId)) setDiagramReload(value => value + 1);
      // Non-Markdown text preview also keeps a DOM estimate; MarkdownContent reports a finer one.
      if (result.info.kind === "text" && typeof result.text === "string") recordKnowledgeDocumentRetention(session, node.noteId, { blocks: 1, nodes: 2, htmlChars: result.text.length });
      refresh();
    } catch (error) {
      if (seq === requestSeq.current && mounted.current && visibleRef.current) {
        const failure = classifyReaderFailure(error);
        setNoteErrorKind(failure.kind);
        setSelectionGone(failure.kind === "missing");
        setNoteError(failureText(failure, lastSelected.current));
      }
    } finally {
      if (seq === requestSeq.current && mounted.current && visibleRef.current) setNoteLoading(false);
    }
  }, [libId, refresh, session]);

  const acceptEntries = useCallback((parentId: string, entries: KnowledgeEntry[], complete: boolean) => {
    const parentUri = parentId ? session.directory.entries.get(parentId)?.relativeUri ?? '' : '';
    const keep = new Set<string>();
    for (const id of session.diagramDrafts.keys()) keep.add(id);
    for (const item of session.drafts.values()) { keep.add(item.key); if (item.noteId) keep.add(item.noteId); }
    const updates = entries.map(entry => ({ noteId: entry.noteId, title: entry.title, relativeUri: entry.relativeUri, isDir: entry.isDir, children: [], sourceRevision: entry.sourceRevision } as KnownNode));
    reconcileKnownEntries(knownEntries.current, { parentUri, entries: updates, complete }, {
      keep, reachable: reachableNoteIds(session.directory.entries.values()), rootComplete: parentId === '' && complete,
    });
    // A draft learns the source revision only after the directory reports it. Never overwrite a
    // revision the reappearance check is already comparing.
    for (const entry of updates) {
      const revision = entry.sourceRevision ?? null;
      for (const item of session.drafts.values()) if (item.noteId === entry.noteId && item.sourceRevision == null) item.sourceRevision = revision;
    }
    setTree([...knownEntries.current.values()]); setTreeError(null);
    if (!session.current) session.current = initialNoteId || entries.find(entry => !entry.isDir)?.noteId || null;
    refresh();
  }, [initialNoteId, session, refresh]);
  const loadTree = useCallback(async () => {
    await directoryHandle.current?.refresh(session.selectedFolder);
  }, [session]);
  /**
   * v1.4 selection-gone：复用 PagedKnowledgeTree 的 refreshTree（refresh 句柄）与既有目录页状态，
   * 不另建目录状态源；刷新后仍定位不到就继续提示，找到就正常载入，不跳其它文件、不清草稿。
   */
  const refreshDirectory = async () => {
    setSelectionGone(false);
    setNoteErrorKind(null);
    if (query.trim()) {
      // 检索态下文件树未挂载，没有可调用的刷新句柄；先回到目录树再刷新。
      setQuery("");
      await new Promise<void>(resolve => { window.setTimeout(resolve, 0); });
    }
    await loadTree();
    try { await api.kbAutoCheck(libId); } catch (error) { session.notice = `目录已刷新，后台自动核对未提交：${errorText(error)}`; }
    const id = current ? session.drafts.get(current)?.noteId ?? current : null;
    const node = id ? rememberListed(id) : null;
    if (node && !node.isDir) { setNoteError(null); void loadFile(node); return; }
    // 刷新后仍不在已加载页里，不能当成缺失。子目录文件要先按稳定 ID 向后端解析。
    if (id) { void resolveUnlisted(id); return; }
    refresh();
  };
  // UI-CR055-FEAT009-v1.3：原件传输任务按「库 + 当前文件」作用域登记，切库/切文件即停止轮询与计时器。
  const transfer = useKnowledgeTransfer({
    libraryId: libId,
    visible,
    scopeKey: `${libId}:${current ?? ""}`,
    disabled: ownerDisabled,
    onImported: () => { void loadTree(); },
  });
  const exportTarget = draft?.noteId ?? selected?.noteId ?? info?.noteId ?? null;
  const largeExport = (info?.sizeBytes ?? 0) >= TRANSFER_LARGE_FILE;
  const exportOriginal = () => {
    if (!exportTarget) return;
    // 大文件走带进度、可取消的传输任务；小文件沿用保存对话框直接写出。
    if (largeExport) void transfer.startExport(exportTarget);
    else void exportFile();
  };
  useEffect(() => {
    session.visible = visible;
    if (!visible) { linkIntent.current++; stagedLinkFile.current = null; setLinkAnchor(null); setLinkCandidates(null); }
    if (!visible) clearKnowledgeDocumentRetention(session);
    trimKnowledgeCache(session);
    if (!visible) { requestSeq.current += 1; setNoteLoading(false); setFolderMenu(null); setConfirm(null); return; }
    let alive = true;
    api.kbList().then(rows => { if (alive && mounted.current && visibleRef.current) { setLibraries(rows); const current = rows.find(item => item.id === libId) ?? null; setLibrary(current); } }).catch(error => { if (alive && mounted.current && visibleRef.current) { session.notice = '知识库元信息加载失败：' + errorText(error); refresh(); } });
    // CR-165：进入知识库空闲 550ms 后在后台静默预取图谱数据并预热按需子包，点击「知识卡片」或「编辑」瞬显。
    const idleTimer = window.setTimeout(() => {
      if (!alive || !mounted.current || !visibleRef.current) return;
      prefetchCardGraph(libId);
      void import('./CardGraph').catch(() => {});
      void import('./MarkdownInlineEditor').catch(() => {});
    }, 550);
    // 深链只带回稳定 ID。不要在这里抢先判缺失；阅读效果负责向后端解析并载入。
    if (!session.current && initialNoteId) { session.current = initialNoteId; refresh(); }
    return () => { alive = false; window.clearTimeout(idleTimer); session.visible = false; trimKnowledgeCache(session); treeSeq.current += 1; requestSeq.current += 1; };
  }, [libId, visible, initialNoteId, refresh, session]);

  /**
   * 目录树用分页 id 索引，阅读用稳定 noteId。文件已出现在已加载目录页时，不能因为
   * knownEntries 还没对上 noteId 就当成文件不存在。
   */
  const rememberListed = useCallback((id: string): KnownNode | null => {
    const existing = knownEntries.current.get(id);
    if (existing) return existing;
    for (const entry of session.directory.entries.values()) {
      if (entry.noteId !== id || entry.isDir) continue;
      const recovered: KnownNode = { noteId: entry.noteId, title: entry.title, relativeUri: entry.relativeUri, isDir: false, children: [], sourceRevision: entry.sourceRevision };
      knownEntries.current.set(id, recovered);
      return recovered;
    }
    return null;
  }, [session]);

  /**
   * 已加载目录页没有这个稳定 ID，不等于文件不存在。子目录页还没展开时，
   * 先向后端解析；只有后端确认缺失才显示「不存在」，并带上后端说明。
   */
  const resolveUnlisted = useCallback(async (noteId: string) => {
    const listed = rememberListed(noteId);
    if (listed && !listed.isDir) {
      lastSelected.current = { noteId: listed.noteId, relativeUri: listed.relativeUri, title: listed.title };
      await loadFile(listed);
      return;
    }
    const seq = ++requestSeq.current;
    if (!lastSelected.current || lastSelected.current.noteId !== noteId) lastSelected.current = { noteId };
    setNoteError(null); setNoteErrorKind(null); setSelectionGone(false); setNoteLoading(true);
    try {
      const metadata = await api.kbFileInfo(libId, noteId);
      if (seq !== requestSeq.current || !mounted.current || !visibleRef.current) return;
      if (session.current && session.current !== noteId && session.current !== metadata.noteId) return;
      const node: KnownNode = { noteId: metadata.noteId, title: metadata.title, relativeUri: metadata.relativeUri, isDir: false, children: [], external: true };
      knownEntries.current.set(metadata.noteId, node);
      lastSelected.current = { noteId: metadata.noteId, title: metadata.title, relativeUri: metadata.relativeUri };
      session.current = metadata.noteId;
      setTree([...knownEntries.current.values()]);
      await loadFile(node, metadata);
    } catch (error) {
      if (seq !== requestSeq.current || !mounted.current || !visibleRef.current) return;
      const failure = classifyReaderFailure(error);
      setNoteLoading(false);
      if (unlistedSelectionAction({ listed: false, backendConfirmedMissing: failure.kind === "missing" }) === "missing") {
        setSelectionGone(true); setNoteErrorKind("missing");
        setNoteError(failureText(failure, lastSelected.current));
        setNoticeAction(null);
        return;
      }
      setSelectionGone(false);
      setNoteErrorKind(failure.kind);
      setNoteError(failureText(failure, lastSelected.current));
    }
  }, [libId, loadFile, rememberListed, session]);

  // R03: a changed directory revision invalidates a clean body; a dirty draft is kept with an
  // explicit notice instead of being silently replaced or saved over the new original.
  useEffect(() => {
    if (!visible || !current) return;
    if (session.diagramDrafts.has(current)) { setNoteLoading(false); return; }
    const activeDraft = session.drafts.get(current);
    const action = sourceRevisionDecision(activeDraft, selectedRevision);
    const node = rememberListed(activeDraft?.noteId ?? current);
    if (action === 'drop-clean-draft' && activeDraft && !activeDraft.saving) {
      const noteId = activeDraft.noteId ?? current;
      session.drafts.delete(current); session.notice = "原件已在外部变化；未保存修改的草稿已释放，正在重新读取原件。"; setNoticeAction(null);
      const fresh = knownEntries.current.get(noteId) ?? node;
      if (fresh && !fresh.isDir) void loadFile(fresh);
      refresh();
      return () => { requestSeq.current += 1; };
    }
    if (action === 'warn-dirty' && activeDraft && !activeDraft.saving) {
      // v1.4：dirty 草稿绝不被静默替换，提示条给出「放弃草稿并重新读取」，必须二次确认才释放。
      const change = externalChangeNotice(activeDraft, selectedRevision);
      activeDraft.sourceRevision = selectedRevision ?? null;
      session.notice = change?.text ?? "原件已在外部变化，当前未保存草稿保留；保存时会提示版本冲突。";
      setNoticeAction(change?.action ?? null);
      setSelectionGone(false);
      refresh();
      return () => { requestSeq.current += 1; };
    }
    if (activeDraft?.noteId && !session.files.has(activeDraft.noteId)) {
      const seq = ++requestSeq.current;
      void api.kbReadFile(libId, activeDraft.noteId).then(result => {
        if (seq !== requestSeq.current || !mounted.current) return;
        if (result.info.noteId !== activeDraft.noteId || result.info.relativeUri !== activeDraft.relativeUri || result.info.kind !== activeDraft.kind || typeof result.text !== 'string') throw new Error('恢复草稿的原件身份不一致');
        cacheKnowledgeFile(session, activeDraft.noteId!, result);
        if (result.info.hash !== activeDraft.expectedHash) {
          activeDraft.conflict = true; activeDraft.latest = result; activeDraft.error = '原件版本已变化，已保留恢复草稿，未自动覆盖。';
        }
        setNoteLoading(false); refresh();
      }).catch(error => { if (seq !== requestSeq.current || !mounted.current) return; activeDraft.error = `原件校验失败：${errorText(error)}。恢复草稿保留。`; setNoteLoading(false); refresh(); });
    }
    if (session.drafts.has(current)) { setNoteLoading(false); return () => { requestSeq.current += 1; }; }
    // 根目录先载入时，子目录里的文件还不在已加载页。不能因此空说明报「不存在」。
    const decision = unlistedSelectionAction({ listed: !!(node && !node.isDir), backendConfirmedMissing: false });
    if (decision === "load" && node) void loadFile(node);
    else if (decision === "resolve") void resolveUnlisted(activeDraft?.noteId ?? current);
    return () => { requestSeq.current += 1; };
  }, [current, visible, loadFile, tree === null, treeError, directorySourceError, selectedRevision, session, refresh, rememberListed, resolveUnlisted]);

  useLayoutEffect(() => {
    if (mainRef.current) mainRef.current.scrollTop = current ? session.scroll.get(current) ?? 0 : 0;
    setZoomView(null); setImageError(false); setConfirm(null);
  }, [current, session]);

  useEffect(() => {
    let alive = true, started = false;
    const requestId = crypto.randomUUID();
    setHits(null); setCoverage(null); setSearchError(null); setSearching(false);
    if (!query.trim() || !visible) return;
    setSearching(true);
    const timer = window.setTimeout(() => {
      started = true;
      performanceApi.searchIndexed(libId, query.trim(), requestId).then(result => {
        if (!alive) return;
        setCoverage(result); setHits(result.hits.filter(hit => hit.libraryId === libId));
      }).catch(error => { if (alive) setSearchError(errorText(error)); }).finally(() => { if (alive) setSearching(false); });
    }, 300);
    return () => { alive = false; window.clearTimeout(timer); if (started) void performanceApi.cancelSearch(libId, requestId).catch(() => {}); };
  }, [libId, query, visible, searchEpoch]);

  useEffect(() => {
    if (folderMenu === null || !visible) return;
    const outside = (event: PointerEvent) => { if (!menuRef.current?.contains(event.target as Node)) setFolderMenu(null); };
    document.addEventListener("pointerdown", outside);
    menuRef.current?.querySelector<HTMLButtonElement>("[role=menuitem]")?.focus();
    return () => document.removeEventListener("pointerdown", outside);
  }, [folderMenu, visible]);

  const select = (key: string, officeSaved=false, onSelected?: () => void) => {
    linkIntent.current++; setLinkAnchor(null); setLinkCandidates(null); setLinkNotice('');
    if (stagedLinkFile.current?.nodeId !== key) stagedLinkFile.current = null;
    if (!officeSaved && key !== session.current) openingAction.current = { noteId: key, startedAt: performance.now(), pending: true };
    if(key!==session.current&&!officeSaved&&officeHandle.current){
      if (fileEditingId === session.current) {
        const intent = linkIntent.current, source = session.current;
        void officeHandle.current.close().then(ok => {
          if (ok && mounted.current && visibleRef.current && session.current === source && linkIntent.current === intent) select(key, true, onSelected);
        }).catch(error => { if (linkIntent.current === intent && mounted.current) setLinkNotice(errorText(error)); });
        return;
      }
      const closingHandle = officeHandle.current;
      officeHandle.current = null;
      void closingHandle.close().catch(() => {});
    }
    setActivity('outline'); setDocPanel('doc');
    setEntitySourceTarget(null);
    onSelected?.();
    if (key === session.current) {
      setFolderMenu(null);
      if (treePane.overlay) treePane.setVisible(false);
      if (tocPane.overlay) tocPane.setVisible(false);
      // 自动选中后若被误判缺失，再点同一行要重新打开，不能因为 current 没变就直接返回。
      if (noteError || selectionGone) {
        const id = session.drafts.get(key)?.noteId ?? key;
        const again = rememberListed(id);
        if (again && !again.isDir) {
          lastSelected.current = { noteId: again.noteId, relativeUri: again.relativeUri, title: again.title };
          setNoteError(null); setNoteErrorKind(null); setSelectionGone(false); setNoteLoading(true);
          void loadFile(again);
        } else void resolveUnlisted(id);
      }
      return;
    }
    flushActive.current();
    if (mainRef.current && current) session.scroll.set(current, mainRef.current.scrollTop);
    const targetRev = knownEntries.current.get(key)?.sourceRevision ?? session.directory.entries.get(key)?.sourceRevision;
    const hitCleanCache = !!(targetRev && getKnowledgeFile(session, key) && session.fileRevisions.get(key) === targetRev);
    requestSeq.current += 1; setNoteError(null); setNoteErrorKind(null); setToc([]); setNoteLoading(!session.drafts.has(key) && !hitCleanCache); setSelectionGone(false);
    clearKnowledgeDocumentRetention(session);
    session.current = key; trimKnowledgeCache(session);
    const node = findNode(tree ?? [], session.drafts.get(key)?.noteId ?? key) ?? rememberListed(session.drafts.get(key)?.noteId ?? key);
    if (node) { lastSelected.current = { noteId: node.noteId, relativeUri: node.relativeUri, title: node.title }; session.selectedFolder = parentOf(node.relativeUri); expandParents(session, tree ?? [], node.noteId); }
    if (treePane.overlay) treePane.setVisible(false);
    if (tocPane.overlay) tocPane.setVisible(false);
    setFolderMenu(null); refresh();
  };
  linkSelect.current = (key, heading) => {
    setQuery('');
    select(key, false, () => { if (heading) setLinkAnchor({ noteId: key, heading, intent: linkIntent.current }); });
  };
  useEffect(() => {
    if (!linkAnchor || !visible || current !== linkAnchor.noteId || linkIntent.current !== linkAnchor.intent || noteLoading || info?.noteId !== current) return;
    const container = mainRef.current;
    if (!container) return;
    let frame = 0, done = false;
    const locate = () => {
      if (done || !mounted.current || !visibleRef.current || session.current !== linkAnchor.noteId || linkIntent.current !== linkAnchor.intent) return;
      const article = [...container.querySelectorAll<HTMLElement>('.kw-markdown[aria-busy="false"],.ProseMirror[contenteditable="true"]')].find(el => !el.closest('[hidden]'));
      if (!article) return;
      const target = findDocumentAnchor(article, linkAnchor.heading);
      done = true;
      if (!target) { setLinkNotice(`已打开目标文件，但未找到章节：${linkAnchor.heading}。`); setLinkAnchor(null); return; }
      // content-visibility may defer geometry until the target is scrolled into view.
      target.scrollIntoView({ block: 'start' });
      frame = requestAnimationFrame(() => {
        if (session.current === linkAnchor.noteId && linkIntent.current === linkAnchor.intent && target.isConnected) {
          target.scrollIntoView({ block: 'start' });
          const toolbar = article.matches('.ProseMirror') ? container.querySelector<HTMLElement>('.kb-format-bar') : null;
          if (toolbar && !toolbar.closest('[hidden]')) container.scrollTop -= toolbar.getBoundingClientRect().height + 10;
          setLinkAnchor(null);
        } else if (session.current === linkAnchor.noteId && linkIntent.current === linkAnchor.intent) { done = false; locate(); }
      });
    };
    const observer = new MutationObserver(locate);
    observer.observe(container, { childList: true, subtree: true, attributes: true, attributeFilter: ['aria-busy'] });
    locate();
    const timer = window.setTimeout(() => {
      if (!done && session.current === linkAnchor.noteId && linkIntent.current === linkAnchor.intent) { setLinkNotice('目标正文尚未就绪，未能定位章节。'); setLinkAnchor(null); }
    }, 15000);
    return () => { observer.disconnect(); cancelAnimationFrame(frame); clearTimeout(timer); };
  }, [linkAnchor, current, visible, noteLoading, info?.noteId]);
  const openReference = (row: Backlink) => {
    knownEntries.current.set(row.sourceNoteId, { noteId: row.sourceNoteId, title: row.sourceTitle, relativeUri: row.sourcePath, isDir: false, children: [] });
    setReferenceTarget({ sourceId: row.sourceNoteId, targetId: info?.noteId ?? '', heading: row.heading, snippet: row.snippet });
    select(row.sourceNoteId);
  };
  const openGraphSource = (noteId: string, path: string, evidence?: EntityEvidence) => {
    knownEntries.current.set(noteId, { noteId, title: path.split('/').pop() ?? path, relativeUri: path, isDir: false, children: [] });
    select(noteId, false, () => {
      if (evidence) setEntitySourceTarget({ noteId, path, evidence });
    });
  };
  useEffect(() => {
    if (!entitySourceTarget || current !== entitySourceTarget.noteId || activity !== 'outline' || docPanel !== 'doc' || !visible || noteLoading || info?.noteId !== current) return;
    const container = mainRef.current;
    if (!container) return;
    const { noteId, path, evidence } = entitySourceTarget;
    let alive = true, marked: HTMLElement | undefined, frame: number | undefined, timeout: number | undefined;
    const fail = (reason: string) => {
      if (!alive || !mounted.current || session.current !== noteId) return;
      session.notice = `已打开来源文件；未能定位原句：${reason}`;
      refresh();
      setEntitySourceTarget(null);
    };
    const run = async () => {
      // Re-read through the same checked local API: a graph may be opened for some time before the click.
      if (evidence.status === 'stale') return fail('证据来源已过期。');
      if (evidence.noteId !== noteId || evidence.relativeUri !== path || info.relativeUri !== path) return fail('来源文件身份已变化。');
      if (!md || !evidence.quote.trim() || !evidence.sourceHash) return fail('当前文件格式或证据不支持精确定位。');
      const source = await api.kbReadFile(libId, noteId);
      if (!alive) return;
      if (source.info.noteId !== noteId || source.info.relativeUri !== path || typeof source.text !== 'string') return fail('来源身份或正文无法核对。');
      let currentHash = source.info.hash;
      if (evidence.sourceHash.startsWith('sha256:')) {
        const bytes = await crypto.subtle.digest('SHA-256', new TextEncoder().encode(source.text));
        currentHash = 'sha256:' + Array.from(new Uint8Array(bytes), byte => byte.toString(16).padStart(2, '0')).join('');
      }
      if (!alive) return;
      if (currentHash !== evidence.sourceHash) return fail('原件已变化，系统正在自动重建索引；请稍后重试。');
      if (body !== source.text) return fail('当前阅读内容或编辑草稿与证据原件不一致。');
      let target: HTMLElement | undefined;
      const locate = () => {
        if (!alive || !mounted.current || session.current !== noteId) return;
        const article = container.querySelector<HTMLElement>('.ProseMirror[contenteditable=true], .kw-markdown[aria-busy=false]');
        if (!article) {
          frame = window.requestAnimationFrame(locate);
          return;
        }
        if (!target || !article.contains(target)) {
          const quote = evidence.quote;
          const headings = 'h1,h2,h3,h4,h5,h6';
          const blockSelector = `${headings},p,li,blockquote,td,th,pre`;
          const elements = [...article.querySelectorAll<HTMLElement>(blockSelector)].filter(el => !el.closest('[contenteditable=false]'));
          const candidates: { element: HTMLElement; headings: string[] }[] = [];
          const section: { level: number; title: string }[] = [];
          for (const element of elements) {
            const text = element.textContent ?? '';
            if (element.matches(headings)) {
              const level = Number(element.tagName[1]);
              while (section.length && section[section.length - 1].level >= level) section.pop();
              section.push({ level, title: text.trim() });
            }
            if (!text.includes(quote)) continue;
            // A list item or quote and its child paragraph describe the same occurrence.
            if ([...element.querySelectorAll(blockSelector)].some(child => !child.closest('[contenteditable=false]') && (child.textContent ?? '').includes(quote))) continue;
            for (let offset = text.indexOf(quote); offset !== -1; offset = text.indexOf(quote, offset + 1)) candidates.push({ element, headings: section.map(item => item.title) });
          }
          const sameSection = candidates.filter(item => evidence.heading.trim() && item.headings.includes(evidence.heading.trim()));
          const selected = candidates.length === 1 ? candidates[0] : sameSection.length === 1 ? sameSection[0] : undefined;
          if (!selected) return fail(candidates.length > 1 ? '正文中有多处相同原句，无法确认具体位置。' : '当前正文中找不到证据原句。');
          target = selected.element;
        }
        const viewportTop = container.getBoundingClientRect().top + container.clientTop;
        const viewportHeight = container.clientHeight;
        const rect = target.getBoundingClientRect();
        const offset = rect.top - viewportTop;
        // Deferred Markdown layout can expose the paragraph before the scroll extent is available.
        // A scroll request can be clamped to zero; only complete once its target is in the viewport.
        if (viewportHeight > 0 && rect.height > 0 && offset >= -0.5 && offset < viewportHeight - 0.5) {
          marked = target;
          marked.classList.add('kw-reference-target');
          window.clearTimeout(timeout);
          timeout = window.setTimeout(() => setEntitySourceTarget(null), 4200);
          return;
        }
        if (viewportHeight > 0 && rect.height > 0) {
          const scrollTop = container.scrollTop;
          const max = container.scrollHeight - viewportHeight;
          const centered = scrollTop + offset - Math.max(0, viewportHeight - rect.height) / 2;
          const next = Math.min(max, Math.max(0, centered));
          if (Math.abs(next - scrollTop) > 0.5) container.scrollTo({ top: next, behavior: 'instant' });
        }
        frame = window.requestAnimationFrame(locate);
      };
      timeout = window.setTimeout(() => {
        if (frame !== undefined) window.cancelAnimationFrame(frame);
        fail('正文尚未定位到可显示的原句位置。');
      }, 3000);
      frame = window.requestAnimationFrame(locate);
    };
    void run().catch(() => fail('无法核对当前原件。'));
    return () => {
      alive = false;
      if (frame !== undefined) window.cancelAnimationFrame(frame);
      window.clearTimeout(timeout);
      marked?.classList.remove('kw-reference-target');
    };
  }, [entitySourceTarget, current, activity, docPanel, visible, noteLoading, info?.noteId, info?.relativeUri, md, body, libId, refresh, session]);
  useEffect(() => {
    if (!referenceTarget) return;
    if (current !== referenceTarget.sourceId) { setReferenceTarget(null); return; }
    if (noteLoading || info?.noteId !== current) return;
    const container = mainRef.current;
    if (!container) return;
    let marked: HTMLElement | undefined;
    const locate = () => {
      const links = Array.from(container.querySelectorAll<HTMLAnchorElement>('a.kw-link')).filter(link => link.dataset.targetNoteId === referenceTarget.targetId && (link.dataset.heading ?? '') === (referenceTarget.heading ?? ''));
      const normalize = (text: string) => text.replace(/\[\[([^\]]+)\]\]/g, (_, inner: string) => inner.includes('|') ? inner.split('|')[1] : inner.replace('#', ' › ')).replace(/\s+/g, ' ').trim();
      const excerpt = normalize(referenceTarget.snippet);
      const link = links.find(link => { const text = normalize((link.closest('p,li,td,blockquote') ?? link).textContent ?? ''); return !!text && excerpt.includes(text); }) ?? (links.length === 1 ? links[0] : undefined);
      if (!link) return false;
      marked = link.closest<HTMLElement>('p,li,td,blockquote') ?? link;
      marked.classList.add('kw-reference-target');
      marked.scrollIntoView({ block: 'center' });
      return true;
    };
    const observer = new MutationObserver(() => { if (!marked && locate()) observer.disconnect(); });
    if (!locate()) observer.observe(container, { childList: true, subtree: true });
    const timer = window.setTimeout(() => {
      observer.disconnect();
      if (!marked && mounted.current && session.current === referenceTarget.sourceId) {
        session.notice = `已打开引用来源；未能定位原引用，可能已变化。引用片段：${referenceTarget.snippet}`;
        refresh();
      }
      setReferenceTarget(null);
    }, 3000);
    return () => { window.clearTimeout(timer); observer.disconnect(); marked?.classList.remove('kw-reference-target'); };
  }, [referenceTarget, current, info?.noteId, noteLoading, session, refresh]);
  const newMarkdown = (parent: string) => {
    if (ownerDisabled) return;
    const key = nextDraftKey();
    session.drafts.set(key, { editorKey: key, key, kind: "markdown", noteId: null, parent, title: "", body: "", baseTitle: "", baseBody: "", expectedHash: null, mode: "edit", saving: false, error: "", conflict: false });
    select(key);
  };
  const setMode = (mode: "read" | "edit") => {
    if (draft) {
      if (mode === 'edit' && (!canSaveDocument.current || !visible)) return;
      if (mode === 'read') {
        if (draft.composing || (draft.pendingMarkdown && !markdownFlush.current.get(draft)?.())) return;
        if (!draft.recovered) window.setTimeout(() => void saveDraft(draft), 0);
      }
      draft.mode = mode; refresh(); return;
    }
    if (mode !== 'edit' || !visible || !canSaveDocument.current || !current || !info || !info.editable || !info.hash || !richDocument || noteLoading || noteError || typeof data?.text !== 'string') return;
    session.drafts.set(current, { editorKey: current, key: current, noteId: current, kind: info.kind === 'html' ? 'html' : 'markdown', relativeUri: info.relativeUri, parent: parentOf(info.relativeUri), title: info.title, body: data.text, baseTitle: info.title, baseBody: data.text, expectedHash: info.hash, sourceRevision: selectedRevision ?? null, mode: 'edit', saving: false, error: '', conflict: false, nameConfirmed: true });
    refresh();
  };
  openDraft.current = () => setMode('edit');
  useEffect(() => {
    if (!info || info.noteId !== pendingEdit.current || noteLoading || noteError) return;
    pendingEdit.current = null;
    openDraft.current();
  }, [info, noteLoading, noteError]);
  function cancelDraftTimer(item: KnowledgeDraft) {
    window.clearTimeout(saveTimers.current.get(item)); saveTimers.current.delete(item);
  }
  function scheduleDraft(item: KnowledgeDraft) {
    cancelDraftTimer(item);
    if (!item.composing && !item.recovered && !item.conflict && !item.error && (item.noteId || item.nameConfirmed)) saveTimers.current.set(item, window.setTimeout(() => void saveDraft(item), 900));
  }
  function changeDraft(item: KnowledgeDraft, content: string) {
    const buffered = item.kind !== 'html' && item.pendingMarkdown;
    item.pendingMarkdown = false;
    if ((!buffered && (item.mode !== 'edit' || !visibleRef.current || !canSaveDocument.current)) || item.body === content) return;
    item.body = content;
    item.recovered = false;
    if (!item.composing) {
      if (item.kind === 'html') item.recoveryError = storeDraft(libId, item);
      else {
        window.clearTimeout(recoveryTimers.current.get(item));
        recoveryTimers.current.set(item, window.setTimeout(() => checkpointDraft(item), 0));
      }
    }
    scheduleDraft(item); refresh();
  }
  function checkpointDraft(item: KnowledgeDraft) {
    window.clearTimeout(recoveryTimers.current.get(item)); recoveryTimers.current.delete(item);
    if (session.drafts.get(item.key) !== item || item.composing || item.pendingMarkdown) return;
    const before = item.recoveryError;
    item.recoveryError = storeDraft(libId, item);
    if (before !== item.recoveryError && mounted.current) refresh();
  }
  function composeDraft(item: KnowledgeDraft, composing: boolean) {
    item.composing = composing;
    if (composing) cancelDraftTimer(item);
    else { checkpointDraft(item); scheduleDraft(item); refresh(); }
  }
  function confirmDraftName(item: KnowledgeDraft) {
    if (item.noteId || item.saving || item.composing || !item.title.trim()) return;
    item.nameConfirmed = true;
    item.error = '';
    void saveDraft(item, true);
  }
  async function saveDraft(editing: KnowledgeDraft, retry = false) {
    if (editing.composing || (editing.pendingMarkdown && !markdownFlush.current.get(editing)?.())) return;
    cancelDraftTimer(editing);
    if (session.drafts.get(editing.key) !== editing || editing.saving || editing.composing || editing.conflict || !canSaveDocument.current || !dirty(editing) || (!editing.noteId && !editing.nameConfirmed) || (editing.error && !retry)) return;
    const name = markdownName(editing.title);
    editing.error = !editing.noteId ? nameError(editing.title) || nameError(name) : '';
    if (!editing.error && !editing.noteId && pathTaken(tree ?? [], editing.parent, name)) editing.error = '同一目录已有这个名称；不会覆盖，当前输入已保留。';
    if (!editing.error && editing.noteId && !editing.expectedHash) editing.error = '未取得可校验的原件版本，当前草稿已保留。';
    if (editing.error) { refresh(); return; }
    const submitted = { key: editing.key, noteId: editing.noteId, title: editing.title, body: editing.body, hash: editing.expectedHash, parent: editing.parent };
    const expectedUri = editing.relativeUri ?? (submitted.noteId ? session.files.get(submitted.noteId)?.info.relativeUri : submitted.parent ? `${submitted.parent}/${name}` : name);
    const kind = editing.kind ?? 'markdown';
    editing.saving = true; refresh();
    let next = false;
    try {
      const result = submitted.noteId
        ? await (kind === 'html' ? api.kbSaveRichtext : api.kbSaveMarkdown)(libId, submitted.noteId, submitted.hash!, submitted.body)
        : await api.kbCreateMarkdown(libId, submitted.parent, name, submitted.body);
      if (!result.noteId || !result.hash || (kind === 'html' ? !/\.html?$/i.test(result.relativeUri) : !isMarkdown(result.relativeUri)) || typeof result.content !== 'string' || (submitted.noteId && result.noteId !== submitted.noteId) || (expectedUri && result.relativeUri.replace(/\\/g, '/') !== expectedUri.replace(/\\/g, '/'))) throw new Error('保存返回的原件身份或版本不一致，请核对原件');
      const oldInfo = session.files.get(result.noteId)?.info;
      const savedInfo: KnowledgeFileInfo = { ...oldInfo, noteId: result.noteId, title: result.title, relativeUri: result.relativeUri, sizeBytes: new TextEncoder().encode(result.content).length, kind, mime: kind === 'html' ? 'text/html' : 'text/markdown', previewSupported: true, editable: true, hash: result.hash };
      cacheKnowledgeFile(session, result.noteId, { info: savedInfo, text: result.content });
      next = acceptSavedMarkdown(editing, submitted, result);
      editing.relativeUri = result.relativeUri; editing.recovered = false;
      session.drafts.delete(submitted.key);
      session.drafts.set(result.noteId, editing);
      if (session.current === submitted.key) session.current = result.noteId;
      editing.recoveryError = storeDraft(libId, editing, submitted.key);
      if (result.indexError) session.notice = `原件已保存，但索引失败：${result.indexError}`;
      if (!submitted.noteId && visibleRef.current && mounted.current) void directoryHandle.current?.refresh(submitted.parent);
    } catch (error) {
      editing.error = `保存失败：${errorText(error)}。当前草稿已保留。`;
      if (submitted.noteId && isConflict(error)) {
        editing.conflict = true; editing.latest = undefined; editing.latestError = undefined;
        try {
          const latest = await api.kbReadFile(libId, submitted.noteId);
          if (latest.info.noteId !== submitted.noteId || latest.info.kind !== kind || typeof latest.text !== 'string') throw new Error('最新版本身份或正文不一致');
          editing.latest = latest;
        } catch (latestError) { editing.latestError = errorText(latestError); }
      }
    } finally { editing.saving = false; if (next) scheduleDraft(editing); refresh(); }
  }
  flushActive.current = () => {
    const item = session.current ? session.drafts.get(session.current) : undefined;
    if (item && !item.recovered) { if (item.pendingMarkdown) markdownFlush.current.get(item)?.(); checkpointDraft(item); void saveDraft(item); }
  };
  const discardDraft = async (latest: boolean) => {
    if (!draft || draft.saving || !visibleRef.current) return;
    const discarded = { key: draft.key, title: draft.title, body: draft.body };
    if (latest && draft.noteId) {
      const seq = ++requestSeq.current;
      try {
        const result = await api.kbReadFile(libId, draft.noteId);
        if (result.info.noteId !== draft.noteId || result.info.kind !== (draft.kind ?? "markdown") || typeof result.text !== "string") throw new Error("最新原文不可读或身份不一致");
        if (seq !== requestSeq.current || !mounted.current || !visibleRef.current || session.current !== discarded.key || session.drafts.get(discarded.key) !== draft) return;
        if (draft.body !== discarded.body || draft.title !== discarded.title) { draft.error = "读取最新原文期间又有输入，未放弃新增草稿；请重新确认。"; setConfirm(null); refresh(); return; }
        cacheKnowledgeFile(session, draft.noteId, result);
      } catch (error) { draft.error = `最新原文读取失败，草稿仍保留：${errorText(error)}`; if (mounted.current && visibleRef.current && session.current === discarded.key) setConfirm(null); refresh(); return; }
    }
    cancelDraftTimer(draft); forgetDraft(libId, draft.key);
    session.drafts.delete(draft.key);
    session.current = draft.noteId ?? flattenTree(tree ?? []).find(node => !node.isDir)?.noteId ?? null;
    session.notice = "已取消编辑，未修改已保存原文和文件树。";
    setConfirm(null); setNoteError(null); refresh();
  };
  /**
   * v1.4 reload-original：二次确认后释放该文档草稿并从原件重新读取。
   * 只有草稿内容仍与确认时的快照一致才释放；读取失败、身份不一致或期间又编辑过都保留草稿。
   */
  const reloadOriginal = async () => {
    const target = current ? session.drafts.get(current) : undefined;
    setConfirm(null);
    if (!target || target.saving || !visibleRef.current) return;
    const snapshot = { key: target.key, title: target.title, body: target.body };
    const noteId = target.noteId;
    if (!noteId) { target.error = "未落盘草稿没有原件可重新读取；草稿已保留。"; refresh(); return; }
    const seq = ++requestSeq.current;
    try {
      const result = await api.kbReadFile(libId, noteId);
      if (result.info.noteId !== noteId || !readableKind(result.info) || typeof result.text !== "string") throw new Error("原件身份或正文不一致");
      if (seq !== requestSeq.current || !mounted.current || !visibleRef.current || session.current !== snapshot.key || session.drafts.get(snapshot.key) !== target) return;
      if (!draftReleaseConfirmed(snapshot, target)) { target.error = "读取原件期间又有输入，未放弃草稿；草稿已保留，请重新确认。"; refresh(); return; }
      cacheKnowledgeFile(session, noteId, result);
      cancelDraftTimer(target); forgetDraft(libId, snapshot.key);
      session.drafts.delete(snapshot.key);
      session.notice = ""; setNoticeAction(null); setSelectionGone(false); setNoteError(null); setNoteErrorKind(null);
      refresh();
    } catch (error) {
      const failure = classifyReaderFailure(error);
      target.error = `原件重新读取失败，草稿仍保留：${failureText(failure, { noteId, title: snapshot.title })}`;
      if (mounted.current && visibleRef.current) refresh();
    }
  };
  const createFolder = (parent: string) => {
    if (ownerDisabled || session.folderInput?.saving) return;
    session.folderInput = { key: nextDraftKey(), parent, name: "", error: "", saving: false };
    const node = flattenTree(tree ?? []).find(node => node.isDir && node.relativeUri === parent);
    if (node) session.collapsed.delete(node.noteId);
    setQuery(""); setFolderMenu(null); refresh();
  };
  const submitFolder = async () => {
    const input = session.folderInput;
    if (!input || input.saving || ownerDisabled) return;
    input.error = nameError(input.name) || (pathTaken(tree ?? [], input.parent, input.name) ? "同一目录已有这个名称，输入已保留。" : "");
    if (input.error) { refresh(); return; }
    input.saving = true; refresh();
    try {
      const node = await api.kbCreateFolder(libId, input.parent, input.name);
      if (!node.isDir) throw new Error("接口没有返回真实目录节点");
      const parentUri = input.parent;
      if (session.folderInput === input) session.folderInput = null;
      session.selectedFolder = node.relativeUri;
      session.collapsed.delete(node.noteId);
      // R03: refresh the parent page, not the new empty folder, so a nested folder appears even when
      // its parent is not on the currently loaded page.
      const parentNode = [...knownEntries.current.values()].find(item => item.isDir && item.relativeUri.replace(/\\/g, '/') === parentUri.replace(/\\/g, '/'));
      if (parentNode) session.collapsed.delete(parentNode.noteId);
      session.notice = `已创建文件夹：${node.relativeUri}`; refresh();
      if (mounted.current && visibleRef.current) void directoryHandle.current?.refresh(parentUri);
    } catch (error) { input.error = `创建失败：${errorText(error)}；输入已保留。`; }
    finally { input.saving = false; refresh(); }
  };
  const upload = async (parent = session.selectedFolder) => {
    if (uploadBusy.current || ownerDisabled || !visibleRef.current) return;
    uploadBusy.current = true;
    try {
      const result = await api.kbUploadFiles(libId, parent);
      session.notice = result.cancelled ? "已取消本机文件选择，没有上传文件。" : result.items.map(item => item.success ? `${item.name}：已上传${item.indexError ? `，索引失败：${item.indexError}` : ""}` : `${item.name}：上传失败，${item.error ?? "未提供原因"}`).join("；") || "没有上传文件。";
      if (!result.cancelled && result.items.some(item => item.success) && mounted.current && visibleRef.current) { void loadTree(); void directoryHandle.current?.refresh(parent); }
    } catch (error) { session.notice = `上传失败：${errorText(error)}；没有使用演示文件替代真实文件选择。`; }
    finally { uploadBusy.current = false; if (mounted.current) refresh(); }
  };
  const exportFile = async () => {
    const noteId = draft?.noteId ?? selected?.noteId ?? info?.noteId;
    if (!noteId || exportBusy.current || ownerDisabled) return;
    exportBusy.current = true; setExporting(true);
    try { const result = await api.kbExportFile(libId, noteId); session.notice = result.cancelled ? "已取消导出，未写入目标文件。" : result.exported ? "已通过本机保存对话框导出原件。未保存的编辑草稿不在导出内容中。" : "接口未确认原件导出成功。"; }
    catch (error) { session.notice = `导出失败：${errorText(error)}`; }
    finally { exportBusy.current = false; if (mounted.current) setExporting(false); refresh(); }
  };


  const jumpToHeading = (id: string) => {
    const intent = ++linkIntent.current, source = session.current;
    setLinkAnchor(null); setLinkCandidates(null); stagedLinkFile.current = null;
    requestAnimationFrame(() => {
      if (session.current !== source || linkIntent.current !== intent) return;
      Array.from(mainRef.current?.querySelectorAll<HTMLElement>("[id]") ?? []).find(element => element.id === id && !element.closest("[hidden]"))?.scrollIntoView({ behavior: "smooth", block: "start" });
    });
    if (tocPane.overlay) tocPane.setVisible(false);
  };
  const folderEditor = (parent: string, depth: number) => {
    const input = session.folderInput;
    if (!input || input.parent !== parent) return null;
    return <div className="kw-folder-editor" style={depthStyle(depth)}><FileGlyph type="" folder /><div><input key={input.key} autoFocus className="input" aria-label="新文件夹名称" aria-invalid={!!input.error} aria-describedby="kw-folder-help" placeholder="文件夹名" disabled={input.saving} value={input.name} onChange={event => { input.name = event.target.value; refresh(); }} onKeyDown={event => { if (event.nativeEvent.isComposing) return; if (event.key === "Enter") { event.preventDefault(); void submitFolder(); } if (event.key === "Escape" && !input.saving) { event.stopPropagation(); session.folderInput = null; refresh(); } }} /><small id="kw-folder-help" className={input.error ? "kw-error-text" : ""}>{input.error || (input.saving ? "创建中…" : "Enter 确认 · Escape 取消")}</small></div><button className="icon-btn" disabled={input.saving} aria-label="取消新建文件夹" onClick={() => { session.folderInput = null; refresh(); }}><Icon name="x" size={14} /></button></div>;
  };
  const treeActions = useRef({ select, createFolder, newMarkdown });
  treeActions.current = { select, createFolder, newMarkdown };
  const treeOpen = useCallback((entry: KnowledgeEntry) => treeActions.current.select(entry.noteId), []);
  const treeNewFolder = useCallback((uri: string) => treeActions.current.createFolder(uri), []);
  const treeNewDocument = useCallback((uri: string) => treeActions.current.newMarkdown(uri), []);
  const treeFolder = useCallback((entry: KnowledgeEntry) => { session.selectedFolder = entry.relativeUri; refresh(); }, [session, refresh]);
  const refreshParent = (uri: string) => { void directoryHandle.current?.refresh(parentOf(uri)); };
  refreshParentRef.current = refreshParent;
  const createDoc = async (parent: string, kind: DocCreateKind) => {
    if (ownerDisabled) return;
    if (kind === "diagram") { if (canWriteDiagram) setDiagramParent(parent); return; }
    if (kind === "markdown") { newMarkdown(parent); return; }
    if (kind === "folder") {
      setNamePrompt({ title: "新建文件夹", label: "文件夹名称", value: "", error: "", run: async value => {
        if (!value.trim()) return "请输入文件夹名称";
        if (value.trim().length > 40) return "文件夹名称不能超过40个字符";
        await api.kbCreateFolder(libId, parent, value.trim());
        session.notice = "创建成功"; refreshParent(parent ? `${parent}/${value.trim()}` : value.trim()); refresh(); return "";
      } });
      return;
    }
    try {
      const result = await api.kbCreateRichtext(libId, parent, "新建文档.html", "<p><br></p>");
      pendingEdit.current = result.noteId;
      knownEntries.current.set(result.noteId, { noteId: result.noteId, title: result.title, relativeUri: result.relativeUri, isDir: false, children: [] });
      session.current = result.noteId;
      session.notice = result.indexError ? `创建成功，索引未更新：${result.indexError}` : "创建成功";
      refreshParent(result.relativeUri); refresh();
    } catch (error) { session.notice = errorText(error); refresh(); }
  };
  const nameDiagram = (parent: string, kind: DiagramKind) => {
    setDiagramParent(null);
    const label = diagramLabel(kind), suffix = `.${kind}.json`;
    setNamePrompt({ title: `新建${label}`, label: `${label}名称`, value: "", error: "", run: async value => {
      if (diagramCreateBusy.current) return "正在创建，请稍候";
      if (!canWriteDiagram) return "当前知识库不可写";
      if (value !== value.trim()) return "名称首尾不能有空白";
      const stem = value.trim();
      if (!stem || stem.toLowerCase() === suffix) return `请输入${label}名称`;
      if (diagramKind(stem) && diagramKind(stem) !== kind) return "名称与绘图类型不符";
      const name = diagramKind(stem) ? stem : stem + suffix;
      const invalid = nameError(name);
      if (invalid) return invalid;
      if (pathTaken(tree ?? [], parent, name)) return "同一目录已有这个名称；不会覆盖原件。";
      const content = JSON.stringify(newDiagram(kind));
      const openedFrom = session.current;
      diagramCreateBusy.current = true;
      try {
        const result = await api.kbCreateDiagram(libId, parent, name, content);
        if (!result.noteId || result.relativeUri.replace(/\\/g, "/") !== (parent ? `${parent}/${name}` : name) || !result.hash) throw new Error("创建返回的绘图文件身份或版本无效");
        const node: NoteNode = { noteId: result.noteId, title: result.title, relativeUri: result.relativeUri, isDir: false, children: [] };
        knownEntries.current.set(node.noteId, node);
        if (session.current === openedFrom && visibleRef.current) select(node.noteId);
        refreshParent(node.relativeUri); refresh(); return "";
      } finally { diagramCreateBusy.current = false; }
    } });
  };
  const renameDoc = (entry: KnowledgeEntry) => {
    const pending = session.drafts.get(entry.noteId);
    if (pending && (dirty(pending) || pending.saving)) { session.notice = '该文档有未保存修改，请先保存或放弃草稿。'; refresh(); return; }
    if (pending) session.drafts.delete(entry.noteId);
    if (session.diagramDrafts.has(entry.noteId)) { session.notice = "该图有未保存修改，请先保存或放弃修改，再重命名。"; refresh(); return; }
    setNamePrompt({ title: "重命名", label: "文档名称", value: entry.title, error: "", run: async value => {
      const name = value.trim();
      if (!name) return "文档名称不能为空";
      if (name.length > 255) return "文档名称不能超过255个字符";
      if (name === entry.title) return "";
      const preview = await linksApi.kbLinksRenamePreview(libId, entry.relativeUri).catch(() => null);
      if (preview && preview.totalLinks > 0 && !window.confirm(`重命名后将更新 ${preview.affectedFiles.length} 个文件中的 ${preview.totalLinks} 处链接，继续吗？`)) return "已取消，链接未改动";
      const node = await api.kbRenameDoc(libId, entry.relativeUri, name);
      if (session.current === entry.noteId) { session.current = node.noteId; lastSelected.current = { noteId: node.noteId, title: node.title, relativeUri: node.relativeUri }; }
      session.notice = "重命名成功"; refreshParent(entry.relativeUri); refresh(); return "";
    } });
  };
  const deleteDoc = async (entry: { noteId: string; relativeUri: string }) => {
    const pending = session.drafts.get(entry.noteId);
    if (pending && (dirty(pending) || pending.saving)) { session.notice = '该文档有未保存修改，请先保存或放弃草稿。'; refresh(); return; }
    if (pending) session.drafts.delete(entry.noteId);
    if (session.diagramDrafts.has(entry.noteId)) { session.notice = "该图有未保存修改，请先保存或放弃修改，再删除。"; refresh(); return; }
    if (!window.confirm("确定要删除此页面及其所有子页面吗？")) return;
    try {
      await api.kbRecycleDoc(libId, entry.relativeUri);
      if (session.current === entry.noteId) session.current = null;
      session.notice = "已删除"; refreshParent(entry.relativeUri); refresh();
    } catch (error) { session.notice = errorText(error); refresh(); }
  };
  const moveDoc = async (entry: KnowledgeEntry, parentUri: string) => {
    const pending = session.drafts.get(entry.noteId);
    if (pending && (dirty(pending) || pending.saving)) { session.notice = '该文档有未保存修改，请先保存或放弃草稿。'; refresh(); return; }
    if (pending) session.drafts.delete(entry.noteId);
    if (session.diagramDrafts.has(entry.noteId)) { session.notice = "该图有未保存修改，请先保存或放弃修改，再移动。"; refresh(); return; }
    try {
      const node = await api.kbMoveDoc(libId, entry.relativeUri, parentUri);
      if (session.current === entry.noteId) { session.current = node.noteId; lastSelected.current = { noteId: node.noteId, title: node.title, relativeUri: node.relativeUri }; }
      session.notice = "已移动"; void directoryHandle.current?.refresh(""); refresh();
    } catch (error) { session.notice = errorText(error); refresh(); }
  };
  const importDocs = async (parent: string) => {
    try {
      const result = await api.kbImportDocs(libId, parent);
      session.notice = result.warnings[0] || (result.created.length ? "导入成功" : "没有导入文件");
      if (result.created.length) void directoryHandle.current?.refresh(parent);
      refresh();
    } catch (error) { session.notice = errorText(error); refresh(); }
  };
  const copyDoc = async (entry: KnowledgeEntry) => {
    try {
      const parent = entry.relativeUri.includes("/") ? entry.relativeUri.slice(0, entry.relativeUri.lastIndexOf("/")) : "";
      await api.kbCopyDoc(libId, entry.relativeUri, parent);
      session.notice = "复制成功"; void directoryHandle.current?.refresh(parent); refresh();
    } catch (error) { session.notice = errorText(error); refresh(); }
  };
  const loadRecycle = async () => {
    try { setRecycleItems(await api.kbRecycleList(libId)); }
    catch (error) { session.notice = errorText(error); refresh(); }
  };
  const uploadEditorMedia = async (file: File) => {
    const parent = info?.relativeUri.includes("/") ? info.relativeUri.slice(0, info.relativeUri.lastIndexOf("/")) : "";
    const data = await file.arrayBuffer();
    const bytes = new Uint8Array(data);
    let binary = "";
    bytes.forEach(byte => { binary += String.fromCharCode(byte); });
    const relative = await api.kbWriteMedia(libId, parent, file.name, btoa(binary));
    void directoryHandle.current?.refresh(parent);
    return relative;
  };
  let imageSource: string | undefined;
  let imageValidationError: string | undefined;
  if (info?.kind === "image" && data?.base64) { try { imageSource = safeImageSource(info, data.base64); } catch (error) { imageValidationError = errorText(error); } }
  // CR-097：打开查看器。先用当前图片立即显示，再异步补齐同目录其它受检光栅图（png/jpg/gif/webp）。
  const openImageViewer = (origin: HTMLElement) => {
    if (!info || !imageSource) return;
    const here = info;
    const source = imageSource;
    const parent = parentOf(here.relativeUri);
    setZoomView({ items: [{ src: source, name: here.title }], index: 0, origin });
    const siblings = [...session.directory.entries.values()]
      .filter(item => !item.isDir && parentOf(item.relativeUri) === parent && /\.(png|jpe?g|gif|webp)$/i.test(item.relativeUri))
      .sort((a, b) => a.relativeUri.localeCompare(b.relativeUri));
    if (siblings.length < 2) return;
    void (async () => {
      const items: ZoomItem[] = [];
      let focus = 0;
      for (const entry of siblings.slice(0, 40)) {
        let src = entry.noteId === here.noteId ? source : undefined;
        if (!src) {
          try {
            const file: KnowledgeFileData = await api.kbReadFile(libId, entry.noteId);
            if (file.info.kind === "image" && file.base64) src = safeImageSource(file.info, file.base64);
          } catch { src = undefined; }
        }
        if (!src) continue;
        if (entry.noteId === here.noteId) focus = items.length;
        items.push({ src, name: entry.noteId === here.noteId ? here.title : entry.title });
      }
      if (items.length <= 1) return;
      setZoomView(currentView => currentView ? { ...currentView, items, index: focus } : currentView);
    })();
  };

  // CR-068 K02：文件缺失时目录节点可能已被丢弃，仍按最后确认的稳定 ID 提供重试；不构造其它文件。
  const retryNode: NoteNode | null = selected && !selected.isDir
    ? selected
    : lastSelected.current
      ? { noteId: lastSelected.current.noteId, title: lastSelected.current.title ?? lastSelected.current.noteId, relativeUri: lastSelected.current.relativeUri ?? "", isDir: false, children: [] }
      : null;
  const graphInfo = diagramDraft?.base ?? (info?.kind === "diagram" ? info : undefined);
  const graphSource = diagramDraft?.source ?? data?.text;
  const graphKind = graphInfo ? diagramKind(graphInfo.relativeUri) : null;
  const graphAvailable = !!(graphInfo && graphKind && typeof graphSource === 'string');
  const canEditGraph = !!(graphAvailable && canWriteDiagram && graphInfo?.editable && graphInfo.hash && (diagramDraft || session.diagramDrafts.size < 8));
  const graphEditing = canEditGraph && diagramEditingId === current;
  const graphPreview = graphInfo && graphKind && typeof graphSource === "string" ? <Suspense fallback={null}><DiagramEditor
    key={`${graphInfo.noteId}:${diagramReload}`}
    kind={graphKind} name={graphInfo.title} source={graphSource} baseline={diagramDraft?.original ?? graphSource}
    readOnly={!visible || !graphEditing}
    onDraft={source => {
      if (!visibleRef.current || session.current !== graphInfo.noteId) return;
      const hadDraft = session.diagramDrafts.has(graphInfo.noteId);
      if (source === null) session.diagramDrafts.delete(graphInfo.noteId);
      else {
        const retained = session.diagramDrafts.get(graphInfo.noteId);
        const latest = getKnowledgeFile(session, graphInfo.noteId);
        const sameBase = latest?.info.hash === graphInfo.hash;
        session.diagramDrafts.set(graphInfo.noteId, { base: retained?.base ?? graphInfo, original: retained?.original ?? (sameBase ? latest?.text ?? graphSource : graphSource), source });
      }
      trimKnowledgeCache(session);
      if (hadDraft !== session.diagramDrafts.has(graphInfo.noteId)) refresh();
    }}
    onSave={async source => {
      if (!canWriteDiagram || !visibleRef.current || session.current !== graphInfo.noteId || !graphInfo.hash) throw new Error("当前绘图不可保存；草稿保留");
      const retained = session.diagramDrafts.get(graphInfo.noteId);
      const baseInfo = retained?.base ?? graphInfo;
      const result = await api.kbSaveDiagram(libId, baseInfo.noteId, baseInfo.relativeUri, baseInfo.hash!, source);
      if (result.noteId !== baseInfo.noteId || result.relativeUri !== baseInfo.relativeUri || !result.hash || result.content !== source) throw new Error("保存返回的绘图身份或版本不一致；请核对原件，草稿保留");
      const savedInfo = { ...baseInfo, hash: result.hash, sizeBytes: new TextEncoder().encode(result.content).length };
      cacheKnowledgeFile(session, result.noteId, { info: savedInfo, text: result.content });
      Object.assign(graphInfo, savedInfo);
      session.diagramDrafts.delete(result.noteId);
      refresh();
      // The engine owns the just-saved baseline; retain its mount until a directory refresh.
    }}
    onDiscard={() => {
      session.diagramDrafts.delete(graphInfo.noteId); setDiagramReload(value => value + 1);
      setNoteLoading(true); const node = rememberListed(graphInfo.noteId);
      if (node) void loadFile(node); else void resolveUnlisted(graphInfo.noteId);
      refresh();
    }}
  />{!diagramDraft && session.diagramDrafts.size >= 8 && <div className="kw-notice" role="status">已有 8 份未保存绘图草稿。请先打开并保存或放弃其中一份，再编辑其它绘图；现有草稿保留。</div>}</Suspense> : null;
  const directoryUnavailable = !!directorySourceError && (!draft || (draft.mode === 'read' && !dirty(draft)));
  const activeDocumentEditing = draft?.mode === 'edit';
  const preview = directoryUnavailable ? <Empty title="知识库源不可用" desc="无法访问原目录，恢复后自动重新读取。" /> : graphPreview && diagramDraft ? graphPreview : noteLoading && !draft ? <div className="kw-metadata-wait"><span className="kw-open-announcement" role="status">正在准备文档…</span><DocumentOpenWait title="正在准备文档…" detail="正在读取文件信息。" startedAt={openingAction.current.startedAt} onCancel={() => { requestSeq.current += 1; setNoteLoading(false); setNoteError("已取消打开"); }}/></div> : noteError && !draft ? <Empty title={selectionGone ? "所选文件不存在" : noteErrorKind === "identity" ? "知识索引身份不一致" : noteErrorKind === "source" ? "知识库源不可用" : "无法显示原件"} desc={noteError} action={selectionGone ? <button type="button" className="btn" id="refresh-directory" data-action="refresh-directory" onClick={() => void refreshDirectory()}>{REFRESH_DIRECTORY_LABEL}</button> : retryNode ? <button className="btn" onClick={() => void loadFile(retryNode)}>重试</button> : undefined} /> : graphPreview ? graphPreview : info?.kind === "markdown" && typeof body !== "string" ? <div className="kb-inline-reading" id="pageContentBox"><ContinuousMarkdownDocument libraryId={libId} noteId={info.noteId} visible={visible} documentKey={info.noteId} resolveImage={resolveMarkdownImage} compact onToc={updateToc} onRetention={reportRetention} links={outLinks} onLinkClick={openDocumentLink} onLocalNavigation={cancelLinkNavigation}/></div> : md ? <div className="kb-inline-reading" id="pageContentBox"><MarkdownContent key={current ?? 'empty'} documentKey={current ?? 'empty'} source={body ?? ''} active={!activeDocumentEditing} resolveImage={resolveMarkdownImage} compact onToc={updateToc} onRetention={reportRetention} links={outLinks} onLinkClick={openDocumentLink} onLocalNavigation={cancelLinkNavigation} /></div> : (info?.kind === 'html' || draft?.kind === 'html') ? <div className="kb-html-paper" id="pageContentBox" dangerouslySetInnerHTML={{ __html: safeKnowledgeHtml(body ?? '') }} /> : info?.kind === "text" && /\.(csv|tsv)$/i.test(info.relativeUri) && typeof data?.text === "string" ? <CsvPreview key={info.noteId} text={data.text} tsv={/\.tsv$/i.test(info.relativeUri)} /> : info?.kind === "text" && typeof data?.text === "string" ? <pre className="kw-source"><code>{data.text}</code></pre> : info?.kind === "image" && imageSource && !imageError ? <figure className="kw-image"><button type="button" className="kw-image-open" title="点击查看大图，可缩放与平移" aria-label={`查看图片 ${info.title}`} onClick={event => openImageViewer(event.currentTarget)}><img src={imageSource} alt={info.title} onError={() => setImageError(true)} /><span className="kw-image-hint">点击查看 · 可缩放</span></button></figure> : paged && info ? <Suspense fallback={null}><PagedDocumentPreview openedAt={openingAction.current.startedAt} key={libId + ':' + info.noteId} libraryId={libId} info={info} visible={visible} exporting={exporting} onExport={() => exportOriginal()} onNavigation={setPreviewNav} requestedPage={previewPage} onRefreshDirectory={() => void refreshDirectory()} /></Suspense> : info && /\.(csv|tsv)$/i.test(info.relativeUri) ? <LocalFilePreview key={libId + ":" + info.noteId} libraryId={libId} info={info} visible={visible} /> : info && ['markdown', 'text'].includes(info.kind) && info.sizeBytes > 1024 * 1024 && !info.editable ? <WindowDocument key={libId + ':' + info.noteId} libraryId={libId} fileId={info.noteId} visible={visible} onExport={() => exportOriginal()} /> : info ? <LocalFilePreview key={libId + ":" + info.noteId} libraryId={libId} info={info} visible={visible} /> : <div className="kw-empty kw-welcome"><Icon name="bookOpen" size={24} /><h2>{session.selectedFolder || "开始整理知识资料"}</h2><p>从左侧选择文件；新 MD 直接在这里编辑，确认文件名后出现在目录树。</p><button className="btn primary" disabled={ownerDisabled} onClick={() => newMarkdown(session.selectedFolder)}><Icon name="filePlus" size={14} />新建 MD</button></div>;

  const csvFile=!!info&&/\.(csv|tsv)$/i.test(info.relativeUri)&&typeof data?.text==='string'&&info.editable&&canWriteDiagram;
  const officeView=!!info&&/\.(doc|dot|docx|rtf|xls|xlsx|ppt|pps|pot|pptx)$/i.test(info.relativeUri);
  const officeFile=officeView&&!!info&&canWriteDiagram;
  // Keep the current metadata mounted until its replacement arrives. Evicting it
  // here destroys the live iframe while its signed save callback is still running.
  const reloadAfterOffice=()=>{void directoryHandle.current?.refresh(session.selectedFolder);setOfficeRevision(n=>n+1);if(!info)return;void api.kbReadFile(libId,info.noteId).then(result=>{cacheKnowledgeFile(session,result.info.noteId,result);refresh();}).catch(error=>{session.notice=errorText(error);refresh();});};
  const fileSelected = !!(draft || info || (selected && !selected.isDir) || (current && (noteLoading || noteError)));
  const editReason = !visible || (noteLoading && !draft && !diagramDraft) ? '正在读取文件' : noteError && !draft && !diagramDraft ? '原件读取失败' : !(richDocument || graphAvailable || csvFile || officeFile) ? '此格式当前仅支持查看' : !canSaveDocument.current || (graphAvailable && !canEditGraph) || (!draft && !graphAvailable && !officeFile && !info?.editable) ? '当前文件不可编辑' : !draft && !graphAvailable && !officeFile && !info?.hash ? '缺少原件版本，无法编辑' : '';
  // A metadata refresh may temporarily disable the mode controls, but it must
  // not turn a mounted Office edit session into a read session and back again.
  const editingMode = (officeFile && fileEditingId===current) || (!editReason && (draft?.mode === 'edit' || graphEditing || fileEditingId===current));
  const readMode = () => { if(officeFile){if(!editingMode)return;void officeHandle.current?.close().then(ok=>{if(ok)setFileEditingId(null);});return;} if(csvFile){setFileEditingId(null);return;} if (graphAvailable) setDiagramEditingId(null); else setMode('read'); };
  const editMode = () => { if (editReason) return;if(csvFile||officeFile){setFileEditingId(current);return;} if (graphAvailable) setDiagramEditingId(current); else setMode('edit'); };
  const headerStatus = (noteLoading && !draft && !diagramDraft) ? '读取中' : (noteError && !draft && !diagramDraft) ? '读取失败' : draft?.conflict ? '保存冲突' : draft?.error ? '保存失败' : draft?.saving ? '正在自动保存…' : draft && !draft.noteId ? '待确认文件名' : draft?.recovered ? '已恢复草稿' : draft && dirty(draft) ? '自动保存待处理' : diagramDraft ? '有未保存的修改' : editReason ? '只读查看' : csvFile ? '表格' : officeFile ? 'ONLYOFFICE' : graphAvailable ? '已保存' : '已自动保存';
  const contentId = `kb-file-panel-${libId}`;
  const activeDraftEditor = draft && <div key={draft.editorKey ?? draft.key} hidden={!editingMode}>
    <Suspense fallback={null}>{draft.kind === 'html' ? <ZyDocEditor body={draft.body} editing={editingMode} onChange={value => changeDraft(draft, value)} onFlush={() => { if (!draft.recovered) void saveDraft(draft); }} onComposition={value => composeDraft(draft, value)} onUploadImage={uploadEditorMedia} />
      : <MarkdownInlineEditor resolveImage={resolveMarkdownImage} identity={draft} initialBody={draft.body} editing={editingMode} onChange={value => changeDraft(draft, value)} onPending={() => { draft.pendingMarkdown = true; }} registerFlush={flush => { if (flush) markdownFlush.current.set(draft, flush); else markdownFlush.current.delete(draft); }} onFlush={() => { if (!draft.recovered) void saveDraft(draft); }} onComposition={value => composeDraft(draft, value)} onToc={updateToc} />}</Suspense>
  </div>;

  return <div ref={workspaceRef} className="kb-reader knowledge-workspace" data-library={libId} data-design-version="UI-CR111-v2" data-activity={activity} onKeyDown={event => {
    if (!visible) return;
    if ((event.ctrlKey || event.metaKey) && event.key.toLowerCase() === "s" && draft && !event.nativeEvent.isComposing) { event.preventDefault(); void saveDraft(draft, true); }
    if (event.key === "Escape") { setFolderMenu(null); setConfirm(null); if (treePane.overlay) treePane.setVisible(false); if (tocPane.overlay) tocPane.setVisible(false); if (folderMenu !== null) { event.stopPropagation(); menuTrigger.current?.focus(); } }
  }}>
    <nav className="kw-activity-rail" role="tablist" aria-orientation="vertical" aria-label="知识库工作区" onKeyDown={event=>{if(!['ArrowUp','ArrowDown','Home','End'].includes(event.key))return;event.preventDefault();const keys=['outline','manage'] as const;const i=keys.indexOf(activity);const next=event.key==='Home'?keys[0]:event.key==='End'?keys[1]:keys[(i+(event.key==='ArrowUp'?-1:1)+2)%2];setActivity(next);if(next==='outline')setDocPanel('doc');treePane.setVisible(true);event.currentTarget.querySelector<HTMLButtonElement>('[data-activity="'+next+'"]')?.focus();}}>{(['outline','manage'] as const).map((key,i)=><button key={key} type="button" role="tab" data-activity={key} aria-selected={activity===key} tabIndex={activity===key?0:-1} aria-controls={'kb-left-'+key+'-'+libId} title={['目录','管理'][i]} onClick={()=>{setActivity(key);treePane.setVisible(true);if(key==='outline')setDocPanel('doc');}}><Icon name={['folder','settings'][i]} size={20}/><span>{['目录','管理'][i]}</span></button>)}</nav>
    <aside {...treePane.paneProps} ref={treeRef} className={`kb-side kw-tree left-aside-box ${treePane.paneProps.className}`} data-pane="kb-tree" id={`kb-tree-${libId}`}>
      <div className="kb-side-top left-aside-top-box">
        <div className="zy-space-row">
          <button type="button" className="home-page-btn" title="返回首页" onClick={() => go({ page: "knowledge" })}><Icon name="home" size={14} /></button>
          <select className="choice-space-select" aria-label="选择空间" value={libId} onChange={event => go({ page: "knowledge-lib", libId: event.target.value })}>
            {libraries.map(item => <option key={item.id} value={item.id}>{item.name}</option>)}
            {!libraries.some(item => item.id === libId) && <option value={libId}>{library?.name ?? "当前空间"}</option>}
          </select>
        </div>
        <PaneClose pane={treePane} label="知识文件树" className="icon-btn"><Icon name="x" size={14} /></PaneClose>
      </div>
      <div className="kw-left-outline" id={"kb-left-outline-"+libId} hidden={activity!=="outline"}><div className="kb-search"><input className="input" value={query} onChange={event => setQuery(event.target.value)} placeholder="搜索已索引文件或正文" aria-label="搜索已索引文件或正文" /></div>
      <div className="kb-side-body kb-docs kp-docs">
        {session.folderInput && folderEditor(session.folderInput.parent, 0)}
        {query.trim() ? <>
          <div className="kw-search-summary"><span>索引检索</span><button onClick={() => setQuery('')}>清除</button></div>
          {searching && <div className="kp-reading-state" role="status">正在查询已发布索引…</div>}
          {searchError && <div className="kp-reading-state error" role="alert">{searchError}</div>}
          {coverage && <div className="kp-coverage" role="status">{coverage.coverage.state === 'not_indexed' ? '当前尚无可查询的正文索引；目录盘点不等于全文索引。' : `索引快照 v${coverage.indexEpoch} · 原件待核验${coverage.coverage.incomplete ? ' · 结果覆盖不完整' : ''}${coverage.coverage.metadataOnlyCount ? ' · 含仅元信息命中' : ''}。已变化源核验前不发送给 AI。`}</div>}
          {!searching && coverage?.coverage.state === 'ready' && hits?.length === 0 && <div className="kw-empty">当前索引范围内无匹配结果</div>}
          {hits?.map(hit => <button className="kb-search-hit" key={hit.libraryId + ':' + hit.noteId} onClick={() => { knownEntries.current.set(hit.noteId, { noteId: hit.noteId, title: hit.title, relativeUri: hit.relativeUri, isDir: false, children: [], external: true }); select(hit.noteId); }}><b>{hit.title}</b><small>{hit.relativeUri}</small><span>{hit.snippet}</span></button>)}
        </> : null}<div hidden={!!query.trim()} style={{ display: query.trim() ? 'none' : 'contents' }}><PagedKnowledgeTree ref={directoryHandle} libraryId={libId} visible={visible} model={session.directory} selected={current} disabled={ownerDisabled} canCreateDiagram={canWriteDiagram} onEntries={acceptEntries} onSourceError={setDirectorySourceError}
          onOpen={treeOpen} onFolder={treeFolder} onCreateFolder={treeNewFolder} onCreateDocument={treeNewDocument} onCreate={(parent, kind) => void createDoc(parent, kind)} onRename={renameDoc} onDelete={entry => void deleteDoc(entry)} onMove={(entry, parent) => void moveDoc(entry, parent)} onImport={parent => void importDocs(parent)} onUpload={parent => void upload(parent)} onCopy={entry => void copyDoc(entry)} onMigrate={setMigrate} /></div>
      </div>
      <div className="wiki-page-footer">
        <button type="button" className="footer-btn" onClick={() => openTool('recycle')}><Icon name="trash" size={14} /> 回收站</button>
      </div>
      </div><div className="kw-left-manage" id={'kb-left-manage-'+libId} hidden={activity!=='manage'}><div className="kw-side-title">管理</div><nav className="kw-manage-nav" aria-label="知识库管理">{(['graph','grant','recycle'] as const).map((view,i)=><button key={view} aria-current={manageView===view?'page':undefined} onClick={()=>openTool(view)}><Icon name={['branch','shield','trash'][i]} size={16}/>{['知识图谱','AI 授权','回收站'][i]}</button>)}</nav></div><ResizeHandle pane={treePane} label="知识工作区" controls={`kb-tree-${libId}`}/></aside>
    <div className="kw-reading-area"><div className="kw-document-workspace" hidden={activity!=='outline'}><header className="kw-document-head" hidden={docPanel !== "doc"} data-design-version="UI-CR048-KB-v11">
        <PaneToggle pane={treePane} label="知识文件树" className="icon-btn" controls={`kb-tree-${libId}`} onClick={() => { if (!treePane.visible && compactPanes()) tocPane.setVisible(false); }}><Icon name="panelLeft" size={14} /></PaneToggle>
        {draft && !draft.noteId && editingMode ? <input autoFocus aria-label="新文件名" className="input kb-new-name" placeholder="输入文件名，Enter 确认" value={draft.title} aria-invalid={!!draft.error} onChange={event => { if (draft.saving) return; draft.title = event.target.value; draft.nameConfirmed = false; draft.error = ''; draft.recoveryError = storeDraft(libId, draft); refresh(); }} readOnly={draft.saving} onBlur={() => confirmDraftName(draft)} onKeyDown={event => { if (event.key === 'Enter' && !event.nativeEvent.isComposing) { event.preventDefault(); confirmDraftName(draft); } }} /> : <span className="kb-head-name" title={uri ?? title}>{uri?.split(/[\\/]/).pop() ?? title}</span>}
        <span className="spacer" />
        {fileSelected && <><span className="kb-doc-status" role="status" title={headerStatus}>{headerStatus}</span><div className="kb-mode-tabs" role="tablist" aria-label="文档模式" onKeyDown={event => {
          if (!['ArrowLeft','ArrowRight','Home','End'].includes(event.key)) return;
          event.preventDefault();
          const buttons = Array.from(event.currentTarget.querySelectorAll<HTMLButtonElement>('button:not(:disabled)'));
          const index = buttons.indexOf(document.activeElement as HTMLButtonElement);
          const next = event.key === 'Home' ? 0 : event.key === 'End' ? buttons.length - 1 : (index + (event.key === 'ArrowLeft' ? -1 : 1) + buttons.length) % buttons.length;
          buttons[next]?.focus(); buttons[next]?.click();
        }}><button id={`${contentId}-read`} type="button" role="tab" aria-selected={!editingMode} aria-controls={contentId} tabIndex={editingMode ? -1 : 0} onClick={readMode}>阅读</button><button id={`${contentId}-edit`} type="button" role="tab" aria-selected={editingMode} aria-controls={contentId} tabIndex={editingMode ? 0 : -1} disabled={!!editReason} title={editReason || '编辑当前文件'} onClick={editMode}>编辑</button></div></>}
        <DocumentMenu documentKey={current} visible={visible && docPanel === 'doc'} items={[
          { id: 'download', label: exporting ? '导出中…' : largeExport ? '下载原件（大文件）' : '下载原件', disabled: !info || exporting || ownerDisabled || !!noteError, run: () => { void exportOriginal(); } },
          { id: 'reference', label: '引用', disabled: !info || info.kind !== 'markdown' || noteLoading || !!noteError || ownerDisabled, run: () => setRefOpen(true) },
          ...(richDocument ? [
            { id: 'word', label: '导出为Word', disabled: editingMode || !!noteError, run: () => exportKnowledgeWord(title, mainRef.current?.querySelector('#pageContentBox') ?? null) },
            { id: 'delete', label: '删除', danger: true, disabled: ownerDisabled || editingMode || !!noteError || !!(draft && dirty(draft)), run: () => { if (info) void deleteDoc(info); } },
          ] : []),
          ...(draft ? [{ id: 'discard-draft', label: '放弃草稿…', danger: true, disabled: draft.saving, run: () => { if (dirty(draft)) setConfirm('discard'); else void discardDraft(false); } }] : []),
        ]} />
        {!officeView && <PaneToggle pane={tocPane} label="本页目录" className="icon-btn" controls={`kb-toc-${libId}`} onClick={() => { if (!tocPane.visible && compactPanes()) treePane.setVisible(false); }}><Icon name="panelRight" size={14} /></PaneToggle>}
      </header><div className="kw-reading-body"><section className="kb-main kw-document" data-pane="kb-document" aria-label="正文阅读与编辑区"><div className="kw-doc-pane" hidden={docPanel !== "doc"}>{linkNotice && <div className="kw-link-notice" role="alert"><span>{linkNotice}</span><button type="button" className="icon-btn" aria-label="关闭链接提示" onClick={() => setLinkNotice('')}><Icon name="x" size={14}/></button></div>}{!!session.diagramDrafts.size && <nav className="kw-draft-tabs" aria-label="保留的绘图草稿">{Array.from(session.diagramDrafts.entries()).map(([id,item]) => <button key={id} aria-selected={current === id} onClick={() => select(id)}>{item.base.title} *</button>)}</nav>}{Array.from(session.drafts.values()).some(item => dirty(item) && item.key !== current) && <nav className="kw-draft-tabs" aria-label="保留的编辑草稿">{Array.from(session.drafts.values()).filter(item => dirty(item) && item.key !== current).map(item => <button key={item.key} aria-selected={current === item.key} onClick={() => select(item.key)}><Icon name="edit" size={14} />{item.title || "未命名 MD"}{dirty(item) ? " *" : ""}{item.noteId ? "" : "（未落盘）"}</button>)}</nav>}{session.cachePressure && <div className="kw-notice kw-notice-pressure" role="status"><span>{CACHE_PRESSURE_NOTICE}</span></div>}{session.notice && <div className="kw-notice kw-notice-action" role={noticeAction ? "alert" : "status"}><span>{session.notice}</span>{noticeAction && <button type="button" className="btn sm" id={noticeAction.id} data-action={noticeAction.id} onClick={() => { if (noticeAction.confirm) setConfirm("reload-original"); else void refreshDirectory(); }}>{noticeAction.label}</button>}<button className="icon-btn" aria-label="关闭消息" onClick={() => { session.notice = ""; setNoticeAction(null); setSelectionGone(false); refresh(); }}><Icon name="x" size={14} /></button></div>}<KnowledgeTransferPanel state={transfer} disabled={ownerDisabled} />{draft?.error && <div id="kw-save-error" className="kw-save-error" role="alert">{draft.error}{!draft.conflict && (draft.noteId || draft.nameConfirmed) && <button type="button" className="btn sm" onClick={() => void saveDraft(draft, true)}>重试</button>}</div>}{draft?.recoveryError && <div className="kw-save-error" role="alert">{draft.recoveryError}</div>}{confirm && <div className="kw-confirm" role="alert"><b>{confirm === "latest" ? "放弃当前草稿并读取最新原文？" : confirm === "reload-original" ? "放弃草稿并重新读取原件？" : "放弃未保存草稿？"}</b><span>{confirm === "reload-original" ? "将释放本文档未保存的草稿并从原件重新读取；不修改已保存原文，此操作不可撤销。" : "不修改已保存原文，此操作不可撤销。"}</span><div className="row"><button className="btn sm danger" onClick={() => confirm === "reload-original" ? void reloadOriginal() : void discardDraft(confirm === "latest")}>确认放弃</button><button className="btn sm" onClick={() => setConfirm(null)}>保留草稿</button></div></div>}<div className="kw-scroll" id={contentId} role={fileSelected ? "tabpanel" : undefined} aria-labelledby={fileSelected ? `${contentId}-${editingMode ? "edit" : "read"}` : undefined} ref={mainRef} onScroll={event => { if (current) session.scroll.set(current, event.currentTarget.scrollTop); }}>
      {csvFile&&info&&typeof data?.text==='string'?<Suspense fallback={null}><CsvEditor key={info.noteId} libraryId={libId} info={info} text={data.text} editing={editingMode} onSaved={result=>{cacheKnowledgeFile(session,result.info.noteId,result);refresh();}}/></Suspense>:officeView&&info?<OnlyOfficeDocument openedAt={openingAction.current.startedAt} ref={officeHandle} key={libId+info.noteId} libraryId={libId} info={info} editing={editingMode} visible={visible} onCommitted={reloadAfterOffice} onExport={()=>void exportOriginal()} onPlugins={()=>window.dispatchEvent(new CustomEvent('app:open-settings',{detail:{tab:'plugins',plugin:'onlyoffice'}}))}/>:<>{activeDraftEditor}{(!draft || !editingMode || md) && <div key={officeRevision} className={paged ? 'kw-paged-content' : undefined} hidden={!!draft && editingMode}>{preview}</div>}</>}{richDocument&&info&&!noteError&&!noteLoading&&<DocumentReferences key={info.noteId} libraryId={libId} noteId={info.noteId} visible={visible&&activity==='outline'} revision={searchEpoch} onOpen={openReference}/>}</div>{draft?.conflict && docPanel === "doc" && <section className="kw-conflict"><h3>保存冲突 · 原件基线已改变</h3><p>编辑基线、当前草稿及可读取的最新版本均保留，不会静默覆盖。</p><details><summary>查看编辑基线与最新版本</summary><b>编辑基线</b><pre>{draft.baseBody}</pre><b>当前草稿</b><pre>{draft.body}</pre><b>最新原文</b><pre>{draft.latest?.text ?? draft.latestError ?? "最新原文未提供"}</pre></details><button className="btn sm danger" onClick={() => setConfirm("latest")}>放弃草稿并载入最新原文…</button></section>}</div></section>
    {!officeView && <aside {...tocPane.paneProps} ref={tocRef} className={`kb-toc kw-toc ${tocPane.paneProps.className}`} data-pane="kb-toc" id={`kb-toc-${libId}`} aria-label="本页目录"><ResizeHandle pane={tocPane} label="本页目录" controls={`kb-toc-${libId}`} />{!(md || info?.kind === "markdown") && <div className="kw-sidebar-head"><b>本页目录</b><PaneClose pane={tocPane} label="本页目录" className="icon-btn"><Icon name="x" size={14}/></PaneClose></div>}<div className="kw-sidebar-scroll" data-side-panel="outline" role="tabpanel" id={`kb-outline-panel-${libId}`} aria-label="文档大纲" >{!(md || info?.kind === "markdown") && <div className="kw-toc-head"><b>{paged ? previewOutlineLabel : "目录"}</b></div>}{paged ? <DocumentOutline key={info?.noteId} navigation={previewNav?.noteId === info?.noteId ? outlineNavigation : null} unavailable={ownerDisabled || !!noteError} slides={false} onJump={(page, outlineId) => { if (!previewNav || previewNav.noteId !== info?.noteId) return; const entry = previewNav.outline.find(item => item.id === outlineId); setPreviewPage({ page, fraction: entry?.fraction, itemId: outlineId, sequence: ++previewJumpSequence.current, focus: tocPane.overlay }); if (tocPane.overlay) tocPane.setVisible(false); }} /> : (md || info?.kind === "markdown") ? <TocPanel key={current ?? 'empty'} toc={toc} onJump={jumpToHeading} /> : <p className="caption kp-outline-state">此文件没有可用目录。</p>}</div></aside>}</div></div><section className="kw-tool-workspace" hidden={activity==='outline'}><header className="kw-tool-head"><PaneToggle pane={treePane} label="知识工作区" className="icon-btn" controls={`kb-tree-${libId}`}><Icon name="panelLeft" size={14}/></PaneToggle><b>{({graph:'知识图谱',grant:'AI 授权',recycle:'回收站'}[manageView])}</b><span className="spacer"/><button className="btn sm" onClick={()=>{setActivity('outline');setDocPanel('doc');}}>返回文档</button></header><div className={`kw-tool-scroll${activity==='manage'&&manageView==='graph'?' kw-tool-scroll-graph':''}`}><div className={`kw-tool-content${activity==='manage'&&manageView==='graph'?' kw-tool-content-graph':''}`}>{activity === 'manage' && directorySourceError && <p className="kw-tool-lead" role="status">知识库源不可用。{directorySourceError.replace(/^[A-Z_]+:\s*/, '')}。恢复后自动重新读取。</p>}<div hidden aria-hidden="true"><KnowledgeIndexStatus libraryId={libId} visible={visible} disabled={ownerDisabled} onPublished={indexPublished}/></div>{activity==='manage'&&manageView==='recycle' && <div className="zy-recycle"><div className="zy-recycle-head"><span><button type="button" className="btn sm" disabled={!recycleItems.length} onClick={() => { if (!window.confirm("确定要恢复此页面吗？如果该页面的父页面也被删除，则需父页面恢复后才可看见此页面")) return; void Promise.all(recycleItems.map(item => api.kbRecycleRestore(libId, item.id))).then(() => loadRecycle()); }}>恢复</button> <button type="button" className="btn sm" disabled={!recycleItems.length} onClick={() => { if (!window.confirm("确定要彻底删除此页面吗?")) return; void Promise.all(recycleItems.map(item => api.kbRecyclePurge(libId, item.id))).then(() => loadRecycle()); }}>彻底删除</button></span><button type="button" className="btn sm primary" onClick={() => void loadRecycle()}>查询</button></div><table><thead><tr><th>名字</th><th>删除时间</th><th>操作人</th><th></th></tr></thead><tbody>{recycleItems.map(item => <tr key={item.id}><td>{item.name}</td><td>{new Date(item.deletedAt).toLocaleString()}</td><td>本人</td><td><button type="button" className="btn sm" onClick={() => { if (!window.confirm("确定要恢复此页面吗？如果该页面的父页面也被删除，则需父页面恢复后才可看见此页面")) return; void api.kbRecycleRestore(libId, item.id).then(() => { void directoryHandle.current?.refresh(""); void loadRecycle(); }); }}>恢复</button> <button type="button" className="btn sm" onClick={() => { if (!window.confirm("确定要彻底删除此页面吗?")) return; void api.kbRecyclePurge(libId, item.id).then(() => loadRecycle()); }}>彻底删除</button></td></tr>)}{!recycleItems.length && <tr><td colSpan={4}>回收站是空的</td></tr>}</tbody></table><button type="button" className="btn" onClick={() => {setDocPanel("doc");setActivity("outline");}}>返回文档</button></div>}<div hidden={activity!=='manage'||manageView!=='graph'}>{graphMounted && <Suspense fallback={null}><CardGraph libraryId={libId} visible={visible&&activity==='manage'&&manageView==='graph'} revision={searchEpoch} noteId={current} notePath={info?.relativeUri} onOpen={openGraphSource}/></Suspense>}</div><div hidden={activity!=='manage'||manageView!=='grant'}><div className='kw-tool-kicker'>管理 / AI 授权</div><h1>AI 授权</h1><p className='kw-tool-lead'>按项目分别选择读、写、删权限。默认全部关闭；写入需版本校验，删除进入回收站；AI 不能修改授权。</p>{library&&<GrantPanel library={library} disabled={ownerDisabled} visible={visible&&activity==='manage'&&manageView==='grant'}/>}</div></div></div></section></div>

    {zoomView && <Suspense fallback={null}><ImageZoomViewer items={zoomView.items} index={zoomView.index} origin={zoomView.origin} label="知识库图片查看" onIndexChange={index => setZoomView(view => view ? { ...view, index } : view)} onClose={() => setZoomView(null)} /></Suspense>}
    {migrate && <Modal title="迁移文档" onClose={() => setMigrate(null)} footer={<button className="btn" onClick={() => setMigrate(null)}>取消</button>}><p>选择目标文件夹。拖到目录上也会迁移。</p>{[{ relativeUri: "", title: "空间根" }, ...[...session.directory.entries.values()].filter(item => item.isDir)].map(item => <button className="btn" key={item.relativeUri || "root"} onClick={() => { void moveDoc(migrate, item.relativeUri); setMigrate(null); }}>{item.title || item.relativeUri}</button>)}</Modal>}
    {diagramParent !== null && <Modal title="新建绘图" onClose={() => setDiagramParent(null)}><p className="caption">选择绘图类型</p><div className="kd-choices"><button type="button" className="btn" onClick={() => nameDiagram(diagramParent, "mind")}>脑图 · 层级分支</button><button type="button" className="btn" onClick={() => nameDiagram(diagramParent, "flow")}>流程图 · 节点与连线</button></div></Modal>}
    {namePrompt && <Modal title={namePrompt.title} onClose={() => setNamePrompt(null)} footer={<><button className="btn" onClick={() => setNamePrompt(null)}>取消</button><button className="btn primary" onClick={() => void namePrompt.run(namePrompt.value).then(error => { if (error) setNamePrompt(current => current ? { ...current, error } : current); else setNamePrompt(null); }).catch(error => setNamePrompt(current => current ? { ...current, error: errorText(error) } : current))}>确定</button></>}><label>{namePrompt.label}</label><input className="input" autoFocus value={namePrompt.value} placeholder={namePrompt.label} onChange={event => setNamePrompt(current => current ? { ...current, value: event.target.value, error: "" } : current)} /><small className="kw-error-text">{namePrompt.error}</small></Modal>}
    {linkCandidates && <Modal title="选择要打开的文件" onClose={() => { linkIntent.current++; setLinkCandidates(null); }} footer={<button type="button" className="btn" onClick={() => { linkIntent.current++; setLinkCandidates(null); }}>取消</button>}>{linkCandidates.items.map(candidate => <button type="button" className="kw-candidate" key={candidate.path} onClick={() => { if (session.current !== linkCandidates.source || linkIntent.current !== linkCandidates.intent) return; openDocumentLink({ name: candidate.title, heading: linkCandidates.heading, state: 'resolved', targetPath: candidate.path, targetNoteId: candidate.noteId }); }}><b>{candidate.title}</b><span className="path">{candidate.path}</span></button>)}</Modal>}
    {refOpen && info && visible && <ReferenceDialog libId={libId} noteId={info.noteId} title={info.title} onClose={() => setRefOpen(false)} />}
  </div>;
}

/** 不凭空注入其它会话，也不调用模型：只进入现有获授权项目，由其 @ 引用入口复检权限。 */
function ReferenceDialog({ libId, noteId, title, onClose }: { libId: string; noteId: string; title: string; onClose: () => void }) {
  const { go } = useApp();
  const [projects, setProjects] = useState<Project[] | null>(null);
  const [error, setError] = useState<string | null>(null);
  useEffect(() => {
    let alive = true;
    Promise.all([api.listProjects(), api.kbGrants()]).then(([ps, gs]) => { if (alive) setProjects(ps.filter(p => gs.some(g => g.projectId === p.id && g.libraryId === libId && g.readAllowed))); }).catch(e => { if (alive) setError(errorText(e)); });
    return () => { alive = false; };
  }, [libId]);
  return <div className="kb-dialog"><Modal title="引用到项目会话" width={620} onClose={onClose}><div className="kb-grant-box"><b>{title}</b><p className="mono small">{libId} / {noteId}</p><p className="muted small">仅列已授权项目。进入后，在 AI 输入框的 @ 知识入口选择该文件；本按钮不自动发送消息、不将正文注入会话。</p>{error ? <p role="alert">授权读取失败：{error}</p> : projects === null ? <p>授权加载中…</p> : projects.length === 0 ? <Empty title="没有可引用的项目" desc="先在授权管理中授予项目只读访问权。" /> : projects.map(p => <button className="btn" key={p.id} onClick={() => { onClose(); go({ page: "project", projectId: p.id, tab: "code" }); }}>前往「{p.name}」引用</button>)}</div></Modal></div>;
}
