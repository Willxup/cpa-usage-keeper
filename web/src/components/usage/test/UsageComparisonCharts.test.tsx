// @vitest-environment happy-dom
import { act, type CanvasHTMLAttributes } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import type { ChartData, ChartOptions, Point } from 'chart.js';
import i18n from '@/i18n';
import type { UsageComparisonItem, UsageOverviewComparisons } from '@/lib/types';
import { UsageComparisonCharts } from '../UsageComparisonCharts';
import { buildComparisonView, formatComparisonBucket } from '../usageComparisonData';
import styles from '../UsageComparisonCharts.module.scss';

const chart = vi.hoisted(() => ({} as { data: ChartData<'line', Point[]>; options: ChartOptions<'line'> }));
vi.mock('react-chartjs-2', () => ({
  Line: (props: typeof chart & CanvasHTMLAttributes<HTMLCanvasElement>) => {
    chart.data = props.data;
    chart.options = props.options;
    return <canvas tabIndex={props.tabIndex} aria-describedby={props['aria-describedby']}
      onFocus={props.onFocus} onBlur={props.onBlur} onKeyDown={props.onKeyDown} />;
  },
}));

let container: HTMLDivElement;
let root: Root;
const item = (key: string, overrides: Partial<UsageComparisonItem> = {}): UsageComparisonItem => ({
  key, label: key, requests: 10, failures: 0, input_tokens: 80, output_tokens: 20,
  cache_read_tokens: 40, cache_creation_tokens: 0, reasoning_tokens: 5,
  total_tokens: 100, cost: 1, token_series: [60, 0, 40], ...overrides,
});
const comparisons = (models = [item('route/gpt-6')]): UsageOverviewComparisons => ({
  buckets: ['2026-09-18', '2026-09-19', '2026-09-22'], granularity: 'daily', timezone: 'Asia/Shanghai',
  models, api_keys: [item('gpt-team')],
  credentials: [item('claude-user', { source_type: 'meta' }), item('gpt-unknown', { source_type: 'custom' })],
  ai_providers: [item('gemini-custom', { source_type: 'codex' }), item('openai-legacy')],
});

beforeEach(async () => {
  globalThis.IS_REACT_ACT_ENVIRONMENT = true;
  await i18n.changeLanguage('en');
  container = document.createElement('div');
  document.body.appendChild(container);
  root = createRoot(container);
});
afterEach(async () => {
  await act(async () => root.unmount());
  container.remove();
});

const render = async (data: UsageOverviewComparisons, keyViewer = false, loading = false) =>
  act(async () => root.render(<UsageComparisonCharts comparisons={data} loading={loading} keyViewer={keyViewer} />));
const click = async (selector: string) => act(async () => container.querySelector<HTMLElement>(selector)!.click());
const rows = () => Array.from(container.querySelectorAll('tbody tr'));
const brands = () => rows().map(row => row.querySelector<HTMLElement>('[data-provider-brand-icon]')?.dataset.providerBrandIcon);
const points = () => chart.data.datasets.map(series => series.data.map(point => point.y));
const reading = () => document.querySelector<HTMLElement>('[role="tooltip"]');
const keyDown = async (key: string) => {
  const event = new KeyboardEvent('keydown', { key, bubbles: true, cancelable: true });
  await act(async () => { document.activeElement!.dispatchEvent(event); });
  return event;
};

it('uses one stacked chart, ranks model brands and keeps unknown models and Others neutral', async () => {
  const models = ['route/gpt-6', 'claude-opus', 'custom', 'gemini-pro', 'deepseek-v4', 'gpt-older']
    .map((key, i) => item(key, { total_tokens: 100 - i }));
  await render(comparisons(models));
  expect(container.querySelectorAll('canvas')).toHaveLength(1);
  expect(container.querySelectorAll('[data-dimension]')).toHaveLength(4);
  expect(chart.options.scales?.y?.stacked).toBe(true);
  expect(chart.data.datasets[0]).toMatchObject({ fill: 'origin', borderWidth: 1.5, cubicInterpolationMode: 'monotone' });
  expect(chart.data.datasets[1].fill).toBe('-1');
  expect(chart.data.datasets.map(series => series.label)).toEqual([...models.slice(0, 5).map(model => model.label), 'Others']);
  expect(brands()).toEqual(['openai', 'claude', undefined, 'gemini', 'deepseek', undefined]);
  expect(rows()[2].querySelector('button svg')).not.toBeNull();
  expect(rows()[5].querySelector('button svg')).not.toBeNull();
});

