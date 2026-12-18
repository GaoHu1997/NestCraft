// CR-137 / FEAT-045：知识卡片只读图与所有者操作接口。
// 实体已并入卡片：卡片是唯一图节点，实体只出现在 card.entities。
import { invoke } from './index';

export type CardType = 'claim' | 'case' | 'data' | 'method' | 'concept' | 'question';

export interface CardAnchor {
  anchorId: string;
  noteId: string;
  relativeUri: string;
  chunkOrdinal: number;
  quote: string;
  startByte: number;
  endByte: number;
  sourceHash: string;
  status: string;
  parseGeneration?: string;
  locatorJson?: string;
}

export interface KnowledgeCard {
  cardId: string;
  libraryId: string;
  relativeUri: string;
  cardType: CardType;
  subtype: string;
  title: string;
  body: string;
  qualifier: string;
  origin: string;
  status: 'draft' | 'proposed' | 'active' | 'stale' | 'superseded' | 'retracted';
  revision: number;
  createdAt: number;
  updatedAt: number;
  anchors: CardAnchor[];
  entities: string[];
  hubIds: string[];
}

export interface CardLink {
  linkId: string;
  fromCardId: string;
  predicate: string;
  toCardId: string;
  rationale: string;
  scope: 'intra' | 'bridge';
  hubCardId?: string | null;
  status: string;
}

export interface CardGraphData {
  cards: KnowledgeCard[];
  links: CardLink[];
  hubs: string[];
}

export interface CardGraphCacheEntry {
  cards: KnowledgeCard[];
  links: CardLink[];
  queue: KnowledgeCard[];
  revision?: string | number;
  autoCompletedRevision?: string | number;
  fetchedAt: number;
}

/** CR-165：按 libraryId 索引的内存 SWR 缓存；无权限（KB_ACCESS_DENIED）时立即清除，严禁残留。 */
export const cardGraphCache = new Map<string, CardGraphCacheEntry>();
const prefetchInFlight = new Map<string, Promise<void>>();
const isAccessDenied = (error: unknown) => String(error).includes('KB_ACCESS_DENIED');

export function clearCardGraphCache(libraryId?: string): void {
  if (libraryId === undefined) cardGraphCache.clear();
  else cardGraphCache.delete(libraryId);
}

export function prefetchCardGraph(libraryId: string): Promise<void> {
  if (!libraryId) return Promise.resolve();
  const existing = cardGraphCache.get(libraryId);
  if (existing && Date.now() - existing.fetchedAt < 15_000) return Promise.resolve();
  const running = prefetchInFlight.get(libraryId);
  if (running) return running;
  const task = kbCardsGraph(libraryId)
    .then(data => {
      const prior = cardGraphCache.get(libraryId);
      cardGraphCache.set(libraryId, {
        cards: data.cards,
        links: data.links,
        queue: prior?.queue ?? [],
        revision: prior?.revision,
        autoCompletedRevision: prior?.autoCompletedRevision,
        fetchedAt: Date.now(),
      });
    })
    .catch(reason => {
      if (isAccessDenied(reason)) cardGraphCache.delete(libraryId);
    })
    .finally(() => {
      prefetchInFlight.delete(libraryId);
    });
  prefetchInFlight.set(libraryId, task);
  return task;
}

export interface CardInput {
  cardType: CardType;
  subtype?: string;
  title: string;
  body: string;
  qualifier?: string;
  noteId?: string;
  relativeUri?: string;
  quote?: string;
  entities?: string[];
  hubCardId?: string | null;
}

export const kbCardsGraph = (libraryId: string, projectId?: string) =>
  invoke<CardGraphData>('kb_cards_graph', { libraryId, projectId: projectId ?? null });

export const kbCardCreate = (libraryId: string, input: CardInput) =>
  invoke<KnowledgeCard>('kb_card_create', { libraryId, input });

export const kbCardUpdate = (libraryId: string, cardId: string, input: CardInput, expectedRevision: number) =>
  invoke<KnowledgeCard>('kb_card_update', { libraryId, cardId, input, expectedRevision });

export const kbCardSetStatus = (libraryId: string, cardId: string, status: KnowledgeCard['status']) =>
  invoke<void>('kb_card_set_status', { libraryId, cardId, status });

export const kbCardLink = (libraryId: string, fromCardId: string, predicate: string, toCardId: string, rationale: string, hubCardId?: string | null) =>
  invoke<CardLink>('kb_card_link', { libraryId, fromCardId, predicate, toCardId, rationale, hubCardId: hubCardId ?? null });

