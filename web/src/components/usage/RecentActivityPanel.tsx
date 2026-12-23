import { useEffect, useId, useLayoutEffect, useMemo, useRef, useState, type CSSProperties, type KeyboardEvent } from 'react';
import { useTranslation } from 'react-i18next';
import { InlineNotice, PillSwitcher, PortalTooltip, SectionToolbar, usePortalTooltip, useTooltipDismiss } from '@/components/ui';
import { IconChartLine, IconLayoutDashboard, IconSidebarUsage } from '@/components/ui/icons';
import type { UsageActivityWindow } from '@/lib/types';
import { formatCompactNumber } from '@/utils/usage';
import type { ReceivedActivity } from './hooks/useUsageActivityData';
import { buildRecentActivity, MATRIX_ROWS, type ActivityView } from './recentActivitySeries';
import styles from './OverviewActivity.module.scss';

const ACTIVITY_WINDOWS = ['day', 'week', 'month', 'year'] as const;
const ACTIVITY_VIEW_STORAGE_KEY = 'cli-proxy-usage-overview-activity-view-v1';

function loadActivityView(): ActivityView {
  try {
    return localStorage.getItem(ACTIVITY_VIEW_STORAGE_KEY) === 'timeline' ? 'timeline' : 'matrix';
  } catch {
    return 'matrix';
  }
}

export interface RecentActivityPanelProps {
  activity: ReceivedActivity | null;
  loading: boolean;
  error?: string;
  window: UsageActivityWindow | null;
  windowIsCurrent: boolean;
  requestIdentity: string;
  enterReady?: boolean;
  onWindowChange: (window: UsageActivityWindow) => void;
}

export function RecentActivityPanel({
  activity, loading, error, window, windowIsCurrent, requestIdentity, enterReady = true, onWindowChange,
}: RecentActivityPanelProps) {
  const { t, i18n } = useTranslation();
  const headingId = useId();
  const [view, setView] = useState(loadActivityView);
  const series = useMemo(() => activity && buildRecentActivity(activity, view, i18n.language), [activity, view, i18n.language]);
  const displayError = error === 'ACTIVITY_LOAD_FAILED'
    ? t('usage_stats.recent_activity_load_failed')
    : error === 'AUTH_REQUIRED' ? t('auth.session_expired') : error;

  return (
    <section
      className={`keeper-card-surface ${styles.panel} ${enterReady ? styles.overviewEnterStep1 : styles.overviewEnterPending}`}
      aria-labelledby={headingId}
      data-section-enter={enterReady ? 'ready' : 'pending'}
    >
      <SectionToolbar
        title={t('usage_stats.recent_activity_title')}
        headingId={headingId}
        className={styles.panelHeader}
        titleClassName={styles.panelTitle}
        actionsClassName={styles.panelActions}
        metaClassName={styles.panelRange}
        meta={series?.range}
        actions={(
          <div className={styles.switchers}>
            <PillSwitcher<ActivityView>
              ariaLabel={t('usage_stats.recent_activity_view')}
              value={view}
              optionClassName={styles.viewOption}
              options={[
                { value: 'matrix', label: t('usage_stats.recent_activity_matrix'), icon: <IconLayoutDashboard size={13} /> },
                { value: 'timeline', label: t('usage_stats.recent_activity_timeline'), icon: <IconSidebarUsage size={13} /> },
              ]}
              onChange={(next) => {
                setView(next);
                try {
                  localStorage.setItem(ACTIVITY_VIEW_STORAGE_KEY, next);
                } catch {
                  // 隐私模式或嵌入页禁用存储时，仍允许本页切换视图。
                }
              }}
            />
            <PillSwitcher
              ariaLabel={t('usage_stats.recent_activity_window')}
              value={window}
              optionClassName={styles.windowOption}
              options={ACTIVITY_WINDOWS.map(value => ({ value, label: t(`usage_stats.recent_activity_window_${value}`) }))}
              onChange={(next) => {
                if (!windowIsCurrent || window !== next) onWindowChange(next);
              }}
            />
          </div>
        )}
      />
      {displayError && <InlineNotice variant="danger" className={styles.notice}>{displayError}</InlineNotice>}
      <div className={styles.body} aria-busy={loading}>
        {activity && series && activity.total_success + activity.total_failure > 0 ? (
          <ActivityGrid activity={activity} series={series} view={view} requestIdentity={requestIdentity} />
        ) : loading && !activity ? (
          <div className={styles.skeleton} aria-label={t('common.loading')} />
        ) : !activity ? (
          // 请求失败时原因已在上方说明，这里不能写成没有活动。
          <div className={styles.empty}>—</div>
        ) : (
          <div className={styles.empty}><IconChartLine size={28} />{t('usage_stats.recent_activity_empty')}</div>
        )}
      </div>
    </section>
  );
}

type ActivitySeries = ReturnType<typeof buildRecentActivity>;
type Track = ActivityView | 'health';
type Reading = { track: Track; index: number; source: 'hover' | 'focus' | 'touch' };

