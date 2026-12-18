import { Fragment, useCallback, useEffect, useRef, useState } from "react";
import { Icon } from "@/components/icons";
import { useToast } from "@/components/ui";
import { memoryGetProfile, memoryUpdateProfile, scopeTier } from "@/api/memory";
import type { MemoryProfile as MemoryProfileData } from "@/api/memory";

const FIELD_LABELS: Record<string, string> = {
  identity: "身份",
  name: "身份",
  role: "身份",
  occupation: "身份",
  techstack: "常用技术栈",
  stack: "常用技术栈",
  technologies: "常用技术栈",
  languages: "常用技术栈",
  tools: "常用技术栈",
  communication: "沟通偏好",
  communicationstyle: "沟通偏好",
  chatstyle: "沟通偏好",
  tone: "沟通偏好",
  goal: "当前目标",
  goals: "当前目标",
  currentgoal: "当前目标",
  objectives: "当前目标",
  environment: "工作环境",
  workenvironment: "工作环境",
  workspace: "工作环境",
  os: "工作环境",
  platform: "工作环境",
  preference: "偏好",
  preferences: "偏好",
  habits: "偏好",
  style: "偏好",
  decisions: "架构与决策",
  decision: "架构与决策",
  facts: "核心事实",
  fact: "核心事实",
  events: "事件与上下文",
  event: "事件与上下文",
  relations: "关联关系",
  relation: "关联关系",
  count: "生效条目数",
};

const FIELD_ORDER = ["identity", "techstack", "communication", "goal", "decisions", "facts", "environment", "preference", "preferences"];

function errText(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}

function normalizeKey(key: string): string {
  return key.replace(/[\s_-]/g, "").toLowerCase();
}

function scalarText(value: unknown): string {
  if (typeof value === "string") return value.trim();
  if (typeof value === "number" || typeof value === "boolean") return String(value);
  if (Array.isArray(value)) return value.map(scalarText).filter(Boolean).join(" · ");
  if (value !== null && typeof value === "object") {
    return Object.entries(value as Record<string, unknown>)
      .map(([key, item]) => `${key}：${scalarText(item)}`)
      .filter(item => !item.endsWith("："))
      .join("；");
  }
  return "";
}

function parseFields(raw: string): Array<{ key: string; label: string; value: string }> {
  const text = raw.trim();
  if (!text) return [];
  let parsed: unknown;
  try {
    parsed = JSON.parse(text);
  } catch {
    return [{ key: "raw", label: "原始画像", value: text }];
  }
  if (parsed === null || typeof parsed !== "object" || Array.isArray(parsed)) {
    const value = scalarText(parsed);
    return value ? [{ key: "raw", label: "原始画像", value }] : [];
  }
  return Object.entries(parsed as Record<string, unknown>)
    .filter(([key]) => normalizeKey(key) !== "count")
    .map(([key, value]) => {
      const normalized = normalizeKey(key);
      return {
        key,
        label: FIELD_LABELS[normalized] ?? key,
        value: scalarText(value),
        rank: FIELD_ORDER.includes(normalized) ? FIELD_ORDER.indexOf(normalized) : FIELD_ORDER.length,
      };
    })
    .filter(field => field.value.length > 0)
    .sort((left, right) => left.rank - right.rank)
    .map(({ key, label, value }) => ({ key, label, value }));
}

function ProfileLoading() {
  return (
    <div className="memory-loading" aria-busy="true" aria-label="画像加载中">
      <div className="memory-card memory-skeleton-card">
        <div className="memory-skeleton memory-skeleton-body" />
        <div className="memory-skeleton memory-skeleton-meta" />
      </div>
      <div className="memory-card memory-skeleton-card">
        <div className="memory-skeleton memory-skeleton-head" />
        <div className="memory-skeleton memory-skeleton-body" />
        <div className="memory-skeleton memory-skeleton-meta" />
      </div>
    </div>
  );
}

