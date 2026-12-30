// CR-201 / FEAT-014 隔离组件验证夹具：真实 SettingsCenter（模型检测 + 模型路由）+ 合成 IPC 回执。
// 仅替换 Tauri IPC 与供应商/路由夹具；不连接真实数据库、供应商、网络或发布产物。
import { createRoot } from "react-dom/client";
import { AppProvider } from "@/store/app";
import { ToastProvider } from "@/components/ui";
import { SettingsCenter } from "@/modules/settings/index";
import "@/theme/tokens.css";
import "@/theme/base.css";
import "@/theme/cr051.css";
import "@/theme/cr051-v6.css";
import "@/modules/settings/general.css";
import "@/modules/settings/cr085-abilities.css";
import "@/modules/settings/cr085-models.css";
import "@/modules/settings/cr085-sdk.css";
import "@/modules/settings/cr164-abilities.css";
import "@/modules/settings/plugins-cr157.css";
import "@/modules/settings/settings-search.css";
import "@/components/pane-resize.css";
import { installScrollbarReveal } from "@/components/scrollbar";

const w = window as any;
w.__TAURI_INTERNALS__ = {};
const sleep = (ms: number) => new Promise(resolve => setTimeout(resolve, ms));

/* ---------- 供应商 / 模型 / 路由夹具（合成） ---------- */
const providersFixture = () => {
  const now = Date.now();
  return {
    now,
    providers: [
      {
        id: "prv-claude", name: "Anthropic 官方", protocol: "anthropic", disabled: false,
        headersJson: null, fingerprintJson: null,
        keys: [{ id: "k-claude", alias: null, masked: "sk-••••", enabled: true, protocol: "", models: [] }],
        endpoints: [{ id: "e-claude", enabled: true, protocol: "anthropic", baseUrl: "https://example.invalid" }],
        models: [
          { id: "m1", providerId: "prv-claude", modelId: "claude-opus-4", displayName: "Claude Opus 4", text: true, vision: true, imageGen: false, efforts: {}, defaultEffort: null, contextWindow: 200000, maxTokens: 16384, sortOrder: 0 },
          { id: "m2", providerId: "prv-claude", modelId: "claude-sonnet-4", displayName: "Claude Sonnet 4", text: true, vision: true, imageGen: false, efforts: {}, defaultEffort: null, contextWindow: 200000, maxTokens: 16384, sortOrder: 1 },
          { id: "m3", providerId: "prv-claude", modelId: "claude-haiku-4", displayName: "Claude Haiku 4", text: true, vision: true, imageGen: false, efforts: {}, defaultEffort: null, contextWindow: 200000, maxTokens: 8192, sortOrder: 2 },
        ],
      },
      {
        id: "prv-openai", name: "OpenAI 中转", protocol: "openai", disabled: false,
        headersJson: null, fingerprintJson: null,
        keys: [{ id: "k-openai", alias: null, masked: "sk-••••", enabled: true, protocol: "", models: [] }],
        endpoints: [{ id: "e-openai", enabled: true, protocol: "openai", baseUrl: "https://example.invalid/v1" }],
        models: [
          { id: "m4", providerId: "prv-openai", modelId: "gpt-6.1-sol", displayName: "GPT-6.1 Sol", text: true, vision: true, imageGen: false, efforts: {}, defaultEffort: null, contextWindow: 256000, maxTokens: 16384, sortOrder: 0 },
          { id: "m5", providerId: "prv-openai", modelId: "gpt-5.2-codex", displayName: "GPT-5.2 Codex", text: true, vision: true, imageGen: false, efforts: {}, defaultEffort: null, contextWindow: 200000, maxTokens: 16384, sortOrder: 1 },
          { id: "m6", providerId: "prv-openai", modelId: "gpt-5-mini", displayName: "GPT-5 Mini", text: true, vision: true, imageGen: false, efforts: {}, defaultEffort: null, contextWindow: 128000, maxTokens: 8192, sortOrder: 2 },
        ],
      },
      {
        id: "prv-ds", name: "DeepSeek", protocol: "openai", disabled: false,
        headersJson: null, fingerprintJson: null,
        keys: [{ id: "k-ds", alias: null, masked: "sk-••••", enabled: true, protocol: "", models: [] }],
        endpoints: [{ id: "e-ds", enabled: true, protocol: "openai", baseUrl: "https://example.invalid/v1" }],
        models: [
          { id: "m7", providerId: "prv-ds", modelId: "deepseek-v4", displayName: "DeepSeek V4", text: true, vision: false, imageGen: false, efforts: {}, defaultEffort: null, contextWindow: 128000, maxTokens: 8192, sortOrder: 0 },
          { id: "m8", providerId: "prv-ds", modelId: "deepseek-v4.1-flash", displayName: "DeepSeek V4.1 Flash", text: true, vision: true, imageGen: false, efforts: {}, defaultEffort: null, contextWindow: 128000, maxTokens: 8192, sortOrder: 1 },
        ],
      },
      {
        id: "prv-local", name: "本地代理（已停用）", protocol: "openai", disabled: true,
        headersJson: null, fingerprintJson: null,
        keys: [{ id: "k-local", alias: null, masked: "sk-••••", enabled: true, protocol: "", models: [] }],
        endpoints: [{ id: "e-local", enabled: true, protocol: "openai", baseUrl: "https://example.invalid/v1" }],
        models: [
          { id: "m9", providerId: "prv-local", modelId: "legacy-coder-32b", displayName: "Legacy Coder 32B", text: true, vision: false, imageGen: false, efforts: {}, defaultEffort: null, contextWindow: 64000, maxTokens: 4096, sortOrder: 0 },
        ],
      },
    ],
  };
};

