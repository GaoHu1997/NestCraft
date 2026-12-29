/** CR-196：会话集合跨入口变更通知（工作区 / 项目 AI 工作台 / 设置归档会话共用）。
 *  仅通知界面重新读取，不携带消息正文或任何敏感内容。 */
export interface ChatSessionsChangedDetail {
  projectId?: string;
  sessionId?: string;
  archived?: boolean;
  deleted?: boolean;
  restored?: boolean;
  /** CR-196 v1.2：工作区原位重命名后同步当前会话标题。 */
  title?: string;
  /** BUG-069：轻量已读同步，仅就地清除目标会话未读标记，不触发全量列表重拉。 */
  read?: boolean;
  /** BUG-069：轻量未读状态同步（例如后台完成新未读或已读写入失败回滚）。 */
  unread?: string | null;
}

export const CHAT_SESSIONS_CHANGED_EVENT = "app:chat-sessions-changed";

export function notifyChatSessionsChanged(detail: ChatSessionsChangedDetail = {}) {
  if (typeof window === "undefined") return;
  window.dispatchEvent(new CustomEvent<ChatSessionsChangedDetail>(CHAT_SESSIONS_CHANGED_EVENT, { detail }));
}

export function onChatSessionsChanged(handler: (detail: ChatSessionsChangedDetail) => void): () => void {
  if (typeof window === "undefined") return () => {};
  const listener = (event: Event) => handler(((event as CustomEvent<ChatSessionsChangedDetail>).detail) || {});
  window.addEventListener(CHAT_SESSIONS_CHANGED_EVENT, listener);
  return () => window.removeEventListener(CHAT_SESSIONS_CHANGED_EVENT, listener);
}
