import type { Board } from './rankingApi';

export type Granularity = 'day' | 'week';
export type Metric = Board | 'requests' | 'latency';
const counts = ['total_tokens', 'input_tokens', 'output_tokens', 'cache_read_tokens', 'cache_write_tokens', 'reasoning_tokens',
  'request_count', 'success_count', 'ttft_samples', 'latency_samples'] as const;
type Counters = Record<typeof counts[number] | 'ttft_sum_ms' | 'latency_sum_ms', bigint>;
// 金额用美分，耗时总量用微秒。仅在计算比例、绘图和格式化时转为浮点数。
export type Totals = Counters & { cost: bigint | null };
type Bucket = Totals | null;
export interface Series {
  model: string;
  buckets: Bucket[];
  sum: Bucket;
  complete: Bucket;
  previous: Bucket;
}
export interface Insights {
  granularity: Granularity;
  starts: string[];
  final: boolean[];
  today: string;
  since: string;
  generated: string;
  total: Series;
  models: Series[];
}

function check(valid: unknown): asserts valid {
  if (!valid) throw new Error('Invalid ranking insights snapshot');
}
function record(value: unknown): asserts value is Record<string, unknown> {
  check(value !== null && typeof value === 'object' && !Array.isArray(value));
}
function isDate(value: unknown): value is string {
  return typeof value === 'string' && /^\d{4}-\d\d-\d\d$/.test(value) && Number.isFinite(Date.parse(value));
}
function decimal(value: unknown, digits = 0): bigint {
  check(typeof value === 'string' && /^\d+(\.\d+)?$/.test(value) && (value.split('.')[1]?.length ?? 0) === digits);
  return BigInt(value.replace('.', ''));
}
function readTotals(get: (field: keyof Totals) => unknown): Totals {
  const totals = {} as Totals;
  for (const key of counts) totals[key] = decimal(get(key));
  totals.ttft_sum_ms = decimal(get('ttft_sum_ms'), 3);
  totals.latency_sum_ms = decimal(get('latency_sum_ms'), 3);
  const cost = get('cost');
  totals.cost = cost === null ? null : decimal(cost, 2);
  return totals;
}

export function sumBuckets(buckets: Bucket[]): Bucket {
  let sum: Bucket = null;
  for (const bucket of buckets) {
    if (!bucket) continue;
    if (!sum) { sum = { ...bucket }; continue; }
    for (const key of counts) sum[key] += bucket[key];
    sum.ttft_sum_ms += bucket.ttft_sum_ms;
    sum.latency_sum_ms += bucket.latency_sum_ms;
    if (bucket.cost !== null) sum.cost = (sum.cost ?? 0n) + bucket.cost;
  }
  return sum;
}

export function parseInsights(raw: unknown, granularity: Granularity): Insights {
  record(raw);
  const { starts, final, partial, today, data_since, generated_at, models, series } = raw;
  check(raw.granularity === granularity && raw.top === 'all' && Array.isArray(series) && Array.isArray(models));
  check(isDate(today) && isDate(data_since) && typeof generated_at === 'string' && Number.isFinite(Date.parse(generated_at)));
  check(Array.isArray(starts) && starts.length === (granularity === 'day' ? 31 : 53) && starts.every(isDate));
  check(Array.isArray(final) && final.length === starts.length && final.every(v => typeof v === 'boolean'));
  check(Array.isArray(partial) && partial.length === starts.length && partial.every((v, i) => v === (i === starts.length - 1)));
  const step = granularity === 'day' ? 1 : 7;
  const last = Date.parse(starts[starts.length - 1]);
  check(last <= Date.parse(today) && Date.parse(today) < last + step * 86400000);
  check(starts.every((day, i) => Date.parse(day) === last - (starts.length - 1 - i) * step * 86400000));

  // 新版 current 包含今天，旧版只含完整日且没有 current_complete。
  // 两版都从 series 计算展示值和环比本期值，只从 models 按模型名读取 previous。
  const previous = new Map<string, Totals>();
  for (const summary of models) {
    record(summary);
    const prior = summary.previous;
    if (prior === null) continue;
    record(prior);
    check(typeof summary.model === 'string');
    previous.set(summary.model, readTotals(key => key === 'cost' ? null : prior[key]));
  }
  // 上游日快照固定为 30 个完整日 + 今天。概览与日趋势只展示含今天的 30 天，
  // 但环比仍需要被移出展示窗口的第一天；周快照不裁剪。
  const offset = granularity === 'day' ? 1 : 0;
  const readSeries = (columns: unknown, model: string): Series => {
    record(columns);
    const all = starts.map((_, i) => {
      const get = (key: keyof Totals) => {
        const column = columns[key];
        check(Array.isArray(column) && column.length === starts.length);
        return column[i];
      };
      if (get('total_tokens') === null) return null;
      return readTotals(get);
    });
    const buckets = all.slice(offset);
    const prior = previous.get(model) ?? null;
    return { model, buckets, sum: sumBuckets(buckets), complete: prior ? sumBuckets(all.slice(0, -1)) : null, previous: prior };
  };
  const seen = new Set<string>();
  const rows = series.map((item: unknown) => {
    record(item);
    check(typeof item.model === 'string' && item.model && !seen.has(item.model));
    seen.add(item.model);
    return readSeries(item, item.model);
  });
  return {
    granularity, starts: starts.slice(offset), final: final.slice(offset), today, since: data_since, generated: generated_at,
    total: readSeries(raw.total, ''),
    // 不展示仅在窗口外活跃的模型；零 Token 的失败请求仍算活跃。
    models: granularity === 'week' ? rows : rows.filter(({ sum }) => sum && (sum.request_count || sum.total_tokens)),
  };
}

