import { describe, expect, it } from 'vitest';
import { formatRankingCount, formatRankingDuration, formatRankingUTC } from '../formatRankingMetrics';

describe('ranking metrics', () => {
  it.each([['999', '999'], ['1000', '1.00 K'], ['999994', '999.99 K'], ['999995', '1.00 M'], ['999995000', '1.00 B'], ['9007199254740993', '9007199.25 B'], [null, '—']])('formats %s as %s', (input, expected) => {
    expect(formatRankingCount(input).text).toBe(expected);
  });
  it('keeps low bits in the exact count even beyond safe integers', () => {
    expect(formatRankingCount('9007199254740993').exact).toBe('9,007,199,254,740,993');
  });
  it.each([[null, '—'], ['0.00', '0 ms'], ['0.25', '<1 ms'], ['320.50', '321 ms'], ['1850', '1.85 s'], ['65000', '1 m 05 s'], ['3660000', '1 h 01 m'], ['90000000', '1 d 01 h']])('formats duration %s', (input, expected) => {
    expect(formatRankingDuration(input)).toBe(expected);
  });
  it('always shows cache timestamps in UTC', () => {
    expect(formatRankingUTC('2026-11-25T03:14:15+08:00')).toBe('2026-11-24 19:14 UTC');
    expect(formatRankingUTC(null)).toBe('—');
  });
});
