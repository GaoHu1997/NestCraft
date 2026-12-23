import { useCallback, useEffect, useRef, useState } from "react";
import { Icon } from "@/components/icons";
import { useToast } from "@/components/ui";
import { getSetting } from "@/api";
import {
  memoryClearSession,
  memoryCreateItem,
  memoryDeleteItem,
  memoryListItems,
  memoryMoveItemScope,
  memoryResedimentSession,
  memoryTierOverview,
} from "@/api/memory";
import type { MemoryItem, MemoryTier, MemoryTierOverview } from "@/api/memory";
import { useChatOverlay } from "./overlay";

const KIND_LABELS: Record<string, string> = {
  fact: "事实",
  preference: "偏好",
  goal: "目标",
  event: "事件",
  decision: "决策",
  relation: "关系",
};

function errText(e: unknown): string {
  return e instanceof Error ? e.message : String(e);
}

/** CR-167：AI 会话顶栏内嵌三层记忆快捷治理浮层（会话临时记忆 / 项目记忆 / 全局个人记忆）。 */
export function SessionMemoryMenu({
  sessionId,
  projectId,
  messageCount,
}: {
  sessionId: string | null;
  projectId?: string;
  messageCount: number;
}) {
  const overlay = useChatOverlay();
  const toast = useToast();
  const open = overlay.activeOverlay === "memory";
  const [tier, setTier] = useState<MemoryTier>("session");
  const [overview, setOverview] = useState<MemoryTierOverview | null>(null);
  const [items, setItems] = useState<MemoryItem[] | null>(null);
  const [busyId, setBusyId] = useState<string | null>(null);
  const [resedimenting, setResedimenting] = useState(false);
  const [clearing, setClearing] = useState(false);
  const [adding, setAdding] = useState(false);
  const [draftText, setDraftText] = useState("");
  const [draftKind, setDraftKind] = useState("event");
  /** CR-180：null 表示尚未读取设置；关闭时所有 AI 记忆 scope 都不可用。 */
  const [memoryEnabled, setMemoryEnabled] = useState<boolean | null>(null);
  const [memorySettingLoaded, setMemorySettingLoaded] = useState(false);
  const [memorySettingError, setMemorySettingError] = useState(false);
  const loadSeq = useRef(0);

  const activeScope = memoryEnabled !== true ? "" : tier === "personal"
    ? "global"
    : tier === "project"
    ? (projectId ? `project:${projectId}` : "")
    : (sessionId ? `session:${sessionId}` : "");

  const loadCounts = useCallback(async () => {
    if (!memorySettingLoaded || memoryEnabled !== true) {
      setOverview(null);
      return;
    }
    try {
      const next = await memoryTierOverview(projectId ?? null, sessionId);
      setOverview(next);
    } catch {
      /* 非关键徽标静默降级 */
    }
  }, [memoryEnabled, memorySettingLoaded, open, projectId, sessionId]);

  useEffect(() => {
    setMemorySettingLoaded(false);
    setMemoryEnabled(null);
    setMemorySettingError(false);
    if (open) {
      setOverview(null);
      setItems(null);
    }
    let alive = true;
    getSetting("memory.inject.enabled")
      .then(value => {
        if (!alive) return;
        const enabled = value == null || !["false", "0", "off", "no", "disabled"].includes(String(value).trim().toLowerCase());
        setMemoryEnabled(enabled);
        setMemorySettingLoaded(true);
        if (!enabled) {
          setTier("session");
          setOverview(null);
          setItems(null);
          setDraftText("");
        }
      })
      .catch(() => {
        if (!alive) return;
        setMemoryEnabled(null);
        setMemorySettingLoaded(true);
        setMemorySettingError(true);
        setOverview(null);
        setItems(null);
      });
    return () => { alive = false; };
  }, [open]);

  const loadItems = useCallback(async () => {
    if (!memorySettingLoaded || memoryEnabled !== true) {
      setItems(null);
      setOverview(null);
      return;
    }
    void loadCounts();
    if (!open) return;
    if (!activeScope) {
      setItems([]);
      return;
    }
    const seq = ++loadSeq.current;
    try {
      const rows = await memoryListItems({ scope: activeScope, status: "active", limit: 60 });
      if (seq !== loadSeq.current) return;
      setItems(rows);
    } catch {
      if (seq !== loadSeq.current) return;
      setItems([]);
    }
  }, [activeScope, loadCounts, memoryEnabled, memorySettingLoaded, open]);

  useEffect(() => {
    void loadCounts();
  }, [loadCounts, messageCount]);

  useEffect(() => {
    if (!open) return;
    setItems(null);
    void loadItems();
  }, [open, loadItems]);

  const handleQuickAdd = async () => {
    const content = draftText.trim();
    if (memoryEnabled !== true || !content || !activeScope || adding) return;
    setAdding(true);
    try {
      await memoryCreateItem({
        scope: activeScope,
        kind: draftKind,
        content,
        importance: tier === "personal" ? 4 : 3,
      });
      setDraftText("");
      toast(tier === "personal" ? "已记入全局个人记忆并同步知识库" : tier === "project" ? "已记入当前项目记忆" : "已记入本会话临时便签");
      void loadItems();
    } catch (err) {
      toast(`保存失败：${errText(err)}`, "err");
    } finally {
      setAdding(false);
    }
  };

  const handlePromote = async (item: MemoryItem, targetScope: string, label: string) => {
    if (memoryEnabled !== true || busyId) return;
    setBusyId(item.id);
    try {
      await memoryMoveItemScope(item.id, targetScope);
      toast(`已迁移至${label}`);
      void loadItems();
    } catch (err) {
      toast(`迁移失败：${errText(err)}`, "err");
    } finally {
      setBusyId(null);
    }
  };

  const handleDelete = async (item: MemoryItem) => {
    if (memoryEnabled !== true || busyId) return;
    setBusyId(item.id);
    try {
      await memoryDeleteItem(item.id, false);
      toast("记忆已移除");
      void loadItems();
    } catch (err) {
      toast(`删除失败：${errText(err)}`, "err");
    } finally {
      setBusyId(null);
    }
  };

  const handleResediment = async () => {
    if (memoryEnabled !== true || !sessionId || resedimenting) return;
    setResedimenting(true);
    try {
      await memoryResedimentSession(sessionId);
      toast("已按三层记忆规则分流抽取本会话");
      void loadItems();
    } catch (err) {
      toast(`抽取未完成：${errText(err)}`, "warn");
    } finally {
      setResedimenting(false);
    }
  };

  const handleClearSession = async () => {
    if (memoryEnabled !== true || !sessionId || clearing) return;
    setClearing(true);
    try {
      const res = await memoryClearSession(sessionId, true);
      toast(`已清空本会话临时记忆（${res.count} 条）`);
      void loadItems();
    } catch (err) {
      toast(`清空失败：${errText(err)}`, "err");
    } finally {
      setClearing(false);
    }
  };

  const sessionCount = memoryEnabled === true ? overview?.currentSessionActive ?? 0 : 0;

  return (
    <div className="chat-drop-wrap">
      <button
        type="button"
        className={`chat-iconbtn chat-mem-trigger ${open ? "active" : ""} ${sessionCount > 0 ? "has-badge" : ""}`}
        data-chat-overlay-trigger="memory"
        title="三层会话记忆（本会话临时 / 当前项目 / 全局个人）"
        aria-label="三层会话记忆"
        aria-expanded={open}
        onClick={e => overlay.toggle("memory", e.currentTarget)}
      >
        <Icon name="sparkles" size={15} />
        {sessionCount > 0 && <span className="chat-mem-dot">{sessionCount > 9 ? "9+" : sessionCount}</span>}
      </button>

      {open && (
        <div className="chat-drop chat-drop-bg chat-mem-drop" data-chat-overlay="memory" role="dialog" aria-label="三层会话记忆">
          <div className="chat-drop-h">
            <b>三层记忆分流</b>
            <span className="chat-drop-cap">仅个人层写入知识库</span>
          </div>

          <div className="chat-mem-tabs" role="tablist">
            <button
              type="button"
              role="tab"
              disabled={memoryEnabled !== true}
              aria-selected={tier === "session"}
              className={`chat-mem-tab ${tier === "session" ? "active" : ""}`}
              data-tier="session"
              onClick={() => { setTier("session"); setDraftKind("event"); }}
            >
              本会话 <span>{overview?.currentSessionActive ?? 0}</span>
            </button>
            <button
              type="button"
              role="tab"
              disabled={memoryEnabled !== true}
              aria-selected={tier === "project"}
              className={`chat-mem-tab ${tier === "project" ? "active" : ""}`}
              data-tier="project"
              onClick={() => { setTier("project"); setDraftKind("decision"); }}
            >
              本项目 <span>{overview?.currentProjectActive ?? 0}</span>
            </button>
            <button
              type="button"
              role="tab"
              disabled={memoryEnabled !== true}
              aria-selected={tier === "personal"}
              className={`chat-mem-tab ${tier === "personal" ? "active" : ""}`}
              data-tier="personal"
              onClick={() => { setTier("personal"); setDraftKind("preference"); }}
            >
              全局个人 <span>{overview?.globalActive ?? 0}</span>
            </button>
          </div>

          {memoryEnabled !== true && (
            <div className="chat-mem-rule warn" role="status">
              {memoryEnabled === false
                ? "记忆功能已关闭：AI 不读取、不注入、不保存，也不自动提炼任何层级。已有记录保留，可由你在记忆管理中手动查看或维护。"
                : memorySettingError
                ? "无法确认记忆开关状态，快捷记忆暂不可用；请检查设置后重试。"
                : "正在读取记忆设置…"}
            </div>
          )}

          {memoryEnabled === true && <div className="chat-mem-rule" data-tier={tier}>
            {tier === "session"
              ? "临时工作便签：仅本会话可见，会话删除自动清理，可一键提炼至项目或个人。"
              : tier === "project"
              ? (projectId ? "项目长期约束：同项目多会话共享，不写入个人记忆知识库。" : "当前会话未绑定项目，项目记忆不可用。")
              : "跨项目个人画像：同步至「个人记忆」知识库 Markdown，请保持精炼高价值。"}
          </div>}

          {memoryEnabled === true && activeScope && (
            <div className="chat-mem-quick">
              <select
                aria-label="记忆类型"
                value={draftKind}
                onChange={e => setDraftKind(e.target.value)}
              >
                {Object.entries(KIND_LABELS).map(([k, label]) => (
                  <option key={k} value={k}>{label}</option>
                ))}
              </select>
              <input
                value={draftText}
                maxLength={512}
                placeholder={
                  tier === "session"
                    ? "记一条本会话临时便签…"
                    : tier === "project"
                    ? "记一条本项目规范…"
                    : "记一条跨项目个人偏好…"
                }
                onChange={e => setDraftText(e.target.value)}
                onKeyDown={e => {
                  if (e.key === "Enter") {
                    e.preventDefault();
                    void handleQuickAdd();
                  }
                }}
              />
              <button
                type="button"
                disabled={adding || !draftText.trim()}
                onClick={() => void handleQuickAdd()}
              >
                记录
              </button>
            </div>
          )}

          {memoryEnabled === true && <div className="chat-drop-list chat-mem-list">
            {!activeScope ? (
              <div className="chat-mem-empty">
                {tier === "session" ? "发送首条消息建立会话后即可记录临时便签" : "当前未绑定项目，无法读写项目级记忆"}
              </div>
            ) : items === null ? (
              <div className="chat-mem-empty">读取中…</div>
            ) : items.length === 0 ? (
              <div className="chat-mem-empty">
                {tier === "session" ? "本会话暂无临时记忆" : tier === "project" ? "本项目暂无长期记忆" : "暂无全局个人记忆"}
              </div>
            ) : (
              items.map(item => (
                <div className="chat-mem-item" data-tier={tier} key={item.id}>
                  <div className="chat-mem-item-top">
                    <span className="chat-mem-kind">{KIND_LABELS[item.kind] ?? item.kind}</span>
                    <div className="chat-mem-acts">
                      {tier === "session" && projectId && (
                        <button
                          type="button"
                          disabled={busyId === item.id}
                          title="提炼为当前项目的长期记忆"
                          onClick={() => void handlePromote(item, `project:${projectId}`, "项目长期记忆")}
                        >
                          →项目
                        </button>
                      )}
                      {tier !== "personal" && (
                        <button
                          type="button"
                          disabled={busyId === item.id}
                          title="升格为跨项目全局个人记忆并同步知识库"
                          onClick={() => void handlePromote(item, "global", "全局个人记忆")}
                        >
                          →个人
                        </button>
                      )}
                      {tier === "personal" && projectId && (
                        <button
                          type="button"
                          disabled={busyId === item.id}
                          title="移出个人知识库，降级到当前项目记忆"
                          onClick={() => void handlePromote(item, `project:${projectId}`, "当前项目记忆")}
                        >
                          ↓项目
                        </button>
                      )}
                      <button
                        type="button"
                        className="danger"
                        disabled={busyId === item.id}
                        title="移除此条记忆"
                        onClick={() => void handleDelete(item)}
                      >
                        删除
                      </button>
                    </div>
                  </div>
                  <div className="chat-mem-body">{item.content}</div>
                </div>
              ))
            )}
          </div>}

          <div className="chat-drop-f chat-mem-foot">
            {memoryEnabled !== true ? (
              <span>快捷新增与自动提炼已停用；已有记忆由你在记忆管理中手动维护</span>
            ) : sessionId && messageCount > 0 ? (
              <button
                type="button"
                className="chat-mem-fbtn"
                disabled={resedimenting}
                onClick={() => void handleResediment()}
              >
                {resedimenting ? "分流抽取中…" : "分流抽取本会话"}
              </button>
            ) : (
              <span>自动按三层规则分流</span>
            )}
            {tier === "session" && sessionId && (items?.length ?? 0) > 0 && (
              <button
                type="button"
                className="chat-mem-fbtn danger"
                disabled={clearing}
                onClick={() => void handleClearSession()}
              >
                清空临时便签
              </button>
            )}
          </div>
        </div>
      )}
    </div>
  );
}
