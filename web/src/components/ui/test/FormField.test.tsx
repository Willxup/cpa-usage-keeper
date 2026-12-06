// @vitest-environment happy-dom

import { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { FormField } from '../FormField';
import fieldStyles from '../FormField.module.scss';
import { Select } from '../Select';

globalThis.IS_REACT_ACT_ENVIRONMENT = true;

describe('FormField', () => {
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

  it('links as="label" to a native input with hint and error descriptions', async () => {
    await act(async () => {
      root.render(
        <FormField as="label" label="API alias" hint="Visible in dashboard" error="Alias is required">
          <input type="text" />
        </FormField>,
      );
    });

    const label = container.querySelector<HTMLLabelElement>('label')!;
    const input = container.querySelector<HTMLInputElement>('input')!;
    expect(label).not.toBeNull();
    expect(label.htmlFor).toBe(input.id);
    expect(input.getAttribute('aria-invalid')).toBe('true');

    const describedIds = (input.getAttribute('aria-describedby') ?? '').split(' ').filter(Boolean);
    expect(describedIds).toHaveLength(2);
    const describedTexts = describedIds.map((id) => document.getElementById(id)?.textContent);
    expect(describedTexts).toEqual(['Alias is required', 'Visible in dashboard']);
  });

  it('wires as="div" to Select via aria-labelledby without reopening on title clicks', async () => {
    await act(async () => {
      root.render(
        <FormField label="Model" error="Required" srOnlyError>
          <Select value="a" options={[{ value: 'a', label: 'Alpha' }]} onChange={vi.fn()} />
        </FormField>,
      );
    });

    expect(container.querySelector('label')).toBeNull();
    const title = container.querySelector<HTMLElement>(`.${fieldStyles.label}`)!;
    const trigger = container.querySelector<HTMLButtonElement>('button[aria-haspopup="listbox"]')!;
    const labelledByIds = (trigger.getAttribute('aria-labelledby') ?? '').split(' ').filter(Boolean);
    expect(labelledByIds[0]).toBe(title.id);
    expect(labelledByIds.map((id) => document.getElementById(id)?.textContent)).toEqual(['Model', 'Alpha']);
    expect(trigger.getAttribute('aria-invalid')).toBe('true');

    const errorEl = document.getElementById(trigger.getAttribute('aria-describedby')!)!;
    expect(errorEl.textContent).toBe('Required');
    expect(errorEl.className).toContain(fieldStyles.srOnly);

    await act(async () => trigger.click());
    expect(document.querySelector('[role="listbox"]')).not.toBeNull();
    await act(async () => {
      title.dispatchEvent(new PointerEvent('pointerdown', { bubbles: true }));
      title.click();
    });
    expect(document.querySelector('[role="listbox"]')).toBeNull();
  });

  it('preserves a more specific explicit ariaLabel on child Select', async () => {
    await act(async () => {
      root.render(
        <FormField label="Rows per page">
          <Select
            value="10"
            options={[{ value: '10', label: '10' }]}
            onChange={vi.fn()}
            ariaLabel="Rows per page: 10"
          />
        </FormField>,
      );
    });

    const trigger = container.querySelector<HTMLButtonElement>('button[aria-haspopup="listbox"]')!;
    expect(trigger.getAttribute('aria-label')).toBe('Rows per page: 10');
    expect(trigger.getAttribute('aria-labelledby')).toBeNull();
  });

  it('renders role="group" with aria-labelledby for dual controls and supports render props', async () => {
    await act(async () => {
      root.render(
        <FormField as="group" label="Start time" hint="24-hour clock">
          {({ describedBy }) => (
            <div>
              <Select
                value="09"
                options={[{ value: '09', label: '09' }]}
                onChange={vi.fn()}
                ariaLabel="Start hour"
                ariaDescribedBy={describedBy}
              />
              <Select
                value="30"
                options={[{ value: '30', label: '30' }]}
                onChange={vi.fn()}
                ariaLabel="Start minute"
                ariaDescribedBy={describedBy}
              />
            </div>
          )}
        </FormField>,
      );
    });

    expect(container.querySelector('label')).toBeNull();
    const group = container.querySelector<HTMLElement>('[role="group"]')!;
    const title = container.querySelector<HTMLElement>(`.${fieldStyles.label}`)!;
    expect(group.getAttribute('aria-labelledby')).toBe(title.id);
    const buttons = container.querySelectorAll<HTMLButtonElement>('button[aria-haspopup="listbox"]');
    expect(buttons).toHaveLength(2);
    expect(buttons[0].getAttribute('aria-label')).toBe('Start hour: 09');
    expect(buttons[1].getAttribute('aria-label')).toBe('Start minute: 30');
    expect(document.getElementById(buttons[0].getAttribute('aria-describedby')!)?.textContent).toBe('24-hour clock');
  });
});
