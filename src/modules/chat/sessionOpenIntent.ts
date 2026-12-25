/** CR-196：从工作区「在项目中打开」时把选中的会话交给项目 AI 工作台打开。
 *  单一待处理意图；ChatPanel 挂载或收到事件后按项目匹配消费，避免丢失或重复打开。 */
let pending: { projectId: string; sessionId: string } | null = null;

export const OPEN_SESSION_INTENT_EVENT = "app:open-session-intent";

export function requestOpenSession(projectId: string, sessionId: string) {
  pending = { projectId, sessionId };
  if (typeof window !== "undefined") window.dispatchEvent(new CustomEvent(OPEN_SESSION_INTENT_EVENT));
}

export function takeOpenSessionIntent(projectId: string): string | null {
  if (!pending || pending.projectId !== projectId) return null;
  const sessionId = pending.sessionId;
  pending = null;
  return sessionId;
}
