import { resolveModelBrand, type Brand } from '@/lib/brands';

/** 七个彩色加末位的灰色；颜色取自 Keeper Logo 的六张卡片，另加紫色。 */
export const PALETTE = ['#2563eb', '#06b6d4', '#10b981', '#fbbf24', '#fb5a5a', '#db2777', '#8b5cf6', '#94a3b8'] as const;
export const OTHER_COLOR = 7;
/** 堆叠时从下到上的颜色次序。 */
export const STACK_ORDER = [0, 1, 7, 2, 3, 5, 6, 4] as const;

// 单列的模型从前往后取色，按品牌归在一起的从后往前取，两边不会撞色。
const COLOR_ORDER = [0, 1, 2, 4, 6, 5, 3];
const MIN_FAMILY_SHARE = 0.02;

export interface ReviewModel {
  name: string;
  tokens: number;
  cost: number;
  firstDay: string;
  brand?: Brand;
  color: number;
}

const EFFORT_SUFFIX = /-(minimal|low|medium|high|xhigh|max)$/;
const WORDS: Record<string, string> = { gpt: 'GPT', glm: 'GLM', deepseek: 'DeepSeek', minimax: 'MiniMax', mimo: 'MiMo', chatgpt: 'ChatGPT' };

/** 同一模型的不同推理档位、不同写法算一个。 */
export const modelKey = (id: string) => id.toLowerCase().replace(EFFORT_SUFFIX, '').replace(/(\d)\.(\d)/g, '$1-$2');

const MAX_LABEL = 28;

/** gpt-6.3-astra-high → GPT-6.3 Astra；带渠道前缀的只留最后一段，太长的截断。 */
export function modelLabel(id: string): string {
  const parts = id.slice(id.lastIndexOf('/') + 1).replace(EFFORT_SUFFIX, '').replace(/(\d)-(\d{1,2})(?=-|$)/g, '$1.$2').split('-').filter(Boolean);
  const words = parts.map((part) => WORDS[part.toLowerCase()] ?? part.charAt(0).toUpperCase() + part.slice(1));
  const label = words[0] === 'GPT' && words.length > 1 ? [`GPT-${words[1]}`, ...words.slice(2)].join(' ') : words.join(' ') || id;
  return label.length > MAX_LABEL ? `${label.slice(0, MAX_LABEL - 1)}…` : label;
}

export const brandOfModel = (id: string) => resolveModelBrand(id);

/**
 * 给模型分配颜色：每个主要品牌一种，名额有余时把用得最多的模型逐个单列。
 * weights 是各模型的用量重心（时间），让单列的颜色大致按出现先后排列。
 */
export function assignColors(models: ReadonlyArray<Pick<ReviewModel, 'tokens' | 'brand'>>, weights: readonly number[]): number[] {
  const colors = models.map(() => OTHER_COLOR);
  const total = models.reduce((sum, model) => sum + model.tokens, 0);
  const families = new Map<string, number[]>();
  models.forEach(({ brand }, index) => {
    if (brand) families.set(brand.logo.id, [...families.get(brand.logo.id) ?? [], index]);
  });
  const tokensOf = (members: number[]) => members.reduce((sum, index) => sum + models[index].tokens, 0);
  let groups = [...families.values()]
    .filter((members) => tokensOf(members) >= total * MIN_FAMILY_SHARE)
    .sort((left, right) => tokensOf(right) - tokensOf(left))
    .slice(0, 5)
    .map((members) => members.sort((left, right) => models[right].tokens - models[left].tokens));
  const singles: number[] = [];
  while (groups.length + singles.length < COLOR_ORDER.length) {
    const largest = groups.filter((members) => members.length > 1).sort((left, right) => models[right[0]].tokens - models[left[0]].tokens)[0];
    if (!largest) break;
    singles.push(largest.shift()!);
  }
  singles.push(...groups.filter((members) => members.length === 1).flat());
  groups = groups.filter((members) => members.length > 1);
  singles.sort((left, right) => weights[left] - weights[right]).forEach((index, order) => { colors[index] = COLOR_ORDER[order]; });
  groups.forEach((members, order) => members.forEach((index) => { colors[index] = COLOR_ORDER[COLOR_ORDER.length - 1 - order]; }));
  return colors;
}
