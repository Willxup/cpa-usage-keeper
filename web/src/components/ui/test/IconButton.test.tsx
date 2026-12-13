// @vitest-environment happy-dom

import { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { resolve } from 'node:path';
import { compile } from 'sass';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { IconButton } from '../IconButton';
import iconButtonStyles from '../IconButton.module.scss';
import { QuestionMarkHelpButton } from '../QuestionMarkHelpButton';

globalThis.IS_REACT_ACT_ENVIRONMENT = true;

const iconButtonCSS = compile(resolve(process.cwd(), 'src/components/ui/IconButton.module.scss')).css;

describe('IconButton', () => {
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

  it('maps sizes and variants to the shared circular control tokens', async () => {
    expect(iconButtonCSS).toMatch(/\.sizeXs\s*\{[^}]*width:\s*var\(--keeper-control-height-xs\);[^}]*height:\s*var\(--keeper-control-height-xs\);/);
    expect(iconButtonCSS).toMatch(/\.sizeSm\s*\{[^}]*width:\s*var\(--keeper-control-height-sm\);[^}]*height:\s*var\(--keeper-control-height-sm\);/);
    expect(iconButtonCSS).toMatch(/\.sizeMd\s*\{[^}]*width:\s*var\(--keeper-control-height-md\);[^}]*height:\s*var\(--keeper-control-height-md\);/);
    expect(iconButtonCSS).toMatch(/\.sizeLg\s*\{[^}]*width:\s*var\(--keeper-touch-target-min\);[^}]*height:\s*var\(--keeper-touch-target-min\);/);
    expect(iconButtonCSS).toMatch(/\.subtle\s*\{[^}]*background-color:\s*var\(--keeper-surface-subtle\);/);
    expect(iconButtonCSS).toMatch(/\.danger\s*\{[^}]*color:\s*var\(--danger-color\);/);

    const onClick = vi.fn();
    await act(async () => {
      root.render(
        <IconButton ariaLabel="Delete item" size="lg" variant="danger" onClick={onClick}>
          ×
        </IconButton>,
      );
    });

    const button = container.querySelector<HTMLButtonElement>('button[aria-label="Delete item"]')!;
    expect(button.type).toBe('button');
    expect(button.className).toContain(iconButtonStyles.iconButton);
    expect(button.className).toContain(iconButtonStyles.sizeLg);
    expect(button.className).toContain(iconButtonStyles.danger);
    await act(async () => button.click());
    expect(onClick).toHaveBeenCalledOnce();
  });

  it('renders an optional PortalTooltip on focus and hover and dismisses on Escape or blur', async () => {
    await act(async () => {
      root.render(
        <IconButton ariaLabel="Refresh data" tooltip="Refresh usage snapshot">
          ↻
        </IconButton>,
      );
    });

    const button = container.querySelector<HTMLButtonElement>('button[aria-label="Refresh data"]')!;
    expect(document.querySelector('[role="tooltip"]')).toBeNull();

    await act(async () => button.focus());
    const tooltip = document.querySelector<HTMLElement>('[role="tooltip"]')!;
    expect(tooltip).not.toBeNull();
    expect(tooltip.textContent).toBe('Refresh usage snapshot');
    expect(button.getAttribute('aria-describedby')).toBe(tooltip.id);

    await act(async () => button.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true })));
    expect(document.querySelector('[role="tooltip"]')).toBeNull();

    await act(async () => button.dispatchEvent(new MouseEvent('mouseover', { bubbles: true })));
    expect(document.querySelector('[role="tooltip"]')?.textContent).toBe('Refresh usage snapshot');

    await act(async () => button.dispatchEvent(new MouseEvent('mouseout', { bubbles: true })));
    expect(document.querySelector('[role="tooltip"]')).toBeNull();
  });

  it('powers QuestionMarkHelpButton while preserving its help contract', async () => {
    await act(async () => {
      root.render(<QuestionMarkHelpButton aria-label="Compatibility help" />);
    });

    const button = container.querySelector<HTMLButtonElement>('[data-question-mark-help="true"]')!;
    expect(button.getAttribute('aria-label')).toBe('Compatibility help');
    expect(button.className).toContain(iconButtonStyles.iconButton);
    expect(button.className).toContain(iconButtonStyles.subtle);
    expect(button.textContent).toBe('?');
  });
});
