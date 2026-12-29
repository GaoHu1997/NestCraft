import type { AttachmentMeta, ContextRef } from "@/api";

export interface ComposerDraftExtras {
  refs: ContextRef[];
  atts: AttachmentMeta[];
}

const empty: ComposerDraftExtras = { refs: [], atts: [] };
const extras = new Map<string, ComposerDraftExtras>();
const revisions = new Map<string, number>();
const listeners = new Set<() => void>();

export const subscribeComposerDraft = (listener: () => void) => {
  listeners.add(listener);
  return () => { listeners.delete(listener); };
};

export const getComposerDraft = (key: string) => extras.get(key) ?? empty;
export const composerDraftRevision = (key: string) => revisions.get(key) ?? 0;

export function setComposerDraft(key: string, value: ComposerDraftExtras) {
  if (value === empty) extras.delete(key);
  else extras.set(key, value);
  revisions.set(key, composerDraftRevision(key) + 1);
  listeners.forEach(listener => listener());
}

export function migrateComposerDraft(from: string, to: string) {
  if (from === to || extras.has(to)) return;
  const version = composerDraftRevision(from);
  const source = extras.get(from);
  if (source) extras.set(to, source);
  else extras.delete(to);
  extras.delete(from);
  // Moving a draft to its newly-created session is not a user edit. Keep the
  // version so an in-flight send can still distinguish later edits from this move.
  revisions.set(to, version);
  listeners.forEach(listener => listener());
}

export function clearComposerDraft(key: string, sent?: ComposerDraftExtras): boolean {
  const current = getComposerDraft(key);
  if (sent && (sent.refs !== current.refs || sent.atts !== current.atts)) return false;
  setComposerDraft(key, empty);
  return true;
}

export function restoreComposerDraft(key: string, refs: ContextRef[], atts: AttachmentMeta[]) {
  if (!refs.length && !atts.length) return;
  const current = getComposerDraft(key);
  const mergedRefs = [...current.refs];
  for (const ref of refs) {
    if (!mergedRefs.some(r => r.kind === ref.kind && r.objectId === ref.objectId && r.libraryId === ref.libraryId)) mergedRefs.push(ref);
  }
  setComposerDraft(key, { refs: mergedRefs, atts: [...current.atts, ...atts] });
}

export function restoreComposerDraftIfUnchanged(
  key: string,
  expectedRevision: number,
  refs: ContextRef[],
  atts: AttachmentMeta[],
): boolean {
  const current = getComposerDraft(key);
  if (composerDraftRevision(key) !== expectedRevision || current.refs.length || current.atts.length) return false;
  setComposerDraft(key, { refs: [...refs], atts: [...atts] });
  return true;
}

export function hasComposerDraftExtras(key: string): boolean {
  const current = getComposerDraft(key);
  return current.refs.length > 0 || current.atts.length > 0;
}

let attemptSerial = 0;

export interface SendDraftAttempt {
  readonly attemptId: string;
  readonly submittedAt: number;
  scope: string;
  sessionId: string | null;
  draftKey: string;
  originalText: string;
  refs: ContextRef[];
  atts: AttachmentMeta[];
  textRevision: number;
  composerRevision: number;
  accepted: boolean;
  /** 发送尚未建立会话，但原稿已放入暂停队列，等待用户显式回查/重发。 */
  retained?: boolean;
}

export interface SendDraftState {
  scope: string;
  sessionId: string | null;
  draftKey: string;
  text: string;
  textRevision: number;
  composerRevision: number;
  hasExtras: boolean;
}

export function createSendDraftAttempt(input: Omit<SendDraftAttempt, "accepted" | "attemptId" | "submittedAt">): SendDraftAttempt {
  const submittedAt = Date.now();
  return {
    ...input,
    attemptId: `submit-${submittedAt}-${++attemptSerial}`,
    submittedAt,
    refs: input.refs.map(ref => ({ ...ref })),
    atts: input.atts.map(att => ({ ...att })),
    accepted: false,
  };
}

export function bindSendDraftAttempt(attempt: SendDraftAttempt, sessionId: string, draftKey: string) {
  attempt.sessionId = sessionId;
  attempt.draftKey = draftKey;
}

export function acceptSendDraftAttempt(attempt: SendDraftAttempt) {
  attempt.accepted = true;
}

export function shouldRestoreSendDraft(attempt: SendDraftAttempt, current: SendDraftState): boolean {
  return !attempt.accepted
    && attempt.scope === current.scope
    && attempt.sessionId === current.sessionId
    && attempt.draftKey === current.draftKey
    && current.text === ""
    && attempt.textRevision === current.textRevision
    && attempt.composerRevision === current.composerRevision
    && !current.hasExtras;
}
