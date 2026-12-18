// CR-169 / UI-CR169-v1（继承 FEAT-045 / UI-CR137-v3 微星节点）：
// 全自动零运维按钮知识图谱 + 多格式原件只读溯源 + 四维确定性关系星链与一度邻域聚焦高亮。
import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import {
  kbCardsGraph,
  kbCardsAutoRun,
  kbCardRecheck,
  cardGraphCache,
  clearCardGraphCache,
  prefetchCardGraph,
  type AutoRunSummary,
  type CardAnchor,
  type CardGraphCacheEntry,
  type CardLink,
  type CardType,
  type KnowledgeCard,
} from '../../api/knowledge-cards';
import './card-graph.css';

export { cardGraphCache, clearCardGraphCache, prefetchCardGraph, type CardGraphCacheEntry };

const TYPE_META: Record<CardType, { label: string; color: string; token: string }> = {
  claim: { label: '主张', color: 'var(--primary)', token: '--primary' },
  method: { label: '方法', color: 'var(--violet)', token: '--violet' },
  case: { label: '案例', color: 'var(--teal)', token: '--teal' },
  data: { label: '数据', color: 'var(--warning)', token: '--warning' },
  concept: { label: '概念', color: 'var(--success)', token: '--success' },
  question: { label: '问题', color: 'var(--danger)', token: '--danger' },
};

const TYPE_ORDER: CardType[] = ['claim', 'method', 'case', 'data', 'concept', 'question'];

const PREDICATE_LABEL: Record<string, string> = {
  supports: '支持',
  contradicts: '矛盾',
  qualifies: '限定边界',
  rebuts: '反驳',
  exemplifies: '例证',
  counterexample: '反例',
  uses_method: '使用方法',
  applied_to: '应用于',
  measured_by: '以…度量',
  provides_data_for: '数据支撑',
  part_of: '属于',
  prerequisite: '前置依赖',
  step_of: '步骤',
  defines: '定义',
  specializes: '特化',
  generalizes: '泛化',
  contrasts_with: '跨篇印证',
  supersedes: '取代',
  derived_from: '显式引用',
  merged_from: '合并自',
};

