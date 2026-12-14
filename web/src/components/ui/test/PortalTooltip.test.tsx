// @vitest-environment happy-dom

import React, { act, useRef, type ReactNode } from 'react';
import { createRoot } from 'react-dom/client';
import { describe, expect, it, vi } from 'vitest';
import { PortalTooltip, usePortalTooltip, useTooltipDismiss, type PortalTooltipContent } from '../PortalTooltip';

function TooltipHarness({
  lines,
  trackAnchor = false,
  className,
}: {
  lines: PortalTooltipContent;
  trackAnchor?: boolean;
  className?: string;
}) {
  const { tooltip, showOnMouseEnter, hideOnMouseLeave, showOnFocus, hideOnBlur, dismiss } = usePortalTooltip({ trackAnchor });
  return (
    <>
      <button
        type="button"
        data-tooltip-anchor="true"
        onMouseEnter={(event) => showOnMouseEnter(lines, event.currentTarget)}
        onMouseLeave={(event) => hideOnMouseLeave(event.currentTarget)}
        onFocus={(event) => showOnFocus(lines, event.currentTarget)}
        onBlur={(event) => hideOnBlur(event.currentTarget)}
        onKeyDown={(event) => { if (event.key === 'Escape') dismiss(); }}
      >
        anchor
      </button>
      <PortalTooltip tooltip={tooltip} className={className} />
    </>
  );
}

