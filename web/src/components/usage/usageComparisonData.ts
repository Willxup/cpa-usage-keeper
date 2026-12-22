import type { UsageComparisonItem } from '@/lib/types';

export interface ComparisonRow extends Pick<UsageComparisonItem, 'key' | 'label' | 'source_type' | 'requests' | 'failures' | 'total_tokens' | 'cost' | 'token_series'> {
  share: number | null;
  other?: boolean;
}

const COMPARISON_TOP_LIMIT = 5;

export function buildComparisonView(items: UsageComparisonItem[], othersLabel: string) {
  const ranked = [...items].sort((a, b) => b.total_tokens - a.total_tokens || a.key.localeCompare(b.key));
  const total = ranked.reduce((sum, item) => sum + item.total_tokens, 0);
  const share = (tokens: number) => total > 0 ? tokens / total * 100 : null;
  const rows: ComparisonRow[] = ranked.slice(0, COMPARISON_TOP_LIMIT).map(item => ({
    ...item, share: share(item.total_tokens),
  }));

  // 区间前五名以外的项目逐桶合并，任一项缺价时合计费用也未知。
  const tail = ranked.slice(COMPARISON_TOP_LIMIT);
  if (tail.length) {
    const tokenSeries: number[] = [];
    const other: ComparisonRow = {
      key: '__comparison_others__', label: othersLabel, other: true, share: null,
      requests: 0, failures: 0, total_tokens: 0, cost: 0, token_series: tokenSeries,
    };
    for (const item of tail) {
      other.requests += item.requests;
      other.failures += item.failures;
      other.total_tokens += item.total_tokens;
      item.token_series?.forEach((value, index) => { tokenSeries[index] = (tokenSeries[index] ?? 0) + value; });
      other.cost = other.cost === null || item.cost === null ? null : other.cost + item.cost;
    }
    other.share = share(other.total_tokens);
    rows.push(other);
  }
  return { rows, total };
}

// 日桶是项目本地日期，不进行 UTC 转换；小时桶使用响应时区，Local 则保留 API 的本地钟面。
export function formatComparisonBucket(bucket: string, granularity: 'hourly' | 'daily', timezone: string | undefined, locale: string, full = false): string {
  const literal = bucket.match(/^(\d{4}-\d{2}-\d{2})(?:T(\d{2}:\d{2}))?/);
  if (!literal) return bucket;
  const fallback = granularity === 'hourly' && !full ? literal[2] ?? bucket : `${literal[1]} ${granularity === 'hourly' ? literal[2] ?? '' : ''}`.trim();
  const date = new Date(granularity === 'daily' ? `${literal[1]}T12:00:00Z` : bucket);
  try {
    if (granularity === 'hourly' && (!timezone || timezone === 'Local')) return fallback;
    return new Intl.DateTimeFormat(locale, {
      timeZone: granularity === 'daily' ? 'UTC' : timezone,
      ...(full ? {year: 'numeric' as const} : {}),
      ...(granularity === 'daily' || full ? {month: 'short' as const, day: 'numeric' as const} : {}),
      ...(granularity === 'hourly' ? {hour: '2-digit' as const, minute: '2-digit' as const, hourCycle: 'h23' as const} : {}),
    }).format(date);
  } catch {
    return fallback;
  }
}