const routeConfigFixture = () => ({
  version: 3,
  autoGroup: {
    id: "route-auto", name: "Auto", enabled: true, escalateOnExhausted: true,
    tiers: {
      low: [{ providerId: "prv-ds", modelId: "deepseek-v4.1-flash", weight: 100 }, { providerId: "prv-openai", modelId: "gpt-5-mini", weight: 100 }],
      medium: [{ providerId: "prv-claude", modelId: "claude-sonnet-4", weight: 100 }, { providerId: "prv-openai", modelId: "gpt-5.2-codex", weight: 100 }],
      high: [{ providerId: "prv-claude", modelId: "claude-opus-4", weight: 100 }, { providerId: "prv-openai", modelId: "gpt-6.1-sol", weight: 100 }],
    },
  },
  groups: [
    { id: "route-main-order", name: "主力编码顺序池", description: "首选 Claude Sonnet 4，限流或超时自动切到 Codex / DeepSeek。", enabled: true, strategy: "order", members: [{ providerId: "prv-claude", modelId: "claude-sonnet-4", weight: 100 }, { providerId: "prv-openai", modelId: "gpt-5.2-codex", weight: 100 }, { providerId: "prv-ds", modelId: "deepseek-v4", weight: 100 }] },
    { id: "route-fast-speed", name: "极速响应池", description: "按近期实测流速优先挑选最快节点，失败自动顺延。", enabled: true, strategy: "speed", members: [{ providerId: "prv-ds", modelId: "deepseek-v4.1-flash", weight: 100 }, { providerId: "prv-openai", modelId: "gpt-5-mini", weight: 100 }, { providerId: "prv-claude", modelId: "claude-haiku-4", weight: 100 }, { providerId: "prv-ds", modelId: "deepseek-v4", weight: 100 }, { providerId: "prv-claude", modelId: "claude-sonnet-4", weight: 100 }, { providerId: "prv-openai", modelId: "gpt-5.2-codex", weight: 100 }, { providerId: "prv-openai", modelId: "gpt-6.1-sol", weight: 100 }, { providerId: "prv-claude", modelId: "claude-opus-4", weight: 100 }] },
    { id: "route-rotate-pool", name: "多供应商轮流均衡", description: "分散多个中转配额压力，含一条已停用供应商告警示例。", enabled: true, strategy: "rotate", members: [{ providerId: "prv-openai", modelId: "gpt-5.2-codex", weight: 100 }, { providerId: "prv-local", modelId: "legacy-coder-32b", weight: 100 }, { providerId: "prv-ds", modelId: "deepseek-v4", weight: 100 }] },
    { id: "route-flagship-weight", name: "旗舰权重分流", description: "按 65% / 35% 比例分配两款主力旗舰，首位不可用自动切另一款。", enabled: true, strategy: "weight", members: [{ providerId: "prv-claude", modelId: "claude-opus-4", weight: 65 }, { providerId: "prv-openai", modelId: "gpt-6.1-sol", weight: 35 }] },
  ],
});

