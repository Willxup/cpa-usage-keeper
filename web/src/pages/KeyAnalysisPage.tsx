import { useChartRefresh } from '@/components/usage/charts/chartLifecycle';
import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { ApiError, fetchKeyAnalysis, fetchKeyAnalysisLatency, isCostsBusy, isUsageRangeBoundsConflict } from '@/lib/api';
import type { AnalysisLatencyDiagnostics, AnalysisResponse, AuthSessionAPIKeySummary, UsageCustomRange, UsageTimeRange } from '@/lib/types';
import { AnalysisPanel, TimeRangeControl } from '@/components/usage';
import { RefreshStatusChip, resolveRefreshStatus } from '@/components/usage/RefreshStatusChip';
import type { ModelSpeedRefreshSignal } from '@/components/usage/model-speed/modelSpeedAnimation';
import { KeyViewerShell, type KeyViewerPageProps } from '@/features/key-viewer/KeyViewerShell';
import { useMediaQuery } from '@/hooks/useMediaQuery';
import { buildUsageStatsQueryKey, useThemeStore } from '@/stores';
import {
  clampStoredUsageRangeStateToCurrentBounds,
  resolveUsageRangeRecoveryTimeZone,
  type StoredUsageRangeState,
} from '@/utils/usage/customRange';
import { buildUsageRangeQuery } from '@/utils/usage/rangeQuery';
import { loadKeyViewerTimeRange, persistKeyViewerTimeRange } from '@/features/key-viewer/timeRange';

const loadTimeRange = (): StoredUsageRangeState => {
  return loadKeyViewerTimeRange();
};

export type KeyAnalysisPageProps = KeyViewerPageProps;

