import { useCallback, useEffect, useId, useMemo, useRef, useState, type ReactNode } from "react";
import * as api from "@/api";
import type { RequirementNode } from "@/api";
import { clearDispatchSnapshot, isMatchingDispatchReceipt, isValidSubmissionSnapshot, persistDispatchSnapshot, readDispatchRecovery, withDispatchLock, type SubmissionSnapshot } from "./dispatchRecovery";
import { dispatchObligationText, dispatchSourceLocation } from "./dispatchPresentation";
import { PublishedArtifactInputs } from "./PublishedArtifactInputs";
import { readPublishedInputDraft, savePublishedInputDraft, type PublishedInputDraft } from "./publishedInputDraft";
import { requiredSelections, validateSelectedInputs } from "./publishedInputPolicy";
import type { PublishedInputSelection } from "@/api/artifact-publication-contract";
import "./published-artifact-inputs.css";
import "./requirements-dispatch.css";

type Decision = { disposition: api.DispatchDisposition; reason: string };
type ReviewDraft = Record<string, Decision>;
type UnknownSubmission = { snapshot: SubmissionSnapshot; error: string };
type Receipt = { prepared: api.DispatchPrepared; storyIds: string[]; featureTitle: string };

const drafts = new Map<string, { sourceHash: string; review: ReviewDraft }>();
const receipts = new Map<string, Receipt>();
const savedDraftKey = (scope: string) => `nestcraft:forward-plan:${scope}`;
const latestDraftKey = (projectId: string) => `nestcraft:forward-plan-latest:${projectId}`;
export function latestForwardDraftScope(projectId: string) {
  try { return localStorage.getItem(latestDraftKey(projectId)); } catch { return null; }
}
function recoverReviewDraft(scope: string, sourceHash: string): ReviewDraft | null {
  try {
    const raw = localStorage.getItem(savedDraftKey(scope));
    if (!raw || raw.length > 1024 * 1024) return null;
    const saved = JSON.parse(raw);
    if (saved?.sourceHash !== sourceHash || !Array.isArray(saved.entries)) return null;
    return Object.fromEntries(saved.entries.flatMap((entry: unknown) => {
      if (!Array.isArray(entry) || typeof entry[0] !== "string" || typeof entry[1]?.reason !== "string") return [];
      const { disposition, reason } = entry[1];
      return (disposition === "" || Object.prototype.hasOwnProperty.call(dispositionLabels, disposition)) && reason.length <= 2000 ? [[entry[0], { disposition, reason }]] : [];
    }));
  } catch { return null; }
}

