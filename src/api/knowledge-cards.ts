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
export interface CardQuality { total: number; active: number; proposed: number; stale: number; orphan: number; duplicateAssertions: number; anchorCurrentRate: number; hubCoverage: number; }
export interface HubFace { hubId: string; title: string; cardType: CardType; memberCount: number; predicates: [string, number][]; timeBuckets: [string, number][]; }
export interface CardFaces { hubs: HubFace[]; uncategorized: number; }

export const kbCardsExtractModel = (libraryId: string, noteId?: string | null) =>
  invoke<ExtractSummary>('kb_cards_extract_model', { libraryId, noteId: noteId ?? null });
export const kbCardsExtract = (libraryId: string, noteId?: string | null) =>
  invoke<ExtractSummary>('kb_cards_extract', { libraryId, noteId: noteId ?? null });
export const kbCardsSearch = (libraryId: string, query: string, projectId?: string) =>
  invoke<CardSearchResult>('kb_cards_search', { libraryId, query, projectId: projectId ?? null });
export const kbCardsQuality = (libraryId: string) => invoke<CardQuality>('kb_cards_quality', { libraryId });
export const kbCardsFaces = (libraryId: string) => invoke<CardFaces>('kb_cards_faces', { libraryId });

export interface PromoteSummary { created: number; skipped: number; }
export const kbCardPromoteEntities = (libraryId: string) => invoke<PromoteSummary>('kb_card_promote_entities', { libraryId });
export const kbCardDelete = (libraryId: string, cardId: string) => invoke<void>('kb_card_delete', { libraryId, cardId });
export const kbCardRestore = (libraryId: string, cardId: string) => invoke<void>('kb_card_restore', { libraryId, cardId });
export const kbCardRecycleList = (libraryId: string) => invoke<KnowledgeCard[]>('kb_card_recycle_list', { libraryId });