it('uses source types and credential overrides for identity brands, keeping API keys and unknown sources neutral', async () => {
  await render(comparisons());
  for (const [dimension, label, expected] of [
    ['api_keys', 'gpt-team', [undefined]],
    ['credentials', 'claude-user', ['muse', undefined]],
    ['ai_providers', 'gemini-custom', ['codex', undefined]],
  ] as const) {
    await click(`[data-dimension="${dimension}"]`);
    expect(chart.data.datasets[0].label).toBe(label);
    expect(container.querySelector('[data-dimension][aria-pressed="true"]')?.getAttribute('data-dimension')).toBe(dimension);
    expect(brands()).toEqual(expected);
    expect(rows().at(-1)!.querySelector('button svg')).not.toBeNull();
  }
});

it('shows Meta sources as Muse for credentials and as Meta for AI providers', async () => {
  const data = comparisons();
  await render({ ...data, ai_providers: [item('meta-relay', { source_type: 'meta' })] });
  await click('[data-dimension="credentials"]');
  expect(brands()[0]).toBe('muse');
  await click('[data-dimension="ai_providers"]');
  expect(brands()).toEqual(['meta']);
});

it('restricts Key Viewer even if the response has other dimensions and the previous selection was privileged', async () => {
  const data = comparisons();
  await render(data);
  await click('[data-dimension="credentials"]');
  expect(container.textContent).toContain('claude-user');
  await render(data, true);
  expect(Array.from(container.querySelectorAll<HTMLElement>('[data-dimension]'), el => el.dataset.dimension))
    .toEqual(['models', 'api_keys']);
  expect(chart.data.datasets.map(series => series.label)).toEqual(['route/gpt-6']);
  expect(container.textContent).not.toContain('claude-user');
  await click('[data-dimension="api_keys"]');
  expect(chart.data.datasets.map(series => series.label)).toEqual(['gpt-team']);
});

it.each([
  { costs: [2, null], expected: null },
  { costs: [null, 3], expected: null },
  { costs: [2, 3], expected: 5 },
])('aggregates Others buckets, counts and costs $costs without losing tokens', ({ costs, expected }) => {
  const items = Array.from({ length: 7 }, (_, i) =>
    item('m' + i, { total_tokens: 100 - i, token_series: [60 - i, 0, 40], failures: i, cost: i < 5 ? 1 : costs[i - 5] }));
  const view = buildComparisonView(items.reverse(), 'Others');
  expect(view.rows).toHaveLength(6);
  expect(view.rows[5]).toMatchObject({ other: true, total_tokens: 189, token_series: [109, 0, 80], requests: 20, failures: 11, cost: expected });
  expect(view.rows.reduce((sum, row) => sum + row.share!, 0)).toBeCloseTo(100);
  for (let i = 0; i < 3; i++) {
    expect(view.rows.reduce((sum, row) => sum + row.token_series![i], 0)).toBe(items.reduce((sum, row) => sum + row.token_series![i], 0));
  }
});

it('scales token bars by the largest row so Others can outgrow the leader', async () => {
  // 第六名以后合并成「其他」：95 + 94 + 93 = 282，超过第一名的 100。
  await render(comparisons(Array.from({ length: 8 }, (_, i) => item('m' + i, { total_tokens: 100 - i }))));
  const widths = rows().map(row => parseFloat(row.querySelector<HTMLElement>(`.${styles.track} i`)!.style.width));
  expect(widths[5]).toBe(100);
  expect(widths[0]).toBeCloseTo(100 / 282 * 100);
});

