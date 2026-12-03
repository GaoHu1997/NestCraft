import { useEffect, useId, useRef, useState, type ReactNode } from "react";
import * as api from "@/api";
import "./task-execution.css";
import { TaskVerification } from "./TaskVerification";
import { TaskEvidencePhase } from "./TaskEvidencePhase";
import { ArtifactPublications } from "./ArtifactPublications";
import { PublishedArtifactInputsStatus } from "./PublishedArtifactInputsStatus";

type ProcessMessage = { role: "assistant" | "tool_use" | "tool_result"; content: string; createdAt: number; truncated: boolean };
type TaskProcess = { attempts: { id: string; ordinal: number; status: string; startedAt: number }[]; attemptId: string | null; messages: ProcessMessage[]; limited: boolean; archiveUnavailable?: boolean; incomplete?: boolean };

function TaskProcessHistory({ projectId, taskId, currentAttempt, active }: { projectId: string; taskId: string; currentAttempt?: string | null; active: boolean }) {
  const [open, setOpen] = useState(false);
  const [attempt, setAttempt] = useState<string | null>(null);
  const [process, setProcess] = useState<TaskProcess | null>(null);
  const [error, setError] = useState(false);
  const [retry, setRetry] = useState(0);
  useEffect(() => {
    if (!open || !active) return;
    let cancelled = false;
    let timer: number | undefined;
    setProcess(null);
    setError(false);
    async function load() {
      try {
        const result = await api.invoke<TaskProcess>("execution_worker_process", { projectId, taskId, attemptId: attempt });
        if (cancelled) return;
        setProcess(result);
        setError(false);
        if (result.attempts.some(row => row.id === result.attemptId && ["claimed", "running"].includes(row.status))) timer = window.setTimeout(load, 2000);
      } catch { if (!cancelled) setError(true); }
    }
    void load();
    return () => { cancelled = true; window.clearTimeout(timer); };
  }, [projectId, taskId, attempt, currentAttempt, open, active, retry]);
  return <details className="te-panel" onToggle={event => setOpen(event.currentTarget.open)}>
    <summary>AI 执行过程</summary>
    {error ? <Notice kind="fail">无法读取本次过程。 <Button onClick={() => setRetry(value => value + 1)}>重试</Button></Notice>
      : !process ? open && <p role="status">正在读取 AI 执行过程…</p>
      : !process.attempts.length ? <p className="small muted">尚未生成执行尝试。</p> : <>
        <label>执行尝试 <select aria-label="执行尝试" value={process.attemptId ?? ""} onChange={event => setAttempt(event.target.value)}>
          {process.attempts.map(row => <option key={row.id} value={row.id}>尝试 {row.ordinal + 1} · {new Date(row.startedAt).toLocaleString()}</option>)}
        </select></label>
        {process.archiveUnavailable ? <p className="small muted">本次过程归档缺失或校验未通过。执行状态见事件时间线。</p>
          : !process.messages.length ? <p className="small muted">本次尝试尚无已采集的会话内容。执行状态见事件时间线。</p>
          : <ol className="te-process-messages" tabIndex={0} aria-label="AI 会话过程">{process.messages.map((message, index) => <li key={`${message.createdAt}:${index}`}>
            <strong>{message.role === "assistant" ? "AI 输出" : message.role === "tool_use" ? "工具调用" : "工具结果"}</strong>
            <p>{message.content}{message.truncated ? "…（已截断）" : ""}</p>
          </li>)}</ol>}
        {process.incomplete && <p className="small muted">归档输出不完整，仅显示可读取的记录。</p>}
        {process.limited && <p className="small muted">显示最近 100 条过程记录。</p>}
      </>}
  </details>;
}

type DialogKind = "review" | "choose" | "authorize" | "stop" | "inspect";
type Snapshot = { version: number; worker: api.ExecutionWorkerStatus; plan: api.TaskPlanCheck | null; planError: string; events: api.ExecutionEvent[]; approvals: api.ApprovalView[]; historyError: boolean };
type PackageState = { value: api.ExecutionPackagePreview | null; loading: boolean; error: string };

