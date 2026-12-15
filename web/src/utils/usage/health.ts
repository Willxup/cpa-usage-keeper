// 样本越多，对绿色状态的成功率要求越高；10 次以内以 90% 为基线，1000 次后封顶 99%。
export function healthGreenThreshold(total: number): number {
  return Math.min(0.99, 0.9 + 0.045 * Math.max(0, Math.log10(total / 10)));
}

export const HEALTH_LEVEL_COLORS = [
  '#ef4444',
  '#f97316',
  '#facc15',
  '#84cc16',
  '#22c55e',
] as const;

export function calculateHealthActivityLevel(successCount: number, failureCount: number): number {
  const success = Number.isFinite(successCount) && successCount > 0 ? successCount : 0;
  const failure = Number.isFinite(failureCount) && failureCount > 0 ? failureCount : 0;
  const total = success + failure;
  if (total === 0) return 0;
  const rate = success / total;
  if (rate < 0.5) return 1;
  if (rate < 0.65) return 2;
  if (rate < 0.8) return 3;
  if (rate < healthGreenThreshold(total)) return 4;
  return 5;
}

export function healthLevelColor(successCount: number, failureCount: number): string | undefined {
  const level = calculateHealthActivityLevel(successCount, failureCount);
  return level > 0 ? HEALTH_LEVEL_COLORS[level - 1] : undefined;
}