export const additive = (metric: Metric) => metric === 'usage' || metric === 'cost' || metric === 'requests';
export const lowerBetter = (metric: Metric) => metric === 'ttft' || metric === 'latency';
function ratio(n: bigint, d: bigint) { return d ? Number(n) / Number(d) : null; }
export function valueOf(bucket: Bucket, metric: Metric): number | null {
  if (bucket === null) return null;
  switch (metric) {
    case 'usage': return Number(bucket.total_tokens);
    case 'requests': return Number(bucket.request_count);
    case 'cost': return bucket.cost === null ? null : Number(bucket.cost) / 100;
    case 'cache': return ratio(bucket.cache_read_tokens * 100n, bucket.input_tokens);
    case 'success': return ratio(bucket.success_count * 100n, bucket.request_count);
    case 'ttft': return ratio(bucket.ttft_sum_ms, bucket.ttft_samples * 1000n);
    case 'latency': return ratio(bucket.latency_sum_ms, bucket.latency_samples * 1000n);
  }
}

export function sortedModels(data: Insights, board: Board) {
  return [...data.models].sort((a, b) => {
    const x = valueOf(a.sum, board), y = valueOf(b.sum, board);
    if (x === null || y === null) return Number(x === null) - Number(y === null);
    if (board === 'usage' || board === 'cost') {
      const field = board === 'usage' ? 'total_tokens' : 'cost';
      return Number(a.sum![field]! < b.sum![field]!) - Number(a.sum![field]! > b.sum![field]!);
    }
    return lowerBetter(board) ? x - y : y - x;
  });
}

export function formatInsight(value: number | null, metric: Metric): string {
  if (value === null) return '—';
  if (lowerBetter(metric)) return value >= 1000 ? `${(value / 1000).toFixed(2)} s` : `${Math.round(value)} ms`;
  if (!additive(metric)) return `${value.toFixed(2)}%`;
  const power = value >= 1e12 ? 4 : value >= 1e9 ? 3 : value >= 1e6 ? 2 : value >= 1e3 ? 1 : 0;
  const amount = (value / 1000 ** power).toFixed(power || metric === 'cost' ? 2 : 0);
  return `${metric === 'cost' ? '$' : ''}${amount}${['', 'K', 'M', 'B', 'T'][power]}`;
}

export function dateRange(start: string, end: string) {
  const offset = start.slice(0, 4) === end.slice(0, 4) ? 5 : 2;
  const short = (date: string) => date.slice(offset).replaceAll('-', '/');
  return `${short(start)}${start === end ? '' : `–${short(end)}`} UTC`;
}
export function inclusiveEnd(end: string) {
  return isDate(end) ? new Date(Date.parse(end) - 86400000).toISOString().slice(0, 10) : end;
}