const authorizationLabel = { missing: "尚未授权", valid: "有效", expired: "已过期", revoked: "已撤回", unverified: "授权来源未核验" };
const runningReceipt = new Set(["launching", "spawning", "running"]);
const startRequests = new Map<string, "pending" | "accepted" | "unknown">();
const knownStartRejections = /^(TASK_NOT_QUEUED|TASK_STOP_PENDING|PLAN_MISSING|PLAN_BLOCKED|START_PLAN_CHANGED|TRUSTED_TASK_AUTHORIZATION_REQUIRED|WORKER_CONFLICT|RUNTIME_NOT_FROZEN|RUNTIME_CHANGED|BASELINE_DIRTY|PLAN_SOURCE_CHANGED|MANAGED_PLAN_CHANGED|EXECUTION_HOST_UNAVAILABLE|CLI_NOT_REGISTERED|SOURCE_CHANGED_DURING_READ|SOURCE_CONTEXT_TOO_LARGE|CONFIRMED_PACKAGE_MISSING|TASK_PACKAGE_MISSING|TASK_PACKAGE_AMBIGUOUS|PACKAGE_COVERAGE_INCOMPLETE)\b/;

function Button({ children, onClick, variant = "", disabled = false, pending }: { children: ReactNode; onClick: () => void; variant?: string; disabled?: boolean; pending?: boolean }) {
  return <button type="button" className={`te-button ${variant}`} disabled={disabled} aria-busy={pending || undefined} onClick={onClick}>{children}</button>;
}

function Badge({ children, kind = "queued" }: { children: ReactNode; kind?: string }) {
  return <span className={`task-badge ${kind}`}>{children}</span>;
}

function Fact({ label, children }: { label: string; children: ReactNode }) {
  return <div className="task-cell"><span className="small muted">{label}</span><b>{children ?? "—"}</b></div>;
}

function Notice({ children, kind = "info" }: { children: ReactNode; kind?: "info" | "warn" | "fail" }) {
  return <div className={`task-callout ${kind}`} role={kind === "fail" ? "alert" : undefined}>{children}</div>;
}

function ExecutionDialog({ title, subtitle, children, footer, busy, close }: { title: string; subtitle: string; children: ReactNode; footer: ReactNode; busy: boolean; close: () => void }) {
  const dialog = useRef<HTMLDialogElement>(null);
  const heading = useRef<HTMLHeadingElement>(null);
  const id = useId();
  useEffect(() => {
    const previous = document.activeElement;
    const el = dialog.current;
    el?.showModal();
    heading.current?.focus({ preventScroll: true });
    return () => {
      el?.close();
      if (previous instanceof HTMLElement && previous.isConnected && !previous.matches(":disabled")) previous.focus({ preventScroll: true });
      else document.querySelector<HTMLElement>(".task-detail-pane:focus-within, .task-detail-pane:not([hidden])")?.focus({ preventScroll: true });
    };
  }, []);
  return <dialog ref={dialog} className="te-dialog" aria-labelledby={id} onCancel={e => { e.preventDefault(); if (!busy) close(); }}>
    <div className="te-dialog-shell">
      <header className="te-dialog-head"><div><h2 ref={heading} id={id} tabIndex={-1}>{title}</h2><p className="muted">{subtitle}</p></div>
        <button type="button" className="te-button" aria-label="关闭" disabled={busy} onClick={close}>×</button></header>
      <div className="te-dialog-main" tabIndex={0}>{children}</div>
      <footer className="te-dialog-foot te-actions">{footer}</footer>
    </div>
  </dialog>;
}

