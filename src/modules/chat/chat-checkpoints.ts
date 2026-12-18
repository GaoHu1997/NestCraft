import * as api from "@/api";
import type {
  ChatMessage,
  ChatMessagesPage,
  ChatTurnCheckpoint,
  CheckpointRestoreResult,
  ContextRef,
  ModelCandidate,
  WorkspaceChangesSummary,
  WorktreeApplyResult,
} from "@/api";

export type {
  ChatMessagesPage,
  ChatTurnCheckpoint,
  CheckpointRestoreResult,
  WorkspaceChangesSummary,
  WorktreeApplyResult,
};

export interface InjectAiContextDetail {
  projectId?: string;
  serverId?: string;
  ref?: ContextRef;
  appendText?: string;
  focus?: boolean;
}

export const INJECT_AI_CONTEXT_EVENT = "app:inject-ai-context";

/**
 * 游标分页读取会话消息；当运行于未注册新命令的隔离测试夹具或旧仿真环境时，
 * 自动无损回退到既有 `api.chatMessages(sessionId)` 全量接口。
 */
export async function loadChatMessagesInitial(
  sessionId: string,
  limit = 100,
  truncateToolOutputBytes = 65536,
): Promise<ChatMessagesPage> {
  try {
    const page = await api.chatMessagesPage({
      sessionId,
      limit,
      truncateToolOutputBytes,
    });
    if (page && Array.isArray(page.items)) {
      return page;
    }
  } catch {
    // 平滑回退到旧全量接口
  }
  const items: ChatMessage[] = await api.chatMessages(sessionId);
  return {
    items,
    hasMore: false,
    nextBeforeCreatedAt: null,
    nextBeforeRowId: null,
    totalCount: items.length,
  };
}

export async function loadChatMessagesOlder(
  sessionId: string,
  beforeCreatedAt: number,
  beforeRowId: number,
  limit = 80,
  truncateToolOutputBytes = 65536,
): Promise<ChatMessagesPage> {
  return api.chatMessagesPage({
    sessionId,
    beforeCreatedAt,
    beforeRowId,
    limit,
    truncateToolOutputBytes,
  });
}

export async function safeCreateCheckpoint(
  sessionId: string,
  turnMessageId?: string | null,
  label?: string | null,
): Promise<ChatTurnCheckpoint | null> {
  try {
    return await api.chatCheckpointCreate({ sessionId, turnMessageId, label });
  } catch {
    return null;
  }
}

export async function safeListCheckpoints(sessionId: string): Promise<ChatTurnCheckpoint[]> {
  try {
    const list = await api.chatCheckpointList(sessionId);
    return Array.isArray(list) ? list : [];
  } catch {
    return [];
  }
}

export async function safeWorkspaceChanges(sessionId: string): Promise<WorkspaceChangesSummary | null> {
  try {
    const res = await api.chatWorkspaceChanges(sessionId);
    return res && Array.isArray(res.files) ? res : null;
  } catch {
    return null;
  }
}

/**
 * 动态判定当前会话模型与通道是否支持图片（多模态视觉输入）：
 * - 若候选模型显式声明 `vision: true` 或 `modalities` 包含视觉/图片输入，则在平台与主流 CLI 下放开；
 * - 若候选模型显式声明 `vision: false`，则关闭；
 * - 未显式声明时，Codex / Claude / Kimi CLI 默认允许图片附件。
 */
export function resolveVisionEnabled(
  runner: "cli" | "platform",
  cliId: string | null | undefined,
  model: ModelCandidate | null | undefined,
): boolean {
  const extra = model as (ModelCandidate & {
    vision?: boolean;
    supportsVision?: boolean;
    modalities?: string[];
    inputModalities?: string[];
  }) | null | undefined;

  if (extra) {
    if (extra.vision === true || extra.supportsVision === true) return true;
    const mods = [...(extra.modalities ?? []), ...(extra.inputModalities ?? [])].map(s => s.toLowerCase());
    if (mods.some(m => m.includes("image") || m.includes("vision") || m.includes("图片") || m.includes("视觉"))) {
      return true;
    }
    if (extra.vision === false) return false;
  }

  if (runner === "cli") {
    return cliId === "codex" || cliId === "claude" || cliId === "kimi";
  }
  return false;
}
