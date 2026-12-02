import type { EffortResolution } from "@/api";

type ModelModalities = { text: boolean; vision: boolean | null; imageGen: boolean; modalityManual?: boolean; modalitySource?: string | null; modalitySources?: EffortResolution["modalitySources"] };

/** Text chat and standalone image generation share a mutually exclusive routing setting. */
export function modalityConflict(model: ModelModalities, hit: EffortResolution): boolean {
  return !model.modalityManual && (hit.text ?? model.text) && (hit.imageGen ?? model.imageGen);
}

/** UI-CR085-v1：未知值不猜测；模态手动选择优先于自动来源。 */
export function resolvedModalities<T extends ModelModalities>(model: T, hit: EffortResolution): T {
  if (model.modalityManual || (!hit.modalitySource && !hit.modalitySources)) return model;
  const conflict = modalityConflict(model, hit);
  const text = conflict ? model.text : hit.text ?? model.text;
  const imageGen = conflict ? model.imageGen : hit.imageGen ?? model.imageGen;
  const vision = hit.vision ?? model.vision;
  const previous = model.modalitySources;
  const source = (field: keyof NonNullable<EffortResolution["modalitySources"]>, applied: boolean) => {
    const hitSource = hit.modalitySources?.[field];
    return applied && hitSource && hitSource !== "unknown" ? hitSource : previous?.[field] ?? "unknown";
  };
  return { ...model, text, vision, imageGen, modalitySource: hit.modalitySource ?? model.modalitySource,
    ...(hit.modalitySources ? { modalitySources: {
      text: source("text", hit.text === text), vision: source("vision", hit.vision != null), imageGen: source("imageGen", hit.imageGen === imageGen),
    } } : {}) };
}

/** Reorder the selected group in its original slots, leaving every other group untouched. */
export function moveGroupItem<T extends { id: string; disabled: boolean }>(items: T[], source: string, target: string, after: boolean): T[] {
  const item = items.find(x => x.id === source), destination = items.find(x => x.id === target);
  if (!item || !destination || item.disabled !== destination.disabled) return items;
  const group = items.filter(x => x.disabled === item.disabled);
  const from = group.findIndex(x => x.id === source), at = group.findIndex(x => x.id === target);
  const ordered = moveItem(group, from, dropIndex(from, at, after));
  if (ordered === group) return items;
  let i = 0;
  return items.map(x => x.disabled === item.disabled ? ordered[i++] : x);
}

export const modalitySourceLabel = (value?: string | null) => value === "manual" ? "手动" : value === "vendor" ? "供应商" : value === "knowledge" ? "模态库" : "未知";

export function maskKey(value: string): string {
  const chars = Array.from(value);
  if (!chars.length) return "待填写";
  if (chars.length < 2) return "••••";
  return chars.length <= 8 ? `${chars[0]}••••${chars[chars.length - 1]}` : `${chars.slice(0, 4).join("")}••••${chars.slice(-4).join("")}`;
}

export function moveItem<T>(items: T[], from: number, to: number): T[] {
  if (from < 0 || from >= items.length || to < 0 || to >= items.length || from === to) return items;
  const next = [...items];
  const [item] = next.splice(from, 1);
  next.splice(to, 0, item);
  return next;
}

/** 插入槽位是移除前的位置（0..length）。 */
export const dropIndex = (from: number, at: number, after: boolean) => at + Number(after) - Number(from < at + Number(after));

export function anchoredMenu(rect: Pick<DOMRect, "top" | "bottom" | "right">, height: number, viewport: { width: number; height: number }) {
  const width = Math.max(0, Math.min(208, viewport.width - 16));
  const maxHeight = Math.max(0, Math.min(260, viewport.height - 16));
  const actualHeight = Math.min(height, maxHeight);
  const below = rect.bottom + 4;
  return { width, maxHeight, left: Math.max(8, Math.min(rect.right - width, viewport.width - width - 8)),
    top: Math.max(8, Math.min(below + actualHeight <= viewport.height - 8 ? below : rect.top - actualHeight - 4, viewport.height - actualHeight - 8)) };
}
