import { useCallback, useEffect, useId, useImperativeHandle, useMemo, useRef, useState, type CSSProperties, type ReactNode, type Ref } from 'react';
import { useTranslation } from 'react-i18next';
import rankingIconUrl from '@/assets/ranking-icon.svg';
import { Button } from '@/components/ui/Button';
import { Card } from '@/components/ui/Card';
import { EmptyState } from '@/components/ui/EmptyState';
import { InlineNotice } from '@/components/ui/InlineNotice';
import { LoadingSpinner } from '@/components/ui/LoadingSpinner';
import { PortalTooltip, usePortalTooltip } from '@/components/ui/PortalTooltip';
import { QuestionMarkHelp } from '@/components/ui/QuestionMarkHelp';
import { ApiError } from '@/lib/api';
import { RANKING_SERVICE_REPOSITORY_URL, RANKING_SERVICE_URL } from '@/utils/constants';
import { formatRankingCount, formatRankingCurrency, formatRankingDuration, parseRankingCents } from './formatRankingMetrics';
import { boards, fetchLeaderboard, periods, type Board, type Entry, type Leaderboard, type Period } from './rankingApi';
import { RankingAvatar } from './RankingAvatar';
import { RankingBoardLensBar, RankingHeaderControls } from './RankingBoardControls';
import { RankingClientBadges, type RankingTooltipController } from './RankingClientBadges';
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
// - usage 与 cost 分别在 BigInt 整数 Token / 美分域完成万分比缩放，并用幂次缓和幂律跨度，杜绝大数精度丢失与百元封顶。
function computeBigIntRatios(parsed: ReadonlyArray<bigint>): number[] {
  const maxVal = parsed.reduce((acc, v) => (v > acc ? v : acc), 0n);
  if (maxVal <= 0n) return parsed.map(() => 0);
  return parsed.map((v) => {
    if (v <= 0n) return 0;
    const linear = Number((v * 10000n) / maxVal) / 10000;
    return Math.min(1, Math.max(0.06, Math.pow(linear, 0.62)));
  });
}

function computeMetricRatios(board: Board, entries: ReadonlyArray<Entry>): number[] {
  if (!entries.length || board === 'ttft') return [];

  if (board === 'usage') {
    return computeBigIntRatios(entries.map((e) => (/^\d+$/.test(e.metric) ? BigInt(e.metric) : 0n)));
  }

  if (board === 'cost') {
    return computeBigIntRatios(entries.map((e) => parseRankingCents(e.metric) ?? 0n));
  }

  return entries.map((e) => {
    const val = Number.parseFloat(e.metric);
    if (!Number.isFinite(val) || val <= 0) return 0;
    return Math.min(1, Math.max(0.06, val / 100));
  });
}

