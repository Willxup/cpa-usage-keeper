import { useEffect, useRef, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { Card } from '@/components/ui/Card';
import { Button } from '@/components/ui/Button';
import { EmptyState } from '@/components/ui/EmptyState';
import { IconCheck, IconCopy } from '@/components/ui/icons';
import { InlineNotice } from '@/components/ui/InlineNotice';
import { LoadingSpinner } from '@/components/ui/LoadingSpinner';
import { QuestionMarkHelp } from '@/components/ui/QuestionMarkHelp';
import { useScrollBoundaryContainment } from '@/hooks/useScrollBoundaryContainment';
import type { UsageSession } from '@/lib/types';
import { copyTextToClipboard } from '@/utils/clipboard';
import { formatCompactTokenValue, formatDurationMs, formatUsd } from '@/utils/usage';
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

const safeSessionCount = (value: number) => (Number.isFinite(value) && value > 0 ? Math.floor(value) : 0);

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
  useScrollBoundaryContainment(viewport, active && sessions.length > 0);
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
              <td className={stacked}>
                <span className={shared.requestEventsStackedPrimary}>{session.total_count.toLocaleString()}</span>
                <span className={shared.requestEventsStackedSecondary}><span className={styles.success}>{t('usage_stats.success')} {session.success_count.toLocaleString()}</span> / <span className={styles.failure}>{t('usage_stats.failure')} {session.failed_count.toLocaleString()}</span></span>
              </td>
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
  </Card>;
}
