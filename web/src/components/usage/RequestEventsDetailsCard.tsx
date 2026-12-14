import React, {
  useCallback,
  useEffect,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
  type ReactNode,
} from 'react';
import { useVirtualizer } from '@tanstack/react-virtual';
import { useTranslation } from 'react-i18next';
import { Button } from '@/components/ui/Button';
import { Card } from '@/components/ui/Card';
import { EmptyState } from '@/components/ui/EmptyState';
import { IconButton } from '@/components/ui/IconButton';
import { MainActionButton } from '@/components/ui/MainActionButton';
import { PortalTooltip, usePortalTooltip } from '@/components/ui/PortalTooltip';
import { QuestionMarkHelp } from '@/components/ui/QuestionMarkHelp';
import { ProviderBrandIcon } from '@/components/ProviderBrandIcon';
import { Select } from '@/components/ui/Select';
import {
  IconArrowDownToLine,
  IconArrowUpFromLine,
  IconBrain,
  IconCheck,
  IconCopy,
  IconChevronDown,
  IconDatabaseArrowDown,
  IconDatabaseArrowUp,
  IconDownload,
  IconSettings,
} from '@/components/ui/icons';
import type { UsageEvent, UsageEventRequestLogResponse, UsageSourceFilterOption } from '@/lib/types';
import { useScrollBoundaryContainment } from '@/hooks/useScrollBoundaryContainment';
import { copyTextToClipboard } from '@/utils/clipboard';
import { compareModelNames } from '@/utils/modelSort';
import { parseRequestEndpoint } from '@/utils/usage/requestEndpoint';
import { formatServiceTier, formatServiceTierDetail } from '@/utils/usage/serviceTier';
import {
  buildUsageModelTooltipLines,
  getUsageModelDisplay,
  getUsageModelTooltip,
  type UsageModelTooltip,
} from '@/utils/usage/modelDisplay';
import {
  calculateCacheReadRate,
  formatDurationMs,
  formatCompactTokenValue,
  formatUsd,
  LATENCY_SOURCE_FIELD,
  normalizeAuthIndex,
} from '@/utils/usage';
import styles from './RequestEvents.module.scss';
import {
  REQUEST_EVENT_COLUMN_IDS,
  normalizeRequestEventColumnOrder,
  normalizeRequestEventVisibleColumnIds,
  type RequestEventColumnId,
} from './requestEventColumns';
import { RequestEventsColumnSettingsModal } from './RequestEventsColumnSettingsModal';
import { RequestEventLogModal } from './RequestEventLogModal';
import { RequestEventResultBadge } from './RequestEventResultBadge';
import { RequestEventRequestCell, RequestEventRequestType } from './RequestEventRequestCell';

export { splitRequestLogVirtualChunks } from './RequestEventLogModal';

export {
  REQUEST_EVENT_COLUMN_IDS,
  normalizeRequestEventColumnOrder,
  normalizeRequestEventVisibleColumnIds,
  toggleRequestEventColumnId,
  type RequestEventColumnId,
} from './requestEventColumns';

function UserAgentCopyButton({ value }: { value: string }) {
  const { t } = useTranslation();
  const [copyState, setCopyState] = useState<'idle' | 'copied' | 'failed'>('idle');
  const resetTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  useEffect(() => () => {
    if (resetTimerRef.current) clearTimeout(resetTimerRef.current);
  }, []);
  const handleCopy = async () => {
    try {
      await copyTextToClipboard(value);
      setCopyState('copied');
    } catch {
      setCopyState('failed');
    }
    if (resetTimerRef.current) clearTimeout(resetTimerRef.current);
    resetTimerRef.current = setTimeout(() => setCopyState('idle'), 1600);
  };
  const label = t(copyState === 'copied'
    ? 'usage_stats.request_events_log_copied_section'
    : copyState === 'failed'
      ? 'usage_stats.request_events_log_copy_failed_section'
      : 'usage_stats.request_events_log_copy_section', { section: t('usage_stats.user_agent') });
  return (
    <IconButton
      size="xs"
      variant="ghost"
      className={`${styles.requestEventsMetadataCopyButton} ${copyState === 'copied' ? styles.requestEventsMetadataCopyButtonCopied : ''} ${copyState === 'failed' ? styles.requestEventsMetadataCopyButtonFailed : ''}`.trim()}
      ariaLabel={label}
      onClick={() => void handleCopy()}
    >
      {copyState === 'copied' ? <IconCheck width="1em" height="1em" /> : <IconCopy width="1em" height="1em" />}
    </IconButton>
  );
}

const ALL_FILTER = '__all__';
const REQUEST_EVENT_VIRTUALIZATION_THRESHOLD = 50;
const REQUEST_EVENT_VIRTUAL_ROW_HEIGHT = 70;
const REQUEST_EVENT_VIRTUAL_OVERSCAN = 8;
const REQUEST_EVENT_VIRTUAL_INITIAL_VIEWPORT_HEIGHT = 760;
const REQUEST_EVENT_LOAD_MORE_THRESHOLD_PX = 1200;
const REQUEST_EVENT_CLIENT_IP_DISPLAY_LENGTH = 39;
const REQUEST_EVENT_X_FORWARDED_FOR_DISPLAY_LENGTH = 48;
const REQUEST_EVENT_USER_AGENT_DISPLAY_LENGTH = 48;
const REQUEST_EVENT_INTEGER_FORMATTER = new Intl.NumberFormat(undefined, { maximumFractionDigits: 0 });

type SelectOption = { value: string; label: string };

export type RequestEventExportFormat = 'csv' | 'json';

export const isRequestEventColumnSelectionControlled = (
  visibleColumnIds: readonly RequestEventColumnId[] | undefined,
  onVisibleColumnIdsChange: ((columnIds: RequestEventColumnId[]) => void) | undefined,
) => visibleColumnIds !== undefined && onVisibleColumnIdsChange !== undefined;

export const shouldCloseMenuOnFocusLeave = (
  container: { contains: (target: EventTarget) => boolean },
  nextFocus: EventTarget | null
): boolean => nextFocus === null || !container.contains(nextFocus);

export const shouldLoadMoreRequestEvents = ({
  scrollTop,
  clientHeight,
  scrollHeight,
  threshold = REQUEST_EVENT_LOAD_MORE_THRESHOLD_PX,
}: {
  scrollTop: number;
  clientHeight: number;
  scrollHeight: number;
  threshold?: number;
}): boolean => scrollHeight > 0 && scrollTop + clientHeight >= scrollHeight - Math.max(threshold, 0);

const appendSelectedOption = (
  options: SelectOption[],
  selectedValue: string,
  selectedLabel = selectedValue
) => {
  if (selectedValue === ALL_FILTER || options.some((option) => option.value === selectedValue)) {
    return options;
  }
  return [...options, { value: selectedValue, label: selectedLabel }];
};

type RequestEventRow = {
  event: UsageEvent;
  id: string;
  requestId: string;
  timestamp: string;
  timestampMs: number;
  timestampTimeLabel: string;
  timestampDateLabel: string;
  apiKey: string;
  model: string;
  responseModel: string;
  modelAlias: string;
  modelTooltip: UsageModelTooltip;
  reasoningEffort: string;
  speedMode: string;
  requestTier: string;
  effectiveTier: string;
  responseTier: string;
  requestType: string;
  endpoint: string;
  sourceRaw: string;
  source: string;
  sourceType: string;
  authIndex: string;
  isDelete: boolean;
  failed: boolean;
  latencyMs: number | null;
  latencyLabel: string;
  ttftMs: number | null;
  ttftLabel: string;
  speedTPS: number | null;
  speedLabel: string;
  clientIP: string;
  xForwardedFor: string;
  userAgent: string;
  inputTokens: number;
  outputTokens: number;
  reasoningTokens: number;
  cacheReadTokens: number;
  cacheCreationTokens: number;
  totalTokens: number;
  inputTokensDisplayLabel: string;
  outputTokensDisplayLabel: string;
  reasoningTokensDisplayLabel: string;
  cacheReadTokensDisplayLabel: string;
  cacheCreationTokensDisplayLabel: string;
  totalTokensDisplayLabel: string;
  inputTokensLabel: string;
  outputTokensLabel: string;
  reasoningTokensLabel: string;
  cacheReadTokensLabel: string;
  cacheCreationTokensLabel: string;
  totalTokensLabel: string;
  cacheReadRate: string;
  cost: number | null;
  costAvailable: boolean;
  costLabel: string;
  pricingStyle: string;
  executorType: string;
};

