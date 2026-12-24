import { useCallback, useEffect, useRef, useState } from "react";
import * as api from "@/api";
import type { DetectChallenge, DetectEvent, DetectHistoryItem, DetectReport, DetectSample, Provider } from "@/api";
import { useToast } from "@/components/ui";
import { SettingsIcon } from "./SettingsDialog";
import { errMsg } from "./shared";
import "./cr085-models.css";
import "./cr193-probe.css";

/* CR-193（UI-CR193-v2）：模型检测＝三道整数挑战取样 → 指纹库候选概率排序。
   固定高度三段卡片（检测目标 122px / 三道挑战 180px·单卡 130px / 指纹库候选 226px），
   数据、状态、换词与浮层（原题对话框、全部候选、历史下拉）都不改变版面尺寸。
   不带客户端身份、20 针、评分/等级/真伪/渠道。 */

type CardStatus = "wait" | "running" | "ok" | "invalid" | "failed" | "anomaly" | "stopped";

interface ChalCard {
  index: number;
  lang: string;
  prompt: string;
  count: number;
  status: CardStatus;
  sample?: DetectSample | null;
}

const EMPTY_SAMPLES: (DetectSample | null)[] = [null, null, null];
const FAMILY_LABEL: Record<string, string> = {
  GPT: "OpenAI · GPT",
  Claude: "Anthropic · Claude",
  Gemini: "Google · Gemini",
  Grok: "xAI · Grok",
  GLM: "Zhipu · GLM",
  Qwen: "Alibaba · Qwen",
  Kimi: "Moonshot · Kimi",
  MiMo: "Xiaomi · MiMo",
  DeepSeek: "DeepSeek",
  Seed: "ByteDance · Seed",
  Step: "StepFun · Step",
  MiniMax: "MiniMax",
  Hunyuan: "Tencent · Hunyuan",
  Muse: "Muse",
  SWE: "SWE",
  "Amazon Ergo": "Amazon · Ergo",
  openPangu: "openPangu",
};
const familyLabel = (familyName?: string | null) => (familyName && FAMILY_LABEL[familyName]) || familyName || "—";

const clampPct = (p: number) => Math.max(0, Math.min(1, p)) * 100;
/** 第一候选/历史摘要的展示百分比：>=10% 取整，较小值保留一位小数。 */
const topPctText = (p: number | null | undefined) => {
  if (p == null) return "—";
  const v = p * 100;
  if (v >= 10) return `${Math.round(v)}%`;
  return v >= 0.05 ? `${v.toFixed(1)}%` : "<0.1%";
};
/** 候选行的概率：一位小数，低于 0.05% 记作 <0.1%。 */
const rowPctText = (p: number) => (p * 100 >= 0.05 ? `${(p * 100).toFixed(1)}%` : "<0.1%");
const fmtDuration = (ms: number) => (ms >= 1000 ? `${(ms / 1000).toFixed(1)}s` : `${Math.round(ms)}ms`);
const fmtTime = (createdAt: number) =>
  new Date(createdAt).toLocaleString("zh-CN", { month: "2-digit", day: "2-digit", hour: "2-digit", minute: "2-digit" });

const Chevron = ({ open }: { open?: boolean }) => (
  <svg className={`cr193-chev${open ? " up" : ""}`} viewBox="0 0 10 6" width="8" height="5" aria-hidden="true">
    <path d="M1 1l4 4 4-4" fill="none" stroke="currentColor" strokeWidth="1.5" strokeLinecap="round" strokeLinejoin="round" />
  </svg>
);
const RefreshIcon = () => (
  <svg className="cr193-ico" viewBox="0 0 14 14" width="12" height="12" aria-hidden="true">
    <path d="M11.6 7a4.6 4.6 0 1 1-1.5-3.35" fill="none" stroke="currentColor" strokeWidth="1.5" strokeLinecap="round" />
    <path d="M11.7 1.1v2.9H8.8" fill="none" stroke="currentColor" strokeWidth="1.5" strokeLinecap="round" strokeLinejoin="round" />
  </svg>
);
const WarnIcon = () => (
  <svg viewBox="0 0 16 16" width="15" height="15" aria-hidden="true">
    <path d="M8 2.2 14.4 13H1.6L8 2.2Z" fill="none" stroke="currentColor" strokeWidth="1.5" strokeLinejoin="round" />
    <path d="M8 6.4v3.2" stroke="currentColor" strokeWidth="1.6" strokeLinecap="round" />
    <circle cx="8" cy="11.3" r=".9" fill="currentColor" />
  </svg>
);

function CardBadge({ status }: { status: CardStatus }) {
  const label: Record<CardStatus, string> = {
    wait: "待发送", running: "取样中", ok: "有效", invalid: "无效", failed: "失败", anomaly: "分布异常", stopped: "已停止",
  };
  const tone: Record<CardStatus, string> = {
    wait: "wait", running: "run", ok: "ok", invalid: "bad", failed: "bad", anomaly: "warn", stopped: "wait",
  };
  return (
    <span className={`cr193-badge cr193-badge--${tone[status]}`}>
      {status === "running" ? <i className="cr193-spin" aria-hidden="true" /> : <i className="cr193-bdot" aria-hidden="true" />}
      {label[status]}
    </span>
  );
}

