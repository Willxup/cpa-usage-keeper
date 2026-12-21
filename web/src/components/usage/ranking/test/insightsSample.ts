import type { Granularity } from '../insights';

export function insightsSample(granularity: Granularity) {
  const week = granularity === 'week';
  const starts = Array.from({ length: week ? 53 : 31 }, (_, i) => new Date(
    Date.parse(week ? '2025-12-08' : '2026-11-12') + (week ? 7 : 1) * i * 86400000,
  ).toISOString().slice(0, 10));
  function columns(recent: number, live: number, priced: boolean) {
    const pair = (x: string, y: string) => [...starts.slice(0, -2).map((_, i) => i === 0 ? null : '0'), x, y];
    const tokens = pair(String(recent), String(live));
    const ms = (x: string, y: string) => pair(x, y).map(v => v === '0' ? '0.000' : v);
    return {
      total_tokens: tokens, input_tokens: [...tokens], output_tokens: pair('0', '0'),
      cache_read_tokens: pair(recent ? '70' : '0', String(live)), cache_write_tokens: pair('0', '0'), reasoning_tokens: pair('0', '0'),
      request_count: pair(recent ? '9' : '0', '1'), success_count: pair(recent ? '9' : '0', '0'),
      ttft_sum_ms: ms(recent ? '300.100' : '0.000', '300.000'), ttft_samples: pair(recent ? '3' : '0', '1'),
      latency_sum_ms: ms(recent ? '900.000' : '0.000', '605.000'), latency_samples: pair(recent ? '4' : '0', '1'),
      cost: priced ? pair('0.10', '0.20').map(v => v === '0' ? '0.00' : v) : starts.map(() => null),
    };
  }
  const alpha = columns(90, 10, true);
  const previous = Object.fromEntries(Object.entries(alpha).filter(([key]) => key !== 'cost').map(([k, v]) => [k, v[v.length - 1]]));
  return {
    today: '2026-12-12', generated_at: '2026-12-12T14:00:00Z', data_since: starts[1], granularity, starts, top: 'all',
    partial: starts.map((_, i) => i === starts.length - 1), final: starts.map((_, i) => i < starts.length - 2),
    total: columns(90, 210, true), series: [{ model: 'alpha', ...alpha }, { model: 'today-only', ...columns(0, 200, false) }],
    models: [{ model: 'alpha', previous: week ? null : previous }],
  };
}
