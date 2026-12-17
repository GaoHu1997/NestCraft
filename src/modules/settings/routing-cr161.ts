import type { ModelDifficultyTier, ModelRouteClassifier, ModelRouteConditionRule, ModelRouteGroup, ModelRouteMember, ModelRouteTierPool, ModelRoutingStrategy } from '@/api';

export type RouteDraft = ModelRouteGroup & Required<Pick<ModelRouteGroup, 'description' | 'mode' | 'tiers' | 'fallbackPolicy' | 'classifier' | 'rules'>>;
export const TIERS: ModelDifficultyTier[] = ['low', 'medium', 'high'];
export const TIER_META = {
  low: { label: '低难度', short: '低 · 轻快', hint: '问答、翻译、格式整理、轻量补全' },
  medium: { label: '中难度', short: '中 · 均衡', hint: '常规编码、单模块改造、脚本与单测' },
  high: { label: '高难度', short: '高 · 深度', hint: '架构设计、疑难排障、多文件重构与推理' },
};
export const STRATEGIES: { id: ModelRoutingStrategy; label: string; short: string; desc: string }[] = [
  { id: 'order', label: '顺序优先', short: '顺序', desc: '每次从首位可用模型开始，失败后按序顺延。' },
  { id: 'rotate', label: '轮流均衡', short: '轮流', desc: '按请求轮转起点，均衡分摊并发与配额。' },
  { id: 'speed', label: '流速优先', short: '流速', desc: '按近期成功输出 token/s 择优；未知流速自然采样。' },
  { id: 'weight', label: '权重分流', short: '权重', desc: '按成员权重（1～100）平滑加权轮询分发请求。' },
];
export const PRESETS = [
  { id: 'eco' as const, label: '省流优先', desc: '尽量走低/中档轻量模型，仅明显高难才升旗舰', low: .24, high: .62, confidence: .65 },
  { id: 'balanced' as const, label: '均衡默认', desc: '日常研发推荐，简单问答走低档、排障重构升旗舰', low: .15, high: .48, confidence: .7 },
  { id: 'quality' as const, label: '质量优先', desc: '更积极使用高档模型，优先保障复杂任务一次通过', low: .06, high: .34, confidence: .75 },
];
export const RULE_TYPES = [
  { id: 'token_gte' as const, label: '估算长度 ≥', kind: 'number', initial: 64000 },
  { id: 'has_image' as const, label: '包含图片附件', kind: 'none' },
  { id: 'has_tools' as const, label: '包含工具调用', kind: 'none' },
  { id: 'tool_errors_gte' as const, label: '工具连续失败 ≥', kind: 'number', initial: 2 },
  { id: 'keyword_any' as const, label: '文本包含关键词', kind: 'text', hint: '重构,架构,根因,死锁' },
  { id: 'regex' as const, label: '文本匹配正则', kind: 'text', hint: '(?i)(migration|schema|concurrency)' },
];
export const identity = (m: { providerId: string; modelId: string }) => JSON.stringify([m.providerId, m.modelId]);
const members = (items?: ModelRouteMember[]) => (items || []).map(m => ({ ...m, weight: m.weight ?? 100 }));
export function normalizeRoute(group: ModelRouteGroup): RouteDraft {
  const pool = (tier: ModelDifficultyTier): ModelRouteTierPool => ({ strategy: tier === 'low' ? 'speed' : 'order', defaultEffort: tier === 'medium' ? 'medium' : tier, ...group.tiers?.[tier], members: members(group.tiers?.[tier]?.members) });
  const classifier: ModelRouteClassifier = {
    preset: 'balanced', lowToMedium: .15, mediumToHigh: .48, confidenceThreshold: .7,
    ambiguousDefaultTier: 'medium', holdTurnsAfterEscalate: 2, ...group.classifier,
    llmJudge: { enabled: false, onlyWhenAmbiguous: true, providerId: '', modelId: '', timeoutMs: 1500, ...group.classifier?.llmJudge },
  };
  return { ...group, mode: group.mode || 'flat', description: group.description || '', members: members(group.members),
    tiers: { low: pool('low'), medium: pool('medium'), high: pool('high') }, classifier,
    fallbackPolicy: { escalateOnExhausted: true, allowDowngrade: false, ...group.fallbackPolicy, fallbackMembers: members(group.fallbackPolicy?.fallbackMembers) },
    rules: (group.rules || []).map(r => ({ ...r, when: { ...r.when }, action: { ...r.action } })),
  };
}
export const newRule = (): ModelRouteConditionRule => ({ id: `rule-${crypto.randomUUID()}`, name: '新建条件规则', enabled: true, when: { type: 'keyword_any', value: '' }, action: { kind: 'set_tier', tier: 'high' } });
export function newRoute(): RouteDraft {
  return normalizeRoute({ id: `route-${crypto.randomUUID()}`, name: '', enabled: true, mode: 'tiered', strategy: 'order', members: [], rules: [{ ...newRule(), name: '超长上下文升至高档', when: { type: 'token_gte', threshold: 64000 } }] });
}
export function allMembers(g: RouteDraft): ModelRouteMember[] {
  const list = g.mode === 'flat' ? g.members : [...TIERS.flatMap(t => g.tiers[t].members), ...g.fallbackPolicy.fallbackMembers];
  return [...new Map(list.map(m => [identity(m), m])).values()];
}
export function validateDraft(d: RouteDraft, groups: RouteDraft[]): string {
  if (!d.name.trim()) return '请填写路由组名称。';
  if (groups.some(g => g.id !== d.id && g.name.trim().toLowerCase() === d.name.trim().toLowerCase())) return '路由组名称不能与已有路由组重复。';
  if (d.mode === 'flat' && !d.members.length) return '基础负载模式至少需要添加 1 个模型。';
  if (d.mode === 'tiered' && !TIERS.some(t => d.tiers[t].members.length)) return '难度分层模式的高/中/低三档合计至少需要添加 1 个模型。';
  if (allMembers(d).some(m => !Number.isInteger(m.weight) || m.weight! < 1 || m.weight! > 100)) return '成员权重须为 1～100 的整数。';
  if (d.classifier.preset === 'custom' && d.classifier.lowToMedium >= d.classifier.mediumToHigh) return '自定义阈值无效：低→中分界必须小于中→高分界。';
  if (d.classifier.llmJudge.enabled && (!d.classifier.llmJudge.providerId || !d.classifier.llmJudge.modelId)) return '已开启小模型裁判，请选择一个可用的文本模型。';
  return ''; // Rust owns regex syntax validation (including (?i)); no JavaScript regex dialect guess.
}
