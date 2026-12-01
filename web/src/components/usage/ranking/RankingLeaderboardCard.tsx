import { useCallback, useImperativeHandle, useMemo, useState, type CSSProperties, type ReactNode, type Ref } from 'react';
import { useTranslation } from 'react-i18next';
import { Button } from '@/components/ui/Button';
import { Card } from '@/components/ui/Card';
import { EmptyState } from '@/components/ui/EmptyState';
import { InlineNotice } from '@/components/ui/InlineNotice';
import { LoadingSpinner } from '@/components/ui/LoadingSpinner';
import { PortalTooltip, usePortalTooltip } from '@/components/ui/PortalTooltip';
import { QuestionMarkHelp } from '@/components/ui/QuestionMarkHelp';
import { IconExternalLink, IconGithub } from '@/components/ui/icons';
import { ApiError } from '@/lib/api';
import { RANKING_SERVICE_REPOSITORY_URL } from '@/utils/constants';
import { formatRankingCount, formatRankingDuration } from './formatRankingMetrics';
import { boards, fetchLeaderboard, periods, type Board, type Entry, type Leaderboard, type Period } from './rankingApi';
import { RankingAvatar } from './RankingAvatar';
import { RankingBoardLensBar, RankingHeaderControls } from './RankingBoardControls';
import { buildTtftScale, RankingPodiumStage, RankingTtftRuler } from './RankingPodiumStage';
import { useRankingResource, type CatalogResource } from './useRankingResource';
import styles from './RankingSection.module.scss';

export interface RankingHandle { refresh: (force?: boolean) => Promise<void> }
interface Props {
  ref?: Ref<RankingHandle>;
  catalog: CatalogResource;
  highlightClientId?: string;
  onAuthRequired?: () => void;
  action?: ReactNode;
}
const detailKeys = ['total_tokens', 'request_count', 'success_rate', 'cache_read_rate', 'ttft_mean_ms', 'latency_mean_ms'] as const;
const percent = (value?: string | null) => value == null ? '—' : `${value} %`;

// 将非延迟类榜单主指标归一化至 [0, 1] 比例条宽度（ttft 独立采用动态刻度三段式时间标尺与圆点游标）：
// - usage 在 BigInt 整数域完成万分比缩放，并用幂次缓和幂律跨度，杜绝大整数精度丢失。
function computeMetricRatios(board: Board, entries: ReadonlyArray<Entry>): number[] {
  if (!entries.length || board === 'ttft') return [];

  if (board === 'usage') {
    const parsed = entries.map((e) => (/^\d+$/.test(e.metric) ? BigInt(e.metric) : 0n));
    const maxTokens = parsed.reduce((acc, v) => (v > acc ? v : acc), 0n);
    if (maxTokens <= 0n) return entries.map(() => 0);
    return parsed.map((v) => {
      if (v <= 0n) return 0;
      const linear = Number((v * 10000n) / maxTokens) / 10000;
      return Math.min(1, Math.max(0.06, Math.pow(linear, 0.62)));
    });
  }

  return entries.map((e) => {
    const val = Number.parseFloat(e.metric);
    if (!Number.isFinite(val) || val <= 0) return 0;
    return Math.min(1, Math.max(0.06, val / 100));
  });
}

