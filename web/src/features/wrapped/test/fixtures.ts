import type { ReviewHighlights, ReviewSummary } from '../api';

/** 两个月、三个品牌的小样本；覆盖默认值即可得到其他用户。 */
export function summary(overrides: Partial<ReviewSummary> = {}): ReviewSummary {
  const hourly = Array<number>(24).fill(1);
  hourly[18] = 40;
  return {
    year: 2026, first_used: '2026-04-20', from: '2026-05-01', to: '2026-06-30', days: 61, active_days: 40, streak_days: 12,
    totals: { requests: 63, total_tokens: 1000, input_tokens: 900, output_tokens: 100, cache_read_tokens: 450, cost_usd: 12, unpriced_requests: 0 },
    models: [
      { id: 'gpt-5.6-sol', total_tokens: 400, cost_usd: 6, first_day: '2026-05-01' },
      { id: 'gpt-6.3-astra-high', total_tokens: 200, cost_usd: 3, first_day: '2026-06-10' },
      { id: 'claude-opus-5-6', total_tokens: 200, cost_usd: 2, first_day: '2026-06-01' },
      { id: 'gpt-6.3-astra-low', total_tokens: 150, cost_usd: 1, first_day: '2026-06-05' },
      { id: 'my-model', total_tokens: 50, cost_usd: 0, first_day: '2026-05-02' },
    ],
    months: [{ month: '2026-05', cost_usd: 5 }, { month: '2026-06', cost_usd: 7 }],
    hourly_requests: hourly, weekend_requests: 10, top_effort_tokens: 200, cache_saving_usd: 3, quota: null,
    activity: [[10, 0, 400], [34, 4, 50], [31 * 24 + 5, 2, 200], [35 * 24, 3, 150], [40 * 24, 1, 200]],
    ...overrides,
  };
}

export const highlights = (overrides: Partial<ReviewHighlights> = {}): ReviewHighlights => ({
  since: '2026-05-01',
  concurrency: { peak: 60, peak_at: '2026-06-03T10:11:12' },
  longest: { seconds: 125, at: '2026-06-04T01:00:00', model: 'gpt-5.6-sol', output_tokens: 2000 },
  session: { requests: 300, daily_requests: [100, 150, 50] },
  clients: { since: '2026-05-10', items: [{ id: 'codex', requests: 50 }, { id: 'pi', requests: 30 }, { id: 'codex-cli', requests: 10 }, { id: '', requests: 10 }] },
  ...overrides,
});

/** 非整小时时区。5 月 1 日是 2026 年的第 121 天，明细使用年内小时。 */
export function localWeek() {
  const first = 120 * 24;
  const days = Array.from({ length: 7 }, (_, day) => day * 24);
  const daily = summary({
    to: '2026-05-07', days: 7, active_days: 7, streak_days: 7, hourly_requests: null,
    models: [
      { id: 'gpt-5.6-sol', total_tokens: 700, cost_usd: 9, first_day: '2026-05-01' },
      { id: 'my-model', total_tokens: 300, cost_usd: 3, first_day: '2026-05-01' },
    ],
    months: [{ month: '2026-05', cost_usd: 12 }],
    activity: [[0, 0, 100], [0, 1, 300], ...days.slice(1).map((at): [number, number, number] => [at, 0, 100])],
  });
  const requests = Array<number>(24).fill(0);
  requests[0] = 20;
  requests[9] = 43;
  const tokens = {
    'gpt-5.6-sol': Object.fromEntries(days.map((at) => [first + at + 9, 100])),
    'my-model': { [first]: 300 },
  };
  return { daily, local: { requests, tokens } };
}