export function MemoryProfile({
  scope,
  refreshToken,
  onEditingChange,
}: {
  scope: string;
  refreshToken: number;
  onEditingChange?: (editing: boolean) => void;
}) {
  const toast = useToast();
  const [profile, setProfile] = useState<MemoryProfileData | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [editing, setEditing] = useState(false);
  const [draftSummary, setDraftSummary] = useState("");
  const [saving, setSaving] = useState(false);
  const loadSeq = useRef(0);
  const tier = scopeTier(scope);

  const load = useCallback(async () => {
    const seq = ++loadSeq.current;
    setError(null);
    try {
      const next = await memoryGetProfile(scope);
      if (seq !== loadSeq.current) return;
      setProfile(next);
    } catch (loadError) {
      if (seq !== loadSeq.current) return;
      setError(errText(loadError));
    }
  }, [scope]);

  useEffect(() => {
    setProfile(null);
    setEditing(false);
    void load();
  }, [load, refreshToken]);

  useEffect(() => () => { loadSeq.current += 1; }, []);
  useEffect(() => { onEditingChange?.(editing || saving); }, [editing, saving, onEditingChange]);

  const beginEdit = () => {
    if (!profile) return;
    setDraftSummary(profile.summary);
    setEditing(true);
  };

  const saveSummary = async () => {
    if (!profile || saving) return;
    setSaving(true);
    try {
      await memoryUpdateProfile(scope, profile.fieldsJson, draftSummary.trim());
      setProfile(prev => prev ? { ...prev, summary: draftSummary.trim(), revision: prev.revision + 1 } : prev);
      setEditing(false);
      toast(tier === "personal" ? "个人画像摘要已更新并同步至个人知识库" : "当前层级画像摘要已更新");
    } catch (saveErr) {
      toast(`保存画像失败：${errText(saveErr)}`, "err");
    } finally {
      setSaving(false);
    }
  };

  if (error) {
    return (
      <div className="memory-error" role="alert">
        <b>画像加载失败</b>
        <p>{error}</p>
        <button className="memory-btn" onClick={() => { setProfile(null); void load(); }}>重试</button>
      </div>
    );
  }

  if (profile === null) return <ProfileLoading />;

  const fields = parseFields(profile.fieldsJson);
  const heading = tier === "session" ? "会话临时上下文摘要" : tier === "project" ? "项目架构与约束画像" : "跨项目个人画像摘要";
  const emptyHint = tier === "session"
    ? "当前会话还没有归纳临时摘要。对话中产生的临时上下文会在此汇聚，不写入全局个人知识库。"
    : tier === "project"
    ? "当前项目还没有项目级画像。积累本项目的架构决策与规范后将在此归纳，仅对本项目会话生效。"
    : "还没有全局个人画像摘要。仅跨项目通用的身份与偏好会进入此层，并同步至个人记忆知识库。";

  return (
    <div className="memory-scroll">
      <div className="memory-profile-head">
        <b>{heading}</b>
        {!editing && (
          <button type="button" className="memory-btn" onClick={beginEdit}>
            <Icon name="edit" size={13} />编辑摘要
          </button>
        )}
      </div>

      {editing ? (
        <div className="memory-card" style={{ marginBottom: 14 }}>
          <div className="memory-edit">
            <textarea
              value={draftSummary}
              maxLength={2048}
              rows={5}
              autoFocus
              disabled={saving}
              onChange={e => setDraftSummary(e.target.value)}
              aria-label="编辑画像摘要"
              placeholder="输入当前层级的画像摘要…"
            />
            <div className="memory-edit-foot">
              <span className="memory-hint" style={{ margin: 0 }}>
                {tier === "personal" ? "保存后将同步更新个人记忆知识库中的画像 Markdown。" : "仅保存在当前隔离作用域，不写入个人记忆知识库。"}
              </span>
              <span className="memory-edit-count">{draftSummary.length}/2048</span>
              <button type="button" className="memory-btn" disabled={saving} onClick={() => setEditing(false)}>取消</button>
              <button type="button" className="memory-btn memory-btn-primary" disabled={saving} onClick={() => void saveSummary()}>
                {saving ? "保存中…" : "保存摘要"}
              </button>
            </div>
          </div>
        </div>
      ) : (
        <div className="memory-profile-summary">
          {profile.summary.trim() || <span className="memory-muted">{emptyHint}</span>}
        </div>
      )}

      {fields.length > 0 ? (
        <div className="memory-profile-grid">
          {fields.map(field => (
            <Fragment key={field.key}>
              <div className="memory-profile-key">{field.label}</div>
              <div className="memory-profile-value">{field.value}</div>
            </Fragment>
          ))}
        </div>
      ) : (
        <div className="memory-profile-empty">当前范围暂无结构化聚合字段。</div>
      )}
      <p className="memory-hint">
        {tier === "personal"
          ? "全局个人画像供所有新会话以一行简版画像按需读取，详细字段由 AI 通过 profile_get 获取。"
          : tier === "project"
          ? "项目画像仅在当前项目的会话内可见，跨项目严格隔离。"
          : "会话临时摘要仅服务于当前对话，会话删除时自动清理。"}
      </p>
    </div>
  );
}