export function KeyAnalysisPage({ apiKey, rankingEnabled, onNavigate, onAuthRequired }: KeyAnalysisPageProps) {
  const { t } = useTranslation();
  const isMobile = useMediaQuery('(max-width: 768px)');
  const resolvedTheme = useThemeStore((state) => state.resolvedTheme);
  const isDark = resolvedTheme === 'dark';
  const [timeRangeState, setTimeRangeState] = useState<StoredUsageRangeState>(loadTimeRange);
  const { range: timeRange, customRange } = timeRangeState;
  const [analysis, setAnalysis] = useState<AnalysisResponse | null>(null);
  const [analysisLoading, setAnalysisLoading] = useState(false);
  const [analysisError, setAnalysisError] = useState('');
  const [latency, setLatency] = useState<AnalysisLatencyDiagnostics | null>(null);
  const [latencyLoading, setLatencyLoading] = useState(false);
  const [latencyError, setLatencyError] = useState('');
  const [manualRefreshLoading, setManualRefreshLoading] = useState(false);
  const [chartRefresh, markChartLoaded] = useChartRefresh();
  const [latencyRefresh, markLatencyLoaded] = useChartRefresh();
  const loadedLatencyScopeRef = useRef<string | null>(null);
  const [modelSpeedRefresh, setModelSpeedRefresh] = useState<ModelSpeedRefreshSignal>();
  const requestControllerRef = useRef<AbortController | null>(null);
  const loadedAnalysisScopeRef = useRef<{ rangeKey: string; apiKey?: AuthSessionAPIKeySummary } | null>(null);
  const analysisTimeZoneRef = useRef(timeRangeState.timeZone);
  const usageRangeQuery = useMemo(() => buildUsageRangeQuery({
    range: timeRange,
    customUnit: customRange?.unit,
    customStart: customRange?.start,
    customEnd: customRange?.end,
  }), [customRange?.end, customRange?.start, customRange?.unit, timeRange]);
  const rangeKey = usageRangeQuery.valid ? buildUsageStatsQueryKey(usageRangeQuery) : null;
  // 同范围、同 Viewer 的刷新可保留已展示金额；切换范围或账号时立即隐藏旧结果。
  const currentAnalysis = rangeKey && loadedAnalysisScopeRef.current?.rangeKey === rangeKey && loadedAnalysisScopeRef.current.apiKey === apiKey ? analysis : null;
  const rangeTimeZone = currentAnalysis?.timezone ?? timeRangeState.timeZone;

  const recoverRangeBoundsConflict = useCallback((error: unknown) => {
    if (!isUsageRangeBoundsConflict(error)) return false;
    const timeZone = resolveUsageRangeRecoveryTimeZone(timeRangeState, analysisTimeZoneRef.current)?.trim();
    if (!timeZone) return false;
    const nextState = clampStoredUsageRangeStateToCurrentBounds(timeRangeState, {
      nowMs: Date.now(),
      timeZone,
    });
    if (nextState === timeRangeState) return false;
    setTimeRangeState(nextState);
    return true;
  }, [timeRangeState]);

  const handleTimeRangeChange = useCallback((range: UsageTimeRange, nextCustomRange?: UsageCustomRange) => {
    let nextState: StoredUsageRangeState;
    if (range === 'custom' && nextCustomRange) {
      nextState = { range, customRange: nextCustomRange, timeZone: rangeTimeZone };
    } else {
      nextState = { ...timeRangeState, range };
    }
    setTimeRangeState(nextState);
    // 切换页面可能紧接着发生，先同步写入共享缓存，再等待状态 effect。
    persistKeyViewerTimeRange(nextState);
  }, [rangeTimeZone, timeRangeState]);

  const loadAnalysis = useCallback(async (replaySpeed = false) => {
    if (!usageRangeQuery.valid) return;
    requestControllerRef.current?.abort();
    const controller = new AbortController();
    requestControllerRef.current = controller;
    setAnalysisLoading(true);
    // 用户重试时保留上次错误直到成功；切换范围触发的加载不带走旧错误。
    if (!replaySpeed) setAnalysisError('');
    setLatencyLoading(true);
    if (!replaySpeed) setLatencyError('');
    const scope = JSON.stringify([rangeKey, apiKey?.id]);
    const sameLatencyScope = loadedLatencyScopeRef.current === scope;
    if (!sameLatencyScope) setLatency(null);

    // 主 Analysis 与 Latency 同时加载，但分别更新状态，避免一个慢请求阻塞另一块内容。
    const coreRequest = fetchKeyAnalysis(usageRangeQuery, controller.signal).then((response) => {
      if (requestControllerRef.current !== controller) return;
      // 项目时区只作为后续 409 恢复依据，不参与当前请求 callback 身份，避免响应触发重复加载。
      analysisTimeZoneRef.current = response.timezone;
      loadedAnalysisScopeRef.current = { rangeKey: rangeKey!, apiKey };
      setAnalysis(response);
      setAnalysisError('');
      if (replaySpeed) markChartLoaded(response);
      const speed = response.model_speed;
      if (replaySpeed && speed) setModelSpeedRefresh((previous) => ({ source: speed, revision: (previous?.revision ?? 0) + 1 }));
      setAnalysisLoading(false);
    }, (error: unknown) => {
      if (controller.signal.aborted || requestControllerRef.current !== controller) return;
      setAnalysisLoading(false);
      if (recoverRangeBoundsConflict(error)) return;
      if (error instanceof ApiError && error.status === 401) {
        onAuthRequired?.();
        return;
      }
      setAnalysisError(isCostsBusy(error) ? 'COSTS_BUSY' : 'KEY_ANALYSIS_LOAD_FAILED');
    });
    const latencyRequest = fetchKeyAnalysisLatency(usageRangeQuery, controller.signal).then((response) => {
      if (requestControllerRef.current !== controller) return;
      loadedLatencyScopeRef.current = scope;
      setLatency(response);
      setLatencyError('');
      if (replaySpeed) markLatencyLoaded(response);
      setLatencyLoading(false);
    }, (error: unknown) => {
      if (controller.signal.aborted || requestControllerRef.current !== controller) return;
      setLatencyLoading(false);
      if (recoverRangeBoundsConflict(error)) return;
      if (error instanceof ApiError && error.status === 401) {
        onAuthRequired?.();
        return;
      }
      setLatencyError(isCostsBusy(error) ? 'COSTS_BUSY' : 'KEY_ANALYSIS_LATENCY_LOAD_FAILED');
    });
    await Promise.all([coreRequest, latencyRequest]);
    if (requestControllerRef.current === controller) {
      requestControllerRef.current = null;
    }
  }, [apiKey, onAuthRequired, rangeKey, recoverRangeBoundsConflict, usageRangeQuery, markChartLoaded, markLatencyLoaded]);

  useEffect(() => {
    void loadAnalysis();
    return () => {
      requestControllerRef.current?.abort();
      requestControllerRef.current = null;
    };
  }, [loadAnalysis]);

  useEffect(() => {
    persistKeyViewerTimeRange(timeRangeState);
  }, [timeRangeState]);

  const handleManualRefresh = useCallback(async () => {
    if (manualRefreshLoading) return;
    setManualRefreshLoading(true);
    try {
      await loadAnalysis(true);
    } finally {
      setManualRefreshLoading(false);
    }
  }, [loadAnalysis, manualRefreshLoading]);

  const currentLatency = loadedLatencyScopeRef.current === JSON.stringify([rangeKey, apiKey?.id]) ? latency : null;
  const refreshStatus = resolveRefreshStatus([analysisError, latencyError]);
  // 各区块独立显示加载状态，避免整页遮罩盖住已经返回的结果。
  const panelLoading = !currentAnalysis && (analysisLoading || analysisError === 'COSTS_BUSY');

  return (
    <KeyViewerShell
      rankingEnabled={rankingEnabled}
      activePage="analysis"
      apiKey={apiKey}
      filters={[<TimeRangeControl key="range" value={timeRange} customRange={customRange} timeZone={rangeTimeZone} onChange={handleTimeRangeChange} ariaLabel={t('usage_stats.range_filter')} labelInsideTrigger />]}
      onRefresh={() => void handleManualRefresh()}
      refreshing={manualRefreshLoading}
      status={refreshStatus && <RefreshStatusChip status={refreshStatus} />}
      onNavigate={onNavigate}
      onAuthRequired={onAuthRequired}
    >
      <AnalysisPanel
        analysis={currentAnalysis}
        loading={panelLoading}
        failed={Boolean(analysisError) && analysisError !== 'COSTS_BUSY'}
        latencyDiagnostics={currentLatency}
        latencyLoading={latencyLoading || (latencyError === 'COSTS_BUSY' && !currentLatency)}
        latencyFailed={Boolean(latencyError) && latencyError !== 'COSTS_BUSY'}
        isDark={isDark}
        isMobile={isMobile}
        compositionDimensions={['model']}
        modelSpeedPreferenceScope={apiKey?.id ? `key-viewer:${apiKey.id}` : null}
        modelSpeedQueryKey={JSON.stringify([rangeKey, apiKey?.id ?? null])}
        modelSpeedRefreshSignal={modelSpeedRefresh}
        chartRefreshSignal={chartRefresh}
        latencyRefreshSignal={latencyRefresh}
      />
    </KeyViewerShell>
  );
}
