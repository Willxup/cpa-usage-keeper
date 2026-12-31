import { resolveSessionClientBrand, type Brand } from '@/lib/brands';
import type { ReviewHighlights, ReviewSummary } from './api';
import { assignColors, brandOfModel, modelKey, modelLabel, OTHER_COLOR, type ReviewModel } from './models';

const DAY_MS = 86_400_000;
const PARTIAL_AFTER_DAYS = 14;

export const daysBetween = (from: string, to: string) => Math.round((Date.parse(to) - Date.parse(from)) / DAY_MS);
export const addDays = (date: string, days: number) => new Date(Date.parse(date) + days * DAY_MS).toISOString().slice(0, 10);

export interface ReviewClient {
  name: string;
  brand?: Brand;
  requests: number;
  share: number;
}

export interface ReviewCoin {
  name: string;
  brand?: Brand;
  color: number;
  cost: number;
}

/** 播放器使用的全年数据；缺失的部分为 null，对应画面不出现。 */
export interface Review {
  year: number;
  from: string;
  to: string;
  /** from 到 to 的天数，所有按天的图都以它为长度。 */
  days: number;
  firstUsed: string;
  /** 从最早一次请求算起的天数。 */
  usedDays: number;
  activeDays: number;
  streakDays: number;
  requests: number;
  tokens: number;
  inputTokens: number;
  outputTokens: number;
  cacheHit: number;
  cacheSaving: number;
  cost: number;
  unpricedRequests: number;
  /** 按用量从多到少；同一模型的不同档位已合并。 */
  models: ReviewModel[];
  /** 距 from 的小时数、models 下标、Token，按时间排列。 */
  activity: Array<[hour: number, model: number, tokens: number]>;
  dailyTokens: number[];
  /** 仅有日汇总的日期下标。当天的 activity 用日首作标记，不代表零点。 */
  dailyOnly: ReadonlySet<number>;
  hourlyRequests: number[];
  peakHour: number;
  weekendShare: number;
  topEffortShare: number;
  months: Array<{ month: string; start: number; cost: number; top: number }>;
  /** 连续几个月都用得最多的模型。 */
  reigns: Array<{ model: number; start: number; end: number }>;
  coins: ReviewCoin[];
  quota: { emptyCycles: number; fastestMinutes: number | null } | null;
  /** 原始请求只保留了后半段时的起点；覆盖完整时为空。 */
  partialSince: string | null;
  concurrency: { peak: number; at: string } | null;
  longest: { seconds: number; at: string; model: string; outputTokens: number } | null;
  session: { requests: number; daily: number[] } | null;
  clients: { since: string; items: ReviewClient[] } | null;
}

export const sum = (values: readonly number[]) => values.reduce((total, value) => total + value, 0);
export const indexOfMax = (values: ArrayLike<number>) => Array.from(values).reduce((best, value, index, all) => (value > all[best] ? index : best), 0);

export function buildReview(summary: ReviewSummary, highlights: ReviewHighlights | null): Review {
  const { totals, from, days } = summary;
  const { cells, dailyOnly, hourlyRequests } = resolveHours(summary, highlights?.local_hours);
  const { models, activity } = mergeModels(summary, cells);
  const dailyTokens = Array<number>(days).fill(0);
  activity.forEach(([hour, , tokens]) => { dailyTokens[Math.floor(hour / 24)] += tokens; });
  const months = summary.months.map(({ month, cost_usd: cost }) => ({ month, cost, start: Math.max(0, daysBetween(from, `${month}-01`)), top: -1 }));
  months.forEach((month, index) => {
    const end = months[index + 1]?.start ?? days;
    const used = models.map(() => 0);
    activity.forEach(([hour, model, tokens]) => { if (hour >= month.start * 24 && hour < end * 24) used[model] += tokens; });
    if (sum(used) > 0) month.top = indexOfMax(used);
  });
  const reigns: Review['reigns'] = [];
  months.forEach(({ top, start }, index) => {
    const end = months[index + 1]?.start ?? days;
    const last = reigns.at(-1);
    if (top < 0) return;
    if (last?.model === top) last.end = end;
    else reigns.push({ model: top, start, end });
  });
  return {
    year: summary.year, from, to: summary.to, days,
    firstUsed: summary.first_used, usedDays: daysBetween(summary.first_used, summary.to) + 1,
    activeDays: summary.active_days, streakDays: summary.streak_days,
    requests: totals.requests, tokens: totals.total_tokens, inputTokens: totals.input_tokens, outputTokens: totals.output_tokens,
    cacheHit: totals.input_tokens > 0 ? totals.cache_read_tokens / totals.input_tokens : 0, cacheSaving: summary.cache_saving_usd,
    cost: totals.cost_usd ?? 0, unpricedRequests: totals.unpriced_requests,
    models, activity, dailyTokens, dailyOnly,
    hourlyRequests, peakHour: indexOfMax(hourlyRequests),
    weekendShare: summary.weekend_requests / Math.max(1, totals.requests),
    topEffortShare: summary.top_effort_tokens / Math.max(1, totals.total_tokens),
    months, reigns, coins: buildCoins(models),
    quota: summary.quota && { emptyCycles: summary.quota.empty_cycles, fastestMinutes: summary.quota.fastest_empty_minutes },
    ...buildHighlights(highlights, from),
  };
}

