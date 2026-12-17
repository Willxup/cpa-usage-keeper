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
  const host = document.createElement('div');
  const root = createRoot(host);
  try {
    await act(async () => root.render(<InsightTrend data={data} metric={metric} rows={data.models} />));
    const plot = host.querySelector<HTMLElement>('[role="group"]')!;
    vi.spyOn(plot, 'getBoundingClientRect').mockReturnValue(new DOMRect(20, 0, 500, 200));
    // 横轴 94% 处最近的折线点与指针所在的柱子分别对应相邻两天。
    const pointer = { clientX: 490, bubbles: true, pointerType: 'mouse' };
    for (const type of ['pointermove', 'click']) {
      await act(async () => { plot.dispatchEvent(new PointerEvent(type, pointer)); });
      expect(plot.querySelector('[role="status"]')?.textContent).toContain(expected);
    }
  } finally {
    await act(async () => root.unmount());
    vi.restoreAllMocks();
  }
});
