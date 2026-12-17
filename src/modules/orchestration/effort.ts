import type { ModelCandidate } from "@/api";
import { modelEfforts } from "./executors";

/** 思考等级由共享会话 defaults/model.efforts 投影提供，不按 CLI 品牌维护固定表。 */
export function executionEfforts(_cli: string, model: ModelCandidate | undefined): string[] {
  return modelEfforts(model);
}