function RankingResults({ data, loading, catalog, highlightClientId }: Pick<Props, 'catalog' | 'highlightClientId'> & { data: Leaderboard; loading: boolean }) {
  const { t } = useTranslation();
  const tooltipId = useId();
  const {
    tooltip,
    showOnMouseEnter,
    hideOnMouseLeave,
    showOnFocus,
    hideOnBlur,
    dismiss,
  } = usePortalTooltip({ trackAnchor: true });
  // 使用 ref 跟踪 hover 与 focus 锚点并在激活态变化时同步键，与 usePortalTooltip 按元素引用判等保持一致。
  const hoverTargetRef = useRef<{ key: string; anchor: HTMLElement } | null>(null);
  const focusTargetRef = useRef<{ key: string; anchor: HTMLElement } | null>(null);
  const [activeTipKey, setActiveTipKey] = useState<string | null>(null);
  const isTooltipOpen = tooltip !== null;

  const syncActiveTipKey = useCallback(() => {
    if (hoverTargetRef.current && !hoverTargetRef.current.anchor.isConnected) {
      hoverTargetRef.current = null;
    }
    if (focusTargetRef.current && !focusTargetRef.current.anchor.isConnected) {
      focusTargetRef.current = null;
    }
    const activeTarget = hoverTargetRef.current ?? focusTargetRef.current;
    setActiveTipKey(activeTarget?.key ?? null);
  }, []);

  const dismissTip = useCallback(() => {
    hoverTargetRef.current = null;
    focusTargetRef.current = null;
    setActiveTipKey(null);
    dismiss();
  }, [dismiss]);

  // 提示自动关闭或刷新导致锚点卸载时立即清空已脱离文档的 HTMLElement 引用，避免残留或阻塞后续聚焦。
  useEffect(() => {
    if (!isTooltipOpen) {
      hoverTargetRef.current = null;
      focusTargetRef.current = null;
      return;
    }
    const hoverDetached = hoverTargetRef.current && !hoverTargetRef.current.anchor.isConnected;
    const focusDetached = focusTargetRef.current && !focusTargetRef.current.anchor.isConnected;
    if (!hoverDetached && !focusDetached) return;
    if (hoverDetached) {
      hoverTargetRef.current = null;
      focusTargetRef.current = null;
      dismiss();
      return;
    }
    const detachedFocusAnchor = focusTargetRef.current!.anchor;
    focusTargetRef.current = null;
    if (!hoverTargetRef.current) {
      dismiss();
    } else {
      hideOnBlur(detachedFocusAnchor);
    }
  }, [isTooltipOpen, data, dismiss, hideOnBlur]);

  useEffect(() => {
    if (!isTooltipOpen) return;
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key === 'Escape') dismissTip();
    };
    const onPointerDown = (event: PointerEvent) => {
      const activeAnchor = hoverTargetRef.current?.anchor ?? focusTargetRef.current?.anchor ?? null;
      const target = event.target;
      if (activeAnchor && activeAnchor.isConnected && target instanceof Node && activeAnchor.contains(target)) {
        return;
      }
      dismissTip();
    };
    document.addEventListener('keydown', onKeyDown);
    document.addEventListener('pointerdown', onPointerDown, true);
    return () => {
      document.removeEventListener('keydown', onKeyDown);
      document.removeEventListener('pointerdown', onPointerDown, true);
    };
  }, [isTooltipOpen, dismissTip]);

  const effectiveActiveKey = isTooltipOpen ? activeTipKey : null;

  const tooltipController = useMemo<RankingTooltipController>(() => ({
    tooltipId,
    activeKey: effectiveActiveKey,
    showOnMouseEnter: (targetKey, lines, anchor) => {
      hoverTargetRef.current = { key: targetKey, anchor };
      syncActiveTipKey();
      showOnMouseEnter(lines, anchor);
    },
    hideOnMouseLeave: (anchor) => {
      if (hoverTargetRef.current?.anchor === anchor) {
        hoverTargetRef.current = null;
      }
      syncActiveTipKey();
      hideOnMouseLeave(anchor);
    },
    showOnFocus: (targetKey, lines, anchor) => {
      focusTargetRef.current = { key: targetKey, anchor };
      syncActiveTipKey();
      showOnFocus(lines, anchor);
    },
    hideOnBlur: (anchor) => {
      if (focusTargetRef.current?.anchor === anchor) {
        focusTargetRef.current = null;
      }
      syncActiveTipKey();
      hideOnBlur(anchor);
    },
    dismiss: dismissTip,
  }), [tooltipId, effectiveActiveKey, syncActiveTipKey, showOnMouseEnter, hideOnMouseLeave, showOnFocus, hideOnBlur, dismissTip]);

  const ratios = useMemo(() => computeMetricRatios(data.board, data.entries), [data.board, data.entries]);
  const ttftScale = useMemo(
    () => (data.board === 'ttft' ? buildTtftScale(data.entries) : undefined),
    [data.board, data.entries],
  );

  const formatPrimaryText = (value: string) => {
    switch (data.board) {
      case 'usage': return formatRankingCount(value);
      case 'cost': return formatRankingCurrency(value);
      case 'cache': return percent(value);
      case 'ttft': return formatRankingDuration(value);
      default: return `${value} ${t('ranking.points')}`;
    }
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
        tooltip={tooltipController}
        formatPrimaryText={formatPrimaryText}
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
                      <RankingClientBadges
                        clients={entry.reporting_clients}
                        tooltip={tooltipController}
                        scopeKey={`row:${entry.client_id}`}
                        className={styles.identityClients}
                      />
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
                      <span className={styles.metricValue}>{formatPrimaryText(entry.metric)}</span>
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
                      <td>{formatRankingCount(d?.total_tokens)}</td>
                      <td>{formatRankingCount(d?.request_count)}</td>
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
      <PortalTooltip id={tooltipId} tooltip={tooltip} />
    </div>
  );
}