function PackageReview({ data, reload }: { data: PackageState; reload: (revision?: number) => void }) {
  const preview = data.value;
  if (!preview) return data.error ? <><Notice kind="fail">{data.error}</Notice><Button onClick={() => reload()}>重试</Button></> : <p role="status">正在读取工作包…</p>;
  const old = preview.displayedRevision !== preview.currentRevision;
  const required = preview.obligations.filter(o => o.applicability === "required");
  return <>
    <div className="te-review-tabs"><span className="muted">工作包版本</span>
      {preview.historyRevisions.map(rev => <button type="button" key={rev} className="te-button" onClick={() => reload(rev)} disabled={data.loading} aria-pressed={rev === preview.displayedRevision}>{rev === preview.currentRevision ? "当前" : "历史"} r{rev}</button>)}
    </div>
    {data.loading && <p role="status">正在读取工作包…</p>}
    {data.error && <Notice kind="fail">{data.error}</Notice>}
    {preview.packageId && <div className="task-detail-grid">
      <Fact label="范围">{preview.featureId} · 1 个特性</Fact><Fact label="工作包">{preview.packageId} / r{preview.packageRevision}</Fact>
      <Fact label="冻结源版本">{preview.sourceManifestHash}</Fact><Fact label="必需义务">{required.filter(o => o.methodRef && o.text).length} / {required.length} 已登记</Fact>
    </div>}
    {old && <Notice kind="warn">历史版本只读，不能确认或用于冻结计划。</Notice>}
    {preview.blockers.length > 0 && <Notice kind="fail"><ul>{preview.blockers.map(b => <li key={b}>{b}</li>)}</ul></Notice>}
    {preview.packageState === "confirmed" && !old && <Notice>当前工作包已确认 · 修订 r{preview.displayedRevision}。</Notice>}
    {preview.packageId && <>
      <section className="te-panel"><header className="te-section-head"><h3>Story 范围与处置</h3><Badge>{preview.stories.length} 个 Story</Badge></header>
        <ul className="te-stories">{preview.stories.map(s => <li key={s.storyId}><b>{s.storyId}</b> · {({ execute: "本次执行", deferred: "等待依赖", cancelled: "不纳入", notReady: "未就绪" } as Record<string, string>)[s.disposition] ?? s.disposition}{s.reasonRef && ` · ${s.reasonRef}`}
          {s.sourceText && <details><summary>查看需求正文</summary><span className="small muted">{s.sourceUri} · {s.sourceHash}</span><pre>{s.sourceText}</pre></details>}
        </li>)}</ul>
      </section>
      <section className="te-panel"><header className="te-section-head"><h3>全部义务</h3><span className="small muted">{preview.obligations.length} 条</span></header>
        <div className="te-obligations" tabIndex={0} aria-label="全部义务列表">{preview.obligations.map(o => {
          const applicable = o.applicability === "required";
          const blocked = applicable && (!o.text || !o.methodRef || preview.blockers.some(b => b.endsWith(`：${o.obligationId}`)));
          return <div className="te-obligation" key={o.obligationId}><strong>{o.obligationId} · {o.text ?? "源正文不可核验"}</strong><Badge kind={blocked ? "fail" : applicable ? "ok" : "queued"}>{blocked ? "阻断" : applicable ? "已登记" : "不适用"}</Badge>
            <span className="small muted">{o.ownerStoryId} · {({ ac: "验收", scenario: "场景", design: "设计" } as Record<string, string>)[o.kind] ?? o.kind} · {o.sourceLocator} · {applicable ? o.methodRef ?? "缺验证方法" : o.applicabilityBasisRef ?? "缺不适用依据"}</span>
          </div>;
        })}</div>
      </section>
    </>}
    <Notice>本次确认仅认当前工作包和义务范围。冻结运行参数和批准启动使用独立步骤。</Notice>
  </>;
}

function presentReason(error: unknown) { return error instanceof Error ? error.message : String(error); }

