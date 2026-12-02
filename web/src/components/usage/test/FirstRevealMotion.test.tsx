// @vitest-environment happy-dom
import { act, StrictMode } from 'react';
import { createRoot } from 'react-dom/client';
import { afterEach, expect, it, vi } from 'vitest';
import { CountUpText, useFirstRevealGate, useFirstRevealRegistry } from '../FirstRevealMotion';

afterEach(() => { vi.restoreAllMocks(); vi.useRealTimers(); });

it('updates text through animation frames without rendering siblings and settles exactly', async () => {
  globalThis.IS_REACT_ACT_ENVIRONMENT = true;
  let callback: FrameRequestCallback = () => {};
  vi.spyOn(window, 'requestAnimationFrame').mockImplementation((next) => { callback = next; return 1; });
  vi.spyOn(window, 'cancelAnimationFrame').mockImplementation(() => {});
  vi.spyOn(performance, 'now').mockReturnValue(0);
  const sibling = vi.fn(() => <i />);
  const Sibling = sibling;
  const container = document.createElement('div');
  const root = createRoot(container);
  await act(async () => root.render(<><CountUpText active value={100} format={String} /><Sibling /></>));
  expect(container.textContent).toBe('0');
  callback(260);
  expect(Number(container.textContent)).toBeGreaterThan(0);
  callback(520);
  expect(container.textContent).toBe('100');
  expect(sibling).toHaveBeenCalledTimes(1);
  await act(async () => root.unmount());
});

it('renders final values directly when inactive or reduced motion is requested', async () => {
  const container = document.createElement('div');
  const root = createRoot(container);
  vi.spyOn(window, 'matchMedia').mockReturnValue({ matches: true } as MediaQueryList);
  await act(async () => root.render(<CountUpText active value={42} format={String} />));
  expect(container.textContent).toBe('42');
  expect(container.querySelector('[data-count-up]')).toBeNull();
  await act(async () => root.render(<CountUpText value={99} format={String} />));
  expect(container.textContent).toBe('99');
  await act(async () => root.unmount());
});

it('waits for data and never replays after completion across tab changes in StrictMode', async () => {
  vi.useFakeTimers();
  function Harness({ ready, enabled }: { ready: boolean; enabled: boolean }) {
    const registry = useFirstRevealRegistry();
    const active = useFirstRevealGate({ registry, scopeKey: 'overview', ready, enabled });
    return <span>{String(active)}</span>;
  }
  const container = document.createElement('div');
  const root = createRoot(container);
  const render = async (ready: boolean, enabled: boolean) => {
    await act(async () => root.render(<StrictMode><Harness ready={ready} enabled={enabled} /></StrictMode>));
  };
  await render(false, true);
  expect(container.textContent).toBe('false');
  await render(true, true);
  expect(container.textContent).toBe('true');
  await act(async () => vi.advanceTimersByTime(700));
  expect(container.textContent).toBe('false');
  await render(true, false);
  await render(true, true);
  expect(container.textContent).toBe('false');
  await act(async () => root.unmount());
});
