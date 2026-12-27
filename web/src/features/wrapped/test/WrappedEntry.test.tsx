// @vitest-environment happy-dom
import { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { fetchReviewHighlights, fetchReviewSummary } from '../api';
import { createPlayer } from '../player/player';
import { WrappedEntry } from '../WrappedEntry';
import { highlights, summary } from './fixtures';

globalThis.IS_REACT_ACT_ENVIRONMENT = true;
vi.mock('react-i18next', () => ({ useTranslation: () => ({ i18n: { language: 'en' } }) }));
vi.mock('@/i18n', () => ({ isSupportedLanguage: () => true }));
vi.mock('../api', () => ({ fetchReviewSummary: vi.fn(), fetchReviewHighlights: vi.fn() }));
// 播放器依赖 WebGL 和画布，这里只验证它何时创建、更新和销毁。
vi.mock('../player/player', () => ({ createPlayer: vi.fn() }));

describe('WrappedEntry', () => {
  let container: HTMLDivElement;
  let root: Root;
  const player = { update: vi.fn(), destroy: vi.fn() };
  const render = () => act(async () => root.render(<WrappedEntry className="icon" dotClassName="dot" />));
  const entry = () => container.querySelector<HTMLButtonElement>('button.icon')!;
  const dialog = () => document.querySelector('dialog');
  const click = (text: string) => act(async () => [...document.querySelectorAll('button')].find((button) => button.textContent === text)!.click());

  beforeEach(() => {
    vi.clearAllMocks();
    vi.useFakeTimers({ now: Date.UTC(2026, 11, 28), toFake: ['Date'] });
    window.localStorage.clear();
    vi.mocked(createPlayer).mockReturnValue(player);
    vi.mocked(fetchReviewSummary).mockResolvedValue(summary());
    vi.mocked(fetchReviewHighlights).mockResolvedValue(highlights());
    container = document.createElement('div');
    document.body.append(container);
    root = createRoot(container);
  });
  afterEach(async () => {
    await act(async () => root.unmount());
    vi.useRealTimers();
    document.body.replaceChildren();
  });

  it('highlights the unopened gift without fetching and remembers the first visit', async () => {
    await render();
    expect(fetchReviewSummary).not.toHaveBeenCalled();
    expect(fetchReviewHighlights).not.toHaveBeenCalled();
    expect(entry().classList.contains('kw-gift-unseen')).toBe(true);
    expect(container.querySelector('.dot')).not.toBeNull();
    await act(async () => entry().click());
    expect(fetchReviewSummary).toHaveBeenCalledWith(2026, expect.any(AbortSignal));
    expect(entry().classList.contains('kw-gift-unseen')).toBe(false);
    expect(container.querySelector('.dot')).toBeNull();
    expect(window.localStorage.getItem('cpa-usage-keeper-wrapped-2026-seen')).toBe('1');

    await act(async () => root.render(null));
    await render();
    expect(entry().classList.contains('kw-gift-unseen')).toBe(false);
    expect(container.querySelector('.dot')).toBeNull();
  });

  it('disappears after January', async () => {
    vi.setSystemTime(Date.UTC(2027, 1, 1));
    await render();
    expect(entry()).toBeNull();
  });

  it('starts with the summary and adds late highlights without starting over', async () => {
    let arrive!: (value: ReturnType<typeof highlights>) => void;
    vi.mocked(fetchReviewHighlights).mockReturnValue(new Promise((resolve) => { arrive = resolve; }));
    await render();
    await act(async () => entry().click());
    expect(vi.mocked(createPlayer).mock.calls[0][1].review.concurrency).toBeNull();
    await act(async () => arrive(highlights()));
    expect(createPlayer).toHaveBeenCalledTimes(1);
    expect(player.destroy).not.toHaveBeenCalled();
    expect(player.update.mock.calls.at(-1)![0].concurrency.peak).toBe(60);
  });

  it('plays without highlights when they cannot be loaded', async () => {
    vi.mocked(fetchReviewHighlights).mockRejectedValue(new Error('scan failed'));
    await render();
    await act(async () => entry().click());
    expect(createPlayer).toHaveBeenCalledTimes(1);
    expect(document.querySelector('[role="alert"]')).toBeNull();
  });

  it('offers a retry when the summary fails', async () => {
    vi.mocked(fetchReviewSummary).mockRejectedValueOnce(new Error('offline'));
    await render();
    await act(async () => entry().click());
    expect(document.querySelector('[role="alert"]')?.textContent).toContain('could not be loaded');
    await click('Retry');
    expect(createPlayer).toHaveBeenCalledTimes(1);
  });

  it('says so when the year has no usage', async () => {
    vi.mocked(fetchReviewSummary).mockResolvedValue(summary({ days: 0, models: [], activity: [], months: [] }));
    await render();
    await act(async () => entry().click());
    expect(document.querySelector('[role="status"]')?.textContent).toContain('No usage this year yet');
    expect(createPlayer).not.toHaveBeenCalled();
  });

  it('closes when the backdrop is pressed but not when the content is', async () => {
    await render();
    await act(async () => entry().click());
    const press = (target: Element) => act(async () => { target.dispatchEvent(new MouseEvent('mousedown', { bubbles: true })); });
    await press(dialog()!.firstElementChild!);
    expect(dialog()).not.toBeNull();
    await press(dialog()!);
    expect(dialog()).toBeNull();
  });

  it('releases the player and cancels loading when closed', async () => {
    await render();
    await act(async () => entry().click());
    const signal = vi.mocked(fetchReviewSummary).mock.calls[0][1];
    await act(async () => vi.mocked(createPlayer).mock.calls[0][1].onClose());
    expect(player.destroy).toHaveBeenCalledTimes(1);
    expect(signal.aborted).toBe(true);
    expect(dialog()).toBeNull();
  });
});