const dispositionLabels: Record<api.DispatchDisposition, string> = {
  execute: "本次执行", deferred: "延期", cancelled: "已取消", notReady: "未就绪",
};
const dispositionAppearance: Record<api.DispatchDisposition, string> = {
  execute: "run", deferred: "waiting", cancelled: "cancelled", notReady: "waiting",
};
const nonExecuting = new Set<api.DispatchDisposition>(["deferred", "cancelled", "notReady"]);
// Only a direct first response can prove a pre-write rejection. Recovered requests never regain that status.
const definitiveRejection = /\b(?:TRUSTED_MAIN_WINDOW_REQUIRED|DISPATCH_INPUT_INVALID|DISPATCH_BASELINE_CHANGED|DISPATCH_BASELINE_DIRTY|DISPATCH_GIT_UNAVAILABLE|DISPATCH_GIT_ROOT_REQUIRED|DISPATCH_GIT_ROOT_MISMATCH|DISPATCH_BASELINE_INVALID|DISPATCH_PLAN_SOURCE_SET_MISMATCH|DISPATCH_SOURCE_NOT_COMMITTED|DISPATCH_SOURCE_NOT_AT_BASELINE|SOURCE_MANIFEST_NOT_READY|SOURCE_MANIFEST_CHANGED|STORY_DISPOSITION_DUPLICATE|STORY_DENOMINATOR_MISMATCH|STORY_OUTSIDE_SELECTED_SCOPE|STORY_NOT_READY|EXECUTE_DISPOSITION_HAS_REASON|STORY_DISPOSITION_REQUIRES_REASON|STORY_DISPOSITION_INVALID|STORY_SOURCE_INVALID|STORY_OUTSIDE_FEATURE_OR_MISSING|NO_EXECUTABLE_STORY|OBLIGATION_OWNER_MISSING|VERIFICATION_METHOD_MISSING|VERIFICATION_METHOD_AMBIGUOUS|VERIFICATION_METHOD_REQUIRES_TYPED_REF|VERIFICATION_METHOD_REF_INVALID|DYNAMIC_VISUAL_METHOD_REQUIRED|DISPATCH_COVERAGE_INCOMPLETE|DISPATCH_STORY_ALREADY_ACTIVE|DISPATCH_TASK_SCOPE_MISMATCH)\b/;
const changedSourceRejection = /\b(?:DISPATCH_BASELINE_CHANGED|DISPATCH_BASELINE_DIRTY|DISPATCH_PLAN_SOURCE_SET_MISMATCH|DISPATCH_SOURCE_NOT_COMMITTED|DISPATCH_SOURCE_NOT_AT_BASELINE|SOURCE_MANIFEST_CHANGED)\b/;
// This exact guard runs before the batch transaction; it is safe only on the first prepare response.
const inputPreviewChanged = (message: string) => message === "DISPATCH_INPUT_PREVIEW_CHANGED";
const safeErrorLabels: Record<string, string> = {
  TRUSTED_MAIN_WINDOW_REQUIRED: "当前窗口没有准备工作包的权限，请返回主窗口。",
  DISPATCH_INPUT_INVALID: "派发信息不完整或格式无效。",
  DISPATCH_BASELINE_CHANGED: "Git 基线已变化。",
  DISPATCH_BASELINE_DIRTY: "Git 工作区有未提交变更。",
  DISPATCH_GIT_UNAVAILABLE: "无法核对 Git 基线。",
  DISPATCH_GIT_ROOT_REQUIRED: "项目目录不是有效的 Git 项目。",
  DISPATCH_GIT_ROOT_MISMATCH: "项目路径与 Git 基线不一致。",
  DISPATCH_BASELINE_INVALID: "Git 基线无效。",
  DISPATCH_SOURCE_NOT_COMMITTED: "有正式需求来源未包含在当前提交中。",
  DISPATCH_SOURCE_NOT_AT_BASELINE: "需求来源与当前 Git 基线不一致。",
  DISPATCH_PLAN_SOURCE_SET_MISMATCH: "正式需求原件未完整检出或不属于 Git 基线。",
  SOURCE_MANIFEST_CHANGED: "需求来源已变化，需要重新预检并审阅。",
  SOURCE_MANIFEST_NOT_READY: "权威需求来源尚未就绪。",
  STORY_DISPOSITION_DUPLICATE: "Story 处置重复。",
  STORY_DENOMINATOR_MISMATCH: "Story 处置清单不完整。",
  STORY_OUTSIDE_SELECTED_SCOPE: "执行项超出所选 Story 范围。",
  STORY_NOT_READY: "选择执行的 Story 尚未就绪。",
  EXECUTE_DISPOSITION_HAS_REASON: "执行项不能填写非执行依据。",
  STORY_DISPOSITION_REQUIRES_REASON: "未执行 Story 必须填写依据。",
  STORY_DISPOSITION_INVALID: "Story 处置值无效。",
  STORY_SOURCE_INVALID: "正式 Story 来源无效。",
  STORY_OUTSIDE_FEATURE_OR_MISSING: "Story 不在所选 Feature 中。",
  NO_EXECUTABLE_STORY: "没有可执行的 Story。",
  OBLIGATION_OWNER_MISSING: "验收义务缺少所属 Story。",
  VERIFICATION_METHOD_MISSING: "有必需验收义务缺少验证方法。",
  VERIFICATION_METHOD_AMBIGUOUS: "有验收义务存在多个验证方法。",
  VERIFICATION_METHOD_REQUIRES_TYPED_REF: "验证方法没有采用有效类型。",
  VERIFICATION_METHOD_REF_INVALID: "验证方法引用无效。",
  DYNAMIC_VISUAL_METHOD_REQUIRED: "滚动行为需要动态视觉验证方法。",
  DISPATCH_COVERAGE_INCOMPLETE: "验证义务映射不完整。",
  DISPATCH_STORY_ALREADY_ACTIVE: "此 Story 已有活动任务。",
  DISPATCH_TASK_SCOPE_MISMATCH: "任务范围与派发范围不一致。",
  DISPATCH_INPUT_PREVIEW_CHANGED: "发布输入已变化。本次未创建批次，请重新预检并选择准确修订。",
};
function safeRejection(error: string) {
  const code = /[A-Z][A-Z0-9_]+/.exec(error)?.[0];
  return code ? safeErrorLabels[code] ?? "宿主拒绝了此次准备请求。" : "宿主拒绝了此次准备请求。";
}

function scopeKey(projectId: string, featureId: string) { return `${projectId}\u0000${featureId}`; }
function draftKey(projectId: string, featureId: string, scopeStoryId?: string | null) { return `${scopeKey(projectId, featureId)}\u0000${scopeStoryId ?? "feature"}`; }
function errorText(error: unknown) { return error instanceof Error ? error.message : String(error); }
function utf8Length(value: string) { return new TextEncoder().encode(value).length; }
function requestId() {
  return globalThis.crypto?.randomUUID?.() ?? `dispatch-${Date.now()}-${Math.random().toString(36).slice(2)}`;
}

function initialDraft(manifest: api.DispatchManifest, scopeStoryId?: string | null): ReviewDraft {
  return Object.fromEntries(manifest.stories.flatMap(source => {
    const id = source.node?.entityId;
    if (!id) return [];
    return [[id, { disposition: id === scopeStoryId && source.node?.status === "已就绪" ? "execute" : "" as api.DispatchDisposition, reason: "" }]];
  }));
}

function isReady(source: api.DispatchRequirementSource) {
  return source.node?.status === "已就绪" || source.node?.status === "ready";
}

export function RequirementsDispatch(props: {
  project: api.Project; node: RequirementNode; feature: RequirementNode; onClose: () => void; onPrepared: (taskId: string) => void;
  newPlanFromTaskId?: string;
}) {
  return <ScopedRequirementsDispatch key={`${draftKey(props.project.id,props.feature.entityId,props.node.entityId)}\u0000${props.newPlanFromTaskId??"original"}`} {...props} />;
}