function RankingResults({ data, loading, catalog, highlightClientId }: Pick<Props, 'catalog' | 'highlightClientId'> & { data: Leaderboard; loading: boolean }) {
  const { t } = useTranslation();
  const tip = usePortalTooltip();
  const ratios = useMemo(() => computeMetricRatios(data.board, data.entries), [data.board, data.entries]);
  const ttftScale = useMemo(
    () => (data.board === 'ttft' ? buildTtftScale(data.entries) : undefined),
    [data.board, data.entries],
  );

  const count = (value?: string) => {
    const { text, exact } = formatRankingCount(value);
    if (!exact || exact === text) return text;
    return (
      <span
        tabIndex={0}
        aria-label={exact}
        onMouseEnter={(e) => tip.showOnMouseEnter([exact], e.currentTarget)}
        onMouseLeave={(e) => tip.hideOnMouseLeave(e.currentTarget)}
        onFocus={(e) => tip.showOnFocus([exact], e.currentTarget)}
        onBlur={(e) => tip.hideOnBlur(e.currentTarget)}
        onKeyDown={(e) => { if (e.key === 'Escape') tip.dismiss(); }}
      >
        {text}
      </span>
    );
  };

  const formatPrimaryText = (value: string) => {
    switch (data.board) {
      case 'usage': return formatRankingCount(value).text;
      case 'cache': return percent(value);
      case 'ttft': return formatRankingDuration(value);
      default: return `${value} ${t('ranking.points')}`;
    }
  };

  const renderPrimaryMetric = (value: string) => {
    if (data.board === 'usage') return count(value);
    return formatPrimaryText(value);
  };

  const renderRankBadge = (rank: number) => {
    if (rank > 3) return <span className={styles.rankPlain}>{rank}</span>;
    const toneClass = rank === 1 ? styles.rankBadge1 : rank === 2 ? styles.rankBadge2 : styles.rankBadge3;
    return <span className={`${styles.rankBadge} ${toneClass}`}>{rank}</span>;
  };

  return (
    <div className={styles.results} data-board={data.board} aria-busy={loading}>
      <RankingPodiumStage
        board={data.board}
        entries={data.entries}
        ratios={ratios}
        ttftScale={ttftScale}
        catalog={catalog}
        highlightClientId={highlightClientId}
        formatPrimaryText={formatPrimaryText}
        renderPrimaryMetric={renderPrimaryMetric}
      />

      <div className={styles.tableWrapper}>
        <table className={styles.table}>
          <thead>
            <tr>
              <th scope="col">{t('ranking.rank')}</th>
              <th scope="col">{t('ranking.participant')}</th>
              <th scope="col">{t(`ranking.metric_${data.board}`)}</th>
              {data.board === 'overall' && detailKeys.map((key) => <th key={key} scope="col">{t(`ranking.${key}`)}</th>)}
            </tr>
          </thead>
          <tbody>
            {data.entries.map((entry, idx) => {
              const local = entry.client_id === highlightClientId;
              const d = entry.details;
              const ratio = ratios[idx] ?? 0;
              const rowToneClass = entry.rank === 1
                ? styles.rowTop1
                : entry.rank === 2
                  ? styles.rowTop2
                  : entry.rank === 3
                    ? styles.rowTop3
                    : '';
              return (
                <tr
                  key={entry.client_id}
                  className={`${styles.tableRow} ${rowToneClass} ${local ? styles.local : ''}`.trim()}
                  style={{ '--row-index': Math.min(idx, 12) } as CSSProperties}
                >
                  <td>{renderRankBadge(entry.rank)}</td>
                  <td>
                    <div className={styles.identity}>
                      <span className={styles.rowAvatarFrame}>
                        <RankingAvatar url={entry.avatar_url} path={catalog.pathFor(entry.avatar_id)} defaultPath={catalog.defaultPath} size={28} />
                      </span>
                      <span className={styles.participantName}>{entry.display_name}</span>
                      {local && (
                        <span className={styles.instanceBadge}>
                          <span className={styles.liveDot} aria-hidden="true" />
                          {t('ranking.this_instance')}
                        </span>
                      )}
                    </div>
                  </td>
                  <td
                    className={styles.primaryMetricCell}
                    style={data.board === 'ttft' ? undefined : ({ '--metric-ratio': ratio.toFixed(4) } as CSSProperties)}
                  >
                    <div className={styles.metricMeterWrap}>
                      <span className={styles.metricValue}>{renderPrimaryMetric(entry.metric)}</span>
                      {data.board === 'ttft' ? (
                        <RankingTtftRuler metric={entry.metric} scale={ttftScale} compact />
                      ) : (
                        <span className={styles.metricTrack} aria-hidden="true">
                          <span className={styles.metricFill} />
                        </span>
                      )}
                    </div>
                  </td>
                  {data.board === 'overall' && (
                    <>
                      <td>{count(d?.total_tokens)}</td>
                      <td>{count(d?.request_count)}</td>
                      <td>{percent(d?.success_rate)}</td>
                      <td>{percent(d?.cache_read_rate)}</td>
                      <td>{formatRankingDuration(d?.ttft_mean_ms)}</td>
                      <td>{formatRankingDuration(d?.latency_mean_ms)}</td>
                    </>
                  )}
                </tr>
              );
            })}
          </tbody>
        </table>
      </div>
      <PortalTooltip tooltip={tip.tooltip} />
    </div>
  );
}

