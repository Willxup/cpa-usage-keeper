import { useId, useMemo, useState, type CSSProperties, type HTMLAttributes, type PointerEvent, type ReactNode } from 'react';
import { useTranslation } from 'react-i18next';
import { useTooltipDismiss } from '@/components/ui';
import { LoadState } from '@/components/ui/LoadState';
import { IconDiamond, IconDollarSign, IconPercent, IconSatellite, IconTrendingUp } from '@/components/ui/icons';
import type { UsageOverviewResponse, UsageRangeRequest } from '@/lib/types';
import { calculateCacheReadRate, calculateDisplayInputTokens, formatCompactNumber, formatFixedTwoDecimals, formatUsd } from '@/utils/usage';
import { CountUpText, isReducedMotionPreferred } from './FirstRevealMotion';
import { buildStatSeries, type StatPoint } from './statCardSeries';
import { TokenTrajectory } from './TokenTrajectory';
import enterStyles from './OverviewActivity.module.scss';
import styles from './StatCards.module.scss';

interface StatCardsProps {
  usage: UsageOverviewResponse | null;
  range: UsageRangeRequest;
  receivedAt: number | null;
  loading: boolean;
  enterReady: boolean;
  firstReveal: boolean;
  refreshRevision?: number;
}

type Metric = 'tokens' | 'requests' | 'cost' | 'cache' | 'rpm' | 'tpm';
const cards = ['tokens', 'requests', 'cost', 'cache', 'throughput'] as const;
type Card = typeof cards[number];
const icons = { tokens: IconDiamond, requests: IconSatellite, cost: IconDollarSign, cache: IconPercent, throughput: IconTrendingUp };
const integer = (value: number) => Math.round(value).toLocaleString();
const percent = (value: number) => `${formatFixedTwoDecimals(value)}%`;
const rate = (value: number) => value >= 1000 ? formatCompactNumber(value) : formatFixedTwoDecimals(value);
const format = { tokens: formatCompactNumber, requests: integer, cost: formatUsd, cache: percent, rpm: rate, tpm: rate };

function Columns({ points, active }: { points: StatPoint[]; active?: StatPoint }) {
  const max = Math.max(...points.map(p => p.value));
  const peak = points.find(p => p.value === max);
  return (
    <svg className={styles.columns} aria-hidden="true">
      {points.map(point => {
        // 补齐的空档只用来读数，不画柱子。
        if (!point.value) return null;
        const height = point.value / max * 100;
        return (
          <rect key={point.time} x={`${point.x * 100}%`} y="100%" rx={2.5}
            style={{ width: `min(28px, ${(point.right - point.left) * 88}%)`, height: `max(2.5px, ${height}%)` }}
            fill={point === (active ?? peak) ? 'currentColor' : 'var(--bar)'}
            opacity={active && active !== point ? .38 : 1} />
        );
      })}
    </svg>
  );
}

function CostSteps({ points, peak, active }: { points: StatPoint[]; peak: StatPoint; active?: StatPoint }) {
  const gradient = useId();
  const max = peak.value;
  const dot = active ?? peak;
  const y = (p: StatPoint) => max > 0 ? 100 - p.value / max * 100 : 100;
  // 时段已补齐且首尾相接，空档按 0 画回基线。
  const path = points.map((p, i) => `${i === 0 ? `M${p.left * 100},` : 'V'}${y(p)} H${p.right * 100}`).join(' ');
  return (
    <svg className={styles.steps} aria-hidden="true">
      <defs>
        <linearGradient id={gradient} x1="0" y1="0" x2="0" y2="1">
          <stop stopColor="currentColor" stopOpacity=".16" />
          <stop offset="1" stopColor="currentColor" stopOpacity=".01" />
        </linearGradient>
      </defs>
      <line x2="100%" y1="100%" y2="100%" stroke="var(--border-color)" />
      {active && <rect x={`${active.left * 100}%`} width={`${(active.right - active.left) * 100}%`} height="100%" fill="currentColor" opacity=".11" />}
      <svg viewBox="0 0 100 100" preserveAspectRatio="none" overflow="visible">
        <path d={`${path} V100 H${points[0].left * 100} Z`} fill={`url(#${gradient})`} />
        <path d={path} fill="none" stroke="currentColor" strokeWidth={1.8} strokeLinejoin="round" vectorEffect="non-scaling-stroke" />
      </svg>
      <circle cx={`${dot.x * 100}%`} cy={`${y(dot)}%`} r={3} fill="currentColor" stroke="var(--bg-primary)" strokeWidth={1.5} />
    </svg>
  );
}