function ScopedRequirementsDispatch({ project, node, feature, newPlanFromTaskId, onClose, onPrepared }: Parameters<typeof RequirementsDispatch>[0]) {
  const scopeStoryId = node.kind === "story" || node.kind === "bug" ? node.entityId : null;
  // An uncertain write locks dispatch across all Feature scopes in this project.
  const key = project.id;
  const localDraftKey = draftKey(project.id, feature.entityId, scopeStoryId) + (newPlanFromTaskId ? `\u0000new-plan:${newPlanFromTaskId}` : "");
  const freshNewPlan = useRef(!!newPlanFromTaskId);
  const [pending, setPending] = useState<UnknownSubmission | null>(null);
  const [recoveryError, setRecoveryError] = useState<string | null>(null);
  const [preview, setPreview] = useState<api.DispatchPreview | null>(null);
  const [publishedDraft, setPublishedDraft] = useState<PublishedInputDraft>({ previewHash: "", selections: [], choices: {}, historical: {}, notes: "" });
  const [publishedDraftWarning, setPublishedDraftWarning] = useState<string | null>(null);
  const [loading, setLoading] = useState(true);
  const [loadError, setLoadError] = useState<string | null>(null);
  const [revision, setRevision] = useState(0);
  const [submitting, setSubmitting] = useState(false);
  const actionRunning = useRef(false);
  const scopeEpoch = useRef(0);
  const [receipt, setReceipt] = useState<Receipt | null>(null);
  const [knownError, setKnownError] = useState<string | null>(null);
  const [sourceChanged, setSourceChanged] = useState(false);
  const [activeStoryId, setActiveStoryId] = useState<string | null>(null);
  const [acknowledged, setAcknowledged] = useState(false);
  const [draftNotice, setDraftNotice] = useState("");
  const [draft, setDraft] = useState<ReviewDraft>({});

  useEffect(() => {
    const epoch = ++scopeEpoch.current;
    let alive = true;
    actionRunning.current = false; setSubmitting(false); setPreview(null); setPending(null); setReceipt(null);
    setLoading(true); setLoadError(null); setRecoveryError(null); setAcknowledged(false);
    void (async () => {
      const recovered = await readDispatchRecovery(project.id);
      if (!alive) return;
      if (recovered.kind !== "empty") {
        setReceipt(null);
        if (recovered.kind === "pending") setPending({ snapshot: recovered.snapshot, error: "已从本机恢复原请求。请勿创建新提交；核对仍使用原提交的范围和完整内容。" });
        else { setPending(null); setRecoveryError(recovered.error); }
        setLoading(false); return;
      }
      setPending(null);
      const fresh = freshNewPlan.current;
      setReceipt(fresh ? null : receipts.get(localDraftKey) ?? null);
      return api.executionRequirementsDispatchPreview(project.id, feature.entityId)
      .then(value => {
        if (!alive) return;
        setPreview(value);
        const saved = fresh ? { value: null, stale: false, error: null } : readPublishedInputDraft(localDraftKey, value.inputPreviewHash);
        setPublishedDraftWarning(saved.stale ? "预检输入指纹已变化。旧修订选择不自动沿用，请重新审阅候选并选择。" : saved.error);
        setPublishedDraft(saved.value ?? { previewHash: value.inputPreviewHash, selections: [], choices: {}, historical: {}, notes: "" });
        setDraft(() => {
          const sourceHash = value.manifest.manifestHash;
          const cached = drafts.get(localDraftKey);
          const saved = fresh ? initialDraft(value.manifest) :
            (cached?.sourceHash === sourceHash ? cached.review : recoverReviewDraft(localDraftKey, sourceHash)) ?? initialDraft(value.manifest, scopeStoryId);
          const next = Object.fromEntries(value.manifest.stories.flatMap(source => {
            const id = source.node?.entityId;
            if (!id) return [];
            const decision = saved[id] ?? { disposition: "" as api.DispatchDisposition, reason: "" };
            return [[id, decision.disposition === "execute" && (!isReady(source) || scopeStoryId && scopeStoryId !== id) ? { ...decision, disposition: "" as api.DispatchDisposition } : decision]];
          }));
          drafts.set(localDraftKey, { sourceHash, review: next });
          return next;
        });
        freshNewPlan.current = false;
      })
      .catch(error => { if (alive) setLoadError(errorText(error)); })
      .finally(() => { if (alive) setLoading(false); });
    })();
    return () => { alive = false; if (scopeEpoch.current === epoch) scopeEpoch.current++; };
  }, [project.id, feature.entityId, scopeStoryId, localDraftKey, key, revision]);

  const changeDraft = useCallback((storyId: string, value: Partial<Decision>) => {
    setDraft(previous => {
      const next = { ...previous, [storyId]: { ...(previous[storyId] ?? { disposition: "" as api.DispatchDisposition, reason: "" }), ...value } };
      if (preview) drafts.set(localDraftKey, { sourceHash: preview.manifest.manifestHash, review: next });
      return next;
    });
    setAcknowledged(false);
  }, [localDraftKey, preview]);

  const methods = useMemo(() => new Map((preview?.methods ?? []).map(item => [item.obligationId, item])), [preview]);
  const stories = preview?.manifest.stories ?? [];
  const selectedForExecution = stories.filter(item => item.node && draft[item.node.entityId]?.disposition === "execute");
  const executedStoryIds = selectedForExecution.flatMap(item => item.node ? [item.node.entityId] : []);
  // The new-plan preview can show declared input choices before Story scope is confirmed.
  // Validation and Prepare below still use only the explicitly selected execution scope.
  const inputPreviewStories = newPlanFromTaskId && executedStoryIds.length === 0
    ? [...new Set(preview?.requiredPublishedInputs?.map(input => input.successorStory) ?? [])] : executedStoryIds;
  const pendingLiveProducers = preview ? [...new Set(preview.requiredPublishedInputs
    .filter(input => input.liveInThisBatch
      && (newPlanFromTaskId ? inputPreviewStories.includes(input.successorStory) : executedStoryIds.includes(input.successorStory))
      && !selectedForExecution.some(item => item.node?.entityId === input.predecessorStory))
    .map(input => input.predecessorStory))] : [];
  const unresolvedMethods = preview?.manifest.obligations.filter(item => {
    const executes = selectedForExecution.some(story => story.node?.entityId === item.ownerStoryId);
    const method = methods.get(item.obligationId);
    return executes && (!method?.methodRef || method.blocker);
  }) ?? [];
  const executeForInputs = selectedForExecution.flatMap(item => item.node ? [item.node.entityId] : []);
  const inputIssue = preview ? validateSelectedInputs(preview, executeForInputs, publishedDraft.selections, project.id) : null;
  const crossFeatureIssue = preview && requiredSelections(preview, executeForInputs).some(input => input.producerFeature !== feature.entityId) && !publishedDraft.scopeAcknowledged ? "请确认跨特性仅导入所列文件，不扩大本次实现范围。" : null;
  const issues = useMemo(() => {
    if (!preview) return [];
    const result: string[] = [];
    if (preview.manifest.featureId !== feature.entityId) result.push("权威来源不属于当前执行特性。");
    const storyIds = stories.flatMap(source => source.node ? [source.node.entityId] : []);
    if (new Set(storyIds).size !== storyIds.length) result.push("权威清单的 Story 编号重复，不能准备工作包。");
    if (!preview.manifest.complete || !preview.manifest.ready) result.push(...(preview.manifest.blockingIssues.length ? preview.manifest.blockingIssues : ["权威需求来源尚未就绪。"]));
    if (!preview.baseline || preview.baselineBlocker) result.push(preview.baselineBlocker ?? "Git 基线不可用，不能准备工作包。");
    if (!stories.length || stories.some(item => !item.node || !draft[item.node.entityId]?.disposition)) result.push("请为权威清单中的每条 Story 选择处置。");
    if (scopeStoryId && (selectedForExecution.length !== 1 || selectedForExecution[0]?.node?.entityId !== scopeStoryId)) result.push(`${scopeStoryId} 必须是本次唯一执行项。`);
    if (!scopeStoryId && selectedForExecution.length === 0) result.push("至少选择一条已就绪 Story 本次执行。");
    for (const source of stories) {
      const id = source.node?.entityId;
      if (!id) continue;
      const decision = draft[id];
      if (decision?.disposition === "execute" && !isReady(source)) result.push(`${id} 尚未就绪，不能加入本次执行。`);
      if (decision && nonExecuting.has(decision.disposition)) {
        const reason = decision.reason.trim();
        if (!reason || utf8Length(reason) > 2000 || /[\u0000-\u001f\u007f-\u009f]/.test(decision.reason)) result.push(`${id} 的未执行依据必填，最多 2000 字节且不能包含控制字符。`);
      }
    }
    if (unresolvedMethods.length) result.push(`${unresolvedMethods.length} 条本次必需义务缺少唯一有效验证方法。`);
    if (inputIssue) result.push(inputIssue);
    if (crossFeatureIssue) result.push(crossFeatureIssue);
    return [...new Set(result)];
  }, [preview, stories, draft, scopeStoryId, selectedForExecution, unresolvedMethods, publishedDraft, inputIssue, crossFeatureIssue]);
  const displayIssues = issues.filter(issue => issue !== inputIssue && issue !== crossFeatureIssue);

  const refresh = () => { setAcknowledged(false); setKnownError(null); setSourceChanged(false); setRevision(value => value + 1); };
  const showActiveTask = async () => {
    if (!activeStoryId || actionRunning.current) return;
    actionRunning.current = true; setSubmitting(true);
    try {
      const list = await api.executionTaskList(project.id);
      const tasks = list.filter(task => task.projectId === project.id && task.featureId === feature.entityId && task.storyId === activeStoryId
        && (task.activeKeyHeld || !["succeeded", "cancelled", "failed"].includes(task.status)));
      if (tasks.length === 1) onPrepared(tasks[0].id);
      else setKnownError("未能唯一定位这个 Story 的活动任务，请到任务页核对账本。");
    } catch { setKnownError("暂时无法读取活动任务，请重新读取后核对。"); }
    finally { actionRunning.current = false; setSubmitting(false); }
  };
  const submit = async (snapshot: SubmissionSnapshot) => {
    const epoch = scopeEpoch.current;
    const current = () => epoch === scopeEpoch.current;
    if (actionRunning.current) return;
    actionRunning.current = true;
    setSubmitting(true); setKnownError(null);
    try {
      await withDispatchLock(key, async () => {
        await persistDispatchSnapshot(snapshot);
        if (current()) setPending({ snapshot, error: "正在等候原提交结果。" });
        try {
          const prepared = await api.executionRequirementsDispatchPrepare(snapshot.input);
          if (!current()) return;
          if (!isMatchingDispatchReceipt(prepared, snapshot)) {
            setPending({ snapshot, error: "宿主回执与原提交范围不一致，无法确认本次结果；继续保留原请求，请核对原提交。" });
            return;
          }
          await clearDispatchSnapshot(snapshot);
          if (!current()) return;
          setPending(null);
          const value = { prepared, storyIds: snapshot.stories, featureTitle: snapshot.featureTitle };
          receipts.set(newPlanFromTaskId ? localDraftKey : draftKey(snapshot.input.projectId, snapshot.input.featureId, snapshot.input.scopeStoryId), value);
          setReceipt(value);
        } catch (error) {
          if (!current()) return;
          const message = errorText(error);
          if (inputPreviewChanged(message) || snapshot.version !== 2 && definitiveRejection.test(message)) {
            await clearDispatchSnapshot(snapshot);
            setPending(null);
            setKnownError(safeRejection(message));
            if (message.includes("DISPATCH_STORY_ALREADY_ACTIVE")) setActiveStoryId(/STORY-[0-9]+/.exec(message)?.[0] ?? null);
            setAcknowledged(false);
            if (changedSourceRejection.test(message) || inputPreviewChanged(message)) setSourceChanged(true);
            else setRevision(value => value + 1);
          } else setPending({ snapshot, error: snapshot.version === 2
            ? "未获得可证明未写入的明确结果。v2 原请求保持锁定；后续只允许查询完全相同的原请求。"
            : "未收到可确认的提交回执。请勿创建新提交；核对时仅查询同一原请求。" });
        }
      });
    } catch {
      // A persistence or another-window lock failure must never send a fresh request or discard an existing one.
      const recovered = await readDispatchRecovery(key);
      if (!current()) return;
      if (recovered.kind === "pending") {
        setPending({ snapshot: recovered.snapshot, error: "本机已保留原请求。此项目可能正在处理原提交，请稍后核对。" });
      } else {
        setPending(null);
        setRecoveryError(recovered.kind === "blocked" ? recovered.error : "无法在本机保存原请求，本次未发送。请重试读取后重新审阅。");
      }
    } finally { if (current()) { actionRunning.current = false; setSubmitting(false); } }
  };

  const prepare = () => {
    if (!preview || loading || submitting || pending || recoveryError || sourceChanged || issues.length || !acknowledged) return;
    const submittedStories = stories.flatMap(source => {
      const id = source.node?.entityId, decision = id ? draft[id] : null;
      if (!id || !decision) return [];
      return [{ storyId: id, disposition: decision.disposition, ...(decision.disposition === "execute" ? {} : { reason: decision.reason.trim() }) }];
    });
    const hasPublishedInputs = publishedDraft.selections.length > 0;
    const snapshot: SubmissionSnapshot = {
      ...(hasPublishedInputs ? { version: 2 as const } : {}),
      featureTitle: feature.title,
      stories: selectedForExecution.flatMap(item => item.node ? [item.node.entityId] : []),
      input: {
        projectId: project.id, featureId: feature.entityId, expectedSourceHash: preview.manifest.manifestHash,
        expectedBaseline: preview.baseline!, requestId: requestId(), scopeStoryId, stories: submittedStories,
        ...(publishedDraft.selections.length ? { publishedInputs: publishedDraft.selections, expectedInputPreviewHash: preview.inputPreviewHash } : {}),
      },
      ...(hasPublishedInputs ? { publishedInputNotes: publishedDraft.notes } : {}),
    };
    const saveError = savePublishedInputDraft(localDraftKey, publishedDraft);
    if (saveError) { setKnownError(saveError); return; }
    void submit(snapshot);
  };

  const resolveUnknown = () => {
    const value = pending, epoch = scopeEpoch.current;
    if (!value || actionRunning.current) return;
    const current = () => epoch === scopeEpoch.current;
    actionRunning.current = true; setSubmitting(true);
    void withDispatchLock(key, async () => {
      const original = await readDispatchRecovery(key);
      if (!current()) return;
      if (original.kind !== "pending" || JSON.stringify(original.snapshot) !== JSON.stringify(value.snapshot)
        || !isValidSubmissionSnapshot(original.snapshot, key)) throw new Error("原提交记录无法核对。");
      setPending({...value,error:"只读查询原派发记录中；明确原事实前不会解锁或重新准备。"});
      const result = await api.executionRequirementsDispatchLookup(original.snapshot.input);
      if (!current()) return;
      if (result.state === "notFound") throw new Error("查询暂未找到原记录；回执可能迟到，继续保留原请求锁。");
      if (result.state !== "recorded" || !isMatchingDispatchReceipt(result.prepared,original.snapshot))
        throw new Error("原回执与请求、范围或持久输入不一致，继续保留原请求锁。");
      await clearDispatchSnapshot(original.snapshot);
      const receiptValue={prepared:result.prepared,storyIds:original.snapshot.stories,featureTitle:original.snapshot.featureTitle};
      receipts.set(newPlanFromTaskId ? localDraftKey : draftKey(original.snapshot.input.projectId,original.snapshot.input.featureId,original.snapshot.input.scopeStoryId),receiptValue);
      if (current()) {setPending(null);setReceipt(receiptValue)}
    }).catch(error=>{if(current())setPending({...value,error:errorText(error)+" 原请求已保留；不创建新请求。"})})
      .finally(()=>{if(current()){actionRunning.current=false;setSubmitting(false)}});
  };

  const saveDraft = () => {
    if (!preview) return;
    try {
      const raw = JSON.stringify({ sourceHash: preview.manifest.manifestHash, entries: Object.entries(draft) });
      if (raw.length > 1024 * 1024) throw new Error("草稿过大");
      localStorage.setItem(savedDraftKey(localDraftKey), raw);
      if (!newPlanFromTaskId) localStorage.setItem(latestDraftKey(project.id), node.entityId);
      setDraftNotice("草稿已保存，可在同一需求范围继续编辑。");
    } catch { setDraftNotice("草稿保存失败，当前编辑仍保留。"); }
  };
  const close = () => { if (!submitting) onClose(); };
  const scopeLabel = scopeStoryId ? `${node.entityId} · ${node.title}` : `${feature.entityId} · ${feature.title}`;
  const unknown = pending;
  const canPrepare = !loading && !submitting && !recoveryError && !pending && !!preview && issues.length === 0 && acknowledged;

  return <DispatchDialog close={close} busy={submitting} footer={sourceChanged && !unknown && !receipt ? <>
    <button type="button" className="btn" onClick={close} disabled={submitting}>关闭</button>
    <button type="button" className="btn primary" onClick={refresh} disabled={submitting}>重新预检</button>
  </> : <>
    {!receipt && !unknown && !loading && !recoveryError && <span className="muted rd-count">本次执行 {selectedForExecution.length} / {stories.length} 条{issues.length ? " · 有待处理事项" : ""}</span>}
    {preview && !receipt && !unknown && !sourceChanged && !recoveryError && <button type="button" className="btn" onClick={saveDraft} disabled={submitting}>保存草稿</button>}
    {!receipt && !unknown && <button type="button" className="btn" onClick={refresh} disabled={submitting}>{recoveryError ? "重试读取" : "重新预检"}</button>}
    {!receipt && !unknown && !recoveryError && activeStoryId && <button type="button" className="btn" onClick={() => void showActiveTask()} disabled={submitting}>查看现有任务</button>}
    {unknown && !receipt ? <button type="button" className="btn primary" onClick={resolveUnknown} disabled={submitting}>{submitting ? "核对中…" : "核对原提交"}</button> : null}
    {!receipt && <button type="button" className="btn" onClick={close} disabled={submitting}>{unknown ? "暂时关闭" : "关闭"}</button>}
    {!unknown && !receipt && !loading && !recoveryError && <button type="button" className="btn primary" onClick={prepare} disabled={!canPrepare}>{submitting ? "准备中…" : "准备工作包"}</button>}
    {receipt && <button type="button" className="btn primary" onClick={() => onPrepared(receipt.prepared.batch.tasks.find(task => receipt.storyIds.includes(task.storyId))?.id ?? receipt.prepared.batch.tasks[0].id)}>前往任务页</button>}
    {receipt && <button type="button" className="btn" onClick={close} disabled={submitting}>关闭</button>}
  </>}>
    <div className={`requirements-dispatch${submitting ? " is-busy" : ""}`} aria-busy={submitting || undefined}>
      {draftNotice && <p className="rd-note" role="status">{draftNotice}</p>}
      {loading ? <div className="rd-message" role="status">正在读取权威来源与 Git 基线…</div> : null}
      {recoveryError && <div className="rd-message error" role="alert"><strong>无法核对本机的派发记录</strong><span>{recoveryError}</span></div>}
      {loadError && !unknown && <div className="rd-message error" role="alert"><strong>读取编排预检失败</strong><span>{loadError}</span><span>尚未提交工作包准备请求。</span></div>}
      {loadError && !unknown && <button type="button" className="btn" onClick={refresh}>重试读取</button>}

      {unknown && !receipt && <section className="rd-message warning" role="alert">
        <strong>提交结果未知，已锁定原请求</strong>
        <span>{unknown.error}</span>
        <span>{unknown.snapshot.version === 2 ? "不要另开派发。v2 未知结果只允许查询完全相同的原请求；查询未确认原持久事实时继续锁定，绝不重调 Prepare。" : "不要另开一次派发。使用原请求和完整 Story 处置核对原事实。"}</span>
        <span>原派发范围：{unknown.snapshot.input.featureId} · {unknown.snapshot.stories.join("、")}</span>
        <code>{unknown.snapshot.input.requestId}</code>
        <details><summary>展开原请求、处置与修订选择</summary><pre className="rd-cons-json" tabIndex={0}>{JSON.stringify(unknown.snapshot, null, 2)}</pre></details>
      </section>}

      {sourceChanged && !unknown && !receipt && <div className="rd-message warning" role="alert">{knownError ?? "需求来源或 Git 基线已改变。本次未准备批次，请重新预检并核对新版本。"}</div>}
      {knownError && !sourceChanged && !unknown && <div className="rd-message warning" role="alert"><strong>本次请求被宿主明确拒绝</strong><span>{knownError}</span><span>请按最新预检结果处理后重新审阅。</span></div>}

      {receipt && <ReceiptView receipt={receipt} />}

      {!loading && !loadError && !recoveryError && !sourceChanged && !unknown && !receipt && preview && <>
        <div><div className="rd-context">{project.name} / {feature.entityId}</div><h3 className="rd-scope">{scopeLabel}</h3></div>
        <section className="rd-plan">
          <h3>执行计划</h3>
          <ol>
            <li>预检范围、来源与验收义务</li>
            <li>选择 Story，核对依赖和验证方法，准备工作包</li>
            <li>确认工作包并冻结执行计划</li>
            <li>完成授权后启动</li>
          </ol>
        </section>
        <p className="rd-note">准备只保存批次、任务和待确认工作包。工作包确认、计划冻结、授权和启动须在任务页分别进行。</p>
        <div className="rd-facts">
          <div><span>权威来源指纹</span><code>{preview.manifest.manifestHash}</code></div>
          <div><span>Git 基线</span><code>{preview.baseline ?? "未核对"}</code></div>
        </div>
        {(preview.baselineBlocker || preview.manifest.blockingIssues.length > 0 || !preview.manifest.complete || !preview.manifest.ready) && <div className="rd-message error" role="alert">
          <strong>预检阻断</strong>{preview.baselineBlocker && <span>{preview.baselineBlocker}</span>}{preview.manifest.blockingIssues.map((item, index) => <span key={`${item}-${index}`}>{item}</span>)}
          {!preview.manifest.complete && <span>权威需求来源不完整。</span>}{!preview.manifest.ready && <span>当前 Feature 尚未满足可信派发条件。</span>}
        </div>}

        {publishedDraftWarning&&<div className="rd-message warning" role="status">{publishedDraftWarning}</div>}

        <div className="rd-heading"><h3>逐条核对 Story</h3><span>全集 {stories.length} 条 · 未执行也须留依据</span></div>
        {stories.map((source, index) => {
          const id = source.node?.entityId ?? `invalid-${index}`;
          const decision = draft[id] ?? { disposition: "" as api.DispatchDisposition, reason: "" };
          const ready = isReady(source);
          const outsideScope = !!scopeStoryId && scopeStoryId !== id;
          const dispositionDisabled = !source.node || submitting;
          return <section className="rd-story" key={`${source.relativeUri}-${id}`} aria-label={`${id} ${source.node?.title ?? "无效 Story 来源"}`}>
            <header><span className="muted">{id}</span><strong>{source.node?.title ?? "Story 来源无效"}</strong><span className={`rd-status ${ready ? "ready" : "waiting"}`}>{source.node?.status ?? source.error ?? "未登记"}</span><span className={`rd-status ${dispositionAppearance[decision.disposition] ?? ""}`}>{dispositionLabels[decision.disposition] ?? "未选择"}</span></header>
            <label><span>本次处置</span><select aria-label={`${id} 本次处置`} value={decision.disposition} disabled={dispositionDisabled} onChange={event => changeDraft(id, { disposition: event.target.value as api.DispatchDisposition })}>
              <option value="">请选择</option>
              {Object.entries(dispositionLabels).map(([value, label]) => <option key={value} value={value} disabled={value === "execute" && (!ready || outsideScope)}>{label}</option>)}
            </select></label>
            {outsideScope && <span className="rd-hint">不在所选 Story 的执行范围内。</span>}
            {!ready && !outsideScope && <span className="rd-hint">需求状态尚未就绪。</span>}
            {nonExecuting.has(decision.disposition) && <label className="rd-reason"><span>处置依据</span><input type="text" aria-label={`${id} 处置依据`} maxLength={2000} value={decision.reason} disabled={submitting} placeholder="填写依据，例如延期原因或批准记录编号" onChange={event => changeDraft(id, { reason: event.target.value })} /></label>}
            {source.error && <span className="rd-hint error">{source.error}</span>}
            {source.issues.map((item, issueIndex) => <span className="rd-hint error" key={`${item}-${issueIndex}`}>{item}</span>)}
          </section>;
        })}
        <div className="rd-heading"><h3>验收标准与设计场景</h3><span>从正式来源只读编译 · {preview.manifest.obligations.length} 条</span></div>
        <div className="rd-obligations" tabIndex={0} aria-label="验收标准与设计场景">
          {preview.manifest.obligations.map(item => {
            const executes = selectedForExecution.some(source => source.node?.entityId === item.ownerStoryId);
            const method = methods.get(item.obligationId);
            return <article className="rd-obligation" key={`${item.obligationId}-${item.itemHash}`}>
              <header><strong>{item.obligationId}</strong><span>{item.ownerStoryId}</span><b className={executes ? "required" : "not-applicable"}>{executes ? "本次必需" : draft[item.ownerStoryId]?.disposition ? "本次不适用" : "待选处置"}</b></header>
              <span>{dispatchObligationText(item, preview.manifest)}</span>
              <details className="rd-source">
                <summary aria-label={`完整来源与原文 ${item.obligationId}`}><code className={executes && (!method?.methodRef || method.blocker) ? "method-error" : ""}>{method?.blocker ? `缺少有效方法：${method.blocker}` : method?.methodRef ?? "未登记唯一验证方法"} · {dispatchSourceLocation(item, preview.manifest)}</code></summary>
                <div className="rd-source-content"><span className="muted">完整来源</span><code>{item.sourceUri}#L{item.line}</code><span className="muted">原文</span><pre>{item.text}</pre></div>
              </details>
            </article>;
          })}
          {!preview.manifest.obligations.length && <p className="rd-hint">正式来源没有可展示的验收义务；该情况会由宿主 completeness 检查决定是否阻断。</p>}
        </div>
        {displayIssues.length > 0 && <div className="rd-message warning" role="alert">{displayIssues.join(" ")}</div>}
        <label className="rd-review"><input type="checkbox" checked={acknowledged} disabled={issues.length > 0 || submitting} onChange={event => setAcknowledged(event.target.checked)} /><span>我已核对本次执行范围、未执行依据和当前来源版本。</span></label>
        {/* UI-CR111-FEAT019-CONS-v2.2: the published-input block is the last block of the dispatch preflight body,
            matching the effective design where #cons-inputs is appended after the Story review and the AC section. */}
        <PublishedArtifactInputs projectId={project.id} preview={preview} executeStories={inputPreviewStories} draft={publishedDraft} locked={submitting || !!pending || !!receipt} newPlan={!!newPlanFromTaskId} pendingLiveProducers={pendingLiveProducers} onChange={value => { if (value.selections !== publishedDraft.selections) setAcknowledged(false); setPublishedDraft(value); setPublishedDraftWarning(savePublishedInputDraft(localDraftKey, value)); }} />
      </>}
    </div>
  </DispatchDialog>;
}

