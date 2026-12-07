// @vitest-environment happy-dom

import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { act, createElement } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { compile } from 'sass';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { SearchInput } from '../SearchInput';
import styles from '../SearchInput.module.scss';

globalThis.IS_REACT_ACT_ENVIRONMENT = true;

const searchCss = compile(resolve(process.cwd(), 'src/components/ui/SearchInput.module.scss')).css;
const catalogStyles = readFileSync(resolve(process.cwd(), 'src/components/usage/models/ModelCatalog.module.scss'), 'utf8');
const pricingStyles = readFileSync(resolve(process.cwd(), 'src/components/usage/pricing/PricingSettings.module.scss'), 'utf8');

describe('shared search input styles and behavior', () => {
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

  it('fills the available width at and below 600px without a catalog-only override', () => {
    expect(searchCss).toMatch(/@media\s*\(max-width:\s*600px\)\s*\{\s*\.search\s*\{\s*width:\s*100%;\s*\}/);
    expect(catalogStyles).not.toMatch(/\.search\s*\{/);
  });

  it('retains pill capsule dimensions, size tiers, touch targets, and the pricing unit caption size', () => {
    const desktop = searchCss.match(/(?:^|\n)\.search\s*\{([^}]*)\}/)?.[1] ?? '';
    const input = searchCss.match(/(?:^|\n)\.search input\s*\{([^}]*)\}/)?.[1] ?? '';
    expect(desktop).toMatch(/width:\s*min\(360px,\s*100%\);/);
    expect(desktop).toMatch(/height:\s*var\(--keeper-control-height-md\);/);
    expect(desktop).toMatch(/min-height:\s*var\(--keeper-control-height-md\);/);
    expect(desktop).toMatch(/padding:\s*0 12px;/);
    expect(desktop).toMatch(/border-radius:\s*var\(--keeper-radius-pill\);/);
    expect(input).toMatch(/padding:\s*0;/);
    expect(input).toMatch(/line-height:\s*1\.2;/);
    expect(input).toMatch(/font-size:\s*var\(--keeper-control-font-size\);/);
    expect(searchCss).toMatch(/\.sizeSm\s*\{[^}]*height:\s*var\(--keeper-control-height-sm\);/);
    expect(searchCss).toMatch(/\.sizeLg\s*\{[^}]*height:\s*var\(--keeper-control-height-lg\);/);
    expect(searchCss).toMatch(/@media\s*\(pointer:\s*coarse\)\s*\{\s*\.search\s*\{[^}]*height:\s*auto;[\s\S]*?min-height:\s*var\(--keeper-touch-target-min\);/);
    expect(searchCss).toMatch(/@media\s*\(pointer:\s*coarse\)\s*\{[\s\S]*?\.search input\s*\{[^}]*font-size:\s*16px;/);
    expect(pricingStyles).toMatch(/\.priceUnit\s*\{[^}]*font-size:\s*11px;/);
  });

  it('supports size, fullWidth, disabled, and clearable interactions', async () => {
    const onChange = vi.fn();
    await act(async () => {
      root.render(
        createElement(SearchInput, {
          value: 'claude',
          placeholder: 'Search models',
          onChange,
          size: 'lg',
          fullWidth: true,
          clearable: true,
          clearLabel: 'Clear search',
        }),
      );
    });

    const wrapper = container.firstElementChild as HTMLDivElement;
    const input = container.querySelector<HTMLInputElement>('input')!;
    const clearButton = container.querySelector<HTMLButtonElement>('button[aria-label="Clear search"]')!;
    expect(wrapper.className).toContain(styles.sizeLg);
    expect(wrapper.className).toContain(styles.fullWidth);
    expect(clearButton).not.toBeNull();

    await act(async () => clearButton.click());
    expect(onChange).toHaveBeenCalledExactlyOnceWith('');
    expect(document.activeElement).toBe(input);

    await act(async () => {
      root.render(
        createElement(SearchInput, {
          value: 'claude',
          placeholder: 'Search models',
          onChange,
          clearable: true,
          disabled: true,
        }),
      );
    });
    expect(container.querySelector('button')).toBeNull();
    expect(container.querySelector<HTMLInputElement>('input')!.disabled).toBe(true);
  });
});
