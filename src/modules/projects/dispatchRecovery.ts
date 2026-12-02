import type { DispatchPrepareInput, DispatchPrepared } from "@/api";
import { sameSelections } from "@/api/published-input-consumption";

export type SubmissionSnapshot = { version?: 1 | 2; input: DispatchPrepareInput; stories: string[]; featureTitle: string; publishedInputNotes?: string };
type StoredSubmission = { version: 1 | 2; projectId: string; snapshot: SubmissionSnapshot };
export type DispatchRecovery = { kind: "empty" } | { kind: "pending"; snapshot: SubmissionSnapshot }
  | { kind: "blocked"; error: string };

const databaseName = "nestcraft-managed-dispatch";
const storeName = "pending";
const unreadable = "此项目的原提交记录无法读取或不兼容。暂不能继续派发，请保留原记录。";
const unavailable = "无法在本机保存原请求，本次未发送。请重试读取后重新审阅。";
const validId = (value: unknown): value is string => typeof value === "string" && value.trim() === value && value.length > 0
  && value.length <= 256 && !/[\u0000-\u001f\u007f-\u009f]/.test(value);
const record = (value: unknown): value is Record<string, unknown> => !!value && typeof value === "object" && !Array.isArray(value);
const exactKeys = (value: Record<string, unknown>, allowed: string[]) => Object.keys(value).every(key => allowed.includes(key));
const storyId = (value: unknown): value is string => typeof value === "string" && /^(?:STORY|BUG)-\d{3,}$/.test(value);
const validSourceHash = (value: unknown): value is string => typeof value === "string" && /^(?:sha256:)?[a-fA-F0-9]{64}$/.test(value);
const sameIds = (left: string[], right: string[]) => left.length === right.length && new Set(left).size === left.length
  && new Set(right).size === right.length && [...left].sort().every((id, index) => id === [...right].sort()[index]);

export function isValidSubmissionSnapshot(value: unknown, projectId: string): value is SubmissionSnapshot {
  if (!record(value) || !exactKeys(value, value.version === 2 ? ["version","input","stories","featureTitle","publishedInputNotes"]
      : value.version === 1 ? ["version","input","stories","featureTitle"] : ["input", "stories", "featureTitle"])
    || (value.version !== undefined && value.version !== 1 && value.version !== 2) || !record(value.input)
    || typeof value.featureTitle !== "string" || value.featureTitle.length > 2000
    || value.version === 2 && (typeof value.publishedInputNotes !== "string" || new TextEncoder().encode(value.publishedInputNotes).length > 2000)
    || !Array.isArray(value.stories) || !value.stories.length || !value.stories.every(storyId)) return false;
  const input = value.input;
  if (!exactKeys(input, input.publishedInputs !== undefined || input.expectedInputPreviewHash !== undefined
      ? ["projectId", "featureId", "expectedSourceHash", "expectedBaseline", "requestId", "scopeStoryId", "stories", "publishedInputs", "expectedInputPreviewHash"]
      : ["projectId", "featureId", "expectedSourceHash", "expectedBaseline", "requestId", "scopeStoryId", "stories"])
    || input.projectId !== projectId || !validId(input.projectId) || typeof input.featureId !== "string" || !/^FEAT-\d{3,}$/.test(input.featureId)
    || !validId(input.requestId) || input.requestId.length > 160 || !validSourceHash(input.expectedSourceHash)
    || typeof input.expectedBaseline !== "string" || !/^(?:[a-f0-9]{40}|[a-f0-9]{64})$/i.test(input.expectedBaseline)
    || !(input.scopeStoryId == null || storyId(input.scopeStoryId))
    || !Array.isArray(input.stories) || !input.stories.length || input.stories.length > 500
    || (input.publishedInputs !== undefined && (!Array.isArray(input.publishedInputs) || input.publishedInputs.length > 2048))
    || (input.expectedInputPreviewHash != null && !(typeof input.expectedInputPreviewHash === "string" && /^sha256:[a-f0-9]{64}$/.test(input.expectedInputPreviewHash)))
    || ((input.publishedInputs?.length ?? 0) > 0 && (input.expectedInputPreviewHash == null || value.version !== 2))
    || (value.version === 2 && (input.publishedInputs?.length ?? 0) === 0)) return false;
  if (input.publishedInputs?.some(item => !record(item) || !exactKeys(item, ["successorStoryId","predecessorStoryId","artifactKey","publicationId","expectedPublicationHash","expectedRevision","historicalAcknowledged"])
    || !storyId(item.successorStoryId) || !storyId(item.predecessorStoryId) || !validId(item.artifactKey) || !validId(item.publicationId)
    || !/^sha256:[a-f0-9]{64}$/.test(String(item.expectedPublicationHash)) || !/^sha256:[a-f0-9]{64}$/.test(String(item.expectedRevision))
    || typeof item.historicalAcknowledged !== "boolean")) return false;
  for (const decision of input.stories) {
    if (!record(decision) || !exactKeys(decision, ["storyId", "disposition", ...(Object.prototype.hasOwnProperty.call(decision,"reason")?["reason"]:[])]) || !storyId(decision.storyId)) return false;
    if (decision.disposition === "execute") { if (decision.reason != null) return false; }
    else if (["deferred", "cancelled", "notReady"].includes(String(decision.disposition))) {
      if (typeof decision.reason !== "string" || !decision.reason.trim() || decision.reason !== decision.reason.trim()
        || new TextEncoder().encode(decision.reason).length > 2000 || /[\u0000-\u001f\u007f-\u009f]/.test(decision.reason)) return false;
    } else return false;
  }
  const decisions = input.stories as unknown as DispatchPrepareInput["stories"];
  const executions = decisions.filter(item => item.disposition === "execute").map(item => item.storyId);
  return new Set(decisions.map(item => item.storyId)).size === decisions.length && sameIds(value.stories, executions)
    && (input.scopeStoryId == null || executions.length === 1 && executions[0] === input.scopeStoryId);
}

