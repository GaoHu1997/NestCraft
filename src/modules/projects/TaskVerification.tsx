import { useEffect, useId, useRef, useState, type ReactNode } from "react";
import * as api from "@/api";
import "./task-verification.css";

type Snapshot = api.TaskVerificationSnapshot;
type Plan = api.VerificationPlan;
type DialogKind = "installation" | "prepare" | "plan" | "authorize" | "result" | "stop" | "review" | "visual" | "final";
type ReviewDraft = { obligationId: string; summary: string; differences: string; outcome: string; confirmed: boolean; design: string; software: string; width: string; height: string; scale: string; theme: string; scenario: string; fixture: string; visualMethod: string };
const runs = new Set<string>();
const uncertainRuns = new Map<string, string>();
const reviews = new Map<string, ReviewDraft>();
const reviewSelections = new Map<string, string>();
const commandDrafts = new Map<string, { obligationId: string; installationId: string; spec: api.VerificationCommandSpec }>();
const outcomes: Record<string, [string, string]> = { passed: ["通过", "ok"], failed: ["失败", "fail"], unknown: ["未知", "fail"], "not-run": ["未执行", ""], notApplicable: ["不适用", ""], "not-applicable": ["不适用", ""] };
const states: Record<string, [string, string, string, string]> = {
  uninstalled: ["未配置", "", "先登记验证环境，再准备本任务的独立验证计划。", ""],
  invalidInstall: ["环境不可用", "fail", "验证组件身份或版本不符合受管要求。重新核验之前不能准备或运行计划。", "fail"],
  missingMethod: ["缺少方法", "warn", "当前义务缺少可执行的精确命令方法。补齐需求中的验证方法并形成新工作包后再准备。", "warn"],
  ready: ["待准备", "", "本次验证读取候选的隔离副本，网络关闭。先准备并核对精确计划。", ""],
  reviewOnly: ["待评审", "violet", "当前实现候选已封存真实产物，无命令义务。逐条登记人工、视觉和最终差异评审，不需要虚构验证命令。", ""],
  unauthorized: ["未授权", "warn", "计划已冻结。实施授权不包含独立验证，仍需单独确认本次计划。", "warn"],
  authorized: ["已授权", "run", "本次验证授权有效。运行前会再次核对组件、计划、源和产物版本。", ""],
  expired: ["授权已过期", "warn", "本次独立授权已过期。原计划不能运行，请复检计划并重新授权。", "warn"],
  running: ["运行中", "run", "正在执行本次验证。撤回授权后会请求停止，并等待宿主确认整棵进程树退出。", ""],
  stopping: ["停止中", "warn", "授权已撤回，停止请求已提交。尚未确认整棵进程树退出，不能发起另一次验证。", "warn"],
  stopped: ["已停止", "", "宿主已确认整棵进程树退出。原记录保留，本次未通过。", "warn"],
  passed: ["命令通过", "ok", "精确命令验证通过。完整义务和最终差异仍需评审，任务尚未完成。", ""],
  failed: ["验证失败", "fail", "实际退出码与预期不符。失败日志和本次计划已保留。", "fail"],
  timeout: ["验证超时", "fail", "验证已超时；宿主已确认进程树停止并封存输出。本次未通过。", "fail"],
  truncated: ["输出不完整", "fail", "日志仅保存了截断样本，不能用作完整原日志或通过证据。原次执行记录保留，本次未通过。", "fail"],
  captureFailed: ["捕获失败", "fail", "无法可靠封存输出。当前证据无效，保留原次记录，不自动重放命令。", "fail"],
  unknown: ["结果未知", "fail", "尚不能证明本次负载执行结果或进程树已停止。保留原次记录，禁止重放。", "fail"],
  stale: ["证据已失效", "warn", "当前源或产物与证据绑定版本不同。旧记录仅供追溯，不能用于当前交付。", "warn"],
  finalMissing: ["验证项通过", "ok", "必需验证项已通过，仍缺当前完整差异的可信审查。", ""],
  visual: ["视觉待评审", "violet", "动态视觉记录需要同条件设计与软件序列及可信评审。构建、DOM 或模型自评不能代替。", ""],
  evidenceOnly: ["当前不可用", "warn", "此任务需要独立的纯证据计划，当前受管执行仅支持实现候选的验证。缺少适用契约，保持阻断。", "warn"],
  noPermission: ["无操作权限", "warn", "当前窗口无法作出可信授权或签署评审。已有记录可只读查看。", "warn"],
  loading: ["加载中", "", "正在读取当前计划、授权与交付证据。确认状态前暂不能操作。", ""],
  error: ["读取失败", "fail", "当前状态读取失败。原计划和记录保留，重新读取成功后再操作。", "fail"],
  technicalReady: ["待验收", "violet", "当前必需证据与差异审查通过，技术结果已就绪。业务验收仍由用户或既定验收规则决定。", ""],
};
const message = (error: unknown) => error instanceof Error ? error.message : String(error);
const lines = (value: string) => value.split(/\r?\n/).map(v => v.trim()).filter(Boolean);
const isCommand = (o: { methodRef: string | null }) => !!o.methodRef?.startsWith("command:");
const isVisual = (o: { methodRef: string | null }) => /^(dynamicVisual|visual):/.test(o.methodRef ?? "");
const stamp = (value: number | null | undefined) => value == null ? "未记录" : new Date(value).toLocaleString("zh-CN", { hour12: false });
const readablePlan = (plan: Plan | null | undefined): plan is Plan => !!plan?.spec && Array.isArray(plan.spec.args) && !!plan.context && typeof plan.context.projectId === "string";
const taskNoReplay = (data: Snapshot) => data.blockers?.includes("VERIFIER_TASK_STARTED_OR_UNKNOWN_NO_REPLAY") === true || data.plans.some(p => p.blockers.includes("VERIFIER_TASK_STARTED_OR_UNKNOWN_NO_REPLAY") || p.launch?.state === "started" || p.launch?.state === "unknown");
const trustedTruncated = (plan: Plan | null) => plan?.launch?.state === "failed" && !plan.launch.captureError && plan.launch.proof?.outputComplete === false && plan.launch.proof.treeStopped === true && plan.launch.proof.unknownSideEffects === false;

