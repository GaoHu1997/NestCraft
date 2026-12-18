import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { Icon } from "@/components/icons";
import { Confirm, Modal, useToast } from "@/components/ui";
import {
  memoryClearSession,
  memoryCreateItem,
  memoryEnsureLibrary,
  memoryResedimentSession,
  memoryStats,
  memoryTierOverview,
  scopeTier,
  scopeTierLabel,
} from "@/api/memory";
import { chatSessionsPage, listProjects } from "@/api";
import type { MemoryStats, MemoryTier, MemoryTierOverview } from "@/api/memory";
import type { SessionMeta } from "@/api";
import { MEMORY_KINDS, MemoryList, kindLabel } from "./MemoryList";
import { MemoryProfile } from "./MemoryProfile";
import "@/theme/memory.css";

const KIND_ORDER = ["fact", "preference", "goal", "event", "decision", "relation"];

type MemoryTab = "list" | "profile" | "stats";

function errText(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}

function StatsLoading() {
  return (
    <div className="memory-stats-grid" aria-busy="true" aria-label="统计加载中">
      {[0, 1, 2, 3, 4].map(index => (
        <div className="memory-stat memory-skeleton-card" key={index}>
          <div className="memory-skeleton memory-skeleton-stat" />
          <div className="memory-skeleton memory-skeleton-meta" />
        </div>
      ))}
    </div>
  );
}

function StatsPanel({ stats, error, onRetry }: {
  stats: MemoryStats | null;
  error: string | null;
  onRetry: () => void;
}) {
  if (error) {
    return (
      <div className="memory-error" role="alert">
        <b>统计加载失败</b>
        <p>{error}</p>
        <button type="button" className="memory-btn" onClick={onRetry}>重试</button>
      </div>
    );
  }
  if (stats === null) return <StatsLoading />;

  const cards = [
    { label: "总记忆数", value: stats.total },
    { label: "生效中", value: stats.active },
    { label: "已被取代", value: stats.superseded },
    { label: "外部低信任", value: stats.external },
    ...Object.entries(stats.byKind)
      .sort(([left], [right]) => {
        const leftIndex = KIND_ORDER.indexOf(left);
        const rightIndex = KIND_ORDER.indexOf(right);
        return (leftIndex === -1 ? KIND_ORDER.length : leftIndex) - (rightIndex === -1 ? KIND_ORDER.length : rightIndex);
      })
      .map(([kind, value]) => ({ label: kindLabel(kind), value })),
  ];
  return (
    <div className="memory-scroll">
      <div className="memory-stats-grid">
        {cards.map(card => (
          <div className="memory-stat" key={card.label}>
            <div className="memory-stat-n">{card.value}</div>
            <div className="memory-stat-l">{card.label}</div>
          </div>
        ))}
      </div>
    </div>
  );
}

