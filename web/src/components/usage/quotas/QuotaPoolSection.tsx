import { useEffect, useMemo, useRef, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { Chart as ChartJS, type ChartData, type ChartOptions, type Plugin } from 'chart.js';
import '@/lib/chartjs';
import { Line } from '../charts/UsageChart';
import { ProviderBrandIcon } from '@/components/ProviderBrandIcon';
import { IconChevronLeft, IconChevronRight } from '@/components/ui/icons';
import { QuestionMarkHelp } from '@/components/ui/QuestionMarkHelp';
import { useThemeStore } from '@/stores';
import { buildUsageChartTooltipStyle, getUsageChartTheme } from '@/utils/usage/chartConfig';
import {
  POOL_BURN_HOURS, POOL_OFFSET_LIMITS, POOL_PROVIDERS, POOL_USAGE_MULTIPLIERS, formatPoolDuration, poolAccountBurn, poolAccountSteps, poolClipSteps,
  poolHorizon, poolRange, poolRecordedDrain, poolRecordedSeries, poolRefills, poolValueAt, projectPool,
  type PoolProjection, type PoolRefill, type PoolSample, type PoolWindow,
} from './quotaPool';
import { useQuotaPoolHistory, type PoolAccountHistory } from './useQuotaPoolHistory';
import { useQuotaClock } from './useQuotaClock';
import styles from './QuotaPoolSection.module.scss';

const hour = 3_600_000;
type PoolMode = 'remaining' | 'drain';
const PROVIDER_NAMES: Record<string, string> = { claude: 'Claude', codex: 'Codex' };
const PROVIDER_COLORS: Record<string, string> = { claude: '#d97757', codex: '#7c8cf5' };

export interface PoolView {
  provider: string;
  total: number;
  labels: Map<string, string>;
  included: number;
  capacity: number;
  current: number | null;
  burn: number | null;
  recorded: PoolSample[];
  recordedRefills: PoolRefill[];
  recordedDrain: PoolSample[];
  projection: PoolProjection;
  horizon: number;
}

export function buildPoolView(provider: string, accounts: PoolAccountHistory[], now: number, range: { start: number; end: number }, window: PoolWindow, burnHours: number, multiplier: number): PoolView {
  const members = accounts.filter((account) => account.provider === provider).map((account) => ({ ...account, steps: account.cycles ? poolAccountSteps(account.cycles) : [] }));
  // Accounts without a known value now are excluded and counted, never summed as empty or full.
  const included = members.filter((account) => poolValueAt(account.steps, now) != null);
  const burnMs = burnHours * hour;
  const from = Math.min(range.start, now);
  const clipped = included.map((account) => poolClipSteps(account.steps, from - burnMs, now));
  const recorded = range.start < now ? poolRecordedSeries(clipped, range.start, Math.min(now, range.end)) : [];
  const rates = clipped.map((steps) => poolAccountBurn(steps, now, burnMs) ?? 0);
  const horizon = poolHorizon(now, window, range.end);
  const projection = projectPool(included.map((account, index) => {
    const cycle = [...(account.cycles ?? [])].reverse().find((candidate) => candidate.start <= now);
    const pending = cycle != null && now < cycle.end && cycle.reset > now;
    return { id: account.id, value: poolValueAt(account.steps, now)!, rate: rates[index], reset: pending ? cycle.reset : null, windowMs: (cycle?.windowMs ?? 0) || (window === 'weekly' ? 168 : 5) * hour };
  }), now, horizon, multiplier);
  return {
    provider,
    total: members.length,
    labels: new Map(members.map((account) => [account.id, account.label])),
    included: included.length,
    capacity: included.length * 100,
    current: included.length > 0 ? included.reduce((sum, account) => sum + poolValueAt(account.steps, now)!, 0) : null,
    burn: included.length > 0 ? rates.reduce((sum, rate) => sum + rate, 0) : null,
    recorded,
    recordedRefills: poolRefills(recorded),
    recordedDrain: range.start < now ? poolRecordedDrain(clipped, range.start, Math.min(now, range.end), burnMs) : [],
    projection,
    horizon,
  };
}

const percent = (value: number, locale?: string) => `${Math.round(value).toLocaleString(locale)}%`;

function useFormatters() {
  const { i18n } = useTranslation();
  const locale = i18n?.language;
  return {
    locale,
    when: (value: number, now: number) => new Date(value).toLocaleString(locale, Math.abs(value - now) > 6 * 24 * hour
      ? { month: 'short', day: 'numeric', hour: 'numeric', minute: '2-digit' }
      : { weekday: 'short', hour: 'numeric', minute: '2-digit' }),
    date: (value: number) => new Date(value).toLocaleDateString(locale, { month: 'short', day: 'numeric' }),
  };
}

export function QuotaPoolSection({ clockOffset, onAuthRequired }: { clockOffset?: number; onAuthRequired?: () => void }) {
  const { t } = useTranslation();
  const [window, setWindow] = useState<PoolWindow>('weekly');
  const [mode, setMode] = useState<PoolMode>('remaining');
  const [burnHours, setBurnHours] = useState<number>(6);
  const [multiplier, setMultiplier] = useState<number>(1);
  const [offset, setOffset] = useState(0);
  // The pool sits below the credential list: read history only once it nears the viewport.
  const sectionRef = useRef<HTMLElement>(null);
  const [visible, setVisible] = useState(() => typeof IntersectionObserver === 'undefined');
  useEffect(() => {
    if (visible || !sectionRef.current) return;
    const observer = new IntersectionObserver((entries) => {
      if (entries.some((entry) => entry.isIntersecting)) setVisible(true);
    }, { rootMargin: '200px' });
    observer.observe(sectionRef.current);
    return () => observer.disconnect();
  }, [visible]);
  const { state, reload } = useQuotaPoolHistory(window, visible, onAuthRequired);
  const clock = useQuotaClock(clockOffset ?? 0);
  // Pool math and the chart follow a minute clock, not the per-second countdown.
  const now = Math.floor(clock / 60_000) * 60_000;
  const range = useMemo(() => poolRange(now, window, offset), [now, window, offset]);
  const views = useMemo(() => POOL_PROVIDERS
    .map((provider) => buildPoolView(provider, state.accounts, now, range, window, burnHours, multiplier))
    .filter((view) => view.total > 0), [state.accounts, now, range, window, burnHours, multiplier]);
  const { date } = useFormatters();
  const limits = POOL_OFFSET_LIMITS[window];
  const group = <T extends string | number>(label: string, values: readonly T[], value: T, onChange: (value: T) => void, text: (value: T) => string) => (
    <div className={styles.group} role="group" aria-label={label}>
      {values.map((option) => <button type="button" key={String(option)} aria-pressed={option === value} onClick={() => onChange(option)}>{text(option)}</button>)}
    </div>
  );
  return <section className={styles.section} aria-labelledby="quota-pool-heading" ref={sectionRef}>
    <header className={styles.header}>
      <div>
        <div className={styles.title}><h2 id="quota-pool-heading">{t('key_quota.pool_title')}</h2><QuestionMarkHelp label={t('key_quota.pool_title')} description={t('key_quota.pool_note')}>{t('key_quota.pool_note')}</QuestionMarkHelp></div>
        <p>{date(range.start)} – {date(range.end - 1)} · {t('key_quota.local_time')}</p>
      </div>
      <div className={styles.navigation}>
        <button type="button" aria-label={t('key_quota.previous_range')} disabled={offset <= limits.min} onClick={() => setOffset((value) => value - 1)}><IconChevronLeft size={16} /></button>
        <button type="button" onClick={() => setOffset(0)}>{t('key_quota.today')}</button>
        <button type="button" aria-label={t('key_quota.next_range')} disabled={offset >= limits.max} onClick={() => setOffset((value) => value + 1)}><IconChevronRight size={16} /></button>
        <button type="button" onClick={() => void reload()} disabled={state.status === 'loading'}>{t('key_quota.pool_reload')}</button>
      </div>
    </header>
    <div className={styles.controls}>
      {group(t('key_quota.pool_mode'), ['remaining', 'drain'] as const, mode, setMode, (value) => t(`key_quota.pool_mode_${value}`))}
      {group(t('key_quota.window_mode'), ['weekly', 'short'] as const, window, (value) => { setWindow(value); setOffset(0); }, (value) => t(`key_quota.window_${value}`))}
      <span className={styles.controlLabel}>{t('key_quota.pool_burn_window')}</span>
      {group(t('key_quota.pool_burn_window'), POOL_BURN_HOURS, burnHours, setBurnHours, (value) => `${value}h`)}
      <span className={styles.controlLabel}>{t('key_quota.pool_future_usage')}</span>
      {group(t('key_quota.pool_future_usage'), POOL_USAGE_MULTIPLIERS, multiplier, setMultiplier, (value) => value === 1 ? t('key_quota.pool_same_as_now') : `${value}×`)}
    </div>
    {state.status === 'busy' && <p className={styles.notice} role="status">{t('key_quota.pool_costs_busy')}</p>}
    {state.status === 'error' && <p className={styles.notice} role="alert">{t('key_quota.pool_error')}</p>}
    {state.status === 'loading' && views.length === 0 && <p className={styles.notice}>{t('key_quota.pool_loading')}</p>}
    {state.status === 'ready' && views.length === 0 && <p className={styles.notice}>{t('key_quota.pool_empty')}</p>}
    {views.map((view) => <QuotaPoolCard key={view.provider} view={view} mode={mode} now={now} range={range} window={window} burnHours={burnHours} />)}
  </section>;
}

function QuotaPoolCard({ view, mode, now, range, window, burnHours }: { view: PoolView; mode: PoolMode; now: number; range: { start: number; end: number; ticks: number[] }; window: PoolWindow; burnHours: number }) {
  const { t } = useTranslation();
  const { locale, when, date } = useFormatters();
  const isDark = useThemeStore((store) => store.resolvedTheme) === 'dark';
  const { projection } = view;
  const unknown = view.total - view.included;
  const firstEmptyLabel = projection.firstEmpty ? view.labels.get(projection.firstEmpty.id) : undefined;
  const relative = (at: number) => at <= now ? t('key_quota.now') : t('key_quota.pool_in', { duration: formatPoolDuration(at - now) });
  const chart = useMemo(() => buildPoolChart(view, mode, now, range, window, isDark, t, locale), [view, mode, now, range, window, isDark, t, locale]);
  const stats: { label: string; value: string; title?: string }[] = view.included === 0 ? [] : [
    { label: t('key_quota.pool_empty_at'), value: projection.poolEmpty != null ? `${when(projection.poolEmpty, now)}` : t('key_quota.pool_not_by', { date: date(view.horizon) }), title: projection.poolEmpty != null ? relative(projection.poolEmpty) : undefined },
    { label: t('key_quota.pool_first_empty'), value: projection.firstEmpty ? relative(projection.firstEmpty.at) : t('key_quota.pool_not_by', { date: date(view.horizon) }), title: firstEmptyLabel ? `${firstEmptyLabel} · ${when(projection.firstEmpty!.at, now)}` : undefined },
    { label: t('key_quota.pool_next_reset'), value: projection.nextReset ? `+${percent(projection.nextReset.delta, locale)} ${when(projection.nextReset.at, now)}` : t('key_quota.unknown') },
    { label: t('key_quota.pool_burn', { hours: burnHours }), value: view.burn != null ? `${view.burn.toLocaleString(locale, { maximumFractionDigits: 1 })}%/h` : t('key_quota.unknown') },
  ];
  return <article className={styles.card} data-provider={view.provider} data-quota-pool>
    <header className={styles.cardHeader}>
      <div className={styles.provider}>
        <ProviderBrandIcon providerType={view.provider} size={18} />
        <strong>{PROVIDER_NAMES[view.provider] ?? view.provider}</strong>
        <span>{t('key_quota.pool_accounts', { count: view.total })}</span>
        {unknown > 0 && <span className={styles.warning} title={t('key_quota.pool_unknown_note')}>{t('key_quota.pool_unknown', { count: unknown })}</span>}
      </div>
      <div className={styles.summary}>
        <div className={styles.headline}>
          <strong data-pool-current>{view.current != null ? percent(view.current, locale) : t('key_quota.unknown')}</strong>
          {view.included > 0 && <span>{t('key_quota.pool_of', { capacity: percent(view.capacity, locale) })}</span>}
        </div>
        <dl className={styles.stats}>
          {stats.map((stat) => <div key={stat.label} title={stat.title}><dt>{stat.label}</dt><dd>{stat.value}</dd></div>)}
        </dl>
      </div>
    </header>
    {view.included === 0 ? <p className={styles.notice}>{t('key_quota.pool_no_history')}</p> : <>
      <div className={styles.chart} role="img" aria-label={`${PROVIDER_NAMES[view.provider] ?? view.provider} · ${t(`key_quota.pool_mode_${mode}`)}`}>
        <Line data={chart.data} options={chart.options} plugins={POOL_PLUGINS} />
      </div>
      <div className={styles.legend}>
        <span><i className={styles.legendRecorded} />{t('key_quota.pool_recorded')}</span>
        <span><i className={styles.legendProjected} />{t('key_quota.pool_projected')}</span>
      </div>
    </>}
  </article>;
}

export interface PoolMarkers {
  now: { x: number; text: string } | null;
  labels: { x: number; y: number; text: string }[];
  empty: { x: number; text: string } | null;
  text: string;
  strong: string;
  line: string;
}
type PoolChart = { data: ChartData<'line', { x: number; y: number | null }[]>; options: ChartOptions<'line'>; markers: PoolMarkers };

// react-chartjs-2 registers plugins only when a chart is created, so the plugin
// is constant and receives the current markers as its (updated) plugin options.
const POOL_PLUGINS: Plugin<'line'>[] = [{
    id: 'quotaPoolMarkers',
    afterDatasetsDraw(chart, _args, options) {
      const markers = options as unknown as PoolMarkers;
      if (!markers?.labels) return;
      const { ctx, chartArea: area, scales: { x, y } } = chart;
      if (!x || !y) return;
      ctx.save();
      ctx.font = `600 11px ${ChartJS.defaults.font.family ?? 'sans-serif'}`;
      ctx.textAlign = 'center';
      if (markers.now) {
        const px = x.getPixelForValue(markers.now.x);
        ctx.strokeStyle = markers.line;
        ctx.lineWidth = 1;
        ctx.beginPath(); ctx.moveTo(px, area.top); ctx.lineTo(px, area.bottom); ctx.stroke();
        ctx.fillStyle = markers.text;
        ctx.fillText(markers.now.text, px, area.top - 6);
      }
      let lastLabel = -Infinity;
      ctx.fillStyle = markers.text;
      for (const label of markers.labels) {
        const px = x.getPixelForValue(label.x);
        if (px - lastLabel < 34) continue;
        lastLabel = px;
        ctx.fillText(label.text, px, Math.max(area.top + 10, y.getPixelForValue(label.y) - 8));
      }
      if (markers.empty) {
        const px = x.getPixelForValue(markers.empty.x);
        const py = y.getPixelForValue(0);
        ctx.strokeStyle = markers.strong;
        ctx.lineWidth = 2;
        ctx.beginPath(); ctx.arc(px, py, 5, 0, Math.PI * 2); ctx.stroke();
        ctx.fillStyle = markers.strong;
        ctx.textAlign = px > area.right - 70 ? 'right' : px < area.left + 70 ? 'left' : 'center';
        ctx.fillText(markers.empty.text, px, py - 12);
      }
      ctx.restore();
    },
}];

export function buildPoolChart(view: PoolView, mode: PoolMode, now: number, range: { start: number; end: number; ticks: number[] }, window: PoolWindow, isDark: boolean, t: (key: string, options?: Record<string, unknown>) => string, locale?: string): PoolChart {
  const theme = getUsageChartTheme(isDark);
  const color = PROVIDER_COLORS[view.provider] ?? '#8b8680';
  const remaining = mode === 'remaining';
  const recorded = remaining ? view.recorded : view.recordedDrain;
  const projected = (remaining ? view.projection.remaining : view.projection.drain).filter((point) => point.x <= range.end + hour);
  const assumed = new Set(recorded.filter((point) => point.assumed).map((point) => point.x));
  const peak = Math.max(1, ...recorded.map((point) => point.y ?? 0), ...projected.map((point) => point.y ?? 0));
  const time = (value: number) => new Date(value).toLocaleString(locale, { weekday: 'short', month: 'short', day: 'numeric', hour: 'numeric', minute: '2-digit' });
  const format = (value: number) => remaining ? `${Math.round(value).toLocaleString(locale)}%` : `${value.toLocaleString(locale, { maximumFractionDigits: 1 })}%/h`;
  const markers: PoolMarkers = {
    now: now >= range.start && now <= range.end ? { x: now, text: t('key_quota.now') } : null,
    labels: remaining ? [...view.recordedRefills, ...view.projection.refills]
      .filter((refill) => refill.x >= range.start && refill.x <= range.end && refill.delta >= 1)
      .map((refill) => ({
        x: refill.x,
        y: [...view.recorded, ...view.projection.remaining].filter((point) => point.x === refill.x).reduce((max, point) => Math.max(max, point.y ?? 0), 0),
        text: `+${Math.round(refill.delta)}%`,
      })) : [],
    empty: remaining && view.projection.poolEmpty != null && view.projection.poolEmpty >= range.start && view.projection.poolEmpty <= range.end
      ? { x: view.projection.poolEmpty, text: t('key_quota.pool_empty_marker', { time: new Date(view.projection.poolEmpty).toLocaleString(locale, { weekday: 'short', hour: 'numeric', minute: '2-digit' }) }) }
      : null,
    text: theme.textSecondary,
    strong: theme.textPrimary,
    line: theme.averageLine,
  };
  return {
    data: {
      datasets: [
        {
          label: t('key_quota.pool_recorded'),
          data: recorded.map(({ x, y }) => ({ x, y })),
          borderColor: color,
          backgroundColor: `${color}33`,
          fill: 'origin',
          // Default stepping holds each value until the next observation.
          stepped: remaining ? true : false,
          tension: 0,
          pointRadius: 0,
          pointHitRadius: 6,
          borderWidth: 2,
          spanGaps: false,
        },
        {
          label: t('key_quota.pool_projected'),
          data: projected.map(({ x, y }) => ({ x, y })),
          borderColor: color,
          backgroundColor: `${color}14`,
          borderDash: [6, 5],
          fill: 'origin',
          tension: 0,
          pointRadius: 0,
          pointHitRadius: 6,
          borderWidth: 2,
        },
      ],
    },
    options: {
      responsive: true,
      maintainAspectRatio: false,
      parsing: false,
      normalized: true,
      layout: { padding: { top: 22, right: 8 } },
      interaction: { mode: 'nearest', axis: 'x', intersect: false },
      plugins: {
        legend: { display: false },
        tooltip: {
          ...buildUsageChartTooltipStyle(theme),
          filter: (item) => (item.raw as { y: number | null }).y != null,
          callbacks: {
            title: (items) => items.length ? time((items[0].raw as { x: number }).x) : '',
            label: (item) => {
              const raw = item.raw as { x: number; y: number };
              const kind = item.datasetIndex === 0 ? t('key_quota.pool_recorded') : t('key_quota.pool_projected');
              const suffix = item.datasetIndex === 0 && assumed.has(raw.x) ? ` · ${t('key_quota.pool_assumed_full')}` : '';
              return `${format(raw.y)}${remaining ? ` ${t('key_quota.remaining')}` : ''} · ${kind}${suffix}`;
            },
          },
        },
        // Plain data only: Chart.js resolves plugin options and would call functions.
        ...{ quotaPoolMarkers: markers },
      } as NonNullable<ChartOptions<'line'>['plugins']>,
      scales: {
        x: {
          type: 'linear',
          min: range.start,
          max: range.end,
          grid: { color: theme.grid },
          border: { color: theme.axis },
          afterBuildTicks: (scale) => { scale.ticks = range.ticks.map((value) => ({ value })); },
          ticks: {
            color: theme.textSecondary,
            maxRotation: 0,
            autoSkip: true,
            callback: (value) => window === 'weekly'
              ? new Date(Number(value)).toLocaleDateString(locale, { weekday: 'short', day: 'numeric' })
              : new Date(Number(value)).toLocaleTimeString(locale, { hour: 'numeric', minute: '2-digit' }),
          },
        },
        y: {
          type: 'linear',
          min: 0,
          max: remaining ? Math.max(100, view.capacity) : Math.ceil(peak * 1.15),
          grid: { color: theme.grid },
          border: { display: false },
          afterBuildTicks: remaining ? (scale) => { scale.ticks = [0, view.capacity / 2, view.capacity].map((value) => ({ value })); } : undefined,
          ticks: { color: theme.textSecondary, callback: (value) => format(Number(value)) },
        },
      },
    },
    markers,
  };
}
