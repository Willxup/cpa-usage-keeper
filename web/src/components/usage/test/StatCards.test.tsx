// @vitest-environment happy-dom
import { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import i18n from '@/i18n';
import type { UsageOverviewResponse, UsageRangeRequest } from '@/lib/types';
import { StatCards } from '../StatCards';
import styles from '../StatCards.module.scss';
import { TestResizeObserver } from './virtualizationFixtures';

const receivedAt = Date.parse('2026-06-03T12:00:00+08:00');
const snapshot = {
  timezone: 'Asia/Shanghai',
  usage: { total_requests: 9, success_count: 8, failure_count: 1, total_tokens: 900 },
  summary: {
    rpm: .025, tpm: 6.475, total_cost: 1.234, cost_available: true,
    input_tokens: 220, cache_read_tokens: 22, cache_creation_tokens: 11, reasoning_tokens: 33,
  },
  series: {
    buckets: ['2026-06-02T16:00:00Z', '2026-06-03T00:00:00Z', '2026-06-03T03:00:00Z'],
    requests: [6, 1, 2], tokens: [180, 450, 270], rpm: [1, 3, 2], tpm: [20, 35, 42],
    cost: [.1, 1, .134], cache_read_rate: [25, null, 10],
  },
} satisfies UsageOverviewResponse;
const weekly = {
  ...snapshot,
  summary: { ...snapshot.summary, daily_average_requests: 65.9, daily_average_tokens: 7512857, daily_average_cost: 8.067, daily_average_range_days: 7 },
};

describe('overview statistic cards', () => {
  let container: HTMLDivElement;
  let root: Root;
  const render = (usage: UsageOverviewResponse | null, range: UsageRangeRequest = { range: 'today' }, loading = false, at = receivedAt) => {
    act(() => root.render(<StatCards usage={usage} range={range} loading={loading} receivedAt={at} enterReady firstReveal={false} />));
  };
  const card = (title: string) => container.querySelector<HTMLElement>(`article[aria-label="${title}"]`)!;
  const status = (title: string) => card(title).querySelector(`.${styles.status}`)!.textContent;
  const slider = (title: string) => container.querySelector<HTMLElement>(`[role="slider"][aria-label^="${title} ·"]`)!;
  const key = (node: EventTarget, key: string) => {
    const event = new KeyboardEvent('keydown', { key, bubbles: true, cancelable: true });
    act(() => { node.dispatchEvent(event); });
    return event.defaultPrevented;
  };

  beforeEach(async () => {
    globalThis.IS_REACT_ACT_ENVIRONMENT = true;
    await i18n.changeLanguage('en');
    container = document.createElement('div');
    document.body.appendChild(container);
    root = createRoot(container);
  });
  afterEach(() => {
    act(() => root.unmount());
    container.remove();
    vi.restoreAllMocks();
  });

  it('renders the five summary values, the real input composition, peak periods and the daily estimate', () => {
    render(snapshot);
    expect(container.querySelectorAll('article')).toHaveLength(5);
    const tokens = card('Total Tokens').textContent;
    expect(tokens).toContain('Per request100');
    expect(tokens).toContain('Peak slot45008:00');
    expect(tokens).toContain('Reasoning33');
    expect(tokens).not.toContain('Output');
    expect(tokens).toContain('Cache Read 22 10.0%');
    expect(tokens).toContain('Cache Write 11 5.0%');
    expect(tokens).toContain('Uncached input 187 85.0%');
    expect(tokens).toContain('Est. 24:00 ≈ 1.80K');
    expect(tokens).toContain('Estimated from average rate');
    expect(tokens).toContain('Now 12:00 · 900');
    expect(status('Total Tokens')).toBe('Projected day ≈ 1.80K');
    expect(status('Total Requests')).toBe('Peak 6 00:00');
    expect(card('Total Requests').textContent).toContain('Success Rate 88.89%');
    expect(card('Total Requests').querySelector<HTMLElement>(`.${styles.scale} b`)!.style.left).toBe('0%');
    expect(card('Total Requests').querySelector(`.${styles.danger}`)?.textContent).toBe('1');
    expect(status('Total Cost')).toBe('Peak $1.00 08:00');
    expect(card('Total Cost').textContent).toContain('$1,371.11 / 1M tokens');
    expect(status('Cache Rate')).toBe('10.0–25.0%');
    expect(card('Cache Rate').textContent).toContain('10.00%');
    expect(slider('Cache Rate').getAttribute('aria-valuemax')).toBe('2');
    expect(card('Throughput').textContent).toContain('RPM0.03Peak 3.00');
    expect(card('Throughput').textContent).toContain('TPM6.48Peak 42.00');
  });

  it('uses returned daily averages, keeps the cost peak, and restores the range name without projecting yesterday', () => {
    render(weekly, { range: '7d' });
    expect(status('Total Tokens')).toBe('Daily avg 7.51M');
    expect(status('Total Requests')).toBe('Daily avg 65.9');
    expect(status('Total Cost')).toBe('Daily avg $8.07');
    expect(card('Total Cost').querySelector('footer')!.textContent).toContain('Peak $1.00');
    expect(card('Total Tokens').textContent).toContain('Even pace');
    expect(card('Total Tokens').textContent).not.toContain('Est. 24:00');
    render(snapshot, { range: 'yesterday' }, false, receivedAt + 86_400_000);
    expect(status('Total Tokens')).toBe('Yesterday');
    expect(card('Total Tokens').textContent).not.toContain('Estimated');
  });

  it('hides daily projection early in the day or with a single active hour while keeping Today status, Now label and future shade', () => {
    vi.spyOn(globalThis, 'ResizeObserver').mockImplementation(TestResizeObserver);
    vi.spyOn(SVGSVGElement.prototype, 'getBoundingClientRect').mockReturnValue(new DOMRect(0, 0, 240, 200));
    const singleHour: UsageOverviewResponse = {
      ...snapshot,
      usage: { total_requests: 9, success_count: 9, failure_count: 0, total_tokens: 3_130_000 },
      series: {
        buckets: ['2026-06-02T16:00:00Z'],
        requests: [9], tokens: [3_130_000], rpm: [0.15], tpm: [52_167],
        cost: [1.5], cache_read_rate: [80],
      },
    };
    render(singleHour, { range: 'today' }, false, Date.parse('2026-06-03T00:55:00+08:00'));
    const tokensCard = card('Total Tokens');
    expect(status('Total Tokens')).toBe('Today');
    expect(tokensCard.textContent).toContain('Now 00:55 · 3.13M');
    expect(tokensCard.textContent).not.toContain('Est. 24:00');
    expect(tokensCard.textContent).not.toContain('Estimated from average rate');
    expect(tokensCard.textContent).not.toContain('Even pace');
    const futureShade = slider('Total Tokens').querySelector<SVGRectElement>('rect[fill-opacity=".03"]');
    expect(futureShade).not.toBeNull();
    expect(parseFloat(futureShade!.getAttribute('width')!)).toBeGreaterThan(200);

    // 超过 2 小时但仅 1 个活跃桶仍不外推；满 2 小时且 2 个活跃桶后恢复预测。
    render(singleHour, { range: 'today' }, false, Date.parse('2026-06-03T11:30:00+08:00'));
    expect(status('Total Tokens')).toBe('Today');
    expect(card('Total Tokens').textContent).toContain('Now 11:30 · 3.13M');
    expect(card('Total Tokens').textContent).not.toContain('Est. 24:00');
    expect(card('Total Tokens').textContent).not.toContain('Even pace');

    render(snapshot, { range: 'today' }, false, receivedAt);
    expect(status('Total Tokens')).toBe('Projected day ≈ 1.80K');
    expect(card('Total Tokens').textContent).toContain('Est. 24:00 ≈ 1.80K');
    expect(card('Total Tokens').textContent).toContain('Now 12:00 · 900');
  });

  it('shows the priced subtotal, peak and readings but no per-token rate when prices are missing', () => {
    const partial = {
      ...weekly, summary: { ...weekly.summary, cost_available: false, total_cost: 1.1 },
      series: { ...weekly.series, buckets: ['2026-06-01', '2026-06-02', '2026-06-03'], cost: [.1, 1, 0] },
    };
    render(partial, { range: '7d' });
    const cost = card('Total Cost');
    expect(status('Total Cost')).toBe('Pricing needed');
    expect(cost.querySelector(`.${styles.warn}`)!.textContent).toBe('Pricing needed');
    expect(cost.querySelector(`.${styles.value}`)!.textContent).toBe('$1.10');
    expect(cost.textContent).not.toContain('Set model prices');
    expect(cost.querySelector('footer')!.textContent).toContain('— / 1M tokens');
    expect(cost.querySelector('footer')!.textContent).toContain('Peak $1.00');
    expect(status('Total Requests')).toBe('Daily avg 65.9');
    const chart = slider('Total Cost');
    vi.spyOn(chart.querySelector('svg')!, 'getBoundingClientRect').mockReturnValue(new DOMRect(0, 0, 700, 80));
    act(() => { chart.dispatchEvent(new PointerEvent('pointermove', { bubbles: true, clientX: 600 })); });
    expect(status('Total Cost')).toBe('06/02 · $1.00');
    key(chart, 'ArrowLeft');
    expect(status('Total Cost')).toBe('06/01 · $0.1000');
    // 7 天范围从 05/27 起，没有用量的日子读作 0。
    key(chart, 'Home');
    expect(status('Total Cost')).toBe('05/27 · $0.0000');

    render({ ...partial, summary: { ...partial.summary, total_cost: 0 },
      series: { ...partial.series, cost: [0, 0, 0] } }, { range: '7d' });
    expect(status('Total Cost')).toBe('Pricing needed');
    expect(cost.querySelector(`.${styles.value}`)!.textContent).toBe('$0.0000');
    expect(cost.textContent).toContain('Set model prices to see costs');
    expect(cost.querySelector('footer')!.textContent).not.toContain('Peak');
    expect(cost.querySelector('[role="slider"]')).toBeNull();
    expect(key(document, 'Escape')).toBe(false);
  });

  it('keeps zero denominators and all-null cache readings unavailable and clamps uncached input at zero', () => {
    render({ ...snapshot, summary: { ...snapshot.summary, input_tokens: 25 } });
    expect(card('Total Tokens').textContent).toContain('Uncached input 0 0.0%');
    render({ ...snapshot, summary: { ...snapshot.summary, input_tokens: 0, cache_read_tokens: 0, cache_creation_tokens: 0 },
      series: { ...snapshot.series, cache_read_rate: [null, null, null] } });
    expect(card('Cache Rate').querySelector(`.${styles.value}`)!.textContent).toBe('—');
    expect(status('Cache Rate')).toBe('—');
    expect(card('Cache Rate').querySelector('[role="slider"]')).toBeNull();
    expect(container.textContent).not.toMatch(/NaN|Infinity/);
  });

  it('keeps cache rates above 100% on the plot when reads exceed normalized input', () => {
    render({ ...snapshot, summary: { ...snapshot.summary, input_tokens: 20, cache_read_tokens: 30 },
      series: { ...snapshot.series, cache_read_rate: [120, 150, null] } });
    expect(status('Cache Rate')).toBe('120.0–150.0%');
    expect(card('Cache Rate').querySelector(`.${styles.value}`)!.textContent).toBe('150.00%');
    const y = parseFloat(slider('Cache Rate').querySelector('circle')!.getAttribute('cy')!);
    expect(y).toBeGreaterThan(0);
    expect(y).toBeLessThan(100);
  });

  it('breaks the cache rate polyline across idle gaps, marks isolated hours with dots, and keeps contiguous hours in one line', () => {
    const gapped: UsageOverviewResponse = {
      ...snapshot,
      series: {
        buckets: [
          '2026-06-02T16:00:00Z',
          '2026-06-02T17:00:00Z',
          '2026-06-03T01:00:00Z',
          '2026-06-03T03:00:00Z',
          '2026-06-03T04:00:00Z',
        ],
        requests: [1, 1, 1, 1, 1],
        tokens: [100, 120, 80, 90, 110],
        rpm: [1, 1, 1, 1, 1],
        tpm: [10, 10, 10, 10, 10],
        cost: [1, 1, 1, 1, 1],
        cache_read_rate: [95, 99, 79, 88, 92],
      },
    };
    render(gapped, { range: 'yesterday' }, false, Date.parse('2026-06-04T12:00:00+08:00'));
    const cacheChart = slider('Cache Rate');
    expect(cacheChart.querySelectorAll('polyline')).toHaveLength(2);
    // 09:00 为孤立单点（r=2.2，不在非等比缩放子 SVG 中），加上末点/当前点高亮圆（r=3）。
    const isolatedDots = cacheChart.querySelectorAll('svg > circle[r="2.2"]');
    expect(isolatedDots).toHaveLength(1);
    expect(cacheChart.querySelectorAll('svg svg circle')).toHaveLength(0);

    const contiguous: UsageOverviewResponse = {
      ...snapshot,
      series: {
        buckets: ['2026-06-02T16:00:00Z', '2026-06-02T17:00:00Z', '2026-06-02T18:00:00Z'],
        requests: [1, 1, 1],
        tokens: [100, 120, 80],
        rpm: [1, 1, 1],
        tpm: [10, 10, 10],
        cost: [1, 1, 1],
        cache_read_rate: [80, 85, 90],
      },
    };
    render(contiguous, { range: 'yesterday' }, false, Date.parse('2026-06-04T12:00:00+08:00'));
    const contiguousChart = slider('Cache Rate');
    expect(contiguousChart.querySelectorAll('polyline')).toHaveLength(1);
    expect(contiguousChart.querySelectorAll('svg > circle[r="2.2"]')).toHaveLength(0);
  });

  it('shows loading shells before the response, retains the matching snapshot on refresh and distinguishes empty data', () => {
    render(null, { range: '7d' }, true);
    expect(container.querySelectorAll('article')).toHaveLength(5);
    expect(container.querySelectorAll(`.${styles.bay}.${styles.skeleton}`)).toHaveLength(5);
    expect(container.textContent).not.toContain('No usage');
    render(null);
    expect(container.querySelectorAll('[data-load-failure]')).toHaveLength(1);
    expect(container.querySelector('[data-load-failure]')?.textContent).toBe('Unable to load usage statistics.');
    expect(container.querySelector('article, button')).toBeNull();
    expect(container.textContent).not.toContain('No usage in this range');
    render(snapshot);
    const chart = slider('Total Tokens');
    render(snapshot, { range: 'today' }, true);
    expect(slider('Total Tokens')).toBe(chart);
    expect(chart.getAttribute('aria-valuetext')).toBe('Through 12:00 · 900 · 100%');
    render({
      usage: { total_requests: 0, success_count: 0, failure_count: 0, total_tokens: 0 },
      summary: { rpm: 0, tpm: 0, total_cost: 0, cost_available: true, input_tokens: 0, cache_read_tokens: 0, cache_creation_tokens: 0, reasoning_tokens: 0 },
      series: { buckets: [], tokens: [], requests: [], rpm: [], tpm: [], cost: [], cache_read_rate: [] },
    });
    expect(card('Total Tokens').textContent).toContain('No usage in this range');
    expect(card('Total Requests').textContent).toContain('Success Rate —');
    expect(container.querySelector('[role="slider"]')).toBeNull();
    expect(container.textContent).not.toMatch(/NaN|Infinity|Projected/);
  });

  it('holds the cumulative value from 01:00 to 08:00 and reads each empty hour on that flat line', () => {
    vi.spyOn(globalThis, 'ResizeObserver').mockImplementation(TestResizeObserver);
    vi.spyOn(SVGSVGElement.prototype, 'getBoundingClientRect').mockReturnValue(new DOMRect(0, 0, 240, 200));
    render(snapshot);
    const chart = slider('Total Tokens');
    expect(chart.getAttribute('aria-valuemax')).toBe('12');
    const ends = Array.from(chart.querySelector('path[fill="none"]')!.getAttribute('d')!.matchAll(/L([\d.]+),([\d.]+)/g),
      ([, x, y]) => [Number(x), Number(y)]);
    expect([ends[0][0], ends[7][0]]).toEqual([10, 80]);
    expect(new Set(ends.slice(0, 8).map(([, y]) => y)).size).toBe(1);
    expect(ends[8][1]).toBeLessThan(ends[0][1]);
    // 累计点在每小时末端，竖线吸附到最近的点：05:15 吸回 05:00，05:48 跳到 06:00，读数是平线上的累计量。
    const hover = (clientX: number) => act(() => { chart.dispatchEvent(new PointerEvent('pointermove', { bubbles: true, clientX })); });
    hover(52.5);
    expect(status('Total Tokens')).toBe('Through 05:00 · 180 · 20%');
    hover(58);
    expect(status('Total Tokens')).toBe('Through 06:00 · 180 · 20%');
    // 只画有请求的柱子，补齐的空档不留痕迹。
    expect(slider('Total Requests').querySelectorAll('rect')).toHaveLength(3);
  });

  it.each([
    [240, ['12/04', '12/06', '12/08', '12/11']],
    [350, ['12/04', '12/06', '12/07', '12/08', '12/09', '12/11']],
    [578, ['12/04', '12/05', '12/06', '12/07', '12/08', '12/09', '12/10', '12/11']],
  ] as const)('fits date ticks to a %ipx plot, reserving space for the edge labels', (width, expected) => {
    vi.spyOn(globalThis, 'ResizeObserver').mockImplementation(TestResizeObserver);
    vi.spyOn(SVGSVGElement.prototype, 'getBoundingClientRect').mockReturnValue(new DOMRect(0, 0, width, 200));
    render({ ...snapshot, series: { ...snapshot.series, buckets: ['2026-12-04', '2026-12-08', '2026-12-10'] } },
      { range: 'custom', unit: 'day', start: '2026-12-04', end: '2026-12-10' });
    const labels = Array.from(slider('Total Tokens').querySelectorAll('text'), node => node.textContent);
    expect(labels.filter(label => /^\d\d\/\d\d$/.test(label!))).toEqual(expected);
  });

  it('reads cumulative buckets by keyboard and dismisses Escape without blur or intercepting a second Escape', () => {
    render(snapshot);
    const chart = slider('Total Tokens');
    act(() => chart.focus());
    expect(status('Total Tokens')).toBe('Through 12:00 · 900 · 100%');
    key(chart, 'Home');
    expect(status('Total Tokens')).toBe('Through 01:00 · 180 · 20%');
    key(chart, 'ArrowRight');
    expect(status('Total Tokens')).toBe('Through 02:00 · 180 · 20%');
    key(chart, 'ArrowLeft');
    expect(status('Total Tokens')).toContain('01:00');
    key(chart, 'End');
    expect(status('Total Tokens')).toContain('12:00');
    expect(key(chart, 'Escape')).toBe(true);
    expect(document.activeElement).toBe(chart);
    expect(status('Total Tokens')).toBe('Projected day ≈ 1.80K');
    expect(key(chart, 'Escape')).toBe(false);
  });

  it('follows the selected bucket through refresh and forgets it when the snapshot leaves', () => {
    const range = { range: '12h' } as const;
    render(snapshot, range);
    const rpm = slider('RPM');
    act(() => rpm.focus());
    for (const expected of ['10:00 · RPM 0.00', '09:00 · RPM 0.00', '08:00 · RPM 3.00']) {
      key(rpm, 'ArrowLeft');
      expect(status('Throughput')).toBe(expected);
    }
    render({ ...snapshot, series: {
      buckets: snapshot.series.buckets.slice(1), requests: [1, 2], tokens: [450, 270], rpm: [4, 2], tpm: [35, 42],
      cost: [1, .134], cache_read_rate: [null, 10],
    } }, range, false, receivedAt + 3_600_000);
    expect(slider('RPM')).toBe(rpm);
    expect(status('Throughput')).toBe('08:00 · RPM 4.00');
    render(null, { range: 'today' }, true);
    render(snapshot);
    expect(status('Throughput')).toBe('Avg · Peak');
    expect(key(document, 'Escape')).toBe(false);
  });

  it('reads the interval under the pointer, including a short final hour, empty hours and the projected area', () => {
    render({ ...snapshot, series: { ...snapshot.series,
      buckets: ['2026-06-03T00:00:00Z', '2026-06-03T02:00:00Z', '2026-06-03T03:00:00Z'],
    } }, { range: 'today' }, false, Date.parse('2026-06-03T11:06:00+08:00'));
    // 小图每分钟 1px，累计图的同一比例还要包含今天未过的时间。
    const cost = slider('Total Cost');
    vi.spyOn(cost.querySelector('svg')!, 'getBoundingClientRect').mockReturnValue(new DOMRect(0, 0, 666, 80));
    const hover = (minute: number) => act(() => {
      cost.dispatchEvent(new PointerEvent('pointermove', { bubbles: true, clientX: minute }));
    });
    hover(650);
    expect(status('Total Cost')).toBe('10:00 · $1.00');
    hover(660);
    expect(status('Total Cost')).toBe('11:00 · $0.1340');
    hover(500);
    expect(status('Total Cost')).toBe('08:00 · $0.1000');
    hover(590);
    expect(status('Total Cost')).toBe('09:00 · $0.0000');
    const tokens = slider('Total Tokens');
    vi.spyOn(tokens.querySelector('svg')!, 'getBoundingClientRect').mockReturnValue(new DOMRect(0, 0, 1440, 200));
    act(() => { tokens.dispatchEvent(new PointerEvent('pointermove', { bubbles: true, clientX: 664 })); });
    expect(status('Total Tokens')).toBe('Through 11:06 · 900 · 100%');
    act(() => { tokens.dispatchEvent(new PointerEvent('pointermove', { bubbles: true, clientX: 290 })); });
    expect(status('Total Tokens')).toBe('Through 05:00 · 0 · 0%');
    // 「今天」右侧的预测区没有时段，读数停在「现在」。
    act(() => { tokens.dispatchEvent(new PointerEvent('pointermove', { bubbles: true, clientX: 1200 })); });
    expect(status('Total Tokens')).toBe('Through 11:06 · 900 · 100%');
  });

  it('uses plotted time for hover, restores on pointer leave, and supports Escape without focus', () => {
    render(snapshot);
    const chart = slider('Total Tokens');
    vi.spyOn(chart.querySelector('svg')!, 'getBoundingClientRect').mockReturnValue(new DOMRect(10, 0, 240, 200));
    const hover = () => act(() => { chart.dispatchEvent(new PointerEvent('pointermove', { bubbles: true, clientX: 125 })); });
    hover();
    expect(status('Total Tokens')).toContain('Through 12:00');
    expect(key(document, 'Tab')).toBe(false);
    expect(key(document, 'Escape')).toBe(true);
    expect(status('Total Tokens')).toContain('Projected day');
    hover();
    act(() => { chart.dispatchEvent(new PointerEvent('pointerout', { bubbles: true, relatedTarget: document.body })); });
    expect(status('Total Tokens')).toContain('Projected day');
  });

  it.each([
    ['Total Requests', 'Total Requests', '00:00 · 6'],
    ['Total Cost', 'Total Cost', '00:00 · $0.1000'],
    ['Cache Rate', 'Cache Rate', '00:00 · 25.00%'],
    ['RPM', 'Throughput', '00:00 · RPM 1.00'],
    ['TPM', 'Throughput', '00:00 · TPM 20.00'],
  ])('switches the %s reading in its own status pill and restores it on blur', (name, title, first) => {
    render(snapshot);
    const idle = status(title);
    const chart = slider(name);
    act(() => chart.focus());
    key(chart, 'Home');
    expect(status(title)).toBe(first);
    act(() => chart.blur());
    expect(status(title)).toBe(idle);
  });
});