export const kbCardHubSet = (libraryId: string, hubCardId: string, cardId: string, member: boolean) =>
  invoke<void>('kb_card_hub_set', { libraryId, hubCardId, cardId, member });

export const kbCardHubMembers = (libraryId: string, hubCardId: string) =>
  invoke<KnowledgeCard[]>('kb_card_hub_members', { libraryId, hubCardId });

export const kbCardReviewQueue = (libraryId: string) =>
  invoke<KnowledgeCard[]>('kb_card_review_queue', { libraryId });
export interface ExtractSummary { created: number; skipped: number; byType: Record<string, number>; }
export interface CardSearchResult { query: string; hubs: KnowledgeCard[]; cards: KnowledgeCard[]; fallback: boolean; }
export interface CardQuality { total: number; active: number; proposed: number; stale: number; orphan: number; duplicateAssertions: number; anchorCurrentRate: number; hubCoverage: number; autoFailed: number; autoFailures: AutoRunFailure[]; }
export interface HubFace { hubId: string; title: string; cardType: CardType; memberCount: number; predicates: [string, number][]; timeBuckets: [string, number][]; }
export interface CardFaces { hubs: HubFace[]; uncategorized: number; }

export const kbCardsExtractModel = (libraryId: string, noteId?: string | null) =>
  invoke<ExtractSummary>('kb_cards_extract_model', { libraryId, noteId: noteId ?? null });
export const kbCardsExtract = (libraryId: string, noteId?: string | null) =>
  invoke<ExtractSummary>('kb_cards_extract', { libraryId, noteId: noteId ?? null });

// CR-142 第 2 条：打开卡片视图时自动增量抽取与锚点复核。
export interface AutoRunFailure { noteId: string; relativeUri: string; reason: string; }
export interface AutoRunSummary {
  documentsTotal: number; documentsDone: number; documentsAttempted: number;
  documentsSkipped: number; documentsRemaining: number;
  created: number; skippedDuplicate: number; failed: AutoRunFailure[]; cancelled: boolean;
}
export interface RecheckSummary { checked: number; relocated: number; stale: number; failed: number; }
export const kbCardsAutoRun = async (libraryId: string, runId: string, onProgress: (summary: AutoRunSummary) => void, projectId?: string, signal?: AbortSignal) => {
  const { Channel } = await import('@tauri-apps/api/core');
  if (signal?.aborted) throw new Error('KB_CARD_CANCELLED');
  const channel = new Channel<AutoRunSummary>();
  const cancel = () => { void kbCardsAutoCancel(libraryId, runId, projectId).catch(() => {}); };
  channel.onmessage = result => { if (signal?.aborted) cancel(); else onProgress(result); };
  signal?.addEventListener('abort', cancel, { once: true });
  try {
    return await invoke<AutoRunSummary>('kb_cards_auto_run', { libraryId, limit: 50, runId, action: 'run', projectId: projectId ?? null, channel });
  } finally {
    signal?.removeEventListener('abort', cancel);
    channel.onmessage = () => {};
  }
};
export const kbCardsAutoCancel = async (libraryId: string, runId: string, projectId?: string) => {
  const { Channel } = await import('@tauri-apps/api/core');
  const channel = new Channel<AutoRunSummary>();
  channel.onmessage = () => {};
  return invoke<AutoRunSummary>('kb_cards_auto_run', { libraryId, runId, action: 'cancel', projectId: projectId ?? null, channel });
};
export const kbCardRecheck = (libraryId: string, projectId?: string) =>
  invoke<RecheckSummary>('kb_card_recheck', { libraryId, projectId: projectId ?? null });
export const kbCardsSearch = (libraryId: string, query: string, projectId?: string) =>
  invoke<CardSearchResult>('kb_cards_search', { libraryId, query, projectId: projectId ?? null });
export const kbCardsQuality = (libraryId: string) => invoke<CardQuality>('kb_cards_quality', { libraryId });
export const kbCardsFaces = (libraryId: string) => invoke<CardFaces>('kb_cards_faces', { libraryId });

export interface PromoteSummary { created: number; skipped: number; }
export const kbCardPromoteEntities = (libraryId: string) => invoke<PromoteSummary>('kb_card_promote_entities', { libraryId });
export const kbCardDelete = (libraryId: string, cardId: string) => invoke<void>('kb_card_delete', { libraryId, cardId });
export const kbCardRestore = (libraryId: string, cardId: string) => invoke<void>('kb_card_restore', { libraryId, cardId });
export const kbCardRecycleList = (libraryId: string) => invoke<KnowledgeCard[]>('kb_card_recycle_list', { libraryId });
