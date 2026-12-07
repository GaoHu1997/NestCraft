export interface TerminalFailureLike {
  id: string;
  role: string;
  turnId?: string | null;
  kind?: string | null;
  createdAt?: number;
}

export function isTerminalFailure(message: TerminalFailureLike): boolean {
  return message.role === "error" || (message.role === "system" && message.kind === "turnFailure");
}

export function turnFailureMessageId(turnId: string): string {
  return `msg-${turnId}-failure`;
}

/**
 * 快照与本地缓存使用同一轮次终态错误时，优先快照；快照暂缺时保留本地错误。
 * 以 turnId 去重，避免本地 `error-*` 与持久化 `msg-*-failure` 短暂重复。
 */
export function mergeMissingTerminalFailures<T extends TerminalFailureLike>(snapshot: T[], cached: T[]): T[] {
  const ids = new Set(snapshot.map(message => message.id));
  const turns = new Set(
    snapshot
      .filter(isTerminalFailure)
      .map(message => message.turnId)
      .filter((turnId): turnId is string => typeof turnId === "string" && turnId.length > 0),
  );
  const missing: T[] = [];
  for (const message of cached) {
    if (!isTerminalFailure(message) || ids.has(message.id)) continue;
    if (message.turnId && turns.has(message.turnId)) continue;
    if (message.turnId) turns.add(message.turnId);
    missing.push(message);
    ids.add(message.id);
  }
  if (!missing.length) return snapshot;

  const merged = [...snapshot];
  for (const message of missing) {
    const at = message.createdAt == null
      ? -1
      : merged.findIndex(row => row.createdAt != null && row.createdAt > message.createdAt!);
    if (at < 0) merged.push(message);
    else merged.splice(at, 0, message);
  }
  return merged;
}

/**
 * 将每轮最后一个终态错误移到该轮末尾；错误之后再有迟到过程块时，
 * 仍按错误卡渲染，而不是掉进默认折叠的过程区。
 */
export function promoteLastTerminalFailure<T extends TerminalFailureLike>(messages: readonly T[]): T[] {
  const ordered = [...messages];
  let start = 0;
  for (let index = 0; index <= ordered.length; index += 1) {
    if (index < ordered.length && ordered[index].role !== "user") continue;
    let last = -1;
    for (let cursor = start; cursor < index; cursor += 1) {
      if (isTerminalFailure(ordered[cursor])) last = cursor;
    }
    if (last >= 0 && last !== index - 1) {
      const [failure] = ordered.splice(last, 1);
      ordered.splice(index - 1, 0, failure);
    }
    start = index;
  }
  return ordered;
}

/** CR-127：最终失败状态条所需的展示字段；技术字段只在原文真实存在时返回。 */
export interface TerminalErrorView {
  title: string;
  summary: string;
  detail: string;
  http: string | null;
  errorType: string | null;
  requestPath: string | null;
  requestId: string | null;
}

export interface TerminalErrorInput {
  content: string;
  errorDetail?: string | null;
}

const HIDDEN = "[已隐藏]";

/**
 * CR-127：错误详情可能来自 CLI stderr 或历史记录，进入 DOM 前统一脱敏。
 * 后端持久化前也会执行同等处理；这里作为前端最后一道防线。
 */
