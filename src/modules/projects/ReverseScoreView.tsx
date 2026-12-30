import { useEffect, useLayoutEffect, useRef } from "react";
import { createPortal } from "react-dom";
import type { ReverseRequirementScoreItem, ReverseScoreHistoryRow } from "@/api";
import {
  currentReasonLabel, deriveFeatureScoreView, failureReasonLabel, formatScoreTime,
  scoreBandLabel, scoreMarkClass, type ScoreMark,
} from "./reverseScore";

/** CR-208 / UI-CR208-v1（CR-221 扩展至 Epic／Feature／Story）：需求树与导图节点共用的评分只读展示组件。
 *  CR-217 / UI-CR217-v1：评分详情只在点击评分标记后由 ReverseScorePopover 悬浮展示；不进入文档内容区。
 *  不包含任何写操作入口：标记按钮只做选中/查看，详情面板不提供按分覆盖、采纳、删除、验收操作。 */

export const REVERSE_SCORE_POLICY =
  "评分仅为观测参考：不提供按分覆盖／采纳／删除／验收操作；来源与评分存平台台账，需求文档不含机器字段。";

/** 全页同一时刻只渲染一个评分详情浮层，供标记的 aria-controls 引用。 */
export const REVERSE_SCORE_POPOVER_ID = "req-score-pop";

export function ReverseScoreMark({ mark, onActivate, className = "", expanded = false, controlsId }: {
  mark: ScoreMark;
  onActivate?: (element: HTMLButtonElement) => void;
  className?: string;
  expanded?: boolean;
  controlsId?: string;
}) {
  const scored = mark.state === "high" || mark.state === "mid" || mark.state === "low";
  const stateText = mark.state === "stale" ? "评分已过期" : mark.state === "none" ? "未评分" : String(mark.score);
  return <button
    type="button"
    className={`req-score-mark ${scoreMarkClass(mark.state)}${className ? ` ${className}` : ""}`}
    aria-label={mark.ariaLabel}
    data-score-state={mark.state}
    aria-haspopup="dialog"
    aria-expanded={expanded}
    aria-controls={controlsId}
    onClick={event => onActivate?.(event.currentTarget)}
  >
    {scored && <span className="req-score-dot" aria-hidden="true" />}
    <span className="req-score-src">AI逆向</span> · {stateText}
  </button>;
}

function dimRow(name: string, value: number | null | undefined, source: string) {
  const safe = typeof value === "number" && Number.isFinite(value) ? Math.max(0, Math.min(100, Math.round(value))) : null;
  return <div className="req-score-dim" key={name}>
    <span className="name">{name}</span>
    <span className="bar" aria-hidden="true"><i style={{ width: `${safe ?? 0}%` }} /></span>
    <span className="val">{safe == null ? "—" : safe}</span>
    <span className="src">{source}</span>
  </div>;
}

function historyRowText(row: ReverseScoreHistoryRow, stale: boolean): string {
  if (row.status === "failed") return `未评分 · ${failureReasonLabel(row.failureCategory)}`;
  if (row.current) return `总分 ${row.score} · 当前`;
  return `总分 ${row.score} · ${stale ? "评分后文档被人工修改" : "非当前版本"}`;
}

/** 评分详情：总分与档位、三项分项及来源、模型/提供方、提示词版本、时间、运行、文档版本、历史评分与固定声明。 */
export function ReverseScoreDetail({ item }: { item: ReverseRequirementScoreItem }) {
  const view = deriveFeatureScoreView(item);
  if (!view) return null;
  const { latest, mark, stale, unverifiable, latestFailed } = view;
  const scored = mark.state === "high" || mark.state === "mid" || mark.state === "low";
  const bandClass = scored ? mark.state : "none";
  const bandText = scored ? `${scoreBandLabel(mark.band)} · 0–100` : stale ? "评分已过期" : "未评分";
  const sub = scored
    ? "观测参考，不作为覆盖／采纳／验收依据"
    : stale
      ? "评分后该条目文档被人工修改；以下为旧版本评分，不代表当前文档。"
      : latest
        ? `当前文档版本核验不可用（${currentReasonLabel(view.currentReason)}）；以下为最后一次记录的评分，不代表当前文档。`
        : latestFailed
          ? `${failureReasonLabel(latestFailed.failureCategory)}，本次未评分`
          : "本次运行未产出评分";
  const model = latest ? `${latest.scorerModel ?? "未记录"}（${latest.scorerProvider ?? "未记录"}）` : "";
  return <section className="req-score-detail" aria-label="评分详情">
    <h4 className="req-score-detail-title">评分详情</h4>
    <p className="req-score-sub">来源：AI 逆向（{view.originRunId ?? "未记录"} 自动写入）</p>
    <div className="req-score-total">
      <span className={`num${scored ? "" : " is-muted"}`}>{latest ? (scored || stale ? latest.score : "—") : "—"}</span>
      <span className={`req-score-band ${bandClass}`}>{bandText}</span>
    </div>
    <p className="req-score-sub">{sub}</p>
    {latest && <div className="req-score-dims">
      {dimRow("可证性", latest.evidenceScore, "确定性 · 宿主：证据引用可解析且指向本次冻结快照的比例")}
      {dimRow("覆盖", latest.coverageScore, "确定性 · 宿主：关联 surface 在覆盖账本中 covered 的比例")}
      {dimRow("语义质量", latest.semanticsScore, "模型评估 · 参考：业务目标、内容完整性、边界清晰度")}
      {dimRow("总分（合成）", latest.score, "宿主计算：round(0.4×可证性 + 0.3×覆盖 + 0.3×语义)")}
    </div>}
    {latest && <div className="req-score-meta">
      <table>
        <tbody>
          <tr><td>评分模型</td><td>{model}</td></tr>
          <tr><td>提示词版本</td><td>{latest.promptVersion ?? "未记录"}</td></tr>
          <tr><td>评分时间</td><td>{formatScoreTime(latest.scoredAt ?? latest.createdAt)}</td></tr>
          <tr><td>运行</td><td><code>{latest.runId || "未记录"}</code></td></tr>
          <tr><td>对应文档版本</td><td><code>{latest.documentHash || "未记录"}</code></td></tr>
        </tbody>
      </table>
    </div>}
    {view.history.length > 0 && <>
      <p className="req-score-hist-title">历史评分</p>
      <ul className="req-score-hist">
        {view.history.map(row => <li key={row.id}>
          <span>{historyRowText(row, stale)}</span>
          <span className="t">{formatScoreTime(row.createdAt)}</span>
        </li>)}
      </ul>
    </>}
    {unverifiable && <p className="req-score-empty-note">评分台账可读，但当前文档版本核验不可用；不把旧分当作当前版本分数。</p>}
    <p className="req-score-policy">{REVERSE_SCORE_POLICY}</p>
  </section>;
}