type RequestEventColumnDefinition = {
  id: RequestEventColumnId;
  label: string;
  header: ReactNode;
  renderCell: (row: RequestEventRow) => ReactNode;
};

type RequestEventTableRowProps = {
  row: RequestEventRow;
  columns: readonly RequestEventColumnDefinition[];
  virtualIndex?: number;
  measureElement?: (node: HTMLTableRowElement | null) => void;
};

type RequestEventsModelTooltipActions = Pick<ReturnType<typeof usePortalTooltip>,
  'showOnMouseEnter' | 'hideOnMouseLeave' | 'showOnFocus' | 'hideOnBlur'>;

type RequestEventsModelCellProps = {
  row: RequestEventRow;
  tooltipLines: string[];
  tooltipActions: RequestEventsModelTooltipActions;
  upstreamResponseLabel: string;
};

function RequestEventsTokenMetric({
  direction,
  label,
  value,
  fullValue,
}: {
  direction: 'input' | 'output';
  label: string;
  value: string;
  fullValue: string;
}) {
  const Icon = direction === 'input' ? IconArrowUpFromLine : IconArrowDownToLine;
  return (
    <span
      className={`${styles.requestEventsTokenMetric} ${direction === 'input' ? styles.requestEventsTokenMetricInput : styles.requestEventsTokenMetricOutput}`}
      role="img"
      aria-label={`${label}: ${fullValue}`}
      data-token-direction={direction}
      data-token-flow={direction === 'input' ? 'upload' : 'download'}
    >
      <span className={styles.requestEventsMetricIconSlot} aria-hidden="true">
        <Icon size={14} aria-hidden="true" />
      </span>
      <span>{value}</span>
    </span>
  );
}

function RequestEventsReasoningMetric({ label, value, fullValue }: { label: string; value: string; fullValue: string }) {
  return (
    <span
      className={`${styles.requestEventsTokenMetric} ${styles.requestEventsTokenMetricReasoning}`}
      role="img"
      aria-label={`${label}: ${fullValue}`}
      data-token-direction="reasoning"
    >
      <span className={styles.requestEventsMetricIconSlot} aria-hidden="true">
        <IconBrain size={12} aria-hidden="true" />
      </span>
      <span>{value}</span>
    </span>
  );
}

function RequestEventsCacheMetric({
  operation,
  label,
  value,
  fullValue,
}: {
  operation: 'read' | 'write';
  label: string;
  value: string;
  fullValue: string;
}) {
  const Icon = operation === 'read' ? IconDatabaseArrowUp : IconDatabaseArrowDown;
  return (
    <span
      className={`${styles.requestEventsCacheMetric} ${operation === 'read' ? styles.requestEventsCacheMetricRead : styles.requestEventsCacheMetricWrite}`}
      role="img"
      aria-label={`${label}: ${fullValue}`}
      data-cache-operation={operation}
      data-cache-flow={operation === 'read' ? 'upload' : 'download'}
    >
      <span className={styles.requestEventsMetricIconSlot} aria-hidden="true">
        <Icon className={styles.requestEventsCacheIcon} size={14} aria-hidden="true" />
      </span>
      <span>{value}</span>
    </span>
  );
}

function RequestEventsModelCell({
  row,
  tooltipLines,
  tooltipActions,
  upstreamResponseLabel,
}: RequestEventsModelCellProps) {
  const cellRef = useRef<HTMLTableCellElement | null>(null);

  useEffect(() => {
    const cell = cellRef.current;
    return () => {
      if (!cell) return;
      tooltipActions.hideOnMouseLeave(cell);
      tooltipActions.hideOnBlur(cell);
    };
  }, [tooltipActions]);

  const interactive = tooltipLines.length > 0;
  return (
    <td
      ref={cellRef}
      className={`${styles.modelCell} ${styles.requestEventsStackedCell}`}
      tabIndex={interactive ? 0 : undefined}
      aria-label={interactive ? tooltipLines.join('; ') : undefined}
      onMouseEnter={interactive
        ? (event) => tooltipActions.showOnMouseEnter(tooltipLines, event.currentTarget)
        : undefined}
      onMouseLeave={interactive
        ? (event) => tooltipActions.hideOnMouseLeave(event.currentTarget)
        : undefined}
      onFocus={interactive
        ? (event) => tooltipActions.showOnFocus(tooltipLines, event.currentTarget)
        : undefined}
      onBlur={interactive
        ? (event) => tooltipActions.hideOnBlur(event.currentTarget)
        : undefined}
    >
      <span className={styles.requestEventsStackedPrimary}>{row.model}</span>
      {row.responseModel ? (
        <span className={styles.requestEventsStackedResponse}>
          <span aria-hidden="true">↳ </span>{upstreamResponseLabel}: {row.responseModel}
        </span>
      ) : null}
      {row.modelAlias ? <span className={styles.requestEventsStackedSecondary}>{row.modelAlias}</span> : null}
    </td>
  );
}

const RequestEventTableRow = React.memo(function RequestEventTableRow({
  row,
  columns,
  virtualIndex,
  measureElement,
}: RequestEventTableRowProps) {
  return (
    <tr
      ref={measureElement}
      data-index={virtualIndex}
      aria-rowindex={virtualIndex === undefined ? undefined : virtualIndex + 2}
    >
      {columns.map((column) => (
        <React.Fragment key={column.id}>{column.renderCell(row)}</React.Fragment>
      ))}
    </tr>
  );
});

export interface RequestEventsDetailsCardProps {
  events: UsageEvent[];
  loading: boolean;
  totalCount: number;
  modelOptions: string[];
  sourceOptions: UsageSourceFilterOption[];
  modelFilter: string;
  sourceFilter: string;
  resultFilter: string;
  exportingFormat?: RequestEventExportFormat | null;
  hasMore?: boolean;
  loadingMore?: boolean;
  autoLoadMore?: boolean;
  reading?: boolean;
  restoring?: boolean;
  scrollResetVersion?: number;
  onTablePositionChange?: (atTop: boolean) => void;
  onStartReading?: () => void;
  onReturnToTop?: () => void;
  initialVisibleColumnIds?: readonly RequestEventColumnId[];
  initialColumnOrder?: readonly RequestEventColumnId[];
  visibleColumnIds?: readonly RequestEventColumnId[];
  columnOrder?: readonly RequestEventColumnId[];
  onModelFilterChange: (model: string) => void;
  onLoadMore?: () => void;
  onSourceFilterChange: (source: string) => void;
  onResultFilterChange: (result: string) => void;
  onImportOpen?: () => void;
  onExport?: (format: RequestEventExportFormat) => void;
  importExportDisabled?: boolean;
  onVisibleColumnIdsChange?: (columnIds: RequestEventColumnId[]) => void;
  onColumnOrderChange?: (columnIds: RequestEventColumnId[]) => void;
  requestLogAccessEnabled?: boolean;
  onRequestLogOpen?: (event: UsageEvent) => void;
  requestLogLoadingEventId?: string | null;
  requestLogResponse?: UsageEventRequestLogResponse | null;
  requestLogError?: string;
  onRequestLogClose?: () => void;
  onRequestLogDownload?: (eventId: string) => void;
  requestLogDownloading?: boolean;
}

const toNumber = (value: unknown): number => {
  const parsed = Number(value);
  if (!Number.isFinite(parsed)) return 0;
  return parsed;
};

const formatRequestEventTimestamp = (timestamp: string): { time: string; date: string } => {
  const match = timestamp.match(/^(\d{4})-(\d{2})-(\d{2})[T\s](\d{2}):(\d{2}):(\d{2})/);
  if (!match) return { time: timestamp || '-', date: '' };
  return {
    time: `${match[4]}:${match[5]}:${match[6]}`,
    date: `${match[1]}/${match[2]}/${match[3]}`,
  };
};