/** 明细可能已清理，或比实时汇总早。逐日核对各模型，整天对得上才展开到小时。 */
function resolveHours(summary: ReviewSummary, local: ReviewHighlights['local_hours']) {
  const dailyOnly = new Set<number>();
  const { activity, hourly_requests: hourly } = summary;
  if (hourly) return { cells: activity, dailyOnly, hourlyRequests: hourly };
  if (!local) {
    activity.forEach(([start]) => dailyOnly.add(start / 24));
    return { cells: activity, dailyOnly, hourlyRequests: [] };
  }

  const base = daysBetween(`${summary.year}-01-01`, summary.from) * 24;
  const detailed = activity.map(([start, model, tokens]) => {
    const hours = local.tokens[summary.models[model].id];
    const cells: ReviewSummary['activity'] = [];
    let counted = 0;
    if (hours) {
      for (let i = 0; i < 24; i++) {
        const value = hours[base + start + i];
        if (!value) continue;
        counted += value;
        cells.push([start + i, model, value]);
      }
    }
    if (counted !== tokens) dailyOnly.add(start / 24);
    return cells;
  });
  const cells = activity.flatMap((cell, index) => dailyOnly.has(cell[0] / 24) ? [cell] : detailed[index]);
  cells.sort((a, b) => a[0] - b[0] || a[1] - b[1]);
  // 明细当天只扫描一次，之后的新请求只会落在最后一天；更早的日子有缺口才不给全年的钟点分布。
  const scanned = [...dailyOnly].every((day) => day === summary.days - 1);
  return { cells, dailyOnly, hourlyRequests: scanned ? local.requests : [] };
}

function mergeModels({ models: rows, activity: original }: ReviewSummary, cells: ReviewSummary['activity']): Pick<Review, 'models' | 'activity'> {
  const merged = new Map<string, ReviewModel>();
  const keys = rows.map(({ id, total_tokens: tokens, cost_usd: cost, first_day: firstDay }) => {
    const key = modelKey(id);
    const model = merged.get(key);
    if (!model) merged.set(key, { name: modelLabel(id), tokens, cost, firstDay, brand: brandOfModel(id), color: OTHER_COLOR });
    else {
      model.tokens += tokens;
      model.cost += cost;
      if (firstDay < model.firstDay) model.firstDay = firstDay;
    }
    return key;
  });
  const order = [...merged.entries()].sort(([, left], [, right]) => right.tokens - left.tokens);
  const position = new Map(order.map(([key], index) => [key, index]));
  const models = order.map(([, model]) => model);
  const indices = keys.map((key) => position.get(key)!);
  const activity = cells.map(([hour, model, tokens]): [number, number, number] => [hour, indices[model], tokens]);
  // 始终按汇总分配颜色，避免补齐小时后模型换色。
  const weight = models.map(() => 0);
  original.forEach(([hour, model, tokens]) => { weight[indices[model]] += hour * tokens; });
  const colors = assignColors(models, weight.map((value, index) => value / Math.max(1, models[index].tokens)));
  models.forEach((model, index) => { model.color = colors[index]; });
  return { models, activity };
}

/** 费用最高的几个模型各占一枚硬币，零头合成一枚；没有名字的那枚由文案补上。 */
function buildCoins(models: readonly ReviewModel[]): ReviewCoin[] {
  const priced = models.filter(({ cost }) => cost > 0).sort((left, right) => right.cost - left.cost);
  const small = priced.findIndex(({ cost }) => cost < sum(priced.map((model) => model.cost)) * 0.012);
  const shown = priced.slice(0, Math.min(9, small < 0 ? 9 : Math.max(1, small)));
  const rest = sum(priced.slice(shown.length).map(({ cost }) => cost));
  const coins = shown.map(({ name, brand, color, cost }): ReviewCoin => ({ name, brand, color, cost }));
  return rest > 0 ? [...coins, { name: '', color: OTHER_COLOR, cost: rest }] : coins;
}

function buildHighlights(highlights: ReviewHighlights | null, from: string): Pick<Review, 'partialSince' | 'concurrency' | 'longest' | 'session' | 'clients'> {
  if (!highlights) return { partialSince: null, concurrency: null, longest: null, session: null, clients: null };
  const { since, concurrency, longest, session, clients } = highlights;
  return {
    partialSince: since && daysBetween(from, since) >= PARTIAL_AFTER_DAYS ? since : null,
    concurrency: concurrency && { peak: concurrency.peak, at: concurrency.peak_at },
    longest: longest && { seconds: longest.seconds, at: longest.at, model: modelLabel(longest.model), outputTokens: longest.output_tokens },
    session: session && { requests: session.requests, daily: session.daily_requests },
    clients: clients && buildClients(clients),
  };
}

/** 同一品牌的桌面版和命令行版合并；识别不出和太少的只计入总数。 */
function buildClients({ since, items }: NonNullable<ReviewHighlights['clients']>): NonNullable<Review['clients']> {
  const total = sum(items.map(({ requests }) => requests));
  const merged = new Map<string, ReviewClient>();
  items.forEach(({ id, requests }) => {
    const brand = resolveSessionClientBrand(id === 'codex-cli' ? 'codex' : id);
    if (!brand || requests < Math.min(200, total * 0.002)) return;
    const client = merged.get(brand.id) ?? { name: brand.name, brand, requests: 0, share: 0 };
    client.requests += requests;
    client.share = client.requests / total;
    merged.set(brand.id, client);
  });
  return { since, items: [...merged.values()].sort((left, right) => right.requests - left.requests).slice(0, 6) };
}
