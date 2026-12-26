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