export function verificationState(data: Snapshot | null, error: string, uncertain = false): string {
  if (error) return "error";
  if (!data) return "loading";
  if (!data.canOperate) return "noPermission";
  const all = data.plans;
  const active = all.find(p => p.launch?.state === "started");
  if (all.some(p => p.launch?.state === "unknown") || uncertain) return "unknown";
  if (active) return data.cancelRequested || active.authorization?.revokedAt != null ? "stopping" : "running";
  if (taskNoReplay(data)) return "unknown";
  if (data.delivery?.technicalReady) return "technicalReady";
  if (!data.businessPlan?.supported) return "evidenceOnly";
  if (!data.businessPlan.current) return "stale";
  const required = data.delivery?.obligations.filter(o => o.applicability === "required") ?? [];
  if (required.some(o => !o.methodRef)) return "missingMethod";
  if (data.delivery && !required.some(isCommand)) return "reviewOnly";
  const plan = all[0];
  if (plan && !plan.valid) return "stale";
  if (!data.installations.length) return "uninstalled";
  if (!data.installations.some(i => i.valid)) return "invalidInstall";
  if (!plan) return data.delivery ? "ready" : "missingMethod";
  if (!readablePlan(plan)) return "stale";
  if (plan.launch) {
    const proof = plan.launch.proof;
    if (proof?.unknownSideEffects === true || proof?.treeStopped === false) return "unknown";
    if (plan.launch.captureError) return "captureFailed";
    if (!proof || proof.treeStopped !== true || proof.unknownSideEffects !== false) return "unknown";
    if (plan.launch.state === "passed") {
      if (plan.launch.proofCurrent !== true) return "stale";
      if (!proof || proof.outputComplete !== true || proof.treeStopped !== true || proof.exitCode !== plan.spec.expectedExitCode) return "unknown";
      if (required.every(o => o.outcome === "passed" && !o.blockers.length)) return "finalMissing";
      if (required.some(isVisual) && required.filter(o => !isVisual(o)).every(o => o.outcome === "passed" && !o.blockers.length)) return "visual";
      return "passed";
    }
    if (proof?.outputComplete === false) return trustedTruncated(plan) ? "truncated" : "unknown";
    if (proof?.timedOut) return "timeout";
    if (/capture|封存|output/i.test(plan.launch.error ?? "")) return "captureFailed";
    if (plan.authorization?.revokedAt != null && proof?.treeStopped === true) return "stopped";
    return "failed";
  }
  if (plan.authorization?.state === "expired" || (plan.authorization && plan.authorization.expiresAt <= Date.now())) return "expired";
  return plan.canRun === true && plan.authorization?.state === "active" && plan.authorization.revokedAt == null ? "authorized" : "unauthorized";
}

function Button({ children, onClick, kind = "", disabled = false, busy = false }: { children: ReactNode; onClick: () => void; kind?: string; disabled?: boolean; busy?: boolean }) {
  return <button type="button" className={`tv-button ${kind}`} onClick={onClick} disabled={disabled} aria-busy={busy || undefined}>{children}</button>;
}
function Badge({ label, kind = "" }: { label: ReactNode; kind?: string }) { return <span className={`tv-badge ${kind}`}>{label}</span>; }
function Notice({ children, kind = "" }: { children: ReactNode; kind?: string }) { return <p className={`tv-notice ${kind}`} role={kind === "fail" ? "alert" : undefined}>{children}</p>; }
function Fact({ label, value }: { label: string; value: ReactNode }) { return <div><span>{label}</span><strong>{value}</strong></div>; }
function Binding({ plan, context, artifactManifestHash }: { plan: Plan | null; context?: api.VerificationContext | null; artifactManifestHash?: string }) {
  const c = context ?? plan?.context;
  if (!c) return <Notice kind="warn">当前冻结范围尚不可读取，不能用历史记录推定当前授权。</Notice>;
  const values: [string, ReactNode][] = [["项目", c.projectId], ["任务", c.taskId], ["尝试", c.attemptId], ["执行版本", c.taskFence], ["工作包", c.packageId], ["包修订", c.packageRevision], ["实施计划", c.planHash], ["完整源", c.sourceManifestHash], ["需求", c.requirementHash], ["验收标准", c.acHash], ["设计", c.designHash], ["产物清单", artifactManifestHash ?? plan?.artifactManifestHash ?? "尚不可读取"], ["消费基线", c.consumedBaseline], ["验证环境", c.environmentFingerprint]];
  if (plan) values.push(["验证计划", plan.planHash], ["组件身份", plan.installationId], ["程序身份", plan.programHash], ["隔离配置", plan.configHash], ["有效期", stamp(plan.expiresAt)]);
  return <details className="tv-binding"><summary>完整冻结范围与版本</summary><dl>{values.map(([label, value]) => <div className="tv-binding-row" key={label}><dt>{label}</dt><dd>{value}</dd></div>)}</dl></details>;
}
function Dialog({ title, subtitle, children, footer, close }: { title: string; subtitle: string; children: ReactNode; footer: ReactNode; close: () => void }) {
  const id = useId(), ref = useRef<HTMLDialogElement>(null), heading = useRef<HTMLHeadingElement>(null), composing = useRef(false);
  useEffect(() => {
    const previous = document.activeElement, element = ref.current;
    element?.showModal(); heading.current?.focus({ preventScroll: true });
    return () => { element?.close(); if (previous instanceof HTMLElement && previous.isConnected && !previous.matches(":disabled")) previous.focus({ preventScroll: true }); };
  }, []);
  return <dialog className="tv-dialog" ref={ref} aria-labelledby={id} onCompositionStartCapture={() => { composing.current = true; }} onCompositionEndCapture={() => { composing.current = false; }} onCancel={e => { e.preventDefault(); if (!composing.current) close(); }}><div className="tv-dialog-shell">
    <header className="tv-dialog-head"><div><h2 id={id} ref={heading} tabIndex={-1}>{title}</h2><p>{subtitle}</p></div><Button onClick={close}>关闭</Button></header>
    <div className="tv-dialog-main">{children}</div><footer className="tv-dialog-foot"><div className="tv-actions">{footer}</div></footer>
  </div></dialog>;
}

