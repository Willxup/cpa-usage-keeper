import { describe, expect, it } from 'vitest';
import type { UsageOverviewSeries } from '@/lib/types';
import { buildStatSeries } from '../statCardSeries';

const series = (buckets: string[], tokens: number[]): UsageOverviewSeries => ({
  buckets, tokens, requests: tokens, rpm: tokens, tpm: tokens, cost: tokens, cache_read_rate: tokens,
});
const noon = Date.parse('2026-03-11T12:00:00+08:00');
const sparse = series(['2026-03-10T16:00:00Z', '2026-03-11T00:00:00Z', '2026-03-11T03:00:00Z'], [50, 200, 150]);

describe('overview card time axes', () => {
  it('fills every hour up to arrival, interpolates milestones and projects only today in the project timezone', () => {
    const today = buildStatSeries(sparse, { range: 'today' }, noon, 'Asia/Shanghai');
    expect(today.now).toBe('12:00');
    // 00:00、08:00、11:00 有用量，其余小时补齐为平线，读数可以落在每个小时上。
    expect(today.tokens).toHaveLength(12);
    expect([0, 7, 8, 11].map(i => [today.tokens[i].label, today.tokens[i].value, today.tokens[i].x])).toEqual([
      ['01:00', 50, 1 / 24], ['08:00', 50, 8 / 24], ['09:00', 250, 9 / 24], ['12:00', 400, .5],
    ]);
    expect(today.milestones.map(m => [m.value, m.label])).toEqual([[100, '08:15'], [200, '08:45'], [300, '11:20']]);
    expect(today.projection).toBe(800);
    expect(today.tokenPeak).toMatchObject({ value: 200, label: '08:00' });
    for (const points of [today.requests, today.rpm, today.tpm, today.cache, today.cost]) {
      expect(points.find(p => p.label === '08:00')!.x).toBeCloseTo(8.5 / 12);
    }
    expect(today.requests.find(p => p.label === '05:00')!.value).toBe(0);
    // 缓存率没有空值时段的读数点。
    expect(today.cache.map(p => p.label)).toEqual(['00:00', '08:00', '11:00']);
    const yesterday = buildStatSeries(sparse, { range: 'yesterday' }, noon + 86_400_000, 'Asia/Shanghai');
    expect(yesterday.projection).toBeNull();
    expect(yesterday.progress).toBe(1);
    expect(yesterday.tokens.at(-1)).toMatchObject({ label: '24:00', value: 400, x: 1 });
  });

  it('clips partial rolling hours to arrival time and includes the last selected custom hour', () => {
    const receivedAt = Date.parse('2026-03-11T11:30:00+08:00');
    const rolling = buildStatSeries(sparse, { range: '12h' }, receivedAt, 'Asia/Shanghai');
    expect(rolling.projection).toBeNull();
    expect(rolling.tokens[0]).toMatchObject({ label: '03/11 00:00', x: .5 / 12, value: 0 });
    expect(rolling.tokens[1]).toMatchObject({ label: '03/11 01:00', x: 1.5 / 12, value: 50 });
    expect(rolling.tokens.at(-1)).toMatchObject({ label: '03/11 11:30', x: 1 });
    const custom = buildStatSeries(sparse, {
      range: 'custom', unit: 'hour', start: '2026-03-11T00:00:00+08:00', end: '2026-03-11T14:00:00+08:00',
    }, noon + 4 * 3_600_000, 'Asia/Shanghai');
    expect(custom.tokens.at(-1)).toMatchObject({ x: 1, value: 400 });
    expect(custom.projection).toBeNull();
  });

  it('shows the actual grouped hour boundary and 24:00 at the end of a custom calendar day', () => {
    const hours = Array.from({ length: 24 }, (_, i) => new Date(Date.UTC(2026, 2, 10, 16 + i)).toISOString());
    const data = buildStatSeries(series(hours, hours.map((_, i) => i + 1)), {
      range: 'custom', unit: 'hour', start: hours[0], end: hours[23],
    }, noon + 12 * 3_600_000, 'Asia/Shanghai');
    expect(data.ticks.at(-1)?.label).toBe('24:00');
    expect(data.tokens.at(-1)?.label).toBe('24:00');
    expect(data.rpm.find(p => p.label === '05:00–07:00')!.value).toBeCloseTo(13 / 120);
    expect(data.projection).toBeNull();
  });

  it('treats date-only labels as local calendar days and fills missing days across a rolling week', () => {
    const week = buildStatSeries(series(['2026-03-04', '2026-03-08', '2026-03-11'], [1, 5, 2]), { range: '7d' }, noon, 'Asia/Shanghai');
    expect(week.tokens.map(p => [p.label, p.value])).toEqual([
      ['03/04', 1], ['03/05', 1], ['03/06', 1], ['03/07', 1], ['03/08', 6], ['03/09', 6], ['03/10', 6], ['03/11', 8],
    ]);
    expect([week.tokens[0].x, week.tokens[4].x, week.tokens[7].x]).toEqual([.5 / 7, 4.5 / 7, 1]);
    expect(week.cost[4]).toMatchObject({ label: '03/08', left: .5, value: 5 });
    expect(week.cost[5]).toMatchObject({ label: '03/09', value: 0 });
    expect(week.projection).toBeNull();
    expect(week.milestones[0].label).toBe('03/08 04:48');
  });

  it('divides grouped counts by the plotted 75 minutes and keeps single-hour rates and peaks', () => {
    const hours = Array.from({ length: 25 }, (_, i) => new Date(noon + (i - 25) * 3_600_000).toISOString());
    const input = series(hours, hours.map((_, i) => i === 24 ? 4500 : 6000));
    input.requests = hours.map((_, i) => i === 24 ? 180 : 120);
    input.rpm = input.requests.map(count => count / 60);
    input.tpm = input.tokens.map(count => count / 60);
    const data = buildStatSeries(input, { range: '24h' }, noon - 45 * 60_000, 'Asia/Shanghai');
    expect(data.rpm[0].value).toBe(2);
    expect(data.tpm[0].value).toBe(100);
    expect(data.rpm.at(-1)!.label).toBe('03/11 10:00–11:15');
    expect(data.rpm.at(-1)!.value).toBeCloseTo((120 + 180) / 75);
    expect(data.tpm.at(-1)!.value).toBeCloseTo((6000 + 4500) / 75);
    expect(data.rpmPeak).toBe(3);
    expect(data.tpmPeak).toBe(100);
  });

  it('keeps the new zero-width hour at a rolling window boundary from flattening the rate charts', () => {
    const hours = Array.from({ length: 25 }, (_, i) => new Date(noon + (i - 24) * 3_600_000).toISOString());
    const data = buildStatSeries(series(hours, hours.map((_, i) => i === 24 ? 0 : 2)), { range: '24h' }, noon, 'Asia/Shanghai');
    for (const points of [data.rpm, data.tpm]) {
      expect(points.at(-1)!.value).toBe(0);
      expect(Math.max(...points.map(p => p.value))).toBeCloseTo(2);
    }
  });

  it('keeps exactly 90 sparse hourly buckets one hour wide and fills the gap between them', () => {
    const hours = Array.from({ length: 90 }, (_, i) =>
      new Date(noon + (i < 45 ? i - 144 : i - 90) * 3_600_000).toISOString());
    const data = buildStatSeries(series(hours, hours.map(() => 1)), { range: '6d' }, noon, 'Asia/Shanghai');
    expect(data.tokens).toHaveLength(144);
    for (const point of data.tokens) expect((point.x - point.left) * 144).toBeCloseTo(1);
    // 前 45 小时后空 54 小时，累计曲线保持平线，到下一桶才继续上升。
    expect(data.tokens[44]).toMatchObject({ x: 45 / 144, value: 45 });
    expect(data.tokens.slice(45, 99).every(point => point.value === 45)).toBe(true);
    expect(data.tokens[99]).toMatchObject({ left: 99 / 144, x: 100 / 144, value: 46 });
    expect(data.cost[44].label).toBe('03/07 08:00');
  });

  it('keeps sparse days separate, sums requests and counts gaps as zero throughput', () => {
    const dates = Array.from({ length: 90 }, (_, i) => new Date(Date.UTC(2026, 0, 1 + Math.floor(i * 120 / 90))).toISOString().slice(0, 10));
    const data = buildStatSeries(series(dates, dates.map((_, i) => i + 1)), {
      range: 'custom', unit: 'day', start: '2026-01-01', end: '2026-04-30',
    }, Date.parse('2026-05-01T12:00:00Z'), 'Asia/Shanghai');
    expect(data.tokens[2]).toMatchObject({ label: '01/03', x: 3 / 120, value: 6 });
    expect(data.tokens.at(-1)).toMatchObject({ label: '04/30', x: 1, value: 4095 });
    expect(data.requests[0].value).toBe(3);
    expect(data.requests.reduce((sum, p) => sum + p.value, 0)).toBe(4095);
    expect(data.requestPeak).toMatchObject({ value: 90, label: '04/29' });
    expect(data.requests[0].label).toBe('01/01–01/02');
    expect(data.rpm[0].label).toBe('01/01–01/05');
    // 1、2、3、5 日有用量，4 日为空，整根柱子覆盖五天。
    expect(data.rpm[0].value).toBeCloseTo(10 / (5 * 1440), 8);
    expect(data.tpm[0].value).toBeCloseTo(10 / (5 * 1440), 8);
  });

  it('keeps both repeated local hours and the actual 25-hour projection on a fallback day', () => {
    const data = buildStatSeries(series(['2026-11-01T01:00:00-07:00', '2026-11-01T01:00:00-08:00'], [40, 90]),
      { range: 'today' }, Date.parse('2026-11-01T12:00:00-08:00'), 'America/Los_Angeles');
    expect(data.requests.slice(0, 3).map(p => p.label)).toEqual(['00:00', '01:00 UTC-07:00', '01:00 UTC-08:00']);
    expect(data.tokens[1].x).toBeCloseTo(2 / 25);
    expect(data.ticks[1]).toMatchObject({ label: '06:00', x: 7 / 25 });
    expect(data.projection).toBeCloseTo(250);
  });

  it('falls back to browser time when the browser does not know the response timezone', () => {
    const build = (timezone?: string) => buildStatSeries(sparse, { range: 'today' }, noon, timezone);
    expect(build('Unknown/Zone')).toEqual(build(undefined));
  });

  it.each([
    ['America/Santiago', '2026-09-06T04:00:00Z'],
    ['America/Havana', '2026-03-08T05:00:00Z'],
  ])('starts a day without a local midnight at its first valid hour in %s', (timezone, first) => {
    const start = Date.parse(first);
    const hours = Array.from({ length: 23 }, (_, i) => new Date(start + i * 3_600_000).toISOString());
    const input = series(hours, hours.map(() => 1));
    const x = [0, 5 / 23, 11 / 23, 17 / 23, 1];
    const yesterday = buildStatSeries(input, { range: 'yesterday' }, start + 30 * 3_600_000, timezone);
    expect(yesterday.tokens).toHaveLength(23);
    expect(yesterday.requests[0]).toMatchObject({ label: '01:00', left: 0 });
    yesterday.ticks.forEach((tick, i) => expect(tick.x).toBeCloseTo(x[i]));
    const today = buildStatSeries(input, { range: 'today' }, start + 23 * 3_600_000 - 1, timezone);
    expect(today.requests[0]).toMatchObject({ label: '01:00', left: 0 });
    today.ticks.forEach((tick, i) => expect(tick.x).toBeCloseTo(x[i]));
  });

  it('requires at least two elapsed hours and two active buckets before projecting today', () => {
    const earlySingle = series(['2026-03-10T16:00:00Z'], [3_130_000]);
    const at0055 = buildStatSeries(earlySingle, { range: 'today' }, Date.parse('2026-03-11T00:55:00+08:00'), 'Asia/Shanghai');
    expect(at0055.isToday).toBe(true);
    expect(at0055.projection).toBeNull();

    const earlyTwo = series(['2026-03-10T16:00:00Z', '2026-03-10T17:00:00Z'], [1_000_000, 2_000_000]);
    const at0159 = buildStatSeries(earlyTwo, { range: 'today' }, Date.parse('2026-03-11T01:59:00+08:00'), 'Asia/Shanghai');
    expect(at0159.isToday).toBe(true);
    expect(at0159.projection).toBeNull();

    const lateSingle = series(['2026-03-11T00:00:00Z'], [3_130_000]);
    const at1130Single = buildStatSeries(lateSingle, { range: 'today' }, Date.parse('2026-03-11T11:30:00+08:00'), 'Asia/Shanghai');
    expect(at1130Single.isToday).toBe(true);
    expect(at1130Single.projection).toBeNull();

    const at0200Two = buildStatSeries(earlyTwo, { range: 'today' }, Date.parse('2026-03-11T02:00:00+08:00'), 'Asia/Shanghai');
    expect(at0200Two.isToday).toBe(true);
    expect(at0200Two.projection).toBeCloseTo(36_000_000);

    const yesterday = buildStatSeries(earlyTwo, { range: 'yesterday' }, noon + 86_400_000, 'Asia/Shanghai');
    expect(yesterday.isToday).toBe(false);
    expect(yesterday.projection).toBeNull();
  });

  it('tracks contiguous slot indices on cache points so idle gaps split into separate segments', () => {
    const gapped: UsageOverviewSeries = {
      buckets: [
        '2026-11-24T16:00:00Z',
        '2026-11-24T17:00:00Z',
        '2026-11-25T01:00:00Z',
        '2026-11-25T03:00:00Z',
        '2026-11-25T04:00:00Z',
      ],
      tokens: [100, 120, 80, 90, 110],
      requests: [1, 1, 1, 1, 1],
      rpm: [1, 1, 1, 1, 1],
      tpm: [10, 10, 10, 10, 10],
      cost: [1, 1, 1, 1, 1],
      cache_read_rate: [95, 99, 79, 88, 92],
    };
    const data = buildStatSeries(gapped, { range: 'yesterday' }, Date.parse('2026-11-26T12:00:00+08:00'), 'Asia/Shanghai');
    expect(data.cache.map(p => [p.label, p.slotIndex])).toEqual([
      ['00:00', 0],
      ['01:00', 1],
      ['09:00', 9],
      ['11:00', 11],
      ['12:00', 12],
    ]);
  });
});