/** CR-217：把评分详情浮层固定定位在触发标记旁，并按视口可用空间夹取最大高度。 */
function placeScorePopover(pop: HTMLElement, anchor: HTMLElement) {
  const rect = anchor.getBoundingClientRect();
  const vw = document.documentElement.clientWidth || window.innerWidth;
  const vh = window.innerHeight || document.documentElement.clientHeight;
  const margin = 8, gap = 6, maxWanted = 560;
  pop.style.left = "0px";
  pop.style.top = "0px";
  pop.style.maxHeight = `${Math.max(0, Math.min(maxWanted, vh - margin * 2))}px`;
  const pw = pop.offsetWidth;
  const below = vh - rect.bottom - gap - margin;
  const above = rect.top - gap - margin;
  const wanted = pop.offsetHeight;
  let placement: "below" | "above";
  if (wanted <= below) placement = "below";
  else if (wanted <= above) placement = "above";
  else placement = below >= above ? "below" : "above";
  const available = placement === "below" ? below : above;
  pop.style.maxHeight = `${Math.max(120, Math.min(maxWanted, Math.floor(available)))}px`;
  const ph = pop.offsetHeight;
  const left = Math.max(margin, Math.min(rect.left, vw - pw - margin));
  let top = placement === "below" ? rect.bottom + gap : rect.top - gap - ph;
  top = Math.max(margin, Math.min(top, vh - margin - ph));
  pop.style.left = `${Math.round(left)}px`;
  pop.style.top = `${Math.round(top)}px`;
}

/** CR-217 / UI-CR217-v1：点击评分标记后悬浮显示的只读评分详情。
 *  挂载在顶层（body）避免被需求树滚动容器或导图缩放变换裁切；同一时间父组件只渲染一个实例。
 *  onClose(true) 由 Esc 触发（父组件负责把焦点还给触发标记）；onClose(false) 为外部点击或切换关闭。 */
export function ReverseScorePopover({ item, anchor, onClose, repositionKey }: {
  item: ReverseRequirementScoreItem;
  anchor: HTMLElement | null;
  onClose: (restoreFocus: boolean) => void;
  repositionKey?: string | number;
}) {
  const popRef = useRef<HTMLDivElement>(null);
  const closeRef = useRef(onClose);
  closeRef.current = onClose;

  useLayoutEffect(() => {
    const pop = popRef.current;
    if (!pop || !anchor) return;
    placeScorePopover(pop, anchor);
  }, [anchor, item, repositionKey]);

  useEffect(() => {
    if (!anchor) return;
    const pop = popRef.current;
    const reposition = () => {
      if (pop && anchor && popRef.current) placeScorePopover(pop, anchor);
    };
    const onScroll = (event: Event) => {
      const target = event.target;
      if (target instanceof Node && pop?.contains(target)) return;
      reposition();
    };
    const onPointerDown = (event: MouseEvent) => {
      const target = event.target instanceof Node ? event.target : null;
      if (!target || pop?.contains(target) || anchor.contains(target)) return;
      closeRef.current(false);
    };
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key !== "Escape") return;
      event.preventDefault();
      closeRef.current(true);
    };
    window.addEventListener("resize", reposition);
    document.addEventListener("scroll", onScroll, true);
    document.addEventListener("mousedown", onPointerDown, true);
    document.addEventListener("keydown", onKeyDown, true);
    return () => {
      window.removeEventListener("resize", reposition);
      document.removeEventListener("scroll", onScroll, true);
      document.removeEventListener("mousedown", onPointerDown, true);
      document.removeEventListener("keydown", onKeyDown, true);
    };
  }, [anchor]);

  if (!anchor) return null;
  return createPortal(
    <div ref={popRef} id={REVERSE_SCORE_POPOVER_ID} className="req-score-popover" role="dialog" aria-label="评分详情" aria-modal="false">
      <div className="req-score-popover-scroll">
        <ReverseScoreDetail item={item} />
      </div>
    </div>,
    document.body,
  );
}
