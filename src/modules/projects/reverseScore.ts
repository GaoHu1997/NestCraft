import type {
  ReverseRequirementScoreItem, ReverseScoreBand, ReverseScoreHistoryRow, ReverseScoreLatest,
} from "@/api";

/** CR-208 / UI-CR208-v1（CR-221 扩展至 Epic／Feature／Story）：需求树与导图逆向评分标记的只读投影。
 *  只消费 `reverse_requirement_scores_list` 返回值；不写台账、不改需求文档、不提供按分操作。 */

export type ScoreMarkState = "high" | "mid" | "low" | "none" | "stale";

export interface ScoreMark {
  /** high/mid/low 为当前版本评分档位；none=未评分；stale=评分已过期（旧分不作为当前分）。 */
  state: ScoreMarkState;
  /** 仅当前版本评分时给出分值；未评分/已过期均为 null，避免把旧分当作当前分。 */
  score: number | null;
  band: ReverseScoreBand | null;
  /** 标记文本（不含空格变体）：`AI逆向 · 86` / `AI逆向 · 未评分` / `AI逆向 · 评分已过期`。 */
  text: string;
  ariaLabel: string;
}

export interface FeatureScoreView {
  entityId: string;
  origin: "ai-reverse";
  mark: ScoreMark;
  /** 来源台账记录的最近写入运行；缺失时回退到评分运行。 */
  originRunId: string | null;
  latest: ReverseScoreLatest | null;
  latestFailed: ReverseRequirementScoreItem["latestFailed"];
  history: ReverseScoreHistoryRow[];
  /** 评分后文档哈希不匹配（旧分不作为当前分）。 */
  stale: boolean;
  /** 有评分记录但当前文档版本核验不可用（source_missing/project_unavailable/scan_failed）。 */
  unverifiable: boolean;
  currentReason: string | null;
}

export const SCORE_BAND_HIGH_MIN = 80;
export const SCORE_BAND_MID_MIN = 60;

/** 档位阈值（PRD-CR208 §3 / UI-CR208-v1）：高 80–100、中 60–79、低 0–59。 */
export function scoreBandOf(score: number): ReverseScoreBand {
  return score >= SCORE_BAND_HIGH_MIN ? "high" : score >= SCORE_BAND_MID_MIN ? "mid" : "low";
}

export function scoreBandLabel(band: ReverseScoreBand | null | undefined): string {
  return band === "high" ? "高" : band === "mid" ? "中" : band === "low" ? "低" : "未评分";
}

const FAILURE_REASON: Record<string, string> = {
  timeout: "评分节点超时",
  invalid_output: "评分输出无效",
  model_error: "评分模型调用失败",
  budget: "运行预算耗尽",
};

export function failureReasonLabel(category: string | null | undefined): string {
  if (!category) return "本次未产出评分";
  return FAILURE_REASON[category] ?? `评分失败（${category}）`;
}

const CURRENT_REASON: Record<string, string> = {
  source_missing: "未找到当前需求源文档",
  project_unavailable: "项目暂不可用",
  scan_failed: "需求源扫描失败",
};

export function currentReasonLabel(reason: string | null | undefined): string {
  if (!reason) return "当前文档版本无法核验";
  return CURRENT_REASON[reason] ?? "当前文档版本无法核验";
}

function pad2(value: number): string {
  return String(value).padStart(2, "0");
}

/** 评分时间展示：ISO8601 → 本地 `YYYY-MM-DD HH:mm`；非法输入原样返回，不伪造时间。 */
export function formatScoreTime(iso: string | null | undefined): string {
  if (!iso) return "未记录";
  const date = new Date(iso);
  if (Number.isNaN(date.getTime())) return iso;
  return `${date.getFullYear()}-${pad2(date.getMonth() + 1)}-${pad2(date.getDate())} ${pad2(date.getHours())}:${pad2(date.getMinutes())}`;
}

/** 仅来源为 AI 逆向的 Epic／Feature／Story 条目产生标记视图；本地人工/无来源台账返回 null（不显示任何标记）。 */
export function deriveFeatureScoreView(item: ReverseRequirementScoreItem | null | undefined): FeatureScoreView | null {
  if (!item || item.origin?.origin !== "ai-reverse") return null;
  const latest = item.latest ?? null;
  let state: ScoreMarkState;
  let stale = false;
  let unverifiable = false;
  if (latest) {
    if (latest.current === true) {
      state = scoreBandOf(latest.score);
    } else if (latest.currentReason === "hash_mismatch") {
      state = "stale";
      stale = true;
    } else {
      state = "none";
      unverifiable = true;
    }
  } else {
    state = "none";
  }
  const score = state === "high" || state === "mid" || state === "low" ? latest!.score : null;
  const band = score == null ? null : scoreBandOf(score);
  const text = state === "stale"
    ? "AI逆向 · 评分已过期"
    : state === "none"
      ? "AI逆向 · 未评分"
      : `AI逆向 · ${score}`;
  const ariaLabel = state === "stale"
    ? "AI逆向来源 · 评分已过期（文档已修改）"
    : state === "none"
      ? "AI逆向来源 · 未评分"
      : `AI逆向来源 · 评分 ${score}（${scoreBandLabel(band)}）`;
  return {
    entityId: item.entityId,
    origin: "ai-reverse",
    mark: { state, score, band, text, ariaLabel },
    originRunId: item.origin.lastRunId || latest?.runId || null,
    latest,
    latestFailed: item.latestFailed ?? null,
    history: Array.isArray(item.history) ? item.history : [],
    stale,
    unverifiable,
    currentReason: latest?.currentReason ?? null,
  };
}

/** 把台账列表投影为 entityId → item 的只读索引（忽略格式不完整的条目）。 */
export function indexReverseScores(
  result: { items?: ReverseRequirementScoreItem[] } | null | undefined,
): Record<string, ReverseRequirementScoreItem> {
  const index: Record<string, ReverseRequirementScoreItem> = {};
  if (!result || !Array.isArray(result.items)) return index;
  for (const item of result.items) {
    if (item && typeof item.entityId === "string" && item.entityId) index[item.entityId] = item;
  }
  return index;
}

/** 标记档位对应的样式类（与 UI-CR208-v1 的 .score-high/.score-mid/.score-low/.score-none 同名）。 */
export function scoreMarkClass(state: ScoreMarkState): string {
  return state === "high" || state === "mid" || state === "low" ? `score-${state}` : "score-none";
}
