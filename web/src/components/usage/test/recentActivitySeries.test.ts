import { describe, expect, it } from 'vitest';
import { buildRecentActivity } from '../recentActivitySeries';
import { buildUsageActivityFixture } from './activityFixtures';

describe('recent activity', () => {
  it('aggregates adjacent blocks and computes health from the combined samples', () => {
    const activity = buildUsageActivityFixture();
    const matrix = buildRecentActivity(activity, 'matrix', 'en');
    expect(matrix.bars).toHaveLength(52);
    expect(matrix.bars[0]).toMatchObject({
      label: '07/01 00:00 – 07/01 00:27', success: 20, failure: 6, tokens: 1800, cacheRead: 180,
    });
    expect(matrix.bars[1].tokens).toBe(500);
    expect(matrix.peak).toBe(1800);
    expect(matrix.cells).toHaveLength(364);
    // 两格同为 90%，仅样本量不同。
    expect([matrix.cells[0].level, matrix.cells[7].level, matrix.cells[8].level]).toEqual([5, 4, 0]);

    const timeline = buildRecentActivity(activity, 'timeline', 'en');
    expect(timeline.bars).toHaveLength(91);
    expect(timeline.bars[0]).toMatchObject({
      label: '07/01 00:00 – 07/01 00:15', success: 10, failure: 4, tokens: 1456, cacheRead: 133, level: 3,
    });
    expect(timeline.bars[1]).toMatchObject({ success: 100, failure: 12, tokens: 844, cacheRead: 97, level: 4 });
    expect(timeline.peak).toBe(1456);
    expect(timeline.now).toBeNull();
  });

  it('anchors now and future slots to the receipt time, including a partially elapsed group', () => {
    const activity = buildUsageActivityFixture('day', '2026-06-30T16:00:00Z', 'Asia/Shanghai');
    activity.receivedAt = Date.parse(activity.blocks[10].start_time);
    const matrix = buildRecentActivity(activity, 'matrix', 'en');
    expect(matrix.cells[9].future).toBe(false);
    expect(matrix.cells[10].future).toBe(true);
    expect(matrix.bars[1].future).toBe(false);
    expect(matrix.bars[2].future).toBe(true);
    const timeline = buildRecentActivity(activity, 'timeline', 'en');
    expect(timeline.bars[2].future).toBe(false);
    expect(timeline.bars[3].future).toBe(true);
    activity.receivedAt = Date.parse('2026-06-30T22:00:00Z');
    const day = buildRecentActivity(activity, 'timeline', 'en');
    expect(day.range).toBe('07/01 00:00 – 07/02 00:00');
    expect(day.now).toEqual({ x: .25, label: '06:00' });
    expect(day.ticks.map(tick => tick.label)).toEqual(['00:00', '06:00', '12:00', '18:00', '24:00']);
    activity.receivedAt = Date.parse(activity.window_end) - 1000;
    expect(buildRecentActivity(activity, 'timeline', 'en').now?.label).toBe('23:59');
  });

  it('uses local calendar ticks and the real end of rolling windows', () => {
    const build = (window: 'day' | 'week' | 'month' | 'year') => buildRecentActivity(
      buildUsageActivityFixture(window, '2026-06-30T17:00:00Z', 'Asia/Kolkata'), 'timeline', 'en',
    );
    expect(build('day').range).toBe('06/30 22:30 – 07/01 22:30');
    expect(build('day').ticks.map(tick => tick.label)).toEqual(['00:00', '06:00', '12:00', '18:00', '22:30']);
    const week = build('week').ticks;
    expect(week[0].label).toBe('Wed 07/01');
    expect(week[0].x).toBeCloseTo(1.5 / 168);
    expect(week.at(-1)).toEqual({ label: '07/07', x: 1 });
    expect(build('month').ticks.map(tick => tick.label)).toEqual(['07/01', '07/07', '07/13', '07/19', '07/25', '07/30']);
    const year = buildRecentActivity(buildUsageActivityFixture('year', '2026-06-30T16:00:00Z', 'Asia/Shanghai'), 'timeline', 'en');
    expect(year.ticks.slice(0, 3).map(tick => tick.label)).toEqual(['Jul', 'Aug', 'Sep']);
    expect(year.ticks.at(-1)).toEqual({ label: '2027/06', x: 1 });
    expect(year.bars[0].label).toBe('2026/07/01 – 2026/07/04');
  });

  it('shows no offsets across the repeated hour and places the 06:00 tick after seven elapsed hours', () => {
    const activity = buildUsageActivityFixture('day', '2026-11-01T07:00:00Z', 'America/Los_Angeles');
    activity.window_end = '2026-11-02T08:00:00Z';
    const day = buildRecentActivity(activity, 'timeline', 'en');
    expect(day.range).toBe('11/01 00:00 – 11/02 00:00');
    expect(day.ticks[1]).toEqual({ label: '06:00', x: 7 / 25 });
    expect(day.bars.some(bar => bar.label.includes('UTC'))).toBe(false);
  });

  it('falls back to browser time when the browser does not know the response timezone', () => {
    const build = (timezone: string) => buildRecentActivity(
      buildUsageActivityFixture('week', '2026-09-03T15:00:00Z', timezone), 'timeline', 'en',
    );
    expect(build('Unknown/Zone')).toEqual(build('Local'));
  });

  it('labels a day without a local midnight once, at its first valid hour', () => {
    const week = buildRecentActivity(buildUsageActivityFixture('week', '2026-09-03T15:00:00Z', 'America/Santiago'), 'timeline', 'en');
    expect(week.ticks.map(tick => tick.label)).toEqual([
      'Fri 09/04', 'Sat 09/05', 'Sun 09/06', 'Mon 09/07', 'Tue 09/08', 'Wed 09/09', 'Thu 09/10', '09/10',
    ]);
    expect(week.ticks[2].x).toBeCloseTo(61 / 168);
  });
});