it('renders interval metrics, flags only success below 97% and distinguishes missing cost from zero', async () => {
  await render(comparisons([
    item('a', { requests: 100, failures: 4, cost: null }),
    item('b', { requests: 100, failures: 3, cost: 0 }),
  ]));
  expect(Array.from(container.querySelectorAll('th'), cell => cell.textContent))
    .toEqual(['Models', 'Tokens', 'Share', 'Requests', 'Success Rate', 'Cost']);
  expect(Array.from(rows()[0].cells, cell => cell.textContent)).toEqual(['a', '100', '50.0%', '100', '96.0%', '—']);
  expect(rows()[0].cells[4].hasAttribute('data-low')).toBe(true);
  expect(rows()[1].cells[4].textContent).toBe('97.0%');
  expect(rows()[1].cells[4].hasAttribute('data-low')).toBe(false);
  expect(rows()[1].cells[5].textContent).toBe('$0.0000');
});

it('keeps requests and success rates in the table when every request failed without tokens', async () => {
  const failed = (key: string, requests: number) => item(key, { requests, failures: requests, total_tokens: 0, cost: 0, token_series: [0, 0, 0] });
  await render(comparisons([failed('a', 50), failed('b', 3)]));
  expect(container.querySelector('canvas')).toBeNull();
  expect(container.textContent).toContain('No usage for this metric');
  expect(rows().map(row => Array.from(row.querySelectorAll('td'), cell => cell.textContent))).toEqual([
    ['a', '0', '—', '50', '0.0%', '$0.0000'],
    ['b', '0', '—', '3', '0.0%', '$0.0000'],
  ]);
  expect(rows().map(row => row.querySelector<HTMLElement>(`.${styles.track} i`)!.style.width)).toEqual(['0%', '0%']);
});

it('normalizes per visible bucket and keeps the last series visible without changing interval totals', async () => {
  await render(comparisons([item('a'), item('b', { total_tokens: 80, token_series: [20, 0, 60] })]));
  const interval = container.querySelector('tbody')!.textContent;
  expect(points()).toEqual([[60, null, 40], [20, null, 60]]);
  expect(container.textContent).toContain('Sep 22 · Peak 100');
  await click('[aria-label="Show 100% share"]');
  expect(chart.options.scales?.y?.max).toBe(100);
  expect(points()).toEqual([[75, null, 40], [25, null, 60]]);
  expect(container.textContent).not.toContain('Peak');
  await act(async () => container.querySelector('canvas')!.focus());
  expect(reading()?.textContent).toContain('a40.0%b60.0%');
  expect(reading()?.textContent).toContain('Total Tokens100');
  await click('tbody tr:last-child td:last-child');
  expect(chart.data.datasets[1].hidden).toBe(true);
  expect(points()[0]).toEqual([100, null, 100]);
  expect(reading()?.textContent).not.toContain('b60.0%');
  await click('tbody tr:first-child button');
  expect(chart.data.datasets.map(series => series.hidden)).toEqual([false, true]);
  expect(container.querySelector('tbody')!.textContent).toBe(interval);
  expect(container.querySelector(`.${styles.total}`)?.textContent).toContain('180');
  await click('[aria-label="Show stacked usage"]');
  expect(container.textContent).toContain('Sep 18 · Peak 60');
  await click('tbody tr:last-child button');
  expect(chart.data.datasets[1].hidden).toBe(false);
  await click('tbody tr:first-child button');
  await click('[data-dimension="api_keys"]');
  await click('[data-dimension="models"]');
  expect(chart.data.datasets.map(series => series.hidden)).toEqual([false, false]);
});

