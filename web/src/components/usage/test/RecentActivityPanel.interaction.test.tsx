// @vitest-environment happy-dom

import { act, type ComponentProps } from 'react';
import { createRoot } from 'react-dom/client';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import i18n from '@/i18n';
import { RecentActivityPanel } from '../RecentActivityPanel';
import styles from '../OverviewActivity.module.scss';
import { buildUsageActivityFixture } from './activityFixtures';

const storageKey = 'cli-proxy-usage-overview-activity-view-v1';

describe('RecentActivityPanel', () => {
  let container: HTMLDivElement;
  let root: ReturnType<typeof createRoot>;
  const onWindowChange = vi.fn();

  beforeEach(async () => {
    globalThis.IS_REACT_ACT_ENVIRONMENT = true;
    await i18n.changeLanguage('en');
    localStorage.clear();
    onWindowChange.mockClear();
    container = document.createElement('div');
    document.body.appendChild(container);
    root = createRoot(container);
  });

  afterEach(() => {
    act(() => root.unmount());
    container.remove();
    vi.restoreAllMocks();
    localStorage.clear();
  });

  const render = (props: Partial<ComponentProps<typeof RecentActivityPanel>> = {}) => act(() => root.render(
    <RecentActivityPanel activity={buildUsageActivityFixture()} loading={false} window="day" windowIsCurrent
      requestIdentity="admin::day" onWindowChange={onWindowChange} {...props} />,
  ));
  const click = (label: string) => act(() => Array.from(container.querySelectorAll('button')).find(b => b.textContent === label)!.click());
  const track = (name: string) => container.querySelector<HTMLElement>(`[data-track="${name}"]`)!;
  const slot = (name: string, index: number) => track(name).querySelector<HTMLElement>(`[data-index="${index}"]`)!;
  const tooltip = () => document.querySelector<HTMLElement>('[role="tooltip"]');
  const hover = (target: HTMLElement) => act(() => {
    target.dispatchEvent(new PointerEvent('pointerover', { bubbles: true, pointerType: 'mouse' }));
  });
  const key = (key: string) => act(() => {
    document.activeElement!.dispatchEvent(new KeyboardEvent('keydown', { key, bubbles: true, cancelable: true }));
  });

  it('changes only the requested window and allows a stale active window to be selected', () => {
    render();
    expect(Array.from(container.querySelectorAll('button'), button => button.textContent)).toEqual(['Matrix', 'Timeline', 'Day', 'Week', 'Month', 'Year']);
    click('Day');
    expect(onWindowChange).not.toHaveBeenCalled();
    click('Week');
    expect(onWindowChange).toHaveBeenCalledWith('week');
    render({ loading: true, windowIsCurrent: false, requestIdentity: 'admin::week' });
    click('Day');
    expect(onWindowChange).toHaveBeenLastCalledWith('day');
  });

  it('keeps switching available when an embedded page cannot access local storage', () => {
    vi.spyOn(window, 'localStorage', 'get').mockImplementation(() => { throw new DOMException('Blocked', 'SecurityError'); });
    render();
    expect(track('matrix')).not.toBeNull();
    click('Timeline');
    expect(track('timeline')).not.toBeNull();
  });

  it('leaves room for the trailing date when the measured weekday labels crowd a narrow axis', () => {
    vi.spyOn(HTMLElement.prototype, 'clientWidth', 'get').mockReturnValue(270);
    vi.spyOn(HTMLElement.prototype, 'offsetWidth', 'get').mockImplementation(function (this: HTMLElement) {
      return this.textContent!.length > 5 ? 70 : 40;
    });
    render({ activity: buildUsageActivityFixture('week', '2026-06-30T16:00:00Z', 'Asia/Shanghai') });
    click('Timeline');
    const ticks = Array.from(container.querySelectorAll<HTMLElement>(`.${styles.ticks} span`))
      .filter(mark => mark.style.visibility !== 'hidden');
    expect(ticks.map(tick => tick.textContent)).toEqual(['Wed 07/01', 'Sun 07/05', '07/08']);
    expect(ticks[2].style.left).toBe('230px');
    for (const [i, tick] of ticks.slice(1).entries()) {
      expect(parseFloat(tick.style.left)).toBeGreaterThan(parseFloat(ticks[i].style.left) + ticks[i].offsetWidth);
    }
  });

  it('switches views inside one grid while preserving the summaries, legend and preference', () => {
    render();
    const grid = container.querySelector(`.${styles.activityGrid}`)!;
    const summaries = Array.from(grid.querySelectorAll('h3'), el => el.parentElement);
    const legend = grid.querySelector(`.${styles.legend}`)!;
    expect(legend.querySelectorAll('i')).toHaveLength(5);
    expect(track('matrix').querySelectorAll('[role="gridcell"]')).toHaveLength(52);
    expect(track('health').querySelectorAll('[role="gridcell"]')).toHaveLength(364);
    expect(slot('matrix', 0).querySelector('[data-peak]')).not.toBeNull();
    expect(slot('matrix', 1).querySelector('[data-peak]')).toBeNull();
    expect(slot('health', 0).querySelector('[data-level="5"]')).not.toBeNull();
    expect(slot('health', 7).querySelector('[data-level="4"]')).not.toBeNull();
    click('Timeline');
    expect(localStorage.getItem(storageKey)).toBe('timeline');
    expect(track('matrix')).toBeNull();
    expect(track('health')).toBeNull();
    expect(track('timeline').parentElement).toBe(grid);
    expect(track('timeline').querySelectorAll('[role="gridcell"]')).toHaveLength(91);
    expect(track('timeline').querySelectorAll('[data-level]')).toHaveLength(91);
    expect(slot('timeline', 0).querySelector('[data-level="3"]')).not.toBeNull();
    expect(slot('timeline', 0).querySelector('[data-peak]')).not.toBeNull();
    summaries.forEach((summary, i) => expect(grid.querySelectorAll('h3')[i].parentElement).toBe(summary));
    expect(grid.querySelector(`.${styles.legend}`)).toBe(legend);
    expect(onWindowChange).not.toHaveBeenCalled();
    act(() => root.render(null));
    render();
    expect(track('timeline')).not.toBeNull();
    click('Matrix');
    expect(localStorage.getItem(storageKey)).toBe('matrix');
  });

  it('reads a column, cell or group in the response timezone and consumes only the first Escape', () => {
    const activity = buildUsageActivityFixture('day', '2026-07-01T00:00:00Z', 'Asia/Shanghai');
    render({ activity });
    const parent = vi.fn();
    document.body.addEventListener('keydown', parent);
    try {
      const column = slot('matrix', 0);
      hover(column);
      expect(column.getAttribute('aria-describedby')).toBe(tooltip()!.id);
      expect(tooltip()!.textContent).toContain('07/01 08:00 – 07/01 08:27');
      expect(Array.from(tooltip()!.querySelectorAll('dd'), dd => dd.textContent)).toEqual(['20', '6', '76.92%', '1.80K', '180']);
      key('Escape');
      expect(tooltip()).toBeNull();
      expect(parent).not.toHaveBeenCalled();
      key('Escape');
      expect(parent).toHaveBeenCalledOnce();

      const cell = slot('health', 0);
      hover(cell);
      expect(tooltip()!.textContent).toContain('07/01 08:00 – 07/01 08:03');
      expect(cell.getAttribute('aria-label')).toContain('Total Tokens 1,234, Cache Read 111');
      expect(Array.from(tooltip()!.querySelectorAll('dd'), dd => dd.textContent)).toEqual(['9', '1', '90.00%', '1.23K', '111']);
      click('Timeline');
      expect(tooltip()).toBeNull();
      act(() => slot('timeline', 0).focus());
      expect(tooltip()!.textContent).toContain('07/01 08:00 – 07/01 08:15');
      expect(Array.from(tooltip()!.querySelectorAll('dd'), dd => dd.textContent)).toEqual(['10', '4', '71.43%', '1.46K', '133']);
      key('ArrowRight');
      expect(document.activeElement).toBe(slot('timeline', 1));
      expect(tooltip()!.textContent).toContain('07/01 08:15 – 07/01 08:31');
      key('Escape');
      expect(tooltip()).toBeNull();
      expect(document.activeElement).toBe(slot('timeline', 1));
    } finally {
      document.body.removeEventListener('keydown', parent);
    }
  });

  it('uses one tab stop per track and navigates the seven rows in column-major order', () => {
    render();
    expect(track('health').getAttribute('aria-rowcount')).toBe('7');
    expect(track('health').getAttribute('aria-colcount')).toBe('52');
    act(() => slot('matrix', 0).focus());
    key('ArrowRight');
    expect(document.activeElement).toBe(slot('matrix', 1));
    act(() => slot('health', 0).focus());
    key('ArrowRight');
    expect(document.activeElement).toBe(slot('health', 7));
    key('ArrowDown');
    expect(document.activeElement).toBe(slot('health', 8));
    expect(document.activeElement!.getAttribute('aria-rowindex')).toBe('2');
    expect(document.activeElement!.getAttribute('aria-colindex')).toBe('2');
    key('Home');
    expect(document.activeElement).toBe(slot('health', 0));
    key('End');
    expect(document.activeElement).toBe(slot('health', 363));
    expect(tooltip()!.textContent).toContain('No requests');
    expect(track('health').querySelectorAll('[tabindex="0"]')).toHaveLength(1);
    expect(track('matrix').querySelectorAll('[tabindex="0"]')).toHaveLength(1);
  });

  it('distinguishes future from idle and moves the marker only on a new snapshot', () => {
    const activity = buildUsageActivityFixture('day', '2026-06-30T16:00:00Z', 'Asia/Shanghai');
    activity.receivedAt = Date.parse('2026-06-30T22:00:00Z');
    render({ activity });
    expect(slot('health', 90).hasAttribute('data-future')).toBe(false);
    expect(slot('health', 91).hasAttribute('data-future')).toBe(true);
    hover(slot('health', 91));
    expect(tooltip()!.textContent).toContain('Upcoming');
    click('Timeline');
    const marker = () => container.querySelector<HTMLElement>(`.${styles.future}`);
    expect(marker()!.style.getPropertyValue('--now')).toBe('25%');
    expect(marker()!.textContent).toBe('Now 06:00');
    expect(slot('timeline', 22).hasAttribute('data-future')).toBe(false);
    expect(slot('timeline', 23).hasAttribute('data-future')).toBe(true);
    hover(slot('timeline', 23));
    expect(tooltip()!.textContent).toContain('Upcoming');
    render({ activity, loading: true });
    expect(marker()!.textContent).toBe('Now 06:00');
    render({ activity: { ...activity, receivedAt: Date.parse('2026-07-01T04:00:00Z') } });
    expect(marker()!.textContent).toBe('Now 12:00');
    expect(tooltip()!.textContent).toContain('No requests');
    render({ activity: { ...activity, receivedAt: Date.parse(activity.window_end) } });
    expect(marker()).toBeNull();
  });

  it('updates the open slot in place on refresh but drops the tooltip on an A → B → A request change', () => {
    const activity = buildUsageActivityFixture();
    render({ activity });
    const cell = slot('health', 0);
    act(() => cell.focus());
    const next = buildUsageActivityFixture('day', '2026-07-02T00:00:00Z');
    next.blocks[0].total_tokens = 74_174_604;
    next.blocks[0].cache_read_tokens = 69_897_984;
    render({ activity: next });
    expect(slot('health', 0)).toBe(cell);
    expect(cell.getAttribute('aria-label')).toContain('Total Tokens 74,174,604, Cache Read 69,897,984');
    expect(tooltip()!.textContent).toContain('07/02 00:00');
    expect(tooltip()!.textContent).toContain('74.17M');
    expect(tooltip()!.textContent).toContain('69.90M');
    render({ requestIdentity: 'admin::week', activity: next, loading: true });
    expect(tooltip()).toBeNull();
    render({ activity });
    expect(tooltip()).toBeNull();
  });

  it('dismisses mouse readings only on relevant scrolls, keeps focus and toggles touch', () => {
    render();
    const cell = slot('health', 0);
    hover(cell);
    act(() => window.dispatchEvent(new Event('resize')));
    act(() => container.querySelector('h3')!.dispatchEvent(new Event('scroll')));
    expect(tooltip()).not.toBeNull();
    act(() => container.dispatchEvent(new Event('scroll')));
    expect(tooltip()).toBeNull();
    hover(cell);
    act(() => window.dispatchEvent(new Event('scroll')));
    expect(tooltip()).toBeNull();
    act(() => cell.focus());
    hover(cell);
    act(() => cell.dispatchEvent(new PointerEvent('pointerout', { bubbles: true, pointerType: 'mouse', relatedTarget: document.body })));
    act(() => window.dispatchEvent(new Event('scroll')));
    expect(tooltip()).not.toBeNull();
    act(() => cell.blur());
    expect(tooltip()).toBeNull();
    const touch = () => act(() => { cell.dispatchEvent(new PointerEvent('pointerdown', { bubbles: true, pointerType: 'touch' })); });
    touch();
    act(() => window.dispatchEvent(new Event('scroll')));
    expect(tooltip()).not.toBeNull();
    touch();
    expect(tooltip()).toBeNull();
    touch();
    act(() => { document.body.dispatchEvent(new PointerEvent('pointerdown', { bubbles: true, pointerType: 'touch' })); });
    expect(tooltip()).toBeNull();
  });
});
