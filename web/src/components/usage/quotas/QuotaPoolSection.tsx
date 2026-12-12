import { useEffect, useMemo, useRef, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { Chart as ChartJS, type ChartData, type ChartDataset, type ChartOptions, type Plugin } from 'chart.js';
import '@/lib/chartjs';
import { Line } from '../charts/UsageChart';
import { ProviderBrandIcon } from '@/components/ProviderBrandIcon';
import { IconChevronLeft, IconChevronRight } from '@/components/ui/icons';
import { QuestionMarkHelp } from '@/components/ui/QuestionMarkHelp';
import { useThemeStore } from '@/stores';
import { getUsageChartTheme } from '@/utils/usage/chartConfig';
import {
  POOL_BURN_HOURS, POOL_DEFAULT_BURN_HOURS, POOL_OFFSET_LIMITS, POOL_PROVIDERS, POOL_USAGE_MULTIPLIERS, formatPoolDuration, poolAccountBurn, poolAccountSteps,
  poolClipSteps, poolHorizon, poolRange, poolRecordedDrain, poolRecordedSeries, poolRefills, poolValueAt, projectPool,
  type PoolCycle, type PoolProjection, type PoolRefill, type PoolSample, type PoolStep, type PoolWindow,
} from './quotaPool';
import { POOL_OUTSIDE, POOL_PENDING, POOL_UNATTRIBUTED, mergePoolAllocations, poolAllocationDrain, poolAllocationTotals, poolAttribute, poolKeyBands, poolWindowUsed, type PoolKeyUsage } from './quotaPoolKeys';
import { useQuotaPoolHistory, useQuotaPoolKeyUsage, type PoolAccountHistory, type PoolKeyUsageState } from './useQuotaPoolHistory';
import { useQuotaClock } from './useQuotaClock';
import styles from './QuotaPoolSection.module.scss';

const hour = 3_600_000;
type PoolMode = 'remaining' | 'drain';
type Range = { start: number; end: number; ticks: number[] };
type Translate = (key: string, options?: Record<string, unknown>) => string;
const PROVIDER_NAMES: Record<string, string> = { claude: 'Claude', codex: 'Codex' };
const PROVIDER_COLORS: Record<string, string> = { claude: '#d97757', codex: '#7c8cf5' };
const KEY_COLORS = ['#5b8def', '#e0a03a', '#3fb39b', '#c26fd6', '#e0607e', '#8ab34a', '#4bb0d8', '#d98a4f'];
const OUTSIDE_COLOR = '#8b8680';
const PENDING_COLOR = '#b9b4ad';
const UNATTRIBUTED_COLOR = '#6f6a64';

export interface PoolView {
  provider: string;
  total: number;
  labels: Map<string, string>;
  included: number;
  includedAccounts: { id: string; cycles: PoolCycle[]; steps: PoolStep[] }[];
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
    includedAccounts: included.map((account) => ({ id: account.id, cycles: account.cycles ?? [], steps: account.steps })),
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

export interface PoolKeyView {
  /** Keys ordered by use in the current window, then outside/pending. */
  keys: { id: string; label: string; color: string; total: number }[];
  drain: { xs: number[]; series: Map<string, number[]> };
  bands: ReturnType<typeof poolKeyBands>;
  tokenWeighted: number;
  /** Quota used in the current windows (points), and the part before Keeper's first reading. */
  used: number;
  unattributed: number;
  /** Start of the current window when the pool has one account. */
  since: number | null;
}

export function buildPoolKeyView(view: PoolView, usage: PoolKeyUsage, now: number, range: { start: number; end: number }, burnHours: number, t: Translate): PoolKeyView {
  const accounts = view.includedAccounts.map((account) => ({ ...account, ...poolAttribute(account.steps, usage.byAccount.get(account.id) ?? [], usage.usageThrough) }));
  const allocation = mergePoolAllocations(accounts.map((account) => account.allocation));
  // Current windows only: totals restart at each reset, so they never exceed capacity.
  const current = new Map<string, number>();
  let used = 0;
  let unattributed = 0;
  const windows = accounts.map((account) => poolWindowUsed(account.cycles, account.drops, now));
  accounts.forEach((account, index) => {
    const value = poolValueAt(account.steps, now) ?? 100;
    let attributed = 0;
    for (const [key, points] of windows[index].used) { current.set(key, (current.get(key) ?? 0) + points); attributed += points; }
    used += 100 - value;
    unattributed += Math.max(0, 100 - value - attributed);
  });
  const visible = poolAllocationTotals(allocation, range.start - burnHours * hour, Math.min(now, range.end) + hour);
  const special = new Set([POOL_OUTSIDE, POOL_PENDING]);
  const ids = [...new Set([...current.keys(), ...visible.keys()])].filter((id) => !special.has(id))
    .sort((left, right) => (current.get(right) ?? 0) - (current.get(left) ?? 0) || (visible.get(right) ?? 0) - (visible.get(left) ?? 0) || left.localeCompare(right));
  const keys = ids.map((id, index) => ({ id, label: usage.labels.get(id) ?? id, color: KEY_COLORS[index % KEY_COLORS.length], total: current.get(id) ?? 0 }));
  if (current.has(POOL_OUTSIDE) || visible.has(POOL_OUTSIDE)) keys.push({ id: POOL_OUTSIDE, label: t('key_quota.pool_outside'), color: OUTSIDE_COLOR, total: current.get(POOL_OUTSIDE) ?? 0 });
  if (current.has(POOL_PENDING) || visible.has(POOL_PENDING)) keys.push({ id: POOL_PENDING, label: t('key_quota.pool_pending'), color: PENDING_COLOR, total: current.get(POOL_PENDING) ?? 0 });
  const to = Math.min(now, range.end);
  return {
    keys,
    drain: range.start < now ? poolAllocationDrain(allocation, keys.map((key) => key.id), range.start, to, burnHours * hour) : { xs: [], series: new Map() },
    bands: range.start < now ? poolKeyBands(accounts, keys.map((key) => key.id), range.start, to) : { xs: [], bands: new Map(), remaining: [] },
    tokenWeighted: accounts.reduce((sum, account) => sum + account.tokenWeighted, 0),
    used,
    unattributed,
    since: accounts.length === 1 ? windows[0].since : null,
  };
}

const percent = (value: number, locale?: string) => `${Math.round(value).toLocaleString(locale)}%`;
const share = (value: number, locale?: string) => value > 0 && value < 1 ? '<1%' : percent(value, locale);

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
  const [burnHours, setBurnHours] = useState<number>(POOL_DEFAULT_BURN_HOURS.weekly);
  const [multiplier, setMultiplier] = useState<number>(1);
  const [byKey, setByKey] = useState(false);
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
  const keyUsage = useQuotaPoolKeyUsage(state.accounts, byKey && visible && state.status === 'ready');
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
      {group(t('key_quota.window_mode'), ['weekly', 'short'] as const, window, (value) => { setWindow(value); setOffset(0); setBurnHours(POOL_DEFAULT_BURN_HOURS[value]); }, (value) => t(`key_quota.window_${value}`))}
      <span className={styles.controlLabel}>{t('key_quota.pool_burn_window')}</span>
      {group(t('key_quota.pool_burn_window'), POOL_BURN_HOURS, burnHours, setBurnHours, (value) => `${value}h`)}
      <span className={styles.controlLabel}>{t('key_quota.pool_future_usage')}</span>
      {group(t('key_quota.pool_future_usage'), POOL_USAGE_MULTIPLIERS, multiplier, setMultiplier, (value) => value === 1 ? t('key_quota.pool_same_as_now') : `${value}×`)}
      <div className={styles.group}>
        <button type="button" aria-pressed={byKey} onClick={() => setByKey((value) => !value)}>{t('key_quota.pool_by_key')}</button>
      </div>
    </div>
    {state.status === 'busy' && <p className={styles.notice} role="status">{t('key_quota.pool_costs_busy')}</p>}
    {state.status === 'error' && <p className={styles.notice} role="alert">{t('key_quota.pool_error')}</p>}
    {state.status === 'loading' && views.length === 0 && <p className={styles.notice}>{t('key_quota.pool_loading')}</p>}
    {state.status === 'ready' && views.length === 0 && <p className={styles.notice}>{t('key_quota.pool_empty')}</p>}
    {views.map((view) => <QuotaPoolCard key={view.provider} view={view} mode={mode} now={now} range={range} window={window} burnHours={burnHours} keyUsage={byKey ? keyUsage : null} />)}
  </section>;
}

function QuotaPoolCard({ view, mode, now, range, window, burnHours, keyUsage }: { view: PoolView; mode: PoolMode; now: number; range: Range; window: PoolWindow; burnHours: number; keyUsage: PoolKeyUsageState | null }) {
  const { t } = useTranslation();
  const { locale, when, date } = useFormatters();
  const isDark = useThemeStore((store) => store.resolvedTheme) === 'dark';
  const { projection } = view;
  const unknown = view.total - view.included;
  const relative = (at: number) => at <= now ? t('key_quota.now') : t('key_quota.pool_in', { duration: formatPoolDuration(at - now) });
  const usage = keyUsage?.status === 'ready' ? keyUsage.usage : null;
  const keyView = useMemo(() => usage && view.included > 0 ? buildPoolKeyView(view, usage, now, range, burnHours, t) : null, [view, usage, now, range, burnHours, t]);
  const chart = useMemo(() => buildPoolChart(view, mode, now, range, window, isDark, t, locale, keyView), [view, mode, now, range, window, isDark, t, locale, keyView]);
  const firstEmptyLabel = projection.firstEmpty ? view.labels.get(projection.firstEmpty.id) : undefined;
  // With one account, or when both coincide, First empty repeats Pool empty.
  const showFirstEmpty = view.included > 1 && !(projection.firstEmpty && projection.poolEmpty != null && Math.abs(projection.firstEmpty.at - projection.poolEmpty) < 60_000);
  const notBy = t('key_quota.pool_not_by', { date: date(view.horizon) });
  const stats: { label: string; value: string; title?: string }[] = view.included === 0 ? [] : [
    { label: t('key_quota.pool_empty_at'), value: projection.poolEmpty != null ? when(projection.poolEmpty, now) : notBy, title: projection.poolEmpty != null ? relative(projection.poolEmpty) : undefined },
    ...(showFirstEmpty ? [{ label: t('key_quota.pool_first_empty'), value: projection.firstEmpty ? `${firstEmptyLabel ? `${firstEmptyLabel} · ` : ''}${relative(projection.firstEmpty.at)}` : notBy, title: projection.firstEmpty ? when(projection.firstEmpty.at, now) : undefined }] : []),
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
      {keyUsage && <PoolKeyBreakdown state={keyUsage} keyView={keyView} now={now} />}
    </>}
  </article>;
}

function PoolKeyBreakdown({ state, keyView, now }: { state: PoolKeyUsageState; keyView: PoolKeyView | null; now: number }) {
  const { t } = useTranslation();
  const { locale, when } = useFormatters();
  if (state.status === 'busy') return <p className={styles.notice} role="status">{t('key_quota.pool_costs_busy')}</p>;
  if (state.status === 'error') return <p className={styles.notice} role="alert">{t('key_quota.pool_by_key_error')}</p>;
  if (!keyView) return <p className={styles.notice}>{t('key_quota.pool_by_key_loading')}</p>;
  const shown = [
    ...keyView.keys.filter((key) => key.total > 0),
    ...(keyView.unattributed >= 0.5 ? [{ id: POOL_UNATTRIBUTED, label: t('key_quota.pool_unattributed'), color: UNATTRIBUTED_COLOR, total: keyView.unattributed }] : []),
  ];
  const used = percent(keyView.used, locale);
  const title = keyView.since != null ? t('key_quota.pool_by_key_since', { time: when(keyView.since, now), used }) : t('key_quota.pool_by_key_current', { used });
  return <div className={styles.breakdown} data-pool-breakdown>
    <div className={styles.breakdownTitle}>
      <strong>{title}</strong>
      <QuestionMarkHelp label={t('key_quota.pool_by_key')} description={t('key_quota.pool_by_key_note')}>{t('key_quota.pool_by_key_note')}</QuestionMarkHelp>
    </div>
    {shown.length === 0 ? <span className={styles.breakdownEmpty}>{t('key_quota.pool_by_key_none')}</span> : <ul>
      {shown.map((key) => <li key={key.id} data-key-id={key.id} title={keyView.used > 0 ? t('key_quota.pool_share_of_used', { share: percent(key.total / keyView.used * 100, locale) }) : undefined}><i style={{ background: key.color }} />{key.label}<strong>{share(key.total, locale)}</strong></li>)}
    </ul>}
    {keyView.tokenWeighted > 0 && <span className={styles.breakdownNote}>{t('key_quota.pool_token_weighted')}</span>}
  </div>;
}

export interface PoolMarkers {
  now: { x: number; y: number | null; text: string } | null;
  labels: { x: number; y: number; text: string }[];
  empty: { x: number; text: string } | null;
  color: string;
  text: string;
  strong: string;
  line: string;
}

type PoolHover = { x: number; y: number | null; text: string };
const POOL_HOVER = new WeakMap<object, PoolHover>();

type Point = { x: number; y: number | null };
type PoolChart = { data: ChartData<'line', Point[]>; options: ChartOptions<'line'>; markers: PoolMarkers };

function roundedRect(ctx: CanvasRenderingContext2D, x: number, y: number, width: number, height: number, radius: number) {
  ctx.beginPath();
  ctx.moveTo(x + radius, y);
  ctx.arcTo(x + width, y, x + width, y + height, radius);
  ctx.arcTo(x + width, y + height, x, y + height, radius);
  ctx.arcTo(x, y + height, x, y, radius);
  ctx.arcTo(x, y, x + width, y, radius);
  ctx.closePath();
}

// Text on a small pill in the card background so labels stay readable over lines.
function pillText(ctx: CanvasRenderingContext2D, text: string, x: number, y: number, align: CanvasTextAlign, fill: string, background: string) {
  const width = ctx.measureText(text).width + 8;
  const left = align === 'center' ? x - width / 2 : align === 'right' ? x - width : x;
  ctx.fillStyle = background;
  roundedRect(ctx, left, y - 9, width, 16, 4);
  ctx.fill();
  ctx.fillStyle = fill;
  ctx.textAlign = 'center';
  ctx.fillText(text, left + width / 2, y + 3);
}

// react-chartjs-2 registers plugins only when a chart is created, so the plugin
// is constant: markers arrive as (updated) plugin options, hover via a WeakMap.
const POOL_PLUGINS: Plugin<'line'>[] = [{
  id: 'quotaPoolMarkers',
  afterEvent(chart, args) {
    if ((args.event.type === 'mouseout' || !args.inChartArea) && POOL_HOVER.delete(chart)) args.changed = true;
  },
  afterDatasetsDraw(chart, _args, options) {
    const markers = options as unknown as PoolMarkers;
    if (!markers?.labels) return;
    const { ctx, chartArea: area, scales: { x, y } } = chart;
    if (!x || !y) return;
    const background = getComputedStyle(chart.canvas).getPropertyValue('--bg-primary').trim() || '#1c1b1a';
    ctx.save();
    ctx.font = `600 11px ${ChartJS.defaults.font.family ?? 'sans-serif'}`;
    const nowX = markers.now ? x.getPixelForValue(markers.now.x) : null;
    if (markers.now && nowX != null) {
      ctx.strokeStyle = markers.line;
      ctx.lineWidth = 1;
      ctx.beginPath(); ctx.moveTo(nowX, area.top); ctx.lineTo(nowX, area.bottom); ctx.stroke();
      ctx.fillStyle = markers.text;
      ctx.textAlign = 'center';
      ctx.fillText(markers.now.text, nowX, area.top - 22);
      if (markers.now.y != null) {
        ctx.fillStyle = markers.color;
        ctx.strokeStyle = background;
        ctx.lineWidth = 2;
        ctx.beginPath(); ctx.arc(nowX, y.getPixelForValue(markers.now.y), 4.5, 0, Math.PI * 2); ctx.fill(); ctx.stroke();
      }
    }
    // Refill labels sit above each step; skip ones that would collide with
    // Now or a previous label.
    let lastLabel = -Infinity;
    for (const label of markers.labels) {
      let px = x.getPixelForValue(label.x);
      // Shift a label off the Now marker rather than dropping it.
      if (nowX != null && Math.abs(px - nowX) < 30) px = label.x >= (markers.now?.x ?? 0) ? nowX + 30 : nowX - 30;
      if (px - lastLabel < 40) continue;
      lastLabel = px;
      pillText(ctx, label.text, px, Math.max(area.top - 8, y.getPixelForValue(label.y) - 12), 'center', markers.text, background);
    }
    if (markers.empty) {
      const px = x.getPixelForValue(markers.empty.x);
      const py = y.getPixelForValue(0);
      ctx.strokeStyle = markers.strong;
      ctx.lineWidth = 2;
      ctx.beginPath(); ctx.arc(px, py, 5, 0, Math.PI * 2); ctx.stroke();
      // Place the label beside the marker, away from the descending line.
      const right = px < area.right - 140;
      pillText(ctx, markers.empty.text, right ? px + 10 : px - 10, py - 16, right ? 'left' : 'right', markers.strong, background);
    }
    const hover = POOL_HOVER.get(chart);
    if (hover && hover.x >= x.min && hover.x <= x.max) {
      const px = x.getPixelForValue(hover.x);
      ctx.strokeStyle = markers.line;
      ctx.lineWidth = 1;
      ctx.setLineDash([3, 3]);
      ctx.beginPath(); ctx.moveTo(px, area.top); ctx.lineTo(px, area.bottom); ctx.stroke();
      ctx.setLineDash([]);
      if (hover.y != null) {
        ctx.fillStyle = markers.color;
        ctx.strokeStyle = background;
        ctx.lineWidth = 2;
        ctx.beginPath(); ctx.arc(px, y.getPixelForValue(hover.y), 4.5, 0, Math.PI * 2); ctx.fill(); ctx.stroke();
      }
      ctx.font = `500 12px ${ChartJS.defaults.font.family ?? 'sans-serif'}`;
      const width = ctx.measureText(hover.text).width + 16;
      ctx.fillStyle = background;
      ctx.strokeStyle = markers.line;
      ctx.lineWidth = 1;
      roundedRect(ctx, area.right - width, area.top - 32, width, 22, 6);
      ctx.fill(); ctx.stroke();
      ctx.fillStyle = markers.strong;
      ctx.textAlign = 'right';
      ctx.fillText(hover.text, area.right - 8, area.top - 17);
    }
    ctx.restore();
  },
}];

function seriesAt(points: Point[], at: number, stepped: boolean): number | null {
  let previous: Point | null = null;
  for (const point of points) {
    if (point.x > at) {
      if (!stepped && previous?.y != null && point.y != null && point.x > previous.x) return previous.y + (point.y - previous.y) * (at - previous.x) / (point.x - previous.x);
      break;
    }
    previous = point;
  }
  return previous?.y ?? null;
}

export function buildPoolChart(view: PoolView, mode: PoolMode, now: number, range: Range, window: PoolWindow, isDark: boolean, t: Translate, locale?: string, keyView?: PoolKeyView | null): PoolChart {
  const theme = getUsageChartTheme(isDark);
  const color = PROVIDER_COLORS[view.provider] ?? '#8b8680';
  const remaining = mode === 'remaining';
  const stacked = !remaining && keyView != null;
  // Remaining + By API key: the used part of each window (between capacity and
  // the remaining line) is split into per-key bands that restart at resets.
  const banded = remaining && keyView != null && keyView.bands.xs.length > 1;
  const bandOrder = banded ? [...keyView.keys, { id: POOL_UNATTRIBUTED, label: t('key_quota.pool_unattributed'), color: UNATTRIBUTED_COLOR, total: keyView.unattributed }] : [];
  const bandLines: { key: (typeof bandOrder)[number]; points: Point[]; used: (number | null)[] }[] = [];
  if (banded) {
    let cumulative: (number | null)[] = keyView.bands.remaining.map((value) => value == null ? null : 0);
    for (const key of bandOrder) {
      const values = keyView.bands.bands.get(key.id) ?? [];
      cumulative = cumulative.map((sum, index) => sum == null ? null : sum + (values[index] ?? 0));
      bandLines.push({ key, used: values, points: keyView.bands.xs.map((x, index) => ({ x, y: cumulative[index] == null ? null : Math.max(0, view.capacity - cumulative[index]!) })) });
    }
  }
  const recorded: Point[] = (remaining ? view.recorded : view.recordedDrain).map(({ x, y }) => ({ x, y }));
  const projected: Point[] = (remaining ? view.projection.remaining : view.projection.drain).filter((point) => point.x <= range.end + hour).map(({ x, y }) => ({ x, y }));
  const assumed = new Set(view.recorded.filter((point) => point.assumed).map((point) => point.x));
  const keyPoints = stacked ? keyView.keys.map((key) => ({ key, points: keyView.drain.xs.map((x, index) => ({ x, y: keyView.drain.series.get(key.id)?.[index] ?? 0 })) })) : [];
  const stackTop = stacked ? keyView.drain.xs.map((_, index) => keyPoints.reduce((sum, item) => sum + (item.points[index].y ?? 0), 0)) : [];
  const peak = Math.max(1, ...recorded.map((point) => point.y ?? 0), ...projected.map((point) => point.y ?? 0), ...stackTop);
  const time = (value: number) => new Date(value).toLocaleString(locale, { weekday: 'short', month: 'short', day: 'numeric', hour: 'numeric', minute: '2-digit' });
  const format = (value: number) => remaining ? `${Math.round(value).toLocaleString(locale)}%` : `${value.toLocaleString(locale, { maximumFractionDigits: 1 })}%/h`;
  const nowValue = remaining ? view.current : seriesAt(recorded, now, true);
  const markers: PoolMarkers = {
    now: now >= range.start && now <= range.end ? { x: now, y: nowValue, text: t('key_quota.now') } : null,
    labels: remaining ? [...view.recordedRefills, ...view.projection.refills]
      .filter((refill) => refill.x >= range.start && refill.x <= range.end && refill.delta >= 1)
      .sort((left, right) => left.x - right.x)
      .map((refill) => ({
        x: refill.x,
        y: [...view.recorded, ...view.projection.remaining].filter((point) => point.x === refill.x).reduce((max, point) => Math.max(max, point.y ?? 0), 0),
        text: `+${Math.round(refill.delta)}%`,
      })) : [],
    empty: remaining && view.projection.poolEmpty != null && view.projection.poolEmpty >= range.start && view.projection.poolEmpty <= range.end
      ? { x: view.projection.poolEmpty, text: t('key_quota.pool_empty_marker', { time: new Date(view.projection.poolEmpty).toLocaleString(locale, { weekday: 'short', hour: 'numeric', minute: '2-digit' }) }) }
      : null,
    color,
    text: theme.textSecondary,
    strong: theme.textPrimary,
    line: theme.averageLine,
  };
  const hoverAt = (at: number): PoolHover => {
    if (banded && at <= now) {
      let index = -1;
      for (let candidate = 0; candidate < keyView.bands.xs.length && keyView.bands.xs[candidate] <= at; candidate++) index = candidate;
      const left = index < 0 ? null : keyView.bands.remaining[index];
      if (left != null) {
        const parts = bandLines.map(({ key, used }) => ({ key, value: used[index] ?? 0 })).filter((item) => item.value >= 0.5).sort((a, b) => b.value - a.value).slice(0, 3).map(({ key, value }) => `${key.label} ${format(value)}`);
        return { x: at, y: left, text: `${time(at)} · ${t('key_quota.pool_used', { used: format(view.capacity - left) })}${parts.length ? ` · ${parts.join(' · ')}` : ''}` };
      }
    }
    if (stacked && at <= now) {
      const index = keyView.drain.xs.findIndex((x) => x >= at);
      const values = keyPoints.map(({ key, points }) => ({ key, value: points[index < 0 ? points.length - 1 : index]?.y ?? 0 })).filter((item) => item.value >= 0.05).sort((left, right) => right.value - left.value);
      const parts = values.slice(0, 3).map(({ key, value }) => `${key.label} ${format(value)}`);
      return { x: at, y: null, text: `${time(at)} · ${parts.length ? parts.join(' · ') : format(0)}` };
    }
    const isRecorded = at <= now;
    const value = isRecorded ? seriesAt(recorded, at, remaining) : seriesAt(projected, at, false);
    const kind = isRecorded ? t('key_quota.pool_recorded') : t('key_quota.pool_projected');
    const suffix = isRecorded && remaining && assumed.has(view.recorded.filter((point) => point.x <= at).at(-1)?.x ?? NaN) ? ` · ${t('key_quota.pool_assumed_full')}` : '';
    return { x: at, y: value, text: `${time(at)} · ${value == null ? t('key_quota.unknown') : `${format(value)}${remaining ? ` ${t('key_quota.pool_left')}` : ''}`} · ${kind.toLocaleLowerCase(locale)}${suffix}` };
  };
  const lineDataset = (label: string, data: Point[], projectedLine: boolean): ChartDataset<'line', Point[]> => ({
    label,
    data,
    borderColor: color,
    backgroundColor: projectedLine ? `${color}14` : `${color}33`,
    borderDash: projectedLine ? [6, 5] : undefined,
    fill: stacked ? false : 'origin',
    // Default stepping holds each recorded value until the next observation.
    stepped: !projectedLine && remaining,
    tension: 0,
    pointRadius: 0,
    pointHitRadius: 0, pointHoverRadius: 0,
    borderWidth: 2,
    spanGaps: false,
    // Stacking keys by x would corrupt the projection's repeated boundary
    // points, so it uses its own unstacked axis with the same scale. Set the
    // axis every time: react-chartjs-2 merges into reused dataset objects.
    yAxisID: stacked && projectedLine ? 'projection' : 'y',
  });
  const datasets: ChartDataset<'line', Point[]>[] = stacked
    ? [
      ...keyPoints.map(({ key, points }, index) => ({
        label: `rate:${key.id}`,
        data: points,
        borderColor: `${key.color}b3`,
        backgroundColor: `${key.color}${key.id === POOL_PENDING ? '14' : '33'}`,
        fill: index === 0 ? 'origin' as const : '-1' as const,
        tension: 0,
        pointRadius: 0,
        pointHitRadius: 0, pointHoverRadius: 0,
        borderWidth: 1,
        stepped: false,
        stack: 'keys',
        yAxisID: 'y',
      })),
      lineDataset(t('key_quota.pool_projected'), projected, true),
    ]
    : [
      ...(banded ? [
        // Invisible capacity line that the first band fills down from.
        { label: 'band:capacity', data: keyView.bands.xs.map((x, index) => ({ x, y: keyView.bands.remaining[index] == null ? null : view.capacity })), borderWidth: 0, borderColor: 'transparent', backgroundColor: 'transparent', fill: false, stepped: true, tension: 0, pointRadius: 0, pointHitRadius: 0, pointHoverRadius: 0, spanGaps: false, stack: 'band', yAxisID: 'y' },
        ...bandLines.map(({ key, points }) => ({
          label: `band:${key.id}`,
          data: points,
          // Light tints with a thin edge in the key's color keep the recorded
          // line the focus; Unattributed and pending stay fainter and edgeless.
          borderWidth: key.id === POOL_PENDING || key.id === POOL_UNATTRIBUTED ? 0 : 1.25,
          borderColor: key.id === POOL_PENDING || key.id === POOL_UNATTRIBUTED ? 'transparent' : `${key.color}b3`,
          backgroundColor: `${key.color}${key.id === POOL_PENDING || key.id === POOL_UNATTRIBUTED ? '14' : '29'}`,
          fill: '-1' as const,
          stepped: true,
          tension: 0,
          pointRadius: 0,
          pointHitRadius: 0, pointHoverRadius: 0,
          spanGaps: false,
          stack: 'band',
          yAxisID: 'y',
        })),
      ] : []),
      lineDataset(t('key_quota.pool_recorded'), recorded, false),
      lineDataset(t('key_quota.pool_projected'), projected, true),
    ];
  return {
    data: { datasets },
    options: {
      responsive: true,
      maintainAspectRatio: false,
      parsing: false,
      normalized: true,
      layout: { padding: { top: 38, right: 8 } },
      interaction: { mode: 'nearest', axis: 'x', intersect: false },
      onHover: (event, _elements, chart) => {
        if (event.x == null) return;
        const at = chart.scales.x?.getValueForPixel(event.x);
        if (at == null || !Number.isFinite(at)) return;
        POOL_HOVER.set(chart, hoverAt(at));
        chart.draw();
      },
      plugins: {
        legend: { display: false },
        tooltip: { enabled: false },
        // Plain data only: Chart.js resolves plugin options and would call functions.
        ...{ quotaPoolMarkers: markers },
      } as NonNullable<ChartOptions<'line'>['plugins']>,
      scales: {
        projection: { type: 'linear', axis: 'y', display: false, min: 0, max: remaining ? Math.max(100, view.capacity) : Math.ceil(peak * 1.15), stacked: false },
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
            callback: (value) => {
              const at = new Date(Number(value));
              return window === 'weekly'
                ? `${at.toLocaleDateString(locale, { weekday: 'short' })} ${at.getDate()}`
                : at.toLocaleTimeString(locale, { hour: 'numeric', minute: '2-digit' });
            },
          },
        },
        y: {
          type: 'linear',
          min: 0,
          max: remaining ? Math.max(100, view.capacity) : Math.ceil(peak * 1.15),
          stacked,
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
