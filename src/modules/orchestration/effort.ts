import type { ModelCandidate } from "@/api";
import { EFFORT_ORDER } from "@/modules/settings/modelCapacity";

const nativeLevels: Record<string, readonly string[]> = {
  codex: ["off", "minimal", "low", "medium", "high", "xhigh"],
  claude: ["low", "medium", "high", "xhigh", "max"],
  grok: ["minimal", "low", "medium", "high", "xhigh", "max"],
};

export function executionEfforts(cli: string, model: ModelCandidate | undefined): string[] {
  return EFFORT_ORDER.filter(level => nativeLevels[cli]?.includes(level) && Object.prototype.hasOwnProperty.call(model?.efforts ?? {}, level));
}