const formatCacheReadRate = (cacheReadTokens: number, inputTokens: number): string => {
  const value = calculateCacheReadRate({ inputTokens, cacheReadTokens });
  return value === null ? '-' : `${value.toFixed(2)}%`;
};

const formatTTFTMs = (ttftMs: number | null): string => {
  if (ttftMs === null || ttftMs <= 0) {
    return '-';
  }
  return formatDurationMs(ttftMs);
};

const formatSpeedTPS = (speedTPS: number | null): string => {
  if (speedTPS === null || speedTPS <= 0) {
    return '-';
  }
  return `${speedTPS.toFixed(1)} t/s`;
};

const truncateRequestEventMetadata = (value: string, maxLength: number): string => {
  const characters = Array.from(value);
  return characters.length <= maxLength
    ? value
    : `${characters.slice(0, maxLength).join('')}...`;
};

const buildServiceTierTooltipLines = (
  row: RequestEventRow,
  t: (key: string, options?: Record<string, string>) => string,
): string[] => [
  ['usage_stats.effective_speed_mode', row.effectiveTier],
  ['usage_stats.speed_mode', row.requestTier],
  ['usage_stats.response_speed_mode', row.responseTier],
].map(([labelKey, value]) => t('usage_stats.service_tier_tooltip', {
  label: t(labelKey),
  value: formatServiceTierDetail(value, t),
}));

const formatRequestEventMetricTooltipLine = (
  label: string,
  value: string,
  t: (key: string, options?: Record<string, string>) => string,
): string => t('usage_stats.request_events_metric_tooltip_line', { label, value });

const buildTokenTooltipLines = (
  row: RequestEventRow,
  t: (key: string, options?: Record<string, string>) => string,
): string[] => [
  formatRequestEventMetricTooltipLine(t('usage_stats.total_tokens'), row.totalTokensLabel, t),
  formatRequestEventMetricTooltipLine(t('usage_stats.input_tokens'), row.inputTokensLabel, t),
  formatRequestEventMetricTooltipLine(t('usage_stats.output_tokens'), row.outputTokensLabel, t),
  formatRequestEventMetricTooltipLine(t('usage_stats.reasoning_tokens'), row.reasoningTokensLabel, t),
];

const buildCacheTooltipLines = (
  row: RequestEventRow,
  t: (key: string, options?: Record<string, string>) => string,
): string[] => [
  formatRequestEventMetricTooltipLine(t('usage_stats.cache_rate'), row.cacheReadRate, t),
  formatRequestEventMetricTooltipLine(t('usage_stats.cache_read_tokens'), row.cacheReadTokensLabel, t),
  formatRequestEventMetricTooltipLine(t('usage_stats.cache_creation_tokens'), row.cacheCreationTokensLabel, t),
];

const buildModelTooltipLines = (
  row: RequestEventRow,
  t: (key: string, options?: Record<string, string>) => string,
): string[] => buildUsageModelTooltipLines(
  row.modelTooltip,
  {
    model: t('usage_stats.model_name'),
    responseModel: t('usage_stats.upstream_response_model'),
    modelAlias: t('usage_stats.model_alias'),
  },
  (label, value) => formatRequestEventMetricTooltipLine(label, value, t),
);

function RequestEventsExportMenu({
  label,
  csvLabel,
  jsonLabel,
  exportingFormat,
  onExport,
}: {
  label: string;
  csvLabel: string;
  jsonLabel: string;
  exportingFormat: RequestEventExportFormat | null;
  onExport?: (format: RequestEventExportFormat) => void;
}) {
  const [open, setOpen] = useState(false);
  const disabled = !onExport || exportingFormat !== null;

  const handleSelect = (format: RequestEventExportFormat) => {
    setOpen(false);
    onExport?.(format);
  };

  const handleTriggerClick = () => {
    if (disabled) return;
    setOpen((currentOpen) => !currentOpen);
  };

  const handleKeyDown = (event: React.KeyboardEvent<HTMLDivElement>) => {
    if (event.key === 'Escape') {
      setOpen(false);
    }
  };

  const handleBlur = (event: React.FocusEvent<HTMLDivElement>) => {
    if (shouldCloseMenuOnFocusLeave({
      contains: (target) => target instanceof Node && event.currentTarget.contains(target),
    }, event.relatedTarget)) {
      setOpen(false);
    }
  };

  return (
    <div
      className={styles.requestEventsExportMenu}
      onKeyDown={handleKeyDown}
      onBlur={handleBlur}
    >
      <MainActionButton
        type="button"
        aria-haspopup="menu"
        aria-expanded={open}
        disabled={disabled}
        loading={exportingFormat !== null}
        onClick={handleTriggerClick}
      >
        <IconDownload size={12} aria-hidden="true" />
        <span>{label}</span>
        <IconChevronDown size={12} aria-hidden="true" />
      </MainActionButton>
      {open && !disabled && (
        <div className={styles.requestEventsExportDropdown} role="menu" aria-label={label}>
          <button type="button" role="menuitem" onClick={() => handleSelect('csv')}>
            {csvLabel}
          </button>
          <button type="button" role="menuitem" onClick={() => handleSelect('json')}>
            {jsonLabel}
          </button>
        </div>
      )}
    </div>
  );
}

