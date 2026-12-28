import { useEffect, useCallback, useMemo } from 'react';
import { ApiError, isUsageRangeBoundsConflict } from '@/lib/api';
import type { UsageCustomRangeUnit, UsageOverviewResponse, UsageOverviewUsageSnapshot, UsageTimeRange } from '@/lib/types';
import { buildUsageStatsQueryKey, USAGE_STATS_STALE_TIME_MS, useUsageStatsStore } from '@/stores';
import { getCurrentOverviewUsage } from '@/utils/usage/overview';
import { buildUsageRangeQuery, normalizeUsageRange } from '@/utils/usage/rangeQuery';

export type UsagePayload = Partial<UsageOverviewUsageSnapshot>;

export interface UseUsageDataReturn {
  usage: UsageOverviewResponse | null;
  currentUsage: UsageOverviewResponse | null;
  loading: boolean;
  error: string;
  lastRefreshedAt: number | null;
  loadUsage: (onLoaded?: (response: UsageOverviewResponse) => void) => Promise<void>;
}

export interface UseUsageDataOptions {
  onAuthRequired?: () => void;
  range?: UsageTimeRange;
  customUnit?: UsageCustomRangeUnit;
  customStart?: string;
  customEnd?: string;
  enabled?: boolean;
  apiKeyId?: string;
  onRangeBoundsConflict?: (error: unknown) => boolean;
}

export const normalizeUsageOverviewRange = normalizeUsageRange;

export function useUsageData(options: UseUsageDataOptions = {}): UseUsageDataReturn {
  const { onAuthRequired, onRangeBoundsConflict, range = '8h', customUnit, customStart, customEnd, enabled = true, apiKeyId } = options;
  const usage = useUsageStatsStore((state) => state.usage);
  const loading = useUsageStatsStore((state) => state.loading);
  const storeError = useUsageStatsStore((state) => state.error);
  const lastRefreshedAt = useUsageStatsStore((state) => state.lastRefreshedAt);
  const lastQueryKey = useUsageStatsStore((state) => state.lastQueryKey);
  const lastErrorQueryKey = useUsageStatsStore((state) => state.lastErrorQueryKey);
  const loadUsageStats = useUsageStatsStore((state) => state.loadUsageStats);

  const rangeQuery = useMemo(
    () => buildUsageRangeQuery({ range, customUnit, customStart, customEnd }),
    [customEnd, customStart, customUnit, range],
  );

  const loadUsage = useCallback(async (onLoaded?: (response: UsageOverviewResponse) => void) => {
    if (!rangeQuery.valid) return;
    try {
      await loadUsageStats({
        onLoaded,
        force: true,
        staleTimeMs: USAGE_STATS_STALE_TIME_MS,
        range: rangeQuery.range,
        unit: rangeQuery.unit,
        start: rangeQuery.start,
        end: rangeQuery.end,
        apiKeyId,
      });
    } catch (error) {
      if (isUsageRangeBoundsConflict(error) && onRangeBoundsConflict?.(error)) {
        return;
      }
      if (error instanceof ApiError && error.status === 401) {
        onAuthRequired?.();
      }
      throw error;
    }
  }, [apiKeyId, loadUsageStats, onAuthRequired, onRangeBoundsConflict, rangeQuery]);

  useEffect(() => {
    if (!enabled || !rangeQuery.valid) {
      return;
    }
    void loadUsageStats({
      // 进入页面或重新启用时读取服务端最新已存费用，不以本地60秒缓存代替刷新。
      force: true,
      staleTimeMs: USAGE_STATS_STALE_TIME_MS,
      range: rangeQuery.range,
      unit: rangeQuery.unit,
      start: rangeQuery.start,
      end: rangeQuery.end,
      apiKeyId,
    }).catch((error) => {
      if (isUsageRangeBoundsConflict(error) && onRangeBoundsConflict?.(error)) {
        return;
      }
      if (error instanceof ApiError && error.status === 401) {
        onAuthRequired?.();
      }
    });
  }, [apiKeyId, enabled, loadUsageStats, onAuthRequired, onRangeBoundsConflict, rangeQuery]);

  const currentQueryKey = rangeQuery.valid ? buildUsageStatsQueryKey(rangeQuery, apiKeyId) : null;

  return {
    usage,
    currentUsage: getCurrentOverviewUsage(usage, currentQueryKey, lastQueryKey),
    loading,
    error: lastErrorQueryKey === currentQueryKey ? storeError : '',
    lastRefreshedAt,
    loadUsage,
  };
}