function CreateMemoryModal({
  initialScope,
  projects,
  sessions,
  onClose,
  onCreated,
}: {
  initialScope: string;
  projects: Array<{ id: string; name: string }>;
  sessions: SessionMeta[];
  onClose: () => void;
  onCreated: (createdScope: string) => void;
}) {
  const toast = useToast();
  const initialTier = scopeTier(initialScope || "global");
  const [tier, setTier] = useState<MemoryTier>(initialTier);
  const [projectId, setProjectId] = useState<string>(
    initialScope.startsWith("project:") ? initialScope.slice(8) : (projects[0]?.id ?? ""),
  );
  const [sessionId, setSessionId] = useState<string>(
    initialScope.startsWith("session:") ? initialScope.slice(8) : (sessions[0]?.id ?? ""),
  );
  const [kind, setKind] = useState<string>(initialTier === "personal" ? "preference" : initialTier === "project" ? "decision" : "event");
  const [importance, setImportance] = useState<number>(initialTier === "personal" ? 4 : 3);
  const [memKey, setMemKey] = useState("");
  const [content, setContent] = useState("");
  const [busy, setBusy] = useState(false);

  const resolvedScope = tier === "personal"
    ? "global"
    : tier === "project"
    ? (projectId ? `project:${projectId}` : "")
    : (sessionId ? `session:${sessionId}` : "");

  const submit = async () => {
    const trimmed = content.trim();
    if (!trimmed || !resolvedScope || busy) return;
    setBusy(true);
    try {
      await memoryCreateItem({
        scope: resolvedScope,
        kind,
        content: trimmed,
        importance,
        memKey: memKey.trim() || null,
      });
      toast(
        resolvedScope === "global"
          ? "已添加全局个人记忆并同步至个人记忆知识库"
          : `已添加至${scopeTierLabel(resolvedScope)}`,
      );
      onCreated(resolvedScope);
    } catch (err) {
      toast(`新增记忆失败：${errText(err)}`, "err");
    } finally {
      setBusy(false);
    }
  };

  return (
    <Modal
      title="新增记忆条目"
      width={560}
      onClose={() => { if (!busy) onClose(); }}
      footer={<>
        <button type="button" className="memory-btn" disabled={busy} onClick={onClose}>取消</button>
        <button
          type="button"
          className="memory-btn memory-btn-primary"
          disabled={busy || !content.trim() || !resolvedScope}
          onClick={() => void submit()}
        >
          {busy ? "保存中…" : "保存记忆"}
        </button>
      </>}
    >
      <div className="memory-modal-form">
        <div className="memory-modal-field">
          <label htmlFor="mem-create-tier">记忆层级（决定隔离范围与是否进入个人知识库）</label>
          <select
            id="mem-create-tier"
            className="memory-select"
            value={tier}
            disabled={busy}
            onChange={e => {
              const next = e.target.value as MemoryTier;
              setTier(next);
              if (next === "personal" && importance < 3) setImportance(3);
            }}
          >
            <option value="session" disabled={sessions.length === 0}>
              会话临时记忆（仅单次对话便签 · 会话删除自动清理）
            </option>
            <option value="project" disabled={projects.length === 0}>
              项目长期记忆（仅所属项目共享 · 不进个人知识库）
            </option>
            <option value="personal">
              全局个人记忆（跨项目通用身份/偏好 · 同步个人记忆知识库）
            </option>
          </select>
        </div>

        {tier === "project" && (
          <div className="memory-modal-field">
            <label htmlFor="mem-create-project">所属项目</label>
            <select
              id="mem-create-project"
              className="memory-select"
              value={projectId}
              disabled={busy}
              onChange={e => setProjectId(e.target.value)}
            >
              {projects.map(p => <option key={p.id} value={p.id}>{p.name}</option>)}
            </select>
          </div>
        )}

        {tier === "session" && (
          <div className="memory-modal-field">
            <label htmlFor="mem-create-session">所属会话</label>
            <select
              id="mem-create-session"
              className="memory-select"
              value={sessionId}
              disabled={busy}
              onChange={e => setSessionId(e.target.value)}
            >
              {sessions.map(s => (
                <option key={s.id} value={s.id}>
                  {s.title || "未命名会话"} ({s.id.slice(0, 10)})
                </option>
              ))}
            </select>
          </div>
        )}

        <div className="memory-modal-row">
          <div className="memory-modal-field">
            <label htmlFor="mem-create-kind">记忆类型</label>
            <select
              id="mem-create-kind"
              className="memory-select"
              value={kind}
              disabled={busy}
              onChange={e => setKind(e.target.value)}
            >
              {MEMORY_KINDS.map(k => <option key={k} value={k}>{kindLabel(k)}</option>)}
            </select>
          </div>
          <div className="memory-modal-field">
            <label htmlFor="mem-create-imp">重要度（1～5 星）</label>
            <select
              id="mem-create-imp"
              className="memory-select"
              value={importance}
              disabled={busy}
              onChange={e => setImportance(Number(e.target.value))}
            >
              {[1, 2, 3, 4, 5].map(n => <option key={n} value={n}>{n} 星</option>)}
            </select>
          </div>
        </div>

        <div className="memory-modal-field">
          <label htmlFor="mem-create-key">稳定去重键（可选，英文短键如 reply-style / orm-choice）</label>
          <input
            id="mem-create-key"
            className="memory-modal-input"
            value={memKey}
            maxLength={128}
            disabled={busy}
            onChange={e => setMemKey(e.target.value)}
            placeholder="同范围+同类型+同键将自动合并更新"
          />
        </div>

        <div className="memory-modal-field">
          <label htmlFor="mem-create-content">记忆正文（一句清晰原子事实或偏好，≤1024 字节）</label>
          <textarea
            id="mem-create-content"
            className="memory-form-textarea"
            rows={3}
            maxLength={1024}
            autoFocus
            disabled={busy}
            value={content}
            onChange={e => setContent(e.target.value)}
            placeholder={
              tier === "personal"
                ? "例：偏好简洁高信息密度界面，回复先给结论并使用简体中文。"
                : tier === "project"
                ? "例：本项目后端统一使用 rusqlite 单连接事务，禁止直接拼接未校验路径。"
                : "例：本次会话正在定位登录网关 502 超时，已排除证书过期。"
            }
          />
        </div>

        <div className="memory-tier-notice" data-tier={tier}>
          {tier === "personal"
            ? "全局个人记忆将同步写入「个人记忆知识库」Markdown 文件并建立检索索引，请勿填入单次调试细节或单个项目的私有秘密。"
            : tier === "project"
            ? "项目长期记忆仅在该项目的会话中按需读取，不进入个人记忆知识库，也不会跨项目串联。"
            : "会话临时记忆仅服务于所选会话，不进入项目画像与个人知识库，可随时一键清空。"}
        </div>
      </div>
    </Modal>
  );
}

