import { ChartLifecycleProvider, useChartRefresh, type ChartRefreshSignal } from '@/components/usage/charts/chartLifecycle';
import { CredentialFirstRevealContext, useFirstRevealGate, useFirstRevealRegistry } from '@/components/usage/FirstRevealMotion';
import { CredentialEditModal } from '@/components/usage/credentials/CredentialEditModal';
import type { SubscriptionRenewal } from '@/components/usage/credentials/CredentialSubscriptionTimer';
import { UsageComparisonCharts } from '@/components/usage/UsageComparisonCharts';
import type { ModelSpeedRefreshSignal } from '@/components/usage/model-speed/modelSpeedAnimation';
import { useState, useMemo, useCallback, useEffect, useRef, type MouseEvent as ReactMouseEvent } from 'react';
import { useTranslation } from 'react-i18next';
import { ApiError, appPath, createUsageEventRequestLogDownloadURL, exportUsageEvents, fetchAnalysis, fetchAnalysisLatency, fetchAnalysisSubscriptionQuotas, fetchAuthSessions, fetchCpaApiKeyOptions, fetchCpaApiKeySettings, fetchStatus, fetchUpdateCheck, fetchUsageEventModelFilterOptions, fetchUsageEventRequestLog, fetchUsageEventSourceFilterOptions, fetchUsageIdentity, fetchVersion, isCostsBusy, isUsageRangeBoundsConflict, logout, revokeAuthSession, updateAuthSessionAlias, updateCpaApiKeyAlias, type UsageEventsExportFormat, type CpaApiKeyOptionsRequest } from '@/lib/api';
import { useScopedAPIKeyOptions } from '@/components/usage/hooks/useScopedAPIKeyOptions';
import { useRequestEventsFeed } from '@/components/usage/useRequestEventsFeed';
import { useRequestSessions } from '@/components/usage/useRequestSessions';
import { RequestSessionsCard } from '@/components/usage/RequestSessionsCard';
import { formatRequestEventTimestamp } from '@/components/usage/RequestEventMetrics';
import { useModelPricingData } from '@/components/usage/hooks/useModelPricingData';
import type { AnalysisLatencyDiagnostics, AnalysisResponse, AuthManagedSessionItem, CpaApiKeyOption, CpaApiKeySettingsResponse, OverviewRealtimeWindow, StatusResponse, SubscriptionQuotaAnalysisResponse, UsageCustomRange, UsageEvent, UsageEventRequestLogResponse, UsageEventsImportResponse, UsageIdentity, UsageSourceFilterOption, UsageTimeRange, VersionResponse } from '@/lib/types';
import { getUsageTabPath, handleUsageTabKeyActivation, resolveInitialUsageTab, shouldHandleUsageNavigation, USAGE_TAB_OPTIONS, type UsageTab } from '@/lib/usageNavigation';
import { LoadingSpinner } from '@/components/ui/LoadingSpinner';
import { LanguageSwitcher } from '@/components/ui/LanguageSwitcher';
import { FormField } from '@/components/ui/FormField';
import { Select } from '@/components/ui/Select';
import { Button } from '@/components/ui/Button';
import { PillSwitcher } from '@/components/ui/PillSwitcher';
import { MainActionButton } from '@/components/ui/MainActionButton';
import { ConfirmModal } from '@/components/ui/ConfirmModal';
import { IconRefreshCw } from '@/components/ui/icons';
import { updateCredentialDetailStats } from '@/components/usage/credentials/credentialViewModels';
import { CREDENTIAL_PAGES_REFRESH_INTERVAL_MS } from '@/components/usage/credentials/useCredentialPages';
import { PricingSettings, type PricingSettingsHandle } from '@/components/usage/pricing/PricingSettings';
import { RankingSection, type RankingHandle } from '@/components/usage/ranking/RankingSection';
import { ModelCatalog, type ModelCatalogHandle } from '@/components/usage/models/ModelCatalog';
import { useModelCatalogData } from '@/components/usage/models/useModelCatalogData';
import { buildCredentialProviderSearch } from '@/components/usage/credentials/credentialProviderFilters';
import { persistCredentialListContentMode, readCredentialListContentMode, type CredentialListContentMode } from '@/components/usage/credentials/credentialListPreferences';
import { useMediaQuery } from '@/hooks/useMediaQuery';
import { useHeaderRefresh } from '@/hooks/useHeaderRefresh';
import { useThemeStore } from '@/stores';
import {
  StatCards,
  RecentActivityPanel,
  OverviewRealtimePanel,
  AnalysisPanel,
  ApiKeySettingsCard,
  SessionSettingsCard,
  CredentialsSection,
  AiProviderCredentialsSection,
  CredentialDetailDrawer,
  CredentialProviderFilterBar,
  TimeRangeControl,
  useUsageData,
  useUsageComparisonsData,
  useRecentActivityWindow,
  useUsageActivityData,
  useOverviewRealtimeData,
  useSparklines,
  useCredentialsTabData,
  type CredentialDetailSelection,
} from '@/components/usage';
import {
  RequestEventsDetailsCard,
  REQUEST_EVENT_COLUMN_IDS,
  normalizeRequestEventColumnOrder,
  normalizeRequestEventVisibleColumnIds,
  type RequestEventColumnId,
} from '@/components/usage/RequestEventsDetailsCard';
import { RequestEventsImportModal } from '@/components/usage/RequestEventsImportModal';
import { clampCustomRangeToCurrentBounds, clampStoredUsageRangeStateToCurrentBounds, parseLegacyCustomRange, parseStoredUsageRangeState, resolveUsageRangeRecoveryTimeZone, serializeUsageRangeState, type StoredUsageRangeState } from '@/utils/usage/customRange';
import { buildUsageRangeQuery } from '@/utils/usage/rangeQuery';
import { getDailyAverageCardUsage, isDailyAverageRange } from '@/utils/usage/overview';
import type { Theme } from '@/types';
import { BrandLink } from '@/components/BrandLink';
import { DashboardHeader } from '@/components/dashboard/DashboardHeader';
import { DashboardToolbar, DASHBOARD_TOOLBAR_FILTER_TRIGGER_CLASS } from '@/components/dashboard/DashboardToolbar';
import { PageShell } from '@/components/dashboard/PageShell';
import { cpamcEmbedSearch, isCPAMCEmbed } from '@/embed/cpamcEmbed';
import styles from './UsagePage.module.scss';

