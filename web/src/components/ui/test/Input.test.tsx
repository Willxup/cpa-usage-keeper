// @vitest-environment happy-dom

import { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { resolve } from 'node:path';
import { compile } from 'sass';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import formFieldStyles from '../FormField.module.scss';
import { Input } from '../Input';
import inputStyles from '../Input.module.scss';

globalThis.IS_REACT_ACT_ENVIRONMENT = true;

const inputCSS = compile(resolve(process.cwd(), 'src/components/ui/Input.module.scss')).css;
const formFieldCSS = compile(resolve(process.cwd(), 'src/components/ui/FormField.module.scss')).css;

const scopedCSS = [
  inputCSS
    .replace(/\.input(?=[:\s[])/g, `.${inputStyles.input}`)
    .replace(/\.sizeXs\b/g, `.${inputStyles.sizeXs}`)
    .replace(/\.sizeSm\b/g, `.${inputStyles.sizeSm}`)
    .replace(/\.sizeMd\b/g, `.${inputStyles.sizeMd}`)
    .replace(/\.sizeLg\b/g, `.${inputStyles.sizeLg}`)
    .replace(/\.variantDefault\b/g, `.${inputStyles.variantDefault}`)
    .replace(/\.variantSubtle\b/g, `.${inputStyles.variantSubtle}`),
  formFieldCSS
    .replace(/\.field\b/g, `.${formFieldStyles.field}`)
    .replace(/\.error\b/g, `.${formFieldStyles.error}`),
].join('\n');

describe('Input', () => {
  let container: HTMLDivElement;
  let root: Root;
  let stylesheet: HTMLStyleElement;

  beforeEach(() => {
    document.documentElement.style.setProperty('--danger-color', '#c65746');
    stylesheet = document.createElement('style');
    stylesheet.textContent = scopedCSS;
    document.head.appendChild(stylesheet);
    container = document.createElement('div');
    document.body.appendChild(container);
    root = createRoot(container);
  });

  afterEach(async () => {
    await act(async () => root.unmount());
    container.remove();
    stylesheet.remove();
    document.documentElement.style.removeProperty('--danger-color');
  });

  it('renders a bare pill input without a FormField wrapper when label, hint, and error are omitted', async () => {
    await act(async () => {
      root.render(<Input placeholder="0.00" size="sm" variant="subtle" invalid />);
    });

    expect(container.querySelector(`.${formFieldStyles.field}`)).toBeNull();
    expect(container.firstElementChild?.tagName).toBe('INPUT');
    const input = container.querySelector<HTMLInputElement>('input')!;
    expect(input.className).toContain(inputStyles.sizeSm);
    expect(input.className).toContain(inputStyles.variantSubtle);
    expect(input.getAttribute('aria-invalid')).toBe('true');
  });

  it('delegates label, hint, and error rendering to FormField with compact typography', async () => {
    await act(async () => {
      root.render(
        <Input
          label="Display name"
          hint="Shown in lists"
          error="Display name is required"
          rightElement={<span data-testid="suffix">USD</span>}
        />,
      );
    });

    const field = container.querySelector<HTMLElement>(`.${formFieldStyles.field}`);
    const error = container.querySelector<HTMLElement>(`.${formFieldStyles.error}`);
    const input = container.querySelector<HTMLInputElement>('input')!;
    expect(field).not.toBeNull();
    expect(error).not.toBeNull();
    expect(getComputedStyle(error!).fontSize).toBe('12px');
    expect(getComputedStyle(error!).lineHeight).toBe('1.45');
    expect(input.className).toContain(inputStyles.hasRightElement);
    expect(container.querySelector('[data-testid="suffix"]')?.textContent).toBe('USD');
    expect(input.getAttribute('aria-describedby')).toContain(error!.id);
  });

  it('makes disabled and invalid field states visually distinct and preserves touch sizing tokens', async () => {
    await act(async () => {
      root.render(<Input label="Display name" error="Display name is required" disabled />);
    });

    const input = container.querySelector<HTMLInputElement>('input')!;
    expect(input.disabled).toBe(true);
    expect(input.getAttribute('aria-invalid')).toBe('true');
    expect(getComputedStyle(input).cursor).toBe('not-allowed');
    expect(getComputedStyle(input).opacity).toBe('0.6');
    expect(getComputedStyle(input).borderColor).toBe('#c65746');

    expect(inputCSS).toMatch(/\.input\s*\{[^}]*border-radius:\s*var\(--keeper-radius-pill\);/);
    expect(inputCSS).toMatch(/\.sizeMd\s*\{[^}]*height:\s*var\(--keeper-control-height-md\);/);
    expect(inputCSS).toMatch(/@media\s*\(pointer:\s*coarse\)\s*\{\s*\.input\s*\{[^}]*min-height:\s*var\(--keeper-touch-target-min\);[^}]*font-size:\s*16px;/);
  });
});
