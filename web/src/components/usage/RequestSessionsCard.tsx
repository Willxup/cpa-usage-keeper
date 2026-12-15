import { useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { Card } from '@/components/ui/Card';
import { Button } from '@/components/ui/Button';
import { EmptyState } from '@/components/ui/EmptyState';
import { IconCheck, IconCopy } from '@/components/ui/icons';
import { InlineNotice } from '@/components/ui/InlineNotice';
import { LoadingSpinner } from '@/components/ui/LoadingSpinner';
import { PortalTooltip, usePortalTooltip } from '@/components/ui/PortalTooltip';
import { QuestionMarkHelp } from '@/components/ui/QuestionMarkHelp';
import { useScrollBoundaryContainment } from '@/hooks/useScrollBoundaryContainment';
import type { UsageSession } from '@/lib/types';
import { copyTextToClipboard } from '@/utils/clipboard';
import { formatCompactTokenValue, formatDurationMs, formatUsd } from '@/utils/usage';
import { calculateHealthActivityLevel } from '@/utils/usage/health';
import { RequestEventsTokenMetric, RequestEventsReasoningMetric, RequestEventsCacheMetric, formatSessionActivityRange } from './RequestEventMetrics';
import { SessionClientIcon } from './SessionClientIcon';
import { SessionComposition } from './SessionComposition';
import shared from './RequestEvents.module.scss';
import styles from './RequestSessionsCard.module.scss';

function SessionID({ value, onNotify }: { value: string; onNotify?: (kind: 'success' | 'error', message: string) => void }) {
  const { t } = useTranslation();
  const [result, setResult] = useState<'idle' | 'copied' | 'failed'>('idle');
  const timer = useRef<ReturnType<typeof setTimeout> | null>(null);
  useEffect(() => () => { if (timer.current) clearTimeout(timer.current); }, []);
  const label = t(result === 'idle' ? 'usage_stats.request_sessions_copy_id' : result === 'copied' ? 'usage_stats.request_sessions_copied_id' : 'usage_stats.request_sessions_copy_failed', { id: value });
  const characters = Array.from(value);
  const short = characters.length > 10 ? `${characters.slice(0, 4).join('')}…${characters.slice(-4).join('')}` : value;
  const copy = async () => {
    try {
      await copyTextToClipboard(value);
      setResult('copied');
      onNotify?.('success', t('usage_stats.request_sessions_copied_id', { id: value }));
    } catch {
      setResult('failed');
      onNotify?.('error', t('usage_stats.request_sessions_copy_failed', { id: value }));
    }
    if (timer.current) clearTimeout(timer.current);
    timer.current = setTimeout(() => setResult('idle'), 1600);
  };
  const stateClass = result === 'copied' ? styles.sessionIDCopied : result === 'failed' ? styles.sessionIDFailed : '';
  return (
    <button className={`${styles.sessionID} ${stateClass}`.trim()} type="button" title={value} aria-label={label} data-copy-state={result} onClick={() => void copy()}>
      <span>{short}</span>
      <span className={styles.copyIndicator} aria-hidden="true">
        {result === 'copied' ? <IconCheck size={13} /> : <IconCopy size={13} />}
      </span>
    </button>
  );
}

type RequestHealthTooltipActions = Pick<ReturnType<typeof usePortalTooltip>,
  'showOnMouseEnter' | 'hideOnMouseLeave' | 'showOnFocus' | 'hideOnBlur' | 'dismiss'>;

const safeSessionCount = (value: number) => (Number.isFinite(value) && value > 0 ? Math.floor(value) : 0);

const SESSION_HEALTH_BUCKET_COUNT = 16;

type SessionHealthBucketLevel = 0 | 1 | 2 | 3 | 4 | 5;

function resolveSessionBucketLevel(success: number, failure: number): SessionHealthBucketLevel {
  return calculateHealthActivityLevel(safeSessionCount(success), safeSessionCount(failure)) as SessionHealthBucketLevel;
}

function buildSessionTimelineBuckets(session: UsageSession): SessionHealthBucketLevel[] {
  const raw = session.health_buckets;
  if (raw && raw.length > 0) {
    return Array.from({ length: SESSION_HEALTH_BUCKET_COUNT }, (_, i) => {
      const b = raw[i % raw.length];
      return resolveSessionBucketLevel(b?.success ?? 0, b?.failure ?? 0);
    });
  }
  const s = safeSessionCount(session.success_count);
  const f = safeSessionCount(session.failed_count);
  const total = s + f;
  if (total === 0) {
    return Array.from({ length: SESSION_HEALTH_BUCKET_COUNT }, () => 0);
  }
  const successBuckets = Math.round((s / total) * SESSION_HEALTH_BUCKET_COUNT);
  return Array.from({ length: SESSION_HEALTH_BUCKET_COUNT }, (_, i) => (i < successBuckets ? 5 : 1));
}

function formatRequestSuccessRate(successCount: number, totalCount: number): string {
  if (totalCount <= 0) return '-';
  const rate = Math.max(0, Math.min(100, (successCount / totalCount) * 100));
  return `${rate.toFixed(2)}%`;
}

function SessionRequestHealthCell({
  session,
  className,
  tooltipActions,
}: {
  session: UsageSession;
  className: string;
  tooltipActions: RequestHealthTooltipActions;
}) {
  const { t } = useTranslation();
  const cellRef = useRef<HTMLTableCellElement | null>(null);
  const { showOnMouseEnter, hideOnMouseLeave, showOnFocus, hideOnBlur, dismiss } = tooltipActions;

  useEffect(() => {
    const cell = cellRef.current;
    return () => {
      if (!cell) return;
      // 列表刷新、切换或卸载时清理浮层，避免保留已失效行的提示。
      hideOnMouseLeave(cell);
      hideOnBlur(cell);
    };
  }, [hideOnMouseLeave, hideOnBlur]);

  const totalCount = safeSessionCount(session.total_count);
  const successCount = safeSessionCount(session.success_count);
  const failedCount = safeSessionCount(session.failed_count);
  const outcomeTotal = successCount + failedCount;
  const timelineBuckets = buildSessionTimelineBuckets(session);
  const healthState = outcomeTotal === 0
    ? 'empty'
    : failedCount === 0
      ? 'healthy'
      : successCount === 0
        ? 'failed'
        : 'mixed';

  const plainLine = (labelKey: string, value: string) => t('usage_stats.request_events_metric_tooltip_line', {
    label: t(labelKey),
    value,
  });
  const totalText = totalCount.toLocaleString();
  const successText = successCount.toLocaleString();
  const failedText = failedCount.toLocaleString();
  const successRateText = formatRequestSuccessRate(successCount, totalCount);
  const ariaLines = [
    plainLine('usage_stats.total_requests', totalText),
    plainLine('usage_stats.success', successText),
    plainLine('usage_stats.failure', failedText),
    plainLine('usage_stats.success_rate', successRateText),
  ];
  const healthLevel = calculateHealthActivityLevel(successCount, failedCount);
  const rateLevelClass = healthLevel === 1
    ? styles.requestHealthRateLevel1
    : healthLevel === 2
      ? styles.requestHealthRateLevel2
      : healthLevel === 3
        ? styles.requestHealthRateLevel3
        : healthLevel === 4
          ? styles.requestHealthRateLevel4
          : healthLevel === 5
            ? styles.requestHealthRateLevel5
            : styles.requestHealthTooltipNeutral;
  const renderLabeledValue = (labelKey: string, value: string, valueClassName: string) => {
    const full = plainLine(labelKey, value);
    const suffixIndex = full.lastIndexOf(value);
    const prefix = suffixIndex >= 0 ? full.slice(0, suffixIndex) : `${t(labelKey)}: `;
    return (
      <div className={styles.requestHealthTooltipLabel}>
        {prefix}<strong className={valueClassName} data-tooltip-value="">{value}</strong>
      </div>
    );
  };
  const tooltipContent = (
    <>
      {renderLabeledValue('usage_stats.total_requests', totalText, styles.requestHealthTooltipTotal)}
      {renderLabeledValue('usage_stats.success', successText, styles.requestHealthTooltipSuccess)}
      {renderLabeledValue('usage_stats.failure', failedText, failedCount > 0 ? styles.requestHealthTooltipFailure : styles.requestHealthTooltipNeutral)}
      {renderLabeledValue('usage_stats.success_rate', successRateText, rateLevelClass)}
    </>
  );

  return (
    <td
      ref={cellRef}
      className={`${className} ${shared.requestEventsTooltipCell}`}
      tabIndex={0}
      aria-label={ariaLines.join('; ')}
      onMouseEnter={(event) => showOnMouseEnter(tooltipContent, event.currentTarget)}
      onMouseLeave={(event) => hideOnMouseLeave(event.currentTarget)}
      onFocus={(event) => showOnFocus(tooltipContent, event.currentTarget)}
      onBlur={(event) => hideOnBlur(event.currentTarget)}
      onKeyDown={(event) => {
        if (event.key === 'Escape') dismiss();
      }}
    >
      <span className={shared.requestEventsStackedPrimary}>{totalText}</span>
      <div
        className={styles.requestHealthTimeline}
        aria-hidden="true"
        data-request-health-timeline=""
        data-request-health-state={healthState}
      >
        {timelineBuckets.map((level, index) => {
          const state = level === 0 ? 'empty' : level >= 4 ? 'success' : level >= 2 ? 'warning' : 'failure';
          const levelClass = level === 5
            ? styles.requestHealthCellLevel5
            : level === 4
              ? styles.requestHealthCellLevel4
              : level === 3
                ? styles.requestHealthCellLevel3
                : level === 2
                  ? styles.requestHealthCellLevel2
                  : level === 1
                    ? styles.requestHealthCellLevel1
                    : styles.requestHealthCellEmpty;
          return (
            <span
              key={index}
              className={`${styles.requestHealthCell} ${levelClass}`}
              data-request-health-bucket={state}
              data-request-health-level={level}
            />
          );
        })}
      </div>
    </td>
  );
}

export interface RequestSessionsCardProps {
  active?: boolean;
  sessions: UsageSession[];
  totalCount: number;
  loading: boolean;
  loadingMore: boolean;
  hasMore: boolean;
  error: string;
  loadMoreError: string;
  onLoadMore: () => void;
  onRetry: () => void;
  onCopyNotice?: (kind: 'success' | 'error', message: string) => void;
}

export function RequestSessionsCard({ active = true, sessions, totalCount, loading, loadingMore, hasMore, error, loadMoreError, onLoadMore, onRetry, onCopyNotice }: RequestSessionsCardProps) {
  const { t } = useTranslation();
  const viewport = useRef<HTMLDivElement>(null);
  const {
    tooltip: requestTooltip,
    showOnMouseEnter,
    hideOnMouseLeave,
    showOnFocus,
    hideOnBlur,
    dismiss,
  } = usePortalTooltip();
  useScrollBoundaryContainment(viewport, active && sessions.length > 0);
  // 只有首批替换时首行对象才会更新；续页、刷新失败和视图切换都复用原行。
  const firstSession = sessions[0];
  useLayoutEffect(() => {
    if (viewport.current) viewport.current.scrollTop = 0;
  }, [firstSession]);
  useEffect(() => {
    if (!active) dismiss();
  }, [active, dismiss]);
  const tooltipActions = useMemo<RequestHealthTooltipActions>(() => ({
    showOnMouseEnter,
    hideOnMouseLeave,
    showOnFocus,
    hideOnBlur,
    dismiss,
  }), [showOnMouseEnter, hideOnMouseLeave, showOnFocus, hideOnBlur, dismiss]);
  // 视图切换只重置局部浮层，保留表格视口和已追加行的阅读位置。
  const headers = ['request_sessions_session', 'api_key_filter', 'request_events_source', 'request_sessions_models', 'request_sessions_records', 'request_sessions_subagents', 'request_events_latency', 'request_events_tokens', 'request_events_cache', 'request_events_cost'];
  const stacked = `${shared.requestEventsNoWrapCell} ${shared.requestEventsStackedCell}`;
  const metric = (value: number, label: string) => ({ value: formatCompactTokenValue(value), fullValue: value.toLocaleString(), label: t(`usage_stats.${label}`) });
  const errorText = error === 'COSTS_BUSY' ? t('usage_stats.costs_busy') : error;
  const loadMoreErrorText = loadMoreError === 'COSTS_BUSY' ? t('usage_stats.costs_busy') : loadMoreError;
  const requestSessionsHelp = t('usage_stats.request_sessions_help');

  return <Card className={shared.requestEventsCard} variant="flush" data-request-sessions-card title={t('usage_stats.request_sessions_title')}
    titleMeta={
      <div className={shared.requestEventsTitleMeta}>
        <QuestionMarkHelp
          label={t('usage_stats.request_sessions_help_label')}
          description={requestSessionsHelp}
          positioning={{
            align: 'center',
            estimatedHeight: 96,
            maxWidth: 280,
            offset: 10,
            viewportPadding: 8,
          }}
        >
          <span>{requestSessionsHelp}</span>
        </QuestionMarkHelp>
        {!(loading && sessions.length === 0) && (
          <span className={shared.requestEventsCountBadge}>{t('usage_stats.request_sessions_total', { count: totalCount })}</span>
        )}
      </div>
    }>
    {errorText && sessions.length > 0 && <InlineNotice variant="danger" className={styles.errorBanner}>{errorText}</InlineNotice>}
    {sessions.length === 0 ? loading ? <div className={styles.loading}><LoadingSpinner /><span>{t('common.loading')}</span></div> : (
      <EmptyState title={t(errorText ? 'usage_stats.request_sessions_error' : 'usage_stats.request_sessions_empty')}
        description={errorText || undefined} action={errorText ? <Button variant="secondary" appearance="action" onClick={onRetry}>{t('common.retry')}</Button> : undefined} />
    ) : <>
      <div ref={viewport} className={shared.requestEventsTableWrapper} tabIndex={0} role="region" aria-label={t('usage_stats.request_sessions_title')}>
        <table className={`${shared.table} ${styles.table}`} aria-busy={loading}>
          <thead><tr>{headers.map((key) => <th key={key} scope="col">{t(`usage_stats.${key}`)}</th>)}</tr></thead>
          <tbody>{sessions.map((session) => {
            const activityRange = formatSessionActivityRange(session.first_activity, session.last_activity);
            return <tr key={session.id} data-session-id={session.id}>
              <td>
                <div className={styles.sessionCell}>
                  <div className={styles.identity}><SessionClientIcon client={session.client} fallbackLabel={t('usage_stats.request_sessions_session')} /><SessionID value={session.root_session_id} onNotify={onCopyNotice} /></div>
                  <div className={`${shared.requestEventsStackedSecondary} ${styles.activity}`} title={activityRange.full}>{activityRange.compact}</div>
                </div>
              </td>
              <td className={`${shared.requestEventsAPIKeyCell} ${shared.requestEventsPrimaryCell} ${styles.apiKeyCell}`} title={session.api_key}>{session.api_key || '-'}</td>
              <td className={styles.composition}><SessionComposition key={String(active)} kind="source" items={session.sources} totalTokens={session.tokens.total_tokens} /></td>
              <td className={styles.composition}><SessionComposition key={String(active)} kind="model" items={session.models} totalTokens={session.tokens.total_tokens} /></td>
              <SessionRequestHealthCell session={session} className={stacked} tooltipActions={tooltipActions} />
              <td className={`${shared.requestEventsNoWrapCell} ${session.subagent_count && session.subagent_count > 0 ? shared.requestEventsPrimaryCell : styles.subagentZero}`}>
                {safeSessionCount(session.subagent_count ?? 0).toLocaleString()}
              </td>
              <td className={stacked}>
                <span className={shared.requestEventsStackedPrimary} title={t('usage_stats.request_sessions_average_latency')}>{session.latency_avg_ms === null ? '-' : formatDurationMs(session.latency_avg_ms)}</span>
                <span className={shared.requestEventsStackedSecondary}>{t('usage_stats.request_sessions_average_ttft')} {session.ttft_avg_ms === null ? '-' : formatDurationMs(session.ttft_avg_ms)}</span>
              </td>
              <td className={stacked} title={`${t('usage_stats.total_tokens')}: ${session.tokens.total_tokens.toLocaleString()}`}>
                <span className={shared.requestEventsStackedPrimary}>{formatCompactTokenValue(session.tokens.total_tokens)}</span>
                <div className={shared.requestEventsTokenMetricRow}><RequestEventsTokenMetric direction="input" {...metric(session.tokens.input_tokens, 'input_tokens')} /></div>
                <div className={shared.requestEventsTokenMetricRow}><RequestEventsTokenMetric direction="output" {...metric(session.tokens.output_tokens, 'output_tokens')} /><RequestEventsReasoningMetric {...metric(session.tokens.reasoning_tokens, 'reasoning_tokens')} /></div>
              </td>
              <td className={stacked}>
                <span className={shared.requestEventsCacheRate}>{session.cache_read_rate === null ? '-' : `${session.cache_read_rate.toFixed(2)}%`}</span>
                <div className={shared.requestEventsCacheMetrics}><RequestEventsCacheMetric operation="read" {...metric(session.tokens.cache_read_tokens, 'cache_read_tokens')} /><RequestEventsCacheMetric operation="write" {...metric(session.tokens.cache_creation_tokens, 'cache_creation_tokens')} /></div>
              </td>
              <td className={stacked}>
                <span className={shared.requestEventsStackedPrimary}>{session.unpriced_count === session.total_count ? '-' : formatUsd(session.known_cost_usd)}</span>
                {session.unpriced_count > 0 && <span className={shared.requestEventsStackedSecondary}>{t('usage_stats.request_sessions_unpriced', { count: session.unpriced_count })}</span>}
              </td>
            </tr>;
          })}</tbody>
        </table>
      </div>
      <div className={styles.footer}>
        <span role="status">{t(hasMore ? 'usage_stats.request_sessions_loaded' : 'usage_stats.request_sessions_all_loaded', { loaded: sessions.length, total: totalCount })}</span>
        <div className={styles.footerActions}>
          {loadMoreErrorText && <InlineNotice variant="danger">{loadMoreErrorText}</InlineNotice>}
          {hasMore && <Button variant="secondary" appearance="action" size="sm" onClick={onLoadMore} loading={loadingMore} disabled={loading}>{t(loadMoreErrorText ? 'common.retry' : 'usage_stats.request_events_load_more')}</Button>}
        </div>
      </div>
    </>}
    <PortalTooltip tooltip={requestTooltip} />
  </Card>;
}