it('breaks idle buckets with null, marks isolated active hours with dots, and shows dashes in percent tooltips only on idle hours', async () => {
  const buckets = [
    '2026-11-24T16:00:00Z', // 00:00 active (a=60, b=0) -> contiguous with 01:00
    '2026-11-24T17:00:00Z', // 01:00 active (a=40, b=20)
    '2026-11-24T18:00:00Z', // 02:00 idle (0, 0)
    '2026-11-24T19:00:00Z', // 03:00 isolated active (a=30, b=70)
    '2026-11-24T20:00:00Z', // 04:00 idle (0, 0)
  ];
  await render({
    ...comparisons([
      item('a', { total_tokens: 130, token_series: [60, 40, 0, 30, 0] }),
      item('b', { total_tokens: 90, token_series: [0, 20, 0, 70, 0] }),
    ]),
    buckets,
    granularity: 'hourly',
  });

  // 活跃桶中 0 值的系列保持为 0（而非 null），真正空闲的桶发射 null 断开曲线。
  expect(points()).toEqual([
    [60, 40, null, 30, null],
    [0, 20, null, 70, null],
  ]);

  const radiusAt = (datasetIndex: number, dataIndex: number) => {
    const radius = chart.data.datasets[datasetIndex].pointRadius;
    if (typeof radius === 'function') {
      return radius({ dataIndex, datasetIndex } as never, {} as never);
    }
    return Array.isArray(radius) ? radius[dataIndex] : radius;
  };
  // 00:00 与 01:00 属于连续段，无孤立点圆标；03:00 为孤立活跃桶，给出可见圆标。
  expect(radiusAt(0, 0)).toBe(0);
  expect(radiusAt(0, 1)).toBe(0);
  expect(radiusAt(0, 2)).toBe(0);
  expect(radiusAt(0, 3)).toBeGreaterThan(0);
  expect(radiusAt(1, 3)).toBeGreaterThan(0);
  expect(radiusAt(0, 4)).toBe(0);

  // 隐藏 a 后，00:00 失去全部可见用量变成空闲桶（null），01:00 成为孤立活跃桶。
  await click('tbody tr:first-child button');
  expect(points()[1]).toEqual([null, 20, null, 70, null]);
  expect(radiusAt(1, 1)).toBeGreaterThan(0);
  expect(radiusAt(1, 3)).toBeGreaterThan(0);
  await click('tbody tr:first-child button');

  // 100% 占比模式下：空闲桶（04:00）读数显示 —；活跃桶（00:00）里无用量的 b 仍显示 0.0%。
  await click('[aria-label="Show 100% share"]');
  expect(points()).toEqual([
    [100, (40 / 60) * 100, null, 30, null],
    [0, (20 / 60) * 100, null, 70, null],
  ]);
  await act(async () => container.querySelector('canvas')!.focus());
  // 默认聚焦最后一桶（04:00 空闲桶）。
  expect(reading()?.textContent).toContain('a—b—');
  expect(reading()?.textContent).toContain('Total Tokens0');
  await keyDown('Home');
  // 00:00 活跃桶：a=100.0%, b=0.0%。
  expect(reading()?.textContent).toContain('a100.0%b0.0%');
  expect(reading()?.textContent).toContain('Total Tokens60');

  // 堆叠模式下空闲桶读数仍安全显示 0，不出现 NaN 或空字符串。
  await click('[aria-label="Show stacked usage"]');
  await act(async () => container.querySelector('canvas')!.focus());
  await keyDown('End');
  expect(reading()?.textContent).toContain('a0b0');
  expect(reading()?.textContent).toContain('Total Tokens0');
});

