// @vitest-environment happy-dom
import { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { SessionComposition } from '../SessionComposition';
import type { UsageSessionSource } from '@/lib/types';
import i18n from '@/i18n';
globalThis.IS_REACT_ACT_ENVIRONMENT = true;
const items: UsageSessionSource[] = [
  { id: '1', source: 'Top source', source_type: 'claude', total_tokens: 75, record_count: 2 },
  { id: '2', source: 'Deleted source without marker', source_type: 'codex', total_tokens: 25, record_count: 1 },
];

describe('session local composition popover', () => {
  let container: HTMLDivElement;
  let root: Root;
  beforeEach(async () => { await i18n.changeLanguage('en'); container = document.createElement('div'); document.body.append(container); root = createRoot(container); });
  afterEach(async () => { await act(async () => root.unmount()); container.remove(); vi.restoreAllMocks(); });
  const trigger = () => container.querySelector<HTMLButtonElement>('button')!;
  const panel = () => document.querySelector<HTMLElement>('[data-session-composition]');
  const open = async () => { await act(async () => trigger().click()); };

  it('shows a single identity without disclosure; multi-item top matches the first composition item', async () => {
    await act(async () => root.render(<SessionComposition kind="source" items={items.slice(0, 1)} totalTokens={100} />));
    expect(container.textContent).toBe('Top source');
    expect(trigger()).toBeNull();
    await act(async () => root.render(<SessionComposition kind="source" items={items} totalTokens={100} />));
    expect(trigger().textContent).toBe('Top source+1');
    await open();
    expect(panel()?.getAttribute('aria-modal')).toBe('false');
    expect(panel()?.textContent).not.toContain('Source · 2 items');
    expect(Array.from(panel()!.querySelectorAll('li')).map((item) => item.textContent)).toEqual([
      expect.stringContaining('Top source'), expect.stringContaining('Deleted source without marker'),
    ]);
    expect(panel()?.textContent).toContain('75.00%');
    expect(panel()?.textContent).toContain('25.00%');
    expect(panel()!.querySelectorAll('[data-provider-brand-icon]')).toHaveLength(2);
  });

  it('closes on Escape and restores focus, supports touch/outside closing and focus leave', async () => {
    await act(async () => root.render(<SessionComposition kind="source" items={items} totalTokens={100} />));
    await open();
    expect(document.activeElement).toBe(panel()!.querySelector('[data-menu-scroll-viewport]'));
    expect((document.activeElement as HTMLElement).tabIndex).toBe(0);
    await act(async () => panel()!.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true })));
    expect(panel()).toBeNull();
    expect(document.activeElement).toBe(trigger());
    await open();
    await act(async () => document.activeElement!.dispatchEvent(new KeyboardEvent('keydown', { key: 'Tab', bubbles: true })));
    expect(panel()).toBeNull();
    expect(document.activeElement).toBe(trigger());
    await open();
    await act(async () => document.body.dispatchEvent(new PointerEvent('pointerdown', { pointerType: 'touch', bubbles: true })));
    expect(panel()).toBeNull();
    await open();
    const outside = document.createElement('button'); document.body.append(outside);
    await act(async () => outside.focus());
    expect(panel()).toBeNull(); outside.remove();
  });

  it('displays all model items and aliases locally; zero denominator has no fabricated percentages', async () => {
    const models = Array.from({ length: 80 }, (_, i) => ({ model: `request-model-${i}`, model_alias: i === 0 ? 'Original alias' : '', total_tokens: 0, record_count: 1 }));
    await act(async () => root.render(<SessionComposition kind="model" items={models} totalTokens={0} />));
    expect(trigger().textContent).toContain('request-model-0Original alias+79');
    await open();
    expect(panel()!.querySelectorAll('li')).toHaveLength(80);
    expect(panel()!.textContent).toContain('request-model-79');
    expect(panel()!.textContent).not.toContain('%');
    expect(panel()!.querySelectorAll('li')[0].textContent).toContain('- ·');
  });
});
