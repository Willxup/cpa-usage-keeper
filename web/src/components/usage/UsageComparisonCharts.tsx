import { useId, useMemo, useRef, useState, type CSSProperties, type KeyboardEvent, type MouseEvent } from 'react';
import { useTranslation } from 'react-i18next';
import type { Chart as ChartJS, ChartData, ChartOptions, Plugin } from 'chart.js';
import '@/lib/chartjs';
import type { UsageComparisonItem, UsageOverviewComparisons } from '@/lib/types';
import { ProviderBrandIcon } from '@/components/ProviderBrandIcon';
import { IconButton, LoadState, PillSwitcher, PortalTooltip, SectionToolbar, usePortalTooltip, useTooltipDismiss } from '@/components/ui';
import { IconChartLine, IconFileText, IconKey, IconModelCluster, IconMoreHorizontal, IconPercent, IconSidebarProviders, IconSidebarUsage } from '@/components/ui/icons';
import { resolveCredentialBrand, resolveModelBrand, resolveSourceBrand } from '@/lib/brands';
import { formatCompactNumber, formatUsd } from '@/utils/usage';
import { getUsageChartTheme } from '@/utils/usage/chartConfig';
import { disambiguateTimeLabels, getIntlTimeZone } from '@/utils/usage/timeLabels';
import { formatBucketLabels } from './analysis/analysisTimeLabels';
import { Line } from './charts/UsageChart';
import { buildComparisonView, formatComparisonBucket, type ComparisonRow } from './usageComparisonData';
import enterStyles from './OverviewActivity.module.scss';
import styles from './UsageComparisonCharts.module.scss';

const EMPTY: UsageComparisonItem[] = [];
const EMPTY_BUCKETS: string[] = [];
const LIGHT_SERIES = ['#3b82f6', '#14b8a6', '#8b5cf6', '#38bdf8', '#c4b5fd', '#a3adbb'];
const DARK_SERIES = ['#60a5fa', '#2dd4bf', '#a78bfa', '#7dd3fc', '#c4b5fd', '#8b95a5'];
const DIMENSIONS = [
  { value: 'models', title: 'usage_stats.analysis_composition_model_tab', icon: IconModelCluster },
  { value: 'api_keys', title: 'usage_stats.analysis_composition_api_key_tab', icon: IconKey },
  { value: 'credentials', title: 'usage_stats.analysis_composition_credentials_tab', icon: IconFileText },
  { value: 'ai_providers', title: 'usage_stats.analysis_composition_ai_provider_tab', icon: IconSidebarProviders },
] as const;
type UsageDimension = typeof DIMENSIONS[number];
const KEY_VIEWER_DIMENSIONS = DIMENSIONS.slice(0, 2);
const formatShare = (value: number | null) => value === null ? '—' : `${value.toFixed(1)}%`;

// Chart.js 排版后再定位同一绘图区内的峰值和读数，容器变宽、刻度变长时也随坐标轴对齐。
const plotLayout: Plugin<'line'>[] = [{
  id: 'comparisonPlotLayout',
  afterLayout({ canvas, chartArea: { left, top, right, bottom }, scales, width, height }) {
    const style = canvas.parentElement!.style;
    style.setProperty('--plot-max', String(scales.y.max));
    style.setProperty('--plot-inset', `${top}px ${width - right}px ${height - bottom}px ${left}px`);
  },
}];

interface ChartProps {
  comparisons?: UsageOverviewComparisons;
  loading: boolean;
  failed?: boolean;
  keyViewer?: boolean;
  isDark?: boolean;
  isMobile?: boolean;
  enterReady?: boolean;
}

