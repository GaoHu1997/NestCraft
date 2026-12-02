import { useCallback, useEffect, useRef, useState, type ReactNode } from "react";
import * as api from "@/api";
import { readEvidenceJournals, saveEvidenceJournal, queryEvidenceRequest, withEvidenceJournalLock, type EvidenceStartJournal } from "./evidencePhaseRecovery";
import "./evidence-phase.css";

type Props = { projectId: string; taskId: string; active?: boolean };
type Stage = api.EvidenceStage;
const STAGES: { id: Stage; title: string; subtitle: string; description: string }[] = [
  { id: "designGate", title: "设计就绪审查", subtitle: "需求 · 设计 · AC 快照", description: "审查每项规格是否完整可验证，原行为 AC 另行验证。" },
  { id: "artifactDelivery", title: "产物验证", subtitle: "原候选 · 原执行回执", description: "引用原执行者已封存候选，独立证据交给原交付门禁重新评估。" },
  { id: "integratedReview", title: "集成审查", subtitle: "真实集成记录 · 消费基线", description: "需要真实集成记录、候选验证基线与消费快照。本阶段不执行合并。" },
];
const message = (error: unknown) => error instanceof Error ? error.message : String(error);
const hashOf = (p: api.EvidencePlanProjection) => p.plan?.planHash ?? p.planHash ?? "";
const packageKey = (p: api.EvidenceTaskPackage) => `${p.id}/${p.revision}`;
const localDate = (value: number) => { const d = new Date(value); return Number.isFinite(value) ? new Date(value - d.getTimezoneOffset() * 60000).toISOString().slice(0, 16) : ""; };
const labelOf = (status: string) => ({ passed: "通过", failed: "失败", "not-run": "未运行", unknown: "未知", blocked: "阻塞", started: "待决定", cancelled: "已取消", invalidated: "当前失效", "not-delivered": "未发生", "not-accepted": "未验收", "not-released": "未发布" }[status] ?? status);
function Badge({ children, tone = "" }: { children: ReactNode; tone?: string }) { return <span className={`badge ${tone}`}>{children}</span>; }
function Facts({ rows }: { rows: [string, ReactNode][] }) { return <dl className="facts">{rows.map(([name, value]) => <div key={name}><dt>{name}</dt><dd>{value}</dd></div>)}</dl>; }
function Modal({ title, caption, children, actions, close }: { title: string; caption: string; children: ReactNode; actions?: ReactNode; close: () => void }) {
  const ref = useRef<HTMLDialogElement>(null);
  useEffect(() => {
    const dialog = ref.current!; const previous = document.activeElement;
    dialog.showModal();
    return () => { dialog.close(); if (previous instanceof HTMLElement && previous.isConnected) previous.focus({ preventScroll: true }); };
  }, []);
  return <dialog ref={ref} className="ep-dialog" onCancel={event => { event.preventDefault(); close(); }}><div className="dialog-shell"><header><div><h2>{title}</h2><p className="muted">{caption}</p></div><button type="button" aria-label="关闭弹窗" onClick={close}>×</button></header><div className="dialog-main" tabIndex={0}>{children}</div><footer className="actions">{actions ?? <button type="button" onClick={close}>关闭</button>}</footer></div></dialog>;
}
export function TaskEvidencePhase(props: Props) { return <EvidencePhaseBody key={`${props.projectId}:${props.taskId}`} {...props} />; }
function EvidencePhaseBody({ projectId, taskId, active = true }: Props) {
  const [snapshot, setSnapshot] = useState<api.EvidenceTaskProjection | null>(null);
  const [stage, setStage] = useState<Stage>("designGate");
  const [selectedHash, setSelectedHash] = useState("");
  const [draft, setDraft] = useState<api.EvidencePreparedPlan | null>(null);
  const [newPreparation, setNewPreparation] = useState(false);
  const [selectedPackage, setSelectedPackage] = useState("");
  const [expiry, setExpiry] = useState(() => localDate(Date.now() + 24 * 60 * 60 * 1000));
  const [loading, setLoading] = useState(true);
  const [readFailed, setReadFailed] = useState(false);
  const [busy, setBusy] = useState("");
  const [error, setError] = useState("");
  const [journals, setJournals] = useState<EvidenceStartJournal[]>([]);
  const [storageError, setStorageError] = useState("");
  const [modal, setModal] = useState<"confirm" | "check" | "proof" | "source" | "revoke" | null>(null);
  const [check, setCheck] = useState<api.EvidenceStageCheck | null>(null);
  const [sourceText, setSourceText] = useState("");
  const [sourceTitle, setSourceTitle] = useState("");
  const [consent, setConsent] = useState(false);
  const [decision, setDecision] = useState("");
  const [observation, setObservation] = useState("");
  const [reference, setReference] = useState("");
  const [outcome, setOutcome] = useState<api.EvidenceProofInput["outcome"] | "blocked" | "">("");
  const [finding, setFinding] = useState("");
  const alive = useRef(true), serial = useRef(0), operation = useRef(false);
  const stageRef = useRef(stage); stageRef.current = stage;
  const readJournals = useCallback(() => {
    try { const next = readEvidenceJournals(projectId, taskId); if (alive.current) { setJournals(next); setStorageError(""); } return next; }
    catch (e) { if (alive.current) setStorageError(message(e)); return null; }
  }, [projectId, taskId]);
  const refresh = useCallback(async (explicit = false) => {
    const id = ++serial.current; setLoading(true);
    try {
      const next = await api.executionEvidenceGet(projectId, taskId);
      if (!alive.current || id !== serial.current) return null;
      if (next.projectId !== projectId || next.taskId !== taskId) throw new Error("状态不属于当前任务，拒绝覆盖。");
      setSnapshot(next); setReadFailed(false); if (explicit) setError(""); readJournals();
      return next;
    } catch (e) { if (alive.current && id === serial.current) { setReadFailed(true); setError(previous => previous ? `${previous}；状态复核失败：${message(e)}` : message(e)); } return null; }
    finally { if (alive.current && id === serial.current) setLoading(false); }
  }, [projectId, taskId, readJournals]);
  useEffect(() => { alive.current = true; if (active) { readJournals(); void refresh(); } return () => { alive.current = false; serial.current++; }; }, [active, refresh, readJournals]);
  useEffect(() => {
    const changed = () => { readJournals(); };
    window.addEventListener("storage", changed);
    return () => window.removeEventListener("storage", changed);
  }, [readJournals]);
  const projection = newPreparation ? null : snapshot?.plans.find(p => hashOf(p) === selectedHash) ?? (!selectedHash ? snapshot?.plans.find(p => p.plan?.immutablePlan.request.stage === stage) : null) ?? null;
  const prepared = draft ?? projection?.plan ?? null;
  const plan = prepared?.immutablePlan ?? null;
  const planHash = prepared?.planHash ?? (projection ? hashOf(projection) : "");
  const pkg = (selectedPackage ? snapshot?.packages.find(p => packageKey(p) === selectedPackage) : snapshot?.packages.find(p => p.current) ?? snapshot?.packages[0]) ?? null;
  const currentRun = projection?.runs[0] ?? null;
  const auth = projection?.authorizations.find(a => a.current && a.expiresAt > Date.now()) ?? null;
  const allObligations = plan?.sourceObligationManifest ?? [];
  const checks = plan?.checks ?? [];
  const otherObligations = allObligations.filter(o => o.owner !== snapshot?.storyId);
  const pendingRequests = journals.filter(j => j.status === "pending");
  const unknownTask = snapshot?.plans.some(p => p.runs.some(r => ["unknown", "started"].includes(r.run.state))) ?? false;
  const blockers = [...new Set([...(snapshot?.blockers ?? []), ...(projection?.blockers ?? []), ...(pkg?.blockers ?? []), ...(stage === "integratedReview" ? [snapshot?.unsupportedStages.integratedReview ?? "INTEGRATED_BASELINE_UNAVAILABLE"] : [])])];
  const canOperate = !!snapshot?.canOperate && !loading && !readFailed && !busy;
  const livePlan = !!plan && (draft ? true : !!projection?.currentInputs) && blockers.length === 0;
  const canPrepareNew = !!projection && !draft && !unknownTask && (!!currentRun || !projection.currentInputs || (!auth && projection.authorizations.length > 0));
  const canWrite = canOperate && livePlan && !!auth && currentRun?.run.state === "started" && pendingRequests.length === 0 && !storageError;
  const chosenStage = STAGES.find(s => s.id === stage)!;
  const runAction = async (name: string, action: () => Promise<void>) => {
    if (operation.current || !snapshot?.canOperate || readFailed || loading) return;
    operation.current = true; setBusy(name); setError("");
    try { await action(); } catch (e) { if (alive.current) { setError(message(e)); await refresh(); } }
    finally { operation.current = false; if (alive.current) setBusy(""); }
  };
  const switchStage = (next: Stage) => { if (busy) return; setStage(next); setDraft(null); setSelectedHash(""); setNewPreparation(false); setModal(null); setConsent(false); setDecision(""); };
  const beginNewPlan = () => {
    if (!canOperate || unknownTask || pendingRequests.length || storageError || snapshot?.blockers.length) return;
    const currentPackage = snapshot?.packages.find(p => p.current);
    if (!currentPackage) { setError("没有当前有效工作包，补齐来源与确认工作包后再准备新计划。"); return; }
    let nextExpiry = localDate(Date.now() + 24 * 60 * 60 * 1000);
    while (snapshot?.plans.some(p => p.plan?.immutablePlan.request.stage === stage && localDate(p.plan.immutablePlan.request.expiresAt) === nextExpiry)) {
      nextExpiry = localDate(new Date(nextExpiry).getTime() + 60_000);
    }
    setNewPreparation(true); setDraft(null); setSelectedHash(""); setSelectedPackage(packageKey(currentPackage)); setExpiry(nextExpiry); setError(""); setModal(null); setConsent(false); setDecision("");
  };
  const prepare = () => runAction("prepare", async () => {
    if (!pkg?.current || blockers.length || pendingRequests.length || storageError || unknownTask) throw new Error("来源、请求或原运行尚未收敛，不能准备新计划。");
    const expiresAt = new Date(expiry).getTime(); if (!Number.isFinite(expiresAt) || expiresAt <= Date.now()) throw new Error("计划截止时间必须有效且晚于当前时间。");
    const value = await api.executionEvidencePrepare({ projectId, taskId, packageId: pkg.id, expectedPackageRevision: pkg.revision, expectedManifestHash: pkg.sourceManifestHash, stage, expiresAt });
    if (newPreparation && snapshot?.plans.some(p => hashOf(p) === value.planHash)) throw new Error("准备返回的是已有计划身份；请选择新的独立期限与当前范围，不重新授权旧运行。");
    if (!alive.current) return; setDraft(value); setSelectedHash(value.planHash); setConsent(false);
  });
  const confirm = () => runAction("confirm", async () => {
    if (!draft || !livePlan || !consent || !decision.trim()) throw new Error("需核对完整范围并记录本次独立决定。");
    const hash = draft.planHash;
    await api.executionEvidenceConfirm(draft.immutablePlan.request, hash, draft.evidenceBindingHash, draft.immutablePlan.taskGuard.fence, decision.trim());
    if (!alive.current) return; setDraft(null); setSelectedHash(hash); setNewPreparation(false); setModal(null); setConsent(false); await refresh();
  });
  const start = () => runAction("start", async () => {
    if (!prepared || !livePlan || !auth || currentRun || unknownTask || pendingRequests.length || storageError) throw new Error("独立授权、当前来源或原启动请求未就绪。");
    await withEvidenceJournalLock(projectId, taskId, async () => {
      const old = readJournals(); if (!old || old.some(j => j.status === "pending" || (j.planHash === planHash && j.authorizationId === auth.id))) throw new Error("原请求仍需对账，不能再次启动。");
      const journal: EvidenceStartJournal = { projectId, taskId, planHash, authorizationId: auth.id, requestId: crypto.randomUUID(), binding: prepared.evidenceBindingHash, status: "pending" };
      saveEvidenceJournal(journal); readJournals();
      const value = await api.executionEvidenceStart(projectId, taskId, planHash, auth.id, journal.requestId, journal.binding);
      if (!value.runId || !Number.isSafeInteger(value.revision) || !["started", "passed", "failed", "blocked", "unknown", "cancelled", "invalidated"].includes(value.state)) throw new Error("启动回执身份缺失；保留原请求待核对。");
      saveEvidenceJournal({ ...journal, status: "resolved", runId: value.runId }, journal);
    });
    if (alive.current) { readJournals(); await refresh(); }
  });
  const recover = async () => {
    if (operation.current || loading) return; operation.current = true; setBusy("recover"); setError("");
    try {
      await withEvidenceJournalLock(projectId, taskId, async () => {
        const records = readJournals(); if (!records) throw new Error("无法读取原请求，保持锁定。");
        for (const journal of records.filter(j => j.status === "pending")) {
          const result = await queryEvidenceRequest(journal);
          if (!result.run) throw new Error(`原请求 ${journal.requestId} 尚无确定回执；保持未知，不重放。`);
          saveEvidenceJournal({ ...journal, status: "resolved", runId: result.run.runId }, journal);
        }
      });
      if (alive.current) { readJournals(); await refresh(); }
    } catch (e) { if (alive.current) setError(message(e)); }
    finally { operation.current = false; if (alive.current) setBusy(""); }
  };
  const record = () => runAction("record", async () => {
    if (!canWrite || !check || plan?.request.stage !== "designGate" || check.methodRef !== "manual:specification-readiness-v1" || !observation.trim() || !reference.trim() || !outcome || (outcome === "passed" && finding.trim())) throw new Error("当前规格决定不完整或与阶段方法不符。");
    if (outcome === "blocked" && !finding.trim()) throw new Error("阻塞决定必须保留具体 Finding。");
    await api.executionEvidenceAppend(projectId, taskId, currentRun!.run.runId, currentRun!.run.revision, { stageCheckId: check.id, methodRef: check.methodRef, outcome: outcome === "blocked" ? "not-run" : outcome, summary: observation.trim(), decisionRef: reference.trim(), openFindings: finding.trim() ? [finding.trim()] : [] });
    if (alive.current) { setModal(null); await refresh(); }
  });
  const importProof = () => runAction("import", async () => {
    const proof = projection?.importableProofs.find(p => p.stageCheckId === check?.id);
    if (!canWrite || !check || stage !== "artifactDelivery" || !proof?.available) throw new Error("当前没有可导入的原受信证明。");
    await api.executionEvidenceImport(projectId, taskId, currentRun!.run.runId, currentRun!.run.revision, check.id);
    if (alive.current) { setModal(null); await refresh(); }
  });
  const settle = () => runAction("settle", async () => {
    if (!canWrite || !plan) throw new Error("当前运行与来源未就绪。");
    await api.executionEvidenceSettle(projectId, taskId, currentRun!.run.runId, currentRun!.run.revision, plan.inputBindingHash);
    if (alive.current) await refresh();
  });
  const revoke = () => runAction("revoke", async () => {
    const original = auth ?? projection?.authorizations[0]; if (!original || !planHash || !decision.trim()) throw new Error("撤回必须绑定原授权并说明原因。");
    await api.executionEvidenceRevoke(projectId, taskId, planHash, original.id, decision.trim());
    if (alive.current) { setModal(null); await refresh(); }
  });
  const readSource = (source: api.EvidenceSourceBytes) => runAction("source", async () => {
    if (!auth || !livePlan) throw new Error("冻结来源读取需要原有效授权与当前输入。");
    const bytes = await api.executionEvidenceReadSource(projectId, taskId, planHash, auth.id, source.relativeUri, source.byteHash);
    if (alive.current) { setSourceTitle(source.relativeUri); setSourceText(new TextDecoder("utf-8", { fatal: true }).decode(new Uint8Array(bytes))); setModal("source"); }
  });
  const openCheck = (item: api.EvidenceStageCheck) => { setCheck(item); setObservation(""); setReference(""); setOutcome(""); setFinding(""); setModal(stage === "designGate" ? "check" : "proof"); };
  const closeModal = () => { if (!busy) setModal(null); };
  const sourceList = <div className="source-list" tabIndex={0}>{plan?.sources.map(s => <div className="source-item" key={s.relativeUri}><strong>{s.relativeUri}</strong><span>版本 {s.sourceHash} · {s.bytes} bytes</span><p>精确字节 {s.byteHash}</p><div className="source-actions"><button type="button" onClick={() => void readSource(s)} disabled={!canOperate || !auth || !livePlan}>读取冻结正文</button></div></div>) ?? <p className="muted">准备计划后显示真实来源与精确版本。</p>}</div>;
  const stagePassed = currentRun?.stageChecks.filter(c => c.outcome === "passed").length ?? 0;
  const behaviorPassed = currentRun?.sourceAcVerification.filter(c => c.outcome === "passed").length ?? 0;
  const fullList = (confirming = false) => <><h3 className="ep-scope-title">本任务 · {snapshot?.storyId ?? taskId} · {checks.length} 项{confirming ? "本次授权" : "可签"}</h3>{checks.map(item => {
    const obligation = allObligations.find(o => o.id === item.obligationId);
    const fact = currentRun?.stageChecks.find(c => c.id === item.id);
    const behavior = currentRun?.sourceAcVerification.find(c => c.sourceObligationId === item.obligationId);
    return <div className="obligation" data-scope="task" data-obligation={item.obligationId} key={item.id}><div><strong>{item.obligationId}</strong><p>原方法 {obligation?.behaviorMethodRef ?? "无"} · {obligation?.applicability === "required" ? "必需" : obligation?.applicability ?? "必需"} · 阶段方法 {item.methodRef}</p></div>{confirming ? <Badge>本次授权</Badge> : <button type="button" data-review={item.id} onClick={() => openCheck(item)} disabled={stage === "designGate" ? !canWrite : !canOperate}>{stage === "designGate" ? "审查本项" : "查看并导入原证明"}</button>}<p className="source-outcome">阶段：{labelOf(fact?.outcome ?? "not-run")} · 原 AC：{labelOf(behavior?.outcome ?? "not-run")}</p></div>;
  })}<h3 className="ep-scope-title">工作包其他 Story · {otherObligations.length} 项 · 仅查看</h3>{otherObligations.map(o => <div className="obligation" data-scope="package" data-obligation={o.id} key={o.id}><div><strong>{o.id} · {o.owner}</strong><p>原方法 {o.behaviorMethodRef ?? "无"} · {o.applicability === "required" ? "必需" : o.applicability}{o.basisRef ? ` · 依据 ${o.basisRef}` : ""}</p></div><Badge>仅查看</Badge><p className="source-outcome">不在本任务阶段决定范围，原行为状态未读取。</p></div>)}</>;
  if (!active) return null;
  return <section className="evidence-phase ep-app ep-embedded" data-ui-version="UI-CR107-FEAT020-PHASE-EMBED-v2.3-CONTRACT" aria-label="阶段证据"><div className="ep-workspace"><aside className="ep-aside"><h2>阶段证据</h2><p className="muted">基于受检来源审查，结果按阶段记录</p><nav className="ep-stage-nav" aria-label="阶段证据阶段">{STAGES.map(s => <button type="button" key={s.id} aria-current={s.id === stage ? "page" : undefined} disabled={!!busy} onClick={() => switchStage(s.id)}><strong>{s.title}</strong><small>{s.subtitle}</small></button>)}</nav><div className="ep-package"><small>{pkg?.id ?? "未选择工作包"}{pkg ? ` · 修订 ${pkg.revision}` : ""}</small><strong>{snapshot?.featureId ?? "当前特性"}</strong><p>整包 {plan ? `${allObligations.length} 项` : "尚未编译"}<br />本任务 {snapshot?.storyId ?? taskId} · {checks.length} 项可签，其余仅查看</p></div><p className="muted">本阶段不创建 Task、进程、业务制品或验收记录。</p></aside><section className="ep-detail" tabIndex={-1} aria-label="阶段证据详情"><header className="ep-title"><div><small>{snapshot?.featureId ?? ""} · {taskId} · {snapshot?.storyId ?? ""}</small><h1>{chosenStage.title}</h1><p className="muted">{chosenStage.description}</p></div><Badge tone={readFailed ? "fail" : currentRun?.run.state === "passed" ? "ok" : ""}>{loading ? "读取中" : readFailed ? "读取失败" : currentRun ? labelOf(currentRun.run.state) : draft ? "待确认" : auth ? "待审查" : "未准备"}</Badge></header>
      <div className="ep-notices">
        {!snapshot && !readFailed && <p className="notice">正在读取本任务的工作包与阶段证据。</p>}
        {error && <p className="notice fail" role="alert">{error}</p>}
        {storageError && <p className="notice fail" role="alert">{storageError}</p>}
        {newPreparation && <p className="notice">正在准备新的独立计划。选择当前有效工作包和新的截止时间，重新编译、核对并确认；原计划保留在历史中。未知请求或活动运行不得进入此流程。</p>}
        {!snapshot?.canOperate && snapshot && <p className="notice warn">当前窗口只读，确认、提交和撤回不可用。</p>}
        {blockers.length > 0 && <p className="notice warn">{blockers.join("；")}</p>}
        {pendingRequests.length > 0 && <p className="notice warn">原启动响应未知，保留 {pendingRequests.map(j => j.requestId).join("、")}；只核对原请求，不重新启动。<button type="button" onClick={() => void recover()} disabled={!!busy || loading}>核对原请求</button></p>}
        <div className="actions"><button type="button" onClick={() => void refresh(true)} disabled={!!busy || loading}>刷新只读状态</button></div>
      </div>
      <section className="panel"><header><h2>受检对象与来源</h2><Badge>{plan?.subject.kind === "sealedArtifactCandidate" ? "原封存候选" : "需求 / 设计快照"}</Badge></header><Facts rows={plan?.subject.kind === "sealedArtifactCandidate" ? [["候选清单", plan.subject.artifacts.manifestHash], ["执行者回执", plan.subject.workerReceiptHash], ["原交付绑定", plan.subject.deliveryBindingHash], ["消费基线", plan.subject.context.consumedBaseline ?? "无"]] : [["快照身份", plan?.subject.snapshotHash ?? "尚未准备"], ["业务产物修订", "无"], ["执行者回执", "无"], ["消费基线", "无"]]} /><details><summary>查看完整来源与冻结版本 <span className="muted">{plan?.sources.length ?? 0} 个来源</span></summary>{sourceList}</details><p className="muted">原 AC 的业务验证方法保留，阶段就绪审查不会替代行为验证。</p></section>
      <section className="panel"><header><h2>本阶段计划</h2><Badge>{auth ? "独立授权有效" : "尚无当前授权"}</Badge></header><div className="ep-plan-inputs"><label className="field">当前工作包<select value={pkg ? packageKey(pkg) : ""} onChange={e => { setSelectedPackage(e.target.value); setDraft(null); setSelectedHash(""); }} disabled={!canOperate || !!plan}>{!snapshot?.packages.length && <option value="">尚无已确认工作包</option>}{snapshot?.packages.map(p => <option key={packageKey(p)} value={packageKey(p)}>{p.id} · 修订 {p.revision}{p.current ? "" : " · 当前失效"}</option>)}</select></label><label className="field">本计划截止时间<input type="datetime-local" value={plan ? localDate(plan.request.expiresAt) : expiry} onChange={e => setExpiry(e.target.value)} disabled={!canOperate || !!plan} /></label></div><Facts rows={[["阶段计划", planHash || "尚未准备"], ["确认范围", `${stage} · 本任务 ${checks.length} 项 · 整包 ${allObligations.length} 项保留`], ["权限边界", `仅阶段证据命名空间 · 只授权 ${snapshot?.storyId ?? taskId} · 不写业务源码`], ["期限 / 用量", plan ? `${localDate(plan.request.expiresAt).replace("T", " ")} · 用量未知` : "待单独确认 · 不继承开发授权"]]} /><div className="actions"><button type="button" onClick={() => void prepare()} disabled={!canOperate || !pkg?.current || blockers.length > 0 || unknownTask || pendingRequests.length > 0 || !!storageError || !!plan}>准备阶段计划</button><button type="button" className="primary" onClick={() => { setDecision(""); setConsent(false); setModal("confirm"); }} disabled={!canOperate || !draft || !livePlan}>核对并确认计划</button><button type="button" className="primary" onClick={() => void start()} disabled={!canOperate || !auth || !!draft || !livePlan || !!currentRun || unknownTask || pendingRequests.length > 0 || !!storageError}>{stage === "designGate" ? "开始逐项审查" : "开始复核原证明"}</button><button type="button" className="danger" onClick={() => { setDecision(""); setModal("revoke"); }} disabled={!canOperate || !projection?.authorizations.length}>撤回独立授权</button>{canPrepareNew && <button type="button" onClick={beginNewPlan} disabled={!canOperate || pendingRequests.length > 0 || !!storageError || !!snapshot?.blockers.length || !snapshot?.packages.some(p => p.current)}>准备新的独立计划</button>}</div></section>
      <section className="panel"><header><h2>完整义务与逐项审查</h2><span className="muted">工作包 {allObligations.length} 项 · 本任务 {checks.length} 项 · 已通过 {stagePassed}</span></header><p className="muted">{stage === "designGate" ? "当前任务逐项审查规格、方法和预期；工作包其他 Story 保留完整清单但仅查看，原行为方法独立保留。" : "仅导入当前任务的原受信证明；其他 Story 只读，命令、人工、视觉和最终差异不在本窗口重新签署。"}</p><div className="obligations" tabIndex={0} aria-label="工作包完整义务">{plan ? fullList() : <p className="muted">准备真实计划后读取完整义务；未读取的清单不被视为零项通过。</p>}</div><div className="actions"><button type="button" className="primary" onClick={() => void settle()} disabled={!canWrite}>汇总本阶段</button></div></section>
      <section className="panel"><header><h2>结果与验收</h2><Badge>分别记录</Badge></header><Facts rows={[["本阶段结论", `${currentRun ? labelOf(currentRun.stageConclusion) : "未运行"} · ${stagePassed} / ${checks.length} 项`], ["原行为 AC", `${behaviorPassed} / ${currentRun?.sourceAcVerification.length ?? checks.length} 项 · ${stage === "designGate" ? "未运行" : "原证据独立评估"}`], ["工作包全集", `${allObligations.length} 项 · 其他 ${otherObligations.length} 项只读`], ["技术交付", labelOf(currentRun?.technicalDeliveryStatus ?? "not-delivered")], ["Story 验收 / 发布", `${labelOf(currentRun?.storyAcceptanceStatus ?? "not-accepted")} / ${labelOf(currentRun?.releaseStatus ?? "not-released")}`], ["用量", currentRun?.usage == null ? "未知 · 本阶段未发起模型调用" : currentRun.usage]]} /><p className="notice">阶段通过只证明本阶段已审查；原 AC、Task 技术结算、Story 验收和发布分别记录。</p></section>
      <section className="panel"><header><h2>历史与当前有效性</h2><span className="muted">旧记录只读保留</span></header><ol className="history" tabIndex={0}>{snapshot?.plans.map(p => <li key={hashOf(p)}><button type="button" disabled={!!busy} onClick={() => { setDraft(null); setNewPreparation(false); setSelectedHash(hashOf(p)); if (p.plan) setStage(p.plan.immutablePlan.request.stage); }}>{hashOf(p)} · {p.currentInputs ? "当前来源有效" : "当前失效"}</button><p>{p.blockers.join("；")}</p>{p.authorizations.map(a => <p key={a.id}>授权 {a.id} · {a.current ? "有效" : "已撤回、过期或失效"} · {a.decisionRef}</p>)}{p.runs.map(r => <p key={r.run.runId}>{r.run.runId} · {labelOf(r.run.state)} · 修订 {r.run.revision} · {r.blockers.join("；")}</p>)}{p.historyTruncated || p.authorizationHistoryTruncated ? <p className="error">历史超出本次读取上限，截断已明确登记。</p> : null}</li>)}{!snapshot?.plans.length && <li>尚无阶段决定。历史保留原计划、来源、方法、授权和证明绑定。</li>}{snapshot?.historyTruncated || snapshot?.packagesTruncated ? <li className="error">清单超出本次读取上限，未隐藏截断事实。</li> : null}</ol></section>
    </section></div>
    {modal === "confirm" && draft && <Modal title="确认独立阶段计划" caption="只针对当前任务精确范围，不继承实施授权" close={closeModal} actions={<button type="button" className="primary" onClick={() => void confirm()} disabled={!canOperate || !livePlan || !consent || !decision.trim()}>确认此独立计划</button>}><p className="notice">确认当前任务阶段、来源版本、完整工作包义务、当前任务可签方法与期限。其他 Story 仅查看；确认本身不会开始运行。</p><Facts rows={[["阶段 / 主体", stage], ["scope / plan", `${draft.evidenceBindingHash} / ${draft.planHash}`], ["权限", "证据命名空间写入；业务写入 false"], ["原任务 guard", `${taskId} · ${snapshot?.storyId} · fence ${draft.immutablePlan.taskGuard.fence}`]]} /><h3>完整来源 · {plan?.sources.length ?? 0} 个</h3>{sourceList}<h3>工作包全集 · {allObligations.length} 项</h3><div className="review-subject" tabIndex={0}>{fullList(true)}</div><label className="field">独立授权截止时间<input type="datetime-local" value={localDate(draft.immutablePlan.request.expiresAt)} readOnly /></label><label className="field">本次独立确认依据<textarea value={decision} onChange={e => setDecision(e.target.value)} /></label><label className="check-label"><input type="checkbox" checked={consent} onChange={e => setConsent(e.target.checked)} /><span>我已核对当前阶段、{plan?.sources.length} 个来源版本、整包 {allObligations.length} 项义务，并仅授权 {snapshot?.storyId} 的 {checks.length} 项精确阶段检查。</span></label></Modal>}
    {modal === "check" && check && <Modal title="逐项规格审查" caption={`${check.obligationId} · ${check.methodRef}`} close={closeModal} actions={<button type="button" className="primary" onClick={() => void record()} disabled={!canWrite || !observation.trim() || !reference.trim() || !outcome || (outcome === "passed" && !!finding.trim()) || (outcome === "blocked" && !finding.trim())}>提交本项决定</button>}><div className="review-subject"><strong>{check.obligationId}</strong><p>本阶段预期：{check.expectedRef}</p><p>当前输入：{plan?.inputBindingHash}</p></div><label className="field">实际观察 / 对应证据<textarea value={observation} onChange={e => setObservation(e.target.value)} /></label><label className="field">本项决定依据<textarea value={reference} onChange={e => setReference(e.target.value)} /></label><label className="field">本项决定<select value={outcome} onChange={e => setOutcome(e.target.value as typeof outcome)}><option value="">待决定</option><option value="passed">通过</option><option value="failed">失败 / 阻断 Finding</option><option value="blocked">验证能力或来源不足，阻塞</option><option value="not-run">未执行</option><option value="unknown">未知</option></select></label><label className="field">开放 Finding<textarea value={finding} onChange={e => setFinding(e.target.value)} /></label>{error && <p className="error" role="alert">{error}</p>}</Modal>}
    {modal === "proof" && check && <Modal title="原受信证明 · 只读" caption={`${check.obligationId} · ${check.methodRef}`} close={closeModal} actions={<button type="button" className="primary" onClick={() => void importProof()} disabled={!canWrite || !projection?.importableProofs.some(p => p.stageCheckId === check.id && p.available)}>导入当前受信证明</button>}><p className="notice">原证明来自已结束验证器或主窗口受信评审。本窗口只能导入其原 ID 与结果，不能签署新的命令或视觉通过。</p>{projection?.importableProofs.filter(p => p.stageCheckId === check.id).map(p => <div className="ep-proof-table" key={p.stageCheckId}><Facts rows={[["精确方法", p.methodRef], ["原证明 ID", p.originalEvidenceIds.join("、") || "无"], ["原结果", labelOf(p.outcome)], ["可导入", p.available ? "当前证明有效" : "不可导入"]]} /><p className="error">{p.diagnostics.join("；")}</p></div>)}{!projection?.importableProofs.some(p => p.stageCheckId === check.id && p.available) && <p className="notice warn">缺少有效原证明；请在原独立验证区完成命令、人工或视觉验证。本窗口保留未验证状态。</p>}</Modal>}
    {modal === "source" && <Modal title="查看冻结来源正文" caption={sourceTitle} close={closeModal}><p className="notice">来源已按原授权、任务、当前输入和精确字节核对。正文作为安全文本呈现。</p><pre className="mono">{sourceText}</pre></Modal>}
    {modal === "revoke" && <Modal title="撤回独立阶段授权" caption={auth?.id ?? projection?.authorizations[0]?.id ?? "原授权"} close={closeModal} actions={<button type="button" className="danger" onClick={() => void revoke()} disabled={!canOperate || !decision.trim()}>确认撤回授权</button>}><p className="notice warn">撤回原授权后，旧计划不能继续提交。原运行、证明及历史保留；未知结果不重放。</p><label className="field">撤回原因<textarea value={decision} onChange={e => setDecision(e.target.value)} /></label></Modal>}
  </section>;
}
export default TaskEvidencePhase;