function CacheBand({ points, active, min, max }: { points: StatPoint[]; active?: StatPoint; min: number; max: number }) {
  const margin = Math.max(1.2, (max - min) * .28);
  const lo = Math.max(0, min - margin), hi = max + margin;
  const y = (value: number) => (hi - value) / (hi - lo) * 100;
  const dot = active ?? points[points.length - 1];
  const decimals = max - min < 4 ? 1 : 0;
  // 按原始桶序号拆出连续折线段；空闲断档不连线，孤立单点在外层 SVG 用圆点标出以免被拉伸。
  const segments: StatPoint[][] = [];
  for (const point of points) {
    const current = segments[segments.length - 1];
    const previous = current?.[current.length - 1];
    if (previous && previous.slotIndex !== undefined && point.slotIndex === previous.slotIndex + 1) {
      current.push(point);
    } else {
      segments.push([point]);
    }
  }
  const lines = segments.filter(segment => segment.length >= 2);
  const singles = segments.filter(segment => segment.length === 1).map(segment => segment[0]);
  return (
    <svg className={styles.band} aria-hidden="true">
      <rect y={`${y(max)}%`} width="100%" height={`${y(min) - y(max)}%`} fill="currentColor" opacity=".07" />
      {(max === min ? [max] : [max, min]).map(value => (
        <g key={value}>
          <line x2="100%" y1={`${y(value)}%`} y2={`${y(value)}%`} stroke="var(--border-color)" strokeDasharray="2 2" />
          <text x="100%" dx={36} y={max === min ? '50%' : value === max ? '20%' : '80%'} dy={3} textAnchor="end">{value.toFixed(decimals)}%</text>
        </g>
      ))}
      <svg viewBox="0 0 100 100" preserveAspectRatio="none" overflow="visible">
        {lines.map(segment => (
          <polyline key={segment[0].time} points={segment.map(p => `${p.x * 100},${y(p.value)}`).join(' ')} fill="none" stroke="currentColor"
            strokeWidth={1.75} strokeLinejoin="round" strokeLinecap="round" vectorEffect="non-scaling-stroke" />
        ))}
      </svg>
      {singles.map(point => (
        <circle key={point.time} cx={`${point.x * 100}%`} cy={`${y(point.value)}%`} r={2.2} fill="currentColor" />
      ))}
      {active && <line x1={`${dot.x * 100}%`} x2={`${dot.x * 100}%`} y2="100%" stroke="currentColor" opacity=".45" strokeDasharray="2 2" />}
      <circle cx={`${dot.x * 100}%`} cy={`${y(dot.value)}%`} r={3} fill="currentColor" stroke="var(--bg-primary)" strokeWidth={1.5} />
    </svg>
  );
}