describe('PortalTooltip positioning', () => {
  it.each([false, true])('tracks layout-only movement only when opted in (%s), and stops on dismissal/unmount', async (trackAnchor) => {
    globalThis.IS_REACT_ACT_ENVIRONMENT = true;
    const container = document.createElement('div');
    document.body.appendChild(container);
    const root = createRoot(container);
    const frames = new Map<number, FrameRequestCallback>();
    let nextFrame = 0;
    const requestFrame = vi.spyOn(window, 'requestAnimationFrame').mockImplementation(callback => {
      frames.set(++nextFrame, callback);
      return nextFrame;
    });
    const cancelFrame = vi.spyOn(window, 'cancelAnimationFrame').mockImplementation(id => { frames.delete(id); });
    let anchorRect = new DOMRect(200, 200, 40, 20);
    const getRect = vi.spyOn(HTMLElement.prototype, 'getBoundingClientRect').mockImplementation(function () {
      return this.hasAttribute('data-tooltip-anchor') ? anchorRect : new DOMRect(0, 0, 120, 30);
    });
    const tick = async () => {
      await act(async () => {
        const pending = [...frames.values()];
        frames.clear();
        pending.forEach(callback => callback(0));
      });
    };
    const tooltip = () => document.body.querySelector<HTMLDivElement>('[role="tooltip"]');
    try {
      await act(async () => root.render(<TooltipHarness lines={['Account A reset']} trackAnchor={trackAnchor} />));
      expect(frames.size).toBe(0);
      const anchor = container.querySelector<HTMLButtonElement>('button')!;
      await act(async () => anchor.focus());
      await tick();
      expect(tooltip()?.style.left).toBe('220px');
      expect(tooltip()?.style.top).toBe('230px');
      // 模拟后台重排，只有坐标改变，不派发鼠标、滚动或窗口事件。
      anchorRect = new DOMRect(500, 300, 40, 20);
      await tick();
      expect(document.activeElement).toBe(anchor);
      expect(tooltip()?.textContent).toBe('Account A reset');
      expect(tooltip()?.style.left).toBe(trackAnchor ? '520px' : '220px');
      expect(tooltip()?.style.top).toBe(trackAnchor ? '330px' : '230px');
      await act(async () => anchor.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true })));
      expect(tooltip()).toBeNull();
      expect(frames.size).toBe(0);
      await tick();
      expect(tooltip()).toBeNull();
      await act(async () => { anchor.blur(); anchor.focus(); });
      expect(frames.size).toBe(trackAnchor ? 1 : 0);
      await act(async () => anchor.blur());
      expect(tooltip()).toBeNull();
      expect(frames.size).toBe(0);
      await act(async () => anchor.focus());
    } finally {
      await act(async () => root.unmount());
      container.remove();
      expect(frames.size).toBe(0);
      getRect.mockRestore();
      requestFrame.mockRestore();
      cancelFrame.mockRestore();
    }
  });

  it('moves a multi-line tooltip above the anchor when its measured height does not fit below', async () => {
    globalThis.IS_REACT_ACT_ENVIRONMENT = true;
    const container = document.createElement('div');
    document.body.appendChild(container);
    const root = createRoot(container);
    const anchorRect = new DOMRect(300, 656, 40, 20);
    const tooltipRect = new DOMRect(0, 0, 180, 95);
    const defaultRect = new DOMRect(0, 0, 0, 0);
    const getBoundingClientRect = vi.spyOn(HTMLElement.prototype, 'getBoundingClientRect')
      .mockImplementation(function getRect() {
        if (this.getAttribute('data-tooltip-anchor') === 'true') return anchorRect;
        if (this.getAttribute('role') === 'tooltip') return tooltipRect;
        return defaultRect;
      });

    try {
      await act(async () => root.render(
        <TooltipHarness lines={['Total Tokens: 200', 'Input: 100', 'Output: 60', 'Reasoning: 20']} />
      ));

      const anchor = container.querySelector('[data-tooltip-anchor="true"]')!;
      await act(async () => {
        anchor.dispatchEvent(new MouseEvent('mouseover', { bubbles: true }));
      });

      const tooltip = document.body.querySelector<HTMLDivElement>('[role="tooltip"]')!;
      expect(tooltip.style.top).toBe('646px');
      expect(tooltip.style.transform).toBe('translate(-50%, -100%)');
    } finally {
      getBoundingClientRect.mockRestore();
      await act(async () => root.unmount());
      container.remove();
    }
  });

  it('keeps default lines and remeasures custom content changes and resizes', async () => {
    globalThis.IS_REACT_ACT_ENVIRONMENT = true;
    const container = document.createElement('div');
    document.body.appendChild(container);
    const root = createRoot(container);
    const anchorTop = window.innerHeight - 220;
    const state = { lines: ['First line', 'Second line'], x: 160, y: anchorTop + 30, placement: 'below' as const, anchorTop, anchorBottom: anchorTop + 20 };
    let height = 30;
    let resize: (() => void) | undefined;
    const disconnect = vi.fn();
    class TestResizeObserver {
      constructor(callback: ResizeObserverCallback) { resize = () => callback([], this as unknown as ResizeObserver); }
      observe() {}
      disconnect() { disconnect(); }
    }
    vi.stubGlobal('ResizeObserver', TestResizeObserver);
    const getBoundingClientRect = vi.spyOn(HTMLElement.prototype, 'getBoundingClientRect')
      .mockImplementation(function getRect() { return this.getAttribute('role') === 'tooltip' ? new DOMRect(0, 0, 180, height) : new DOMRect(); });
    const tooltip = () => document.body.querySelector<HTMLDivElement>('[role="tooltip"]')!;
    try {
      await act(async () => root.render(<PortalTooltip tooltip={state} />));
      expect([...tooltip().children].map(child => [child.tagName, child.textContent])).toEqual([['SPAN', 'First line'], ['SPAN', 'Second line']]);
      expect(tooltip().style.top).toBe(`${anchorTop + 30}px`);

      height = 220;
      await act(async () => root.render(<PortalTooltip tooltip={state}><strong>Long model name</strong><span>Custom values</span></PortalTooltip>));
      expect(tooltip().querySelector('strong')?.textContent).toBe('Long model name');
      expect(tooltip().textContent).not.toContain('First line');
      expect(tooltip().style.top).toBe(`${anchorTop - 10}px`);
      expect(tooltip().style.transform).toBe('translate(-50%, -100%)');

      height = 30;
      await act(async () => resize?.());
      expect(tooltip().style.top).toBe(`${anchorTop + 30}px`);
      expect(tooltip().style.transform).toBe('translateX(-50%)');
    } finally {
      await act(async () => root.unmount());
      container.remove();
      expect(disconnect).toHaveBeenCalled();
      getBoundingClientRect.mockRestore();
      vi.unstubAllGlobals();
    }
  });

  it('supports rich ReactNode content directly from usePortalTooltip and forwards className', async () => {
    globalThis.IS_REACT_ACT_ENVIRONMENT = true;
    const container = document.createElement('div');
    document.body.appendChild(container);
    const root = createRoot(container);
    const richContent: ReactNode = (
      <div data-rich="true">
        <strong>Expires soon</strong>
        <em>2026-12-01</em>
      </div>
    );

    try {
      await act(async () => root.render(<TooltipHarness lines={richContent} className="custom-tooltip" />));
      const anchor = container.querySelector<HTMLButtonElement>('[data-tooltip-anchor="true"]')!;
      await act(async () => anchor.focus());

      const rendered = document.body.querySelector<HTMLDivElement>('[role="tooltip"]')!;
      expect(rendered.classList.contains('custom-tooltip')).toBe(true);
      expect(rendered.querySelector('[data-rich="true"] strong')?.textContent).toBe('Expires soon');
      expect(rendered.querySelector('[data-rich="true"] em')?.textContent).toBe('2026-12-01');
    } finally {
      await act(async () => root.unmount());
      container.remove();
    }
  });
});