function DispatchDialog({ close, busy, children, footer }: { close: () => void; busy: boolean; children: ReactNode; footer: ReactNode }) {
  const ref = useRef<HTMLDialogElement>(null), heading = useRef<HTMLHeadingElement>(null);
  const id = useId();
  useEffect(() => {
    const previous = document.activeElement;
    ref.current?.showModal(); heading.current?.focus({ preventScroll: true });
    return () => { ref.current?.close(); if (previous instanceof HTMLElement && previous.isConnected) previous.focus({ preventScroll: true }); };
  }, []);
  return <dialog ref={ref} className="rd-dialog" aria-labelledby={id} data-ui-version="UI-CR133-v1" onCancel={event => { event.preventDefault(); if (!busy) close(); }} onClick={event => {
    if (busy || event.target !== event.currentTarget) return;
    const bounds = event.currentTarget.getBoundingClientRect();
    if (event.clientX < bounds.left || event.clientX > bounds.right || event.clientY < bounds.top || event.clientY > bounds.bottom) close();
  }}>
    <div className="rd-shell"><header className="rd-head"><h2 ref={heading} tabIndex={-1} id={id}>正向编排</h2><button type="button" className="rd-close" aria-label="关闭" disabled={busy} onClick={close}>×</button></header>
      <div className="rd-main" tabIndex={0}>{children}</div><footer className="rd-footer" aria-busy={busy || undefined}>{footer}</footer>
    </div>
  </dialog>;
}