export function TaskVerification({ projectId, taskId, active = true, packagePreview, onSettled }: { projectId: string; taskId: string; active?: boolean; packagePreview?: api.ExecutionPackagePreview | null; onSettled?: (task: api.ExecutionTask) => void }) {
  const scope = JSON.stringify([projectId, taskId]);
  const [data, setData] = useState<Snapshot | null>(null);
  const [error, setError] = useState<{ scope: string; text: string } | null>(null);
  const [actionError, setActionError] = useState<{ scope: string; text: string } | null>(null);
  const [dialog, setDialog] = useState<{ scope: string; kind: DialogKind; plan: Plan | null; binding: string | null } | null>(null);
  const [pending, setPending] = useState<string | null>(null);
  const [refresh, setRefresh] = useState(0);
  const [root, setRoot] = useState("");
  const [confirmed, setConfirmed] = useState(false);
  const [duration, setDuration] = useState(30);
  const [draft, setDraft] = useState<{ obligationId: string; installationId: string; spec: api.VerificationCommandSpec } | null>(null);
  const [review, setReview] = useState<ReviewDraft | null>(null);
  const live = useRef(true), currentScope = useRef(scope), readEpoch = useRef(0), reading = useRef<{ scope: string; epoch: number } | null>(null), actions = useRef(new Set<string>()), notify = useRef(onSettled);
  currentScope.current = scope; notify.current = onSettled;
  const view = data?.projectId === projectId && data.taskId === taskId ? data : null;
  const readError = error?.scope === scope ? error.text : "";
  const opError = actionError?.scope === scope ? actionError.text : "";
  const openDialog = dialog?.scope === scope ? dialog : null;
  const selectedPlan = view?.plans.find(p => p.launch?.state === "unknown") ?? view?.plans.find(p => p.launch?.state === "started") ?? view?.plans[0] ?? null;
  const currentPlan = readablePlan(selectedPlan) ? selectedPlan : null;
  const state = verificationState(view, readError, uncertainRuns.has(scope));
  const [status, badgeKind, statusMessage, noticeKind] = states[state];
  const obligations = view?.delivery?.obligations ?? [];
  const currentBusiness = view?.businessPlan?.supported && view.businessPlan.current ? view.businessPlan : null;
  const currentContext = currentBusiness?.context ?? null;
  const noReplay = uncertainRuns.has(scope) || !!view && taskNoReplay(view);
  const canWrite = !!view?.canOperate && !readError && !!view.delivery && !!currentBusiness && !noReplay && !["uninstalled", "invalidInstall", "missingMethod", "unknown", "stale", "running", "stopping", "captureFailed", "evidenceOnly", "loading", "error"].includes(state);
  const canPrepare = !!view?.canOperate && !readError && !!view.delivery && !!currentBusiness && view.installations.some(i => i.valid) && obligations.some(isCommand) && (["ready", "stale", "passed", "failed", "timeout", "stopped", "finalMissing", "visual"].includes(state) || state === "truncated" && trustedTruncated(currentPlan)) && !runs.has(scope) && !noReplay;
  const busy = !!pending && pending !== "run";
  const reviewKey = `${scope}|${openDialog?.binding ?? view?.delivery?.bindingHash ?? ""}|${openDialog?.kind ?? ""}|${review?.obligationId ?? ""}`;
  const installation = view?.installations.find(i => i.valid) ?? view?.installations[0];
  const metadata = packagePreview?.projectId === projectId && packagePreview.taskId === taskId && (!currentPlan || packagePreview.sourceManifestHash === currentPlan.context.sourceManifestHash) ? packagePreview.obligations : [];

  useEffect(() => { live.current = true; return () => { live.current = false; readEpoch.current++; }; }, []);
  useEffect(() => { actions.current = new Set(); setPending(runs.has(scope) ? "run" : null); setDialog(null); setConfirmed(false); setDraft(commandDrafts.get(scope) ?? null); }, [scope]);
  async function read(force = false): Promise<Snapshot | null> {
    if (!force && reading.current?.scope === scope) return null;
    const epoch = ++readEpoch.current, requestedScope = scope;
    reading.current = { scope: requestedScope, epoch };
    try {
      const next = await api.executionVerificationGet(projectId, taskId);
      if (!live.current || currentScope.current !== requestedScope || readEpoch.current !== epoch) return null;
      if (next.projectId !== projectId || next.taskId !== taskId) throw new Error("宿主返回的验证记录不属于当前任务。");
      if (next.plans.some(p => p.planHash === uncertainRuns.get(requestedScope) && p.launch && ["passed", "failed"].includes(p.launch.state) && p.launch.proof?.treeStopped === true && p.launch.proof.unknownSideEffects !== true)) uncertainRuns.delete(requestedScope);
      setData(next); setError(null); return next;
    } catch (e) {
      if (live.current && currentScope.current === requestedScope && readEpoch.current === epoch) setError({ scope: requestedScope, text: message(e) });
      return null;
    } finally {
      if (reading.current?.epoch === epoch) reading.current = null;
    }
  }
  useEffect(() => {
    if (!active) return;
    void read(); const timer = window.setInterval(() => { void read(); }, 1500);
    return () => { window.clearInterval(timer); readEpoch.current++; };
  }, [scope, active, refresh]);

  async function settle(next: Snapshot) {
    if (!next.canOperate || !next.delivery?.technicalReady || taskNoReplay(next) || ["unknown", "captureFailed"].includes(verificationState(next, "", uncertainRuns.has(scope)))) return;
    const context = next.businessPlan?.supported && next.businessPlan.current ? next.businessPlan.context : null;
    if (!context || context.projectId !== projectId || context.taskId !== taskId) throw new Error("技术结算的当前业务计划范围不可读取。");
    const actual = await api.executionWorkerStatus(projectId, taskId);
    if (!live.current || currentScope.current !== scope) return;
    if (!actual.worker || actual.task.id !== taskId || actual.task.projectId !== projectId) throw new Error("技术结算的当前宿主回执不可读取。");
    const task = await api.executionVerificationSettle({ projectId, taskId, expectedWorkerReceiptId: actual.worker.id, expectedAttemptId: context.attemptId, expectedTaskFence: context.taskFence, expectedPlanHash: context.planHash, expectedDeliveryBindingHash: next.delivery.bindingHash });
    if (live.current && currentScope.current === scope) { notify.current?.(task); await read(); }
  }
  async function act(name: string, operation: () => Promise<unknown>, technical = false) {
    if (actions.current.has(name) || (name !== "stop" && actions.current.size) || (name === "run" && (runs.has(scope) || uncertainRuns.has(scope)))) return;
    const target = scope, requestedPlan = currentPlan?.planHash ?? "unconfirmed", taskActions = actions.current; taskActions.add(name); if (name === "run") runs.add(target);
    setPending(name); setActionError(null);
    try {
      await operation();
      if (!live.current || currentScope.current !== target) return;
      if (name !== "run") setDialog(null);
      const next = await read(true); if (technical && next) await settle(next);
    } catch (e) {
      if (name === "run" && !/^(VERIFICATION_ALREADY_IN_PROGRESS|VERIFICATION_AUTHORIZATION_SCOPE_MISMATCH|VERIFICATION_PLAN_SCOPE_MISMATCH|VERIFIER_TRUSTED_MAIN_REQUIRED)\b/.test(message(e))) uncertainRuns.set(target, requestedPlan);
      if (live.current && currentScope.current === target) { setActionError({ scope: target, text: name === "run" ? `运行响应未确认：${message(e)}。读取原次记录，不重新发送命令。` : message(e) }); await read(true); }
    } finally {
      taskActions.delete(name); if (name === "run") runs.delete(target);
      if (live.current && currentScope.current === target) setPending(runs.has(target) ? "run" : null);
    }
  }
  function open(kind: DialogKind, obligationId?: string) {
    setActionError(null); setConfirmed(false);
    setDialog({ scope, kind, plan: currentPlan, binding: view?.delivery?.bindingHash ?? null });
    if (kind === "installation") setRoot(installation?.root ?? root);
    if (kind === "prepare") {
      const old = commandDrafts.get(scope);
      setDraft(old ?? { obligationId: firstCommand?.obligationId ?? "", installationId: installation?.id ?? "", spec: { program: currentPlan?.spec.program ?? view?.programCandidates?.[0]?.program ?? "", args: currentPlan ? [...currentPlan.spec.args] : ["-NoProfile", "-NonInteractive", "-File", ""], cwdRelative: currentPlan?.spec.cwdRelative ?? "", timeoutMs: currentPlan?.spec.timeoutMs ?? 30000, expectedExitCode: currentPlan?.spec.expectedExitCode ?? 0 } });
    }
    if (kind === "visual" || kind === "final" || kind === "review") {
      const choices = kind === "final" ? (view?.finalReview ? [view.finalReview] : []) : obligations.filter(o => o.applicability === "required" && (kind === "visual" ? isVisual(o) : /^(manual|review):/.test(o.methodRef ?? "")));
      const selectionKey = `${scope}|${view?.delivery?.bindingHash ?? ""}|${kind}`;
      const id = obligationId ?? reviewSelections.get(selectionKey);
      const selected = choices.find(o => o.obligationId === id) ?? choices[0];
      reviewSelections.set(selectionKey, selected?.obligationId ?? "");
      const key = `${selectionKey}|${selected?.obligationId ?? ""}`;
      setReview({ ...(reviews.get(key) ?? { obligationId: selected?.obligationId ?? "", summary: "", differences: "", outcome: "not-run", confirmed: false, design: "", software: "", width: String(window.innerWidth), height: String(window.innerHeight), scale: "1000", theme: document.documentElement.dataset.theme ?? "light", scenario: "", fixture: "", visualMethod: selected?.methodRef?.startsWith("dynamicVisual:") ? "dynamicVisual" : "visual" }), confirmed: false });
    }
  }
  function updateDraft(next: NonNullable<typeof draft>) { commandDrafts.set(scope, next); setDraft(next); }
  function updateReview(patch: Partial<ReviewDraft>) { if (review) { const next = { ...review, ...patch }; reviews.set(reviewKey, next); setReview(next); } }
  const updatedPlan = openDialog?.plan ? view?.plans.find(p => p.planHash === openDialog.plan?.planHash) : null;
  const frozen = readablePlan(updatedPlan) ? updatedPlan : openDialog?.plan ?? currentPlan;
  const sameBinding = !!openDialog?.binding && openDialog.binding === view?.delivery?.bindingHash;
  const samePlan = !!frozen && view?.plans.some(p => p.planHash === frozen.planHash && p.valid && p.bindingHash === view?.delivery?.bindingHash);
  const result = frozen?.launch;
  const firstCommand = obligations.find(isCommand);
  const visualObligations = obligations.filter(o => o.applicability === "required" && isVisual(o));
  const manualObligations = obligations.filter(o => o.applicability === "required" && /^(manual|review):/.test(o.methodRef ?? ""));
  const finalObligation = view?.finalReview?.required ? view.finalReview : null;
  const finalFiles = currentBusiness?.artifacts?.files.map(f => f.relativeUri) ?? [];
  function saveReview(kind: "visual" | "final" | "review") {
    if (!review || !sameBinding || !canWrite) return;
    const obligation = kind === "final" ? finalObligation : (kind === "visual" ? visualObligations : manualObligations).find(o => o.obligationId === review.obligationId);
    let reason = "";
    if (!obligation?.methodRef || isCommand(obligation)) reason = "当前义务或评审方法不可读取。";
    else if (!review.confirmed || !review.summary.trim()) reason = "先记录实际观察并确认本次真实评审。";
    else if (review.outcome === "passed" && lines(review.differences).length) reason = "有未解决差异，不能登记通过。";
    else if (kind === "final" && !finalFiles.length) reason = "无法读取当前完整封存清单，不能省略最终审查文件。";
    else if (kind === "visual" && review.outcome === "passed" && (lines(review.design).length !== lines(review.software).length || lines(review.design).length < (obligation.methodRef.startsWith("dynamicVisual:") ? 3 : 1))) reason = "当前方法需要完整同条件成对文件，动态视觉至少三组。";
    else if (kind === "visual" && obligation.methodRef.startsWith("dynamicVisual:") && review.visualMethod !== "dynamicVisual") reason = "静态成对视觉不能覆盖当前动态视觉义务。";
    else if (kind === "visual" && (!/^(sha256:)?[a-f0-9]{64}$/i.test(review.fixture) || !review.scenario.trim() || ![review.width, review.height, review.scale].every(n => Number.isInteger(Number(n)) && Number(n) > 0))) reason = "请记录实际视口、缩放、场景和同源夹具摘要。";
    if (reason) { setActionError({ scope, text: reason }); return; }
    if (kind === "visual" && !currentContext) { setActionError({ scope, text: "当前业务计划的真实环境和范围不可读取，不能提交视觉条件。" }); return; }
    const conditions = kind === "visual" && currentContext ? { width: Number(review.width), height: Number(review.height), scaleMilli: Number(review.scale), theme: review.theme, fixtureHash: review.fixture, scenarioId: review.scenario, environmentFingerprint: currentContext.environmentFingerprint } : null;
    const input: api.VerificationReviewInput = { obligationId: obligation!.obligationId, methodRef: obligation!.methodRef!, outcome: review.outcome, summary: review.summary, openDifferences: lines(review.differences), evidenceFiles: kind === "final" ? [...finalFiles] : [], designFiles: kind === "visual" ? lines(review.design) : [], softwareFiles: kind === "visual" ? lines(review.software) : [], designConditions: conditions, softwareConditions: conditions ? { ...conditions } : null };
    void act("review", () => api.executionVerificationReview(projectId, taskId, openDialog!.binding!, input), true);
  }

  const close = () => setDialog(null);
  const bodyError = <>{opError && <p className="tv-inline-error" role="alert">{opError}</p>}{readError && <Notice kind="fail">{readError}</Notice>}{openDialog?.binding && !sameBinding && <Notice kind="warn">当前源或产物版本已变化。此窗口保留原草稿，重新读取并核对当前范围后再提交。</Notice>}</>;
  const spec = openDialog?.kind === "prepare" ? draft?.spec : frozen?.spec;
  const preparationObligations = obligations.filter(isCommand);
  const programs = view?.programCandidates ?? [];
  let content: { title: string; subtitle: string; body: ReactNode; footer: ReactNode } | null = null;
  if (openDialog?.kind === "installation") content = {
    title: "验证环境", subtitle: "登记由本机组件身份核验完成，AI 不能自行登记。",
    body: <><label>受管组件安装目录<input value={installation?.valid ? installation.root : root} readOnly={installation?.valid === true} onChange={e => setRoot(e.target.value)} /></label><p className="tv-field-note">只接受宿主核验过的绝对安装目录；不用 PATH 解析组件。</p><div className="tv-facts"><Fact label="隔离后端" value="Windows MXC" /><Fact label="组件版本" value={installation?.version ?? "Codex CLI 0.166.0"} /></div><Notice>核对签名、版本及组件与私有启动器的文件摘要；变化后旧计划失效。</Notice>{installation && <dl className="tv-environment"><dt>组件</dt><dd>{installation.helper?.path} · {installation.helper?.sha256}</dd><dt>私有启动器</dt><dd>{installation.runner?.path} · {installation.runner?.sha256}</dd></dl>}{installation?.blockers.map((b, i) => <Notice kind="fail" key={i}>{b}</Notice>)}{!installation?.valid && <label className="tv-check"><input type="checkbox" checked={confirmed} onChange={e => setConfirmed(e.target.checked)} /><span>我确认登记本机核验通过的受管验证环境。</span></label>}</>,
    footer: installation?.valid ? <Button onClick={close}>关闭</Button> : <Button kind="primary" disabled={!view?.canOperate || noReplay || !confirmed || !root.trim() || busy || !!readError} busy={busy} onClick={() => void act("installation", () => api.executionVerificationRegister(projectId, taskId, root))}>核验并登记</Button>,
  };
  if (openDialog && ["prepare", "plan"].includes(openDialog.kind)) {
    const edit = openDialog.kind === "prepare";
    content = { title: edit ? "准备独立验证计划" : "本次独立验证计划", subtitle: frozen ? `${taskId} · 当前工作包修订 ${frozen.context.packageRevision}` : taskId,
      body: <>{spec ? <><label>验证义务<select disabled={!edit} value={edit ? draft?.obligationId : frozen?.obligationId} onChange={e => { if (draft) updateDraft({ ...draft, obligationId: e.target.value }); }}>{preparationObligations.map(o => <option key={o.obligationId} value={o.obligationId}>{o.obligationId} · 精确命令验证</option>)}{!edit && frozen && !obligations.some(o => o.obligationId === frozen.obligationId) && <option value={frozen.obligationId}>{frozen.obligationId} · 历史义务</option>}</select></label>
        <label>受信程序<select disabled={!edit} value={spec.program} onChange={e => { if (draft) updateDraft({ ...draft, spec: { ...draft.spec, program: e.target.value } }); }}>{!spec.program && <option value="">暂无可用程序，请先登记环境</option>}{programs.map(p => <option key={p.program} value={p.program}>{p.label}</option>)}{spec.program && !programs.some(p => p.program === spec.program) && <option value={spec.program}>原计划精确程序</option>}</select><span className="tv-field-note">{spec.program || "程序身份尚未读取"}</span></label>
        <label>参数数组<span className="tv-field-note">每项对应一个 argv；空值保留，参数不会拼成 shell 字符串。</span></label><div className="tv-command-args" aria-label="精确参数列表">{spec.args.map((arg, i) => <div className={`tv-arg ${edit ? "has-remove" : ""}`} key={i}><span>{i}</span><input aria-label={`参数 ${i}`} value={arg} readOnly={!edit} onChange={e => { if (draft) updateDraft({ ...draft, spec: { ...draft.spec, args: draft.spec.args.map((v, n) => n === i ? e.target.value : v) } }); }} />{edit && <Button onClick={() => { if (draft) updateDraft({ ...draft, spec: { ...draft.spec, args: draft.spec.args.filter((_, n) => n !== i) } }); }}>移除</Button>}</div>)}</div>
        <div className="tv-fields"><label className="full">相对工作目录<input value={spec.cwdRelative} readOnly={!edit} placeholder="空值表示候选根目录" onChange={e => { if (draft) updateDraft({ ...draft, spec: { ...draft.spec, cwdRelative: e.target.value } }); }} /></label><label>超时（毫秒）<input type="number" min="1" max="1800000" value={spec.timeoutMs} readOnly={!edit} onChange={e => { if (draft) updateDraft({ ...draft, spec: { ...draft.spec, timeoutMs: Number(e.target.value) } }); }} /></label><label>预期退出码<input type="number" value={spec.expectedExitCode} readOnly={!edit} onChange={e => { if (draft) updateDraft({ ...draft, spec: { ...draft.spec, expectedExitCode: Number(e.target.value) } }); }} /></label></div>
        {edit && <div className="tv-actions"><Button onClick={() => { if (draft) updateDraft({ ...draft, spec: { ...draft.spec, args: [...draft.spec.args, ""] } }); }}>添加参数</Button></div>}
      </> : <Notice kind="warn">完整原计划不可读取，不能推定程序、参数或授权。</Notice>}<Notice>验证仅能读取候选的隔离副本，临时写入限独立 scratch；网络关闭。程序与 argv 必须精确匹配当前义务的方法。</Notice><ul className="tv-file-list">{finalFiles.map(file => <li key={file}>只读候选：{file}</li>)}<li>独立输出：stdout、stderr 与验证日志</li></ul>{edit && draft && <p className="tv-field-note">当前方法：{obligations.find(o => o.obligationId === draft.obligationId)?.methodRef ?? "不可读取"}</p>}<Binding plan={frozen} /></>,
      footer: edit ? <Button kind="primary" disabled={!canPrepare || busy || !draft?.installationId || !draft.spec.program || !draft.obligationId} busy={busy} onClick={() => { if (draft) void act("prepare", () => api.executionVerificationPrepare(projectId, taskId, draft.installationId, draft.obligationId, draft.spec, Date.now() + 30 * 60_000)); }}>复检并冻结计划</Button> : <Button onClick={close}>关闭</Button>,
    };
  }
  if (openDialog?.kind === "authorize") content = {
    title: "授权本次独立验证", subtitle: "此授权独立于实现计划；只覆盖当前验证计划。",
    body: <><div className="tv-facts"><Fact label="任务／尝试" value={`${taskId} / ${frozen?.context.attemptId ?? "未读取"}`} /><Fact label="程序与参数" value={frozen ? `${frozen.spec.program} · ${frozen.spec.args.length} 项` : "未读取"} /><Fact label="文件范围" value="候选副本只读，scratch 可写" /><Fact label="网络" value="关闭" /></div><Binding plan={frozen} /><label>授权有效期<select value={duration} onChange={e => setDuration(Number(e.target.value))}><option value={30}>30 分钟，不超过计划有效期</option><option value={10}>10 分钟，不超过计划有效期</option></select></label><Notice>授权或组件、源、产物失效后，原计划不能继续运行。运行期间撤回会先请求停止，确认退出前保持活动锁。</Notice><label className="tv-check"><input type="checkbox" checked={confirmed} onChange={e => setConfirmed(e.target.checked)} /><span>我确认只授权本任务、当前尝试和此精确计划的独立验证。</span></label></>,
    footer: <Button kind="primary" disabled={!canWrite || !samePlan || !confirmed || busy || !frozen || frozen.expiresAt <= Date.now()} busy={busy} onClick={() => { if (frozen) void act("authorize", () => api.executionVerificationAuthorize(projectId, taskId, frozen.planHash, Math.min(frozen.expiresAt, Date.now() + duration * 60_000))); }}>授予本次验证授权</Button>,
  };
  if (openDialog?.kind === "result") content = {
    title: state === "unknown" || state === "stale" ? "原次验证记录" : "本次验证结果", subtitle: "记录不会因读取或关闭而重放命令。",
    body: <><Notice kind={noticeKind}>{statusMessage}</Notice><div className="tv-facts"><Fact label="实际退出码" value={result?.proof?.exitCode ?? "未知"} /><Fact label="输出完整性" value={result?.proof?.outputComplete === true ? "已封存完整输出" : result?.proof?.outputComplete === false ? "不完整记录" : "未知"} /><Fact label="进程树停止" value={result?.proof?.treeStopped === true ? "已确认" : "尚未证明"} /><Fact label="预期退出码" value={frozen?.spec.expectedExitCode ?? "未读取"} /></div>{result && <p className="tv-small">原启动：{result.id} · {stamp(result.createdAt)} · 结束：{stamp(result.endedAt)}</p>}{result?.error && <Notice kind="fail">{result.error}</Notice>}<ul className="tv-file-list"><li>证据：{result?.evidenceId ?? "尚无已结算证据"}</li>{result?.logFiles?.files.length ? result.logFiles.files.map(file => <li key={file.relativeUri}>{file.relativeUri} · {file.sha256} · {file.bytes} 字节</li>) : <li>完整原始日志路径尚不可读取</li>}</ul>{result?.logFiles?.rootUri && <p className="tv-field-note">原始日志根：{result.logFiles.rootUri}</p>}<Binding plan={frozen} /></>, footer: <Button onClick={close}>关闭</Button>,
  };
  if (openDialog?.kind === "stop") content = {
    title: "撤回授权并停止验证", subtitle: `${taskId} · ${frozen?.context.attemptId ?? "未读取"}`,
    body: <><Notice kind="warn">撤回会请求终止本次验证进程树。提交成功只代表停止意图已记录；确认整树退出前不能重新运行。</Notice><Binding plan={frozen} /></>,
    footer: <Button kind="danger" disabled={!view?.canOperate || !frozen?.authorization || frozen.launch?.state !== "started" || currentPlan?.launch?.id !== frozen.launch?.id || !["running", "error"].includes(state) || busy} busy={busy} onClick={() => { if (frozen?.authorization) void act("stop", () => api.executionVerificationRevoke(projectId, taskId, frozen.planHash, frozen.authorization!.id)); }}>撤回授权并请求停止</Button>,
  };
  if (openDialog && review && ["visual", "final", "review"].includes(openDialog.kind)) {
    const visual = openDialog.kind === "visual", manual = openDialog.kind === "review";
    const choices = visual ? visualObligations : manual ? manualObligations : finalObligation ? [finalObligation] : [];
    content = {
      title: visual ? "登记成对视觉评审" : manual ? "登记人工与方法评审" : "审查最终差异",
      subtitle: "可信主窗口记录本次评审，AI 不能代签或自签命令通过。",
      body: <>
        <label>评审义务<select aria-label="评审义务" value={review.obligationId} disabled={!visual && !manual} onChange={e => open(openDialog.kind, e.target.value)}>{choices.map(o => <option key={o.obligationId} value={o.obligationId}>{o.obligationId} · {o.methodRef}</option>)}</select></label>
        {visual ? <>
          <label>视觉方法<select aria-label="视觉方法" value={review.visualMethod} onChange={e => updateReview({ visualMethod: e.target.value })}><option value="dynamicVisual">动态视觉 · UI-SCROLL-001</option><option value="visual">静态成对视觉（不能覆盖 UI-SCROLL-001）</option></select></label>
          <div className="tv-pair-grid"><div><label>设计证据（每行一个候选内相对路径）<textarea aria-label="设计证据（每行一个候选内相对路径）" value={review.design} onChange={e => updateReview({ design: e.target.value })} /></label></div><div><label>软件证据（顺序与设计逐项配对）<textarea aria-label="软件证据（顺序与设计逐项配对）" value={review.software} onChange={e => updateReview({ software: e.target.value })} /></label></div></div>
          <p className="tv-field-note">须引用当前候选根内的真实普通文件，宿主会重新核对摘要和配对。</p>
          <div className="tv-fields"><label>设计／软件视口宽<input type="number" value={review.width} onChange={e => updateReview({ width: e.target.value })} /></label><label>设计／软件视口高<input type="number" value={review.height} onChange={e => updateReview({ height: e.target.value })} /></label><label>缩放（千分比）<input type="number" value={review.scale} onChange={e => updateReview({ scale: e.target.value })} /></label><label>主题<select value={review.theme} onChange={e => updateReview({ theme: e.target.value })}><option value="light">浅色</option><option value="dark">深色</option></select></label><label className="full">场景编号<input value={review.scenario} onChange={e => updateReview({ scenario: e.target.value })} /></label><label className="full">同源夹具摘要<input value={review.fixture} onChange={e => updateReview({ fixture: e.target.value })} /></label></div>
          <Notice>动态视觉至少三组同条件成对序列，覆盖初始、滚动和停止；静态视觉按所选精确方法。连续滚动、嵌套隔离及草稿／焦点／选区保持仍须在评审摘要中逐项核对。</Notice>
        </> : manual ? <Notice>逐条审阅当前义务规定的实际证据，保留精确方法和完整分母。人工评审不能签署命令或替代成对视觉。</Notice> : <>
          <p className="tv-muted">当前变更和封存产物必须全部纳入审查。</p>
          {finalFiles.length ? <ul className="tv-file-list" aria-label="最终审查文件">{finalFiles.map(file => <li key={file}>{file}</li>)}</ul> : <Notice kind="warn">当前完整封存清单不可读取，最终审查保持阻断。</Notice>}
          <Notice>补丁覆盖跟踪文件的修改和删除；新增文件逐个引用。缺项、越界或敏感内容仍会阻断交付。</Notice>
        </>}
        <Binding plan={frozen} context={currentContext} artifactManifestHash={view?.delivery?.artifactManifestHash} />
        <label>评审结果<select aria-label="评审结果" value={review.outcome} onChange={e => updateReview({ outcome: e.target.value })}><option value="not-run">未执行</option><option value="passed">通过</option><option value="failed">失败</option><option value="unknown">未知</option></select></label>
        <label>实际观察与结论<textarea aria-label="实际观察与结论" placeholder="记录逐项观察、环境及证据；未执行项保持未执行。" value={review.summary} onChange={e => updateReview({ summary: e.target.value })} /></label>
        <label>未解决差异（每行一项）<textarea aria-label="未解决差异（每行一项）" placeholder="有未解决差异时不能登记通过。" value={review.differences} onChange={e => updateReview({ differences: e.target.value })} /></label>
        <label className="tv-check"><input type="checkbox" checked={review.confirmed} onChange={e => updateReview({ confirmed: e.target.checked })} /><span>我已实际审阅这些当前证据，确认以上结论和未解决差异。</span></label>
      </>,
      footer: <Button kind="primary" disabled={!canWrite || !sameBinding || !review.confirmed || busy || !choices.length} busy={busy} onClick={() => saveReview(visual ? "visual" : manual ? "review" : "final")}>保存本次可信评审</Button>,
    };
  }

  const required = obligations.filter(o => o.applicability === "required");
  const passed = required.filter(o => o.outcome === "passed" && !o.blockers.length).length;
  const visualPassed = visualObligations.every(o => o.outcome === "passed" && !o.blockers.length);
  const manualPassed = manualObligations.every(o => o.outcome === "passed" && !o.blockers.length);
  const finalPassed = finalObligation?.outcome === "passed" && !finalObligation.blockers.length;
  const mainActions = state === "error" ? <><Button onClick={() => setRefresh(n => n + 1)}>重新读取状态</Button>{currentPlan?.launch?.state === "started" && view?.canOperate && <Button kind="danger" disabled={busy} onClick={() => open("stop")}>撤回授权并停止</Button>}</>
    : state === "unknown" ? <Button onClick={() => open("result")}>查看原次记录</Button>
    : state === "stale" ? <><Button onClick={() => open("result")}>查看失效记录</Button><Button kind="primary" disabled={!canPrepare || busy} onClick={() => open("prepare")}>复检并准备新计划</Button></>
    : ["running", "stopping"].includes(state) ? <><Button onClick={() => open("plan")}>查看计划</Button><Button kind="danger" disabled={state === "stopping" || busy} onClick={() => open("stop")}>撤回授权并停止</Button></>
    : state === "authorized" ? <><Button onClick={() => open("plan")}>查看计划</Button><Button kind="primary" disabled={!!pending || runs.has(scope) || !canWrite || currentPlan?.canRun !== true} busy={pending === "run"} onClick={() => { if (currentPlan?.authorization) void act("run", () => api.executionVerificationRun(projectId, taskId, currentPlan.planHash, currentPlan.authorization!.id), true); }}>运行本次验证</Button></>
    : ["unauthorized", "expired"].includes(state) ? <><Button onClick={() => open("plan")}>查看计划</Button><Button kind="primary" disabled={!canWrite || busy} onClick={() => open("authorize")}>复检并授权本次验证</Button></>
    : state === "reviewOnly" ? null
    : currentPlan && !["evidenceOnly", "loading"].includes(state) ? <><Button onClick={() => open("plan")}>查看计划</Button><Button onClick={() => open("result")}>查看本次结果</Button>{canPrepare && <Button kind="primary" disabled={busy} onClick={() => open("prepare")}>准备下一验证计划</Button>}{state === "noPermission" && <Button kind="primary" disabled onClick={() => {}}>准备验证计划</Button>}</>
    : <Button kind="primary" disabled={!canPrepare || busy} onClick={() => open("prepare")}>准备验证计划</Button>;

  return <div className="task-verification" data-ui-version="UI-CR107-FEAT020-v2" data-state={state}>
    <section className="tv-panel" aria-label="独立验证"><header className="tv-section-head"><h2>独立验证</h2><Badge label={status} kind={badgeKind} /></header><div role="status"><Notice kind={noticeKind}>{statusMessage}</Notice></div>{readError && <Notice kind="fail">{readError}</Notice>}{opError && !openDialog && <Notice kind="fail">{opError}</Notice>}{view?.deliveryError && <Notice kind="warn">{view.deliveryError}</Notice>}
      <div className="tv-installation"><div><strong>{installation?.valid ? "受管验证环境" : installation ? "验证环境身份不合格" : "验证环境未登记"}</strong><p className="tv-small">{installation?.valid ? `Codex CLI / MXC · ${installation.version} · 身份核验通过` : "先核验本机受管验证组件的身份，再准备验证计划。"}</p></div><Button disabled={!view || !!readError || busy || noReplay && !installation?.valid} onClick={() => open("installation")}>{installation?.valid ? "查看环境" : "登记验证环境"}</Button></div>
      <div className="tv-section-head"><h3>本任务的验证项</h3><span className="tv-small">{view?.delivery ? `${passed} / ${required.length} 项通过` : "完整义务尚不可读取"}</span></div><div className="tv-obligations" aria-label="本任务完整验证义务" tabIndex={0}>{obligations.map(o => { const valid = !o.blockers.length; const [label, kind] = valid ? outcomes[o.outcome] ?? ["未执行", ""] : [o.outcome === "passed" ? "已失效" : "阻断", "warn"]; return <div className="tv-obligation" key={o.obligationId}><strong>{metadata.find(m => m.obligationId === o.obligationId)?.text ?? o.obligationId}</strong><Badge label={label} kind={kind} /><p>{o.obligationId} · {isCommand(o) ? "精确命令验证" : o.methodRef ?? "缺少验证方法"}{o.applicability !== "required" ? " · 不适用" : ""}</p>{o.blockers.length > 0 && <p>{o.blockers.join("；")}</p>}</div>; })}</div>
      {currentPlan && <div className="tv-plan-summary"><div className="tv-section-head"><h3>本次验证计划</h3><Badge label={currentPlan.authorization?.state === "active" && currentPlan.authorization.revokedAt == null ? "独立授权有效" : currentPlan.authorization?.state === "expired" ? "授权过期" : "未获得有效授权"} kind={currentPlan.authorization?.state === "active" && currentPlan.authorization.revokedAt == null ? "run" : "warn"} /></div><p className="tv-small">{programs.find(p => p.program === currentPlan.spec.program)?.label ?? "原计划精确程序"} · 参数 {currentPlan.spec.args.length} 项 · 工作目录：{currentPlan.spec.cwdRelative || "候选根目录"} · 超时 {currentPlan.spec.timeoutMs / 1000} 秒 · 预期退出码 {currentPlan.spec.expectedExitCode}</p><p className="tv-small" title={currentPlan.planHash}>{currentPlan.planHash.slice(0, 19)}… · 源与产物版本已冻结</p></div>}
      <div className="tv-actions">{mainActions}</div>
    </section>
    <section className="tv-panel" aria-label="交付评审">
      <header className="tv-section-head"><h2>交付评审</h2><Badge label={manualPassed && visualPassed && finalPassed ? "当前评审通过" : "仍需评审"} kind={manualPassed && visualPassed && finalPassed ? "ok" : ""} /></header>
      <p className="tv-muted">检查当前候选的完整差异和证据。评审记录与本次源、设计和产物版本绑定。</p>
      <div className="tv-review-items">
        {[...manualObligations, ...visualObligations].map(o => <div className="tv-review-item" key={o.obligationId}><div><strong>{metadata.find(m => m.obligationId === o.obligationId)?.text ?? o.obligationId}</strong><p className="tv-small">{o.obligationId} · {o.methodRef}</p></div><Badge label={o.outcome === "passed" ? "通过" : o.outcome === "failed" ? "失败" : o.outcome === "unknown" ? "未知" : isVisual(o) ? "待评审" : "未执行"} kind={o.outcome === "passed" ? "ok" : isVisual(o) ? "violet" : ""} /></div>)}
        <div className="tv-review-item"><div><strong>当前候选的最终差异审查</strong><p className="tv-small">{finalObligation ? `${finalObligation.obligationId} · ${finalObligation.methodRef}` : "当前最终审查合同不可读取"}</p></div><Badge label={finalPassed ? "通过" : "待审查"} kind={finalPassed ? "ok" : ""} /></div>
      </div>
      <div className="tv-actions"><Button disabled={!canWrite || !manualObligations.length || busy} onClick={() => open("review")}>登记人工与方法评审</Button><Button disabled={!canWrite || !visualObligations.length || busy} onClick={() => open("visual")}>登记成对视觉证据</Button><Button disabled={!canWrite || !finalObligation || busy} onClick={() => open("final")}>审查最终差异</Button></div>
      {view?.delivery?.blockers.length ? <details className="tv-binding"><summary>当前交付阻断</summary><ul className="tv-file-list">{view.delivery.blockers.map((b, i) => <li key={i}>{b}</li>)}</ul></details> : null}
    </section>
    <section className="tv-panel" aria-label="验证记录"><header className="tv-section-head"><h2>验证记录</h2><span className="tv-small">历史保留，当前有效性会复检</span></header><ol className="tv-history" aria-label="验证历史记录" tabIndex={0}>{view?.history.length ? view.history.map(h => { const [label, kind] = outcomes[h.outcome] ?? ["历史", ""]; return <li key={h.id}><time className="tv-small" dateTime={new Date(h.createdAt).toISOString()}>{new Date(h.createdAt).toLocaleTimeString("zh-CN", { hour: "2-digit", minute: "2-digit", hour12: false })}</time><span>{h.summary}</span><Badge label={label} kind={kind} /><p>{h.detail}</p></li>; }) : <li><span /><span className="tv-muted">尚无独立验证记录。</span></li>}</ol></section>
    {content && <Dialog title={content.title} subtitle={content.subtitle} close={close} footer={content.footer}>{content.body}{bodyError}</Dialog>}
  </div>;
}
