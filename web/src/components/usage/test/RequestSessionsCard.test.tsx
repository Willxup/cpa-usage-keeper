// @vitest-environment happy-dom
import { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import i18n from '@/i18n';
import { useNotificationStore } from '@/stores';
import { copyTextToClipboard } from '@/utils/clipboard';
import { RequestSessionsCard, type RequestSessionsCardProps } from '../RequestSessionsCard';
import styles from '../RequestSessionsCard.module.scss';
import { sessionFixture } from './requestSessionsFixture';

vi.mock('@/utils/clipboard', () => ({ copyTextToClipboard: vi.fn().mockResolvedValue(undefined) }));
globalThis.IS_REACT_ACT_ENVIRONMENT = true;

describe('fixed session summary table', () => {
  let root: Root;
  let container: HTMLDivElement;
  const props = (changes: Partial<RequestSessionsCardProps> = {}): RequestSessionsCardProps => ({ sessions: [sessionFixture()], totalCount: 23, loading: false, loadingMore: false, hasMore: true, error: '', onLoadMore: vi.fn(), ...changes });
  const tooltipElement = () => document.body.querySelector<HTMLElement>('[role="tooltip"]:not([aria-hidden="true"])');
  const tooltipLines = () => Array.from(document.body.querySelectorAll<HTMLElement>('[role="tooltip"]:not([aria-hidden="true"]) > div'));
  const tooltipValues = () => Array.from(document.body.querySelectorAll<HTMLElement>('[role="tooltip"]:not([aria-hidden="true"]) [data-tooltip-value]'));
  const requestCell = (rowIndex = 0) => container.querySelectorAll('tbody tr')[rowIndex]!.querySelectorAll<HTMLTableCellElement>('td')[4];

  beforeEach(async () => { await i18n.changeLanguage('en'); container = document.createElement('div'); document.body.append(container); root = createRoot(container); });
  afterEach(async () => { await act(async () => root.unmount()); container.remove(); vi.clearAllMocks(); await i18n.changeLanguage('en'); });

  it('renders ten complete columns including subagent count and reuses detail token/cache semantics', async () => {
    await act(async () => root.render(<RequestSessionsCard {...props()} />));
    expect(Array.from(container.querySelectorAll('th')).map((item) => item.textContent)).toEqual(['Session', 'API Key', 'Source', 'Models', 'Request', 'Subagents', 'Latency', 'Tokens', 'Cache', 'Cost']);
    expect(container.querySelectorAll('tbody td')).toHaveLength(10);
    expect(container.querySelectorAll('tbody td')[5].textContent).toBe('2');
    expect(container.textContent).toContain('root…efgh');
    expect(container.textContent).toContain('11/10 16:05 – 16:30');
    expect(container.querySelector('[title="2026/11/10 16:05:12 – 2026/11/10 16:30:00"]')).not.toBeNull();
    const cell = requestCell();
    expect(cell.textContent).toBe('3');
    expect(cell.tabIndex).toBe(0);
    expect(cell.getAttribute('title')).toBeNull();
    expect(cell.querySelectorAll('[title]')).toHaveLength(0);
    expect(cell.getAttribute('aria-label')).toBe('Total Requests: 3; Success: 2; Failure: 1; Success Rate: 66.67%');
    expect(cell.querySelector('[data-request-health-timeline]')?.getAttribute('data-request-health-state')).toBe('mixed');
    expect(cell.querySelectorAll('[data-request-health-bucket]')).toHaveLength(16);
    expect(cell.querySelector('[data-request-health-bucket="success"]')).not.toBeNull();
    expect(cell.querySelector('[data-request-health-bucket="failure"]')).not.toBeNull();
    expect(container.querySelectorAll('[data-token-direction]')).toHaveLength(3);
    expect(container.querySelectorAll('[data-cache-operation]')).toHaveLength(2);
    expect(container.textContent).toContain('25.00%');
    expect(container.textContent).toContain('$0.1250');
    const cost = container.querySelectorAll('tbody td')[9];
    expect(Array.from(cost.children, (line) => line.textContent)).toEqual(['$0.1250', '1 unpriced']);
    expect(container.textContent).not.toContain('Column');
    expect(container.textContent).not.toContain('Export');
    expect(container.textContent).not.toContain('Deleted');
    const copy = container.querySelector<HTMLButtonElement>('button[title="root-session-0123456789-abcdefgh"]')!;
    expect(copy.dataset.copyState).toBe('idle');
    await act(async () => copy.click());
    expect(copyTextToClipboard).toHaveBeenCalledWith('root-session-0123456789-abcdefgh');
    expect(copy.dataset.copyState).toBe('copied');
    expect(copy.getAttribute('aria-label')).toContain('Copied session ID:');
    expect(useNotificationStore.getState().toasts).toEqual([]);

    vi.mocked(copyTextToClipboard).mockRejectedValueOnce(new Error('blocked'));
    await act(async () => copy.click());
    expect(copy.dataset.copyState).toBe('failed');
    expect(copy.getAttribute('aria-label')).toContain('root-session-0123456789-abcdefgh');
    expect(useNotificationStore.getState().toasts).toMatchObject([{ kind: 'error', message: 'Failed to copy session ID' }]);
  });

  it('shows client names on hover and keyboard focus, including clients without a brand icon', async () => {
    const sessions = [sessionFixture(), sessionFixture({ id: 'zed', client: { id: 'zed', name: 'Zed' } })];
    await act(async () => root.render(<RequestSessionsCard {...props({ sessions })} />));
    const pi = container.querySelector<HTMLElement>('[role="img"][aria-label="Pi"]')!;
    await act(async () => pi.dispatchEvent(new MouseEvent('mouseover', { bubbles: true })));
    expect(tooltipElement()?.textContent).toBe('Pi');
    expect(container.querySelector('[role="tooltip"]')).toBeNull();
    await act(async () => pi.dispatchEvent(new MouseEvent('mouseout', { bubbles: true })));
    expect(tooltipElement()).toBeNull();

    const zed = container.querySelector<HTMLElement>('[role="img"][aria-label="Zed"]')!;
    expect(zed.tabIndex).toBe(0);
    await act(async () => zed.focus());
    expect(tooltipElement()?.textContent).toBe('Zed');
    await act(async () => { zed.closest('[role="region"]')!.dispatchEvent(new Event('scroll')); });
    expect(tooltipElement()).toBeNull();
    expect(document.activeElement).toBe(zed);
    await act(async () => zed.dispatchEvent(new MouseEvent('mouseover', { bubbles: true })));
    expect(tooltipElement()?.textContent).toBe('Zed');
    await act(async () => zed.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true })));
    expect(tooltipElement()).toBeNull();
    expect(document.activeElement).toBe(zed);
  });

  it.each([['en', 'Unknown client'], ['zh', '未知客户端'], ['zh-TW', '未知用戶端']])('localizes unknown clients in %s and clears the tooltip when the row disappears', async (language, label) => {
    await i18n.changeLanguage(language);
    await act(async () => root.render(<RequestSessionsCard {...props({ sessions: [sessionFixture({ client: null })] })} />));
    const icon = container.querySelector<HTMLElement>('tbody td:first-child [role="img"]')!;
    expect(icon.getAttribute('aria-label')).toBe(label);
    await act(async () => icon.dispatchEvent(new MouseEvent('mouseover', { bubbles: true })));
    expect(tooltipElement()?.textContent).toBe(label);
    await act(async () => root.render(<RequestSessionsCard {...props({ sessions: [] })} />));
    expect(tooltipElement()).toBeNull();
  });

  it('renders 16 filled request-count buckets without empty gaps for active sessions', async () => {
    const timeline = Array.from({ length: 16 }, (_, i) => {
      if (i < 8) return { success: 10, failure: 0 };
      if (i < 12) return { success: 7, failure: 3 };
      return { success: 0, failure: 2 };
    });
    const mixed = sessionFixture({ id: 'mixed-timeline', total_count: 128, success_count: 108, failed_count: 20, health_buckets: timeline });
    const empty = sessionFixture({ id: 'empty', total_count: 0, success_count: 0, failed_count: 0, health_buckets: [] });

    await act(async () => root.render(
      <RequestSessionsCard {...props({ sessions: [mixed, empty], totalCount: 2, hasMore: false })} />,
    ));

    const mixedTimeline = requestCell(0).querySelector<HTMLElement>('[data-request-health-timeline]')!;
    const buckets = Array.from(mixedTimeline.querySelectorAll<HTMLElement>('[data-request-health-bucket]')).map((el) => el.dataset.requestHealthBucket);
    expect(buckets).toHaveLength(16);
    expect(buckets).not.toContain('empty');
    expect(buckets[0]).toBe('success');
    expect(buckets[8]).toBe('warning');
    expect(buckets[15]).toBe('failure');

    const emptyTimeline = requestCell(1).querySelector<HTMLElement>('[data-request-health-timeline]')!;
    expect(emptyTimeline.dataset.requestHealthState).toBe('empty');
    expect(Array.from(emptyTimeline.querySelectorAll<HTMLElement>('[data-request-health-bucket]')).every((el) => el.dataset.requestHealthBucket === 'empty')).toBe(true);
    expect(requestCell(1).getAttribute('aria-label')).toBe('Total Requests: 0; Success: 0; Failure: 0; Success Rate: -');
  });

  it('shows localized health tooltip metrics via shared PortalTooltip on hover and focus', async () => {
    const healthy = sessionFixture({ id: 'healthy', total_count: 5, success_count: 5, failed_count: 0 });
    const mixed = sessionFixture({ id: 'mixed', total_count: 1000, success_count: 999, failed_count: 1 });
    await act(async () => root.render(<RequestSessionsCard {...props({ sessions: [mixed, healthy], totalCount: 2, hasMore: false })} />));

    const mixedCell = requestCell(0);
    await act(async () => {
      mixedCell.dispatchEvent(new MouseEvent('mouseover', { bubbles: true }));
    });
    expect(container.querySelector('[role="tooltip"]')).toBeNull();
    expect(tooltipElement()).not.toBeNull();
    let lines = tooltipLines();
    let values = tooltipValues();
    expect(lines.map((span) => span.textContent)).toEqual([
      'Total Requests: 1,000',
      'Success: 999',
      'Failure: 1',
      'Success Rate: 99.90%',
    ]);
    expect(lines[1].className).toContain(styles.requestHealthTooltipLabel);
    expect(values[1].className).toContain(styles.requestHealthTooltipSuccess);
    expect(values[2].className).toContain(styles.requestHealthTooltipFailure);
    expect(values[3].className).toContain(styles.requestHealthRateLevel5);

    await act(async () => {
      mixedCell.dispatchEvent(new MouseEvent('mouseout', { bubbles: true }));
    });
    expect(tooltipElement()).toBeNull();

    const healthyCell = requestCell(1);
    await act(async () => healthyCell.focus());
    lines = tooltipLines();
    values = tooltipValues();
    expect(lines.map((span) => span.textContent)).toEqual([
      'Total Requests: 5',
      'Success: 5',
      'Failure: 0',
      'Success Rate: 100.00%',
    ]);
    expect(values[1].className).toContain(styles.requestHealthTooltipSuccess);
    expect(values[2].className).toContain(styles.requestHealthTooltipNeutral);
    expect(values[3].className).toContain(styles.requestHealthRateLevel5);

    await act(async () => healthyCell.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true })));
    expect(tooltipElement()).toBeNull();

    await act(async () => {
      healthyCell.blur();
      healthyCell.focus();
    });
    expect(tooltipElement()).not.toBeNull();
    await act(async () => root.render(<RequestSessionsCard {...props({ active: false, sessions: [mixed, healthy], totalCount: 2, hasMore: false })} />));
    expect(tooltipElement()).toBeNull();

    for (const [language, expected] of [
      ['zh', ['请求总数：3', '成功：2', '失败：1', '成功率：66.67%']],
      ['zh-TW', ['請求總數：3', '成功：2', '失敗：1', '成功率：66.67%']],
    ] as const) {
      await act(async () => {
        await i18n.changeLanguage(language);
        root.render(<RequestSessionsCard {...props({ active: true })} />);
      });
      const localizedCell = requestCell(0);
      expect(localizedCell.getAttribute('aria-label')).toBe(expected.join('; '));
      await act(async () => localizedCell.focus());
      expect(tooltipLines().map((span) => span.textContent)).toEqual(expected);
      await act(async () => localizedCell.blur());
      expect(tooltipElement()).toBeNull();
    }
  });

  it('keeps known zero distinct from unknown and nullable averages from zero', async () => {
    const unknown = sessionFixture({ id: 'unknown', unpriced_count: 3, known_cost_usd: 0, latency_avg_ms: null, ttft_avg_ms: null, cache_read_rate: null });
    const zero = sessionFixture({ id: 'zero', root_session_id: 'short', unpriced_count: 0, known_cost_usd: 0, latency_avg_ms: 0 });
    await act(async () => root.render(<RequestSessionsCard {...props({ sessions: [unknown, zero], hasMore: false, totalCount: 2 })} />));
    const rows = container.querySelectorAll('tbody tr');
    expect(rows[0].querySelectorAll('td')[9].textContent).toBe('-3 unpriced');
    expect(rows[1].querySelectorAll('td')[9].textContent).toBe('$0.0000');
    expect(rows[0].querySelectorAll('td')[6].textContent).toContain('-');
    expect(rows[1].querySelectorAll('td')[6].textContent).toContain('0ms');
    expect(container.textContent).toContain('All loaded');
    expect(container.textContent).toContain('short');
  });

  it('keeps existing rows and re-enables Load more when a request ends', async () => {
    const next = vi.fn();
    await act(async () => root.render(<RequestSessionsCard {...props({ loadingMore: true, onLoadMore: next })} />));
    const more = Array.from(container.querySelectorAll<HTMLButtonElement>('button')).find((button) => button.textContent === 'Load more')!;
    expect(more.disabled).toBe(true);
    await act(async () => root.render(<RequestSessionsCard {...props({ onLoadMore: next })} />));
    expect(container.querySelectorAll('tbody tr')).toHaveLength(1);
    expect(container.textContent).not.toContain('Retry');
    expect(more.disabled).toBe(false);
    await act(async () => more.click()); expect(next).toHaveBeenCalledOnce();
    expect(container.querySelector('[data-tone]')).toBeNull();
  });

  it('shows a spinner while waiting on costs and keeps a known read failure during retry', async () => {
    const render = (error: string, loading: boolean) => act(async () => root.render(
      <RequestSessionsCard {...props({ sessions: [], totalCount: 0, error, loading })} />,
    ));
    await render('COSTS_BUSY', false);
    expect(container.querySelector('[data-load-pending] .loading-spinner')).not.toBeNull();
    expect(container.textContent).not.toContain('No sessions in this range');
    await render('Unavailable', true);
    expect(container.querySelector('[data-load-failure]')?.textContent).toContain('Unable to load sessions');
    expect(container.querySelector('[data-load-pending]')).toBeNull();
  });

  it('uses the shared loading/empty/error states and localized labels', async () => {
    await act(async () => root.render(<RequestSessionsCard {...props({ sessions: [], totalCount: 0, loading: true })} />));
    expect(container.textContent).toContain('Loading...');
    expect(container.textContent).not.toContain('0 sessions');
    expect(container.textContent).not.toContain('No sessions in this range');
    await act(async () => root.render(<RequestSessionsCard {...props({ sessions: [], totalCount: 0, loading: false })} />));
    expect(container.textContent).toContain('No sessions in this range');
    await act(async () => root.render(<RequestSessionsCard {...props({ sessions: [], error: 'Unavailable' })} />));
    expect(container.querySelector('[data-load-failure]')?.textContent).toContain('Unable to load sessions');
    expect(container.textContent).not.toContain('Unavailable');
    expect(container.textContent).not.toContain('No sessions in this range');
    await act(async () => i18n.changeLanguage('zh'));
    await act(async () => root.render(<RequestSessionsCard {...props({ error: 'COSTS_BUSY' })} />));
    expect(container.querySelector('[data-tone]')).toBeNull();
    expect(container.textContent).not.toContain('加载失败');
    await act(async () => root.render(<RequestSessionsCard {...props()} />));
    expect(Array.from(container.querySelectorAll('th')).map((item) => item.textContent)).toEqual(['会话', 'API Key', '来源', '模型', '请求', '子代理', '延时', 'Token', '缓存', '成本']);
    expect(container.querySelector('.card-subtitle')).toBeNull();
    expect(container.querySelector('button[aria-label="会话统计说明"]')).not.toBeNull();
    expect(container.textContent).toContain('1 条未计价');
  });
});
