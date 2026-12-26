import { describe, expect, it } from 'vitest';
import type { ReviewHighlights, ReviewSummary } from '../api';
import { carryHonor, earnHonors } from '../player/honors';
import { buildReview } from '../review';
import { highlights, summary } from './fixtures';

// 每天用量一样，避免“火山”这类看峰值的称号干扰。
const steady = Array.from({ length: 40 }, (_, day): [number, number, number] => [day * 24, 0, 25]);
const ids = (overrides: Partial<ReviewSummary>, extra: ReviewHighlights | null = null) => earnHonors(buildReview(summary({ activity: steady, ...overrides }), extra)).map(({ id }) => id);

describe('earnHonors', () => {
  it('puts the rarest title first', () => {
    expect(ids({ streak_days: 60, active_days: 60 }, highlights())).toEqual(['perpetual', 'octopus', 'chatterbox']);
  });

  it('needs a full record before calling someone a perfect newcomer', () => {
    const recent = { first_used: '2026-06-14', from: '2026-06-14', days: 17, activity: [[0, 0, 1000]] as ReviewSummary['activity'] };
    expect(ids({ ...recent, active_days: 17, streak_days: 17 })).toContain('rookie');
    expect(ids({ ...recent, active_days: 16, streak_days: 9 })).not.toContain('rookie');
  });

  it('does not call one weekend a habit', () => {
    expect(ids({ active_days: 1, weekend_requests: 63 })).not.toContain('weekend');
    expect(ids({ active_days: 7, weekend_requests: 63 })).toContain('weekend');
  });

  it('only praises the price when everything is priced', () => {
    const totals = { ...summary().totals, total_tokens: 2e8, input_tokens: 1.9e8, output_tokens: 5e6, cost_usd: 10 };
    expect(ids({ totals })).toContain('thrifty');
    expect(ids({ totals: { ...totals, unpriced_requests: 1 } })).not.toContain('thrifty');
  });

  it('falls back to the closest title, then to the chronicler', () => {
    const ordinary = { totals: { ...summary().totals, input_tokens: 970, output_tokens: 30 } };
    expect(ids(ordinary, highlights({ concurrency: { peak: 20, peak_at: '2026-06-03T10:00:00' }, session: null }))).toEqual(['octopus']);
    expect(ids(ordinary)).toEqual(['chronicler']);
  });
});

describe('carryHonor', () => {
  const early = earnHonors(buildReview(summary({ activity: steady }), null));
  const complete = earnHonors(buildReview(summary({ activity: steady }), highlights()));

  it('moves to the new first title when the viewer has not picked one', () => {
    expect(early[0].id).not.toBe(complete[0].id);
    expect(carryHonor(undefined, [], early)).toBe(early[0]);
    expect(carryHonor(early[0], early, complete)).toBe(complete[0]);
  });

  it('keeps the title the viewer picked', () => {
    const picked = complete.at(-1)!;
    expect(picked.id).not.toBe(complete[0].id);
    expect(carryHonor(picked, complete, complete)).toBe(picked);
  });
});