// 只有非空表格挂载此组件；位置、输入意图和虚拟器与其DOM一起销毁。
function RequestEventsViewport({
  rows,
  columns,
  totalCount,
  loading,
  loadingMore,
  hasMore,
  autoLoadMore,
  reading,
  restoring,
  onLoadMore,
  onStartReading,
  onReturnToTop,
  onTablePositionChange,
}: Pick<RequestEventsDetailsCardProps,
  'totalCount' | 'loading' | 'loadingMore' | 'hasMore' | 'autoLoadMore' | 'reading' | 'restoring'
  | 'onLoadMore' | 'onStartReading' | 'onReturnToTop' | 'onTablePositionChange'
> & { rows: RequestEventRow[]; columns: readonly RequestEventColumnDefinition[] }) {
  const { t } = useTranslation();
  const requestEventsTableWrapperRef = useRef<HTMLDivElement | null>(null);
  const lastScrollTopRef = useRef(0);
  const scrollIntentUntilRef = useRef(0);
  const scrollIntentDirectionRef = useRef(0);
  const leftTopRef = useRef(false);
  const returnTimerRef = useRef<ReturnType<typeof setTimeout> | undefined>(undefined);
  useEffect(() => () => clearTimeout(returnTimerRef.current), []);
  const virtualizeRows = rows.length > REQUEST_EVENT_VIRTUALIZATION_THRESHOLD;
  // 首屏也提前测量，首次切换虚拟列表时不对既有行的估值误差补偿滚动位置。
  // TanStack Virtual 依赖内部可变测量状态，不参与 React Compiler 自动记忆化。
  // eslint-disable-next-line react-hooks/incompatible-library
  const eventRowVirtualizer = useVirtualizer({
    count: rows.length,
    getScrollElement: () => requestEventsTableWrapperRef.current,
    estimateSize: () => REQUEST_EVENT_VIRTUAL_ROW_HEIGHT,
    overscan: REQUEST_EVENT_VIRTUAL_OVERSCAN,
    getItemKey: (index) => rows[index]?.id ?? index,
    initialRect: { width: 0, height: REQUEST_EVENT_VIRTUAL_INITIAL_VIEWPORT_HEIGHT },
    useAnimationFrameWithResizeObserver: true,
  });
  useLayoutEffect(() => {
    // 只移除已离开列表的尺寸；保留当前行的测量以平稳切换虚拟化。
    const currentKeys = new Set<React.Key>(rows.map((row) => row.id));
    for (const key of eventRowVirtualizer.itemSizeCache.keys()) {
      if (!currentKeys.has(key)) eventRowVirtualizer.itemSizeCache.delete(key);
    }
  }, [eventRowVirtualizer, rows]);
  const columnKey = columns.map((column) => column.id).sort().join(',');
  const measuredColumnsRef = useRef(columnKey);
  useLayoutEffect(() => {
    if (measuredColumnsRef.current !== columnKey) {
      measuredColumnsRef.current = columnKey;
      eventRowVirtualizer.measure();
    }
  }, [columnKey, eventRowVirtualizer]);
  const virtualRows = eventRowVirtualizer.getVirtualItems();
  const displayedRows = virtualizeRows ? virtualRows : rows.map((row, index) => ({ key: row.id, index }));
  const virtualPaddingTop = virtualRows.length > 0 ? virtualRows[0].start : 0;
  const virtualPaddingBottom = virtualRows.length > 0
    ? Math.max(eventRowVirtualizer.getTotalSize() - virtualRows[virtualRows.length - 1].end, 0)
    : 0;
  const markScrollIntent = () => {
    scrollIntentUntilRef.current = Date.now() + 1000;
    scrollIntentDirectionRef.current = 0;
  };
  const handleLoadMore = useCallback(() => {
    clearTimeout(returnTimerRef.current);
    if ((requestEventsTableWrapperRef.current?.scrollTop ?? 0) <= 8) leftTopRef.current = false;
    onStartReading?.();
    onLoadMore?.();
  }, [onLoadMore, onStartReading]);
  const handleTableScroll = useCallback((event: React.UIEvent<HTMLDivElement>) => {
    const scroller = event.currentTarget;
    const top = scroller.scrollTop;
    const direction = Math.sign(top - lastScrollTopRef.current);
    if (!direction) return;
    lastScrollTopRef.current = top;
    const atTop = top <= 8;
    onTablePositionChange?.(atTop);
    clearTimeout(returnTimerRef.current);
    // 一次输入允许同方向的连续滚动帧；反向程序位移不能沿用旧意图。
    const userScroll = Date.now() <= scrollIntentUntilRef.current
      && (scrollIntentDirectionRef.current === 0 || direction === scrollIntentDirectionRef.current);
    if (!userScroll) {
      scrollIntentUntilRef.current = 0;
      scrollIntentDirectionRef.current = 0;
      if (atTop) leftTopRef.current = false;
      return;
    }
    scrollIntentDirectionRef.current = direction;
    scrollIntentUntilRef.current = Date.now() + 300;
    if (!atTop) {
      leftTopRef.current = true;
      onStartReading?.();
    } else if (leftTopRef.current) {
      returnTimerRef.current = setTimeout(() => {
        if (scroller.scrollTop <= 8) {
          leftTopRef.current = false;
          scrollIntentUntilRef.current = 0;
          scrollIntentDirectionRef.current = 0;
          onReturnToTop?.();
        }
      }, 300);
    }
    if (!atTop && autoLoadMore && hasMore && !loading && !loadingMore && onLoadMore && shouldLoadMoreRequestEvents(scroller)) {
      handleLoadMore();
    }
  }, [autoLoadMore, handleLoadMore, hasMore, loading, loadingMore, onLoadMore, onReturnToTop, onStartReading, onTablePositionChange]);
  useEffect(() => {
    const scroller = requestEventsTableWrapperRef.current;
    if (!reading || !scroller || !autoLoadMore || !hasMore || loading || loadingMore || !onLoadMore) return;
    if (shouldLoadMoreRequestEvents(scroller)) handleLoadMore();
  }, [autoLoadMore, handleLoadMore, hasMore, loading, loadingMore, onLoadMore, reading, rows.length]);
  useScrollBoundaryContainment(requestEventsTableWrapperRef, true);

  return (
    <>
      <div
        ref={requestEventsTableWrapperRef}
        className={styles.requestEventsTableWrapper}
        data-virtualized={virtualizeRows}
        data-loaded-row-count={rows.length}
        onScroll={handleTableScroll}
        onWheel={(event) => { if (event.deltaY !== 0) markScrollIntent(); }}
        onTouchStart={markScrollIntent}
        onTouchMove={markScrollIntent}
        onPointerDown={markScrollIntent}
        onPointerMove={(event) => { if (event.buttons) markScrollIntent(); }}
        onKeyDown={(event) => { if (['ArrowUp', 'ArrowDown', 'PageUp', 'PageDown', 'Home', 'End', ' '].includes(event.key)) markScrollIntent(); }}
      >
        <table className={styles.table} aria-rowcount={totalCount + 1}>
          <thead>
            <tr>
              {columns.map((column) => (
                <React.Fragment key={column.id}>{column.header}</React.Fragment>
              ))}
            </tr>
          </thead>
          <tbody>
            {virtualizeRows && virtualPaddingTop > 0 && (
              <tr
                className={styles.requestEventsVirtualSpacerRow}
                style={{ height: `${virtualPaddingTop}px` }}
                aria-hidden="true"
              >
                <td colSpan={columns.length} />
              </tr>
            )}
            {displayedRows.map(({ key, index }) => (
              <RequestEventTableRow
                key={key}
                row={rows[index]}
                columns={columns}
                virtualIndex={index}
                measureElement={eventRowVirtualizer.measureElement}
              />
            ))}
            {virtualizeRows && virtualPaddingBottom > 0 && (
              <tr
                className={styles.requestEventsVirtualSpacerRow}
                style={{ height: `${virtualPaddingBottom}px` }}
                aria-hidden="true"
              >
                <td colSpan={columns.length} />
              </tr>
            )}
          </tbody>
        </table>
      </div>

      <div className={styles.requestEventsPaginationFooter}>
        <div className={styles.requestEventsPaginationControls}>
          <span
            className={styles.requestEventsPaginationPage}
            role="status"
            aria-live="polite"
            aria-atomic="true"
            aria-label={t('usage_stats.request_events_loaded_count', { loaded: rows.length, total: totalCount })}
          >
            <span className={styles.requestEventsPaginationLabel}>
              {t('usage_stats.request_events_loaded_label')}
            </span>
            <strong className={styles.requestEventsPaginationLoaded}>{rows.length}</strong>
            <span className={styles.requestEventsPaginationTotal} aria-hidden="true">
              / {totalCount}
            </span>
          </span>
          {hasMore && (
            <Button
              type="button"
              variant="secondary"
              size="sm"
              appearance="action"
              onClick={handleLoadMore}
              loading={loadingMore}
              disabled={loading && !restoring}
            >
              {loadingMore ? t('common.loading') : t('usage_stats.request_events_load_more')}
            </Button>
          )}
        </div>
      </div>
    </>
  );
}

