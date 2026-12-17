// CR-137 / FEAT-045：知识卡片星链。卡片是唯一图节点；实体只作卡片标签。
// 数据来自 kb_cards_graph（卡片文件为权威，SQLite 为投影）。
import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import {
  kbCardCreate, kbCardDelete, kbCardPromoteEntities, kbCardRestore, kbCardRecycleList, kbCardReviewQueue, kbCardSetStatus, kbCardsGraph, kbCardHubMembers, kbCardHubSet,
  kbCardsExtractModel, kbCardsFaces, kbCardsQuality, kbCardsSearch, kbCardsAutoRun, kbCardRecheck,
  type CardFaces, type CardQuality, type CardSearchResult,
  type AutoRunSummary, type CardInput, type CardLink, type CardType, type KnowledgeCard,
} from '../../api/knowledge-cards';
import './card-graph.css';

const TYPE_META: Record<CardType, { label: string; color: string }> = {
  claim: { label: '主张', color: 'var(--primary)' },
  method: { label: '方法', color: 'var(--violet)' },
  case: { label: '案例', color: 'var(--teal)' },
  data: { label: '数据', color: 'var(--warning)' },
  concept: { label: '概念', color: 'var(--success)' },
  question: { label: '问题', color: 'var(--danger)' },
};
const TYPE_ORDER: CardType[] = ['claim', 'method', 'case', 'data', 'concept', 'question'];
const PREDICATE_LABEL: Record<string, string> = {
  supports: '支持', contradicts: '矛盾', qualifies: '限定适用', rebuts: '反驳',
  exemplifies: '例证', counterexample: '反例', uses_method: '使用方法', applied_to: '应用于',
  measured_by: '以…度量', provides_data_for: '提供数据', part_of: '属于', prerequisite: '前置依赖',
  step_of: '步骤', defines: '定义', specializes: '特化', generalizes: '泛化',
  contrasts_with: '对比', supersedes: '取代', derived_from: '派生自', merged_from: '合并自',
};
const INVERSE: Record<string, string> = {
  uses_method: '被使用', provides_data_for: '被引为数据', supports: '被支持',
  qualifies: '被限定', exemplifies: '被例证', derived_from: '派生出了',
  specializes: '被特化', prerequisite: '前置依赖',
};
const lastRechecks = new Map<string, { revision: string; at: number }>();
const isDenied = (error: unknown) => String(error).includes('KB_ACCESS_DENIED');

export interface CardGraphProps {
  libraryId: string;
  visible?: boolean;
  revision?: string | number;
  noteId?: string | null;
  notePath?: string | null;
  onOpen?: (noteId: string, path: string) => void;
}

type Point3 = [number, number, number];

function hash(text: string) {
  let value = 2166136261;
  for (const ch of text) value = Math.imul(value ^ ch.charCodeAt(0), 16777619);
  return value >>> 0;
}

function layout(cards: KnowledgeCard[]) {
  const hubs = cards.filter(card => card.cardType === 'method' || card.cardType === 'concept');
  const hubIds = new Set(hubs.map(card => card.cardId));
  const hubPosition = new Map<string, Point3>();
  hubs.forEach((hub, index) => {
    if (index === 0) hubPosition.set(hub.cardId, [0, 18, 0]);
    else {
      const angle = -2.4 + (index - 1) * (Math.PI * 2 / Math.max(1, hubs.length - 1));
      hubPosition.set(hub.cardId, [Math.cos(angle) * 138, Math.sin(angle) * 74 + 8, Math.sin(angle) * 92]);
    }
  });
  const positions = new Map<string, Point3>();
  for (const card of cards) {
    const fixed = hubPosition.get(card.cardId);
    if (fixed) { positions.set(card.cardId, fixed); continue; }
    const owner = card.hubIds.find(id => hubIds.has(id)) ?? hubs[0]?.cardId;
    const base = owner ? hubPosition.get(owner) ?? [0, 0, 0] : [0, 0, 0];
    const seed = hash(card.cardId);
    const angle = (seed % 6283) / 1000;
    const radius = 58 + (seed % 37);
    positions.set(card.cardId, [
      base[0] + Math.cos(angle) * radius,
      base[1] + Math.sin(angle * 1.7) * radius * 0.72,
      base[2] + Math.sin(angle) * radius,
    ]);
  }
  return { positions, hubIds };
}

