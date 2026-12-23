// @vitest-environment happy-dom

import React, { act } from 'react';
import { createRoot } from 'react-dom/client';
import { describe, expect, it, vi } from 'vitest';
import { RequestEventsTestCard } from './requestEventsFixtures';
import type { RequestEventColumnId } from '../requestEventColumns';
import type { UsageEvent } from '@/lib/types';

const clientIP = '2001:0db8:85a3:0000:0000:8a2e:0370:7334';
const xForwardedFor = '192.0.2.1, 198.51.100.2, 203.0.113.3, 198.51.100.4';
const userAgent = 'Codex Desktop/0.146.0-alpha.3.1 (Mac OS 26.5.2; arm64) unknown (Codex Desktop; 26.721.81911)';

const baseEvent: UsageEvent = {
  id: '101',
  timestamp: '2026-07-29T02:00:00.000Z',
  api_key: 'Production Key',
  model: 'gpt-5',
  source: 'Provider A',
  source_raw: 'source-a',
  source_type: 'openai',
  auth_index: '1',
  failed: false,
  latency_ms: 120,
  ttft_ms: 45,
  speed_tps: 30,
  client_ip: clientIP,
  x_forwarded_for: xForwardedFor,
  user_agent: userAgent,
  tokens: {
    input_tokens: 100,
    output_tokens: 60,
    reasoning_tokens: 20,
    cache_read_tokens: 20,
    cache_creation_tokens: 0,
    total_tokens: 200,
  },
  cost_usd: 0.1234,
  cost_available: true,
  pricing_style: 'openai',
};

const renderCardElement = (events: UsageEvent[], columns: RequestEventColumnId[] = ['client_ip', 'x_forwarded_for', 'user_agent']) => (
  <RequestEventsTestCard
    events={events}
    modelOptions={['gpt-5']}
    sourceOptions={[{ value: 'source-a', label: 'Provider A' }]}
    visibleColumnIds={columns}
    onVisibleColumnIdsChange={vi.fn()}
    columnOrder={columns}
  />
);

const mountCard = async (events: UsageEvent[], columns?: RequestEventColumnId[]) => {
  globalThis.IS_REACT_ACT_ENVIRONMENT = true;
  const container = document.createElement('div');
  document.body.appendChild(container);
  const root = createRoot(container);
  await act(async () => root.render(renderCardElement(events, columns)));
  return {
    container,
    setColumns: (next: RequestEventColumnId[]) => act(async () => root.render(renderCardElement(events, next))),
    unmount: async () => {
      await act(async () => root.unmount());
      container.remove();
    },
  };
};

