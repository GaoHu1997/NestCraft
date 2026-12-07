import type { DispatchPreview } from "@/api";
import type { PublicationSummary, PublishedInputSelection } from "@/api/artifact-publication-contract";

export type RequiredPublishedInput = DispatchPreview["requiredPublishedInputs"][number];
const validHash = (value: string | null | undefined): value is `sha256:${string}` => !!value && /^sha256:[a-f0-9]{64}$/.test(value);
export const canSelectPublication = (value: PublicationSummary) => value.archiveIntegrity === "verified"
  && value.status !== "revoked" && value.status !== "corrupt" && value.status !== "unavailable";
export const needsHistoricalAcknowledgement = (value: PublicationSummary) => value.status === "historical"
  || value.sourceCurrency !== "current";
export function selectionFrom(input: RequiredPublishedInput, publication: PublicationSummary, acknowledged: boolean, consumerProjectId: string): PublishedInputSelection {
  if (!canSelectPublication(publication) || !validHash(publication.publicationHash) || !validHash(publication.revisionId)) throw new Error("此发布修订已撤销、损坏、不可用或身份无效，不能选择。");
  if (needsHistoricalAcknowledgement(publication) && !acknowledged) throw new Error("历史来源必须先明确确认。");
  if (publication.projectId !== consumerProjectId || publication.projectId !== publication.verifiedRevision.context.projectId
    || publication.producerStoryId !== input.predecessorStory || publication.producerFeatureId !== input.producerFeature
    || publication.artifactKey !== input.artifactKey || publication.declarationHash !== input.declarationHash
    || input.expectedRevision && publication.revisionId !== input.expectedRevision) throw new Error("发布完整身份与本次依赖声明不一致。");
  return { successorStoryId: input.successorStory, predecessorStoryId: input.predecessorStory,
    artifactKey: input.artifactKey, publicationId: publication.publicationId,
    expectedPublicationHash: publication.publicationHash, expectedRevision: publication.revisionId,
    historicalAcknowledged: needsHistoricalAcknowledgement(publication) && acknowledged };
}
export function validateExactSelections(required: RequiredPublishedInput[], selected: PublishedInputSelection[]) {
  const expected = required.filter(input => !input.liveInThisBatch).map(input => JSON.stringify([input.successorStory,input.predecessorStory,input.artifactKey])).sort();
  const actual = selected.map(input => JSON.stringify([input.successorStoryId,input.predecessorStoryId,input.artifactKey])).sort();
  return expected.length === actual.length && new Set(actual).size === actual.length && expected.every((key,index)=>key===actual[index]);
}
// A live input is satisfied by selecting its producer in this execution, not by
// inventing a published revision. Only non-live declarations require a revision.
export function requiredSelections(preview: DispatchPreview, executeStories: string[]): RequiredPublishedInput[] {
  const executing = new Set(executeStories);
  return preview.requiredPublishedInputs.filter(input => !input.liveInThisBatch && executing.has(input.successorStory));
}
export function requiredLiveProducers(preview: DispatchPreview, executeStories: string[]): string[] {
  const executing = new Set(executeStories);
  return [...new Set(preview.requiredPublishedInputs
    .filter(input => input.liveInThisBatch && executing.has(input.successorStory) && !executing.has(input.predecessorStory))
    .map(input => input.predecessorStory))];
}
export function liveProducerPrompt(producers: string[]) {
  return producers.length ? `本批实时生产者 ${producers.join("、")} 须选择本次执行；否则不能等候此实时输入。` : null;
}
export function validateSelectedInputs(preview:DispatchPreview,executeStories:string[],selected:PublishedInputSelection[],projectId:string) {
  const live=requiredLiveProducers(preview,executeStories);
  if(live.length)return liveProducerPrompt(live)!;
  const required=requiredSelections(preview,executeStories);
  if(!validateExactSelections(required,selected))return "尚未为本次执行的每个发布输入各选一个准确修订，或选择中存在多余项。";
  for(const input of required){
    const selection=selected.find(item=>item.successorStoryId===input.successorStory&&item.predecessorStoryId===input.predecessorStory&&item.artifactKey===input.artifactKey);
    const publication=preview.publicationCandidates.find(item=>item.publicationId===selection?.publicationId);
    if(!selection||!publication||!canSelectPublication(publication)||publication.publicationHash!==selection.expectedPublicationHash||publication.revisionId!==selection.expectedRevision)return "选定修订已撤销、损坏、不可用或身份已变化，请重新预检后重新选择。";
    if(needsHistoricalAcknowledgement(publication)&&!selection.historicalAcknowledged)return "历史来源尚未明确确认。";
    try{selectionFrom(input,publication,selection.historicalAcknowledged,projectId)}catch(error){return error instanceof Error?error.message:"所选输入身份无效。"}
  }
  return null;
}