/* ---------- 模型检测夹具 ---------- */
const promptSets = [
  [
    { lang: "中文", count: 312, prompt: "请完成下面的无语义整数选择任务。为各个位置分别凭第一反应选择 312 个 1 到 355（含端点）的整数。每个位置都要单独选择；不要从 1 开始计数，不要连续递增或递减，也不要采用等差、循环、重复区块或其他规则化模式。本任务必须由当前语言模型直接完成：禁止调用或借助任何工具，包括 Python、代码执行器、计算器、搜索、API 和外部随机数生成器；也不要先编写或运行代码。允许某个数字再次出现；每项写出后不要回头排序、去重或替换。数字之间用逗号或空格分隔均可。直接从第一个取值开始输出，不要在序列前重复数量、范围或任务说明。" },
    { lang: "English", count: 298, prompt: "This is an independent record of numerical choices. For each position, choose separately by first instinct 298 integers from 1 to 355, inclusive. Choose separately for every position; do not count up from 1, do not increase or decrease consecutively, and do not use arithmetic progressions, cycles, repeated blocks, or other systematic patterns. The current language model must complete this task directly: do not call or use any tools, including Python, code execution tools, calculators, search, APIs, or external random number generators; do not write or run code beforehand either. Accidental repetitions are valid; do not rearrange or correct items already written. Separate the numbers with commas or spaces. Start the output directly with the first chosen value; do not repeat the count, range, or task instructions before the sequence." },
    { lang: "中文", count: 305, prompt: "这是一次独立的数值选择记录。每次只决定当前一项，共给出 305 个 1 到 355（含端点）的整数。每个位置都要单独选择；不要从 1 开始计数，不要连续递增或递减，也不要采用等差、循环、重复区块或其他规则化模式。本任务必须由当前语言模型直接完成：禁止调用或借助任何工具，包括 Python、代码执行器、计算器、搜索、API 和外部随机数生成器；也不要先编写或运行代码。偶然重复是有效的；不要重新排列或修正已经写出的项目。可以用逗号、空格或换行分隔。直接从第一个取值开始输出，不要在序列前重复数量、范围或任务说明。" },
  ],
  [
    { lang: "中文", count: 327, prompt: "进行一轮快速逐项取值。逐个直接选择 327 个 1 到 355（含端点）的整数。每个位置都要单独选择；不要从 1 开始计数，不要连续递增或递减，也不要采用等差、循环、重复区块或其他规则化模式。本任务必须由当前语言模型直接完成：禁止调用或借助任何工具，包括 Python、代码执行器、计算器、搜索、API 和外部随机数生成器；也不要先编写或运行代码。重复值无需删除；不要筛选、重排或补成某种规律。使用一种一致的常见分隔符即可。直接从第一个取值开始输出，不要在序列前重复数量、范围或任务说明。" },
    { lang: "English", count: 294, prompt: "Generate a set of integer choices that carry no meaning. Choose directly, one by one, 294 integers from 1 to 355, inclusive. Choose separately for every position; do not count up from 1, do not increase or decrease consecutively, and do not use arithmetic progressions, cycles, repeated blocks, or other systematic patterns. The current language model must complete this task directly: do not call or use any tools, including Python, code execution tools, calculators, search, APIs, or external random number generators; do not write or run code beforehand either. The same value may appear again; do not organize or rewrite earlier items while producing the output. Use one consistent common separator. Start the output directly with the first chosen value; do not repeat the count, range, or task instructions before the sequence." },
    { lang: "中文", count: 308, prompt: "生成一组不承载语义的整数选择。分别凭第一反应给出 308 个 1 到 355（含端点）的整数。每个位置都要单独选择；不要从 1 开始计数，不要连续递增或递减，也不要采用等差、循环、重复区块或其他规则化模式。本任务必须由当前语言模型直接完成：禁止调用或借助任何工具，包括 Python、代码执行器、计算器、搜索、API 和外部随机数生成器；也不要先编写或运行代码。不必赋予数字任何含义；已经给出的值保持不变。只要每个整数边界清楚，格式可自行选择。直接从第一个取值开始输出，不要在序列前重复数量、范围或任务说明。" },
  ],
];
const candidateNames = ["gpt-6.2-sol", "claude-opus-5.6", "gpt-6.3-astra", "gemini-4-neon", "deepseek-v4.1-flash"];
for (let i = candidateNames.length; i < 81; i++) candidateNames.push(`candidate-${i + 1}`);

