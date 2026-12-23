// @vitest-environment happy-dom

import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { FilterPillBar } from '../FilterPillBar';
import badgeStyles from '../Badge.module.scss';
import filterStyles from '../FilterPillBar.module.scss';

globalThis.IS_REACT_ACT_ENVIRONMENT = true;

describe('FilterPillBar', () => {
  let container: HTMLDivElement;
  let root: Root;

  beforeEach(() => {
    container = document.createElement('div');
    document.body.appendChild(container);
    root = createRoot(container);
  });

  afterEach(async () => {
    await act(async () => root.unmount());
    container.remove();
  });

  it('renders toolbar pills with optional icons, CountBadge, and aria-pressed state', async () => {
    const onChange = vi.fn();
    await act(async () => {
      root.render(
        <FilterPillBar
          ariaLabel="Filter providers"
          value="claude"
          onChange={onChange}
          options={[
            { key: 'all', label: 'All', count: 12, icon: <svg data-icon="all" /> },
            { key: 'claude', label: 'Claude', count: 5, icon: <svg data-icon="claude" /> },
            { key: 'disabled', label: 'Disabled', disabled: true },
          ]}
        />,
      );
    });

    const toolbar = container.querySelector<HTMLElement>('[role="toolbar"]')!;
    expect(toolbar.getAttribute('aria-label')).toBe('Filter providers');

    const buttons = toolbar.querySelectorAll<HTMLButtonElement>('button');
    expect(buttons).toHaveLength(3);
    expect(buttons[0].getAttribute('aria-pressed')).toBe('false');
    expect(buttons[1].getAttribute('aria-pressed')).toBe('true');
    expect(buttons[1].classList.contains(filterStyles.active)).toBe(true);
    expect(buttons[2].disabled).toBe(true);

    expect(buttons[0].querySelector('svg[data-icon="all"]')).not.toBeNull();
    expect(buttons[2].querySelector(`.${filterStyles.iconFrame}`)).toBeNull();

    const badges = toolbar.querySelectorAll<HTMLSpanElement>(`.${badgeStyles.countBadge}`);
    expect(badges).toHaveLength(2);
    expect(badges[0].textContent).toBe('12');
    expect(badges[0].classList.contains(badgeStyles.countBadgeActive)).toBe(false);
    expect(badges[1].textContent).toBe('5');
    expect(badges[1].classList.contains(badgeStyles.countBadgeActive)).toBe(true);

    await act(async () => buttons[0].click());
    expect(onChange).toHaveBeenCalledWith('all');
  });

  it('returns null when options are empty and supports wrapping layout', async () => {
    await act(async () => {
      root.render(
        <FilterPillBar ariaLabel="Empty" value="all" onChange={vi.fn()} options={[]} />,
      );
    });
    expect(container.innerHTML).toBe('');

    await act(async () => {
      root.render(
        <FilterPillBar
          ariaLabel="Wrapped"
          value="a"
          onChange={vi.fn()}
          wrap
          options={[{ key: 'a', label: 'Alpha' }]}
        />,
      );
    });
    expect(container.querySelector('[role="toolbar"]')?.classList.contains(filterStyles.wrap)).toBe(true);

    const styleSource = readFileSync(resolve(process.cwd(), 'src/components/ui/FilterPillBar.module.scss'), 'utf8');
    expect(styleSource).toMatch(/:global\(\[data-theme='white'\]\)\s*\{[\s\S]*var\(--keeper-surface-subtle\)/);
  });
});
