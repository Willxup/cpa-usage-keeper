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
import { fetchDailyInsights, fetchLeaderboard, fetchWeeklyInsights, periods, type Board, type Entry, type Leaderboard, type Period } from './rankingApi';
import { IconChevronDown } from '@/components/ui/icons';
import { RankingInsights } from './RankingInsights';
import { dateRange, inclusiveEnd } from './insights';
import { ListFooter, RankingOverview, scrollBehavior } from './RankingOverview';
import layout from './RankingInsights.module.scss';
import { RankingAvatar } from './RankingAvatar';
import { RankingHeaderControls } from './RankingBoardControls';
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

function useRankingTooltips(data?: Leaderboard) {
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
      // 键盘聚焦是最新操作：释放仍停在其他图标上的悬停目标，使提示与 aria-describedby 跟随新焦点。
      const staleHoverAnchor = hoverTargetRef.current?.anchor;
      if (staleHoverAnchor && staleHoverAnchor !== anchor) {
        hoverTargetRef.current = null;
        hideOnMouseLeave(staleHoverAnchor);
      }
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

  return { tooltipController, tooltipId, tooltip };
}

interface ResultProps extends Pick<Props, 'catalog' | 'highlightClientId'> {
  data: Leaderboard;
  ratios: number[];
  ttftScale: ReturnType<typeof buildTtftScale> | undefined;
  tooltipController: RankingTooltipController;
  locateButton: ReactNode;
  formatPrimaryText: (value: string) => string;
}

