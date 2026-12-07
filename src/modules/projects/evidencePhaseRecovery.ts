/** FEAT-020 exact start-request journal. It never authorizes or replays an operation. */
import { invoke } from "@tauri-apps/api/core";
import type { EvidenceRun } from "@/api";
export interface EvidenceStartJournal {
  projectId: string; taskId: string; planHash: string; authorizationId: string;
  requestId: string; binding: string; status: "pending" | "resolved"; runId?: string;
}
export interface EvidenceRequestResult {
  projectId: string; taskId: string; planHash: string; authorizationId: string; requestId: string;
  run: EvidenceRun | null;
}
const prefix = (project: string, task: string) => `nestcraft:evidence-start:v1:${encodeURIComponent(project)}:${encodeURIComponent(task)}:`;
const key = (request: EvidenceStartJournal) => prefix(request.projectId, request.taskId) + encodeURIComponent(request.planHash) + ":" + encodeURIComponent(request.authorizationId);
const validString = (value: unknown): value is string => typeof value === "string" && value.trim().length > 0;
function parseJournal(raw: string | null): EvidenceStartJournal {
  const value = JSON.parse(raw ?? "null") as EvidenceStartJournal;
  if (!value || typeof value !== "object" || Array.isArray(value) ||
      Object.keys(value).some(k => !["projectId", "taskId", "planHash", "authorizationId", "requestId", "binding", "status", "runId"].includes(k)) ||
      ![value.projectId, value.taskId, value.planHash, value.authorizationId, value.requestId, value.binding].every(validString) ||
      !["pending", "resolved"].includes(value.status) ||
      (value.status === "resolved" ? !validString(value.runId) : value.runId !== undefined)) {
    throw new Error("阶段启动记录损坏；保持锁定并核对原请求。");
  }
  return value;
}
/** Task-wide lock covers durable claim, IPC and CAS acknowledgement. Unsupported contexts fail closed. */
export async function withEvidenceJournalLock<T>(project: string, task: string, action: () => Promise<T>): Promise<T> {
  if (!navigator.locks) throw new Error("当前环境无法锁定原请求，未发起阶段审查。");
  return navigator.locks.request(prefix(project, task), { mode: "exclusive", ifAvailable: true }, async lock => {
    if (!lock) throw new Error("另一视图正在操作此任务的原请求；请刷新并核对原请求。");
    return action();
  });
}
export function readEvidenceJournals(project: string, task: string): EvidenceStartJournal[] {
  const records: EvidenceStartJournal[] = [];
  for (let i = 0; i < localStorage.length; i++) {
    const name = localStorage.key(i);
    if (!name?.startsWith(prefix(project, task))) continue;
    const value = parseJournal(localStorage.getItem(name));
    if (value.projectId !== project || value.taskId !== task) throw new Error("阶段启动记录身份不一致；保持锁定。");
    if (key(value) !== name || (value.status === "resolved" && !value.runId)) throw new Error("阶段启动记录身份不一致；保持锁定。");
    records.push(value);
  }
  return records;
}
export function saveEvidenceJournal(request: EvidenceStartJournal, expected?: EvidenceStartJournal): void {
  parseJournal(JSON.stringify(request));
  const previousRaw = localStorage.getItem(key(request));
  if (expected) {
    if (key(expected) !== key(request) || !previousRaw || JSON.stringify(parseJournal(previousRaw)) !== JSON.stringify(expected) ||
        request.requestId !== expected.requestId || request.binding !== expected.binding || expected.status !== "pending" || request.status !== "resolved") {
      throw new Error("原请求记录已变化；保留已有身份，不覆盖或重放。");
    }
  } else if (previousRaw !== null || request.status !== "pending") {
    throw new Error("原请求已存在；保留已有身份，请核对原请求。");
  }
  const encoded = JSON.stringify(request);
  localStorage.setItem(key(request), encoded);
  if (localStorage.getItem(key(request)) !== encoded) throw new Error("启动记录未持久保存，未发起阶段审查。");
}
export async function queryEvidenceRequest(request: EvidenceStartJournal): Promise<EvidenceRequestResult> {
  const result = await invoke<EvidenceRequestResult>("execution_evidence_query_request", {
    projectId: request.projectId, taskId: request.taskId, planHash: request.planHash,
    authorizationId: request.authorizationId, requestId: request.requestId,
  });
  if (result.projectId !== request.projectId || result.taskId !== request.taskId || result.planHash !== request.planHash || result.authorizationId !== request.authorizationId || result.requestId !== request.requestId) throw new Error("查询回执不属于原启动请求，保持未知保护。");
  if (result.run && (!validString(result.run.runId) || !["started", "passed", "failed", "blocked", "unknown", "cancelled", "invalidated"].includes(result.run.state) || !Number.isSafeInteger(result.run.revision) || result.run.revision < 0)) throw new Error("原请求回执缺少可信运行身份，保持未知保护。");
  return result;
}