export function TaskExecutionDetail({ projectId, task: initialTask, active, onTask, onRequirements, onNewInputPlan, statusLabel, describeEvent }: {
  projectId: string; task: api.ExecutionTask; active: boolean; onTask: (task: api.ExecutionTask, phase: string) => void; onRequirements: () => void;
  onNewInputPlan?: (task: api.ExecutionTask, isCurrent: () => boolean) => Promise<void>;
  statusLabel: (phase: string) => { label: string; cls: string }; describeEvent: (event: api.ExecutionEvent) => string;
}) {
  const taskId = initialTask.id;
  const scope = JSON.stringify([projectId, taskId]);
  const [snapshot, setSnapshot] = useState<Snapshot | null>(null);
  const [statusError, setStatusError] = useState("");
  const [refreshKey, refresh] = useState(0);
  const [dialog, setDialog] = useState<DialogKind | null>(null);
  const [pkg, setPackage] = useState<PackageState>({ value: null, loading: true, error: "" });
  const [currentPackage, setCurrentPackage] = useState<api.ExecutionPackagePreview | null>(null);
  const [catalog, setCatalog] = useState<api.ModelCandidate[] | null>(null);
  const [catalogError, setCatalogError] = useState("");
  const [provider, setProvider] = useState("");
  const [model, setModel] = useState("");
  const [effort, setEffort] = useState("");
  const [checked, setChecked] = useState(false);
  const [planForConsent, setPlanForConsent] = useState<string | null>(null);
  const [receiptForStop, setReceiptForStop] = useState<string | null>(null);
  const [pending, setPending] = useState<string | null>(null);
  const [actionError, setActionError] = useState("");
  const actionRunning = useRef(false);
  const actionEpoch = useRef(0);
  const packageRequest = useRef(0);
  const catalogRequest = useRef(0);
  const live = useRef(true);
  const notify = useRef(onTask);
  notify.current = onTask;
  useEffect(() => { live.current = true; return () => { live.current = false; packageRequest.current++; catalogRequest.current++; }; }, []);

  async function readPackage(revision?: number) {
    const request = ++packageRequest.current;
    setPackage(p => ({ ...p, loading: true, error: "" }));
    try {
      const value = await api.executionTaskPackagePreview(projectId, taskId, revision);
      if (!live.current || request !== packageRequest.current) return;
      if (value.projectId !== projectId || value.taskId !== taskId) throw new Error("宿主返回的工作包不属于当前任务。");
      if (revision === undefined || value.displayedRevision === value.currentRevision) setCurrentPackage(value);
      setPackage({ value, loading: false, error: "" });
    } catch (e) {
      if (!live.current || request !== packageRequest.current) return;
      if (revision === undefined) setCurrentPackage(null);
      setPackage(p => ({ ...p, loading: false, error: presentReason(e) }));
    }
  }

  useEffect(() => {
    if (active) void readPackage();
    else setDialog(null);
  }, [active, projectId, taskId]);

  useEffect(() => {
    if (!active) return;
    let liveRead = true;
    let timer: ReturnType<typeof setTimeout>;
    const read = async () => {
      if (actionRunning.current) { timer = setTimeout(read, 300); return; }
      const epoch = actionEpoch.current;
      let wait = 3500;
      try {
        const sources = await Promise.allSettled([
          api.executionWorkerStatus(projectId, taskId), api.planTaskStatus(projectId, taskId),
          api.executionEventList(projectId, taskId, 50), api.approvalPending(projectId),
        ] as const);
        if (!liveRead || epoch !== actionEpoch.current) return;
        const [worker, plan, events, approvals] = sources;
        if (worker.status === "rejected") throw worker.reason;
        const next = worker.value;
        if (next.task.projectId !== projectId || next.task.id !== taskId) {
          throw new Error("宿主返回的执行状态不属于当前任务。");
        }
        const taskPlan = plan.status === "fulfilled" ? plan.value : null;
        const wrongPlan = taskPlan && (taskPlan.plan.taskId !== taskId || taskPlan.plan.projectId !== projectId);
        const planError = plan.status === "rejected" ? presentReason(plan.reason) : wrongPlan ? "宿主返回的计划不属于当前任务。" : "";
        const receipt = matchedReceipt(next);
        if (receipt) startRequests.delete(scope);
        wait = receipt && (runningReceipt.has(receipt.state) || receipt.state === "stop_requested") ? 1000 : 3500;
        setSnapshot(previous => {
          const prior = previous?.worker;
          const older = prior && (next.task.fencingToken < prior.task.fencingToken || next.task.revision < prior.task.revision
            || (next.worker?.id === prior.worker?.id && (next.worker?.updatedAt ?? 0) < (prior.worker?.updatedAt ?? 0)));
          return older ? previous : { version: refreshKey, worker: next, plan: planError ? null : taskPlan, planError, events: events.status === "fulfilled" ? events.value : [], approvals: approvals.status === "fulfilled" ? approvals.value.filter(a => a.taskId === taskId) : [], historyError: events.status === "rejected" };
        });
        setStatusError("");
      } catch (e) {
        if (liveRead && epoch === actionEpoch.current) setStatusError(presentReason(e));
      } finally {
        if (liveRead) timer = setTimeout(read, wait);
      }
    };
    void read();
    return () => { liveRead = false; clearTimeout(timer); };
  }, [active, projectId, taskId, scope, refreshKey]);

  const task = snapshot?.worker.task ?? initialTask;
  const worker = snapshot ? matchedReceipt(snapshot.worker) : null;
  const launchState = startRequests.get(scope);
  const unresolvedStart = !!launchState;
  const unknown = (worker?.unknownSideEffects || worker?.state === "unknown") || (launchState === "unknown" && !worker);
  const stopping = !unknown && (task.stopPending || worker?.state === "stop_requested");
  const phase = unknown ? "unknown" : stopping ? "stopping" : pending === "start" || (!worker && unresolvedStart) || ["launching", "spawning"].includes(worker?.state ?? "") ? "preparing" : worker?.state === "cancelled" ? "stopped" : task.status;
  const awaitingConfirmation = !!snapshot && !statusError && phase === "queued" && !task.currentAttemptId && !worker && currentPackage?.packageState === "prepared";
  const state = statusLabel(awaitingConfirmation ? "awaiting_confirmation" : phase);
  useEffect(() => { notify.current(task, awaitingConfirmation ? "awaiting_confirmation" : phase); }, [task, phase, awaitingConfirmation]);
  const confirmed = currentPackage?.packageState === "confirmed" && currentPackage.currentRevision != null;
  const packageReady = confirmed && !currentPackage.blockers.length;
  const plan = snapshot?.plan;
  const latestStatus = !statusError && !pending && active && snapshot?.version === refreshKey;
  const allowedToAct = latestStatus && !snapshot?.planError;
  const queued = phase === "queued" && !task.finalBlocked && !task.currentAttemptId && !worker && !unresolvedStart;
  const chosen = catalog?.find(m => m.providerId === provider && m.modelId === model);
  const latestPreview = pkg.value;
  const authorizable = plan?.runtime && plan.authorizationState === "missing" && plan.blockers.every(b => b === "NO_AUTHORIZATION");
  const titles: Record<string, string> = {
    preparing: "等待宿主完成实际启动。尚未报告进程已运行。", running: "受管进程正在运行。停止后仍需等待宿主确认整棵进程树退出。",
    stopping: "停止请求已接收。仍在等待整棵进程树退出，执行资料保持只读。", stopped: "宿主已确认整棵进程树退出。历史计划和尝试保留；此处不自动恢复。",
    unknown: "暂时不能确认旧进程树是否退出或是否已产生写入。核对前不允许重新启动。", verifying: "进程已退出，产物已封存。仍需验证和提交验收，任务尚未完成。",
  };
  const title = currentPackage?.stories.find(story => story.storyId === task.storyId)?.sourceText?.match(/^#\s+(.+)$/m)?.[1] ?? task.storyId;

  async function readCatalog() {
    const request = ++catalogRequest.current;
    setCatalog(null); setCatalogError("");
    try {
      const [options, sdks] = await Promise.all([api.modelCandidates(), api.sdkList()]);
      if (!live.current || request !== catalogRequest.current) return;
      const sdk = sdks.find(row => row.id === "codex");
      const available = !!sdk?.enabled && sdk.installState === "installed" && sdk.version?.trim().replace(/^codex-cli /, "") === "0.166.0";
      setCatalog(available ? options.filter(entry => entry.protocol === "openai") : []);
    } catch (e) { if (live.current && request === catalogRequest.current) setCatalogError(presentReason(e)); }
  }

  function open(kind: DialogKind) {
    setActionError(""); setDialog(kind);
    if (kind === "review") void readPackage();
    if (kind === "choose") void readCatalog();
    if (kind === "authorize") { setChecked(false); setPlanForConsent(plan?.plan.id ?? null); }
    if (kind === "stop") setReceiptForStop(worker?.id ?? null);
  }

  async function run(label: string, action: () => Promise<unknown>, keepDialog = false) {
    if (actionRunning.current || !(label === "stop" ? latestStatus : allowedToAct)) return;
    actionRunning.current = true;
    actionEpoch.current++;
    setPending(label); setActionError("");
    try {
      await action();
      if (label === "start") startRequests.set(scope, "accepted");
      if (live.current && !keepDialog) setDialog(null);
    } catch (e) {
      if (label === "start") {
        if (typeof e === "string" && knownStartRejections.test(e)) startRequests.delete(scope);
        else startRequests.set(scope, "unknown");
      }
      if (live.current) setActionError(presentReason(e));
    } finally {
      actionRunning.current = false;
      if (live.current) {
        setPending(null);
        refresh(v => v + 1);
        if (label === "confirm" || label === "freeze" || label === "authorize") void readPackage();
      }
    }
  }

  function start() {
    if (!queued || !plan?.ready || plan.authorizationState !== "valid" || startRequests.has(scope)) return;
    void run("start", () => {
      const requestId = crypto.randomUUID();
      startRequests.set(scope, "pending");
      return api.executionWorkerStart(projectId, taskId, plan.plan.planHash, requestId);
    });
  }

  let dialogContent: { title: string; subtitle: string; body: ReactNode; submit?: ReactNode; extra?: ReactNode } | null = null;
  if (dialog === "review") {
    const preview = latestPreview;
    dialogContent = {
      title: "预览执行工作包", subtitle: `${taskId} · ${task.featureId ?? "—"}`, body: <PackageReview data={pkg} reload={rev => { void readPackage(rev); }} />,
      extra: Boolean(preview?.blockers.length) && queued ? <Button onClick={() => { setDialog(null); onRequirements(); }}>返回需求</Button> : null,
      submit: preview?.packageState !== "confirmed" && queued ? <Button variant="primary" disabled={!allowedToAct || pkg.loading || !!pkg.error || !preview?.canConfirm} onClick={() => {
        if (preview?.canConfirm && preview.packageId && preview.packageRevision != null && preview.packageHash) void run("confirm", () => api.executionTaskPackageConfirm(projectId, taskId, preview.packageId!, preview.packageRevision!, preview.packageHash!), true);
      }}>确认当前工作包</Button> : null,
    };
  } else if (dialog === "choose") {
    const providers = Array.from(new Map((catalog ?? []).map(c => [c.providerId, c.providerName])));
    const models = catalog?.filter(c => c.providerId === provider) ?? [];
    const efforts = Object.keys(chosen?.efforts ?? {}).filter(key => ["minimal", "low", "medium", "high", "xhigh"].includes(key) && !!chosen?.efforts[key]);
    dialogContent = {
      title: "冻结执行计划", subtitle: "选择已登记的供应商、模型和档位。",
      body: <>
        {catalogError ? <><Notice kind="fail">{catalogError}</Notice><Button onClick={() => { void readCatalog(); }}>重试</Button></> : catalog === null ? <p role="status">正在读取登记组合…</p> : catalog.length ? <Notice>只列出有登记记录的组合。执行时仍须复核工作包版本和宿主能力。</Notice> : <Notice kind="fail">当前没有受管执行支持的登记组合。请先在设置中登记受支持的供应商和模型，并启用受管 CLI。</Notice>}
        <label>供应商<select value={providers.some(([id]) => id === provider) ? provider : ""} disabled={!!pending || !providers.length} onChange={e => { setProvider(e.target.value); setModel(""); setEffort(""); }}><option value="">选择供应商</option>{providers.map(([id, name]) => <option key={id} value={id}>{name}</option>)}</select></label>
        <label>模型<select value={chosen ? model : ""} disabled={!!pending || !models.length} onChange={e => { setModel(e.target.value); setEffort(""); }}><option value="">选择模型</option>{models.map(m => <option key={m.modelRowId} value={m.modelId}>{m.displayName || m.modelId}</option>)}</select></label>
        <label>推理档位<select value={efforts.includes(effort) ? effort : ""} disabled={!!pending || !chosen} onChange={e => setEffort(e.target.value)}><option value="">使用登记默认档位</option>{efforts.map(e => <option key={e} value={e}>{({ minimal: "极低", low: "低", medium: "中", high: "高", xhigh: "极高" } as Record<string, string>)[e]}</option>)}</select></label>
        <section className="te-panel"><h3>冻结后的范围</h3><p>只适用于当前任务和工作包 r{currentPackage?.currentRevision ?? "—"}。后续更换模型、源或权限需要重新核对并授权。</p><p className="muted">准备独立 Git 工作树，固定基线及受管 CLI。冻结成功后仍需单独审阅授权。</p></section>
      </>,
      submit: <Button variant="primary" disabled={!allowedToAct || !queued || !packageReady || !chosen} onClick={() => {
        if (!chosen || !packageReady || !queued) return;
        void run("freeze", async () => {
          await api.executionFreezePlan({ projectId, taskId, providerId: chosen.providerId, modelRef: chosen.modelId, effort: efforts.includes(effort) ? effort : null });
        });
      }}>冻结计划</Button>,
    };
  } else if (dialog === "authorize") {
    const stillCurrent = !!plan?.runtime && planForConsent === plan.plan.id && authorizable;
    dialogContent = {
      title: "授权本任务使用冻结计划", subtitle: "请核对任务范围、固定版本和受管权限。",
      body: plan?.runtime && planForConsent === plan.plan.id ? <>
        <div className="task-detail-grid"><Fact label="任务">{taskId} / {task.storyId}</Fact><Fact label="冻结计划">{plan.plan.planHash}</Fact><Fact label="工作包">{currentPackage?.packageId} / r{currentPackage?.packageRevision}</Fact><Fact label="来源 / 范围">本机用户 · 仅当前任务</Fact><Fact label="供应商 / 模型">{plan.runtime.providerId} / {plan.plan.modelRef}</Fact><Fact label="CLI / 档位">{plan.plan.selectedCli} {plan.runtime.version} / {plan.plan.effort ?? "默认"}</Fact></div>
        <section className="te-panel"><h3>执行权限</h3><p>固定 Git 基线 {plan.runtime.baseline}；读写限独立任务工作树。仅使用当前宿主支持的受管能力；审批独立于此授权。</p><p className="small muted">权限指纹 {plan.runtime.policyHash}</p></section>
        <Notice>授权只绑定这个冻结计划。提交授权后仍需在任务详情点击「启动执行」。</Notice>
        {stillCurrent ? <label className="te-check"><input type="checkbox" checked={checked} disabled={!!pending} onChange={e => setChecked(e.target.checked)} />我已核对计划，授权当前任务使用此配置。</label> : <Notice kind="warn">当前计划的授权状态已变化，请返回任务核对。</Notice>}
      </> : <Notice kind="fail">冻结计划已变更，请返回任务页重新核对。</Notice>,
      submit: <Button variant="primary" disabled={!allowedToAct || !queued || !packageReady || !stillCurrent || !checked} onClick={() => {
        if (stillCurrent && planForConsent && checked && packageReady && queued) void run("authorize", () => api.executionAuthorizePlan(projectId, planForConsent));
      }}>授予任务授权</Button>,
    };
  } else if (dialog === "stop") {
    const stillCurrent = receiptForStop && worker?.id === receiptForStop && runningReceipt.has(worker.state) && !stopping && !unknown;
    dialogContent = { title: "停止本次执行", subtitle: "对当前尝试发出停止请求。", body: <Notice kind="warn">{stillCurrent ? "不再继续本次尝试，并请求停止整棵进程树。如果宿主不能确认停止，任务会保留活动锁并进入结果未知。" : "当前可停止的尝试已变化，请返回任务页核对。"}</Notice>, submit: <Button variant="danger" disabled={!latestStatus || !stillCurrent} onClick={() => { if (stillCurrent) void run("stop", () => api.executionWorkerStop(projectId, taskId, receiptForStop)); }}>请求停止</Button> };
  } else if (dialog === "inspect") {
    dialogContent = { title: "结果对账", subtitle: "查看宿主最近可确认的执行事实。", body: <>
      <div className="task-detail-grid"><Fact label="任务尝试">{task.currentAttemptId ?? "未确认"} · fence {task.fencingToken}</Fact><Fact label="最近事实">{worker?.stopRequested ? "已请求停止" : worker?.state ?? "未收到宿主回执"}</Fact><Fact label="整树退出">未证实</Fact><Fact label="活动锁">{task.activeKeyHeld ? "仍持有" : "未持有"}</Fact></div>
      {worker?.processIdentity && <Fact label="进程身份">{worker.processIdentity}</Fact>}{worker?.worktree && <Fact label="工作树">{worker.worktree}</Fact>}
      {worker?.error && <Notice kind="fail">{worker.error}</Notice>}
      <Notice kind="fail">核对进程身份、工作树、已封存产物和副作用。此处只显示结论与来源，不允许重新派发。</Notice>
    </> };
  }

  return <div className="task-detail te-detail">
    <header className="task-detail-head"><div><h3>{title}</h3><p className="small muted">{taskId} · {task.featureId ?? "未绑定特性"} / {task.storyId}</p></div><Badge kind={state.cls}>{state.label}</Badge></header>
    {titles[phase] && <Notice kind={unknown ? "fail" : stopping ? "warn" : "info"}>{titles[phase]}</Notice>}
    {statusError && <><Notice kind="fail">无法读取当前执行状态：{statusError}</Notice><div className="te-actions"><Button onClick={() => refresh(v => v + 1)}>重试</Button></div></>}
    <div className="task-detail-grid"><Fact label="任务修订">{task.revision}</Fact><Fact label="Fence">{task.fencingToken || "—"}</Fact><Fact label="尝试">{task.currentAttemptId ?? "尚未启动"}</Fact><Fact label="活动键">{task.activeKeyHeld ? "持有" : "释放"}</Fact></div>
    {task.blockedReason && <Notice kind="warn">{task.blockedReason}</Notice>}
    {actionError && !dialog && <Notice kind="fail">{actionError}</Notice>}
    <section className="te-panel"><header className="te-section-head"><h2>执行工作包</h2><Badge kind={confirmed ? "ok" : "wait"}>{confirmed ? "已确认" : currentPackage?.blockers.length || pkg.error ? "存在阻断" : pkg.loading ? "读取中" : "待确认"}</Badge></header>
      <p className="small muted">{task.featureId ?? "未绑定特性"}{currentPackage?.currentRevision != null && ` · 修订 r${currentPackage.currentRevision} · ${currentPackage.stories.length} 个 Story`}</p>
      <div className="te-actions"><Button variant={queued && !confirmed ? "primary" : ""} disabled={!!pending} onClick={() => open("review")}>{confirmed ? "查看工作包" : "预览工作包"}</Button></div>
    </section>
    <section className="te-panel"><header className="te-section-head"><h2>执行计划</h2><Badge kind={plan?.runtime ? "ok" : "queued"}>{plan?.runtime ? "已冻结" : "待冻结"}</Badge></header>
      {plan?.runtime ? <div className="task-detail-grid"><Fact label="计划指纹">{plan.plan.planHash}</Fact><Fact label="CLI / 档位">{plan.plan.selectedCli} {plan.runtime.version} / {plan.plan.effort ?? "默认"}</Fact><Fact label="供应商 / 模型">{plan.runtime.providerId} / {plan.plan.modelRef}</Fact><Fact label="任务授权">{authorizationLabel[plan.authorizationState]}</Fact></div> : <p className="small muted">{!snapshot && !statusError ? "正在读取执行计划…" : "确认当前工作包后，从已登记组合选择供应商和模型。"}</p>}
      {snapshot?.planError && <Notice kind="fail">无法读取执行计划：{snapshot.planError}</Notice>}
      {queued && packageReady && <div className="te-actions">
        {(!plan?.runtime || ["revoked", "expired", "unverified"].includes(plan.authorizationState)) && <Button disabled={!allowedToAct} onClick={() => open("choose")}>{plan?.runtime ? "核对组合并冻结新计划" : "选择组合"}</Button>}
        {authorizable && <Button variant="primary" disabled={!allowedToAct} onClick={() => open("authorize")}>审阅并授权</Button>}
        {plan?.ready && plan.runtime && plan.authorizationState === "valid" && <Button variant="primary" disabled={!allowedToAct} onClick={start}>启动执行</Button>}
      </div>}
    </section>
    {snapshot && snapshot.approvals.length > 0 && <div className="task-approval-line"><Badge kind="wait">待审批 {snapshot.approvals.length}</Badge><span className="small muted">高风险操作继续由原有审批流程单独决定。</span></div>}
    {worker && runningReceipt.has(worker.state) && !unknown && !stopping && <div className="te-actions"><Button variant="danger" disabled={!latestStatus} onClick={() => open("stop")}>停止执行</Button></div>}
    {unknown && <div className="te-actions"><Button onClick={() => open("inspect")}>查看对账信息</Button><Button onClick={() => {}} disabled>重新启动</Button></div>}
    {worker?.artifacts && <section className="te-panel"><header className="te-section-head"><h2>已封存产物</h2><Badge kind="verify">{!statusError && snapshot?.worker.currentDelivery.available && snapshot.worker.currentDelivery.assessment.technicalReady ? "待验收" : "验证未通过"}</Badge></header>
      <p className="small muted">{worker.attemptId ?? "—"} · 产物清单 {worker.artifacts.manifestHash}</p>
      <ul className="te-stories">{worker.artifacts.files.map(f => <li key={f.relativeUri}>{f.relativeUri} · {f.bytes} B</li>)}</ul>
      {snapshot?.worker.currentDelivery.available && !!snapshot.worker.currentDelivery.assessment.blockers.length && <ul className="te-stories">{snapshot.worker.currentDelivery.assessment.blockers.map(b => <li key={b}>{b}</li>)}</ul>}
    </section>}
    <ArtifactPublications key={`publication:${scope}`} projectId={projectId} taskId={taskId} active={active} />
    <PublishedArtifactInputsStatus key={`published-inputs:${scope}`} projectId={projectId} taskId={taskId} featureId={task.featureId} active={active} onNewPlan={onNewInputPlan} />
    <TaskEvidencePhase key={scope} projectId={projectId} taskId={taskId} active={active} />
    {worker?.artifacts && <TaskVerification key={scope} projectId={projectId} taskId={taskId} active={active} packagePreview={currentPackage} onSettled={settled => { notify.current(settled, settled.status); refresh(v => v + 1); }} />}
    <TaskProcessHistory key={scope} projectId={projectId} taskId={taskId} currentAttempt={worker?.attemptId} active={active} />
    <section><header className="te-section-head"><h2>事件时间线</h2></header>{snapshot?.events.length ? <ol className="te-timeline">{[...snapshot.events].reverse().map(event => <li key={event.seq}><code className="muted">{new Date(event.createdAt).toLocaleTimeString([], { hour: "2-digit", minute: "2-digit" })}</code><span>{describeEvent(event)}</span></li>)}</ol> : <p className="small muted">{snapshot?.historyError ? "无法读取事件" : "暂无事件"}</p>}</section>
    <Notice>操作先由本机执行宿主复核。计划、授权、启动和业务验收分别记录。</Notice>
    <span className="sr-only" role="status">{pending ? "操作提交中…" : state.label}</span>
    {dialogContent && <ExecutionDialog title={dialogContent.title} subtitle={dialogContent.subtitle} busy={!!pending} close={() => setDialog(null)} footer={<>
      <Button disabled={!!pending} onClick={() => setDialog(null)}>{dialogContent.submit ? "返回" : "关闭"}</Button>{dialogContent.extra}{dialogContent.submit}
    </>}>
      {statusError && <Notice kind="fail">{statusError}</Notice>}{actionError && <Notice kind="fail">{actionError}</Notice>}{dialogContent.body}
    </ExecutionDialog>}
  </div>;
}

function matchedReceipt(status: api.ExecutionWorkerStatus): api.ExecutionWorkerReceipt | null {
  const receipt = status.worker;
  if (!receipt) return null;
  if (receipt.attemptId !== null && receipt.attemptId !== status.task.currentAttemptId) return null;
  if (receipt.taskFence !== null && receipt.taskFence !== status.task.fencingToken) return null;
  return receipt;
}