function decode(value: unknown, projectId: string): DispatchRecovery {
  if (value === undefined) return { kind: "empty" };
  if (!record(value) || !exactKeys(value, ["version", "projectId", "snapshot"]) || ![1,2].includes(Number(value.version))
    || value.projectId !== projectId || !isValidSubmissionSnapshot(value.snapshot, projectId)) return { kind: "blocked", error: unreadable };
  return { kind: "pending", snapshot: value.snapshot };
}

function openDatabase(): Promise<IDBDatabase> {
  return new Promise((resolve, reject) => {
    const request = indexedDB.open(databaseName, 1);
    let refused = false;
    const timeout = setTimeout(() => { refused = true; reject(new Error(unreadable)); }, 8000);
    request.onupgradeneeded = () => request.result.createObjectStore(storeName, { keyPath: "projectId" });
    request.onerror = () => { clearTimeout(timeout); reject(new Error(unreadable)); };
    request.onblocked = () => { refused = true; clearTimeout(timeout); reject(new Error(unreadable)); };
    request.onsuccess = () => { clearTimeout(timeout); if (refused) request.result.close(); else resolve(request.result); };
  });
}

async function transaction<T>(mode: IDBTransactionMode, action: (store: IDBObjectStore, accept: (value: T) => void, abort: (error: Error) => void) => void): Promise<T> {
  const db = await openDatabase();
  try {
    return await new Promise<T>((resolve, reject) => {
      // Refuse to send unless this Chromium/WebView provides strict durability.
      const tx = db.transaction(storeName, mode, { durability: "strict" });
      if (tx.durability !== "strict") { tx.abort(); reject(new Error(unavailable)); return; }
      let result: T, failure: Error | undefined;
      tx.oncomplete = () => resolve(result);
      tx.onerror = () => reject(failure ?? new Error(unreadable));
      tx.onabort = () => reject(failure ?? new Error(unreadable));
      try { action(tx.objectStore(storeName), value => { result = value; }, error => { failure = error; tx.abort(); }); }
      catch (error) { failure = error instanceof Error ? error : new Error(unreadable); tx.abort(); }
    });
  } finally { db.close(); }
}

export async function readDispatchRecovery(projectId: string): Promise<DispatchRecovery> {
  try {
    if (!validId(projectId)) return { kind: "blocked", error: unreadable };
    return await transaction<DispatchRecovery>("readonly", (store, accept) => {
      const request = store.get(projectId);
      request.onsuccess = () => accept(decode(request.result, projectId));
    });
  } catch { return { kind: "blocked", error: unreadable }; }
}