const INVERSE_LABEL: Record<string, string> = {
  uses_method: '被应用于',
  provides_data_for: '引用数据',
  supports: '获支撑于',
  qualifies: '受限定于',
  exemplifies: '有例证',
  derived_from: '被引用自',
  specializes: '被特化',
  prerequisite: '前置依赖',
  contrasts_with: '跨篇关联',
  contradicts: '与…矛盾',
  rebuts: '被反驳于',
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

function hashText(text: string): number {
  let value = 2166136261;
  for (const ch of text) value = Math.imul(value ^ ch.charCodeAt(0), 16777619);
  return value >>> 0;
}

function inferSourceFormat(relativeUri: string): string {
  const lower = relativeUri.trim().toLowerCase();
  if (lower.endsWith('.mind.json')) return 'MIND';
  if (lower.endsWith('.flow.json')) return 'FLOW';
  const ext = lower.split('.').pop() ?? '';
  return (ext || 'MD').toUpperCase();
}

function formatAnchorLocator(anchor: CardAnchor): string | null {
  if (anchor.locatorJson) {
    try {
      const loc = JSON.parse(anchor.locatorJson) as Record<string, unknown>;
      const fmt = String(loc.format ?? '').toLowerCase();
      if (fmt === 'xlsx' || fmt === 'xls') {
        const sheet = loc.sheet ? `工作表「${String(loc.sheet)}」` : '工作表';
        return loc.rows ? `${sheet} · 第 ${String(loc.rows)} 行` : sheet;
      }
      if (fmt === 'csv') {
        return loc.rows ? `数据表 · 第 ${String(loc.rows)} 行` : '数据表结构化提取';
      }
      if (fmt === 'pptx') {
        const slide = loc.slide ? `第 ${String(loc.slide)} 页幻灯片` : '幻灯片';
        return loc.title ? `${slide} · ${String(loc.title)}` : slide;
      }
      if (fmt === 'docx') {
        const sec = loc.section ? `章节「${String(loc.section)}」` : '正文';
        if (loc.tableOrdinal) return `${sec} · 表格 ${String(loc.tableOrdinal)}`;
        return loc.paragraphRange ? `${sec} · 段落 ${String(loc.paragraphRange)}` : sec;
      }
      if (fmt === 'pdf') {
        return loc.page ? `第 ${String(loc.page)} 页` : 'PDF 页面定位';
      }
      if (fmt === 'image') {
        const dims = loc.width && loc.height ? `（${String(loc.width)}×${String(loc.height)}）` : '';
        return `图像离线文字识别${dims}`;
      }
      if (fmt === 'svg') return '矢量架构图文字提取';
      if (fmt === 'flow') return '流程图节点与流转步骤';
      if (fmt === 'mind') return '脑图层级大纲';
    } catch {
      // ignore malformed locatorJson
    }
  }
  return null;
}

/**
 * CR-169：关系拓扑驱动的三维连通簇布局。
 * 按实际连线邻接关系选出枢纽与高连接度中心锚点分布于黄金螺旋球壳，直接相连节点围绕锚点成簇，避免长距离乱线。
 */
export function computeGraphLayout(cards: KnowledgeCard[], links: CardLink[]) {
  const hubIds = new Set(
    cards.filter(card => card.cardType === 'method' || card.cardType === 'concept').map(card => card.cardId),
  );
  const adj = new Map<string, string[]>();
  for (const card of cards) adj.set(card.cardId, []);
  for (const link of links) {
    const a = adj.get(link.fromCardId);
    const b = adj.get(link.toCardId);
    if (a && b) {
      a.push(link.toCardId);
      b.push(link.fromCardId);
    }
  }

  // 选出核心簇中心：优先有连线的枢纽节点，若库内暂无 method/concept 则选度数最高的核心节点
  const centers = cards
    .filter(c => hubIds.has(c.cardId))
    .sort((a, b) => (adj.get(b.cardId)?.length ?? 0) - (adj.get(a.cardId)?.length ?? 0));

  if (centers.length === 0 && cards.length > 0) {
    const byDegree = [...cards].sort(
      (a, b) => (adj.get(b.cardId)?.length ?? 0) - (adj.get(a.cardId)?.length ?? 0),
    );
    centers.push(...byDegree.slice(0, Math.min(4, Math.max(1, Math.ceil(cards.length / 6)))));
  }

  const centerIds = centers.map(c => c.cardId);
  const centerPos = new Map<string, Point3>();
  const golden = Math.PI * (3 - Math.sqrt(5));

  centers.forEach((center, idx) => {
    if (idx === 0) {
      centerPos.set(center.cardId, [-6, 14, 0]);
    } else {
      const count = Math.max(1, centers.length - 1);
      const t = (idx - 0.5) / count;
      const y = (1 - 2 * t) * 86 + 8;
      const planar = Math.sqrt(Math.max(0.22, 1 - (1 - 2 * t) * (1 - 2 * t)));
      const angle = -2.2 + (idx - 1) * ((Math.PI * 2) / count);
      const radius = 142;
      centerPos.set(center.cardId, [
        Math.cos(angle) * radius * planar,
        y,
        Math.sin(angle) * 102 * planar,
      ]);
    }
  });

  const positions = new Map<string, Point3>();
  for (const [id, pos] of centerPos.entries()) positions.set(id, pos);

  const buckets = new Map<string, KnowledgeCard[]>(centerIds.map(id => [id, []]));
  const isolated: KnowledgeCard[] = [];

  for (const card of cards) {
    if (positions.has(card.cardId)) continue;
    const neighbors = adj.get(card.cardId) ?? [];
    let owner =
      neighbors.find(n => centerPos.has(n)) ??
      card.hubIds.find(id => centerPos.has(id));
    if (!owner) {
      for (const n of neighbors) {
        const hop2 = (adj.get(n) ?? []).find(m => centerPos.has(m));
        if (hop2) {
          owner = hop2;
          break;
        }
      }
    }
    if (owner && buckets.has(owner)) {
      buckets.get(owner)!.push(card);
    } else if (neighbors.length > 0 && centerIds[0]) {
      buckets.get(centerIds[0])!.push(card);
    } else {
      isolated.push(card);
    }
  }

  for (const [cid, list] of buckets.entries()) {
    const base = centerPos.get(cid) ?? [0, 0, 0];
    const seedBase = (hashText(cid) % 1000) / 1000;
    list.forEach((card, i) => {
      const t = (i + 0.5) / Math.max(1, list.length);
      const y = 1 - 2 * t;
      const rPlanar = Math.sqrt(Math.max(0.1, 1 - y * y));
      const theta = golden * (i + 1) + seedBase * Math.PI * 2;
      const dist = 64 + ((hashText(card.cardId) + i * 13) % 3) * 18;
      positions.set(card.cardId, [
        base[0] + Math.cos(theta) * rPlanar * dist,
        base[1] + y * dist * 0.78,
        base[2] + Math.sin(theta) * rPlanar * dist,
      ]);
    });
  }

  // 无任何连线的孤立点分布在柔和外轨道，不挤占核心关系网
  isolated.forEach((card, i) => {
    const t = (i + 0.5) / Math.max(1, isolated.length);
    const angle = golden * i + (hashText(card.cardId) % 628) / 100;
    const radius = 195 + (i % 2) * 22;
    positions.set(card.cardId, [
      Math.cos(angle) * radius,
      (1 - 2 * t) * 96,
      Math.sin(angle) * (radius * 0.7),
    ]);
  });

  return { positions, hubIds };
}

export function CardGraph({ libraryId, visible = true, revision, onOpen }: CardGraphProps) {
  const initialCached = cardGraphCache.get(libraryId);
  const [graph, setGraph] = useState<{ cards: KnowledgeCard[]; links: CardLink[] } | null>(() =>
    initialCached ? { cards: initialCached.cards, links: initialCached.links } : null,
  );
  const [pending, setPending] = useState(() => !initialCached);
  const [error, setError] = useState<{ kind: 'error' | 'denied'; message: string } | null>(null);
  const [selected, setSelected] = useState<string | null>(null);
  const [hovered, setHovered] = useState<string | null>(null);
  const [view, setView] = useState({ yaw: -0.44, pitch: 0.21, dist: 495 });
  // 右上角静默同步胶囊：仅实际处理增量文档期间显示，完成后自动收起，零按钮
  const [syncPill, setSyncPill] = useState<{ done: number; total: number } | null>(null);

  const currentLibraryRef = useRef(libraryId);
  const scrollTimers = useRef(new Map<HTMLElement, ReturnType<typeof setTimeout>>());
  const scrollPositions = useRef(new WeakMap<HTMLElement, [number, number]>());
  const host = useRef<HTMLDivElement>(null);
  const canvas = useRef<HTMLCanvasElement>(null);
  const sheetRef = useRef<HTMLElement>(null);
  const sheetBodyRef = useRef<HTMLDivElement>(null);
  const viewRef = useRef(view);
  viewRef.current = view;
  const dragRef = useRef<{ x: number; y: number; yaw: number; pitch: number } | null>(null);

  useEffect(() => {
    if (currentLibraryRef.current === libraryId) return;
    currentLibraryRef.current = libraryId;
    const cached = cardGraphCache.get(libraryId);
    setGraph(cached ? { cards: cached.cards, links: cached.links } : null);
    setPending(!cached);
    setError(null);
    setSelected(null);
    setHovered(null);
    setSyncPill(null);
  }, [libraryId]);

  const load = useCallback(async (alive: () => boolean) => {
    if (!cardGraphCache.has(libraryId)) setPending(true);
    try {
      const data = await kbCardsGraph(libraryId);
      if (!alive()) return false;
      const prior = cardGraphCache.get(libraryId);
      cardGraphCache.set(libraryId, {
        cards: data.cards,
        links: data.links,
        queue: prior?.queue ?? [],
        revision: revision ?? prior?.revision,
        autoCompletedRevision: prior?.autoCompletedRevision,
        fetchedAt: Date.now(),
      });
      setGraph({ cards: data.cards, links: data.links });
      setError(null);
      setSelected(current => (current && data.cards.some(card => card.cardId === current) ? current : null));
      return true;
    } catch (reason) {
      if (!alive()) return false;
      if (isDenied(reason)) {
        clearCardGraphCache(libraryId);
        lastRechecks.delete(libraryId);
        setGraph(null);
        setSelected(null);
      }
      setError({ kind: isDenied(reason) ? 'denied' : 'error', message: String(reason) });
      return false;
    } finally {
      if (alive()) setPending(false);
    }
  }, [libraryId, revision]);

  // CR-169：全自动静默增量同步 + 50+ 篇大库后台空闲自动续跑 + 右上角静默胶囊完即自动淡出
  useEffect(() => {
    if (!visible) return;
    let alive = true;
    const controller = new AbortController();
    let hidePillTimer: ReturnType<typeof setTimeout> | undefined;

    void (async () => {
      if (!(await load(() => alive)) || !alive) return;
      const cachedEntry = cardGraphCache.get(libraryId);
      if (revision !== undefined && cachedEntry?.autoCompletedRevision === revision) {
        return;
      }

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
          }
        }
        if (!alive) return;

        let cumulativeDone = 0;
        let expectedTotal = 0;
        let roundGuard = 0;

        while (alive && !controller.signal.aborted && roundGuard < 40) {
          roundGuard += 1;
          const runId = crypto.randomUUID();
          let roundAttempted = 0;

          const onProgress = (progress: AutoRunSummary) => {
            if (!alive) return;
            const pendingThisRound = Math.max(0, progress.documentsTotal - progress.documentsSkipped);
            if (expectedTotal === 0 && pendingThisRound > 0) {
              expectedTotal = cumulativeDone + pendingThisRound;
            }
            if (pendingThisRound > 0) {
              setSyncPill({
                done: Math.min(expectedTotal || pendingThisRound, cumulativeDone + progress.documentsAttempted),
                total: expectedTotal || pendingThisRound,
              });
            }
            if (progress.documentsDone > 0 && progress.documentsDone !== roundAttempted) {
              roundAttempted = progress.documentsDone;
              void load(() => alive);
            }
          };

          const result = await kbCardsAutoRun(libraryId, runId, onProgress, undefined, controller.signal);
          if (!alive) return;

          const pendingThisRound = Math.max(0, result.documentsTotal - result.documentsSkipped);
          if (expectedTotal === 0 && pendingThisRound > 0) {
            expectedTotal = cumulativeDone + pendingThisRound;
          }
          cumulativeDone += result.documentsAttempted;

          if (result.documentsAttempted > 0 || result.created > 0) {
            await load(() => alive);
          }
          if (!alive) return;

          if (result.cancelled || result.documentsRemaining === 0 || result.documentsAttempted === 0) {
            const latestCache = cardGraphCache.get(libraryId);
            if (latestCache) {
              latestCache.autoCompletedRevision =
                !result.cancelled && result.documentsRemaining === 0 && result.failed.length === 0 && revision !== undefined
                  ? revision
                  : undefined;
            }
            if (expectedTotal > 0) {
              setSyncPill({ done: expectedTotal, total: expectedTotal });
              hidePillTimer = setTimeout(() => {
                if (alive) setSyncPill(null);
              }, 450);
            } else {
              setSyncPill(null);
            }
            break;
          }

          // 仍有剩余未同步文档（>50 篇大库）：空闲微延迟后自动接续下一批，无需人工按钮
          await new Promise<void>(resolve => {
            const t = setTimeout(resolve, 140);
            controller.signal.addEventListener('abort', () => { clearTimeout(t); resolve(); }, { once: true });
          });
        }
      } catch (reason) {
        if (!alive) return;
        setSyncPill(null);
        if (isDenied(reason)) {
          clearCardGraphCache(libraryId);
          lastRechecks.delete(libraryId);
          setGraph(null);
          setSelected(null);
          setError({ kind: 'denied', message: String(reason) });
        }
      }
    })();

    return () => {
      alive = false;
      clearTimeout(hidePillTimer);
      controller.abort();
    };
  }, [visible, libraryId, revision, load]);

  useEffect(() => () => {
    for (const timer of scrollTimers.current.values()) clearTimeout(timer);
    scrollTimers.current.clear();
  }, []);

  // UI-SCROLL-001（UI-CR049-v1，700ms）：仅实际滚动位置变化时激活 .scrolling，停止 700ms 隐藏，悬停不唤醒
  const onScroll = (event: React.UIEvent<HTMLElement>) => {
    const target = event.target;
    if (!(target instanceof HTMLElement) || !target.matches('.cg-body')) return;
    const previous = scrollPositions.current.get(target) ?? [0, 0];
    if (previous[0] === target.scrollTop && previous[1] === target.scrollLeft) return;
    scrollPositions.current.set(target, [target.scrollTop, target.scrollLeft]);
    target.classList.add('scrolling');
    clearTimeout(scrollTimers.current.get(target));
    scrollTimers.current.set(
      target,
      setTimeout(() => {
        target.classList.remove('scrolling');
        scrollTimers.current.delete(target);
      }, 700),
    );
  };

  useEffect(() => {
    if (!selected || !sheetBodyRef.current) return;
    const body = sheetBodyRef.current;
    scrollPositions.current.set(body, [0, 0]);
    body.scrollTop = 0;
    body.classList.remove('scrolling');
  }, [selected]);

  const active = useMemo(() => graph?.cards ?? [], [graph]);
  const links = useMemo(() => graph?.links ?? [], [graph]);
  const { positions, hubIds } = useMemo(() => computeGraphLayout(active, links), [active, links]);
  const activeById = useMemo(() => new Map(active.map(card => [card.cardId, card])), [active]);
  const selectedCard = selected ? (activeById.get(selected) ?? null) : null;
  const relations = useMemo(() => {
    if (!selectedCard) return [];
    return links.filter(link => link.fromCardId === selectedCard.cardId || link.toCardId === selectedCard.cardId);
  }, [links, selectedCard]);

  // 三维微星与关系连线渲染（含悬停/选中一度邻域高亮与零碰撞谓词微标）
  useEffect(() => {
    if (!visible) return;
    const element = canvas.current;
    const container = host.current;
    if (!element || !container) return;

    const draw = () => {
      const box = container.getBoundingClientRect();
      const dpr = Math.min(2, window.devicePixelRatio || 1);
      const width = Math.max(1, box.width);
      const height = Math.max(1, box.height);
      element.width = Math.round(width * dpr);
      element.height = Math.round(height * dpr);
      const ctx = element.getContext('2d');
      if (!ctx) return;
      ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
      ctx.clearRect(0, 0, width, height);

      if (error || active.length === 0) {
        element.dataset.renderedNodes = '0';
        element.dataset.renderedEdges = '0';
        element.dataset.highlightedEdges = '0';
        return;
      }

      const styles = getComputedStyle(container);
      const inkColor = styles.getPropertyValue('--ink').trim() || '#1d222b';
      const surfaceColor = styles.getPropertyValue('--surface').trim() || '#ffffff';
      const dangerColor = styles.getPropertyValue('--danger').trim() || '#d93b3b';
      const edgeNormal = styles.getPropertyValue('--cg-edge-normal').trim() || 'rgba(75, 85, 101, 0.34)';
      const edgeArrow = styles.getPropertyValue('--cg-edge-arrow').trim() || 'rgba(75, 85, 101, 0.56)';
      const edgeDim = styles.getPropertyValue('--cg-edge-dim').trim() || 'rgba(75, 85, 101, 0.09)';

      const colorByType: Record<CardType, string> = {
        claim: styles.getPropertyValue('--primary').trim() || '#2563eb',
        method: styles.getPropertyValue('--violet').trim() || '#6d55d8',
        case: styles.getPropertyValue('--teal').trim() || '#0d9488',
        data: styles.getPropertyValue('--warning').trim() || '#b76a00',
        concept: styles.getPropertyValue('--success').trim() || '#169354',
        question: styles.getPropertyValue('--danger').trim() || '#d93b3b',
      };

      const points = new Map<string, { x: number; y: number; scale: number; depth: number }>();
      const cosY = Math.cos(view.yaw);
      const sinY = Math.sin(view.yaw);
      const cosP = Math.cos(view.pitch);
      const sinP = Math.sin(view.pitch);
      const project = (point: Point3) => {
        const x = point[0] * cosY - point[2] * sinY;
        let z = point[0] * sinY + point[2] * cosY;
        const y = point[1] * cosP - z * sinP;
        z = point[1] * sinP + z * cosP;
        const depth = view.dist + z;
        const factor = (Math.min(width, height) * 1.18) / Math.max(70, depth);
        return { x: width / 2 + x * factor, y: height / 2 - y * factor, scale: factor, depth };
      };

      for (const card of active) {
        const point = positions.get(card.cardId);
        if (point) points.set(card.cardId, project(point));
      }

      const focusId = hovered ?? selected;
      const focusNeighbors = new Set<string>();
      const focusEdgeIds = new Set<string>();
      if (focusId) {
        focusNeighbors.add(focusId);
        for (const link of links) {
          if (link.fromCardId === focusId || link.toCardId === focusId) {
            focusEdgeIds.add(link.linkId);
            focusNeighbors.add(link.fromCardId);
            focusNeighbors.add(link.toCardId);
          }
        }
      }

      // UI-CR137-v3 微星直径：普通卡 4px（半径 2px）、枢纽 7px（半径 3.5px），景深 88%～112%
      const nodeRadius = (card: KnowledgeCard) => {
        const point = points.get(card.cardId);
        const base = hubIds.has(card.cardId) ? 3.5 : 2;
        return base * Math.max(0.88, Math.min(1.12, view.dist / Math.max(70, point?.depth ?? view.dist)));
      };

      // 1. 绘制所有生效关系连线
      let drawnEdges = 0;
      let highlightedEdges = 0;
      const focusedEdgeLabels: {
        ax: number;
        ay: number;
        bx: number;
        by: number;
        predicate: string;
        isConflict: boolean;
      }[] = [];

      for (const link of links) {
        const a = points.get(link.fromCardId);
        const b = points.get(link.toCardId);
        if (!a || !b) continue;
        drawnEdges += 1;

        const isConflict = link.predicate === 'contradicts' || link.predicate === 'rebuts';
        const isFocused = focusEdgeIds.has(link.linkId);
        if (isFocused) highlightedEdges += 1;

        ctx.save();
        if (focusId && !isFocused) {
          ctx.strokeStyle = edgeDim;
          ctx.lineWidth = 0.85;
        } else if (isFocused) {
          const fromCard = activeById.get(link.fromCardId);
          const focusColor = isConflict
            ? dangerColor
            : (fromCard ? colorByType[fromCard.cardType] : colorByType.claim);
          ctx.strokeStyle = focusColor;
          ctx.globalAlpha = 0.88;
          ctx.lineWidth = isConflict ? 1.85 : 1.65;
        } else {
          ctx.strokeStyle = isConflict ? dangerColor : edgeNormal;
          if (isConflict) ctx.globalAlpha = 0.72;
          ctx.lineWidth = isConflict ? 1.35 : 1.05;
        }

        if (isConflict) ctx.setLineDash([5, 4]);
        ctx.beginPath();
        ctx.moveTo(a.x, a.y);
        ctx.lineTo(b.x, b.y);
        ctx.stroke();
        ctx.setLineDash([]);

        if (!focusId || isFocused) {
          const t = isFocused ? 0.56 : 0.5;
          const midX = a.x + (b.x - a.x) * t;
          const midY = a.y + (b.y - a.y) * t;
          const angle = Math.atan2(b.y - a.y, b.x - a.x);
          const size = isFocused ? 4.2 : 3.2;
          ctx.fillStyle = isConflict ? dangerColor : (isFocused ? String(ctx.strokeStyle) : edgeArrow);
          ctx.beginPath();
          ctx.moveTo(midX + Math.cos(angle) * size, midY + Math.sin(angle) * size);
          ctx.lineTo(midX + Math.cos(angle + 2.45) * size * 0.85, midY + Math.sin(angle + 2.45) * size * 0.85);
          ctx.lineTo(midX + Math.cos(angle - 2.45) * size * 0.85, midY + Math.sin(angle - 2.45) * size * 0.85);
          ctx.closePath();
          ctx.fill();
        }

        if (isFocused && width >= 480 && Math.hypot(b.x - a.x, b.y - a.y) >= 68) {
          focusedEdgeLabels.push({
            ax: a.x,
            ay: a.y,
            bx: b.x,
            by: b.y,
            predicate: link.predicate,
            isConflict,
          });
        }
        ctx.restore();
      }

      // 2. 按景深绘制单色实心微星节点与悬停/选中外环
      const ordered = [...points.entries()].sort((left, right) => right[1].depth - left[1].depth);
      for (const [cardId, point] of ordered) {
        const card = activeById.get(cardId);
        if (!card) continue;
        const color = colorByType[card.cardType] ?? colorByType.claim;
        const radius = nodeRadius(card);
        const dimmed = Boolean(focusId && !focusNeighbors.has(cardId));

        ctx.save();
        ctx.globalAlpha = dimmed ? 0.26 : 1;
        ctx.fillStyle = color;
        ctx.beginPath();
        ctx.arc(point.x, point.y, radius, 0, Math.PI * 2);
        ctx.fill();

        const ring = cardId === selected ? 1.05 : cardId === hovered ? 0.85 : 0;
        if (ring > 0) {
          ctx.globalAlpha = 1;
          ctx.strokeStyle = color;
          ctx.lineWidth = ring;
          ctx.beginPath();
          ctx.arc(point.x, point.y, radius + 3, 0, Math.PI * 2);
          ctx.stroke();
        }
        ctx.restore();
      }

      // 3. 防碰撞节点标签（自动避让已打开的右侧详情浮层与四周边距）
      const sheetOccupiedRight = selectedCard && width > 640 ? Math.min(336, width * 0.45) : 0;
      const safeRight = width - sheetOccupiedRight - 10;
      const orderedLabels = [...points.entries()]
        .map(([cardId, point]) => ({ card: activeById.get(cardId)!, point }))
        .filter(item => item.card)
        .sort((left, right) => {
          const leftPriority =
            (left.card.cardId === focusId ? 4 : focusNeighbors.has(left.card.cardId) ? 2 : 0) +
            (hubIds.has(left.card.cardId) ? 1 : 0);
          const rightPriority =
            (right.card.cardId === focusId ? 4 : focusNeighbors.has(right.card.cardId) ? 2 : 0) +
            (hubIds.has(right.card.cardId) ? 1 : 0);
          return rightPriority - leftPriority || left.point.depth - right.point.depth;
        });

      const limit = width < 560 ? 5 : width < 960 ? 9 : 13;
      const placed: { x: number; y: number; w: number }[] = [];
      ctx.font = '600 11px -apple-system, "Segoe UI", "Microsoft YaHei", sans-serif';
      ctx.textAlign = 'center';

      for (const item of orderedLabels) {
        if (placed.length >= limit) break;
        if (focusId && !focusNeighbors.has(item.card.cardId) && placed.length >= 4) continue;
        const label = item.card.title.length > 14 ? `${item.card.title.slice(0, 14)}…` : item.card.title;
        const widthText = Math.min(168, label.length * 11.4 + 10);
        const y = item.point.y + nodeRadius(item.card) + 14;
        if (
          item.point.x - widthText / 2 < 12 ||
          item.point.x + widthText / 2 > safeRight ||
          y < 44 ||
          y > height - 16
        ) {
          continue;
        }
        if (
          placed.some(
            other => Math.abs(other.y - y) < 20 && Math.abs(other.x - item.point.x) < (other.w + widthText) / 2 + 8,
          )
        ) {
          continue;
        }
        placed.push({ x: item.point.x, y, w: widthText });

        ctx.save();
        ctx.globalAlpha = focusId && !focusNeighbors.has(item.card.cardId) ? 0.35 : 0.94;
        ctx.lineWidth = 3;
        ctx.strokeStyle = surfaceColor;
        ctx.strokeText(label, item.point.x, y);
        ctx.fillStyle = inkColor;
        ctx.fillText(label, item.point.x, y);
        ctx.restore();
      }

      // 4. 在避开全部节点圆点与节点标签的前提下，为聚焦连线绘制零碰撞谓词微标
      const nodeObstacles = [...points.values()].map(p => ({ x: p.x, y: p.y + 4, w: 22 }));
      let drawnEdgeLabels = 0;
      for (const item of focusedEdgeLabels) {
        if (drawnEdgeLabels >= 6) break;
        const text = PREDICATE_LABEL[item.predicate] ?? item.predicate;
        const tw = text.length * 10.5 + 10;
        const lx = (item.ax + item.bx) * 0.5;
        const ly = (item.ay + item.by) * 0.5 - 6;
        if (lx - tw / 2 < 12 || lx + tw / 2 > safeRight || ly < 42 || ly > height - 16) continue;
        const collidesLabel = placed.some(p => Math.abs(p.y - ly) < 18 && Math.abs(p.x - lx) < (p.w + tw) / 2 + 6);
        const collidesNode = nodeObstacles.some(n => Math.abs(n.y - ly) < 14 && Math.abs(n.x - lx) < (n.w + tw) / 2 + 2);
        if (collidesLabel || collidesNode) continue;
        placed.push({ x: lx, y: ly, w: tw });
        drawnEdgeLabels += 1;

        ctx.save();
        ctx.font = '600 10px -apple-system, "Segoe UI", "Microsoft YaHei", sans-serif';
        ctx.textAlign = 'center';
        ctx.globalAlpha = 0.92;
        ctx.lineWidth = 3;
        ctx.strokeStyle = surfaceColor;
        ctx.strokeText(text, lx, ly);
        ctx.fillStyle = item.isConflict ? dangerColor : inkColor;
        ctx.fillText(text, lx, ly);
        ctx.restore();
      }

      element.dataset.renderedNodes = String(active.length);
      element.dataset.renderedEdges = String(drawnEdges);
      element.dataset.highlightedEdges = String(highlightedEdges);
    };

    draw();
    const observer = new ResizeObserver(draw);
    observer.observe(container);
    const themeObserver = new MutationObserver(draw);
    themeObserver.observe(document.documentElement, {
      attributes: true,
      attributeFilter: ['data-theme', 'class', 'style'],
    });
    return () => {
      observer.disconnect();
      themeObserver.disconnect();
    };
  }, [visible, active, activeById, links, positions, selected, selectedCard, hovered, view, hubIds, error]);

  // 指针交互（独立命中半径：鼠标 11px / 触控 22px；拖拽旋转；滚轮缩放）
  useEffect(() => {
    if (!visible) return;
    const element = canvas.current;
    if (!element) return;

    const pick = (event: PointerEvent) => {
      const box = element.getBoundingClientRect();
      const x = event.clientX - box.left;
      const y = event.clientY - box.top;
      const current = viewRef.current;
      const cosY = Math.cos(current.yaw);
      const sinY = Math.sin(current.yaw);
      const cosP = Math.cos(current.pitch);
      const sinP = Math.sin(current.pitch);
      let best: string | null = null;
      let bestDistance = Infinity;
      const reach = event.pointerType === 'touch' ? 22 : 11;

      for (const card of active) {
        const point = positions.get(card.cardId);
        if (!point) continue;
        const px = point[0] * cosY - point[2] * sinY;
        let pz = point[0] * sinY + point[2] * cosY;
        const py = point[1] * cosP - pz * sinP;
        pz = point[1] * sinP + pz * cosP;
        const depth = current.dist + pz;
        const factor = (Math.min(box.width, box.height) * 1.18) / Math.max(70, depth);
        const sx = box.width / 2 + px * factor;
        const sy = box.height / 2 - py * factor;
        const distance = Math.hypot(sx - x, sy - y);
        if (distance <= reach && distance < bestDistance) {
          best = card.cardId;
          bestDistance = distance;
        }
      }
      return best;
    };

    const down = (event: PointerEvent) => {
      dragRef.current = { x: event.clientX, y: event.clientY, yaw: viewRef.current.yaw, pitch: viewRef.current.pitch };
      element.setPointerCapture(event.pointerId);
      setHovered(null);
      element.style.cursor = 'grabbing';
    };

    const move = (event: PointerEvent) => {
      const dragging = dragRef.current;
      if (dragging) {
        if (Math.hypot(event.clientX - dragging.x, event.clientY - dragging.y) > 3) {
          setView(current => ({
            ...current,
            yaw: dragging.yaw + (event.clientX - dragging.x) * 0.0072,
            pitch: Math.max(-1.18, Math.min(1.18, dragging.pitch + (event.clientY - dragging.y) * 0.0058)),
          }));
        }
        return;
      }
      const hit = pick(event);
      setHovered(current => (current === hit ? current : hit));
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

    const cancel = () => {
      dragRef.current = null;
      setHovered(null);
      element.style.cursor = 'grab';
    };

    const leave = () => {
      if (!dragRef.current) {
        setHovered(null);
        element.style.cursor = 'grab';
      }
    };

    const wheel = (event: WheelEvent) => {
      event.preventDefault();
      setView(current => ({ ...current, dist: Math.max(230, Math.min(980, current.dist + event.deltaY * 0.52)) }));
    };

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
  }, [visible, active, positions]);

  useEffect(() => {
    if (!visible || !selected) return;
    const onDocKey = (event: KeyboardEvent) => {
      if (event.key === 'Escape') setSelected(null);
    };
    document.addEventListener('keydown', onDocKey);
    return () => document.removeEventListener('keydown', onDocKey);
  }, [visible, selected]);

  if (!visible && !graph && !error) return null;

  const stateTitle =
    pending && !graph
      ? '正在读取知识图谱…'
      : error
        ? error.kind === 'denied'
          ? '当前无权查看该知识库的知识图谱'
          : '暂时无法读取知识图谱数据'
        : null;

  return (
    <section
      className="card-graph"
      ref={host}
      hidden={!visible}
      aria-label="知识图谱"
      data-design-version="UI-CR169-v1"
      onScrollCapture={onScroll}
    >
      <canvas
        ref={canvas}
        tabIndex={0}
        aria-label="三维知识图谱：拖动旋转，滚轮缩放，点击节点查看关联与原文证据"
        onKeyDown={event => {
          if (event.key === 'Escape') {
            setSelected(null);
            return;
          }
          if ((event.key === 'Enter' || event.key.startsWith('Arrow')) && active.length > 0) {
            event.preventDefault();
            const index = active.findIndex(card => card.cardId === selected);
            const direction = event.key === 'ArrowLeft' || event.key === 'ArrowUp' ? -1 : 1;
            setSelected(active[(index + direction + active.length) % active.length]?.cardId ?? null);
          }
        }}
      />

      {/* 左上角纯只读视觉图例（无按钮、无输入框、pointer-events: none） */}
      {!error && (
        <div className="cg-legend-readonly" aria-hidden="true">
          {TYPE_ORDER.map(type => (
            <span className="cg-legend-item" key={type}>
              <i className="cg-legend-dot" style={{ background: TYPE_META[type].color }} />
              {TYPE_META[type].label}
            </span>
          ))}
          <span className="cg-legend-sep" />
          <span className="cg-legend-item cg-legend-edge-wrap">
            <span className="cg-legend-line" />
            关联
          </span>
          <span className="cg-legend-item cg-legend-edge-wrap">
            <span className="cg-legend-line dashed" />
            矛盾
          </span>
        </div>
      )}

      {/* 右上角静默自动同步胶囊（仅增量同步进行中出现，无按钮，完成后自动淡出） */}
      {!error && syncPill && syncPill.total > 0 && (
        <div className="cg-sync-pill" role="status">
          <i className="cg-sync-dot" aria-hidden="true" />
          <span>{`正在自动更新图谱 · ${syncPill.done}/${syncPill.total}`}</span>
        </div>
      )}

      {stateTitle && (
        <div className="cg-state" role={error ? 'alert' : 'status'}>
          <p>{stateTitle}</p>
          {error?.kind === 'error' && <p className="caption">后台将在知识库状态恢复后自动重新同步。</p>}
        </div>
      )}

      {!pending && !error && active.length === 0 && (
        <div className="cg-state" role="status">
          <p>知识库暂无可展示的知识节点</p>
          <p className="caption">将 Markdown、图片、Word、Excel、PPT 或 PDF 放入知识库目录后，节点与关系连线将自动生成。</p>
        </div>
      )}

      {/* 右侧只读原文档溯源浮层（无任何审批/删卡/成员管理运维按钮） */}
      {!error && selectedCard && (
        <aside className="cg-sheet" ref={sheetRef} aria-label="节点详情">
          <header className="cg-sheet-head">
            <h2>{selectedCard.title}</h2>
            <button
              type="button"
              className="cg-close"
              title="关闭"
              aria-label="关闭"
              onClick={() => setSelected(null)}
            >
              ×
            </button>
          </header>
          <div className="cg-body" ref={sheetBodyRef}>
            <div className="cg-badges">
              <span className="cg-badge">
                <i style={{ background: TYPE_META[selectedCard.cardType].color }} />
                {TYPE_META[selectedCard.cardType].label}
                {hubIds.has(selectedCard.cardId) ? ' · 枢纽' : ''}
              </span>
              <span className={`cg-badge${selectedCard.status === 'stale' ? ' stale' : ''}`}>
                {selectedCard.status === 'stale' ? '原文已变更 · 待复核' : '自动同步'}
              </span>
            </div>

            {selectedCard.qualifier && (
              <div className="cg-qualifier">
                成立条件：<b>{selectedCard.qualifier}</b>
              </div>
            )}

            <p className="cg-summary">{selectedCard.body}</p>

            {selectedCard.entities.length > 0 && (
              <div className="cg-entities">
                {selectedCard.entities.map(name => (
                  <span className="cg-entity-tag" key={name}>
                    {name}
                  </span>
                ))}
              </div>
            )}

            {relations.length > 0 && (
              <>
                <div className="cg-sec-title">
                  <span>{`关联节点（${relations.length} 条自动连线）`}</span>
                </div>
                <div className="cg-rel-list">
                  {relations.map(link => {
                    const outgoing = link.fromCardId === selectedCard.cardId;
                    const other = activeById.get(outgoing ? link.toCardId : link.fromCardId);
                    if (!other) return null;
                    const label = outgoing
                      ? (PREDICATE_LABEL[link.predicate] ?? link.predicate)
                      : (INVERSE_LABEL[link.predicate] ?? PREDICATE_LABEL[link.predicate] ?? link.predicate);
                    const isConflict = link.predicate === 'contradicts' || link.predicate === 'rebuts';
                    return (
                      <button
                        type="button"
                        className="cg-rel-item"
                        key={link.linkId}
                        onClick={() => setSelected(other.cardId)}
                      >
                        <span className="cg-rel-top">
                          <span className={`cg-rel-pred${isConflict ? ' conflict' : ''}`}>
                            {outgoing ? '→' : '←'} {label}
                          </span>
                          <span className="cg-rel-target">{other.title}</span>
                        </span>
                        {link.rationale && <span className="cg-rel-why">{link.rationale}</span>}
                      </button>
                    );
                  })}
                </div>
              </>
            )}

            {selectedCard.anchors.length > 0 && (
              <>
                <div className="cg-sec-title">
                  <span>原文证据</span>
                </div>
                {selectedCard.anchors.map(anchor => {
                  const fmt = inferSourceFormat(anchor.relativeUri);
                  const locText = formatAnchorLocator(anchor);
                  return (
                    <button
                      type="button"
                      className="cg-anchor-card"
                      key={anchor.anchorId}
                      disabled={!onOpen}
                      onClick={() => onOpen?.(anchor.noteId, anchor.relativeUri)}
                    >
                      <span className="cg-anchor-head">
                        <span className="cg-anchor-src">
                          <span className="cg-fmt-tag" data-fmt={fmt}>
                            {fmt}
                          </span>
                          <span>{anchor.relativeUri}</span>
                        </span>
                        {onOpen && <span className="cg-anchor-jump">定位原文 ↗</span>}
                      </span>
                      {locText && <span className="cg-anchor-loc">{locText}</span>}
                      <blockquote>{anchor.quote}</blockquote>
                    </button>
                  );
                })}
              </>
            )}
          </div>
        </aside>
      )}
    </section>
  );
}

export default CardGraph;