function RankingTable({ data, catalog, highlightClientId, ratios, ttftScale, tooltipController, formatPrimaryText, locateButton }: ResultProps) {
  const { t } = useTranslation();
  const list = useRef<HTMLTableSectionElement>(null);

  const renderRankBadge = (rank: number) => {
    if (rank > 3) return <span className={styles.rankPlain}>{rank}</span>;
    const toneClass = rank === 1 ? styles.rankBadge1 : rank === 2 ? styles.rankBadge2 : styles.rankBadge3;
    return <span className={`${styles.rankBadge} ${toneClass}`}>{rank}</span>;
  };

  return (
    <>
      <div className={styles.tableWrapper}>
        <table className={styles.table}>
          <thead>
            <tr>
              <th scope="col">{t('ranking.rank')}</th>
              <th scope="col">{t('ranking.participant')}</th>
              <th scope="col">{t(`ranking.metric_${data.board}`)}</th>
            </tr>
          </thead>
          <tbody ref={list} tabIndex={0} aria-label={t('ranking.leaderboard_title')}>
            {data.entries.map((entry, idx) => {
              const local = entry.client_id === highlightClientId;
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
                  data-local={local}
                  tabIndex={local ? -1 : undefined}
                >
                  <td>{renderRankBadge(entry.rank)}</td>
                  <td>
                    <div className={styles.identity}>
                      <span className={styles.rowAvatarFrame}>
                        <RankingAvatar url={entry.avatar_url} path={catalog.pathFor(entry.avatar_id)} defaultPath={catalog.defaultPath} size={28} />
                      </span>
                      <span className={styles.participantName} title={entry.display_name}>{entry.display_name}</span>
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
                </tr>
              );
            })}
          </tbody>
        </table>
      </div>
      <ListFooter list={list} count={data.entries.length} ranks>
        {locateButton}
      </ListFooter>
    </>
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
  const [board, setBoard] = useState<Board>('usage');
  const [period, setPeriod] = useState<Period>('today');
  const load = useCallback((signal: AbortSignal, force: boolean) => fetchLeaderboard(board, period, signal, force), [board, period]);
  const { data, loading, error, refresh } = useRankingResource(load, onAuthRequired);
  const [weekRequested, setWeekRequested] = useState(false);
  const day = useRankingResource(fetchDailyInsights, onAuthRequired);
  const week = useRankingResource(fetchWeeklyInsights, onAuthRequired, weekRequested);
  const { refresh: refreshDay } = day, { refresh: refreshWeek } = week;
  useImperativeHandle(ref, () => ({ refresh: async force => {
    await Promise.all([refresh(force), refreshDay(force), weekRequested && refreshWeek(force)]);
  } }), [refresh, refreshDay, refreshWeek, weekRequested]);
  const leader = useRef<HTMLElement>(null);
  const insights = useRef<HTMLElement>(null);
  const snapshot = error ? undefined : data;
  const help = t(`ranking.help_${board}`);
  const matchesSelection = snapshot?.board === board && snapshot.period === period;
  const interval = matchesSelection && snapshot.start && snapshot.end
    ? t('ranking.interval', { start: snapshot.start, end: snapshot.end })
    : '';
  const { tooltipController, tooltip, tooltipId } = useRankingTooltips(snapshot);
  const ratios = useMemo(() => snapshot ? computeMetricRatios(snapshot.board, snapshot.entries) : [], [snapshot]);
  const ttftScale = useMemo(() => snapshot?.board === 'ttft' ? buildTtftScale(snapshot.entries) : undefined, [snapshot]);
  const formatPrimaryText = (value: string) => {
    switch (snapshot?.board ?? board) {
      case 'usage': return formatRankingCount(value);
      case 'cost': return formatRankingCurrency(value);
      case 'cache': return `${value} %`;
      case 'success': return `${value} ${t('ranking.points')}`;
      case 'ttft': return formatRankingDuration(value);
    }
  };
  // 切榜时保留旧槽位和读数做过渡，但不能用旧快照标记或定位当前排名。
  const score = { ratios, ttftScale, catalog, highlightClientId: matchesSelection ? highlightClientId : undefined, formatPrimaryText };
  const local = matchesSelection && snapshot.entries.find(entry => entry.client_id === highlightClientId);
  const locate = () => {
    const row = leader.current?.querySelector<HTMLElement>('[data-local=true]');
    if (!row) return;
    const behavior = scrollBehavior();
    row.focus({ preventScroll: true });
    row.scrollIntoView({ block: 'center', behavior });
    if (behavior === 'smooth') row.animate([{ opacity: .45 }, { opacity: 1 }], { duration: 750 });
  };
  const locateButton = local && <button type="button" className={layout.locate} aria-label={t('ranking.insights.locate')} onClick={locate}>
    {t('ranking.this_instance')} <b>#{local.rank}</b>
  </button>;
  const scope = t('ranking.insights.scopeHelp');
  const periodOptions = periods.map((value) => ({ value, label: t(`ranking.${value}`) }));
  const periodSwitch = <RankingHeaderControls period={period} periodOptions={periodOptions} onPeriodChange={setPeriod} periodAriaLabel={t('ranking.period')} />;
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
      title={t('ranking.insights.overview')}
      titleMeta={<div className={styles.meta}>
        <QuestionMarkHelp label={t('ranking.insights.scope')} description={scope}>{scope}</QuestionMarkHelp>
        <span className={layout.date}>{t('ranking.insights.overviewPeriod')}
          {day.data && <span className={layout.updated}> · {t('ranking.insights.updated', { time: new Date(day.data.generated).toISOString().slice(11, 16) })}</span>}
        </span>
      </div>}
      extra={action}
    >
      {day.data && day.error && <div className={layout.overviewNotice} role="status">{t('ranking.insights.stale')}</div>}
      <RankingOverview data={day.data} loading={day.loading} board={board} onChange={setBoard} leader={leader} insights={insights} />
      <div className={layout.podiumControls}>
        <button type="button" onClick={() => leader.current?.scrollIntoView({ behavior: scrollBehavior() })}>{t(`ranking.board_${board}`)} <IconChevronDown size={14} /></button>
        {periodSwitch}
      </div>
      <div className={styles.results} data-board={snapshot?.board} aria-busy={loading}>
        {!!snapshot?.entries.length && <RankingPodiumStage board={snapshot.board} entries={snapshot.entries} tooltip={tooltipController} {...score} />}
      </div>
      <div className={layout.pair}>
        <section ref={leader} className={layout.leader} aria-label={t('ranking.leaderboard_title')}>
          <div className={layout.head}>
            <div>
              <h2>{t('ranking.leaderboard_title')}</h2>
              <QuestionMarkHelp label={t('ranking.leaderboard_help_label')} description={[help, interval].filter(Boolean).join(' ')}>
                <span>{help}</span>
                {interval && <><br /><span>{interval}</span></>}
              </QuestionMarkHelp>
              {interval && snapshot && <span className={layout.date}>{dateRange(snapshot.start, inclusiveEnd(snapshot.end))}</span>}
            </div>
            {locateButton}
            {periodSwitch}
          </div>
          <div className={styles.results} aria-busy={loading}>
            {unavailable ? (
              <EmptyState variant="plain" className={styles.emptyState} title={t('ranking.not_ready_title')} />
            ) : error ? (
              <InlineNotice variant="danger" role="alert" className={styles.cardErrorNotice} action={
                <Button variant="secondary" size="sm" appearance="action" onClick={() => void refresh(true)}>
                  {t('common.retry')}
                </Button>
              }>
                {t('ranking.load_failed')}
              </InlineNotice>
            ) : !snapshot ? (
              <div className={styles.busy}><LoadingSpinner size={24} /></div>
            ) : !snapshot.entries.length ? (
              <EmptyState variant="plain" className={styles.emptyState} title={t('ranking.empty_title')} />
            ) : (
              <RankingTable key={`${snapshot.board}/${snapshot.period}`} data={snapshot} tooltipController={tooltipController} locateButton={locateButton} {...score} />
            )}
          </div>
        </section>
        <RankingInsights board={board} panel={insights} day={day} week={week} requestWeek={() => setWeekRequested(true)} />
      </div>
      <PortalTooltip id={tooltipId} tooltip={tooltip} />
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