export async function persistDispatchSnapshot(snapshot: SubmissionSnapshot): Promise<void> {
  if (!isValidSubmissionSnapshot(snapshot, snapshot.input.projectId)) throw new Error(unavailable);
  const stored: StoredSubmission = { version: snapshot.version === 2 ? 2 : 1, projectId: snapshot.input.projectId, snapshot: structuredClone(snapshot) };
  await transaction<void>("readwrite", (store, accept, abort) => {
    const read = store.get(stored.projectId);
    read.onsuccess = () => {
      if (read.result !== undefined) { abort(new Error("此项目已有原提交记录，请先核对原提交。")); return; }
      store.add(stored); accept(undefined);
    };
  });
  const readback = await readDispatchRecovery(stored.projectId);
  if (readback.kind !== "pending" || JSON.stringify(readback.snapshot) !== JSON.stringify(stored.snapshot)) throw new Error(unavailable);
}

/** This only clears the exact stored original after the caller proves an acceptable host result. */
export async function clearDispatchSnapshot(snapshot: SubmissionSnapshot): Promise<void> {
  await transaction<void>("readwrite", (store, accept, abort) => {
    const read = store.get(snapshot.input.projectId);
    read.onsuccess = () => {
      const current = decode(read.result, snapshot.input.projectId);
      if (current.kind !== "pending" || JSON.stringify(current.snapshot) !== JSON.stringify(snapshot)) {
        abort(new Error(unreadable)); return;
      }
      store.delete(snapshot.input.projectId); accept(undefined);
    };
  });
}

/** Locks are OS-released on WebView exit; the durable pending record remains. */
export async function withDispatchLock<T>(projectId: string, action: () => Promise<T>): Promise<T> {
  if (!navigator.locks) throw new Error(unreadable);
  return navigator.locks.request(`nestcraft:managed-dispatch:${projectId}`, { mode: "exclusive", ifAvailable: true }, lock => {
    if (!lock) throw new Error("此项目正在处理原提交，请稍后重试读取。");
    return action();
  });
}

export function isMatchingDispatchReceipt(value: unknown, snapshot: SubmissionSnapshot): value is DispatchPrepared {
  if (!record(value) || !record(value.batch) || !record(value.package)) return false;
  const batch = value.batch, pack = value.package, input = snapshot.input;
  if (!validId(batch.id) || batch.projectId !== input.projectId || !Array.isArray(batch.tasks)
    || !validId(pack.id) || pack.projectId !== input.projectId || pack.featureId !== input.featureId
    || !Number.isSafeInteger(pack.revision) || Number(pack.revision) < 1 || !validId(pack.packageHash)
    || !["prepared", "confirmed"].includes(String(pack.state)) || !Array.isArray(pack.stories) || !record(pack.coverage)
    || !Number.isSafeInteger(pack.coverage.mapped) || !Number.isSafeInteger(pack.coverage.required)) return false;
  if (snapshot.version === 2) {
    const binding = value.publishedInputBinding;
    if (!record(binding) || !exactKeys(binding, ["schemaVersion","requestId","projectId","featureId","sourceManifestHash","baseline","inputPreviewHash","publishedInputs"])
      || binding.schemaVersion !== 2 || binding.requestId !== input.requestId || binding.projectId !== input.projectId
      || binding.featureId !== input.featureId || binding.sourceManifestHash !== input.expectedSourceHash
      || binding.baseline !== input.expectedBaseline || binding.inputPreviewHash !== input.expectedInputPreviewHash
      || !Array.isArray(binding.publishedInputs) || !sameSelections(binding.publishedInputs as NonNullable<DispatchPrepareInput["publishedInputs"]>, input.publishedInputs ?? [])) return false;
  }
  else if (value.publishedInputBinding !== null) return false;
  const level = input.scopeStoryId == null ? "feature" : "story";
  if (batch.scopeKind !== level || pack.workLevel !== level) return false;
  if (!batch.tasks.every(task => record(task) && validId(task.id) && task.batchId === batch.id && task.projectId === input.projectId
    && task.featureId === input.featureId && storyId(task.storyId))) return false;
  const tasks = batch.tasks as { id: string; storyId: string }[];
  if (new Set(tasks.map(task => task.id)).size !== tasks.length || !sameIds(tasks.map(task => task.storyId), snapshot.stories)
    || pack.stories.length !== input.stories.length) return false;
  const returned = new Set<string>();
  return pack.stories.every(story => {
    if (!record(story) || !storyId(story.storyId) || returned.has(story.storyId)) return false;
    returned.add(story.storyId);
    const expected = input.stories.find(item => item.storyId === story.storyId);
    return !!expected && expected.disposition === story.disposition && (expected.disposition === "execute"
      ? story.reasonRef == null : story.reasonRef === `用户预检：${expected.reason}`);
  });
}
