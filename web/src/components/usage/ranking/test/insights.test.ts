import { describe, expect, it } from 'vitest';
import { dateRange, formatInsight, inclusiveEnd, parseInsights, sortedModels, valueOf } from '../insights';
import { insightsSample } from './insightsSample';

describe('public ranking insights', () => {
  it('includes today-only models and compares unrounded counters beyond JS integer precision', () => {
    const raw = insightsSample('day');
    const [older, live] = raw.series;
    older.total_tokens[29] = '9007199254740992';
    older.total_tokens[30] = '0';
    live.total_tokens[30] = '9007199254740993';
    const data = parseInsights(raw, 'day');
    expect(sortedModels(data, 'usage').map(s => s.model)).toEqual(['today-only', 'alpha']);
    expect(data.models[1].sum?.total_tokens).toBe(9007199254740993n);
    expect(data.models[1].previous).toBeNull();
    expect(data.models[0].previous?.total_tokens).toBe(10n);
  });

  it('uses the last 30 UTC dates for display but the 30 complete dates for comparison', () => {
    const raw = insightsSample('day');
    raw.data_since = raw.starts[0];
    for (const row of [raw.total, ...raw.series]) {
      for (const column of Object.values(row)) if (Array.isArray(column)) column[0] = column[29];
    }
    raw.series[0].total_tokens[0] = '9999';
    raw.total.total_tokens[0] = '9999';
    const expired = structuredClone(raw.series[0]);
    expired.model = 'outside';
    for (const column of Object.values(expired)) if (Array.isArray(column)) column.fill(column[1], 1);
    raw.series.push(expired);
    const data = parseInsights(raw, 'day');
    expect(data.starts).toEqual(raw.starts.slice(1));
    expect(data.final).toEqual(raw.final.slice(1));
    expect(data.total.buckets).toHaveLength(30);
    expect(data.total.sum?.total_tokens).toBe(300n);
    expect(data.total.buckets[29]?.total_tokens).toBe(210n);
    expect(sortedModels(data, 'usage').map(row => row.model)).toEqual(['today-only', 'alpha']);
    expect(data.models[0].sum?.total_tokens).toBe(100n);
    expect(data.models[0].complete?.total_tokens).toBe(10089n);
    expect(data.models[0].previous?.total_tokens).toBe(10n);
    raw.starts.shift();
    expect(() => parseInsights(raw, 'day')).toThrow();
  });

  it('weights rates and durations by their own denominators; unknown and zero are distinct', () => {
    const raw = insightsSample('day');
    raw.series[0].total_tokens[1] = null;
    const data = parseInsights(raw, 'day');
    const [a, b] = data.models;
    expect(valueOf(a.sum, 'success')).toBe(90);
    expect(valueOf(a.sum, 'cache')).toBe(80);
    expect(valueOf(a.sum, 'ttft')).toBeCloseTo(150.025);
    expect(valueOf(a.sum, 'latency')).toBeCloseTo(301);
    expect(valueOf(a.sum, 'cost')).toBe(0.3);
    expect(valueOf(a.buckets[0], 'usage')).toBeNull();
    expect(valueOf(a.buckets[1], 'usage')).toBe(0);
    expect(valueOf(a.buckets[1], 'success')).toBeNull();
    expect(valueOf(b.sum, 'cost')).toBeNull();
    expect(formatInsight(valueOf(b.sum, 'cost'), 'cost')).toBe('—');
    expect(sortedModels(data, 'ttft')[0].model).toBe('alpha');
  });

  it('uses UTC boundaries across year and month changes and rejects mismatched series', () => {
    const raw = insightsSample('week');
    const data = parseInsights(raw, 'week');
    expect(dateRange(data.starts[0], data.today)).toBe('25/12/08–26/12/12 UTC');
    expect(inclusiveEnd('2024-03-01')).toBe('2024-02-29');
    expect(() => parseInsights(raw, 'day')).toThrow();
    raw.series[0].ttft_samples.pop();
    expect(() => parseInsights(raw, 'week')).toThrow();
  });
});
