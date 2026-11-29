import { useCallback, useImperativeHandle, useState, type ReactNode, type Ref } from 'react';
import { useTranslation } from 'react-i18next';
import { Button } from '@/components/ui/Button';
import { Card } from '@/components/ui/Card';
import { EmptyState } from '@/components/ui/EmptyState';
import { LoadingSpinner } from '@/components/ui/LoadingSpinner';
import { PillSwitcher } from '@/components/ui/PillSwitcher';
import { PortalTooltip, usePortalTooltip } from '@/components/ui/PortalTooltip';
import { QuestionMarkHelp } from '@/components/ui/QuestionMarkHelp';
import { Select } from '@/components/ui/Select';
import { useMediaQuery } from '@/hooks/useMediaQuery';
import { ApiError } from '@/lib/api';
import { formatRankingCount, formatRankingDuration, formatRankingUTC } from './formatRankingMetrics';
import { boards, fetchLeaderboard, periods, type Board, type Entry, type Leaderboard, type Period } from './rankingApi';
import { RankingAvatar } from './RankingAvatar';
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

function RankingResults({ data, loading, catalog, highlightClientId }: Pick<Props, 'catalog' | 'highlightClientId'> & { data: Leaderboard; loading: boolean }) {
  const { t } = useTranslation();
  const tip = usePortalTooltip();

  const count = (value?: string) => {
    const { text, exact } = formatRankingCount(value);
    if (!exact) return text;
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

  const podium = data.entries.slice(0, 3);

  const renderRankBadge = (rank: number) => {
    if (rank > 3) return rank;
    const toneClass = rank === 1 ? styles.rankBadge1 : rank === 2 ? styles.rankBadge2 : styles.rankBadge3;
    return <span className={`${styles.rankBadge} ${toneClass}`}>{rank}</span>;
  };

  return (
    <div className={styles.results} aria-busy={loading}>
      <div className={styles.podiumGrid} data-count={podium.length} aria-label={`${t('ranking.rank')} 1-${podium.length}`}>
        {podium.map((entry: Entry, idx) => {
          const pos = idx + 1;
          const local = entry.client_id === highlightClientId;
          const rawText = formatPrimaryText(entry.metric);
          const sizeClass = rawText.length >= 11 ? styles.podiumValueCompact : rawText.length >= 8 ? styles.podiumValueMedium : '';
          const posClass = pos === 1 ? styles.podiumCard1 : pos === 2 ? styles.podiumCard2 : styles.podiumCard3;
          return (
            <article
              key={entry.client_id}
              className={`${styles.podiumCard} ${posClass} ${local ? styles.podiumLocal : ''}`.trim()}
              data-ranking-podium-rank={pos}
            >
              <div className={styles.podiumRank}>
                <span>{t('ranking.rank')}</span>
                <strong>{String(pos).padStart(2, '0')}</strong>
              </div>
              <div className={styles.podiumAvatarWrap}>
                <RankingAvatar path={catalog.pathFor(entry.avatar_id)} size={46} />
              </div>
              <div className={styles.podiumIdentity}>
                <strong className={styles.podiumName}>{entry.display_name}</strong>
                {local && <span className={styles.badge}>{t('ranking.this_instance')}</span>}
              </div>
              <span className={`${styles.podiumValue} ${sizeClass}`.trim()}>
                {renderPrimaryMetric(entry.metric)}
              </span>
            </article>
          );
        })}
      </div>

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
            {data.entries.map((entry) => {
              const local = entry.client_id === highlightClientId;
              const d = entry.details;
              return (
                <tr key={entry.client_id} className={local ? styles.local : undefined}>
                  <td>{renderRankBadge(entry.rank)}</td>
                  <td>
                    <div className={styles.identity}>
                      <RankingAvatar path={catalog.pathFor(entry.avatar_id)} size={28} />
                      <span className={styles.participantName}>{entry.display_name}</span>
                      {local && <span className={styles.badge}>{t('ranking.this_instance')}</span>}
                    </div>
                  </td>
                  <td className={styles.primaryMetricCell}>{renderPrimaryMetric(entry.metric)}</td>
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
  const compact = useMediaQuery('(max-width: 768px)');
  const [board, setBoard] = useState<Board>('overall');
  const [period, setPeriod] = useState<Period>('today');
  const load = useCallback((signal: AbortSignal, force: boolean) => fetchLeaderboard(board, period, signal, force), [board, period]);
  const { data, loading, error, refresh } = useRankingResource(load, onAuthRequired);
  useImperativeHandle(ref, () => ({ refresh }), [refresh]);
  const snapshot = error ? undefined : data;
  const help = t(`ranking.help_${board}`);
  const interval = snapshot?.board === board && snapshot.period === period
    ? t('ranking.interval', { start: snapshot.start, end: snapshot.end, generated: formatRankingUTC(snapshot.generated_at) })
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
        <div className={styles.headerExtra}>
          <div className={styles.filterGroup}>
            {compact ? (
              <>
                <Select
                  className={styles.pillSelect}
                  ariaLabel={t('ranking.board')}
                  options={boardOptions}
                  value={board}
                  onChange={(v) => setBoard(v as Board)}
                  dropdownMinWidth={180}
                />
                <Select
                  className={styles.pillSelect}
                  ariaLabel={t('ranking.period')}
                  options={periodOptions}
                  value={period}
                  onChange={(v) => setPeriod(v as Period)}
                  dropdownMinWidth={150}
                />
              </>
            ) : (
              <>
                <PillSwitcher variant="compact" ariaLabel={t('ranking.board')} options={boardOptions} value={board} onChange={setBoard} />
                <PillSwitcher variant="compact" ariaLabel={t('ranking.period')} options={periodOptions} value={period} onChange={setPeriod} />
              </>
            )}
          </div>
          {action && <div className={styles.participationSlot}>{action}</div>}
        </div>
      }
    >
      {unavailable ? (
        <EmptyState title={t('ranking.not_ready_title')} />
      ) : error ? (
        <div className={styles.cardErrorBox} role="alert">
          <span>{t('ranking.load_failed')}</span>
          <Button variant="secondary" size="sm" appearance="action" onClick={() => void refresh(true)}>{t('common.retry')}</Button>
        </div>
      ) : !snapshot ? (
        <div className={styles.busy}><LoadingSpinner size={24} /></div>
      ) : !snapshot.entries.length ? (
        <EmptyState title={t('ranking.empty_title')} />
      ) : (
        <RankingResults key={`${snapshot.board}/${snapshot.period}`} data={snapshot} loading={loading} catalog={catalog} highlightClientId={highlightClientId} />
      )}
    </Card>
  );
}
