import { describe, expect, it } from 'vitest';
import { dealCards } from '../player/cards';
import { createShapes } from '../player/shapes';
import { buildReview } from '../review';
import { highlights, localWeek, summary } from './fixtures';

const VIEWS = [
  { width: 1280, height: 720, aspect: 1280 / 720, portrait: false, short: false, top: 0.775 },
  { width: 390, height: 844, aspect: 390 / 844, portrait: true, short: false, top: 0.775 },
];

it('spreads a daily ring around the circle instead of placing all usage at midnight', () => {
  const { daily } = localWeek();
  const review = buildReview(daily, null);
  const { position } = createShapes(review, dealCards(review), VIEWS[0]).rings();
  const quadrants = new Set<string>();
  for (let i = 0; i < position.length; i += 4) quadrants.add(`${Math.sign(position[i])},${Math.sign(position[i + 1])}`);
  expect(quadrants.size).toBe(4);
});

describe('models shape', () => {
  // 只用一天、用量依次变小：最后一个模型的线整条藏在前面的山后。
  it.each(VIEWS)('places every card when the last model is hidden ($width×$height)', (view) => {
    const tokens = [10_000, 9_000, 8_000, 3_000];
    const review = buildReview(summary({
      first_used: '2026-12-26', from: '2026-12-26', to: '2026-12-26', days: 1, active_days: 1, streak_days: 1,
      totals: { ...summary().totals, total_tokens: 30_000 },
      models: ['gpt-5.5', 'claude-opus-5-6', 'gemini-3-pro', 'grok-5'].map((id, index) => ({ id, total_tokens: tokens[index], cost_usd: 0, first_day: '2026-12-26' })),
      months: [{ month: '2026-12', cost_usd: 0 }],
      activity: tokens.map((value, index) => [10, index, value]),
    }), null);
    const cards = dealCards(review);
    expect(createShapes(review, cards, view).models().rows).toHaveLength(4);
  });
});

describe('wait shape', () => {
  it.each(VIEWS)('drains all sand from the top bulb into the bottom one ($width×$height)', (view) => {
    const review = buildReview(summary(), highlights());
    const { position, extra } = createShapes(review, dealCards(review), view).wait();
    const sand = Array.from({ length: extra.length / 2 }, (_, index) => index).filter((index) => extra[index * 2 + 1] >= 2);
    expect(sand.length).toBeGreaterThan(20_000);
    // 起点都在水平中线以上，落点（存在转角里）都在以下，且先落的在沙丘底部。
    expect(sand.every((index) => position[index * 4 + 1] > 0 && extra[index * 2] < 0)).toBe(true);
    expect(extra[sand[0] * 2]).toBeLessThan(extra[sand.at(-1)! * 2]);
    expect(extra[sand.at(-1)! * 2 + 1]).toBeLessThan(3);
  });
});
