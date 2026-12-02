// @vitest-environment happy-dom
import { act, StrictMode, useState } from 'react';
import { createRoot } from 'react-dom/client';
import { afterEach, expect, it, vi } from 'vitest';
import {
  CountUpText,
  CredentialFirstRevealContext,
  useFirstRevealGate,
  useFirstRevealRegistry,
  type FirstRevealRegistry,
} from '../FirstRevealMotion';
import { CredentialQuotaPanel } from '../credentials/quota/CredentialQuotaPanel';
import quotaStyles from '../credentials/quota/CredentialQuota.module.scss';
import type { CredentialRow } from '../credentials/credentialViewModels';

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
  globalThis.IS_REACT_ACT_ENVIRONMENT = true;
  const container = document.createElement('div');
  const root = createRoot(container);
  const matchMediaSpy = vi.spyOn(window, 'matchMedia').mockReturnValue({ matches: true } as MediaQueryList);
  await act(async () => root.render(<CountUpText active value={42} format={String} />));
  expect(container.textContent).toBe('42');
  expect(container.querySelector('[data-count-up]')).toBeNull();
  matchMediaSpy.mockReturnValue({ matches: false } as MediaQueryList);
  await act(async () => root.render(<CountUpText value={99} format={String} />));
  expect(container.textContent).toBe('99');
  expect(container.querySelector('[data-count-up]')).toBeNull();
  await act(async () => root.unmount());
});

it('settles CountUpText on mid-animation live updates, bypasses non-positive/NaN values, and cancels frames when deactivated', async () => {
  globalThis.IS_REACT_ACT_ENVIRONMENT = true;
  let nextFrame: FrameRequestCallback | null = null;
  vi.spyOn(window, 'matchMedia').mockReturnValue({ matches: false } as MediaQueryList);
  vi.spyOn(window, 'requestAnimationFrame').mockImplementation((cb) => { nextFrame = cb; return 7; });
  const cancelSpy = vi.spyOn(window, 'cancelAnimationFrame').mockImplementation(() => {});
  vi.spyOn(performance, 'now').mockReturnValue(0);
  const container = document.createElement('div');
  const root = createRoot(container);

  await act(async () => root.render(<CountUpText active value={100} format={(n) => String(Math.round(n))} />));
  expect(container.textContent).toBe('0');
  nextFrame!(130);
  expect(Number(container.textContent)).toBeGreaterThan(0);
  expect(Number(container.textContent)).toBeLessThan(100);

  // 动画进行中实时值更新应立即落定到新值，不重头从 0 开始。
  await act(async () => root.render(<CountUpText active value={250} format={(n) => String(Math.round(n))} />));
  expect(container.textContent).toBe('250');

  // 非正数和 NaN 直接输出最终格式化结果，不创建 count-up 节点。
  for (const edge of [0, -5, Number.NaN]) {
    await act(async () => root.render(<CountUpText active value={edge} format={(n) => (Number.isNaN(n) ? 'NaN' : String(n))} />));
    expect(container.querySelector('[data-count-up]')).toBeNull();
    expect(container.textContent).toBe(Number.isNaN(edge) ? 'NaN' : String(edge));
  }

  // active 从 true 切回 false 时应取消在途帧并直接输出目标值。
  cancelSpy.mockClear();
  await act(async () => root.render(<CountUpText active value={80} format={String} />));
  expect(container.textContent).toBe('0');
  await act(async () => root.render(<CountUpText active={false} value={80} format={String} />));
  expect(cancelSpy).toHaveBeenCalled();
  expect(container.querySelector('[data-count-up]')).toBeNull();
  expect(container.textContent).toBe('80');

  await act(async () => root.unmount());
});

