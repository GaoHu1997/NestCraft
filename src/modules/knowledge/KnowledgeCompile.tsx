import React, { useEffect, useRef, useState } from "react";
import { modelCandidates, type ModelCandidate } from "../../api";
import * as api from "../../api/knowledge-compile";
import { CompileMaintenance } from "./compile-maintenance";
import { CompileDiffView } from "./compile-diff";
import "./compile-workbench.css";

const defaults: api.CompileConfig = {
  enabled: false,
  providerId: "",
  modelId: "",
  providerProtocol: "openai",
  sendBodyConsent: false,
  inputCharBudget: 100000,
  outputTokenBudget: 4096,
  maxRequests: 4,
};
const tabs = [
  ["review", "候选审阅"],
  ["config", "配置与任务"],
  ["maintenance", "维护与线索"],
  ["research", "研究回写"],
] as const;
type Tab = (typeof tabs)[number][0];
const names: Record<string, string> = {
  draft: "待审阅",
  review: "待审阅",
  accepted: "已接受",
  conflict: "手写冲突",
  stale: "源过期",
  published: "已发布",
  rejected: "已拒绝",
  queued: "排队中",
  running: "运行中",
  ready: "已完成",
  failed: "失败",
  cancelled: "已取消",
  source_summary: "来源摘要",
  "source-summary": "来源摘要",
  entity: "实体页",
  concept: "概念页",
  topic: "主题页",
  index: "索引页",
  query: "回答回写",
  research: "研究回写",
  model_uncertain: "模型不确定",
  temporal_conflict: "时序待核验",
  source_stale: "来源过期",
};
export const compileName = (s: string) => names[s] ?? "待核验";
export const compileError = (error: unknown) => {
  const code = String(error).match(
    /\b(?:COMPILE|KB_ENTITY|KB_[A-Z]+)_[A-Z_]+\b/,
  )?.[0];
  return code
    ? ({
        COMPILE_OWNER_REQUIRED: "仅知识库所有者可执行此操作。",
        COMPILE_CANDIDATE_STALE:
          "来源已变化，请重新选择当前来源生成；旧发布保留。",
        COMPILE_TARGET_CONFLICT: "目标页有手写修改，已阻止发布。",
        COMPILE_ROUTE_UNAVAILABLE: "模型路由不可用，请检查模型配置。",
        COMPILE_SELECTION_STALE: "选中的来源已变化，请刷新来源后重试。",
        COMPILE_SEND_CONSENT: "请先同意正文发送。",
      }[code] ?? "操作未完成；请检查授权、来源版本、模型配置和预算。") +
        `（${code}）`
    : "编纂服务暂不可用；请在桌面应用中检查当前知识库授权后重试。";
};
export const newCompileKey = () => crypto.randomUUID();
export function CompilePill({
  value,
  label,
}: {
  value: string;
  label?: string;
}) {
  return (
    <span
      className="cr117-pill"
      data-tone={
        value === "accepted" ? "ready" : value === "draft" ? "review" : value
      }
    >
      {label ?? compileName(value)}
    </span>
  );
}
const sourceTitle = (
  s: api.CompileSource,
  display?: api.CompileSourceDisplay,
) =>
  display?.title ||
  display?.path ||
  String(
    s.locator.relativeUri ?? s.locator.path ?? s.locator.title ?? "已授权来源",
  );
const sourceLocation = (s: api.CompileSource) =>
  s.locator.heading
    ? String(s.locator.heading)
    : s.locator.startLine !== undefined
      ? `第 ${s.locator.startLine}–${s.locator.endLine ?? s.locator.startLine} 行`
      : s.locator.pageOrdinal !== undefined
        ? `第 ${Number(s.locator.pageOrdinal) + 1} 页`
        : s.locator.paragraphOrdinal !== undefined
          ? `第 ${Number(s.locator.paragraphOrdinal) + 1} 段`
          : String(s.locator.label ?? "正文片段");
