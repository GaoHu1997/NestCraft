import { invoke } from './index';

export interface EntityConfig {
  providerId: string;
  modelId: string;
  protocol: string;
  sendBodyConsent: boolean;
  inputCharBudget: number;
  outputTokenBudget: number;
  maxRequests: number;
}
export interface EntityNode { id: string; label: string; kind: string; qualifier: string; noteId: string; }
export interface EntityEvidence {
  noteId: string; relativeUri: string; title: string; heading: string; chunkId: string;
  quote: string; sourceHash: string; sourceRevision: string; modelId: string;
  providerId: string; ruleVersion: string; status: 'pending-review' | 'stale';
  quoteStartByte: number; quoteEndByte: number;
}
export interface EntityEdge { id: string; source: string; target: string; predicate: string; evidence: EntityEvidence[]; }
export interface EntityGraphData {
  nodes: EntityNode[]; edges: EntityEdge[]; sourceRevision: string; generation: number;
  status: 'ready' | 'empty' | 'stale' | 'unconfigured' | 'not-built'; message: string; truncated: boolean;
}
export const entityConfigGet = (libraryId: string) => invoke<EntityConfig>('kb_entities_config_get', { libraryId });
export const entityConfigSave = (libraryId: string, config: EntityConfig) => invoke<void>('kb_entities_config_save', { libraryId, config });
export const entityGraph = (libraryId: string, noteId?: string | null, projectId?: string | null) =>
  invoke<EntityGraphData>('kb_entities_graph', { libraryId, noteId: noteId ?? null, projectId: projectId ?? null });
export interface EntityQuery {
  kind: 'overview' | 'search' | 'neighborhood' | 'path'; center?: string; direction?: 'in' | 'out' | 'both';
  depth?: number; predicate?: string; search?: string; start?: string; end?: string;
  nodeLimit?: number; edgeLimit?: number; expectedGeneration?: number; expectedRevision?: string;
}
export interface EntityQueryResult {
  graph: EntityGraphData; totalNodes: number; totalEdges: number; matchedNodes: number; matchedEdges: number;
  scope: EntityQuery['kind']; direction: 'in' | 'out' | 'both'; depth: number;
  pathNodes: string[]; pathEdges: string[]; found: boolean; budgetExhausted: boolean; coverage: string; predicates: string[];
}
export const entityQuery = (libraryId: string, query: EntityQuery, projectId?: string | null) =>
  invoke<EntityQueryResult>('kb_entities_query', { libraryId, query, projectId: projectId ?? null });
