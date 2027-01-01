import type { FlowDetail, SaveFlowInput } from "./types";

export interface FlowDraft {
  detail: FlowDetail;
  baseline: FlowDetail;
  past: EditableFlow[];
  future: EditableFlow[];
  edit: number;
  dirty: boolean;
  status: "saved" | "pending" | "saving" | "error";
  error: string;
}

type EditableFlow = Pick<FlowDetail, "name" | "description" | "definition">;
const editable = ({ name, description, definition }: FlowDetail): EditableFlow => ({ name, description, definition });
const signature = (value: EditableFlow) => JSON.stringify(value, (_, item) =>
  item && typeof item === "object" && !Array.isArray(item)
    ? Object.fromEntries(Object.keys(item).sort().map(key => [key, item[key]])) : item);
export const savedDraft = (detail: FlowDetail): FlowDraft => ({ detail, baseline: detail, past: [], future: [], edit: 0, dirty: false, status: "saved", error: "" });

export function changedDraft(draft: FlowDraft, detail: FlowDetail): FlowDraft {
  if (signature(editable(draft.detail)) === signature(editable(detail))) return draft;
  const dirty = signature(editable(draft.baseline)) !== signature(editable(detail));
  return { ...draft, detail, past: [...draft.past, editable(draft.detail)].slice(-100), future: [], edit: draft.edit + 1, dirty, status: draft.status === "saving" ? "saving" : dirty ? "pending" : "saved", error: "" };
}

export function undoDraft(draft: FlowDraft, redo = false): FlowDraft {
  const source = redo ? draft.future : draft.past;
  const patch = source[source.length - 1];
  if (!patch || draft.status === "saving") return draft;
  const detail = { ...draft.detail, ...patch };
  const dirty = signature(editable(detail)) !== signature(editable(draft.baseline));
  return { ...draft, detail, edit: draft.edit + 1, dirty, status: dirty ? "pending" : "saved", error: "",
    past: redo ? [...draft.past, editable(draft.detail)].slice(-100) : draft.past.slice(0, -1),
    future: redo ? draft.future.slice(0, -1) : [...draft.future, editable(draft.detail)].slice(-100) };
}

export function discardDraft(draft: FlowDraft): FlowDraft {
  return { ...savedDraft(draft.baseline), edit: draft.edit + 1 };
}

export function applySavedDraft(current: FlowDraft, sent: FlowDraft, saved: FlowDetail): FlowDraft {
  if (current.edit === sent.edit) return { ...current, detail: saved, baseline: saved, dirty: false, status: "saved", error: "" };
  const detail = { ...saved, ...editable(current.detail) };
  const dirty = signature(editable(detail)) !== signature(editable(saved));
  return { ...current, detail, baseline: saved, dirty, status: dirty ? "pending" : "saved", error: "" };
}

export function draftSaveInput(draft: FlowDraft): SaveFlowInput {
  return { projectId: draft.detail.projectId, scope: draft.detail.scope, id: draft.detail.id, name: draft.detail.name, description: draft.detail.description, revision: draft.detail.revision, definition: draft.detail.definition };
}
