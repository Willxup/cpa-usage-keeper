// @vitest-environment happy-dom

import { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import i18n from '@/i18n';
import { ConfirmModal } from '../ConfirmModal';

vi.mock('react-i18next', () => ({
  initReactI18next: { type: '3rdParty', init: () => undefined },
  useTranslation: () => ({ t: (key: string) => key }),
}));

globalThis.IS_REACT_ACT_ENVIRONMENT = true;

describe('ConfirmModal', () => {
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

  it('renders description, custom children, and triggers cancel or confirm actions', async () => {
    const onClose = vi.fn();
    const onConfirm = vi.fn();

    await act(async () => {
      root.render(
        <ConfirmModal
          open
          title="Delete item"
          description="This action cannot be undone."
          cancelText="Keep"
          confirmText="Remove"
          confirmVariant="danger"
          onClose={onClose}
          onConfirm={onConfirm}
        >
          <div data-custom-body="true">Extra details</div>
        </ConfirmModal>,
      );
    });

    const dialog = document.body.querySelector<HTMLElement>('[role="dialog"]')!;
    expect(dialog.querySelector('.modal-title')?.textContent).toBe('Delete item');
    expect(dialog.textContent).toContain('This action cannot be undone.');
    expect(dialog.querySelector('[data-custom-body="true"]')?.textContent).toBe('Extra details');

    const footerButtons = dialog.querySelectorAll<HTMLButtonElement>('.modal-footer button');
    expect(footerButtons).toHaveLength(2);
    expect(footerButtons[0].textContent).toBe('Keep');
    expect(footerButtons[0].className).toContain('btn-secondary');
    expect(footerButtons[1].textContent).toBe('Remove');
    expect(footerButtons[1].className).toContain('btn-danger');

    await act(async () => footerButtons[1].click());
    expect(onConfirm).toHaveBeenCalledTimes(1);

    await act(async () => footerButtons[0].click());
    expect(onClose).toHaveBeenCalledTimes(1);
  });

  it('supports primary confirmVariant, confirmDisabled, and loading lock states', async () => {
    const onClose = vi.fn();
    const onConfirm = vi.fn();

    await act(async () => {
      root.render(
        <ConfirmModal
          open
          title="Disable accounts"
          confirmVariant="primary"
          confirmDisabled
          onClose={onClose}
          onConfirm={onConfirm}
        />,
      );
    });

    let footerButtons = document.body.querySelectorAll<HTMLButtonElement>('.modal-footer button');
    expect(footerButtons[0].disabled).toBe(false);
    expect(footerButtons[1].className).toContain('btn-primary');
    expect(footerButtons[1].disabled).toBe(true);

    await act(async () => {
      root.render(
        <ConfirmModal
          open
          title="Disable accounts"
          confirmVariant="primary"
          loading
          onClose={onClose}
          onConfirm={onConfirm}
        />,
      );
    });

    footerButtons = document.body.querySelectorAll<HTMLButtonElement>('.modal-footer button');
    const closeButton = document.body.querySelector<HTMLButtonElement>('.modal-close-floating')!;
    expect(closeButton.disabled).toBe(true);
    expect(footerButtons[0].disabled).toBe(true);
    expect(footerButtons[1].disabled).toBe(true);
    expect(footerButtons[1].getAttribute('aria-busy')).toBe('true');

    await act(async () => {
      document.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true }));
    });
    expect(onClose).not.toHaveBeenCalled();
  });

  it('defines default common.confirm and common.cancel translations across all locales', () => {
    expect(i18n.getResource('en', 'translation', 'common.confirm')).toBe('Confirm');
    expect(i18n.getResource('zh', 'translation', 'common.confirm')).toBe('确认');
    expect(i18n.getResource('zh-TW', 'translation', 'common.confirm')).toBe('確認');
    expect(i18n.getResource('en', 'translation', 'common.cancel')).toBe('Cancel');
  });
});