const TIME_RANGE_STORAGE_KEY = 'cli-proxy-usage-time-range-v1';
const LEGACY_CUSTOM_RANGE_STORAGE_KEY = 'cli-proxy-usage-custom-range-v1';
const OVERVIEW_REALTIME_WINDOW_STORAGE_KEY = 'cli-proxy-usage-overview-realtime-window-v1';
const API_KEY_FILTER_STORAGE_KEY = 'cli-proxy-usage-api-key-filter-v1';
export const REQUEST_EVENTS_PREFERENCES_STORAGE_KEY = 'cli-proxy-usage-request-events-preferences-v1';
const DEFAULT_TIME_RANGE: UsageTimeRange = 'today';
const DEFAULT_REALTIME_WINDOW: OverviewRealtimeWindow = '15m';
const THEME_OPTIONS: ReadonlyArray<{ value: Theme; labelKey: string }> = [
  { value: 'white', labelKey: 'usage_stats.theme_light' },
  { value: 'dark', labelKey: 'usage_stats.theme_dark' },
  { value: 'auto', labelKey: 'usage_stats.theme_auto' }
];
type Translate = (key: string) => string;
const USAGE_TAB_LABEL_KEYS: Record<UsageTab, string> = {
  overview: 'usage_stats.tab_overview',
  realtime: 'usage_stats.tab_realtime',
  analysis: 'usage_stats.tab_analysis',
  ranking: 'usage_stats.tab_ranking',
  events: 'usage_stats.tab_events',
  'credentials': 'usage_stats.tab_credentials',
  'ai-provider': 'usage_stats.tab_ai_provider',
  models: 'usage_stats.tab_models',
  settings: 'usage_stats.tab_settings',
};
const USAGE_TAB_STORAGE_KEY = 'cli-proxy-usage-tab-v2';
const REQUEST_EVENTS_DEFAULT_PAGE_SIZE = 50;
const REQUEST_EVENTS_CUSTOM_DAY_RANGE_MAX_DAYS = 90;
// v9 将强关联字段折叠为组合列，并加入 Executor；旧版本直接重置列设置以避免错误折叠。
const REQUEST_EVENTS_PREFERENCES_VERSION = 9;
const ALL_REQUEST_EVENTS_FILTER = '__all__';
const OVERVIEW_AUTO_REFRESH_INTERVAL_MS = 10_000;
const CPA_MANAGEMENT_PAGE = 'management.html';
const ABSOLUTE_HTTP_URL_PATTERN = /^https?:\/\//i;
const EXPLICIT_URL_SCHEME_PATTERN = /^[a-z][a-z\d+.-]*:/i;
const BARE_HOST_WITH_PORT_PATTERN = /^[a-z0-9.-]+:\d+(?:[/?#]|$)/i;

export const getUsageCustomRangeForTab = (
  tab: UsageTab,
  customRange: UsageCustomRange | undefined,
  { nowMs, timeZone }: { nowMs: number; timeZone?: string },
): UsageCustomRange | undefined => {
  const normalizedTimeZone = timeZone?.trim();
  if (tab !== 'events' || !customRange || !normalizedTimeZone) return customRange;
  return clampCustomRangeToCurrentBounds(customRange, {
    nowMs,
    timeZone: normalizedTimeZone,
    maxDayRangeDays: REQUEST_EVENTS_CUSTOM_DAY_RANGE_MAX_DAYS,
  });
};

export const resolveCredentialTimeZone = (
  statusTimeZone?: string,
  usageTimeZone?: string,
): string | undefined => statusTimeZone?.trim() || usageTimeZone?.trim() || undefined;

type AnalysisSectionLoadOptions<TCore, TLatency> = {
  loadCore: () => Promise<TCore>;
  loadLatency: () => Promise<TLatency>;
  onCoreLoaded: (value: TCore) => void;
  onCoreError: (error: unknown) => void;
  onLatencyLoaded: (value: TLatency) => void;
  onLatencyError: (error: unknown) => void;
};

// 两个 Analysis 数据源同时启动，但各自完成后立即更新对应卡片，避免慢接口阻塞快接口展示。
export const loadAnalysisSections = async <TCore, TLatency>({
  loadCore,
  loadLatency,
  onCoreLoaded,
  onCoreError,
  onLatencyLoaded,
  onLatencyError,
}: AnalysisSectionLoadOptions<TCore, TLatency>) => {
  const coreRequest = loadCore().then(onCoreLoaded, onCoreError);
  const latencyRequest = loadLatency().then(onLatencyLoaded, onLatencyError);
  await Promise.all([coreRequest, latencyRequest]);
};

export const getCredentialSectionVisibility = (tab: UsageTab) => ({
  enabled: tab === 'credentials' || tab === 'ai-provider',
  showCredentials: tab === 'credentials',
  showAiProvider: tab === 'ai-provider',
});

export const shouldShowRangeControls = (tab: UsageTab) => tab !== 'ranking' && tab !== 'realtime' && tab !== 'settings' && tab !== 'models' && !getCredentialSectionVisibility(tab).enabled;

export const shouldShowApiKeyFilter = (tab: UsageTab) => tab === 'realtime' || shouldShowRangeControls(tab);

// 恢复出来的 API Key 筛选只有在选项成功加载后才能判定失效；加载中或加载失败时保留选择，避免被空列表误清。
export const shouldResetSelectedApiKeyFilter = (
  selectedApiKeyId: string,
  apiKeyOptions: ReadonlyArray<Pick<CpaApiKeyOption, 'id'>>,
  apiKeyOptionsLoaded: boolean,
) => (
  apiKeyOptionsLoaded
  && selectedApiKeyId !== ''
  && !apiKeyOptions.some((option) => option.id === selectedApiKeyId)
);

export const resolveApiKeyFilterRequestState = (
  selectedApiKeyId: string,
  apiKeyOptions: ReadonlyArray<Pick<CpaApiKeyOption, 'id'>>,
  apiKeyOptionsLoaded: boolean,
  apiKeyOptionsResolved: boolean,
): { ready: boolean; apiKeyId: string } => {
  if (selectedApiKeyId === '') {
    return { ready: true, apiKeyId: '' };
  }
  if (!apiKeyOptionsResolved) {
    return { ready: false, apiKeyId: '' };
  }
  if (apiKeyOptionsLoaded && !apiKeyOptions.some((option) => option.id === selectedApiKeyId)) {
    return { ready: true, apiKeyId: '' };
  }
  return { ready: true, apiKeyId: selectedApiKeyId };
};

export const shouldShowUpdateCheckButton = (versionInfo: Pick<VersionResponse, 'updateCheckEnabled'> | null) => versionInfo?.updateCheckEnabled === true;

export const isUsagePageVisible = (documentRef?: Pick<Document, 'visibilityState'>) => {
  const targetDocument = documentRef ?? (typeof document === 'undefined' ? undefined : document);
  return !targetDocument || targetDocument.visibilityState !== 'hidden';
};

const getBrowserOrigin = () => (typeof window === 'undefined' ? '' : window.location.origin);

const getProtocolForBareHost = (currentOrigin: string) => {
  try {
    return new URL(currentOrigin).protocol;
  } catch {
    return typeof window === 'undefined' ? 'https:' : window.location.protocol;
  }
};

const prepareCPAPublicURL = (rawURL: string, currentOrigin: string) => {
  const trimmed = rawURL.trim();
  if (!trimmed) return '';
  if (ABSOLUTE_HTTP_URL_PATTERN.test(trimmed) || trimmed.startsWith('//') || trimmed.startsWith('/')) {
    return trimmed;
  }
  if (EXPLICIT_URL_SCHEME_PATTERN.test(trimmed) && !BARE_HOST_WITH_PORT_PATTERN.test(trimmed)) {
    return '';
  }
  return `${getProtocolForBareHost(currentOrigin)}//${trimmed}`;
};

export const getBackToCPALinkURL = (
  status: Pick<StatusResponse, 'cpa_public_url'> | null,
  currentOrigin = getBrowserOrigin(),
) => {
  const preparedURL = prepareCPAPublicURL(status?.cpa_public_url ?? currentOrigin, currentOrigin);
  if (!preparedURL) return '';

  try {
    const parsedURL = currentOrigin ? new URL(preparedURL, currentOrigin) : new URL(preparedURL);
    if (!parsedURL.pathname.endsWith(`/${CPA_MANAGEMENT_PAGE}`)) {
      const basePath = parsedURL.pathname.replace(/\/+$/, '');
      parsedURL.pathname = basePath ? `${basePath}/${CPA_MANAGEMENT_PAGE}` : `/${CPA_MANAGEMENT_PAGE}`;
      parsedURL.search = '';
      parsedURL.hash = '';
    }
    return parsedURL.toString();
  } catch {
    return '';
  }
};

type TopNoticeKind = 'success' | 'info' | 'error';

export const getUpdateCheckToastDuration = (kind: TopNoticeKind) => (kind === 'error' ? 6_000 : 4_000);

export const shouldAutoRefreshUsageTab = ({ activeTab }: { activeTab: UsageTab }) => (
  activeTab === 'overview' || activeTab === 'realtime'
);

type RequestEventFilterState = {
  model: string;
  source: string;
  result: string;
};

type RequestEventFilterOptionsState = {
  models: string[];
  sources: UsageSourceFilterOption[];
};

export type RequestEventsPreferences = {
  version: typeof REQUEST_EVENTS_PREFERENCES_VERSION;
  filters: RequestEventFilterState;
  visibleColumnIds: RequestEventColumnId[];
  columnOrder: RequestEventColumnId[];
};

type RequestEventsPreferenceStorage = Pick<Storage, 'getItem' | 'setItem'>;

const DEFAULT_REQUEST_EVENT_FILTERS: RequestEventFilterState = {
  model: ALL_REQUEST_EVENTS_FILTER,
  source: ALL_REQUEST_EVENTS_FILTER,
  result: ALL_REQUEST_EVENTS_FILTER,
};

const buildDefaultRequestEventsPreferences = (): RequestEventsPreferences => ({
  version: REQUEST_EVENTS_PREFERENCES_VERSION,
  filters: { ...DEFAULT_REQUEST_EVENT_FILTERS },
  visibleColumnIds: [...REQUEST_EVENT_COLUMN_IDS],
  columnOrder: [...REQUEST_EVENT_COLUMN_IDS],
});

const isRecord = (value: unknown): value is Record<string, unknown> => (
  typeof value === 'object' && value !== null && !Array.isArray(value)
);


const isRequestEventColumnId = (value: unknown): value is RequestEventColumnId => (
  typeof value === 'string' && (REQUEST_EVENT_COLUMN_IDS as readonly string[]).includes(value)
);

const normalizeRequestEventFilterValue = (value: unknown): string => (
  typeof value === 'string' && value !== '' ? value : ALL_REQUEST_EVENTS_FILTER
);

const normalizeRequestEventResultFilter = (value: unknown): string => (
  value === 'success' || value === 'failed' ? value : ALL_REQUEST_EVENTS_FILTER
);

const normalizeRequestEventPreferenceFilters = (value: unknown): RequestEventsPreferences['filters'] => {
  const filters = isRecord(value) ? value : {};
  // 只恢复仍支持的列表筛选；旧 apiKeyId 不再参与查询，也不覆盖顶部选择。
  return {
    model: normalizeRequestEventFilterValue(filters.model),
    source: normalizeRequestEventFilterValue(filters.source),
    result: normalizeRequestEventResultFilter(filters.result),
  };
};

const normalizeRequestEventPreferenceColumnIds = (value: unknown): RequestEventColumnId[] => {
  if (!Array.isArray(value)) {
    return [...REQUEST_EVENT_COLUMN_IDS];
  }
  return normalizeRequestEventVisibleColumnIds(value.filter(isRequestEventColumnId));
};

const normalizeRequestEventPreferenceColumnOrder = (value: unknown): RequestEventColumnId[] => {
  if (!Array.isArray(value)) {
    return [...REQUEST_EVENT_COLUMN_IDS];
  }
  return normalizeRequestEventColumnOrder(value.filter(isRequestEventColumnId));
};

export const normalizeRequestEventsPreferences = (value: unknown): RequestEventsPreferences => {
  const preferences = isRecord(value) ? value : {};
  const hasCurrentColumnSettings = preferences.version === REQUEST_EVENTS_PREFERENCES_VERSION;
  return {
    version: REQUEST_EVENTS_PREFERENCES_VERSION,
    filters: normalizeRequestEventPreferenceFilters(preferences.filters),
    visibleColumnIds: hasCurrentColumnSettings
      ? normalizeRequestEventPreferenceColumnIds(preferences.visibleColumnIds)
      : [...REQUEST_EVENT_COLUMN_IDS],
    columnOrder: hasCurrentColumnSettings
      ? normalizeRequestEventPreferenceColumnOrder(preferences.columnOrder)
      : [...REQUEST_EVENT_COLUMN_IDS],
  };
};

const getRequestEventsPreferenceStorage = (): RequestEventsPreferenceStorage | null => {
  try {
    if (typeof localStorage === 'undefined') {
      return null;
    }
    return localStorage;
  } catch {
    return null;
  }
};

export const loadRequestEventsPreferences = (
  storage: RequestEventsPreferenceStorage | null = getRequestEventsPreferenceStorage(),
): RequestEventsPreferences => {
  try {
    const raw = storage?.getItem(REQUEST_EVENTS_PREFERENCES_STORAGE_KEY);
    if (!raw) {
      return buildDefaultRequestEventsPreferences();
    }
    return normalizeRequestEventsPreferences(JSON.parse(raw));
  } catch {
    return buildDefaultRequestEventsPreferences();
  }
};

export const saveRequestEventsPreferences = (
  preferences: RequestEventsPreferences,
  storage: RequestEventsPreferenceStorage | null = getRequestEventsPreferenceStorage(),
) => {
  try {
    storage?.setItem(REQUEST_EVENTS_PREFERENCES_STORAGE_KEY, JSON.stringify(normalizeRequestEventsPreferences(preferences)));
  } catch {
    // Ignore storage errors.
  }
};

type RefreshPageDataOptions = {
  refreshActiveTab: () => Promise<void>;
};

type OverviewAutoRefreshDocument = Pick<Document, 'visibilityState' | 'addEventListener' | 'removeEventListener'>;

type OverviewAutoRefreshOptions = {
  enabled: boolean;
  refreshOverview: () => void | Promise<void>;
  onRefreshError?: (error: unknown) => void;
  documentRef?: OverviewAutoRefreshDocument;
  intervalMs?: number;
};

type VersionInfoLoader = (signal: AbortSignal) => Promise<VersionResponse>;

type UsagePageVersionInfoOptions = {
  loadVersion: VersionInfoLoader;
  signal: AbortSignal;
  setVersionInfo: (versionInfo: VersionResponse | null) => void;
  onAuthRequired?: () => void;
};

type RequestLogDownloadGenerationRef = {
  current: number;
};

type UsageEventRequestLogDownloadOptions = {
  eventId: string;
  generationRef: RequestLogDownloadGenerationRef;
  createDownloadURL?: (eventId: string) => Promise<string>;
  triggerDownload?: (url: string) => void;
  setDownloading: (downloading: boolean) => void;
  showDownloadError: (error: unknown) => void;
};

export const loadUsagePageVersionInfo = async ({
  loadVersion,
  signal,
  setVersionInfo,
  onAuthRequired,
}: UsagePageVersionInfoOptions) => {
  try {
    const nextVersionInfo = await loadVersion(signal);
    if (signal.aborted) return;
    setVersionInfo(nextVersionInfo);
  } catch (error) {
    if (signal.aborted) return;
    if (error instanceof ApiError && error.status === 401) {
      onAuthRequired?.();
      return;
    }
    setVersionInfo(null);
  }
};

export const refreshPageData = async ({ refreshActiveTab }: RefreshPageDataOptions) => {
  await refreshActiveTab();
};

export const runUsageEventRequestLogDownload = async ({
  eventId,
  generationRef,
  createDownloadURL = createUsageEventRequestLogDownloadURL,
  triggerDownload = triggerBrowserURLDownload,
  setDownloading,
  showDownloadError,
}: UsageEventRequestLogDownloadOptions) => {
  const normalizedEventId = eventId.trim();
  if (!normalizedEventId) return;
  const generation = generationRef.current;
  setDownloading(true);
  try {
    const downloadURL = await createDownloadURL(normalizedEventId);
    if (generationRef.current !== generation) return;
    triggerDownload(downloadURL);
  } catch (error) {
    if (generationRef.current !== generation) return;
    showDownloadError(error);
  } finally {
    if (generationRef.current === generation) {
      setDownloading(false);
    }
  }
};

export const getOverviewDisplayLoading = ({ loading, hasUsage }: { loading: boolean; hasUsage: boolean }) => loading && !hasUsage;

export const scheduleOverviewAutoRefresh = ({
  enabled,
  refreshOverview,
  onRefreshError,
  documentRef,
  intervalMs = OVERVIEW_AUTO_REFRESH_INTERVAL_MS,
}: OverviewAutoRefreshOptions) => {
  if (!enabled) {
    return () => undefined;
  }

  const targetDocument = documentRef ?? (typeof document === 'undefined' ? undefined : document);
  if (!targetDocument) {
    return () => undefined;
  }

  let timer: ReturnType<typeof setInterval> | undefined;
  const stopTimer = () => {
    if (timer === undefined) return;
    clearInterval(timer);
    timer = undefined;
  };
  const runRefresh = () => {
    Promise.resolve(refreshOverview()).catch((error: unknown) => {
      onRefreshError?.(error);
    });
  };
  const refreshIfVisible = () => {
    if (targetDocument.visibilityState === 'hidden') {
      stopTimer();
      return;
    }
    runRefresh();
  };
  const startTimer = () => {
    if (timer !== undefined) return;
    timer = setInterval(refreshIfVisible, intervalMs);
  };
  const handleVisibilityChange = () => {
    if (targetDocument.visibilityState === 'hidden') {
      stopTimer();
      return;
    }
    runRefresh();
    stopTimer();
    startTimer();
  };

  if (targetDocument.visibilityState !== 'hidden') {
    startTimer();
  }
  targetDocument.addEventListener('visibilitychange', handleVisibilityChange);

  return () => {
    stopTimer();
    targetDocument.removeEventListener('visibilitychange', handleVisibilityChange);
  };
};

export const sanitizeRequestEventFilters = (
  filters: RequestEventFilterState,
  options: RequestEventFilterOptionsState,
  optionsLoaded = true,
): RequestEventFilterState => {
  const result = filters.result === 'success' || filters.result === 'failed'
    ? filters.result
    : ALL_REQUEST_EVENTS_FILTER;
  if (!optionsLoaded) {
    return {
      model: normalizeRequestEventFilterValue(filters.model),
      source: normalizeRequestEventFilterValue(filters.source),
      result,
    };
  }

  const model = filters.model === ALL_REQUEST_EVENTS_FILTER || options.models.includes(filters.model)
    ? filters.model
    : ALL_REQUEST_EVENTS_FILTER;
  const source = filters.source === ALL_REQUEST_EVENTS_FILTER || options.sources.some((option) => option.value === filters.source)
    ? filters.source
    : ALL_REQUEST_EVENTS_FILTER;

  return { model, source, result };
};

interface UsageRangeStorage {
  getItem: (key: string) => string | null;
}

interface UsageRangeMigrationStorage {
  setItem: (key: string, value: string) => void;
  removeItem: (key: string) => void;
}

interface LoadedUsageRangeState {
  state: StoredUsageRangeState;
  pendingLegacyCustomRange: UsageCustomRange | null;
}

export const loadUsageRangeState = (
  storage: UsageRangeStorage | undefined,
  nowMs = Date.now(),
): LoadedUsageRangeState => {
  if (!storage) {
    return { state: { range: DEFAULT_TIME_RANGE }, pendingLegacyCustomRange: null };
  }
  try {
    const rawRange = storage.getItem(TIME_RANGE_STORAGE_KEY);
    const pendingLegacyCustomRange = rawRange?.trim() === 'custom'
      ? parseLegacyCustomRange(storage.getItem(LEGACY_CUSTOM_RANGE_STORAGE_KEY))
      : null;
    return {
      state: parseStoredUsageRangeState(rawRange, { nowMs }),
      pendingLegacyCustomRange,
    };
  } catch {
    return { state: { range: DEFAULT_TIME_RANGE }, pendingLegacyCustomRange: null };
  }
};

export const migrateLegacyUsageRangeState = (
  customRange: UsageCustomRange,
  { nowMs, timeZone }: { nowMs: number; timeZone: string },
): StoredUsageRangeState => clampStoredUsageRangeStateToCurrentBounds({
  range: 'custom',
  customRange,
  timeZone,
}, { nowMs, timeZone });

export const persistMigratedUsageRangeState = (
  storage: UsageRangeMigrationStorage,
  state: StoredUsageRangeState,
): boolean => {
  try {
    storage.setItem(TIME_RANGE_STORAGE_KEY, serializeUsageRangeState(state));
  } catch {
    return false;
  }
  try {
    storage.removeItem(LEGACY_CUSTOM_RANGE_STORAGE_KEY);
  } catch {
    // 新格式已经安全写入，旧键清理失败不影响后续读取。
  }
  return true;
};

const loadTimeRange = (): LoadedUsageRangeState => loadUsageRangeState(
  typeof localStorage === 'undefined' ? undefined : localStorage,
);

export { normalizeUsageTabValue } from '@/lib/usageNavigation';

export const getUsageTabOptions = (
  translate: Translate,
  rankingEnabled = false,
): Array<{ value: UsageTab; label: string }> =>
  USAGE_TAB_OPTIONS.filter((value) => value !== 'ranking' || rankingEnabled).map((value) => ({
    value,
    label: translate(USAGE_TAB_LABEL_KEYS[value]),
  }));

const loadUsageTab = (): UsageTab => {
  let storedTab: unknown = null;
  try {
    if (typeof localStorage !== 'undefined') storedTab = localStorage.getItem(USAGE_TAB_STORAGE_KEY);
  } catch {
    // 忽略存储异常；直达路由不依赖 localStorage 仍可工作。
  }

  return resolveInitialUsageTab(
    typeof window === 'undefined' ? '/' : window.location.pathname,
    typeof window === 'undefined' ? undefined : window.__APP_BASE_PATH__,
    storedTab,
  );
};

const isOverviewRealtimeWindow = (value: unknown): value is OverviewRealtimeWindow => (
  value === '15m' || value === '30m' || value === '60m'
);

const loadRealtimeWindow = (): OverviewRealtimeWindow => {
  try {
    if (typeof localStorage === 'undefined') {
      return DEFAULT_REALTIME_WINDOW;
    }
    const raw = localStorage.getItem(OVERVIEW_REALTIME_WINDOW_STORAGE_KEY);
    return isOverviewRealtimeWindow(raw) ? raw : DEFAULT_REALTIME_WINDOW;
  } catch {
    return DEFAULT_REALTIME_WINDOW;
  }
};

export const API_KEY_FILTER_MAX_LENGTH = 19;
const MAX_API_KEY_FILTER_ID = 9223372036854775807n;

export const normalizeStoredApiKeyFilter = (value: unknown): string => {
  if (typeof value !== 'string') {
    return '';
  }
  const normalized = value.trim();
  if (!/^\d{1,19}$/.test(normalized)) {
    return '';
  }
  const id = BigInt(normalized);
  return id > 0n && id <= MAX_API_KEY_FILTER_ID ? id.toString() : '';
};

const loadSelectedApiKeyId = (): string => {
  try {
    if (typeof localStorage === 'undefined') {
      return '';
    }
    return normalizeStoredApiKeyFilter(localStorage.getItem(API_KEY_FILTER_STORAGE_KEY));
  } catch {
    return '';
  }
};

export const triggerBrowserFileDownload = (blob: Blob, filename: string) => {
  const url = window.URL.createObjectURL(blob);
  const link = document.createElement('a');
  link.href = url;
  link.download = filename;
  document.body.appendChild(link);
  link.click();
  link.remove();
  window.URL.revokeObjectURL(url);
};

export const triggerBrowserURLDownload = (url: string) => {
  const link = document.createElement('a');
  link.href = url;
  link.download = '';
  link.rel = 'noopener';
  document.body.appendChild(link);
  link.click();
  link.remove();
};

export function UsagePage({ onAuthRequired, rankingEnabled = false }: { onAuthRequired?: () => void; rankingEnabled?: boolean }) {
  const { t, i18n } = useTranslation();
  const isMobile = useMediaQuery('(max-width: 768px)');
  const isEmbeddedInCPAMC = isCPAMCEmbed();
  const theme = useThemeStore((state) => state.theme);
  const resolvedTheme = useThemeStore((state) => state.resolvedTheme);
  const setTheme = useThemeStore((state) => state.setTheme);
  const isDark = resolvedTheme === 'dark';
  const [selectedTab, setActiveTab] = useState<UsageTab>(loadUsageTab);
  const activeTab = selectedTab === 'ranking' && !rankingEnabled ? 'overview' : selectedTab;
  const rankingRef = useRef<RankingHandle>(null);
  useEffect(() => {
    if (selectedTab === 'ranking' && !rankingEnabled) {
      window.history.replaceState(null, '', appPath('/') + cpamcEmbedSearch());
      setActiveTab('overview');
    }
  }, [selectedTab, rankingEnabled]);
  const modelCatalog = useModelCatalogData({ enabled: activeTab === 'models', onAuthRequired });
  const modelPricing = useModelPricingData({ enabled: activeTab === 'models', onAuthRequired });
  const pricingSettingsRef = useRef<PricingSettingsHandle | null>(null);
  const modelCatalogRef = useRef<ModelCatalogHandle | null>(null);
  const [loadedTimeRange] = useState(loadTimeRange);
  const pendingLegacyCustomRangeRef = useRef(loadedTimeRange.pendingLegacyCustomRange);
  const [timeRangeState, setTimeRangeState] = useState<StoredUsageRangeState>(loadedTimeRange.state);
  const { range: timeRange, customRange } = timeRangeState;
  const [realtimeWindow, setRealtimeWindow] = useState<OverviewRealtimeWindow>(loadRealtimeWindow);
  const [selectedApiKeyId, setSelectedApiKeyId] = useState(loadSelectedApiKeyId);
  const [apiKeyOptions, setApiKeyOptions] = useState<CpaApiKeyOption[]>([]);
  const discoveredApiKeys = useRef(new Map<string, CpaApiKeyOption>());
  const rememberScopedApiKeys = useCallback((options: CpaApiKeyOption[]) => {
    for (const option of options) discoveredApiKeys.current.set(option.id, option);
    setApiKeyOptions((current) => Array.from(new Map([...current, ...options].map((option) => [option.id, option])).values()));
  }, []);
  const [apiKeyOptionsLoaded, setApiKeyOptionsLoaded] = useState(false);
  const [apiKeyOptionsResolved, setApiKeyOptionsResolved] = useState(false);
  const apiKeyFilterRequestState = resolveApiKeyFilterRequestState(
    selectedApiKeyId,
    apiKeyOptions,
    apiKeyOptionsLoaded,
    apiKeyOptionsResolved,
  );
  const apiKeyFilterReady = apiKeyFilterRequestState.ready;
  const requestApiKeyId = apiKeyFilterRequestState.apiKeyId;
  const [status, setStatus] = useState<StatusResponse | null>(null);
  const [versionInfo, setVersionInfo] = useState<VersionResponse | null>(null);
  const apiKeyOptionsRequestControllerRef = useRef<AbortController | null>(null);
  const credentialSectionVisibility = getCredentialSectionVisibility(activeTab);
  const [rangeBoundsNowMs, setRangeBoundsNowMs] = useState(() => Date.now());
  const activeCustomRange = useMemo(() => getUsageCustomRangeForTab(activeTab, customRange, {
    nowMs: Math.max(rangeBoundsNowMs, Date.now()),
    timeZone: status?.timezone ?? timeRangeState.timeZone,
  }), [activeTab, customRange, rangeBoundsNowMs, status?.timezone, timeRangeState.timeZone]);
  const usageRangeQuery = useMemo(() => buildUsageRangeQuery({
    range: timeRange,
    customUnit: activeCustomRange?.unit,
    customStart: activeCustomRange?.start,
    customEnd: activeCustomRange?.end,
  }), [activeCustomRange?.end, activeCustomRange?.start, activeCustomRange?.unit, timeRange]);
  const {
    request: activityRangeRequest,
    manualWindow: manualActivityWindow,
    setWindow: setActivityWindow,
  } = useRecentActivityWindow(usageRangeQuery);
  const rangeRecoveryTimeZone = resolveUsageRangeRecoveryTimeZone(timeRangeState, status?.timezone);
  const recoverRangeBoundsConflict = useCallback((error: unknown) => {
    if (!isUsageRangeBoundsConflict(error)) return false;
    const timeZone = rangeRecoveryTimeZone?.trim();
    if (!timeZone) return false;
    const nowMs = Date.now();
    const nextState = clampStoredUsageRangeStateToCurrentBounds(timeRangeState, {
      nowMs,
      timeZone,
    });
    if (nextState !== timeRangeState) {
      setTimeRangeState(nextState);
    }
    const nextActiveRange = getUsageCustomRangeForTab(activeTab, nextState.customRange, { nowMs, timeZone });
    if (
      nextActiveRange?.unit === activeCustomRange?.unit
      && nextActiveRange?.start === activeCustomRange?.start
      && nextActiveRange?.end === activeCustomRange?.end
    ) {
      return false;
    }
    setRangeBoundsNowMs(nowMs);
    return true;
  }, [activeCustomRange?.end, activeCustomRange?.start, activeCustomRange?.unit, activeTab, rangeRecoveryTimeZone, timeRangeState]);
  const apiKeyOptionsRequest = useMemo<CpaApiKeyOptionsRequest | null>(() => {
    if (activeTab === 'realtime') return { scope: 'realtime', window: realtimeWindow };
    if (!usageRangeQuery.valid) return null;
    if (activeTab === 'events') return { scope: 'request-events', range: usageRangeQuery };
    if (activeTab === 'overview' || activeTab === 'analysis') return { scope: activeTab, range: usageRangeQuery };
    return null;
  }, [activeTab, realtimeWindow, usageRangeQuery]);
  const scopedApiKeys = useScopedAPIKeyOptions(apiKeyOptionsRequest, rememberScopedApiKeys, onAuthRequired, recoverRangeBoundsConflict);
  const { refresh: refreshScopedApiKeys, invalidate: invalidateScopedApiKeys } = scopedApiKeys;

  const {
    usage,
    currentUsage: currentOverviewUsage,
    loading,
    error,
    loadUsage
  } = useUsageData({
    onAuthRequired,
    range: timeRange,
    customUnit: customRange?.unit,
    customStart: customRange?.start,
    customEnd: customRange?.end,
    enabled: activeTab === 'overview' && apiKeyFilterReady,
    apiKeyId: requestApiKeyId,
    onRangeBoundsConflict: recoverRangeBoundsConflict,
  });
  const {
    comparisons: overviewComparisons,
    loading: comparisonsLoading,
    error: comparisonsError,
    loadComparisons,
  } = useUsageComparisonsData({
    onAuthRequired,
    onRangeBoundsConflict: recoverRangeBoundsConflict,
    enabled: activeTab === 'overview' && usageRangeQuery.valid && apiKeyFilterReady,
    apiKeyId: requestApiKeyId,
    range: timeRange,
    customUnit: activeCustomRange?.unit,
    customStart: activeCustomRange?.start,
    customEnd: activeCustomRange?.end,
  });
  const {
    activity,
    activityMatchesRequest,
    loading: activityLoading,
    error: activityError,
    requestIdentity: activityRequestIdentity,
    loadActivity,
  } = useUsageActivityData({
    viewer: 'admin',
    request: activityRangeRequest,
    apiKeyId: requestApiKeyId,
    enabled: activeTab === 'overview' && usageRangeQuery.valid && apiKeyFilterReady,
    onAuthRequired,
  });
  const activityWindow = manualActivityWindow ?? activity?.window ?? null;
  const activityWindowIsCurrent = manualActivityWindow !== null || activityMatchesRequest;
  const rangeTimeZone = status?.timezone ?? usage?.timezone ?? timeRangeState.timeZone;
  const credentialTimeZone = resolveCredentialTimeZone(status?.timezone, usage?.timezone);
  const handleTimeRangeChange = useCallback((range: UsageTimeRange, nextCustomRange?: UsageCustomRange) => {
    pendingLegacyCustomRangeRef.current = null;
    try {
      localStorage.removeItem(LEGACY_CUSTOM_RANGE_STORAGE_KEY);
    } catch {
      // Ignore storage errors.
    }
    if (range === 'custom' && nextCustomRange) {
      setTimeRangeState({ range, customRange: nextCustomRange, timeZone: rangeTimeZone });
      return;
    }
    setTimeRangeState((current) => ({ ...current, range }));
  }, [rangeTimeZone]);
  const {
    realtime: currentRealtime,
    loading: realtimeLoading,
    error: realtimeError,
    loadRealtime
  } = useOverviewRealtimeData({
    onAuthRequired,
    enabled: activeTab === 'realtime' && apiKeyFilterReady,
    apiKeyId: requestApiKeyId,
    realtimeWindow,
  });
  const [apiKeySettings, setApiKeySettings] = useState<CpaApiKeySettingsResponse | null>(null);
  const [apiKeySettingsLoading, setApiKeySettingsLoading] = useState(false);
  const [apiKeySettingsError, setApiKeySettingsError] = useState('');
  const [apiKeySettingsSavingId, setApiKeySettingsSavingId] = useState<string | null>(null);
  const apiKeySettingsRequestControllerRef = useRef<AbortController | null>(null);
  const [authSessions, setAuthSessions] = useState<AuthManagedSessionItem[]>([]);
  const [authSessionsLoading, setAuthSessionsLoading] = useState(false);
  const [authSessionsError, setAuthSessionsError] = useState('');
  const [authSessionRevokingId, setAuthSessionRevokingId] = useState<string | null>(null);
  const [authSessionAliasSavingId, setAuthSessionAliasSavingId] = useState<string | null>(null);
  const authSessionsRequestControllerRef = useRef<AbortController | null>(null);
  const [statusError, setStatusError] = useState('');
  const [updateCheckLoading, setUpdateCheckLoading] = useState(false);
  const [topNotice, setTopNotice] = useState<{ kind: TopNoticeKind; message: string } | null>(null);
  const [hasNewVersion, setHasNewVersion] = useState(false);
  const [loggingOut, setLoggingOut] = useState(false);
  const [logoutConfirmOpen, setLogoutConfirmOpen] = useState(false);
  const topNoticeTimerRef = useRef<ReturnType<typeof window.setTimeout> | null>(null);
  const [eventsView, setEventsView] = useState<'details' | 'sessions'>('details');
  const [eventsImportVersion, setEventsImportVersion] = useState(0);
  const sessionsFeed = useRequestSessions({
    enabled: activeTab === 'events' && eventsView === 'sessions' && usageRangeQuery.valid && apiKeyFilterReady,
    request: usageRangeQuery,
    apiKeyId: requestApiKeyId,
    importVersion: eventsImportVersion,
    onAuthRequired,
    onRangeBoundsConflict: recoverRangeBoundsConflict,
  });
  const refreshSessions = sessionsFeed.refresh;
  const [initialRequestEventsPreferences] = useState(loadRequestEventsPreferences);
  const [eventsModelOptions, setEventsModelOptions] = useState<string[]>([]);
  const [eventsSourceOptions, setEventsSourceOptions] = useState<UsageSourceFilterOption[]>([]);
  const [eventsModelFilter, setEventsModelFilter] = useState(initialRequestEventsPreferences.filters.model);
  const [eventsSourceFilter, setEventsSourceFilter] = useState(initialRequestEventsPreferences.filters.source);
  const [eventsResultFilter, setEventsResultFilter] = useState(initialRequestEventsPreferences.filters.result);
  const eventsFeed = useRequestEventsFeed({
    enabled: activeTab === 'events' && eventsView === 'details' && usageRangeQuery.valid && apiKeyFilterReady,
    request: usageRangeQuery,
    options: {
      pageSize: REQUEST_EVENTS_DEFAULT_PAGE_SIZE,
      cursorMode: true,
      model: eventsModelFilter === ALL_REQUEST_EVENTS_FILTER ? undefined : eventsModelFilter,
      source: eventsSourceFilter === ALL_REQUEST_EVENTS_FILTER ? undefined : eventsSourceFilter,
      result: eventsResultFilter === ALL_REQUEST_EVENTS_FILTER ? undefined : eventsResultFilter,
      apiKeyId: requestApiKeyId,
    },
    onAuthRequired,
    onRangeBoundsConflict: recoverRangeBoundsConflict,
  });
  const [eventsVisibleColumnIds, setEventsVisibleColumnIds] = useState<RequestEventColumnId[]>(initialRequestEventsPreferences.visibleColumnIds);
  const [eventsColumnOrder, setEventsColumnOrder] = useState<RequestEventColumnId[]>(initialRequestEventsPreferences.columnOrder);
  const [eventsExportingFormat, setEventsExportingFormat] = useState<UsageEventsExportFormat | null>(null);
  const [eventsImportModalOpen, setEventsImportModalOpen] = useState(false);
  const eventsImportedInModalRef = useRef(false);
  const [eventsFilterOptionsLoaded, setEventsFilterOptionsLoaded] = useState(false);
  const [credentialDetailSelection, setCredentialDetailSelection] = useState<CredentialDetailSelection | null>(null);
  const credentialEditFallbackRef = useRef<HTMLInputElement | null>(null);
  const [credentialEditSelection, setCredentialEditSelection] = useState<CredentialDetailSelection | null>(null);
  const [credentialDetailOpen, setCredentialDetailOpen] = useState(false);
  const [credentialPriorityRevision, setCredentialPriorityRevision] = useState(0);
  const credentialDetailRequestRef = useRef<{ id: string; controller: AbortController } | null>(null);
  const [requestLogResponse, setRequestLogResponse] = useState<UsageEventRequestLogResponse | null>(null);
  const [requestLogError, setRequestLogError] = useState('');
  const [requestLogLoadingEventId, setRequestLogLoadingEventId] = useState<string | null>(null);
  const [requestLogDownloading, setRequestLogDownloading] = useState(false);
  const requestLogAccessEnabled = status?.cpa_request_log_access_enabled === true;
  const requestLogDownloadGenerationRef = useRef(0);
  const eventsFilterOptionsRequestControllerRef = useRef<AbortController | null>(null);
  const requestLogControllerRef = useRef<AbortController | null>(null);
  const [manualRefreshLoading, setManualRefreshLoading] = useState(false);
  const [overviewChartRefresh, markOverviewLoaded] = useChartRefresh();
  const [comparisonChartRefresh, markComparisonsLoaded] = useChartRefresh();
  const [chartRefresh, markChartLoaded] = useChartRefresh();
  const [latencyRefresh, markLatencyLoaded] = useChartRefresh();
  const loadedLatencyScopeRef = useRef<string | null>(null);
  const [analysisModelSpeedRefresh, setAnalysisModelSpeedRefresh] = useState<ModelSpeedRefreshSignal>();
  const [realtimeChartRefresh, setRealtimeChartRefresh] = useState<ChartRefreshSignal>();
  const [pageVisible, setPageVisible] = useState(isUsagePageVisible);
  const showTopNotice = useCallback((kind: TopNoticeKind, message: string) => {
    if (topNoticeTimerRef.current !== null) {
      window.clearTimeout(topNoticeTimerRef.current);
    }
    setTopNotice({ kind, message });
    topNoticeTimerRef.current = window.setTimeout(() => {
      setTopNotice(null);
      topNoticeTimerRef.current = null;
    }, getUpdateCheckToastDuration(kind));
  }, []);
  const credentialsData = useCredentialsTabData({
    enabledCredentials: credentialSectionVisibility.showCredentials && pageVisible,
    enabledAiProviders: credentialSectionVisibility.showAiProvider && pageVisible,
    onAuthRequired,
    onNotice: showTopNotice,
    onPrioritySaved: () => setCredentialPriorityRevision((current) => current + 1),
  });
  const refreshCredentials = credentialsData.refresh;
  const getUsageTabHref = useCallback((tab: UsageTab) => {
    let search = tab === activeTab ? window.location.search : cpamcEmbedSearch();
    if (tab === 'credentials' || tab === 'ai-provider') {
      search = buildCredentialProviderSearch(search, tab === 'credentials' ? credentialsData.credentialProviderFilter : credentialsData.aiProviderProviderFilter);
    } else {
      search = cpamcEmbedSearch();
    }
    return appPath(getUsageTabPath(tab)) + search + (tab === activeTab ? window.location.hash : '');
  }, [activeTab, credentialsData.credentialProviderFilter, credentialsData.aiProviderProviderFilter]);
  const activateUsageTab = useCallback((tab: UsageTab) => {
    window.history.replaceState(null, '', getUsageTabHref(tab));
    setActiveTab(tab);
  }, [getUsageTabHref]);
  const handleUsageTabNavigation = useCallback((event: ReactMouseEvent<HTMLAnchorElement>, tab: UsageTab) => {
    // 普通左键保持现有无刷新切换；组合键和中键交给原生链接打开新页面。
    if (!shouldHandleUsageNavigation(event.nativeEvent)) return;
    event.preventDefault();
    activateUsageTab(tab);
  }, [activateUsageTab]);
  useEffect(() => {
    if (activeTab !== 'credentials' && activeTab !== 'ai-provider') return;
    // 无参数入口也固定本标签页的筛选，避免刷新时再次读取其他标签页改过的默认偏好。
    const href = getUsageTabHref(activeTab);
    if (href !== window.location.pathname + window.location.search + window.location.hash) {
      window.history.replaceState(null, '', href);
    }
  }, [activeTab, getUsageTabHref]);
  const [analysisLoading, setAnalysisLoading] = useState(false);
  const [analysisError, setAnalysisError] = useState('');
  const [analysisData, setAnalysisData] = useState<AnalysisResponse | null>(null);
  const analysisLoadedScopeRef = useRef<string | null>(null);
  const analysisQueryKey = JSON.stringify([usageRangeQuery, requestApiKeyId]);
  const visibleAnalysis = analysisLoadedScopeRef.current === analysisQueryKey ? analysisData : null;
  const [analysisLatencyLoading, setAnalysisLatencyLoading] = useState(false);
  const [analysisLatencyError, setAnalysisLatencyError] = useState('');
  const [analysisLatencyData, setAnalysisLatencyData] = useState<AnalysisLatencyDiagnostics | null>(null);
  const analysisRequestControllerRef = useRef<AbortController | null>(null);
  const [subscriptionQuotasLoading, setSubscriptionQuotasLoading] = useState(false);
  const [subscriptionQuotasError, setSubscriptionQuotasError] = useState('');
  const [subscriptionQuotasData, setSubscriptionQuotasData] = useState<SubscriptionQuotaAnalysisResponse | null>(null);
  const subscriptionQuotasRequestControllerRef = useRef<AbortController | null>(null);

  const tabOptions = useMemo(
    () => getUsageTabOptions(t, rankingEnabled),
    [t, rankingEnabled],
  );
  const apiKeySelectOptions = useMemo(
    () => [
      { value: '', label: t('usage_stats.api_key_filter_all') },
      ...scopedApiKeys.options.map((option) => ({ value: option.id, label: option.label })),
      ...(scopedApiKeys.status === 'ready' ? [] : [{ value: '__status__', disabled: true, label: scopedApiKeys.status === 'error' ? t('usage_stats.api_key_options_failed') : t('common.loading') }]),
    ],
    [scopedApiKeys.options, scopedApiKeys.status, t],
  );
  const selectedApiKeyOption = { value: selectedApiKeyId, label: apiKeyOptions.find((option) => option.id === selectedApiKeyId)?.label ?? (selectedApiKeyId || t('usage_stats.api_key_filter_all')) };
  const credentialTypeCountsForProviderFilter = useMemo(() => {
    if (credentialSectionVisibility.showCredentials) return credentialsData.credentialTypeCounts;
    if (credentialSectionVisibility.showAiProvider) return credentialsData.aiProviderTypeCounts;
    return [];
  }, [credentialSectionVisibility.showAiProvider, credentialSectionVisibility.showCredentials, credentialsData.aiProviderTypeCounts, credentialsData.credentialTypeCounts]);
  const activeCredentialProviderFilter = credentialSectionVisibility.showAiProvider ? credentialsData.aiProviderProviderFilter : credentialsData.credentialProviderFilter;
  const setActiveCredentialProviderFilter = credentialSectionVisibility.showAiProvider ? credentialsData.setAiProviderProviderFilter : credentialsData.setCredentialProviderFilter;
  const activeCredentialProviderFilterScope = credentialSectionVisibility.showAiProvider ? 'ai-provider' : 'credentials';
  const themeOptions = useMemo(
    () =>
      THEME_OPTIONS.map((option) => ({
        ...option,
        label: t(option.labelKey)
      })),
    [t]
  );
  const topNoticeToastClassName = topNotice ? (() => {
    if (topNotice.kind === 'error') return styles.updateCheckToastError;
    if (topNotice.kind === 'success') return styles.updateCheckToastSuccess;
    return styles.updateCheckToastInfo;
  })() : '';
  const cpaManagementURL = useMemo(() => getBackToCPALinkURL(status), [status]);

  const loadApiKeyOptions = useCallback(async () => {
    discoveredApiKeys.current.clear();
    apiKeyOptionsRequestControllerRef.current?.abort();
    const controller = new AbortController();
    apiKeyOptionsRequestControllerRef.current = controller;
    setApiKeyOptionsLoaded(false);
    setApiKeyOptionsResolved(false);
    try {
      const response = await fetchCpaApiKeyOptions(controller.signal);
      if (apiKeyOptionsRequestControllerRef.current !== controller) {
        return;
      }
      // 初始名册请求期间发现的新 Key 不被较早的响应覆盖。
      setApiKeyOptions(Array.from(new Map([...(response.options ?? []), ...discoveredApiKeys.current.values()].map((option) => [option.id, option])).values()));
      setApiKeyOptionsLoaded(true);
      setApiKeyOptionsResolved(true);
    } catch (error) {
      if (controller.signal.aborted) {
        return;
      }
      if (apiKeyOptionsRequestControllerRef.current === controller) {
        setApiKeyOptions([]);
        setApiKeyOptionsResolved(true);
      }
      if (error instanceof ApiError && error.status === 401) {
        onAuthRequired?.();
      }
    } finally {
      if (apiKeyOptionsRequestControllerRef.current === controller) {
        apiKeyOptionsRequestControllerRef.current = null;
      }
    }
  }, [onAuthRequired]);

  const loadApiKeySettings = useCallback(async () => {
    apiKeySettingsRequestControllerRef.current?.abort();
    const controller = new AbortController();
    apiKeySettingsRequestControllerRef.current = controller;

    setApiKeySettingsLoading(true);
    setApiKeySettingsError('');
    try {
      const response = await fetchCpaApiKeySettings(controller.signal);
      if (apiKeySettingsRequestControllerRef.current !== controller) {
        return;
      }
      setApiKeySettings({ ...response, items: response.items ?? [] });
    } catch (error) {
      if (controller.signal.aborted) {
        return;
      }
      if (apiKeySettingsRequestControllerRef.current === controller) {
        setApiKeySettings(null);
      }
      if (error instanceof ApiError && error.status === 401) {
        onAuthRequired?.();
        return;
      }
      setApiKeySettingsError(error instanceof Error ? error.message : 'Failed to load CPA API keys');
    } finally {
      if (apiKeySettingsRequestControllerRef.current === controller) {
        setApiKeySettingsLoading(false);
        apiKeySettingsRequestControllerRef.current = null;
      }
    }
  }, [onAuthRequired]);

  const loadAuthSessions = useCallback(async () => {
    authSessionsRequestControllerRef.current?.abort();
    const controller = new AbortController();
    authSessionsRequestControllerRef.current = controller;

    setAuthSessionsLoading(true);
    setAuthSessionsError('');
    try {
      const response = await fetchAuthSessions(controller.signal);
      if (authSessionsRequestControllerRef.current !== controller) {
        return;
      }
      setAuthSessions(response.items ?? []);
    } catch (error) {
      if (controller.signal.aborted) {
        return;
      }
      if (authSessionsRequestControllerRef.current === controller) {
        setAuthSessions([]);
      }
      if (error instanceof ApiError && error.status === 401) {
        onAuthRequired?.();
        return;
      }
      setAuthSessionsError(error instanceof Error ? error.message : 'Failed to load auth sessions');
    } finally {
      if (authSessionsRequestControllerRef.current === controller) {
        setAuthSessionsLoading(false);
        authSessionsRequestControllerRef.current = null;
      }
    }
  }, [onAuthRequired]);

  const handleSaveApiKeyAlias = useCallback(async (id: string, keyAlias: string) => {
    setApiKeySettingsSavingId(id);
    setApiKeySettingsError('');
    try {
      const updated = await updateCpaApiKeyAlias(id, keyAlias);
      setApiKeySettings((current) => current && {
        ...current,
        items: current.items.map((item) => (item.id === updated.id ? { ...item, ...updated } : item)),
      });
      setApiKeyOptions((current) => current.map((item) => (item.id === updated.id ? updated : item)));
      showTopNotice('success', t('usage_stats.api_key_settings_alias_save_success'));
    } catch (error) {
      if (error instanceof ApiError && error.status === 401) {
        onAuthRequired?.();
        throw error;
      }
      setApiKeySettingsError(error instanceof Error ? error.message : 'Failed to update CPA API key alias');
      showTopNotice('error', t('usage_stats.api_key_settings_alias_save_failed'));
      throw error;
    } finally {
      setApiKeySettingsSavingId(null);
    }
  }, [onAuthRequired, showTopNotice, t]);

  const handleRevokeAuthSession = useCallback(async (session: AuthManagedSessionItem) => {
    setAuthSessionRevokingId(session.id);
    setAuthSessionsError('');
    try {
      await revokeAuthSession(session.id);
      showTopNotice('success', t('usage_stats.session_settings_logout_success'));
      if (session.current) {
        onAuthRequired?.();
        return;
      }
      await loadAuthSessions();
    } catch (error) {
      if (error instanceof ApiError && error.status === 401) {
        onAuthRequired?.();
        return;
      }
      setAuthSessionsError(error instanceof Error ? error.message : 'Failed to revoke auth session');
      showTopNotice('error', t('usage_stats.session_settings_logout_failed'));
    } finally {
      setAuthSessionRevokingId(null);
    }
  }, [loadAuthSessions, onAuthRequired, showTopNotice, t]);

  const handleSaveAuthSessionAlias = useCallback(async (id: string, alias: string) => {
    setAuthSessionAliasSavingId(id);
    setAuthSessionsError('');
    try {
      const updated = await updateAuthSessionAlias(id, alias);
      setAuthSessions((current) => current.map((session) => (session.id === updated.id ? { ...session, ...updated } : session)));
      showTopNotice('success', t('usage_stats.session_settings_alias_save_success'));
    } catch (error) {
      if (error instanceof ApiError && error.status === 401) {
        onAuthRequired?.();
      } else {
        setAuthSessionsError(error instanceof Error ? error.message : 'Failed to update auth session alias');
        showTopNotice('error', t('usage_stats.session_settings_alias_save_failed'));
      }
      throw error;
    } finally {
      setAuthSessionAliasSavingId((current) => (current === id ? null : current));
    }
  }, [onAuthRequired, showTopNotice, t]);

  const loadAnalysis = useCallback(async (replaySpeed = false) => {
    if (!usageRangeQuery.valid || !apiKeyFilterReady) return;
    const scope = JSON.stringify([usageRangeQuery, requestApiKeyId]);
    const sameScope = analysisLoadedScopeRef.current === scope;
    const sameLatencyScope = loadedLatencyScopeRef.current === scope;
    analysisRequestControllerRef.current?.abort();
    const controller = new AbortController();
    analysisRequestControllerRef.current = controller;

    setAnalysisLoading(true);
    setAnalysisError('');
    if (!sameScope) setAnalysisData(null);
    setAnalysisLatencyLoading(true);
    setAnalysisLatencyError('');
    if (!sameLatencyScope) setAnalysisLatencyData(null);

    await loadAnalysisSections({
      loadCore: () => fetchAnalysis(usageRangeQuery, controller.signal, requestApiKeyId),
      loadLatency: () => fetchAnalysisLatency(usageRangeQuery, controller.signal, requestApiKeyId),
      onCoreLoaded: (response) => {
        if (analysisRequestControllerRef.current !== controller) return;
        analysisLoadedScopeRef.current = scope;
        setAnalysisData(response);
        if (replaySpeed) markChartLoaded(response);
        const speed = response.model_speed;
        if (replaySpeed && speed) setAnalysisModelSpeedRefresh((previous) => ({ source: speed, revision: (previous?.revision ?? 0) + 1 }));
        setAnalysisLoading(false);
      },
      onCoreError: (error) => {
        if (controller.signal.aborted || analysisRequestControllerRef.current !== controller) return;
        // 同一范围遇到费用维护暂缓时保留已成功显示的金额；换范围则不沿用旧数据。
        if (!sameScope) setAnalysisData(null);
        setAnalysisLoading(false);
        if (recoverRangeBoundsConflict(error)) return;
        if (error instanceof ApiError && error.status === 401) {
          onAuthRequired?.();
          return;
        }
        setAnalysisError(isCostsBusy(error) ? 'COSTS_BUSY'
          : error instanceof Error ? error.message : 'Failed to load usage analysis');
      },
      onLatencyLoaded: (response) => {
        if (analysisRequestControllerRef.current !== controller) return;
        loadedLatencyScopeRef.current = scope;
        setAnalysisLatencyData(response);
        if (replaySpeed) markLatencyLoaded(response);
        setAnalysisLatencyLoading(false);
      },
      onLatencyError: (error) => {
        if (controller.signal.aborted || analysisRequestControllerRef.current !== controller) return;
        if (!sameLatencyScope) setAnalysisLatencyData(null);
        setAnalysisLatencyLoading(false);
        if (recoverRangeBoundsConflict(error)) return;
        if (error instanceof ApiError && error.status === 401) {
          onAuthRequired?.();
          return;
        }
        setAnalysisLatencyError(error instanceof Error ? error.message : 'Failed to load analysis latency');
      },
    });

    if (analysisRequestControllerRef.current === controller) {
      analysisRequestControllerRef.current = null;
    }
  }, [apiKeyFilterReady, onAuthRequired, recoverRangeBoundsConflict, requestApiKeyId, usageRangeQuery, markChartLoaded, markLatencyLoaded]);

  // 订阅限额等效价值按各自周周期独立统计，不随时间范围或 API Key 筛选重拉，也不塞入 loadAnalysisSections。
  const loadSubscriptionQuotas = useCallback(async () => {
    subscriptionQuotasRequestControllerRef.current?.abort();
    const controller = new AbortController();
    subscriptionQuotasRequestControllerRef.current = controller;

    setSubscriptionQuotasLoading(true);
    setSubscriptionQuotasError('');

    try {
      const response = await fetchAnalysisSubscriptionQuotas(controller.signal);
      if (subscriptionQuotasRequestControllerRef.current !== controller) return;
      setSubscriptionQuotasData(response);
    } catch (error) {
      if (controller.signal.aborted || subscriptionQuotasRequestControllerRef.current !== controller) return;
      if (error instanceof ApiError && error.status === 401) {
        onAuthRequired?.();
        return;
      }
      setSubscriptionQuotasError(
        isCostsBusy(error)
          ? 'COSTS_BUSY'
          : error instanceof Error ? error.message : 'SUBSCRIPTION_QUOTAS_LOAD_FAILED',
      );
    } finally {
      if (subscriptionQuotasRequestControllerRef.current === controller) {
        subscriptionQuotasRequestControllerRef.current = null;
        setSubscriptionQuotasLoading(false);
      }
    }
  }, [onAuthRequired]);

  useEffect(() => {
    try {
      if (typeof localStorage === 'undefined' || pendingLegacyCustomRangeRef.current) {
        return;
      }
      localStorage.setItem(TIME_RANGE_STORAGE_KEY, serializeUsageRangeState(timeRangeState));
    } catch {
      // Ignore storage errors.
    }
  }, [timeRangeState]);

  useEffect(() => {
    const pendingLegacyCustomRange = pendingLegacyCustomRangeRef.current;
    const timeZone = rangeTimeZone?.trim();
    if (!pendingLegacyCustomRange || !timeZone) return;

    // 旧版 Custom 日期需要等项目时区到达后再按当前一年边界归一化，期间不覆盖旧存储。
    const migratedState = migrateLegacyUsageRangeState(pendingLegacyCustomRange, {
      nowMs: Date.now(),
      timeZone,
    });
    if (typeof localStorage !== 'undefined' && persistMigratedUsageRangeState(localStorage, migratedState)) {
      pendingLegacyCustomRangeRef.current = null;
    }
    setTimeRangeState(migratedState);
  }, [rangeTimeZone]);

  useEffect(() => {
    try {
      if (typeof localStorage === 'undefined') {
        return;
      }
      localStorage.setItem(OVERVIEW_REALTIME_WINDOW_STORAGE_KEY, realtimeWindow);
    } catch {
      // Ignore storage errors.
    }
  }, [realtimeWindow]);

  useEffect(() => {
    try {
      if (typeof localStorage === 'undefined') {
        return;
      }
      localStorage.setItem(USAGE_TAB_STORAGE_KEY, activeTab);
    } catch {
      // Ignore storage errors.
    }
  }, [activeTab]);

  useEffect(() => {
    try {
      if (typeof localStorage === 'undefined') {
        return;
      }
      localStorage.setItem(API_KEY_FILTER_STORAGE_KEY, selectedApiKeyId);
    } catch {
      // Ignore storage errors.
    }
  }, [selectedApiKeyId]);

  useEffect(() => {
    saveRequestEventsPreferences({
      version: REQUEST_EVENTS_PREFERENCES_VERSION,
      filters: {
        model: eventsModelFilter,
        source: eventsSourceFilter,
        result: eventsResultFilter,
      },
      visibleColumnIds: eventsVisibleColumnIds,
      columnOrder: eventsColumnOrder,
    });
  }, [eventsColumnOrder, eventsModelFilter, eventsResultFilter, eventsSourceFilter, eventsVisibleColumnIds]);

  useEffect(() => {
    // Credentials 列表、quota cache 和 task polling 都跟页面可见性绑定，隐藏页不保持刷新或轮询。
    const syncPageVisible = () => setPageVisible(isUsagePageVisible());
    syncPageVisible();
    if (typeof document === 'undefined') {
      return undefined;
    }
    document.addEventListener('visibilitychange', syncPageVisible);
    return () => {
      document.removeEventListener('visibilitychange', syncPageVisible);
    };
  }, []);

  useEffect(() => {
    const requestController = new AbortController();
    void fetchStatus(requestController.signal)
      .then((nextStatus) => {
        if (requestController.signal.aborted) return;
        setStatus(nextStatus);
        setStatusError(nextStatus.last_error || '');
      })
      .catch((error: unknown) => {
        if (requestController.signal.aborted) return;
        if (error instanceof ApiError && error.status === 401) {
          onAuthRequired?.();
        }
      });
    return () => {
      requestController.abort();
    };
  }, [onAuthRequired]);

  useEffect(() => {
    const requestController = new AbortController();
    void loadUsagePageVersionInfo({
      loadVersion: fetchVersion,
      signal: requestController.signal,
      setVersionInfo,
      onAuthRequired,
    });
    return () => {
      requestController.abort();
    };
  }, [onAuthRequired]);

  useEffect(() => {
    void loadApiKeyOptions();
    return () => {
      apiKeyOptionsRequestControllerRef.current?.abort();
      apiKeyOptionsRequestControllerRef.current = null;
    };
  }, [loadApiKeyOptions]);

  useEffect(() => {
    if (shouldResetSelectedApiKeyFilter(selectedApiKeyId, apiKeyOptions, apiKeyOptionsLoaded)) {
      setSelectedApiKeyId('');
    }
  }, [apiKeyOptions, apiKeyOptionsLoaded, selectedApiKeyId]);

  useEffect(() => {
    if (!shouldShowUpdateCheckButton(versionInfo)) {
      setHasNewVersion(false);
    }
  }, [versionInfo]);

  useEffect(() => () => {
    if (topNoticeTimerRef.current !== null) {
      window.clearTimeout(topNoticeTimerRef.current);
      topNoticeTimerRef.current = null;
    }
  }, []);

  const loadEventFilterOptions = useCallback(async () => {
    eventsFilterOptionsRequestControllerRef.current?.abort();
    const controller = new AbortController();
    eventsFilterOptionsRequestControllerRef.current = controller;
    setEventsFilterOptionsLoaded(false);

    try {
      const [modelResponse, sourceResponse] = await Promise.all([
        fetchUsageEventModelFilterOptions(controller.signal),
        fetchUsageEventSourceFilterOptions(controller.signal),
      ]);
      if (eventsFilterOptionsRequestControllerRef.current !== controller) {
        return;
      }
      setEventsModelOptions(modelResponse.models ?? []);
      setEventsSourceOptions(sourceResponse.sources ?? []);
      setEventsFilterOptionsLoaded(true);
    } catch (error) {
      if (controller.signal.aborted) {
        return;
      }
      if (eventsFilterOptionsRequestControllerRef.current === controller) {
        setEventsModelOptions([]);
        setEventsSourceOptions([]);
        setEventsFilterOptionsLoaded(false);
      }
      if (error instanceof ApiError && error.status === 401) {
        onAuthRequired?.();
      }
    } finally {
      if (eventsFilterOptionsRequestControllerRef.current === controller) {
        eventsFilterOptionsRequestControllerRef.current = null;
      }
    }
  }, [onAuthRequired]);

  const loadEvents = eventsFeed.refresh;
  const loadMoreEvents = eventsFeed.loadMore;
  const setEventsAtTop = eventsFeed.setAtTop;
  const handleEventsModelFilterChange = setEventsModelFilter;
  const handleEventsSourceFilterChange = setEventsSourceFilter;
  const handleEventsResultFilterChange = setEventsResultFilter;

  const handleEventsImportOpen = useCallback(() => {
    eventsImportedInModalRef.current = false;
    setEventsImportModalOpen(true);
  }, []);

  const handleEventsImported = useCallback((result: UsageEventsImportResponse) => {
    if (result.imported_count > 0) {
      eventsImportedInModalRef.current = true;
    }
  }, []);

  const handleEventsImportClose = useCallback(() => {
    const imported = eventsImportedInModalRef.current;
    eventsImportedInModalRef.current = false;
    setEventsImportModalOpen(false);
    if (!imported) return;
    // 有新增时重置明细滚动位置和会话缓存，隐藏的会话列表等下次打开再取首屏。
    setEventsImportVersion((current) => current + 1);
    setEventsAtTop(true);
    invalidateScopedApiKeys();
    void Promise.all([loadEventFilterOptions(), loadEvents()]);
  }, [invalidateScopedApiKeys, loadEventFilterOptions, loadEvents, setEventsAtTop]);

  const handleEventsExport = useCallback(async (format: UsageEventsExportFormat) => {
    if (!usageRangeQuery.valid || !apiKeyFilterReady) return;
    setEventsExportingFormat(format);
    try {
      const file = await exportUsageEvents(usageRangeQuery, format, {
        model: eventsModelFilter === ALL_REQUEST_EVENTS_FILTER ? undefined : eventsModelFilter,
        source: eventsSourceFilter === ALL_REQUEST_EVENTS_FILTER ? undefined : eventsSourceFilter,
        result: eventsResultFilter === ALL_REQUEST_EVENTS_FILTER ? undefined : eventsResultFilter,
        apiKeyId: requestApiKeyId,
      });
      triggerBrowserFileDownload(file.blob, file.filename);
      showTopNotice('success', t('usage_stats.export_success'));
    } catch (error) {
      if (recoverRangeBoundsConflict(error)) return;
      if (error instanceof ApiError && error.status === 401) {
        onAuthRequired?.();
        return;
      }
      if (error instanceof ApiError && error.status === 429) {
        showTopNotice('error', t('usage_stats.export_busy'));
        return;
      }
      showTopNotice('error', t('notification.download_failed'));
    } finally {
      setEventsExportingFormat(null);
    }
  }, [apiKeyFilterReady, eventsModelFilter, eventsResultFilter, eventsSourceFilter, onAuthRequired, recoverRangeBoundsConflict, requestApiKeyId, showTopNotice, t, usageRangeQuery]);

  const handleRequestLogOpen = useCallback(async (event: UsageEvent) => {
    if (!requestLogAccessEnabled) return;
    const eventId = String(event.id ?? '').trim();
    if (!eventId) {
      setRequestLogResponse(null);
      setRequestLogError(t('usage_stats.request_events_log_missing_event'));
      return;
    }
    requestLogControllerRef.current?.abort();
    const controller = new AbortController();
    requestLogControllerRef.current = controller;
    setRequestLogLoadingEventId(eventId);
    setRequestLogResponse(null);
    setRequestLogError('');
    try {
      const response = await fetchUsageEventRequestLog(eventId, controller.signal);
      if (requestLogControllerRef.current !== controller) return;
      setRequestLogResponse(response);
    } catch (error) {
      if (controller.signal.aborted) return;
      if (error instanceof ApiError && error.status === 401) {
        onAuthRequired?.();
        return;
      }
      const missing = error instanceof ApiError && error.status === 404;
      setRequestLogError(
        missing
          ? t('usage_stats.request_events_log_unavailable')
          : t('usage_stats.request_events_log_load_failed')
      );
    } finally {
      if (requestLogControllerRef.current === controller) {
        requestLogControllerRef.current = null;
        setRequestLogLoadingEventId(null);
      }
    }
  }, [onAuthRequired, requestLogAccessEnabled, t]);

  const handleRequestLogClose = useCallback(() => {
    requestLogDownloadGenerationRef.current += 1;
    requestLogControllerRef.current?.abort();
    requestLogControllerRef.current = null;
    setRequestLogLoadingEventId(null);
    setRequestLogResponse(null);
    setRequestLogError('');
    setRequestLogDownloading(false);
  }, []);

  const handleCredentialDetailClose = useCallback(() => {
    handleRequestLogClose();
    setCredentialDetailOpen(false);
  }, [handleRequestLogClose]);

  const handleCredentialDetailOpen = useCallback((selection: CredentialDetailSelection) => {
    setCredentialDetailSelection(selection);
    setCredentialDetailOpen(true);
  }, []);

  const credentialDetailID = credentialDetailSelection?.row.identity.id;
  const refreshCredentialDetail = useCallback(async () => {
    if (!credentialDetailOpen || !credentialDetailID) return;
    credentialDetailRequestRef.current?.controller.abort();
    const request = { id: credentialDetailID, controller: new AbortController() };
    credentialDetailRequestRef.current = request;
    try {
      const updated = await fetchUsageIdentity(request.id, request.controller.signal);
      if (credentialDetailRequestRef.current !== request) return;
      setCredentialDetailSelection((current) => current?.row.identity.id === request.id ? updateCredentialDetailStats(current, updated) : current);
    } catch (error) {
      if (credentialDetailRequestRef.current !== request) return;
      // 自动刷新失败保留最后一次成功的统计，下次轮询继续尝试。
      if (error instanceof ApiError && error.status === 401) onAuthRequired?.();
    } finally {
      if (credentialDetailRequestRef.current === request) credentialDetailRequestRef.current = null;
    }
  }, [credentialDetailID, credentialDetailOpen, onAuthRequired]);

  useEffect(() => {
    if (credentialPriorityRevision > 0) void refreshCredentialDetail();
  }, [credentialPriorityRevision, refreshCredentialDetail]);

  useEffect(() => {
    if (!credentialDetailOpen) return;
    // 详情按稳定 ID 独立刷新，凭证因重置移出当前分页后仍能观察新增用量。
    void refreshCredentialDetail();
    const interval = window.setInterval(() => { void refreshCredentialDetail(); }, CREDENTIAL_PAGES_REFRESH_INTERVAL_MS);
    return () => {
      window.clearInterval(interval);
      credentialDetailRequestRef.current?.controller.abort();
      credentialDetailRequestRef.current = null;
    };
  }, [credentialDetailOpen, refreshCredentialDetail]);

  const handleCredentialStatsReset = useCallback(async (id: string) => {
    const updated = await credentialsData.resetUsageIdentityStats(id);
    // 重置结果应用前使旧详情请求失效，避免较晚返回的旧基线覆盖新周期。
    if (credentialDetailRequestRef.current?.id === id) {
      credentialDetailRequestRef.current.controller.abort();
      credentialDetailRequestRef.current = null;
    }
    setCredentialDetailSelection((current) => current?.row.identity.id === id ? updateCredentialDetailStats(current, updated) : current);
  }, [credentialsData]);

  // 抽屉内续订或撤销结束后（包括被他人改过而返回冲突），再按 ID 读取一次详情，覆盖凭证不在当前分页时的快照。
  const handleCredentialDetailSubscriptionRenew = useCallback(async (identity: UsageIdentity) => {
    const renewal = await credentialsData.renewCredentialSubscription(identity);
    void refreshCredentialDetail();
    return renewal;
  }, [credentialsData, refreshCredentialDetail]);

  const handleCredentialDetailSubscriptionUndo = useCallback(async (identity: UsageIdentity, renewal: SubscriptionRenewal) => {
    await credentialsData.undoCredentialSubscriptionRenewal(identity, renewal);
    void refreshCredentialDetail();
  }, [credentialsData, refreshCredentialDetail]);

  const currentCredentialDetailSelection = useMemo<CredentialDetailSelection | null>(() => {
    if (!credentialDetailSelection) return null;
    const id = credentialDetailSelection.row.identity.id;
    if (credentialDetailSelection.kind === 'credential') {
      const row = credentialsData.credentialRows.find((item) => item.identity.id === id);
      // 列表行里的订阅信息来自续订、撤销和编辑的最新写入结果，优先于详情打开时的快照。
      return row ? updateCredentialDetailStats({ kind: 'credential', row }, { ...credentialDetailSelection.row.identity, priority: row.identity.priority, subscription_billing: row.identity.subscription_billing }) : credentialDetailSelection;
    }
    const row = credentialsData.aiProviderRows.find((item) => item.identity.id === id);
    return row ? updateCredentialDetailStats({ kind: 'ai-provider', row }, { ...credentialDetailSelection.row.identity, priority: row.identity.priority }) : credentialDetailSelection;
  }, [credentialDetailSelection, credentialsData.credentialRows, credentialsData.aiProviderRows]);

  const handleRequestLogDownload = useCallback(async (eventId: string) => {
    if (!requestLogAccessEnabled) return;
    requestLogDownloadGenerationRef.current += 1;
    await runUsageEventRequestLogDownload({
      eventId,
      generationRef: requestLogDownloadGenerationRef,
      setDownloading: setRequestLogDownloading,
      showDownloadError: (error) => {
        if (error instanceof ApiError && error.status === 401) {
          onAuthRequired?.();
          return;
        }
        showTopNotice('error', t('notification.download_failed'));
      },
    });
  }, [onAuthRequired, requestLogAccessEnabled, showTopNotice, t]);

  const refreshActiveTabData = useCallback(async () => {
    if (!apiKeyFilterReady && shouldShowApiKeyFilter(activeTab)) return;
    if (activeTab === 'realtime') {
      await loadRealtime((response) => {
        setRealtimeChartRefresh((previous) => ({ source: response, revision: (previous?.revision ?? 0) + 1 }));
      });
      return;
    }
    if (activeTab === 'events') {
      if (eventsView === 'sessions') await refreshSessions();
      else await Promise.all([loadEventFilterOptions(), loadEvents()]);
      return;
    }
    if (credentialSectionVisibility.enabled) {
      await Promise.all([refreshCredentials(), refreshCredentialDetail()]);
      return;
    }
    if (activeTab === 'analysis') {
      await Promise.all([loadAnalysis(true), loadSubscriptionQuotas()]);
      return;
    }
    if (activeTab === 'models') {
      await Promise.all([modelCatalogRef.current?.refresh(), pricingSettingsRef.current?.refresh()]);
      return;
    }
    if (activeTab === 'settings') {
      await Promise.all([loadAuthSessions(), loadApiKeySettings()]);
      return;
    }
    await Promise.all([loadUsage(markOverviewLoaded), loadActivity(), loadComparisons({ onLoaded: markComparisonsLoaded })]);
  }, [activeTab, apiKeyFilterReady, eventsView, refreshSessions, credentialSectionVisibility.enabled, loadActivity, loadAnalysis, loadApiKeySettings, loadAuthSessions, loadComparisons, loadEventFilterOptions, loadEvents, loadRealtime, loadSubscriptionQuotas, loadUsage, refreshCredentialDetail, refreshCredentials, markOverviewLoaded, markComparisonsLoaded]);

  const refreshActiveTab = useCallback(async () => {
    if (activeTab === 'ranking') {
      await rankingRef.current?.refresh(true);
      return;
    }
    if (!apiKeyFilterReady && shouldShowApiKeyFilter(activeTab)) return;
    await Promise.all([refreshActiveTabData(), refreshScopedApiKeys()]);
  }, [activeTab, apiKeyFilterReady, refreshActiveTabData, refreshScopedApiKeys]);

  const refreshAutoRefreshTab = useCallback(async () => {
    invalidateScopedApiKeys();
    if (!apiKeyFilterReady && shouldShowApiKeyFilter(activeTab)) return;
    if (activeTab === 'realtime') {
      await loadRealtime();
      return;
    }
    if (credentialSectionVisibility.enabled) {
      await refreshCredentials();
      return;
    }
    await Promise.all([loadUsage(), loadActivity({ skipIfInFlight: true }), loadComparisons({ skipIfInFlight: true })]);
  }, [activeTab, apiKeyFilterReady, credentialSectionVisibility.enabled, loadActivity, loadComparisons, loadRealtime, loadUsage, refreshCredentials, invalidateScopedApiKeys]);

  const handleAutoRefreshError = useCallback((error: unknown) => {
    if (recoverRangeBoundsConflict(error)) return;
    if (error instanceof ApiError && error.status === 401) {
      onAuthRequired?.();
      return;
    }
    setStatusError(error instanceof Error ? error.message : 'REFRESH_FAILED');
  }, [onAuthRequired, recoverRangeBoundsConflict]);

  const autoRefreshEnabled = shouldAutoRefreshUsageTab({ activeTab });

  const handleManualRefresh = useCallback(async () => {
    setManualRefreshLoading(true);
    try {
      await refreshPageData({ refreshActiveTab });
    } catch (error) {
      if (recoverRangeBoundsConflict(error)) return;
      if (error instanceof ApiError && error.status === 401) {
        onAuthRequired?.();
        return;
      }
      setStatusError(error instanceof Error ? error.message : 'REFRESH_FAILED');
    } finally {
      setManualRefreshLoading(false);
    }
  }, [onAuthRequired, recoverRangeBoundsConflict, refreshActiveTab]);

  const handleRequestLogout = useCallback(() => {
    setLogoutConfirmOpen(true);
  }, []);

  const handleConfirmLogout = useCallback(async () => {
    setLoggingOut(true);
    try {
      await logout();
    } finally {
      setLogoutConfirmOpen(false);
      onAuthRequired?.();
      setLoggingOut(false);
    }
  }, [onAuthRequired]);

  const handleUpdateCheck = useCallback(async () => {
    setUpdateCheckLoading(true);
    try {
      const result = await fetchUpdateCheck();
      if (!result.canCompare) {
        setHasNewVersion(false);
        showTopNotice('info', t('usage_stats.update_check_dev_build'));
        return;
      }
      if (result.updateAvailable) {
        setHasNewVersion(true);
        showTopNotice('success', t('usage_stats.update_check_new_version', { version: result.latestVersion }));
        return;
      }
      setHasNewVersion(false);
      showTopNotice('info', t('usage_stats.update_check_latest'));
    } catch (error) {
      if (error instanceof ApiError && error.status === 401) {
        onAuthRequired?.();
        return;
      }
      setHasNewVersion(false);
      showTopNotice('error', t('usage_stats.update_check_failed'));
    } finally {
      setUpdateCheckLoading(false);
    }
  }, [onAuthRequired, showTopNotice, t]);

  useEffect(() => scheduleOverviewAutoRefresh({
    enabled: autoRefreshEnabled,
    refreshOverview: refreshAutoRefreshTab,
    onRefreshError: handleAutoRefreshError,
  }), [autoRefreshEnabled, handleAutoRefreshError, refreshAutoRefreshTab]);

	  useHeaderRefresh(refreshActiveTab);

  useEffect(() => () => {
    requestLogDownloadGenerationRef.current += 1;
    requestLogControllerRef.current?.abort();
    requestLogControllerRef.current = null;
  }, []);

	  useEffect(() => {
	    if ((activeTab === 'events' && eventsView === 'details') || credentialDetailOpen) return;
	    handleRequestLogClose();
	  }, [activeTab, eventsView, credentialDetailOpen, handleRequestLogClose]);

	  useEffect(() => {
	    if (activeTab !== 'events' || eventsView !== 'details') {
      eventsFilterOptionsRequestControllerRef.current?.abort();
      eventsFilterOptionsRequestControllerRef.current = null;
      return;
    }
    void loadEventFilterOptions();
    return () => {
      eventsFilterOptionsRequestControllerRef.current?.abort();
      eventsFilterOptionsRequestControllerRef.current = null;
    };
  }, [activeTab, eventsView, loadEventFilterOptions]);

  useEffect(() => {
    if (activeTab !== 'analysis') {
      analysisRequestControllerRef.current?.abort();
      analysisRequestControllerRef.current = null;
      setAnalysisLoading(false);
      setAnalysisLatencyLoading(false);
      return;
    }
    void loadAnalysis();
    return () => {
      analysisRequestControllerRef.current?.abort();
      analysisRequestControllerRef.current = null;
    };
  }, [activeTab, loadAnalysis]);

  useEffect(() => {
    if (activeTab !== 'analysis') {
      subscriptionQuotasRequestControllerRef.current?.abort();
      subscriptionQuotasRequestControllerRef.current = null;
      setSubscriptionQuotasLoading(false);
      return;
    }
    void loadSubscriptionQuotas();
    return () => {
      subscriptionQuotasRequestControllerRef.current?.abort();
      subscriptionQuotasRequestControllerRef.current = null;
    };
  }, [activeTab, loadSubscriptionQuotas]);

  useEffect(() => {
    if (activeTab !== 'settings') {
      apiKeySettingsRequestControllerRef.current?.abort();
      apiKeySettingsRequestControllerRef.current = null;
      // 离开设置页时丢弃已获取的明文，重入时使用后端最新的隐藏策略。
      setApiKeySettings(null);
      setApiKeySettingsLoading(false);
      authSessionsRequestControllerRef.current?.abort();
      authSessionsRequestControllerRef.current = null;
      setAuthSessionsLoading(false);
      return;
    }
    void loadApiKeySettings();
    void loadAuthSessions();
    return () => {
      apiKeySettingsRequestControllerRef.current?.abort();
      apiKeySettingsRequestControllerRef.current = null;
      authSessionsRequestControllerRef.current?.abort();
      authSessionsRequestControllerRef.current = null;
    };
  }, [activeTab, loadApiKeySettings, loadAuthSessions]);

  useEffect(() => {
    const next = sanitizeRequestEventFilters(
      {
        model: eventsModelFilter,
        source: eventsSourceFilter,
        result: eventsResultFilter,
      },
      {
        models: eventsModelOptions,
        sources: eventsSourceOptions,
      },
      eventsFilterOptionsLoaded,
    );

    if (next.model !== eventsModelFilter) {
      setEventsModelFilter(next.model);
    }
    if (next.source !== eventsSourceFilter) {
      setEventsSourceFilter(next.source);
    }
    if (next.result !== eventsResultFilter) {
      setEventsResultFilter(next.result);
    }
  }, [eventsFilterOptionsLoaded, eventsModelFilter, eventsModelOptions, eventsResultFilter, eventsSourceFilter, eventsSourceOptions]);

  const displayStatusError = statusError === 'REFRESH_FAILED' ? t('notification.refresh_failed') : statusError;
  const displayRealtimeError = realtimeError
    ? realtimeError === 'AUTH_REQUIRED'
      ? t('auth.session_expired')
      : t('usage_stats.overview_realtime_load_failed')
    : '';
  // 只有需要时间范围的 tab 才渲染 Range 控件，避免 Credentials/Pricing 产生空白占位。
  const showRangeControls = shouldShowRangeControls(activeTab);
  const showApiKeyFilter = shouldShowApiKeyFilter(activeTab);
  const {
    requestsSparkline,
    tokensSparkline,
    rpmSparkline,
    tpmSparkline,
    cacheReadRateSparkline,
    costSparkline
  } = useSparklines({ usage: currentOverviewUsage, loading });

  const [overviewLoadStarted, setOverviewLoadStarted] = useState(false);
  if (loading && !overviewLoadStarted) {
    setOverviewLoadStarted(true);
  }
  // 持久化 API Key 筛选解析前及首轮总览请求启动前，保持总览处于 pending 遮罩态，避免空卡片提前入场并二次重播。
  const overviewPending = loading
    || !apiKeyFilterReady
    || (!overviewLoadStarted && activeTab === 'overview' && usageRangeQuery.valid && !usage && !error);
  const overviewDisplayLoading = getOverviewDisplayLoading({ loading: overviewPending, hasUsage: Boolean(usage) });
  const overviewEnterReady = !overviewDisplayLoading;
  const firstRevealRegistry = useFirstRevealRegistry();
  const overviewFirstReveal = useFirstRevealGate({
    registry: firstRevealRegistry,
    scopeKey: 'overview',
    enabled: activeTab === 'overview',
    ready: !overviewDisplayLoading && Boolean(usage),
    lockSignature: JSON.stringify([usageRangeQuery, requestApiKeyId]),
  });
  const visibleRealtime = apiKeyFilterReady ? currentRealtime : null;
  // 持久化 API Key 筛选解析前及首轮/切换后的实时请求启动前，维持 loading 占位，避免先渲染空 5 卡网格。
  const realtimePending = realtimeLoading
    || (activeTab === 'realtime' && (!apiKeyFilterReady || (!visibleRealtime && !displayRealtimeError)));
  const realtimeFirstReveal = useFirstRevealGate({
    registry: firstRevealRegistry,
    scopeKey: 'realtime',
    enabled: activeTab === 'realtime',
    ready: !(realtimePending && !visibleRealtime) && Boolean(visibleRealtime?.insights),
    lockSignature: JSON.stringify([realtimeWindow, requestApiKeyId]),
  });
  const [credentialListContentMode, setCredentialListContentModeState] = useState<CredentialListContentMode>(readCredentialListContentMode);
  const handleCredentialListContentModeChange = useCallback((mode: CredentialListContentMode) => {
    setCredentialListContentModeState(mode);
    persistCredentialListContentMode(mode);
  }, []);
  const credentialsRevealLockSignature = JSON.stringify([
    credentialsData.credentialProviderFilter,
    credentialsData.credentialPage,
    credentialsData.credentialPageSize,
    credentialsData.credentialSort,
    credentialsData.credentialActiveOnly,
    credentialsData.credentialViewMode,
    credentialListContentMode,
  ]);
  const credentialsHealthFirstReveal = useFirstRevealGate({
    registry: firstRevealRegistry,
    scopeKey: 'credentials:health',
    enabled: activeTab === 'credentials' && (credentialsData.credentialViewMode === 'cards' || credentialListContentMode === 'health'),
    ready: !credentialsData.loading && credentialsData.credentialRows.length > 0,
    lockSignature: credentialsRevealLockSignature,
  });
  const credentialsQuotaFirstReveal = useFirstRevealGate({
    registry: firstRevealRegistry,
    scopeKey: 'credentials:quota',
    enabled: activeTab === 'credentials' && (credentialsData.credentialViewMode === 'cards' || credentialListContentMode === 'quota'),
    ready: credentialsData.credentialRows.some((row) => !row.quotaLoading && !row.quotaError && row.refreshStatus !== 'queued' && row.refreshStatus !== 'running' && row.displayQuotas.length > 0),
    lockSignature: credentialsRevealLockSignature,
  });
  const aiProviderHealthFirstReveal = useFirstRevealGate({
    registry: firstRevealRegistry,
    scopeKey: 'ai-provider:health',
    enabled: activeTab === 'ai-provider',
    ready: !credentialsData.loading && credentialsData.aiProviderRows.length > 0,
    lockSignature: JSON.stringify([
      credentialsData.aiProviderProviderFilter,
      credentialsData.aiProviderPage,
      credentialsData.aiProviderPageSize,
      credentialsData.aiProviderSort,
      credentialsData.aiProviderActiveOnly,
      credentialsData.aiProviderViewMode,
    ]),
  });
  const credentialsFirstRevealValue = useMemo(
    () => ({ healthFirstReveal: credentialsHealthFirstReveal, quotaFirstReveal: credentialsQuotaFirstReveal }),
    [credentialsHealthFirstReveal, credentialsQuotaFirstReveal],
  );
  const aiProviderFirstRevealValue = useMemo(
    () => ({ healthFirstReveal: aiProviderHealthFirstReveal, quotaFirstReveal: false }),
    [aiProviderHealthFirstReveal],
  );
  const reserveDailyAverageCard = isDailyAverageRange({
    range: timeRange,
    customUnit: customRange?.unit,
    customStart: customRange?.start,
    customEnd: customRange?.end,
  });
  const dailyAverageCardUsage = getDailyAverageCardUsage(currentOverviewUsage, usage, reserveDailyAverageCard, loading);

  const pageHeader = isEmbeddedInCPAMC ? (
    <header className={styles.topBar}>
      <div className={styles.brandBlock}>
        <BrandLink className={styles.eyebrow} />
      </div>
      <div className={styles.topBarActions}>
        <LanguageSwitcher />
        <div className={styles.themeSwitcher} role="tablist" aria-label={t('usage_stats.theme_switch')}>
          {themeOptions.map((option) => {
            const active = theme === option.value;
            return (
              <button
                key={option.value}
                type="button"
                role="tab"
                aria-selected={active}
                className={`${styles.themePill} ${active ? styles.themePillActive : ''}`.trim()}
                onClick={() => setTheme(option.value)}
              >
                {option.label}
              </button>
            );
          })}
        </div>
        {shouldShowUpdateCheckButton(versionInfo) && (
          <div className={styles.updateCheckSwitcher} role="group" aria-label={t('usage_stats.check_updates')}>
            <button
              type="button"
              className={`${styles.updateCheckPill} ${styles.updateCheckPillActive} ${updateCheckLoading ? styles.updateCheckPillLoading : ''}`.trim()}
              onClick={() => void handleUpdateCheck()}
              disabled={updateCheckLoading}
              aria-busy={updateCheckLoading}
              aria-pressed={hasNewVersion}
            >
              {updateCheckLoading ? (
                <span className={styles.updateCheckPillInner}>
                  <LoadingSpinner size={12} className={styles.updateCheckSpinner} />
                  <span>{t('common.loading')}</span>
                </span>
              ) : (
                <span className={styles.updateCheckPillInner}>
                  <span>{t('usage_stats.check_updates')}</span>
                  {hasNewVersion && <span className={styles.updateCheckDot} aria-hidden="true" />}
                </span>
              )}
            </button>
          </div>
        )}
        <MainActionButton
          type="button"
          aria-label={t('common.logout')}
          onClick={handleRequestLogout}
          disabled={loggingOut}
          loading={loggingOut}
        >
          {loggingOut ? t('common.loading') : t('common.logout')}
        </MainActionButton>
      </div>
    </header>
  ) : (
    <DashboardHeader
      backToCPA={cpaManagementURL || undefined}
      backToCPADisabled={import.meta.env.MODE === 'demo'}
      onLogout={handleRequestLogout}
      loggingOut={loggingOut}
      onCheckUpdates={shouldShowUpdateCheckButton(versionInfo) ? () => void handleUpdateCheck() : undefined}
      checkingUpdates={updateCheckLoading}
      updateAvailable={hasNewVersion}
    />
  );

  return (
    <>
    <PageShell
      page="usage"
      mode={isEmbeddedInCPAMC ? 'embedded' : 'standalone'}
      header={pageHeader}
      loading={overviewDisplayLoading && activeTab === 'overview'}
      containerClassName={`${styles.usageContainer} ${!isEmbeddedInCPAMC ? styles.usageContainerStandalone : ''}`.trim()}
    >

            {topNotice && (
              <div
                className={`${styles.updateCheckToast} ${topNoticeToastClassName}`.trim()}
                role="status"
                aria-live="polite"
              >
                <span className={styles.updateCheckToastMessage}>{topNotice.message}</span>
                <button
                  type="button"
                  className={styles.updateCheckToastClose}
                  onClick={() => {
                    if (topNoticeTimerRef.current !== null) {
                      window.clearTimeout(topNoticeTimerRef.current);
                      topNoticeTimerRef.current = null;
                    }
                    setTopNotice(null);
                  }}
                >
                  {t('usage_stats.dismiss_notice')}
                </button>
              </div>
            )}

            {isEmbeddedInCPAMC ? <div className={styles.toolbarRow}>
              <div
                className={`${styles.tabBar} ${!isEmbeddedInCPAMC ? styles.tabBarConnected : ''}`.trim()}
                role="tablist"
                aria-label={t('usage_stats.tabs_aria_label')}
                lang={i18n.resolvedLanguage || i18n.language}
              >
                {tabOptions.map((option) => (
                  <a
                    key={option.value}
                    href={getUsageTabHref(option.value)}
                    role="tab"
                    aria-selected={activeTab === option.value}
                    className={`${styles.tabPill} ${activeTab === option.value ? styles.tabPillActive : ''}`.trim()}
                    onClick={(event) => handleUsageTabNavigation(event, option.value)}
                    onKeyDown={(event) => handleUsageTabKeyActivation(event, option.value, activateUsageTab)}
                  >
                    {option.label}
                  </a>
                ))}
              </div>

              <div className={`${styles.toolbarActionsRight} ${!isEmbeddedInCPAMC ? styles.toolbarActionsRightAnimated : ''}`.trim()}>
                <div className={isEmbeddedInCPAMC ? styles.toolbarContextSlotImmediate : styles.toolbarContextSlot}>
                  {(!isEmbeddedInCPAMC || showApiKeyFilter) && (
                  /* 普通模式保留筛选区节点以执行过渡；CPAMC 继续按需挂载，维持既有布局。 */
                  <div
                    className={`${styles.usageFilterTransition} ${isEmbeddedInCPAMC ? styles.usageFilterTransitionImmediate : ''} ${showApiKeyFilter ? styles.usageFilterTransitionOpen : ''}`.trim()}
                    aria-hidden={!showApiKeyFilter}
                    inert={!showApiKeyFilter}
                  >
                    <div className={styles.usageFilterTransitionInner}>
                      <div className={styles.usageFilterBar}>
                    <div className={styles.apiKeyFilterGroup}>
                    <FormField
                      as="div"
                      className={`${styles.usageFilterField} ${styles.apiKeyFilterField}`.trim()}
                      label={t('usage_stats.api_key_filter')}
                      labelClassName={styles.usageFilterLabel}
                    >
                      <Select
                        value={selectedApiKeyId}
                        options={apiKeySelectOptions}
                        selectedOption={selectedApiKeyOption}
                        onOpen={scopedApiKeys.ensureFresh}
                        onChange={setSelectedApiKeyId}
                        className={styles.apiKeySelectControl}
                        ariaLabel={t('usage_stats.api_key_filter')}
                        fullWidth={false}
                        dropdownMinWidth={180}
                      />
                    </FormField>
                  </div>
                    {showRangeControls && <TimeRangeControl
                      value={timeRange}
                      customRange={activeCustomRange}
                      timeZone={rangeTimeZone}
                      maxCustomDayRangeDays={activeTab === 'events' ? REQUEST_EVENTS_CUSTOM_DAY_RANGE_MAX_DAYS : undefined}
                      onChange={handleTimeRangeChange}
                      ariaLabel={t('usage_stats.range_filter')}
                    />}
                      </div>
                    </div>
                  </div>
                  )}
                </div>
                <div className={styles.usageRefreshSlot}>
                  <div className={styles.usageFilterActions}>
                    <MainActionButton
                      type="button"
                      shellClassName={styles.refreshMainActionShell}
                      className={styles.refreshMainActionButton}
                      onClick={() => void handleManualRefresh().catch(() => {})}
                      disabled={manualRefreshLoading}
                      loading={manualRefreshLoading}
                    >
                      {manualRefreshLoading ? t('common.loading') : (
                        <>
                          <IconRefreshCw size={14} />
                          <span>{t('usage_stats.refresh')}</span>
                        </>
                      )}
                    </MainActionButton>
                  </div>
                </div>
              </div>
            </div>

            : <DashboardToolbar
              activeId={activeTab}
              items={tabOptions.map((option) => ({ id: option.value, label: option.label, href: getUsageTabHref(option.value) }))}
              onNavigate={activateUsageTab}
              filters={showApiKeyFilter ? [
                <Select
                  key="api-key"
                  value={selectedApiKeyId}
                  options={apiKeySelectOptions}
                  selectedOption={selectedApiKeyOption}
                  onOpen={scopedApiKeys.ensureFresh}
                  onChange={setSelectedApiKeyId}
                  variant="ghost"
                  triggerClassName={DASHBOARD_TOOLBAR_FILTER_TRIGGER_CLASS}
                  ariaLabel={`${t('usage_stats.api_key_filter')}: ${selectedApiKeyOption.label}`}
                  fullWidth={false}
                  dropdownMinWidth={180}
                  renderValue={(option) => <><span data-dashboard-filter-caption>{t('usage_stats.api_key_filter')}</span><span data-dashboard-filter-value>{option?.label}</span></>}
                />,
                ...showRangeControls ? [<TimeRangeControl key="range" value={timeRange} customRange={activeCustomRange} timeZone={rangeTimeZone} maxCustomDayRangeDays={activeTab === 'events' ? REQUEST_EVENTS_CUSTOM_DAY_RANGE_MAX_DAYS : undefined} onChange={handleTimeRangeChange} ariaLabel={t('usage_stats.range_filter')} labelInsideTrigger />] : [],
              ] : []}
              onRefresh={() => void handleManualRefresh().catch(() => {})}
              refreshing={manualRefreshLoading}
            />}

            {activeTab === 'overview' && (error || comparisonsError) && <div className={styles.errorBox}>{(error || comparisonsError) === 'AUTH_REQUIRED' ? t('auth.session_expired') : (error || comparisonsError)}</div>}
            {activeTab === 'settings' && authSessionsError && <div className={styles.errorBox}>{authSessionsError}</div>}
            {activeTab === 'settings' && apiKeySettingsError && <div className={styles.errorBox}>{apiKeySettingsError}</div>}
            {!(activeTab === 'overview' ? error : activeTab === 'settings' ? (authSessionsError || apiKeySettingsError) : '') && displayStatusError && <div className={styles.errorBox}>{displayStatusError}</div>}

            {activeTab === 'overview' && (
              <>
                <ChartLifecycleProvider queryKey={JSON.stringify([usageRangeQuery, requestApiKeyId])} source={currentOverviewUsage} refreshSignal={overviewChartRefresh}>
                  <StatCards
                  usage={usage}
                  loading={overviewDisplayLoading}
                  dailyAverageUsage={dailyAverageCardUsage}
                  reserveDailyAverage={reserveDailyAverageCard}
                  enterReady={overviewEnterReady}
                  firstReveal={overviewFirstReveal}
                  sparklines={{
                    requests: requestsSparkline,
                    tokens: tokensSparkline,
                    rpm: rpmSparkline,
                    tpm: tpmSparkline,
                    cacheReadRate: cacheReadRateSparkline,
                    cost: costSparkline
                  }}
                />
                </ChartLifecycleProvider>

                <RecentActivityPanel
                  activity={activity}
                  loading={activityLoading}
                  error={activityError}
                  window={activityWindow}
                  windowIsCurrent={activityWindowIsCurrent}
                  requestIdentity={activityRequestIdentity}
                  enterReady={overviewEnterReady}
                  onWindowChange={setActivityWindow}
                />
                <ChartLifecycleProvider queryKey={JSON.stringify([usageRangeQuery, requestApiKeyId])} source={overviewComparisons} refreshSignal={comparisonChartRefresh}>
                  <UsageComparisonCharts isDark={resolvedTheme === 'dark'} isMobile={isMobile} comparisons={overviewComparisons ?? undefined} loading={comparisonsLoading} enterReady={overviewEnterReady} />
                </ChartLifecycleProvider>
              </>
            )}

            {activeTab === 'realtime' && (
              <OverviewRealtimePanel
                realtime={visibleRealtime ?? undefined}
                modelSpeedPreferenceScope={isEmbeddedInCPAMC ? 'admin:embed' : 'admin'}
                modelSpeedQueryKey={JSON.stringify([realtimeWindow, requestApiKeyId])}
                chartRefreshSignal={realtimeChartRefresh}
                firstReveal={realtimeFirstReveal}
                loading={realtimePending}
                error={displayRealtimeError}
                window={realtimeWindow}
                onWindowChange={setRealtimeWindow}
                isDark={isDark}
                isMobile={isMobile}
                timezone={visibleRealtime?.timezone ?? status?.timezone}
              />
            )}

            {activeTab === 'analysis' && (
              <>
                {analysisError && <div className={styles.errorBox}>{analysisError === 'COSTS_BUSY' ? t('usage_stats.costs_busy') : analysisError}</div>}
                <AnalysisPanel
                  analysis={visibleAnalysis}
                  modelSpeedPreferenceScope={isEmbeddedInCPAMC ? 'admin:embed' : 'admin'}
                  modelSpeedQueryKey={analysisQueryKey}
                  modelSpeedRefreshSignal={analysisModelSpeedRefresh}
                  chartRefreshSignal={chartRefresh}
                  latencyRefreshSignal={latencyRefresh}
                  loading={(analysisLoading || analysisError === 'COSTS_BUSY') && !visibleAnalysis}
                  latencyDiagnostics={loadedLatencyScopeRef.current === JSON.stringify([usageRangeQuery, requestApiKeyId]) ? analysisLatencyData : null}
                  latencyLoading={analysisLatencyLoading}
                  latencyError={analysisLatencyError}
                  subscriptionQuotas={subscriptionQuotasData}
                  subscriptionQuotasLoading={subscriptionQuotasLoading}
                  subscriptionQuotasError={
                    subscriptionQuotasError === 'COSTS_BUSY'
                      ? t('usage_stats.costs_busy')
                      : subscriptionQuotasError === 'SUBSCRIPTION_QUOTAS_LOAD_FAILED'
                        ? t('usage_stats.analysis_subscription_quota_load_failed')
                        : subscriptionQuotasError
                  }
                  isDark={isDark}
                  isMobile={isMobile}
                />
              </>
            )}

            {activeTab === 'events' && (
              <>
                <div className={styles.requestEventsViewToolbar} data-request-events-view-switch>
                  {eventsView === 'sessions' && sessionsFeed.lastUpdated && (
                    <time className={styles.requestEventsUpdateTime} dateTime={sessionsFeed.lastUpdated}>
                      {t('usage_stats.request_sessions_updated', { time: formatRequestEventTimestamp(sessionsFeed.lastUpdated).time })}
                    </time>
                  )}
                  <PillSwitcher
                    ariaLabel={t('usage_stats.request_events_view')}
                    value={eventsView}
                    options={(['details', 'sessions'] as const).map((view) => ({
                      value: view,
                      label: t(`usage_stats.request_events_view_${view}`),
                    }))}
                    onChange={setEventsView}
                  />
                </div>
                {/* 保留会话表格 DOM 的阅读位置；隐藏视图的请求由对应 Hook 的 enabled 暂停。 */}
                <div hidden={eventsView !== 'sessions'}>
                  <RequestSessionsCard active={eventsView === 'sessions'} sessions={sessionsFeed.sessions} totalCount={sessionsFeed.totalCount}
                    loading={sessionsFeed.loading || (usageRangeQuery.valid && !apiKeyFilterReady)} loadingMore={sessionsFeed.loadingMore} hasMore={sessionsFeed.hasMore}
                    error={sessionsFeed.error} loadMoreError={sessionsFeed.loadMoreError}
                    onLoadMore={() => void sessionsFeed.loadMore()} onRetry={() => void refreshSessions()} onCopyNotice={showTopNotice} />
                </div>
                <div hidden={eventsView !== 'details'}>
                {eventsFeed.error && <div className={styles.errorBox}>{eventsFeed.error === 'COSTS_BUSY' ? t('usage_stats.costs_busy') : eventsFeed.error}</div>}
                <RequestEventsDetailsCard
                  events={eventsFeed.events}
                  loading={eventsFeed.loading}
                  totalCount={eventsFeed.totalCount}
                  reading={eventsFeed.reading}
                  restoring={eventsFeed.restoring}
                  scrollResetVersion={eventsImportVersion}
                  onTablePositionChange={eventsFeed.setAtTop}
                  onStartReading={eventsFeed.startReading}
                  onReturnToTop={eventsFeed.returnToTop}
                  modelOptions={eventsModelOptions}
                  sourceOptions={eventsSourceOptions}
                  modelFilter={eventsModelFilter}
                  sourceFilter={eventsSourceFilter}
                  resultFilter={eventsResultFilter}
                  exportingFormat={eventsExportingFormat}
                  hasMore={Boolean(eventsFeed.historyCursor)}
                  loadingMore={eventsFeed.loadingMore}
                  autoLoadMore={eventsFeed.autoLoadMore}
                  visibleColumnIds={eventsVisibleColumnIds}
                  columnOrder={eventsColumnOrder}
                  onModelFilterChange={handleEventsModelFilterChange}
                  onSourceFilterChange={handleEventsSourceFilterChange}
                  onResultFilterChange={handleEventsResultFilterChange}
                  onImportOpen={handleEventsImportOpen}
                  onExport={handleEventsExport}
                  importExportDisabled={import.meta.env.MODE === 'demo'}
                  onLoadMore={loadMoreEvents}
                  onVisibleColumnIdsChange={setEventsVisibleColumnIds}
                  onColumnOrderChange={setEventsColumnOrder}
                  requestLogAccessEnabled={requestLogAccessEnabled}
                  onRequestLogOpen={handleRequestLogOpen}
                  requestLogLoadingEventId={requestLogLoadingEventId}
                  requestLogResponse={requestLogResponse}
                  requestLogError={requestLogError}
                  onRequestLogClose={handleRequestLogClose}
                  onRequestLogDownload={handleRequestLogDownload}
                  requestLogDownloading={requestLogDownloading}
                />
                </div>
              </>
            )}

            {credentialSectionVisibility.enabled && (
              <>
                {credentialsData.error && <div className={styles.errorBox}>{credentialsData.error}</div>}
                <CredentialProviderFilterBar
                  key={activeCredentialProviderFilterScope}
                  scope={activeCredentialProviderFilterScope}
                  typeCounts={credentialTypeCountsForProviderFilter}
                  value={activeCredentialProviderFilter}
                  onChange={setActiveCredentialProviderFilter}
                />
                <div className={styles.credentialsSections}>
                  {credentialSectionVisibility.showCredentials && (
                    <CredentialFirstRevealContext.Provider value={credentialsFirstRevealValue}>
                    <CredentialsSection
                      rows={credentialsData.credentialRows}
                      timeZone={credentialTimeZone}
                      quotaScheduledRefreshEnabled={credentialsData.quotaScheduledRefreshEnabled}
                      quotaClockOffset={credentialsData.quotaClockOffset}
                      total={credentialsData.credentialTotal}
                      page={credentialsData.credentialPage}
                      totalPages={credentialsData.credentialTotalPages}
                      pageSize={credentialsData.credentialPageSize}
                      activeOnly={credentialsData.credentialActiveOnly}
                      viewMode={credentialsData.credentialViewMode}
                      onViewModeChange={credentialsData.setCredentialViewMode}
                      listContentMode={credentialListContentMode}
                      onListContentModeChange={handleCredentialListContentModeChange}
                      sort={credentialsData.credentialSort}
                      loading={credentialsData.loading}
                      quotaRefreshing={credentialsData.quotaRefreshing}
                      quotaRefreshError={credentialsData.quotaRefreshError}
                      quotaInspectionStatus={credentialsData.quotaInspectionStatus}
                      quotaInspectionLoading={credentialsData.quotaInspectionLoading}
                      quotaInspectionStarting={credentialsData.quotaInspectionStarting}
                      quotaInspectionError={credentialsData.quotaInspectionError}
                      onPageChange={credentialsData.setCredentialPage}
                      onPageSizeChange={credentialsData.setCredentialPageSize}
                      onActiveOnlyChange={credentialsData.setCredentialActiveOnly}
                      onSortChange={credentialsData.setCredentialSort}
                      onRefreshQuota={credentialsData.refreshQuotaForCurrentCredentialPage}
                      onRefreshQuotaForAuthIndex={credentialsData.refreshQuotaForAuthIndex}
                      onResetQuotaForAuthIndex={credentialsData.resetQuotaForAuthIndex}
                      editFallbackRef={credentialEditFallbackRef}
                      onEdit={(row) => setCredentialEditSelection({ kind: 'credential', row })}
                      onOpenDetails={(row) => handleCredentialDetailOpen({ kind: 'credential', row })}
                      statusPendingIdentityIds={credentialsData.credentialStatusPendingIdentityIds}
                      onToggleStatus={credentialsData.toggleCredentialStatus}
                      onSavePriority={credentialsData.saveCredentialPriority}
                      subscriptionRenewals={credentialsData.subscriptionRenewals}
                      onRenewSubscription={(row) => credentialsData.renewCredentialSubscription(row.identity)}
                      onUndoSubscriptionRenewal={(row, renewal) => credentialsData.undoCredentialSubscriptionRenewal(row.identity, renewal)}
                      onRefreshInspectionStatus={credentialsData.refreshQuotaInspectionStatus}
                      onStartInspection={credentialsData.startQuotaInspection}
                      onAfterInvalidAccountAction={credentialsData.refresh}
                    />
                    </CredentialFirstRevealContext.Provider>
                  )}
                  {credentialSectionVisibility.showAiProvider && (
                    <CredentialFirstRevealContext.Provider value={aiProviderFirstRevealValue}>
                    <AiProviderCredentialsSection
                      rows={credentialsData.aiProviderRows}
                      total={credentialsData.aiProviderTotal}
                      page={credentialsData.aiProviderPage}
                      totalPages={credentialsData.aiProviderTotalPages}
                      pageSize={credentialsData.aiProviderPageSize}
                      activeOnly={credentialsData.aiProviderActiveOnly}
                      viewMode={credentialsData.aiProviderViewMode}
                      onViewModeChange={credentialsData.setAiProviderViewMode}
                      sort={credentialsData.aiProviderSort}
                      loading={credentialsData.loading}
                      editFallbackRef={credentialEditFallbackRef}
                      onEdit={(row) => setCredentialEditSelection({ kind: 'ai-provider', row })}
                      onOpenDetails={(row) => handleCredentialDetailOpen({ kind: 'ai-provider', row })}
                      statusPendingIdentityIds={credentialsData.credentialStatusPendingIdentityIds}
                      onToggleStatus={credentialsData.toggleAiProviderStatus}
                      onSavePriority={credentialsData.saveAiProviderPriority}
                      onPageChange={credentialsData.setAiProviderPage}
                      onPageSizeChange={credentialsData.setAiProviderPageSize}
                      onActiveOnlyChange={credentialsData.setAiProviderActiveOnly}
                      onSortChange={credentialsData.setAiProviderSort}
                    />
                    </CredentialFirstRevealContext.Provider>
                  )}
                </div>
              </>
            )}

            {activeTab === 'ranking' && <RankingSection ref={rankingRef} timezone={status?.timezone} joinDisabled={import.meta.env.MODE === 'demo'} onAuthRequired={onAuthRequired} />}
            {activeTab === 'models' && (
              <div className={styles.settingsSections}>
                <ModelCatalog ref={modelCatalogRef} catalog={modelCatalog} />
                <PricingSettings ref={pricingSettingsRef} pricing={modelPricing} timezone={status?.timezone} onAuthRequired={onAuthRequired}
                  onRecalculationSettled={() => { void credentialsData.refreshAfterRecalculation() }} />
              </div>
            )}

            {activeTab === 'settings' && (
              <div className={styles.settingsSections}>
                <SessionSettingsCard
                  sessions={authSessions}
                  loading={authSessionsLoading}
                  revokingId={authSessionRevokingId}
                  aliasSavingId={authSessionAliasSavingId}
                  onLogout={handleRevokeAuthSession}
                  onSaveAlias={handleSaveAuthSessionAlias}
                />
                <ApiKeySettingsCard
                  apiKeys={apiKeySettings?.items ?? []}
                  hideApiKeyPlaintext={apiKeySettings?.hideApiKeyPlaintext}
                  loading={apiKeySettingsLoading}
                  savingId={apiKeySettingsSavingId}
                  onSaveAlias={handleSaveApiKeyAlias}
                  onNotice={showTopNotice}
                />
              </div>
            )}
    </PageShell>
      {credentialEditSelection && <CredentialEditModal
        key={`${credentialEditSelection.kind}:${credentialEditSelection.row.identity.id}`}
        selection={credentialEditSelection}
        fallbackFocusRef={credentialEditFallbackRef}
        timeZone={credentialTimeZone}
        onClose={() => setCredentialEditSelection(null)}
        onSaveField={(change) => credentialsData.saveCredentialField(credentialEditSelection.kind, credentialEditSelection.row.identity.id, credentialEditSelection.row.identity.identity, change)}
        onSaved={() => {
          setCredentialEditSelection(null);
          showTopNotice('success', t('usage_stats.credentials_edit_saved'));
        }}
      />}
      <CredentialDetailDrawer
        open={credentialDetailOpen}
        selection={currentCredentialDetailSelection}
        timeZone={credentialTimeZone}
        fallbackFocusRef={credentialEditFallbackRef}
        quotaClockOffset={credentialsData.quotaClockOffset}
        onResetStats={handleCredentialStatsReset}
        onAuthRequired={onAuthRequired}
        requestLogAccessEnabled={requestLogAccessEnabled}
        onRequestLogOpen={handleRequestLogOpen}
        requestLogLoadingEventId={requestLogLoadingEventId}
        requestLogResponse={requestLogResponse}
        requestLogError={requestLogError}
        onRequestLogClose={handleRequestLogClose}
        onRequestLogDownload={handleRequestLogDownload}
        requestLogDownloading={requestLogDownloading}
        onEditSubscription={() => { if (currentCredentialDetailSelection) setCredentialEditSelection(currentCredentialDetailSelection); }}
        subscriptionRenewals={credentialsData.subscriptionRenewals}
        onRenewSubscription={handleCredentialDetailSubscriptionRenew}
        onUndoSubscriptionRenewal={handleCredentialDetailSubscriptionUndo}
        onClose={handleCredentialDetailClose}
      />
      <RequestEventsImportModal
        open={eventsImportModalOpen}
        onClose={handleEventsImportClose}
        onImported={handleEventsImported}
        onAuthRequired={onAuthRequired}
      />
      <ConfirmModal
        open={logoutConfirmOpen}
        title={t('usage_stats.logout_confirm_title')}
        description={t('usage_stats.logout_confirm_body')}
        cancelText={t('common.cancel')}
        confirmText={loggingOut ? t('common.loading') : t('usage_stats.logout_confirm_action')}
        confirmVariant="danger"
        loading={loggingOut}
        onClose={() => setLogoutConfirmOpen(false)}
        onConfirm={handleConfirmLogout}
      />
    </>
  );
}
