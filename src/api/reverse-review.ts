import { invoke } from '@/api';
import type { AnalysisPreview, AnalysisProcess, AnalysisSelection, AnalysisTargetView, CommitView, PrepareReview, ReviewPlan, RevisionView, RunView, SaveReview, SourceLines, SourceMetadata, RequestLookup } from './reverse-review-types';
/** These commands parse the raw InvokeBody::Json via Request, so arguments are top-level.
 * Only a real user action in the main window calls writes; no AI decision token exists. */
export const reverseReviewApi = {
    list: (projectId: string) => invoke<RevisionView[]>('reverse_review_list', { projectId }),
    get: (projectId: string, draftId: string, revision: number | null = null) => invoke<RevisionView>('reverse_review_get', { projectId, draftId, revision }),
    save: (input: SaveReview) => invoke<RevisionView>('reverse_review_save', { ...input }),
    source: (projectId: string, snapshotId: string, manifestHash: string, fileId: string, startLine: number, endLine: number) => invoke<SourceLines>('reverse_review_source', { projectId, snapshotId, manifestHash, fileId, startLine, endLine }),
    target: (projectId: string, selection: AnalysisSelection) => invoke<AnalysisTargetView>('reverse_analysis_target', { projectId, selection }),
    preview: (projectId: string, selection: AnalysisSelection, draftId: string | null, expectedProposalRevision: number) =>
        invoke<AnalysisPreview>('reverse_analysis_preview', { projectId, selection, draftId, expectedProposalRevision }),
    runs: (projectId: string) => invoke<RunView[]>('reverse_analysis_runs', { projectId }),
    process: (projectId: string, runId: string) => invoke<AnalysisProcess>('reverse_analysis_process', { projectId, runId }),
    start: (input: {
        projectId: string;
        selection: AnalysisSelection;
        expectedConfigHash: string;
        expectedPlanHash: string;
        requestId: string;
        draftId: string | null;
        expectedProposalRevision: number;
        sendConfirmed: boolean;
    }) => invoke<RunView>('reverse_analysis_start', { ...input }),
    status: (projectId: string, runId: string) => invoke<RunView>('reverse_analysis_status', { projectId, runId }),
    queryRequest: (projectId: string, requestId: string) => invoke<RequestLookup>('reverse_analysis_query_request', { projectId, requestId }),
    sourceMetadata: (projectId: string, snapshotId: string, manifestHash: string, fileId: string, startLine: number, endLine: number) => invoke<SourceMetadata>('reverse_review_source_metadata', { projectId, snapshotId, manifestHash, fileId, startLine, endLine }),
    stop: (projectId: string, runId: string, expectedRevision: number) => invoke<RunView>('reverse_analysis_stop', { projectId, runId, expectedRevision }),
    prepare: (input: PrepareReview) => invoke<ReviewPlan>('reverse_accept_prepare', { ...input }),
    plan: (projectId: string, planHash: string) => invoke<ReviewPlan>('reverse_accept_plan', { projectId, planHash }),
    commit: (projectId: string, planHash: string, requestId: string) => invoke<CommitView>('reverse_accept_commit', { projectId, planHash, requestId }),
    reconcile: (projectId: string, planHash: string) => invoke<CommitView>('reverse_review_reconcile', { projectId, planHash }),
    reject: (projectId: string, draftId: string, expectedRevision: number, requestId: string) => invoke<RevisionView>('reverse_review_reject', { projectId, draftId, expectedRevision, requestId }),
};