export function CardGraph({ libraryId, visible = true, revision, noteId, notePath, onOpen }: CardGraphProps) {
  const [graph, setGraph] = useState<{ cards: KnowledgeCard[]; links: CardLink[] } | null>(null);
  const [pending, setPending] = useState(true);
  const [error, setError] = useState<{ kind: 'error' | 'denied'; message: string } | null>(null);
  const [selected, setSelected] = useState<string | null>(null);
  const [hovered, setHovered] = useState<string | null>(null);
  const [queueOpen, setQueueOpen] = useState(false);
  const [queue, setQueue] = useState<KnowledgeCard[]>([]);
  const [members, setMembers] = useState<{ hub: KnowledgeCard; items: KnowledgeCard[] } | null>(null);
  const [creating, setCreating] = useState(false);
  const [quality, setQuality] = useState<CardQuality | null>(null);
  const [faces, setFaces] = useState<CardFaces | null>(null);
  const [searchText, setSearchText] = useState('');
  const [searchResult, setSearchResult] = useState<CardSearchResult | null>(null);
  const [notice, setNotice] = useState('');
  const [recycle, setRecycle] = useState<KnowledgeCard[] | null>(null);
  const [busy, setBusy] = useState(false);
  const [formError, setFormError] = useState('');
  const [refresh, setRefresh] = useState(0);
  const [entityFilter, setEntityFilter] = useState<string | null>(null);
  const [view, setView] = useState({ yaw: -0.42, pitch: 0.24, dist: 430 });
  // CR-142 第 2 条：打开视图后自动增量整理与锚点复核。
  const [autoState, setAutoState] = useState<{ phase: 'running'|'cancelling'|'done'|'cancelled'|'failed'; done: number; total: number; created: number; failed: number; remaining: number; error: string } | null>(null);
  const [autoSeconds, setAutoSeconds] = useState(0);
  const [autoRequest, setAutoRequest] = useState(0);
  const autoTask = useRef<{ library: string; runId: string; controller: AbortController } | null>(null);
  const scrollTimers = useRef(new Map<HTMLElement, ReturnType<typeof setTimeout>>());
  const scrollPositions = useRef(new WeakMap<HTMLElement, [number, number]>());
  const host = useRef<HTMLDivElement>(null);
  const canvas = useRef<HTMLCanvasElement>(null);
  const viewRef = useRef(view);
  viewRef.current = view;
  const dragRef = useRef<{ x: number; y: number; yaw: number; pitch: number } | null>(null);

  const load = useCallback(async (alive: () => boolean) => {
    setPending(true);
    try {
      const data = await kbCardsGraph(libraryId);
      if (!alive()) return false;
      setGraph({ cards: data.cards, links: data.links });
      void kbCardReviewQueue(libraryId).then(data => { if (alive()) setQueue(data); }).catch(() => { if (alive()) setQueue([]); });
      setError(null);
      setSelected(current => (current && data.cards.some(card => card.cardId === current) ? current : null));
      return true;
    } catch (reason) {
      if (!alive()) return false;
      if (isDenied(reason)) { setGraph(null); setSelected(null); }
      setError({ kind: isDenied(reason) ? 'denied' : 'error', message: String(reason) });
      return false;
    } finally {
      if (alive()) setPending(false);
    }
  }, [libraryId]);

  useEffect(() => {
    if (!visible || refresh === 0) return;
    let alive = true;
    void load(() => alive);
    return () => { alive = false; };
  }, [refresh, load, visible]);

  useEffect(() => {
    if (autoState?.phase !== 'running' && autoState?.phase !== 'cancelling') return;
    const started = performance.now();
    setAutoSeconds(0);
    const timer = setInterval(() => setAutoSeconds(Math.floor((performance.now() - started) / 1000)), 1000);
    return () => clearInterval(timer);
  }, [autoState?.phase === 'running' || autoState?.phase === 'cancelling']);

  // One opening/manual request is exactly one bounded backend round. File
  // fingerprints decide incrementality; UI lifecycle never marks a document done.
  useEffect(() => {
    if (!visible) return;
    let alive = true;
    const controller = new AbortController();
    const runId = crypto.randomUUID();
    setAutoState(null);
    setQuality(null); setQueue([]); setSelected(null); setNotice('');
    void (async () => {
      if (!await load(() => alive) || !alive) return;
      try {
        const key = String(revision ?? '');
        const last = lastRechecks.get(libraryId);
        if (!last || key !== last.revision || !key || Date.now() - last.at >= 10 * 60_000) {
          try {
            const check = await kbCardRecheck(libraryId);
            if (!alive) return;
            if (!check.failed) lastRechecks.set(libraryId, { revision: key, at: Date.now() });
            if (check.relocated || check.stale) await load(() => alive);
          } catch (reason) {
            if (isDenied(reason)) throw reason;
            // The existing graph remains usable; extraction has independent
            // authorization and per-document failure accounting.
          }
        }
        if (!alive) return;
        autoTask.current = { library: libraryId, runId, controller };
        setAutoState({ phase: 'running', done: 0, total: 0, created: 0, failed: 0, remaining: 0, error: '' });
        const apply = (result: AutoRunSummary) => {
          if (!alive) return;
          setAutoState(current => ({ phase: current?.phase === 'cancelling' ? 'cancelling' : 'running', done: result.documentsAttempted, total: result.documentsTotal - result.documentsSkipped, created: result.created, failed: result.failed.length, remaining: result.documentsRemaining, error: '' }));
          if (result.documentsDone) void load(() => alive);
        };
        const result = await kbCardsAutoRun(libraryId, runId, apply, undefined, controller.signal);
        if (!alive) return;
        if (autoTask.current?.runId === runId) autoTask.current = null;
        setAutoState({ phase: result.cancelled ? 'cancelled' : 'done', done: result.documentsAttempted, total: result.documentsTotal - result.documentsSkipped, created: result.created, failed: result.failed.length, remaining: result.documentsRemaining, error: '' });
        await load(() => alive);
      } catch (reason) {
        if (!alive) return;
        if (isDenied(reason)) { setGraph(null); setSelected(null); setError({ kind: 'denied', message: String(reason) }); setAutoState(null); }
        else setAutoState(current => ({ phase: String(reason).includes('KB_CARD_CANCELLED') ? 'cancelled' : 'failed', done: current?.done ?? 0, total: current?.total ?? 0, created: current?.created ?? 0, failed: current?.failed ?? 0, remaining: current?.remaining ?? 0, error: String(reason) }));
      } finally {
        if (autoTask.current?.runId === runId) autoTask.current = null;
      }
    })();
    return () => { alive = false; controller.abort(); };
  }, [visible, libraryId, revision, autoRequest, load]);

  useEffect(() => () => { for (const timer of scrollTimers.current.values()) clearTimeout(timer); scrollTimers.current.clear(); }, []);
  const cancelAuto = () => {
    const task = autoTask.current;
    if (!task) return;
    setAutoState(current => current ? { ...current, phase: 'cancelling' } : current);
    task.controller.abort();
  };
  const runAuto = () => { if (!autoTask.current) setAutoRequest(value => value + 1); };
  const onScroll = (event: React.UIEvent<HTMLElement>) => {
    const target = event.target;
    if (!(target instanceof HTMLElement) || !target.matches('.cg-body,.cg-panel-body,.cg-dialog-body')) return;
    const previous = scrollPositions.current.get(target) ?? [0, 0];
    if (previous[0] === target.scrollTop && previous[1] === target.scrollLeft) return;
    scrollPositions.current.set(target, [target.scrollTop, target.scrollLeft]);
    target.classList.add('scrolling');
    clearTimeout(scrollTimers.current.get(target));
    scrollTimers.current.set(target, setTimeout(() => { target.classList.remove('scrolling'); scrollTimers.current.delete(target); }, 700));
  };

  const active = useMemo(() => {
    const cards = graph?.cards ?? [];
    if (!entityFilter) return cards;
    const hit = new Set(cards.filter(card => card.entities.some(name => name === entityFilter)).map(card => card.cardId));
    for (const card of cards) {
      if (card.hubIds.some(id => hit.has(id))) hit.add(card.cardId);
      if ((card.cardType === 'method' || card.cardType === 'concept') && cards.some(item => hit.has(item.cardId) && item.hubIds.includes(card.cardId))) hit.add(card.cardId);
    }
    return cards.filter(card => hit.has(card.cardId));
  }, [graph, entityFilter]);

  const { positions, hubIds } = useMemo(() => layout(active), [active]);
  const selectedCard = active.find(card => card.cardId === selected) ?? queue.find(card => card.cardId === selected) ?? null;
  const relations = useMemo(() => {
    if (!selectedCard || !graph) return [];
    return graph.links.filter(link => link.fromCardId === selectedCard.cardId || link.toCardId === selectedCard.cardId);
  }, [graph, selectedCard]);

  useEffect(() => {
    const element = canvas.current;
    const container = host.current;
    if (!element || !container) return;
    const draw = () => {
      const box = container.getBoundingClientRect();
      const dpr = Math.min(2, window.devicePixelRatio || 1);
      const width = Math.max(1, box.width), height = Math.max(1, box.height);
      element.width = Math.round(width * dpr);
      element.height = Math.round(height * dpr);
      const ctx = element.getContext('2d');
      if (!ctx) return;
      ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
      ctx.clearRect(0, 0, width, height);
      const points = new Map<string, { x: number; y: number; scale: number; depth: number }>();
      const cosY = Math.cos(view.yaw), sinY = Math.sin(view.yaw), cosP = Math.cos(view.pitch), sinP = Math.sin(view.pitch);
      const project = (point: Point3) => {
        let x = point[0] * cosY - point[2] * sinY;
        let z = point[0] * sinY + point[2] * cosY;
        let y = point[1] * cosP - z * sinP;
        z = point[1] * sinP + z * cosP;
        const depth = view.dist + z;
        const factor = (Math.min(width, height) * 1.16) / Math.max(60, depth);
        return { x: width / 2 + x * factor, y: height / 2 - y * factor, scale: factor, depth };
      };
      for (const card of active) {
        const point = positions.get(card.cardId);
        if (point) points.set(card.cardId, project(point));
      }
      // UI-CR137-v3 微星：普通卡直径 4px、枢纽 7px；景深只在 88%～112% 内变化，不随相机缩放膨胀。
      const nodeRadius = (card: KnowledgeCard) => {
        const point = points.get(card.cardId);
        const base = hubIds.has(card.cardId) ? 3.5 : 2;
        return base * Math.max(0.88, Math.min(1.12, view.dist / Math.max(60, point?.depth ?? view.dist)));
      };
      // edges
      for (const link of graph?.links ?? []) {
        const a = points.get(link.fromCardId), b = points.get(link.toCardId);
        if (!a || !b) continue;
        ctx.strokeStyle = link.predicate === 'contradicts' ? 'rgba(217,59,59,.72)' : 'rgba(134,144,156,.5)';
        ctx.lineWidth = link.predicate === 'contradicts' ? 1.4 : 1;
        ctx.setLineDash(link.predicate === 'contradicts' ? [5, 4] : []);
        ctx.beginPath(); ctx.moveTo(a.x, a.y); ctx.lineTo(b.x, b.y); ctx.stroke();
        ctx.setLineDash([]);
        const midX = (a.x + b.x) / 2, midY = (a.y + b.y) / 2, angle = Math.atan2(b.y - a.y, b.x - a.x), size = 3.4;
        ctx.fillStyle = link.predicate === 'contradicts' ? 'rgba(217,59,59,.85)' : 'rgba(134,144,156,.75)';
        ctx.beginPath();
        ctx.moveTo(midX + Math.cos(angle) * size, midY + Math.sin(angle) * size);
        ctx.lineTo(midX + Math.cos(angle + 2.5) * size * 0.85, midY + Math.sin(angle + 2.5) * size * 0.85);
        ctx.lineTo(midX + Math.cos(angle - 2.5) * size * 0.85, midY + Math.sin(angle - 2.5) * size * 0.85);
        ctx.closePath(); ctx.fill();
      }
      // nodes
      const ordered = [...points.entries()].sort((left, right) => left[1].depth - right[1].depth);
      for (const [cardId, point] of ordered) {
        const card = active.find(item => item.cardId === cardId);
        if (!card) continue;
        const token = TYPE_META[card.cardType]?.color ?? 'var(--primary)';
        const color = getComputedStyle(container).getPropertyValue(token.slice(4, -1)).trim() || '#1f5ee6';
        const radius = nodeRadius(card);
        ctx.fillStyle = color; ctx.beginPath(); ctx.arc(point.x, point.y, radius, 0, Math.PI * 2); ctx.fill();
        const ring = cardId === selected ? 1.05 : cardId === hovered ? 0.85 : 0;
        if (ring) { ctx.strokeStyle = color; ctx.lineWidth = ring; ctx.beginPath(); ctx.arc(point.x, point.y, radius + 3, 0, Math.PI * 2); ctx.stroke(); }
      }
      // labels
      const orderedLabels = [...points.entries()]
        .map(([cardId, point]) => ({ card: active.find(item => item.cardId === cardId)!, point }))
        .filter(item => item.card)
        .sort((left, right) => Number(hubIds.has(right.card.cardId)) - Number(hubIds.has(left.card.cardId)) || nodeRadius(right.card) - nodeRadius(left.card));
      const limit = width < 560 ? 5 : width < 900 ? 9 : 12;
      const placed: { x: number; y: number; w: number }[] = [];
      ctx.font = '650 11px -apple-system, "Segoe UI", "Microsoft YaHei", sans-serif';
      ctx.textAlign = 'center';
      for (const item of orderedLabels) {
        if (placed.length >= limit) break;
        const label = item.card.title.length > 14 ? `${item.card.title.slice(0, 14)}…` : item.card.title;
        const widthText = Math.min(150, label.length * 11.5 + 8);
        const y = item.point.y + nodeRadius(item.card) + 15;
        if (placed.some(other => Math.abs(other.y - y) < 21 && Math.abs(other.x - item.point.x) < (other.w + widthText) / 2 + 8)) continue;
        placed.push({ x: item.point.x, y, w: widthText });
        ctx.fillStyle = getComputedStyle(container).getPropertyValue('--ink').trim() || '#1a1f27';
        ctx.fillText(label, item.point.x, y);
      }
    };
    draw();
    const observer = new ResizeObserver(draw);
    observer.observe(container);
    const themeObserver = new MutationObserver(draw);
    themeObserver.observe(document.documentElement, { attributes: true, attributeFilter: ['data-theme', 'class', 'style'] });
    return () => { observer.disconnect(); themeObserver.disconnect(); };
  }, [active, positions, graph, selected, hovered, view, hubIds, entityFilter]);

  useEffect(() => {
    const element = canvas.current;
    if (!element) return;
    const pick = (event: PointerEvent) => {
      const box = element.getBoundingClientRect();
      const x = event.clientX - box.left, y = event.clientY - box.top;
      const current = viewRef.current;
      const cosY = Math.cos(current.yaw), sinY = Math.sin(current.yaw), cosP = Math.cos(current.pitch), sinP = Math.sin(current.pitch);
      let best: string | null = null, bestDistance = Infinity;
      const reach = event.pointerType === 'touch' ? 22 : 11;
      for (const card of active) {
        const point = positions.get(card.cardId);
        if (!point) continue;
        let px = point[0] * cosY - point[2] * sinY;
        let pz = point[0] * sinY + point[2] * cosY;
        let py = point[1] * cosP - pz * sinP;
        pz = point[1] * sinP + pz * cosP;
        const depth = current.dist + pz;
        const factor = (Math.min(box.width, box.height) * 1.16) / Math.max(60, depth);
        const sx = box.width / 2 + px * factor, sy = box.height / 2 - py * factor;
        const distance = Math.hypot(sx - x, sy - y);
        if (distance < reach && distance < bestDistance) { best = card.cardId; bestDistance = distance; }
      }
      return best;
    };
    const down = (event: PointerEvent) => { dragRef.current = { x: event.clientX, y: event.clientY, yaw: viewRef.current.yaw, pitch: viewRef.current.pitch }; element.setPointerCapture(event.pointerId); setHovered(null); element.style.cursor = 'grabbing'; };
    const move = (event: PointerEvent) => {
      const dragging = dragRef.current;
      if (dragging) {
        setView(current => ({ ...current, yaw: dragging.yaw + (event.clientX - dragging.x) * 0.0075, pitch: Math.max(-1.2, Math.min(1.2, dragging.pitch + (event.clientY - dragging.y) * 0.006)) }));
        return;
      }
      const hit = pick(event);
      setHovered(current => current === hit ? current : hit);
      element.style.cursor = hit ? 'pointer' : 'grab';
    };
    const up = (event: PointerEvent) => {
      const dragging = dragRef.current;
      dragRef.current = null;
      element.style.cursor = 'grab';
      if (!dragging) return;
      if (Math.hypot(event.clientX - dragging.x, event.clientY - dragging.y) > 3) return;
      setSelected(pick(event));
    };
    const cancel = () => { dragRef.current = null; setHovered(null); element.style.cursor = 'grab'; };
    const leave = () => { if (!dragRef.current) { setHovered(null); element.style.cursor = 'grab'; } };
    const wheel = (event: WheelEvent) => { event.preventDefault(); setView(current => ({ ...current, dist: Math.max(240, Math.min(1100, current.dist + event.deltaY * 0.55)) })); };
    element.addEventListener('pointerdown', down);
    element.addEventListener('pointermove', move);
    element.addEventListener('pointerup', up);
    element.addEventListener('pointercancel', cancel);
    element.addEventListener('pointerleave', leave);
    element.addEventListener('wheel', wheel, { passive: false });
    return () => {
      element.removeEventListener('pointerdown', down);
      element.removeEventListener('pointermove', move);
      element.removeEventListener('pointerup', up);
      element.removeEventListener('pointercancel', cancel);
      element.removeEventListener('pointerleave', leave);
      element.removeEventListener('wheel', wheel);
    };
  }, [active, positions]);

  const openQueue = async () => {
    setQueueOpen(true);
    try { setQueue(await kbCardReviewQueue(libraryId)); } catch { setQueue([]); }
  };

  const openMembers = async (hub: KnowledgeCard) => {
    try { setMembers({ hub, items: await kbCardHubMembers(libraryId, hub.cardId) }); } catch { setMembers({ hub, items: [] }); }
  };

  const runModelExtract = async () => {
    setBusy(true); setNotice('');
    try {
      const summary = await kbCardsExtractModel(libraryId, noteId ?? null);
      setNotice(`模型生成 ${summary.created} 张候选卡${summary.skipped ? `，跳过 ${summary.skipped} 张` : ''}`);
      setRefresh(value => value + 1);
    } catch (reason) { setNotice(String(reason).replace(/^[A-Z_]+:\s*/, '')); }
    finally { setBusy(false); }
  };
  const runSearch = async () => {
    if (!searchText.trim()) { setSearchResult(null); return; }
    try { setSearchResult(await kbCardsSearch(libraryId, searchText.trim())); } catch { setSearchResult({ query: searchText, hubs: [], cards: [], fallback: true }); }
  };
  const openRecycle = async () => {
    try { setRecycle(await kbCardRecycleList(libraryId)); } catch { setRecycle([]); }
  };
  const promoteEntities = async () => {
    setBusy(true); setNotice('');
    try { const summary = await kbCardPromoteEntities(libraryId); setNotice(`已生成 ${summary.created} 张概念卡候选`); setRefresh(value => value + 1); }
    catch (reason) { setNotice(String(reason).replace(/^[A-Z_]+:\s*/, '')); }
    finally { setBusy(false); }
  };
  const openFaces = async () => {
    try { setFaces(await kbCardsFaces(libraryId)); } catch { setFaces(null); }
  };
  const openQuality = async () => {
    try { setQuality(await kbCardsQuality(libraryId)); } catch { setQuality(null); }
  };

  const submit = async (input: CardInput) => {
    setBusy(true); setFormError('');
    try {
      await kbCardCreate(libraryId, input);
      setCreating(false);
      setRefresh(value => value + 1);
    } catch (reason) {
      setFormError(String(reason).replace(/^[A-Z_]+:\s*/, ''));
    } finally { setBusy(false); }
  };

  if (!visible) return null;
  const title = pending && !graph ? '正在读取卡片…' : error ? (error.kind === 'denied' ? '当前无权查看这个知识库的卡片。' : '暂时无法读取卡片图。') : null;
  return <section className="card-graph" ref={host} aria-label="知识卡片图" onScrollCapture={onScroll}>
    <canvas ref={canvas} tabIndex={0} aria-label="知识卡片星链：拖动旋转，滚轮缩放，点击卡片查看详情" onKeyDown={event => {
      if (event.key === 'Escape') { setSelected(null); return; }
      if (event.key === 'Enter' || event.key.startsWith('Arrow')) { event.preventDefault(); const index = active.findIndex(card => card.cardId === selected); const direction = event.key === 'ArrowLeft' || event.key === 'ArrowUp' ? -1 : 1; setSelected(active[(index + direction + active.length) % active.length]?.cardId ?? null); }
    }} />
    {error?.kind !== 'denied' && <div className="cg-top">
      <div className="cg-title">知识卡片图<span>实体已并入卡片</span></div>
      <div className="cg-legend" role="group" aria-label="按类型筛选">{TYPE_ORDER.map(type => <span key={type}><i style={{ background: TYPE_META[type].color }} />{TYPE_META[type].label}</span>)}</div>
      <input className="cg-search" value={searchText} placeholder="搜卡片或方法…" onChange={event => setSearchText(event.target.value)} onKeyDown={event => { if (event.key === 'Enter') void runSearch(); }} aria-label="检索卡片" />
      <button type="button" className="btn sm cg-review" onClick={runAuto} disabled={busy || autoState?.phase === 'running' || autoState?.phase === 'cancelling'}>自动整理</button>
      <button type="button" className="btn sm cg-review" onClick={() => void runModelExtract()} disabled={busy}>模型抽取</button>
      <button type="button" className="btn sm cg-review" onClick={() => void openFaces()}>面</button>
      <button type="button" className="btn sm cg-review" onClick={() => void openQuality()}>质量</button>
      <button type="button" className="btn sm cg-review" onClick={() => void openQueue()}>待审阅<b>{queue.length || ''}</b></button>
      <button type="button" className="btn sm cg-review" onClick={() => void openRecycle()}>回收站</button>
    </div>}
    {notice && !autoState && <div className="cg-notice" role="status">{notice}<button type="button" aria-label="关闭提示" onClick={() => setNotice('')}>×</button></div>}
    {autoState && (autoState.phase === 'running' || autoState.phase === 'cancelling') && <div className="cg-notice" data-kind="auto" role="status">
      <span className="cg-spin" aria-hidden="true" />
      <span>正在自动整理卡片 · <b>{autoState.done}/{autoState.total || '…'}</b> 篇</span>
      <span className="cg-elapsed" aria-hidden="true">{`已等待 ${autoSeconds} 秒`}</span>
      <span className="spacer" />
      <button type="button" className="btn sm" onClick={cancelAuto} disabled={autoState.phase === 'cancelling'}>{autoState.phase === 'cancelling' ? '正在取消…' : '取消整理'}</button>
    </div>}
    {autoState && autoState.phase !== 'running' && autoState.phase !== 'cancelling' && <div className="cg-notice" data-kind="auto" role="status">
      {autoState.phase === 'cancelled'
        ? <span>已取消整理，已生成的 {autoState.created} 张卡片保留</span>
        : autoState.phase === 'failed'
          ? <span>本轮 {autoState.failed || 1} 篇文档整理失败：{autoState.error.replace(/^[A-Z_]+:\s*/, '')}</span>
          : <span>{autoState.remaining > 0 ? `已整理 ${autoState.done} 篇，剩余 ${autoState.remaining} 篇将在下次继续` : autoState.done > 0 ? `已自动整理 ${autoState.done} 篇，生成 ${autoState.created} 张卡片` : '卡片已是最新'}{autoState.failed ? `；本轮 ${autoState.failed} 篇文档整理失败` : ''}</span>}
      <span className="spacer" />
      {(autoState.phase === 'cancelled' || autoState.remaining > 0) && <button type="button" className="btn sm" onClick={runAuto}>继续整理</button>}
      {autoState.failed > 0 && <button type="button" className="btn sm" onClick={() => void openQuality()}>在质量看板查看</button>}
      <button type="button" className="btn sm" onClick={() => setAutoState(null)}>关闭</button>
    </div>}
    {searchResult && <aside className="cg-panel" aria-label="卡片检索结果">
      <header><h2>检索 · {searchResult.query}</h2><button type="button" className="btn sm" aria-label="关闭检索结果" onClick={() => setSearchResult(null)}>×</button></header>
      <div className="cg-panel-body">
        {searchResult.fallback && <p className="caption">未命中枢纽卡，已回退到卡片/切片检索。</p>}
        {searchResult.cards.length ? <ul>{searchResult.cards.map(card => <li key={card.cardId}><button type="button" onClick={() => { setSelected(card.cardId); setSearchResult(null); }}>{card.title}<small>{TYPE_META[card.cardType].label}卡 · {card.status}{searchResult.hubs.some(hub => hub.cardId === card.cardId) ? ' · 枢纽' : ''}</small></button></li>)}</ul> : <p className="caption">没有命中的卡片。</p>}
      </div>
    </aside>}
    {entityFilter && <div className="cg-filter"><span>只看提到「{entityFilter}」的卡片</span><button type="button" aria-label="清除实体筛选" onClick={() => setEntityFilter(null)}>×</button></div>}
    {title && <div className="cg-state" role={error ? 'alert' : 'status'}><p>{title}</p>{error?.kind === 'error' && <button type="button" className="btn sm" onClick={() => setRefresh(value => value + 1)}>重试</button>}</div>}
    {!pending && !error && !active.length && <div className="cg-state" role="status"><p>还没有卡片。</p><p className="caption">打开视图会自动整理，无需手动抽取。</p></div>}
    {error?.kind !== 'denied' && <button type="button" className="btn sm cg-create" disabled={!noteId} title={noteId ? '用当前文档新建卡片' : '先在左侧目录选择一篇文档'} onClick={() => setCreating(true)}>新建卡片</button>}
    {selectedCard && <aside className="cg-sheet" aria-label="卡片详情">
      <header><h2>{selectedCard.title}</h2><button type="button" className="btn sm" aria-label="关闭卡片详情" onClick={() => setSelected(null)}>×</button></header>
      <div className="cg-body">
        <p className="cg-meta">{TYPE_META[selectedCard.cardType].label}卡 · {({ active: '生效', stale: '证据已过期', proposed: '待接受', draft: '草稿', superseded: '已被取代', retracted: '已撤回' })[selectedCard.status]}{selectedCard.hubIds.length ? ' · 枢纽成员' : ''}</p>
        {selectedCard.status === 'stale' && <p><span className="cg-stale">⚠ 证据已过期</span></p>}
        {selectedCard.qualifier && <p className="cg-qualifier">成立条件 <b>{selectedCard.qualifier}</b></p>}
        <p>{selectedCard.body}</p>
        {!!selectedCard.entities.length && <div className="cg-entities"><span>提到的实体</span>{selectedCard.entities.map(name => <button type="button" key={name} aria-pressed={entityFilter === name} onClick={() => setEntityFilter(entityFilter === name ? null : name)}>{name}</button>)}</div>}
        {!!relations.length && <><h3>关系</h3><ul className="cg-links">{relations.map(link => {
          const outgoing = link.fromCardId === selectedCard.cardId;
          const other = active.find(card => card.cardId === (outgoing ? link.toCardId : link.fromCardId));
          const label = outgoing ? PREDICATE_LABEL[link.predicate] ?? link.predicate : INVERSE[link.predicate] ?? PREDICATE_LABEL[link.predicate] ?? link.predicate;
          return <li key={link.linkId}><button type="button" onClick={() => setSelected(other?.cardId ?? null)}>{outgoing ? '→' : '←'} {label} {other?.title ?? '（目标已不存在）'}<small>{link.rationale}</small></button></li>;
        })}</ul></>}
        {!!selectedCard.anchors.length && <><h3>证据</h3>{selectedCard.anchors.map(anchor => <div key={anchor.anchorId} className="cg-anchor"><p>{anchor.relativeUri}</p><blockquote>{anchor.quote}</blockquote>{onOpen && <button type="button" className="btn sm" onClick={() => onOpen(anchor.noteId, anchor.relativeUri)}>打开原文位置</button>}</div>)}</>}
        <div className="cg-actions">
          {selectedCard.status === 'proposed' && <><button type="button" className="btn sm primary" disabled={busy} onClick={() => { setBusy(true); void kbCardSetStatus(libraryId, selectedCard.cardId, 'active').then(() => setRefresh(value => value + 1)).finally(() => setBusy(false)); }}>接受卡片</button><button type="button" className="btn sm" disabled={busy} onClick={() => { setBusy(true); void kbCardSetStatus(libraryId, selectedCard.cardId, 'retracted').then(() => setRefresh(value => value + 1)).finally(() => setBusy(false)); }}>拒绝</button></>}
          {hubIds.has(selectedCard.cardId) && <button type="button" className="btn sm" onClick={() => void openMembers(selectedCard)}>管理枢纽成员</button>}
          <button type="button" className="btn sm" onClick={() => { if (window.confirm('删除这张卡片？会进入卡片回收站，可恢复。')) { void kbCardDelete(libraryId, selectedCard.cardId).then(() => { setSelected(null); setRefresh(value => value + 1); }); } }}>删除卡片</button>
        </div>
      </div>
    </aside>}
    {queueOpen && <aside className="cg-panel" aria-label="待审阅卡片">
      <header><h2>待审阅卡片 {queue.length ? `· ${queue.length}` : ''}</h2><button type="button" className="btn sm" aria-label="关闭待审阅" onClick={() => setQueueOpen(false)}>×</button></header>
      <div className="cg-panel-body">{queue.length ? <ul>{queue.map(card => <li key={card.cardId}><button type="button" onClick={() => { setSelected(card.cardId); setQueueOpen(false); }}>{card.title}<small>{TYPE_META[card.cardType].label}卡 · {card.relativeUri}</small></button><button type="button" className="btn sm" onClick={() => { void kbCardSetStatus(libraryId, card.cardId, 'active').then(() => { setQueue(items => items.filter(item => item.cardId !== card.cardId)); setRefresh(value => value + 1); }); }}>接受</button></li>)}</ul> : <p className="caption">没有待审阅的候选卡。</p>}</div>
    </aside>}
    {recycle && <aside className="cg-panel" aria-label="卡片回收站">
      <header><h2>卡片回收站</h2><button type="button" className="btn sm" aria-label="关闭卡片回收站" onClick={() => setRecycle(null)}>×</button></header>
      <div className="cg-panel-body">{recycle.length ? <ul>{recycle.map(card => <li key={card.cardId}><button type="button" onClick={() => { setSelected(card.cardId); setRecycle(null); }}>{card.title}<small>{TYPE_META[card.cardType].label}卡 · 已删除</small></button><button type="button" className="btn sm" onClick={() => { void kbCardRestore(libraryId, card.cardId).then(() => { setRecycle(items => items ? items.filter(item => item.cardId !== card.cardId) : items); setRefresh(value => value + 1); }); }}>恢复</button></li>)}</ul> : <p className="caption">回收站是空的。</p>}</div>
    </aside>}
    {faces && <aside className="cg-panel" aria-label="枢纽面视图">
      <header><h2>面 · 枢纽视图</h2><button type="button" className="btn sm" aria-label="关闭面视图" onClick={() => setFaces(null)}>×</button></header>
      <div className="cg-panel-body">
        {faces.hubs.length ? <ul>{faces.hubs.map(hub => <li key={hub.hubId}><button type="button" onClick={() => { setSelected(hub.hubId); setFaces(null); }}>{hub.title}<small>{TYPE_META[hub.cardType].label}枢纽 · {hub.memberCount} 张成员卡{hub.predicates.length ? ' · ' + hub.predicates.map(([name, count]) => `${PREDICATE_LABEL[name] ?? name} ${count}`).join(' / ') : ''}</small></button></li>)}</ul> : <p className="caption">还没有方法卡或概念卡作为枢纽。</p>}
        <p className="caption">未归入任何枢纽的卡片：{faces.uncategorized} 张。</p>
      </div>
    </aside>}
    {quality && <aside className="cg-panel" aria-label="卡片质量">
      <header><h2>卡片质量</h2><button type="button" className="btn sm" aria-label="关闭质量面板" onClick={() => setQuality(null)}>×</button></header>
      <div className="cg-panel-body">
        <ul className="cg-stats">
          <li><b>{quality.total}</b><span>卡片总数</span></li>
          <li><b>{quality.active}</b><span>生效</span></li>
          <li><b>{quality.proposed}</b><span>待审阅</span></li>
          <li><b>{quality.stale}</b><span>证据过期</span></li>
          <li><b>{quality.orphan}</b><span>孤儿卡</span></li>
          <li><b>{Math.round(quality.anchorCurrentRate * 100)}%</b><span>锚点命中</span></li>
          <li><b>{Math.round(quality.hubCoverage * 100)}%</b><span>枢纽覆盖</span></li>
          <li><b>{quality.duplicateAssertions}</b><span>重复断言</span></li>
          <li><b>{quality.autoFailed ?? 0}</b><span>整理失败</span></li>
        </ul>
        {!!quality.autoFailures?.length && <ul>{quality.autoFailures.map(failure => <li key={failure.noteId}><span>{failure.relativeUri}<small>{failure.reason}</small></span></li>)}</ul>}
        <p className="caption">数值来自实时查询；锚点命中为逐字复核。</p>
        <button type="button" className="btn sm" disabled={busy} onClick={() => void promoteEntities()}>提升高频实体为概念卡</button>
      </div>
    </aside>}
    {members && <aside className="cg-panel" aria-label="枢纽成员">
      <header><h2>枢纽成员 · {members.hub.title}</h2><button type="button" className="btn sm" aria-label="关闭枢纽成员" onClick={() => setMembers(null)}>×</button></header>
      <div className="cg-panel-body">{members.items.length ? <ul>{members.items.map(card => <li key={card.cardId}><button type="button" onClick={() => { setSelected(card.cardId); setMembers(null); }}>{card.title}<small>{TYPE_META[card.cardType].label}卡 · {card.relativeUri}</small></button><button type="button" className="btn sm" onClick={() => { void kbCardHubSet(libraryId, members.hub.cardId, card.cardId, false).then(() => setMembers(current => current ? { ...current, items: current.items.filter(item => item.cardId !== card.cardId) } : current)).then(() => setRefresh(value => value + 1)); }}>移除</button></li>)}</ul> : <p className="caption">枢纽下还没有成员卡。</p>}</div>
    </aside>}
    {creating && <CreateDialog noteId={noteId} notePath={notePath} busy={busy} error={formError} onClose={() => setCreating(false)} onSubmit={submit} />}
  </section>;
}