export function RankingLeaderboardCard({ ref, catalog, highlightClientId, onAuthRequired, action }: Props) {
  const { t } = useTranslation();
  const [board, setBoard] = useState<Board>('overall');
  const [period, setPeriod] = useState<Period>('today');
  const load = useCallback((signal: AbortSignal, force: boolean) => fetchLeaderboard(board, period, signal, force), [board, period]);
  const { data, loading, error, refresh } = useRankingResource(load, onAuthRequired);
  useImperativeHandle(ref, () => ({ refresh }), [refresh]);
  const snapshot = error ? undefined : data;
  const help = t(`ranking.help_${board}`);
  const interval = snapshot?.board === board && snapshot.period === period
    ? t('ranking.interval', { start: snapshot.start, end: snapshot.end })
    : '';
  const boardOptions = boards.map((value) => ({ value, label: t(`ranking.board_${value}`) }));
  const periodOptions = periods.map((value) => ({ value, label: t(`ranking.${value}`) }));
  const unavailable = error instanceof ApiError && error.status === 503 && error.code === 'leaderboard_unavailable';

  return (
    <Card
      variant="flush"
      className={styles.card}
      title={t('ranking.leaderboard_title')}
      titleMeta={
        <div className={styles.meta}>
          <QuestionMarkHelp label={t('ranking.leaderboard_help_label')} description={[help, interval].filter(Boolean).join(' ')}>
            <span>{help}</span>
            {interval && <><br /><span>{interval}</span></>}
          </QuestionMarkHelp>
        </div>
      }
      extra={
        <RankingHeaderControls
          period={period}
          periodOptions={periodOptions}
          onPeriodChange={setPeriod}
          periodAriaLabel={t('ranking.period')}
          action={action}
        />
      }
    >
      <RankingBoardLensBar
        board={board}
        boardOptions={boardOptions}
        onBoardChange={setBoard}
        boardAriaLabel={t('ranking.board')}
      />
      {unavailable ? (
        <EmptyState variant="plain" className={styles.emptyState} title={t('ranking.not_ready_title')} />
      ) : error ? (
        <InlineNotice
          variant="danger"
          role="alert"
          className={styles.cardErrorNotice}
          action={
            <Button variant="secondary" size="sm" appearance="action" onClick={() => void refresh(true)}>
              {t('common.retry')}
            </Button>
          }
        >
          {t('ranking.load_failed')}
        </InlineNotice>
      ) : !snapshot ? (
        <div className={styles.busy}><LoadingSpinner size={24} /></div>
      ) : !snapshot.entries.length ? (
        <EmptyState variant="plain" className={styles.emptyState} title={t('ranking.empty_title')} />
      ) : (
        <RankingResults key={`${snapshot.board}/${snapshot.period}`} data={snapshot} loading={loading} catalog={catalog} highlightClientId={highlightClientId} />
      )}
      <div className={styles.sourceFooter} data-ranking-source-footer="">
        <span className={styles.sourcePrefix}>{t('ranking.service_source_prefix')}</span>
        <a
          className={styles.sourceLink}
          href={RANKING_SERVICE_REPOSITORY_URL}
          target="_blank"
          rel="noopener noreferrer"
        >
          <IconGithub size={12} aria-hidden="true" />
          <span>cpa-usage-ranking</span>
          <IconExternalLink size={11} aria-hidden="true" />
        </a>
      </div>
    </Card>
  );
}