export function RequestEventsDetailsCard({
  events,
  loading,
  totalCount,
  modelOptions: backendModelOptions,
  sourceOptions: backendSourceOptions,
  modelFilter,
  sourceFilter,
  resultFilter,
  exportingFormat = null,
  hasMore = false,
  loadingMore = false,
  autoLoadMore = true,
  reading = false,
  restoring = false,
  scrollResetVersion,
  onTablePositionChange,
  onStartReading,
  onReturnToTop,
  initialVisibleColumnIds,
  initialColumnOrder,
  visibleColumnIds,
  columnOrder,
  onModelFilterChange,
  onSourceFilterChange,
  onLoadMore,
  onResultFilterChange,
  onImportOpen,
  onExport,
  importExportDisabled = false,
  onVisibleColumnIdsChange,
  onColumnOrderChange,
  requestLogAccessEnabled = false,
  onRequestLogOpen,
  requestLogLoadingEventId = null,
  requestLogResponse = null,
  requestLogError = '',
  onRequestLogClose,
  onRequestLogDownload,
  requestLogDownloading = false,
}: RequestEventsDetailsCardProps) {
  const { t } = useTranslation();
  const {
    tooltip: requestEventsTooltip,
    showOnMouseEnter: handleRequestEventsTooltipMouseEnter,
    hideOnMouseLeave: handleRequestEventsTooltipMouseLeave,
    showOnFocus: handleRequestEventsTooltipFocus,
    hideOnBlur: handleRequestEventsTooltipBlur,
  } = usePortalTooltip();
  const [columnSettingsOpen, setColumnSettingsOpen] = useState(false);
  const [columnSettingsSession, setColumnSettingsSession] = useState(0);
  const prevScrollResetVersionRef = useRef(scrollResetVersion);
  useLayoutEffect(() => {
    if (scrollResetVersion === prevScrollResetVersionRef.current) return;
    prevScrollResetVersionRef.current = scrollResetVersion;
    onTablePositionChange?.(true);
  }, [onTablePositionChange, scrollResetVersion]);
  const latencyHint = t('usage_stats.latency_unit_hint', {
    field: LATENCY_SOURCE_FIELD,
    unit: t('usage_stats.duration_unit_ms'),
  });
  const ttftHint = t('usage_stats.ttft_hint');
  const speedHint = t('usage_stats.speed_hint');

  const rows = useMemo<RequestEventRow[]>(() => {
    return events.map((event, index) => {
      const timestamp = event.timestamp;
      const timestampMs = Date.parse(timestamp);
      const sourceRaw = String(event.source_raw ?? '').trim() || String(event.source ?? '').trim();
      const authIndexRaw = event.auth_index as unknown;
      const authIndex =
        authIndexRaw === null || authIndexRaw === undefined || authIndexRaw === ''
          ? '-'
          : normalizeAuthIndex(authIndexRaw) || '-';
      const source = String(event.source ?? '').trim() || '-';
      const sourceType = String(event.source_type ?? '').trim();
      const apiKey = String(event.api_key ?? '').trim() || '-';
      const modelDisplay = getUsageModelDisplay(event.model, event.response_model, event.model_alias);
      const modelTooltip = getUsageModelTooltip(event.model, event.response_model, event.model_alias);
      const model = modelDisplay.model;
      const reasoningEffort = String(event.reasoning_effort ?? '').trim() || '-';
      const requestTier = String(event.service_tier ?? '').trim();
      const effectiveTier = String(event.effective_service_tier ?? '').trim();
      const responseTier = String(event.response_service_tier ?? '').trim();
      const endpointFields = parseRequestEndpoint(event.endpoint);
      const timestampLabels = formatRequestEventTimestamp(timestamp);
      const inputTokens = Math.max(toNumber(event.tokens?.input_tokens), 0);
      const outputTokens = Math.max(toNumber(event.tokens?.output_tokens), 0);
      const reasoningTokens = Math.max(toNumber(event.tokens?.reasoning_tokens), 0);
      const cacheReadTokens = Math.max(toNumber(event.tokens?.cache_read_tokens), 0);
      const cacheCreationTokens = Math.max(toNumber(event.tokens?.cache_creation_tokens), 0);
      const totalTokens = Math.max(toNumber(event.tokens?.total_tokens), 0);
      const latencyMs = Number.isFinite(event.latency_ms) ? event.latency_ms : null;
      const ttftMs = Number.isFinite(event.ttft_ms) ? event.ttft_ms as number : null;
      const speedTPS = Number.isFinite(event.speed_tps) ? event.speed_tps as number : null;
      const clientIP = String(event.client_ip ?? '').trim() || '-';
      const xForwardedFor = String(event.x_forwarded_for ?? '').trim() || '-';
      const userAgent = String(event.user_agent ?? '').trim() || '-';
      const executorType = String(event.executor_type ?? '').trim() || '-';
      // 费用及可用状态来自后端持久化结果；前端只展示，不按当前价格重新计算。
      const costAvailable = event.cost_available === true;
      const cost = costAvailable ? Math.max(toNumber(event.cost_usd), 0) : null;
      const pricingStyle = event.pricing_style === 'claude'
        ? t('usage_stats.credentials_detail_pricing_style_claude')
        : event.pricing_style === 'openai'
          ? t('usage_stats.credentials_detail_pricing_style_openai')
          : '-';

      return {
        event,
        id: event.id ? String(event.id) : `${timestamp}-${model}-${sourceRaw || source}-${authIndex}-${index}`,
        requestId: String(event.request_id ?? '').trim(),
        timestamp,
        timestampMs: Number.isNaN(timestampMs) ? 0 : timestampMs,
        timestampTimeLabel: timestampLabels.time,
        timestampDateLabel: timestampLabels.date,
        apiKey,
        model,
        responseModel: modelDisplay.responseModel,
        modelAlias: modelDisplay.modelAlias,
        modelTooltip,
        reasoningEffort,
        speedMode: effectiveTier
          ? formatServiceTier(effectiveTier, t)
          : `${formatServiceTier(requestTier, t)} / ${formatServiceTier(responseTier, t)}`,
        requestTier,
        effectiveTier,
        responseTier,
        requestType: endpointFields.requestType,
        endpoint: endpointFields.endpoint,
        sourceRaw: sourceRaw || '-',
        source,
        sourceType,
        authIndex,
        isDelete: event.isDelete === true,
        failed: event.failed === true,
        latencyMs,
        latencyLabel: formatDurationMs(latencyMs),
        ttftMs,
        ttftLabel: formatTTFTMs(ttftMs),
        speedTPS,
        speedLabel: formatSpeedTPS(speedTPS),
        clientIP,
        xForwardedFor,
        userAgent,
        inputTokens,
        outputTokens,
        reasoningTokens,
        cacheReadTokens,
        cacheCreationTokens,
        totalTokens,
        inputTokensDisplayLabel: formatCompactTokenValue(inputTokens),
        outputTokensDisplayLabel: formatCompactTokenValue(outputTokens),
        reasoningTokensDisplayLabel: formatCompactTokenValue(reasoningTokens),
        cacheReadTokensDisplayLabel: formatCompactTokenValue(cacheReadTokens),
        cacheCreationTokensDisplayLabel: formatCompactTokenValue(cacheCreationTokens),
        totalTokensDisplayLabel: formatCompactTokenValue(totalTokens),
        inputTokensLabel: REQUEST_EVENT_INTEGER_FORMATTER.format(inputTokens),
        outputTokensLabel: REQUEST_EVENT_INTEGER_FORMATTER.format(outputTokens),
        reasoningTokensLabel: REQUEST_EVENT_INTEGER_FORMATTER.format(reasoningTokens),
        cacheReadTokensLabel: REQUEST_EVENT_INTEGER_FORMATTER.format(cacheReadTokens),
        cacheCreationTokensLabel: REQUEST_EVENT_INTEGER_FORMATTER.format(cacheCreationTokens),
        totalTokensLabel: REQUEST_EVENT_INTEGER_FORMATTER.format(totalTokens),
        cacheReadRate: formatCacheReadRate(cacheReadTokens, inputTokens),
        cost,
        costAvailable,
        costLabel: costAvailable && cost !== null ? formatUsd(cost) : '-',
        pricingStyle,
        executorType,
      };
    });
  }, [events, t]);
  const [internalVisibleColumnIds, setInternalVisibleColumnIds] = useState<RequestEventColumnId[]>(() => (
    normalizeRequestEventVisibleColumnIds(initialVisibleColumnIds ?? visibleColumnIds ?? REQUEST_EVENT_COLUMN_IDS)
  ));
  const [internalColumnOrder, setInternalColumnOrder] = useState<RequestEventColumnId[]>(() => (
    normalizeRequestEventColumnOrder(initialColumnOrder ?? columnOrder ?? REQUEST_EVENT_COLUMN_IDS)
  ));
  const isColumnSelectionControlled = isRequestEventColumnSelectionControlled(visibleColumnIds, onVisibleColumnIdsChange);
  const isColumnOrderControlled = columnOrder !== undefined && onColumnOrderChange !== undefined;
  const selectedVisibleColumnIds = isColumnSelectionControlled && visibleColumnIds !== undefined
    ? visibleColumnIds
    : internalVisibleColumnIds;
  const selectedColumnOrder = isColumnOrderControlled && columnOrder !== undefined
    ? columnOrder
    : internalColumnOrder;

  const effectiveVisibleColumnIds = useMemo(
    () => normalizeRequestEventVisibleColumnIds(selectedVisibleColumnIds),
    [selectedVisibleColumnIds]
  );
  const effectiveVisibleColumnIdSet = useMemo(
    () => new Set<RequestEventColumnId>(effectiveVisibleColumnIds),
    [effectiveVisibleColumnIds]
  );
  const effectiveColumnOrder = useMemo(
    () => normalizeRequestEventColumnOrder(selectedColumnOrder),
    [selectedColumnOrder]
  );
  const handleColumnSettingsApply = useCallback((
    nextVisibleColumnIds: RequestEventColumnId[],
    nextColumnOrder: RequestEventColumnId[],
  ) => {
    if (!isColumnSelectionControlled) {
      setInternalVisibleColumnIds(nextVisibleColumnIds);
    }
    if (!isColumnOrderControlled) {
      setInternalColumnOrder(nextColumnOrder);
    }
    onVisibleColumnIdsChange?.(nextVisibleColumnIds);
    onColumnOrderChange?.(nextColumnOrder);
  }, [isColumnOrderControlled, isColumnSelectionControlled, onColumnOrderChange, onVisibleColumnIdsChange]);
  const renderClientMetadataCell = useCallback((value: string, maxLength: number, copyable = false) => {
    const hasValue = value !== '-';
    const tooltipLines = [value];
    return (
      <td
        className={`${styles.requestEventsNoWrapCell} ${styles.requestEventsTooltipCell}`}
        tabIndex={hasValue ? 0 : undefined}
        aria-label={hasValue ? value : undefined}
        onMouseEnter={hasValue
          ? (event) => handleRequestEventsTooltipMouseEnter(tooltipLines, event.currentTarget)
          : undefined}
        onMouseLeave={hasValue
          ? (event) => handleRequestEventsTooltipMouseLeave(event.currentTarget)
          : undefined}
        onFocus={hasValue
          ? (event) => handleRequestEventsTooltipFocus(tooltipLines, event.currentTarget)
          : undefined}
        onBlur={hasValue
          ? (event) => handleRequestEventsTooltipBlur(event.currentTarget)
          : undefined}
      >
        {truncateRequestEventMetadata(value, maxLength)}
        {copyable && hasValue && <UserAgentCopyButton key={value} value={value} />}
      </td>
    );
  }, [
    handleRequestEventsTooltipBlur,
    handleRequestEventsTooltipFocus,
    handleRequestEventsTooltipMouseEnter,
    handleRequestEventsTooltipMouseLeave,
  ]);

  const modelOptions = useMemo(() => {
    const options = appendSelectedOption(
      backendModelOptions.map((model) => ({ value: model, label: model })),
      modelFilter,
    ).sort((left, right) => compareModelNames(left.value, right.value));
    return [
      { value: ALL_FILTER, label: t('usage_stats.filter_all') },
      ...options,
    ];
  }, [backendModelOptions, modelFilter, t]);

  const sourceOptions = useMemo(() => {
    const options = [
      { value: ALL_FILTER, label: t('usage_stats.filter_all') },
      ...backendSourceOptions.map((source) => ({ value: source.value, label: source.displayName || source.label || source.value })),
    ];
    const selectedSource = backendSourceOptions.find((source) => source.value === sourceFilter);
    const selectedLabel = selectedSource?.displayName || selectedSource?.label;
    return appendSelectedOption(options, sourceFilter, selectedLabel || sourceFilter);
  }, [backendSourceOptions, sourceFilter, t]);

  const resultOptions = useMemo(
    () => [
      { value: ALL_FILTER, label: t('usage_stats.filter_all') },
      { value: 'success', label: t('usage_stats.success') },
      { value: 'failed', label: t('usage_stats.failure') },
    ],
    [t]
  );

  const modelOptionSet = useMemo(
    () => new Set(modelOptions.map((option) => option.value)),
    [modelOptions]
  );
  const sourceOptionSet = useMemo(
    () => new Set(sourceOptions.map((option) => option.value)),
    [sourceOptions]
  );
  const resultOptionSet = useMemo(
    () => new Set(resultOptions.map((option) => option.value)),
    [resultOptions]
  );

  const effectiveModelFilter = modelOptionSet.has(modelFilter) ? modelFilter : ALL_FILTER;
  const effectiveSourceFilter = sourceOptionSet.has(sourceFilter) ? sourceFilter : ALL_FILTER;
  const effectiveResultFilter = resultOptionSet.has(resultFilter) ? resultFilter : ALL_FILTER;

  const modelTooltipActions = useMemo<RequestEventsModelTooltipActions>(() => ({
    showOnMouseEnter: handleRequestEventsTooltipMouseEnter,
    hideOnMouseLeave: handleRequestEventsTooltipMouseLeave,
    showOnFocus: handleRequestEventsTooltipFocus,
    hideOnBlur: handleRequestEventsTooltipBlur,
  }), [
    handleRequestEventsTooltipBlur,
    handleRequestEventsTooltipFocus,
    handleRequestEventsTooltipMouseEnter,
    handleRequestEventsTooltipMouseLeave,
  ]);

  const columnDefinitions = useMemo<RequestEventColumnDefinition[]>(() => {
    const definitions: RequestEventColumnDefinition[] = [
      {
        id: 'timestamp',
        label: t('usage_stats.request_events_timestamp'),
        header: <th className={styles.requestEventsNoWrapCell}>{t('usage_stats.request_events_timestamp')}</th>,
        renderCell: (row) => (
          <td title={row.timestamp} className={`${styles.requestEventsNoWrapCell} ${styles.requestEventsStackedCell}`}>
            <span className={styles.requestEventsStackedPrimary}>{row.timestampTimeLabel}</span>
            {row.timestampDateLabel ? <span className={styles.requestEventsStackedSecondary}>{row.timestampDateLabel}</span> : null}
          </td>
        ),
      },
      {
        id: 'api_key',
        label: t('usage_stats.api_key_filter'),
        header: <th>{t('usage_stats.api_key_filter')}</th>,
        renderCell: (row) => <td className={`${styles.requestEventsAPIKeyCell} ${styles.requestEventsPrimaryCell}`} title={row.apiKey}>{row.apiKey}</td>,
      },
      {
        id: 'source',
        label: t('usage_stats.request_events_source'),
        header: <th>{t('usage_stats.request_events_source')}</th>,
        renderCell: (row) => (
          <td className={styles.requestEventsSourceCell} title={row.source}>
            <span className={styles.requestEventsSourceStack}>
              <span className={styles.requestEventsSourceIdentity}>
                <ProviderBrandIcon providerType={row.sourceType} size={25} />
                <span className={styles.requestEventsSourceValue}>{row.source}</span>
              </span>
              {row.isDelete ? (
                <span className={styles.requestEventsSourceTags}>
                  <span className={styles.requestEventsDeletedTag}>{t('usage_stats.deleted')}</span>
                </span>
              ) : null}
            </span>
          </td>
        ),
      },
      {
        id: 'model',
        label: t('usage_stats.model_name'),
        header: <th>{t('usage_stats.model_name')}</th>,
        renderCell: (row) => (
          <RequestEventsModelCell
            row={row}
            tooltipLines={buildModelTooltipLines(row, t)}
            tooltipActions={modelTooltipActions}
            upstreamResponseLabel={t('usage_stats.upstream_response_model')}
          />
        ),
      },
      {
        id: 'reasoning_effort',
        label: t('usage_stats.reasoning_effort'),
        header: <th className={styles.requestEventsNoWrapCell} title={t('usage_stats.reasoning_effort_hint')}>{t('usage_stats.reasoning_effort')}</th>,
        renderCell: (row) => <td className={`${styles.requestEventsNoWrapCell} ${styles.requestEventsPrimaryCell}`}>{row.reasoningEffort}</td>,
      },
      {
        // 列 ID 是浏览器偏好的持久化键，沿用以保留用户的显示与排序设置。
        id: 'service_tier',
        label: t('usage_stats.speed_mode'),
        header: <th className={styles.requestEventsNoWrapCell}>{t('usage_stats.speed_mode')}</th>,
        renderCell: (row) => {
          const tooltipLines = buildServiceTierTooltipLines(row, t);
          return (
            <td
              className={`${styles.requestEventsNoWrapCell} ${styles.requestEventsTooltipCell} ${styles.requestEventsPrimaryCell}`}
              tabIndex={0}
              aria-label={tooltipLines.join('; ')}
              onMouseEnter={(event) => handleRequestEventsTooltipMouseEnter(tooltipLines, event.currentTarget)}
              onMouseLeave={(event) => handleRequestEventsTooltipMouseLeave(event.currentTarget)}
              onFocus={(event) => handleRequestEventsTooltipFocus(tooltipLines, event.currentTarget)}
              onBlur={(event) => handleRequestEventsTooltipBlur(event.currentTarget)}
            >
              {row.speedMode}
            </td>
          );
        },
      },
      {
        id: 'result',
        label: t('usage_stats.request_events_result'),
        header: <th className={styles.requestEventsNoWrapCell}>{t('usage_stats.request_events_result')}</th>,
        renderCell: (row) => {
          const loading = requestLogLoadingEventId === row.id;
          const canOpenLog = Boolean(requestLogAccessEnabled && row.requestId && onRequestLogOpen);
          return (
            <td className={styles.requestEventsNoWrapCell}>
              <RequestEventResultBadge
                failed={row.failed}
                loading={loading}
                onOpen={canOpenLog ? () => onRequestLogOpen?.(row.event) : undefined}
              />
            </td>
          );
        },
      },
      {
        id: 'request_type',
        label: t('usage_stats.request_events_request'),
        header: <th className={styles.requestEventsNoWrapCell}>{t('usage_stats.request_events_request')}</th>,
        renderCell: (row) => (
          <RequestEventRequestCell
            event={row.event}
            requestType={row.requestType}
            className={`${styles.requestEventsNoWrapCell} ${styles.requestEventsStackedCell}`}
            tooltipActions={modelTooltipActions}
          >
            <span className={styles.requestEventsStackedPrimary}>
              <RequestEventRequestType requestType={row.requestType} stream={row.event.stream} />
            </span>
            <span className={styles.requestEventsStackedSecondary}>{row.endpoint}</span>
          </RequestEventRequestCell>
        ),
      },
      {
        id: 'latency',
        label: t('usage_stats.request_events_latency'),
        header: <th className={styles.requestEventsNoWrapCell} title={`${latencyHint}; ${ttftHint}`}>{t('usage_stats.request_events_latency')}</th>,
        renderCell: (row) => (
          <td className={`${styles.requestEventsNoWrapCell} ${styles.requestEventsStackedCell}`}>
            <span className={styles.requestEventsStackedPrimary}>{row.latencyLabel}</span>
            <span className={styles.requestEventsStackedSecondary}>
              <span className={styles.requestEventsStackedLabel}>{t('usage_stats.ttft')}</span> {row.ttftLabel}
            </span>
          </td>
        ),
      },
      {
        id: 'speed',
        label: t('usage_stats.speed'),
        header: <th className={styles.requestEventsNoWrapCell} title={speedHint}>{t('usage_stats.speed')}</th>,
        renderCell: (row) => <td className={`${styles.requestEventsNoWrapCell} ${styles.requestEventsPrimaryCell}`}>{row.speedLabel}</td>,
      },
      {
        id: 'total_tokens',
        label: t('usage_stats.request_events_tokens'),
        header: <th className={styles.requestEventsNoWrapCell}>{t('usage_stats.request_events_tokens')}</th>,
        renderCell: (row) => {
          const tooltipLines = buildTokenTooltipLines(row, t);
          return (
            <td
              className={`${styles.requestEventsNoWrapCell} ${styles.requestEventsStackedCell} ${styles.requestEventsTooltipCell}`}
              tabIndex={0}
              aria-label={tooltipLines.join('; ')}
              onMouseEnter={(event) => handleRequestEventsTooltipMouseEnter(tooltipLines, event.currentTarget)}
              onMouseLeave={(event) => handleRequestEventsTooltipMouseLeave(event.currentTarget)}
              onFocus={(event) => handleRequestEventsTooltipFocus(tooltipLines, event.currentTarget)}
              onBlur={(event) => handleRequestEventsTooltipBlur(event.currentTarget)}
            >
              <span className={styles.requestEventsStackedPrimary}>{row.totalTokensDisplayLabel}</span>
              <div className={styles.requestEventsTokenMetricRow}>
                <RequestEventsTokenMetric
                  direction="input"
                  label={t('usage_stats.input_tokens')}
                  value={row.inputTokensDisplayLabel}
                  fullValue={row.inputTokensLabel}
                />
              </div>
              <div className={styles.requestEventsTokenMetricRow}>
                <RequestEventsTokenMetric
                  direction="output"
                  label={t('usage_stats.output_tokens')}
                  value={row.outputTokensDisplayLabel}
                  fullValue={row.outputTokensLabel}
                />
                <RequestEventsReasoningMetric
                  label={t('usage_stats.reasoning_tokens')}
                  value={row.reasoningTokensDisplayLabel}
                  fullValue={row.reasoningTokensLabel}
                />
              </div>
            </td>
          );
        },
      },
      {
        id: 'cache_read_rate',
        label: t('usage_stats.request_events_cache'),
        header: <th className={styles.requestEventsNoWrapCell}>{t('usage_stats.request_events_cache')}</th>,
        renderCell: (row) => {
          const tooltipLines = buildCacheTooltipLines(row, t);
          return (
            <td
              className={`${styles.requestEventsNoWrapCell} ${styles.requestEventsStackedCell} ${styles.requestEventsTooltipCell}`}
              tabIndex={0}
              aria-label={tooltipLines.join('; ')}
              onMouseEnter={(event) => handleRequestEventsTooltipMouseEnter(tooltipLines, event.currentTarget)}
              onMouseLeave={(event) => handleRequestEventsTooltipMouseLeave(event.currentTarget)}
              onFocus={(event) => handleRequestEventsTooltipFocus(tooltipLines, event.currentTarget)}
              onBlur={(event) => handleRequestEventsTooltipBlur(event.currentTarget)}
            >
              <span className={styles.requestEventsCacheRate}>
                {row.cacheReadRate}
              </span>
              <div className={styles.requestEventsCacheMetrics}>
                <RequestEventsCacheMetric
                  operation="read"
                  label={t('usage_stats.cache_read_tokens')}
                  value={row.cacheReadTokensDisplayLabel}
                  fullValue={row.cacheReadTokensLabel}
                />
                <RequestEventsCacheMetric
                  operation="write"
                  label={t('usage_stats.cache_creation_tokens')}
                  value={row.cacheCreationTokensDisplayLabel}
                  fullValue={row.cacheCreationTokensLabel}
                />
              </div>
            </td>
          );
        },
      },
      {
        id: 'total_cost',
        label: t('usage_stats.request_events_cost'),
        header: <th className={styles.requestEventsNoWrapCell}>{t('usage_stats.request_events_cost')}</th>,
        renderCell: (row) => (
          <td className={`${styles.requestEventsNoWrapCell} ${styles.requestEventsStackedCell}`} title={row.costAvailable ? undefined : t('usage_stats.cost_need_price')}>
            <span className={styles.requestEventsStackedPrimary}>{row.costLabel}</span>
            <span className={styles.requestEventsStackedSecondary}>{row.pricingStyle}</span>
          </td>
        ),
      },
      {
        id: 'executor_type',
        label: t('usage_stats.credentials_detail_executor'),
        header: <th className={styles.requestEventsNoWrapCell}>{t('usage_stats.credentials_detail_executor')}</th>,
        renderCell: (row) => <td className={`${styles.requestEventsExecutorCell} ${styles.requestEventsPrimaryCell}`} title={row.executorType}>{row.executorType}</td>,
      },
      {
        id: 'client_ip',
        label: t('usage_stats.client_ip'),
        header: <th className={styles.requestEventsNoWrapCell}>{t('usage_stats.client_ip')}</th>,
        renderCell: (row) => renderClientMetadataCell(
          row.clientIP,
          REQUEST_EVENT_CLIENT_IP_DISPLAY_LENGTH,
        ),
      },
      {
        id: 'x_forwarded_for',
        label: t('usage_stats.x_forwarded_for'),
        header: <th className={styles.requestEventsNoWrapCell}>{t('usage_stats.x_forwarded_for')}</th>,
        renderCell: (row) => renderClientMetadataCell(
          row.xForwardedFor,
          REQUEST_EVENT_X_FORWARDED_FOR_DISPLAY_LENGTH,
        ),
      },
      {
        id: 'user_agent',
        label: t('usage_stats.user_agent'),
        header: <th className={styles.requestEventsNoWrapCell}>{t('usage_stats.user_agent')}</th>,
        renderCell: (row) => renderClientMetadataCell(
          row.userAgent,
          REQUEST_EVENT_USER_AGENT_DISPLAY_LENGTH,
          true,
        ),
      },
    ];

    return definitions;
  }, [
    handleRequestEventsTooltipBlur,
    handleRequestEventsTooltipFocus,
    handleRequestEventsTooltipMouseEnter,
    handleRequestEventsTooltipMouseLeave,
    latencyHint,
    modelTooltipActions,
    onRequestLogOpen,
    requestLogAccessEnabled,
    requestLogLoadingEventId,
    renderClientMetadataCell,
    speedHint,
    t,
    ttftHint,
  ]);

  const visibleColumns = useMemo(() => {
    const definitionsById = new Map(columnDefinitions.map((definition) => [definition.id, definition]));
    return effectiveColumnOrder.flatMap((columnId) => {
      const definition = definitionsById.get(columnId);
      return definition && effectiveVisibleColumnIdSet.has(columnId) ? [definition] : [];
    });
  }, [columnDefinitions, effectiveColumnOrder, effectiveVisibleColumnIdSet]);
  const columnOptions = useMemo(
    () => columnDefinitions.map((definition) => ({ id: definition.id, label: definition.label })),
    [columnDefinitions]
  );

  const requestEventsHelp = t('usage_stats.request_events_help');
  const hasActiveFilters =
    modelFilter !== ALL_FILTER ||
    sourceFilter !== ALL_FILTER ||
    resultFilter !== ALL_FILTER;


  const handleClearFilters = () => {
    onModelFilterChange(ALL_FILTER);
    onSourceFilterChange(ALL_FILTER);
    onResultFilterChange(ALL_FILTER);
  };

  return (
    <>
      <Card
        className={styles.requestEventsCard}
        variant="flush"
        title={t('usage_stats.request_events_title')}
        titleMeta={
          <div className={styles.requestEventsTitleMeta}>
            <QuestionMarkHelp
              label={t('usage_stats.request_events_help_label')}
              description={requestEventsHelp}
              positioning={{
                align: 'center',
                estimatedHeight: 96,
                maxWidth: 280,
                offset: 10,
                viewportPadding: 8,
              }}
            >
              <span>{requestEventsHelp}</span>
            </QuestionMarkHelp>
            <span className={styles.requestEventsCountBadge}>
              {t('usage_stats.request_events_total_count', { count: totalCount })}
            </span>
          </div>
        }
        extra={
          <div className={styles.requestEventsActions}>
            <MainActionButton
              type="button"
              data-request-events-column-settings-trigger="true"
              aria-label={t('usage_stats.request_events_columns')}
              onClick={() => {
                // 新会话重新挂载草稿状态，取消或关闭后不会复用上一次未提交修改。
                setColumnSettingsSession((currentSession) => currentSession + 1);
                setColumnSettingsOpen(true);
              }}
            >
              <IconSettings size={12} aria-hidden="true" />
              <span>{t('usage_stats.request_events_columns')}</span>
            </MainActionButton>
            {onImportOpen && (
              <MainActionButton
                type="button"
                data-request-events-import-trigger="true"
                aria-label={t('usage_stats.import')}
                disabled={importExportDisabled}
                onClick={onImportOpen}
              >
                <IconArrowUpFromLine size={12} aria-hidden="true" />
                <span>{t('usage_stats.import')}</span>
              </MainActionButton>
            )}
            <RequestEventsExportMenu
              label={t('usage_stats.export')}
              csvLabel={t('usage_stats.export_csv')}
              jsonLabel={t('usage_stats.export_json')}
              exportingFormat={exportingFormat}
              onExport={importExportDisabled ? undefined : onExport}
            />
          </div>
        }
      >
        <div className={styles.requestEventsToolbar}>
          <div className={styles.requestEventsFiltersGroup}>
            {/* 控件已有 aria-label，外层避免使用 label 将标题和空隙的点击转交给控件。 */}
            <div className={styles.requestEventsFilterItem}>
              <span className={styles.requestEventsFilterLabel}>
                {t('usage_stats.request_events_filter_model')}
              </span>
              <Select
                value={effectiveModelFilter}
                options={modelOptions}
                onChange={onModelFilterChange}
                size="lg"
                search={{
                  placeholder: t('usage_stats.request_events_search_model'),
                  noResultsText: t('usage_stats.request_events_no_matching_models'),
                }}
                className={styles.requestEventsSelect}
                ariaLabel={t('usage_stats.request_events_filter_model')}
                fullWidth={false}
              />
            </div>
            <div className={styles.requestEventsFilterItem}>
              <span className={styles.requestEventsFilterLabel}>
                {t('usage_stats.request_events_filter_source')}
              </span>
              <Select
                value={effectiveSourceFilter}
                options={sourceOptions}
                onChange={onSourceFilterChange}
                size="lg"
                search={{
                  placeholder: t('usage_stats.request_events_search_source'),
                  noResultsText: t('usage_stats.request_events_no_matching_sources'),
                }}
                className={styles.requestEventsSelect}
                ariaLabel={t('usage_stats.request_events_filter_source')}
                fullWidth={false}
              />
            </div>
            <div className={styles.requestEventsFilterItem}>
              <span className={styles.requestEventsFilterLabel}>
                {t('usage_stats.request_events_filter_result')}
              </span>
              <Select
                value={effectiveResultFilter}
                options={resultOptions}
                onChange={onResultFilterChange}
                size="lg"
                className={styles.requestEventsResultSelect}
                ariaLabel={t('usage_stats.request_events_filter_result')}
                fullWidth={false}
              />
            </div>
            <div className={styles.requestEventsFilterActionSlot}>
              <Button
                variant="ghost"
                size="sm"
                appearance="action"
                onClick={handleClearFilters}
                disabled={!hasActiveFilters}
              >
                {t('usage_stats.clear_filters')}
              </Button>
            </div>
          </div>
        </div>

        {loading && rows.length === 0 ? (
          <div className={styles.hint}>{t('common.loading')}</div>
        ) : rows.length === 0 ? (
          <EmptyState
            className={styles.requestEventsEmptyState}
            title={t('usage_stats.request_events_empty_title')}
            description={t('usage_stats.request_events_empty_desc')}
          />
        ) : (
          <RequestEventsViewport
            key={scrollResetVersion ?? 0}
            rows={rows}
            columns={visibleColumns}
            totalCount={totalCount}
            loading={loading}
            loadingMore={loadingMore}
            hasMore={hasMore}
            autoLoadMore={autoLoadMore}
            reading={reading}
            restoring={restoring}
            onLoadMore={onLoadMore}
            onStartReading={onStartReading}
            onReturnToTop={onReturnToTop}
            onTablePositionChange={onTablePositionChange}
          />
        )}
      </Card>
      <RequestEventsColumnSettingsModal
        key={columnSettingsSession}
        open={columnSettingsOpen}
        options={columnOptions}
        visibleColumnIds={effectiveVisibleColumnIds}
        columnOrder={effectiveColumnOrder}
        onApply={handleColumnSettingsApply}
        onClose={() => setColumnSettingsOpen(false)}
      />
      <PortalTooltip tooltip={requestEventsTooltip} />
      <RequestEventLogModal
        loadingEventId={requestLogLoadingEventId}
        response={requestLogResponse}
        error={requestLogError}
        onClose={onRequestLogClose}
        onDownload={onRequestLogDownload}
        downloading={requestLogDownloading}
      />
    </>
  );
}
