import { invoke } from "./index";
export interface CompileConfig {
  enabled: boolean;
  providerId: string;
  modelId: string;
  providerProtocol: string;
  sendBodyConsent: boolean;
  inputCharBudget: number;
  outputTokenBudget: number;
  maxRequests: number;
  purpose?: string | null;
  schema?: string | null;
}
export interface CompileSource {
  id: string;
  libraryId: string;
  noteId: string;
  chunkId: string;
  sourceHash: string;
  parseGeneration: string;
  locator: Record<string, unknown>;
  quote: string;
  grantRevision: number;
}
export interface CompileCandidate {
  id: string;
  taskId: string;
  libraryId: string;
  kind: string;
  path: string;
  candidatePath: string;
  baseHash: string | null;
  contentHash: string;
  status: string;
  generated: boolean;
  modelId: string;
  ruleVersion: string;
  sources: CompileSource[];
}
export interface CompileTask {
  id: string;
  status: string;
  errorCode: string | null;
  attempt: number;
}
export interface CompileReview {
  id: string;
  candidateId: string;
  kind: string;
  title: string;
  description: string;
  state: string;
  actor: string | null;
  reason: string | null;
}
export interface CompilePublication {
  operationId: string;
  candidateId: string;
  state: string;
  indexTaskId: string | null;
  receipt: string | null;
  errorCode: string | null;
}
export interface CanonicalCandidate {
  candidateId: string;
  libraryId: string;
  method: string;
  status: string;
  mentionIds: string[];
  label: string;
  kind: string;
  qualifier: string;
  generation: number;
  graphHash: string;
  sources: {
    noteId: string;
    relativeUri: string;
    quote: string;
    sourceHash: string;
    chunkId: string;
    heading: string;
  }[];
}
export interface CanonicalAction {
  action: "merge" | "split" | "revoke" | "undo";
  mentionIds: string[];
  groups: { canonicalId: string | null; mentionIds: string[] }[];
  targetCanonicalId: string | null;
  method: string;
  expectedGeneration: number;
  expectedGraphHash: string;
  idempotencyKey: string;
  reason: string;
  undoOf: string | null;
}
export interface CanonicalReceipt {
  operationId: string;
  action: string;
  status: string;
  canonicalIds: string[];
  mentionIds: string[];
  generation: number;
  reversible: boolean;
  undoOf: string | null;
}
export interface CompileDiff {
  candidateText: string;
  targetText: string | null;
  targetHash: string | null;
  baseHash: string | null;
  conflict: boolean;
  isNew: boolean;
}
export interface CompileLintItem {
  kind: string;
  noteId: string;
  path: string;
  title: string;
  detail: string;
}
export interface CompileSourceDisplay {
  title: string;
  path: string;
  location?: string;
}
export const compileDiff = (libraryId: string, candidateId: string) =>
  call<CompileDiff>("diff", libraryId, { candidateId });
export const compileStructureLint = (libraryId: string) =>
  call<CompileLintItem[]>("structure_lint", libraryId);
export const compileSemanticLint = (libraryId: string) =>
  call<unknown>("semantic_lint", libraryId);
export const compileResearch = (libraryId: string, query: string) =>
  call<unknown>("research", libraryId, { query });
const call = <T>(
  command: string,
  libraryId: string,
  args: Record<string, unknown> = {},
) => invoke<T>(`kb_compile_${command}`, { libraryId, ...args });
export const compileConfigGet = (libraryId: string) =>
  call<CompileConfig>("config_get", libraryId);
export const compileConfigSave = (libraryId: string, config: CompileConfig) =>
  call<void>("config_save", libraryId, { config });
export const compileManifest = (
  libraryId: string,
  cursor: string | null = null,
) =>
  call<{
    sources: CompileSource[];
    sourceDisplays: Record<string, CompileSourceDisplay>;
    nextCursor: string | null;
  }>("source_manifest", libraryId, { cursor, limit: 8 });
export const compileStart = (
  libraryId: string,
  selection: { noteId: string; ordinal: number }[],
  requestId: string,
) => call<CompileTask>("start", libraryId, { selection, requestId });
export const compileTask = (libraryId: string, taskId: string) =>
  call<CompileTask>("task", libraryId, { taskId });
export const compileTaskAction = (
  libraryId: string,
  taskId: string,
  action: "cancel" | "retry",
) => call<CompileTask>(action, libraryId, { taskId });
export const compileRecover = (libraryId: string) =>
  call<number>("recover", libraryId);
export const compileCandidates = (libraryId: string) =>
  call<CompileCandidate[]>("candidates", libraryId);
export const compilePreview = (libraryId: string, candidateId: string) =>
  call<[CompileCandidate, string]>("preview", libraryId, { candidateId });
export const compileReviews = (libraryId: string) =>
  call<CompileReview[]>("reviews", libraryId);
export const compileReviewAction = (
  libraryId: string,
  candidateId: string,
  action: string,
  idempotencyKey: string,
  reason: string,
) =>
  call<string>("review_action", libraryId, {
    candidateId,
    action,
    idempotencyKey,
    reason,
  });
export const compilePublish = (
  libraryId: string,
  candidateId: string,
  idempotencyKey: string,
  reason: string,
) =>
  call<CompilePublication>("publish", libraryId, {
    candidateId,
    idempotencyKey,
    reason,
  });
export const compilePublicationStatus = (
  libraryId: string,
  operationId: string,
) => call<CompilePublication>("publication_status", libraryId, { operationId });
export const compilePublicationRetry = (
  libraryId: string,
  operationId: string,
) => call<CompilePublication>("publication_retry", libraryId, { operationId });
export const compileSubmit = (
  libraryId: string,
  kind: "query" | "research",
  title: string,
  body: string,
  sources: CompileSource[],
  idempotencyKey: string,
) =>
  call<string>("submit_generated", libraryId, {
    kind,
    title,
    body,
    sources,
    idempotencyKey,
  });
export const compileCanonicalCandidates = (libraryId: string) =>
  call<CanonicalCandidate[]>("canonical_candidates", libraryId, { limit: 30 });
export const compileCanonicalResolve = (
  libraryId: string,
  request: CanonicalAction,
) => call<CanonicalReceipt>("canonical_resolve", libraryId, { request });
