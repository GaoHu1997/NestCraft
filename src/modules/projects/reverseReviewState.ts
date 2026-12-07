import type { SemanticNode, SemanticProposal, ReviewPlan, RevisionView, RunView, RequestLookup, EvidenceRef, SourceLines, SourceMetadata, SourceSnapshotIdentity } from '../../api/reverse-review-types';
import type { reverseReviewApi } from '../../api/reverse-review';
/** Errors propagate; only the explicit missing variant means no row at query time. */
export async function lookupOriginalRequest(api: Pick<typeof reverseReviewApi, 'queryRequest'>, projectId: string, requestId: string): Promise<RequestLookup> {
    const reply = await api.queryRequest(projectId, requestId);
    if (reply?.status === 'missing') return reply;
    if (reply?.status !== 'found' || reply.run.projectId !== projectId || reply.run.requestId !== requestId || !reply.run.id)
        throw new Error('原请求身份不匹配');
    return reply;
}
/** Fetch both projections using the same immutable identity and requested page range. */
export async function readEvidencePage(api: Pick<typeof reverseReviewApi, 'source' | 'sourceMetadata'>, projectId: string, snapshotId: string, manifestHash: string, ref: EvidenceRef, startLine = ref.startLine, knownLineCount?: number, checkExcerpt = true): Promise<{ source: SourceLines; metadata: SourceMetadata }> {
    if (startLine < ref.startLine || startLine > ref.endLine) throw new Error('证据页游标越界');
    if (knownLineCount !== undefined && (!Number.isSafeInteger(knownLineCount) || knownLineCount < 1)) throw new Error('冻结行数无效');
    const pageEnd = Math.min(ref.endLine, startLine + 199, knownLineCount ?? Number.MAX_SAFE_INTEGER);
    if (pageEnd < startLine) throw new Error('证据页游标越界');
    const args = [projectId, snapshotId, manifestHash, ref.fileId, startLine, pageEnd] as const;
    const [source, metadata] = await Promise.all([api.source(...args), api.sourceMetadata(...args)]);
    assertSourceMetadata(metadata, projectId, snapshotId, manifestHash, ref, startLine, pageEnd);
    if (source.snapshot.projectId !== projectId || source.snapshot.snapshotId !== snapshotId || source.snapshot.manifestHash !== manifestHash ||
        source.snapshot.sourceViewHash !== metadata.snapshot.sourceViewHash || source.snapshot.policyVersion !== metadata.snapshot.policyVersion ||
        source.snapshot.normalizerVersion !== metadata.snapshot.normalizerVersion || source.fileId !== ref.fileId ||
        source.sourceHash !== ref.sourceHash || source.sourceHash !== metadata.sourceHash || metadata.startLine !== source.startLine ||
        metadata.endLine !== source.endLine || source.startLine !== startLine || source.endLine < source.startLine ||
        source.endLine > pageEnd || source.endLine > metadata.lineCount ||
        (source.nextStartLine !== null && (source.nextStartLine !== source.endLine + 1 || source.nextStartLine > metadata.lineCount)) ||
        (checkExcerpt && source.startLine === ref.startLine && source.endLine === ref.endLine && source.excerptHash !== ref.excerptHash))
        throw new Error('冻结证据与定位元数据不匹配');
    return { source, metadata };
}
/** Metadata is part of the same frozen identity; the requested range must already be legal. */
export async function readEvidenceMetadata(api: Pick<typeof reverseReviewApi, 'sourceMetadata'>, projectId: string, snapshotId: string, manifestHash: string, ref: EvidenceRef, startLine = ref.startLine, endLine = Math.min(ref.endLine, startLine + 199)): Promise<SourceMetadata> {
    if (startLine < ref.startLine || startLine > ref.endLine || endLine < startLine || endLine > ref.endLine) throw new Error('证据页游标越界');
    const metadata = await api.sourceMetadata(projectId, snapshotId, manifestHash, ref.fileId, startLine, endLine);
    assertSourceMetadata(metadata, projectId, snapshotId, manifestHash, ref, startLine, endLine);
    return metadata;
}
function assertSourceMetadata(metadata: SourceMetadata, projectId: string, snapshotId: string, manifestHash: string, ref: EvidenceRef, startLine: number, endLine: number): void {
    const keys: (keyof SourceSnapshotIdentity)[] = ['projectId', 'snapshotId', 'manifestHash', 'sourceViewHash', 'policyVersion', 'normalizerVersion'];
    const path = metadata.relativePath;
    if (metadata.snapshot.policyVersion === 'semantic-source-live-v1' && metadata.sourceHash !== ref.sourceHash)
        throw new Error('当前源码与原引用不一致；保留候选，重新分析后再审核。');
    if (metadata.snapshot.projectId !== projectId || metadata.snapshot.snapshotId !== snapshotId || metadata.snapshot.manifestHash !== manifestHash ||
        keys.some(k => typeof metadata.snapshot[k] !== 'string' || !metadata.snapshot[k]) || metadata.fileId !== ref.fileId ||
        metadata.sourceHash !== ref.sourceHash || metadata.startLine !== startLine || metadata.endLine < startLine ||
        metadata.endLine > endLine || metadata.endLine > metadata.lineCount || !Number.isSafeInteger(metadata.lineCount) || metadata.lineCount < 1 ||
        !path || /[:\\\u0000-\u001f]/.test(path) || path.split('/').some(s => !s || s === '.' || s === '..'))
        throw new Error('冻结证据与定位元数据不匹配');
}
/** One frozen source page has exactly one array entry per inclusive source line. */
export function splitSourceLines(content: string): string[] {
    if (content === '') return [];
    const lines = content.split('\n');
    if (content.endsWith('\n')) lines.pop();
    return lines;
}
export interface EvidenceLoadOptions {
    pageLimit?: number;
    byteLimit?: number;
    isCurrent?: () => boolean;
    onPage?: (pages: SourceLines[], metadata: SourceMetadata) => void;
}
export interface EvidenceLoadResult {
    pages: SourceLines[];
    metadata: SourceMetadata | null;
    complete: boolean;
    error: string;
    permissionDenied: boolean;
    cancelled: boolean;
}
/**
 * Read one immutable frozen file from line 1 to its host-reported lineCount.
 * Later pages are bounded by that same metadata value; a short backend page is
 * accepted only when its nextStartLine continues from the actual endLine.
 */
