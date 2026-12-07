import type { ChatEvent } from "@/api";

type Step = { started: number; ended?: number; modelMs?: number };
/** BUG-041：只接纳宿主事件，按用户轮、生成步和工具身份分别去重。 */
export class LiveSessionStats {
  readonly turns = new Map<string, { accepted?: string; baseline: number; started: number; ended?: number; first?: number; steps: Map<string, Step>; tools: Map<string, Step> }>();
  begin(key: string, now = Date.now(), baseline = 0) {
    if (!this.turns.has(key)) this.turns.set(key, { baseline: Math.max(baseline, this.project(now).rounds), started: now, steps: new Map(), tools: new Map() });
  }
  event(key: string, event: ChatEvent, now = Date.now()) {
    const turn = this.turns.get(key);
    if (!turn || turn.ended != null) return;
    if (event.type === "turnAccepted" && !turn.accepted) turn.accepted = event.userMessageId;
    if (event.type === "generationStep") {
      const step = turn.steps.get(event.id);
      if (event.phase === "start" && !step) turn.steps.set(event.id, { started: now });
      if (event.phase === "end" && step && step.ended == null) {
        step.ended = now;
        if (event.modelMs != null && Number.isFinite(event.modelMs) && event.modelMs >= 0) step.modelMs = event.modelMs;
      }
    }
    if ((event.type === "delta" || event.type === "thinking") && event.delta && turn.first == null) turn.first = now;
    if (event.type === "toolUse" && !turn.tools.has(event.toolId)) turn.tools.set(event.toolId, { started: now });
    if (event.type === "toolResult") {
      const tool = turn.tools.get(event.toolId);
      if (tool && tool.ended == null) tool.ended = now;
    }
  }
  finish(key: string, now = Date.now()) {
    const turn = this.turns.get(key);
    if (!turn || turn.ended != null) return;
    turn.ended = now;
  }
  project(now = Date.now()) {
    const turns = [...this.turns.values()].filter(turn => turn.accepted);
    const latest = turns[turns.length - 1];
    const steps = turns.flatMap(turn => [...turn.steps.values()].map(step => ({ ...step, limit: turn.ended ?? now })));
    // 工具并发使用区间并集，结束缺失的终态调用不编造完成用时。
    const intervals = turns.flatMap(turn => [...turn.tools.values()].flatMap(tool => tool.ended != null || turn.ended == null
      ? [[tool.started, tool.ended ?? now] as const] : [])).sort((a, b) => a[0] - b[0]);
    let toolMs = 0, end = 0;
    for (const [a, b] of intervals) { toolMs += Math.max(0, b - Math.max(a, end)); end = Math.max(end, b); }
    return {
      rounds: Math.max(0, ...turns.map(turn => turn.baseline + 1)),
      steps: steps.length ? steps.filter(step => step.ended != null).length : null,
      activeSteps: latest && latest.ended == null ? [...latest.steps.values()].filter(step => step.ended == null).length : 0,
      modelMs: steps.length ? steps.reduce((sum, step) => sum + (step.modelMs ?? Math.max(0, (step.ended ?? step.limit) - step.started)), 0) : null,
      toolMs: intervals.length ? toolMs : null,
      ttftMs: latest?.first != null ? Math.max(0, latest.first - latest.started) : null,
      active: !!latest && latest.ended == null,
      scope: turns.length > 1 ? "仅已记录部分" : "本轮可观测",
    };
  }
}

const sessions = new Map<string, LiveSessionStats>();
export function liveStatsFor(sessionId: string) {
  let stats = sessions.get(sessionId);
  if (!stats) { stats = new LiveSessionStats(); sessions.set(sessionId, stats); }
  return stats;
}
export function dropLiveStats(sessionId: string) { sessions.delete(sessionId); }