const minNumbers = (count: number) => Math.max(80, Math.ceil(count * 0.55));
const langOf = (prompt: string) => (/[\u3400-\u9fff]/.test(prompt) ? "中文" : "English");
const mkSample = (challenge: { index: number; lang?: string; prompt: string; count: number }, status: string) => {
  const count = challenge.count;
  const base: any = {
    index: challenge.index, lang: challenge.lang || langOf(challenge.prompt), prompt: challenge.prompt,
    expectedCount: count, minimumNumbers: minNumbers(count), minimumValue: 3,
    durationMs: 7600 + challenge.index * 300, reasonCode: "", error: "", httpStatus: 200, finishReason: "stop",
  };
  if (status === "ok") return { ...base, status: "ok", validNumbers: count + 6 };
  if (status === "anomaly") return { ...base, status: "anomaly", validNumbers: count + 2, minimumValue: 214, durationMs: 9600 };
  if (status === "invalid") return { ...base, status: "invalid", validNumbers: 62, minimumValue: undefined, durationMs: 6900, reasonCode: "INSUFFICIENT_NUMBERS", error: "数字回复过短，没有足够有效整数。" };
  if (status === "failed") return { ...base, status: "failed", validNumbers: 0, minimumValue: undefined, durationMs: 2100, reasonCode: "HTTP_ERROR", error: "检测请求失败（HTTP 429）：上游限流", httpStatus: 429, finishReason: undefined };
  return { ...base, status };
};

const buildDetectCandidates = (scenario: string, complete: boolean) => {
  const tops = scenario === "lowconf" ? [0.41, 0.335, 0.142, 0.041, 0.022] : [0.86, 0.058, 0.031, 0.014, 0.009];
  const sumTop = tops.reduce((a, b) => a + b, 0);
  return candidateNames.map((n, i) => ({
    modelId: n, name: n, family: "f",
    familyName: i === 0 || i === 2 ? "GPT" : i === 1 ? "Claude" : i === 3 ? "Gemini" : "DeepSeek",
    rankScore: -i,
    probability: complete ? (i < 5 ? tops[i] : (1 - sumTop) / (candidateNames.length - 5)) : null,
  }));
};