export function MemoryPane({
  initialScope,
}: {
  initialScope?: string;
} = {}) {
  const toast = useToast();
  const [tab, setTab] = useState<MemoryTab>("list");
  const [tier, setTier] = useState<MemoryTier>(() => scopeTier(initialScope ?? "global"));
  const [selectedProjectId, setSelectedProjectId] = useState<string>(() =>
    initialScope?.startsWith("project:") ? initialScope.slice(8) : "",
  );
  const [selectedSessionId, setSelectedSessionId] = useState<string>(() =>
    initialScope?.startsWith("session:") ? initialScope.slice(8) : "",
  );
  const [editing, setEditing] = useState(false);
  const [projects, setProjects] = useState<Array<{ id: string; name: string }>>([]);
  const [sessions, setSessions] = useState<SessionMeta[]>([]);
  const [overview, setOverview] = useState<MemoryTierOverview | null>(null);
  const [initError, setInitError] = useState<string | null>(null);
  const [createOpen, setCreateOpen] = useState(false);
  const [confirmClearSession, setConfirmClearSession] = useState(false);
  const [clearingSession, setClearingSession] = useState(false);
  const [resedimenting, setResedimenting] = useState(false);
  const [refreshToken, setRefreshToken] = useState(0);
  const [stats, setStats] = useState<MemoryStats | null>(null);
  const [statsError, setStatsError] = useState<string | null>(null);
  const statsSeq = useRef(0);

  useEffect(() => {
    let alive = true;
    Promise.all([
      listProjects().catch(e => {
        if (alive) setInitError(errText(e));
        return [];
      }),
      chatSessionsPage({ limit: 50 }).then(p => p.items).catch(() => []),
      memoryEnsureLibrary().catch(e => {
        if (alive) setInitError(errText(e));
      }),
    ]).then(([projRows, sessRows]) => {
      if (!alive) return;
      setProjects(projRows);
      setSessions(sessRows);
      setSelectedProjectId(prev => prev || projRows[0]?.id || "");
      setSelectedSessionId(prev => prev || sessRows[0]?.id || "");
      setRefreshToken(v => v + 1);
    });
    return () => { alive = false; };
  }, []);

  const activeScope = useMemo(() => {
    if (tier === "personal") return "global";
    if (tier === "project") return selectedProjectId ? `project:${selectedProjectId}` : "";
    return selectedSessionId ? `session:${selectedSessionId}` : "";
  }, [tier, selectedProjectId, selectedSessionId]);

  const loadOverview = useCallback(async () => {
    try {
      const ov = await memoryTierOverview(
        selectedProjectId || null,
        selectedSessionId || null,
      );
      setOverview(ov);
    } catch {
      /* 概览计数失败不阻塞主列表 */
    }
  }, [selectedProjectId, selectedSessionId]);

  const loadStats = useCallback(async () => {
    void loadOverview();
    if (!activeScope) {
      setStats({
        scope: "",
        total: 0,
        active: 0,
        superseded: 0,
        deleted: 0,
        external: 0,
        byKind: {},
      });
      return;
    }
    const seq = ++statsSeq.current;
    setStatsError(null);
    try {
      const next = await memoryStats(activeScope);
      if (seq !== statsSeq.current) return;
      setStats(next);
    } catch (error) {
      if (seq !== statsSeq.current) return;
      setStatsError(errText(error));
    }
  }, [activeScope, loadOverview]);

  useEffect(() => {
    setStats(null);
    void loadStats();
  }, [loadStats, refreshToken]);

  useEffect(() => () => { statsSeq.current += 1; }, []);

  const guardUnsaved = (message: string): boolean => {
    if (editing && !window.confirm(message)) return false;
    setEditing(false);
    return true;
  };

  const refresh = () => {
    if (!guardUnsaved("刷新会放弃未保存的记忆编辑，继续？")) return;
    setRefreshToken(value => value + 1);
    if (tab === "stats") setStats(null);
  };

  const selectTier = (next: MemoryTier) => {
    if (next === tier) return;
    if (!guardUnsaved("切换记忆层级会放弃未保存的编辑，继续？")) return;
    statsSeq.current += 1;
    setStats(null);
    setStatsError(null);
    setTier(next);
  };

  const selectProject = (id: string) => {
    if (id === selectedProjectId) return;
    if (!guardUnsaved("切换项目范围会放弃未保存的编辑，继续？")) return;
    statsSeq.current += 1;
    setStats(null);
    setStatsError(null);
    setSelectedProjectId(id);
  };

  const selectSession = (id: string) => {
    if (id === selectedSessionId) return;
    if (!guardUnsaved("切换会话范围会放弃未保存的编辑，继续？")) return;
    statsSeq.current += 1;
    setStats(null);
    setStatsError(null);
    setSelectedSessionId(id);
  };

  const switchTab = (next: MemoryTab) => {
    if (!guardUnsaved("切换视图会放弃未保存的编辑，继续？")) return;
    setTab(next);
  };

  useEffect(() => {
    const focus = () => {
      if (!editing) setRefreshToken(v => v + 1);
    };
    window.addEventListener("focus", focus);
    return () => window.removeEventListener("focus", focus);
  }, [editing]);

  const handleResedimentSession = async () => {
    if (!selectedSessionId || resedimenting) return;
    setResedimenting(true);
    try {
      await memoryResedimentSession(selectedSessionId);
      toast("已完成本会话三层记忆分流抽取");
      setRefreshToken(v => v + 1);
    } catch (err) {
      toast(`会话抽取未执行：${errText(err)}`, "warn");
    } finally {
      setResedimenting(false);
    }
  };

  const handleClearSession = async () => {
    if (!selectedSessionId || clearingSession) return;
    setClearingSession(true);
    try {
      const res = await memoryClearSession(selectedSessionId, true);
      setConfirmClearSession(false);
      toast(`已清空该会话临时记忆（共清理 ${res.count} 条）`);
      setRefreshToken(v => v + 1);
    } catch (err) {
      toast(`清空失败：${errText(err)}`, "err");
    } finally {
      setClearingSession(false);
    }
  };

  const projectMap = useMemo(() => new Map(projects.map(p => [p.id, p.name])), [projects]);

  return (
    <div className="memory-pane">
      <header className="memory-topbar">
        <div className="memory-title-group">
          <span className="memory-crumb">
            <Icon name="sparkles" size={16} />
            三层记忆治理中心
          </span>
          <span className="memory-sub">
            会话临时便签、项目架构约束与全局个人记忆分层隔离——仅全局个人记忆写入知识库，保持个人记忆纯净高信噪比
          </span>
        </div>
        <span className="memory-spacer" />
        <div className="memory-top-actions">
          <button type="button" className="memory-btn" onClick={refresh} title="重新读取三层记忆、画像与统计">
            <Icon name="refresh" size={13} />
            刷新
          </button>
          <button
            type="button"
            className="memory-btn memory-btn-primary"
            onClick={() => setCreateOpen(true)}
          >
            <Icon name="plus" size={13} />
            新增记忆
          </button>
        </div>
      </header>

      <section className="memory-tiers-bar" aria-label="三层记忆层级切换">
        <div className="memory-tier-grid">
          <button
            type="button"
            className="memory-tier-card"
            data-tier="session"
            aria-pressed={tier === "session"}
            onClick={() => selectTier("session")}
          >
            <div className="memory-tier-head">
              <span className="memory-tier-title">
                <Icon name="clock" size={15} />会话临时记忆
              </span>
              <span className="memory-tier-count" title="全部会话生效中的临时记忆总数">
                {overview ? `${overview.allSessionActive} 条` : "—"}
              </span>
            </div>
            <div className="memory-tier-desc">
              单次对话的工作便签、当前排查假设与临时上下文；值得保留时可一键提炼至项目或个人。
            </div>
            <div className="memory-tier-foot">
              <span className="memory-tier-pill ephemeral">随会话销毁 · 不进知识库</span>
            </div>
          </button>

          <button
            type="button"
            className="memory-tier-card"
            data-tier="project"
            aria-pressed={tier === "project"}
            onClick={() => selectTier("project")}
          >
            <div className="memory-tier-head">
              <span className="memory-tier-title">
                <Icon name="briefcase" size={15} />项目长期记忆
              </span>
              <span className="memory-tier-count" title="全部项目生效中的长期记忆总数">
                {overview ? `${overview.allProjectActive} 条` : "—"}
              </span>
            </div>
            <div className="memory-tier-desc">
              特定项目的技术栈规范、架构决策、构建测试约定与模块边界；同项目多会话共享。
            </div>
            <div className="memory-tier-foot">
              <span className="memory-tier-pill isolated">项目级隔离 · 不进个人知识库</span>
            </div>
          </button>

          <button
            type="button"
            className="memory-tier-card"
            data-tier="personal"
            aria-pressed={tier === "personal"}
            onClick={() => selectTier("personal")}
          >
            <div className="memory-tier-head">
              <span className="memory-tier-title">
                <Icon name="sparkles" size={15} />全局个人记忆
              </span>
              <span className="memory-tier-count" title="跨项目全局个人记忆生效条数">
                {overview ? `${overview.globalActive} 条` : "—"}
              </span>
            </div>
            <div className="memory-tier-desc">
              跨所有项目通用的个人身份、长期沟通风格与编码习惯；高门槛准入，拒绝临时杂项污染。
            </div>
            <div className="memory-tier-foot">
              <span className="memory-tier-pill kb-sync">同步个人记忆知识库 Markdown</span>
            </div>
          </button>
        </div>

        <div className="memory-target-bar">
          {tier === "personal" && (
            <>
              <span className="memory-target-label">
                <Icon name="shieldCheck" size={14} />当前作用域：全局个人记忆（global）
              </span>
              <span className="memory-target-rule">
                仅高重要度（≥3 星）且本人确认的通用偏好进入此层，并自动镜像至「个人记忆」知识库供全文与语义检索；误入项可点击卡片「降级归属」移出知识库。
              </span>
            </>
          )}

          {tier === "project" && (
            <>
              <span className="memory-target-label">
                <Icon name="folder" size={14} />目标项目：
              </span>
              {projects.length > 0 ? (
                <select
                  className="memory-select"
                  aria-label="选择项目记忆范围"
                  value={selectedProjectId}
                  onChange={e => selectProject(e.target.value)}
                >
                  {projects.map(p => (
                    <option key={p.id} value={p.id}>{p.name}</option>
                  ))}
                </select>
              ) : (
                <span className="memory-muted">当前尚未创建项目</span>
              )}
              <span className="memory-target-rule">
                仅该项目下的 AI 会话可读写，绝不写入个人记忆知识库，也不会泄露给其他项目。
              </span>
            </>
          )}

          {tier === "session" && (
            <>
              <span className="memory-target-label">
                <Icon name="message" size={14} />目标会话：
              </span>
              {sessions.length > 0 ? (
                <select
                  className="memory-select"
                  aria-label="选择会话临时记忆范围"
                  value={selectedSessionId}
                  onChange={e => selectSession(e.target.value)}
                >
                  {sessions.map(s => {
                    const pName = s.projectId ? projectMap.get(s.projectId) : null;
                    return (
                      <option key={s.id} value={s.id}>
                        {s.title || "新会话"}{pName ? ` · [${pName}]` : ""}
                      </option>
                    );
                  })}
                </select>
              ) : (
                <span className="memory-muted">暂无会话记录</span>
              )}
              <span className="memory-target-rule">
                仅当前选中会话可见；有长期价值的条目可在卡片上点击「提炼到项目」或「升为个人」。
              </span>
              {selectedSessionId && (
                <div className="memory-target-actions">
                  <button
                    type="button"
                    className="memory-btn"
                    disabled={resedimenting}
                    onClick={() => void handleResedimentSession()}
                    title="对该会话重新运行三层记忆抽取与分流"
                  >
                    <Icon name="sparkles" size={13} />
                    {resedimenting ? "抽取中…" : "分流抽取本会话"}
                  </button>
                  <button
                    type="button"
                    className="memory-btn memory-btn-danger-outline"
                    disabled={clearingSession || (stats?.active ?? 0) === 0}
                    onClick={() => setConfirmClearSession(true)}
                    title="物理清空本会话的所有临时便签"
                  >
                    <Icon name="trash" size={13} />
                    清空临时记忆
                  </button>
                </div>
              )}
            </>
          )}
        </div>
      </section>

      {initError && <p className="memory-error" role="alert">{initError}</p>}

      <nav className="memory-tabs" role="tablist" aria-label="记忆视图">
        <button type="button" className="memory-tab" role="tab" aria-selected={tab === "list"} onClick={() => switchTab("list")}>
          <Icon name="list" size={14} />记忆条目{stats ? ` (${stats.active})` : ""}
        </button>
        <button type="button" className="memory-tab" role="tab" aria-selected={tab === "profile"} onClick={() => switchTab("profile")}>
          <Icon name="idBadge" size={14} />{tier === "session" ? "会话摘要" : tier === "project" ? "项目画像" : "个人画像"}
        </button>
        <button type="button" className="memory-tab" role="tab" aria-selected={tab === "stats"} onClick={() => switchTab("stats")}>
          <Icon name="chartBar" size={14} />统计分布
        </button>
      </nav>

      <main className="memory-content" role="tabpanel">
        {!activeScope ? (
          <div className="memory-empty" role="status">
            <div className="memory-empty-icon" aria-hidden="true">
              <Icon name={tier === "project" ? "briefcase" : "clock"} size={22} />
            </div>
            <div className="memory-empty-title">
              {tier === "project" ? "请先创建或选择一个项目" : "当前还没有可用的 AI 会话"}
            </div>
            <div className="memory-hint">
              {tier === "project"
                ? "创建项目后，该项目的专属技术约束与架构决策将自动隔离沉淀在此。"
                : "发起一次 AI 对话后，即可在此查看、提炼或清空该会话的临时工作记忆。"}
            </div>
          </div>
        ) : (
          <>
            {tab === "list" && (
              <MemoryList
                key={activeScope}
                scope={activeScope}
                projects={projects}
                sessions={sessions}
                preferredProjectId={selectedProjectId || null}
                onEditingChange={setEditing}
                refreshToken={refreshToken}
                onChanged={() => { void loadStats(); }}
              />
            )}
            {tab === "profile" && (
              <MemoryProfile
                key={activeScope}
                scope={activeScope}
                refreshToken={refreshToken}
                onEditingChange={setEditing}
              />
            )}
            {tab === "stats" && (
              <StatsPanel
                stats={stats}
                error={statsError}
                onRetry={() => { setStats(null); void loadStats(); }}
              />
            )}
          </>
        )}
      </main>

      {createOpen && (
        <CreateMemoryModal
          initialScope={activeScope || "global"}
          projects={projects}
          sessions={sessions}
          onClose={() => setCreateOpen(false)}
          onCreated={createdScope => {
            setCreateOpen(false);
            const nextTier = scopeTier(createdScope);
            setTier(nextTier);
            if (createdScope.startsWith("project:")) setSelectedProjectId(createdScope.slice(8));
            if (createdScope.startsWith("session:")) setSelectedSessionId(createdScope.slice(8));
            setTab("list");
            setRefreshToken(v => v + 1);
          }}
        />
      )}

      {confirmClearSession && (
        <Confirm
          title="清空本会话临时记忆"
          message="将彻底清除当前选中会话的所有临时便签记忆；项目长期记忆与全局个人记忆不受任何影响。确定继续？"
          danger
          onOk={() => void handleClearSession()}
          onCancel={() => { if (!clearingSession) setConfirmClearSession(false); }}
        />
      )}
    </div>
  );
}
