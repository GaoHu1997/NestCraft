import React, { useEffect, useRef, useState } from "react";
import * as api from "../../api/knowledge-compile";
import { CompilePill, compileError, newCompileKey } from "./KnowledgeCompile";
type Entry = {
  candidate: api.CanonicalCandidate;
  receipt: api.CanonicalReceipt;
};
type Form = {
  candidate: api.CanonicalCandidate;
  action: api.CanonicalAction["action"];
  entry?: Entry;
};
export function CompileMaintenance({
  libraryId,
  visible,
  onError,
  onResearch,
}: {
  libraryId: string;
  visible: boolean;
  onError: (e: unknown) => void;
  onResearch: (text: string) => void;
}) {
  const [items, setItems] = useState<api.CanonicalCandidate[]>([]);
  const [history, setHistory] = useState<Entry[]>([]);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState("");
  const [busy, setBusy] = useState(false);
  const [form, setForm] = useState<Form | null>(null);
  const [reason, setReason] = useState("");
  const [target, setTarget] = useState("");
  const [group, setGroup] = useState<string[]>([]);
  const [message, setMessage] = useState("");
  const [lint, setLint] = useState<api.CompileLintItem[] | null>(null);
  const [lintLoading, setLintLoading] = useState(false);
  const [lintError, setLintError] = useState("");
  const alive = useRef(true);
  const lock = useRef(false);
  const keys = useRef(new Map<string, string>());
  const loadEpoch = useRef(0);
  const reasonInput = useRef<HTMLTextAreaElement>(null);
  const load = async () => {
    const epoch = ++loadEpoch.current;
    setLoading(true);
    setError("");
    try {
      const list = await api.compileCanonicalCandidates(libraryId);
      if (alive.current && epoch === loadEpoch.current) setItems(list);
    } catch (e) {
      if (alive.current && epoch === loadEpoch.current) {
        setItems([]);
        setError(compileError(e));
        if (/OWNER|GRANT|DENIED/.test(String(e))) {
          setHistory([]);
          setForm(null);
          onError(e);
        }
      }
    } finally {
      if (alive.current && epoch === loadEpoch.current) setLoading(false);
    }
  };
  useEffect(() => {
    alive.current = true;
    return () => {
      alive.current = false;
      loadEpoch.current++;
    };
  }, []);
  useEffect(() => {
    if (visible) void load();
    else loadEpoch.current++;
  }, [visible]);
  const open = (
    candidate: api.CanonicalCandidate,
    action: Form["action"],
    entry?: Entry,
  ) => {
    setForm({ candidate, action, entry });
    setReason("");
    setTarget("");
    setGroup(candidate.mentionIds.slice(0, 1));
    setMessage("");
    requestAnimationFrame(() => reasonInput.current?.focus());
  };
  const labels: Record<string, string> = {
    merge: "合并候选",
    split: "拆分实体",
    revoke: "撤销支持",
    undo: "撤销上次处理",
  };
  const submit = async () => {
    if (!form || lock.current || !reason.trim()) return;
    const candidate = form.candidate;
    const payload = {
      action: form.action,
      mentionIds: candidate.mentionIds,
      groups:
        form.action === "split"
          ? [
              { canonicalId: null, mentionIds: group },
              {
                canonicalId: null,
                mentionIds: candidate.mentionIds.filter(
                  (id) => !group.includes(id),
                ),
              },
            ]
          : [],
      targetCanonicalId: form.action === "merge" ? target.trim() || null : null,
      method: form.action === "merge" ? candidate.method : "manual",
      expectedGeneration: candidate.generation,
      expectedGraphHash: candidate.graphHash,
      reason: reason.trim(),
      undoOf: form.action === "undo" ? form.entry!.receipt.operationId : null,
    };
    const digest = JSON.stringify(payload);
    let key = keys.current.get(digest);
    if (!key) {
      key = newCompileKey();
      keys.current.set(digest, key);
    }
    lock.current = true;
    setBusy(true);
    setMessage("");
    try {
      const receipt = await api.compileCanonicalResolve(libraryId, {
        ...payload,
        idempotencyKey: key,
      } as api.CanonicalAction);
      if (!alive.current) return;
      setHistory((list) => [
        { candidate, receipt },
        ...list.filter((e) => e.receipt.operationId !== receipt.operationId),
      ]);
      setMessage(`${labels[form.action]}已由后端确认；来源证据与原件保留。`);
      setForm(null);
      await load();
    } catch (e) {
      if (alive.current) {
        setMessage(compileError(e));
        if (/OWNER|GRANT|DENIED/.test(String(e))) {
          setHistory([]);
          setItems([]);
          setForm(null);
          onError(e);
        }
      }
    } finally {
      lock.current = false;
      if (alive.current) setBusy(false);
    }
  };
  return (
    <>
      <div className="cr117-pane-intro">
        <div>
          <span className="cr117-kicker">审阅 / 检查 / 社区线索</span>
          <h2>把图谱线索变成可处理事项</h2>
          <p>相关度用于发现线索，不是事实概率；AI 不直接修改正式知识。</p>
        </div>
        <CompilePill value="owner" label="仅所有者操作" />
      </div>
      <div className="cr117-maint-grid">
        <div className="cr117-card">
          <h3>审阅队列</h3>
          {loading && <p role="status">正在读取当前版本候选…</p>}
          {error && (
            <p className="cr117-alert" role="alert">
              {error}
            </p>
          )}
          {!loading && !error && !items.length && (
            <p className="cr117-empty">
              当前没有满足严格同名、同类型与限定词规则的合并候选。
            </p>
          )}
          {items.map((c) => (
            <div className="cr117-review-row" key={c.candidateId}>
              <span>
                <b>疑似重复实体 · {c.label}</b>
                <small>
                  {c.sources.length} 份来源 · {c.kind} ·{" "}
                  {c.qualifier || "无限定词"}
                </small>
              </span>
              <button
                type="button"
                disabled={busy}
                onClick={() => open(c, "merge")}
              >
                合并候选
              </button>
              <details className="cr117-version-details">
                <summary>版本与来源详情</summary>
                <p>
                  来源版本 {c.generation} · 规则 {c.method} · 图谱哈希{" "}
                  {c.graphHash}
                </p>
                <ul>
                  {c.sources.map((s, i) => (
                    <li key={s.noteId + ":" + i}>
                      <b>{s.relativeUri}</b>
                      <span> · {s.heading}</span>
                      <blockquote>{s.quote}</blockquote>
                    </li>
                  ))}
                </ul>
              </details>
            </div>
          ))}
          <div className="cr117-form-actions">
            <button
              type="button"
              disabled={busy || loading}
              onClick={() => void load()}
            >
              刷新审阅队列
            </button>
          </div>
          {history
            .filter(
              (e) =>
                e.receipt.action === "merge" &&
                !history.some(
                  (x) => x.receipt.undoOf === e.receipt.operationId,
                ),
            )
            .map((entry) => (
              <div className="cr117-review-row" key={entry.receipt.operationId}>
                <span>
                  <b>本页已确认 · {entry.candidate.label}</b>
                  <small>完整来源组可拆分或撤销；后端复检当前图版本。</small>
                </span>
                <div className="cr117-form-actions">
                  <button
                    type="button"
                    disabled={busy}
                    onClick={() => open(entry.candidate, "split", entry)}
                  >
                    拆分实体
                  </button>
                  <button
                    type="button"
                    disabled={busy}
                    onClick={() => open(entry.candidate, "revoke", entry)}
                  >
                    撤销支持
                  </button>
                </div>
              </div>
            ))}
          {form && (
            <form
              className="cr117-owner-form"
              onSubmit={(e) => {
                e.preventDefault();
                void submit();
              }}
            >
              <h3>{labels[form.action]} · 所有者确认</h3>
              {form.action === "merge" && (
                <label>
                  目标正式知识标识（可留空创建新实体）
                  <input
                    value={target}
                    maxLength={160}
                    onChange={(e) => setTarget(e.target.value)}
                  />
                </label>
              )}
              {form.action === "split" && (
                <fieldset>
                  <legend>为完整来源组选择第一组成员，其余进入第二组</legend>
                  {form.candidate.mentionIds.map((id, i) => (
                    <label key={id} className="cr117-check">
                      <input
                        type="checkbox"
                        checked={group.includes(id)}
                        onChange={(e) =>
                          setGroup((old) =>
                            e.target.checked
                              ? [...old, id]
                              : old.filter((x) => x !== id),
                          )
                        }
                      />
                      来源成员 {i + 1}
                      <details className="cr117-version-details">
                        <summary>来源标识</summary>
                        {id}
                      </details>
                    </label>
                  ))}
                </fieldset>
              )}
              <label>
                处理原因
                <textarea
                  ref={reasonInput}
                  required
                  rows={3}
                  maxLength={4000}
                  value={reason}
                  onChange={(e) => setReason(e.target.value)}
                  placeholder="填写证据依据，不以点击动作代替核验"
                />
              </label>
              <div className="cr117-form-actions">
                <button
                  type="submit"
                  className="primary"
                  disabled={
                    busy ||
                    !reason.trim() ||
                    (form.action === "split" &&
                      (!group.length ||
                        group.length === form.candidate.mentionIds.length))
                  }
                >
                  确认处理
                </button>
                <button
                  type="button"
                  disabled={busy}
                  onClick={() => setForm(null)}
                >
                  取消
                </button>
              </div>
              <p className="cr117-form-note">
                来源证据保留；目标图版本变化、权限不足或处理冲突均由后端拒绝。
              </p>
            </form>
          )}
          {message && (
            <p role="status" className="cr117-status">
              {message}
            </p>
          )}
          <details className="cr117-audit">
            <summary>本页审阅回执 · {history.length}</summary>
            <p>仅展示本页已获取回执；不是完整持久化审计列表。</p>
            {history.map((entry) => (
              <div key={entry.receipt.operationId}>
                <p>{labels[entry.receipt.action]} · 已确认</p>
                <details className="cr117-version-details">
                  <summary>记录详情</summary>
                  <p>
                    {entry.receipt.operationId} · 来源版本{" "}
                    {entry.receipt.generation}
                  </p>
                </details>
                {entry.receipt.reversible &&
                  !history.some(
                    (x) => x.receipt.undoOf === entry.receipt.operationId,
                  ) && (
                    <button
                      type="button"
                      disabled={busy}
                      onClick={() => open(entry.candidate, "undo", entry)}
                    >
                      撤销此处理
                    </button>
                  )}
              </div>
            ))}
          </details>
        </div>
        <div className="cr117-card">
          <h3>结构与语义检查</h3>
          <p>
            结构检查只读取当前已授权索引，识别孤立页、悬空引用和缺失索引；不会修改原件。
          </p>
          <div className="cr117-detail-actions">
            <button
              type="button"
              disabled={busy || lintLoading}
              onClick={() => {
                setLintLoading(true);
                setLintError("");
                api
                  .compileStructureLint(libraryId)
                  .then((result) => {
                    if (alive.current) setLint(result);
                  })
                  .catch((e) => {
                    if (alive.current) {
                      setLint(null);
                      setLintError(compileError(e));
                      if (/OWNER|GRANT|DENIED/.test(String(e))) onError(e);
                    }
                  })
                  .finally(() => {
                    if (alive.current) setLintLoading(false);
                  });
              }}
            >
              运行结构检查
            </button>
            <button type="button" disabled title="当前版本未配置语义维护服务">
              生成语义审阅
            </button>
          </div>
          {lintLoading && (
            <p role="status" className="cr117-form-note">
              正在检查当前结构索引…
            </p>
          )}
          {lintError && (
            <p role="alert" className="cr117-alert">
              {lintError}
            </p>
          )}
          {lint && (
            <>
              <p className="cr117-form-note" role="status">
                检查完成：{lint.length} 项线索；不是事实判断。
              </p>
              <ul className="cr117-lint-results">
                {lint.map((item, i) => (
                  <li key={item.noteId + ":" + item.kind + ":" + i}>
                    <b>
                      {(
                        {
                          orphan_document: "孤立页",
                          unresolved_wikilink: "悬空引用",
                          generated_missing_index: "缺失索引",
                        } as Record<string, string>
                      )[item.kind] ?? "结构待检查"}{" "}
                      · {item.title}
                    </b>
                    <small>{item.detail}</small>
                    <details className="cr117-version-details">
                      <summary>位置与来源详情</summary>
                      {item.path}
                    </details>
                    <button
                      type="button"
                      onClick={() =>
                        onResearch(
                          `请核验“${item.title}”的${({ orphan_document: "孤立页", unresolved_wikilink: "悬空引用", generated_missing_index: "缺失索引" } as Record<string, string>)[item.kind] ?? "结构"}线索，并保留当前来源证据。`,
                        )
                      }
                    >
                      转为研究问题
                    </button>
                  </li>
                ))}
              </ul>
            </>
          )}
          <p className="cr117-form-note">
            语义维护与相关度贡献尚未提供可执行服务，不显示合成分数；已发表图谱可在管理入口查看。
          </p>
        </div>
        <div className="cr117-card cr117-community">
          <h3>社区与知识缺口</h3>
          <p>
            当前版本尚无社区划分与桥梁节点分析接口；没有可核验的统计，不伪造线索。
          </p>
          <button
            type="button"
            className="btn sm"
            onClick={() =>
              onResearch(
                "请核验当前知识库是否存在来源定义冲突，并保留各自证据。",
              )
            }
          >
            填写待研究问题
          </button>
          <p className="cr117-form-note">
            只填写可编辑问题草稿，不代表发现了真实知识缺口，不启动模型或网络请求。
          </p>
        </div>
      </div>
    </>
  );
}