function RankingGithubMark({ className }: { className?: string }) {
  return (
    <svg className={className} viewBox="0 0 16 16" fill="currentColor" aria-hidden="true" focusable="false">
      <path d="M8 0C3.58 0 0 3.58 0 8c0 3.54 2.29 6.53 5.47 7.59.4.07.55-.17.55-.38 0-.19-.01-.82-.01-1.49-2.01.37-2.53-.49-2.69-.94-.09-.23-.48-.94-.82-1.13-.28-.15-.68-.52-.01-.53.63-.01 1.08.58 1.23.82.72 1.21 1.87.87 2.33.66.07-.52.28-.87.51-1.07-1.78-.2-3.64-.89-3.64-3.95 0-.87.31-1.59.82-2.15-.08-.2-.36-1.02.08-2.12 0 0 .67-.21 2.2.82.64-.18 1.32-.27 2-.27s1.36.09 2 .27c1.53-1.04 2.2-.82 2.2-.82.44 1.1.16 1.92.08 2.12.51.56.82 1.27.82 2.15 0 3.07-1.87 3.75-3.65 3.95.29.25.54.73.54 1.48 0 1.07-.01 1.93-.01 2.2 0 .21.15.46.55.38A8.01 8.01 0 0 0 16 8c0-4.42-3.58-8-8-8Z" />
    </svg>
  );
}

export function RankingLeaderboardCard({ ref, catalog, highlightClientId, onAuthRequired, action }: Props) {
  const { t } = useTranslation();
  const sourceTipId = useId();
  const {
    tooltip: sourceTooltip,
    showOnMouseEnter,
    hideOnMouseLeave,
    showOnFocus,
    hideOnBlur,
    dismiss: dismissSourceTip,
  } = usePortalTooltip({ trackAnchor: true });

  const isSourceTipOpen = sourceTooltip !== null;

  useEffect(() => {
    if (!isSourceTipOpen) return;
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key === 'Escape') dismissSourceTip();
    };
    document.addEventListener('keydown', onKeyDown);
    return () => document.removeEventListener('keydown', onKeyDown);
  }, [isSourceTipOpen, dismissSourceTip]);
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
  const sourceLinks = [
    {
      key: 'ranking',
      href: RANKING_SERVICE_URL,
      label: t('ranking.service_site_label'),
      icon: <img className={styles.sourceIconBrand} src={rankingIconUrl} alt="" aria-hidden="true" />,
    },
    {
      key: 'github',
      href: RANKING_SERVICE_REPOSITORY_URL,
      label: t('ranking.service_repo_label'),
      icon: <RankingGithubMark className={styles.sourceIconGithub} />,
    },
  ] as const;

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
        <div className={styles.sourceIconGroup}>
          {sourceLinks.map((item) => {
            const isTipOpen = sourceTooltip?.lines[0] === item.label;
            return (
              <a
                key={item.key}
                className={styles.sourceIconLink}
                data-ranking-source-icon={item.key}
                href={item.href}
                target="_blank"
                rel="noopener noreferrer"
                aria-label={item.label}
                aria-describedby={isTipOpen ? sourceTipId : undefined}
                onMouseEnter={(e) => showOnMouseEnter([item.label], e.currentTarget)}
                onMouseLeave={(e) => hideOnMouseLeave(e.currentTarget)}
                onFocus={(e) => showOnFocus([item.label], e.currentTarget)}
                onBlur={(e) => hideOnBlur(e.currentTarget)}
                onClick={() => dismissSourceTip()}
              >
                {item.icon}
              </a>
            );
          })}
        </div>
        <PortalTooltip id={sourceTipId} tooltip={sourceTooltip} />
      </div>
    </Card>
  );
}