function CreateDialog({ noteId, notePath, busy, error, onClose, onSubmit }: { noteId?: string | null; notePath?: string | null; busy: boolean; error: string; onClose: () => void; onSubmit: (input: CardInput) => void }) {
  const [cardType, setCardType] = useState<CardType>('claim');
  const [title, setTitle] = useState('');
  const [body, setBody] = useState('');
  const [qualifier, setQualifier] = useState('');
  const [quote, setQuote] = useState('');
  const [entities, setEntities] = useState('');
  const disabled = busy || !title.trim() || !body.trim();
  return <div className="cg-dialog" role="dialog" aria-modal="true" aria-label="新建卡片">
    <div className="cg-dialog-card">
      <header><h2>新建卡片</h2><button type="button" className="btn sm" aria-label="关闭" onClick={onClose}>×</button></header>
      <div className="cg-dialog-body">
        <label>类型<select value={cardType} onChange={event => setCardType(event.target.value as CardType)}>{TYPE_ORDER.map(type => <option key={type} value={type}>{TYPE_META[type].label}</option>)}</select></label>
        <label>断言标题<input value={title} maxLength={60} onChange={event => setTitle(event.target.value)} placeholder="一句话断言，不是关于 X 的笔记" /></label>
        <label>正文<textarea value={body} rows={4} onChange={event => setBody(event.target.value)} placeholder="主张 + 条件 + 必要背景" /></label>
        <label>成立条件<input value={qualifier} onChange={event => setQualifier(event.target.value)} placeholder="可空" /></label>
        <label>证据原文（必须在当前文档中逐字存在）<textarea value={quote} rows={2} onChange={event => setQuote(event.target.value)} /></label>
        <label>提到的实体（逗号分隔）<input value={entities} onChange={event => setEntities(event.target.value)} /></label>
        <p className="caption">来源：{notePath || '未选择文档'}</p>
        {error && <p className="cg-form-error" role="alert">{error}</p>}
      </div>
      <footer><button type="button" className="btn" onClick={onClose}>取消</button><button type="button" className="btn primary" disabled={disabled} onClick={() => onSubmit({ cardType, title, body, qualifier, noteId: noteId ?? undefined, relativeUri: notePath ?? '', quote, entities: entities.split(/[,，]/).map(value => value.trim()).filter(Boolean) })}>保存卡片</button></footer>
    </div>
  </div>;
}
