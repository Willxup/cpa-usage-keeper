// @vitest-environment happy-dom
import { describe, expect, it } from 'vitest';
import charset from '../fonts/charset.json';
import { REVIEW_COPY, titleLines, type ReviewCopy } from '../copy';
import type { ReviewHighlights, ReviewSummary } from '../api';
import { earnHonors } from '../player/honors';
import { html } from '../player/markup';
import { fitTiles, layoutTiles } from '../player/poster';
import { buildScenes, summaryTiles, type SceneContext } from '../player/scenes';
import { paintSketches } from '../player/sketches';
import { buildReview } from '../review';
import { highlights, localWeek, summary } from './fixtures';

function setup(overrides: Partial<ReviewSummary> = {}, extra: ReviewHighlights | null = highlights(), copy: ReviewCopy = REVIEW_COPY.zh) {
  const review = buildReview(summary(overrides), extra);
  const honors = earnHonors(review);
  const context = {
    review, copy, honors, honor: () => honors[0], view: () => ({ width: 1280, height: 720, aspect: 1.78, portrait: false, short: false, top: 0.775 }),
    textFont: 'sans-serif', iconUrl: () => undefined, titleGap: () => ({ top: 0, bottom: 0 }), summaryShape: () => { throw new Error('not drawn here'); }, summaryContent: () => html``,
  } satisfies SceneContext;
  const scenes = buildScenes(context);
  return { context, scenes, ids: scenes.map(({ id }) => id), text: (id: string) => { const element = document.createElement('div'); element.innerHTML = scenes.find((scene) => scene.id === id)!.content().text; return element; } };
}

describe('buildScenes', () => {
  it('hides time-of-day scenes, tiles and honors when an earlier day lacks hourly detail', () => {
    const { daily, local } = localWeek();
    const complete = setup(daily, highlights({ local_hours: local, concurrency: null, session: null }));
    expect(complete.ids).toContain('hours');
    expect(complete.context.honors.map(({ id }) => id)).toContain('night');
    local.tokens['my-model'][120 * 24] = 250;
    const partial = setup(daily, highlights({ local_hours: local, concurrency: null, session: null }));
    expect(partial.ids).toContain('rings');
    expect(partial.ids).not.toContain('hours');
    expect(summaryTiles(partial.context, partial.scenes, true).map(({ id }) => id)).not.toContain('hours');
    expect(partial.context.honors.map(({ id }) => id)).not.toContain('night');
  });

  it('shows only the pages that have data', () => {
    expect(setup({ quota: { empty_cycles: 4, fastest_empty_minutes: 13.4 } }).ids).toEqual(['cover', 'total', 'days', 'hours', 'lead', 'models', 'tools', 'cache', 'cost', 'quota', 'parallel', 'wait', 'session', 'rings', 'title', 'summary']);
    const base = summary();
    const bare = setup({ days: 1, active_days: 1, streak_days: 1, models: [base.models[0]], activity: [[0, 0, 1000]], months: [], totals: { ...base.totals, cost_usd: null, cache_read_tokens: 0, unpriced_requests: 63 } }, null);
    expect(bare.ids).toEqual(['cover', 'total', 'rings', 'title', 'summary']);
  });

  it('escapes names that come from requests', () => {
    const hostile = '<img src=x onerror=alert(1)>';
    const base = summary();
    const { text } = setup({ models: [{ ...base.models[0], id: hostile }, ...base.models.slice(1)] }, highlights({ longest: { seconds: 200, at: '2026-06-04T01:00:00', model: hostile, output_tokens: 0 } }));
    for (const id of ['lead', 'wait']) expect(text(id).querySelector('img')).toBeNull();
    expect(text('lead').textContent).toContain('<img');
  });

  it.each(['en', 'zh', 'zh-TW', 'ru'] as const)('keeps the measured cache share and savings without a ratio from the artwork in %s', (language) => {
    const copy = REVIEW_COPY[language];
    const totals = { ...summary().totals, cache_read_tokens: 891 };
    const { context, scenes, text } = setup({ totals }, null, copy);
    const card = text('cache');
    expect(card.querySelector('.kw-sr')?.textContent).toBe('99');
    expect(card.querySelector('.kw-line')?.textContent).toBe(copy.cache.saved('$3'));
    expect(summaryTiles(context, scenes, false).find(({ id }) => id === 'cache')?.value).toBe('99%');
    expect(setup({ totals, cache_saving_usd: 0 }, null, copy).text('cache').querySelector('.kw-line')).toBeNull();
  });

  it.each([
    [9980, 20, '>99%', '<1%'],
    [9900, 100, '99%', '1%'],
    [6230, 3770, '62%', '38%'],
  ] as const)('shows consistent tool shares for %i and %i requests', (first, second, primary, other) => {
    const clients = { since: '2026-04-20', items: [{ id: 'codex', requests: first }, { id: 'pi', requests: second }] };
    const { context, scenes, text } = setup({}, highlights({ clients }));
    const card = text('tools');
    // 去掉动画中的中间数，保留最终读数和单位。
    card.querySelector('[data-count]')!.remove();
    expect(card.querySelector('.kw-number')?.textContent).toBe(primary);
    expect(card.querySelector('.kw-line')?.textContent).toBe(`Pi ${other}`);
    for (const withCost of [true, false]) {
      expect(summaryTiles(context, scenes, withCost).find(({ id }) => id === 'tools')?.value).toBe(primary);
    }
  });

  it('says that costs are estimates and names what is missing', () => {
    expect(setup().text('cost').textContent).toContain('按 API 价估算，6 月最多，$7');
    const base = summary();
    expect(setup({ totals: { ...base.totals, unpriced_requests: 8 } }).text('cost').textContent).toContain('不含 8 次未定价请求');
  });

  it('dates highlights that cover only part of the year', () => {
    expect(setup().text('parallel').textContent).toContain('6 月 3 日 10:11');
    expect(setup({}, highlights({ since: '2026-06-01' })).text('parallel').textContent).toContain('6 月 1 日以来，最高在 6 月 3 日 10:11');
  });

  it('reads the final number to screen readers instead of the running count', () => {
    const total = setup().text('total');
    expect(total.querySelector('[data-count]')?.getAttribute('aria-hidden')).toBe('true');
    expect(total.querySelector('.kw-sr')?.textContent).toBe('1,000');
  });
});

