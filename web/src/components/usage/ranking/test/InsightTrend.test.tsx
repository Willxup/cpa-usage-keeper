// @vitest-environment happy-dom
import { act } from 'react';
import { createRoot } from 'react-dom/client';
import { expect, it, vi } from 'vitest';
import '@/i18n';
import { InsightTrend } from '../InsightTrend';
import { parseInsights } from '../insights';
import { insightsSample } from './insightsSample';

globalThis.IS_REACT_ACT_ENVIRONMENT = true;

it.each([
  ['cache', '2026-12-10'],
  ['cost', '2026-12-10'],
  ['usage', '2026-12-11'],
] as const)('keeps the same %s date when clicking at the hovered position', async (metric, expected) => {
  const data = parseInsights(insightsSample('day'), 'day');
  const host = document.body.appendChild(document.createElement('div'));
  const root = createRoot(host);
  try {
    await act(async () => root.render(<InsightTrend data={data} metric={metric} rows={data.models} />));
    const plot = host.querySelector<HTMLElement>('[role="group"]')!;
    vi.spyOn(plot, 'getBoundingClientRect').mockReturnValue(new DOMRect(20, 0, 500, 200));
    // 横轴 94% 处最近的折线点与指针所在的柱子分别对应相邻两天。
    const pointer = { clientX: 490, bubbles: true, pointerType: 'mouse' };
    const tooltip = () => plot.querySelector('[role="status"]')?.textContent;
    await act(async () => { plot.dispatchEvent(new PointerEvent('pointermove', pointer)); });
    expect(tooltip()).toContain(expected);
    // 首次按下鼠标会先聚焦，松开后才触发 click；两步间不能跳回第一天。
    await act(async () => plot.focus());
    expect(tooltip()).toContain(expected);
    await act(async () => { plot.dispatchEvent(new PointerEvent('click', pointer)); });
    expect(tooltip()).toContain(expected);

    // 失焦后再通过键盘进入，没有悬停读数时仍从第一天开始。
    await act(async () => plot.blur());
    expect(tooltip()).toBeUndefined();
    await act(async () => plot.focus());
    expect(tooltip()).toContain(data.starts[0]);
  } finally {
    await act(async () => root.unmount());
    host.remove();
    vi.restoreAllMocks();
  }
});