export function UsageComparisonCharts({ comparisons, loading, failed = false, keyViewer = false, isDark = false, isMobile = false, enterReady = true }: ChartProps) {
  const { t } = useTranslation();
  const headingId = useId();
  const modeId = useId();
  const [selected, setSelected] = useState<UsageDimension['value']>('models');
  const [percent, setPercent] = useState(false);
  const dimensions = keyViewer ? KEY_VIEWER_DIMENSIONS : DIMENSIONS;
  const dimension = dimensions.find(option => option.value === selected) ?? DIMENSIONS[0];
  const items = comparisons?.[dimension.value] ?? EMPTY;
  const { rows, total } = useMemo(() => buildComparisonView(items, t('usage_stats.comparison_others')), [items, t]);
  const pending = loading && !comparisons;
  const modeLabel = t(percent ? 'usage_stats.comparison_show_stacked' : 'usage_stats.comparison_show_percent');
  const { tooltip, showOnMouseEnter, showOnFocus, hideOnMouseLeave, hideOnBlur, dismiss } = usePortalTooltip();
  useTooltipDismiss({ open: !!tooltip, dismiss });

  return (
    <section
      className={`keeper-card-surface ${styles.panel} ${enterReady ? enterStyles.overviewEnterStep2 : enterStyles.overviewEnterPending}`}
      data-section-enter={enterReady ? 'ready' : 'pending'}
      aria-labelledby={headingId}
      aria-busy={loading}
    >
      <SectionToolbar
        title={t('usage_stats.comparison_title')}
        headingId={headingId}
        className={styles.header}
        titleClassName={styles.title}
        actionsClassName={styles.actions}
        metaClassName={styles.total}
        meta={comparisons && <><strong>{formatCompactNumber(total)}</strong> {t('usage_stats.comparison_tokens')}</>}
        actions={(
          <div className={styles.controls}>
            <PillSwitcher
              ariaLabelledBy={headingId}
              value={dimension.value}
              className={styles.dimensions}
              optionClassName={styles.option}
              options={dimensions.map(({ value, title }) => ({
                value, label: t(title), dataAttributes: { 'data-dimension': value },
              }))}
              onChange={setSelected}
            />
            <IconButton
              ariaLabel={modeLabel} aria-describedby={tooltip ? modeId : undefined} className={styles.mode} variant="secondary"
              onMouseEnter={event => showOnMouseEnter(null, event.currentTarget)}
              onMouseLeave={event => hideOnMouseLeave(event.currentTarget)}
              onFocus={event => showOnFocus(null, event.currentTarget)}
              onBlur={event => hideOnBlur(event.currentTarget)}
              onClick={() => { dismiss(); setPercent(!percent); }}
            >
              {percent ? <IconSidebarUsage size={16} /> : <IconPercent size={16} />}
            </IconButton>
            <PortalTooltip id={modeId} tooltip={tooltip}>{modeLabel}</PortalTooltip>
          </div>
        )}
      />
      {failed && !comparisons ? (
        <LoadState className={styles.empty} failure={t('usage_stats.comparison_load_failed')} />
      ) : pending ? (
        <div className={styles.skeleton} role="status" aria-label={t('common.loading')} />
      ) : !comparisons ? (
        <div className={styles.empty}>—</div>
      ) : !rows.length ? (
        <div className={styles.empty}><IconChartLine size={28} />{t('usage_stats.comparison_empty')}</div>
      ) : (
        <ComparisonArea key={dimension.value} dimension={dimension} rows={rows} comparisons={comparisons}
          percent={percent} isDark={isDark} isMobile={isMobile} />
      )}
    </section>
  );
}

