import type { FlowDetail, SaveFlowInput } from "./types";

export interface FlowDraft {
  detail: FlowDetail;
  edit: number;
  dirty: boolean;
  status: "saved" | "pending" | "saving" | "error";
  error: string;
}

export const savedDraft = (detail: FlowDetail): FlowDraft => ({ detail, edit: 0, dirty: false, status: "saved", error: "" });

export function changedDraft(draft: FlowDraft, detail: FlowDetail): FlowDraft {
  return { detail: { ...detail, enabled: false, nextRuns: [] }, edit: draft.edit + 1, dirty: true, status: draft.status === "saving" ? "saving" : "pending", error: "" };
}

export function applySavedDraft(current: FlowDraft, sent: FlowDraft, saved: FlowDetail): FlowDraft {
  if (current.edit === sent.edit) return { ...savedDraft(saved), edit: current.edit };
  return { ...current, detail: { ...saved, name: current.detail.name, description: current.detail.description, definition: current.detail.definition, enabled: false, nextRuns: [] }, dirty: true, status: "pending", error: "" };
}

export function draftSaveInput(draft: FlowDraft): SaveFlowInput {
  return { projectId: draft.detail.projectId, scope: draft.detail.scope, id: draft.detail.id, name: draft.detail.name, description: draft.detail.description, revision: draft.detail.revision, definition: draft.detail.definition };
}