describe('summary tiles', () => {
  it('draws a day without hourly detail as a full ring on a poster', () => {
    const { context, scenes } = setup(localWeek().daily, null);
    const ring = summaryTiles(context, scenes, false).find((tile) => tile.id === 'rings')!;
    const arcs: number[] = [];
    const canvas = {
      save() {}, restore() {}, beginPath() {}, roundRect() {}, clip() {}, fill() {}, stroke() {},
      arc(_x: number, _y: number, _r: number, start: number, end: number) { arcs.push(end - start); },
    } as CanvasRenderingContext2D;
    paintSketches(canvas, context.review, [{ ...ring, x: 0, y: 0, width: 240, height: 140 }], 12, new Map(), 'sans-serif', true);
    expect(arcs.length).toBeGreaterThan(14);
    expect(Math.min(...arcs)).toBeCloseTo(Math.PI * 2);
  });

  it('draws the main coin even when the remaining cost is too small to draw', () => {
    const { models, totals } = summary();
    const { context, scenes } = setup({
      models: models.map((model, index) => ({ ...model, cost_usd: [100, 0.01][index] ?? 0 })),
      totals: { ...totals, cost_usd: 100.01 },
    }, null);
    const cost = summaryTiles(context, scenes, true).find((tile) => tile.id === 'cost')!;
    const radii: number[] = [];
    const canvas = {
      save() {}, restore() {}, beginPath() {}, roundRect() {}, clip() {}, fill() {},
      arc(_x: number, _y: number, radius: number) { radii.push(radius); },
    } as CanvasRenderingContext2D;
    paintSketches(canvas, context.review, [{ ...cost, x: 0, y: 0, width: 240, height: 140 }], 12, new Map(), 'sans-serif', true);
    expect(radii.length).toBeGreaterThan(0);
    expect(Math.min(...radii)).toBeGreaterThan(0);
  });

  it('leaves every amount out unless asked', () => {
    const { context, scenes } = setup({ totals: { ...summary().totals, cost_usd: 20_000 } }, null);
    const patron = context.honors.find(({ id }) => id === 'patron')!;
    const tiles = (withCost: boolean) => summaryTiles({ ...context, honor: () => patron }, scenes, withCost);
    expect(JSON.stringify(tiles(false))).not.toContain('$');
    expect(tiles(true).map(({ id }) => id)).toContain('cost');
    expect(tiles(true)[0].reason).toContain('$20,000');
  });

  it.each([true, false])('fills the area without overlaps (portrait: %s)', (portrait) => {
    const { context, scenes } = setup({ quota: { empty_cycles: 4, fastest_empty_minutes: null } });
    const all = summaryTiles(context, scenes, true);
    for (let count = 2; count <= all.length; count++) {
      const placed = layoutTiles(fitTiles(all.slice(0, count), portrait), { x: 10, y: 20, width: 1000, height: 600 }, 10, portrait);
      placed.forEach((tile, index) => {
        expect(tile.x).toBeGreaterThanOrEqual(10);
        expect(tile.x + tile.width).toBeLessThanOrEqual(1010.001);
        expect(tile.y + tile.height).toBeLessThanOrEqual(620.001);
        placed.slice(index + 1).forEach((other) => {
          const apart = other.x >= tile.x + tile.width || tile.x >= other.x + other.width || other.y >= tile.y + tile.height || tile.y >= other.y + other.height;
          expect(apart, `${tile.id} overlaps ${other.id} with ${count} tiles`).toBe(true);
        });
      });
    }
  });
});

describe('copy', () => {
  const texts = (value: unknown): string[] => (typeof value === 'function' ? texts(value(5, '6')) : typeof value === 'object' && value !== null ? Object.values(value).flatMap(texts) : [String(value)]);

  it.each(['en', 'zh', 'zh-TW', 'ru'] as const)('fills every sentence in %s', (language) => {
    const { date, month, ...copy } = REVIEW_COPY[language];
    expect(texts(copy).filter((text) => /undefined|NaN|\[object/.test(text))).toEqual([]);
    expect(date('2026-07-14T23:41:20')).toMatch(/14/);
    expect(month('2026-07')).not.toBe('');
  });

  it.each([['zh', 'hans'], ['zh-TW', 'hant']] as const)('has a glyph in the bundled font for every character in %s', (language, font) => {
    const { date, month, ...copy } = REVIEW_COPY[language];
    const used = [...new Set([...texts(copy), date('2026-01-01'), month('2026-01')].join(''))].filter((character) => character > '\u007f');
    expect(used.filter((character) => !charset[font].includes(character))).toEqual([]);
  });

  it('breaks long titles near the middle', () => {
    expect(titleLines('Perpetual Motion')).toEqual(['Perpetual', 'Motion']);
    expect(titleLines('С девяти до шести')).toEqual(['С девяти', 'до шести']);
    expect(titleLines('永动机')).toEqual(['永动机']);
  });
});