function ComparisonArea({ dimension, rows, comparisons, percent, isDark, isMobile }: {
  dimension: UsageDimension; rows: ComparisonRow[]; comparisons: UsageOverviewComparisons;
  percent: boolean; isDark: boolean; isMobile: boolean;
}) {
  const { t, i18n } = useTranslation();
  const { buckets = EMPTY_BUCKETS, granularity = 'hourly', timezone } = comparisons;
  const [hidden, setHidden] = useState<string[]>([]);
  const [hot, setHot] = useState<string | null>(null);
  const [reading, setReading] = useState<string | null>(null);
  const chartRef = useRef<ChartJS<'line', Array<{ x: number; y: number | null }>>>(null);
  const chartBox = useRef<HTMLDivElement>(null);
  const readingId = useId();
  const dimensionLabel = t(dimension.title);
  const visible = rows.filter(row => !hidden.includes(row.key));
  // 合并后的「其他」可能超过第一名，占比条按全部行的最大值缩放。
  const maxTokens = Math.max(...rows.map(row => row.total_tokens));
  // 刷新后前五名可能只剩原先隐藏的系列。仍按身份保留选择，直到没有可见项。
  if (!visible.length) setHidden([]);
  const active = reading === null ? -1 : buckets.indexOf(reading);
  if (reading !== null && active < 0) setReading(null);
  useTooltipDismiss({
    open: active >= 0,
    dismiss: () => { setReading(null); return true; },
    outsidePointer: { anchorRef: chartBox, capture: true },
  });

  const { times, labels, fullLabels } = useMemo(() => {
    const format = (full: boolean) => disambiguateTimeLabels(buckets, timezone,
      bucket => formatComparisonBucket(bucket, granularity, timezone, i18n.language, full));
    const labels = format(false);
    if (granularity === 'hourly') {
      // 按响应时区判定跨日。Local 沿用桶里写明的日期，与小时钟面一致。
      const dates = getIntlTimeZone(timezone) ? formatBucketLabels(buckets, 'daily', timezone)
        : buckets.map(bucket => bucket.slice(5, 10).replace('-', '/'));
      if (dates[0] !== dates.at(-1)) dates.forEach((date, i) => { labels[i] = `${date} ${labels[i]}`; });
    }
    return { times: buckets.map(Date.parse), labels, fullLabels: format(true) };
  }, [buckets, granularity, timezone, i18n.language]);

  const colors = isDark ? DARK_SERIES : LIGHT_SERIES;
  const fillOpacity = isDark ? 24 : 16;
  const highlighted = visible.some(row => row.key === hot) ? hot : null;
  const { data, sums, peak } = useMemo(() => {
    // 隐藏系列只改变图中的分母与峰值，区间总量和明细表始终包含所有项目。
    const sums = times.map((_, i) => rows.reduce((sum, row) => sum + (hidden.includes(row.key) ? 0 : row.token_series?.[i] ?? 0), 0));
    const peak = sums.reduce((best, value, i) => value > sums[best] ? i : best, 0);
    // 相邻桶均无可见用量时，当前活跃桶无法连成线段，显示独立圆点避免在空档中凭空消失。
    const isolated = sums.map((sum, i) => sum > 0 && (i === 0 || sums[i - 1] === 0) && (i === sums.length - 1 || sums[i + 1] === 0));
    const data = {
      datasets: rows.map((row, index) => {
        const dim = highlighted !== null && row.key !== highlighted;
        const color = colors[index];
        const borderColor = dim ? `color-mix(in srgb, ${color} 25%, transparent)` : color;
        return {
          key: row.key, label: row.label, hidden: hidden.includes(row.key),
          data: times.map((x, i) => {
            if (sums[i] === 0) return { x, y: null };
            const tokens = row.token_series?.[i] ?? 0;
            return { x, y: percent ? tokens / sums[i] * 100 : tokens };
          }),
          backgroundColor: `color-mix(in srgb, ${color} ${dim ? 5 : fillOpacity}%, transparent)`,
          borderColor, borderWidth: 1.5,
          pointBackgroundColor: borderColor,
          pointRadius: isolated.map((single, i) => (single && (row.token_series?.[i] ?? 0) > 0 ? 4 : 0)),
          clip: 4,
          fill: index === 0 ? 'origin' : '-1', cubicInterpolationMode: 'monotone',
        };
      }),
    } satisfies ChartData<'line', Array<{ x: number; y: number | null }>>;
    return { data, sums, peak };
  }, [times, rows, hidden, percent, colors, fillOpacity, highlighted]);

  const peakValue = sums[peak];
  const options = useMemo<ChartOptions<'line'>>(() => {
    const theme = getUsageChartTheme(isDark);
    return {
      responsive: true, maintainAspectRatio: false, events: [],
      layout: { padding: { top: 14, right: 6 } },
      plugins: { legend: { display: false }, tooltip: { enabled: false } },
      scales: {
        x: {
          type: 'linear', bounds: 'data', grid: { display: false, drawTicks: false }, border: { display: false },
          // 只在真实桶上放置刻度，稀疏时间段按经过的时间留出间距。
          afterBuildTicks(scale) {
            const count = Math.max(3, Math.min(isMobile ? 6 : 8, Math.floor(scale.width / 100)));
            const last = times[times.length - 1];
            const gap = (last - times[0]) / (count - 1);
            const ticks = [{ value: times[0] }];
            for (const time of times.slice(1, -1)) {
              if (time - ticks[ticks.length - 1].value >= gap && last - time >= gap / 2) ticks.push({ value: time });
            }
            if (times.length > 1) ticks.push({ value: last });
            scale.ticks = ticks;
          },
          ticks: {
            autoSkip: false, align: times.length === 1 ? 'center' : 'inner', maxRotation: 0,
            color: theme.textSecondary, font: { size: 11 }, padding: 6,
            callback: value => labels[times.indexOf(Number(value))],
          },
        },
        y: {
          stacked: true, min: 0, max: percent ? 100 : undefined, suggestedMax: percent ? 100 : peakValue * 1.12,
          border: { display: false, dash: [4, 4] },
          grid: { color: theme.grid, drawTicks: false },
          ticks: {
            precision: 0, maxTicksLimit: 5, color: theme.textSecondary, font: { size: 11 }, padding: 10,
            stepSize: percent ? 25 : undefined,
            callback: value => percent ? `${value}%` : formatCompactNumber(Number(value)).replace(/\.00([KMB])$/, '$1'),
          },
        },
      },
    };
  }, [times, labels, peakValue, percent, isDark, isMobile]);

  const last = times.length - 1;
  const position = (index: number) => last === 0 ? '50%' : `${(times[index] - times[0]) / (times[last] - times[0]) * 100}%`;
  const inspect = (event: MouseEvent<HTMLCanvasElement>) => {
    const time = chartRef.current!.scales.x.getValueForPixel(event.nativeEvent.offsetX)!;
    const index = times.reduce((best, value, i) => Math.abs(value - time) < Math.abs(times[best] - time) ? i : best, 0);
    setReading(buckets[index]);
  };
  const move = (event: KeyboardEvent<HTMLCanvasElement>) => {
    const current = active < 0 ? last : active;
    let next: number;
    switch (event.key) {
      case 'ArrowLeft': next = Math.max(0, current - 1); break;
      case 'ArrowRight': next = Math.min(last, current + 1); break;
      case 'Home': next = 0; break;
      case 'End': next = last; break;
      default: return;
    }
    event.preventDefault();
    setReading(buckets[next]);
  };

  return (
    <>
      {!maxTokens ? (
        // 请求全部失败时没有 Token 可画，仍保留明细表里的请求数和成功率。
        <div className={styles.empty}><IconChartLine size={28} />{t('usage_stats.comparison_empty')}</div>
      ) : times.length > 0 && (
        <div ref={chartBox} className={styles.chart}>
          <Line
            ref={chartRef} data={data} options={options} plugins={plotLayout} datasetIdKey="key"
            role="img" tabIndex={0}
            aria-label={`${t('usage_stats.comparison_title')} · ${dimensionLabel} · ${t('usage_stats.comparison_chart_keyboard')}`}
            aria-describedby={active >= 0 ? readingId : undefined}
            onFocus={() => setReading(current => current ?? buckets[last])} onKeyDown={move}
            onBlur={() => setReading(null)} onPointerLeave={() => setReading(null)}
            onPointerMove={inspect} onClick={inspect}
          />
          <div className={styles.plot}>
            {!percent && peakValue > 0 && (
              <div className={styles.peak} style={{ '--x': position(peak), bottom: `calc(100% * ${peakValue} / var(--plot-max))` } as CSSProperties}>
                <span>{t('usage_stats.comparison_peak', { time: labels[peak], value: formatCompactNumber(peakValue) })}</span>
              </div>
            )}
            {active >= 0 && (
              <div className={styles.guide} style={{ '--x': position(active) } as CSSProperties}>
                <div id={readingId} role="tooltip" className={styles.reading} data-left={times[active] > (times[0] + times[last]) / 2 || undefined}>
                  <strong>{fullLabels[active]}</strong>
                  {data.datasets.map((series, index) => !series.hidden && (
                    <div key={series.key} className={styles.readingRow}>
                      <i className={styles.dot} style={{ backgroundColor: colors[index] }} />
                      <span>{series.label}</span>
                      <strong>{percent ? formatShare(series.data[active].y) : formatCompactNumber(series.data[active].y ?? 0)}</strong>
                    </div>
                  ))}
                  <div className={styles.sum}>{t('usage_stats.total_tokens')}<strong>{formatCompactNumber(sums[active])}</strong></div>
                </div>
              </div>
            )}
          </div>
        </div>
      )}
      <div className={styles.tableWrap}>
        <table className={styles.table}>
          <thead>
            <tr>
              <th>{dimensionLabel}</th>
              <th>{t('usage_stats.comparison_tokens')}</th>
              <th>{t('usage_stats.comparison_share')}</th>
              <th className={styles.requests}>{t('usage_stats.comparison_requests')}</th>
              <th className={styles.success}>{t('usage_stats.success_rate')}</th>
              <th>{t('usage_stats.comparison_cost')}</th>
            </tr>
          </thead>
          <tbody>
            {rows.map((row, index) => {
              const off = hidden.includes(row.key);
              const locked = !off && visible.length === 1;
              const rate = row.requests ? (row.requests - row.failures) / row.requests * 100 : null;
              const brand = row.other || dimension.value === 'api_keys' ? undefined
                : dimension.value === 'models' ? resolveModelBrand(row.key)
                : dimension.value === 'credentials' ? resolveCredentialBrand(row.source_type)
                : resolveSourceBrand(row.source_type);
              const Icon = row.other ? IconMoreHorizontal : dimension.icon;
              return (
                <tr
                  key={row.key} className={off ? styles.off : undefined}
                  style={{ '--series': colors[index] } as CSSProperties}
                  onMouseEnter={() => setHot(row.key)} onMouseLeave={() => setHot(null)}
                  onFocus={() => setHot(row.key)} onBlur={() => setHot(null)}
                  onClick={() => {
                    if (!locked) setHidden(off ? hidden.filter(key => key !== row.key) : [...hidden, row.key]);
                  }}
                >
                  <td>
                    <button type="button" className={styles.name} aria-pressed={!off} aria-disabled={locked} title={row.label}>
                      <i className={styles.dot} />
                      {brand ? <ProviderBrandIcon brand={brand} size={22} />
                        : <span className={styles.avatar}><Icon size={14} /></span>}
                      <span className={styles.label}>{row.label}</span>
                    </button>
                  </td>
                  <td>
                    <span className={styles.tokens}>
                      <strong>{formatCompactNumber(row.total_tokens)}</strong>
                      <span className={styles.track}><i style={{ width: `${maxTokens && row.total_tokens / maxTokens * 100}%` }} /></span>
                    </span>
                  </td>
                  <td>{formatShare(row.share)}</td>
                  <td className={styles.requests}>{row.requests.toLocaleString(i18n.language)}</td>
                  <td className={styles.success} data-low={rate !== null && rate < 97 || undefined}>{formatShare(rate)}</td>
                  <td>{row.cost === null ? '—' : formatUsd(row.cost)}</td>
                </tr>
              );
            })}
          </tbody>
        </table>
      </div>
    </>
  );
}