it('aligns sparse hours and their peak with the project clock, and Escape consumes only an open reading', async () => {
  const buckets = ['2026-09-18T15:00:00Z', '2026-09-18T16:00:00Z', '2026-09-18T19:00:00Z'];
  await render({ ...comparisons([item('a', { token_series: [10, 70, 20] })]), buckets, granularity: 'hourly' });
  expect(chart.options.scales?.x?.type).toBe('linear');
  expect(chart.data.datasets[0].data.map(point => point.x)).toEqual(buckets.map(Date.parse));
  const peak = container.querySelector<HTMLElement>(`.${styles.peak}`)!;
  expect(peak.textContent).toBe('9/19 00:00 · Peak 70');
  expect(peak.style.getPropertyValue('--x')).toBe('25%');
  const canvas = container.querySelector('canvas')!;
  await act(async () => canvas.focus());
  expect(canvas.getAttribute('aria-describedby')).toBe(reading()?.id);
  expect(reading()?.textContent).toContain('Sep 19, 2026, 03:00');
  await keyDown('ArrowLeft');
  expect(reading()?.textContent).toContain('Sep 19, 2026, 00:00a70');
  await keyDown('Home');
  expect(reading()?.textContent).toContain('Sep 18, 2026, 23:00a10');
  await keyDown('ArrowRight');
  expect(reading()?.textContent).toContain('a70');
  await keyDown('End');
  expect(reading()?.textContent).toContain('a20');
  const parent = vi.fn();
  container.addEventListener('keydown', parent);
  expect((await keyDown('Escape')).defaultPrevented).toBe(true);
  expect(reading()).toBeNull();
  expect(document.activeElement).toBe(canvas);
  expect(canvas.hasAttribute('aria-describedby')).toBe(false);
  expect(parent).not.toHaveBeenCalled();
  expect((await keyDown('Escape')).defaultPrevented).toBe(false);
  expect(parent).toHaveBeenCalledOnce();
  expect(peak.isConnected).toBe(true);
});

it('dates both 10:00 ticks across a rolling day and keeps single-day hours short in the response timezone', async () => {
  const labels = () => {
    const tick = chart.options.scales!.x!.ticks!.callback as (value: number) => string;
    return chart.data.datasets[0].data.map(point => tick(point.x));
  };
  const buckets = ['2026-09-18T02:00:00Z', '2026-09-18T14:00:00Z', '2026-09-19T02:00:00Z'];
  await render({ ...comparisons(), granularity: 'hourly', buckets });
  expect(labels()).toEqual(['9/18 10:00', '9/18 22:00', '9/19 10:00']);
  expect(container.textContent).toContain('9/18 10:00 · Peak 60');
  await render({ ...comparisons(), granularity: 'hourly',
    buckets: ['2026-09-18T17:00:00Z', '2026-09-18T18:00:00Z', '2026-09-19T02:00:00Z'] });
  expect(labels()).toEqual(['01:00', '02:00', '10:00']);
  expect(container.querySelector(`.${styles.peak}`)!.textContent).toBe('01:00 · Peak 60');
});

it.each([
  { isDark: false, colors: ['#3b82f6', '#14b8a6'], opacity: 16 },
  { isDark: true, colors: ['#60a5fa', '#2dd4bf'], opacity: 24 },
])('matches dots to lines and dims only the other line and fill on hover (dark: $isDark)', async ({ isDark, colors, opacity }) => {
  const data = comparisons([item('a'), item('b')]);
  await act(async () => root.render(<UsageComparisonCharts comparisons={data} loading={false} isDark={isDark} />));
  const original = colors.map(color => ({
    borderColor: color, backgroundColor: `color-mix(in srgb, ${color} ${opacity}%, transparent)`,
  }));
  expect(chart.data.datasets).toMatchObject(original);
  const dots = container.querySelectorAll(`tbody .${styles.dot}`);
  expect(Array.from(dots, dot => dot.closest('tr')!.style.getPropertyValue('--series'))).toEqual(colors);
  await act(async () => container.querySelector('canvas')!.focus());
  expect(Array.from(reading()!.querySelectorAll<HTMLElement>(`.${styles.dot}`), dot => dot.style.backgroundColor)).toEqual(colors);
  await act(async () => { rows()[1].dispatchEvent(new MouseEvent('mouseover', { bubbles: true })); });
  expect(chart.data.datasets).toMatchObject([{
    borderColor: `color-mix(in srgb, ${colors[0]} 25%, transparent)`,
    backgroundColor: `color-mix(in srgb, ${colors[0]} 5%, transparent)`,
  }, original[1]]);
  await act(async () => { rows()[1].dispatchEvent(new MouseEvent('mouseout', { bubbles: true })); });
  expect(chart.data.datasets).toMatchObject(original);
});