function ChalStat({
  card, running, stopping, canAct, onStop, onRetry,
}: {
  card: ChalCard; running: boolean; stopping: boolean; canAct: boolean; onStop: () => void; onRetry: () => void;
}) {
  const s = card.sample;
  switch (card.status) {
    case "ok":
    case "anomaly":
      return (
        <div className="cr193-chal-stat">
          <span>有效整数 <b>{s?.validNumbers ?? 0}</b></span>
          <span>{fmtDuration(s?.durationMs ?? 0)}</span>
        </div>
      );
    case "running":
      return (
        <div className="cr193-chal-stat">
          <span>正在发送题目并等待作答…</span>
          <button type="button" className="cr193-link" disabled={stopping} onClick={onStop}>{stopping ? "正在停止…" : "停止"}</button>
        </div>
      );
    case "wait":
      return <div className="cr193-chal-stat"><span>等待发送</span><span>—</span></div>;
    case "invalid":
      return (
        <div className="cr193-chal-stat">
          <span className="cr193-err" title={s?.error}>有效整数 {s?.validNumbers ?? 0} · 需 ≥ {s?.minimumNumbers ?? 0}</span>
          <button type="button" className="cr193-link" disabled={!canAct || running} onClick={onRetry}>重试</button>
        </div>
      );
    case "failed":
      return (
        <div className="cr193-chal-stat">
          <span className="cr193-err" title={s?.error}>{s?.error || "取样失败"}</span>
          <button type="button" className="cr193-link" disabled={!canAct || running} onClick={onRetry}>重试</button>
        </div>
      );
    case "stopped":
      return <div className="cr193-chal-stat"><span>已停止</span><span>—</span></div>;
  }
}

