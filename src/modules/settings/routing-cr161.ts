import type { AutoRouteGroup, ModelDifficultyTier, ModelRouteGroup, ModelRouteMember, ModelRoutingStrategy } from '@/api';

export const AUTO_GROUP_ID = 'route-auto';
export const AUTO_GROUP_NAME = 'Auto';

export type CustomRouteDraft = ModelRouteGroup & { description: string };

export const TIERS: ModelDifficultyTier[] = ['low', 'medium', 'high'];

export const TIER_META: Record<ModelDifficultyTier, { label: string; hint: string }> = {
  low: { label: '低难度', hint: '简单问答 / 翻译 / 摘要' },
  medium: { label: '中难度', hint: '常规编码 / 修改 / 写测试' },
  high: { label: '高难度', hint: '复杂推理 / 架构设计 / 排障' },
};

export const STRATEGIES: { id: ModelRoutingStrategy; label: string; desc: string }[] = [
  { id: 'order', label: '顺序优先', desc: '按列表顺序优先使用第 1 个模型，失败后依次切换下一个。' },
  { id: 'speed', label: '流速优先', desc: '优先选用近期实测输出最快的模型，失败后按速度次序切换。' },
  { id: 'rotate', label: '轮流均衡', desc: '在组内模型间轮流作为首选，失败后依次尝试其余模型。' },
  { id: 'weight', label: '权重分流', desc: '按各模型权重（1～100）分配首选比例，失败后依次换下一个。' },
];

export const identity = (m: { providerId: string; modelId: string }) => JSON.stringify([m.providerId, m.modelId]);

const normalizeMembers = (items?: ModelRouteMember[]): ModelRouteMember[] =>
  (items || []).map(m => ({
    providerId: m.providerId,
    modelId: m.modelId,
    weight: m.weight ?? 100,
  }));

export function normalizeAutoGroup(group?: Partial<AutoRouteGroup>): AutoRouteGroup {
  return {
    id: AUTO_GROUP_ID,
    name: AUTO_GROUP_NAME,
    enabled: group?.enabled ?? true,
    escalateOnExhausted: group?.escalateOnExhausted ?? true,
    tiers: {
      low: normalizeMembers(group?.tiers?.low),
      medium: normalizeMembers(group?.tiers?.medium),
      high: normalizeMembers(group?.tiers?.high),
    },
  };
}

export function normalizeCustomGroup(group: ModelRouteGroup): CustomRouteDraft {
  return {
    id: group.id,
    name: group.name,
    description: group.description || '',
    enabled: group.enabled,
    strategy: STRATEGIES.some(s => s.id === group.strategy) ? group.strategy : 'order',
    members: normalizeMembers(group.members),
  };
}

export function newCustomGroup(): CustomRouteDraft {
  return {
    id: `route-${crypto.randomUUID()}`,
    name: '',
    description: '',
    enabled: true,
    strategy: 'order',
    members: [],
  };
}

export function autoAllMembers(auto: AutoRouteGroup): ModelRouteMember[] {
  const list = [...auto.tiers.low, ...auto.tiers.medium, ...auto.tiers.high];
  return [...new Map(list.map(m => [identity(m), m])).values()];
}

export function validateCustomDraft(draft: CustomRouteDraft, groups: CustomRouteDraft[]): string {
  const name = draft.name.trim();
  if (!name) return '请填写路由组名称。';
  if (name.toLowerCase() === AUTO_GROUP_NAME.toLowerCase()) {
    return '「Auto」为系统保留默认分组名称，请使用其他名称。';
  }
  if (groups.some(g => g.id !== draft.id && g.name.trim().toLowerCase() === name.toLowerCase())) {
    return '路由组名称不能与已有自定义分组重复。';
  }
  if (!draft.members.length) return '请至少添加一个已配置的模型。';
  if (
    draft.strategy === 'weight' &&
    draft.members.some(m => !Number.isInteger(Number(m.weight)) || Number(m.weight) < 1 || Number(m.weight) > 100)
  ) {
    return '权重分流模式下，每个模型的权重须为 1～100 的整数。';
  }
  return '';
}

export function strategyLabel(id: ModelRoutingStrategy): string {
  return STRATEGIES.find(s => s.id === id)?.label || id;
}