it('keeps same-label identities separate across refreshes and recovers if only hidden keys remain', async () => {
  const a = item('a', { label: 'Same' }), b = item('b', { label: 'Same' });
  await render(comparisons([a, b]));
  await click('tbody tr:first-child button');
  await render(comparisons([a, { ...b, total_tokens: 300 }]), false, true);
  expect(container.querySelector('section')?.getAttribute('aria-busy')).toBe('true');
  expect(rows().map(row => row.querySelector('button')!.getAttribute('aria-pressed'))).toEqual(['true', 'false']);
  expect(chart.data.datasets.map(series => series.hidden)).toEqual([false, true]);
  await render(comparisons([a]));
  expect(chart.data.datasets[0].hidden).toBe(false);
  await click('tbody button');
  expect(chart.data.datasets[0].hidden).toBe(false);
});

it('tracks an open reading by date while polling and discards it when the date leaves the window', async () => {
  const data = comparisons();
  await render(data);
  await act(async () => container.querySelector('canvas')!.focus());
  expect(reading()?.textContent).toContain('Sep 22, 2026');
  await render({ ...data, buckets: ['2026-09-19', '2026-09-22', '2026-09-23'] }, false, true);
  expect(reading()?.textContent).toContain('Sep 22, 2026');
  expect(reading()?.textContent).toContain('Total Tokens0');
  await render({ ...data, buckets: ['2026-09-23', '2026-09-24', '2026-09-25'] });
  expect(reading()).toBeNull();
  await render(data);
  expect(reading()).toBeNull();
});

it('renders initial loading, empty data and a single centered point', async () => {
  await act(async () => root.render(<UsageComparisonCharts loading />));
  expect(container.querySelector('[role="status"]')?.getAttribute('aria-label')).toBe('Loading...');
  // 请求失败后没有数据也不再加载，不能说成没有用量或总量为 0。
  await act(async () => root.render(<UsageComparisonCharts loading={false} failed />));
  expect(container.querySelector('[data-load-failure]')?.textContent).toBe('Unable to load the usage distribution.');
  expect(container.textContent).not.toContain('— Tokens');
  expect(container.textContent).not.toContain('0 Tokens');
  expect(container.querySelector('[data-load-failure] button')).toBeNull();
  expect(container.textContent).not.toContain('No usage');
  await render(comparisons([]));
  expect(container.textContent).toContain('No usage for this metric');
  expect(container.querySelector('canvas')).toBeNull();
  await render({
    ...comparisons([
      item('one', { token_series: [100] }),
      item('zero', { total_tokens: 0, token_series: [0] }),
    ]),
    buckets: ['2026-09-18'],
  });
  expect(chart.data.datasets[0].pointRadius).toEqual([4]);
  expect(chart.data.datasets[1].pointRadius).toEqual([0]);
  expect(chart.data.datasets[0].pointBackgroundColor).toBe(chart.data.datasets[0].borderColor);
  expect(container.querySelector<HTMLElement>(`.${styles.peak}`)!.style.getPropertyValue('--x')).toBe('50%');
});

it('keeps day-only labels and the server clock for Local and invalid timezones', async () => {
  expect(formatComparisonBucket('2026-09-18', 'daily', 'America/Los_Angeles', 'en')).toBe('Sep 18');
  expect(formatComparisonBucket('2026-09-18T08:00:00+08:00', 'hourly', 'Local', 'en')).toBe('08:00');
  expect(formatComparisonBucket('2026-09-18T08:00:00+08:00', 'hourly', 'invalid', 'en')).toBe('08:00');
  await render({ ...comparisons(), granularity: 'hourly', timezone: 'Local',
    buckets: ['2026-09-18T23:00:00+08:00', '2026-09-19T00:00:00+08:00', '2026-09-19T01:00:00+08:00'] });
  expect(container.querySelector(`.${styles.peak}`)!.textContent).toBe('09/18 23:00 · Peak 60');
});
