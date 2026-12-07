// PUB-CONTRACT-2 proposal only. Not production source and not an implemented API.
export type Sha256 = `sha256:${string}`; // Runtime validator: exactly 64 lowercase hex after prefix.
export interface DeliveryContextSnapshot {
  projectId:string; taskId:string; attemptId:string; taskFence:number;
  packageId:string; packageRevision:number; planHash:Sha256; requirementHash:Sha256;
  sourceManifestHash:Sha256; acHash:Sha256; designHash:Sha256;
  consumedBaseline:string; environmentFingerprint:string;
}
export interface VerifiedRevisionSnapshot {
  revisionId:Sha256; producerStoryId:string; artifactKey:string; declarationHash:Sha256;
  file:{relativeUri:string;sha256:Sha256;bytes:number};
  context:DeliveryContextSnapshot; deliveryBindingHash:Sha256;
}
export interface PublicationIdentity {
  publicationId:string; publicationHash:Sha256; projectId:string;
  producerFeatureId:string; producerBatchId:string; producerStoryId:string;
  producerTaskId:string; artifactKey:string; revisionId:Sha256;
  attemptId:string; fencingToken:number; packageHash:Sha256; planHash:Sha256;
  sourceManifestHash:Sha256; declarationHash:Sha256; deliveryBindingHash:Sha256;
  archiveManifestHash:Sha256; verifiedRevision:VerifiedRevisionSnapshot;
  proofSetHash:Sha256; finalReviewHash:Sha256; sourceSnapshotHash:Sha256; publishedAt:string;
}
export interface ArchiveEntry {
  fileId:string; role:'artifact'|'sourceProof'|'verificationProof'|'finalReview';
  relativeUri:string; sha256:Sha256; bytes:number; mediaType:string;
}
export interface PublicationBlocker {code:string;message:string;relatedIds:string[]}
export interface PublicationSummary extends PublicationIdentity {
  status:'current'|'historical'|'revoked'|'corrupt'|'unavailable'; title:string;
  sourceCurrency:'current'|'changed'|'unverifiable';
  archiveIntegrity:'verified'|'corrupt'|'unavailable';
  fileCount:number; artifactBytes:number; proofCount:number;totalArchiveBytes:number;
  technicalGrade:'technicalVerifiedPendingAcceptance';
  historicalReason:string|null;unavailableReason:string|null;revokedAt:string|null;
}
export interface PublicationPreview {
  schemaVersion:1;projectId:string;taskId:string;artifactKey:string;expectedRevision:Sha256;
  previewHash:Sha256;expiresAt:string;
  identity:Omit<PublicationIdentity,'publicationId'|'publicationHash'|'publishedAt'>;
  entries:ArchiveEntry[];proofReferences:string[];blockers:PublicationBlocker[];
  budget:{singleFileLimit:number;totalBytesLimit:number;fileLimit:number;actualBytes:number;actualFiles:number};
}
export interface PublishedInputSelection {
  successorStoryId:string;predecessorStoryId:string;artifactKey:string;
  publicationId:string;expectedPublicationHash:Sha256;expectedRevision:Sha256;
  historicalAcknowledged:boolean;
}
export interface FrozenPublishedInput {
  schemaVersion:1;inputKind:'publishedRevision';projectId:string;
  consumerTaskId:string;consumerFeatureId:string;consumerPlanHash:Sha256;
  consumerAuthorizationId:string;sourceDeclarationHash:Sha256;
  selection:PublishedInputSelection;publication:PublicationIdentity;
  artifactEntries:ArchiveEntry[];frozenInputHash:Sha256;frozenAt:string;
}
export interface VerifiedChunk {
  publicationId:string;publicationHash:Sha256;revisionId:Sha256;archiveManifestHash:Sha256;
  fileId:string;fileSha256:Sha256;fileBytes:number;offset:number;
  encoding:'utf8'|'base64';content:string;nextOffset:number|null;
}
export interface PublicationPage {schemaVersion:1;items:PublicationSummary[];nextCursor:string|null}