export function StatCards({ usage, range, receivedAt, loading, enterReady, firstReveal, refreshRevision }: StatCardsProps) {
  const { t } = useTranslation();
  const [reading, setReading] = useState<{ metric: Metric; time: number } | null>(null);
  const series = useMemo(() => usage?.series && receivedAt !== null
    ? buildStatSeries(usage.series, range, receivedAt, usage.timezone)
    : null, [usage, range, receivedAt]);
  const titles = {
    tokens: t('usage_stats.total_tokens'), requests: t('usage_stats.total_requests'),
    cost: t('usage_stats.total_cost'), cache: t('usage_stats.cache_rate'), throughput: t('usage_stats.stats_throughput'),
    rpm: t('usage_stats.rpm'), tpm: t('usage_stats.tpm'),
  };
  const empty = t('usage_stats.stats_empty');
  const summary = usage?.summary;
  const showCostSeries = summary && (summary.cost_available || summary.total_cost > 0);
  const pending = loading && !usage;
  const animate = firstReveal && !isReducedMotionPreferred();
  // 自动刷新可能移动窗口或替换最后一桶。按桶时间保留读数，不沿用旧数组下标。
  const activeIndex = reading && series && (reading.metric !== 'cost' || showCostSeries)
    ? series[reading.metric].findIndex(point => point.time === reading.time) : -1;
  const active = reading && series ? series[reading.metric][activeIndex] : undefined;
  // 换范围、账号或移出滚动窗口后，旧读数不能在同名桶再次出现时恢复。
  if (reading && !active) setReading(null);
  useTooltipDismiss({ open: Boolean(active), dismiss: () => { setReading(null); return true; } });

  const readout = (metric: Metric, point: StatPoint) => {
    const value = format[metric](point.value);
    if (metric === 'tokens') {
      return t('usage_stats.stats_through', { time: point.label, value, share: Math.round(point.value / series!.total * 100) });
    }
    const prefix = metric === 'rpm' || metric === 'tpm' ? titles[metric] + ' ' : '';
    return `${point.label} · ${prefix}${value}`;
  };
  const chart = (metric: Metric): HTMLAttributes<HTMLDivElement> => {
    const points: StatPoint[] = series![metric];
    const current = active && reading?.metric === metric ? activeIndex : points.length - 1;
    const show = (index: number) => {
      const time = points[index].time;
      if (reading?.metric !== metric || time !== reading.time) setReading({ metric, time });
    };
    const hide = () => { if (reading?.metric === metric) setReading(null); };
    const inspect = (event: PointerEvent<HTMLDivElement>) => {
      const rect = event.currentTarget.querySelector('svg')!.getBoundingClientRect();
      const x = (event.clientX - rect.left) / rect.width;
      // 累计曲线的读数点在时段末端，按最近的点吸附，竖线离鼠标不超过半格。
      // 其余图优先命中画出的半开区间；缓存率的空值时段和「今天」的预测区没有区间，取最近的点。
      const hit = metric === 'tokens' ? -1 : points.findIndex(point => point.left <= x && x < point.right);
      show(hit >= 0 ? hit : points.reduce((closest, point, i) =>
        Math.abs(point.x - x) < Math.abs(points[closest].x - x) ? i : closest, 0));
    };
    return {
      role: 'slider', tabIndex: 0,
      'aria-label': `${titles[metric]} · ${t('usage_stats.comparison_chart_keyboard')}`,
      'aria-valuemin': 1, 'aria-valuemax': points.length, 'aria-valuenow': current + 1,
      'aria-valuetext': readout(metric, points[current]),
      onFocus: () => show(current), onBlur: hide, onPointerLeave: hide,
      onPointerMove: inspect,
      onKeyDown: event => {
        let index: number;
        switch (event.key) {
          case 'ArrowLeft': index = Math.max(0, current - 1); break;
          case 'ArrowRight': index = Math.min(points.length - 1, current + 1); break;
          case 'Home': index = 0; break;
          case 'End': index = points.length - 1; break;
          default: return;
        }
        event.preventDefault();
        show(index);
      },
    };
  };
  const card = (key: Card, status: ReactNode, body: ReactNode, tone = '') => {
    const Icon = icons[key];
    const showing = active && reading && (key === reading.metric || (key === 'throughput' && (reading.metric === 'rpm' || reading.metric === 'tpm')));
    return (
      <article key={key} aria-label={titles[key]} className={`${styles.card} ${styles[key]}`}>
        <header className={styles.header}>
          <span className={styles.title}><span className={styles.icon}><Icon size={13} /></span>{titles[key]}</span>
          <span className={`${styles.status} ${showing ? styles.reading : tone}`}>
            {showing ? readout(reading.metric, active) : status}
          </span>
        </header>
        {body}
      </article>
    );
  };
  const number = (metric: Metric, value: number | null) => {
    if (value === null) return <span className={styles.muted}>—</span>;
    if (animate) return <CountUpText value={value} active integer={metric === 'requests' || metric === 'tokens'} format={format[metric]} />;
    return format[metric](value).split(/(\.\d+|[KMB%$])/).map((part, i) => {
      if (i % 2 === 0) return part;
      return <span key={i} className={part.startsWith('.') ? styles.decimal : styles.unit}>{part}</span>;
    });
  };
  const average = (value: string) => <><i className={styles.dot} />{t('usage_stats.stats_daily')} <b>{value}</b></>;
  const peak = t('usage_stats.stats_peak');
  const rangeName = range.range === 'today' || range.range === 'yesterday' || range.range === 'custom'
    ? t(`usage_stats.range_${range.range}`)
    : t(range.range.endsWith('h') ? 'usage_stats.range_last_hours' : 'usage_stats.range_last_days', { count: parseInt(range.range, 10) });

  function content() {
    if (!usage || !summary || !series) {
      return cards.map(key => card(key, pending ? <i className={styles.skeleton} /> : '—', (
        <>
          <div className={styles.value}>{pending ? <i className={styles.skeleton} /> : '—'}</div>
          <div className={`${styles.bay} ${pending ? styles.skeleton : ''}`} />
          {pending && <i className={styles.skeleton} />}
        </>
      )));
    }

    const { total_tokens: total, total_requests: requests, success_count: success, failure_count: failure } = usage.usage;
    const { input_tokens: input, cache_read_tokens: read, cache_creation_tokens: written, daily_average_tokens: dailyTokens,
      daily_average_requests: dailyRequests, daily_average_cost: dailyCost, cost_available: priced } = summary;
    const parts = [
      { label: t('usage_stats.cache_read_tokens'), value: read, color: styles.read },
      { label: t('usage_stats.cache_creation_tokens'), value: written, color: styles.write },
      { label: t('usage_stats.insights_uncached'), value: calculateDisplayInputTokens({
        inputTokens: input, cacheReadTokens: read, cacheCreationTokens: written,
      }), color: styles.input },
    ];
    const successRate = requests ? success / requests * 100 : null;
    const { tokenPeak, requestPeak, costPeak, projection } = series;
    const cacheRate = calculateCacheReadRate({ inputTokens: input, cacheReadTokens: read });
    const rates = series.cache.map(point => point.value);
    const min = Math.min(...rates), max = Math.max(...rates);
    const filled = cacheRate === null ? 0 : cacheRate / 100 * 24;

    return (
      <>
        {card('tokens', dailyTokens !== undefined ? average(formatCompactNumber(dailyTokens))
          : projection !== null ? <>{t('usage_stats.stats_projection')} <b>≈ {formatCompactNumber(projection)}</b></> : rangeName, (
          <>
            <div className={styles.tokenRow}>
              <div className={styles.value}>{number('tokens', total)}</div>
              <div className={styles.metrics}>
                <span>{t('usage_stats.stats_per_request')}<b>{requests ? formatCompactNumber(total / requests) : '—'}</b></span>
                <span>{t('usage_stats.stats_peak_slot')}<b>{tokenPeak ? <>{formatCompactNumber(tokenPeak.value)}<small>{tokenPeak.label}</small></> : '—'}</b></span>
                <span>{t('usage_stats.reasoning_tokens')}<b>{formatCompactNumber(summary.reasoning_tokens)}</b></span>
              </div>
            </div>
            {series.tokens.length ? (
              <div className={styles.bay} {...chart('tokens')}>
                <TokenTrajectory series={series} active={reading?.metric === 'tokens' ? active : undefined} refreshRevision={refreshRevision} />
              </div>
            ) : <div className={`${styles.bay} ${styles.empty}`}>{empty}</div>}
            <div className={styles.composition}>
              <div className={styles.split} aria-hidden="true">
                {parts.map(part => part.value > 0 && <i key={part.color} className={part.color} style={{ flexGrow: part.value }} />)}
              </div>
              <div className={styles.legend}>
                {parts.map(part => <span key={part.color}>
                  <i className={part.color} />{part.label} <b>{formatCompactNumber(part.value)}</b> {input ? (part.value / input * 100).toFixed(1) + '%' : '—'}
                </span>)}
              </div>
            </div>
          </>
        ), dailyTokens === undefined && projection === null ? styles.quiet : '')}

        {card('requests', dailyRequests !== undefined ? average(dailyRequests.toLocaleString(undefined, { maximumFractionDigits: 1 }))
          : requestPeak ? <>{peak} <b>{integer(requestPeak.value)}</b> <span>{requestPeak.label}</span></> : '—', (
          <>
            <div className={styles.requestRow}>
              <div className={styles.value}>{number('requests', requests)}</div>
              <span>{t('usage_stats.success_rate')} <b>{successRate === null ? '—' : percent(successRate)}</b></span>
            </div>
            <div className={styles.scale} aria-hidden="true">
              <div><i /><i /><i /><i /><i /></div>
              {successRate !== null && <b style={{ left: `${Math.max(0, (successRate - 90) * 10)}%` }} />}
              {[90, 95, 98, 100].map(value => <span key={value} style={{ left: `${(value - 90) * 10}%` }}>{value}%</span>)}
            </div>
            <div className={styles.counts}>
              <span><i className={styles.dot} />{t('usage_stats.success_requests')} <b>{integer(success)}</b></span>
              <span><i className={styles.dot} />{t('usage_stats.failed_requests')} <b className={failure ? styles.danger : ''}>{integer(failure)}</b></span>
            </div>
            {series.requests.length ? (
              <div className={styles.mini} {...chart('requests')}>
                <Columns points={series.requests} active={reading?.metric === 'requests' ? active : undefined} />
              </div>
            ) : <div className={`${styles.mini} ${styles.empty}`}>{empty}</div>}
          </>
        ))}

        {card('cost', !priced ? t('usage_stats.stats_need_price') : dailyCost !== undefined ? average(formatUsd(dailyCost))
          : costPeak ? <>{peak} <b>{formatUsd(costPeak.value)}</b> <span>{costPeak.label}</span></> : '—', (
          <>
            <div className={styles.value}>{number('cost', summary.total_cost)}</div>
            {!showCostSeries ? <div className={`${styles.bay} ${styles.noPrice}`}>{t('usage_stats.stats_price_hint')}</div>
              : costPeak ? (
                <div className={styles.bay} {...chart('cost')}>
                  <CostSteps points={series.cost} peak={costPeak} active={reading?.metric === 'cost' ? active : undefined} />
                </div>
              ) : <div className={`${styles.bay} ${styles.empty}`}>{empty}</div>}
            <footer className={styles.footer}>
              <span><b>{priced && total ? formatUsd(summary.total_cost / total * 1e6) : '—'}</b> {t('usage_stats.stats_per_million')}</span>
              {showCostSeries && dailyCost !== undefined && costPeak && <span>{peak} <b>{formatUsd(costPeak.value)}</b></span>}
            </footer>
          </>
        ), priced ? '' : styles.warn)}

        {card('cache', rates.length ? `${min.toFixed(1)}–${max.toFixed(1)}%` : '—', (
          <>
            <div className={styles.value}>{number('cache', cacheRate)}</div>
            <div className={styles.gauge} aria-hidden="true">
              {Array.from({ length: 24 }, (_, i) => <i key={i} style={{ '--filled': `${Math.min(1, Math.max(0, filled - i)) * 100}%` } as CSSProperties} />)}
            </div>
            {rates.length ? (
              <div className={styles.bay} {...chart('cache')}>
                <CacheBand points={series.cache} active={reading?.metric === 'cache' ? active : undefined} min={min} max={max} />
              </div>
            ) : <div className={`${styles.bay} ${styles.empty}`}>{empty}</div>}
            <footer className={styles.footer}>
              <span>{t('usage_stats.stats_read')} <b>{formatCompactNumber(read)}</b></span>
              <span>{t('usage_stats.input_tokens')} <b>{formatCompactNumber(input)}</b></span>
            </footer>
          </>
        ))}

        {card('throughput', t('usage_stats.stats_avg_peak'), (
          <div className={styles.channels}>
            {(['rpm', 'tpm'] as const).map(key => (
              <div key={key} className={`${styles.channel} ${styles[key]}`}>
                <div>
                  <span>{titles[key]}</span>
                  <div className={styles.value}>{number(key, summary[key])}</div>
                  <small>{peak} <b>{series[key].length ? rate(series[`${key}Peak`]) : '—'}</b></small>
                </div>
                {series[key].length ? (
                  <div className={styles.mini} {...chart(key)}>
                    <Columns points={series[key]} active={reading?.metric === key ? active : undefined} />
                  </div>
                ) : <div className={styles.empty}>{empty}</div>}
              </div>
            ))}
          </div>
        ), styles.quiet)}
      </>
    );
  }

  return (
    <div className={`${styles.container} ${enterReady ? enterStyles.overviewEnterStep0 : enterStyles.overviewEnterPending}`}
      data-section-enter={enterReady ? 'ready' : 'pending'} aria-busy={pending}>
      {!usage && !loading
        ? <LoadState className="keeper-card-surface" failure={t('usage_stats.stats_load_failed')} />
        : <div className={styles.grid}>{content()}</div>}
    </div>
  );
}