export function redactErrorText(raw: string): string {
  return raw
    .replace(/\u001b\[[0-?]*[ -/]*[@-~]/g, "")
    .replace(/(https?:\/\/)[^/\s:@]+:[^/\s@]+@/gi, `$1${HIDDEN}@`)
    .replace(/(authorization\s*[:=]\s*)(?:bearer\s+)?[^\s,;]+/gi, `$1${HIDDEN}`)
    .replace(/\b(bearer\s+)[A-Za-z0-9._~+/=-]+/gi, `$1${HIDDEN}`)
    .replace(/\bsk-[A-Za-z0-9_-]{8,}\b/g, HIDDEN)
    .replace(/\b(?:ghp_|github_pat_|xox[baprs]-)[A-Za-z0-9_-]{8,}\b/g, HIDDEN)
    .replace(/(\b(?:api[_-]?key|access[_-]?token|refresh[_-]?token|x-api-key|password|secret|token)\b\s*[:=：]\s*)(["']?)([^"'\s,;}\]]+)(["']?)/gi, `$1$2${HIDDEN}$4`)
    .replace(/(--?(?:api[-_]?key|token|secret|password)\s+)\S+/gi, `$1${HIDDEN}`);
}

/** 终态文案只去掉指向已移除按钮的“重试”，不改写自动重连等过程描述。 */
function normalizeErrorSummary(raw: string): string {
  return raw
    .replace(/请稍后重试/g, "请稍后重新发送")
    .replace(/稍后重试/g, "稍后重新发送")
    .replace(/后再重试/g, "后再重新发送")
    .replace(/后重试/g, "后重新发送")
    .replace(/再重试/g, "再重新发送")
    .replace(/请重试/g, "请重新发送");
}

function firstCapture(raw: string, patterns: readonly RegExp[]): string | null {
  for (const pattern of patterns) {
    const match = raw.match(pattern);
    if (match?.[1]) return match[1];
  }
  return null;
}

function extractHttpStatus(raw: string): string | null {
  return firstCapture(raw, [
    /(?:unexpected\s+status|http(?:\s+status)?|status(?:\s+code)?)\s*[:：=]?\s*([1-5]\d{2})\b/i,
    /\b(400|401|403|404|408|409|422|429|500|502|503|504)\b/,
  ]);
}

function extractErrorType(raw: string): string | null {
  const patterns = [
    /["'](?:type|code|error_type)["']\s*:\s*["']([A-Za-z0-9_.-]+)["']/i,
    /\berror(?:_type|\s+type)\s*[:=：]\s*["']?([A-Za-z0-9_.-]+)/i,
    /\b(permission_error|invalid_request_error|authentication_error|rate_limit_error|server_error|upstream_error|timeout_error|invalid_request|permission_denied|rate_limit)\b/i,
  ];
  for (const pattern of patterns) {
    const match = raw.match(pattern);
    const value = match?.[1]?.trim();
    if (value && value.toLowerCase() !== "error") return value;
  }
  return null;
}

function extractRequestPath(raw: string): string | null {
  const patterns = [
    /["'](?:url|endpoint|request_url|path)["']\s*:\s*["']([^"']+)["']/i,
    /(?:url|endpoint|request(?:\s+url)?|path)\s*[:=：]\s*["']?((?:https?:\/\/|\/)[^\s"',}]+)/i,
  ];
  for (const pattern of patterns) {
    const match = raw.match(pattern);
    if (!match?.[1]) continue;
    const candidate = match[1].trim().replace(/[),.;'"，。；]+$/, "");
    if (/^https?:\/\//i.test(candidate)) {
      const path = candidate.replace(/^https?:\/\/[^/]+/i, "").split(/[?#]/, 1)[0];
      return path || "/";
    }
    if (candidate.startsWith("/")) return candidate.split(/[?#]/, 1)[0] || "/";
  }
  return null;
}

function extractRequestId(raw: string): string | null {
  return firstCapture(raw, [
    /(?:request[ _-]?id|requestid|x-request-id)["']?\s*[:=：]\s*["']?([A-Za-z0-9._:-]{3,})/i,
  ]);
}

/**
 * CR-127：不依赖固定协议构造失败视图。摘要与详情均来自真实消息；
 * HTTP、类型、路径和 request id 解析不到时返回 null，由界面隐藏对应项。
 */
export function presentTerminalError(input: TerminalErrorInput): TerminalErrorView {
  const rawContent = typeof input.content === "string" ? input.content : "";
  const rawDetail = typeof input.errorDetail === "string" ? input.errorDetail : "";
  const stopped = rawContent.trim() === "已停止本次生成";
  const normalizedSummary = normalizeErrorSummary(redactErrorText(rawContent)).trim();
  const summary = (stopped && normalizedSummary === "已停止本次生成" ? "本次生成已停止。" : normalizedSummary)
    || (stopped ? "本次生成已停止。" : "请求失败，但未返回可读的错误信息。");
  const detailText = redactErrorText(rawDetail.trim() ? rawDetail : rawContent).trim() || summary;
  const metadataText = `${rawContent}\n${rawDetail}`;
  return {
    title: stopped ? "已停止生成" : "请求未完成",
    summary,
    detail: detailText,
    http: extractHttpStatus(metadataText),
    errorType: extractErrorType(metadataText),
    requestPath: extractRequestPath(metadataText),
    requestId: extractRequestId(metadataText),
  };
}
