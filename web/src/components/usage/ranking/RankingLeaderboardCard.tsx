import { useCallback, useImperativeHandle, useState, type Ref } from 'react';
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
import { boards, fetchLeaderboard, periods, type Board, type Leaderboard, type Period } from './rankingApi';
import { RankingAvatar } from './RankingAvatar';
import { useRankingResource, type CatalogResource } from './useRankingResource';
import styles from './RankingSection.module.scss';

export interface RankingHandle { refresh: (force?: boolean) => Promise<void> }
interface Props {
  ref?: Ref<RankingHandle>;
  catalog: CatalogResource;
  highlightClientId?: string;
  onAuthRequired?: () => void;
}
const detailKeys = ['total_tokens', 'request_count', 'success_rate', 'cache_read_rate', 'ttft_mean_ms', 'latency_mean_ms'] as const;
const percent = (value?: string | null) => value == null ? '—' : `${value} %`;

function RankingTable({ data, loading, catalog, highlightClientId }: Pick<Props, 'catalog' | 'highlightClientId'> & { data: Leaderboard; loading: boolean }) {
  const { t } = useTranslation();
  const tip = usePortalTooltip();
  const count = (value?: string) => {
    const { text, exact } = formatRankingCount(value);
    if (!exact) return text;
    return <span tabIndex={0} aria-label={exact}
      onMouseEnter={(e) => tip.showOnMouseEnter([exact], e.currentTarget)} onMouseLeave={(e) => tip.hideOnMouseLeave(e.currentTarget)}
      onFocus={(e) => tip.showOnFocus([exact], e.currentTarget)} onBlur={(e) => tip.hideOnBlur(e.currentTarget)}
      onKeyDown={(e) => { if (e.key === 'Escape') tip.dismiss(); }}>{text}</span>;
  };
  const metric = (value: string) => {
    switch (data.board) {
      case 'usage': return count(value);
      case 'cache': return percent(value);
      case 'ttft': return formatRankingDuration(value);
      default: return `${value} ${t('ranking.points')}`;
    }
  };
  return <div className={styles.tableWrapper} aria-busy={loading}>
    <table className={styles.table}>
      <thead><tr>
        <th scope="col">{t('ranking.rank')}</th><th scope="col">{t('ranking.participant')}</th>
        <th scope="col">{t(`ranking.metric_${data.board}`)}</th>
        {data.board === 'overall' && detailKeys.map(key => <th key={key} scope="col">{t(`ranking.${key}`)}</th>)}
      </tr></thead>
      <tbody>{data.entries.map(entry => {
        const local = entry.client_id === highlightClientId;
        const d = entry.details;
        return <tr key={entry.client_id} className={local ? styles.local : undefined}>
          <td><span className={entry.rank <= 3 ? styles.badge : undefined}>{entry.rank}</span></td>
          <td><div className={styles.identity}><RankingAvatar path={catalog.pathFor(entry.avatar_id)} size={28} />{entry.display_name}
            {local && <span className={styles.badge}>{t('ranking.this_instance')}</span>}</div></td>
          <td>{metric(entry.metric)}</td>
          {data.board === 'overall' && <><td>{count(d?.total_tokens)}</td><td>{count(d?.request_count)}</td>
            <td>{percent(d?.success_rate)}</td><td>{percent(d?.cache_read_rate)}</td>
            <td>{formatRankingDuration(d?.ttft_mean_ms)}</td><td>{formatRankingDuration(d?.latency_mean_ms)}</td></>}
        </tr>;
      })}</tbody>
    </table>
    <PortalTooltip tooltip={tip.tooltip} />
  </div>;
}

export function RankingLeaderboardCard({ ref, catalog, highlightClientId, onAuthRequired }: Props) {
  const { t } = useTranslation();
  const compact = useMediaQuery('(max-width: 768px)');
  const [board, setBoard] = useState<Board>('overall');
  const [period, setPeriod] = useState<Period>('today');
  const load = useCallback((signal: AbortSignal, force: boolean) => fetchLeaderboard(board, period, signal, force), [board, period]);
  const { data, loading, error, refresh } = useRankingResource(load, onAuthRequired);
  useImperativeHandle(ref, () => ({ refresh }), [refresh]);
  const snapshot = error ? undefined : data;
  const help = t(`ranking.help_${board}`);
  const interval = snapshot?.board === board && snapshot.period === period ? t('ranking.interval', { start: snapshot.start, end: snapshot.end, generated: formatRankingUTC(snapshot.generated_at) }) : '';
  const boardOptions = boards.map(value => ({ value, label: t(`ranking.board_${value}`) }));
  const unavailable = error instanceof ApiError && error.status === 503 && error.code === 'leaderboard_unavailable';
  return <Card variant="flush" className={styles.card} title={t('ranking.leaderboard_title')} titleMeta={<div className={styles.meta}>
    <QuestionMarkHelp label={t('ranking.leaderboard_help_label')} description={[help, interval].filter(Boolean).join(' ')}>
      <span>{help}</span>{interval && <><br /><span>{interval}</span></>}
    </QuestionMarkHelp>
    {snapshot && <span className={styles.badge}>{t('ranking.people', { count: snapshot.entries.length })}</span>}
  </div>} extra={<div className={styles.controls}>
    {compact ? <Select ariaLabel={t('ranking.board')} options={boardOptions} value={board} onChange={v => setBoard(v as Board)} fullWidth={false} />
      : <PillSwitcher variant="compact" ariaLabel={t('ranking.board')} options={boardOptions} value={board} onChange={setBoard} />}
    <PillSwitcher variant="compact" ariaLabel={t('ranking.period')} options={periods.map(value => ({ value, label: t(`ranking.${value}`) }))} value={period} onChange={setPeriod} />
  </div>}>
    {unavailable ? <EmptyState title={t('ranking.not_ready_title')} />
      : error ? <div className={styles.errorBox} role="alert">{t('ranking.load_failed')}<Button variant="secondary" size="sm" onClick={() => void refresh(true)}>{t('common.retry')}</Button></div>
      : !snapshot ? <div className={styles.busy}><LoadingSpinner size={24} /></div>
      : !snapshot.entries.length ? <EmptyState title={t('ranking.empty_title')} />
      : <RankingTable key={`${snapshot.board}/${snapshot.period}`} data={snapshot} loading={loading} catalog={catalog} highlightClientId={highlightClientId} />}
  </Card>;
}
