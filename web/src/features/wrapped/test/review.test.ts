import { describe, expect, it } from 'vitest';
import { assignColors, modelLabel, OTHER_COLOR } from '../models';
import { buildReview } from '../review';
import { highlights, summary } from './fixtures';

describe('buildReview', () => {
  it('merges reasoning effort variants of one model', () => {
    const { models, activity } = buildReview(summary(), null);
    expect(models.map(({ name, tokens, cost, firstDay }) => [name, tokens, cost, firstDay])).toEqual([
      ['GPT-5.6 Sol', 400, 6, '2026-05-01'], ['GPT-6.3 Astra', 350, 4, '2026-06-05'], ['Claude Opus 5.6', 200, 2, '2026-06-01'], ['My Model', 50, 0, '2026-05-02'],
    ]);
    expect(activity.map(([, model]) => model)).toEqual([0, 3, 2, 1, 1]);
  });

  it('finds the lead model of each month and joins consecutive reigns', () => {
    const review = buildReview(summary(), null);
    expect(review.months.map(({ start, top }) => [start, top])).toEqual([[0, 0], [31, 1]]);
    expect(review.reigns).toEqual([{ model: 0, start: 0, end: 31 }, { model: 1, start: 31, end: 61 }]);
    expect(review.dailyTokens[0]).toBe(400);
    expect(review.dailyTokens[35]).toBe(150);
  });

  it('counts days from the first request, not from the first rollup', () => {
    expect(buildReview(summary(), null).usedDays).toBe(72);
  });

  it('keeps cost at zero when nothing is priced', () => {
    const base = summary();
    const review = buildReview(summary({ totals: { ...base.totals, cost_usd: null, unpriced_requests: 63 }, models: base.models.map((model) => ({ ...model, cost_usd: 0 })) }), null);
    expect(review.cost).toBe(0);
    expect(review.coins).toEqual([]);
  });

  it('combines the desktop and command line versions of one client', () => {
    const { clients } = buildReview(summary(), highlights());
    // 识别不出的客户端不单列，但计入分母。
    expect(clients?.items.map(({ name, share }) => [name, share])).toEqual([['Codex', 0.6], ['Pi', 0.3]]);
  });

  it('marks highlights that cover only part of the year', () => {
    expect(buildReview(summary(), highlights()).partialSince).toBeNull();
    expect(buildReview(summary(), highlights({ since: '2026-05-20' })).partialSince).toBe('2026-05-20');
    expect(buildReview(summary(), null).concurrency).toBeNull();
  });
});

describe('model labels and colors', () => {
  it.each([['gpt-6.3-astra-xhigh', 'GPT-6.3 Astra'], ['claude-opus-5-6', 'Claude Opus 5.6'], ['relay/deepseek-v4-pro', 'DeepSeek V4 Pro'], ['glm-5.1', 'GLM 5.1'], ['x', 'X']])('labels %s', (id, label) => {
    expect(modelLabel(id)).toBe(label);
  });

  it('shortens very long names', () => {
    expect(modelLabel('an-internal-model-name-that-never-ends-2026')).toHaveLength(28);
  });

  it('gives leading models their own colors, groups the rest by brand, and leaves unknown models gray', () => {
    const { models } = buildReview(summary(), null);
    const colors = models.map(({ color }) => color);
    expect(colors[3]).toBe(OTHER_COLOR);
    expect(new Set(colors.slice(0, 3)).size).toBe(3);
    expect(colors.slice(0, 3)).not.toContain(OTHER_COLOR);
  });

  it('never needs more than the seven palette colors', () => {
    const brands = ['gpt-1', 'claude-1', 'gemini-1', 'grok-1', 'qwen-1', 'kimi-1', 'glm-1', 'mistral-1'];
    const { models } = buildReview(summary({ models: brands.flatMap((id) => [`${id}-a`, `${id}-b`]).map((id) => ({ id, total_tokens: 10, cost_usd: 0, first_day: '2026-05-01' })), activity: [[0, 0, 160]] }), null);
    const colors = assignColors(models, models.map((_, index) => index));
    expect(Math.max(...colors)).toBe(OTHER_COLOR);
    expect(new Set(colors.filter((color) => color !== OTHER_COLOR)).size).toBe(7);
  });
});