function DismissHarness({ enabled = true, outsideCapture }: { enabled?: boolean; outsideCapture?: boolean }) {
  const anchorRef = useRef<HTMLButtonElement>(null);
  const { tooltip, showOnMouseEnter, dismiss } = usePortalTooltip();
  useTooltipDismiss({
    open: enabled && tooltip !== null,
    dismiss,
    outsidePointer: outsideCapture === undefined ? undefined : { anchorRef, capture: outsideCapture },
  });
  return (
    <>
      <button ref={anchorRef} type="button" data-tooltip-anchor="true" onMouseEnter={(event) => showOnMouseEnter(['Resets at 12:00'], event.currentTarget)}>anchor</button>
      <span data-outside="true">outside</span>
      <button type="button" data-stops-pointer="true" onPointerDown={(event) => event.stopPropagation()}>tab</button>
      {/* 禁用时也渲染浮层，用它仍在来证明 Escape 没有被拦截。 */}
      <PortalTooltip tooltip={tooltip} />
    </>
  );
}

function DismissProbe({ dismiss }: { dismiss: () => boolean }) {
  useTooltipDismiss({ open: true, dismiss });
  return null;
}

describe('useTooltipDismiss', () => {
  const tooltip = () => document.body.querySelector('[role="tooltip"]');
  const press = (target: Element, type: 'keydown' | 'pointerdown', key = 'Escape') => {
    const event = type === 'keydown'
      ? new KeyboardEvent('keydown', { key, bubbles: true, cancelable: true })
      : new PointerEvent('pointerdown', { bubbles: true, cancelable: true });
    act(() => { target.dispatchEvent(event); });
    return event;
  };
  const mount = async (element: ReactNode) => {
    globalThis.IS_REACT_ACT_ENVIRONMENT = true;
    const container = document.createElement('div');
    document.body.appendChild(container);
    const root = createRoot(container);
    // 模拟抽屉 Modal：在 document 冒泡阶段接收按键，记录哪些键传到了父层。
    const parentKeys: string[] = [];
    const recordParentKey = (event: KeyboardEvent) => { parentKeys.push(event.key); };
    document.addEventListener('keydown', recordParentKey);
    await act(async () => root.render(element));
    const query = (selector: string) => container.querySelector(selector)!;
    const render = (next: ReactNode) => act(async () => root.render(next));
    const cleanup = async () => {
      document.removeEventListener('keydown', recordParentKey);
      await act(async () => root.unmount());
      container.remove();
    };
    return { query, parentKeys, render, cleanup };
  };

  it('closes only the hovered tooltip on Escape, passes other keys through, then lets the next Escape reach the parent', async () => {
    const { query, parentKeys, cleanup } = await mount(<DismissHarness />);
    try {
      // 仅悬停打开且焦点不在锚点上，失焦和锚点自身的按键处理都无法关闭提示。
      act(() => { query('[data-tooltip-anchor]').dispatchEvent(new MouseEvent('mouseover', { bubbles: true })); });
      expect(tooltip()?.textContent).toBe('Resets at 12:00');
      // 未启用 outsidePointer 时外部按下不关闭提示。
      press(query('[data-outside]'), 'pointerdown');
      expect(tooltip()).not.toBeNull();
      // 提示打开时，Escape 以外的按键（如 Tab 移动焦点）照常放行，也不关闭提示。
      const tab = press(query('[data-stops-pointer]'), 'keydown', 'Tab');
      expect(tab.defaultPrevented).toBe(false);
      expect(tooltip()).not.toBeNull();
      expect(parentKeys).toEqual(['Tab']);

      const first = press(query('[data-stops-pointer]'), 'keydown');
      expect(tooltip()).toBeNull();
      expect(first.defaultPrevented).toBe(true);
      expect(parentKeys).toEqual(['Tab']);

      const second = press(query('[data-stops-pointer]'), 'keydown');
      expect(second.defaultPrevented).toBe(false);
      expect(parentKeys).toEqual(['Tab', 'Escape']);
    } finally {
      await cleanup();
    }
  });

  it('stops intercepting Escape once an open tooltip becomes disabled', async () => {
    const { query, parentKeys, render, cleanup } = await mount(<DismissHarness />);
    try {
      act(() => { query('[data-tooltip-anchor]').dispatchEvent(new MouseEvent('mouseover', { bubbles: true })); });
      expect(tooltip()).not.toBeNull();
      // 模拟抽屉开始关闭：提示状态仍在，但启用时已注册的 Escape 监听必须随禁用移除。
      await render(<DismissHarness enabled={false} />);
      expect(tooltip()).not.toBeNull();

      const event = press(query('[data-stops-pointer]'), 'keydown');
      expect(event.defaultPrevented).toBe(false);
      expect(parentKeys).toEqual(['Escape']);
      expect(tooltip()).not.toBeNull();
    } finally {
      await cleanup();
    }
  });

  it('lets Escape reach the parent when dismiss reports nothing was closed', async () => {
    const dismiss = vi.fn(() => false);
    const { query, parentKeys, cleanup } = await mount(<><span data-target="true" /><DismissProbe dismiss={dismiss} /></>);
    try {
      const event = press(query('[data-target]'), 'keydown');
      expect(dismiss).toHaveBeenCalledTimes(1);
      expect(event.defaultPrevented).toBe(false);
      expect(parentKeys).toEqual(['Escape']);
    } finally {
      await cleanup();
    }
  });

  it.each([true, false])('closes on outside pointerdown, ignores the anchor, and honors capture=%s for stopped pointerdowns', async (capture) => {
    const { query, cleanup } = await mount(<DismissHarness outsideCapture={capture} />);
    try {
      act(() => { query('[data-tooltip-anchor]').dispatchEvent(new MouseEvent('mouseover', { bubbles: true })); });
      press(query('[data-tooltip-anchor]'), 'pointerdown');
      expect(tooltip()).not.toBeNull();

      // 捕获阶段先于控件自身的 stopPropagation；冒泡阶段则收不到被阻止的按下。
      press(query('[data-stops-pointer]'), 'pointerdown');
      expect(tooltip() === null).toBe(capture);

      press(query('[data-outside]'), 'pointerdown');
      expect(tooltip()).toBeNull();
    } finally {
      await cleanup();
    }
  });
});
