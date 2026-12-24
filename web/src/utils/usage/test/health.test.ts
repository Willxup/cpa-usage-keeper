import { describe, expect, it } from 'vitest';
import { calculateHealthActivityLevel, healthGreenThreshold } from '../health';

describe('healthGreenThreshold', () => {
  it('raises the green threshold with request volume and caps it at 99 percent', () => {
    expect(healthGreenThreshold(1)).toBe(0.9);
    expect(healthGreenThreshold(10)).toBe(0.9);
    expect(healthGreenThreshold(100)).toBeCloseTo(0.945, 10);
    expect(healthGreenThreshold(1_000)).toBe(0.99);
    expect(healthGreenThreshold(10_000)).toBe(0.99);
  });
});

describe('calculateHealthActivityLevel', () => {
  it.each([
    [-1, -1, 0], [0, 0, 0], [49, 51, 1], [50, 50, 2], [64, 36, 2],
    [65, 35, 3], [79, 21, 3], [4, 1, 4], [90, 10, 4], [989, 11, 4],
    [9, 1, 5], [95, 5, 5], [990, 10, 5],
  ])('assigns %i successes and %i failures to level %i', (success, failure, level) => {
    expect(calculateHealthActivityLevel(success, failure)).toBe(level);
  });
});
