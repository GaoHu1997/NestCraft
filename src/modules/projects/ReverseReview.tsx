import { useCallback, useEffect, useRef, useState } from 'react';
import { modelCandidates, providerList } from '@/api';
import { reverseReviewApi as ipc } from '../../api/reverse-review';
import type { AnalysisPreview, AnalysisSelection, CommitView, CoverageOmission, EvidenceRef, ReverseProject, ReviewCoverage, RevisionView, ReviewPlan, RunView, ScenarioCandidate, SemanticProposal, SourceLines, SourceMetadata } from '../../api/reverse-review-types';
import { canPrepare, editNode, failureText, planMatches, readPending, remainingClosure, requestIdentity, selectClosure, writePending, readDraftBuffer, writeDraftBuffer, lookupOriginalRequest, loadEvidencePages, splitSourceLines, isPermissionFailure, readRunHead, needsReconciliation, terminalPlan } from './reverseReviewState';
import './reverse-review.css';
type ModelChoice = {
    label: string;
    selection: AnalysisSelection;
    efforts: string[];
};
const draftKey = (projectId: string) => `nestcraft:reverse-analysis-draft:${projectId}`;
const sameAnalysisModel = (left: AnalysisSelection, right: AnalysisSelection) =>
    left.providerId === right.providerId && left.modelRowId === right.modelRowId && left.modelId === right.modelId && left.protocol === right.protocol && left.endpointId === right.endpointId;
function readAnalysisDraft(projectId: string): AnalysisSelection | null {
    try { return JSON.parse(localStorage.getItem(draftKey(projectId)) || 'null'); }
    catch { return null; }
}
const preflightFailure = (e: unknown) => e && typeof e === 'object' && 'code' in e &&
    ['ANALYSIS_PLAN_REQUIRED', 'ANALYSIS_PLAN_CHANGED', 'ANALYSIS_CONFIG_CHANGED', 'ANALYSIS_STALE_RESULT', 'ANALYSIS_CONSENT_REQUIRED'].includes(String(e.code));
const sourceScopeReasons: Record<string, string> = {
    link_or_reparse_point: '链接或重解析点', depth_limit: '超出盘点深度',
    non_product_or_sensitive_name: '非产品源码或敏感名称', snapshot_budget_exceeded: '超出源码预算',
};
type Dialog = 'analysis' | 'plan' | 'reconcile' | 'reject' | 'history' | 'scope' | null;
const running = (r: RunView | null) => !!r && ['queued', 'analyzing', 'validating'].includes(r.state);
const statuses: Record<string, string> = { queued: '等待分析', analyzing: '分片归纳行为及源码证据', validating: '校验层级、场景与验收候选', awaiting_review: '新候选待审核', partial: '仅部分范围完成', cancelled: '已取消，远端状态仍需核对', failed: '分析未完成', unknown: '结果未知，先查询原任务' };
const omissionReasonLabels: Record<string, string> = {
    not_utf8_product_source: '非 UTF-8 产品源码',
    snapshot_budget_exceeded: '超出快照预算',
    model_did_not_analyze_declared_file: '模型未分析已声明文件',
};
const revisionStateLabels: Record<string, string> = {
    awaiting_review: '待审核',
    rejected: '已拒绝',
    accepted_candidate: '已接纳候选',
};
const revisionStateLabel = (value: string) => revisionStateLabels[value] || '未知状态（宿主值未映射）';
const revisionStateTone = (value: string) => value === 'accepted_candidate' ? 'accepted' : value === 'rejected' ? 'rejected' : value === 'awaiting_review' ? 'pending' : 'unknown';
const revisionRowTitle = (view: RevisionView) => view.proposal.nodes.find(n => n.kind === 'Story')?.title || view.draftId;
const shortHash = (value: string | null | undefined) => !value ? '未知' : value.length > 28 ? value.slice(0, 10) + '…' + value.slice(-8) : value;
const isSafeRelativePath = (path: unknown) => typeof path === 'string' && !!path && !/[:\\\u0000-\u001f]/.test(path) && path.split('/').every(part => !!part && part !== '.' && part !== '..');
function coverageProjection(value?: ReviewCoverage | null) {
    const raw = value as ReviewCoverage | null | undefined;
    const rawOmitted = raw && Array.isArray(raw.omitted) ? raw.omitted : null;
    const known = !!raw && !!rawOmitted && typeof raw.partial === 'boolean' && Array.isArray(raw.analyzedFileIds)
        && raw.analyzedFileIds.every(id => typeof id === 'string')
        && rawOmitted.every(o => !!o && typeof o === 'object'
            && (o.fileId === null || (typeof o.fileId === 'string' && !!o.fileId))
            && isSafeRelativePath(o.relativePath) && typeof o.reason === 'string' && !!o.reason);
    const omitted: CoverageOmission[] = known ? rawOmitted!.map(o => ({ ...o })) : [];
    const snapshot = omitted.filter(o => o.fileId === null).length;
    const model = omitted.length - snapshot;
    return { known, partial: known && (!!raw!.partial || omitted.length > 0), omitted, snapshot, model, total: omitted.length };
}
const coverageSummary = (value?: ReviewCoverage | null) => {
    const coverage = coverageProjection(value);
    if (!coverage.known) return '覆盖未知 · 旧响应未提供宿主 coverage';
    if (!coverage.partial) return '覆盖完整 · 快照遗漏 0 · 模型追加 0 · 合计 0';
    return '快照遗漏 ' + coverage.snapshot + ' · 模型追加 ' + coverage.model + ' · 合计 ' + coverage.total;
};
function CoveragePanel({ view, history = false }: { view: RevisionView; history?: boolean }) {
    const coverage = coverageProjection(view.coverage), snapshotId = view.proposal.snapshotId, manifestHash = view.proposal.manifestHash;
    const common = { 'data-coverage-source': coverage.known ? 'host-projection' : 'unknown', 'data-history-same-source': history ? 'true' : 'visible', 'data-draft-id': view.draftId, 'data-revision': String(view.revision), 'data-snapshot-id': snapshotId, 'data-manifest-hash': manifestHash };
    const identity = <p className="rr-muted">快照 {shortHash(snapshotId)} · Manifest {shortHash(manifestHash)}<br />该投影与正文来自同一 RevisionView；不读取当前磁盘或其他草稿覆盖。</p>;
    if (!coverage.known) return <div className="rr-plan-target" {...common}>
        <div className="rr-kicker">{history ? '历史修订 · 该修订自己的快照身份' : '宿主 coverage 投影'}</div>
        <strong>分析覆盖未知</strong>
        <p className="rr-prose">旧响应未提供宿主 coverage；当前不能被解释为零遗漏或完整分析，也不显示遗漏计数。</p>
        {identity}
    </div>;
    const title = coverage.partial
        ? '分析不完整 · 快照遗漏 ' + coverage.snapshot + ' · 模型追加 ' + coverage.model + ' · 合计 ' + coverage.total
        : '分析覆盖完整 · 快照遗漏 0 · 模型追加 0 · 合计 0';
    return <div className="rr-plan-target" {...common}>
        <div className="rr-kicker">{history ? '历史修订 · 该修订的 RevisionView 冻结快照' : '宿主 coverage 投影'}</div>
        <strong>{title}</strong>
        <p className="rr-prose">{coverage.partial
            ? '计数直接来自宿主 coverage：fileId 为 null 的是冻结快照遗漏，非空 fileId 的是模型合法追加遗漏。候选只覆盖已读部分，两类遗漏都不是源码证据。'
            : '宿主投影明确为完整；这里仍不宣称语义正确或已恢复原始需求。'}</p>
        {coverage.omitted.length > 0 && <div className="rr-plan-list">{coverage.omitted.map((o, index) => <div className="rr-plan-target" data-omission data-omission-source={o.fileId === null ? 'snapshot' : 'model'} data-file-id={o.fileId === null ? 'null' : o.fileId} data-relative-path={o.relativePath} data-reason={o.reason} key={(o.fileId ?? 'snapshot') + ':' + index + ':' + o.relativePath + ':' + o.reason}>
            <span className={'rr-tag ' + (o.fileId === null ? 'amber' : 'blue')}>{o.fileId === null ? '快照遗漏' : '模型追加遗漏'}</span>{' '}
            <strong>{o.relativePath}</strong>
            <small>原因 {o.reason} · {omissionReasonLabels[o.reason] || '原因未分类'}<br />{o.fileId === null ? 'fileId null（非源码证据）' : 'fileId ' + o.fileId + '（非源码证据）'}</small>
        </div>)}</div>}
        {identity}
        <p className="rr-muted">安全相对路径与原因均来自宿主投影；两类遗漏都不是源码证据，页面不提供证据入口。</p>
    </div>;
}
/** FEAT005 real IPC component proposal. No transport mocks, AI approvals or arbitrary paths.
 * Keep mounted inside the project's hidden requirements pane, preserving local edit/selection.
 * Backend permissions remain authoritative; frontend write permission is main-window only. */
