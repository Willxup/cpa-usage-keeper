import { describe, expect, it } from 'vitest';
import { getCurrentOverviewUsage, getOverviewDisplayLoading } from '../overview';

describe('shared usage overview helpers', () => {
  it('keeps loading visible only while the overview has no usage payload', () => {
    expect(getOverviewDisplayLoading({ loading: true, hasUsage: false })).toBe(true);
    expect(getOverviewDisplayLoading({ loading: true, hasUsage: true })).toBe(false);
  });

  it('keeps stale overview responses away from range-scoped panels', () => {
    const usage = { summary: { daily_average_requests: 12 } };

    expect(getCurrentOverviewUsage(usage, '24h::', '7d::')).toBeNull();
    expect(getCurrentOverviewUsage(usage, '7d::', '7d::')).toBe(usage);
  });

  it('returns null before any overview response has been loaded for the current query', () => {
    expect(getCurrentOverviewUsage({ summary: {} }, '7d::', null)).toBeNull();
    expect(getCurrentOverviewUsage(null, '7d::', '7d::')).toBeNull();
  });
});