export async function loadEvidencePages(api: Pick<typeof reverseReviewApi, 'source' | 'sourceMetadata'>, projectId: string, snapshotId: string, manifestHash: string, ref: EvidenceRef, options: EvidenceLoadOptions = {}): Promise<EvidenceLoadResult> {
    const pageLimit = options.pageLimit ?? 512, byteLimit = options.byteLimit ?? 24 * 1024;
    const current = options.isCurrent ?? (() => true);
    const base: EvidenceLoadResult = { pages: [], metadata: null, complete: false, error: '', permissionDenied: false, cancelled: false };
    const wholeRef = { ...ref, startLine: 1, endLine: Number.MAX_SAFE_INTEGER };
    let probe: SourceMetadata;
    try {
        const probeEnd = Math.min(ref.endLine, ref.startLine + 199);
        probe = await readEvidenceMetadata(api, projectId, snapshotId, manifestHash, ref, ref.startLine, probeEnd);
    } catch (error) {
        if (!current()) return { ...base, cancelled: true };
        return { ...base, error: '首段读取失败 · ' + evidenceFailureText(error), permissionDenied: isPermissionFailure(error) };
    }
    if (!current()) return { ...base, cancelled: true };
    if (probe.snapshot.policyVersion === 'semantic-source-live-v1') {
        const start = Math.max(1, ref.startLine - 3), end = Math.min(probe.lineCount, ref.endLine + 3);
        const bounded = { ...ref, startLine: start, endLine: end };
        const pages: SourceLines[] = [];
        try {
            for (let from = start; from <= end;) {
                if (!current()) return { ...base, cancelled: true };
                if (pages.length >= pageLimit) throw new Error('引用范围超过安全分页上限');
                const { source, metadata } = await readEvidencePage(api, projectId, snapshotId, manifestHash, bounded, from, probe.lineCount, false);
                if (!current()) return { ...base, cancelled: true };
                if (metadata.viewHash !== probe.viewHash || metadata.lineCount !== probe.lineCount ||
                    splitSourceLines(source.content).length !== source.endLine - source.startLine + 1 ||
                    new TextEncoder().encode(source.content).length > byteLimit)
                    throw new Error('当前源码与原引用不一致；保留候选，重新分析后再审核。');
                pages.push(source);
                if (source.endLine >= end) break;
                if (source.nextStartLine !== source.endLine + 1) throw new Error('实时源码后页无法连续读取');
                from = source.nextStartLine;
            }
            const excerpt = pages.map(page => {
                const lines = page.content.match(/[^\n]*\n|[^\n]+$/g) ?? [];
                return lines.slice(Math.max(0, ref.startLine - page.startLine), Math.max(0, ref.endLine - page.startLine + 1)).join('');
            }).join('');
            const hash = await crypto.subtle.digest('SHA-256', new TextEncoder().encode(excerpt));
            if (!current()) return { ...base, cancelled: true };
            const excerptHash = 'sha256:' + Array.from(new Uint8Array(hash), b => b.toString(16).padStart(2, '0')).join('');
            if (excerptHash !== ref.excerptHash) throw new Error('当前源码与原引用不一致；保留候选，重新分析后再审核。');
            options.onPage?.(pages, probe);
            return { ...base, pages, metadata: probe, complete: true };
        } catch (error) {
            if (!current()) return { ...base, cancelled: true };
            return { ...base, metadata: probe, error: evidenceFailureText(error), permissionDenied: isPermissionFailure(error) };
        }
    }
    const lineCount = probe.lineCount;
    const reject = (error: string, permissionDenied = false): EvidenceLoadResult => ({ ...base, metadata: probe, error, permissionDenied });
    if (ref.startLine < 1 || ref.endLine < ref.startLine || ref.endLine > lineCount)
        return reject('证据行界超出冻结文件');
    let first: Awaited<ReturnType<typeof readEvidencePage>>;
    try {
        first = await readEvidencePage(api, projectId, snapshotId, manifestHash, wholeRef, 1, lineCount);
    } catch (error) {
        if (!current()) return { ...base, cancelled: true };
        return reject('首段读取失败 · ' + failureText(error), isPermissionFailure(error));
    }
    if (!current()) return { ...base, cancelled: true };
    try {
        if (first.metadata.lineCount !== lineCount || first.metadata.viewHash !== probe.viewHash ||
            first.metadata.relativePath !== probe.relativePath || first.source.sourceHash !== probe.sourceHash)
            throw new Error('分页期间冻结文件身份或行数发生变化');
        if (first.source.startLine !== 1 || first.source.endLine < 1 || first.source.endLine > lineCount)
            throw new Error('首段返回区间异常');
        if (new TextEncoder().encode(first.source.content).length > byteLimit)
            throw new Error('首段超过 24 KiB 分段上限');
        if (splitSourceLines(first.source.content).length !== first.source.endLine - first.source.startLine + 1)
            throw new Error('首段正文行数与返回区间不一致');
    } catch (error) {
        return reject(failureText(error));
    }
    const pages: SourceLines[] = [first.source];
    const emit = () => options.onPage?.([...pages], first.metadata);
    emit();
    if (first.source.nextStartLine === null) {
        if (first.source.endLine !== lineCount)
            return { ...base, pages, metadata: first.metadata, error: 'ANALYSIS_SOURCE_RANGE · 首段停在 ' + first.source.endLine + '，冻结正文共 ' + lineCount + ' 行' };
        return { ...base, pages, metadata: first.metadata, complete: true };
    }
    const inspectRange = async (startLine: number) => {
        try {
            const meta = await api.sourceMetadata(projectId, snapshotId, manifestHash, ref.fileId, startLine, Math.min(lineCount, startLine + 199));
            if (meta.startLine !== startLine || meta.endLine < startLine || meta.endLine > lineCount)
                return 'ANALYSIS_SOURCE_RANGE · 宿主返回区间 ' + meta.startLine + '–' + meta.endLine + '，超出冻结总行数 ' + lineCount + '；异常页已丢弃';
        } catch { /* not a range anomaly; keep the safe failure text */ }
        return '';
    };
    let startLine = first.source.nextStartLine;
    while (startLine !== null) {
        if (!current()) return { ...base, pages, metadata: first.metadata, cancelled: true };
        if (pages.length >= pageLimit)
            return { ...base, pages, metadata: first.metadata, error: '冻结正文超过安全分页上限；完整正文未确认' };
        const expected = startLine;
        let page: SourceLines;
        try {
            page = (await readEvidencePage(api, projectId, snapshotId, manifestHash, wholeRef, expected, lineCount)).source;
        } catch (error) {
            if (!current()) return { ...base, pages, metadata: first.metadata, cancelled: true };
            const range = await inspectRange(expected);
            if (!current()) return { ...base, pages, metadata: first.metadata, cancelled: true };
            return { ...base, pages, metadata: first.metadata, error: range || ('后页读取失败 · ' + failureText(error)), permissionDenied: isPermissionFailure(error) };
        }
        if (!current()) return { ...base, pages, metadata: first.metadata, cancelled: true };
        if (page.snapshot.projectId !== projectId || page.snapshot.snapshotId !== snapshotId || page.snapshot.manifestHash !== manifestHash || page.sourceHash !== first.source.sourceHash)
            return { ...base, pages, metadata: first.metadata, error: '分页期间冻结来源身份发生变化；异常页已丢弃' };
        if (page.startLine !== expected || page.endLine < page.startLine || page.endLine > lineCount)
            return { ...base, pages, metadata: first.metadata, error: 'ANALYSIS_SOURCE_RANGE · 返回区间 ' + page.startLine + '–' + page.endLine + '，超出冻结总行数 ' + lineCount + '；异常页已丢弃' };
        if (new TextEncoder().encode(page.content).length > byteLimit)
            return { ...base, pages, metadata: first.metadata, error: '分页超过 24 KiB 分段上限；异常页已丢弃' };
        if (splitSourceLines(page.content).length !== page.endLine - page.startLine + 1)
            return { ...base, pages, metadata: first.metadata, error: '分页正文行数与返回区间不一致；异常页已丢弃' };
        pages.push(page);
        emit();
        if (page.nextStartLine === null) {
            if (page.endLine !== lineCount)
                return { ...base, pages, metadata: first.metadata, error: 'ANALYSIS_SOURCE_RANGE · 末页停在 ' + page.endLine + '，冻结正文共 ' + lineCount + ' 行' };
            return { ...base, pages, metadata: first.metadata, complete: true };
        }
        if (page.nextStartLine <= page.startLine || page.nextStartLine > lineCount)
            return { ...base, pages, metadata: first.metadata, error: 'ANALYSIS_SOURCE_RANGE · 下一段起点 ' + page.nextStartLine + ' 超出冻结总行数 ' + lineCount };
        startLine = page.nextStartLine;
    }
    return { ...base, pages, metadata: first.metadata };
}
function evidenceFailureText(error: unknown): string {
    if (error instanceof Error && error.message.startsWith('当前源码与原引用不一致')) return error.message;
    return failureText(error);
}
export function isPermissionFailure(error: unknown): boolean {
    return !!error && typeof error === 'object' && 'code' in error && /permission_denied/i.test(String(error.code));
}
/** Run resultRevision/resultHash identify immutable generation history, never the review head. */
export async function readRunHead(api: Pick<typeof reverseReviewApi, 'get'>, projectId: string, run: RunView): Promise<RevisionView | null> {
    if (run.projectId !== projectId) throw new Error('任务项目不匹配');
    if (!run.draftId || run.resultRevision === null) return null;
    const next = await api.get(projectId, run.draftId);
    if (next.projectId !== projectId || next.draftId !== run.draftId || next.revision < run.resultRevision ||
        (next.revision === run.resultRevision && (next.proposal.snapshotId !== run.snapshotId || next.proposalHash !== run.resultHash)))
        throw new Error('当前审核修订与原任务身份不匹配');
    return next;
}
export function needsReconciliation(plan: ReviewPlan | null): boolean { return !!plan && ['committing', 'partial', 'unknown'].includes(plan.state); }
export function terminalPlan(plan: ReviewPlan): boolean { return ['accepted_candidate', 'rejected', 'expired'].includes(plan.state); }
export function selectClosure(nodes: SemanticNode[], selection: string[], id: string, checked: boolean): string[] {
    const selected = new Set(selection), map = new Map(nodes.map(n => [n.localId, n]));
    if (checked) {
        let next: string | null = id;
        const visited = new Set<string>();
        while (next) {
            if (visited.has(next) || !map.has(next))
                throw new Error('候选父链无效');
            visited.add(next);
            selected.add(next);
            next = map.get(next)!.parentLocalId;
        }
    }
    else {
        const remove = (key: string) => { selected.delete(key); nodes.filter(n => n.parentLocalId === key).forEach(n => remove(n.localId)); };
        remove(id);
    }
    return nodes.filter(n => selected.has(n.localId)).map(n => n.localId);
}
export function remainingClosure(view: RevisionView): string[] { let result: string[] = []; for (const n of view.proposal.nodes.filter(n => n.kind === 'Story' && !view.accepted.includes(n.localId)))
    result = selectClosure(view.proposal.nodes, result, n.localId, true); return result; }