export function ReverseReview({ project, active, onClose, onAccepted, initialAnalysis = false, onInitialAnalysisHandled, runFocus, onViewRun, onOpenOrchestration }: {
    project: ReverseProject;
    active: boolean;
    onClose: () => void;
    onAccepted: () => void;
    initialAnalysis?: boolean;
    onInitialAnalysisHandled?: () => void;
    runFocus?: { runId: string } | null;
    onViewRun?: (runId: string) => void;
    onOpenOrchestration?: () => void;
}) {
    const initial = useRef(readDraftBuffer(project.id));
    const [historyView, setHistoryView] = useState<RevisionView | null>(null);
    const [startUnknown, setStartUnknown] = useState(!!readPending(project.id).startRequestId && !readPending(project.id).runId), [commitUnknown, setCommitUnknown] = useState(!!readPending(project.id).planHash);
    const [restoring, setRestoring] = useState(!!readPending(project.id).runId);
    const [journalChecked, setJournalChecked] = useState(false);
    const [permission, setPermission] = useState(false), [busy, setBusy] = useState(false), [error, setError] = useState(''), [loaded, setLoaded] = useState(false);
    const [history, setHistory] = useState<RevisionView[]>([]), [view, setView] = useState<RevisionView | null>(initial.current?.view || null), [proposal, setProposal] = useState<SemanticProposal | null>(initial.current?.proposal || null);
    const [selection, setSelection] = useState<string[]>(initial.current?.selection || []), [nodeId, setNodeId] = useState(initial.current?.nodeId || ''), [dirty, setDirty] = useState(initial.current?.dirty || false), [historical, setHistorical] = useState(false);
    const [mobile, setMobile] = useState('tree'), [dialog, setDialog] = useState<Dialog>(null), [plan, setPlan] = useState<ReviewPlan | null>(null), [result, setResult] = useState<CommitView | null>(null), [historyInputs, setHistoryInputs] = useState<Record<string, { value: string; error: string }>>({});
    const [ack, setAck] = useState(false), [run, setRun] = useState<RunView | null>(null), [models, setModels] = useState<ModelChoice[]>([]), [choice, setChoice] = useState(''), [effort, setEffort] = useState<string | null>(null), [target, setTarget] = useState<AnalysisPreview | null>(null), [sendConsent, setSendConsent] = useState(false);
    const [analysisDraftMessage, setAnalysisDraftMessage] = useState('');
    const matchesCurrentDraft = !!target && target.draftId === (view?.draftId || null) && target.expectedProposalRevision === (view?.revision || 0);
    const [sourceMetadata, setSourceMetadata] = useState<SourceMetadata | null>(null);
    const [source, setSource] = useState<SourceLines | null>(null), [sourcePages, setSourcePages] = useState<SourceLines[]>([]), [sourceComplete, setSourceComplete] = useState(false), [sourceOpen, setSourceOpen] = useState(false), [sourceBusy, setSourceBusy] = useState(false), [sourceError, setSourceError] = useState(''), [evidence, setEvidence] = useState<EvidenceRef | null>(null), [scenario, setScenario] = useState<ScenarioCandidate | null>(null);
    const dialogRef = useRef<HTMLDialogElement>(null), sourceRef = useRef<HTMLDialogElement>(null), sourceScrollRef = useRef<HTMLDivElement>(null), scenarioRef = useRef<HTMLDialogElement>(null), errorRef = useRef<HTMLParagraphElement>(null);
    const currentProject = useRef(project.id); currentProject.current = project.id;
    const alive = useRef(true), generation = useRef(0), viewRef = useRef(view), dirtyRef = useRef(dirty), initialRequested = useRef(false), saveRequest = useRef<string | null>(null), prepareRequest = useRef<string | null>(null);
    const commitRequest = useRef<string | null>(null), startRequest = useRef<string | null>(null), rejectRequest = useRef<string | null>(null), sourceRequest = useRef(0);
    const positionedSourceRequest = useRef<number | null>(null);
    const runRequest = useRef(0), loadRequest = useRef(0), reviewIntent = useRef(0), planRequest = useRef(0), historyRequest = useRef(0), explicitDraft = useRef<string | null>(null), runRef = useRef(run), planRef = useRef(plan), dialogState = useRef(dialog);
    runRef.current = run; planRef.current = plan; dialogState.current = dialog;
    viewRef.current = view;
    dirtyRef.current = dirty;
    const draftState = useRef({ view, proposal, selection, nodeId, dirty });
    draftState.current = { view, proposal, selection, nodeId, dirty };
    useEffect(() => () => writeDraftBuffer(project.id, draftState.current), [project.id]);
    const writable = permission && project.kind === 'code' && !restoring && !historical && !running(run) && run?.state !== 'unknown' && !startUnknown && !commitUnknown && !result?.pending.length && !result?.conflicts.length && result?.plan.state !== 'unknown';
    const node = proposal?.nodes.find(n => n.localId === nodeId), nodeLocked = !writable || !!view?.accepted.includes(nodeId) || view?.state === 'rejected';
    const mayPrepare = canPrepare(view, dirty, selection, writable) && !busy;
    const coverage = coverageProjection(view?.coverage);
    const evidencePages = sourcePages.length ? sourcePages : source ? [source] : [];
    const sourceLineCount = sourceMetadata?.lineCount ?? null;
    const sourceLoadedEnd = evidencePages.length ? evidencePages[evidencePages.length - 1].endLine : 0;
    const liveSource = sourceMetadata?.snapshot.policyVersion === 'semantic-source-live-v1' || sourceError.includes('当前源码与原引用不一致');
    const sourceProgress = liveSource ? (sourceComplete ? `已读取引用附近 · 共 ${sourceLineCount} 行` : '未显示实时源码')
        : sourceBusy && !sourceMetadata ? '正在核验源码 · 尚未读取完成'
        : sourceComplete && sourceLineCount
        ? '完整冻结正文 1–' + sourceLineCount + ' · 分页读取完成'
        : sourceBusy ? '正在读取冻结正文 · 尚未加载完成'
            : sourceLoadedEnd && sourceLineCount ? '已加载 1–' + sourceLoadedEnd + ' / 共 ' + sourceLineCount + ' 行 · 完整正文未确认'
                : sourceError ? '没有已成功读取的冻结行' : '尚未读取冻结正文';
    const sourcePageFailureText = sourceError.replace(/^后页读取失败 · /, '');
    const sourceAlertRange = /超出冻结总行数|区间异常|行界超出|下一段起点|首段停在|末页停在/.test(sourceError);
    const sourceRangeMatch = sourceError.match(/(?:宿主)?返回区间\s*\d+\s*[–-]\s*(\d+)\s*[，,]\s*超出冻结总行数\s*(\d+)/);
    const sourceRangeEnd = sourceRangeMatch && sourceLineCount && Number(sourceRangeMatch[1]) > sourceLineCount ? sourceRangeMatch[1] : '';
    const sourceAlertTitle = !sourceError ? '' : liveSource ? '实时证据未确认' : sourceError.startsWith('首段读取失败') ? '冻结正文未完整 · 首段读取失败'
        : sourceAlertRange ? '冻结正文未完整 · 页范围越界'
            : sourceError.startsWith('后页读取失败') || sourcePageFailureText.startsWith('冻结正文后页读取失败') ? '冻结正文未完整 · 后页读取失败'
                : sourceError.includes('身份发生变化') ? '冻结正文未完整 · 来源身份变化'
                    : '冻结正文未完整';
    const sourceRangeBody = sourceRangeEnd && sourceLineCount
        ? '宿主返回的下一页终点 ' + sourceRangeEnd + ' 超出冻结总行数 ' + sourceLineCount + '，异常页已丢弃；已成功读取的 1–' + sourceLoadedEnd + ' 行仍可查看，但完整正文未确认。'
        : '';
    const sourcePageFailureDesign = sourcePageFailureText === '冻结正文后页读取失败 · source_changed';
    const sourceAlertBody = sourceRangeBody || (sourcePageFailureDesign
        ? '已成功读取的冻结行仍可查看；后续页读取失败（source_changed）。当前只展示已读部分，不宣称完整文件或完整证据。'
        : !sourceError ? '' : sourceError.replace(/^(首段读取失败|后页读取失败) · /, '').replace(/^冻结正文后页读取失败 · /, ''));
    const sourceAlertSuffix = liveSource || sourceRangeBody || sourcePageFailureDesign ? '' : evidencePages.length ? ' 当前只显示已成功读取的 1–' + sourceLoadedEnd + ' 行，不宣称完整。' : ' 未显示任何冻结行，不宣称完整。';
    const coverageSettled = !run || ['awaiting_review', 'partial', 'completed'].includes(run.state);
    const coverageNotice = !!view && coverageSettled && !historical && !startUnknown && !busy && !running(run) && run?.state !== 'unknown' && coverage.partial;
    const coverageUnknown = !!view && coverageSettled && !historical && !startUnknown && !busy && !running(run) && run?.state !== 'unknown' && !coverage.known;
    const acceptedResult = result?.plan.state === 'accepted_candidate' ? result : null;
    const acceptedText = acceptedResult
        ? '已写入 ' + (acceptedResult.written.length ? acceptedResult.written.join('、') : '0 个目标') + '。本次接纳只形成待澄清资料，不产生需求确认、编码授权或用户验收。'
        : coverageNotice
            ? '宿主冻结快照遗漏 ' + coverage.snapshot + ' 项，模型合法追加遗漏 ' + coverage.model + ' 项，合计 ' + coverage.total + ' 项；候选只覆盖已读部分，模型空列表不能删除快照遗漏。'
            : coverageUnknown ? '旧响应未提供宿主 coverage；不能被解释为零遗漏，也不宣称完整。' : '业务分组为推断；接纳只形成待澄清资料，不代表需求确认、编码授权或用户验收。';
    const invalidate = () => { reviewIntent.current++; planRequest.current++; dirtyRef.current = true; setPlan(null); planRef.current = null; setAck(false); prepareRequest.current = null; saveRequest.current = null; };
    const install = useCallback((next: RevisionView, old = false) => {
        if (next.projectId !== project.id)
            throw new Error('项目绑定变化');
        sourceRequest.current++; setSource(null); setSourcePages([]); setSourceComplete(false); setSourceMetadata(null);
        reviewIntent.current++; viewRef.current = next; dirtyRef.current = false;
        setView(next);
        setProposal(structuredClone(next.proposal));
        setSelection([...next.selection]);
        setNodeId(next.proposal.nodes.find(n => n.kind === 'Story' && !next.accepted.includes(n.localId))?.localId || next.proposal.nodes[0]?.localId || '');
        setDirty(false);
        setHistorical(old);
        setAck(false);
        saveRequest.current = null;
        prepareRequest.current = null;
    }, [project.id]);
    const act = async (fn: () => Promise<void>) => {
        if (busy)
            return;
        setBusy(true);
        setError('');
        try {
            await fn();
        }
        catch (e) {
            if (alive.current && currentProject.current === project.id) {
                setError(failureText(e));
                if (isPermissionFailure(e)) { setPermission(false); setSource(null); setSourceMetadata(null); sourceRequest.current++; }
                setAck(false);
            }
        }
        finally {
            if (alive.current && currentProject.current === project.id)
                setBusy(false);
        }
    };
    const load = useCallback(async () => {
        const epoch = generation.current, ticket = ++loadRequest.current, intent = reviewIntent.current;
        setLoaded(false);
        setError('');
        try {
            const items = await ipc.list(project.id);
            if (!alive.current || currentProject.current !== project.id || epoch !== generation.current || ticket !== loadRequest.current)
                return;
            setHistory(items);
            const latest = [...items].sort((a, b) => b.createdAt - a.createdAt)[0];
            if (!viewRef.current && latest && !readPending(project.id).runId && intent === reviewIntent.current)
                install(latest);
            setLoaded(true);
        }
        catch (e) {
            if (alive.current && currentProject.current === project.id && epoch === generation.current && ticket === loadRequest.current) {
                setError(failureText(e));
                setLoaded(true);
            }
        }
    }, [project.id, install]);
    useEffect(() => {
        alive.current = true;
        void load();
        void import('@tauri-apps/api/window').then(m => {
            if (alive.current && currentProject.current === project.id)
                setPermission(m.getCurrentWindow().label === 'main');
        }).catch(() => setPermission(false));
        return () => { alive.current = false; generation.current++; sourceRequest.current++; };
    }, [load]);
    useEffect(() => {
        const el = dialogRef.current;
        if (!el)
            return;
        if (dialog && active && !el.open)
            el.showModal();
        if ((!dialog || !active) && el.open)
            el.close();
    }, [dialog, active]);
    useEffect(() => {
        if (sourceOpen && active)
            sourceRef.current?.showModal();
        else
            sourceRef.current?.close();
    }, [sourceOpen, active]);
    useEffect(() => {
        if (scenario && active)
            scenarioRef.current?.showModal();
        else
            scenarioRef.current?.close();
    }, [scenario, active]);
    useEffect(() => {
        if (dialog !== 'history')
            { setHistoryView(null); setHistoryInputs({}); }
    }, [dialog]);
    useEffect(() => {
        // Pages arrive while the dialog is still showing its loading state.  Do
        // the first positioning only after the final page state has rendered,
        // otherwise the target line is not in the DOM and the viewer remains at
        // line 1.  The design positions the context three lines before the
        // claim, so keep the same anchor in the software evidence drawer.
        const ticket = sourceRequest.current;
        if (!active || !sourceOpen || sourceBusy || !sourcePages.length || !evidence || positionedSourceRequest.current === ticket)
            return;
        const frame = requestAnimationFrame(() => {
            if (ticket !== sourceRequest.current || !sourceRef.current?.open)
                return;
            const scroll = sourceScrollRef.current;
            const targetLine = Math.max(1, evidence.startLine - 3);
            const line = scroll?.querySelector('[data-line="' + targetLine + '"]') as HTMLElement | null;
            if (scroll && line) {
                scroll.scrollTop = Math.max(0, line.offsetTop - scroll.offsetTop);
                positionedSourceRequest.current = ticket;
            }
        });
        return () => cancelAnimationFrame(frame);
    }, [active, sourceOpen, sourceBusy, sourcePages.length, evidence]);
    useEffect(() => {
        if (error)
            errorRef.current?.scrollIntoView({ block: 'nearest' });
    }, [error]);
    const installRun = useCallback(async (next: RunView, epoch: number, ticket: number) => {
        const current = () => alive.current && currentProject.current === project.id && epoch === generation.current && ticket === runRequest.current;
        if (!current()) return;
        if (next.projectId !== project.id) throw new Error('任务项目不匹配');
        if (runRef.current?.id === next.id && runRef.current.revision > next.revision) return;
        const previous = runRef.current;
        setRun(next); runRef.current = next;
        const before = viewRef.current, intent = reviewIntent.current;
        if (!running(next) && next.draftId && next.resultRevision !== null) {
            const v = await readRunHead(ipc, project.id, next);
            if (!v || !current() || intent !== reviewIntent.current || before !== viewRef.current || dirtyRef.current || scenarioRef.current?.open) return;
            if (before && before.draftId !== v.draftId && (explicitDraft.current || !(previous?.id === next.id && running(previous)))) return;
            if (before?.draftId === v.draftId && before.revision > v.revision) return;
            if (before?.draftId === v.draftId && before.revision === v.revision) {
                if (before.proposalHash !== v.proposalHash) throw new Error('不可变修订摘要不匹配');
                // Head acceptance/state can change without a new body. Keep node, selection and dialogs.
                viewRef.current = v; setView(v);
            } else install(v);
        }
    }, [project.id, install]);
    const queryRun = useCallback(async (id: string) => {
        const epoch = generation.current, ticket = ++runRequest.current;
        try {
            const next = await ipc.status(project.id, id);
            if (!alive.current || currentProject.current !== project.id || epoch !== generation.current || ticket !== runRequest.current) return;
            if (next.id !== id) throw new Error('原任务身份不匹配');
            await installRun(next, epoch, ticket);
            if (alive.current && currentProject.current === project.id && epoch === generation.current && ticket === runRequest.current) setRestoring(false);
        } catch (e) {
            if (!alive.current || currentProject.current !== project.id || epoch !== generation.current || ticket !== runRequest.current) return;
            setRestoring(true);
            throw e;
        }
    }, [project.id, installRun]);
    useEffect(() => {
        if (!active || !runFocus?.runId) return;
        const id = runFocus.runId, epoch = generation.current, ticket = ++runRequest.current;
        let cancelled = false;
        const current = () => !cancelled && alive.current && currentProject.current === project.id && epoch === generation.current && ticket === runRequest.current;
        void (async () => {
            try {
                const next = await ipc.status(project.id, id);
                if (!current()) return;
                if (next.id !== id || next.projectId !== project.id) throw new Error('原任务身份不匹配');
                setRun(next); runRef.current = next;
                setRestoring(false);
                if (!next.draftId || next.resultRevision === null) return;
                const archived = await ipc.get(project.id, next.draftId, next.resultRevision);
                if (!current()) return;
                if (archived.projectId !== project.id || archived.draftId !== next.draftId || archived.revision !== next.resultRevision || archived.proposalHash !== next.resultHash || archived.proposal.snapshotId !== next.snapshotId) throw new Error('原候选身份不匹配');
                const head = await ipc.get(project.id, next.draftId);
                if (!current()) return;
                if (head.projectId !== project.id || head.draftId !== archived.draftId || head.revision < archived.revision) throw new Error('候选当前修订身份不匹配');
                if (dirtyRef.current || head.revision !== archived.revision || viewRef.current?.draftId === archived.draftId) {
                    setHistoryView(archived);
                    setDialog('history');
                } else {
                    install(archived);
                }
            } catch (failure) {
                if (current()) setError(failureText(failure));
            }
        })();
        return () => { cancelled = true; };
    }, [active, runFocus, project.id, install]);
    const queryOriginal = () => act(async () => {
        const requestId = startRequest.current || readPending(project.id).startRequestId;
        if (!requestId) return;
        const epoch = generation.current, ticket = ++runRequest.current;
        const reply = await lookupOriginalRequest(ipc, project.id, requestId);
        if (!alive.current || currentProject.current !== project.id || epoch !== generation.current || ticket !== runRequest.current) return;
        if (reply.status === 'missing') {
            setStartUnknown(true);
            setError('暂未找到原请求；结果仍未确认，可以再次查询。不会重新发送分析。');
            return;
        }
        // Keep the original request identity even after recovering a run. No start is called here.
        persist({ startRequestId: requestId, runId: reply.run.id });
        setStartUnknown(false);
        setRestoring(true);
        setTarget(null); setSendConsent(false);
        await installRun(reply.run, epoch, ticket);
        if (alive.current && currentProject.current === project.id && epoch === generation.current && ticket === runRequest.current) setRestoring(false);
    });
    const recoverPlan = async (saved: ReturnType<typeof readPending>, explicit = false) => {
        if (!saved.planHash) return;
        const epoch = generation.current, ticket = ++planRequest.current;
        const current = () => alive.current && currentProject.current === project.id && epoch === generation.current && ticket === planRequest.current;
        try {
            const p = await ipc.plan(project.id, saved.planHash);
            if (!current()) return;
            if (p.projectId !== project.id || p.planHash !== saved.planHash) throw new Error('原计划身份不匹配');
            if (terminalPlan(p)) {
                // A terminal plan has no interrupted write to recover.
                const pending = readPending(project.id);
                if (pending.planHash === p.planHash) writePending(project.id, { ...pending, planHash: undefined, commitRequestId: undefined });
                commitRequest.current = null;
                setCommitUnknown(false);
                setPlan(null); planRef.current = null; setResult(null);
                if (dialogState.current === 'reconcile') setDialog(null);
                // Read failure after a known terminal state must not manufacture unknown writes.
                if (explicit && saved.runId) {
                    try { await queryRun(saved.runId); } catch (e) { if (current()) setError(failureText(e)); }
                }
                return;
            }
            if (!needsReconciliation(p) && p.state !== 'prepared') throw new Error('原计划状态不匹配');
            setPlan(p); planRef.current = p;
            setJournalChecked(false);
            setCommitUnknown(true);
            if (explicit || (needsReconciliation(p) && !dialogState.current)) setDialog('reconcile');
        } catch (e) {
            if (current()) { setCommitUnknown(true); setError(failureText(e)); }
        }
    };
    useEffect(() => {
        const saved = readPending(project.id);
        if (saved.startRequestId && !saved.runId) {
            startRequest.current = saved.startRequestId;
            setStartUnknown(true);
            setError('启动响应未收到；保留原请求编号，先查询结果，不重新发送。');
        }
        commitRequest.current = saved.commitRequestId || null;
        if (saved.runId && !runFocus?.runId)
            void queryRun(saved.runId).catch(e => {
                if (alive.current && currentProject.current === project.id)
                    setError(failureText(e));
            });
        void recoverPlan(saved);
    }, [project.id]);
    useEffect(() => {
        if (!active || !running(run))
            return;
        let stopped = false, timer: number;
        const poll = async () => {
            try { await queryRun(run!.id); } catch (e) {
                if (alive.current && currentProject.current === project.id) {
                    setError(failureText(e));
                }
            } finally { if (!stopped && running(runRef.current)) timer = window.setTimeout(poll, 1200); }
        };
        timer = window.setTimeout(poll, 1200);
        return () => { stopped = true; clearTimeout(timer); };
    }, [active, run?.id, run?.state, queryRun]);
    const persist = (values: Parameters<typeof writePending>[1]) => writePending(project.id, { ...readPending(project.id), ...values });
    const applyCommitResult = async (next: CommitView, expectedPlan: ReviewPlan, checked = false) => {
        if (!alive.current || currentProject.current !== project.id) return;
        if (next.plan.projectId !== project.id || next.plan.planHash !== expectedPlan.planHash) throw new Error('写入结果与原计划不匹配');
        setResult(next); setPlan(next.plan); planRef.current = next.plan;
        setAck(false); setJournalChecked(checked); setCommitUnknown(!terminalPlan(next.plan));
        if (next.plan.state === 'accepted_candidate' && !next.pending.length && !next.conflicts.length)
            setDialog(null);
        else if (dialogState.current !== 'history' && dialogState.current !== 'scope')
            setDialog('reconcile');
        if (terminalPlan(next.plan)) {
            const pending = readPending(project.id);
            if (pending.planHash === next.plan.planHash) writePending(project.id, { ...pending, planHash: undefined, commitRequestId: undefined });
        }
        if (next.plan.state === 'accepted_candidate') {
            const before = viewRef.current, intent = reviewIntent.current, epoch = generation.current;
            const current = () => alive.current && currentProject.current === project.id && epoch === generation.current && before === viewRef.current && intent === reviewIntent.current && !dirtyRef.current && (!before || before.draftId === next.plan.draftId);
            try {
                const v = await ipc.get(project.id, next.plan.draftId);
                if (!current()) return;
                if (v.projectId !== project.id || v.draftId !== next.plan.draftId || v.revision < next.plan.revision) throw new Error('接纳后的修订身份不匹配');
                if (before?.draftId === v.draftId && before.revision === v.revision && before.proposalHash === v.proposalHash) { viewRef.current = v; setView(v); }
                else install(v);
                onAccepted();
            } catch (e) {
                if (current()) setError(failureText(e));
            }
        }
    };
    const save = () => act(async () => {
        if (!view || !proposal || !writable)
            return;
        const id = saveRequest.current || requestIdentity('save');
        const intent = reviewIntent.current, before = viewRef.current;
        saveRequest.current = id;
        const next = await ipc.save({ projectId: project.id, draftId: view.draftId, expectedRevision: view.revision, requestId: id, proposal: { ...proposal, nodes: proposal.nodes.map(n => ({ ...n, scope: n.scope.map(s => s.trim()).filter(Boolean), excluded: n.excluded.map(s => s.trim()).filter(Boolean) })) }, selection });
        if (alive.current && currentProject.current === project.id && before === viewRef.current) {
            if (next.projectId !== project.id || next.draftId !== view.draftId || next.revision <= view.revision) throw new Error('保存修订身份不匹配');
            if (intent === reviewIntent.current) install(next);
            else { viewRef.current = next; setView(next); setDirty(true); dirtyRef.current = true; }
        }
    });
    const prepare = () => act(async () => {
        if (!view || !mayPrepare)
            return;
        const id = prepareRequest.current || requestIdentity('prepare');
        const intent = reviewIntent.current, ticket = ++planRequest.current;
        prepareRequest.current = id;
        const next = await ipc.prepare({ projectId: project.id, draftId: view.draftId, revision: view.revision, proposalHash: view.proposalHash, manifestHash: view.proposal.manifestHash, selection, requestId: id });
        if (!alive.current || currentProject.current !== project.id || ticket !== planRequest.current || intent !== reviewIntent.current || dirtyRef.current || viewRef.current !== view)
            return;
        if (!planMatches(next, view, selection))
            throw Error('计划与当前修订不匹配');
        setPlan(next);
        planRef.current = next;
        setResult(null);
        commitRequest.current = null;
        setAck(false);
        setDialog('plan');
    });
    const commit = () => act(async () => {
        if (!plan || !view || !ack || !permission || dirty || !planMatches(plan, view, selection))
            return;
        const id = commitRequest.current || requestIdentity('commit');
        commitRequest.current = id;
        planRequest.current++;
        setJournalChecked(false);
        persist({ planHash: plan.planHash, commitRequestId: id });
        setCommitUnknown(true);
        try {
            const next = await ipc.commit(project.id, plan.planHash, id);
            await applyCommitResult(next, plan);
        }
        catch (e) {
            if (alive.current && currentProject.current === project.id) {
                setDialog('reconcile');
                setResult(null);
                setCommitUnknown(true);
            }
            throw e;
        }
    });
    const reconcile = () => act(async () => {
        if (!plan || !permission)
            return;
        planRequest.current++;
        setJournalChecked(false);
        const next = await ipc.reconcile(project.id, plan.planHash);
        await applyCommitResult(next, plan, true);
    });
    const resume = () => act(async () => {
        if (!plan || !result || !journalChecked || !ack || !permission || !needsReconciliation(result.plan) || result.plan.planHash !== plan.planHash || !result.pending.length || result.conflicts.length || !commitRequest.current)
            return;
        planRequest.current++;
        setJournalChecked(false);
        try { await applyCommitResult(await ipc.commit(project.id, plan.planHash, commitRequest.current), plan); }
        catch (e) { if (alive.current && currentProject.current === project.id) { setResult(null); setCommitUnknown(true); } throw e; }
    });
    const openAnalysis = () => act(async () => {
        if (!permission || restoring || commitUnknown || !!result?.pending.length || !!result?.conflicts.length || project.kind !== 'code' || !project.rootUri || dirty || running(run) || run?.state === 'unknown' || startUnknown)
            return;
        const [providers, candidates] = await Promise.all([providerList(), modelCandidates()]);
        const choices: ModelChoice[] = [];
        for (const m of candidates) {
            const p = providers.find(p => p.id === m.providerId && !p.disabled);
            if (!p)
                continue;
            for (const e of p.endpoints.filter(e => e.enabled && e.protocol === m.protocol)) {
                choices.push({ label: p.name + ' · ' + m.displayName + ' · ' + m.protocol + ' · ' + e.id, selection: { providerId: p.id, modelRowId: m.modelRowId, modelId: m.modelId, protocol: m.protocol, endpointId: e.id, effort: m.defaultEffort }, efforts: Object.keys(m.efforts) });
            }
        }
        if (alive.current && currentProject.current === project.id) {
            setModels(choices);
            const earlier = readAnalysisDraft(project.id);
            const selected = earlier ? choices.findIndex(model => sameAnalysisModel(model.selection, earlier)) : -1;
            setChoice(selected < 0 ? '' : String(selected));
            setEffort(selected < 0 ? null : earlier!.effort && choices[selected].efforts.includes(earlier!.effort) ? earlier!.effort : choices[selected].selection.effort);
            setAnalysisDraftMessage(selected >= 0 ? '已恢复草稿。请重新核对本次计划。' : earlier ? '草稿中的模型配置已不可用，请重新选择。' : '');
            setTarget(null);
            setSendConsent(false);
            setDialog('analysis');
        }
    });
    useEffect(() => {
        if (!initialAnalysis) {
            initialRequested.current = false;
            return;
        }
        if (permission && active && !restoring && !initialRequested.current) {
            initialRequested.current = true;
            void openAnalysis();
            onInitialAnalysisHandled?.();
        }
    }, [initialAnalysis, permission, active, restoring, onInitialAnalysisHandled]);
    const resolveTarget = () => act(async () => {
        const m = models[Number(choice)];
        if (!choice || !m || !permission)
            return;
        setTarget(null);
        setSendConsent(false);
        setAnalysisDraftMessage('');
        const revision = viewRef.current;
        const next = await ipc.preview(project.id, { ...m.selection, effort }, revision?.draftId || null, revision?.revision || 0);
        if (alive.current && currentProject.current === project.id) {
            if (viewRef.current !== revision || next.scope.snapshot.projectId !== project.id || next.draftId !== (revision?.draftId || null) || next.expectedProposalRevision !== (revision?.revision || 0) || !sameAnalysisModel(next.target, m.selection) || next.target.effort !== effort)
                throw new Error('编排计划与当前项目、候选或模型不匹配');
            setTarget(next);
            setAnalysisDraftMessage('已核对当前计划。');
            setSendConsent(false);
        }
    });
    const saveAnalysis = () => act(async () => {
        const m = models[Number(choice)];
        if (!choice || !m || !permission) return;
        localStorage.setItem(draftKey(project.id), JSON.stringify({ ...m.selection, effort }));
        setAnalysisDraftMessage('已保存模型选择。恢复后需重新核对计划并确认发送。');
    });
    const start = () => act(async () => {
        const m = models[Number(choice)];
        if (!choice || !m || !target || !matchesCurrentDraft || !sendConsent || !permission || restoring || commitUnknown || !!result?.pending.length || !!result?.conflicts.length || dirty || startUnknown || running(run) || run?.state === 'unknown' || (readPending(project.id).startRequestId && !readPending(project.id).runId))
            return;
        const id = requestIdentity('analysis');
        runRequest.current++;
        explicitDraft.current = null;
        startRequest.current = id;
        persist({ startRequestId: id, runId: undefined });
        try {
            const next = await ipc.start({ projectId: project.id, selection: { ...m.selection, effort }, expectedConfigHash: target.target.configHash, expectedPlanHash: target.planHash, requestId: id, draftId: view?.draftId || null, expectedProposalRevision: view?.revision || 0, sendConfirmed: true });
            if (alive.current && currentProject.current === project.id) {
                if (next.projectId !== project.id || next.requestId !== id) throw new Error('启动任务身份不匹配');
                setRun(next);
                runRef.current = next;
                persist({ runId: next.id, startRequestId: id });
                setStartUnknown(false);
                setDialog(null);
                setTarget(null);
                setSendConsent(false);
                startRequest.current = id;
            }
        }
        catch (e) {
            if (alive.current && currentProject.current === project.id) {
                setSendConsent(false);
                setTarget(null);
                if (preflightFailure(e)) {
                    startRequest.current = null;
                    persist({ startRequestId: undefined, runId: run?.id });
                    setStartUnknown(false);
                    setAnalysisDraftMessage('计划、目标或候选已变化，请重新核对后确认发送。');
                } else {
                    setStartUnknown(true);
                    setDialog(null);
                }
            }
            throw e;
        }
    });
    const sourceRead = async (ref: EvidenceRef) => {
        const ticket = ++sourceRequest.current, epoch = generation.current, currentView = view;
        setEvidence(ref); setSourceOpen(true); setSource(null); setSourcePages([]); setSourceComplete(false); setSourceMetadata(null); setSourceError(''); setSourceBusy(true);
        if (!currentView) { setSourceBusy(false); setSourceError('没有当前修订，未读取冻结正文'); return; }
        const current = () => alive.current && currentProject.current === project.id && epoch === generation.current && ticket === sourceRequest.current && viewRef.current === currentView;
        const snapshotId = currentView.proposal.snapshotId, manifestHash = currentView.proposal.manifestHash;
        const byteLimit = 24 * 1024, pageLimit = 512;
        try {
            const loaded = await loadEvidencePages(ipc, project.id, snapshotId, manifestHash, ref, {
                pageLimit, byteLimit,
                isCurrent: current,
                onPage: (pages, metadata) => {
                    if (!current()) return;
                    setSource(pages[0]);
                    setSourceMetadata(metadata);
                    setSourcePages([...pages]);
                }
            });
            if (loaded.cancelled || !current()) return;
            setSourceComplete(loaded.complete);
            if (loaded.metadata) setSourceMetadata(loaded.metadata);
            if (loaded.error) {
                setSourceError(loaded.error);
                if (loaded.permissionDenied) setPermission(false);
            }
        } catch (e) {
            if (current()) {
                setSourceError(failureText(e));
                if (isPermissionFailure(e)) setPermission(false);
            }
        } finally { if (current()) setSourceBusy(false); }
    };
    const reject = () => act(async () => {
        if (!view || !permission || !ack || dirty)
            return;
        const id = rejectRequest.current || requestIdentity('reject');
        rejectRequest.current = id;
        const next = await ipc.reject(project.id, view.draftId, view.revision, id);
        if (alive.current && currentProject.current === project.id) {
            install(next);
            setDialog(null);
            rejectRequest.current = null;
        }
    });
    const updateNode = (patch: Parameters<typeof editNode>[2]) => {
        if (!proposal || nodeLocked)
            return;
        setProposal(editNode(proposal, nodeId, patch));
        setDirty(true);
        invalidate();
    };
    const openHistoryRevision = (head: RevisionView) => {
        const max = head.revision - 1, raw = (historyInputs[head.draftId]?.value ?? String(max)).trim(), revision = Number(raw);
        const fail = (message: string) => setHistoryInputs(prev => ({ ...prev, [head.draftId]: { value: raw, error: message } }));
        if (!/^\d+$/.test(raw) || !Number.isInteger(revision) || revision < 1 || revision > max) {
            fail('请输入 1–' + max + ' 的整数修订号；当前修订 ' + head.revision + ' 请使用“查看当前修订（只读）”。');
            return;
        }
        setHistoryInputs(prev => ({ ...prev, [head.draftId]: { value: raw, error: '' } }));
        void act(async () => {
            const ticket = ++historyRequest.current, epoch = generation.current;
            const v = await ipc.get(project.id, head.draftId, revision);
            if (alive.current && currentProject.current === project.id && epoch === generation.current && ticket === historyRequest.current) {
                if (v.projectId !== project.id || v.draftId !== head.draftId || v.revision !== revision)
                    throw new Error('历史修订身份不匹配');
                setHistoryView(v);
            }
        });
    };
    const modalHeader = (title: string, subtitle?: string) => <header className="rr-dialog-head"><div><h2>{title}</h2><p>{subtitle || project.name + ' · ' + (view ? '候选修订 ' + view.revision : '本项目源码')}</p></div><button className="rr-close" aria-label="关闭弹窗" onClick={() => { historyRequest.current++; setDialog(null); setAck(false); }}>×</button></header>;
    const targetList = (p: ReviewPlan) => <div className="rr-plan-list">{p.targets.map(t => { const u = p.managedLinkUpdates.find(u => u.relativePath === t.relativePath); return <details className="rr-plan-target" key={t.relativePath}><summary><span className={'rr-tag ' + (u ? 'amber' : 'blue')}>{u ? '维护受管子链接' : '新增文件'}</span> {t.formalId}<small>{t.relativePath}</small></summary><div className="rr-code">旧 {u?.baseHash || 'missing'}<br />新 {t.contentHash}{u && <><br />创建journal计划 {u.creatorPlanHash}</>}</div>{u && <><details><summary>只读差异 · 仅新增子链接</summary><pre className="rr-code rr-diff">{u.addedChildLinks.map(l => '+ ' + l).join('\n')}</pre><p className="rr-muted">编号、正文及状态逐字节保持；只维护本journal创建且当前hash匹配的受管父项。</p></details><details><summary>维护前完整正文 · 只读</summary><pre className="rr-code">{u.baseContent}</pre></details></>}<details><summary>目标完整正文 · 只读</summary><pre className="rr-code">{t.content}</pre></details></details>; })}</div>;
    return <div className="rr-app rr-production" data-ui-version="UI-CR111-FEAT005-v1.7">
    <header className="rr-toolbar"><div><h1>源码逆向</h1><p>先核对源码证据，再把选中的候选接入需求。</p></div><div className="rr-actions"><button className="rr-btn" onClick={onClose}>返回需求</button><button className="rr-btn" disabled={!permission || restoring || commitUnknown || busy || dirty || running(run) || run?.state === 'unknown' || startUnknown || !!result?.pending.length || !!result?.conflicts.length} onClick={onOpenOrchestration ?? openAnalysis}>逆向编排</button></div></header>
    <section className={'rr-notice ' + (acceptedResult ? 'success' : startUnknown || run?.state === 'unknown' || coverageNotice || coverageUnknown ? 'warn' : error ? 'error' : '')} role="status"><div><strong>{!permission ? '当前仅有只读权限' : historical ? '历史修订 · 只读' : startUnknown ? '请求结果未知' : busy ? '正在核对，等待真实结果' : run?.state === 'unknown' ? '请求结果未知' : acceptedResult ? '候选资料已接纳' : running(run) ? statuses[run!.state] || run!.state : coverageNotice ? '分析不完整 · 遗漏 ' + coverage.total + ' 项' : coverageUnknown ? '分析覆盖未知' : run ? statuses[run.state] || run.state : view ? '待审核 · 修订 ' + view.revision : '尚无语义候选'}</strong><p>{acceptedText}</p>{error && <p role="alert">{error}</p>}{startUnknown && <p className="rr-muted">原请求 {startRequest.current || readPending(project.id).startRequestId}</p>}</div><div className="rr-actions">{startUnknown && <button className="rr-btn" disabled={busy} onClick={queryOriginal}>查询原请求</button>}{run?.errorCode && <span className="rr-muted">{run.errorCode}</span>}{run && onViewRun && <button className="rr-btn" onClick={() => onViewRun(run.id)}>查看本次运行</button>}{(run || restoring) && <button className="rr-btn" disabled={busy} onClick={() => act(async () => { const id = run?.id || readPending(project.id).runId; if (id) await queryRun(id); })}>查询原任务</button>}{commitUnknown && <button className="rr-btn" disabled={busy} onClick={() => act(async () => { if (planRef.current) setDialog('reconcile'); else await recoverPlan(readPending(project.id), true); })}>核对写入结果</button>}{running(run) && <button className="rr-btn" disabled={!permission || busy} onClick={() => act(async () => {
                const epoch = generation.current, ticket = ++runRequest.current;
                const r = await ipc.stop(project.id, run!.id, run!.revision);
                if (r.id !== run!.id) throw new Error('原任务身份不匹配');
                await installRun(r, epoch, ticket);
            })}>停止分析</button>}</div></section>
    <section className="rr-snapshot"><div><span className="rr-muted">源码目录</span><strong>{project.rootUri || '尚未绑定'}</strong></div><div><span className="rr-muted">来源边界</span><strong>{view?.analysisContext === 'assisted' ? '辅助候选 · 不计纯源码评价' : '只读产品源码；排除历史、文档、测试与知识库'}</strong></div><button className="rr-text" onClick={() => setDialog('scope')}>查看读取范围</button></section>
    <div className="rr-mobile-switch"><button aria-selected={mobile === 'tree'} onClick={() => setMobile('tree')}>候选树</button><button aria-selected={mobile === 'detail'} onClick={() => setMobile('detail')}>详情与证据</button></div>
    <main className="rr-workspace" data-mobile={mobile}><aside className="rr-tree"><header><h2>候选需求</h2><button className="rr-text" disabled={!writable || busy || !proposal} onClick={() => {
            if (!proposal)
                return;
            setSelection(proposal.nodes.map(n => n.localId));
            setDirty(true);
            invalidate();
        }}>全选</button></header><p className="rr-tree-note">勾选故事包含祖先；取消父项取消子项。已接纳节点锁定，未选故事保持原编号。</p><div className="rr-tree-scroll" tabIndex={0}>{!loaded ? <p>读取候选…</p> : running(run) ? <p>只读分析进行中；旧候选保留，当前不展示为新结果。</p> : proposal ? proposal.nodes.map(n => <div className={'rr-node ' + (nodeId === n.localId ? 'current' : '')} data-depth={n.kind === 'Epic' ? 0 : n.kind === 'Feature' ? 1 : 2} key={n.localId}><input type="checkbox" aria-label={'选择' + n.title} checked={selection.includes(n.localId)} disabled={!writable || busy || view?.accepted.includes(n.localId)} onChange={e => { setSelection(selectClosure(proposal.nodes, selection, n.localId, e.target.checked)); setDirty(true); invalidate(); }}/><button onClick={() => { reviewIntent.current++; setNodeId(n.localId); setMobile('detail'); }}><small>{n.kind.toUpperCase()} · {view?.accepted.includes(n.localId) ? '已接纳候选' : '待审推断'}</small><strong>{n.title}</strong></button></div>) : <div className="rr-empty"><p>尚无当前语义候选</p><button className="rr-btn" disabled={busy} onClick={() => void load()}>重新读取</button></div>}</div><footer>已选 {proposal?.nodes.filter(n => n.kind === 'Story' && selection.includes(n.localId)).length || 0} 个故事</footer></aside>
    <section className="rr-detail" tabIndex={-1}>{node && proposal && !running(run) ? <article className="rr-detail-content">
        <header className="rr-detail-head"><div><span className="rr-kicker">{node.kind.toUpperCase()} · {node.localId}</span><h2>{node.title}</h2><span className="rr-muted">父候选 {node.parentLocalId || '原愿景未知'} · 修订 {view?.revision}</span></div><span className="rr-tag amber">推断 · 待审核</span></header>
        <div className="rr-callout">出处真实不等于语义正确；原意图、历史编号与授权无法由源码唯一恢复。</div>
        <div className="rr-fields">
            <label className="rr-field">候选名称<input className="rr-input" readOnly={nodeLocked} value={node.title} onChange={e => updateNode({ title: e.target.value })}/></label>
            <label className="rr-field">用户价值与范围<textarea className="rr-input" rows={3} readOnly={nodeLocked} value={node.value} onChange={e => updateNode({ value: e.target.value })}/></label>
            <details className="rr-field"><summary>范围与排除项 · 每行一项</summary><label>包含范围<textarea className="rr-input" rows={3} readOnly={nodeLocked} value={node.scope.join('\n')} onChange={e => updateNode({ scope: e.target.value ? e.target.value.split('\n') : [] })}/></label><label>明确不包含<textarea className="rr-input" rows={3} readOnly={nodeLocked} value={node.excluded.join('\n')} onChange={e => updateNode({ excluded: e.target.value ? e.target.value.split('\n') : [] })}/></label><p className="rr-muted">未整理的条目留空，不把未知补成事实；保存新修订才进入计划。</p></details>
            <div className="rr-actions"><button className="rr-btn" disabled={!writable || !dirty || busy} onClick={save}>保存为新修订</button><span className="rr-muted">{dirty ? '有未保存修改 · 草稿保留，旧计划失效' : '当前修订已保存'}</span></div>
        </div>
        <section className="rr-section"><h3>源码行为与证据</h3>{node.claimIds.map(id => proposal.claims.find(c => c.id === id)).filter(c => !!c).map(c => <div className="rr-claim" key={c!.id}><span className="rr-tag">{c!.kind} · {c!.provenance}</span><p>{c!.text}</p>{c!.limitations.map((l, i) => <p className="rr-muted" key={i}>{l}</p>)}{c!.evidence.map((e, i) => <button key={i} className="rr-text" onClick={() => void sourceRead(e)}>{e.fileId}:{e.startLine}–{e.endLine} · 查看冻结片段 ↗</button>)}</div>)}</section>
        <section className="rr-section"><h3>场景与验收候选</h3>{node.scenarios.map(s => <section className="rr-scenario" key={s.localId}><header><h4>{s.title}</h4><span className="rr-tag">{s.branch}</span></header><dl><dt>Given</dt><dd>{s.given}</dd><dt>When</dt><dd>{s.when}</dd><dt>Then</dt><dd>{s.then}</dd></dl>{s.acceptance.map(a => <p className="rr-ac" key={a.localId}>{a.localId} · {a.text}<br />关联证据 {a.claimIds.join('、')} · 未执行验收</p>)}<button className="rr-text" disabled={nodeLocked} onClick={() => setScenario(structuredClone(s))}>编辑场景与AC</button></section>)}{proposal.nodes.filter(n => n.parentLocalId === node.localId).map(n => <button key={n.localId} className="rr-plan-target" onClick={() => { reviewIntent.current++; setNodeId(n.localId); }}>{n.title}<small>{n.kind} · {n.localId}</small></button>)}</section>
        <section className="rr-section" data-coverage-state={coverage.known ? coverage.partial ? 'partial' : 'complete' : 'unknown'}>
            <header className="rr-section-head"><h3>未知与尚未恢复</h3>{view && <span className={'rr-tag ' + (coverage.partial ? 'amber' : coverage.known ? 'blue' : 'amber')}>{coverage.partial ? '分析不完整 · 遗漏 ' + coverage.total + ' 项' : coverage.known ? '分析覆盖完整' : '分析覆盖未知'}</span>}</header>
            {view && <CoveragePanel view={view} />}
            <ul className="rr-unknowns">{proposal.unknowns.map((u, i) => <li key={i}>{u}</li>)}</ul>
            <p className="rr-muted">结构 {view?.validation.structure} · 引用 {view?.validation.evidence} · 语义仍须人审</p>
        </section>
    </article> : <div className="rr-empty"><h2>{project.rootUri ? '没有当前可审阅候选' : '项目尚未绑定源码'}</h2><p>{project.kind === 'work' ? '办公项目不启动源码逆向' : running(run) ? '等待真实分析结果；不显示旧树为新结果' : '选择已配置模型并明确同意本次源码发送后开始只读分析。'}</p></div>}</section></main>
    <footer className="rr-decision"><span>{dirty ? '请先保存新修订，再预览精确计划。' : '接纳不覆盖人工稿，不产生编码授权。'}</span><div className="rr-actions">{view && view.accepted.length > 0 && <button className="rr-btn" disabled={!writable || busy || dirty} onClick={() => {
                if (view) {
                    setSelection(remainingClosure(view));
                    setNodeId(proposal?.nodes.find(n => n.kind === 'Story' && !view.accepted.includes(n.localId))?.localId || '');
                    setDirty(true);
                    invalidate();
                    setResult(null);
                }
            }}>继续审核未选候选</button>}<button className="rr-btn" disabled={!writable || !view || busy || dirty || view.state === 'rejected'} onClick={() => { setAck(false); setDialog('reject'); }}>拒绝本次候选</button><button className="rr-btn primary" disabled={!mayPrepare} onClick={prepare}>预览接纳计划</button></div></footer>
    <dialog className="rr-dialog" ref={dialogRef} onCancel={() => { setDialog(null); setAck(false); }}>{modalHeader(dialog === 'analysis' ? '逆向编排' : dialog === 'reject' ? '拒绝本次候选？' : dialog === 'history' ? (historyView ? '候选修订 ' + historyView.revision + ' · 只读' : '候选修订历史') : dialog === 'scope' ? '只读源码范围' : dialog === 'reconcile' ? '核对写入结果' : '核对本次接纳计划', dialog === 'history' ? (historyView ? '草稿 ' + historyView.draftId + ' · 查看历史不替换当前草稿、选择、活动节点或接纳计划' : '只读历史记录 · 每行来自一个 RevisionView') : undefined)}<div className="rr-dialog-scroll" tabIndex={0}>
      {dialog === 'analysis' && <>
        <h3>源码范围与模型</h3>
        <label className="rr-field">分析模型<select className="rr-input" value={choice} disabled={busy} onChange={e => { setChoice(e.target.value); setEffort(models[Number(e.target.value)]?.selection.effort || null); setTarget(null); setSendConsent(false); setAnalysisDraftMessage(''); }}><option value="">请选择已配置文本模型</option>{models.map((m, i) => <option key={i} value={String(i)}>{m.label}</option>)}</select></label>
        <label className="rr-field">思考等级<select className="rr-input" value={effort || ''} disabled={busy} onChange={e => { setEffort(e.target.value || null); setTarget(null); setSendConsent(false); setAnalysisDraftMessage(''); }}><option value="">沿用该模型配置</option>{models[Number(choice)]?.efforts.map(e => <option key={e}>{e}</option>)}</select></label>
        <div className="rr-actions"><button className="rr-btn" disabled={!choice || busy} onClick={resolveTarget}>核对目标并预览计划</button><button className="rr-btn" disabled={!choice || busy} onClick={saveAnalysis}>保存草稿</button></div>
        {!models.length && <p>没有可用文本模型与端点。</p>}
        <ol className="rr-unknowns"><li>盘点产品源码范围与发送目标</li><li>按需读取和分析</li><li>校验并生成候选，交人工独立审核</li></ol>
        <div className="rr-callout">仅盘点产品源码路径。排除测试、独立 schema、文档、历史、缓存和知识库。实际读取与发送在启动后按需进行。</div>
        {target && <>
            <div className="rr-code">计划 {target.planHash}<br />配置 {target.target.configHash}<br />模型 {target.target.modelId} · {target.target.protocol}<br />端点 {target.target.endpointDisplay}<br />预算 {target.target.budget.maxSourceBytes} 源码字节 · {target.target.budget.maxRounds} 轮 · {target.target.budget.maxToolCalls} 工具调用<br />上下文窗口 {target.target.budget.contextWindowKnown ? target.target.budget.contextWindow : '未知'}</div>
            <details className="rr-plan-target" open><summary>允许的源码路径 · {target.scope.paths.length} 项</summary><ul className="rr-unknowns rr-analysis-paths" tabIndex={0}>{target.scope.paths.map(path => <li key={path}>{path}</li>)}</ul></details>
            {!!target.scope.omissions.length && <details className="rr-plan-target"><summary>盘点排除项 · {target.scope.omissions.length} 项</summary><ul className="rr-unknowns rr-analysis-paths" tabIndex={0}>{target.scope.omissions.map(({ path, reason }) => <li key={path}>{path} · {sourceScopeReasons[reason] || reason}</li>)}</ul></details>}
            <label className="rr-check"><input type="checkbox" disabled={busy} checked={sendConsent} onChange={e => setSendConsent(e.target.checked)}/>我确认向所示目标发送本次允许的源码。</label>
        </>}
        <p className="rr-muted" role="status">{target && !matchesCurrentDraft ? '候选修订已变化，请重新核对计划。' : analysisDraftMessage || '待核对计划'}</p>
      </>}
      {dialog === 'plan' && plan && <><div className="rr-code" id="plan-identity">计划 {plan.planHash}<br />源码 {plan.manifestHash}<br />候选 {plan.proposalHash} · 修订 {plan.revision}<br />来源清单 {plan.sourceInventoryRevision}<br />有效至 {new Date(plan.expiresAt).toLocaleString()}<br />选中闭包 {plan.selection.join('、')}</div><div className="rr-callout">新增文件 {plan.targets.length - plan.managedLinkUpdates.length} 项 · 维护受管子链接 {plan.managedLinkUpdates.length} 项。只有同run journal真实创建、当前旧hash匹配的受管父项可维护；其余正文、编号、状态不改。</div><div className="rr-code">稳定映射{Object.entries(plan.idMap).map(([l, id]) => <div key={l}>{l} → {id}</div>)}</div>{Object.entries(plan.idMap).filter(([, id]) => !plan.targets.some(t => t.formalId === id)).map(([local, id]) => <p className="rr-muted" key={local}>仅引用不写入：{local} → {id} · 既有编号与字节保持</p>)}{targetList(plan)}<label className="rr-check"><input type="checkbox" checked={ack} onChange={e => setAck(e.target.checked)}/>已核对精确计划、旧新hash、全部目标正文与差异；作为待澄清候选接纳。</label></>}
      {dialog === 'reconcile' && plan && <><div className="rr-code" id="plan-identity">计划 {plan.planHash}<br />状态 {result?.plan.state || '尚未查询'}<br />源码 {plan.manifestHash} · 候选 {plan.proposalHash} · 修订 {plan.revision}</div><p className="rr-prose">{result ? '以下仅汇总 journal 对账结果；不重放已完成写入。' : '提交结果未确认；先查询原计划并按journal对账，禁止盲重放。'}</p><div className="rr-plan-list" data-reconcile-summary>
          <section className="rr-plan-target" data-reconcile-section="written"><strong>本批已写 · {result ? result.written.length : '—'} 项</strong><small>newHash 匹配本批，不重写。</small><p>{result ? result.written.join('、') || '无' : '尚未查询'}</p></section>
          <section className="rr-plan-target" data-reconcile-section="pending"><strong>待写 · {result ? result.pending.length : '—'} 项</strong><small>旧hash或missing；只有显式续接才继续。</small><p>{result ? result.pending.join('、') || '无' : '尚未查询'}</p></section>
          <section className="rr-plan-target" data-reconcile-section="conflicts"><strong>冲突 · {result ? result.conflicts.length : '—'} 项</strong><small>第三方不同hash保持冲突，不覆盖、不回滚。</small><p role="alert">{result ? result.conflicts.join('、') || '无' : '尚未查询'}</p></section>
      </div>{result && <p className="rr-muted">{result.indexRefreshRequired ? '源索引尚未刷新，不能声称全部投影已更新' : '索引刷新状态以宿主结果为准'}</p>}<p className="rr-prose">只读对账不写文件；旧hash表示待显式续接，新hash表示本批已写，第三方不同hash保冲突且不回滚。</p>{!!result?.pending.length && <label className="rr-check"><input type="checkbox" checked={ack} onChange={e => setAck(e.target.checked)}/>已核对原计划和当前hash，显式继续未写目标</label>}</>}
      {dialog === 'reject' && <><p>拒绝保留候选历史；不删除源码或正式资料，不能借此取消已有需求。</p><label className="rr-check"><input type="checkbox" checked={ack} onChange={e => setAck(e.target.checked)}/>确认拒绝当前修订</label></>}
      {dialog === 'history' && <>{historyView ? <>
        <div className="rr-callout"><strong>该草稿当前状态：{revisionStateLabel(history.find(h => h.draftId === historyView.draftId)?.state || '')}</strong><p>状态来自当前草稿 head，不解释为该历史时点的状态。历史正文只读；旧决定与覆盖不能继承为当前快照的新授权。</p></div>
        <div className="rr-callout">当前审核草稿保持不变。这里只显示该修订的冻结快照、覆盖与正文；不写入文件，不产生决定。</div>
        <CoveragePanel view={historyView} history />
        <div className="rr-code">该修订快照 {historyView.proposal.snapshotId}<br />Manifest {historyView.proposal.manifestHash}<br />coverage 与 snapshot 来自修订 {historyView.revision} 的同一个 RevisionView；状态来自当前草稿 head</div>
        {(() => { const n = historyView.proposal.nodes.find(n => n.kind === 'Story') || historyView.proposal.nodes[0]; return n && <section className="rr-plan-target" key={n.localId}><strong>{n.title}</strong><small>{n.localId} · {n.kind} · 修订 {historyView.revision} · 只读</small><p>{n.value}</p>{n.scenarios.map(s => <section className="rr-section" key={s.localId}><h4>{s.title} · {s.branch}</h4><p>Given {s.given}</p><p>When {s.when}</p><p>Then {s.then}</p>{s.acceptance.map(a => <p className="rr-ac" key={a.localId}>{a.localId} · {a.text}</p>)}</section>)}</section>; })()}
      </> : history.length ? <>
        <p className="rr-prose">每条草稿使用自己的 <code>RevisionView</code>、覆盖投影和冻结快照；列表显示该行当前状态、快照与覆盖摘要，进入后显示完整覆盖卡片。当前草稿、选择、活动节点与接纳计划不改变。</p>
        <div className="rr-history-list">{history.map(h => { const input = historyInputs[h.draftId], invalid = !!input?.error; return <section className="rr-history-card" key={h.draftId + ':' + h.revision} data-history-draft={h.draftId} data-history-revision={h.revision} data-history-snapshot={h.proposal.snapshotId}>
          <header className="rr-history-head"><div><strong>{revisionRowTitle(h)}</strong><p>草稿 {h.draftId} · 当前修订 {h.revision}</p></div><span className={'rr-state rr-state-' + revisionStateTone(h.state)}>{revisionStateLabel(h.state)}</span></header>
          <div className="rr-history-meta">快照 {shortHash(h.proposal.snapshotId)} · Manifest {shortHash(h.proposal.manifestHash)}<br />{coverageSummary(h.coverage)}<br />覆盖与快照仅来自本行 RevisionView；列表不展开遗漏卡片。</div>
          <div className="rr-history-actions">
            <button className="rr-btn" disabled={busy} onClick={() => { setHistoryInputs(prev => ({ ...prev, [h.draftId]: { value: prev[h.draftId]?.value ?? String(h.revision - 1), error: '' } })); setHistoryView(h); }}>查看当前修订（只读）</button>
            {h.revision > 1 ? <label className="rr-history-revision"><span>指定历史修订（1–{h.revision - 1}）</span><input className="rr-input" inputMode="numeric" aria-label={'为草稿 ' + h.draftId + ' 指定历史修订'} aria-invalid={invalid} value={input?.value ?? String(h.revision - 1)} onChange={e => setHistoryInputs(prev => ({ ...prev, [h.draftId]: { value: e.target.value, error: '' } }))}/><button className="rr-btn" disabled={busy} onClick={() => openHistoryRevision(h)}>打开只读</button></label> : <span className="rr-muted rr-history-first">当前为首个修订，暂无更早历史。</span>}
          </div>
          {invalid && <p className="rr-history-error rr-field-error" role="alert">{input!.error}</p>}
          <p className="rr-history-readonly">打开后只替换本次历史查看内容；当前草稿、选择、活动节点与接纳计划保持不变。</p>
        </section>; })}</div>
      </> : <p>没有语义候选历史；旧词法草稿没有被提升为语义完成。</p>}</>}
      {dialog === 'scope' && <><button className="rr-btn" disabled={busy} onClick={() => { setHistoryView(null); setDialog('history'); void load(); }}>修订历史</button><p className="rr-prose">安全冻结产品源码；链接、越界、换源拒绝。仅fileId/行号读取冻结视图，不提供任意路径。凭据及辅助payload遮罩，动态依赖与预算遗漏保留未知。</p><div className="rr-code">Snapshot {view?.proposal.snapshotId || run?.snapshotId || '尚未冻结'}<br />Manifest {view?.proposal.manifestHash || '尚无'}<br />读取审计 {run?.readReceiptHash || '未返回审计hash'}<br />已分析fileId {coverage.known && view ? view.coverage.analyzedFileIds.join('、') || '无' : '未知'}</div><p>源码读取和网络发送预算按真实宿主账本计算；读取覆盖不等于语义覆盖或远端送达。</p></>}
      <p ref={errorRef} role="alert" className="rr-muted">{error}</p></div><footer className="rr-dialog-foot"><button className="rr-btn" onClick={() => { setDialog(null); setAck(false); }}>{dialog === 'history' ? '返回当前审核' : '返回'}</button>{dialog === 'analysis' && <><button className="rr-btn" onClick={() => { setDialog(null); setTarget(null); setSendConsent(false); }}>仅保留项目绑定</button><button className="rr-btn primary" disabled={busy || !matchesCurrentDraft || !sendConsent} onClick={start}>启动逆向</button></>}{dialog === 'plan' && <button className="rr-btn primary" disabled={busy || !ack || !plan || !view || !planMatches(plan, view, selection) || dirty} onClick={commit}>接纳选中候选</button>}{dialog === 'reconcile' && <><button className="rr-btn" disabled={busy || !permission} onClick={reconcile}>只读核对journal</button><button className="rr-btn primary" disabled={busy || !journalChecked || !ack || !result?.pending.length || !!result?.conflicts.length || !commitRequest.current || !permission} onClick={resume}>只继续未写目标</button></>}{dialog === 'reject' && <button className="rr-btn danger" disabled={busy || !ack} onClick={reject}>确认拒绝</button>}</footer></dialog>
    <dialog className="rr-evidence-dialog" ref={sourceRef} onCancel={() => { sourceRequest.current++; setSourceOpen(false); }}><div id="evidence-body"><header className="rr-dialog-head"><div><h2>源码证据 · {sourceMetadata?.relativePath || evidence?.fileId}</h2><p>{sourceMetadata?.language || '定位读取中'} · {liveSource ? '实时源码' : sourceBusy && !sourceMetadata ? '核验中' : '冻结正文'} · 分页 · 只读</p></div><button className="rr-close" onClick={() => { sourceRequest.current++; setSourceOpen(false); }} aria-label="关闭证据">×</button></header><div className="rr-evidence-meta">安全路径 {sourceMetadata?.relativePath || '尚未核对'} · 共 {sourceMetadata?.lineCount ?? '未知'} 行<br />Snapshot {shortHash(sourceMetadata?.snapshot.snapshotId)} · Manifest {shortHash(sourceMetadata?.snapshot.manifestHash)}<br />原字节 SHA256 {sourceMetadata?.sourceHash || source?.sourceHash || evidence?.sourceHash || '尚未核对'}<br />安全视图 SHA256 {sourceMetadata?.viewHash || '尚未核对'}<br />引用片段 {evidence?.startLine ?? '未知'}–{evidence?.endLine ?? '未知'} · 片段 SHA256 {evidence?.excerptHash || '尚未核对'}<br /><strong>{sourceProgress}</strong> · 每段最多 200 行／24 KiB<br />{liveSource ? '仅读取引用附近；当前文件必须与原引用哈希一致。' : '引用真实不等于语义已批准；分页只读同一冻结快照，不读取当前磁盘。'}</div>{sourceError && <div className="rr-evidence-notice"><p role="alert" className="rr-callout rr-evidence-alert"><strong>{sourceAlertTitle}</strong>{sourceAlertBody}{sourceAlertSuffix}</p></div>}<div className="rr-source-scroll" ref={sourceScrollRef} tabIndex={0} aria-label={liveSource ? '实时源码片段' : '冻结源码片段'}>{sourceBusy ? <p className="rr-prose">正在核验源码…（不显示旧缓存为当前证据）</p> : <>{!sourceError && !evidencePages.length && <p className="rr-prose">{liveSource ? '当前没有可显示的实时行。' : '当前没有可显示的冻结行。'}</p>}{evidencePages.map(page => splitSourceLines(page.content).map((line, i) => { const lineNo = page.startLine + i, highlighted = !!evidence && lineNo >= evidence.startLine && lineNo <= evidence.endLine; return <div className={'rr-source-line' + (highlighted ? ' highlight' : '')} data-line={lineNo} key={page.startLine + ':' + i}><b>{lineNo}</b><mark>{line || ' '}</mark></div>; }))}</>}</div><footer className="rr-dialog-foot"><span className="rr-muted">{sourceProgress} · 只读</span><button className="rr-btn" onClick={() => { sourceRequest.current++; setSourceOpen(false); }}>返回审核</button></footer></div></dialog>
    <dialog className="rr-dialog" ref={scenarioRef} onCancel={() => setScenario(null)}><header className="rr-dialog-head"><h2>审核并编辑场景与AC</h2></header><div className="rr-dialog-scroll" tabIndex={0}>{scenario && <div className="rr-fields">{(['title', 'given', 'when', 'then'] as const).map(key => <label className="rr-field" key={key}>{key}<textarea className="rr-input" readOnly={!writable} value={scenario[key]} onChange={e => setScenario({ ...scenario, [key]: e.target.value })}/></label>)}<label className="rr-field">分支<select className="rr-input" disabled={!writable} value={scenario.branch} onChange={e => setScenario({ ...scenario, branch: e.target.value as ScenarioCandidate['branch'] })}>{['normal', 'alternative', 'error', 'permission', 'boundary'].map(b => <option key={b}>{b}</option>)}</select></label>{scenario.acceptance.map((a, i) => <label className="rr-field" key={a.localId}>{a.localId}<textarea className="rr-input" readOnly={!writable} value={a.text} onChange={e => setScenario({ ...scenario, acceptance: scenario.acceptance.map((v, j) => j === i ? { ...v, text: e.target.value } : v) })}/></label>)}<p className="rr-callout">修改文字不产生源码证明，关键权限、状态、写入必须重新校验证据；保存为新修订后才能prepare。</p></div>}</div><footer className="rr-dialog-foot"><button className="rr-btn" onClick={() => setScenario(null)}>返回</button><button className="rr-btn primary" disabled={!scenario || nodeLocked} onClick={() => {
            if (node && scenario)
                updateNode({ scenarios: node.scenarios.map(s => s.localId === scenario.localId ? scenario : s) });
            setScenario(null);
        }}>保存场景编辑到草稿</button></footer></dialog>
  </div>;
}