function ActivityGrid({ activity, series, view, requestIdentity }: {
  activity: ReceivedActivity; series: ActivitySeries; view: ActivityView; requestIdentity: string;
}) {
  const { t, i18n } = useTranslation();
  const { bars, cells, peak, now, ticks } = series;
  const matrix = view === 'matrix';
  const number = useMemo(() => new Intl.NumberFormat(i18n.language), [i18n.language]);
  const tickRow = useRef<HTMLDivElement>(null);
  const grid = useRef<HTMLDivElement>(null);
  const [tabStops, setTabStops] = useState({ matrix: 0, timeline: 0, health: 0 });
  const [reading, setReading] = useState<Reading | null>(null);
  const tooltipId = useId();
  const { tooltip, showOnMouseEnter, dismiss } = usePortalTooltip();
  const active = tooltip && reading;
  const point = active && (active.track === 'health' ? cells : bars)[active.index];
  useTooltipDismiss({ open: !!tooltip, dismiss, outsidePointer: { anchorRef: grid, capture: true } });
  useLayoutEffect(() => { dismiss(); }, [requestIdentity, view, activity.window, dismiss]);

  useEffect(() => {
    if (active?.source !== 'hover') return;
    // 滚动不一定派发 pointerleave。焦点和触摸读数由 PortalTooltip 跟随锚点。
    const onScroll = ({ target }: Event) => {
      if (!(target instanceof Node) || target.contains(grid.current)) dismiss();
    };
    window.addEventListener('scroll', onScroll, true);
    return () => window.removeEventListener('scroll', onScroll, true);
  }, [active?.source, dismiss]);

  useLayoutEffect(() => {
    const row = tickRow.current!;
    const marks = Array.from(row.children) as HTMLElement[];
    const layout = () => {
      // 先量取实际文字宽度，再放置刻度。末刻度始终贴右，附近放不下的刻度跳过。
      const width = row.clientWidth;
      const widths = marks.map(mark => mark.offsetWidth);
      const last = marks.length - 1;
      const count = matrix ? (width > 780 ? 8 : width > 460 ? 6 : 4) : marks.length;
      const selected = new Set(Array.from({ length: count }, (_, i) => Math.round(i * last / (count - 1))));
      let right = -12;
      marks.forEach((mark, i) => {
        const left = Math.max(0, Math.min(width - widths[i], ticks[i].x * width - widths[i] / 2));
        const visible = i === last || (selected.has(i) && left >= right + 12 && left + widths[i] + 12 <= width - widths[last]);
        mark.style.visibility = visible ? 'visible' : 'hidden';
        mark.style.left = `${left}px`;
        if (visible) right = left + widths[i];
      });
    };
    layout();
    const observer = new ResizeObserver(layout);
    observer.observe(row);
    return () => observer.disconnect();
  }, [matrix, ticks]);

  const labels = {
    success: t('usage_stats.success_requests'), failure: t('usage_stats.failed_requests'),
    rate: t('usage_stats.success_rate'), tokens: t('usage_stats.total_tokens'), cache: t('usage_stats.cache_read_tokens'),
    future: t('usage_stats.recent_activity_future'), empty: t('status_bar.no_requests'),
  };
  const success = number.format(activity.total_success), failure = number.format(activity.total_failure);
  const rate = (item: ActivitySeries['bars'][number]) => `${(item.success / (item.success + item.failure) * 100).toFixed(2)}%`;

  const show = (anchor: HTMLElement, track: Track, index: number, source: Reading['source']) => {
    // 只记槽位，读数使用当前响应，后台刷新后悬停和键盘读数也随之更新。
    setReading({ track, index, source });
    // 列读数避开下方七格的选框，单格和时间线直接以当前槽位定位。
    showOnMouseEnter(null, track === 'matrix' ? anchor.querySelector<HTMLElement>(`.${styles.columnAnchor}`)! : anchor);
  };
  const move = (event: KeyboardEvent, track: Track, index: number) => {
    const rows = track === 'health' ? MATRIX_ROWS : 1;
    const last = (track === 'health' ? cells : bars).length - 1;
    let next = index;
    switch (event.key) {
      case 'ArrowLeft': if (index >= rows) next -= rows; break;
      case 'ArrowRight': if (index + rows <= last) next += rows; break;
      case 'ArrowUp': if (index % rows > 0) next--; break;
      case 'ArrowDown': if (index % rows < rows - 1) next++; break;
      case 'Home': next = 0; break;
      case 'End': next = last; break;
      default: return;
    }
    event.preventDefault();
    grid.current!.querySelector<HTMLElement>(`[data-track="${track}"] [data-index="${next}"]`)!.focus();
  };

  const renderTrack = (track: Track, title: string) => {
    const health = track === 'health';
    const items = health ? cells : bars;
    const rows = health ? MATRIX_ROWS : 1;
    const columns = items.length / rows;
    return (
      <div className={styles[track]} data-track={track} role="grid" aria-label={title} aria-rowcount={rows} aria-colcount={columns}>
        {Array.from({ length: rows }, (_, row) => (
          <div role="row" key={row}>
            {Array.from({ length: columns }, (_, column) => {
              const index = column * rows + row;
              const item = items[index];
              const selected = active?.track === track && active.index === index;
              const detail = item.future ? labels.future : !item.level ? labels.empty : [
                `${labels.success} ${number.format(item.success)}`, `${labels.failure} ${number.format(item.failure)}`,
                `${labels.rate} ${rate(item)}`, `${labels.tokens} ${number.format(item.tokens)}`, `${labels.cache} ${number.format(item.cacheRead)}`,
              ].join(', ');
              return (
                <div
                  key={column}
                  role="gridcell"
                  className={styles.slot}
                  tabIndex={index === tabStops[track] ? 0 : -1}
                  aria-label={`${item.label}, ${detail}`}
                  aria-rowindex={row + 1}
                  aria-colindex={column + 1}
                  aria-describedby={selected ? tooltipId : undefined}
                  data-index={index}
                  data-future={item.future || undefined}
                  onFocus={(event) => {
                    setTabStops(previous => ({ ...previous, [track]: index }));
                    show(event.currentTarget, track, index, 'focus');
                  }}
                  onBlur={() => { if (selected) dismiss(); }}
                  onKeyDown={event => move(event, track, index)}
                  onPointerEnter={(event) => {
                    if (event.pointerType !== 'touch') {
                      show(event.currentTarget, track, index, document.activeElement === event.currentTarget ? 'focus' : 'hover');
                    }
                  }}
                  onPointerLeave={() => { if (selected && active.source === 'hover') dismiss(); }}
                  onPointerDown={(event) => {
                    if (event.pointerType !== 'touch') return;
                    event.preventDefault();
                    if (selected) dismiss();
                    else show(event.currentTarget, track, index, 'touch');
                  }}
                >
                  {track === 'matrix' && <span className={styles.columnAnchor} aria-hidden="true" />}
                  {!health && (
                    <i className={styles.bar} data-empty={!item.tokens || undefined} data-peak={(item.tokens > 0 && item.tokens === peak) || undefined}
                      style={{ '--share': item.tokens ? item.tokens / peak : 0 } as CSSProperties} />
                  )}
                  {track !== 'matrix' && <i className={styles.block} data-level={item.level} />}
                </div>
              );
            })}
          </div>
        ))}
        {track === 'timeline' && now && (
          <div className={styles.future} style={{ '--now': `${now.x * 100}%` } as CSSProperties}>
            <span>{t('usage_stats.stats_now')} {now.label}</span>
          </div>
        )}
      </div>
    );
  };

  return (
    <div className={styles.activityGrid} ref={grid}>
      <div className={styles.tokenSummary}>
        <h3>{t('usage_stats.token_activity_title')}</h3>
        <strong aria-label={`${labels.tokens} ${number.format(activity.total_tokens)}`}>{formatCompactNumber(activity.total_tokens)}</strong>
      </div>
      <div className={styles.requestSummary}>
        <h3>{t('usage_stats.recent_activity_success')}</h3>
        <strong>{activity.success_rate.toFixed(2)}%</strong>
        <div className={styles.counts} aria-label={`${labels.success} ${success}, ${labels.failure} ${failure}`}>
          <span>{success}</span><span>{failure}</span>
        </div>
      </div>
      {renderTrack(view, t(matrix ? 'usage_stats.token_activity_title' : 'usage_stats.recent_activity_timeline'))}
      {matrix && renderTrack('health', t('usage_stats.recent_activity_success'))}
      <div className={styles.legend}>
        {t('usage_stats.recent_activity_low')}
        <span>{[1, 2, 3, 4, 5].map(level => <i key={level} data-level={level} />)}</span>
        {t('usage_stats.recent_activity_high')}
      </div>
      <div className={styles.ticks} ref={tickRow}>
        {ticks.map((tick, index) => <span key={index}>{tick.label}</span>)}
      </div>
      {point && (
        <PortalTooltip tooltip={tooltip} id={tooltipId} className={styles.reading}>
          <strong>{point.label}</strong>
          {point.future ? labels.future : !point.level ? labels.empty : (
            <dl>
              <dt>{labels.success}</dt><dd>{number.format(point.success)}</dd>
              <dt>{labels.failure}</dt><dd>{number.format(point.failure)}</dd>
              <dt>{labels.rate}</dt><dd>{rate(point)}</dd>
              <dt>{labels.tokens}</dt><dd>{formatCompactNumber(point.tokens)}</dd>
              <dt>{labels.cache}</dt><dd>{formatCompactNumber(point.cacheRead)}</dd>
            </dl>
          )}
        </PortalTooltip>
      )}
    </div>
  );
}