describe('RequestEventsDetailsCard client metadata columns', () => {
  it('keeps the client icon and its tooltip with the timestamp when columns move or hide', async () => {
    const mounted = await mountCard([
      { ...baseEvent, client: { id: 'codex', name: 'Codex Desktop' } },
      { ...baseEvent, id: '102', client: null, user_agent: null },
    ], ['user_agent', 'timestamp']);
    const tooltip = () => document.body.querySelector('[role="tooltip"]:not([aria-hidden="true"])');
    try {
      const cells = mounted.container.querySelectorAll('tbody td:nth-child(2)');
      const icon = cells[0].querySelector<HTMLElement>('[role="img"][aria-label="Codex Desktop"]')!;
      expect(icon).not.toBeNull();
      expect(icon.querySelector('[data-provider-brand-icon="codex"]')).not.toBeNull();
      expect(icon.closest('[title]')).toBeNull();
      expect(cells[0].textContent).toBe('02:00:002026/07/29');
      expect(cells[0].querySelector('[title]')?.getAttribute('title')).toBe(baseEvent.timestamp);
      expect(cells[1].querySelector('[role="img"]')?.getAttribute('aria-label')).toBe('Unknown client');
      await act(async () => icon.dispatchEvent(new MouseEvent('mouseover', { bubbles: true })));
      expect(tooltip()?.textContent).toBe('Codex Desktop');
      await act(async () => icon.dispatchEvent(new MouseEvent('mouseout', { bubbles: true })));
      expect(tooltip()).toBeNull();
      await act(async () => icon.focus());
      expect(tooltip()?.textContent).toBe('Codex Desktop');
      await act(async () => { icon.closest('[data-virtualized]')!.dispatchEvent(new Event('scroll')); });
      expect(tooltip()).toBeNull();
      expect(document.activeElement).toBe(icon);
      // 虚拟列表在滚动停止 150ms 后还会更新一次，卸载时不取消。等它触发，避免落到环境销毁之后。
      await act(async () => { await new Promise(resolve => setTimeout(resolve, 160)); });
      await act(async () => icon.dispatchEvent(new MouseEvent('mouseover', { bubbles: true })));
      expect(tooltip()?.textContent).toBe('Codex Desktop');
      await mounted.setColumns(['user_agent']);
      expect(tooltip()).toBeNull();
      expect(mounted.container.querySelector('tbody [aria-label="Codex Desktop"]')).toBeNull();
      expect(mounted.container.querySelector('tbody td')?.getAttribute('aria-label')).toBe(userAgent);
    } finally {
      await mounted.unmount();
    }
  });

  it('limits displayed metadata and exposes complete raw values to keyboard users and tooltips', async () => {
    const mounted = await mountCard([baseEvent]);

    try {
      const cells = Array.from(mounted.container.querySelectorAll('tbody td'));
      expect(cells.map((cell) => cell.textContent)).toEqual([
        clientIP,
        `${Array.from(xForwardedFor).slice(0, 48).join('')}...`,
        `${Array.from(userAgent).slice(0, 48).join('')}...`,
      ]);
      expect(cells.every((cell) => cell.getAttribute('title') === null)).toBe(true);
      for (const [cell, rawValue] of cells.map((cell, index) => (
        [cell, [clientIP, xForwardedFor, userAgent][index]] as const
      ))) {
        expect(cell.tabIndex).toBe(0);
        expect(cell.getAttribute('aria-label')).toBe(rawValue);

        await act(async () => {
          cell.dispatchEvent(new MouseEvent('mouseover', { bubbles: true }));
        });
        const tooltip = document.body.querySelector('[role="tooltip"]:not([aria-hidden="true"])');
        expect(tooltip?.textContent).toBe(rawValue);

        await act(async () => {
          cell.dispatchEvent(new MouseEvent('mouseout', { bubbles: true }));
        });
        expect(document.body.querySelector('[role="tooltip"]:not([aria-hidden="true"])')).toBeNull();
      }
    } finally {
      await mounted.unmount();
    }
  });

  it.each([userAgent, 'Short Agent'])('copies the full User-Agent: %s', async (value) => {
    const writeText = vi.fn().mockResolvedValue(undefined);
    vi.stubGlobal('navigator', { clipboard: { writeText } });
    const mounted = await mountCard([{ ...baseEvent, user_agent: value }]);
    try {
      const cells = mounted.container.querySelectorAll('tbody td');
      expect(cells[0].querySelector('button')).toBeNull();
      expect(cells[1].querySelector('button')).toBeNull();
      const button = cells[2].querySelector('button')!;
      expect(button).not.toBeNull();
      expect(button.querySelector('svg')?.getAttribute('width')).toBe('1em');
      await act(async () => button.click());
      expect(writeText).toHaveBeenCalledExactlyOnceWith(value);
      expect(button.getAttribute('aria-label')).toBe('User Agent copied');
    } finally {
      await mounted.unmount();
      vi.unstubAllGlobals();
    }
  });

  it('reports a failed copy without losing the displayed User-Agent', async () => {
    vi.stubGlobal('navigator', { clipboard: { writeText: vi.fn().mockRejectedValue(new Error('blocked')) } });
    const mounted = await mountCard([baseEvent]);
    try {
      const cell = mounted.container.querySelectorAll('tbody td')[2];
      const button = cell.querySelector('button')!;
      await act(async () => button.click());
      expect(button.getAttribute('aria-label')).toBe('Unable to copy User Agent');
      expect(cell.getAttribute('aria-label')).toBe(userAgent);
    } finally {
      await mounted.unmount();
      vi.unstubAllGlobals();
    }
  });

  it('does not attach a tooltip target to missing metadata', async () => {
    const mounted = await mountCard([{
      ...baseEvent,
      client_ip: null,
      x_forwarded_for: null,
      user_agent: null,
    }]);

    try {
      const cells = Array.from(mounted.container.querySelectorAll<HTMLTableCellElement>('tbody td'));
      expect(cells.map((cell) => cell.textContent)).toEqual(['-', '-', '-']);
      expect(cells.every((cell) => cell.tabIndex === -1)).toBe(true);
      expect(mounted.container.querySelector('tbody button')).toBeNull();

      await act(async () => {
        cells[0].dispatchEvent(new MouseEvent('mouseover', { bubbles: true }));
      });
      expect(document.body.querySelector('[role="tooltip"]:not([aria-hidden="true"])')).toBeNull();
    } finally {
      await mounted.unmount();
    }
  });
});