function ReceiptView({ receipt }: { receipt: Receipt }) {
  const { prepared, storyIds, featureTitle } = receipt;
  const confirmed = prepared.package.state === "confirmed";
  return <section className="rd-receipt" aria-labelledby="rd-receipt-title">
    <h3 id="rd-receipt-title">{confirmed ? "原批次已保存，工作包已确认" : "批次已准备，工作包待确认"}</h3>
    <p className="rd-note">{confirmed ? "核对只返回已保存事实，没有重新冻结计划、授权或启动。" : "这一步没有确认工作包、冻结计划、授予权限或启动执行。"}</p>
    <dl>
      <dt>派发批次</dt><dd><code>{prepared.batch.id}</code></dd>
      <dt>待确认工作包</dt><dd><code>{prepared.package.id} / r{prepared.package.revision}</code></dd>
      <dt>本次任务</dt><dd>{storyIds.join("、")}</dd>
      <dt>执行特性</dt><dd>{prepared.package.featureId} · {featureTitle}</dd>
      <dt>义务映射</dt><dd>{prepared.package.coverage.mapped} / {prepared.package.coverage.required} 条已映射</dd>
      {prepared.publishedInputBinding&&<><dt>持久发布绑定</dt><dd><details><summary>展开原请求、来源、基线和完整选择</summary><pre className="rd-cons-json" tabIndex={0}>{JSON.stringify(prepared.publishedInputBinding,null,2)}</pre></details></dd></>}
      <dt>下一步</dt><dd>前往任务页选择本次返回的任务，查看工作包并单独确认。</dd>
    </dl>
  </section>;
}
