/** FEAT005 exact proposed Rust DTO projection; generated from interface-pins.json. Not mounted. */
export type NodeKind = 'Epic' | 'Feature' | 'Story';
export type ClaimKind = 'input' | 'output' | 'validation' | 'permission' | 'state' | 'error' | 'storage' | 'call' | 'unknown';
export type Provenance = 'observed' | 'inferred' | 'unknown' | 'conflicting';
export type ScenarioBranch = 'normal' | 'alternative' | 'error' | 'permission' | 'boundary';
export type AnalysisPhase = 'resolve' | 'preflight' | 'request' | 'read' | 'submit' | 'finalize';
export type RemoteState = 'notSent' | 'possiblySent' | 'responseStarted' | 'completed' | 'cancelledUnknown';
export interface SourceSnapshotIdentity {
    projectId: string;
    snapshotId: string;
    manifestHash: string;
    policyVersion: string;
    normalizerVersion: string;
    sourceViewHash: string;
}
export interface SourceRedaction {
    startLine: number;
    endLine: number;
    reason: string;
}
export interface SourceLines {
    snapshot: SourceSnapshotIdentity;
    fileId: string;
    sourceHash: string;
    startLine: number;
    endLine: number;
    content: string;
    excerptHash: string;
    redactions: Array<SourceRedaction>;
    nextStartLine: number | null;
}
/** GUI projection from query-v4 reverse_query.rs; shared SourceLines is unchanged. */
export interface SourceMetadata {
    snapshot: SourceSnapshotIdentity;
    fileId: string;
    relativePath: string;
    language: string;
    sourceHash: string;
    viewHash: string;
    byteLength: number;
    lineCount: number;
    redactionCount: number;
    startLine: number;
    endLine: number;
}
export type RequestLookup = { status: 'found'; run: RunView } | { status: 'missing' };
export interface EvidenceRef {
    fileId: string;
    sourceHash: string;
    startLine: number;
    endLine: number;
    excerptHash: string;
}
export interface Claim {
    id: string;
    kind: ClaimKind;
    text: string;
    provenance: Provenance;
    evidence: Array<EvidenceRef>;
    limitations: Array<string>;
}
export interface AcceptanceCandidate {
    localId: string;
    text: string;
    claimIds: Array<string>;
}
export interface ScenarioCandidate {
    localId: string;
    title: string;
    given: string;
    when: string;
    then: string;
    branch: ScenarioBranch;
    claimIds: Array<string>;
    acceptance: Array<AcceptanceCandidate>;
}
export interface SemanticNode {
    localId: string;
    kind: NodeKind;
    parentLocalId: string | null;
    title: string;
    value: string;
    scope: Array<string>;
    excluded: Array<string>;
    provenance: Provenance;
    claimIds: Array<string>;
    scenarios: Array<ScenarioCandidate>;
}
export interface OmittedFile {
    fileId: string;
    reason: string;
}
export interface ProposalCoverage {
    analyzedFileIds: Array<string>;
    omitted: Array<OmittedFile>;
}
export interface SemanticProposal {
    schemaVersion: number;
    snapshotId: string;
    manifestHash: string;
    claims: Array<Claim>;
    nodes: Array<SemanticNode>;
    unknowns: Array<string>;
    coverage: ProposalCoverage;
}
export interface AnalysisBudget {
    contextWindow: number;
    contextWindowKnown: boolean;
    maxOutputTokens: number;
    totalTimeoutMs: number;
    maxRounds: number;
    maxToolCalls: number;
    maxSourceBytes: number;
    maxProposalBytes: number;
}
export interface AnalysisSelection {
    providerId: string;
    modelRowId: string;
    modelId: string;
    protocol: string;
    endpointId: string;
    effort: string | null;
}
export interface AnalysisError {
    code: string;
    phase: AnalysisPhase;
    retryable: boolean;
    remoteState: RemoteState;
    diagnosticId: string;
    safeMessage: string;
    partialCoverage: Array<string> | null;
}
export interface ProposalValidation {
    structure: string;
    evidence: string;
    semanticReviewRequired: boolean;
    claimCount: number;
    evidenceCount: number;
    nodeCount: number;
    scenarioCount: number;
    acceptanceCount: number;
    limitations: Array<string>;
}
export interface CandidateDocument {
    localId: string;
    kind: string;
    relativePath: string;
    formalId: string;
    content: string;
    contentHash: string;
}
export interface CoverageOmission {
    fileId: string | null;
    relativePath: string;
    reason: string;
}
/** Host projection: immutable snapshot omissions plus the candidate's own omissions. */
export interface ReviewCoverage {
    analyzedFileIds: Array<string>;
    omitted: Array<CoverageOmission>;
    partial: boolean;
}
export interface RevisionView {
    draftId: string;
    projectId: string;
    revision: number;
    proposalHash: string;
    analysisContext: string;
    proposal: SemanticProposal;
    coverage: ReviewCoverage;
    validation: ProposalValidation;
    selection: Array<string>;
    accepted: Array<string>;
    state: string;
    createdAt: number;
}
export interface SaveReview {
    projectId: string;
    draftId: string | null;
    expectedRevision: number;
    requestId: string;
    proposal: SemanticProposal;
    selection: Array<string>;
}
export interface PrepareReview {
    projectId: string;
    draftId: string;
    revision: number;
    proposalHash: string;
    manifestHash: string;
    selection: Array<string>;
    requestId: string;
}
export interface ReviewPlan {
    schemaVersion: number;
    projectId: string;
    draftId: string;
    revision: number;
    proposalHash: string;
    manifestHash: string;
    snapshotId: string;
    originRunId: string | null;
    sourceInventoryRevision: string;
    selection: Array<string>;
    idMap: Record<string, string>;
    targets: Array<CandidateDocument>;
    managedLinkUpdates: Array<ManagedLinkUpdate>;
    rendererVersion: string;
    expiresAt: number;
    planHash: string;
    state: string;
    batchId: string;
}
export interface ManagedLinkUpdate {
    localId: string;
    relativePath: string;
    creatorPlanHash: string;
    baseHash: string;
    baseContent: string;
    addedChildLinks: Array<string>;
}
export interface CommitView {
    plan: ReviewPlan;
    written: Array<string>;
    pending: Array<string>;
    conflicts: Array<string>;
    indexRefreshRequired: boolean;
}
export interface RunView {
    id: string;
    projectId: string;
    snapshotId: string;
    state: string;
    revision: number;
    fence: number;
    requestId: string;
    intentDigest: string;
    targetConfigHash: string;
    expectedProposalRevision: number;
    draftId: string | null;
    resultRevision: number | null;
    resultHash: string | null;
    errorCode: string | null;
    startedAt: number;
    endedAt: number | null;
    readReceiptHash: string | null;
}
/** FEAT025 Serialize flatten: JSON target fields are top-level, not target.selection. */
export interface AnalysisTargetView extends AnalysisSelection {
    schemaVersion: number;
    configHash: string;
    endpointDisplay: string;
    budget: AnalysisBudget;
}
export interface AnalysisPathScope {
    snapshot: SourceSnapshotIdentity;
    paths: string[];
    omissions: { path: string; reason: string }[];
}
export interface AnalysisPreview {
    planHash: string;
    draftId: string | null;
    target: AnalysisTargetView;
    scope: AnalysisPathScope;
    expectedProposalRevision: number;
}
export interface AnalysisProcess {
    run: RunView;
    events: {
        createdAt: number;
        sequence: number;
        type: string;
        requestOrdinal: number;
        attempt: number;
        elapsedMs: number;
        fileId: string | null;
        readBytes: number;
        toolCalls: number;
        errorCode: string | null;
    }[];
    attempts: {
        requestOrdinal: number;
        attempt: number;
        phase: 'prepared' | 'started' | 'finished';
        remoteState: string;
        startedAtMs: number;
        endedAtMs: number | null;
    }[];
    reads: {
        sequence: number;
        relativePath: string | null;
        sourceRead: boolean;
        startLine: number | null;
        endLine: number | null;
        returnedBytes: number;
        sendState: 'response' | 'possiblySent' | 'notSent';
        truncated: boolean;
    }[];
    plan: {
        planHash: string;
        scope: AnalysisPathScope | null;
        snapshot: SourceSnapshotIdentity;
        target: Omit<AnalysisSelection, 'effort'>;
        budget: AnalysisBudget;
        expectedProposalRevision: number;
    };
}
export interface ReverseProject {
    id: string;
    name: string;
    kind: "code" | "work";
    rootUri: string;
}