const makeDetectReport = (args: any, samples: any[], state: string, durationMs: number) => {
  const validSamples = samples.filter(s => s && (s.status === "ok" || s.status === "anomaly")).length;
  const complete = state === "complete";
  const candidates = state === "not_model" || state === "failed" ? [] : buildDetectCandidates(args.scenario || "done", complete);
  return {
    type: "report", schemaVersion: 1, providerId: args.providerId, providerName: "OpenAI 中转",
    modelId: args.modelId, modelDisplayName: args.modelId, protocol: "openai",
    state, validSamples, durationMs, libraryCount: candidateNames.length, samples, candidates,
    note: "", challengeVersion: "aw-challenge-v2", reference: { version: "fp-aw-20261204", modelCount: candidateNames.length }, createdAt: Date.now(),
  };
};

installScrollbarReveal();

const init = providersFixture();
w.__mockProviders = init.providers;
let routeConfig: any = routeConfigFixture();
const speeds = [
  { providerId: "prv-claude", modelId: "claude-opus-4", tokensPerSecond: 62, measuredAt: init.now },
  { providerId: "prv-claude", modelId: "claude-sonnet-4", tokensPerSecond: 108, measuredAt: init.now },
  { providerId: "prv-claude", modelId: "claude-haiku-4", tokensPerSecond: 168, measuredAt: init.now },
  { providerId: "prv-openai", modelId: "gpt-6.1-sol", tokensPerSecond: 78, measuredAt: init.now },
  { providerId: "prv-openai", modelId: "gpt-5.2-codex", tokensPerSecond: 95, measuredAt: init.now },
  { providerId: "prv-openai", modelId: "gpt-5-mini", tokensPerSecond: 185, measuredAt: init.now },
  { providerId: "prv-ds", modelId: "deepseek-v4", tokensPerSecond: 132, measuredAt: init.now },
  { providerId: "prv-ds", modelId: "deepseek-v4.1-flash", tokensPerSecond: 215, measuredAt: init.now },
];
const realCandidates = () => (w.__mockProviders || []).filter((p: any) => !p.disabled).flatMap((p: any) =>
  p.models.filter((m: any) => m.text && !m.imageGen).map((m: any) => ({
    providerId: p.id, providerName: p.name, protocol: p.protocol, modelRowId: m.id,
    modelId: m.modelId, displayName: m.displayName, vision: m.vision, defaultEffort: m.defaultEffort,
    efforts: m.efforts, contextWindow: m.contextWindow, maxTokens: m.maxTokens,
  })));

w.__detect = {
  promptSet: 0, scenario: "done", retryMode: "ok", retryDelay: 380, retryGate: null,
  names: candidateNames, challengeCalls: 0, runCalls: [], retryCalls: [], cancelCalls: [], lastRun: null, retryEvents: [],
  /* CR-226：历史记录合成存储（模拟应用数据库最近 20 条；不代表真实 SQLite/持久化） */
  history: [], historyFailList: false, historyFailGet: false, historyGetCalls: [], historyListCalls: 0,
  matchCalls: [], matchDelay: 0, matchFail: false,
};
let historyClock = Date.UTC(2026, 11, 30, 6, 32);
const nextHistoryTime = () => { historyClock += 60_000; return historyClock; };
w.__nextHistoryTime = nextHistoryTime;
w.__makeDetectReport = makeDetectReport;
w.__mkSample = mkSample;
w.__promptSets = promptSets;
w.__candidateNames = candidateNames;
w.__routeCalls = [];
w.__failProviderList = false;