export function sameSelection(a: string[], b: string[]): boolean { return a.length === b.length && a.every(x => b.includes(x)); }
export function canPrepare(view: RevisionView | null, dirty: boolean, selection: string[], writable: boolean): boolean { return !!view && writable && !dirty && view.state !== 'rejected' && selection.some(id => !view.accepted.includes(id)); }
export function planMatches(plan: ReviewPlan, view: RevisionView, selection: string[]): boolean { return plan.projectId === view.projectId && plan.draftId === view.draftId && plan.revision === view.revision && plan.proposalHash === view.proposalHash && plan.manifestHash === view.proposal.manifestHash && sameSelection(plan.selection, selection) && plan.expiresAt > Date.now(); }
export function editNode(proposal: SemanticProposal, id: string, patch: Partial<SemanticNode>): SemanticProposal { return { ...proposal, nodes: proposal.nodes.map(n => n.localId === id ? { ...n, ...patch } : n) }; }
export function requestIdentity(kind: string): string { return 'reverse-ui:' + kind + ':' + crypto.randomUUID(); }
export interface PendingReference {
    runId?: string;
    startRequestId?: string;
    planHash?: string;
    commitRequestId?: string;
}
/** Only opaque local IDs are persisted. Restart queries original run/plan and never writes. */
export function pendingKey(projectId: string): string { return 'nestcraft:reverse-review:' + projectId; }
export function readPending(projectId: string): PendingReference { try {
    return JSON.parse(localStorage.getItem(pendingKey(projectId)) || '{}') as PendingReference;
}
catch {
    return {};
} }
export function writePending(projectId: string, value: PendingReference): void { localStorage.setItem(pendingKey(projectId), JSON.stringify(value)); }
export interface DraftBuffer {
    view: RevisionView | null;
    proposal: SemanticProposal | null;
    selection: string[];
    nodeId: string;
    dirty: boolean;
}
const buffers = new Map<string, DraftBuffer>();
/** Window-memory only: preserve unsaved edits across project/tab mounts, never send or persist source bodies. */
export function readDraftBuffer(projectId: string): DraftBuffer | undefined { const v = buffers.get(projectId); return v ? structuredClone(v) : undefined; }
export function writeDraftBuffer(projectId: string, value: DraftBuffer): void { buffers.set(projectId, structuredClone(value)); }
export function failureText(error: unknown): string { if (error && typeof error === 'object' && 'code' in error) {
    const e = error as {
        code: unknown;
        safeMessage?: unknown;
        diagnosticId?: unknown;
    };
    return String(e.safeMessage || '操作未完成；当前草稿保留') + ' · ' + String(e.code) + (e.diagnosticId ? ' · ' + String(e.diagnosticId) : '');
} return '操作结果未确认；请查询原任务或计划，当前草稿保留。'; }
