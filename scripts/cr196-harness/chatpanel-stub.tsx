import { useEffect, useMemo, useRef, useState } from "react";
import type { SessionMeta } from "@/api";
import * as api from "@/api";

/** CR-196 软件隔离验证专用 ChatPanel 替身：保留 ChatController 契约与会话切换/新建行为，
 *  用真实 api 调用模拟后端；不验证真实 ChatPanel 内部渲染，真实 ChatPanel 改动仅为增量事件订阅。 */
export function ChatPanel(props: {
  projectId?: string;
  onController?: (controller: unknown | null) => void;
  [key: string]: unknown;
}) {
  const [sessions, setSessions] = useState<SessionMeta[]>([]);
  const [currentId, setCurrentId] = useState<string | null>(null);
  const [loading, setLoading] = useState<"first" | "idle">("first");
  const [runningIds, setRunningIds] = useState<string[]>([]);
  const currentRef = useRef<string | null>(null);
  currentRef.current = currentId;

  useEffect(() => {
    let alive = true;
    setLoading("first");
    setCurrentId(null);
    setSessions([]);
    void (async () => {
      try {
        const page = await api.chatSessionsPage({ projectId: props.projectId, limit: 100 });
        if (!alive) return;
        setSessions(page.items);
        setLoading("idle");
        if (page.items[0]) setCurrentId(page.items[0].id);
      } catch {
        if (alive) setLoading("idle");
      }
    })();
    return () => { alive = false; };
  }, [props.projectId]);

  useEffect(() => {
    const onChanged = () => {
      const pid = props.projectId;
      void api.chatSessionsPage({ projectId: pid, limit: 100 }).then((page) => {
        setSessions(page.items);
        if (currentRef.current && !page.items.some((s) => s.id === currentRef.current)) {
          setCurrentId(page.items[0]?.id ?? null);
        }
      }).catch(() => {});
    };
    window.addEventListener("app:chat-sessions-changed", onChanged);
    return () => window.removeEventListener("app:chat-sessions-changed", onChanged);
  }, [props.projectId]);

  const actions = useMemo(() => ({
    openSession: (meta: SessionMeta) => { setCurrentId(meta.id); },
    newSession: () => {
      void api.chatSessionCreate({ projectId: props.projectId }).then((meta) => {
        setSessions((prev) => [meta, ...prev.filter((s) => s.id !== meta.id)]);
        setCurrentId(meta.id);
        window.dispatchEvent(new CustomEvent("app:chat-sessions-changed", { detail: { projectId: props.projectId, sessionId: meta.id } }));
      }).catch(() => {});
    },
    loadMore: () => {},
    search: () => {},
    showAll: () => {},
    retry: () => {},
    remove: (id: string) => { void api.chatSessionDelete(id); },
    copyId: () => {},
    fork: () => {},
    pin: () => {},
    rename: () => {},
  }), [props.projectId]);

  const controller = useMemo(() => ({
    sessions,
    currentId,
    runningIds,
    total: sessions.length,
    hasMore: false,
    loading,
    error: null,
    keyword: "",
    ...actions,
  }), [sessions, currentId, runningIds, loading, actions]);

  useEffect(() => {
    props.onController?.(controller);
  }, [controller]);
  useEffect(() => () => { props.onController?.(null); }, []);

  const current = sessions.find((s) => s.id === currentId) ?? null;
  return (
    <div className="chat-panel wb-chat-panel" data-stub-project={props.projectId ?? ""} data-stub-current={currentId ?? ""}>
      <div className="stub-chat-head">{current ? current.title : "未选择会话"}</div>
      <div className="stub-chat-sub">{props.projectId} · {currentId ?? "none"}</div>
    </div>
  );
}
