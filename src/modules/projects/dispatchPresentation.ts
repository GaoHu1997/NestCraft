import type { DispatchManifest, DispatchObligation } from "@/api";

/** Only presentation changes; the original obligation text and URI remain available verbatim. */
export function dispatchObligationText(item: DispatchObligation, manifest: DispatchManifest): string {
  if (item.kind === "scenario") {
    const source = manifest.stories.find(row => row.node?.entityId === item.ownerStoryId);
    const scenario = source?.scenarios.find(row => row.id === item.obligationId);
    return scenario?.title || item.text;
  }
  if (item.kind !== "ac") return item.text;
  const id = item.obligationId.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
  const labelled = new RegExp(`^(?:\\|\\s*|[-*+]\\s+|#+\\s*)?(?:\\*\\*|__|\\*|_)?${id}(?:\\*\\*|__|\\*|_)?(?:\\s*[：:|]\\s*|\\s+)([\\s\\S]+)$`).exec(item.text);
  return labelled?.[1]?.trim() || item.text;
}

function comparableUri(uri: string): string {
  const normalized = uri.replace(/\\/g, "/").replace(/^\/\/\?\//, "");
  return /^[a-z]:\//i.test(normalized) ? normalized.toLowerCase() : normalized;
}

export function dispatchSourceLocation(item: DispatchObligation, manifest: DispatchManifest): string {
  const uri = comparableUri(item.sourceUri);
  const frozen = manifest.frozenSources.find(source => comparableUri(source.sourceUri) === uri);
  const source = manifest.stories.find(source => comparableUri(source.sourceUri) === uri);
  const relative = (frozen?.relativeUri ?? source?.relativeUri)?.replace(/\\/g, "/");
  // A label is relative only when the authority supplies an actual relative path. Never infer it from a basename.
  const label = relative && !/^(?:[a-z][a-z0-9+.-]*:|\/)/i.test(relative) && !relative.split("/").includes("..")
    ? relative : item.sourceUri;
  return `${label}#L${item.line}`;
}