export function CompileSourceDetails({
  source: s,
  display,
}: {
  source: api.CompileSource;
  display?: api.CompileSourceDisplay;
}) {
  return (
    <>
      <b>{sourceTitle(s, display)}</b>
      <span>位置：{display?.location || sourceLocation(s)}</span>
      <details className="cr117-version-details">
        <summary>版本与来源详情</summary>
        <p>
          {display?.path && <>文件路径 {display.path}<br /></>}
          来源标识 {s.noteId} · 片段 {s.chunkId} · 解析版本 {s.parseGeneration}
          <br />
          来源哈希 {s.sourceHash} · 授权修订 {s.grantRevision}
        </p>
      </details>
      <blockquote>{s.quote}</blockquote>
    </>
  );
}
export interface KnowledgeCompileProps {
  libraryId: string;
  visible?: boolean;
  onPublished?: () => void;
}
/** A library-keyed workspace prevents any old-library title, source or draft leaking across navigation. */
export function KnowledgeCompile(props: KnowledgeCompileProps) {
  return <CompileWorkspace key={props.libraryId} {...props} />;
}
function CompileWorkspace({
  libraryId,
  visible = true,
  onPublished,
}: KnowledgeCompileProps) {
  const [tab, setTab] = useState<Tab>("review");
  const [loading, setLoading] = useState(true);
  const [unavailable, setUnavailable] = useState("");
  const [message, setMessage] = useState("");
  const [busy, setBusy] = useState(false);
  const [candidates, setCandidates] = useState<api.CompileCandidate[]>([]);
  const [reviews, setReviews] = useState<api.CompileReview[]>([]);
  const [sources, setSources] = useState<api.CompileSource[]>([]);
  const [sourceDisplays, setSourceDisplays] = useState<
    Record<string, api.CompileSourceDisplay>
  >({});
  const [cursor, setCursor] = useState<string | null>(null);
  const [selection, setSelection] = useState<string[]>([]);
  const [config, setConfig] = useState<api.CompileConfig>(defaults);
  const [saved, setSaved] = useState<api.CompileConfig>(defaults);
  const [models, setModels] = useState<ModelCandidate[]>([]);
  const [purpose, setPurpose] = useState("");
  const [schema, setSchema] = useState("");
  const [selected, setSelected] = useState("");
  const [filter, setFilter] = useState("all");
  const [preview, setPreview] = useState<[api.CompileCandidate, string] | null>(
    null,
  );
  const [previewError, setPreviewError] = useState("");
  const [diff, setDiff] = useState<api.CompileDiff | null>(null);
  const [previewLoading, setPreviewLoading] = useState(false);
  const [reason, setReason] = useState("");
  const [task, setTask] = useState<api.CompileTask | null>(null);
  const [taskId, setTaskId] = useState("");
  const [publication, setPublication] = useState<api.CompilePublication | null>(
    null,
  );
  const [publicationBusy, setPublicationBusy] = useState(false);
  const [question, setQuestion] = useState("");
  const [query, setQuery] = useState("");
  const [scope, setScope] = useState("selected");
  const [answer, setAnswer] = useState("");
  const [support, setSupport] = useState(false);
  const alive = useRef(true);
  const initialized = useRef(false);
  const epoch = useRef(0);
  const lock = useRef(false);
  const keys = useRef(new Map<string, string>());
  const dialog = useRef<HTMLDialogElement>(null);
  const opener = useRef<HTMLElement | null>(null);
  const keyFor = (payload: unknown) => {
    const digest = JSON.stringify(payload);
    let key = keys.current.get(digest);
    if (!key) {
      key = newCompileKey();
      keys.current.set(digest, key);
    }
    return key;
  };
  const erase = () => {
    setCandidates([]);
    setSources([]);
    setSourceDisplays({});
    setReviews([]);
    setPreview(null);
    setPublication(null);
    setTask(null);
    setSelected("");
    setSelection([]);
    dialog.current?.close();
  };
  const fail = (error: unknown) => {
    const text = compileError(error);
    setMessage(text);
    if (
      /OWNER|GRANT|DENIED|SOURCE_DISABLED|SOURCE_UNAVAILABLE/.test(
        String(error),
      )
    ) {
      erase();
      setUnavailable(text);
    }
  };
  const refresh = async () => {
    const token = ++epoch.current;
    try {
      const [cfg, list, items, manifest] = await Promise.all([
        api.compileConfigGet(libraryId),
        api.compileCandidates(libraryId),
        api.compileReviews(libraryId),
        api.compileManifest(libraryId),
      ]);
      if (!alive.current || token !== epoch.current) return;
      setSaved(cfg);
      setConfig(cfg);
      setPurpose(cfg.purpose ?? "");
      setSchema(cfg.schema ?? "");
      initialized.current = true;
      setCandidates(list);
      setReviews(items);
      setSources(manifest.sources);
      setSourceDisplays(manifest.sourceDisplays ?? {});
      setCursor(manifest.nextCursor);
      setSelection([]);
      setSelected((id) =>
        list.some((x) => x.id === id) ? id : (list[0]?.id ?? ""),
      );
      setUnavailable("");
    } catch (error) {
      if (alive.current && token === epoch.current) {
        erase();
        setUnavailable(compileError(error));
      }
    } finally {
      if (alive.current && token === epoch.current) setLoading(false);
    }
  };
  const refreshCandidates = async () => {
    const [list, items] = await Promise.all([
      api.compileCandidates(libraryId),
      api.compileReviews(libraryId),
    ]);
    if (alive.current) {
      setCandidates(list);
      setReviews(items);
    }
  };
  const operate = async (fn: () => Promise<void>) => {
    if (lock.current || !visible) return;
    lock.current = true;
    setBusy(true);
    setMessage("");
    try {
      await fn();
    } catch (error) {
      if (alive.current) fail(error);
    } finally {
      lock.current = false;
      if (alive.current) setBusy(false);
    }
  };
  useEffect(() => {
    alive.current = true;
    return () => {
      alive.current = false;
      epoch.current++;
    };
  }, []);
  useEffect(() => {
    if (!visible || initialized.current) return;
    void refresh();
    void modelCandidates()
      .then((list) => {
        if (alive.current) setModels(list);
      })
      .catch(() => {});
  }, [visible]);
  useEffect(() => {
    if (!visible || !selected || unavailable) return;
    let active = true;
    setPreview(null);
    setDiff(null);
    setPreviewError("");
    setPreviewLoading(true);
    setReason("");
    Promise.all([
      api.compilePreview(libraryId, selected),
      api.compileDiff(libraryId, selected),
    ])
      .then(([p, comparison]) => {
        if (active) {
          setPreview(p);
          setDiff(comparison);
          setCandidates((list) =>
            list.map((c) => (c.id === p[0].id ? p[0] : c)),
          );
        }
      })
      .catch((error) => {
        if (active) {
          setPreviewError(compileError(error));
          if (/OWNER|GRANT|DENIED/.test(String(error))) fail(error);
        }
      })
      .finally(() => {
        if (active) setPreviewLoading(false);
      });
    return () => {
      active = false;
    };
  }, [selected, visible, unavailable]);
  useEffect(() => {
    if (!visible || !task || !["queued", "running"].includes(task.status))
      return;
    let active = true;
    let timer: ReturnType<typeof setTimeout>;
    const tick = async () => {
      try {
        const next = await api.compileTask(libraryId, task.id);
        if (!active) return;
        setTask(next);
        if (["queued", "running"].includes(next.status))
          timer = setTimeout(tick, 1800);
        else await refreshCandidates();
      } catch (error) {
        if (active) fail(error);
      }
    };
    timer = setTimeout(tick, 1800);
    return () => {
      active = false;
      clearTimeout(timer);
    };
  }, [visible, task?.id, task?.status]);
  useEffect(() => {
    if (
      !visible ||
      !publication ||
      !["fileCommitted", "indexStarting", "indexPending"].includes(
        publication.state,
      )
    )
      return;
    let active = true;
    let timer: ReturnType<typeof setTimeout>;
    const tick = async () => {
      try {
        const next = await api.compilePublicationStatus(
          libraryId,
          publication.operationId,
        );
        if (!active) return;
        setPublication(next);
        if (next.state === "published") {
          setMessage("已发布：生成页与索引回执已确认。原件未修改。");
          onPublished?.();
          await refreshCandidates();
        } else if (
          ["fileCommitted", "indexStarting", "indexPending"].includes(
            next.state,
          )
        )
          timer = setTimeout(tick, 1800);
      } catch (error) {
        if (active) fail(error);
      }
    };
    timer = setTimeout(tick, 1800);
    return () => {
      active = false;
      clearTimeout(timer);
    };
  }, [visible, publication?.operationId, publication?.state]);
  useEffect(() => {
    if (!visible) dialog.current?.close();
  }, [visible]);
  const chooseSources = sources.filter((s) => selection.includes(s.id));
  const start = () =>
    operate(async () => {
      if (!saved.enabled || !saved.sendBodyConsent || !saved.modelId) {
        setTab("config");
        setMessage("请保存模型配置并显式同意正文发送；不会自动启动。");
        return;
      }
      if (!chooseSources.length) {
        setTab("config");
        setMessage("请选择当前已授权来源片段后开始。");
        return;
      }
      const items = chooseSources.map((s) => ({
        noteId: s.noteId,
        ordinal: Number(s.chunkId),
      }));
      if (items.some((s) => !Number.isSafeInteger(s.ordinal) || s.ordinal < 0))
        throw "COMPILE_SELECTION_STALE";
      const next = await api.compileStart(
        libraryId,
        items,
        keyFor(["start", items, chooseSources.map((s) => s.sourceHash), saved]),
      );
      if (alive.current) {
        setTask(next);
        setTaskId(next.id);
        setMessage("任务已提交；结果只进入候选，原件与手写页不变。");
      }
    });
  const candidate = candidates.find((c) => c.id === selected);
  const shown = candidates.filter(
    (c) => filter === "all" || c.status === filter || c.kind === filter,
  );
  const current = preview?.[0]?.id === selected ? preview[0] : null;
  const blocked =
    !current ||
    !diff ||
    diff.conflict ||
    diff.candidateText.split("\n").length + (diff.targetText?.split("\n").length ?? 0) > 2400 ||
    current.sources.length === 0 ||
    ["conflict", "stale", "published", "rejected"].includes(current.status) ||
    previewLoading ||
    publicationBusy ||
    (!!publication && publication.state !== "published");
  const publish = () =>
    operate(async () => {
      if (blocked || !reason.trim()) return;
      setPublicationBusy(true);
      try {
        const id = current!.id;
        const text = reason.trim();
        await api.compileReviewAction(
          libraryId,
          id,
          "accept",
          keyFor(["accept", id, text]),
          text,
        );
        if (!alive.current) return;
        const p = await api.compilePublish(
          libraryId,
          id,
          keyFor(["publish", id, text]),
          text,
        );
        if (alive.current) {
          setPublication(p);
          setMessage(
            p.state === "published"
              ? "已发布：索引回执已确认。"
              : "生成文件已提交，等待索引回执；尚未发布。",
          );
          if (p.state === "published") onPublished?.();
          await refreshCandidates();
        }
      } finally {
        if (alive.current) setPublicationBusy(false);
      }
    });
  const sourceDialog = () => {
    opener.current = document.activeElement as HTMLElement;
    dialog.current?.showModal();
  };
  const closeDialog = () => {
    dialog.current?.close();
    opener.current?.focus({ preventScroll: true });
  };
  const taskButtons = (
    <>
      <button
        type="button"
        className="primary"
        disabled={
          busy || (!!task && ["queued", "running"].includes(task.status))
        }
        onClick={() => void start()}
      >
        开始更新知识
      </button>
      <button
        type="button"
        disabled={busy || !task || !["queued", "running"].includes(task.status)}
        onClick={() =>
          void operate(async () => {
            const next = await api.compileTaskAction(
              libraryId,
              task!.id,
              "cancel",
            );
            if (alive.current) setTask(next);
          })
        }
      >
        取消任务
      </button>
      <button
        type="button"
        disabled={
          busy || !task || !["failed", "cancelled"].includes(task.status)
        }
        onClick={() =>
          void operate(async () => {
            const next = await api.compileTaskAction(
              libraryId,
              task!.id,
              "retry",
            );
            if (alive.current) setTask(next);
          })
        }
      >
        重试失败任务
      </button>
    </>
  );
  return (
    <div
      className="cr117-workbench"
      data-design-version="UI-CR117-v2"
      aria-busy={loading || busy}
    >
      <div className="cr117-kicker">管理 / 知识编纂与维护</div>
      <div className="cr117-main-head">
        <div>
          <h1>知识编纂与审阅</h1>
          <p>
            从已授权来源形成可追溯候选，先审阅，再发布；原件和用户手写正文保持不变。
          </p>
        </div>
        <div className="cr117-head-meta">
          <span className="cr117-source-lock">原件未修改</span>
          <span>所有者操作 · AI 不直接修改知识</span>
        </div>
      </div>
      <nav
        className="cr117-tabs"
        role="tablist"
        aria-label="编纂管理页签"
        onKeyDown={(e) => {
          if (!["ArrowLeft", "ArrowRight", "Home", "End"].includes(e.key))
            return;
          e.preventDefault();
          const index = tabs.findIndex(([id]) => id === tab);
          const next =
            e.key === "Home"
              ? 0
              : e.key === "End"
                ? 3
                : (index + (e.key === "ArrowLeft" ? -1 : 1) + 4) % 4;
          setTab(tabs[next][0]);
          e.currentTarget
            .querySelectorAll<HTMLButtonElement>("button")
            [next]?.focus();
        }}
      >
        {tabs.map(([id, label]) => (
          <button
            key={id}
            type="button"
            id={`compile-tab-${id}`}
            role="tab"
            aria-controls="compile-panel"
            aria-selected={tab === id}
            tabIndex={tab === id ? 0 : -1}
            onClick={() => setTab(id)}
          >
            {label}
          </button>
        ))}
      </nav>
      {message && (
        <p className="cr117-status" role="status">
          {message}
        </p>
      )}
      <div
        id="compile-panel"
        role="tabpanel"
        aria-labelledby={`compile-tab-${tab}`}
      >
        {loading ? (
          <section className="cr117-card" role="status">
            <h2>正在加载候选</h2>
            <p>正在读取当前来源版本；旧发布保持可用。</p>
          </section>
        ) : unavailable ? (
          <section className="cr117-card" role="alert">
            <h2>编纂服务暂不可用</h2>
            <p>{unavailable}</p>
            <p>来源、候选标题、数量与原句已隐藏。请检查当前知识库 AI 授权。</p>
            <button
              type="button"
              className="btn sm"
              onClick={() => {
                setLoading(true);
                void refresh();
              }}
            >
              重试加载
            </button>
          </section>
        ) : (
          <>
            <section hidden={tab !== "review"}>
              <div className="cr117-toolbar">
                <div className="cr117-toolbar-primary">{taskButtons}</div>
                <label className="cr117-filter">
                  筛选
                  <select
                    aria-label="筛选候选"
                    value={filter}
                    onChange={(e) => {
                      const value = e.target.value;
                      setFilter(value);
                      const next = candidates.find(
                        (c) =>
                          value === "all" ||
                          c.status === value ||
                          c.kind === value,
                      );
                      setSelected(next?.id ?? "");
                    }}
                  >
                    {[
                      ["all", "全部候选"],
                      ["draft", "待审阅"],
                      ["conflict", "有冲突"],
                      ["stale", "源过期"],
                      ["source-summary", "来源摘要"],
                      ["entity", "实体"],
                      ["concept", "概念"],
                      ["topic", "主题"],
                      ["index", "索引"],
                    ].map(([v, n]) => (
                      <option value={v} key={v}>
                        {n}
                      </option>
                    ))}
                  </select>
                </label>
                <span className="cr117-generation">
                  当前可见 {candidates.length} 项
                </span>
              </div>
              <div
                className="cr117-task-strip"
                role="status"
                data-task-state={task?.status ?? "idle"}
              >
                <span className="cr117-task-dot" />
                <b>任务 {task ? compileName(task.status) : "未开始"}</b>
                <span>
                  {task?.errorCode
                    ? compileError(task.errorCode)
                    : "生成内容只进入候选，原件与用户手写页不变"}
                </span>
              </div>
              <div className="cr117-review-grid">
                <div className="cr117-queue">
                  <div className="cr117-section-head">
                    <b>候选队列</b>
                    <span>{shown.length} 项</span>
                  </div>
                  <div
                    className="cr117-queue-scroll"
                    tabIndex={0}
                    aria-label="候选队列"
                    onKeyDown={(e) => {
                      if (
                        !shown.length ||
                        !["ArrowDown", "ArrowUp"].includes(e.key)
                      )
                        return;
                      e.preventDefault();
                      const i = shown.findIndex((c) => c.id === selected);
                      const next =
                        shown[
                          (i +
                            (e.key === "ArrowDown" ? 1 : -1) +
                            shown.length) %
                            shown.length
                        ];
                      setSelected(next.id);
                      e.currentTarget
                        .querySelector<HTMLButtonElement>(
                          `[data-candidate="${CSS.escape(next.id)}"]`,
                        )
                        ?.focus();
                    }}
                  >
                    {shown.map((c) => (
                      <button
                        type="button"
                        key={c.id}
                        data-candidate={c.id}
                        className={`cr117-candidate ${selected === c.id ? "is-selected" : ""}`}
                        aria-pressed={selected === c.id}
                        onClick={() => setSelected(c.id)}
                      >
                        <span className="cr117-candidate-main">
                          <b>
                            {reviews.find((r) => r.candidateId === c.id)
                              ?.title ?? compileName(c.kind)}
                          </b>
                          <small>{compileName(c.kind)} · 当前版本</small>
                        </span>
                        <CompilePill value={c.status} />
                      </button>
                    ))}
                    {!shown.length && (
                      <p className="cr117-empty">
                        暂无可审阅内容；配置模型并选择来源后开始编纂。
                      </p>
                    )}
                  </div>
                  <p className="cr117-queue-help">
                    Tab 进入候选，↑↓选择，Enter 打开；状态同时使用文字标识。
                  </p>
                </div>
                <article className="cr117-candidate-preview">
                  {!candidate ? (
                    <p className="cr117-empty">
                      请选择候选查看内容与来源证据。
                    </p>
                  ) : (
                    <>
                      <div className="cr117-preview-head">
                        <div>
                          <div className="cr117-tag-row">
                            <CompilePill value={candidate.kind} />
                            <CompilePill
                              value={current?.status ?? candidate.status}
                            />
                            <span className="cr117-generated">
                              AI 生成 · 待核验
                            </span>
                          </div>
                          <h2>
                            {reviews.find((r) => r.candidateId === candidate.id)
                              ?.title ?? compileName(candidate.kind)}
                          </h2>
                          <details className="cr117-version-details">
                            <summary>版本与来源详情</summary>
                            <p>
                              目标路径 {candidate.path}
                              <br />
                              模型 {candidate.modelId} · 规则{" "}
                              {candidate.ruleVersion}
                              <br />
                              基础哈希 {candidate.baseHash ?? "新生成页"} ·
                              内容哈希 {candidate.contentHash}
                            </p>
                          </details>
                        </div>
                        <button
                          type="button"
                          disabled={!current?.sources.length}
                          onClick={sourceDialog}
                        >
                          查看来源证据
                        </button>
                      </div>
                      {(previewError ||
                        ["conflict", "stale"].includes(candidate.status) ||
                        (current && !current.sources.length)) && (
                        <p className="cr117-alert" role="alert">
                          {previewError ||
                            "来源支持缺失、过期或目标有手写冲突；已阻止发布。旧发布与原件保留。"}
                        </p>
                      )}
                      <CompileDiffView
                        diff={diff}
                        loading={previewLoading}
                        error={previewError}
                      />
                      <div className="cr117-evidence-summary">
                        <div>
                          <b>有效来源</b>
                          <strong>{current?.sources.length ?? 0} 个片段</strong>
                          <small>发布前再次核验来源与授权</small>
                        </div>
                        <div>
                          <b>生成内容</b>
                          <strong>AI 候选</strong>
                          <small>不作为独立原始资料循环入库</small>
                        </div>
                        <div>
                          <b>发布边界</b>
                          <strong>所有者审阅</strong>
                          <small>接受不等于发布，等待索引回执</small>
                        </div>
                      </div>
                      <label className="cr117-reason">
                        审阅原因
                        <input
                          value={reason}
                          maxLength={4000}
                          onChange={(e) => setReason(e.target.value)}
                          placeholder="填写证据依据；发布、拒绝均需原因"
                        />
                      </label>
                      <div className="cr117-preview-actions">
                        <button
                          type="button"
                          disabled={
                            busy ||
                            !reason.trim() ||
                            !current ||
                            ["published", "stale", "rejected"].includes(
                              current.status,
                            ) ||
                            (!!publication &&
                              publication.candidateId === selected)
                          }
                          onClick={() =>
                            void operate(async () => {
                              await api.compileReviewAction(
                                libraryId,
                                current!.id,
                                "reject",
                                keyFor(["reject", current!.id, reason]),
                                reason.trim(),
                              );
                              if (alive.current) {
                                setMessage("已拒绝候选；审阅记录保留。");
                                await refreshCandidates();
                              }
                            })
                          }
                        >
                          拒绝
                        </button>
                        <button
                          type="button"
                          disabled={busy}
                          onClick={() => {
                            setTab("config");
                            setMessage(
                              "请重新选择当前来源并开始新任务；旧候选保留。",
                            );
                          }}
                        >
                          重新生成
                        </button>
                        <button
                          type="button"
                          className="primary"
                          disabled={busy || blocked || !reason.trim()}
                          onClick={() => void publish()}
                        >
                          接受并发布
                        </button>
                      </div>
                      <p className="cr117-action-note">
                        冲突、来源过期或无有效支持时不可发布。生成页与索引回执全部确认后才标记已发布。
                      </p>
                      {publication && (
                        <div className="cr117-task-strip" role="status">
                          <b>
                            {(
                              {
                                fileCommitted: "文件已提交 · 尚未发布",
                                indexStarting: "正在启动索引 · 尚未发布",
                                indexPending: "索引处理中 · 尚未发布",
                                published: "已发布",
                                recoveryRequired: "需要恢复 · 尚未发布",
                              } as Record<string, string>
                            )[publication.state] ?? "发布处理中"}
                          </b>
                          <span>
                            {publication.errorCode &&
                              compileError(publication.errorCode)}
                          </span>
                          {publication.state === "recoveryRequired" && (
                            <button
                              type="button"
                              disabled={busy}
                              className="btn sm"
                              onClick={() =>
                                void operate(async () => {
                                  const next =
                                    await api.compilePublicationRetry(
                                      libraryId,
                                      publication.operationId,
                                    );
                                  if (alive.current) setPublication(next);
                                })
                              }
                            >
                              恢复发布
                            </button>
                          )}
                          <details className="cr117-version-details">
                            <summary>版本与来源详情</summary>
                            <p>
                              操作 {publication.operationId} · 索引任务{" "}
                              {publication.indexTaskId ?? "未启动"} · 回执{" "}
                              {publication.receipt ?? "尚未确认"}
                            </p>
                          </details>
                        </div>
                      )}
                      <details className="cr117-audit">
                        <summary>审阅记录</summary>
                        {reviews
                          .filter((r) => r.candidateId === selected)
                          .map((r) => (
                            <p key={r.id}>
                              {compileName(r.kind)} · {compileName(r.state)}
                              <br />
                              {r.reason ?? "尚未处理"}
                              <details className="cr117-version-details">
                                <summary>记录详情</summary>
                                {r.id}
                              </details>
                            </p>
                          ))}
                      </details>
                    </>
                  )}
                </article>
              </div>
            </section>
            <section hidden={tab !== "config"}>
              <div className="cr117-pane-intro">
                <div>
                  <span className="cr117-kicker">配置 / 可恢复任务</span>
                  <h2>模型与发布边界</h2>
                  <p>正文发送需要显式同意；保存配置不会启动编纂。</p>
                </div>
                <CompilePill
                  value={
                    JSON.stringify({
                      ...config,
                      purpose: purpose.trim() || null,
                      schema: schema.trim() || null,
                    }) ===
                    JSON.stringify({
                      ...saved,
                      purpose: saved.purpose ?? null,
                      schema: saved.schema ?? null,
                    })
                      ? "ready"
                      : "draft"
                  }
                  label={
                    JSON.stringify({
                      ...config,
                      purpose: purpose.trim() || null,
                      schema: schema.trim() || null,
                    }) ===
                    JSON.stringify({
                      ...saved,
                      purpose: saved.purpose ?? null,
                      schema: saved.schema ?? null,
                    })
                      ? "当前配置"
                      : "未保存修改"
                  }
                />
              </div>
              <div className="cr117-config-grid">
                <form
                  className="cr117-card"
                  onSubmit={(e) => {
                    e.preventDefault();
                    void operate(async () => {
                      const next = {
                        ...config,
                        purpose: purpose.trim() || null,
                        schema: schema.trim() || null,
                      };
                      await api.compileConfigSave(libraryId, next);
                      if (alive.current) {
                        setConfig(next);
                        setSaved(next);
                        setMessage(
                          "模型、同意、预算、用途与结构约束已保存；保存不会启动编纂。",
                        );
                      }
                    });
                  }}
                >
                  <h3>编纂配置</h3>
                  <label className="cr117-check">
                    <input
                      type="checkbox"
                      checked={config.enabled}
                      onChange={(e) =>
                        setConfig({ ...config, enabled: e.target.checked })
                      }
                    />
                    启用知识编纂
                  </label>
                  <label>
                    抽取模型
                    <select
                      value={JSON.stringify([
                        config.providerId,
                        config.modelId,
                        config.providerProtocol,
                      ])}
                      onChange={(e) => {
                        const [providerId, modelId, providerProtocol] =
                          JSON.parse(e.target.value) as string[];
                        setConfig({
                          ...config,
                          providerId,
                          modelId,
                          providerProtocol,
                          sendBodyConsent: false,
                        });
                      }}
                    >
                      <option value={JSON.stringify(["", "", "openai"])}>
                        未配置（只保留结构索引）
                      </option>
                      {config.modelId &&
                        !models.some(
                          (m) =>
                            m.providerId === config.providerId &&
                            m.modelId === config.modelId &&
                            m.protocol === config.providerProtocol,
                        ) && (
                          <option
                            value={JSON.stringify([
                              config.providerId,
                              config.modelId,
                              config.providerProtocol,
                            ])}
                          >
                            当前模型 · 请核验可用性
                          </option>
                        )}
                      {models.map((m) => (
                        <option
                          key={
                            m.modelRowId + ":" + m.providerId + ":" + m.protocol
                          }
                          value={JSON.stringify([
                            m.providerId,
                            m.modelId,
                            m.protocol,
                          ])}
                        >
                          {m.providerName} · {m.displayName || m.modelId}
                        </option>
                      ))}
                    </select>
                  </label>
                  <label className="cr117-check">
                    <input
                      type="checkbox"
                      checked={config.sendBodyConsent}
                      onChange={(e) =>
                        setConfig({
                          ...config,
                          sendBodyConsent: e.target.checked,
                        })
                      }
                    />
                    我同意将本知识库正文发送给已选模型
                  </label>
                  <div className="cr117-two-col">
                    {(
                      [
                        ["inputCharBudget", "输入字符预算", 1, 2000000],
                        ["outputTokenBudget", "输出 token 预算", 512, 262144],
                        ["maxRequests", "最大请求次数", 2, 128],
                      ] as const
                    ).map(([field, label, min, max]) => (
                      <label key={field}>
                        {label}
                        <input
                          type="number"
                          required
                          min={min}
                          max={max}
                          value={config[field]}
                          onChange={(e) =>
                            setConfig({
                              ...config,
                              [field]: Number(e.target.value),
                            })
                          }
                        />
                      </label>
                    ))}
                  </div>
                  <label>
                    目标用途
                    <textarea
                      rows={4}
                      maxLength={4000}
                      value={purpose}
                      onChange={(e) => {
                        setPurpose(e.target.value);
                        setConfig({ ...config, purpose: e.target.value });
                      }}
                    />
                  </label>
                  <label>
                    结构约束
                    <textarea
                      rows={5}
                      maxLength={16000}
                      value={schema}
                      onChange={(e) => {
                        setSchema(e.target.value);
                        setConfig({ ...config, schema: e.target.value });
                      }}
                    />
                  </label>
                  <div className="cr117-form-actions">
                    <button type="submit" className="primary" disabled={busy}>
                      保存配置
                    </button>
                    <button
                      type="button"
                      disabled={busy}
                      onClick={() => {
                        setConfig({ ...saved });
                        setPurpose(saved.purpose ?? "");
                        setSchema(saved.schema ?? "");
                      }}
                    >
                      恢复当前配置
                    </button>
                  </div>
                  <p className="cr117-form-note">
                    用途与结构约束参与生成并计入输入预算，不能覆盖来源和安全协议。切换页签保留未保存编辑。
                  </p>
                </form>
                <div className="cr117-card">
                  <h3>任务队列与恢复</h3>
                  {task ? (
                    <div className="cr117-task-row">
                      <span>
                        <b>当前编纂任务</b>
                        <small>
                          尝试 {task.attempt} 次 ·{" "}
                          {task.errorCode
                            ? compileError(task.errorCode)
                            : "任务身份已固定"}
                        </small>
                      </span>
                      <CompilePill value={task.status} />
                    </div>
                  ) : (
                    <p className="cr117-empty">
                      本页尚无跟踪任务；可凭任务标识恢复查看。
                    </p>
                  )}
                  <label>
                    任务标识
                    <input
                      value={taskId}
                      onChange={(e) => setTaskId(e.target.value)}
                      placeholder="粘贴需要查询的任务标识"
                    />
                  </label>
                  <div className="cr117-form-actions">
                    <button
                      type="button"
                      disabled={busy || !taskId.trim()}
                      onClick={() =>
                        void operate(async () => {
                          const next = await api.compileTask(
                            libraryId,
                            taskId.trim(),
                          );
                          if (alive.current) setTask(next);
                        })
                      }
                    >
                      查询任务
                    </button>
                    <button
                      type="button"
                      disabled={busy}
                      onClick={() =>
                        void operate(async () => {
                          const count = await api.compileRecover(libraryId);
                          if (alive.current)
                            setMessage(
                              `已核查中断任务：${count} 项标记为可重试失败；未自动启动。`,
                            );
                        })
                      }
                    >
                      检查中断任务
                    </button>
                  </div>
                  <div className="cr117-form-actions">{taskButtons}</div>
                  <h3 className="cr117-source-heading">选择已授权来源片段</h3>
                  <div
                    className="cr117-source-scroll"
                    tabIndex={0}
                    aria-label="已授权来源选择"
                  >
                    {sources.map((s) => (
                      <label key={s.id} className="cr117-check">
                        <input
                          type="checkbox"
                          checked={selection.includes(s.id)}
                          onChange={(e) =>
                            setSelection((list) =>
                              e.target.checked
                                ? [...list, s.id]
                                : list.filter((id) => id !== s.id),
                            )
                          }
                        />
                        <span>
                          <b>{sourceTitle(s, sourceDisplays[s.id])}</b>
                          <small>
                            {sourceDisplays[s.id]?.location ||
                              sourceLocation(s)}{" "}
                            · {s.quote.slice(0, 120)}
                          </small>
                        </span>
                      </label>
                    ))}
                    {!sources.length && (
                      <p>暂无可发送的正文片段；知识库会自动同步，请检查源文档解析与项目授权。</p>
                    )}
                  </div>
                  <div className="cr117-form-actions">
                    <button
                      type="button"
                      disabled={busy || !cursor || sources.length >= 128}
                      onClick={() =>
                        void operate(async () => {
                          const result = await api.compileManifest(
                            libraryId,
                            cursor,
                          );
                          if (alive.current) {
                            setSources((list) => [
                              ...list,
                              ...result.sources.filter(
                                (s) => !list.some((old) => old.id === s.id),
                              ),
                            ]);
                            setSourceDisplays((previous) => ({
                              ...previous,
                              ...result.sourceDisplays,
                            }));
                            setCursor(result.nextCursor);
                          }
                        })
                      }
                    >
                      加载更多来源
                    </button>
                    <button
                      type="button"
                      disabled={busy}
                      onClick={() =>
                        void operate(async () => {
                          const result = await api.compileManifest(libraryId);
                          if (alive.current) {
                            setSources(result.sources);
                            setSourceDisplays(result.sourceDisplays ?? {});
                            setCursor(result.nextCursor);
                            setSelection([]);
                            setMessage("来源已刷新，请重新选择。");
                          }
                        })
                      }
                    >
                      刷新来源
                    </button>
                  </div>
                  <p className="cr117-form-note">
                    已选 {selection.length} 个片段；仅选中来源会发送，最多 128
                    个。开始任务会调用已选模型。
                  </p>
                </div>
              </div>
            </section>
            <section hidden={tab !== "maintenance"}>
              <CompileMaintenance
                libraryId={libraryId}
                visible={visible && tab === "maintenance"}
                onError={fail}
                onResearch={(text) => {
                  setQuestion(text);
                  setTab("research");
                }}
              />
            </section>
            <section hidden={tab !== "research"}>
              <div className="cr117-pane-intro">
                <div>
                  <span className="cr117-kicker">研究与回答回写</span>
                  <h2>把线索变成可审阅问题</h2>
                  <p>所有结果先成为待审阅的 AI 候选；不自动读取私人会话。</p>
                </div>
                <CompilePill value="generated" label="AI 生成 · 待核验" />
              </div>
              <div className="cr117-research-grid">
                <form
                  className="cr117-card"
                  onSubmit={(e) => e.preventDefault()}
                >
                  <h3>研究问题</h3>
                  <label>
                    问题
                    <textarea
                      rows={4}
                      value={question}
                      onChange={(e) => setQuestion(e.target.value)}
                      placeholder="填写需要核验的来源差异"
                    />
                  </label>
                  <label>
                    查询
                    <input
                      value={query}
                      onChange={(e) => setQuery(e.target.value)}
                    />
                  </label>
                  <label>
                    来源范围
                    <select
                      value={scope}
                      onChange={(e) => setScope(e.target.value)}
                    >
                      <option value="selected">仅选中的已授权来源</option>
                      <option value="local">禁止联网 · 只用当前资料</option>
                    </select>
                  </label>
                  <div className="cr117-form-actions">
                    <button
                      type="button"
                      disabled
                      title="当前版本未接入研究计划服务"
                    >
                      生成研究计划
                    </button>
                    <button
                      type="button"
                      disabled
                      title="当前版本没有联网研究服务"
                    >
                      显式联网研究
                    </button>
                  </div>
                  <p className="cr117-form-note">
                    当前版本未提供研究计划与联网研究接口；未发出网络请求，也不会伪造网页结果。问题、查询、范围保留为本地草稿。
                  </p>
                </form>
                <form
                  className="cr117-card"
                  onSubmit={(e) => {
                    e.preventDefault();
                    void operate(async () => {
                      const refs = support ? chooseSources : [];
                      const title = question.trim() || "回答回写 · AI 候选";
                      const body = answer.trim();
                      if (!body) return;
                      const id = await api.compileSubmit(
                        libraryId,
                        "query",
                        title,
                        body,
                        refs,
                        keyFor(["query", title, body, refs]),
                      );
                      if (alive.current) {
                        await refreshCandidates();
                        if (alive.current) {
                          setSelected(id);
                          setFilter("all");
                          setTab("review");
                          setMessage(
                            "已创建待核验的 AI 候选；引用随文本保留，未发布。",
                          );
                        }
                      }
                    });
                  }}
                >
                  <h3>粘贴回答为候选</h3>
                  <label>
                    回答文本
                    <textarea
                      rows={9}
                      value={answer}
                      required
                      maxLength={500000}
                      onChange={(e) => setAnswer(e.target.value)}
                      placeholder="粘贴经过人工选择的回答；原始引用随文本保留。"
                    />
                  </label>
                  <label className="cr117-check">
                    <input
                      type="checkbox"
                      checked={support}
                      onChange={(e) => setSupport(e.target.checked)}
                    />
                    附加在配置页选中的已授权来源片段（{chooseSources.length}{" "}
                    个）
                  </label>
                  <div className="cr117-form-actions">
                    <button
                      type="submit"
                      className="primary"
                      disabled={
                        busy ||
                        !answer.trim() ||
                        (support && !chooseSources.length)
                      }
                    >
                      提交为 AI 候选
                    </button>
                  </div>
                  <p className="cr117-form-note">
                    没有有效原始来源支持时阻止发布。生成内容不作为独立原始资料循环入库；提交不会读取私人会话。
                  </p>
                </form>
              </div>
            </section>
          </>
        )}
      </div>
      <dialog
        ref={dialog}
        className="cr117-evidence-dialog"
        aria-labelledby="compile-evidence-title"
        onCancel={(e) => {
          e.preventDefault();
          closeDialog();
        }}
      >
        <div className="cr117-dialog-head">
          <div>
            <span className="cr117-kicker">只读来源证据</span>
            <h2 id="compile-evidence-title">当前候选来源</h2>
          </div>
          <button type="button" aria-label="关闭来源证据" onClick={closeDialog}>
            ×
          </button>
        </div>
        <p className="cr117-dialog-note">
          AI 生成 · 待核验 · 原件未修改；此处仅展示通过版本与授权核验的片段。
        </p>
        <ol
          className="cr117-evidence-list"
          tabIndex={0}
          aria-label="来源证据列表"
        >
          {current?.sources.map((s) => (
            <li key={s.id}>
              <CompileSourceDetails source={s} display={sourceDisplays[s.id]} />
            </li>
          ))}
        </ol>
        <footer>
          <button type="button" onClick={closeDialog}>
            关闭
          </button>
        </footer>
      </dialog>
    </div>
  );
}
