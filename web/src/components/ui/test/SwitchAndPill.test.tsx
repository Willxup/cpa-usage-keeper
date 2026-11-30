// @vitest-environment happy-dom
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { act } from 'react';
import { createRoot } from 'react-dom/client';
import { compile } from 'sass';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { PillSwitcher } from '../PillSwitcher';
import pillStyles from '../PillSwitcher.module.scss';
import { SwitchControl } from '../SwitchControl';
import switchStyles from '../SwitchControl.module.scss';

describe('SwitchControl and PillSwitcher primitives', () => {
  let container: HTMLDivElement;
  let root: ReturnType<typeof createRoot>;

  beforeEach(() => {
    globalThis.IS_REACT_ACT_ENVIRONMENT = true;
    container = document.createElement('div');
    document.body.appendChild(container);
    root = createRoot(container);
  });

  afterEach(async () => {
    await act(async () => root.unmount());
    container.remove();
  });

  it('renders PillSwitcher options with aria-pressed and custom data attributes', async () => {
    const onChange = vi.fn();
    await act(async () => {
      root.render(
        <PillSwitcher
          ariaLabel="Window"
          value="week"
          onChange={onChange}
          options={[
            { value: 'day', label: 'Day', dataAttributes: { 'data-window': 'day' } },
            { value: 'week', label: 'Week', dataAttributes: { 'data-window': 'week' } },
          ]}
        />,
      );
    });

    const buttons = container.querySelectorAll('button');
    expect(buttons).toHaveLength(2);
    expect(buttons[0].getAttribute('aria-pressed')).toBe('false');
    expect(buttons[1].getAttribute('aria-pressed')).toBe('true');
    expect(buttons[0].getAttribute('data-window')).toBe('day');

    await act(async () => {
      buttons[0].click();
    });
    expect(onChange).toHaveBeenCalledWith('day');
  });

  it('supports ariaLabelledBy, option ariaInvalid, and icon mode with PortalTooltip interactions', async () => {
    const onChange = vi.fn();
    await act(async () => {
      root.render(
        <div>
          <span id="view-label">View mode</span>
          <PillSwitcher
            variant="icon"
            ariaLabelledBy="view-label"
            value="cards"
            onChange={onChange}
            options={[
              {
                value: 'cards',
                ariaLabel: 'Cards',
                tooltipLabel: 'Cards view',
                ariaInvalid: true,
                icon: <svg data-icon="cards" />,
              },
              {
                value: 'list',
                ariaLabel: 'List',
                tooltipLabel: 'List view',
                icon: <svg data-icon="list" />,
              },
            ]}
          />
        </div>,
      );
    });

    const group = container.querySelector<HTMLElement>('[role="group"]')!;
    expect(group.getAttribute('aria-labelledby')).toBe('view-label');
    expect(group.classList.contains(pillStyles.icon)).toBe(true);
    expect(group.querySelectorAll('button > svg')).toHaveLength(2);

    const [cardsButton, listButton] = group.querySelectorAll<HTMLButtonElement>('button');
    expect(cardsButton.getAttribute('aria-invalid')).toBe('true');
    expect(listButton.getAttribute('aria-invalid')).toBeNull();

    // Keyboard focus reveals tooltip and Escape dismisses it.
    await act(async () => listButton.focus());
    expect(document.querySelector('[role="tooltip"]')?.textContent).toBe('List view');
    expect(listButton.getAttribute('aria-describedby')).toBeTruthy();

    await act(async () => {
      document.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true }));
    });
    expect(document.querySelector('[role="tooltip"]')).toBeNull();

    // Pointer hover reveals tooltip while touch/pointer click dismisses it without reopening on focus.
    await act(async () => listButton.blur());
    await act(async () => {
      listButton.dispatchEvent(new PointerEvent('pointerover', { bubbles: true, pointerType: 'mouse' }));
    });
    expect(document.querySelector('[role="tooltip"]')?.textContent).toBe('List view');

    await act(async () => {
      listButton.dispatchEvent(new PointerEvent('pointerdown', { bubbles: true, pointerType: 'mouse' }));
    });
    await act(async () => listButton.focus());
    await act(async () => listButton.click());
    expect(onChange).toHaveBeenCalledWith('list');
    expect(document.querySelector('[role="tooltip"]')).toBeNull();
  });

  it('uses subtle surface and active border contrast rules for white theme readability', () => {
    const pillSource = readFileSync(resolve(process.cwd(), 'src/components/ui/PillSwitcher.module.scss'), 'utf8');
    expect(pillSource).toMatch(/\.toolbar\s*\{[\s\S]*background:\s*var\(--keeper-surface-subtle\);/);
    expect(pillSource).toMatch(/\.compact\s*\{[\s\S]*background:\s*var\(--keeper-surface-subtle\);/);
    expect(pillSource).toMatch(/\.icon\s*\{[\s\S]*background:\s*var\(--keeper-surface-subtle\);/);
    expect(pillSource).toMatch(
      /:global\(\[data-theme='white'\]\)\s*\{[\s\S]*border:\s*1px solid var\(--border-color\);/,
    );

    const compiledPillCSS = compile(resolve(process.cwd(), 'src/components/ui/PillSwitcher.module.scss')).css;
    expect(compiledPillCSS).toContain(':where(.toolbar) .option');
    expect(compiledPillCSS).toContain(':where(.icon) .option:hover:not(:disabled):not(.active)');
    expect(compiledPillCSS).toMatch(
      /:global\(\[data-theme=(?:['"])?white(?:['"])?\]\)\s+\.option\s*\{[^}]*border:\s*1px solid transparent;/,
    );
  });

  it('toggles from the pill label unless disabled', async () => {
    const props = { label: 'Active only', checked: false, onChange: vi.fn() };
    await act(async () => root.render(<SwitchControl variant="pill" {...props} />));

    const label = container.querySelector('label')!;
    expect(label.classList.contains(switchStyles.pill)).toBe(true);
    await act(async () => label.click());
    expect(props.onChange).toHaveBeenCalledWith(true, expect.any(Object));

    await act(async () => root.render(<SwitchControl variant="pill" {...props} disabled />));
    await act(async () => label.click());
    expect(props.onChange).toHaveBeenCalledTimes(1);
  });

  it('renders SwitchControl checkbox state, label, and input attributes', async () => {
    const onChange = vi.fn();
    await act(async () => {
      root.render(
        <SwitchControl
          checked={false}
          label="Active only"
          onChange={onChange}
          inputProps={{ 'data-column-id': 'tokens' }}
        />,
      );
    });

    const input = container.querySelector<HTMLInputElement>('input[type="checkbox"]')!;
    expect(input.checked).toBe(false);
    expect(input.getAttribute('data-column-id')).toBe('tokens');

    await act(async () => {
      input.click();
    });
    expect(onChange).toHaveBeenCalledWith(true, expect.any(Object));
  });
});
