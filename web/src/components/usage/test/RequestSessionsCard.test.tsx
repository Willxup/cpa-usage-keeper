// @vitest-environment happy-dom
import { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import i18n from '@/i18n';
import { copyTextToClipboard } from '@/utils/clipboard';
import { RequestSessionsCard, type RequestSessionsCardProps } from '../RequestSessionsCard';
import styles from '../RequestSessionsCard.module.scss';
import { sessionFixture } from './requestSessionsFixture';

vi.mock('@/utils/clipboard', () => ({ copyTextToClipboard: vi.fn().mockResolvedValue(undefined) }));
globalThis.IS_REACT_ACT_ENVIRONMENT = true;

describe('fixed session summary table', () => {
  let root: Root;
  let container: HTMLDivElement;
  const props = (changes: Partial<RequestSessionsCardProps> = {}): RequestSessionsCardProps => ({ sessions: [sessionFixture()], totalCount: 23, loading: false, loadingMore: false, hasMore: true, error: '', loadMoreError: '', onLoadMore: vi.fn(), onRetry: vi.fn(), onCopyNotice: vi.fn(), ...changes });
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
    const request = container.querySelectorAll('tbody td')[4];
    expect(request.textContent).toContain('Success 2');
    expect(request.textContent).toContain('Failure 1');
    expect(container.querySelectorAll('[data-token-direction]')).toHaveLength(3);
    expect(container.querySelectorAll('[data-cache-operation]')).toHaveLength(2);
    expect(container.textContent).toContain('25.00%');
    expect(container.textContent).toContain('$0.1250');
    const cost = container.querySelectorAll('tbody td')[9];
    expect(Array.from(cost.children, (line) => line.textContent)).toEqual(['$0.1250', '1 unpriced']);
    expect(container.textContent).not.toContain('Column');
    expect(container.textContent).not.toContain('Export');
    expect(container.textContent).not.toContain('Deleted');
    const onCopyNotice = vi.fn();
    await act(async () => root.render(<RequestSessionsCard {...props({ onCopyNotice })} />));
    const copy = container.querySelector<HTMLButtonElement>('button[title="root-session-0123456789-abcdefgh"]')!;
    expect(copy.dataset.copyState).toBe('idle');
    await act(async () => copy.click());
    expect(copyTextToClipboard).toHaveBeenCalledWith('root-session-0123456789-abcdefgh');
    expect(copy.dataset.copyState).toBe('copied');
    expect(copy.getAttribute('aria-label')).toContain('Copied session ID:');
    expect(onCopyNotice).toHaveBeenCalledWith('success', 'Copied session ID: root-session-0123456789-abcdefgh');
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

  it('disables load more during requests, keeps rows and exposes retry in place', async () => {
    const next = vi.fn();
    await act(async () => root.render(<RequestSessionsCard {...props({ loadingMore: true, onLoadMore: next })} />));
    const more = Array.from(container.querySelectorAll<HTMLButtonElement>('button')).find((button) => button.textContent === 'Load more')!;
    expect(more.disabled).toBe(true);
    await act(async () => root.render(<RequestSessionsCard {...props({ loadMoreError: 'Network failed', onLoadMore: next })} />));
    expect(container.querySelectorAll('tbody tr')).toHaveLength(1);
    const retry = Array.from(container.querySelectorAll<HTMLButtonElement>('button')).find((button) => button.textContent === 'Retry')!;
    await act(async () => retry.click()); expect(next).toHaveBeenCalledOnce();
    expect(container.querySelector('[role="alert"]')?.textContent).toBe('Network failed');
  });

  it('uses the shared loading/empty/error states and localized labels', async () => {
    await act(async () => root.render(<RequestSessionsCard {...props({ sessions: [], totalCount: 0, loading: true })} />));
    expect(container.textContent).toContain('Loading...');
    expect(container.textContent).not.toContain('0 sessions');
    expect(container.textContent).not.toContain('No sessions in this range');
    await act(async () => root.render(<RequestSessionsCard {...props({ sessions: [], totalCount: 0, loading: false })} />));
    expect(container.textContent).toContain('No sessions in this range');
    await act(async () => root.render(<RequestSessionsCard {...props({ sessions: [], error: 'Unavailable' })} />));
    expect(container.textContent).toContain('Unable to load sessions');
    await act(async () => i18n.changeLanguage('zh'));
    await act(async () => root.render(<RequestSessionsCard {...props({ error: 'COSTS_BUSY', loadMoreError: 'COSTS_BUSY' })} />));
    expect(container.textContent).toContain('费用统计正在更新，请稍后刷新。');
    await act(async () => root.render(<RequestSessionsCard {...props()} />));
    expect(Array.from(container.querySelectorAll('th')).map((item) => item.textContent)).toEqual(['会话', 'API Key', '来源', '模型', '请求', '子代理', '延时', 'Token', '缓存', '成本']);
    expect(container.querySelector('.card-subtitle')).toBeNull();
    expect(container.querySelector('button[aria-label="会话统计说明"]')).not.toBeNull();
    expect(container.textContent).toContain('1 条未计价');
  });
});