it('waits for data and never replays after completion across tab changes in StrictMode', async () => {
  globalThis.IS_REACT_ACT_ENVIRONMENT = true;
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

it('closes immediately on lockSignature change without flashing zero on newly mounted CountUpText or replaying on A->B->A', async () => {
  globalThis.IS_REACT_ACT_ENVIRONMENT = true;
  vi.useFakeTimers();
  vi.spyOn(window, 'matchMedia').mockReturnValue({ matches: false } as MediaQueryList);
  vi.spyOn(window, 'requestAnimationFrame').mockImplementation(() => 1);
  vi.spyOn(window, 'cancelAnimationFrame').mockImplementation(() => {});
  const seenSecondaryOutputs: string[] = [];

  function SecondaryMetric({ active }: { active: boolean }) {
    seenSecondaryOutputs.push(active ? 'active' : 'static');
    return <em data-secondary><CountUpText active={active} value={42} format={String} /></em>;
  }

  function Harness({ lockSignature, showSecondary }: { lockSignature: string; showSecondary: boolean }) {
    const registry = useFirstRevealRegistry();
    const active = useFirstRevealGate({ registry, scopeKey: 'overview', enabled: true, ready: true, lockSignature });
    return (
      <div>
        <span data-gate>{String(active)}</span>
        {showSecondary && <SecondaryMetric active={active} />}
      </div>
    );
  }

  const container = document.createElement('div');
  const root = createRoot(container);
  await act(async () => root.render(<StrictMode><Harness lockSignature="today" showSecondary={false} /></StrictMode>));
  expect(container.querySelector('[data-gate]')?.textContent).toBe('true');

  // 680ms 内切换范围并挂载新指标卡时，同一渲染帧闸门已关闭，新 CountUpText 不闪 0。
  await act(async () => root.render(<StrictMode><Harness lockSignature="7d" showSecondary /></StrictMode>));
  expect(container.querySelector('[data-gate]')?.textContent).toBe('false');
  expect(container.querySelector('[data-secondary]')?.textContent).toBe('42');
  expect(container.querySelector('[data-count-up]')).toBeNull();
  expect(seenSecondaryOutputs).not.toContain('active');

  // 即使马上切回原 lockSignature（A -> B -> A），也不得重播。
  await act(async () => root.render(<StrictMode><Harness lockSignature="today" showSecondary /></StrictMode>));
  expect(container.querySelector('[data-gate]')?.textContent).toBe('false');

  await act(async () => root.unmount());
});

it('archives when ready drops true -> false -> true or tab deactivates early without zero-flash or replay', async () => {
  globalThis.IS_REACT_ACT_ENVIRONMENT = true;
  vi.useFakeTimers();
  vi.spyOn(window, 'matchMedia').mockReturnValue({ matches: false } as MediaQueryList);
  vi.spyOn(window, 'requestAnimationFrame').mockImplementation(() => 1);
  vi.spyOn(window, 'cancelAnimationFrame').mockImplementation(() => {});

  function Harness({
    ready,
    enabled,
    lockSignature,
    mountMetric,
  }: {
    ready: boolean;
    enabled: boolean;
    lockSignature: string;
    mountMetric: boolean;
  }) {
    const registry = useFirstRevealRegistry();
    const active = useFirstRevealGate({ registry, scopeKey: 'realtime', enabled, ready, lockSignature });
    return (
      <div>
        <span data-gate>{String(active)}</span>
        {mountMetric && <strong data-metric><CountUpText active={active} value={88} format={String} /></strong>}
      </div>
    );
  }

  const container = document.createElement('div');
  const root = createRoot(container);
  await act(async () => root.render(<Harness ready enabled lockSignature="15m" mountMetric={false} />));
  expect(container.querySelector('[data-gate]')?.textContent).toBe('true');

  // 680ms 内触发重新加载（ready 回落 false），闸门立即归档。
  await act(async () => root.render(<Harness ready={false} enabled lockSignature="30m" mountMetric={false} />));
  expect(container.querySelector('[data-gate]')?.textContent).toBe('false');

  // 新数据到达（甚至切回原签名）时直接呈现终值，不闪 0 也不重播。
  await act(async () => root.render(<Harness ready enabled lockSignature="15m" mountMetric />));
  expect(container.querySelector('[data-gate]')?.textContent).toBe('false');
  expect(container.querySelector('[data-metric]')?.textContent).toBe('88');
  expect(container.querySelector('[data-count-up]')).toBeNull();

  await act(async () => root.unmount());

  // 提前切走标签页（< 680ms）同样立即归档，再切回不重播。
  const container2 = document.createElement('div');
  const root2 = createRoot(container2);
  await act(async () => root2.render(<Harness ready enabled lockSignature="15m" mountMetric={false} />));
  expect(container2.querySelector('[data-gate]')?.textContent).toBe('true');
  await act(async () => root2.render(<Harness ready enabled={false} lockSignature="15m" mountMetric={false} />));
  await act(async () => root2.render(<Harness ready enabled lockSignature="15m" mountMetric />));
  expect(container2.querySelector('[data-gate]')?.textContent).toBe('false');
  expect(container2.querySelector('[data-metric]')?.textContent).toBe('88');
  await act(async () => root2.unmount());
});

it('ignores stale unmount archive macrotasks after registry.reset() while archiving normal route unmounts', async () => {
  globalThis.IS_REACT_ACT_ENVIRONMENT = true;
  vi.useFakeTimers();

  function Child({ registry }: { registry: FirstRevealRegistry }) {
    const active = useFirstRevealGate({ registry, scopeKey: 'overview', enabled: true, ready: true, lockSignature: 'today' });
    return <span data-gate>{String(active)}</span>;
  }
  function Shell() {
    const registry = useFirstRevealRegistry();
    const [showChild, setShowChild] = useState(true);
    return (
      <div>
        <button type="button" data-logout onClick={() => { registry.reset(); setShowChild(false); }} />
        <button type="button" data-hide onClick={() => setShowChild(false)} />
        <button type="button" data-show onClick={() => setShowChild(true)} />
        {showChild ? <Child registry={registry} /> : null}
      </div>
    );
  }

  const container = document.createElement('div');
  const root = createRoot(container);
  await act(async () => root.render(<Shell />));
  expect(container.querySelector('[data-gate]')?.textContent).toBe('true');

  // 模拟 KeyViewer 登出/401：先调用 reset()，同帧卸载页面，再执行下一宏任务。
  await act(async () => {
    container.querySelector<HTMLButtonElement>('[data-logout]')!.click();
  });
  await act(async () => vi.advanceTimersByTime(10));

  // 新会话重新挂载后应仍可正常获得首次展示。
  await act(async () => {
    container.querySelector<HTMLButtonElement>('[data-show]')!.click();
  });
  expect(container.querySelector('[data-gate]')?.textContent).toBe('true');

  // 未调用 reset() 的常规路由卸载在下一宏任务归档，返回后不再重播。
  await act(async () => {
    container.querySelector<HTMLButtonElement>('[data-hide]')!.click();
  });
  await act(async () => vi.advanceTimersByTime(10));
  await act(async () => {
    container.querySelector<HTMLButtonElement>('[data-show]')!.click();
  });
  expect(container.querySelector('[data-gate]')?.textContent).toBe('false');

  await act(async () => root.unmount());
});

it('latches QuotaBar enter animation across gate close until onAnimationEnd and respects reduced motion', async () => {
  globalThis.IS_REACT_ACT_ENVIRONMENT = true;
  const matchMediaSpy = vi.spyOn(window, 'matchMedia').mockReturnValue({ matches: false } as MediaQueryList);
  const row = {
    identity: { id: '1', identity: 'auth-1', is_deleted: false },
    windowCacheReadRate: null,
    quota: [],
    quotaLoading: false,
    displayQuotas: [{
      key: 'rate_limit.primary_window',
      label: '5h',
      percent: 25,
      barPercent: 75,
      percentKind: 'used',
      status: 'ok',
    }],
  } as unknown as CredentialRow;

  const container = document.createElement('div');
  document.body.appendChild(container);
  const root = createRoot(container);
  try {
    await act(async () => root.render(
      <CredentialFirstRevealContext.Provider value={{ healthFirstReveal: false, quotaFirstReveal: true }}>
        <CredentialQuotaPanel row={row} quotaUsageMode="current" />
      </CredentialFirstRevealContext.Provider>,
    ));
    const fill = () => container.querySelector<HTMLElement>(`.${quotaStyles.credentialQuotaFill}`)!;
    expect(fill().classList.contains(quotaStyles.credentialQuotaFillEnter)).toBe(true);

    // 680ms 闸门关闭后，已在动画中的进度条继续保留入场类直到 onAnimationEnd，不被中途截断。
    await act(async () => root.render(
      <CredentialFirstRevealContext.Provider value={{ healthFirstReveal: false, quotaFirstReveal: false }}>
        <CredentialQuotaPanel row={row} quotaUsageMode="current" />
      </CredentialFirstRevealContext.Provider>,
    ));
    expect(fill().classList.contains(quotaStyles.credentialQuotaFillEnter)).toBe(true);

    await act(async () => {
      fill().dispatchEvent(new Event('animationend', { bubbles: true }));
    });
    expect(fill().classList.contains(quotaStyles.credentialQuotaFillEnter)).toBe(false);

    // 闸门关闭后重新挂载的新行不再播放入场动画。
    await act(async () => root.render(
      <CredentialFirstRevealContext.Provider value={{ healthFirstReveal: false, quotaFirstReveal: false }}>
        <CredentialQuotaPanel key="remounted" row={row} quotaUsageMode="current" />
      </CredentialFirstRevealContext.Provider>,
    ));
    expect(fill().classList.contains(quotaStyles.credentialQuotaFillEnter)).toBe(false);

    // prefers-reduced-motion: reduce 时挂载不附加入场动画类。
    matchMediaSpy.mockReturnValue({ matches: true } as MediaQueryList);
    await act(async () => root.render(
      <CredentialFirstRevealContext.Provider value={{ healthFirstReveal: false, quotaFirstReveal: true }}>
        <CredentialQuotaPanel key="reduced" row={row} quotaUsageMode="current" />
      </CredentialFirstRevealContext.Provider>,
    ));
    expect(fill().classList.contains(quotaStyles.credentialQuotaFillEnter)).toBe(false);
  } finally {
    await act(async () => root.unmount());
    container.remove();
  }
});