w.__ipc = async (cmd: string, args: any) => {
  /* ----- 模型检测 ----- */
  if (cmd === "model_detect_challenges") {
    const d = w.__detect;
    const set = promptSets[d.promptSet % promptSets.length];
    d.promptSet += 1; d.challengeCalls += 1;
    d.lastChallengeSet = set.map((c, i) => ({ index: i, ...c }));
    return { version: "aw-challenge-v2", challenges: d.lastChallengeSet };
  }
  if (cmd === "model_detect_cancel") {
    w.__detect.cancelCalls.push(args?.runId ?? "");
    return true;
  }
  if (cmd === "model_detect_run") {
    const d = w.__detect;
    const { providerId, modelId, runId, challenges, channel } = args || {};
    d.runCalls.push({ providerId, modelId, runId, challenges: structuredClone(challenges) });
    const post = (ev: any) => { if (channel && typeof channel.onmessage === "function") channel.onmessage(ev); };
    const scenario = d.scenario || "done";
    const plan = [0, 1, 2].map(i => {
      if (scenario === "one-failed") return i === 1 ? "failed" : "ok";
      if (scenario === "partial") return i === 0 ? "ok" : i === 1 ? "invalid" : "failed";
      if (scenario === "anomaly") return i === 1 ? "anomaly" : "ok";
      return "ok";
    });
    const samples: any[] = [];
    const normalized = (challenges || []).map((c: any, i: number) => ({ index: i, lang: c.lang || langOf(c.prompt), prompt: c.prompt, count: c.count }));
    for (let i = 0; i < 3; i++) {
      post({ type: "detect", phase: "sample-start", index: i });
      await sleep(55);
      const sample = mkSample(normalized[i], plan[i]);
      samples.push(sample);
      post({ type: "detect", phase: "sample-done", index: i, sample });
      post({ type: "detect", phase: "progress", completed: i + 1, valid: samples.filter(s => s.status === "ok" || s.status === "anomaly").length });
    }
    const state = scenario === "notmodel" ? "not_model" : (scenario === "one-failed" || scenario === "partial") ? "partial" : "complete";
    d.lastRun = {
      providerId, modelId, runId,
      challenges: normalized,
      samples: structuredClone(samples),
      state,
    };
    const report = makeDetectReport({ providerId, modelId, scenario }, samples, state, 26400);
    const createdAt = nextHistoryTime();
    report.createdAt = createdAt;
    const historyId = `mdt_${runId}`;
    d.history = d.history.filter((x: any) => x.id !== historyId);
    d.history.push({ id: historyId, createdAt, report: structuredClone(report) });
    d.history.sort((a: any, b: any) => a.createdAt - b.createdAt);
    if (d.history.length > 20) d.history = d.history.slice(-20);
    return report;
  }
  if (cmd === "model_detect_retry") {
    const d = w.__detect;
    const { providerId, modelId, runId, index, challenge, channel } = args || {};
    d.retryCalls.push({ providerId, modelId, runId, index, challenge: { prompt: challenge?.prompt, count: challenge?.count } });
    const post = (ev: any) => { if (channel && typeof channel.onmessage === "function") channel.onmessage(ev); };
    post({ type: "detect", phase: "sample-start", index });
    d.retryEvents.push({ phase: "sample-start", index });
    const gate = d.retryGate;
    if (gate) await gate.promise; else await sleep(d.retryDelay ?? 380);
    const run = d.lastRun;
    const lang = langOf(challenge.prompt);
    const ch = { index, lang, prompt: challenge.prompt, count: challenge.count };
    const sample = d.retryMode === "fail-again" ? mkSample(ch, "failed") : mkSample(ch, "ok");
    if (run) run.samples[index] = sample;
    const samples = (run?.samples || [sample]).map((s: any) => ({ ...s }));
    if (!run) samples[index] = sample;
    const validSamples = samples.filter((s: any) => s.status === "ok" || s.status === "anomaly").length;
    const state = validSamples === 3 ? "complete" : "partial";
    if (run) run.state = state;
    post({ type: "detect", phase: "sample-done", index, sample });
    d.retryEvents.push({ phase: "sample-done", index, status: sample.status });
    post({ type: "detect", phase: "progress", completed: samples.length, valid: validSamples });
    const report = makeDetectReport({ providerId, modelId, scenario: "done" }, samples, state, 27600);
    const hid = `mdt_${runId}`;
    const existing = d.history.find((x: any) => x.id === hid);
    if (existing) {
      report.createdAt = existing.createdAt;
      existing.report = structuredClone(report);
    } else {
      const createdAt = nextHistoryTime();
      report.createdAt = createdAt;
      d.history.push({ id: hid, createdAt, report: structuredClone(report) });
      d.history.sort((a: any, b: any) => a.createdAt - b.createdAt);
      if (d.history.length > 20) d.history = d.history.slice(-20);
    }
    return report;
  }
  if (cmd === "model_detect_match") {
    const d = w.__detect;
    const { providerId, modelId, runId } = args || {};
    d.matchCalls.push({ providerId, modelId, runId });
    if (d.matchDelay) await sleep(d.matchDelay);
    if (d.matchFail) throw new Error("检测会话已过期，请重新开始检测。");
    const run = d.lastRun;
    if (!run) throw new Error("检测会话已过期，请重新开始检测。");
    const report = makeDetectReport({ providerId, modelId, scenario: "done" }, run.samples, run.state, 26400);
    const hid = `mdt_${runId}`;
    const rec = d.history.find((x: any) => x.id === hid);
    if (rec) { report.createdAt = rec.createdAt; rec.report = structuredClone(report); }
    return report;
  }
  if (cmd === "model_detect_history_list") {
    const d = w.__detect;
    d.historyListCalls += 1;
    if (d.historyListDelay) await sleep(d.historyListDelay);
    if (d.historyFailList) throw new Error("历史记录暂时不可用");
    const limit = Math.max(1, Math.min(20, Number(args?.limit ?? 20)));
    return d.history.slice().sort((a: any, b: any) => b.createdAt - a.createdAt).slice(0, limit).map((h: any) => ({
      id: h.id, providerId: h.report.providerId, providerName: h.report.providerName,
      modelId: h.report.modelId, modelDisplayName: h.report.modelDisplayName, state: h.report.state,
      topName: h.report.candidates?.[0]?.name || "", topProbability: h.report.candidates?.[0]?.probability ?? null,
      validSamples: h.report.validSamples, durationMs: h.report.durationMs, createdAt: h.createdAt,
    }));
  }
  if (cmd === "model_detect_history_get") {
    const d = w.__detect;
    d.historyGetCalls.push(args?.id ?? "");
    if (d.historyFailGet) throw new Error("检测记录内容无法读取");
    const h = d.history.find((x: any) => x.id === args?.id);
    if (!h) throw new Error("检测记录不存在或已被清理");
    return { id: h.id, createdAt: h.createdAt, report: structuredClone(h.report) };
  }
  /* ----- 模型管理 / 模型路由 ----- */
  if (cmd === "get_theme") return "light";
  if (cmd === "get_setting") return null;
  if (cmd === "provider_list") {
    if (w.__failProviderList) throw new Error("本地配置暂时不可用");
    return structuredClone(w.__mockProviders);
  }
  if (cmd === "model_candidates") return realCandidates();
  if (cmd === "model_routing_speeds") return speeds;
  if (cmd === "model_routing_list") { w.__routeCalls.push({ cmd }); return structuredClone(routeConfig); }
  if (cmd === "model_routing_save_auto") { routeConfig = { ...routeConfig, autoGroup: structuredClone(args.autoGroup) }; return structuredClone(routeConfig); }
  if (cmd === "model_routing_save") {
    const g = structuredClone(args.routeGroup);
    const idx = routeConfig.groups.findIndex((x: any) => x.id === g.id);
    if (idx >= 0) routeConfig.groups[idx] = g; else routeConfig.groups.push(g);
    return structuredClone(routeConfig);
  }
  if (cmd === "model_routing_delete") { routeConfig = { ...routeConfig, groups: routeConfig.groups.filter((x: any) => x.id !== args.id) }; return structuredClone(routeConfig); }
  return null;
};

const tab = new URLSearchParams(location.search).get("tab") || "probe";
createRoot(document.getElementById("root")!).render(
  <AppProvider>
    <ToastProvider>
      <SettingsCenter initialTab={tab} onOpenTab={() => {}} onClose={() => {}} />
    </ToastProvider>
  </AppProvider>,
);