export function SettingsModelProbe() {
  const toast = useToast();
  const [providers, setProviders] = useState<Provider[]>([]);
  const [providerState, setProviderState] = useState<"loading" | "ready" | "error">("loading");
  const [providerError, setProviderError] = useState("");
  const [providerNotice, setProviderNotice] = useState("");
  const [providerId, setProviderId] = useState("");
  const [modelId, setModelId] = useState("");
  const [challenges, setChallenges] = useState<DetectChallenge[]>([]);
  const [challengeState, setChallengeState] = useState<"loading" | "ready" | "error">("loading");
  const [running, setRunning] = useState(false);
  const [stopping, setStopping] = useState(false);
  const [runtimeSamples, setRuntimeSamples] = useState<(DetectSample | null)[]>(EMPTY_SAMPLES);
  const [runningIndex, setRunningIndex] = useState<number | null>(null);
  const [completedCount, setCompletedCount] = useState(0);
  const [report, setReport] = useState<DetectReport | null>(null);
  const [historyOpen, setHistoryOpen] = useState(false);
  const [history, setHistory] = useState<DetectHistoryItem[]>([]);
  const [historyState, setHistoryState] = useState<"loading" | "ready" | "error">("loading");
  const [historyError, setHistoryError] = useState("");
  const [viewing, setViewing] = useState<DetectHistoryItem | null>(null);
  const [promptOpen, setPromptOpen] = useState<number | null>(null);
  const [candOpen, setCandOpen] = useState(false);

  const runId = useRef("");
  const runningRef = useRef(running); runningRef.current = running;
  const providerIdRef = useRef(providerId); providerIdRef.current = providerId;
  const modelIdRef = useRef(modelId); modelIdRef.current = modelId;
  const runningIndexRef = useRef<number | null>(null); runningIndexRef.current = runningIndex;
  const rootRef = useRef<HTMLDivElement>(null);
  const historyRef = useRef<HTMLDivElement>(null);
  const resRef = useRef<HTMLDivElement>(null);
  const reloadTimer = useRef<number | undefined>(undefined);

  /* CR-068 P01：检测页读取供应商配置权威，并订阅供应商增删启停事件；读取失败保留旧候选并可重试。 */
  const loadProviders = useCallback(async () => {
    setProviderState(prev => (prev === "ready" ? "ready" : "loading"));
    setProviderError("");
    try {
      const list = await api.providerList();
      const enabled = list.filter(p => !p.disabled);
      setProviders(enabled);
      setProviderState("ready");
      if (runningRef.current) return;
      const pid = providerIdRef.current;
      if (pid && !enabled.some(p => p.id === pid)) {
        setProviderId(""); setModelId("");
        setProviderNotice("原选择的供应商已停用或删除，候选已清理，请重新选择。");
        setReport(null); setViewing(null); setRuntimeSamples(EMPTY_SAMPLES);
        return;
      }
      const mid = modelIdRef.current;
      if (pid && mid) {
        const p = enabled.find(x => x.id === pid);
        if (!(p?.models || []).some(m => m.modelId === mid && !m.imageGen)) {
          setModelId("");
          setProviderNotice("原选择的模型已删除或停用，已清理该选择，请重新选择。");
          setReport(null); setViewing(null); setRuntimeSamples(EMPTY_SAMPLES);
        }
      }
    } catch (e) {
      setProviderState("error");
      setProviderError(errMsg(e));
    }
  }, []);

  const loadHistory = useCallback(async () => {
    setHistoryState(prev => (prev === "ready" ? "ready" : "loading"));
    setHistoryError("");
    try {
      setHistory(await api.modelDetectHistoryList());
      setHistoryState("ready");
    } catch (e) {
      setHistoryState("error");
      setHistoryError(errMsg(e));
    }
  }, []);

  const loadChallenges = useCallback(async (showError: boolean): Promise<DetectChallenge[] | null> => {
    setChallengeState(prev => (prev === "ready" ? "ready" : "loading"));
    try {
      const res = await api.modelDetectChallenges();
      const list = Array.isArray(res?.challenges) ? res.challenges : [];
      if (list.length !== 3) throw new Error("题目生成异常");
      setChallenges(list);
      setChallengeState("ready");
      return list;
    } catch (e) {
      setChallengeState("error");
      if (showError) toast(errMsg(e) || "题目生成失败，请重试", "err");
      return null;
    }
  }, [toast]);

  useEffect(() => {
    void loadProviders();
    void loadHistory();
    void loadChallenges(false);
    const onChanged = (event: Event) => {
      const detail = (event as CustomEvent<{ keys?: string[]; command?: string }>).detail;
      const relevant = detail?.keys?.includes("providers") || /^provider_(save|delete|set_disabled)$/.test(detail?.command || "");
      if (!relevant) return;
      if (reloadTimer.current) window.clearTimeout(reloadTimer.current);
      reloadTimer.current = window.setTimeout(() => { void loadProviders(); }, 120);
    };
    window.addEventListener("app:settings-changed", onChanged);
    return () => {
      window.removeEventListener("app:settings-changed", onChanged);
      if (reloadTimer.current) window.clearTimeout(reloadTimer.current);
    };
  }, [loadProviders, loadHistory, loadChallenges]);

  /* 浮层关闭：点击外部或 Esc（历史下拉 / 全部候选 / 原题对话框）。 */
  useEffect(() => {
    if (!historyOpen && !candOpen && promptOpen === null) return;
    const onDown = (e: MouseEvent) => {
      const target = e.target as Node;
      if (historyOpen && historyRef.current && !historyRef.current.contains(target)) setHistoryOpen(false);
      if (candOpen && resRef.current && !resRef.current.contains(target)) setCandOpen(false);
      if (promptOpen !== null && !(target instanceof Element && (target.closest(".cr193-prompt-pop") || target.closest("[data-cr193-prompt]")))) setPromptOpen(null);
    };
    const onKey = (e: KeyboardEvent) => {
      if (e.key !== "Escape") return;
      setHistoryOpen(false); setCandOpen(false); setPromptOpen(null);
    };
    document.addEventListener("mousedown", onDown);
    document.addEventListener("keydown", onKey);
    return () => { document.removeEventListener("mousedown", onDown); document.removeEventListener("keydown", onKey); };
  }, [historyOpen, candOpen, promptOpen]);

  /* 浮层锚定触发按钮附近：优先按钮下方，放不下翻到上方，并夹在视口内；不改卡片尺寸。 */
  useEffect(() => {
    if (promptOpen === null && !candOpen) return;
    const position = () => {
      const root = rootRef.current;
      if (!root) return;
      const place = (pop: HTMLElement, anchor: HTMLElement, align: "left" | "right") => {
        const a = anchor.getBoundingClientRect();
        const vw = document.documentElement.clientWidth;
        const vh = document.documentElement.clientHeight;
        const pad = 8, gap = 6;
        const w = pop.offsetWidth, h = pop.offsetHeight;
        let left = align === "right" ? a.right - w : a.left;
        left = Math.max(pad, Math.min(left, vw - w - pad));
        let top = a.bottom + gap;
        if (top + h > vh - pad && a.top - gap - h >= pad) top = a.top - gap - h;
        if (top + h > vh - pad) top = Math.max(pad, vh - pad - h);
        pop.style.left = `${Math.round(left)}px`;
        pop.style.top = `${Math.round(top)}px`;
        pop.style.visibility = "visible";
      };
      if (promptOpen !== null) {
        const pp = root.querySelector(".cr193-prompt-pop") as HTMLElement;
        const pa = root.querySelector(`[data-cr193-prompt="${promptOpen}"]`) as HTMLElement;
        if (pp && pa) place(pp, pa, "left");
      }
      if (candOpen) {
        const cp = root.querySelector(".cr193-cand-pop") as HTMLElement;
        const ca = root.querySelector("[data-cr193-cand]") as HTMLElement;
        if (cp && ca) place(cp, ca, "right");
      }
    };
    position();
    window.addEventListener("resize", position);
    document.addEventListener("scroll", position, true);
    return () => { window.removeEventListener("resize", position); document.removeEventListener("scroll", position, true); };
  }, [promptOpen, candOpen, viewing, report, running]);

  const provider = providers.find(p => p.id === providerId);
  const models = (provider?.models || []).filter(m => !m.imageGen);
  const challengesReady = challengeState === "ready" && challenges.length === 3;
  const blockReason = providerState === "error"
    ? ""
    : providerState === "loading" && !providers.length
      ? "正在读取供应商配置…"
      : !providerId
        ? "先选择供应商"
        : !provider
          ? "该供应商不可用（已停用或已删除）"
          : models.length === 0
            ? "该供应商没有可检测的模型（生图模型不参与检测）"
            : !modelId
              ? "再选择要检测的模型"
              : !challengesReady
                ? (challengeState === "error" ? "题目生成失败，请点击「换一组提示词」重试" : "正在生成题目…")
                : "";

  const clearResult = () => {
    setReport(null); setViewing(null);
    setRuntimeSamples(EMPTY_SAMPLES); setRunningIndex(null); setCompletedCount(0);
    setPromptOpen(null); setCandOpen(false);
  };

  const onDetectEvent = (ev: DetectEvent) => {
    if (ev.type !== "detect") return;
    if (ev.phase === "sample-start") {
      setRunningIndex(ev.index);
    } else if (ev.phase === "sample-done") {
      setRuntimeSamples(prev => {
        const next = prev.slice();
        next[ev.index] = ev.sample;
        return next;
      });
      if (runningIndexRef.current === ev.index) setRunningIndex(null);
    } else if (ev.phase === "progress") {
      setCompletedCount(ev.completed);
    }
  };

  const run = async (override?: DetectChallenge[]) => {
    const list = (override || challenges).map(c => ({ prompt: c.prompt, count: c.count }));
    if (!providerId || !modelId || running || list.length !== 3) return;
    setRunning(true);
    setStopping(false);
    setRunningIndex(null);
    setRuntimeSamples(EMPTY_SAMPLES);
    setCompletedCount(0);
    setReport(null);
    setViewing(null);
    setPromptOpen(null);
    setCandOpen(false);
    runId.current = crypto.randomUUID();
    try {
      const finalReport = await api.modelDetectRun(providerId, modelId, list, onDetectEvent, runId.current);
      setReport(finalReport);
      setRuntimeSamples(EMPTY_SAMPLES);
      setRunningIndex(null);
      const top = finalReport.candidates?.[0];
      if (finalReport.state === "complete" && top) {
        toast(`检测完成：第一候选 ${top.name}${top.probability != null ? ` · ${topPctText(top.probability)}` : ""}`);
      } else if (finalReport.state === "not_model") {
        toast("检测完成：不像语言模型回答", "warn");
      } else if (finalReport.state === "partial" || finalReport.state === "cancelled") {
        toast("检测结束：有效样本不足 3 道，仅显示排名", "warn");
      } else {
        toast("检测结束：未取得有效结果", "warn");
      }
      void loadHistory();
    } catch (e) {
      toast(errMsg(e) || "检测失败", "err");
    } finally {
      setRunning(false);
      setStopping(false);
      setRunningIndex(null);
    }
  };

  const stopDetection = async () => {
    if (!running || stopping) return;
    setStopping(true);
    try {
      const stopped = await api.modelDetectCancel(runId.current);
      if (!stopped) {
        setStopping(false);
        toast("检测已结束或无法停止", "warn");
      }
    } catch (e) {
      setStopping(false);
      toast(errMsg(e) || "停止失败", "err");
    }
  };

  /** 换一组提示词：整组换题、清空当前取样与结果、回到待检测，保留目标。 */
  const refreshPrompts = async () => {
    if (running) return;
    const list = await loadChallenges(true);
    if (!list) return;
    clearResult();
  };

  /** 只更换指定题目的题面并立即重测（样本分布异常 / 单题重试）。 */
  const rerollQuestionAndRetry = async (index: number) => {
    if (running) return;
    try {
      const res = await api.modelDetectChallenges();
      if (!Array.isArray(res?.challenges) || res.challenges.length !== 3) throw new Error("题目生成异常");
      const next = challenges.slice();
      while (next.length < 3) next.push(res.challenges[next.length]);
      next[index] = { ...res.challenges[index], index };
      setChallenges(next);
      if (providerId && modelId) {
        await run(next);
      } else {
        clearResult();
      }
    } catch (e) {
      toast(errMsg(e) || "更换题目失败", "err");
    }
  };

  /** 换一组提示词并重测（不像语言模型回答 / 未取得候选时）。 */
  const refreshAndRetry = async () => {
    if (running) return;
    const list = await loadChallenges(true);
    if (!list) return;
    clearResult();
    if (providerId && modelId) await run(list);
  };

  const pickHistory = (h: DetectHistoryItem) => {
    setHistoryOpen(false);
    setViewing(h);
    setPromptOpen(null);
    setCandOpen(false);
  };

  const shownReport = viewing ? viewing.report : report;
  const showingHistory = Boolean(viewing);

  /* ---------- 三道挑战卡片视图（来自报告 / 取样中 / 待发送） ---------- */
  const cards: ChalCard[] = [0, 1, 2].map(i => {
    const fallback = challenges.find(c => c.index === i) || challenges[i];
    if (shownReport) {
      const sample = (shownReport.samples || []).find(s => s.index === i);
      if (sample) return { index: i, lang: sample.lang, prompt: sample.prompt, count: sample.expectedCount, status: sample.status, sample };
      return {
        index: i, lang: fallback?.lang ?? "—", prompt: fallback?.prompt ?? "（本次未发送该题）",
        count: fallback?.count ?? 0, status: "stopped", sample: null,
      };
    }
    if (running) {
      const sample = runtimeSamples[i];
      if (sample) return { index: i, lang: sample.lang, prompt: sample.prompt, count: sample.expectedCount, status: sample.status, sample };
      if (runningIndex === i) {
        return { index: i, lang: fallback?.lang ?? "—", prompt: fallback?.prompt ?? "正在发送题目…", count: fallback?.count ?? 0, status: "running" };
      }
      return { index: i, lang: fallback?.lang ?? "—", prompt: fallback?.prompt ?? "", count: fallback?.count ?? 0, status: "wait" };
    }
    const placeholder = challengeState === "loading" ? "正在生成题目…" : challengeState === "error" ? "题目生成失败，请点击「换一组提示词」重试。" : "";
    return { index: i, lang: fallback?.lang ?? "—", prompt: fallback?.prompt ?? placeholder, count: fallback?.count ?? 0, status: "wait" };
  });
  const validCards = cards.filter(c => c.status === "ok" || c.status === "anomaly").length;
  const runtimeValid = runtimeSamples.filter(s => s && (s.status === "ok" || s.status === "anomaly")).length;

  /* ---------- 结果卡数据 ---------- */
  const candidates = shownReport?.candidates || [];
  const hasCandidates = candidates.length > 0 && !!shownReport && (shownReport.state === "complete" || shownReport.state === "partial" || shownReport.state === "cancelled");
  const top = candidates[0];
  const withConfidence = !!shownReport && shownReport.state === "complete" && top?.probability != null;
  const lowConfidence = withConfidence && top.probability != null && top.probability < 0.75;
  const lib = shownReport?.libraryCount || 0;
  const anomalySample = (shownReport?.samples || []).find(s => s.status === "anomaly");
  const hiddenRest = Math.max(0, candidates.length - 5);
  const restProb = candidates.slice(5).reduce((sum, c) => sum + (c.probability ?? 0), 0);
  const restText = withConfidence
    ? `其余 ${hiddenRest} 个模型合计 ${(restProb * 100).toFixed(1)}%`
    : `其余 ${hiddenRest} 个模型按相似度排在后面`;

  const banner = (() => {
    if (showingHistory && viewing) {
      return {
        tone: "info" as const,
        text: `历史回看 · ${fmtTime(viewing.createdAt)} · ${viewing.providerName} / ${viewing.modelDisplayName || viewing.modelId}`,
        action: "退出历史回看",
        onAction: () => setViewing(null),
      };
    }
    if (!shownReport) return null;
    if (anomalySample) {
      const idx = anomalySample.index;
      return {
        tone: "warn" as const,
        text: `样本 ${idx + 1} 的最小有效数字为 ${anomalySample.minimumValue ?? "—"}（≥200），分布异常；建议只更换该题后重测。`,
        action: `更换第 ${idx + 1} 题并重测`,
        onAction: () => void rerollQuestionAndRetry(idx),
      };
    }
    if (lowConfidence) {
      return { tone: "warn" as const, text: "置信度不足：第一候选低于 75%，建议换一组提示词重测或结合其他证据。" };
    }
    if (shownReport.state === "cancelled") {
      return { tone: "warn" as const, text: `检测已停止：已完成 ${shownReport.validSamples} / 3 道有效回答，仅显示排名，不计算置信度。` };
    }
    if (shownReport.state === "partial") {
      return { tone: "warn" as const, text: "证据不足：至少 3 道有效回答才计算置信度，当前只显示排名；可重试未通过的挑战。" };
    }
    return null;
  })();

  const canRetryQuestion = Boolean(providerId && modelId) && !running;

  /* ---------- 配置卡状态文案 ---------- */
  let metaText = "";
  if (running) metaText = "正在发送挑战并等待模型作答…";
  else if (showingHistory) metaText = "正在回看历史记录";
  else if (shownReport) {
    if (shownReport.state === "complete" || shownReport.state === "not_model") metaText = "三道挑战均已取样完成";
    else if (shownReport.state === "cancelled") metaText = "检测已停止";
    else if (shownReport.state === "partial") metaText = `${shownReport.validSamples} 道有效，${3 - shownReport.validSamples} 道未通过`;
    else metaText = shownReport.validSamples > 0 ? `${shownReport.validSamples} 道有效，${3 - shownReport.validSamples} 道未通过` : "未取得有效回答";
  } else if (providerNotice) metaText = providerNotice;
  else if (blockReason) metaText = blockReason;
  else if (providerId && modelId) metaText = "三道挑战待发送，点击开始检测";

  const runDisabled = running || !providerId || !modelId || providerState === "error" || !challengesReady;
  const metaLine = shownReport ? `有效样本 ${shownReport.validSamples} / 3 · ${(shownReport.state === "complete" || shownReport.state === "not_model") ? `用时 ${fmtDuration(shownReport.durationMs)}` : "仅排名"}` : running ? `有效样本 ${runtimeValid} / 3` : "";
  const resNoteTitle = showingHistory ? "历史记录回看" : (shownReport && !hasCandidates ? "未给出排名" : "按库内相对概率从高到低");

  const historyRowSub = (h: DetectHistoryItem) => {
    if (h.state === "not_model") return <span className="cr193-hi-warn">不像语言模型回答（无排名）</span>;
    if (h.state === "complete" && h.topName) {
      const low = h.topProbability != null && h.topProbability < 0.75;
      return <>第一候选 <b>{h.topName}</b> · <span className="cr193-hi-pct">{topPctText(h.topProbability)}</span>{low && <> <span className="cr193-hi-warn">置信度不足</span></>}</>;
    }
    if (h.state === "partial" || h.state === "cancelled") return <span className="cr193-hi-warn">证据不足（仅排名）</span>;
    return <span className="cr193-hi-warn">未取得有效结果</span>;
  };

  return (
    <div className="set-section cr193-probe" role="region" aria-label="模型检测" ref={rootRef}>
      <div className="cr193-page">
        {/* 检测目标：定高 122px */}
        <div className="cr193-card cr193-cfg">
          <div className="cr193-cfg-head">
            <div className="cr193-cfg-title">
              <b>检测目标</b>
              <span className="set-caption">读取已保存的供应商配置，选择模型后自动发送三道挑战</span>
            </div>
            <div className="cr193-hist-wrap" ref={historyRef}>
              <button type="button" className="btn sm cr193-hist-btn" aria-haspopup="listbox" aria-expanded={historyOpen} onClick={() => { setHistoryOpen(v => !v); if (!historyOpen) void loadHistory(); }}>
                <SettingsIcon name="history" />历史记录<Chevron open={historyOpen} />
              </button>
              {historyOpen && (
                <div className="cr193-hist-pop" role="listbox" aria-label="历史检测记录">
                  {history.length ? history.map(h => (
                    <button
                      key={h.id}
                      type="button"
                      role="option"
                      aria-selected={viewing?.id === h.id}
                      className={`cr193-hist-item${viewing?.id === h.id ? " on" : ""}`}
                      onClick={() => pickHistory(h)}
                    >
                      <span className="cr193-hi-top">
                        <span className="cr193-hi-time">{fmtTime(h.createdAt)}</span>
                        <span className="cr193-hi-target">{h.providerName} · {h.modelDisplayName || h.modelId}</span>
                      </span>
                      <span className="cr193-hi-sub">{historyRowSub(h)}</span>
                    </button>
                  )) : historyState === "error" ? (
                    <div className="cr193-hist-state" role="alert">
                      <p className="set-caption">历史记录读取失败：{historyError}</p>
                      <button type="button" className="btn sm" onClick={() => void loadHistory()}>重试</button>
                    </div>
                  ) : (
                    <p className="set-caption cr193-hist-empty">{historyState === "loading" ? "正在读取历史…" : "暂无历史检测记录"}</p>
                  )}
                </div>
              )}
            </div>
          </div>
          <div className="cr193-cfg-grid">
            <label className="cr193-field">
              <span>供应商</span>
              <select
                className="select"
                aria-label="选择供应商"
                value={providerId}
                disabled={running || (providerState === "loading" && !providers.length)}
                onChange={e => {
                  setProviderNotice("");
                  setProviderId(e.target.value);
                  setModelId("");
                  clearResult();
                }}
              >
                <option value="" disabled>选择供应商</option>
                {providers.map(p => <option key={p.id} value={p.id}>{p.name}</option>)}
              </select>
            </label>
            <label className="cr193-field">
              <span>模型</span>
              <select
                className="select"
                aria-label="选择模型"
                value={modelId}
                disabled={!provider || running || providerState === "error"}
                onChange={e => {
                  setProviderNotice("");
                  setModelId(e.target.value);
                  clearResult();
                }}
              >
                <option value="" disabled>{provider ? "选择模型" : "先选择供应商"}</option>
                {models.map(m => <option key={m.modelId} value={m.modelId}>{m.displayName || m.modelId}</option>)}
              </select>
            </label>
            <div className="cr193-cfg-actions">
              {running ? (
                <>
                  <button type="button" className="btn sm" disabled={stopping} onClick={() => void stopDetection()}>{stopping ? "正在停止…" : "停止检测"}</button>
                  <button type="button" className="btn sm primary" disabled>检测中…</button>
                </>
              ) : (
                <button type="button" className="btn sm primary cr193-run-btn" disabled={runDisabled} onClick={() => void run()}>
                  {shownReport ? "重新检测" : "开始检测"}
                </button>
              )}
            </div>
          </div>
          {providerState === "error" ? (
            <div className="cr193-cfg-meta cr193-cfg-meta--alert" role="alert">
              <span className="cr193-grow">供应商配置读取失败：{providerError || "请重试"}</span>
              <button type="button" className="cr193-link" disabled={running} onClick={() => void loadProviders()}>重试</button>
            </div>
          ) : (
            <div className="cr193-cfg-meta"><span className="cr193-grow">{metaText}</span></div>
          )}
        </div>

        {/* 三道挑战：定高 180px，单卡 130px */}
        <div className="cr193-card cr193-chals">
          <div className="cr193-sec-head">
            <div className="cr193-sec-title">
              <b>三道挑战</b>
              <span className="set-caption">每道要求写出约 300 个 1–355 的整数，语言与措辞随机</span>
            </div>
            <div className="cr193-sec-tools">
              <span className="cr193-sec-meta">{validCards} / 3 有效</span>
              <button type="button" className="btn sm cr193-refresh" disabled={running || challengeState === "loading"} onClick={() => void refreshPrompts()}>
                <RefreshIcon />换一组提示词
              </button>
            </div>
          </div>
          <div className="cr193-chal-grid">
            {cards.map(card => {
              const tone = card.status === "ok" ? "ok" : card.status === "running" ? "run" : card.status === "anomaly" ? "warn" : (card.status === "invalid" || card.status === "failed") ? "bad" : "";
              return (
                <article key={card.index} className={`cr193-chal${tone ? ` cr193-chal--${tone}` : ""}`} aria-label={`挑战 ${card.index + 1}`}>
                  <div className="cr193-chal-top">
                    <span className="cr193-chal-idx">挑战 {card.index + 1}<span className="cr193-chal-lang">{card.lang}</span></span>
                    <CardBadge status={card.status} />
                  </div>
                  <p className="cr193-chal-prompt">{card.prompt}</p>
                  <button
                    type="button"
                    className="cr193-link cr193-chal-toggle"
                    data-cr193-prompt={card.index}
                    aria-expanded={promptOpen === card.index}
                    onClick={() => setPromptOpen(prev => (prev === card.index ? null : card.index))}
                  >
                    展开原题 <Chevron />
                  </button>
                  <ChalStat
                    card={card}
                    running={running}
                    stopping={stopping}
                    canAct={canRetryQuestion}
                    onStop={() => void stopDetection()}
                    onRetry={() => void rerollQuestionAndRetry(card.index)}
                  />
                </article>
              );
            })}
          </div>
        </div>

        {/* 指纹库候选：定高 226px */}
        <div className="cr193-card cr193-res" ref={resRef}>
          {!shownReport && !running ? (
            <>
              <div className="cr193-steps">
                <div className="cr193-step"><span className="cr193-snum">1</span><div><b>三道挑战已生成</b><p>每道要求凭第一反应写出约 300 个 1–355 的整数，语言与措辞随机</p></div></div>
                <div className="cr193-step"><span className="cr193-snum">2</span><div><b>模型作答</b><p>三道题自动发送给所选模型，逐题收取整数序列并统计有效整数</p></div></div>
                <div className="cr193-step"><span className="cr193-snum">3</span><div><b>比对指纹库</b><p>提取数字偏好特征，按库内概率从高到低列出最可能的模型</p></div></div>
              </div>
              <p className="cr193-empty-note">至少 3 道有效回答才计算置信度；只有 1–2 道有效时仅显示排名。置信度是指纹库内的相对概率，不是身份证明。</p>
            </>
          ) : (
            <>
              <div className="cr193-res-head">
                <div className="cr193-res-title"><b>指纹库候选</b><span className="set-caption">{resNoteTitle}</span></div>
                <span className="cr193-res-meta">{metaLine}</span>
              </div>
              <div className="cr193-res-slot">
                {banner && (
                  <div className={`cr193-res-banner cr193-res-banner--${banner.tone}`} role="status">
                    {banner.tone === "warn" && <span className="cr193-bi" aria-hidden="true">!</span>}
                    <span className="cr193-btext">{banner.text}</span>
                    {banner.action && <button type="button" className="cr193-link" onClick={banner.onAction}>{banner.action}</button>}
                  </div>
                )}
              </div>
              {running && !shownReport ? (
                <div className="cr193-pending">
                  <div className="cr193-pending-head"><b>正在取样…</b><span className="set-caption">已有效 {runtimeValid} / 3 道</span></div>
                  <div className="cr193-bar cr193-pending-bar" role="progressbar" aria-valuemin={0} aria-valuemax={3} aria-valuenow={Math.min(3, completedCount)} aria-label="取样进度">
                    <i style={{ width: `${(Math.min(3, completedCount) / 3) * 100}%` }} />
                  </div>
                  <p className="set-caption">三道挑战取样全部有效后自动比对指纹库；只有 1–2 道有效时仅显示排名，不计算置信度。</p>
                </div>
              ) : shownReport && hasCandidates && top ? (
                <div className={`cr193-res-body${withConfidence ? "" : " cr193-res-body--noconf"}`}>
                  <div className="cr193-hero">
                    <div className="cr193-hero-top">
                      <div className="cr193-hero-id">
                        <div className="cr193-hero-label">
                          第一候选
                          {lowConfidence && <span className="cr193-badge cr193-badge--warn"><i className="cr193-bdot" aria-hidden="true" />置信度不足</span>}
                        </div>
                        <div className="cr193-hero-name">{top.name}</div>
                        <div className="cr193-hero-family">{familyLabel(top.familyName)} 家族</div>
                      </div>
                      <div className="cr193-hero-score">
                        <b className={withConfidence ? "" : "cr193-na"}>{withConfidence ? topPctText(top.probability) : "—"}</b>
                        <span>{withConfidence ? "置信度（指纹库内）" : "置信度不可用"}</span>
                      </div>
                    </div>
                    <div className={`cr193-bar cr193-hero-bar${withConfidence ? "" : " cr193-bar--empty"}`} aria-hidden="true">
                      {withConfidence && <i style={{ width: `${clampPct(top.probability ?? 0)}%` }} />}
                    </div>
                    <p className="cr193-hero-note">
                      {withConfidence
                        ? `置信度只在指纹库 ${lib} 个模型之间分配，合计 100%，不包含库外模型；排名不是身份证明。`
                        : "有效回答不足 3 道，不计算置信度；排名只反映与指纹库参考回答的相似程度，不是身份证明。"}
                    </p>
                  </div>
                  <div className={`cr193-cand${withConfidence ? "" : " cr193-cand--noconf"}`}>
                    <ol className="cr193-cand-list" aria-label="其余候选模型">
                      {candidates.slice(1, 5).map((c, i) => (
                        <li key={c.modelId} className="cr193-cand-row">
                          <span className="cr193-rk">{i + 2}</span>
                          <span className="cr193-nm">{c.name}</span>
                          <span className="cr193-fm">{familyLabel(c.familyName)}</span>
                          {withConfidence && c.probability != null && (
                            <>
                              <span className="cr193-bar" aria-hidden="true"><i style={{ width: `${clampPct(c.probability)}%` }} /></span>
                              <span className="cr193-pc">{rowPctText(c.probability)}</span>
                            </>
                          )}
                        </li>
                      ))}
                    </ol>
                    <div className="cr193-cand-rest">{restText}</div>
                    <button type="button" className="cr193-link cr193-cand-toggle" data-cr193-cand="1" aria-expanded={candOpen} onClick={() => setCandOpen(v => !v)}>
                      {candOpen ? "收起候选列表" : `查看全部 ${candidates.length} 个候选`} <Chevron open={candOpen} />
                    </button>
                  </div>
                </div>
              ) : shownReport ? (
                <>
                  <div className="cr193-state-block">
                    <span className="cr193-nm-ico" aria-hidden="true"><WarnIcon /></span>
                    <div className="cr193-nm-copy">
                      <b>{shownReport.state === "not_model" ? "不像语言模型回答" : "未能给出候选模型"}</b>
                      <p>
                        {shownReport.state === "not_model"
                          ? "三道回答的相邻数字过于规则，疑似由程序、脚本或人工排列生成，因此不给出候选排名与置信度。"
                          : (shownReport.note || "没有足够的有效数字回复，无法给出候选模型。")}
                      </p>
                    </div>
                    <button type="button" className="btn sm" disabled={running} onClick={() => void refreshAndRetry()}>换一组提示词并重测</button>
                  </div>
                  <p className="cr193-res-foot-note">
                    {shownReport.state === "not_model" ? "该判定只检查数字序列形态，不能证明数字来源。" : "可检查该模型的协议与额度后重试；本次结果已写入历史记录。"}
                  </p>
                </>
              ) : null}
              {candOpen && shownReport && hasCandidates ? (
                <div className="cr193-cand-pop" role="dialog" aria-label="全部候选模型">
                  <div className="cr193-pop-head">
                    <span>全部 {candidates.length} 个候选 · 按{withConfidence ? "库内相对概率" : "相似度"}排序</span>
                    <button type="button" className="cr193-link" onClick={() => setCandOpen(false)}>收起候选列表 <Chevron open /></button>
                  </div>
                  <ol className="cr193-cand-list">
                    {candidates.map((c, i) => (
                      <li key={c.modelId} className="cr193-cand-row cr193-cand-row--pop">
                        <span className="cr193-rk">{i + 1}</span>
                        <span className="cr193-nm">{c.name}</span>
                        <span className="cr193-fm">{familyLabel(c.familyName)}</span>
                        {withConfidence && c.probability != null && (
                          <>
                            <span className="cr193-bar" aria-hidden="true"><i style={{ width: `${clampPct(c.probability)}%` }} /></span>
                            <span className="cr193-pc">{i === 0 ? topPctText(c.probability) : rowPctText(c.probability)}</span>
                          </>
                        )}
                      </li>
                    ))}
                  </ol>
                </div>
              ) : null}
            </>
          )}
        </div>
      </div>

      {/* 原题浮层：锚定在「展开原题」按钮附近，不改卡片尺寸 */}
      {promptOpen !== null && cards[promptOpen] && (
        <div className="cr193-prompt-pop" role="dialog" aria-label={`挑战 ${promptOpen + 1} 原题`}>
          <div className="cr193-pop-head">
            <span>挑战 {promptOpen + 1} · {cards[promptOpen].lang} · 要求 {cards[promptOpen].count || "—"} 个 1–355 的整数</span>
            <button type="button" className="cr193-link" onClick={() => setPromptOpen(null)}>收起原题</button>
          </div>
          <p>{cards[promptOpen].prompt}</p>
        </div>
      )}
    </div>
  );
}
